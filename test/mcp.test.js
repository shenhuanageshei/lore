// test/mcp.test.js —— MCP 五工具（P4）：lore_tour / lore_map / lore_glossary / lore_page / lore_ask。
// lore_neighbors 删除，能力并入 lore_map（传 module 查上下游）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { DEFAULT_LIMIT } from '../lib/outcap.js';
import { EMPTY_GRAPH_NOTE, MAP_HINT } from '../lib/mapload.js';

const BT = String.fromCharCode(96);

const HOOK_PAGE = [
  '---', 'title: lib/hook.js', 'summary: 每次提交悄悄记一笔，不问你也不拦你。',
  'module: lib/hook.js', 'layer: 0', 'layer_name: 入口层', 'tour_step: 2',
  'code_sha: abc1234', 'last_updated: 2026-12-04', '---',
  '# lib/hook.js', '',
  '## 01 一句话', '', '提交完自动记一笔，不问你也不拦你。', '',
  '## 02 可以把它想成', '', '**超市收银条。** 出门自动打一张小票。', '',
  '这个比方在哪里不成立：收银条不会汇总成报表。', '',
  '## 03 30 秒看懂', '', '你敲 git commit 之后，git 会顺手执行一段脚本。', '',
  '## 04 它在全局里的位置', '', '| 关系 | 模块 |', '| --- | --- |', '| 它用谁 | lib/journal.js |', '',
  '## 05 入口与约定', '', '- 源文件：lib/hook.js', '',
  '## 06 坑与边界', '', '- 没装 hook 就完全不记。 doctor @ lib/doctor.js', '',
  '## 07 决策史', '', '- **临时分支不再触发主目录刷新** — 事故复盘。 (8b2c39a, 2026-11-30)', '',
  '## 08 本页用到的词', '', '- ' + BT + 'hook' + BT + ' —— git 提交后自动跑的脚本。',
].join('\n');

const CLI_PAGE = [
  '---', 'title: lib/cli.js', 'summary: 所有 lore 命令的总入口。',
  'module: lib/cli.js', 'layer: 0', 'layer_name: 入口层', '---',
  '# lib/cli.js', '',
  '## 01 一句话', '', '你敲的每一条 lore 命令都从这里进来。', '',
  '## 07 决策史', '', '- **让 map 先跑** — 先算地图再写页。 (abc1234, 2026-12-01)',
].join('\n');

const MAP = {
  version: 1,
  generated: { at: '2026-12-04T00:20:00+08:00', sha: '8b2c39a' },
  modules: [
    { id: 'lib/cli.js', layer: 0, layerName: '入口层', fanIn: 0, fanOut: 1, depth: 0, upstream: [], downstream: ['lib/hook.js'], sources: ['lib/cli.js'], extracted: true, entryScore: 4 },
    { id: 'lib/hook.js', layer: 0, layerName: '入口层', fanIn: 1, fanOut: 2, depth: 1, upstream: ['lib/cli.js', 'git'], downstream: ['lib/journal.js', 'lib/atom.js'], sources: ['lib/hook.js'], extracted: true, entryScore: 3 },
    { id: 'lib/journal.js', layer: 2, layerName: '基础层', fanIn: 1, fanOut: 0, depth: 2, upstream: ['lib/hook.js'], downstream: [], sources: ['lib/journal.js'], extracted: true, entryScore: 0 },
  ],
  edges: [
    { from: 'lib/cli.js', to: 'lib/hook.js', kind: 'import' },
    { from: 'lib/hook.js', to: 'lib/journal.js', kind: 'import' },
  ],
  entryPoints: [{ module: 'lib/cli.js', score: 4 }],
  tour: [
    { step: 1, module: 'lib/cli.js', why: '入口层 · 从这里顺着依赖读' },
    { step: 2, module: 'lib/hook.js', why: '每次提交悄悄记一笔' },
  ],
  unresolved: [{ file: 'lib/hook.js', specifier: './x', reason: '找不到对应文件' }],
};

const MANIFEST = {
  generated: 'g1',
  axes: [{
    id: 'component', label: 'Component', pages: [
      {
        id: 'lib/cli.js', module: 'lib/cli.js', title: 'lib/cli.js', summary: '所有 lore 命令的总入口。',
        path: 'component/lib__cli.js.md', layer: 0, tour_step: 1,
        sections: [{ heading: '01 一句话', number: '01', line: 8 }, { heading: '07 决策史', number: '07', line: 12 }],
      },
      {
        id: 'lib/hook.js', module: 'lib/hook.js', title: 'lib/hook.js', summary: '每次提交悄悄记一笔，不问你也不拦你。',
        path: 'component/lib__hook.js.md', layer: 0, tour_step: 2,
        sections: [
          { heading: '01 一句话', number: '01', line: 12 },
          { heading: '04 它在全局里的位置', number: '04', line: 20 },
          { heading: '06 坑与边界', number: '06', line: 28 },
          { heading: '07 决策史', number: '07', line: 32 },
        ],
      },
    ],
  }],
};

const GLOSSARY = {
  version: 1,
  terms: [
    { term: 'hook', plain: 'git 提交后自动跑的一小段脚本。', appearsIn: ['lib/hook.js'], source: 'code' },
    { term: '原子', plain: '一条最小的记录：什么时候、因为什么、改了哪个文件。', appearsIn: ['lib/hook.js'], source: 'metaphor' },
  ],
};

function setupRepo() {
  const root = mkdtempSync(join(tmpdir(), 'lore-mcp-'));
  const lore = join(root, '.lore');
  const wiki = join(lore, 'wiki');
  mkdirSync(join(wiki, 'component'), { recursive: true });
  writeFileSync(join(lore, 'map.json'), JSON.stringify(MAP, null, 2));
  writeFileSync(join(lore, 'glossary.json'), JSON.stringify(GLOSSARY, null, 2));
  writeFileSync(join(wiki, '.manifest.json'), JSON.stringify(MANIFEST, null, 2));
  writeFileSync(join(wiki, 'component', 'lib__hook.js.md'), HOOK_PAGE);
  writeFileSync(join(wiki, 'component', 'lib__cli.js.md'), CLI_PAGE);
  return root;
}

// 把多条 JSON-RPC 消息喂给 server（newline-delimited），收集所有回复行。
function rpc(root, messages) {
  return new Promise((resolve, reject) => {
    const srv = spawn('node', [join(process.cwd(), 'lib', 'mcp.js')], { cwd: root });
    let out = '';
    srv.stdout.on('data', d => { out += d.toString(); });
    srv.stderr.on('data', () => {});
    srv.on('error', reject);
    srv.on('close', () => {
      try { resolve(out.split('\n').filter(Boolean).map(l => JSON.parse(l))); }
      catch (e) { reject(e); }
    });
    for (const m of messages) srv.stdin.write(JSON.stringify(m) + '\n');
    srv.stdin.end();
  });
}

const call = (id, name, args = {}) => ({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } });
const payload = reply => JSON.parse(reply.result.content[0].text);

