// Read scopes may include shared/related projects; write scope stays knowledgePath.
export const inside = (file, root) => !root || file.startsWith(root + '/');

export function knowledgeRoots(config) {
  return [...new Set([config.knowledgePath ?? '', ...(config.knowledgeReadPaths ?? [])])];
}

export function assertKnowledgeReadPath(config, file) {
  if (typeof file !== 'string' || file.startsWith('/') || /[\\:#?\u0000-\u001f]/.test(file) || file.split('/').some(p => !p || p === '.' || p === '..') || !/\.mdx?$/i.test(file) || /(^|\/)(archive|drafts|proposals)\//i.test(file) || !knowledgeRoots(config).some(root => inside(file, root))) {
    throw new Error('Invalid design context path: outside configured knowledge read scopes');
  }
  if (/(^|\/)tasks\//i.test(file)) throw new Error('Task history is excluded from AI knowledge and design context');
  return file;
}

export async function listKnowledgeEntries(config, api, commitSha) {
  const roots = knowledgeRoots(config).filter((root, i, all) => !all.some((parent, n) => n !== i && inside(root, parent)));
  const batches = await Promise.all(roots.map(root => api.listKnowledge(config.knowledgeRepository, commitSha, root)));
  return [...new Map(batches.flatMap(batch => batch.entries).map(entry => [entry.path, entry])).values()];
}

export async function knowledgeRedirects(config,api,commitSha) {
  const redirects={};
  for(const root of knowledgeRoots(config)){
    let raw;
    try{raw=await api.getRawFile(config.knowledgeRepository,[root,'knowledge-map.json'].filter(Boolean).join('/'),commitSha);}catch(e){if(e.status===404)continue;throw e;}
    const map=JSON.parse(raw);
    if(map.schemaVersion!==1||!map.retainedReferences||typeof map.retainedReferences!=='object'||Array.isArray(map.retainedReferences))throw new Error('Malformed knowledge compatibility map');
    for(const[from,to]of Object.entries(map.retainedReferences)){
      assertKnowledgeReadPath(config,from);assertKnowledgeReadPath(config,to);
      if(!inside(from,root)||!inside(to,root)||from===to)throw new Error('Knowledge compatibility mapping must remain inside its owning root');
      redirects[from]=to;
    }
  }
  for(const first of Object.keys(redirects)){
    const seen=new Set([first]);let next=redirects[first];
    while(redirects[next]){if(seen.has(next)||seen.size>32)throw new Error('Cyclic knowledge compatibility mapping');seen.add(next);next=redirects[next];}
  }
  return redirects;
}
