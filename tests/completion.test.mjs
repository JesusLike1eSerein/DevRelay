import test from 'node:test';
import assert from 'node:assert/strict';
import { checkCompletionGate, completionReferenceFromMR } from '../src/completion.mjs';
import { sha256 } from '../src/planning.mjs';

const codeSha = 'c'.repeat(40);
const documentSha = 'd'.repeat(40);
const designReference = `group/knowledge!3@${'a'.repeat(40)}`;
const config = { codeRepository: 'group/app', issueProject: 'group/app', knowledgeRepository: 'group/knowledge', knowledgePath: 'projects/app', requireSelfTestRecord: true };
const reference = `group/knowledge!4@${documentSha}`;

function fixture() {
  const state = {
    text: '# Actual self-tests\nnode --test: 9 passed, 0 failed.\n',
    review: { iid: 4, state: 'opened', target_branch: 'main', sha: documentSha, description: 'DevRelay-Self-Test: group/app#2' },
    record: {
      schemaVersion: 1, issueProject: 'group/app', issueIid: 2, codeRepository: 'group/app', codeCommitSha: codeSha,
      designReference, tests: [{ command: 'node --test', passed: 9, failed: 0 }],
      knowledgeMergeRequestIids: [], knowledgeAssessment: 'Existing knowledge and skills cover this small change; no reusable new constraint was discovered.'
    }
  };
  state.record.selfTestHash = sha256(state.text);
  const gitlab = {
    project: async () => ({ default_branch: 'main' }),
    mergeRequest: async (_project, iid) => iid === 4 ? state.review : { state: 'opened', labels: [], description: '' },
    getRawFile: async (_project, file) => file.endsWith('completion.json') ? JSON.stringify(state.record) : state.text,
    getIssue: async () => ({ issue: { web_url: 'http://gitlab/group/app/-/issues/2' } })
  };
  return { state, gitlab };
}
const args = { issueIid: 2, codeCommitSha: codeSha, completionReference: reference, designReference };

test('a version-bound self-test record allows code review but never claims human testing passed', async () => {
  const { gitlab } = fixture();
  const result = await checkCompletionGate(config, gitlab, args);
  assert.equal(result.readyForReview, true);
  assert.equal(result.reviewState, 'opened');
  assert.equal(result.humanTestingPassed, false);
});

test('self-test evidence for another code commit or design does not pass', async () => {
  const { gitlab } = fixture();
  assert.equal((await checkCompletionGate(config, gitlab, { ...args, codeCommitSha: 'f'.repeat(40) })).readyForReview, false);
  assert.equal((await checkCompletionGate(config, gitlab, { ...args, designReference: 'other-design' })).readyForReview, false);
  assert.equal((await checkCompletionGate(config, gitlab, { ...args, acceptanceCriteria: ['AC-1'] })).readyForReview, false);
});

test('changed, closed and wrong-task self-test reviews are rejected', async () => {
  const f = fixture(); f.state.review.sha = 'e'.repeat(40);
  assert.equal((await checkCompletionGate(config, f.gitlab, args)).readyForReview, false);
  const g = fixture(); g.state.review.state = 'closed';
  assert.equal((await checkCompletionGate(config, g.gitlab, args)).readyForReview, false);
  const h = fixture(); h.state.review.description = 'DevRelay-Self-Test: group/app#3';
  assert.equal((await checkCompletionGate(config, h.gitlab, args)).readyForReview, false);
});

test('failed or empty tests and tampered report contents cannot pass', async () => {
  const f = fixture(); f.state.record.tests[0].failed = 1;
  assert.equal((await checkCompletionGate(config, f.gitlab, args)).readyForReview, false);
  const g = fixture(); g.state.record.tests = [];
  assert.equal((await checkCompletionGate(config, g.gitlab, args)).readyForReview, false);
  const h = fixture(); h.state.text += 'Untracked result edit';
  assert.equal((await checkCompletionGate(config, h.gitlab, args)).readyForReview, false);
});

test('knowledge and Skill assessment cannot be omitted or replaced with an unrelated MR', async () => {
  const f = fixture(); f.state.record.knowledgeAssessment = '';
  await assert.rejects(checkCompletionGate(config, f.gitlab, args), /knowledge\/Skill MR references/);
  const g = fixture(); g.state.record.knowledgeMergeRequestIids = [99];
  await assert.rejects(checkCompletionGate(config, g.gitlab, args), /not a knowledge proposal/);
});

test('MR completion reference must be unique and point to the configured project', async () => {
  assert.equal(completionReferenceFromMR({ description: `DevRelay-Completion: ${reference}` }), reference);
  assert.equal(completionReferenceFromMR({ description: 'DevRelay-Completion: a\nDevRelay-Completion: b' }), null);
  const { gitlab } = fixture();
  assert.equal((await checkCompletionGate(config, gitlab, { ...args, completionReference: 'other/project!4@' + documentSha })).readyForReview, false);
});
