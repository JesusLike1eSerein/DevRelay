import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);
const serviceRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('project installer preserves existing guidance and MCP settings', async () => {
  const projectRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'devrelay-install-'));
  try {
    await fs.mkdir(path.join(projectRoot, '.codex'));
    await fs.writeFile(path.join(projectRoot, 'AGENTS.md'), '# Existing project guidance\nKeep this text.\n');
    await fs.writeFile(path.join(projectRoot, '.codex/config.toml'), '[agents]\nmax_depth = 1\n');
    const args = ['scripts/install-project.mjs', '--project-root', projectRoot, '--config', path.join(serviceRoot, 'examples/demo-app.project.json'), '--server-url', 'http://mcp.test:8787/mcp'];
    await run(process.execPath, args, { cwd: serviceRoot, windowsHide: true });
    await assert.rejects(fs.stat(path.join(projectRoot, '.devrelay/project.json')), { code: 'ENOENT' });
    await run(process.execPath, [...args, '--apply'], { cwd: serviceRoot, windowsHide: true });
    const agents = await fs.readFile(path.join(projectRoot, 'AGENTS.md'), 'utf8');
    assert.match(agents, /Keep this text/);
    assert.match(agents, /DevRelay/);
    const config = await fs.readFile(path.join(projectRoot, '.codex/config.toml'), 'utf8');
    assert.match(config, /max_depth = 1/);
    assert.match(config, /\[mcp_servers\.devrelay\]/);
    assert.match(config, /remote-client\.mjs/);
    assert.match(config, /http:\/\/mcp.test:8787\/mcp/);
    assert.equal(await fs.readFile(path.join(projectRoot, '.devrelay/remote-client.mjs'), 'utf8'), await fs.readFile(path.join(serviceRoot, 'scripts/remote-client.mjs'), 'utf8'));
    assert.match(await fs.readFile(path.join(projectRoot, '.devrelay/.gitignore'), 'utf8'), /\.env/);
    await assert.rejects(run(process.execPath, [...args, '--apply'], { cwd: serviceRoot, windowsHide: true }), /Refusing to overwrite/);
  } finally {
    if (path.dirname(path.resolve(projectRoot)) !== path.resolve(os.tmpdir()) || !path.basename(projectRoot).startsWith('devrelay-install-')) {
      throw new Error('Refusing to remove a test directory outside the expected temporary root.');
    }
    await fs.rm(projectRoot, { recursive: true, force: true });
  }
});
