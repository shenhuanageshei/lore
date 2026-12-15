// test/payloads.test.js —— t-52 两个新载荷（contextPayload / impactPayload）的窄测试。
//
// 依据：计划 §7.22（验收 4 / 8 / 10）。四类用例：命中 / 未知模块 / 数据源降级 / 预算截断；
// 另补参数契约（depth / limit 五类非法值）、只读（写盘探针零调用）、确定性（两次运行逐字节相同）。
// 夹具来自 test/fixtures/map-fixture.mjs —— 与 plugin/dsh 的执行级用例共用同一份工厂（评审 #10）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { askPayload, contextPayload, findPage, impactPayload, loadManifestView, mapPayload } from '../lib/payloads.js';
import { createMapFixture } from './fixtures/map-fixture.mjs';

const size = (value) => JSON.stringify(value).length;
const cmpStr = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

// 逐字节 + 目录项快照：新增/删除/改名/同大小原地改写都能抓到（写盘探针）。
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

// 小图：hub ← user（user 依赖 hub）、hub → dep；hub 有页面、dep 没有。
function starFixture() {
  return createMapFixture({
    modules: [
      { id: 'lib/hub.js', layer: 1, layerName: '基础层', external: ['fs', 'node:path'] },
      { id: 'lib/user.js', layer: 2, layerName: '功能层' },
      { id: 'lib/dep.js', layer: 0, layerName: '入口层' },
    ],
    edges: [
      { from: 'lib/user.js', to: 'lib/hub.js', kind: 'import' },
      { from: 'lib/hub.js', to: 'lib/dep.js', kind: 'import' },
    ],
    pages: { 'lib/hub.js': '# hub\n' },
  });
}

test('payloads: context 命中 —— layer / fanIn / fanOut / upstream / downstream / page 齐全', () => {
  const fx = starFixture();
  try {
    const out = contextPayload(fx.lore, { module: 'lib/hub.js' });
    assert.equal(out.found, true);
    assert.equal(out.id, 'lib/hub.js');
    assert.equal(out.layer, 1);
    assert.equal(out.layerName, '基础层');
    assert.equal(out.fanIn, 1);
    assert.equal(out.fanOut, 1);
    assert.deepEqual(out.upstream, ['lib/user.js']);
    assert.deepEqual(out.downstream, ['lib/dep.js']);
    assert.deepEqual(out.external, ['fs', 'node:path']);
    assert.deepEqual(out.page, { path: 'component/lib__hub.js.md', exists: true });
    assert.equal(out.impact2.count, 1);
    assert.deepEqual(out.impact2.sample, ['lib/user.js']);
    assert.equal('truncated' in out, false);
    assert.equal('hint' in out, false);

    // 页面不存在 → exists:false（不是「未知」）；这是只读判定，不建目录、不猜。
    const noPage = contextPayload(fx.lore, { module: 'lib/dep.js' });
    assert.equal(noPage.page.path, 'component/lib__dep.js.md');
    assert.equal(noPage.page.exists, false);
  } finally {
    fx.cleanup();
  }
});

test('payloads: impact 命中 —— hits（hop 升序 → id）/ total / returned', () => {
  const fx = starFixture();
  try {
    const out = impactPayload(fx.lore, { module: 'lib/hub.js' });
    assert.equal(out.found, true);
    assert.equal(out.module, 'lib/hub.js');
    assert.equal(out.depth, 2);
    assert.deepEqual(out.hits, [{ module: 'lib/user.js', hop: 1 }]);
    assert.equal(out.total, 1);
    assert.equal(out.returned, 1);
    assert.deepEqual(out.cycles, []);
    // truncated 是 outcap 的数组形状（不是 impactOf 的布尔）；未截断时不出现。
    assert.equal('truncated' in out, false);
    assert.equal('hint' in out, false);
  } finally {
    fx.cleanup();
  }
});

