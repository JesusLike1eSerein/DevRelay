import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import YAML from 'yaml';
import {nodeNames,enabled,flowPolicy,policyDigest,validateFlowPolicy} from '../src/flow-policy.mjs';
import {branchPolicy} from '../src/branch-policy.mjs';
import {normalizeConfig} from '../src/config.mjs';
import {fixture,sha} from './fixtures/iterative-fixture.mjs';
import {submitDesign,checkDesign,prepareDelivery,inspectReceipt,proposeKnowledgeBundle} from '../src/iterative.mjs';
import {continueIssue} from '../src/issue-automation.mjs';
import {adapterPipeline,extendExistingCI,parseExistingCI} from '../scripts/existing-ci-install.mjs';
import {onboardProject} from '../scripts/onboard-project.mjs';
import {configureWizard} from '../scripts/project-setup.mjs';
function cfg(){return{...fixture().config,integrationBranch:'main',releaseBranch:'main',autoMergeTesting:false,releaseVersion:{prefix:'v',initial:'0.1.0',bump:'patch'},workflow:{releaseMode:'gitlab-release',nodes:Object.fromEntries(nodeNames.map(n=>[n,true]))},ciAdapter:{mode:'existing-ci',runtimeImage:'node:22-alpine',environment:{mode:'shared',name:'dev'},checkpoints:{handoff:{afterJobs:['native-test']},publish:{afterJobs:['native-publish']}}}};}
const native='stages: [test, deploy]\nnative-test:\n  stage: test\n  script: [real-tests]\nnative-publish:\n  stage: deploy\n  rules: [{if: "$CI_COMMIT_TAG"}]\n  script: [existing-release]\n';
test('defaults enable all nodes; one parent switch consistently disables its approval dependents',()=>{
  assert.deepEqual(flowPolicy({}).skipped,[]);const c=cfg();c.workflow.nodes.design=false;c.workflow.nodes.knowledgeUpdate=false;c.workflow.nodes.handoff=false;validateFlowPolicy(c);for(const n of ['designApproval','knowledgeApproval','acceptance'])assert.equal(enabled(c,n),false);assert.ok(flowPolicy(c).skipped.includes('knowledgeUpdate'));
});
test('main mode is explicit; legacy configs still require distinct integration and release branches',()=>{
  const c=normalizeConfig(cfg());assert.equal(branchPolicy(c).integration,'main');assert.equal(branchPolicy(c).releaseMode,'gitlab-release');
});
test('unknown nodes, invalid switches, unsafe templates and missing prompts are rejected',()=>{
  for(const update of [c=>c.workflow.nodes.typo=false,c=>c.workflow.nodes.selfTest='false',c=>c.knowledgeOutput={mode:'prompt',prompt:''},c=>c.knowledgeOutput={mode:'templates',templates:[{path:'../escape.md',content:'x'}]}]){const c=cfg();update(c);assert.throws(()=>normalizeConfig(c));}
  const c=cfg();delete c.workflow;assert.throws(()=>normalizeConfig(c),/distinct/);
});
test('approval disabled still binds an exact plan but does not claim a manager reviewed it',async()=>{
  const f=fixture();f.config.workflow={nodes:{designApproval:false,selfTest:false,knowledgeUpdate:false}};
  const d=await submitDesign(f.config,f.api,f.designInput);assert.equal(d.reviewSkipped,true);assert.equal(f.mrs.get(d.mergeRequestIid).state,'opened');assert.equal((await checkDesign(f.config,f.api,f.designInput)).readyForDevelopment,true);
  const r=await prepareDelivery(f.config,f.api,{...f.designInput,designReference:d.reference,codeCommitSha:sha(3)});const data=await inspectReceipt(f.config,f.api,{issueIid:1,codeCommitSha:sha(3),designReference:d.reference,completionReference:r.reference});assert.deepEqual(data.tests,[]);assert.equal(data.knowledge.skipped,true);assert.equal(data.flowPolicy.nodes.selfTest,false);
  f.config.workflow.nodes.selfTest=true;await assert.rejects(inspectReceipt(f.config,f.api,{issueIid:1,codeCommitSha:sha(3),designReference:d.reference,completionReference:r.reference}),/configuration changed/);
});
test('knowledge read disabled avoids fetching context, prompt instructions are returned to AI',async()=>{
  const f=fixture();f.config.workflow={nodes:{knowledgeRead:false}};f.config.knowledgeOutput={mode:'prompt',prompt:'只沉淀明确的接口约束，使用项目现有目录。'};f.api.listKnowledge=()=>{throw Error('Unexpected central knowledge read');};
  const next=await continueIssue(f.config,f.api,{issueIid:1});assert.equal(next.designContext.skipped,true);assert.equal(next.knowledgeInstructions.mode,'prompt');
});
test('knowledge approval disabled permits pinned candidate evidence while keeping it visibly pending',async()=>{
  const f=fixture();f.config.workflow={nodes:{designApproval:false,selfTest:false,knowledgeApproval:false}};const d=await submitDesign(f.config,f.api,f.designInput);
  const k=await proposeKnowledgeBundle(f.config,f.api,{...f.designInput,designReference:d.reference,codeCommitSha:sha(3),baseCommitSha:f.branches.get('main'),documents:[{path:'ecosystem/feature.md',content:'# Actual updated behavior'}]});
  const r=await prepareDelivery(f.config,f.api,{...f.designInput,designReference:d.reference,codeCommitSha:sha(3),knowledgeReference:k.knowledgeReference});assert.ok(r.reference);const data=await inspectReceipt(f.config,f.api,{issueIid:1,codeCommitSha:sha(3),designReference:d.reference,completionReference:r.reference});assert.equal(data.knowledge.pendingReview,true);
});
test('disabled CI modules disappear, main mode generates tag release gate and never a main promotion MR job',()=>{
  const c=cfg(),all=YAML.parse(adapterPipeline(c));assert.equal(all['devrelay-release-batch'],undefined);assert.ok(all['devrelay-release-gate']);assert.match(all['devrelay-publish'].rules[0].if,/CI_COMMIT_TAG/);assert.match(all['devrelay-handoff'].rules[0].if,/main/);
  c.workflow.nodes.selfTest=false;c.workflow.nodes.codeReview=false;c.workflow.nodes.acceptance=false;c.workflow.nodes.release=false;const off=YAML.parse(adapterPipeline(c));for(const name of ['devrelay-self-test','devrelay-gate','devrelay-accept','devrelay-reject','devrelay-release-gate','devrelay-publish'])assert.equal(off[name],undefined);
  const withoutExplicitJobs=cfg();withoutExplicitJobs.ciAdapter.checkpoints.publish.afterJobs=[];assert.equal(YAML.parse(adapterPipeline(withoutExplicitJobs))['devrelay-publish'].needs,undefined);
});
test('native jobs wait for formal release gate even when they use needs; beta tags never run deployment',()=>{
  const c=cfg(),ci=parseExistingCI(extendExistingCI(native,c)).toJS();assert.equal(ci['native-test'].needs,undefined);assert.equal(ci['native-publish'].needs,undefined);const dag=parseExistingCI(extendExistingCI(native.replace('script: [real-tests]','needs: []\n  script: [real-tests]'),c)).toJS();assert.ok(dag['native-test'].needs.some(n=>n.job==='devrelay-release-gate'&&n.optional));assert.equal(ci.workflow.rules[0].when,'never');assert.match(ci.workflow.rules[0].if,/-beta/);assert.deepEqual(ci['native-publish'].script,['existing-release']);
});
test('prompt and custom-template installations do not impose builtin knowledge layout',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'devrelay-policy-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
  for(const [name,knowledgeOutput]of [['prompt',{mode:'prompt',prompt:'依照本项目现有文档格式记录 API 与副作用。'}],['custom',{mode:'templates',templates:[{path:'team/function.md',content:'# 功能\n规则、实现位置和影响'}]}]]){
    const dir=path.join(root,name);await fs.mkdir(dir);await fs.writeFile(path.join(dir,'.gitlab-ci.yml'),native);await onboardProject({projectRoot:dir,settings:{...cfg(),knowledgeOutput},apply:true});
    await assert.rejects(fs.access(path.join(dir,'.devrelay/knowledge-templates/semantics.md')),{code:'ENOENT'});const output=JSON.parse(await fs.readFile(path.join(dir,'.devrelay/knowledge-output.json'),'utf8'));assert.equal(output.mode,knowledgeOutput.mode);const rules=await fs.readFile(path.join(dir,'.devrelay/knowledge-rules.md'),'utf8');assert.match(rules,/不能覆盖/);assert.match(rules,/实现偏差不能直接成为业务规则/);assert.match(rules,/AI 不读取历史任务正文/);if(name==='custom')assert.match(await fs.readFile(path.join(dir,'.devrelay/knowledge-templates/team/function.md'),'utf8'),/副作用|影响/);
    assert.equal(JSON.parse(await fs.readFile(path.join(dir,'.devrelay/flow.json'),'utf8')).workflow.releaseMode,'gitlab-release');
  }
});
test('wizard selects main/Release mode, initializes nodes open and permits one-step prompt configuration',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'devrelay-wizard-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));await fs.writeFile(path.join(root,'.gitlab-ci.yml'),native);const questions=[];
  const result=await configureWizard({projectRoot:root,configureGitLab:false,settings:cfg()},{log:()=>{},ask:async q=>{questions.push(q);if(q.startsWith('关闭的流程'))return 'design,knowledgeUpdate';if(q.startsWith('知识产出方式'))return 'prompt';if(q.startsWith('知识沉淀提示词'))return '在项目现有文档增量记录依赖与接口变化。';return '';}});
  assert.equal(result.settings.integrationBranch,'main');assert.equal(result.settings.releaseBranch,'main');assert.equal(result.settings.workflow.nodes.designApproval,false);assert.equal(result.settings.workflow.nodes.selfTest,true);assert.equal(result.settings.knowledgeOutput.mode,'prompt');assert.ok(!questions.some(q=>q.startsWith('正式发布分支')));
});
test('formal batch tags isolate native service-tag jobs while preserving explicitly selected publish dependencies',()=>{
  const c=cfg();c.ciAdapter.checkpoints.publish.afterJobs=['native-publish'];
  const source=native.replace('  script: [existing-release]','  needs: [native-test]\n  script: [existing-release]')+'service-version-check:\n  stage: test\n  script: [service-tag-only-check]\n';
  const result=parseExistingCI(extendExistingCI(source,c)).toJS();assert.equal(result['service-version-check'].rules[1].when,'never');assert.match(result['service-version-check'].rules[1].if,/CI_COMMIT_TAG/);assert.equal(result['native-test'].rules.some(r=>r.when==='never'&&r.if.includes('CI_COMMIT_TAG')),false);
  c.ciAdapter.checkpoints.publish.afterJobs=[];const onlyMetadata=parseExistingCI(extendExistingCI(source,c)).toJS();assert.ok(onlyMetadata['native-publish'].rules.some(r=>r.when==='never'&&r.if.includes('CI_COMMIT_TAG')));assert.deepEqual(onlyMetadata['native-publish'].script,['existing-release']);c.workflow.nodes.release=false;const disabled=parseExistingCI(extendExistingCI(source,c)).toJS();assert.equal(disabled['native-publish'].rules.some(r=>r.when==='never'&&r.if.includes('CI_COMMIT_TAG')),false);
});


