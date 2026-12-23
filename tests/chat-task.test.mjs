import test from 'node:test';
import assert from 'node:assert/strict';
import {Client} from '@modelcontextprotocol/client';
import {fixture,sha} from './fixtures/iterative-fixture.mjs';
import {makeServer} from '../src/server.mjs';
import {continueIssue,waitForDesign,submitCodeMR} from '../src/issue-automation.mjs';
import {workIdentity,submitDesign,checkDesign,proposeKnowledgeBundle,prepareDelivery,inspectReceipt,reviewIterativeMR,digest,resumeWork} from '../src/iterative.mjs';
import {formatMRAssociations,parseMRAssociations} from '../src/associations.mjs';
import {makeTestPlan,caseDigest} from '../src/case-plan.mjs';
import {startCaseSelfTest,readCaseSelfTest} from '../src/case-evidence.mjs';
import {createCloudHandoff,recordCloudAcceptance,recordBlock} from '../src/cloud-flow.mjs';
import {fixture as cloudFixture} from './fixtures/cloud-cycle-fixture.mjs';

function chatFixture(){
  const f=fixture();f.config.workflow={nodes:{issue:false,selfTest:false}};
  f.api.getIssue=async()=>{throw Error('A chat task must never read or create a GitLab issue');};
  f.api.listIssueNotes=async()=>{throw Error('A chat task has no issue notes');};
  f.api.listProjectMergeRequests=async()=>[];
  f.api.listMergeRequestNotes=async()=>[];
  return f;
}
const requirements={title:'输入校验',description:'修复空输入校验，正常输入保持原有结果。'};
const planInput=task=>({task,scope:'修复输入校验并保留正常输入结果',designMarkdown:'# 输入校验方案\n\n在现有入口校验空值，复用原有错误处理；正常值沿用现有流程，验证空值和正常值。'});

test('discussion exits without project calls or development artifacts regardless of node switches',async()=>{
  for(const issue of [true,false]){
    const f=chatFixture();f.config.workflow.nodes.issue=issue;
    const api=new Proxy({},{get(){throw Error('Discussion cannot call development services');}});
    const result=await continueIssue(f.config,api,{requestType:'discussion'});
    assert.equal(result.stage,'discussion');assert.equal(result.developmentStarted,false);
    assert.equal(result.nextTool,undefined);assert.equal(result.task,undefined);assert.equal(f.mrs.size,0);
  }
});

test('enabled issue node blocks missing or invalid issues before design and direct tools reject chat identities',async()=>{
  const f=fixture();
  assert.equal((await continueIssue(f.config,f.api,{})).stage,'needs_issue_information');
  assert.equal((await continueIssue(f.config,f.api,{task:requirements})).stage,'needs_issue_information');
  const task={id:'blocked-task',...requirements};
  await assert.rejects(submitDesign(f.config,f.api,planInput(task)),/eligible GitLab issue/);
  f.issue.assignees=[];
  const result=await continueIssue(f.config,f.api,{issueIid:1});assert.equal(result.stage,'needs_issue_information');assert.equal(f.mrs.size,0);
  await assert.rejects(submitDesign(f.config,f.api,f.designInput),/prerequisites missing/);
});

