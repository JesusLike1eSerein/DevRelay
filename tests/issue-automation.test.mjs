import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture,sha} from './fixtures/iterative-fixture.mjs';
import {continueIssue,waitForDesign,readDesignContext} from '../src/issue-automation.mjs';
import {submitDesign} from '../src/iterative.mjs';
test('issue number alone loads constraints and knowledge before design',async()=>{const f=fixture();const state=await continueIssue(f.config,f.api,{issueIid:1});assert.equal(state.stage,'prepare_design');assert.ok(state.designContext.files.some(d=>d.path.includes('semantics')));assert.equal(state.designContext.commitSha,f.branches.get('main'));assert.equal(state.nextTool,'devrelay_prepare_task_plan');});
test('pending design waits, manager merge automatically returns interactive development',async()=>{const f=fixture();const d=await submitDesign(f.config,f.api,{...f.designInput,workId:'default'});const pending=await continueIssue(f.config,f.api,{issueIid:1});assert.equal(pending.stage,'awaiting_design_merge');const state=await waitForDesign(f.config,f.api,{issueIid:1,waitSeconds:5},{sleep:async()=>{f.merge(d.mergeRequestIid);}});assert.equal(state.stage,'implement_and_self_test');assert.match(state.nextAction,/normal interactive coding/);assert.equal(state.backgroundAgentStarted,false);});
test('approval wait returns without inventing implementation or background agent',async()=>{const f=fixture();await submitDesign(f.config,f.api,{...f.designInput,workId:'default'});const state=await waitForDesign(f.config,f.api,{issueIid:1,waitSeconds:0});assert.equal(state.stage,'awaiting_design_merge');assert.equal(state.backgroundAgentStarted,false);});
test('missing issue prerequisites are reported before design',async()=>{const f=fixture();f.issue.assignees=[];const state=await continueIssue(f.config,f.api,{issueIid:1});assert.equal(state.stage,'needs_issue_information');assert.ok(state.missing.includes('developer'));});
test('task history is never exposed as AI design context, even at approved commits',async()=>{
 const f=fixture();const d=await submitDesign(f.config,f.api,{...f.designInput,workId:'default'});
 const file='ecosystem/tasks/v2/'+(await import('../src/iterative.mjs')).workIdentity(f.config,1).key+'/design.md';
 await assert.rejects(readDesignContext(f.config,f.api,{filePath:file,commitSha:d.reference.split('@')[1]}),/Task history is excluded/);
 f.merge(d.mergeRequestIid);
 const get=f.api.getRawFile;let reads=0;f.api.getRawFile=async(...args)=>{reads++;return get(...args);};
 await assert.rejects(readDesignContext(f.config,f.api,{filePath:file,commitSha:f.branches.get('main')}),/Task history is excluded/);
 assert.equal(reads,0);
 await assert.rejects(readDesignContext(f.config,f.api,{filePath:'ecosystem/../secret.md',commitSha:f.branches.get('main')}),/Invalid/);
});


test('delivery intent enters explicit local commit/push handoff without making ordinary chat a delivery',async()=>{
 const f=fixture();f.config.workflow={nodes:{designApproval:false,selfTest:false,knowledgeUpdate:false}};await submitDesign(f.config,f.api,{...f.designInput,workId:'default'});
 const interactive=await continueIssue(f.config,f.api,{issueIid:1});assert.equal(interactive.stage,'implement_and_self_test');
 const delivery=await continueIssue(f.config,f.api,{issueIid:1,deliveryRequested:true,sourceBranch:'feature/issue-1-input'});assert.equal(delivery.stage,'publish_feature_branch');assert.equal(delivery.localPublish.script,'.devrelay/publish-feature.mjs');assert.equal(delivery.targetBranch,'main');assert.match(delivery.nextAction,/commit.*push.*MR/s);assert.equal(delivery.deliveryContract.humanMergeRequired,true);
 await assert.rejects(continueIssue(f.config,f.api,{issueIid:1,deliveryRequested:true,sourceBranch:'feature/issue-1-input',codeCommitSha:sha(3)}),/Remote feature branch does not match/);
});

test('delivery intent survives design wait and routes the verified branch to a main MR with exact SHA',async()=>{
 const f=fixture();f.config.workflow={nodes:{selfTest:false,knowledgeUpdate:false}};const d=await submitDesign(f.config,f.api,{...f.designInput,workId:'default'});
 const after=await waitForDesign(f.config,f.api,{issueIid:1,deliveryRequested:true,sourceBranch:'feature/input',waitSeconds:5},{sleep:async()=>{f.merge(d.mergeRequestIid);}});assert.equal(after.stage,'publish_feature_branch');
 const {prepareDelivery}=await import('../src/iterative.mjs');const receipt=await prepareDelivery(f.config,f.api,{issueIid:1,designReference:after.designReference,codeCommitSha:sha(2),sourceBranch:'feature/input'});assert.equal(receipt.nextTool,'devrelay_continue_issue');assert.equal(receipt.nextArguments.deliveryRequested,true);assert.equal(receipt.nextArguments.sourceBranch,'feature/input');
 const next=await continueIssue(f.config,f.api,{issueIid:1,deliveryRequested:true,sourceBranch:'feature/input',codeCommitSha:sha(2)});assert.equal(next.stage,'ready_for_code_mr');assert.equal(next.nextTool,'devrelay_submit_code_mr');assert.deepEqual(next.nextArguments,{issueIid:1,sourceBranch:'feature/input',expectedCodeCommitSha:sha(2)});
 const {submitCodeMR}=await import('../src/issue-automation.mjs');let created;const create=f.api.createMergeRequest;f.api.createMergeRequest=async(p,input)=>{created=input;const mr=await create(p,input);f.mrs.get(mr.iid).sha=sha(2);return mr;};f.api.createMRPipeline=async()=>({});f.api.project=async p=>({id:p,default_branch:'main',only_allow_merge_if_pipeline_succeeds:true});
 const mr=await submitCodeMR(f.config,f.api,next.nextArguments);assert.equal(created.targetBranch,'main');assert.equal(mr.stage,'awaiting_code_review');assert.ok(mr.mergeRequest);assert.equal(mr.automaticallyMerged,false);
 await assert.rejects(submitCodeMR(f.config,f.api,{...next.nextArguments,expectedCodeCommitSha:sha(3)}),/advanced after delivery evidence/);
});
