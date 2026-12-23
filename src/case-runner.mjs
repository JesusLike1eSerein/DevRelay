import fs from 'node:fs/promises';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {caseDigest,matchesExpected,renderSelfTest} from './case-plan.mjs';

function testEnvironment(allowed=[]){
  return Object.fromEntries(Object.entries(process.env).filter(([key])=>!/TOKEN|SECRET|PASSWORD|CREDENTIAL|AUTHORIZATION/i.test(key)||(allowed.includes(key)&&!/^(?:DEVRELAY_.*TOKEN|GITLAB.*TOKEN|CI_JOB_TOKEN)$/i.test(key))));
}
function execute(command,args,cwd,{timeout=30000,envKeys=[]}={}){
  return new Promise(resolve=>{
    let output='',error='';const child=spawn(command,args,{cwd,env:testEnvironment(envKeys),windowsHide:true,shell:false,stdio:['ignore','pipe','pipe']});
    const timer=setTimeout(()=>child.kill('SIGKILL'),timeout);
    child.stdout.on('data',b=>{output=(output+b).slice(-100000);});child.stderr.on('data',b=>{error=(error+b).slice(-20000);});
    child.on('error',e=>{clearTimeout(timer);resolve({exitCode:null,output:null,error:e.message});});
    child.on('close',code=>{clearTimeout(timer);let parsed;try{parsed=JSON.parse(output);}catch{parsed=null;}resolve({exitCode:code,output:parsed,stdout:output,stderr:error});});
  });
}
function command(spec){if(!spec||typeof spec.command!=='string'||!spec.command||!Array.isArray(spec.args)||spec.args.some(a=>typeof a!=='string'))throw new Error('Execution recipe needs command and string args; shell commands are not accepted');return spec;}

export async function runCaseTests({plan,identity,execution,root,outputDirectory}){
  await fs.mkdir(outputDirectory,{recursive:true});
  let service,setupError;
  const base=execution?.baseUrl??'http://127.0.0.1:3000';
  try{
    if(!execution||execution.schemaVersion!==1)throw new Error('Missing .devrelay/self-test-execution.json; AI must prepare the project runtime and case commands');
    if(!/^https?:\/\//.test(base)||new URL(base).username||new URL(base).password)throw new Error('Invalid self-test baseUrl');
    if(execution.envKeys!==undefined&&(!Array.isArray(execution.envKeys)||execution.envKeys.some(k=>typeof k!=='string'||!k)))throw new Error('envKeys must list required environment variable names only');
    for(const step of execution.prepare??[]){command(step);const result=await execute(step.command,step.args,root,{timeout:120000,envKeys:execution.envKeys});if(result.exitCode!==0)throw new Error('Runtime preparation failed: '+result.stderr);}
    if(execution.service){
      let occupied=false;try{await fetch(new URL(execution.service.healthPath??'/health',base),{signal:AbortSignal.timeout(500)});occupied=true;}catch{}
      if(occupied)throw new Error('Test service address is already occupied; do not test a different running code version');
      const spec=command(execution.service);service=spawn(spec.command,spec.args,{cwd:root,env:testEnvironment(execution.envKeys),windowsHide:true,shell:false,stdio:'ignore'});
      service.on('error',e=>{setupError=e.message;});
      const deadline=Date.now()+20000;let ready=false;
      while(Date.now()<deadline&&!setupError){if(service.exitCode!==null||service.signalCode)throw new Error('Test application exited before becoming healthy');try{const r=await fetch(new URL(spec.healthPath??'/health',base),{signal:AbortSignal.timeout(1000)});if(r.ok){ready=true;break;}}catch{}await new Promise(r=>setTimeout(r,100));}
      if(!ready)throw new Error(setupError??'Application did not become healthy');
    }else if(plan.cases.some(c=>c.verification.driver==='http')){
      if(!execution.versionPath)throw new Error('HTTP cases require a managed test service or a versionPath proving the exact code SHA');
      const response=await fetch(new URL(execution.versionPath,base),{signal:AbortSignal.timeout(3000)});const proof=await response.json();
      if(!response.ok||proof.commitSha!==identity.codeCommitSha)throw new Error('External test environment does not match the tested code SHA');
    }
  }catch(e){setupError=e.message;}
  const report={schemaVersion:1,producer:'devrelay-case-runner-v1',...identity,planDigest:caseDigest(plan),environment:base,results:[]};
  try{
    for(const c of plan.cases){
      const result={caseId:c.id,driver:c.verification.driver,status:'not_run',actual:null,startedAt:new Date().toISOString()};
      try{
        if(setupError)throw new Error(setupError);
        let evidence;
        if(c.verification.driver==='http'){
          const request=c.verification.request,url=new URL(request.path,base);
          if(url.origin!==new URL(base).origin)throw new Error('Case request escaped the configured test environment');
          const response=await fetch(url,{method:request.method??'GET',headers:{...(request.body===undefined?{}:{'Content-Type':'application/json'}),...(request.headers??{})},...(request.body===undefined?{}:{body:typeof request.body==='string'?request.body:JSON.stringify(request.body)}),signal:AbortSignal.timeout(15000),redirect:'error'});
          const text=await response.text();let body;try{body=JSON.parse(text);}catch{body=text;}
          result.actual={status:response.status,body};evidence={driver:'http',request:{url:url.href,method:request.method??'GET',body:request.body??null},actual:result.actual};
        }else{
          const spec=command(execution.cases?.[c.id]);const actual=await execute(spec.command,spec.args,root,{envKeys:execution.envKeys});
          result.actual={exitCode:actual.exitCode,output:actual.output};evidence={driver:c.verification.driver,command:spec.command,args:spec.args,actual:result.actual,stdout:actual.stdout??'',stderr:actual.stderr??actual.error??''};
        }
        result.evidence=evidence;result.evidenceDigest=caseDigest(evidence);
        result.status=matchesExpected(result.actual,c.verification.expected)?'passed':'failed';
        if(result.status==='failed')result.reason='Actual output does not match the approved expected result';
      }catch(e){result.status='blocked';result.reason=e.message;}
      result.finishedAt=new Date().toISOString();report.results.push(result);
    }
  }finally{if(service&&!service.killed)service.kill('SIGTERM');}
  // Never persist GitLab/private environment values in logs or artifacts.
  const secrets=Object.entries(process.env).filter(([k,v])=>/TOKEN|SECRET|PASSWORD|CREDENTIAL/i.test(k)&&v.length>=8).map(([,v])=>v);
  const encoded=JSON.stringify(report);if(secrets.some(s=>encoded.includes(s)))throw new Error('Execution output contains a private value; use safe test data and rerun');
  await fs.writeFile(path.join(outputDirectory,'results.json'),JSON.stringify(report,null,2)+'\n');
  await fs.writeFile(path.join(outputDirectory,'self-test.md'),renderSelfTest(plan,report));
  return report;
}
