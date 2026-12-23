// lib/pipeline.js —— 生成流水线状态机 + 分批写页 / 术语表 / 首页执行（设计 2026-12-15 §2.1-2.3）。
//
// 状态文件 .lore/.state/pipeline.json（原子写 tmp+rename）：
//   { version, stage, steps{6}, batch, counters{day,calls}, inputs, fingerprints }
//   steps 状态：todo / running / done / failed / skipped / interrupted（崩溃恢复写 failed + error；schema 允许 interrupted）。
//   batch 状态：running / done / stopped / interrupted / failed；kind：write / glossary / home。
//
// 纪律：
//   · pipelineStatus / GET /api/pipeline 永远纯只读（不写盘、不调 recoverOnce）。
//   · recoverOnce 只在服务启动初始化时调用一次（幂等）。
//   · 所有 AI 调用都经计数包装器：每次真实写手调用（含失败、重试、两段式第二次）+1，
//     按 Asia/Shanghai 日历日重置；批次硬上限 maxCalls 在调用前拦截，force 不可越过。
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import {
  loadSchedule, resolveSchedule, isOffPeak, nextOffPeakAt, shanghaiDateString,
  resolveWriterName,
} from './schedule.js';
import { planSync, writeSync, finalizeSync, refreshHome } from './sync.js';
import { runMap } from './map.js';
import { collectCandidates, fillPlain, writeGlossary, DEFAULT_FILL_BATCH_SIZE } from './glossary.js';
import { readWriteArtifact, listWriteArtifacts, readMap, readGlossary, mapChanged, glossaryChanged, writeArtifactPath } from './write.js';
import { readSyncConfig, readWriterSelection } from './syncstate.js';
import { resolveBackendChain } from './backend.js';
import { readHomeCache, buildHomeMaterial, materialHash } from './homeseg.js';
import { readAllAtoms } from './journal.js';
import { foldAtoms } from './fold.js';
import { readConfirmations } from './confirm.js';
import { parseFrontmatter } from './manifest.js';
import { pageRelFor } from './assemble.js';

export const PIPELINE_VERSION = 1;
export const PIPELINE_FILE = 'pipeline.json';
export const STEPS = Object.freeze(['map', 'glossary', 'plan', 'write', 'finalize', 'home']);
export const AI_STEPS = Object.freeze(['glossary', 'write', 'home']);
export const STEP_STATUSES = Object.freeze(['todo', 'running', 'done', 'failed', 'skipped', 'interrupted']);
export const BATCH_STATUSES = Object.freeze(['running', 'done', 'stopped', 'interrupted', 'failed']);
export const RESTART_ERROR = '服务重启，批次中断';

const AI_SET = new Set(AI_STEPS);
const isPlainObject = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const sha = s => createHash('sha256').update(String(s)).digest('hex');

function toDate(now) {
  if (typeof now === 'function') return toDate(now());
  if (now instanceof Date) return new Date(now.getTime());
  if (typeof now === 'number') return new Date(now);
  if (typeof now === 'string') { const d = new Date(now); if (!Number.isNaN(d.getTime())) return d; }
  return new Date();
}

function keyOf(loreDir) {
  const key = resolve(String(loreDir));
  return process.platform === 'win32' ? key.toLowerCase() : key;
}

// 进程内停止请求 & 活动任务（pipeline 自身也记录一份，供 requestStop 与单飞判断）。
const STOP_FLAGS = new Map();
const ACTIVE_RUNS = new Map();
export function isPipelineActive(loreDir) { return ACTIVE_RUNS.has(keyOf(loreDir)); }

// pipelineStatus 只读快照缓存（t-95 #1）：轮询每 1.5s 一次，重活（planSync / 全量读页 / git spawn）
// 只在缓存未命中时做。签名只由廉价 stat/目录清单组成；命中时既不 spawn git 也不遍历 wiki 页。
// 签名已经含所有会被读取的文件 mtime/size 与目录清单；签名不变时不再按 TTL 强制重建
// （否则每 5s 就在轮询热路径上同步重建 ~1s，整台 wiki 的事件循环被卡住）。
const STATUS_CACHE = new Map();
export const STATUS_CACHE_TTL_MS = 5000;
export function clearPipelineStatusCache(loreDir = null) {
  if (loreDir === null || loreDir === undefined) { STATUS_CACHE.clear(); return; }
  STATUS_CACHE.delete(keyOf(loreDir));
}

// --- 控制流错误（计数包装器在调用前抛出；调用方按 token 识别） ---
class PipelineCallCapError extends Error {
  constructor() { super('PIPELINE_CALL_CAP'); this.name = 'PipelineCallCapError'; }
}
class PipelineDailyCapError extends Error {
  constructor() { super('PIPELINE_DAILY_CAP'); this.name = 'PipelineDailyCapError'; }
}
class PipelinePeakError extends Error {
  constructor() { super('PIPELINE_PEAK'); this.name = 'PipelinePeakError'; }
}
function isControlError(message, token) {
  return String(message ?? '').includes(token);
}

export function pipelineStatePath(loreDir) {
  return join(String(loreDir), '.state', PIPELINE_FILE);
}

export function newPipelineState() {
  const steps = {};
  for (const s of STEPS) steps[s] = { status: 'todo', at: null, summary: null, error: null };
  return {
    version: PIPELINE_VERSION,
    stage: 'map',
    steps,
    batch: null,
    counters: { day: null, calls: 0 },
    inputs: null,
    fingerprints: { plan: null },
  };
}

function normalizeStep(raw) {
  if (!isPlainObject(raw)) return { status: 'todo', at: null, summary: null, error: null };
  return {
    status: typeof raw.status === 'string' ? raw.status : 'todo',
    at: raw.at ?? null,
    summary: raw.summary ?? null,
    error: raw.error ?? null,
  };
}

function normalizeBatch(raw) {
  if (!isPlainObject(raw)) return null;
  return {
    ...raw,
    id: raw.id ?? null,
    kind: raw.kind ?? null,
    status: raw.status ?? null,
    startedAt: raw.startedAt ?? null,
    pages: Array.isArray(raw.pages) ? [...raw.pages] : [],
    done: Number.isFinite(raw.done) ? raw.done : 0,
    failed: Number.isFinite(raw.failed) ? raw.failed : 0,
    calls: Number.isFinite(raw.calls) ? raw.calls : 0,
    consecutiveFailed: Number.isFinite(raw.consecutiveFailed) ? raw.consecutiveFailed : 0,
    stopRequested: raw.stopRequested === true,
    stopReason: raw.stopReason ?? null,
  };
}

export function loadPipelineState(loreDir) {
  const p = pipelineStatePath(loreDir);
  if (!existsSync(p)) return newPipelineState();
  let raw = null;
  try { raw = JSON.parse(readFileSync(p, 'utf8')); } catch { raw = null; }
  if (!isPlainObject(raw)) return newPipelineState();
  const state = newPipelineState();
  state.version = PIPELINE_VERSION;
  state.stage = typeof raw.stage === 'string' ? raw.stage : 'map';
  if (isPlainObject(raw.steps)) {
    for (const s of STEPS) if (s in raw.steps) state.steps[s] = normalizeStep(raw.steps[s]);
  }
  state.batch = normalizeBatch(raw.batch);
  if (isPlainObject(raw.counters)) {
    state.counters = {
      day: typeof raw.counters.day === 'string' ? raw.counters.day : null,
      calls: Number.isFinite(raw.counters.calls) && raw.counters.calls >= 0 ? raw.counters.calls : 0,
    };
  }
  if (isPlainObject(raw.inputs)) state.inputs = { ...raw.inputs };
  if (isPlainObject(raw.fingerprints)) state.fingerprints = { ...raw.fingerprints };
  return state;
}

