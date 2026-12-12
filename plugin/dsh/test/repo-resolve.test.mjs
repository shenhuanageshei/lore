// plugin/dsh/test/repo-resolve.test.mjs —— 计划 §7.32-A（t-72 / t-60）自动寻仓链。
//
// 覆盖解析顺序的五档（返回 resolvedBy，便于诊断「这次读的是哪个仓、走的是哪一档」）：
//   ① 显式 repo 参数 → 'arg'（既有三种错误文案不变）；
//   ② 会话 cwd **逐级向上**找 .lore → 未登记目录 'updir' / 已登记仓 'registry'（最长前缀）；跳过 ~/.lore；
//   ③ cwd 落在已登记仓目录内 → 'registry'（**最长前缀**，嵌套仓取更深的）；
//   ④ 配置 loreRoot（目录含 .lore / 一层子目录含 .lore / 直接 .lore 路径）→ 'loreRoot'；
//   ⑤ 全落空 → 报错**列出已登记仓**（最多 8 条含名字）并提示传 repo 或先 init；
//      **注册表有条目但 .lore 已失效**时另给一档文案（§7.33 #12）。
// 另：注册表坏 JSON / 不存在 → 当空表、不抛错。
//
// 全部用系统临时目录（mkdtempSync），跑完即删；不读本机真实 ~/.lore。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { makeLoreTools, MAX_REPO_CANDIDATES, repoMissingMessage, resolveLoreTarget } from '../lib/tools.mjs';
import { createFixture } from './helpers/fixture.mjs';

function tempDir(prefix = 'dsh-lore-resolve-') {
  return mkdtempSync(join(tmpdir(), prefix));
}

// 造一个「像仓」的目录：<root>/.lore 存在。返回注册表条目形状。
function makeRepo(name) {
  const root = tempDir('dsh-lore-repo-');
  mkdirSync(join(root, '.lore'), { recursive: true });
  return { name, root, loreDir: join(root, '.lore') };
}

function writeRegistry(reposPath, entries) {
  mkdirSync(dirname(reposPath), { recursive: true });
  writeFileSync(reposPath, JSON.stringify(entries));
}

function cleanup(dirs) {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
}

const execIn = (cwd) => ({ agent: { session: { header: { cwd } } } });
const byName = (tools) => Object.fromEntries(tools.map((tool) => [tool.name, tool]));

test('S1 寻仓①：显式 repo 参数 → resolvedBy=arg（既有语义不变）', () => {
  const repo = makeRepo('explicit');
  const emptyRegistry = join(tempDir(), 'repos.json');
  try {
    const target = resolveLoreTarget({ repoArg: repo.root, agentCwd: null, reposPath: emptyRegistry });
    assert.deepEqual(target, { loreDir: repo.loreDir, resolvedBy: 'arg' });
    assert.equal(resolveLoreTarget({ repoArg: 123, reposPath: emptyRegistry }).error, 'repo-invalid');
    assert.equal(resolveLoreTarget({ repoArg: 'relative/sub', agentCwd: null, reposPath: emptyRegistry }).error, 'repo-unresolved');
  } finally {
    cleanup([repo.root, dirname(emptyRegistry)]);
  }
});

// 计划 §7.32-A 第 2 条 / §7.33 #1：② 是「cwd 起**逐级向上**找 .lore」，不是只看 cwd/.lore。
// 本用例锁两条：① cwd 自带 .lore → updir；② cwd 在**未登记**仓的子目录 → 向上命中（updir）。
test('S1 寻仓②：逐级向上找 .lore —— cwd 自带 → updir；cwd 在未登记仓的深层子目录 → 也向上命中', () => {
  const repo = makeRepo('cwded');
  const emptyRegistry = join(tempDir(), 'repos.json');
  try {
    const target = resolveLoreTarget({ agentCwd: repo.root, reposPath: emptyRegistry });
    assert.deepEqual(target, { loreDir: repo.loreDir, resolvedBy: 'updir' });

    // §7.33 #1 的新用例：cwd 落在**未登记**仓的子目录，仍要向上命中那个 .lore（旧实现只看 cwd/.lore，
    // 于是八个工具在这种目录里一律报「找不到仓库」）。
    const sub = join(repo.root, 'src', 'deep');
    mkdirSync(sub, { recursive: true });
    const upward = resolveLoreTarget({ agentCwd: sub, reposPath: emptyRegistry });
    assert.equal(upward.resolvedBy, 'updir', '未登记仓的子目录也必须向上命中');
    assert.equal(upward.loreDir, repo.loreDir);
  } finally {
    cleanup([repo.root, dirname(emptyRegistry)]);
  }
});

