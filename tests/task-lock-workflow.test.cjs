const assert = require('node:assert/strict');
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { test } = require('node:test');
const { Worker } = require('node:worker_threads');

const lock = require('../workflows/task-lock-workflow.json');
const errorWorkflow = require('../workflows/task-lock-error-workflow.json');
const refine = require('../workflows/refine-task-workflow.json');
const start = require('../workflows/start-task-workflow.json');
const track = require('../workflows/track-pull-requests-workflow.json');
const node = (workflow, name) => workflow.nodes.find(candidate => candidate.name === name);
const successors = (workflow, name, output = 0) =>
  (workflow.connections[name]?.main[output] ?? []).map(connection => connection.node);
const claim = node(lock, 'Claim Task Lock');
const clear = node(lock, 'Clear Task Lock');
const claimResult = new Function('$input', '$', node(lock, 'Confirm Lock Acquired').parameters.jsCode);
const ownerStopped = new Function('$input', '$', node(lock, 'Confirm Lock Owner Stopped').parameters.jsCode);
const input = json => ({ first: () => ({ json }) });
const lookup = json => () => input(json);
const identifyFailedOwner = new Function('$input',
  node(errorWorkflow, 'Identify Failed Lock Owner').parameters.jsCode);

test('all three workflows dispatch automatic failures to the shared release workflow', () => {
  for (const workflow of [refine, start, track]) {
    assert.equal(workflow.settings.errorWorkflow, errorWorkflow.id);
    assert.equal(workflow.settings.saveDataErrorExecution, 'all');
  }
  assert.equal(node(errorWorkflow, 'Error Trigger').type, 'n8n-nodes-base.errorTrigger');
  assert.deepEqual(successors(errorWorkflow, 'Error Trigger'), ['Identify Failed Lock Owner']);
  assert.deepEqual(successors(errorWorkflow, 'Identify Failed Lock Owner'), ['Release Failed Execution Lock']);
  const release = node(errorWorkflow, 'Release Failed Execution Lock').parameters;
  assert.equal(release.workflowId.value, lock.id);
  assert.equal(release.workflowInputs.value.operation, 'release');
  assert.equal(release.workflowInputs.value.owner, '={{ $json.owner }}');
  assert.equal(release.options.waitForSubWorkflow, true);
});

test('error cleanup uses the failed execution ID and preserves the original error payload', t => {
  const db = fixture(t);
  const error = { message: 'Intentional failure', stack: 'Original stack' };
  const event = { execution: { id: '21', retryOf: '20', error }, workflow: { name: 'Start Task Workflow' } };
  const [{ json: { owner } }] = identifyFailedOwner(input(event));
  assert.equal(owner, '21');
  assert.deepEqual(event.execution.error, { message: 'Intentional failure', stack: 'Original stack' });
  db.update(claim, '21', 'unlocked');
  assert.equal(db.update(clear, owner).owner, 'unlocked');

  db.update(claim, '22', 'unlocked');
  assert.equal(db.update(clear, owner), undefined);
  assert.equal(db.owner(), '22');
});

test('trigger failures or invalid IDs never request lock release', () => {
  for (const event of [
    { trigger: { error: { message: 'Scheduler failure' } } },
    { execution: { retryOf: '20' } },
    { execution: { id: 'unlocked' } },
  ]) {
    assert.deepEqual(identifyFailedOwner(input(event)), []);
  }
});

test('n8n 2.36.9 lock trigger declares the two inputs used by all six callers', () => {
  const trigger = node(lock, 'When Executed by Another Workflow');
  const values = [{ name: 'operation' }, { name: 'owner' }];
  assert.equal(trigger.type, 'n8n-nodes-base.executeWorkflowTrigger');
  assert.equal(trigger.typeVersion, 1.2);
  assert.deepEqual(trigger.parameters, { workflowInputs: { values } });
  assert.deepEqual(successors(lock, trigger.name), ['Validate Lock Request']);

  const inputNames = values.map(({ name }) => name).sort();
  for (const workflow of [refine, start, track]) {
    for (const name of ['Acquire Task Lock', 'Release Task Lock']) {
      const call = node(workflow, name);
      assert.equal(call.type, 'n8n-nodes-base.executeWorkflow');
      assert.equal(call.typeVersion, 1.3);
      const { mappingMode, schema, value } = call.parameters.workflowInputs;
      assert.equal(mappingMode, 'defineBelow');
      assert.deepEqual(Object.keys(value).sort(), inputNames);
      assert.deepEqual(schema.map(({ id }) => id).sort(), inputNames);
      assert.ok(schema.every(({ type }) => type === 'string'));
    }
  }
});

