import path from 'node:path';
import {knowledgeRedirects} from './knowledge-scopes.mjs';

const start='<!-- devrelay-knowledge-index:start -->';
const end='<!-- devrelay-knowledge-index:end -->';
export async function withKnowledgeIndex(config,api,base,documents) {
  const index=[config.knowledgePath,'index.md'].filter(Boolean).join('/');
  // An explicitly authored index is reviewed/paired like any other document.
  if(documents.some(d=>d.path===index))return{documents,navigation:null};
  let old='';
  try{old=await api.getRawFile(config.knowledgeRepository,index,base);}catch(e){if(e.status!==404)throw e;}
  if(old.includes(start)!==old.includes(end))throw new Error('Malformed managed knowledge index; reconcile markers');
  const {entries}=await api.listKnowledge(config.knowledgeRepository,base,config.knowledgePath);
  const redirects=await knowledgeRedirects(config,api,base);
  const prefix=config.knowledgePath?config.knowledgePath+'/':'';
  const active=p=>p.startsWith(prefix)&&p!==index&&!redirects[p]&&/\.mdx?$/i.test(p)&&!/(^|\/)(tasks|archive|drafts|proposals)\//i.test(p);
  const files=new Set(entries.filter(e=>e.type==='blob'&&active(e.path)).map(e=>e.path));
  for(const doc of documents)if(active(doc.path)){if(doc.content===null)files.delete(doc.path);else files.add(doc.path);}
  const block=[start,'## 知识导航（自动维护）','',...([...files].sort().map(file=>'- ['+file.slice(prefix.length)+'](./'+encodeURI(path.posix.relative(config.knowledgePath||'.',file)).replaceAll('(', '%28').replaceAll(')', '%29')+')')),'',end].join('\n');
  const content=old.includes(start)?old.slice(0,old.indexOf(start))+block+old.slice(old.indexOf(end)+end.length):((old||'# '+config.project.name+' 知识入口\n\n先阅读业务语义、项目约束、已有能力及依赖关系，再沿相关链接查阅功能与接口，并核对当前代码。任务历史仅供审计，不进入 AI 知识读取或业务决策。\n').trimEnd()+'\n\n'+block+'\n');
  // Generated navigation has no business definitions. Keep it out of code
  // applicability/delivery digests so unrelated new links cannot stale receipts.
  return{documents,navigation:content===old?null:{path:index,content}};
}
