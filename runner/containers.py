"""Run untrusted code in disposable Linux containers without host mounts."""

from contextlib import contextmanager
import io
import json
import re
import tarfile
import uuid

from .processes import CommandError, managed_resources


ARCHIVE_LIMIT = 128 * 1024 * 1024
REGULAR_FILES = (tarfile.REGTYPE, tarfile.AREGTYPE)
WINDOWS_RESERVED = re.compile(r"(?:CON|PRN|AUX|NUL|COM[0-9\u00b9\u00b2\u00b3]|LPT[0-9\u00b9\u00b2\u00b3])(?:\.|$)", re.I)


def extract_workspace(data, destination):
    """Import regular files only, with Windows-safe names and no Git metadata."""
    seen = set()
    try:
        # Docker cp supplies an uncompressed tar. Never delegate extraction to Docker.
        with tarfile.open(fileobj=io.BytesIO(data), mode="r:") as archive:
            for member in archive:
                parts = member.name.rstrip("/").split("/")
                if parts[0] != "workspace" or (len(parts) == 1 and not member.isdir()):
                    raise CommandError("Unexpected Docker workspace archive root")
                for part in parts[1:]:
                    if (not part or part[-1] in ". " or part.casefold() == ".git"
                            or re.search(r'[\x00-\x1f<>:"\\|?*~]', part)
                            or WINDOWS_RESERVED.match(part)):
                        raise CommandError("Docker workspace contains an invalid path or Git metadata")
                key = "/".join(parts).casefold()
                if key in seen or member.type not in (tarfile.DIRTYPE, *REGULAR_FILES) or member.sparse:
                    raise CommandError("Docker workspace contains a duplicate path or unsupported file")
                seen.add(key)
                target = destination.joinpath(*parts[1:])
                if member.isdir():
                    target.mkdir(parents=True, exist_ok=True)
                else:
                    target.parent.mkdir(parents=True, exist_ok=True)
                    with archive.extractfile(member) as source, target.open("xb") as output:
                        while chunk := source.read(65536):
                            output.write(chunk)
    except (OSError, EOFError, ValueError, tarfile.TarError):
        raise CommandError("Docker workspace archive could not be imported") from None


class Containers:
    def __init__(self, config, commands, directory, env):
        self.config = config
        self.commands = commands
        self.directory = directory
        docker_config = directory / "docker-config"
        docker_config.mkdir()
        self.env = dict(env, DOCKER_CONFIG=str(docker_config))

    def docker(self, name, *args, **options):
        return self.commands.run(
            [self.config.docker_exe, "--host", "npipe:////./pipe/dockerDesktopLinuxEngine", *args],
            cwd=self.directory, env=self.env, scratch=self.directory, name=name, **options,
        )

    @contextmanager
    def workspace(self, source, *, model=False):
        name = f"factory-task-{uuid.uuid4().hex}"
        if model:
            # --mount would otherwise silently create a missing named volume.
            _, volume_data = self.docker(
                "Model socket volume lookup", "volume", "inspect", "--format",
                "{{json .}}", self.config.model_volume,
            )
            volume = json.loads(volume_data)
            if volume["Driver"] != "local" or volume["Options"]:
                raise CommandError("The model socket requires a plain local Docker volume")
        _, image_data = self.docker("Docker image inspection", "image", "inspect", "--format",
                                    "{{json .}}", self.config.agent_image)
        image = json.loads(image_data)
        if image["Config"].get("Volumes"):
            raise CommandError("The Runner image may not declare Docker volumes")
        options = []
        if model:
            options = ["--mount", f"type=volume,source={self.config.model_volume},"
                       "target=/model,readonly,volume-nocopy"]
        with managed_resources() as resources:
            resources.callback(self.docker, "Docker container cleanup", "rm", "--force", name,
                               timeout=15, capture=False, during_shutdown=True)
            self.docker(
                "Docker container creation", "create", "--name", name, "--pull=never",
                "--network=none", "--ipc=private", "--cap-drop=ALL", "--security-opt=no-new-privileges",
                "--user=10001:10001", "--workdir=/workspace", "--pids-limit=256",
                "--memory=2g", "--cpus=2", "--log-driver=none", "--no-healthcheck",
                "--entrypoint=/usr/bin/sleep", *options, image["Id"], "infinity",
            )
            # Docker cp keeps files owned by root. The image provides a trusted
            # importer to create a writable copy owned by the unprivileged user.
            self.docker("Docker snapshot upload", "cp", str(source), f"{name}:/input")
            self.docker("Docker container start", "start", name)
            self.docker("Docker snapshot setup", "exec", name, "/usr/local/bin/factory-import")
            yield name

    def agent(self, source, output, schema, prompt, read_result, timeout):
        with self.workspace(source, model=True) as name:
            self.docker("Docker schema upload", "cp", str(schema), f"{name}:/result/schema.json")
            self.docker(
                "Codex", "exec", "-i", name, "/usr/local/bin/factory-codex", self.config.model_name,
                timeout=timeout, capture=False, data=prompt,
            )
            # Freeze every agent process before reading either artifact.
            self.docker("Docker agent stop", "stop", "--time=0", name)
            _, result_tar = self.docker("Docker result download", "cp", f"{name}:/result/result.json", "-",
                                        output_limit=128 * 1024)
            try:
                with tarfile.open(fileobj=io.BytesIO(result_tar), mode="r:") as archive:
                    member = archive.next()
                    if (member is None or member.name != "result.json" or member.type not in REGULAR_FILES
                            or member.sparse or member.size > 65536):
                        raise CommandError("Codex result must be a regular JSON file of at most 64 KiB")
                    output.write_bytes(archive.extractfile(member).read())
            except (OSError, EOFError, ValueError, tarfile.TarError):
                raise CommandError("Docker result archive could not be read") from None
            result = read_result(output)
            if result["status"] == "Done":
                _, data = self.docker("Docker workspace download", "cp", f"{name}:/workspace", "-",
                                      output_limit=ARCHIVE_LIMIT)
                destination = source.with_name("agent-workspace")
                destination.mkdir()
                extract_workspace(data, destination)
            return result

