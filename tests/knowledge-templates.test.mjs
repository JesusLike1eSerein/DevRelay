import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {resolveKnowledgeTemplates} from '../scripts/knowledge-templates.mjs';
import {onboardProject} from '../scripts/onboard-project.mjs';
import {configureWizard} from '../scripts/project-setup.mjs';
import {normalizeConfig} from '../src/config.mjs';
import {fixture} from './fixtures/iterative-fixture.mjs';

async function project(t){
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'devrelay-templates-'));
  t.after(async()=>{if(path.dirname(root)!==os.tmpdir()||!path.basename(root).startsWith('devrelay-templates-'))throw Error('Unsafe test cleanup');await fs.rm(root,{recursive:true,force:true,maxRetries:3,retryDelay:100});});
  await fs.mkdir(path.join(root,'docs/知识模板/sub'),{recursive:true});
  await fs.writeFile(path.join(root,'docs/知识模板/功能.md'),'# 功能知识\n业务规则和实际代码位置。\n');
  await fs.writeFile(path.join(root,'docs/知识模板/sub/api.md'),'# API\n调用方、异常与兼容。\n');
  await fs.writeFile(path.join(root,'docs/知识模板/ignored.txt'),'Not a template');
  await fs.writeFile(path.join(root,'docs/知识模板/.hidden.md'),'Hidden');
  await fs.writeFile(path.join(root,'.gitlab-ci.yml'),'stages: [test]\nnative-test:\n  stage: test\n  script: [real-tests]\n');
  return root;
}
const settings=templates=>({...fixture().config,releaseVersion:{prefix:'devrelay-batch-v',initial:'0.1.0',bump:'patch'},knowledgeOutput:{mode:'templates',templates},ciAdapter:{mode:'existing-ci',runtimeImage:'node:22-alpine',environment:{mode:'shared',name:'dev'},checkpoints:{handoff:{afterJobs:['native-test']},publish:{afterJobs:[]}}}});

test('file selection and recursive directories produce portable validated snapshots without mutating input',async t=>{
  const root=await project(t),input=settings(['docs/知识模板']);
  const resolved=await resolveKnowledgeTemplates(input,{projectRoot:root});
  assert.deepEqual(resolved.knowledgeOutput.templates.map(t=>t.path),['sub/api.md','功能.md']);
  assert.equal(resolved.knowledgeOutput.templates[1].content,await fs.readFile(path.join(root,'docs/知识模板/功能.md'),'utf8'));
  assert.deepEqual(input.knowledgeOutput.templates,['docs/知识模板']);
  assert.doesNotThrow(()=>normalizeConfig(resolved));
  const files=await resolveKnowledgeTemplates(settings(['docs/知识模板/功能.md',path.join(root,'docs/知识模板/sub/api.md')]),{projectRoot:root});
  assert.deepEqual(files.knowledgeOutput.templates.map(t=>t.path),['功能.md','api.md']);
});

test('missing files, empty directories, collisions and oversized template imports fail before installation writes',async t=>{
  const root=await project(t);await fs.mkdir(path.join(root,'empty'));
  await fs.writeFile(path.join(root,'api.md'),'# Collision');await fs.writeFile(path.join(root,'large.md'),'x'.repeat(100001));
  for(const [templates,message] of [[['missing.md'],/not found/],[['empty'],/no .md files/],[['docs/知识模板/sub/api.md','api.md'],/Duplicate/],[['large.md'],/100000|content/],[['docs/知识模板/ignored.txt'],/must be .md/]]){
    await assert.rejects(onboardProject({projectRoot:root,settings:settings(templates),apply:true}),message);
    await assert.rejects(fs.access(path.join(root,'.devrelay')),{code:'ENOENT'});
  }
  await fs.mkdir(path.join(root,'many'));for(let i=0;i<31;i++)await fs.writeFile(path.join(root,'many',i+'.md'),'# Template');
  await assert.rejects(resolveKnowledgeTemplates(settings(['many']),{projectRoot:root}),/Custom knowledge templates/);
});

test('onboarding copies templates, pins content and picks up source edits on reinstall while protecting local edits',async t=>{
  const root=await project(t),input=settings(['docs/知识模板']);
  await onboardProject({projectRoot:root,settings:input,apply:false});await assert.rejects(fs.access(path.join(root,'.devrelay')),{code:'ENOENT'});
  await onboardProject({projectRoot:root,settings:input,apply:true});
  const flowPath=path.join(root,'.devrelay/flow.json'),target=path.join(root,'.devrelay/knowledge-templates/功能.md');
  const before=JSON.parse(await fs.readFile(flowPath,'utf8'));
  assert.equal(before.knowledgeOutput.templates[1].content,await fs.readFile(target,'utf8'));
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(root,'.devrelay/knowledge-output.json'),'utf8')),before.knowledgeOutput);
  await assert.rejects(fs.access(path.join(root,'.devrelay/knowledge-templates/semantics.md')),{code:'ENOENT'});
  await fs.writeFile(path.join(root,'docs/知识模板/功能.md'),'# 新版功能\n新增回归范围。\n');
  assert.deepEqual(JSON.parse(await fs.readFile(flowPath,'utf8')),before);
  await onboardProject({projectRoot:root,settings:input,apply:true});assert.match(await fs.readFile(target,'utf8'),/新版功能/);
  await fs.appendFile(target,'\nUser edit\n');await assert.rejects(onboardProject({projectRoot:root,settings:input,apply:true}),/User changed managed file/);
});

test('wizard takes ordinary Markdown file paths instead of a JSON manifest and keeps existing templates on Enter',async t=>{
  const root=await project(t),initial={projectRoot:root,configureGitLab:false,settings:settings([{path:'old.md',content:'# Old'}])};
  const result=await configureWizard(initial,{log:()=>{},ask:async q=>q.startsWith('自定义模板文件或目录')?'docs/知识模板/功能.md,docs/知识模板/sub/api.md':''});
  assert.deepEqual(result.settings.knowledgeOutput,{mode:'templates',templates:['docs/知识模板/功能.md','docs/知识模板/sub/api.md']});
  const retained=await configureWizard(initial,{log:()=>{},ask:async()=>''});assert.deepEqual(retained.settings.knowledgeOutput,initial.settings.knowledgeOutput);
});

test('legacy inline and mixed templates remain usable and runtime never resolves local file references',async t=>{
  const root=await project(t),inline=settings([{path:'team/legacy.md',content:'# Inline'}]);
  assert.equal(await resolveKnowledgeTemplates(inline,{projectRoot:root}),inline);
  const mixed=await resolveKnowledgeTemplates(settings([...inline.knowledgeOutput.templates,'docs/知识模板/功能.md']),{projectRoot:root});
  assert.equal(mixed.knowledgeOutput.templates[0].path,'team/legacy.md');assert.doesNotThrow(()=>normalizeConfig(mixed));
  assert.throws(()=>normalizeConfig(settings(['docs/知识模板'])),/use the installer/);
  for(const templates of [[null],[{path:42,content:'x'}],[{path:'a.md',content:'x'},{path:'A.md',content:'y'}]])assert.throws(()=>normalizeConfig(settings(templates)));
});
