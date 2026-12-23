import { makeIterativeServer } from './iterative-server.mjs';
import {serviceVersion} from './version.mjs';
import {knowledgeStandards} from './flow-policy.mjs';
import { McpServer } from '@modelcontextprotocol/server';
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import { z } from 'zod';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import { loadConfig, getGitLabToken, loadServiceEnvironment } from './config.mjs';
import { createHttpApp } from './http.mjs';
import { AccessTokens } from './access-tokens.mjs';
import { Devices } from './devices.mjs';
import { WebhookIntegrations } from './integrations.mjs';
import { GitLabClient } from './gitlab.mjs';
import { createTestHandoff } from './handoff.mjs';
import { checkDevelopmentGate, proposeTaskPlan } from './planning.mjs';
import { recordSelfTest } from './completion.mjs';
import { parseMRAssociations, formatMRAssociations, replaceMRAssociations } from './associations.mjs';
import { checkMRReview, requireMRReview } from './review.mjs';
import { issueProgress, createIssueDelivery } from './delivery.mjs';
import {
  buildKnowledgeDocument,
  checkIssueReadiness,
  createKnowledgePath,
  createProposalBranch,
  limitMarkdown
} from './workflow.mjs';

const output = value => ({ content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) }] });
const registerTool = (server, name, description, inputSchema, fn, readOnlyHint = false) => {
  server.registerTool(name, {
    description,
    inputSchema,
    annotations: { readOnlyHint, destructiveHint: false, idempotentHint: false, openWorldHint: true }
  }, async input => {
    try {
      return output(await fn(input));
    } catch (error) {
      return { ...output({ error: error.message }), isError: true };
    }
  });
};

