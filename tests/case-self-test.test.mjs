import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createServer} from 'node:net';
import {fixture,sha} from './fixtures/iterative-fixture.mjs';
import {issueTestCases,makeTestPlan,caseDigest,validateSelfTestReport} from '../src/case-plan.mjs';
import {submitDesign,checkDesign,prepareDelivery,inspectReceipt} from '../src/iterative.mjs';
import {startCaseSelfTest,readCaseSelfTest} from '../src/case-evidence.mjs';
import {continueIssue} from '../src/issue-automation.mjs';
import {runCaseTests} from '../src/case-runner.mjs';

function caseFixture(){const f=fixture();f.config.requireIssueCases=true;f.issue.description+='\n## 测试用例\n### 用例：拒绝非法输入 AC-1\n操作：提交空正文。\n预期：返回 400 与明确错误。';const c=issueTestCases(f.issue)[0];f.designInput.casePlans=[{caseId:c.id,implementation:'在公共输入入口拒绝非法正文',verification:{driver:'http',request:{path:'/api/statistics',method:'POST',body:{text:''}},expectedDescription:'返回 400 并带有校验错误',expected:{status:400,body:{error:'invalid'}}}}];return f;}
async function approved(){const f=caseFixture();const d=await submitDesign(f.config,f.api,f.designInput);f.merge(d.mergeRequestIid);const a=await checkDesign(f.config,f.api,f.designInput);return{...f,approval:a};}
function evidence(f,overrides={}){
  const plan=f.approval.testPlan,actual={status:400,body:{error:'invalid'}},proof={driver:'http',actual,request:{url:'http://127.0.0.1:3000/api/statistics',method:'POST',body:{text:''}}};
  return{schemaVersion:1,producer:'devrelay-case-runner-v1',codeRepository:f.config.codeRepository,issueProject:f.config.issueProject,issueIid:1,workId:'round-1',codeCommitSha:sha(3),designReference:f.approval.designReference,pipelineId:88,jobId:99,planDigest:caseDigest(plan),environment:'http://127.0.0.1:3000',results:[{caseId:plan.cases[0].id,driver:'http',status:'passed',actual,evidence:proof,evidenceDigest:caseDigest(proof),startedAt:new Date().toISOString(),finishedAt:new Date().toISOString()}],...overrides};
}
function ci(f,report){
  const request=f.api.request;
  f.api.request=async(method,url,options)=>{
    if(url.endsWith('/pipelines/88'))return{id:88,sha:sha(3),source:'api',status:'success',web_url:'https://gitlab.invalid/pipeline/88'};
    if(url.endsWith('/pipelines/88/jobs'))return[{id:99,name:'devrelay-self-test',status:'success',allow_failure:false,commit:{id:sha(3)},pipeline:{id:88},started_at:'2026-11-30T00:00:00Z',finished_at:'2026-11-30T01:00:00Z'}];
    if(url.endsWith('/jobs/99/artifacts/devrelay-self-test/results.json'))return structuredClone(report);
    return request(method,url,options);
  };
}
test('natural-language issue cases get stable automatic IDs, explicit IDs and scope filtering',()=>{
  const f=caseFixture(),first=issueTestCases(f.issue);assert.equal(first.length,1);assert.match(first[0].id,/^TC-/);assert.match(first[0].source,/预期/);assert.deepEqual(issueTestCases({...f.issue,description:f.issue.description.replaceAll('\n','\r\n')}),first);
  f.issue.description+='\n### TC-2 AC-2 保持正常输入\n操作：提交正常正文。预期：返回 200。';assert.equal(issueTestCases(f.issue,['AC-1']).length,1);
  assert.equal(issueTestCases(f.issue).length,2);
});
test('design requires every issue case, appends reviewer-readable mapping and binds executable expectations',async()=>{
  const f=caseFixture();await assert.rejects(submitDesign(f.config,f.api,{...f.designInput,casePlans:[]}),/map every/);
  const d=await submitDesign(f.config,f.api,f.designInput);const snap=f.snapshots.get(d.reference.split('@')[1]);assert.ok(Object.keys(snap).some(p=>p.endsWith('/test-plan.json')));assert.match(Object.values(snap).find(v=>v.includes('## 用例与设计对应')),/拒绝非法正文/);
  f.merge(d.mergeRequestIid);assert.equal((await checkDesign(f.config,f.api,f.designInput)).testPlan.cases.length,1);
  f.issue.description=f.issue.description.replace('返回 400 与明确错误','返回 422 与明确错误');await assert.rejects(checkDesign(f.config,f.api,{...f.designInput,designReference:d.reference}),/scope has changed/);
});
test('missing natural-language cases is genuine missing information; normal continuation remains interactive',async()=>{
  const f=fixture();f.config.requireIssueCases=true;const state=await continueIssue(f.config,f.api,{issueIid:1});assert.equal(state.stage,'needs_issue_information');assert.deepEqual(state.missing,['test_cases']);
  const a=await approved();const next=await continueIssue(a.config,a.api,{issueIid:1});assert.equal(next.stage,'prepare_design'); // different workId, no fabricated default approval
});
test('case delivery rejects a bare passed claim, accepts matching real job proof and saves readable immutable reports',async()=>{
  const f=await approved();const report=evidence(f);ci(f,report);
  const input={...f.designInput,designReference:f.approval.designReference,codeCommitSha:sha(3),knowledgeAssessment:'Reviewed the unchanged input semantics for this validation-only work.',reviewedKnowledge:[{path:'ecosystem/global/semantics.md',digest:f.digest('# Shared semantics\nInput means the incoming domain value.\n')}]};
  await assert.rejects(prepareDelivery(f.config,f.api,{...input,tests:[{command:'said passed',status:'passed',evidence:'AI says it passed'}]}),/pipeline ID/);
  const r=await prepareDelivery(f.config,f.api,{...input,selfTestEvidence:{pipelineId:88,jobId:99}});const snapshot=f.snapshots.get(r.reference.split('@')[1]);const reportFile=Object.keys(snapshot).find(p=>p.endsWith('/self-test.md'));assert.match(snapshot[reportFile],/原始用例/);assert.match(snapshot[reportFile],/GitLab 流水线 88/);assert.ok(Object.keys(snapshot).some(p=>p.endsWith('/self-tests/88-99/results.json')));
  const inspected=await inspectReceipt(f.config,f.api,{issueIid:1,codeCommitSha:sha(3),completionReference:r.reference,designReference:f.approval.designReference});assert.equal(inspected.selfTest.reportDigest,caseDigest(report));
});
test('wrong code, stale plan, missing evidence, unexpected actual output and mock substitution cannot pass',async()=>{
  const f=await approved();for(const mutate of [r=>r.codeCommitSha=sha(4),r=>r.planDigest='wrong',r=>delete r.results[0].evidence,r=>r.results[0].actual.status=200,r=>r.results[0].driver='mock',r=>{r.results[0].evidence.request.url='http://127.0.0.1:3000/different-action';r.results[0].evidenceDigest=caseDigest(r.results[0].evidence);}]){const report=evidence(f);mutate(report);ci(f,report);await assert.rejects(readCaseSelfTest(f.config,f.api,{plan:f.approval.testPlan,designReference:f.approval.designReference,codeCommitSha:sha(3),pipelineId:88}));}
});
test('failed and blocked cases remain visible but block delivery, including retried old results',async()=>{
  const f=await approved();const report=evidence(f);report.results[0].status='blocked';report.results[0].reason='Browser runtime unavailable';ci(f,report);
  const visible=await readCaseSelfTest(f.config,f.api,{plan:f.approval.testPlan,designReference:f.approval.designReference,codeCommitSha:sha(3),pipelineId:88,allowIncomplete:true});assert.equal(visible.ready,false);assert.match(visible.markdown,/blocked/);
  await assert.rejects(readCaseSelfTest(f.config,f.api,{plan:f.approval.testPlan,designReference:f.approval.designReference,codeCommitSha:sha(3),pipelineId:88}),/blocked/);
});
test('pre-delivery CI starts before a code MR, pins feature SHA and never starts on release/integration',async()=>{
  const f=await approved();let calls=0;f.api.request=async(method,url,{body})=>{assert.equal(method,'POST');assert.equal(body.variables.find(v=>v.key==='DEVRELAY_SELF_TEST_ONLY').value,'1');calls++;return{id:88,sha:sha(2),web_url:'pipeline'};};
  const r=await startCaseSelfTest(f.config,f.api,{approval:f.approval,issueIid:1,workId:'round-1',sourceBranch:'feature/validation'});assert.equal(r.pipelineId,88);assert.equal(calls,1);
  for(const branch of ['main','production'])await assert.rejects(startCaseSelfTest(f.config,f.api,{approval:f.approval,issueIid:1,sourceBranch:branch}),/feature branch/);
});

