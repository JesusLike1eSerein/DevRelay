import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const sourceRoot = path.dirname(fileURLToPath(import.meta.url));
function fingerprint(directory) {
  const hash = createHash('sha256');
  for (const name of readdirSync(directory).filter(name => name.endsWith('.mjs')).sort()) {
    hash.update(name).update(readFileSync(path.join(directory, name)));
  }
  return hash.digest('hex');
}
export function createRuntimeStatus({ directory = sourceRoot, configPath, pid = process.pid, sourceDigest } = {}) {
  const loadedSourceDigest = sourceDigest ?? fingerprint(directory);
  const configuration = () => {
    if (!configPath || !path.isAbsolute(configPath)) return null;
    const hash = createHash('sha256').update(readFileSync(configPath));
    try { hash.update(readFileSync(path.join(path.dirname(configPath), 'workflow-policy.json'))); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    return hash.digest('hex');
  };
  const loadedConfigDigest = configuration();
  const startedAt = new Date(Date.now() - process.uptime() * 1000).toISOString();
  function status() {
    const diskSourceDigest = fingerprint(directory);
    const diskConfigDigest = configuration();
    return { pid, startedAt, sourceRoot: directory, configPath: configPath ?? null, loadedSourceDigest, diskSourceDigest, sourceCurrent: loadedSourceDigest === diskSourceDigest, configCurrent: loadedConfigDigest === diskConfigDigest, restartRequired: loadedSourceDigest !== diskSourceDigest || loadedConfigDigest !== diskConfigDigest };
  }
  return { status, assertCurrent() {
    if (status().restartRequired) throw new Error('DevRelay runtime is stale: source or project policy changed after this MCP process started. Reconnect the MCP service before retrying. No workflow action was executed.');
  } };
}
// Captured once with the module graph, not when a later request arrives.
export const runtime = createRuntimeStatus();
export function runtimeForConfig(configPath) {
  return createRuntimeStatus({ configPath, sourceDigest: runtime.status().loadedSourceDigest });
}