export function makeServer(config, gitlab = new GitLabClient({ baseUrl: config.gitlabUrl, token: getGitLabToken() }), { configureWebhook } = {}) {
  if (config.workflowVersion === 2) return makeIterativeServer(config, gitlab);
  const server = new McpServer({ name: 'devrelay', version: serviceVersion });

  if (configureWebhook) registerTool(server, 'devrelay_configure_webhook', 'Preview or register this project pipeline webhook. Only encrypted callback credentials are persisted; the callback reads the project mapping from its committed .devrelay/project.json.', z.object({ preview: z.boolean().default(true) }), configureWebhook);

  server.registerResource('project-config', 'devrelay://project', {
    description: 'The repository, issue project and reviewed knowledge source for this project.',
    mimeType: 'application/json'
  }, async uri => ({ contents: [{ uri: uri.href, mimeType: 'application/json', text: JSON.stringify({
    project: config.project,
    codeRepository: config.codeRepository,
    issueProject: config.issueProject,
    knowledgeRepository: config.knowledgeRepository,
    knowledgePath: config.knowledgePath,
    knowledgeRef: config.knowledgeRef
  }, null, 2) }] }));

  server.registerPrompt('start-development', {
    description: 'Prepare an issue-backed development task by loading its requirements, checking readiness and reading approved project knowledge.',
    argsSchema: { issueIid: z.string().describe('GitLab issue IID') }
  }, async ({ issueIid }) => ({ messages: [{
    role: 'user',
    content: { type: 'text', text: `For issue #${issueIid}, preserve all checks in devrelay_check_issue_readiness. Refresh and read the latest approved project knowledge and mandatory knowledgeStandards; exclude task history and never turn unconfirmed implementation deviations into business rules. Use the requirement document and current user prompt to draft a test intake and design via devrelay_prepare_task_plan. Test dispatch is explicitly skipped. Before implementation call devrelay_check_development_gate with the current user prompt. Wait for the configured project manager to merge the design MR; issue readiness alone is not development approval. Record the approved design reference in the code MR. Complete self-tests and evaluate knowledge/Skill changes before code review. Never merge on behalf of the manager.` }
  }] }));

  registerTool(server, 'devrelay_project_context', 'Read the configured code repository, issue project, and approved knowledge source. Knowledge is loaded only from the configured branch, which must be updated through a reviewed GitLab merge request.', z.object({}), async () => {
    const [code, issueProject, knowledge] = await Promise.all([
      gitlab.project(config.codeRepository),
      gitlab.project(config.issueProject),
      gitlab.project(config.knowledgeRepository)
    ]);
    return {
      project: config.project,
      knowledgeStandards,
      codeRepository: { path: code.path_with_namespace, url: code.web_url, defaultBranch: code.default_branch },
      issueProject: { path: issueProject.path_with_namespace, url: issueProject.web_url },
      knowledgeRepository: { path: knowledge.path_with_namespace, url: knowledge.web_url, approvedRef: config.knowledgeRef ?? knowledge.default_branch, pathPrefix: config.knowledgePath, defaultBranch: knowledge.default_branch },
      workflow: { requireDesignApproval: config.requireDesignApproval !== false, projectManagers: config.projectManagers ?? [], testDispatch: config.testDispatchMode ?? 'skip' }
    };
  }, true);

  registerTool(server, 'devrelay_find_issues', 'Search the configured GitLab issue project for an existing matching issue before development.', z.object({
    query: z.string().min(2).max(200).describe('Short requirement keywords'),
    state: z.enum(['opened', 'closed', 'all']).default('opened')
  }), async ({ query, state }) => {
    const { project, issues } = await gitlab.listIssues(config.issueProject, query, state);
    return {
      project: project.web_url,
      count: issues.length,
      issues: issues.map(issue => ({ iid: issue.iid, title: issue.title, state: issue.state, url: issue.web_url, assignees: issue.assignees?.map(x => x.username) ?? [], dueDate: issue.due_date }))
    };
  }, true);

  registerTool(server, 'devrelay_check_issue_readiness', 'Load a GitLab issue and check whether the development and test planning fields are present.', z.object({
    issueIid: z.number().int().positive()
  }), async ({ issueIid }) => {
    const { project, issue } = await gitlab.getIssue(config.issueProject, issueIid);
    return {
      project: project.path_with_namespace,
      issue: { iid: issue.iid, title: issue.title, url: issue.web_url, state: issue.state, description: issue.description, labels: issue.labels },
      readiness: checkIssueReadiness(issue, config.requiredIssueFields)
    };
  }, true);

  registerTool(server, 'devrelay_create_issue_draft', 'Create a clearly labeled GitLab issue draft from requirements. Drafts do not pass the readiness gate until a developer, test owner, target date, acceptance criteria and test environment are supplied.', z.object({
    title: z.string().min(8).max(255),
    description: z.string().min(80).max(20_000),
    expectedCompletionDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    developerUsername: z.string().min(2).max(100)
  }), async ({ title, description, expectedCompletionDate, developerUsername }) => {
    const developer = await gitlab.findUser(config.issueProject, developerUsername);
    if (!developer) throw new Error(`Developer @${developerUsername} was not found in the issue project.`);
    const { project, issue } = await gitlab.createIssue(config.issueProject, {
      title,
      description,
      dueDate: expectedCompletionDate,
      labels: ['ai-draft', 'needs-triage'],
      assigneeId: developer.id
    });
    return { issue: { iid: issue.iid, title: issue.title, url: issue.web_url, state: issue.state }, project: project.path_with_namespace, readiness: checkIssueReadiness(issue, config.requiredIssueFields), nextStep: 'Have product and test confirm the draft fields, then remove ai-draft and needs-triage before development.' };
  });

  registerTool(server, 'devrelay_prepare_task_plan', 'Generate a test intake and submit the AI-authored design as one task-document MR in the knowledge repository. This does not authorize implementation; the configured project manager must merge it first.', z.object({
    issueIid: z.number().int().positive(),
    userPrompt: z.string().min(10).max(20_000),
    developerUsername: z.string().min(2).max(100),
    expectedCompletionDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    difficulty: z.enum(['low', 'medium', 'high']),
    difficultyReason: z.string().min(10).max(2000),
    testFocus: z.string().min(20).max(10_000),
    designMarkdown: z.string().min(100).max(40_000).describe('AI-authored design: scope, approach, affected files, API/data compatibility, validation and risks')
  }), input => proposeTaskPlan(config, gitlab, input));

  registerTool(server, 'devrelay_check_development_gate', 'Check existing issue readiness plus version-bound design approval. Only a matching merge by a configured project manager authorizes development. Returns approved task documents separately from reusable knowledge.', z.object({
    issueIid: z.number().int().positive(),
    userPrompt: z.string().min(10).max(20_000).describe('Current user request; changes require design review again')
  }), input => checkDevelopmentGate(config, gitlab, input), true);

  registerTool(server, 'devrelay_record_self_test', 'After approved development and actual self-tests, store a SHA-bound self-test record and knowledge/Skill assessment in the task folder as a separate document MR. This is not human testing approval.', z.object({
    issueIid: z.number().int().positive(),
    userPrompt: z.string().min(10).max(20_000),
    codeCommitSha: z.string().regex(/^[a-f0-9]{40}([a-f0-9]{24})?$/i),
    tests: z.array(z.object({ command: z.string().min(3).max(1000), passed: z.number().int().positive(), failed: z.literal(0) })).min(1).max(20),
    summary: z.string().min(40).max(20_000),
    knowledgeMergeRequestIids: z.array(z.number().int().positive()).max(20).default([]),
    knowledgeAssessment: z.string().max(5000).default(''),
    acceptanceCriteria: z.array(z.string().regex(/^AC-[1-9]\d*$/)).max(100).default([])
  }), input => recordSelfTest(config, gitlab, input));

  registerTool(server, 'devrelay_check_merge_request', 'Validate every per-issue design, self-test SHA and acceptance scope. A single unready linked issue blocks the whole MR.', z.object({ mergeRequestIid: z.number().int().positive() }), async ({ mergeRequestIid }) => {
    const mr = await gitlab.mergeRequest(config.codeRepository, mergeRequestIid);
    return checkMRReview(config, gitlab, mr);
  }, true);

  registerTool(server, 'devrelay_set_mr_associations', 'Set the explicit per-issue association block on an open MR without changing human notes. All issue gates must pass; updating associations triggers a fresh MR pipeline.', z.object({
    mergeRequestIid: z.number().int().positive(), expectedCodeCommitSha: z.string().regex(/^[a-f0-9]{40}([a-f0-9]{24})?$/i),
    issues: z.array(z.object({
      issueProject: z.string().min(3), issueIid: z.number().int().positive(), scope: z.string().min(5).max(4000),
      acceptanceCriteria: z.array(z.string().regex(/^AC-[1-9]\d*$/)).min(1).max(100),
      designReference: z.string().min(10), completionReference: z.string().min(10)
    })).min(1).max(50)
  }), async ({ mergeRequestIid, expectedCodeCommitSha, issues }) => {
    const mr = await gitlab.mergeRequest(config.codeRepository, mergeRequestIid);
    if (mr.state !== 'opened' || mr.sha !== expectedCodeCommitSha) throw new Error('MR is not open at the expected code SHA');
    const description = replaceMRAssociations(mr.description ?? '', formatMRAssociations(config, issues));
    await requireMRReview(config, gitlab, { ...mr, description });
    const fresh = await gitlab.mergeRequest(config.codeRepository, mergeRequestIid);
    if (fresh.sha !== expectedCodeCommitSha || fresh.description !== mr.description) throw new Error('MR changed while links were being validated; retry');
    if (description === mr.description) return { updated: false, issues: parseMRAssociations(config, mr).entries };
    await gitlab.updateMergeRequestDescription(config.codeRepository, mergeRequestIid, description);
    const project = await gitlab.project(config.codeRepository);
    const pipeline = await gitlab.request('POST', gitlab.projectPath(project, `/merge_requests/${mergeRequestIid}/pipelines`));
    return { updated: true, pipeline: pipeline.web_url, issues: parseMRAssociations(config, { description }).entries };
  });

  registerTool(server, 'devrelay_issue_progress', 'Discover all linked MRs and report claimed acceptance coverage and pending changes. This never marks an issue completed.', z.object({ issueIid: z.number().int().positive() }), async ({ issueIid }) => {
    const progress = await issueProgress(config, gitlab, issueIid);
    return { ...progress, issue: { iid: progress.issue.iid, url: progress.issue.web_url }, changes: progress.changes.map(({ mr, entry }) => ({ mergeRequestIid: mr.iid, state: mr.state, url: mr.web_url, ...entry })) };
  }, true);

  registerTool(server, 'devrelay_create_issue_delivery', 'Freeze a formal issue test delivery from all its merged MRs. Requires complete AC coverage, no open related MR, CI-reviewed associations, and one final target-branch build containing every merge. Never declares human acceptance.', z.object({
    issueIid: z.number().int().positive(), deliveryId: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/),
    mergeRequestIids: z.array(z.number().int().positive()).min(1).max(100),
    finalCommitSha: z.string().regex(/^[a-f0-9]{40}([a-f0-9]{24})?$/i), preview: z.boolean().default(true)
  }), input => createIssueDelivery(config, gitlab, input));

  registerTool(server, 'devrelay_load_project_knowledge', 'Load approved Markdown knowledge from the configured GitLab branch. Task-specific designs and test intake files are excluded.', z.object({
    query: z.string().max(200).optional().default(''),
    maxFiles: z.number().int().min(1).max(20).default(10)
  }), async ({ query, maxFiles }) => {
    const project = await gitlab.project(config.knowledgeRepository, true);
    if (project.empty_repo || (!project.default_branch && !config.knowledgeRef)) {
      return { repository: project.web_url, ref: null, commitSha: null, files: [], knowledgeStandards, repositoryEmpty: true, note: 'The knowledge repository has no default branch yet. Initialize a README in GitLab, then submit knowledge through a review MR.' };
    }
    const approvedRef = config.knowledgeRef ?? project.default_branch;
    const branch = await gitlab.branch(config.knowledgeRepository, approvedRef);
    const pinnedRef = branch.commit.id;
    const { entries } = await gitlab.listKnowledge(config.knowledgeRepository, pinnedRef, config.knowledgePath);
    const files = entries.filter(entry => entry.type === 'blob' && /\.(md|mdx)$/i.test(entry.path) && !/(^|\/)(archive|drafts|proposals|tasks)\//i.test(entry.path));
    const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
    const ranked = files.map(file => ({ file, score: terms.reduce((score, term) => score + (file.path.toLowerCase().includes(term) ? 2 : 0), 0) }))
      .sort((a, b) => b.score - a.score || a.file.path.localeCompare(b.file.path)).slice(0, maxFiles);
    const documents = await Promise.all(ranked.map(async ({ file }) => ({
      path: file.path,
      content: limitMarkdown(await gitlab.getRawFile(config.knowledgeRepository, file.path, pinnedRef))
    })));
    return {
      repository: project.web_url,
      ref: approvedRef,
      commitSha: pinnedRef,
      files: documents,
      knowledgeStandards,
      inventory: files.map(file => file.path),
      omittedFiles: files.filter(file => !documents.some(doc => doc.path === file.path)).map(file => file.path),
      selection: 'Path keyword ranking. Inspect inventory and request specific omitted files when needed; this is not semantic search.',
      note: 'Only content on the configured knowledge branch is loaded. Enforce human review with GitLab protected-branch settings and reviewer permissions; this MCP never merges proposals.'
    };
  }, true);

  registerTool(server, 'devrelay_read_knowledge_file', 'Read one complete knowledge or Skill file at a pinned commit. The commit must still be the head of the configured approved branch; refresh the knowledge inventory if it has moved.', z.object({
    filePath: z.string().min(1).max(500),
    commitSha: z.string().regex(/^[a-f0-9]{40}([a-f0-9]{24})?$/i)
  }), async ({ filePath, commitSha }) => {
    if (filePath.includes('\\') || filePath.startsWith('/') || filePath.split('/').some(part => part === '.' || part === '..')) {
      throw new Error('Knowledge file path must be a relative path without traversal segments.');
    }
    const prefix = config.knowledgePath ? `${config.knowledgePath}/` : '';
    if (!filePath.startsWith(prefix) || !/\.(md|mdx)$/i.test(filePath) || /(^|\/)(archive|drafts|proposals|tasks)\//i.test(filePath)) {
      throw new Error('This file is outside the configured active Markdown knowledge scope.');
    }
    const project = await gitlab.project(config.knowledgeRepository);
    const ref = config.knowledgeRef ?? project.default_branch;
    const branch = await gitlab.branch(config.knowledgeRepository, ref);
    if (branch.commit.id !== commitSha) throw new Error('Knowledge branch has moved. Reload the project knowledge inventory before reading this file.');
    const content = await gitlab.getRawFile(config.knowledgeRepository, filePath, commitSha);
    if (content.length > 150_000) throw new Error('Knowledge file is too large; split it into smaller focused references.');
    return { repository: project.web_url, path: filePath, commitSha, content, knowledgeStandards };
  }, true);

  registerTool(server, 'devrelay_propose_knowledge_change', 'Apply mandatory knowledgeStandards: describe confirmed current state only, exclude AI edit history and temporary phases, replace obsolete decisions in place, never turn unconfirmed implementation deviations into business rules. Open a GitLab merge request for a reusable skill, project constraint or knowledge document. The proposal remains inactive until a human reviews and merges it.', z.object({
    issueIid: z.number().int().positive(),
    kind: z.enum(['skill', 'constraint', 'knowledge']),
    title: z.string().min(5).max(180),
    appliesTo: z.string().min(5).max(500),
    evidence: z.string().min(10).max(2000),
    verification: z.string().min(10).max(2000).describe('How the reviewer can validate this knowledge or skill'),
    targetPath: z.string().min(1).max(500).optional().describe('For updating an existing document: its full repository-relative path under the configured knowledgePath'),
    content: z.string().min(40).max(30_000)
  }), async ({ issueIid, kind, title, appliesTo, evidence, verification, targetPath, content }) => {
    const { project: issueProject, issue } = await gitlab.getIssue(config.issueProject, issueIid);
    const readiness = checkIssueReadiness(issue, config.requiredIssueFields);
    if (issue.state !== 'opened') throw new Error(`Issue #${issue.iid} is ${issue.state}; only an open issue can source a knowledge proposal.`);
    const knowledgeProject = await gitlab.project(config.knowledgeRepository, true);
    if (knowledgeProject.empty_repo || !knowledgeProject.default_branch) {
      throw new Error('The knowledge repository is empty. Initialize its default branch in GitLab, then retry. No content has been written.');
    }
    const targetBranch = knowledgeProject.default_branch;
    const filename = createKnowledgePath({ kind, title, issueIid });
    const filePath = targetPath ?? [config.knowledgePath, filename].filter(Boolean).join('/');
    const prefix = config.knowledgePath ? `${config.knowledgePath}/` : '';
    if (!filePath.startsWith(prefix) || filePath.startsWith('/') || filePath.includes('\\') || filePath.split('/').some(part => part === '.' || part === '..') || /(^|\/)tasks\//i.test(filePath) || !/\.md$/i.test(filePath)) {
      throw new Error('targetPath must be a Markdown path inside the configured knowledgePath.');
    }
    const document = buildKnowledgeDocument({ kind, title, appliesTo, evidence, verification, issueUrl: issue.web_url, content });
    let sourceBranch = createProposalBranch({ kind, title, issueIid, content: `${filePath}:${document}` });

    const existing = await gitlab.mergeRequestsByBranch(config.knowledgeRepository, sourceBranch);
    const openMr = existing.find(item => item.state === 'opened');
    if (openMr) return { mergeRequest: openMr.web_url, title: openMr.title, sourceBranch, filePath, reviewRequired: true, activated: false, reused: true };
    const mergedMr = existing.find(item => item.state === 'merged');
    if (mergedMr) return { mergeRequest: mergedMr.web_url, sourceBranch, filePath, reviewRequired: false, activated: true, reused: true };
    if (existing.length) sourceBranch = `${sourceBranch}-retry-${Date.now()}`;

    let action = 'create';
    try {
      const current = await gitlab.getRawFile(config.knowledgeRepository, filePath, targetBranch);
      if (current === document) return { unchanged: true, filePath, reviewRequired: false, message: 'This exact document is already on the default branch.' };
      action = 'update';
    } catch (error) {
      if (error.status !== 404) throw error;
    }
    let alreadyCommitted = false;
    try {
      await gitlab.branch(config.knowledgeRepository, sourceBranch);
      const committed = await gitlab.getRawFile(config.knowledgeRepository, filePath, sourceBranch);
      if (committed !== document) throw new Error('An existing candidate branch has unexpected content; inspect it before retrying.');
      alreadyCommitted = true;
    } catch (error) {
      if (error.status !== 404) throw error;
    }
    if (!alreadyCommitted) {
      await gitlab.commitFiles(config.knowledgeRepository, {
        branch: sourceBranch,
        startBranch: targetBranch,
        commitMessage: `docs: propose ${kind} - ${title}`,
        actions: [{ action, file_path: filePath, content: document }]
      });
    }

    const mr = await gitlab.createMergeRequest(config.knowledgeRepository, {
      sourceBranch,
      targetBranch,
      title: `docs: propose ${kind} - ${title}`,
      description: [
        `Knowledge proposal from ${issueProject.path_with_namespace} issue #${issue.iid}: ${issue.title}.`,
        '',
        `- Source issue: ${issue.web_url}`,
        `- Applies to: ${appliesTo}`,
        `- Evidence: ${evidence}`,
        `- Issue readiness: ${readiness.ready ? 'ready' : `incomplete (${readiness.missing.join(', ')})`}`,
        '- This proposal is excluded from development context until the MR is merged.'
      ].join('\n'),
      labels: ['ai-knowledge-candidate', `knowledge::${kind}`]
    });
    return { mergeRequest: mr.web_url, title: mr.title, sourceBranch, filePath, reviewRequired: true, activeBeforeMerge: false };
  });

  registerTool(server, 'devrelay_inspect_pipeline', 'Read GitLab pipeline status, jobs, test report and merged requests for an exact commit SHA.', z.object({
    commitSha: z.string().regex(/^[0-9a-f]{7,64}$/i)
  }), async ({ commitSha }) => {
    const [pipelines, mergeRequests] = await Promise.all([
      gitlab.listPipelines(config.codeRepository, commitSha),
      gitlab.mergedRequestsForSha(config.codeRepository, commitSha)
    ]);
    if (!pipelines.length) return { commitSha, found: false, message: 'No GitLab pipeline exists for this SHA.' };
    const details = await gitlab.pipelineDetails(config.codeRepository, pipelines[0].id);
    return { commitSha, pipeline: details.pipeline, jobs: details.jobs, testReport: details.testReport, mergedRequests };
  }, true);

  registerTool(server, 'devrelay_create_test_handoff', 'Record one MR contribution to one issue, with shared build evidence. This is a partial change record; use devrelay_create_issue_delivery for a formal aggregate delivery.', z.object({
    issueIid: z.number().int().positive(),
    mergedCommitSha: z.string().regex(/^[a-f0-9]{40}([a-f0-9]{24})?$/i),
    mergeRequestIid: z.number().int().positive().optional(),
    preview: z.boolean().default(true)
  }), input => createTestHandoff(config, gitlab, input));

  return server;
}

