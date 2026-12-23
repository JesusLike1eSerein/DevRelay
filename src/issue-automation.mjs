import {classifyTask,taskPolicy,verifyLightScope,ScopeChange} from './task-routing.mjs';
import {normalizeTask,workInput,resolveWork} from './work-item.mjs';
import {issueBranch,issueTitle,refreshReviewTitle} from './work-names.mjs';
import {enabled,flowPolicy,workflowActive,disabledWorkflow,assertNode} from './flow-policy.mjs';
import { branchPolicy } from './branch-policy.mjs';
import {issueTestCases} from './case-plan.mjs';
import {latestCaseSelfTest} from './case-evidence.mjs';
import { loadDesignContext, readApprovedKnowledge } from './design-context.mjs';
import { workIdentity, readinessFor, checkDesign, inspectReceipt, resumeWork } from './iterative.mjs';
import { formatMRAssociations } from './associations.mjs';
const reference = (config, mr) => config.knowledgeRepository + '!' + mr.iid + '@' + mr.sha;
const automatic = { userInput: 'An issue number, or a chat development task when issue is disabled. The AI fills internal IDs, Git versions, evidence and tool arguments itself.', ownership: 'The current developer AI writes the design, implements code, runs real self-checks and updates knowledge. This service coordinates stages and enforces gates.', noRepeatedPrompts: 'Do not ask the user to choose workId, deliveryId, version hashes or tool commands. Do not restart the workflow on ordinary follow-up messages.' };
async function matchingReviews(config, api, work, kind) {
  const identity = workIdentity(config, work.issueIid ?? work.task, work.workId);
  return { identity, reviews: await api.taskMergeRequests(config.knowledgeRepository, 'DevRelay-V2-' + kind + ': ' + identity.key) };
}

export async function readDesignContext(config,api,input) {
  return readApprovedKnowledge(config,api,input);
}

