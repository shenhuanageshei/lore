// test/symbols.test.js —— t-30 符号反向索引（纯函数）与精确匹配 / 别名 / 命名空间 / 降级。
// 夹具一律建在系统临时目录（mkdtempSync + lore-symbols- 前缀），跑完即删。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { buildMap } from '../lib/map.js';
import {
  assertSymbolMap, buildSymbolIndex, findDefinitions, findRefs, nearestNames, resolveAlias,
} from '../lib/symbols.js';

function tmp() { return mkdtempSync(join(tmpdir(), 'lore-symbols-')); }
function put(root, rel, text) {
  const p = join(root, rel);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, text);
  return p;
}
function cleanup(root) { rmSync(root, { recursive: true, force: true }); }
const baseConfig = (roots = ['lib']) => ({ codeRoots: roots, map: {}, now: '2026-12-04T00:00:00Z' });

function jsFixture() {
  const root = tmp();
  put(root, 'lib/advisor.js', [
    'export function startAdvisor() { return 1; }',
    'export default class Advisor {}',
  ].join('\n') + '\n');
  put(root, 'lib/util.js', 'export function helper() { return 3; }\n');
  put(root, 'lib/mcp.js', [
    "import { startAdvisor as sa } from './advisor.js';",
    "import * as util from './util.js';",
    "import Advisor from './advisor.js';",
    'export function boot() {',
    '  sa();',
    '  util.helper();',
    '  new Advisor();',
    '}',
  ].join('\n') + '\n');
  put(root, 'lib/other.js', [
    "import { startAdvisor as s2 } from './advisor.js';",
    'export function later() { return s2(); }',
  ].join('\n') + '\n');
  return root;
}

test('buildSymbolIndex: 定义 + 全部导入方（别名 / 默认 / 命名空间）+ 调用点', () => {
  const root = jsFixture();
  try {
    const map = buildMap({ repoRoot: root, loreDir: join(root, '.lore'), config: baseConfig() });
    const index = buildSymbolIndex(map);
    const start = index.startAdvisor;
    assert.deepEqual(start.definitions, [{ file: 'lib/advisor.js' }]);
    assert.deepEqual(start.imports, [
      { file: 'lib/mcp.js', localName: 'sa', via: 'named' },
      { file: 'lib/other.js', localName: 's2', via: 'named' },
    ]);
    assert.deepEqual(start.calls, [
      { file: 'lib/mcp.js', localName: 'sa', kind: 'call' },
      { file: 'lib/other.js', localName: 's2', kind: 'call' },
    ]);
    assert.equal(start.degraded, false);

    // 命名空间导入展开：util.helper() → helper 的导入（via namespace）与 method 调用
    assert.deepEqual(index.helper.definitions, [{ file: 'lib/util.js' }]);
    assert.deepEqual(index.helper.imports, [{ file: 'lib/mcp.js', localName: 'util.helper', via: 'namespace' }]);
    assert.deepEqual(index.helper.calls, [{ file: 'lib/mcp.js', localName: 'util.helper', kind: 'method' }]);

    // 默认导入：本地名 Advisor 解析到 lib/advisor.js 的默认导出类
    assert.deepEqual(index.Advisor.definitions, [{ file: 'lib/advisor.js' }]);
    assert.deepEqual(index.Advisor.imports, [{ file: 'lib/mcp.js', localName: 'Advisor', via: 'default' }]);
    assert.deepEqual(index.Advisor.calls, [{ file: 'lib/mcp.js', localName: 'Advisor', kind: 'construct' }]);
  } finally { cleanup(root); }
});

test('findRefs: --type 过滤（import / call / all）；findDefinitions 精确匹配', () => {
  const root = jsFixture();
  try {
    const map = buildMap({ repoRoot: root, loreDir: join(root, '.lore'), config: baseConfig() });
    const index = buildSymbolIndex(map);

    const importsOnly = findRefs(index, 'startAdvisor', { type: 'import' });
    assert.equal(importsOnly.found, true);
    assert.equal(importsOnly.imports.length, 2);
    assert.deepEqual(importsOnly.calls, []);
    assert.equal(importsOnly.total, 2);
    assert.equal(importsOnly.importTotal, 2);
    assert.equal(importsOnly.callTotal, 2);

    const callsOnly = findRefs(index, 'startAdvisor', { type: 'call' });
    assert.deepEqual(callsOnly.imports, []);
    assert.equal(callsOnly.calls.length, 2);
    assert.equal(callsOnly.total, 2);

    const all = findRefs(index, 'startAdvisor');
    assert.deepEqual(all.imports, importsOnly.imports);
    assert.deepEqual(all.calls, callsOnly.calls);
    assert.equal(all.total, 4);

    assert.deepEqual(findDefinitions(index, 'startAdvisor'), [{ file: 'lib/advisor.js' }]);
    assert.throws(() => findRefs(index, 'startAdvisor', { type: 'bogus' }), /unknown type/);
  } finally { cleanup(root); }
});

