import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('personal installation skill previews, copies the complete workflow and preserves existing skills', async () => {
  const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'devrelay-skill-install-'));
  const skillsRoot = path.join(temporary, 'skills');
  const target = path.join(skillsRoot, 'devrelay-install');
  const args = ['scripts/install-skill.mjs', '--skills-root', skillsRoot, '--server-url', 'https://mcp.example.com/mcp'];
  try {
    await run(process.execPath, args, { cwd: root, windowsHide: true });
    await assert.rejects(fs.access(target), { code: 'ENOENT' });
    await run(process.execPath, [...args, '--apply'], { cwd: root, windowsHide: true });
    for (const file of ['SKILL.md', 'references/project-onboarding.md']) {
      assert.equal(await fs.readFile(path.join(target, file), 'utf8'), await fs.readFile(path.join(root, '.agents/skills/devrelay-install', file), 'utf8'));
    }
    assert.deepEqual(JSON.parse(await fs.readFile(path.join(target, 'references/local-installation.json'), 'utf8')), {
      sourceRepository: 'https://github.com/JesusLike1eSerein/DevRelay.git', serverUrl: 'https://mcp.example.com/mcp'
    });
    await fs.writeFile(path.join(target, 'SKILL.md'), 'User customization\n');
    await assert.rejects(run(process.execPath, [...args, '--apply'], { cwd: root, windowsHide: true }), /Refusing to overwrite/);
    assert.equal(await fs.readFile(path.join(target, 'SKILL.md'), 'utf8'), 'User customization\n');
  } finally {
    if (path.dirname(path.resolve(temporary)) !== path.resolve(os.tmpdir()) || !path.basename(temporary).startsWith('devrelay-skill-install-')) throw new Error('Unexpected skill test cleanup path.');
    await fs.rm(temporary, { recursive: true, force: true });
  }
});