export async function continueIssue(config,api,input={}) {
  if(input.requestType==='discussion')return{stage:'discussion',developmentStarted:false,nextAction:'Answer the question or inspect read-only context. Do not create a task, design, knowledge change or review request.'};
  if(input.requestType==='prototype'){
    if(input.deliveryRequested || input.sourceBranch || input.codeCommitSha) throw Error('Prototype exploration cannot publish code. Start development for product changes.');
    return {stage:'prototype',developmentStarted:false,nextAction:'Create or iterate a separate visual mockup or interactive demo with sample data. Do not edit product code or create workflow records. For product implementation, re-enter as development and assess scope.'};
  }
  if(!workflowActive(config))return disabledWorkflow(config);
  if(input.requestType!==undefined&&input.requestType!=='development')throw Error('requestType must be discussion, prototype or development');
  if(input.issueIid===undefined&&enabled(config,'issue'))return{stage:'needs_issue_information',missing:['issue'],developmentStarted:false,nextAction:'A development task requires an eligible GitLab issue while issue is enabled. Ask for the relevant issue; do not start design or implementation or create an issue automatically.'};
  if(input.issueIid===undefined&&!input.task)return{stage:'needs_task_information',developmentStarted:false,nextAction:'Supply the original chat development requirements as task.title and task.description. The AI creates and retains the internal task id; never ask the user for it.'};
  const work=workInput({...input,...(input.task?{task:normalizeTask(input.task,{create:true})}:{})});
  if(input.workId&&input.workId!=='default')work.workId=input.workId;
  const result=await continueWork(config,api,{...input,...work});
  if(work.task){result.task=work.task;result.work=work;if(result.nextTool)result.nextArguments={...work,...result.nextArguments};}
  return result;
}
async function continueWork(config, api, { issueIid, task, workId, codeCommitSha, sourceBranch, deliveryRequested=false, assessment }) {
  const work={...workInput({issueIid,task}),...(workId?{workId}:{})};
  const { issue } = await resolveWork(config,api,work);
  const readiness = readinessFor(config, issue);
  const result = { targetBranch:branchPolicy(config).integration, deliveryRequested, deliveryContract:{localOwner:'current developer AI',publishScript:'.devrelay/publish-feature.mjs',steps:['fetch remote default and target branches','fast-forward local main safely and merge remote bases locally','stop on conflicts and ask the user; never resolve without authorization','rerun affected checks after synchronization','select task files','commit on feature branch','push and verify remote SHA','execute enabled self-test and knowledge gates','prepare matching delivery receipt','create or update online MR to integrationBranch','return verified MR URL'],completion:'A local passing test, local commit or pushed branch alone is not completion. Finish with a verified online MR or report the exact blocking error.',humanMergeRequired:true}, suggestedSourceBranch:issueBranch('feature',issue), branchNaming:'When creating a new feature branch, use suggestedSourceBranch. Reuse the current issue branch on continuation; never rename a pushed branch or an existing MR automatically.', issue: { ...(issue.task?{task:issue.task}:{iid:issue.iid}), title: issue.title, labels: issue.labels??[], url: issue.web_url, description: issue.description }, automation: automatic, flowPolicy:flowPolicy(config),knowledgeInstructions:config.knowledgeOutput??{mode:'builtin'} };
  if (!readiness.ready) return { ...result, stage: 'needs_issue_information', missing: readiness.missing, nextAction: 'Read existing issue information and return only genuine missing business information. Do not invent values or create another issue.' };
  const testCases=issueTestCases(issue);
  if(enabled(config,'selfTest')&&config.requireIssueCases&&!testCases.length)return{...result,stage:'needs_issue_information',missing:['test_cases'],nextAction:'Read the issue and ask only for genuinely missing natural-language test actions and expected outcomes. Do not invent business expectations.'};
  result.testCases=testCases;
  const approval = await checkDesign(config, api, {...work,assessment});
  let route = approval.route ?? classifyTask(config,issue,assessment);
  let revision = approval.revision;
  if (approval.route?.level === 'light' && codeCommitSha) {
    const target = await api.branch(config.codeRepository,result.targetBranch);
    try {
      await verifyLightScope(config,api,approval.route,target.commit.id,codeCommitSha);
    } catch (error) {
      if (!(error instanceof ScopeChange)) throw error;
      revision = error.message;
      const paths = [...new Set(error.paths)];
      route = classifyTask(config,issue,{kind:route.assessment.kind,risk:paths.length>100?'high':'normal',
        paths:paths.slice(0,100),reason:revision});
    }
  }
  if (revision) {
    if (route?.level === 'light') route = classifyTask(config,issue,{...route.assessment,risk:'normal'});
    return {...result,stage:'prepare_design',route,revision,previousDesignReference:approval.designReference,
      nextTool:'devrelay_prepare_task_plan',nextArguments:{...work,...(route?{assessment:route.assessment}:{})},
      designContext:enabled(config,'knowledgeRead')?await loadDesignContext(config,api,{query:issue.title}):{skipped:true},
      nextAction:'Reuse this task and branch. Refresh effective knowledge, revise scope and verification, submit the full design and wait for enabled approval before continuing.'};
  }
  if (route) {
    result.route = route;
    result.flowPolicy = taskPolicy(result.flowPolicy,route);
  }
  if (!approval.readyForDevelopment) {
    const { reviews } = await matchingReviews(config, api, work, 'Design');
    const pending = reviews.find(m => m.state === 'opened');
    if (!pending && route?.level === 'light') {
      return {...result,stage:'prepare_verification_plan',
        designContext:enabled(config,'knowledgeRead')?await loadDesignContext(config,api,{query:issue.title+'\n'+(issue.description??'')}):{skipped:true},
        nextTool:'devrelay_prepare_task_plan',nextArguments:{...work,assessment:route.assessment},
        nextAction:'Check current knowledge and code. Supply scope and applicable casePlans only. The service generates a concise verification plan. Verify the fix and normal behavior, then retain actual evidence.'};
    }
    if (!pending && route) result.nextArguments={...work,assessment:route.assessment};
    return pending ? { ...result, stage: 'awaiting_design_merge', designMergeRequest: pending.web_url, nextTool: 'devrelay_wait_for_review', nextArguments: { ...work,deliveryRequested,sourceBranch,codeCommitSha }, nextAction: 'Show the review link and keep waiting while the AI session is active. Do not implement before approval. After approval automatically continue implementation; do not ask whether to continue.' } : { ...result, stage: enabled(config,'design')?'prepare_design':'prepare_verification_plan', designContext: enabled(config,'knowledgeRead')?await loadDesignContext(config,api,{query:issue.title+'\n'+(issue.description??'')}):{skipped:true,reason:'knowledgeRead node disabled'}, nextTool: 'devrelay_prepare_task_plan', nextAction: 'Read flowPolicy and knowledgeInstructions first. When design is disabled, create only the minimal work/verification record, without a design review wait; when knowledgeRead is disabled do not load central knowledge. Otherwise automatically read approved business semantics, constraints, reusable capabilities, interfaces, cross-feature relations and current effective decisions; never read task history; inspect actual code and test cases, cite the sources in the new design. Follow .devrelay/design-rules.md: state the design basis, an explicit implementation approach (entry point, overall flow, reuse, rationale and scope), key design with pseudocode and exception handling, and impact/verification mapped to acceptance criteria; map every returned test case into casePlans with implementation and approved executable expectations, then submit it. Derive scope and criterion references from the issue; do not ask the user for internal identifiers.' };
  }
  const resumed=await resumeWork(config,api,work);
  const base = { ...result, latestTestResult:resumed.latestTestResult, knowledgeNeedsReview:resumed.knowledgeNeedsReview, designReference: approval.designReference, scope: approval.scope, acceptanceCriteria: approval.acceptanceCriteria, testPlan:approval.testPlan };
  if(!enabled(config,'codeReview'))return{...base,stage:'local_work_only',skipped:true,nextAction:'Code review and automatic code publication are disabled. Continue local implementation and validation; do not commit, push, create delivery receipts or code MRs automatically. Publish only on a separate explicit user request, after synchronizing remote branches and asking the user about conflicts.'};
  if(deliveryRequested&&!codeCommitSha)return{...base,stage:'publish_feature_branch',nextExecutor:'local-ai',localPublish:{script:'.devrelay/publish-feature.mjs',...work,sourceBranch:sourceBranch??null,suggestedSourceBranch:result.suggestedSourceBranch,expectedHead:'read actual local HEAD',paths:'select only current task files; preserve unrelated changes',message:issueTitle('feature',issue)},nextArguments:{...work,deliveryRequested:true,sourceBranch},nextAction:'The user requested delivery or the agreed implementation is complete. Do not return to coding or stop at local tests. The current AI must inspect Git, fetch remote main and the target branch, safely update local main, merge the fetched bases locally, stop and ask the user on conflicts, rerun affected checks, then commit the task files on the current feature branch, push that branch and verify the remote SHA (use .devrelay/publish-feature.mjs or equivalent Git operations). Call devrelay_continue_issue with deliveryRequested=true, sourceBranch and the verified codeCommitSha; complete enabled self-test and knowledge gates, prepare evidence and call devrelay_submit_code_mr. Reuse existing authorization for feature push and MR creation; ask only for genuinely missing authorization or credentials. Never push integration/release or merge the MR.'};
  if(sourceBranch&&[config.integrationBranch,config.releaseBranch].includes(sourceBranch))throw Error('Delivery must use a feature branch, never integration/release');
  if(codeCommitSha&&sourceBranch){const published=await api.branch(config.codeRepository,sourceBranch);if(published.commit.id!==codeCommitSha)throw Error('Remote feature branch does not match codeCommitSha; commit, push and verify the current feature branch first');}
  if (!codeCommitSha) return { ...base, stage: 'implement_and_self_test', nextAction: 'Continue normal interactive coding with the developer-selected AI. Work incrementally as directed, allow discussion, previews and edits, and do not treat each turn or partial change as completion. When the user requests delivery or the agreed scope is actually complete, automatically run actual self-checks, fix failures, then call this tool with deliveryRequested=true to enter the explicit commit/push and MR handoff; do not stop at local checks or merely read an old HEAD; do not ask the user for the hash.' };
  const receipts = await matchingReviews(config, api, work, 'Receipt');
  for (const mr of receipts.reviews.filter(m => ['opened','merged'].includes(m.state))) {
    try {
      const data = await inspectReceipt(config, api, { ...work, codeCommitSha, completionReference: reference(config,mr), designReference: approval.designReference });
      return { ...base, stage: 'ready_for_code_mr', selfTestReportUrl:config.gitlabUrl+'/'+config.knowledgeRepository+'/-/blob/'+mr.sha+'/'+receipts.identity.folder+'/self-test.md', completionReference: reference(config,mr), coveredCriteria: data.acceptanceCriteria, nextTool: 'devrelay_submit_code_mr', ...(sourceBranch?{nextArguments:{...work,sourceBranch,expectedCodeCommitSha:codeCommitSha}}:{}), nextAction: 'Get and push the actual working branch as authorized, then submit the code MR. The AI supplies the branch and references itself. Human merge remains separate.' };
    } catch (e) { if (e.status && e.status !== 404) throw e; }
  }
  let selfTestEvidence;
  if(enabled(config,'selfTest')&&approval.testPlan){const run=await latestCaseSelfTest(config,api,{plan:approval.testPlan,designReference:approval.designReference,codeCommitSha});if(!run.ready)return{...base,stage:'execute_issue_cases',selfTest:run,nextTool:run.pipelineId&&!run.report&&!run.diagnostic?'devrelay_get_self_test':'devrelay_start_self_test',nextAction:'At this delivery boundary, use the developer AI to prepare .devrelay/self-test-execution.json and case harnesses, push the feature branch, and run actual case CI. Inspect results, fix failures and rerun on the exact final code SHA. Report blocked cases honestly; do not ask the user to operate internal commands.'};selfTestEvidence={pipelineId:run.pipelineId,jobId:run.jobId};}
  base.selfTestEvidence=selfTestEvidence;
  if(!enabled(config,'knowledgeUpdate'))return{...base,stage:'prepare_delivery_evidence',nextTool:'devrelay_prepare_delivery',nextAction:'Knowledge update is explicitly disabled. Prepare exact-code evidence; record this node as skipped, not passed.'};
  const { identity, reviews } = await matchingReviews(config, api, work, 'Knowledge');
  for (const mr of reviews.filter(m => ['opened','merged'].includes(m.state))) {
    const manifest = JSON.parse(await api.getRawFile(config.knowledgeRepository, identity.folder + '/knowledge.json', mr.sha));
    if (manifest.codeCommitSha !== codeCommitSha || manifest.designReference !== approval.designReference) continue;
    if (enabled(config,'knowledgeApproval')&&mr.state === 'opened') return { ...base, stage: 'awaiting_knowledge_merge', nextTool: 'devrelay_wait_for_review', nextArguments: { ...work, codeCommitSha, sourceBranch, deliveryRequested }, knowledgeMergeRequest: mr.web_url, knowledgeReference: reference(config,mr), nextAction: 'Knowledge changes have been submitted. Show their review link; once merged, automatically record the already-executed checks and prepare the code MR. Do not ask the user to manage references.' };
    return { ...base, stage: 'prepare_delivery_evidence', knowledgeReference: reference(config,mr), nextTool: 'devrelay_prepare_delivery', nextAction: 'Use the exact code SHA, approved design, published knowledge and real self-check evidence already collected. Fill all tool arguments automatically; then continue to submit the code MR.' };
  }
  if (route?.level === 'light') return {...base,stage:'prepare_delivery_evidence',nextTool:'devrelay_prepare_delivery',
    nextAction:'Compare current effective knowledge with the fix. If unchanged, pass knowledgeAssessment and reviewedKnowledge file digests with real test evidence. If affected, submit a knowledge bundle and follow the configured review first.'};
  return { ...base, stage: 'update_knowledge', nextTool: 'devrelay_propose_knowledge_bundle', nextAction: 'Apply mandatory flowPolicy.knowledgeStandards to every document and code comment. Use knowledgeInstructions (builtin/custom templates/prompt) to update affected knowledge; do not impose builtin structure on prompt/templates mode. Describe only confirmed current behavior, replace obsolete decisions in place, and remove stale rules and temporary development phases from documents and comments. Unconfirmed implementation deviations must be resolved in the current task, never promoted into business rules. Keep task history isolated from future AI context. Update affected existing knowledge files and indexes, and submit them to GitLab. Obtain the knowledge base SHA from the knowledge tools. If truly unchanged, prepare a precise no-change assessment and reviewed file digests. Do not require the user to request knowledge work separately.' };
}
export async function waitForDesign(config, api, { waitSeconds = 30, ...input }, { sleep = ms => new Promise(resolve => setTimeout(resolve,ms)) } = {}) {
  if (!Number.isFinite(waitSeconds) || waitSeconds < 0 || waitSeconds > 45) throw new Error('waitSeconds must be between 0 and 45');
  let remaining = waitSeconds * 1000;
  while (true) {
    const state = await continueIssue(config, api, input);
    if (!['awaiting_design_merge','awaiting_knowledge_merge'].includes(state.stage) || remaining <= 0) return { ...state, backgroundAgentStarted: false, waitingRequiresActiveAISession: true };
    const step = Math.min(remaining,5000);
    await sleep(step);remaining -= step;
  }
}
export async function submitCodeMR(config, api, { sourceBranch, expectedCodeCommitSha, ...input }) {
  assertNode(config,'codeReview');
  const work=workInput(input);
  const project = await api.project(config.codeRepository);
  const policy = branchPolicy(config,project);
  if (!sourceBranch || [policy.integration,policy.release].includes(sourceBranch)) throw new Error('Use the actual non-default working branch');
  const branch = await api.branch(config.codeRepository,sourceBranch);
  if(expectedCodeCommitSha&&branch.commit.id!==expectedCodeCommitSha)throw Error('Feature branch advanced after delivery evidence; recheck the final SHA');
  const state = await continueIssue(config,api,{...work,...(input.workId?{workId:input.workId}:{}),codeCommitSha:branch.commit.id});
  if (state.stage !== 'ready_for_code_mr') throw new Error('Code MR prerequisites are not ready: '+state.stage);
  const labels = {light:'轻量修复（自动验证计划，免设计审批）',standard:'常规开发',high:'高风险变更'};
  const routing = state.route ? 'DevRelay 任务分级：'+labels[state.route.level]+'\n\n' : '';
  const description = routing+(state.selfTestReportUrl?'自测报告：'+state.selfTestReportUrl+'\n\n':'')+formatMRAssociations(config,[{issueProject:config.issueProject,...work,scope:state.scope,acceptanceCriteria:state.coveredCriteria,designReference:state.designReference,completionReference:state.completionReference}]);
  const matches = await api.mergeRequestsByBranch(config.codeRepository,sourceBranch);
  const open = matches.find(m=>m.state==='opened'&&m.target_branch===policy.integration);
  if (open) {
    const { replaceMRAssociations } = await import('./associations.mjs');
    const prior = (open.description??'').replace(/^DevRelay 任务分级：.*\r?\n/gm,'');
    const updated = replaceMRAssociations(prior,description);
    if (updated !== open.description) await api.updateMergeRequestDescription(config.codeRepository,open.iid,updated);
    const named=await refreshReviewTitle(api,config.codeRepository,open,issueTitle('feature',state.issue));
    await api.createMRPipeline(config.codeRepository,open.iid);
    return finishCodeSubmission(config,api,named,branch.commit.id,true);
  }
  const mr=await api.createMergeRequest(config.codeRepository,{sourceBranch,targetBranch:policy.integration,title:issueTitle('feature',state.issue),description,labels:['devrelay-v2']});
  await api.createMRPipeline(config.codeRepository,mr.iid);
  return finishCodeSubmission(config,api,mr,branch.commit.id,false);
}

