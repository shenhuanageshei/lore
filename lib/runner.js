// lib/runner.js —— B2 自动重写运行器（spec 2026-06-10-lore-auto-rewrite；P4b 适配 P2 新管线）。
// 自动档 = 消费 planSync 的新工单（页面身份 = map 的模块 id），逐页调写手只写四段（lib/write.js）；
// 页面本体由 finalize 组装。ticker 判定（静默期 / schedule / 防叠跑 / 轮间冷却 / 预算闸）仍是本文件的纯函数。
import { join, resolve } from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseFrontmatter } from './manifest.js';
import {
  readSyncConfig, readBudgetConfig, writeRunnerPid, clearRunnerPid, appendAutoRun, readRewriteRequests,
  runnerAlive, readAutoPending, clearAutoPending, readAutoRuns,
} from './syncstate.js';
import { isAlive } from './serve.js';
import { resolveBackendChain } from './backend.js';
import { budgetStatus } from './cost.js';

// axisPrompt 已搬至 lib/backend.js（旧整页重写链共用 prompt 构造）——re-export 保既有 import 兼容。
export { axisPrompt } from './backend.js';

// ticker 判定：静默期 / schedule 到点 / 防叠跑 / 轮间冷却 / 预算闸，全在这一个纯函数（可测）。
// budget 由调用方（tickAuto）算好传入（lib/cost.js 的 budgetStatus）——本函数只读入参、不碰磁盘。
export function shouldRunAuto({ config, pendingTs, lastRunDate, lastRunTs, now, runnerAlive, budget = null }) {
  if (runnerAlive || config.mode !== 'auto') return { run: false, reason: null };
  // 预算闸（S6）：每版本 token 上限用尽 → 不启动，等人工放行（清 budget.json 或发新版本）。
  // 未配置预算 → budget 为 null → 与今天完全一致。
  if (budget?.exceeded) return { run: false, reason: 'budget' };
  // 轮间冷却：失败页留在队列时 queueTs 恒旧，若无此闸会每分钟重跑一轮（重试风暴，实测踩过）
  if (lastRunTs && now.getTime() - new Date(lastRunTs).getTime() < config.debounce_minutes * 60_000) {
    return { run: false, reason: null };
  }
  if (pendingTs) {
    const quietMs = now.getTime() - new Date(pendingTs).getTime();
    if (quietMs >= config.debounce_minutes * 60_000) return { run: true, reason: 'debounce' };
  }
  if (config.schedule) {
    const [hh, mm] = config.schedule.split(':').map(Number);
    const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    const due = new Date(now); due.setHours(hh, mm, 0, 0);
    if (now >= due && lastRunDate !== today) return { run: true, reason: 'schedule' };
  }
  return { run: false, reason: null };
}

// 一轮 auto 的「结束时间」——冷却闸的唯一合法起点。
// 旧记录只有 ts（开始）+ total_ms：用 ts + total_ms 反推，兼容历史 ndjson。
// 都没有时退回 ts（老行为，至少不会让 ticker 永久停摆）。
export function runEndedAt(run) {
  if (!run) return null;
  if (run.ended) return run.ended;
  if (run.ts && Number.isFinite(run.total_ms)) return new Date(new Date(run.ts).getTime() + run.total_ms).toISOString();
  return run.ts ?? null;
}

// 质量门（全机械，写盘前）：非空 → frontmatter 完整 → 哨兵在（按页型：HOME=HOME_STATUS，其余=JOURNAL）
// → 防截断。第三参 page 可省（旧调用兼容，按普通页处理）。
// P4b：mermaid / 机制档闸门已随重设计删除（规格 §13）；本函数只保留旧整页链的兜底校验。
const SENTINEL_RE = /<!--\s*(LORE_JOURNAL|LORE_HOME_STATUS):START\s*-->[\s\S]*?<!--\s*\1:END\s*-->/g;
const toTokenForm = t => (t ?? '').replace(SENTINEL_RE, (_, name) => `{{${name}}}`);

export function qualityGate(newText, oldText, page = {}) {
  if (!newText || !newText.trim()) return { ok: false, reason: 'empty' };
  const { data } = parseFrontmatter(newText);
  if (!data.title || !data.summary) return { ok: false, reason: 'frontmatter missing title/summary' };
  const pp = page.path ?? '';
  const sentinel = (pp === 'HOME.md' || pp.endsWith('/HOME.md')) ? 'LORE_HOME_STATUS' : 'LORE_JOURNAL';
  if (!newText.includes(`{{${sentinel}}}`) && !newText.includes(`${sentinel}:START`)) {
    return { ok: false, reason: 'journal token/sentinel destroyed' };
  }
  if (toTokenForm(newText).length < toTokenForm(oldText).length / 3) {
    return { ok: false, reason: 'truncated (<1/3 of previous)' };
  }
  return { ok: true };
}

