const assert = require('node:assert/strict');
const { test } = require('node:test');
const workflow = require('../workflows/collect-results-workflow.json');

const nodes = new Map(workflow.nodes.map(node => [node.name, node]));
const runId = 'a'.repeat(32);
const repository = 'Isabellabmj/AI-Software-Factory';
const dispatchTime = '2026-12-01T10:00:00.500Z';
const event = (type, name, created_at = '2026-12-01T10:00:00Z') => ({
  event: type, label: { name }, created_at,
});
const items = (...values) => values.map(json => ({ json }));
const compile = expression => new Function('$', '$json', '$execution', 'return (' + expression.slice(4, -2) + ')');

function fixture(status = 'Done') {
  const task = { id: 1, issue_number: 18, branch: 'issue-18', run_id: runId, status: 'Queued', createdAt: dispatchTime };
  const result = {
    issue_id: 18, branch: 'issue-18', run_id: runId, status,
    questions: ['Hvilket format?'], errors: ['Kunne ikke bygge'], acknowledged: false,
  };
  const issue = { state: 'open', user: { login: 'Isabellabmj' }, labels: [{ name: 'Building' }, { name: 'bug' }] };
  return {
    task, result, issue, rows: [task],
    events: [event('unlabeled', 'Approved'), event('labeled', 'Building')],
    pulls: [], comments: [], calls: [], failures: {}, branchStatus: 200, ahead: 1, files: [{}],
  };
}

// Walk the exported node graph, executing its Code nodes and expressions with
// mocked n8n item lookups, Data Table operations and HTTP responses.
function run(state) {
  const execution = { id: '7' };
  const lookup = (history, name) => {
    assert.ok(history.has(name), 'Missing linked item for ' + name);
    const [item] = history.get(name);
    return { first: () => item, itemMatching: () => item, item };
  };
  const evaluate = (value, input, history) => typeof value === 'string' && value.startsWith('={{ ')
    ? compile(value)(name => lookup(history, name), input[0]?.json, execution)
    : value;

  function walk(name, input, history) {
    if (!input.length || name === 'Process Tasks' && history.has(name)) return;
    const node = nodes.get(name);
    const p = node.parameters;
    const type = node.type.split('.').at(-1);
    const children = workflow.connections[name]?.main ?? [];
    function advance(output, values) {
      const next = new Map(history).set(name, values);
      for (const edge of children[output] ?? []) walk(edge.node, values, next);
    }

    if (type === 'splitInBatches') {
      for (const item of input) advance(1, [item]);
      return;
    }
    if (type === 'if') {
      advance(evaluate(p.conditions.conditions[0].leftValue, input, history) ? 0 : 1, input);
      return;
    }
    let response;
    try {
      switch (type) {
        case 'scheduleTrigger':
          response = input;
          break;
        case 'executeWorkflow':
          state.calls.push(name);
          response = state.lockDenied && name === 'Acquire Task Lock' ? [] : items({ owner: execution.id });
          break;
        case 'code':
          response = new Function('$input', '$', '$execution', p.jsCode)(
            { all: () => input, first: () => input[0] }, key => lookup(history, key), execution,
          );
          break;
        case 'dataTable': {
          if (p.operation === 'get') {
            response = items(...structuredClone(state.rows));
            break;
          }
          const [id, runId] = p.filters.conditions.map(condition => evaluate(condition.keyValue, input, history));
          const row = state.rows.find(row => row.id === id && row.run_id === runId);
          assert.ok(row);
          for (const [key, value] of Object.entries(p.columns.value)) row[key] = evaluate(value, input, history);
          response = items(structuredClone(row));
          break;
        }
        case 'httpRequest':
          response = request(state, name, p.method, evaluate(p.url, input, history),
            p.body && JSON.parse(evaluate(p.body, input, history)));
          break;
        default:
          assert.fail(type);
      }
    } catch (error) {
      if (node.onError !== 'continueErrorOutput' || error instanceof assert.AssertionError) throw error;
      state.calls.push('Retry ' + name);
      advance(1, items({ error: error.message }));
      return;
    }
    advance(0, response);
  }
  walk('Schedule Trigger', items({}), new Map());
}

