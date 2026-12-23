import test from 'node:test';
import assert from 'node:assert/strict';
import {betaVersion,freezeBeta,verifyTagRelease,publishTagRelease} from '../src/tag-release.mjs';
import {flowPolicy,policyDigest} from '../src/flow-policy.mjs';
const sha='a'.repeat(40),older='b'.repeat(40);
function fixture(){
  const config={codeRepository:'team/app',issueProject:'team/app',integrationBranch:'main',releaseBranch:'main',workflow:{releaseMode:'gitlab-release'},releaseVersion:{prefix:'v',initial:'0.1.0',bump:'patch'},projectManagers:['pm'],testReviewers:['qa']};
  const tags=[],requests=[],artifacts=new Map(),jobs=[{id:1,name:'devrelay-handoff',status:'success',commit:{id:sha},pipeline:{id:100}},{id:2,name:'devrelay-accept',status:'success',user:{username:'qa'},commit:{id:sha},pipeline:{id:100}}];
  const release={tag_name:'v0.1.0',author:{username:'pm'},commit:{id:sha},description:'经理填写的说明'};
  const handoff={schemaVersion:3,codeRepository:config.codeRepository,issueProject:config.issueProject,testedCommitSha:sha,pipelineId:100,deliveryId:'test-'+sha.slice(0,12)+'-100',contributions:[{issueIid:1,mergeRequestIid:10,scope:'新增实际功能'}],images:[],knowledgeDocuments:[]};
  const api={baseUrl:'http://gitlab.invalid',token:'fixture',project:async()=>({id:1,web_url:'http://gitlab.invalid/team/app'}),projectPath:(p,s)=>'/p'+s,branch:async()=>({commit:{id:sha}}),isCommitAncestor:async()=>true,fetchImpl:async url=>{const found=url.match(/jobs\/(\d+)\/artifacts\/(.+)$/),data=found&&artifacts.get(found[1]+'/'+found[2]);return{ok:!!data,status:data?200:404,text:async()=>JSON.stringify(data)};},request:async(method,url,{body}={})=>{
    requests.push({method,url,body});
    if(url==='/p/repository/tags'&&method==='GET')return structuredClone(tags);
    if(url==='/p/repository/tags'&&method==='POST'){const tag={name:body.tag_name,commit:{id:body.ref},message:body.message};tags.push(tag);return tag;}
    if(url.startsWith('/p/repository/tags/')){const t=tags.find(t=>t.name===decodeURIComponent(url.split('/').at(-1)));if(t)return t;const e=Error('404');e.status=404;throw e;}
    if(url==='/p/releases/v0.1.0'&&method==='GET')return structuredClone(release);
    if(url==='/p/releases/v0.1.0'&&method==='PUT'){release.description=body.description;return release;}
    if(url==='/p/pipelines/100')return{id:100,sha,ref:'main',source:'push',status:'success'};
    if(url==='/p/pipelines/101')return{id:101,sha,ref:'v0.1.0',source:'push'};
    if(url==='/p/pipelines/100/jobs')return jobs;
    if(url==='/p/pipelines/101/jobs')return[{id:4,name:'devrelay-release-gate',status:'success',commit:{id:sha},pipeline:{id:101}}];
    if(url==='/p/jobs/3')return{id:3,name:'devrelay-publish',commit:{id:sha},pipeline:{id:101}};
    if(url==='/p/jobs/2')return jobs.find(j=>j.id===2);
    if(url==='/p/repository/tree')return[{type:'blob',path:'src/app.mjs'}];
    if(url==='/p/repository/compare')return{diffs:[{new_path:'src/app.mjs'}]};
    throw Error('Unexpected '+method+' '+url);
  }};
  async function candidate(){const data=await freezeBeta(config,api,handoff);Object.assign(handoff,data);artifacts.set('1/devrelay-handoff.json',data);artifacts.set('2/devrelay-acceptance.json',{schemaVersion:3,codeRepository:config.codeRepository,issueProject:config.issueProject,ciJobId:2,actor:'qa',pipelineId:100,testedCommitSha:sha,deliveryId:handoff.deliveryId,outcome:'passed'});return data;}
  const context={commitSha:sha,pipelineId:101,jobId:3,tag:'v0.1.0',branch:'v0.1.0'};
  function formal(){tags.push({name:'v0.1.0',commit:{id:sha}});}
  return{config,api,tags,jobs,release,handoff,artifacts,requests,candidate,context,formal};
}
test('beta versions contain formal base, exact test round and short commit, and retries are idempotent',async()=>{
  const f=fixture();assert.equal(betaVersion(f.config,[],sha,100),'v0.1.0-beta.p100.gaaaaaaaaaaaa');assert.notEqual(betaVersion(f.config,[],sha,101),betaVersion(f.config,[],sha,100));await f.candidate();await f.candidate();assert.equal(f.tags.length,1);assert.equal(f.handoff.policyDigest,policyDigest(f.config));
});
test('GitLab Release author, exact beta SHA and successful manual QA are verified without promotion MR',async()=>{
  const f=fixture();await f.candidate();f.formal();const data=await verifyTagRelease(f.config,f.api,f.context);assert.equal(data.releaseActor,'pm');assert.equal(data.betaVersion,f.handoff.betaVersion);assert.ok(!f.requests.some(r=>r.url.includes('merge_requests')));
});
test('release refuses non-manager, missing QA, changed SHA, changed policy, and conflicting rejection',async()=>{
  for(const mutate of [f=>f.release.author.username='dev',f=>f.jobs[1].status='manual',f=>f.release.commit.id=older,f=>f.config.workflow.nodes={selfTest:false},f=>f.jobs.push({id:9,name:'devrelay-reject',status:'success'})]){
    const f=fixture();await f.candidate();f.formal();mutate(f);await assert.rejects(verifyTagRelease(f.config,f.api,f.context));
  }
});
test('disabled acceptance is explicitly skipped and never fabricated as a passing test',async()=>{
  const f=fixture();f.config.workflow.nodes={acceptance:false};await f.candidate();f.formal();f.jobs[1].status='manual';const data=await verifyTagRelease(f.config,f.api,f.context);assert.equal(data.acceptance.outcome,'skipped');assert.ok(data.flowPolicy.skipped.includes('acceptance'));
});
test('publication preserves manager text, generates changes and is idempotent on retry',async()=>{
  const f=fixture();await f.candidate();f.formal();const first=await publishTagRelease(f.config,f.api,f.context);assert.match(f.release.description,/经理填写/);assert.match(first.markdown,/文件变化/);assert.match(first.markdown,/新增 src\/app.mjs/);assert.equal(first.data.betaVersion,f.handoff.betaVersion);await publishTagRelease(f.config,f.api,f.context);assert.equal(f.requests.filter(r=>r.method==='PUT').length,1);
});
