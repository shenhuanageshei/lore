// test/assemble.test.js —— P2 阶段 2：八节组装 / 决策史 token 物化 / 空段省略 / sectionsOf
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  assemblePage, sectionsOf, pageRelFor, pageSlug,
  JOURNAL_START, JOURNAL_END, JOURNAL_PLACEHOLDER,
} from '../lib/assemble.js';

function fixtureMap() {
  return {
    version: 1,
    modules: [
      {
        id: 'lib/a.js', sources: ['lib/a.js'], extracted: true, language: 'js',
        layer: 0, layerName: '入口层', depth: 0, fanIn: 0, fanOut: 1,
        upstream: [], downstream: ['lib/b.js'], entryScore: 4, reasons: [],
      },
      {
        id: 'lib/b.js', sources: ['lib/b.js'], extracted: true, language: 'js',
        layer: 0, layerName: '入口层', depth: 1, fanIn: 1, fanOut: 0,
        upstream: ['lib/a.js'], downstream: [], entryScore: 0, reasons: [],
      },
    ],
    edges: [{ from: 'lib/a.js', to: 'lib/b.js', kind: 'import', evidence: ['import @ lib/a.js'] }],
    entryPoints: [{ module: 'lib/a.js', score: 4, reasons: [] }],
    tour: [{ step: 1, module: 'lib/a.js', why: '入口层 · 从这里顺着依赖读' }],
    unresolved: [{ file: 'lib/a.js', specifier: './missing.js', reason: '找不到对应文件' }],
  };
}

function fixtureWrite(extra = {}) {
  return {
    page: 'lib/a.js',
    summary: '你敲命令时最先跑到这里',
    analogy: { metaphor: '像公司前台', breaksAt: '前台不会替你干活' },
    thirtySeconds: '它只做分发：把每条命令送到对应的实现。',
    pitfalls: ['新命令忘了登记就永远走不到 @ lib/cli.js'],
    writer: { backend: 'fake', requested: null, actual: null, replaced: false },
    at: '2026-12-04T00:00:00.000Z',
    ...extra,
  };
}

function headings(md) {
  return sectionsOf(md).map(s => s.heading);
}

