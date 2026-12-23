// lib/sync.js —— P2 同步（重写）：plan（六类 stale）/ write（只写四段）/ finalize（组装 + 盖戳 +
// 既有页 {{LORE_JOURNAL}} 补物化 + 重建 HOME/manifest + gates 占位）。
// 另保留既有决策史工具（foldJournal / renderDecisionHistory）供 confirm / shell 的交叉断言使用。
//
// 依据：设计规格 §8（生成管线）、§10（stale 新口径）；实施计划 §3.2 任务 3。
//
// 纪律：
//   · plan / finalize 零 AI；只有 write 调后端（每页一次）。
//   · map-changed / glossary-changed 只重算「位置」「本页用到的词」，绝不叫 AI（§10）；
//     finalize 重算后把当次 map / glossary 指纹记进页面 frontmatter（map_fp / glossary_fp），
//     下一轮 plan 才不会永远判成机械类 stale（否则工单永远清不空）。
//   · code_sha 永远由 finalize 盖；LLM 不写机械字段。
//   · 失败不静默：地图缺失、术语表损坏、产物非法、越界、模型被替换都进返回值 / stderr。
import { appendFileSync, existsSync, readFileSync, readdirSync, writeFileSync, mkdirSync, renameSync, unlinkSync } from 'node:fs';
import { join, basename, resolve, dirname, relative } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseFrontmatter, runManifestCli, makeCountCommitsSince, makeIsAncestorOfHead, gitCurrentSha } from './manifest.js';
import { readAllAtoms } from './journal.js';
import { foldAtoms, stripTrailers } from './fold.js';
import { finalizeHomeText, homeMarkdownStats, renderHomeFromMap, selectDecisions } from './home.js';
import {
  HOME_REJECT_REL, buildHomeMaterial, ensureHomeState, generateHome, homeFailureKey, materialHash,
  readHomeCache, readHomeReject, writeHomeCache,
} from './homeseg.js';
import { readConfirmations } from './confirm.js';
import { clearOnSuccess, failureEntry, readFailures, reasonKindFromError, recordFailure, truncateFailureMessage } from './failures.js';
import {
  readMap, readGlossary, findModule, listWriteArtifacts, writePage, mapChanged, glossaryChanged, modelLabel,
  mapFingerprint, termsForPage, sha256Hex,
} from './write.js';
import { assemblePage, pageRelFor } from './assemble.js';
import { readColdReaderEnforce } from './coldreader.js';
import { DEFAULT_COLD_READER_ENFORCE } from './config.js';
import { resolveBackendChain, backendFor, BackendError } from './backend.js';
import { readRewriteRequests } from './syncstate.js';
import { appendCost, versionStamp } from './cost.js';
import { alignAssets } from './migrate.js';

export { resolveConfiguredDeep } from './source.js';

const AI_REASONS = new Set(['new', 'source-changed', 'user-requested', 'cold-reader-failed', 'all']);
// map-changed / glossary-changed 是机械类（ai:false）：只由 finalize 重算，绝不调写手（规格 §10）。

const stateDirOf = loreDir => join(loreDir, '.state');
const gatesPathOf = loreDir => join(stateDirOf(loreDir), 'gates.json');

function readMaybeJson(path) {
  if (!existsSync(path)) return null;
  return JSON.parse(readFileSync(path, 'utf8'));
}

function readMapOrNull(loreDir) {
  try { return readMap(loreDir); } catch (e) {
    if (/map\.json missing/.test(e.message)) return null;
    throw e;
  }
}

function readGates(loreDir) {
  const p = gatesPathOf(loreDir);
  if (!existsSync(p)) return { version: 1, pages: {} };
  try {
    const raw = readMaybeJson(p);
    if (raw && typeof raw === 'object' && raw.pages && typeof raw.pages === 'object') return raw;
    return { version: 1, pages: {}, error: new Error('gates.json malformed (missing pages object)') };
  } catch (e) {
    // 坏 gates 不能静默当空表：处置记录丢了 = 通过判定失去依据，plan 必须报告。
    return { version: 1, pages: {}, error: e };
  }
}

function ensureGatesPlaceholder(loreDir, nowIso) {
  const p = gatesPathOf(loreDir);
  if (existsSync(p)) return p;
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, JSON.stringify({ version: 1, generated_at: nowIso, pages: {} }, null, 2) + '\n');
  return p;
}

// 页面 frontmatter（只读）：plan 用它取 code_sha 与 finalize 盖下的机械指纹。
function readPageFrontmatter(loreDir, rel) {
  const abs = join(loreDir, 'wiki', rel);
  if (!existsSync(abs)) return null;
  try { return parseFrontmatter(readFileSync(abs, 'utf8')).data; } catch { return null; }
}

// ---------------------------------------------------------------------------
// 机械指纹（2026-12-05 修复：机械类 reason 永远清不空）。
// finalize 重算「04 它在全局里的位置 / 08 本页用到的词」后，把当次 map / glossary 指纹
// 盖到页面 frontmatter 的 map_fp / glossary_fp（sha256(JSON.stringify(指纹))）。
// 选择 frontmatter 而不是 manifest 条目：指纹随页面进 git、fresh clone 可读，而 planSync
// 为取 code_sha 本来就要读页面 frontmatter，不额外增加一次 manifest 读取。
// 指纹结构必须与 lib/write.js 的 mapFingerprint / termsFingerprint 同口径：mapFingerprint
// 直接复用；termsFingerprint 未导出，这里按同一结构重算（改任一侧必须同步另一侧）。
// planSync 优先读页面上的这份指纹（正文实际反映的那一版地图 / 术语表），只有旧页没有
// 这份记录时才回落到 .state/write 产物里「写页那一刻」的指纹。
// ---------------------------------------------------------------------------
function glossaryFingerprint(glossary, pageId) {
  if (!glossary) return null;
  return {
    metaphor: glossary.metaphor ?? null,
    terms: termsForPage(glossary, pageId).map(t => [t.term, t.sourceHash ?? sha256Hex(t.plain ?? '')]),
  };
}

function fingerprintHash(value) {
  return sha256Hex(JSON.stringify(value ?? null));
}

function mechanicalFingerprints(map, glossary, module) {
  return {
    map_fp: fingerprintHash(mapFingerprint(map, module)),
    glossary_fp: fingerprintHash(glossaryFingerprint(glossary, module.id)),
  };
}

