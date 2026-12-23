import {workInput,workIdentity} from './work-item.mjs';
import {caseDigest,validateSelfTestReport,renderSelfTest} from './case-plan.mjs';
import {branchPolicy} from './branch-policy.mjs';

export async function startCaseSelfTest(config,api,{approval,issueIid,task,workId='default',sourceBranch}){
  if(!approval.readyForDevelopment||!approval.testPlan)throw new Error('An approved case-aware design is required');
  const work=workInput({issueIid,task});workIdentity(config,work.issueIid??work.task,workId);
  if(approval.testPlan.taskId!==task?.id||approval.testPlan.issueIid!==issueIid)throw Error('Self-test plan belongs to another issue or task');
  const p=await api.project(config.codeRepository),policy=branchPolicy(config,p);
  if(!sourceBranch||[policy.integration,policy.release].includes(sourceBranch))throw new Error('Run pre-delivery self-tests on the pushed feature branch');
  const sha=(await api.branch(config.codeRepository,sourceBranch)).commit.id;
  const variables=Object.entries({DEVRELAY_SELF_TEST_ONLY:'1',...(task?{DEVRELAY_SELF_TEST_TASK:JSON.stringify(task)}:{DEVRELAY_SELF_TEST_ISSUE:String(issueIid)}),DEVRELAY_SELF_TEST_WORK:workId,DEVRELAY_SELF_TEST_DESIGN:approval.designReference}).map(([key,value])=>({key,value}));
  const pipeline=await api.request('POST',api.projectPath(p,'/pipeline'),{body:{ref:sourceBranch,variables}});
  if(pipeline.sha!==sha)throw new Error('Feature branch moved while starting self-test; use the actual new version');
  return{pipelineId:pipeline.id,codeCommitSha:sha,url:pipeline.web_url,nextTool:'devrelay_get_self_test',nextArguments:{...workInput({issueIid,task}),workId,pipelineId:pipeline.id},nextAction:'Read the actual case results when the job completes. Fix failures or missing runtime setup; never replace blocked cases with passed statements.'};
}

export async function readCaseSelfTest(config,api,{plan,designReference,codeCommitSha,pipelineId,jobId,allowIncomplete=false}){
  if(!Number.isSafeInteger(pipelineId)||pipelineId<1)throw new Error('Actual self-test pipeline ID is required');
  const p=await api.project(config.codeRepository);
  const pipeline=await api.request('GET',api.projectPath(p,'/pipelines/'+pipelineId));
  if(pipeline.sha!==codeCommitSha||!['api','web'].includes(pipeline.source))throw new Error('Self-test pipeline must execute the exact feature code version');
  const jobs=await api.request('GET',api.projectPath(p,'/pipelines/'+pipelineId+'/jobs'),{query:{per_page:100,include_retried:false}});
  const job=jobs.find(j=>j.name==='devrelay-self-test'&&(!jobId||j.id===jobId));
  if(!job||!['success','failed'].includes(job.status))return{ready:false,status:job?.status??'missing_job',pipelineId,url:pipeline.web_url,nextAction:'Wait for the self-test job, or install the case-aware CI job on the feature branch. No execution result has been accepted.'};
  if(!allowIncomplete&&job.status!=='success')throw new Error('Self-test job failed; inspect the actual report and fix cases before delivery');
  if(job.allow_failure||job.commit?.id!==codeCommitSha||job.pipeline?.id!==pipelineId||!job.started_at||!job.finished_at)throw new Error('Self-test job execution metadata is missing or mismatched');
  if(!allowIncomplete&&pipeline.status!=='success')throw new Error('Self-test pipeline is not successful');
  let report;
  try{report=await api.request('GET',api.projectPath(p,'/jobs/'+job.id+'/artifacts/devrelay-self-test/results.json'));}catch(e){
    if(!allowIncomplete||e.status!==404)throw e;
    let diagnostic;try{diagnostic=await api.request('GET',api.projectPath(p,'/jobs/'+job.id+'/artifacts/devrelay-self-test/error.json'));}catch{}
    return{ready:false,status:'failed',pipelineId,jobId:job.id,url:pipeline.web_url,diagnostic:diagnostic??{error:'Self-test artifact is missing; inspect the actual job log and rerun'},nextAction:'Fix the job/runtime failure before creating a new self-test round. No passing result was accepted.'};
  }
  const identity={codeRepository:config.codeRepository,issueProject:config.issueProject,...(plan.taskId?{taskId:plan.taskId}:{issueIid:plan.issueIid}),codeCommitSha,designReference,pipelineId,jobId:job.id};
  validateSelfTestReport(plan,report,identity,{allowIncomplete});
  if(!allowIncomplete&&report.results.some(r=>r.status!=='passed'))throw new Error('All required self-test cases must pass');
  return{ready:pipeline.status==='success'&&job.status==='success'&&report.results.every(r=>r.status==='passed'),status:job.status,pipelineId,jobId:job.id,url:pipeline.web_url,report,reportDigest:caseDigest(report),markdown:renderSelfTest(plan,{...report,jobUrl:config.gitlabUrl+'/'+config.codeRepository+'/-/jobs/'+job.id})};
}

export async function latestCaseSelfTest(config,api,{plan,designReference,codeCommitSha}){
  const p=await api.project(config.codeRepository);
  const pipelines=await api.request('GET',api.projectPath(p,'/pipelines'),{query:{sha:codeCommitSha,source:'api',per_page:30}});
  for(const pipeline of pipelines){
    try{const result=await readCaseSelfTest(config,api,{plan,designReference,codeCommitSha,pipelineId:pipeline.id,allowIncomplete:true});if(result.report||result.diagnostic||['running','pending','created','preparing'].includes(result.status))return result;}catch(e){if(e.status&&e.status!==404)throw e;}
  }
  return{ready:false,status:'not_run',codeCommitSha};
}
