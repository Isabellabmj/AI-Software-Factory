import io
import json
import os
from pathlib import Path
import shutil
import tempfile
import tarfile
from types import SimpleNamespace
import unittest
import uuid

from runner.containers import Containers, extract_workspace
from runner.development import RESULT_SCHEMA, read_result
from runner.processes import CommandError, CommandRunner, windows_environment


@unittest.skipUnless(os.name == "nt" and os.environ.get("RUNNER_TEST_DOCKER") == "1",
                     "requires opt-in Docker Desktop and a running model relay")
class DockerIsolation(unittest.TestCase):
    def test_agent_has_only_the_model_and_validation_has_no_model(self):
        with tempfile.TemporaryDirectory() as temporary:
            directory = Path(temporary)
            snapshot = directory / "snapshot"
            snapshot.mkdir()
            (snapshot / "fixture.txt").write_text("tracked", encoding="utf-8")
            host_file = directory / "private-host-file"
            host_file.write_text("private", encoding="utf-8")
            config = SimpleNamespace(
                docker_exe=os.environ.get("RUNNER_DOCKER_EXE") or shutil.which("docker.exe"),
                agent_image=os.environ.get("RUNNER_AGENT_IMAGE", "factory-agent:local"),
                model_volume=os.environ.get("RUNNER_MODEL_VOLUME", "factory-model-socket"),
                model_name=os.environ["RUNNER_MODEL_NAME"],
            )
            runner = CommandRunner("Global\\FactoryDockerTest-" + uuid.uuid4().hex)
            containers = Containers(config, runner, directory, windows_environment())
            probe = r"""
import os
from pathlib import Path
import socket
import sys

assert Path('/workspace/fixture.txt').read_text() == 'tracked'
assert not any(p.exists() for p in (
    Path(sys.argv[1]), Path('/var/run/docker.sock'), Path('/root/.ssh'),
    Path.home() / '.ssh', Path('/mnt/c/Users'),
))
assert not any(name in os.environ for name in (
    'RUNNER_GIT_TOKEN', 'GITHUB_TOKEN', 'SSH_AUTH_SOCK', 'RUNNER_API_KEY',
))
assert set(os.listdir('/sys/class/net')) == {'lo'}
for endpoint in [('1.1.1.1', 443), ('github.com', 443), ('host.docker.internal', 8765)]:
    try:
        socket.create_connection(endpoint, timeout=2).close()
    except OSError:
        continue
    raise AssertionError(f'Unexpected endpoint access: {endpoint}')
if sys.argv[2] == 'True':
    assert os.listdir('/model') == ['responses.sock']
    with socket.socket(socket.AF_UNIX) as model:
        model.settimeout(10)
        model.connect('/model/responses.sock')
        model.sendall(b'GET /v1/models HTTP/1.1\r\nHost: model\r\nConnection: close\r\n\r\n')
        assert model.recv(128).startswith(b'HTTP/1.')
else:
    assert not Path('/model').exists()
"""
            for model in (True, False):
                with self.subTest(model=model), containers.workspace(snapshot, model=model) as name:
                    containers.docker("Isolation probe", "exec", name, "python", "-c", probe,
                                      str(host_file), str(model), timeout=30)

            schema = directory / "schema.json"
            schema.write_text(json.dumps(RESULT_SCHEMA), encoding="utf-8")
            result = containers.agent(
                snapshot, directory / "result.json", schema,
                b"Change fixture.txt to contain exactly the word edited. Report Done with "
                b"a nonempty summary and empty questions and errors in the supplied schema.",
                read_result, 180,
            )
            self.assertEqual(result["status"], "Done")
            self.assertEqual((directory / "agent-workspace" / "fixture.txt").read_text().strip(), "edited")


class WorkspaceArchive(unittest.TestCase):
    def test_rejects_unsafe_paths_and_links(self):
        for name, kind in [
            ("workspace/../private", tarfile.REGTYPE),
            ("workspace/.GiT/config", tarfile.REGTYPE),
            ("workspace/file:stream", tarfile.REGTYPE),
            ("workspace/NUL.txt", tarfile.REGTYPE),
            ("workspace/link", tarfile.SYMTYPE),
            ("workspace/link", tarfile.LNKTYPE),
        ]:
            with self.subTest(name=name, kind=kind), tempfile.TemporaryDirectory() as temporary:
                buffer = io.BytesIO()
                with tarfile.open(fileobj=buffer, mode="w") as archive:
                    member = tarfile.TarInfo(name)
                    member.type = kind
                    member.linkname = "../private"
                    archive.addfile(member)
                with self.assertRaises(CommandError):
                    extract_workspace(buffer.getvalue(), Path(temporary))
                self.assertEqual(list(Path(temporary).iterdir()), [])
