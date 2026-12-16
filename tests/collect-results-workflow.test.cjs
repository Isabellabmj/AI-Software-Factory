const assert = require('node:assert/strict');
const test = require('node:test');
const workflow = require('../workflows/collect-results-workflow.json');
const review = require('../workflows/ai-review-workflow.json');
const lock = require('../workflows/task-lock-workflow.json');
const errorWorkflow = require('../workflows/task-lock-error-workflow.json');

const owner = 'Isabellabmj';
const repository = owner + '/AI-Software-Factory';
const runId = 'a'.repeat(32);
const loop = 'For Each Runner Task';
const node = name => [...workflow.nodes, ...review.nodes].find(candidate => candidate.name === name);
const next = (name, output = 0) => (workflow.connections[name] ?? review.connections[name])?.main[output]?.map(edge => edge.node) ?? [];
const item = json => ({ json });
const get = (name, upstream) => {
  const json = name === 'Acquire Task Lock' ? { owner: '31' } : upstream[name];
  assert.ok(json, 'missing upstream fixture for ' + name);
  return { first: () => item(json), item: item(json), itemMatching: () => item(json) };
};
const run = (name, values, upstream = {}) => new Function('$input', '$', node(name).parameters.jsCode)(
  { all: () => values.map(item), first: () => item(values[0]) }, name => get(name, upstream),
).map(({ json }) => json);
const evaluate = (expression, json, upstream = {}, executionId = 31) =>
  new Function('$json', '$', '$execution', 'return (' + expression.slice(3, -2) + ')')(
    json, name => get(name, upstream), { id: executionId },
  );
const dispatch = { id: 8, issue_number: 18, branch: 'issue-18', run_id: runId,
  status: 'Queued', createdAt: '2026-12-01T10:00:00.500Z' };
const [task] = run('Select Pending Results', [dispatch]);
const response = (body, statusCode = 200) => ({ statusCode, body });
const result = (status, overrides = {}) => ({
  issue_id: 18, branch: 'issue-18', run_id: runId, status, summary: 'Implementation summary',
  questions: status === 'Question' ? ['Which option?'] : [],
  errors: status === 'Stuck' ? ['A test failed.'] : [], acknowledged: false, ...overrides,
});
const validate = (body, statusCode) => run('Validate Runner Result', [response(body, statusCode)], { [loop]: task })[0];
const labels = (...names) => names.map(name => ({ name }));
const issue = { number: 18, state: 'open', user: { login: owner }, labels: labels('Building', 'bug') };
const statusEvent = (name, created_at = '2026-12-01T10:00:00Z', event = 'labeled') =>
  ({ event, created_at, label: { name } });
const building = statusEvent('Building');
const comment = (body, login = owner) => ({ event: 'commented', body, user: { login } });
const plan = (task, events = [building], issueData = issue) =>
  run('Plan Result Handling', events.map(event => response([event])), {
    'Validate Runner Result': task, 'Get Linked Issue': response(issueData),
  })[0];
const refresh = (task, events = [building], issueData = issue) => {
  const upstream = { 'Prepare Status Update': task };
  [upstream['Gather Refreshed Timeline']] = run(
    'Gather Refreshed Timeline', events.map(event => response([event])), upstream,
  );
  return run('Plan Issue Status', [response(issueData)], upstream)[0];
};

test('selects durable dispatches once per run and detects newer attempts', () => {
  const [older, nextAttempt] = run('Select Pending Results', [
    { ...dispatch, id: 7 }, dispatch,
    { ...dispatch, id: 9, run_id: 'b'.repeat(32), status: 'Done' },
    { ...dispatch, id: 10, issue_number: 22, branch: 'issue-22', run_id: 'c'.repeat(32), result_processed: true },
    { ...dispatch, id: 11, issue_number: 23, branch: 'main', run_id: 'd'.repeat(32) },
    { ...dispatch, id: 12, issue_number: 24, branch: 'issue-24', run_id: '' },
  ]);
  assert.deepEqual([older.id, older.superseded, nextAttempt.id, nextAttempt.superseded], [8, true, 9, false]);
  assert.deepEqual(run('Select Pending Results', [{ ...dispatch, result_processed: true }]), []);
});

