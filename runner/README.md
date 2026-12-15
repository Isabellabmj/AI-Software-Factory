# Python Runner

The Runner accepts an approved specification over HTTP, runs Codex in a sandboxed snapshot of `Isabellabmj/AI-Software-Factory`, and publishes completed changes to `issue-N`. It uses Flask, Waitress, SQLite, and Windows Job Objects.

## Install on Windows

From the repository root, with Python 3.12 or newer, Git for Windows, and Docker Desktop running Linux containers. Build the trusted image and set up the model socket as described below before starting the Runner.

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
| `RUNNER_GIT_EXE`, `RUNNER_DOCKER_EXE` | Optional absolute paths to native Windows executables. Defaults to `git.exe` and `docker.exe` on PATH. The Runner connects to the Docker Desktop Linux engine. |
| `RUNNER_AGENT_IMAGE` | Trusted, locally built image. Defaults to `factory-agent:local`. |
| `RUNNER_MODEL_VOLUME` | Dedicated Docker local volume containing the model socket. Defaults to `factory-model-socket`. |
| `RUNNER_MODEL_NAME` | Required model ID served by the Responses endpoint. |
| `RUNNER_STATE_DIR` | Local persistent directory outside the source checkout. Default is `%LOCALAPPDATA%\AI-Software-Factory-Runner`. Use the same directory every time. |
| `RUNNER_BIND`, `RUNNER_PORT` | Default `127.0.0.1:8765`. For Docker Desktop, use a Windows address reachable by the container via `http://host.docker.internal:8765`. If binding to `0.0.0.0`, restrict the port with Windows Firewall to trusted clients. |

Use a dedicated Windows account with no unrelated repository or personal credentials if possible. Keep the state directory local, writable only by trusted users, and outside Codex's writable workspace. Limit network access to the Runner because plain HTTP does not encrypt the API key. Keep GitHub protection for `main` enabled.

## Docker image and model socket

Build from a trusted checkout. The build downloads runtime dependencies. The Runner uses the resulting local image with pulls disabled during tasks.

```powershell
docker --context desktop-linux build -f runner/Dockerfile -t factory-agent:local .
docker --context desktop-linux volume create factory-model-socket
```

Use a dedicated OpenAI project with usage alerts and a restricted API key allowing Responses creation and model listing. API usage is metered, including the live Codex test. The specification and repository content selected by Codex can be sent to OpenAI. Keep secrets out of tracked files and prompts. Use a Responses model available to the project that supports Codex tools, streaming and structured output. Set the same exact `RUNNER_MODEL_NAME` in the Runner and relay shells.

Start the trusted relay in a separate PowerShell session with `OPENAI_API_KEY` injected by your secret manager. Only the relay needs that key. Docker administrators can inspect its environment. Keep GitHub credentials in the Runner session only. Replace any previous local model relay before starting tasks.

```powershell
$env:RUNNER_MODEL_NAME = "gpt-5.2-codex"  # example, match the Runner
docker --context desktop-linux run -d --name factory-model-relay --pull=never `
  --network bridge --cap-drop=ALL --security-opt=no-new-privileges `
  --user 0:0 --read-only --entrypoint node `
  --env OPENAI_API_KEY --env RUNNER_MODEL_NAME `
  --mount type=volume,source=factory-model-socket,target=/model,volume-nocopy `
  factory-agent:local /usr/local/lib/factory/model-relay.cjs /model/responses.sock
