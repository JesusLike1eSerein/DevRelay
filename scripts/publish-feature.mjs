import fs from 'node:fs/promises';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';


function stopForConflicts(git, phase, stashCommit) {
 const conflictFiles=git(['diff','--name-only','--diff-filter=U','-z']).stdout.split('\0').filter(Boolean);
 return {published:false,stage:'merge_conflicts',requiresUserDecision:true,phase,conflictFiles,stashCommit:stashCommit??null,nextAction:'Stop and show the conflict files to the user. Ask whether the user will resolve them or explicitly authorizes AI resolution. Do not resolve, commit or push until that decision arrives. Any saved task changes remain in the named stash.'};
}
function syncBeforePublish(git,{remote,config,branch,paths}) {
 const symbolic=git(['ls-remote','--symref',remote,'HEAD']).output;
 const main=symbolic.match(/^ref: refs\/heads\/(.+)\s+HEAD$/m)?.[1];
 if(!main)throw Error('Remote default branch is unavailable; inspect it before publishing');
 const bases=[...new Set([main,config.integrationBranch])];
 for(const name of bases)if(!name||git(['check-ref-format','--branch',name],{allowFailure:true}).status!==0)throw Error('Invalid remote synchronization branch');
 git(['fetch','--no-tags',remote,...bases.map(name=>'refs/heads/'+name+':refs/remotes/'+remote+'/'+name)]);
 const feature=git(['ls-remote','--heads',remote,'refs/heads/'+branch]).output;
 if(feature){git(['fetch','--no-tags',remote,'refs/heads/'+branch+':refs/remotes/'+remote+'/'+branch]);bases.push(branch);}
 const mainSha=git(['rev-parse','refs/remotes/'+remote+'/'+main]).output;
 const local=git(['rev-parse','--verify','refs/heads/'+main],{allowFailure:true});
 if(local.status===0&&local.output!==mainSha){
  if(git(['merge-base','--is-ancestor',local.output,mainSha],{allowFailure:true}).status!==0)return{published:false,stage:'local_main_diverged',requiresUserDecision:true,localMain:main,localSha:local.output,remoteSha:mainSha,nextAction:'The local main branch has independent commits. Ask the user how to reconcile it; do not reset, force-update, commit or push.'};
  const occupied=git(['worktree','list','--porcelain']).output.split(/\r?\n\r?\n/).some(block=>block.split(/\r?\n/).includes('branch refs/heads/'+main));
  if(occupied)return{published:false,stage:'local_main_in_use',requiresUserDecision:true,localMain:main,nextAction:'The local main branch is checked out in another worktree. Update it safely in that checkout before retrying; preserve its pending changes.'};
 }
 const needed=[...new Set(bases)].map(name=>({name,sha:git(['rev-parse','refs/remotes/'+remote+'/'+name]).output})).filter(base=>git(['merge-base','--is-ancestor',base.sha,'HEAD'],{allowFailure:true}).status!==0);
 // Detect committed conflicts without changing the working tree or index.
 for(const base of needed){const preview=git(['merge-tree','--write-tree','HEAD',base.sha],{allowFailure:true});if(preview.status===1)return{published:false,stage:'merge_conflicts',requiresUserDecision:true,phase:'preflight',sourceBranch:base.name,conflictFiles:preview.output.split(/\r?\n/).filter(line=>line.startsWith('CONFLICT ')),nextAction:'Remote changes conflict with the feature branch. Show the conflicts and ask the user who will resolve them. No merge, task commit or push was performed.'};if(preview.status!==0)throw Error('Unable to preflight the remote merge; inspect Git before publishing');}
 if(local.status!==0||local.output!==mainSha)git(['update-ref','refs/heads/'+main,mainSha,local.status===0?local.output:'0'.repeat(mainSha.length)]);
 if(!needed.length)return{mainBranch:main,mainSha,merged:false};
 let stashCommit;
 if(paths.length){const previous=git(['rev-parse','--verify','refs/stash'],{allowFailure:true}).output;git(['stash','push','--include-untracked','-m','DevRelay pending task changes before branch synchronization','--',...paths]);const saved=git(['rev-parse','--verify','refs/stash'],{allowFailure:true});if(saved.status===0&&saved.output!==previous)stashCommit=saved.output;}
 for(const base of needed){const merged=git(['merge','--no-edit',base.sha],{allowFailure:true});if(merged.status!==0){if(git(['ls-files','-u']).output)return stopForConflicts(git,'merge',stashCommit);return{published:false,stage:'synchronization_blocked',requiresUserDecision:true,stashCommit:stashCommit??null,nextAction:'Git could not merge the fetched base while preserving local changes. Inspect the worktree and saved task stash with the user; do not commit or push.'};}}
 if(stashCommit){const restored=git(['stash','apply','--index',stashCommit],{allowFailure:true});if(restored.status!==0)return stopForConflicts(git,'restore-task',stashCommit);if(git(['rev-parse','refs/stash']).output===stashCommit)git(['stash','drop','stash@{0}']);}
 return{published:false,stage:'validation_required',requiresUserDecision:false,expectedHead:git(['rev-parse','HEAD']).output,mainBranch:main,mainSha,synchronizedBranches:needed.map(base=>base.name),nextAction:'Remote branch changes are merged locally and pending task changes restored. Rerun affected validation on this worktree, then retry publication with this actual HEAD. Do not push before validation passes.'};
}