// Model n8n v1 branch order and empty outputs using the exported graph.
function traceBranches(workflow, outputs = {}) {
  const trace = [];
  function visit(name) {
    trace.push(name);
    const activeOutputs = outputs[name] ?? [0];
    const next = activeOutputs.flatMap(output => successors(workflow, name, output));
    next.sort((a, b) => node(workflow, a).position[1] - node(workflow, b).position[1]);
    next.forEach(visit);
  }
  visit('Schedule Trigger');
  return trace;
}

function evaluate(value, $execution, $) {
  if (typeof value !== 'string' || !value.startsWith('={{')) return value;
  return new Function('$execution', '$', 'return (' + value.slice(3, -2) + ');')($execution, $);
}

// Execute the exported update predicates on a persistent database using separate
// connections, as the n8n Data Table does. n8n itself is outside this fixture.
function statement(update, owner, observed) {
  const { parameters } = update;
  assert.equal(parameters.operation, 'update');
  assert.equal(parameters.matchType, 'allConditions');
  assert.deepEqual(parameters.filters.conditions.map(({ keyName, condition }) => [keyName, condition]),
    [['id', 'eq'], ['owner', 'eq']]);
  const $ = name => input({ owner: name === 'Read Task Lock' ? observed : owner });
  return {
    sql: 'UPDATE factory_task_lock SET owner = ? WHERE id = ? AND owner = ? RETURNING id, owner',
    values: [
      evaluate(parameters.columns.value.owner, {}, $),
      ...parameters.filters.conditions.map(({ keyValue }) => evaluate(keyValue, {}, $)),
    ],
  };
}

function fixture(t) {
  const directory = mkdtempSync(join(tmpdir(), 'factory-task-lock-'));
  const path = join(directory, 'lock.sqlite');
  const db = new DatabaseSync(path);
  db.exec("CREATE TABLE factory_task_lock (id INTEGER PRIMARY KEY, owner TEXT NOT NULL); INSERT INTO factory_task_lock VALUES (1, 'unlocked')");
  t.after(() => {
    db.close();
    rmSync(directory, { recursive: true, force: true });
  });
  return {
    path,
    owner: () => db.prepare('SELECT owner FROM factory_task_lock WHERE id = 1').get().owner,
    update(update, owner, observed) {
      const { sql, values } = statement(update, owner, observed);
      return db.prepare(sql).get(...values);
    },
  };
}

function race(path, attempts) {
  const barrier = new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT);
  const workers = attempts.map(operation => new Promise((resolve, reject) => {
    const worker = new Worker(`
      const { parentPort, workerData } = require('node:worker_threads');
      const { DatabaseSync } = require('node:sqlite');
      const { path, sql, values, barrier, count } = workerData;
      const db = new DatabaseSync(path);
      db.exec('PRAGMA busy_timeout = 5000');
      const ready = new Int32Array(barrier);
      Atomics.add(ready, 0, 1);
      Atomics.notify(ready, 0);
      while (Atomics.load(ready, 0) < count) {
        const waiting = Atomics.load(ready, 0);
        if (waiting < count) Atomics.wait(ready, 0, waiting, 5000);
      }
      const result = db.prepare(sql).get(...values);
      db.close();
      parentPort.postMessage(result);
    `, { eval: true, workerData: { path, ...operation, barrier, count: attempts.length } });
    worker.once('message', resolve);
    worker.once('error', reject);
  }));
  return Promise.all(workers);
}

test('acquires and releases the persistent lock and verifies the returned owner', t => {
  const db = fixture(t);
  const row = db.update(claim, '21', db.owner());
  assert.deepEqual(claimResult(input(row), lookup({ owner: '21' })), [{ json: { owner: '21' } }]);
  assert.deepEqual(claimResult(input(row), lookup({ owner: '22' })), []);
  assert.equal(db.update(clear, '21').owner, 'unlocked');
  assert.equal(db.owner(), 'unlocked');
});