test('validates Runner identity and updates only local progress for Queued and Running', () => {
  assert.equal(validate(result('Queued')).action, 'retry'); // Unchanged.
  const running = validate(result('Running'));
  assert.equal(running.action, 'interim');
  assert.equal(running.status, 'Running');
  const [queued] = run('Validate Runner Result', [response(result('Queued'))],
    { [loop]: { ...task, storedStatus: 'Pending' } });
  assert.equal(queued.action, 'interim');
  for (const mismatch of [{ run_id: 'b'.repeat(32) }, { issue_id: 19 }, { branch: 'main' }]) {
    assert.equal(validate(result('Done', mismatch)).action, 'retry');
  }
  for (const status of [401, 404, 429, 503]) assert.equal(validate(result('Done'), status).action, 'retry');
  assert.equal(validate(result('Question', { questions: [] })).action, 'retry');
  assert.equal(validate(result('Stuck', { errors: [' '] })).action, 'retry');
  assert.equal(validate(result('Done', { summary: null })).action, 'retry');
  assert.deepEqual(next('Is Interim Result'), ['Store Runner Progress']);
  assert.deepEqual(next('Store Runner Progress'), [loop]);
  assert.deepEqual(Object.keys(node('Store Runner Progress').parameters.columns.value), ['status']);
});

test('handles Question and Stuck with owner-only, run-specific comment deduplication', () => {
  for (const [status, target, detail] of [
    ['Question', 'Waiting for you', 'Which option?'], ['Stuck', 'Stuck', 'A test failed.'],
  ]) {
    const data = validate(result(status));
    const first = plan(data);
    assert.equal(first.action, 'comment');
    assert.equal(first.target, target);
    assert.equal(first.commentExists, false);
    assert.ok(first.commentBody.includes(detail));
    assert.equal(plan(data, [building, comment(first.commentBody, 'outsider')]).commentExists, false);
    assert.equal(plan(data, [building, comment(first.commentBody)]).commentExists, true);
    assert.deepEqual(refresh(first).labels, ['bug', target]);
  }
});

test('protects newer task states and validates issue ownership before handling', () => {
  const done = validate(result('Done'));
  const first = plan(done);
  assert.equal(first.action, 'pr');
  assert.deepEqual(refresh(first).labels, ['bug', 'Your QA']);
  assert.equal(plan(done, [building], { ...issue, user: { login: 'outsider' } }).action, 'retry');
  assert.equal(plan(done, [building], { ...issue, pull_request: {} }).action, 'retry');
  assert.equal(plan(done, [building], { ...issue, number: 21 }).action, 'retry');
  assert.equal(plan({ ...done, superseded: true }).action, 'ack');
  assert.equal(plan(done, [building], { ...issue, labels: labels('Approved', 'bug') }).action, 'ack');
  assert.equal(plan(done, [], issue).action, 'retry');
  const retryCycle = [building, statusEvent('Building', '2026-12-01T10:01:00Z', 'unlabeled'),
    statusEvent('Building', '2026-12-01T10:02:00Z')];
  assert.equal(plan(done, retryCycle).action, 'ack');
  assert.equal(refresh(first, retryCycle).action, 'ack');
  assert.equal(refresh(first, [building], { ...issue, labels: labels('Done', 'bug') }).labels, undefined);
  assert.equal(plan(done, [building, statusEvent('Approved', building.created_at, 'unlabeled')]).action, 'pr');
});

