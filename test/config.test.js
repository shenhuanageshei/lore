// test/config.test.js —— theme / flow 轴与 language 块已随重设计删除（P4b）；本文件只覆盖保留的解析器。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseConfigCodeRoots, parseConfigDocsAxis, parseConfigDeep, DEFAULT_MAP_LAYER_NAMES, parseConfigMap,
  parseConfigResident, parseConfigResidentRefresh, DEFAULT_RESIDENT_REFRESH,
  parseConfigColdReaderEnforce, DEFAULT_COLD_READER_ENFORCE,
} from '../lib/config.js';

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

// ---------------------------------------------------------------------------
// resident.refresh（2026-12-05 owner 裁决：受管资产默认不在 sync 中刷新）
// ---------------------------------------------------------------------------
test('parseConfigResidentRefresh: 缺 resident 块 → 默认 false（DEFAULT_RESIDENT_REFRESH）', () => {
  assert.equal(DEFAULT_RESIDENT_REFRESH, false);
  assert.equal(parseConfigResidentRefresh('axes:\n  component:\n    code_roots: [lib]\n'), false);
  assert.equal(parseConfigResidentRefresh(''), false);
  assert.equal(parseConfigResidentRefresh(undefined), false);
  assert.equal(parseConfigResidentRefresh('# resident: true\n'), false);   // 纯注释不算配置
});

test('parseConfigResidentRefresh: resident: 块 refresh 两值；注释 / CRLF / 引号都容忍', () => {
  assert.equal(parseConfigResidentRefresh('resident:\n  refresh: true\n'), true);
  assert.equal(parseConfigResidentRefresh('resident:\n  refresh: false\n'), false);
  assert.equal(parseConfigResidentRefresh('resident:   # 受管资产\r\n  # 说明行\r\n  refresh: true\r\n'), true);
  assert.equal(parseConfigResidentRefresh("resident:\n  refresh: 'true'\n"), true);
  assert.equal(parseConfigResidentRefresh('resident:\n  refresh: true   # 行尾注释\n'), true);
});

test('parseConfigResidentRefresh: 旧标量形态（resident: true/false）不含 refresh → 默认 false', () => {
  assert.equal(parseConfigResidentRefresh('resident: true\n'), false);
  assert.equal(parseConfigResidentRefresh('resident: false\n'), false);
  // 既有开关语义不变：resident:false 仍然关掉 resident
  assert.equal(parseConfigResident('resident: false\n'), false);
  assert.equal(parseConfigResident('resident:\n  refresh: true\n'), true);
});

test('parseConfigResidentRefresh: 非法值 / 空值 / 未知子键 / 重复键 一律报错并带行号（不静默）', () => {
  assert.throws(() => parseConfigResidentRefresh('resident:\n  refresh: maybe\n'), /config\.yml:2/);
  assert.throws(() => parseConfigResidentRefresh('resident:\n  refresh: maybe\n'), /invalid resident\.refresh/);
  assert.throws(() => parseConfigResidentRefresh('resident:\n  refresh:\n'), /config\.yml:2/);
  assert.throws(() => parseConfigResidentRefresh('resident:\n  refresh: 1\n'), /config\.yml:2/);
  assert.throws(() => parseConfigResidentRefresh('resident:\n  refresh: yes\n'), /invalid resident\.refresh/);
  assert.throws(() => parseConfigResidentRefresh('resident:\n  bogus: true\n'), /config\.yml:2/);
  assert.throws(() => parseConfigResidentRefresh('resident:\n  refresh: true\n  refresh: false\n'), /duplicate/);
  // 块内更深一层的未知行也不静默
  assert.throws(() => parseConfigResidentRefresh('resident:\n  refresh: true\n    nested: 1\n'), /config\.yml:3/);
  // 错误行号按真实位置
  assert.throws(() => parseConfigResidentRefresh('axes: {}\nresident:\n  refresh: nope\n'), /config\.yml:3/);
});

