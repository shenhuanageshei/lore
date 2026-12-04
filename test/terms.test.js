// test/terms.test.js —— P1 术语候选（零 AI、确定性）：反引号词 / 跨页重复标识符 / config 键。
// 本期只产候选（不写 glossary.json，那是 P3）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { collectTermCandidates } from '../lib/terms.js';
import { extractConfigKeys } from '../lib/glossary.js';

const pages = pairs => pairs.map(([id, text]) => ({ id, text }));
const byTerm = list => new Map(list.map(c => [c.term, c]));

test('确定性：同一输入两次调用结果完全一致（排序稳定，不依赖时钟 / 文件系统）', () => {
  const input = {
    map: { modules: [{ id: 'lib/journal.js', sources: ['lib/journal.js'] }, { id: 'lib/atom.js', sources: ['lib/atom.js'] }] },
    pages: pages([
      ['component/journal', 'journal 是账本，`captureHead` 负责捕获，runAuto 重写它。'],
      ['component/atom', 'journal 里存原子；`captureHead` 也在 hook 里；runAuto 触发。'],
      ['component/hook', '`captureHead` 与 journal 都在这。'],
    ]),
  };
  const a = collectTermCandidates(input);
  const b = collectTermCandidates(input);
  assert.deepEqual(a, b);
  const terms = a.map(c => c.term);
  assert.deepEqual(terms, terms.slice().sort());   // 稳定排序：按 term 字典序
});

test('反引号词：跨页重复保留且 appearsIn 正确；只在一页出现的不入选', () => {
  const r = collectTermCandidates({
    pages: pages([
      ['component/a', '先看 `captureHead`，再看 `onceOnly`。'],
      ['component/b', '`captureHead` 是入口。'],
      ['component/c', '这里什么都没有。'],
    ]),
  });
  const hit = byTerm(r).get('captureHead');
  assert.ok(hit, JSON.stringify(r));
  assert.equal(hit.source, 'backtick');
  assert.deepEqual(hit.appearsIn, ['component/a', 'component/b']);
  assert.equal(byTerm(r).has('onceOnly'), false, '单页出现的词不是候选');
});

test('滤掉语言关键字 / 路径 / 通用词（含中文通用词）', () => {
  const bad = [
    '`const`', '`function`', '`return`', '`import`', '`self`', '`pub`',
    '`src/lib/a.js`', '`./lib/map.js`', '`README.md`', '`C:/tmp/x`',
    '`file`', '`module`', '`value`', '`the`',
    '`代码`', '`文件`', '`模块`',
  ].join(' ');
  const r = collectTermCandidates({ pages: pages([['component/a', bad], ['component/b', bad]]) });
  assert.deepEqual(r, []);
});

test('标识符：跨页重复的驼峰 / 下划线标识符入选（source=symbol）', () => {
  const r = collectTermCandidates({
    pages: pages([
      ['component/a', 'runAuto 每轮重写；LORE_HOME_STATUS 是哨兵。'],
      ['component/b', 'runAuto 有冷却闸；LORE_HOME_STATUS 只在首轮出现。'],
    ]),
  });
  const m = byTerm(r);
  assert.equal(m.get('runAuto').source, 'symbol');
  assert.deepEqual(m.get('runAuto').appearsIn, ['component/a', 'component/b']);
  assert.equal(m.get('LORE_HOME_STATUS').source, 'symbol');
  assert.equal(m.has('component'), false);   // 纯小写英文单词不算标识符（除非是 map 已知模块名）
});

test('map 里的已知模块名（小写单词）在跨页出现时入选', () => {
  const r = collectTermCandidates({
    map: { modules: [{ id: 'lib/journal.js', sources: ['lib/journal.js'], layerName: '基础层' }] },
    pages: pages([
      ['component/journal', 'journal 是账本。'],
      ['component/atom', 'journal 里存原子。'],
    ]),
  });
  const hit = byTerm(r).get('journal');
  assert.ok(hit, JSON.stringify(r));
  assert.equal(hit.source, 'symbol');
  assert.deepEqual(hit.appearsIn, ['component/atom', 'component/journal']);
});

test('config 键：出现 ≥2 页时入选，source=config（优先级高于反引号）', () => {
  const r = collectTermCandidates({
    configKeys: ['capture_rate_min', 'gap_days_max'],
    pages: pages([
      ['component/doctor', '阈值是 `capture_rate_min`，对应医生检查。'],
      ['component/config', 'capture_rate_min 默认 5；gap_days_max 没人用。'],
    ]),
  });
  const m = byTerm(r);
  assert.equal(m.get('capture_rate_min').source, 'config');
  assert.deepEqual(m.get('capture_rate_min').appearsIn, ['component/config', 'component/doctor']);
  assert.equal(m.has('gap_days_max'), false, '只在一页出现的 config 键不是候选');
});

test('围栏代码块与 frontmatter 里的字面量不参与抽取', () => {
  const text = [
    '---',
    'title: demo',
    '---',
    '',
    '正文里 `真实词` 出现。',
    '',
    '```js',
    'const fakeWord = 1;',
    '```',
  ].join('\n');
  const r = collectTermCandidates({ pages: pages([['component/a', text], ['component/b', text]]) });
  const m = byTerm(r);
  assert.ok(m.has('真实词'));
  assert.equal(m.has('fakeWord'), false, '围栏代码块里的标识符是字面样本');
});

test('只产候选：输出只有 term / appearsIn / source 三个字段；空输入 → []', () => {
  assert.deepEqual(collectTermCandidates({}), []);
  const r = collectTermCandidates({
    pages: pages([['component/a', '`sharedTerm`'], ['component/b', '`sharedTerm`']]),
  });
  assert.deepEqual(Object.keys(r[0]).sort(), ['appearsIn', 'source', 'term']);
});

// P3：configKeys 的真实生产者 —— .lore/config.yml 抽键后传给 collectTermCandidates。
// （生产者住在 lib/glossary.js：术语表是唯一需要它的消费者；terms.js 保持纯函数无 I/O。）

test('configKeys 生产者：extractConfigKeys(config.yml) → 跨页出现时以 source=config 入选', () => {
  const config = ['axes:', '  component:', '    code_roots: [lib]', 'doctor:', '  capture_rate_min: 5'].join('\n');
  const keys = extractConfigKeys(config);
  assert.ok(keys.includes('capture_rate_min'));
  const r = collectTermCandidates({
    configKeys: keys,
    pages: pages([
      ['component/doctor', '阈值 capture_rate_min 控制捕获率。'],
      ['component/config', 'capture_rate_min 默认 5。'],
    ]),
  });
  const hit = r.find(c => c.term === 'capture_rate_min');
  assert.ok(hit, JSON.stringify(r));
  assert.equal(hit.source, 'config');
  assert.deepEqual(hit.appearsIn, ['component/config', 'component/doctor']);
});