test('reuses an existing same-repository PR and creates only for a branch with changes', () => {
  const done = plan(validate(result('Done')));
  const pull = { state: 'open', head: { ref: 'issue-18', repo: { full_name: repository } },
    base: { ref: 'main', repo: { full_name: repository } } };
  const choose = (...pulls) => run('Plan Pull Request', pulls.map(value => response(value)),
    { 'Plan Result Handling': done })[0];
  assert.equal(choose([], [pull]).prAction, 'reuse');
  const marked = { ...pull, state: 'closed', body: done.marker + '\n\nSummary' };
  assert.equal(choose([marked]).prAction, 'reuse');
  assert.equal(choose([{ ...pull, head: { ...pull.head, repo: { full_name: 'someone/fork' } } }]).prAction, 'compare');
  assert.equal(choose([{ ...pull, base: { ...pull.base, ref: 'other' } }]).prAction, 'compare');
  const context = { 'Plan Pull Request': choose([]) };
  const compare = (body, status) => run('Plan Comparison', [response(body, status)], context)[0];
  assert.equal(compare({ ahead_by: 1, files: [{}] }).comparison, 'create');
  assert.equal(compare({ ahead_by: 0 }).comparison, 'empty');
  assert.equal(compare({ ahead_by: 1, files: [] }).comparison, 'empty');
  assert.equal(compare({}, 404).comparison, 'missing');
  assert.equal(compare({}, 503).comparison, 'retry');
  assert.equal(compare({ ahead_by: 1 }).comparison, 'retry');
  const create = node('Create Pull Request').parameters;
  assert.equal(evaluate(create.url, done), 'https://api.github.com/repos/' + repository + '/pulls');
  assert.deepEqual(JSON.parse(evaluate(create.jsonBody, done)), {
    title: 'Implement issue-18', head: 'issue-18', base: 'main', body: done.marker + '\n\n' + done.summary,
  });
  assert.throws(() => evaluate(create.url, done, {}, 32), /acquire the task lock/);
});

test('a Done result without branch changes stays Stuck across retries', () => {
  const done = validate(result('Done'));
  const initial = plan(done);
  const [fallback] = run('Prepare No Changes Comment', [initial], { 'Plan Comparison': initial });
  assert.equal(fallback.target, 'Stuck');
  assert.equal(fallback.effectiveStatus, 'Stuck');
  assert.match(fallback.commentBody, /issue-18 til main/);
  const events = [building, comment(fallback.commentBody)];
  assert.equal(plan(done, events).commentExists, true);
  assert.deepEqual(refresh(fallback, events).labels, ['bug', 'Stuck']);
  const after = plan(done, events, { ...issue, labels: labels('Stuck', 'bug') });
  assert.equal(after.action, 'ack');
  assert.equal(after.effectiveStatus, 'Stuck');
});

test('adds validation to an existing PR while preserving its description', () => {
  const validation = { changed_files: 1, tests: ['Python: passed (exit 0)'], flagged: false };
  const done = plan(validate(result('Done', { validation })));
  const pull = { number: 31, state: 'open', body: 'Existing description',
    head: { ref: 'issue-18', repo: { full_name: repository } },
    base: { ref: 'main', repo: { full_name: repository } } };
  const choose = body => run('Plan Pull Request', [response([{ ...pull, body }])],
    { 'Plan Result Handling': done })[0];
  const first = choose(pull.body);
  assert.equal(first.appendValidation, true);
  assert.match(first.updatedBody, /^Existing description[\s\S]+Python: passed/);
  assert.doesNotMatch(first.updatedBody, /Advarsel/);
  assert.equal(choose(first.updatedBody).appendValidation, false);
});

test('acknowledges only after GitHub work and persists completion only on verified ACK', () => {
  const finished = plan(validate(result('Done')));
  const ack = node('Acknowledge Runner Result').parameters;
  assert.equal(ack.method, 'POST');
  assert.equal(evaluate(ack.url, finished), 'http://host.docker.internal:8765/tasks/' + runId + '/ack');
  const verify = (body, statusCode) => run('Validate Acknowledgement', [response(body, statusCode)],
    { 'Prepare Acknowledgement': finished })[0];
  assert.equal(verify(result('Done')).acknowledgement, 'retry');
  assert.equal(verify(result('Done', { acknowledged: true }), 503).acknowledgement, 'retry');
  assert.equal(verify(result('Done', { acknowledged: true, branch: 'other' })).acknowledgement, 'retry');
  assert.equal(verify(result('Done', { acknowledged: true })).acknowledgement, 'confirmed');
  assert.deepEqual(next('Update Issue Status'), ['Restore Acknowledgement']);
  assert.deepEqual(next('Post Result Comment'), ['Restore Comment Transition']);
  assert.deepEqual(next('Create Pull Request'), ['Prepare QA Transition']);
  assert.deepEqual(next('Result Acknowledged'), ['Mark Result Processed']);
  assert.deepEqual(next('Result Acknowledged', 1), [loop]);
  assert.equal(node('Mark Result Processed').parameters.columns.value.result_processed, true);
});

