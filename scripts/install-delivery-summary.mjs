import {fileURLToPath} from 'node:url';
import {execFileSync} from 'node:child_process';
import {parseExistingCI} from './existing-ci-install.mjs';
import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';
import YAML from 'yaml';
// Narrow, summary-only integration for repositories that already own CI/release.
export async function installDeliverySummary({projectRoot,sourceDirectory,config,runtimeImage,apply=false,candidateScript}){
 if(!config.gitlabUrl||!config.codeRepository||!config.integrationBranch||!runtimeImage)throw Error('Explicit target project, main branch and CI runtime image are required');
 const root='ci/devrelay-summary';const files=new Map();
 const modules=['src/gitlab.mjs','src/delivery-summary.mjs','src/release-version.mjs','scripts/delivery-summary.mjs'];
 for(const file of modules)files.set(root+'/'+file,await fs.readFile(path.join(sourceDirectory,file),'utf8'));
 files.set(root+'/config.json',JSON.stringify({gitlabUrl:config.gitlabUrl,codeRepository:config.codeRepository,integrationBranch:config.integrationBranch,projectManagers:config.projectManagers??[],...(config.releaseVersion?{releaseVersion:config.releaseVersion}:{}),...(config.releaseSummary?{releaseSummary:config.releaseSummary}:{})},null,2)+'\n');
 const rule='$CI_COMMIT_BRANCH == '+JSON.stringify(config.integrationBranch)+' && $CI_COMMIT_TAG == null';
 files.set(root+'/pipeline.yml',YAML.stringify({'devrelay-release-summary':{stage:'.post',image:runtimeImage,before_script:[],dependencies:[],variables:{GIT_DEPTH:'0',DEVRELAY_SUMMARY_CONFIG:'$CI_PROJECT_DIR/'+root+'/config.json',...(candidateScript?{DEVRELAY_CANDIDATE_VERSIONS_FILE:'$CI_PROJECT_DIR/delivery-candidate-versions.json'}:{})},resource_group:'devrelay-delivery-summary',rules:[{if:rule,when:'manual',allow_failure:true}],manual_confirmation:'整理上次成功汇总至本次的交付清单和候选版本？正式发版仍由经理操作。',script:[...(candidateScript?['bash '+candidateScript]:[]),'node '+root+'/scripts/delivery-summary.mjs'],artifacts:{paths:['delivery-summary/'],expire_in:'never',expose_as:'Delivery summary and candidate versions'}}}));
 const ciPath=path.join(projectRoot,'.gitlab-ci.yml');const original=await fs.readFile(ciPath,'utf8');const ci=parseExistingCI(original);if(ci.errors.length)throw Error('Existing CI YAML cannot be parsed');
 const value=ci.toJS({maxAliasCount:10000});const includes=value.include===undefined?[]:Array.isArray(value.include)?value.include:[value.include];const alreadyIncluded=includes.some(i=>i?.local===root+'/pipeline.yml');if(!alreadyIncluded)includes.push({local:root+'/pipeline.yml'});ci.set('include',includes);files.set('.gitlab-ci.yml',alreadyIncluded?original:value.include===undefined?original.trimEnd()+'\n\n'+YAML.stringify({include:includes}):String(ci));
 let sourceCommit=null,sourceDirty=null;try{sourceCommit=execFileSync('git',['rev-parse','HEAD'],{cwd:sourceDirectory,encoding:'utf8',windowsHide:true,stdio:['ignore','pipe','pipe']}).trim();sourceDirty=Boolean(execFileSync('git',['status','--porcelain'],{cwd:sourceDirectory,encoding:'utf8',windowsHide:true,stdio:['ignore','pipe','pipe']}).trim());}catch{const manifest=JSON.parse(await fs.readFile(path.join(sourceDirectory,'distribution/manifest.json'),'utf8'));sourceCommit=manifest.sourceCommit;sourceDirty=manifest.sourceDirty;}
 files.set(root+'/bundle.json',JSON.stringify({schemaVersion:1,source:'devrelay-mcp',sourceCommit,sourceDirty,files:modules.map(file=>({path:file,sha256:createHash('sha256').update(files.get(root+'/'+file)).digest('hex')}))},null,2)+'\n');
 if(apply)for(const[file,content]of files){await fs.mkdir(path.dirname(path.join(projectRoot,file)),{recursive:true});await fs.writeFile(path.join(projectRoot,file),content);}
 return{applied:apply,files:[...files.keys()]};
}

if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 const args=process.argv.slice(2);const option=name=>{const i=args.indexOf(name);if(i<0||!args[i+1])throw Error('Missing '+name);return args[i+1];};
 const input=JSON.parse(await fs.readFile(path.resolve(option('--settings')),'utf8'));
 const result=await installDeliverySummary({projectRoot:path.resolve(option('--project-root')),sourceDirectory:path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..'),config:input.settings??input,runtimeImage:option('--runtime-image'),candidateScript:args.includes('--candidate-script')?option('--candidate-script'):undefined,apply:args.includes('--apply')});console.log(JSON.stringify(result,null,2));
}
