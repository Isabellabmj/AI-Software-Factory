const assert = require('node:assert/strict');
const { test } = require('node:test');
const workflow = require('../workflows/track-pull-requests-workflow.json');

const node = name => workflow.nodes.find(candidate => candidate.name === name);
const selectActivity = new Function('$input', node('Select Pull Request Activity').parameters.jsCode);
const planStatus = new Function('$input', '$', node('Plan Status Change').parameters.jsCode);

const repository = 'Isabellabmj/AI-Software-Factory';
const openedAt = '2026-12-01T09:00:00Z';
const closedAt = '2026-12-01T10:00:00Z';
const retryAt = '2026-12-01T11:00:00Z';

function pull(number, branch = 'issue-42', state = 'open', mergedAt = null, base = 'main') {
  return {
    number, state, head: { ref: branch, repo: { full_name: repository } }, base: { ref: base },
    created_at: openedAt, closed_at: state === 'closed' ? closedAt : null, merged_at: mergedAt,
  };
}

function select(...pages) {
  return selectActivity({ all: () => pages.map(body => ({ json: { body } })) });
}

function plan(activity, labels, overrides = {}, statusCode = 200, historyPages = [[]]) {
  const body = {
    user: { login: 'Isabellabmj' },
    state: 'open',
    created_at: '2026-11-30T09:00:00Z',
    labels: labels.map(name => ({ name })),
    ...overrides,
  };
  const input = { all: () => historyPages.map(events => ({ json: { statusCode: 200, body: events } })) };
  const lookup = name => ({
    itemMatching: () => ({ json: name === 'Get Linked Issue' ? { statusCode, body } : activity }),
  });
  return planStatus(input, lookup)[0].json;
}

function statusEvent(name, created_at = retryAt, event = 'labeled') {
  return { event, label: { name }, created_at };
}

test('selects only issue branches and recognizes all three PR activities across pages', () => {
  const results = select(
    [pull(1), pull(2, 'feature/issue-42'), pull(3, 'issue-42-fix'), pull(4, 'issue-0')],
    [pull(5, 'issue-43', 'closed'), pull(6, 'issue-44', 'closed', '2026-12-01T10:00:00Z')],
    [pull(7, 'issue-45', 'closed', '2026-12-01T10:00:00Z', 'dev')],
  );
  assert.deepEqual(results.map(item => item.json), [
    { issueNumber: 42, pullRequestNumber: 1, activity: 'opened', activityAt: openedAt },
    { issueNumber: 43, pullRequestNumber: 5, activity: 'closed_without_merge', activityAt: closedAt },
    { issueNumber: 44, pullRequestNumber: 6, activity: 'merged', activityAt: closedAt },
  ]);
  assert.deepEqual(results.map(item => item.pairedItem.item), [0, 1, 1]);
  assert.deepEqual(select([]), []);
});

test('requires a same-repository source and main target for every activity', () => {
  for (const [state, mergedAt] of [['open', null], ['closed', null], ['closed', closedAt]]) {
    const valid = pull(10, 'issue-42', state, mergedAt);
    for (const repo of [{ full_name: 'someone/AI-Software-Factory' }, { full_name: 'Isabellabmj/other-repo' }, null]) {
      assert.deepEqual(select([{ ...valid, head: { ...valid.head, repo } }]), []);
    }
    assert.deepEqual(select([{ ...valid, base: { ref: 'dev' } }]), []);
    assert.equal(select([valid]).length, 1);
  }
});

test('orders competing PRs by activity timestamp, including merges and closures', () => {
  const closed = pull(10, 'issue-42', 'closed');
  const opened = { ...pull(12), created_at: retryAt };
  const merged = pull(11, 'issue-42', 'closed', closedAt);
  assert.equal(select([opened], [closed])[0].json.pullRequestNumber, 12);
  assert.equal(select([opened], [closed, merged])[0].json.pullRequestNumber, 12);
  assert.equal(select([opened], [{ ...merged, merged_at: '2026-12-01T12:00:00Z' }])[0].json.pullRequestNumber, 11);
});

