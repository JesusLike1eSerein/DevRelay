import { branchPolicy } from './branch-policy.mjs';
import { digest } from './iterative.mjs';
import { assertKnowledgeReadPath, knowledgeRoots, inside, listKnowledgeEntries, knowledgeRedirects } from './knowledge-scopes.mjs';
async function optional(api, config, file, ref) { try { return await api.getRawFile(config.knowledgeRepository,file,ref); } catch(e) { if(e.status===404)return null;throw e; } }
export async function knowledgeView(config,api,commitSha,entries,depth=0){
  if(depth>20)throw new Error('Knowledge applicability history is too deep; reconcile pending changes');
  const redirects=await knowledgeRedirects(config,api,commitSha);
  const inventory=entries.filter(e=>e.type==='blob').map(e=>e.path).filter(p=>{try{assertKnowledgeReadPath(config,p);return true;}catch{return false;}});
  const manifests=[];
  const roots=knowledgeRoots(config);
  for(const entry of entries.filter(e=>e.type==='blob'&&roots.some(root=>e.path.startsWith((root?root+'/':'')+'tasks/v2/'))&&e.path.endsWith('/knowledge.json'))){
    const m=JSON.parse(await api.getRawFile(config.knowledgeRepository,entry.path,commitSha));
    if(m.schemaVersion!==2||!Array.isArray(m.documents)||!m.codeRepository||!m.codeCommitSha)throw new Error('Malformed knowledge applicability manifest');
    const owner=roots.filter(root=>entry.path.startsWith((root?root+'/':'')+'tasks/v2/')).sort((a,b)=>b.length-a.length)[0];
    for(const doc of m.documents){assertKnowledgeReadPath(config,doc.path);if(!inside(doc.path,owner))throw new Error('Knowledge applicability manifest crosses its owning root');}
    manifests.push(m);
  }
  const codeStates=new Map();
  async function state(m){
    const key=m.codeRepository+'@'+m.codeCommitSha;
    if(codeStates.has(key))return codeStates.get(key);
    let result;
    try{
      const project=await api.project(m.codeRepository);const current=(await api.branch(m.codeRepository,branchPolicy(config,project).integration)).commit.id;
      let active=await api.isCommitAncestor(m.codeRepository,m.codeCommitSha,current);
      if(!active){for(const mr of await api.mergedRequestsForSha(m.codeRepository,m.codeCommitSha)){const merged=mr.merge_commit_sha??mr.squash_commit_sha??mr.sha;if(mr.target_branch===branchPolicy(config,project).integration&&await api.isCommitAncestor(m.codeRepository,merged,current)){active=true;break;}}}
      result={status:active?'active':'pending_code_merge',codeRepository:m.codeRepository,codeCommitSha:m.codeCommitSha,currentCodeCommitSha:current};
    }catch(e){result={status:'unverified',codeRepository:m.codeRepository,codeCommitSha:m.codeCommitSha,reason:'Cannot verify code applicability; do not assume this definition is active.'};}
    codeStates.set(key,result);return result;
  }
  const cache=new Map();
  async function read(file){
    assertKnowledgeReadPath(config,file);if(cache.has(file))return cache.get(file);
    if(redirects[file]){
      const canonical=await read(redirects[file]);
      if(canonical.content!==null){const result={...canonical,path:file,contentPath:canonical.contentPath??redirects[file],supersededBy:redirects[file],note:[canonical.note,'Retained historical path; returned the current effective canonical definition. Exact original bytes remain available in the explicit candidate view.'].filter(Boolean).join(' ')};cache.set(file,result);return result;}
      // A new canonical file may still be pending code merge. Preserve the old
      // effective definition until the replacement actually becomes applicable.
    }
    const raw=await optional(api,config,file,commitSha);const currentDigest=raw===null?null:digest(raw);
    const relevant=manifests.filter(m=>m.documents.some(d=>d.path===file&&d.digest===currentDigest));
    const applicability=await Promise.all(relevant.map(state));
    const pending=relevant.filter((_,i)=>applicability[i].status!=='active');
    let content=raw,contentCommitSha=commitSha;
    if(pending.length){
      const base=pending.at(-1).baseCommitSha;
      if(base===commitSha||!await api.isCommitAncestor(config.knowledgeRepository,base,commitSha))throw new Error('Invalid knowledge applicability base');
      const previousEntries=await listKnowledgeEntries(config,api,base);
      const previous=await knowledgeView(config,api,base,previousEntries,depth+1);
      const previousFile=await previous.read(file);
      content=previousFile.content;contentCommitSha=previousFile.contentCommitSha;
    }
    const result={path:file,content,contentCommitSha,requestedCommitSha:commitSha,effective:pending.length===0,applicability:applicability.length?applicability:[{status:'legacy_approved_unpaired'}],note:pending.length?'Candidate definition is published in the knowledge repository but its code is pending or unverified. Returned content is the prior definition; inspect exact candidate separately if needed.':undefined};
    cache.set(file,result);return result;
  }
  for(const m of manifests){for(const d of m.documents){if(d.digest===null&&!inventory.includes(d.path)){const s=await state(m);if(s.status!=='active')inventory.push(d.path);}}}
  for(const to of Object.values(redirects))if(!inventory.includes(to))throw new Error('Knowledge compatibility target is missing: '+to);
  return{inventory:inventory.filter(p=>!redirects[p]).sort(),retainedReferences:redirects,read};
}
