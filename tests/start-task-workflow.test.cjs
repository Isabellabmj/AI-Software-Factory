const assert = require('node:assert/strict');
const test = require('node:test');
const workflow = require('../workflows/start-task-workflow.json');

const owner = 'Isabellabmj';
const node = name => workflow.nodes.find(node => node.name === name);
const next = (name, output = 0) => workflow.connections[name]?.main[output]?.map(edge => edge.node) ?? [];
const item = json => ({ json });
function run(name, items, upstream = {}) {
  const $input = { all: () => items.map(item), first: () => item(items[0]) };
  return new Function('$input', '$', '$execution', node(name).parameters.jsCode)(
    $input, name => upstream[name] ?? { first: () => item({ owner: '31' }) }, { id: 31 },
  );
}
function evaluate(expression, json, dispatch) {
  return new Function('$json', '$', '$execution', 'return ' + expression.slice(3, -2))(
    json, () => ({ first: () => item(dispatch) }), { id: 31 },
  );
}

const issue = { number: 12, state: 'open', user: { login: owner } };
const comment = (body, login = owner, updated_at) => ({ event: 'commented', body, user: { login }, updated_at });
const approval = (login = owner, event = 'labeled') => ({
  event, label: { name: 'Approved' }, actor: { login }, created_at: '2026-12-01T10:00:00Z',
});
const first = '[AI-REFINEMENT]\nFirst';
const latest = '[AI-REFINEMENT]\r\nLatest specification  \n';
function select(pages, issues = pages.map(() => issue), history = []) {
  return run('Select Task', pages.map(body => ({ body })), {
    'Restore Approved Tasks': { itemMatching: index => item(issues[index]) },
    'Read Dispatch History': { all: () => history.map(item) },
  });
}

test('restores every approved issue after an empty Building check and fetches its own timeline', () => {
  const available = {};
  const [condition] = node('Is Factory Available').parameters.conditions.conditions;
  assert.equal(evaluate(condition.leftValue, available), condition.rightValue);
  const url = node('Get Approval Timeline').parameters.url;
  const lockOwner = { owner: '31' };
  assert.match(evaluate(url, available, lockOwner), /\/issues\/undefined\/timeline/);

  assert.deepEqual(next('Is Factory Available'), ['Restore Approved Tasks']);
  assert.deepEqual(next('Restore Approved Tasks'), ['Get Approval Timeline']);
  assert.deepEqual(next('Is Factory Available', 1), []);
  const second = { ...issue, number: 20 };
  const restored = run('Restore Approved Tasks', [available], {
    'Validate Author': {
      all: output => {
        assert.equal(output, 0);
        return [second, { ...issue, number: 3, pull_request: {} }, issue].map(item);
      },
    },
  });
  assert.deepEqual(restored.map(({ json }) => evaluate(url, json, lockOwner)), [
    'https://api.github.com/repos/Isabellabmj/AI-Software-Factory/issues/20/timeline?per_page=100',
    'https://api.github.com/repos/Isabellabmj/AI-Software-Factory/issues/12/timeline?per_page=100',
  ]);
  const pages = [[comment(first), approval()], [comment(latest)], [approval()]];
  assert.deepEqual(select(pages, [restored[0].json, restored[1].json, restored[1].json]), [
    item({ issue_number: 12, branch: 'issue-12', specification: latest }),
  ]);
});

test('selects the most recent owner specification at approval across timeline pages', () => {
  assert.deepEqual(select([
    [comment(first), approval(), approval(owner, 'unlabeled'), comment(latest)],
    [comment(first, 'someone'), approval(), comment('[AI-REFINEMENT]\nUnapproved')],
  ]), [item({ issue_number: 12, branch: 'issue-12', specification: latest })]);
  assert.equal(select([[comment(first), approval()], [comment(latest), approval()]],
    [{ ...issue, number: 20 }, issue])[0].json.issue_number, 12);
});