test('only one concurrent workflow can claim the lock or process the task', async t => {
  const db = fixture(t);
  const observed = db.owner();
  const owners = ['21', '22', '23'];
  const results = await race(db.path, owners.map(owner => statement(claim, owner, observed)));
  const allowed = results.flatMap((row, index) =>
    row ? claimResult(input(row), lookup({ owner: owners[index] })) : []);
  assert.equal(allowed.length, 1);
  assert.equal(db.owner(), allowed[0].json.owner);
});

test('recovers terminal owners but keeps active or unknown owners locked', t => {
  const db = fixture(t);
  db.update(claim, '21', 'unlocked');
  for (const status of ['running', 'waiting', 'new', 'unknown', undefined]) {
    assert.deepEqual(ownerStopped(input({ id: 21, status }), lookup({ owner: '21' })), []);
  }
  assert.throws(() => ownerStopped(input({ id: 22, status: 'crashed' }), lookup({ owner: '21' })));
  for (const status of ['error', 'canceled', 'success', 'crashed']) {
    assert.equal(ownerStopped(input({ id: 21, status }), lookup({ owner: '21' })).length, 1);
  }
  assert.equal(db.update(claim, '22', '21').owner, '22');
  assert.equal(db.owner(), '22');
});

test('a concurrent recovery or stale release cannot overwrite a new owner', async t => {
  const db = fixture(t);
  db.update(claim, '21', 'unlocked');
  const results = await race(db.path, ['22', '23'].map(owner => statement(claim, owner, '21')));
  const winner = results.find(Boolean);
  assert.equal(results.filter(Boolean).length, 1);
  assert.equal(db.update(clear, '21'), undefined);
  assert.equal(db.owner(), winner.owner);
});

test('a handled refinement failure finishes recovery before release', t => {
  const db = fixture(t);
  db.update(claim, '21', 'unlocked');
  for (const failedNode of ['Refine Task', 'Create Comment']) {
    const trace = traceBranches(refine, {
      [failedNode]: [1],
      'Find New Clarifications': [],
    });
    assert.ok(trace.includes('Restore Previous Status'));
    assert.ok(trace.includes('Find New Clarifications'));
    assert.ok(!trace.includes('Set Ready for approval'));
    assert.equal(trace.at(-1), 'Release Task Lock');
  }
  assert.equal(db.update(clear, '21').owner, 'unlocked');
  assert.equal(db.update(claim, '22', 'unlocked').owner, '22');
});

test('release runs once after successful task branches or zero items', () => {
  for (const [workflow, emptyNodes] of [
    [refine, ['Get Ideas', 'Get Issues Ready for Approval']],
    [start, ['Get Approved Tasks']],
    [track, ['Select Pull Request Activity']],
  ]) {
    for (const outputs of [{}, Object.fromEntries(emptyNodes.map(name => [name, []]))]) {
      if (workflow === start) outputs['Has Unfinished Dispatch'] = [1];
      const trace = traceBranches(workflow, outputs);
      assert.equal(trace.at(-1), 'Release Task Lock');
      assert.equal(trace.filter(name => name === 'Release Task Lock').length, 1);
      for (const name of emptyNodes) assert.ok(trace.includes(name));
    }
  }
});

test('an active owner or a lost acquisition race emits no items and schedules no task branch', t => {
  const db = fixture(t);
  assert.notEqual(claim.alwaysOutputData, true);
  const observed = db.owner();
  const winner = db.update(claim, '21', observed);
  const lostClaim = db.update(claim, '22', observed);
  const outcomes = [
    ownerStopped(input({ id: 21, status: 'running' }), lookup({ owner: '21' })),
    lostClaim ? claimResult(input(lostClaim), lookup({ owner: '22' })) : [],
    claimResult(input(winner), lookup({ owner: '22' })),
  ];
  assert.equal(db.owner(), '21');
  for (const outcome of outcomes) {
    assert.deepEqual(outcome, []);
    for (const workflow of [refine, start, track]) {
      const acquire = node(workflow, 'Acquire Task Lock');
      assert.notEqual(acquire.alwaysOutputData, true);
      assert.equal(acquire.onError, undefined);
      assert.deepEqual(traceBranches(workflow, { 'Acquire Task Lock': outcome }),
        ['Schedule Trigger', 'Acquire Task Lock']);
    }
  }
});

