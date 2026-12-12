// test/mapload.test.js —— lib/mapload.js 的纯函数契约（计划 §7.12 S1）。
// 覆盖：ok/missing/bad/io 四种读结果；字段级（缺失 / 非数组）；四类条目级过滤各自计数；
//       合法空图（modules: [] 一条没丢）vs 过滤后为空；降级文案逐字；kind 入口校验；
//       七符号唯一性（七个共享符号在 lib/*.js 各只定义一次）；import 静态断言（只读、无写盘 API）。
// 纪律：库只读，夹具全在系统临时目录（mkdtempSync）里，跑完即删。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  EMPTY_GRAPH_NOTE, FIX, MAP_ARRAY_FIELDS, MAP_HINT,
  readJsonSource, sourceDegradation, fieldDegradation, entryDegradation, withDegradation,
  isModuleEntry, isEdgeEntry, isTourEntry, isEntryPointEntry,
  takeEntries, takeMap, mapSkeleton, normalizeMapTour,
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

// 共享文案（代码评审 🟡 #3 / 🔵 #4）：地图侧 hint 与「合法空图」说明由本模块提供唯一真源，
// lib/mcp.js 与 lib/loregraph.js 只引用、不再各写一份字面量。
test('常量：MAP_HINT / EMPTY_GRAPH_NOTE 是共享文案（地图 hint 与合法空图 note）', () => {
  assert.equal(typeof MAP_HINT, 'string');
  assert.ok(MAP_HINT.includes(FIX), '地图 hint 必须带修复指引：' + MAP_HINT);
  assert.equal(typeof EMPTY_GRAPH_NOTE, 'string');
  assert.match(EMPTY_GRAPH_NOTE, /合法空图/);
  assert.match(EMPTY_GRAPH_NOTE, /不是数据源损坏/);
});

// 计划 §7.12 验收 1（代码评审 🔴 #1 后的回归锁）：这七个符号是 mcp 与 loregraph 的共享实现，
// 必须在 lib/*.js 里各只定义一次，且都在 lib/mapload.js——别的模块里出现同名局部实现即算漂移。
// 直接读源码断言（不依赖 grep / shell），定义形态覆盖 function 声明与 const/let/var 赋值。
const SHARED_SYMBOLS = [
  'readJsonSource', 'sourceDegradation', 'fieldDegradation', 'entryDegradation',
  'withDegradation', 'takeMap', 'mapSkeleton',
];

