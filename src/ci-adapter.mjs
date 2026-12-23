// DevRelay reads native CI results. It never connects to deployment hosts.
export const existingCI=config=>config.ciAdapter?.mode==='existing-ci';
export const relative=p=>typeof p==='string'&&!/^[A-Za-z]:|[\\\x00-\x1f]/.test(p)&&!p.startsWith('/')&&!p.split('/').some(s=>!s||s==='.'||s==='..');
export function validateCIAdapter(config){
  const a=config.ciAdapter;if(a===undefined)return;
  if(!a||a.mode!=='existing-ci'||typeof a.runtimeImage!=='string'||!a.runtimeImage.trim())throw Error('existing-ci requires runtimeImage (Node >=22.12)');
  if(a.services||a.deployment||a.runtime||a.runtimeBeforeScript)throw Error('Deployment topology belongs to native CI; configure checkpoint job names only');
  if(a.environment?.mode!=='shared'||!a.environment.name)throw Error('existing-ci requires environment.mode=shared and an environment display name; no server configuration');
  if(enabled(config,'handoff')&&(!Array.isArray(a.checkpoints?.handoff?.afterJobs)||!a.checkpoints.handoff.afterJobs.length))throw Error('Map existing native jobs in ciAdapter.checkpoints.handoff.afterJobs');
  for(const [name,checkpoint]of Object.entries(a.checkpoints??{})){
    if(!['handoff','publish'].includes(name)||!Array.isArray(checkpoint.afterJobs)||checkpoint.afterJobs.some(j=>typeof j!=='string'||!j.trim()||j.startsWith('devrelay-'))||new Set(checkpoint.afterJobs).size!==checkpoint.afterJobs.length)throw Error('Checkpoint afterJobs must contain unique native job names');
    if(checkpoint.manifest&&(!checkpoint.manifest.job||!checkpoint.afterJobs.includes(checkpoint.manifest.job)||!relative(checkpoint.manifest.path)))throw Error('Optional checkpoint manifest needs an afterJobs job and repository-relative artifact path');
  }
  if(!mainRelease(config)&&config.releaseVersion?.prefix!=='devrelay-batch-v')throw Error('existing-ci uses devrelay-batch-v for DevRelay batch tracking; native service tags stay unchanged');
  if(mainRelease(config)&&!/^[-A-Za-z0-9_]*$/.test(config.releaseVersion?.prefix??'v'))throw Error('GitLab Release tag prefix uses letters/numbers/hyphen/underscore');
}
export async function nativeCheckpoint(config,api,{commitSha,pipelineId},name){
  validateCIAdapter(config);
  const spec=config.ciAdapter.checkpoints[name]??{afterJobs:[]},p=await api.project(config.codeRepository),jobs=[];
  for(let page=1;page<=50;page++){
    const batch=await api.request('GET',api.projectPath(p,'/pipelines/'+pipelineId+'/jobs'),{query:{per_page:100,page,include_retried:false}});
    if(!Array.isArray(batch))throw Error('Invalid native CI jobs response');jobs.push(...batch);
    if(batch.length<100)break;if(page===50)throw Error('Incomplete native CI jobs');
  }
  const checked=[];
  for(const name of spec.afterJobs){
    const job=jobs.find(j=>j.name===name);
    if(!job||job.status!=='success'||job.allow_failure||job.commit?.id!==commitSha||job.pipeline?.id!==pipelineId)throw Error('Native CI checkpoint job has not succeeded for this exact commit: '+name);
    checked.push({id:job.id,name:job.name,status:job.status,url:job.web_url??null,artifacts:job.artifacts??[],artifactFile:job.artifacts_file?.filename??null});
  }
  let images=[];
  if(spec.manifest){
    const job=checked.find(j=>j.name===spec.manifest.job);
    const data=await api.request('GET',api.projectPath(p,'/jobs/'+job.id+'/artifacts/'+spec.manifest.path));
    if(data?.schemaVersion!==1||data.commitSha!==commitSha||!Array.isArray(data.images)||!data.images.length||data.images.some(i=>!i.reference||!/^sha256:[a-f0-9]{64}$/.test(i.digest??'')))throw Error('Native manifest must bind actual immutable images to this exact commit');
    images=data.images;
  }
  return{schemaVersion:1,checkpoint:name,codeRepository:config.codeRepository,commitSha,pipelineId,jobs:checked,images,verification:'native-ci-job-results',note:'Native CI owns test/build/deploy commands. Job success is not a substitute for issue-case self-tests or human QA.'};
}
import {enabled,mainRelease} from './flow-policy.mjs';
