import { timingSafeEqual } from 'node:crypto';
import { createTestHandoff } from './handoff.mjs';
import { parseMRAssociations } from './associations.mjs';

function secretsMatch(expected, received) {
  if (!expected || !received) return false;
  const a = Buffer.from(expected);
  const b = Buffer.from(received);
  return a.length === b.length && timingSafeEqual(a, b);
}

export async function handleGitLabWebhook(config, gitlab, { secret, receivedSecret, eventName, payload }) {
  if (!secretsMatch(secret, receivedSecret)) {
    const error = new Error('Invalid GitLab webhook token.');
    error.status = 401;
    throw error;
  }

  const codeProject = await gitlab.project(config.codeRepository);
  if (payload.project?.id !== codeProject.id || payload.project?.path_with_namespace !== codeProject.path_with_namespace) {
    const error = new Error('Webhook project does not match the configured code repository.');
    error.status = 403;
    throw error;
  }

  if (eventName === 'Merge Request Hook') {
    const attributes = payload.object_attributes ?? {};
    if (attributes.state !== 'merged' && attributes.action !== 'merge') return { accepted: true, ignored: 'merge_request_not_merged' };
    return { accepted: true, waitingForPipeline: true, sha: attributes.merge_commit_sha ?? attributes.squash_commit_sha ?? null };
  }

  if (eventName !== 'Pipeline Hook') return { accepted: true, ignored: 'unsupported_event' };
  const pipeline = payload.object_attributes ?? {};
  if (pipeline.status !== 'success' || pipeline.source === 'merge_request_event') {
    return { accepted: true, ignored: 'pipeline_not_successful_post_merge' };
  }
  if (!/^[a-f0-9]{40}([a-f0-9]{24})?$/i.test(pipeline.sha ?? '')) return { accepted: true, ignored: 'missing_full_commit_sha' };

  const mergeRequests = await gitlab.mergedRequestsForSha(config.codeRepository, pipeline.sha);
  const handoffs = [];
  for (const mr of mergeRequests) {
    if (mr.state !== 'merged' || mr.target_branch !== pipeline.ref) continue;
    const associations = parseMRAssociations({ ...config, requireDesignApproval: !!config.requireDesignApproval, requireSelfTestRecord: !!config.requireSelfTestRecord }, mr);
    // New maps are validated as a whole before any issue is notified. Retries
    // reuse the immutable MR snapshot inside createTestHandoff.
    for (const { issueIid } of associations.entries) {
      handoffs.push(await createTestHandoff(config, gitlab, {
        issueIid,
        mergeRequestIid: mr.iid,
        mergedCommitSha: pipeline.sha,
        pipelineId: pipeline.id,
        preview: false
      }));
    }
  }
  return { accepted: true, sha: pipeline.sha, handoffs };
}
