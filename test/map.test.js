// test/map.test.js —— P1 骨架：抽取器 / import 解析 / 模块聚合 / 拓扑 / 分层 / 入口 / 路线 / 缓存。
// 夹具一律建在 test/.tmp 之外的系统临时目录（mkdtempSync + lore-map- 前缀），跑完即删：
// 仓库既有约定 = 测试自建隔离目录、不碰真实 .lore。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  aggregateModules, assignLayers, buildMap, buildTour, builtinExtractors, extractFile,
  resolveImports, scoreEntries, topology, writeMap,
} from '../lib/map.js';
import * as mapModule from '../lib/map.js';

function tmp() { return mkdtempSync(join(tmpdir(), 'lore-map-')); }
function put(root, rel, text) {
  const p = join(root, rel);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, text);
  return p;
}
function cleanup(root) { rmSync(root, { recursive: true, force: true }); }
const mod = (map, id) => map.modules.find(m => m.id === id);

// 主夹具：JS（含相对/裸/缺失三种 import）+ Python（相对 import），两条根（cli / pipeline）。
function fixture() {
  const root = tmp();
  put(root, 'lib/cli.js', [
    "import { run } from './run.js';",
    "import { append } from './journal.js';",
    "import { missing } from './missing.js';",
    "import { readFileSync } from 'node:fs';",
    'export async function main() { return run() + String(append) + String(readFileSync) + String(missing); }',
  ].join('\n') + '\n');
  put(root, 'lib/run.js', [
    "import { capture } from './hook.js';",
    "import { append } from './journal.js';",
    'export function run() { return String(capture) + String(append); }',
  ].join('\n') + '\n');
  put(root, 'lib/hook.js', "import { append } from './journal.js';\nexport function capture() { return String(append); }\n");
  put(root, 'lib/journal.js', 'export const append = () => 1;\n');
  put(root, 'tools/pipeline.py', 'from . import helper\n\ndef run_pipeline():\n    return helper.go()\n');
  put(root, 'tools/helper.py', 'import os\n\ndef go():\n    return os.getcwd()\n');
  return root;
}
const mainConfig = () => ({
  codeRoots: ['lib', 'tools'],
  deep: { lib: { order: ['hook', 'journal'], groups: [] } },
  map: {},
  now: '2026-12-04T00:00:00Z',
});

// ---------- 抽取器 ----------

test('extractFile: JS 抽 import 与顶层符号；证据不带行号（2026-10-19 定案）', () => {
  const root = fixture();
  try {
    const r = extractFile(join(root, 'lib/cli.js'));
    assert.equal(r.extracted, true);
    assert.equal(r.language, 'js');
    assert.deepEqual(r.imports.map(i => i.specifier).sort(), ['./journal.js', './missing.js', './run.js', 'node:fs']);
    assert.ok(r.symbols.some(s => s.name === 'main' && s.kind === 'function'), JSON.stringify(r.symbols));
    assert.ok(r.exports.includes('main'), JSON.stringify(r.exports));
    for (const imp of r.imports) assert.equal('line' in imp, false, '行号不进抽取结果');
  } finally { cleanup(root); }
});

test('extractFile: Python 抽相对 / 绝对 import 与函数符号', () => {
  const root = fixture();
  try {
    const p = extractFile(join(root, 'tools/pipeline.py'));
    assert.equal(p.extracted, true);
    assert.deepEqual(p.imports.map(i => i.specifier), ['.helper']);   // from . import helper
    assert.ok(p.symbols.some(s => s.name === 'run_pipeline' && s.kind === 'function'));
    const h = extractFile(join(root, 'tools/helper.py'));
    assert.deepEqual(h.imports.map(i => i.specifier), ['os']);
  } finally { cleanup(root); }
});

test('builtinExtractors: Go / Rust / Java / TS 各抽一条 import', () => {
  const go = builtinExtractors.go('package main\n\nimport (\n\t"example.com/mod/internal/db"\n\t"fmt"\n)\n\nfunc main() {}\n');
  assert.deepEqual(go.imports.map(i => i.specifier), ['example.com/mod/internal/db', 'fmt']);
  assert.ok(go.symbols.some(s => s.name === 'main' && s.kind === 'function'));

  const rs = builtinExtractors.rust('mod util;\nuse crate::util::helper;\nextern crate serde;\n\npub fn main() {}\n');
  assert.deepEqual(rs.imports.map(i => i.specifier), ['mod:util', 'extern:serde', 'use:crate::util::helper']);

  const java = builtinExtractors.java('import com.example.Foo;\nimport java.util.List;\npublic class Bar {}\n');
  assert.deepEqual(java.imports.map(i => i.specifier), ['com.example.Foo', 'java.util.List']);

  const ts = builtinExtractors.ts("import type { T } from './t.js';\nexport interface Shape { }\n");
  assert.deepEqual(ts.imports.map(i => i.specifier), ['./t.js']);
  assert.ok(ts.symbols.some(s => s.name === 'Shape' && s.kind === 'type'));
});

test('extractFile: 字符串字面量里的 import / require 不产生假边（2026-12-04 P1 评审）', () => {
  const root = tmp();
  try {
    const p = put(root, 'lib/trap.js', [
      'const a = "import { b } from \'./b.js\'";',
      'const c = \'require("./c.js")\';',
      'const d = `export { x } from "./x.js"`;',
      "const e = 'just text, no import here';",
    ].join('\n') + '\n');
    const r = extractFile(p);
    assert.deepEqual(r.imports, []);
    assert.deepEqual(r.symbols.map(s => s.name), ['a', 'c', 'd', 'e']);

    // 真实 import 与字符串里的假 import 并存时，只抽真实的那几条（偏移不被字符串吞掉）
    const p2 = put(root, 'lib/mixed.js', [
      'const fake = "import nope from \'./fake.js\'";',
      "import { real } from './real.js';",
      "require('./req.js');",
    ].join('\n') + '\n');
    const m = extractFile(p2);
    assert.deepEqual(m.imports.map(i => i.specifier).sort(), ['./real.js', './req.js']);
  } finally { cleanup(root); }
});

test('extractFile: 未知语言降级为文件级依赖（extracted:false，不编造边）', () => {
  const root = tmp();
  try {
    const p = put(root, 'lib/a.rb', "require 'json'\nclass Foo; end\n");
    const r = extractFile(p);
    assert.equal(r.extracted, false);
    assert.equal(r.language, null);
    assert.deepEqual(r.imports, []);
    assert.deepEqual(r.symbols, []);
    assert.equal(r.loc, 2, '抽不出符号的语言同样要算行数（不能因为降级就静默变 0）');
  } finally { cleanup(root); }
});

test('extractFile: loc = 行数（末尾换行不额外算一行；空文件 0 行）', () => {
  const root = tmp();
  try {
    const three = extractFile(put(root, 'lib/three.js', 'a\nb\nc\n'));
    assert.equal(three.loc, 3);
    const noTrailing = extractFile(put(root, 'lib/no-trailing.js', 'a\nb\nc'));
    assert.equal(noTrailing.loc, 3, '末尾没有换行的最后一行同样是第 3 行');
    const empty = extractFile(put(root, 'lib/empty.js', ''));
    assert.equal(empty.loc, 0);
    const blankLine = extractFile(put(root, 'lib/blank.js', 'a\n\nb\n'));
    assert.equal(blankLine.loc, 3, '空行也是行');
  } finally { cleanup(root); }
});

// ---------- import 解析 ----------

