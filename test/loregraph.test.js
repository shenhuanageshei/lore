// test/loregraph.test.js —— lib/loregraph.js 的只读图查询载荷（t-29 S1）。
// 覆盖：正常全图 / 单模块上下游 / 大图与单模块都过 6,000 预算闸（truncated 与总数对账）/
//       坏 JSON 降级 / 结构不合规降级（含「缺字段不当空」）/ 其它 IO 降级 / 缺文件 notice / 未知模块抛错。
// 纪律：全部在系统临时目录（mkdtempSync）里造夹具，跑完即删；本模块零写盘，用例只读产物。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { buildGraphPayload } from '../lib/loregraph.js';
import { DEFAULT_LIMIT } from '../lib/outcap.js';
import { MAP_HINT } from '../lib/mapload.js';

const size = v => JSON.stringify(v).length;

// 造一个只含 map.json（或什么都没有）的假 .lore 目录；调用方负责 rmSync。
function tmpLore(map, { raw = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'lore-graph-'));
  if (map !== undefined) writeFileSync(join(dir, 'map.json'), raw ? String(map) : JSON.stringify(map, null, 2));
  return dir;
}

function smallMap() {
  return {
    generated: { at: 'T', sha: 'abc123' },
    modules: [
      { id: 'lib/a.js', layer: 0, layerName: '入口层', fanIn: 0, fanOut: 1, sources: ['lib/a.js'], upstream: [], downstream: ['lib/b.js'] },
      { id: 'lib/b.js', layer: 1, layerName: '基础层', fanIn: 1, fanOut: 0, sources: ['lib/b.js'], upstream: ['lib/a.js'], downstream: [] },
    ],
    edges: [{ from: 'lib/a.js', to: 'lib/b.js', kind: 'import' }],
    tour: [{ step: 1, module: 'lib/a.js', why: '从这里读' }],
    entryPoints: [{ module: 'lib/a.js', score: 4 }],
    unresolved: [{ file: 'lib/b.js', specifier: './nope', reason: 'not found' }],
  };
}

