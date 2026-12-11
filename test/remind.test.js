// test/remind.test.js —— t-32 候选选择（计划 §7.11-3）：纯函数；排序 / 排除 / 关系级上限 / why。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  REMIND_LIMIT, REMIND_MAX_HOP, REMIND_MAX_PER_RELATION, WHY_DOWNSTREAM, WHY_UPSTREAM,
  pickRelatedUnread, whyIndirect,
} from '../lib/remind.js';
import { bfsBuildCount, impactOf, reachHops, resetBfsBuildCount } from '../lib/impact.js';

// a（层 1）的邻居：同层 b / d（它们 import a），跨层 c（层 0，a import 它）、e（层 2，a import 它）。
// lonely 没有任何边；g 是地图外的 id（不应成为候选）。
const MAP = {
  modules: [
    { id: 'lib/a.js', layer: 1, layerName: '编排层', upstream: ['lib/b.js', 'lib/d.js'], downstream: ['lib/c.js', 'lib/e.js', 'lib/ghost.js'] },
    { id: 'lib/b.js', layer: 1, layerName: '编排层', upstream: [], downstream: ['lib/a.js'] },
    { id: 'lib/c.js', layer: 0, layerName: '入口层', upstream: ['lib/a.js'], downstream: [] },
    { id: 'lib/d.js', layer: 1, layerName: '编排层', upstream: [], downstream: ['lib/a.js'] },
    { id: 'lib/e.js', layer: 2, layerName: '基础层', upstream: ['lib/a.js'], downstream: [] },
    { id: 'lib/lonely.js', layer: 2, layerName: '基础层', upstream: [], downstream: [] },
  ],
  edges: [],
};

const ids = (picked) => picked.map(item => item.id);

test('remind: 同层优先 → hop → id 字典序；同层不足 limit 用其余层补足；why 用人话', () => {
  const picked = pickRelatedUnread({ map: MAP, readKeys: [], reminders: {}, pageKey: 'lib/a.js' });
  assert.deepEqual(ids(picked), ['lib/b.js', 'lib/d.js', 'lib/c.js']);
  assert.equal(REMIND_LIMIT, 3);
  assert.equal(picked[0].why, WHY_UPSTREAM);
  assert.equal(picked[1].why, WHY_UPSTREAM);
  assert.equal(picked[2].why, WHY_DOWNSTREAM);
  assert.equal(picked[0].why, '它 import 了当前页讲的模块');
  assert.equal(picked[2].why, '当前页 import 了它');
  assert.equal(picked[0].title, 'lib/b.js');           // 地图没有 title → 用 id（MCP 层再换页面标题）
});

test('remind: limit 生效；默认 3 条上限', () => {
  assert.deepEqual(ids(pickRelatedUnread({ map: MAP, readKeys: [], reminders: {}, pageKey: 'lib/a.js', limit: 2 })), ['lib/b.js', 'lib/d.js']);
  assert.equal(pickRelatedUnread({ map: MAP, readKeys: [], reminders: {}, pageKey: 'lib/a.js' }).length, 3);
});

// t-50（计划 §7.18.2）：显式给出的非法 limit 一律抛错（与 lib/impact.js 的 intOption 同纪律）；
// 缺省（undefined / null）仍用 REMIND_LIMIT——MCP 调用方不传 limit，行为不变。
// 注：原先这里有一条「limit: 0 回落默认值」的断言，正是本任务要改掉的旧契约，已按设计删除。
test('remind: 显式非法 limit（0 / -1 / 1.5 / 非数字）抛错；undefined / null 走默认', () => {
  const base = { map: MAP, readKeys: [], reminders: {}, pageKey: 'lib/a.js' };
  for (const limit of [0, -1, 1.5, '2', NaN, Infinity]) {
    assert.throws(
      () => pickRelatedUnread({ ...base, limit }),
      /limit must be a positive integer/,
      'limit=' + String(limit) + ' 必须抛错，不许静默回落',
    );
  }
  // 未校验前先抛：即使这一页没有邻居 / 不在图里，显式非法 limit 仍是调用方错误。
  assert.throws(() => pickRelatedUnread({ map: MAP, pageKey: 'lib/lonely.js', limit: 0 }), /positive integer/);
  assert.throws(() => pickRelatedUnread({ map: MAP, pageKey: 'lib/nope.js', limit: -1 }), /positive integer/);

  // 缺省语义不变：undefined / null → REMIND_LIMIT（3 条），显式正整数据实生效。
  assert.equal(REMIND_LIMIT, 3);
  assert.equal(pickRelatedUnread({ ...base, limit: undefined }).length, REMIND_LIMIT);
  assert.equal(pickRelatedUnread({ ...base, limit: null }).length, REMIND_LIMIT);
  assert.deepEqual(ids(pickRelatedUnread({ ...base, limit: 1 })), ['lib/b.js']);
});