test('resolveImports: 相对路径 + 目录 index 折叠；解析不到进 unresolved；第三方进 external', () => {
  const root = tmp();
  try {
    put(root, 'lib/a.js', "import { b } from './b';\nimport { c } from './nope.js';\nimport x from 'react';\n");
    put(root, 'lib/b/index.js', 'export const b = 1;\n');
    const files = [
      { path: 'lib/a.js', imports: [{ specifier: './b', symbol: 'import' }, { specifier: './nope.js', symbol: 'import' }, { specifier: 'react', symbol: 'import' }] },
      { path: 'lib/b/index.js', imports: [] },
    ];
    const r = resolveImports(files, root);
    assert.deepEqual(r.edges.map(e => [e.from, e.to]), [['lib/a.js', 'lib/b/index.js']]);
    assert.deepEqual(r.unresolved.map(u => u.specifier), ['./nope.js']);
    assert.equal(r.unresolved[0].reason, '找不到对应文件');
    assert.deepEqual(r.external.map(e => e.package), ['react']);
  } finally { cleanup(root); }
});

test('resolveImports: Python 相对 import 解析到同目录文件', () => {
  const root = tmp();
  try {
    put(root, 'tools/pipeline.py', 'from . import helper\n');
    put(root, 'tools/helper.py', 'import os\n');
    const r = resolveImports([
      { path: 'tools/pipeline.py', imports: [{ specifier: '.helper', symbol: 'import' }] },
      { path: 'tools/helper.py', imports: [{ specifier: 'os', symbol: 'import' }] },
    ], root);
    assert.deepEqual(r.edges.map(e => [e.from, e.to]), [['tools/pipeline.py', 'tools/helper.py']]);
    assert.deepEqual(r.external.map(e => e.package), ['os']);
    assert.deepEqual(r.unresolved, []);
  } finally { cleanup(root); }
});

test('resolveImports: 真实存在但非模块的资产（.json）→ 不进 unresolved、不建边（2026-12-04 P1 评审）', () => {
  const root = tmp();
  try {
    put(root, 'lib/a.js', "import data from './x.json';\n");
    put(root, 'lib/x.json', '{"answer":42}\n');
    // 全链路：extractFile 抽到 './x.json'，解析为真实存在的非模块资产
    const parsed = extractFile(join(root, 'lib/a.js'));
    assert.deepEqual(parsed.imports.map(i => i.specifier), ['./x.json']);
    const r = resolveImports([{ path: 'lib/a.js', imports: parsed.imports }], root);
    assert.deepEqual(r.edges, []);
    assert.deepEqual(r.unresolved, []);
    assert.deepEqual(r.external, []);

    // 真找不到的 .json 仍然进 unresolved（不静默吞掉）
    const missing = resolveImports([
      { path: 'lib/a.js', imports: [{ specifier: './y.json', symbol: 'import' }] },
    ], root);
    assert.deepEqual(missing.unresolved.map(u => u.specifier), ['./y.json']);
    assert.deepEqual(missing.edges, []);
  } finally { cleanup(root); }
});

test('resolveImports: Go 模块路径按 go.mod 解析到目录内文件', () => {
  const root = tmp();
  try {
    put(root, 'go.mod', 'module example.com/mod\n\ngo 1.22\n');
    put(root, 'cmd/main.go', 'package main\n');
    put(root, 'internal/db/db.go', 'package db\n');
    const r = resolveImports([
      { path: 'cmd/main.go', imports: [{ specifier: 'example.com/mod/internal/db', symbol: 'import' }, { specifier: 'fmt', symbol: 'import' }] },
      { path: 'internal/db/db.go', imports: [] },
    ], root);
    assert.deepEqual(r.edges.map(e => [e.from, e.to]), [['cmd/main.go', 'internal/db/db.go']]);
    assert.deepEqual(r.external.map(e => e.package), ['fmt']);
  } finally { cleanup(root); }
});

// ---------- 聚合 ----------

test('aggregateModules: deep 跨 root 同基名合并（源取并集）；其余文件各自成模块', () => {
  const entries = [
    { path: 'a/other.py' }, { path: 'a/pipeline.py' }, { path: 'b/pipeline.py' }, { path: 'lib/cli.js' },
  ];
  const config = { codeRoots: ['a', 'b', 'lib'], deep: { a: { order: ['pipeline'] }, b: { order: ['pipeline'] } }, map: {} };
  const modules = aggregateModules(entries, config);
  const merged = modules.find(m => m.sources.includes('b/pipeline.py'));
  assert.ok(merged, '跨 root 同名 deep 条目必须合并');
  assert.deepEqual(merged.sources, ['a/pipeline.py', 'b/pipeline.py']);
  assert.equal(merged.id, 'a/pipeline.py');
  assert.deepEqual(modules.map(m => m.id).sort(), ['a/other.py', 'a/pipeline.py', 'lib/cli.js']);
});

// ---------- 拓扑 ----------

test('topology: BFS depth + fanIn/fanOut；无根（纯环）时取最大扇出兜底；环岛落最深', () => {
  const t = topology([
    { id: 'a', sources: ['a.js'], deps: ['b'] },
    { id: 'b', sources: ['b.js'], deps: ['c'] },
    { id: 'c', sources: ['c.js'], deps: [] },
  ]);
  const by = id => t.find(m => m.id === id);
  assert.equal(by('a').depth, 0);
  assert.equal(by('b').depth, 1);
  assert.equal(by('c').depth, 2);
  assert.deepEqual([by('a').fanIn, by('a').fanOut, by('c').fanIn, by('c').fanOut], [0, 1, 1, 0]);
  // downstream = 本模块 import 的模块（读下去的方向）；upstream = 依赖它的模块
  assert.deepEqual(by('b').downstream, ['c']);
  assert.deepEqual(by('b').upstream, ['a']);

  // 纯环：没有 fanIn=0 的模块 → 扇出最大者为根（确定性的兜底，不是编造入口）
  const cyc = topology([
    { id: 'x', sources: ['x.js'], deps: ['y'] },
    { id: 'y', sources: ['y.js'], deps: ['x'] },
  ]);
  assert.equal(cyc.find(m => m.id === 'x').depth, 0);
  assert.equal(cyc.find(m => m.id === 'y').depth, 1);

  // 环岛（与入口不连通的环）：统一落在最深一层，不冒充入口
  const island = topology([
    { id: 'r', sources: ['r.js'], deps: ['s'] },
    { id: 's', sources: ['s.js'], deps: [] },
    { id: 'u', sources: ['u.js'], deps: ['v'] },
    { id: 'v', sources: ['v.js'], deps: ['u'] },
  ]);
  assert.equal(island.find(m => m.id === 'u').depth, 2);
  assert.equal(island.find(m => m.id === 'v').depth, 2);
});

// ---------- 分层 ----------

test('assignLayers: 按 depth 分三层；config.map.layers 可覆盖命名与归属', () => {
  const modules = [
    { id: 'a.js', depth: 0, sources: ['a.js'] },
    { id: 'b.js', depth: 1, sources: ['b.js'] },
    { id: 'c.js', depth: 2, sources: ['c.js'] },
  ];
  const layered = assignLayers(modules, { map: {} });
  assert.deepEqual(layered.map(m => [m.id, m.layer, m.layerName]), [
    ['a.js', 0, '入口层'], ['b.js', 1, '编排层'], ['c.js', 2, '基础层'],
  ]);

  const custom = assignLayers(modules, {
    map: { layers: { entry: '入口', middle: '编排', foundation: '基础', assign: { 'c.js': 'entry' } } },
  });
  assert.equal(custom.find(m => m.id === 'c.js').layer, 0);
  assert.equal(custom.find(m => m.id === 'c.js').layerName, '入口');
  assert.equal(custom.find(m => m.id === 'b.js').layerName, '编排');

  assert.throws(() => assignLayers(modules, { map: { layers: { assign: { 'c.js': '不存在' } } } }), /unknown layer/);
  assert.throws(() => assignLayers(modules, { map: { layers: { assign: { 'nope.js': 'entry' } } } }), /not a known module/);
});

// ---------- 入口打分 ----------