function atomicWriteJson(file, value) {
  const dir = dirname(file);
  mkdirSync(dir, { recursive: true });
  const tmp = file + '.tmp-' + process.pid + '-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8);
  try {
    writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n');
    renameSync(tmp, file);
  } catch (e) {
    try { rmSync(tmp, { force: true }); } catch { /* 清理失败不掩盖原错误 */ }
    throw e;
  }
}

export function savePipelineState(loreDir, state) {
  atomicWriteJson(pipelineStatePath(loreDir), state);
  return state;
}

function saveLive(loreDir, state) {
  const key = keyOf(loreDir);
  if (state.batch && STOP_FLAGS.get(key)) state.batch.stopRequested = true;
  savePipelineState(loreDir, state);
}

function ensureCounterDay(state, now) {
  const day = shanghaiDateString(now);
  if (!state.counters || state.counters.day !== day) state.counters = { day, calls: 0 };
}

function todayCallsOf(state, now) {
  const day = shanghaiDateString(now);
  return state.counters && state.counters.day === day ? Number(state.counters.calls) || 0 : 0;
}

// t-95 #5：日调用计数与上限判定的唯一实现——pipeline 的 AI 步骤与 runner 自动档共用。
export function bumpDailyCounter(state, now = new Date()) {
  ensureCounterDay(state, now);
  state.counters.calls = (Number(state.counters.calls) || 0) + 1;
  return state.counters;
}

export function dailyCapReached(state, scheduleConfig, now = new Date(), { force = false } = {}) {
  const cap = Number(scheduleConfig?.batch?.dailyCap ?? scheduleConfig?.dailyCap ?? 0);
  if (force || !(cap > 0)) return false;
  return todayCallsOf(state, now) >= cap;
}

export function recordDailyCall(loreDir, now = new Date()) {
  const state = loadPipelineState(loreDir);
  bumpDailyCounter(state, now);
  savePipelineState(loreDir, state);
  return { day: state.counters.day, calls: state.counters.calls };
}

export function dailyCallsOf(loreDir, now = new Date()) {
  return todayCallsOf(loadPipelineState(loreDir), now);
}

// 当前写手：settings 的 sync.json.writer 优先，其次 readSyncConfig.backend，缺省 dsh（dsh 默认模板有峰）。
export function currentWriterName(loreDir, stateDir = null) {
  return resolveWriterName(stateDir ?? join(String(loreDir), '.state'));
}

// --- 文件 / git 输入指纹 ---
function fileFp(path) {
  try { const st = statSync(path); return st.isFile() ? String(st.mtimeMs) + ':' + String(st.size) : null; } catch { return null; }
}
function mapFp(loreDir) { return fileFp(join(String(loreDir), 'map.json')); }
function glossaryFp(loreDir) { return fileFp(join(String(loreDir), 'glossary.json')); }

function gitHeadOf(loreDir, exec = execFileSync) {
  try {
    return exec('git', ['rev-parse', 'HEAD'], { cwd: dirname(resolve(String(loreDir))), encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }).trim() || null;
  } catch { return null; }
}
function gitShortOf(loreDir, exec = execFileSync) {
  try {
    return exec('git', ['rev-parse', '--short', 'HEAD'], { cwd: dirname(resolve(String(loreDir))), encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }).trim() || null;
  } catch { return null; }
}
function reachableShaSet(repoRoot, exec = execFileSync) {
  try {
    const out = exec('git', ['rev-list', '--all'], { cwd: repoRoot, maxBuffer: 64 * 1024 * 1024, windowsHide: true }).toString();
    return new Set(out.split('\n').map(s => s.trim()).filter(Boolean));
  } catch { return null; }
}

function worklistFp(plan) {
  const arr = (plan?.worklist ?? []).map(w => [String(w.page ?? ''), String(w.reason ?? ''), w.ai === true]);
  return sha(JSON.stringify(arr)).slice(0, 16);
}

function currentInputs(loreDir, { plan, gitExec = execFileSync }) {
  return {
    map: mapFp(loreDir),
    glossary: glossaryFp(loreDir),
    gitHead: gitHeadOf(loreDir, gitExec),
    worklist: worklistFp(plan),
  };
}

function inputsEqual(a, b) {
  if (!a || !b) return false;
  return a.map === b.map && a.glossary === b.glossary && a.gitHead === b.gitHead && a.worklist === b.worklist;
}

// 输入变化复位 skipped → todo（只复位受影响的步骤；done/failed 不动）。
function applyInputResets(state, inputs) {
  const resets = [];
  if (!state.inputs) return { changed: false, resets };
  const prev = state.inputs;
  const reset = new Set();
  if (prev.map !== inputs.map) for (const s of ['map', 'glossary', 'plan', 'write', 'finalize']) reset.add(s);
  if (prev.glossary !== inputs.glossary) for (const s of ['plan', 'write', 'finalize']) reset.add(s);
  if (prev.gitHead !== inputs.gitHead) for (const s of ['write', 'finalize']) reset.add(s);
  if (prev.worklist !== inputs.worklist) for (const s of ['write', 'finalize']) reset.add(s);
  for (const s of reset) {
    if (state.steps[s] && state.steps[s].status === 'skipped') {
      state.steps[s] = { ...state.steps[s], status: 'todo', summary: '相关输入已变化，自动复位为待办', error: null };
      resets.push(s);
    }
  }
  return { changed: resets.length > 0, resets };
}

function readPlanSafe(loreDir, nowDate) {
  try {
    const p = planSync(loreDir, { now: nowDate });
    if (p && typeof p === 'object') return p;
  } catch { /* fall through */ }
  return { map: false, worklist: [], fresh: 0, ai: 0, mechanical: 0, blocked: [], issues: [] };
}

function readMapInfo(loreDir) {
  try {
    const map = readMap(loreDir);
    return map && Array.isArray(map.modules) ? map : null;
  } catch { return null; }
}

function readGlossarySafe(loreDir) {
  try { return readGlossary(loreDir); } catch { return null; }
}

// 已有「按当前地图/术语表/代码提交写好的」四段产物 = 已写未终装：不算剩余 AI 工作项。
function freshArtifact(loreDir, mapInfo, glossary, item, head) {
  if (!mapInfo || !item) return false;
  let art = null;
  try { art = readWriteArtifact(loreDir, item.page); } catch { art = null; }
  if (!art) return false;
  const module = (mapInfo.modules ?? []).find(m => m && m.id === item.page)
    ?? (mapInfo.modules ?? []).find(m => m && Array.isArray(m.sources) && m.sources.includes(item.page));
  if (!module) return false;
  try {
    if (mapChanged(art, mapInfo, module)) return false;
    if (glossaryChanged(art, glossary, item.page)) return false;
  } catch { return false; }
  if (art.code_sha && head && art.code_sha !== head) return false;
  return true;
}

function remainingAiCount(loreDir, plan, mapInfo, glossary, head) {
  let count = 0;
  for (const w of plan?.worklist ?? []) {
    if (!w || !w.ai) continue;
    if (!freshArtifact(loreDir, mapInfo, glossary, w, head)) count += 1;
  }
  return count;
}

function listWikiMd(dir, out = []) {
  let entries = [];
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    if (e.name.startsWith('.')) continue;
    const abs = join(dir, e.name);
    if (e.isDirectory()) listWikiMd(abs, out);
    else if (e.isFile() && e.name.endsWith('.md')) out.push(abs);
  }
  return out;
}

