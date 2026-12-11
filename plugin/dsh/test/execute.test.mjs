// plugin/dsh/test/execute.test.mjs —— 执行级用例（计划 §7.19.5 验收 2）。
//
// 假 exec（含 agent.session.header.cwd）+ 夹具 .lore/（map.json / glossary.json / manifest / 页面）
// → 逐个调八个工具的 execute，断言返回文本非空且形状可解析。
// 只读以**写盘探针**为主证据：执行前后对夹具目录做逐字节快照（含目录项与内容哈希）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import {
  makeLoreTools, REPO_INVALID_MESSAGE, REPO_MISSING_MESSAGE, REPO_UNRESOLVED_MESSAGE,
} from '../lib/tools.mjs';
import { createEmptyRepo, createFixture } from './helpers/fixture.mjs';

const execIn = (cwd) => ({ agent: { session: { header: { cwd } } } });
const byName = (tools) => Object.fromEntries(tools.map(t => [t.name, t]));

// 逐字节 + 目录项快照：新增/删除/改名/同大小原地改写都能被抓到。
function snapshot(dir) {
  const out = {};
  const walk = (current, rel) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const abs = join(current, entry.name);
      const key = rel ? rel + '/' + entry.name : entry.name;
      if (entry.isDirectory()) {
        out[key + '/'] = 'dir';
        walk(abs, key);
      } else {
        out[key] = createHash('sha256').update(readFileSync(abs)).digest('hex');
      }
    }
  };
  walk(dir, '');
  return out;
}