test('scoreEntries: 文件名 +3 · 根级/一层深 +1 · 扇出前 10% +1 · 扇入后 25% +1', () => {
  const modules = [
    { id: 'cli.js', depth: 0, fanIn: 0, fanOut: 3, sources: ['cli.js'], layerName: '入口层' },
    { id: 'lib/run.js', depth: 1, fanIn: 1, fanOut: 1, sources: ['lib/run.js'], layerName: '编排层' },
    { id: 'lib/deep.js', depth: 2, fanIn: 1, fanOut: 0, sources: ['lib/deep.js'], layerName: '基础层' },
  ];
  const scored = scoreEntries(modules, {});
  const cli = scored.find(s => s.module === 'cli.js');
  assert.equal(cli.score, 6);   // 3 + 1(根级) + 1(扇出) + 1(扇入)
  assert.deepEqual(cli.reasons, ['文件名命中入口词', '根级', '扇出前 10%', '扇入后 25%']);
  const run = scored.find(s => s.module === 'lib/run.js');
  assert.equal(run.score, 1);
  assert.deepEqual(run.reasons, ['一层深']);

  // 分位口径（rank set）：20 个模块 → 扇出前 10% = 2 个、扇入后 25% = 5 个；
  // 扇出为 0 的模块不算「扇出前 10%」（没有扇出就谈不上领先）。
  const many = Array.from({ length: 20 }, (_, i) => ({
    id: 'm/' + String(i).padStart(2, '0') + '.js', depth: i, fanIn: 0, fanOut: i === 0 ? 9 : 0, sources: [], layerName: '编排层',
  }));
  const s2 = scoreEntries(many, {});
  assert.equal(s2.find(s => s.module === 'm/00.js').score, 3);   // 一层深 + 扇出 + 扇入
  assert.equal(s2.find(s => s.module === 'm/01.js').score, 2);   // 一层深 + 扇入（不含扇出：fanOut=0）
  assert.equal(s2.find(s => s.module === 'm/05.js').score, 1);   // 只剩一层深
});

// ---------- 路线 ----------

test('map: 不再导出未使用的 TOUR_MIN_STEPS（模块不足 5 时列全部是既有口径）', () => {
  assert.equal(Object.prototype.hasOwnProperty.call(mapModule, 'TOUR_MIN_STEPS'), false);
  assert.equal(typeof mapModule.TOUR_MAX_STEPS, 'number');
});

test('buildTour: 从最高分入口 BFS，取 5–15 步、组内扇入降序；why 是模板句', () => {
  const modules = Array.from({ length: 20 }, (_, i) => ({
    id: 'm/' + String(i).padStart(2, '0') + '.js',
    depth: i, fanIn: i < 19 ? 1 : 0, fanOut: i < 19 ? 1 : 0,
    upstream: i < 19 ? ['m/' + String(i + 1).padStart(2, '0') + '.js'] : [],
    downstream: i < 19 ? ['m/' + String(i + 1).padStart(2, '0') + '.js'] : [],   // BFS 沿 import 边（downstream）
    layer: 1, layerName: '编排层', sources: [],
  }));
  const tour = buildTour(modules, [{ module: 'm/00.js', score: 6, reasons: [] }]);
  assert.equal(tour.length, 15);                                   // 上限 15
  assert.deepEqual(tour.map(s => s.step), Array.from({ length: 15 }, (_, i) => i + 1));
  assert.equal(tour[0].module, 'm/00.js');
  assert.equal(tour[1].module, 'm/01.js');
  assert.equal(tour[0].why, '编排层 · 扇入 1 · 从这里顺着依赖读');
  assert.equal(tour[1].why, '编排层 · 扇入 1 · 依赖深度第 2 层');
  // 「第 N 层」这种写法只留给路线步（路线第 M 步），层号一律写「依赖深度第 N 层」
  for (const step of tour) assert.match(step.why, /^(入口层|编排层|基础层) · 扇入 \d+ · (从这里顺着依赖读|依赖深度第 \d+ 层)$/);

  // 模块不足 5 个时列全部（不编造步骤凑数）
  const small = buildTour(modules.slice(0, 3), [{ module: 'm/00.js', score: 6 }]);
  assert.equal(small.length, 3);
});

// ---------- 端到端 ----------

test('buildMap: 端到端——边 / depth / fanIn-fanOut / 入口 / 路线 / 三层 / unresolved', () => {
  const root = fixture();
  try {
    const loreDir = join(root, '.lore');
    const map = buildMap({ repoRoot: root, loreDir, config: mainConfig() });
    assert.equal(map.version, 5);
    assert.equal(map.generated.extractor, 'builtin-5');
    assert.equal(map.generated.at, '2026-12-04T00:00:00.000Z');
    assert.deepEqual(map.modules.map(m => m.id), [
      'lib/cli.js', 'lib/hook.js', 'lib/journal.js', 'lib/run.js', 'tools/helper.py', 'tools/pipeline.py',
    ]);

    const cli = mod(map, 'lib/cli.js');
    assert.equal(cli.depth, 0);
    assert.equal(cli.layer, 0);
    assert.equal(cli.layerName, '入口层');
    assert.equal(cli.fanIn, 0);
    assert.equal(cli.fanOut, 2);
    assert.deepEqual(cli.upstream, []);             // 「谁用它」只放模块：fs 不依赖 cli
    assert.deepEqual(cli.external, ['fs']);         // 外部包单独成字段（规格 §6.1）
    assert.deepEqual(cli.downstream, ['lib/journal.js', 'lib/run.js']);
    assert.equal(cli.entryScore, 6);
    assert.deepEqual(cli.reasons, ['文件名命中入口词', '一层深', '扇出前 10%', '扇入后 25%']);

    const journal = mod(map, 'lib/journal.js');
    assert.equal(journal.depth, 1);                 // 最短路径：cli → journal
    assert.equal(journal.layerName, '编排层');
    assert.equal(journal.fanIn, 3);                 // cli / run / hook
    assert.equal(journal.fanOut, 0);

    const hook = mod(map, 'lib/hook.js');
    assert.equal(hook.depth, 2);
    assert.equal(hook.layerName, '基础层');
    assert.deepEqual(hook.upstream, ['lib/run.js']);
    assert.deepEqual(hook.downstream, ['lib/journal.js']);   // 计划 §2.4 人工抽查项

    const edge = map.edges.find(e => e.from === 'lib/run.js' && e.to === 'lib/hook.js');
    assert.ok(edge);
    assert.equal(edge.kind, 'import');
    assert.deepEqual(edge.evidence, ['import @ lib/run.js']);   // 只到「文件 + 符号」，无行号

    assert.equal(map.entryPoints[0].module, 'lib/cli.js');
    assert.equal(map.entryPoints[0].score, 6);
    assert.ok(map.entryPoints.length >= 1);

    assert.ok(map.tour.length >= 5 && map.tour.length <= 15, 'tour length ' + map.tour.length);
    assert.equal(map.tour[0].module, 'lib/cli.js');
    assert.equal(map.tour[0].why, '入口层 · 扇入 0 · 从这里顺着依赖读');
    assert.deepEqual(map.tour.map(s => s.step), map.tour.map((_, i) => i + 1));

    // unresolved 逐条可见（含原因），不静默丢弃
    assert.deepEqual(map.unresolved, [{ file: 'lib/cli.js', specifier: './missing.js', reason: '找不到对应文件' }]);
  } finally { cleanup(root); }
});

test('buildMap: external 只放外部包、upstream 只放依赖本模块的模块（扇入不受影响）', () => {
  const root = tmp();
  try {
    // A import 外部包 fs 与内部 B；C import A → A 的「谁用它」只有 C，外部包单独在 external 里。
    put(root, 'lib/a.js', "import { b } from './b.js';\nimport { readFileSync } from 'node:fs';\nexport const a = () => [b, readFileSync];\n");
    put(root, 'lib/b.js', 'export const b = 1;\n');
    put(root, 'lib/c.js', "import { a } from './a.js';\nexport const c = a;\n");
    const map = buildMap({
      repoRoot: root,
      loreDir: join(root, '.lore'),
      config: { codeRoots: ['lib'], map: {}, now: '2026-12-04T00:00:00Z' },
    });
    const a = mod(map, 'lib/a.js');
    assert.deepEqual(a.upstream, ['lib/c.js'], 'upstream 只含依赖本模块的模块');
    assert.deepEqual(a.external, ['fs'], '外部包单独成字段');
    assert.equal(a.fanIn, 1, '扇入不受外部包影响');
    assert.equal(a.fanOut, 1);
    assert.deepEqual(a.downstream, ['lib/b.js']);
    assert.equal(a.upstream.includes('fs'), false, '外部包绝不进「谁用它」');
    assert.deepEqual(mod(map, 'lib/b.js').external, [], '没有外部包的模块是空数组（不是 undefined）');
    assert.deepEqual(mod(map, 'lib/c.js').external, []);
  } finally { cleanup(root); }
});

