import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {loadConfig,normalizeConfig} from '../src/config.mjs';
import {branchPolicy} from '../src/branch-policy.mjs';
const base={schemaVersion:1,workflowVersion:2,project:{name:'Branch policy'},gitlabUrl:'https://gitlab.invalid',codeRepository:'group/app',issueProject:'group/app',knowledgeRepository:'group/knowledge',integrationBranch:'develop',releaseBranch:'main'};
async function project(t){const root=await fs.mkdtemp(path.join(os.tmpdir(),'devrelay-config-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));return root;}
test('v2 cannot silently deliver to the default main branch when configuration is missing or conflated',()=>{for(const config of [{...base,integrationBranch:undefined},{...base,releaseBranch:undefined},{...base,integrationBranch:'main'}]){assert.throws(()=>normalizeConfig(config),/explicit, distinct/);assert.throws(()=>branchPolicy(config,{default_branch:'main'}),/explicit, distinct/);}assert.equal(branchPolicy(base,{default_branch:'main'}).integration,'develop');});
test('legacy entry resolves to authoritative flow without even parsing a stale project mapping',async t=>{const root=await project(t);await fs.writeFile(path.join(root,'project.json'),'invalid legacy configuration');await fs.writeFile(path.join(root,'flow.json'),JSON.stringify(base));const config=await loadConfig(path.join(root,'project.json'));assert.equal(config.sourcePath,path.join(root,'flow.json'));assert.equal(branchPolicy(config,{default_branch:'main'}).integration,'develop');});
test('a conflicting legacy policy cannot override develop in authoritative flow',async t=>{const root=await project(t);await fs.writeFile(path.join(root,'flow.json'),JSON.stringify(base));await fs.writeFile(path.join(root,'workflow-policy.json'),JSON.stringify({integrationBranch:'main'}));await assert.rejects(loadConfig(path.join(root,'flow.json')),/conflicts with authoritative flow.json/);});