// 注册表根（~/.lore = defaultReposPath() 的父目录）不是任何项目的 loreDir：向上找时必须跳过它，
// 否则 home 之下任意目录都会被解析成它，「列出已登记仓」的可操作提示永远出不来（§7.33 #1 副作用）。
test('S1 寻仓②：向上找跳过注册表根（~/.lore 不是项目仓）', () => {
  const homeDir = tempDir('dsh-lore-fakehome-');
  const cwd = join(homeDir, 'AppData', 'Local', 'Temp', 'work');
  mkdirSync(cwd, { recursive: true });
  mkdirSync(join(homeDir, '.lore'), { recursive: true });
  const emptyRegistry = join(homeDir, '.lore', 'repos.json');
  try {
    const target = resolveLoreTarget({
      agentCwd: cwd,
      reposPath: emptyRegistry,
      loreRoot: null,
    });
    assert.notEqual(target.loreDir, join(homeDir, '.lore'), '绝不该把注册表根当成项目仓');
    assert.equal(target.error, 'repo-missing');
  } finally {
    cleanup([homeDir]);
  }
});

test('S1 寻仓③：cwd 落在已登记仓子目录 → resolvedBy=registry（最长前缀，嵌套仓取更深的那一个）', () => {
  const outer = makeRepo('outer');
  const innerRoot = join(outer.root, 'nested');
  mkdirSync(join(innerRoot, '.lore'), { recursive: true });
  const inner = { name: 'inner', root: innerRoot, loreDir: join(innerRoot, '.lore') };
  const reposPath = join(tempDir(), 'repos.json');
  try {
    writeRegistry(reposPath, [
      { name: outer.name, loreDir: outer.loreDir },
      { name: inner.name, loreDir: inner.loreDir },
    ]);

    const plainSub = join(outer.root, 'src', 'deep');
    mkdirSync(plainSub, { recursive: true });
    const plain = resolveLoreTarget({ agentCwd: plainSub, reposPath });
    assert.equal(plain.resolvedBy, 'registry');
    assert.equal(plain.loreDir, outer.loreDir, '普通子目录命中外层仓');

    const nestedSub = join(innerRoot, 'src', 'deep');
    mkdirSync(nestedSub, { recursive: true });
    const nested = resolveLoreTarget({ agentCwd: nestedSub, reposPath });
    assert.equal(nested.resolvedBy, 'registry');
    assert.equal(nested.loreDir, inner.loreDir, '嵌套仓子目录必须命中**更长前缀**的 inner，而不是 outer');
  } finally {
    cleanup([outer.root, dirname(reposPath)]);
  }
});

test('S1 寻仓④：配置 loreRoot → resolvedBy=loreRoot（目录 / 一层子目录 / 直接 .lore 三种形态）', () => {
  const direct = makeRepo('root-direct');
  const parent = tempDir('dsh-lore-loreroot-');
  const childRoot = join(parent, 'child-repo');
  mkdirSync(join(childRoot, '.lore'), { recursive: true });
  const emptyRegistry = join(tempDir(), 'repos.json');
  try {
    const viaDirectory = resolveLoreTarget({ agentCwd: null, loreRoot: direct.root, reposPath: emptyRegistry });
    assert.deepEqual(viaDirectory, { loreDir: direct.loreDir, resolvedBy: 'loreRoot' });

    const viaChild = resolveLoreTarget({ agentCwd: null, loreRoot: parent, reposPath: emptyRegistry });
    assert.deepEqual(viaChild, { loreDir: join(childRoot, '.lore'), resolvedBy: 'loreRoot' });

    const viaLorePath = resolveLoreTarget({ agentCwd: null, loreRoot: direct.loreDir, reposPath: emptyRegistry });
    assert.deepEqual(viaLorePath, { loreDir: direct.loreDir, resolvedBy: 'loreRoot' });
  } finally {
    cleanup([direct.root, parent, dirname(emptyRegistry)]);
  }
});

test('S1 寻仓：非仓目录且四档全落空 → 报错列出已登记仓（最多 8 条含名字）', () => {
  const cwd = tempDir('dsh-lore-nonrepo-');
  const reposPath = join(tempDir(), 'repos.json');
  const repos = [];
  try {
    for (let i = 0; i < MAX_REPO_CANDIDATES + 1; i++) repos.push(makeRepo('cand' + i));
    writeRegistry(reposPath, repos.map((repo) => ({ name: repo.name, loreDir: repo.loreDir })));

    const target = resolveLoreTarget({ agentCwd: cwd, reposPath });
    assert.equal(target.error, 'repo-missing');
    assert.equal(target.candidates.length, MAX_REPO_CANDIDATES + 1, '候选清单不截断（文案层才限 8 条）');

    const message = repoMissingMessage(target.candidates);
    assert.match(message, /repo=<项目根>/, '基础句逐字保留');
    for (const repo of repos.slice(0, MAX_REPO_CANDIDATES)) {
      assert.match(message, new RegExp(repo.name), '前 8 个仓必须含名字：' + repo.name);
    }
    assert.doesNotMatch(message, new RegExp(repos[MAX_REPO_CANDIDATES].name), '第 9 个不列名字（最多 8 条）');
    assert.match(message, new RegExp('等 ' + repos.length + ' 个'), '超出时给出总数（不静默截断）');
  } finally {
    cleanup([cwd, dirname(reposPath), ...repos.map((repo) => repo.root)]);
  }
});

