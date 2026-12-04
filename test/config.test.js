// test/config.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseConfigCodeRoots, parseConfigDocsAxis, parseConfigThemeDeep } from '../lib/config.js';

test('parseConfigCodeRoots: single-line list', () => {
  assert.deepEqual(parseConfigCodeRoots('axes:\n  component:\n    code_roots: [lib, site]\n'), ['lib', 'site']);
});

test('parseConfigCodeRoots: dequotes entries with special chars', () => {
  assert.deepEqual(parseConfigCodeRoots("    code_roots: ['a b', m1, \"x\"]\n"), ['a b', 'm1', 'x']);
});

test('parseConfigCodeRoots: empty list', () => {
  assert.deepEqual(parseConfigCodeRoots('    code_roots: []\n'), []);
});

test('parseConfigCodeRoots: missing line yields []', () => {
  assert.deepEqual(parseConfigCodeRoots('axes: {}\n'), []);
});

import { parseConfigThemes } from '../lib/config.js';

test('parseConfigThemes: commented example → []', () => {
  assert.deepEqual(parseConfigThemes('  theme:\n    values: []\n    # - { id: quality, match: [质量, accuracy] }\n'), []);
});

test('parseConfigThemes: uncommented themes (field order independent)', () => {
  const cfg = '  theme:\n    values:\n    - { id: quality, desc: "质量", match: [质量, accuracy, 误报] }\n    - { match: [性能, latency], id: perf }\n';
  assert.deepEqual(parseConfigThemes(cfg), [
    { id: 'quality', match: ['质量', 'accuracy', '误报'] },
    { id: 'perf', match: ['性能', 'latency'] },
  ]);
});

test('parseConfigThemes: ignores flow items (spans, no match)', () => {
  assert.deepEqual(parseConfigThemes('    - { id: f1, spans: [lib] }\n    - { id: x, match: [a] }\n'), [{ id: 'x', match: ['a'] }]);
});

import { parseConfigFlows } from '../lib/config.js';

test('parseConfigFlows: commented example → []', () => {
  assert.deepEqual(parseConfigFlows('  flow:\n    values: []\n    # - { id: article-pipeline, spans: [lib] }\n'), []);
});

test('parseConfigFlows: uncommented flows (field order independent)', () => {
  const cfg = '  flow:\n    values:\n    - { id: pipeline, spans: [m1, m3, shared] }\n    - { spans: [lib], id: dedup }\n';
  assert.deepEqual(parseConfigFlows(cfg), [
    { id: 'pipeline', spans: ['m1', 'm3', 'shared'] },
    { id: 'dedup', spans: ['lib'] },
  ]);
});

test('parseConfigFlows: ignores theme items (match, no spans)', () => {
  assert.deepEqual(parseConfigFlows('    - { id: quality, match: [a] }\n    - { id: f1, spans: [lib] }\n'), [{ id: 'f1', spans: ['lib'] }]);
});

test('parseConfigDocsAxis reads sources + docs_glob', () => {
  const cfg = `axes:\n  docs:\n    sources: [docs, changelog, claude_md_pitfalls]\n    docs_glob: docs/**/*.md\n`;
  const r = parseConfigDocsAxis(cfg);
  assert.deepEqual(r.sources, ['docs', 'changelog', 'claude_md_pitfalls']);
  assert.equal(r.docsGlob, 'docs/**/*.md');
});

test('parseConfigDocsAxis defaults docs_glob when omitted', () => {
  const r = parseConfigDocsAxis(`axes:\n  docs:\n    sources: [docs]\n`);
  assert.deepEqual(r.sources, ['docs']);
  assert.equal(r.docsGlob, 'docs/**/*.md');
});

test('parseConfigDocsAxis returns null when axes.docs absent', () => {
  assert.equal(parseConfigDocsAxis(`axes:\n  component:\n    code_roots: [lib]\n`), null);
});

test('parseConfigDocsAxis dequotes quoted source entries', () => {
  const r = parseConfigDocsAxis(`axes:\n  docs:\n    sources: ['docs', "changelog"]\n`);
  assert.deepEqual(r.sources, ['docs', 'changelog']);
});