function recordedFingerprint(data, key) {
  const value = data?.[key];
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function pageMapChanged(pageData, artifact, map, module) {
  const recorded = recordedFingerprint(pageData, 'map_fp');
  if (recorded) return recorded !== fingerprintHash(mapFingerprint(map, module));
  return mapChanged(artifact, map, module);
}

function pageGlossaryChanged(pageData, artifact, glossary, pageId) {
  const recorded = recordedFingerprint(pageData, 'glossary_fp');
  if (recorded) return recorded !== fingerprintHash(glossaryFingerprint(glossary, pageId));
  return glossaryChanged(artifact, glossary, pageId);
}

// gates.json 的冷读者口径（P3 + coldReader.enforce + 2026-12-05 判红门槛）：
//   · 新契约（对象）：status ∈ 'pass'|'warn'|'failed'|'blocked'。
//     - 'failed' / 'blocked' = 判红（术语越界 / confusing ≥ 3 / 类比矛盾）；
//     - 'warn' + soft:true = confusing 1–2 条，只是改进清单，**不算失败**（不进工单、不 blocked）；
//     - 旧 gates 的 'warn'（没有 soft 标记）是「当时唯一的失败状态」——仍按失败读，保持旧行为。
//   · enforce=false（默认，规格 §9「首版只报 warn 不阻断」）：判红也**不进工单**——
//     信号绝不能驱动重写循环。confusing 只在该页因其它原因（source-changed 等）被重写时
//     作为附加提示注入（写手 prompt 的 mustExplain 通道）。也绝不 blocked。
//   · enforce=true：判红进工单（cold-reader-failed，带 confusing 重写），
//     连续 2 次 failed → blocked（停下来等人，不再自动重写）。soft warn 在任何档位都不进工单。
//   · 兼容旧占位（字符串）：{ cold_reader:'failed'|'blocked' } / { gate:'cold-reader', status:'failed' }。
//     旧记录仍可读，但「进不进工单 / blocked」同样由 enforce 档位裁决：warn 档绝不阻断。
//   · waived（有理由）视为人工已接受，不排队也不 blocked。
function coldReaderState(gates, pageId, rel, { enforce = DEFAULT_COLD_READER_ENFORCE } = {}) {
  const entry = gates?.pages?.[pageId] ?? gates?.pages?.[rel] ?? null;
  if (!entry) {
    return { failed: false, warned: false, blocked: false, waived: false, failures: 0, reason: null, status: null, recap: null, confusing: [], reasons: [] };
  }
  const ws = entry.warnings;
  const list = Array.isArray(ws) ? ws : (ws && typeof ws === 'object' ? Object.values(ws) : []);
  const wr = list.find(w => w && w.gate === 'cold-reader') ?? null;
  const waived = Boolean(wr && wr.status === 'waived'
    && typeof wr.reason === 'string' && wr.reason.trim() !== '');
  const failures = Number.isFinite(Number(entry.failures)) ? Number(entry.failures) : 0;
  const cr = entry.cold_reader ?? null;
  const objectForm = Boolean(cr) && typeof cr === 'object' && !Array.isArray(cr);
  const status = objectForm && typeof cr.status === 'string' ? cr.status : null;
  const recap = objectForm && typeof cr.recap === 'string' ? cr.recap : (typeof entry.recap === 'string' ? entry.recap : null);
  const confusing = Array.isArray(cr?.confusing)
    ? cr.confusing.filter(x => String(x ?? '').trim())
    : (Array.isArray(entry.confusing) ? entry.confusing.filter(x => String(x ?? '').trim()) : []);
  let failed;
  let warned;
  let blocked;
  if (objectForm) {
    // 新契约：只有 failed / blocked 是失败；'warn' 带 soft:true 是改进清单。
    // 旧 gates 的 'warn' 没有 soft 标记（当年它就是唯一的失败状态）→ 仍按失败读，保持旧行为。
    failed = status === 'failed' || status === 'blocked' || (status === 'warn' && cr.soft !== true);
    warned = status === 'warn' && cr.soft === true;
    blocked = status === 'blocked' && enforce;
  } else {
    // 旧占位 / 手写 gates：失败事实照读，但阻断同样受档位约束——
    // enforce=false（默认 warn 档）时旧 blocked 记录也不再挡路（warn 档绝不阻断）。
    failed = cr === 'failed' || cr === 'blocked'
      || (entry.gate === 'cold-reader' && entry.status === 'failed');
    warned = false;
    const blockedRecord = entry.blocked === true || cr === 'blocked' || failures >= 2;
    blocked = blockedRecord && enforce;
  }
  return {
    failed,
    warned: Boolean(warned) && !failed,
    blocked: blocked && !waived,
    waived,
    failures,
    status,
    recap,
    reason: entry.reason ?? wr?.message ?? null,
    confusing,
    reasons: Array.isArray(entry.cold_reader_reasons) ? entry.cold_reader_reasons : [],
  };
}

function queueForPage(queue, pageId, rel) {
  return queue.find(r => r && (r.page === pageId || r.page === rel)) ?? null;
}

// ---------------------------------------------------------------------------
// gates.json → 该页未处理的术语闸告警（规格 §9「带术语清单重写该页」）。
// lint 的 warning id 形如 terminology:<page>:term:<词>；warnings 既可能是以 id 为键的对象
// （buildGates 的产物），也可能是数组（兼容手写 / 旧格式）。
// 处置口径与 lint.applyDispositions 一致：waived + 理由 = 已处理；其余（unhandled，以及
// 标了 fixed 但告警仍在 gates 里的）都算欠账，必须喂回写手。
// ---------------------------------------------------------------------------
function gateWarnings(entry) {
  const ws = entry?.warnings;
  if (Array.isArray(ws)) return ws.filter(w => w && typeof w === 'object');
  if (ws && typeof ws === 'object') {
    return Object.entries(ws)
      .filter(([, w]) => w && typeof w === 'object')
      .map(([id, w]) => ({ id, ...w }));
  }
  return [];
}

function terminologyTermOf(warning) {
  const direct = typeof warning?.term === 'string' ? warning.term.trim() : '';
  if (direct) return direct;
  const key = typeof warning?.key === 'string' ? warning.key : '';
  if (key.startsWith('term:')) return key.slice('term:'.length).trim() || null;
  // 兜底：id = terminology:<page>:term:<词>（页面 id 可能自带冒号，取最后一个 :term: 之后）。
  const id = typeof warning?.id === 'string' ? warning.id : '';
  const marker = ':term:';
  const at = id.lastIndexOf(marker);
  return at === -1 ? null : (id.slice(at + marker.length).trim() || null);
}

export function terminologyTermsForPage(gates, pageId, rel = null) {
  const entry = gates?.pages?.[pageId] ?? (rel ? gates?.pages?.[rel] : null) ?? null;
  if (!entry) return [];
  const terms = [];
  const seen = new Set();
  for (const w of gateWarnings(entry)) {
    const id = String(w.id ?? '');
    if (w.gate !== 'terminology' && !id.startsWith('terminology:')) continue;
    const waived = w.status === 'waived' && typeof w.reason === 'string' && w.reason.trim() !== '';
    if (waived) continue;
    const term = terminologyTermOf(w);
    if (!term || seen.has(term)) continue;
    seen.add(term);
    terms.push(term);
  }
  return terms;
}

// ---------------------------------------------------------------------------
// planSync：六类 reason（规格 §10）。map-changed / glossary-changed 不叫 AI。
// ---------------------------------------------------------------------------
export function planSync(loreDir, { all = false, now = new Date(), requested = [], enforce = null } = {}) {
  const repoRoot = dirname(resolve(loreDir));
  const wikiDir = join(loreDir, 'wiki');
  const issues = [];
  let map = null;
  try { map = readMapOrNull(loreDir); } catch (e) { issues.push({ kind: 'map-invalid', message: e.message }); }
  if (!map) {
    return {
      map: false,
      worklist: [],
      fresh: 0,
      ai: 0,
      mechanical: 0,
      blocked: [],
      issues: [...issues, { kind: 'map-missing', message: 'map.json missing — run "lore map" before sync plan' }],
    };
  }
  let glossary = null;
  try { glossary = readGlossary(loreDir); } catch (e) { issues.push({ kind: 'glossary-invalid', message: e.message }); }

  const artifacts = listWriteArtifacts(loreDir);
  const gates = readGates(loreDir);
  if (gates.error) issues.push({ kind: 'gates-invalid', message: String(gates.error.message ?? gates.error) });
  // 档位 coldReader.enforce（缺省 false = 只报 warn）：配置非法时进 issues（写页会把它当致命错误），
  // 判定按默认 warn 档继续，绝不静默当「没配置」。
  let coldReaderEnforce = DEFAULT_COLD_READER_ENFORCE;
  try {
    coldReaderEnforce = (enforce === null || enforce === undefined)
      ? readColdReaderEnforce(loreDir)
      : Boolean(enforce);
  } catch (e) {
    issues.push({ kind: 'config-invalid', message: 'config.yml: ' + String(e.message ?? e) });
  }
  const blockedPages = [];
  const queued = [...readRewriteRequests(stateDirOf(loreDir))];
  for (const r of requested ?? []) {
    if (typeof r === 'string') queued.push({ page: r });
    else if (r && r.page) queued.push(r);
  }
  const currentSha = gitCurrentSha(repoRoot);
  // 复用同一个 HEAD（省一次 Windows git spawn ~100ms）；countSince 内部对同 HEAD 的页直接 0。
  const countSince = makeCountCommitsSince(repoRoot, { head: currentSha });

  const worklist = [];
  let fresh = 0;
  const modules = [...(map.modules ?? [])].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  for (const module of modules) {
    const id = module.id;
    const rel = pageRelFor(id);
    const abs = join(wikiDir, rel);
    const priorExists = existsSync(abs);
    const artifact = artifacts[id] ?? null;
    const pageData = priorExists ? readPageFrontmatter(loreDir, rel) : null;
    const pageSha = pageData?.code_sha || null;
    const queuedEntry = queueForPage(queued, id, rel);
    const cold = coldReaderState(gates, id, rel, { enforce: coldReaderEnforce });
    let reason = null;
    let stale = null;

    // blocked 页停下来等人：不进工单、不自动重写（即使 --all / 源又变了）。
    if (cold.blocked) {
      blockedPages.push({ page: id, path: rel, reason: cold.reason ?? '冷读者小测连续失败，停下来等人', failures: cold.failures });
      issues.push({ kind: 'page-blocked', page: id, reason: cold.reason ?? 'cold reader blocked' });
      continue;
    }

    if (all) reason = 'all';
    else if (!priorExists || !artifact || !pageSha) reason = 'new';
    else if (queuedEntry) reason = 'user-requested';
    // 默认 warn 档（enforce=false）下冷读者失败不进工单：warn 只报，绝不驱动重写循环。
    else if (cold.failed && !cold.waived && coldReaderEnforce) reason = 'cold-reader-failed';
    else {
      stale = countSince(pageSha, module.sources ?? [id]);
      if (stale > 0) reason = 'source-changed';
      // 机械类 reason 以页面 frontmatter 上 finalize 盖的指纹为准（旧页回落到写页产物）。
      else if (pageMapChanged(pageData, artifact, map, module)) reason = 'map-changed';
      else if (pageGlossaryChanged(pageData, artifact, glossary, id)) reason = 'glossary-changed';
    }

    if (!reason) { fresh++; continue; }
    const item = {
      page: id,
      module: id,
      path: rel,
      sources: [...(module.sources ?? [id])],
      reason,
      ai: AI_REASONS.has(reason),
      prior_exists: priorExists,
      stale,
    };
    // 排队即意图：队列页（即使 reason 仍是 new）在写页时置顶（旧 runner 的语义，P4b 保留）。
    if (queuedEntry) item.queued = true;
    if (queuedEntry?.instruction) item.instruction = String(queuedEntry.instruction);
    if (reason === 'cold-reader-failed') {
      // 规格 §9：冷读者失败进队列时，把复述与 confusing 喂回写手（没有 confusing 就用判红理由）。
      item.cold_reader = { recap: cold.recap, confusing: cold.confusing, reasons: cold.reasons };
      const feedback = cold.confusing.length ? cold.confusing.join('；') : (cold.reasons.length ? cold.reasons.join('；') : cold.reason);
      if (feedback) item.instruction = '冷读者读这页时卡住/误解的地方：' + feedback + '。请把这些地方改写清楚。';
    } else if (!coldReaderEnforce && (cold.failed || cold.warned) && !cold.waived) {
      // warn 档：冷读者判红 / 改进清单都不单独驱动重写；只有本页因其它原因（source-changed /
      // user-requested …）已经要重写时，才把 confusing 作为附加提示随 mustExplain 通道注入写手 prompt。
      item.cold_reader = { recap: cold.recap, confusing: cold.confusing, reasons: cold.reasons, mode: 'warn' };
    }
    worklist.push(item);
  }

  // 孤儿产物（地图里已经没有这个模块）：报告，不静默删页。清理留给 P4 迁移。
  const moduleIds = new Set((map.modules ?? []).map(m => m.id));
  for (const page of Object.keys(artifacts)) {
    if (!moduleIds.has(page)) issues.push({ kind: 'orphan-artifact', page });
  }

  return {
    map: { generated: map.generated ?? null, base: currentSha, modules: modules.length },
    worklist,
    fresh,
    ai: worklist.filter(w => w.ai).length,
    mechanical: worklist.filter(w => !w.ai).length,
    blocked: blockedPages,
    issues,
  };
}

function consumeQueueEntry(loreDir, pageId) {
  const stateDir = stateDirOf(loreDir);
  const p = join(stateDir, 'rewrite-requests.ndjson');
  if (!existsSync(p)) return;
  try {
    const remaining = readRewriteRequests(stateDir)
      .filter(r => !(r.page === pageId || r.page === pageRelFor(pageId)));
    writeFileSync(p, remaining.map(r => JSON.stringify(r)).join('\n') + (remaining.length ? '\n' : ''));
  } catch { /* best-effort：队列消化失败不挡写页 */ }
}

// ---------------------------------------------------------------------------
// writeSync：只为 AI 类 reason 调后端；每页一次，失败不写半页。
// ---------------------------------------------------------------------------
export async function writeSync(loreDir, {
  backend = null, backends = null, enabled = null, now = () => new Date(),
  only = null, maxPages = null, timeoutMs = 1_200_000, model = null, effort = null, skip = null,
  warn = (m) => console.error(m),
} = {}) {
  const repoRoot = dirname(resolve(loreDir));
  const stateDir = stateDirOf(loreDir);
  const plan = planSync(loreDir, { now });
  const fatalMap = plan.issues.find(i => i.kind === 'map-missing' || i.kind === 'map-invalid' || i.kind === 'config-invalid');
  if (fatalMap) {
    if (fatalMap.kind === 'config-invalid') {
      throw new Error('lore: cannot write pages — ' + fatalMap.message);
    }
    throw new Error('lore: cannot write pages without a valid map.json — run "lore map" first (' + fatalMap.message + ')');
  }
  let items = plan.worklist.filter(w => w.ai);
  // 队列页置顶（稳定排序）：用户点「排队」= 显式意图，不该被 100 个 new 页挤到 max_pages 之外。
  items = items.slice().sort((a, b) => (b.queued === true) - (a.queued === true));
  if (only) items = items.filter(w => w.page === only || w.path === only);
  // 失败三档的闸（规格 §2.1-3）：runner 传进来「停止自动重试 / 退避中」的页 key（failures 账），
  // 在**调用写手之前**剔除。事后过滤省不回已经花掉的调用，所以闸必须在这一层。
  if (skip) {
    const dropped = new Set((Array.isArray(skip) ? skip : [...(skip instanceof Set ? skip : [])]).map(String));
    if (dropped.size) items = items.filter(w => !dropped.has(w.page) && !dropped.has(w.path));
  }
  if (Number.isFinite(maxPages)) items = items.slice(0, Math.max(0, maxPages));

  let chain = Array.isArray(backends) ? backends.filter(Boolean) : null;
  if (backend) chain = [backend];
  if (!chain) {
    if (model || effort) chain = [backendFor('mcode', { model, effort })].filter(Boolean);
    else chain = await resolveBackendChain('auto', enabled ? { enabled } : {});
  }
  if (!chain.length) {
    throw new BackendError('lore: no enabled writer backend available (mcode/dsh) — configure LORE_MCODE_BIN / LORE_DSH_BIN or run doctor', { unavailable: true });
  }

  // 成本账本（S6）：新流程里「一次 LLM 调用」= 一次 writePage（只写四段）。记账口径与 runner 同源
  // （lib/cost.js），成功 / 失败 / 超时都记；tokens 只在写手真的回报时写入（不伪造 0）。
  const costVersion = versionStamp(repoRoot);
  const nowIso = () => { const t = typeof now === 'function' ? now() : now; return t instanceof Date ? t.toISOString() : String(t); };

  // 规格 §9：术语闸命中的页在重写时要带上「必须解释的词」。gates 缺失 / 坏 JSON 时按空清单处理
  // （readGates 已把错误收进返回值）——闸门信息是写页的增强输入，不该让整轮 write 失败。
  const gates = readGates(loreDir);

  const results = [];
  const replaced = [];
  let aborted = null;
  for (const item of items) {
    const itemStart = Date.now();
    const mustExplain = terminologyTermsForPage(gates, item.module, item.path);
    // warn 档冷读者（enforce=false）：失败本身不进工单；本页因其它原因重写时，
    // 把读者卡住的地方作为附加提示注入——与术语闸共用 mustExplain 通道（规格 §9）。
    if (item.reason !== 'cold-reader-failed' && item.cold_reader) {
      const hints = item.cold_reader.confusing.length ? item.cold_reader.confusing : item.cold_reader.reasons;
      for (const hint of hints) {
        const text = String(hint ?? '').trim();
        if (text && !mustExplain.includes(text)) mustExplain.push(text);
      }
    }
    let lastError = null;
    let okResult = null;
    let used = null;
    const tried = [];
    for (const b of chain) {
      const name = b.name ?? 'custom';
      tried.push(name);
      const callStart = Date.now();
      let r = null;
      let callError = null;
      try {
        r = await writePage({
          loreDir, repoRoot,
          page: { id: item.module, instruction: item.instruction, timeoutMs },
          backend: b, now, mustExplain,
        });
      } catch (e) { callError = e; }
      // 账本 I/O 单独兜底：账本是证据不是运行前提（磁盘满 / 权限 / 路径被占都不该让整轮陪葬）。
      try {
        appendCost(stateDir, {
          ts: nowIso(), page: item.module, backend: name, ms: Date.now() - callStart,
          ok: !callError, ...(callError || r?.tokens === undefined ? {} : { tokens: r.tokens }),
          version: costVersion,
        });
      } catch { /* best-effort */ }
      if (callError) {
        lastError = callError;
        // 只对「后端不可用类」failover；页面本身的问题（校验失败 / 越界）换后端也写不出来。
        const canFailover = callError?.unavailable === true && tried.length < chain.length;
        if (canFailover) continue;
        break;
      }
      okResult = r; used = b; break;
    }
    if (okResult) {
      // failover 不静默：链首不可用而由后续后端写成时，把来源写进 writer 并留一行警告。
      if (used && chain[0] && used !== chain[0]) {
        okResult.writer.failoverFrom = chain[0].name;
        try {
          writeFileSync(okResult.artifactPath, JSON.stringify(okResult.artifact, null, 2) + '\n');
        } catch { /* 产物已写成功；这里只是补 provenance */ }
        warn('lore: writer failover for ' + item.page + ': ' + chain[0].name + ' → ' + used.name);
      }
      // 成功即清零（规格 §2.1-3）：页面 key 与 runner 的失败账同口径（模块 id）。
      clearOnSuccess(loreDir, item.page, { warn });
      results.push({
        page: item.page, reason: item.reason, ok: true, backend: used?.name ?? null,
        writer: okResult.writer, artifact: okResult.artifactPath, ms: Date.now() - itemStart,
        ...(okResult.writer.failoverFrom ? { failover_from: okResult.writer.failoverFrom } : {}),
      });
      if (okResult.writer.replaced) {
        const note = { page: item.page, requested: okResult.writer.requested, actual: okResult.writer.actual };
        replaced.push(note);
        // 人话：mcode · 请求 MiniMax-M3.1-Flash（thinking），实际 MiniMax-M4（max）。
        // note 里已是标签，modelLabel 再兜一层（老产物 / 自定义 writer 传对象也不会拼出 [object Object]）。
        const backendName = used?.name ?? okResult.writer.backend ?? '未知后端';
        warn('lore: model replaced for ' + item.page + ': ' + backendName + ' · 请求 '
          + (modelLabel(note.requested) ?? '未知') + '，实际 ' + (modelLabel(note.actual) ?? '未知'));
      }
      // 队列条目一经写成就消化（含 reason 仍是 new 的排队新页）：同一意图不该跑两轮。
      if (item.queued) consumeQueueEntry(loreDir, item.module);
    } else {
      // 全链 tried 带上：只记最后一个后端的错误会让人以为只有它挂（诊断零信息）。
      const detail = String(lastError?.message ?? lastError);
      const error = tried.length > 1 ? '全后端失败[' + tried.join('→') + ']: ' + detail : detail;
      results.push({
        page: item.page, reason: item.reason, ok: false, error,
        // reasonKind 是失败三档的唯一输入（lib/failures.js）；由错误对象确定性派生，不看模型输出。
        reasonKind: reasonKindFromError(lastError),
        backend: tried[tried.length - 1] ?? null, ms: Date.now() - itemStart,
      });
      if (lastError?.name === 'BoundaryChangeError') {
        aborted = 'out-of-bound write detected — remaining pages were not written';
        break;
      }
    }
  }
  return { written: results.filter(r => r.ok).length, failed: results.filter(r => !r.ok).length, results, replaced, aborted };
}

// ---------------------------------------------------------------------------
// 决策史渲染（既有能力，保持逐字节兼容）
// ---------------------------------------------------------------------------
const escapeAttrValue = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;')
  .replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export function renderDecisionHistory(atoms) {
  if (atoms.length === 0) return '暂无 journal 原子（跑 /lore:mine 补全）。';
  const sorted = [...atoms].sort((a, b) => (a.ts < b.ts ? 1 : a.ts > b.ts ? -1 : 0));
  return sorted.map(a => {
    const sha = (a.commit ?? '').slice(0, 7);
    const date = (a.ts ?? '').slice(0, 10);
    const why = stripTrailers(a.why ?? '').split('\n')[0].trim();
    const meta = a.commit ? '(' + sha + ', ' + date + ')' : '(' + date + ')';
    const idTag = (!a.commit && a.id)
      ? ' <span class="atom-id" title="' + escapeAttrValue(a.id) + '">' + a.id + '</span>' : '';
    return why
      ? '- **' + a.title + '** — ' + why + ' ' + meta + idTag
      : '- **' + a.title + '** ' + meta + idTag;
  }).join('\n');
}

const JOURNAL_TOKEN = '{{LORE_JOURNAL}}';
const DH_HEADING = '## Decision history';
const DH_HEADING_RE = /^##[ \t]+(?:Decision history|决策史|决策历史|决策与时间线)(?:[ \t][^\r\n]*)?\r?\n/mi;
const DH_START = '<!-- LORE_JOURNAL:START -->';
const DH_END = '<!-- LORE_JOURNAL:END -->';

// 既有页面（旧轴的物化流程）仍走这条；P2 的新页由 assemblePage 直接物化。
export function foldJournal(text, md, { page = '(page)', warn = (m) => console.error(m) } = {}) {
  const m = DH_HEADING_RE.exec(text);
  if (!m) return text;
  const start = m.index;
  const afterHeading = m.index + m[0].length;
  const rel = text.slice(afterHeading).search(/^## /m);
  const end = rel === -1 ? text.length : afterHeading + rel;
  const section = text.slice(start, end);

  const hasSentinel = section.includes(DH_START);
  if (!section.includes(JOURNAL_TOKEN) && !hasSentinel) return text;
  if (!hasSentinel) {
    const tokenN = section.split(JOURNAL_TOKEN).length - 1;
    if (tokenN > 1) {
      warn('lore sync: ' + page + ' — ' + tokenN + ' ' + JOURNAL_TOKEN + ' / accumulated decision history, rebuilt + deduped');
    }
  }
  const block = DH_HEADING + '\n\n' + DH_START + '\n' + md + '\n' + DH_END + '\n';
  const tail = text.slice(end);
  return text.slice(0, start) + block + (tail ? '\n' + tail : '');
}

const FM_ORDER = ['title', 'summary', 'last_updated', 'code_sha', 'atoms', 'commits', 'map_fp', 'glossary_fp'];

export function stampFrontmatter(pageText, { codeSha, lastUpdated, commits = 0, atoms = 0, mapFp = null, glossaryFp = null }) {
  const { data, body } = parseFrontmatter(pageText);
  // 机械指纹由 finalize 盖（mapFp / glossaryFp = 本次重算后的地图 / 术语表指纹）；
  // 没传时沿用页面上的旧值（HOME / INDEX 本来就没有），绝不把已有记录抹掉。
  const mapFpValue = mapFp ?? data.map_fp ?? null;
  const glossaryFpValue = glossaryFp ?? data.glossary_fp ?? null;
  const merged = {
    title: data.title ?? '',
    summary: data.summary ?? '',
    last_updated: lastUpdated,
    code_sha: codeSha,
    atoms,
    commits,
    ...(mapFpValue ? { map_fp: mapFpValue } : {}),
    ...(glossaryFpValue ? { glossary_fp: glossaryFpValue } : {}),
  };
  const lines = FM_ORDER.filter(k => merged[k] !== undefined).map(k => k + ': ' + merged[k]);
  // 新页的机械字段（module / layer / layer_name / tour_step / source …）原样保留——
  // finalize 只替换机械戳，不把 assemble 写下的地图切片抹掉。
  for (const k of Object.keys(data)) {
    if (FM_ORDER.includes(k)) continue;
    lines.push(k + ': ' + data[k]);
  }
  return '---\n' + lines.join('\n') + '\n---\n' + body;
}

export function buildIndex(axisPages) {
  const sections = [];
  for (const axis of ['component', 'docs']) {   // theme / flow 轴已删除（P4b）
    const pages = axisPages[axis];
    if (!pages || pages.length === 0) continue;
    const heading = axis.charAt(0).toUpperCase() + axis.slice(1);
    const body = pages.map(p => '- [[' + p.id + ']]').join('\n');
    sections.push('## ' + heading + '\n' + body);
  }
  return '---\ntitle: Index\nsummary: table of contents\n---\n# lore wiki — index\n\n' + sections.join('\n\n') + '\n';
}

function reachableShaSet(repoRoot) {
  try {
    const out = execFileSync('git', ['rev-list', '--all'],
      { cwd: repoRoot, maxBuffer: 64 * 1024 * 1024, windowsHide: true }).toString();
    return new Set(out.split('\n').map(s => s.trim()).filter(Boolean));
  } catch { return null; }
}

function atomsForModule(atoms, module) {
  const sources = new Set(module.sources ?? [module.id]);
  return atoms.filter(a =>
    (a.refs?.files ?? []).some(f => sources.has(f))
    || (a.facets?.component ?? []).includes(module.id));
}

// 递归列出 wiki 下的 .md（不假设轴目录层级：component/ 与其它轴 / 嵌套目录都要覆盖）。
// 隐藏目录（.state 之类）不扫；.manifest.json 不是 .md，天然跳过。
function listWikiMarkdown(dir, out = []) {
  let entries = [];
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    const abs = join(dir, entry.name);
    if (entry.isDirectory()) listWikiMarkdown(abs, out);
    else if (entry.isFile() && entry.name.endsWith('.md')) out.push(abs);
  }
  return out.sort();
}

// 既有页面（旧轴 / 手工页）的决策史原子归属：沿用旧 finalize 的口径（顶层目录 = 轴，文件名 = 页 id），
// 另加不依赖层级深度的候选（嵌套目录的相对路径、压成 __ 的 slug）与 frontmatter 的 module。
function atomsForExistingPage(atoms, rel, data = {}) {
  const stem = String(rel).split('\\').join('/').replace(/\.md$/, '');
  const segs = stem.split('/').filter(Boolean);
  const axis = segs.length >= 2 ? segs[0] : null;
  const candidates = new Set();
  if (segs.length) candidates.add(segs[segs.length - 1]);
  if (segs.length >= 2) {
    candidates.add(segs.slice(1).join('/'));
    candidates.add(segs.slice(1).join('__'));
  }
  if (typeof data.module === 'string' && data.module) candidates.add(data.module);
  const hit = list => (Array.isArray(list) ? list : []).some(v => candidates.has(v));
  return axis
    ? atoms.filter(a => hit(a.facets?.[axis]))
    : atoms.filter(a => Object.values(a.facets ?? {}).some(hit));
}

function readPackageInfo(repoRoot) {
  try {
    const pkg = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8'));
    return { name: pkg.name ?? null, version: pkg.version ?? 'unknown' };
  } catch { return { name: null, version: 'unknown' }; }
}

// ---------------------------------------------------------------------------
// 首页（五屏）：HOME.md 渲染 + 新鲜度检测（零 AI）+ 生成（唯一花 AI 的入口）
//   检测：sync finalize / hook 每次都算一次真材料哈希，变了就把 .home.json 的 stale 置 true
//        （staleReason 写清变了哪几项）；耗时毫秒级，hook 仍然**永不调 AI**。
//   生成：lore home / sync finalize --with-ai / POST /api/home/refresh / 自动档（规格 §8.5）。
// ---------------------------------------------------------------------------
// HOME.md = 五屏 markdown（renderHomeFromMap 读 .home.json 的 segments/selectedDecisions/writer）
// + 状态哨兵块 + 机械戳。finalize 与 lore home 共用这一个写入口（单一真源）。
export function writeHomeMarkdown(loreDir, now = new Date(), { warn = (m) => console.error(m) } = {}) {
  const nowIso = now instanceof Date ? now.toISOString() : String(now);
  const lastUpdated = nowIso.slice(0, 10);
  const repoRoot = join(resolve(loreDir), '..');
  let map = null;
  try { map = readMapOrNull(loreDir); } catch (e) { issuesSafeWarn(warn, 'map unreadable for HOME: ' + e.message); }
  if (!map) map = { modules: [], edges: [], entryPoints: [], tour: [], unresolved: [] };
  let atoms = [];
  try { atoms = foldAtoms(readAllAtoms(join(loreDir, 'journal')), { reachableShas: reachableShaSet(repoRoot) }); }
  catch (e) { issuesSafeWarn(warn, 'journal unreadable for HOME: ' + e.message); }
  const currentSha = gitCurrentSha(repoRoot);
  const pkg = readPackageInfo(repoRoot);
  const homeData = readHomeCache(loreDir);
  const axisPages = { component: (map.modules ?? []).map(m => ({ id: m.id, title: m.id })) };
  const status = '## 状态\n\n- 代码版本 ' + '\u0060' + currentSha + '\u0060'
    + ' · 最后更新 ' + '\u0060' + lastUpdated + '\u0060'
    + ' · 模块 ' + '\u0060' + (map.modules ?? []).length + '\u0060'
    + ' · 依赖边 ' + '\u0060' + (map.edges ?? []).length + '\u0060';
  // 第五屏统计与壳同一口径（页数 / 模块数 / 路线步数 / 术语数）：术语表读不到就不传术语数
  // （renderHomeFromMap 会省略该项），绝不把「读失败」写成 0。
  let termCount = null;
  try { termCount = (readGlossary(loreDir)?.terms ?? []).length; }
  catch (e) { issuesSafeWarn(warn, 'glossary unreadable for HOME stats: ' + e.message); }
  const homeText = finalizeHomeText(renderHomeFromMap({
    title: pkg.name || basename(repoRoot), map, axisPages, homeData,
    stats: homeMarkdownStats({ map, axisPages, termCount }),
  }), status);
  const homePath = join(loreDir, 'wiki', 'HOME.md');
  mkdirSync(dirname(homePath), { recursive: true });
  writeFileSync(homePath, stampFrontmatter(homeText, {
    codeSha: currentSha,
    lastUpdated,
    atoms: atoms.length,
    commits: atoms.filter(a => a.kind === 'commit').length,
  }));
  return homePath;
}

function issuesSafeWarn(warn, message) {
  try { warn('lore: ' + message); } catch { /* best-effort */ }
}

const nowToDate = (now) => (now instanceof Date ? now : new Date(now ?? Date.now()));

// refreshHome：生成首页 AI 段（缓存命中零调用）→ 记账（成本账 + failures 三档）→ 重建 HOME.md。
// 这是 cli `lore home` / sync finalize --with-ai / POST /api/home/refresh / 自动档共用的唯一入口。
// 手动路径（manual:true）**不读**失败退避：退避只约束自动档（lib/runner.js 的 shouldAttempt），
// 用户点了「重试」就必须真跑一次；每次尝试照旧记账（成功清零、失败累加，见下）。
export async function refreshHome(loreDir, {
  backend = null, backends = null, now = () => new Date(), timeoutMs = 1_200_000,
  manual = true, warn = (m) => console.error(m),
} = {}) {
  const repoRoot = join(resolve(loreDir), '..');
  const stateDir = stateDirOf(loreDir);
  const at = nowToDate(typeof now === 'function' ? now() : now);
  let map = null;
  try { map = readMapOrNull(loreDir); } catch (e) { throw new Error('lore: cannot refresh home without a readable map.json: ' + e.message); }
  if (!map) throw new Error('lore: cannot refresh home without map.json — run "lore map" first');
  const atoms = foldAtoms(readAllAtoms(join(loreDir, 'journal')), { reachableShas: reachableShaSet(repoRoot) });
  const confirmations = readConfirmations(join(loreDir, 'journal'));
  const material = buildHomeMaterial({ repoRoot, map, atoms, confirmations });
  // 失败账 key 随材料变（计划 §7.4）：home:<materialHash>。材料变了 = 新 key = 计数归零，
  // 旧的 automatic:false 不再挡住新材料（结构性失败的后果由此消失）。
  const failureKey = homeFailureKey(materialHash(material));

  let chain = Array.isArray(backends) ? backends.filter(Boolean) : null;
  if (backend) chain = [backend];
  if (!chain) chain = await resolveBackendChain('auto');
  chain = (chain ?? []).filter(Boolean);
  if (!chain.length) {
    throw new BackendError('lore: no enabled writer backend available (mcode/dsh) — configure LORE_MCODE_BIN / LORE_DSH_BIN or run doctor', { unavailable: true });
  }

  // 成本账按**真实调用**逐行记（计划 §7.42-A：最坏 2 次调用就记两行），与 writeSync 同口径
  // （页 = home，backend = 候选名，ok 反映**这一次调用**的结局）：
  //   · 两段式重试时第 1 行是失败的改写、第 2 行是复用原句的结果——金额对得上真实调用；
  //   · failover 时第一行是失败的那个后端，不是只留下最后一行；
  //   · 缓存命中 = 零 AI 调用 → 一行都不记。
  const costVersion = versionStamp(repoRoot);
  const recordCost = (backendName, ms, ok) => {
    try {
      appendCost(stateDir, {
        ts: at.toISOString(), page: 'home', backend: backendName,
        ms, ok, version: costVersion,
      });
    } catch { /* best-effort：账本是证据，不是运行前提 */ }
  };

  let result = null;
  let lastThrown = null;
  for (const candidate of chain) {
    const callStart = Date.now();
    let attempt = null;
    let thrown = null;
    // generateHome 每次真实后端调用都回调一次（attempt 从 1 起、ok 是**这一次**的结局）：
    // 两段式 → 两行成本；缓存命中 / 未调用 → 零行。回调失败不影响生成。
    let attemptLines = 0;
    const onAttempt = (info) => {
      attemptLines += 1;
      recordCost(candidate.name ?? 'custom', Math.max(0, Number(info?.ms) || 0), info?.ok === true);
    };
    try {
      attempt = await generateHome({
        loreDir, repoRoot, backend: candidate, map, atoms, confirmations, material,
        now: at, timeoutMs, warn, onAttempt,
      });
    } catch (e) {
      thrown = e;
      lastThrown = e;
    }
    if (thrown) {
      // 后端在调用前就抛（不可用 / 快照失败）→ 没有 onAttempt 行，这里补一行失败的调用。
      if (!attemptLines) recordCost(candidate.name ?? 'custom', Date.now() - callStart, false);
      // 内容级错误（快照失败等）不该换写手重试；只有「后端不可用」才 failover。
      if (thrown?.unavailable !== true) { result = null; break; }
      result = null;
      continue;
    }
    lastThrown = null;
    // 缓存命中 = 零 AI 调用：不记成本行（与 writeSync「没有调用就没有一行」一致）。
    if (!attempt.cacheHit && !attemptLines) recordCost(candidate.name ?? 'custom', Date.now() - callStart, attempt.ok === true);
    result = attempt;
    // 内容级失败（schema / 防编造 / 越界）换写手也写不出来：停在第一个；只有「后端不可用」才 failover。
    if (!attempt.ok && attempt.failure?.reasonKind !== 'backend-unavailable') break;
    if (attempt.ok || attempt.cacheHit) break;
  }
  if (!result) {
    // 抛出型失败（后端链全不可用等）：失败行已在循环里逐后端记过，这里只回退确定性版本，绝不静默。
    const reasonKind = lastThrown?.reasonKind ?? 'backend-unavailable';
    // 明细一起落账（计划 §7.41）：页面要能显示「为什么没更新」，而不只是「失败了」。
    const message = String(lastThrown?.message ?? lastThrown ?? '');
    const entry = recordFailure(loreDir, failureKey, reasonKind, at, { manual, message, warn });
    ensureHomeState({ loreDir, material, now: at, warn });
    const homePath = writeHomeMarkdown(loreDir, at, { warn });
    return {
      ok: false, cacheHit: false,
      // 抛出型失败：至少真实调用过一次（generateHome 把「试到第几次」挂在 error.attempts 上）。
      attempts: Number.isFinite(Number(lastThrown?.attempts)) ? Number(lastThrown.attempts) : 0,
      failure: { reasonKind, message: String(lastThrown?.message ?? lastThrown), advice: entry.advice }, homePath,
    };
  }

  if (result.ok) clearOnSuccess(loreDir, failureKey, { warn });
  else recordFailure(loreDir, failureKey, result.failure.reasonKind, at, { manual, message: result.failure.message, warn });

  // 屏 4 的确定性挑选（零 AI）：每次生成/检测后都刷新，与 AI 段解耦。
  // selectedDecisions 必须**始终**写进去（空列表也不能让键消失，否则壳端拿不到屏 4 的数据）。
  try {
    const decisions = selectDecisions(atoms, { confirmations }) ?? [];
    const cache = readHomeCache(loreDir);
    if (cache && (!('selectedDecisions' in cache) || JSON.stringify(cache.selectedDecisions ?? null) !== JSON.stringify(decisions))) {
      writeHomeCache(loreDir, { ...cache, selectedDecisions: decisions });
    }
  } catch (e) { warn('lore: cannot record selected decisions — ' + e.message); }

  const homePath = writeHomeMarkdown(loreDir, at, { warn });
  return {
    ok: result.ok === true, cacheHit: result.cacheHit === true,
    // 两段式读数（计划 §7.42-A）：1 = 第 1 次就过，2 = 复用原句那一次才过，0 = 缓存命中 / 未调用。
    attempts: Number.isFinite(Number(result.attempts)) ? Number(result.attempts) : 0,
    segments: result.segments, writer: result.writer ?? null,
    materialHash: result.materialHash,
    ...(result.failure ? { failure: result.failure } : {}),
    homePath,
  };
}

// ---------------------------------------------------------------------------
// 人工放行（计划 §7.42-C）：把上一次「防编造拒收」留下的候选段落写成正式版本，并记一行审计。
//   · 只对**当前材料**生效（材料变了必须重新生成，绝不把旧材料的文案挂到新 README 上）；
//   · 幂等：同一材料哈希只追加一行审计（重复点击返回 { ok:true, already:true }）；
//   · 放行 = 这次结果被采纳：清掉同一次失败记录，页面不再挂「需要人工处理」；
//   · 审计落 .state/home-accepts.ndjson（不进 git）：何时 / 谁的材料哈希 / 哪个写手 / 放行了几条 issue。
// ---------------------------------------------------------------------------
export const HOME_ACCEPTS_FILE = 'home-accepts.ndjson';
const homeAcceptsPath = (loreDir) => join(stateDirOf(loreDir), HOME_ACCEPTS_FILE);

function readHomeAcceptLines(loreDir) {
  const p = homeAcceptsPath(loreDir);
  if (!existsSync(p)) return [];
  try {
    return readFileSync(p, 'utf8').split(/\r?\n/).map(line => line.trim()).filter(Boolean).map((line) => {
      try {
        const parsed = JSON.parse(line);
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
      } catch { return null; }
    }).filter(Boolean);
  } catch { return []; }
}

const homeAcceptError = (code, message) => {
  const e = new Error(message);
  e.code = code;
  return e;
};

// acceptHomeReject(loreDir, { materialHash, note, now, warn })
// → { ok:true, already:false|true, materialHash, issueCount, audit? }
// 失败一律抛 Error 且带 code：'material-changed'（400，重生成）/ 'no-reject'（400，没有可放行候选）。
export function acceptHomeReject(loreDir, {
  materialHash: requestedHash = null, note = null, now = new Date(), warn = (m) => console.error(m),
} = {}) {
  const repoRoot = join(resolve(loreDir), '..');
  let map = null;
  try { map = readMapOrNull(loreDir); }
  catch (e) { throw new Error('lore: cannot accept home result without a readable map.json: ' + e.message); }
  if (!map) throw new Error('lore: cannot accept home result without map.json — run "lore map" first');
  const atoms = foldAtoms(readAllAtoms(join(loreDir, 'journal')), { reachableShas: reachableShaSet(repoRoot) });
  const confirmations = readConfirmations(join(loreDir, 'journal'));
  const material = buildHomeMaterial({ repoRoot, map, atoms, confirmations });
  const hash = materialHash(material);

  // 调用方给的哈希必须是**当前**材料哈希：材料变了 → 必须重新生成（不对旧文案放行）。
  if (requestedHash !== null && String(requestedHash) !== hash) {
    throw homeAcceptError('material-changed', '材料已变化，请重新生成后再放行');
  }
  const reject = readHomeReject(loreDir);
  if (!reject) {
    throw homeAcceptError('no-reject', '没有待放行的结果：先让写手生成一次（被防编造拒收后才会留下候选）');
  }
  if (String(reject.materialHash ?? '') !== hash) {
    throw homeAcceptError('material-changed', '材料已变化，请重新生成后再放行');
  }

  const at = (now instanceof Date ? now : new Date(now ?? Date.now())).toISOString();
  const issues = Array.isArray(reject.issues) ? reject.issues : [];
  const already = readHomeAcceptLines(loreDir).some(line => line && line.materialHash === hash);
  const cache = readHomeCache(loreDir);
  const data = {
    ...(cache ?? {}),
    materialHash: hash,
    segments: reject.segments,
    selectedDecisions: cache?.selectedDecisions ?? [],
    writer: reject.writer ?? cache?.writer ?? null,
    fallback: false,
    stale: false,
    staleReason: [],
    generatedAt: at,
    checkedAt: at,
    // 页面据此显示「人工放行」标记（计划 §7.42-C 验收 4）。
    manualAccept: { at, issues, note: note ?? null },
  };
  // 上一次拒收的 failure 详情不再成立（放行 = 采纳这次结果）。
  delete data.failure;
  writeHomeCache(loreDir, data);

  // 审计**恰好一行**：重复调用只重写 .home.json，不再追加第二行。
  let audit = null;
  if (!already) {
    audit = {
      at,
      materialHash: hash,
      backend: reject.backend ?? null,
      issueCount: issues.length,
      issues,
      note: note ?? null,
      acceptedFrom: HOME_REJECT_REL,
    };
    mkdirSync(stateDirOf(loreDir), { recursive: true });
    appendFileSync(homeAcceptsPath(loreDir), JSON.stringify(audit) + '\n');
  }
  // 放行即清零：同一次失败不再挂「需要人工处理」（审计行保留事实）。
  clearOnSuccess(loreDir, homeFailureKey(hash), { warn });
  // HOME.md 与 .home.json 同源：一起重建，否则 CLI / MCP 读到的仍是确定性回退版本。
  try { writeHomeMarkdown(loreDir, at, { warn }); }
  catch (e) { try { warn('lore: cannot rebuild HOME.md after accept: ' + e.message); } catch { /* best-effort */ } }
  return { ok: true, already, materialHash: hash, issueCount: issues.length, ...(audit ? { audit } : {}) };
}

// homeFreshness(loreDir)：零 AI 的首页新鲜度读数（runner 的自动档据此把 stale 首页纳入同轮）。
// stale 也覆盖「从没真生成过（fallback=true）」——那是待生成，不是最新。
export function homeFreshness(loreDir, { now = new Date(), warn = (m) => console.error(m) } = {}) {
  const repoRoot = join(resolve(loreDir), '..');
  let map = null;
  try { map = readMapOrNull(loreDir); } catch (e) { warn('lore: home freshness: ' + e.message); }
  if (!map) return { stale: false, staleReason: [], material: null, fallback: false };
  const atoms = foldAtoms(readAllAtoms(join(loreDir, 'journal')), { reachableShas: reachableShaSet(repoRoot) });
  const confirmations = readConfirmations(join(loreDir, 'journal'));
  const material = buildHomeMaterial({ repoRoot, map, atoms, confirmations });
  const state = ensureHomeState({ loreDir, material, now, warn });
  const cache = readHomeCache(loreDir);
  return {
    stale: state.stale === true || cache?.fallback === true,
    staleReason: state.staleReason,
    fallback: cache?.fallback === true,
    material,
    // 当前材料的失败账 key（runner ③ 用它查退避/停止记录，与 refreshHome 读写同一 key）。
    materialHash: state.materialHash,
    failureKey: homeFailureKey(state.materialHash),
  };
}

// homeFailureSnapshot(loreDir)：**只读**的首页失败快照（GET /api/home/failure 的唯一真源）。
// 为什么必须只读：这是壳每次加载都会取的读数端点，绝不能顺带写 .home.json（ensureHomeState 会写）。
// 选择口径：算**当前材料**哈希（README / description / version / 层名 / 模块数 / 决策标题）→
// home:<hash>；材料变了就是新 key，旧材料的失败不再挂在首页上（与 refreshHome 记账同一 key）。
// 返回 { entry: 该条 | null, home: { fallback, stale, staleReason } }；home 段原样读 .home.json 的
// 既有字段（没有缓存 = 还没生成过 → stale + ['missing']，与 ensureHomeState 的缺失分支同义）。
//
// 旧记录补明细（真机取证需要）：lastMessage 是本次新增字段，升级前落盘的失败记录只有 reasonKind。
// 同一次失败的 message 其实已经写在 .home.json 的 failure.message 里（generateHome 落盘），
// 只有「同一材料哈希 + 同一 reasonKind + 账本本身没有 lastMessage」三条同时成立才补——
// 绝不把上一次别的失败明细张冠李戴到这次上。
export function homeFailureSnapshot(loreDir, { warn = (m) => console.error(m) } = {}) {
  const repoRoot = join(resolve(loreDir), '..');
  const cache = readHomeCache(loreDir);
  const home = {
    fallback: cache?.fallback === true,
    stale: cache ? cache.stale === true : true,
    staleReason: cache
      ? (Array.isArray(cache.staleReason) ? cache.staleReason.filter(r => typeof r === 'string' && r) : [])
      : ['missing'],
  };
  try {
    const map = readMapOrNull(loreDir);
    if (!map) return { entry: null, home };
    const atoms = foldAtoms(readAllAtoms(join(loreDir, 'journal')), { reachableShas: reachableShaSet(repoRoot) });
    const confirmations = readConfirmations(join(loreDir, 'journal'));
    const material = buildHomeMaterial({ repoRoot, map, atoms, confirmations });
    const hash = materialHash(material);
    const state = readFailures(loreDir, { warn: () => {} });
    const raw = failureEntry(state, homeFailureKey(hash));
    if (!raw) return { entry: null, home };
    const cachedFailure = cache?.failure && typeof cache.failure === 'object' ? cache.failure : null;
    const hasMessage = typeof raw.lastMessage === 'string' && raw.lastMessage.trim();
    const recoverable = !hasMessage && cachedFailure
      && cache.materialHash === hash
      && String(cachedFailure.reasonKind ?? '') === String(raw.reasonKind ?? '')
      && typeof cachedFailure.message === 'string' && cachedFailure.message.trim();
    const entry = recoverable
      ? { ...raw, lastMessage: truncateFailureMessage(cachedFailure.message) }
      : raw;
    return { entry, home };
  } catch (e) {
    // 坏 map / 坏 journal 一律 fail-soft：首页照常可读，只是没有这条失败读数（绝不 500）。
    try { warn('lore: home failure snapshot failed: ' + e.message); } catch { /* best-effort */ }
    return { entry: null, home };
  }
}

// ---------------------------------------------------------------------------
// finalizeSync：组装 + 盖 code_sha + 既有页的 {{LORE_JOURNAL}} 补物化 + 重建 HOME / manifest + gates 占位。
// 纯机械（零 AI），可由 post-commit 后台跑。
// ---------------------------------------------------------------------------
export function finalizeSync(loreDir, now, { warn = (m) => console.error(m) } = {}) {
  const nowIso = now instanceof Date ? now.toISOString() : String(now);
  const lastUpdated = nowIso.slice(0, 10);
  const repoRoot = join(resolve(loreDir), '..');
  const wikiDir = join(loreDir, 'wiki');
  const stateDir = stateDirOf(loreDir);
  mkdirSync(wikiDir, { recursive: true });
  mkdirSync(stateDir, { recursive: true });

  const issues = [];
  let map = null;
  try { map = readMapOrNull(loreDir); } catch (e) { issues.push({ kind: 'map-invalid', message: e.message }); }
  if (!map) {
    issues.push({ kind: 'map-missing', message: 'map.json missing — HOME/manifest still rebuilt, but pages cannot be assembled' });
    map = { modules: [], edges: [], entryPoints: [], tour: [], unresolved: [] };
  }
  let glossary = null;
  try { glossary = readGlossary(loreDir); } catch (e) { issues.push({ kind: 'glossary-invalid', message: e.message }); }

  const currentSha = gitCurrentSha(repoRoot);
  const isAncestor = makeIsAncestorOfHead(repoRoot);
  const rawAtoms = readAllAtoms(join(loreDir, 'journal'));
  const atoms = foldAtoms(rawAtoms, { reachableShas: reachableShaSet(repoRoot) });
  const artifacts = listWriteArtifacts(loreDir);

  const stamped = [];
  const pageById = new Map((map.modules ?? []).map(m => [m.id, m]));
  for (const page of Object.keys(artifacts).sort()) {
    const artifact = artifacts[page];
    const module = pageById.get(page) ?? findModule(map, page);
    if (!module) { issues.push({ kind: 'module-missing', page }); continue; }
    try {
      const rel = pageRelFor(module.id);
      const atomsFor = atomsForModule(atoms, module);
      const journalMd = renderDecisionHistory(atomsFor);
      const md = assemblePage({ page: { id: module.id }, map, write: artifact, glossary, journal: journalMd });
      const sha = artifact.code_sha && isAncestor(artifact.code_sha) ? artifact.code_sha : currentSha;
      // 本次 finalize 已经按当前 map / glossary 重算了 04 与 08 节：把当次指纹记进
      // frontmatter（map_fp / glossary_fp），下一轮 planSync 才不会再把同一页判成
      // map-changed / glossary-changed（机械类 reason 永远清不空的老 bug）。
      const fp = mechanicalFingerprints(map, glossary, module);
      const text = stampFrontmatter(md, {
        codeSha: sha,
        lastUpdated,
        atoms: atomsFor.length,
        commits: atomsFor.filter(a => a.kind === 'commit').length,
        mapFp: fp.map_fp,
        glossaryFp: fp.glossary_fp,
      });
      const abs = join(wikiDir, rel);
      mkdirSync(dirname(abs), { recursive: true });
      writeFileSync(abs, text);
      stamped.push(rel);
    } catch (e) {
      issues.push({ kind: 'assemble-failed', page, message: e.message });
    }
  }

  // 既有页面（没被本次 assemble 覆盖的）里仍带 {{LORE_JOURNAL}} 哨兵时，在这里补一次物化。
  // assemble 只物化「本次重写的页」，旧轴既有页 / 手工页会被落下（规格 §2.1-6 决策史不回归：
  // 决策史段非空、哨兵不残留）。复用既有 foldJournal / renderDecisionHistory，不另写一套物化。
  const rewritten = new Set(stamped);
  const materialized = [];
  for (const abs of listWikiMarkdown(wikiDir)) {
    const rel = relative(wikiDir, abs).split('\\').join('/');
    if (rewritten.has(rel)) continue;
    let text;
    try { text = readFileSync(abs, 'utf8'); } catch (e) {
      issues.push({ kind: 'page-read-failed', page: rel, message: e.message });
      continue;
    }
    if (!text.includes(JOURNAL_TOKEN)) continue;
    const { data } = parseFrontmatter(text);
    const journalMd = renderDecisionHistory(atomsForExistingPage(atoms, rel, data));
    const folded = foldJournal(text, journalMd, { page: rel, warn });
    if (folded === text) {
      // 哨兵不在可物化的决策史标题下 —— 不静默：交给 lint 的决策史闸（规格 §9）报红。
      issues.push({
        kind: 'journal-token-unfolded',
        page: rel,
        message: 'sentinel found outside a decision-history section — nothing to materialize into',
      });
      continue;
    }
    if (folded.includes(JOURNAL_TOKEN)) {
      issues.push({
        kind: 'journal-token-remaining',
        page: rel,
        message: 'sentinel remains outside the decision-history section after folding',
      });
    }
    writeFileSync(abs, folded);
    materialized.push(rel);
  }

  // 首页（五屏）：先做零 AI 的新鲜度检测（比真材料哈希 → 写 .home.json 的 stale/staleReason），
  // 再重建 HOME.md。生成只发生在 lore home / sync finalize --with-ai / POST /api/home/refresh /
  // 自动档四条入口（规格 §8.5）——finalize 默认零 AI。
  let homeState = null;
  try {
    const confirmations = readConfirmations(join(loreDir, 'journal'));
    const material = buildHomeMaterial({ repoRoot, map, atoms, confirmations });
    homeState = ensureHomeState({ loreDir, material, now: nowIso, warn });
    // 屏 4 的确定性挑选（零 AI）：与 AI 段解耦，每次 finalize 都按当前决策原子重算。
    // **始终**带 selectedDecisions：一条合格决策都没有时写空列表（对象形态 {items:[],total,note}），
    // 绝不让这个键消失——壳端只认 .home.json 里的这个键（计划 §7.3 数据通道）。
    const decisions = selectDecisions(atoms, { confirmations }) ?? [];
    const homeCache = readHomeCache(loreDir);
    if (homeCache && (!('selectedDecisions' in homeCache) || JSON.stringify(homeCache.selectedDecisions ?? null) !== JSON.stringify(decisions))) {
      writeHomeCache(loreDir, { ...homeCache, selectedDecisions: decisions });
    }
  } catch (e) {
    // 新鲜度检测坏掉不挡页面组装，但必须可见（issues + stderr），绝不静默。
    issues.push({ kind: 'home-state-failed', message: e.message });
    warn('lore: home freshness detection failed — ' + e.message);
  }
  const homePath = writeHomeMarkdown(loreDir, nowIso, { warn });

  // INDEX —— 纯机械 TOC（P4 的壳会换成新导航；P2 保留给现有消费端）。
  const indexPages = { component: (map.modules ?? []).map(m => ({ id: m.id })) };
  writeFileSync(join(wikiDir, 'INDEX.md'), stampFrontmatter(buildIndex(indexPages), {
    codeSha: currentSha,
    lastUpdated,
    atoms: atoms.length,
    commits: atoms.filter(a => a.kind === 'commit').length,
  }));

  // gates.json 占位：P3 在这里记录每条 warning 的处置（修复 / 豁免 + 理由）。已存在就不覆盖。
  const gatesPath = ensureGatesPlaceholder(loreDir, nowIso);

  // manifest
  const staleScopes = {};
  for (const m of map.modules ?? []) staleScopes[pageRelFor(m.id)] = [...(m.sources ?? [m.id])];
  // 消费端已改读 map.json（P4a）：不再产出 .graph.json（P4b 删除该产物与其相关代码）。
  const { manifestPath } = runManifestCli(loreDir, nowIso, staleScopes);

  // 受管资产（AGENTS.md / .mcp.json）默认不刷新（2026-12-05 owner 裁决，规格 §2.1-5 / §10）：
  // alignAssets 读 config 的 resident.refresh；跳过时把原因写进返回值的 managed，绝不静默。
  let migrate = [];
  const managedReport = {};
  try {
    migrate = alignAssets(join(resolve(loreDir), '..'), resolve(loreDir), { report: managedReport });
  } catch (e) {
    // 不挡 finalize（页面已组装完），但配置非法 / 对齐失败必须可见：进 issues + stderr。
    issues.push({ kind: 'migrate-failed', message: e.message });
    warn('lore: managed assets not aligned — ' + e.message);
  }

  return {
    stamped, pageCount: stamped.length, materialized, indexWritten: true, homePath, manifestPath, gatesPath, issues, migrate,
    ...(managedReport.managed ? { managed: managedReport.managed } : {}),
  };
}

// ---------------------------------------------------------------------------
// CLI：sync plan / write / finalize（既有形状）+ refresh（post-commit 的 map+finalize）
// ---------------------------------------------------------------------------
function parseFlags(argv) {
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) continue;
    const key = a.slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) { flags[key] = true; continue; }
    flags[key] = next;
    i++;
  }
  return flags;
}

