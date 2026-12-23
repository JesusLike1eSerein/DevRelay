import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {fixture,sha} from './fixtures/iterative-fixture.mjs';
import {submitDesign,checkDesign,proposeKnowledgeBundle,prepareDelivery} from '../src/iterative.mjs';
import {formatMRAssociations} from '../src/associations.mjs';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
function run(args,cwd,env={}){return new Promise((resolve,reject)=>{const child=spawn(process.execPath,args,{cwd,env:{...process.env,...env},windowsHide:true});let stdout='',stderr='';child.stdout.on('data',d=>stdout+=d);child.stderr.on('data',d=>stderr+=d);child.on('error',reject);child.on('close',exit=>resolve({exit,stdout,stderr}));});}
for(const mode of ['issue','chat','light'])test('exported CI bundle checks a real HTTP API, rejects stale candidates and rejects modified knowledge ('+mode+')',async()=>{
 const chat=mode==='chat',light=mode==='light';
 const files=[{old_path:'ui/label.css',new_path:'ui/label.css'}];
 const temporary=await fs.mkdtemp(path.join(os.tmpdir(),'devrelay-pilot-ci-'));const f=fixture();const repos=[f.config.codeRepository,f.config.knowledgeRepository,f.config.issueProject];let server;
 try{
  server=http.createServer(async(req,res)=>{try{
   if(req.method!=='GET')throw new Error('CI must remain read-only');
   const url=new URL(req.url,'http://localhost');const raw=url.pathname.slice('/api/v4/projects/'.length);const slash=raw.indexOf('/');const idPart=slash<0?raw:raw.slice(0,slash);const tail=slash<0?'':raw.slice(slash);let repo=repos[Number(idPart)-1]??decodeURIComponent(idPart);let value;
   if(!tail)value={id:repos.indexOf(repo)+1,path_with_namespace:repo,default_branch:'main',web_url:'http://localhost/'+repo};
   else if(/^\/merge_requests\/\d+$/.test(tail))value=await f.api.mergeRequest(repo,Number(tail.split('/').at(-1)));
   else if(tail==='/repository/compare')value={commit:{id:url.searchParams.get('to')},diffs:files};
   else if(tail==='/merge_requests/50/changes')value={sha:sha(3),target_branch:'main',changes:files};
   else if(tail==='/merge_requests')value=repo===f.config.codeRepository?[...f.mrs.values()].filter(m=>m.iid===50):await f.api.taskMergeRequests(repo,url.searchParams.get('search'));
   else if(/^\/merge_requests\/\d+\/notes$/.test(tail))value=[];
   else if(/^\/issues\/\d+\/notes$/.test(tail))value=await f.api.listIssueNotes(repo,1);
   else if(/^\/issues\/\d+$/.test(tail))value=(await f.api.getIssue(repo,1)).issue;
   else if(tail.startsWith('/repository/branches/'))value=await f.api.branch(repo,decodeURIComponent(tail.slice('/repository/branches/'.length)));
   else if(tail==='/repository/merge_base'){const refs=url.searchParams.getAll('refs[]');value={id:await f.api.isCommitAncestor(repo,refs[0],refs[1])?refs[0]:sha(1)};}
   else if(tail.startsWith('/repository/files/')&&tail.endsWith('/raw')){const file=decodeURIComponent(tail.slice('/repository/files/'.length,-4));const text=await f.api.getRawFile(repo,file,url.searchParams.get('ref'));res.writeHead(200,{'content-type':'text/plain'});res.end(text);return;}
   else throw new Error('Unhandled CI request '+tail);
   res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify(value));
  }catch(e){res.writeHead(e.status??500,{'content-type':'application/json'});res.end(JSON.stringify({error:e.message}));}});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));f.config.gitlabUrl='http://127.0.0.1:'+server.address().port;
  if(chat){f.config.workflow={nodes:{issue:false}};delete f.designInput.issueIid;f.designInput.task={id:'exported-ci-chat',title:f.issue.title,description:f.issue.description};f.api.getIssue=async()=>{throw Error('Chat CI must not require an issue');};f.api.listProjectMergeRequests=async()=>[];f.api.listMergeRequestNotes=async()=>[];}
  if(light){
    f.config.workflow={taskRouting:{lowRiskPaths:['ui/']}};
    f.designInput.assessment={kind:'style',risk:'low',paths:['ui/label.css'],reason:'Only adjust label spacing'};
    delete f.designInput.designMarkdown;
    const request=f.api.request;
    f.api.request=(method,url,opts)=>url.endsWith('/repository/compare')?{commit:{id:sha(3)},diffs:files}:request(method,url,opts);
  }
  const d=await submitDesign(f.config,f.api,f.designInput);if(!light)f.merge(d.mergeRequestIid);const designReference=(await checkDesign(f.config,f.api,f.designInput)).designReference;
  const k=await proposeKnowledgeBundle(f.config,f.api,{...f.designInput,designReference,codeCommitSha:sha(3),baseCommitSha:f.branches.get('main'),documents:[{path:'ecosystem/validation.md',content:'# Validation\nReject invalid input.'}]});f.merge(k.mergeRequestIid);
  const receipt=await prepareDelivery(f.config,f.api,{...f.designInput,designReference,codeCommitSha:sha(3),knowledgeReference:k.knowledgeReference,tests:[{command:'node --test',status:'passed',evidence:'Actual execution passed'}]});
  f.mrs.set(50,{iid:50,state:'opened',sha:sha(3),target_branch:'main',description:formatMRAssociations(f.config,[{issueProject:f.config.issueProject,...(chat?{task:f.designInput.task}:{issueIid:1}),scope:'Input validation boundary',acceptanceCriteria:['AC-1'],designReference,completionReference:receipt.completionReference}])});
  const configFile=path.join(temporary,'project.json');await fs.writeFile(configFile,JSON.stringify(f.config));const exported=await run([path.join(root,'scripts/export-ci-gate.mjs'),path.join(temporary,'gate')],temporary);assert.equal(exported.exit,0,exported.stderr);
  const env={DEVRELAY_CONFIG:configFile,DEVRELAY_SECRETS_FILE:path.join(temporary,'missing.env'),DEVRELAY_CODE_READ_TOKEN:'fixture-code-token',DEVRELAY_KNOWLEDGE_READ_TOKEN:'fixture-knowledge-token',GITLAB_TOKEN:'',GITLAB_API_TOKEN:'',CI_MERGE_REQUEST_IID:'50',CI_COMMIT_SHA:sha(3),CI_MERGE_REQUEST_EVENT_TYPE:'detached'};
  const script=path.join(temporary,'gate/scripts/ci-gate.mjs');const passed=await run([script],temporary,env);assert.equal(passed.exit,0,passed.stderr);assert.equal(JSON.parse(await fs.readFile(path.join(temporary,'devrelay-review.json'),'utf8')).codeCommitSha,sha(3));
  if(light){
    files.push({old_path:'auth/access.js',new_path:'auth/access.js'});
    const expanded=await run([script],temporary,env);
    assert.notEqual(expanded.exit,0);assert.match(expanded.stderr,/scope changed/);
    files.pop();
  }
  const stale=await run([script],temporary,{...env,CI_COMMIT_SHA:sha(2)});assert.notEqual(stale.exit,0);assert.match(stale.stderr,/candidate differs/);
  f.advanceKnowledge({'ecosystem/validation.md':'# Modified after receipt'});const changed=await run([script],temporary,env);assert.notEqual(changed.exit,0);assert.match(changed.stderr,/Knowledge content changed/);
 }finally{if(server)await new Promise(resolve=>server.close(resolve));if(!path.resolve(temporary).startsWith(path.join(path.resolve(os.tmpdir()),'devrelay-pilot-ci-')))throw new Error('Unsafe cleanup path');await fs.rm(temporary,{recursive:true,force:true});}
});
