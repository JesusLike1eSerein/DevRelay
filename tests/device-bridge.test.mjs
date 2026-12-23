import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { getDefaultEnvironment } from '@modelcontextprotocol/client/stdio';
import { createHttpApp } from '../src/http.mjs';
import { makeServer } from '../src/server.mjs';
import { Devices } from '../src/devices.mjs';
import { AccessTokens } from '../src/access-tokens.mjs';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const admin = 'device-test-administrator-' + 'x'.repeat(32);
const initialize = { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'device-bridge-test', version: '1.0.0' } } };
async function setup(t) {
  const base = await fs.realpath(os.tmpdir()), directory = await fs.mkdtemp(path.join(base, 'devrelay-device-bridge-'));
  let now = Date.now();
  const devices = new Devices({ directory, now: () => now }), accessTokens = new AccessTokens({ directory });
  const app = createHttpApp({ host: '127.0.0.1', devices, accessTokens, adminToken: admin, bearerToken: 'old-shared', tokenAuthEnabled: false, allowedOrigins: ['https://gitlab.example.com'], makeServer });
  const listener = app.listen(0, '127.0.0.1'); await new Promise(resolve => listener.once('listening', resolve));
  t.after(async () => { listener.closeAllConnections(); await new Promise(resolve => listener.close(resolve)); if (path.dirname(await fs.realpath(directory)) !== base) throw Error('Unsafe cleanup'); await fs.rm(directory, { recursive: true, force: true }); });
  const url = 'http://127.0.0.1:' + listener.address().port;
  const config = await fs.readFile(new URL('../examples/demo-app.project.json', import.meta.url));
  for (const project of ['first', 'second']) { await fs.mkdir(path.join(directory, project)); await fs.writeFile(path.join(directory, project, 'flow.json'), config); await fs.writeFile(path.join(directory, project, '.env'), 'GITLAB_TOKEN=caller-only\n'); }
  const exchange = (project = 'first') => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(root, 'scripts/remote-client.mjs'), '--config', path.join(directory, project, 'flow.json'), '--url', url + '/mcp'], { env: { ...getDefaultEnvironment(), DEVRELAY_DEVICE_FILE: path.join(directory, 'local-device.json') }, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    let output = '', errors = ''; const timer = setTimeout(() => { child.kill(); reject(Error('Bridge timeout')); }, 10000);
    child.stdout.on('data', b => output += b); child.stderr.on('data', b => errors += b);
    child.once('error', e => { clearTimeout(timer); reject(e); });
    child.once('exit', () => { clearTimeout(timer); try { resolve({ messages: output.trim().split('\n').filter(Boolean).map(line => JSON.parse(line)), errors }); } catch (error) { reject(error); } });
    child.stdin.end(JSON.stringify(initialize) + '\n');
  });
  const login = await fetch(url + '/admin/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: url, 'x-devrelay-console': '1' }, body: JSON.stringify({ token: admin }) });
  assert.equal(login.status, 200);
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const update = (id, body, useCookie = true) => fetch(url + '/admin/api/devices/' + id, { method: 'PATCH', headers: { 'Content-Type': 'application/json', Origin: url, 'x-devrelay-console': '1', ...(useCookie ? { Cookie: cookie } : {}) }, body: JSON.stringify(body) });
  return { directory, url, devices, exchange, update, cookie, advance: ms => { now += ms; } };
}
test('the standalone bridge automatically enrolls, reconnects after approval, shares identity across projects and respects disabling', async t => {
  const f = await setup(t);
  const pending = await f.exchange();
  assert.match(pending.messages[0].error.message, /待审批/);
  assert.match(pending.messages[0].error.message, /DR-[a-f0-9]{64}/);
  assert.equal(pending.errors.includes('caller-only'), false);
  const records = await f.devices.list(); assert.equal(records.length, 1);
  assert.equal((await f.update(records[0].id, { action: 'approve', expiresAt: new Date(Date.now() + 3600000).toISOString() }, false)).status, 401);
  assert.equal((await f.update(records[0].id, { action: 'approve', owner: 'Alice', expiresAt: new Date(Date.now() + 3600000).toISOString() })).status, 200);
  const approved = await f.exchange(); assert.equal(approved.messages[0].result.serverInfo.name, 'devrelay');
  const second = await f.exchange('second'); assert.ok(second.messages[0].result);
  assert.equal((await f.devices.list()).length, 1);
  const key = JSON.parse(await fs.readFile(path.join(f.directory, 'local-device.json'), 'utf8'));
  const store = await fs.readFile(path.join(f.directory, 'devices.json'), 'utf8'); assert.equal(store.includes(key.privateKey), false);
  const overview = await (await fetch(f.url + '/admin/api/overview', { headers: { Cookie: f.cookie } })).json();
  assert.equal(overview.devices[0].status, 'approved'); assert.equal(overview.tokenAuthEnabled, false);
  assert.equal((await f.update(records[0].id, { action: 'disable' })).status, 200);
  assert.match((await f.exchange()).messages[0].error.message, /已禁用/);
  assert.equal((await fetch(f.url + '/mcp', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer old-shared' }, body: '{}' })).status, 401);
});
test('expired and rejected devices remain visible without silently reenrolling or granting access', async t => {
  const f = await setup(t); await f.exchange(); const id = (await f.devices.list())[0].id;
  assert.equal((await f.update(id, { action: 'reject' })).status, 200);
  assert.match((await f.exchange()).messages[0].error.message, /已拒绝/);
  assert.equal((await f.devices.list()).length, 1);
  await f.update(id, { action: 'approve', expiresAt: new Date(Date.now() + 3600000).toISOString() });
  f.advance(7200000);
  assert.match((await f.exchange()).messages[0].error.message, /已到期/);
});
