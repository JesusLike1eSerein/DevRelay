import {repositoryFileChanges} from './repository-comparison.mjs';
import {enabled,mainRelease,policyDigest,flowPolicy} from './flow-policy.mjs';
import {digest} from './iterative.mjs';
import {listAll,readBlock,recordBlock,readArtifact,trustedHandoff,trustedCloudTest,nextVersion,assertCI} from './cloud-flow.mjs';
import {existingCI,nativeCheckpoint} from './ci-adapter.mjs';

const shaPattern=/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/;
export function formalTag(config,tag){
  const prefix=config.releaseVersion?.prefix??'v';
  const tail=typeof tag==='string'&&tag.startsWith(prefix)?tag.slice(prefix.length):'';
  return /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(tail);
}
export function betaVersion(config,tags,sha,pipelineId){
  if(!shaPattern.test(sha??'')||!Number.isSafeInteger(pipelineId)||pipelineId<1)throw Error('Beta version requires exact SHA and pipeline ID');
  return nextVersion(tags,config.releaseVersion).version+'-beta.p'+pipelineId+'.g'+sha.slice(0,12);
}
export async function freezeBeta(config,api,data){
  if(!mainRelease(config))return data;
  const p=await api.project(config.codeRepository),tags=await listAll(api,p,'/repository/tags');
  const existing=tags.find(t=>t.commit?.id===data.testedCommitSha&&t.name.endsWith('-beta.p'+data.pipelineId+'.g'+data.testedCommitSha.slice(0,12)));
  const tag=existing?.name??betaVersion(config,tags,data.testedCommitSha,data.pipelineId);
  const snapshot={schemaVersion:1,codeRepository:config.codeRepository,issueProject:config.issueProject,candidateSha:data.testedCommitSha,testPipelineId:data.pipelineId,deliveryId:data.deliveryId,betaVersion:tag,formalVersion:tag.split('-beta.')[0],policyDigest:policyDigest(config),flowPolicy:flowPolicy(config)};
  const message='DevRelay-Beta: '+digest(snapshot)+'\n\n'+recordBlock('devrelay-beta',snapshot);
  if(existing){if(digest(readBlock(existing.message,'devrelay-beta'))!==digest(snapshot))throw Error('Beta tag belongs to a different delivery/policy');}
  else{try{await api.request('POST',api.projectPath(p,'/repository/tags'),{body:{tag_name:tag,ref:data.testedCommitSha,message}});}catch(e){const actual=await api.request('GET',api.projectPath(p,'/repository/tags/'+encodeURIComponent(tag)));if(actual.commit?.id!==data.testedCommitSha||digest(readBlock(actual.message,'devrelay-beta'))!==digest(snapshot))throw e;}}
  return{...data,betaVersion:tag,formalVersion:snapshot.formalVersion,flowPolicy:snapshot.flowPolicy,policyDigest:snapshot.policyDigest};
}
export async function verifyTagRelease(config,api,context){
  if(!mainRelease(config)||!enabled(config,'release')||!formalTag(config,context.tag))throw Error('Not an enabled GitLab Release workflow/tag');
  const p=await api.project(config.codeRepository);
  const tag=await api.request('GET',api.projectPath(p,'/repository/tags/'+encodeURIComponent(context.tag)));
  if(tag.commit?.id!==context.commitSha||!shaPattern.test(context.commitSha??''))throw Error('Formal tag changed or has wrong commit');
  const release=await api.request('GET',api.projectPath(p,'/releases/'+encodeURIComponent(context.tag)));
  if(release.tag_name!==context.tag||release.commit?.id!==context.commitSha||!config.projectManagers.includes(release.author?.username)||release.upcoming_release)throw Error('Release must be created now by a configured project manager for this exact commit');
  const head=(await api.branch(config.codeRepository,config.integrationBranch)).commit.id;
  if(!await api.isCommitAncestor(config.codeRepository,context.commitSha,head))throw Error('Release commit is outside the configured main branch');
  const tags=await listAll(api,p,'/repository/tags');
  const candidates=tags.filter(t=>t.commit?.id===context.commitSha&&t.name.startsWith(context.tag+'-beta.')).map(t=>({tag:t,data:readBlock(t.message,'devrelay-beta')})).filter(x=>x.data).sort((a,b)=>b.data.testPipelineId-a.data.testPipelineId);
  let chosen;
  for(const c of candidates){
    const d=c.data;
    if(c.tag.name!==d.betaVersion||d.formalVersion!==context.tag||d.codeRepository!==config.codeRepository||d.issueProject!==config.issueProject||d.candidateSha!==context.commitSha||d.policyDigest!==policyDigest(config)||!c.tag.message.split('\n').includes('DevRelay-Beta: '+digest(d)))continue;
    const pipeline=await api.request('GET',api.projectPath(p,'/pipelines/'+d.testPipelineId));
    if(pipeline.sha!==d.candidateSha||pipeline.ref!==config.integrationBranch||pipeline.status!=='success'||pipeline.source==='merge_request_event')continue;
    const handoff=await trustedHandoff(config,api,p,{pipelineId:d.testPipelineId,commitSha:d.candidateSha});
    if(handoff.betaVersion!==d.betaVersion||handoff.policyDigest!==d.policyDigest||handoff.deliveryId!==d.deliveryId)continue;
    let acceptance={outcome:'skipped',reason:'acceptance node disabled'};
    if(enabled(config,'acceptance')){
      const jobs=await listAll(api,p,'/pipelines/'+d.testPipelineId+'/jobs',{include_retried:true});
      const passed=jobs.filter(j=>j.name==='devrelay-accept'&&j.status==='success').sort((a,b)=>b.id-a.id)[0];
      if(!passed)continue;
      acceptance=await readArtifact(api,p,passed.id,'devrelay-acceptance.json');await trustedCloudTest(config,api,acceptance);
      if(acceptance.testedCommitSha!==context.commitSha||acceptance.deliveryId!==d.deliveryId||acceptance.pipelineId!==d.testPipelineId||acceptance.ciJobId!==passed.id||acceptance.outcome!=='passed')continue;
    }
    chosen={...d,handoff,acceptance,releaseActor:release.author.username};break;
  }
  if(!chosen)throw Error('No matching beta delivery with the enabled acceptance evidence; do not publish this tag');
  const previous=tags.filter(t=>formalTag(config,t.name)&&t.name!==context.tag);
  const baseline=nextVersion(previous,config.releaseVersion);
  if(baseline.version!==context.tag)throw Error('Formal version must be the next configured version: '+baseline.version);
  if(baseline.previousCommitSha&&!await api.isCommitAncestor(config.codeRepository,baseline.previousCommitSha,context.commitSha))throw Error('Release does not include the previous formal version');
  return{...chosen,version:context.tag,previousTag:baseline.previousTag,previousCommitSha:baseline.previousCommitSha??null,releaseUrl:release._links?.self??p.web_url+'/-/releases/'+encodeURIComponent(context.tag)};
}
export async function publishTagRelease(config,api,context){
  await assertCI(config,api,{...context,branch:context.tag},['devrelay-publish']);
  const p=await api.project(config.codeRepository),data=await verifyTagRelease(config,api,context);
  if(existingCI(config))await nativeCheckpoint(config,api,context,'publish');
  const jobs=await listAll(api,p,'/pipelines/'+context.pipelineId+'/jobs',{include_retried:false});
  if(!jobs.some(j=>j.name==='devrelay-release-gate'&&j.status==='success'&&j.commit?.id===context.commitSha&&j.pipeline?.id===context.pipelineId))throw Error('Release gate must succeed on this exact pipeline');
  const changes=data.previousCommitSha?await repositoryFileChanges(api,p,data.previousCommitSha,context.commitSha):{diffs:(await listAll(api,p,'/repository/tree',{ref:context.commitSha,recursive:true})).filter(f=>f.type==='blob').map(f=>({new_file:true,new_path:f.path}))};
  if(changes.compare_timeout||!Array.isArray(changes.diffs)||changes.diffs.some(d=>d.too_large||d.collapsed))throw Error('Incomplete release comparison');
  const contributions=data.handoff.contributions??[];
  const markdown=['# 发布 '+data.version,'','- 测试版本：'+data.betaVersion,'- 提交：'+context.commitSha,'- 发布经理：'+data.releaseActor,'- 上一正式版本：'+(data.previousTag??'首次发布'),'- 已关闭节点：'+(data.flowPolicy.skipped.join('、')||'无'),'','## 本批次功能与修复',...contributions.map(c=>'- '+(c.issueIid?'#'+c.issueIid+' / ':'')+'!'+c.mergeRequestIid+'：'+c.scope),'','## 文件变化',...changes.diffs.map(d=>'- '+(d.new_file?'新增 ':d.deleted_file?'删除 ':'修改 ')+d.new_path),'','## 版本差异',data.previousTag?p.web_url+'/-/compare/'+encodeURIComponent(data.previousTag)+'...'+encodeURIComponent(data.version):'首次发布，以上为本版文件清单。'].join('\n');
  const record={version:data.version,betaVersion:data.betaVersion,candidateSha:context.commitSha,testPipelineId:data.testPipelineId,policyDigest:data.policyDigest};
  const release=await api.request('GET',api.projectPath(p,'/releases/'+encodeURIComponent(context.tag)));
  const old=readBlock(release.description,'devrelay-tag-publication');if(old&&digest(old)!==digest(record))throw Error('Release already has a different DevRelay publication');
  if(!old)await api.request('PUT',api.projectPath(p,'/releases/'+encodeURIComponent(context.tag)),{body:{description:(release.description??'').trim()+'\n\n'+markdown+'\n\n'+recordBlock('devrelay-tag-publication',record)}});
  return{data:{...record,contributions,fileChanges:changes.diffs,skipped:data.flowPolicy.skipped},markdown,releaseUrl:data.releaseUrl};
}