test('uses portable setup, shared lock, and resumes after transport or API failures', () => {
  assert.equal(workflow.settings.errorWorkflow, errorWorkflow.id);
  assert.equal(workflow.settings.executionOrder, 'v1');
  assert.deepEqual(node('Schedule Trigger').parameters.rule.interval, [{ field: 'minutes', minutesInterval: 1 }]);
  assert.deepEqual(next('Schedule Trigger'), ['Acquire Task Lock']);
  assert.deepEqual(next('Acquire Task Lock'), ['Read Runner Dispatches', 'Release Task Lock']);
  for (const name of ['Acquire Task Lock', 'Release Task Lock']) assert.equal(node(name).parameters.workflowId.value, lock.id);
  assert.ok(node('Release Task Lock').position[1] > node('Read Runner Dispatches').position[1]);
  assert.deepEqual(next(loop, 1), ['Get Runner Result']);
  for (const name of ['Get Runner Result', 'Acknowledge Runner Result']) {
    assert.deepEqual(node(name).credentials.httpHeaderAuth, { name: 'Software Factory - Runner' });
    assert.equal(node(name).parameters.options.redirect.redirect.followRedirects, false);
  }
  const writes = [];
  for (const step of workflow.nodes.filter(step => step.type === 'n8n-nodes-base.httpRequest')) {
    assert.equal(step.onError, 'continueErrorOutput');
    assert.deepEqual(next(step.name, 1), [loop]);
    if (step.parameters.method) writes.push(step.name);
  }
  assert.deepEqual(writes, ['Create Pull Request', 'Post Result Comment', 'Update Issue Status', 'Acknowledge Runner Result',
    'Append Runner Validation', 'Ensure Flagged Label', 'Flag Pull Request']);
  for (const step of workflow.nodes.filter(step => step.type === 'n8n-nodes-base.dataTable')) {
    assert.equal(step.parameters.dataTableId.value, 'factory_runner_tasks');
  }
});

// Walk the exported single-task route with local API fixtures. n8n still owns
// scheduling, item linking and HTTP transport in a live import.
function fixtureRun(stored, readHttp) {
  const [submitted] = run('Select Pending Results', [stored]);
  if (!submitted) return [];
  const visited = [];
  walk(next(loop, 1)[0], [submitted], { [loop]: submitted }, readHttp, visited, stored);
  return visited;
}

function walk(current, values, upstream, readHttp, visited, stored) {
  while (current && current !== loop) {
    assert.ok(visited.length < workflow.nodes.length + review.nodes.length, 'unexpected route cycle');
    visited.push(current);
    const step = node(current);
    const input = values[0];
    let output = 0;
    if (step.type === 'n8n-nodes-base.executeWorkflow') {
      const request = evaluate(step.parameters.workflowInputs.value.request, input, upstream);
      const trigger = review.nodes[0].name;
      values = walk(next(trigger)[0], [{ request }], {}, readHttp, visited, stored);
    } else if (step.type === 'n8n-nodes-base.code') {
      values = run(current, values, upstream);
    } else if (step.type === 'n8n-nodes-base.if') {
      const { leftValue, rightValue } = step.parameters.conditions.conditions[0];
      output = evaluate(leftValue, input, upstream) === rightValue ? 0 : 1;
    } else if (step.type === 'n8n-nodes-base.httpRequest') {
      const { url, contentType, jsonBody, body: rawBody } = step.parameters;
      const body = contentType === 'json' ? jsonBody : rawBody;
      const reply = readHttp(current, url.startsWith('=') ? evaluate(url, input, upstream) : url,
        body ? JSON.parse(evaluate(body, input, upstream)) : undefined);
      if (reply === undefined) output = 1;
      else values = Array.isArray(reply) ? reply : [reply];
    } else {
      assert.equal(step.type, 'n8n-nodes-base.dataTable');
      for (const [field, value] of Object.entries(step.parameters.columns.value)) {
        stored[field] = typeof value === 'string' ? evaluate(value, input, upstream) : value;
      }
      values = [{ ...stored }];
    }
    upstream[current] = values[0];
    [current] = next(current, output);
  }
  return values;
}

