// test/mapload.test.js —— lib/mapload.js 的纯函数契约（计划 §7.12 S1）。
// 覆盖：ok/missing/bad/io 四种读结果；字段级（缺失 / 非数组）；四类条目级过滤各自计数；
//       合法空图（modules: [] 一条没丢）vs 过滤后为空；降级文案逐字；
//       import 零副作用（写盘探针零调用、不挂监听）。
// 纪律：库只读，夹具全在系统临时目录（mkdtempSync）里，跑完即删。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';                       // default 导出是 CJS 对象：零副作用探针要改写它
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  FIX, MAP_ARRAY_FIELDS,
  readJsonSource, sourceDegradation, fieldDegradation, entryDegradation, withDegradation,
  isModuleEntry, isEdgeEntry, isTourEntry, isEntryPointEntry,
  takeEntries, takeMap, mapSkeleton,
} from '../lib/mapload.js';

// 文案基准 = 迁移前 lib/loregraph.js 的现状文案（计划 §7.12 评审 #1），逐字钉死。
const FIXED = '跑 "lore map" 重新生成地图';

function tmpDir() {
  return mkdtempSync(join(tmpdir(), 'lore-mapload-'));
}

test('常量：FIX 与 MAP_ARRAY_FIELDS 是对外契约（五个数组字段，顺序固定）', () => {
  assert.equal(FIX, FIXED);
  assert.deepEqual(MAP_ARRAY_FIELDS, ['modules', 'edges', 'tour', 'entryPoints', 'unresolved']);
});