test('buildMap: modules 带 extracted / language（deep 多源 = 每个源都解析成功才 true）', () => {
  const root = tmp();
  try {
    put(root, 'a/pipeline.js', "import helper from './helper.js';\nexport function run() { return helper; }\n");
    put(root, 'a/helper.js', 'export const helper = 1;\n');
    put(root, 'a/legacy.rb', "require 'json'\nclass Legacy; end\n");
    put(root, 'b/pipeline.py', 'import os\n\ndef run():\n    return os.getcwd()\n');
    put(root, 'b/legacy.js', 'export const legacy = 1;\n');
    const cfg = {
      codeRoots: ['a', 'b'],
      deep: {
        a: { order: ['pipeline', 'legacy'], groups: [] },
        b: { order: ['pipeline', 'legacy'], groups: [] },
      },
      map: {},
      now: '2026-12-04T00:00:00Z',
    };
    const map = buildMap({ repoRoot: root, loreDir: join(root, '.lore'), config: cfg });

    const helper = mod(map, 'a/helper.js');
    assert.equal(helper.extracted, true);
    assert.equal(helper.language, 'js');

    const pipeline = mod(map, 'a/pipeline.js');          // deep 双源：js + python
    assert.deepEqual(pipeline.sources, ['a/pipeline.js', 'b/pipeline.py']);
    assert.equal(pipeline.extracted, true);
    assert.equal(pipeline.language, null, '多语言模块 language 必须为 null');

    const legacy = mod(map, 'a/legacy.rb');              // deep 双源：.rb（抽不出）+ js
    assert.deepEqual(legacy.sources, ['a/legacy.rb', 'b/legacy.js']);
    assert.equal(legacy.extracted, false, '任一源解析不出 → extracted:false');
    assert.equal(legacy.language, null, '含未知语言的模块 language 必须为 null');
  } finally { cleanup(root); }
});

test('buildMap: 每个模块 loc 为正整数；多源模块 loc = 各源行数之和（t-28）', () => {
  const root = tmp();
  try {
    put(root, 'a/pipeline.js', "import helper from './helper.js';\nexport function run() { return helper; }\n");   // 2 行
    put(root, 'a/helper.js', 'export const helper = 1;\n');                                                        // 1 行
    put(root, 'a/legacy.rb', "require 'json'\nclass Legacy; end\n");                                               // 2 行
    put(root, 'b/pipeline.py', 'import os\n\ndef run():\n    return os.getcwd()\n');                                // 4 行
    put(root, 'b/legacy.js', 'export const legacy = 1;\n');                                                        // 1 行
    const cfg = {
      codeRoots: ['a', 'b'],
      deep: {
        a: { order: ['pipeline', 'legacy'], groups: [] },
        b: { order: ['pipeline', 'legacy'], groups: [] },
      },
      map: {},
      now: '2026-12-04T00:00:00Z',
    };
    const map = buildMap({ repoRoot: root, loreDir: join(root, '.lore'), config: cfg });
    for (const m of map.modules) {
      assert.equal(Number.isInteger(m.loc), true, m.id + ' 的 loc 必须是整数');
      assert.ok(m.loc > 0, m.id + ' 的 loc 必须是正整数');
    }
    assert.equal(mod(map, 'a/helper.js').loc, 1);

    const pipeline = mod(map, 'a/pipeline.js');          // deep 双源：js(2) + python(4)
    assert.deepEqual(pipeline.sources, ['a/pipeline.js', 'b/pipeline.py']);
    assert.equal(pipeline.loc, 6, '多源模块 loc = 各源行数之和');

    const legacy = mod(map, 'a/legacy.rb');              // deep 双源：rb(2) + js(1)，.rb 抽不出也照样算行数
    assert.deepEqual(legacy.sources, ['a/legacy.rb', 'b/legacy.js']);
    assert.equal(legacy.extracted, false);
    assert.equal(legacy.loc, 3);

    assert.equal(map.modules.reduce((n, m) => n + m.loc, 0), 10, 'loc 总和 = 各源行数总和');
  } finally { cleanup(root); }
});

test('buildMap: deep 多源模块的 symbols / exports 取并集、按名排序去重（t-28 合并规则）', () => {
  const root = tmp();
  try {
    put(root, 'a/item.js', 'export function alpha() { return 1; }\nexport const shared = 1;\n');
    put(root, 'b/item.js', 'export function beta() { return 2; }\nexport const shared = 2;\n');
    const cfg = {
      codeRoots: ['a', 'b'],
      deep: { a: { order: ['item'], groups: [] }, b: { order: ['item'], groups: [] } },
      map: {},
      now: '2026-12-04T00:00:00Z',
    };
    const map = buildMap({ repoRoot: root, loreDir: join(root, '.lore'), config: cfg });
    const item = mod(map, 'a/item.js');
    assert.deepEqual(item.sources, ['a/item.js', 'b/item.js']);
    assert.deepEqual(item.symbols.map(s => s.name), ['alpha', 'beta', 'shared'], '同名符号（shared）跨源去重，其余取并集');
    assert.deepEqual(item.exports, ['alpha', 'beta', 'shared'], 'exports 取并集并按名排序去重');
  } finally { cleanup(root); }
});

test('buildMap: 缓存记录缺 loc → 按 miss 重算（不把「不知道行数」当成 0）', () => {
  const root = fixture();
  try {
    const loreDir = join(root, '.lore');
    const first = buildMap({ repoRoot: root, loreDir, config: mainConfig() });
    assert.deepEqual(first.generated.cache, { hit: 0, miss: 6, corrupt: false });
    const cachePath = join(loreDir, 'cache', 'extract.json');
    const raw = JSON.parse(readFileSync(cachePath, 'utf8'));
    assert.equal(Number.isInteger(raw.files['lib/journal.js'].loc), true, '新记录必须带 loc');
    delete raw.files['lib/journal.js'].loc;              // 模拟缺 loc 的旧记录
    writeFileSync(cachePath, JSON.stringify(raw) + '\n');

    const second = buildMap({ repoRoot: root, loreDir, config: mainConfig() });
    assert.deepEqual(second.generated.cache, { hit: 5, miss: 1, corrupt: false }, '缺 loc 的那一个文件按 miss 重算');
    assert.equal(Number.isInteger(mod(second, 'lib/journal.js').loc), true);
    // 重算后的缓存已带 loc → 下一次纯命中
    const third = buildMap({ repoRoot: root, loreDir, config: mainConfig() });
    assert.deepEqual(third.generated.cache, { hit: 6, miss: 0, corrupt: false });
  } finally { cleanup(root); }
});

test('buildMap: 缓存二次运行只解析变过的文件（键 = 相对路径 + size + mtime）', () => {
  const root = fixture();
  try {
    const loreDir = join(root, '.lore');
    const first = buildMap({ repoRoot: root, loreDir, config: mainConfig() });
    assert.deepEqual(first.generated.cache, { hit: 0, miss: 6, corrupt: false });
    assert.equal(existsSync(join(loreDir, 'cache', 'extract.json')), true);

    const second = buildMap({ repoRoot: root, loreDir, config: mainConfig() });
    assert.deepEqual(second.generated.cache, { hit: 6, miss: 0, corrupt: false });

    // 改内容（size 变）→ 只重解析那一个文件
    put(root, 'lib/journal.js', 'export const append = () => 2;\nexport const extra = 1;\n');
    const third = buildMap({ repoRoot: root, loreDir, config: mainConfig() });
    assert.deepEqual(third.generated.cache, { hit: 5, miss: 1, corrupt: false });

    // 内容不变、mtime 变 → 键里含 mtime，也要重解析（不能假装命中）
    const p = join(root, 'lib/journal.js');
    const future = new Date(Date.now() + 60000);
    utimesSync(p, future, future);
    const fourth = buildMap({ repoRoot: root, loreDir, config: mainConfig() });
    assert.deepEqual(fourth.generated.cache, { hit: 5, miss: 1, corrupt: false });
  } finally { cleanup(root); }
});