test('resumes after a lost comment response and interrupted acknowledgement', () => {
  const stored = { ...dispatch };
  const events = [building];
  let issueData = issue;
  let comments = 0;
  let acknowledgements = 0;
  const http = (name, _url, body) => {
    switch (name) {
      case 'Get Runner Result': return response(result('Question'));
      case 'Get Linked Issue':
      case 'Refresh Linked Issue': return response(issueData);
      case 'Get Issue Timeline':
      case 'Refresh Issue Timeline': return events.map(event => response([event]));
      case 'Post Result Comment':
        comments += 1;
        events.push(comment(body.body));
        return undefined; // GitHub applied the write, but n8n did not receive a response.
      case 'Update Issue Status':
        issueData = { ...issue, labels: labels(...body.labels) };
        return response(issueData);
      case 'Acknowledge Runner Result':
        acknowledgements += 1;
        return acknowledgements === 1 ? undefined : response(result('Question', { acknowledged: true }));
      default: assert.fail('Unexpected step ' + name);
    }
  };
  assert.equal(fixtureRun(stored, http).at(-1), 'Post Result Comment');
  assert.equal(stored.result_processed, undefined);
  assert.equal(fixtureRun(stored, http).at(-1), 'Acknowledge Runner Result');
  assert.deepEqual(issueData.labels, labels('bug', 'Waiting for you'));
  assert.equal(stored.result_processed, undefined);
  assert.equal(fixtureRun(stored, http).at(-1), 'Mark Result Processed');
  assert.equal(stored.result_processed, true);
  assert.equal(stored.status, 'Question');
  assert.equal(comments, 1);
  assert.deepEqual(fixtureRun(stored, http), []);
});

test('resumes Done after a lost PR response without reopening or acknowledging early', () => {
  const stored = { ...dispatch, specification: '## Acceptance Criteria\r\nReject negative amounts.\r\n## Testing\nOther text' };
  const reviews = [];
  const pulls = [];
  let issueData = issue;
  const http = (name, url, body) => {
    switch (name) {
      case 'Get Runner Result': return response(result('Done'));
      case 'Get Linked Issue':
      case 'Refresh Linked Issue': return response(issueData);
      case 'Get Issue Timeline':
      case 'Refresh Issue Timeline': return response([building]);
      case 'Find Existing Pull Requests': return response(pulls);
      case 'Compare Issue Branch': return response({ ahead_by: 1, files: [{}] });
      case 'Create Pull Request':
        pulls.push({ number: 42, body: body.body, state: 'open', head: { ref: body.head, repo: { full_name: repository } },
          base: { ref: body.base, repo: { full_name: repository } } });
        return undefined;
      case 'List PR Comments':
        assert.ok(url.endsWith('/issues/42/comments?per_page=100'));
        return [response([comment('<!-- factory-ai-review: ' + runId + ' -->', 'other')]), response(reviews)];
      case 'Read PR Files':
        assert.ok(url.endsWith('/pulls/42/files?per_page=100'));
        return response([{ filename: 'amount.js', patch: '+return amount !== 0;' }]);
      case 'Generate AI Review': {
        assert.equal(url, 'https://api.openai.com/v1/chat/completions');
        assert.equal(body.model, 'gpt-4o-mini');
        assert.equal(body.tools, undefined);
        const evidence = JSON.parse(body.messages[1].content);
        assert.equal(evidence.acceptanceCriteria, 'Reject negative amounts.');
        assert.match(evidence.changes, /amount !== 0/);
        assert.equal(evidence.summary, 'Implementation summary');
        return response({ choices: [{ finish_reason: 'stop', message: { content: 'amount.js accepts -1. Require amount >= 0.' } }] });
      }
      case 'Post AI Review':
        assert.ok(url.endsWith('/issues/42/comments'));
        assert.match(body.body, /vejledende/);
        assert.match(body.body, /accepts -1. Require amount >= 0/);
        reviews.push(comment(body.body));
        return undefined;
      case 'Update Issue Status':
        issueData = { ...issue, labels: labels(...body.labels) };
        return response(issueData);
      case 'Acknowledge Runner Result': return response(result('Done', { acknowledged: true }));
      default: assert.fail('Unexpected step ' + name);
    }
  };
  assert.equal(fixtureRun(stored, http).at(-1), 'Create Pull Request');
  assert.deepEqual(fixtureRun(stored, http).slice(-3), ['Post AI Review', 'Review Pending', 'Review Recorded']);
  assert.equal(stored.result_processed, undefined);
  assert.equal(fixtureRun(stored, http).at(-1), 'Mark Result Processed');
  assert.deepEqual(issueData.labels, labels('bug', 'Your QA'));
  assert.equal(stored.result_processed, true);
  assert.equal(reviews.length, 1);
  assert.equal(pulls.length, 1);
});