// 评审 #2（计划 §7.18）：正整数校验只剩 lib/impact.js 的 intOption 一份实现，
// remind 复用它（不再自带 limitOption）。因此两处的报错形态（「<调用方>: <参数名> must be
// a positive integer」）对同一批非法值必须逐字同形——否则说明又有人写回了第二份校验。
test('remind: 非法 limit 的报错与 impact.intOption 同形（共用同一份校验，不写第二份）', () => {
  const shape = /^[^:]+: limit must be a positive integer$/;
  const tail = msg => msg.replace(/^[^:]+:\s*/, '');
  for (const limit of [0, -1, 1.5, '2']) {
    let impactMsg = '';
    let remindMsg = '';
    try { impactOf(MAP, 'lib/a.js', { limit }); } catch (err) { impactMsg = err.message; }
    try { pickRelatedUnread({ map: MAP, readKeys: [], reminders: {}, pageKey: 'lib/a.js', limit }); } catch (err) { remindMsg = err.message; }
    assert.match(impactMsg, shape, 'impactOf limit=' + String(limit) + ' 的报错形态');
    assert.match(remindMsg, shape, 'pickRelatedUnread limit=' + String(limit) + ' 的报错形态');
    // 调用方名前缀不同属预期；「: limit must be a positive integer」这一段必须逐字一致。
    assert.equal(tail(remindMsg), tail(impactMsg));
  }
});

test('remind: 排除已整档读过的页与自己；地图外的 id 不成为候选', () => {
  const picked = pickRelatedUnread({ map: MAP, readKeys: ['lib/b.js', 'lib/a.js'], reminders: {}, pageKey: 'lib/a.js' });
  assert.deepEqual(ids(picked), ['lib/d.js', 'lib/c.js', 'lib/e.js']);
  assert.equal(ids(picked).includes('lib/a.js'), false);
  assert.equal(ids(picked).includes('lib/ghost.js'), false);
  assert.equal(pickRelatedUnread({ map: MAP, readKeys: ['lib/b.js', 'lib/c.js', 'lib/d.js', 'lib/e.js'], reminders: {}, pageKey: 'lib/a.js' }).length, 0);
});

test('remind: 关系级上限——同一对提醒满 2 次后不再出现（1 次仍可出现）', () => {
  assert.equal(REMIND_MAX_PER_RELATION, 2);
  const once = pickRelatedUnread({ map: MAP, readKeys: [], reminders: { 'lib/a.js|lib/b.js': 1 }, pageKey: 'lib/a.js' });
  assert.equal(once[0].id, 'lib/b.js', '第 1 次提醒后仍可出现');
  const twice = pickRelatedUnread({ map: MAP, readKeys: [], reminders: { 'lib/a.js|lib/b.js': REMIND_MAX_PER_RELATION }, pageKey: 'lib/a.js' });
  assert.equal(ids(twice).includes('lib/b.js'), false, '到顶后即使仍未读也不再提醒');
  assert.deepEqual(ids(twice), ['lib/d.js', 'lib/c.js', 'lib/e.js']);
  // 无关的 from 键不影响本页的判断
  const unrelated = pickRelatedUnread({ map: MAP, readKeys: [], reminders: { 'lib/other.js|lib/b.js': 5 }, pageKey: 'lib/a.js' });
  assert.equal(unrelated[0].id, 'lib/b.js');
});

