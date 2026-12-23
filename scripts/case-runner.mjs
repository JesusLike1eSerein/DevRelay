import {assertNode} from '../src/flow-policy.mjs';
import fs from 'node:fs/promises';
import path from 'node:path';
import {loadConfig,getGitLabToken} from '../src/config.mjs';
import {GitLabClient} from '../src/gitlab.mjs';
import {checkDesign} from '../src/iterative.mjs';
import {runCaseTests} from '../src/case-runner.mjs';

const config=await loadConfig();
const code=new GitLabClient({baseUrl:config.gitlabUrl,token:process.env.DEVRELAY_CODE_READ_TOKEN||getGitLabToken()});
const knowledge=new GitLabClient({baseUrl:config.gitlabUrl,token:process.env.DEVRELAY_KNOWLEDGE_READ_TOKEN||getGitLabToken()});
const issue=new GitLabClient({baseUrl:config.gitlabUrl,token:process.env.DEVRELAY_ISSUE_READ_TOKEN||process.env.DEVRELAY_CODE_READ_TOKEN||getGitLabToken()});
const api=new Proxy(code,{get(target,key){if(typeof target[key]!=='function')return target[key];return(...args)=>{const chosen=args[0]===config.knowledgeRepository?knowledge:args[0]===config.issueProject&&config.issueProject!==config.codeRepository?issue:target;return chosen[key](...args);};}});
try{
  assertNode(config,'selfTest');
  if(process.env.DEVRELAY_SELF_TEST_ONLY!=='1'||!process.env.CI_COMMIT_SHA||!process.env.CI_JOB_ID||!process.env.CI_PIPELINE_ID)throw new Error('Run this collector in the dedicated feature self-test CI job');
  const work=process.env.DEVRELAY_SELF_TEST_TASK?{task:JSON.parse(process.env.DEVRELAY_SELF_TEST_TASK)}:{issueIid:Number(process.env.DEVRELAY_SELF_TEST_ISSUE)};
  const workId=process.env.DEVRELAY_SELF_TEST_WORK??'default',designReference=process.env.DEVRELAY_SELF_TEST_DESIGN;
  const approved=await checkDesign(config,api,{...work,workId,designReference});
  if(!approved.readyForDevelopment||!approved.testPlan)throw new Error('No applicable reviewed case plan');
  const recipe=path.resolve('.devrelay/self-test-execution.json');
  const execution=await fs.readFile(recipe,'utf8').then(JSON.parse).catch(e=>{if(e.code==='ENOENT')return null;throw e;});
  const report=await runCaseTests({plan:approved.testPlan,execution,root:process.cwd(),outputDirectory:path.resolve('devrelay-self-test'),identity:{codeRepository:config.codeRepository,issueProject:config.issueProject,...(work.task?{taskId:work.task.id}:{issueIid:work.issueIid}),workId,designReference,codeCommitSha:process.env.CI_COMMIT_SHA,pipelineId:Number(process.env.CI_PIPELINE_ID),jobId:Number(process.env.CI_JOB_ID)}});
  if(report.results.some(r=>r.status!=='passed'))process.exitCode=1;
}catch(e){await fs.mkdir('devrelay-self-test',{recursive:true});await fs.writeFile('devrelay-self-test/error.json',JSON.stringify({error:e.message}));console.error(e.message);process.exitCode=1;}
