const assert = require('node:assert/strict');
const { test } = require('node:test');
const refine = require('../workflows/refine-task-workflow.json');
const start = require('../workflows/start-task-workflow.json');

const owner = 'Isabellabmj';
const issue = { number: 12, state: 'open', user: { login: owner },
  labels: [{ name: 'Waiting for you' }, { name: 'feature' }] };
const runId = 'a'.repeat(32);
const original = '[AI-REFINEMENT]\r\nApproved spec';
const row = { id: 8, issue_number: 12, run_id: runId, status: 'Question',
  specification: original, result_processed: true };
const comment = (id, body, login = owner) => ({ event: 'commented', id, body, user: { login } });
const question = comment(20, '<!-- factory-runner-result: ' + runId +
  ' -->\n\n## Spørgsmål fra Coding Agent\n\n- Which option?');
const label = (id, name, event = 'labeled', login = owner) =>
  ({ id, event, label: { name }, actor: { login }, created_at: '2026-12-01T10:00:00Z' });
const waiting = label(100, 'Waiting for you');
const approved = label(102, 'Approved');
const reply = comment(26, 'Use option B.');
const item = json => ({ json });
const node = (workflow, name) => workflow.nodes.find(n => n.name === name);
const next = (workflow, name, output = 0) => workflow.connections[name].main[output].map(e => e.node);
function run(workflow, name, pages, sources) {
  const input = { all: () => pages.map(body => item({ body })) };
  return new Function('$input', '$', '$execution', node(workflow, name).parameters.jsCode)(
    input, key => sources[key], { id: 42 },
  ).map(({ json }) => json);
}
function plan(pages, rows = [row], candidate = issue, lockOwner = '42') {
  return run(refine, 'Plan Answer', pages, {
    'Acquire Task Lock': { first: () => item({ owner: lockOwner }) },
    'Read Question Dispatches': { all: () => rows.map(item) },
    'Get Waiting Tasks': { itemMatching: () => item(candidate) },
  });
}
function select(events, rows) {
  return run(start, 'Select Task', [events], {
    'Read Dispatch History': { all: () => rows.map(item) },
    'Restore Approved Tasks': { itemMatching: () => item(issue) },
  });
}

test('only the first new human reply from the owner after the latest question is recorded', () => {
  const noise = [
    comment(21, 'Outsider', 'outsider'),
    comment(22, '[AI-REFINEMENT]\nFactory refinement'),
    comment(23, 'Rejection\n\n<!-- factory-runner-rejection: 7 -->'),
    comment(24, '<!-- factory-runner-result: abc no-changes -->'),
    { ...comment(25, 'App comment'), performed_via_github_app: { id: 1 } },
    comment(29, '   '),
  ];
  assert.deepEqual(plan([[comment(19, 'Old answer'), question, waiting, ...noise]]), []);
  const [answer] = plan([[comment(19, 'Old answer'), question], [...noise, reply, waiting, comment(27, 'Later')]]);
  const saved = JSON.parse(answer.resume_answer);
  assert.equal(saved.waiting_id, waiting.id);
  assert.equal(saved.answer_id, reply.id);
  assert.equal(saved.specification, original + '\n\n## Afklaring til Coding Agent\n\n' +
    '## Spørgsmål fra Coding Agent\n\n- Which option?\n\n' +
    '### Svar fra Isabellabmj (GitHub-kommentar 26)\n\nUse option B.');
  assert.deepEqual(answer.labels, ['feature', 'Approved']);
});