test('remind: 无邻居 / 不在图里 / 缺参 → 空数组（不猜、不抛）', () => {
  assert.deepEqual(pickRelatedUnread({ map: MAP, readKeys: [], reminders: {}, pageKey: 'lib/lonely.js' }), []);
  assert.deepEqual(pickRelatedUnread({ map: MAP, readKeys: [], reminders: {}, pageKey: 'lib/nope.js' }), []);
  assert.deepEqual(pickRelatedUnread({ map: null, readKeys: [], reminders: {}, pageKey: 'lib/a.js' }), []);
  assert.deepEqual(pickRelatedUnread({ map: MAP, readKeys: [], reminders: {}, pageKey: '' }), []);
  assert.deepEqual(pickRelatedUnread({}), []);
});

test('remind: 模块自带 title 优先；形参不合法时按默认值处理', () => {
  const titled = {
    modules: [
      { id: 'lib/a.js', layer: 0, upstream: ['lib/b.js'], downstream: [] },
      { id: 'lib/b.js', layer: 0, title: '模块 B' },
    ],
  };
  const picked = pickRelatedUnread({ map: titled, readKeys: null, reminders: null, pageKey: 'lib/a.js' });
  assert.deepEqual(picked, [{ id: 'lib/b.js', title: '模块 B', why: WHY_UPSTREAM }]);
});

// 同层邻居不足 3 条的页：候选池必须放宽到多跳，并带上真实 hop（设计 §7.11-3 后半句）。
// p（层 0）的 1 跳邻居只有 a2（同层）与 z9（层 2，跨层）；b1 / b2 是 2 跳、c0 是 3 跳，全在同层。
const MULTI_HOP = {
  modules: [
    { id: 'lib/p.js', layer: 0, layerName: '入口层', upstream: [], downstream: ['lib/a2.js', 'lib/z9.js'] },
    { id: 'lib/a2.js', layer: 0, layerName: '入口层', upstream: ['lib/p.js'], downstream: ['lib/b1.js', 'lib/b2.js'] },
    { id: 'lib/b1.js', layer: 0, layerName: '入口层', upstream: ['lib/a2.js'], downstream: ['lib/c0.js'] },
    { id: 'lib/b2.js', layer: 0, layerName: '入口层', upstream: ['lib/a2.js'], downstream: [] },
    { id: 'lib/c0.js', layer: 0, layerName: '入口层', upstream: ['lib/b1.js'], downstream: [] },
    { id: 'lib/z9.js', layer: 2, layerName: '基础层', upstream: ['lib/p.js'], downstream: [] },
  ],
  edges: [],
};

