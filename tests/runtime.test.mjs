import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRuntimeStatus } from '../src/runtime.mjs';

test('runtime detects changed loaded source and a fresh instance clears the stale state', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'devrelay-runtime-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  await fs.writeFile(path.join(directory, 'logic.mjs'), 'export const version = 1;');
  const running = createRuntimeStatus({ directory });
  assert.equal(running.status().restartRequired, false);
  await fs.writeFile(path.join(directory, 'logic.mjs'), 'export const version = 2;');
  assert.equal(running.status().sourceCurrent, false);
  assert.throws(() => running.assertCurrent(), /runtime is stale/);
  assert.equal(createRuntimeStatus({ directory }).status().restartRequired, false);
});
test('runtime detects policy updates without exposing credentials', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'devrelay-policy-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const configPath = path.join(directory, 'flow.json');
  await fs.writeFile(configPath, '{"integrationBranch":"develop"}');
  await fs.writeFile(path.join(directory, '.env'), 'GITLAB_TOKEN=private-fixture-token');
  const running = createRuntimeStatus({ directory, configPath });
  await fs.writeFile(path.join(directory, 'workflow-policy.json'), '{"autoMergeTesting":false}');
  assert.equal(running.status().configCurrent, false);
  assert.throws(() => running.assertCurrent(), /Reconnect/);
  assert.doesNotMatch(JSON.stringify(running.status()), /private-fixture-token/);
});
