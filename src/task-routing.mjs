// Only explicit project scopes can waive a design review. Paths are literal files or directory prefixes.
const sensitive = /权限|鉴权|认证|授权|租户隔离|访问控制|支付|计费|资金|数据迁移|数据库结构|密钥|安全策略|(?:^|[^a-z])(?:auth(?:entication|orization)?|permissions?|access[-_ ]?control|security|secrets?|payments?|billing|migrations?|tenant[-_ ]?isolation|schema)(?![a-z])/i;
const governance = /(^|\/)(?:\.git[^/]*|\.devrelay|\.codex|\.agents|ci|AGENTS\.md|\.env(?:\..*)?)(\/|$)/i;

function validPath(path) {
  return typeof path === 'string' && path.length <= 500 && path === path.trim()
    && !/[\\:*?[\]#\u0000-\u001f]/.test(path)
    && path.split('/').every(part => part && part !== '.' && part !== '..');
}
function matches(path, scopes = []) {
  return scopes.some(scope => scope.endsWith('/') ? path.startsWith(scope) : path === scope);
}

export function validateRouting(policy) {
  if (!policy || typeof policy !== 'object' || Array.isArray(policy)
    || Object.keys(policy).some(k => !['lowRiskPaths','highRiskPaths'].includes(k))
    || !policy.lowRiskPaths?.length) throw Error('taskRouting requires explicit lowRiskPaths and optional highRiskPaths');
  for (const scopes of [policy.lowRiskPaths, policy.highRiskPaths === undefined ? [] : policy.highRiskPaths]) {
    if (!Array.isArray(scopes) || scopes.length > 100
      || scopes.some(p => typeof p !== 'string' || !validPath(p.replace(/\/$/, '')))) {
      throw Error('taskRouting needs relative file paths or directories ending in /, without wildcards');
    }
  }
}

export function classifyTask(config, issue, assessment, extra = '') {
  const policy = config.workflow?.taskRouting;
  if (!policy) return;
  const {kind = 'feature', risk = 'normal', paths = [], reason = ''} = assessment ?? {};
  if (!['fix','copy','style','feature'].includes(kind) || !['low','normal','high'].includes(risk)
    || !Array.isArray(paths) || paths.length > 100 || !paths.every(validPath)
    || typeof reason !== 'string' || reason.length > 500) throw Error('Invalid task assessment');
  const input = {kind, risk, paths:[...new Set(paths)].sort(), reason:reason.trim()};
  const result = (level, basis) => ({
    level, basis, assessment:{...input, risk:level === 'high'?'high':level === 'standard'?'normal':'low', reason:input.reason || basis}
  });
  if (risk === 'high' || sensitive.test([issue.title,issue.description,extra,reason].join('\n'))
    || paths.some(p => sensitive.test(p) || matches(p,policy.highRiskPaths)
      || governance.test(p) && p !== '.devrelay/self-test-execution.json')) {
    return result('high','Sensitive change or high risk identified. Include impact, rollback and regression coverage in the design.');
  }
  if (risk !== 'low' || kind === 'feature' || !input.reason || !paths.length) {
    return result('standard','Use project requirements for features, uncertain scope or non-low risk.');
  }
  if (!paths.every(p => matches(p,policy.lowRiskPaths))) {
    return result('standard','Planned files are outside the project low-risk scope.');
  }
  return result('light','Local fix, copy or styling within the authorized scope. Retain tests and code review.');
}

export function taskPolicy(policy, route) {
  if (route?.level !== 'light') return policy;
  const nodes = {...policy.nodes, design:false, designApproval:false};
  return {...policy, nodes, skipped:Object.keys(nodes).filter(k => !nodes[k])};
}

export class ScopeChange extends Error {
  constructor(message, paths = []) {
    super(message);
    this.paths = paths.filter(validPath);
  }
}

function checkFiles(route, changes) {
  if (!Array.isArray(changes) || !changes.length || changes.some(change =>
    !change || change.too_large || change.collapsed || change.renamed_file || change.deleted_file
    || [change.a_mode,change.b_mode].some(mode => mode && !['100644','100755','0','000000'].includes(mode))
    || ![change.old_path,change.new_path].every(p => route.assessment.paths.includes(p)))) {
    const paths = Array.isArray(changes) ? changes.flatMap(c => [c?.old_path,c?.new_path]) : [];
    throw new ScopeChange('Light task scope changed or diff incomplete. Submit a full design for the same work.',paths);
  }
}

export async function verifyLightScope(config, api, route, base, sha, mr) {
  const project = await api.project(config.codeRepository);
  const diff = await api.request('GET',api.projectPath(project,'/repository/compare'),{query:{from:base,to:sha,straight:false}});
  if (!diff || diff.compare_timeout || diff.overflow || diff.commit?.id !== sha) {
    throw new ScopeChange('Incomplete comparison for light task. Check the code SHA or submit a full design.');
  }
  checkFiles(route,diff.diffs);
  if (mr) {
    const details = await api.request('GET',api.projectPath(project,'/merge_requests/'+mr.iid+'/changes'));
    if (details.overflow || details.sha !== sha || details.target_branch !== mr.target_branch) {
      throw Error('Incomplete or stale MR changes for light task');
    }
    checkFiles(route,details.changes);
  }
}
