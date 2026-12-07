// test/docmap.test.js —— t-31 文档 ↔ 代码边：匹配纯函数（模块 / 符号 / 段落 / 归属）与查询模型。
//
// 决策性夹具（计划 §7.7 验收 1/2/2b/3/6）：
//   ① 模块 + 该模块真符号 → 成边    ② 只提模块 → 不成边
//   ③ 泛词（v2 / docs / open）→ 不成边   ④ 假符号 → 不成边
//   ⑤ 同段提 x/y、只有 y 的真符号 → x 不成、y 成
// 另加：多模块归属不串台、跨段落不算、符号在模块之前不算、截断报数（每篇 20 条上限）。
// 全部是纯函数夹具（不建目录、不读盘）：IO 由 lib/map.js / lib/cli.js 负责。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_SYMBOL_EDGES_PER_DOC, attributeEdges, buildDocEdges, docsOf, findModuleMentions,
  findSymbolTokens, matchDocument, splitParagraphs, symbolsOfModule,
} from '../lib/docmap.js';

const MODULES = [
  {
    id: 'lib/x.js',
    symbols: [{ name: 'startX', kind: 'function' }, { name: 'stopX', kind: 'function' }],
    exports: ['startX'],
  },
  {
    id: 'lib/y.js',
    symbols: [{ name: 'doY', kind: 'function' }, { name: 'helperY', kind: 'function' }],
    exports: ['doY'],
  },
  { id: 'server.js', symbols: [{ name: 'boot', kind: 'function' }], exports: ['boot'] },
  { id: 'lib/sub/z.js', symbols: [{ name: 'deepZ', kind: 'function' }], exports: [] },
];
const ids = MODULES.map(module => module.id);
const doc = (id, body, title = id) => ({ id, title, body });

// ---------- 段落 / 模块 / 符号：词法与归属 ----------

test('splitParagraphs: 空行分段（CRLF 同样），空段丢弃', () => {
  assert.deepEqual(splitParagraphs('第一段\n\n第二段\r\n\r\n第三段\n'), ['第一段', '第二段', '第三段']);
  assert.deepEqual(splitParagraphs(''), []);
  assert.deepEqual(splitParagraphs('   \n\n  \n'), []);
});

test('findModuleMentions: 任意仓库相对 js 路径词元（根级 / 嵌套 / ./ 前缀），词元语义不是子串语义', () => {
  assert.deepEqual(findModuleMentions('见 `./lib/x.js` 与 server.js', ids).map(m => m.id), ['lib/x.js', 'server.js']);
  assert.deepEqual(findModuleMentions('`lib/sub/z.js` 是嵌套模块', ids).map(m => m.id), ['lib/sub/z.js']);
  // 不在 map.modules 里的路径（泛词 / 目录 / 别的仓文件）天然被过滤掉
  assert.deepEqual(findModuleMentions('`v2` `docs` `open` `docs/open.md` `lib/nope.js`', ids), []);
  // token 语义：foo/lib/x.js 是一个更长的路径词元，不是「lib/x.js 的提及」
  assert.deepEqual(findModuleMentions('前缀 foo/lib/x.js 不算提及', ids), []);
  // 提及位置按出现顺序，供归属判定使用
  const mentions = findModuleMentions('先 lib/y.js 再 lib/x.js', ids);
  assert.deepEqual(mentions.map(m => m.id), ['lib/y.js', 'lib/x.js']);
  assert.ok(mentions[0].index < mentions[1].index);
});

test('findSymbolTokens: 只取单反引号标识符词元；fn() 归一成 fn；路径 / 带空格 / 中文词不算符号', () => {
  const tokens = findSymbolTokens('先 `startX()` 再 `doY`，`a b` 不是标识符，`lib/x.js` 是路径，`中文词` 也不是。');
  assert.deepEqual(tokens.map(t => t.symbol), ['startX', 'doY']);
  // 围栏本身的三反引号不会配成词元
  assert.deepEqual(findSymbolTokens('```js\nconst a = 1;\n```'), []);
});

test('symbolsOfModule: symbols[].name ∪ exports[]（真实存在即可），去重', () => {
  const names = symbolsOfModule({ symbols: [{ name: 'a', kind: 'function' }], exports: ['a', 'b'] });
  assert.deepEqual([...names].sort(), ['a', 'b']);
  assert.equal(symbolsOfModule({}).size, 0);
  assert.equal(symbolsOfModule(null).size, 0);
});

