import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {initialSettings,inspectProject,checkSetup,configureWizard,saveSetup,configGuide} from '../scripts/project-setup.mjs';

const source=fileURLToPath(new URL('../',import.meta.url));
async function project(t){const root=await fs.mkdtemp(path.join(os.tmpdir(),'devrelay-guide-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));const result=spawnSync('git',['init','-b','main'],{cwd:root,encoding:'utf8',windowsHide:true});assert.equal(result.status,0);return root;}
function configured(root){return{projectRoot:root,configureGitLab:false,settings:{schemaVersion:1,workflowVersion:2,gitlabUrl:'https://gitlab.invalid',project:{name:'app'},codeRepository:'team/app',issueProject:'team/app',knowledgeRepository:'team/knowledge',knowledgePath:'projects/app',knowledgeReadPaths:['shared'],projectManagers:['manager'],testReviewers:['qa'],integrationBranch:'develop',releaseBranch:'main',autoMergeTesting:false,testCommand:'node --test --test-reporter=junit > junit.xml',testImage:'node:22-alpine',junitPath:'junit.xml',deployment:{test:{driver:'runner-docker',host:'test.invalid',port:31000,containerPort:3000,healthPath:'/health'},production:{driver:'runner-docker',host:'production.invalid',port:32000,containerPort:3000,healthPath:'/health'}},releaseVersion:{initial:'0.1.0',bump:'patch',prefix:'v'}}};}

test('init infers Git mapping and writes a guide beside any config filename without installing',async t=>{
 const root=await project(t);spawnSync('git',['remote','add','origin','http://gitlab.invalid:10180/group/sub/app.git'],{cwd:root,windowsHide:true});
 const value=await initialSettings(root);assert.equal(value.settings.codeRepository,'group/sub/app');assert.equal(value.settings.gitlabUrl,'http://gitlab.invalid:10180');assert.equal(value.settings.testCommand,'CHANGE_ME_TEST_COMMAND');
 const config=path.join(root,'devrelay','.config.json');await saveSetup(value,config);assert.equal(JSON.parse(await fs.readFile(config,'utf8')).projectRoot,path.resolve(root));
 const guide=await fs.readFile(config+'.guide.md','utf8');assert.match(guide,/settings.knowledgeRepository/);assert.match(guide,/settings.testReviewers/);assert.match(guide,/只用于生成 http:/);assert.match(guide,/configure --config/);assert.match(guide,/SSH 到另一台机器/);await assert.rejects(fs.access(path.join(root,'.devrelay')),{code:'ENOENT'});
 await assert.rejects(saveSetup(value,config),{code:'EEXIST'});
});

test('validation enumerates all placeholders and adapter problems instead of failing at first missing value',async t=>{
 const root=await project(t);await fs.mkdir(path.join(root,'dotnet'));await fs.writeFile(path.join(root,'pnpm-workspace.yaml'),'packages: [apps/*]\n');await fs.writeFile(path.join(root,'.gitlab-ci.yml'),'stages: [test]\ndotnet-unit:\n  stage: test\n  script: [dotnet test]\n# service-registry\n');
 const value=await initialSettings(root);const report=await checkSetup(value);assert.equal(report.ready,false);
 for(const field of ['settings.knowledgeRepository','settings.projectManagers.0','settings.testReviewers.0','settings.deployment.test.host','settings.deployment.production.host'])assert.ok(report.errors.some(e=>e.field===field),field);
 assert.ok(report.errors.some(e=>/Dockerfile/.test(e.message)));assert.ok(report.errors.some(e=>/没有名为 test/.test(e.message)));assert.ok(report.warnings.some(w=>/已有按服务/.test(w)));
 const before=await fs.readFile(path.join(root,'.gitlab-ci.yml'),'utf8');await configGuide(value,path.join(root,'devrelay.config.json'));assert.equal(await fs.readFile(path.join(root,'.gitlab-ci.yml'),'utf8'),before);
});

test('wizard explains questions, preserves unknown/custom settings and saves no cloud actions',async t=>{
 const root=await project(t);await fs.writeFile(path.join(root,'Dockerfile'),'FROM node:22-alpine\n');
 const original=configured(root);original.settings.custom={keep:true};let askedHelp=false;const output=[],questions=[];
 const result=await configureWizard(original,{log:s=>output.push(s),ask:async q=>{questions.push(q);if(q.startsWith('中央知识仓')&&!askedHelp){askedHelp=true;return '?';}if(q.startsWith('中央知识仓'))return 'team/new-knowledge';if(q.startsWith('额外只读'))return '-';return '';}});
 assert.equal(result.settings.knowledgeRepository,'team/new-knowledge');assert.deepEqual(result.settings.knowledgeReadPaths,[]);assert.deepEqual(result.settings.custom,{keep:true});assert.equal(original.settings.knowledgeRepository,'team/knowledge');assert.equal(result.configureGitLab,false);assert.ok(output.some(s=>s.includes('不是项目组')));assert.ok(questions.some(q=>q.startsWith('测试环境宿主映射端口')));
 const file=path.join(root,'config.json');await saveSetup(original,file);await saveSetup(result,file,{existing:true});const backup=(await fs.readdir(root)).find(p=>p.startsWith('config.json.bak-'));assert.ok(backup);assert.deepEqual(JSON.parse(await fs.readFile(path.join(root,backup),'utf8')),original);
});

test('a compatible single-container project validates while same-host port collision and secrets fail safely',async t=>{
 const root=await project(t);await fs.writeFile(path.join(root,'Dockerfile'),'FROM node:22-alpine\n');const value=configured(root);assert.equal((await checkSetup(value)).ready,true);
 value.settings.deployment.production={...value.settings.deployment.test};value.settings.GITLAB_TOKEN='glpat-DoNotEchoPrivateCredential';
 const report=await checkSetup(value);assert.ok(report.errors.some(e=>e.field==='settings.GITLAB_TOKEN'));assert.ok(report.errors.some(e=>e.field==='settings.deployment'));assert.doesNotMatch(JSON.stringify(report),/DoNotEcho/);
});

test('existing test CI is preserved and the guide explains which fields are ignored',async t=>{
 const root=await project(t);await fs.writeFile(path.join(root,'Dockerfile'),'FROM node:22-alpine\n');await fs.writeFile(path.join(root,'.gitlab-ci.yml'),'test:\n  script: [run-tests]\n  artifacts:\n    reports:\n      junit: reports.xml\n');
 const value=configured(root);delete value.settings.testCommand;delete value.settings.testImage;delete value.settings.junitPath;const report=await checkSetup(value);assert.equal(report.ready,true);assert.ok(report.warnings.some(w=>w.includes('不会覆盖')));assert.equal((await inspectProject(root)).hasTestJob,true);
});

test('CLI exposes setup/configure/guide/validate and noninteractive setup does not hang or overwrite config',async t=>{
 const root=await project(t),file=path.join(root,'config.json');
 const run=args=>spawnSync(process.execPath,['scripts/devrelay.mjs',...args],{cwd:source,windowsHide:true,encoding:'utf8',timeout:10000});
 const help=run(['--help']);assert.equal(help.status,0);for(const command of ['setup','configure','guide','validate'])assert.match(help.stdout,new RegExp(command));
 const init=run(['setup','--project',root,'--output',file,'--non-interactive']);assert.equal(init.status,0,init.stderr);assert.match(init.stdout,/逐项填写说明/);
 const validation=run(['validate','--config',file]);assert.equal(validation.status,1);assert.match(validation.stdout,/knowledgeRepository/);assert.match(validation.stdout,/testReviewers/);
 const guide=run(['guide','--config',file]);assert.equal(guide.status,0);assert.match(guide.stdout,/containerPort/);
 const configure=run(['configure','--config',file]);assert.equal(configure.status,1);assert.match(configure.stderr,/交互引导需要终端/);
 const again=run(['init','--project',root,'--output',file,'--non-interactive']);assert.equal(again.status,1);await assert.rejects(fs.access(path.join(root,'.devrelay')),{code:'ENOENT'});
});
