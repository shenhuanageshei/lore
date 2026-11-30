// lib/runner.js —— B2 自动重写运行器（spec 2026-06-10-lore-auto-rewrite）。
// LLM 只读三后端链（claude/codex/opencode，不可用类错误 failover）、runner 写盘；质量门在写盘前；append-only 任务历史。
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { mermaidIssues } from './lint.js';
import { parseFrontmatter } from './manifest.js';
import {
  readSyncConfig, readBudgetConfig, writeRunnerPid, clearRunnerPid, appendAutoRun, readRewriteRequests,
  runnerAlive, readAutoPending, clearAutoPending, readAutoRuns,
} from './syncstate.js';
import { isAlive } from './serve.js';
import { resolveBackendChain, textOf, tokensOf } from './backend.js';
import { appendCost, budgetStatus, versionStamp } from './cost.js';

// axisPrompt 已搬至 lib/backend.js（三后端共用 prompt 构造）——re-export 保既有 import 兼容。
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
// → mermaid 全过 → 防截断。第三参 page 可省（旧调用兼容，按普通页处理）。
const MERMAID_BLOCK_RE = /```mermaid\r?\n([\s\S]*?)```/g;
// 防截断比较前两边都归一到 token 态：盘上旧页是物化态（哨兵区可达几十 K），LLM 新页是 token 态——
// 直接比长度必然误杀（实测 flow 页 96K 物化 vs 5K token 被拒）。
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
  // 深度页必须有「## 机制详解」（与 lib/lint.js 的 lintMissingMechanism / lintThemeDeepPages 同口径）。
  // 放行 = auto 档在持续劣化 wiki：重写把机制档削成别的标题 → lint 报红 → 壳徽标提示排队
  // → auto 档再重写 → 还是缺。2026-10-23 实测：threat-intel 15 个 + mal-analyze-cli 3 个深度页
  // 被 auto 档重写后全丢了机制档。鸟瞰页（kind 非 deep）不受此门约束——lint 也不查它们。
  if (page.kind === 'deep' && !/^##\s+机制详解/m.test(newText)) {
    return { ok: false, reason: 'missing 机制详解 section (deep page)' };
  }
  let m;
  while ((m = MERMAID_BLOCK_RE.exec(newText)) !== null) {
    const issues = mermaidIssues(m[1]);
    if (issues.length) return { ok: false, reason: `mermaid: ${issues[0]}` };
  }
  if (toTokenForm(newText).length < toTokenForm(oldText).length / 3) {
    return { ok: false, reason: 'truncated (<1/3 of previous)' };
  }
  return { ok: true };
}

// 消化队列条目：读全 → 滤掉该页 → 整写（commands/sync.md 同款语义，队列小可接受）。
function removeRewriteRequest(stateDir, page) {
  const remaining = readRewriteRequests(stateDir).filter(r => r.page !== page);
  try {
    writeFileSync(join(stateDir, 'rewrite-requests.ndjson'),
      remaining.map(r => JSON.stringify(r)).join('\n') + (remaining.length ? '\n' : ''));
  } catch { /* best-effort */ }
}

