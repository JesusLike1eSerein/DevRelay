import test from 'node:test';
import assert from 'node:assert/strict';
import { repositoryFileChanges } from '../src/repository-comparison.mjs';
import { exactTree } from '../src/cloud-flow.mjs';
const from = 'a'.repeat(40), to = 'b'.repeat(40);
const entry = (path, id = '1'.repeat(40), mode = '100644', type = 'blob') => ({ path, id, mode, type });
function fixture(before, after, comparison = { diffs: [{ new_path: 'large.mjs', collapsed: true }] }) {
  const calls = [];
  const api = { projectPath: (_p, tail) => tail, request: async (_method, tail, options) => {
    calls.push({ tail, ...options?.query });
    if (tail === '/repository/compare') return comparison;
    if (tail !== '/repository/tree') throw Error('Unexpected API');
    const tree = options.query.ref === from ? before : after;
    return tree.slice((options.query.page - 1) * 100, options.query.page * 100);
  } };
  return { api, calls };
}
test('collapsed textual diffs use complete pinned trees including additions, deletions, modes and submodule revisions', async () => {
  const f = fixture([entry('same.txt'), entry('deleted.txt'), entry('changed.txt'), entry('executable'), entry('vendor', '1'.repeat(40), '160000', 'commit')], [entry('same.txt'), entry('added.txt'), entry('changed.txt', '2'.repeat(40)), entry('executable', '1'.repeat(40), '100755'), entry('vendor', '2'.repeat(40), '160000', 'commit')]);
  const result = await repositoryFileChanges(f.api, {}, from, to);
  assert.equal(result.comparisonSource, 'repository-tree');
  assert.deepEqual(result.diffs.map(d => d.new_path), ['added.txt', 'changed.txt', 'deleted.txt', 'executable', 'vendor']);
  assert.equal(result.diffs.find(d => d.new_path === 'added.txt').new_file, true);
  assert.equal(result.diffs.find(d => d.new_path === 'deleted.txt').deleted_file, true);
  assert.ok(f.calls.filter(c => c.tail === '/repository/tree').every(c => [from, to].includes(c.ref) && c.recursive === true));
});
test('tree pagination includes files beyond the first hundred and never treats exhaustion as completion', async () => {
  const before = Array.from({ length: 101 }, (_, i) => entry('file-' + i));
  const after = [...before, entry('last-file')];
  const f = fixture(before, after, { compare_timeout: true });
  assert.deepEqual((await repositoryFileChanges(f.api, {}, from, to)).diffs.map(d => d.new_path), ['last-file']);
  assert.equal(f.calls.filter(c => c.page === 2).length, 2);
  await assert.rejects(repositoryFileChanges(f.api, {}, from, to, { maxPages: 1 }), /Incomplete repository tree pagination/);
});
test('malformed, repeated and inaccessible trees fail closed instead of accepting an incomplete file list', async () => {
  for (const rows of [[entry('../escape')], [entry('x', 'not-a-git-id')], [entry('x'), entry('x')], [entry('x', '1'.repeat(40), '100644', 'unknown')]]) {
    const f = fixture(rows, []);
    await assert.rejects(repositoryFileChanges(f.api, {}, from, to), /Invalid or repeated/);
  }
  const f = fixture([], []);
  f.api.request = async (_m, tail) => { if (tail === '/repository/compare') return { overflow: true }; throw Error('GitLab 403'); };
  await assert.rejects(repositoryFileChanges(f.api, {}, from, to), /403/);
});
test('an intact comparison keeps native rename information and a same-SHA check needs no API', async () => {
  const diff = { old_path: 'before', new_path: 'after', renamed_file: true };
  const f = fixture([], [], { diffs: [diff] });
  assert.deepEqual((await repositoryFileChanges(f.api, {}, from, to)).diffs, [diff]);
  assert.equal(f.calls.length, 1);
  assert.deepEqual((await repositoryFileChanges(f.api, {}, from, from)).diffs, []);
  assert.equal(f.calls.length, 1);
  await assert.rejects(repositoryFileChanges(f.api, {}, 'main', to), /complete commit SHAs/);
});
test('release integrity can prove equal content after textual comparison times out and still rejects changed modes', async () => {
  const f = fixture([entry('same.txt')], [entry('same.txt')], { compare_timeout: true });
  await exactTree(f.api, {}, from, to);
  const changed = fixture([entry('script.sh')], [entry('script.sh', '1'.repeat(40), '100755')], { compare_timeout: true });
  await assert.rejects(exactTree(changed.api, {}, from, to), /Release content differs/);
});