test('runner performs real HTTP and real command execution, compares approved expectations and generates failure reports',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'devrelay-case-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const socket=createServer();await new Promise(r=>socket.listen(0,'127.0.0.1',r));const port=socket.address().port;await new Promise(r=>socket.close(r));
  await fs.writeFile(path.join(root,'app.mjs'),`import{createServer}from'node:http';createServer((req,res)=>{res.setHeader('Content-Type','application/json');res.end(JSON.stringify(req.url==='/health'?{ok:true}:{lines:3,emptyLines:1}));}).listen(${port},'127.0.0.1');`);
  await fs.writeFile(path.join(root,'case.mjs'),'console.log(JSON.stringify({checked:2+3}));');
  const f=caseFixture();f.issue.description+='\n### TC-2 AC-1 计算五\n操作：计算两数。预期：结果为五。';const cases=issueTestCases(f.issue);
  const plan=makeTestPlan(f.config,f.issue,['AC-1'],[{caseId:cases[0].id,implementation:'请求实际启动的应用接口',verification:{driver:'http',request:{path:'/stats'},expectedDescription:'总行数三且空行数一',expected:{status:200,body:{lines:3,emptyLines:1}}}},{caseId:'TC-2',implementation:'运行真实脚本并读取计算值',verification:{driver:'command',expectedDescription:'实际计算结果等于五',expected:{exitCode:0,output:{checked:5}}}}]);
  const identity={codeRepository:'eco/app',issueProject:'eco/issues',issueIid:1,designReference:'design',codeCommitSha:sha(3),pipelineId:1,jobId:2};
  const execution={schemaVersion:1,baseUrl:'http://127.0.0.1:'+port,service:{command:process.execPath,args:['app.mjs']},cases:{'TC-2':{command:process.execPath,args:['case.mjs']}}};
  const report=await runCaseTests({plan,identity,execution,root,outputDirectory:path.join(root,'results')});assert.ok(report.results.every(r=>r.status==='passed'));validateSelfTestReport(plan,report,identity);assert.equal(report.results[0].evidence.actual.body.emptyLines,1);assert.equal(report.results[1].actual.output.checked,5);assert.match(await fs.readFile(path.join(root,'results/self-test.md'),'utf8'),/预期结果/);
  const changed=structuredClone(plan);changed.cases=changed.cases.filter(c=>c.verification.driver==='command');changed.cases[0].verification.expected.output.checked=6;const failed=await runCaseTests({plan:changed,identity,execution:{schemaVersion:1,baseUrl:'http://127.0.0.1:'+port,cases:execution.cases},root,outputDirectory:path.join(root,'failed')});assert.equal(failed.results[0].status,'failed');
});
test('missing execution recipe produces honest blocked results instead of success',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'devrelay-case-blocked-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));const f=caseFixture();const plan=makeTestPlan(f.config,f.issue,['AC-1'],f.designInput.casePlans);const r=await runCaseTests({plan,identity:{},execution:null,root,outputDirectory:root});assert.equal(r.results[0].status,'blocked');assert.equal(r.results[0].evidence,undefined);
});

