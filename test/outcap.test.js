// test/outcap.test.js —— lib/outcap.js 的预算闸纯函数（t-34 S1）。
// 覆盖：瘦身 / 字段级丢弃顺序 / 条目级排序与截断 / dropped+total 对账 /
//       截断说明自身参与计量 / 确定性 / 最小骨架 / 形状推断 / 单模块优先级 / 元信息不被丢。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { capPayload, DEFAULT_LIMIT } from '../lib/outcap.js';

const size = v => JSON.stringify(v).length;
const pad = (n = 200) => 'x'.repeat(n);
const mod = (id, fanIn, fanOut, extra = {}) => ({ id, layer: 0, layerName: '入口层', fanIn, fanOut, ...extra });

test('outcap: 未超限 → 原样返回，不加 truncated / hint；默认预算 6000', () => {
  assert.equal(DEFAULT_LIMIT, 6000);
  const payload = {
    generated: { at: 'T' },
    modules: [mod('lib/a.js', 0, 1)],
    layers: [{ layer: 0, name: '入口层', modules: ['lib/a.js'] }],
    edges: [{ from: 'lib/a.js', to: 'lib/b.js', kind: 'import' }],
    tour: [{ step: 1, module: 'lib/a.js', why: '从这里读' }],
    entryPoints: [{ module: 'lib/a.js', score: 4 }],
    unresolved: [],
  };
  const out = capPayload(payload);
  assert.equal('truncated' in out, false);
  assert.equal('hint' in out, false);
  assert.deepEqual(out, payload);
  assert.ok(size(out) <= DEFAULT_LIMIT);
});

test('outcap: 先瘦身 —— extracted===true 不输出、tourStep==null 不输出（false / 2 是信息，保留）', () => {
  const payload = {
    modules: [
      { id: 'lib/a.js', extracted: true, tourStep: null, fanIn: 0, fanOut: 0 },
      { id: 'lib/b.js', extracted: false, tourStep: 2, fanIn: 0, fanOut: 0 },
    ],
  };
  const out = capPayload(payload);
  const a = out.modules.find(m => m.id === 'lib/a.js');
  const b = out.modules.find(m => m.id === 'lib/b.js');
  assert.deepEqual(a, { id: 'lib/a.js', fanIn: 0, fanOut: 0 });
  assert.equal('extracted' in a, false);
  assert.equal('tourStep' in a, false);
  assert.equal(b.extracted, false);
  assert.equal(b.tourStep, 2);
  // 瘦身确实省字节（实测本仓模块段 5,102 → 3,725 的同一机制）
  const fat = { modules: Array.from({ length: 5 }, (_, i) => ({ id: 'lib/m' + i + '.js', extracted: true, tourStep: null, fanIn: i, fanOut: 0 })) };
  assert.ok(size(capPayload(fat)) < size(fat));
});

test('outcap: 字段级丢弃按形状优先级（unresolved → entryPoints → …），每次写一条 dropped/total', () => {
  const payload = {
    generated: { at: 'T' },
    modules: [mod('lib/a.js', 0, 1), mod('lib/b.js', 1, 0)],
    layers: [{ layer: 0, name: '入口层', modules: ['lib/a.js', 'lib/b.js'] }],
    edges: [{ from: 'lib/a.js', to: 'lib/b.js', kind: 'import' }],
    tour: [{ step: 1, module: 'lib/a.js', why: '从这里读' }],
    entryPoints: [{ module: 'lib/a.js', score: 4, reasons: [pad(400)] }],
    unresolved: [{ file: 'lib/a.js', specifier: './x', reason: pad(400) }],
  };
  const expected = {
    ...payload,
    entryPoints: [],
    unresolved: [],
    truncated: [
      { field: 'unresolved', dropped: 1, total: 1 },
      { field: 'entryPoints', dropped: 1, total: 1 },
    ],
    hint: 'H',
  };
  const limit = size(expected);
  assert.ok(size(payload) > limit);
  const out = capPayload(payload, { limit, priority: 'map', hint: 'H' });
  assert.deepEqual(out, expected);
  assert.equal(out.edges.length, 1);            // 只丢低价值字段，边与模块没被牵连
  assert.equal(out.modules.length, 2);
  assert.ok(size(out) <= limit);
});

