import test from 'node:test';
import assert from 'node:assert/strict';
import { createTestHandoff } from '../src/handoff.mjs';

const sha = 'e'.repeat(40);
function fixture({ status = 'success', manifestSha = sha, source = 'push', issueReference = 'DevRelay-Issue: group/app#1', totalFailed = 0 } = {}) {
  const project = { id: 1, path_with_namespace: 'group/app' };
  return {
    project: async () => project,
    getIssue: async () => ({ project, issue: { iid: 1, state: 'opened', web_url: 'http://gitlab/issues/1', description: '' } }),
    listPipelines: async () => [{ id: 1, sha, ref: 'main', source }],
    mergedRequestsForSha: async () => [{ iid: 1, state: 'merged', merge_commit_sha: sha, target_branch: 'main', description: issueReference, changedFiles: [] }],
    pipelineDetails: async () => ({
      pipeline: { id: 1, sha, ref: 'main', source, status },
      jobs: [], testReport: { total_count: 1, total_failed: totalFailed },
      artifactManifests: [{ job: {}, manifest: { schemaVersion: 1, commitSha: manifestSha, images: [{ reference: 'registry/app', digest: `sha256:${'f'.repeat(64)}` }] } }]
    }),
    listIssueNotes: async () => [],
    createIssueNote: async () => assert.fail('Rejected handoff must not write an issue note')
  };
}
const config = { codeRepository: 'group/app', issueProject: 'group/app', requiredIssueFields: [], requireArtifactManifest: true, requireTestReport: true };
const args = { issueIid: 1, mergedCommitSha: sha, preview: true };

test('handoff refuses failed pipelines and pre-merge pipeline sources', async () => {
  await assert.rejects(createTestHandoff(config, fixture({ status: 'failed' }), args), /successful matching pipeline/);
  await assert.rejects(createTestHandoff(config, fixture({ source: 'merge_request_event' }), args), /post-merge target-branch pipeline/);
});

test('handoff refuses evidence from another SHA and failed tests even if CI is green', async () => {
  await assert.rejects(createTestHandoff(config, fixture({ manifestSha: 'a'.repeat(40) }), args), /matching commitSha/);
  await assert.rejects(createTestHandoff(config, fixture({ totalFailed: 1 }), args), /failed or errored tests/);
});

test('handoff refuses unassociated issues and abbreviated hashes', async () => {
  await assert.rejects(createTestHandoff(config, fixture({ issueReference: 'DevRelay-Issue: other/project#1' }), args), /configured issue project/);
  await assert.rejects(createTestHandoff(config, fixture(), { ...args, mergedCommitSha: 'a'.repeat(8) }), /full 40-/);
});
