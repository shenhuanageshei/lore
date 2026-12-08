// test/remind.test.js —— t-32 候选选择（计划 §7.11-3）：纯函数；排序 / 排除 / 关系级上限 / why。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  REMIND_LIMIT, REMIND_MAX_PER_RELATION, WHY_DOWNSTREAM, WHY_UPSTREAM, pickRelatedUnread,
} from '../lib/remind.js';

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
  assert.deepEqual(ids(pickRelatedUnread({ map: MAP, readKeys: [], reminders: {}, pageKey: 'lib/a.js', limit: 0 })), ['lib/b.js', 'lib/d.js', 'lib/c.js']);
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
