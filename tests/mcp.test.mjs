import test from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport, getDefaultEnvironment } from '@modelcontextprotocol/client/stdio';
import { makeServer } from '../src/server.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const serviceRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

class MemoryTransport {
  async start() {}
  async send(message) { queueMicrotask(() => this.peer.onmessage?.(structuredClone(message))); }
  async close() { this.onclose?.(); }
  static createLinkedPair() {
    const a = new MemoryTransport();
    const b = new MemoryTransport();
    a.peer = b;
    b.peer = a;
    return [a, b];
  }
}

const config = {
  schemaVersion: 1,
  project: { name: 'Test project' },
  codeRepository: 'group/app',
  issueProject: 'group/app',
  knowledgeRepository: 'group/knowledge',
  knowledgePath: 'projects/app',
  knowledgeRef: 'main',
  requiredIssueFields: ['developer', 'expected_completion_date', 'acceptance_criteria', 'test_owner', 'test_environment'],
  gitlabUrl: 'http://gitlab.example'
};

const fakeGitLab = {
  project: async projectPath => ({ id: 1, path_with_namespace: projectPath, web_url: `http://gitlab/${projectPath}`, default_branch: 'main' }),
  listIssues: async (projectPath, search, state) => ({
    project: await fakeGitLab.project(projectPath),
    issues: [{ iid: 3, title: `Found ${search}`, state, web_url: 'http://gitlab/issues/3', assignees: [], due_date: null }]
  }),
  getIssue: async projectPath => ({
    project: await fakeGitLab.project(projectPath),
    issue: { iid: 3, title: 'Test issue', state: 'opened', description: '## 验收标准\n- works', labels: [], assignees: [] }
  })
};

async function connectClient(fake = fakeGitLab) {
  const server = makeServer(config, fake);
  const client = new Client({ name: 'test-client', version: '1.0.0' });
  const [clientTransport, serverTransport] = MemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  return { client, server };
}

test('MCP server exposes issue search and readiness tools over the protocol', async () => {
  const { client, server } = await connectClient();

  const tools = await client.listTools();
  assert.ok(tools.tools.some(tool => tool.name === 'devrelay_find_issues'));
  const search = await client.callTool({ name: 'devrelay_find_issues', arguments: { query: 'export' } });
  assert.match(search.content[0].text, /Found export/);
  const readiness = await client.callTool({ name: 'devrelay_check_issue_readiness', arguments: { issueIid: 3 } });
  assert.match(readiness.content[0].text, /"ready": false/);

  await client.close();
  await server.close();
});

test('the packaged stdio entry starts and lists tools without a GitLab token', async () => {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ['src/server.mjs'],
    cwd: serviceRoot,
    env: { ...getDefaultEnvironment(), DEVRELAY_CONFIG: path.join(serviceRoot, 'examples/demo-app.project.json') },
    stderr: 'pipe'
  });
  const client = new Client({ name: 'stdio-test-client', version: '1.0.0' });
  try {
    await client.connect(transport);
    const tools = await client.listTools();
    assert.ok(tools.tools.some(tool => tool.name === 'devrelay_read_knowledge_file'));
    assert.ok(tools.tools.some(tool => tool.name === 'devrelay_create_test_handoff'));
  } finally {
    await client.close();
  }
});

test('knowledge is fetched at the exact approved commit SHA', async () => {
  let readRef;
  const fake = {
    ...fakeGitLab,
    project: async projectPath => ({ ...await fakeGitLab.project(projectPath), default_branch: 'main' }),
    listKnowledge: async () => ({ project: await fakeGitLab.project('group/knowledge'), entries: [
      { type: 'blob', path: 'projects/app/constraints/export.md' },
      { type: 'blob', path: 'projects/app/tasks/issue-3/design.md' }
    ] }),
    branch: async () => ({ commit: { id: 'b'.repeat(40) } }),
    getRawFile: async (_project, _file, ref) => { readRef = ref; return '# Approved export rule'; }
  };
  const { client, server } = await connectClient(fake);
  const result = await client.callTool({ name: 'devrelay_load_project_knowledge', arguments: { query: 'export' } });
  const value = JSON.parse(result.content[0].text);
  assert.equal(value.commitSha, 'b'.repeat(40));
  assert.equal(readRef, value.commitSha);
  assert.match(value.files[0].content, /Approved export rule/);
  assert.equal(value.files.length, 1);
  assert.ok(value.inventory.every(file => !file.includes('/tasks/')));
  await client.close();
  await server.close();
});

test('GitLab empty_repo with a named default branch is treated as an empty knowledge source', async () => {
  const fake = {
    ...fakeGitLab,
    project: async projectPath => ({ ...await fakeGitLab.project(projectPath), default_branch: 'main', empty_repo: true }),
    branch: async () => assert.fail('No branch lookup should run for an empty repository')
  };
  const { client, server } = await connectClient(fake);
  try {
    const result = await client.callTool({ name: 'devrelay_load_project_knowledge', arguments: {} });
    const value = JSON.parse(result.content[0].text);
    assert.equal(value.repositoryEmpty, true);
    assert.deepEqual(value.files, []);
  } finally {
    await client.close();
    await server.close();
  }
});

test('knowledge changes create a review MR and empty repositories are not silently initialized', async () => {
  const calls = [];
  const fake = {
    ...fakeGitLab,
    project: async projectPath => ({ ...await fakeGitLab.project(projectPath), default_branch: 'main' }),
    openBranch: async (...args) => calls.push(['branch', ...args]),
    mergeRequestsByBranch: async () => [],
    getRawFile: async () => { const error = new Error('not found'); error.status = 404; throw error; },
    branch: async () => { const error = new Error('not found'); error.status = 404; throw error; },
    commitFiles: async (...args) => calls.push(['commit', ...args]),
    createMergeRequest: async (_project, input) => { calls.push(['mr', input]); return { web_url: 'http://gitlab/mr/4', title: input.title }; }
  };
  const { client, server } = await connectClient(fake);
  const proposal = await client.callTool({
    name: 'devrelay_propose_knowledge_change',
    arguments: { issueIid: 3, kind: 'constraint', title: 'Preserve export filters', appliesTo: 'Filtered export endpoint', evidence: 'Issue acceptance test and changed implementation', verification: 'Run the export acceptance tests and inspect the CSV output.', content: 'The export operation must preserve all active filters and reject stale cursors.' }
  });
  assert.match(proposal.content[0].text, /"reviewRequired": true/);
  assert.equal(calls.at(-1)[0], 'mr');

  const emptyGitLab = {
    ...fake,
    project: async projectPath => ({ ...await fakeGitLab.project(projectPath), default_branch: null }),
    openBranch: async () => assert.fail('empty repository must not be modified')
  };
  const { client: emptyClient, server: emptyServer } = await connectClient(emptyGitLab);
  const emptyResult = await emptyClient.callTool({
    name: 'devrelay_propose_knowledge_change',
    arguments: { issueIid: 3, kind: 'knowledge', title: 'Empty repo trial', appliesTo: 'SampleApp developers', evidence: 'Observed during an approved project task', verification: 'Read the task evidence and run its acceptance checks.', content: 'This reusable workflow should be checked and reviewed by the project knowledge owner.' }
  });
  assert.equal(emptyResult.isError, true);
  assert.match(emptyResult.content[0].text, /repository is empty/);
  await client.close();
  await server.close();
  await emptyClient.close();
  await emptyServer.close();
});