test('writes that consume JSON responses avoid raw request streams in n8n 2.36.9', () => {
  for (const name of ['Create Pull Request', 'Flag Pull Request', 'Generate AI Review', 'Post AI Review']) {
    const params = node(name).parameters;
    assert.equal(params.sendBody, true, name);
    assert.equal(params.contentType, 'json', name);
    assert.equal(params.specifyBody, 'json', name);
    assert.ok(params.jsonBody, name);
    assert.equal(params.options.response.response.fullResponse, true, name);
    assert.equal(params.options.response.response.responseFormat, 'json', name);
  }
});

test('accepts GitHub PR and label payloads only after successful validation', () => {
  const plan = { action: 'pr', validation: { flagged: true } };
  const pull = { number: 53, body: 'PR description', labels: [] };
  const prepare = value => run('Prepare QA Transition', [value], { 'Plan Pull Request': plan })[0];
  const expected = { ...plan, pullNumber: 53, needsFlag: true };
  for (const value of [pull, response(pull, 201), response(JSON.stringify(pull), 201), { data: pull }]) {
    assert.deepEqual(prepare(value), expected);
  }
  for (const value of [response({ _readableState: {}, socket: {} }, 201), response(pull, 403), { number: '53' }, { number: 0 }, { body: 'invalid' }]) {
    assert.throws(() => prepare(value));
  }
  const confirm = values => run('Confirm PR Validation', values, { 'Prepare QA Transition': expected });
  const flagged = labels('bug', 'Flagged');
  for (const values of [flagged, [response(flagged)], [response(JSON.stringify(flagged))], [{ data: flagged }]]) {
    assert.deepEqual(confirm(values), [expected]);
  }
  for (const values of [[], [response([])], labels('bug'), [response(flagged, 403)],
    [response({ _readableState: {}, _writableState: {} })], [response('invalid')],
    [response([{ name: 'flagged' }])], [response([null])]]) {
    assert.deepEqual(confirm(values), [{ action: 'retry' }]);
  }
});

for (const scenario of ['new', 'reused', 'previously flagged']) {
  test('runs AI Review once for a ' + scenario + ' PR before QA', () => {
    const existing = scenario !== 'new';
    const alreadyFlagged = scenario === 'previously flagged';
    const stored = { ...dispatch, specification: '## Acceptance Criteria\nReject negative amounts.' };
    const validation = { changed_files: 1, tests: ['passed'], flagged: true };
    const pull = { number: 53, state: 'open',
      body: alreadyFlagged ? '<!-- factory-runner-validation: ' + runId + ' flagged -->' : 'Original description',
      labels: alreadyFlagged ? labels('bug', 'Flagged') : labels('bug'),
      head: { ref: dispatch.branch, repo: { full_name: repository } },
      base: { ref: 'main', repo: { full_name: repository } } };
    let issueData = issue;
    const visited = fixtureRun(stored, (name, url, body) => {
      switch (name) {
        case 'Get Runner Result': return response(result('Done', { validation }));
        case 'Get Linked Issue':
        case 'Refresh Linked Issue': return response(issueData);
        case 'Get Issue Timeline':
        case 'Refresh Issue Timeline': return response([building]);
        case 'Find Existing Pull Requests': return response(existing ? [pull] : []);
        case 'Compare Issue Branch': return response({ ahead_by: 1, files: [{}] });
        case 'Create Pull Request': return { ...pull, body: body.body };
        case 'Append Runner Validation': return response({ ...pull, body: body.body });
        case 'Ensure Flagged Label': return response({}, 422);
        case 'Flag Pull Request':
          assert.ok(url.endsWith('/issues/53/labels'));
          return labels('bug', 'Flagged');
        case 'List PR Comments': return response([]);
        case 'Read PR Files': return response([{ filename: 'amount.js', patch: '+return amount;' }]);
        case 'Generate AI Review':
          return response({ choices: [{ finish_reason: 'stop', message: { content: 'Check sign.' } }] });
        case 'Post AI Review':
          assert.ok(url.endsWith('/issues/53/comments'));
          return response(body, 201);
        case 'Update Issue Status':
          issueData = { ...issue, labels: labels(...body.labels) };
          return response(issueData);
        case 'Acknowledge Runner Result': return response(result('Done', { validation, acknowledged: true }));
        default: assert.fail('Unexpected step ' + name);
      }
    });
    assert.equal(visited.includes('Create Pull Request'), !existing);
    assert.equal(visited.includes('Append Runner Validation'), existing && !alreadyFlagged);
    assert.equal(visited.includes('Flag Pull Request'), !alreadyFlagged);
    const sequence = ['Run AI Review', 'Post AI Review', 'Update Issue Status',
      'Acknowledge Runner Result', 'Mark Result Processed'];
    assert.deepEqual(visited.filter(step => sequence.includes(step)), sequence);
    assert.equal(stored.result_processed, true);
    assert.deepEqual(issueData.labels, labels('bug', 'Your QA'));
  });
}

