// test/glossary.test.js —— P3 术语表：读写 / configKeys 生产者 / 候选接线 / fillPlain 批上限与 sourceHash 幂等。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  GLOSSARY_VERSION, FILL_PLAIN_BATCH_SIZE,
  readGlossary, writeGlossary, sourceHashFor, extractConfigKeys, listGlossaryPages, collectCandidates, fillPlain,
} from '../lib/glossary.js';

function tmp() { return mkdtempSync(join(tmpdir(), 'lore-glossary-')); }

function page(lore, rel, body, { module = '', summary = '一句话' } = {}) {
  const abs = join(lore, 'wiki', rel);
  mkdirSync(join(abs, '..'), { recursive: true });
  const fm = ['---', 'title: ' + rel, 'summary: ' + summary];
  if (module) fm.push('module: ' + module);
  fm.push('---');
  writeFileSync(abs, fm.join('\n') + '\n' + body);
}

function mapFixture() {
  return {
    version: 1,
    modules: [
      { id: 'lib/doctor.js', sources: ['lib/doctor.js'], layer: 0, layerName: '入口层' },
      { id: 'lib/config.js', sources: ['lib/config.js'], layer: 1, layerName: '编排层' },
    ],
    edges: [], entryPoints: [], tour: [], unresolved: [],
  };
}