function hasUnfinalized(loreDir, mapInfo) {
  let artifacts = {};
  try { artifacts = listWriteArtifacts(loreDir); } catch { artifacts = {}; }
  for (const [id, art] of Object.entries(artifacts)) {
    if (mapInfo && !(mapInfo.modules ?? []).some(m => m && (m.id === id || (Array.isArray(m.sources) && m.sources.includes(id))))) continue;
    const abs = join(String(loreDir), 'wiki', pageRelFor(id));
    if (!existsSync(abs)) return true;
    let artM = 0; let wikiM = 0;
    try { artM = statSync(writeArtifactPath(loreDir, id)).mtimeMs; } catch { return true; }
    try { wikiM = statSync(abs).mtimeMs; } catch { return true; }
    if (artM > wikiM) return true;
    let text = '';
    try { text = readFileSync(abs, 'utf8'); } catch { return true; }
    let data = {};
    try { data = parseFrontmatter(text).data ?? {}; } catch { data = {}; }
    if (!data.code_sha || !data.map_fp || !data.glossary_fp) return true;
    if (text.includes('{{LORE_JOURNAL}}') || text.includes('{{LORE_HOME_STATUS}}')) return true;
  }
  const wikiDir = join(String(loreDir), 'wiki');
  for (const abs of listWikiMd(wikiDir)) {
    let text = '';
    try { text = readFileSync(abs, 'utf8'); } catch { continue; }
    if (text.includes('{{LORE_JOURNAL}}') || text.includes('{{LORE_HOME_STATUS}}')) return true;
  }
  return false;
}

// 首页是否缺 AI 段 / stale —— 纯只读版本（绝不调用 ensureHomeState，避免 GET 写盘）。
function homeStateReadOnly(loreDir, mapInfo, { gitExec = execFileSync } = {}) {
  const cache = readHomeCache(loreDir);
  if (!cache) return { needsAi: true, cache: null, hash: null };
  if (cache.fallback === true || cache.stale === true) return { needsAi: true, cache, hash: null };
  if (!cache.segments || typeof cache.segments !== 'object') return { needsAi: true, cache, hash: null };
  if (!mapInfo) return { needsAi: true, cache, hash: null };
  try {
    const repoRoot = dirname(resolve(String(loreDir)));
    const atoms = foldAtoms(readAllAtoms(join(String(loreDir), 'journal')), { reachableShas: reachableShaSet(repoRoot, gitExec) });
    const confirmations = readConfirmations(join(String(loreDir), 'journal'));
    const material = buildHomeMaterial({ repoRoot, map: mapInfo, atoms, confirmations });
    const hash = materialHash(material);
    return { needsAi: cache.materialHash !== hash, cache, hash };
  } catch {
    return { needsAi: typeof cache.materialHash !== 'string' || !cache.materialHash, cache, hash: null };
  }
}

function computeNextStep(loreDir, state, { now, plan, inputs, mapInfo, head, facts = null }) {
  const skip = s => state.steps && state.steps[s] && state.steps[s].status === 'skipped';
  // 1) 无 map.json 或 map 为空 → map
  if (!mapInfo || !Array.isArray(mapInfo.modules) || mapInfo.modules.length === 0) {
    if (!skip('map')) return 'map';
  }
  // 2) glossary 未完成且术语表缺失 → glossary
  const glossaryExists = existsSync(join(String(loreDir), 'glossary.json'));
  if (state.steps.glossary?.status !== 'done' && !glossaryExists) {
    if (!skip('glossary')) return 'glossary';
  }
  // 3) plan 未 done 或 map/glossary 指纹在上次 plan 后变了 → plan（独立零 AI 必跑）
  const planFp = state.fingerprints?.plan ?? null;
  const planStale = Boolean(planFp && (planFp.map !== inputs.map || planFp.glossary !== inputs.glossary));
  if (state.steps.plan?.status !== 'done' || planStale) {
    if (!skip('plan')) return 'plan';
  }
  const glossary = readGlossarySafe(loreDir);
  const remainingAi = facts ? facts.remainingAi : remainingAiCount(loreDir, plan, mapInfo, glossary, head);
  // 4) plan 的 ai 工作项 > 0 → write
  if (remainingAi > 0) {
    if (!skip('write')) return 'write';
  }
  // 5) 有已写未终装的页（或机械类工作项）→ finalize
  const mechanical = facts ? facts.mechanical : (plan?.worklist ?? []).some(w => w && !w.ai);
  const unfinalized = facts ? facts.unfinalized : hasUnfinalized(loreDir, mapInfo);
  if (mechanical || unfinalized) {
    if (!skip('finalize')) return 'finalize';
  }
  // 6) 首页缺 AI 段或 stale → home
  const homeNeeds = facts ? facts.homeNeeds : homeStateReadOnly(loreDir, mapInfo).needsAi;
  if (mapInfo && homeNeeds) {
    if (!skip('home')) return 'home';
  }
  return 'done';
}

// nextStepOf：按 §2.3 顺序判定第一个候选步骤；skipped 被越过。
// 输入变化时把受影响的 skipped 步骤复位为 todo 并写回（persist:false 时纯读不写盘）。
export function nextStepOf(loreDir, { now = new Date(), persist = true } = {}) {
  const clock = () => toDate(now);
  const nowDate = clock();
  const state = loadPipelineState(loreDir);
  const plan = readPlanSafe(loreDir, nowDate);
  const mapInfo = readMapInfo(loreDir);
  const inputs = currentInputs(loreDir, { plan });
  const reset = applyInputResets(state, inputs);
  let changed = reset.changed;
  const baselineChanged = !inputsEqual(state.inputs, inputs);
  if (persist) {
    if (baselineChanged) { state.inputs = inputs; changed = true; }
    const head = gitShortOf(loreDir);
    const next = computeNextStep(loreDir, state, { now: nowDate, plan, inputs, mapInfo, head });
    if (state.stage !== next) { state.stage = next; changed = true; }
    if (changed) savePipelineState(loreDir, state);
    return next;
  }
  if (!state.inputs) state.inputs = inputs;
  const head = gitShortOf(loreDir);
  return computeNextStep(loreDir, state, { now: nowDate, plan, inputs, mapInfo, head });
}

// skipStep：把该步置 skipped（零 AI、零调用）；nextStepOf 越过它直到复位。
export function skipStep(loreDir, { step, now = new Date() } = {}) {
  if (!STEPS.includes(step)) return { ok: false, reason: 'invalid-step', message: '未知步骤：' + String(step) };
  const clock = () => toDate(now);
  const nowDate = clock();
  const state = loadPipelineState(loreDir);
  const plan = readPlanSafe(loreDir, nowDate);
  const mapInfo = readMapInfo(loreDir);
  const inputs = currentInputs(loreDir, { plan });
  applyInputResets(state, inputs);
  state.inputs = inputs;
  state.steps[step] = { status: 'skipped', at: clock().toISOString(), summary: '已跳过', error: null };
  const head = gitShortOf(loreDir);
  const next = computeNextStep(loreDir, state, { now: nowDate, plan, inputs, mapInfo, head });
  state.stage = next;
  savePipelineState(loreDir, state);
  return { ok: true, step, status: 'skipped', nextStep: next };
}