test('records independent results and retries a missing Flagged label before QA', () => {
  const stored = { ...dispatch };
  const pulls = [];
  let issueData = issue;
  const validation = { changed_files: 2, tests: ['Node.js: passed (exit 0), 42 tests'], flagged: true };
  let labelAttempts = 0;
  const http = (name, url, body) => {
    switch (name) {
      case 'Get Runner Result': return response(result('Done', { validation }));
      case 'Get Linked Issue':
      case 'Refresh Linked Issue': return response(issueData);
      case 'Get Issue Timeline':
      case 'Refresh Issue Timeline': return response([building]);
      case 'Find Existing Pull Requests': return response(pulls);
      case 'Compare Issue Branch': return response({ ahead_by: 1, files: [{}] });
      case 'Create Pull Request': {
        assert.match(body.body, /Node\.js: passed \(exit 0\), 42 tests/);
        assert.match(body.body, /Advarsel.*\.github/);
        const pull = { number: 31, body: body.body, state: 'open', labels: [],
          head: { ref: body.head, repo: { full_name: repository } },
          base: { ref: body.base, repo: { full_name: repository } } };
        pulls.push(pull);
        return response(pull, 201);
      }
      case 'Ensure Flagged Label': return response({}, 422);
      case 'List PR Comments': return response([]);
      case 'Post AI Review':
        assert.ok(url.endsWith('/issues/31/comments'));
        assert.match(body.body, /Acceptance Criteria mangler/);
        return response(body, 201);
      case 'Flag Pull Request':
        assert.ok(url.endsWith('/issues/31/labels'));
        assert.deepEqual(body.labels, ['Flagged']);
        if (++labelAttempts === 1) return undefined;
        pulls[0].labels = labels('Flagged');
        return response(pulls[0].labels);
      case 'Update Issue Status':
        issueData = { ...issue, labels: labels(...body.labels) };
        return response(issueData);
      case 'Acknowledge Runner Result':
        return response(result('Done', { validation, acknowledged: true }));
      default: assert.fail('Unexpected step ' + name);
    }
  };
  assert.equal(fixtureRun(stored, http).at(-1), 'Flag Pull Request');
  assert.equal(stored.result_processed, undefined);
  assert.equal(fixtureRun(stored, http).at(-1), 'Mark Result Processed');
  assert.equal(pulls.length, 1);
  assert.deepEqual(pulls[0].labels, labels('Flagged'));
  assert.deepEqual(issueData.labels, labels('bug', 'Your QA'));
});

test('late terminal results only acknowledge closed issues, including closure during result handling', () => {
  for (const status of ['Done', 'Question', 'Stuck']) {
    const terminal = validate(result(status));
    const closedBeforeTracking = { ...issue, state: 'closed' };
    const tracked = { ...closedBeforeTracking, labels: labels('Done', 'bug') };
    for (const closed of [closedBeforeTracking, tracked]) {
      const initial = plan(terminal, [building], closed);
      assert.equal(initial.action, 'ack');
      const final = refresh(plan(terminal), [building], closed);
      assert.equal(final.action, 'ack');
      assert.equal(final.labels, undefined);
    }
  }
  assert.deepEqual(next('Is Superseded Result'), ['Prepare Acknowledgement']);
  assert.deepEqual(next('Can Finalize Status'), ['Prepare Acknowledgement']);
});

