// plugin/dsh/test/context-impact.test.mjs —— t-52 两个新工具的执行级用例（计划 §7.22 验收 2 / 3 / 7）。
//
// 夹具来自 test/fixtures/map-fixture.mjs —— 与 test/payloads.test.js 共用同一份地图工厂（评审 #10），
// 不各自漂移。错误走 runTool 的错误文本（execute 不抛给宿主）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeLoreTools } from '../lib/tools.mjs';
import { createMapFixture } from '../../../test/fixtures/map-fixture.mjs';

const execIn = (cwd) => ({ agent: { session: { header: { cwd } } } });
const byName = (tools) => Object.fromEntries(tools.map((tool) => [tool.name, tool]));

function fixture() {
  return createMapFixture({
    modules: [
      { id: 'lib/hub.js', layer: 1, layerName: '基础层', external: ['fs'] },
      { id: 'lib/user.js', layer: 2, layerName: '功能层' },
      { id: 'lib/dep.js', layer: 0, layerName: '入口层' },
    ],
    edges: [
      { from: 'lib/user.js', to: 'lib/hub.js' },
      { from: 'lib/hub.js', to: 'lib/dep.js' },
    ],
    pages: { 'lib/hub.js': '# hub\n' },
  });
}

test('lore_context：对真实模块返回含 layer / fanIn / fanOut / upstream / downstream / page 的 JSON', async () => {
  const fx = fixture();
  try {
    const t = byName(makeLoreTools({}));
    const text = await t.lore_context.execute({ module: 'lib/hub.js' }, execIn(fx.root));
    const out = JSON.parse(text);
    assert.equal(out.found, true);
    assert.equal(out.layer, 1);
    assert.equal(out.layerName, '基础层');
    assert.equal(out.fanIn, 1);
    assert.equal(out.fanOut, 1);
    assert.deepEqual(out.upstream, ['lib/user.js']);
    assert.deepEqual(out.downstream, ['lib/dep.js']);
    assert.deepEqual(out.external, ['fs']);
    assert.deepEqual(out.page, { path: 'component/lib__hub.js.md', exists: true });
  } finally {
    fx.cleanup();
  }
});

test('lore_context：未知模块 → 返回错误文本（不抛给宿主）', async () => {
  const fx = fixture();
  try {
    const t = byName(makeLoreTools({}));
    const text = await t.lore_context.execute({ module: 'lib/nope.js' }, execIn(fx.root));
    assert.equal(typeof text, 'string');
    assert.match(text, /没有这个模块：lib\/nope\.js/);
    assert.throws(() => JSON.parse(text), '错误文本不是 JSON 载荷');
    const missing = await t.lore_context.execute({}, execIn(fx.root));
    assert.match(missing, /module must be a non-empty string/);
  } finally {
    fx.cleanup();
  }
});

test('lore_impact：返回 hits / total；depth / limit 非法 → 错误文本', async () => {
  const fx = fixture();
  try {
    const t = byName(makeLoreTools({}));
    const out = JSON.parse(await t.lore_impact.execute({ module: 'lib/hub.js' }, execIn(fx.root)));
    assert.deepEqual(out.hits, [{ module: 'lib/user.js', hop: 1 }]);
    assert.equal(out.total, 1);
    assert.equal(out.depth, 2);

    for (const value of ['3', null, 0, -1, 1.5]) {
      const badDepth = await t.lore_impact.execute({ module: 'lib/hub.js', depth: value }, execIn(fx.root));
      assert.match(badDepth, /depth must be a positive integer/, 'depth=' + JSON.stringify(value));
      const badLimit = await t.lore_impact.execute({ module: 'lib/hub.js', limit: value }, execIn(fx.root));
      assert.match(badLimit, /limit must be a positive integer/, 'limit=' + JSON.stringify(value));
    }
    const unknown = await t.lore_impact.execute({ module: 'lib/nope.js' }, execIn(fx.root));
    assert.match(unknown, /没有这个模块：lib\/nope\.js/);
  } finally {
    fx.cleanup();
  }
});

test('lore_impact：大图触发预算 → truncated 含 hits 条目（插件面如实报数）', async () => {
  const dependents = Array.from({ length: 300 }, (_, i) => ({ id: 'lib/m' + String(i).padStart(3, '0') + '.js', layer: 2 }));
  const fx = createMapFixture({
    modules: [{ id: 'lib/hub.js', layer: 1 }, ...dependents],
    edges: dependents.map((m) => ({ from: m.id, to: 'lib/hub.js' })),
  });
  try {
    const t = byName(makeLoreTools({}));
    const out = JSON.parse(await t.lore_impact.execute({ module: 'lib/hub.js', limit: 1000 }, execIn(fx.root)));
    assert.equal(out.total, 300);
    assert.ok(out.hits.length > 0 && out.hits.length < 300);
    const hitsEntry = out.truncated.find((entry) => entry.field === 'hits');
    assert.ok(hitsEntry, '预算截断必须报 truncated.hits');
    assert.equal(hitsEntry.total, 300);
    assert.equal(hitsEntry.dropped, 300 - out.hits.length);
    assert.ok(JSON.stringify(out).length <= 6000);
  } finally {
    fx.cleanup();
  }
});

// ---------------------------------------------------------------------------
// t-72（计划 §7.32-A）：resolvedBy 是**先量后并**的诊断字段——绝不为它顶破 6,000 字符预算。
// 预算在载荷构建内部（lib/outcap.js 的 capPayload）就用掉了，resolvedBy 是截断之后才补的；
// 直接并进去会把本就贴着预算的输出顶超（本文件上面那条用例的回归原因）。
// ---------------------------------------------------------------------------

test('t-72：贴边不超预算 —— 合并会顶破 6,000 的大图载荷 → 输出仍 ≤ 6000、不抛错，resolvedBy 让位', async () => {
  const dependents = Array.from({ length: 300 }, (_, i) => ({ id: 'lib/m' + String(i).padStart(3, '0') + '.js', layer: 2 }));
  const fx = createMapFixture({
    modules: [{ id: 'lib/hub.js', layer: 1 }, ...dependents],
    edges: dependents.map((m) => ({ from: m.id, to: 'lib/hub.js' })),
  });
  try {
    const t = byName(makeLoreTools({}));
    const text = await t.lore_impact.execute({ module: 'lib/hub.js', limit: 1000 }, execIn(fx.root));
    assert.equal(typeof text, 'string');
    const out = JSON.parse(text);   // 仍是 JSON 载荷（不是错误文本）⇒ 没抛给宿主
    assert.ok(JSON.stringify(out).length <= 6000, '预算不可破：输出必须 ≤ 6000 字符');
    assert.equal(out.resolvedBy, undefined, '合并版会超预算 ⇒ 诊断字段让位');
    // 「不是无脑丢」的反向证据：这条载荷确实贴着预算——把它自己的诊断塞回去就顶破了。
    assert.ok(JSON.stringify({ ...out, resolvedBy: 'updir' }).length > 6000, '该载荷必须贴着预算（否则本用例没有覆盖到让位分支）');
  } finally {
    fx.cleanup();
  }
});

test('t-72：正常小载荷照常带 resolvedBy（不是无脑丢诊断）', async () => {
  const fx = fixture();
  try {
    const t = byName(makeLoreTools({}));
    const out = JSON.parse(await t.lore_impact.execute({ module: 'lib/hub.js' }, execIn(fx.root)));
    assert.equal(out.resolvedBy, 'updir', '放得下就必须带诊断（寻仓档位仍然可读）');
    assert.ok(JSON.stringify(out).length <= 6000);
  } finally {
    fx.cleanup();
  }
});
