import {mainRelease} from './flow-policy.mjs';
import fs from 'node:fs/promises';
import path from 'node:path';
import {recordCloudAcceptance} from './cloud-flow.mjs';

export async function executeAcceptance(config,api,context,{outcome,findings,directory='.'}){
 const detailDir=path.join(directory,'devrelay-acceptance-details');await fs.mkdir(detailDir,{recursive:true});
 const write=async(name,value)=>fs.writeFile(path.join(directory,name),JSON.stringify(value,null,2)+'\n');
 const report={schemaVersion:1,operation:outcome==='passed'?'accept':'reject',pipelineId:context.pipelineId,jobId:context.jobId,commitSha:context.commitSha,status:'running',humanTestingPassed:false};
 try{
  const result=await recordCloudAcceptance(config,api,context,{outcome,findings});await write('devrelay-acceptance.json',result.data);
  const nextAction=outcome==='passed'&&mainRelease(config)?'A configured manager may create a GitLab Release using the formal version and this delivery beta tag as the source.':outcome==='passed'?'A project manager may now run devrelay-release-batch to freeze the complete release batch.':'Continue repairs and create a new test delivery.';
  report.nextAction=nextAction;
  report.status='completed';report.deliveryId=result.data.deliveryId;report.reused=result.reused===true;report.humanTestingPassed=outcome==='passed';
  return{...result,nextAction};
 }catch(error){report.status='blocked';report.error=String(error.message).replaceAll(api.token||'__no_token__','[REDACTED]');report.nextAction='Keep this delivery history. For an opposite decision, start a NEW develop pipeline and verify its new delivery ID; retrying an old job does not create a new round.';throw error;}
 finally{await write('devrelay-acceptance-details/operation.json',report);}
}
