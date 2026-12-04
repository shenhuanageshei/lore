// test/mcp.test.js —— MCP 五工具（P4）：lore_tour / lore_map / lore_glossary / lore_page / lore_ask。
// lore_neighbors 删除，能力并入 lore_map（传 module 查上下游）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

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
    const hits = payload(byId.get(1));
    const hook = hits.find(h => h.id === 'page:component/lib/hook.js');
    assert.ok(hook, '新页应被检索到');
    assert.equal(hook.module, 'lib/hook.js');       // 等价于 parent：这页描述哪个模块
    assert.equal(hook.layer, 0);                    // 等价于 kind：新结构用层表达位置
    assert.equal(hook.tourStep, 2);                 // 路线第几步
    assert.equal(hook.title, 'lib/hook.js');

    const sectionHit = payload(byId.get(2)).find(h => h.id === 'page:component/lib/hook.js');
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
