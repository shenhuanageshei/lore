// test/pipeline.test.js —— 流水线状态机 / 分批预算 / 术语表 / 首页 / 崩溃恢复（设计 §4.2-4.5）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { execFileSync } from 'node:child_process';
import {
  runStep, nextStepOf, skipStep, requestStop, recoverOnce, pipelineStatus,
  loadPipelineState, savePipelineState, pipelineStatePath, STEP_STATUSES,
} from '../lib/pipeline.js';
import { defaultSchedule, saveSchedule } from '../lib/schedule.js';

// 固定假时钟（Asia/Shanghai）：周一 20:00 闲时；周一 10:00 峰时；周二 20:00 次日闲时。
const OFFPEAK = new Date('2026-12-14T20:00:00+08:00');
const PEAK = new Date('2026-12-14T10:00:00+08:00');
const NEXT_DAY = new Date('2026-12-15T20:00:00+08:00');
const at = (d) => () => new Date(d.getTime());

const SEGMENTS = {
  summary: '这一页是示例模块',
  analogy: { metaphor: '把模块想成一只抽屉', breaksAt: '抽屉不会互相 import，模块会' },
  thirtySeconds: '三十秒能读懂的一段人话解释。',
  pitfalls: ['改动前先看调用方 @ lib/a.js'],
};
const SEG_TEXT = JSON.stringify(SEGMENTS);

function moduleOf(id) {
  return {
    id, sources: [id], extracted: true, language: 'js',
    layer: 0, layerName: '入口层', depth: 0, fanIn: 0, fanOut: 0,
    upstream: [], downstream: [], entryScore: 0, reasons: [],
  };
}
function mapFor(ids) {
  return {
    version: 1, generated: { at: '2026-12-14T00:00:00.000Z', sha: null },
    modules: ids.map(moduleOf), edges: [], entryPoints: [], tour: [], unresolved: [],
  };
}

// 首页材料（与 runner 测试同口径）：合规文案的每个词元都能在 README 里找到。
const HOME_SEGMENTS = {
  oneLiner: '把代码变成能读的活文档',
  painPoint: '新人读仓库时不知道从哪开始，也不知道为什么这么设计。',
  users: ['第一次读这个仓库的人', '维护它的开发者'],
  userFlow: [
    { title: '打开首页', desc: '先看一句话定位与它解决的痛点。' },
    { title: '读前 3 步', desc: '顺着阅读路线建立全局印象。' },
    { title: '点模块', desc: '在分层地图里看它用谁、谁用它。' },
    { title: '查决策', desc: '需要为什么时看决策史与锚点。' },
  ],
  dataFlow: [
    { title: '提交', desc: '一次 commit 触发决策捕获。' },
    { title: '记账本', desc: '决策原子追加进 journal。' },
    { title: '画地图', desc: '扫描源码算出模块与依赖。' },
    { title: '写四段', desc: '每个模块只写四小段人话。' },
  ],
};
const HOME_TEXT = JSON.stringify(HOME_SEGMENTS);
const HOME_README = '# demo\n\n' + [
  HOME_SEGMENTS.oneLiner, HOME_SEGMENTS.painPoint, ...HOME_SEGMENTS.users,
  ...HOME_SEGMENTS.userFlow.map(s => s.title + '：' + s.desc),
  ...HOME_SEGMENTS.dataFlow.map(s => s.title + '：' + s.desc),
].join('\n') + '\n';
const BAD_HOME_TEXT = JSON.stringify({
  ...HOME_SEGMENTS,
  painPoint: '甲乙丙丁戊己庚辛壬癸子丑寅卯辰巳午未申酉戌亥把代码变成文档，读完还是不知道为什么这么设计。',
});

function makeFixture(ids = ['lib/a.js'], { home = false, candidates = null } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'lore-pipe-'));
  execFileSync('git', ['init', '-q'], { cwd: root });
  execFileSync('git', ['config', 'user.email', 't@t'], { cwd: root });
  execFileSync('git', ['config', 'user.name', 't'], { cwd: root });
  for (let i = 0; i < ids.length; i += 1) {
    const id = ids[i];
    mkdirSync(dirname(join(root, id)), { recursive: true });
    writeFileSync(join(root, id), 'export const x' + i + ' = ' + i + ';\n');
  }
  if (home) {
    writeFileSync(join(root, 'README.md'), HOME_README);
    writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'demo', version: '1.0.0', description: '把代码变成活文档' }));
  }
  const lore = join(root, '.lore');
  mkdirSync(join(lore, '.state'), { recursive: true });
  writeFileSync(join(lore, 'config.yml'), 'axes:\n  component:\n    code_roots: [lib]\n');
  writeFileSync(join(lore, 'map.json'), JSON.stringify(mapFor(ids), null, 2) + '\n');
  if (candidates) {
    writeFileSync(join(lore, '.state', 'glossary-candidates.ndjson'),
      candidates.map(t => JSON.stringify({ term: t, ts: '2026-12-14T00:00:00.000Z', source: 'self-heal' })).join('\n') + '\n');
  }
  execFileSync('git', ['add', '.'], { cwd: root });
  execFileSync('git', ['commit', '-qm', 'init'], { cwd: root });
  return { root, lore, ids };
}
function cleanup(fx) { rmSync(fx.root, { recursive: true, force: true }); }

