// test/impact.test.js —— t-28 影响面 / 上下文包 / 全仓骨架（纯函数：零 IO，夹具全部在内存里）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  bfsBuildCount, closureOf, contextOf, impactOf, nearestModules, overviewOf, reachHops, resetBfsBuildCount,
} from '../lib/impact.js';

// 夹具只描述模块与依赖（不碰磁盘）：upstream = 依赖它的模块，downstream = 它依赖的模块。
function mod(id, { upstream = [], downstream = [], layer = 1, layerName = '编排层', depth = 1, loc = 10, external = [] } = {}) {
  return { id, upstream, downstream, layer, layerName, depth, loc, external };
}
function makeMap(modules, edges = []) { return { version: 3, modules, edges }; }

// B 依赖 A、C 依赖 B（import 边 B→A、C→B）：影响面沿反向边走，A 的 1 跳 = B，2 跳 = C。
const CHAIN = makeMap([
  mod('A', { upstream: ['B'], layer: 2, layerName: '基础层', depth: 2 }),
  mod('B', { upstream: ['C'], downstream: ['A'] }),
  mod('C', { downstream: ['B'], layer: 0, layerName: '入口层', depth: 0 }),
]);

test('impactOf: A→B→C 时 hits 含 hop=2 的 C（多跳生效，起点不进 hits）', () => {
  const r = impactOf(CHAIN, 'A');
  assert.equal(r.module, 'A');
  assert.equal(r.depth, 2);
  assert.equal(r.found, true);
  assert.deepEqual(r.hits, [{ module: 'B', hop: 1 }, { module: 'C', hop: 2 }]);
  assert.equal(r.total, 2);
  assert.equal(r.returned, 2);
  assert.equal(r.truncated, false);
  assert.deepEqual(r.cycles, []);
  assert.equal(r.hits.some(h => h.module === 'A'), false, '起点（hop 0）不是「被影响」');
});

test('impactOf: 只给 edges 的 map 同样能走反向边（两种表示取并集）', () => {
  const edgesOnly = makeMap([
    { id: 'A' }, { id: 'B' }, { id: 'C' },
  ], [
    { from: 'B', to: 'A' },        // B 依赖 A
    { from: 'C', to: 'B' },        // C 依赖 B
  ]);
  const r = impactOf(edgesOnly, 'A', { depth: 2 });
  assert.deepEqual(r.hits, [{ module: 'B', hop: 1 }, { module: 'C', hop: 2 }]);
  // depth=1 时 C 在跳数之外：不展开、也不计入 total
  const shallow = impactOf(edgesOnly, 'A', { depth: 1 });
  assert.deepEqual(shallow.hits, [{ module: 'B', hop: 1 }]);
  assert.equal(shallow.total, 1);
});

test('impactOf: 同一模块取最小 hop；visited 去重不重复展开（菱形依赖）', () => {
  // A 被 B、C 依赖；B、C 都被 D 依赖 → D 到 A 有两条路径，hop 恒为 2，只出现一次。
  const diamond = makeMap([
    mod('A', { upstream: ['B', 'C'] }),
    mod('B', { upstream: ['D'], downstream: ['A'] }),
    mod('C', { upstream: ['D'], downstream: ['A'] }),
    mod('D', { downstream: ['B', 'C'] }),
  ]);
  const r = impactOf(diamond, 'A', { depth: 5 });
  assert.deepEqual(r.hits, [
    { module: 'B', hop: 1 },
    { module: 'C', hop: 1 },
    { module: 'D', hop: 2 },
  ]);
  assert.equal(r.total, 3);
  assert.equal(r.truncated, false);
});

