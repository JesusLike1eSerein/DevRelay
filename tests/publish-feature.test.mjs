import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {spawnSync} from 'node:child_process';
import {publishFeature} from '../scripts/publish-feature.mjs';

async function fixture(t){
 const folder=await fs.mkdtemp(path.join(os.tmpdir(),'devrelay-publish-'));t.after(async()=>{if(path.dirname(folder)!==os.tmpdir()||!path.basename(folder).startsWith('devrelay-publish-'))throw Error('Unsafe cleanup');await fs.rm(folder,{recursive:true,force:true,maxRetries:3,retryDelay:100});});
 const root=path.join(folder,'project'),bare=path.join(folder,'remote.git');await fs.mkdir(root);
 const git=(args,cwd=root)=>{const r=spawnSync('git',args,{cwd,encoding:'utf8',windowsHide:true});assert.equal(r.status,0,r.stderr);return r.stdout.trimEnd();};
 git(['init','--bare',bare]);git(['init','-b','main']);git(['config','user.name','Fixture']);git(['config','user.email','fixture@example.invalid']);
 await fs.mkdir(path.join(root,'.devrelay'));await fs.writeFile(path.join(root,'.devrelay/flow.json'),JSON.stringify({gitlabUrl:'https://gitlab.invalid',codeRepository:'team/app',integrationBranch:'main',releaseBranch:'main'}));
 await fs.writeFile(path.join(root,'task.md'),'before');await fs.writeFile(path.join(root,'unrelated.md'),'before');git(['add','.']);git(['commit','-m','Initial']);git(['remote','add','origin','https://gitlab.invalid/team/app.git']);git(['push',bare,'main']);git(['symbolic-ref','HEAD','refs/heads/main'],bare);git(['switch','-c','feature/issue-42-中文标题']);
 // Real commits/pushes against a private local bare repo; only transport endpoint is replaced.
 const spawn=(file,args,options)=>{const actual=[...args];if(['push','fetch','ls-remote'].includes(actual[0])){const index=actual.indexOf('origin');if(index>0)actual[index]=bare;}if(actual[0]==='ls-remote'&&actual[2]==='origin')actual[2]=bare;return spawnSync(file,actual,options);};
 const input={root,issueIid:42,branch:'feature/issue-42-中文标题',expectedHead:git(['rev-parse','HEAD']),message:'功能 #42 中文标题',paths:['task.md']};
 return{root,bare,git,spawn,input};
}

test('publish commits only selected task files, verifies the remote SHA and can resume without duplicate commits',async t=>{
 const f=await fixture(t);await fs.writeFile(path.join(f.root,'task.md'),'task changed');await fs.writeFile(path.join(f.root,'unrelated.md'),'unrelated changed');
 const result=await publishFeature(f.input,{spawn:f.spawn});assert.equal(result.published,true);assert.equal(result.targetBranch,'main');assert.equal(result.nextTool,'devrelay_continue_issue');assert.equal(result.nextArguments.issueIid,42);
 assert.equal(f.git(['rev-parse','refs/heads/'+f.input.branch],f.bare),result.codeCommitSha);assert.equal(f.git(['show','HEAD:unrelated.md']),'before');assert.match(f.git(['diff','--name-only']),/unrelated.md/);
 const resumed=await publishFeature({...f.input,expectedHead:result.codeCommitSha},{spawn:f.spawn});assert.equal(resumed.codeCommitSha,result.codeCommitSha);assert.equal(f.git(['rev-list','--count','HEAD']),'2');
});

test('publish rejects stale HEAD, protected branch, wrong remote and unrelated staged files before committing',async t=>{
 const f=await fixture(t),original=f.input.expectedHead;
 await assert.rejects(publishFeature({...f.input,expectedHead:'0'.repeat(40)},{spawn:f.spawn}),/HEAD changed/);
 f.git(['switch','main']);await assert.rejects(publishFeature({...f.input,branch:'main'},{spawn:f.spawn}),/feature branch/);f.git(['switch',f.input.branch]);
 f.git(['remote','set-url','origin','https://other.invalid/team/app.git']);await assert.rejects(publishFeature(f.input,{spawn:f.spawn}),/does not match/);f.git(['remote','set-url','origin','https://gitlab.invalid/team/app.git']);
 await fs.writeFile(path.join(f.root,'unrelated.md'),'staged');f.git(['add','unrelated.md']);await assert.rejects(publishFeature(f.input,{spawn:f.spawn}),/Unrelated staged/);assert.equal(f.git(['rev-parse','HEAD']),original);assert.equal(f.git(['diff','--cached','--name-only']),'unrelated.md');
});

test('publish refuses private files and directory-wide staging, and push failure is never reported as delivery success',async t=>{
 const f=await fixture(t);await fs.writeFile(path.join(f.root,'.env'),'private fixture');
 for(const p of ['.env','.devrelay/.runtime/cache','../outside','.', '.git/config'])await assert.rejects(publishFeature({...f.input,paths:[p]},{spawn:f.spawn}),/exact repository-relative non-private/);
 await assert.rejects(publishFeature({...f.input,paths:['.devrelay']},{spawn:f.spawn}),/individual regular files/);
 await fs.writeFile(path.join(f.root,'task.md'),'changed');const spawn=(file,args,options)=>args[0]==='push'?{status:1,stdout:'',stderr:'fixture denied'}:f.spawn(file,args,options);
 await assert.rejects(publishFeature(f.input,{spawn}),/Git operation failed: push/);assert.equal(f.git(['show','HEAD:task.md']),'changed');
 const result=await publishFeature({...f.input,expectedHead:f.git(['rev-parse','HEAD'])},{spawn:f.spawn});assert.equal(result.published,true);assert.equal(f.git(['rev-list','--count','HEAD']),'2');
});