docker --context desktop-linux logs factory-model-relay
```

The model relay needs outbound DNS and HTTPS to `api.openai.com:443`. It listens exclusively on the Unix socket, publishes no ports and accepts only `POST /v1/responses` and `GET /v1/models`. It supplies its own bearer header, discards client headers, refuses redirects and suppresses upstream error bodies. A 401 indicates a credential problem. Check project permissions for a 403. Inference requires a JSON object with a content length up to 16 MiB. The relay pins the model, sets `store: false`, blocks hosted tools, remote media and stored conversation references, and streams responses. Codex web search is disabled. Local function and custom tools run inside the agent.

For image updates or key rotation, pause tasks, stop and remove the old relay container and repeat the launch with the new settings. If a stale socket remains, create a fresh dedicated volume and use its name in the relay mount and `RUNNER_MODEL_VOLUME`. Revoke the old key after rotation.

Use a dedicated volume that contains only responses.sock and optionally memory.sock. Restrict Docker engine access to trusted operators. Keep the model relay and the image under operator control. The agent uses `--network=none` and connects to the socket through a loopback listener. It receives the socket volume read-only and has no bind mounts, host environment, Docker engine socket, or published ports. The Runner supplies the tracked snapshot, specification, applicable QA comments and result schema. The agent runs as an unprivileged Linux user with all capabilities dropped. Codex uses the container as its sandbox boundary. The Runner passes the GitHub token to its controlled clone and push commands and uses it for host-side GitHub feedback requests.

## Optional MCP Task Memory

Configure the [read-only n8n workflow](../docs/task-memory.md) first. Rebuild the image above and inject `RUNNER_MEMORY_MCP_URL` and `RUNNER_MEMORY_MCP_TOKEN` (raw bearer token) only in a separate trusted memory relay session. Use a fixed HTTPS production URL without credentials, query or fragment. HTTP is accepted only on localhost or 127.0.0.1 inside the relay container, which cannot reach Windows localhost. Docker administrators can inspect the relay environment.

```powershell
docker --context desktop-linux run -d --name factory-memory-relay --pull=never `
  --network bridge --cap-drop=ALL --security-opt=no-new-privileges `
  --user 0:0 --read-only --entrypoint node `
  --env RUNNER_MEMORY_MCP_URL --env RUNNER_MEMORY_MCP_TOKEN `
  --mount type=volume,source=factory-model-socket,target=/model,volume-nocopy `
  factory-agent:local /usr/local/lib/factory/memory-relay.cjs
```

The relay opens only `memory.sock`. Codex reaches it via container loopback on port 8767 with `--network=none`. The relay accepts MCP initialization, ping, tool listing and only `search_past_tasks` calls with a single query. It supplies authentication, rejects redirects and suppresses upstream errors. Any agent process can use this socket, so restrict the upstream account to read-only search and keep sensitive data out of queries. Treat results as untrusted. No memory credentials enter the Runner, model relay, agent or validation containers.

Omit the memory relay to disable search. Codex can continue if the service fails. Pause tasks before stopping or replacing either relay. If a stale socket remains, use a fresh volume for both relays and update the Runner volume setting.

## HTTP contract

Send `X-API-Key` on all requests. The body of `POST /tasks` must be JSON with these required fields.

```json
{"issue_id": 11, "specification": "The approved specification in Markdown"}
```

- `POST /tasks` returns `202` for newly accepted work and a `Location` header for the task result. Exact repeats return `200` with the original run ID and current result. The issue ID must be a positive JSON integer within the safe integer range, and the specification is limited to 64 KiB of UTF-8.
- If another task is queued or running, new work returns `409`. Repeat the same request later. The same issue can be submitted with a different specification after `Question` or `Stuck`. When the latest run is `Done`, an ordinary submission with a new specification returns `409`.
- After a manual approval from `Stuck` or `Your QA`, Start Task may include `restart_from`, the latest run ID for the issue. The Runner accepts a `Stuck` run or an acknowledged `Done` or `Question` run for the existing restart path. Start Task requires a processed `Done` result for a `Your QA` reapproval. The first request creates a fresh run even with the same specification. Repeating the same request returns that run. Reusing the predecessor with different input returns `409`.
- `GET /tasks/<run_id>` returns `run_id`, `issue_id`, `branch`, `status`, `summary`, `questions`, `errors`, and `acknowledged`. Pending statuses are `Queued` and `Running`. Final statuses are `Done`, `Question`, and `Stuck`.
- Authenticated `GET /history` supplies the Metrics workflow with run and issue IDs, status, question count and elapsed seconds.
- Runs that reach test validation also return `validation` with `changed_files`, a count of the staged changes, `tests`, the Runner's test outcomes, and `flagged`, a review indicator used by Collect Results. On Python suite failures, the report includes up to five unittest failure or error identifiers when present in the captured output. Tracebacks and arbitrary command output stay out of task results.
- If an issue closes while a dispatch is still pending, Start Task repeats its persisted request with `recover_only: true`. The same submission identity, including `restart_from` when present, returns the existing run with `200` or an explicit lookup miss with `404`. This mode never queues work. Deploy the updated Runner before activating the updated Start Task workflow so it can resolve these pending dispatches.
- After consuming a final result, the client can send `POST /tasks/<run_id>/ack`. Acknowledgement is idempotent. The Runner retains results and deduplication records even after acknowledgement.

