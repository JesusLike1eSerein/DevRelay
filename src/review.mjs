import { reviewIterativeMR } from './iterative.mjs';
import { parseMRAssociations, issueCriterionIds } from './associations.mjs';
import { checkIssueReadiness } from './workflow.mjs';
import { checkDevelopmentGate } from './planning.mjs';
import { checkCompletionGate } from './completion.mjs';

export async function checkAssociationReview(config, gitlab, mr, entry, version) {
  const { issue } = await gitlab.getIssue(entry.issueProject, entry.issueIid);
  const readiness = checkIssueReadiness(issue, config.requiredIssueFields);
  if (!readiness.ready) throw new Error(`Issue #${entry.issueIid} is not ready: ${readiness.missing.join(', ')}`);
  if (version === 1) {
    const declared = issueCriterionIds(issue);
    if (!declared.length || entry.acceptanceCriteria.some(id => !declared.includes(id))) throw new Error(`Issue #${entry.issueIid} references an unknown acceptance criterion`);
  }
  if (config.requireDesignApproval !== false) {
    if (!entry.designReference) throw new Error(`Issue #${entry.issueIid} has no approved design reference`);
    const gate = await checkDevelopmentGate(config, gitlab, { issueIid: entry.issueIid, expectedDesignReference: entry.designReference });
    if (!gate.readyForDevelopment) throw new Error(`Issue #${entry.issueIid}: ${gate.stage}: ${gate.reason}`);
  }
  if (config.requireSelfTestRecord !== false) {
    const gate = await checkCompletionGate(config, gitlab, {
      issueIid: entry.issueIid, codeCommitSha: mr.sha,
      completionReference: entry.completionReference, designReference: entry.designReference,
      acceptanceCriteria: version === 1 ? entry.acceptanceCriteria : undefined
    });
    if (!gate.readyForReview) throw new Error(`Issue #${entry.issueIid}: ${gate.reason}`);
  }
  return { issueIid: entry.issueIid, readyForReview: true, scope: entry.scope, acceptanceCriteria: entry.acceptanceCriteria };
}

export async function checkMRReview(config, gitlab, mr) {
  if (config.workflowVersion === 2) return reviewIterativeMR(config, gitlab, mr);
  const associations = parseMRAssociations(config, mr);
  const results = [];
  for (const entry of associations.entries) {
    try { results.push(await checkAssociationReview(config, gitlab, mr, entry, associations.version)); }
    catch (error) { results.push({ issueIid: entry.issueIid, readyForReview: false, reason: error.message }); }
  }
  return { readyForReview: results.every(result => result.readyForReview), version: associations.version, issues: results };
}

export async function requireMRReview(config, gitlab, mr) {
  const result = await checkMRReview(config, gitlab, mr);
  if (!result.readyForReview) throw new Error(result.issues.filter(row => !row.readyForReview).map(row => row.reason).join('; '));
  return result;
}
