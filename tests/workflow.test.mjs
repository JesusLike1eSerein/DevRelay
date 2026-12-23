import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildKnowledgeDocument,
  buildTestHandoff,
  checkIssueReadiness,
  createKnowledgePath
} from '../src/workflow.mjs';
import { linkedIssueIids } from '../src/workflow.mjs';
import { handleGitLabWebhook } from '../src/webhook.mjs';

const readyIssue = {
  iid: 23,
  title: 'Add export workflow',
  web_url: 'http://gitlab.example/group/app/-/issues/23',
  due_date: '2026-12-18',
  assignees: [{ name: 'Dev User' }],
  description: [
    '## 验收标准',
    '- CSV export contains all filtered rows.',
    '',
    '## 测试负责人',
    '@qa-user',
    '',
    '## 测试环境与数据',
    'Use staging with fixture account qa-01.'
  ].join('\n')
};

test('issue readiness requires explicit assignment, acceptance, date and test context', () => {
  const ready = checkIssueReadiness(readyIssue, ['developer', 'expected_completion_date', 'acceptance_criteria', 'test_owner', 'test_environment']);
  assert.equal(ready.ready, true);
  const missing = checkIssueReadiness({ ...readyIssue, assignees: [], due_date: null, description: '## 验收标准\n- 待补充\n\n## 测试负责人\n待定' }, ['developer', 'expected_completion_date', 'acceptance_criteria', 'test_owner', 'test_environment']);
  assert.equal(missing.ready, false);
  assert.deepEqual(missing.missing, ['developer', 'expected_completion_date', 'acceptance_criteria', 'test_owner', 'test_environment']);
  assert.equal(checkIssueReadiness({ ...readyIssue, state: 'closed' }, ['issue_open']).ready, false);
});

test('merge requests use a non-closing issue association that can be resolved by the webhook', () => {
  assert.deepEqual(linkedIssueIids({ description: 'Summary\nDevRelay-Issue: group/app#23\n' }, 'group/app'), [23]);
  assert.deepEqual(linkedIssueIids({ description: 'Closes #23\n' }, 'group/app'), []);
});

test('GitLab webhooks reject missing or invalid secrets', async () => {
  await assert.rejects(
    handleGitLabWebhook({}, {}, { secret: 'expected', receivedSecret: 'wrong', eventName: 'Pipeline Hook', payload: {} }),
    error => error.status === 401
  );
});

test('successful post-merge pipeline webhook publishes an idempotent SHA-bound handoff', async () => {
  const sha = 'c'.repeat(40);
  const notes = [];
  const codeProject = { id: 7, path_with_namespace: 'group/app', web_url: 'http://gitlab/group/app', default_branch: 'main' };
  const linkedMr = {
    iid: 9, state: 'merged', target_branch: 'main', merge_commit_sha: sha,
    description: 'DevRelay-Issue: group/app#23', web_url: 'http://gitlab/group/app/-/merge_requests/9',
    title: 'Update export workflow', changedFiles: ['src/export.cs', 'docs/export.md']
  };
  const gitlab = {
    project: async projectPath => ({ ...codeProject, path_with_namespace: projectPath }),
    mergedRequestsForSha: async () => [linkedMr],
    getIssue: async () => ({ project: codeProject, issue: {
      iid: 23, title: 'Export data', state: 'opened', web_url: 'http://gitlab/group/app/-/issues/23',
      due_date: '2026-12-18', assignees: [{ name: 'Developer' }],
      description: '## 验收标准\n- CSV contains the selected rows.\n\n## 测试负责人\n@qa-user\n\n## 测试环境与数据\nStaging, fixture qa-01.'
    } }),
    listPipelines: async () => [{ id: 42, sha, ref: 'main', source: 'push' }],
    pipelineDetails: async () => ({
      pipeline: { id: 42, sha, ref: 'main', source: 'push', status: 'success', web_url: 'http://gitlab/group/app/-/pipelines/42' },
      jobs: [{ name: 'test', status: 'success', web_url: 'http://gitlab/group/app/-/jobs/1' }],
      testReport: { total_count: 1, total: { count: 1, failed: 0, error: 0 }, test_suites: [{ name: 'api', status: 'success', total_count: 1, failed_count: 0 }] },
      artifactManifests: [{ job: { name: 'image', web_url: 'http://gitlab/group/app/-/jobs/2' }, manifest: {
        schemaVersion: 1, commitSha: sha,
        images: [{ reference: 'registry.example.com/group/app', digest: `sha256:${'d'.repeat(64)}` }]
      } }]
    }),
    listIssueNotes: async () => notes,
    createIssueNote: async (_project, _iid, body) => { notes.push({ id: 80, body }); return { id: 80 }; }
  };
  const config = {
    codeRepository: 'group/app', issueProject: 'group/app', requireArtifactManifest: true, requireTestReport: true,
    requiredIssueFields: ['issue_open', 'developer', 'expected_completion_date', 'acceptance_criteria', 'test_owner', 'test_environment']
  };
  const input = {
    secret: 'shared-hook-secret', receivedSecret: 'shared-hook-secret', eventName: 'Pipeline Hook',
    payload: { project: { id: 7, path_with_namespace: 'group/app' }, object_attributes: { status: 'success', source: 'push', ref: 'main', sha } }
  };
  const first = await handleGitLabWebhook(config, gitlab, input);
  assert.equal(first.handoffs[0].includesImageDigest, true);
  assert.match(notes[0].body, /Documentation changes[\s\S]*docs\/export\.md/);
  const second = await handleGitLabWebhook(config, gitlab, input);
  assert.equal(second.handoffs[0].reused, true);
  assert.equal(notes.length, 1);
});