test('buildMap: 缓存损坏 → 降级重算且可见（不崩、不假装命中）', () => {
  const root = fixture();
  try {
    const loreDir = join(root, '.lore');
    buildMap({ repoRoot: root, loreDir, config: mainConfig() });
    writeFileSync(join(loreDir, 'cache', 'extract.json'), '{ not json');
    const map = buildMap({ repoRoot: root, loreDir, config: mainConfig() });
    assert.equal(map.generated.cache.corrupt, true);
    assert.equal(map.generated.cache.hit, 0);
    assert.equal(map.generated.cache.miss, 6);
    assert.equal(map.modules.length, 6);
    // 缓存已被重写成合法 JSON → 下一次是纯命中
    const next = buildMap({ repoRoot: root, loreDir, config: mainConfig() });
    assert.deepEqual(next.generated.cache, { hit: 6, miss: 0, corrupt: false });
  } finally { cleanup(root); }
});

test('buildMap: 抽取器版本不匹配 = 正常升级（corrupt:false，全量重算）', () => {
  const root = fixture();
  try {
    const loreDir = join(root, '.lore');
    buildMap({ repoRoot: root, loreDir, config: mainConfig() });
    const cachePath = join(loreDir, 'cache', 'extract.json');
    const raw = JSON.parse(readFileSync(cachePath, 'utf8'));
    raw.extractor = 'builtin-0';                        // 模拟引擎升级
    writeFileSync(cachePath, JSON.stringify(raw) + '\n');

    const upgraded = buildMap({ repoRoot: root, loreDir, config: mainConfig() });
    assert.deepEqual(upgraded.generated.cache, { hit: 0, miss: 6, corrupt: false });
    // 升级后的缓存已是新版本 → 下一次纯命中
    const next = buildMap({ repoRoot: root, loreDir, config: mainConfig() });
    assert.deepEqual(next.generated.cache, { hit: 6, miss: 0, corrupt: false });
  } finally { cleanup(root); }
});

test('buildMap: 缓存结构不对（缺 files）→ corrupt:true（与正常升级区分）', () => {
  const root = fixture();
  try {
    const loreDir = join(root, '.lore');
    buildMap({ repoRoot: root, loreDir, config: mainConfig() });
    writeFileSync(join(loreDir, 'cache', 'extract.json'), JSON.stringify({ version: 5, extractor: 'builtin-5' }) + '\n');
    const map = buildMap({ repoRoot: root, loreDir, config: mainConfig() });
    assert.equal(map.generated.cache.corrupt, true);
    assert.equal(map.generated.cache.hit, 0);
    assert.equal(map.generated.cache.miss, 6);
    const next = buildMap({ repoRoot: root, loreDir, config: mainConfig() });
    assert.deepEqual(next.generated.cache, { hit: 6, miss: 0, corrupt: false });
  } finally { cleanup(root); }
});

test('writeMap: 写 .lore/map.json（合法 JSON、结尾换行）', () => {
  const src = fixture();
  const outRoot = tmp();
  try {
    const map = buildMap({ repoRoot: src, loreDir: join(src, '.lore'), config: mainConfig() });
    const out = writeMap(join(outRoot, '.lore'), map);
    assert.equal(out, join(outRoot, '.lore', 'map.json'));
    const text = readFileSync(out, 'utf8');
    assert.ok(text.endsWith('\n'));
    const parsed = JSON.parse(text);
    assert.equal(parsed.version, 5);
    assert.equal(parsed.modules.length, map.modules.length);
    assert.equal(parsed.tour.length, map.tour.length);
  } finally { cleanup(src); cleanup(outRoot); }
});

// 原子写（计划 §6 的 t-71 打磨批）：map.json 的读方（serve / 插件兜底 / lore_map）随时可能在读。
// 旧实现 writeFileSync(target) 是**原地截断**：写一半被读到 = 半截 JSON → 被当成「地图坏了」。
// 用硬链接作证：target 与别名同 inode，原地写会让别名一起变；tmp+rename 只换 target 这个目录项。
test('writeMap: 原子写（tmp + rename）——不原地覆盖既有文件、不残留临时文件', () => {
  const outRoot = tmp();
  try {
    const loreDir = join(outRoot, '.lore');
    mkdirSync(loreDir, { recursive: true });
    const target = join(loreDir, 'map.json');
    const alias = join(loreDir, 'map.prev');
    writeFileSync(alias, '{"version":1}\n');
    linkSync(alias, target);                 // 同一 inode 的两个名字（旧写法的「半截」从这里可见）
    const map = {
      version: 5, modules: [], edges: [], entryPoints: [], tour: [], tests: [], docs: [], unresolved: [],
    };
    const out = writeMap(loreDir, map);
    assert.equal(out, target);
    assert.equal(readFileSync(alias, 'utf8'), '{"version":1}\n', '既有文件不得被原地覆盖（应整体替换目录项）');
    assert.equal(JSON.parse(readFileSync(target, 'utf8')).version, 5);
    assert.deepEqual(readdirSync(loreDir).filter(name => name.includes('.tmp-')), [], '原子写不应残留临时文件');
  } finally { cleanup(outRoot); }
});

test('buildMap: config.map.entry 覆盖入口；未知 id 明确报错（不静默）', () => {
  const root = fixture();
  try {
    const loreDir = join(root, '.lore');
    const cfg = { ...mainConfig(), map: { entry: ['tools/pipeline.py'] } };
    const map = buildMap({ repoRoot: root, loreDir, config: cfg });
    assert.deepEqual(map.entryPoints.map(e => e.module), ['tools/pipeline.py']);
    assert.equal(map.tour[0].module, 'tools/pipeline.py');

    const bad = { ...mainConfig(), map: { entry: ['nope.js'] } };
    assert.throws(() => buildMap({ repoRoot: root, loreDir, config: bad }), /config\.map\.entry: unknown module "nope\.js"/);
  } finally { cleanup(root); }
});

test('buildMap: 未配置 / 不存在的 code_roots 明确报错（不静默输出空地图）', () => {
  const root = tmp();
  try {
    assert.throws(() => buildMap({ repoRoot: root, loreDir: join(root, '.lore'), config: { codeRoots: [], deep: {}, map: {} } }), /codeRoots/);
    assert.throws(() => buildMap({ repoRoot: root, loreDir: join(root, '.lore'), config: { codeRoots: ['nope'], deep: {}, map: {} } }), /code root not found: nope/);
  } finally { cleanup(root); }
});

// ---------- S1（t-30）：符号与导出抽取 ----------

test('extractFile: 顶层 function/class/const 与 export 形态（具名 / 默认 / re-export）', () => {
  const root = tmp();
  try {
    const p = put(root, 'lib/advisor.js', [
      'export function startAdvisor() { return 1; }',
      'export class Advisor {}',
      'export const CONFIG = {};',
      'function internal() {}',
      'export { internal as exposed };',
      'export default function defaultRunner() {}',
      'export * as util from "./util.js";',
      "export { helper } from './helper.js';",
    ].join('\n') + '\n');
    const r = extractFile(p);
    assert.deepEqual(r.symbols.map(s => [s.name, s.kind]).sort(), [
      ['Advisor', 'class'], ['CONFIG', 'const'], ['defaultRunner', 'function'],
      ['internal', 'function'], ['startAdvisor', 'function'],
    ].sort());
    for (const name of ['startAdvisor', 'Advisor', 'CONFIG', 'exposed', 'defaultRunner', 'default', 'util', 'helper']) {
      assert.ok(r.exports.includes(name), 'missing export ' + name + ': ' + JSON.stringify(r.exports));
    }
    const reexport = r.bindings.find(b => b.from === './helper.js' && b.specifier === 'helper');
    assert.deepEqual(reexport, { from: './helper.js', specifier: 'helper', localName: 'helper', kind: 'named' });
  } finally { cleanup(root); }
});