test('chat development reuses one identity through design approval, knowledge approval, receipt and online code review',async()=>{
  const f=chatFixture();
  const start=await continueIssue(f.config,f.api,{task:requirements});
  assert.equal(start.stage,'prepare_design');assert.ok(start.task.id);assert.ok(start.suggestedSourceBranch.startsWith('feature/task-'));
  const task=start.task,input=planInput(task);
  assert.deepEqual(start.nextArguments,{task});
  const design=await submitDesign(f.config,f.api,input);
  assert.equal((await continueIssue(f.config,f.api,{task})).stage,'awaiting_design_merge');
  const after=await waitForDesign(f.config,f.api,{task,waitSeconds:1},{sleep:async()=>f.merge(design.mergeRequestIid)});
  assert.equal(after.stage,'implement_and_self_test');assert.equal(after.task.id,task.id);
  assert.equal((await continueIssue(f.config,f.api,{task,deliveryRequested:true})).stage,'publish_feature_branch');
  assert.equal((await continueIssue(f.config,f.api,{task,codeCommitSha:sha(2)})).stage,'update_knowledge');
  const knowledge=await proposeKnowledgeBundle(f.config,f.api,{...input,designReference:after.designReference,codeCommitSha:sha(2),baseCommitSha:f.branches.get('main'),documents:[{path:'ecosystem/features/input.md',content:'# 输入校验\n入口拒绝空输入，正常输入保留现有行为。'}]});
  const pending=await continueIssue(f.config,f.api,{task,codeCommitSha:sha(2)});assert.equal(pending.stage,'awaiting_knowledge_merge');assert.deepEqual(pending.nextArguments.task,task);
  await assert.rejects(prepareDelivery(f.config,f.api,{task,designReference:after.designReference,codeCommitSha:sha(2),knowledgeReference:knowledge.reference}),/unmerged/);
  f.merge(knowledge.mergeRequestIid);
  const receipt=await prepareDelivery(f.config,f.api,{task,designReference:after.designReference,codeCommitSha:sha(2),sourceBranch:start.suggestedSourceBranch,knowledgeReference:knowledge.reference});
  assert.deepEqual(receipt.nextArguments.task,task);
  const ready=await continueIssue(f.config,f.api,{task,codeCommitSha:sha(2),sourceBranch:start.suggestedSourceBranch});assert.equal(ready.stage,'ready_for_code_mr');assert.deepEqual(ready.nextArguments.task,task);
  const create=f.api.createMergeRequest;
  f.api.createMergeRequest=async(p,x)=>{const mr=await create(p,x);f.mrs.get(mr.iid).sha=sha(2);return mr;};
  f.api.createMRPipeline=async()=>({id:50});
  f.api.project=async p=>({id:p,default_branch:'main',only_allow_merge_if_pipeline_succeeds:true});
  const submitted=await submitCodeMR(f.config,f.api,ready.nextArguments);
  assert.equal(submitted.stage,'awaiting_code_review');assert.equal(submitted.automaticallyMerged,false);assert.match(submitted.title,/功能 任务 输入校验/);assert.equal(submitted.title.includes('undefined'),false);
  const mr=[...f.mrs.values()].find(m=>m.web_url===submitted.mergeRequest);
  const entries=parseMRAssociations(f.config,mr).entries;assert.deepEqual(entries[0].task,task);assert.equal(entries[0].issueIid,undefined);
  assert.equal((await reviewIterativeMR(f.config,f.api,mr)).readyForReview,true);
  const snap=f.snapshots.get(receipt.reference.split('@')[1]);const data=JSON.parse(snap[workIdentity(f.config,task).folder+'/receipt.json']);assert.deepEqual(data.task,task);
});

test('task identity isolates projects and independent requests; changed requirements and wrong-task receipts are rejected',async()=>{
  const f=chatFixture();f.config.workflow.nodes.designApproval=false;f.config.workflow.nodes.knowledgeUpdate=false;
  const first=await continueIssue(f.config,f.api,{task:requirements}),second=await continueIssue(f.config,f.api,{task:requirements});
  assert.notEqual(first.task.id,second.task.id);
  assert.notEqual(workIdentity(f.config,first.task).key,workIdentity({...f.config,codeRepository:'other/app'},first.task).key);
  const input=planInput(first.task),design=await submitDesign(f.config,f.api,input);
  const stable=await continueIssue(f.config,f.api,{task:first.task});assert.equal(stable.stage,'implement_and_self_test');assert.equal(f.mrs.size,1);
  const receipt=await prepareDelivery(f.config,f.api,{...input,designReference:design.reference,codeCommitSha:sha(2)});
  const evidence={task:first.task,designReference:design.reference,completionReference:receipt.reference,codeCommitSha:sha(2)};
  await assert.rejects(inspectReceipt(f.config,f.api,{...evidence,task:second.task}),/wrong-work|does not match/);
  const changed={...first.task,description:'改为对正常输入也返回错误。'};
  await assert.rejects(checkDesign(f.config,f.api,{task:changed,designReference:design.reference}),/scope has changed/);
  await assert.rejects(inspectReceipt(f.config,f.api,{...evidence,task:changed},{historical:true}),/does not match/);
  await assert.rejects(continueIssue(f.config,f.api,{issueIid:1,task:first.task}),/never both/);
  await assert.rejects(continueIssue(f.config,f.api,{task:{...requirements,id:'../escape'}}),/internal task id/);
  const block=formatMRAssociations(f.config,[{issueProject:f.config.issueProject,task:first.task,scope:input.scope,acceptanceCriteria:[],designReference:design.reference,completionReference:receipt.reference}]);
  f.config.workflow.nodes.issue=true;
  assert.throws(()=>parseMRAssociations(f.config,{description:block}),/eligible GitLab issue/);
});