test('readGlossary: missing → null；坏结构 → 明确抛错（不静默）', () => {
  const dir = tmp();
  try {
    assert.equal(readGlossary(dir), null);
    writeFileSync(join(dir, 'glossary.json'), '{not json');
    assert.throws(() => readGlossary(dir), /JSON|glossary/i);
    writeFileSync(join(dir, 'glossary.json'), JSON.stringify({ version: 1 }));
    assert.throws(() => readGlossary(dir), /terms/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('writeGlossary: 版本 / 排序 / 每词条六字段 / LF；read 回来逐字一致', () => {
  const dir = tmp();
  try {
    const glossary = {
      version: GLOSSARY_VERSION,
      metaphor: 'journal = 账本',
      terms: [
        { term: 'zeta', plain: '最后', appearsIn: ['component/b'], source: 'symbol', sourceHash: 'h2', metaphor: null },
        { term: 'alpha', plain: '最先', appearsIn: ['component/a'], source: 'config', sourceHash: 'h1', metaphor: null },
      ],
    };
    const p = writeGlossary(dir, glossary);
    assert.equal(p, join(dir, 'glossary.json'));
    const text = readFileSync(p, 'utf8');
    assert.ok(text.endsWith('\n'));
    assert.equal(text.includes('\r'), false);
    const saved = readGlossary(dir);
    assert.deepEqual(saved.terms.map(t => t.term), ['alpha', 'zeta']);
    assert.deepEqual(Object.keys(saved.terms[0]), ['term', 'plain', 'appearsIn', 'source', 'sourceHash', 'metaphor']);
    assert.equal(saved.metaphor, 'journal = 账本');
    assert.equal(saved.version, GLOSSARY_VERSION);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('extractConfigKeys: 从 config.yml 抽真实键（含嵌套），跳过注释 / 序列 / 值', () => {
  const config = [
    'axes:',
    '  component:',
    '    code_roots: [lib, site]',
    '    deep:',
    '      lib: [sync]',
    '# fake_key: should_not_appear',
    '    values:',
    '      - { id: legacy, desc: d, match: [x] }',
    'writer:',
    '  backend: mcode',
    'doctor:',
    '  capture_rate_min: 5   # 百分数',
    '  capture_window_commits: 5',
  ].join('\n');
  const keys = extractConfigKeys(config);
  assert.ok(keys.includes('code_roots'), JSON.stringify(keys));
  assert.ok(keys.includes('capture_rate_min'));
  assert.ok(keys.includes('capture_window_commits'));
  assert.ok(keys.includes('backend'));
  assert.ok(keys.includes('deep'));
  assert.equal(keys.includes('fake_key'), false);
  assert.equal(keys.includes('should_not_appear'), false);
  assert.equal(keys.includes('lib, site'), false);
  assert.equal(keys.includes('5'), false);
  assert.deepEqual(keys, [...keys].sort());
});

test('listGlossaryPages: 页面身份 = frontmatter module；旧页回退到相对路径；HOME/INDEX 不算候选页', () => {
  const dir = tmp();
  try {
    page(dir, 'component/a.md', 'x', { module: 'lib/a.js' });
    page(dir, 'component/legacy.md', 'x');
    page(dir, 'HOME.md', 'x');
    page(dir, 'INDEX.md', 'x');
    const pages = listGlossaryPages(dir);
    assert.deepEqual(pages.map(p => p.id), ['component/legacy', 'lib/a.js']);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('collectCandidates: 把 config 键喂给 terms.collectTermCandidates；结果带确定性 sourceHash', () => {
  const dir = tmp();
  try {
    mkdirSync(join(dir, 'wiki', 'component'), { recursive: true });
    writeFileSync(join(dir, 'map.json'), JSON.stringify(mapFixture(), null, 2));
    writeFileSync(join(dir, 'config.yml'), 'doctor:\n  capture_rate_min: 5\n');
    page(dir, 'component/doctor.md', '阈值 `capture_rate_min` 控制捕获率。', { module: 'lib/doctor.js' });
    page(dir, 'component/config.md', 'capture_rate_min 默认 5，喂给 doctor。', { module: 'lib/config.js' });
    const a = collectCandidates({ loreDir: dir });
    const b = collectCandidates({ loreDir: dir });
    assert.deepEqual(a, b);
    const hit = a.find(c => c.term === 'capture_rate_min');
    assert.ok(hit, JSON.stringify(a));
    assert.equal(hit.source, 'config');
    assert.deepEqual(hit.appearsIn, ['lib/config.js', 'lib/doctor.js']);
    assert.match(hit.sourceHash, /^[0-9a-f]{64}$/);
    assert.equal(hit.sourceHash, sourceHashFor(hit));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

function terms(n) {
  return Array.from({ length: n }, (_, i) => {
    const term = 'term' + String(i + 1).padStart(2, '0');
    return { term, appearsIn: ['component/a', 'component/b'], source: 'symbol', sourceHash: sourceHashFor({ term, appearsIn: ['component/a', 'component/b'], source: 'symbol' }) };
  });
}

function fakePlainBackend() {
  return {
    name: 'fake-glossary',
    calls: [],
    async explainTerms({ terms: batch }) {
      this.calls.push(batch.map(t => t.term));
      const out = { terms: batch.map(t => ({ term: t.term, plain: t.term + ' 的人话' })) };
      return { text: JSON.stringify(out) };
    },
  };
}

test('fillPlain: 每批不超过 30（31 个词 → 2 次调用，30 + 1）', async () => {
  const backend = fakePlainBackend();
  const r = await fillPlain({ terms: terms(31), backend });
  assert.equal(FILL_PLAIN_BATCH_SIZE, 30);
  assert.deepEqual(backend.calls.map(b => b.length), [30, 1]);
  assert.equal(r.batches, 2);
  assert.equal(r.requests, 2);
  assert.equal(r.written, 31);
  assert.equal(r.glossary.terms.length, 31);
  assert.ok(r.glossary.terms.every(t => t.plain && t.plain.endsWith(' 的人话')));
});

test('fillPlain: 同一 sourceHash 二次调用零请求；sourceHash 变 → 只重写那一个', async () => {
  const backend = fakePlainBackend();
  const first = await fillPlain({ terms: terms(3), backend });
  assert.equal(backend.calls.length, 1);
  const second = await fillPlain({ terms: terms(3), backend, glossary: first.glossary });
  assert.equal(backend.calls.length, 1, '同 hash 不重复请求');
  assert.equal(second.written, 0);
  assert.equal(second.skipped, 3);

  const changed = terms(3);
  changed[1] = { ...changed[1], sourceHash: sourceHashFor({ term: changed[1].term, appearsIn: ['component/c'], source: 'symbol' }) };
  const third = await fillPlain({ terms: changed, backend, glossary: second.glossary });
  assert.equal(backend.calls.length, 2);
  assert.equal(third.written, 1);
  assert.equal(third.skipped, 2);
  assert.deepEqual(backend.calls[1], ['term02']);
});

test('fillPlain: 词条结构照规格 §7（六字段）；保留未在候选集里的旧词条', async () => {
  const existing = {
    version: 1,
    metaphor: 'journal = 账本',
    terms: [{
      term: 'old', plain: '旧词', appearsIn: ['component/x'], source: 'symbol',
      sourceHash: 'oldhash', metaphor: '老比喻',
    }],
  };
  const r = await fillPlain({ terms: terms(1), backend: fakePlainBackend(), glossary: existing });
  assert.equal(r.glossary.version, 1);
  assert.equal(r.glossary.metaphor, 'journal = 账本');
  const old = r.glossary.terms.find(t => t.term === 'old');
  assert.ok(old, '旧词条不能因为不在本次候选集就被丢掉');
  const t = r.glossary.terms.find(x => x.term === 'term01');
  assert.deepEqual(Object.keys(t), ['term', 'plain', 'appearsIn', 'source', 'sourceHash', 'metaphor']);
  assert.equal(t.metaphor, null);
  assert.deepEqual(t.appearsIn, ['component/a', 'component/b']);
});

test('fillPlain: 后端漏写某个词 → 明确失败（不静默留下半个术语表）', async () => {
  const backend = {
    name: 'bad',
    async explainTerms({ terms: batch }) {
      return { text: JSON.stringify({ terms: [{ term: batch[0].term, plain: '只写一个' }] }) };
    },
  };
  await assert.rejects(fillPlain({ terms: terms(2), backend }), /missing plain/i);
});

test('fillPlain: 兼容四段后端的 rewriteSegments（dsh 文本兜底同一出口）', async () => {
  const backend = {
    name: 'segments',
    async rewriteSegments({ prompt }) {
      assert.match(prompt, /term01/);
      return { text: JSON.stringify({ terms: [{ term: 'term01', plain: '走文本兜底' }] }) };
    },
  };
  const r = await fillPlain({ terms: terms(1), backend });
  assert.equal(r.glossary.terms[0].plain, '走文本兜底');
});

test('fillPlain: 61 个词 3 批（30 + 30 + 1）；落盘重读再跑零请求（CLI 幂等路径）', async () => {
  const dir = tmp();
  try {
    const backend = fakePlainBackend();
    const first = await fillPlain({ terms: terms(61), backend });
    assert.deepEqual(backend.calls.map(b => b.length), [30, 30, 1]);   // 每批 ≤ 30
    assert.equal(first.batches, 3);
    assert.equal(first.written, 61);
    writeGlossary(dir, first.glossary);
    const reread = readGlossary(dir);                                  // 落盘 → 重读（CLI 第二次运行看到的就是它）
    const second = await fillPlain({ terms: terms(61), backend, glossary: reread });
    assert.equal(backend.calls.length, 3, '同 sourceHash 不重复请求');
    assert.equal(second.written, 0);
    assert.equal(second.skipped, 61);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('sourceHashFor: 只取决于 term / appearsIn（排序）/ source，与调用顺序无关', () => {
  const a = sourceHashFor({ term: 'x', appearsIn: ['b', 'a'], source: 'symbol' });
  const b = sourceHashFor({ term: 'x', appearsIn: ['a', 'b'], source: 'symbol' });
  assert.equal(a, b);
  assert.notEqual(a, sourceHashFor({ term: 'x', appearsIn: ['a', 'b'], source: 'config' }));
});