function okBackend(name = 'mcode', counter = null) {
  return {
    name, supportsSchema: true,
    rewriteSegments: async () => { if (counter) counter.calls += 1; return SEG_TEXT; },
  };
}
function homeBackend(onHome, name = 'mcode') {
  let calls = 0;
  const backend = {
    name, supportsSchema: true,
    rewriteSegments: async ({ page }) => {
      if (page?.id === 'home') { calls += 1; return onHome(calls); }
      return SEG_TEXT;
    },
  };
  return { backend, getCalls: () => calls };
}
function glossaryBackend(termsOut = null, opts = {}) {
  let calls = 0;
  const backend = {
    name: 'mcode', supportsSchema: true,
    rewriteSegments: async ({ prompt }) => {
      calls += 1;
      if (opts.retryOnce && calls === 1) return 'not json at all';
      const tail = String(prompt).split('术语（来源页面只是上下文，不要复述）：')[1] || '';
      const terms = tail.split('\n').map(l => l.trim()).filter(l => l.startsWith('- '))
        .map(l => l.slice(2).split('（')[0].trim()).filter(Boolean);
      const list = termsOut || terms;
      return JSON.stringify(list.map(t => ({ term: t, plain: '这是 ' + t + ' 的人话解释' })));
    },
  };
  return { backend, getCalls: () => calls };
}

test('状态机：新仓 nextStep 依次 glossary → plan → write → finalize → home → done，状态持久化重读一致', async () => {
  const fx = makeFixture(['lib/a.js', 'lib/b.js'], { home: true });
  try {
    const lore = fx.lore;
    assert.equal(nextStepOf(lore, { now: OFFPEAK }), 'glossary');
    let r = await runStep(lore, { step: 'glossary', now: OFFPEAK });
    assert.equal(r.ok, true);
    assert.equal(nextStepOf(lore, { now: OFFPEAK }), 'plan');
    r = await runStep(lore, { step: 'plan', now: OFFPEAK });
    assert.equal(r.ok, true);
    assert.equal(r.worklist.ai, 2);
    assert.equal(nextStepOf(lore, { now: OFFPEAK }), 'write');
    r = await runStep(lore, { step: 'write', now: OFFPEAK, writer: okBackend() });
    assert.equal(r.ok, true);
    assert.equal(r.done, 2);
    assert.equal(nextStepOf(lore, { now: OFFPEAK }), 'finalize');
    r = await runStep(lore, { step: 'finalize', now: OFFPEAK });
    assert.equal(r.ok, true);
    assert.equal(nextStepOf(lore, { now: OFFPEAK }), 'home');
    const hb = homeBackend((n) => HOME_TEXT);
    r = await runStep(lore, { step: 'home', now: OFFPEAK, writer: hb.backend });
    assert.equal(r.ok, true);
    assert.equal(hb.getCalls(), 1);
    assert.equal(nextStepOf(lore, { now: OFFPEAK }), 'done');
    // 状态持久化重读一致
    const s1 = loadPipelineState(lore);
    const raw = JSON.parse(readFileSync(pipelineStatePath(lore), 'utf8'));
    assert.equal(raw.version, 1);
    assert.equal(s1.stage, 'done');
    assert.equal(s1.steps.glossary.status, 'done');
    assert.equal(s1.steps.plan.status, 'done');
    assert.equal(s1.steps.write.status, 'done');
    assert.equal(s1.steps.finalize.status, 'done');
    assert.equal(s1.steps.home.status, 'done');
    assert.equal(s1.counters.day, '2026-12-14');
    assert.ok(s1.counters.calls >= 3, '写页 2 次 + 首页 1 次都计数');
    assert.equal(JSON.stringify(loadPipelineState(lore)), JSON.stringify(s1));
  } finally { cleanup(fx); }
});

test('跳过语义：skip glossary → nextStep 直接到 plan 且不回弹；rerun:true 复位并重新执行', async () => {
  const fx = makeFixture(['lib/a.js']);
  try {
    const lore = fx.lore;
    assert.equal(nextStepOf(lore, { now: OFFPEAK }), 'glossary');
    const sk = skipStep(lore, { step: 'glossary', now: OFFPEAK });
    assert.equal(sk.ok, true);
    assert.equal(sk.nextStep, 'plan');
    assert.equal(loadPipelineState(lore).steps.glossary.status, 'skipped');
    assert.equal(nextStepOf(lore, { now: OFFPEAK }), 'plan');
    assert.equal(nextStepOf(lore, { now: OFFPEAK }), 'plan', 'skipped 不回弹到 glossary');
    // rerun:true 显式复位再执行（零 AI glossary 无候选 → done）
    const r = await runStep(lore, { step: 'glossary', rerun: true, now: OFFPEAK });
    assert.equal(r.ok, true);
    assert.equal(loadPipelineState(lore).steps.glossary.status, 'done');
    // 跳过 plan 后 rerun:true 重新执行 plan
    skipStep(lore, { step: 'plan', now: OFFPEAK });
    assert.equal(loadPipelineState(lore).steps.plan.status, 'skipped');
    const p = await runStep(lore, { step: 'plan', rerun: true, now: OFFPEAK });
    assert.equal(p.ok, true);
    const st = loadPipelineState(lore);
    assert.equal(st.steps.plan.status, 'done');
    assert.ok(st.fingerprints && st.fingerprints.plan, 'plan 记录了输入指纹');
  } finally { cleanup(fx); }
});

