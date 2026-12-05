// test/coldreader.test.js —— P3 冷读者小测：硬红条件（术语越界 / confusing ≥3 / 类比矛盾）+ confusing 1–2 条只记改进清单 + enforce 档连续 2 次 failed 标 blocked。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  judgeColdRead, parseColdReadPageText, readColdReadHome, readColdReadPage, runColdReader,
} from '../lib/coldreader.js';
import { readGates, buildGates } from '../lib/lint.js';

function tmp() { return mkdtempSync(join(tmpdir(), 'lore-cold-')); }

const PAGE = {
  id: 'lib/a.js',
  summary: '记录最小事实',
  analogy: { metaphor: '像公司前台', breaksAt: '前台不会替你干活' },
  thirtySeconds: '它只负责把最小事实记下来。',
};

const GLOSSARY = {
  version: 1,
  terms: [
    { term: '原子', plain: '一条最小的记录', appearsIn: ['lib/a.js'], source: 'symbol', sourceHash: 'h1', metaphor: null },
    { term: '账本', plain: '所有记录的合集', appearsIn: ['lib/b.js'], source: 'symbol', sourceHash: 'h2', metaphor: null },
  ],
};

function fake(result) {
  return {
    name: 'fake-cold-reader',
    calls: 0,
    async coldRead() { this.calls++; return { text: JSON.stringify(result) }; },
  };
}

test('judgeColdRead: 硬红三例（术语表外的词 1 条即红 / confusing ≥3 条 / analogyRisk 与 breaksAt 矛盾）', () => {
  const outside = judgeColdRead({ recap: '原子是账本里的一条记录。', confusing: [], analogyRisk: 'none' }, { page: PAGE, glossary: GLOSSARY });
  assert.equal(outside.ok, false);
  assert.equal(outside.failed, true);
  assert.ok(outside.reasons.some(r => /术语表之外/.test(r)), outside.reasons.join('；'));

  const confusing = judgeColdRead({
    recap: '它只负责记录。', confusing: ['不知道 hook 是什么', '不知道账本是什么', '不知道为什么要等'], analogyRisk: 'none',
  }, { page: PAGE, glossary: GLOSSARY });
  assert.equal(confusing.ok, false);
  assert.equal(confusing.failed, true);
  assert.ok(confusing.reasons.some(r => /confusing 3 条/.test(r)));

  const contradiction = judgeColdRead({
    recap: '它只负责记录。', confusing: [], analogyRisk: '会让人以为它能自动备份',
  }, { page: PAGE, glossary: GLOSSARY });
  assert.equal(contradiction.ok, false);
  assert.equal(contradiction.failed, true);
  assert.ok(contradiction.reasons.some(r => /矛盾/.test(r)), contradiction.reasons.join('；'));
});

test('judgeColdRead: confusing 1–2 条只记 warn（改进清单），0 条才 pass；≥3 条才 failed', () => {
  const clean = judgeColdRead({ recap: '它只负责记录。', confusing: [], analogyRisk: 'none' }, { page: PAGE, glossary: GLOSSARY });
  assert.equal(clean.ok, true);
  assert.equal(clean.failed, false);
  assert.deepEqual(clean.improvements, []);

  for (const n of [1, 2]) {
    const soft = judgeColdRead({
      recap: '它只负责记录。',
      confusing: Array.from({ length: n }, (_, i) => '没讲清第 ' + (i + 1) + ' 点'),
      analogyRisk: 'none',
    }, { page: PAGE, glossary: GLOSSARY });
    assert.equal(soft.failed, false, n + ' 条不算失败');
    assert.equal(soft.ok, false, n + ' 条记 warn（不是 pass）');
    assert.equal(soft.improvements.length, 1);
    assert.match(soft.improvements[0], /仅记改进清单/);
    assert.equal(soft.reasons.some(r => /confusing \d+ 条（≥/.test(r)), false, '不产生硬红理由');
  }

  const hard = judgeColdRead({
    recap: '它只负责记录。',
    confusing: ['a 没讲清', 'b 没讲清', 'c 没讲清'],
    analogyRisk: 'none',
  }, { page: PAGE, glossary: GLOSSARY });
  assert.equal(hard.failed, true);
  assert.equal(hard.ok, false);
  assert.deepEqual(hard.improvements, []);
});

