from concurrent.futures import ThreadPoolExecutor
import hashlib
import io
import json
from pathlib import Path
import os
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import tarfile
from threading import Event, Thread
import time
from types import SimpleNamespace
import unittest
from unittest.mock import patch
import uuid

from runner.__main__ import exclusive_runner, worker_loop
from runner.app import create_app
from runner.development import Development, REPOSITORY, read_result
from runner.processes import CommandError, CommandRunner, WindowsJob, windows_environment
from runner.store import Busy, Store, stuck


DONE = {"status": "Done", "summary": "Implemented", "questions": [], "errors": []}
QUESTION = {"status": "Question", "summary": "Need input", "questions": ["Which option?"], "errors": []}
KEY = "test-key"


class API(unittest.TestCase):
    def test_history(self):
        self.assertEqual(self.client.get("/history").status_code, 401)
        run, _ = self.store.submit(12, "private")
        with patch("runner.store.time.time", side_effect=[100, 145]):
            self.store.claim()
            self.store.finish(run["run_id"], QUESTION)
        self.store.acknowledge(run["run_id"])
        self.assertEqual(self.client.get("/history", headers=self.headers).json, {"runs": [
            {"run_id": run["run_id"], "issue_id": 12, "status": "Question",
             "questions": 1, "seconds": 45}
        ]})

    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.path = Path(temporary.name) / "tasks.sqlite3"
        self.store = Store(self.path)
        self.wake = Event()
        self.app = create_app(self.store, KEY, self.wake.set)
        self.client = self.app.test_client()
        self.headers = {"X-API-Key": KEY}

    def post(self, issue_id=12, specification="Approved spec", **fields):
        return self.client.post("/tasks", headers=self.headers,
                                json={"issue_id": issue_id, "specification": specification, **fields})

    def test_authentication_and_invalid_payloads(self):
        self.assertEqual(self.client.post("/tasks", json={}).status_code, 401)
        self.assertEqual(self.client.get("/tasks/example").status_code, 401)
        self.assertEqual(self.client.post("/tasks", headers=self.headers, data="text").status_code, 415)
        self.assertEqual(self.client.post("/tasks", headers=self.headers, data="{",
                                         content_type="application/json").status_code, 400)
        for issue, spec in [(True, "valid"), ("12", "valid"), (-1, "valid"), (2**53, "valid"),
                            (12, " "), (12, {}), (12, "x" * 65537)]:
            with self.subTest(issue=issue):
                self.assertEqual(self.post(issue, spec).status_code, 400)
        for field in ("repository", "command", "branch"):
            self.assertEqual(self.client.post("/tasks", headers=self.headers, json={
                "issue_id": 12, "specification": "Approved", field: "untrusted",
            }).status_code, 400)

    def test_recovery_only_finds_an_exact_submission_without_creating_work(self):
        self.assertEqual(self.post(recover_only="true").status_code, 400)
        self.assertEqual(self.post(recover_only=True).status_code, 404)
        self.assertEqual(self.post(specification="", recover_only=True).status_code, 404)
        self.assertFalse(self.wake.is_set())
        self.assertIsNone(self.store.claim())

        original = self.post().json["run_id"]
        self.assertEqual(self.store.claim()["run_id"], original)
        self.store.finish(original, DONE)
        self.store.acknowledge(original)
        self.wake.clear()

        recovered = self.post(recover_only=True)
        self.assertEqual(recovered.status_code, 200)
        self.assertEqual(recovered.json["run_id"], original)
        self.assertEqual(self.post(specification="Different", recover_only=True).status_code, 404)
        self.assertEqual(self.post(restart_from=original, recover_only=True).status_code, 404)
        self.assertFalse(self.wake.is_set())
        self.assertIsNone(self.store.claim())

        restarted = self.post(restart_from=original)
        self.assertEqual(restarted.status_code, 202)
        self.wake.clear()
        recovered = self.post(restart_from=original, recover_only=True)
        self.assertEqual(recovered.status_code, 200)
        self.assertEqual(recovered.json["run_id"], restarted.json["run_id"])
        self.assertEqual(self.post(issue_id=13, restart_from=original, recover_only=True).status_code, 404)
        self.assertFalse(self.wake.is_set())
        self.assertEqual(self.store.claim()["run_id"], restarted.json["run_id"])
        self.assertIsNone(self.store.claim())

    def test_background_result_and_acknowledgement_survive_reopening_database(self):
        entered, finish, stop = Event(), Event(), Event()

        def fake_development(task):
            self.assertEqual(task["specification"], "Approved spec")
            entered.set()
            finish.wait(5)
            return DONE

        worker = Thread(target=worker_loop, args=(self.store, fake_development, self.wake, stop))
        worker.start()
        try:
            response = self.post()
            self.assertEqual(response.status_code, 202)
            location = response.headers["Location"]
            self.assertTrue(entered.wait(5))
            self.assertEqual(self.client.get(location, headers=self.headers).json["status"], "Running")
            self.assertEqual(self.client.post(location + "/ack", headers=self.headers).status_code, 409)
            self.assertEqual(self.post().status_code, 200)
            self.assertEqual(self.post(13).status_code, 409)
            finish.set()
            for _ in range(100):
                if self.client.get(location, headers=self.headers).json["status"] == "Done":
                    break
                time.sleep(0.02)
            self.assertEqual(self.client.get(location, headers=self.headers).json["summary"], "Implemented")
        finally:
            finish.set()
            stop.set()
            self.wake.set()
            worker.join(5)
        reopened = create_app(Store(self.path), KEY, lambda: None).test_client()
        self.assertEqual(reopened.get(location, headers=self.headers).json["branch"], "issue-12")
        self.assertTrue(reopened.post(location + "/ack", headers=self.headers).json["acknowledged"])
        self.assertTrue(reopened.get(location, headers=self.headers).json["acknowledged"])
        self.assertEqual(self.post(12, "New spec").status_code, 409)

    def test_concurrent_exact_duplicates_and_different_tasks(self):
        with ThreadPoolExecutor(max_workers=8) as pool:
            duplicates = list(pool.map(lambda _: self.store.submit(12, "Approved"), range(8)))
        self.assertEqual(sum(created for _, created in duplicates), 1)
        self.assertEqual(len({record["run_id"] for record, _ in duplicates}), 1)
        first = self.store.claim()
        self.store.finish(first["run_id"], QUESTION)

        def competing(issue_id):
            try:
                return self.store.submit(issue_id, "Another spec")
            except Busy:
                return None

        with ThreadPoolExecutor(max_workers=8) as pool:
            self.assertEqual(sum(item is not None for item in pool.map(competing, range(20, 28))), 1)

    def test_interrupted_tasks_are_stuck_and_never_automatically_restarted(self):
        for initial in ("Queued", "Running"):
            with self.subTest(initial=initial):
                issue = 3 if initial == "Queued" else 4
                created, _ = self.store.submit(issue, "Original")
                if initial == "Running":
                    self.store.claim()
                restarted = Store(self.path)
                restarted.recover()
                result, new = restarted.submit(issue, "Original")
                self.assertFalse(new)
                self.assertEqual(result["run_id"], created["run_id"])
                self.assertEqual(result["status"], "Stuck")
                self.assertTrue(result["errors"])
                self.assertIsNone(restarted.claim())
        self.assertEqual(self.post(3, "Revised").status_code, 202)

    def test_an_answer_after_question_has_its_own_run_id(self):
        first = self.post().json
        self.store.claim()
        self.store.finish(first["run_id"], QUESTION)
        self.store.acknowledge(first["run_id"])
        previous = self.store.get(first["run_id"])
        specification = ("Approved spec\n\n## Afklaring til Coding Agent\n\n"
                         "## Spørgsmål fra Coding Agent\n\n- Which option?\n\n"
                         "### Svar fra Isabellabmj (GitHub-kommentar 26)\n\nUse option B.")
        resumed = self.post(12, specification)
        self.assertEqual(resumed.status_code, 202)
        self.assertNotEqual(resumed.json["run_id"], first["run_id"])
        retry = self.post(12, specification)
        self.assertEqual(retry.status_code, 200)
        self.assertEqual(retry.json["run_id"], resumed.json["run_id"])
        claimed = self.store.claim()
        self.assertEqual(claimed["run_id"], resumed.json["run_id"])
        self.assertEqual(claimed["specification"], specification)
        self.assertEqual(self.store.get(first["run_id"]), previous)

    def test_manual_restart_is_idempotent_and_preserves_every_result(self):
        first = self.post().json["run_id"]
        self.store.claim()
        self.store.finish(first, stuck("Original failure"))
        original = self.store.acknowledge(first)
        self.assertEqual(self.post().json, original)
        self.assertIsNone(self.store.claim())
        self.assertEqual(self.post(restart_from=None).status_code, 400)
        self.assertEqual(self.post(99, restart_from=first).status_code, 409)

        with ThreadPoolExecutor(max_workers=8) as pool:
            admissions = list(pool.map(lambda _: self.store.submit(12, "Approved spec", first), range(8)))
        self.assertEqual(sum(created for _, created in admissions), 1)
        second_ids = {row["run_id"] for row, _ in admissions}
        self.assertEqual(len(second_ids), 1)
        second = second_ids.pop()
        self.assertNotEqual(first, second)
        self.assertEqual(self.post(99).status_code, 409)
        self.assertEqual(self.post(restart_from=second).status_code, 409)
        self.assertEqual(self.post(12, "Different", restart_from=first).status_code, 409)

        self.assertEqual(self.store.claim()["run_id"], second)
        self.store.finish(second, stuck("Second failure"))
        self.store = Store(self.path)
        self.client = create_app(self.store, KEY, self.wake.set).test_client()
        replay = self.post(restart_from=first)
        self.assertEqual(replay.status_code, 200)
        self.assertEqual(replay.json["run_id"], second)
        self.assertIsNone(self.store.claim())
        third = self.post(restart_from=second)
        self.assertEqual(third.status_code, 202)
        self.assertNotIn(third.json["run_id"], {first, second})
        self.assertEqual(self.client.get("/tasks/" + first, headers=self.headers).json, original)
        self.assertEqual(self.store.get(second)["errors"], ["Second failure"])

    def test_legacy_database_migration_preserves_acknowledged_results(self):
        path = self.path.with_name("legacy.sqlite3")
        db = sqlite3.connect(path)
        try:
            db.executescript("""
                CREATE TABLE tasks (
                    run_id TEXT PRIMARY KEY, issue_id INTEGER NOT NULL, spec_hash TEXT NOT NULL,
                    specification TEXT NOT NULL, phase TEXT NOT NULL, result TEXT,
                    acknowledged INTEGER NOT NULL DEFAULT 0, UNIQUE (issue_id, spec_hash)
                );
                CREATE UNIQUE INDEX one_active_task
                ON tasks ((1)) WHERE phase IN ('Queued', 'Running');
            """)
            run_id = "a" * 32
            digest = hashlib.sha256(b"Approved spec").hexdigest()
            db.execute("INSERT INTO tasks VALUES (?, 12, ?, 'Approved spec', 'Stuck', ?, 1)",
                       (run_id, digest, json.dumps(stuck("Legacy failure"))))
            db.commit()
        finally:
            db.close()
        migrated = Store(path)
        original = migrated.get(run_id)
        self.assertTrue(original["acknowledged"])
        self.assertEqual(original["errors"], ["Legacy failure"])
        self.assertEqual(migrated.submit(12, "Approved spec"), (original, False))
        restarted, created = migrated.submit(12, "Approved spec", run_id)
        self.assertTrue(created)
        self.assertNotEqual(run_id, restarted["run_id"])
        self.assertEqual(Store(path).get(run_id), original)

    def test_repeated_qa_reapprovals_keep_each_done_result(self):
        run_id = self.post().json["run_id"]
        history = {}
        for summary in ("First QA result", "Second QA result"):
            self.assertEqual(self.store.claim()["run_id"], run_id)
            self.store.finish(run_id, {**DONE, "summary": summary})
            history[run_id] = self.store.acknowledge(run_id)

            restart = self.post(restart_from=run_id)
            self.assertEqual(restart.status_code, 202)
            replay = self.post(restart_from=run_id)
            self.assertEqual(replay.status_code, 200)
            self.assertEqual(replay.json["run_id"], restart.json["run_id"])
            self.assertEqual(self.post(99).status_code, 409)
            run_id = restart.json["run_id"]
            self.assertNotIn(run_id, history)

        reopened = Store(self.path)
        for previous_id, result in history.items():
            self.assertEqual(reopened.get(previous_id), result)

    def test_issue_marked_stuck_after_done_can_restart_then_resume_a_question(self):
        first = self.post().json["run_id"]
        self.store.claim()
        self.store.finish(first, DONE)
        self.assertEqual(self.post(restart_from=first).status_code, 409)
        self.store.acknowledge(first)
        restart = self.post(restart_from=first)
        self.assertEqual(restart.status_code, 202)
        self.assertEqual(self.store.claim()["run_id"], restart.json["run_id"])
        self.store.finish(restart.json["run_id"], QUESTION)
        self.assertEqual(self.post(12, "Approved spec with answer").status_code, 202)
        self.assertEqual(self.store.get(first)["status"], "Done")

    def test_git_codex_and_unexpected_failures_record_safe_stuck_results(self):
        for issue, error, expected in [
            (12, CommandError("Git push exited with code 1"), "Git push exited with code 1"),
            (13, CommandError("Codex timed out after 1800 seconds"), "Codex timed out after 1800 seconds"),
            (14, RuntimeError("private token"), "Runner could not complete the task"),
        ]:
            with self.subTest(issue=issue):
                created, _ = self.store.submit(issue, "Approved")
                stop = Event()

                def fail(_task):
                    stop.set()
                    raise error

                self.wake.set()
                worker_loop(self.store, fail, self.wake, stop)
                self.assertEqual(self.store.get(created["run_id"])["status"], "Stuck")
                self.assertEqual(self.store.get(created["run_id"])["errors"], [expected])


