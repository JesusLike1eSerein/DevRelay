import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { once } from 'node:events';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { createHttpApp } from '../src/http.mjs';
import { makeServer } from '../src/server.mjs';
import { normalizeConfig } from '../src/config.mjs';
import { WebhookIntegrations } from '../src/integrations.mjs';

const serviceRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const mapping = name => ({ schemaVersion: 1, project: { name }, gitlabUrl: 'http://gitlab.test', codeRepository: `team/${name}`, issueProject: `team/${name}`, knowledgeRepository: 'team/knowledge', knowledgePath: `projects/${name}` });
const calls = [];
const factory = ({ token }) => ({
  project: async repo => {
    await new Promise(resolve => setTimeout(resolve, 5));
    calls.push({ repo, token });
    return { id: 1, path_with_namespace: repo, web_url: `http://gitlab.test/${repo}`, default_branch: 'main' };
  }
});
async function listen(t) {
  const app = createHttpApp({ bearerToken: 'service-access', allowedOrigins: ['http://gitlab.test'], makeServer, gitlabFactory: factory });
  const listener = app.listen(0, '127.0.0.1');
  await once(listener, 'listening');
  t.after(() => new Promise(resolve => { listener.close(resolve); listener.closeAllConnections(); }));
  return `http://127.0.0.1:${listener.address().port}/mcp`;
}
async function httpClient(t, url, config, token) {
  const client = new Client({ name: 'isolation-test', version: '1' });
  const transport = new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers: {
    Authorization: 'Bearer service-access', 'x-devrelay-project': Buffer.from(JSON.stringify(config)).toString('base64url'), 'x-devrelay-gitlab-token': token
  } } });
  await client.connect(transport);
  t.after(() => client.close());
  return client;
}
const context = async client => {
  const result = await client.callTool({ name: 'devrelay_project_context', arguments: {} });
  assert.ok(!result.isError, result.content[0]?.text);
  return JSON.parse(result.content[0].text);
};
async function temporary(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'devrelay-remote-'));
  t.after(async () => {
    if (path.dirname(path.resolve(dir)) !== path.resolve(os.tmpdir()) || !path.basename(dir).startsWith('devrelay-remote-')) throw new Error('Unexpected test cleanup path.');
    await fs.rm(dir, { recursive: true, force: true });
  });
  return dir;
}

test('concurrent remote callers use their own project mappings and credentials', async t => {
  calls.length = 0;
  const url = await listen(t);
  const a = await httpClient(t, url, mapping('alpha'), 'alice-private');
  const b = await httpClient(t, url, mapping('beta'), 'bob-private');
  const [ca, cb] = await Promise.all([context(a), context(b)]);
  assert.equal(ca.codeRepository.path, 'team/alpha');
  assert.equal(cb.codeRepository.path, 'team/beta');
  assert.equal(ca.knowledgeRepository.pathPrefix, 'projects/alpha');
  assert.equal(cb.knowledgeRepository.pathPrefix, 'projects/beta');
  assert.ok(calls.filter(c => c.repo === 'team/alpha').every(c => c.token === 'alice-private'));
  assert.ok(calls.filter(c => c.repo === 'team/beta').every(c => c.token === 'bob-private'));
});

test('remote requests cannot fall back to a service project or service GitLab credential', async t => {
  const url = await listen(t);
  const headers = { 'Content-Type': 'application/json', Authorization: 'Bearer service-access' };
  assert.equal((await fetch(url, { method: 'POST', headers, body: '{}' })).status, 400);
  assert.equal((await fetch(url, { method: 'POST', headers: { ...headers, 'x-devrelay-project': Buffer.from(JSON.stringify(mapping('alpha'))).toString('base64url') }, body: '{}' })).status, 400);
  const other = { ...mapping('alpha'), gitlabUrl: 'http://foreign.test' };
  assert.equal((await fetch(url, { method: 'POST', headers: { ...headers, 'x-devrelay-project': Buffer.from(JSON.stringify(other)).toString('base64url'), 'x-devrelay-gitlab-token': 'own-token' }, body: '{}' })).status, 403);
});

