const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { once } = require('node:events');
const { endpoint, createMemoryRelay } = require('../docker/memory-relay.cjs');

test('missing credentials or insecure endpoints disable memory', () => {
  for (const [url, token] of [["https://factory.example/mcp", ""], ["", "key"],
                           ["http://localhost/mcp", " "],
                           ["http://localhost.example/mcp", "key"],
                           ["http://127.0.0.2/mcp", "key"],
                           ["http://localhost@factory.example/mcp", "key"],
                           ["http://user@localhost/mcp", "key"],
                           ["http://localhost:99999/mcp", "key"],
                           ["http://localhost/mcp?token=x", "key"],
                           ["http://127.0.0.1/mcp#fragment", "key"],
                           ["ftp://localhost/mcp", "key"],
                           ["http://factory.example/mcp", "key"], ["https://user@host", "key"]]) {
    assert.equal(endpoint(url, token), null, url);
    assert.throws(() => createMemoryRelay(url, token));
  }
  for (const host of ['localhost', '127.0.0.1']) {
    const url = 'http://' + host + ':5678/mcp/task-memory';
    assert.equal(endpoint(url, 'fixture-secret').href, url);
  }
  const url = 'https://factory.example/mcp/task-memory';
  assert.equal(endpoint(url, 'fixture-secret').href, url);
});

test('only scoped MCP requests reach the fixed authenticated endpoint', async t => {
  async function listen(server) {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => server.close());
    return 'http://127.0.0.1:' + server.address().port;
  }
  const received = [];
  const target = await listen(http.createServer(async (req, res) => {
    let data = '';
    for await (const chunk of req) data += chunk;
    received.push([req.url, req.headers, JSON.parse(data)]);
    if (received.length === 2) return res.writeHead(302, {location: '/other'}).end('fixture-secret');
    if (received.length === 3) return res.writeHead(401).end('fixture-secret');
    res.writeHead(200, {'mcp-session-id': 'session', 'content-type': 'text/event-stream'});
    res.end('data: {}\n\n');
  }));
  const base = await listen(createMemoryRelay(target + '/task-memory', 'fixture-secret'));
  const call = {jsonrpc: '2.0', id: 1, method: 'tools/call',
    params: {name: 'search_past_tasks', arguments: {query: 'rounding'}}};
  const post = (body, path = '/mcp') => fetch(base + path, {method: 'POST',
    headers: {authorization: 'evil', 'x-host': 'evil', 'mcp-session-id': 'session'},
    body: JSON.stringify(body)});
  for (const bad of [[call], {...call, method: 'resources/read'},
    {...call, params: {...call.params, name: 'write'}},
    {...call, params: {...call.params, arguments: {query: 'x', url: 'evil'}}}]) {
    assert.equal((await post(bad)).status, 403);
  }
  assert.equal((await post(call, '/other')).status, 404);
  assert.equal(received.length, 0);
  const response = await post(call);
  assert.equal(await response.text(), 'data: {}\n\n');
  assert.equal(response.headers.get('mcp-session-id'), 'session');
  const [[path, headers, body]] = received;
  assert.equal(path, '/task-memory');
  assert.equal(headers.authorization, 'Bearer fixture-secret');
  assert.equal(headers['mcp-session-id'], 'session');
  assert.equal(headers['x-host'], undefined);
  assert.deepEqual(body, call);
  for (const method of ['initialize', 'tools/list']) {
    const error = await post({jsonrpc: '2.0', method, id: 2});
    assert.equal(error.status, 502);
    assert.equal(await error.text(), '');
  }
  assert.equal(received.length, 3);
});
