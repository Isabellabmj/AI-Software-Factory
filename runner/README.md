# Python Runner

The Runner accepts an approved specification over HTTP, runs Codex in a sandboxed snapshot of `Isabellabmj/AI-Software-Factory`, and publishes completed changes to `issue-N`. It uses Flask, Waitress, SQLite, and Windows Job Objects. n8n integration is a separate task.

## Install on Windows

From the repository root, with Python 3.12 or newer, Git for Windows, and an authenticated native Codex CLI installed:

```powershell
python -m venv runner/.venv
& runner/.venv/Scripts/python.exe -m pip install -r runner/requirements.txt
& runner/.venv/Scripts/python.exe -m runner
```

Set these settings in the Runner process environment before the last command. Supply secret values through your environment or a secret store and keep them out of source control and shell history.

| Environment variable | Purpose |
| --- | --- |
| `RUNNER_API_KEY` | Required random API key, at least 32 ASCII characters. |
| `RUNNER_GIT_TOKEN` | Required GitHub token restricted to the factory repository with Contents read/write, Pull requests read and Issues read. |
| `RUNNER_GIT_NAME`, `RUNNER_GIT_EMAIL` | Required Git commit identity. |
| `RUNNER_CODEX_EXE`, `RUNNER_GIT_EXE` | Absolute paths to native Windows executables. Defaults to `codex.exe` and `git.exe` on PATH. Use the actual Codex executable, since npm's `.cmd` shim requires a shell. |
| `RUNNER_CODEX_HOME` | Codex authentication directory. Defaults to the current Windows user's `.codex`. Log in to Codex for that Windows account and directory before starting the Runner. |
| `RUNNER_WINDOWS_SANDBOX` | `mxc` by default. Use `elevated` only if that sandbox has already been provisioned on the host. |
| `RUNNER_STATE_DIR` | Local persistent directory outside the source checkout. Default is `%LOCALAPPDATA%\AI-Software-Factory-Runner`. Use the same directory every time. |
| `RUNNER_BIND`, `RUNNER_PORT` | Default `127.0.0.1:8765`. For Docker Desktop, use a Windows address reachable by the container via `http://host.docker.internal:8765`. If binding to `0.0.0.0`, restrict the port with Windows Firewall to trusted clients. |

Use a dedicated Windows account with no unrelated repository or personal credentials if possible. Keep the state directory local, writable only by trusted users, and outside Codex's writable workspace. Limit network access to the Runner because plain HTTP does not encrypt the API key. Keep GitHub protection for `main` enabled. Codex requires a working Windows sandbox and compatible CLI. The CLI options were inspected with version 0.174.0. [Windows sandbox setup and compatibility](https://learn.chatgpt.com/docs/windows/windows-sandbox)

## HTTP contract

Send `X-API-Key` on all requests. The body of `POST /tasks` must be JSON with these required fields.

```json
{"issue_id": 11, "specification": "The approved specification in Markdown"}
```

- `POST /tasks` returns `202` for newly accepted work and a `Location` header for the task result. Exact repeats return `200` with the original run ID and current result. The issue ID must be a positive JSON integer within the safe integer range, and the specification is limited to 64 KiB of UTF-8.
- If another task is queued or running, new work returns `409`. Repeat the same request later. The same issue can be submitted with a different specification after `Question` or `Stuck`. When the latest run is `Done`, an ordinary submission with a new specification returns `409`.
- After a manual approval from `Stuck` or `Your QA`, Start Task may include `restart_from`, the latest run ID for the issue. The Runner accepts a `Stuck` run or an acknowledged `Done` or `Question` run for the existing restart path. Start Task requires a processed `Done` result for a `Your QA` reapproval. The first request creates a fresh run even with the same specification. Repeating the same request returns that run. Reusing the predecessor with different input returns `409`.
- `GET /tasks/<run_id>` returns `run_id`, `issue_id`, `branch`, `status`, `summary`, `questions`, `errors`, and `acknowledged`. Pending statuses are `Queued` and `Running`. Final statuses are `Done`, `Question`, and `Stuck`.
- Runs that reach test validation also return `validation` with `changed_files`, a count of the staged changes, `tests`, the Runner's test outcomes, and `flagged`, a review indicator used by Collect Results.
- If an issue closes while a dispatch is still pending, Start Task repeats its persisted request with `recover_only: true`. The same submission identity, including `restart_from` when present, returns the existing run with `200` or an explicit lookup miss with `404`. This mode never queues work. Deploy the updated Runner before activating the updated Start Task workflow so it can resolve these pending dispatches.
- After consuming a final result, the client can send `POST /tasks/<run_id>/ack`. Acknowledgement is idempotent. The Runner retains results and deduplication records even after acknowledgement.

