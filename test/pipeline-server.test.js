// test/pipeline-server.test.js —— 流水线 HTTP 端点 / 后台任务 / 闸门 + runner 自动档峰谷闸。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { createServer, createPortalServer } from '../server.js';
import { pipelineStatePath, loadPipelineState, savePipelineState } from '../lib/pipeline.js';
import { defaultSchedule, saveSchedule, resolveSchedule } from '../lib/schedule.js';
import { shouldRunAuto, tickAuto, runAuto } from '../lib/runner.js';
import { writeAutoPending, readAutoPending, readAutoRuns } from '../lib/syncstate.js';

const OFFPEAK_MS = new Date('2026-12-14T20:00:00+08:00').getTime();
const PEAK_MS = new Date('2026-12-14T10:00:00+08:00').getTime();
const OFFPEAK_DATE = new Date(OFFPEAK_MS);
const PEAK_DATE = new Date(PEAK_MS);
const NEXT_OFFPEAK_ISO = new Date('2026-12-14T12:00:00+08:00').toISOString();

const sleep = ms => new Promise(res => setTimeout(res, ms));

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

function makeRepo(ids = ['lib/a.js'], { candidates = null } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'lore-pipe-srv-'));
  execFileSync('git', ['init', '-q'], { cwd: root });
  execFileSync('git', ['config', 'user.email', 't@t'], { cwd: root });
  execFileSync('git', ['config', 'user.name', 't'], { cwd: root });
  for (let i = 0; i < ids.length; i += 1) {
    const id = ids[i];
    mkdirSync(dirname(join(root, id)), { recursive: true });
    writeFileSync(join(root, id), 'export const x' + i + ' = ' + i + ';\n');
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
  return { root, lore };
}