test('impactOf: 三模块成环 → 有限步返回并列出环（环只报一次，已规范化；total 不随 depth 增长）', () => {
  // A→B→C→A（A 依赖 B、B 依赖 C、C 依赖 A）：upstream(A)=C、upstream(C)=B、upstream(B)=A。
  const ring = makeMap([
    mod('A', { upstream: ['C'], downstream: ['B'] }),
    mod('B', { upstream: ['A'], downstream: ['C'] }),
    mod('C', { upstream: ['B'], downstream: ['A'] }),
  ]);
  const r = impactOf(ring, 'A', { depth: 2 });          // 默认 depth 2：三模块都在可见子图内
  assert.equal(r.cycles.length, 1, JSON.stringify(r.cycles));
  const cycle = r.cycles[0];
  assert.equal(cycle[0], cycle[cycle.length - 1], '环以首尾同 id 表示');
  assert.deepEqual([...new Set(cycle)].sort(), ['A', 'B', 'C']);
  assert.deepEqual(r.hits, [{ module: 'C', hop: 1 }, { module: 'B', hop: 2 }]);
  // 有限性用**可复现的结构断言**证明（不用墙钟阈值：环内 BFS 是 visited 去重的确定性有限步，
  // 2000ms 这种阈值永远不会触发，等于这条断言失效）：
  // 撞回 visited（A 自己）即停该支 → cycles 恒 1 条、total 不随 depth 增长。
  for (const depth of [2, 3, 50]) {
    const at = impactOf(ring, 'A', { depth });
    assert.equal(at.cycles.length, 1, 'depth=' + depth + '：同一条环只报一次');
    assert.equal(at.total, 2, 'depth=' + depth + '：环不随 depth 增长（撞回 visited 即停）');
    assert.equal(at.hits.some(h => h.module === 'A'), false, 'depth=' + depth + '：起点不会被当成受影响模块');
  }
});

test('impactOf: 环经兄弟分支会合时也不漏报（BFS 就地判定会漏，DFS 上报层补上）', () => {
  // S 被 X、Y 依赖；X、Y 都被 Z 依赖；Z 又被 X 依赖 → X ↔ Z 成环。
  // BFS 里 Z 会先从 X（或 Y）到达；走另一支时 Z 已 visited，就地判定会漏掉这条环。
  const map = makeMap([
    mod('S', { upstream: ['X', 'Y'] }),
    mod('X', { upstream: ['Z'], downstream: ['S'] }),
    mod('Y', { upstream: ['Z'], downstream: ['S'] }),
    mod('Z', { upstream: ['X'], downstream: ['X', 'Y'] }),
  ]);
  const r = impactOf(map, 'S', { depth: 3 });
  assert.deepEqual(r.cycles, [['X', 'Z', 'X']], JSON.stringify(r.cycles));
});

test('impactOf: 截断时 total > returned 且 truncated=true（绝不静默截断）', () => {
  const modules = [mod('A', { upstream: ['m1', 'm2', 'm3', 'm4', 'm5'] })];
  for (let i = 1; i <= 5; i++) modules.push(mod('m' + i, { downstream: ['A'] }));
  const map = makeMap(modules);
  const r = impactOf(map, 'A', { depth: 1, limit: 2 });
  assert.equal(r.total, 5);
  assert.equal(r.returned, 2);
  assert.equal(r.truncated, true);
  assert.deepEqual(r.hits.map(h => h.module), ['m1', 'm2'], '按（hop, id）排序后取前 limit 个');
  const all = impactOf(map, 'A', { depth: 1, limit: 50 });
  assert.equal(all.truncated, false);
  assert.equal(all.hits.length, 5);
});

test('impactOf: 模块不存在 → found:false、零结果；非法 depth/limit 明确报错', () => {
  const r = impactOf(CHAIN, 'nope.js');
  assert.equal(r.found, false);
  assert.deepEqual(r.hits, []);
  assert.equal(r.total, 0);
  assert.equal(r.returned, 0);
  assert.equal(r.truncated, false);
  assert.throws(() => impactOf(CHAIN, 'A', { depth: 0 }), /depth must be a positive integer/);
  assert.throws(() => impactOf(CHAIN, 'A', { limit: -1 }), /limit must be a positive integer/);
});

