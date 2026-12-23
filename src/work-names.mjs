// Human-readable names are presentation only; task markers and evidence retain stable identities.
const labels={feature:'功能',design:'设计',knowledge:'知识更新',receipt:'交付与自测',selfTest:'自测记录'};
export function issueName(issue){
  const title=String(issue.title??'').normalize('NFC').replace(/[\p{Cc}\p{Cf}\p{Z}]+/gu,' ').trim();
  return title||'未命名议题';
}
const conventional=/^(feat|fix|docs|test|refactor|perf|build|ci|chore|style|revert)(\([^()]{1,60}\))?!?:\s*/i;
export function codeChangeType(issue){
 const explicit=issueName(issue).match(conventional);if(explicit)return explicit[0].replace(/:\s*$/,'').toLowerCase();
 const tags=(issue.labels??[]).map(label=>typeof label==='string'?label:label.name??'');
 if(tags.some(label=>/^(?:type::)?(?:bug|fix|defect|缺陷|修复|故障)$/i.test(label))||/^(?:修复|修正|纠正|解决|fix\b|repair\b|correct\b|resolve\b)/i.test(issueName(issue)))return 'fix';
 return 'feat';
}
export function issueTitle(kind,issue,workId='default'){
  const type=kind==='feature'?codeChangeType(issue):['receipt','selfTest'].includes(kind)?'test':'docs';
  const prefix=type+': '+(labels[kind]??kind)+(issue.task?' 任务 ':' #'+issue.iid+' ');
  const suffix=workId&&workId!=='default'?'（'+workId+'）':'';
  return prefix+Array.from(issueName(issue).replace(conventional,'')).slice(0,240-Array.from(prefix+suffix).length).join('')+suffix;
}
export function issueBranch(kind,issue,{key='',revision=''}={}){
  // Keep Chinese and other letters; remove Git ref delimiters, shell punctuation and control characters.
  const slug=Array.from(issueName(issue).replace(/[^\p{L}\p{M}\p{N}_-]+/gu,'-').replace(/-+/g,'-').replace(/^[-_]+|[-_]+$/g,'')).slice(0,48).join('')||'issue';
  const tail=[key,revision].filter(Boolean).join('-');
  if(tail&&!/^[a-zA-Z0-9_-]+$/.test(tail))throw Error('Invalid branch identity suffix');
  return(kind==='feature'?'feature':'devrelay/'+kind)+'/'+(issue.task?'task-'+issue.task.id:'issue-'+issue.iid)+'-'+slug+(tail?'/'+tail:'');
}
export async function refreshReviewTitle(api,project,mr,title){
  if(mr.state==='opened'&&mr.title!==title){
    await api.updateMergeRequestTitle(project,mr.iid,title);
    return{...mr,title};
  }
  return mr;
}