test('outcap: 截断说明（truncated + hint）自身参与计量 —— 不能把输出重新顶超预算', () => {
  const payload = {
    generated: { at: 'T' },
    modules: [mod('lib/a.js', 0, 1)],
    edges: [
      { from: 'lib/a.js', to: 'lib/b.js', kind: 'import' },
      { from: 'lib/b.js', to: 'lib/c.js', kind: 'import' },
      { from: 'lib/c.js', to: 'lib/d.js', kind: 'import' },
      { from: 'lib/d.js', to: 'lib/e.js', kind: 'import' },
      { from: 'lib/e.js', to: 'lib/f.js', kind: 'import' },
      { from: 'lib/f.js', to: 'lib/g.js', kind: 'import' },
      { from: 'lib/g.js', to: 'lib/h.js', kind: 'import' },
      { from: 'lib/h.js', to: 'lib/i.js', kind: 'import' },
    ],
    entryPoints: [{ module: 'lib/a.js', score: 4, reasons: [pad(300)] }],
    unresolved: [{ file: 'lib/a.js', specifier: './x', reason: pad(300) }],
  };
  // 只按「内容本身」算的预算：丢掉两个字段后内容恰好「贴线」，
  // 此时若再把 truncated + hint 拼上去就会超 → 预算闸必须继续裁条目。
  const contentAfterDrops = size({ ...payload, entryPoints: [], unresolved: [] });
  const limit = contentAfterDrops + 100;
  assert.ok(size(payload) > limit);
  const out = capPayload(payload, { limit, priority: 'map' });
  assert.ok(size(out) <= limit, '输出（含 truncated/hint）必须仍在预算内');
  assert.deepEqual(out.truncated.map(t => t.field), ['unresolved', 'entryPoints', 'edges']);
  const edgesEntry = out.truncated.find(t => t.field === 'edges');
  assert.ok(edgesEntry.dropped > 0 && edgesEntry.dropped < edgesEntry.total, '条目级截断要报 dropped/total');
  assert.ok(out.edges.length > 0 && out.edges.length < 8, '保留的边是前缀、不是清零');
});

test('outcap: 条目级 modules —— fanIn+fanOut 降序、同分 id 升序，留前 N 并报数', () => {
  const mods = [
    mod('lib/z-low.js', 0, 0, { pad: pad() }),
    mod('lib/c-tie.js', 1, 1, { pad: pad() }),
    mod('lib/b-tie.js', 2, 0, { pad: pad() }),
    mod('lib/a-top.js', 3, 4, { pad: pad() }),
    mod('lib/d-tie.js', 0, 2, { pad: pad() }),
    mod('lib/e-low.js', 0, 1, { pad: pad() }),
  ];
  // 权重：a-top 7 > b-tie 2 = c-tie 2 = d-tie 2 > e-low 1 > z-low 0，同分按 id 升序
  const sorted = [mods[3], mods[2], mods[1], mods[4], mods[5], mods[0]];
  const expected = {
    modules: sorted.slice(0, 3),
    truncated: [{ field: 'modules', dropped: 3, total: 6 }],
    hint: 'H',
  };
  const limit = size(expected);
  const out = capPayload({ modules: mods }, { limit, priority: 'map', hint: 'H' });
  assert.deepEqual(out, expected);
  assert.deepEqual(out.modules.map(m => m.id), ['lib/a-top.js', 'lib/b-tie.js', 'lib/c-tie.js']);
  assert.equal(out.truncated[0].dropped, out.truncated[0].total - out.modules.length);
});