test('nearestModules: 编辑距离最近的 3 个候选（只是相似，不是命中）', () => {
  const map = makeMap([
    mod('lib/hook.js'), mod('lib/home.js'), mod('lib/journal.js'), mod('lib/fold.js'), mod('tools/x.py'),
  ]);
  const near = nearestModules(map, 'lib/hook');
  assert.equal(near.length, 3);
  assert.equal(near[0].module, 'lib/hook.js', '少一个 .js 时最近的就是它');
  assert.ok(near.every(c => Number.isInteger(c.distance) && c.distance > 0));
  assert.equal(nearestModules(map, 'lib/hook.js').some(c => c.module === 'lib/hook.js'), false, '精确命中不作为候选');
  assert.equal(nearestModules(map, 'lib/hook', { limit: 1 }).length, 1);
});

test('contextOf: 层 / 上下游 / 外部包 / loc / 2 跳影响 / 页面路径（存在性由调用方注入）', () => {
  const map = makeMap([
    mod('lib/hook.js', {
      upstream: ['lib/run.js'], downstream: ['lib/journal.js'],
      layer: 2, layerName: '基础层', depth: 2, loc: 123, external: ['fs', 'path'],
    }),
    mod('lib/run.js', { downstream: ['lib/hook.js'] }),
    mod('lib/journal.js', { upstream: ['lib/hook.js'] }),
    mod('lib/cli.js', { upstream: ['lib/journal.js'], downstream: ['lib/run.js'] }),
  ]);
  const ctx = contextOf(map, 'lib/hook.js', { pageExists: rel => rel === 'component/lib__hook.js.md' });
  assert.equal(ctx.found, true);
  assert.equal(ctx.layer, 2);
  assert.equal(ctx.layerName, '基础层');
  assert.equal(ctx.depth, 2);
  assert.equal(ctx.fanIn, 1);
  assert.equal(ctx.fanOut, 1);
  assert.equal(ctx.loc, 123);
  assert.deepEqual(ctx.upstream, ['lib/run.js']);
  assert.deepEqual(ctx.downstream, ['lib/journal.js']);
  assert.deepEqual(ctx.external, ['fs', 'path']);
  assert.deepEqual(ctx.page, { path: 'component/lib__hook.js.md', exists: true });
  assert.equal(ctx.impact2.count, 2, '2 跳影响：run（1 跳）+ cli（2 跳）');
  assert.deepEqual(ctx.impact2.sample, ['lib/run.js', 'lib/cli.js']);
});

test('contextOf: 页面不存在 → exists:false；未注入 pageExists → exists:null（如实未知）', () => {
  const map = makeMap([mod('lib/hook.js', { loc: 5 })]);
  assert.equal(contextOf(map, 'lib/hook.js', { pageExists: () => false }).page.exists, false);
  assert.equal(contextOf(map, 'lib/hook.js').page.exists, null, '未注入时是未知，不是「没有页面」');
  // 旧地图（没有 modules[].loc）→ loc 为 null（不冒充 0 行）
  const old = makeMap([{ id: 'lib/hook.js', upstream: [], downstream: [] }]);
  assert.equal(contextOf(old, 'lib/hook.js').loc, null);
  // 模块不存在 → found:false（页面路径仍按 slug 规则给出，不拼磁盘路径）
  const miss = contextOf(map, 'lib/nope.js');
  assert.equal(miss.found, false);
  assert.equal(miss.page.path, 'component/lib__nope.js.md');
  assert.equal(miss.page.exists, null);
});