test('S1 寻仓：注册表坏 JSON / 不存在 → 当空表，不抛错', () => {
  const cwd = tempDir('dsh-lore-badreg-');
  const homeDir = tempDir('dsh-lore-badreg-home-');
  try {
    const badPath = join(homeDir, 'repos.json');
    writeFileSync(badPath, '{bad json');
    const bad = resolveLoreTarget({ agentCwd: cwd, reposPath: badPath });
    assert.equal(bad.error, 'repo-missing');
    assert.deepEqual(bad.candidates, []);
    assert.match(repoMissingMessage(bad.candidates), /本机还没有登记任何 lore 仓/);

    const missing = resolveLoreTarget({ agentCwd: cwd, reposPath: join(homeDir, 'nope.json') });
    assert.equal(missing.error, 'repo-missing');
    assert.deepEqual(missing.candidates, []);
  } finally {
    cleanup([cwd, homeDir]);
  }
});

// 计划 §7.33 #12：第⑤档必须分清「没登记过」与「登记过但 .lore 已失效」。
// listRepos 会过滤失效条目（候选为空），所以失效条数要单独数（staleRegistryCount）并交给文案层。
test('S1 寻仓⑤：注册表有条目但目录不存在 → 说「登记已失效」，不说「还没登记任何仓」', async () => {
  const cwd = tempDir('dsh-lore-stale-cwd-');
  const homeDir = tempDir('dsh-lore-stale-home-');
  const reposPath = join(homeDir, 'repos.json');
  const gone = join(homeDir, 'gone-repo', '.lore');
  try {
    writeFileSync(reposPath, JSON.stringify([{ name: 'gone', loreDir: gone }]));

    const target = resolveLoreTarget({ agentCwd: cwd, reposPath });
    assert.equal(target.error, 'repo-missing');
    assert.deepEqual(target.candidates, [], '失效条目被过滤掉（候选为空）');
    assert.equal(target.staleCount, 1, '但要报出「有 1 条登记已失效」');

    const message = repoMissingMessage(target.candidates, { staleCount: target.staleCount });
    assert.match(message, /已不存在/, '必须说明 .lore 目录已不存在');
    assert.match(message, /移除登记/, '必须给出可执行出口（重新 init 或从面板移除登记）');
    assert.doesNotMatch(message, /本机还没有登记任何 lore 仓/, '绝不冒充「从没登记过」');

    // 工具层接线：错误文本走同一份文案（带工具名前缀）。
    const t = byName(makeLoreTools({ reposPath }));
    const text = await t.lore_map.execute({}, execIn(cwd));
    assert.ok(text.startsWith('lore_map: '));
    assert.match(text, /已不存在/);
    assert.doesNotMatch(text, /本机还没有登记任何 lore 仓/);

    // 对照：注册表真的空 → 仍是既有文案（不误报失效）。
    writeFileSync(reposPath, '[]');
    const fresh = resolveLoreTarget({ agentCwd: cwd, reposPath });
    assert.equal(fresh.staleCount, 0);
    assert.match(repoMissingMessage(fresh.candidates, { staleCount: fresh.staleCount }), /本机还没有登记任何 lore 仓/);
  } finally {
    cleanup([cwd, homeDir]);
  }
});

// 工具层的两处接线（防止「纯函数改了、runTool 没接」）：
//   ① 命中时载荷带 resolvedBy；② 全落空时错误文本带候选仓名字与可操作提示。
test('S1 工具层：registry 命中把 resolvedBy 写进载荷；全落空时错误文本列出候选', async () => {
  const fx = createFixture({ moduleId: 'lib/a.js' });
  const registryHome = tempDir('dsh-lore-toolreg-');
  const reposPath = join(registryHome, 'repos.json');
  try {
    writeRegistry(reposPath, [{ name: 'fixture-repo', loreDir: fx.lore }]);
    const sub = join(fx.root, 'src', 'deep');
    mkdirSync(sub, { recursive: true });

    const t = byName(makeLoreTools({ reposPath }));
    const map = JSON.parse(await t.lore_map.execute({}, execIn(sub)));
    assert.equal(map.resolvedBy, 'registry');
    assert.deepEqual(map.modules.map((m) => m.id), ['lib/a.js']);

    const nonRepo = tempDir('dsh-lore-toolmiss-');
    try {
      const text = await t.lore_map.execute({}, execIn(nonRepo));
      assert.ok(text.startsWith('lore_map: '), '错误文本带工具名前缀');
      assert.match(text, /repo=<项目根>/);
      assert.match(text, /fixture-repo/, '全落空时必须列出已登记仓的名字');
    } finally {
      rmSync(nonRepo, { recursive: true, force: true });
    }
  } finally {
    cleanup([fx.root, registryHome]);
  }
});