test('knowledge proposals have stable paths by task and declare that review is required', () => {
  const file = createKnowledgePath({ kind: 'skill', title: 'Device setup checks', issueIid: 23 });
  assert.equal(file, 'skills/device-setup-checks/SKILL.md');
  const doc = buildKnowledgeDocument({
    kind: 'constraint', title: 'No stale export cache', appliesTo: 'Export endpoints',
    evidence: 'Failure reproduced by issue acceptance test', issueUrl: readyIssue.web_url,
    content: 'Clear the export cache whenever the source filter changes.'
  });
  assert.match(doc, /Source issue:/);
  assert.match(doc, /Evidence:/);
  assert.match(doc, /No stale export cache/);
  const skill = buildKnowledgeDocument({
    kind: 'skill', title: 'Export Testing', appliesTo: 'The export API', evidence: 'A reviewed acceptance test',
    verification: 'Run the export suite and verify the result set.', issueUrl: readyIssue.web_url,
    content: 'Check access and paging before implementing an export operation.'
  });
  assert.match(skill, /^---\nname: /);
  assert.match(skill, /description:/);
});

test('test handoff binds the issue, merged SHA, pipeline and test report', () => {
  const handoff = buildTestHandoff({
    project: { path_with_namespace: 'group/app' }, issue: readyIssue,
    sha: 'a'.repeat(40), pipeline: { status: 'success', web_url: 'http://gitlab/pipelines/7' },
    jobs: [{ name: 'build', status: 'success', web_url: 'http://gitlab/jobs/8', artifacts_file: { filename: 'artifacts.zip' } }],
    testReport: { total: { failed: 0, error: 0 }, test_suites: [{ name: 'api', total_count: 5, failed_count: 0 }] },
    mergeRequest: { title: 'Export', web_url: 'http://gitlab/mr/9' }, changedFiles: ['src/export.cs', 'docs/deploy.md'],
    artifactManifests: [{ job: { web_url: 'http://gitlab/jobs/8' }, manifest: {
      images: [{ reference: 'registry.example.com/group/app', digest: `sha256:${'a'.repeat(64)}` }]
    } }]
  });
  assert.equal(handoff.readyForTest, true);
  assert.match(handoff.content, new RegExp('a'.repeat(40)));
  assert.match(handoff.content, /artifacts\.zip/);
  assert.match(handoff.content, /api: success/);
  assert.match(handoff.content, /sha256:/);
  assert.match(handoff.content, /Documentation changes[\s\S]*docs\/deploy\.md/);
});
