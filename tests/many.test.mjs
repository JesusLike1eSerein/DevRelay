import test from 'node:test';
import assert from 'node:assert/strict';
import { formatMRAssociations, parseMRAssociations } from '../src/associations.mjs';
import { checkMRReview } from '../src/review.mjs';
import { createTestHandoff } from '../src/handoff.mjs';
import { createIssueDelivery, issueProgress } from '../src/delivery.mjs';

const config = { codeRepository: 'group/app', issueProject: 'group/app', knowledgeRepository: 'group/knowledge', requiredIssueFields: ['issue_open'], requireDesignApproval: false, requireSelfTestRecord: false, requireTestReport: true, requireArtifactManifest: true };
const first = 'a'.repeat(40), second = 'b'.repeat(40), final = 'f'.repeat(40);
const entry = (iid, criteria = ['AC-1']) => ({ issueProject: 'group/app', issueIid: iid, scope: `Implement declared criteria for issue ${iid}`, acceptanceCriteria: criteria, designReference: `group/knowledge!${iid}@${'d'.repeat(40)}`, completionReference: `group/knowledge!${iid + 10}@${'e'.repeat(40)}` });
const block = rows => formatMRAssociations(config, rows);

function fixture() {
  const issues = new Map([
    [3, { iid: 3, title: 'A', state: 'opened', web_url: 'http://gitlab/issues/3', description: '## 验收标准\n- AC-1: function\n- AC-2: HTTP and documentation' }],
    [4, { iid: 4, title: 'B', state: 'opened', web_url: 'http://gitlab/issues/4', description: '## 验收标准\n- AC-1: bytes' }]
  ]);
  const mrs = new Map([
    [1, { iid: 1, state: 'merged', sha: '1'.repeat(40), merge_commit_sha: first, target_branch: 'main', web_url: 'http://gitlab/mr/1', description: block([entry(3), entry(4)]) }],
    [2, { iid: 2, state: 'merged', sha: '2'.repeat(40), merge_commit_sha: second, target_branch: 'main', web_url: 'http://gitlab/mr/2', description: block([entry(3, ['AC-2'])]) }]
  ]);
  const issueNotes = new Map([[3, []], [4, []]]), mrNotes = new Map([[1, []], [2, []]]);
  const pipelines = new Map([[1, first], [2, second], [3, final]]);
  const gitlab = {
    getIssue: async (_project, iid) => ({ issue: issues.get(iid) }),
    project: async () => ({ id: 1, path_with_namespace: 'group/app' }),
    listProjectMergeRequests: async () => [...mrs.values()],
    mergeRequest: async (_project, iid) => mrs.get(iid),
    mergedRequestsForSha: async (_project, sha) => [...mrs.values()].filter(mr => mr.merge_commit_sha === sha),
    listPipelines: async (_project, sha) => [...pipelines].filter(([, s]) => s === sha).map(([id]) => ({ id, sha, ref: 'main', source: 'push' })),
    pipelineDetails: async (_project, id) => ({
      pipeline: { id, sha: pipelines.get(id), ref: 'main', source: 'push', status: 'success', web_url: 'http://gitlab/pipelines/' + id },
      jobs: [], testReport: { total_count: 2, failed_count: 0 }, artifactErrors: [],
      artifactManifests: [{ job: { id: 99, web_url: 'http://gitlab/jobs/99' }, manifest: { schemaVersion: 1, commitSha: pipelines.get(id), images: [{ reference: 'http://gitlab/artifact/image.tar', digest: 'sha256:' + 'c'.repeat(64) }] } }]
    }),
    reviewedAssociations: async (_project, _mr, hash) => ({ associationHash: hash, pipelineId: 7 }),
    isCommitAncestor: async (_project, ancestor, descendant) => ancestor === descendant || (descendant === final && [first, second].includes(ancestor)) || (ancestor === first && descendant === second),
    listIssueNotes: async (_project, iid) => issueNotes.get(iid),
    createIssueNote: async (_project, iid, body) => { const note = { id: issueNotes.get(iid).length + 100, body }; issueNotes.get(iid).push(note); return note; },
    listMergeRequestNotes: async (_project, iid) => mrNotes.get(iid),
    createMergeRequestNote: async (_project, iid, body) => { const note = { id: mrNotes.get(iid).length + 500, body }; mrNotes.get(iid).push(note); return note; }
  };
  return { gitlab, issues, mrs, issueNotes, mrNotes };
}

test('new association format keeps design, self-test and scope per issue', () => {
  const parsed = parseMRAssociations(config, { description: block([entry(3), entry(4)]) });
  assert.equal(parsed.entries.length, 2);
  assert.notEqual(parsed.entries[0].designReference, parsed.entries[1].designReference);
  assert.notEqual(parsed.entries[0].completionReference, parsed.entries[1].completionReference);
  assert.throws(() => parseMRAssociations(config, { description: 'DevRelay-Issue: group/app#3\nDevRelay-Issue: group/app#4' }), /per-issue/);
  assert.throws(() => parseMRAssociations(config, { description: block([entry(3)]) + '\nDevRelay-Issue: group/app#3' }), /mix/);
});