test('extractFile: 默认导出归属只认「绑定到本文件顶层具名符号」；匿名 / 表达式 / 再导出默认值 → null', () => {
  const root = tmp();
  try {
    const named = put(root, 'lib/named.js', [
      'export default function runIt() {}',
    ].join('\n') + '\n');
    assert.equal(extractFile(named).defaultExport, 'runIt');

    const ident = put(root, 'lib/ident.js', [
      'const hidden = 1;',
      'function helper() {}',
      'export default helper;',
    ].join('\n') + '\n');
    assert.equal(extractFile(ident).defaultExport, 'helper');

    const anon = put(root, 'lib/anon.js', [
      'export const onlyNamed = 1;',
      'export default 42;',
    ].join('\n') + '\n');
    assert.equal(extractFile(anon).defaultExport, null, 'export default 42 不得被猜成 onlyNamed');

    const importedIdent = put(root, 'lib/imported-ident.js', [
      "import { helper } from './helpers.js';",
      'export default helper;',
    ].join('\n') + '\n');
    assert.equal(extractFile(importedIdent).defaultExport, null, '再导出导入的标识符不是本文件顶层符号');

    const reexport = put(root, 'lib/reexport.js', "export { default } from './named.js';\n");
    assert.equal(extractFile(reexport).defaultExport, null);
  } finally { cleanup(root); }
});

test('buildMap: modules[] 投影 defaultExport（deep 多源仅在一致时归属，否则 null）', () => {
  const root = tmp();
  try {
    put(root, 'lib/named.js', 'export default class Named {}\n');
    put(root, 'a/pipeline.js', 'export default function jsRun() {}\n');
    put(root, 'b/pipeline.py', 'def py_run():\n    return 1\n');
    const map = buildMap({
      repoRoot: root,
      loreDir: join(root, '.lore'),
      config: {
        codeRoots: ['lib', 'a', 'b'],
        deep: { a: { order: ['pipeline'] }, b: { order: ['pipeline'] } },
        map: {},
        now: '2026-12-04T00:00:00Z',
      },
    });
    assert.equal(mod(map, 'lib/named.js').defaultExport, 'Named');
    // a/pipeline.js 与 b/pipeline.py 是同一个 deep 多源模块：只有 js 源有默认导出 →
    // 候选去重后唯一（jsRun），按「宁可不归属，不许错归属」只在唯一时才写。
    assert.equal(mod(map, 'a/pipeline.js').sources.length, 2);
    assert.equal(mod(map, 'a/pipeline.js').defaultExport, 'jsRun');
    // 多源里若有两个不同默认导出目标 → null（不选边）
    put(root, 'c/pipeline.js', 'export default function cRun() {}\n');
    const conflicted = buildMap({
      repoRoot: root,
      loreDir: join(root, '.lore-conflict'),
      config: {
        codeRoots: ['a', 'b', 'c'],
        deep: { a: { order: ['pipeline'] }, b: { order: ['pipeline'] }, c: { order: ['pipeline'] } },
        map: {},
        now: '2026-12-04T00:00:00Z',
      },
    });
    assert.equal(mod(conflicted, 'a/pipeline.js').defaultExport, null);
  } finally { cleanup(root); }
});

test('buildMap: modules[] 带非空 symbols / exports（deep 多源取并集）', () => {
  const root = tmp();
  try {
    put(root, 'a/pipeline.js', 'export function jsRun() { return 1; }\n');
    put(root, 'b/pipeline.py', 'def py_run():\n    return 1\n');
    const cfg = {
      codeRoots: ['a', 'b'],
      deep: { a: { order: ['pipeline'] }, b: { order: ['pipeline'] } },
      map: {},
      now: '2026-12-04T00:00:00Z',
    };
    const map = buildMap({ repoRoot: root, loreDir: join(root, '.lore'), config: cfg });
    const merged = mod(map, 'a/pipeline.js');
    assert.deepEqual(merged.sources, ['a/pipeline.js', 'b/pipeline.py']);
    assert.ok(merged.symbols.some(s => s.name === 'jsRun' && s.kind === 'function'), JSON.stringify(merged.symbols));
    assert.ok(merged.symbols.some(s => s.name === 'py_run' && s.kind === 'function'), JSON.stringify(merged.symbols));
    assert.deepEqual(merged.exports, ['jsRun']);
    for (const module of map.modules) {
      assert.ok(Array.isArray(module.symbols), module.id + ' symbols 必须是数组');
      assert.ok(Array.isArray(module.exports), module.id + ' exports 必须是数组');
      assert.ok(Array.isArray(module.imports), module.id + ' imports 必须是数组');
      assert.ok(Array.isArray(module.calls), module.id + ' calls 必须是数组');
    }
  } finally { cleanup(root); }
});

// ---------- S2（t-30）：import 绑定与调用点 ----------

test('extractFile: import 绑定 default / named / alias / namespace / dynamic / side-effect / re-export', () => {
  const root = tmp();
  try {
    const p = put(root, 'lib/mcp.js', [
      "import Advisor from './advisor.js';",
      "import { startAdvisor as sa, Advisor as Renamed } from './advisor.js';",
      "import * as util from './util.js';",
      "import './side.js';",
      "import('./lazy.js');",
      "const lazyMod = await import('./lazy2.js');",
      "export { helper } from './util.js';",
      'export function boot() {',
      '  sa();',
      '  util.helper();',
      '  new Advisor();',
      "  console.log('不应计入调用点');",
      '  return lazyMod;',
      '}',
    ].join('\n') + '\n');
    const r = extractFile(p);
    const key = b => [b.from, b.specifier, b.localName ?? '', b.kind].join('|');
    assert.deepEqual(r.bindings.map(key).sort(), [
      './advisor.js|default|Advisor|default',
      './advisor.js|Advisor|Renamed|named',
      './advisor.js|startAdvisor|sa|named',
      './util.js|*|util|namespace',
      './util.js|helper|helper|named',
      './side.js|*||side-effect',
      './lazy.js|*||dynamic',
      './lazy2.js|*|lazyMod|dynamic',
    ].sort());
    // 只保留解析得到本文件绑定的调用（console.log 这类未绑定调用不进 calls）
    assert.deepEqual(r.calls.map(c => [c.name, c.localName, c.kind]).sort(), [
      ['Advisor', 'Advisor', 'construct'],
      ['helper', 'util.helper', 'method'],
      ['sa', 'sa', 'call'],
    ].sort());
    for (const b of r.bindings) assert.equal('line' in b, false, '行号不进绑定');
    for (const c of r.calls) assert.equal('line' in c, false, '行号不进调用点');
  } finally { cleanup(root); }
});

