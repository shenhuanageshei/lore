// test/testmap.test.js —— t-33 测试 ↔ 代码边：closureOf（共用 BFS）+ testsOf 三档判定。
// 夹具是纯内存地图（不落盘）：方向口径按规格 §6.1（upstream = 谁依赖它 / downstream = 它依赖谁）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { closureOf, impactOf } from '../lib/impact.js';
import { HEURISTIC_EMPTY_NOTE, HEURISTIC_LIMITATION_NOTE, testsOf } from '../lib/testmap.js';

// 链：b 依赖 a，cli 依赖 b（→ a 的上游闭包 = b、cli）。
// 测试：a.test 直接 import a；b.test 只 import b；c.test 只 spawn cli（不 import 任何 lib 模块）。
function fixtureMap() {
  return {
    version: 4,
    modules: [
      { id: 'lib/a.js', upstream: ['lib/b.js'], downstream: [] },
      { id: 'lib/b.js', upstream: ['lib/cli.js'], downstream: ['lib/a.js'] },
      { id: 'lib/cli.js', upstream: [], downstream: ['lib/b.js'] },
      { id: 'lib/isolated.js', upstream: [], downstream: [] },
    ],
    edges: [
      { from: 'lib/b.js', to: 'lib/a.js', kind: 'import' },
      { from: 'lib/cli.js', to: 'lib/b.js', kind: 'import' },
    ],
    tests: [
      { id: 'test/a.test.js', imports: ['lib/a.js'], spawns: [] },
      { id: 'test/b.test.js', imports: ['lib/b.js'], spawns: [] },
      { id: 'test/c.test.js', imports: [], spawns: ['lib/cli.js'] },
    ],
  };
}

// ---------- closureOf（impactOf 与 testmap 共用的多跳 BFS） ----------

test('closureOf: upstream = 谁依赖它（入边）、downstream = 它依赖谁（出边）；depth 截断与完整闭包', () => {
  const map = fixtureMap();
  // a 被 b 依赖、b 被 cli 依赖 → a 的上游闭包 = b（1 跳）、cli（2 跳）
  assert.deepEqual(closureOf(map, 'lib/a.js', { direction: 'upstream' }), ['lib/b.js', 'lib/cli.js']);
  // 反向：cli 的下游闭包 = b（1 跳）、a（2 跳）——方向按规格 §6.1，不按口语读
  assert.deepEqual(closureOf(map, 'lib/cli.js', { direction: 'downstream' }), ['lib/b.js', 'lib/a.js']);
  assert.deepEqual(closureOf(map, 'lib/a.js', { direction: 'upstream', depth: 1 }), ['lib/b.js']);
  assert.deepEqual(closureOf(map, 'lib/a.js', { direction: 'upstream', depth: 2 }), ['lib/b.js', 'lib/cli.js']);
  // 闭包不含自身；最底层的下游是空数组
  assert.deepEqual(closureOf(map, 'lib/cli.js', { direction: 'upstream' }), []);
  assert.deepEqual(closureOf(map, 'lib/a.js', { direction: 'downstream' }), []);
  // 不存在的模块 → 空数组（调用方负责说「没有这个模块」）
  assert.deepEqual(closureOf(map, 'lib/nope.js', { direction: 'upstream' }), []);
  // 非法方向 / 非法跳数一律报错，不静默按 upstream 处理（方向反了最难发现）
  assert.throws(() => closureOf(map, 'lib/a.js', { direction: 'sideways' }), /direction must be/);
  assert.throws(() => closureOf(map, 'lib/a.js', { direction: 'upstream', depth: 0 }), /positive integer/);
});

test('impactOf 复用同一份 BFS：hop 与 total 不变（closureOf 不是第二份实现）', () => {
  const r = impactOf(fixtureMap(), 'lib/a.js', { depth: 2 });
  assert.equal(r.found, true);
  assert.deepEqual(r.hits, [{ module: 'lib/b.js', hop: 1 }, { module: 'lib/cli.js', hop: 2 }]);
  assert.equal(r.total, 2);
  assert.equal(r.returned, 2);
  assert.equal(r.truncated, false);
});

// ---------- testsOf：三档（直接 > 间接 > 启发式，跨档去重） ----------