function listen(server) {
  return new Promise(res => server.listen(0, '127.0.0.1', () => res(server.address().port)));
}
function okBackend(name = 'mcode', counter = null) {
  return {
    name, supportsSchema: true,
    rewriteSegments: async () => { if (counter) counter.calls += 1; return SEG_TEXT; },
  };
}
async function jsonFetch(url, method = 'GET', body = undefined) {
  const r = await fetch(url, {
    method,
    headers: body === undefined ? undefined : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: r.status, body: await r.json(), headers: r.headers };
}
async function waitPipeline(port, pred, timeoutMs = 15000) {
  const start = Date.now();
  let last = null;
  while (Date.now() - start < timeoutMs) {
    last = (await jsonFetch('http://127.0.0.1:' + port + '/api/pipeline')).body;
    if (pred(last)) return last;
    await sleep(10);
  }
  throw new Error('waitPipeline timeout; last=' + JSON.stringify(last));
}

test('GET/PUT /api/pipeline/schedule：默认值读回；PUT 非法（时区/start>=end/坏日期）→ 400 人话；合法保存并读回', async () => {
  const fx = makeRepo();
  const server = createServer(fx.lore, { now: () => OFFPEAK_MS });
  const port = await listen(server);
  const base = 'http://127.0.0.1:' + port;
  try {
    const got = await jsonFetch(base + '/api/pipeline/schedule');
    assert.equal(got.status, 200);
    assert.equal(got.body.writers.dsh.timezone, 'Asia/Shanghai');
    assert.equal(got.body.writers.dsh.peak.length, 2);
    assert.deepEqual(got.body.writers.mcode.peak, []);
    assert.equal(got.body.holidays.includes('2026-10-01'), true);
    assert.deepEqual(got.body.batch, { pages: 5, maxCalls: 12, consecutiveFailures: 2, dailyCap: 60 });
    const file = join(fx.lore, '.state', 'schedule.json');
    assert.equal(existsSync(file), false);

    const badTz = await jsonFetch(base + '/api/pipeline/schedule', 'PUT', { writers: { dsh: { timezone: 'UTC', peak: [] } } });
    assert.equal(badTz.status, 400);
    assert.match(badTz.body.error, /时区只支持 Asia\/Shanghai/);
    assert.ok(Array.isArray(badTz.body.errors) && badTz.body.errors.length >= 1);
    assert.equal(existsSync(file), false, '非法 PUT 不落盘');

    const badRange = await jsonFetch(base + '/api/pipeline/schedule', 'PUT', { writers: { dsh: { peak: [{ days: [1, 2], start: '12:00', end: '09:00' }] } } });
    assert.equal(badRange.status, 400);
    assert.match(badRange.body.error, /start 必须早于 end/);

    const badDate = await jsonFetch(base + '/api/pipeline/schedule', 'PUT', { holidays: ['2026-02-30'] });
    assert.equal(badDate.status, 400);
    assert.match(badDate.body.error, /不是合法日期/);
    assert.equal(existsSync(file), false);

    const goodCfg = defaultSchedule();
    goodCfg.batch = { pages: 2, maxCalls: 3, consecutiveFailures: 1, dailyCap: 0 };
    const good = await jsonFetch(base + '/api/pipeline/schedule', 'PUT', {
      writers: { dsh: { peak: [{ days: [1, 2, 3, 4, 5], start: '09:00', end: '10:00' }], timezone: 'Asia/Shanghai' } },
      holidays: ['2026-12-25'],
      batch: goodCfg.batch,
    });
    assert.equal(good.status, 200);
    assert.equal(good.body.ok, true);
    assert.equal(good.body.schedule.batch.pages, 2);
    assert.deepEqual(good.body.schedule.holidays, ['2026-12-25']);
    assert.equal(good.body.schedule.writers.mcode.timezone, 'Asia/Shanghai');
    assert.equal(existsSync(file), true);
    const readBack = await jsonFetch(base + '/api/pipeline/schedule');
    assert.equal(readBack.body.batch.maxCalls, 3);
    assert.equal(readBack.body.holidays[0], '2026-12-25');
    // 非 PUT/GET → 405
    assert.equal((await jsonFetch(base + '/api/pipeline/schedule', 'POST', {})).status, 405);
  } finally { server.close(); rmSync(fx.root, { recursive: true, force: true }); }
});

test('GET /api/pipeline 纯只读：不创建 pipeline.json、不改字节；POST skip 零调用、nextStep 越过 skipped', async () => {
  const fx = makeRepo(['lib/a.js', 'lib/b.js']);
  const counter = { calls: 0 };
  const server = createServer(fx.lore, { now: () => OFFPEAK_MS, writer: okBackend('mcode', counter) });
  const port = await listen(server);
  const base = 'http://127.0.0.1:' + port;
  try {
    assert.equal(existsSync(pipelineStatePath(fx.lore)), false);
    const before = await jsonFetch(base + '/api/pipeline');
    assert.equal(before.status, 200);
    assert.equal(before.body.nextStep, 'glossary');
    assert.equal(before.body.offPeak, true);
    assert.equal(before.body.worklist.total, 2);
    assert.equal(before.body.worklist.ai, 2);
    // schedule 是当前写手的有效时段（{...effectiveSchedule, batch}）；写手配置全量在 scheduleConfig 里
    assert.equal(before.body.scheduleConfig.writers.dsh.timezone, 'Asia/Shanghai');
    assert.equal(existsSync(pipelineStatePath(fx.lore)), false, 'GET 不写盘');

    const sk = await jsonFetch(base + '/api/pipeline/skip', 'POST', { step: 'glossary' });
    assert.equal(sk.status, 200);
    assert.equal(sk.body.ok, true);
    assert.equal(sk.body.status, 'skipped');
    assert.equal(sk.body.nextStep, 'plan');
    assert.equal(counter.calls, 0, 'skip 零写手调用');
    const afterSkip = await jsonFetch(base + '/api/pipeline');
    assert.equal(afterSkip.body.nextStep, 'plan');
    assert.equal(afterSkip.body.steps.glossary.status, 'skipped');
    const bytes = readFileSync(pipelineStatePath(fx.lore), 'utf8');
    await jsonFetch(base + '/api/pipeline');
    await jsonFetch(base + '/api/pipeline');
    assert.equal(readFileSync(pipelineStatePath(fx.lore), 'utf8'), bytes, 'GET 永不改字节');

    const bad = await jsonFetch(base + '/api/pipeline/skip', 'POST', { step: 'nope' });
    assert.equal(bad.status, 400);
    const badStep = await jsonFetch(base + '/api/pipeline/step', 'POST', { step: 'nope' });
    assert.equal(badStep.status, 400);
    // 非 POST/GET 方法 405
    assert.equal((await jsonFetch(base + '/api/pipeline', 'POST', {})).status, 405);
    assert.equal((await jsonFetch(base + '/api/pipeline/skip', 'GET')).status, 405);
    assert.equal((await jsonFetch(base + '/api/pipeline/stop', 'GET')).status, 405);
    assert.equal((await jsonFetch(base + '/api/pipeline/step', 'GET')).status, 405);
  } finally { server.close(); rmSync(fx.root, { recursive: true, force: true }); }
});

test('峰时闸：POST step write 无 force → 200 ok:false reason=peak nextOffPeakAt，零调用；force:true 执行', async () => {
  const fx = makeRepo(['lib/a.js']);
  const counter = { calls: 0 };
  let clock = PEAK_MS;
  const server = createServer(fx.lore, { now: () => clock, writer: okBackend('mcode', counter) });
  const port = await listen(server);
  const base = 'http://127.0.0.1:' + port;
  try {
    // 零 AI 的 plan 同步执行（峰时不影响）
    const plan = await jsonFetch(base + '/api/pipeline/step', 'POST', { step: 'plan' });
    assert.equal(plan.status, 200);
    assert.equal(plan.body.ok, true);
    assert.equal(plan.body.step, 'plan');
    assert.equal(plan.body.result.ok, true);

    const peak = await jsonFetch(base + '/api/pipeline/step', 'POST', { step: 'write' });
    assert.equal(peak.status, 200);
    assert.equal(peak.body.ok, false);
    assert.equal(peak.body.reason, 'peak');
    assert.equal(peak.body.nextOffPeakAt, NEXT_OFFPEAK_ISO);
    assert.ok(typeof peak.body.message === 'string' && peak.body.message.length > 0);
    assert.equal(counter.calls, 0, '峰时零写手调用');
    assert.equal(existsSync(join(fx.lore, '.state', 'write', 'lib', 'a.js.json')), false);
    const st = await jsonFetch(base + '/api/pipeline');
    assert.equal(st.body.offPeak, false);
    assert.equal(st.body.nextOffPeakAt, NEXT_OFFPEAK_ISO);
    assert.equal(st.body.counters.calls, 0);
    // glossary / home 同属 AI 步，峰时同样零调用被拦
    for (const step of ['glossary', 'home']) {
      const blocked = await jsonFetch(base + '/api/pipeline/step', 'POST', { step });
      assert.equal(blocked.status, 200);
      assert.equal(blocked.body.reason, 'peak', step + ' 峰时被拦');
      assert.equal(blocked.body.nextOffPeakAt, NEXT_OFFPEAK_ISO);
    }
    assert.equal(counter.calls, 0);

    // force:true → 立即开始后台任务并执行
    const forced = await jsonFetch(base + '/api/pipeline/step', 'POST', { step: 'write', force: true });
    assert.equal(forced.status, 200);
    assert.equal(forced.body.ok, true);
    assert.equal(forced.body.started, true);
    const final = await waitPipeline(port, b => b.batch && b.batch.kind === 'write' && b.batch.status === 'done' && b.active === false);
    assert.equal(final.batch.done, 1);
    assert.equal(final.batch.calls, 1);
    assert.equal(counter.calls, 1);
    assert.equal(existsSync(join(fx.lore, '.state', 'write', 'lib', 'a.js.json')), true);
    assert.equal(final.counters.calls, 1);
  } finally { server.close(); rmSync(fx.root, { recursive: true, force: true }); }
});

test('后台任务单飞 busy + POST stop：当前页完成后停、已写页保留；之后可再启动', async () => {
  const fx = makeRepo(['lib/a.js', 'lib/b.js']);
  let release; const gate = new Promise(res => { release = res; });
  let startedResolve; const started = new Promise(res => { startedResolve = res; });
  let calls = 0;
  const backend = {
    name: 'mcode', supportsSchema: true,
    rewriteSegments: async () => {
      calls += 1;
      if (startedResolve) { const f = startedResolve; startedResolve = null; f(); }
      await gate;
      return SEG_TEXT;
    },
  };
  const server = createServer(fx.lore, { now: () => OFFPEAK_MS, writer: backend });
  const port = await listen(server);
  const base = 'http://127.0.0.1:' + port;
  try {
    await jsonFetch(base + '/api/pipeline/step', 'POST', { step: 'plan' });
    const first = await jsonFetch(base + '/api/pipeline/step', 'POST', { step: 'write' });
    assert.equal(first.status, 200);
    assert.equal(first.body.ok, true);
    assert.equal(first.body.started, true);
    await started;
    const again = await jsonFetch(base + '/api/pipeline/step', 'POST', { step: 'write' });
    assert.equal(again.status, 200);
    assert.equal(again.body.ok, false);
    assert.equal(again.body.reason, 'busy');
    const skipBusy = await jsonFetch(base + '/api/pipeline/skip', 'POST', { step: 'home' });
    assert.equal(skipBusy.body.ok, false);
    assert.equal(skipBusy.body.reason, 'busy');
    const inFlight = await jsonFetch(base + '/api/pipeline');
    assert.equal(inFlight.body.batch.status, 'running');
    const stop = await jsonFetch(base + '/api/pipeline/stop', 'POST');
    assert.equal(stop.status, 200);
    assert.equal(stop.body.ok, true);
    assert.equal(stop.body.stopRequested, true);
    const duringStop = await waitPipeline(port, b => b.batch && b.batch.stopRequested === true);
    assert.equal(duringStop.batch.status, 'running');
    release();
    const final = await waitPipeline(port, b => b.batch && b.batch.status === 'stopped' && b.active === false);
    assert.equal(final.batch.stopReason, 'stopped');
    assert.equal(final.batch.done, 1);
    assert.equal(final.batch.calls, 1);
    assert.equal(calls, 1);
    assert.equal(existsSync(join(fx.lore, '.state', 'write', 'lib', 'a.js.json')), true, '已写页保留');
    assert.equal(existsSync(join(fx.lore, '.state', 'write', 'lib', 'b.js.json')), false, '未写页不写');
    // 任务结束后闸释放：再发 skip 不再 busy
    await sleep(20);
    const skipAfter = await jsonFetch(base + '/api/pipeline/skip', 'POST', { step: 'home' });
    assert.equal(skipAfter.body.ok, true);
    assert.equal(skipAfter.body.status, 'skipped');
  } finally { server.close(); rmSync(fx.root, { recursive: true, force: true }); }
});

test('日上限端点：dailyCap=2 → 第三批开始被拦 reason=daily-cap 零调用；force:true 可越过；dailyCap=0 不拦', async () => {
  const ids = Array.from({ length: 5 }, (_, i) => 'lib/d' + i + '.js');
  const fx = makeRepo(ids);
  const cfg = defaultSchedule();
  cfg.batch = { pages: 5, maxCalls: 12, consecutiveFailures: 2, dailyCap: 2 };
  saveSchedule(fx.lore, cfg);
  const counter = { calls: 0 };
  const server = createServer(fx.lore, { now: () => OFFPEAK_MS, writer: okBackend('mcode', counter) });
  const port = await listen(server);
  const base = 'http://127.0.0.1:' + port;
  try {
    await jsonFetch(base + '/api/pipeline/step', 'POST', { step: 'plan' });
    const start1 = await jsonFetch(base + '/api/pipeline/step', 'POST', { step: 'write' });
    assert.equal(start1.body.started, true);
    const stopped = await waitPipeline(port, b => b.batch && b.batch.kind === 'write' && b.batch.status === 'stopped' && b.active === false);
    assert.equal(stopped.batch.stopReason, 'daily-cap');
    assert.equal(stopped.batch.calls, 2);
    assert.equal(stopped.batch.done, 2);
    assert.equal(counter.calls, 2);
    assert.equal(stopped.counters.calls, 2);
    await sleep(20);
    const blocked = await jsonFetch(base + '/api/pipeline/step', 'POST', { step: 'write' });
    assert.equal(blocked.status, 200);
    assert.equal(blocked.body.ok, false);
    assert.equal(blocked.body.reason, 'daily-cap');
    assert.ok(typeof blocked.body.message === 'string' && blocked.body.message.includes('2'));
    assert.equal(counter.calls, 2, '日上限后第三次调用零写手调用');
    const forced = await jsonFetch(base + '/api/pipeline/step', 'POST', { step: 'write', force: true });
    assert.equal(forced.body.started, true);
    const final = await waitPipeline(port, b => b.batch && b.batch.kind === 'write' && b.batch.status === 'done' && b.active === false);
    assert.equal(final.batch.done, 3);
    assert.equal(counter.calls, 5);
    assert.equal(final.counters.calls, 5);
  } finally { server.close(); rmSync(fx.root, { recursive: true, force: true }); }

  // dailyCap=0 不拦（5 页照写，不做日上限拦截）
  const fx0 = makeRepo(ids);
  const cfg0 = defaultSchedule();
  cfg0.batch = { pages: 5, maxCalls: 12, consecutiveFailures: 2, dailyCap: 0 };
  saveSchedule(fx0.lore, cfg0);
  const counter0 = { calls: 0 };
  const server0 = createServer(fx0.lore, { now: () => OFFPEAK_MS, writer: okBackend('mcode', counter0) });
  const port0 = await listen(server0);
  try {
    const base0 = 'http://127.0.0.1:' + port0;
    await jsonFetch(base0 + '/api/pipeline/step', 'POST', { step: 'plan' });
    const r = await jsonFetch(base0 + '/api/pipeline/step', 'POST', { step: 'write' });
    assert.equal(r.body.started, true);
    const final = await waitPipeline(port0, b => b.batch && b.batch.status === 'done' && b.active === false);
    assert.equal(final.batch.done, 5);
    assert.equal(final.batch.stopReason, null);
    assert.equal(final.counters.calls, 5);
  } finally { server0.close(); rmSync(fx0.root, { recursive: true, force: true }); }
});

test('server 启动初始化 recoverOnce：预置 running 批次 → 启动后 interrupted，GET 纯只读，可开新批', async () => {
  const fx = makeRepo(['lib/a.js']);
  const seeded = {
    version: 1, stage: 'write',
    steps: {
      map: { status: 'todo', at: null, summary: null, error: null },
      glossary: { status: 'done', at: '2026-12-14T11:00:00.000Z', summary: 'ok', error: null },
      plan: { status: 'done', at: '2026-12-14T11:01:00.000Z', summary: 'ok', error: null },
      write: { status: 'running', at: '2026-12-14T11:02:00.000Z', summary: '写第 1 页', error: null },
      finalize: { status: 'todo', at: null, summary: null, error: null },
      home: { status: 'todo', at: null, summary: null, error: null },
    },
    batch: {
      id: 'write-crashed', kind: 'write', status: 'running', startedAt: '2026-12-14T11:02:00.000Z',
      pages: ['lib/a.js'], done: 0, failed: 0, calls: 1, consecutiveFailed: 0,
      stopRequested: false, stopReason: null,
    },
    counters: { day: '2026-12-14', calls: 1 },
  };
  writeFileSync(pipelineStatePath(fx.lore), JSON.stringify(seeded, null, 2) + '\n');
  writeFileSync(join(fx.lore, 'glossary.json'), JSON.stringify({ version: 1, terms: [] }) + '\n');
  const counter = { calls: 0 };
  const server = createServer(fx.lore, { now: () => OFFPEAK_MS, writer: okBackend('mcode', counter) });
  const port = await listen(server);
  const base = 'http://127.0.0.1:' + port;
  try {
    const raw = JSON.parse(readFileSync(pipelineStatePath(fx.lore), 'utf8'));
    assert.equal(raw.batch.status, 'interrupted');
    assert.equal(raw.batch.stopReason, 'server-restarted');
    assert.equal(raw.steps.write.status, 'failed');
    assert.equal(raw.steps.write.error, '服务重启，批次中断');
    const bytes = readFileSync(pipelineStatePath(fx.lore), 'utf8');
    const st = await jsonFetch(base + '/api/pipeline');
    assert.equal(st.body.batch.status, 'interrupted');
    assert.equal(readFileSync(pipelineStatePath(fx.lore), 'utf8'), bytes, 'GET 只读');
    // 可以开新批（不再 busy）
    const r = await jsonFetch(base + '/api/pipeline/step', 'POST', { step: 'write' });
    assert.equal(r.body.ok, true);
    assert.equal(r.body.started, true);
    const final = await waitPipeline(port, b => b.batch && b.batch.status === 'done' && b.active === false);
    assert.notEqual(final.batch.id, 'write-crashed');
    assert.equal(final.batch.done, 1);
    assert.equal(final.counters.calls, 2, '崩溃前 1 次 + 新批 1 次');
  } finally { server.close(); rmSync(fx.root, { recursive: true, force: true }); }
});

test('portal 崩溃恢复（t-95 #4）：预置 running 的仓经 portal 首次 GET /api/pipeline 前 recoverOnce → interrupted', async () => {
  const fx = makeRepo(['lib/a.js', 'lib/b.js']);
  const seeded = {
    version: 1, stage: 'write',
    steps: {
      map: { status: 'todo', at: null, summary: null, error: null },
      glossary: { status: 'done', at: '2026-12-14T11:00:00.000Z', summary: 'ok', error: null },
      plan: { status: 'done', at: '2026-12-14T11:01:00.000Z', summary: 'ok', error: null },
      write: { status: 'running', at: '2026-12-14T11:02:00.000Z', summary: '写第 1 页', error: null },
      finalize: { status: 'todo', at: null, summary: null, error: null },
      home: { status: 'todo', at: null, summary: null, error: null },
    },
    batch: {
      id: 'write-portal-crashed', kind: 'write', status: 'running', startedAt: '2026-12-14T11:02:00.000Z',
      pages: ['lib/a.js'], done: 0, failed: 0, calls: 1, consecutiveFailed: 0,
      stopRequested: false, stopReason: null,
    },
    counters: { day: '2026-12-14', calls: 1 },
  };
  writeFileSync(pipelineStatePath(fx.lore), JSON.stringify(seeded, null, 2) + '\n');
  const server = createPortalServer({ alpha: fx.lore });
  const port = await listen(server);
  try {
    const before = JSON.parse(readFileSync(pipelineStatePath(fx.lore), 'utf8'));
    assert.equal(before.batch.status, 'running');
    const r = await jsonFetch('http://127.0.0.1:' + port + '/alpha/api/pipeline');
    assert.equal(r.status, 200);
    assert.equal(r.body.batch.status, 'interrupted');
    assert.equal(r.body.batch.stopReason, 'server-restarted');
    const raw = JSON.parse(readFileSync(pipelineStatePath(fx.lore), 'utf8'));
    assert.equal(raw.batch.status, 'interrupted');
    assert.equal(raw.steps.write.status, 'failed');
    // 之后的 GET 仍是只读（字节不变，不再重复恢复）
    const bytes = readFileSync(pipelineStatePath(fx.lore), 'utf8');
    const again = await jsonFetch('http://127.0.0.1:' + port + '/alpha/api/pipeline');
    assert.equal(again.body.batch.status, 'interrupted');
    assert.equal(readFileSync(pipelineStatePath(fx.lore), 'utf8'), bytes);
  } finally { server.close(); rmSync(fx.root, { recursive: true, force: true }); }
});

test('AI 步 started 预检（t-95 #12）：峰时/日上限被拒时 POST step 直接回 ok:false reason，绝不回 started:true', async () => {
  // 峰时：write/glossary/home 都是 AI 步，预检阶段直接拒绝
  const fxPeak = makeRepo(['lib/a.js']);
  const counterPeak = { calls: 0 };
  const peakServer = createServer(fxPeak.lore, { now: () => PEAK_MS, writer: okBackend('mcode', counterPeak) });
  const peakPort = await listen(peakServer);
  const peakBase = 'http://127.0.0.1:' + peakPort;
  try {
    for (const step of ['write', 'glossary', 'home']) {
      const r = await jsonFetch(peakBase + '/api/pipeline/step', 'POST', { step });
      assert.equal(r.status, 200);
      assert.equal(r.body.ok, false, step + ' 峰时被拒');
      assert.equal(r.body.reason, 'peak', step + ' reason=peak');
      assert.equal(r.body.started, undefined, step + ' 被拒响应不得出现 started:true');
    }
    assert.equal(counterPeak.calls, 0, '零写手调用');
  } finally { peakServer.close(); rmSync(fxPeak.root, { recursive: true, force: true }); }

  // 日上限：预置今天已用 2 次（dailyCap=2）→ 直接 daily-cap，不启动任务
  const fxCap = makeRepo(['lib/a.js', 'lib/b.js']);
  const cfg = defaultSchedule();
  cfg.batch = { pages: 2, maxCalls: 12, consecutiveFailures: 2, dailyCap: 2 };
  saveSchedule(fxCap.lore, cfg);
  const st = loadPipelineState(fxCap.lore);
  st.counters = { day: '2026-12-14', calls: 2 };
  savePipelineState(fxCap.lore, st);
  const counterCap = { calls: 0 };
  const capServer = createServer(fxCap.lore, { now: () => OFFPEAK_MS, writer: okBackend('mcode', counterCap) });
  const capPort = await listen(capServer);
  try {
    const r = await jsonFetch('http://127.0.0.1:' + capPort + '/api/pipeline/step', 'POST', { step: 'write' });
    assert.equal(r.status, 200);
    assert.equal(r.body.ok, false);
    assert.equal(r.body.reason, 'daily-cap');
    assert.equal(r.body.started, undefined, '日上限被拒响应不得出现 started:true');
    assert.equal(counterCap.calls, 0, '日上限拦截零调用');
  } finally { capServer.close(); rmSync(fxCap.root, { recursive: true, force: true }); }
});

// --- runner 自动档：峰谷闸 + 自动每批 batch.pages + 峰时中当前页完成后停 ---
test('runner shouldRunAuto：峰时 → run:false reason=peak（不消耗额度），闲时按既有 debounce 放行', () => {
  const cfg = { mode: 'auto', debounce_minutes: 10, schedule: null, max_pages: 5 };
  const eff = resolveSchedule(defaultSchedule(), 'dsh');
  const atPeak = shouldRunAuto({
    config: cfg, pendingTs: '2026-12-14T09:00:00+08:00', lastRunDate: null,
    now: PEAK_DATE, runnerAlive: false, schedule: eff,
  });
  assert.equal(atPeak.run, false);
  assert.equal(atPeak.reason, 'peak');
  assert.equal(atPeak.nextOffPeakAt.toISOString(), NEXT_OFFPEAK_ISO);
  const off = shouldRunAuto({
    config: cfg, pendingTs: '2026-12-14T09:00:00+08:00', lastRunDate: null,
    now: OFFPEAK_DATE, runnerAlive: false, schedule: eff,
  });
  assert.equal(off.run, true);
  assert.equal(off.reason, 'debounce');
  // 周末/节假日闲时：周六 10:00 也放行
  const sat = shouldRunAuto({
    config: cfg, pendingTs: '2026-12-19T08:00:00+08:00', lastRunDate: null,
    now: new Date('2026-12-19T10:00:00+08:00'), runnerAlive: false, schedule: eff,
  });
  assert.equal(sat.run, true);
});

test('runner tickAuto：峰时不 spawn 且不清 pending；闲时才触发', () => {
  const fx = makeRepo(['lib/a.js']);
  const state = join(fx.lore, '.state');
  try {
    writeFileSync(join(state, 'sync.json'), JSON.stringify({ mode: 'auto', debounce_minutes: 0 }) + '\n');
    writeAutoPending(state, '2026-12-14T00:00:00.000Z');
    const spawned = [];
    const spawnFn = (cmd, args) => { spawned.push(args); return { unref() {}, once() {} }; };
    const peak = tickAuto(fx.lore, { spawnFn, now: PEAK_DATE });
    assert.equal(peak.run, false);
    assert.equal(peak.reason, 'peak');
    assert.equal(spawned.length, 0);
    assert.notEqual(readAutoPending(state), null, '峰时不消耗 pending/额度');
    const off = tickAuto(fx.lore, { spawnFn, now: OFFPEAK_DATE });
    assert.equal(off.run, true);
    assert.equal(spawned.length, 1);
    assert.equal(readAutoPending(state), null);
  } finally { rmSync(fx.root, { recursive: true, force: true }); }
});

test('runner runAuto：自动写页每次一批 batch.pages 页；峰时中当前页完成后停 reason=peak', async () => {
  const noopSpawn = () => ({ unref() {}, once() {} });
  // 每批 2 页
  const fx = makeRepo(['lib/a.js', 'lib/b.js', 'lib/c.js', 'lib/d.js']);
  try {
    const cfg = defaultSchedule();
    cfg.batch = { pages: 2, maxCalls: 12, consecutiveFailures: 2, dailyCap: 60 };
    saveSchedule(fx.lore, cfg);
    writeFileSync(join(fx.lore, '.state', 'sync.json'), JSON.stringify({ mode: 'notify', backend: 'mcode' }) + '\n');
    let calls = 0;
    const backend = { name: 'mcode', supportsSchema: true, rewriteSegments: async () => { calls += 1; return SEG_TEXT; } };
    const res = await runAuto(fx.lore, { backend, spawnFn: noopSpawn, now: () => OFFPEAK_DATE });
    assert.equal(res.pages.length, 2, '一次只写 batch.pages=2 页');
    assert.equal(calls, 2);
    assert.equal(res.pages.every(p => p.ok), true);
  } finally { rmSync(fx.root, { recursive: true, force: true }); }

  // 峰时中运行中的批次：当前页完成后停
  const fx2 = makeRepo(['lib/a.js', 'lib/b.js', 'lib/c.js']);
  try {
    const cfg = defaultSchedule();
    cfg.batch = { pages: 5, maxCalls: 12, consecutiveFailures: 2, dailyCap: 60 };
    cfg.writers.mcode = { peak: [{ days: [1], start: '09:00', end: '12:00' }], timezone: 'Asia/Shanghai' };
    saveSchedule(fx2.lore, cfg);
    writeFileSync(join(fx2.lore, '.state', 'sync.json'), JSON.stringify({ mode: 'notify', backend: 'mcode' }) + '\n');
    let clock = new Date('2026-12-14T08:00:00+08:00');
    let calls = 0;
    const backend = {
      name: 'mcode', supportsSchema: true,
      rewriteSegments: async () => {
        calls += 1;
        clock = new Date('2026-12-14T10:00:00+08:00'); // 写完当前页后进入峰时
        return SEG_TEXT;
      },
    };
    const res = await runAuto(fx2.lore, { backend, spawnFn: noopSpawn, now: () => clock });
    assert.equal(calls, 1, '当前页完成后停，不再写下一页');
    assert.equal(res.pages.length, 1);
    assert.equal(res.pages[0].ok, true);
    assert.equal(res.stopReason, 'peak');
    const runs = readAutoRuns(join(fx2.lore, '.state'));
    assert.equal(runs[0].stopReason, 'peak');
  } finally { rmSync(fx2.root, { recursive: true, force: true }); }
});
