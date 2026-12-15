// test/sync.test.js —— P2 阶段 4：六类 stale / writeSync 零 AI 边界 / finalize（组装 + 盖戳 + HOME/manifest/graph + gates）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  planSync, writeSync, finalizeSync, renderDecisionHistory, foldJournal, stampFrontmatter, buildIndex,
} from '../lib/sync.js';
import { writePage, listWriteArtifacts } from '../lib/write.js';
import { appendRewriteRequest, readRewriteRequests } from '../lib/syncstate.js';
import { parseFrontmatter } from '../lib/manifest.js';
import { appendAtom } from '../lib/journal.js';
import { BackendError } from '../lib/backend.js';
import { failureEntry, readFailures, recordFailure } from '../lib/failures.js';

const SEGMENTS_A = {
  summary: 'A 的一句话', analogy: { metaphor: '像公司前台', breaksAt: '前台不会替你干活' },
  thirtySeconds: 'A 的三十秒解释，足够长。', pitfalls: ['A 的坑 @ lib/a.js'],
};
const SEGMENTS_B = {
  summary: 'B 的一句话', analogy: { metaphor: '像仓库账本', breaksAt: '账本不会自动汇总' },
  thirtySeconds: 'B 的三十秒解释，足够长。', pitfalls: ['B 的坑 @ lib/b.js'],
};

function run(root, ...args) {
  return execFileSync('git', args, { cwd: root, stdio: 'pipe' }).toString().trim();
}

function gitRepo() {
  const root = mkdtempSync(join(tmpdir(), 'lore-sync2-'));
  run(root, 'init', '-q');
  run(root, 'config', 'user.email', 't@t');
  run(root, 'config', 'user.name', 't');
  return root;
}

function baseMap() {
  return {
    version: 1,
    generated: { at: '2026-12-04T00:00:00Z', sha: null, extractor: 'builtin-1', cache: { hit: 0, miss: 0, corrupt: false } },
    modules: [
      {
        id: 'lib/a.js', sources: ['lib/a.js'], extracted: true, language: 'js',
        layer: 0, layerName: '入口层', depth: 0, fanIn: 0, fanOut: 1,
        upstream: [], downstream: ['lib/b.js'], entryScore: 4, reasons: [],
      },
      {
        id: 'lib/b.js', sources: ['lib/b.js'], extracted: true, language: 'js',
        layer: 1, layerName: '编排层', depth: 1, fanIn: 1, fanOut: 0,
        upstream: ['lib/a.js'], downstream: [], entryScore: 0, reasons: [],
      },
    ],
    edges: [{ from: 'lib/a.js', to: 'lib/b.js', kind: 'import', evidence: ['import @ lib/a.js'] }],
    entryPoints: [{ module: 'lib/a.js', score: 4, reasons: [] }],
    tour: [
      { step: 1, module: 'lib/a.js', why: '入口层 · 从这里顺着依赖读' },
      { step: 2, module: 'lib/b.js', why: '编排层 · 第 2 层' },
    ],
    unresolved: [],
  };
}

function writeMapFile(lore, map) {
  writeFileSync(join(lore, 'map.json'), JSON.stringify(map, null, 2) + '\n');
}

function setup({ glossary = null } = {}) {
  const root = gitRepo();
  mkdirSync(join(root, 'lib'), { recursive: true });
  writeFileSync(join(root, 'lib', 'a.js'), 'export const a = 1;\n');
  writeFileSync(join(root, 'lib', 'b.js'), 'export const b = 1;\n');
  const lore = join(root, '.lore');
  for (const d of ['journal', '.state']) mkdirSync(join(lore, d), { recursive: true });
  writeFileSync(join(lore, 'config.yml'), 'axes:\n  component:\n    code_roots: [lib]\n');
  writeMapFile(lore, baseMap());
  if (glossary) writeFileSync(join(lore, 'glossary.json'), JSON.stringify(glossary, null, 2) + '\n');
  run(root, 'add', '-A');
  run(root, 'commit', '-qm', 'init');
  return { root, lore };
}

function fake(segments, extra = {}) {
  return {
    name: 'fake',
    supportsSchema: true,
    calls: 0,
    async rewriteSegments(args) {
      this.calls++;
      if (typeof extra.onCall === 'function') await extra.onCall(args);
      return { text: JSON.stringify(segments), ...(extra.result ?? {}) };
    },
  };
}

async function seed(lore, root, pageId, segments, extra = {}) {
  return writePage({ loreDir: lore, repoRoot: root, page: { id: pageId }, backend: fake(segments, extra) });
}

function reasonsOf(plan) {
  const out = {};
  for (const w of plan.worklist) out[w.page] = w.reason;
  return out;
}

// ---------------------------------------------------------------------------
// planSync：六类 reason
// ---------------------------------------------------------------------------
test('planSync: map missing → clear issue, zero worklist, zero AI', () => {
  const { lore } = setup();
  rmSync(join(lore, 'map.json'));
  const plan = planSync(lore);
  assert.equal(plan.map, false);
  assert.deepEqual(plan.worklist, []);
  assert.ok(plan.issues.some(i => i.kind === 'map-missing'));
});

test('planSync: reason new (page/artifact missing) → AI', () => {
  const { lore } = setup();
  const plan = planSync(lore);
  assert.deepEqual(reasonsOf(plan), { 'lib/a.js': 'new', 'lib/b.js': 'new' });
  assert.ok(plan.worklist.every(w => w.ai === true));
});

test('planSync: reason source-changed after a module source commit → AI', async () => {
  const { root, lore } = setup();
  await seed(lore, root, 'lib/a.js', SEGMENTS_A);
  finalizeSync(lore, '2026-12-04T00:00:00Z');
  writeFileSync(join(root, 'lib', 'a.js'), 'export const a = 2;\n');
  run(root, 'commit', '-aqm', 'change a');
  const plan = planSync(lore);
  const a = plan.worklist.find(w => w.page === 'lib/a.js');
  assert.equal(a.reason, 'source-changed');
  assert.ok(a.stale >= 1);
  assert.equal(a.ai, true);
});

test('planSync: reason user-requested carries the queued instruction → AI', async () => {
  const { root, lore } = setup();
  await seed(lore, root, 'lib/a.js', SEGMENTS_A);
  finalizeSync(lore, '2026-12-04T00:00:00Z');
  appendRewriteRequest(join(lore, '.state'), { page: 'lib/a.js', instruction: '把坑写细一点' });
  const plan = planSync(lore);
  const a = plan.worklist.find(w => w.page === 'lib/a.js');
  assert.equal(a.reason, 'user-requested');
  assert.equal(a.instruction, '把坑写细一点');
  assert.equal(a.ai, true);
});

