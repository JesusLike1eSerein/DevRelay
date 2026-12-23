import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const args=process.argv.slice(2);const option=n=>{const i=args.indexOf(n);return i<0?undefined:args[i+1];};
const project=path.resolve(option('--project-root')??'');if(!option('--project-root'))throw new Error('Supply --project-root');
const apply=args.includes('--apply');
const read=async p=>{try{return await fs.readFile(p,'utf8');}catch(e){if(e.code==='ENOENT')return null;throw e;}};
if(await read(path.join(project,'.devrelay','AI-ENTRY.md'))===null)throw new Error('Pilot upgrade requires an existing .devrelay installation; use install-project for new projects');
const configFile=path.join(project,'.codex','config.toml');const codex=await read(configFile);
if(codex===null)throw new Error('Existing Codex MCP registration is required');
const match=codex.match(/^\[mcp_servers\.devrelay\][^\n]*\n[\s\S]*?(?=^\[|$(?![\s\S]))/m);
if(!match)throw new Error('Missing existing devrelay registration');
const backupRoot=path.join(project,'.devrelay','.runtime','pilot-install');
const receiptFile=path.join(backupRoot,'installed.json');
const priorText=await read(receiptFile);const prior=priorText?JSON.parse(priorText):null;
if(args.includes('--rollback')){
  if(!prior)throw new Error('No pilot installation record exists');
  const restores=[];
  for(const[name,expected]of Object.entries(prior.files)){
    const current=await read(path.join(project,name));
    if(current===null||createHash('sha256').update(current).digest('hex')!==expected)throw new Error('Refusing rollback over changed file: '+name);
    const saved=JSON.parse(await fs.readFile(path.join(backupRoot,name.replaceAll('/','__')+'.json'),'utf8'));
    if(saved.path!==name)throw new Error('Invalid rollback record');
    restores.push(saved);
  }
  for(const saved of restores){console.log((apply?'RESTORE ':'PREVIEW RESTORE ')+saved.path);if(apply){if(saved.content===null)await fs.rm(path.join(project,saved.path));else await fs.writeFile(path.join(project,saved.path),saved.content,'utf8');}}
  if(apply){await fs.rename(receiptFile,path.join(backupRoot,'rolled-back.json'));}
  console.log('CI bundle is separate: restore its reviewed baseline if it was exported. Reload MCP after rollback.');
  process.exit(0);
}
const normalized=p=>p.replaceAll('\\','/');
const newArgs='args = '+JSON.stringify([normalized(path.join(project,'.devrelay','pilot-client.mjs')),'--service-root',normalized(root)]);
if(!/^args\s*=.*$/m.test(match[0]))throw new Error('Expected an existing single-line MCP args entry');
const nextSection=match[0].replace(/^args\s*=.*$/m,newArgs);
const nextCodex=codex.replace(match[0],nextSection);
const agentsFile=path.join(project,'AGENTS.md');const agents=await read(agentsFile)??'';
const marker='<!-- devrelay-pilot:start -->';
const block=marker+'\n## DevRelay 第二版候选试点\n\n本项目当前使用 .devrelay/AI-ENTRY-PILOT.md。该入口替代旧 AI-ENTRY.md 中的执行顺序：日常多轮续作，设计与交付节点检查；统一知识仓保留；测试退回继续修复。纯讨论不建任务，不按每条提示词重复审批。现有业务与架构约束继续生效。\n<!-- devrelay-pilot:end -->';
const nextAgents=agents.includes(marker)?agents.replace(/<!-- devrelay-pilot:start -->[\s\S]*?<!-- devrelay-pilot:end -->/,block):agents.trimEnd()+'\n\n'+block+'\n';
const ignoreFile=path.join(project,'.devrelay','.gitignore');const ignore=await read(ignoreFile)??'';
const nextIgnore=ignore.split(/\r?\n/).includes('.runtime/')?ignore:ignore.trimEnd()+'\n.runtime/\n';
const writes=[['.codex/config.toml',nextCodex],['AGENTS.md',nextAgents],['.devrelay/.gitignore',nextIgnore],['.devrelay/workflow-policy.json',JSON.stringify({workflowVersion:2,integrationBranch:option('--integration-branch')??'develop',releaseBranch:option('--release-branch')??'main',autoMergeTesting:false},null,2)+'\n'],['.devrelay/knowledge-rules.md',await fs.readFile(path.join(root,'templates','knowledge-rules.md'),'utf8')],['.devrelay/AI-ENTRY-PILOT.md',await fs.readFile(path.join(root,'examples','AI-ENTRY-PILOT.md'),'utf8')],['.devrelay/pilot-client.mjs',await fs.readFile(path.join(root,'scripts','pilot-client.mjs'),'utf8')],['.devrelay/workspace.mjs',await fs.readFile(path.join(root,'scripts','workspace.mjs'),'utf8')]];
const hash=text=>createHash('sha256').update(text).digest('hex');
for(const [name,content] of writes){const current=await read(path.join(project,name));if(prior?.files[name]&&current!==null&&hash(current)!==prior.files[name]&&current!==content)throw new Error('Pilot file changed since installation; preserve and reconcile manually: '+name);if(!prior&&current!==null&&['.devrelay/knowledge-rules.md','.devrelay/workflow-policy.json','.devrelay/AI-ENTRY-PILOT.md','.devrelay/pilot-client.mjs','.devrelay/workspace.mjs'].includes(name)&&current!==content)throw new Error('Refusing to replace existing pilot file: '+name);}
const sha=spawnSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8',windowsHide:true}).stdout.trim();
const candidateFiles=['src/task-routing.mjs','src/work-item.mjs','src/associations.mjs','src/work-names.mjs','src/case-plan.mjs','src/case-evidence.mjs','src/iterative.mjs','src/issue-automation.mjs','src/knowledge-view.mjs','src/iterative-server.mjs','src/server.mjs','src/config.mjs','src/gitlab.mjs','src/review.mjs','scripts/ci-gate.mjs','scripts/workspace.mjs','scripts/pilot-client.mjs'];
const candidate=hash(JSON.stringify(await Promise.all(candidateFiles.map(async p=>[p,hash(await fs.readFile(path.join(root,p)))]))));
for(const [name,content]of writes){console.log((apply?'WRITE ':'PREVIEW ')+name);if(apply){await fs.mkdir(path.dirname(path.join(project,name)),{recursive:true});if(!prior){const old=await read(path.join(project,name));await fs.mkdir(backupRoot,{recursive:true});await fs.writeFile(path.join(backupRoot,name.replaceAll('/','__')+'.json'),JSON.stringify({path:name,content:old}));}await fs.writeFile(path.join(project,name),content,'utf8');}}
if(apply){await fs.writeFile(receiptFile,JSON.stringify({schemaVersion:1,sourceMode:'local-candidate',sourceBaseCommit:sha,candidateDigest:candidate,sourceRoot:normalized(root),files:Object.fromEntries(writes.map(([p,c])=>[p,hash(c)]))},null,2)+'\n');}
console.log(apply?'Local candidate installed; reload MCP. Existing shared server and private mappings were not changed.':'Preview only; add --apply to install this explicit local candidate.');
