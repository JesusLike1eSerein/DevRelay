import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {issueBranch,issueTitle,refreshReviewTitle} from '../src/work-names.mjs';
import {GitLabClient} from '../src/gitlab.mjs';
import {fixture,sha} from './fixtures/iterative-fixture.mjs';
import {submitDesign,proposeKnowledgeBundle,prepareDelivery,checkDesign,workIdentity} from '../src/iterative.mjs';
import {continueIssue,submitCodeMR} from '../src/issue-automation.mjs';

test('names retain readable Chinese issue titles and remove unsafe ref and control characters',()=>{
 const issue={iid:42,title:'图纸管理：支持拖拽上传 / 图标 [优化]\n反馈'};
 const branch=issueBranch('feature',issue);
 assert.equal(branch,'feature/issue-42-图纸管理-支持拖拽上传-图标-优化-反馈');
 assert.equal(spawnSync('git',['check-ref-format','--branch',branch],{windowsHide:true}).status,0);
 assert.equal(issueTitle('design',issue),'docs: 设计 #42 图纸管理：支持拖拽上传 / 图标 [优化] 反馈');
 assert.equal(issueTitle('knowledge',issue,'repair-2'),'docs: 知识更新 #42 图纸管理：支持拖拽上传 / 图标 [优化] 反馈（repair-2）');
 assert.ok(!issueTitle('receipt',issue).includes('default'));
});

test('long and punctuation-only titles produce bounded valid refs and preserve unique task identities',()=>{
 for(const title of ['中文'.repeat(500),'///...@{ ~^:?*[]\\','修复😀问题']){
  const branch=issueBranch('knowledge',{iid:1,title},{key:'a'.repeat(20),revision:'b'.repeat(16)});
  assert.ok(Buffer.byteLength(branch)<255);assert.equal(spawnSync('git',['check-ref-format','--branch',branch],{windowsHide:true}).status,0);
  assert.ok(Array.from(issueTitle('design',{iid:1,title})).length<=240);
 }
 assert.notEqual(issueBranch('design',{iid:1,title:'相同标题'},{key:'a'}),issueBranch('design',{iid:1,title:'相同标题'},{key:'b'}));
});

