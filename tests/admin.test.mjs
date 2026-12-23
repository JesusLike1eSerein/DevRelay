import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createHttpApp } from '../src/http.mjs';
import { AccessTokens } from '../src/access-tokens.mjs';
import { makeServer } from '../src/server.mjs';
import { serviceBuildInfo } from '../src/version.mjs';

const administrator = 'test-admin-only-' + 'a'.repeat(32);
async function setup(t, options = {}) {
  const base = await fs.realpath(os.tmpdir());
  const directory = await fs.mkdtemp(path.join(base, 'devrelay-admin-'));
  let now = Date.now();
  const accessTokens = new AccessTokens({ directory, now: () => now });
  const app = createHttpApp({ host: '127.0.0.1', bearerToken: 'legacy-test-token', accessTokens, adminToken: administrator, allowedOrigins: ['https://gitlab.example.com'], makeServer, serviceInfo: { version: '0.6.0-rc.6', buildId: 'build-test', sourceCommit: 'a'.repeat(40), deployedAt: '2026-12-07T00:00:00Z' }, ...options });
  const listener = app.listen(0, '127.0.0.1');
  await new Promise(resolve => listener.once('listening', resolve));
  t.after(async () => {
    listener.closeAllConnections();
    await new Promise((resolve, reject) => listener.close(error => error ? reject(error) : resolve()));
    if (path.dirname(await fs.realpath(directory)) !== base) throw Error('Unsafe admin-test cleanup');
    await fs.rm(directory, { recursive: true, force: true });
  });
  return { url: 'http://127.0.0.1:' + listener.address().port, accessTokens, advance: ms => { now += ms; } };
}

test('console has isolated admin login, CSRF protection, one-time token issuance and exact build metadata', async t => {
  const { url, accessTokens, advance } = await setup(t);
  const page = await fetch(url + '/admin');
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-security-policy'), /frame-ancestors 'none'/);
  assert.match(await page.text(), /个人接入 Token/);
  assert.equal((await fetch(url + '/admin/api/overview')).status, 401);
  const post = (route, body, cookie, origin = url, method = 'POST') => fetch(url + '/admin/api/' + route, { method, headers: { 'Content-Type': 'application/json', 'x-devrelay-console': '1', Origin: origin, ...(cookie ? { Cookie: cookie } : {}) }, body: JSON.stringify(body) });
  assert.equal((await post('login', { token: administrator }, null, 'https://evil.example')).status, 403);
  assert.equal((await post('login', { token: 'legacy-test-token' })).status, 401);
  const login = await post('login', { token: administrator });
  assert.equal(login.status, 200);
  assert.match(login.headers.get('set-cookie'), /HttpOnly; SameSite=Strict/);
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const overview = await (await fetch(url + '/admin/api/overview', { headers: { Cookie: cookie } })).json();
  assert.equal(overview.service.buildId, 'build-test');
  assert.equal(overview.service.sourceCommit, 'a'.repeat(40));
  assert.equal(overview.legacyTokenEnabled, true);
  const issuedResponse = await post('tokens', { owner: 'Tester', expiresAt: new Date(Date.now() + 3600000).toISOString() }, cookie);
  assert.equal(issuedResponse.status, 201);
  const issued = await issuedResponse.json();
  assert.ok(issued.secret);
  assert.equal(await accessTokens.authenticate(issued.secret), true);
  const listed = await (await fetch(url + '/admin/api/overview', { headers: { Cookie: cookie } })).text();
  assert.equal(listed.includes(issued.secret), false);
  assert.equal(listed.includes('"digest"'), false);
  const config = await fs.readFile(new URL('../examples/demo-app.project.json', import.meta.url), 'utf8');
  const initialize = token => fetch(url + '/mcp', { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: 'Bearer ' + token, 'x-devrelay-project': Buffer.from(config).toString('base64url'), 'x-devrelay-gitlab-token': 'caller-token' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'personal-access-test', version: '1.0.0' } } }) });
  assert.equal((await initialize(issued.secret)).status, 200);
  assert.equal((await initialize(administrator)).status, 401);
  assert.equal((await initialize('legacy-test-token')).status, 200);
  advance(7200000);
  assert.equal((await initialize(issued.secret)).status, 401);
  const renew = await post('tokens/' + issued.token.id, { expiresAt: new Date(Date.now() + 86400000).toISOString() }, cookie, url, 'PATCH');
  assert.equal(renew.status, 200);
  assert.equal((await initialize(issued.secret)).status, 200);
  assert.equal((await post('tokens/' + issued.token.id, {}, cookie, url, 'DELETE')).status, 200);
  assert.equal((await initialize(issued.secret)).status, 401);
  assert.equal((await post('logout', {}, cookie)).status, 200);
  assert.equal((await fetch(url + '/admin/api/overview', { headers: { Cookie: cookie } })).status, 401);
});