test('parseConfigDocsAxis returns null for empty sources list', () => {
  assert.equal(parseConfigDocsAxis(`axes:\n  docs:\n    sources: []\n`), null);
});

test('parseConfigDocsAxis ignores theme.deep sources (docs block scoping)', () => {
  const cfg = `axes:
  theme:
    deep:
      sidecar-config-decryption:
        发现与关联:
          - { id: discovery-association,
              sources: [mal_analyze/sidecar/probe.py,
                        mal_analyze/sidecar/associations.py] }
  docs:
    sources: [docs, changelog, claude_md_pitfalls]
    docs_glob: docs/**/*.md
`;
  const r = parseConfigDocsAxis(cfg);
  assert.deepEqual(r.sources, ['docs', 'changelog', 'claude_md_pitfalls']);
  assert.equal(r.docsGlob, 'docs/**/*.md');
});

test('parseConfigDocsAxis returns null when only theme.deep has sources (no docs block)', () => {
  const cfg = `axes:
  theme:
    deep:
      sidecar-config-decryption:
        发现与关联:
          - { id: discovery-association, sources: [a.py, b.py] }
`;
  assert.equal(parseConfigDocsAxis(cfg), null);
});

import { parseConfigLanguage } from '../lib/config.js';

test('parseConfigLanguage: defaults to English when block is absent', () => {
  assert.deepEqual(parseConfigLanguage('axes:\n  component:\n    code_roots: [lib]\n'), {
    default: 'en',
    available: ['en'],
  });
});

test('parseConfigLanguage: reads default and available languages', () => {
  const cfg = 'language:\n  default: zh\n  available: [zh, en]\n';
  assert.deepEqual(parseConfigLanguage(cfg), {
    default: 'zh',
    available: ['zh', 'en'],
  });
});

test('parseConfigLanguage: dequotes, dedupes, and keeps default available', () => {
  const cfg = 'language:\n  default: "zh"\n  available: [en, zh, en]\n';
  assert.deepEqual(parseConfigLanguage(cfg), {
    default: 'zh',
    available: ['zh', 'en'],
  });
});

test('parseConfigLanguage: invalid default falls back to en', () => {
  const cfg = 'language:\n  default: ???\n  available: []\n';
  assert.deepEqual(parseConfigLanguage(cfg), {
    default: 'en',
    available: ['en'],
  });
});

test('parseConfigLanguage: only reads the language block, not stray default: keys', () => {
  const cfg = 'axes:\n  component:\n    default: en\nlanguage:\n  default: zh\n  available: [zh, en]\n';
  assert.deepEqual(parseConfigLanguage(cfg), { default: 'zh', available: ['zh', 'en'] });
});

test('parseConfigLanguage: tolerates a trailing comment and CRLF on the language: line', () => {
  // init-generated configs put a comment after `language:`; Windows checkouts use CRLF.
  const cfg = 'language:                # wiki language (human home + sidecars)\r\n  default: zh\r\n  available: [zh, en]\r\n';
  assert.deepEqual(parseConfigLanguage(cfg), { default: 'zh', available: ['zh', 'en'] });
});

import { parseConfigDeep } from '../lib/config.js';

test('parseConfigDeep: flat list → {order, groups:[]} (向后兼容)', () => {
  const cfg = 'axes:\n  component:\n    code_roots: [lib]\n    deep:\n      lib: [sync, manifest, fingerprint]\n  flow:\n    values: []\n';
  assert.deepEqual(parseConfigDeep(cfg), { lib: { order: ['sync', 'manifest', 'fingerprint'], groups: [] } });
});

test('parseConfigDeep: 分组 map → order 展平 + groups 保序', () => {
  const cfg = 'axes:\n  component:\n    deep:\n      lib:\n        捕获: [hook, mine, fold]\n        合成: [sync, manifest, fingerprint]\n  theme:\n    values: []\n';
  assert.deepEqual(parseConfigDeep(cfg), {
    lib: {
      order: ['hook', 'mine', 'fold', 'sync', 'manifest', 'fingerprint'],
      groups: [
        { name: '捕获', mods: ['hook', 'mine', 'fold'] },
        { name: '合成', mods: ['sync', 'manifest', 'fingerprint'] },
      ],
    },
  });
});

