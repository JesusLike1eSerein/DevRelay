import {enabled,mainRelease} from '../src/flow-policy.mjs';
import {verifyTagRelease,publishTagRelease} from '../src/tag-release.mjs';
import fs from 'node:fs/promises';
import { loadConfig, getGitLabToken } from '../src/config.mjs';
import { GitLabClient } from '../src/gitlab.mjs';
import { createCloudHandoff,recordCloudAcceptance,prepareRelease,publishRelease,releaseGate,readBlock,assertCurrentReleaseHead } from '../src/cloud-flow.mjs';
import { branchPolicy } from '../src/branch-policy.mjs';
import { executeAcceptance } from '../src/acceptance-runner.mjs';
import { executeReleaseBatch } from '../src/release-batch-runner.mjs';
const config=await loadConfig();const token=process.env.DEVRELAY_AUTOMATION_TOKEN??getGitLabToken();const code=new GitLabClient({baseUrl:config.gitlabUrl,token});const knowledge=new GitLabClient({baseUrl:config.gitlabUrl,token:process.env.DEVRELAY_KNOWLEDGE_READ_TOKEN??token});
const issue=new GitLabClient({baseUrl:config.gitlabUrl,token:process.env.DEVRELAY_ISSUE_TOKEN??token});
const api=new Proxy(code,{get(target,key){const value=target[key];if(typeof value!=='function')return value;return(...args)=>{const selected=args[0]===config.knowledgeRepository?knowledge:args[0]===config.issueProject&&config.issueProject!==config.codeRepository?issue:target;return selected[key](...args);};}});
const context={jobId:Number(process.env.CI_JOB_ID),pipelineId:Number(process.env.CI_PIPELINE_ID),commitSha:process.env.CI_COMMIT_SHA,branch:process.env.CI_COMMIT_BRANCH??process.env.CI_COMMIT_TAG,tag:process.env.CI_COMMIT_TAG};
const command=process.argv[2];
try{
 if(command==='handoff'){const result=await createCloudHandoff(config,api,context);await fs.writeFile('devrelay-handoff.json',JSON.stringify(result.data,null,2));await fs.writeFile('test-delivery.md',result.markdown);console.log('Test handoff generated for '+result.data.deliveryId);}
 else if(command==='accept'||command==='reject'){
  const outcome=command==='accept'?'passed':'rejected';const findings=process.env.TEST_FINDINGS??(outcome==='passed'?'测试负责人手动确认：已按测试交付文档完成验收。':'测试负责人手动退回：请补充问题记录并修复后重新交测。');
  const result=await executeAcceptance(config,api,context,{outcome,findings});
  if(outcome==='passed'){console.log(result.nextAction);}
  else console.log('Rejection recorded; restore the issue in the local AI to continue repair.');
 }
 else if(command==='release-gate-tag'){let data;for(let attempt=0;attempt<10;attempt++){try{data=await verifyTagRelease(config,api,context);break;}catch(e){if(e.status!==404||attempt===9)throw e;await new Promise(r=>setTimeout(r,3000));}}await fs.writeFile('devrelay-release-gate.json',JSON.stringify(data,null,2));console.log('Manager-created Release and beta acceptance verified.');}
 else if(command==='release-batch'){if(mainRelease(config))throw Error('Use GitLab Releases; no main promotion MR in this mode');const result=await executeReleaseBatch(config,api,context);console.log('Release batch '+result.snapshot.batchId+' / '+result.snapshot.version+': '+result.mergeRequest);}
 else if(command==='publish'){const result=await (mainRelease(config)?publishTagRelease(config,api,context):publishRelease(config,api,context));await fs.writeFile('release-notes.md',result.markdown);await fs.writeFile('devrelay-release.json',JSON.stringify(result.data,null,2));console.log(result.releaseUrl);}
 else if(command==='release-gate'){const mr=await api.mergeRequest(config.codeRepository,Number(process.env.CI_MERGE_REQUEST_IID));await releaseGate(config,api,mr);console.log('Frozen tested release candidate verified; manager merge still required.');}
 else if(command==='verify-production'){await assertCurrentReleaseHead(config,api,context);console.log('Current production release revision verified.');}
 else if(command==='fetch-tested-build'){
  const p=await api.project(config.codeRepository);const policy=branchPolicy(config,p);if(context.branch!==policy.release)throw new Error('Only release pipelines may fetch a tested build');await assertCurrentReleaseHead(config,api,context);const mrs=await api.mergedRequestsForSha(config.codeRepository,context.commitSha);const mr=mrs.find(m=>readBlock(m.description,'devrelay-release'));if(!mr)throw new Error('No release candidate');const data=await releaseGate(config,api,mr,{merged:true});const jobs=await api.request('GET',api.projectPath(p,'/pipelines/'+data.testPipelineId+'/jobs'),{query:{per_page:100}});const job=jobs.find(j=>j.name==='build-image'&&j.status==='success');if(!job)throw new Error('Tested build unavailable');const r=await api.fetchImpl(api.baseUrl+'/api/v4'+api.projectPath(p,'/jobs/'+job.id+'/artifacts/image.docker.tar'),{headers:{'PRIVATE-TOKEN':api.token},signal:AbortSignal.timeout(120000),redirect:'error'});if(!r.ok)throw new Error('Tested image artifact expired or unavailable');await fs.writeFile('image.docker.tar',Buffer.from(await r.arrayBuffer()));await fs.writeFile('devrelay-tested-source.json',JSON.stringify(data,null,2));console.log('Fetched exact tested image; no production rebuild.');
 }
 else throw new Error('Unknown cloud command');
}catch(e){console.error(e.message);process.exitCode=1;}