test('buildMap: import 绑定解析到仓库文件；别名保留真实符号名；命名空间展开成 method 调用', () => {
  const root = tmp();
  try {
    put(root, 'lib/advisor.js', 'export function startAdvisor() { return 1; }\n');
    put(root, 'lib/defaulted.js', 'export default class Advisor {}\n');
    put(root, 'lib/util.js', 'export function helper() { return 1; }\n');
    put(root, 'lib/mcp.js', [
      "import { startAdvisor as sa } from './advisor.js';",
      'export function boot() { return sa(); }',
    ].join('\n') + '\n');
    put(root, 'lib/use-default.js', [
      "import Advisor from './defaulted.js';",
      'export function make() { return new Advisor(); }',
    ].join('\n') + '\n');
    put(root, 'lib/ns.js', [
      "import * as util from './util.js';",
      'export function run() { return util.helper(); }',
    ].join('\n') + '\n');
    const map = buildMap({
      repoRoot: root, loreDir: join(root, '.lore'),
      config: { codeRoots: ['lib'], map: {}, now: '2026-12-04T00:00:00Z' },
    });

    const mcp = mod(map, 'lib/mcp.js');
    assert.deepEqual(mcp.imports, [{ from: 'lib/advisor.js', specifier: 'startAdvisor', localName: 'sa', kind: 'named' }]);
    assert.deepEqual(mcp.calls, [{ name: 'sa', localName: 'sa', kind: 'call' }]);

    const useDefault = mod(map, 'lib/use-default.js');
    assert.deepEqual(useDefault.imports, [{ from: 'lib/defaulted.js', specifier: 'default', localName: 'Advisor', kind: 'default' }]);
    assert.deepEqual(useDefault.calls, [{ name: 'Advisor', localName: 'Advisor', kind: 'construct' }]);

    const ns = mod(map, 'lib/ns.js');
    assert.deepEqual(ns.imports, [{ from: 'lib/util.js', specifier: '*', localName: 'util', kind: 'namespace' }]);
    assert.deepEqual(ns.calls, [{ name: 'helper', localName: 'util.helper', kind: 'method' }]);
  } finally { cleanup(root); }
});

test('buildMap: 非 JS/TS 文件抽导入绑定但不抽调用点（degraded 的依据）', () => {
  const root = tmp();
  try {
    put(root, 'tools/advisor.py', 'def helper():\n    return 1\n');
    put(root, 'tools/tool.py', 'from .advisor import helper as h\n\ndef run():\n    return h()\n');
    const map = buildMap({
      repoRoot: root, loreDir: join(root, '.lore'),
      config: { codeRoots: ['tools'], map: {}, now: '2026-12-04T00:00:00Z' },
    });
    const tool = mod(map, 'tools/tool.py');
    assert.equal(tool.language, 'python');
    assert.deepEqual(tool.imports, [{ from: 'tools/advisor.py', specifier: 'helper', localName: 'h', kind: 'named' }]);
    assert.deepEqual(tool.calls, [], '非 JS/TS 语言的调用点不可靠 → 不抽');
  } finally { cleanup(root); }
});

test('buildMap: 缓存记录缺 t-30 新字段 → 按 miss 重算（不假装命中）', () => {
  const root = fixture();
  try {
    const loreDir = join(root, '.lore');
    buildMap({ repoRoot: root, loreDir, config: mainConfig() });
    const cachePath = join(loreDir, 'cache', 'extract.json');
    const raw = JSON.parse(readFileSync(cachePath, 'utf8'));
    delete raw.files['lib/journal.js'].bindings;          // 模拟旧缓存：版本号对但缺新字段
    delete raw.files['lib/journal.js'].calls;
    delete raw.files['lib/journal.js'].defaultExport;     // 默认导出归属能力同样不得靠旧记录冒充
    writeFileSync(cachePath, JSON.stringify(raw) + '\n');

    const again = buildMap({ repoRoot: root, loreDir, config: mainConfig() });
    assert.deepEqual(again.generated.cache, { hit: 5, miss: 1, corrupt: false });
    assert.ok(mod(again, 'lib/journal.js').exports.includes('append'), '重算后的符号 / 导出必须回来');
    const clean = buildMap({ repoRoot: root, loreDir, config: mainConfig() });
    assert.deepEqual(clean.generated.cache, { hit: 6, miss: 0, corrupt: false });
  } finally { cleanup(root); }
});

// ---------- S1（t-33）：测试 ↔ 代码边（tests[]） ----------

test('buildMap: tests[] 抽取 test/**/*.test.js 的静态 import 并归一到模块 id（嵌套目录也能归位）', () => {
  const root = tmp();
  try {
    put(root, 'lib/a.js', 'export const a = 1;\n');
    put(root, 'lib/b.js', "import { a } from './a.js';\nexport const b = a;\n");
    put(root, 'test/a.test.js', [
      "import { a } from '../lib/a.js';",
      "import { helper } from './helper.js';",            // 测试自己的 helper：不是模块，不记
      "import { spawnSync } from 'node:child_process';",  // 第三方 / 内置：不记
    ].join('\n') + '\n');
    put(root, 'test/helper.js', 'export const helper = 1;\n');
    put(root, 'test/sub/nested.test.js', [
      "import { b } from '../../lib/b.js';",
      "import { a } from '../../lib/a';",                  // 省略扩展名也要归位
    ].join('\n') + '\n');
    const map = buildMap({
      repoRoot: root, loreDir: join(root, '.lore'),
      config: { codeRoots: ['lib'], map: {}, now: '2026-12-07T00:00:00Z' },
    });
    assert.equal(map.version, 5);
    assert.deepEqual(map.tests.map(t => t.id), ['test/a.test.js', 'test/sub/nested.test.js']);
    const aTest = map.tests.find(t => t.id === 'test/a.test.js');
    assert.deepEqual(aTest.imports, ['lib/a.js'], '测试自己的 helper / 内置模块不记');
    assert.deepEqual(aTest.spawns, []);
    const nested = map.tests.find(t => t.id === 'test/sub/nested.test.js');
    assert.deepEqual(nested.imports, ['lib/a.js', 'lib/b.js'], '嵌套测试的 ../../lib/... 必须归位');
    assert.equal(map.modules.some(m => m.id.startsWith('test/')), false, '测试文件不是模块（不进 modules）');
  } finally { cleanup(root); }
});

test('buildMap: tests[].spawns 只认 spawn 系列调用的字符串字面量（注释 / 普通字符串 / path.join / 模板串都不算）', () => {
  const root = tmp();
  try {
    put(root, 'lib/cli.js', 'export function main() { return 1; }\n');
    put(root, 'lib/map.js', 'export const x = 1;\n');
    const BT = String.fromCharCode(96);
    put(root, 'test/c.test.js', [
      "import { spawnSync, execFile } from 'node:child_process';",
      "import { join } from 'node:path';",
      "// spawnSync('lib/from-comment.js');",                           // 注释里的调用不算
      "const notACall = \"spawnSync('lib/from-string.js')\";",           // 普通字符串里的文本不算
      "const fake = 'lib/not-a-spawn.js';",                             // 不在 spawn 参数里的普通字面量不算
      "spawnSync(process.execPath, ['lib/cli.js']);",
      "spawnSync(process.execPath, ['lib/cli.js']);",                   // 重复入口去重
      "execFile('lib/map.js', []);",
      "spawnSync(process.execPath, [join(process.cwd(), 'lib', 'sync.js')]);", // 动态拼接不算
      'spawnSync(process.execPath, [' + BT + 'lib/${name}.js' + BT + ']);',    // 模板串不算
      "spawnSync(process.execPath, ['lib/missing.js']);",               // 不是模块 → 不记
    ].join('\n') + '\n');
    const map = buildMap({
      repoRoot: root, loreDir: join(root, '.lore'),
      config: { codeRoots: ['lib'], map: {}, now: '2026-12-07T00:00:00Z' },
    });
    const cTest = map.tests.find(t => t.id === 'test/c.test.js');
    assert.deepEqual(cTest.spawns, ['lib/cli.js', 'lib/map.js'],
      '只认参数字面量里的模块入口：注释 / 字符串 / path.join / 模板串 / 非模块路径一律不算');
    assert.deepEqual(cTest.imports, [], 'spawn 不算静态 import');
  } finally { cleanup(root); }
});

test('buildMap: tests[].spawns 认 execSync（child_process 六个子进程 API 全覆盖；评审 #3）', () => {
  const root = tmp();
  try {
    put(root, 'lib/x.js', 'export const x = 1;\n');
    put(root, 'test/x.test.js', [
      "import { execSync } from 'node:child_process';",
      "execSync('node', ['lib/x.js']);",
    ].join('\n') + '\n');
    const map = buildMap({
      repoRoot: root, loreDir: join(root, '.lore'),
      config: { codeRoots: ['lib'], map: {}, now: '2026-12-07T00:00:00Z' },
    });
    const t = map.tests.find(entry => entry.id === 'test/x.test.js');
    assert.deepEqual(t.spawns, ['lib/x.js'], 'execSync 的字面量入口同样要记进 spawns');
  } finally { cleanup(root); }
});

