import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture,sha} from './fixtures/iterative-fixture.mjs';
import {loadDesignContext,readApprovedKnowledge,contextLinks} from '../src/design-context.mjs';
import {readDesignContext} from '../src/issue-automation.mjs';
import {submitDesign,checkDesign,proposeKnowledgeBundle} from '../src/iterative.mjs';
import {normalizeConfig} from '../src/config.mjs';

test('design follows project and shared indexes to interfaces and consumers beyond eight files',async()=>{
  const f=fixture();f.config.knowledgeReadPaths=['shared'];
  f.advanceKnowledge({'ecosystem/index.md':'# 入口\n[输入校验](./features/input.md)\n[共享](../shared/index.md)',
    'ecosystem/features/input.md':'# 校验\n[接口](../interfaces/request.md)',
    'ecosystem/interfaces/request.md':'# 请求\n[消费者](../features/consumer.md)',
    'ecosystem/features/consumer.md':'# 消费方\n[提供方](./input.md)',
    'shared/index.md':'# 共享\n[语义](./semantics.md)','shared/semantics.md':'# 共用定义',
    ...Object.fromEntries(Array.from({length:40},(_,i)=>['ecosystem/noise/'+i+'.md','# 无关历史能力']))});
  const result=await loadDesignContext(f.config,f.api,{query:'输入校验',maxFiles:12});
  for(const p of ['shared/semantics.md','ecosystem/features/input.md','ecosystem/interfaces/request.md','ecosystem/features/consumer.md'])assert.ok(result.files.some(d=>d.path===p),p);
  assert.ok(result.files.length>8);assert.ok(result.omittedFiles.length>0);assert.equal(result.coverage.complete,false);assert.equal(result.coverage.requiresCodeVerification,true);
});

test('bounded context reports unread dependencies and follows only explicit read scopes',async()=>{
  const f=fixture();f.advanceKnowledge({'ecosystem/index.md':'# Index\n[功能](./features/a.md)\n[别的项目](../other/secret.md)\n[契约](./contracts.lock.json)\n[外链](https://example.invalid/schema.json)','ecosystem/features/a.md':'# Feature','other/secret.md':'# Secret'});
  const result=await loadDesignContext(f.config,f.api,{maxFiles:1});
  assert.equal(result.files.length,1);assert.ok(result.coverage.nextFiles.includes('ecosystem/features/a.md'));
  for(const reason of ['outside_read_scope_or_inactive','native_contract_reference','external_reference'])assert.ok(result.coverage.unresolvedLinks.some(l=>l.reason===reason));
  await assert.rejects(readDesignContext(f.config,f.api,{filePath:'other/secret.md',commitSha:result.commitSha}),/Invalid design context/);
});

test('initial, follow-up and knowledge reads all return prior effective definitions until paired code merges',async()=>{
  const f=fixture();const d=await submitDesign(f.config,f.api,f.designInput);f.merge(d.mergeRequestIid);
  const designReference=(await checkDesign(f.config,f.api,f.designInput)).designReference;
  const k=await proposeKnowledgeBundle(f.config,f.api,{...f.designInput,designReference,codeCommitSha:sha(3),baseCommitSha:f.branches.get('main'),documents:[{path:'ecosystem/global/semantics.md',content:'# Candidate\n[Future](../future.md)'},{path:'ecosystem/future.md',content:'# Future'}]});f.merge(k.mergeRequestIid);
  const pinned=f.branches.get('main');
  const initial=await loadDesignContext(f.config,f.api);
  const direct=await readDesignContext(f.config,f.api,{filePath:'ecosystem/global/semantics.md',commitSha:pinned});
  const knowledge=await readApprovedKnowledge(f.config,f.api,{filePath:'ecosystem/global/semantics.md',commitSha:pinned});
  for(const doc of [initial.files.find(d=>d.path.endsWith('semantics.md')),direct,knowledge]){assert.match(doc.content,/Shared semantics/);assert.equal(doc.effective,false);assert.equal(doc.applicability[0].status,'pending_code_merge');assert.notEqual(doc.contentCommitSha,pinned);}
  const candidate=await readApprovedKnowledge(f.config,f.api,{filePath:direct.path,commitSha:pinned,candidate:true});assert.match(candidate.content,/Candidate/);assert.equal(candidate.candidateReferenceOnly,true);assert.equal(candidate.effective,false);
  f.setCodeHead(sha(4));assert.equal((await readDesignContext(f.config,f.api,{filePath:direct.path,commitSha:pinned})).effective,true);
});