test('closure during the final timeline read is observed before writing status labels', () => {
  const stored = { ...dispatch };
  let issueData = issue;
  const visited = fixtureRun(stored, name => {
    switch (name) {
      case 'Get Runner Result': return response(result('Question'));
      case 'Get Linked Issue':
      case 'Refresh Linked Issue': return response(issueData);
      case 'Get Issue Timeline': return response([building, comment('<!-- factory-runner-result: ' + runId + ' -->')]);
      case 'Refresh Issue Timeline':
        issueData = { ...issue, state: 'closed', labels: labels('Done', 'bug') };
        return [response([building]), response([])];
      case 'Acknowledge Runner Result': return response(result('Question', { acknowledged: true }));
      default: assert.fail('Unexpected step ' + name);
    }
  });
  assert.ok(visited.indexOf('Refresh Linked Issue') > visited.indexOf('Refresh Issue Timeline'));
  assert.ok(!visited.includes('Update Issue Status'));
  assert.equal(stored.result_processed, true);
});

test('reports limited evidence and retries incomplete or refused model answers', () => {
  const plan = { summary: 'Updated validation', criteria: 'Reject negative amounts.', reviewMarker: 'marker', pullNumber: 42 };
  const upstream = { 'Plan AI Review': plan };
  const [evidence] = run('Prepare Review Evidence', [
    response([{ filename: 'amount.js', patch: '+return amount >= 0;' }]),
    response([{ filename: 'icon.png' }]),
  ], upstream);
  assert.equal(evidence.incomplete, true);
  assert.match(evidence.changes, /amount >= 0/);
  upstream['Prepare Review Evidence'] = evidence;
  const format = (content, finish_reason = 'stop', refusal = null) =>
    run('Format AI Review', [response({ choices: [{ finish_reason, message: { content, refusal } }] })], upstream)[0];
  for (const bad of [format(' '), format('Partial', 'length'), format('Text', 'stop', 'Refused')]) {
    assert.equal(bad.ready, false);
    assert.equal(bad.commentBody, undefined);
  }
  const good = format('No visible deviations.');
  assert.match(good.commentBody, /No visible deviations/);
  assert.match(good.commentBody, /Kun dele/);
  assert.equal(next('Review Ready', 1)[0], 'Review Pending');
  assert.equal(next('Review Recorded', 1)[0], loop);
});

test('waits under the parent lock for the advisory sub-workflow before QA', () => {
  const call = node('Run AI Review');
  assert.equal(call.parameters.workflowId.value, review.id);
  assert.equal(call.parameters.options.waitForSubWorkflow, true);
  assert.equal(call.onError, 'continueErrorOutput');
  assert.deepEqual(next('PR Validation Recorded'), [call.name]);
  assert.deepEqual(next(call.name), ['Review Recorded']);
  assert.deepEqual(next(call.name, 1), [loop]);
  assert.deepEqual(next('Review Recorded'), ['Restore QA Transition']);
  assert.deepEqual(next('Restore QA Transition'), ['Prepare Status Update']);
  assert.equal(review.nodes[0].type, 'n8n-nodes-base.executeWorkflowTrigger');
  assert.equal(review.nodes[0].parameters.workflowInputs.values[0].name, 'request');
  const input = { action: 'pr', run_id: runId, pullNumber: 42 };
  const request = evaluate(call.parameters.workflowInputs.value.request, input, {}, 99);
  assert.throws(() => run('Validate Review Request', [{ request }]));
  assert.throws(() => run('Validate Review Request', [{ request: JSON.stringify({ ...input, pullNumber: '../' }) }]));
  const http = review.nodes.filter(n => n.type === 'n8n-nodes-base.httpRequest');
  assert.deepEqual(http.filter(n => n.parameters.method).map(n => n.name), ['Generate AI Review', 'Post AI Review']);
  for (const n of http) {
    assert.equal(n.onError, 'continueErrorOutput');
    assert.deepEqual(next(n.name, 1), ['Review Pending']);
  }
  assert.equal(run('Review Pending', [{}])[0].recorded, false);
  for (const graph of [workflow, review]) {
    const names = new Set(graph.nodes.map(n => n.name));
    for (const [source, outputs] of Object.entries(graph.connections)) {
      assert.ok(names.has(source), source);
      for (const edge of outputs.main.flat()) assert.ok(names.has(edge.node), edge.node);
    }
  }
});
