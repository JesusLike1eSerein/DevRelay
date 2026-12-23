import { readFileSync } from 'node:fs';
export const serviceVersion = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;

export function serviceBuildInfo(env = process.env) {
  return {
    name: 'DevRelay MCP', version: serviceVersion,
    buildId: env.DEVRELAY_BUILD_ID || null,
    sourceCommit: env.DEVRELAY_BUILD_COMMIT || null,
    sourceDirty: env.DEVRELAY_BUILD_DIRTY === 'true' ? true : env.DEVRELAY_BUILD_DIRTY === 'false' ? false : null,
    contentDigest: env.DEVRELAY_BUILD_DIGEST || null,
    deployedAt: env.DEVRELAY_DEPLOYED_AT || null,
    startedAt: new Date().toISOString(),
    nodeVersion: process.version
  };
}
