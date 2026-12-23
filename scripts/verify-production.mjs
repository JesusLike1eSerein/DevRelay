import fs from 'node:fs';
export async function verifyProduction(config,env,{fetchImpl=fetch}={}){
 if(!config.releaseBranch||env.CI_COMMIT_BRANCH!==config.releaseBranch||!/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/i.test(env.CI_COMMIT_SHA??''))throw new Error('Invalid production release context');
 const token=env.DEVRELAY_AUTOMATION_TOKEN||env.GITLAB_TOKEN;if(!token)throw new Error('Project production API credential is required');
 const base=new URL(config.gitlabUrl);if(!['http:','https:'].includes(base.protocol)||base.username||base.password||base.search||base.hash)throw new Error('Invalid GitLab URL');
 const response=await fetchImpl(base.href.replace(/\/$/,'')+'/api/v4/projects/'+encodeURIComponent(config.codeRepository)+'/repository/branches/'+encodeURIComponent(config.releaseBranch),{headers:{'PRIVATE-TOKEN':token},redirect:'error',signal:AbortSignal.timeout(20000)});
 if(!response.ok)throw new Error('Production revision check failed: HTTP '+response.status);
 if((await response.json()).commit?.id!==env.CI_COMMIT_SHA)throw new Error('A newer main revision exists; refusing a stale production deployment');
 return true;
}
if(process.env.DEVRELAY_VERIFY_PRODUCTION==='1'){try{await verifyProduction(JSON.parse(fs.readFileSync(0,'utf8')),process.env);console.log('Current production release revision verified.');}catch(error){console.error(error.message);process.exitCode=1;}}