test('assemblePage: frontmatter + 8 numbered sections in fixed order', () => {
  const md = assemblePage({
    page: { id: 'lib/a.js' },
    map: fixtureMap(),
    write: fixtureWrite(),
    glossary: { terms: [{ term: 'cli', plain: '命令入口', appearsIn: ['lib/a.js'] }] },
    journal: '- **旧决策** (abcdef0, 2026-12-01)',
  });
  assert.match(md, /^---\n/);
  assert.match(md, /^title: lib\/a\.js$/m);
  assert.match(md, /^summary: 你敲命令时最先跑到这里$/m);
  assert.match(md, /^module: lib\/a\.js$/m);
  assert.match(md, /^layer: 0$/m);
  assert.match(md, /^layer_name: 入口层$/m);
  assert.match(md, /^tour_step: 1$/m);
  assert.doesNotMatch(md, /^code_sha:/m);                  // code_sha 永远由 finalize 盖（§10）
  assert.doesNotMatch(md, /^(atoms|commits|last_updated):/m);

  const expected = [
    '01 一句话', '02 可以把它想成', '03 30 秒看懂', '04 它在全局里的位置',
    '05 入口与约定', '06 坑与边界', '07 决策史', '08 本页用到的词',
  ];
  assert.deepEqual(headings(md), expected);
  assert.match(md, /## 01 一句话\n\n你敲命令时最先跑到这里/);
  assert.match(md, /## 02 可以把它想成[\s\S]*公司前台[\s\S]*这个比方在哪里不成立：前台不会替你干活/);
  assert.match(md, /## 04 它在全局里的位置[\s\S]*它用谁[\s\S]*lib\/b\.js/);
  assert.match(md, /## 05 入口与约定[\s\S]*未解析的引用[\s\S]*找不到对应文件/);
  assert.match(md, /## 06 坑与边界[\s\S]*- 新命令忘了登记就永远走不到 @ lib\/cli\.js/);
});

test('assemblePage: decision history is materialized via the token/sentinel mechanism', () => {
  const md = assemblePage({
    page: { id: 'lib/a.js' },
    map: fixtureMap(),
    write: fixtureWrite(),
    journal: '- **决策甲** (aaaaaaa, 2026-12-01)\n- **决策乙** (bbbbbbb, 2026-11-01)',
  });
  assert.ok(md.includes(JOURNAL_START));
  assert.ok(md.includes(JOURNAL_END));
  assert.doesNotMatch(md, /\{\{LORE_JOURNAL\}\}/);        // token 已物化
  assert.match(md, /决策甲[\s\S]*决策乙/);
  const start = md.indexOf(JOURNAL_START);
  const end = md.indexOf(JOURNAL_END);
  assert.ok(start >= 0 && end > start);
});

test('assemblePage: missing journal falls back to the existing placeholder (section stays non-empty)', () => {
  const md = assemblePage({ page: { id: 'lib/a.js' }, map: fixtureMap(), write: fixtureWrite() });
  assert.ok(md.includes(JOURNAL_PLACEHOLDER));
  assert.ok(md.includes(JOURNAL_START));
});

test('assemblePage: empty pitfalls / no glossary terms → whole sections omitted (numbering preserved)', () => {
  const md = assemblePage({
    page: { id: 'lib/a.js' },
    map: fixtureMap(),
    write: fixtureWrite({ pitfalls: [] }),
    glossary: { terms: [{ term: 'other', plain: '别的页的词', appearsIn: ['lib/b.js'] }] },
  });
  assert.doesNotMatch(md, /## 06 /);
  assert.doesNotMatch(md, /## 08 /);
  assert.deepEqual(headings(md), ['01 一句话', '02 可以把它想成', '03 30 秒看懂', '04 它在全局里的位置', '05 入口与约定', '07 决策史']);
});

test('assemblePage: glossary terms whose appearsIn includes this page land in 08', () => {
  const md = assemblePage({
    page: { id: 'lib/a.js' },
    map: fixtureMap(),
    write: fixtureWrite(),
    glossary: {
      metaphor: '仓库是账本',
      terms: [
        { term: 'hook', plain: '提交后自动跑的一段脚本', appearsIn: ['lib/a.js'] },
        { term: 'other', plain: '别的页的词', appearsIn: ['lib/b.js'] },
      ],
    },
  });
  assert.match(md, /## 08 本页用到的词/);
  assert.match(md, /hook/);
  assert.match(md, /提交后自动跑的一段脚本/);
  assert.doesNotMatch(md, /别的页的词/);
});

test('assemblePage: unknown module fails loudly (no half page)', () => {
  assert.throws(
    () => assemblePage({ page: { id: 'lib/nope.js' }, map: fixtureMap(), write: fixtureWrite() }),
    /not found in map\.json/,
  );
});

test('assemblePage: invalid write artifact fails loudly', () => {
  assert.throws(() => assemblePage({ page: { id: 'lib/a.js' }, map: fixtureMap(), write: null }), /four-segment/);
  assert.throws(
    () => assemblePage({ page: { id: 'lib/a.js' }, map: fixtureMap(), write: fixtureWrite({ analogy: null }) }),
    /analogy/,
  );
});

test('assemblePage: module not in the tour says so instead of faking a step', () => {
  const md = assemblePage({ page: { id: 'lib/b.js' }, map: fixtureMap(), write: fixtureWrite({ page: 'lib/b.js' }) });
  assert.match(md, /不在路线里/);
  assert.match(md, /下游|它用谁/);
});

test('sectionsOf: output is directly usable as the manifest section index', () => {
  const md = assemblePage({
    page: { id: 'lib/a.js' }, map: fixtureMap(), write: fixtureWrite(),
    glossary: { terms: [{ term: 'cli', plain: '命令入口', appearsIn: ['lib/a.js'] }] },
  });
  const sections = sectionsOf(md);
  assert.equal(sections.length, 8);
  for (const s of sections) {
    assert.equal(typeof s.heading, 'string');
    assert.equal(typeof s.line, 'number');
  }
});

test('pageRelFor: module id → flat component page path (reversible slug, unsafe ids rejected)', () => {
  assert.equal(pageSlug('lib/a.js'), 'lib__a.js');
  assert.equal(pageRelFor('lib/a.js'), 'component/lib__a.js.md');
  assert.equal(pageRelFor('src/pkg/x.py'), 'component/src__pkg__x.py.md');
  assert.throws(() => pageRelFor('../escape'), /unsafe module id/);
  assert.throws(() => pageRelFor('/abs'), /unsafe module id/);
});