test('payloads: 未知模块 —— 数据源完好时抛输入错误（文案与 CLI 的「没有这个模块」同源）', () => {
  const fx = starFixture();
  try {
    assert.throws(() => contextPayload(fx.lore, { module: 'lib/nope.js' }), /没有这个模块：lib\/nope\.js/);
    assert.throws(() => impactPayload(fx.lore, { module: 'lib/nope.js' }), /没有这个模块：lib\/nope\.js/);
  } finally {
    fx.cleanup();
  }
});

test('payloads: 数据源降级 —— 未知模块走降级返回（不 throw），带 degradation + 地图侧 hint', () => {
  // ① 整源降级：坏 JSON。
  const broken = createMapFixture({ badJson: '{"modules": [' });
  try {
    for (const call of [
      () => contextPayload(broken.lore, { module: 'lib/x.js' }),
      () => impactPayload(broken.lore, { module: 'lib/x.js' }),
    ]) {
      let out = null;
      assert.doesNotThrow(() => { out = call(); });
      assert.ok(Array.isArray(out.degradation) && out.degradation.length > 0, '降级行必须保留');
      assert.match(out.hint, /地图数据源不可用/, '整源降级 → HINT.map');
      assert.equal(out.found, false, '最小骨架（不用 found:true 冒充命中）');
    }
  } finally {
    broken.cleanup();
  }

  // ② 字段/条目级降级：edges 里有坏条目 → map 仍可用（level 'field'），未知模块也不 throw。
  const degraded = createMapFixture({
    map: {
      version: 5,
      modules: [{ id: 'lib/a.js', layer: 1, layerName: '基础层' }],
      edges: [null],
      tour: [],
      entryPoints: [],
      unresolved: [],
    },
  });
  try {
    const ctx = contextPayload(degraded.lore, { module: 'lib/missing.js' });
    assert.equal(ctx.found, false);
    assert.ok(ctx.degradation.length > 0);
    assert.match(ctx.hint, /部分字段\/条目不合规/, '字段级降级 → HINT_FIELD.map');
    const imp = impactPayload(degraded.lore, { module: 'lib/missing.js' });
    assert.equal(imp.found, false);
    assert.deepEqual(imp.hits, []);
    assert.ok(imp.degradation.length > 0);
  } finally {
    degraded.cleanup();
  }
});

test('payloads: 缺 map.json → notice（不抛错、不建目录）', () => {
  const fx = createMapFixture({ writeMap: false });
  try {
    assert.match(contextPayload(fx.lore, { module: 'lib/a.js' }).notice, /map\.json 还没生成/);
    assert.match(impactPayload(fx.lore, { module: 'lib/a.js' }).notice, /map\.json 还没生成/);
    assert.equal(existsSync(fx.mapPath), false);
  } finally {
    fx.cleanup();
  }
});

test('payloads: depth / limit 五类非法值 → 抛错；module 必填字符串', () => {
  const fx = starFixture();
  try {
    for (const value of ['3', null, 0, -1, 1.5]) {
      assert.throws(
        () => impactPayload(fx.lore, { module: 'lib/hub.js', depth: value }),
        /depth must be a positive integer/,
        'depth=' + JSON.stringify(value),
      );
      assert.throws(
        () => impactPayload(fx.lore, { module: 'lib/hub.js', limit: value }),
        /limit must be a positive integer/,
        'limit=' + JSON.stringify(value),
      );
    }
    for (const args of [undefined, {}, { module: '' }, { module: '   ' }, { module: 42 }, { module: null }]) {
      assert.throws(() => contextPayload(fx.lore, args), /module must be a non-empty string/);
    }
    assert.throws(() => impactPayload(fx.lore, {}), /module must be a non-empty string/);
  } finally {
    fx.cleanup();
  }
});

