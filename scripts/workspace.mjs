import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const hash = text => createHash('sha256').update(text).digest('hex');
function git(root, args) {
  const r = spawnSync('git', args, { cwd: root, encoding:'utf8', windowsHide:true, maxBuffer: 16 * 1024 * 1024 });
  if (r.status !== 0) throw new Error('Git failed: ' + (r.stderr || r.error?.message));
  return r.stdout.trimEnd();
}
export async function inputDigest(root) {
  const names = git(root,['ls-files','--cached','--others','--exclude-standard','-z']).split('\0').filter(Boolean);
  const records = [];
  for (const name of [...new Set(names)].sort()) {
    if (/^(?:\.git\/|node_modules\/|\.devrelay\/\.runtime\/)/.test(name) || /(^|\/)(?:\.env(?:\..*)?|project\.json)$/.test(name)) continue;
    try {
      const stat = await fs.lstat(path.join(root,name));
      if (stat.isSymbolicLink()) records.push([name,'symlink',await fs.readlink(path.join(root,name))]);
      else if (stat.isFile()) records.push([name,hash(await fs.readFile(path.join(root,name)))]);
    } catch (e) { if(e.code!=='ENOENT')throw e; records.push([name,'deleted']); }
  }
  return hash(JSON.stringify(records));
}
export async function workspaceCommand(root, command, options={}) {
  root=await fs.realpath(root);
  const repository=await fs.realpath(git(root,['rev-parse','--show-toplevel']));
  if(repository!==root)throw new Error('Run from the repository root');
  const branch=git(root,['branch','--show-current']);
  if(!branch)throw new Error('Bind a named working branch first');
  const session=options.session??process.env.CODEX_THREAD_ID??process.env.TRELLIS_CONTEXT_ID;
  if(!session)throw new Error('Supply --session <stable-id>; no global or cross-window task guessing');
  const folder=path.join(root,'.devrelay','.runtime','sessions');
  const filename=path.join(folder,hash(session).slice(0,24)+'.json');
  let state;
  try {state=JSON.parse(await fs.readFile(filename,'utf8'));}catch(e){if(e.code!=='ENOENT')throw e;}
  if(command==='bind'){
    if(!Number.isSafeInteger(Number(options.issue))||Number(options.issue)<1||!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(options.work??'default'))throw new Error('Supply --issue and a valid --work');
    if(state&&(state.root!==root||state.branch!==branch||state.issueIid!==Number(options.issue)||state.workId!==(options.work??'default')))throw new Error('This session is already bound; explicitly unbind before switching work');
    state=state??{schemaVersion:2,root,branch,issueIid:Number(options.issue),workId:options.work??'default'};
    await fs.mkdir(folder,{recursive:true});await fs.writeFile(filename,JSON.stringify(state,null,2)+'\n');
  }else if(command==='unbind'){
    await fs.rm(filename,{force:true});return{unbound:true,issueClosed:false};
  }
  if(!state)return{bound:false,nextAction:'Bind the existing issue once when starting work. Discussions need no binding.'};
  if(state.root!==root||state.branch!==branch)throw new Error('Working directory or branch changed; explicitly rebind instead of reusing stale state');
  const currentDigest=await inputDigest(root);
  if(command==='checkpoint'){
    if(!options.receipt||!options.design)throw new Error('Supply --receipt and --design references; this checkpoint does not approve them');
    state.checkpoint={inputDigest:currentDigest,completionReference:options.receipt,designReference:options.design};
    await fs.writeFile(filename,JSON.stringify(state,null,2)+'\n');
  }else if(!['bind','status'].includes(command))throw new Error('Commands: bind, status, checkpoint, unbind');
  return{bound:true,issueIid:state.issueIid,workId:state.workId,branch,checkpoint:state.checkpoint??null,inputsChangedSinceCheckpoint:state.checkpoint?state.checkpoint.inputDigest!==currentDigest:null,approvalVerified:false,note:'Local continuity only. GitLab independently validates current code and knowledge at delivery.'};
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const args=process.argv.slice(2);const options={};let command=args.shift();
  for(let i=0;i<args.length;i+=2){if(!args[i].startsWith('--')||!args[i+1])throw new Error('Expected --name value');options[args[i].slice(2)]=args[i+1];}
  try{console.log(JSON.stringify(await workspaceCommand(path.resolve(options.root??process.cwd()),command,options),null,2));}catch(e){console.error(e.message);process.exitCode=1;}
}