function request(state, name, method, url, body) {
  state.calls.push(name);
  const response = (body, statusCode = 200) => items({ statusCode, body: structuredClone(body) });
  const fail = state.failures[name];
  if (fail) delete state.failures[name];
  if (fail === 'before') throw new Error('Temporary API failure');
  let output;
  switch (name) {
    case 'Read Issue':
    case 'Refresh Issue':
      if (name === 'Refresh Issue' && state.manualStatus) {
        state.issue.labels = [{ name: 'bug' }, { name: state.manualStatus }];
        state.events.push(event('labeled', state.manualStatus, '2026-12-01T10:12:00Z'));
      }
      output = response(state.issue);
      break;
    case 'Read Runner Result':
      assert.equal(url, 'http://host.docker.internal:8765/tasks/' + state.task.run_id);
      output = response(state.result);
      break;
    case 'Read Status History':
    case 'Refresh Status History':
      output = [...response(state.events.slice(0, 1)), ...response(state.events.slice(1))];
      break;
    case 'Find Pull Requests':
      assert.match(url, /state=all&base=main.*head=Isabellabmj:issue-18$/);
      output = [...response([]), ...response(state.pulls)];
      break;
    case 'Read Branch':
      output = response({}, state.branchStatus);
      break;
    case 'Compare Branch':
      output = response({ ahead_by: state.ahead, files: state.files });
      break;
    case 'Create Pull Request':
      assert.equal(method, 'POST');
      assert.equal(url, 'https://api.github.com/repos/' + repository + '/pulls');
      assert.equal(body.head, 'issue-18');
      assert.equal(body.base, 'main');
      state.pulls.push({ head: { ref: body.head, repo: { full_name: repository } }, base: { ref: body.base } });
      output = response(state.pulls.at(-1), 201);
      break;
    case 'Find Result Comments':
      output = [...response([]), ...response(state.comments)];
      break;
    case 'Create Result Comment':
      state.comments.push({ body: body.body, user: { login: 'Isabellabmj' } });
      output = response(state.comments.at(-1), 201);
      break;
    case 'Update Issue Labels':
      assert.equal(method, 'PATCH');
      state.issue.labels = body.labels.map(name => ({ name }));
      output = response(state.issue);
      break;
    case 'Acknowledge Runner':
      assert.equal(method, 'POST');
      assert.equal(url, 'http://host.docker.internal:8765/tasks/' + state.task.run_id + '/ack');
      assert.equal(state.task.result_state, 'applied');
      state.result.acknowledged = true;
      output = response(state.result);
      break;
    default:
      assert.fail(name);
  }
  if (fail === 'after') throw new Error('Response lost after write');
  return output;
}

const labels = state => state.issue.labels.map(label => label.name);

test('shares the minute schedule, lock, error workflow and Runner credential', () => {
  const start = require('../workflows/start-task-workflow.json');
  assert.equal(nodes.get('Schedule Trigger').parameters.rule.interval[0].minutesInterval, 1);
  assert.equal(workflow.settings.errorWorkflow, start.settings.errorWorkflow);
  assert.equal(workflow.settings.executionOrder, 'v1');
  assert.ok(nodes.get('Release Task Lock').position[1] > nodes.get('Read Runner Tasks').position[1]);
  for (const name of ['Read Runner Result', 'Acknowledge Runner']) {
    assert.equal(nodes.get(name).credentials.httpHeaderAuth.name, 'Software Factory - Runner');
  }
  assert.ok([...nodes.values()].every(node => !JSON.stringify(node.parameters).includes('/merge')));
  const state = fixture();
  state.lockDenied = true;
  run(state);
  assert.deepEqual(state.calls, ['Acquire Task Lock']);
});

for (const status of ['Queued', 'Running']) {
  test('records ' + status + ' without mutating GitHub or acknowledging', () => {
    const state = fixture(status);
    run(state);
    assert.equal(state.task.status, status);
    assert.deepEqual(labels(state), ['Building', 'bug']);
    assert.equal(state.result.acknowledged, false);
    assert.equal(state.calls.at(-1), 'Release Task Lock');
  });
}

test('finds an existing PR after a lost response and retries acknowledgement from durable state', () => {
  const state = fixture();
  state.failures['Create Pull Request'] = 'after';
  run(state);
  assert.equal(state.pulls.length, 1);
  assert.equal(state.result.acknowledged, false);
  assert.deepEqual(labels(state), ['Building', 'bug']);

  state.failures['Acknowledge Runner'] = 'after';
  run(state);
  assert.deepEqual(labels(state), ['bug', 'Your QA']);
  assert.equal(state.task.result_state, 'applied');
  state.calls.length = 0;
  run(state);
  assert.equal(state.task.result_state, 'acknowledged');
  assert.deepEqual(state.calls, ['Acquire Task Lock', 'Read Issue', 'Acknowledge Runner', 'Release Task Lock']);
  run(state);
  assert.equal(state.pulls.length, 1);
});