test('planSync: enforce=true 时 cold-reader-failed（旧字符串占位）进工单 → AI', async () => {
  const { root, lore } = setup();
  await seed(lore, root, 'lib/a.js', SEGMENTS_A);
  finalizeSync(lore, '2026-12-04T00:00:00Z');
  writeFileSync(join(lore, '.state', 'gates.json'), JSON.stringify({
    version: 1, pages: { 'lib/a.js': { cold_reader: 'failed' } },
  }) + '\n');
  // 首版只报 warn 不阻断（默认 enforce=false）：失败不进工单；enforce=true 才保持现状。
  const warnPlan = planSync(lore);
  assert.equal(warnPlan.worklist.some(w => w.page === 'lib/a.js'), false);
  writeFileSync(join(lore, 'config.yml'), 'axes:\n  component:\n    code_roots: [lib]\ncoldReader:\n  enforce: true\n');
  const plan = planSync(lore);
  const item = plan.worklist.find(w => w.page === 'lib/a.js');
  assert.equal(item.reason, 'cold-reader-failed');
  assert.equal(item.ai, true);
});

test('planSync: enforce=true 时 cold-reader-failed 把 confusing 喂回 instruction（进重写队列）', async () => {
  const { root, lore } = setup();
  await seed(lore, root, 'lib/a.js', SEGMENTS_A);
  finalizeSync(lore, '2026-12-04T00:00:00Z');
  writeFileSync(join(lore, 'config.yml'), 'axes:\n  component:\n    code_roots: [lib]\ncoldReader:\n  enforce: true\n');
  writeFileSync(join(lore, '.state', 'gates.json'), JSON.stringify({
    version: 1,
    pages: {
      'lib/a.js': {
        cold_reader: 'failed', failures: 1, blocked: false,
        confusing: ['看不懂 hook 为什么要等'], cold_reader_reasons: ['confusing 非空：看不懂 hook 为什么要等'],
      },
    },
  }) + '\n');
  const plan = planSync(lore);
  const item = plan.worklist.find(w => w.page === 'lib/a.js');
  assert.equal(item.reason, 'cold-reader-failed');
  assert.match(item.instruction, /看不懂 hook 为什么要等/);
  assert.deepEqual(item.cold_reader.confusing, ['看不懂 hook 为什么要等']);
});

test('planSync: enforce=true 下 blocked 页不再自动重写（即使源又变了）；warn 档绝不阻断', async () => {
  const { root, lore } = setup();
  await seed(lore, root, 'lib/a.js', SEGMENTS_A);
  await seed(lore, root, 'lib/b.js', SEGMENTS_B);
  finalizeSync(lore, '2026-12-04T00:00:00Z');
  writeFileSync(join(lore, '.state', 'gates.json'), JSON.stringify({
    version: 1,
    pages: {
      'lib/a.js': { cold_reader: 'failed', failures: 2, blocked: true, reason: '连续两次读不懂' },
    },
  }) + '\n');
  writeFileSync(join(root, 'lib', 'a.js'), 'export const a = 2;\n');
  run(root, 'commit', '-aqm', 'change a');

  // 默认 warn 档：旧 blocked 记录不再挡路——源变了照常进工单（AI），且绝不 blocked。
  const warnPlan = planSync(lore);
  assert.equal(warnPlan.worklist.find(w => w.page === 'lib/a.js').reason, 'source-changed');
  assert.deepEqual(warnPlan.blocked, []);
  assert.equal(warnPlan.issues.some(i => i.kind === 'page-blocked'), false);

  // enforce=true：blocked 照旧排除工单并报告。
  writeFileSync(join(lore, 'config.yml'), 'axes:\n  component:\n    code_roots: [lib]\ncoldReader:\n  enforce: true\n');
  const plan = planSync(lore);
  assert.equal(plan.worklist.some(w => w.page === 'lib/a.js'), false);
  assert.deepEqual(plan.blocked.map(b => b.page), ['lib/a.js']);
  assert.ok(plan.issues.some(i => i.kind === 'page-blocked' && i.page === 'lib/a.js'));
});

test('planSync: 默认 warn 档下冷读者失败不进工单、绝不 blocked（warn 只报）', async () => {
  const { root, lore } = setup();
  await seed(lore, root, 'lib/a.js', SEGMENTS_A);
  finalizeSync(lore, '2026-12-04T00:00:00Z');
  writeFileSync(join(lore, '.state', 'gates.json'), JSON.stringify({
    version: 1,
    pages: {
      'lib/a.js': {
        cold_reader: { status: 'warn', recap: '它记录最小事实。', confusing: ['看不懂 hook 为什么要等'] },
        failures: 3, blocked: false,
        cold_reader_reasons: ['confusing 非空：看不懂 hook 为什么要等'],
      },
    },
  }) + '\n');

  // enforce=false（默认）：warn 信号不驱动重写——不进工单。
  const plan = planSync(lore);
  assert.equal(plan.worklist.some(w => w.page === 'lib/a.js'), false);
  assert.equal(plan.fresh, 1);                                 // a 全新；b 没 seed 仍是 new
  assert.deepEqual(plan.blocked, []);
  assert.equal(plan.issues.some(i => i.kind === 'page-blocked'), false);

  // enforce=true 时保持现状：进工单（cold-reader-failed）并把 confusing 喂回 instruction。
  writeFileSync(join(lore, 'config.yml'), 'axes:\n  component:\n    code_roots: [lib]\ncoldReader:\n  enforce: true\n');
  const enforced = planSync(lore);
  const item = enforced.worklist.find(w => w.page === 'lib/a.js');
  assert.equal(item.reason, 'cold-reader-failed');
  assert.equal(item.ai, true);
  assert.match(item.instruction, /看不懂 hook 为什么要等/);
  assert.equal(item.cold_reader.recap, '它记录最小事实。');
  assert.deepEqual(item.cold_reader.confusing, ['看不懂 hook 为什么要等']);
  assert.deepEqual(enforced.blocked, []);
});

test('planSync: enforce=true 才把 object blocked 页排除；warn 档不进工单也不阻断', async () => {
  const { root, lore } = setup();
  await seed(lore, root, 'lib/a.js', SEGMENTS_A);
  finalizeSync(lore, '2026-12-04T00:00:00Z');
  writeFileSync(join(lore, '.state', 'gates.json'), JSON.stringify({
    version: 1,
    pages: {
      'lib/a.js': {
        cold_reader: { status: 'blocked', recap: '连续读不懂。', confusing: [] },
        failures: 2, blocked: true, reason: '冷读者连续两次读不懂',
      },
    },
  }) + '\n');

  // 默认配置（无 coldReader 块 → enforce=false）：warn 档既不阻断也不进工单。
  const defaultPlan = planSync(lore);
  assert.equal(defaultPlan.worklist.some(w => w.page === 'lib/a.js'), false);
  assert.deepEqual(defaultPlan.blocked, []);

  // 显式冷读者闸门：enforce=true → blocked，工单排除。
  writeFileSync(join(lore, 'config.yml'), 'axes:\n  component:\n    code_roots: [lib]\ncoldReader:\n  enforce: true\n');
  const blockedPlan = planSync(lore);
  assert.equal(blockedPlan.worklist.some(w => w.page === 'lib/a.js'), false);
  assert.deepEqual(blockedPlan.blocked.map(b => b.page), ['lib/a.js']);
  assert.ok(blockedPlan.issues.some(i => i.kind === 'page-blocked' && i.page === 'lib/a.js'));

  // 调用方显式覆盖档位（enforce=false）优先于配置 → 不进工单、不阻断。
  const overridden = planSync(lore, { enforce: false });
  assert.equal(overridden.worklist.some(w => w.page === 'lib/a.js'), false);
  assert.deepEqual(overridden.blocked, []);
});

