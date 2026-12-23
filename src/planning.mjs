import {issueBranch,issueTitle,refreshReviewTitle} from './work-names.mjs';
import { createHash } from 'node:crypto';
import { checkIssueReadiness } from './workflow.mjs';

export const sha256 = value => createHash('sha256').update(value).digest('hex');
const json = value => `${JSON.stringify(value, null, 2)}\n`;
export const planMarker = (config, iid) => `DevRelay-Plan: ${config.issueProject}#${iid}`;
export const taskPath = (config, iid) => [config.knowledgePath, 'tasks', `issue-${iid}`].filter(Boolean).join('/');

export function issueFingerprint(issue) {
  return sha256(JSON.stringify({
    iid: issue.iid,
    title: issue.title,
    description: issue.description ?? '',
    assignees: (issue.assignees ?? []).map(user => user.id ?? user.username).sort(),
    dueDate: issue.due_date ?? null
  }));
}

function managers(config) {
  if (!config.projectManagers?.length) throw new Error('Configure projectManagers before submitting a design for review');
  if ((config.testDispatchMode ?? 'skip') !== 'skip') throw new Error('Test dispatch is not implemented; only explicit skip mode is supported');
}

function assertNoCredentials(text, token) {
  if ((token?.length >= 16 && text.includes(token)) || /(?:glpat-|glft-|sk-proj-)[a-zA-Z0-9_.-]{10,}/.test(text)) {
    throw new Error('Planning content appears to contain a credential; remove it before storing documents');
  }
}

export function buildPlan(config, issue, input) {
  if (!(issue.assignees ?? []).some(user => user.username === input.developerUsername)) {
    throw new Error('The developer GitLab account must be an assigned developer on the issue');
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.expectedCompletionDate) ||
      new Date(input.expectedCompletionDate).toISOString().slice(0, 10) !== input.expectedCompletionDate) {
    throw new Error('expectedCompletionDate must be a valid YYYY-MM-DD date');
  }
  if (issue.due_date && issue.due_date !== input.expectedCompletionDate) throw new Error('The test intake date must match the issue due date');
  const intake = [
    '# 开发前测试准备单', '',
    `- 议题：${issue.web_url}`, `- 代码仓：${config.codeRepository}`,
    `- 修改代码的 GitLab 账号：@${input.developerUsername}`,
    `- 预计完成日期：${input.expectedCompletionDate}`,
    `- 难度评级：${input.difficulty}`, `- 评级依据：${input.difficultyReason}`,
    '- 测试派单：skipped（当前版本按项目约定跳过；不表示已派单）', '',
    '## 用户提示词', input.userPrompt.trim(), '',
    '## 测试关注点', input.testFocus.trim(), '',
    '需求、验收标准、测试负责人和环境以关联议题为准；议题实质内容变化后须重新提交设计。', ''
  ].join('\n');
  const design = [
    '# 开发设计', '', `- 议题：${issue.web_url}`, `- 代码仓：${config.codeRepository}`, '',
    input.designMarkdown.trim(), '',
    '## 审核边界',
    '本文件由知识仓 MR 审核。配置的项目经理合并后，MCP 核对合并记录、文档内容和议题快照，才允许正式开发。', ''
  ].join('\n');
  const plan = {
    schemaVersion: 1, issueProject: config.issueProject, issueIid: issue.iid,
    codeRepository: config.codeRepository, sourceIssueHash: issueFingerprint(issue),
    promptHash: sha256(input.userPrompt.trim()),
    developerUsername: input.developerUsername, expectedCompletionDate: input.expectedCompletionDate,
    difficulty: input.difficulty, difficultyReason: input.difficultyReason,
    testDispatch: { status: 'skipped', reason: 'testDispatchMode=skip' },
    designHash: sha256(design), intakeHash: sha256(intake)
  };
  return { intake, design, plan, manifest: json(plan) };
}

async function readBundle(config, gitlab, iid, ref) {
  const folder = taskPath(config, iid);
  const [manifest, design, intake] = await Promise.all([
    gitlab.getRawFile(config.knowledgeRepository, `${folder}/plan.json`, ref),
    gitlab.getRawFile(config.knowledgeRepository, `${folder}/design.md`, ref),
    gitlab.getRawFile(config.knowledgeRepository, `${folder}/test-intake.md`, ref)
  ]);
  return { manifest, plan: JSON.parse(manifest), design, intake };
}