test('disabled issue checks still support actual issues and disabled design/knowledge nodes independently',async()=>{
  const f=fixture();f.config.workflow={nodes:{issue:false,design:false,knowledgeRead:false,selfTest:false,knowledgeUpdate:false}};
  f.issue.assignees=[];assert.equal((await continueIssue(f.config,f.api,{issueIid:1})).stage,'prepare_verification_plan');
  const task={id:'minimal-task',...requirements},d=await submitDesign(f.config,f.api,planInput(task));
  assert.equal(d.reviewSkipped,true);assert.equal((await continueIssue({...f.config}, {...f.api,listProjectMergeRequests:async()=>[]},{task})).stage,'implement_and_self_test');
});

test('chat task case self-tests retain exact task identity and cannot accept another task report',async()=>{
  const f=chatFixture();f.config.workflow.nodes.selfTest=true;f.config.requireIssueCases=true;
  const task={id:'case-task',...requirements,description:requirements.description+'\n## 测试用例\n### TC-1\n操作：检查输入。预期：校验成功。'};
  const issue={task,title:task.title,description:task.description};
  const mapping=[{caseId:'TC-1',implementation:'执行现有输入校验函数',verification:{driver:'command',expectedDescription:'校验结果为 true',expected:{exitCode:0,output:{ok:true}}}}];
  const plan=makeTestPlan(f.config,issue,[],mapping);assert.equal(plan.taskId,task.id);assert.equal(plan.issueIid,undefined);
  const d=await submitDesign(f.config,f.api,{...planInput(task),casePlans:mapping});f.merge(d.mergeRequestIid);
  const approval=await checkDesign(f.config,f.api,{task});let variables;
  const actual={exitCode:0,output:{ok:true}},proof={driver:'command',actual,command:'node',args:['case.mjs']};
  const report={schemaVersion:1,producer:'devrelay-case-runner-v1',codeRepository:f.config.codeRepository,issueProject:f.config.issueProject,taskId:task.id,codeCommitSha:sha(2),designReference:approval.designReference,pipelineId:88,jobId:99,planDigest:caseDigest(plan),environment:'http://127.0.0.1',results:[{caseId:'TC-1',driver:'command',status:'passed',actual,evidence:proof,evidenceDigest:caseDigest(proof),startedAt:'2026-12-07T00:00:00Z',finishedAt:'2026-12-07T00:01:00Z'}]};
  const request=f.api.request;f.api.request=async(method,url,options)=>{
    if(method==='POST'&&url.endsWith('/pipeline')){variables=options.body.variables;return{id:88,sha:sha(2)};}
    if(url.endsWith('/pipelines/88'))return{id:88,sha:sha(2),source:'api',status:'success'};
    if(url.endsWith('/pipelines/88/jobs'))return[{id:99,name:'devrelay-self-test',status:'success',allow_failure:false,commit:{id:sha(2)},pipeline:{id:88},started_at:'start',finished_at:'finish'}];
    if(url.endsWith('/results.json'))return structuredClone(report);
    return request(method,url,options);
  };
  const started=await startCaseSelfTest(f.config,f.api,{task,approval,sourceBranch:'feature/chat'});
  assert.deepEqual(started.nextArguments.task,task);assert.equal(variables.some(v=>v.key==='DEVRELAY_SELF_TEST_ISSUE'),false);assert.deepEqual(JSON.parse(variables.find(v=>v.key==='DEVRELAY_SELF_TEST_TASK').value),task);
  const result=await readCaseSelfTest(f.config,f.api,{plan,designReference:approval.designReference,codeCommitSha:sha(2),pipelineId:88});assert.equal(result.ready,true);assert.match(result.markdown,/任务：case-task/);
  const receipt=await prepareDelivery(f.config,f.api,{task,designReference:approval.designReference,codeCommitSha:sha(2),selfTestEvidence:{pipelineId:88},knowledgeAssessment:'核对现有输入语义文件，此次校验未改变既有领域定义。',reviewedKnowledge:[{path:'ecosystem/global/semantics.md',digest:digest('# Shared semantics\nInput means the incoming domain value.\n')}]});
  assert.equal((await inspectReceipt(f.config,f.api,{task,designReference:approval.designReference,codeCommitSha:sha(2),completionReference:receipt.reference})).selfTest.report.taskId,task.id);
  report.taskId='different-task';await assert.rejects(readCaseSelfTest(f.config,f.api,{plan,designReference:approval.designReference,codeCommitSha:sha(2),pipelineId:88}),/identity mismatch/);
});

