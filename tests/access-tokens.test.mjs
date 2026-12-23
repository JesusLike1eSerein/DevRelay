import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { AccessTokens } from '../src/access-tokens.mjs';

async function store(t) {
  const base = await fs.realpath(os.tmpdir());
  const directory = await fs.mkdtemp(path.join(base, 'devrelay-access-'));
  t.after(async () => {
    if (path.dirname(await fs.realpath(directory)) !== base) throw Error('Unsafe token-test cleanup');
    await fs.rm(directory, { recursive: true, force: true });
  });
  let now = Date.parse('2026-12-07T00:00:00Z');
  return { directory, tokens: new AccessTokens({ directory, now: () => now }), advance: ms => { now += ms; } };
}
const expiresAt = '2027-01-01T00:00:00Z';

test('personal tokens survive restart without storing or listing plaintext secrets', async t => {
  const { directory, tokens } = await store(t);
  const issued = await tokens.create({ owner: 'Alice', note: '<script>example</script>', expiresAt });
  assert.match(issued.secret, /^dfm_[A-Za-z0-9_-]{43}$/);
  assert.equal(await tokens.authenticate(issued.secret), true);
  assert.equal(await tokens.authenticate('dfm_wrong'), false);
  const persisted = await fs.readFile(path.join(directory, 'access-tokens.json'), 'utf8');
  assert.equal(persisted.includes(issued.secret), false);
  assert.equal((await tokens.list())[0].digest, undefined);
  const restarted = new AccessTokens({ directory, now: () => Date.parse('2026-12-08T00:00:00Z') });
  assert.equal(await restarted.authenticate(issued.secret), true);
  assert.ok((await restarted.list())[0].lastUsedAt);
});

test('expiry, renewal and irreversible revocation control access independently for each person', async t => {
  const { tokens, advance } = await store(t);
  const alice = await tokens.create({ owner: 'Alice', expiresAt: '2026-12-07T01:00:00Z' });
  const bob = await tokens.create({ owner: 'Bob', expiresAt });
  await assert.rejects(tokens.create({ owner: 'alice', expiresAt }), { status: 409 });
  advance(3600000);
  assert.equal(await tokens.authenticate(alice.secret), false);
  assert.equal(await tokens.authenticate(bob.secret), true);
  assert.equal((await tokens.update(alice.token.id, { expiresAt })).status, 'active');
  assert.equal(await tokens.authenticate(alice.secret), true);
  await tokens.revoke(alice.token.id);
  assert.equal(await tokens.authenticate(alice.secret), false);
  assert.equal(await tokens.authenticate(bob.secret), true);
  await assert.rejects(tokens.update(alice.token.id, { expiresAt }), { status: 409 });
});

test('concurrent issuance preserves all records and only one active token per normalized owner', async t => {
  const { tokens } = await store(t);
  const results = await Promise.allSettled([tokens.create({ owner: 'Alice', expiresAt }), tokens.create({ owner: 'Ａｌｉｃｅ', expiresAt }), tokens.create({ owner: 'Bob', expiresAt })]);
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 2);
  assert.equal((await tokens.list()).length, 2);
  assert.throws(() => tokens.create({ owner: '', expiresAt }));
  assert.throws(() => tokens.create({ owner: 'Chris', expiresAt: '2026-01-01T00:00:00Z' }));
});

test('an expired older token cannot be renewed over a newer active token and corruption fails closed', async t => {
  const { tokens, directory, advance } = await store(t);
  const old = await tokens.create({ owner: 'Alice', expiresAt: '2026-12-07T01:00:00Z' });
  advance(3600000);
  await tokens.create({ owner: 'Alice', expiresAt });
  await assert.rejects(tokens.update(old.token.id, { expiresAt }), { status: 409 });
  await fs.writeFile(path.join(directory, 'access-tokens.json'), '{}');
  await assert.rejects(tokens.authenticate(old.secret), /Invalid access token store/);
});
