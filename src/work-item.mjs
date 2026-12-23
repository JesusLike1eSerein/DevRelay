import {createHash,randomUUID} from 'node:crypto';
import {enabled} from './flow-policy.mjs';

export function normalizeTask(task,{create=false}={}) {
  if(!task||typeof task!=='object'||Array.isArray(task)||Object.keys(task).some(k=>!['id','title','description'].includes(k)))throw Error('Provide a chat task with title and description');
  const id=task.id??(create?randomUUID():undefined);
  if(typeof id!=='string'||!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(id))throw Error('Reuse the internal task id returned by the task entry');
  if(typeof task.title!=='string'||!task.title.trim()||task.title.length>300||typeof task.description!=='string'||!task.description.trim()||task.description.length>20000)throw Error('Chat task needs a title (1..300) and original development requirements (1..20000)');
  return{id,title:task.title.trim(),description:task.description.trim()};
}
export function workInput(input) {
  if(input.issueIid!==undefined&&input.task!==undefined)throw Error('Choose either an issue or a chat task, never both');
  if(input.issueIid!==undefined){
    if(!Number.isSafeInteger(input.issueIid)||input.issueIid<1)throw Error('issueIid must be a positive integer');
    return{issueIid:input.issueIid};
  }
  return{task:normalizeTask(input.task)};
}
export function workIdentity(config,source,workId='default') {
  if(!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(workId))throw Error('Invalid issueIid or workId');
  const work=typeof source==='object'?workInput({task:source}):workInput({issueIid:source});
  if(work.task&&enabled(config,'issue'))throw Error('An eligible GitLab issue is required while issue node is enabled');
  const parts=work.task?['task',work.task.id]:[work.issueIid];
  const key=createHash('sha256').update(JSON.stringify([config.gitlabUrl,config.codeRepository,config.issueProject,...parts,workId])).digest('hex').slice(0,20);
  return{key,...work,workId,folder:[config.knowledgePath,'tasks','v2',key].filter(Boolean).join('/')};
}
export async function resolveWork(config,api,input) {
  const work=workInput(input);
  if(work.task){
    if(enabled(config,'issue'))throw Error('An eligible GitLab issue is required while issue node is enabled');
    const text=JSON.stringify(work.task);
    if((api.token?.length>=16&&text.includes(api.token))||/(?:glpat-|glft-|sk-proj-)[a-zA-Z0-9_.-]{10,}/.test(text))throw Error('Chat task appears to contain credentials');
    return{issue:{title:work.task.title,description:work.task.description,task:work.task},...work};
  }
  return{...await api.getIssue(config.issueProject,work.issueIid),...work};
}
