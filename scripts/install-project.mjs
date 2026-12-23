import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

if(process.argv.includes('--full-flow')){
 const args=process.argv.slice(2);const value=n=>args[args.indexOf(n)+1];if(!args.includes('--project-root')||!args.includes('--settings'))throw new Error('Use --full-flow --project-root <project> --settings <public-settings.json> [--apply]');
 const{onboardProject}=await import('./onboard-project.mjs');const root=path.resolve(value('--project-root'));const {resolveKnowledgeTemplates}=await import('./knowledge-templates.mjs');const settings=await resolveKnowledgeTemplates(JSON.parse(await fs.readFile(path.resolve(value('--settings')),'utf8')),{projectRoot:root});const applied=args.includes('--apply');console.log(JSON.stringify(await onboardProject({projectRoot:root,settings,apply:applied}),null,2));
 if(args.includes('--cloud')){process.env.DEVRELAY_SECRETS_FILE=process.env.DEVRELAY_SECRETS_FILE??path.join(root,'.devrelay','.env');const{loadConfig,getGitLabToken}=await import('../src/config.mjs');const{GitLabClient}=await import('../src/gitlab.mjs');const{provisionProject}=await import('./provision-gitlab.mjs');const config=applied?await loadConfig(path.join(root,'.devrelay','flow.json')):(await import('../src/config.mjs')).normalizeConfig(settings);console.log(JSON.stringify(await provisionProject(config,new GitLabClient({baseUrl:config.gitlabUrl,token:getGitLabToken()}),{apply:applied}),null,2));}
 process.exit(0);
}
const serviceRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const option = name => args[args.indexOf(name) + 1];
if (!args.includes('--project-root')) {
  console.error('Usage: node scripts/install-project.mjs --project-root <absolute code checkout> [--config <project.json>] [--apply]');
  process.exit(1);
}
const projectRoot = path.resolve(option('--project-root'));
if (!(await fs.stat(projectRoot)).isDirectory()) throw new Error('Project root must be an existing directory.');
const configPath = args.includes('--config') ? path.resolve(option('--config')) : path.join(serviceRoot, 'project.json');
const config = await fs.readFile(configPath, 'utf8');
JSON.parse(config);
const serverUrl = args.includes('--server-url') ? new URL(option('--server-url')).href : null;

const writes = [
  ['.devrelay/project.json', config],
  ['.devrelay/knowledge-rules.md', await fs.readFile(path.join(serviceRoot, 'templates/knowledge-rules.md'), 'utf8')],
  ['.devrelay/AI-ENTRY.md', await fs.readFile(path.join(serviceRoot, 'examples/AI-ENTRY.md'), 'utf8')],
  ['.devrelay/.gitignore', await fs.readFile(path.join(serviceRoot, 'examples/project.gitignore'), 'utf8')],
  ['.devrelay/.env.example', '# Private file .env is ignored by Git. Never commit a real token.\nGITLAB_TOKEN=\n# Shared MCP requests device authorization automatically.\n']
];
if (serverUrl) writes.push(['.devrelay/remote-client.mjs', await fs.readFile(path.join(serviceRoot, 'scripts/remote-client.mjs'), 'utf8')]);

async function readOptional(filename) {
  try { return await fs.readFile(filename, 'utf8'); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}

for (const [relativePath] of writes) {
  const target = path.join(projectRoot, relativePath);
  if (await readOptional(target) !== null) throw new Error(`Refusing to overwrite existing project file: ${target}`);
}

const agentsPath = path.join(projectRoot, 'AGENTS.md');
const existingAgents = await readOptional(agentsPath) ?? '';
const marker = '## DevRelay 研发流程';
if (!existingAgents.includes(marker)) {
  writes.push(['AGENTS.md', `${existingAgents.trimEnd()}\n\n${await fs.readFile(path.join(serviceRoot, 'examples/AGENTS-APPEND.md'), 'utf8')}`]);
}
const codexPath = path.join(projectRoot, '.codex/config.toml');
const existingCodex = await readOptional(codexPath) ?? '';
if (!/\[mcp_servers\.devrelay(?:\]|\.)/.test(existingCodex)) {
  const normalized = filename => filename.replaceAll('\\', '/');
  const registration = [
    '', '# DevRelay MCP', '[mcp_servers.devrelay]',
    `command = ${JSON.stringify(normalized(process.execPath))}`,
    `args = ${JSON.stringify(serverUrl ? [normalized(path.join(projectRoot, '.devrelay/remote-client.mjs')), '--config', normalized(path.join(projectRoot, '.devrelay/project.json')), '--url', serverUrl] : [normalized(path.join(serviceRoot, 'src/server.mjs'))])}`,
    'startup_timeout_sec = 20', 'tool_timeout_sec = 120',
    ...(serverUrl ? [] : ['[mcp_servers.devrelay.env]', `DEVRELAY_CONFIG = ${JSON.stringify(normalized(path.join(projectRoot, '.devrelay/project.json')))}`]), ''
  ].join('\n');
  writes.push(['.codex/config.toml', `${existingCodex.trimEnd()}\n${registration}`]);
}

for (const [relativePath, content] of writes) {
  console.log(`${args.includes('--apply') ? 'WRITE' : 'PREVIEW'} ${path.join(projectRoot, relativePath)}`);
  if (args.includes('--apply')) {
    await fs.mkdir(path.dirname(path.join(projectRoot, relativePath)), { recursive: true });
    await fs.writeFile(path.join(projectRoot, relativePath), content, 'utf8');
  }
}
console.log(args.includes('--apply') ? 'Installed. Configure the private token, then start a new AI session.' : 'Dry run only. Add --apply to install. Existing project settings are appended, never replaced.');
