import {validateCIAdapter} from './ci-adapter.mjs';
import {validateFlowPolicy,mainRelease} from './flow-policy.mjs';
import fs from 'node:fs/promises';
import { validateBranchName } from './branch-policy.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const serviceRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const defaultConfigPath = path.resolve(serviceRoot, 'project.json');

export async function loadServiceEnvironment() {
  try {
    const text = await fs.readFile(process.env.DEVRELAY_SECRETS_FILE ?? path.join(serviceRoot, '.env'), 'utf8');
    for (const line of text.split(/\r?\n/)) {
      const match = line.match(/^\s*(DEVRELAY_MCP_HTTP_TOKEN|DEVRELAY_GITLAB_ALLOWED_ORIGINS|DEVRELAY_INTEGRATION_KEY|DEVRELAY_PUBLIC_URL|DEVRELAY_DATA_DIR|DEVRELAY_ADMIN_TOKEN|DEVRELAY_LEGACY_TOKEN_ENABLED|DEVRELAY_TOKEN_AUTH_ENABLED|DEVRELAY_BUILD_ID|DEVRELAY_BUILD_COMMIT|DEVRELAY_BUILD_DIRTY|DEVRELAY_BUILD_DIGEST|DEVRELAY_DEPLOYED_AT)\s*=\s*(.*?)\s*$/);
      if (match && !process.env[match[1]]) process.env[match[1]] = match[2].replace(/^(["'])(.*)\1$/, '$2');
    }
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
}

export async function loadConfig(configPath = process.env.DEVRELAY_CONFIG ?? defaultConfigPath) {
  let absolutePath = path.resolve(configPath);
  // An upgraded project has one public authority: flow.json. Never load its legacy mapping instead.
  if (path.basename(absolutePath) === 'project.json') {
    const flowPath = path.join(path.dirname(absolutePath), 'flow.json');
    try { await fs.access(flowPath); absolutePath = flowPath; }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  const envFiles = process.env.DEVRELAY_SECRETS_FILE
    ? [path.resolve(process.env.DEVRELAY_SECRETS_FILE)]
    : [...new Set([path.join(path.dirname(absolutePath), '.env'), path.join(serviceRoot, '.env')])];
  for (const envFile of envFiles) {
    try {
      const envText = await fs.readFile(envFile, 'utf8');
      for (const line of envText.split(/\r?\n/)) {
        const match = line.match(/^\s*(GITLAB_TOKEN|GITLAB_API_TOKEN|DEVRELAY_MCP_HTTP_TOKEN|DEVRELAY_GITLAB_WEBHOOK_SECRET)\s*=\s*(.*?)\s*$/);
        if (match && !process.env[match[1]]) process.env[match[1]] = match[2].replace(/^(["'])(.*)\1$/, '$2');
      }
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  const raw = await fs.readFile(absolutePath, 'utf8');
  const input = JSON.parse(raw);
  try {
    const policy = JSON.parse(await fs.readFile(path.join(path.dirname(absolutePath), 'workflow-policy.json'), 'utf8'));
    const allowed = ['workflowVersion', 'testReviewers', 'integrationBranch', 'releaseBranch', 'autoMergeTesting', 'releaseVersion', 'deployment'];
    if (Object.keys(policy).some(key => !allowed.includes(key))) throw new Error('workflow-policy.json contains unsupported policy fields');
    if (path.basename(absolutePath) === 'flow.json') {
      for (const field of ['workflowVersion', 'integrationBranch', 'releaseBranch']) {
        if (policy[field] !== undefined && policy[field] !== input[field]) throw new Error('workflow-policy.json conflicts with authoritative flow.json: ' + field);
      }
    }
    Object.assign(input, policy);
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
  return normalizeConfig(input, { sourcePath: absolutePath });
}

export function normalizeConfig(input, { sourcePath = 'request' } = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('project config must be a JSON object');
  const config = structuredClone(input);
  delete config.sourcePath;

  if (config.schemaVersion !== 1) throw new Error('project config schemaVersion must be 1');
  if (!config.project?.name || !config.codeRepository || !config.issueProject || !config.knowledgeRepository) {
    throw new Error('project config must define project.name, codeRepository, issueProject, and knowledgeRepository');
  }

  const gitlabUrl = new URL(config.gitlabUrl);
  if (!['http:', 'https:'].includes(gitlabUrl.protocol)) throw new Error('gitlabUrl must use HTTP or HTTPS');
  if (gitlabUrl.username || gitlabUrl.password || gitlabUrl.search || gitlabUrl.hash) throw new Error('gitlabUrl must not contain credentials, a query or fragment');
  for (const field of ['codeRepository', 'issueProject', 'knowledgeRepository']) {
    let value = config[field];
    if (typeof value === 'string' && /^https?:\/\//i.test(value)) {
      const url = new URL(value);
      if (url.origin !== gitlabUrl.origin || url.username || url.password || url.search || url.hash) {
        throw new Error(`${field} URL must belong to the configured GitLab host and contain no credentials`);
      }
      const basePath = gitlabUrl.pathname.replace(/\/$/, '');
      if (basePath && !url.pathname.startsWith(`${basePath}/`)) throw new Error(`${field} must belong to the configured GitLab base path`);
      value = decodeURIComponent(url.pathname.slice(basePath.length)).replace(/^\/+|\/+$/g, '').replace(/\.git$/, '');
      config[field] = value;
    }
    if (typeof value !== 'string' || !value.includes('/') || /[\s?#\\:]/.test(value) || value.split('/').some(part => !part || part === '.' || part === '..')) {
      throw new Error(`${field} must be a GitLab repository URL or namespace/project path`);
    }
    if (value.endsWith('.git')) throw new Error(`${field} must not end in .git`);
  }
  if (config.knowledgePath && (config.knowledgePath.includes('\\') || config.knowledgePath.split('/').some(part => part === '..' || part === '.'))) {
    throw new Error('knowledgePath must be a relative repository path without traversal segments');
  }
  if (config.knowledgeReadPaths !== undefined && (!Array.isArray(config.knowledgeReadPaths) || config.knowledgeReadPaths.length > 20 || config.knowledgeReadPaths.some(root => typeof root !== 'string' || !root || /[\\:#?\u0000-\u001f]/.test(root) || root.split('/').some(p => !p || p === '.' || p === '..') || /(^|\/)(tasks|archive|drafts|proposals)(\/|$)/i.test(root)))) {
    throw new Error('knowledgeReadPaths must contain at most 20 explicit repository-relative knowledge roots');
  }
  if (config.knowledgeRef && !/^[\w./-]+$/.test(config.knowledgeRef)) throw new Error('knowledgeRef contains unsupported characters');
  const knownFields = ['issue_open', 'triaged', 'requirements', 'developer', 'expected_completion_date', 'acceptance_criteria', 'test_owner', 'test_environment'];
  if (config.requiredIssueFields && (!Array.isArray(config.requiredIssueFields) || config.requiredIssueFields.some(field => !knownFields.includes(field)))) {
    throw new Error(`requiredIssueFields must be an array of: ${knownFields.join(', ')}`);
  }
  for (const field of ['requireArtifactManifest', 'requireTestReport', 'requireDesignApproval', 'requireSelfTestRecord','requireIssueCases']) {
    if (config[field] !== undefined && typeof config[field] !== 'boolean') throw new Error(`${field} must be a JSON boolean`);
  }
  if (config.projectManagers !== undefined && (!Array.isArray(config.projectManagers) || config.projectManagers.some(name => typeof name !== 'string' || !/^[a-zA-Z0-9_.-]+$/.test(name)))) {
    throw new Error('projectManagers must be an array of GitLab usernames');
  }
  if (config.testDispatchMode !== undefined && config.testDispatchMode !== 'skip') {
    throw new Error('Only testDispatchMode=skip is supported in this version; dispatch approval cannot be silently bypassed');
  }

  if (config.workflowVersion !== undefined && ![1, 2].includes(config.workflowVersion)) throw new Error('workflowVersion must be 1 or 2');
  if (config.testReviewers !== undefined && (!Array.isArray(config.testReviewers) || config.testReviewers.some(name => typeof name !== 'string' || !/^[a-zA-Z0-9_.-]+$/.test(name)))) throw new Error('testReviewers must contain GitLab usernames');
  for (const field of ['integrationBranch','releaseBranch']) if (config[field] !== undefined && !validateBranchName(config[field])) throw new Error('Invalid '+field);
  validateFlowPolicy(config);
  if(config.workflowVersion === 2 && (!config.integrationBranch || !config.releaseBranch || (mainRelease(config)?config.integrationBranch!==config.releaseBranch:config.integrationBranch===config.releaseBranch))) throw new Error('Workflow v2 requires explicit, distinct integrationBranch and releaseBranch in branch-promotion; gitlab-release explicitly uses the same main branch');
  if(config.autoMergeTesting !== undefined && typeof config.autoMergeTesting !== 'boolean') throw new Error('autoMergeTesting must be boolean');
  if(config.autoMergeTesting && (!config.integrationBranch || !config.releaseBranch || config.integrationBranch===config.releaseBranch)) throw new Error('Automatic merge requires separate test and release branches');
  if(config.releaseVersion && (!/^\d+\.\d+\.\d+$/.test(config.releaseVersion.initial??'0.1.0') || !['patch','minor','major'].includes(config.releaseVersion.bump??'patch'))) throw new Error('Invalid releaseVersion policy');
  validateCIAdapter(config);
  return Object.freeze({
    ...config,
    gitlabUrl: gitlabUrl.toString().replace(/\/$/, ''),
    knowledgeRef: config.knowledgeRef ?? null,
    knowledgePath: (config.knowledgePath ?? '').replace(/^\/+|\/+$/g, ''),
    knowledgeReadPaths: [...new Set(config.knowledgeReadPaths ?? [])],
    requiredIssueFields: config.requiredIssueFields ?? [
      'issue_open', 'triaged', 'requirements', 'developer', 'expected_completion_date', 'acceptance_criteria', 'test_owner', 'test_environment'
    ],
    requireArtifactManifest: config.requireArtifactManifest ?? true,
    requireTestReport: config.requireTestReport ?? true,
    requireDesignApproval: config.requireDesignApproval ?? true,
    requireSelfTestRecord: config.requireSelfTestRecord ?? true,
    projectManagers: config.projectManagers ?? [],
    testDispatchMode: config.testDispatchMode ?? 'skip',
    sourcePath
  });
}

export function getGitLabToken() {
  return process.env.GITLAB_TOKEN || process.env.GITLAB_API_TOKEN || '';
}
