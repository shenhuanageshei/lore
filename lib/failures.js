// lib/failures.js —— 失败分类与自动重试退避（规格 §2.1「失败处理按根因分三档」）。
//
// 设计口径（2026-12-06 owner 拍板，计划 §7.4 的落地）：失败**不看模型输出**，只看 reasonKind
// 白名单。三档：
//   · structural（必定失败）：超时 / 哨兵被破坏 / 截断 / 缺头信息 / 后端全链不可用 / 输出不合
//     schema / 防编造不过 —— **第一次就停止自动重试**，并给出可执行建议；
//   · transient（偶发）：其余失败 —— 退避 1 小时 / 6 小时 / 第 3 次起停；
//   · self-healing（可自愈）：术语表缺词 —— 补候选后同轮重跑 1 次，仍失败升级为 structural。
// 任何一次成功立即清零；材料/源码变化即换 key；停在自动重试的项必须能被人看见（failures.json
// 带 failures / tier / reasonKind / advice / lastMessage，GET /api/failures 与
// GET /api/home/failure 只读暴露）。人工重试无视退避、
// 失败不清零（recordFailure({manual:true}) 只记账，不放宽也不收紧自动重试状态）。
//
// 状态文件：.lore/.state/failures.json（不进 git）。写临时文件再 rename；读坏按空处理并 warn。
// 纪律：零依赖，只用 Node 内置模块；store 参数 = lore 目录（.lore），与 readGlossary(loreDir) 同口径。
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export const FAILURES_VERSION = 1;
export const FAILURES_FILE = 'failures.json';

// 三档 reasonKind 白名单（唯一真源）。别名表让旧文案 / 人写字符串也能归一，
// 但**只有**这些 kind 能改变档位——任何不在表里的 kind 一律 transient。
export const STRUCTURAL_KINDS = Object.freeze([
  'timeout',
  'journal-token-destroyed',
  'truncated',
  'frontmatter-missing',
  'backend-unavailable',
  'schema-invalid',
  'anti-fabrication',
]);
export const SELF_HEALING_KINDS = Object.freeze(['glossary-missing']);
export const TRANSIENT_KINDS = Object.freeze(['boundary-change', 'backend-exit', 'unknown']);
export const REASON_KINDS = Object.freeze([...STRUCTURAL_KINDS, ...SELF_HEALING_KINDS, ...TRANSIENT_KINDS]);

// 别名（人写 / 旧文案 / 上游错误名）→ 规范 id。分类只看规范 id。
const ALIASES = Object.freeze({
  'journal token destroyed': 'journal-token-destroyed',
  'journal_token_destroyed': 'journal-token-destroyed',
  'sentinel-destroyed': 'journal-token-destroyed',
  'frontmatter missing': 'frontmatter-missing',
  'frontmatter_missing': 'frontmatter-missing',
  'backend unavailable': 'backend-unavailable',
  'schema invalid': 'schema-invalid',
  'schema': 'schema-invalid',
  'anti fabrication': 'anti-fabrication',
  'fabrication': 'anti-fabrication',
  'glossary missing': 'glossary-missing',
  'terminology-missing': 'glossary-missing',
  'term-missing': 'glossary-missing',
  'boundary': 'boundary-change',
  'out-of-bound': 'boundary-change',
});

// 退避间隔：第 1 次失败等 1 小时，第 2 次等 6 小时，第 3 次起停止自动重试。
export const TRANSIENT_BACKOFF_MS = Object.freeze([60 * 60 * 1000, 6 * 60 * 60 * 1000]);
export const TRANSIENT_MAX_FAILURES = 3;

// 失败明细（计划 §7.41 / 台账 t-81）：账本里除了 reasonKind 还要留**人读得懂的那句话**，
// 否则页面只能显示「失败」两个字，用户看不到「为什么没更新」。截 500 字（按 Unicode 码点），
// 超出时以「…」收口——截断必须标注，绝不假装完整。
export const FAILURE_MESSAGE_LIMIT = 500;

