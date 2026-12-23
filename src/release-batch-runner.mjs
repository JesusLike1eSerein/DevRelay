import fs from 'node:fs/promises';
import path from 'node:path';
import {createReleaseBatch} from './release-batch.mjs';
export async function executeReleaseBatch(config,api,context,{directory='.'}={}){
 const details=path.join(directory,'devrelay-release-batch-details');await fs.mkdir(details,{recursive:true});
 const report={schemaVersion:1,pipelineId:context.pipelineId,jobId:context.jobId,status:'running',automaticallyMerged:false};
 try{const result=await createReleaseBatch(config,api,context);await fs.writeFile(path.join(directory,'devrelay-release-batch.json'),JSON.stringify({snapshot:result.snapshot,approval:result.approval,mergeRequest:result.mergeRequest},null,2)+'\n');await fs.writeFile(path.join(directory,'devrelay-release-batch-details/release-batch.md'),result.markdown);report.status='prepared';report.batchId=result.snapshot.batchId;report.version=result.snapshot.version;report.mergeRequest=result.mergeRequest;report.reused=result.reused;return result;}
 catch(error){report.status='blocked';report.error=String(error.message).replaceAll(api.token||'__no_token__','[REDACTED]');report.nextAction='Retry this manager job to recover a reserved batch; use the latest fully tested develop pipeline for a new batch.';throw error;}
 finally{await fs.writeFile(path.join(details,'operation.json'),JSON.stringify(report,null,2)+'\n');}
}
