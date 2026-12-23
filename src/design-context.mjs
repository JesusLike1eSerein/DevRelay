import path from 'node:path';
import { knowledgeStandards } from './flow-policy.mjs';
import { knowledgeView } from './knowledge-view.mjs';
import { assertKnowledgeReadPath, knowledgeRoots, listKnowledgeEntries } from './knowledge-scopes.mjs';

const MAX_DOCUMENT = 24000;
const MAX_CONTEXT = 192000;
const instruction = 'Start with project/shared indexes, semantics, constraints, capabilities and relations. Follow relevant dependency/consumer/interface links, verify actual code and tests, and cite path + contentCommitSha. Report unresolved links and omitted scope; task history is audit-only and must not be read or used for business rules. Read the latest effective knowledge for each new requirement. Never turn unconfirmed implementation deviations into business rules. Keep native contracts and locked versions authoritative.';

function terms(query) {
  const words = query.toLowerCase().match(/[\p{L}\p{N}_-]+/gu) ?? [];
  return [...new Set(words.flatMap(word => /[\u3400-\u9fff]/.test(word) && word.length > 2 ? [word, ...Array.from({length:word.length-1},(_,i)=>word.slice(i,i+2))] : [word]).filter(w=>w.length>1))].slice(0,100);
}

function foundational(config, file) {
  const root = knowledgeRoots(config).find(r => file === (r ? r + '/' : '') + path.posix.basename(file));
  if (root === undefined) return 0;
  const base=path.posix.basename(file).toLowerCase();
  if (/^(index|readme)\.md$/.test(base)) return 1000;
  if (/^(semantics|constraints|capabilities|relations|architecture|业务语义|项目约束|已有能力|功能依赖关系|系统依赖关系|项目间约束)\.md$/.test(base)) return 900;
  return 0;
}

