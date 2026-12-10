'use strict';

const assert = require('node:assert/strict');
const http = require('node:http');
const { once } = require('node:events');
const { test } = require('node:test');
const { createRelay } = require('../docker/model-relay.cjs');

async function listen(t, server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  return server.address().port;
}

test('model relay streams inference and restricts upstream requests to fixed model routes', async t => {
  const requests = [];
  const modelPort = await listen(t, http.createServer(async (req, res) => {
    const body = [];
    for await (const chunk of req) body.push(chunk);
    requests.push({ path: req.url, headers: req.headers, body: Buffer.concat(body).toString() });
    if (req.url === '/v1/models') {
      res.writeHead(302, { location: '/admin' }).end();
    } else {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write('data: first\n\n');
      setImmediate(() => res.end('data: last\n\n'));
    }
  }));
  const relayPort = await listen(t, createRelay('127.0.0.1', modelPort));
  const url = `http://127.0.0.1:${relayPort}`;
  for (const [path, method] of [
    ['/admin', 'GET'], ['/v1/responses?debug=1', 'POST'], ['/v1/models', 'POST'],
    ['/v1/responses', 'GET'], ['/v1/%72esponses', 'POST'],
  ]) {
    assert.equal((await fetch(url + path, { method })).status, 404);
  }
  assert.equal((await fetch(url + '/v1/responses', { method: 'POST',
    body: new ReadableStream({ start(controller) { controller.close(); } }), duplex: 'half',
  })).status, 400);
  for (const body of ['{', '[]', '{"tools":[{"type":"web_search"}]}',
    '{"tools":[{"type":"mcp","server_url":"https://example.invalid"}]}']) {
    assert.equal((await fetch(url + '/v1/responses', { method: 'POST', body })).status, 400);
  }
  assert.deepEqual(requests, []);

  const body = '{"stream":true,"tools":[{"type":"function","name":"shell"},{"type":"custom","name":"apply_patch"}]}';
  const response = await fetch(url + '/v1/responses', {
    method: 'POST', headers: { authorization: 'local-only', 'x-forwarded-host': 'invalid' }, body,
  });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'text/event-stream');
  assert.equal(await response.text(), 'data: first\n\ndata: last\n\n');
  assert.equal(requests[0].body, body);
  assert.equal(requests[0].headers.authorization, undefined);
  assert.equal(requests[0].headers['x-forwarded-host'], undefined);

  const redirected = await fetch(url + '/v1/models');
  assert.equal(redirected.status, 502);
  assert.equal(redirected.headers.get('location'), null);
  assert.deepEqual(requests.map(request => request.path), ['/v1/responses', '/v1/models']);
});
