import io
import json
import os
from pathlib import Path, PureWindowsPath
import shutil
import tempfile
import tarfile
from types import SimpleNamespace
import unittest
import uuid

from runner.containers import Containers, extract_workspace
from runner.development import Development, RESULT_SCHEMA, read_result
from runner.processes import CommandError, CommandRunner, windows_environment


@unittest.skipUnless(os.name == "nt" and os.environ.get("RUNNER_TEST_DOCKER") == "1",
                     "requires opt-in Docker Desktop and a running model relay")
class DockerIsolation(unittest.TestCase):
    def test_agent_has_only_the_model_and_validation_has_no_model(self):
        with tempfile.TemporaryDirectory() as temporary:
            directory = Path(temporary)
            snapshot = directory / "snapshot"
            chess = Path(__file__).resolve().parents[2] / "products" / "chess"
            shutil.copytree(chess, snapshot / "products" / "chess")
            host_file = directory / "private-host-file"
            host_file.write_text("private", encoding="utf-8")
            config = SimpleNamespace(
                docker_exe=os.environ.get("RUNNER_DOCKER_EXE") or shutil.which("docker.exe"),
                agent_image=os.environ.get("RUNNER_AGENT_IMAGE", "factory-agent:local"),
                model_volume=os.environ.get("RUNNER_MODEL_VOLUME", "factory-model-socket"),
                model_name=os.environ["RUNNER_MODEL_NAME"],
            )
            self.assertTrue(config.docker_exe, "Docker Desktop CLI is required")
            runner = CommandRunner("Global\\FactoryDockerTest-" + uuid.uuid4().hex)
            containers = Containers(config, runner, directory, windows_environment())
            probe = r"""
import http.client
import os
from pathlib import Path
import socket
import sys

assert Path('/workspace/products/chess/game.js').is_file()
# An unprivileged user may be denied traversal of /root altogether.
assert not os.access('/root/.ssh', os.F_OK)
assert not any(p.exists() for p in (
    Path(sys.argv[1]), Path('/var/run/docker.sock'),
    Path.home() / '.ssh', Path('/mnt/c/Users'), Path('/run/desktop/mnt/host/c/Users'),
    Path.home() / '.codex/auth.json', Path('/run/secrets/openai_api_key'),
))
assert not any(name in os.environ for name in (
    'RUNNER_GIT_TOKEN', 'GITHUB_TOKEN', 'SSH_AUTH_SOCK', 'RUNNER_API_KEY',
    'RUNNER_MEMORY_MCP_TOKEN', 'FACTORY_MEMORY_TOKEN', 'RUNNER_MEMORY_MCP_URL',
    'OPENAI_API_KEY', 'CODEX_API_KEY', 'GH_TOKEN', 'GIT_CONFIG_VALUE_0',
))
assert set(os.listdir('/sys/class/net')) == {'lo'}
for endpoint in [('1.1.1.1', 443), ('github.com', 443), ('api.openai.com', 443),
                 ('host.docker.internal', 8765)]:
    try:
        socket.create_connection(endpoint, timeout=2).close()
    except OSError:
        continue
    raise AssertionError(f'Unexpected endpoint access: {endpoint}')
if sys.argv[2] == 'True':
    expected = {'responses.sock'}
    if Path('/model/memory.sock').is_socket():
        expected.add('memory.sock')
    assert set(os.listdir('/model')) == expected
    assert os.statvfs('/model').f_flag & os.ST_RDONLY
    for path, status in [('/v1/models', 200), ('/admin', 404), ('/v1/models?debug=1', 404)]:
        with socket.socket(socket.AF_UNIX) as model:
            model.settimeout(10)
            model.connect('/model/responses.sock')
            model.sendall(f'GET {path} HTTP/1.1\r\nHost: model\r\nConnection: close\r\n\r\n'.encode())
            reply = http.client.HTTPResponse(model)
            reply.begin()
            assert reply.status == status, (path, reply.status)
else:
    assert not Path('/model').exists()
"""
            windows_path = PureWindowsPath(host_file)
            host_engine_path = "/".join(("/run/desktop/mnt/host", windows_path.drive[0].lower(),
                                         *windows_path.parts[1:]))
            for model in (True, False):
                with self.subTest(model=model), containers.workspace(snapshot, model=model) as name:
                    containers.docker("Isolation probe", "exec", name, "python", "-c", probe,
                                      host_engine_path, str(model), timeout=45)

            schema = directory / "schema.json"
            schema.write_text(json.dumps(RESULT_SCHEMA), encoding="utf-8")
            result = containers.agent(
                snapshot, directory / "result.json", schema,
                b"Implement a clearSelection() method on the object returned by createGame in "
                b"products/chess/game.js. It must clear the selected square and any current error "
                b"while preserving the board, turn, status and move count. Edit only game.js. "
                b"Run node --test products/chess/game.test.js and return the structured result. "
                b"For Done, questions and errors must both be empty arrays.",
                read_result, 300,
            )
            self.assertEqual(result["status"], "Done")
            edited = directory / "agent-workspace"
            original_files = {path.relative_to(snapshot) for path in snapshot.rglob("*") if path.is_file()}
            self.assertEqual(original_files, {path.relative_to(edited) for path in edited.rglob("*") if path.is_file()})
            game = Path("products/chess/game.js")
            for path in original_files - {game}:
                self.assertEqual((edited / path).read_bytes(), (snapshot / path).read_bytes(), str(path))
            self.assertNotEqual((edited / game).read_bytes(), (snapshot / game).read_bytes())

            # The acceptance assertion comes from the test harness, outside the agent snapshot.
            validation = directory / "validation"
            shutil.copytree(edited, validation)
            check = validation / "products/chess/isolation-acceptance.test.js"
            check.write_text("""
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createGame } = require('./game');

test('clearing a selection also clears the error without changing the game', () => {
  const game = createGame();
  const board = game.board;
  game.selectSquare(48);
  game.selectSquare(47);
  assert.equal(game.selected, 48);
  assert.ok(game.error);
  game.clearSelection();
  assert.equal(game.selected, null);
  assert.equal(game.error, null);
  assert.deepEqual(game.board, board);
  assert.equal(game.turn, 'white');
  assert.equal(game.status, 'active');
  assert.equal(game.moveCount, 0);
});
""", encoding="utf-8")
            reports, failures = Development(config, runner).run_tests(
                validation, {path.as_posix() for path in original_files}, containers,
            )
            self.assertEqual(failures, [], reports)
            self.assertEqual(len(reports), 1)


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
