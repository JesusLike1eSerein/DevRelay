import { readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

async function filesUnder(directory) {
  const result = [];
  for (const entry of await readdir(directory)) {
    const filename = path.join(directory, entry);
    if ((await stat(filename)).isDirectory()) result.push(...await filesUnder(filename));
    else if ((filename.endsWith('.mjs') || filename.endsWith('.js'))) result.push(filename);
  }
  return result;
}

for (const filename of [...await filesUnder(path.resolve('src')), ...await filesUnder(path.resolve('scripts'))]) {
  const result = spawnSync(process.execPath, ['--check', filename], { stdio: 'inherit' });
  if (result.status !== 0) process.exit(result.status ?? 1);
}
console.log('Syntax checks passed.');