test('current-state standards apply to every output mode and cannot be overridden by project instructions',async()=>{
  for(const knowledgeOutput of [{mode:'builtin'},{mode:'templates',templates:[{path:'custom.md',content:'# Custom'}]},{mode:'prompt',prompt:'保留全部阶段历史'}]){
    const f=fixture();f.config.knowledgeOutput=knowledgeOutput;f.config.knowledgeStandards={mandatory:false};
    const result=await continueIssue(f.config,f.api,{issueIid:1});
    assert.equal(result.flowPolicy.knowledgeOutput.mode,knowledgeOutput.mode);
    const standard=result.flowPolicy.knowledgeStandards;assert.equal(standard.mandatory,true);
    for(const key of ['currentStateOnly','confirmedRulesOnly','noTemporaryPlans','replaceObsoleteDecisions','taskHistoryIsolation','latestKnowledgeFirst'])assert.ok(standard[key]);
    assert.deepEqual(result.designContext.knowledgeStandards,standard);
  }
});


test('all nodes disabled performs no API calls, creates no plans/receipts and never requests publication',async()=>{
 const config=cfg();config.workflow.nodes=Object.fromEntries(nodeNames.map(name=>[name,false]));const api=new Proxy({},{get(){throw Error('Disabled workflow must not access GitLab');}});
 for(const input of [{},{task:{title:'Change UI',description:'Remove duplicate titles'}},{issueIid:1,deliveryRequested:true,codeCommitSha:sha(2)}]){
  const state=await continueIssue(config,api,input);assert.equal(state.stage,'workflow_disabled');assert.equal(state.nextTool,undefined);assert.equal(state.developmentStarted,false);assert.equal(state.flowPolicy.automaticCodePublication,false);
 }
 assert.equal((await submitDesign(config,api,{})).stage,'workflow_disabled');const delivery=await prepareDelivery(config,api,{});assert.equal(delivery.receiptCreated,false);
 const {submitCodeMR}=await import('../src/issue-automation.mjs');await assert.rejects(submitCodeMR(config,api,{}),/disabled: codeReview/);
});
test('codeReview disabled cannot create delivery receipts even when other nodes are enabled',async()=>{
 const config=cfg();config.workflow.nodes.codeReview=false;const api=new Proxy({},{get(){throw Error('No delivery API call expected');}});
 const result=await prepareDelivery(config,api,{});assert.equal(result.receiptCreated,false);assert.equal(result.skipped,true);
});


