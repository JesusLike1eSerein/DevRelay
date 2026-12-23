import { assertFullSHA, issueCriterionIds, parseMRAssociations } from './associations.mjs';
import { checkAssociationReview } from './review.mjs';
import { issueFingerprint, sha256 } from './planning.mjs';
import { checkIssueReadiness } from './workflow.mjs';
import { validatePipelineArtifacts } from './artifacts.mjs';

const operations = new Map();
async function serialized(key, run) {
  // A failed call is propagated to its caller, but does not poison later retries.
  const previous = operations.get(key) ?? Promise.resolve();
  const current = previous.catch(() => undefined).then(run);
  operations.set(key, current);
  try { return await current; } finally { if (operations.get(key) === current) operations.delete(key); }
}

export async function issueProgress(config, gitlab, issueIid) {
  const { issue } = await gitlab.getIssue(config.issueProject, issueIid);
  const all = await gitlab.listProjectMergeRequests(config.codeRepository);
  const changes = [];
  for (const mr of all) {
    if (!/DevRelay-Issue:|```devrelay-links/i.test(mr.description ?? '')) continue;
    const associations = parseMRAssociations(config, mr);
    const entry = associations.entries.find(row => row.issueIid === issueIid);
    if (entry) changes.push({ mr, entry, version: associations.version });
  }
  const criteria = issueCriterionIds(issue);
  const covered = [...new Set(changes.filter(item => item.mr.state === 'merged').flatMap(item => item.entry.acceptanceCriteria))].sort();
  return {
    issue, criteria, coveredCriteriaClaimedByMergedMRs: covered,
    missingCriteria: criteria.filter(id => !covered.includes(id)),
    openMRs: changes.filter(item => item.mr.state === 'opened').map(item => ({ iid: item.mr.iid, url: item.mr.web_url })),
    changes, issueComplete: false, humanTestingPassed: false
  };
}

function readDelivery(note) {
  const block = note.body?.match(/```devrelay-delivery\s*\n([\s\S]*?)\n```/);
  if (!block) throw new Error('A delivery marker exists without a readable immutable manifest');
  return JSON.parse(block[1]);
}

export async function createIssueDelivery(config, gitlab, input) {
  return serialized(JSON.stringify([config.gitlabUrl, config.codeRepository, config.issueProject, input.issueIid, input.deliveryId]), () => publishDelivery(config, gitlab, input));
}

async function publishDelivery(config, gitlab, { issueIid, deliveryId, mergeRequestIids, finalCommitSha, preview = true }) {
  assertFullSHA(finalCommitSha);
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(deliveryId)) throw new Error('deliveryId must be a stable 1..64 character identifier');
  if (!Array.isArray(mergeRequestIids) || !mergeRequestIids.length || mergeRequestIids.length > 100 || mergeRequestIids.some(id => !Number.isSafeInteger(id) || id < 1) || new Set(mergeRequestIids).size !== mergeRequestIids.length) throw new Error('Provide a unique, explicit list of all included MR IIDs');
  const ids = [...mergeRequestIids].sort((a, b) => a - b);
  const marker = '<!-- devrelay-delivery:' + sha256(JSON.stringify([config.codeRepository, config.issueProject, issueIid, deliveryId])) + ' -->';
  const notes = await gitlab.listIssueNotes(config.issueProject, issueIid);
  const prior = notes.find(note => note.body?.includes(marker));
  if (prior) {
    const frozen = readDelivery(prior);
    if (frozen.finalCommitSha !== finalCommitSha || JSON.stringify(frozen.changes.map(row => row.mergeRequestIid).sort((a, b) => a - b)) !== JSON.stringify(ids)) throw new Error('This deliveryId is frozen with another version or MR set; create a new deliveryId');
    return { reused: true, historicalSnapshot: true, noteId: prior.id, deliveryId, finalCommitSha, issueComplete: false, humanTestingPassed: false };
  }
  const progress = await issueProgress(config, gitlab, issueIid);
  const readiness = checkIssueReadiness(progress.issue, config.requiredIssueFields);
  if (!readiness.ready) throw new Error(`Issue is not ready: ${readiness.missing.join(', ')}`);
  if (!progress.criteria.length) throw new Error('Formal delivery requires stable AC-<number> IDs on the issue acceptance criteria');
  if (progress.openMRs.length) throw new Error('The issue still has open related MRs: ' + progress.openMRs.map(mr => '!' + mr.iid).join(', '));
  if (progress.missingCriteria.length) throw new Error('The merged changes do not cover: ' + progress.missingCriteria.join(', '));
  const merged = progress.changes.filter(item => item.mr.state === 'merged');
  if (JSON.stringify(merged.map(item => item.mr.iid).sort((a, b) => a - b)) !== JSON.stringify(ids)) throw new Error('The requested delivery omits or invents a related merged MR');
  const branches = new Set(merged.map(item => item.mr.target_branch));
  if (branches.size !== 1) throw new Error('A delivery must use a single target branch; do not mix release lines');
  const snapshots = [];
  for (const item of merged) {
    if (item.version !== 1) throw new Error('Legacy MR coverage is unknown; it cannot silently count as formal AC coverage');
    const mr = await gitlab.mergeRequest(config.codeRepository, item.mr.iid);
    const current = parseMRAssociations(config, mr).entries.find(row => row.issueIid === issueIid);
    if (mr.state !== 'merged' || !current) throw new Error('A related MR changed while delivery was being prepared');
    await gitlab.reviewedAssociations(config.codeRepository, mr, sha256(JSON.stringify(parseMRAssociations(config, mr))));
    await checkAssociationReview(config, gitlab, mr, current, 1);
    const mergedSha = mr.merge_commit_sha ?? mr.squash_commit_sha ?? mr.sha;
    if (!await gitlab.isCommitAncestor(config.codeRepository, mergedSha, finalCommitSha)) throw new Error(`Final build ${finalCommitSha} does not contain merged MR !${mr.iid}`);
    snapshots.push({ mergeRequestIid: mr.iid, url: mr.web_url, mergedCommitSha: mergedSha, sourceCommitSha: mr.sha, ...current });
  }
  const verifiedCoverage = new Set(snapshots.flatMap(row => row.acceptanceCriteria));
  if (progress.criteria.some(id => !verifiedCoverage.has(id))) throw new Error('Acceptance coverage changed while delivery was being validated');
  const evidence = await validatePipelineArtifacts(config, gitlab, { sha: finalCommitSha, targetBranch: [...branches][0] });
  const images = [...new Map(evidence.artifactManifests.flatMap(({ manifest }) => manifest.images ?? []).map(image => [`${image.reference}@${image.digest}`, image])).values()];
  const snapshot = {
    schemaVersion: 1, deliveryId, issueProject: config.issueProject, issueIid, sourceIssueHash: issueFingerprint(progress.issue),
    codeRepository: config.codeRepository, finalCommitSha, targetBranch: [...branches][0],
    criteria: progress.criteria, changes: snapshots.sort((a, b) => a.mergeRequestIid - b.mergeRequestIid),
    pipeline: { id: evidence.pipeline.id, url: evidence.pipeline.web_url }, images,
    humanTestingPassed: false
  };
  const content = [marker, '## DevRelay 议题汇总交付单', '',
    '- 交付批次：' + deliveryId, '- 议题：' + progress.issue.web_url,
    '- 最终构建 SHA：' + finalCommitSha, '- 最终流水线：' + evidence.pipeline.web_url,
    '- 已合并 MR：' + snapshots.map(row => '!' + row.mergeRequestIid).join(', '),
    '- 覆盖验收项：' + progress.criteria.join(', '), '- 需求是否验收完成：否，由测试负责人执行人工验收。', '',
    '### 各 MR 本次范围', ...snapshots.map(row => `- !${row.mergeRequestIid}：${row.scope}；${row.acceptanceCriteria.join(', ')}`), '',
    '### 共享的最终产物', ...images.map(image => `- ${image.reference} @ ${image.digest}`), '',
    '### 冻结交付清单', '```devrelay-delivery', JSON.stringify(snapshot, null, 2), '```'
  ].join('\n');
  if (preview) return { preview: true, readyForTest: true, issueComplete: false, snapshot, content };
  // Re-check references before writing. The immutable record always names the exact selected SHA.
  const refreshed = await issueProgress(config, gitlab, issueIid);
  const identity = row => JSON.stringify({ issueProject: row.issueProject, issueIid: row.issueIid, scope: row.scope, acceptanceCriteria: row.acceptanceCriteria, designReference: row.designReference, completionReference: row.completionReference });
  if (issueFingerprint(refreshed.issue) !== snapshot.sourceIssueHash || refreshed.openMRs.length ||
      JSON.stringify(refreshed.changes.filter(x => x.mr.state === 'merged').map(x => x.mr.iid).sort((a, b) => a - b)) !== JSON.stringify(ids) ||
      snapshots.some(row => identity(row) !== identity(refreshed.changes.find(change => change.mr.iid === row.mergeRequestIid).entry))) throw new Error('Issue scope changed during delivery validation; retry the preview');
  const note = await gitlab.createIssueNote(config.issueProject, issueIid, content);
  return { deliveryId, noteId: note.id, finalCommitSha, readyForTest: true, issueComplete: false, humanTestingPassed: false };
}
