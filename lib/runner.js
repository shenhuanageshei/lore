// lib/runner.js —— B2 自动重写运行器（spec 2026-06-10-lore-auto-rewrite；P4b 适配 P2 新管线）。
// 自动档 = 消费 planSync 的新工单（页面身份 = map 的模块 id），逐页调写手只写四段（lib/write.js）；
// 页面本体由 finalize 组装。ticker 判定（静默期 / schedule / 防叠跑 / 轮间冷却 / 预算闸）仍是本文件的纯函数。
import { dirname, join, resolve } from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { loadSchedule, resolveSchedule, isOffPeak, nextOffPeakAt, defaultSchedule, resolveWriterName } from './schedule.js';
import { parseFrontmatter } from './manifest.js';
import {
  readSyncConfig, readWriterSelection, readBudgetConfig, writeRunnerPid, clearRunnerPid, appendAutoRun, readRewriteRequests,
  runnerAlive, readAutoPending, clearAutoPending, readAutoRuns,
} from './syncstate.js';
import { isAlive } from './serve.js';
import { resolveBackendChain } from './backend.js';
import { budgetStatus } from './cost.js';
import {
  PAGE_FAILURE_KEY_PREFIX, classifyFailure, clearOnSuccess, failureEntry, pageFailureKey, readFailures,
  reasonKindFromError, reasonKindFromMessage, recordFailure, shouldAttempt, sourcesContentHash,
} from './failures.js';

// axisPrompt 已搬至 lib/backend.js（旧整页重写链共用 prompt 构造）——re-export 保既有 import 兼容。
export { axisPrompt } from './backend.js';