test('all task routes run after acquisition and release last, including handled errors', () => {
  for (const workflow of [refine, start, track]) {
    assert.deepEqual(successors(workflow, 'Schedule Trigger'), ['Acquire Task Lock']);
    assert.equal(workflow.settings.executionOrder, 'v1');
    const branches = successors(workflow, 'Acquire Task Lock');
    assert.equal(branches.at(-1), 'Release Task Lock');
    for (const branch of branches.slice(0, -1)) {
      assert.ok(node(workflow, branch).position[1] < node(workflow, 'Release Task Lock').position[1]);
    }
    for (const [name, operation] of [['Acquire Task Lock', 'acquire'], ['Release Task Lock', 'release']]) {
      const config = node(workflow, name).parameters;
      assert.equal(config.workflowId.value, lock.id);
      assert.equal(config.options.waitForSubWorkflow, true);
      assert.equal(config.workflowInputs.value.operation, operation);
      assert.equal(evaluate(config.workflowInputs.value.owner, { id: '21' }), '21');
    }
    const github = workflow.nodes.filter(node => node.type === 'n8n-nodes-base.github');
    for (const task of github) {
      const { value } = task.parameters.owner;
      assert.equal(evaluate(value, { id: '21' }, lookup({ owner: '21' })), 'Isabellabmj');
      assert.throws(() => evaluate(value, { id: '22' }, lookup({ owner: '21' })), /acquire the task lock/);
    }
  }
  for (const name of ['Refine Task', 'Create Comment']) {
    assert.equal(node(refine, name).onError, 'continueErrorOutput');
    assert.deepEqual(successors(refine, name, 1), ['Refresh Failed Refinement Issue']);
  }
  assert.deepEqual(successors(refine, 'Refresh Failed Refinement Issue'), ['Can Restore Open Issue']);
  assert.deepEqual(successors(refine, 'Can Restore Open Issue'), ['Restore Previous Status']);
  assert.equal(successors(refine, 'Restore Previous Status').length, 0);
});

test('owner lookup failures stop recovery and cannot fall through to a claim', () => {
  const ownerLookup = node(lock, 'Read Lock Owner Execution');
  assert.equal(ownerLookup.onError, undefined);
  assert.deepEqual(successors(lock, ownerLookup.name), ['Confirm Lock Owner Stopped']);
  assert.deepEqual(successors(lock, ownerLookup.name, 1), []);
  assert.deepEqual(successors(lock, 'Confirm Lock Owner Stopped'), ['Claim Task Lock']);
});

test('Start Task serializes its existing Building check with the status write', async t => {
  const db = fixture(t);
  assert.deepEqual(successors(start, 'Validate Author'), ['Check Building Tasks']);
  const buildingCheck = node(start, 'Check Building Tasks');
  assert.equal(buildingCheck.executeOnce, true);
  assert.equal(buildingCheck.alwaysOutputData, true);
  assert.equal(buildingCheck.parameters.getRepositoryIssuesFilters.labels, 'Building');
  assert.deepEqual(successors(start, 'Check Building Tasks'), ['Is Factory Available']);
  assert.deepEqual(successors(start, 'Is Factory Available'), ['Restore Approved Tasks']);
  assert.deepEqual(successors(start, 'Restore Approved Tasks'), ['Get Approval Timeline']);
  assert.deepEqual(successors(start, 'Is Factory Available', 1), []);
  assert.deepEqual(successors(start, 'Get Approval Timeline'), ['Select Task']);
  assert.deepEqual(successors(start, 'Select Task'), ['Persist Dispatch']);
  assert.deepEqual(successors(start, 'Persist Dispatch'), ['Prepare Dispatch']);
  assert.deepEqual(successors(start, 'Already Building', 1), ['Set Building']);
  const contenders = await race(db.path, ['21', '22'].map(owner => statement(claim, owner, 'unlocked')));
  assert.equal(contenders.filter(Boolean).length, 1);
  const issues = [{ status: 'Approved' }, { status: 'Approved' }];
  const check = node(start, 'Is Factory Available').parameters.conditions.conditions[0];
  const markBuilding = () => {
    const $json = issues.find(issue => issue.status === 'Building') ?? {};
    const count = new Function('$json', 'return ' + check.leftValue.slice(3, -2))($json);
    if (count === check.rightValue) issues.find(issue => issue.status === 'Approved').status = 'Building';
  };
  markBuilding();
  db.update(clear, db.owner());
  assert.equal(db.update(claim, '23', 'unlocked').owner, '23');
  markBuilding();
  assert.equal(issues.filter(issue => issue.status === 'Building').length, 1);
});
