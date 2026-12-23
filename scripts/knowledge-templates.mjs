import fs from 'node:fs/promises';
import path from 'node:path';
import {validateFlowPolicy} from '../src/flow-policy.mjs';

// Resolve user-selected files locally before installing or sending configuration to a service.
// Runtime configuration contains a content snapshot, never a machine-specific source path.
export async function resolveKnowledgeTemplates(settings,{projectRoot}={}){
  const output=settings?.knowledgeOutput;
  if(output?.mode!=='templates'||!Array.isArray(output.templates)||!output.templates.some(t=>typeof t==='string'))return settings;
  if(!projectRoot)throw Error('Custom knowledge template files require projectRoot');
  const templates=[];
  const add=template=>{
    templates.push(template);
    validateFlowPolicy({knowledgeOutput:{mode:'templates',templates}});
  };
  async function collect(source,target){
    let stat;try{stat=await fs.lstat(source);}catch(e){if(e.code==='ENOENT')throw Error('Knowledge template file or directory not found: '+source);throw e;}
    if(stat.isSymbolicLink())throw Error('Knowledge template sources must not be symbolic links: '+source);
    if(stat.isDirectory()){
      for(const name of (await fs.readdir(source)).sort()){
        if(name.startsWith('.'))continue;
        const child=path.join(source,name),info=await fs.lstat(child);
        if(info.isDirectory()||/\.md$/i.test(name))await collect(child,target?target+'/'+name:name);
      }
      return;
    }
    if(!stat.isFile()||!source.endsWith('.md'))throw Error('Knowledge template files must be .md files: '+source);
    if(stat.size>400000)throw Error('Knowledge template exceeds 100000 characters: '+source);
    add({path:target,content:await fs.readFile(source,'utf8')});
  }
  for(const template of output.templates){
    if(typeof template!=='string'){add(template);continue;}
    if(!template.trim())throw Error('Knowledge template file or directory path must not be empty');
    const source=path.resolve(projectRoot,template);
    const stat=await fs.lstat(source).catch(e=>{if(e.code==='ENOENT')throw Error('Knowledge template file or directory not found: '+source);throw e;});
    const count=templates.length;
    await collect(source,stat.isDirectory()?'':path.basename(source));
    if(templates.length===count)throw Error('Knowledge template directory contains no .md files: '+source);
  }
  return{...settings,knowledgeOutput:{...output,templates}};
}
