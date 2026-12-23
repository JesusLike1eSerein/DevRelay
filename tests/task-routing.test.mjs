import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture,sha} from './fixtures/iterative-fixture.mjs';
import {normalizeConfig} from '../src/config.mjs';
import {continueIssue} from '../src/issue-automation.mjs';
import {submitDesign,checkDesign,prepareDelivery,reviewIterativeMR,inspectReceipt,workIdentity} from '../src/iterative.mjs';
import {formatMRAssociations} from '../src/associations.mjs';

const assessment = {kind:'fix',risk:'low',paths:['ui/label.css'],reason:'仅修复标签溢出，不改变业务行为'};
const work = {issueIid:1};
const plan = {...work,assessment,scope:'修复标签显示溢出'};
const diff = path => ({old_path:path,new_path:path});
function setup(){
  const f=fixture();
  f.config.workflow={taskRouting:{lowRiskPaths:['ui/'],highRiskPaths:['ui/admin/']}};
  f.changes=[diff('ui/label.css')];
  const request=f.api.request;
  f.api.request=async(method,path,opts)=>{
    if(method==='PUT' && path.endsWith('/merge_requests/10')){
      f.reviewers=opts.body.reviewer_ids;
      return {};
    }
    if(path.endsWith('/repository/compare')){
      assert.deepEqual(opts.query,{from:sha(2),to:sha(3),straight:false});
      return {commit:{id:sha(3)},diffs:f.changes,...f.compare};
    }
    if(path.endsWith('/merge_requests/42/changes')){
      return {sha:sha(3),target_branch:'main',changes:f.changes,...f.mrChanges};
    }
    return request(method,path,opts);
  };
  return f;
}
const evidence = (f,d) => ({...work,designReference:d.reference,codeCommitSha:sha(3),
  tests:[{command:'ui test',status:'passed',evidence:'标签显示与正常输入测试通过'}],
  knowledgeAssessment:'核对输入语义，标签样式修改不改变现有输入含义或处理行为。',
  reviewedKnowledge:[{path:'ecosystem/global/semantics.md',digest:f.digest('# Shared semantics\nInput means the incoming domain value.\n')}]});

test('prototype is isolated before issue checks, and cannot enter delivery',async()=>{
  const {config}=setup();
  const api=new Proxy({},{get(){throw Error('unexpected API');}});
  const state=await continueIssue(config,api,{requestType:'prototype'});
  assert.equal(state.stage,'prototype');
  assert.equal(state.developmentStarted,false);
  assert.equal(state.task,undefined);
  await assert.rejects(continueIssue(config,api,{requestType:'prototype',deliveryRequested:true}),/cannot publish/);
  assert.equal((await continueIssue(config,api,{assessment})).stage,'needs_issue_information');
});

test('routing requires an explicit project scope, enabled checks and a justified low-risk task',async()=>{
  const {config,api}=setup();
  for(const scope of ['','/','../ui','ui//','ui/*','ui\\test']){
    assert.throws(()=>normalizeConfig({...config,workflow:{taskRouting:{lowRiskPaths:[scope]}}}),/taskRouting/);
  }
  for(const node of ['designApproval','selfTest','codeReview']){
    assert.throws(()=>normalizeConfig({...config,workflow:{...config.workflow,nodes:{[node]:false}}}),/taskRouting/);
  }
  for(const [change,level] of [[{paths:['ui/admin/button.css']},'high'],[{risk:'high'},'high'],
    [{paths:['ui/permissions.js']},'high'],[{paths:['ui2/label.css']},'standard'],
    [{kind:'feature'},'standard'],[{paths:[]},'standard'],[{reason:''},'standard']]){
    const state=await continueIssue(config,api,{...work,assessment:{...assessment,...change}});
    assert.equal(state.route.level,level);
    assert.equal(state.stage,'prepare_design');
  }
  delete config.workflow;
  assert.equal((await continueIssue(config,api,plan)).stage,'prepare_design');
  await assert.rejects(submitDesign(config,api,plan),/design are required/);
});