test('ignores a fork PR when looking for duplicates', () => {
  const state = fixture();
  state.pulls.push({ head: { ref: 'issue-18', repo: { full_name: 'someone/AI-Software-Factory' } }, base: { ref: 'main' } });
  run(state);
  assert.equal(state.pulls.length, 2);
  assert.deepEqual(labels(state), ['bug', 'Your QA']);
});

for (const [status, target, detail] of [
  ['Question', 'Waiting for you', 'Hvilket format?'],
  ['Stuck', 'Stuck', 'Kunne ikke bygge'],
]) {
  test('reuses the ' + status + ' comment after interruption and preserves other labels', () => {
    const state = fixture(status);
    state.failures['Create Result Comment'] = 'after';
    run(state);
    assert.equal(state.result.acknowledged, false);
    assert.deepEqual(labels(state), ['Building', 'bug']);
    run(state);
    assert.equal(state.comments.length, 1);
    assert.ok(state.comments[0].body.includes(detail));
    assert.deepEqual(labels(state), ['bug', target]);
    assert.equal(state.task.result_state, 'acknowledged');
  });
}

for (const branchStatus of [200, 404]) {
  test('records Stuck for Done without a usable branch (HTTP ' + branchStatus + ')', () => {
    const state = fixture();
    state.branchStatus = branchStatus;
    state.ahead = 0;
    state.files = [];
    state.failures['Update Issue Labels'] = 'after';
    run(state);
    assert.equal(state.result.acknowledged, false);
    run(state);
    assert.equal(state.task.status, 'Stuck');
    assert.equal(state.task.result_state, 'acknowledged');
    assert.deepEqual(labels(state), ['bug', 'Stuck']);
    assert.equal(state.pulls.length, 0);
    assert.equal(state.comments.length, 1);
    assert.match(state.comments[0].body, /ingen ændringer/);
  });
}

test('honors newer manual status history even if the issue is back in Building', () => {
  const state = fixture();
  state.events.push(event('unlabeled', 'Building', '2026-12-01T10:01:00Z'),
    event('labeled', 'Building', '2026-12-01T10:02:00Z'));
  run(state);
  assert.deepEqual(labels(state), ['Building', 'bug']);
  assert.equal(state.pulls.length, 0);
  assert.equal(state.task.result_state, 'acknowledged');
});

test('preserves a manual status change that happens during result processing', () => {
  const state = fixture('Question');
  state.manualStatus = 'Approved';
  run(state);
  assert.deepEqual(labels(state), ['bug', 'Approved']);
  assert.equal(state.comments.length, 1);
  assert.equal(state.task.result_state, 'acknowledged');
  assert.ok(!state.calls.includes('Update Issue Labels'));
});

test('ignores a terminal result when a newer dispatch for the issue is pending', () => {
  const state = fixture('Stuck');
  state.rows.push({ ...state.task, id: 2, run_id: null, status: 'Pending' });
  run(state);
  assert.deepEqual(labels(state), ['Building', 'bug']);
  assert.equal(state.comments.length, 0);
  assert.equal(state.task.result_state, 'acknowledged');
  assert.equal(state.rows[1].result_state, undefined);
});

test('does not process a foreign author or acknowledge a mismatched Runner response', () => {
  const foreign = fixture();
  foreign.issue.user.login = 'someone';
  run(foreign);
  assert.equal(foreign.task.result_state, 'ignored');
  assert.ok(!foreign.calls.includes('Read Runner Result'));

  for (const field of ['issue_id', 'branch', 'run_id']) {
    const state = fixture();
    state.result[field] = 'wrong';
    run(state);
    assert.equal(state.task.result_state, undefined);
    assert.equal(state.result.acknowledged, false);
    assert.ok(state.calls.includes('Retry Validate Result'));
  }
});

test('retries temporary API errors and leaves open work durable', () => {
  const state = fixture();
  state.failures['Read Status History'] = 'before';
  state.branchStatus = 503;
  run(state);
  run(state);
  assert.equal(state.result.acknowledged, false);
  assert.equal(state.task.result_state, undefined);
  state.branchStatus = 200;
  run(state);
  assert.equal(state.task.result_state, 'acknowledged');
});