test('runtime allows declared business credentials while withholding workflow tokens from case scripts',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'devrelay-case-env-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
  for(const[key,value]of Object.entries({GITLAB_TOKEN:'fixture-workflow-credential',DB_PASSWORD:'fixture-business-credential'})){const old=process.env[key];process.env[key]=value;t.after(()=>{if(old===undefined)delete process.env[key];else process.env[key]=old;});}
  await fs.writeFile(path.join(root,'case.mjs'),'console.log(JSON.stringify({business:Boolean(process.env.DB_PASSWORD),workflow:Boolean(process.env.GITLAB_TOKEN)}));');
  const issue={iid:1,description:'## 测试用例\n用例：检查运行时变量隔离\n操作：启动用例进程。预期：仅传必要业务变量。'};
  const c=issueTestCases(issue)[0],plan=makeTestPlan({requireIssueCases:true,issueProject:'eco/issues'},issue,[],[{caseId:c.id,implementation:'按业务白名单构造子进程环境',verification:{driver:'command',expectedDescription:'业务变量存在但工作流变量不可见',expected:{exitCode:0,output:{business:true,workflow:false}}}}]);
  const r=await runCaseTests({plan,identity:{},root,outputDirectory:path.join(root,'result'),execution:{schemaVersion:1,envKeys:['DB_PASSWORD','GITLAB_TOKEN'],cases:{[c.id]:{command:process.execPath,args:['case.mjs']}}}});assert.equal(r.results[0].status,'passed');assert.equal(r.results[0].actual.output.workflow,false);
});

test('missing CI report returns a diagnostic instead of silently accepting or retrying a successful-looking job',async()=>{
  const f=await approved();ci(f,evidence(f));const original=f.api.request;f.api.request=async(method,url,options)=>{if(url.endsWith('/results.json')){const e=new Error('missing report');e.status=404;throw e;}if(url.endsWith('/error.json'))return{error:'Runtime is unavailable'};return original(method,url,options);};
  const r=await readCaseSelfTest(f.config,f.api,{plan:f.approval.testPlan,designReference:f.approval.designReference,codeCommitSha:sha(3),pipelineId:88,allowIncomplete:true});assert.equal(r.ready,false);assert.equal(r.status,'failed');assert.match(r.diagnostic.error,/Runtime/);
});