test('outcap: 条目级 edges —— 按 from / to 字典序保留前缀（先排序再截断，不是原序前 N）', () => {
  const edges = [
    { from: 'm3', to: 'm1', kind: 'import', pad: pad(150) },
    { from: 'm1', to: 'm2', kind: 'import', pad: pad(150) },
    { from: 'm1', to: 'm0', kind: 'import', pad: pad(150) },
    { from: 'm2', to: 'm9', kind: 'import', pad: pad(150) },
  ];
  const sorted = [edges[2], edges[1], edges[3], edges[0]];
  const expected = {
    edges: sorted.slice(0, 2),
    truncated: [{ field: 'edges', dropped: 2, total: 4 }],
    hint: 'H',
  };
  const limit = size(expected);
  const out = capPayload({ edges }, { limit, priority: 'map', hint: 'H' });
  assert.deepEqual(out, expected);
  assert.deepEqual(out.edges.map(e => e.from + '->' + e.to), ['m1->m0', 'm1->m2']);
});

test('outcap: 条目级 terms —— appearsIn.length 降序、同分 term 升序', () => {
  const terms = [
    { term: 'beta', appearsIn: ['a'], plain: pad(150) },
    { term: 'alpha', appearsIn: ['a', 'b', 'c'], plain: pad(150) },
    { term: 'gamma', appearsIn: ['a', 'b'], plain: pad(150) },
    { term: 'delta', appearsIn: [], plain: pad(150) },
    { term: 'epsilon', appearsIn: ['a', 'b'], plain: pad(150) },
  ];
  const sorted = [terms[1], terms[4], terms[2], terms[0], terms[3]];
  const expected = {
    terms: sorted.slice(0, 2),
    truncated: [{ field: 'terms', dropped: 3, total: 5 }],
    hint: 'H',
  };
  const expectedPayload = { version: 1, ...expected };
  const limit = size(expectedPayload);
  const out = capPayload({ version: 1, terms }, { limit, priority: 'glossary', hint: 'H' });
  assert.deepEqual(out.terms, expected.terms);
  assert.deepEqual(out.truncated, expected.truncated);
  assert.equal(JSON.stringify(out).length <= limit, true);
});

test('outcap: lore_ask 的 hits 按 score 降序；lore_tour 的 steps 保留路线前缀（原序）', () => {
  const hits = [
    { id: 'page:component/p3', score: 1, slice: pad(200) },
    { id: 'page:component/p1', score: 9, slice: pad(200) },
    { id: 'page:component/p2', score: 5, slice: pad(200) },
  ];
  const askExpected = {
    hits: [hits[1], hits[2]],
    truncated: [{ field: 'hits', dropped: 1, total: 3 }],
    hint: 'H',
  };
  const askLimit = size(askExpected);
  const ask = capPayload({ hits }, { priority: 'ask', limit: askLimit, hint: 'H' });
  assert.deepEqual(ask, askExpected);

  const steps = [
    { step: 1, module: 'lib/cli.js', why: pad(120) },
    { step: 2, module: 'lib/hook.js', why: pad(120) },
    { step: 3, module: 'lib/journal.js', why: pad(120) },
  ];
  const tourExpected = {
    generated: 'T',
    steps: steps.slice(0, 2),
    truncated: [{ field: 'steps', dropped: 1, total: 3 }],
    hint: 'H',
  };
  const tourLimit = size(tourExpected);
  const tour = capPayload({ generated: 'T', steps }, { priority: 'tour', limit: tourLimit, hint: 'H' });
  assert.deepEqual(tour, tourExpected);
});

