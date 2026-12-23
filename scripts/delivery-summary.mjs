import fs from 'node:fs/promises';
import path from 'node:path';
import {GitLabClient} from '../src/gitlab.mjs';
import {createDeliverySummary,gitHistory,summaryMarkdown} from '../src/delivery-summary.mjs';
try{
 const config=JSON.parse(await fs.readFile(process.env.DEVRELAY_SUMMARY_CONFIG??process.env.DEVRELAY_CONFIG,'utf8'));
 const api=new GitLabClient({baseUrl:config.gitlabUrl,token:process.env.DEVRELAY_SUMMARY_TOKEN??process.env.DEVRELAY_AUTOMATION_TOKEN??process.env.GL_MR_TOKEN});
 const context={jobId:Number(process.env.CI_JOB_ID),pipelineId:Number(process.env.CI_PIPELINE_ID),commitSha:process.env.CI_COMMIT_SHA,branch:process.env.CI_COMMIT_BRANCH,candidateVersions:process.env.DEVRELAY_CANDIDATE_VERSIONS_FILE?JSON.parse(await fs.readFile(process.env.DEVRELAY_CANDIDATE_VERSIONS_FILE,'utf8')):[]};
 const data=await createDeliverySummary(config,api,context,gitHistory(process.cwd()));
 const out='delivery-summary';await fs.mkdir(path.join(out,'documents'),{recursive:true});
 await fs.writeFile(path.join(out,'summary.json'),JSON.stringify(data,null,2));
 await fs.writeFile(path.join(out,'summary.md'),summaryMarkdown(data));
 await fs.writeFile(path.join(out,'requirements.md'),data.issues.map(i=>'# '+i.title+'\n\n'+i.url+'\n\n'+i.description).join('\n\n---\n\n')||'未找到关联需求议题。\n');
 await fs.writeFile(path.join(out,'merge-requests.md'),data.features.map(m=>'# !'+m.iid+' '+m.title+'\n\n'+m.url+'\n\n'+m.description).join('\n\n---\n\n')||'本范围无 MR。\n');
 for(const [i,d]of data.documents.entries())if(d.status==='available')await fs.writeFile(path.join(out,'documents',i+'.md'),d.content);
 console.log('Delivery summary generated: '+data.summaryId+'; formal release remains a manager action.');
}catch(error){console.error(error.message);process.exitCode=1;}