export async function proposeTaskPlan(config, gitlab, input) {
  managers(config);
  const { issue } = await gitlab.getIssue(config.issueProject, input.issueIid);
  const readiness = checkIssueReadiness(issue, config.requiredIssueFields);
  if (!readiness.ready) throw new Error(`Issue is not ready: ${readiness.missing.join(', ')}`);
  const bundle = buildPlan(config, issue, input);
  assertNoCredentials([input.userPrompt, input.designMarkdown, bundle.intake].join('\n'), gitlab.token);
  const project = await gitlab.project(config.knowledgeRepository, true);
  if (project.empty_repo || !project.default_branch) throw new Error('Initialize the knowledge repository before submitting task documents');
  const marker = planMarker(config, input.issueIid);
  const reviews = await gitlab.taskMergeRequests(config.knowledgeRepository, marker);
  const folder = taskPath(config, input.issueIid);
  let branch = reviews.find(mr => mr.state === 'opened')?.source_branch;
  let baseRef = project.default_branch;
  if (branch) baseRef = branch;
  else {
    const head = await gitlab.branch(config.knowledgeRepository, project.default_branch);
    branch = issueBranch('design',issue,{revision:sha256(bundle.manifest + head.commit.id).slice(0,12)});
    try { await gitlab.branch(config.knowledgeRepository, branch); baseRef = branch; }
    catch (error) { if (error.status !== 404) throw error; }
  }
  if (!reviews.some(mr => mr.state === 'opened')) {
    try {
      const current = await readBundle(config, gitlab, input.issueIid, project.default_branch);
      if (current.manifest === bundle.manifest && current.design === bundle.design && current.intake === bundle.intake) {
        const gate = await checkDevelopmentGate(config, gitlab, { issueIid: input.issueIid, userPrompt: input.userPrompt });
        if (gate.readyForDevelopment) return { ...gate, reused: true };
      }
    } catch (error) { if (error.status !== 404) throw error; }
  }
  const documents = [['test-intake.md', bundle.intake], ['design.md', bundle.design], ['plan.json', bundle.manifest]];
  const actions = [];
  for (const [filename, content] of documents) {
    const filePath = `${folder}/${filename}`;
    let action = 'create';
    try {
      const existing = await gitlab.getRawFile(config.knowledgeRepository, filePath, baseRef);
      if (existing === content) continue;
      action = 'update';
    } catch (error) { if (error.status !== 404) throw error; }
    actions.push({ action, file_path: filePath, content });
  }
  if (!actions.length && baseRef === project.default_branch && !reviews.some(mr => mr.state === 'opened')) {
    throw new Error('Task files already exist without matching approval; revise the design before requesting a new review');
  }
  if (actions.length) await gitlab.commitFiles(config.knowledgeRepository, {
    branch, startBranch: baseRef === branch ? undefined : project.default_branch,
    commitMessage: issueTitle('design',issue), actions
  });
  let mr = reviews.find(item => item.state === 'opened' && item.source_branch === branch);
  if (!mr) {
    const existing = await gitlab.mergeRequestsByBranch(config.knowledgeRepository, branch);
    mr = existing.find(item => item.state === 'opened');
  }
  if (!mr) {
    const reviewers = await Promise.all(config.projectManagers.map(username => gitlab.findUser(config.knowledgeRepository, username)));
    if (reviewers.some(user => !user)) throw new Error('A configured project manager is not a member of the knowledge project');
    mr = await gitlab.createMergeRequest(config.knowledgeRepository, {
      sourceBranch: branch, targetBranch: project.default_branch,
      title: issueTitle('design',issue),
      description: `${marker}\n\n议题：${issue.web_url}\n\n本 MR 包含开发前测试准备单、设计文档及版本清单。仅配置的项目经理合并后，才可通过开发准入检查。\n\n- 开发账号：@${input.developerUsername}\n- 预计完成：${input.expectedCompletionDate}\n- 难度：${input.difficulty}\n- 测试派单：明确跳过\n- 项目经理：${config.projectManagers.map(x => '@' + x).join(', ')}\n\n请核对需求范围、实现方案、影响文件、接口兼容、验证计划和风险。不要通过聊天确认或标签伪造已审核状态。`,
      labels: ['devrelay-design', 'awaiting-project-manager'], reviewerIds: reviewers.map(user => user.id)
    });
  }else mr=await refreshReviewTitle(gitlab,config.knowledgeRepository,mr,issueTitle('design',issue));
  return {
    issue: issue.web_url, mergeRequest: mr.web_url, mergeRequestIid: mr.iid,
    sourceBranch: branch, files: documents.map(([name]) => `${folder}/${name}`),
    readyForDevelopment: false, stage: 'awaiting_design_merge',
    promptHash: bundle.plan.promptHash, testDispatch: bundle.plan.testDispatch
  };
}