export async function finishCodeSubmission(config,api,mr,sha,reused) {
 const policy=branchPolicy(config,await api.project(config.codeRepository));
 if(mr.target_branch!==policy.integration || mr.target_branch===policy.release&&policy.releaseMode!=='gitlab-release')throw new Error('Code review must target the configured integration branch');
 const project=await api.project(config.codeRepository,true);
 if(!project.only_allow_merge_if_pipeline_succeeds)throw new Error('Enable GitLab successful-pipeline merge requirement before code review');
 const current=await api.mergeRequest(config.codeRepository,mr.iid);
 if(current.sha!==sha)throw new Error('Code changed before code review');
 if(current.merge_when_pipeline_succeeds)await api.request('POST',api.projectPath(project,'/merge_requests/'+mr.iid+'/cancel_merge_when_pipeline_succeeds'));
 return {stage:'awaiting_code_review',mergeRequest:mr.web_url,title:current.title,sourceBranch:current.source_branch,codeCommitSha:sha,suggestedMergeCommitMessage:current.title,targetBranch:policy.integration,reused,automaticallyMerged:false,requiresHumanReview:true,nextAction:'Show the GitLab MR for human review. Wait for an authorized reviewer to review and manually merge it into the integration branch after the required pipeline passes. Never approve, merge or queue automatic merge on behalf of the reviewer. The merge then triggers branch CI/CD and test handoff.'};
}