test('输入变化复位 skipped：改 map.json（mtime/内容）后 skipped 步骤写回 todo', async () => {
  const fx = makeFixture(['lib/a.js']);
  try {
    const lore = fx.lore;
    // glossary 在 plan 之前：先跳过 glossary，再只跳过 plan（两者都是 skipped）
    skipStep(lore, { step: 'glossary', now: OFFPEAK });
    assert.equal(loadPipelineState(lore).steps.glossary.status, 'skipped');
    skipStep(lore, { step: 'plan', now: OFFPEAK });
    assert.equal(loadPipelineState(lore).steps.plan.status, 'skipped');
    // 给 map.json 追加一个换行（仍是合法 JSON，但 mtime/size 变化）
    appendFileSync(join(lore, 'map.json'), '\n');
    const next = nextStepOf(lore, { now: OFFPEAK });
    // map 是两者的输入：两个 skipped 都复位为 todo；按 §2.3 顺序 glossary 在 plan 之前，故下一步是 glossary
    assert.equal(next, 'glossary', 'map 输入变化后两个 skipped 都复位为 todo，下一步回到顺序最前的 glossary');
    const resetState = loadPipelineState(lore);
    assert.equal(resetState.steps.glossary.status, 'todo');
    assert.equal(resetState.steps.plan.status, 'todo');
    // 单独跳过 glossary 后改 map.json，glossary 同样复位为 todo
    skipStep(lore, { step: 'glossary', now: OFFPEAK });
    assert.equal(loadPipelineState(lore).steps.glossary.status, 'skipped');
    appendFileSync(join(lore, 'map.json'), '\n');
    nextStepOf(lore, { now: OFFPEAK });
    assert.equal(loadPipelineState(lore).steps.glossary.status, 'todo');
  } finally { cleanup(fx); }
});

test('崩溃恢复：预置 running 批次/步骤且无活动任务 → recoverOnce 改 interrupted + failed，之后可开新批', async () => {
  const fx = makeFixture(['lib/a.js', 'lib/b.js']);
  try {
    const lore = fx.lore;
    writeFileSync(join(lore, 'glossary.json'), JSON.stringify({ version: 1, terms: [] }) + '\n');
    const seeded = loadPipelineState(lore);
    seeded.steps.glossary = { status: 'done', at: '2026-12-14T11:00:00.000Z', summary: 'ok', error: null };
    seeded.steps.plan = { status: 'done', at: '2026-12-14T11:01:00.000Z', summary: 'ok', error: null };
    seeded.steps.write = { status: 'running', at: '2026-12-14T11:02:00.000Z', summary: '写第 2 页', error: null };
    seeded.batch = {
      id: 'write-old', kind: 'write', status: 'running', startedAt: '2026-12-14T11:02:00.000Z',
      pages: ['lib/a.js', 'lib/b.js'], done: 1, failed: 0, calls: 1, consecutiveFailed: 0,
      stopRequested: false, stopReason: null,
    };
    seeded.counters = { day: '2026-12-14', calls: 1 };
    savePipelineState(lore, seeded);
    assert.equal(loadPipelineState(lore).batch.status, 'running');
    const rec = recoverOnce(lore, { now: OFFPEAK });
    assert.equal(rec.recovered, true);
    const after = loadPipelineState(lore);
    assert.equal(after.batch.status, 'interrupted');
    assert.equal(after.batch.stopReason, 'server-restarted');
    assert.equal(after.steps.write.status, 'failed');
    assert.equal(after.steps.write.error, '服务重启，批次中断');
    // 幂等：再调一次不再变化
    const rec2 = recoverOnce(lore, { now: OFFPEAK });
    assert.equal(rec2.recovered, false);
    // 之后允许开新批（不再 busy）：显式跑 write 成功
    let wrote = 0;
    const backend = { name: 'mcode', supportsSchema: true, rewriteSegments: async () => { wrote += 1; return SEG_TEXT; } };
    const r = await runStep(lore, { step: 'write', now: OFFPEAK, writer: backend });
    assert.equal(r.ok, true);
    // 以磁盘为准：预置状态里的 done:1 没有对应 write 产物，重算 worklist 后 a.js / b.js 都待写，本批写 2 页
    assert.equal(r.done, 2);
    assert.ok(wrote >= 1);
    const fresh = loadPipelineState(lore);
    assert.equal(fresh.batch.status, 'done');
    assert.notEqual(fresh.batch.id, 'write-old');
    assert.equal(fresh.steps.write.status, 'done');
  } finally { cleanup(fx); }
});

test('分批写页：默认每批 5 页成功 → calls=5、done=5、status=done；仍剩工作项时 nextStep 继续 write', async () => {
  const ids = Array.from({ length: 8 }, (_, i) => 'lib/m' + i + '.js');
  const fx = makeFixture(ids);
  try {
    const lore = fx.lore;
    // 先完成 glossary（无候选 → 零调用 done），否则按 §2.3 顺序 glossary 优先于 plan/write
    const g = await runStep(lore, { step: 'glossary', now: OFFPEAK });
    assert.equal(g.ok, true);
    assert.equal(g.calls, 0);
    const p = await runStep(lore, { step: 'plan', now: OFFPEAK });
    assert.equal(p.ok, true);
    assert.equal(nextStepOf(lore, { now: OFFPEAK }), 'write');
    const counter = { calls: 0 };
    const r1 = await runStep(lore, { step: 'write', now: OFFPEAK, writer: okBackend('mcode', counter) });
    assert.equal(r1.ok, true);
    assert.equal(r1.batch.status, 'done');
    assert.equal(r1.batch.pages.length, 5);
    assert.equal(r1.batch.done, 5);
    assert.equal(r1.batch.failed, 0);
    assert.equal(r1.batch.calls, 5);
    assert.equal(counter.calls, 5);
    assert.equal(loadPipelineState(lore).counters.calls, 5);
    assert.equal(nextStepOf(lore, { now: OFFPEAK }), 'write', '还剩 3 页 → 仍是 write');
    const r2 = await runStep(lore, { step: 'write', now: OFFPEAK, writer: okBackend('mcode', counter) });
    assert.equal(r2.batch.done, 3);
    assert.equal(r2.batch.calls, 3);
    assert.equal(r2.batch.status, 'done');
    assert.equal(loadPipelineState(lore).counters.calls, 8);
    assert.equal(nextStepOf(lore, { now: OFFPEAK }), 'finalize', 'ai worklist 为空 → finalize');
  } finally { cleanup(fx); }
});