export async function checkDevelopmentGate(config, gitlab, { issueIid, userPrompt, expectedDesignReference } = {}) {
  const { issue } = await gitlab.getIssue(config.issueProject, issueIid);
  const readiness = checkIssueReadiness(issue, config.requiredIssueFields);
  const blocked = (stage, reason, extra = {}) => ({ readyForDevelopment: false, stage, reason, issue: issue.web_url, readiness, ...extra });
  if (!readiness.ready) return blocked('issue_not_ready', '议题检查未通过');
  if (config.requireDesignApproval === false) return { readyForDevelopment: true, stage: 'design_gate_disabled', readiness };
  if (!config.projectManagers?.length) return blocked('manager_not_configured', '尚未配置项目经理 GitLab 账号');
  if ((config.testDispatchMode ?? 'skip') !== 'skip') return blocked('dispatch_not_implemented', '测试派单未实现，不能声称已派单');
  const reviews = await gitlab.taskMergeRequests(config.knowledgeRepository, planMarker(config, issueIid));
  const pending = reviews.filter(mr => mr.state === 'opened');
  if (pending.length) return blocked('awaiting_design_merge', '存在待审核设计，正式开发尚未获准', { mergeRequests: pending.map(mr => mr.web_url) });
  const project = await gitlab.project(config.knowledgeRepository, true);
  if (project.empty_repo || !project.default_branch) return blocked('design_missing', '知识仓尚未初始化设计文档');
  const head = await gitlab.branch(config.knowledgeRepository, project.default_branch);
  let current;
  try { current = await readBundle(config, gitlab, issueIid, head.commit.id); }
  catch (error) {
    if (error.status === 404) return blocked('design_missing', '尚无已合并的测试准备单和设计文档');
    throw error;
  }
  const plan = current.plan;
  if (plan.schemaVersion !== 1 || plan.issueProject !== config.issueProject || plan.issueIid !== issueIid || plan.codeRepository !== config.codeRepository) {
    return blocked('invalid_plan', '设计清单与项目或议题不匹配');
  }
  if (plan.sourceIssueHash !== issueFingerprint(issue)) return blocked('issue_changed', '议题或开发排期已变更，需要重新提交设计');
  if (userPrompt !== undefined && plan.promptHash !== sha256(userPrompt.trim())) return blocked('prompt_changed', '用户提示词已变更，需要重新提交设计');
  if (plan.testDispatch?.status !== 'skipped') return blocked('dispatch_invalid', '当前应明确标记跳过测试派单');
  if (sha256(current.design) !== plan.designHash || sha256(current.intake) !== plan.intakeHash) return blocked('documents_changed', '设计或测试准备单与版本清单不一致');
  for (const summary of reviews.filter(mr => mr.state === 'merged')) {
    const mr = await gitlab.mergeRequest(config.knowledgeRepository, summary.iid);
    const approvedCommit = mr.merge_commit_sha ?? mr.squash_commit_sha ?? mr.sha;
    if (!config.projectManagers.includes(mr.merged_by?.username) || mr.target_branch !== project.default_branch || !approvedCommit) continue;
    let approved;
    try { approved = await readBundle(config, gitlab, issueIid, approvedCommit); }
    catch (error) { if (error.status === 404) continue; throw error; }
    if (approved.manifest !== current.manifest || approved.design !== current.design || approved.intake !== current.intake) continue;
    const designReference = `${config.knowledgeRepository}!${mr.iid}@${approvedCommit}`;
    if (expectedDesignReference && expectedDesignReference !== designReference) return blocked('design_reference_stale', '代码 MR 未引用当前已审核的设计版本');
    return {
      readyForDevelopment: true, stage: 'approved_for_development', issue: issue.web_url, readiness,
      designReference, approvedCommit, approvedBy: mr.merged_by.username, mergeRequest: mr.web_url,
      promptHash: plan.promptHash, testDispatch: plan.testDispatch,
      documents: { design: current.design, testIntake: current.intake }
    };
  }
  return blocked('manager_approval_missing', '当前文档没有匹配的项目经理合并记录');
}

export function designReferenceFromMR(mr) {
  const lines = (mr.description ?? '').split(/\r?\n/).filter(line => /^DevRelay-Design:\s*/.test(line));
  return lines.length === 1 ? lines[0].replace(/^DevRelay-Design:\s*/, '').trim() : null;
}