test('moves a Building issue to Your QA and preserves its other labels', () => {
  const [{ json: activity }] = select([pull(1)]);
  const update = plan(activity, ['bug', 'Building', 'priority']);
  assert.equal(update.shouldUpdate, true);
  assert.deepEqual(update.labels, ['bug', 'priority', 'Your QA']);
  assert.equal(plan(activity, update.labels).decision, 'status_already_set');
  assert.equal(plan(activity, ['Approved']).decision, 'issue_not_building');
});

test('waits for the Flagged label before handling a flagged PR opening', () => {
  const body = '<!-- factory-runner-validation: ' + 'a'.repeat(32) + ' flagged -->';
  assert.deepEqual(select([{ ...pull(1), body, labels: [] }]), []);
  assert.equal(select([{ ...pull(1), body, labels: [{ name: 'Flagged' }] }])[0].json.activity, 'opened');
  assert.equal(select([{ ...pull(1, 'issue-42', 'closed'), body }])[0].json.activity, 'closed_without_merge');
});

test('moves an already closed issue to Done when its PR merges into main', () => {
  const [{ json: activity }] = select([pull(1, 'issue-42', 'closed', '2026-12-01T10:00:00Z')]);
  const update = plan(activity, ['Your QA', 'enhancement'], { state: 'closed' });
  assert.deepEqual(update.labels, ['enhancement', 'Done']);
  assert.equal(plan(activity, update.labels, { state: 'closed' }).shouldUpdate, false);
});

test('moves an unmerged closure to Stuck and leaves completed issues alone', () => {
  const [{ json: activity }] = select([pull(1, 'issue-42', 'closed')]);
  const update = plan(activity, ['Building', 'enhancement']);
  assert.deepEqual(update.labels, ['enhancement', 'Stuck']);
  assert.equal(plan(activity, update.labels).shouldUpdate, false);
  assert.equal(plan(activity, ['Done']).decision, 'issue_already_done');
});

test('ignores historical closures after a retry is approved or started', () => {
  const [{ json: activity }] = select([pull(1, 'issue-42', 'closed')]);
  for (const status of ['Approved', 'Building']) {
    const result = plan(activity, [status], {}, 200, [
      [statusEvent('Your QA', openedAt)],
      [statusEvent(status)],
    ]);
    assert.equal(result.shouldUpdate, false);
    assert.equal(result.decision, 'historical_pr_activity');
  }
});

test('keeps the historical PR check for open issues and gives closure priority', () => {
  const [{ json: activity }] = select([pull(1, 'issue-42', 'closed', closedAt)]);
  const history = [[statusEvent('Waiting for you')]];
  assert.equal(plan(activity, ['Waiting for you'], {}, 200, history).decision, 'historical_pr_activity');
  assert.deepEqual(plan(activity, ['Waiting for you'], { state: 'closed' }, 200, history).labels, ['Done']);
});

test('updates Waiting for you on newer activity and ignores unrelated label events', () => {
  const [{ json: activity }] = select([pull(1, 'issue-42', 'closed', closedAt)]);
  const result = plan(activity, ['Waiting for you', 'bug'], {}, 200, [
    [statusEvent('Waiting for you', openedAt)],
    [statusEvent('bug')],
  ]);
  assert.deepEqual(result.labels, ['bug', 'Done']);
});

test('treats a same-second status edit as newer when ordering cannot be established', () => {
  const [{ json: activity }] = select([pull(1, 'issue-42', 'closed')]);
  const result = plan(activity, ['Approved'], {}, 200, [[statusEvent('Stuck', closedAt, 'unlabeled')]]);
  assert.equal(result.decision, 'historical_pr_activity');
});

