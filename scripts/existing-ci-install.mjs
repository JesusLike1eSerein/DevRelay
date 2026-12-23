import YAML from 'yaml';
import {validateCIAdapter} from '../src/ci-adapter.mjs';
import {enabled,mainRelease,workflowActive} from '../src/flow-policy.mjs';
export function releaseTagRule(config){const prefix=(config.releaseVersion?.prefix??'v').replace(/[.*+?^${}()|[\]\\]/g,'\\$&').replaceAll('/','\\/');return '$CI_COMMIT_TAG =~ /^'+prefix+'[0-9]+\\.[0-9]+\\.[0-9]+$/';}
export function parseExistingCI(text){
  const doc=YAML.parseDocument((text??'{}').replaceAll('\r\n','\n'),{uniqueKeys:false,merge:true});
  if(doc.errors.length)throw Error('Existing CI YAML cannot be safely parsed');
  function duplicates(node){
    if(YAML.isMap(node)){const seen=new Set();for(const pair of node.items){const key=pair.key?.source==='<<'?'<<':String(pair.key?.value??pair.key);if(seen.has(key)&&key!=='<<')throw Error('Duplicate CI key: '+key);seen.add(key);duplicates(pair.value);}}
    else if(YAML.isSeq(node))for(const item of node.items)duplicates(item);
  }
  duplicates(doc.contents);return doc;
}
const reserved=new Set(['include','stages','variables','workflow','default','image','services','before_script','after_script','cache','spec']);
export function effectiveJob(value,name,seen=[]){
  if(seen.includes(name)||seen.length>20||!value[name])throw Error('Unresolved/cyclic local CI job: '+name);
  const job=value[name];let result={};for(const parent of [job.extends??[]].flat())result={...result,...effectiveJob(value,parent,[...seen,name])};return{...result,...job};
}
export function extendExistingCI(text,config){
  if(!workflowActive(config))return text??'{}\n';
  validateCIAdapter(config);const doc=parseExistingCI(text),value=doc.toJS({maxAliasCount:10000})??{};
  // Included/remote native jobs can be mapped too; GitLab resolves them at runtime.
  const native=Object.keys(value).filter(k=>!k.startsWith('.')&&!reserved.has(k));
  const releaseJobs=new Set(config.ciAdapter.checkpoints.publish?.afterJobs??[]);
  const expand=name=>{if(!value[name])return;const job=effectiveJob(value,name);for(const dep of [...(job.needs??[]).map(n=>typeof n==='string'?n:n.job),...(job.dependencies??[])])if(dep&&!releaseJobs.has(dep)){releaseJobs.add(dep);expand(dep);}};
  for(const name of [...releaseJobs])expand(name);
  for(const name of native){
    const job=effectiveJob(value,name);
    if(name.startsWith('devrelay-'))throw Error('Existing DevRelay jobs need reconciliation before changing adapters: '+name);
    if(mainRelease(config)&&enabled(config,'release')){
      if(job.needs?.some?.(n=>typeof n!=='string'&&!n.job))throw Error('Cross-project/parallel needs require explicit local Release gate wiring: '+name);
      // Jobs without needs already wait for .pre. Adding needs to them would
      // accidentally discard native stage barriers and artifact downloads.
      if(job.needs!==undefined||job.stage==='.pre')doc.setIn([name,'needs'],[...(job.needs??[]),{job:'devrelay-release-gate',optional:true,artifacts:false}].filter((v,i,a)=>a.findIndex(x=>(typeof x==='string'?x:x.job)===(typeof v==='string'?v:v.job))===i));
    }
    if(job.only||job.except){
      if(job.rules)throw Error('Native job mixes rules and only/except: '+name);
      const old=job.except===undefined?{}:Array.isArray(job.except)?{refs:job.except}:typeof job.except==='string'?{refs:[job.except]}:job.except;
      doc.setIn([name,'except'],{...old,variables:[...new Set([...(old.variables??[]),'$DEVRELAY_SELF_TEST_ONLY == "1"',...(mainRelease(config)&&enabled(config,'release')&&!releaseJobs.has(name)?[releaseTagRule(config)]:[])])]});continue;
    }
    // Only isolate the dedicated self-test API pipeline. Leave native scripts,
    // stages, deployment rules, versions, artifacts and manual actions intact.
    const first={if:'$DEVRELAY_SELF_TEST_ONLY == "1"',when:'never'};
    const rules=job.rules??[{when:'on_success'}];
    const skipFormal={if:releaseTagRule(config),when:'never'};
    doc.setIn([name,'rules'],[first,...(mainRelease(config)&&enabled(config,'release')&&!releaseJobs.has(name)?[skipFormal]:[]),...rules.filter(r=>JSON.stringify(r)!==JSON.stringify(first)&&JSON.stringify(r)!==JSON.stringify(skipFormal))]);
  }
  const includes=[value.include??[]].flat();if(!includes.some(i=>i?.local==='ci/devrelay/existing-pipeline.yml'))includes.push({local:'ci/devrelay/existing-pipeline.yml'});doc.set('include',includes);
  const prefix=[...(mainRelease(config)?[{if:'$CI_COMMIT_TAG =~ /-beta\\.p[0-9]+\\.g[0-9a-f]+$/',when:'never'},...(enabled(config,'release')?[{if:releaseTagRule(config)}]:[])]:[]),{if:'$CI_COMMIT_TAG =~ /^devrelay-(version|batch)\\//'+(!mainRelease(config)?' || $CI_COMMIT_TAG =~ /^devrelay-batch-v/':''),when:'never'},{if:'$DEVRELAY_SELF_TEST_ONLY == "1" && ($CI_COMMIT_BRANCH == '+JSON.stringify(config.integrationBranch)+' || $CI_COMMIT_BRANCH == '+JSON.stringify(config.releaseBranch)+')',when:'never'},{if:'$DEVRELAY_SELF_TEST_ONLY == "1" && $CI_PIPELINE_SOURCE == "api" && $CI_COMMIT_BRANCH'},{if:'$CI_PIPELINE_SOURCE == "merge_request_event"'}];
  doc.set('workflow',{...value.workflow,rules:[...new Map([...prefix,...(value.workflow?.rules??[{when:'always'}])].map(r=>[JSON.stringify(r),r])).values()]});
  return doc.toString();
}
export function adapterPipeline(config){
  const a=config.ciAdapter,branch='$CI_COMMIT_BRANCH == '+JSON.stringify(config.integrationBranch)+' && $DEVRELAY_SELF_TEST_ONLY != "1"',main='$CI_COMMIT_BRANCH == '+JSON.stringify(config.releaseBranch)+' && $DEVRELAY_SELF_TEST_ONLY != "1"';
  const base={image:a.runtimeImage,before_script:[],variables:{DEVRELAY_CONFIG:'$CI_PROJECT_DIR/.devrelay/flow.json'},dependencies:[]};
  const job=(command,condition,extra={})=>({...base,stage:'.post',rules:[{if:condition}],script:['node ci/devrelay/scripts/'+command],...extra});
  const artifacts=paths=>({paths,expire_in:'90 days'}),manual={when:'manual',allow_failure:true};
  const control={resource_group:'devrelay-release-management',environment:{name:'devrelay-test',action:'prepare'}};
  const needs=name=>a.checkpoints[name]?.afterJobs?.map(job=>({job,artifacts:false}));
  const jobs={
    'devrelay-gate':job('ci-gate.mjs','$CI_PIPELINE_SOURCE == "merge_request_event"',{stage:'.pre',artifacts:artifacts(['devrelay-review.json'])}),
    'devrelay-self-test':job('case-runner.mjs','$DEVRELAY_SELF_TEST_ONLY == "1" && $CI_PIPELINE_SOURCE == "api"',{stage:'.pre',image:a.selfTestImage??a.runtimeImage,artifacts:{...artifacts(['devrelay-self-test/']),when:'always'}}),
    'devrelay-handoff':job('cloud-flow.mjs handoff',branch,{environment:{name:'devrelay-test',action:'prepare'},...(needs('handoff')?{needs:needs('handoff')}:{}),artifacts:artifacts(['test-delivery.md','devrelay-handoff.json'])}),
    'devrelay-accept':job('cloud-flow.mjs accept',branch,{...control,needs:['devrelay-handoff'],rules:[{if:branch,...manual}],manual_confirmation:'确认已按本轮交测文档完成人工测试？',artifacts:{...artifacts(['devrelay-acceptance*']),when:'always'}}),
    'devrelay-reject':job('cloud-flow.mjs reject',branch,{...control,needs:['devrelay-handoff'],rules:[{if:branch,...manual}],manual_confirmation:'确认退回本轮交付？请填写 TEST_FINDINGS。',artifacts:{...artifacts(['devrelay-acceptance*']),when:'always'}}),
    'devrelay-release-batch':job('cloud-flow.mjs release-batch',branch,{...control,needs:['devrelay-handoff'],rules:[{if:branch,...manual}],manual_confirmation:'确认 QA 通过，冻结本批次并申请 main 发布审核？',artifacts:{...artifacts(['devrelay-release-batch*']),when:'always'}}),
    'devrelay-publish':job('cloud-flow.mjs publish',main,{...control,...(needs('publish')?.length?{needs:needs('publish')}:{}),artifacts:artifacts(['release-notes.md','devrelay-release.json'])})
  };
  if(!enabled(config,'codeReview'))delete jobs['devrelay-gate'];
  if(!enabled(config,'selfTest'))delete jobs['devrelay-self-test'];
  if(!enabled(config,'acceptance')){delete jobs['devrelay-accept'];delete jobs['devrelay-reject'];}
  if(!enabled(config,'handoff')){delete jobs['devrelay-handoff'].needs;}
  if(mainRelease(config)){
    delete jobs['devrelay-release-batch'];
    jobs['devrelay-release-summary']=job('delivery-summary.mjs',main,{resource_group:'devrelay-delivery-summary',variables:{...base.variables,GIT_DEPTH:'0'},rules:[{if:main,...manual}],manual_confirmation:'整理上次成功汇总至本次的交付清单和候选版本？正式发版仍由经理操作。',artifacts:{paths:['delivery-summary/'],expire_in:'never',expose_as:'Delivery summary and candidate versions'}});
    const rule=releaseTagRule(config);
    jobs['devrelay-release-gate']=job('cloud-flow.mjs release-gate-tag',rule,{stage:'.pre',...control,artifacts:artifacts(['devrelay-release-gate.json'])});
    jobs['devrelay-publish'].rules=[{if:rule}];
    if(needs('publish')?.length)jobs['devrelay-publish'].needs=[{job:'devrelay-release-gate',artifacts:false},...needs('publish')];else delete jobs['devrelay-publish'].needs;
  }
  if(!enabled(config,'release')){delete jobs['devrelay-release-batch'];delete jobs['devrelay-publish'];delete jobs['devrelay-release-gate'];delete jobs['devrelay-release-summary'];}
  if(!enabled(config,'handoff')&&!enabled(config,'release'))delete jobs['devrelay-handoff'];
  return '# DevRelay checkpoints only; native CI owns build/test/deploy/version rules.\n'+YAML.stringify(jobs);
}