test('buildMap: RegExp.prototype.exec 不产生 spawn 边（/x/.exec(...) 不是子进程调用；评审 #4a）', () => {
  const root = tmp();
  try {
    put(root, 'lib/a.js', 'export const a = 1;\n');
    put(root, 'lib/fake.js', 'export const fake = 1;\n');
    put(root, 'test/regex.test.js', [
      "const m = /x/.exec('lib/fake.js');",                 // 正则的成员 exec：不是子进程调用
      "const f = /lib\\/([a-z]+)\\.js/gi.exec('lib/fake.js');",   // flags 形态同样跳过
      "exec('lib/a.js');",                                  // 裸 exec 是正当的子进程调用，不能被连带误杀
    ].join('\n') + '\n');
    const map = buildMap({
      repoRoot: root, loreDir: join(root, '.lore'),
      config: { codeRoots: ['lib'], map: {}, now: '2026-12-07T00:00:00Z' },
    });
    const t = map.tests.find(entry => entry.id === 'test/regex.test.js');
    assert.deepEqual(t.spawns, ['lib/a.js'], '只记裸 exec 的入口；正则 exec 的 lib/fake.js 不得混进来');
  } finally { cleanup(root); }
});

test('buildMap: 反斜杠转义的字面量路径归一后能归位（lib\\\\x.js → lib/x.js；评审 #4b）', () => {
  const root = tmp();
  try {
    put(root, 'lib/x.js', 'export const x = 1;\n');
    put(root, 'test/win.test.js', "spawnSync(process.execPath, ['lib\\\\x.js']);\n");
    const map = buildMap({
      repoRoot: root, loreDir: join(root, '.lore'),
      config: { codeRoots: ['lib'], map: {}, now: '2026-12-07T00:00:00Z' },
    });
    const t = map.tests.find(entry => entry.id === 'test/win.test.js');
    assert.deepEqual(t.spawns, ['lib/x.js'], '连续斜杠压成一个后必须归位到模块 id');
  } finally { cleanup(root); }
});

test('buildMap: 缓存记录缺 spawns → 按 miss 重算（不冒充「没有子进程入口」）', () => {
  const root = tmp();
  try {
    put(root, 'lib/cli.js', 'export const x = 1;\n');
    put(root, 'test/c.test.js', "import { spawnSync } from 'node:child_process';\nspawnSync(process.execPath, ['lib/cli.js']);\n");
    const cfg = { codeRoots: ['lib'], map: {}, now: '2026-12-07T00:00:00Z' };
    const loreDir = join(root, '.lore');
    const first = buildMap({ repoRoot: root, loreDir, config: cfg });
    assert.deepEqual(first.generated.cache, { hit: 0, miss: 2, corrupt: false }, '源码 + 测试文件都进抽取缓存');
    assert.deepEqual(first.tests[0].spawns, ['lib/cli.js']);

    const cachePath = join(loreDir, 'cache', 'extract.json');
    const raw = JSON.parse(readFileSync(cachePath, 'utf8'));
    assert.equal(raw.version, 5, '缓存版本随地图升到 5');
    delete raw.files['test/c.test.js'].spawns;              // 模拟旧记录：版本对但缺 spawns
    writeFileSync(cachePath, JSON.stringify(raw) + '\n');

    const second = buildMap({ repoRoot: root, loreDir, config: cfg });
    assert.deepEqual(second.generated.cache, { hit: 1, miss: 1, corrupt: false }, '缺 spawns 的测试文件按 miss 重算');
    assert.deepEqual(second.tests[0].spawns, ['lib/cli.js'], '重算后子进程入口必须回来');
    const third = buildMap({ repoRoot: root, loreDir, config: cfg });
    assert.deepEqual(third.generated.cache, { hit: 2, miss: 0, corrupt: false });
  } finally { cleanup(root); }
});

// ---------- S1（t-31）：文档 ↔ 代码边（docs[]） ----------

test('buildMap: docs[] 只收「模块 + 真符号」同段命中的文档；title 取自 docsExtractor；docs 不进抽取缓存', () => {
  const root = tmp();
  try {
    put(root, 'lib/hook.js', 'export function captureHead() { return 1; }\n');
    put(root, 'lib/journal.js', 'export function appendAtom() { return 1; }\n');
    put(root, 'docs/guide.md', '# 指南\n\n改 `lib/hook.js` 时先看 `captureHead`。\n');
    put(root, 'docs/b.md', '# B\n\n`lib/journal.js` 的 `appendAtom`。\n');
    put(root, 'docs/only-mention.md', '`lib/hook.js` 只是被提到。\n');
    put(root, 'docs/fake-symbol.md', '`lib/hook.js` 的 `notARealSymbol` 不存在。\n');
    put(root, 'docs/generic.md', '`v2` / `docs` / `open` 不产生边。\n');
    put(root, 'docs/cross-paragraph.md', '`lib/hook.js`\n\n`captureHead`\n');
    const loreDir = join(root, '.lore');
    const cfg = { codeRoots: ['lib'], map: {}, now: '2026-12-08T00:00:00Z' };
    const map = buildMap({ repoRoot: root, loreDir, config: cfg });
    assert.deepEqual(map.docs.map(d => d.id), ['docs/b.md', 'docs/guide.md'], '只提模块 / 假符号 / 泛词 / 跨段落都不入库');
    const guide = map.docs.find(d => d.id === 'docs/guide.md');
    assert.equal(guide.title, '指南', 'title 取自 docsExtractor（frontmatter title / 首个 H1）');
    assert.deepEqual(guide.modules, ['lib/hook.js']);
    assert.deepEqual(guide.symbols, [{ module: 'lib/hook.js', symbol: 'captureHead' }]);
    assert.equal(guide.truncated, 0);

    // docs 不进 .lore/cache/extract.json（只缓存源码 / 测试文件的抽取）
    const cache = JSON.parse(readFileSync(join(loreDir, 'cache', 'extract.json'), 'utf8'));
    assert.equal('docs' in cache, false);
    assert.deepEqual(Object.keys(cache.files).sort(), ['lib/hook.js', 'lib/journal.js']);

    // 旧缓存（没有 docs 能力的地图版本）→ 按 miss 全量重算，不冒充「docs: []」
    writeFileSync(join(loreDir, 'cache', 'extract.json'),
      JSON.stringify({ version: 4, extractor: 'builtin-4', files: {} }) + '\n');
    const rebuilt = buildMap({ repoRoot: root, loreDir, config: cfg });
    assert.deepEqual(rebuilt.generated.cache, { hit: 0, miss: 2, corrupt: false });
    assert.deepEqual(rebuilt.docs, map.docs, '重算后 docs 边必须照常生成');
  } finally { cleanup(root); }
});

test('buildMap: docs[].symbols 每篇 ≤ 20 条、truncated = 被丢弃的条数（落盘可见，不静默截断）', () => {
  const root = tmp();
  try {
    const names = Array.from({ length: 23 }, (_, i) => 'fn' + String(i).padStart(2, '0'));
    put(root, 'lib/big.js', names.map(name => 'export function ' + name + '() { return 1; }').join('\n') + '\n');
    put(root, 'docs/big.md', '# big\n\n`lib/big.js` ' + names.map(name => '`' + name + '`').join(' ') + '\n');
    const map = buildMap({
      repoRoot: root, loreDir: join(root, '.lore'),
      config: { codeRoots: ['lib'], map: {}, now: '2026-12-08T00:00:00Z' },
    });
    assert.equal(map.docs.length, 1);
    assert.equal(map.docs[0].symbols.length, 20);
    assert.equal(map.docs[0].truncated, 3);
  } finally { cleanup(root); }
});