@unittest.skipUnless(shutil.which("git"), "requires Git for local fixtures")
class LocalGit(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.remote = self.root / "fixture.git"
        self.source = self.root / "source"
        self.state = self.root / "state"
        self.state.mkdir()
        self.git("init", "--initial-branch=main", self.source)
        (self.source / "hello.txt").write_text("original", encoding="utf-8")
        self.git("-C", self.source, "add", "hello.txt")
        self.git("-C", self.source, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid",
                 "commit", "-m", "Seed fixture")
        self.git("init", "--bare", "--initial-branch=main", self.remote)
        self.copy_ref(self.source / ".git", "HEAD", self.remote, "refs/heads/main")
        (self.source / "hello.txt").write_text("uncommitted local change", encoding="utf-8")
        self.config = SimpleNamespace(state_dir=self.state, git_exe=shutil.which("git"), docker_exe="fake-docker",
                                      agent_image="fixture", model_volume="fixture-socket", model_name="fixture",
                                      git_name="Runner", git_email="runner@example.invalid", git_token="fake-token")
        self.commands = []
        self.agent_result = DONE
        self.add_git_metadata = False
        self.edit_workspace = lambda work: (work / "hello.txt").write_text("updated", encoding="utf-8")
        self.test_exit = 0

    def git(self, *args):
        completed = subprocess.run(["git", *map(str, args)], cwd=self.root, capture_output=True)
        self.assertEqual(completed.returncode, 0, completed.stderr.decode(errors="replace"))
        return completed.stdout

    def copy_ref(self, source, source_ref, target, target_ref):
        head = self.git("--git-dir", source, "rev-parse", source_ref).decode("ascii").strip()
        objects = source / "objects"
        for obj in objects.glob("*/*"):
            destination = target / "objects" / obj.relative_to(objects)
            if obj.is_file() and not destination.exists():
                destination.parent.mkdir(exist_ok=True)
                shutil.copyfile(obj, destination)
        self.git("--git-dir", target, "update-ref", target_ref, head)

    def invoke(self, args, *, cwd, env, name, timeout=120, data=b"", allowed=(0,), capture=True, **_kwargs):
        self.commands.append((name, args))
        if args[0] == "fake-docker":
            self.assertNotIn("GIT_CONFIG_VALUE_0", env)
            self.assertNotIn("RUNNER_API_KEY", env)
            self.assertNotIn("RUNNER_MEMORY_MCP_TOKEN", env)
            self.assertNotIn("FACTORY_MEMORY_TOKEN", env)
            self.assertNotIn("GIT_ALLOW_PROTOCOL", env)
            if name == "Model socket volume lookup":
                return 0, b'{"Driver":"local","Options":null}'
            if name == "Docker image inspection":
                return 0, b'{"Id":"sha256:fixture","Config":{"Volumes":null}}'
            if name == "Docker container creation":
                self.assertIn("--network=none", args)
                self.assertIn("--cap-drop=ALL", args)
                self.assertIn("--pull=never", args)
                self.assertIn("--user=10001:10001", args)
                if "--mount" in args:
                    self.assertEqual(args[args.index("--mount") + 1],
                                     "type=volume,source=fixture-socket,target=/model,readonly,volume-nocopy")
            if name == "Docker snapshot upload":
                self.container_work = Path(args[-2])
                self.assertFalse((self.container_work / ".git").exists())
            if name == "Codex":
                self.assertEqual(timeout, 1800)
                self.assertFalse(capture)
                self.assertIn(b"Approved fixture specification", data)
                if self.add_git_metadata:
                    (self.container_work / ".git").mkdir()
                self.edit_workspace(self.container_work)
            if name in ("Docker result download", "Docker workspace download"):
                buffer = io.BytesIO()
                with tarfile.open(fileobj=buffer, mode="w") as archive:
                    if name == "Docker workspace download":
                        archive.add(self.container_work, arcname="workspace")
                    else:
                        result = json.dumps(self.agent_result).encode()
                        member = tarfile.TarInfo("result.json")
                        member.size = len(result)
                        archive.addfile(member, io.BytesIO(result))
                return 0, buffer.getvalue()
            if name == "Python (products/calculator) tests":
                self.assertEqual(args[-7:], ["-B", "-m", "unittest", "discover", "-s",
                                             "products/calculator", "-v"])
                self.assertTrue((self.container_work / "products/calculator/test_fixture.py").is_file())
                failure = b"FAIL: test_add (test_fixture.Calculator.test_add)\nprivate traceback\n"
                return self.test_exit, (failure if self.test_exit else b"") + b"Ran 1 test in 0.001s\n"
            return 0, b""
        self.assertEqual(env["GIT_ALLOW_PROTOCOL"], "https")
        if name in ("Git clone", "Git push"):
            self.assertEqual(env["GIT_CONFIG_VALUE_0"], "Authorization: Basic eC1hY2Nlc3MtdG9rZW46ZmFrZS10b2tlbg==")
        else:
            self.assertNotIn("GIT_CONFIG_VALUE_0", env)
        if name == "Git clone":
            # Simulate transport while keeping real index, diff, and checkout operations.
            self.assertEqual(args[-2], REPOSITORY)
            checkout = args[-1]
            self.git("init", "--initial-branch=main", checkout)
            refs = self.git("--git-dir", self.remote, "for-each-ref", "--format=%(refname)",
                            "refs/heads").decode("ascii").splitlines()
            for ref in refs:
                self.copy_ref(self.remote, ref, checkout / ".git",
                              "refs/remotes/origin/" + ref.removeprefix("refs/heads/"))
            return 0, b""
        if name == "Git push":
            ref = args[-1].removeprefix("HEAD:")
            self.copy_ref(cwd / ".git", "HEAD", self.remote, ref)
            return 0, b""
        completed = subprocess.run(args, cwd=cwd, env=env,
                                   capture_output=True, check=False)
        if completed.returncode not in allowed:
            self.fail(f"{name}: {completed.stderr.decode(errors='replace')}")
        return completed.returncode, completed.stdout

    def develop(self):
        return Development(self.config, SimpleNamespace(run=self.invoke))(
            {"issue_id": 12, "specification": "Approved fixture specification"},
        )

    def test_creates_then_reuses_only_the_numbered_branch(self):
        base = self.git("--git-dir", self.remote, "rev-parse", "main")
        expected = dict(DONE, validation={"changed_files": 1, "tests": [], "flagged": False})
        self.assertEqual(self.develop(), expected)
        first = self.git("--git-dir", self.remote, "rev-parse", "issue-12").strip()
        self.edit_workspace = lambda work: (work / "hello.txt").write_text("second edit", encoding="utf-8")
        self.assertEqual(self.develop(), expected)
        parent = self.git("--git-dir", self.remote, "rev-parse", "issue-12^").strip()
        self.assertEqual(parent, first)
        self.assertEqual(self.git("--git-dir", self.remote, "rev-parse", "main"), base)
        self.assertEqual((self.source / "hello.txt").read_text(), "uncommitted local change")
        pushes = [args for name, args in self.commands if name == "Git push"]
        self.assertEqual(len(pushes), 2)
        for push in pushes:
            self.assertEqual(push[-2:], [REPOSITORY, "HEAD:refs/heads/issue-12"])
            self.assertNotIn("--force", push)
        names = [name for name, _ in self.commands]
        self.assertLess(names.index("Docker agent stop"), names.index("Docker workspace download"))
        self.assertLess(names.index("Docker container cleanup"), names.index("Git stage"))

    def test_no_changes_returns_stuck_without_publishing(self):
        self.edit_workspace = lambda work: None
        result = self.develop()
        self.assertEqual(result["status"], "Stuck")
        self.assertIn("no changes", result["errors"][0])
        self.assertFalse(any(name in ("Git commit", "Git push") for name, _ in self.commands))

    def test_validates_before_publishing_and_flags_existing_test_or_github_changes(self):
        def add_test(work):
            test = work / "products/calculator/test_fixture.py"
            test.parent.mkdir(parents=True)
            test.write_text("# new test", encoding="utf-8")

        self.edit_workspace = add_test
        self.test_exit = 1
        result = self.develop()
        self.assertEqual(result["status"], "Stuck")
        self.assertIn("exit 1", result["errors"][0])
        self.assertIn("FAIL test_fixture.Calculator.test_add", result["errors"][0])
        self.assertNotIn("private traceback", result["errors"][0])
        self.assertFalse(any(name in ("Git commit", "Git push") for name, _ in self.commands))

        self.commands.clear()
        self.test_exit = 0
        result = self.develop()
        self.assertEqual(result["validation"], {"changed_files": 1, "flagged": False,
                                               "tests": ["Python (products/calculator): passed (exit 0), 1 tests"]})
        names = [name for name, _ in self.commands]
        self.assertLess(names.index("Python (products/calculator) tests"), names.index("Git commit"))

        self.edit_workspace = lambda work: (work / "products/calculator/test_fixture.py").write_text(
            "# changed existing test", encoding="utf-8")
        self.assertTrue(self.develop()["validation"]["flagged"])

        def add_workflow(work):
            workflow = work / ".github/workflows/fixture.yml"
            workflow.parent.mkdir(parents=True)
            workflow.write_text("# new workflow", encoding="utf-8")

        self.edit_workspace = add_workflow
        self.assertTrue(self.develop()["validation"]["flagged"])

    def test_question_does_not_commit_or_push(self):
        self.agent_result = QUESTION
        self.assertEqual(self.develop(), QUESTION)
        self.assertFalse(any(name in ("Git commit", "Git push") for name, _ in self.commands))

    def test_agent_created_git_metadata_prevents_publishing(self):
        self.add_git_metadata = True
        with self.assertRaisesRegex(CommandError, "Git metadata"):
            self.develop()
        self.assertFalse(any(name in ("Git stage", "Git commit", "Git push") for name, _ in self.commands))

    def test_refuses_main_before_invoking_any_git_or_agent_command(self):
        develop = Development(self.config, SimpleNamespace(run=self.invoke))
        with self.assertRaisesRegex(CommandError, "numbered issue branches"):
            develop.run_task(self.state, "main", "Approved fixture specification")
        self.assertEqual(self.commands, [])

    def test_invalid_result_is_rejected(self):
        output = self.root / "invalid.json"
        output.write_text('{"status":"Done","summary":"ok","questions":[],"errors":["failed"]}')
        with self.assertRaises(CommandError):
            read_result(output)

    def test_invalid_agent_result_is_returned_as_stuck_without_publishing(self):
        self.agent_result = dict(DONE, errors=["secret-agent-output"])
        store = Store(self.root / "tasks.sqlite3")
        wake, stop = Event(), Event()
        client = create_app(store, KEY, wake.set).test_client()
        headers = {"X-API-Key": KEY}
        response = client.post("/tasks", headers=headers, json={
            "issue_id": 12, "specification": "Approved fixture specification",
        })
        self.assertEqual(response.status_code, 202)

        def develop(task):
            try:
                return Development(self.config, SimpleNamespace(run=self.invoke))(task)
            finally:
                stop.set()

        worker_loop(store, develop, wake, stop)
        result = client.get(response.headers["Location"], headers=headers).json
        self.assertEqual(result["status"], "Stuck")
        self.assertEqual(result["errors"], ["Codex result with status Done requires empty questions and errors arrays"])
        self.assertEqual(result["questions"], [])
        self.assertNotIn("secret-agent-output", json.dumps(result))
        self.assertFalse(any(name in ("Git stage", "Git commit", "Git push") for name, _ in self.commands))


class ResultValidation(unittest.TestCase):
    def test_reports_read_encoding_and_json_errors_without_raw_output(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "result.json"
            with self.assertRaisesRegex(CommandError, "file could not be read"):
                read_result(path)
            for content, rule in [
                (b"\xff", "encoded as UTF-8"),
                (b"secret-agent-output", "valid JSON"),
            ]:
                with self.subTest(rule=rule):
                    path.write_bytes(content)
                    with self.assertRaisesRegex(CommandError, rule) as raised:
                        read_result(path)
                    self.assertNotIn("secret-agent-output", str(raised.exception))

    def test_invalid_results_identify_the_existing_rule(self):
        cases = [
            ([], "JSON object"),
            *[({key: value for key, value in DONE.items() if key != field},
               f"missing required field '{field}'") for field in DONE],
            (dict(DONE, **{"secret-agent-output": True}), "unexpected fields"),
            (dict(DONE, status="secret-agent-output"), "status must be Done, Question, or Stuck"),
            (dict(DONE, summary=4), "summary must be a nonblank string"),
            (dict(DONE, summary=" \t"), "summary must be a nonblank string"),
            *[(dict(DONE, **{field: value}), f"{field} {rule}")
              for field in ("questions", "errors")
              for value, rule in [
                  ("secret-agent-output", "must be an array"),
                  ([3], "entries must be nonblank strings"),
                  ([" "], "entries must be nonblank strings"),
              ]],
            (dict(DONE, questions=["Why?"]), "Done requires empty questions and errors arrays"),
            (dict(DONE, errors=["secret-agent-output"]), "Done requires empty questions and errors arrays"),
            (dict(DONE, status="Question"), "Question requires at least one question"),
            (dict(DONE, status="Stuck"), "Stuck requires at least one error description"),
        ]
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "result.json"
            for result, rule in cases:
                with self.subTest(rule=rule):
                    path.write_text(json.dumps(result), encoding="utf-8")
                    with self.assertRaisesRegex(CommandError, rule) as raised:
                        read_result(path)
                    self.assertNotIn("secret-agent-output", str(raised.exception))

    def test_valid_results_are_returned_unchanged(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "result.json"
            for result in [
                dict(DONE, summary="Implemented. The live n8n instance was unavailable for testing."),
                QUESTION,
                dict(QUESTION, errors=["Context for the question"]),
                dict(DONE, status="Stuck", errors=["Implementation failed"]),
                dict(QUESTION, status="Stuck", errors=["Implementation failed"]),
            ]:
                with self.subTest(status=result["status"]):
                    path.write_text(json.dumps(result), encoding="utf-8")
                    self.assertEqual(read_result(path), result)


@unittest.skipUnless(os.name == "nt", "requires Windows Job Objects")
class WindowsProcess(unittest.TestCase):
    def test_timeout_stops_a_real_descendant(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            marker = root / "descendant-started"
            late = root / "descendant-survived"
            child_code = (
                f"from pathlib import Path; import time; Path({str(marker)!r}).touch(); "
                f"time.sleep(3); Path({str(late)!r}).touch()"
            )
            parent_code = f"import subprocess,sys,time; subprocess.Popen([sys.executable,'-c',{child_code!r}]); time.sleep(30)"
            run = CommandRunner("Global\\RunnerTest-" + uuid.uuid4().hex)
            with self.assertRaisesRegex(CommandError, "timed out"):
                run.run([sys.executable, "-c", parent_code], cwd=root,
                        env=windows_environment(), scratch=root, name="Fixture", timeout=1.5)
            self.assertTrue(marker.exists())
            time.sleep(3)
            self.assertFalse(late.exists())
            self.assertEqual(list(root.iterdir()), [marker])

    def test_command_capture_closes_temporary_files(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            run = CommandRunner("Global\\RunnerTest-" + uuid.uuid4().hex)
            code = "import sys; sys.stdout.buffer.write(sys.stdin.buffer.read())"
            status, stdout = run.run([sys.executable, "-c", code], cwd=root,
                                     env=windows_environment(), scratch=root, name="Fixture",
                                     data=b"test\x00input")
            self.assertEqual((status, stdout), (0, b"test\x00input"))
            self.assertEqual(list(root.iterdir()), [])

    def test_secondary_cleanup_error_does_not_replace_timeout(self):
        stop = WindowsJob.stop

        def stop_then_fail(job):
            stop(job)
            raise PermissionError("fixture cleanup failure")

        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            run = CommandRunner("Global\\RunnerTest-" + uuid.uuid4().hex)
            with patch.object(WindowsJob, "stop", stop_then_fail), self.assertLogs(level="ERROR") as logs:
                with self.assertRaisesRegex(CommandError, "timed out") as raised:
                    run.run([sys.executable, "-c", "import time; time.sleep(30)"], cwd=root,
                            env=windows_environment(), scratch=root, name="Fixture", timeout=0.2)
            self.assertIsInstance(raised.exception.__cause__, subprocess.TimeoutExpired)
            self.assertIn("Command cleanup also failed (PermissionError)", logs.output[0])
            self.assertEqual(list(root.iterdir()), [])

    def test_second_runner_cannot_open_the_same_storage(self):
        with tempfile.TemporaryDirectory() as directory, exclusive_runner(Path(directory)):
            with self.assertRaisesRegex(RuntimeError, "Another Runner"):
                with exclusive_runner(Path(directory)):
                    self.fail("Duplicate Runner acquired ownership")