test('八个工具 execute({}) 都返回非空文本（不抛错）', async () => {
  const fx = createFixture();
  try {
    const tools = makeLoreTools({});
    assert.equal(tools.length, 8);
    for (const tool of tools) {
      const text = await tool.execute({}, execIn(fx.root));
      assert.equal(typeof text, 'string', tool.name + ' 必须返回字符串');
      assert.ok(text.length > 0, tool.name + ' 返回了空文本');
    }
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

test('执行级：夹具 .lore 下六个既有工具各自返回预期形状', async () => {
  const MODULE = 'lib/a.js';
  const fx = createFixture({ moduleId: MODULE });
  try {
    const t = byName(makeLoreTools({}));
    const exec = execIn(fx.root);

    const graph = JSON.parse(await t.lore_graph.execute({}, exec));
    assert.ok(Array.isArray(graph.modules), 'lore_graph 应有 modules');
    assert.equal(graph.modules[0].id, MODULE);
    assert.ok(Array.isArray(graph.layers), 'lore_graph 应有 layers');

    const map = JSON.parse(await t.lore_map.execute({}, exec));
    assert.deepEqual(map.modules.map(m => m.id), [MODULE]);
    assert.ok(Array.isArray(map.edges));
    assert.ok(Array.isArray(map.tour));

    const tour = JSON.parse(await t.lore_tour.execute({}, exec));
    assert.equal(tour.steps.length, 1);
    assert.equal(tour.steps[0].module, MODULE);

    const glossary = JSON.parse(await t.lore_glossary.execute({}, exec));
    assert.equal(glossary.terms.length, 1);
    assert.equal(glossary.terms[0].term, '原子');
    assert.equal(glossary.count, 1);

    const page = JSON.parse(await t.lore_page.execute({ id: MODULE }, exec));
    assert.equal(page.id, 'page:component/' + MODULE);
    assert.match(page.content, /## 01 一句话/);
    assert.deepEqual(page.sections, ['01 一句话', '02 类比']);

    const sectioned = JSON.parse(await t.lore_page.execute({ id: MODULE, section: '02 类比' }, exec));
    assert.match(sectioned.content, /像一本账本/);
    assert.doesNotMatch(sectioned.content, /一句话说明/);

    const ask = JSON.parse(await t.lore_ask.execute({ query: MODULE }, exec));
    assert.equal(ask.hits.length, 1);
    assert.equal(ask.hits[0].id, 'page:component/' + MODULE);

    const graphModule = JSON.parse(await t.lore_graph.execute({ module: MODULE }, exec));
    assert.equal(graphModule.id, MODULE, '单模块查询返回该模块节点（moduleNeighbors 的 id）');
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

test('显式 repo 参数优先于宿主会话 cwd', async () => {
  const cwdFixture = createFixture({ moduleId: 'lib/a.js' });
  const repoFixture = createFixture({ moduleId: 'lib/other.js' });
  try {
    const t = byName(makeLoreTools({}));
    const map = JSON.parse(await t.lore_map.execute({ repo: repoFixture.root }, execIn(cwdFixture.root)));
    assert.deepEqual(map.modules.map(m => m.id), ['lib/other.js'], '必须读 repo 指定的项目，而不是 cwd 的那个');
  } finally {
    rmSync(cwdFixture.root, { recursive: true, force: true });
    rmSync(repoFixture.root, { recursive: true, force: true });
  }
});

test('非法 repo（数字 / 对象）→ 「repo 必须是字符串路径」提示，不回落到 cwd', async () => {
  const MODULE = 'lib/a.js';
  const fx = createFixture({ moduleId: MODULE });
  try {
    const tools = makeLoreTools({ loreRoot: fx.root });
    const exec = execIn(fx.root);
    for (const tool of tools) {
      for (const repo of [123, {}]) {
        const text = await tool.execute({ repo, id: MODULE, query: MODULE, module: MODULE }, exec);
        assert.equal(typeof text, 'string', tool.name + ' 必须返回字符串');
        assert.equal(text, REPO_INVALID_MESSAGE, tool.name + ' 必须返回可识别的非法参数提示');
        assert.match(text, /repo 必须是字符串路径/);
        assert.doesNotMatch(text, /lib\/a\.js/, tool.name + ' 不得回落到 cwd（或 loreRoot）的数据');
      }
    }
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

test('缺 cwd（且没有 repo / loreRoot）→ 一句人话提示，不抛错', async () => {
  const tools = makeLoreTools({});
  for (const tool of tools) {
    const text = await tool.execute({}, {});
    assert.equal(text, REPO_MISSING_MESSAGE, tool.name + ' 必须返回固定提示');
    assert.match(text, /repo=<项目根>/);
    assert.equal(await tool.execute({}, undefined), REPO_MISSING_MESSAGE);
  }
});

test('makeLoreTools({loreRoot}) 是可选的显式默认项目根（仅在无 repo / 无 cwd 时兜底）', async () => {
  const fx = createFixture({ moduleId: 'lib/rooted.js' });
  try {
    const t = byName(makeLoreTools({ loreRoot: fx.root }));
    const map = JSON.parse(await t.lore_map.execute({}, {}));
    assert.deepEqual(map.modules.map(m => m.id), ['lib/rooted.js']);
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

test('显式相对 repo + 无 cwd + 有 loreRoot → 可区分提示，且绝不改用 loreRoot 的项目', async () => {
  const MODULE = 'lib/a.js';
  const fx = createFixture({ moduleId: MODULE });
  try {
    const tools = makeLoreTools({ loreRoot: fx.root });
    for (const tool of tools) {
      const text = await tool.execute(
        { repo: 'relative/sub', id: MODULE, query: MODULE, module: MODULE },
        {},
      );
      assert.equal(
        text,
        REPO_UNRESOLVED_MESSAGE,
        tool.name + ' 必须返回「相对路径 + 无 cwd」的可区分提示（不得静默改用 loreRoot）',
      );
      assert.match(text, /相对路径/);
      assert.doesNotMatch(text, /lib\/a\.js/, tool.name + ' 不得落到 loreRoot 的数据');
    }
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

test('缺索引：返回既有 notice 文本，不抛错、不自动建索引', async () => {
  const empty = createEmptyRepo();
  try {
    const t = byName(makeLoreTools({}));
    const exec = execIn(empty.root);
    for (const name of ['lore_graph', 'lore_map', 'lore_tour']) {
      const payload = JSON.parse(await t[name].execute({}, exec));
      assert.match(payload.notice, /map\.json 还没生成/, name);
    }
    assert.match(JSON.parse(await t.lore_glossary.execute({}, exec)).notice, /glossary\.json 还没生成/);
    assert.match(JSON.parse(await t.lore_page.execute({ id: 'lib/a.js' }, exec)).notice, /\.manifest\.json 还没生成/);
    assert.deepEqual(JSON.parse(await t.lore_ask.execute({ query: 'x' }, exec)).hits, []);
    assert.equal(existsSync(join(empty.root, '.lore')), false, '插件不得自动建索引目录');
  } finally {
    rmSync(empty.root, { recursive: true, force: true });
  }
});

test('缺 map.json（索引目录已存在）→ 地图类工具 notice，页面类工具照常可用', async () => {
  const fx = createFixture({ moduleId: 'lib/b.js' });
  try {
    rmSync(join(fx.lore, 'map.json'));
    const t = byName(makeLoreTools({}));
    const exec = execIn(fx.root);
    const map = JSON.parse(await t.lore_map.execute({}, exec));
    assert.match(map.notice, /map\.json 还没生成/);
    const page = JSON.parse(await t.lore_page.execute({ id: 'lib/b.js' }, exec));
    assert.match(page.content, /## 01 一句话/);
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

test('只读：六个既有工具执行前后夹具目录逐字节不变（写盘探针零调用）', async () => {
  const MODULE = 'lib/a.js';
  const fx = createFixture({ moduleId: MODULE });
  try {
    const t = byName(makeLoreTools({}));
    const exec = execIn(fx.root);
    const before = snapshot(fx.root);

    // 覆盖只读承诺里最容易破功的一条：整档读（历史上会写 .lore/.state/reads.json）。
    await t.lore_graph.execute({}, exec);
    await t.lore_map.execute({}, exec);
    await t.lore_map.execute({ module: MODULE }, exec);
    await t.lore_tour.execute({}, exec);
    await t.lore_page.execute({ id: MODULE }, exec);
    await t.lore_page.execute({ id: MODULE, view: 'full' }, exec);
    await t.lore_page.execute({ id: MODULE, view: 'agent' }, exec);
    await t.lore_ask.execute({ query: MODULE }, exec);
    await t.lore_glossary.execute({}, exec);

    const after = snapshot(fx.root);
    assert.deepEqual(after, before, '插件代码不得写盘/建目录');
    assert.equal(existsSync(join(fx.lore, '.state')), false, '不得创建 .lore/.state（读态是写盘）');
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});