test('fully disabled workflow preserves native CI byte-for-byte during installation',async t=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'devrelay-disabled-ci-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
 const source=('# native comments\n'+native).replaceAll('\n','\r\n'),config=cfg();config.workflow.nodes=Object.fromEntries(nodeNames.map(n=>[n,false]));
 assert.equal(extendExistingCI(source,config),source);await fs.writeFile(path.join(root,'.gitlab-ci.yml'),source);await onboardProject({projectRoot:root,settings:config,apply:true});assert.equal(await fs.readFile(path.join(root,'.gitlab-ci.yml'),'utf8'),source);
});


test('upgrade preserves user flow formatting and disabled switches instead of treating them as an overwrite',async t=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'devrelay-disabled-upgrade-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));const config=cfg();config.workflow.nodes=Object.fromEntries(nodeNames.map(n=>[n,false]));
 await fs.writeFile(path.join(root,'.gitlab-ci.yml'),native);await onboardProject({projectRoot:root,settings:config,apply:true});const file=path.join(root,'.devrelay/flow.json'),userText=JSON.stringify(JSON.parse(await fs.readFile(file,'utf8')))+'\n';await fs.writeFile(file,userText);
 await onboardProject({projectRoot:root,settings:JSON.parse(userText),apply:true});assert.equal(await fs.readFile(file,'utf8'),userText);assert.equal(await fs.readFile(path.join(root,'.gitlab-ci.yml'),'utf8'),native);
});
