import {mainRelease} from './flow-policy.mjs';
export function branchPolicy(config, project = {}) {
  if (config.workflowVersion === 2 && (!config.integrationBranch || !config.releaseBranch || (mainRelease(config)?config.integrationBranch!==config.releaseBranch:config.integrationBranch===config.releaseBranch))) {
    throw new Error('Workflow v2 requires explicit, distinct integrationBranch and releaseBranch; feature delivery cannot fall back to main or the default branch.');
  }
  const integration = config.integrationBranch ?? project.default_branch;
  const release = config.releaseBranch ?? project.default_branch;
  if (!integration || !release) throw new Error('Configure integrationBranch and releaseBranch');
  // Legacy autoMergeTesting settings never bypass online human review.
  return { integration, release, autoMerge: false, releaseMode:mainRelease(config)?'gitlab-release':'branch-promotion' };
}
export function validateBranchName(value) {
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_./-]*$/.test(value) && !value.includes('..') && !value.includes('//') && !value.endsWith('/') && !value.endsWith('.lock');
}