test('parseConfigResidentRefresh: 只认缩进最小的 resident:（其他同名块不劫持）', () => {
  const cfg = 'axes:\n  resident:\n    refresh: true\nresident:\n  refresh: false\n';
  assert.equal(parseConfigResidentRefresh(cfg), false);
});

// ---------- coldReader.enforce（规格 §9「首版只报 warn、不阻断」的档位开关） ----------

test('parseConfigColdReaderEnforce: 缺 coldReader 块 → 默认 false', () => {
  assert.equal(DEFAULT_COLD_READER_ENFORCE, false);
  assert.equal(parseConfigColdReaderEnforce('axes:\n  component:\n    code_roots: [lib]\n'), false);
  assert.equal(parseConfigColdReaderEnforce(''), false);
  assert.equal(parseConfigColdReaderEnforce(undefined), false);
  assert.equal(parseConfigColdReaderEnforce('# coldReader:\n#   enforce: true\n'), false);   // 纯注释不算配置
  assert.equal(parseConfigColdReaderEnforce('coldReader:\n'), false);                        // 空块 = 不覆盖默认
});

test('parseConfigColdReaderEnforce: 块内 enforce 两值；注释 / CRLF / 引号都容忍', () => {
  assert.equal(parseConfigColdReaderEnforce('coldReader:\n  enforce: true\n'), true);
  assert.equal(parseConfigColdReaderEnforce('coldReader:\n  enforce: false\n'), false);
  assert.equal(parseConfigColdReaderEnforce('coldReader:   # 档位\r\n  # 说明行\r\n  enforce: true\r\n'), true);
  assert.equal(parseConfigColdReaderEnforce("coldReader:\n  enforce: 'true'\n"), true);
  assert.equal(parseConfigColdReaderEnforce('coldReader:\n  enforce: true   # 行尾注释\n'), true);
});

test('parseConfigColdReaderEnforce: 非法值 / 空值 / 未知子键 / 非块形态 / 重复键 一律报错并带行号', () => {
  assert.throws(() => parseConfigColdReaderEnforce('coldReader:\n  enforce: maybe\n'), /config\.yml:2/);
  assert.throws(() => parseConfigColdReaderEnforce('coldReader:\n  enforce: maybe\n'), /invalid coldReader\.enforce/);
  assert.throws(() => parseConfigColdReaderEnforce('coldReader:\n  enforce:\n'), /config\.yml:2/);
  assert.throws(() => parseConfigColdReaderEnforce('coldReader:\n  enforce: 1\n'), /config\.yml:2/);
  assert.throws(() => parseConfigColdReaderEnforce('coldReader:\n  enforce: yes\n'), /invalid coldReader\.enforce/);
  assert.throws(() => parseConfigColdReaderEnforce('coldReader:\n  bogus: true\n'), /config\.yml:2/);
  assert.throws(() => parseConfigColdReaderEnforce('coldReader:\n  enforce: true\n  enforce: false\n'), /duplicate/);
  assert.throws(() => parseConfigColdReaderEnforce('coldReader:\n  enforce: true\n    nested: 1\n'), /config\.yml:3/);
  assert.throws(() => parseConfigColdReaderEnforce('coldReader: true\n'), /must be a block/);
  assert.throws(() => parseConfigColdReaderEnforce('coldReader: { enforce: true }\n'), /must be a block/);
  assert.throws(() => parseConfigColdReaderEnforce('axes: {}\ncoldReader:\n  enforce: nope\n'), /config\.yml:3/);
});

test('parseConfigColdReaderEnforce: 只认缩进最小的 coldReader:（其他同名块不劫持）', () => {
  const cfg = 'axes:\n  coldReader:\n    enforce: true\ncoldReader:\n  enforce: false\n';
  assert.equal(parseConfigColdReaderEnforce(cfg), false);
});