test('planSync: 非法 coldReader.enforce 报 config-invalid（绝不静默回落）', async () => {
  const { lore } = setup();
  writeFileSync(join(lore, 'config.yml'), 'axes:\n  component:\n    code_roots: [lib]\ncoldReader:\n  enforce: maybe\n');
  const plan = planSync(lore);
  assert.ok(plan.issues.some(i => i.kind === 'config-invalid'));
});

test('planSync: 已豁免（waived + 理由）的冷读者失败不排队（enforce=true 也不）', async () => {
  const { root, lore } = setup();
  await seed(lore, root, 'lib/a.js', SEGMENTS_A);
  finalizeSync(lore, '2026-12-04T00:00:00Z');
  writeFileSync(join(lore, 'config.yml'), 'axes:\n  component:\n    code_roots: [lib]\ncoldReader:\n  enforce: true\n');
  writeFileSync(join(lore, '.state', 'gates.json'), JSON.stringify({
    version: 1,
    pages: {
      'lib/a.js': {
        cold_reader: 'failed', failures: 1, blocked: false,
        warnings: {
          'cold-reader:lib/a.js:cold-reader': {
            gate: 'cold-reader', key: 'cold-reader', message: '误报',
            status: 'waived', handled: true, reason: '人工确认是误报', at: '2026-12-04T00:00:00Z',
          },
        },
      },
    },
  }) + '\n');
  const plan = planSync(lore);
  assert.equal(plan.worklist.some(w => w.page === 'lib/a.js'), false);
  assert.deepEqual(plan.blocked, []);
});

test('planSync: 坏 gates.json 明确报告 gates-invalid（不静默当空表）', async () => {
  const { lore } = setup();
  writeFileSync(join(lore, '.state', 'gates.json'), '{not json');
  const plan = planSync(lore);
  assert.ok(plan.issues.some(i => i.kind === 'gates-invalid'));
});

test('planSync: reason map-changed (layer/tour/updown changed) → NOT AI (only re-render position)', async () => {
  const { root, lore } = setup();
  await seed(lore, root, 'lib/a.js', SEGMENTS_A);
  finalizeSync(lore, '2026-12-04T00:00:00Z');
  const map = baseMap();
  map.modules[0].layer = 2;
  map.modules[0].layerName = '基础层';
  map.modules[0].downstream = [];
  writeMapFile(lore, map);
  const plan = planSync(lore);
  const a = plan.worklist.find(w => w.page === 'lib/a.js');
  assert.equal(a.reason, 'map-changed');
  assert.equal(a.ai, false);
});

test('planSync: reason glossary-changed (plain/sourceHash changed) → NOT AI', async () => {
  const glossary = {
    version: 1,
    terms: [{ term: 'hook', plain: '提交后自动跑的脚本', appearsIn: ['lib/a.js'], sourceHash: 'h1' }],
  };
  const { root, lore } = setup({ glossary });
  await seed(lore, root, 'lib/a.js', SEGMENTS_A);
  finalizeSync(lore, '2026-12-04T00:00:00Z');
  glossary.terms[0].sourceHash = 'h2';
  writeFileSync(join(lore, 'glossary.json'), JSON.stringify(glossary, null, 2) + '\n');
  const plan = planSync(lore);
  const a = plan.worklist.find(w => w.page === 'lib/a.js');
  assert.equal(a.reason, 'glossary-changed');
  assert.equal(a.ai, false);
});

test('planSync: fresh pages are not in the worklist', async () => {
  const { root, lore } = setup();
  await seed(lore, root, 'lib/a.js', SEGMENTS_A);
  await seed(lore, root, 'lib/b.js', SEGMENTS_B);
  finalizeSync(lore, '2026-12-04T00:00:00Z');
  const plan = planSync(lore);
  assert.deepEqual(plan.worklist, []);
  assert.equal(plan.fresh, 2);
});

// ---------------------------------------------------------------------------
// 机械类 reason 清零（2026-12-05 修复）：finalize 重算「位置 / 本页用到的词」后，
// 把当次 map / glossary 指纹记进页面 frontmatter，下一轮 planSync 不再报
// map-changed / glossary-changed——否则工单永远非空、机械类页永远重算不完。
// ---------------------------------------------------------------------------
test('planSync: map 变化 → finalize 重算并记下当次指纹 → 下一轮 map-changed 消失', async () => {
  const { root, lore } = setup();
  await seed(lore, root, 'lib/a.js', SEGMENTS_A);
  await seed(lore, root, 'lib/b.js', SEGMENTS_B);
  finalizeSync(lore, '2026-12-04T00:00:00Z');

  // 写页之后地图变了（真实链路：lore map 在 finalize 之前重跑）。
  const map = baseMap();
  map.modules[0].layer = 2;
  map.modules[0].layerName = '基础层';
  map.modules[0].downstream = [];
  writeMapFile(lore, map);

  const before = planSync(lore);
  assert.equal(before.worklist.find(w => w.page === 'lib/a.js').reason, 'map-changed');
  assert.equal(before.ai, 0);

  finalizeSync(lore, '2026-12-05T00:00:00Z');
  const after = planSync(lore);
  assert.deepEqual(after.worklist, []);
  assert.equal(after.mechanical, 0);
  assert.equal(after.ai, 0);
  assert.equal(after.fresh, 2);

  // 指纹记在页面 frontmatter（可查、随页面进 git）。
  const { data } = parseFrontmatter(readFileSync(join(lore, 'wiki', 'component', 'lib__a.js.md'), 'utf8'));
  assert.match(data.map_fp, /^[0-9a-f]{64}$/);
  assert.match(data.glossary_fp, /^[0-9a-f]{64}$/);
});

