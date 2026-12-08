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
  return new Function('$json', '$', 'return ' + expression.slice(3, -2))(
    json, () => ({ first: () => item(dispatch) }),
  );
}

const issue = { number: 12, user: { login: owner } };
const comment = (body, login = owner, updated_at) => ({ event: 'commented', body, user: { login }, updated_at });
const approval = (login = owner, event = 'labeled') => ({
  event, label: { name: 'Approved' }, actor: { login }, created_at: '2026-12-01T10:00:00Z',
});
const first = '[AI-REFINEMENT]\nFirst';
const latest = '[AI-REFINEMENT]\r\nLatest specification  \n';
function select(pages, issues = pages.map(() => issue)) {
  return run('Select Task', pages.map(body => ({ body })), {
    'Validate Author': { itemMatching: index => item(issues[index]) },
  });
}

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
const classify = response => run('Classify Runner Response', [response], { 'Prepare Dispatch': dispatchLookup });

test('persisted dispatch is replayed byte for byte, including when its issue is already Building', () => {
  assert.deepEqual(next('Select Task'), ['Persist Dispatch']);
  assert.deepEqual(next('Persist Dispatch'), ['Prepare Dispatch']);
  assert.deepEqual(next('Acquire Task Lock'), ['Read Unfinished Dispatch', 'Release Task Lock']);
  assert.deepEqual(next('Has Unfinished Dispatch'), ['Resume Rejection']);
  assert.deepEqual(next('Resume Rejection', 1), ['Check Building on Retry']);
  assert.deepEqual(next('Allow Retry for Same Issue'), ['Prepare Dispatch']);
  assert.deepEqual(next('Already Building'), ['Submit to Runner']);
  assert.deepEqual(next('Set Building'), ['Submit to Runner']);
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
  assert.deepEqual(next('Prepare Rejection'), ['Set Stuck']);
  const task = { ...pending, status: 'Rejecting', rejection_reason: 'Runneren afviste specifikationen.' };
  const upstream = { 'Prepare Rejection': { first: () => item(task) } };
  const [uncommented] = run('Find Rejection Comment', [{ body: [] }], upstream);
  assert.equal(uncommented.json.commented, false);
  const [commented] = run('Find Rejection Comment', [{ body: [comment(uncommented.json.body)] }], upstream);
  assert.equal(commented.json.commented, true);
  assert.deepEqual(next('Needs Rejection Comment', 1), ['Finish Rejection']);
});