test('shared and related project applicability is checked without granting write access',async()=>{
  const f=fixture();f.config.knowledgeReadPaths=['shared','projects/related'];
  const file='projects/related/semantics.md';const original=f.advanceKnowledge({[file]:'# Previous related rule','shared/index.md':'# Shared'});
  f.advanceKnowledge({[file]:'# Pending related rule','projects/related/tasks/v2/x/knowledge.json':JSON.stringify({schemaVersion:2,codeRepository:f.config.codeRepository,codeCommitSha:sha(3),baseCommitSha:original,documents:[{path:file,digest:f.digest('# Pending related rule')}]})});
  const result=await readApprovedKnowledge(f.config,f.api,{filePath:file,commitSha:f.branches.get('main')});assert.match(result.content,/Previous/);assert.equal(result.effective,false);
  const d=await submitDesign(f.config,f.api,f.designInput);f.merge(d.mergeRequestIid);const designReference=(await checkDesign(f.config,f.api,f.designInput)).designReference;
  await assert.rejects(proposeKnowledgeBundle(f.config,f.api,{...f.designInput,designReference,codeCommitSha:sha(3),baseCommitSha:f.branches.get('main'),documents:[{path:'shared/semantics.md',content:'# Cross-project write'}]}),/inside knowledgePath/);
});

test('related-project manifests cannot override another knowledge root',async()=>{
  const f=fixture();f.config.knowledgeReadPaths=['projects/related'];
  f.advanceKnowledge({'projects/related/tasks/v2/x/knowledge.json':JSON.stringify({schemaVersion:2,codeRepository:f.config.codeRepository,codeCommitSha:sha(3),baseCommitSha:f.branches.get('main'),documents:[{path:'ecosystem/global/semantics.md',digest:null}]})});
  await assert.rejects(loadDesignContext(f.config,f.api),/crosses its owning root/);
});

test('truncation is explicit and full follow-up is available; malformed scopes are rejected',async()=>{
  const f=fixture();f.advanceKnowledge({'ecosystem/index.md':'x'.repeat(30000)});
  const result=await loadDesignContext(f.config,f.api);assert.equal(result.files.find(d=>d.path.endsWith('index.md')).truncated,true);assert.equal(result.coverage.complete,false);
  assert.equal((await readDesignContext(f.config,f.api,{filePath:'ecosystem/index.md',commitSha:result.commitSha})).content.length,30000);
  for(const roots of [[''],['../secret'],['/shared'],['shared/'],['tasks/v2'],['shared\\other']])assert.throws(()=>normalizeConfig({...f.config,knowledgeReadPaths:roots}),/knowledgeReadPaths/);
  assert.deepEqual(normalizeConfig({...f.config,knowledgeReadPaths:['shared','shared']}).knowledgeReadPaths,['shared']);
  assert.equal(contextLinks(f.config,'ecosystem/index.md','```md\n[伪链接](./no.md)\n```').length,0);
});

test('generated navigation updates in the same review without invalidating unrelated code evidence',async()=>{
  const f=fixture();f.advanceKnowledge({'ecosystem/index.md':'# Human architecture\nKeep this guidance.\n','ecosystem/old.md':'# Old'});
  const d=await submitDesign(f.config,f.api,f.designInput);f.merge(d.mergeRequestIid);const designReference=(await checkDesign(f.config,f.api,f.designInput)).designReference;
  const input={...f.designInput,designReference,codeCommitSha:sha(3),baseCommitSha:f.branches.get('main'),documents:[{path:'ecosystem/features/new.md',content:'# New'},{path:'ecosystem/old.md',content:null}]};
  const k=await proposeKnowledgeBundle(f.config,f.api,input);assert.equal(k.navigationPath,'ecosystem/index.md');
  const snapshot=f.snapshots.get(k.reference.split('@')[1]);const index=snapshot['ecosystem/index.md'];assert.match(index,/Keep this guidance/);assert.match(index,/features\/new.md/);assert.doesNotMatch(index,/old.md/);
  const manifest=JSON.parse(snapshot[Object.keys(snapshot).find(p=>p.endsWith('/knowledge.json'))]);assert.ok(!manifest.documents.some(d=>d.path==='ecosystem/index.md'));
  await proposeKnowledgeBundle(f.config,f.api,input); // automatic navigation never forces users to resubmit internal files
});