test('new design, knowledge and receipt branches and commits identify the issue title',async()=>{
 const f=fixture();f.issue.title='设备绑定支持重复提交';const commits=[];const commit=f.api.commitFiles;f.api.commitFiles=async(p,input)=>{commits.push(input.commitMessage);return commit(p,input);};
 const design=await submitDesign(f.config,f.api,f.designInput);const mr=f.mrs.get(design.mergeRequestIid);
 assert.match(mr.source_branch,/^devrelay\/design\/issue-1-设备绑定支持重复提交\//);assert.equal(mr.title,'docs: 设计 #1 设备绑定支持重复提交（round-1）');f.merge(mr.iid);
 const knowledge=await proposeKnowledgeBundle(f.config,f.api,{...f.designInput,designReference:design.reference,codeCommitSha:sha(3),baseCommitSha:f.branches.get('main'),documents:[{path:'ecosystem/binding.md',content:'# 绑定规则'}]});
 assert.match(f.mrs.get(knowledge.mergeRequestIid).source_branch,/issue-1-设备绑定支持重复提交/);assert.match(f.mrs.get(knowledge.mergeRequestIid).title,/^docs: 知识更新 #1 设备绑定支持重复提交/);f.merge(knowledge.mergeRequestIid);
 const receipt=await prepareDelivery(f.config,f.api,{...f.designInput,designReference:design.reference,codeCommitSha:sha(3),knowledgeReference:knowledge.knowledgeReference,tests:[{command:'真实用例测试',status:'passed',evidence:'实际测试报告'}]});
 assert.match(f.mrs.get(receipt.mergeRequestIid).title,/^test: 交付与自测 #1 设备绑定支持重复提交/);
 assert.ok(commits.every(c=>c.includes('设备绑定支持重复提交')));
 assert.equal((await checkDesign(f.config,f.api,f.designInput)).readyForDevelopment,true);
});

test('old hashed review branches retain their identity while open titles become readable on continuation',async()=>{
 const f=fixture();const first=await submitDesign(f.config,f.api,f.designInput);const mr=f.mrs.get(first.mergeRequestIid);const previous=mr.source_branch;const old='devrelay-v2/design/'+workIdentity(f.config,1,f.designInput.workId).key+'/'+sha(1).slice(0,12);
 f.branches.set(old,f.branches.get(previous));mr.source_branch=old;mr.title='design: #1 / round-1';
 const next=await submitDesign(f.config,f.api,f.designInput);
 assert.equal(next.mergeRequestIid,first.mergeRequestIid);assert.equal(next.sourceBranch,old);assert.equal(f.mrs.size,1);assert.equal(mr.title,'docs: 设计 #1 Input validation（round-1）');
});

test('repeated receipt submissions preserve evidence version and do not create duplicate MRs',async()=>{
 const f=fixture();f.config.workflow={nodes:{designApproval:false,selfTest:false,knowledgeUpdate:false}};
 const design=await submitDesign(f.config,f.api,{...f.designInput,workId:'default'});
 const input={issueIid:1,designReference:design.reference,codeCommitSha:sha(3)};
 const first=await prepareDelivery(f.config,f.api,input);const second=await prepareDelivery(f.config,f.api,input);
 assert.equal(first.reference,second.reference);assert.equal(first.sourceBranch,second.sourceBranch);
 assert.equal(f.mrs.get(first.mergeRequestIid).title,'test: 交付与自测 #1 Input validation');
 const mr=f.mrs.get(first.mergeRequestIid);f.merge(mr.iid);const previousTitle='delivery evidence: #1 / default';mr.title=previousTitle;mr.source_branch='devrelay-v2/receipt/'+workIdentity(f.config,1).key+'/'+first.sourceBranch.split('/').at(-1);
 const historical=await prepareDelivery(f.config,f.api,input);assert.equal(historical.reference,first.reference);assert.equal(historical.sourceBranch,mr.source_branch);assert.equal(mr.title,previousTitle);assert.equal(f.mrs.size,2);
});

test('feature branch recommendation and reused code MR titles use the issue title without renaming a pushed branch',async()=>{
 const f=fixture();f.config.workflow={nodes:{designApproval:false,selfTest:false,knowledgeUpdate:false}};
 const design=await submitDesign(f.config,f.api,{...f.designInput,workId:'default'});await prepareDelivery(f.config,f.api,{issueIid:1,designReference:design.reference,codeCommitSha:sha(2)});
 const state=await continueIssue(f.config,f.api,{issueIid:1});assert.equal(state.suggestedSourceBranch,'feature/issue-1-Input-validation');
 f.issue.labels=['bug'];
 const source='existing/work';const mr={iid:50,state:'opened',sha:sha(2),source_branch:source,target_branch:'main',title:'opaque task',description:'User notes',web_url:'https://gitlab.invalid/mr/50'};f.mrs.set(mr.iid,mr);
 f.api.project=async p=>({id:p,default_branch:'main',only_allow_merge_if_pipeline_succeeds:true});f.api.updateMergeRequestDescription=async(_p,i,description)=>{f.mrs.get(i).description=description;};f.api.createMRPipeline=async()=>({});
 const result=await submitCodeMR(f.config,f.api,{issueIid:1,sourceBranch:source});
 assert.equal(mr.title,'fix: 功能 #1 Input validation');assert.equal(result.sourceBranch,source);assert.equal(result.suggestedMergeCommitMessage,mr.title);assert.equal(result.automaticallyMerged,false);
});

test('title refresh never rewrites merged history and GitLab metadata update only changes the title',async()=>{
 const calls=[];const mr={iid:8,state:'merged',title:'Historical name'};assert.equal(await refreshReviewTitle({updateMergeRequestTitle:()=>{throw Error('must not update');}},'team/knowledge',mr,'新标题'),mr);
 const api=new GitLabClient({baseUrl:'https://gitlab.invalid',token:'fixture'});api.project=async()=>({id:7});api.request=async(...args)=>{calls.push(args);return{};};
 await api.updateMergeRequestTitle('team/knowledge',8,'docs: 设计 #42 设备绑定');assert.deepEqual(calls,[['PUT','/projects/7/merge_requests/8',{body:{title:'docs: 设计 #42 设备绑定'}}]]);
});


test('MR prefixes reflect bug labels, fix wording and explicit conventional types without duplicates',()=>{
 for(const issue of [{iid:1,title:'修复输入校验'},{iid:1,title:'输入校验',labels:['type::bug']},{iid:1,title:'输入校验',labels:[{name:'缺陷'}]}])assert.match(issueTitle('feature',issue),/^fix: 功能 #1 /);
 assert.equal(issueTitle('feature',{iid:2,title:'fix(edge)!: 修复告警刷新'}),'fix(edge)!: 功能 #2 修复告警刷新');
 assert.equal(issueTitle('feature',{task:{id:'chat'},title:'refactor: 拆分页面布局'}),'refactor: 功能 任务 拆分页面布局');
 assert.match(issueTitle('feature',{iid:3,title:'新增设备筛选'}),/^feat: /);assert.match(issueTitle('design',{iid:3,title:'fix: 修复设备筛选'}),/^docs: 设计 #3 修复设备筛选$/);
});
