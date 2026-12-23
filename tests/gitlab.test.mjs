import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { GitLabClient } from '../src/gitlab.mjs';

async function withApi(handler, run) {
  const server = createServer(handler);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const { port } = server.address();
    await run(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
}

test('GitLab project lookup encodes group paths and sends the token in a header', async () => {
  await withApi((req, res) => {
    assert.equal(req.url, '/api/v4/projects/group%2Fknowledge');
    assert.equal(req.headers['private-token'], 'secret-value');
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ id: 7, path_with_namespace: 'group/knowledge' }));
  }, async baseUrl => {
    const client = new GitLabClient({ baseUrl, token: 'secret-value' });
    const project = await client.project('group/knowledge');
    assert.equal(project.id, 7);
  });
});

test('GitLab errors redact credentials', async () => {
  await withApi((_req, res) => {
    res.writeHead(401, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ message: 'unauthorized' }));
  }, async baseUrl => {
    const client = new GitLabClient({ baseUrl, token: 'secret-value' });
    await assert.rejects(client.project('group/knowledge'), error => {
      assert.match(error.message, /401/);
      assert.doesNotMatch(error.message, /secret-value/);
      return true;
    });
  });
});

test('merged association evidence must match a successful pre-merge source pipeline', async () => {
  const sha = 'a'.repeat(40), hash = 'b'.repeat(64);
  let storedHash = hash;
  await withApi((req, res) => {
    let value;
    if (req.url === '/api/v4/projects/group%2Fapp') value = { id: 1 };
    else if (req.url.startsWith('/api/v4/projects/1/merge_requests/3/pipelines')) value = [{ id: 7, sha, status: 'success' }];
    else if (req.url === '/api/v4/projects/1/pipelines/7') value = { id: 7, finished_at: '2026-11-25T00:02:00Z' };
    else if (req.url.startsWith('/api/v4/projects/1/pipelines/7/jobs')) value = [{ id: 8, status: 'success', artifacts_file: { filename: 'artifacts.zip' } }];
    else if (req.url === '/api/v4/projects/1/jobs/8/artifacts/devrelay-review.json') value = { schemaVersion: 1, codeRepository: 'group/app', mergeRequestIid: 3, codeCommitSha: sha, associationHash: storedHash };
    else { res.writeHead(404).end(); return; }
    res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(value));
  }, async baseUrl => {
    const api = new GitLabClient({ baseUrl, token: 'fixture-token' });
    const mr = { iid: 3, sha, merged_at: '2026-11-25T00:03:00Z' };
    assert.equal((await api.reviewedAssociations('group/app', mr, hash)).jobId, 8);
    storedHash = 'c'.repeat(64);
    await assert.rejects(api.reviewedAssociations('group/app', mr, hash), /do not match/);
    storedHash = hash;
    await assert.rejects(api.reviewedAssociations('group/app', { ...mr, merged_at: '2026-11-25T00:01:00Z' }, hash), /do not match/);
  });
});
