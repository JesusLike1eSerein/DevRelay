import {validateTokenPolicy} from '../src/token-policy.mjs';
import {loadConfig,getGitLabToken} from '../src/config.mjs';
import {GitLabClient} from '../src/gitlab.mjs';
import {branchPolicy} from '../src/branch-policy.mjs';
import {mainRelease} from '../src/flow-policy.mjs';
export async function provisionProject(config,api,{apply=false}={}){
 const p=await api.project(config.codeRepository,true);const policy=branchPolicy(config,p);const actor=await api.request('GET','/user');const member=await api.findUser(config.codeRepository,actor.username);if(!member||member.access_level<40)throw new Error('Maintainer access is required for cloud setup');
 const roles=await Promise.all([...new Set([...config.projectManagers,...config.testReviewers])].map(async u=>({username:u,member:await api.findUser(config.codeRepository,u)})));if(roles.some(r=>!r.member))throw new Error('Configured reviewer is not a project member');
 const protections=await api.request('GET',api.projectPath(p,'/protected_branches'));const main=protections.find(b=>b.name===policy.release);if(main?.push_access_levels.some(a=>a.access_level!==0))throw new Error('Release branch allows direct push; preserve settings and resolve explicitly before setup');
 const planned={project:p.path_with_namespace,integrationBranch:policy.integration,releaseBranch:policy.release,maintainer:actor.username,operations:['create integration branch if absent','protect integration/release from direct push; merge only maintainers','require successful pipelines','create environment-scoped project automation token','refresh project-scoped read tokens'],preview:!apply};if(!apply)return planned;
 try{await api.branch(config.codeRepository,policy.integration);}catch(e){if(e.status!==404)throw e;await api.openBranch(config.codeRepository,policy.integration,(await api.branch(config.codeRepository,policy.release)).commit.id);}
 for(const name of [...new Set([policy.integration,policy.release])]){const existing=protections.find(b=>b.name===name);if(!existing)await api.request('POST',api.projectPath(p,'/protected_branches'),{body:{name,push_access_level:0,merge_access_level:40,allow_force_push:false}});}
 await api.request('PUT',api.projectPath(p),{body:{only_allow_merge_if_pipeline_succeeds:true}});
 if(mainRelease(config)){
  const name=(config.releaseVersion?.prefix??'v')+'*';
  const protectedTags=await api.request('GET',api.projectPath(p,'/protected_tags'),{query:{per_page:100}});
  const current=protectedTags.find(t=>t.name===name);
  if(current&&current.create_access_levels?.some(a=>a.access_level!==40))throw Error('Version tag protection has a different create policy; reconcile it explicitly');
  if(!current)await api.request('POST',api.projectPath(p,'/protected_tags'),{body:{name,create_access_level:40}});
 }
 const metadata=await api.request('GET',api.projectPath(p,'/variables'));const setVariable=async(key,value,scope='*',protect=false)=>{const existing=metadata.find(v=>v.key===key&&v.environment_scope===scope);await api.request(existing?'PUT':'POST',api.projectPath(p,existing?'/variables/'+key:'/variables'),{query:existing?{'filter[environment_scope]':scope}:undefined,body:{key,value,masked:true,protected:protect,environment_scope:scope}});};
 validateTokenPolicy({kind:'automation',scopes:['api'],accessLevel:40,shared:false,expiryDays:60});validateTokenPolicy({kind:'read',scopes:['read_api'],accessLevel:20,shared:false,expiryDays:60});
 const expiry=new Date(Date.now()+60*86400000).toISOString().slice(0,10);
 const createToken=async(repo,name,scope,level)=>{const target=await api.project(repo);const t=await api.request('POST',api.projectPath(target,'/access_tokens'),{body:{name,scopes:[scope],access_level:level,expires_at:expiry}});if(!t.token)throw new Error('GitLab did not return a new project token');return{id:t.id,token:t.token,expiresAt:t.expires_at};};
 const suffix=Date.now().toString(36);const automation=await createToken(config.codeRepository,'devrelay-cloud-'+suffix,'api',40);for(const scope of ['devrelay-test','production'])await setVariable('DEVRELAY_AUTOMATION_TOKEN',automation.token,scope,true);
 const readCode=await createToken(config.codeRepository,'devrelay-code-read-'+suffix,'read_api',20);await setVariable('DEVRELAY_CODE_READ_TOKEN',readCode.token);
 if(config.issueProject!==config.codeRepository){
  const issueRead=await createToken(config.issueProject,'devrelay-issue-read-'+suffix,'read_api',20);await setVariable('DEVRELAY_ISSUE_READ_TOKEN',issueRead.token);
  const issueWrite=await createToken(config.issueProject,'devrelay-issue-write-'+suffix,'api',30);for(const scope of ['devrelay-test','production'])await setVariable('DEVRELAY_ISSUE_TOKEN',issueWrite.token,scope,true);
 }
 const readKnowledge=await createToken(config.knowledgeRepository,'devrelay-knowledge-read-'+suffix,'read_api',20);await setVariable('DEVRELAY_KNOWLEDGE_READ_TOKEN',readKnowledge.token);
 return{...planned,preview:false,configured:true,automationTokenId:automation.id,readTokenIds:[readCode.id,readKnowledge.id],expiresAt:expiry,secretValuesStoredOnlyInGitLab:true};
}
if(process.argv[1]?.endsWith('provision-gitlab.mjs')){try{const config=await loadConfig();const api=new GitLabClient({baseUrl:config.gitlabUrl,token:getGitLabToken()});console.log(JSON.stringify(await provisionProject(config,api,{apply:process.argv.includes('--apply')}),null,2));}catch(e){console.error(e.message);process.exitCode=1;}}