test('skips unauthorized or missing issues and reports unexpected read failures', () => {
  const [{ json: activity }] = select([pull(1, 'issue-42', 'closed')]);
  assert.equal(plan(activity, ['Building'], { user: { login: 'someone-else' } }).decision,
    'issue_author_not_allowed');
  assert.equal(plan(activity, [], {}, 404).decision, 'linked_issue_not_found');
  assert.equal(plan(activity, [], { pull_request: {} }).decision, 'linked_issue_not_found');
  assert.throws(() => plan(activity, [], {}, 403), /issue #42 \(HTTP 403\)/);
});

test('schedules read-only PR requests and writes only issue labels on the update path', () => {
  assert.equal(node('Schedule Trigger').type, 'n8n-nodes-base.scheduleTrigger');
  assert.match(node('Get Pull Requests').parameters.url, /\/pulls\?state=all/);
  assert.ok(node('Get Pull Requests').parameters.options.pagination);
  assert.match(node('Get Issue Status History').parameters.url, /\/events\?per_page=100/);
  assert.ok(node('Get Issue Status History').parameters.options.pagination);
  assert.equal(workflow.settings.saveDataSuccessExecution, 'all');
  assert.deepEqual(workflow.connections['Needs Status Change'].main,
    [[{ node: 'Update Issue Status', type: 'main', index: 0 }]]);
  const githubNodes = workflow.nodes.filter(item => item.type === 'n8n-nodes-base.github');
  assert.deepEqual(githubNodes.map(item => item.parameters.operation), ['edit']);
  assert.deepEqual(Object.keys(githubNodes[0].parameters.editFields), ['labels']);
  const httpNodes = workflow.nodes.filter(item => item.type === 'n8n-nodes-base.httpRequest');
  assert.ok(httpNodes.every(item => (item.parameters.method ?? 'GET') === 'GET'));
});

test('reconciles all pages of closed issues, including issues without a PR, once per issue', () => {
  const planClosed = new Function('$input', node('Plan Closed Issue Status').parameters.jsCode);
  const closed = (number, names, overrides = {}) => ({
    number, state: 'closed', user: { login: 'Isabellabmj' },
    closed_by: { login: 'someone-else' }, labels: names.map(name => ({ name })), ...overrides,
  });
  const scan = (...pages) => planClosed({ all: () => pages.map(body => ({ json: { body } })) });
  const first = closed(1, ['bug', 'Building', 'Waiting for you', 'priority']);
  const second = closed(2, ['Done', 'Stuck'], { user: { login: 'isabellabmj' } });
  assert.deepEqual(scan([
    first, closed(3, ['Building'], { user: { login: 'someone-else' } }),
    closed(4, ['Building'], { pull_request: {} }), closed(5, ['Approved'], { state: 'open' }),
  ], [first, second, closed(6, ['Done', 'bug']), closed(7, [])]), [
    { json: { issueNumber: 1, labels: ['bug', 'priority', 'Done'] }, pairedItem: { item: 0 } },
    { json: { issueNumber: 2, labels: ['Done'] }, pairedItem: { item: 1 } },
    { json: { issueNumber: 7, labels: ['Done'] }, pairedItem: { item: 1 } },
  ]);
  assert.deepEqual(scan([closed(1, ['bug', 'priority', 'Done']), closed(2, ['Done']), closed(7, ['Done'])]), []);
  assert.deepEqual(scan([]), []);
  assert.match(node('Get Closed Issues').parameters.url, /\/issues\?state=closed&creator=Isabellabmj/);
  assert.ok(node('Get Closed Issues').parameters.options.pagination);
  const next = name => workflow.connections[name].main[0].map(edge => edge.node);
  assert.deepEqual(next('Acquire Task Lock'), ['Get Closed Issues', 'Get Pull Requests', 'Release Task Lock']);
  assert.deepEqual(next('Get Closed Issues'), ['Plan Closed Issue Status']);
  assert.deepEqual(next('Plan Closed Issue Status'), ['Update Issue Status']);
});

test('open and unmerged pull requests cannot assign their status to a closed issue', () => {
  for (const pr of [pull(1), pull(2, 'issue-42', 'closed')]) {
    const [{ json: activity }] = select([pr]);
    assert.deepEqual(plan(activity, ['Building', 'bug'], { state: 'closed' }).labels, ['bug', 'Done']);
    assert.equal(plan(activity, ['Done', 'bug'], { state: 'closed' }).shouldUpdate, false);
  }
});