// 四类读结果（计划 §7.8）：缺失 → notice；坏 JSON / 其它 IO → degradation；成功 → data。
test('readJsonSource: ok —— 解析成功返回 { kind: "ok", data }，不带 reason', () => {
  const dir = tmpDir();
  try {
    const path = join(dir, 'map.json');
    writeFileSync(path, JSON.stringify({ modules: [{ id: 'lib/a.js' }] }));
    const src = readJsonSource(path);
    assert.equal(src.kind, 'ok');
    assert.deepEqual(src.data, { modules: [{ id: 'lib/a.js' }] });
    assert.equal('reason' in src, false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('readJsonSource: missing —— ENOENT 只给 kind（调用方据此给 notice，不当降级）', () => {
  const dir = tmpDir();
  try {
    const src = readJsonSource(join(dir, 'map.json'));
    assert.deepEqual(src, { kind: 'missing' });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('readJsonSource: bad —— 坏 JSON 返回 kind:"bad" + 截断后的 reason', () => {
  const dir = tmpDir();
  try {
    const path = join(dir, 'map.json');
    writeFileSync(path, '{"modules": [ this is not json');
    const src = readJsonSource(path);
    assert.equal(src.kind, 'bad');
    assert.equal(typeof src.reason, 'string');
    assert.ok(src.reason.length > 0, 'reason 不能为空：它是降级行里唯一的诊断信息');
    assert.ok(src.reason.length <= 161, 'reason 截断到 160 字符（含省略号）');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('readJsonSource: io —— 非 ENOENT 的读失败（路径是目录）→ kind:"io" + 带错误码的 reason', () => {
  const dir = tmpDir();
  try {
    const src = readJsonSource(dir);            // 读目录：EISDIR / EACCES 之类
    assert.equal(src.kind, 'io');
    assert.equal(typeof src.reason, 'string');
    assert.match(src.reason, /^[A-Z]+ /, 'reason 以错误码开头：' + src.reason);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('降级文案逐字：sourceDegradation / fieldDegradation / entryDegradation', () => {
  assert.equal(
    sourceDegradation('map.json', { kind: 'bad', reason: 'Unexpected token' }, FIX),
    'map.json 解析失败（Unexpected token）——已跳过该数据源；' + FIXED + '。',
  );
  assert.equal(
    sourceDegradation('map.json', { kind: 'io', reason: 'EACCES denied' }, FIX),
    'map.json 不可读（EACCES denied）——已跳过该数据源；' + FIXED + '。',
  );
  assert.equal(
    fieldDegradation('map.json', 'edges', undefined, FIX),
    'map.json 的 edges 缺失——已跳过该字段；' + FIXED + '。',
  );
  assert.equal(
    fieldDegradation('map.json', 'edges', 'nope', FIX),
    'map.json 的 edges 不是数组——已跳过该字段；' + FIXED + '。',
  );
  assert.equal(
    entryDegradation('map.json', 'modules', 2, FIX),
    'map.json 有 2 条 modules 条目结构不合规，已跳过；' + FIXED + '。',
  );
});

test('withDegradation: degradation / hint 排最前；没有降级行时原样返回；不自造空 degradation', () => {
  const payload = { modules: [], generated: null };
  assert.equal(withDegradation(payload, [], 'HINT'), payload, '没有降级行 → 原样返回同一个对象');
  assert.equal(withDegradation(payload, null, 'HINT'), payload);

  const out = withDegradation(payload, ['a', 'b'], 'HINT');
  assert.deepEqual(Object.keys(out), ['degradation', 'modules', 'generated', 'hint']);
  assert.deepEqual(out.degradation, ['a', 'b']);
  assert.equal(out.hint, 'HINT');
  assert.equal('degradation' in payload, false, '不改入参');

  assert.equal(withDegradation({ hint: 'OWN' }, ['a'], 'HINT').hint, 'OWN', 'payload 自带 hint 不被覆盖');
});

test('条目判定：modules 要 string id / edges 要 string from+to / tour 与 entryPoints 要 string module', () => {
  assert.equal(isModuleEntry({ id: 'lib/a.js' }), true);
  assert.equal(isModuleEntry({ id: 1 }), false);
  assert.equal(isModuleEntry('lib/a.js'), false);
  assert.equal(isModuleEntry(null), false);
  assert.equal(isModuleEntry([]), false);

  assert.equal(isEdgeEntry({ from: 'a', to: 'b' }), true);
  assert.equal(isEdgeEntry({ from: 'a' }), false);
  assert.equal(isEdgeEntry({ to: 'b' }), false);
  assert.equal(isEdgeEntry(null), false);
  assert.equal(isEdgeEntry('a->b'), false);

  assert.equal(isTourEntry({ module: 'lib/a.js' }), true);
  assert.equal(isTourEntry({ step: 1 }), false);
  assert.equal(isTourEntry(null), false);

  assert.equal(isEntryPointEntry({ module: 'lib/a.js' }), true);
  assert.equal(isEntryPointEntry({ module: 3 }), false);
  assert.equal(isEntryPointEntry(null), false);
});

test('takeEntries: 四类条目过滤各自计数并原地替换；字段不是数组时返回 0 且不加降级行', () => {
  const map = {
    modules: [null, { id: 'lib/a.js' }, { layer: 0 }],
    edges: [null, { from: 'a' }, { from: 'a', to: 'b' }],
    tour: [{ step: 1 }, { step: 2, module: 'lib/a.js' }],
    entryPoints: [null, { module: 'lib/a.js' }],
  };
  const degradation = [];
  assert.equal(takeEntries(map, 'modules', isModuleEntry, degradation), 2);
  assert.equal(takeEntries(map, 'edges', isEdgeEntry, degradation), 2);
  assert.equal(takeEntries(map, 'tour', isTourEntry, degradation), 1);
  assert.equal(takeEntries(map, 'entryPoints', isEntryPointEntry, degradation), 1);

  assert.deepEqual(map.modules, [{ id: 'lib/a.js' }]);
  assert.deepEqual(map.edges, [{ from: 'a', to: 'b' }]);
  assert.deepEqual(map.tour, [{ step: 2, module: 'lib/a.js' }]);
  assert.deepEqual(map.entryPoints, [{ module: 'lib/a.js' }]);
  assert.deepEqual(degradation, [
    'map.json 有 2 条 modules 条目结构不合规，已跳过；' + FIXED + '。',
    'map.json 有 2 条 edges 条目结构不合规，已跳过；' + FIXED + '。',
    'map.json 有 1 条 tour 条目结构不合规，已跳过；' + FIXED + '。',
    'map.json 有 1 条 entryPoints 条目结构不合规，已跳过；' + FIXED + '。',
  ]);

  const fieldsAbsent = {};
  assert.equal(takeEntries(fieldsAbsent, 'edges', isEdgeEntry, degradation), 0);
  assert.deepEqual(fieldsAbsent, {}, '字段不存在时不静默建数组');
  assert.equal(degradation.length, 4, '字段不存在不产生条目级降级行（字段级已由 takeMap 负责）');
});

test('takeMap: 结构完好的地图 → 照常返回浅拷贝，无降级行', () => {
  const raw = {
    generated: { at: 'T', sha: 'abc123' },
    modules: [{ id: 'lib/a.js', layer: 0 }],
    edges: [{ from: 'lib/a.js', to: 'lib/b.js', kind: 'import' }],
    tour: [{ step: 1, module: 'lib/a.js', why: '从这里读' }],
    entryPoints: [{ module: 'lib/a.js', score: 4 }],
    unresolved: [{ file: 'lib/b.js', specifier: './nope', reason: 'not found' }],
    docs: [], tests: [],
  };
  const { map, degradation } = takeMap(raw);
  assert.deepEqual(degradation, []);
  assert.ok(map, '结构完好的地图不能返回 null');
  assert.notEqual(map, raw, '返回浅拷贝（takeEntries 会替换数组，不能改调用方的对象）');
  assert.equal(raw.modules.length, 1);
  assert.deepEqual(map.modules.map(m => m.id), ['lib/a.js']);
  assert.deepEqual(map.generated, { at: 'T', sha: 'abc123' });
  assert.equal(map.docs.length, 0, 'docs / tests 不做条目级校验，原样透传');
});

test('takeMap: 顶层不是对象 → map null + 整源不可用文案（逐字）', () => {
  for (const raw of [null, undefined, [], 'map', 3]) {
    const { map, degradation } = takeMap(raw);
    assert.equal(map, null, 'raw=' + JSON.stringify(raw));
    assert.deepEqual(degradation, [
      'map.json 结构不合规（顶层不是对象）——已跳过该数据源；' + FIXED + '。',
    ]);
  }
});

test('takeMap: 字段缺失 / 不是数组 → 该字段记降级并删除，其余段照常', () => {
  const raw = {
    modules: [{ id: 'lib/a.js' }],
    edges: 'nope',
    tour: [{ step: 1, module: 'lib/a.js' }],
    entryPoints: [],
    // unresolved 缺失
  };
  const { map, degradation } = takeMap(raw);
  assert.ok(map);
  assert.equal('edges' in map, false, '绝不用 [] 冒充「没有依赖」');
  assert.equal('unresolved' in map, false);
  assert.deepEqual(degradation, [
    'map.json 的 edges 不是数组——已跳过该字段；' + FIXED + '。',
    'map.json 的 unresolved 缺失——已跳过该字段；' + FIXED + '。',
  ]);
  assert.deepEqual(map.modules.map(m => m.id), ['lib/a.js'], '其余段仍可用');
});

test('takeMap: modules 不是数组 → 整源不可用（map null）', () => {
  const { map, degradation } = takeMap({ generated: { at: 'T' }, modules: 'nope', edges: [] });
  assert.equal(map, null);
  assert.deepEqual(degradation, ['map.json 的 modules 不是数组——已跳过该字段；' + FIXED + '。']);
});

test('takeMap: 四类条目级过滤（modules/edges/tour/entryPoints）各自计数并进降级行', () => {
  const raw = {
    modules: [null, { id: 'lib/a.js' }],
    edges: [{ from: 'lib/a.js' }],
    tour: [null],
    entryPoints: [{ score: 1 }],
    unresolved: [],
  };
  const { map, degradation } = takeMap(raw);
  assert.ok(map);
  assert.deepEqual(map.modules, [{ id: 'lib/a.js' }]);
  assert.deepEqual(map.edges, []);
  assert.deepEqual(map.tour, []);
  assert.deepEqual(map.entryPoints, []);
  assert.deepEqual(degradation, [
    'map.json 有 1 条 modules 条目结构不合规，已跳过；' + FIXED + '。',
    'map.json 有 1 条 edges 条目结构不合规，已跳过；' + FIXED + '。',
    'map.json 有 1 条 tour 条目结构不合规，已跳过；' + FIXED + '。',
    'map.json 有 1 条 entryPoints 条目结构不合规，已跳过；' + FIXED + '。',
  ]);
});

// 计划 §7.12 验收 3 / 4：这两种载荷只差「有没有丢条目」，处置必须不同。
test('takeMap: 合法空图（modules: [] 一条没丢）→ map 非 null、无降级行（不是坏源）', () => {
  const raw = { generated: { at: 'T', sha: 'empty' }, modules: [], edges: [], tour: [], entryPoints: [], unresolved: [] };
  const { map, degradation } = takeMap(raw);
  assert.ok(map, '合法空图照常返回（判据必须是 dropped > 0）');
  assert.deepEqual(degradation, [], '合法空图不许往 degradation 里塞');
  assert.deepEqual(map.modules, []);
  assert.deepEqual(map.generated, { at: 'T', sha: 'empty' });
});

test('takeMap: 过滤后为空（modules: [null]）→ map null + 最小骨架文案（逐字）', () => {
  const { map, degradation } = takeMap({ generated: { at: 'T' }, modules: [null], edges: [], tour: [], entryPoints: [], unresolved: [] });
  assert.equal(map, null);
  assert.deepEqual(degradation, [
    'map.json 有 1 条 modules 条目结构不合规，已跳过；' + FIXED + '。',
    'map.json 过滤后 modules 为空——1 条模块条目结构不合规被跳过，没有可查询的模块，已按最小骨架返回；' + FIXED + '。',
  ]);
  assert.equal(degradation[1], 'map.json 过滤后 modules 为空——1 条模块条目结构不合规被跳过，没有可查询的模块，已按最小骨架返回；' + FIXED + '。');
});

test('mapSkeleton: 字段都在、内容为空；每次返回新对象（互不共享数组）', () => {
  const a = mapSkeleton();
  const b = mapSkeleton();
  assert.deepEqual(a, {
    generated: null, modules: [], layers: [], edges: [], tour: [], entryPoints: [], unresolved: [],
  });
  assert.notEqual(a, b);
  assert.notEqual(a.modules, b.modules);
});

// 计划 §7.12 验收 6：import 零副作用。写盘函数改成探针后动态（缓存破坏）重新求值模块，
// 断言一次都没调用；同时确认没有额外挂全局监听（不 import mcp.js → 不挂 readline）。
test('import 零副作用：写盘探针零调用、不挂监听（动态重求值模块体）', async () => {
  const writes = [];
  const patched = ['writeFileSync', 'appendFileSync', 'mkdirSync', 'renameSync', 'unlinkSync', 'rmSync', 'writeFile', 'createWriteStream'];
  const saved = new Map();
  for (const name of patched) {
    if (typeof fs[name] !== 'function') continue;
    saved.set(name, fs[name]);
    fs[name] = (...args) => { writes.push(name + '(' + String(args[0]) + ')'); return undefined; };
  }
  const listenersBefore = process.eventNames().map(name => [name, process.listenerCount(name)]);
  try {
    const mod = await import('../lib/mapload.js?probe=no-side-effects');
    assert.equal(typeof mod.takeMap, 'function', '模块照常可用');
    assert.equal(typeof mod.readJsonSource, 'function');
  } finally {
    for (const [name, fn] of saved) fs[name] = fn;
  }
  assert.deepEqual(writes, [], 'import 期间不得写盘');
  assert.deepEqual(
    process.eventNames().map(name => [name, process.listenerCount(name)]),
    listenersBefore,
    'import 期间不得挂监听（不 import readline / 不挂 stdin）',
  );
});
