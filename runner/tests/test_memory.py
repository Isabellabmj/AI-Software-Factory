from pathlib import Path
import unittest


class MemoryConfigTests(unittest.TestCase):
    def test_scoped_tool_without_credentials(self):
        launcher = (Path(__file__).parents[1] / "docker/factory-codex").read_text()
        self.assertIn("if test -S /model/memory.sock", launcher)
        self.assertIn("bind=127.0.0.1,reuseaddr,fork UNIX-CONNECT:/model/memory.sock", launcher)
        self.assertIn('mcp_servers.task_memory.url="http://127.0.0.1:8767/mcp"', launcher)
        self.assertIn('mcp_servers.task_memory.enabled_tools=["search_past_tasks"]', launcher)
        self.assertIn("mcp_servers.task_memory.required=false", launcher)
        self.assertIn("mcp_servers.task_memory.tool_timeout_sec=45", launcher)
        self.assertNotIn("TOKEN", launcher)
        self.assertNotIn("bearer_token_env_var", launcher)
