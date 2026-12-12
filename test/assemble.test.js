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

test('04 节: 它用谁 / 谁用它 / 它用到的外部包 三行分开；外部包为空时整行不出现', () => {
  const map = fixtureMap();
  // lib/a.js：依赖内部模块 lib/b.js，同时 import 外部包 fs；谁用它只有模块 lib/c.js。
  map.modules = [
    { id: 'lib/a.js', sources: ['lib/a.js'], external: ['fs'], layer: 0, layerName: '入口层', depth: 0, fanIn: 1, fanOut: 1, upstream: ['lib/c.js'], downstream: ['lib/b.js'], entryScore: 0, reasons: [] },
    { id: 'lib/b.js', sources: ['lib/b.js'], external: [], layer: 2, layerName: '基础层', depth: 1, fanIn: 1, fanOut: 0, upstream: ['lib/a.js'], downstream: [], entryScore: 0, reasons: [] },
    { id: 'lib/c.js', sources: ['lib/c.js'], external: [], layer: 0, layerName: '入口层', depth: 0, fanIn: 0, fanOut: 1, upstream: [], downstream: ['lib/a.js'], entryScore: 0, reasons: [] },
  ];
  const md = assemblePage({ page: { id: 'lib/a.js' }, map, write: fixtureWrite() });
  const sec04 = md.slice(md.indexOf('## 04 '), md.indexOf('## 05 '));
  assert.match(sec04, /\| 它用谁 \| \x60lib\/b\.js\x60 \| 本模块 import 的模块/);
  assert.match(sec04, /\| 谁用它 \| \x60lib\/c\.js\x60 \| 依赖本模块的模块/);
  assert.match(sec04, /\| 它用到的外部包 \| \x60fs\x60 \|/);
  assert.equal(sec04.includes('同一层'), false, '04 节的关系表就是这三行');
  // 外部包绝不列进「谁用它」
  const usedByRow = sec04.split('\n').find(line => line.startsWith('| 谁用它 |'));
  assert.ok(usedByRow, usedByRow);
  assert.equal(usedByRow.includes('fs'), false, '外部包不得出现在「谁用它」行');

  // 没有外部包的模块：该行整行不出现（不写空壳）
  const b = assemblePage({ page: { id: 'lib/b.js' }, map, write: fixtureWrite({ page: 'lib/b.js' }) });
  const sec04b = b.slice(b.indexOf('## 04 '), b.indexOf('## 05 '));
  assert.equal(sec04b.includes('它用到的外部包'), false);
  assert.match(sec04b, /\| 谁用它 \| \x60lib\/a\.js\x60 \|/);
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

// t-71 打磨批：手改 / 旧地图可能缺 tour[].why。缺了就只写「第 N 步」——不渲染成
// 「第 N 步（undefined）」，也不拿别的字段冒充路线说明（"缺失也不冒充"）。
test('04 节: 路线 why 缺失 / 空白时不渲染「第 N 步（undefined）」', () => {
  const cases = [
    [{ step: 1, module: 'lib/a.js' }, '第 1 步'],                    // 字段缺失
    [{ step: 1, module: 'lib/a.js', why: '' }, '第 1 步'],           // 空串
    [{ step: 1, module: 'lib/a.js', why: '   ' }, '第 1 步'],        // 纯空白
    [{ step: 1, module: 'lib/a.js', why: '入口层 · 从这里顺着依赖读' }, '第 1 步（入口层 · 从这里顺着依赖读）'],
  ];
  for (const [step, expected] of cases) {
    const map = fixtureMap();
    map.tour = [step];
    const md = assemblePage({ page: { id: 'lib/a.js' }, map, write: fixtureWrite() });
    const sec04 = md.slice(md.indexOf('## 04 '), md.indexOf('## 05 '));
    assert.match(sec04, new RegExp('- 路线：' + expected.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$', 'm'));
    assert.equal(sec04.includes('undefined'), false, '缺 why 时不得渲染 undefined');
    if (expected === '第 1 步') assert.equal(sec04.includes('第 1 步（'), false, '没有 why 时不带括号');
  }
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

// ---------- t-70（计划 §7.31）：05 节「入口与约定」不再是三行占位 ----------
// 这一批只做确定性拼装：exports / defaultExport / symbols / entryScore+reasons / external 全部来自
// 地图里已有的字段（零 AI、零新增抽取）。四条验收各有用例：
//   ① 排序稳定 + 截断带真实总数；② 空 exports → 明确写「无对外出口（模块靠副作用工作）」；
//   ③ 无 entryScore → 该行不出现（绝不写 null）；④ 未解析引用仍逐条列出。
function sparseMap(moduleOverrides = {}, extra = {}) {
  const base = {
    id: 'lib/a.js', sources: ['lib/a.js'], extracted: true, language: 'js',
    layer: 0, layerName: '入口层', depth: 0, fanIn: 0, fanOut: 1,
    upstream: [], downstream: [],
  };
  return {
    version: 5,
    modules: [{ ...base, ...moduleOverrides }],
    edges: [],
    entryPoints: [],
    tour: [],
    unresolved: [],
    ...extra,
  };
}

// 05 节的正文（下一节标题之前）。默认夹具带 pitfalls，所以 06 一定在。
function section05(md) {
  const start = md.indexOf('## 05 ');
  assert.ok(start >= 0, '页面必须有 05 节');
  const next = md.indexOf('\n## 06 ', start);
  return md.slice(start, next < 0 ? md.length : next);
}

function assemble05(moduleOverrides, extra) {
  return section05(assemblePage({
    page: { id: 'lib/a.js' },
    map: sparseMap(moduleOverrides, extra),
    write: fixtureWrite(),
  }));
}

test('05 节：对外出口稳定排序、最多 12 个、截断写真实总数（19 → 12 + 共 19 个）', () => {
  // 输入顺序故意打乱：排序必须与输入顺序无关（稳定 = 同一集合永远同一输出）。
  const names = Array.from({ length: 19 }, (_, i) => 'exp' + String(i).padStart(2, '0'));
  const shuffled = [...names].reverse();
  const lineOf = (sec) => sec.split('\n').find(line => line.startsWith('- 对外出口：'));
  const line = lineOf(assemble05({ exports: shuffled }));
  assert.equal(line, lineOf(assemble05({ exports: names })), '排序稳定：同一集合、不同输入顺序 → 逐字相同的一行');
  const listed = [...line.matchAll(/\x60([^\x60]+)\x60/g)].map(m => m[1]);
  assert.deepEqual(listed, names.slice(0, 12), '按字符码点升序取前 12 个');
  assert.equal(line.includes('\x60exp12\x60'), false, '第 13 个起不进正文');
  assert.match(line, /…共 19 个/, '截断必须报真实总数');
  assert.match(line, /已列前 12 个/, '截断必须说明只列了多少');
  // 整页确定性：同一份输入两次组装逐字节相同
  const md1 = assemblePage({ page: { id: 'lib/a.js' }, map: sparseMap({ exports: shuffled }), write: fixtureWrite() });
  const md2 = assemblePage({ page: { id: 'lib/a.js' }, map: sparseMap({ exports: shuffled }), write: fixtureWrite() });
  assert.equal(md1, md2);
});

test('05 节：exports 为空 → 明确写「无对外出口（模块靠副作用工作）」，不留空白', () => {
  const sec = assemble05({ exports: [] });
  assert.match(sec, /- 对外出口：无对外出口（模块靠副作用工作）/);
  // 没有默认导出时不写默认导出行（不编造、不占位）
  assert.equal(sec.includes('- 默认导出：'), false);
});

test('05 节：旧地图（没有 exports 字段）如实说地图太旧，不冒充「无对外出口」', () => {
  const sec = assemble05({});
  assert.match(sec, /- 对外出口：地图里没有 exports 字段/);
  assert.equal(sec.includes('无对外出口'), false);
});

test('05 节：无 entryScore → 整行不出现（绝不写 null）', () => {
  const sec = assemble05({ exports: ['run'], reasons: ['根级'] });
  assert.equal(sec.includes('入口分'), false, '没有 entryScore 就不出现入口分行');
  assert.equal(sec.includes('null'), false, '绝不把 null 写进页面');
});

test('05 节：entryScore 有值 → 分数 + 理由（最多 5 条，超出报总数）', () => {
  const sec = assemble05({ exports: ['run'], entryScore: 7, reasons: ['a', 'b', 'c', 'd', 'e', 'f', 'g'] });
  assert.match(sec, /- 入口分：7（a；b；c；d；e…共 7 条（已列前 5 条））/);
  const zero = assemble05({ exports: ['run'], entryScore: 0, reasons: [] });
  assert.match(zero, /- 入口分：0（不是入口点）/);
});

test('05 节：符号规模按 kind 分组计数（函数 · 常量 · 类），总数兜底', () => {
  const symbols = [
    ...Array.from({ length: 33 }, (_, i) => ({ name: 'f' + i, kind: 'function' })),
    ...Array.from({ length: 9 }, (_, i) => ({ name: 'C' + i, kind: 'const' })),
    ...Array.from({ length: 3 }, (_, i) => ({ name: 'K' + i, kind: 'class' })),
  ];
  const sec = assemble05({ exports: ['run'], symbols });
  assert.match(sec, /- 符号规模：函数 33 · 常量 9 · 类 3 · 共 45 个符号/);
  // 未登记的 kind 原样输出（不吞、不猜），登记项在前、其余按名字升序（确定性）
  const odd = assemble05({ exports: ['run'], symbols: [{ name: 'x', kind: 'let' }, { name: 'y', kind: 'typedef' }] });
  assert.match(odd, /- 符号规模：变量 1 · typedef 1 · 共 2 个符号/);
});

test('05 节：外部依赖最多 10 个（超出报总数）；defaultExport 单独一行', () => {
  const external = Array.from({ length: 12 }, (_, i) => 'pkg' + String(i).padStart(2, '0')).reverse();
  const sec = assemble05({ exports: ['run'], defaultExport: 'main', external });
  const line = sec.split('\n').find(l => l.startsWith('- 外部依赖：'));
  const listed = [...line.matchAll(/\x60([^\x60]+)\x60/g)].map(m => m[1]);
  assert.deepEqual(listed, Array.from({ length: 10 }, (_, i) => 'pkg' + String(i).padStart(2, '0')));
  assert.match(line, /…共 12 个（已列前 10 个）/);
  assert.match(sec, /\n- 默认导出：\x60main\x60\n/);
  // 外部依赖字段在但为空 → 写「无」；字段缺失时整行不出现（不冒充「没有」）
  assert.match(assemble05({ exports: ['run'], external: [] }), /- 外部依赖：无/);
  assert.equal(assemble05({ exports: ['run'] }).includes('外部依赖'), false);
});

test('05 节：未解析引用仍逐条列出（只列本模块的，不静默丢弃）', () => {
  const sec = assemble05({ exports: ['run'] }, {
    unresolved: [
      { file: 'lib/a.js', specifier: './gone.js', reason: '找不到对应文件' },
      { file: 'lib/a.js', specifier: 'pkg-nope', reason: '不是内置包' },
      { file: 'lib/b.js', specifier: './also-gone.js', reason: '找不到对应文件' },
    ],
  });
  assert.match(sec, /- 未解析的引用（逐条列出，不静默丢弃）：/);
  assert.match(sec, /\x60lib\/a\.js\x60 ← \x60\.\/gone\.js\x60（找不到对应文件）/);
  assert.match(sec, /\x60lib\/a\.js\x60 ← \x60pkg-nope\x60（不是内置包）/);
  assert.equal(sec.includes('also-gone'), false, '别的模块的未解析引用不进本页');
  const count = sec.split('\n').filter(line => line.startsWith('  - ')).length;
  assert.equal(count, 2, '两条都逐条列出，一条不少');
});