// ticker 判定：静默期 / schedule 到点 / 防叠跑 / 轮间冷却 / 预算闸 / 峰谷闸，全在这一个纯函数（可测）。
// budget 由调用方（tickAuto）算好传入（lib/cost.js 的 budgetStatus）——本函数只读入参、不碰磁盘。
// schedule（可选）= resolveSchedule 的有效写手时段视图；峰时返回 reason='peak'（不触发、不消耗额度）。
export function shouldRunAuto({ config, pendingTs, lastRunDate, lastRunTs, now, runnerAlive, budget = null, schedule = null }) {
  if (runnerAlive || config.mode !== 'auto') return { run: false, reason: null };
  // 预算闸（S6）：每版本 token 上限用尽 → 不启动，等人工放行（清 budget.json 或发新版本）。
  // 未配置预算 → budget 为 null → 与今天完全一致。
  if (budget?.exceeded) return { run: false, reason: 'budget' };
  // 峰谷闸：当前写手非闲时 → 不触发（自动写页只在闲时跑；到点后的下一次 tick 再评估）。
  // schedule 缺省时按当前写手的默认模板（dsh 峰 / mcode 无峰）判定。
  {
    let eff = null;
    try {
      const sch = schedule ?? resolveSchedule(defaultSchedule(), config.backend === 'mcode' ? 'mcode' : 'dsh');
      eff = Array.isArray(sch.peak)
        ? { timezone: sch.timezone ?? 'Asia/Shanghai', holidays: sch.holidays ?? [], ...sch }
        : resolveSchedule(sch, sch.writer ?? 'dsh');
      if (!isOffPeak(now, eff)) return { run: false, reason: 'peak', nextOffPeakAt: nextOffPeakAt(now, eff) };
    } catch {
      // t-95 #6：非法时段配置 / 时区异常 → fail-closed（不触发自动档），绝不放行烧调用。
      return { run: false, reason: 'schedule-invalid' };
    }
  }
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

// ---------------------------------------------------------------------------
// 失败三档：过滤 + 记账 + 自愈重跑（规格 §2.1-3；分类判据唯一在 lib/failures.js）
// ---------------------------------------------------------------------------
// 失败 key（计划 §7.4 通用规则 1，2026-12-07 收口）：
//   页面 = page:<moduleId>:<该模块 sources 内容哈希>；首页 = home:<materialHash>（homeseg 构造）。
// 源码变了 = 前提变了 → key 变、计数归零（旧的 automatic:false 不再拦新前提）；
// 源码没变 = 同一个失败对象 → key 不变、继续跳过（不重复烧钱）。
// 唯一构造点：pageFailureKey（lib/failures.js）。本函数只负责从工单条目取 id / sources / repo。
export function failureKeyOf(item, { store = null, repoRoot = null } = {}) {
  const id = String(item && typeof item === 'object' ? (item.page ?? item.module ?? '') : (item ?? '')).trim();
  if (!id) return '';
  // 工单条目可能已带算好的 key（runAuto 每轮只算一次哈希，过滤与记账共用同一份）。
  if (item && typeof item === 'object' && typeof item.key === 'string'
    && item.key.startsWith(PAGE_FAILURE_KEY_PREFIX + id + ':')) return item.key;
  const sources = (item && typeof item === 'object' && Array.isArray(item.sources) && item.sources.length)
    ? item.sources : [id];
  const root = repoRoot ?? (store ? dirname(resolve(String(store))) : null);
  return pageFailureKey(id, sourcesContentHash(root, sources));
}

// filterAttemptable(items, { store, now }) → { kept, skipped }
// 每轮开工前的闸：automatic:false（停止自动重试）与 now < nextEligibleAt（退避中）的 key 一律跳过。
// skipped 逐条带 readout（failures / tier / reasonKind / advice），供 CLI / 日志显式报告「为什么没跑」。
export function filterAttemptable(items, { store, now = new Date(), warn = (m) => console.error(m) } = {}) {
  const list = Array.isArray(items) ? items : [];
  if (!store) return { kept: [...list], skipped: [] };
  const state = readFailures(store, { warn });
  const kept = [];
  const skipped = [];
  for (const item of list) {
    const page = String(item && typeof item === 'object' ? (item.page ?? item.module ?? '') : (item ?? '')).trim();
    // 与写账 / 成功清零同一个构造器（store 用来定位 repoRoot 读 sources 内容）。
    const key = failureKeyOf(item, { store });
    const record = failureEntry(state, key);
    if (shouldAttempt(record, now)) kept.push(item);
    else skipped.push({ page: page || key, key, record });
  }
  return { kept, skipped };
}

// attemptPageWithHealing({ key, attempt, heal, store, now, classify, initial }) → { ok, healed, escalated, failure, ...result }
//   · attempt() 返回 { ok:true, ... } 或 { ok:false, reason|error, reasonKind? }（不抛）；
//   · initial：本轮已经尝试过的失败结果（runAuto 的批量 writeSync 结果）。给了就**不再调一次**
//     attempt()（省回已花掉的调用），只在自愈档需要重跑时调 attempt() 一次；
//   · 失败 → 按 reasonKind 分档记账：structural 首败即停（automatic:false + advice）；
//     transient 退避 1h / 6h / 第 3 次停；
//   · self-healing（术语缺失）→ 调 heal({ key, reasonKind })**补候选**，同轮重跑 attempt() 一次；
//     仍失败 → 升级 structural（escalate），绝不无限重试；
//   · 成功 → clearOnSuccess 清零（任何一次成功都清零）。
// classify(result) 可注入（默认 result.reasonKind，其次按消息措辞）——runner 的装配层可以把
// 「写作失败 + 闸门点名却不在术语表里的词」判成 glossary-missing（见 runAuto）。
export async function attemptPageWithHealing({
  key, attempt, heal = null, store, now = new Date(), classify = null, initial = null, warn = (m) => console.error(m),
} = {}) {
  const id = String(key ?? '').trim();
  if (!id) throw new Error('lore: attemptPageWithHealing requires a key');
  if (typeof attempt !== 'function') throw new Error('lore: attemptPageWithHealing requires attempt()');
  const kindOf = (result) => {
    if (classify) {
      const custom = classify(result);
      if (custom) return custom;
    }
    if (result && typeof result.reasonKind === 'string' && result.reasonKind) return result.reasonKind;
    return reasonKindFromMessage(result?.reason ?? result?.error ?? '');
  };

  let result;
  if (initial != null) result = initial;
  else {
    try {
      result = await attempt();
    } catch (e) {
      result = { ok: false, error: String(e?.message ?? e), reasonKind: reasonKindFromError(e) };
    }
  }
  if (result?.ok) {
    clearOnSuccess(store, id, { warn });
    return { ...result, ok: true, healed: false, failures: 0 };
  }

  const reasonKind = kindOf(result);
  const tier = classifyFailure(reasonKind);
  if (tier === 'self-healing' && typeof heal === 'function') {
    let healed = null;
    try { healed = await heal({ key: id, reasonKind }); }
    catch (e) { warn('lore: self-heal failed for ' + id + ': ' + String(e?.message ?? e)); }
    let retry;
    try {
      retry = await attempt();
    } catch (e) {
      retry = { ok: false, error: String(e?.message ?? e), reasonKind: reasonKindFromError(e) };
    }
    if (retry?.ok) {
      clearOnSuccess(store, id, { warn });
      return { ...retry, ok: true, healed: true, healedTerms: healed, failures: 0 };
    }
    const entry = recordFailure(store, id, kindOf(retry) || reasonKind, now, { escalate: true, warn });
    return { ...retry, ok: false, healed: true, escalated: true, failure: entry, reasonKind: kindOf(retry) || reasonKind };
  }

  const entry = recordFailure(store, id, reasonKind, now, { warn });
  return { ...result, ok: false, healed: false, failure: entry, reasonKind };
}

// 主流程：新管线一轮。
//   planSync（六类 reason，blocked 页已排除）→ 只取 AI 类工单 → 逐页串行后端链 writePage 四段
//   → 有页落盘才 spawn finalize（组装 / 盖戳 / manifest）。
//   记账在 writeSync 内（每次 LLM 调用一行，page = 模块 id）；本函数只管 pid、轮次历史与 finalize。
export async function runAuto(loreDir, { backend, fallbackBackends = [], maxPages, timeoutMs = 1_200_000, spawnFn = spawn, now = () => new Date(), scheduleConfig = null, scheduleWriter = null } = {}) {
  const stateDir = join(loreDir, '.state');
  const config = readSyncConfig(stateDir);
  const at = () => (typeof now === 'function' ? now() : now);
  // 自动档每次只写一批（batch.pages 页）；显式 maxPages 仍可覆盖（测试 / 手工）。
  const schedCfg = scheduleConfig ?? loadSchedule(loreDir);
  const autoWriter = scheduleWriter
    ?? ((backend && (backend.name === 'mcode' || backend.name === 'dsh')) ? backend.name : resolveWriterName(stateDir, config));
  const effSchedule = resolveSchedule(schedCfg, autoWriter);
  const batchPages = Number.isInteger(schedCfg.batch?.pages) && schedCfg.batch.pages >= 1 ? schedCfg.batch.pages : 5;
  const limit = maxPages ?? batchPages;
  // 工单里只有 AI 类 reason 会调写手（规格 §10：map-changed / glossary-changed 不叫 AI）。
  // 后端链按调用方给的顺序；空链 = fail-closed（绝不静默回落到探测链——那会绕开预算与 enabled 配置）。
  const chain = [backend, ...fallbackBackends].filter(Boolean);
  writeRunnerPid(stateDir, process.pid);
  const started = at();
  let results = [];
  let error = null;
  let home = null;
  let skipped = [];
  let healed = [];
  // 自动档（mode=auto，用户显式开启）才把 stale 首页纳入同轮；notify/manual 下首页只在
  // 「现在刷新」/ lore home / finalize --with-ai 里生成（规格 §8.5）。
  const includeHome = config.mode === 'auto';
  let stoppedReason = null;
  try {
    if (!chain.length) throw new Error('lore: runAuto requires an explicit backend chain (auto 档不隐式探测写手)');
    // 动态：避免 runner←sync←(graph/docs/home…) 的常驻加载链进 ticker 判定路径
    const { writeSync, planSync, homeFreshness, refreshHome, terminologyTermsForPage } = await import('./sync.js');
    const { pageRelFor } = await import('./assemble.js');
    const { addTermCandidates } = await import('./glossary.js');
    const { readGates } = await import('./lint.js');
    const { readGlossary } = await import('./write.js');
    // t-95 #5：自动档的真实写手调用与 pipeline 共用同一份日计数（.state/pipeline.json 的 day/calls）。
    const {
      loadPipelineState, savePipelineState, bumpDailyCounter, dailyCapReached, wrapBackend,
    } = await import('./pipeline.js');
    const runWarn = (m) => { try { console.error(m); } catch { /* 日志是 best-effort */ } };
    const dailyCapHit = () => dailyCapReached(loadPipelineState(loreDir), schedCfg, at(), { force: false });
    const recordAutoCall = () => {
      const cst = loadPipelineState(loreDir);
      if (dailyCapReached(cst, schedCfg, at(), { force: false })) {
        const err = new Error('PIPELINE_DAILY_CAP');
        err.name = 'PipelineDailyCapError';
        throw err;
      }
      bumpDailyCounter(cst, at());
      savePipelineState(loreDir, cst);
    };
    // 每个真实调用（含页内重试、首页两段式第二次）在调用前计数；cap 命中则拦在调用前。
    const countedChain = chain.map(b => wrapBackend(b, recordAutoCall));

    // ① 失败三档的闸：automatic:false（停止自动重试）与 now < nextEligibleAt（退避中）的页
    //    在**调用写手之前**剔除——事后过滤省不回已经花掉的调用（规格 §2.1-3）。
    // 过滤只在自动档生效：自动重试是 auto 档的能力；notify / manual 下人工随时可重试
    // （sync write 不经过这里），失败账只记不拦。非自动档也不白读一遍工单。
    // 失败 key 与工单条目同源：page:<moduleId>:<该模块 sources 内容哈希>。
    // 每轮只算一次（读 sources 内容），过滤 / 写账 / 成功清零共用同一份 key，
    // 避免同一个页面在两条路径上各算一遍、算出两个 key。
    const plan = planSync(loreDir, { now: at() });
    const aiItems = plan.worklist.filter(w => w.ai)
      .map(w => ({ ...w, key: failureKeyOf(w, { store: loreDir }) }))
      .sort((a, b) => (b.queued === true) - (a.queued === true));
    const keyByPage = new Map(aiItems.map(w => [w.page, w.key]));
    const keyForPage = (page) => keyByPage.get(page)
      ?? failureKeyOf({ page, sources: [page] }, { store: loreDir });

    let gated = { kept: [...aiItems], skipped: [] };
    if (includeHome) {
      // 人工排队 = 显式意图：queued 项**跳过**失败闸，本轮必写（人工重试无视退避与 automatic:false，
      // 规格 §2.1-3「人工优先」）。自动退避只约束没人点过的项。
      const manualItems = aiItems.filter(w => w.queued === true);
      const autoItems = aiItems.filter(w => w.queued !== true);
      const filtered = filterAttemptable(autoItems, { store: loreDir, now: at(), warn: runWarn });
      gated = { kept: [...manualItems, ...filtered.kept], skipped: filtered.skipped };
    }
    skipped = gated.skipped.map(s => ({ page: s.page, tier: s.record?.tier ?? null, reasonKind: s.record?.reasonKind ?? null, failures: s.record?.failures ?? null, advice: s.record?.advice ?? null }));

    // 自动档每次一批：逐页写（每页仍走现有 writeSync 的写页入口，保留页内重试 / 成本账），
    // 页与页之间检查峰谷——峰时中正在跑的批次：当前页完成后停（reason='peak'）。
    const selected = gated.kept.slice(0, Number.isFinite(limit) ? Math.max(0, limit) : gated.kept.length);
    const rawOutcome = [];
    for (const item of selected) {
      if (!isOffPeak(at(), effSchedule)) { stoppedReason = 'peak'; break; }
      if (dailyCapHit()) { stoppedReason = 'daily-cap'; break; }
      let rr = null;
      try {
        rr = await writeSync(loreDir, { backends: countedChain, only: item.page, maxPages: 1, timeoutMs, now });
      } catch (e) {
        rr = { results: [{ page: item.page, ok: false, error: String(e?.message ?? e), ms: 0 }], aborted: null };
      }
      const pageRes = rr?.results?.[0] ?? null;
      if (pageRes && !pageRes.ok && String(pageRes.error ?? '').includes('PIPELINE_DAILY_CAP')) {
        stoppedReason = 'daily-cap'; break;
      }
      if (pageRes) rawOutcome.push(pageRes);
      if (rr?.aborted) break;
    }
    results = rawOutcome.map(x => ({
      page: x.page,
      ok: x.ok,
      ...(x.ok ? { backend: x.backend ?? null } : { reason: x.error ?? 'failed', ...(x.backend ? { backend: x.backend } : {}) }),
      ms: x.ms,
    }));

    // ② 记账：成功清零；失败交给 attemptPageWithHealing —— 与单测共用同一份实现（不并存两套）。
    //    structural 首败即停 / transient 退避 1h·6h / 第 3 次停 / 自愈档补候选后同轮重跑 1 次，
    //    仍失败升级 structural。initial = 本轮 writeSync 已经尝试过的结果，不再重复调用（省一次钱）。
    const gates = readGates(loreDir);
    const glossary = readGlossary(loreDir);
    const knownTerms = new Set((glossary?.terms ?? [])
      .filter(t => t && typeof t.plain === 'string' && t.plain.trim() !== '')
      .map(t => String(t.term)));
    for (const res of rawOutcome) {
      if (res.ok) { clearOnSuccess(loreDir, keyForPage(res.page), { warn: runWarn }); continue; }
      const rel = pageRelFor(res.page);
      const demanded = terminologyTermsForPage(gates, res.page, rel).filter(t => !knownTerms.has(t));
      let healedAdded = { added: [] };
      const initial = { ok: false, reason: res.error, reasonKind: res.reasonKind };
      const outcome = await attemptPageWithHealing({
        key: keyForPage(res.page), store: loreDir, now: at(), warn: runWarn,
        initial,
        // 分类只认真实 reasonKind：只有「无具体根因」（unknown / backend-exit / 空）**且**该页确有
        // 未处理的术语告警时，才把失败改判成 glossary-missing 走自愈；timeout / truncated /
        // backend-unavailable / schema-invalid / anti-fabrication 等白名单根因一律按真实 kind 记
        // structural，不重跑、不补候选。重跑后的失败按重跑的真实 kind 记账（escalate 升 structural），
        // 不会再被二次改写成术语缺失。
        classify: (result) => {
          const realKind = typeof result?.reasonKind === 'string' && result.reasonKind
            ? result.reasonKind
            : reasonKindFromMessage(result?.reason ?? result?.error ?? '');
          const noRootCause = realKind === 'unknown' || realKind === 'backend-exit';
          return noRootCause && demanded.length && result === initial ? 'glossary-missing' : realKind;
        },
        // 术语告警只作为自愈输入：命中自愈档时把点名却不在术语表里的词加入候选，再同轮重跑 1 次。
        heal: async () => {
          healedAdded = demanded.length ? addTermCandidates(loreDir, demanded) : { added: [] };
          return healedAdded;
        },
        attempt: async () => {
          const retry = await writeSync(loreDir, { backends: countedChain, only: res.page, timeoutMs, now });
          const retried = retry.results[0];
          if (!retried) return { ok: false, reason: 'retry produced no worklist item' };
          return retried.ok
            ? { ...retried, ok: true }
            : { ok: false, reason: retried.error ?? 'failed', reasonKind: retried.reasonKind, backend: retried.backend ?? null, ms: retried.ms };
        },
      });
      if (outcome.ok) {
        // 本轮结果要如实反映「自愈后写成」——否则记录说失败、盘上却已有产物。
        const idx = results.findIndex(x => x.page === res.page);
        if (idx >= 0) results[idx] = { page: res.page, ok: true, healed: true, backend: outcome.backend ?? null, ms: results[idx].ms };
        healed.push({ page: res.page, healed: true, added: healedAdded.added });
      } else if (outcome.escalated) {
        healed.push({ page: res.page, healed: false, added: healedAdded.added, escalated: true });
      }
    }

    // ③ 首页 AI 段：stale（含从没真生成过的 fallback）时纳入**同一轮**——同冷却、同成本账、
    //    同一套失败记账（refreshHome 内部记 cost.ndjson 与 failures.json）。
    if (includeHome) {
      if (!isOffPeak(at(), effSchedule)) {
        if (!stoppedReason) stoppedReason = 'peak';
      } else if (dailyCapHit()) {
        if (!stoppedReason) stoppedReason = 'daily-cap';
        home = { ok: false, skipped: true, reasonKind: 'daily-cap' };
      } else {
        const freshness = homeFreshness(loreDir, { now: at(), warn: runWarn });
        // key = home:<当前材料哈希>，与 refreshHome 读写同一口径；材料变了就是新 key（计数归零）。
        const ledger = failureEntry(readFailures(loreDir, { warn: runWarn }), freshness.failureKey);
        if (freshness.stale && shouldAttempt(ledger, at())) {
          const h = await refreshHome(loreDir, { backends: countedChain, now: at(), timeoutMs, manual: false, warn: runWarn });
          const capBlocked = String(h?.failure?.message ?? '').includes('PIPELINE_DAILY_CAP');
          if (capBlocked) {
            if (!stoppedReason) stoppedReason = 'daily-cap';
            home = { ok: false, skipped: true, reasonKind: 'daily-cap' };
          } else {
          home = {
            ok: h.ok === true, cacheHit: h.cacheHit === true,
            ...(h.failure ? { reasonKind: h.failure.reasonKind ?? null } : {}),
          };
          }
        } else if (freshness.stale) {
          home = { ok: false, skipped: true, tier: ledger?.tier ?? null, reasonKind: ledger?.reasonKind ?? null };
        }
      }
    }
  } catch (e) {
    // 配置级失败（无地图 / 无写手）：记下原因、本轮零页；CLI 据此报错退出，绝不假装跑过。
    error = String(e?.message ?? e);
  } finally {
    clearRunnerPid(stateDir);
  }
  const ended = at();
  appendAutoRun(stateDir, {
    ts: started.toISOString(), ended: ended.toISOString(), pages: results,
    ...(home ? { home } : {}),
    ...(skipped.length ? { skipped } : {}),
    ...(healed.length ? { healed } : {}),
    ...(stoppedReason ? { stopReason: stoppedReason } : {}),
    total_ms: ended.getTime() - started.getTime(), ...(error ? { error } : {}),
  });
  if (results.some(r => r.ok) || home?.ok) {               // 有页写才值得组装（writePage 只落四段，页体由 finalize 拼）
    const syncJs = fileURLToPath(new URL('./sync.js', import.meta.url));
    const child = spawnFn(process.execPath, [syncJs, 'finalize', loreDir], { detached: true, stdio: 'ignore', windowsHide: true });
    child.once?.('error', () => {});
    child.unref();
  }
  return {
    pages: results,
    ...(home ? { home } : {}),
    ...(skipped.length ? { skipped } : {}),
    ...(healed.length ? { healed } : {}),
    ...(stoppedReason ? { stopReason: stoppedReason, stoppedReason } : {}),
    total_ms: ended.getTime() - started.getTime(), ...(error ? { error } : {}),
  };
}

// ticker 的单 repo 判定+触发（server.js CLI 与 portal __run 共用）。永不抛——ticker 不能击落宿主。
export function tickAuto(loreDir, { spawnFn = spawn, now = new Date(), scheduleConfig = null } = {}) {
  try {
    const stateDir = join(loreDir, '.state');
    const config = readSyncConfig(stateDir);
    if (config.mode !== 'auto') return { run: false };
    const at = typeof now === 'function' ? now() : (now instanceof Date ? now : new Date(now));
    const schedCfg = scheduleConfig ?? loadSchedule(loreDir);
    const effSchedule = resolveSchedule(schedCfg, resolveWriterName(stateDir, config));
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
      now: at,
      runnerAlive: runnerAlive(stateDir, isAlive),   // 带 ts 过期判定：防 pid 复用/卡死永久死锁
      budget,
      schedule: effSchedule,
    });
    // 超预算 / 峰时也走这里：不 spawn、不清 pending（pending 留着，放行后下一 tick 立刻跑）——「无副作用」
    if (!d.run) return d.reason ? { run: false, reason: d.reason, ...(d.nextOffPeakAt ? { nextOffPeakAt: d.nextOffPeakAt } : {}) } : { run: false };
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
  const stateDir = join(loreDir, '.state');
  const config = readSyncConfig(stateDir);
  resolveBackendChain(config.backend, readWriterSelection(stateDir))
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