export function truncateFailureMessage(message, limit = FAILURE_MESSAGE_LIMIT) {
  if (message === null || message === undefined) return null;
  const chars = [...String(message)];
  if (!chars.length) return null;
  if (chars.length <= limit) return chars.join('');
  return chars.slice(0, Math.max(limit - 1, 0)).join('') + '…';
}

// ---------------------------------------------------------------------------
// 失败 key 构造（计划 §7.4 通用规则 1，2026-12-07 收口）
//   页面 = page:<moduleId>:<该模块 sources 内容哈希>；首页 = home:<materialHash>（homeseg 构造）。
// 语义：源码变了 = 前提变了 → 新 key 从 0 开始（用户可能按 advice 拆模块 / 改实现）；
//       源码没变 = 同一个失败对象 → key 不变，不重复烧钱。
// 纪律：字符串只在这里拼。runner 的写账 / 读账 / 过滤 / 成功清零都调用 pageFailureKey，
//       绝不允许第二个地方自己拼 'page:' 前缀或另算一遍哈希。
// ---------------------------------------------------------------------------
export const PAGE_FAILURE_KEY_PREFIX = 'page:';

// sourcesContentHash(repoRoot, sources) → 该模块源文件内容的稳定哈希（sha256 前 16 位）。
// 文件名也进哈希：sources 增删 / 改名同样是「前提变了」（内容哈希仍稳定：按文件名排序、逐文件喂字节）。
export function sourcesContentHash(repoRoot, sources) {
  const files = [...new Set((Array.isArray(sources) ? sources : [sources])
    .map(s => String(s ?? '')).filter(Boolean))].sort();
  const hash = createHash('sha256');
  for (const rel of files) {
    hash.update(rel, 'utf8');
    hash.update('\0');
    let body = null;
    if (repoRoot) {
      try { body = readFileSync(join(String(repoRoot), rel)); } catch { body = null; }
    }
    // 读不到也要稳定可复现：用固定标记区分「文件缺失」与「空文件」。
    hash.update(body ?? Buffer.from('\0missing\0', 'utf8'));
    hash.update('\0');
  }
  return hash.digest('hex').slice(0, 16);
}

export function pageFailureKey(moduleId, sourcesHash) {
  const id = String(moduleId ?? '').trim();
  return PAGE_FAILURE_KEY_PREFIX + id + ':' + String(sourcesHash ?? 'unknown');
}

export function normalizeReasonKind(reasonKind) {
  const original = String(reasonKind ?? '').trim();
  const raw = original.toLowerCase();
  if (!raw) return 'unknown';
  if (REASON_KINDS.includes(raw)) return raw;
  if (Object.prototype.hasOwnProperty.call(ALIASES, raw)) return ALIASES[raw];
  // 驼峰 / 下划线写法归一（journalTokenDestroyed → journal-token-destroyed）。
  const kebab = original.replace(/_/g, '-').replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase();
  if (REASON_KINDS.includes(kebab)) return kebab;
  if (Object.prototype.hasOwnProperty.call(ALIASES, kebab)) return ALIASES[kebab];
  return 'unknown';
}

// classifyFailure(reasonKind) → 'structural' | 'transient' | 'self-healing'。
// 纯函数、无 I/O：这是「失败分类不看模型输出」的唯一判据。
export function classifyFailure(reasonKind) {
  const kind = normalizeReasonKind(reasonKind);
  if (STRUCTURAL_KINDS.includes(kind)) return 'structural';
  if (SELF_HEALING_KINDS.includes(kind)) return 'self-healing';
  return 'transient';
}