test('testsOf: 夹具三档各自命中且不跨界（直接 / 间接 / 启发式 + counts + notes）', () => {
  const r = testsOf(fixtureMap(), 'lib/a.js');
  assert.equal(r.found, true);
  assert.deepEqual(r.direct, ['test/a.test.js'], '静态 import 目标 → 直接');
  assert.deepEqual(r.indirect, ['test/b.test.js'], '只 import 依赖目标的模块 → 间接（不冒充直接）');
  assert.deepEqual(r.heuristic, ['test/c.test.js'], '只 spawn 入口 → 启发式（不冒充直接 / 间接）');
  assert.deepEqual(r.counts, { direct: 1, indirect: 1, heuristic: 1 });
  const all = [...r.direct, ...r.indirect, ...r.heuristic];
  assert.equal(new Set(all).size, all.length, '同一测试不跨档重复');
  // notes 固定带「动态拼接不计入」的局限句；启发式每条都说明「可能相关、不保证触达」
  assert.ok(r.notes.includes(HEURISTIC_LIMITATION_NOTE), JSON.stringify(r.notes));
  assert.ok(r.notes.some(n => n.includes('启发式：test/c.test.js') && n.includes('lib/cli.js')
    && n.includes('不保证实际触达')), JSON.stringify(r.notes));
});

test('testsOf: 跨档去重——同时 import 依赖方并 spawn 入口的测试只算间接（更高那一档）', () => {
  const map = fixtureMap();
  map.tests = [{ id: 'test/mixed.test.js', imports: ['lib/b.js'], spawns: ['lib/cli.js'] }];
  const r = testsOf(map, 'lib/a.js');
  assert.deepEqual(r.indirect, ['test/mixed.test.js']);
  assert.deepEqual(r.heuristic, [], '已被更高档判定 → 不进启发式');
});

test('testsOf: 启发式含入口自身（moduleId === E 也算）', () => {
  const r = testsOf(fixtureMap(), 'lib/cli.js');
  assert.deepEqual(r.direct, []);
  assert.deepEqual(r.indirect, []);
  assert.deepEqual(r.heuristic, ['test/c.test.js'], '入口就是目标模块本身，同样计入启发式');
  assert.deepEqual(r.counts, { direct: 0, indirect: 0, heuristic: 1 });
});

test('testsOf: 无任何关联 → 三档为空 + notes 明说局限与「暂无字面量入口」', () => {
  const r = testsOf(fixtureMap(), 'lib/isolated.js');
  assert.deepEqual([r.direct, r.indirect, r.heuristic], [[], [], []]);
  assert.deepEqual(r.counts, { direct: 0, indirect: 0, heuristic: 0 });
  assert.ok(r.notes.includes(HEURISTIC_LIMITATION_NOTE));
  assert.ok(r.notes.includes(HEURISTIC_EMPTY_NOTE), '启发式档为空必须明说，不许沉默');
});

test('testsOf: 间接档受 indirectDepth 约束（默认 3；4 跳的依赖方不算间接）', () => {
  // d1 依赖 d0，d2 依赖 d1，…，d4 依赖 d3；test 只 import d4
  const modules = Array.from({ length: 5 }, (_, i) => ({
    id: 'lib/d' + i + '.js',
    upstream: i === 0 ? ['lib/d1.js'] : (i < 4 ? ['lib/d' + (i + 1) + '.js'] : []),
    downstream: i === 0 ? [] : ['lib/d' + (i - 1) + '.js'],
  }));
  const map = {
    version: 4,
    modules,
    edges: [],
    tests: [{ id: 'test/d4.test.js', imports: ['lib/d4.js'], spawns: [] }],
  };
  assert.deepEqual(testsOf(map, 'lib/d0.js').indirect, [], '默认深度 3：4 跳的依赖方不算间接');
  assert.deepEqual(testsOf(map, 'lib/d0.js', { indirectDepth: 4 }).indirect, ['test/d4.test.js']);
  assert.throws(() => testsOf(map, 'lib/d0.js', { indirectDepth: 0 }), /positive integer/);
});

test('testsOf: 模块不存在 → found:false + 三档空 + notes 说清是「没有这个模块」而不是「没有测试」', () => {
  const r = testsOf(fixtureMap(), 'lib/nope.js');
  assert.equal(r.found, false);
  assert.deepEqual([r.direct, r.indirect, r.heuristic], [[], [], []]);
  assert.ok(r.notes.some(n => n.includes('没有这个模块')), JSON.stringify(r.notes));
});

test('testsOf: 旧地图（没有 tests 字段）→ notes 明说地图是旧版本，不把「不知道」冒充成「没有测试」', () => {
  const legacy = { version: 3, modules: fixtureMap().modules, edges: fixtureMap().edges };
  const r = testsOf(legacy, 'lib/a.js');
  assert.deepEqual([r.direct, r.indirect, r.heuristic], [[], [], []]);
  assert.ok(r.notes.some(n => n.includes('没有 tests 字段')), JSON.stringify(r.notes));
  // 「旧地图」与「本仓暂无字面量入口命中」互斥：前者是「不知道」，后者是「查过、没有」——
  // 两条一起打印会把「不知道」断言成「没有」（评审 #2）。
  assert.equal(r.notes.includes(HEURISTIC_EMPTY_NOTE), false, JSON.stringify(r.notes));
});
