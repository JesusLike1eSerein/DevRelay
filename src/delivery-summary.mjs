import {nextVersion} from './release-version.mjs';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
const exec=promisify(execFile);
export const summaryJob='devrelay-release-summary';
const artifact='delivery-summary/summary.json';
const shaPattern=/^[a-f0-9]{40,64}$/;
export async function pages(api,p,tail,query={}){
 const values=[];
 for(let page=1;page<=2000;page++){
  const rows=await api.request('GET',api.projectPath(p,tail),{query:{...query,per_page:100,page}});
  if(!Array.isArray(rows))throw Error('Invalid paginated response: '+tail);
  values.push(...rows);if(rows.length<100)return values;
 }
 throw Error('Pagination limit reached; refusing an incomplete delivery summary');
}
export function gitHistory(cwd){
 const git=async args=>(await exec('git',args,{cwd,encoding:'utf8',maxBuffer:64*1024*1024})).stdout;
 return{
  async collect(base,head){
   if(!shaPattern.test(head)||(base&&!shaPattern.test(base)))throw Error('Invalid summary commit');
   if((await git(['rev-parse','--is-shallow-repository'])).trim()!=='false')throw Error('Full Git history is required (GIT_DEPTH=0)');
   if(base)await git(['merge-base','--is-ancestor',base,head]);
   const range=base?base+'..'+head:head;
   const rows=(await git(['log','--format=%H%x00%s%x00%aI',range])).trim();
   const commits=rows?rows.split('\n').map(line=>{const[id,title,date]=line.split('\0');return{id,title,date};}):[];
   const paths=(await git(base?['diff','--name-only','-z',base,head]:['ls-tree','-r','--name-only','-z',head])).split('\0').filter(Boolean);
   return{commits,paths};
  },
  async document(head,path){
   if(!/\.md$/i.test(path)||path.startsWith('/')||path.split('/').some(x=>x==='..')||/[\0\r\n]/.test(path))return null;
   try{const size=Number((await git(['cat-file','-s',head+':'+path])).trim());if(size>2*1024*1024)return{path,status:'too-large'};
    return{path,status:'available',content:await git(['show',head+':'+path])};
   }catch(error){if(error.code===128)return{path,status:'deleted-or-unavailable'};throw error;}
  }
 };
}
async function checkpoint(api,p,branch){
 for(let page=1;page<=2000;page++){
  const rows=await api.request('GET',api.projectPath(p,'/jobs'),{query:{'scope[]':'success',per_page:100,page}});
  for(const job of rows){
   if(job.name!==summaryJob||job.ref!==branch||job.status!=='success')continue;
   const pipeline=await api.request('GET',api.projectPath(p,'/pipelines/'+job.pipeline.id));
   if(pipeline.ref!==branch||pipeline.source==='merge_request_event')continue;
   const url=api.baseUrl+'/api/v4'+api.projectPath(p,'/jobs/'+job.id+'/artifacts/'+artifact);
   const response=await api.fetchImpl(url,{headers:{'PRIVATE-TOKEN':api.token},signal:AbortSignal.timeout(20000),redirect:'error'});
   if(!response.ok)throw Error('Previous successful summary artifact unavailable; restore it before advancing the baseline (job '+job.id+')');
   const data=await response.json();
   if(data.schemaVersion!==1||data.projectId!==p.id||data.branch!==branch||data.jobId!==job.id||data.pipelineId!==pipeline.id||data.commitSha!==pipeline.sha||!shaPattern.test(data.commitSha))throw Error('Previous summary identity mismatch');
   return data;
  }
  if(rows.length<100)return null;
 }
 throw Error('Summary job history exceeds pagination limit');
}
const docKind=path=>/prd|requirement|需求/i.test(path)?'requirement':/design|设计/i.test(path)?'design':/test|验收|测试/i.test(path)?'test':'knowledge';
export async function createDeliverySummary(config,api,context,history){
 const p=await api.project(config.codeRepository);
 const branch=config.integrationBranch??'main';
 const job=await api.request('GET',api.projectPath(p,'/jobs/'+context.jobId));
 const pipeline=await api.request('GET',api.projectPath(p,'/pipelines/'+context.pipelineId));
 if(context.branch!==branch||job.name!==summaryJob||job.status!=='running'||job.pipeline?.id!==pipeline.id||job.commit?.id!==context.commitSha||pipeline.sha!==context.commitSha||pipeline.ref!==branch||!['push','web','api','schedule'].includes(pipeline.source))throw Error('Summary requires a running post-merge main job with matching CI identity');
 const actor=job.user?.username;
 if(!actor)throw Error('Missing GitLab job actor');
 const member=await api.request('GET',api.projectPath(p,'/members/all/'+job.user.id));
 if(member.access_level<40||(config.projectManagers?.length&&!config.projectManagers.includes(actor)))throw Error('Only a configured manager / project Maintainer may summarize delivery');
 const current=async()=>{if((await api.branch(config.codeRepository,branch)).commit.id!==context.commitSha)throw Error('Main advanced; click the latest main pipeline summary button');};
 await current();
 const prior=await checkpoint(api,p,branch);
 if(prior?.commitSha===context.commitSha){await current();return{...prior,jobId:context.jobId,pipelineId:context.pipelineId,actor,recoveredFromJob:prior.jobId};}
 const base=prior?.commitSha??config.releaseSummary?.initialSha??null;
 const changes=await history.collect(base,context.commitSha);
 const ids=new Set(changes.commits.map(c=>c.id));
 const requests=(await pages(api,p,'/merge_requests',{state:'merged',target_branch:branch,order_by:'updated_at',sort:'desc'})).filter(m=>ids.has(m.merge_commit_sha)||ids.has(m.squash_commit_sha)||(!m.merge_commit_sha&&!m.squash_commit_sha&&ids.has(m.sha)));
 const features=[],issues=new Map(),warnings=[];
 for(const brief of requests){
  const mr=await api.request('GET',api.projectPath(p,'/merge_requests/'+brief.iid));
  const linked=await pages(api,p,'/merge_requests/'+mr.iid+'/closes_issues');
  // Plain issue mentions are common in existing projects (they need not auto-close).
  const mentioned=[...new Set([...((mr.title??'')+' '+(mr.description??'')).matchAll(/(?:^|[^\w/])#([1-9][0-9]*)\b/g)].map(m=>Number(m[1])))];
  for(const iid of mentioned){if(linked.some(i=>i.iid===iid&&(!i.project_id||i.project_id===p.id)))continue;
   try{linked.push(await api.request('GET',api.projectPath(p,'/issues/'+iid)));}catch(error){if(error.status!==404)throw error;warnings.push('!'+mr.iid+' 引用 #'+iid+'，但未找到对应议题。');}
  }
  for(const issue of linked)issues.set(issue.id,{id:issue.id,iid:issue.iid,title:issue.title,url:issue.web_url,description:issue.description??''});
  const refs=[...new Set(((mr.description??'')+' '+linked.map(i=>i.description??'').join(' ')).match(/(?:[\w./-]+\/)?[\w.-]+\.md\b/g)??[])];
  features.push({iid:mr.iid,title:mr.title,url:mr.web_url,description:mr.description??'',issues:linked.map(i=>i.id),documentPaths:refs,sourceBranch:mr.source_branch,mergedAt:mr.merged_at});
  if(!linked.length)warnings.push('!'+mr.iid+' 未关联可确认的需求议题；请查看 MR 原文。');
 }
 const docPaths=[...new Set([...changes.paths.filter(p=>/\.md$/i.test(p)),...features.flatMap(m=>m.documentPaths)])];
 const documents=[];
 for(const path of docPaths){const doc=await history.document(context.commitSha,path);if(doc)documents.push({...doc,kind:docKind(path),url:p.web_url+'/-/blob/'+context.commitSha+'/'+path.split('/').map(encodeURIComponent).join('/')});}
 if(!documents.some(d=>d.kind==='design'&&d.status==='available'))warnings.push('本范围未找到设计文档快照；不代表无需设计或已通过设计审核。');
 if(!documents.some(d=>d.kind==='requirement'&&d.status==='available')&&!issues.size)warnings.push('本范围缺少可确认的需求正文。');
 const jobs=await pages(api,p,'/pipelines/'+pipeline.id+'/jobs',{include_retried:false});
 const evidence=jobs.filter(j=>j.id!==context.jobId).map(j=>({id:j.id,name:j.name,status:j.status,allowFailure:j.allow_failure,url:j.web_url,artifacts:j.artifacts_file?.filename?j.web_url+'/artifacts/browse':null}));
 for(const j of evidence.filter(j=>['failed','canceled','running','pending'].includes(j.status)))warnings.push('流水线任务 '+j.name+'：'+j.status+'（汇总不代表测试或发布批准）。');
 if(!evidence.some(j=>/test|accept|smoke/i.test(j.name)&&j.status==='success'))warnings.push('未取得成功测试任务证据，测试状态待确认。');
 let testReport;try{testReport=await api.request('GET',api.projectPath(p,'/pipelines/'+pipeline.id+'/test_report_summary'));}catch(error){if(error.status!==404)throw error;warnings.push('GitLab 测试报告不可用；参见各测试任务。');testReport=null;}
 const candidateVersions=context.candidateVersions?.length?context.candidateVersions:config.releaseVersion?[{service:config.project?.name??config.codeRepository,version:nextVersion(await pages(api,p,'/repository/tags'),config.releaseVersion).version+'-beta.p'+pipeline.id+'.g'+context.commitSha.slice(0,12)}]:[];
 if(!candidateVersions.length)warnings.push('未配置项目候选版本推导；本次仅生成候选交付编号，经理发版时仍须选择正式版本。');
 await current();
 return{schemaVersion:1,summaryId:'delivery-p'+pipeline.id+'.g'+context.commitSha.slice(0,12),projectId:p.id,codeRepository:config.codeRepository,projectUrl:p.web_url,branch,jobId:job.id,pipelineId:pipeline.id,pipelineUrl:pipeline.web_url,actor,createdAt:new Date().toISOString(),commitSha:context.commitSha,baseSha:base,baseline:prior?{kind:'previous-successful-summary',jobId:prior.jobId,pipelineId:prior.pipelineId}:base?{kind:'configured-initial-sha'}:{kind:'first-full-history'},candidateVersions,features,issues:[...issues.values()],commits:changes.commits,fileChanges:changes.paths,documents,evidence,testReport,warnings};
}
const line=value=>String(value??'').replace(/[\r\n]+/g,' ').replaceAll('|','\|');
export function summaryMarkdown(data){
 const l=['# 交付清单与候选版本','','候选整理结果；正式发版仍由经理操作。','','- 候选交付：'+data.summaryId,'- 操作人：'+data.actor,'- 提交：'+data.commitSha,'- 基线：'+(data.baseSha??'首次完整历史（包含所有可达提交）'),'- 流水线：'+data.pipelineUrl,'- 上次成功整理任务：'+(data.baseline.jobId??'无'),'','## 候选版本',...(data.candidateVersions.length?data.candidateVersions.map(v=>'- '+line(v.service)+': '+line(v.version)):['- '+data.summaryId+'（交付编号，非正式业务版本）']),'','## 功能与修复',...(data.features.length?data.features.map(m=>'- [!'+m.iid+' '+line(m.title)+']('+m.url+')'):['- 无本范围 MR；直接提交见修改记录。']),'','## 需求',...(data.issues.length?data.issues.map(i=>'- [#'+i.iid+' '+line(i.title)+']('+i.url+')，正文见 requirements.md'):['- 未找到关联需求议题。']),'','## 设计、测试与知识文档',...data.documents.map((d,i)=>'- '+d.kind+' ['+line(d.path)+']('+d.url+')：'+d.status+(d.status==='available'?'；快照 documents/'+i+'.md':'')),'','## 测试与产物',...data.evidence.map(j=>'- ['+line(j.name)+']('+j.url+')：'+j.status+(j.artifacts?'；[产物]('+j.artifacts+')':'')),'','## 缺项与风险',...(data.warnings.length?data.warnings.map(w=>'- '+w):['- 未发现自动收集缺项；仍需人工审核验收。']),'','## 修改记录',...data.commits.map(c=>'- '+c.id.slice(0,12)+' '+line(c.title)),'','## 文件变化',...data.fileChanges.map(p=>'- '+line(p)),''];
 return l.join('\n');
}
