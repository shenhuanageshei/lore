// plugin/dsh/test/execute.test.mjs —— 执行级用例（计划 §7.19.5 验收 2）。
//
// 假 exec（含 agent.session.header.cwd）+ 夹具 .lore/（map.json / glossary.json / manifest / 页面）
// → 逐个调八个工具的 execute，断言返回文本非空且形状可解析。
// 只读以**写盘探针**为主证据：执行前后对夹具目录做逐字节快照（含目录项与内容哈希）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  makeLoreTools, repoMissingMessage, REPO_INVALID_MESSAGE, REPO_UNRESOLVED_MESSAGE,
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

// console.warn 捕获（计划 §7.23.1：输入错误不 warn、意外异常恰一行 warn）。
async function captureWarn(fn) {
  const original = console.warn;
  const lines = [];
  console.warn = (...args) => { lines.push(args.map(String).join(' ')); };
  try { await fn(); } finally { console.warn = original; }
  return lines;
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
    const tools = makeLoreTools({});
    const exec = execIn(fx.root);
    for (const tool of tools) {
      for (const repo of [123, {}]) {
        const text = await tool.execute({ repo, id: MODULE, query: MODULE, module: MODULE }, exec);
        assert.equal(typeof text, 'string', tool.name + ' 必须返回字符串');
        assert.equal(text, tool.name + ': ' + REPO_INVALID_MESSAGE, tool.name + ' 必须返回可识别的非法参数提示（带工具名前缀）');
        assert.match(text, /repo 必须是字符串路径/);
        assert.doesNotMatch(text, /lib\/a\.js/, tool.name + ' 不得回落到 cwd 的数据');
      }
    }
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

// 计划 §7.32-A 第⑤档：四档全落空时不再只是一句固定提示，而是**列出已登记仓**（最多 8 条含名字）
// 并提示可传 repo 或先 init。这里用空注册表（reposPath 指向不存在文件）保持确定性，
// 「有登记仓时列出候选」的用例在 repo-resolve.test.mjs。
test('缺 cwd（且没有 repo）→ 可操作提示（带候选清单格式），不抛错', async () => {
  const reposPath = join(tmpdir(), 'dsh-lore-no-registry-' + process.pid + '.json');
  const tools = makeLoreTools({ reposPath });
  const expected = repoMissingMessage([]);
  for (const tool of tools) {
    const text = await tool.execute({}, {});
    assert.equal(text, tool.name + ': ' + expected, tool.name + ' 必须返回固定提示（带工具名前缀）');
    assert.match(text, /repo=<项目根>/);
    assert.match(text, /本机还没有登记任何 lore 仓/);
    assert.equal(await tool.execute({}, undefined), tool.name + ': ' + expected);
  }
});

// 计划 §7.32-A（t-72）：loreRoot **已启用**（第④档；原 §7.23.1 的「本期忽略」告警删除）。
// 优先级写死：显式 repo > cwd 自带 .lore > 已登记仓 > loreRoot > 报错；本用例锁「cwd 优先」与「无 cwd 时兜底」。
test('makeLoreTools({loreRoot}) 已启用：零告警；cwd 自带 .lore 优先，无 cwd 时按 loreRoot 命中（resolvedBy=loreRoot）', async () => {
  const rooted = createFixture({ moduleId: 'lib/rooted.js' });
  const cwded = createFixture({ moduleId: 'lib/cwded.js' });
  try {
    let t;
    const warns = await captureWarn(async () => {
      t = byName(makeLoreTools({ loreRoot: rooted.root }));
    });
    assert.deepEqual(warns, [], 'loreRoot 启用后不得再有「本期忽略 loreRoot」告警');
    const map = JSON.parse(await t.lore_map.execute({}, execIn(cwded.root)));
    assert.deepEqual(map.modules.map(m => m.id), ['lib/cwded.js'], 'cwd 自带 .lore 先命中（第②档优先于第④档）');
    assert.equal(map.resolvedBy, 'updir');
    const fallback = JSON.parse(await t.lore_map.execute({}, {}));
    assert.deepEqual(fallback.modules.map(m => m.id), ['lib/rooted.js'], '无 cwd 时按 loreRoot 命中（第④档）');
    assert.equal(fallback.resolvedBy, 'loreRoot');

    const cleanWarns = await captureWarn(async () => { makeLoreTools({}); });
    assert.deepEqual(cleanWarns, [], '不传 loreRoot 不该有 warn（生产调用 makeLoreTools({}) 行为不变）');
  } finally {
    rmSync(rooted.root, { recursive: true, force: true });
    rmSync(cwded.root, { recursive: true, force: true });
  }
});

test('显式相对 repo + 无 cwd → 可区分提示（不静默换成别的项目）', async () => {
  const MODULE = 'lib/a.js';
  const fx = createFixture({ moduleId: MODULE });
  try {
    const tools = makeLoreTools({});
    for (const tool of tools) {
      const text = await tool.execute(
        { repo: 'relative/sub', id: MODULE, query: MODULE, module: MODULE },
        {},
      );
      assert.equal(
        text,
        tool.name + ': ' + REPO_UNRESOLVED_MESSAGE,
        tool.name + ' 必须返回「相对路径 + 无 cwd」的可区分提示（不得静默换项目）',
      );
      assert.match(text, /相对路径/);
      assert.doesNotMatch(text, /lib\/a\.js/, tool.name + ' 不得落到别的项目的数据');
    }
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

// 寻仓第②档要求 .lore **真实存在**才命中，所以「缺索引」= .lore 存在但没有索引文件
// （不是「项目根没有 .lore」——那属于第⑤档的候选清单错误）。
test('缺索引（.lore 存在但没有索引文件）：返回既有 notice 文本，不抛错、不自动建索引', async () => {
  const empty = createEmptyRepo();
  mkdirSync(empty.lore, { recursive: true });
  try {
    const t = byName(makeLoreTools({}));
    const exec = execIn(empty.root);
    for (const name of ['lore_graph', 'lore_map', 'lore_tour']) {
      const payload = JSON.parse(await t[name].execute({}, exec));
      assert.match(payload.notice, /map\.json 还没生成/, name);
      assert.equal(payload.resolvedBy, 'updir');
    }
    assert.match(JSON.parse(await t.lore_glossary.execute({}, exec)).notice, /glossary\.json 还没生成/);
    assert.match(JSON.parse(await t.lore_page.execute({ id: 'lib/a.js' }, exec)).notice, /\.manifest\.json 还没生成/);
    assert.deepEqual(JSON.parse(await t.lore_ask.execute({ query: 'x' }, exec)).hits, []);
    assert.deepEqual(readdirSync(empty.lore), [], '插件不得往 .lore 里写任何索引/缓存');
  } finally {
    rmSync(empty.root, { recursive: true, force: true });
  }
});

// 计划 §7.33 #5：resolvedBy 的预算判定必须按**各工具自己的上限**。
// lore_page 的上限是 20,000（lib/payloads.js 的 PAGE_LIMIT），聚合工具才是 6,000；
// 以前统一按 6,000 判，于是 6,000–20,000 的页面会把故障诊断字段白丢（页面内容本身没事）。
test('t-73 / #5：6,000–20,000 字符的页面仍带 resolvedBy（按 PAGE_LIMIT 判定，不再一刀切 6,000）', async () => {
  const fx = createFixture({ moduleId: 'lib/big.js' });
  try {
    // 夹具页本身很短：把它换成一份 >6,000 且 <20,000 的正经页面（含节标题，避免走单块截断分支）。
    const big = [
      '## 01 一句话',
      '',
      '这是 lib/big.js 的一句话说明。',
      '',
      '## 02 类比',
      '',
      '像一本很厚的账本。'.repeat(3),
      '',
      '## 03 机制',
      '',
      '说明文字 '.repeat(1400),
      '',
    ].join('\n');
    assert.ok(big.length > 6000 && big.length < 20000, '夹具必须落在 6,000–20,000 之间');
    writeFileSync(join(fx.lore, 'wiki', 'component', 'lib__big.js.md'), big);

    const t = byName(makeLoreTools({}));
    const text = await t.lore_page.execute({ id: 'lib/big.js' }, execIn(fx.root));
    const out = JSON.parse(text);
    assert.ok(JSON.stringify(out).length > 6000, '载荷确实超过聚合工具的 6,000 预算（否则本用例没覆盖到目标区间）');
    assert.ok(JSON.stringify(out).length <= 20000, '页面上限仍是 20,000');
    assert.equal(out.resolvedBy, 'updir', '页面预算内必须保留诊断字段（旧实现会在这里丢掉）');
    assert.equal(out.truncated, undefined, '还没到 20,000，不该有截断');
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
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

// ---------------------------------------------------------------------------
// 计划 §7.23.1（t-53）②：asText 的错误可诊断性——分类靠结构化标签（isInputError），不嗅文案。
// 错误文本带**工具名前缀**（前缀只在插件渲染层加，lib/payloads.js 的文案逐字不变）。
// ---------------------------------------------------------------------------

test('lore_page 未知页 → 文本以「lore_page: 」开头，且**不 warn**（输入错误命中 isInputError）', async () => {
  const fx = createFixture({ moduleId: 'lib/a.js' });
  try {
    const t = byName(makeLoreTools({}));
    const exec = execIn(fx.root);
    let text = null;
    const warns = await captureWarn(async () => {
      text = await t.lore_page.execute({ id: 'lib/nope.js' }, exec);
    });
    assert.equal(typeof text, 'string');
    assert.ok(text.startsWith('lore_page: '), '错误文本必须带工具名前缀：' + text);
    assert.match(text, /unknown page id: lib\/nope\.js/, '前缀之后是逐字不变的载荷错误文案');
    assert.deepEqual(warns, [], '调用方用错（输入错误）不产生 warn');

    // 其它输入错误分支同一口径（未知模块走 payloads 的「没有这个模块」文案）。
    let moduleText = null;
    const moduleWarns = await captureWarn(async () => {
      moduleText = await t.lore_map.execute({ module: 'lib/nope.js' }, exec);
    });
    assert.equal(moduleText, 'lore_map: unknown module: lib/nope.js');
    assert.deepEqual(moduleWarns, [], '未知模块（输入错误）同样不 warn');
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

test('意外异常（注入抛 TypeError 的 args 取值器，无 lore-input 标签）→ 文本带头 + warn 恰一行', async () => {
  const fx = createFixture({ moduleId: 'lib/a.js' });
  try {
    const t = byName(makeLoreTools({}));
    const exec = execIn(fx.root);
    const boom = { get id() { throw new TypeError('注入的意外异常'); } };
    let text = null;
    const warns = await captureWarn(async () => {
      text = await t.lore_page.execute(boom, exec);
    });
    assert.equal(text, 'lore_page: 注入的意外异常', '意外异常同样带工具名前缀');
    assert.equal(warns.length, 1, '意外异常恰一行 warn（不抛给宿主）');
    assert.match(warns[0], /lore_page/, 'warn 要点名工具');
    assert.match(warns[0], /TypeError/, 'warn 要能看出错误类型');

    // 非 Error 抛值走同一分支：文本带头、warn 恰一行（类型取 typeof）。
    const thrown = { get id() { throw 'boom-string'; } };
    let nonErrorText = null;
    const nonErrorWarns = await captureWarn(async () => {
      nonErrorText = await t.lore_page.execute(thrown, exec);
    });
    assert.equal(nonErrorText, 'lore_page: boom-string', '非 Error 抛值也带前缀 + 原样文本');
    assert.equal(nonErrorWarns.length, 1, '非 Error 恰一行 warn');
    assert.match(nonErrorWarns[0], /string/, 'warn 要能看出抛值类型');
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});
