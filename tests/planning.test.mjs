import test from 'node:test';
import assert from 'node:assert/strict';
import { buildPlan, checkDevelopmentGate, designReferenceFromMR, issueFingerprint, proposeTaskPlan, taskPath } from '../src/planning.mjs';

const config = {
  codeRepository: 'group/app', issueProject: 'group/app', knowledgeRepository: 'group/knowledge',
  knowledgePath: 'projects/app', projectManagers: ['manager'], requireDesignApproval: true, testDispatchMode: 'skip',
  requiredIssueFields: ['issue_open', 'triaged', 'requirements', 'developer', 'expected_completion_date', 'acceptance_criteria', 'test_owner', 'test_environment']
};
const issue = {
  iid: 2, title: 'Text statistics enhancement', state: 'opened', labels: [], due_date: '2026-12-01',
  web_url: 'http://gitlab/group/app/-/issues/2', assignees: [{ id: 7, username: 'developer' }],
  description: '## 需求范围\nAdd a non-whitespace character count.\n\n## 验收标准\n- Preserve existing results.\n\n## 测试负责人\n@qa\n\n## 测试环境与数据\nNode 22 isolated repository fixtures.'
};
const input = {
  issueIid: 2, userPrompt: 'Add non-whitespace character counts without changing the existing character field.',
  developerUsername: 'developer', expectedCompletionDate: '2026-12-01', difficulty: 'low',
  difficultyReason: 'One pure function and its HTTP contract tests change.',
  testFocus: 'Unicode characters, whitespace, line endings and existing fields must be covered.',
  designMarkdown: '## Scope\nAdd a nonWhitespaceCharacters response field.\n\n## Approach\nFilter Unicode code points using the documented whitespace rule.\n\n## Tests and risks\nPreserve current character and line counts and test whitespace edge cases.'
};
const approvedSha = 'a'.repeat(40);
const currentSha = 'b'.repeat(40);

function fixture() {
  const state = {
    issue: structuredClone(issue),
    current: buildPlan(config, issue, input),
    approved: buildPlan(config, issue, input),
    reviews: [{ iid: 10, state: 'merged', target_branch: 'main', merge_commit_sha: approvedSha, merged_by: { username: 'manager' }, web_url: 'http://gitlab/knowledge/mr/10' }]
  };
  const gitlab = {
    getIssue: async () => ({ issue: state.issue }),
    taskMergeRequests: async () => state.reviews,
    updateMergeRequestTitle:async(_p,iid,title)=>{const mr=state.reviews.find(m=>m.iid===iid);mr.title=title;return mr;},
    project: async () => ({ default_branch: 'main', empty_repo: false }),
    branch: async () => ({ commit: { id: currentSha } }),
    mergeRequest: async (_project, iid) => state.reviews.find(mr => mr.iid === iid),
    getRawFile: async (_project, file, ref) => {
      const bundle = ref === approvedSha ? state.approved : state.current;
      if (file.endsWith('/plan.json')) return bundle.manifest;
      if (file.endsWith('/design.md')) return bundle.design;
      if (file.endsWith('/test-intake.md')) return bundle.intake;
      const error = new Error('not found'); error.status = 404; throw error;
    }
  };
  return { state, gitlab };
}

test('planning creates separate intake, design and machine-readable hashes with explicit dispatch skip', () => {
  const bundle = buildPlan(config, issue, input);
  assert.match(bundle.intake, /@developer/);
  assert.match(bundle.intake, /2026-12-01/);
  assert.match(bundle.intake, /low/);
  assert.match(bundle.intake, /skipped/);
  assert.match(bundle.design, /正式开发/);
  assert.equal(bundle.plan.sourceIssueHash, issueFingerprint(issue));
  assert.equal(taskPath(config, 2), 'projects/app/tasks/issue-2');
  assert.throws(() => buildPlan(config, issue, { ...input, developerUsername: 'unassigned' }), /assigned developer/);
  assert.throws(() => buildPlan(config, issue, { ...input, expectedCompletionDate: '2026-12-02' }), /match the issue due date/);
});

test('issue readiness alone cannot authorize development while a design MR is open', async () => {
  const { state, gitlab } = fixture();
  state.reviews.push({ iid: 11, state: 'opened', web_url: 'http://gitlab/knowledge/mr/11' });
  const gate = await checkDevelopmentGate(config, gitlab, { issueIid: 2, userPrompt: input.userPrompt });
  assert.equal(gate.readiness.ready, true);
  assert.equal(gate.readyForDevelopment, false);
  assert.equal(gate.stage, 'awaiting_design_merge');
});

