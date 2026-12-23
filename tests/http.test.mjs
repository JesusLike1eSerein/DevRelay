import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { getDefaultEnvironment } from '@modelcontextprotocol/client/stdio';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs/promises';

const serviceRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('HTTP service supports health, authentication and a real MCP initialize exchange', { timeout: 12_000 }, async () => {
  const child = spawn(process.execPath, ['src/server.mjs', '--http'], {
    cwd: serviceRoot,
    env: {
      ...getDefaultEnvironment(),
      DEVRELAY_CONFIG: path.join(serviceRoot, 'examples/demo-app.project.json'),
      DEVRELAY_SECRETS_FILE: path.join(serviceRoot, 'tests/no-secrets.env'),
      DEVRELAY_MCP_PORT: '0',
      DEVRELAY_MCP_HTTP_TOKEN: 'http-test-token',
      DEVRELAY_TOKEN_AUTH_ENABLED: 'true',
      DEVRELAY_GITLAB_ALLOWED_ORIGINS: 'https://gitlab.example.com'
    },
    windowsHide: true,
    stdio: ['ignore', 'ignore', 'pipe']
  });
  try {
    const baseUrl = await new Promise((resolve, reject) => {
      let log = '';
      const timer = setTimeout(() => reject(new Error(`HTTP server did not start: ${log}`)), 6_000);
      child.stderr.on('data', bytes => {
        log += bytes.toString();
        const match = log.match(/http:\/\/127\.0\.0\.1:(\d+)\/mcp/);
        if (match) { clearTimeout(timer); resolve(`http://127.0.0.1:${match[1]}`); }
      });
      child.once('error', error => { clearTimeout(timer); reject(error); });
    });
    assert.equal((await fetch(`${baseUrl}/health`)).status, 200);
    assert.equal((await fetch(`${baseUrl}/mcp`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status, 401);
    const initialized = await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: 'Bearer http-test-token',
        'x-devrelay-project': Buffer.from(await fs.readFile(path.join(serviceRoot, 'examples/demo-app.project.json'), 'utf8')).toString('base64url'),
        'x-devrelay-gitlab-token': 'caller-test-token' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'http-test', version: '1.0.0' } } })
    });
    assert.equal(initialized.status, 200);
    assert.match(await initialized.text(), /devrelay/);
    assert.equal((await fetch(`${baseUrl}/gitlab/webhook`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status, 410);
  } finally {
    child.kill();
  }
});