test('连续失败停批：每页都失败 → 连续 2 页失败提前停，reason=consecutive-failures，calls=2', async () => {
  const ids = Array.from({ length: 6 }, (_, i) => 'lib/f' + i + '.js');
  const fx = makeFixture(ids);
  try {
    const lore = fx.lore;
    await runStep(lore, { step: 'plan', now: OFFPEAK });
    let calls = 0;
    const backend = { name: 'mcode', supportsSchema: true, rewriteSegments: async () => { calls += 1; throw new Error('backend exploded'); } };
    const r = await runStep(lore, { step: 'write', now: OFFPEAK, writer: backend });
    assert.equal(r.stopReason, 'consecutive-failures');
    assert.equal(r.batch.status, 'stopped');
    assert.equal(r.batch.calls, 2);
    assert.equal(r.batch.done, 0);
    assert.equal(r.batch.failed, 2);
    assert.equal(r.batch.consecutiveFailed, 2);
    assert.equal(calls, 2);
    assert.equal(loadPipelineState(lore).counters.calls, 2);
    assert.equal(loadPipelineState(lore).steps.write.status, 'failed');
  } finally { cleanup(fx); }
});

test('写页重试口径：第 1 页首次 schema 失败、重试成功 → calls=2、done=1、consecutiveFailed=0', async () => {
  const fx = makeFixture(['lib/a.js']);
  try {
    const lore = fx.lore;
    await runStep(lore, { step: 'plan', now: OFFPEAK });
    let calls = 0;
    const backend = {
      name: 'mcode', supportsSchema: true,
      rewriteSegments: async () => {
        calls += 1;
        if (calls === 1) return JSON.stringify({ summary: '只有一句话' });
        return SEG_TEXT;
      },
    };
    const r = await runStep(lore, { step: 'write', now: OFFPEAK, writer: backend });
    assert.equal(calls, 2, '失败那次 + 重试成功那次都计数');
    assert.equal(r.batch.calls, 2);
    assert.equal(r.batch.done, 1);
    assert.equal(r.batch.failed, 0);
    assert.equal(r.batch.consecutiveFailed, 0);
    assert.equal(r.batch.status, 'done');
    assert.equal(loadPipelineState(lore).counters.calls, 2);
    assert.equal(loadPipelineState(lore).steps.write.status, 'done');
  } finally { cleanup(fx); }
});

test('每批调用硬上限：pages=20 / maxCalls=12 → 到 12 次停 reason=batch-calls（force 不覆盖）', async () => {
  const ids = Array.from({ length: 15 }, (_, i) => 'lib/c' + i + '.js');
  const fx = makeFixture(ids);
  try {
    const lore = fx.lore;
    const cfg = defaultSchedule();
    cfg.batch = { pages: 20, maxCalls: 12, consecutiveFailures: 2, dailyCap: 60 };
    saveSchedule(lore, cfg);
    await runStep(lore, { step: 'plan', now: OFFPEAK });
    let calls = 0;
    const backend = { name: 'mcode', supportsSchema: true, rewriteSegments: async () => { calls += 1; return SEG_TEXT; } };
    const r = await runStep(lore, { step: 'write', now: OFFPEAK, writer: backend });
    assert.equal(r.stopReason, 'batch-calls');
    assert.equal(r.batch.status, 'stopped');
    assert.equal(r.batch.calls, 12);
    assert.equal(r.batch.done, 12);
    assert.equal(calls, 12);
    // force:true 也不越过批次硬上限
    const fx2 = makeFixture(Array.from({ length: 5 }, (_, i) => 'lib/h' + i + '.js'));
    try {
      const cfg2 = defaultSchedule();
      cfg2.batch = { pages: 20, maxCalls: 2, consecutiveFailures: 2, dailyCap: 60 };
      saveSchedule(fx2.lore, cfg2);
      await runStep(fx2.lore, { step: 'plan', now: OFFPEAK });
      let calls2 = 0;
      const b2 = { name: 'mcode', supportsSchema: true, rewriteSegments: async () => { calls2 += 1; return SEG_TEXT; } };
      const r2 = await runStep(fx2.lore, { step: 'write', now: OFFPEAK, force: true, writer: b2 });
      assert.equal(r2.stopReason, 'batch-calls');
      assert.equal(r2.batch.calls, 2);
      assert.equal(calls2, 2);
    } finally { cleanup(fx2); }
  } finally { cleanup(fx); }
});