test('七符号唯一性：lib/*.js 里各只定义一次，且只允许 lib/mapload.js 定义', () => {
  const libDir = new URL('../lib/', import.meta.url);
  const files = readdirSync(libDir).filter(name => name.endsWith('.js'));
  assert.ok(files.includes('mapload.js'), '至少要找得到 lib/mapload.js');
  const hits = new Map(SHARED_SYMBOLS.map(name => [name, []]));
  for (const file of files) {
    const source = readFileSync(new URL(file, libDir), 'utf8');
    for (const name of SHARED_SYMBOLS) {
      const pattern = new RegExp(
        '(?:export\\s+)?function\\s+' + name + '\\s*\\(|(?:const|let|var)\\s+' + name + '\\s*=',
        'g',
      );
      const count = [...source.matchAll(pattern)].length;
      if (count) hits.get(name).push({ file, count });
    }
  }
  for (const [name, found] of hits) {
    const total = found.reduce((sum, item) => sum + item.count, 0);
    assert.equal(total, 1, name + ' 必须恰好定义一次，实际：' + JSON.stringify(found));
    assert.deepEqual(found.map(item => item.file), ['mapload.js'], name + ' 只能由 lib/mapload.js 定义');
  }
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

// 代码评审 🔵 #6：入口不校验 kind 时，误传 { kind: 'missing' } 会输出「解析失败（undefined）」，
// 把「还没生成」说成「文件坏了」。只接受 bad / io；missing 与未知 kind 都是调用方 bug → 抛错。
test('sourceDegradation: 只接受 bad / io —— missing 抛错（调用方应先按 notice 处理），未知 kind 抛错', () => {
  assert.throws(() => sourceDegradation('map.json', { kind: 'missing' }, FIX), /kind "missing"/);
  assert.throws(() => sourceDegradation('map.json', { kind: 'ok', data: {} }, FIX), /unknown src\.kind/);
  assert.throws(() => sourceDegradation('map.json', { kind: 'weird', reason: 'x' }, FIX), /unknown src\.kind/);
  assert.throws(() => sourceDegradation('map.json', undefined, FIX), /unknown src\.kind/);
  assert.throws(() => sourceDegradation('map.json', null, FIX), /unknown src\.kind/);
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

// 计划 §7.13 验收 5（评审 #3）：mcp 的「页面文件缺失」分支改走 withDegradation 后，承载 notice 的
// 载荷必须**原样保留 notice**（只补 hint）。这条前提单独立锁——否则「notice 与 degradation 同时保留」
// 会随实现演进静默失效（例如有人给 withDegradation 加一条覆盖规则）。
test('withDegradation: 带 notice 的载荷保留 notice 原文（只补 hint，不覆盖、不吞）', () => {
  const notice = '页面文件不存在：wiki/component/x.md（manifest 里有记录但文件不在）——跑 "lore sync finalize" 重建页面索引。';
  const lines = ['wiki/.manifest.json 的轴 component 有 1 条 pages 条目结构不合规（缺字符串 id）——已跳过；跑 "lore sync finalize" 重建页面索引。'];
  const out = withDegradation({ id: 'page:component/x', content: '', notice }, lines, 'HINT');
  assert.equal(out.notice, notice, 'notice 原文必须保留（不得被 hint 或降级逻辑覆盖）');
  assert.deepEqual(out.degradation, lines);
  assert.equal(out.hint, 'HINT', 'payload 没自带 hint → 补上调用方给的 hint');
  assert.equal(out.content, '');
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

// t-83 / S1：旧 map.json 的 tour[].module 可能是**整个模块对象**（mal-analyze-cli 仓实测 14 处
// 被壳渲染成 [object Object]）。读侧唯一归一点 = normalizeMapTour；takeMap 在条目级校验**之前**
// 调用它，所以旧 tour 不会被 isTourEntry 整条丢掉（用户不该看到「路线空了」，只该看到能用的路线）。
// 归一不了的那些条目（module 是数字 / 对象但没有字符串 id / 缺字段 / 条目不是对象）照旧如实报数：
// 降级行的文案与位置都必须与归一前完全一致（既有用例逐字锁 modules → edges → tour → entryPoints）。
test('normalizeMapTour: 旧格式 tour[].module 是模块对象 → 换成字符串 id；解析不出来就丢该项', () => {
  const legacy = {
    generated: { at: 'T', sha: 'abc123' },
    modules: [{ id: 'lib/a.js', layer: 0, fanIn: 3 }, { id: 'lib/b.js', layer: 1 }],
    edges: [],
    entryPoints: [],
    unresolved: [],
    tour: [
      { step: 1, module: { id: 'lib/a.js', kind: 'js', sources: ['lib/a.js'], fanIn: 3 }, why: '从这里读' },
      { step: 2, module: 'lib/b.js', why: '再读这里' },
      { step: 3, module: 42 },                 // module 既不是字符串也不是对象 → 丢
      { step: 4, module: { kind: 'js' } },     // 对象但没有字符串 .id → 丢
      { step: 5 },                             // 缺 module → 丢
      null,                                    // 条目本身不是对象 → 丢
    ],
  };

  const normalized = normalizeMapTour(legacy);
  assert.deepEqual(normalized.tour, [
    { step: 1, module: 'lib/a.js', why: '从这里读' },
    { step: 2, module: 'lib/b.js', why: '再读这里' },
  ]);
  assert.equal(typeof normalized.tour[0].module, 'string');
  assert.deepEqual(normalized.modules, legacy.modules, '其它字段原样透传');
  assert.notEqual(normalized, legacy, '返回浅拷贝，不改调用方对象');
  assert.equal(typeof legacy.tour[0].module, 'object', '原对象没有被就地改写');

  // tour 不是数组 → 原样返回（字段级校验是 takeMap 的活，这里不抢）
  const noTour = { modules: [] };
  assert.equal(normalizeMapTour(noTour), noTour);
  assert.equal(normalizeMapTour(null), null);

  // takeMap（读 map 的唯一入口）走同一条归一：旧 tour 保留，归一不了的 4 条仍按条目级违约报数
  const { map, degradation } = takeMap(legacy);
  assert.deepEqual(map.tour.map(step => step.module), ['lib/a.js', 'lib/b.js']);
  assert.deepEqual(degradation, ['map.json 有 4 条 tour 条目结构不合规，已跳过；' + FIXED + '。']);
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

// 计划 §7.15（J+M）：level 是降级**粒度**的结构化标签（不靠文案前缀猜），只给调用方选 hint。
// 三态：map === null → 'source'（含「过滤后 modules 为空」这条路）；map 可用但有降级行 → 'field'；
// 无降级 → null。level 只在模块内部用，绝不进对外载荷（工具层断言见 test/mcp.test.js）。
test('takeMap: level 三态 —— 整源不可用 → "source"；字段/条目级降级 → "field"；无降级 → null', () => {
  const clean = takeMap({
    modules: [{ id: 'lib/a.js' }], edges: [], tour: [], entryPoints: [], unresolved: [],
  });
  assert.ok(clean.map);
  assert.equal(clean.level, null, '无降级 → null');

  const field = takeMap({ modules: [{ id: 'lib/a.js' }], edges: 'nope', tour: [], entryPoints: [], unresolved: [] });
  assert.ok(field.map, '字段级降级不影响 map 可用');
  assert.equal(field.level, 'field', 'map 可用但有降级行 → field');

  const entryField = takeMap({ modules: [null, { id: 'lib/a.js' }], edges: [], tour: [], entryPoints: [], unresolved: [] });
  assert.ok(entryField.map);
  assert.equal(entryField.level, 'field', '条目级降级同样是 field（结果不全，不是整源损坏）');

  for (const raw of [null, 'map', 3, [], { modules: 'nope' }]) {
    assert.equal(takeMap(raw).level, 'source', 'raw=' + JSON.stringify(raw));
  }
  const filteredEmpty = takeMap({ modules: [null], edges: [], tour: [], entryPoints: [], unresolved: [] });
  assert.equal(filteredEmpty.map, null);
  assert.equal(filteredEmpty.level, 'source', '过滤后 modules 为空 → 整源不可用（不许在骨架路径返回可用 map）');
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

// 计划 §7.12 验收 6：import 零副作用。**源码静态断言**（代码评审 🔵 #5）：
// 旧探针只补丁 writeFileSync，而本模块只 import 了 readFileSync——将来引入写 API 也抓不到。
// 现在直接读 import 声明：只允许 node:fs / node:path，node:fs 的绑定必须在只读白名单内，
// 且全文件不得出现任何写盘 API 名；同时锁住「不 import mcp.js / node:readline（import 即挂监听）」。
const FS_READONLY = new Set([
  'readFileSync', 'readdirSync', 'existsSync', 'statSync', 'lstatSync', 'realpathSync', 'accessSync',
]);
const WRITE_APIS = ['writeFileSync', 'appendFileSync', 'mkdirSync', 'renameSync', 'unlinkSync', 'rmSync'];
const ALLOWED_MODULES = new Set(['node:fs', 'node:path']);
const FORBIDDEN_MODULES = new Set(['./mcp.js', 'node:readline']);

// 从 import 子句里取绑定名：{ a, b as c } / * as ns / defaultName（够本仓用，不写完整解析器）。
function importBindings(clause) {
  const names = [];
  const braced = clause.match(/\{([\s\S]*)\}/);
  if (braced) {
    for (const part of braced[1].split(',')) {
      const name = part.trim().split(/\s+as\s+/)[0].trim();
      if (name) names.push(name);
    }
  }
  const rest = clause.replace(/\{[\s\S]*\}/, ' ').trim();
  if (/^\*\s+as\s+[A-Za-z_$][\w$]*/.test(rest)) names.push(rest.split(/\s+/).pop());
  else {
    const def = rest.split(',')[0].trim();
    if (/^[A-Za-z_$][\w$]*$/.test(def)) names.push(def);
  }
  return names;
}

test('import 静态断言：lib/mapload.js 只从 node:fs / node:path 引入只读符号，且不含任何写盘 API', () => {
  const source = readFileSync(new URL('../lib/mapload.js', import.meta.url), 'utf8');
  const specifiers = [...source.matchAll(/^\s*import\s+([\s\S]*?)\s+from\s+['"]([^'"]+)['"]/gm)];
  assert.ok(specifiers.length > 0, '至少要解析出一条 import（断言不能空转）');

  const importedFs = [];
  for (const [, clause, specifier] of specifiers) {
    assert.equal(ALLOWED_MODULES.has(specifier), true, '只允许 node:fs / node:path import，实际：' + specifier);
    assert.equal(FORBIDDEN_MODULES.has(specifier), false, '不得 import ' + specifier + '（import 即挂监听 / 违反零副作用）');
    if (specifier === 'node:fs') importedFs.push(...importBindings(clause));
  }
  assert.ok(importedFs.length > 0, 'lib/mapload.js 必须从 node:fs 引入至少一个只读符号');
  for (const name of importedFs) {
    assert.equal(FS_READONLY.has(name), true, 'node:fs 只允许只读符号（白名单），实际引入：' + name);
  }
  for (const name of WRITE_APIS) {
    assert.equal(new RegExp('\\b' + name + '\\b').test(source), false, '源码里不得出现写盘 API：' + name);
  }
});
