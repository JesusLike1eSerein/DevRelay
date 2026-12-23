import {workInput,workIdentity} from './work-item.mjs';
const blockPattern = /^```devrelay-links[ \t]*\r?\n([\s\S]*?)^```[ \t]*$/gm;
const shaPattern = /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/i;

export function singleMRField(mr, name) {
  const prefix = `${name}:`;
  const lines = (mr.description ?? '').split(/\r?\n/).filter(line => line.startsWith(prefix));
  return lines.length === 1 ? lines[0].slice(prefix.length).trim() : null;
}

export function issueCriterionIds(issue) {
  const lines = (issue.description ?? '').split(/\r?\n/);
  const start = lines.findIndex(line => /^#{1,6}\s+(验收标准|验收条件|acceptance criteria)\s*[:：]?\s*$/i.test(line));
  if (start < 0) return [];
  const body = [];
  for (let i = start + 1; i < lines.length && !/^#{1,6}\s/.test(lines[i]); i += 1) body.push(lines[i]);
  return [...new Set(body.join('\n').match(/\bAC-[1-9]\d*\b/g) ?? [])].sort();
}

function reference(value, label, required) {
  if (!value && !required) return null;
  if (typeof value !== 'string' || !/^.+!\d+@[a-f0-9]{40}(?:[a-f0-9]{24})?$/i.test(value)) throw new Error(`${label} must include a project, MR IID and full commit SHA`);
  return value;
}

export function parseMRAssociations(config, mr) {
  const text = mr.description ?? '';
  const blocks = [...text.matchAll(blockPattern)];
  const legacy = text.split(/\r?\n/).filter(line => /^DevRelay-(Issue|Design|Completion):/i.test(line));
  if (text.includes('```devrelay-links') && blocks.length !== 1) throw new Error('Exactly one well-formed devrelay-links block is required');
  if (blocks.length) {
    if (legacy.length) throw new Error('Do not mix per-issue association JSON with legacy shared references');
    let data;
    try { data = JSON.parse(blocks[0][1]); } catch { throw new Error('devrelay-links contains invalid JSON'); }
    if (data.schemaVersion !== 1 || !Array.isArray(data.issues) || !data.issues.length || data.issues.length > 50) throw new Error('devrelay-links needs schemaVersion=1 and 1..50 issue entries');
    const seen = new Set();
    const entries = data.issues.map(item => {
      if (item.issueProject !== config.issueProject) throw new Error('Every linked issue must belong to the configured issue project; foreign entries cannot be ignored');
      const work=workInput(item);
      workIdentity(config,work.issueIid??work.task);
      const key=work.task?'task:'+work.task.id:item.issueProject+'#'+work.issueIid;
      if (seen.has(key)) throw new Error(`Duplicate issue association: ${key}`);
      seen.add(key);
      if (typeof item.scope !== 'string' || item.scope.trim().length < 5 || item.scope.length > 4000) throw new Error(`${key} needs its own change scope`);
      if (!Array.isArray(item.acceptanceCriteria) || enabled(config,'issue')&&!item.acceptanceCriteria.length || item.acceptanceCriteria.some(id => typeof id !== 'string' || !/^AC-[1-9]\d*$/.test(id)) || new Set(item.acceptanceCriteria).size !== item.acceptanceCriteria.length) throw new Error(`${key} needs unique AC-<number> criterion IDs`);
      return {
        issueProject: item.issueProject, ...work, scope: item.scope.trim(),
        acceptanceCriteria: [...item.acceptanceCriteria].sort(),
        designReference: reference(item.designReference, `${key} designReference`, config.requireDesignApproval !== false),
        completionReference: reference(item.completionReference, `${key} completionReference`, config.requireSelfTestRecord !== false)
      };
    }).sort((a,b)=>a.task||b.task?String(a.task?.id??a.issueIid).localeCompare(String(b.task?.id??b.issueIid)):a.issueIid-b.issueIid);
    return { version: 1, entries };
  }
  const issueLines = text.split(/\r?\n/).filter(line => /^DevRelay-Issue:/i.test(line));
  if (!issueLines.length) throw new Error('MR has no DevRelay issue association');
  if (issueLines.length !== 1) throw new Error('Multiple issues require a per-issue devrelay-links JSON block');
  const prefix = `DevRelay-Issue: ${config.issueProject}#`;
  if (!issueLines[0].startsWith(prefix) || !/^\d+$/.test(issueLines[0].slice(prefix.length))) throw new Error('Legacy issue reference must match the configured issue project');
  const issueIid = Number(issueLines[0].slice(prefix.length));
  if (!Number.isSafeInteger(issueIid) || issueIid < 1) throw new Error('Legacy issue IID must be positive');
  const design = singleMRField(mr, 'DevRelay-Design');
  const completion = singleMRField(mr, 'DevRelay-Completion');
  // Missing legacy references are reported by their respective policy gates.
  return { version: 0, entries: [{ issueProject: config.issueProject, issueIid, scope: 'Legacy MR: see its description', acceptanceCriteria: [], designReference: design, completionReference: completion }] };
}

export function formatMRAssociations(config, entries) {
  const parsed = parseMRAssociations(config, { description: '```devrelay-links\n' + JSON.stringify({ schemaVersion: 1, issues: entries }) + '\n```' });
  return '```devrelay-links\n' + JSON.stringify({ schemaVersion: 1, issues: parsed.entries }, null, 2) + '\n```';
}

export function replaceMRAssociations(description, block) {
  return `${description.replace(blockPattern, '').split(/\r?\n/).filter(line => !/^DevRelay-(Issue|Design|Completion):/i.test(line)).join('\n').trim()}\n\n${block}\n`;
}

export function assertFullSHA(sha) {
  if (!shaPattern.test(sha ?? '')) throw new Error('A full 40- or 64-character commit SHA is required');
}
import {enabled} from './flow-policy.mjs';