test('only the matching manager merge approves the exact current documents', async () => {
  const { state, gitlab } = fixture();
  const approved = await checkDevelopmentGate(config, gitlab, { issueIid: 2, userPrompt: input.userPrompt });
  assert.equal(approved.readyForDevelopment, true);
  assert.equal(approved.approvedBy, 'manager');
  assert.equal(approved.designReference, `group/knowledge!10@${approvedSha}`);
  state.reviews[0].merged_by.username = 'another-maintainer';
  const unauthorized = await checkDevelopmentGate(config, gitlab, { issueIid: 2 });
  assert.equal(unauthorized.stage, 'manager_approval_missing');
});

test('requirement, prompt and design changes invalidate approval', async () => {
  const f = fixture();
  f.state.issue.description += '\nAdd a new acceptance criterion.';
  assert.equal((await checkDevelopmentGate(config, f.gitlab, { issueIid: 2 })).stage, 'issue_changed');
  const g = fixture();
  assert.equal((await checkDevelopmentGate(config, g.gitlab, { issueIid: 2, userPrompt: 'A materially different requirement prompt' })).stage, 'prompt_changed');
  g.state.current.design += '\nUnreviewed change';
  assert.equal((await checkDevelopmentGate(config, g.gitlab, { issueIid: 2 })).stage, 'documents_changed');
});

test('direct changes with recomputed hashes still need a matching manager merge', async () => {
  const { state, gitlab } = fixture();
  state.current = buildPlan(config, issue, { ...input, designMarkdown: input.designMarkdown + '\nNew design decision.' });
  assert.equal((await checkDevelopmentGate(config, gitlab, { issueIid: 2 })).stage, 'manager_approval_missing');
});

test('unrelated knowledge commits do not revoke a valid task design', async () => {
  const { state, gitlab } = fixture();
  state.issue.updated_at = '2026-12-02T10:00:00Z';
  assert.equal((await checkDevelopmentGate(config, gitlab, { issueIid: 2 })).readyForDevelopment, true);
  const gate = await checkDevelopmentGate(config, gitlab, { issueIid: 2, expectedDesignReference: `group/knowledge!9@${'c'.repeat(40)}` });
  assert.equal(gate.stage, 'design_reference_stale');
});

test('missing manager configuration and dispatch mismatch fail closed', async () => {
  const { gitlab } = fixture();
  assert.equal((await checkDevelopmentGate({ ...config, projectManagers: [] }, gitlab, { issueIid: 2 })).stage, 'manager_not_configured');
  assert.equal((await checkDevelopmentGate({ ...config, testDispatchMode: 'required' }, gitlab, { issueIid: 2 })).stage, 'dispatch_not_implemented');
});

test('code MR must have exactly one current design reference', () => {
  assert.equal(designReferenceFromMR({ description: 'DevRelay-Design: group/knowledge!10@abc' }), 'group/knowledge!10@abc');
  assert.equal(designReferenceFromMR({ description: 'DevRelay-Design: a\nDevRelay-Design: b' }), null);
  assert.equal(designReferenceFromMR({ description: 'No design reference' }), null);
});

test('drafting rejects credentials before any knowledge write', async () => {
  const { gitlab } = fixture();
  await assert.rejects(proposeTaskPlan(config, gitlab, { ...input, userPrompt: 'secret glpat-this-is-a-credential-example' }), /credential/);
});

test('drafting updates the existing open design MR instead of creating another one', async () => {
  const { gitlab } = fixture();
  const branch = 'devrelay-plan/issue-2-existing';
  const mr = { iid: 12, state: 'opened', source_branch: branch, web_url: 'http://gitlab/knowledge/mr/12' };
  gitlab.taskMergeRequests = async () => [mr];
  gitlab.updateMergeRequestTitle=async(_p,iid,title)=>{assert.equal(iid,mr.iid);mr.title=title;};
  let committed;
  gitlab.commitFiles = async (_project, data) => { committed = data; };
  gitlab.createMergeRequest = async () => assert.fail('An existing open review must be reused');
  const result = await proposeTaskPlan(config, gitlab, { ...input, designMarkdown: input.designMarkdown + '\nReview feedback addressed.' });
  assert.equal(result.mergeRequestIid, 12);
  assert.equal(committed.branch, branch);
  assert.equal(committed.startBranch, undefined);
  assert.ok(committed.actions.some(action => action.file_path.endsWith('/design.md')));
  assert.equal(result.readyForDevelopment, false);
});