test('overviewOf: 枢纽按入边数排序；模块级 2 环被检出；附带 moduleTotal', () => {
  const map = makeMap([
    mod('hub', { upstream: ['a', 'b', 'c'], layerName: '基础层' }),
    mod('a', { downstream: ['hub'], upstream: ['x'] }),
    mod('b', { downstream: ['hub'] }),
    mod('c', { downstream: ['hub'] }),
    mod('x', { upstream: ['a'], downstream: ['a'] }),     // x ↔ a 互相依赖
    mod('y'),
  ]);
  const r = overviewOf(map);
  assert.deepEqual(Object.keys(r).sort(), ['cycles', 'hubs', 'moduleTotal'],
    '不放 orphanCandidates（语义未定义，不属本任务）；moduleTotal 是模块数单一真源');
  assert.equal(r.hubs[0].module, 'hub');
  assert.equal(r.hubs[0].fanIn, 3);
  assert.equal(r.hubs[0].layerName, '基础层');
  assert.deepEqual(r.cycles, [['a', 'x']], '模块级互相依赖（a 依赖 x 且 x 依赖 a）');
  assert.equal(overviewOf(map, { hubs: 1 }).hubs.length, 1);
  assert.throws(() => overviewOf(map, { hubs: 0 }), /hubs must be a positive integer/);
});

test('overviewOf: moduleTotal = 通过 modulesOf 过滤后的模块数（单一真源，CLI 不再复制一份判定）', () => {
  const map = makeMap([
    mod('a'), mod('b'),
    { id: '' },               // 空 id：不是模块（不过滤会多算）
    { name: 'no-id' },        // 缺 id：不是模块
    null,                     // 脏数据：不是模块
    'not-a-module',           // 非对象：不是模块
  ]);
  const r = overviewOf(map);
  const filtered = map.modules.filter(m => m && typeof m.id === 'string' && m.id).length;
  assert.equal(r.moduleTotal, filtered, 'overviewOf 的 moduleTotal 与 map.modules 过滤后的数目一致');
  assert.equal(r.moduleTotal, 2);
  assert.equal(r.hubs.length, 2, 'hubs 也只用过滤后的模块（同一份口径）');
  assert.equal(overviewOf(makeMap([])).moduleTotal, 0, '空地图 → 0，不抛');
});

// ---------------------------------------------------------------------------
// t-38（计划 §7.17.1）：reachHops —— 同一份 BFS 的 hop 保留面 + 邻接表按 map 记忆化
// ---------------------------------------------------------------------------
// S 的三条入边：m1 / m3 直接依赖 S（1 跳），m3 另有一条经 m1 → m2 的 3 跳长路 —— 多路径取短。
const HOPS = makeMap([
  mod('S'), mod('m1'), mod('m2'), mod('m3'), mod('lonely'),
], [
  { from: 'm1', to: 'S' },
  { from: 'm2', to: 'm1' },
  { from: 'm3', to: 'S' },
  { from: 'm3', to: 'm2' },
]);

test('reachHops: hop = BFS 最小跳数（多路径取短），hits 排序不变，hops 与 hits 一一对应', () => {
  const r = reachHops(HOPS, 'S', { direction: 'upstream' });
  assert.equal(r.found, true);
  assert.deepEqual(r.hits, [
    { module: 'm1', hop: 1 },
    { module: 'm3', hop: 1 },
    { module: 'm2', hop: 2 },
  ], 'hop 升序 → id 字典序（沿用 reachOf 的排序）');
  assert.equal(r.hops.get('m3'), 1, '多路径取短：m3 直接依赖 S，不该被那条经 m2 的 3 跳长路说成 3 跳');
  assert.equal(r.hops.get('m2'), 2);
  assert.equal(r.hops.has('S'), false, '起点（hop 0）不在 hits 里');
  assert.equal(r.hops.has('lonely'), false, '无入边的模块不出现');
  assert.deepEqual([...r.hops], r.hits.map(hit => [hit.module, hit.hop]), 'hops 与 hits 一一对应');
  // 与 closureOf 是同一份 BFS：id 集合与顺序完全一致（reachHops 不是第二份实现）
  assert.deepEqual(r.hits.map(hit => hit.module), closureOf(HOPS, 'S', { direction: 'upstream' }));
});

