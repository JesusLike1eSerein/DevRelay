import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const value = key => {
  const index = args.indexOf(key);
  if (index < 0) return undefined;
  if (!args[index + 1] || args[index + 1].startsWith('--')) throw new Error(`Missing value for ${key}`);
  return args[index + 1];
};
const source = path.join(root, '.agents/skills/devrelay-install');
const skillsRoot = path.resolve(value('--skills-root') ?? path.join(process.env.CODEX_HOME ?? path.join(os.homedir(), '.codex'), 'skills'));
const target = path.join(skillsRoot, 'devrelay-install');
const serverUrl = new URL(value('--server-url') ?? 'http://127.0.0.1:8787/mcp');
const sourceRepository = 'https://github.com/JesusLike1eSerein/DevRelay.git';
if (!['http:', 'https:'].includes(serverUrl.protocol) || serverUrl.username || serverUrl.password || serverUrl.search || serverUrl.hash) throw new Error('Server URL must be an HTTP MCP endpoint without credentials.');
if (path.relative(target, source) === '' || !path.relative(target, source).startsWith('..') && !path.isAbsolute(path.relative(target, source))) throw new Error('Skill destination must not contain the source skill.');
const files = ['SKILL.md', 'references/project-onboarding.md'];
const writes = [];
for (const file of files) writes.push([file, await fs.readFile(path.join(source, file), 'utf8')]);
writes.push(['references/local-installation.json', `${JSON.stringify({ sourceRepository, serverUrl: serverUrl.href }, null, 2)}\n`]);
try { await fs.lstat(target); throw new Error(`Refusing to overwrite an existing skill: ${target}`); }
catch (error) { if (error.code !== 'ENOENT') throw error; }
if (args.includes('--apply')) {
  await fs.mkdir(skillsRoot, { recursive: true });
  await fs.mkdir(target); // Refuse a racing installation rather than overwriting it.
  await fs.mkdir(path.join(target, 'references'));
  for (const [file, content] of writes) await fs.writeFile(path.join(target, file), content, { flag: 'wx' });
}
for (const [file] of writes) console.log(`${args.includes('--apply') ? 'WRITE' : 'PREVIEW'} ${path.join(target, file)}`);
console.log(args.includes('--apply') ? 'Installed devrelay-install. Reload skills or start a new Codex session.' : 'Preview only. Add --apply to install the personal skill.');