test('chat-task publish retains task identity and rejects tasks when issue is enabled before committing',async t=>{
 const f=await fixture(t),task={id:'chat-publish',title:'输入校验',description:'修复输入校验并保留现有行为。'};
 const input={...f.input,issueIid:undefined,task};
 await fs.writeFile(path.join(f.root,'task.md'),'task changed');
 await assert.rejects(publishFeature(input,{spawn:f.spawn}),/issue node is enabled/);
 assert.equal(f.git(['rev-parse','HEAD']),f.input.expectedHead);
 const configPath=path.join(f.root,'.devrelay/flow.json'),config=JSON.parse(await fs.readFile(configPath,'utf8'));config.workflow={nodes:{issue:false}};await fs.writeFile(configPath,JSON.stringify(config));
 const result=await publishFeature(input,{spawn:f.spawn});assert.equal(result.published,true);assert.deepEqual(result.nextArguments.task,task);assert.equal(result.nextArguments.issueIid,undefined);
 assert.equal(f.git(['rev-parse','refs/heads/'+f.input.branch],f.bare),result.codeCommitSha);
});

async function advanceMain(f,file,content){
 const upstream=path.join(path.dirname(f.root),'upstream');f.git(['clone',f.bare,upstream]);
 f.git(['config','user.name','Upstream'],upstream);f.git(['config','user.email','upstream@example.invalid'],upstream);
 await fs.writeFile(path.join(upstream,file),content);f.git(['add','--',file],upstream);f.git(['commit','-m','Advance remote main'],upstream);f.git(['push','origin','main'],upstream);
 return f.git(['rev-parse','HEAD'],upstream);
}
test('publishing merges fresh main locally, preserves pending task edits and waits for validation before push',async t=>{
 const f=await fixture(t),main=await advanceMain(f,'remote.md','Remote update');
 await fs.writeFile(path.join(f.root,'task.md'),'pending task');await fs.writeFile(path.join(f.root,'unrelated.md'),'keep unrelated');
 const stopped=await publishFeature(f.input,{spawn:f.spawn});assert.equal(stopped.stage,'validation_required');assert.equal(stopped.published,false);
 assert.equal(f.git(['rev-parse','main']),main);assert.equal(f.git(['rev-parse','HEAD']),main);assert.equal(await fs.readFile(path.join(f.root,'task.md'),'utf8'),'pending task');assert.equal(await fs.readFile(path.join(f.root,'unrelated.md'),'utf8'),'keep unrelated');
 assert.equal(f.git(['ls-remote','--heads',f.bare,'refs/heads/'+f.input.branch]),'');
 const published=await publishFeature({...f.input,expectedHead:stopped.expectedHead},{spawn:f.spawn});assert.equal(published.published,true);f.git(['merge-base','--is-ancestor',main,published.codeCommitSha]);
});
test('committed merge conflicts stop before a task commit or push and require a user decision',async t=>{
 const f=await fixture(t);await fs.writeFile(path.join(f.root,'task.md'),'feature version');f.git(['add','task.md']);f.git(['commit','-m','Feature change']);
 const before=f.git(['rev-parse','HEAD']);await advanceMain(f,'task.md','remote version');
 const result=await publishFeature({...f.input,expectedHead:before},{spawn:f.spawn});assert.equal(result.stage,'merge_conflicts');assert.equal(result.requiresUserDecision,true);assert.equal(result.phase,'preflight');assert.ok(result.conflictFiles.some(x=>x.includes('task.md')));
 assert.equal(f.git(['rev-parse','HEAD']),before);assert.equal(await fs.readFile(path.join(f.root,'task.md'),'utf8'),'feature version');assert.equal(f.git(['ls-files','-u']),'');assert.equal(f.git(['ls-remote','--heads',f.bare,'refs/heads/'+f.input.branch]),'');
});
test('pending task edits conflicting with new main remain recoverable and cannot be pushed',async t=>{
 const f=await fixture(t);await advanceMain(f,'task.md','remote version');await fs.writeFile(path.join(f.root,'task.md'),'pending version');
 const result=await publishFeature(f.input,{spawn:f.spawn});assert.equal(result.stage,'merge_conflicts');assert.equal(result.requiresUserDecision,true);assert.equal(result.phase,'restore-task');assert.ok(result.conflictFiles.includes('task.md'));assert.ok(result.stashCommit);
 assert.equal(f.git(['show',result.stashCommit+':task.md']),'pending version');assert.equal(f.git(['ls-remote','--heads',f.bare,'refs/heads/'+f.input.branch]),'');
});
test('disabled codeReview blocks automatic Git changes; explicit publication does not resume disabled DevRelay',async t=>{
 const f=await fixture(t),file=path.join(f.root,'.devrelay/flow.json'),config=JSON.parse(await fs.readFile(file,'utf8'));config.workflow={nodes:{codeReview:false}};await fs.writeFile(file,JSON.stringify(config));await fs.writeFile(path.join(f.root,'task.md'),'pending');
 await assert.rejects(publishFeature(f.input,{spawn:f.spawn}),/Automatic code publication is disabled/);assert.equal(f.git(['rev-parse','HEAD']),f.input.expectedHead);
 const result=await publishFeature({...f.input,explicitPublish:true},{spawn:f.spawn});assert.equal(result.published,true);assert.equal(result.nextTool,undefined);
});
