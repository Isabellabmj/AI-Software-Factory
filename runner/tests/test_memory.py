import os
import unittest
from unittest.mock import patch

from runner.development import task_memory_args


class MemoryConfigTests(unittest.TestCase):
    @patch.dict(os.environ, {"RUNNER_MEMORY_MCP_URL": "https://factory.example/mcp/task-memory",
                             "RUNNER_MEMORY_MCP_TOKEN": "fixture-secret"})
    def test_scoped_token_and_tool(self):
        env = {}
        args = task_memory_args(env)
        self.assertEqual(env, {"FACTORY_MEMORY_TOKEN": "fixture-secret"})
        self.assertNotIn("fixture-secret", str(args))
        self.assertIn('shell_environment_policy.exclude=["FACTORY_MEMORY_TOKEN"]', args)
        self.assertIn('mcp_servers.task_memory.enabled_tools=["search_past_tasks"]', args)
        self.assertIn("mcp_servers.task_memory.required=false", args)

    def test_local_http_keeps_bearer_auth(self):
        for host in ("localhost", "127.0.0.1"):
            url = f"http://{host}:5678/mcp/task-memory"
            with self.subTest(host=host), patch.dict(
                os.environ, RUNNER_MEMORY_MCP_URL=url, RUNNER_MEMORY_MCP_TOKEN="fixture-secret"
            ):
                env = {}
                args = task_memory_args(env)
                self.assertIn(f'mcp_servers.task_memory.url="{url}"', args)
                self.assertIn('mcp_servers.task_memory.bearer_token_env_var="FACTORY_MEMORY_TOKEN"', args)
                self.assertEqual(env, {"FACTORY_MEMORY_TOKEN": "fixture-secret"})
                self.assertNotIn("fixture-secret", str(args))

    def test_missing_credentials_or_insecure_endpoint_disable_memory(self):
        for url, token in [("https://factory.example/mcp", ""), ("", "key"),
                           ("http://localhost/mcp", " "),
                           ("http://localhost.example/mcp", "key"),
                           ("http://127.0.0.2/mcp", "key"),
                           ("http://localhost@factory.example/mcp", "key"),
                           ("http://user@localhost/mcp", "key"),
                           ("http://localhost:99999/mcp", "key"),
                           ("http://localhost/mcp?token=x", "key"),
                           ("http://127.0.0.1/mcp#fragment", "key"),
                           ("ftp://localhost/mcp", "key"),
                           ("http://factory.example/mcp", "key"), ("https://user@host", "key")]:
            with patch.dict(os.environ, RUNNER_MEMORY_MCP_URL=url, RUNNER_MEMORY_MCP_TOKEN=token):
                env = {}
                self.assertEqual(task_memory_args(env), [])
                self.assertEqual(env, {})