test('stop：当前页完成后停，已完成页保留、未写页不写；batch.status=stopped', async () => {
  const fx = makeFixture(['lib/a.js', 'lib/b.js']);
  try {
    const lore = fx.lore;
    await runStep(lore, { step: 'plan', now: OFFPEAK });
    let release; const gate = new Promise(res => { release = res; });
    let startedResolve; const started = new Promise(res => { startedResolve = res; });
    const backend = {
      name: 'mcode', supportsSchema: true,
      rewriteSegments: async () => { if (startedResolve) { const f = startedResolve; startedResolve = null; f(); } await gate; return SEG_TEXT; },
    };
    const p = runStep(lore, { step: 'write', now: OFFPEAK, writer: backend });
    await started;
    const stop = requestStop(lore, { now: OFFPEAK });
    assert.equal(stop.ok, true);
    assert.equal(stop.stopRequested, true);
    release();
    const r = await p;
    assert.equal(r.stopReason, 'stopped');
    assert.equal(r.batch.status, 'stopped');
    assert.equal(r.batch.done, 1);
    assert.equal(r.batch.calls, 1);
    const st = loadPipelineState(lore);
    assert.equal(st.batch.stopRequested, true);
    assert.equal(st.batch.stopReason, 'stopped');
    // 已写页保留（四段产物在盘），未写页没有产物
    const artDir = join(lore, '.state', 'write', 'lib');
    assert.equal(existsSync(join(artDir, 'a.js.json')), true);
    assert.equal(existsSync(join(artDir, 'b.js.json')), false);
  } finally { cleanup(fx); }
});

test('glossary：每批 ≤3 词一次调用；7 个候选 → 3 次调用，术语表 7 条', async () => {
  const terms = ['术语甲', '术语乙', '术语丙', '术语丁', '术语戊', '术语己', '术语庚'];
  const fx = makeFixture(['lib/a.js'], { candidates: terms });
  try {
    const lore = fx.lore;
    const gb = glossaryBackend();
    const r = await runStep(lore, { step: 'glossary', now: OFFPEAK, writer: gb.backend });
    assert.equal(r.ok, true);
    assert.equal(gb.getCalls(), 3, '3 + 3 + 1 → 3 次写手调用');
    assert.equal(r.batch.calls, 3);
    assert.equal(r.batch.done, 7);
    assert.equal(r.batch.status, 'done');
    const g = JSON.parse(readFileSync(join(lore, 'glossary.json'), 'utf8'));
    assert.equal(g.terms.length, 7);
    assert.ok(g.terms.every(t => t.term && typeof t.plain === 'string' && t.plain.trim()));
    assert.equal(loadPipelineState(lore).counters.calls, 3);
    assert.equal(loadPipelineState(lore).steps.glossary.status, 'done');
  } finally { cleanup(fx); }
});

test('glossary：单批非法 JSON 重试也计数（失败 1 次 + 重试成功 1 次 = calls 2）', async () => {
  const fx = makeFixture(['lib/a.js'], { candidates: ['术语甲'] });
  try {
    const lore = fx.lore;
    const gb = glossaryBackend(null, { retryOnce: true });
    const r = await runStep(lore, { step: 'glossary', now: OFFPEAK, writer: gb.backend });
    assert.equal(r.ok, true);
    assert.equal(gb.getCalls(), 2);
    assert.equal(r.batch.calls, 2);
    assert.equal(loadPipelineState(lore).counters.calls, 2);
    const g = JSON.parse(readFileSync(join(lore, 'glossary.json'), 'utf8'));
    assert.equal(g.terms.length, 1);
    assert.equal(g.terms[0].term, '术语甲');
  } finally { cleanup(fx); }
});

test('glossary：dailyCap=2 → 中途停在 daily-cap，已完成词保留', async () => {
  const terms = ['术语甲', '术语乙', '术语丙', '术语丁', '术语戊', '术语己', '术语庚'];
  const fx = makeFixture(['lib/a.js'], { candidates: terms });
  try {
    const lore = fx.lore;
    const cfg = defaultSchedule();
    cfg.batch = { pages: 5, maxCalls: 12, consecutiveFailures: 2, dailyCap: 2 };
    saveSchedule(lore, cfg);
    const gb = glossaryBackend();
    const r = await runStep(lore, { step: 'glossary', now: OFFPEAK, writer: gb.backend });
    assert.equal(r.ok, false);
    assert.equal(r.stopReason, 'daily-cap');
    assert.equal(r.batch.status, 'stopped');
    assert.equal(r.batch.calls, 2);
    assert.equal(gb.getCalls(), 2);
    assert.equal(r.batch.done, 6);
    const g = JSON.parse(readFileSync(join(lore, 'glossary.json'), 'utf8'));
    assert.equal(g.terms.length, 6, '前两批 6 个词保留，第 3 批未调用');
    assert.equal(loadPipelineState(lore).counters.calls, 2);
    assert.equal(loadPipelineState(lore).steps.glossary.status, 'failed');
    // 再手动跑（无 force）在开始闸被日上限拦住，零调用
    const gb2 = glossaryBackend();
    const blocked = await runStep(lore, { step: 'glossary', now: OFFPEAK, writer: gb2.backend });
    assert.equal(blocked.ok, false);
    assert.equal(blocked.reason, 'daily-cap');
    assert.equal(gb2.getCalls(), 0);
  } finally { cleanup(fx); }
});