class MemoryTransport{async start(){}async send(message){queueMicrotask(()=>this.peer.onmessage?.(structuredClone(message)));}async close(){this.onclose?.();}static pair(){const a=new MemoryTransport(),b=new MemoryTransport();a.peer=b;b.peer=a;return[a,b];}}
test('MCP separates prototypes and passes a lightweight chat assessment through the plan schema',async()=>{
  const f=chatFixture();
  f.config.workflow={nodes:{issue:false},taskRouting:{lowRiskPaths:['ui/']}};
  const server=makeServer(f.config,f.api),client=new Client({name:'routing',version:'1.0.0'}),[a,b]=MemoryTransport.pair();
  await Promise.all([server.connect(b),client.connect(a)]);
  try {
    const call=async(name,args)=>{
      const r=await client.callTool({name,arguments:args});
      assert.notEqual(r.isError,true,r.content[0].text);
      return JSON.parse(r.content[0].text);
    };
    assert.equal((await call('devrelay_continue_issue',{requestType:'prototype'})).stage,'prototype');
    const assessment={kind:'style',risk:'low',paths:['ui/label.css'],reason:'仅调整标签间距'};
    const start=await call('devrelay_continue_issue',{task:{title:'标签间距',description:'调整标签间距'},assessment});
    assert.equal(start.stage,'prepare_verification_plan');
    const plan=await call('devrelay_prepare_task_plan',{...start.nextArguments,scope:'调整标签间距'});
    assert.equal(plan.reviewSkipped,true);
    const state=await call('devrelay_continue_issue',{task:start.task});
    assert.equal(state.route.level,'light');
    assert.equal(state.stage,'implement_and_self_test');
  }finally{await client.close();await server.close();}
});

test('actual MCP schemas accept a chat task without issue and carry the generated id through design and waiting',async()=>{
  const f=chatFixture(),server=makeServer(f.config,f.api),client=new Client({name:'chat-test',version:'1.0.0'}),[a,b]=MemoryTransport.pair();
  await Promise.all([server.connect(b),client.connect(a)]);
  try{
    const call=async(name,args)=>{const r=await client.callTool({name,arguments:args});assert.notEqual(r.isError,true,r.content[0].text);return JSON.parse(r.content[0].text);};
    assert.equal((await call('devrelay_continue_issue',{requestType:'discussion'})).stage,'discussion');
    const start=await call('devrelay_continue_issue',{task:requirements});
    const d=await call('devrelay_prepare_task_plan',planInput(start.task));
    const pending=await call('devrelay_wait_for_review',{task:start.task,waitSeconds:0});assert.equal(pending.stage,'awaiting_design_merge');
    f.merge(d.mergeRequestIid);assert.equal((await call('devrelay_check_development_gate',{task:start.task})).readyForDevelopment,true);
    assert.equal((await call('devrelay_check_issue_readiness',{task:start.task})).readiness.skipped,true);
  }finally{await client.close();await server.close();}
});


test('cloud handoff and QA attach chat-task feedback to code MRs, without touching issue notes',async()=>{
  const f=cloudFixture();f.config.workflow={nodes:{issue:false,codeReview:false}};
  const task={id:'cloud-task',...requirements};
  const entry={issueProject:f.config.issueProject,task,scope:'输入校验任务的已合并变更',acceptanceCriteria:[],designReference:'g/knowledge!10@'+'1'.repeat(40),completionReference:'g/knowledge!11@'+'2'.repeat(40)};
  const mr={iid:42,state:'merged',sha:'2'.repeat(40),merge_commit_sha:'2'.repeat(40),target_branch:'develop',source_branch:'feature/task-cloud-task',description:formatMRAssociations(f.config,[entry])};
  f.api.listProjectMergeRequests=async()=>[mr];
  f.api.getIssue=f.api.listIssueNotes=f.api.createIssueNote=async()=>{throw Error('No issue API for chat tasks');};
  const notes=[];f.api.listMergeRequestNotes=async(_p,i)=>notes.filter(n=>n.mr===i);f.api.createMergeRequestNote=async(_p,i,body)=>{const n={id:notes.length+1,mr:i,body};notes.push(n);return n;};
  const context={branch:'develop',commitSha:'2'.repeat(40),pipelineId:10,jobId:5};
  const handoff=await createCloudHandoff(f.config,f.api,context);assert.equal(handoff.data.contributions[0].task.id,task.id);assert.equal(notes.length,1);
  f.jobs.find(j=>j.id===5).status='success';f.artifacts.set('5/devrelay-handoff.json',handoff.data);
  f.jobs.find(j=>j.id===7).status='running';
  const accepted=await recordCloudAcceptance(f.config,f.api,{...context,jobId:7},{outcome:'rejected',findings:'空输入仍然进入旧处理路径。'});
  assert.equal(accepted.data.contributions[0].task.id,task.id);assert.equal(notes.length,2);
  await recordCloudAcceptance(f.config,f.api,{...context,jobId:7},{outcome:'rejected',findings:'空输入仍然进入旧处理路径。'});assert.equal(notes.length,2);
});

