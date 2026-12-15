'use strict';

const http = require('node:http');
const https = require('node:https');
const { pipeline } = require('node:stream');

function endpoint(url, token) {
  if (!token || !/^[!-~]+$/.test(token) || !url || /[\s\\?#@]/.test(url)) return null;
  const target = URL.parse(url);
  if (!target || target.port === '0') return null;
  if (target.protocol === 'https:' ||
      /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/i.test(url)) return target;
  return null;
}

function allowed(message) {
  if (message?.jsonrpc !== '2.0' || Array.isArray(message)) return false;
  switch (message.method) {
    case 'initialize':
    case 'notifications/initialized':
    case 'ping':
    case 'tools/list':
      return true;
    case 'tools/call': {
      const args = message.params?.arguments;
      return message.params?.name === 'search_past_tasks' &&
        typeof args?.query === 'string' && args.query.trim().length > 0 &&
        args.query.length <= 8000 && Object.keys(args).length === 1;
    }
    default:
      return false;
  }
}

function createMemoryRelay(url, token) {
  const target = endpoint(url, token);
  if (!target) throw new Error('Invalid memory relay configuration');
  const transport = target.protocol === 'https:' ? https : http;
  const server = http.createServer(async (req, res) => {
    const reject = code => res.writeHead(code, { connection: 'close' }).end();
    if (req.method !== 'POST' || req.url !== '/mcp') return reject(404);
    let body;
    try {
      const chunks = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > 65536) return reject(413);
        chunks.push(chunk);
      }
      const message = JSON.parse(Buffer.concat(chunks));
      if (!allowed(message)) return reject(403);
      body = Buffer.from(JSON.stringify(message));
    } catch {
      return reject(400);
    }
    const headers = {
      authorization: 'Bearer ' + token, accept: 'application/json, text/event-stream',
      'content-type': 'application/json', 'content-length': body.length,
    };
    for (const name of ['mcp-session-id', 'mcp-protocol-version']) {
      if (req.headers[name]) headers[name] = req.headers[name];
    }
    const upstream = transport.request(target, { method: 'POST', headers, agent: false }, result => {
      if (result.statusCode >= 300) {
        result.destroy();
        return reject(502);
      }
      const reply = { 'content-type': result.headers['content-type'] || 'application/json' };
      if (result.headers['mcp-session-id']) reply['mcp-session-id'] = result.headers['mcp-session-id'];
      res.writeHead(result.statusCode, reply);
      pipeline(result, res, () => {});
    });
    upstream.setTimeout(45000, () => upstream.destroy());
    upstream.on('error', () => res.headersSent ? res.destroy() : reject(502));
    res.on('close', () => upstream.destroy());
    upstream.end(body);
  });
  server.maxConnections = 16;
  return server;
}

if (require.main === module) {
  process.umask(0o111);
  const server = createMemoryRelay(process.env.RUNNER_MEMORY_MCP_URL, process.env.RUNNER_MEMORY_MCP_TOKEN)
    .listen('/model/memory.sock');
  process.once('SIGTERM', () => server.close());
}

module.exports = { endpoint, createMemoryRelay };