// Repository-local Markdown links carry navigation, including existing paths.
// External/native contract references are reported, never silently fetched/upgraded.
export function contextLinks(config, file, content) {
  const links=[];
  const text=(content ?? '').replace(/```[^\n]*\n[\s\S]*?```/g,'');
  for (const match of text.matchAll(/\[([^\]]*)\]\((<[^>]+>|[^\s)]+)(?:\s+"[^"]*")?\)/g)) {
    const label=match[1];
    let target=match[2].replace(/^<|>$/g,'');
    if (target.startsWith('#')) continue;
    if (/^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith('//')) { links.push({from:file,label,target,reason:'external_reference'});continue; }
    try {target=decodeURIComponent(target.split(/[?#]/)[0]);}catch{links.push({from:file,label,target,reason:'invalid_link'});continue;}
    if (!target) continue;
    const absolute=target.startsWith('/')?target.slice(1):path.posix.join(path.posix.dirname(file),target);
    if (/(^|\/)tasks\//i.test(absolute)) continue;
    const item={from:file,label,target:absolute};
    if (!/\.mdx?$/i.test(absolute)) {links.push({...item,reason:'native_contract_reference'});continue;}
    try{assertKnowledgeReadPath(config,absolute);links.push(item);}catch{links.push({...item,reason:'outside_read_scope_or_inactive'});}
  }
  return links;
}

export async function approvedKnowledge(config,api,commitSha) {
  const project=await api.project(config.knowledgeRepository);
  if(project.empty_repo)return{empty:true,inventory:[],entries:[]};
  const current=(await api.branch(config.knowledgeRepository,config.knowledgeRef??project.default_branch)).commit.id;
  const pinned=commitSha??current;
  if(pinned!==current&&!await api.isCommitAncestor(config.knowledgeRepository,pinned,current))throw new Error('Context must come from approved knowledge history');
  const entries=await listKnowledgeEntries(config,api,pinned);
  const view=await knowledgeView(config,api,pinned,entries);
  return{commitSha:pinned,currentApprovedCommitSha:current,entries,...view};
}

export async function readApprovedKnowledge(config,api,{filePath,commitSha,candidate=false}) {
  assertKnowledgeReadPath(config,filePath);
  const view=await approvedKnowledge(config,api,commitSha);
  if(view.empty)throw new Error('Knowledge repository is empty');
  if(!view.inventory.includes(filePath)&&!view.retainedReferences?.[filePath])throw new Error('Requested file is outside approved knowledge inventory');
  let item=await view.read(filePath);
  if(candidate)item={...item,content:await api.getRawFile(config.knowledgeRepository,filePath,view.commitSha),contentPath:filePath,contentCommitSha:view.commitSha,candidateReferenceOnly:true,note:'Exact repository candidate for review only. This is not the effective definition; use the default effective view for design.'};
  if(item.content?.length>150000)throw new Error('Context document too large; split it');
  return{...item,knowledgeStandards,commitSha:view.commitSha,currentApprovedCommitSha:view.currentApprovedCommitSha,newerApprovedHead:view.commitSha!==view.currentApprovedCommitSha,links:contextLinks(config,item.contentPath??filePath,item.content)};
}

export async function loadDesignContext(config,api,{query='',paths,maxFiles=24}={}) {
  if(!Number.isInteger(maxFiles)||maxFiles<1||maxFiles>60)throw new Error('maxFiles must be between 1 and 60');
  const view=await approvedKnowledge(config,api);
  if(view.empty)return{empty:true,inventory:[],files:[],knowledgeStandards,note:instruction};
  const keys=terms(query);
  const relevance=p=>keys.filter(t=>p.toLowerCase().includes(t)).length*10;
  const rank=p=>foundational(config,p)+relevance(p)+Number(/语义|约束|架构|关联|依赖|semantics|constraint|capabilit|interface|relation/i.test(p))*5;
  const queue=new Map(view.inventory.map(p=>[p,rank(p)]));
  if(paths){for(let p of paths){assertKnowledgeReadPath(config,p);const seen=new Set();while(view.retainedReferences?.[p]&&!seen.has(p)){seen.add(p);p=view.retainedReferences[p];}if(!view.inventory.includes(p))throw new Error('Requested file is outside approved knowledge inventory');queue.set(p,2000);}}
  const files=[],links=[],visited=new Set();let used=0;
  while(queue.size&&files.length<maxFiles&&used<MAX_CONTEXT){
    const [file]=[...queue].sort(([a,x],[b,y])=>y-x||a.localeCompare(b))[0];queue.delete(file);
    if(visited.has(file))continue;visited.add(file);
    const item=await view.read(file);
    const allowed=Math.min(MAX_DOCUMENT,MAX_CONTEXT-used);
    const content=item.content?.slice(0,allowed)??null;used+=content?.length??0;
    files.push({...item,content,truncated:(item.content?.length??0)>(content?.length??0)});
    for(const link of contextLinks(config,file,content)){
      while(!link.reason&&view.retainedReferences?.[link.target])link.target=view.retainedReferences[link.target];
      if(!link.reason&&!view.inventory.includes(link.target))link.reason='missing_document';
      links.push(link);
      if(!link.reason&&!visited.has(link.target))queue.set(link.target,Math.max(queue.get(link.target)??0,100+relevance(link.target+' '+link.label)));
    }
  }
  const omittedFiles=[...queue].sort(([a,x],[b,y])=>y-x||a.localeCompare(b)).map(([p])=>p);
  const unresolvedLinks=links.filter(l=>l.reason||!visited.has(l.target));
  return{commitSha:view.commitSha,readScopes:knowledgeRoots(config),retainedReferences:view.retainedReferences,inventory:view.inventory,files,links,omittedFiles,knowledgeStandards,coverage:{complete:omittedFiles.length===0&&unresolvedLinks.length===0&&!files.some(f=>f.truncated),requiresCodeVerification:true,unresolvedLinks,nextFiles:omittedFiles.slice(0,20),limits:{maxFiles,maxDocumentCharacters:MAX_DOCUMENT,maxContextCharacters:MAX_CONTEXT}},note:instruction};
}