test('approval is guarded by the shared lock and requires the current processed Question dispatch', () => {
  const pages = [[question, waiting, reply]];
  assert.throws(() => plan(pages, [row], issue, 'another execution'), /acquire the task lock/);
  assert.deepEqual(plan(pages, [row], { ...issue, user: { login: 'outsider' } }), []);
  assert.deepEqual(plan(pages, [row], { ...issue, labels: [{ name: 'Approved' }] }), []);
  assert.deepEqual(plan(pages, [{ ...row, result_processed: false }]), []);
  assert.deepEqual(plan(pages, [row, { ...row, id: 9, status: 'Running' }]), []);
  assert.deepEqual(plan([[question, waiting, reply, label(103, 'Waiting for you')]]), []);
  assert.deepEqual(plan([[question, waiting, reply, { ...question, id: 30,
    body: question.body.replace(runId, 'b'.repeat(32)) }]]), []);
  assert.deepEqual(next(refine, 'Acquire Task Lock').slice(-2), ['Read Question Dispatches', 'Release Task Lock']);
  assert.deepEqual(next(refine, 'Answer Already Recorded', 1), ['Record Answer']);
  assert.deepEqual(next(refine, 'Record Answer'), ['Refresh Answered Issue']);
  assert.deepEqual(next(refine, 'Answer Already Recorded'), ['Refresh Answered Issue']);
  assert.deepEqual(next(refine, 'Refresh Answered Issue'), ['Can Approve Open Issue']);
  assert.deepEqual(next(refine, 'Can Approve Open Issue'), ['Approve Answered Task']);
  assert.deepEqual(next(refine, 'Can Approve Open Issue', 1), []);
  const approval = node(refine, 'Approve Answered Task');
  const evaluate = expression => new Function('$json', '$', 'return ' + expression.slice(3, -2))(
    { body: { ...issue, labels: [{ name: 'feature' }, { name: 'Waiting for you' }] } },
  );
  assert.equal(evaluate(approval.parameters.issueNumber), issue.number);
  assert.deepEqual(evaluate(approval.parameters.editFields.labels), [{ label: 'feature' }, { label: 'Approved' }]);
});

test('a failed label write reuses the saved answer and Start Task submits it once per dispatch', () => {
  const [answer] = plan([[question, waiting, reply]]);
  const recorded = { ...row, resume_answer: answer.resume_answer };
  const [retry] = plan([[question, waiting, comment(28, 'Replacement text')]], [recorded]);
  assert.equal(retry.recorded, true);
  assert.equal(retry.resume_answer, undefined);
  const events = [comment(10, original), label(90, 'Approved'), question, waiting, reply];
  const dropWaiting = label(101, 'Waiting for you', 'unlabeled');
  for (const transition of [[dropWaiting, approved], [approved, dropWaiting]]) {
    const [dispatch] = select([...events, ...transition], [recorded]);
    assert.deepEqual(dispatch, { issue_number: 12, branch: 'issue-12',
      specification: JSON.parse(answer.resume_answer).specification });
    const request = node(start, 'Submit to Runner').parameters.body;
    const submit = new Function('$', '$json', 'return ' + request.slice(3, -2));
    assert.deepEqual(JSON.parse(submit(() => ({ first: () => item(dispatch) }), { body: issue })),
      { issue_id: 12, specification: dispatch.specification });
  }
  assert.deepEqual(select([...events, label(102, 'Approved', 'labeled', 'outsider')], [recorded]), []);
  const newest = { ...row, id: 9, status: 'Queued' };
  assert.deepEqual(select([...events, approved], [recorded, newest]), []);
});

test('all refinement status writes require a fresh open issue with the expected status', () => {
  for (const [read, gate, write, status] of [
    ['Refresh Issue Before Refining', 'Can Mark Issue Refining', 'Set Refining', 'Ideas'],
    ['Refresh Refined Issue', 'Can Mark Open Issue Ready', 'Set Ready for approval', 'Refining'],
    ['Refresh Failed Refinement Issue', 'Can Restore Open Issue', 'Restore Previous Status', 'Refining'],
    ['Refresh Answered Issue', 'Can Approve Open Issue', 'Approve Answered Task', 'Waiting for you'],
  ]) {
    assert.deepEqual(next(refine, read), [gate]);
    assert.deepEqual(next(refine, gate), [write]);
    assert.deepEqual(next(refine, gate, 1), []);
    const condition = node(refine, gate).parameters.conditions.conditions[0].leftValue;
    const evaluate = body => new Function('$json', '$', 'return (' + condition.slice(3, -2) + ')')(
      { body }, () => ({ item: item({ previousStatus: 'Ideas' }) }),
    );
    const open = { ...issue, labels: [{ name: status }] };
    assert.equal(evaluate(open), true);
    assert.equal(evaluate({ ...open, state: 'closed' }), false);
    assert.equal(evaluate({ ...open, labels: [...open.labels, { name: 'Done' }] }), false);
    assert.deepEqual(Object.keys(node(refine, write).parameters.editFields), ['labels']);
  }
});