test('skips unauthorized approvals, withdrawn approvals, edited specifications and pull requests', () => {
  for (const events of [
    [comment(first)],
    [comment(first), approval(), approval(owner, 'unlabeled'), approval('someone')],
    [comment(first), approval(), approval(owner, 'unlabeled')],
    [comment(first, owner, '2026-12-01T11:00:00Z'), approval()],
  ]) assert.deepEqual(select([events]), []);
  for (const candidate of [{ ...issue, user: { login: 'someone' } }, { ...issue, pull_request: {} }]) {
    assert.deepEqual(select([[comment(first), approval()]], [candidate]), []);
  }
});

const pending = { id: 7, issue_number: 12, branch: 'issue-12', specification: latest, status: 'Pending' };
const dispatchLookup = { first: () => item(pending) };
const runId = 'a'.repeat(32);
const classify = (response, state = 'open') => run('Classify Runner Response', [response], {
  'Prepare Dispatch': dispatchLookup,
  'Refresh Issue Before Runner': { first: () => item({ body: { state } }) },
});

for (const [label, status] of [['Stuck', 'Stuck'], ['Your QA', 'Done']]) {
  test(`a fresh manual ${label} approval inserts a separate dispatch with an idempotent restart body`, () => {
    const prior = { ...pending, status, run_id: runId, result_processed: true };
    const previousLabel = { ...approval(), label: { name: label } };
    const removal = { ...previousLabel, event: 'unlabeled' };
    const approved = { ...approval(), id: 300, created_at: '2026-12-01T10:02:00Z' };
    const history = [prior];
    const timeline = [comment(latest), previousLabel, removal, approved];
    const [selected] = select([timeline], [issue], history);
    assert.deepEqual(selected.json, {
      issue_number: 12, branch: 'issue-12', specification: latest,
      restart_from: runId, restart_approval_id: '300',
    });
    const insert = node('Persist Dispatch').parameters;
    assert.equal(insert.operation ?? 'insert', 'insert');
    assert.equal(insert.dataTableId.value, 'factory_runner_tasks');
    const dispatch = { id: 8, ...Object.fromEntries(Object.entries(insert.columns.value)
      .map(([key, value]) => [key, value.startsWith('={{') ? evaluate(value, selected.json) : value])) };
    const upstream = { 'Check Unfinished Dispatch': { first: () => item(dispatch) } };
    const [retry] = run('Allow Retry for Same Issue', [issue], upstream);
    const body = node('Submit to Runner').parameters.body;
    assert.equal(evaluate(body, {}, retry.json), evaluate(body, {}, dispatch));
    assert.deepEqual(JSON.parse(evaluate(body, {}, dispatch)), {
      issue_id: 12, specification: latest, restart_from: runId,
    });
    const nextRun = 'b'.repeat(32);
    const finished = { ...dispatch, status, run_id: nextRun, result_processed: true };
    assert.deepEqual(select([timeline], [issue], [...history, finished]), []);
    const nextApproval = { ...approved, id: 301 };
    assert.equal(select([[...timeline, previousLabel, removal, nextApproval]], [issue], [...history, finished])[0]
      .json.restart_from, nextRun);
    assert.deepEqual(select([[...timeline.slice(0, -1), { ...approved, actor: { login: 'other' } }]],
      [issue], history), []);
    assert.deepEqual(select([timeline], [issue], [{ ...prior, status: 'Running' }]), []);
    assert.equal(prior.run_id, runId);
  });
}

