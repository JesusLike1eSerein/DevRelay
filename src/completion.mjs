import {issueBranch,issueTitle} from './work-names.mjs';
import { checkDevelopmentGate, sha256, taskPath } from './planning.mjs';
import { issueCriterionIds } from './associations.mjs';

export function completionReferenceFromMR(mr) {
  const lines = (mr.description ?? '').split(/\r?\n/).filter(line => /^DevRelay-Completion:\s*/.test(line));
  return lines.length === 1 ? lines[0].replace(/^DevRelay-Completion:\s*/, '').trim() : null;
}

async function validateKnowledge(config, gitlab, issue, iids, reason) {
  if (!iids.length && (!reason || reason.trim().length < 20)) throw new Error('Provide knowledge/Skill MR references or a meaningful no-change assessment');
  const refs = [];
  for (const iid of iids) {
    const mr = await gitlab.mergeRequest(config.knowledgeRepository, iid);
    if (mr.state === 'closed' || !mr.labels?.includes('ai-knowledge-candidate') ||
        !mr.description?.split(/\r?\n/).some(line => line.trim() === `- Source issue: ${issue.web_url}`)) {
      throw new Error(`Knowledge MR !${iid} is closed or not a knowledge proposal for this issue`);
    }
    refs.push({ iid, url: mr.web_url, state: mr.state });
  }
  return refs;
}

export async function recordSelfTest(config, gitlab, input) {
  const gate = await checkDevelopmentGate(config, gitlab, { issueIid: input.issueIid, userPrompt: input.userPrompt });
  if (!gate.readyForDevelopment || !gate.designReference) throw new Error(`Design approval is required before self-test recording: ${gate.stage}`);
  if (!input.tests.length || input.tests.some(result => !Number.isInteger(result.passed) || result.passed < 1 || result.failed !== 0 || !result.command?.trim())) {
    throw new Error('Record actual passing self-test runs with positive passed counts and zero failures');
  }
  const code = await gitlab.project(config.codeRepository);
  await gitlab.request('GET', gitlab.projectPath(code, `/repository/commits/${input.codeCommitSha}`));
  const { issue } = await gitlab.getIssue(config.issueProject, input.issueIid);
  const criteria = input.acceptanceCriteria ?? [];
  if (criteria.some(id => !issueCriterionIds(issue).includes(id)) || new Set(criteria).size !== criteria.length) throw new Error('Self-test coverage contains duplicate or unknown acceptance criteria');
  const refs = await validateKnowledge(config, gitlab, issue, input.knowledgeMergeRequestIids ?? [], input.knowledgeAssessment);
  const markdown = [
    '# 开发完成后的自测记录', '', `- 议题：${issue.web_url}`, `- 代码提交：${input.codeCommitSha}`,
    `- 已审核设计：${gate.designReference}`, '', '## 实际自测',
    ...input.tests.map(result => `- ${result.command}：${result.passed} passed，${result.failed} failed`), '',
    '## 结果与限制', input.summary.trim(), '', '## 知识与 Skill 梳理',
    ...refs.map(ref => `- ${ref.url}（${ref.state}；候选合并前不生效）`),
    input.knowledgeAssessment?.trim() ?? '', '',
    ...(criteria.length ? ['## 本次覆盖的验收项', ...criteria.map(id => `- ${id}`), ''] : []),
    '本记录是开发自测证据，不代表测试负责人已经完成人工功能验收。', ''
  ].join('\n');
  if ((gitlab.token?.length >= 16 && markdown.includes(gitlab.token)) || /(?:glpat-|glft-)[\w.-]{10,}/.test(markdown)) throw new Error('Self-test record contains a credential');
  const data = {
    schemaVersion: 1, issueProject: config.issueProject, issueIid: input.issueIid, codeRepository: config.codeRepository,
    codeCommitSha: input.codeCommitSha, designReference: gate.designReference,
    tests: input.tests, selfTestHash: sha256(markdown), knowledgeMergeRequestIids: input.knowledgeMergeRequestIids ?? [],
    knowledgeAssessment: input.knowledgeAssessment ?? ''
  };
  if (criteria.length) data.coveredCriteria = [...criteria].sort();
  const content = `${JSON.stringify(data, null, 2)}\n`;
  const revision=sha256(content).slice(0,12);
  const legacyBranch=`devrelay-self-test/issue-${input.issueIid}-${revision}`;
  const legacy=await gitlab.mergeRequestsByBranch(config.knowledgeRepository,legacyBranch);
  const branch=legacy.some(m=>['opened','merged'].includes(m.state))?legacyBranch:issueBranch('self-test',issue,{revision});
  const existing = branch===legacyBranch?legacy:await gitlab.mergeRequestsByBranch(config.knowledgeRepository, branch);
  let mr = existing.find(item => ['opened', 'merged'].includes(item.state));
  if (mr) {
    mr = await gitlab.mergeRequest(config.knowledgeRepository, mr.iid);
    const stored = await gitlab.getRawFile(config.knowledgeRepository, `${taskPath(config, input.issueIid)}/completion.json`, mr.sha);
    const storedMarkdown = await gitlab.getRawFile(config.knowledgeRepository, `${taskPath(config, input.issueIid)}/self-test.md`, mr.sha);
    if (stored !== content || storedMarkdown !== markdown) throw new Error('Existing self-test review has unexpected content; inspect it before retrying');
    return { mergeRequest: mr.web_url, completionReference: `${config.knowledgeRepository}!${mr.iid}@${mr.sha}`, codeCommitSha: input.codeCommitSha, humanTestingPassed: false, reused: true };
  }
  const project = await gitlab.project(config.knowledgeRepository, true);
  let branchExists = false;
  try { await gitlab.branch(config.knowledgeRepository, branch); branchExists = true; }
  catch (error) { if (error.status !== 404) throw error; }
  if (!branchExists) {
    const actions = [];
    for (const [filename, text] of [['self-test.md', markdown], ['completion.json', content]]) {
      const file = `${taskPath(config, input.issueIid)}/${filename}`;
      let action = 'create';
      try { await gitlab.getRawFile(config.knowledgeRepository, file, project.default_branch); action = 'update'; }
      catch (error) { if (error.status !== 404) throw error; }
      actions.push({ action, file_path: file, content: text });
    }
    await gitlab.commitFiles(config.knowledgeRepository, { branch, startBranch: project.default_branch, commitMessage: issueTitle('selfTest',issue), actions });
  }
  const commit = await gitlab.branch(config.knowledgeRepository, branch);
  if (!mr) mr = await gitlab.createMergeRequest(config.knowledgeRepository, {
    sourceBranch: branch, targetBranch: project.default_branch, title: issueTitle('selfTest',issue),
    description: `DevRelay-Self-Test: ${config.issueProject}#${input.issueIid}\n\n议题：${issue.web_url}\n代码 SHA：${input.codeCommitSha}\n\n本 MR 保留开发自测及知识整理证据；不代替人工测试验收，也不授权修改已审核设计。`,
    labels: ['devrelay-self-test']
  });
  return { mergeRequest: mr.web_url, completionReference: `${config.knowledgeRepository}!${mr.iid}@${commit.commit.id}`, codeCommitSha: input.codeCommitSha, humanTestingPassed: false };
}