// recoverOnce：服务启动初始化时做一次（幂等）：无活动任务的 running 批次/步骤 → interrupted/failed。
export function recoverOnce(loreDir, { now = new Date() } = {}) {
  const key = keyOf(loreDir);
  if (ACTIVE_RUNS.has(key)) return { recovered: false, state: loadPipelineState(loreDir) };
  const state = loadPipelineState(loreDir);
  let changed = false;
  const at = toDate(now).toISOString();
  if (state.batch && state.batch.status === 'running') {
    state.batch.status = 'interrupted';
    state.batch.stopReason = 'server-restarted';
    changed = true;
    if (state.batch.kind && state.steps[state.batch.kind]) {
      state.steps[state.batch.kind] = { ...state.steps[state.batch.kind], status: 'failed', at, error: RESTART_ERROR };
    }
  }
  let strayStepRunning = false;
  for (const s of STEPS) {
    if (state.steps[s] && state.steps[s].status === 'running') {
      state.steps[s] = { ...state.steps[s], status: 'failed', at, error: RESTART_ERROR };
      strayStepRunning = true;
      changed = true;
    }
  }
  if (strayStepRunning && state.batch && state.batch.status && state.batch.status !== 'interrupted') {
    state.batch.status = 'interrupted';
    state.batch.stopReason = 'server-restarted';
    changed = true;
  }
  if (changed) {
    try {
      const plan = readPlanSafe(loreDir, toDate(now));
      const mapInfo = readMapInfo(loreDir);
      const inputs = currentInputs(loreDir, { plan });
      if (state.batch && state.batch.status === 'interrupted') {
        // 允许立刻开新批：stage 指向下一步（write 仍在 ai worklist 里则回到 write）。
        state.stage = computeNextStep(loreDir, state, { now: toDate(now), plan, inputs, mapInfo, head: gitShortOf(loreDir) });
      }
    } catch { /* stage 只是展示字段 */ }
    savePipelineState(loreDir, state);
  }
  return { recovered: changed, state };
}

// requestStop：置 stopRequested（当前页/当前批完成后停；已完成结果保留）。
export function requestStop(loreDir, { now = new Date() } = {}) {
  const key = keyOf(loreDir);
  const state = loadPipelineState(loreDir);
  const active = ACTIVE_RUNS.has(key) || (state.batch && state.batch.status === 'running');
  if (!active) return { ok: true, stopRequested: false, batch: state.batch ?? null };
  STOP_FLAGS.set(key, true);
  if (state.batch && state.batch.status === 'running') {
    state.batch.stopRequested = true;
    savePipelineState(loreDir, state);
  }
  return { ok: true, stopRequested: true, batch: state.batch ?? null };
}
export const stopPipeline = requestStop;
export const stopStep = requestStop;

function stopRequested(loreDir, state) {
  const key = keyOf(loreDir);
  if (STOP_FLAGS.get(key)) return true;
  if (state && state.batch && state.batch.stopRequested) return true;
  try {
    const disk = JSON.parse(readFileSync(pipelineStatePath(loreDir), 'utf8'));
    return Boolean(disk && disk.batch && disk.batch.status === 'running' && disk.batch.stopRequested === true);
  } catch { return false; }
}

// --- 写手链与计数包装 ---
function toChain(value) {
  if (!value) return [];
  if (Array.isArray(value)) return value.filter(Boolean);
  if (typeof value === 'object') return [value];
  return [];
}

async function resolveWriterChain(loreDir, { writer = null, resolveWriter = null } = {}) {
  let chain = [];
  if (typeof resolveWriter === 'function') chain = toChain(await resolveWriter({ loreDir }));
  else if (typeof writer === 'function') chain = toChain(await writer({ loreDir }));
  else chain = toChain(writer);
  if (!chain.length) {
    const stateDir = join(String(loreDir), '.state');
    const cfg = readSyncConfig(stateDir);
    // 设置页保存的 model / effort 必须透传给写手；旧实现只传 backend，mcode 会忽略设置页的模型，
    // dsh 只靠 resolveWriterModel 自己回读 sync.json 的 model（且 effort 完全没传）。
    chain = await resolveBackendChain(cfg.backend || 'auto', readWriterSelection(stateDir));
  }
  return chain;
}

// 真实写手调用计数包装：拦截 rewriteSegments / explainTerms；每次调用前执行 onBeforeCall。
export function wrapBackend(backend, onBeforeCall) {
  return new Proxy(backend, {
    get(target, prop) {
      const value = Reflect.get(target, prop, target);
      if ((prop === 'rewriteSegments' || prop === 'explainTerms') && typeof value === 'function') {
        return async function countedCall(...args) {
          onBeforeCall(prop);
          return value.apply(target, args);
        };
      }
      if (typeof value === 'function') return value.bind(target);
      return value;
    },
    set(target, prop, value) { target[prop] = value; return true; },
    has(target, prop) { return prop in target; },
  });
}

function startBatch(state, kind, pages, atIso) {
  state.batch = {
    id: kind + '-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6),
    kind, status: 'running', startedAt: atIso,
    pages: [...pages], done: 0, failed: 0, calls: 0, consecutiveFailed: 0,
    stopRequested: false, stopReason: null,
  };
  return state.batch;
}

function precheck(state, loreDir, { effectiveSchedule, scheduleConfig, force, clock }) {
  if (stopRequested(loreDir, state)) return 'stopped';
  if (!force && !isOffPeak(clock(), effectiveSchedule)) return 'peak';
  if (scheduleConfig.batch.maxCalls > 0 && state.batch.calls >= scheduleConfig.batch.maxCalls) return 'batch-calls';
  if (dailyCapReached(state, scheduleConfig, clock(), { force })) return 'daily-cap';
  return null;
}

function makeOnBeforeCall({ loreDir, state, clock, scheduleConfig, force, effectiveSchedule, checkDaily = false, checkPeak = false }) {
  return () => {
    if (scheduleConfig.batch.maxCalls > 0 && state.batch.calls >= scheduleConfig.batch.maxCalls) throw new PipelineCallCapError();
    if (checkDaily && dailyCapReached(state, scheduleConfig, clock(), { force })) throw new PipelineDailyCapError();
    if (checkPeak && !force && !isOffPeak(clock(), effectiveSchedule)) throw new PipelinePeakError();
    ensureCounterDay(state, clock());
    state.batch.calls += 1;
    bumpDailyCounter(state, clock());
    saveLive(loreDir, state);
  };
}

// --- 零 AI 步骤 ---
async function runMapStep(loreDir, state, { clock }) {
  state.steps.map = { status: 'running', at: clock().toISOString(), summary: state.steps.map?.summary ?? null, error: null };
  saveLive(loreDir, state);
  const outLines = []; const errLines = [];
  let code = 1;
  try {
    code = runMap({ repoRoot: dirname(resolve(String(loreDir))), loreDir, out: m => outLines.push(String(m)), err: m => errLines.push(String(m)) });
  } catch (e) { errLines.push(String(e?.message ?? e)); code = 1; }
  if (code === 0) {
    const summary = outLines.find(l => l.startsWith('✓')) || outLines[0] || '地图已生成';
    state.steps.map = { status: 'done', at: clock().toISOString(), summary, error: null };
    saveLive(loreDir, state);
    return { ok: true, step: 'map', summary };
  }
  const message = errLines.join('\n') || ('map 退出码 ' + code);
  state.steps.map = { status: 'failed', at: clock().toISOString(), summary: null, error: message };
  saveLive(loreDir, state);
  return { ok: false, step: 'map', reason: 'map-failed', message };
}

async function runPlanStep(loreDir, state, { clock }) {
  state.steps.plan = { status: 'running', at: clock().toISOString(), summary: state.steps.plan?.summary ?? null, error: null };
  saveLive(loreDir, state);
  try {
    const plan = planSync(loreDir, { now: clock() });
    const total = plan.worklist.length;
    const ai = plan.worklist.filter(w => w.ai).length;
    const mechanical = total - ai;
    const summary = 'worklist ' + total + ' 项（AI ' + ai + '，机械 ' + mechanical + '）';
    state.steps.plan = { status: 'done', at: clock().toISOString(), summary, error: null };
    const inputs = currentInputs(loreDir, { plan });
    state.fingerprints = { ...(state.fingerprints ?? {}), plan: { map: inputs.map, glossary: inputs.glossary } };
    state.inputs = inputs;
    saveLive(loreDir, state);
    return { ok: true, step: 'plan', summary, worklist: { total, ai, mechanical } };
  } catch (e) {
    const message = String(e?.message ?? e);
    state.steps.plan = { status: 'failed', at: clock().toISOString(), summary: null, error: message };
    saveLive(loreDir, state);
    return { ok: false, step: 'plan', reason: 'plan-failed', message };
  }
}