// write 的数值旗标（--max-pages / --timeout）：必须是**给了字符串值且解析为有限正数**才生效。
// 缺值（parseFlags 给 true）/ 空串 / 非数字 / ≤0 都是用法错误，绝不静默当默认值或 0。
function positiveIntFlag(flags, name, fallback) {
  if (!(name in flags)) return fallback;
  const raw = flags[name];
  if (typeof raw !== 'string' || raw.trim() === '') {
    throw new Error('sync write --' + name + ' requires a finite positive number');
  }
  const value = Number(raw.trim());
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error('sync write --' + name + ' requires a finite positive number');
  }
  return value;
}

const SYNC_USAGE = [
  'usage: node lib/sync.js <plan|write|finalize|refresh> <loreDir>',
  '  plan [--all] [--out <file>]',
  '  write [--model <name>] [--effort <level>] [--only <page>] [--max-pages <n>] [--timeout <ms>]',
  '  finalize [--with-ai|--no-ai]',
  '  refresh',
].join('\n');

// plan --out <file>（计划 §7.44）：把完整 plan JSON 原子写到文件（同目录 tmp + rename），
// stdout 只回一行小回执，避免大仓 plan 的 JSON 被插件的子进程输出上限截尾。
// 返回写入目标的绝对路径（回执里的 out 字段用它）。失败直接抛错，由 CLI 落 stderr + 非零退出码。
function writePlanOut(outPath, plan) {
  const abs = resolve(outPath);
  const dir = dirname(abs);
  mkdirSync(dir, { recursive: true });
  const tmp = join(dir, '.' + basename(abs) + '.tmp-' + process.pid + '-' + Date.now() + '-' + Math.random().toString(36).slice(2, 10));
  try {
    writeFileSync(tmp, JSON.stringify(plan, null, 2) + '\n');
    renameSync(tmp, abs);
  } catch (e) {
    try { unlinkSync(tmp); } catch { /* best-effort cleanup */ }
    throw e;
  }
  return abs;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const sub = process.argv[2];
  const loreDir = process.argv[3];
  if (!sub || !loreDir) {
    console.error(SYNC_USAGE);
    process.exit(1);
  }
  const flags = parseFlags(process.argv.slice(4));
  if (sub === 'plan') {
    // --out 给了却没值（缺值 / trim 后空串）→ 用法错误，绝不静默当没给而改道 stdout。
    if ('out' in flags && (typeof flags.out !== 'string' || flags.out.trim() === '')) {
      console.error('lore: sync plan --out requires <file>');
      console.error(SYNC_USAGE);
      process.exitCode = 1;
    } else {
      const plan = planSync(loreDir, { all: Boolean(flags.all) });
      if ('out' in flags) {
        try {
          const outAbs = writePlanOut(flags.out, plan);
          const worklist = plan.worklist.length;
          const ai = plan.worklist.filter(w => w.ai === true).length;
          console.log(JSON.stringify({ out: outAbs, worklist, ai }));
        } catch (e) {
          console.error('lore: sync plan could not write --out file "' + flags.out + '": ' + (e.message ?? e));
          process.exitCode = 1;
        }
      } else {
        console.log(JSON.stringify(plan, null, 2));
      }
    }
  } else if (sub === 'finalize') {
    // 默认 --no-ai：只做确定性渲染 + 新鲜度检测（规格 §8.5）。--with-ai 才生成首页 AI 段
    // （与 lore home 同一语义）；--no-ai 显式给了就以它为准（两个都写时不花钱）。
    const withAi = flags['with-ai'] === true && flags['no-ai'] !== true;
    if (withAi) {
      try {
        const h = await refreshHome(loreDir, { manual: true, now: new Date() });
        console.log(JSON.stringify(h.cacheHit
          ? { home: 'cache-hit', calls: 0 }
          : { home: h.ok ? 'generated' : 'fallback', reasonKind: h.failure?.reasonKind ?? null, calls: h.cacheHit ? 0 : 1 }));
        if (!h.ok) process.exitCode = 1;
      } catch (e) {
        console.error('lore: home generation failed: ' + e.message);
        process.exitCode = 1;
      }
    }
    const r = finalizeSync(loreDir, new Date().toISOString());
    console.log(JSON.stringify({ stamped: r.stamped.length, pages: r.stamped.slice(0, 20), materialized: r.materialized.length, materializedPages: r.materialized.slice(0, 20), manifest: r.manifestPath, gates: r.gatesPath, issues: r.issues, managed: r.managed ?? null }, null, 2));
    // 配置非法 = 真错误（不静默）；页面仍已组装，但退出码要说话。
    if (r.issues.some(i => i.kind === 'migrate-failed')) process.exitCode = 1;
  } else if (sub === 'refresh') {
    // post-commit hook 的路径：**强制 --no-ai**（规格 §8.5：「提交后永不跑 AI」）。
    // 即使有人手滑传了 --with-ai 也不进生成分支——只检测、只渲染。
    if (flags['with-ai'] === true) console.error('lore: sync refresh never runs AI — --with-ai ignored (use lore home or sync finalize --with-ai)');
    const { runMap } = await import('./map.js');
    const mapCode = runMap({ repoRoot: dirname(resolve(loreDir)), loreDir });
    const r = finalizeSync(loreDir, new Date().toISOString());
    console.log(JSON.stringify({ map: mapCode === 0 ? 'ok' : 'failed', pages: r.stamped.length, issues: r.issues, managed: r.managed ?? null }, null, 2));
    const configError = r.issues.some(i => i.kind === 'migrate-failed');
    process.exitCode = (mapCode === 0 && !configError) ? 0 : 1;
  } else if (sub === 'write') {
    let numeric = null;
    try {
      numeric = {
        maxPages: positiveIntFlag(flags, 'max-pages', null),
        timeoutMs: positiveIntFlag(flags, 'timeout', 1_200_000),
      };
    } catch (e) {
      console.error('lore: ' + e.message);
      console.error(SYNC_USAGE);
      process.exitCode = 1;
    }
    if (numeric) {
      try {
        const r = await writeSync(loreDir, {
          model: typeof flags.model === 'string' ? flags.model : null,
          effort: typeof flags.effort === 'string' ? flags.effort : null,
          only: typeof flags.only === 'string' ? flags.only : null,
          maxPages: numeric.maxPages,
          timeoutMs: numeric.timeoutMs,
        });
        console.log(JSON.stringify(r, null, 2));
        if (r.failed > 0 || r.aborted) process.exitCode = 1;
      } catch (e) {
        console.error('lore: ' + e.message);
        process.exitCode = 1;
      }
    }
  } else {
    console.error(SYNC_USAGE);
    process.exit(1);
  }
}