test('admin is disabled without an independent key and legacy MCP access can be disabled separately', async t => {
  const { url } = await setup(t, { adminToken: undefined, bearerToken: undefined });
  assert.equal((await (await fetch(url + '/admin/api/session')).json()).configured, false);
  assert.equal((await fetch(url + '/admin/api/overview')).status, 503);
  assert.equal((await fetch(url + '/mcp', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer legacy-test-token' }, body: '{}' })).status, 401);
  assert.throws(() => createHttpApp({ bearerToken: administrator, adminToken: administrator, allowedOrigins: ['http://example.com'] }), /independent/);
});

test('admin login attempts are limited without granting an ordinary MCP token admin rights', async t => {
  const { url } = await setup(t);
  for (let i = 0; i < 5; i++) assert.equal((await fetch(url + '/admin/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-devrelay-console': '1', Origin: url }, body: JSON.stringify({ token: 'wrong' }) })).status, 401);
  assert.equal((await fetch(url + '/admin/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-devrelay-console': '1', Origin: url }, body: JSON.stringify({ token: administrator }) })).status, 429);
});

test('build metadata distinguishes candidates with the same package version without inventing missing fields', () => {
  const info = serviceBuildInfo({ DEVRELAY_BUILD_ID: 'image-admin-123', DEVRELAY_BUILD_COMMIT: 'b'.repeat(40), DEVRELAY_BUILD_DIRTY: 'false', DEVRELAY_BUILD_DIGEST: 'c'.repeat(64), DEVRELAY_DEPLOYED_AT: '2026-12-07T01:00:00Z' });
  assert.equal(info.buildId, 'image-admin-123');
  assert.equal(info.sourceDirty, false);
  assert.equal(info.deployedAt, '2026-12-07T01:00:00Z');
  assert.equal(serviceBuildInfo({}).buildId, null);
});


test('service environment loads console settings without importing a global GitLab identity', async t => {
  const base = await fs.realpath(os.tmpdir());
  const directory = await fs.mkdtemp(path.join(base, 'devrelay-console-env-'));
  t.after(async () => {
    if (path.dirname(await fs.realpath(directory)) !== base) throw Error('Unsafe environment-test cleanup');
    await fs.rm(directory, { recursive: true, force: true });
  });
  const file = path.join(directory, 'service.env');
  await fs.writeFile(file, 'DEVRELAY_ADMIN_TOKEN=test-console-credential-only\nDEVRELAY_LEGACY_TOKEN_ENABLED=false\nDEVRELAY_BUILD_ID=fixture-build\nGITLAB_TOKEN=must-not-load\n');
  const code = 'const {loadServiceEnvironment}=await import('+JSON.stringify(new URL('../src/config.mjs', import.meta.url).href)+');await loadServiceEnvironment();console.log(JSON.stringify({admin:process.env.DEVRELAY_ADMIN_TOKEN,legacy:process.env.DEVRELAY_LEGACY_TOKEN_ENABLED,build:process.env.DEVRELAY_BUILD_ID,globalIdentity:!!process.env.GITLAB_TOKEN}));';
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', code], { env: { ...process.env, DEVRELAY_SECRETS_FILE: file, DEVRELAY_ADMIN_TOKEN: '', DEVRELAY_LEGACY_TOKEN_ENABLED: '', DEVRELAY_BUILD_ID: '', GITLAB_TOKEN: '' }, encoding: 'utf8', windowsHide: true });
  assert.equal(result.status, 0);
  assert.deepEqual(JSON.parse(result.stdout), { admin: 'test-console-credential-only', legacy: 'false', build: 'fixture-build', globalIdentity: false });
});