test('首页：1 次调用计数；两段式（中文覆盖率失败后重试）2 次调用也计数', async () => {
  const fx1 = makeFixture(['lib/a.js'], { home: true });
  try {
    const hb = homeBackend(() => HOME_TEXT);
    const r = await runStep(fx1.lore, { step: 'home', now: OFFPEAK, writer: hb.backend });
    assert.equal(r.ok, true);
    assert.equal(r.batch.calls, 1);
    assert.equal(r.calls, 1);
    const st = loadPipelineState(fx1.lore);
    assert.equal(st.counters.calls, 1);
    assert.equal(st.steps.home.status, 'done');
  } finally { cleanup(fx1); }

  const fx2 = makeFixture(['lib/a.js'], { home: true });
  try {
    const hb = homeBackend((n) => (n === 1 ? BAD_HOME_TEXT : HOME_TEXT));
    const r = await runStep(fx2.lore, { step: 'home', now: OFFPEAK, writer: hb.backend });
    assert.equal(r.ok, true);
    assert.equal(hb.getCalls(), 2, '两段式第二次调用');
    assert.equal(r.batch.calls, 2);
    assert.equal(loadPipelineState(fx2.lore).counters.calls, 2);
    assert.equal(loadPipelineState(fx2.lore).steps.home.status, 'done');
  } finally { cleanup(fx2); }
});

test('预算：dailyCap=2 第 3 次调用被拦 reason=daily-cap、force:true 可越过；dailyCap=0 不拦；次日计数重置', async () => {
  const ids = Array.from({ length: 5 }, (_, i) => 'lib/d' + i + '.js');
  // dailyCap=2：写 2 页后停（没有发生第 3 次调用）；再次不带 force 被开始闸拦住。
  const fx = makeFixture(ids);
  try {
    const lore = fx.lore;
    const cfg = defaultSchedule();
    cfg.batch = { pages: 5, maxCalls: 12, consecutiveFailures: 2, dailyCap: 2 };
    saveSchedule(lore, cfg);
    await runStep(lore, { step: 'plan', now: OFFPEAK });
    let calls = 0;
    const mk = () => ({ name: 'mcode', supportsSchema: true, rewriteSegments: async () => { calls += 1; return SEG_TEXT; } });
    const r1 = await runStep(lore, { step: 'write', now: OFFPEAK, writer: mk() });
    assert.equal(r1.stopReason, 'daily-cap');
    assert.equal(r1.batch.done, 2);
    assert.equal(r1.batch.calls, 2);
    assert.equal(calls, 2);
    const r2 = await runStep(lore, { step: 'write', now: OFFPEAK, writer: mk() });
    assert.equal(r2.ok, false);
    assert.equal(r2.reason, 'daily-cap');
    assert.equal(calls, 2, '第 3 次调用被开始闸拦住，零写手调用');
    // force:true 可越过每日上限
    const r3 = await runStep(lore, { step: 'write', now: OFFPEAK, force: true, writer: mk() });
    assert.equal(r3.ok, true);
    assert.equal(r3.batch.done, 3);
    assert.equal(calls, 5);
    assert.equal(loadPipelineState(lore).counters.calls, 5);
    // 次日（假时钟）计数按 Asia/Shanghai 日历日重置为 0
    const stNext = pipelineStatus(lore, { now: NEXT_DAY });
    assert.equal(stNext.counters.day, '2026-12-15');
    assert.equal(stNext.counters.calls, 0);
    assert.equal(stNext.todayCalls, 0);
  } finally { cleanup(fx); }

  // dailyCap=0 不拦：5 页一路写完，不进 daily-cap
  const fx0 = makeFixture(ids);
  try {
    const lore = fx0.lore;
    const cfg = defaultSchedule();
    cfg.batch = { pages: 5, maxCalls: 12, consecutiveFailures: 2, dailyCap: 0 };
    saveSchedule(lore, cfg);
    await runStep(lore, { step: 'plan', now: OFFPEAK });
    let calls = 0;
    const backend = { name: 'mcode', supportsSchema: true, rewriteSegments: async () => { calls += 1; return SEG_TEXT; } };
    const r = await runStep(lore, { step: 'write', now: OFFPEAK, writer: backend });
    assert.equal(r.ok, true);
    assert.equal(r.stopReason, null);
    assert.equal(r.batch.done, 5);
    assert.equal(r.batch.calls, 5);
    assert.equal(calls, 5);
    assert.equal(loadPipelineState(lore).counters.calls, 5);
  } finally { cleanup(fx0); }
});

test('峰时闸：峰时非 force → ok:false reason=peak nextOffPeakAt，零写手调用；force:true 可跑', async () => {
  const fx = makeFixture(['lib/a.js']);
  try {
    const lore = fx.lore;
    await runStep(lore, { step: 'plan', now: OFFPEAK });
    let calls = 0;
    const backend = { name: 'mcode', supportsSchema: true, rewriteSegments: async () => { calls += 1; return SEG_TEXT; } };
    const blocked = await runStep(lore, { step: 'write', now: PEAK, writer: backend });
    assert.equal(blocked.ok, false);
    assert.equal(blocked.reason, 'peak');
    assert.equal(new Date(blocked.nextOffPeakAt).toISOString(), new Date('2026-12-14T12:00:00+08:00').toISOString());
    assert.ok(typeof blocked.message === 'string' && blocked.message.length > 0);
    assert.equal(calls, 0, '峰时零写手调用');
    assert.equal(existsSync(join(lore, '.state', 'write', 'lib', 'a.js.json')), false);
    const forced = await runStep(lore, { step: 'write', now: PEAK, force: true, writer: backend });
    assert.equal(forced.ok, true);
    assert.equal(forced.batch.done, 1);
    assert.equal(calls, 1);
    assert.equal(existsSync(join(lore, '.state', 'write', 'lib', 'a.js.json')), true);
  } finally { cleanup(fx); }
});