test('别名精确命中：sa 解析到 startAdvisor（定义 + 导入 + 调用），别名不进符号键、也不当近似候选', () => {
  const root = jsFixture();
  try {
    const map = buildMap({ repoRoot: root, loreDir: join(root, '.lore'), config: baseConfig() });
    const index = buildSymbolIndex(map);

    // 别名表：localName → 规范名；非枚举，不污染符号键（nearestNames / Object.keys 只看规范名）
    assert.deepEqual(resolveAlias(index, 'sa'), { target: 'startAdvisor', conflicts: [] });
    assert.deepEqual(resolveAlias(index, 's2'), { target: 'startAdvisor', conflicts: [] });
    assert.deepEqual(resolveAlias(index, 'util.helper'), { target: 'helper', conflicts: [] });
    assert.equal(resolveAlias(index, 'startAdvisor'), null);
    assert.equal(Object.keys(index).includes('sa'), false);

    // findRefs / findDefinitions 都把别名当命中（不退回近似候选）
    const refs = findRefs(index, 'sa');
    assert.equal(refs.found, true);
    assert.deepEqual(refs.alias, { from: 'sa', to: 'startAdvisor' });
    assert.equal(refs.resolvedName, 'startAdvisor');
    assert.deepEqual(refs.definitions, [{ file: 'lib/advisor.js' }]);
    // 同一符号的多个别名，调用点全部列出，不挑一个。
    assert.deepEqual(refs.calls, [
      { file: 'lib/mcp.js', localName: 'sa', kind: 'call' },
      { file: 'lib/other.js', localName: 's2', kind: 'call' },
    ]);
    assert.deepEqual(findDefinitions(index, 'sa'), [{ file: 'lib/advisor.js' }]);

    // 同一本地名指向两个不同规范名 → 别名有歧义，不自动选边
    const conflictMap = {
      modules: [
        { id: 'lib/a.js', language: 'js', symbols: [{ name: 'a', kind: 'function' }], exports: ['a'], imports: [], calls: [] },
        { id: 'lib/b.js', language: 'js', symbols: [{ name: 'b', kind: 'function' }], exports: ['b'], imports: [], calls: [] },
        { id: 'lib/x.js', language: 'js', symbols: [], exports: [], calls: [],
          imports: [{ from: 'lib/a.js', specifier: 'a', localName: 'x', kind: 'named' }] },
        { id: 'lib/y.js', language: 'js', symbols: [], exports: [], calls: [],
          imports: [{ from: 'lib/b.js', specifier: 'b', localName: 'x', kind: 'named' }] },
      ],
    };
    const conflictIndex = buildSymbolIndex(conflictMap);
    assert.deepEqual(resolveAlias(conflictIndex, 'x'), { target: null, conflicts: ['a', 'b'] });
    const conflict = findRefs(conflictIndex, 'x');
    assert.equal(conflict.found, false);
    assert.deepEqual(conflict.aliasConflicts, ['a', 'b']);
  } finally { cleanup(root); }
});

test('近似名不命中：startAdvisors 没有定义 / 引用，只给「只是相似，不是命中」的候选', () => {
  const root = jsFixture();
  try {
    const map = buildMap({ repoRoot: root, loreDir: join(root, '.lore'), config: baseConfig() });
    const index = buildSymbolIndex(map);
    assert.deepEqual(findDefinitions(index, 'startAdvisors'), []);
    const refs = findRefs(index, 'startAdvisors');
    assert.equal(refs.found, false);
    assert.equal(refs.total, 0);
    const nearest = nearestNames(index, 'startAdvisors', { limit: 3 });
    assert.deepEqual(nearest.map(n => n.name), ['startAdvisor']);
    assert.ok(nearest.every(n => n.name !== 'startAdvisors'));
  } finally { cleanup(root); }
});

test('同名多处定义：全部列出（不挑一个当答案）；无法解析绑定的调用不计数', () => {
  const map = {
    modules: [
      {
        id: 'lib/a.js', language: 'js', exports: ['dup'],
        symbols: [{ name: 'dup', kind: 'function' }], imports: [],
        calls: [{ name: 'ghost', localName: 'ghost', kind: 'call' }],
      },
      {
        id: 'lib/b.js', language: 'js', exports: ['dup'],
        symbols: [{ name: 'dup', kind: 'function' }], imports: [], calls: [],
      },
    ],
  };
  const index = buildSymbolIndex(map);
  assert.deepEqual(findDefinitions(index, 'dup'), [{ file: 'lib/a.js' }, { file: 'lib/b.js' }]);
  assert.equal(findRefs(index, 'dup').found, true);
  assert.equal(index.ghost, undefined, '没有定义 / 导入绑定的调用不进索引');
});