test('outcap: 形状推断 —— 省略 priority 时按 payload 形状（hits / terms / steps / modules）选策略', () => {
  const hits = [{ id: 'p1', score: 9, slice: pad(200) }, { id: 'p2', score: 1, slice: pad(200) }];
  const expected = {
    hits: [hits[0]],
    truncated: [{ field: 'hits', dropped: 1, total: 2 }],
    hint: 'H',
  };
  const out = capPayload({ hits }, { limit: size(expected), hint: 'H' });   // 不传 priority
  assert.deepEqual(out, expected);

  const terms = [{ term: 'a', appearsIn: ['x', 'y'], plain: pad(200) }, { term: 'b', appearsIn: ['x'], plain: pad(200) }];
  const termsExpected = {
    terms: [terms[0]],
    truncated: [{ field: 'terms', dropped: 1, total: 2 }],
    hint: 'H',
  };
  assert.deepEqual(capPayload({ terms }, { limit: size(termsExpected), hint: 'H' }), termsExpected);
});

test('outcap: lore_map 单模块 —— 先丢 sources / 外部包，再裁远端，最后才动近端', () => {
  const detail = {
    id: 'lib/hub.js',
    layer: 0,
    layerName: '入口层',
    fanIn: 2,
    fanOut: 2,
    depth: 1,
    why: '从这里读',
    sources: ['lib/hub.js', 'lib/' + pad(200)],
    upstream: ['lib/a.js', 'fs'],
    downstream: ['lib/b.js', 'path'],
    upstreamModules: ['lib/a.js'],
    downstreamModules: ['lib/b.js'],
    externalUpstream: ['fs', pad(200)],
  };
  const expected = {
    ...detail,
    sources: [],
    externalUpstream: [],
    truncated: [
      { field: 'sources', dropped: 2, total: 2 },
      { field: 'externalUpstream', dropped: 2, total: 2 },
    ],
    hint: 'H',
  };
  const limit = size(expected);
  assert.ok(size(detail) > limit);
  const out = capPayload(detail, { limit, priority: 'map-module', hint: 'H' });
  assert.deepEqual(out, expected);                      // 远端/近端一条没动
  assert.deepEqual(out.upstreamModules, ['lib/a.js']);
});

test('outcap: 无处可丢 → 最小骨架（字段在、内容空/null）+ truncated + hint，不抛错、不超预算', () => {
  const payload = {
    generated: { at: 'T' },
    modules: [{ id: 'lib/a.js', pad: pad(500) }],
    layers: [{ layer: 0, name: '入口层', modules: ['lib/a.js'] }],
    edges: [{ from: 'lib/a.js', to: 'lib/b.js', pad: pad(500) }],
    tour: [{ step: 1, module: 'lib/a.js' }],
    entryPoints: [{ module: 'lib/a.js' }],
    unresolved: [{ file: 'lib/a.js' }],
    blob: pad(50000),                                   // 非数组大字段：条目级裁不动 → 只能骨架
  };
  let out;
  assert.doesNotThrow(() => { out = capPayload(payload, { limit: 1200, priority: 'map' }); });
  assert.deepEqual(out.modules, []);
  assert.deepEqual(out.edges, []);
  assert.deepEqual(out.tour, []);
  assert.deepEqual(out.entryPoints, []);
  assert.deepEqual(out.layers, []);
  assert.deepEqual(out.unresolved, []);
  assert.equal(out.blob, null);
  assert.equal(out.generated, null);
  assert.ok(out.truncated.length >= 6);
  assert.equal(typeof out.hint, 'string');
  assert.ok(out.hint.length > 0);
  assert.ok(size(out) <= 1200);
});

test('outcap: degradation / notice 永不被丢；payload 自带的降级 hint 不被预算闸覆盖', () => {
  const degradation = ['map.json 解析失败（Unexpected end of JSON input）——已跳过该数据源；跑 "lore map" 重新生成地图。'];
  const payload = {
    degradation,
    hint: '地图数据源不可用：数据源坏了不会自动修复。',
    generated: null,
    modules: [mod('lib/a.js', 0, 0, { pad: pad(300) })],
    edges: [{ from: 'lib/a.js', to: 'lib/b.js', pad: pad(300) }],
    tour: [],
    entryPoints: [{ module: 'lib/a.js', pad: pad(300) }],
    layers: [],
    unresolved: [],
  };
  const out = capPayload(payload, { limit: 600, priority: 'map' });
  assert.deepEqual(out.degradation, degradation);
  assert.equal(out.hint, payload.hint);
  assert.ok(out.truncated.length > 0);
  assert.ok(size(out) <= 600);
});

