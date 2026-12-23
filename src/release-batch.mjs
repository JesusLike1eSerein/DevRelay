import {repositoryFileChanges} from './repository-comparison.mjs';
import {enabled,mainRelease,flowPolicy} from './flow-policy.mjs';
import {digest} from './iterative.mjs';
import {branchPolicy} from './branch-policy.mjs';
import {assertCI,exactTree,listAll,nextVersion,readArtifact,trustedHandoff,trustedCloudTest,readBlock,recordBlock} from './cloud-flow.mjs';

const reservationPrefix='devrelay-version/';
const batchTagName=id=>'devrelay-batch/p'+id;
export const batchCandidateBranch=data=>'devrelay-release/'+data.candidateSha.slice(0,16)+'-batch-p'+data.testPipelineId;
async function optionalTag(api,p,name){try{return await api.request('GET',api.projectPath(p,'/repository/tags/'+encodeURIComponent(name)));}catch(error){if(error.status===404)return null;throw error;}}
function reservationSnapshot(config,tag){
 const snapshot=readBlock(tag?.message,'devrelay-release-reservation');
 if(!snapshot||snapshot.schemaVersion!==4||snapshot.codeRepository!==config.codeRepository||tag.name!==reservationPrefix+snapshot.version||tag.commit?.id!==snapshot.candidateSha||!tag.message.split('\n').includes('DevRelay-Version-Reservation: '+digest(snapshot)))throw new Error('Invalid immutable release version reservation');
 return snapshot;
}
function validateBatchContext(snapshot,config,context){if(snapshot.batchId!=='release-p'+context.pipelineId||snapshot.testPipelineId!==context.pipelineId||snapshot.candidateSha!==context.commitSha||snapshot.codeRepository!==config.codeRepository||snapshot.issueProject!==config.issueProject||snapshot.integrationBranch!==config.integrationBranch||snapshot.releaseBranch!==config.releaseBranch)throw new Error('Release batch belongs to a different tested pipeline or code version');}
async function bindBatch(api,p,snapshot){
 const name=batchTagName(snapshot.testPipelineId);const data={batchId:snapshot.batchId,reservationTag:snapshot.versionReservationTag,snapshotDigest:digest(snapshot)};
 const read=tag=>{const prior=readBlock(tag?.message,'devrelay-release-batch');if(tag?.commit?.id!==snapshot.candidateSha||digest(prior)!==digest(data))throw new Error('This pipeline already belongs to a different frozen release batch');};
 const existing=await optionalTag(api,p,name);if(existing){read(existing);return;}
 try{await api.request('POST',api.projectPath(p,'/repository/tags'),{body:{tag_name:name,ref:snapshot.candidateSha,message:recordBlock('devrelay-release-batch',data)}});}catch(error){const actual=await optionalTag(api,p,name);if(!actual)throw error;read(actual);}
}
async function recoverBatch(config,api,p,context,tags){
 const index=tags.find(t=>t.name===batchTagName(context.pipelineId));
 if(index){const link=readBlock(index.message,'devrelay-release-batch');if(!link?.reservationTag)throw new Error('Malformed release batch index');const tag=await optionalTag(api,p,link.reservationTag);const snapshot=reservationSnapshot(config,tag);validateBatchContext(snapshot,config,context);await bindBatch(api,p,snapshot);return snapshot;}
 for(const tag of tags.filter(t=>t.name.startsWith(reservationPrefix))){const value=readBlock(tag.message,'devrelay-release-reservation');if(value?.batchId==='release-p'+context.pipelineId){const snapshot=reservationSnapshot(config,tag);validateBatchContext(snapshot,config,context);await bindBatch(api,p,snapshot);return snapshot;}}
 return null;
}
async function testedAcceptance(config,api,p,context,handoff){
 if(!enabled(config,'acceptance'))return{outcome:'skipped',reason:'acceptance node disabled',testedCommitSha:context.commitSha,pipelineId:context.pipelineId,actor:null};
 const jobs=await listAll(api,p,'/pipelines/'+context.pipelineId+'/jobs',{include_retried:true});
 const passed=jobs.filter(j=>j.name==='devrelay-accept'&&j.status==='success').sort((a,b)=>a.id-b.id)[0];
 if(!passed)throw new Error('This complete test delivery must pass human QA before a manager can start a release batch');
 const acceptance=await readArtifact(api,p,passed.id,'devrelay-acceptance.json');await trustedCloudTest(config,api,acceptance);
 if(acceptance.deliveryId!==handoff.deliveryId||acceptance.testedCommitSha!==context.commitSha||acceptance.pipelineId!==context.pipelineId||acceptance.ciJobId!==passed.id||acceptance.outcome!=='passed'||acceptance.codeRepository!==config.codeRepository||acceptance.issueProject!==config.issueProject)throw new Error('QA acceptance does not match this exact test delivery');
 return acceptance;
}
async function definition(config,api,p,context,policy){
 if((await api.branch(config.codeRepository,policy.integration)).commit.id!==context.commitSha)throw new Error('Develop advanced before this release batch was frozen; use the latest tested and accepted develop pipeline');
 const handoff=await trustedHandoff(config,api,p,context);const acceptance=await testedAcceptance(config,api,p,context,handoff);
 const base=(await api.branch(config.codeRepository,policy.release)).commit.id;
 if(!await api.isCommitAncestor(config.codeRepository,base,context.commitSha)){
  const prior=(await api.mergedRequestsForSha(config.codeRepository,base)).map(m=>readBlock(m.description,'devrelay-release')).find(Boolean);
  if(!prior||!await api.isCommitAncestor(config.codeRepository,prior.candidateSha,context.commitSha))throw new Error('Release branch advanced outside this tested candidate; integrate and retest');
  await exactTree(api,p,prior.candidateSha,base);
 }
 const compare=await repositoryFileChanges(api,p,base,context.commitSha);
 const changes=[];
 for(const contribution of handoff.contributions){const mr=await api.mergeRequest(config.codeRepository,contribution.mergeRequestIid);const merged=mr.merge_commit_sha??mr.squash_commit_sha??mr.sha;
  if(mr.state!=='merged'||mr.sha!==contribution.sourceCommitSha||!await api.isCommitAncestor(config.codeRepository,merged,context.commitSha))throw new Error('A tested contribution no longer matches its merged code');
  if(!await api.isCommitAncestor(config.codeRepository,merged,base))changes.push(contribution);
 }
 return{schemaVersion:4,flowPolicy:flowPolicy(config),batchId:'release-p'+context.pipelineId,integrationBranch:policy.integration,releaseBranch:policy.release,codeRepository:config.codeRepository,issueProject:config.issueProject,candidateSha:context.commitSha,testPipelineId:context.pipelineId,acceptanceJobId:acceptance.ciJobId,acceptanceActor:acceptance.actor,acceptance,knowledgeCommitSha:handoff.knowledgeCommitSha,knowledgeDocuments:handoff.knowledgeDocuments,releaseBaseSha:base,images:handoff.images,deliveryId:handoff.deliveryId,contributions:handoff.contributions,batchContributions:changes,fileChanges:compare.diffs.map(d=>({path:d.new_path,oldPath:d.old_path??d.new_path,change:d.new_file?'added':d.deleted_file?'deleted':'modified'}))};
}
async function reserve(config,api,p,context,policy){
 for(let attempt=0;attempt<32;attempt++){
  const tags=await listAll(api,p,'/repository/tags');const recovered=await recoverBatch(config,api,p,context,tags);if(recovered)return recovered;
  const data=await definition(config,api,p,context,policy);
  const pending=await listAll(api,p,'/merge_requests',{state:'opened',target_branch:policy.release});
  const occupied=[...tags,...tags.filter(t=>t.name.startsWith(reservationPrefix)).map(t=>({name:t.name.slice(reservationPrefix.length)})),...pending.map(m=>readBlock(m.description,'devrelay-release')).filter(r=>r?.codeRepository===config.codeRepository&&r.version).map(r=>({name:r.version}))];
  const allocation=nextVersion(occupied,config.releaseVersion);const baseline=nextVersion(tags,config.releaseVersion);
  if(baseline.previousCommitSha){try{await exactTree(api,p,data.releaseBaseSha,baseline.previousCommitSha);}catch{throw new Error('Main contains an unpublished change; finish the prior publication before starting this batch');}}
  else{const priorMain=await api.mergedRequestsForSha(config.codeRepository,data.releaseBaseSha);if(priorMain.some(m=>readBlock(m.description,'devrelay-release')))throw new Error('The first main release has not been published yet; finish it before starting this batch');}
  const snapshot={...data,version:allocation.version,previousTag:baseline.previousTag,...(baseline.previousCommitSha?{previousCommitSha:baseline.previousCommitSha}:{}),versionReservationTag:reservationPrefix+allocation.version};snapshot.candidateBranch=batchCandidateBranch(snapshot);
  try{await api.request('POST',api.projectPath(p,'/repository/tags'),{body:{tag_name:snapshot.versionReservationTag,ref:snapshot.candidateSha,message:'DevRelay-Version-Reservation: '+digest(snapshot)+'\n\n'+recordBlock('devrelay-release-reservation',snapshot)}});}
  catch(error){const actual=await optionalTag(api,p,snapshot.versionReservationTag);if(actual){const owner=reservationSnapshot(config,actual);if(owner.batchId===snapshot.batchId){validateBatchContext(owner,config,context);await bindBatch(api,p,owner);return owner;}continue;}throw error;}
  await bindBatch(api,p,snapshot);return snapshot;
 }
 throw new Error('Release version contention exceeded the retry bound; rerun the same manager job');
}
export function batchMarkdown(config,p,snapshot){
 const compare=p.web_url+'/-/compare/'+encodeURIComponent(snapshot.previousTag??snapshot.releaseBaseSha)+'...'+encodeURIComponent(snapshot.candidateSha);
 return['# 发布批次 '+snapshot.version,'','- 批次：'+snapshot.batchId,'- 测试交付：'+snapshot.deliveryId,'- QA：'+(snapshot.acceptance.outcome==='skipped'?'按配置跳过':snapshot.acceptanceActor+'，通过'),'- 发布代码：'+snapshot.candidateSha,'- 上一正式版本：'+(snapshot.previousTag??'首次发布'),'- 版本差异：'+compare,'','## 本批次功能与修复',...(snapshot.batchContributions.length?snapshot.batchContributions.map(c=>'- '+(c.issueIid?'#'+c.issueIid+' / ':'')+'!'+c.mergeRequestIid+'：'+c.scope):['- 本批次没有新增的业务议题贡献；文件变化见下。']),'','## 文件变化',...(snapshot.fileChanges.length?snapshot.fileChanges.map(f=>'- '+f.change+' '+f.path):['- 无文件差异。']),'','代码已按本批次冻结。后续进入 '+config.integrationBranch+' 的修改留到下一批次。本 MR 仍由项目经理在 GitLab 审核合入 '+config.releaseBranch+'。'].join('\n');
}
export async function createReleaseBatch(config,api,context){
 if(!enabled(config,'release')||mainRelease(config))throw Error('Branch release-batch node is disabled or uses GitLab Release mode');
 const{p,job}=await assertCI(config,api,context,['devrelay-release-batch']);const policy=branchPolicy(config,p);
 if(context.branch!==policy.integration||!['running','success'].includes(job.status)||!config.projectManagers?.includes(job.user?.username))throw new Error('Only a configured project manager may manually start a release batch on the integration branch');
 const snapshot=await reserve(config,api,p,context,policy);
 const matches=(await api.mergeRequestsByBranch(config.codeRepository,snapshot.candidateBranch)).filter(m=>m.target_branch===policy.release);
 let mr=matches.find(m=>['opened','merged'].includes(m.state));const reused=!!mr;
 if(mr?.state==='merged'){if(mr.sha!==snapshot.candidateSha)throw new Error('Merged batch candidate differs from its frozen source');}
 else{let branch;try{branch=await api.branch(config.codeRepository,snapshot.candidateBranch);}catch(error){if(error.status!==404)throw error;branch=await api.openBranch(config.codeRepository,snapshot.candidateBranch,snapshot.candidateSha);}if(branch.commit.id!==snapshot.candidateSha)throw new Error('Frozen batch candidate branch changed');}
 const markdown=batchMarkdown(config,p,snapshot);
 if(mr){if(digest(readBlock(mr.description,'devrelay-release'))!==digest(snapshot))throw new Error('Existing release MR differs from the reserved batch');}
 else{if(matches.some(m=>m.state==='closed'))throw new Error('This release batch was closed; create a new tested develop pipeline for a new batch');const reviewers=await Promise.all(config.projectManagers.map(u=>api.findUser(config.codeRepository,u)));if(reviewers.some(r=>!r))throw new Error('Project manager is not a code-project member');mr=await api.createMergeRequest(config.codeRepository,{sourceBranch:snapshot.candidateBranch,targetBranch:policy.release,title:'release: '+snapshot.version+' / '+snapshot.batchId,description:'DevRelay-Release: '+digest(snapshot)+'\n\n'+markdown+'\n\n<details><summary>系统校验与追溯清单</summary>\n\n'+recordBlock('devrelay-release',snapshot)+'\n</details>',labels:['devrelay-release'],reviewerIds:reviewers.map(r=>r.id)});}
 if(reused&&mr.state==='opened'&&typeof api.createMRPipeline==='function')await api.createMRPipeline(config.codeRepository,mr.iid);
 const approval={schemaVersion:1,batchId:snapshot.batchId,version:snapshot.version,codeRepository:config.codeRepository,pipelineId:context.pipelineId,jobId:context.jobId,actor:job.user.username,candidateSha:context.commitSha,snapshotDigest:digest(snapshot)};
 return{snapshot,approval,markdown,mergeRequest:mr.web_url,mergeRequestIid:mr.iid,reused,automaticallyMerged:false};
}
export async function verifyReleaseBatch(config,api,data,{wait=ms=>new Promise(resolve=>setTimeout(resolve,ms)),attempts=20}={}){
 const p=await api.project(config.codeRepository);
 if(data.schemaVersion!==4||data.candidateBranch!==batchCandidateBranch(data)||data.batchId!=='release-p'+data.testPipelineId||data.versionReservationTag!==reservationPrefix+data.version||data.integrationBranch!==config.integrationBranch||data.releaseBranch!==config.releaseBranch)throw new Error('Invalid release batch identity');
 const snapshot=reservationSnapshot(config,await optionalTag(api,p,data.versionReservationTag));if(digest(snapshot)!==digest(data))throw new Error('Release snapshot differs from the immutable reserved batch');await bindBatchReadOnly(api,p,data);
 const pipeline=await api.request('GET',api.projectPath(p,'/pipelines/'+data.testPipelineId));if(pipeline.sha!==data.candidateSha||pipeline.ref!==branchPolicy(config,p).integration||pipeline.source==='merge_request_event')throw new Error('Manager release batch pipeline identity mismatch');
 for(let attempt=0;attempt<=attempts;attempt++){
  const jobs=await listAll(api,p,'/pipelines/'+data.testPipelineId+'/jobs',{include_retried:true});const managers=jobs.filter(j=>j.name==='devrelay-release-batch'&&j.pipeline?.id===data.testPipelineId&&j.commit?.id===data.candidateSha&&config.projectManagers.includes(j.user?.username));
  for(const job of managers.filter(j=>j.status==='success').sort((a,b)=>b.id-a.id)){let artifact;try{artifact=await readArtifact(api,p,job.id,'devrelay-release-batch.json');}catch(error){if([404,410].includes(error.status))continue;throw error;}const approval=artifact.approval;
   if(digest(artifact.snapshot)===digest(data)&&approval?.snapshotDigest===digest(data)&&approval.batchId===data.batchId&&approval.version===data.version&&approval.codeRepository===config.codeRepository&&approval.pipelineId===data.testPipelineId&&approval.jobId===job.id&&approval.actor===job.user.username&&approval.candidateSha===data.candidateSha)return approval;
  }
  if(attempt===attempts||!managers.some(j=>['running','pending','preparing'].includes(j.status)))break;
  await wait(500);
 }
 throw new Error('A successful manual release-batch job by a configured project manager is required');
}
async function bindBatchReadOnly(api,p,data){const tag=await optionalTag(api,p,batchTagName(data.testPipelineId));const link=readBlock(tag?.message,'devrelay-release-batch');if(tag?.commit?.id!==data.candidateSha||link?.batchId!==data.batchId||link?.reservationTag!==data.versionReservationTag||link?.snapshotDigest!==digest(data))throw new Error('Release batch index no longer matches the reserved version');}
export function checkBatchVersion(config,data,tags){
 const baseline=nextVersion(tags,config.releaseVersion);
 if(baseline.previousTag!==data.previousTag||nextVersion([...tags,{name:data.version}],config.releaseVersion).previousTag!==data.version)throw new Error('Published version baseline changed; use a new tested release batch');
}
