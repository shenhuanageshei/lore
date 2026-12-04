// test/glossary.test.js —— P3 术语表：读写 / configKeys 生产者 / 候选接线 / fillPlain 批上限与 sourceHash 幂等。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  GLOSSARY_VERSION, GLOSSARY_SCHEMA, DEFAULT_FILL_BATCH_SIZE, MAX_FILL_BATCH_SIZE,
  GATE_SOURCE, readGlossary, writeGlossary, sourceHashFor, extractConfigKeys, listGlossaryPages,
  collectCandidates, gateTermCandidates, readGateTermCandidates,
  parsePlainOutput, fillPlain, sanitizePlainJournalToken, JOURNAL_TOKEN_PLAIN,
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

test('gateTermCandidates: 只取 terminology:term:* 告警词；对象 / 数组两种 warnings 形状都认；其余闸忽略', () => {
  const gates = {
    version: 1,
    pages: {
      'lib/a.js': {
        warnings: {
          'terminology:lib/a.js:term:LLM': { gate: 'terminology', key: 'term:LLM' },
          'structure:lib/a.js:x': { gate: 'structure', key: 'x' },
          'pitfalls:lib/a.js:item:abc': { gate: 'pitfalls', key: 'item:abc' },
        },
      },
      'lib/b.js': {
        warnings: [
          { id: 'terminology:lib/b.js:term:LLM', gate: 'terminology', key: 'term:LLM' },
          { id: 'terminology:lib/b.js:term:ISO', key: 'term:ISO' },              // 缺 gate：按 key 认
          { id: 'terminology:term:Windows', gate: 'terminology' },              // 缺 key：按 id 认（旧手写）
          { id: 'length:lib/b.js:summary', gate: 'length', key: 'summary' },
        ],
      },
      'lib/c.js': { warnings: { 'terminology:lib/c.js:term:ISO': { gate: 'terminology', key: 'term:ISO' } } },
    },
  };
  assert.deepEqual(gateTermCandidates(gates), [
    { term: 'ISO', appearsIn: ['lib/b.js', 'lib/c.js'] },
    { term: 'LLM', appearsIn: ['lib/a.js', 'lib/b.js'] },
    { term: 'Windows', appearsIn: ['lib/b.js'] },
  ]);
  assert.deepEqual(gateTermCandidates({ version: 1, pages: {} }), []);
  assert.deepEqual(gateTermCandidates(null), []);
});

