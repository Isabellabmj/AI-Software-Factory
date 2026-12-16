'use strict';

const assert = require('node:assert/strict');
const http = require('node:http');
const https = require('node:https');
const { once } = require('node:events');
const { test } = require('node:test');
const { createOpenAIRelay } = require('../docker/model-relay.cjs');

test('OpenAI relay pins HTTPS, credentials and model and isolates project data', async t => {
  assert.throws(() => createOpenAIRelay('', 'example'));
  assert.throws(() => createOpenAIRelay('invalid\nkey', 'example'));
  assert.throws(() => createOpenAIRelay('fixture', ''));
  const requests = [];
  const upstream = http.createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    requests.push({ headers: req.headers, path: req.url, body });
    if (req.method === 'GET') {
      res.writeHead(401, { 'x-secret': 'fixture' }).end('invalid key fixture');
    } else {
      res.writeHead(200, { 'content-type': 'text/event-stream' }).end('data: ok\n\n');
    }
  });
  const relay = createOpenAIRelay('fixture', 'example');
  for (const server of [upstream, relay]) {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => { server.close(); server.closeAllConnections(); });
  }
  t.mock.method(https, 'request', (options, callback) => {
    assert.equal(options.host, 'api.openai.com');
    assert.equal(options.port, 443);
    return http.request({ ...options, host: '127.0.0.1', port: upstream.address().port }, callback);
  });
  const base = 'http://127.0.0.1:' + relay.address().port;
  const post = data => fetch(base + '/v1/responses', {
    method: 'POST', headers: { authorization: 'caller', 'openai-project': 'caller' },
    body: JSON.stringify({ model: 'example', input: 'hello', ...data }),
  });
  for (const data of [
    { model: 'other' }, { previous_response_id: 'resp' }, { conversation: 'conv' },
    { prompt: { id: 'secret' } }, { tools: [{ type: 'web_search' }] },
    { input: [{ type: 'item_reference', id: 'item' }] },
    { input: [{ role: 'user', content: [{ type: 'input_image', image_url: 'https://example.invalid' }] }] },
    { input: [{ type: 'function_call_output', output: [{ type: 'input_file', file_id: 'file' }] }] },
  ]) assert.equal((await post(data)).status, 400);
  assert.equal(requests.length, 0);
  const input = [
    { role: 'user', content: [{ type: 'input_text', text: 'edit' }] },
    { type: 'function_call', id: 'fc_1', call_id: 'call_1', name: 'shell', arguments: '{}' },
    { type: 'function_call_output', call_id: 'call_1', output: 'ok' },
  ];
  const response = await post({ store: true, stream: true, input });
  assert.equal(await response.text(), 'data: ok\n\n');
  assert.equal(requests[0].path, '/v1/responses');
  assert.equal(JSON.parse(requests[0].body).store, false);
  delete input[1].id;
  assert.deepEqual(JSON.parse(requests[0].body).input, input);
  const error = await fetch(base + '/v1/models');
  assert.equal(error.status, 401);
  assert.equal(error.headers.get('x-secret'), null);
  assert.equal(await error.text(), '');
  for (const request of requests) {
    assert.equal(request.headers.authorization, 'Bearer fixture');
    assert.equal(request.headers['openai-project'], undefined);
  }
});