test('pipelineStatus：纯只读（不创建/不改写 pipeline.json），含步骤/worklist/闲峰/下一闲时/配置摘要', async () => {
  const fx = makeFixture(['lib/a.js', 'lib/b.js']);
  try {
    const lore = fx.lore;
    assert.equal(existsSync(pipelineStatePath(lore)), false);
    const st0 = pipelineStatus(lore, { now: PEAK });
    assert.equal(existsSync(pipelineStatePath(lore)), false, 'GET 永不写盘');
    assert.equal(st0.nextStep, 'glossary');
    assert.ok(st0.steps && st0.steps.glossary && st0.steps.home);
    assert.equal(st0.worklist.total, 2);
    assert.equal(st0.worklist.ai, 2);
    assert.equal(st0.offPeak, false);
    assert.equal(st0.peak, true);
    assert.equal(new Date(st0.nextOffPeakAt).toISOString(), new Date('2026-12-14T12:00:00+08:00').toISOString());
    assert.equal(st0.schedule.timezone, 'Asia/Shanghai');
    assert.deepEqual(st0.schedule.batch, { pages: 5, maxCalls: 12, consecutiveFailures: 2, dailyCap: 60 });
    // 有状态文件时：连续 GET 不改字节
    savePipelineState(lore, loadPipelineState(lore));
    const before = readFileSync(pipelineStatePath(lore), 'utf8');
    pipelineStatus(lore, { now: PEAK });
    pipelineStatus(lore, { now: OFFPEAK });
    const after = readFileSync(pipelineStatePath(lore), 'utf8');
    assert.equal(after, before, 'pipelineStatus 零副作用');
  } finally { cleanup(fx); }
});

test('pipelineStatus 缓存（t-95 #1）：相同输入连续两次调用第二次不再 spawn git；输入变化后重建快照', async () => {
  const fx = makeFixture(['lib/a.js', 'lib/b.js']);
  try {
    const lore = fx.lore;
    let gitCalls = 0;
    const gitExec = (...args) => { gitCalls += 1; return execFileSync(...args); };
    const first = pipelineStatus(lore, { now: OFFPEAK, gitExec });
    const afterFirst = gitCalls;
    assert.ok(afterFirst > 0, '缓存未命中时会读 git');
    const second = pipelineStatus(lore, { now: OFFPEAK, gitExec });
    assert.equal(gitCalls, afterFirst, '相同输入第二次命中快照缓存：零 git spawn');
    assert.equal(second.nextStep, first.nextStep);
    assert.equal(second.worklist.total, first.worklist.total);
    assert.equal(second.remainingAi, first.remainingAi);
    // 输入变化（map.json 指纹变）→ 签名变 → 重建快照（会再次探 git）
    appendFileSync(join(lore, 'map.json'), '\n');
    pipelineStatus(lore, { now: OFFPEAK, gitExec });
    assert.ok(gitCalls > afterFirst, '输入变化后缓存失效并重新读取');
  } finally { cleanup(fx); }
});

test('批满不误判（t-95 #2）：pages=maxCalls 且全成功 → batch done、步骤 done、无 stopReason（write 与 glossary）', async () => {
  const fx = makeFixture(['lib/a.js', 'lib/b.js']);
  try {
    const lore = fx.lore;
    const cfg = defaultSchedule();
    cfg.batch = { pages: 2, maxCalls: 2, consecutiveFailures: 2, dailyCap: 60 };
    saveSchedule(lore, cfg);
    await runStep(lore, { step: 'plan', now: OFFPEAK });
    let calls = 0;
    const backend = { name: 'mcode', supportsSchema: true, rewriteSegments: async () => { calls += 1; return SEG_TEXT; } };
    const r = await runStep(lore, { step: 'write', now: OFFPEAK, writer: backend });
    assert.equal(calls, 2);
    assert.equal(r.batch.done, 2);
    assert.equal(r.batch.calls, 2);
    assert.equal(r.batch.status, 'done');
    assert.equal(r.stopReason, null);
    assert.equal(loadPipelineState(lore).steps.write.status, 'done');
  } finally { cleanup(fx); }

  const terms = ['术语甲', '术语乙', '术语丙'];
  const fxg = makeFixture(['lib/a.js'], { candidates: terms });
  try {
    const lore = fxg.lore;
    const cfg = defaultSchedule();
    cfg.batch = { pages: 5, maxCalls: 1, consecutiveFailures: 2, dailyCap: 60 };
    saveSchedule(lore, cfg);
    const gb = glossaryBackend();
    const r = await runStep(lore, { step: 'glossary', now: OFFPEAK, writer: gb.backend });
    assert.equal(gb.getCalls(), 1, '3 个词恰为一批 = 1 次调用 = maxCalls');
    assert.equal(r.ok, true);
    assert.equal(r.batch.status, 'done');
    assert.equal(r.batch.calls, 1);
    assert.equal(r.stopReason, null);
    assert.equal(loadPipelineState(lore).steps.glossary.status, 'done');
    assert.equal(readGlossaryFromFixture(lore).terms.length, 3);
  } finally { cleanup(fxg); }
});