test('judgeColdRead: 干净复述 / analogyRisk=none → 通过；本页术语表内的词不报', () => {
  const ok = judgeColdRead({
    recap: '原子就是一条最小的记录，它先把事实记下来。', confusing: [], analogyRisk: 'none',
  }, { page: PAGE, glossary: GLOSSARY });
  assert.equal(ok.ok, true, ok.reasons.join('；'));
  // analogyRisk 与 breaksAt 有共同 token → 不算矛盾（读者只是复述了同一处限制）
  const covered = judgeColdRead({
    recap: '它只负责记录。', confusing: [], analogyRisk: '前台不会替你干活这一点要说清',
  }, { page: PAGE, glossary: GLOSSARY });
  assert.equal(covered.ok, true, covered.reasons.join('；'));
});

test('runColdReader: 默认 enforce=false 判红只记 failed（不 blocked、不进 lint 欠账），失败计数照实累加', async () => {
  const dir = tmp();
  try {
    mkdirSync(join(dir, '.state'), { recursive: true });
    const backend = fake({ recap: '原子是账本里的一条记录。', confusing: ['看不懂 hook 为什么要等'], analogyRisk: 'none' });
    for (let i = 1; i <= 3; i++) {
      const r = await runColdReader({ page: PAGE, map: { modules: [] }, glossary: GLOSSARY, backend, loreDir: dir, now: new Date('2026-12-05T00:00:00Z') });
      assert.equal(r.recap, '原子是账本里的一条记录。');
      assert.equal(r.passed, false);
      assert.equal(r.failed, true);          // 术语越界 1 条即红（与 confusing 条数无关）
      assert.equal(r.status, 'failed');
      assert.equal(r.failures, i);
      assert.equal(r.blocked, false);
      const rec = readGates(dir).pages['lib/a.js'];
      assert.deepEqual(rec.cold_reader, {
        status: 'failed', recap: '原子是账本里的一条记录。', confusing: ['看不懂 hook 为什么要等'],
      });
      assert.equal(rec.failures, i);
      assert.equal(rec.blocked, false);
      // failed / warn 都不写 lint 的 unhandled warning：不进 passed 判定。
      assert.deepEqual(rec.warnings ?? {}, {});
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('runColdReader: enforce=true —— 首次 failed、连续 2 次 failed → blocked；成功后清零', async () => {
  const dir = tmp();
  try {
    mkdirSync(join(dir, '.state'), { recursive: true });
    const bad = fake({ recap: '原子是账本里的一条记录。', confusing: [], analogyRisk: 'none' });
    const first = await runColdReader({ page: PAGE, map: { modules: [] }, glossary: GLOSSARY, backend: bad, loreDir: dir, enforce: true });
    assert.equal(first.failures, 1);
    assert.equal(first.failed, true);
    assert.equal(first.status, 'failed');
    assert.equal(first.blocked, false);
    assert.equal(readGates(dir).pages['lib/a.js'].cold_reader.status, 'failed');

    const second = await runColdReader({ page: PAGE, map: { modules: [] }, glossary: GLOSSARY, backend: bad, loreDir: dir, enforce: true });
    assert.equal(second.failures, 2);
    assert.equal(second.status, 'blocked');
    assert.equal(second.blocked, true);
    const blockedGates = readGates(dir);
    assert.equal(blockedGates.pages['lib/a.js'].blocked, true);
    assert.deepEqual(blockedGates.pages['lib/a.js'].cold_reader, {
      status: 'blocked', recap: '原子是账本里的一条记录。', confusing: [],
    });

    const good = fake({ recap: '它只负责记录。', confusing: [], analogyRisk: 'none' });
    const third = await runColdReader({ page: PAGE, map: { modules: [] }, glossary: GLOSSARY, backend: good, loreDir: dir, enforce: true });
    assert.equal(third.passed, true);
    assert.equal(third.failures, 0);
    assert.equal(third.blocked, false);
    const gates = readGates(dir);
    assert.equal(gates.pages['lib/a.js'].cold_reader, 'pass');
    assert.equal(gates.pages['lib/a.js'].failures, 0);
    assert.equal(gates.pages['lib/a.js'].blocked, false);
    assert.deepEqual(gates.pages['lib/a.js'].warnings ?? {}, {});
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('runColdReader: confusing 0/1/2 条 → warn（soft 改进清单），两档都不累计失败、不 blocked；3 条 → failed', async () => {
  const dir = tmp();
  try {
    mkdirSync(join(dir, '.state'), { recursive: true });
    for (const enforce of [false, true]) {
      for (const n of [1, 2]) {
        const backend = fake({
          recap: '它只负责记录。',
          confusing: Array.from({ length: n }, (_, i) => '没讲清第 ' + (i + 1) + ' 点'),
          analogyRisk: 'none',
        });
        for (let i = 0; i < 2; i++) {
          const r = await runColdReader({
            page: PAGE, map: { modules: [] }, glossary: GLOSSARY, backend, loreDir: dir,
            enforce, now: new Date('2026-12-05T00:00:00Z'),
          });
          assert.equal(r.passed, false);
          assert.equal(r.failed, false, 'confusing ' + n + ' 条不算失败');
          assert.equal(r.status, 'warn');
          assert.equal(r.failures, 0, 'soft warn 不累计失败');
          assert.equal(r.blocked, false, 'soft warn 两档都不 blocked');
          assert.equal(r.improvements.length, 1);
        }
        const rec = readGates(dir).pages['lib/a.js'];
        assert.equal(rec.cold_reader.status, 'warn');
        assert.equal(rec.cold_reader.soft, true);
        assert.deepEqual(rec.cold_reader.confusing.length, n);
        assert.equal(rec.failures, 0);
        assert.equal(rec.blocked, false);
      }
    }

    // 3 条 → failed；enforce=true 连续 2 次 → blocked（走 failed 计数，不是 confusing 计数）
    const hard = fake({ recap: '它只负责记录。', confusing: ['a 没讲清', 'b 没讲清', 'c 没讲清'], analogyRisk: 'none' });
    const first = await runColdReader({ page: PAGE, map: { modules: [] }, glossary: GLOSSARY, backend: hard, loreDir: dir, enforce: true });
    assert.equal(first.failed, true);
    assert.equal(first.status, 'failed');
    assert.equal(first.failures, 1);
    const second = await runColdReader({ page: PAGE, map: { modules: [] }, glossary: GLOSSARY, backend: hard, loreDir: dir, enforce: true });
    assert.equal(second.status, 'blocked');
    assert.equal(second.failures, 2);
    assert.equal(readGates(dir).pages['lib/a.js'].cold_reader.status, 'blocked');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('runColdReader: soft warn 与旧的 warn 记录可区分（旧 gates 的 warn 没有 soft 标记）', async () => {
  const dir = tmp();
  try {
    mkdirSync(join(dir, '.state'), { recursive: true });
    const backend = fake({ recap: '它只负责记录。', confusing: ['没讲清一点'], analogyRisk: 'none' });
    const r = await runColdReader({ page: PAGE, map: { modules: [] }, glossary: GLOSSARY, backend, loreDir: dir, enforce: false });
    assert.equal(r.status, 'warn');
    const rec = readGates(dir).pages['lib/a.js'];
    assert.equal(rec.cold_reader.soft, true);
    assert.equal(rec.cold_reader.status, 'warn');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('runColdReader: enforce 缺省读 .lore/config.yml 的 coldReader.enforce', async () => {
  const dir = tmp();
  try {
    mkdirSync(join(dir, '.state'), { recursive: true });
    writeFileSync(join(dir, 'config.yml'), 'coldReader:\n  enforce: true\n');
    const bad = fake({ recap: '原子是账本里的一条记录。', confusing: [], analogyRisk: 'none' });
    const first = await runColdReader({ page: PAGE, map: { modules: [] }, glossary: GLOSSARY, backend: bad, loreDir: dir });
    assert.equal(first.blocked, false);
    assert.equal(first.enforce, true);
    const second = await runColdReader({ page: PAGE, map: { modules: [] }, glossary: GLOSSARY, backend: bad, loreDir: dir });
    assert.equal(second.blocked, true);
    assert.equal(readGates(dir).pages['lib/a.js'].cold_reader.status, 'blocked');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('gates: warn 对象不进 lint 的 passed 判定；blocked 对象仍算 blocked', () => {
  const warnPrior = {
    pages: {
      'lib/a.js': {
        cold_reader: { status: 'warn', recap: '它记录最小事实。', confusing: [] },
        failures: 1, blocked: false,
      },
    },
  };
  const warnBuilt = buildGates({ warnings: [], prior: warnPrior });
  assert.equal(warnBuilt.summary.passed, true);          // warn 不进 passed 判定
  assert.equal(warnBuilt.summary.warnings, 0);
  assert.deepEqual(warnBuilt.blocked, []);
  assert.equal(warnBuilt.file.pages['lib/a.js'].cold_reader.status, 'warn');   // 记录原样保留

  const blockedPrior = {
    pages: {
      'lib/b.js': {
        cold_reader: { status: 'blocked', recap: '连续读不懂。', confusing: [] },
        failures: 2, blocked: true,
      },
    },
  };
  const blockedBuilt = buildGates({ warnings: [], prior: blockedPrior });
  assert.equal(blockedBuilt.summary.passed, false);      // blocked 仍是闸门
  assert.deepEqual(blockedBuilt.blocked.map(b => b.page), ['lib/b.js']);
});

test('runColdReader: 已豁免（waived + 理由）的失败不累计、不 blocked', async () => {
  const dir = tmp();
  try {
    mkdirSync(join(dir, '.state'), { recursive: true });
    writeFileSync(join(dir, '.state', 'gates.json'), JSON.stringify({
      version: 1,
      pages: {
        'lib/a.js': {
          cold_reader: 'failed', failures: 1, blocked: false,
          warnings: {
            'cold-reader:lib/a.js:cold-reader': {
              gate: 'cold-reader', key: 'cold-reader', message: '旧失败',
              status: 'waived', handled: true, reason: '这个误报已人工确认', at: '2026-12-04T00:00:00Z',
            },
          },
        },
      },
    }, null, 2) + '\n');
    const backend = fake({ recap: '原子是账本里的一条记录。', confusing: [], analogyRisk: 'none' });
    const r = await runColdReader({ page: PAGE, map: { modules: [] }, glossary: GLOSSARY, backend, loreDir: dir });
    assert.equal(r.waived, true);
    assert.equal(r.failures, 0);
    assert.equal(r.blocked, false);
    const gates = readGates(dir);
    assert.equal(gates.pages['lib/a.js'].blocked, false);
    assert.equal(gates.pages['lib/a.js'].cold_reader.status, 'warn');   // 豁免仍是 warn 档，不阻断
    assert.equal(gates.pages['lib/a.js'].warnings['cold-reader:lib/a.js:cold-reader'].status, 'waived');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('runColdReader: 兼容四段后端的 rewriteSegments；坏输出明确抛错', async () => {
  const dir = tmp();
  try {
    mkdirSync(join(dir, '.state'), { recursive: true });
    const backend = {
      name: 'segments',
      async rewriteSegments({ prompt }) {
        assert.match(prompt, /冷读者/);
        return { text: JSON.stringify({ recap: '它只负责记录。', confusing: [], analogyRisk: 'none' }) };
      },
    };
    const r = await runColdReader({ page: PAGE, map: { modules: [] }, glossary: GLOSSARY, backend, loreDir: dir });
    assert.equal(r.passed, true);

    const bad = { name: 'bad', async coldRead() { return { text: 'not json' }; } };
    await assert.rejects(
      runColdReader({ page: PAGE, map: { modules: [] }, glossary: GLOSSARY, backend: bad, loreDir: dir }),
      /cold reader/i,
    );
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// ---------- 冷读者接线：页面正文 / 首页切片的读取（CLI 只调用这里，不复制解析） ----------

function pageMarkdown(id, { summary, metaphor, breaksAt, thirtySeconds, pitfalls = [] }) {
  return [
    '---',
    'title: ' + id,
    'summary: ' + summary,
    'module: ' + id,
    'layer_name: 入口层',
    '---',
    '',
    '# ' + id,
    '',
    '## 01 一句话',
    '',
    summary,
    '',
    '## 02 可以把它想成',
    '',
    '**' + metaphor + '**',
    '',
    '这个比方在哪里不成立：' + breaksAt,
    '',
    '## 03 30 秒看懂',
    '',
    thirtySeconds,
    '',
    '## 04 它在全局里的位置',
    '',
    '- 层：入口层',
    '',
    '## 05 入口与约定',
    '',
    '- 源文件：`' + id + '`',
    '',
    '## 06 坑与边界',
    '',
    ...pitfalls.map(p => '- ' + p),
    '',
    '## 07 决策史',
    '',
    '<!-- LORE_JOURNAL:START -->',
    '- 决策一条',
    '<!-- LORE_JOURNAL:END -->',
    '',
    '## 08 本页用到的词',
    '',
    '- `原子` —— 一条最小的记录',
    '',
  ].join('\n');
}

function coldWikiDir() {
  const dir = tmp();
  mkdirSync(join(dir, 'wiki', 'component'), { recursive: true });
  return dir;
}

test('parseColdReadPageText: frontmatter.summary + 02 的比喻 / 失效点 + 03 正文 + 06 的坑清单', () => {
  const page = parseColdReadPageText(pageMarkdown('lib/a.js', {
    summary: '记录最小事实',
    metaphor: '像公司前台',
    breaksAt: '前台不会替你干活',
    thirtySeconds: '它只负责把最小事实记下来。',
    pitfalls: ['布尔开关必须单列：parseArgs @ lib/a.js'],
  }), 'lib/a.js');
  assert.equal(page.id, 'lib/a.js');
  assert.equal(page.summary, '记录最小事实');
  assert.equal(page.analogy.metaphor, '像公司前台');
  assert.equal(page.analogy.breaksAt, '前台不会替你干活');
  assert.equal(page.thirtySeconds, '它只负责把最小事实记下来。');
  assert.deepEqual(page.pitfalls, ['布尔开关必须单列：parseArgs @ lib/a.js']);
});

test('readColdReadPage: --page 读该页 8 节正文（模块 id 与页面路径都能解析）', () => {
  const dir = coldWikiDir();
  try {
    writeFileSync(join(dir, 'wiki', 'component', 'lib__a.js.md'), pageMarkdown('lib/a.js', {
      summary: '记录最小事实', metaphor: '像前台', breaksAt: '前台不会替你干活', thirtySeconds: '只记录。',
    }));
    const byId = readColdReadPage({ loreDir: dir, pageId: 'lib/a.js' });
    assert.equal(byId.rel, 'component/lib__a.js.md');
    assert.equal(byId.page.id, 'lib/a.js');
    assert.equal(byId.page.summary, '记录最小事实');
    const byPath = readColdReadPage({ loreDir: dir, pageId: 'component/lib__a.js.md' });
    assert.equal(byPath.page.id, 'lib/a.js');       // frontmatter.module 是页面身份
    assert.throws(() => readColdReadPage({ loreDir: dir, pageId: 'lib/nope.js' }), /not found under/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('readColdReadHome: HOME.md 的标题/一句话 + map.json 路线前 N 步摘要 → 首页切片', () => {
  const dir = coldWikiDir();
  try {
    writeFileSync(join(dir, 'wiki', 'HOME.md'),
      '---\ntitle: Home\nsummary: 从地图读起\n---\n\n# Home\n\n## 路线\n\n1. [[lib/a.js]]\n'
      + '\n## 三层模块\n\n### 入口层（1）\n\n- [[lib/a.js]]\n\n### 编排层（2）\n\n- [[lib/b.js]]\n\n### 基础层（1）\n\n- [[lib/d.js]]\n');
    for (const [id, summary] of [['lib/a.js', '一句话A'], ['lib/b.js', '一句话B'], ['lib/c.js', '一句话C'], ['lib/d.js', '一句话D']]) {
      writeFileSync(join(dir, 'wiki', 'component', id.replace('/', '__') + '.md'), pageMarkdown(id, {
        summary, metaphor: '像' + id, breaksAt: '不成立处', thirtySeconds: '只记录。',
      }));
    }
    const map = {
      modules: ['lib/a.js', 'lib/b.js', 'lib/c.js', 'lib/d.js'].map(id => ({ id, sources: [id], layerName: '入口层' })),
      edges: [{ from: 'lib/a.js', to: 'lib/b.js' }],
      tour: [
        { step: 1, module: 'lib/a.js', why: '入口层 · 扇入 0' },
        { step: 2, module: 'lib/b.js', why: '编排层 · 扇入 2' },
        { step: 3, module: 'lib/c.js', why: '编排层 · 扇入 1' },
        { step: 4, module: 'lib/d.js', why: '基础层 · 扇入 0' },
      ],
      unresolved: [],
    };
    const home = readColdReadHome({ loreDir: dir, map, max: 3 });
    assert.equal(home.page.id, 'HOME');
    assert.equal(home.page.title, 'Home');
    assert.equal(home.page.summary, '从地图读起');
    assert.deepEqual(home.allowedPageIds, ['HOME', 'lib/a.js', 'lib/b.js', 'lib/c.js']);
    assert.match(home.prompt, /## 读者能看到的首页/);
    assert.match(home.prompt, /- 一句话：从地图读起/);
    assert.match(home.prompt, /1\. lib\/a\.js.*一句话A/);
    assert.match(home.prompt, /3\. lib\/c\.js/);
    assert.doesNotMatch(home.prompt, /lib\/d\.js/);          // 只取路线前 N 步
    assert.match(home.prompt, /统计：模块 4 · 依赖边 1/);
    assert.match(home.prompt, /- 三层模块：入口层 1 · 编排层 2 · 基础层 1/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('judgeColdRead: allowedPageIds 合并词表 + checkAnalogy=false 跳过类比规则（首页口径）', () => {
  // 首页 + 前 N 步各页的术语都算「本页术语表」：原子（lib/a.js）在表内，账本（lib/b.js）不在
  const outside = judgeColdRead({
    recap: '原子是账本里的记录。', confusing: [], analogyRisk: 'none',
  }, { page: { id: 'HOME' }, glossary: GLOSSARY, allowedPageIds: ['HOME', 'lib/a.js'], checkAnalogy: false });
  assert.equal(outside.ok, false);
  assert.ok(outside.reasons.some(r => /账本/.test(r)), outside.reasons.join('；'));

  // 词都在白名单里 + 首页没有类比段（checkAnalogy=false）→ 通过，即使 analogyRisk 非 none
  const homeOk = judgeColdRead({
    recap: '原子就是一条最小的记录。', confusing: [], analogyRisk: '会让人以为能自动备份',
  }, { page: { id: 'HOME' }, glossary: GLOSSARY, allowedPageIds: ['HOME', 'lib/a.js'], checkAnalogy: false });
  assert.equal(homeOk.ok, true, homeOk.reasons.join('；'));

  // 默认 checkAnalogy=true 时，无类比段的页遇到非 none 的风险仍按既有规则判红
  const strict = judgeColdRead({
    recap: '原子就是一条最小的记录。', confusing: [], analogyRisk: '会让人以为能自动备份',
  }, { page: { id: 'HOME' }, glossary: GLOSSARY, allowedPageIds: ['HOME', 'lib/a.js'] });
  assert.equal(strict.ok, false);
  assert.ok(strict.reasons.some(r => /breaksAt/.test(r)));
});
test('runColdReader: schema / 解析类失败 → 带上次错误重试一次（attempts=2，如实回报）', async () => {
  const dir = tmp();
  try {
    mkdirSync(join(dir, '.state'), { recursive: true });
    let call = 0;
    const prompts = [];
    const backend = {
      name: 'flaky-cold-reader',
      async coldRead({ prompt }) {
        call++;
        prompts.push(prompt);
        if (call === 1) throw new Error('mcode exec failed: Structured output did not match --output-schema: data/recap must NOT have more than 100 characters');
        return { text: JSON.stringify({ recap: '它只负责记录。', confusing: [], analogyRisk: 'none' }) };
      },
    };
    const r = await runColdReader({ page: PAGE, map: { modules: [] }, glossary: GLOSSARY, backend, loreDir: dir });
    assert.equal(call, 2);
    assert.equal(r.attempts, 2);
    assert.equal(r.passed, true);
    assert.match(prompts[1], /上一次的问题/);
    assert.match(prompts[1], /不能超过 100/);
    assert.equal(readGates(dir).pages['lib/a.js'].cold_reader, 'pass');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('runColdReader: 非 schema 类失败（后端不可用）不重试', async () => {
  const dir = tmp();
  try {
    mkdirSync(join(dir, '.state'), { recursive: true });
    let call = 0;
    const backend = { name: 'down', async coldRead() { call++; throw new Error('mcode exec failed: spawn ENOENT'); } };
    await assert.rejects(runColdReader({ page: PAGE, map: { modules: [] }, glossary: GLOSSARY, backend, loreDir: dir }), /ENOENT/);
    assert.equal(call, 1);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
test('judgeColdRead: 与术语闸同口径——代码符号 / 有自己页面的模块名不算行话', () => {
  const glossary = {
    version: 1,
    terms: [
      { term: 'journal', plain: '记录', appearsIn: ['lib/x.js'], source: 'symbol', sourceHash: 'h1', metaphor: null },
      { term: 'writeSync', plain: '写盘', appearsIn: ['lib/x.js'], source: 'symbol', sourceHash: 'h2', metaphor: null },
      { term: 'LLM', plain: '大模型', appearsIn: ['lib/x.js'], source: 'symbol', sourceHash: 'h3', metaphor: null },
    ],
  };
  const map = { modules: [{ id: 'lib/journal.js' }, { id: 'lib/x.js' }] };
  const page = { id: 'lib/a.js' };
  const judged = judgeColdRead({
    recap: 'journal 用 writeSync 记账，LLM 负责写页。', confusing: [], analogyRisk: 'none',
  }, { page, glossary, map });
  // journal = 有自己页面的模块名；writeSync = 代码符号 → 不报；LLM = 真行话且不在本页 → 报
  assert.deepEqual(judged.outside, ['LLM']);
  assert.ok(judged.reasons.some(r => /LLM/.test(r)));
  // 不给 map 时保持旧口径（模块名也照报），调用方不传 map 不会静默改变判定
  const legacy = judgeColdRead({
    recap: 'journal 用 writeSync 记账。', confusing: [], analogyRisk: 'none',
  }, { page, glossary });
  assert.ok(legacy.outside.includes('journal'));
});