test('降级可见：非 JS/TS 文件只统计导入关系（Python / Go）', () => {
  const root = tmp();
  try {
    put(root, 'tools/advisor.py', 'def pyHelper():\n    return 1\n');
    put(root, 'tools/tool.py', 'from .advisor import pyHelper as h\n\ndef run():\n    return h()\n');
    put(root, 'cmd/main.go', 'package main\n\nfunc Start() {}\n');
    const map = buildMap({ repoRoot: root, loreDir: join(root, '.lore'), config: baseConfig(['tools', 'cmd']) });
    const index = buildSymbolIndex(map);

    const py = index.pyHelper;
    assert.deepEqual(py.definitions, [{ file: 'tools/advisor.py' }]);
    assert.deepEqual(py.imports, [{ file: 'tools/tool.py', localName: 'h', via: 'named' }]);
    assert.deepEqual(py.calls, []);
    assert.equal(py.degraded, true);
    assert.deepEqual(py.degradedFiles, ['tools/tool.py']);
    assert.deepEqual(py.definitionDegradedFiles, ['tools/advisor.py']);

    const go = index.Start;
    assert.deepEqual(go.definitions, [{ file: 'cmd/main.go' }]);
    assert.deepEqual(go.calls, []);
    assert.equal(go.degraded, true);
    assert.deepEqual(go.definitionDegradedFiles, ['cmd/main.go']);
  } finally { cleanup(root); }
});

test('默认导出不猜：只有 map.defaultExport 明确绑定到顶层符号时才归属；旧 map / 匿名默认导出归 null', () => {
  const map = {
    modules: [
      {
        // 抽取期明确：export default class Named {}
        id: 'lib/named.js', language: 'js', exports: ['default', 'Named'], defaultExport: 'Named',
        symbols: [{ name: 'Named', kind: 'class' }], imports: [], calls: [],
      },
      {
        // 只有一个具名导出，但默认导出是匿名表达式 → 抽取期记 null。不许把 onlyNamed 猜成默认导出。
        id: 'lib/anon.js', language: 'js', exports: ['default', 'onlyNamed'], defaultExport: null,
        symbols: [{ name: 'onlyNamed', kind: 'const' }], imports: [], calls: [],
      },
      {
        // 旧 map：没有 defaultExport 字段 → 同样不归属（宁可不归属，不许错归属）
        id: 'lib/legacy.js', language: 'js', exports: ['default', 'legacyNamed'],
        symbols: [{ name: 'legacyNamed', kind: 'const' }], imports: [], calls: [],
      },
      {
        id: 'lib/use.js', language: 'js', exports: [], symbols: [], calls: [],
        imports: [
          { from: 'lib/named.js', specifier: 'default', localName: 'N', kind: 'default' },
          { from: 'lib/anon.js', specifier: 'default', localName: 'A', kind: 'default' },
          { from: 'lib/legacy.js', specifier: 'default', localName: 'L', kind: 'default' },
        ],
      },
    ],
  };
  const index = buildSymbolIndex(map);
  assert.deepEqual(index.Named.imports, [{ file: 'lib/use.js', localName: 'N', via: 'default' }]);
  // 具名符号本身仍存在（它确实是本文件顶层符号），但**不得**被当成默认导出的目标。
  assert.deepEqual(index.onlyNamed.imports, [], '匿名默认导出不得错归给旁边唯一的具名导出');
  assert.deepEqual(index.legacyNamed.imports, [], '旧 map 缺 defaultExport 时不得猜');
  assert.equal(index.N, undefined);
  assert.equal(index.A, undefined);
  assert.equal(index.L, undefined);
});

test('assertSymbolMap: v1 / 缺 symbols·imports·calls 的 map 明确报「旧版本 / 先跑 lore map」', () => {
  assert.throws(() => assertSymbolMap({ version: 1, modules: [] }), /旧版本（v1）/);
  assert.throws(() => assertSymbolMap({ version: 1, modules: [] }), /请先跑 lore map 重新生成/);
  assert.throws(() => assertSymbolMap({ modules: [] }), /旧版本（v\?）/);
  assert.throws(
    () => assertSymbolMap({ version: 2, modules: [{ id: 'lib/a.js', symbols: [], imports: [] }] }),
    /缺少 symbols \/ imports \/ calls 字段.*请先跑 lore map 重新生成/,
  );
  assert.doesNotThrow(() => assertSymbolMap({ version: 2, modules: [] }));
  assert.doesNotThrow(() => assertSymbolMap({ version: 3, modules: [{ id: 'lib/a.js', symbols: [], imports: [], calls: [] }] }));
});