function readGlossaryFromFixture(lore) { return JSON.parse(readFileSync(join(lore, 'glossary.json'), 'utf8')); }

test('aborted 传播（t-95 #3）：写页越界返回 aborted → 停止后续页、批次 stopped、步骤 failed 带原因', async () => {
  const fx = makeFixture(['lib/a.js', 'lib/b.js']);
  try {
    const lore = fx.lore;
    await runStep(lore, { step: 'plan', now: OFFPEAK });
    let calls = 0;
    const backend = {
      name: 'mcode', supportsSchema: true,
      rewriteSegments: async () => {
        calls += 1;
        // 写手越过 .lore/ 改源码 → writePage 的越界闸抛 BoundaryChangeError → writeSync 返回 aborted
        writeFileSync(join(fx.root, 'lib', 'a.js'), 'export const x = 999;\n');
        return SEG_TEXT;
      },
    };
    const r = await runStep(lore, { step: 'write', now: OFFPEAK, writer: backend });
    assert.equal(calls, 1, 'aborted 后不再写第二页');
    assert.equal(r.stopReason, 'aborted');
    assert.equal(r.batch.status, 'stopped');
    assert.equal(r.batch.stopReason, 'aborted');
    assert.equal(r.batch.done, 0);
    assert.equal(r.batch.failed, 1);
    const st = loadPipelineState(lore);
    assert.equal(st.steps.write.status, 'failed');
    assert.match(String(st.steps.write.error), /out-of-bound|aborted/);
    assert.equal(existsSync(join(lore, '.state', 'write', 'lib', 'b.js.json')), false);
  } finally { cleanup(fx); }
});

test('库层单飞（t-95 #8）：已有活动任务时 runStep 直接返回 {ok:false, reason:"busy"}，不覆盖状态、不调写手', async () => {
  const fx = makeFixture(['lib/a.js', 'lib/b.js']);
  try {
    const lore = fx.lore;
    await runStep(lore, { step: 'plan', now: OFFPEAK });
    let release; const gate = new Promise(res => { release = res; });
    let startedResolve; const started = new Promise(res => { startedResolve = res; });
    let firstCalls = 0;
    const blocking = {
      name: 'mcode', supportsSchema: true,
      rewriteSegments: async () => { firstCalls += 1; if (startedResolve) { startedResolve(); startedResolve = null; } await gate; return SEG_TEXT; },
    };
    const p1 = runStep(lore, { step: 'write', now: OFFPEAK, writer: blocking });
    await started;
    let secondCalls = 0;
    const second = { name: 'mcode', supportsSchema: true, rewriteSegments: async () => { secondCalls += 1; return SEG_TEXT; } };
    const busy = await runStep(lore, { step: 'write', now: OFFPEAK, writer: second });
    assert.equal(busy.ok, false);
    assert.equal(busy.reason, 'busy');
    assert.equal(secondCalls, 0, 'busy 拒绝零调用');
    // 被拒的第二次调用不应改写进行中的 state（批次仍 running / 仍是 first 的批次）
    const during = loadPipelineState(lore);
    assert.equal(during.batch.status, 'running');
    release();
    const r1 = await p1;
    assert.equal(r1.ok, true);
    assert.equal(r1.batch.status, 'done');
    assert.equal(firstCalls, 2);
  } finally { cleanup(fx); }
});

test('glossary 派生 done + interrupted 枚举（t-95 #10）：glossary.json 已存在但未跑过 → stepsEffective=done，磁盘态不变', () => {
  const fx = makeFixture(['lib/a.js']);
  try {
    const lore = fx.lore;
    assert.ok(STEP_STATUSES.includes('interrupted'), 'STEP_STATUSES 与设计 schema 一致');
    assert.ok(STEP_STATUSES.includes('running'));
    writeFileSync(join(lore, 'glossary.json'), JSON.stringify({ version: 1, terms: [] }) + '\n');
    assert.equal(loadPipelineState(lore).steps.glossary.status, 'todo');
    const st = pipelineStatus(lore, { now: OFFPEAK });
    assert.equal(st.steps.glossary.status, 'todo', 'steps 保留磁盘原样');
    assert.equal(st.stepsEffective.glossary.status, 'done', '派生视图显示 done');
    assert.equal(st.effectiveStatuses.glossary, 'done');
    assert.equal(existsSync(pipelineStatePath(lore)), false, '视图不写盘');
  } finally { cleanup(fx); }
});

test('视图不改写磁盘态（t-95 #11）：输入变化复位只出现在 stepsEffective / effectiveStatuses，steps 仍是磁盘 skipped', async () => {
  const fx = makeFixture(['lib/a.js']);
  try {
    const lore = fx.lore;
    nextStepOf(lore, { now: OFFPEAK });
    skipStep(lore, { step: 'plan', now: OFFPEAK });
    assert.equal(loadPipelineState(lore).steps.plan.status, 'skipped');
    const before = readFileSync(pipelineStatePath(lore), 'utf8');
    appendFileSync(join(lore, 'map.json'), '\n');
    const st = pipelineStatus(lore, { now: OFFPEAK });
    assert.equal(readFileSync(pipelineStatePath(lore), 'utf8'), before, 'GET 永不写盘');
    assert.equal(st.steps.plan.status, 'skipped', 'steps 保留磁盘原样');
    assert.equal(st.stepsEffective.plan.status, 'todo', '输入变化复位在派生视图可见');
    assert.equal(st.effectiveStatuses.plan, 'todo');
  } finally { cleanup(fx); }
});