## Execution and recovery

- One Runner process owns the state directory. A SQLite transaction and a database constraint enforce at most one queued or running task. A background worker claims accepted tasks. Use one state directory for this repository on this host. Independent Runner installations do not coordinate.
- The Runner clones the fixed HTTPS repository into a temporary directory, checks out a local `issue-N` branch from the remote branch if it exists or from remote `main` otherwise, and exports tracked files to a separate sandbox workspace. Codex has no Git metadata or Runner Git token. Git links and submodules are unsupported. After an agent reports `Done`, the Runner checks the Git index. An empty diff or unsuccessful test run yields `Stuck`. After validation succeeds, Git commits the staged files and pushes explicitly to `refs/heads/issue-N` without force.
- The Runner exports staged files to a separate test snapshot. Each fixed Node.js or Python suite runs in a fresh container with no external network, model socket or memory socket. The trusted image supplies Node.js 24 and Python with Runner dependencies. Each suite has a five-minute timeout. Test reports include exit status and the test count when the framework reports one.
- The Runner stops the agent before reading its result and imports only regular workspace files with Windows-safe paths. The returned workspace archive is limited to 128 MiB and the result JSON to 64 KiB. Agent execution has a 30-minute timeout. Git commands have a separate two-minute timeout per command. Normal completion, errors and graceful shutdown remove task containers. After an abrupt termination, inspect and remove residual `factory-task-*` containers belonging to this Runner after it has stopped.
- On restart, interrupted or queued work is recorded as `Stuck` and never replayed automatically. If interruption occurred during a push, the branch may already have changed. Check GitHub before submitting a revised specification. A failed runtime command stores a sanitized error rather than raw process output. An abrupt shutdown may leave a temporary task directory under the state directory. Remove remnants only after the Runner and its child processes have stopped.
- The API key authorizes task submission but cannot establish whether a specification was approved by a human. Give it only to trusted callers. Protect the SQLite file, which includes approved specifications and results. Review published changes before using them.

## Tests

From the repository root:

```powershell
& runner/.venv/Scripts/python.exe -m unittest discover -s runner/tests -v
```

The tests use temporary SQLite databases, a local Git fixture, simulated Docker commands and real Windows process fixtures. Run the model relay tests locally with `node --test runner/tests/*.test.cjs`. For live isolation verification, run the opt-in Docker test with Docker Desktop, the prepared image and the model relay active. Use the same image, volume and model settings as the Runner. The test probes the agent and validation containers and runs Codex on a temporary chess snapshot. The Runner's independent Node.js validation checks the edited game and the requested behavior. This verification uses no GitHub credentials and performs no publishing.

```powershell
$env:RUNNER_TEST_DOCKER = "1"
& runner/.venv/Scripts/python.exe -m unittest discover -s runner/tests -p test_docker_isolation.py -v
```

For end-to-end acceptance, submit an approved, small chess change through Start Task on a dedicated issue, such as a browser test for keyboard selection in `products/chess`. Check the final Runner result and confirm that the chess Node.js suite passed before the Runner pushed the change to `issue-N`. Check the diff and open the game locally to exercise the changed behavior. This acceptance run writes to GitHub and needs an authorized Runner token and issue.

## QA feedback on an existing pull request

On the open PR from `issue-N` into `main`, post a comment in Conversation or select a line under Files changed and publish a review comment. Submit pending reviews before reapproval. Check that the text appears in Conversation or beside the intended line. Remove `Your QA` from the original issue and add `Approved`.

Start Task sends the existing restart request. When the Runner claims a task with a previous Done run for that issue, it reads all published conversation and inline comments from the matching open PR, including replies and older discussions. It sends these to Codex separately from the stored specification in the same prompt. Empty discussions are valid. The Runner uses the existing branch and Collect Results reuses the PR. Verify that the correction appears on that PR.

A missing or ambiguous open PR, missing branch or incomplete GitHub response produces Stuck before Codex runs. Check repository permissions and branch state, then replace `Stuck` with `Approved` to retry. The Runner fetches comments again, including after a clarification.