test('parseConfigDeep: absent deep → {}', () => {
  assert.deepEqual(parseConfigDeep('axes:\n  component:\n    code_roots: [lib]\n'), {});
});

test('parseConfigDeep: 分组停在更浅 key（不漏到同级轴）', () => {
  const cfg = 'axes:\n  component:\n    deep:\n      lib:\n        捕获: [hook]\n  theme:\n    values:\n    - { id: q, match: [a] }\n';
  assert.deepEqual(parseConfigDeep(cfg), { lib: { order: ['hook'], groups: [{ name: '捕获', mods: ['hook'] }] } });
});

test('parseConfigDeep: dequotes + 空组忽略', () => {
  const cfg = '    deep:\n      lib:\n        捕获: ["hook", \'mine\']\n        空组: []\n';
  assert.deepEqual(parseConfigDeep(cfg), { lib: { order: ['hook', 'mine'], groups: [{ name: '捕获', mods: ['hook', 'mine'] }] } });
});

test('parseConfigThemeDeep parses one-line child records preserving groups and order', () => {
  const cfg = `axes:
  theme:
    values:
      - { id: sidecar-config-decryption, desc: d, match: [sidecar] }
    deep:
      sidecar-config-decryption:
        发现与关联:
          - { id: discovery-association, sources: [probe.py, associations.py] }
        执行与传播:
          - { id: crypto-execution, sources: [executor.py] }
          - { id: canonical-propagation, sources: [finalize.py] }
`;
  const r = parseConfigThemeDeep(cfg);
  assert.deepEqual(r.parents, ['sidecar-config-decryption']);
  assert.deepEqual(r.children, [
    { parent: 'sidecar-config-decryption', id: 'discovery-association', group: '发现与关联', sources: ['probe.py', 'associations.py'] },
    { parent: 'sidecar-config-decryption', id: 'crypto-execution', group: '执行与传播', sources: ['executor.py'] },
    { parent: 'sidecar-config-decryption', id: 'canonical-propagation', group: '执行与传播', sources: ['finalize.py'] },
  ]);
});

test('parseConfigThemeDeep tolerates multi-line child records', () => {
  const cfg = `axes:
  theme:
    deep:
      parent-1:
        g1:
          - { id: c1,
              sources: [a.py,
                        b.py] }
`;
  const r = parseConfigThemeDeep(cfg);
  assert.deepEqual(r.children, [{ parent: 'parent-1', id: 'c1', group: 'g1', sources: ['a.py', 'b.py'] }]);
});

test('parseConfigThemeDeep multiple parents stay isolated', () => {
  const cfg = `axes:
  theme:
    deep:
      p1:
        组1:
          - { id: c1, sources: [a.py] }
      p2:
        组A:
          - { id: c2, sources: [b.py] }
`;
  const r = parseConfigThemeDeep(cfg);
  assert.deepEqual(r.parents, ['p1', 'p2']);
  assert.deepEqual(r.children, [
    { parent: 'p1', id: 'c1', group: '组1', sources: ['a.py'] },
    { parent: 'p2', id: 'c2', group: '组A', sources: ['b.py'] },
  ]);
});

test('parseConfigThemeDeep returns empty when no theme.deep block', () => {
  assert.deepEqual(parseConfigThemeDeep('axes:\n  theme:\n    values: []\n'), { parents: [], children: [] });
  assert.deepEqual(parseConfigThemeDeep(''), { parents: [], children: [] });
});

import { DEFAULT_MAP_LAYER_NAMES, parseConfigMap } from '../lib/config.js';