test('issue #38 restarts the latest Done run after refinement and two rejected dispatches', () => {
  const secondRunId = 'b'.repeat(32);
  const firstRun = { ...pending, specification: first, status: 'Done', run_id: runId, result_processed: true };
  const secondRun = { ...firstRun, id: 8, run_id: secondRunId, restart_from: runId, restart_approval_id: '297' };
  const rejected = [
    { ...pending, id: 9, status: 'Rejected', run_id: null, restart_from: secondRunId, restart_approval_id: '298' },
    { ...pending, id: 10, status: 'Rejected', run_id: null, restart_from: null, restart_approval_id: '299' },
  ];
  const history = [rejected[1], firstRun, rejected[0], secondRun];
  const originalHistory = structuredClone(history);
  const qa = { ...approval(), label: { name: 'Your QA' } };
  const stuck = { ...approval(), label: { name: 'Stuck' } };
  const ready = { ...approval(), label: { name: 'Ready for approval' } };
  const removal = event => ({ ...event, event: 'unlabeled' });
  const newApproval = { ...approval(), id: 300 };
  const refined = [comment(first), qa, removal(qa), comment(latest), ready, removal(ready)];
  const [cleanRestart] = select([[...refined, newApproval]], [issue], [firstRun, secondRun]);
  assert.equal(cleanRestart.json.restart_from, secondRunId);

  for (const timeline of [refined, [...refined, stuck, removal(stuck)]]) {
    const [selected] = select([[...timeline, newApproval]], [issue], history);
    assert.deepEqual(selected, cleanRestart);
    assert.equal(selected.json.restart_approval_id, '300');
    const insert = node('Persist Dispatch').parameters;
    assert.equal(insert.operation ?? 'insert', 'insert');
    const dispatch = { id: 11, ...Object.fromEntries(Object.entries(insert.columns.value)
      .map(([key, value]) => [key, value.startsWith('={{') ? evaluate(value, selected.json) : value])) };
    assert.deepEqual(JSON.parse(evaluate(node('Submit to Runner').parameters.body, {}, dispatch)), {
      issue_id: 12, specification: latest, restart_from: secondRunId,
    });
    for (const id of [297, 298, 299]) {
      assert.deepEqual(select([[...timeline, { ...newApproval, id }]], [issue], history), []);
    }
    assert.deepEqual(select([[...timeline, newApproval]], [issue], [...history, dispatch]), []);
  }
  const qaReapproval = [...refined, qa, removal(qa), newApproval];
  assert.deepEqual(select([qaReapproval], [issue], history), [cleanRestart]);
  const unprocessed = { ...secondRun, result_processed: false };
  for (const timeline of [[...refined, newApproval], qaReapproval]) {
    assert.deepEqual(select([timeline], [issue], [...rejected, firstRun, unprocessed]), []);
  }
  assert.deepEqual(history, originalHistory);
});

test('QA reapproval waits for label removal and the previous Done result to be processed', () => {
  const prior = { ...pending, status: 'Done', run_id: runId, result_processed: true };
  const qa = { ...approval(), label: { name: 'Your QA' } };
  const approved = { ...approval(), id: 300 };
  const beforeRemoval = [comment(latest), qa, approved];
  const afterRemoval = [...beforeRemoval, { ...qa, event: 'unlabeled' }];
  assert.deepEqual(select([beforeRemoval], [issue], [prior]), []);
  for (const history of [[], [{ ...prior, result_processed: false }], [{ ...prior, status: 'Rejected' }]]) {
    assert.deepEqual(select([afterRemoval], [issue], history), []);
  }
  assert.equal(select([afterRemoval], [issue], [prior])[0].json.restart_from, runId);
});

test('only an approval after the latest entry into QA can restart the task', () => {
  const prior = { ...pending, status: 'Done', run_id: runId, result_processed: true };
  const qa = { ...approval(), label: { name: 'Your QA' } };
  const removeQA = { ...qa, event: 'unlabeled' };
  const staleApproval = { ...approval(), id: 300 };
  const newApproval = { ...approval(), id: 301 };
  for (const events of [
    [comment(latest), staleApproval, qa, removeQA],
    [comment(latest), qa, removeQA, staleApproval, qa, removeQA],
  ]) {
    assert.deepEqual(select([events], [issue], [prior]), []);
    assert.equal(select([events, [newApproval]], [issue, issue], [prior])[0].json.restart_approval_id, '301');
  }
});