## Execution and recovery

- One Runner process owns the state directory. A SQLite transaction and a database constraint enforce at most one queued or running task. A background worker claims accepted tasks. Use one state directory for this repository on this host. Independent Runner installations do not coordinate.
- The Runner clones the fixed HTTPS repository into a temporary directory, checks out a local `issue-N` branch from the remote branch if it exists or from remote `main` otherwise, and exports tracked files to a separate sandbox workspace. Codex has no Git metadata or Runner Git token. Git links and submodules are unsupported. After an agent reports `Done`, the Runner checks the Git index. An empty diff or unsuccessful test run yields `Stuck`. After validation succeeds, Git commits the staged files and pushes explicitly to `refs/heads/issue-N` without force.
- The Runner exports staged files to a separate test snapshot and runs fixed commands in the Codex Windows sandbox with network access disabled. The Node.js suite uses `node --test` and requires Node.js 24 on PATH. The Runner uses its own Python interpreter for `unittest discover` in `runner/tests` and `products/calculator` when those suites are present before or after the changes. Each suite has a five-minute timeout. Test reports include exit status and the test count when the framework reports one.
- Codex runs non-interactively with `workspace-write` and approvals set to `never`. The process gate waits for Windows Job Object assignment before starting each command. A timeout ends the Codex job and its child processes after the 30-minute deadline. Git commands have a separate two-minute timeout per command.
- On restart, interrupted or queued work is recorded as `Stuck` and never replayed automatically. If interruption occurred during a push, the branch may already have changed. Check GitHub before submitting a revised specification. A failed runtime command stores a sanitized error rather than raw process output. An abrupt shutdown may leave a temporary task directory under the state directory. Remove remnants only after the Runner and its child processes have stopped.
- The API key authorizes task submission but cannot establish whether a specification was approved by a human. Give it only to trusted callers. Protect the SQLite file, which includes approved specifications and results. Review published changes before using them.

## Tests

From the repository root:

```powershell
& runner/.venv/Scripts/python.exe -m unittest discover -s runner/tests -v
```

The tests use temporary SQLite databases, a local Git fixture, a fake Codex command, and real Windows process fixtures. They do not make AI calls or access GitHub. Live verification with the configured Codex sandbox, GitHub credentials, and Docker Desktop networking is separate.

## QA feedback on an existing pull request

On the open PR from `issue-N` into `main`, post a comment in Conversation or select a line under Files changed and publish a review comment. Submit pending reviews before reapproval. Check that the text appears in Conversation or beside the intended line. Remove `Your QA` from the original issue and add `Approved`.

Start Task sends the existing restart request. When the Runner claims a task with a previous Done run for that issue, it reads all published conversation and inline comments from the matching open PR, including replies and older discussions. It sends these to Codex separately from the stored specification in the same prompt. Empty discussions are valid. The Runner uses the existing branch and Collect Results reuses the PR. Verify that the correction appears on that PR.

A missing or ambiguous open PR, missing branch or incomplete GitHub response produces Stuck before Codex runs. Check repository permissions and branch state, then replace `Stuck` with `Approved` to retry. The Runner fetches comments again, including after a clarification.