// t-61：module 参数先 trim 再判定、返回 trim 后的值（与 findPage 口径统一）。
test('payloads: module 前后空白能命中（trim 后查询）；纯空白报错', () => {
  const fx = starFixture();
  try {
    const ctx = contextPayload(fx.lore, { module: ' lib/hub.js ' });
    assert.equal(ctx.found, true, 'module 前后带空格仍应命中');
    assert.equal(ctx.id, 'lib/hub.js');
    const impact = impactPayload(fx.lore, { module: '\tlib/hub.js\n' });
    assert.equal(impact.found, true, '前后制表符/换行同样 trim 后命中');
    assert.equal(impact.module, 'lib/hub.js');
    // 未知模块的错误文案用 trim 后的 id（不回显首尾空白）。
    assert.throws(() => contextPayload(fx.lore, { module: '  lib/nope.js  ' }), /没有这个模块：lib\/nope\.js/);
    for (const blank of ['   ', '\t\n', ' \r\n ']) {
      assert.throws(() => contextPayload(fx.lore, { module: blank }), /module must be a non-empty string/);
      assert.throws(() => impactPayload(fx.lore, { module: blank }), /module must be a non-empty string/);
    }
  } finally {
    fx.cleanup();
  }
});

test('payloads: 预算截断 —— impact 大图触发 truncated.hits（稳定前缀 + 真实 total）', () => {
  const dependents = Array.from({ length: 300 }, (_, i) => ({ id: 'lib/m' + String(i).padStart(3, '0') + '.js', layer: 2 }));
  const fx = createMapFixture({
    modules: [{ id: 'lib/hub.js', layer: 1 }, ...dependents],
    edges: dependents.map((m) => ({ from: m.id, to: 'lib/hub.js' })),
  });
  try {
    const out = impactPayload(fx.lore, { module: 'lib/hub.js', limit: 1000 });
    assert.equal(out.total, 300);
    assert.ok(out.hits.length > 0 && out.hits.length < 300, '条目级截断必须真的少返回');
    assert.equal(out.returned, out.hits.length, 'returned 跟着最终返回条数走');
    const hitsEntry = out.truncated.find((entry) => entry.field === 'hits');
    assert.ok(hitsEntry, 'truncated 必须有 hits 条目');
    assert.equal(hitsEntry.total, 300);
    assert.equal(hitsEntry.dropped, 300 - out.hits.length);
    assert.equal(out.truncated.some((entry) => entry.field === 'cycles'), false);
    assert.match(out.hint, /调小 depth 或 limit/);
    assert.ok(size(out) <= 6000);
    // 稳定前缀 = (hop 升序, id 升序)：payloads 不改序，截断只砍尾巴。
    assert.deepEqual(out.hits.map((hit) => hit.hop), out.hits.map(() => 1));
    const ids = out.hits.map((hit) => hit.module);
    assert.deepEqual(ids, ids.slice().sort(cmpStr));
    assert.equal(ids[0], 'lib/m000.js');
  } finally {
    fx.cleanup();
  }
});

