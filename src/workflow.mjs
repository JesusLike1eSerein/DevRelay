import { createHash } from 'node:crypto';
import { parseMRAssociations } from './associations.mjs';

const section = (description, names) => {
  const lines = description.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const title = lines[i].replace(/^#{1,6}\s*/, '').trim().replace(/[:：]$/, '').toLowerCase();
    if (!names.includes(title)) continue;
    const body = [];
    for (let j = i + 1; j < lines.length && !/^#{1,6}\s/.test(lines[j]); j += 1) body.push(lines[j]);
    return body.join('\n').replace(/<!--.*?-->/gs, '').trim();
  }
  return '';
};

export function checkIssueReadiness(issue, requiredFields = []) {
  const description = issue.description ?? '';
  const requirements = section(description, ['需求范围', '需求说明', '需求文档', 'requirements', 'requirement document']);
  const criteria = section(description, ['验收标准', 'acceptance criteria', '验收条件']);
  const testOwner = section(description, ['测试负责人', 'test owner', 'qa owner']);
  const environment = section(description, ['测试环境与数据', '测试环境', 'test environment', 'test data and environment']);
  const expectedDate = issue.due_date ?? section(description, ['预计完成时间', 'expected completion date']);
  const requestedByField = {
    issue_open: issue.state === 'opened',
    triaged: !(issue.labels ?? []).some(label => ['ai-draft', 'needs-triage'].includes(label)),
    requirements: Boolean(requirements && !/待定|tbd|待补充|what is in scope|what problem should this change solve|请填写|待填写/i.test(requirements)),
    developer: Boolean(issue.assignees?.length),
    expected_completion_date: Boolean(expectedDate && !/待定|tbd|待补充/i.test(expectedDate)),
    acceptance_criteria: Boolean(criteria && !/待定|tbd|待补充|todo|observable acceptance criterion/i.test(criteria) && /\S+/.test(criteria)),
    test_owner: Boolean(testOwner && !/待定|tbd|待补充|姓名|待填写|username|to be assigned/i.test(testOwner)),
    test_environment: Boolean(environment && !/待定|tbd|待补充|待填写|environment, account\/fixture|to be filled/i.test(environment))
  };
  const missing = requiredFields.filter(field => !requestedByField[field]);
  return {
    ready: missing.length === 0,
    missing,
    fields: {
      state: issue.state,
      issueOpen: requestedByField.issue_open,
      requirementsPresent: requestedByField.requirements,
      developer: issue.assignees?.map(user => user.name || user.username) ?? [],
      expectedCompletionDate: expectedDate || null,
      acceptanceCriteriaPresent: requestedByField.acceptance_criteria,
      testOwner: testOwner || null,
      testEnvironment: environment || null
    },
    recommendation: missing.length ? '补齐工单字段并经产品/测试确认后再开始开发。' : '工单具备开发准入字段。'
  };
}

export function limitMarkdown(content, maxChars = 24_000) {
  return content.length <= maxChars ? content : `${content.slice(0, maxChars)}\n\n<!-- truncated by DevRelay MCP -->`;
}

export function createKnowledgePath({ kind, title, issueIid }) {
  const prefix = kind === 'skill' ? 'skills' : kind === 'constraint' ? 'constraints' : 'knowledge';
  const stem = title.toLowerCase().normalize('NFKD')
    .replace(/[^\p{Letter}\p{Number}]+/gu, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 64) || 'knowledge-note';
  const suffix = createHash('sha256').update(`${title}:${issueIid}`).digest('hex').slice(0, 8);
  return kind === 'skill' ? `${prefix}/${stem}/SKILL.md` : `${prefix}/${stem}-${suffix}.md`;
}

export function createProposalBranch({ kind, title, issueIid, content = '' }) {
  const suffix = createHash('sha256').update(`${kind}:${issueIid}:${title}:${content}`).digest('hex').slice(0, 12);
  return `ai-knowledge/${kind}-${issueIid}-${suffix}`;
}

export function linkedIssueIids(mr, issueProject) {
  if (!/DevRelay-Issue:|```devrelay-links/i.test(mr.description ?? '')) return [];
  return parseMRAssociations({ issueProject, requireDesignApproval: false, requireSelfTestRecord: false }, mr).entries.map(row => row.issueIid);
}

export function buildKnowledgeDocument({ kind, title, appliesTo, evidence, issueUrl, content, verification = '' }) {
  const skillName = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 64) ||
    `skill-${createHash('sha256').update(title).digest('hex').slice(0, 12)}`;
  const frontmatter = kind === 'skill' ? [
    '---',
    `name: ${JSON.stringify(skillName)}`,
    `description: ${JSON.stringify(appliesTo)}`,
    '---',
    ''
  ] : [];
  const metadata = [
    ...frontmatter,
    `**Type:** ${kind}`,
    `**Applies to:** ${appliesTo}`,
    `**Source issue:** ${issueUrl}`,
    `**Evidence:** ${evidence}`,
    `**Verification:** ${verification || 'See the linked issue acceptance criteria and evidence.'}`,
    '',
    `# ${title}`,
    '',
    content.trim(),
    ''
  ];
  return metadata.join('\n');
}

export function buildTestHandoff({ project, issue, sha, pipeline, jobs, testReport, mergeRequest, changedFiles, artifactManifests = [] }) {
  const results = testReport?.total ?? {};
  const suites = testReport?.test_suites ?? [];
  const failed = (results.failed ?? testReport?.failed_count ?? testReport?.total_failed ?? 0) +
    (results.error ?? testReport?.error_count ?? testReport?.total_error ?? 0);
  const readiness = checkIssueReadiness(issue, ['test_owner', 'test_environment', 'expected_completion_date']);
  const testLines = suites.length
    ? suites.map(suite => `- ${suite.name}: ${suite.status ?? ((suite.failed_count ?? 0) + (suite.error_count ?? 0) > 0 ? 'failed' : 'success')} (${suite.total_count} tests, ${suite.failed_count ?? 0} failed)`).join('\n')
    : '- GitLab test report not available for this pipeline.';
  const docs = changedFiles.filter(file => /\.(md|mdx|rst|adoc)$/i.test(file));
  const artifactLines = jobs
    .filter(job => job.artifacts_file?.filename || job.artifacts?.length)
    .map(job => `- ${job.name}: ${job.web_url} (${job.artifacts_file?.filename ?? 'job artifacts'})`);
  const imageLines = artifactManifests.flatMap(({ job, manifest }) => (manifest.images ?? []).map(image => {
    const digest = image.digest ?? 'digest missing';
    return `- ${image.reference ?? image.image ?? 'container image'} @ ${digest}${image.format ? `; format: ${image.format}` : ''}${image.artifactSha256 ? `; archive SHA256: ${image.artifactSha256}` : ''} (${job.web_url})`;
  }));
  const documentLines = artifactManifests.flatMap(({ manifest }) => (manifest.documents ?? []).map(doc => `- ${doc.path ?? doc.name}: ${doc.url ?? doc.sha256 ?? 'included in CI artifact'}`));
  return {
    readyForTest: pipeline.status === 'success' && failed === 0 && Boolean(mergeRequest),
    content: [
      '## DevRelay test handoff',
      '',
      `- Project: ${project.path_with_namespace}`,
      `- Issue: #${issue.iid} ${issue.web_url}`,
      `- Merged commit SHA: ${sha}`,
      `- Merge request: ${mergeRequest ? `${mergeRequest.title} (${mergeRequest.web_url})` : 'not found'}`,
      `- Pipeline: ${pipeline.status} (${pipeline.web_url})`,
      `- Test owner: ${section(issue.description ?? '', ['测试负责人', 'test owner', 'qa owner']) || 'not specified'}`,
      `- Expected completion: ${readiness.fields.expectedCompletionDate ?? 'not specified'}`,
      '',
      '### Acceptance criteria',
      section(issue.description ?? '', ['验收标准', 'acceptance criteria', '验收条件']) || 'See the linked issue.',
      '',
      '### CI test results',
      testLines,
      '',
      `### CI jobs (${jobs.length})`,
      jobs.map(job => `- ${job.name}: ${job.status} (${job.web_url})`).join('\n') || '- No jobs found.',
      '',
      '### Build artifacts',
      imageLines.join('\n') || '- No immutable image reference was reported. Add a CI artifact manifest to include the image digest.',
      ...documentLines,
      ...artifactLines,
      '',
      '### Changed files',
      changedFiles.map(file => `- ${file}`).join('\n') || '- CI reported no changed files.',
      '',
      '### Documentation changes',
      docs.map(file => `- ${file}`).join('\n') || '- No documentation files changed.',
      '',
      '### Testing notes',
      section(issue.description ?? '', ['测试环境与数据', '测试环境', 'test environment', 'test data and environment']) || 'Confirm the test environment and data on the linked issue before execution.',
      '',
      `- Handoff generated: ${new Date().toISOString()}`,
      '- DevRelay does not mark the issue complete; the test owner records the result.'
    ].join('\n')
  };
}
