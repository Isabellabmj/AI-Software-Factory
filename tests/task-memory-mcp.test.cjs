const test = require('node:test');
const assert = require('node:assert/strict');
const server = require('../workflows/task-memory-mcp-workflow.json');
const search = require('../workflows/search-past-tasks-workflow.json');
const [trigger, tool] = server.nodes;
const [start, embed, db, output] = search.nodes;
const evaluate = (node, input) => Function('$json', 'return (' + node.parameters.jsonBody.slice(3, -2) + ')')(input);
const format = Function('$json', output.parameters.jsCode);

test('Bearer-protected MCP exposes only the search workflow', () => {
  assert.equal(trigger.type, '@n8n/n8n-nodes-langchain.mcpTrigger');
  assert.equal(trigger.parameters.authentication, 'bearerAuth');
  assert.ok(trigger.credentials.httpBearerAuth.name);
  assert.deepEqual(Object.keys(server.connections), ['search_past_tasks']);
  assert.equal(server.connections[tool.name].ai_tool[0][0].node, trigger.name);
  assert.equal(tool.parameters.workflowId.value, search.id);
  assert.match(tool.parameters.workflowInputs.value.query, /\$fromAI\('query'/);
  assert.equal(start.parameters.workflowInputs.values[0].name, 'query');
  search.nodes.slice(1).forEach((node, i) =>
    assert.equal(search.connections[search.nodes[i].name].main[0][0].node, node.name));
});

test('query is bounded and only the vector enters the read-only search', () => {
  const request = evaluate(embed, {query: 'a'.repeat(9000)});
  assert.equal(request.input.length, 8000);
  assert.equal(request.model, 'text-embedding-3-small');
  const [query] = evaluate(db, {data: [{embedding: [1, 0]}]}).statements;
  assert.deepEqual(query.parameters, {embedding: [1, 0]});
  assert.match(query.statement, /task_embedding.*\$embedding/);
  assert.match(query.statement, /score >= 0.35/);
  assert.doesNotMatch(query.statement, /\b(CREATE|DELETE|SET|MERGE)\b/i);
  const task = {issueNumber: 12, title: 'Login', description: 'Reset',
    changedFiles: ['login.js'], relatedIssues: [5, 5], questions: ['Why?'],
    rejectionReasons: ['Missing tests'], similarityScore: 0.91};
  const columns = Object.keys(task);
  for (const key of columns) assert.ok(query.statement.includes(' AS ' + key));
  const result = format({results: [{columns, data: [{row: Object.values(task)}]}]});
  assert.deepEqual(result.json.tasks, [{...task, relatedIssues: [5]}]);
  assert.deepEqual(format({results: [{columns, data: []}]}).json, {tasks: []});
});

test('transaction and transport failures provide safe fallback guidance', () => {
  for (const node of [embed, db]) assert.equal(node.onError, 'continueRegularOutput');
  for (const response of [{errors: [{message: 'secret'}]}, {error: 'secret'}, {}]) {
    const {json} = format(response);
    assert.deepEqual(json.tasks, []);
    assert.match(json.error, /Continue without/);
    assert.doesNotMatch(json.error, /secret/);
  }
});