export async function checkCompletionGate(config, gitlab, { issueIid, codeCommitSha, completionReference, designReference, acceptanceCriteria }) {
  const fail = reason => ({ readyForReview: false, reason });
  if (config.requireSelfTestRecord === false) return { readyForReview: true, skipped: true };
  const prefix = `${config.knowledgeRepository}!`;
  if (!completionReference?.startsWith(prefix)) return fail('Missing or wrong-project DevRelay-Completion reference');
  const match = completionReference.slice(prefix.length).match(/^(\d+)@([a-f0-9]{40}(?:[a-f0-9]{24})?)$/i);
  if (!match) return fail('Malformed DevRelay-Completion reference');
  const mr = await gitlab.mergeRequest(config.knowledgeRepository, Number(match[1]));
  const project = await gitlab.project(config.knowledgeRepository);
  if (!['opened', 'merged'].includes(mr.state) || mr.target_branch !== project.default_branch || mr.sha !== match[2] ||
      !mr.description?.split(/\r?\n/).some(line => line.trim() === `DevRelay-Self-Test: ${config.issueProject}#${issueIid}`)) {
    return fail('Self-test MR is closed, changed, or belongs to another task');
  }
  const folder = taskPath(config, issueIid);
  const [raw, markdown] = await Promise.all([
    gitlab.getRawFile(config.knowledgeRepository, `${folder}/completion.json`, match[2]),
    gitlab.getRawFile(config.knowledgeRepository, `${folder}/self-test.md`, match[2])
  ]);
  const data = JSON.parse(raw);
  if (data.schemaVersion !== 1 || data.issueProject !== config.issueProject || data.issueIid !== issueIid || data.codeRepository !== config.codeRepository ||
      data.codeCommitSha !== codeCommitSha || data.designReference !== designReference || sha256(markdown) !== data.selfTestHash) return fail('Self-test evidence does not match this code SHA and approved design');
  if (!Array.isArray(data.tests) || !data.tests.length || data.tests.some(result => !Number.isInteger(result.passed) || result.passed < 1 || result.failed !== 0 || !result.command?.trim())) return fail('Self-test evidence is missing or has failed tests');
  if (acceptanceCriteria?.length && (!Array.isArray(data.coveredCriteria) || acceptanceCriteria.some(id => !data.coveredCriteria.includes(id)))) return fail('Self-test evidence does not cover this MR’s declared acceptance criteria');
  const { issue } = await gitlab.getIssue(config.issueProject, issueIid);
  await validateKnowledge(config, gitlab, issue, data.knowledgeMergeRequestIids ?? [], data.knowledgeAssessment);
  return { readyForReview: true, codeCommitSha, completionReference, reviewState: mr.state, humanTestingPassed: false };
}
