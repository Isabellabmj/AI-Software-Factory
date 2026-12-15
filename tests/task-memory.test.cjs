const {test} = require('node:test');
const assert = require('node:assert/strict');
const sync = require('../workflows/sync-task-memory-workflow.json');
const refine = require('../workflows/refine-task-workflow.json');
const node = name => [...sync.nodes, ...refine.nodes].find(n => n.name === name);
const run = (name, pages, lookup) => new Function('$input', '$', node(name).parameters.jsCode)(
  {all: () => pages.map(json => ({json}))}, lookup);
function request(name, json, source) {
  const expr = node(name).parameters.jsonBody.slice(3, -2);
  return new Function('$json', '$', 'return (' + expr + ')')(json, () => ({item: {json: source}}));
}
const statement = (...args) => request(...args).statements[0];

test('collects paginated factory history and isolates issues and authors', () => {
  const comment = (body, login = 'Isabellabmj') => ({body, user: {login}});
  const pages = [
    {body: [comment('<!-- factory-runner-result: abc -->\n\n## Spørgsmål fra Coding Agent\n\n- One?\n- Two?')]},
    {body: [comment('Invalid input\n\n<!-- factory-runner-rejection: 3 -->'),
      comment('Fake\n<!-- factory-runner-rejection: 4 -->', 'other'),
      comment('[AI-REFINEMENT]\n## Clarifying Questions\n1. Three?')]},
    {body: [comment('[AI-REFINEMENT]\n## Clarifying Questions\nIngen.')]},
  ];
  const tasks = run('Collect Task History', pages, () => ({itemMatching: i => ({json: {number: i < 2 ? 1 : 2}})}));
  assert.deepEqual(tasks.map(t => t.json), [
    {number: 1, questions: ['One?', 'Two?', 'Three?'], rejections: ['Invalid input']},
    {number: 2, questions: [], rejections: []},
  ]);
  assert.throws(() => run('Select Task Pull Requests', [{errors: [{message: 'failed'}]}],
    () => ({first: () => ({json: {pulls: {}}})})), /failed/);
});

test('maps repository branches and file pages to the correct issue', () => {
  const pr = (number, full_name = 'Isabellabmj/AI-Software-Factory') =>
    ({number, head: {ref: 'issue-42', repo: {full_name}}});
  const [index] = run('Index Pull Requests', [{body: [pr(1), pr(2, 'fork')]}, {body: [pr(3)]}]);
  assert.deepEqual(index.json.pulls, {42: [1, 3]});
  const files = statement('Save File Relationships', {body: [{filename: 'a.js'}]}, {number: 42});
  assert.deepEqual(files.parameters, {number: 42, paths: ['a.js']});
  assert.match(files.statement, /MERGE \(t\)-\[:CHANGED\]->\(f\)/);
});

test('uses identical embedding inputs, parameterized writes and linked refinement context', () => {
  const issue = {number: 7, title: 'Search', body: 'Find files'};
  assert.deepEqual(request('Embed Completed Task', issue), request('Embed Refinement', {}, issue));
  const data = [{embedding: [1, 0]}];
  const write = statement('Save Task', {data}, issue);
  assert.deepEqual(write.parameters, {task: issue, embedding: [1, 0]});
  assert.match(write.statement, /MERGE \(t:Task/);
  const search = statement('Find Related Tasks', {data}, issue);
  assert.match(search.statement, /vector.queryNodes/);
  assert.match(search.statement, /other:Task/);
  assert.equal(search.parameters.number, 7);
  const context = new Function('$json', node('Prepare Memory Context').parameters.jsCode);
  assert.deepEqual(context({errors: [{}]}).json, {available: false, memory: []});
  const result = {columns: ['issue', 'files'], data: [{row: [8, ['a.js']]}]};
  assert.deepEqual(context({results: [result]}).json.memory, [{issue: 8, files: ['a.js']}]);
  let previous = 'Set Refining';
  for (const name of ['Embed Refinement', 'Find Related Tasks', 'Prepare Memory Context', 'Refine Task']) {
    assert.equal(refine.connections[previous].main[0][0].node, name);
    previous = name;
  }
  assert.match(node('Refine Task').parameters.text, /\$json.memory/);
});

test('local Neo4j round trip, ranking, shared files and retry history', {
  skip: !process.env.FACTORY_MEMORY_TEST_AUTH,
}, async () => {
  // Use only a disposable local database with the schema already installed.
  const endpoint = 'http://127.0.0.1:7474/db/factorymemorytest/tx/commit';
  async function query(...statements) {
    const response = await fetch(endpoint, {method: 'POST', headers: {
      Authorization: 'Basic ' + Buffer.from(process.env.FACTORY_MEMORY_TEST_AUTH).toString('base64'),
      'Content-Type': 'application/json',
    }, body: JSON.stringify({statements})});
    assert.equal(response.status, 200);
    const {results, errors} = await response.json();
    assert.deepEqual(errors, []);
    return results[0].data.map(item => item.row);
  }
  const base = -Date.now();
  const vector = index => ({data: [{embedding: Array.from({length: 1536}, (_, i) =>
    i === index ? 1 : i === 3 ? 0.1 : 0)}]});
  const save = (i, title, questions = [], rejections = []) =>
    statement('Save Task', vector(i), {number: base - i, title, body: title, questions, rejections});
  const path = 'test/' + base;
  const files = i => statement('Save File Relationships', {body: [{filename: path}]}, {number: base - i});
  try {
    await query(save(0, 'old', ['Why?'], ['Invalid']), save(1, 'files'), save(2, 'login'));
    await query(save(0, 'updated'), files(0), files(1), files(0));
    for (let i = 0; i < 3; i++) {
      const rows = await query(statement('Find Related Tasks', vector(i), {number: 1}));
      assert.equal(rows[0][0], base - i);
      if (!i) assert.deepEqual(rows[0].slice(1, 7), [
        'updated', 'updated', 'Done', ['Why?'], ['Invalid'], [{path, relatedIssues: [base - 1]}],
      ]);
    }
  } finally {
    await query({statement: 'MATCH (n) WHERE n.issueNumber IN $numbers OR (n:File AND n.path = $path) DETACH DELETE n',
      parameters: {numbers: [base, base - 1, base - 2], path}});
  }
});