test('local bridge reads project changes on each request and needs no installed dependencies', async t => {
  const url = await listen(t);
  const dir = await temporary(t);
  const configFile = path.join(dir, 'project.json');
  await fs.writeFile(configFile, JSON.stringify(mapping('alpha')));
  await fs.writeFile(path.join(dir, '.env'), 'GITLAB_TOKEN=alice-private\nDEVRELAY_MCP_HTTP_TOKEN=service-access\nDEVRELAY_MCP_AUTH_MODE=token\n');
  const bridge = path.join(dir, 'remote-client.mjs');
  await fs.copyFile(path.join(serviceRoot, 'scripts/remote-client.mjs'), bridge);
  const transport = new StdioClientTransport({ command: process.execPath, args: [bridge, '--config', configFile, '--url', url], stderr: 'pipe' });
  const client = new Client({ name: 'local-bridge-test', version: '1' });
  await client.connect(transport);
  t.after(() => client.close());
  assert.equal((await context(client)).codeRepository.path, 'team/alpha');
  await fs.writeFile(configFile, JSON.stringify(mapping('beta')));
  assert.equal((await context(client)).codeRepository.path, 'team/beta');
});

test('request normalization does not modify the supplied local JSON object', () => {
  const input = { ...mapping('alpha'), codeRepository: 'http://gitlab.test/team/alpha.git', sourcePath: 'untrusted' };
  const normalized = normalizeConfig(input);
  assert.equal(normalized.codeRepository, 'team/alpha');
  assert.equal(input.codeRepository, 'http://gitlab.test/team/alpha.git');
  assert.equal(normalized.sourcePath, 'request');
});

test('webhook grant is encrypted and callbacks read the pipeline commit mapping', async t => {
  const dir = await temporary(t);
  let committed = mapping('alpha');
  const refs = [];
  const fake = {
    token: 'alice-private',
    project: async repo => ({ id: 17, path_with_namespace: repo, default_branch: 'main' }),
    projectPath: (_p, tail) => `/projects/17${tail}`,
    getRawFile: async (_repo, filename, ref) => { assert.equal(filename, '.devrelay/project.json'); refs.push(ref); return JSON.stringify(committed); },
    request: async method => method === 'GET' ? [] : { id: 33 },
    mergedRequestsForSha: async () => []
  };
  const options = { directory: dir, encryptionKey: 'ab'.repeat(32), publicUrl: 'http://service.test', allowedOrigins: ['http://gitlab.test'], gitlabFactory: ({ token }) => { assert.equal(token, 'alice-private'); return fake; } };
  const registry = new WebhookIntegrations(options);
  const config = normalizeConfig(mapping('alpha'));
  const preview = await registry.configure(config, fake);
  assert.equal(preview.preview, true);
  assert.deepEqual(await fs.readdir(dir), []);
  await registry.configure(config, fake, { preview: false });
  const id = registry.id(config);
  const stored = await fs.readFile(path.join(dir, `${id}.json`), 'utf8');
  assert.ok(!stored.includes('alice-private'));
  assert.ok(!stored.includes('knowledgeRepository'));
  const restarted = new WebhookIntegrations(options);
  const grant = await restarted.read(id);
  committed = { ...committed, knowledgePath: 'projects/newly-approved' };
  const sha = 'f'.repeat(40);
  const result = await restarted.handle(id, { receivedSecret: grant.secret, eventName: 'Pipeline Hook', payload: { project: { id: 17, path_with_namespace: 'team/alpha' }, object_attributes: { sha, status: 'success', ref: 'main' } } });
  assert.equal(result.accepted, true);
  assert.equal(refs.at(-1), sha);
  assert.equal((await restarted.repositoryConfig(grant, fake, sha)).knowledgePath, 'projects/newly-approved');
  await assert.rejects(restarted.handle(id, { receivedSecret: 'wrong', eventName: 'Pipeline Hook', payload: {} }), /Invalid GitLab webhook token/);
  committed = mapping('beta');
  await assert.rejects(restarted.repositoryConfig(grant, fake, sha), /repository identity/);
});
