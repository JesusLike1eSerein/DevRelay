import {classifyTask,taskPolicy,verifyLightScope} from './task-routing.mjs';
import {workIdentity,workInput,resolveWork} from './work-item.mjs';
export {workIdentity} from './work-item.mjs';
import {issueBranch,issueTitle,refreshReviewTitle} from './work-names.mjs';
import {enabled,flowPolicy,policyDigest,assertNode,workflowActive,disabledWorkflow} from './flow-policy.mjs';
import { branchPolicy } from './branch-policy.mjs';
import {issueTestCases,makeTestPlan,caseDigest,validateSelfTestReport,renderSelfTest} from './case-plan.mjs';
import {readCaseSelfTest} from './case-evidence.mjs';
import { createHash } from 'node:crypto';
import { checkIssueReadiness } from './workflow.mjs';
import { assertFullSHA, issueCriterionIds, parseMRAssociations } from './associations.mjs';
import { validatePipelineArtifacts } from './artifacts.mjs';
import { withKnowledgeIndex } from './knowledge-index.mjs';
import { knowledgeRedirects } from './knowledge-scopes.mjs';

const fence = String.fromCharCode(96).repeat(3);
export const digest = value => createHash('sha256').update(typeof value === 'string' ? value : JSON.stringify(value)).digest('hex');
const json = value => JSON.stringify(value, null, 2) + '\n';
const locks = new Map();
async function serial(key, fn) {
  const previous = locks.get(key) ?? Promise.resolve();
  const current = previous.catch(() => {}).then(fn);
  locks.set(key, current);
  try { return await current; } finally { if (locks.get(key) === current) locks.delete(key); }
}
function sections(description) {
  const result = [];
  for (const line of (description ?? '').split(/\r?\n/)) {
    const heading = line.match(/^#{1,6}\s+(.+?)\s*[:：]?\s*$/);
    if (heading) result.push({ heading: heading[1].trim().toLowerCase(), lines: [] });
    else { if (!result.length) result.push({ heading: '', lines: [] }); result.at(-1).lines.push(line.trimEnd()); }
  }
  return result;
}
export function requirementDigest(issue, criteria) {
  const admin = /^(测试负责人|test owner|qa owner|测试环境与数据|测试环境|test environment|test data and environment|预计完成时间|expected completion date|开发负责人|开发进度|当前进度|进度记录)$/i;
  const relevant = sections(issue.description).filter(s => !admin.test(s.heading)).map(s => {
    if (!/^(验收标准|验收条件|acceptance criteria)$/i.test(s.heading) || !criteria?.length) return s;
    const groups = []; const common = []; let group;
    for (const line of s.lines) {
      const id = line.match(/\bAC-[1-9]\d*\b/)?.[0];
      if (id) { group = { id, lines: [] }; groups.push(group); }
      if (group) group.lines.push(line); else common.push(line);
    }
    if (new Set(groups.map(g => g.id)).size !== groups.length) throw new Error('Duplicate acceptance criterion definitions');
    if (criteria.some(id => !groups.some(g => g.id === id))) throw new Error('Selected acceptance criterion has no readable definition');
    return { heading: s.heading, lines: [...common, ...groups.filter(g => criteria.includes(g.id)).flatMap(g => g.lines)] };
  });
  return digest({ title: issue.title.trim(), sections: relevant });
}
export function readinessFor(config, issue, stage = 'design') {
  if(!enabled(config,'issue'))return{ready:true,missing:[],skipped:true,reason:'issue node disabled'};
  const fields = stage === 'design' ? ['issue_open', 'triaged', 'requirements', 'developer', 'acceptance_criteria'] : config.requiredIssueFields;
  return checkIssueReadiness(issue, fields);
}
export function knowledgePath(config, file) {
  const prefix = config.knowledgePath ? config.knowledgePath + '/' : '';
  if (typeof file !== 'string' || !file.startsWith(prefix) || file.startsWith('/') || file.includes('\\') || file.split('/').some(p => !p || p === '.' || p === '..') || /(^|\/)(tasks|archive|drafts|proposals)\//i.test(file) || !/\.mdx?$/i.test(file)) throw new Error('Knowledge path must be an active Markdown file inside knowledgePath');
  return file;
}
function credentials(text, api) {
  if ((api.token?.length >= 16 && text.includes(api.token)) || /(?:glpat-|glft-|sk-proj-)[a-zA-Z0-9_.-]{10,}/.test(text)) throw new Error('Artifact appears to contain credentials');
}
async function optionalFile(api, config, file, ref) {
  try { return await api.getRawFile(config.knowledgeRepository, file, ref); } catch (e) { if (e.status === 404) return null; throw e; }
}
async function head(config, api) {
  const project = await api.project(config.knowledgeRepository);
  if (project.empty_repo || !project.default_branch) throw new Error('Initialize the knowledge repository first');
  const branch = await api.branch(config.knowledgeRepository, project.default_branch);
  return { branch: project.default_branch, sha: branch.commit.id };
}
function parseReference(config, ref) {
  const prefix = config.knowledgeRepository + '!';
  if (!ref?.startsWith(prefix)) throw new Error('Reference belongs to the wrong knowledge repository');
  const match = ref.slice(prefix.length).match(/^(\d+)@([a-f0-9]{40}(?:[a-f0-9]{24})?)$/i);
  if (!match) throw new Error('Reference must contain MR IID and full commit SHA');
  return { iid: Number(match[1]), sha: match[2] };
}
async function readReference(config, api, ref, file, kind, key, merged = false) {
  const parsed = parseReference(config, ref);
  const mr = await api.mergeRequest(config.knowledgeRepository, parsed.iid);
  const project = await api.project(config.knowledgeRepository);
  const marker = 'DevRelay-V2-' + kind + ': ' + key;
  if (!['opened', 'merged'].includes(mr.state) || (merged && mr.state !== 'merged') || mr.target_branch !== project.default_branch || !(mr.description ?? '').split(/\r?\n/).includes(marker)) throw new Error('Missing, closed, unmerged or wrong-work ' + kind + ' MR');
  const allowed = [mr.sha, mr.merge_commit_sha, mr.squash_commit_sha].filter(Boolean);
  if (!allowed.includes(parsed.sha)) throw new Error(kind + ' reference is stale');
  const raw = await api.getRawFile(config.knowledgeRepository, file, parsed.sha);
  if (merged) await verifyPublished(config,api,mr,file,raw);
  return { mr, sha: parsed.sha, data: JSON.parse(raw), raw };
}
async function verifyPublished(config,api,mr,file,raw) {
  const published = mr.merge_commit_sha ?? mr.squash_commit_sha ?? mr.sha;
  if (!await api.isCommitAncestor(config.knowledgeRepository, published, (await head(config, api)).sha)) throw new Error('Knowledge reference is not published on the approved branch');
  if (raw !== await api.getRawFile(config.knowledgeRepository, file, published)) throw new Error('Published artifact differs from the referenced source');
}
async function writeReview(config, api, { identity, issue, kind, files, title, description = '', suffix = '', reviewers = [], route, scope, expectedTargetSha }) {
  credentials(title,api);
  const marker = 'DevRelay-V2-' + kind + ': ' + identity.key;
  return serial(config.knowledgeRepository + '/' + marker + suffix, async () => {
    const target = await head(config, api);
    if (expectedTargetSha && target.sha !== expectedTargetSha) throw new Error('Knowledge base moved during preparation; reload before retrying');
    const prefix = issueBranch(kind.toLowerCase(),issue,{key:identity.key});
    const existing = (await api.taskMergeRequests(config.knowledgeRepository, marker)).filter(m => !suffix || m.source_branch.endsWith('/' + suffix));
    let mr = existing.find(m => m.state === 'opened');
    if (mr && route) {
      const prior = JSON.parse(await api.getRawFile(config.knowledgeRepository,identity.folder+'/design.json',mr.sha));
      if (route.level === 'light' && prior.route?.level !== 'light') throw Error('Cannot downgrade a pending design review to a light plan');
      if (prior.route?.level === 'light' && route.level !== 'light') {
        const project = await api.project(config.knowledgeRepository);
        const reviewerIds = new Set([...reviewers,...(mr.reviewers??[]).map(r=>r.id)]);
        await api.request('PUT',api.projectPath(project,'/merge_requests/'+mr.iid),{body:{
          reviewer_ids:[...reviewerIds],description:mr.description.replace('Scope: '+prior.scope,()=> 'Scope: '+scope)
        }});
      }
    }
    const frozen=suffix&&!mr?existing.find(m=>m.state==='merged'):null;
    if(frozen){
      for(const [file,content]of Object.entries(files))if(await optionalFile(api,config,file,frozen.sha)!==content)throw Error('Merged evidence differs from the requested snapshot');
      return{mergeRequest:frozen.web_url,mergeRequestIid:frozen.iid,sourceBranch:frozen.source_branch,title:frozen.title,reference:config.knowledgeRepository+'!'+frozen.iid+'@'+frozen.sha,state:frozen.state,activated:false};
    }
    const branch = mr?.source_branch ?? prefix + '/' + (suffix || target.sha.slice(0, 12));
    let base;
    try { base = (await api.branch(config.knowledgeRepository, branch)).commit.id; }
    catch (e) { if (e.status !== 404) throw e; await api.openBranch(config.knowledgeRepository, branch, target.sha); base = target.sha; }
    const actions = [];
    for (const [file, content] of Object.entries(files)) {
      const old = await optionalFile(api, config, file, base);
      if (old !== content) actions.push(content === null ? { action: 'delete', file_path: file } : { action: old === null ? 'create' : 'update', file_path: file, content });
    }
    if (actions.length) {
      if ((await api.branch(config.knowledgeRepository, branch)).commit.id !== base) throw new Error('Review branch changed concurrently; reload before retrying');
      for (const action of actions.filter(a => a.action !== 'create')) {
        const metadata = await api.getFileMetadata(config.knowledgeRepository, action.file_path, base);
        action.last_commit_id = metadata.last_commit_id;
      }
      await api.commitFiles(config.knowledgeRepository, { branch, commitMessage: title, actions });
    }
    if (!mr) {
      const matches = await api.mergeRequestsByBranch(config.knowledgeRepository, branch);
      mr = matches.find(m => ['opened', 'merged'].includes(m.state));
    }
    if (!mr) mr = await api.createMergeRequest(config.knowledgeRepository, { sourceBranch: branch, targetBranch: target.branch, title, description: marker + '\n\n' + description, labels: ['devrelay-v2', 'devrelay-' + kind.toLowerCase()], reviewerIds: reviewers });
    mr = await refreshReviewTitle(api,config.knowledgeRepository,await api.mergeRequest(config.knowledgeRepository, mr.iid),title);
    return { mergeRequest: mr.web_url, mergeRequestIid: mr.iid, sourceBranch:branch, title:mr.title, reference: config.knowledgeRepository + '!' + mr.iid + '@' + mr.sha, state: mr.state, activated: false };
  });
}
export async function submitDesign(config, api, input) {
  if(!workflowActive(config))return disabledWorkflow(config);
  const identity = workIdentity(config, input.issueIid ?? input.task, input.workId);
  const { issue } = await resolveWork(config, api, input);
  const ready = readinessFor(config, issue);
  if (!ready.ready) throw new Error('Design prerequisites missing: ' + ready.missing.join(', '));
  const criteria = [...new Set(input.acceptanceCriteria ?? issueCriterionIds(issue))].sort();
  if (enabled(config,'issue')&&!criteria.length || criteria.some(id => !issueCriterionIds(issue).includes(id))) throw new Error('Select existing stable acceptance criterion IDs');
  const route = classifyTask(config,issue,input.assessment,input.scope);
  const light = route?.level === 'light';
  const review = !light && enabled(config,'designApproval');
  if (review&&!config.projectManagers?.length) throw new Error('Configure projectManagers');
  if (!input.scope?.trim() || (!light && !input.designMarkdown?.trim())) throw new Error('Scope and design are required');
  if (route) credentials(json(route),api);
  const body = light ? ['# 轻量验证计划',input.scope.trim(),'范围：'+route.assessment.paths.join('、'),
    '低风险依据：'+route.assessment.reason,'验证修复场景和相关正常路径，保留真实结果。'].join('\n\n') : input.designMarkdown.trim();
  const testPlan=enabled(config,'selfTest')?makeTestPlan(config,issue,criteria,input.casePlans):null;
  if (light && testPlan?.cases.some(c=>c.verification.driver==='mock')) {
    throw Error('Mock verification requires a full reviewed design. Resubmit this work with risk=normal and designMarkdown.');
  }
  const caseSection=testPlan?'\n\n## 用例与设计对应\n\n'+testPlan.cases.map(c=>'### '+c.id+'\n'+c.source+'\n\n实现：'+c.implementation+'\n验证方式：'+c.verification.driver+'\n预期：'+c.verification.expectedDescription+'\n\n可执行检查：\n'+fence+'json\n'+json(c.verification)+'\n'+fence).join('\n\n'):'';
  const designMarkdown=body+caseSection;
  credentials(designMarkdown,api);if(testPlan)credentials(json(testPlan),api);
  const data = { schemaVersion: 2, ...identity, ...(route?{route,policyDigest:policyDigest(config)}:{}), issueProject: config.issueProject, codeRepository: config.codeRepository, scope: input.scope.trim(), acceptanceCriteria: criteria, criterionDigests: Object.fromEntries(criteria.map(id => [id, requirementDigest(issue, [id])])), requirementDigest: requirementDigest(issue, criteria), designDigest: digest(designMarkdown), ...(testPlan?{testPlanDigest:caseDigest(testPlan)}:{}) };
  const reviewers = review?await Promise.all(config.projectManagers.map(u => api.findUser(config.knowledgeRepository, u))):[];
  if (reviewers.some(u => !u)) throw new Error('Configured design reviewer is not a knowledge-project member');
  const result = await writeReview(config, api, { identity, issue, kind: 'Design', route, scope:data.scope, title: issueTitle(light?'轻量验证计划':'design',issue,identity.workId), description: (issue.task ? 'Chat task: ' + issue.task.id : 'Issue: ' + issue.web_url) + '\nScope: ' + data.scope, reviewers: reviewers.map(u => u.id), files: { [identity.folder + '/design.md']: designMarkdown + '\n', [identity.folder + '/design.json']: json(data), ...(testPlan?{[identity.folder+'/test-plan.json']:json(testPlan)}:{}) } });
  return { ...result, workId: identity.workId, ...(route?{route,flowPolicy:taskPolicy(flowPolicy(config),route)}:{}), readyForDevelopment: !review,reviewSkipped:!review,nextAction: light?'Use the verification plan immediately. No human design approval was requested.':review?'Have a configured project manager review and merge this design revision.':'Design approval is disabled; use the pinned work/verification plan without claiming human approval.' };
}
export async function checkDesign(config, api, input) {
  const identity = workIdentity(config, input.issueIid ?? input.task, input.workId);
  const { issue } = await resolveWork(config, api, input);
  const readiness = readinessFor(config, issue);
  if (!readiness.ready) return { readyForDevelopment: false, stage: 'issue_not_ready', readiness };
  const reviews = await api.taskMergeRequests(config.knowledgeRepository, 'DevRelay-V2-Design: ' + identity.key);
  const candidates = input.designReference ? [input.designReference] : reviews.filter(m => m.state === 'merged'||(config.workflow?.taskRouting||!enabled(config,'designApproval'))&&m.state==='opened').map(m => config.knowledgeRepository + '!' + m.iid + '@' + (m.merge_commit_sha ?? m.squash_commit_sha ?? m.sha));
  let revision, pendingRoute;
  for (const ref of candidates) {
    try {
      const file = identity.folder + '/design.json';
      const { mr, sha, data, raw } = await readReference(config, api, ref, file, 'Design', identity.key);
      const light = data.route?.level === 'light';
      if (light) {
        const current = classifyTask(config,issue,data.route.assessment,data.scope);
        const requested = input.assessment ? classifyTask(config,issue,input.assessment,data.scope) : current;
        if (current?.level !== 'light' || requested?.level !== 'light'
          || data.policyDigest !== policyDigest(config) || digest(current) !== digest(data.route)
          || digest(requested.assessment.paths) !== digest(current.assessment.paths)
          || data.requirementDigest !== requirementDigest(issue,data.acceptanceCriteria)) {
          revision = 'Light plan scope, requirements, risk or policy changed. Submit a full design.';
          throw Error(revision);
        }
      } else if (enabled(config,'designApproval')) {
        if (mr.state !== 'merged') {
          if (input.designReference) throw Error('Missing, closed, unmerged or wrong-work Design MR');
          pendingRoute = data.route;
          continue;
        }
        await verifyPublished(config,api,mr,file,raw);
        if (!config.projectManagers.includes((mr.merge_user ?? mr.merged_by)?.username)) throw new Error('Design was not merged by a configured project manager');
      }
      if (data.key !== identity.key || data.codeRepository !== config.codeRepository || data.issueProject !== config.issueProject || data.requirementDigest !== requirementDigest(issue, data.acceptanceCriteria)) throw new Error('Approved business scope has changed; submit a design revision');
      const document = await api.getRawFile(config.knowledgeRepository, identity.folder + '/design.md', sha);
      if (digest(document.trim()) !== data.designDigest) throw new Error('Design content does not match the approved manifest');
      let testPlan=null;
      if(enabled(config,'selfTest')&&data.testPlanDigest){testPlan=JSON.parse(await api.getRawFile(config.knowledgeRepository,identity.folder+'/test-plan.json',sha));if(caseDigest(testPlan)!==data.testPlanDigest||testPlan.caseSetDigest!==caseDigest(issueTestCases(issue,data.acceptanceCriteria)))throw new Error('Approved test case plan changed');}
      else if(enabled(config,'selfTest')&&(config.requireIssueCases||issueTestCases(issue,data.acceptanceCriteria).length))throw new Error('Revise the design to include an issue test case plan');
      if (light && testPlan?.cases.some(c=>c.verification.driver==='mock')) throw Error('Mock verification requires a full reviewed design');
      return { readyForDevelopment: true, ...(data.route?{route:data.route}:{}), stage: light?'verification_plan_ready':'approved_for_development', designReference: ref, workId: identity.workId, pendingDesignChanges: reviews.some(m => m.state === 'opened' && (!light || m.iid !== mr.iid)), scope: data.scope, acceptanceCriteria: data.acceptanceCriteria, criterionDigests: data.criterionDigests, requirementDigest: data.requirementDigest, design: document, testPlan };
    } catch (e) { if (input.designReference) throw e; if (e.status && e.status !== 404) throw e; }
  }
  if (revision) return {readyForDevelopment:false,stage:'revise_design',revision,workId:identity.workId};
  return { readyForDevelopment: false, ...(pendingRoute?{route:pendingRoute}:{}), stage: reviews.some(m => m.state === 'opened') ? 'awaiting_design_merge' : 'design_missing', workId: identity.workId };
}
export async function proposeKnowledgeBundle(config, api, input) {
  assertNode(config,'knowledgeUpdate');
  const identity = workIdentity(config, input.issueIid ?? input.task, input.workId);
  assertFullSHA(input.codeCommitSha); assertFullSHA(input.baseCommitSha);
  const approval = await checkDesign(config, api, input);
  if (!approval.readyForDevelopment) throw new Error('An approved design is required');
  const target = await head(config, api);
  if (target.sha !== input.baseCommitSha) throw new Error('Knowledge base moved; reload and reconcile changes before updating');
  if (!input.documents?.length || input.documents.length > 50) throw new Error('Provide 1..50 knowledge file changes');
  const open = (await api.taskMergeRequests(config.knowledgeRepository, 'DevRelay-V2-Knowledge: ' + identity.key)).find(m => m.state === 'opened');
  if (open) {
    if (!await api.isCommitAncestor(config.knowledgeRepository, target.sha, open.sha)) throw new Error('Rebase the knowledge draft onto the approved head before updating');
    const previous = JSON.parse(await api.getRawFile(config.knowledgeRepository, identity.folder + '/knowledge.json', open.sha));
    if (previous.documents.some(d => !input.documents.some(n => n.path === d.path))) throw new Error('Resubmit the complete knowledge bundle; do not leave unrecorded draft changes');
  }
  const files = {}; const records = []; const seen = new Set();
  const retained=await knowledgeRedirects(config,api,target.sha);
  for (const doc of input.documents) {
    const file = knowledgePath(config, doc.path);
    if(retained[file])throw new Error('Update the canonical knowledge document instead of the retained historical file: '+retained[file]);
    if (seen.has(file)) throw new Error('Duplicate knowledge file'); seen.add(file);
    if (doc.content !== null && typeof doc.content !== 'string') throw new Error('Knowledge content must be text or null for deletion');
    if (doc.content !== null) credentials(doc.content, api);
    files[file] = doc.content;
    records.push({ path: file, digest: doc.content === null ? null : digest(doc.content) });
  }
  const { navigation } = (config.knowledgeOutput?.mode??'builtin')==='builtin'?await withKnowledgeIndex(config, api, target.sha, input.documents):{navigation:null};
  if(navigation) files[navigation.path]=navigation.content;
  const data = { schemaVersion: 2, ...identity, codeRepository: config.codeRepository, issueProject: config.issueProject, codeCommitSha: input.codeCommitSha, designReference: approval.designReference, baseCommitSha: target.sha, documents: records };
  files[identity.folder + '/knowledge.json'] = json(data);
  const {issue}=await resolveWork(config,api,input);
  const result = await writeReview(config, api, { identity, issue, kind: 'Knowledge', expectedTargetSha: target.sha, title: issueTitle('knowledge',issue,identity.workId), files, description: 'Code version: ' + input.codeCommitSha + '\nPending until reviewed and merged. Describes this code version, not business acceptance.\n审核固定标准：文档和代码注释仅描述已确认的当前状态；无 AI 修改历史、临时开发阶段或失效规则；实现偏差已经确认，不得将偏差写成业务规则；任务历史不作为后续知识。' });
  return { ...result, knowledgeReference: result.reference, updatedPaths: records.map(r => r.path), navigationPath: navigation?.path ?? null };
}
async function knowledgeEvidence(config, api, input, current = true) {
  const identity = workIdentity(config, input.issueIid ?? input.task, input.workId);
  if(!enabled(config,'knowledgeUpdate'))return{skipped:true,reason:'knowledgeUpdate node disabled',documents:[]};
  const target = await head(config, api);
  if (!input.knowledgeReference) {
    if (!input.knowledgeAssessment || input.knowledgeAssessment.trim().length < 20 || !input.reviewedKnowledge?.length) throw new Error('No-change knowledge requires an assessment and exact reviewed file digests');
    const records = [];
    for (const row of input.reviewedKnowledge) {
      knowledgePath(config, row.path);
      if (digest(await api.getRawFile(config.knowledgeRepository, row.path, target.sha)) !== row.digest) throw new Error('Reviewed knowledge changed; recheck it');
      records.push({ path: row.path, digest: row.digest });
    }
    return { commitSha: target.sha, documents: records, assessment: input.knowledgeAssessment };
  }
  const { sha, data } = await readReference(config, api, input.knowledgeReference, identity.folder + '/knowledge.json', 'Knowledge', identity.key, enabled(config,'knowledgeApproval'));
  if (data.codeRepository !== config.codeRepository || data.issueProject !== config.issueProject || data.key !== identity.key || data.codeCommitSha !== input.codeCommitSha || data.designReference !== input.designReference) throw new Error('Knowledge does not match this work, code SHA and design');
  for (const doc of data.documents) {
    knowledgePath(config, doc.path);
    const content = await optionalFile(api, config, doc.path, current&&enabled(config,'knowledgeApproval') ? target.sha : sha);
    if ((content === null ? null : digest(content)) !== doc.digest) throw new Error('Knowledge content changed; reconcile and prepare a new delivery');
  }
  return { reference: input.knowledgeReference, commitSha: sha, documents: data.documents,...(!enabled(config,'knowledgeApproval')?{pendingReview:true,reason:'Approval gate disabled; unmerged candidate is not effective project knowledge'}:{}) };
}
export async function prepareDelivery(config, api, input) {
  if(!enabled(config,'codeReview'))return{skipped:true,stage:'local_work_only',receiptCreated:false,reason:'codeReview node disabled; automatic delivery evidence is disabled'};
  const identity = workIdentity(config, input.issueIid ?? input.task, input.workId);
  assertFullSHA(input.codeCommitSha);
  const approval = await checkDesign(config, api, input);
  if (!approval.readyForDevelopment) throw new Error('An approved design is required');
  if (!input.designReference || approval.designReference !== input.designReference) throw new Error('Specify the approved designReference');
  const { issue } = await resolveWork(config, api, input);
  const ready = readinessFor(config, issue, 'delivery');
  if (!ready.ready) throw new Error('Delivery prerequisites missing: ' + ready.missing.join(', '));
  let selfTest=null;
  if(enabled(config,'selfTest')&&approval.testPlan){
    selfTest=await readCaseSelfTest(config,api,{plan:approval.testPlan,designReference:approval.designReference,codeCommitSha:input.codeCommitSha,pipelineId:input.selfTestEvidence?.pipelineId,jobId:input.selfTestEvidence?.jobId});
    if(!selfTest.ready)throw new Error('Actual case self-test execution has not completed');
    credentials(json(selfTest.report),api);
  }
  const tests=!enabled(config,'selfTest')?[]:selfTest?selfTest.report.results.map(r=>({command:r.driver+' '+r.caseId,status:'passed',evidence:'GitLab job '+selfTest.jobId+'; evidence '+r.evidenceDigest})):input.tests;
  if (enabled(config,'selfTest')&&(!tests?.length || tests.some(t => t.status !== 'passed' || !t.command?.trim() || !t.evidence?.trim()))) throw new Error('Record passing checks with commands or manual steps and actual evidence');
  const codeProject = await api.project(config.codeRepository);
  const commit = await api.request('GET', api.projectPath(codeProject, '/repository/commits/' + input.codeCommitSha));
  if (commit.id !== input.codeCommitSha) throw new Error('Code commit could not be verified');
  const targetBranch = branchPolicy(config, codeProject).integration;
  const target = await api.branch(config.codeRepository, targetBranch);
  if (approval.route?.level === 'light') {
    await verifyLightScope(config,api,approval.route,target.commit.id,input.codeCommitSha);
  }
  const feedback = (await trustedTestResults(config, api, input.issueIid ?? input.task)).filter(x => x.data.workIds?.includes(identity.workId))[0];
  if (feedback?.data.outcome === 'rejected' && (input.feedbackResolution?.testNoteId !== feedback.note.id || (input.feedbackResolution?.explanation?.trim().length ?? 0) < 20)) throw new Error('Resolve the latest trusted test rejection explicitly before preparing another delivery');
  const knowledge = await knowledgeEvidence(config, api, input);
  const latestTarget = await api.branch(config.codeRepository, targetBranch);
  if (latestTarget.commit.id !== target.commit.id) throw new Error('Target branch changed during preparation; retry');
  const coverage = input.acceptanceCriteria ?? approval.acceptanceCriteria;
  if (enabled(config,'issue')&&!coverage.length || coverage.some(id => !approval.acceptanceCriteria.includes(id))) throw new Error('Delivery coverage is outside the approved scope');
  const data = { schemaVersion: 2, ...identity, issueProject: config.issueProject, codeRepository: config.codeRepository, codeCommitSha: input.codeCommitSha, targetBranch, targetBaseSha: target.commit.id, ...(approval.route?{route:approval.route}:{}), flowPolicy:flowPolicy(config),policyDigest:policyDigest(config), designReference: approval.designReference, requirementDigest: approval.requirementDigest, criterionDigests: approval.criterionDigests, acceptanceCriteria: coverage, tests, ...(selfTest?{selfTest:{pipelineId:selfTest.pipelineId,jobId:selfTest.jobId,reportDigest:selfTest.reportDigest,report:selfTest.report,planDigest:caseDigest(approval.testPlan)}}:{}), knowledge, feedbackResolution: input.feedbackResolution ?? null };
  credentials(json(data), api);
  if (input.preview === true) return { preview: true, readyForDelivery: true, codeCommitSha: data.codeCommitSha, targetBranch, targetBaseSha: data.targetBaseSha, receiptCreated: false, humanTestingPassed: false };
  const selfTestMarkdown=!enabled(config,'selfTest')?'# 开发自测\n\n本项目配置关闭自测节点，本轮未由 DevRelay 执行自测；状态：跳过。\n':selfTest?.markdown??['# 开发自测记录','', '代码版本：'+input.codeCommitSha, '此为旧流程开发者记录，不代表逐例执行已由用例执行器核验。','',...tests.map(t=>'## '+t.command+'\n状态：'+t.status+'\n证据：'+t.evidence)].join('\n\n')+'\n';
  const reportFiles=selfTest?{[identity.folder+'/self-tests/'+selfTest.pipelineId+'-'+selfTest.jobId+'/results.json']:json(selfTest.report),[identity.folder+'/self-tests/'+selfTest.pipelineId+'-'+selfTest.jobId+'/self-test.md']:selfTestMarkdown}:{};
  const result = await writeReview(config, api, { identity, issue, kind: 'Receipt', title: issueTitle('receipt',issue,identity.workId), suffix: digest(data).slice(0, 16), files: { [identity.folder + '/receipt.json']: json(data),[identity.folder+'/self-test.md']:selfTestMarkdown,...reportFiles }, description: 'Exact code version: ' + input.codeCommitSha + '\nEvidence snapshot only; not human acceptance.' });
  return { ...result, completionReference: result.reference, codeCommitSha: input.codeCommitSha, nextTool:'devrelay_continue_issue',nextArguments:{...workInput(input),...(input.workId&&input.workId!=='default'?{workId:input.workId}:{}),deliveryRequested:true,codeCommitSha:input.codeCommitSha,...(input.sourceBranch?{sourceBranch:input.sourceBranch}:{})},nextAction:'Delivery evidence is ready. Continue immediately with the actual pushed feature branch and create or update the online code MR. Do not stop at this evidence MR, do not wait for human acceptance of a receipt, and do not ask the user to repeat the delivery request. Code MR approval/merge remains human.', selfTestReportPath:identity.folder+'/self-test.md', humanTestingPassed: false };
}
export async function inspectReceipt(config, api, { issueIid, task, codeCommitSha, completionReference, designReference, acceptanceCriteria }, { historical = false, codeMR } = {}) {
  const parsed = parseReference(config, completionReference);
  const mr = await api.mergeRequest(config.knowledgeRepository, parsed.iid);
  const marker = (mr.description ?? '').split(/\r?\n/).find(l => l.startsWith('DevRelay-V2-Receipt: '));
  if (!marker) throw new Error('Not an iterative delivery receipt');
  const key = marker.slice('DevRelay-V2-Receipt: '.length);
  const folder = [config.knowledgePath, 'tasks', 'v2', key].filter(Boolean).join('/');
  const { data } = await readReference(config, api, completionReference, folder + '/receipt.json', 'Receipt', key);
  const identity = workIdentity(config, issueIid ?? task, data.workId);
  if (data.targetBranch !== undefined && data.targetBranch !== branchPolicy(config, await api.project(config.codeRepository)).integration) throw new Error('Receipt target differs from configured integrationBranch; prepare fresh delivery evidence for the integration branch');
  if (data.schemaVersion !== 2 || key !== identity.key || data.codeRepository !== config.codeRepository || data.issueProject !== config.issueProject || data.issueIid !== issueIid || (task && digest(data.task)!==digest(workInput({task}).task)) || data.codeCommitSha !== codeCommitSha || data.designReference !== designReference) throw new Error('Receipt does not match code, issue, work or design');
  if(!historical&&data.policyDigest&&data.policyDigest!==policyDigest(config))throw Error('Workflow configuration changed; prepare fresh delivery evidence');
  const light = data.route?.level === 'light';
  if ((data.route || (!historical && config.workflow?.taskRouting)) &&
    (!data.flowPolicy || data.policyDigest !== digest(data.flowPolicy))) throw Error('Invalid task policy snapshot');
  const evidenceConfig = historical && data.flowPolicy
    ? {...config,workflow:{releaseMode:data.flowPolicy.releaseMode,nodes:data.flowPolicy.nodes}}
    : config;
  if (enabled(evidenceConfig,'selfTest')&&(!data.tests?.length || data.tests.some(t => t.status !== 'passed' || !t.command?.trim() || !t.evidence?.trim()))) throw new Error('Receipt lacks passing checks and evidence');
  if (acceptanceCriteria?.some(id => !data.acceptanceCriteria.includes(id))) throw new Error('Receipt does not cover declared acceptance criteria');
  const needsApproval = !light && enabled(evidenceConfig,'designApproval');
  const publishedDesign = await readReference(config, api, designReference, identity.folder + '/design.json', 'Design', identity.key, needsApproval);
  if (digest(publishedDesign.data.route ?? null) !== digest(data.route ?? null)
    || light && (!data.flowPolicy.taskRouting || publishedDesign.data.policyDigest !== data.policyDigest)) {
    throw Error('Task route differs from the verification plan');
  }
  if (needsApproval&&!config.projectManagers.includes((publishedDesign.mr.merge_user ?? publishedDesign.mr.merged_by)?.username) || publishedDesign.data.designDigest !== digest((await api.getRawFile(config.knowledgeRepository, identity.folder + '/design.md', publishedDesign.sha)).trim())) throw new Error('Historical design approval is invalid');
  if(enabled(evidenceConfig,'selfTest')&&publishedDesign.data.testPlanDigest){
    const plan=JSON.parse(await api.getRawFile(config.knowledgeRepository,identity.folder+'/test-plan.json',publishedDesign.sha));
    if(caseDigest(plan)!==publishedDesign.data.testPlanDigest||!data.selfTest||data.selfTest.planDigest!==caseDigest(plan)||data.selfTest.reportDigest!==caseDigest(data.selfTest.report))throw new Error('Receipt lacks the reviewed case plan and actual self-test report');
    validateSelfTestReport(plan,data.selfTest.report,{codeRepository:config.codeRepository,issueProject:config.issueProject,...(task?{taskId:task.id}:{issueIid}),codeCommitSha,designReference,pipelineId:data.selfTest.pipelineId,jobId:data.selfTest.jobId});
    if(!historical){const actual=await readCaseSelfTest(config,api,{plan,designReference,codeCommitSha,pipelineId:data.selfTest.pipelineId,jobId:data.selfTest.jobId});if(!actual.ready||actual.reportDigest!==data.selfTest.reportDigest)throw new Error('Self-test artifact changed or is not successful');}
    const saved=JSON.parse(await api.getRawFile(config.knowledgeRepository,identity.folder+'/self-tests/'+data.selfTest.pipelineId+'-'+data.selfTest.jobId+'/results.json',parsed.sha));
    if(caseDigest(saved)!==data.selfTest.reportDigest)throw new Error('Archived self-test report differs from receipt');
    const markdown=await api.getRawFile(config.knowledgeRepository,identity.folder+'/self-test.md',parsed.sha);
    if(markdown!==renderSelfTest(plan,{...saved,jobUrl:config.gitlabUrl+'/'+config.codeRepository+'/-/jobs/'+data.selfTest.jobId}))throw new Error('Readable self-test report differs from actual case records');
  }else if(enabled(evidenceConfig,'selfTest')&&config.requireIssueCases&&!historical)throw new Error('Legacy receipt cannot satisfy required issue case testing');
  if (!historical) {
    const approved = await checkDesign(config, api, { issueIid, task, workId: data.workId, designReference });
    if (!approved.readyForDevelopment) throw new Error('Design is no longer applicable');
    const rejection = (await trustedTestResults(config, api, issueIid ?? task)).find(x => x.data.workIds?.includes(data.workId));
    if (rejection?.data.outcome === 'rejected' && (data.feedbackResolution?.testNoteId !== rejection.note.id || (data.feedbackResolution?.explanation?.trim().length ?? 0) < 20)) throw new Error('A newer test rejection requires fresh resolution and delivery evidence');
    const target = await api.branch(config.codeRepository, data.targetBranch);
    if (target.commit.id !== data.targetBaseSha) throw new Error('Target branch changed; recheck integration and prepare a new receipt');
    if (light) await verifyLightScope(config,api,approved.route,target.commit.id,codeCommitSha,codeMR);
  }
  if(data.knowledge.skipped){if(enabled(evidenceConfig,'knowledgeUpdate'))throw Error('Knowledge evidence missing for enabled node');}
  else if (data.knowledge.reference) await knowledgeEvidence(config, api, { issueIid, task, workId: data.workId, codeCommitSha, designReference, knowledgeReference: data.knowledge.reference }, !historical);
  else {
    if (!data.knowledge.assessment?.trim() || !data.knowledge.documents?.length) throw new Error('Missing knowledge no-change evidence');
    if (!await api.isCommitAncestor(config.knowledgeRepository, data.knowledge.commitSha, (await head(config, api)).sha)) throw new Error('Knowledge snapshot is not approved history');
    for (const doc of data.knowledge.documents) {
      knowledgePath(config, doc.path);
      const value = await optionalFile(api, config, doc.path, historical ? data.knowledge.commitSha : (await head(config, api)).sha);
      if ((value === null ? null : digest(value)) !== doc.digest) throw new Error('Reviewed knowledge is stale');
    }
  }
  return data;
}
export async function reviewIterativeMR(config, api, mr, { historical = false } = {}) {
  if(!enabled(config,'codeReview'))return{readyForReview:true,skipped:true,reason:'codeReview node disabled',issues:[]};
  const associations = parseMRAssociations(config, mr);
  if (associations.version !== 1) throw new Error('Iterative workflow requires explicit per-issue devrelay-links');
  const issues = [];
  for (const entry of associations.entries) {
    const receipt = await inspectReceipt(config, api, { ...entry, codeCommitSha: mr.sha }, { historical, codeMR:mr });
    if (receipt.targetBranch !== mr.target_branch) throw new Error('MR target branch differs from the prepared delivery');
    issues.push({ ...entry, readyForReview: true, workId: receipt.workId, ...(receipt.route?{route:receipt.route}:{}) });
  }
  return { readyForReview: true, version: 1, workflowVersion: 2, issues };
}
function block(kind, data) { return fence + kind + '\n' + json(data) + fence; }
function parseBlock(body, kind) {
  const start = body.indexOf(fence + kind + '\n');
  if (start < 0) return null;
  const end = body.indexOf('\n' + fence, start + kind.length + 4);
  if (end < 0) throw new Error('Unreadable immutable record');
  return JSON.parse(body.slice(start + kind.length + 4, end));
}
async function testReviewers(config, api, issueIid) {
  if (config.testReviewers?.length) return config.testReviewers;
  const { issue } = await api.getIssue(config.issueProject, issueIid);
  return sections(issue.description).filter(s => /^(测试负责人|test owner|qa owner)$/i.test(s.heading)).flatMap(s => [...s.lines.join(' ').matchAll(/@([a-zA-Z0-9_.-]+)/g)].map(m => m[1]));
}
export async function createIterativeDelivery(config, api, input) {
  assertFullSHA(input.finalCommitSha);
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(input.deliveryId) || !input.mergeRequestIids?.length || new Set(input.mergeRequestIids).size !== input.mergeRequestIids.length) throw new Error('Provide a stable deliveryId and unique MR IIDs');
  const key = digest([config.codeRepository, config.issueProject, input.issueIid, input.deliveryId]);
  return serial('delivery/' + key, async () => {
    const marker = 'DevRelay-V2-Delivery: ' + key;
    const notes = await api.listIssueNotes(config.issueProject, input.issueIid);
    const prior = notes.find(n => n.body?.split(/\r?\n/).includes(marker));
    if (prior) {
      const data = parseBlock(prior.body, 'devrelay-v2-delivery');
      if (data.finalCommitSha !== input.finalCommitSha || digest(data.mergeRequestIids) !== digest([...input.mergeRequestIids].sort((a,b) => a-b))) throw new Error('Delivery ID already belongs to another frozen version');
      return { reused: true, deliveryId: input.deliveryId, snapshot: data, humanTestingPassed: false };
    }
    const { issue } = await resolveWork(config, api, input);
    const criteria = input.acceptanceCriteria ?? issueCriterionIds(issue);
    if (!criteria.length || criteria.some(id => !issueCriterionIds(issue).includes(id))) throw new Error('Invalid delivery acceptance scope');
    const selected = []; const documents = new Map(); const covered = new Map();
    for (const iid of input.mergeRequestIids) {
      const mr = await api.mergeRequest(config.codeRepository, iid);
      if (mr.state !== 'merged') throw new Error('Selected MR is not merged');
      selected.push(mr);
    }
    selected.sort((a,b) => Date.parse(a.merged_at) - Date.parse(b.merged_at) || a.iid-b.iid);
    let targetBranch;
    const changes = [];
    for (const mr of selected) {
      if (targetBranch && targetBranch !== mr.target_branch) throw new Error('Mixed release branches');
      targetBranch = mr.target_branch;
      const associations = parseMRAssociations(config, mr);
      const entry = associations.entries.find(e => e.issueIid === input.issueIid);
      if (!entry || associations.version !== 1) throw new Error('Selected MR lacks this issue scope');
      await api.reviewedAssociations(config.codeRepository, mr, digest(associations));
      const receipt = await inspectReceipt(config, api, { ...entry, codeCommitSha: mr.sha }, { historical: true });
      const mergedSha = mr.merge_commit_sha ?? mr.squash_commit_sha ?? mr.sha;
      if (!await api.isCommitAncestor(config.codeRepository, mergedSha, input.finalCommitSha)) throw new Error('Final build omits selected MR');
      for (const doc of receipt.knowledge.documents) documents.set(doc.path, doc);
      entry.acceptanceCriteria.forEach(id => covered.set(id, receipt.criterionDigests?.[id]));
      changes.push({ mergeRequestIid: mr.iid, mergedSha, sourceSha: mr.sha, workId: receipt.workId, completionReference: entry.completionReference });
    }
    if (criteria.some(id => !covered.has(id) || covered.get(id) !== requirementDigest(issue, [id]))) throw new Error('Selected changes do not cover the current delivery acceptance definitions');
    const knowledgeHead = await head(config, api);
    for (const doc of documents.values()) {
      const value = await optionalFile(api, config, doc.path, knowledgeHead.sha);
      if ((value === null ? null : digest(value)) !== doc.digest) throw new Error('Final knowledge differs from selected receipts; reconcile before test delivery');
    }
    const latestCodeHead = (await api.branch(config.codeRepository, targetBranch)).commit.id;
    if (latestCodeHead !== input.finalCommitSha) throw new Error('This pilot requires the current target-branch build for formal test delivery; reconcile newer changes first');
    const evidence = await validatePipelineArtifacts(config, api, { sha: input.finalCommitSha, targetBranch });
    const data = { schemaVersion: 2, deliveryId: input.deliveryId, issueIid: input.issueIid, issueProject: config.issueProject, codeRepository: config.codeRepository, mergeRequestIids: [...input.mergeRequestIids].sort((a,b)=>a-b), finalCommitSha: input.finalCommitSha, acceptanceCriteria: criteria, knowledgeCommitSha: knowledgeHead.sha, knowledgeDocuments: [...documents.values()], workIds: [...new Set(changes.map(c => c.workId))], changes, pipeline: { id: evidence.pipeline.id, url: evidence.pipeline.web_url }, humanTestingPassed: false };
    if (input.preview !== false) return { preview: true, snapshot: data, readyForTest: true, humanTestingPassed: false };
    const note = await api.createIssueNote(config.issueProject, input.issueIid, marker + '\n\n' + block('devrelay-v2-delivery', data));
    return { deliveryId: input.deliveryId, noteId: note.id, snapshot: data, readyForTest: true, humanTestingPassed: false };
  });
}
export async function recordTestResult(config, api, input) {
  const notes = await api.listIssueNotes(config.issueProject, input.issueIid);
  const snapshot = notes.map(n => parseBlock(n.body ?? '', 'devrelay-v2-delivery')).find(d => d?.deliveryId === input.deliveryId && d.issueIid === input.issueIid && d.codeRepository === config.codeRepository && d.issueProject === config.issueProject);
  if (!snapshot || snapshot.finalCommitSha !== input.testedCommitSha) throw new Error('Test result must name the frozen tested delivery and code SHA');
  if (!['passed','rejected'].includes(input.outcome) || !input.findings?.trim() || !input.environment?.trim()) throw new Error('Outcome, findings and test environment are required');
  const actor = await api.request('GET', '/user');
  if (!(await testReviewers(config, api, input.issueIid)).includes(actor.username)) throw new Error('Only a configured test reviewer may record acceptance');
  const data = { schemaVersion: 2, issueIid: input.issueIid, issueProject: config.issueProject, codeRepository: config.codeRepository, deliveryId: input.deliveryId, workIds: snapshot.workIds, testedCommitSha: input.testedCommitSha, outcome: input.outcome, findings: input.findings, environment: input.environment, actor: actor.username, knowledgeState: input.outcome === 'rejected' ? 'needs_review' : 'verification_recorded', knowledgeCommitSha: snapshot.knowledgeCommitSha };
  credentials(json(data), api);
  const marker = 'DevRelay-V2-Test: ' + digest(data);
  const existing = notes.find(n => n.body?.split(/\r?\n/).includes(marker) && n.author?.username === actor.username);
  if (existing) return { reused: true, noteId: existing.id, ...data };
  const note = await api.createIssueNote(config.issueProject, input.issueIid, marker + '\n\n' + block('devrelay-v2-test', data));
  return { noteId: note.id, ...data, issueClosed: false };
}
async function trustedTestResults(config, api, issueIid) {
  if(typeof issueIid==='object') {
    const task=workInput({task:issueIid}).task;
    workIdentity(config,task);
    const results=[];
    const requests=await api.listProjectMergeRequests(config.codeRepository);
    const seen=new Set();
    for(const mr of requests){
      let entries;try{entries=parseMRAssociations(config,mr).entries;}catch{continue;}
      if(!entries.some(e=>e.task?.id===task.id))continue;
      for(const note of await api.listMergeRequestNotes(config.codeRepository,mr.iid)){
        const data=parseBlock(note.body??'','devrelay-cloud-test');
        if(!data||data.codeRepository!==config.codeRepository||data.issueProject!==config.issueProject||seen.has(digest(data))||!data.contributions?.some(c=>c.task?.id===task.id&&c.mergeRequestIid===mr.iid)||!note.body.split('\n').includes('DevRelay-Cloud-Test: '+digest(data)))continue;
        const {trustedCloudTest}=await import('./cloud-flow.mjs');
        try{await trustedCloudTest(config,api,data);seen.add(digest(data));results.push({note,data});}catch(e){if(e.status&&![403,404].includes(e.status))throw e;}
      }
    }
    return results.sort((a,b)=>b.note.id-a.note.id);
  }
  const notes = await api.listIssueNotes(config.issueProject, issueIid);
  const reviewers = await testReviewers(config, api, issueIid);
  const results=notes.filter(n=>reviewers.includes(n.author?.username)).map(n=>({note:n,data:parseBlock(n.body??'','devrelay-v2-test')})).filter(x=>x.data?.codeRepository===config.codeRepository&&x.data.issueProject===config.issueProject&&x.data.issueIid===issueIid&&x.data.actor===x.note.author.username&&x.note.body.split(/\r?\n/).includes('DevRelay-V2-Test: '+digest(x.data)));
  for(const note of notes){
    const data=parseBlock(note.body??'','devrelay-cloud-test');
    if(!data||data.codeRepository!==config.codeRepository||data.issueProject!==config.issueProject||!data.contributions?.some(c=>c.issueIid===issueIid)||!note.body.split('\n').includes('DevRelay-Cloud-Test: '+digest(data)))continue;
    const {trustedCloudTest}=await import('./cloud-flow.mjs');
    try{await trustedCloudTest(config,api,data);results.push({note,data:{...data,issueIid}});}catch(e){if(e.status&&![403,404].includes(e.status))throw e;}
  }
  return results.sort((a,b)=>b.note.id-a.note.id);
}
export async function resumeWork(config, api, input) {
  const approval = await checkDesign(config, api, input);
  const result = (await trustedTestResults(config, api, input.issueIid ?? input.task)).find(x => x.data.workIds?.includes(input.workId ?? 'default'));
  const latest = result ? { ...result.data, noteId: result.note.id } : null;
  return { ...approval, workflowVersion: 2, latestTestResult: latest, knowledgeNeedsReview: latest?.outcome === 'rejected', nextAction: latest?.outcome === 'rejected' ? 'Continue repair work, inspect findings and update affected knowledge before the next delivery.' : 'Continue this work without restarting the workflow. Prepare evidence only at a delivery boundary.', issueComplete: false };
}

export function validatePipelineCandidate(config, mr, environment) {
  if(config.workflowVersion!==2)return;
  if(environment.CI_MERGE_REQUEST_EVENT_TYPE && environment.CI_MERGE_REQUEST_EVENT_TYPE!=='detached')throw new Error('Pilot gate requires detached MR pipelines; merged-result pipelines need explicit candidate mapping');
  if(!environment.CI_COMMIT_SHA || environment.CI_COMMIT_SHA!==mr.sha)throw new Error('Pipeline candidate differs from current MR head; run a fresh pipeline');
}