test('payloads: 预算截断 —— context 先整段丢 external（dropped=total），再按序裁 upstream / downstream', () => {
  // ① 上游多、下游少：external 整段丢弃后只裁 upstream，downstream 原样保留。
  const ups = Array.from({ length: 600 }, (_, i) => ({ id: 'lib/u' + String(i).padStart(3, '0') + '.js', layer: 3 }));
  const downs = Array.from({ length: 3 }, (_, i) => ({ id: 'lib/d' + String(i).padStart(3, '0') + '.js', layer: 0 }));
  const external = Array.from({ length: 300 }, (_, i) => 'pkg-' + String(i).padStart(3, '0'));
  const manyUpstream = createMapFixture({
    modules: [{ id: 'lib/hub.js', layer: 1, external }, ...ups, ...downs],
    edges: [
      ...ups.map((m) => ({ from: m.id, to: 'lib/hub.js' })),
      ...downs.map((m) => ({ from: 'lib/hub.js', to: m.id })),
    ],
  });
  try {
    const out = contextPayload(manyUpstream.lore, { module: 'lib/hub.js' });
    assert.deepEqual(out.truncated.map((entry) => entry.field), ['external', 'upstream']);
    const ext = out.truncated[0];
    assert.equal(ext.dropped, 300);
    assert.equal(ext.total, 300, '整字段丢弃按 dropped = total = 原长度记账');
    assert.deepEqual(out.external, []);
    assert.ok(out.upstream.length > 0 && out.upstream.length < ups.length);
    assert.deepEqual(out.upstream, ups.map((m) => m.id).slice(0, out.upstream.length), '保序的稳定前缀（不重排）');
    assert.deepEqual(out.downstream, downs.map((m) => m.id), '先裁 upstream，downstream 还没轮到');
    assert.match(out.hint, /先看 upstream \/ downstream 近端/);
    assert.ok(size(out) <= 6000);
  } finally {
    manyUpstream.cleanup();
  }

  // ② 上游极少、下游极多：upstream 被裁空后才轮到 downstream（顺序即优先级）。
  const downs2 = Array.from({ length: 600 }, (_, i) => ({ id: 'lib/e' + String(i).padStart(3, '0') + '.js', layer: 0 }));
  const manyDownstream = createMapFixture({
    modules: [{ id: 'lib/hub.js', layer: 1, external }, ...ups.slice(0, 3), ...downs2],
    edges: [
      ...ups.slice(0, 3).map((m) => ({ from: m.id, to: 'lib/hub.js' })),
      ...downs2.map((m) => ({ from: 'lib/hub.js', to: m.id })),
    ],
  });
  try {
    const out = contextPayload(manyDownstream.lore, { module: 'lib/hub.js' });
    assert.deepEqual(out.truncated.map((entry) => entry.field), ['external', 'upstream', 'downstream']);
    assert.deepEqual(out.upstream, []);
    assert.equal(out.truncated[1].dropped, 3);
    assert.equal(out.truncated[1].total, 3);
    assert.ok(out.downstream.length > 0 && out.downstream.length < downs2.length);
    assert.deepEqual(out.downstream, downs2.map((m) => m.id).slice(0, out.downstream.length));
    assert.ok(size(out) <= 6000);
  } finally {
    manyDownstream.cleanup();
  }
});

test('payloads: 确定性 —— 同一夹具两次运行输出逐字节相同', () => {
  // 500 条依赖 → 两个载荷都会真的走到预算截断（确定性要在截断路径上验证）。
  const dependents = Array.from({ length: 500 }, (_, i) => ({ id: 'lib/m' + String(i).padStart(3, '0') + '.js', layer: 2 }));
  const fx = createMapFixture({
    modules: [{ id: 'lib/hub.js', layer: 1, external: ['fs'] }, ...dependents],
    edges: dependents.map((m) => ({ from: m.id, to: 'lib/hub.js' })),
    pages: { 'lib/hub.js': '# hub\n' },
  });
  try {
    const contextA = JSON.stringify(contextPayload(fx.lore, { module: 'lib/hub.js' }));
    const contextB = JSON.stringify(contextPayload(fx.lore, { module: 'lib/hub.js' }));
    assert.equal(contextA, contextB);
    assert.ok(contextA.length <= 6000);
    const impactA = JSON.stringify(impactPayload(fx.lore, { module: 'lib/hub.js', limit: 1000 }));
    const impactB = JSON.stringify(impactPayload(fx.lore, { module: 'lib/hub.js', limit: 1000 }));
    assert.equal(impactA, impactB);
    assert.ok(impactA.length <= 6000);
  } finally {
    fx.cleanup();
  }
});