test('attributeEdges: 归属 = 它之前最近的一个模块提及；前面没有提及就不归属（不猜）', () => {
  const sets = new Map(MODULES.map(module => [module.id, symbolsOfModule(module)]));
  assert.deepEqual(
    attributeEdges('`lib/x.js` 的 `startX` 与 `lib/y.js` 的 `doY` 各归各的。', sets),
    [{ module: 'lib/x.js', symbol: 'startX' }, { module: 'lib/y.js', symbol: 'doY' }],
  );
  // 最近的前一个是 y → 只属于 x 的 startX 不成边（不串台、也不猜）
  assert.deepEqual(attributeEdges('`lib/x.js` 与 `lib/y.js` 之后写 `startX`。', sets), []);
  // 符号在任何模块提及之前 → 不归属
  assert.deepEqual(attributeEdges('`startX` 先出现，`lib/x.js` 后出现。', sets), []);
});

// ---------- 五类决定性夹具（验收 1 / 2b） ----------

test('五类夹具：模块+真符号成边；只提模块 / 泛词 / 假符号都不成边', () => {
  const built = buildDocEdges([
    doc('docs/a.md', '改 `lib/x.js` 时先看 `startX`。'),          // ①
    doc('docs/b.md', '`lib/x.js` 只是被提到。'),                          // ②
    doc('docs/c.md', '`v2` / `docs` / `open` 这些泛词不产生边。'), // ③
    doc('docs/d.md', '`lib/x.js` 里的 `missingFn` 不存在。'),     // ④
  ], MODULES);
  assert.deepEqual(built.map(d => d.id), ['docs/a.md'], '只有「模块 + 真符号」那一篇入库');
  assert.deepEqual(built[0].modules, ['lib/x.js']);
  assert.deepEqual(built[0].symbols, [{ module: 'lib/x.js', symbol: 'startX' }]);
  assert.equal(built[0].truncated, 0);
  assert.equal(built[0].title, 'docs/a.md');
});

test('第⑤类夹具：同段提 x/y、只有 y 的真符号 → x 不成边、y 成边（「模块+真符号」的反向证据）', () => {
  const built = buildDocEdges([
    doc('docs/both.md', '同一段里提 `lib/x.js` 与 `lib/y.js`，但只有 `doY` 是真符号。'),
  ], MODULES);
  assert.deepEqual(built.map(d => d.id), ['docs/both.md']);
  assert.deepEqual(built[0].modules, ['lib/y.js']);
  assert.deepEqual(built[0].symbols, [{ module: 'lib/y.js', symbol: 'doY' }]);

  const map = { modules: MODULES, docs: built };
  assert.equal(docsOf(map, 'lib/x.js').direct.length, 0, 'lib/x.js 只是被顺带提及 → 不出现');
  assert.deepEqual(docsOf(map, 'lib/y.js').direct.map(d => d.id), ['docs/both.md']);
});

test('多模块归属：同一篇里的两个模块各拿自己的符号（不串台）', () => {
  const built = buildDocEdges([
    doc('docs/multi.md', '`lib/x.js` 的 `startX` 与 `lib/y.js` 的 `doY` 各归各的。'),
  ], MODULES);
  assert.deepEqual(built[0].symbols, [
    { module: 'lib/x.js', symbol: 'startX' },
    { module: 'lib/y.js', symbol: 'doY' },
  ]);
  assert.deepEqual(built[0].modules, ['lib/x.js', 'lib/y.js']);
});

test('跨段落不算：模块在第 1 段、符号在第 2 段 → 不成边（同现窗口 = 同一段落）', () => {
  const built = buildDocEdges([
    doc('docs/cross.md', '`lib/x.js` 只在这一段。\n\n`startX` 在下一段。'),
  ], MODULES);
  assert.deepEqual(built, []);
});

test('围栏代码块里的反引号词元同样参与符号匹配（不做代码块剥离）', () => {
  const body = ['```js', 'const mod = `lib/x.js`; // `startX`', '```'].join('\n');
  const built = buildDocEdges([doc('docs/fence.md', body)], MODULES);
  assert.deepEqual(built[0].symbols, [{ module: 'lib/x.js', symbol: 'startX' }]);
});

// ---------- 截断（每篇 20 条）与查询模型 ----------

