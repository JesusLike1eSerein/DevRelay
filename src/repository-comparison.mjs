const sha = value => typeof value === 'string' && /^[a-f0-9]{40}([a-f0-9]{24})?$/i.test(value);
const validPath = value => typeof value === 'string' && value.length > 0 && !value.startsWith('/') && !value.split('/').some(part => !part || part === '.' || part === '..');

async function repositoryTree(api, project, ref, maxPages) {
  const entries = new Map();
  const seen = new Set();
  for (let page = 1; page <= maxPages; page++) {
    const batch = await api.request('GET', api.projectPath(project, '/repository/tree'), { query: { ref, recursive: true, per_page: 100, page } });
    if (!Array.isArray(batch) || batch.length > 100) throw Error('Incomplete repository tree response');
    for (const item of batch) {
      if (!validPath(item.path) || !sha(item.id) || !['tree', 'blob', 'commit'].includes(item.type) || !/^[0-7]{6}$/.test(item.mode ?? '') || seen.has(item.path)) throw Error('Invalid or repeated repository tree entry');
      seen.add(item.path);
      if (item.type !== 'tree') entries.set(item.path, item);
    }
    if (batch.length < 100) return entries;
  }
  throw Error('Incomplete repository tree pagination');
}

// Reports need file identities, not rendered diff text. A collapsed GitLab diff
// falls back to complete, SHA-pinned trees, including modes and submodule commits.
export async function repositoryFileChanges(api, project, from, to, { maxPages = 1000 } = {}) {
  if (!sha(from) || !sha(to)) throw Error('Repository comparison requires complete commit SHAs');
  if (!Number.isInteger(maxPages) || maxPages < 1 || maxPages > 1000) throw Error('Invalid repository tree pagination limit');
  if (from === to) return { diffs: [], comparisonSource: 'same-commit' };
  const comparison = await api.request('GET', api.projectPath(project, '/repository/compare'), { query: { from, to, straight: true } });
  if (comparison && !comparison.compare_timeout && !comparison.overflow && Array.isArray(comparison.diffs) && comparison.diffs.every(d => !d.too_large && !d.collapsed)) return comparison;
  const [before, after] = await Promise.all([repositoryTree(api, project, from, maxPages), repositoryTree(api, project, to, maxPages)]);
  const diffs = [];
  for (const name of [...new Set([...before.keys(), ...after.keys()])].sort()) {
    const old = before.get(name), current = after.get(name);
    if (old?.id === current?.id && old?.mode === current?.mode && old?.type === current?.type) continue;
    diffs.push({ old_path: name, new_path: name, old_mode: old?.mode ?? '0', new_mode: current?.mode ?? '0', new_file: !old, deleted_file: !current, renamed_file: false });
  }
  return { diffs, comparisonSource: 'repository-tree', from, to };
}