test('collectCandidates: 第四来源 = gates 的 terminology 告警词（单页 / 不在三来源也收；闸门置顶）', () => {
  const dir = tmp();
  try {
    mkdirSync(join(dir, 'wiki', 'component'), { recursive: true });
    mkdirSync(join(dir, '.state'), { recursive: true });
    writeFileSync(join(dir, 'map.json'), JSON.stringify(mapFixture(), null, 2));
    writeFileSync(join(dir, 'config.yml'), 'doctor:\n  capture_rate_min: 5\n');
    page(dir, 'component/doctor.md', '阈值 `capture_rate_min` 控制捕获率。', { module: 'lib/doctor.js' });
    page(dir, 'component/config.md', 'capture_rate_min 默认 5，喂给 doctor。', { module: 'lib/config.js' });
    const gates = {
      version: 1,
      pages: {
        'lib/doctor.js': {
          warnings: {
            // Kubernetes 不在三来源里、页面正文也没有它 → 仍然必须成为候选（只是闸门点名）。
            'terminology:lib/doctor.js:term:Kubernetes': { gate: 'terminology', key: 'term:Kubernetes' },
            'terminology:lib/doctor.js:term:capture_rate_min': { gate: 'terminology', key: 'term:capture_rate_min' },
          },
        },
        'lib/config.js': {
          warnings: {
            'terminology:lib/config.js:term:Kubernetes': { gate: 'terminology', key: 'term:Kubernetes' },
          },
        },
      },
    };
    writeFileSync(join(dir, '.state', 'gates.json'), JSON.stringify(gates), 'utf8');

    const cs = collectCandidates({ loreDir: dir });
    const kubernetes = cs.find(c => c.term === 'Kubernetes');
    assert.ok(kubernetes, JSON.stringify(cs.map(c => c.term)));
    assert.equal(kubernetes.source, GATE_SOURCE);       // 三来源里没有 → 第四个来源 gate
    assert.equal(kubernetes.fromGate, true);
    assert.deepEqual(kubernetes.appearsIn, ['lib/config.js', 'lib/doctor.js']);
    assert.equal(kubernetes.sourceHash, sourceHashFor(kubernetes));

    // 与既有候选（config 来源的 capture_rate_min）重合 → 只打闸门标记：
    // source / appearsIn 保持既有 provenance（sourceHash 不随闸门出现/消失漂移）。
    const upgraded = cs.find(c => c.term === 'capture_rate_min');
    assert.ok(upgraded, JSON.stringify(cs.map(c => c.term)));
    assert.equal(upgraded.source, 'config');
    assert.equal(upgraded.fromGate, true);
    assert.deepEqual(upgraded.appearsIn, ['lib/config.js', 'lib/doctor.js']);

    // 闸门来源置顶（--max 才能一次补齐行话）；其余候选仍按词排序。
    assert.equal(cs[0].term, 'Kubernetes');
    assert.equal(cs[1].term, 'capture_rate_min');
    const others = cs.filter(c => c.source !== GATE_SOURCE).map(c => c.term);
    assert.deepEqual(others, [...others].sort());

    // 注入 gates 对象 / 显式路径 = 默认路径同一结果；显式 null 关闭闸门来源（仍走三来源）。
    assert.deepEqual(collectCandidates({ loreDir: dir, gates }), cs);
    const gatesPath = join(dir, 'injected-gates.json');
    writeFileSync(gatesPath, JSON.stringify(gates), 'utf8');
    assert.deepEqual(collectCandidates({ loreDir: dir, gates: gatesPath }), cs);
    const without = collectCandidates({ loreDir: dir, gates: null });
    assert.equal(without.some(c => c.fromGate), false);
    assert.equal(without.some(c => c.source === GATE_SOURCE), false);
    assert.equal(without.find(c => c.term === 'capture_rate_min').source, 'config');
    // 幂等保证：闸门只加标记，不改既有词的 sourceHash——否则术语进表、lint 清掉告警后，
    // 同一批词会因 hash 变化被重新丢给 AI。
    assert.equal(upgraded.sourceHash, without.find(c => c.term === 'capture_rate_min').sourceHash);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('collectCandidates: 无 gates 文件时行为不变（仍是三来源 + 按词排序）', () => {
  const dir = tmp();
  try {
    mkdirSync(join(dir, 'wiki', 'component'), { recursive: true });
    writeFileSync(join(dir, 'map.json'), JSON.stringify(mapFixture(), null, 2));
    writeFileSync(join(dir, 'config.yml'), 'doctor:\n  capture_rate_min: 5\n');
    page(dir, 'component/doctor.md', '阈值 `capture_rate_min` 控制捕获率。', { module: 'lib/doctor.js' });
    page(dir, 'component/config.md', 'capture_rate_min 默认 5，喂给 doctor。', { module: 'lib/config.js' });

    const cs = collectCandidates({ loreDir: dir });
    assert.equal(cs.some(c => c.fromGate), false);
    assert.equal(cs.some(c => c.source === GATE_SOURCE), false);
    assert.deepEqual(cs.map(c => c.term), [...cs.map(c => c.term)].sort());
    assert.deepEqual(cs, collectCandidates({ loreDir: dir, gates: null }));
    assert.equal(cs.find(c => c.term === 'capture_rate_min').source, 'config');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('collectCandidates: 坏 gates.json / 非法注入值 → 明确抛错（不静默当没有闸门来源）', () => {
  const dir = tmp();
  try {
    writeFileSync(join(dir, 'map.json'), JSON.stringify({ version: 1, modules: [], edges: [], entryPoints: [], tour: [], unresolved: [] }));
    mkdirSync(join(dir, '.state'), { recursive: true });
    writeFileSync(join(dir, '.state', 'gates.json'), '{not json', 'utf8');
    assert.throws(() => collectCandidates({ loreDir: dir }), /gates\.json is not valid JSON/);
    assert.throws(() => readGateTermCandidates({ gates: 42 }), /gates must be/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

function terms(n) {
  return Array.from({ length: n }, (_, i) => {
    const term = 'term' + String(i + 1).padStart(2, '0');
    return { term, appearsIn: ['component/a', 'component/b'], source: 'symbol', sourceHash: sourceHashFor({ term, appearsIn: ['component/a', 'component/b'], source: 'symbol' }) };
  });
}

// 新契约：模型只回一个顶层 JSON 数组（元素 term / plain）。
function fakePlainBackend() {
  return {
    name: 'fake-glossary',
    calls: [],
    async explainTerms({ terms: batch }) {
      this.calls.push(batch.map(t => t.term));
      return { text: JSON.stringify(batch.map(t => ({ term: t.term, plain: t.term + ' 的人话' }))) };
    },
  };
}

test('fillPlain: 默认每批 3（31 个词 → 11 批，3×10 + 1）', async () => {
  const backend = fakePlainBackend();
  const r = await fillPlain({ terms: terms(31), backend });
  assert.equal(DEFAULT_FILL_BATCH_SIZE, 3);
  assert.deepEqual(backend.calls.map(b => b.length), [3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 1]);
  assert.equal(r.batches, 11);
  assert.equal(r.requests, 11);
  assert.equal(r.written, 31);
  assert.equal(r.glossary.terms.length, 31);
  assert.ok(r.glossary.terms.every(t => t.plain && t.plain.endsWith(' 的人话')));
  assert.deepEqual(r.retriedBatches, []);
  assert.deepEqual(r.failedBatches, []);
  assert.deepEqual(r.dropped, []);
  assert.deepEqual(r.skippedTerms, []);
});

test('fillPlain: batchSize 硬上限仍是 30（传 999 → 30 + 30 + 1，规格 §7）', async () => {
  assert.equal(MAX_FILL_BATCH_SIZE, 30);
  const backend = fakePlainBackend();
  const r = await fillPlain({ terms: terms(61), backend, batchSize: 999 });
  assert.deepEqual(backend.calls.map(b => b.length), [30, 30, 1]);
  assert.equal(r.batches, 3);
  assert.equal(r.written, 61);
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

test('fillPlain: 后端漏写某个词 → 该条丢弃并计数（不写进 glossary，也不静默）', async () => {
  const backend = {
    name: 'bad',
    async explainTerms({ terms: batch }) {
      return { text: JSON.stringify([{ term: batch[0].term, plain: '只写一个' }]) };
    },
  };
  const r = await fillPlain({ terms: terms(2), backend });
  assert.equal(r.written, 1);
  assert.deepEqual(r.dropped, [{ term: 'term02', reason: '缺 plain' }]);
  assert.deepEqual(r.skippedTerms, ['term02']);
  assert.deepEqual(r.glossary.terms.map(t => t.term), ['term01'], '没有 plain 的词不写入');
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

test('fillPlain: 61 个词 3 批（batchSize 30）；落盘重读再跑零请求（CLI 幂等路径）', async () => {
  const dir = tmp();
  try {
    const backend = fakePlainBackend();
    const first = await fillPlain({ terms: terms(61), backend, batchSize: 30 });
    assert.deepEqual(backend.calls.map(b => b.length), [30, 30, 1]);   // 每批 ≤ 30
    assert.equal(first.batches, 3);
    assert.equal(first.written, 61);
    writeGlossary(dir, first.glossary);
    const reread = readGlossary(dir);                                  // 落盘 → 重读（CLI 第二次运行看到的就是它）
    const second = await fillPlain({ terms: terms(61), backend, glossary: reread, batchSize: 30 });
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

test('GLOSSARY_SCHEMA: 最小形态 = 顶层数组，元素只要 term / plain（不再包 terms 对象）', () => {
  assert.equal(GLOSSARY_SCHEMA.type, 'array');
  assert.equal(GLOSSARY_SCHEMA.required, undefined);
  assert.deepEqual([...GLOSSARY_SCHEMA.items.required].sort(), ['plain', 'term']);
  assert.deepEqual(Object.keys(GLOSSARY_SCHEMA.items.properties).sort(), ['plain', 'term']);
});

test('parsePlainOutput: 解释文字 / 代码围栏 / 对象包装都能剥离后解析', () => {
  const prose = '好的，下面是术语：\n[{"term":"a","plain":"甲"},{"term":"b","plain":"乙"}]\n希望有帮助。';
  assert.deepEqual([...parsePlainOutput(prose)], [['a', '甲'], ['b', '乙']]);
  const fenced = '\u0060\u0060\u0060json\n[{"term":"c","plain":"丙"}]\n\u0060\u0060\u0060';
  assert.deepEqual([...parsePlainOutput(fenced)], [['c', '丙']]);
  const wrapped = '{"terms":[{"term":"d","plain":"丁"}]}';   // 旧契约形状仍兼容
  assert.deepEqual([...parsePlainOutput(wrapped)], [['d', '丁']]);
  const map = '{"plain":{"e":"戊"}}';
  assert.deepEqual([...parsePlainOutput(map)], [['e', '戊']]);
});

test('fillPlain: 合法顶层数组 → 写入（后端没返回对象包装也走通）', async () => {
  const backend = {
    name: 'array',
    async explainTerms({ terms: batch }) {
      return { text: JSON.stringify(batch.map(t => ({ term: t.term, plain: '人话：' + t.term }))) };
    },
  };
  const r = await fillPlain({ terms: terms(3), backend });
  assert.equal(r.written, 3);
  assert.deepEqual(r.glossary.terms.map(t => t.plain), ['人话：term01', '人话：term02', '人话：term03']);
});

test('fillPlain: 第一次非法 JSON → 用更严格措辞重试一次并成功', async () => {
  const prompts = [];
  const backend = {
    name: 'flaky',
    async explainTerms({ terms: batch, prompt }) {
      prompts.push(prompt);
      if (prompts.length === 1) return { text: '好的，这是结果（但忘了写 JSON）' };
      return { text: JSON.stringify(batch.map(t => ({ term: t.term, plain: t.term + ' 的第二次人话' }))) };
    },
  };
  const r = await fillPlain({ terms: terms(3), backend });
  assert.equal(prompts.length, 2, '失败 → 重试一次');
  assert.match(prompts[1], /上一次的输出不是合法 JSON/);
  assert.equal(r.written, 3);
  assert.deepEqual(r.retriedBatches, [3]);
  assert.deepEqual(r.failedBatches, []);
  assert.equal(r.requests, 2);
  assert.ok(r.glossary.terms.every(t => t.plain.endsWith(' 的第二次人话')));
});

test('fillPlain: 两次都非法 JSON → 跳过该批、逐词报告、不写空词条', async () => {
  const backend = { name: 'broken', async explainTerms() { return { text: 'not json at all' }; } };
  const r = await fillPlain({ terms: terms(3), backend });
  assert.equal(r.written, 0);
  assert.equal(r.failedBatches.length, 1);
  assert.deepEqual(r.failedBatches[0].terms, ['term01', 'term02', 'term03']);
  assert.match(r.failedBatches[0].error, /no parseable JSON/);
  assert.deepEqual(r.skippedTerms, ['term01', 'term02', 'term03']);
  assert.deepEqual(r.dropped, []);
  assert.deepEqual(r.glossary.terms, [], '拿不到人话的词不写入');
  assert.equal(r.requests, 2, '同一批重试一次');
});

test('fillPlain: 一批坏一批好 → 好的写入，坏的整批跳过并列出词', async () => {
  let call = 0;
  const backend = {
    name: 'half',
    async explainTerms({ terms: batch }) {
      call++;
      // 第 1 批（term01..03）两次都坏，第 2 批（term04..06）正常。
      if (batch[0].term === 'term01') return { text: 'broken' };
      return { text: JSON.stringify(batch.map(t => ({ term: t.term, plain: 'ok' }))) };
    },
  };
  const r = await fillPlain({ terms: terms(6), backend });
  assert.equal(call, 3, '坏批重试一次 + 好批一次');
  assert.deepEqual(r.failedBatches.map(b => b.terms), [['term01', 'term02', 'term03']]);
  assert.deepEqual(r.glossary.terms.map(t => t.term), ['term04', 'term05', 'term06']);
  assert.equal(r.written, 3);
  assert.deepEqual(r.skippedTerms, ['term01', 'term02', 'term03']);
});

test('fillPlain: 旧词条刷新失败 → 原样保留旧记录（sourceHash 不前进，下次仍会重试）', async () => {
  const existing = {
    version: 1,
    terms: [{
      term: 'term01', plain: '旧解释', appearsIn: ['component/a'], source: 'symbol',
      sourceHash: 'oldhash', metaphor: null,
    }],
  };
  const backend = { name: 'broken', async explainTerms() { return { text: 'broken' }; } };
  const changed = terms(1);                       // 新 sourceHash ≠ oldhash → 本轮确实要刷新
  const r = await fillPlain({ terms: changed, backend, glossary: existing });
  assert.equal(r.written, 0);
  const kept = r.glossary.terms.find(t => t.term === 'term01');
  assert.equal(kept.plain, '旧解释');
  assert.equal(kept.sourceHash, 'oldhash', '旧记录的 sourceHash 不得被推进（否则下次不再重试）');
  assert.deepEqual(r.failedBatches.map(b => b.terms), [['term01']]);
  assert.deepEqual(r.skippedTerms, []);
});

test('sanitizePlainJournalToken: 只改写令牌字面量（含容错空白），其余文本原样保留', () => {
  const r = sanitizePlainJournalToken('a {{LORE_JOURNAL}} b {{ LORE_JOURNAL }} c');
  assert.equal(r.replaced, 2);
  assert.equal(r.plain, 'a LORE_JOURNAL 令牌 b LORE_JOURNAL 令牌 c');
  assert.equal(sanitizePlainJournalToken('普通文本').replaced, 0);
  const empty = sanitizePlainJournalToken('');
  assert.equal(empty.replaced, 0);
  assert.equal(empty.plain, '');
});

test('fillPlain: prompt 明确禁止 plain 出现字面占位令牌', async () => {
  const prompts = [];
  const backend = {
    name: 'prompt-spy',
    async explainTerms({ terms: batch, prompt }) {
      prompts.push(prompt);
      return { text: JSON.stringify(batch.map(t => ({ term: t.term, plain: '人话' }))) };
    },
  };
  await fillPlain({ terms: terms(1), backend });
  assert.equal(prompts.length, 1);
  assert.match(prompts[0], /\{\{LORE_JOURNAL\}\}/);
  assert.match(prompts[0], /不能出现字面量/);
});

test('fillPlain: plain 出现字面令牌 → 安全改写为「LORE_JOURNAL 令牌」并计数报告', async () => {
  const backend = {
    name: 'token-dirty',
    async explainTerms({ terms: batch }) {
      return { text: JSON.stringify(batch.map(t => ({ term: t.term, plain: '决策史占位令牌 {{LORE_JOURNAL}}，finalize 时展开' }))) };
    },
  };
  const r = await fillPlain({ terms: terms(2), backend });
  assert.equal(r.written, 2);
  assert.deepEqual(r.tokenRewrites.map(x => x.term), ['term01', 'term02']);
  assert.equal(r.tokenRewrites.reduce((n, x) => n + x.count, 0), 2);
  assert.equal(r.tokenRewrites[0].to, JOURNAL_TOKEN_PLAIN);
  for (const t of r.glossary.terms) {
    assert.equal(t.plain.includes('{{LORE_JOURNAL}}'), false, t.plain);
    assert.ok(t.plain.includes('LORE_JOURNAL 令牌'), t.plain);
  }
});

test('writeGlossary: 写入侧最后一道 —— plain 里的字面令牌安全改写后才落盘', () => {
  const dir = tmp();
  try {
    const p = writeGlossary(dir, {
      version: 1,
      terms: [{
        term: 'journal', plain: '决策史占位令牌 {{LORE_JOURNAL}}，finalize 时展开',
        appearsIn: [], source: 'symbol', sourceHash: 'h1', metaphor: null,
      }],
    });
    const raw = readFileSync(p, 'utf8');
    assert.equal(raw.includes('{{LORE_JOURNAL}}'), false);
    const saved = readGlossary(dir);
    assert.equal(saved.terms[0].plain.includes('{{LORE_JOURNAL}}'), false);
    assert.match(saved.terms[0].plain, /LORE_JOURNAL 令牌/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('fillPlain: 既有 glossary.json 已写脏的 plain → 本轮跳过请求仍安全清洗并计数', async () => {
  const existing = {
    version: 1,
    terms: [{
      term: 'term01', plain: '旧解释 {{LORE_JOURNAL}}',
      appearsIn: ['component/a', 'component/b'], source: 'symbol',
      sourceHash: sourceHashFor({ term: 'term01', appearsIn: ['component/a', 'component/b'], source: 'symbol' }),
      metaphor: null,
    }],
  };
  const backend = fakePlainBackend();
  const r = await fillPlain({ terms: terms(1), backend, glossary: existing });
  assert.equal(backend.calls.length, 0, 'sourceHash 未变 → 不重复请求');
  assert.equal(r.written, 0);
  assert.equal(r.skipped, 1);
  assert.deepEqual(r.tokenRewrites.map(x => x.term), ['term01']);
  assert.equal(r.tokenRewrites[0].count, 1);
  assert.equal(r.glossary.terms[0].plain.includes('{{LORE_JOURNAL}}'), false);
  assert.match(r.glossary.terms[0].plain, /LORE_JOURNAL 令牌/);
});

test('fillPlain: 写入前逐条校验 —— 空 plain / 非字符串 / term 不在候选 / 缺 plain 全部丢弃并计数', async () => {
  const backend = {
    name: 'dirty',
    async explainTerms() {
      return { text: JSON.stringify([
        { term: 'term01', plain: '' },
        { term: 'term02', plain: 42 },
        { term: 'term03', plain: '合格' },
        { term: 'ghost', plain: '不该出现' },
      ]) };
    },
  };
  const r = await fillPlain({ terms: terms(3), backend });
  assert.equal(r.written, 1);
  assert.deepEqual(r.glossary.terms.map(t => t.term), ['term03']);
  const byTerm = Object.fromEntries(r.dropped.map(d => [d.term, d.reason]));
  assert.equal(byTerm.term01, 'plain 为空');
  assert.equal(byTerm.term02, 'plain 不是字符串');
  assert.equal(byTerm.ghost, 'term 不在候选里');
  assert.deepEqual(r.skippedTerms, ['term01', 'term02']);
});