test('matchDocument / buildDocEdges: 每篇最多 20 条符号边，超出记 truncated（不静默截断）', () => {
  const names = Array.from({ length: 25 }, (_, i) => 'sym' + String(i).padStart(2, '0'));
  const bigModule = { id: 'lib/big.js', symbols: names.map(name => ({ name, kind: 'function' })), exports: [] };
  const body = '`lib/big.js` ' + names.map(name => '`' + name + '`').join(' ');
  const built = buildDocEdges([doc('docs/big.md', body)], [bigModule]);
  assert.equal(MAX_SYMBOL_EDGES_PER_DOC, 20);
  assert.equal(built.length, 1);
  assert.equal(built[0].symbols.length, 20);
  assert.equal(built[0].truncated, 5);
  assert.deepEqual(built[0].modules, ['lib/big.js']);

  const map = { modules: [bigModule], docs: built };
  const r = docsOf(map, 'lib/big.js');
  assert.equal(r.direct.length, 1);
  assert.equal(r.direct[0].symbols.length, 20, '截断后的命中符号数按实际入库的边算');
  assert.equal(r.counts.symbols, 20);
  assert.ok(r.notes.some(note => note.includes('超过 20 条') && note.includes('5')), JSON.stringify(r.notes));
});

test('matchDocument: 没有真符号命中时返回 null（文档不入库）；title / id 原样带出', () => {
  const sets = new Map(MODULES.map(module => [module.id, symbolsOfModule(module)]));
  assert.equal(matchDocument(doc('docs/none.md', '`lib/x.js` 只是被提到。'), sets), null);
  assert.equal(matchDocument({ id: '', body: '`lib/x.js` `startX`' }, sets), null);
  const entry = matchDocument(doc('docs/a.md', '`lib/x.js` `startX`', '标题甲'), sets);
  assert.equal(entry.title, '标题甲');
  assert.equal(entry.id, 'docs/a.md');
});

test('buildDocEdges: 按文档 id 升序；docs 只收有符号命中的文档', () => {
  const built = buildDocEdges([
    doc('docs/z.md', '`server.js` 的 `boot`'),
    doc('docs/a.md', '`lib/x.js` 的 `startX`'),
    doc('docs/m.md', '`lib/x.js` 被提到而已'),
  ], MODULES);
  assert.deepEqual(built.map(d => d.id), ['docs/a.md', 'docs/z.md']);
});

test('docsOf: 命中符号数降序 → 文档 id 升序；counts 是总量；只算该模块自己的边', () => {
  const map = {
    modules: MODULES,
    docs: [
      {
        id: 'docs/b.md', title: 'B', modules: ['lib/x.js'], truncated: 0,
        symbols: [{ module: 'lib/x.js', symbol: 'startX' }],
      },
      {
        id: 'docs/a.md', title: 'A', modules: ['lib/x.js'], truncated: 0,
        symbols: [{ module: 'lib/x.js', symbol: 'startX' }, { module: 'lib/x.js', symbol: 'stopX' }],
      },
      {
        id: 'docs/c.md', title: 'C', modules: ['lib/y.js'], truncated: 0,
        symbols: [{ module: 'lib/y.js', symbol: 'doY' }],
      },
      { id: 'docs/d.md', title: 'D', modules: [], symbols: [], truncated: 0 },
    ],
  };
  const r = docsOf(map, 'lib/x.js');
  assert.equal(r.found, true);
  assert.deepEqual(r.direct.map(d => d.id), ['docs/a.md', 'docs/b.md'], '命中多的在前；同分按 id 升序');
  assert.deepEqual(r.direct[0].symbols, ['startX', 'stopX'], '只列该模块自己的符号名，按名排序');
  assert.deepEqual(r.direct[1].symbols, ['startX']);
  assert.equal(r.counts.documents, 2);
  assert.equal(r.counts.symbols, 3);
  assert.deepEqual(r.notes, [], '没有截断文档 → 没有说明');

  const y = docsOf(map, 'lib/y.js');
  assert.deepEqual(y.direct.map(d => d.id), ['docs/c.md']);
  assert.deepEqual(y.direct[0].symbols, ['doY']);

  // 模块不存在：found:false（输出层负责说「没有这个模块」+ 相似候选）
  assert.equal(docsOf(map, 'lib/missing.js').found, false);
  assert.deepEqual(docsOf(map, 'lib/missing.js').direct, []);

  // 旧地图（没有 docs 字段）：纯函数不冒充「查过、没有」——输出层必须自己看 map.docs
  assert.deepEqual(docsOf({ modules: MODULES }, 'lib/x.js').direct, []);
});