async function runFinalizeStep(loreDir, state, { clock }) {
  state.steps.finalize = { status: 'running', at: clock().toISOString(), summary: state.steps.finalize?.summary ?? null, error: null };
  saveLive(loreDir, state);
  try {
    const r = finalizeSync(loreDir, clock().toISOString(), { warn: () => {} });
    const summary = '已终装 ' + r.stamped.length + ' 页' + (r.materialized?.length ? '，补物化 ' + r.materialized.length + ' 页' : '');
    const issues = Array.isArray(r.issues) ? r.issues : [];
    const errText = issues.length ? issues.slice(0, 5).map(i => (i.kind || 'issue') + (i.page ? ':' + i.page : '') + (i.message ? ' — ' + i.message : '')).join('; ') : null;
    state.steps.finalize = { status: 'done', at: clock().toISOString(), summary, error: errText };
    saveLive(loreDir, state);
    return { ok: true, step: 'finalize', summary, stamped: r.stamped, issues };
  } catch (e) {
    const message = String(e?.message ?? e);
    state.steps.finalize = { status: 'failed', at: clock().toISOString(), summary: null, error: message };
    saveLive(loreDir, state);
    return { ok: false, step: 'finalize', reason: 'finalize-failed', message };
  }
}

// --- AI 步骤：write ---
async function runWriteStep(loreDir, state, ctx) {
  const { clock, scheduleConfig, effectiveSchedule, force } = ctx;
  let chain = [];
  try { chain = await resolveWriterChain(loreDir, ctx); } catch { chain = []; }
  if (!chain.length) {
    const message = '没有可用的写手后端（mcode / dsh）——先跑 lore doctor 或在设置里选写手';
    state.steps.write = { status: 'failed', at: clock().toISOString(), summary: null, error: message };
    saveLive(loreDir, state);
    return { ok: false, step: 'write', reason: 'no-writer', message };
  }
  const plan = readPlanSafe(loreDir, clock());
  const mapInfo = readMapInfo(loreDir);
  const glossary = readGlossarySafe(loreDir);
  const head = gitShortOf(loreDir);
  const aiItems = (plan.worklist ?? [])
    .filter(w => w && w.ai)
    .filter(w => !freshArtifact(loreDir, mapInfo, glossary, w, head))
    .sort((a, b) => (b.queued === true) - (a.queued === true));
  const limit = Math.max(1, Number.isInteger(scheduleConfig.batch.pages) ? scheduleConfig.batch.pages : 5);
  const selected = aiItems.slice(0, limit).map(w => w.page);
  if (!selected.length) {
    state.steps.write = { status: 'done', at: clock().toISOString(), summary: '没有待写页', error: null };
    saveLive(loreDir, state);
    return { ok: true, step: 'write', done: 0, calls: 0, message: '没有待写页' };
  }
  const atIso = clock().toISOString();
  state.steps.write = { status: 'running', at: atIso, summary: '本批 ' + selected.length + ' 页', error: null };
  const batch = startBatch(state, 'write', selected, atIso);
  saveLive(loreDir, state);
  const onCall = makeOnBeforeCall({ loreDir, state, clock, scheduleConfig, force, effectiveSchedule, checkDaily: false, checkPeak: false });
  const wrapped = chain.map(b => wrapBackend(b, onCall));
  const consecutiveLimit = scheduleConfig.batch.consecutiveFailures;
  const results = [];
  let stopReason = null; let lastError = null;
  for (const pageId of selected) {
    const pre = precheck(state, loreDir, { effectiveSchedule, scheduleConfig, force, clock });
    if (pre) { stopReason = pre; break; }
    let res = null;
    let abortedMsg = null;
    try {
      const r = await writeSync(loreDir, { backends: wrapped, only: pageId, maxPages: 1, timeoutMs: ctx.timeoutMs ?? 1_200_000, now: clock });
      if (r && r.aborted) abortedMsg = typeof r.aborted === 'string' ? r.aborted : 'out-of-bound write detected';
      if (r && r.results && r.results[0] && r.results[0].aborted) {
        abortedMsg = typeof r.results[0].aborted === 'string' ? r.results[0].aborted : (abortedMsg ?? 'out-of-bound write detected');
      }
      res = r && r.results ? r.results[0] ?? null : null;
    } catch (e) {
      res = { ok: false, error: String(e?.message ?? e) };
    }
    if (res && !res.ok && isControlError(res.error, 'PIPELINE_CALL_CAP')) { stopReason = 'batch-calls'; break; }
    if (!res) res = { ok: false, error: '写页没有返回结果' };
    if (res.ok) {
      batch.done += 1;
      batch.consecutiveFailed = 0;
      results.push({ page: pageId, ok: true });
    } else {
      batch.failed += 1;
      batch.consecutiveFailed += 1;
      lastError = String(res.error ?? 'failed');
      results.push({ page: pageId, ok: false, error: lastError });
    }
    saveLive(loreDir, state);
    // t-95 #3：越界写入（aborted）必须立刻停写，后续页不再尝试。
    if (abortedMsg) { stopReason = 'aborted'; lastError = lastError ?? abortedMsg; break; }
    if (batch.consecutiveFailed >= consecutiveLimit) { stopReason = 'consecutive-failures'; break; }
    // t-95 #2：批次调用上限只在循环头的 precheck 判——最后一页正好用满上限仍是完整成功批。
    if (dailyCapReached(state, scheduleConfig, clock(), { force })) { stopReason = 'daily-cap'; break; }
    if (stopRequested(loreDir, state)) { stopReason = 'stopped'; break; }
    if (!force && !isOffPeak(clock(), effectiveSchedule)) { stopReason = 'peak'; break; }
  }
  if (stopReason) {
    batch.status = 'stopped';
    batch.stopReason = stopReason;
    if (stopReason === 'stopped') batch.stopRequested = true;
  } else {
    batch.status = 'done';
    batch.stopReason = null;
  }
  const summary = '成功 ' + batch.done + ' 页、失败 ' + batch.failed + ' 页、用 ' + batch.calls + ' 次调用';
  if (batch.status === 'done' && batch.failed === 0) {
    state.steps.write = { status: 'done', at: clock().toISOString(), summary, error: null };
  } else if (stopReason === 'stopped') {
    state.steps.write = { status: 'todo', at: clock().toISOString(), summary, error: null };
  } else {
    state.steps.write = { status: 'failed', at: clock().toISOString(), summary, error: lastError ?? stopReason ?? '部分页面失败' };
  }
  saveLive(loreDir, state);
  return { ok: stopReason === null, step: 'write', batch, status: batch.status, stopReason, calls: batch.calls, done: batch.done, failed: batch.failed, results, ...(lastError ? { error: lastError } : {}) };
}