test('planSync: glossary 变化 → finalize 重算并记下当次指纹 → 下一轮 glossary-changed 消失', async () => {
  const glossary = {
    version: 1,
    terms: [{ term: 'hook', plain: 'v1', appearsIn: ['lib/a.js'], sourceHash: 'h1' }],
  };
  const { root, lore } = setup({ glossary });
  await seed(lore, root, 'lib/a.js', SEGMENTS_A);
  await seed(lore, root, 'lib/b.js', SEGMENTS_B);
  finalizeSync(lore, '2026-12-04T00:00:00Z');

  glossary.terms[0].sourceHash = 'h2';
  writeFileSync(join(lore, 'glossary.json'), JSON.stringify(glossary, null, 2) + '\n');

  const before = planSync(lore);
  assert.equal(before.worklist.find(w => w.page === 'lib/a.js').reason, 'glossary-changed');
  assert.equal(before.ai, 0);

  finalizeSync(lore, '2026-12-05T00:00:00Z');
  const after = planSync(lore);
  assert.deepEqual(after.worklist, []);
  assert.equal(after.mechanical, 0);
});

// ---------------------------------------------------------------------------
// writeSync：六类里只有四类叫 AI
// ---------------------------------------------------------------------------
test('writeSync: map-changed / glossary-changed never call the writer (zero AI)', async () => {
  const glossary = {
    version: 1,
    terms: [{ term: 'hook', plain: 'v1', appearsIn: ['lib/a.js'], sourceHash: 'h1' }],
  };
  const { root, lore } = setup({ glossary });
  await seed(lore, root, 'lib/a.js', SEGMENTS_A);
  await seed(lore, root, 'lib/b.js', SEGMENTS_B);
  finalizeSync(lore, '2026-12-04T00:00:00Z');
  // a: 术语变了（glossary-changed）；b: 地图变了（map-changed）
  glossary.terms[0].sourceHash = 'h2';
  writeFileSync(join(lore, 'glossary.json'), JSON.stringify(glossary, null, 2) + '\n');
  const map = baseMap();
  map.modules[1].layer = 2;
  map.modules[1].layerName = '基础层';
  writeMapFile(lore, map);

  const backend = fake(SEGMENTS_A);
  const r = await writeSync(lore, { backends: [backend] });
  assert.equal(backend.calls, 0);
  assert.equal(r.written, 0);
  assert.equal(r.failed, 0);
  assert.equal(listWriteArtifacts(lore)['lib/a.js'].summary, SEGMENTS_A.summary);   // 产物没被重写
});

test('writeSync: 成功写出一页后清掉该页的失败账（页面写成 = clearOnSuccess，成功即清零）', async () => {
  const { lore } = setup();
  const quiet = () => {};
  const at = new Date('2026-12-06T10:00:00Z');
  recordFailure(lore, 'lib/a.js', 'timeout', at, { warn: quiet });          // structural: automatic=false
  recordFailure(lore, 'lib/b.js', 'backend-exit', at, { warn: quiet });     // transient: 退避中
  assert.equal(failureEntry(readFailures(lore, { warn: quiet }), 'lib/a.js').automatic, false);
  const r = await writeSync(lore, { backends: [fake(SEGMENTS_A)], warn: quiet });
  assert.equal(r.written, 2);
  assert.deepEqual(readFailures(lore, { warn: quiet }).entries, {}, '两页都写成 → 两条记录都被清掉');
});

test('writeSync: writes only AI pages, artifacts land in .state/write, page body waits for finalize', async () => {
  const { root, lore } = setup();
  const backend = fake(SEGMENTS_A);
  const r = await writeSync(lore, { backends: [backend] });
  assert.equal(r.written, 2);
  assert.equal(backend.calls, 2);
  assert.ok(listWriteArtifacts(lore)['lib/a.js']);
  assert.ok(listWriteArtifacts(lore)['lib/b.js']);
  assert.equal(existsSync(join(lore, 'wiki')), false);            // 页面仍由 finalize 组装
});