test('task continuation reads only CI-backed MR rejection feedback and requires an explicit repair resolution',async()=>{
  const f=chatFixture();f.config.workflow.nodes.designApproval=false;f.config.workflow.nodes.knowledgeUpdate=false;
  const task={id:'rejected-task',...requirements},design=await submitDesign(f.config,f.api,planInput(task));
  const receipt=await prepareDelivery(f.config,f.api,{task,designReference:design.reference,codeCommitSha:sha(2)});
  const entry={issueProject:f.config.issueProject,task,scope:'修复输入校验并保留正常输入',acceptanceCriteria:[],designReference:design.reference,completionReference:receipt.reference};
  f.api.listProjectMergeRequests=async()=>[{iid:42,description:formatMRAssociations(f.config,[entry])}];
  const data={codeRepository:f.config.codeRepository,issueProject:f.config.issueProject,outcome:'rejected',actor:'qa',ciJobId:77,pipelineId:88,testedCommitSha:sha(2),workIds:['default'],contributions:[{...entry,mergeRequestIid:42}],findings:'边界校验失败'};
  const note={id:99,body:'DevRelay-Cloud-Test: '+digest(data)+'\n\n'+recordBlock('devrelay-cloud-test',data)};
  f.api.listMergeRequestNotes=async()=>[note];const request=f.api.request;
  f.api.request=async(method,url,options)=>{if(url.endsWith('/jobs/77'))return{name:'devrelay-reject',status:'success',user:{username:'qa'},pipeline:{id:88},commit:{id:sha(2)}};if(url.endsWith('/pipelines/88/jobs'))return[];return request(method,url,options);};
  const resumed=await resumeWork(f.config,f.api,{task});assert.equal(resumed.knowledgeNeedsReview,true);assert.equal(resumed.latestTestResult.noteId,99);
  await assert.rejects(prepareDelivery(f.config,f.api,{task,designReference:design.reference,codeCommitSha:sha(2)}),/latest trusted test rejection/);
  await assert.rejects(inspectReceipt(f.config,f.api,{task,designReference:design.reference,codeCommitSha:sha(2),completionReference:receipt.reference}),/newer test rejection/);
  assert.ok((await prepareDelivery(f.config,f.api,{task,designReference:design.reference,codeCommitSha:sha(2),feedbackResolution:{testNoteId:99,explanation:'已修复边界判断并核对空输入与正常输入的实际处理结果。'}})).reference);
  f.api.request=async(method,url,options)=>url.endsWith('/jobs/77')?{name:'devrelay-reject',status:'success',user:{username:'other'},pipeline:{id:88},commit:{id:sha(2)}}:request(method,url,options);
  assert.equal((await resumeWork(f.config,f.api,{task})).latestTestResult,null);
});


test('real MCP entry and write tools honor a fully disabled workflow without GitLab access',async()=>{
 const f=chatFixture();const {nodeNames}=await import('../src/flow-policy.mjs');f.config.workflow.nodes=Object.fromEntries(nodeNames.map(n=>[n,false]));
 const api=new Proxy({},{get(){throw Error('No GitLab access while workflow is disabled');}}),server=makeServer(f.config,api),client=new Client({name:'disabled-test',version:'1.0.0'}),[a,b]=MemoryTransport.pair();await Promise.all([server.connect(b),client.connect(a)]);
 try{for(const [name,args]of [['devrelay_continue_issue',{deliveryRequested:true}],['devrelay_prepare_task_plan',planInput({id:'disabled',...requirements})],['devrelay_submit_code_mr',{task:{id:'disabled',...requirements},sourceBranch:'feature/disabled'}]]){const r=await client.callTool({name,arguments:args});assert.notEqual(r.isError,true,r.content[0].text);const data=JSON.parse(r.content[0].text);assert.equal(data.stage,'workflow_disabled');assert.equal(data.nextTool,undefined);}}
 finally{await client.close();await server.close();}
});