// 计划 §7.16.1（t-44）：调用方在进闸**之前**丢掉的条目（lore_ask 的 ASK_MAX）必须报出来。
test('outcap: extraTruncated —— 未超预算也输出；条目级截断复用同 field 条目（total 保持真实命中数）', () => {
  // ① 预算充裕：extras 照常出现在 truncated 里（早退分支不能吞掉它们），hint 一并带出
  const small = { hits: [{ id: 'page:p1', score: 3 }] };
  const out = capPayload(small, {
    limit: DEFAULT_LIMIT,
    priority: 'ask',
    hint: 'H',
    extraTruncated: [{ field: 'hits', dropped: 4, total: 12 }],
  });
  assert.deepEqual(out.truncated, [{ field: 'hits', dropped: 4, total: 12 }]);
  assert.equal(out.hint, 'H');
  assert.deepEqual(out.hits, small.hits);
  assert.ok(size(out) <= DEFAULT_LIMIT);

  // ② 预算又截断：hits 条目只出现一次，total = 真实命中数 12，dropped = 12 − 实际返回条数
  const hits = Array.from({ length: 8 }, (_, i) => ({ id: 'page:p' + i, score: 9 - i, slice: pad(300) }));
  const capped = capPayload({ hits }, {
    limit: 900,
    priority: 'ask',
    extraTruncated: [{ field: 'hits', dropped: 4, total: 12 }],
  });
  const hitsEntries = capped.truncated.filter(entry => entry.field === 'hits');
  assert.equal(hitsEntries.length, 1, '同 field 只能有一条（两条 total 会打架）');
  assert.equal(hitsEntries[0].total, 12, 'total 恒为真实命中数（不是 ASK_MAX 之后的 8）');
  assert.equal(hitsEntries[0].dropped, 12 - capped.hits.length);
  assert.ok(capped.hits.length > 0 && capped.hits.length < 8);
  assert.ok(size(capped) <= 900);

  // 没有 extras 时行为不变：未超预算不加 truncated / hint
  const plain = capPayload(small, { limit: DEFAULT_LIMIT, priority: 'ask' });
  assert.equal('truncated' in plain, false);
  assert.equal('hint' in plain, false);
});

test('outcap: 确定性 —— 同输入 + 同预算连跑两次逐字节相同，且不改入参', () => {
  const payload = {
    generated: { at: 'T', sha: 'abc' },
    modules: Array.from({ length: 20 }, (_, i) => mod('lib/m' + String(i).padStart(2, '0') + '.js', i % 4, i % 3, { pad: pad(80) })),
    edges: Array.from({ length: 40 }, (_, i) => ({ from: 'lib/m' + (i % 20) + '.js', to: 'lib/m' + ((i * 7) % 20) + '.js', kind: 'import', pad: pad(60) })),
    tour: Array.from({ length: 10 }, (_, i) => ({ step: i + 1, module: 'lib/m' + i + '.js', why: 'why ' + i })),
    entryPoints: Array.from({ length: 6 }, (_, i) => ({ module: 'lib/m' + i + '.js', score: 10 - i })),
    layers: [{ layer: 0, name: '入口层', modules: ['lib/m0.js'] }],
    unresolved: [{ file: 'lib/m0.js', specifier: './nope', reason: 'not found' }],
  };
  const before = JSON.stringify(payload);
  const a = JSON.stringify(capPayload(payload, { limit: 1200, priority: 'map' }));
  const b = JSON.stringify(capPayload(payload, { limit: 1200, priority: 'map' }));
  assert.equal(a, b);
  assert.equal(JSON.stringify(payload), before);
  assert.ok(a.length <= 1200);
});
