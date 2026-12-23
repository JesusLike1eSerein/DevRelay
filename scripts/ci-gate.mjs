import {enabled,mainRelease} from '../src/flow-policy.mjs';
import { releaseGate, readBlock } from '../src/cloud-flow.mjs';
import { branchPolicy } from '../src/branch-policy.mjs';
import { validatePipelineCandidate } from '../src/iterative.mjs';
import { loadConfig, getGitLabToken } from '../src/config.mjs';
import { GitLabClient } from '../src/gitlab.mjs';
import { requireMRReview } from '../src/review.mjs';
import { parseMRAssociations } from '../src/associations.mjs';
import { sha256 } from '../src/planning.mjs';
import fs from 'node:fs/promises';

try {
  const config = await loadConfig();
  const iid = Number(process.env.CI_MERGE_REQUEST_IID);
  if (!Number.isSafeInteger(iid) || iid <= 0) throw new Error('CI_MERGE_REQUEST_IID is required; run this gate in a GitLab merge-request pipeline.');
  const codeApi = new GitLabClient({ baseUrl: config.gitlabUrl, token: process.env.DEVRELAY_CODE_READ_TOKEN || getGitLabToken() });
  const knowledgeApi = new GitLabClient({ baseUrl: config.gitlabUrl, token: process.env.DEVRELAY_KNOWLEDGE_READ_TOKEN || getGitLabToken() });
  const issueApi = new GitLabClient({ baseUrl: config.gitlabUrl, token: process.env.DEVRELAY_ISSUE_READ_TOKEN || process.env.DEVRELAY_CODE_READ_TOKEN || getGitLabToken() });
  const methods = ['project', 'getIssue', 'taskMergeRequests', 'branch', 'getRawFile', 'mergeRequest', 'isCommitAncestor', 'listIssueNotes', 'listProjectMergeRequests', 'listMergeRequestNotes', 'request', 'projectPath'];
  const gitlab = Object.fromEntries(methods.map(method => [method, (project, ...args) =>
    (project === config.knowledgeRepository ? knowledgeApi : project === config.issueProject && config.issueProject !== config.codeRepository ? issueApi : codeApi)[method](project, ...args)]));
  const mr = await gitlab.mergeRequest(config.codeRepository, iid);
  if(config.workflowVersion===2 && mr.source_branch?.startsWith('devrelay-onboarding/') && mr.target_branch===config.integrationBranch){
    if(!config.projectManagers.includes(mr.author?.username))throw new Error('Onboarding MR must be authored by a configured manager');
    validatePipelineCandidate(config,mr,process.env);
    const project=await codeApi.project(config.codeRepository);
    const changes=await codeApi.request('GET',codeApi.projectPath(project,'/merge_requests/'+iid+'/changes'));
    if(changes.overflow||!changes.changes?.length||changes.changes.some(c=>![c.old_path,c.new_path].every(p=>p==='.gitlab-ci.yml'||p==='AGENTS.md'||p.startsWith('ci/devrelay/')||p.startsWith('.devrelay/')&&!/(^|\/)(\.env|project\.json|\.runtime)(\/|$)/.test(p))))throw new Error('Onboarding exception only permits non-secret workflow installation files');
    console.log('Verified manager-authored infrastructure-only onboarding; business code is excluded.');
    await fs.writeFile('devrelay-review.json',JSON.stringify({schemaVersion:3,kind:'onboarding',codeRepository:config.codeRepository,mergeRequestIid:iid,codeCommitSha:mr.sha}));
    process.exit(0);
  }
  validatePipelineCandidate(config, mr, process.env);
  let review;
  const policy=branchPolicy(config,await gitlab.project(config.codeRepository));
  if(config.workflowVersion===2 && !mainRelease(config)&& config.releaseBranch && mr.target_branch===policy.release){
    await releaseGate(config,codeApi,mr);
    await fs.writeFile('devrelay-review.json',JSON.stringify({schemaVersion:3,kind:'release',codeRepository:config.codeRepository,mergeRequestIid:iid,codeCommitSha:mr.sha}));
    console.log('Verified tested release candidate. Project manager must merge it.');
    process.exit(0);
  }
  review = await requireMRReview(config, gitlab, mr);
  if (config.workflowVersion === 2) {
    const refreshed = await gitlab.mergeRequest(config.codeRepository, iid);
    if (refreshed.sha !== mr.sha || refreshed.target_branch !== mr.target_branch || sha256(JSON.stringify(parseMRAssociations(config, refreshed))) !== sha256(JSON.stringify(parseMRAssociations(config, mr)))) throw new Error('MR candidate or declared scope changed during review; retry.');
  }
  const associations = parseMRAssociations(config, mr);
  await fs.writeFile('devrelay-review.json', JSON.stringify({ schemaVersion: 1, codeRepository: config.codeRepository, mergeRequestIid: iid, codeCommitSha: mr.sha, associationHash: sha256(JSON.stringify(associations)) }, null, 2) + '\n');
  for (const row of review.issues) console.log(`Issue #${row.issueIid}: ready; scope: ${row.scope}; criteria: ${row.acceptanceCriteria.join(', ') || 'legacy'}`);
  console.log('DevRelay issue gate passed.');
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