// --- AI 步骤：glossary（每批 ≤3 词一次调用；单批非法 JSON 重试也计数；触顶保留已写词） ---
async function runGlossaryStep(loreDir, state, ctx) {
  const { clock, scheduleConfig, effectiveSchedule, force } = ctx;
  let chain = [];
  try { chain = await resolveWriterChain(loreDir, ctx); } catch { chain = []; }
  if (!chain.length) {
    const message = '没有可用的写手后端（mcode / dsh）';
    state.steps.glossary = { status: 'failed', at: clock().toISOString(), summary: null, error: message };
    saveLive(loreDir, state);
    return { ok: false, step: 'glossary', reason: 'no-writer', message };
  }
  let candidates = [];
  try { candidates = collectCandidates({ loreDir }); } catch (e) {
    const message = '收集术语候选失败：' + String(e?.message ?? e);
    state.steps.glossary = { status: 'failed', at: clock().toISOString(), summary: null, error: message };
    saveLive(loreDir, state);
    return { ok: false, step: 'glossary', reason: 'glossary-candidates', message };
  }
  let prior = null;
  try { prior = readGlossary(loreDir); } catch (e) {
    const message = '读取 glossary.json 失败：' + String(e?.message ?? e);
    state.steps.glossary = { status: 'failed', at: clock().toISOString(), summary: null, error: message };
    saveLive(loreDir, state);
    return { ok: false, step: 'glossary', reason: 'glossary-invalid', message };
  }
  const existing = new Map((prior?.terms ?? []).map(t => [String(t.term), t]));
  const pending = candidates.filter(c => {
    const p = existing.get(String(c.term));
    return !(p && p.sourceHash === c.sourceHash && typeof p.plain === 'string' && p.plain.trim() !== '');
  });
  if (!pending.length) {
    const summary = '没有待写术语（0 次调用）';
    state.steps.glossary = { status: 'done', at: clock().toISOString(), summary, error: null };
    saveLive(loreDir, state);
    return { ok: true, step: 'glossary', calls: 0, written: 0, summary, batch: null };
  }
  const atIso = clock().toISOString();
  state.steps.glossary = { status: 'running', at: atIso, summary: '待写 ' + pending.length + ' 个术语', error: null };
  const batch = startBatch(state, 'glossary', pending.map(c => c.term), atIso);
  saveLive(loreDir, state);
  const onCall = makeOnBeforeCall({ loreDir, state, clock, scheduleConfig, force, effectiveSchedule, checkDaily: false, checkPeak: false });
  const wrapped = wrapBackend(chain[0], onCall);
  const size = Math.max(1, Math.min(3, Number.isInteger(DEFAULT_FILL_BATCH_SIZE) ? DEFAULT_FILL_BATCH_SIZE : 3));
  const repoRoot = dirname(resolve(String(loreDir)));
  let currentGlossary = prior;
  let written = 0; let stopReason = null; let lastError = null;
  for (let i = 0; i < pending.length; i += size) {
    const pre = precheck(state, loreDir, { effectiveSchedule, scheduleConfig, force, clock });
    if (pre) { stopReason = pre; break; }
    const chunk = pending.slice(i, i + size);
    let r = null; let err = null;
    try {
      r = await fillPlain({ terms: chunk, backend: wrapped, glossary: currentGlossary, batchSize: chunk.length, repoRoot });
    } catch (e) { err = e; }
    if (err) { lastError = String(err?.message ?? err); stopReason = 'glossary-failed'; batch.failed += 1; break; }
    const fb = (r.failedBatches ?? [])[0];
    if (fb && isControlError(fb.error, 'PIPELINE_CALL_CAP')) { stopReason = 'batch-calls'; break; }
    if (fb && isControlError(fb.error, 'PIPELINE_DAILY_CAP')) { stopReason = 'daily-cap'; break; }
    if (r.pending > 0 && r.written === 0) {
      lastError = fb?.error ?? '术语表批次未写入任何词';
      batch.failed += 1; stopReason = 'glossary-failed'; break;
    }
    if (r.glossary) { currentGlossary = r.glossary; writeGlossary(loreDir, currentGlossary); }
    written += r.written || 0;
    batch.done += r.written || 0;
    saveLive(loreDir, state);
    // t-95 #2：与写页同口径——是否还有下一批由循环头 precheck 决定，最后一批用满上限不算停批。
    if (dailyCapReached(state, scheduleConfig, clock(), { force })) { stopReason = 'daily-cap'; break; }
    if (stopRequested(loreDir, state)) { stopReason = 'stopped'; break; }
    if (!force && !isOffPeak(clock(), effectiveSchedule)) { stopReason = 'peak'; break; }
  }
  if (stopReason) {
    batch.status = stopReason === 'glossary-failed' ? 'failed' : 'stopped';
    batch.stopReason = stopReason;
    if (stopReason === 'stopped') batch.stopRequested = true;
  } else {
    batch.status = 'done';
    batch.stopReason = null;
  }
  const summary = '已写 ' + written + ' 个词、用 ' + batch.calls + ' 次调用' + (stopReason ? '（' + stopReason + '）' : '');
  if (!stopReason) state.steps.glossary = { status: 'done', at: clock().toISOString(), summary, error: null };
  else if (stopReason === 'stopped') state.steps.glossary = { status: 'todo', at: clock().toISOString(), summary, error: null };
  else state.steps.glossary = { status: 'failed', at: clock().toISOString(), summary, error: lastError ?? stopReason };
  saveLive(loreDir, state);
  return { ok: !stopReason, step: 'glossary', batch, status: batch.status, stopReason, calls: batch.calls, written, done: batch.done, error: lastError ?? undefined };
}

// --- AI 步骤：home（1 次调用计数；两段式触发时 2 次） ---
async function runHomeStep(loreDir, state, ctx) {
  const { clock, scheduleConfig, effectiveSchedule, force } = ctx;
  let chain = [];
  try { chain = await resolveWriterChain(loreDir, ctx); } catch { chain = []; }
  if (!chain.length) {
    const message = '没有可用的写手后端（mcode / dsh）';
    state.steps.home = { status: 'failed', at: clock().toISOString(), summary: null, error: message };
    saveLive(loreDir, state);
    return { ok: false, step: 'home', reason: 'no-writer', message };
  }
  const atIso = clock().toISOString();
  state.steps.home = { status: 'running', at: atIso, summary: '正在写首页', error: null };
  const batch = startBatch(state, 'home', ['home'], atIso);
  saveLive(loreDir, state);
  const onCall = makeOnBeforeCall({ loreDir, state, clock, scheduleConfig, force, effectiveSchedule, checkDaily: true, checkPeak: true });
  const wrapped = chain.map(b => wrapBackend(b, onCall));
  let result = null; let thrown = null;
  try {
    result = await refreshHome(loreDir, { backends: wrapped, now: clock, manual: true, warn: () => {} });
  } catch (e) { thrown = e; }
  const failMsg = thrown ? String(thrown?.message ?? thrown) : (result && result.ok === false ? String(result.failure?.message ?? result.failure?.reasonKind ?? '首页生成失败') : null);
  let stopReason = null;
  if (failMsg && isControlError(failMsg, 'PIPELINE_CALL_CAP')) stopReason = 'batch-calls';
  else if (failMsg && isControlError(failMsg, 'PIPELINE_DAILY_CAP')) stopReason = 'daily-cap';
  else if (failMsg && isControlError(failMsg, 'PIPELINE_PEAK')) stopReason = 'peak';
  const ok = !thrown && result && result.ok === true;
  if (ok) {
    batch.status = 'done'; batch.stopReason = null; batch.done = 1; batch.failed = 0;
    const summary = result.cacheHit ? '首页已是最新（缓存命中，0 次调用）' : ('首页已生成（调用 ' + batch.calls + ' 次）');
    state.steps.home = { status: 'done', at: clock().toISOString(), summary, error: null };
  } else if (stopReason) {
    batch.status = 'stopped'; batch.stopReason = stopReason; batch.failed = 1;
    const err = stopReason === 'daily-cap' ? '今天已达调用上限' : (stopReason === 'peak' ? '进入高峰时段，已停止' : '本批调用上限');
    state.steps.home = { status: 'failed', at: clock().toISOString(), summary: null, error: err };
  } else {
    batch.status = 'failed'; batch.stopReason = 'home-failed'; batch.failed = 1;
    state.steps.home = { status: 'failed', at: clock().toISOString(), summary: null, error: failMsg ?? '首页生成失败' };
  }
  saveLive(loreDir, state);
  return { ok, step: 'home', batch, status: batch.status, stopReason: batch.stopReason, calls: batch.calls, result, ...(failMsg && !ok ? { error: failMsg } : {}) };
}