// 主流程：新管线一轮。
//   planSync（六类 reason，blocked 页已排除）→ 只取 AI 类工单 → 逐页串行后端链 writePage 四段
//   → 有页落盘才 spawn finalize（组装 / 盖戳 / manifest）。
//   记账在 writeSync 内（每次 LLM 调用一行，page = 模块 id）；本函数只管 pid、轮次历史与 finalize。
export async function runAuto(loreDir, { backend, fallbackBackends = [], maxPages, timeoutMs = 1_200_000, spawnFn = spawn, now = () => new Date() } = {}) {
  const stateDir = join(loreDir, '.state');
  const config = readSyncConfig(stateDir);
  const limit = maxPages ?? config.max_pages;
  // 工单里只有 AI 类 reason 会调写手（规格 §10：map-changed / glossary-changed 不叫 AI）。
  // 后端链按调用方给的顺序；空链 = fail-closed（绝不静默回落到探测链——那会绕开预算与 enabled 配置）。
  const chain = [backend, ...fallbackBackends].filter(Boolean);
  writeRunnerPid(stateDir, process.pid);
  const started = now();
  let results = [];
  let error = null;
  try {
    if (!chain.length) throw new Error('lore: runAuto requires an explicit backend chain (auto 档不隐式探测写手)');
    const { writeSync } = await import('./sync.js');   // 动态：避免 runner←sync←(graph/docs/home…) 的常驻加载链进 ticker 判定路径
    const r = await writeSync(loreDir, { backends: chain, maxPages: limit, timeoutMs, now });
    results = r.results.map(x => ({
      page: x.page,
      ok: x.ok,
      ...(x.ok ? { backend: x.backend ?? null } : { reason: x.error ?? 'failed', ...(x.backend ? { backend: x.backend } : {}) }),
      ms: x.ms,
    }));
  } catch (e) {
    // 配置级失败（无地图 / 无写手）：记下原因、本轮零页；CLI 据此报错退出，绝不假装跑过。
    error = String(e?.message ?? e);
  } finally {
    clearRunnerPid(stateDir);
  }
  const ended = now();
  appendAutoRun(stateDir, {
    ts: started.toISOString(), ended: ended.toISOString(), pages: results,
    total_ms: ended.getTime() - started.getTime(), ...(error ? { error } : {}),
  });
  if (results.some(r => r.ok)) {                           // 有页写才值得组装（writePage 只落四段，页体由 finalize 拼）
    const syncJs = fileURLToPath(new URL('./sync.js', import.meta.url));
    const child = spawnFn(process.execPath, [syncJs, 'finalize', loreDir], { detached: true, stdio: 'ignore', windowsHide: true });
    child.once?.('error', () => {});
    child.unref();
  }
  return { pages: results, total_ms: ended.getTime() - started.getTime(), ...(error ? { error } : {}) };
}

// ticker 的单 repo 判定+触发（server.js CLI 与 portal __run 共用）。永不抛——ticker 不能击落宿主。
export function tickAuto(loreDir, { spawnFn = spawn } = {}) {
  try {
    const stateDir = join(loreDir, '.state');
    const config = readSyncConfig(stateDir);
    if (config.mode !== 'auto') return { run: false };
    const runs = readAutoRuns(stateDir, 1);
    // 排队即意图：rewrite 队列非空时，最新排队时间视同 commit pending——
    // 用户只点「✍ 排队」不 commit 也会在静默期后触发（同 debounce 防连点风暴）。
    const queue = readRewriteRequests(stateDir);
    const queueTs = queue.length ? queue[queue.length - 1].ts : null;
    const pendingTs = readAutoPending(stateDir) ?? queueTs;
    // 预算闸：只在显式配置了预算时才算（未配置 → null → shouldRunAuto 不看它）。
    // 维度取自 budget.json（tokens|calls|ms；缺省 calls——后端不回报 token 用量，token 维度算不出超支）。
    const budgetCfg = readBudgetConfig(stateDir);
    const budget = budgetCfg.budget == null ? null
      : budgetStatus({ stateDir, repoRoot: join(resolve(loreDir), '..'), budget: budgetCfg.budget, dimension: budgetCfg.dimension });
    const d = shouldRunAuto({
      config,
      pendingTs,
      lastRunDate: runs[0]?.ts?.slice(0, 10) ?? null,
      // 冷却起点 = 上一轮「结束」时间：一轮 max_pages×per-page 可达 100+ 分钟，用开始时间
      // 算冷却等于没有冷却（跑完时早已超过 debounce，立刻接下一轮）。2026-11-30 实测 27 轮/天。
      lastRunTs: runEndedAt(runs[0]),
      now: new Date(),
      runnerAlive: runnerAlive(stateDir, isAlive),   // 带 ts 过期判定：防 pid 复用/卡死永久死锁
      budget,
    });
    // 超预算也走这里：不 spawn、不清 pending（pending 留着，放行后下一 tick 立刻跑）——「无副作用」
    if (!d.run) return d.reason ? { run: false, reason: d.reason } : { run: false };
    clearAutoPending(stateDir);
    const child = spawnFn(process.execPath, [fileURLToPath(import.meta.url), loreDir],
      { detached: true, stdio: 'ignore', windowsHide: true });
    child.once?.('error', () => {});
    child.unref();
    return { run: true, reason: d.reason };
  } catch { return { run: false }; }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const loreDir = process.argv[2] ?? join(process.cwd(), '.lore');
  const config = readSyncConfig(join(loreDir, '.state'));
  resolveBackendChain(config.backend)
    .then(chain => {
      if (!chain.length) {
        console.error('auto-rewrite: no available writer backend (mcode/dsh 均未探测到)');
        process.exit(1);
      }
      return runAuto(loreDir, { backend: chain[0], fallbackBackends: chain.slice(1) });
    })
    .then(r => {
      if (r.error) { console.error('auto-rewrite failed: ' + r.error); process.exit(1); }
      console.log(`auto-rewrite: ${r.pages.filter(p => p.ok).length}/${r.pages.length} pages ok (${r.total_ms}ms)`);
      process.exit(0);
    })
    .catch(e => { console.error('auto-rewrite failed:', e.message); process.exit(1); });
}