test('remind: 同层不足 3 条时补入 2 跳候选；排序严格按「同层 → hop → id」三键', () => {
  assert.equal(REMIND_MAX_HOP, 3);
  const picked = pickRelatedUnread({ map: MULTI_HOP, readKeys: [], reminders: {}, pageKey: 'lib/p.js' });
  // 同层只有 a2 是 1 跳（不足 3 条）→ 补 2 跳的 b1 / b2（同 hop 按 id 字典序）；
  // 跨层的 z9 即使只有 1 跳也排在所有同层候选之后。
  assert.deepEqual(picked.map(item => item.id), ['lib/a2.js', 'lib/b1.js', 'lib/b2.js']);
  assert.equal(picked[0].why, WHY_DOWNSTREAM, '1 跳仍是原来的直接文案');
  assert.equal(picked[1].why, whyIndirect(2), '2 跳必须说成间接相关');
  assert.equal(picked[1].why, '间接相关（相隔 2 跳）');
  assert.equal(picked[2].why, '间接相关（相隔 2 跳）');

  // 放宽 limit 后看到完整补足次序：同层的 3 跳 c0 仍先于跨层的 1 跳 z9。
  const all = pickRelatedUnread({ map: MULTI_HOP, readKeys: [], reminders: {}, pageKey: 'lib/p.js', limit: 5 });
  assert.deepEqual(all.map(item => item.id), ['lib/a2.js', 'lib/b1.js', 'lib/b2.js', 'lib/c0.js', 'lib/z9.js']);
  assert.equal(all[3].why, '间接相关（相隔 3 跳）');
  assert.equal(all[4].why, WHY_DOWNSTREAM, '跨层的 1 跳仍是直接文案（它确实直接 import）');

  // 多跳候选同样受排除规则约束：读过 b1 → 不再出现。
  const skipRead = pickRelatedUnread({ map: MULTI_HOP, readKeys: ['lib/b1.js'], reminders: {}, pageKey: 'lib/p.js' });
  assert.deepEqual(skipRead.map(item => item.id), ['lib/a2.js', 'lib/b2.js', 'lib/c0.js']);

  // 1 跳的间接方向也能产生多跳候选：从 c0 反向能两跳到 p（上游），why 同样是间接档。
  const upstreamPicked = pickRelatedUnread({ map: MULTI_HOP, readKeys: [], reminders: {}, pageKey: 'lib/c0.js', limit: 2 });
  assert.deepEqual(upstreamPicked.map(item => item.id), ['lib/b1.js', 'lib/a2.js']);
  assert.equal(upstreamPicked[0].why, WHY_UPSTREAM);
  assert.equal(upstreamPicked[1].why, '间接相关（相隔 2 跳）');
});

// ---------------------------------------------------------------------------
// t-38（计划 §7.17.1）：hop 单次取 + 邻接表按 map 记忆化
// ---------------------------------------------------------------------------
// 同一张地图连调 3 次 → 邻接表只构建一次（原来是每次 pick 6 遍、每遍重建整张表）。
// 夹具用**新对象**：前面用例共用模块级 MAP，它的邻接表早已缓存，计数会恒为 0。
test('remind: 同一张地图连调 3 次 pickRelatedUnread，邻接表只构建一次（t-38 可计数证据）', () => {
  const map = JSON.parse(JSON.stringify(MAP));
  resetBfsBuildCount();
  for (let i = 0; i < 3; i++) pickRelatedUnread({ map, readKeys: [], reminders: {}, pageKey: 'lib/a.js' });
  assert.equal(bfsBuildCount(), 1, '3 次 pick 共用同一份邻接表');
});

// 单次 pick 的 hop 来自「上游 1 次 + 下游 1 次」两个 reachHops；与分方向直接算出的最小 hop 逐项一致。
test('remind: 候选 hop = 两次单方向 reachHops 的最小值（不再逐层闭包差集）', () => {
  const up = reachHops(MULTI_HOP, 'lib/p.js', { direction: 'upstream', depth: REMIND_MAX_HOP }).hops;
  const down = reachHops(MULTI_HOP, 'lib/p.js', { direction: 'downstream', depth: REMIND_MAX_HOP }).hops;
  const hopOf = id => Math.min(up.get(id) ?? Infinity, down.get(id) ?? Infinity);
  const picked = pickRelatedUnread({ map: MULTI_HOP, readKeys: [], reminders: {}, pageKey: 'lib/p.js', limit: 5 });
  assert.deepEqual(picked.map(item => item.id), ['lib/a2.js', 'lib/b1.js', 'lib/b2.js', 'lib/c0.js', 'lib/z9.js']);
  for (const item of picked) {
    const hop = hopOf(item.id);
    assert.ok(Number.isFinite(hop), item.id + ' 必须能从两个方向之一到达');
    if (hop === 1) continue;                              // 1 跳用直接文案，不带数字
    assert.equal(item.why, whyIndirect(hop), item.id + ' 的 why 必须用真实 hop');
  }
  assert.equal(hopOf('lib/b1.js'), 2);
  assert.equal(hopOf('lib/c0.js'), 3);
  assert.equal(hopOf('lib/z9.js'), 1);
});