test('persisted dispatch is replayed byte for byte, including when its issue is already Building', () => {
  assert.deepEqual(next('Select Task'), ['Persist Dispatch']);
  assert.deepEqual(next('Persist Dispatch'), ['Prepare Dispatch']);
  assert.deepEqual(next('Acquire Task Lock'), ['Read Unfinished Dispatch', 'Release Task Lock']);
  assert.deepEqual(next('Has Unfinished Dispatch'), ['Resume Rejection']);
  assert.deepEqual(next('Resume Rejection', 1), ['Check Building on Retry']);
  assert.deepEqual(next('Allow Retry for Same Issue'), ['Prepare Dispatch']);
  assert.deepEqual(next('Prepare Dispatch'), ['Refresh Dispatch Issue']);
  assert.deepEqual(next('Refresh Dispatch Issue'), ['Can Prepare Open Issue']);
  assert.deepEqual(next('Can Prepare Open Issue'), ['Already Building']);
  assert.deepEqual(next('Already Building'), ['Refresh Issue Before Runner']);
  assert.deepEqual(next('Set Building'), ['Refresh Issue Before Runner']);
  assert.deepEqual(next('Refresh Issue Before Runner'), ['Can Submit or Recover Dispatch']);
  assert.deepEqual(next('Can Submit or Recover Dispatch'), ['Submit to Runner']);
  const persisted = JSON.parse(JSON.stringify(pending));
  assert.deepEqual(run('Check Unfinished Dispatch', [persisted]), [item(pending)]);
  assert.throws(() => run('Check Unfinished Dispatch', [pending, pending]), /exactly one/);
  const upstream = { 'Check Unfinished Dispatch': { first: () => item(persisted) } };
  const resumed = run('Allow Retry for Same Issue', [issue], upstream)[0].json;
  assert.equal(resumed.alreadyBuilding, true);
  assert.deepEqual(run('Allow Retry for Same Issue', [issue, { number: 21 }], upstream), []);
  const request = node('Submit to Runner');
  assert.equal(request.parameters.url, 'http://host.docker.internal:8765/tasks');
  assert.deepEqual(request.credentials.httpHeaderAuth, { name: 'Software Factory - Runner' });
  const sent = evaluate(request.parameters.body, {}, pending);
  assert.equal(sent, JSON.stringify({ issue_id: 12, specification: latest }));
  assert.equal(evaluate(request.parameters.body, {}, resumed), sent);
});

test('new and replayed acknowledgements store the same Run ID and Runner status', () => {
  const body = { run_id: runId, issue_id: 12, branch: 'issue-12', status: 'Queued' };
  for (const statusCode of [202, 200]) {
    const [result] = classify({ statusCode, body });
    const store = node('Store Run ID').parameters;
    assert.equal(evaluate(store.filters.conditions[0].keyValue, result.json), pending.id);
    assert.deepEqual(Object.fromEntries(Object.entries(store.columns.value)
      .map(([key, expression]) => [key, evaluate(expression, result.json)])),
    { run_id: runId, status: 'Queued' });
  }
  assert.deepEqual(classify({ statusCode: 202, body: { ...body, issue_id: 99 } }), []);
  assert.deepEqual(classify({ statusCode: 200, body: {} }), []);
});

test('retryable responses and transport failures leave the pending record untouched', () => {
  for (const statusCode of [408, 409, 425, 429, 500, 502, 503, 504]) {
    assert.deepEqual(classify({ statusCode, body: { error: 'Another development task is active' } }), []);
  }
  assert.equal(node('Submit to Runner').onError, 'continueErrorOutput');
  assert.deepEqual(next('Submit to Runner', 1), []);
});

test('permanent errors persist a safe reason before setting Stuck and commenting', () => {
  for (const statusCode of [400, 401, 403, 413, 415, 422, 409]) {
    const [result] = classify({ statusCode, body: {
      error: statusCode === 409 ? 'This issue already has a Done result' : 'raw response',
    } });
    assert.equal(result.json.accepted, false);
    assert.equal(result.json.id, pending.id);
    assert.doesNotMatch(result.json.rejection_reason, /raw response/);
    if (statusCode !== 409) assert.match(result.json.rejection_reason, new RegExp(String(statusCode)));
  }
  assert.deepEqual(next('Runner Accepted', 1), ['Store Rejection']);
  assert.deepEqual(next('Store Rejection'), ['Prepare Rejection']);
  assert.deepEqual(next('Resume Rejection'), ['Prepare Rejection']);
  assert.deepEqual(next('Prepare Rejection'), ['Refresh Rejected Issue']);
  assert.deepEqual(next('Refresh Rejected Issue'), ['Can Mark Open Issue Stuck']);
  assert.deepEqual(next('Can Mark Open Issue Stuck'), ['Set Stuck']);
  const task = { ...pending, status: 'Rejecting', rejection_reason: 'Runneren afviste specifikationen.' };
  const upstream = { 'Prepare Rejection': { first: () => item(task) } };
  const [uncommented] = run('Find Rejection Comment', [{ body: [] }], upstream);
  assert.equal(uncommented.json.commented, false);
  const [commented] = run('Find Rejection Comment', [{ body: [comment(uncommented.json.body)] }], upstream);
  assert.equal(commented.json.commented, true);
  assert.deepEqual(next('Needs Rejection Comment', 1), ['Finish Rejection']);
});