const ADVICE = Object.freeze({
  timeout: '把单页超时调大（sync write --timeout），或把模块拆小后再试——重试同样会超时。',
  'journal-token-destroyed': '决策史哨兵被破坏：写手只能输出 {{LORE_JOURNAL}} token、不许搬运物化区；按这个口径改 prompt 后人工重试。',
  truncated: '输出被截断：缩小单页篇幅（summary / 30 秒段），或换支持结构化输出的写手。',
  'frontmatter-missing': '输出缺 frontmatter：确认写手按四段契约输出（不写整页），再人工重试。',
  'backend-unavailable': '写手不可用：跑 lore doctor 排查 mcode / dsh，或把 LORE_MCODE_BIN / LORE_DSH_BIN 指向正确的可执行文件。',
  'schema-invalid': '输出不合 schema：优先用 mcode（--output-schema 强约束），或按 schema 收紧 prompt 里的字数上限。',
  'anti-fabrication': '防编造校验没过：补齐 README / description 等材料，或直接用确定性版本（sync finalize 默认零 AI）。',
  'glossary-missing': '术语表缺词：先跑 lore glossary 把它们补上人话，再人工重试这一页。',
  'boundary-change': '写手越界改了 .lore 之外的文件：先回滚那次改动，确认后端只读后再重试。',
  'backend-exit': '写手非零退出：看 stderr 的真实原因（诊断在 .lore/.state/），修好后人工重试。',
  unknown: '原因未知：查 .lore/.state/ 下的诊断与账本，修好后人工重试（人工重试无视退避）。',
});

// failureAdvice(tier, reasonKind) → 一句可执行建议。structural 必非空（规格 §2.1-3）。
export function failureAdvice(tier, reasonKind) {
  const kind = normalizeReasonKind(reasonKind);
  const base = ADVICE[kind] ?? ADVICE.unknown;
  if (tier === 'structural') return base;
  if (tier === 'self-healing') return ADVICE['glossary-missing'];
  return '偶发失败，已安排退避重试；连续失败会停止自动重试并留在这里等人处理。';
}

const stoppedAdvice = (entry) => '连续 ' + entry.failures + ' 次偶发失败，已停止自动重试：' + (ADVICE[entry.reasonKind] ?? ADVICE.unknown);

// ---------------------------------------------------------------------------
// 状态读写：.lore/.state/failures.json（写临时文件再 rename；读坏按空处理并 warn）
// ---------------------------------------------------------------------------
export function failuresPath(store) {
  return join(String(store), '.state', FAILURES_FILE);
}

function emptyState() {
  return { version: FAILURES_VERSION, entries: {} };
}

const defaultWarn = (message) => console.error('lore: ' + message);

// 读：坏 JSON / 结构不对 → 空表 + warn（绝不因为一个坏文件让整轮自动档崩掉）。
export function readFailures(store, { warn = defaultWarn } = {}) {
  const path = failuresPath(store);
  if (!existsSync(path)) return emptyState();
  let text;
  try { text = readFileSync(path, 'utf8'); }
  catch (e) { warn('cannot read failures.json (' + path + '): ' + e.message + ' — 按空处理'); return emptyState(); }
  let parsed;
  try { parsed = JSON.parse(text); }
  catch (e) { warn('failures.json is not valid JSON (' + path + '): ' + e.message + ' — 按空处理'); return emptyState(); }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)
    || !parsed.entries || typeof parsed.entries !== 'object' || Array.isArray(parsed.entries)) {
    warn('failures.json malformed (' + path + '): missing entries object — 按空处理');
    return emptyState();
  }
  const entries = {};
  for (const [key, value] of Object.entries(parsed.entries)) {
    if (!key || !value || typeof value !== 'object' || Array.isArray(value)) continue;
    entries[key] = { ...value };
  }
  return { version: Number.isFinite(parsed.version) ? parsed.version : FAILURES_VERSION, entries };
}

// 原子写：同目录临时文件 + rename（崩溃时要么旧文件、要么新文件，不出现半截 JSON）。
// rename 覆盖已存在文件在 POSIX 与 Windows（MOVEFILE_REPLACE_EXISTING）上都是替换语义。
export function writeFailures(store, state, { warn = defaultWarn } = {}) {
  const path = failuresPath(store);
  const next = { version: FAILURES_VERSION, entries: (state && state.entries) || {} };
  mkdirSync(dirname(path), { recursive: true });
  const tmp = path + '.tmp-' + process.pid + '-' + Date.now();
  try {
    writeFileSync(tmp, JSON.stringify(next, null, 2) + '\n');
    renameSync(tmp, path);
  } catch (e) {
    try { rmSync(tmp, { force: true }); } catch { /* best-effort */ }
    warn('cannot write failures.json (' + path + '): ' + e.message);
    return next;
  }
  return next;
}