test('loregraph: 全图载荷 —— 模块 / 层 / 边 / 路线 / 入口 / 未解析都在，且不加 truncated', () => {
  const dir = tmpLore(smallMap());
  try {
    const payload = buildGraphPayload(dir);
    assert.deepEqual(payload.modules.map(m => m.id), ['lib/a.js', 'lib/b.js']);
    const a = payload.modules.find(m => m.id === 'lib/a.js');
    assert.equal(a.layer, 0);
    assert.equal(a.layerName, '入口层');
    assert.equal(a.fanIn, 0);
    assert.equal(a.fanOut, 1);
    assert.equal(a.tourStep, 1);                 // 路线第 1 步
    assert.equal('extracted' in a, false);       // extracted=true 被瘦身掉（缺席 = true）
    assert.deepEqual(payload.generated, { at: 'T', sha: 'abc123' });
    assert.deepEqual(payload.layers, [
      { layer: 0, name: '入口层', modules: ['lib/a.js'] },
      { layer: 1, name: '基础层', modules: ['lib/b.js'] },
    ]);
    assert.deepEqual(payload.edges, [{ from: 'lib/a.js', to: 'lib/b.js', kind: 'import' }]);
    assert.equal(payload.tour.length, 1);
    assert.equal(payload.entryPoints.length, 1);
    assert.equal(payload.unresolved.length, 1);
    for (const absent of ['truncated', 'degradation', 'notice', 'hint']) {
      assert.equal(absent in payload, false, absent + ' 不该出现在正常载荷里');
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('loregraph: 单模块 —— 上游（谁用它）/ 下游（它用谁）/ 路线步，与 lore_map 同语义', () => {
  const dir = tmpLore(smallMap());
  try {
    const payload = buildGraphPayload(dir, { module: 'lib/b.js' });
    assert.equal(payload.id, 'lib/b.js');
    assert.equal(payload.layer, 1);
    assert.deepEqual(payload.upstream, ['lib/a.js']);
    assert.deepEqual(payload.downstream, []);
    assert.deepEqual(payload.upstreamModules, ['lib/a.js']);
    assert.deepEqual(payload.downstreamModules, []);
    // b 不在路线上：预算闸的瘦身语义是「tourStep 缺席 = 不在路线上」（见 lib/outcap.js）
    assert.equal('tourStep' in payload, false);
    assert.equal('modules' in payload, false);   // 单模块模式不夹带全图
    assert.equal('edges' in payload, false);

    const first = buildGraphPayload(dir, { module: 'lib/a.js' });
    assert.equal(first.tourStep, 1);
    assert.equal(first.why, '从这里读');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

function bigMap() {
  const modules = [];
  for (let i = 0; i < 400; i += 1) {
    const id = 'lib/module-' + String(i).padStart(3, '0') + '.js';
    modules.push({ id, layer: i % 3, layerName: '第 ' + ((i % 3) + 1) + ' 层', fanIn: i % 17, fanOut: i % 13, sources: [id] });
  }
  const edges = [];
  for (let i = 0; i < 1500; i += 1) {
    edges.push({
      from: modules[i % modules.length].id,
      to: modules[(i * 7 + 3) % modules.length].id,
      kind: 'import',
    });
  }
  return { generated: { at: 'T', sha: 'big' }, modules, edges, tour: [], entryPoints: [], unresolved: [] };
}

test('loregraph: 400 模块 / 1500 边的大图过 6,000 预算闸 —— 超限、有 truncated、计数对得上、确定性', () => {
  const dir = tmpLore(bigMap());
  try {
    const payload = buildGraphPayload(dir);
    assert.ok(size(payload) <= DEFAULT_LIMIT, '输出必须 ≤ ' + DEFAULT_LIMIT + ' 字符，实际 ' + size(payload));
    assert.ok(Array.isArray(payload.truncated) && payload.truncated.length > 0, '超预算必须报 truncated');
    const byField = new Map(payload.truncated.map(t => [t.field, t]));
    // 每个条目都要能对账：dropped + 实际保留条数 === total
    for (const entry of payload.truncated) {
      assert.equal(typeof entry.field, 'string');
      assert.ok(entry.dropped <= entry.total, entry.field + ': dropped 不能大于 total');
      const kept = Array.isArray(payload[entry.field]) ? payload[entry.field].length : 0;
      assert.equal(entry.dropped + kept, entry.total, entry.field + ': dropped + 保留条数 应等于 total');
    }
    assert.ok(byField.has('edges') || byField.has('modules'), '至少该报出边或模块的截断');
    if (byField.has('edges')) assert.equal(byField.get('edges').total, 1500);
    if (byField.has('modules')) assert.equal(byField.get('modules').total, 400);
    assert.equal(typeof payload.hint, 'string');
    assert.ok(payload.hint.length > 0);

    // 确定性：同输入两次 → 逐字节相同
    assert.equal(JSON.stringify(buildGraphPayload(dir)), JSON.stringify(payload));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('loregraph: 单模块模式同样过闸 —— 上下游极多时截断并报数', () => {
  const ids = [];
  for (let i = 0; i < 300; i += 1) ids.push('lib/dependent-' + String(i).padStart(3, '0') + '.js');
  const modules = [{ id: 'lib/hub.js', layer: 1, layerName: '基础层', fanIn: 300, fanOut: 0, sources: ['lib/hub.js'], upstream: ids, downstream: [] }];
  for (const id of ids) modules.push({ id, layer: 0, layerName: '入口层', fanIn: 0, fanOut: 1, sources: [id], upstream: [], downstream: ['lib/hub.js'] });
  const dir = tmpLore({ generated: { at: 'T' }, modules, edges: [], tour: [], entryPoints: [], unresolved: [] });
  try {
    const payload = buildGraphPayload(dir, { module: 'lib/hub.js' });
    assert.ok(size(payload) <= DEFAULT_LIMIT, '单模块输出也必须 ≤ ' + DEFAULT_LIMIT);
    assert.ok(Array.isArray(payload.truncated) && payload.truncated.length > 0);
    for (const entry of payload.truncated) {
      const kept = Array.isArray(payload[entry.field]) ? payload[entry.field].length : 0;
      assert.equal(entry.dropped + kept, entry.total, entry.field + ': 对账失败');
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('loregraph: 坏 JSON → degradation + 结构完整最小骨架（不抛错、不说成「没有依赖」）', () => {
  const dir = tmpLore('{"modules": [ this is not json', { raw: true });
  try {
    const payload = buildGraphPayload(dir);
    assert.ok(Array.isArray(payload.degradation) && payload.degradation.length > 0);
    assert.ok(payload.degradation[0].includes('map.json'));
    assert.equal('notice' in payload, false);       // 坏了 ≠ 没生成
    assert.equal(payload.generated, null);
    assert.deepEqual(payload.modules, []);
    assert.deepEqual(payload.layers, []);
    assert.deepEqual(payload.edges, []);
    assert.deepEqual(payload.tour, []);
    assert.deepEqual(payload.entryPoints, []);
    assert.deepEqual(payload.unresolved, []);
    assert.equal(typeof payload.hint, 'string');
    // 代码评审 🔵 #4：地图侧 hint 只允许出自 lib/mapload.js 的共享常量，不在本模块写第二份字面量。
    assert.equal(payload.hint, MAP_HINT);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('loregraph: 结构不合规（modules 不是数组）→ degradation + 完整骨架', () => {
  const dir = tmpLore({ generated: { at: 'T' }, modules: 'nope', edges: [] });
  try {
    const payload = buildGraphPayload(dir);
    assert.ok(payload.degradation.some(line => line.includes('modules')));
    for (const field of ['modules', 'layers', 'edges', 'tour', 'entryPoints', 'unresolved']) {
      assert.ok(Array.isArray(payload[field]), field + ' 必须仍在骨架里（数组）');
      assert.equal(payload[field].length, 0);
    }
    assert.equal(payload.generated, null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// 条目级校验（2026-12-09 评审 #1）：字段是数组 ≠ 条目可用。下游直接取 m.id / e.from，
// [null] 旧行为会抛 TypeError 被宿主报成 isError，违背「结构不合规 → degradation + 最小骨架、不抛错」。
test('loregraph: modules:[null, 合法条目] → 跳过坏条目 + degradation，不抛错', () => {
  const map = smallMap();
  map.modules = [
    null,
    { id: 'lib/a.js', layer: 0, layerName: '入口层', fanIn: 0, fanOut: 1, upstream: [], downstream: ['lib/b.js'] },
  ];
  const dir = tmpLore(map);
  try {
    const payload = buildGraphPayload(dir);
    assert.deepEqual(payload.modules.map(m => m.id), ['lib/a.js'], '合法条目照常输出');
    assert.ok(
      payload.degradation.some(line => line.includes('modules') && line.includes('条目结构不合规')),
      '被跳过的条目要进 degradation：' + JSON.stringify(payload.degradation),
    );
    assert.deepEqual(payload.layers.map(l => l.name), ['入口层']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('loregraph: edges:[null] / 混合条目 → 只保留 from+to 都是 string 的边并记 degradation', () => {
  const map = smallMap();
  map.edges = [null];
  const bad = tmpLore(map);
  try {
    const payload = buildGraphPayload(bad);                    // 不抛错
    assert.deepEqual(payload.edges, [], '坏条目被跳过（数组契约不破）');
    assert.ok(payload.degradation.some(line => line.includes('edges') && line.includes('条目结构不合规')));
  } finally {
    rmSync(bad, { recursive: true, force: true });
  }
  map.edges = [null, { from: 'lib/a.js' }, { from: 'lib/a.js', to: 'lib/b.js', kind: 'import' }];
  const mixed = tmpLore(map);
  try {
    const payload = buildGraphPayload(mixed);
    assert.deepEqual(payload.edges, [{ from: 'lib/a.js', to: 'lib/b.js', kind: 'import' }], '缺 to 的条目也算不合规');
    assert.ok(payload.degradation.some(line => /2 条 edges 条目结构不合规/.test(line)));
  } finally {
    rmSync(mixed, { recursive: true, force: true });
  }
});

// 计划 §7.12：tour / entryPoints 与 modules / edges 同属「下游直接取成员」的风险面，
// 条目级过滤现在也覆盖它们（与 lib/mcp.js 共用 lib/mapload.js 的同一份实现）。
test('loregraph: tour:[null] / entryPoints:[null] → 条目级过滤 + degradation，不抛错', () => {
  const map = smallMap();
  map.tour = [null, { step: 1, module: 'lib/a.js', why: '从这里读' }];
  map.entryPoints = [{ score: 4 }];
  const dir = tmpLore(map);
  try {
    const payload = buildGraphPayload(dir);
    assert.deepEqual(payload.tour, [{ step: 1, module: 'lib/a.js', why: '从这里读' }], '合法路线步照常保留');
    assert.deepEqual(payload.entryPoints, [], '缺 string module 的入口条目被跳过');
    assert.ok(
      payload.degradation.includes('map.json 有 1 条 tour 条目结构不合规，已跳过；跑 "lore map" 重新生成地图。'),
      JSON.stringify(payload.degradation),
    );
    assert.ok(
      payload.degradation.includes('map.json 有 1 条 entryPoints 条目结构不合规，已跳过；跑 "lore map" 重新生成地图。'),
      JSON.stringify(payload.degradation),
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('loregraph: 过滤后 modules 为空 → 整源不可用（最小骨架 + degradation，不抛错）', () => {
  const map = smallMap();
  map.modules = [null, { layer: 0 }, 'nope'];
  const dir = tmpLore(map);
  try {
    const payload = buildGraphPayload(dir);
    assert.equal(payload.generated, null);
    for (const field of ['modules', 'layers', 'edges', 'tour', 'entryPoints', 'unresolved']) {
      assert.ok(Array.isArray(payload[field]), field + ' 必须仍在骨架里（数组）');
      assert.equal(payload[field].length, 0);
    }
    assert.ok(payload.degradation.some(line => line.includes('过滤后 modules 为空')));
    assert.equal(typeof payload.hint, 'string');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// 2026-12-09 评审 #4：modules: [] 且没有任何条目被丢弃 = 仓库本来就没有可抽取模块
// （lore map 的正常产出），不是坏源——不能按最小骨架 + 「重新生成」处置（重生成还是空图）。
test('loregraph: modules: [] 且无条目被丢弃 → 合法空图（其余段照常 + note 点名「地图本身没有模块」）', () => {
  const dir = tmpLore({
    generated: { at: 'T', sha: 'empty' },
    modules: [],
    edges: [],
    tour: [],
    entryPoints: [],
    unresolved: [{ file: 'lib/a.js', specifier: './nope', reason: 'not found' }],
  });
  try {
    const payload = buildGraphPayload(dir);
    assert.deepEqual(payload.modules, []);
    assert.deepEqual(payload.layers, []);
    assert.deepEqual(payload.generated, { at: 'T', sha: 'empty' }, '其余段照常（不是骨架里的 null）');
    assert.equal(payload.unresolved.length, 1, '其它段照常返回');
    assert.equal('degradation' in payload, false, '合法空图不是降级：不许往 degradation 里塞');
    assert.equal('hint' in payload, false);
    assert.equal('truncated' in payload, false);
    assert.match(payload.note, /地图里没有模块/);
    assert.match(payload.note, /合法空图/);
    assert.doesNotMatch(payload.note, /过滤后/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// 同一份「modules 空」的载荷，来源不同 → 处置不同：合法空图照常返回；条目被过滤光才是整源不可用。
test('loregraph: 「过滤后为空」仍是整源不可用，文案与合法空图区分（不输出合法空图的 note）', () => {
  const legal = tmpLore({ generated: { at: 'T' }, modules: [], edges: [], tour: [], entryPoints: [], unresolved: [] });
  const filtered = tmpLore({ generated: { at: 'T' }, modules: [null, 'nope'], edges: [], tour: [], entryPoints: [], unresolved: [] });
  try {
    const ok = buildGraphPayload(legal);
    const bad = buildGraphPayload(filtered);
    assert.equal('degradation' in ok, false, '合法空图不降级');
    assert.equal(bad.generated, null, '过滤后为空 → 最小骨架');
    assert.deepEqual(bad.modules, []);
    assert.ok(bad.degradation.some(line => line.includes('过滤后 modules 为空')), JSON.stringify(bad.degradation));
    assert.match(bad.hint, /lore map/);
    assert.equal('note' in bad, false, '过滤后为空不是合法空图，不输出「合法空图」的 note');
    assert.ok(!bad.degradation.some(line => line.includes('合法空图')));
  } finally {
    rmSync(legal, { recursive: true, force: true });
    rmSync(filtered, { recursive: true, force: true });
  }
});

test('loregraph: 单字段缺失不当空 —— edges 缺失记 degradation 且不输出 edges: []', () => {
  const map = smallMap();
  delete map.edges;
  const dir = tmpLore(map);
  try {
    const payload = buildGraphPayload(dir);
    assert.ok(payload.degradation.some(line => line.includes('edges')), 'degradation 必须点名 edges');
    assert.equal('edges' in payload, false, '绝不用 [] 冒充「没有依赖」');
    assert.deepEqual(payload.modules.map(m => m.id), ['lib/a.js', 'lib/b.js']);   // 其余段仍可用
    assert.equal(payload.tour.length, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('loregraph: 其它 IO 失败（map.json 是目录）→ 同样走 degradation，不抛错', () => {
  const dir = tmpLore(undefined);
  mkdirSync(join(dir, 'map.json'));
  try {
    const payload = buildGraphPayload(dir);
    assert.ok(Array.isArray(payload.degradation) && payload.degradation.length > 0);
    assert.ok(payload.degradation[0].includes('不可读'), 'IO 类降级要说「不可读」而不是「解析失败」');
    assert.deepEqual(payload.modules, []);
    assert.equal('notice' in payload, false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('loregraph: map.json 还没生成 → notice（不是 degradation，也不抛错）', () => {
  const dir = tmpLore(undefined);
  try {
    const payload = buildGraphPayload(dir);
    assert.deepEqual(Object.keys(payload), ['notice']);
    assert.equal(typeof payload.notice, 'string');
    assert.ok(payload.notice.length > 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('loregraph: 未知模块 → 抛明确错误（输入错误不被降级吞掉）', () => {
  const dir = tmpLore(smallMap());
  try {
    assert.throws(() => buildGraphPayload(dir, { module: 'lib/nope.js' }), /unknown module: lib\/nope\.js/);
    assert.throws(() => buildGraphPayload(dir, { id: 'lib/nope.js' }), /unknown module/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
