# Task workflow concurrency

[Collect Results](collect-results-workflow.md) uses the same lock. Include it when configuring the execution API credential, linking the error workflow, and checking lock acquisition and release.

The Refine Task, Start Task, and Track Pull Requests workflows share one repository-wide lock. A run must acquire it before reading GitHub task statuses. The lock covers both refinement branches and the [Start Task dispatch](start-task-workflow.md), including the check for open `Building` issues, GitHub status updates, and Runner Data Table writes.

## Setup

1. In the n8n project that owns the three scheduled workflows, create a Data Table named `factory_task_lock` with a String column named `owner`. Add one row with `owner` set to `unlocked` and confirm n8n assigned the row ID `1`. The table lives in n8n's existing persistent database.
2. Import `workflows/task-lock-workflow.json` into the same project. Configure the **Read Lock Owner Execution** node with an n8n API credential for this same instance. The API key must be able to read executions for all three workflows. Use the API URL reachable from n8n, including `/api/v1`. For the default port inside the n8n container, this is typically `http://localhost:5678/api/v1`.
3. Import and publish `workflows/task-lock-error-workflow.json` in the same project. In **Release Failed Execution Lock**, select **Task Lock Workflow** if the import assigned it a different ID.
4. Update the three scheduled workflows from their JSON exports. In **Acquire Task Lock** and **Release Task Lock**, select **Task Lock Workflow** if needed. In each workflow's settings, verify **Error workflow** points to **Task Lock Error Workflow**. Keep the existing GitHub and OpenAI credentials. Switch the three scheduled workflows over together after any executions of their previous versions have finished.
5. Run each workflow from its trigger. On a completed run, confirm row `1` returns to `unlocked`. The task nodes should be skipped when a different live execution owns the lock.

The lock uses n8n Data Tables, sub-workflows, and the same instance's execution API. The installed Data Table implementation was checked on n8n 2.36.9. No Docker configuration changes or separate storage service are required.