// Runs on the developer machine. A shared MCP cannot read or commit local working files.
export async function publishFeature({root,issueIid,task,branch,expectedHead,paths=[],message,remote='origin',explicitPublish=false},{spawn=spawnSync}={}){
 if(issueIid!==undefined&&task!==undefined)throw Error('Choose either an issue or a chat task');
 if(issueIid!==undefined&&(!Number.isSafeInteger(issueIid)||issueIid<1))throw Error('Supply the current issue number');
 if(issueIid===undefined&&(!task||typeof task.id!=='string'||!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(task.id)||typeof task.title!=='string'||!task.title.trim()||task.title.length>300||typeof task.description!=='string'||!task.description.trim()||task.description.length>20000))throw Error('Supply the current issue number or returned chat task');
 const work=task?{task:{id:task.id,title:task.title.trim(),description:task.description.trim()}}:{issueIid};
 root=await fs.realpath(root);
 const git=(args,{allowFailure=false}={})=>{
  const r=spawn('git',args,{cwd:root,windowsHide:true,encoding:'utf8',maxBuffer:8*1024*1024});
  if(r.status!==0&&!allowFailure)throw Error('Git operation failed: '+args[0]+'; '+String(r.stderr||r.error?.message||'unknown error').replace(/(?:glpat-|glft-|sk-proj-)[A-Za-z0-9_.-]+/g,'[redacted]').replace(/:\/\/[^/\s]*@/g,'://[redacted]@').slice(-600));
  return{...r,output:r.stdout?.trimEnd()??''};
 };
 const actualRoot=await fs.realpath(git(['rev-parse','--show-toplevel']).output);
 if(actualRoot!==root)throw Error('Use the Git repository root');
 const config=JSON.parse(await fs.readFile(path.join(root,'.devrelay/flow.json'),'utf8'));
 if(task&&config.workflow?.nodes?.issue!==false)throw Error('A GitLab issue is required while issue node is enabled');
 if(config.workflow?.nodes?.codeReview===false&&!explicitPublish)throw Error('Automatic code publication is disabled by codeReview=false; a separate explicit user request is required');
 const head=git(['rev-parse','HEAD']).output;
 if(head!==expectedHead)throw Error('Local HEAD changed; inspect and retry with the actual HEAD');
 const current=git(['branch','--show-current']).output;
 if(!branch||current!==branch||[config.integrationBranch,config.releaseBranch].includes(branch))throw Error('Publish only the current named feature branch, never integration/release');
 if(git(['check-ref-format','--branch',branch],{allowFailure:true}).status!==0)throw Error('Invalid feature branch');
 if(!/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(remote))throw Error('Use an explicit remote name');
 const destination=git(['remote','get-url','--push',remote]).output;
 const origin=new URL(config.gitlabUrl);
 let hostname,port,repository;
 try{const url=new URL(destination);hostname=url.hostname;port=url.port;repository=decodeURIComponent(url.pathname);if(url.username&&url.protocol!=='ssh:'||url.password)throw Error('Credential URL');if(!['http:','https:','ssh:'].includes(url.protocol))throw Error('Protocol');}
 catch{const m=destination.match(/^(?:[^@]+@)?([^:/]+):(.+)$/);if(!m)throw Error('Remote must be the configured GitLab repository');hostname=m[1];repository='/'+m[2];}
 const normalized=repository.replace(/^\/+|\/+$/g,'').replace(/\.git$/,'');
 const expected=(origin.pathname.replace(/^\/+|\/+$/g,'')+'/'+config.codeRepository).replace(/^\/+/,'');
 if(hostname!==origin.hostname||normalized!==expected||/^https?:/.test(destination)&&port!==origin.port)throw Error('Push remote does not match flow.json codeRepository');
 if(git(['ls-files','-u']).output)return stopForConflicts(git,'existing');
 for(const name of ['MERGE_HEAD','CHERRY_PICK_HEAD','REVERT_HEAD','rebase-merge','rebase-apply']){
  const marker=git(['rev-parse','--git-path',name]).output;
  if(await fs.stat(path.resolve(root,marker)).then(()=>true,()=>false))throw Error('Finish the active Git operation before publishing');
 }
 const secret=p=>/(^|\/)(?:\.env(?:\..*)?|id_rsa|id_ed25519|.*\.(?:pem|key|pfx))$/i.test(p)||/^\.devrelay\/\.runtime(?:\/|$)/i.test(p);
 for(const p of paths){
  if(typeof p!=='string'||!p||path.isAbsolute(p)||p.includes('\\')||p.split('/').some(s=>!s||s==='.'||s==='..'||s.toLowerCase()==='.git')||secret(p))throw Error('Select exact repository-relative non-private files');
  const parent=await fs.realpath(path.dirname(path.join(root,p)));
  if(parent!==root&&!parent.startsWith(root+path.sep))throw Error('Task file escapes repository through a linked directory');
  const tracked=git(['ls-files','--error-unmatch','--',p],{allowFailure:true}).status===0;
  const info=await fs.lstat(path.join(root,p)).catch(e=>{if(e.code==='ENOENT'&&tracked)return null;throw e;});
  if(info&&!info.isFile())throw Error('Select individual regular files, not directories or links');
 }
 const staged=git(['diff','--cached','--name-only','-z']).stdout.split('\0').filter(Boolean);
 if(staged.some(p=>!paths.includes(p)))throw Error('Unrelated staged files exist; preserve them and separate the task changes first');
 const incoming=git(['diff','--name-only','-z']).stdout.split('\0').filter(Boolean);
 if(!paths.length&&incoming.length)throw Error('Select the task files to commit before publishing');
 if(paths.length){
  if(!message?.trim()||/[\r\n\x00]/.test(message))throw Error('Provide one readable issue commit title');
 }
 const synchronized=syncBeforePublish(git,{remote,config,branch,paths});
 if(synchronized.published===false)return synchronized;
 if(paths.length){
  // Preflight every selected file before changing the index.
  git(['add','--',...paths]);
  if(git(['diff','--cached','--name-only']).output){git(['diff','--cached','--check']);git(['commit','-m',message]);}
 }
 const commit=git(['rev-parse','HEAD']).output;
 if(paths.length&&git(['diff','--quiet','--',...paths],{allowFailure:true}).status!==0)throw Error('Task files changed during commit; inspect before publishing');
 const latest=git(['ls-remote','--heads',remote,'refs/heads/'+synchronized.mainBranch,'refs/heads/'+config.integrationBranch]).output;
 for(const line of latest.split(/\r?\n/).filter(Boolean)){const [sha]=line.split('\t');if(git(['merge-base','--is-ancestor',sha,commit],{allowFailure:true}).status!==0)return{published:false,stage:'synchronization_required',codeCommitSha:commit,nextAction:'Remote base moved again. Synchronize, rerun checks and retry before pushing.'};}
 git(['push',remote,commit+':refs/heads/'+branch]);
 const refs=git(['ls-remote','--heads',remote,'refs/heads/'+branch]).output.split(/\r?\n/).filter(Boolean);
 if(!refs.some(line=>line===commit+'\trefs/heads/'+branch))throw Error('Remote feature SHA does not match the local commit');
 return{published:true,sourceBranch:branch,codeCommitSha:commit,targetBranch:config.integrationBranch,...(config.workflow?.nodes?.codeReview===false?{}:{nextTool:'devrelay_continue_issue',nextArguments:{...work,deliveryRequested:true,sourceBranch:branch,codeCommitSha:commit}}),synchronization:synchronized,note:'AI retains the issue or chat task identity, completes enabled tests and knowledge evidence, then calls devrelay_submit_code_mr. Publishing is not delivery completion.'};
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 const args=process.argv.slice(2),input={paths:[]};
 for(let i=0;i<args.length;i+=2){if(!args[i+1])throw Error('Missing option value');const key=args[i];if(key==='--path')input.paths.push(args[i+1]);else if(key==='--issue')input.issueIid=Number(args[i+1]);else if(key==='--explicit-publish'){if(!['true','false'].includes(args[i+1]))throw Error('explicit-publish requires true/false');input.explicitPublish=args[i+1]==='true';}else if(key==='--task')input.task=JSON.parse(args[i+1]);else if(['--root','--branch','--expected-head','--message','--remote'].includes(key))input[key==='--expected-head'?'expectedHead':key.slice(2)]=args[i+1];else throw Error('Unknown option');}
 try{console.log(JSON.stringify(await publishFeature(input),null,2));}catch(e){console.error(e.message);process.exitCode=1;}
}
