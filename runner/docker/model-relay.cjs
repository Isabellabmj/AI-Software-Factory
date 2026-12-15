'use strict';

const http = require('node:http');
const https = require('node:https');
const { pipeline } = require('node:stream');

const MAX_BODY_BYTES = 16 * 1024 * 1024;
const MODEL_TIMEOUT_MS = 5 * 60 * 1000;

// Codex sends messages, local tool calls/results and encrypted reasoning.
// Reject hosted resources even when nested in a tool result.
function localInput(value) {
  if (!value || typeof value !== 'object') return true;
  if (Array.isArray(value)) return value.every(localInput);
  if (value.type !== undefined && ![
    'message', 'input_text', 'output_text', 'reasoning', 'summary_text', 'reasoning_text',
    'function_call', 'function_call_output', 'custom_tool_call', 'custom_tool_call_output',
  ].includes(value.type)) return false;
  // Replay self-contained output items without their server-side identifiers.
  delete value.id;
  return Object.entries(value).every(([key, child]) =>
    !['file_id', 'file_url', 'image_url'].includes(key) && localInput(child));
}

function inferenceBody(body, model) {
  try {
    const request = JSON.parse(body);
    const valid = request && typeof request === 'object' && !Array.isArray(request)
      && (request.tools === undefined || (Array.isArray(request.tools)
        && request.tools.every(tool => tool && ['function', 'custom'].includes(tool.type))));
    if (valid && model) {
      if (request.model !== model || !localInput(request.input)
          || request.background || request.conversation != null
          || request.previous_response_id != null || request.prompt != null) return null;
      request.store = false;
    }
    // Send the parsed representation so duplicate keys cannot be interpreted
    // differently by the model server.
    return valid ? Buffer.from(JSON.stringify(request)) : null;
  } catch {
    return null;
  }
}

function createRelay(host, port) {
  if (host !== '127.0.0.1') throw new Error('HTTP fixtures must use loopback');
  return relay(http, host, port);
}

function createOpenAIRelay(key, model) {
  if (!key || !/^[!-~]+$/.test(key) || !model || !/^[a-zA-Z0-9][a-zA-Z0-9_./:-]*$/.test(model)) {
    throw new Error('Set OPENAI_API_KEY and RUNNER_MODEL_NAME for the relay');
  }
  return relay(https, 'api.openai.com', 443, key, model);
}

function relay(transport, host, port, key, model) {
  const server = http.createServer(async (request, response) => {
    const models = request.method === 'GET' && request.url === '/v1/models';
    const inference = request.method === 'POST' && request.url === '/v1/responses';
    if (!models && !inference) {
      response.writeHead(404, { connection: 'close' }).end();
      return;
    }

    const length = request.headers['content-length'];
    const headers = { accept: 'application/json, text/event-stream' };
    let body;
    if (inference) {
      if (!length || !/^[1-9]\d*$/.test(length) || Number(length) > MAX_BODY_BYTES) {
        response.writeHead(400, { connection: 'close' }).end();
        return;
      }
      const chunks = [];
      try {
        for await (const chunk of request) chunks.push(chunk);
      } catch {
        response.destroy();
        return;
      }
      const received = Buffer.concat(chunks);
      body = received.length === Number(length) ? inferenceBody(received, model) : null;
      if (!body || body.length > MAX_BODY_BYTES) {
        response.writeHead(400, { connection: 'close' }).end();
        return;
      }
      headers['content-type'] = 'application/json';
      headers['content-length'] = body.length;
    }

    if (key) headers.authorization = `Bearer ${key}`;
    const upstream = transport.request({
      host, port, path: request.url, method: request.method, headers, agent: false,
    }, result => {
      // Authentication errors can include fragments of the supplied API key.
      if (result.statusCode >= 300) {
        result.destroy();
        response.writeHead(result.statusCode < 400 ? 502 : result.statusCode).end();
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
    upstream.end(body);
  });
  server.maxConnections = 32;
  return server;
}

if (require.main === module) {
  const [socket] = process.argv.slice(2);
  if (!socket || process.argv.length !== 3) {
    throw new Error('Usage: model-relay.cjs SOCKET');
  }
  // Only the relay creates files on the dedicated socket volume.
  process.umask(0o111);
  const server = createOpenAIRelay(process.env.OPENAI_API_KEY, process.env.RUNNER_MODEL_NAME)
    .listen(socket);
  process.once('SIGTERM', () => server.close());
}

module.exports = { createRelay, createOpenAIRelay };
