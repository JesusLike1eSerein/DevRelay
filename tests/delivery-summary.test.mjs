import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createDeliverySummary,summaryMarkdown,gitHistory,pages,summaryJob} from '../src/delivery-summary.mjs';
import {adapterPipeline} from '../scripts/existing-ci-install.mjs';
import {installDeliverySummary} from '../scripts/install-delivery-summary.mjs';
import YAML from 'yaml';
const a='a'.repeat(40),b='b'.repeat(40),c='c'.repeat(40);
function fixture(){
 const p={id:1,web_url:'https://git.test/group/repo'};
 const state={sha:b,source:'push',actor:'manager',access:40,jobId:22,pipelineId:2,prior:null,historyJobs:[],artifactStatus:200,requests:[],bases:[]};
 const config={codeRepository:'group/repo',integrationBranch:'main',projectManagers:['manager']};
 const api={baseUrl:'https://git.test',token:'test',project:async()=>p,projectPath:(p,tail)=>'/projects/'+p.id+tail,branch:async()=>({commit:{id:state.sha}}),fetchImpl:async()=>({ok:state.artifactStatus===200,json:async()=>state.prior}),request:async(method,url,{query}={})=>{
  assert.equal(method,'GET','summary must have no remote mutations');state.requests.push({url,query});
  if(url.endsWith('/jobs/'+state.jobId))return{id:state.jobId,name:summaryJob,status:'running',commit:{id:state.sha},pipeline:{id:state.pipelineId},user:{id:7,username:state.actor}};
  if(url.endsWith('/members/all/7'))return{access_level:state.access};
  if(url.endsWith('/jobs')&&url.includes('/pipelines/'))return[{id:10,name:'test',status:'success',web_url:'https://git.test/jobs/10',artifacts_file:{filename:'tests.zip'}}];
  if(url.endsWith('/jobs'))return query.page===1?state.historyJobs:[];
  if(/\/pipelines\/\d+$/.test(url)){const id=Number(url.split('/').at(-1));return{id,sha:id===state.pipelineId?state.sha:state.prior.commitSha,ref:'main',source:state.source,web_url:'https://git.test/pipelines/'+id};}
  if(url.endsWith('/test_report_summary'))return{total:{count:2,failed:0}};
  if(url.endsWith('/merge_requests'))return[{iid:4,merge_commit_sha:state.sha}];
  if(url.endsWith('/merge_requests/4'))return{iid:4,title:'图纸编辑器常用工具栏',web_url:'https://git.test/mr/4',description:'设计 docs/design/editor.md',source_branch:'feature/3-图纸编辑器',merged_at:'2026-12-04'};
  if(url.endsWith('/closes_issues'))return[{id:3,iid:3,title:'编辑工具栏',web_url:'https://git.test/issues/3',description:'可选择常用编辑功能'}];
  throw Error('Unexpected '+url);
 }};
 const history={collect:async(base,head)=>{state.bases.push(base);return{commits:[{id:head,title:'编辑工具栏',date:'2026-12-04'}],paths:['docs/design/editor.md','src/editor.ts']};},document:async(head,path)=>({path,status:'available',content:'# 设计\n工具栏按角色展示'})};
 const context=()=>({jobId:state.jobId,pipelineId:state.pipelineId,commitSha:state.sha,branch:'main',candidateVersions:[{service:'ops-ui',version:'0.5.0-beta.p2.gbbbbbbbbbbbb'}]});
 const create=()=>createDeliverySummary(config,api,context(),history);
 const success=data=>{state.prior=data;state.historyJobs=[{id:data.jobId,name:summaryJob,status:'success',ref:'main',pipeline:{id:data.pipelineId}}];};
 return{state,config,api,history,context,create,success,p};
}
test('first click snapshots full history, requirements, design, tests and candidate versions',async()=>{
 const f=fixture(),data=await f.create();assert.equal(data.baseSha,null);assert.equal(data.baseline.kind,'first-full-history');assert.equal(data.issues[0].description,'可选择常用编辑功能');assert.equal(data.documents[0].kind,'design');assert.equal(data.evidence[0].status,'success');assert.match(summaryMarkdown(data),/图纸编辑器常用工具栏/);assert.match(summaryMarkdown(data),/正式发版仍由经理操作/);
});
test('second successful click uses previous successful summary rather than formal tag',async()=>{
 const f=fixture();f.success(await f.create());f.state.sha=c;f.state.jobId=33;f.state.pipelineId=3;const data=await f.create();assert.equal(data.baseSha,b);assert.equal(data.baseline.jobId,22);assert.equal(data.commits.length,1);
});
test('retry of same revision recovers frozen range and documents',async()=>{
 const f=fixture();const first=await f.create();f.success(first);f.state.jobId=23;const retry=await f.create();assert.equal(retry.recoveredFromJob,22);assert.equal(retry.baseSha,first.baseSha);assert.equal(retry.jobId,23);assert.equal(f.state.bases.length,1);assert.deepEqual(retry.documents,first.documents);
});
test('failed click is not a checkpoint',async()=>{
 const f=fixture();f.state.historyJobs=[{id:21,name:summaryJob,status:'failed',ref:'main'}];assert.equal((await f.create()).baseSha,null);
});
test('missing prior artifact fails closed',async()=>{
 const f=fixture();f.success(await f.create());f.state.sha=c;f.state.jobId=33;f.state.pipelineId=3;f.state.artifactStatus=404;await assert.rejects(f.create(),/Previous successful summary artifact unavailable/);
});
test('mismatched checkpoint cannot advance baseline',async()=>{
 const f=fixture();f.success(await f.create());f.state.prior.jobId=999;f.state.jobId=33;await assert.rejects(f.create(),/identity mismatch/);
});
test('only real maintainer actor and main post-merge jobs can summarize',async()=>{
 const f=fixture();f.state.access=30;await assert.rejects(f.create(),/Maintainer/);f.state.access=40;f.state.actor='other';await assert.rejects(f.create(),/Maintainer/);f.state.actor='manager';f.state.source='merge_request_event';await assert.rejects(f.create(),/post-merge/);
});
test('main advancing before completion rejects stale summary',async()=>{
 const f=fixture();f.history.collect=async()=>{f.state.sha=c;return{commits:[],paths:[]};};await assert.rejects(f.create(),/Main advanced/);
});
test('missing legacy requirements and design are explicitly reported',async()=>{
 const f=fixture();const request=f.api.request;f.api.request=async(method,url,args)=>url.endsWith('/closes_issues')?[]:request(method,url,args);f.history.document=async()=>null;const data=await f.create();assert.ok(data.warnings.some(w=>w.includes('需求正文')));assert.ok(data.warnings.some(w=>w.includes('设计文档')));
});
test('pagination reads past first hundred results',async()=>{
 let seen=[];const rows=await pages({projectPath:()=>'/items',request:async(m,p,{query})=>{seen.push(query.page);return query.page===1?Array(100).fill({}):[{id:101}];}},{},'/items');assert.equal(rows.length,101);assert.deepEqual(seen,[1,2]);
});
test('main adapter exposes optional final summary without release/deploy commands',()=>{
 const cfg={integrationBranch:'main',releaseBranch:'main',workflow:{releaseMode:'gitlab-release'},ciAdapter:{runtimeImage:'node:22',checkpoints:{}}};const job=YAML.parse(adapterPipeline(cfg))[summaryJob];assert.equal(job.stage,'.post');assert.equal(job.rules[0].when,'manual');assert.equal(job.rules[0].allow_failure,true);assert.equal(job.artifacts.expire_in,'never');assert.deepEqual(job.script,['node ci/devrelay/scripts/delivery-summary.mjs']);assert.equal(job.needs,undefined);
});
test('narrow installer preserves native jobs and vendors all dependencies',async()=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'summary-install-'));try{await fs.writeFile(path.join(root,'.gitlab-ci.yml'),'stages: [test, deploy]\nnative:\n  stage: test\n  script: [echo pass]\n');const result=await installDeliverySummary({projectRoot:root,sourceDirectory:path.resolve('.'),config:{gitlabUrl:'https://git.test',codeRepository:'group/repo',integrationBranch:'main'},runtimeImage:'node:22',apply:true});assert.ok(result.files.includes('ci/devrelay-summary/src/release-version.mjs'));const ci=YAML.parse(await fs.readFile(path.join(root,'.gitlab-ci.yml'),'utf8'));assert.deepEqual(ci.native,{stage:'test',script:['echo pass']});const before=await fs.readFile(path.join(root,'.gitlab-ci.yml'),'utf8');await installDeliverySummary({projectRoot:root,sourceDirectory:path.resolve('.'),config:{gitlabUrl:'https://git.test',codeRepository:'group/repo',integrationBranch:'main'},runtimeImage:'node:22',apply:true});assert.equal(await fs.readFile(path.join(root,'.gitlab-ci.yml'),'utf8'),before,'repeat installation preserves original CI bytes');const job=YAML.parse(await fs.readFile(path.join(root,'ci/devrelay-summary/pipeline.yml'),'utf8'))[summaryJob];assert.equal(job.stage,'.post');assert.equal(job.variables.GIT_DEPTH,'0');}finally{await fs.rm(root,{recursive:true,force:true});}
});
test('real git history handles unicode paths, baseline exclusion, deleted docs and shallow clones',async()=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'summary-git-'));const git=async args=>(await promisify(execFile)('git',args,{cwd:root,encoding:'utf8'})).stdout.trim();try{await git(['init']);await git(['config','user.email','test@example.com']);await git(['config','user.name','test']);await fs.writeFile(path.join(root,'需求.md'),'# 功能');await git(['add','.']);await git(['commit','-m','first']);const base=await git(['rev-parse','HEAD']);await fs.writeFile(path.join(root,'设计.md'),'# 设计');await git(['add','.']);await git(['commit','-m','second']);const head=await git(['rev-parse','HEAD']);const history=gitHistory(root),data=await history.collect(base,head);assert.equal(data.commits.length,1);assert.deepEqual(data.paths,['设计.md']);assert.equal((await history.document(head,'设计.md')).content,'# 设计');assert.equal((await history.document(head,'missing.md')).status,'deleted-or-unavailable');await fs.writeFile(path.join(root,'.git/shallow'),head+'\n');await assert.rejects(history.collect(base,head),/Full Git history/);}finally{await fs.rm(root,{recursive:true,force:true});}
});

test('plain issue references are included without auto-close keywords',async()=>{const f=fixture();const request=f.api.request;f.api.request=async(method,url,args)=>url.endsWith('/closes_issues')?[]:url.endsWith('/issues/3')?{id:3,iid:3,title:'需求',description:'原始需求正文',web_url:'https://git.test/issues/3'}:url.endsWith('/merge_requests/4')?{iid:4,title:'编辑工具栏（#3）',description:'关联议题：#3',web_url:'https://git.test/mr/4'}:request(method,url,args);const data=await f.create();assert.equal(data.issues.length,1);assert.equal(data.issues[0].description,'原始需求正文');});