test('payloads: 只读 —— 写盘探针零调用（连 wiki 目录都不建）', () => {
  const fx = starFixture();
  try {
    // 有 wiki 目录的夹具：验证载荷不新增/改写任何文件。
    const before = snapshot(fx.root);
    contextPayload(fx.lore, { module: 'lib/hub.js' });
    impactPayload(fx.lore, { module: 'lib/hub.js' });
    assert.throws(() => contextPayload(fx.lore, { module: 'lib/nope.js' }));
    assert.deepEqual(snapshot(fx.root), before, '载荷构建不得写盘/建目录');
    assert.equal(existsSync(join(fx.lore, '.state')), false, '不得创建 .lore/.state');
  } finally {
    fx.cleanup();
  }

  const noWiki = createMapFixture({
    modules: [{ id: 'lib/a.js', layer: 1 }, { id: 'lib/b.js', layer: 2 }],
    edges: [{ from: 'lib/b.js', to: 'lib/a.js' }],
  });
  try {
    const before = snapshot(noWiki.root);
    const out = contextPayload(noWiki.lore, { module: 'lib/a.js' });
    assert.equal(out.page.exists, false, '没有 wiki 目录 → exists:false（只读判定）');
    impactPayload(noWiki.lore, { module: 'lib/a.js' });
    assert.deepEqual(snapshot(noWiki.root), before);
    assert.equal(existsSync(noWiki.wiki), false, 'pageExists 是只读判定，不得建 wiki 目录');
  } finally {
    noWiki.cleanup();
  }
});

// 2026-12-11 代码评审 🟡：askPayload 的条目 id 曾被 t-46 漏掉——`pageItems` 已在轴缺 id 时回退成
// AXIS_NO_ID，而命中条目仍拼 `'page:' + hit.axis + '/' + hit.id` → 吐出 `page:undefined/<id>`；
// findPage 只认 pageItems 生成的键，于是「按 lore_ask 的 id 下钻」必然得到 unknown page。
// 这条锁「两处键一致」：条目 id 不含 undefined，且能用它走 findPage 解析回同一页。
test('payloads: 轴缺 id 时 lore_ask 条目 id 用 AXIS_NO_ID 回退 —— 不含 undefined 且能走 findPage 解析', () => {
  const fx = starFixture();
  try {
    // 轴无 id（轴级契约只要求 pages 是数组 → 该轴照常参与检索）。
    writeFileSync(join(fx.wiki, '.manifest.json'), JSON.stringify({
      generated: 'g',
      axes: [{
        label: 'NoId',
        pages: [{
          id: 'lib/hub.js', module: 'lib/hub.js', title: 'lib/hub.js',
          summary: '中心模块', path: 'component/lib__hub.js.md',
        }],
      }],
    }));
    const out = askPayload(fx.lore, { query: 'hub' });
    assert.equal(out.hits.length, 1);
    const hit = out.hits[0];
    // 常量值写死（计划 §7.16.7）：与 pageItems 的键同一个回退，不允许各写一份。
    assert.equal(hit.id, 'page:（无 id 的轴）/lib/hub.js', '轴段必须与 pageItems 用同一回退常量');
    assert.doesNotMatch(hit.id, /undefined/);
    assert.equal(hit.axis, '（无 id 的轴）');
    // 该 id 能被 findPage 解析（= 下钻不会 unknown page）。
    const view = loadManifestView(fx.lore);
    const found = findPage(view.items, hit.id);
    assert.ok(found, 'lore_ask 的条目 id 必须能被 findPage 解析：' + hit.id);
    assert.equal(found.page.id, 'lib/hub.js');
  } finally {
    fx.cleanup();
  }
});

