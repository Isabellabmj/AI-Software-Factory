'use strict';

const http = require('node:http');
const { pipeline } = require('node:stream');

const MAX_BODY_BYTES = 16 * 1024 * 1024;
const MODEL_TIMEOUT_MS = 5 * 60 * 1000;

function createRelay(host, port) {
  const server = http.createServer((request, response) => {
    const models = request.method === 'GET' && request.url === '/v1/models';
    const inference = request.method === 'POST' && request.url === '/v1/responses';
    if (!models && !inference) {
      response.writeHead(404, { connection: 'close' }).end();
      return;
    }

    const length = request.headers['content-length'];
    const headers = { accept: 'application/json, text/event-stream' };
    if (inference) {
      if (!length || !/^[1-9]\d*$/.test(length) || Number(length) > MAX_BODY_BYTES) {
        response.writeHead(400, { connection: 'close' }).end();
        return;
      }
      headers['content-type'] = 'application/json';
      headers['content-length'] = length;
    }

    const upstream = http.request({
      host, port, path: request.url, method: request.method, headers, agent: false,
    }, result => {
      if (result.statusCode >= 300 && result.statusCode < 400) {
        result.destroy();
        response.writeHead(502).end();
        return;
      }
      response.writeHead(result.statusCode, {
        'content-type': result.headers['content-type'] || 'application/octet-stream',
      });
      pipeline(result, response, () => {});
    });
    upstream.setTimeout(MODEL_TIMEOUT_MS, () => upstream.destroy());
    upstream.on('error', () => {
      if (response.headersSent) response.destroy();
      else response.writeHead(502, { connection: 'close' }).end();
    });
    request.on('error', () => upstream.destroy());
    response.on('close', () => upstream.destroy());
    if (inference) request.pipe(upstream);
    else upstream.end();
  });
  server.maxConnections = 32;
  return server;
}

if (require.main === module) {
  const [socket, host, port] = process.argv.slice(2);
  if (!socket || !host || !Number(port)) {
    throw new Error('Usage: model-relay.cjs SOCKET MODEL_HOST MODEL_PORT');
  }
  // Only the relay creates files on the dedicated socket volume.
  process.umask(0o111);
  const server = createRelay(host, Number(port)).listen(socket);
  process.once('SIGTERM', () => server.close());
}

module.exports = { createRelay };
