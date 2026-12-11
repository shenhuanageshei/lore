// plugin/dsh/test/resolve.test.mjs —— resolveRepoRoot 纯函数（计划 §7.19.3 第 1 步）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { isAbsolute, normalize, resolve } from 'node:path';
import { isRepoArgInvalid, isRepoArgMissing, resolveRepoRoot } from '../lib/resolve.mjs';

test('resolveRepoRoot: 显式绝对 repo → 归一化后原样返回', () => {
  const got = resolveRepoRoot({ repoArg: 'G:/Code/lore/', agentCwd: 'G:/elsewhere' });
  assert.equal(got, normalize('G:/Code/lore/'));
  assert.equal(isAbsolute(got), true);
});

test('resolveRepoRoot: 相对 repo 相对宿主会话 cwd 解析（cwd 优先于任何进程目录）', () => {
  const cwd = 'G:/Code/some-project';
  assert.equal(resolveRepoRoot({ repoArg: 'sub/dir', agentCwd: cwd }), resolve(cwd, 'sub/dir'));
});

test('resolveRepoRoot: 相对 repo 但没有 cwd → null（不偷偷用 process.cwd 当锚）', () => {
  assert.equal(resolveRepoRoot({ repoArg: 'sub/dir', agentCwd: null }), null);
});

test('resolveRepoRoot: 无 repo → 用 cwd', () => {
  assert.equal(resolveRepoRoot({ agentCwd: 'G:/Code/x' }), resolve('G:/Code/x'));
});

test('resolveRepoRoot: repo 与 cwd 都没有 → null（绝不回落 process.cwd）', () => {
  assert.equal(resolveRepoRoot({}), null);
  assert.equal(resolveRepoRoot({ repoArg: '   ', agentCwd: '   ' }), null);
  assert.equal(resolveRepoRoot(), null);
});

test('resolveRepoRoot: 非法 repo（数字/对象等非字符串）→ null，不回落 cwd', () => {
  const cwd = 'G:/Code/some-project';
  for (const repoArg of [123, 0, {}, [], true, false]) {
    assert.equal(
      resolveRepoRoot({ repoArg, agentCwd: cwd }),
      null,
      'repo=' + JSON.stringify(repoArg) + ' 是非法参数，不得当成「未提供」回落到 cwd',
    );
  }
});

test('resolveRepoRoot: repo 为 null / undefined 仍算「未提供」→ 用 cwd（行为不变）', () => {
  const cwd = 'G:/Code/some-project';
  assert.equal(resolveRepoRoot({ repoArg: null, agentCwd: cwd }), resolve(cwd));
  assert.equal(resolveRepoRoot({ repoArg: undefined, agentCwd: cwd }), resolve(cwd));
});

test('isRepoArgInvalid: 非字符串的显式值才算非法（null/undefined 是「未提供」）', () => {
  for (const repoArg of [123, 0, {}, [], true, false]) {
    assert.equal(isRepoArgInvalid(repoArg), true, 'repo=' + JSON.stringify(repoArg) + ' 应判非法');
  }
  for (const repoArg of [null, undefined, '', 'sub/dir', '/abs/x']) {
    assert.equal(isRepoArgInvalid(repoArg), false, 'repo=' + JSON.stringify(repoArg) + ' 不是非法参数');
  }
});

test('isRepoArgMissing: null/undefined/纯空白算缺省，其余（含非字符串）算显式给出', () => {
  for (const repoArg of [null, undefined, '', '   ']) {
    assert.equal(isRepoArgMissing(repoArg), true, 'repo=' + JSON.stringify(repoArg) + ' 应算缺省');
  }
  for (const repoArg of ['sub/dir', '/abs/x', 0, 123, {}]) {
    assert.equal(isRepoArgMissing(repoArg), false, 'repo=' + JSON.stringify(repoArg) + ' 应算显式给出');
  }
});