On n8n 2.36.9, the original Task Lock trigger at node version `1.3` was unrecognized on import. The corrected export uses the **When Executed by Another Workflow** trigger at version `1.2`, matching the working export from n8n. Its two inputs, `operation` and `owner`, use the default String type. The **Execute Sub-workflow** callers use their own node version `1.3`, which supports mapping both inputs by name. [n8n 2.36.9 caller source](https://github.com/n8n-io/n8n/blob/n8n%402.36.9/packages/nodes-base/nodes/ExecuteWorkflow/ExecuteWorkflow/ExecuteWorkflow.node.ts)

## Acquisition and recovery

- The lock workflow reads the current owner, then conditionally updates row `1` only if that owner still matches. This is a database-side conditional update. Only a caller that receives the updated row with its own execution ID proceeds.
- Release uses a separate conditional update that matches the releasing execution's ID. Keep the **Release Task Lock** branch below all the task branches on the canvas. With execution order `v1`, n8n finishes the upper branches before releasing, including empty results and handled refinement errors. [n8n branch execution order](https://docs.n8n.io/flow-logic/execution-order/)
- After an unhandled scheduled failure, n8n starts the separate error workflow. It passes the failed execution's ID to the existing owner-checked release operation. An event without an execution ID does nothing. A delayed cleanup can only clear its original owner's row, and the original failure, including its message and stack, remains in the failed execution. [n8n Error Trigger](https://docs.n8n.io/integrations/builtin/core-nodes/n8n-nodes-base.errortrigger/)
- When a runtime error, timeout, cancellation, or crash stops a run before release, a subsequent run checks the exact owner's execution in n8n. It may claim the row only after n8n reports `success`, `error`, `canceled`, or `crashed` for that owner. The conditional update still checks the original owner. There is no expiry timer, so a long-running or waiting execution keeps its lock.
- If execution status cannot be verified because the API is unavailable, the credential lacks access, or the execution record was deleted or pruned, the lock stays held. Restore access or, if the record is gone, pause the schedules and verify that the owner and any pending writes have stopped before resetting the row to `unlocked`.

## Limits

- All three workflows are serialized, even when they would work on different issues. Other workflows and direct GitHub edits are outside this lock.
- Start Task reads the issue immediately before it decides whether to submit new work or recover an existing run. Collect Results fetches the latest timeline first, then reads the issue immediately before deciding whether to update its labels. A manual close, reopen, or label edit can still land between a read and the following request. GitHub does not make these reads and writes atomic, and a close does not cancel a Runner request already in flight. Track Pull Requests reconciles a still-closed issue to `Done` on a subsequent successful scan.
- n8n does not dispatch Error Trigger for manual editor runs. Successful and handled manual runs still release through their normal branch. For an intentional manual stop after acquisition, place it after **Release Task Lock** if cleanup must happen before the failure. Unexpected manual failures, crashes, and failures of the cleanup workflow rely on the next run's recovery. Scheduled cleanup is asynchronous.
- Recovery requires n8n to confirm that the previous lock owner's execution has stopped.
- Simultaneous acquisition attempts against an initially free lock were covered by automated tests only. Live contention testing verified that a second workflow was blocked while a first workflow already held the lock.
- Run retries from the workflow trigger to acquire a fresh lock. Task API nodes reject resumed execution data from a different owner. A remote write already submitted before an interruption can have an uncertain outcome. Check GitHub before replaying or repairing that task. For example, an interrupted refinement may still be labeled `Refining` after the lock is recovered.

## Automated coverage

Run `node --test` on Node.js 24. The tests exercise the conditional updates with competing SQLite connections and model branch traversal from the workflow exports. They cover denied acquisition, owner-only release, terminal-owner recovery, active-owner protection, release after successful, empty, and handled-error branches, and the Start Task Building check settings. They also verify error workflow routing, failed-execution ID selection, safe handling of missing IDs, and a delayed cleanup against a replacement owner. The suite does not execute workflows in n8n or call GitHub.

## Issue #9 integration results

All 30 automated tests passed in an independent run of `node --test`. Live integration testing verified the following in n8n.

- Workflows acquired and released the shared lock successfully.
- A second workflow could not process tasks while another workflow held the lock.
- Start Task prevented multiple development tasks from starting.
- Abandoned locks were recovered, including after an intentional manual workflow failure.
- Refine Task updated an existing specification while holding the lock.
- Track Pull Requests processed pull request activity while holding the lock.

Automatic release after an intentional scheduled failure was verified in all three workflows.

| Workflow | Failed execution | Successful error workflow execution |
| --- | ---: | ---: |
| Start Task Workflow | 281 | 283 |
| Refine Task Workflow | 289 | 291 |
| Track Pull Requests Workflow | 293 | 295 |

In all three cases, the lock returned to `unlocked` without manual intervention or another scheduled workflow run. All temporary **Stop And Error** nodes were removed, and the original workflow connections were restored.

## Live n8n integration checklist for reruns

1. Run each imported workflow with eligible work and again with no work. In the execution trace, confirm that **Release Task Lock** runs once, after all reached task branches. Force a handled refinement error in a test run and confirm **Restore Previous Status** runs before release.
2. Keep a test execution active after acquisition and start another protected workflow. Confirm the second execution reaches no task nodes and leaves the first owner's row intact. Repeat with overlapping acquisition attempts and verify only one reaches task nodes.
3. Interrupt a test execution after acquisition and before release. When n8n reports the owner as terminal, start another run and confirm it acquires the same row and releases it on completion. Verify behavior with the configured n8n API credential and Data Table.
4. With multiple eligible Approved issues, confirm **Check Building Tasks** runs once, only one issue is selected, and subsequent runs start no further issue while a `Building` issue exists. Verify the empty Building result still reaches **Is Factory Available**.
5. In isolated test copies, insert **Stop And Error** after acquisition and before any task work. Pause other protected schedules so only the error workflow can clear the row. Publish the test copy and let the schedule fire. For each of the three workflows, verify the original execution shows the intentional error, **Task Lock Error Workflow** runs with that execution ID, and row `1` becomes `unlocked` before any other task run. Remove the injected node after testing.
6. Repeat the failure from the editor with other schedules paused. Verify the original error is retained and automatic cleanup does not run. Start a protected workflow and verify it recovers the terminal owner's lock, then releases it on completion.