// ---------- t-70（计划 §7.31）：lore_map 单模块返回补入口打分依据 ----------
// why 是**路线说明**字段：只有模块在 map.tour 里才有值，不在路线里时它就是 null。
// 契约（只加不删）：① entryScore / reasons 恒在；② 不在路线里 → why 仍 null，另加一行可读的
// routeNote；③ 在路线里 → why 是路线原文、routeNote 不出现。
// 三态各一条用例（对应交付验收 3），第四条锁「地图里缺字段时字段仍恒在」。
test('payloads: lore_map 单模块 —— 不在路线 + 有 reasons → routeNote 出现、why 仍 null', () => {
  const fx = createMapFixture({
    modules: [{ id: 'lib/hub.js', layer: 1, layerName: '基础层', entryScore: 7, reasons: ['文件名命中入口词', '根级'] }],
  });
  try {
    const out = mapPayload(fx.lore, { module: 'lib/hub.js' });
    assert.equal(out.why, null, 'why 保留既有语义：不在路线里就是 null（字段只加不删）');
    assert.equal(out.routeNote, '不在路线里（入口分 7：文件名命中入口词；根级）');
    assert.equal(out.entryScore, 7);
    assert.deepEqual(out.reasons, ['文件名命中入口词', '根级']);
    assert.ok(size(out) <= 6000);
  } finally {
    fx.cleanup();
  }

  // 加分理由超过上限时 routeNote 仍是有界的，且如实报总条数（不静默截断）。
  const many = createMapFixture({
    modules: [{ id: 'lib/many.js', layer: 2, entryScore: 9, reasons: ['a', 'b', 'c', 'd', 'e', 'f'] }],
  });
  try {
    const out = mapPayload(many.lore, { module: 'lib/many.js' });
    assert.equal(out.routeNote, '不在路线里（入口分 9：a；b；c；d；e…共 6 条）');
  } finally {
    many.cleanup();
  }
});

test('payloads: lore_map 单模块 —— 在路线里 → routeNote 不出现、why 是路线原文', () => {
  const fx = createMapFixture({
    map: {
      version: 5,
      generated: { at: '2026-12-11T00:00:00.000Z' },
      modules: [{ id: 'lib/hub.js', layer: 0, layerName: '入口层', entryScore: 6, reasons: ['根级'] }],
      edges: [],
      tour: [{ step: 1, module: 'lib/hub.js', why: '入口层 · 从这里顺着依赖读' }],
      entryPoints: [],
      unresolved: [],
    },
  });
  try {
    const out = mapPayload(fx.lore, { module: 'lib/hub.js' });
    assert.equal(out.why, '入口层 · 从这里顺着依赖读', '在路线里 → 路线说明逐字不变');
    assert.equal('routeNote' in out, false, '在路线里不出现 routeNote（保持现状语义）');
    assert.equal(out.tourStep, 1);
    assert.equal(out.entryScore, 6);
    assert.deepEqual(out.reasons, ['根级']);
  } finally {
    fx.cleanup();
  }
});

test('payloads: lore_map 单模块 —— entryScore 为 0 照实输出 0（不被当缺省丢）', () => {
  const fx = createMapFixture({
    modules: [{ id: 'lib/zero.js', layer: 1, entryScore: 0, reasons: [] }],
  });
  try {
    const out = mapPayload(fx.lore, { module: 'lib/zero.js' });
    assert.equal(out.entryScore, 0, '0 是真值：没拿到任何加分，不是缺省');
    assert.equal('entryScore' in out, true);
    assert.deepEqual(out.reasons, [], 'reasons 可空但字段恒在');
    assert.equal(out.why, null);
    assert.equal(out.routeNote, '不在路线里', '没有加分理由 → 只说不在路线里，不编造理由');
  } finally {
    fx.cleanup();
  }
});

test('payloads: lore_map 单模块 —— 地图记录缺 entryScore/reasons 时字段仍恒在（0 / []）', () => {
  const fx = createMapFixture({
    modules: [{ id: 'lib/bare.js', layer: 1 }],
  });
  try {
    const out = mapPayload(fx.lore, { module: 'lib/bare.js' });
    // 地图生产者对未打分模块本就记 0 / []（lib/map.js 的 scoreEntries 结果取 score ?? 0 / reasons ?? []）；
    // 载荷沿用同一语义 ⇒ 旧地图 / 手写地图里字段也不突变。
    assert.equal(out.entryScore, 0);
    assert.deepEqual(out.reasons, []);
    assert.equal(out.why, null);
    assert.equal(out.routeNote, '不在路线里');
  } finally {
    fx.cleanup();
  }
});