test('reachHops: depth 截断 1 跳；省略或 null = 完整闭包；非法 depth 抛错', () => {
  const one = reachHops(CHAIN, 'A', { direction: 'upstream', depth: 1 });
  assert.deepEqual(one.hits, [{ module: 'B', hop: 1 }]);
  assert.equal(one.hops.size, 1);
  const two = reachHops(CHAIN, 'A', { direction: 'upstream', depth: 2 });
  assert.deepEqual(two.hits, [{ module: 'B', hop: 1 }, { module: 'C', hop: 2 }]);
  // 省略 / null → Infinity（完整闭包）
  assert.deepEqual(reachHops(CHAIN, 'A', { direction: 'upstream' }).hits.map(h => h.module), ['B', 'C']);
  assert.deepEqual(reachHops(CHAIN, 'A', { direction: 'upstream', depth: null }).hits.map(h => h.module), ['B', 'C']);
  // 没有邻居的方向：found 仍为 true，hits / hops 为空
  const none = reachHops(CHAIN, 'A', { direction: 'downstream' });
  assert.equal(none.found, true);
  assert.deepEqual(none.hits, []);
  assert.equal(none.hops.size, 0);
  // 显式 depth 必须是正整数：0 / 负数 / 小数 / 字符串 / 对象一律抛错（不静默回落）
  for (const bad of [0, -1, 1.5, '2', {}]) {
    assert.throws(
      () => reachHops(CHAIN, 'A', { direction: 'upstream', depth: bad }),
      /depth must be a positive integer/,
      'depth=' + JSON.stringify(bad),
    );
  }
});

test('reachHops: 非法 direction 抛错；模块不在图 → found:false + 空 Map + 空数组', () => {
  assert.throws(() => reachHops(CHAIN, 'A', { direction: 'sideways' }), /direction must be "upstream" or "downstream"/);
  const miss = reachHops(CHAIN, 'nope.js', { direction: 'upstream' });
  assert.equal(miss.found, false);
  assert.equal(miss.hops instanceof Map, true);
  assert.equal(miss.hops.size, 0);
  assert.deepEqual(miss.hits, []);
  // 空地图同样不抛（只 found:false）
  const empty = reachHops(makeMap([]), 'A', { direction: 'upstream' });
  assert.equal(empty.found, false);
  assert.deepEqual(empty.hits, []);
});

test('邻接表按 map 对象记忆化：同一张地图连调 3 次只构建一次（t-38 可计数证据）', () => {
  // 用**新对象**：上面的夹具早已被查过、邻接表已缓存，而 reset 只清计数不清缓存。
  const map = JSON.parse(JSON.stringify(HOPS));
  resetBfsBuildCount();
  for (let i = 0; i < 3; i++) reachHops(map, 'S', { direction: 'upstream' });
  assert.equal(bfsBuildCount(), 1, '3 次查询共用同一份邻接表');
  // 缓存键是**对象本身**：两张新地图各建一次
  resetBfsBuildCount();
  const first = JSON.parse(JSON.stringify(HOPS));
  const other = makeMap([mod('X'), mod('Y', { upstream: ['X'] })]);
  reachHops(first, 'S', { direction: 'upstream' });
  reachHops(other, 'X', { direction: 'upstream' });
  assert.equal(bfsBuildCount(), 2, '不同 map 对象各自构建一次');
  // 同一张地图上的其它入口（impactOf / overviewOf / contextOf）吃同一份缓存
  resetBfsBuildCount();
  const third = makeMap([mod('Y'), mod('Z', { upstream: ['Y'] })]);
  impactOf(third, 'Y');
  overviewOf(third);
  contextOf(third, 'Y');
  assert.equal(bfsBuildCount(), 1, 'impactOf / overviewOf / contextOf 与 reachHops 共用邻接表');
});