// ---------- Stage 1（2026-12-05）：术语闸 → 写手闭环 ----------
test('writeSync: gates.json 里该页未处理的 terminology 告警 → 词名进 mustExplain / prompt', async () => {
  const { lore } = setup();
  writeFileSync(join(lore, '.state', 'gates.json'), JSON.stringify({
    version: 1,
    pages: {
      'lib/a.js': {
        warnings: {
          'terminology:lib/a.js:term:atom': { gate: 'terminology', key: 'term:atom', message: '未解释术语 "atom"', status: 'unhandled', handled: false, reason: null },
          'terminology:lib/a.js:term:confirm': { gate: 'terminology', key: 'term:confirm', message: '未解释术语 "confirm"', status: 'fixed', handled: false, reason: null },
          'terminology:lib/a.js:term:LLM': { gate: 'terminology', key: 'term:LLM', message: '已豁免的术语', status: 'waived', handled: true, reason: '决策史里解释过' },
          'length:lib/a.js:length': { gate: 'length', key: 'length', message: '长度闸', status: 'unhandled', handled: false, reason: null },
        },
      },
    },
  }) + '\n');
  const prompts = [];
  const backend = fake(SEGMENTS_A, {
    onCall: ({ page, prompt }) => { prompts.push({ page: page.id, prompt }); },
  });
  const r = await writeSync(lore, { backends: [backend] });
  assert.equal(r.written, 2);
  const a = prompts.find(p => p.page === 'lib/a.js');
  assert.match(a.prompt, /^## 必须解释的词$/m);
  assert.match(a.prompt, /^- atom$/m);
  assert.match(a.prompt, /^- confirm$/m);           // 标了 fixed 但告警仍在 gates 里 = 未处理
  assert.doesNotMatch(a.prompt, /^- LLM$/m);        // waived + 理由 = 已处理，不再要求
  assert.doesNotMatch(a.prompt, /^- length$/m);     // 非术语闸告警不进清单
  const b = prompts.find(p => p.page === 'lib/b.js');
  assert.doesNotMatch(b.prompt, /必须解释的词/);    // 无告警的页不留空标题
});

test('writeSync: gates.json 缺失 / 坏 JSON 不报错，mustExplain 为空', async () => {
  for (const contents of [null, '{not json']) {
    const { lore } = setup();
    if (contents !== null) writeFileSync(join(lore, '.state', 'gates.json'), contents);
    const prompts = [];
    const backend = fake(SEGMENTS_A, { onCall: ({ prompt }) => { prompts.push(prompt); } });
    const r = await writeSync(lore, { backends: [backend] });
    assert.equal(r.failed, 0);
    assert.ok(prompts.length > 0);
    assert.ok(prompts.every(p => !/必须解释的词/.test(p)));
  }
});

test('writeSync: warn 档冷读者失败不单独重写；因 source-changed 重写时 confusing 作为附加提示进 mustExplain', async () => {
  const { root, lore } = setup();
  await seed(lore, root, 'lib/a.js', SEGMENTS_A);
  await seed(lore, root, 'lib/b.js', SEGMENTS_B);
  finalizeSync(lore, '2026-12-04T00:00:00Z');
  writeFileSync(join(lore, '.state', 'gates.json'), JSON.stringify({
    version: 1,
    pages: {
      'lib/a.js': {
        cold_reader: { status: 'warn', recap: '它记录最小事实。', confusing: ['看不懂 hook 为什么要等'] },
        failures: 1, blocked: false,
        cold_reader_reasons: ['confusing 非空：看不懂 hook 为什么要等'],
      },
    },
  }) + '\n');

  // enforce=false（默认）：冷读者失败本身不产生工单 → 不调写手。
  const idle = fake(SEGMENTS_A);
  const skipped = await writeSync(lore, { backends: [idle] });
  assert.equal(idle.calls, 0);
  assert.equal(skipped.written, 0);

  // a 的源码变了 → 因 source-changed 重写；confusing 作为附加提示注入（mustExplain 通道）。
  writeFileSync(join(root, 'lib', 'a.js'), 'export const a = 2;\n');
  run(root, 'commit', '-aqm', 'change a');
  const prompts = [];
  const backend = fake(SEGMENTS_A, { onCall: ({ page, prompt }) => prompts.push({ id: page.id, prompt }) });
  const r = await writeSync(lore, { backends: [backend] });
  assert.equal(r.written, 1);
  const a = prompts.find(p => p.id === 'lib/a.js');
  assert.ok(a);
  assert.match(a.prompt, /^## 必须解释的词$/m);
  assert.match(a.prompt, /看不懂 hook 为什么要等/);
});

test('writeSync: model replacement is surfaced in the result and on stderr (human names)', async () => {
  const { lore } = setup();
  const warnings = [];
  const backend = fake(SEGMENTS_A, { result: { requestedModel: 'wanted', actualModel: 'got' } });
  const r = await writeSync(lore, { backends: [backend], warn: m => warnings.push(m) });
  assert.equal(r.replaced.length, 2);
  assert.ok(r.replaced.every(x => x.requested === 'wanted' && x.actual === 'got'));
  const line = warnings.find(w => /model replaced/.test(w));
  assert.ok(line);
  assert.match(line, /请求 wanted/);
  assert.match(line, /实际 got/);
  assert.doesNotMatch(line, /\[object Object\]/);
});

test('writeSync: real replacement with model objects logs both human names (no [object Object])', async () => {
  const { lore } = setup();
  const warnings = [];
  const requestedModel = { providerId: 'minimax', modelId: 'MiniMax-M3.1-Flash', variant: 'thinking' };
  const actualModel = { providerId: 'minimax', modelId: 'MiniMax-M4', variant: 'max' };
  const backend = fake(SEGMENTS_A, { result: { requestedModel, actualModel } });
  const r = await writeSync(lore, { backends: [backend], warn: m => warnings.push(m) });
  assert.equal(r.replaced.length, 2);
  assert.ok(r.replaced.every(x => x.requested === 'MiniMax-M3.1-Flash（thinking）' && x.actual === 'MiniMax-M4（max）'));
  const line = warnings.find(w => /model replaced/.test(w));
  assert.ok(line);
  assert.match(line, /fake · 请求 MiniMax-M3\.1-Flash（thinking）/);
  assert.match(line, /实际 MiniMax-M4（max）/);
  assert.doesNotMatch(line, /\[object Object\]/);
});

test('writeSync: same model identity (only structuredOutputMode differs) → no replacement, no warning', async () => {
  const { lore } = setup();
  const warnings = [];
  const requestedModel = { providerId: 'minimax', modelId: 'MiniMax-M3.1-Flash', variant: 'thinking' };
  const actualModel = { ...requestedModel, structuredOutputMode: 'native_strict' };
  const backend = fake(SEGMENTS_A, { result: { requestedModel, actualModel } });
  const r = await writeSync(lore, { backends: [backend], warn: m => warnings.push(m) });
  assert.equal(r.replaced.length, 0);
  assert.equal(warnings.some(w => /model replaced/.test(w)), false);
  const writer = listWriteArtifacts(lore)['lib/a.js'].writer;
  assert.equal(writer.replaced, false);
  assert.equal(writer.requested, 'MiniMax-M3.1-Flash（thinking）');
  assert.doesNotMatch(JSON.stringify(writer), /\[object Object\]/);
});

test('writeSync: queue entry for a user-requested page is consumed after a successful write', async () => {
  const { root, lore } = setup();
  await seed(lore, root, 'lib/a.js', SEGMENTS_A);
  await seed(lore, root, 'lib/b.js', SEGMENTS_B);
  finalizeSync(lore, '2026-12-04T00:00:00Z');
  appendRewriteRequest(join(lore, '.state'), { page: 'lib/a.js', instruction: '再短一点' });
  const r = await writeSync(lore, { backends: [fake(SEGMENTS_A)] });
  assert.equal(r.written, 1);
  assert.deepEqual(readRewriteRequests(join(lore, '.state')), []);
});

test('writeSync: out-of-bound write fails the page, aborts the rest, writes no artifact', async () => {
  const { root, lore } = setup();
  const backend = fake(SEGMENTS_A, {
    async onCall() { writeFileSync(join(root, 'lib', 'a.js'), 'export const a = 999;\n'); },
  });
  const r = await writeSync(lore, { backends: [backend] });
  assert.equal(r.written, 0);
  assert.equal(r.failed, 1);
  assert.match(r.aborted, /out-of-bound/);
  assert.equal(existsSync(join(lore, '.state', 'write', 'lib', 'a.js.json')), false);
});

test('writeSync: failover inside the enabled chain is recorded (never silent)', async () => {
  const { lore } = setup();
  const warnings = [];
  const unavailable = {
    name: 'gone', supportsSchema: true,
    async rewriteSegments() { throw new BackendError('gone-cli-missing', { unavailable: true }); },
  };
  const fallback = fake(SEGMENTS_A);
  const r = await writeSync(lore, { backends: [unavailable, fallback], warn: m => warnings.push(m) });
  assert.equal(r.written, 2);
  assert.ok(r.results.every(x => x.ok && x.failover_from === 'gone'));
  assert.ok(warnings.some(w => /writer failover/.test(w)));
  const artifact = listWriteArtifacts(lore)['lib/a.js'];
  assert.equal(artifact.writer.backend, 'fake');
  assert.equal(artifact.writer.failoverFrom, 'gone');
});

test('writeSync: no enabled writer backend → throws loudly (never silently degrades)', async () => {
  const { lore } = setup();
  await assert.rejects(writeSync(lore, { backends: [] }), /no enabled writer backend/);
});

// ---------------------------------------------------------------------------
// finalizeSync：组装 + 盖戳 + HOME / manifest / graph / gates
// ---------------------------------------------------------------------------
test('finalizeSync: assembles 8 sections, stamps code_sha, materializes decision history', async () => {
  const glossary = {
    version: 1, metaphor: '仓库是账本',
    terms: [
      { term: 'hook', plain: '提交后自动跑的脚本', appearsIn: ['lib/a.js', 'lib/b.js'], sourceHash: 'h1' },
    ],
  };
  const { root, lore } = setup({ glossary });
  const sha = run(root, 'rev-parse', '--short', 'HEAD');
  const fullSha = run(root, 'rev-parse', 'HEAD');     // foldAtoms 的可达性判定用完整 sha
  const journalDir = join(lore, 'journal');
  appendAtom(journalDir, {
    id: 'commit:a1', ts: '2026-12-04T00:00:00Z', kind: 'commit', commit: fullSha,
    title: 'A 的历史决策', why: '因为它更简单', facets: { component: ['lib'], flow: [], theme: [] },
    refs: { files: ['lib/a.js'], pitfall: null, related: [] },
  });
  await seed(lore, root, 'lib/a.js', SEGMENTS_A);
  await seed(lore, root, 'lib/b.js', SEGMENTS_B);
  const r = finalizeSync(lore, '2026-12-05T08:00:00Z');

  const rel = 'component/lib__a.js.md';
  const abs = join(lore, 'wiki', rel);
  assert.equal(existsSync(abs), true);
  assert.ok(r.stamped.includes(rel));
  const text = readFileSync(abs, 'utf8');
  const { data } = parseFrontmatter(text);
  assert.equal(data.code_sha, sha);                         // finalize 盖的（不是 LLM 写的）
  assert.equal(data.last_updated, '2026-12-05');
  assert.equal(data.module, 'lib/a.js');
  assert.equal(data.layer, 0);          // manifest 的 NUMERIC_KEYS 把 layer/tour_step 转成数字
  assert.equal(data.tour_step, 1);
  assert.match(text, /## 01 一句话/);
  assert.match(text, /## 08 本页用到的词/);
  assert.match(text, /A 的历史决策/);
  assert.match(text, /LORE_JOURNAL:START/);
  assert.equal((text.match(/LORE_JOURNAL:START/g) ?? []).length, 1);

  // HOME 走 renderHomeFromMap：路线/统计在，旧 token 已换掉
  const home = readFileSync(join(lore, 'wiki', 'HOME.md'), 'utf8');
  assert.match(home, /## 路线/);
  assert.match(home, /1\. \[\[lib\/a\.js\]\]/);
  assert.doesNotMatch(home, /\{\{LORE_HOME_STATUS\}\}/);
  assert.match(home, /## 状态/);

  // manifest / gates / INDEX（P4b：不再产出 .graph.json，消费端改读 map.json）
  const manifest = JSON.parse(readFileSync(join(lore, 'wiki', '.manifest.json'), 'utf8'));
  const comp = manifest.axes.find(a => a.id === 'component');
  assert.ok(comp.pages.some(p => p.path === rel));
  assert.equal(existsSync(join(lore, 'wiki', '.graph.json')), false);
  const gates = JSON.parse(readFileSync(join(lore, '.state', 'gates.json'), 'utf8'));
  assert.deepEqual(gates.pages, {});
  assert.equal(existsSync(join(lore, 'wiki', 'INDEX.md')), true);
});

test('finalizeSync: idempotent re-run (same now) → identical page bytes, no duplicated decision history', async () => {
  const { root, lore } = setup();
  await seed(lore, root, 'lib/a.js', SEGMENTS_A);
  finalizeSync(lore, '2026-12-05T08:00:00Z');
  const abs = join(lore, 'wiki', 'component', 'lib__a.js.md');
  const first = readFileSync(abs, 'utf8');
  finalizeSync(lore, '2026-12-05T08:00:00Z');
  const second = readFileSync(abs, 'utf8');
  assert.equal(second, first);
  assert.equal((second.match(/LORE_JOURNAL:START/g) ?? []).length, 1);
});

test('finalizeSync: 默认 resident.refresh=false → AGENTS.md/.mcp.json 字节不变，返回 managed 跳过原因', async () => {
  const { root, lore } = setup();
  const agents = join(root, 'AGENTS.md');
  const mcp = join(root, '.mcp.json');
  writeFileSync(agents, '<!-- LORE_RESIDENT:START -->\nstale body\n<!-- LORE_RESIDENT:END -->\n');
  writeFileSync(mcp, JSON.stringify({ mcpServers: { lore: { command: 'node', args: ['./stale.js'] } } }, null, 2) + '\n');
  writeFileSync(join(lore, '.state', 'migrations.json'),
    JSON.stringify({ applied: ['resident:install:AGENTS.md', 'resident:install:mcp-json'] }, null, 2) + '\n');
  const beforeAgents = readFileSync(agents, 'utf8');
  const beforeMcp = readFileSync(mcp, 'utf8');
  const r = finalizeSync(lore, '2026-12-05T08:00:00Z');
  assert.equal(readFileSync(agents, 'utf8'), beforeAgents);      // 内容过期也不改
  assert.equal(readFileSync(mcp, 'utf8'), beforeMcp);
  assert.deepEqual(r.managed, { skipped: ['AGENTS.md', '.mcp.json'], reason: 'resident.refresh=false' });
  assert.equal(r.migrate.some(x => x.asset === 'agents-md' || x.asset === 'mcp-json'), false);
});

test('finalizeSync: resident.refresh=true → 过期的 AGENTS.md/.mcp.json 被刷新', async () => {
  const { root, lore } = setup();
  writeFileSync(join(lore, 'config.yml'),
    'axes:\n  component:\n    code_roots: [lib]\n\nresident:\n  refresh: true\n');
  const agents = join(root, 'AGENTS.md');
  const mcp = join(root, '.mcp.json');
  writeFileSync(agents, '<!-- LORE_RESIDENT:START -->\nstale body\n<!-- LORE_RESIDENT:END -->\n');
  writeFileSync(mcp, JSON.stringify({ mcpServers: { lore: { command: 'node', args: ['./stale.js'] } } }, null, 2) + '\n');
  writeFileSync(join(lore, '.state', 'migrations.json'),
    JSON.stringify({ applied: ['resident:install:AGENTS.md', 'resident:install:mcp-json'] }, null, 2) + '\n');
  const r = finalizeSync(lore, '2026-12-05T08:00:00Z');
  assert.equal(r.managed, undefined);                            // 开启了就不叫跳过
  assert.doesNotMatch(readFileSync(agents, 'utf8'), /stale body/);
  assert.match(readFileSync(agents, 'utf8'), /个模块页/);
  const args = JSON.parse(readFileSync(mcp, 'utf8')).mcpServers.lore.args;
  assert.notDeepEqual(args, ['./stale.js']);
  assert.match(args[0], /lib[\\/]mcp\.js$/);
});

test('finalizeSync: 非法 resident.refresh 值 → 进 issues（migrate-failed），不静默', async () => {
  const { root, lore } = setup();
  writeFileSync(join(lore, 'config.yml'), 'resident:\n  refresh: nope\naxes:\n  component:\n    code_roots: [lib]\n');
  const warnings = [];
  const r = finalizeSync(lore, '2026-12-05T08:00:00Z', { warn: m => warnings.push(m) });
  assert.ok(r.issues.some(i => i.kind === 'migrate-failed' && /invalid resident\.refresh/.test(i.message)));
  assert.ok(warnings.some(w => /managed assets not aligned/.test(w)));
  assert.equal(existsSync(join(lore, 'wiki', 'HOME.md')), true);   // 配置错误不挡页面组装
});

test('finalizeSync: missing map is reported (no silent success) and legacy HOME still rebuilt', async () => {
  const { root, lore } = setup();
  await seed(lore, root, 'lib/a.js', SEGMENTS_A);
  rmSync(join(lore, 'map.json'));
  const r = finalizeSync(lore, '2026-12-05T08:00:00Z');
  assert.ok(r.issues.some(i => i.kind === 'map-missing'));
  assert.equal(r.stamped.length, 0);
  assert.equal(existsSync(join(lore, 'wiki', 'HOME.md')), true);
});

test('finalizeSync: artifacts whose module vanished are reported, not turned into half pages', async () => {
  const { lore } = setup();
  await seed(lore, lore ? join(lore, '..') : '', 'lib/a.js', SEGMENTS_A);
  // 从地图里删掉 a 模块
  const map = baseMap();
  map.modules = map.modules.filter(m => m.id !== 'lib/a.js');
  writeMapFile(lore, map);
  const r = finalizeSync(lore, '2026-12-05T08:00:00Z');
  assert.ok(r.issues.some(i => i.kind === 'module-missing' && i.page === 'lib/a.js'));
});

// ---------------------------------------------------------------------------
// CLI 形状兼容
// ---------------------------------------------------------------------------
test('CLI: sync plan prints JSON worklist; finalize and refresh keep working', async () => {
  const { root, lore } = setup();
  const planOut = execFileSync(process.execPath, ['lib/sync.js', 'plan', lore], { cwd: process.cwd() }).toString();
  const plan = JSON.parse(planOut);
  assert.ok(Array.isArray(plan.worklist));
  assert.ok(plan.worklist.some(w => w.page === 'lib/a.js'));

  await seed(lore, root, 'lib/a.js', SEGMENTS_A);
  execFileSync(process.execPath, ['lib/sync.js', 'finalize', lore], { cwd: process.cwd() });
  assert.equal(existsSync(join(lore, 'wiki', 'component', 'lib__a.js.md')), true);

  // refresh = map + finalize（post-commit 走这条），零 AI
  rmSync(join(lore, 'map.json'));
  execFileSync(process.execPath, ['lib/sync.js', 'refresh', lore], { cwd: process.cwd() });
  assert.equal(existsSync(join(lore, 'map.json')), true);
  assert.equal(existsSync(join(lore, 'wiki', 'HOME.md')), true);
});

test('CLI: sync finalize 输出 managed 跳过原因（受管资产默认不刷新，不静默）', () => {
  const { lore } = setup();
  const out = JSON.parse(execFileSync(process.execPath, ['lib/sync.js', 'finalize', lore], { cwd: process.cwd() }).toString());
  assert.deepEqual(out.managed, { skipped: ['AGENTS.md', '.mcp.json'], reason: 'resident.refresh=false' });
});

test('CLI: 非法 resident.refresh → finalize 退出码 1 且 issues 可见', () => {
  const { lore } = setup();
  writeFileSync(join(lore, 'config.yml'), 'resident:\n  refresh: nope\naxes:\n  component:\n    code_roots: [lib]\n');
  let err = null;
  try {
    execFileSync(process.execPath, ['lib/sync.js', 'finalize', lore], { cwd: process.cwd(), stdio: 'pipe' });
  } catch (e) { err = e; }
  assert.ok(err, 'expected non-zero exit for invalid config');
  const out = JSON.parse(err.stdout.toString());
  assert.ok(out.issues.some(i => i.kind === 'migrate-failed'));
  assert.match(JSON.stringify(out.issues), /invalid resident\.refresh/);
});

test('CLI: no args exits non-zero', () => {
  assert.throws(() => execFileSync(process.execPath, ['lib/sync.js'], { cwd: process.cwd(), stdio: 'pipe' }));
});

// ---------------------------------------------------------------------------
// t-90（计划 §7.44）：sync plan --out <file> —— 完整 JSON 原子写文件，stdout 只回一行小回执
// ---------------------------------------------------------------------------
function runSyncCli(args) {
  return spawnSync(process.execPath, ['lib/sync.js', ...args], { cwd: process.cwd(), encoding: 'utf8' });
}

test('CLI: sync plan --out writes full plan JSON to file; stdout is exactly one small receipt line', () => {
  const { lore } = setup();
  const dir = mkdtempSync(join(tmpdir(), 'lore-sync-out-'));
  try {
    // 父目录不存在也要自动建（--out 指向嵌套路径）。
    const outFile = join(dir, 'nested', 'plan.json');
    const res = runSyncCli(['plan', lore, '--out', outFile]);
    assert.equal(res.status, 0, res.stderr);
    const lines = res.stdout.trim().split(/\r?\n/);
    assert.equal(lines.length, 1, 'stdout 应恰为一行回执');
    const receipt = JSON.parse(lines[0]);
    assert.deepEqual(Object.keys(receipt).sort(), ['ai', 'out', 'worklist']);
    assert.equal(receipt.out, resolve(outFile));
    const plan = JSON.parse(readFileSync(outFile, 'utf8'));
    assert.ok(Array.isArray(plan.worklist));
    assert.equal(plan.worklist.length, 2);
    assert.deepEqual(plan.worklist.map(w => w.page).sort(), ['lib/a.js', 'lib/b.js']);
    // 回执数字来自 plan 文件本身：worklist 长度 / 其中 ai:true 的条数。
    assert.equal(receipt.worklist, plan.worklist.length);
    assert.equal(receipt.ai, plan.worklist.filter(w => w.ai === true).length);
    assert.equal(receipt.ai, plan.ai);
    // 同目录原子写：不残留 tmp 文件。
    assert.deepEqual(readdirSync(dirname(resolve(outFile))), ['plan.json']);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('CLI: sync plan without --out keeps printing the full plan JSON (old behavior unchanged)', () => {
  const { lore } = setup();
  const res = runSyncCli(['plan', lore]);
  assert.equal(res.status, 0, res.stderr);
  const plan = JSON.parse(res.stdout);
  assert.ok(Array.isArray(plan.worklist));
  assert.equal(plan.worklist.length, 2);
  assert.equal(plan.worklist.every(w => w.ai === true), true);
});

test('CLI: sync plan --out 缺值或 trim 后空串 → 用法错误（非零退出 + stderr，stdout 不打印 plan）', () => {
  const { lore } = setup();
  for (const tail of [['--out'], ['--out', ''], ['--out', '   '], ['--out', '--all']]) {
    const res = runSyncCli(['plan', lore, ...tail]);
    assert.notEqual(res.status, 0, '缺值/空串的 --out 必须非零退出');
    assert.match(res.stderr, /lore: sync plan --out requires <file>/);
    assert.equal(res.stdout.trim(), '', '用法错误不得改道 stdout');
  }
});

test('CLI: sync plan --all --out coexist (all reasons carried into the --out file and receipt)', () => {
  const { lore } = setup();
  const dir = mkdtempSync(join(tmpdir(), 'lore-sync-out-all-'));
  try {
    const outFile = join(dir, 'plan-all.json');
    const res = runSyncCli(['plan', lore, '--all', '--out', outFile]);
    assert.equal(res.status, 0, res.stderr);
    const lines = res.stdout.trim().split(/\r?\n/);
    assert.equal(lines.length, 1);
    const receipt = JSON.parse(lines[0]);
    const plan = JSON.parse(readFileSync(outFile, 'utf8'));
    assert.equal(plan.worklist.length, 2);
    assert.equal(plan.worklist.every(w => w.reason === 'all' && w.ai === true), true);
    assert.equal(receipt.out, resolve(outFile));
    assert.equal(receipt.worklist, 2);
    assert.equal(receipt.ai, 2);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('CLI: sync plan --out write failure → non-zero exit + human-readable stderr, no receipt', () => {
  const { lore } = setup();
  const dir = mkdtempSync(join(tmpdir(), 'lore-sync-out-fail-'));
  try {
    // 用一个普通文件占住父路径：mkdir/写入会失败（跨平台确定，不依赖权限位）。
    const blocker = join(dir, 'blocker');
    writeFileSync(blocker, 'not a directory');
    const outFile = join(blocker, 'plan.json');
    const res = runSyncCli(['plan', lore, '--out', outFile]);
    assert.notEqual(res.status, 0, '写文件失败必须非零退出');
    assert.match(res.stderr, /sync plan/i);
    assert.match(res.stderr, /--out/);
    assert.equal(res.stdout.trim(), '', '失败时不应打印成功回执');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('CLI: sync write --max-pages / --timeout 缺值与非法值 → 用法错误非零退出', () => {
  const { lore } = setup();
  const cases = [
    ['--max-pages'], ['--max-pages', ''], ['--max-pages', '   '], ['--max-pages', 'abc'], ['--max-pages', '0'], ['--max-pages', '-3'], ['--max-pages', 'Infinity'],
    ['--timeout'], ['--timeout', ''], ['--timeout', '   '], ['--timeout', 'abc'], ['--timeout', '0'], ['--timeout', '-1'], ['--timeout', 'Infinity'],
  ];
  for (const args of cases) {
    const res = runSyncCli(['write', lore, ...args]);
    assert.notEqual(res.status, 0, '非法参数必须非零退出：' + args.join(' '));
    assert.ok(res.stderr.includes(args[0]), 'stderr 要点名出错的旗标：' + args[0]);
    assert.match(res.stderr, /requires a finite positive number/);
    assert.match(res.stderr, /usage: node lib\/sync\.js/);
    assert.equal(res.stdout.trim(), '', '用法错误不应写任何结果 JSON');
  }
});

test('CLI: usage 列出 plan --all --out 与 write 的 --max-pages/--timeout 等入口', () => {
  const noArgs = runSyncCli([]);
  assert.notEqual(noArgs.status, 0);
  assert.match(noArgs.stderr, /plan \[--all\] \[--out <file>\]/);
  assert.match(noArgs.stderr, /write .*--max-pages <n>.*--timeout <ms>/);
  assert.match(noArgs.stderr, /finalize \[--with-ai\|--no-ai\]/);
  const unknown = runSyncCli(['bogus', 'x']);
  assert.notEqual(unknown.status, 0);
  assert.match(unknown.stderr, /write .*--max-pages <n>.*--timeout <ms>/);
});

// ---------------------------------------------------------------------------
// 既有导出保持兼容（confirm / shell 的交叉断言依赖）
// ---------------------------------------------------------------------------
test('renderDecisionHistory: empty placeholder + sorted bullets (unchanged contract)', () => {
  assert.equal(renderDecisionHistory([]), '暂无 journal 原子（跑 /lore:mine 补全）。');
  const out = renderDecisionHistory([
    { title: 'older', why: '', commit: 'aaaaaaa0', ts: '2026-05-01T00:00:00Z', kind: 'commit' },
    { title: 'newer', why: 'because', commit: 'bbbbbbb0', ts: '2026-06-01T00:00:00Z', kind: 'commit' },
  ]);
  assert.equal(out, '- **newer** — because (bbbbbbb, 2026-06-01)\n- **older** (aaaaaaa, 2026-05-01)');
});

test('foldJournal: token → sentinel region; hand-written sections untouched', () => {
  const text = '# C\n\n## Decision history\n\n{{LORE_JOURNAL}}\n\n## Cross-links\n';
  const out = foldJournal(text, '- **a** (2026-06-01)', { page: 'c.md', warn: () => {} });
  assert.match(out, /- \*\*a\*\* \(2026-06-01\)/);
  assert.doesNotMatch(out, /\{\{LORE_JOURNAL\}\}/);
  assert.match(out, /## Cross-links/);
  const hand = '# C\n\n## Decision history\n\n手写，不碰。\n';
  assert.equal(foldJournal(hand, '- **a**', { page: 'c.md', warn: () => {} }), hand);
});

test('stampFrontmatter: mechanical fields replaced, assemble metadata preserved', () => {
  const page = '---\ntitle: Lib\nsummary: s\nmodule: lib/a.js\nlayer: 0\ntour_step: 1\ncode_sha: old\n---\nbody\n';
  const out = stampFrontmatter(page, { codeSha: 'abc1234', lastUpdated: '2026-12-05', atoms: 2, commits: 1 });
  assert.match(out, /^code_sha: abc1234$/m);
  assert.match(out, /^last_updated: 2026-12-05$/m);
  assert.match(out, /^module: lib\/a\.js$/m);                  // 不被抹掉
  assert.match(out, /^layer: 0$/m);
  assert.match(out, /^tour_step: 1$/m);
  assert.match(out, /^atoms: 2$/m);
  assert.match(out, /^commits: 1$/m);
});

test('buildIndex: mechanical TOC for component pages', () => {
  const out = buildIndex({ component: [{ id: 'lib/a.js' }] });
  assert.match(out, /## Component/);
  assert.match(out, /- \[\[lib\/a\.js\]\]/);
});