// ---------------------------------------------------------------------------
// 判定与记账
// ---------------------------------------------------------------------------
const toDate = (now) => (now instanceof Date ? now : new Date(now ?? Date.now()));
const toIso = (now) => toDate(now).toISOString();

export function failureEntry(state, key) {
  return (state && state.entries && state.entries[String(key)]) || null;
}

// shouldAttempt(record, now)：没有记录 → 可以；automatic:false → 停；now < nextEligibleAt → 退避中。
// 人工重试（{manual:true}）无视退避与停止标记（规格 §2.1-3：保留人工重试）。
export function shouldAttempt(record, now = new Date(), { manual = false } = {}) {
  if (manual) return true;
  if (!record || typeof record !== 'object') return true;
  if (record.automatic === false) return false;
  const next = record.nextEligibleAt ? new Date(record.nextEligibleAt) : null;
  if (next && !Number.isNaN(next.getTime())) return toDate(now).getTime() >= next.getTime();
  return true;
}

// recordFailure(store, key, reasonKind, now, { escalate, manual, message }) → 更新后的条目（并落盘）。
//   · message（可选）：这次的失败明细，截 FAILURE_MESSAGE_LIMIT 字后存进 entry.lastMessage，
//     供 /api/failures 与 GET /api/home/failure 原样带到页面（计划 §7.41）。不传就不写该字段；
//     人工重试没带 message 时沿用上一条明细（失败原因没变，只是又试了一次）。
//   · structural：首次即 automatic:false + advice；
//   · transient：+1h / +6h，第 3 次起 automatic:false + advice；
//   · self-healing：automatic 保持 true、不退避（同轮重跑由调用方负责）；
//     escalate:true（重跑仍失败）= 升级 structural；
//   · manual:true（人工重试失败）：只累加计数与时间，**不放宽也不收紧**既有的自动重试状态。
export function recordFailure(store, key, reasonKind, now = new Date(), { escalate = false, manual = false, message = null, warn = defaultWarn } = {}) {
  const id = String(key ?? '').trim();
  if (!id) throw new Error('lore: recordFailure requires a non-empty key');
  const kind = normalizeReasonKind(reasonKind);
  const tier = escalate ? 'structural' : classifyFailure(kind);
  const state = readFailures(store, { warn });
  const prior = state.entries[id] ?? null;
  const at = toIso(now);
  const failures = (Number.isFinite(prior?.failures) ? prior.failures : 0) + 1;
  const entry = {
    key: id,
    failures,
    firstAt: prior?.firstAt ?? at,
    lastAt: at,
    reasonKind: kind,
    tier,
  };
  if (manual && prior) {
    // 人工重试失败不清零、也不放宽：沿用既有的自动重试状态（停止的仍停止、退避的仍退避）。
    entry.automatic = prior.automatic !== false;
    entry.nextEligibleAt = prior.nextEligibleAt ?? null;
    if (prior.advice) entry.advice = prior.advice;
    if (prior.escalated) entry.escalated = true;
    if (prior.lastMessage) entry.lastMessage = prior.lastMessage;
  } else if (tier === 'structural') {
    entry.automatic = false;
    entry.nextEligibleAt = null;
    entry.advice = failureAdvice('structural', kind);
    if (escalate) entry.escalated = true;
  } else if (tier === 'self-healing') {
    entry.automatic = true;
    entry.nextEligibleAt = null;
    entry.advice = failureAdvice('self-healing', kind);
  } else {
    const delay = TRANSIENT_BACKOFF_MS[Math.min(failures, TRANSIENT_MAX_FAILURES) - 1] ?? TRANSIENT_BACKOFF_MS[TRANSIENT_BACKOFF_MS.length - 1];
    if (failures >= TRANSIENT_MAX_FAILURES) {
      entry.automatic = false;
      entry.nextEligibleAt = null;
      entry.advice = stoppedAdvice(entry);
    } else {
      entry.automatic = true;
      entry.nextEligibleAt = new Date(toDate(now).getTime() + delay).toISOString();
      entry.advice = failureAdvice('transient', kind);
    }
  }
  // 本次的失败明细优先（最近一次尝试说的话才是页面该显示的）；没有就保留上面沿用/缺省的形态。
  const lastMessage = truncateFailureMessage(message);
  if (lastMessage) entry.lastMessage = lastMessage;
  state.entries[id] = entry;
  writeFailures(store, state, { warn });
  return entry;
}