test('legacy bytes remain verifiable while design reads canonical definitions and future writes use new paths',async()=>{
  const f=fixture();const old='ecosystem/global/semantics.md',canonical='ecosystem/semantics.md';
  const oldContent=await f.api.getRawFile(f.config.knowledgeRepository,old,f.branches.get('main'));
  f.advanceKnowledge({[canonical]:'# Canonical definition','ecosystem/knowledge-map.json':JSON.stringify({schemaVersion:1,retainedReferences:{[old]:canonical}})});
  const commitSha=f.branches.get('main');const context=await loadDesignContext(f.config,f.api);
  assert.ok(!context.inventory.includes(old));assert.ok(context.inventory.includes(canonical));
  const direct=await readDesignContext(f.config,f.api,{filePath:old,commitSha});assert.equal(direct.content,'# Canonical definition');assert.equal(direct.contentPath,canonical);
  assert.equal(await f.api.getRawFile(f.config.knowledgeRepository,old,commitSha),oldContent);
  assert.equal((await readApprovedKnowledge(f.config,f.api,{filePath:old,commitSha,candidate:true})).content,oldContent);
  const d=await submitDesign(f.config,f.api,f.designInput);f.merge(d.mergeRequestIid);const designReference=(await checkDesign(f.config,f.api,f.designInput)).designReference;
  await assert.rejects(proposeKnowledgeBundle(f.config,f.api,{...f.designInput,designReference,codeCommitSha:sha(3),baseCommitSha:f.branches.get('main'),documents:[{path:old,content:'# Wrong place'}]}),/canonical knowledge/);
});

test('compatibility mappings reject cycles and out-of-scope targets',async()=>{
  for(const map of [{'ecosystem/a.md':'ecosystem/b.md','ecosystem/b.md':'ecosystem/a.md'},{'ecosystem/a.md':'other/secret.md'}]){
    const f=fixture();f.advanceKnowledge({'ecosystem/a.md':'# A','ecosystem/b.md':'# B','ecosystem/knowledge-map.json':JSON.stringify({schemaVersion:1,retainedReferences:map})});
    await assert.rejects(loadDesignContext(f.config,f.api),/Cyclic|Invalid design context/);
  }
});


test('new requirements refresh effective knowledge without suggesting or reading task history',async()=>{
  const f=fixture();const file='ecosystem/decisions/current.md',history='ecosystem/tasks/issue-9/design.md';
  f.advanceKnowledge({'ecosystem/index.md':'# Index\n[Decision](./decisions/current.md)\n[Old task](./tasks/issue-9/design.md)',[file]:'# Decision A',[history]:'# AI phase1-phase5 history'});
  const initial=await loadDesignContext(f.config,f.api);assert.equal(initial.files.find(d=>d.path===file).content,'# Decision A');
  const latest=f.advanceKnowledge({[file]:'# Decision B'});
  const get=f.api.getRawFile,readPaths=[];f.api.getRawFile=async(...args)=>{readPaths.push(args[1]);return get(...args);};
  const next=await loadDesignContext(f.config,f.api);
  assert.equal(next.commitSha,latest);assert.equal(next.files.find(d=>d.path===file).content,'# Decision B');
  assert.equal(next.historicalDesigns,undefined);assert.ok(!next.inventory.includes(history));assert.ok(!next.omittedFiles.includes(history));
  assert.ok(!next.links.some(l=>l.target===history));assert.ok(!readPaths.includes(history));
  for(const input of [{filePath:history,historical:true},{filePath:history,candidate:true},{filePath:'ecosystem/TASKS/old/design.md'}])await assert.rejects(readApprovedKnowledge(f.config,f.api,input),/Task history is excluded/);
  await assert.rejects(loadDesignContext(f.config,f.api,{paths:[history]}),/Task history is excluded/);
  assert.equal(next.knowledgeStandards.mandatory,true);
});
