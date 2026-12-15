import io
import tarfile
import json
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

from runner.development import Development
from runner.feedback import REPO
from runner.store import Store


PULL = {"number": 45, "state": "open", "base": {"ref": "main"},
        "head": {"ref": "issue-12", "repo": {"full_name": REPO}}}
COMMENT = {"id": 8, "body": "Keep the title", "user": {"login": "qa"}}
INLINE = dict(COMMENT, id=9, body="Fix rounding", path="price.py", line=None, original_line=17)


def response(records, status=200, link=""):
    result = Mock(status=status)
    result.read.return_value = json.dumps(records).encode()
    result.getheader.return_value = link
    return result


class Feedback(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        root = Path(directory.name)
        self.store = Store(root / "tasks.db")
        first, _ = self.store.submit(12, "Approved")
        self.assertFalse(self.store.claim()["requires_feedback"])
        self.store.finish(first["run_id"], {"status": "Done"})
        self.store.acknowledge(first["run_id"])
        self.store.submit(12, "Approved", first["run_id"])
        self.task = self.store.claim()
        self.commands = Mock()
        config = SimpleNamespace(state_dir=root, git_token="private-token", git_exe="git",
                                 docker_exe="docker", model_volume="fixture", agent_image="fixture", model_name="fixture")
        self.develop = Development(config, self.commands)
        connection = patch("runner.feedback.HTTPSConnection")
        self.http = connection.start().return_value
        self.addCleanup(connection.stop)

    def test_codex_receives_paginated_conversation_and_inline_context(self):
        self.http.getresponse.side_effect = [
            response([PULL]), response([COMMENT], link='<ignored>; rel="next"'),
            response([dict(COMMENT, id=10, body="Keep units")]), response([INLINE]),
        ]

        def invoke(args, *, name, **kwargs):
            if name == "Git checkout":
                self.assertIn("refs/remotes/origin/issue-12", args)
            if name == "Model socket volume lookup":
                return 0, b'{"Driver":"local","Options":null}'
            if name == "Docker image inspection":
                return 0, b'{"Id":"fixture","Config":{}}'
            if name == "Codex":
                self.assertIn("/usr/local/bin/factory-codex", args)
                prompt = kwargs["data"].decode()
                self.assertIn("Approved", prompt)
                self.assertIn("PR #45", prompt)
                self.assertNotIn("private-token", prompt)
                comments = json.loads(prompt.splitlines()[-1])
                self.assertEqual([c["body"] for c in comments], ["Keep the title", "Keep units", "Fix rounding"])
                self.assertEqual(comments[-1]["path"], "price.py")
                self.assertEqual(comments[-1]["original_line"], 17)
            if name == "Docker result download":
                data = json.dumps({
                    "status": "Question", "questions": ["Which precision?"], "summary": "Clarify", "errors": [],
                }).encode()
                buffer = io.BytesIO()
                with tarfile.open(fileobj=buffer, mode="w") as archive:
                    member = tarfile.TarInfo("result.json")
                    member.size = len(data)
                    archive.addfile(member, io.BytesIO(data))
                return 0, buffer.getvalue()
            return 0, b""

        self.commands.run.side_effect = invoke
        self.assertEqual(self.develop(self.task)["status"], "Question")
        urls = [call.args[1] for call in self.http.request.call_args_list]
        self.assertIn("head=Isabellabmj%3Aissue-12", urls[0])
        self.assertIn("/issues/45/comments?per_page=100&page=2", urls[2])
        self.assertIn("/pulls/45/comments?", urls[3])

    def test_incomplete_feedback_stops_before_commands_and_retry_still_requires_feedback(self):
        for replies in ([response([])], [response([PULL]), TimeoutError()],
                        [response([PULL]), response([]), response({}, 403)],
                        [response([PULL]), response([COMMENT]), response([{}])]):
            self.http.getresponse.side_effect = replies
            result = self.develop(self.task)
            self.assertEqual(result["status"], "Stuck")
            self.assertTrue(result["errors"])
            self.commands.run.assert_not_called()
        self.store.finish(self.task["run_id"], result)
        self.store.submit(12, "Approved", self.task["run_id"])
        self.assertTrue(self.store.claim()["requires_feedback"])

    def test_empty_discussion_is_valid_but_missing_branch_stops_work(self):
        self.http.getresponse.side_effect = [response([PULL]), response([]), response([])]
        self.commands.run.side_effect = [(0, b""), (0, b""), (1, b"")]
        result = self.develop(self.task)
        self.assertEqual(result["status"], "Stuck")
        self.assertIn("branch", result["errors"][0])
        self.assertEqual(self.commands.run.call_count, 3)