test('mcp: initialize + tools/list —— 五个工具；lore_neighbors 已删除', async () => {
  const root = setupRepo();
  try {
    const replies = await rpc(root, [
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05' } },
      { jsonrpc: '2.0', id: 2, method: 'tools/list' },
    ]);
    const byId = new Map(replies.map(r => [r.id, r]));
    assert.equal(byId.get(1).result.serverInfo.name, 'lore');
    assert.ok(byId.get(1).result.capabilities.tools);
    const tools = byId.get(2).result.tools;
    assert.deepEqual(tools.map(t => t.name).sort(), ['lore_ask', 'lore_glossary', 'lore_map', 'lore_page', 'lore_tour']);
    assert.ok(tools.every(t => t.inputSchema && t.inputSchema.type === 'object'));
    const desc = Object.fromEntries(tools.map(t => [t.name, t.description]));
    assert.match(desc.lore_tour, /路线/);
    assert.match(desc.lore_map, /上下游/);
    assert.match(desc.lore_glossary, /人话/);
    assert.match(desc.lore_page, /节/);
    assert.match(desc.lore_ask, /优先/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('mcp: lore_tour 返回路线（模块/层/why/页面键）+ 入口打分', async () => {
  const root = setupRepo();
  try {
    const replies = await rpc(root, [call(1, 'lore_tour')]);
    const tour = payload(replies[0]);
    assert.equal(tour.steps.length, 2);
    assert.deepEqual(tour.steps[0], {
      step: 1, module: 'lib/cli.js', layer: 0, layerName: '入口层',
      why: '入口层 · 从这里顺着依赖读', page: 'component/lib/cli.js',
    });
    assert.equal(tour.steps[1].page, 'component/lib/hook.js');
    assert.equal(tour.entryPoints[0].module, 'lib/cli.js');
    assert.match(tour.note, /前 3 步/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// 2026-12-09 评审 #2：hint 必须按 degradation 的**来源**选。lore_tour 的路线数据在 map.json、
// 页面键在 .manifest.json；只按工具名给 HINT.manifest，会把「地图坏了」的人指去重建页面索引。
test('mcp: lore_tour 的 hint 按降级来源选（map 侧 → lore map；manifest 侧 → sync finalize；都坏 → 两条都列）', async () => {
  // (a) 地图字段级降级（tour 仍在 → 走成功分支），manifest 完好
  const root = setupRepo();
  try {
    const map = JSON.parse(readFileSync(join(root, '.lore', 'map.json'), 'utf8'));
    delete map.entryPoints;                        // 字段缺失 → degradation，路线本身仍可用
    writeFileSync(join(root, '.lore', 'map.json'), JSON.stringify(map));
    const p = payload((await rpc(root, [call(1, 'lore_tour')]))[0]);
    assert.ok(p.degradation.some(line => /entryPoints/.test(line)), '先要有 map 侧降级行');
    assert.match(p.hint, /lore map/, 'map 侧的降级必须指到 lore map：' + p.hint);
    assert.doesNotMatch(p.hint, /sync finalize/, 'map 坏了不该让人去重建页面索引');
  } finally { rmSync(root, { recursive: true, force: true }); }

  // (b) manifest 坏了（地图完好）
  const root2 = setupRepo();
  try {
    writeFileSync(join(root2, '.lore', 'wiki', '.manifest.json'), '{"axes": [');
    const p = payload((await rpc(root2, [call(1, 'lore_tour')]))[0]);
    assert.match(p.hint, /sync finalize/, 'manifest 侧的降级必须指到 sync finalize：' + p.hint);
    assert.doesNotMatch(p.hint, /lore map/);
  } finally { rmSync(root2, { recursive: true, force: true }); }

  // (c) 两边都坏 → 混合文案，两条修复路径都列
  const root3 = setupRepo();
  try {
    writeFileSync(join(root3, '.lore', 'map.json'), '{"modules": [');
    writeFileSync(join(root3, '.lore', 'wiki', '.manifest.json'), '{"axes": [');
    const p = payload((await rpc(root3, [call(1, 'lore_tour')]))[0]);
    assert.match(p.hint, /lore map/);
    assert.match(p.hint, /sync finalize/);
  } finally { rmSync(root3, { recursive: true, force: true }); }
});

test('mcp: lore_map 全图（模块/层/边/未解析）；传 module 查上下游；未知模块 isError', async () => {
  const root = setupRepo();
  try {
    const replies = await rpc(root, [
      call(1, 'lore_map'),
      call(2, 'lore_map', { module: 'lib/hook.js' }),
      call(3, 'lore_map', { module: 'lib/ghost.js' }),
    ]);
    const byId = new Map(replies.map(r => [r.id, r]));
    const all = payload(byId.get(1));
    assert.equal(all.modules.length, 3);
    assert.deepEqual(all.layers.map(l => l.name), ['入口层', '基础层']);
    assert.equal(all.edges.length, 2);
    assert.equal(all.tour.length, 2);
    assert.equal(all.unresolved.length, 1);                       // 不静默丢
    assert.equal(all.modules[1].tourStep, 2);

    const single = payload(byId.get(2));
    assert.equal(single.id, 'lib/hook.js');
    assert.deepEqual(single.upstreamModules, ['lib/cli.js']);
    assert.deepEqual(single.externalUpstream, ['git']);
    assert.deepEqual(single.downstreamModules, ['lib/journal.js']);
    assert.equal(single.tourStep, 2);

    assert.equal(byId.get(3).result.isError, true);               // 未知模块明确报错
    assert.match(byId.get(3).result.content[0].text, /unknown module/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('mcp: lore_glossary 返回人话/来源/出现页；query 与 source 过滤', async () => {
  const root = setupRepo();
  try {
    const replies = await rpc(root, [
      call(1, 'lore_glossary'),
      call(2, 'lore_glossary', { query: '收银' }),
      call(3, 'lore_glossary', { query: '脚本' }),
      call(4, 'lore_glossary', { source: 'metaphor' }),
    ]);
    const byId = new Map(replies.map(r => [r.id, r]));
    const all = payload(byId.get(1));
    assert.equal(all.count, 2);
    assert.equal(all.terms.find(t => t.term === 'hook').source, 'code');
    assert.deepEqual(all.terms.find(t => t.term === 'hook').appearsIn, ['lib/hook.js']);

    assert.equal(payload(byId.get(2)).count, 0);                  // 不搜页面正文（那是 lore_ask 的事）
    assert.deepEqual(payload(byId.get(3)).terms.map(t => t.term), ['hook']);   // 搜人话
    assert.deepEqual(payload(byId.get(4)).terms.map(t => t.term), ['原子']);   // 按来源筛
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('mcp: lore_page 按模块 id / page: 取整页；按节取（07 / 7 / 决策史）；view=agent 省 token', async () => {
  const root = setupRepo();
  try {
    const replies = await rpc(root, [
      call(1, 'lore_page', { id: 'lib/hook.js' }),
      call(2, 'lore_page', { id: 'page:component/lib/hook.js', section: '07 决策史' }),
      call(3, 'lore_page', { id: 'lib/hook.js', section: '7' }),
      call(4, 'lore_page', { id: 'lib/hook.js', section: '决策史' }),
      call(5, 'lore_page', { id: 'lib/hook.js', view: 'agent' }),
      call(6, 'lore_page', { id: 'lib/ghost.js' }),
      call(7, 'lore_page', { id: 'lib/hook.js', section: '不存在' }),
    ]);
    const byId = new Map(replies.map(r => [r.id, r]));
    const full = payload(byId.get(1));
    assert.equal(full.id, 'page:component/lib/hook.js');
    assert.equal(full.path, 'component/lib__hook.js.md');
    assert.equal(full.module, 'lib/hook.js');
    assert.equal(full.layer, 0);
    assert.equal(full.tourStep, 2);
    assert.match(full.content, /## 01 一句话/);
    assert.deepEqual(full.sections, ['01 一句话', '04 它在全局里的位置', '06 坑与边界', '07 决策史']);

    for (const id of [2, 3, 4]) {
      const sec = payload(byId.get(id));
      assert.match(sec.content, /事故复盘/, 'id=' + id);
      assert.doesNotMatch(sec.content, /提交完自动记一笔/, 'id=' + id);   // 不串节
    }

    const agent = payload(byId.get(5));
    assert.match(agent.content, /## 01 一句话/);
    assert.match(agent.content, /## 06 坑与边界/);
    assert.doesNotMatch(agent.content, /超市收银条/);                  // 02 类比剥掉
    assert.match(agent.content, /决策史按需取/);                        // 07 指针

    assert.equal(byId.get(6).result.isError, true);
    assert.match(byId.get(6).result.content[0].text, /unknown page id/);
    assert.equal(byId.get(7).result.isError, true);
    assert.match(byId.get(7).result.content[0].text, /unknown section/);
    assert.match(byId.get(7).result.content[0].text, /07 决策史/);      // 报错时列出可用节
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// 旧 theme-deep 用例按新结构改写（不 skip、不删）：
// 旧时代 agent 靠 parent/kind 理解「这条主线属于哪个父页」；新 8 节页的等价语义是
// module（这页描述哪个模块）/ layer（第几层）/ tourStep（路线第几步）。
test('mcp: lore_ask 对新 8 节页返回 module/layer/tourStep（或旧页 parent/kind），节命中带切片', async () => {
  const root = setupRepo();
  try {
    const replies = await rpc(root, [
      call(1, 'lore_ask', { query: 'hook' }),
      call(2, 'lore_ask', { query: '决策史' }),
    ]);
    const byId = new Map(replies.map(r => [r.id, r]));
    const first = payload(byId.get(1));
    assert.ok(Array.isArray(first.hits), 'lore_ask 返回 { hits: [...] }（对象形状，不再是裸数组）');
    assert.equal('truncated' in first, false);        // 小仓不超预算 → 不加截断说明
    const hits = first.hits;
    const hook = hits.find(h => h.id === 'page:component/lib/hook.js');
    assert.ok(hook, '新页应被检索到');
    assert.equal(hook.module, 'lib/hook.js');       // 等价于 parent：这页描述哪个模块
    assert.equal(hook.layer, 0);                    // 等价于 kind：新结构用层表达位置
    assert.equal(hook.tourStep, 2);                 // 路线第几步
    assert.equal(hook.title, 'lib/hook.js');

    const sectionHit = payload(byId.get(2)).hits.find(h => h.id === 'page:component/lib/hook.js');
    assert.equal(sectionHit.section, '07 决策史');
    assert.match(sectionHit.slice, /事故复盘/);       // 切片直接带回
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('mcp: fresh clone（无 map/manifest）→ 引导 notice 而不是崩', async () => {
  const root = mkdtempSync(join(tmpdir(), 'lore-mcpempty-'));
  try {
    mkdirSync(join(root, '.lore', 'wiki'), { recursive: true });
    const replies = await rpc(root, [call(1, 'lore_tour'), call(2, 'lore_map'), call(3, 'lore_ask', { query: 'x' }), call(4, 'lore_page', { id: 'x' })]);
    const byId = new Map(replies.map(r => [r.id, r]));
    assert.match(payload(byId.get(1)).notice, /lore map/);
    assert.match(payload(byId.get(2)).notice, /lore map/);
    assert.match(payload(byId.get(3)).notice, /lore sync finalize/);
    assert.match(payload(byId.get(4)).notice, /lore sync finalize/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('mcp: lore_neighbors 已删除 → 未知工具 isError；坏行被忽略、未知方法回 JSON-RPC error', async () => {
  const root = setupRepo();
  try {
    const replies = await rpc(root, [
      call(1, 'lore_neighbors', { id: 'page:component/lib/hook.js' }),
      { jsonrpc: '2.0', id: 2, method: 'tools/bogus' },
    ]);
    const byId = new Map(replies.filter(r => r.id !== undefined).map(r => [r.id, r]));
    assert.equal(byId.get(1).result.isError, true);
    assert.match(byId.get(1).result.content[0].text, /unknown tool/);
    assert.equal(byId.get(2).error.code, -32601);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
// ---------------------------------------------------------------------------
// t-32（计划 §7.11）：被动提醒注入 + read-state。只写 .lore/.state/reads.json。
// ---------------------------------------------------------------------------

function rsPage(moduleId, summary) {
  return [
    '---', 'title: ' + moduleId, 'summary: ' + summary, 'module: ' + moduleId, '---', '# ' + moduleId, '',
    '## 01 一句话', '', summary, '',
    '## 07 决策史', '', '- **决策** — 原因。 (abc1234, 2026-12-09)', '',
  ].join('\n');
}

// A → B（A import B），lonely 没有任何邻居；三页都有 wiki 文件。
function readStateRepo() {
  const root = mkdtempSync(join(tmpdir(), 'lore-mcpreads-'));
  const lore = join(root, '.lore');
  const wiki = join(lore, 'wiki');
  mkdirSync(join(wiki, 'component'), { recursive: true });
  const map = {
    version: 1,
    generated: { at: '2026-12-09T00:00:00Z' },
    modules: [
      { id: 'lib/a.js', layer: 0, layerName: '入口层', fanIn: 0, fanOut: 1, depth: 0, upstream: [], downstream: ['lib/b.js'], sources: ['lib/a.js'], extracted: true },
      { id: 'lib/b.js', layer: 0, layerName: '入口层', fanIn: 1, fanOut: 0, depth: 1, upstream: ['lib/a.js'], downstream: [], sources: ['lib/b.js'], extracted: true },
      { id: 'lib/lonely.js', layer: 2, layerName: '基础层', fanIn: 0, fanOut: 0, depth: 1, upstream: [], downstream: [], sources: ['lib/lonely.js'], extracted: true },
    ],
    edges: [{ from: 'lib/a.js', to: 'lib/b.js', kind: 'import' }],
    entryPoints: [],
    tour: [],
    unresolved: [],
  };
  writeFileSync(join(lore, 'map.json'), JSON.stringify(map));
  writeFileSync(join(wiki, '.manifest.json'), JSON.stringify({
    generated: 'g',
    axes: [{ id: 'component', label: 'Component', pages: [
      { id: 'lib/a.js', module: 'lib/a.js', title: 'lib/a.js', summary: 'A 页', path: 'component/lib__a.js.md', layer: 0, sections: [{ heading: '01 一句话' }, { heading: '07 决策史' }] },
      { id: 'lib/b.js', module: 'lib/b.js', title: 'lib/b.js', summary: 'B 页', path: 'component/lib__b.js.md', layer: 0, sections: [{ heading: '01 一句话' }, { heading: '07 决策史' }] },
      { id: 'lib/lonely.js', module: 'lib/lonely.js', title: 'lib/lonely.js', summary: '孤页', path: 'component/lib__lonely.js.md', layer: 2, sections: [{ heading: '01 一句话' }] },
    ] }],
  }));
  // 没有 module 的页（索引 / 别的轴）：读态不得记它（pages 只收地图模块 id，见评审 #7）。
  const manifest = JSON.parse(readFileSync(join(wiki, '.manifest.json'), 'utf8'));
  manifest.axes.push({ id: 'docs', label: 'Docs', pages: [
    { id: 'guide', title: '指南', summary: '没有 module 的页', path: 'guide/guide.md', sections: [{ heading: '01 一句话' }] },
  ] });
  writeFileSync(join(wiki, '.manifest.json'), JSON.stringify(manifest));
  mkdirSync(join(wiki, 'guide'), { recursive: true });
  writeFileSync(join(wiki, 'guide', 'guide.md'), rsPage('guide', '这页不对应任何模块。'));
  writeFileSync(join(wiki, 'component', 'lib__a.js.md'), rsPage('lib/a.js', 'A 讲的是入口。'));
  writeFileSync(join(wiki, 'component', 'lib__b.js.md'), rsPage('lib/b.js', 'B 讲的是存储。'));
  writeFileSync(join(wiki, 'component', 'lib__lonely.js.md'), rsPage('lib/lonely.js', '没有邻居的孤页。'));
  return root;
}

const READS_PATH = (root) => join(root, '.lore', '.state', 'reads.json');
const readStateFile = (root) => JSON.parse(readFileSync(READS_PATH(root), 'utf8'));

test('mcp t-32: 整档读 A 注入未读邻居 B（why 非空）；读 B 后 B 不再出现', async () => {
  const root = readStateRepo();
  try {
    const replies = await rpc(root, [
      call(1, 'lore_page', { id: 'lib/a.js' }),
      call(2, 'lore_page', { id: 'lib/b.js' }),
      call(3, 'lore_page', { id: 'lib/a.js' }),
    ]);
    const byId = new Map(replies.map(r => [r.id, r]));
    const first = payload(byId.get(1));
    assert.deepEqual(first.relatedUnread, [{ id: 'page:component/lib/b.js', title: 'lib/b.js', why: '当前页 import 了它' }]);
    assert.ok(existsSync(READS_PATH(root)), '整档读要写读态');
    const state = readStateFile(root);
    assert.equal(state.pages['lib/a.js'].reads, 2, '三次里读了两次 A');
    assert.equal(state.pages['lib/b.js'].reads, 1);
    assert.equal(state.reminders['lib/a.js|lib/b.js'], 1, 'B 读过后不再提醒 → 关系计数停在 1');
    assert.equal('relatedUnread' in payload(byId.get(2)), false, 'B 的邻居 A 已整档读过 → 不注入');

    const third = payload(byId.get(3));
    assert.equal('relatedUnread' in third, false, 'B 已整档读过 → A 的提醒里不再出现 B');
    assert.equal(readStateFile(root).pages['lib/b.js'].reads, 1);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('mcp t-32: 每路径最多 2 次——连续三次整档读 A，第 1/2 次含 B、第 3 次不含', async () => {
  const root = readStateRepo();
  try {
    const replies = await rpc(root, [
      call(1, 'lore_page', { id: 'lib/a.js' }),
      call(2, 'lore_page', { id: 'lib/a.js' }),
      call(3, 'lore_page', { id: 'lib/a.js' }),
    ]);
    const byId = new Map(replies.map(r => [r.id, r]));
    for (const id of [1, 2]) {
      const p = payload(byId.get(id));
      assert.ok(Array.isArray(p.relatedUnread), 'id=' + id + ' 应含 relatedUnread');
      assert.deepEqual(p.relatedUnread.map(item => item.id), ['page:component/lib/b.js'], 'id=' + id);
    }
    assert.equal('relatedUnread' in payload(byId.get(3)), false, '同一对提醒满 2 次后第 3 次不再出现');
    assert.equal(readStateFile(root).reminders['lib/a.js|lib/b.js'], 2);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('mcp t-32: 带 section / view=agent 的部分读不写读态、不注入，也不解除 B 的未读', async () => {
  const root = readStateRepo();
  try {
    const replies = await rpc(root, [
      call(1, 'lore_page', { id: 'lib/b.js', section: '01 一句话' }),
      call(2, 'lore_page', { id: 'lib/b.js', view: 'agent' }),
      call(3, 'lore_page', { id: 'lib/a.js' }),
    ]);
    const byId = new Map(replies.map(r => [r.id, r]));
    const section = payload(byId.get(1));
    assert.equal('relatedUnread' in section, false, '按节取是部分读 → 不注入');
    assert.doesNotMatch(section.content, /## 07 决策史/, '按节取只给单节');
    const agent = payload(byId.get(2));
    assert.equal('relatedUnread' in agent, false, 'view=agent 是部分读 → 不注入');
    assert.match(agent.content, /决策史按需取/, 'view=agent 只留骨架 + 决策史指针');
    const full = payload(byId.get(3));
    assert.deepEqual(full.relatedUnread.map(item => item.id), ['page:component/lib/b.js'], '部分读不解除 B 的未读');
    const state = readStateFile(root);
    assert.deepEqual(Object.keys(state.pages), ['lib/a.js'], '部分读不记整档读');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// 2026-12-09 评审 #5：schema 里有 view:'full'，早先判据 !args.view 把它当部分读（不记读态、不注入），
// 但它返回的正是整档正文——语义与行为矛盾。收口：view:'full' 与不传 view 完全等价。
test('mcp t-32: view="full" 等价于整档读 —— 整档正文 + 记读态 + 注入未读邻居', async () => {
  const root = readStateRepo();
  try {
    const p = payload((await rpc(root, [call(1, 'lore_page', { id: 'lib/a.js', view: 'full' })]))[0]);
    assert.match(p.content, /## 01 一句话/);
    assert.match(p.content, /## 07 决策史/, 'view=full 返回整档正文，不是 agent 骨架');
    assert.deepEqual(p.relatedUnread.map(item => item.id), ['page:component/lib/b.js'], '整档读才注入关联未读');
    const state = readStateFile(root);
    assert.equal(state.pages['lib/a.js'].reads, 1, 'view=full 要记一次已读');
    assert.equal(state.reminders['lib/a.js|lib/b.js'], 1, '注入的每对关系计数 +1');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('mcp t-32: 坏 reads.json → 读页仍成功 + 一行 degradation（按空态处理）', async () => {
  const root = readStateRepo();
  try {
    mkdirSync(join(root, '.lore', '.state'), { recursive: true });
    writeFileSync(READS_PATH(root), '{"pages": {');
    const reply = (await rpc(root, [call(1, 'lore_page', { id: 'lib/a.js' })]))[0];
    assert.equal(reply.result.isError, undefined, '坏读态不该让读页失败（fail-open）');
    const p = payload(reply);
    assert.ok(p.content.length > 0);
    assert.ok(Array.isArray(p.degradation) && p.degradation.length > 0);
    assert.match(p.degradation[0], /reads\.json/);
    assert.match(p.degradation[0], /按空态处理/);
    assert.deepEqual(p.relatedUnread.map(item => item.id), ['page:component/lib/b.js'], '按空态处理 → B 仍未读');
    assert.equal(readStateFile(root).pages['lib/a.js'].reads, 1, '降级后读态自愈成干净文件');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('mcp t-32: 没有 module 的页（索引页）不写读态、不注入——pages 只收地图模块 id', async () => {
  const root = readStateRepo();
  try {
    const p = payload((await rpc(root, [call(1, 'lore_page', { id: 'guide' })]))[0]);
    assert.equal(p.module, null);
    assert.equal('relatedUnread' in p, false);
    assert.equal(existsSync(READS_PATH(root)), false, '没有 module 的页不该写 reads.json（不污染 2,000 条 LRU）');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// 两个未读邻居的页：整档读一次要写「1 条已读 + 2 条关系计数」——必须落在同一次写盘里
// （markReadWithReminders），结果是同一份快照，不留 tmp 残留。
function multiNeighborRepo() {
  const root = mkdtempSync(join(tmpdir(), 'lore-mcpreads2-'));
  const lore = join(root, '.lore');
  const wiki = join(lore, 'wiki');
  mkdirSync(join(wiki, 'component'), { recursive: true });
  const map = {
    version: 1,
    generated: { at: '2026-12-09T00:00:00Z' },
    modules: [
      { id: 'lib/a.js', layer: 0, layerName: '入口层', upstream: [], downstream: ['lib/b.js', 'lib/c.js'], sources: ['lib/a.js'] },
      { id: 'lib/b.js', layer: 0, layerName: '入口层', upstream: ['lib/a.js'], downstream: [], sources: ['lib/b.js'] },
      { id: 'lib/c.js', layer: 0, layerName: '入口层', upstream: ['lib/a.js'], downstream: [], sources: ['lib/c.js'] },
    ],
    edges: [{ from: 'lib/a.js', to: 'lib/b.js', kind: 'import' }, { from: 'lib/a.js', to: 'lib/c.js', kind: 'import' }],
    entryPoints: [], tour: [], unresolved: [],
  };
  writeFileSync(join(lore, 'map.json'), JSON.stringify(map));
  const pages = ['a', 'b', 'c'].map(name => ({
    id: 'lib/' + name + '.js', module: 'lib/' + name + '.js', title: 'lib/' + name + '.js',
    summary: name + ' 页', path: 'component/lib__' + name + '.js.md', layer: 0,
    sections: [{ heading: '01 一句话' }],
  }));
  writeFileSync(join(wiki, '.manifest.json'), JSON.stringify({ generated: 'g', axes: [{ id: 'component', label: 'Component', pages }] }));
  for (const name of ['a', 'b', 'c']) {
    writeFileSync(join(wiki, 'component', 'lib__' + name + '.js.md'), rsPage('lib/' + name + '.js', name + ' 页正文。'));
  }
  return root;
}

test('mcp t-32: 一次整档读的「已读 + N 条关系计数」落在同一份读态快照里（不留 tmp 残留）', async () => {
  const root = multiNeighborRepo();
  try {
    const p = payload((await rpc(root, [call(1, 'lore_page', { id: 'lib/a.js' })]))[0]);
    assert.deepEqual(p.relatedUnread.map(item => item.id), ['page:component/lib/b.js', 'page:component/lib/c.js']);
    const state = readStateFile(root);
    assert.deepEqual(Object.keys(state.pages), ['lib/a.js']);
    assert.equal(state.pages['lib/a.js'].reads, 1);
    assert.deepEqual(state.reminders, { 'lib/a.js|lib/b.js': 1, 'lib/a.js|lib/c.js': 1 },
      '两条关系计数与已读同行落盘（同一次读-改-写的结果）');
    const tmpLeft = readdirSync(join(root, '.lore', '.state')).filter(name => name.includes('.tmp-'));
    assert.deepEqual(tmpLeft, [], '原子写不留临时文件');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('mcp t-32: 孤页（无邻居）→ 响应里没有 relatedUnread 键', async () => {
  const root = readStateRepo();
  try {
    const p = payload((await rpc(root, [call(1, 'lore_page', { id: 'lib/lonely.js' })]))[0]);
    assert.equal('relatedUnread' in p, false);
    assert.ok(existsSync(READS_PATH(root)));
    assert.deepEqual(Object.keys(readStateFile(root).pages), ['lib/lonely.js']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// ---------------------------------------------------------------------------
// t-34（计划 §7.8）：输出预算闸 + 降级行（fail-open）。
// ---------------------------------------------------------------------------

function bigPageRepo() {
  const root = mkdtempSync(join(tmpdir(), 'lore-mcpbig-'));
  const lore = join(root, '.lore');
  const wiki = join(lore, 'wiki');
  mkdirSync(join(wiki, 'component'), { recursive: true });
  const F = BT.repeat(3);
  const filler = '这是一段用来撑长度的正文，反复出现以越过两万字符的页面预算。'.repeat(400);   // 约 12.8k 字符
  const sections = [
    { heading: '01 一句话', body: '一句话。' },
    { heading: '03 30 秒看懂', body: filler },
    { heading: '07 决策史', body: filler },
    { heading: '08 本页用到的词', body: '- hook —— 提交后自动跑的脚本。' },
  ];
  const big = ['---', 'title: lib/big.js', 'summary: 大页。', 'module: lib/big.js', '---', '# lib/big.js', '',
    ...sections.flatMap(s => ['## ' + s.heading, '', s.body, ''])].join('\n');
  // 单节自身就超 20k（且切点落在一个代码围栏的中间）：必须做字符截断 + 显式标记，且不留下半截代码块
  const hugeBody = 'a'.repeat(19900) + '\n' + F + '\n' + 'b'.repeat(2000) + '\n' + F + '\n' + 'c'.repeat(1000);
  const huge = ['---', 'title: lib/huge.js', 'summary: 单节超限。', 'module: lib/huge.js', '---', '# lib/huge.js', '',
    '## 01 一句话', '', hugeBody, ''].join('\n');
  writeFileSync(join(lore, 'map.json'), JSON.stringify(MAP));
  writeFileSync(join(lore, 'glossary.json'), JSON.stringify(GLOSSARY));
  writeFileSync(join(wiki, '.manifest.json'), JSON.stringify({
    generated: 'g',
    axes: [{ id: 'component', label: 'Component', pages: [
      { id: 'lib/big.js', module: 'lib/big.js', title: 'lib/big.js', summary: '大页。', path: 'component/big.md', sections: sections.map(s => ({ heading: s.heading })) },
      { id: 'lib/huge.js', module: 'lib/huge.js', title: 'lib/huge.js', summary: '单节超限。', path: 'component/huge.md', sections: [{ heading: '01 一句话' }] },
    ] }],
  }));
  writeFileSync(join(wiki, 'component', 'big.md'), big);
  writeFileSync(join(wiki, 'component', 'huge.md'), huge);
  return root;
}

const okPayload = (reply) => {
  assert.equal(reply.result.isError, undefined, '数据源坏了不该报 isError（fail-open）');
  return payload(reply);
};

// 计划 §7.8 验收 2：本仓真图**只记录、不当断言**——地图缩到预算内就 skip，不在真仓上钉「必有截断」
// （会诊 #1：模块均长约 104 字符，真仓断言会随仓库长大/缩小而假红）。字段级 / 条目级的硬断言
// 留在 outcap / loregraph 的造数夹具（验收 1 / 1b），这里只验「不超预算 + truncated 形状合法」。
test('mcp: 本仓真图过预算闸（仅当地图超预算时断言；truncated 形状合法）', async (t) => {
  const mapPath = join(process.cwd(), '.lore', 'map.json');
  if (!existsSync(mapPath)) { t.skip('本仓还没有 .lore/map.json'); return; }
  const mapSize = JSON.stringify(JSON.parse(readFileSync(mapPath, 'utf8'))).length;
  if (mapSize <= DEFAULT_LIMIT) { t.skip('本仓地图未超预算（' + mapSize + ' ≤ ' + DEFAULT_LIMIT + '）'); return; }
  const replies = await rpc(process.cwd(), [
    call(1, 'lore_map'),
    call(2, 'lore_glossary'),
    call(3, 'lore_tour'),
    call(4, 'lore_ask', { query: '决策史' }),
  ]);
  const byId = new Map(replies.map(r => [r.id, r]));
  for (const id of [1, 2, 3, 4]) {
    const text = byId.get(id).result.content[0].text;
    assert.ok(text.length <= DEFAULT_LIMIT, 'id=' + id + ' 输出 ' + text.length + ' 字符，超 ' + DEFAULT_LIMIT + ' 预算');
  }
  const map = payload(byId.get(1));
  assert.ok(Array.isArray(map.truncated) && map.truncated.length > 0, '地图尺寸超预算 → 输出必须报 truncated');
  for (const entry of map.truncated) {
    assert.equal(typeof entry.field, 'string', 'truncated 条目形状应为 { field, dropped, total }：' + JSON.stringify(entry));
    assert.ok(Number.isInteger(entry.dropped) && entry.dropped >= 0, 'dropped 必须是非负整数');
    assert.ok(Number.isInteger(entry.total) && entry.total >= 0, 'total 必须是非负整数');
    assert.ok(entry.dropped <= entry.total, entry.field + ': dropped 不能大于 total');
  }
  assert.equal(typeof map.hint, 'string');
  assert.ok(map.hint.length > 0);
  assert.ok(Array.isArray(map.modules));
  assert.ok(Array.isArray(payload(byId.get(4)).hits));
});

test('mcp: 坏 map.json → isError:false + degradation + hint + 结构完整最小骨架（fail-open）', async () => {
  const root = setupRepo();
  try {
    writeFileSync(join(root, '.lore', 'map.json'), '{"modules": [');
    const replies = await rpc(root, [call(1, 'lore_map'), call(2, 'lore_tour')]);
    const byId = new Map(replies.map(r => [r.id, r]));
    for (const id of [1, 2]) {
      const p = okPayload(byId.get(id));
      assert.ok(Array.isArray(p.degradation) && p.degradation.length > 0, 'id=' + id + ' 要有降级行');
      assert.match(p.degradation[0], /map\.json 解析失败/);
      assert.match(p.degradation[0], /lore map/);
      assert.equal(typeof p.hint, 'string');
      assert.ok(p.hint.length > 0);
      // 代码评审 🔵 #4：地图侧 hint 出自 lib/mapload.js 的 MAP_HINT（mcp 不再自写字面量）。
      // 计划 §7.15 验收 2：整源降级（坏 JSON）的 hint 与现状**逐字相同**，仍含「损坏的 JSON 不会自动修复」。
      assert.equal(p.hint, MAP_HINT);
      assert.match(p.hint, /损坏的 JSON 不会自动修复/);
    }
    const map = payload(byId.get(1));
    assert.deepEqual(map.modules, []);           // 结构完整的最小骨架：字段在、内容空
    assert.deepEqual(map.edges, []);
    assert.deepEqual(map.tour, []);
    assert.deepEqual(map.layers, []);
    assert.deepEqual(map.entryPoints, []);
    assert.deepEqual(map.unresolved, []);
    assert.deepEqual(payload(byId.get(2)).steps, []);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('mcp: 坏 glossary.json → lore_glossary 降级且 isError:false（不是崩、也不是「没有术语」）', async () => {
  const root = setupRepo();
  try {
    writeFileSync(join(root, '.lore', 'glossary.json'), '{oops');
    const p = okPayload((await rpc(root, [call(1, 'lore_glossary')]))[0]);
    assert.ok(p.degradation.length > 0);
    assert.match(p.degradation[0], /glossary\.json 解析失败/);
    assert.match(p.degradation[0], /lore glossary/);
    assert.equal(typeof p.hint, 'string');
    assert.deepEqual(p.terms, []);
    assert.equal(p.count, 0);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('mcp: 坏 .manifest.json → lore_ask / lore_page 走降级（不是 notice、也不是 isError）', async () => {
  const root = setupRepo();
  try {
    writeFileSync(join(root, '.lore', 'wiki', '.manifest.json'), 'not json at all');
    const replies = await rpc(root, [call(1, 'lore_ask', { query: 'hook' }), call(2, 'lore_page', { id: 'lib/hook.js' })]);
    const byId = new Map(replies.map(r => [r.id, r]));
    const ask = okPayload(byId.get(1));
    assert.ok(ask.degradation.length > 0);
    assert.match(ask.degradation[0], /\.manifest\.json 解析失败/);
    assert.equal('notice' in ask, false);          // 不是「还没生成」
    assert.equal(typeof ask.hint, 'string');
    assert.deepEqual(ask.hits, []);
    const page = okPayload(byId.get(2));
    assert.ok(page.degradation.length > 0);
    assert.match(page.degradation[0], /\.manifest\.json/);
    assert.equal('notice' in page, false);
    assert.equal(page.content, '');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// 2026-12-09 评审 #3：manifest 的 page 条目未校验 → pageItems / searchPages 取 page.id 时抛
// TypeError，被 tools/call 报成 isError，把「索引坏了」说成「调用方用错」。条目级过滤 + 一行
// degradation，工具仍 isError:false（t-34 的「坏 .manifest.json 走降级」）。
test('mcp: manifest 的 pages:[null] → lore_page / lore_ask 降级且 isError:false', async () => {
  const root = setupRepo();
  try {
    writeFileSync(join(root, '.lore', 'wiki', '.manifest.json'),
      JSON.stringify({ generated: 'g', axes: [{ id: 'component', label: 'Component', pages: [null] }] }));
    const replies = await rpc(root, [
      call(1, 'lore_page', { id: 'lib/hook.js' }),
      call(2, 'lore_ask', { query: 'hook' }),
    ]);
    const byId = new Map(replies.map(r => [r.id, r]));
    for (const id of [1, 2]) {
      assert.equal(byId.get(id).result.isError, undefined, 'id=' + id + ' 结构坏了不该报 isError（fail-open）');
      const p = payload(byId.get(id));
      assert.ok(Array.isArray(p.degradation) && p.degradation.length > 0, 'id=' + id + ' 要有降级行');
      assert.ok(
        p.degradation.some(line => /\.manifest\.json/.test(line) && /pages/.test(line)),
        'id=' + id + ' 降级行必须点名 pages 条目：' + JSON.stringify(p.degradation),
      );
      // §7.15（2026-12-11 评审 #1）：这条夹具同时覆盖两条曾硬编码 HINT.manifest 的路径——
      // ① lore_page 的「未知页降级」分支（lib/hook.js 的条目不存在，但索引有被丢条目 → 不抛 isError）；
      // ② lore_ask 的命中返回分支。索引是**字段级**降级：必须说「部分条目不合规」，不能说「损坏的 JSON」。
      assert.equal(p.hint, '页面索引有部分条目不合规——跑 "lore sync finalize" 重建可补齐；当前结果只是不全，不是损坏。');
      assert.match(p.hint, /部分条目不合规/);
      assert.doesNotMatch(p.hint, /损坏的 JSON/);
    }
    const page = payload(byId.get(1));
    assert.equal(page.content, '');
    assert.equal(page.id, null);
    assert.deepEqual(page.sections, []);
    assert.deepEqual(payload(byId.get(2)).hits, []);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// 计划 §7.13（K / §7.5-K）：页面文件缺失的两个 return 曾绕过 withDegradation，把**已经收集到的**
// manifest 降级行整段丢掉。触发条件是双故障叠加：索引有被丢的 pages 条目 **且** 目标页文件不在——
// 此时用户只看到「页面文件不存在」，不知道索引本身也有问题（违背「失败不静默」）。
test('mcp: 双故障（manifest 有被丢的 pages 条目 + 页面文件缺失）→ notice 与 degradation 同时在，isError:false', async () => {
  const root = setupRepo();
  try {
    const manifest = JSON.parse(readFileSync(join(root, '.lore', 'wiki', '.manifest.json'), 'utf8'));
    manifest.axes[0].pages = [null, { id: 'x', path: 'wiki/component/x.md' }];
    writeFileSync(join(root, '.lore', 'wiki', '.manifest.json'), JSON.stringify(manifest));
    const reply = (await rpc(root, [call(1, 'lore_page', { id: 'x' })]))[0];
    assert.equal(reply.result.isError, undefined, '双故障是数据源问题，不是调用方用错（不许报 isError）');
    const p = payload(reply);
    assert.match(p.notice, /页面文件不存在/, '页面缺失仍要以 notice 说出来');
    // 文案真源 = loadManifestView（不在 lib/mapload.js 里）。括号里的条目契约**本批已扩写**：
    // §7.14 把 path 纳入必填，这句从「缺字符串 id」改成「缺字符串 id 或 path」（§7.13 验收 6 的
    // 「沿用既有文案不改」已被 §7.14 验收 2 取代）。
    // 仍然逐字断言，但锁的不是「文案永不改」，而是 §7.13 的**双故障不被吞**：
    // 断言这句降级行原样到达调用方（页面缺失分支没有绕过 withDegradation）。
    assert.ok(
      p.degradation.includes('wiki/.manifest.json 的轴 component 有 1 条 pages 条目结构不合规（缺字符串 id 或 path）——已跳过；跑 "lore sync finalize" 重建页面索引。'),
      'manifest 的降级行不能被页面缺失分支吞掉：' + JSON.stringify(p.degradation),
    );
    assert.equal(p.content, '');
    // hint 的选法已被计划 §7.15 取代：索引有条目被丢是**字段级**降级，应说「部分条目不合规」，
    // 而不是整源不可用的「损坏的 JSON 不会自动修复」（§7.13 第 4 点当时用 HINT.manifest，
    // §7.15 起按 view.level 选）。
    assert.equal(p.hint, '页面索引有部分条目不合规——跑 "lore sync finalize" 重建可补齐；当前结果只是不全，不是损坏。');
    assert.doesNotMatch(p.hint, /损坏的 JSON/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// 计划 §7.13 验收 2（评审 #1）：单故障不许凭空多出空 degradation 字段（withDegradation 对空行集原样返回）。
test('mcp: 单故障（manifest 完好 + 页面文件缺失）→ 只有 notice，不含 degradation 键', async () => {
  const root = setupRepo();
  try {
    rmSync(join(root, '.lore', 'wiki', 'component', 'lib__hook.js.md'));
    const reply = (await rpc(root, [call(1, 'lore_page', { id: 'lib/hook.js' })]))[0];
    assert.equal(reply.result.isError, undefined, '页面缺失是数据源问题，不是调用方用错');
    const p = payload(reply);
    assert.match(p.notice, /页面文件不存在/);
    assert.equal('degradation' in p, false, '没有降级行时不许输出空 degradation 数组');
    assert.equal('hint' in p, false, '没有降级行时也不补 hint');
    assert.equal(p.content, '');
    assert.equal(p.id, 'page:component/lib/hook.js');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// 计划 §7.14（P / 台账 t-43）：页面**不可读**分支（EISDIR / EACCES 等）曾新建单元素降级数组，
// 把 loadManifestView 已收集的 manifest 降级行整段丢掉（与 K 修的两个缺失分支同一缺陷）。
// EISDIR 用「目录当页面文件」构造（计划 §7.14 风险表）。
test('mcp: 双故障（manifest 有被丢条目 + 页面路径是目录 EISDIR）→ degradation 同时含 manifest 行与 IO 行，isError:false', async () => {
  const root = setupRepo();
  try {
    const manifest = JSON.parse(readFileSync(join(root, '.lore', 'wiki', '.manifest.json'), 'utf8'));
    manifest.axes[0].pages = [null, { id: 'x', title: 'x', path: 'component/x.md', sections: [] }];
    writeFileSync(join(root, '.lore', 'wiki', '.manifest.json'), JSON.stringify(manifest));
    // 与页面 path 同名的**目录**：existsSync 为真，readFileSync 抛 EISDIR。
    mkdirSync(join(root, '.lore', 'wiki', 'component', 'x.md'), { recursive: true });
    const reply = (await rpc(root, [call(1, 'lore_page', { id: 'x' })]))[0];
    assert.equal(reply.result.isError, undefined, '双故障是数据源问题，不是调用方用错（不许报 isError）');
    const p = payload(reply);
    assert.match(p.notice, /页面文件不可读/, 'notice 说「不可读」');
    assert.doesNotMatch(p.notice, /已跳过该页内容/, 'notice 只留短句，不与 degradation 重复同一句话');
    assert.ok(
      p.degradation.some(line => /\.manifest\.json/.test(line) && /pages/.test(line)
        && line.includes('有 1 条 pages 条目结构不合规（缺字符串 id 或 path）')),
      'manifest 的降级行不能被不可读分支吞掉：' + JSON.stringify(p.degradation),
    );
    // 错误码按平台放宽（不写死 EISDIR）；degradation 里的 IO 行必须是**完整句**
    // （含「已跳过该页内容」与重建索引命令），notice 用短句。
    const ioLine = p.degradation.find(line => /页面文件不可读（[A-Z]+）/.test(line));
    assert.ok(ioLine, 'IO 行也要在 degradation 里：' + JSON.stringify(p.degradation));
    assert.ok(ioLine.includes('——已跳过该页内容'), 'degradation 的 IO 行要是完整句：' + ioLine);
    assert.ok(ioLine.includes('lore sync finalize'), 'IO 行要带重建索引的修复命令：' + ioLine);
    assert.equal(p.content, '');
    assert.match(p.hint, /sync finalize/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// 计划 §7.14 验收 2：pages 条目缺 path 曾能通过过滤，safePageAbs(undefined) 把路径解析成 wiki 目录
// → EISDIR → 用户看到「页面不可读」而不是「索引条目缺 path」。现在在索引层就点名，走既有索引降级。
test('mcp: pages:[{id:"x"}] 缺 path → 计入丢弃 + lore_page 走索引降级（不是「页面不可读」），文案点 path', async () => {
  const root = setupRepo();
  try {
    writeFileSync(join(root, '.lore', 'wiki', '.manifest.json'), JSON.stringify({
      generated: 'g',
      axes: [{ id: 'component', label: 'Component', pages: [{ id: 'x', title: 'x' }] }],
    }));
    const reply = (await rpc(root, [call(1, 'lore_page', { id: 'x' })]))[0];
    assert.equal(reply.result.isError, undefined, '已知被丢弃条目 → 走索引降级，不许报 isError');
    const p = payload(reply);
    assert.ok(
      p.degradation.some(line => line.includes('有 1 条 pages 条目结构不合规（缺字符串 id 或 path）')),
      '缺 path 必须计入丢弃并被点名（N 值同时断言）：' + JSON.stringify(p.degradation),
    );
    assert.equal('notice' in p, false, '不许把「索引条目缺 path」误归因成「页面不可读」');
    assert.equal(p.content, '');
    assert.equal(p.id, null);
    assert.match(p.hint, /sync finalize/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// 2026-12-11 评审 #1（t-43 同类残留）：轴级跳过（axis.pages 缺失/非数组、axis 不是对象）
// 原先只 push 降级行、不进 pageEntryDropped，于是 pageEntryDropped === 0 → 未知页被 throw 成
// 一行 isError，loadManifestView 收集的降级行整段丢失。判定扩成「条目级 + 轴级」后走索引降级。
test('mcp: 轴级降级（axes:[{id}] 无 pages）+ 任意 lore_page → isError 不出现、degradation 保留', async () => {
  const root = setupRepo();
  try {
    writeFileSync(join(root, '.lore', 'wiki', '.manifest.json'), JSON.stringify({
      generated: 'g',
      axes: [{ id: 'component', label: 'Component' }],
    }));
    const reply = (await rpc(root, [call(1, 'lore_page', { id: 'lib/hook.js' })]))[0];
    const p = okPayload(reply);
    assert.ok(Array.isArray(p.degradation) && p.degradation.length > 0, '轴级降级行不能被未知页分支吞掉');
    assert.ok(
      p.degradation.some(line => line.includes('的轴 component 的 pages 缺失或不是数组')),
      '降级行必须点名是轴级跳过（整条轴没读进来）：' + JSON.stringify(p.degradation),
    );
    assert.equal(p.content, '');
    assert.equal(p.id, null);
    assert.deepEqual(p.sections, []);
    assert.match(p.hint, /sync finalize/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// 2026-12-11 评审 #3：轴缺 id 时两处降级文案会拼出字面量「undefined」（String(axis.id)）。
// 回退成可读占位；两处（轴级跳过 / 条目级丢弃）都要覆盖。
test('mcp: 轴缺 id → 两处降级文案用「（无 id 的轴）」，不出现 undefined', async () => {
  // (a) pages 缺失/非数组（轴级跳过）
  const root = setupRepo();
  try {
    writeFileSync(join(root, '.lore', 'wiki', '.manifest.json'), JSON.stringify({ generated: 'g', axes: [{ label: 'Component' }] }));
    const p = okPayload((await rpc(root, [call(1, 'lore_page', { id: 'x' })]))[0]);
    assert.ok(
      p.degradation.some(line => line.includes('的轴 （无 id 的轴） 的 pages 缺失或不是数组')),
      '轴级文案要回退成占位：' + JSON.stringify(p.degradation),
    );
    assert.ok(p.degradation.every(line => !line.includes('undefined')), '绝不拼出字面量 undefined：' + JSON.stringify(p.degradation));
  } finally { rmSync(root, { recursive: true, force: true }); }

  // (b) 条目级丢弃（轴在，pages 是数组但条目不合规）
  const root2 = setupRepo();
  try {
    writeFileSync(join(root2, '.lore', 'wiki', '.manifest.json'), JSON.stringify({ generated: 'g', axes: [{ pages: [null] }] }));
    const p = okPayload((await rpc(root2, [call(1, 'lore_page', { id: 'x' })]))[0]);
    assert.ok(
      p.degradation.some(line => line.includes('的轴 （无 id 的轴） 有 1 条 pages 条目结构不合规')),
      '条目级文案要回退成占位且 N 值同时断言：' + JSON.stringify(p.degradation),
    );
    assert.ok(p.degradation.every(line => !line.includes('undefined')), '绝不拼出字面量 undefined：' + JSON.stringify(p.degradation));
  } finally { rmSync(root2, { recursive: true, force: true }); }
});

// ---------------------------------------------------------------------------
// 计划 §7.15（J+M / t-39）：hint 按降级**来源 × 粒度**选择。
// 旧整源文案（HINT.map / HINT.manifest）逐字不变；字段级 / 读态是本次新增的两类。
// ---------------------------------------------------------------------------

// hintForSources 是纯函数，但 lib/mcp.js 是 stdio 服务端（import 即挂 readline）——直接 import
// 会把监听挂到测试进程的 stdin 上。用子进程 import + 显式退出做**直接单测**。
function hintProbe(combos) {
  return new Promise((resolve, reject) => {
    const entry = pathToFileURL(join(process.cwd(), 'lib', 'mcp.js')).href;
    const src = [
      'import { hintForSources } from ' + JSON.stringify(entry) + ';',
      'const combos = ' + JSON.stringify(combos) + ';',
      'process.stdout.write(JSON.stringify(combos.map(c => hintForSources(c))), () => process.exit(0));',
    ].join('\n');
    const child = spawn('node', ['--input-type=module', '-e', src], { cwd: process.cwd() });
    let out = '';
    let err = '';
    child.stdout.on('data', d => { out += d.toString(); });
    child.stderr.on('data', d => { err += d.toString(); });
    child.on('error', reject);
    child.on('close', code => {
      try { resolve(JSON.parse(out)); } catch {
        reject(new Error('hintForSources probe failed (exit ' + code + '): ' + err + ' / ' + out));
      }
    });
  });
}

test('mcp §7.15: hintForSources 四组合 —— source/source、field/field、mixed、none（读态段最后追加）', async () => {
  const MAP_SOURCE = '地图数据源不可用：跑 "lore map" 重新生成地图后再查；损坏的 JSON 不会自动修复。';
  const MANIFEST_SOURCE = '页面索引不可用：跑 "lore sync finalize" 重建页面索引后再查；损坏的 JSON 不会自动修复。';
  const MAP_FIELD = '地图有部分字段/条目不合规——跑 "lore map" 重新生成可补齐；当前结果只是不全，不是损坏。';
  const MANIFEST_FIELD = '页面索引有部分条目不合规——跑 "lore sync finalize" 重建可补齐；当前结果只是不全，不是损坏。';
  const READSTATE = '读态记录（.lore/.state/reads.json）读写有问题——删掉该文件可重置；页面内容不受影响。';
  const [bothSource, bothField, mixed, none, withReadstate] = await hintProbe([
    { mapLevel: 'source', manifestLevel: 'source', readstateFailed: false },
    { mapLevel: 'field', manifestLevel: 'field', readstateFailed: false },
    { mapLevel: 'field', manifestLevel: 'source', readstateFailed: false },
    { mapLevel: null, manifestLevel: null, readstateFailed: false },
    { mapLevel: 'field', manifestLevel: 'field', readstateFailed: true },
  ]);

  assert.equal(bothSource, MAP_SOURCE + ' 另外，' + MANIFEST_SOURCE,
    'source+source = 两段旧文案完整拼接（两条修复路径都列、损坏提醒都在）');
  assert.equal(bothField, MAP_FIELD + ' 另外，' + MANIFEST_FIELD, 'field+field 两段都用「部分」，不是「损坏」');
  assert.equal((mixed.match(/损坏的 JSON/g) ?? []).length, 1, '"损坏的 JSON" 只来自源段且恰好 1 次：' + mixed);
  assert.ok(mixed.includes('部分'), '字段段完整出现（不是半句）：' + mixed);
  assert.ok(mixed.includes(' 另外，'), '两段以「 另外，」连接：' + mixed);
  assert.equal(none, null, '全空 → null（调用方据此不输出 hint 键）');
  assert.equal(withReadstate, bothField + ' 另外，' + READSTATE, '读态段最后追加');
});

test('mcp §7.15: lore_map 字段级降级（删掉 edges）→ hint 含「部分」、不含「损坏的 JSON」；降级行逐字不变', async () => {
  const root = setupRepo();
  try {
    const map = JSON.parse(readFileSync(join(root, '.lore', 'map.json'), 'utf8'));
    delete map.edges;
    writeFileSync(join(root, '.lore', 'map.json'), JSON.stringify(map));
    const p = okPayload((await rpc(root, [call(1, 'lore_map')]))[0]);
    assert.ok(
      p.degradation.includes('map.json 的 edges 缺失——已跳过该字段；跑 "lore map" 重新生成地图。'),
      '降级行文案逐字不变：' + JSON.stringify(p.degradation),
    );
    assert.equal(p.hint, '地图有部分字段/条目不合规——跑 "lore map" 重新生成可补齐；当前结果只是不全，不是损坏。');
    assert.doesNotMatch(p.hint, /损坏的 JSON/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('mcp §7.15: 索引字段级 + 页面正常存在 → lore_page 的 hint 说「部分条目不合规」、不说「损坏的 JSON」', async () => {
  const root = setupRepo();
  try {
    const manifest = JSON.parse(readFileSync(join(root, '.lore', 'wiki', '.manifest.json'), 'utf8'));
    manifest.axes[0].pages.unshift(null);                    // 一条坏条目被跳过，目标页仍正常
    writeFileSync(join(root, '.lore', 'wiki', '.manifest.json'), JSON.stringify(manifest));
    const p = okPayload((await rpc(root, [call(1, 'lore_page', { id: 'lib/hook.js' })]))[0]);
    assert.match(p.content, /## 01 一句话/, '目标页照常返回');
    assert.equal(p.hint, '页面索引有部分条目不合规——跑 "lore sync finalize" 重建可补齐；当前结果只是不全，不是损坏。');
    assert.doesNotMatch(p.hint, /损坏的 JSON/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('mcp §7.15: 索引字段级 + 目标页缺失或不可读 → pageUnavailable 的 hint 走 HINT_FIELD.manifest', async () => {
  // (a) 页面文件缺失
  const root = setupRepo();
  try {
    const manifest = JSON.parse(readFileSync(join(root, '.lore', 'wiki', '.manifest.json'), 'utf8'));
    manifest.axes[0].pages = [null, { id: 'x', title: 'x', path: 'component/x.md', sections: [] }];
    writeFileSync(join(root, '.lore', 'wiki', '.manifest.json'), JSON.stringify(manifest));
    const p = okPayload((await rpc(root, [call(1, 'lore_page', { id: 'x' })]))[0]);
    assert.match(p.notice, /页面文件不存在/);
    assert.equal(p.hint, '页面索引有部分条目不合规——跑 "lore sync finalize" 重建可补齐；当前结果只是不全，不是损坏。');
    assert.doesNotMatch(p.hint, /损坏的 JSON/);
  } finally { rmSync(root, { recursive: true, force: true }); }

  // (b) 页面路径是目录（EISDIR）
  const root2 = setupRepo();
  try {
    const manifest = JSON.parse(readFileSync(join(root2, '.lore', 'wiki', '.manifest.json'), 'utf8'));
    manifest.axes[0].pages = [null, { id: 'x', title: 'x', path: 'component/x.md', sections: [] }];
    writeFileSync(join(root2, '.lore', 'wiki', '.manifest.json'), JSON.stringify(manifest));
    mkdirSync(join(root2, '.lore', 'wiki', 'component', 'x.md'), { recursive: true });
    const p = okPayload((await rpc(root2, [call(1, 'lore_page', { id: 'x' })]))[0]);
    assert.match(p.notice, /页面文件不可读/);
    assert.equal(p.hint, '页面索引有部分条目不合规——跑 "lore sync finalize" 重建可补齐；当前结果只是不全，不是损坏。');
    assert.doesNotMatch(p.hint, /损坏的 JSON/);
  } finally { rmSync(root2, { recursive: true, force: true }); }
});

test('mcp §7.15: 读态写失败（reads.json 位置是目录）→ hint 提 .lore/.state/reads.json、不提 sync finalize', async () => {
  const root = readStateRepo();
  try {
    // 目录当 reads.json：读时不可读、写时 rename 覆盖目录失败（写行是 EISDIR/EPERM，与平台无关地失败）。
    mkdirSync(join(root, '.lore', '.state', 'reads.json'), { recursive: true });
    const p = okPayload((await rpc(root, [call(1, 'lore_page', { id: 'lib/a.js' })]))[0]);
    assert.match(p.content, /## 01 一句话/, '读态坏了不影响页面内容');
    assert.ok(p.degradation.some(line => /reads\.json/.test(line)), '降级行点名 reads.json：' + JSON.stringify(p.degradation));
    assert.match(p.hint, /\.lore\/\.state\/reads\.json/);
    assert.doesNotMatch(p.hint, /sync finalize/, '读态失败不该指去重建页面索引');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('mcp §7.15: 读态失败 + 索引字段级 → 两条 hint 都在（索引在前、读态在最后）', async () => {
  const root = readStateRepo();
  try {
    const manifest = JSON.parse(readFileSync(join(root, '.lore', 'wiki', '.manifest.json'), 'utf8'));
    manifest.axes[0].pages.unshift(null);
    writeFileSync(join(root, '.lore', 'wiki', '.manifest.json'), JSON.stringify(manifest));
    mkdirSync(join(root, '.lore', '.state', 'reads.json'), { recursive: true });
    const p = okPayload((await rpc(root, [call(1, 'lore_page', { id: 'lib/a.js' })]))[0]);
    assert.match(p.hint, /部分条目不合规/);
    assert.match(p.hint, /\.lore\/\.state\/reads\.json/);
    assert.ok(p.hint.endsWith('页面内容不受影响。'), '读态段在最后：' + p.hint);
    assert.doesNotMatch(p.hint, /损坏的 JSON/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// 2026-12-11 评审 #4：readStateAfterFullRead 的 mapLevel 必须照抄 takeMap.level（source/field/null），
// 不能恒为某个固定值——它是 lore_page 在**整档读**时选择地图侧 hint 的唯一依据。用两条不同粒度的
// map 降级各验一次：字段级（删 edges）→ HINT_FIELD.map；整源不可用（坏 JSON）→ HINT.map。
test('mcp §7.15: 整档读时 readStateAfterFullRead 的 mapLevel 跟随 takeMap.level（field / source 各一）', async () => {
  // (a) 地图字段级降级：页面与索引都正常，hint 只能来自 mapLevel === 'field'
  const root = setupRepo();
  try {
    const map = JSON.parse(readFileSync(join(root, '.lore', 'map.json'), 'utf8'));
    delete map.edges;
    writeFileSync(join(root, '.lore', 'map.json'), JSON.stringify(map));
    const p = okPayload((await rpc(root, [call(1, 'lore_page', { id: 'lib/hook.js' })]))[0]);
    assert.match(p.content, /## 01 一句话/, '地图字段级降级不影响读页');
    assert.ok(
      p.degradation.some(line => /map\.json 的 edges 缺失/.test(line)),
      '内部读 map.json 的降级行要到达调用方：' + JSON.stringify(p.degradation),
    );
    assert.equal(p.hint, '地图有部分字段/条目不合规——跑 "lore map" 重新生成可补齐；当前结果只是不全，不是损坏。');
    assert.doesNotMatch(p.hint, /损坏的 JSON/);
  } finally { rmSync(root, { recursive: true, force: true }); }

  // (b) 地图整源不可用：同一条链路要给出整源文案（证明 mapLevel 不是写死的 'field'）
  const root2 = setupRepo();
  try {
    writeFileSync(join(root2, '.lore', 'map.json'), '{"modules": [');
    const p = okPayload((await rpc(root2, [call(1, 'lore_page', { id: 'lib/hook.js' })]))[0]);
    assert.match(p.content, /## 01 一句话/, '地图坏了不影响读页（页面来自 manifest + wiki）');
    assert.ok(
      p.degradation.some(line => /map\.json 解析失败/.test(line)),
      '地图整源降级行要到达调用方：' + JSON.stringify(p.degradation),
    );
    assert.equal(p.hint, MAP_HINT);
    assert.match(p.hint, /损坏的 JSON 不会自动修复/);
  } finally { rmSync(root2, { recursive: true, force: true }); }
});

test('mcp §7.15: level 只在模块内部用 —— 五个工具的输出都不含 level 键', async () => {
  const root = setupRepo();
  try {
    // 造两源字段级降级：map 删 edges + manifest 塞一条坏条目。
    const map = JSON.parse(readFileSync(join(root, '.lore', 'map.json'), 'utf8'));
    delete map.edges;
    writeFileSync(join(root, '.lore', 'map.json'), JSON.stringify(map));
    const manifest = JSON.parse(readFileSync(join(root, '.lore', 'wiki', '.manifest.json'), 'utf8'));
    manifest.axes[0].pages.unshift(null);
    writeFileSync(join(root, '.lore', 'wiki', '.manifest.json'), JSON.stringify(manifest));
    const replies = await rpc(root, [
      call(1, 'lore_tour'),
      call(2, 'lore_map'),
      call(3, 'lore_glossary'),
      call(4, 'lore_page', { id: 'lib/hook.js' }),
      call(5, 'lore_ask', { query: 'hook' }),
    ]);
    for (const reply of replies) {
      assert.equal(reply.result.isError, undefined, 'id=' + reply.id);
      const text = reply.result.content[0].text;
      assert.equal(text.includes('"level"'), false, 'id=' + reply.id + ' 的输出不得含 level 键：' + text.slice(0, 200));
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('mcp: 地图删掉 edges 字段 → degradation 点名缺字段，绝不返回 edges: []', async () => {
  const root = setupRepo();
  try {
    const map = { ...MAP };
    delete map.edges;
    writeFileSync(join(root, '.lore', 'map.json'), JSON.stringify(map));
    const p = okPayload((await rpc(root, [call(1, 'lore_map')]))[0]);
    assert.equal('edges' in p, false, '不许用 [] 把「不知道」说成「没有依赖」');
    assert.ok(p.degradation.some(line => /map\.json/.test(line) && /edges/.test(line) && /缺失/.test(line)));
    assert.match(p.degradation[0], /lore map/);
    assert.equal(p.modules.length, 3);              // 其余段照常可用
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// 计划 §7.12（本轮修的真缺陷）：条目级校验收敛到 lib/mapload.js 后，mcp 侧也做条目级过滤——
// modules:[null] 不再让下游 map.modules.map(m => m.id) 抛 TypeError 被报成 isError。
test('mcp: map.json 的 modules:[null, 合法条目] → 跳过坏条目 + 降级文案逐字，isError:false', async () => {
  const root = setupRepo();
  try {
    const map = JSON.parse(readFileSync(join(root, '.lore', 'map.json'), 'utf8'));
    map.modules = [null, { id: 'lib/a.js', layer: 0, layerName: '入口层', fanIn: 0, fanOut: 0, upstream: [], downstream: [] }];
    writeFileSync(join(root, '.lore', 'map.json'), JSON.stringify(map));
    const reply = (await rpc(root, [call(1, 'lore_map')]))[0];
    assert.equal(reply.result.isError, undefined, '坏条目是数据源问题，不是调用方用错（不许报 isError）');
    const p = payload(reply);
    assert.ok(
      p.degradation.includes('map.json 有 1 条 modules 条目结构不合规，已跳过；跑 "lore map" 重新生成地图。'),
      '降级文案必须逐字一致：' + JSON.stringify(p.degradation),
    );
    assert.deepEqual(p.modules.map(m => m.id), ['lib/a.js'], '合法条目照常输出');
    assert.equal(typeof p.hint, 'string');
    assert.match(p.hint, /lore map/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('mcp: map.json 的 entryPoints:[null] → 跳过坏条目 + 降级文案逐字，isError:false', async () => {
  const root = setupRepo();
  try {
    const map = JSON.parse(readFileSync(join(root, '.lore', 'map.json'), 'utf8'));
    map.entryPoints = [null];
    writeFileSync(join(root, '.lore', 'map.json'), JSON.stringify(map));
    const reply = (await rpc(root, [call(1, 'lore_map')]))[0];
    assert.equal(reply.result.isError, undefined, '坏条目是数据源问题，不是调用方用错');
    const p = payload(reply);
    assert.ok(
      p.degradation.includes('map.json 有 1 条 entryPoints 条目结构不合规，已跳过；跑 "lore map" 重新生成地图。'),
      JSON.stringify(p.degradation),
    );
    assert.deepEqual(p.entryPoints, [], '坏条目被跳过，数组契约不破');
    assert.equal(p.modules.length, 3, '其余段照常可用');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// 代码评审 🟡 #3：modules: []（一条没丢）是**合法空图**，与「地图坏了 / 过滤后为空」必须能区分。
// loregraph 一直带 note，MCP 的 toolMap 什么都不给——用户分不清「仓库本来没模块」与「地图坏了」。
test('mcp: modules: [] 合法空图 → lore_map 带共享 note（不再只剩空数组），且不是降级', async () => {
  const root = setupRepo();
  try {
    const map = JSON.parse(readFileSync(join(root, '.lore', 'map.json'), 'utf8'));
    map.modules = [];
    map.edges = [];
    map.tour = [];
    map.entryPoints = [];
    writeFileSync(join(root, '.lore', 'map.json'), JSON.stringify(map));
    const reply = (await rpc(root, [call(1, 'lore_map')]))[0];
    assert.equal(reply.result.isError, undefined);
    const p = payload(reply);
    assert.deepEqual(p.modules, [], '合法空图照常返回空数组');
    assert.deepEqual(p.layers, []);
    assert.equal(p.note, EMPTY_GRAPH_NOTE, '必须与 loregraph 共用 EMPTY_GRAPH_NOTE：' + JSON.stringify(p));
    assert.match(p.note, /合法空图/);
    assert.doesNotMatch(p.note, /过滤后/);
    assert.equal('degradation' in p, false, '合法空图不是降级（不许往 degradation 里塞）');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// 代码评审 🔵 #7：toolAsk 的 catch 曾把 safePageAbs 的越界错误吞成「切片读不到」的降级行；
// lib/mcp.js 头部的契约是越界属**输入错误 → isError**。这里在 manifest 里塞一个越界 path 的页面。
test('mcp: lore_ask 命中越界 path → isError（越界是输入错误，不吞成切片降级）', async () => {
  const root = setupRepo();
  try {
    const manifest = JSON.parse(readFileSync(join(root, '.lore', 'wiki', '.manifest.json'), 'utf8'));
    manifest.axes[0].pages.push({
      id: 'lib/evil.js', module: 'lib/evil.js', title: 'lib/evil.js', summary: '越界页',
      path: '../../evil.md', sections: [{ heading: '07 决策史', number: '07' }],
    });
    writeFileSync(join(root, '.lore', 'wiki', '.manifest.json'), JSON.stringify(manifest));
    // query "07" 走节命中 → 该页带 section → toolAsk 去读切片 → safePageAbs 发现越界。
    const reply = (await rpc(root, [call(1, 'lore_ask', { query: '07' })]))[0];
    assert.equal(reply.result.isError, true, '越界 path 必须报 isError，不能降级成「切片读不到」');
    assert.match(reply.result.content[0].text, /escapes the wiki directory/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('mcp: 输入错误仍是 isError:true（未知模块 / 未知页 / 未知工具）', async () => {
  const root = setupRepo();
  try {
    const replies = await rpc(root, [
      call(1, 'lore_map', { module: 'lib/ghost.js' }),
      call(2, 'lore_page', { id: 'lib/ghost.js' }),
      call(3, 'lore_bogus'),
    ]);
    for (const reply of replies) assert.equal(reply.result.isError, true, 'id=' + reply.id);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('mcp: 超 20k 的页按节边界截断并列出被丢节标题；单节超限做字符截断并显式标记', async () => {
  const root = bigPageRepo();
  try {
    const replies = await rpc(root, [call(1, 'lore_page', { id: 'lib/big.js' }), call(2, 'lore_page', { id: 'lib/huge.js' })]);
    const byId = new Map(replies.map(r => [r.id, r]));
    const big = payload(byId.get(1));
    assert.ok(big.content.length <= 20000, '内容 ' + big.content.length + ' 字符，超 20,000 上限');
    assert.deepEqual(big.truncated.content.droppedSections, ['07 决策史', '08 本页用到的词']);
    assert.ok(big.truncated.content.droppedChars > 0);
    assert.match(big.content, /## 03 30 秒看懂/);       // 放得下的节整段保留
    assert.doesNotMatch(big.content, /## 07 决策史/);   // 被丢的节不出现半截
    assert.equal((big.content.split(BT.repeat(3)).length - 1) % 2, 0, '正文里不出现半截代码块');
    assert.match(big.hint, /section=/);
    const huge = payload(byId.get(2));
    assert.ok(huge.content.length <= 20000);
    assert.match(huge.content, /本节已截断 \d+ 字符/);   // 单节自身超限 → 显式标记，不许假装完整
    assert.equal((huge.content.split(BT.repeat(3)).length - 1) % 2, 0, '字符截断也不留半截代码块');
    assert.deepEqual(huge.truncated.content.droppedSections, []);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// ---------------------------------------------------------------------------
// 计划 §7.16.1（t-44 / 台账 Q）：lore_ask 的命中数截断必须报出来。
// ASK_MAX=8 先截一刀；真实命中总数与已丢条数进 truncated（field:"hits"），hint 指路「缩小 query」。
// ---------------------------------------------------------------------------
function askRepo(count, { withSlices = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'lore-mcpask-'));
  const lore = join(root, '.lore');
  const wiki = join(lore, 'wiki');
  mkdirSync(join(wiki, 'component'), { recursive: true });
  writeFileSync(join(lore, 'map.json'), JSON.stringify(MAP));
  writeFileSync(join(lore, 'glossary.json'), JSON.stringify(GLOSSARY));
  const pages = [];
  for (let i = 1; i <= count; i++) {
    const id = 'page' + String(i).padStart(2, '0');
    const heading = withSlices ? '01 searchneedle 一句话' : '01 一句话';
    pages.push({
      id, module: 'lib/' + id + '.js', title: 'searchneedle ' + id, summary: '命中夹具',
      path: 'component/' + id + '.md', layer: 0,
      sections: [{ heading, number: '01' }],
    });
    const body = withSlices ? 'x'.repeat(900) : '正文。';
    writeFileSync(join(wiki, 'component', id + '.md'),
      ['---', 'title: ' + id, '---', '# ' + id, '', '## ' + heading, '', body, ''].join('\n'));
  }
  // pages:[null] 让索引侧也有一行降级：hint 的「 另外，」拼接才有第二段可连（§7.15 的拼接规则）。
  writeFileSync(join(wiki, '.manifest.json'), JSON.stringify({
    generated: 'g',
    axes: [{ id: 'component', label: 'Component', pages: [null, ...pages] }],
  }));
  return root;
}

test('mcp §7.16.1: 12 条命中且未超预算 → truncated 恰一条 hits(dropped=4,total=12)，hint 提「另外」「缩小 query」', async () => {
  const root = askRepo(12);
  try {
    const p = payload((await rpc(root, [call(1, 'lore_ask', { query: 'searchneedle' })]))[0]);
    assert.equal(p.hits.length, 8, 'ASK_MAX 留 8 条');
    assert.deepEqual(p.truncated, [{ field: 'hits', dropped: 4, total: 12 }],
      '未超预算也必须报出 ASK_MAX 丢掉的 4 条（早退分支不许吞 extras）');
    assert.match(p.hint, /另有 4 条命中未列出/);
    assert.match(p.hint, /缩小 query/);
    assert.ok(p.hint.includes(' 另外，'), '与索引侧 hint 用「 另外，」连接：' + p.hint);
    assert.ok(JSON.stringify(p).length <= DEFAULT_LIMIT);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('mcp §7.16.1: 命中 ≤8 → 无 hits 截断条目、无该 hint', async () => {
  const root = setupRepo();
  try {
    const p = payload((await rpc(root, [call(1, 'lore_ask', { query: 'hook' })]))[0]);
    assert.ok(p.hits.length <= 8);
    assert.equal('truncated' in p, false, '没到 ASK_MAX 上限就不报截断');
    assert.equal('hint' in p, false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('mcp §7.16.1: 12 条命中 + 长切片（预算也截断）→ hits 条目只一条、total=12、dropped=12−实际返回条数', async () => {
  const root = askRepo(12, { withSlices: true });
  try {
    const p = payload((await rpc(root, [call(1, 'lore_ask', { query: 'searchneedle' })]))[0]);
    assert.ok(p.hits.length < 8, '长切片必须触发预算截断：' + p.hits.length);
    const hitsEntries = p.truncated.filter(entry => entry.field === 'hits');
    assert.equal(hitsEntries.length, 1, '不合并会出现两条、total 打架：' + JSON.stringify(p.truncated));
    assert.equal(hitsEntries[0].total, 12, 'total 恒为真实命中数');
    assert.equal(hitsEntries[0].dropped, 12 - p.hits.length);
    assert.match(p.hint, /缩小 query/);
    assert.ok(JSON.stringify(p).length <= DEFAULT_LIMIT);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// 2026-12-11 评审 #2：hint 的「另有 N 条」必须与 truncated.dropped **同源**。
// 旧实现按 ASK_MAX 在进预算闸**之前**算：预算再砍几刀后，hint 说「另有 4 条」而 truncated 报 dropped 7。
test('mcp §7.16.1: 12 条命中 + 长切片（两条截断同时发生）→ hint 的数字与 truncated.dropped 一致', async () => {
  const root = askRepo(12, { withSlices: true });
  try {
    const p = payload((await rpc(root, [call(1, 'lore_ask', { query: 'searchneedle' })]))[0]);
    const hitsEntry = p.truncated.find(entry => entry.field === 'hits');
    assert.ok(hitsEntry, '双截断场景必须报 {field:"hits"}：' + JSON.stringify(p.truncated));
    assert.ok(p.hits.length < 8, '预算截断必须真的少返回，否则两条截断没同时发生：' + p.hits.length);
    const m = /另有 (\d+) 条命中未列出/.exec(p.hint);
    assert.ok(m, 'hint 必须报「另有 N 条」：' + p.hint);
    assert.equal(Number(m[1]), hitsEntry.dropped,
      'hint 的数字必须与 truncated.dropped 同源：hint=' + p.hint + ' truncated=' + JSON.stringify(p.truncated));
    assert.equal(hitsEntry.dropped, hitsEntry.total - p.hits.length, 'dropped = total − 实际返回条数');
    assert.ok(p.hint.endsWith('缩小 query 可看到更精确的结果。'), '命中提示排在最后（数据源提示在前）：' + p.hint);
    assert.ok(JSON.stringify(p).length <= DEFAULT_LIMIT, '提示变长也不能把输出顶超预算');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// 2026-12-11 评审 #2：超 20k 截断时先写 out.hint = PAGE_HINT，withDegradation 的
// 「缺 hint 才补」规则便不再覆盖它 →「页面超预算 + 索引降级」时索引提示整段丢失。
// 修法是把预算提示与数据源提示按同一连接词合并，两类都要出现。
test('mcp §7.15: 超 20k 截断 + 索引字段级降级 → hint 同时含预算提示与「部分条目不合规」', async () => {
  const root = bigPageRepo();
  try {
    const manifest = JSON.parse(readFileSync(join(root, '.lore', 'wiki', '.manifest.json'), 'utf8'));
    manifest.axes[0].pages.unshift(null);                    // 一条坏条目被跳过 → level === 'field'
    writeFileSync(join(root, '.lore', 'wiki', '.manifest.json'), JSON.stringify(manifest));
    const p = okPayload((await rpc(root, [call(1, 'lore_page', { id: 'lib/big.js' })]))[0]);
    assert.ok(p.truncated && p.truncated.content, '夹具必须触发 20k 截断');
    assert.match(p.hint, /页面超过 20,000 字符预算/, '预算提示不能丢：' + p.hint);
    assert.match(p.hint, /部分条目不合规/, '索引降级提示不能丢：' + p.hint);
    assert.doesNotMatch(p.hint, /损坏的 JSON/, '字段级降级不说损坏：' + p.hint);
    assert.ok(p.hint.includes(' 另外，'), '两类提示用统一连接词拼接：' + p.hint);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// ---------------------------------------------------------------------------
// 计划 §7.16.2（t-47）：补 §7.15 的两条边角用例（只加测试，不改实现）。
// ---------------------------------------------------------------------------
// ① axes:[null, …]：轴级过滤丢弃整条轴 → 索引不可信 → 未知页走降级返回（而不是 isError）。
test('mcp §7.16.2: axes:[null, …] → 轴级降级行 + 索引不可信，未知页走降级返回', async () => {
  const root = setupRepo();
  try {
    const manifest = JSON.parse(readFileSync(join(root, '.lore', 'wiki', '.manifest.json'), 'utf8'));
    manifest.axes = [null, ...manifest.axes];
    writeFileSync(join(root, '.lore', 'wiki', '.manifest.json'), JSON.stringify(manifest));
    const reply = (await rpc(root, [call(1, 'lore_page', { id: 'lib/ghost.js' })]))[0];
    assert.equal(reply.result.isError, undefined, '丢了整条轴 → 「这页不存在」不可信，不许报 isError');
    const p = payload(reply);
    assert.ok(
      p.degradation.some(line => line.includes('有结构不合规的轴')),
      '轴级降级行不能被未知页分支吞掉：' + JSON.stringify(p.degradation),
    );
    assert.equal(p.id, null);
    assert.equal(p.content, '');
    assert.deepEqual(p.sections, []);
    assert.equal(p.hint, '页面索引有部分条目不合规——跑 "lore sync finalize" 重建可补齐；当前结果只是不全，不是损坏。');
    assert.doesNotMatch(p.hint, /损坏的 JSON/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// ② 索引完好 + 单页 EISDIR：hint 用**整源**文案（索引本身没坏），notice 只留短句。
test('mcp §7.16.2: 索引完好 + 单页 EISDIR → hint 为 HINT.manifest，notice 是短句（不含「已跳过该页内容」）', async () => {
  const root = setupRepo();
  try {
    const pagePath = join(root, '.lore', 'wiki', 'component', 'lib__hook.js.md');
    rmSync(pagePath, { force: true });                 // 同名**目录**：existsSync 真、readFileSync 抛 EISDIR
    mkdirSync(pagePath, { recursive: true });
    const p = okPayload((await rpc(root, [call(1, 'lore_page', { id: 'lib/hook.js' })]))[0]);
    assert.match(p.notice, /页面文件不可读/);
    assert.doesNotMatch(p.notice, /已跳过该页内容/, 'notice 只留短句');
    // 索引完好（level === null）→ 说「索引不可用」是对的；说「部分条目不合规」才是错的。
    assert.equal(p.hint, '页面索引不可用：跑 "lore sync finalize" 重建页面索引后再查；损坏的 JSON 不会自动修复。');
    assert.doesNotMatch(p.hint, /部分条目不合规/);
    assert.ok(
      p.degradation.some(line => /页面文件不可读（[A-Z]+）——已跳过该页内容/.test(line)),
      '完整句留在 degradation 里：' + JSON.stringify(p.degradation),
    );
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// ---------------------------------------------------------------------------
// 计划 §7.16.3（t-40 / 台账 L）：droppedChars 按「实际保留的正文字符数」计。
// truncateBlock 的 safeSlice 回退 & 标记文本曾经都让报数偏（多报 / 少报各一处）。
// ---------------------------------------------------------------------------
const sectionMarkerLen = (text) => {
  const m = /\n…\[本节已截断 \d+ 字符\]$/.exec(text);
  return m ? m[0].length : 0;
};

test('mcp §7.16.3: 围栏回退的 droppedChars 按实际保留正文计（标记文本不算保留）', async () => {
  const root = bigPageRepo();
  try {
    const src = readFileSync(join(root, '.lore', 'wiki', 'component', 'huge.md'), 'utf8');
    const p = payload((await rpc(root, [call(1, 'lore_page', { id: 'lib/huge.js' })]))[0]);
    const markerLen = sectionMarkerLen(p.content);
    assert.ok(markerLen > 0, '夹具必须触发单节字符截断：' + p.content.slice(-80));
    const keptChars = p.content.length - markerLen;             // 标记不算保留
    assert.equal(p.truncated.content.droppedChars, src.length - keptChars,
      'droppedChars = 原文长度 − 实际保留正文长度（safeSlice 回退后的真实长度）');
    assert.ok(p.truncated.content.droppedChars > src.length - p.content.length,
      '标记文本不许算进保留长度（旧写法会把 dropped 少算一个标记）');
    assert.equal((p.content.split(BT.repeat(3)).length - 1) % 2, 0, '仍不留半截代码块');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('mcp §7.16.3: 多节页（一节截断 + 一节整节丢弃）→ droppedChars 汇总，整节按其全文计入', async () => {
  const root = setupRepo();
  try {
    const big = 'a'.repeat(20500);
    const droppedBody = 'z'.repeat(500);
    const src = ['---', 'title: lib/multi.js', 'module: lib/multi.js', '---', '# lib/multi.js', '',
      '## 01 一句话', '', '一句话。', '',
      '## 03 30 秒看懂', '', big, '',
      '## 08 本页用到的词', '', droppedBody, ''].join('\n');
    writeFileSync(join(root, '.lore', 'wiki', 'component', 'multi.md'), src);
    const manifest = JSON.parse(readFileSync(join(root, '.lore', 'wiki', '.manifest.json'), 'utf8'));
    manifest.axes[0].pages.push({
      id: 'lib/multi.js', module: 'lib/multi.js', title: 'lib/multi.js', summary: '多节大页。',
      path: 'component/multi.md',
      sections: [{ heading: '01 一句话' }, { heading: '03 30 秒看懂' }, { heading: '08 本页用到的词' }],
    });
    writeFileSync(join(root, '.lore', 'wiki', '.manifest.json'), JSON.stringify(manifest));
    const p = payload((await rpc(root, [call(1, 'lore_page', { id: 'lib/multi.js' })]))[0]);
    const markerLen = sectionMarkerLen(p.content);
    assert.ok(markerLen > 0, '03 节必须做字符截断：' + p.content.slice(-80));
    assert.deepEqual(p.truncated.content.droppedSections, ['08 本页用到的词'], '整节被丢弃的要列出来');
    const keptChars = p.content.length - markerLen;
    assert.equal(p.truncated.content.droppedChars, src.length - keptChars,
      '多节汇总 = 原文长度 − 各节实际保留正文之和');
    assert.ok(p.truncated.content.droppedChars >= droppedBody.length + '## 08 本页用到的词'.length,
      '整节丢弃按其全文长度计入 dropped：' + p.truncated.content.droppedChars);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// 2026-12-11 评审 #1：capPageContent 的 blockAt 曾用「切片首行文本 === 标题行」判定节归属，
// 而 sliceSection 按**文本**取第一个匹配节 → 同一页出现两个完全相同的 `## 常见问题` 时，
// 第二块仍命中第一块的正文：输出里内容重复、keptChars 重复累加（droppedChars 报数偏）。
// 现在按**位置**取块（extractSections 的 ## 行区间），同名节各取各的。
test('mcp §7.16.3: 同名节按位置取块 —— 两块内容不重复、整节丢弃的 droppedChars 正确', async () => {
  const root = setupRepo();
  try {
    const firstBody = 'A'.repeat(1000);
    const secondBody = 'B'.repeat(12000);
    const tailBody = 'C'.repeat(12000);
    const src = ['---', 'title: lib/faq.js', 'module: lib/faq.js', '---', '# lib/faq.js', '',
      '## 常见问题', '', firstBody, '',
      '## 常见问题', '', secondBody, '',
      '## 08 本页用到的词', '', tailBody, ''].join('\n');
    writeFileSync(join(root, '.lore', 'wiki', 'component', 'faq.md'), src);
    const manifest = JSON.parse(readFileSync(join(root, '.lore', 'wiki', '.manifest.json'), 'utf8'));
    manifest.axes[0].pages.push({
      id: 'lib/faq.js', module: 'lib/faq.js', title: 'lib/faq.js', summary: '同名节。',
      path: 'component/faq.md',
      sections: [{ heading: '常见问题' }, { heading: '08 本页用到的词' }],
    });
    writeFileSync(join(root, '.lore', 'wiki', '.manifest.json'), JSON.stringify(manifest));
    const p = payload((await rpc(root, [call(1, 'lore_page', { id: 'lib/faq.js' })]))[0]);
    assert.ok(p.truncated && p.truncated.content, '夹具必须触发 20k 截断');
    // 数各自的字符总数（A 块 1000 / B 块 12000）：旧实现会把首块正文贴两次（A=2000）而 B 完全不出现。
    assert.equal((p.content.match(/A/g) ?? []).length, firstBody.length,
      '第一块只出现一次（同名节不许复用首块正文）');
    assert.equal((p.content.match(/B/g) ?? []).length, secondBody.length,
      '第二块必须是它自己的正文且只出现一次');
    assert.deepEqual(p.truncated.content.droppedSections, ['08 本页用到的词'], '只有末节放不下');
    // 无字符截断标记 → 保留正文就是 content 本身；droppedChars 必须与它自洽，且整节丢弃按全文计。
    assert.equal(p.truncated.content.droppedChars, src.length - p.content.length,
      'droppedChars = 原文长度 − 实际保留正文长度');
    assert.ok(p.truncated.content.droppedChars >= tailBody.length,
      '整节丢弃按其全文长度计入 dropped：' + p.truncated.content.droppedChars);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// ---------------------------------------------------------------------------
// 计划 §7.16.6（t-45 / 台账 R）：lore_glossary 的坏词条不再静默。
// 降级行点名条数 + 字段级 hint（HINT_FIELD.glossary）；拼接顺序「地图 → glossary → 索引 → 读态」。
// ---------------------------------------------------------------------------
test('mcp §7.16.6: hintForSources 的 glossary 段插在地图与索引之间（拼接顺序写死）', async () => {
  const MAP_FIELD = '地图有部分字段/条目不合规——跑 "lore map" 重新生成可补齐；当前结果只是不全，不是损坏。';
  const GLOSSARY_FIELD = '术语表有部分条目不合规——跑 "lore glossary" 重新生成可补齐；当前结果只是不全，不是损坏。';
  const MANIFEST_FIELD = '页面索引有部分条目不合规——跑 "lore sync finalize" 重建可补齐；当前结果只是不全，不是损坏。';
  const [all, onlySource, onlyField, none] = await hintProbe([
    { mapLevel: 'field', glossaryLevel: 'field', manifestLevel: 'field', readstateFailed: false },
    { glossaryLevel: 'source' },
    { glossaryLevel: 'field' },
    { mapLevel: null, glossaryLevel: null, manifestLevel: null, readstateFailed: false },
  ]);
  assert.equal(all, MAP_FIELD + ' 另外，' + GLOSSARY_FIELD + ' 另外，' + MANIFEST_FIELD,
    '顺序必须是 地图 → glossary → 索引');
  assert.equal(onlySource, '术语表数据源不可用：跑 "lore glossary" 重新生成术语表后再查；损坏的 JSON 不会自动修复。',
    '整源文案逐字不变');
  assert.equal(onlyField, GLOSSARY_FIELD);
  assert.equal(none, null, '全空 → null（调用方据此不输出 hint 键）');
});

test('mcp §7.16.6: 坏词条 → 合法词条照常返回 + 降级行点名 1 条 + 字段级 hint', async () => {
  const root = setupRepo();
  try {
    writeFileSync(join(root, '.lore', 'glossary.json'), JSON.stringify({
      version: 1,
      terms: [null, { term: 'hook', plain: 'git 提交后自动跑的脚本。', appearsIn: ['lib/hook.js'], source: 'code' }],
    }));
    const p = okPayload((await rpc(root, [call(1, 'lore_glossary')]))[0]);
    assert.deepEqual(p.terms.map(t => t.term), ['hook'], '合法词条照常返回（不是整表判死）');
    assert.equal(p.count, 1);
    assert.ok(
      p.degradation.some(line => line.includes('有 1 条 terms 条目结构不合规（缺字符串 term）')),
      '坏词条必须点名条数：' + JSON.stringify(p.degradation),
    );
    assert.equal(p.hint, '术语表有部分条目不合规——跑 "lore glossary" 重新生成可补齐；当前结果只是不全，不是损坏。');
    assert.doesNotMatch(p.hint, /损坏的 JSON/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// 2026-12-11 t-45 收口：term 必须是**非空**字符串。只校验 typeof 会把 term: '' 当合规条目输出，
// 而壳端按真值过滤（site/shell.mjs 的 `t && t.term`）会把它丢掉 → 同一条数据两边口径不同。
test('mcp §7.16.6: term 为空串 → 与壳端口径一致（按坏词条丢弃 + 降级行点名 1 条）', async () => {
  const root = setupRepo();
  try {
    writeFileSync(join(root, '.lore', 'glossary.json'), JSON.stringify({
      version: 1,
      terms: [{ term: '' }, { term: 'x', plain: '一句话人话。', appearsIn: ['lib/hook.js'], source: 'code' }],
    }));
    const p = okPayload((await rpc(root, [call(1, 'lore_glossary')]))[0]);
    assert.deepEqual(p.terms.map(t => t.term), ['x'], '空串 term 不许当合规条目输出');
    assert.equal(p.count, 1);
    assert.ok(
      p.degradation.some(line => line.includes('有 1 条 terms 条目结构不合规')),
      '空串 term 必须计入丢弃并点名条数：' + JSON.stringify(p.degradation),
    );
    assert.match(p.hint, /部分条目不合规/);
    assert.doesNotMatch(p.hint, /损坏的 JSON/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('mcp §7.16.6: 术语表全合规 → 无降级行，且响应不含 hint 键', async () => {
  const root = setupRepo();
  try {
    const p = payload((await rpc(root, [call(1, 'lore_glossary')]))[0]);
    assert.equal(p.count, 2);
    assert.equal('degradation' in p, false, '全合规不许凭空多出降级行');
    assert.equal('hint' in p, false, '全合规不输出 hint 键');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// ---------------------------------------------------------------------------
// 计划 §7.16.7（t-46 / 台账 S）：lore_map 未知模块别吞降级行 + 轴缺 id 的键回退。
// ---------------------------------------------------------------------------
test('mcp §7.16.7: 地图有坏条目 + 未知模块 → 走降级返回（不报 isError）；地图完好时仍 isError', async () => {
  // (a) 数据源已降级（modules 有坏条目）→ 「未知」不可信，按降级返回
  const root = setupRepo();
  try {
    const map = JSON.parse(readFileSync(join(root, '.lore', 'map.json'), 'utf8'));
    map.modules = [null, ...map.modules];
    writeFileSync(join(root, '.lore', 'map.json'), JSON.stringify(map));
    const reply = (await rpc(root, [call(1, 'lore_map', { module: 'lib/ghost.js' })]))[0];
    assert.equal(reply.result.isError, undefined, '数据源已降级 → 不许把「未知」判成输入错误');
    const p = payload(reply);
    assert.ok(
      p.degradation.some(line => line.includes('有 1 条 modules 条目结构不合规')),
      'takeMap 已收集的降级行不能被 unknown module 吞掉：' + JSON.stringify(p.degradation),
    );
    assert.equal(p.hint, '地图有部分字段/条目不合规——跑 "lore map" 重新生成可补齐；当前结果只是不全，不是损坏。');
    assert.deepEqual(p.modules, [], '最小骨架：字段在、内容空');
    assert.equal(p.generated, null);
  } finally { rmSync(root, { recursive: true, force: true }); }

  // (b) 数据源完好 → 未知模块仍是输入错误
  const root2 = setupRepo();
  try {
    const reply = (await rpc(root2, [call(1, 'lore_map', { module: 'lib/ghost.js' })]))[0];
    assert.equal(reply.result.isError, true, '完好数据源上的未知模块必须是 isError');
    assert.match(reply.result.content[0].text, /unknown module/);
  } finally { rmSync(root2, { recursive: true, force: true }); }
});

test('mcp §7.16.7: 轴缺 id 且该轴有正常页 → 页面键回退成「（无 id 的轴）」，不含 undefined', async () => {
  const root = setupRepo();
  try {
    const manifest = JSON.parse(readFileSync(join(root, '.lore', 'wiki', '.manifest.json'), 'utf8'));
    // 轴缺 id，但 pages 是正常数组（轴级不挡它）——键里的轴段必须回退。
    manifest.axes = [{ label: 'NoId', pages: manifest.axes[0].pages }];
    writeFileSync(join(root, '.lore', 'wiki', '.manifest.json'), JSON.stringify(manifest));
    const reply = (await rpc(root, [call(1, 'lore_page', { id: 'lib/hook.js' })]))[0];
    assert.equal(reply.result.isError, undefined, '轴缺 id 不该让页面读不到');
    const p = payload(reply);
    assert.match(p.id, /（无 id 的轴）/, '轴段用可读占位：' + p.id);
    assert.doesNotMatch(p.id, /undefined/);
    assert.match(p.content, /## 01 一句话/, '页面正文照常返回');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