// --- 同步闸门预检（t-95 #12）：runStep 与 server POST /api/pipeline/step 共用，
//     只读不写盘；返回 ok:false 时调用方直接回 reason，绝不回 started:true。---
export function precheckRunStep(loreDir, options = {}) {
  const force = options.force === true;
  const clock = () => toDate(options.now);
  const nowDate = clock();
  const state = loadPipelineState(loreDir);
  const plan = readPlanSafe(loreDir, nowDate);
  const mapInfo = readMapInfo(loreDir);
  const inputs = currentInputs(loreDir, { plan });
  // 先按输入变化复位 skipped（内存里；真正执行才落盘，被闸拒绝时不写盘）。
  applyInputResets(state, inputs);
  let step = options.step;
  if (step === undefined || step === null || step === '') {
    step = computeNextStep(loreDir, state, { now: nowDate, plan, inputs, mapInfo, head: gitShortOf(loreDir) });
  }
  if (step === 'done') return { ok: true, done: true, step: 'done', message: '流水线已是最新，没有待执行步骤' };
  if (!STEPS.includes(step)) return { ok: false, reason: 'invalid-step', step, message: '未知步骤：' + String(step) };
  const key = keyOf(loreDir);
  if (ACTIVE_RUNS.has(key)) return { ok: false, reason: 'busy', step, message: '该仓库已有流水线任务在运行' };
  const writerName = options.scheduleWriter ?? options.writerName ?? currentWriterName(loreDir);
  const scheduleConfig = loadSchedule(loreDir);
  const effectiveSchedule = resolveSchedule(scheduleConfig, writerName);
  if (AI_SET.has(step)) {
    if (!force && !isOffPeak(nowDate, effectiveSchedule)) {
      const nextAt = nextOffPeakAt(nowDate, effectiveSchedule);
      const nextIso = nextAt ? nextAt.toISOString() : null;
      return {
        ok: false, reason: 'peak', step, writerName,
        nextOffPeakAt: nextIso,
        ...(nextIso ? {} : { noOffPeak: true }),
        message: nextIso
          ? '现在是高峰时段（写手 ' + writerName + '），本次未调用写手；下一个闲时：' + nextIso + '（确认后可带 force:true 强制执行）'
          : '现在是高峰时段（写手 ' + writerName + '），当前时段配置没有可用的闲时，本次未调用写手（确认后可带 force:true 强制执行）',
      };
    }
    const dailyCap = scheduleConfig.batch.dailyCap;
    const used = todayCallsOf(state, nowDate);
    if (dailyCapReached(state, scheduleConfig, nowDate, { force })) {
      return {
        ok: false, reason: 'daily-cap', step, writerName, used, dailyCap,
        message: '今天已达调用上限（' + used + ' / ' + dailyCap + ' 次）；明天自动重置，或确认后带 force:true 强制执行本次',
      };
    }
  }
  return { ok: true, done: false, step, key, state, plan, mapInfo, inputs, nowDate, writerName, scheduleConfig, effectiveSchedule };
}

// --- runStep 主入口 ---
export async function runStep(loreDir, options = {}) {
  const force = options.force === true;
  const rerun = options.rerun === true;
  const clock = () => toDate(options.now);
  const key = keyOf(loreDir);
  // t-95 #8：库层单飞——不只依赖 server 的 PIPELINE_TASKS。
  if (ACTIVE_RUNS.has(key)) return { ok: false, reason: 'busy', step: options.step ?? null, message: '该仓库已有流水线任务在运行' };
  const pre = precheckRunStep(loreDir, options);
  if (pre.done) return { ok: true, step: 'done', done: true, message: pre.message };
  if (!pre.ok) {
    const rejection = { ok: false, reason: pre.reason, step: pre.step };
    if (pre.reason === 'peak') {
      rejection.nextOffPeakAt = pre.nextOffPeakAt;
      if (pre.noOffPeak) rejection.noOffPeak = true;
    }
    if (pre.reason === 'daily-cap') { rejection.used = pre.used; rejection.dailyCap = pre.dailyCap; }
    if (pre.message) rejection.message = pre.message;
    return rejection;
  }
  if (ACTIVE_RUNS.has(key)) return { ok: false, reason: 'busy', step: pre.step, message: '该仓库已有流水线任务在运行' };
  const { state, inputs, writerName, scheduleConfig, effectiveSchedule } = pre;
  const step = pre.step;
  const token = { step };
  ACTIVE_RUNS.set(key, token);
  try {
    if (rerun) state.steps[step] = { status: 'todo', at: null, summary: null, error: null };
    state.inputs = inputs;
    ensureCounterDay(state, clock());
    const ctx = {
      clock, scheduleConfig, effectiveSchedule, force, writerName,
      writer: options.writer ?? null,
      resolveWriter: options.resolveWriter ?? null,
      timeoutMs: options.timeoutMs ?? 1_200_000,
    };
    let result;
    if (step === 'map') result = await runMapStep(loreDir, state, ctx);
    else if (step === 'glossary') result = await runGlossaryStep(loreDir, state, ctx);
    else if (step === 'plan') result = await runPlanStep(loreDir, state, ctx);
    else if (step === 'write') result = await runWriteStep(loreDir, state, ctx);
    else if (step === 'finalize') result = await runFinalizeStep(loreDir, state, ctx);
    else if (step === 'home') result = await runHomeStep(loreDir, state, ctx);
    else result = { ok: false, step, reason: 'invalid-step' };
    // 步骤结束后更新基线指纹与下一步 stage（一次性落盘）。
    const afterNow = clock();
    const afterPlan = readPlanSafe(loreDir, afterNow);
    const afterInputs = currentInputs(loreDir, { plan: afterPlan });
    state.inputs = afterInputs;
    const afterMap = readMapInfo(loreDir);
    const head = gitShortOf(loreDir);
    state.stage = computeNextStep(loreDir, state, { now: afterNow, plan: afterPlan, inputs: afterInputs, mapInfo: afterMap, head });
    saveLive(loreDir, state);
    return result;
  } catch (e) {
    const message = String(e?.message ?? e);
    if (state.steps[step]) state.steps[step] = { ...state.steps[step], status: 'failed', at: clock().toISOString(), error: message };
    if (state.batch && state.batch.status === 'running') { state.batch.status = 'failed'; state.batch.stopReason = 'error'; }
    state.stage = step;
    try { savePipelineState(loreDir, state); } catch { /* best-effort */ }
    return { ok: false, step, reason: 'error', message };
  } finally {
    if (ACTIVE_RUNS.get(key) === token) ACTIVE_RUNS.delete(key);
    STOP_FLAGS.delete(key);
  }
}

// --- pipelineStatus 只读快照（t-95 #1）---
// 便宜签名：只 stat 少数已知文件 + 递归目录 mtime + journal 文件 stat（不读页面正文、不 spawn git）。
function treeDirMtimeFp(dir, rel = '', out = []) {
  let st = null;
  try { st = statSync(dir); } catch { return out; }
  if (!st.isDirectory()) return out;
  out.push(rel + ':' + st.mtimeMs);
  let entries = [];
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  for (const e of entries) {
    if (e.name.startsWith('.')) continue;
    if (e.isDirectory()) treeDirMtimeFp(join(dir, e.name), rel ? rel + '/' + e.name : e.name, out);
  }
  return out;
}

