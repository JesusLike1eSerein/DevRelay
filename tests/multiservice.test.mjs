import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import YAML from 'yaml';
import {validateCIAdapter,nativeCheckpoint} from '../src/ci-adapter.mjs';
import {extendExistingCI,adapterPipeline,parseExistingCI} from '../scripts/existing-ci-install.mjs';
import {onboardProject} from '../scripts/onboard-project.mjs';
import {checkSetup,configureWizard} from '../scripts/project-setup.mjs';
import {createCloudHandoff,publishRelease,recordCloudAcceptance,prepareRelease} from '../src/cloud-flow.mjs';
import {fixture} from './fixtures/cloud-cycle-fixture.mjs';
const sha='2'.repeat(40);
function adapter(){return{mode:'existing-ci',runtimeImage:'node:22-alpine',environment:{mode:'shared',name:'development'},checkpoints:{handoff:{afterJobs:['test-api','build-web']},publish:{afterJobs:['native-release']}}};}
function config(){return{schemaVersion:1,workflowVersion:2,gitlabUrl:'https://gitlab.invalid',project:{name:'multi'},codeRepository:'team/multi',issueProject:'team/multi',knowledgeRepository:'team/knowledge',knowledgePath:'projects/multi',projectManagers:['manager'],testReviewers:['qa'],integrationBranch:'develop',releaseBranch:'main',autoMergeTesting:false,releaseVersion:{prefix:'devrelay-batch-v',initial:'0.1.0',bump:'patch'},ciAdapter:adapter()};}
const native=`stages: [lint, test, image, deploy]
.base: &base
  image: native-builder
.rules: &rules
  rules:
    - if: '$CI_PIPELINE_SOURCE == "push"'
test-api:
  stage: test
  script: [dotnet test]
build-web:
  <<: *base
  <<: *rules
  stage: image
  script: [pnpm build]
  artifacts: {paths: [web.tar.gz]}
native-release:
  stage: deploy
  rules:
    - if: '$CI_COMMIT_BRANCH == "main"'
      when: manual
  script: [deploy-existing]
service-release:
  stage: image
  rules:
    - if: '$CI_COMMIT_TAG =~ /^api\\/v/'
  script: [native-release]
`;
function mock(){const jobs=['test-api','build-web','native-release'].map((name,i)=>({id:i+20,name,status:'success',commit:{id:sha},pipeline:{id:10}}));return{jobs,api:{project:async()=>({id:1}),projectPath:(p,t)=>'/projects/1'+t,request:async()=>jobs}};}
test('native checkpoint handles several services without deployment topology or fabricated JUnit counts',async()=>{
  const c=config(),{api}=mock();validateCIAdapter(c);const result=await nativeCheckpoint(c,api,{commitSha:sha,pipelineId:10},'handoff');assert.deepEqual(result.jobs.map(j=>j.name),['test-api','build-web']);assert.deepEqual(result.images,[]);assert.equal(result.tests,undefined);assert.equal(result.verification,'native-ci-job-results');
});
test('checkpoint rejects failed/missing/wrong-SHA/allowed-failure jobs',async()=>{
  for(const mutate of [j=>j.pop(),j=>j[0].status='failed',j=>j[0].commit.id='other',j=>j[0].allow_failure=true]){
    const{api,jobs}=mock();if(mutate.toString().includes('pop'))jobs.splice(1,1);else mutate(jobs);await assert.rejects(nativeCheckpoint(config(),api,{commitSha:sha,pipelineId:10},'handoff'),/not succeeded/);
  }
});
test('optional native image evidence binds actual images to exact commit',async()=>{
  const c=config();c.ciAdapter.checkpoints.handoff.manifest={job:'build-web',path:'native-images.json'};
  const{api}=mock(),original=api.request;let manifest={schemaVersion:1,commitSha:sha,images:[{reference:'native:1.2',digest:'sha256:'+'a'.repeat(64)}]};api.request=async(m,u,o)=>u.includes('/artifacts/')?manifest:original(m,u,o);
  assert.equal((await nativeCheckpoint(c,api,{commitSha:sha,pipelineId:10},'handoff')).images.length,1);
  manifest.commitSha='wrong';await assert.rejects(nativeCheckpoint(c,api,{commitSha:sha,pipelineId:10},'handoff'),/exact commit/);
});
test('existing CI preserves stages, native commands, deployments, native tags and duplicate merge keys',()=>{
  const c=config(),before=parseExistingCI(native).toJS(),text=extendExistingCI(native,c),after=parseExistingCI(text).toJS();
  assert.deepEqual(after.stages,before.stages);
  for(const name of ['test-api','build-web','native-release','service-release']){assert.deepEqual(after[name].script,before[name].script);for(const key of ['image','artifacts','stage'])assert.deepEqual(after[name][key],before[name][key]);if(before[name].rules)assert.deepEqual(after[name].rules.slice(1),before[name].rules);}
  assert.deepEqual(parseExistingCI(extendExistingCI(text,c)).toJS(),after);assert.throws(()=>parseExistingCI('job: {script: [one]}\njob: {script: [two]}'),/Duplicate/);
});
test('Windows CRLF comments and YAML anchors remain text-stable on repeated installation',()=>{
  const input=('# native config\n\n'+native+'\n# trailing comment\n').replaceAll('\n','\r\n');
  const first=extendExistingCI(input,config());assert.equal(extendExistingCI(first,config()),first);assert.doesNotMatch(first,/\r\n/);
});
test('generated pipeline only adds checkpoints; manual QA/manager gates and actual issue-case runner remain',()=>{
  const p=YAML.parse(adapterPipeline(config()));assert.equal(p['devrelay-gate'].stage,'.pre');assert.equal(p['devrelay-handoff'].stage,'.post');assert.deepEqual(p['devrelay-handoff'].needs,[{job:'test-api',artifacts:false},{job:'build-web',artifacts:false}]);assert.match(p['devrelay-self-test'].script[0],/case-runner/);assert.equal(p['devrelay-accept'].rules[0].when,'manual');assert.equal(p['devrelay-release-batch'].rules[0].when,'manual');assert.deepEqual(p['devrelay-publish'].needs,[{job:'native-release',artifacts:false}]);assert.equal(p['build-image'],undefined);assert.equal(p['devrelay-deploy-production'],undefined);
});
test('all native-CI cloud write jobs select a provisioned automation-token environment scope',()=>{
  const p=YAML.parse(adapterPipeline(config()));
  for(const name of ['devrelay-handoff','devrelay-accept','devrelay-reject','devrelay-release-batch','devrelay-publish']){
    assert.equal(p[name].environment.name,'devrelay-test',name);
    assert.equal(p[name].environment.action,'prepare',name);
  }
  assert.equal(p['devrelay-self-test'].environment,undefined);
});
test('installer supports existing CI without root Dockerfile, test job rename, mandatory JUnit or second environment',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'devrelay-multi-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));assert.equal(spawnSync('git',['init','-b','main'],{cwd:root,windowsHide:true}).status,0);await fs.writeFile(path.join(root,'.gitlab-ci.yml'),native);
  const c=config(),report=await checkSetup({projectRoot:root,configureGitLab:false,settings:c});assert.equal(report.ready,true,JSON.stringify(report.errors));
  await onboardProject({projectRoot:root,settings:c,apply:true});const second=await onboardProject({projectRoot:root,settings:c,apply:true});assert.equal(second.files.filter(f=>f.changed).length,0);
  const questions=[];await configureWizard({projectRoot:root,configureGitLab:false,settings:c},{log:()=>{},ask:async q=>{questions.push(q);return '';}});assert.ok(questions.some(q=>q.startsWith('交测前必须成功')));assert.ok(!questions.some(q=>/SSH|宿主映射端口|健康检查路径/.test(q)));
});
test('project install creates a private empty env, preview creates nothing, reinstall preserves personal credentials',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'devrelay-env-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
  await fs.writeFile(path.join(root,'.gitlab-ci.yml'),native);const c=config();
  const preview=await onboardProject({projectRoot:root,settings:c,apply:false});assert.equal(preview.privateEnvCreated,false);
  await assert.rejects(fs.access(path.join(root,'.devrelay/.env')),{code:'ENOENT'});
  const installed=await onboardProject({projectRoot:root,settings:c,apply:true});assert.equal(installed.privateEnvCreated,true);
  const file=path.join(root,'.devrelay/.env');assert.equal(await fs.readFile(file,'utf8'),'GITLAB_TOKEN=\n');
  await fs.writeFile(file,'GITLAB_TOKEN=fixture-personal-not-a-real-secret\n');
  const repeated=await onboardProject({projectRoot:root,settings:c,apply:true});assert.equal(repeated.privateEnvCreated,false);
  assert.equal(await fs.readFile(file,'utf8'),'GITLAB_TOKEN=fixture-personal-not-a-real-secret\n');
  const shared=path.join(root,'shared');await fs.mkdir(shared);await fs.writeFile(path.join(shared,'.gitlab-ci.yml'),native);await onboardProject({projectRoot:shared,settings:{...c,serverUrl:'https://mcp.invalid/mcp'},apply:true});
  assert.equal(await fs.readFile(path.join(shared,'.devrelay/.env'),'utf8'),'GITLAB_TOKEN=\n');
});
test('external include job mappings need no native script rewrite; runtime validates their actual job status',()=>{
  const c=config();c.ciAdapter.checkpoints.handoff.afterJobs=['included-service-build'];assert.doesNotThrow(()=>extendExistingCI('include: [{project: team/ci, file: /multi.yml}]\n',c));
});
test('only/except jobs keep their branch rules and gain dedicated self-test isolation without rules conflict',()=>{
  const value=parseExistingCI(extendExistingCI('legacy:\n  only: [branches]\n  except: [tags]\n  script: [native-command]\n',config())).toJS();
  assert.deepEqual(value.legacy.only,['branches']);assert.deepEqual(value.legacy.except.refs,['tags']);assert.deepEqual(value.legacy.script,['native-command']);assert.equal(value.legacy.rules,undefined);assert.ok(value.legacy.except.variables.includes('$DEVRELAY_SELF_TEST_ONLY == "1"'));
});
test('cloud handoff uses native CI results without asserting deployment health or inventing executed case counts',async()=>{
  const f=fixture();f.config.ciAdapter=adapter();f.config.releaseVersion={prefix:'devrelay-batch-v'};const original=f.api.request;
  f.api.request=async(m,u,o)=>u.endsWith('/pipelines/10/jobs')?[...f.jobs,...['test-api','build-web'].map((name,i)=>({id:100+i,name,status:'success',commit:{id:sha},pipeline:{id:10}}))]:original(m,u,o);
  const result=await createCloudHandoff(f.config,f.api,{pipelineId:10,jobId:5,commitSha:sha,branch:'develop'});assert.equal(result.data.nativeCI.jobs.length,2);assert.equal(result.data.deployment.health,'owned-by-native-ci');assert.doesNotMatch(result.markdown,/健康检查：通过/);assert.match(result.markdown,/不替代/);assert.equal(result.data.humanTestingPassed,false);
});
test('native CI handoff, human acceptance, manager release MR and publication work without DevRelay Docker jobs',async()=>{
  const f=fixture();f.config.ciAdapter=adapter();f.config.releaseVersion={prefix:'devrelay-batch-v',initial:'0.1.0',bump:'patch'};
  const original=f.api.request;f.api.request=async(m,u,o)=>{
    if(u.endsWith('/pipelines/10/jobs'))return[...f.jobs,...['test-api','build-web'].map((name,i)=>({id:100+i,name,status:'success',commit:{id:sha},pipeline:{id:10}}))];
    if(u.endsWith('/pipelines/11/jobs'))return[{id:200,name:'native-release',status:'success',commit:{id:'4'.repeat(40)},pipeline:{id:11}}];
    return original(m,u,o);
  };
  const context={pipelineId:10,jobId:5,commitSha:sha,branch:'develop'};
  const handoff=await createCloudHandoff(f.config,f.api,context);f.artifacts.set('5/devrelay-handoff.json',handoff.data);f.jobs.find(j=>j.id===5).status='success';
  const accepted=await recordCloudAcceptance(f.config,f.api,{...context,jobId:6},{outcome:'passed',findings:'QA executed issue acceptance cases.'});f.artifacts.set('6/devrelay-acceptance.json',accepted.data);f.jobs.find(j=>j.id===6).status='success';
  const release=await prepareRelease(f.config,f.api,context,accepted.data);assert.equal(release.automaticallyMerged,false);assert.equal(release.snapshot.version,'devrelay-batch-v0.1.0');
  Object.assign(f.mrs[0],{state:'merged',merge_commit_sha:'4'.repeat(40),merged_by:{username:'manager'}});f.branches.main='4'.repeat(40);f.setProduction();
  const published=await publishRelease(f.config,f.api,{pipelineId:11,jobId:30,commitSha:'4'.repeat(40),branch:'main'});assert.equal(f.tags[0].name,'devrelay-batch-v0.1.0');assert.match(published.markdown,/版本比较/);
});
