import { buildTestHandoff } from './workflow.mjs';
import { parseMRAssociations, assertFullSHA } from './associations.mjs';
import { requireMRReview } from './review.mjs';
import { validatePipelineArtifacts } from './artifacts.mjs';
import { sha256 } from './planning.mjs';

const active = new Map();
async function serialize(key, work) {
  const previous = active.get(key) ?? Promise.resolve();
  const task = previous.catch(() => {}).then(work);
  active.set(key, task);
  try { return await task; } finally { if (active.get(key) === task) active.delete(key); }
}

export async function createTestHandoff(config, gitlab, input) {
  const key = JSON.stringify([config.gitlabUrl, config.codeRepository, input.mergedCommitSha]);
  return serialize(key, () => createChangeRecord(config, gitlab, input));
}

async function createChangeRecord(config, gitlab, { issueIid, mergedCommitSha, mergeRequestIid, pipelineId, preview = false }) {
  assertFullSHA(mergedCommitSha);
  const [requests, project, { issue }] = await Promise.all([
    gitlab.mergedRequestsForSha(config.codeRepository, mergedCommitSha),
    gitlab.project(config.codeRepository), gitlab.getIssue(config.issueProject, issueIid)
  ]);
  const candidates = requests.filter(mr => mr.state === 'merged' && [mr.merge_commit_sha, mr.squash_commit_sha, mr.sha].includes(mergedCommitSha));
  let mr;
  if (mergeRequestIid) mr = candidates.find(item => item.iid === mergeRequestIid);
  else {
    const matches = candidates.filter(item => parseMRAssociations({ ...config, requireDesignApproval: !!config.requireDesignApproval, requireSelfTestRecord: !!config.requireSelfTestRecord }, item).entries.some(row => row.issueIid === issueIid));
    if (matches.length > 1) throw new Error('Multiple MRs match this SHA and issue; specify mergeRequestIid');
    mr = matches[0];
  }
  if (!mr) throw new Error('No merged MR matches this exact merge/squash SHA and issue');
  const associations = parseMRAssociations({ ...config, requireDesignApproval: !!config.requireDesignApproval, requireSelfTestRecord: !!config.requireSelfTestRecord }, mr);
  const entry = associations.entries.find(row => row.issueIid === issueIid);
  if (!entry) throw new Error('The MR is not associated with the requested issue');
  const marker = '<!-- devrelay-change:' + sha256(JSON.stringify([config.codeRepository, mr.iid, mergedCommitSha, config.issueProject, issueIid])) + ' -->';
  const oldMarker = '<!-- devrelay:' + config.codeRepository + ':' + mergedCommitSha + ':' + issueIid + ' -->';
  const snapshotMarker = `<!-- devrelay-association-snapshot:${mergedCommitSha} -->`;
  const associationHash = sha256(JSON.stringify(associations));
  let evidenceNote;
  if (associations.version === 1) {
    evidenceNote = (await gitlab.listMergeRequestNotes(config.codeRepository, mr.iid)).find(note => note.body?.includes(snapshotMarker));
    if (evidenceNote) {
      const block = evidenceNote.body.match(/```devrelay-change\s*\n([\s\S]*?)\n```/);
      if (!block || JSON.parse(block[1]).associationHash !== associationHash) throw new Error('Merged MR associations changed after the reviewed build was recorded');
    }
  }
  if (!preview) {
    const previous = (await gitlab.listIssueNotes(config.issueProject, issueIid)).find(note => note.body?.includes(marker) || (associations.version === 0 && note.body?.includes(oldMarker)));
    if (previous) return { reused: true, issue: issue.web_url, noteId: previous.id, commitSha: mergedCommitSha, mergeRequestIid: mr.iid, issueComplete: false, readyForTest: false };
  }
  if (issue.state !== 'opened') throw new Error(`Issue #${issueIid} is ${issue.state}; change recording needs an open issue`);
  if (!evidenceNote) await requireMRReview({ ...config, requireDesignApproval: !!config.requireDesignApproval, requireSelfTestRecord: !!config.requireSelfTestRecord }, gitlab, mr);
  const evidence = evidenceNote ? JSON.parse(evidenceNote.body.match(/```devrelay-change\s*\n([\s\S]*?)\n```/)[1]).evidence :
    await validatePipelineArtifacts(config, gitlab, { sha: mergedCommitSha, targetBranch: mr.target_branch, pipelineId });
  const reviewed = associations.version === 1 && !evidenceNote ? await gitlab.reviewedAssociations(config.codeRepository, mr, associationHash) : undefined;
  if (associations.version === 1 && !evidenceNote && !preview) {
    const safeEvidence = {
      pipeline: Object.fromEntries(['id', 'sha', 'ref', 'source', 'status', 'web_url'].map(key => [key, evidence.pipeline[key]])),
      jobs: evidence.jobs.map(job => ({ id: job.id, name: job.name, status: job.status, web_url: job.web_url, artifacts_file: job.artifacts_file })),
      testReport: { total_count: evidence.testReport?.total_count, test_suites: (evidence.testReport?.test_suites ?? []).map(suite => ({ name: suite.name, total_count: suite.total_count, failed_count: suite.failed_count, error_count: suite.error_count })) },
      artifactManifests: evidence.artifactManifests.map(({ job, manifest }) => ({ job: { id: job.id, web_url: job.web_url }, manifest: { schemaVersion: 1, commitSha: manifest.commitSha, images: manifest.images, documents: manifest.documents } })),
      includesImageDigest: evidence.includesImageDigest
    };
    const snapshot = { schemaVersion: 1, associationHash, associations, reviewed, codeRepository: config.codeRepository, mergeRequestIid: mr.iid, mergedCommitSha, evidence: safeEvidence };
    evidenceNote = await gitlab.createMergeRequestNote(config.codeRepository, mr.iid,
      `${snapshotMarker}\n## DevRelay 本次合并的共享构建证据\n\n同一镜像和流水线仅在此登记一次，各议题记录引用本条证据。关联清单在记录后不得修改。\n\n\`\`\`devrelay-change\n${JSON.stringify(snapshot, null, 2)}\n\`\`\``);
  }
  const handoff = buildTestHandoff({ project, issue, sha: mergedCommitSha, pipeline: evidence.pipeline, jobs: evidence.jobs, testReport: evidence.testReport, mergeRequest: mr, changedFiles: mr.changedFiles ?? [], artifactManifests: evidence.artifactManifests });
  const content = marker + '\n## DevRelay 本次变更记录（非议题完整交付）\n\n' +
    '- 本次范围：' + entry.scope + '\n- 本次覆盖验收项：' + (entry.acceptanceCriteria.join(', ') || '旧格式未逐项声明') +
    '\n- 本次代码 MR：!' + mr.iid + '\n- 议题是否完成：未判定；需单独汇总交付与人工验收。\n\n' +
    (associations.version === 1 ? `- 已审核设计：${entry.designReference}\n- 自测：${entry.completionReference}\n- 合并 SHA：${mergedCommitSha}\n- 共享构建证据：${evidenceNote ? mr.web_url + '#note_' + evidenceNote.id : '预览，尚未发布'}\n- 流水线：${evidence.pipeline.web_url}` : handoff.content.replace('## DevRelay test handoff', '### 本次构建与自测证据'));
  const result = { commitSha: mergedCommitSha, mergeRequestIid: mr.iid, issue: issue.web_url, pipeline: evidence.pipeline.web_url, includesImageDigest: evidence.includesImageDigest, readyForTest: false, issueComplete: false, kind: 'change-record' };
  if (preview) return { ...result, preview: true, content };
  const note = await gitlab.createIssueNote(config.issueProject, issueIid, content);
  return { ...result, noteId: note.id };
}