// clearOnSuccess(store, key)：任何一次成功立即清零（规格 §2.1-3）。返回是否真的清了一条。
// 传完整 key（page:<id>:<hash> / home:<hash>）时精确清；传裸模块 id（sync.js 的写成路径仍是
// 页面 id）时把该页的页 key（含历史裸 key 与当前哈希 key）一起清掉——成功即清零，不因 key
// 形态不同而漏清、留下一辈子拦着自动档的旧记录。
export function clearOnSuccess(store, key, { warn = defaultWarn } = {}) {
  const id = String(key ?? '').trim();
  if (!id) return false;
  const state = readFailures(store, { warn });
  const keys = new Set();
  if (state.entries[id]) keys.add(id);
  const bare = !id.startsWith(PAGE_FAILURE_KEY_PREFIX) && !id.startsWith('home:');
  if (bare) {
    const prefix = PAGE_FAILURE_KEY_PREFIX + id + ':';
    for (const existing of Object.keys(state.entries)) if (existing.startsWith(prefix)) keys.add(existing);
  }
  if (!keys.size) return false;
  for (const existing of keys) delete state.entries[existing];
  writeFailures(store, state, { warn });
  return true;
}

// ---------------------------------------------------------------------------
// reasonKind 派生（确定性，只看我们自己的错误形状 / 错误消息，绝不看模型输出）
// ---------------------------------------------------------------------------
// 顺序有意义：越具体的判据越靠前（输出超限也是 killed=true，必须先判，否则被误报成 timeout）。
const MESSAGE_RULES = Object.freeze([
  [/out-of-bound write|out of bound write/i, 'boundary-change'],
  [/(?:^|[^a-z])timeout(?:$|[^a-z])|timed out/i, 'timeout'],
  [/journal token|sentinel destroyed/i, 'journal-token-destroyed'],
  [/truncated|maxBuffer/i, 'truncated'],
  [/frontmatter/i, 'frontmatter-missing'],
  [/anti-fabrication|fabricated/i, 'anti-fabrication'],
  [/output-schema|schema (?:validation|mismatch|violation|error)|segment output failed validation|cannot parse segment output|invalid (?:structured )?output/i, 'schema-invalid'],
  [/-cli-missing|spawn EINVAL|auth:|no enabled writer backend|no available writer backend|unavailable/i, 'backend-unavailable'],
]);

// reasonKindFromMessage(message)：runner 从 sync 的结果里只拿得到消息字符串（sync 的返回形状在
// 下一批同步时才会带上 reasonKind），所以这里按**我们自己代码产出的**固定措辞做确定性归类。
export function reasonKindFromMessage(message) {
  const text = String(message ?? '');
  for (const [re, kind] of MESSAGE_RULES) if (re.test(text)) return kind;
  return 'unknown';
}

// reasonKindFromError(error)：优先用错误自带的 reasonKind（lib/backend.js 的 BackendError 已暴露），
// 其次按错误类型名（write.js 的三类域错误），最后按消息措辞。
export function reasonKindFromError(error) {
  if (!error) return 'unknown';
  if (typeof error.reasonKind === 'string' && error.reasonKind) return normalizeReasonKind(error.reasonKind);
  const name = String(error.name ?? '');
  if (name === 'SegmentValidationError' || name === 'SegmentParseError') return 'schema-invalid';
  if (name === 'BoundaryChangeError') return 'boundary-change';
  if (name === 'BackendError') {
    if (error.unavailable) return 'backend-unavailable';
    return reasonKindFromMessage(error.message);
  }
  return reasonKindFromMessage(error.message ?? error);
}
