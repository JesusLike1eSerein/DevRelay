import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { generateKeyPairSync, sign } from 'node:crypto';
import { Devices, deviceIdentity, deviceProof } from '../src/devices.mjs';
const keypair = () => generateKeyPairSync('ed25519', { privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
async function fixture(t) {
  const base = await fs.realpath(os.tmpdir()), directory = await fs.mkdtemp(path.join(base, 'devrelay-devices-'));
  t.after(async () => { if (path.dirname(await fs.realpath(directory)) !== base) throw Error('Unsafe cleanup'); await fs.rm(directory, { recursive: true, force: true }); });
  let now = Date.now();
  const devices = new Devices({ directory, now: () => now });
  const pair = keypair();
  const request = (keys = pair, target = '/device/request', body = { publicKey: keys.publicKey, name: 'workstation', platform: 'win32 / x64' }) => {
    const challenge = devices.challenge(keys.publicKey, 'test');
    const headers = { 'x-devrelay-device-id': challenge.deviceId, 'x-devrelay-device-nonce': challenge.nonce };
    headers['x-devrelay-device-signature'] = sign(null, Buffer.from(deviceProof({ method: 'POST', target, nonce: challenge.nonce, body })), keys.privateKey).toString('base64url');
    return { method: 'POST', originalUrl: target, body, get: name => headers[name], headers };
  };
  return { devices, directory, pair, request, advance: ms => { now += ms; } };
}
test('first signed request becomes pending, survives restart, and does not grant MCP access', async t => {
  const f = await fixture(t);
  const first = await f.devices.request(f.request());
  assert.equal(first.status, 'pending');
  assert.equal(first.publicKey, undefined);
  assert.equal((await f.devices.request(f.request())).id, first.id);
  assert.equal((await f.devices.list()).length, 1);
  await assert.rejects(f.devices.authenticate(f.request(f.pair, '/mcp', {})), { status: 403 });
  const restarted = new Devices({ directory: f.directory });
  assert.equal((await restarted.list())[0].id, first.id);
});
test('approval, expiry, renewal, disabling and explicit reapproval apply to the exact device', async t => {
  const f = await fixture(t), secondKeys = keypair();
  const first = await f.devices.request(f.request()), second = await f.devices.request(f.request(secondKeys));
  const expiresAt = new Date(Date.now() + 3600000).toISOString();
  await f.devices.update(first.id, { action: 'approve', expiresAt, owner: 'Alice' });
  assert.equal(await f.devices.authenticate(f.request(f.pair, '/mcp', {})), true);
  await assert.rejects(f.devices.authenticate(f.request(secondKeys, '/mcp', {})), { status: 403 });
  f.advance(7200000);
  await assert.rejects(f.devices.authenticate(f.request(f.pair, '/mcp', {})), { status: 403 });
  await f.devices.update(first.id, { action: 'expiry', expiresAt: new Date(Date.now() + 86400000).toISOString() });
  assert.equal(await f.devices.authenticate(f.request(f.pair, '/mcp', {})), true);
  await f.devices.update(first.id, { action: 'disable' });
  await assert.rejects(f.devices.authenticate(f.request(f.pair, '/mcp', {})), { status: 403 });
  assert.equal((await f.devices.request(f.request())).status, 'disabled');
  await f.devices.update(second.id, { action: 'reject' });
  assert.equal((await f.devices.request(f.request(secondKeys))).status, 'rejected');
  assert.throws(() => f.devices.update(second.id, { action: 'expiry', expiresAt }), { status: 400 });
  await assert.rejects(f.devices.update(second.id, { action: 'expiry', expiresAt: new Date(Date.now() + 86400000).toISOString() }), { status: 409 });
  await f.devices.update(first.id, { action: 'approve', expiresAt: new Date(Date.now() + 86400000).toISOString() });
  assert.equal(await f.devices.authenticate(f.request(f.pair, '/mcp', {})), true);
});
test('copied machine codes, replayed proofs, expired challenges and modified bodies fail authentication', async t => {
  const f = await fixture(t);
  const first = await f.devices.request(f.request());
  await f.devices.update(first.id, { action: 'approve', expiresAt: new Date(Date.now() + 3600000).toISOString() });
  const replay = f.request(f.pair, '/mcp', { id: 1 });
  assert.equal(await f.devices.authenticate(replay), true);
  await assert.rejects(f.devices.authenticate(replay), { status: 401 });
  const tampered = f.request(f.pair, '/mcp', { id: 1 }); tampered.body.id = 2;
  await assert.rejects(f.devices.authenticate(tampered), { status: 401 });
  const other = f.request(keypair(), '/mcp', {}); other.headers['x-devrelay-device-id'] = first.id;
  await assert.rejects(f.devices.authenticate(other), { status: 401 });
  const stale = f.request(f.pair, '/mcp', {}); f.advance(60001);
  await assert.rejects(f.devices.authenticate(stale), { status: 401 });
});
test('challenge signatures bind the project and personal GitLab identity and cannot cross endpoints', async t => {
  const f = await fixture(t), first = await f.devices.request(f.request());
  await f.devices.update(first.id, { action: 'approve', expiresAt: new Date(Date.now() + 3600000).toISOString() });
  const changedHeader = f.request(f.pair, '/mcp', {}); changedHeader.headers['x-devrelay-gitlab-token'] = 'different-person';
  await assert.rejects(f.devices.authenticate(changedHeader), { status: 401 });
  const changedRoute = f.request(f.pair, '/device/request', {}); changedRoute.originalUrl = '/mcp';
  await assert.rejects(f.devices.authenticate(changedRoute), { status: 401 });
});
test('invalid keys, enrollment floods and corrupt stores fail closed', async t => {
  const f = await fixture(t);
  assert.throws(() => deviceIdentity('not a key'), { status: 400 });
  const rsa = generateKeyPairSync('ec', { namedCurve: 'prime256v1', publicKeyEncoding: { type: 'spki', format: 'pem' } });
  assert.throws(() => deviceIdentity(rsa.publicKey), { status: 400 });
  for (let i = 0; i < 240; i++) f.devices.challenge(f.pair.publicKey, 'flood');
  assert.throws(() => f.devices.challenge(f.pair.publicKey, 'flood'), { status: 429 });
  await fs.writeFile(path.join(f.directory, 'devices.json'), '{}');
  await assert.rejects(f.devices.list(), /Invalid device store/);
});