test('closed issues are skipped at selection, dispatch and rejection', () => {
  const closed = { ...issue, state: 'closed' };
  assert.deepEqual(select([[comment(latest), approval()]], [closed]), []);
  for (const [gate, expectedStatus, skip] of [
    ['Can Prepare Open Issue', 'Approved', 'Refresh Issue Before Runner'],
    ['Can Mark Open Issue Stuck', 'Building', 'Finish Rejection'],
  ]) {
    const [condition] = node(gate).parameters.conditions.conditions;
    const body = { ...issue, labels: [{ name: expectedStatus }, { name: 'bug' }] };
    assert.equal(evaluate(condition.leftValue, { body }), true);
    assert.equal(evaluate(condition.leftValue, { body: { ...body, state: 'closed' } }), false);
    assert.equal(evaluate(condition.leftValue, { body: { ...body, labels: [...body.labels, { name: 'Done' }] } }), false);
    assert.deepEqual(next(gate, 1), [skip]);
  }
  for (const name of ['Set Building', 'Set Stuck']) {
    assert.deepEqual(Object.keys(node(name).parameters.editFields), ['labels']);
  }
  assert.equal(node('Finish Skipped Dispatch').parameters.columns.value.status, 'Rejected');
  assert.deepEqual(next('Finish Skipped Dispatch'), []);
});

test('a pending dispatch on a closed issue can only recover an existing Runner submission', () => {
  const building = { ...issue, labels: [{ name: 'Building' }] };
  const closed = { ...building, state: 'closed', labels: [{ name: 'Done' }] };
  const gate = node('Can Submit or Recover Dispatch').parameters.conditions.conditions[0];
  const request = node('Submit to Runner').parameters.body;
  assert.equal(evaluate(gate.leftValue, { body: building }), true);
  assert.equal(evaluate(gate.leftValue, { body: { ...building, labels: closed.labels } }), false);
  assert.equal(evaluate(gate.leftValue, { body: closed }), true);
  assert.equal(evaluate(gate.leftValue, { body: { ...closed, user: { login: 'other' } } }), false);
  assert.deepEqual(JSON.parse(evaluate(request, { body: closed }, { ...pending, restart_from: runId })), {
    issue_id: 12, specification: latest, restart_from: runId, recover_only: true,
  });
  assert.deepEqual(next('Can Submit or Recover Dispatch', 1), ['Finish Skipped Dispatch']);
  assert.deepEqual(next('Classify Runner Response'), ['Is Recovery Miss']);
  assert.deepEqual(next('Is Recovery Miss'), ['Finish Skipped Dispatch']);
  assert.deepEqual(next('Is Recovery Miss', 1), ['Runner Accepted']);
  const found = { run_id: runId, issue_id: 12, branch: 'issue-12', status: 'Done' };
  assert.deepEqual(classify({ statusCode: 200, body: found }, 'closed'),
    [item({ id: pending.id, accepted: true, run_id: runId, status: 'Done' })]);
  assert.deepEqual(classify({ statusCode: 404, body: { error: 'No matching submission' } }, 'closed'),
    [item({ id: pending.id, recoveryMiss: true })]);
  for (const statusCode of [202, 400, 401, 404, 409, 503]) {
    assert.deepEqual(classify({ statusCode, body: found }, 'closed'), []);
  }
});
