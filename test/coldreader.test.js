// test/coldreader.test.js —— P3 冷读者小测：三种确定性判红 + 连续 2 次失败标 blocked + warn 不阻断。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { judgeColdRead, runColdReader } from '../lib/coldreader.js';
import { readGates } from '../lib/lint.js';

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

test('judgeColdRead: 三种判红条件各一例（术语表外的词 / confusing 非空 / analogyRisk 与 breaksAt 矛盾）', () => {
  const outside = judgeColdRead({ recap: '原子是账本里的一条记录。', confusing: [], analogyRisk: 'none' }, { page: PAGE, glossary: GLOSSARY });
  assert.equal(outside.ok, false);
  assert.ok(outside.reasons.some(r => /术语表之外/.test(r)), outside.reasons.join('；'));

  const confusing = judgeColdRead({ recap: '它只负责记录。', confusing: ['不知道 hook 是什么'], analogyRisk: 'none' }, { page: PAGE, glossary: GLOSSARY });
  assert.equal(confusing.ok, false);
  assert.ok(confusing.reasons.some(r => /confusing/.test(r)));

  const contradiction = judgeColdRead({
    recap: '它只负责记录。', confusing: [], analogyRisk: '会让人以为它能自动备份',
  }, { page: PAGE, glossary: GLOSSARY });
  assert.equal(contradiction.ok, false);
  assert.ok(contradiction.reasons.some(r => /矛盾/.test(r)), contradiction.reasons.join('；'));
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

test('runColdReader: 首次失败只写 warn（cold_reader=failed / failures=1 / blocked=false）', async () => {
  const dir = tmp();
  try {
    mkdirSync(join(dir, '.state'), { recursive: true });
    const backend = fake({ recap: '原子是账本里的一条记录。', confusing: [], analogyRisk: 'none' });
    const r = await runColdReader({ page: PAGE, map: { modules: [] }, glossary: GLOSSARY, backend, loreDir: dir, now: new Date('2026-12-05T00:00:00Z') });
    assert.equal(r.recap, '原子是账本里的一条记录。');
    assert.equal(r.passed, false);
    assert.equal(r.failures, 1);
    assert.equal(r.blocked, false);
    const gates = readGates(dir);
    assert.equal(gates.pages['lib/a.js'].cold_reader, 'failed');
    assert.equal(gates.pages['lib/a.js'].failures, 1);
    assert.equal(gates.pages['lib/a.js'].blocked, false);
    const ws = Object.values(gates.pages['lib/a.js'].warnings ?? {});
    assert.equal(ws.length, 1);
    assert.equal(ws[0].gate, 'cold-reader');
    assert.equal(ws[0].status, 'unhandled');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('runColdReader: 连续 2 次失败 → blocked:true；成功后清零并删掉 warn', async () => {
  const dir = tmp();
  try {
    mkdirSync(join(dir, '.state'), { recursive: true });
    const bad = fake({ recap: '原子是账本里的一条记录。', confusing: [], analogyRisk: 'none' });
    const first = await runColdReader({ page: PAGE, map: { modules: [] }, glossary: GLOSSARY, backend: bad, loreDir: dir });
    assert.equal(first.blocked, false);
    const second = await runColdReader({ page: PAGE, map: { modules: [] }, glossary: GLOSSARY, backend: bad, loreDir: dir });
    assert.equal(second.failures, 2);
    assert.equal(second.blocked, true);
    const blockedGates = readGates(dir);
    assert.equal(blockedGates.pages['lib/a.js'].blocked, true);
    assert.equal(blockedGates.pages['lib/a.js'].cold_reader, 'failed');

    const good = fake({ recap: '它只负责记录。', confusing: [], analogyRisk: 'none' });
    const third = await runColdReader({ page: PAGE, map: { modules: [] }, glossary: GLOSSARY, backend: good, loreDir: dir });
    assert.equal(third.passed, true);
    assert.equal(third.failures, 0);
    assert.equal(third.blocked, false);
    const gates = readGates(dir);
    assert.equal(gates.pages['lib/a.js'].cold_reader, 'passed');
    assert.equal(gates.pages['lib/a.js'].failures, 0);
    assert.equal(gates.pages['lib/a.js'].blocked, false);
    assert.deepEqual(gates.pages['lib/a.js'].warnings ?? {}, {});
  } finally { rmSync(dir, { recursive: true, force: true }); }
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