// 主流程：工单（rewrite 队列页置顶）→ 逐页串行后端链 → 质量门 → 写盘 → 历史 → finalize。
export async function runAuto(loreDir, { backend, fallbackBackends = [], maxPages, timeoutMs = 1_200_000, spawnFn = spawn, now = () => new Date() } = {}) {
  const stateDir = join(loreDir, '.state');
  const repoRoot = join(resolve(loreDir), '..');
  const config = readSyncConfig(stateDir);
  const limit = maxPages ?? config.max_pages;
  const costVersion = versionStamp(repoRoot);      // 每版本预算的窗口键（一次解析，整轮共用）
  writeRunnerPid(stateDir, process.pid);
  const started = now();
  const results = [];
  try {
    const { planSync } = await import('./sync.js');       // 动态：避免 runner←sync←(graph/docs/home…) 的常驻加载链进 ticker 判定路径
    const { worklist } = planSync(loreDir, {});
    const queued = readRewriteRequests(stateDir);   // 保留全对象（含 instruction）—— 带指令的重写要把指令传到 prompt
    const comp = worklist.filter(w => w.axis === 'component');
    // 非 component（HOME/theme/flow）：planSync 恒全列且无指纹——用 manifest stale≥阈值过滤（扩轴 B2），
    // stale 是全仓 commit 口径（每 commit 都 >0），无阈值会每轮重写浪费 LLM。
    let rest = [];
    try {
      const manifest = JSON.parse(readFileSync(join(loreDir, 'wiki', '.manifest.json'), 'utf8'));
      const staleByPath = new Map();
      for (const ax of manifest.axes ?? []) for (const pg of ax.pages ?? []) staleByPath.set(pg.path, pg.stale ?? 0);
      rest = worklist
        .filter(w => w.axis !== 'component' && (staleByPath.get(w.path) ?? 0) >= config.stale_threshold)
        .sort((a, b) => (staleByPath.get(b.path) ?? 0) - (staleByPath.get(a.path) ?? 0));
    } catch { /* 无 manifest（未 finalize 过）→ 非 component 不入单 */ }
    // user-requested 置顶（队列序，队列页可属任意轴——worklist 外的纯 path 也带上）；其余 component 优先；去重截上限
    const pathAxis = p => p === 'HOME.md' ? 'HOME' : p.split('/')[0];
    const queuedItems = queued.map(q => {
      const base = worklist.find(w => w.path === q.page) ?? { path: q.page, axis: pathAxis(q.page), reason: 'user-requested' };
      return q.instruction ? { ...base, instruction: q.instruction } : base;   // 挂指令 → axisPrompt 注入
    });
    const seen = new Set();
    const ordered = [];
    for (const w of [...queuedItems, ...comp, ...rest]) {
      if (ordered.length >= limit) break;
      if (seen.has(w.path)) continue;
      seen.add(w.path);
      ordered.push(w);
    }
    for (const w of ordered) {
      const t0 = Date.now();
      // 后端链：仅「不可用类」错误（cli-missing/auth/provider）换下一个；timeout/质量门类不换（页的问题非后端问题）
      const chain = [backend, ...fallbackBackends];
      const tried = [];
      let newText = null, usedBy = null, lastErr = null;
      for (const b of chain) {
        const name = b.name ?? 'custom';
        tried.push(name);
        const callStart = Date.now();
        let out, callErr = null;
        try { out = await b.rewritePage({ page: w, repoRoot, timeoutMs }); } catch (e) { callErr = e; }
        // 每次 LLM 调用无条件记一行（成功/失败/超时都记；failover 的两个后端各记各的）。
        // tokens 只在后端回报时写入——CLI 后端不回报 → 键缺失（不伪造 0，见 lib/cost.js）。
        // 账本 I/O 单独兜底（评审 🔵#7）：账本是证据不是运行前提——磁盘满/权限/路径被占都不该让
        // 整轮重写陪葬（后面每页的结果、appendAutoRun 的轮次历史、finalize 都要照常走完）。
        try {
          appendCost(stateDir, {
            ts: now().toISOString(), page: w.path, backend: name, ms: Date.now() - callStart,
            ok: !callErr, ...(callErr ? {} : { tokens: tokensOf(out) }), version: costVersion,
          });
        } catch { /* best-effort：记账失败不中断本轮 */ }
        if (callErr) { lastErr = callErr; if (!callErr?.unavailable) break; continue; }
        newText = textOf(out); usedBy = name; lastErr = null; break;
      }
      if (lastErr) {
        // reason 带全链 tried——只记最后一个后端的错误会让人以为只有它挂（诊断零信息同源隐患）
        results.push({ page: w.path, ok: false, reason: `全后端不可用[${tried.join('→')}]: ${String(lastErr.message ?? lastErr)}`.slice(0, 120), ms: Date.now() - t0 });
        continue;
      }
      const pagePath = join(loreDir, 'wiki', w.path);
      const oldText = existsSync(pagePath) ? readFileSync(pagePath, 'utf8') : '';
      const gate = qualityGate(newText, oldText, w);
      if (gate.ok) {
        writeFileSync(pagePath, newText.endsWith('\n') ? newText : newText + '\n');
        removeRewriteRequest(stateDir, w.path);
        results.push({ page: w.path, ok: true, backend: usedBy, ms: Date.now() - t0 });
      } else {
        // 格式类失败必须带新页开头片段：历史里只有「缺 frontmatter」时无从知道模型吐了什么——
        // 实测排查要重跑一整页（6 分钟）才看到真因，正是本仓反复记录的「诊断零信息」坑。
        const head = String(newText ?? '').replace(/\s+/g, ' ').trim().slice(0, 80);
        const reason = /frontmatter/.test(gate.reason) ? `${gate.reason} [head: ${head}]` : gate.reason;
        results.push({ page: w.path, ok: false, reason, backend: usedBy, ms: Date.now() - t0 });
      }
    }
  } finally {
    clearRunnerPid(stateDir);
  }
  const ended = now();
  appendAutoRun(stateDir, { ts: started.toISOString(), ended: ended.toISOString(), pages: results, total_ms: ended.getTime() - started.getTime() });
  if (results.some(r => r.ok)) {                           // 有页落盘才值得盖章（指纹推进 + manifest + stale 归零）
    const syncJs = fileURLToPath(new URL('./sync.js', import.meta.url));
    const child = spawnFn(process.execPath, [syncJs, 'finalize', loreDir], { detached: true, stdio: 'ignore', windowsHide: true });
    child.once?.('error', () => {});
    child.unref();
  }
  return { pages: results, total_ms: now().getTime() - started.getTime() };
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
        console.error('auto-rewrite: no available LLM backend (claude/codex/opencode 均未探测到)');
        process.exit(1);
      }
      return runAuto(loreDir, { backend: chain[0], fallbackBackends: chain.slice(1) });
    })
    .then(r => { console.log(`auto-rewrite: ${r.pages.filter(p => p.ok).length}/${r.pages.length} pages ok (${r.total_ms}ms)`); process.exit(0); })
    .catch(e => { console.error('auto-rewrite failed:', e.message); process.exit(1); });
}