test('ambiguous, duplicate and foreign associations fail closed', () => {
  assert.throws(() => block([entry(3), entry(3)]), /Duplicate/);
  assert.throws(() => block([{ ...entry(3), issueProject: 'other/project' }]), /foreign/);
  assert.throws(() => parseMRAssociations(config, { description: '```devrelay-links\nnot-json\n```' }), /invalid JSON/);
  assert.throws(() => parseMRAssociations(config, { description: '```devrelay-links\n{}' }), /well-formed/);
  assert.throws(() => block([{ ...entry(3), acceptanceCriteria: ['AC-1', 'AC-1'] }]), /unique/);
});

test('one blocked issue blocks the entire MR before any notifications', async () => {
  const f = fixture(); f.issues.get(4).state = 'closed';
  const result = await checkMRReview(config, f.gitlab, f.mrs.get(1));
  assert.equal(result.readyForReview, false);
  assert.equal(result.issues[0].readyForReview, true);
  assert.equal(result.issues[1].readyForReview, false);
  await assert.rejects(createTestHandoff(config, f.gitlab, { issueIid: 3, mergeRequestIid: 1, mergedCommitSha: first }), /Issue #4/);
  assert.equal(f.issueNotes.get(3).length, 0);
  assert.equal(f.mrNotes.get(1).length, 0);
});

test('one MR creates two partial records and shares one immutable build snapshot', async () => {
  const f = fixture();
  const calls = await Promise.all([3, 4].map(issueIid => createTestHandoff(config, f.gitlab, { issueIid, mergeRequestIid: 1, mergedCommitSha: first })));
  assert.ok(calls.every(result => result.issueComplete === false && result.readyForTest === false));
  assert.equal(f.mrNotes.get(1).length, 1);
  assert.equal(f.issueNotes.get(3).length, 1);
  assert.equal(f.issueNotes.get(4).length, 1);
  assert.match(f.issueNotes.get(3)[0].body, /共享构建证据/);
  await createTestHandoff(config, f.gitlab, { issueIid: 3, mergedCommitSha: first });
  assert.equal(f.issueNotes.get(3).length, 1);
  f.mrs.get(1).description = block([{ ...entry(3), scope: 'Modified after the reviewed build' }, entry(4)]);
  await assert.rejects(createTestHandoff(config, f.gitlab, { issueIid: 4, mergedCommitSha: first }), /associations changed/);
});

test('one issue waits for all acceptance criteria and open MRs', async () => {
  const f = fixture(); f.mrs.delete(2);
  const progress = await issueProgress(config, f.gitlab, 3);
  assert.deepEqual(progress.missingCriteria, ['AC-2']);
  assert.equal(progress.issueComplete, false);
  await assert.rejects(createIssueDelivery(config, f.gitlab, { issueIid: 3, deliveryId: 'batch1', mergeRequestIids: [1], finalCommitSha: first }), /AC-2/);
  const g = fixture(); g.mrs.get(2).state = 'opened';
  await assert.rejects(createIssueDelivery(config, g.gitlab, { issueIid: 3, deliveryId: 'batch1', mergeRequestIids: [1], finalCommitSha: first }), /open related MRs/);
});

test('aggregate delivery requires every merge to be contained in the final successful build', async () => {
  const f = fixture();
  await assert.rejects(createIssueDelivery(config, f.gitlab, { issueIid: 3, deliveryId: 'batch1', mergeRequestIids: [1], finalCommitSha: final }), /omits/);
  await assert.rejects(createIssueDelivery(config, f.gitlab, { issueIid: 3, deliveryId: 'batch1', mergeRequestIids: [1, 2], finalCommitSha: first }), /does not contain/);
  const preview = await createIssueDelivery(config, f.gitlab, { issueIid: 3, deliveryId: 'batch1', mergeRequestIids: [1, 2], finalCommitSha: final });
  assert.equal(preview.readyForTest, true);
  assert.equal(preview.snapshot.images.length, 1);
  assert.equal(preview.snapshot.changes.length, 2);
  assert.equal(f.issueNotes.get(3).length, 0);
});

test('frozen delivery IDs deduplicate retries and cannot be silently reused for another version', async () => {
  const f = fixture();
  const args = { issueIid: 3, deliveryId: 'batch1', mergeRequestIids: [1, 2], finalCommitSha: final, preview: false };
  const firstDelivery = await createIssueDelivery(config, f.gitlab, args);
  assert.equal(firstDelivery.readyForTest, true);
  assert.equal(firstDelivery.issueComplete, false);
  const retry = await createIssueDelivery(config, f.gitlab, args);
  assert.equal(retry.reused, true);
  assert.equal(f.issueNotes.get(3).length, 1);
  await assert.rejects(createIssueDelivery(config, f.gitlab, { ...args, finalCommitSha: second }), /frozen/);
});