test('a light plan needs no design prose or manager merge, but still requires tests, knowledge and code review',async()=>{
  const f=setup(), {config,api}=f;
  const start=await continueIssue(config,api,plan);
  assert.equal(start.stage,'prepare_verification_plan');
  assert.deepEqual(start.flowPolicy.skipped,['design','designApproval']);
  assert.ok(start.designContext.files.length);
  const d=await submitDesign(config,api,{...start.nextArguments,scope:plan.scope});
  assert.equal(d.reviewSkipped,true);
  assert.equal(f.mrs.get(d.mergeRequestIid).state,'opened');
  assert.equal((await continueIssue(config,api,work)).stage,'implement_and_self_test');
  const input=evidence(f,d);
  await assert.rejects(prepareDelivery(config,api,{...input,tests:[]}),/passing checks/);
  await assert.rejects(prepareDelivery(config,api,{...input,reviewedKnowledge:[]}),/assessment/);
  const receipt=await prepareDelivery(config,api,input);
  const next=await continueIssue(config,api,receipt.nextArguments);
  assert.equal(next.stage,'ready_for_code_mr');
  const entry={...work,issueProject:config.issueProject,acceptanceCriteria:next.coveredCriteria,scope:plan.scope,
    designReference:d.reference,completionReference:receipt.reference};
  const mr={iid:42,sha:sha(3),target_branch:'main',description:formatMRAssociations(config,[entry])};
  assert.equal((await reviewIterativeMR(config,api,mr)).issues[0].route.level,'light');
  for(const changes of [{overflow:true},{sha:sha(2)},{changes:[{old_path:'private/x',new_path:'ui/label.css'}]}]){
    f.mrChanges=changes;
    await assert.rejects(reviewIterativeMR(config,api,mr),/incomplete|stale/i);
  }
  const snap=f.snapshots.get(receipt.reference.split('@')[1]);
  const file=workIdentity(config,1).folder+'/receipt.json';
  const original=JSON.parse(snap[file]);
  original.flowPolicy.nodes.selfTest=false;
  snap[file]=JSON.stringify(original);
  await assert.rejects(inspectReceipt(config,api,{...entry,codeCommitSha:sha(3)}),/snapshot/);
});

test('required issue cases cannot be omitted or replaced by unreviewed mocks in light work',async()=>{
  const f=setup(),{config,api,issue,mrs}=f;
  config.requireIssueCases=true;
  issue.description+='\n## 测试用例\n### TC-1\n检查长标签不遮挡旁边的控件。';
  await assert.rejects(submitDesign(config,api,plan),/map every/);
  const mapping={caseId:'TC-1',implementation:'执行标签布局测试',verification:{driver:'mock',
    expectedDescription:'标签未遮挡控件',expected:{exitCode:0,output:{overlap:false}}}};
  await assert.rejects(submitDesign(config,api,{...plan,casePlans:[mapping]}),/full reviewed design/);
  assert.equal(mrs.size,0);
  mapping.verification.driver='command';
  const d=await submitDesign(config,api,{...plan,casePlans:[mapping]});
  assert.equal((await checkDesign(config,api,work)).testPlan.cases[0].id,'TC-1');
  await assert.rejects(prepareDelivery(config,api,evidence(f,d)),/pipelineId|pipeline/i);
});

test('scope growth promotes the same work and reuses the open plan for manager review',async()=>{
  const f=setup(),{config,api}=f;
  const d=await submitDesign(config,api,plan);
  const input=evidence(f,d);
  for (const compare of [{compare_timeout:true},{diffs:[]},{diffs:[{...diff('ui/label.css'),collapsed:true}]}]){
    f.compare=compare;
    await assert.rejects(prepareDelivery(config,api,input),/incomplete/i);
  }
  f.compare={};
  f.changes.push(diff('ui/admin/switch.js'));
  const promoted=await continueIssue(config,api,{...work,codeCommitSha:sha(3)});
  assert.equal(promoted.stage,'prepare_design');
  assert.equal(promoted.route.level,'high');
  await assert.rejects(prepareDelivery(config,api,input),/scope changed/);
  const revision=await submitDesign(config,api,{...f.designInput,...promoted.nextArguments,workId:'default'});
  assert.equal(revision.mergeRequestIid,d.mergeRequestIid);
  assert.equal(revision.readyForDevelopment,false);
  assert.deepEqual(f.reviewers,[10]);
  await assert.rejects(submitDesign(config,api,plan),/downgrade/);
  assert.equal((await continueIssue(config,api,work)).stage,'awaiting_design_merge');
  await assert.rejects(checkDesign(config,api,{...work,designReference:d.reference}),/stale/);
  f.merge(revision.mergeRequestIid);
  assert.equal((await continueIssue(config,api,work)).stage,'implement_and_self_test');
});

test('scope reassessment or project policy changes invalidate a light plan before publication',async()=>{
  const {config,api,issue}=setup();
  const d=await submitDesign(config,api,plan);
  const revised=await continueIssue(config,api,{...work,assessment:{...assessment,risk:'high'}});
  assert.equal(revised.route.level,'high');
  assert.equal(revised.stage,'prepare_design');
  config.workflow.taskRouting.lowRiskPaths=['styles/'];
  await assert.rejects(checkDesign(config,api,{...work,designReference:d.reference}),/policy changed/);
  config.workflow.taskRouting.lowRiskPaths=['ui/'];
  issue.title='更改用户权限';
  const state=await continueIssue(config,api,plan);
  assert.equal(state.route.level,'high');
  assert.equal(state.stage,'prepare_design');
});