test('parseConfigMap: 缺 map: 块 → 默认层名 / 空入口 / 空抽取器（不改变既有配置解析）', () => {
  const cfg = 'axes:\n  component:\n    code_roots: [lib]\n';
  assert.deepEqual(parseConfigMap(cfg), {
    layers: { entry: '入口层', middle: '编排层', foundation: '基础层', assign: {} },
    entry: [],
    extractors: {},
  });
  assert.deepEqual(DEFAULT_MAP_LAYER_NAMES, { entry: '入口层', middle: '编排层', foundation: '基础层' });
  assert.deepEqual(parseConfigMap(''), parseConfigMap('axes: {}\n'));
});

test('parseConfigMap: layers 命名 / 归属覆盖 / entry / extractors 全解析', () => {
  const cfg = [
    'map:',
    '  layers:',
    '    entry: 入口',
    '    middle: 编排',
    '    foundation: 基础',
    '    assign:',
    '      lib/journal.js: foundation',
    '      lib/cli.js: entry',
    '  entry: [lib/cli.js, server.js]',
    '  extractors:',
    '    ./ext/custom.js: [.xyz, .abc]',
    '    ./ext/plain.js: []',
  ].join('\n') + '\n';
  const r = parseConfigMap(cfg);
  assert.equal(r.layers.entry, '入口');
  assert.equal(r.layers.middle, '编排');
  assert.equal(r.layers.foundation, '基础');
  assert.deepEqual(r.layers.assign, { 'lib/journal.js': 'foundation', 'lib/cli.js': 'entry' });
  assert.deepEqual(r.entry, ['lib/cli.js', 'server.js']);
  assert.deepEqual(r.extractors, { './ext/custom.js': ['.xyz', '.abc'], './ext/plain.js': [] });
});

test('parseConfigMap: 序列项与 key 同缩进也归给前一个 key（合法 YAML，2026-12-04 P1 评审）', () => {
  const cfg = [
    'map:',
    '  entry:',
    '  - lib/cli.js',
    '  - server.js',
    '  extractors:',
    '  - ./ext/custom.js',
    '  layers:',
    '    entry: 入口',
  ].join('\n') + '\n';
  const r = parseConfigMap(cfg);
  assert.deepEqual(r.entry, ['lib/cli.js', 'server.js']);
  assert.deepEqual(r.extractors, { './ext/custom.js': [] });
  assert.equal(r.layers.entry, '入口');
});

test('parseConfigMap: 无法识别的直接子行抛错并带行号（不静默跳过）', () => {
  assert.throws(() => parseConfigMap('map:\n  entry: [lib/cli.js]\n  bogus: nope\n'), /config\.yml:3/);
  assert.throws(() => parseConfigMap('map:\n  entry: [lib/cli.js]\n  bogus: nope\n'), /bogus: nope/);
  // layers 块内的未知子行同样报错（行号 4）
  assert.throws(() => parseConfigMap('map:\n  layers:\n    entry: 入口\n    mystery: 1\n'), /config\.yml:4/);
  // entry 块内的非序列行同样报错（行号 4）
  assert.throws(() => parseConfigMap('map:\n  entry:\n    - a.js\n    oops\n'), /config\.yml:4/);
});

test('parseConfigMap: 块列表形 entry、注释行、CRLF 都容忍；块外配置照旧可解析', () => {
  const cfg = 'map:   # 地图配置\r\n  entry:\r\n    - lib/cli.js\r\n    - server.js\r\n  # 注释行不算配置\r\naxes:\r\n  component:\r\n    code_roots: [lib]\r\n    deep:\r\n      lib: [hook]\r\n';
  const r = parseConfigMap(cfg);
  assert.deepEqual(r.entry, ['lib/cli.js', 'server.js']);
  assert.deepEqual(r.layers.assign, {});
  // 既有解析行为一行不动（同一份文本）
  assert.deepEqual(parseConfigCodeRoots(cfg), ['lib']);
  assert.deepEqual(parseConfigDeep(cfg), { lib: { order: ['hook'], groups: [] } });
});

test('parseConfigMap: map: 块之外的同名键不劫持解析（单块作用域）', () => {
  const cfg = 'axes:\n  map:\n    entry: [should-not-leak.js]\nmap:\n  entry: [lib/cli.js]\n';
  assert.deepEqual(parseConfigMap(cfg).entry, ['lib/cli.js']);
});