function treeFileFp(dir, rel = '', out = []) {
  let entries = [];
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  for (const e of entries) {
    if (e.name.startsWith('.')) continue;
    const abs = join(dir, e.name);
    const nextRel = rel ? rel + '/' + e.name : e.name;
    if (e.isDirectory()) treeFileFp(abs, nextRel, out);
    else if (e.isFile()) {
      try { const st = statSync(abs); out.push(nextRel + ':' + st.mtimeMs + ':' + st.size); } catch { /* 读不到按无变化处理 */ }
    }
  }
  return out;
}

function gitRefsFp(loreDir) {
  const repoRoot = dirname(resolve(String(loreDir)));
  const gitDir = join(repoRoot, '.git');
  if (!existsSync(gitDir)) return '';
  let st = null;
  try { st = statSync(gitDir); } catch { return ''; }
  if (!st.isDirectory()) return fileFp(gitDir) ?? '';
  const parts = ['HEAD', 'packed-refs', 'index'].map(name => name + '=' + (fileFp(join(gitDir, name)) ?? ''));
  parts.push('refs=' + treeFileFp(join(gitDir, 'refs')).join(','));
  parts.push('logs=' + treeFileFp(join(gitDir, 'logs')).join(','));
  return parts.join(';');
}

function statusSignature(loreDir) {
  const root = String(loreDir);
  const repoRoot = dirname(resolve(root));
  const pieces = [
    'pipeline=' + (fileFp(pipelineStatePath(root)) ?? ''),
    'map=' + (mapFp(root) ?? ''),
    'glossary=' + (glossaryFp(root) ?? ''),
    'home=' + (fileFp(join(root, 'wiki', '.home.json')) ?? ''),
    'manifest=' + (fileFp(join(root, 'wiki', '.manifest.json')) ?? ''),
    'readme=' + (fileFp(join(repoRoot, 'README.md')) ?? ''),
    'package=' + (fileFp(join(repoRoot, 'package.json')) ?? ''),
    'gates=' + (fileFp(join(root, '.state', 'gates.json')) ?? ''),
    'queue=' + (fileFp(join(root, '.state', 'rewrite-requests.ndjson')) ?? ''),
    'wikiDirs=' + treeDirMtimeFp(join(root, 'wiki')).join(','),
    'writeDirs=' + treeDirMtimeFp(join(root, '.state', 'write')).join(','),
    'journal=' + treeFileFp(join(root, 'journal')).join(','),
    'git=' + gitRefsFp(root),
  ];
  return sha(pieces.join('\n'));
}

// pipelineStatus：只读视图（零副作用——不写盘、不调用 recoverOnce）。
// 命中快照缓存时零 git spawn、零全量页读取；输入文件/目录变化或 TTL 到点才重建快照。
export function pipelineStatus(loreDir, { writer = null, scheduleWriter = null, now = new Date(), gitExec = execFileSync } = {}) {
  const nowDate = toDate(now);
  const cacheKey = keyOf(loreDir);
  const sig = statusSignature(loreDir);
  const realNow = Date.now();
  let cached = STATUS_CACHE.get(cacheKey);
  if (!cached || cached.sig !== sig || realNow < cached.atMs) {
    const snapState = loadPipelineState(loreDir);
    const plan = readPlanSafe(loreDir, nowDate);
    const mapInfo = readMapInfo(loreDir);
    const inputs = currentInputs(loreDir, { plan, gitExec });
    const head = gitShortOf(loreDir, gitExec);
    const glossary = readGlossarySafe(loreDir);
    const facts = {
      remainingAi: remainingAiCount(loreDir, plan, mapInfo, glossary, head),
      mechanical: (plan?.worklist ?? []).some(w => w && !w.ai),
      unfinalized: hasUnfinalized(loreDir, mapInfo),
      homeNeeds: mapInfo ? homeStateReadOnly(loreDir, mapInfo, { gitExec }).needsAi : true,
      glossaryExists: existsSync(join(String(loreDir), 'glossary.json')),
    };
    cached = { sig, atMs: realNow, snap: { state: snapState, plan, mapInfo, inputs, head, facts } };
    STATUS_CACHE.set(cacheKey, cached);
  } else {
    cached.atMs = realNow;
  }
  const snap = cached.snap;
  const rawState = snap.state;
  const plan = snap.plan;
  const mapInfo = snap.mapInfo;
  const inputs = snap.inputs;
  let state;
  try { state = JSON.parse(JSON.stringify(rawState)); } catch { state = rawState; }
  applyInputResets(state, inputs);
  if (!state.inputs) state.inputs = inputs;
  // planSync 已拿到当前 HEAD 短 sha（map.base），复用它，避免每轮再 spawn 两次 git。
  const head = (snap.plan && snap.plan.map && snap.plan.map.base) || gitShortOf(loreDir, gitExec);
  const next = computeNextStep(loreDir, state, { now: nowDate, plan, inputs, mapInfo, head, facts: snap.facts });
  const today = shanghaiDateString(nowDate);
  const todayCalls = rawState.counters && rawState.counters.day === today ? Number(rawState.counters.calls) || 0 : 0;
  const writerName = scheduleWriter || (typeof writer === 'string' && writer ? writer : currentWriterName(loreDir));
  const scheduleConfig = loadSchedule(loreDir);
  const effectiveSchedule = resolveSchedule(scheduleConfig, writerName);
  const offPeak = isOffPeak(nowDate, effectiveSchedule);
  const nextAt = nextOffPeakAt(nowDate, effectiveSchedule);
  const total = Array.isArray(plan.worklist) ? plan.worklist.length : 0;
  const aiRaw = Array.isArray(plan.worklist) ? plan.worklist.filter(w => w && w.ai).length : 0;
  const mechanical = total - aiRaw;
  const remainingAi = snap.facts.remainingAi;
  const scheduleSummary = { ...effectiveSchedule, batch: { ...scheduleConfig.batch } };
  // t-95 #10/#11：视图不改写磁盘态——steps 原样来自磁盘（含未应用输入复位 / 未派生）；
  // 派生结果单独放 stepsEffective / effectiveStatuses。glossary.json 已存在而流程没跑过 glossary → 派生 done。
  let diskSteps;
  let effectiveSteps;
  try {
    diskSteps = JSON.parse(JSON.stringify(rawState.steps));
    effectiveSteps = JSON.parse(JSON.stringify(state.steps));
  } catch {
    diskSteps = rawState.steps;
    effectiveSteps = state.steps;
  }
  if (snap.facts.glossaryExists && effectiveSteps.glossary && effectiveSteps.glossary.status === 'todo') {
    effectiveSteps.glossary = {
      ...effectiveSteps.glossary,
      status: 'done',
      summary: effectiveSteps.glossary.summary ?? '术语表已存在（派生完成）',
      error: null,
    };
  }
  const effectiveStatuses = {};
  for (const s of STEPS) effectiveStatuses[s] = effectiveSteps[s]?.status ?? 'todo';
  return {
    version: PIPELINE_VERSION,
    stage: next, nextStep: next, currentStep: next,
    steps: diskSteps,
    stepsEffective: effectiveSteps,
    effectiveStatuses,
    batch: rawState.batch ?? null,
    counters: { day: today, calls: todayCalls },
    todayCalls, callsToday: todayCalls,
    worklist: { total, ai: aiRaw, mechanical },
    worklistTotal: total, worklistAi: aiRaw, worklistMechanical: mechanical, remainingAi,
    schedule: scheduleSummary,
    config: scheduleSummary,
    scheduleConfig,
    writer: writerName,
    offPeak, isOffPeak: offPeak, peak: !offPeak,
    nextOffPeakAt: nextAt ? nextAt.toISOString() : null,
    noOffPeak: nextAt === null,
    nextOffPeakHint: nextAt === null ? '无闲时' : null,
    dailyCap: scheduleConfig.batch.dailyCap,
    batchConfig: scheduleConfig.batch,
    active: isPipelineActive(loreDir),
    now: nowDate.toISOString(),
  };
}