async function runStdio() {
  const config = await loadConfig();
  const server = makeServer(config);
  await server.connect(new StdioServerTransport());
}

async function runHttp() {
  await loadServiceEnvironment();
  const host = process.env.DEVRELAY_MCP_HOST ?? '127.0.0.1';
  const port = Number(process.env.DEVRELAY_MCP_PORT ?? 8787);
  const bearerToken = process.env.DEVRELAY_MCP_HTTP_TOKEN ?? '';
  const allowedOrigins = (process.env.DEVRELAY_GITLAB_ALLOWED_ORIGINS ?? '').split(',').map(value => value.trim()).filter(Boolean).map(value => new URL(value).origin);
  const integrations = process.env.DEVRELAY_INTEGRATION_KEY ? new WebhookIntegrations({
    directory: process.env.DEVRELAY_DATA_DIR ?? path.resolve('data'),
    encryptionKey: process.env.DEVRELAY_INTEGRATION_KEY,
    publicUrl: process.env.DEVRELAY_PUBLIC_URL,
    allowedOrigins,
    gitlabFactory: options => new GitLabClient(options)
  }) : undefined;
  const accessTokens = new AccessTokens({ directory: process.env.DEVRELAY_DATA_DIR ?? path.resolve('data') });
  const devices = new Devices({ directory: process.env.DEVRELAY_DATA_DIR ?? path.resolve('data') });
  const adminToken = process.env.DEVRELAY_ADMIN_TOKEN || undefined;
  const legacyToken = process.env.DEVRELAY_LEGACY_TOKEN_ENABLED === 'false' ? undefined : bearerToken;
  const app = createHttpApp({ host, bearerToken: legacyToken, allowedOrigins, makeServer, integrations, accessTokens, devices, adminToken, tokenAuthEnabled: process.env.DEVRELAY_TOKEN_AUTH_ENABLED === 'true' });
  const listener = app.listen(port, host, () => console.error(`DevRelay MCP listening on http://${host}:${listener.address().port}/mcp`));
  listener.on('error', error => { console.error(`HTTP listener failed: ${error.message}`); process.exitCode = 1; });
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const mode = process.argv.includes('--http') ? 'http' : (process.env.DEVRELAY_TRANSPORT ?? 'stdio');
  (mode === 'http' ? runHttp() : runStdio()).catch(error => {
    console.error(`DevRelay MCP failed to start: ${error.message}`);
    process.exitCode = 1;
  });
}
