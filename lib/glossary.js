// lib/glossary.js —— P3 术语表：候选（确定性）/ 人话（AI，每批 ≤30）/ sourceHash 幂等 / 读写。
//
// 依据：设计规格 §7（glossary.json 结构）、§8（生成管线：lore glossary 每批一次）；实施计划 §4.2 任务 1。
//
// 纪律：
//   · 零依赖，只用 Node 内置模块。
//   · 候选是纯函数（lib/terms.js 的 collectTermCandidates）；本模块只补两件 P1 暂缓的事：
//     ① configKeys 的真实生产者（从 .lore/config.yml 抽键）；② sourceHash 与幂等落盘。
//   · sourceHash = (term, appearsIn 排序, source) 的 sha256：同一来源证据不重写；
//     来源证据变了才重新要一句人话（可解释、可复现）。
//   · 失败不静默：缺 map / 坏 JSON / 后端漏写任何一个词都抛错，绝不写半个术语表。
//   · plain 禁字面令牌：决策史占位令牌 {{LORE_JOURNAL}} 一旦写进人话，08「本页用到的词」就会
//     让决策史闸误判成 unfolded（2026-12-05 真实跑页，5 页全中）。prompt 明确禁止，写入前
//     统一安全改写为不带花括号的「LORE_JOURNAL 令牌」，改写次数由 fillPlain 的 tokenRewrites 报告。
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { parseFrontmatter } from './manifest.js';
import { collectTermCandidates } from './terms.js';
import { readMap } from './write.js';

export const GLOSSARY_VERSION = 1;
// 默认每批 3 个词：真实跑（mcode 0.8.2）里 5 个 / 8 个一批时 structured output 判非法 JSON，
// 2 个一批稳定；3 是「够快又稳」的折中，可用 fillPlain({batchSize}) 或 CLI --max 调整。
// 规格 §7 的「每批 ≤ 30」仍是硬上限（MAX_FILL_BATCH_SIZE），不因降默认值而放宽。
export const DEFAULT_FILL_BATCH_SIZE = 3;
export const MAX_FILL_BATCH_SIZE = 30;

const POSIX = p => String(p).replaceAll('\\', '/');
const isPlainObject = v => v !== null && typeof v === 'object' && !Array.isArray(v);

// 结构化输出的最小形态：顶层就是一个数组，元素只有 term / plain。
// 不再包 {terms:[…]} 一层、也不再锁 additionalProperties——真实跑里模型多写一句解释、
// 多带一个字段或包错形状，mcode 的 --output-schema 就把整次运行判成「不是合法 JSON」
// （5 个、8 个词一批必挂，2 个一批幸存）。收紧到最小形态后，多余字段由本模块的逐条
// 校验丢弃并报告，不让一个多写的字段毁掉一整批。
export const GLOSSARY_SCHEMA = {
  type: 'array',
  items: {
    type: 'object',
    required: ['term', 'plain'],
    properties: {
      term: { type: 'string' },
      plain: { type: 'string' },
    },
  },
};

function sha256(text) {
  return createHash('sha256').update(String(text), 'utf8').digest('hex');
}

// 决策史占位令牌的字面量绝不能进 plain（真实跑页：5 个页面的 08 节把 {{LORE_JOURNAL}} 写进人话，
// 整页扫描的决策史闸把它误判成 unfolded）。写入前安全改写为不带花括号的「LORE_JOURNAL 令牌」，
// 改写次数交给 fillPlain 的 tokenRewrites 报告——绝不静默。
export const JOURNAL_TOKEN_PLAIN = 'LORE_JOURNAL 令牌';
const JOURNAL_TOKEN_LITERAL_RE = /\{\{\s*LORE_JOURNAL\s*\}\}/g;

export function sanitizePlainJournalToken(text) {
  let replaced = 0;
  const plain = String(text ?? '').replace(JOURNAL_TOKEN_LITERAL_RE, () => {
    replaced += 1;
    return JOURNAL_TOKEN_PLAIN;
  });
  return { plain, replaced };
}

// 词源指纹：只由 term / appearsIn（排序）/ source 决定——与页面顺序、调用次数、时钟无关。
export function sourceHashFor({ term, appearsIn = [], source = null } = {}) {
  return sha256(JSON.stringify({
    term: String(term ?? ''),
    appearsIn: [...appearsIn].map(String).sort(),
    source: source ?? null,
  }));
}

function normalizeTermRecord(rec) {
  const rawPlain = rec.plain == null ? null : (typeof rec.plain === 'string' ? rec.plain : String(rec.plain));
  return {
    term: String(rec.term ?? ''),
    // 写入侧最后一道：无论来源是模型新人话还是既有磁盘记录，plain 都不允许带字面占位令牌。
    plain: rawPlain == null ? null : sanitizePlainJournalToken(rawPlain).plain,
    appearsIn: Array.isArray(rec.appearsIn) ? [...rec.appearsIn].map(String).sort() : [],
    source: rec.source == null ? null : String(rec.source),
    sourceHash: rec.sourceHash == null ? null : String(rec.sourceHash),
    metaphor: rec.metaphor == null ? null : String(rec.metaphor),
  };
}

// readGlossary：缺文件 → null（尚未生成）；坏 JSON / 缺 terms → 抛错（不静默当空表）。
export function readGlossary(loreDir) {
  const p = join(loreDir, 'glossary.json');
  if (!existsSync(p)) return null;
  let raw;
  try { raw = JSON.parse(readFileSync(p, 'utf8')); }
  catch (e) { throw new Error('lore: glossary.json is not valid JSON at ' + p + ': ' + e.message); }
  if (!isPlainObject(raw) || !Array.isArray(raw.terms)) {
    throw new Error('lore: glossary.json is malformed at ' + p + ' (missing terms array)');
  }
  return raw;
}

// writeGlossary：稳定排序 + 每词条六字段（规格 §7），UTF-8 / LF。
export function writeGlossary(loreDir, glossary) {
  if (!isPlainObject(glossary) || !Array.isArray(glossary.terms)) {
    throw new Error('lore: writeGlossary requires { terms: [...] }');
  }
  const seen = new Set();
  const terms = glossary.terms.map(normalizeTermRecord).sort((a, b) => (a.term < b.term ? -1 : a.term > b.term ? 1 : 0));
  for (const rec of terms) {
    if (!rec.term) throw new Error('lore: glossary term must not be empty');
    if (seen.has(rec.term)) throw new Error('lore: duplicate glossary term "' + rec.term + '"');
    seen.add(rec.term);
  }
  const out = { version: Number.isInteger(glossary.version) ? glossary.version : GLOSSARY_VERSION };
  if (glossary.metaphor !== undefined) out.metaphor = glossary.metaphor;
  out.terms = terms;
  mkdirSync(loreDir, { recursive: true });
  const p = join(loreDir, 'glossary.json');
  writeFileSync(p, JSON.stringify(out, null, 2) + '\n');
  return p;
}

// config.yml 的键（真实生产者；P1 暂缓项在这里接线）。
// 只抽 mapping key：跳过注释 / 空行 / 序列项（序列项里的 id 不是 config 键的语义层）。
// 嵌套键取其名字本身（code_roots 而不是 axes.component.code_roots）——页面正文里引用的是键名。
export function extractConfigKeys(configText) {
  const out = new Set();
  for (const rawLine of String(configText ?? '').split(/\r?\n/)) {
    const line = rawLine.replace(/\r$/, '');
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#') || /^-/.test(trimmed)) continue;
    const m = trimmed.match(/^([A-Za-z_][A-Za-z0-9_-]*):(?:\s|$)/);
    if (m) out.add(m[1]);
  }
  return [...out].sort();
}

// 候选页面：wiki 下所有 .md（跳过隐藏项与 HOME/INDEX）；页面身份 = frontmatter.module，旧页回退到相对路径。
export function listGlossaryPages(loreDir) {
  const wikiDir = join(loreDir, 'wiki');
  const out = [];
  const walk = (dir) => {
    let entries = [];
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (e.name.startsWith('.')) continue;
      const abs = join(dir, e.name);
      if (e.isDirectory()) { walk(abs); continue; }
      if (!e.isFile() || !e.name.endsWith('.md')) continue;
      const rel = POSIX(relative(wikiDir, abs));
      if (rel === 'HOME.md' || rel === 'INDEX.md') continue;
      let text = '';
      try { text = readFileSync(abs, 'utf8'); } catch { continue; }
      const { data } = parseFrontmatter(text);
      const id = (typeof data.module === 'string' && data.module.trim()) ? data.module.trim() : rel.replace(/\.md$/, '');
      out.push({ id, rel, text });
    }
  };
  walk(wikiDir);
  return out.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

// collectCandidates({ loreDir, map?, pages?, configText? })
// → [{ term, appearsIn, source, sourceHash }]，确定性排序（term）。
export function collectCandidates({ loreDir = null, map = null, pages = null, configText = null } = {}) {
  if (!loreDir && !map) throw new Error('collectCandidates requires loreDir or map');
  const resolvedMap = map ?? readMap(loreDir);
  const resolvedPages = pages ?? (loreDir ? listGlossaryPages(loreDir) : []);
  let cfg = configText;
  if (cfg === null) {
    if (loreDir) {
      const p = join(loreDir, 'config.yml');
      cfg = existsSync(p) ? readFileSync(p, 'utf8') : '';
    } else {
      cfg = '';
    }
  }
  return collectTermCandidates({
    map: resolvedMap,
    pages: resolvedPages.map(p => ({ id: p.id, text: p.text })),
    configKeys: extractConfigKeys(cfg),
  }).map(c => ({ ...c, sourceHash: sourceHashFor(c) }));
}

// strict=true 是单批失败后的重试措辞：把「只输出 JSON」说到最死。
function glossaryPrompt(batch, { strict = false } = {}) {
  const lines = [
    '你是 lore 的术语表写手。给下面每个术语写一句中文人话（一条最小解释）。',
    '',
    '输出格式（硬性）：只输出一个 JSON 数组，元素只有 term 和 plain 两个字段，例如：',
    '[{"term":"原词","plain":"一句人话"}]',
    '不要输出任何解释文字、前缀句、Markdown 代码围栏，也不要包成 {"terms":…} 对象。',
    'term 原样返回，不得遗漏、不得新增；plain 说清它「是什么 / 做什么」，尽量不超过 40 字，'
      + '并且必须是单行（字符串里不要出现换行符）。',
    'plain 里绝对不能出现字面量 {{LORE_JOURNAL}}——那是页面决策史的内部占位令牌，不是给读者看的词；'
      + '确实要提到它时写成「LORE_JOURNAL 令牌」（不要带花括号），否则页面会被误判成「哨兵未折叠」。',
  ];
  if (strict) {
    lines.push('上一次的输出不是合法 JSON。这次数组之外一个字都不要有：'
      + '第一个字符必须是 [，最后一个字符必须是 ]，元素之间用逗号分隔，不要注释、不要省略号。');
  }
  lines.push('', '术语（来源页面只是上下文，不要复述）：');
  for (const t of batch) {
    lines.push('- ' + t.term + (t.appearsIn?.length ? '（出现在 ' + t.appearsIn.join('、') + '）' : ''));
  }
  return lines.join('\n');
}

const FENCE = String.fromCharCode(96).repeat(3);
const FENCE_RE = new RegExp('^' + FENCE + '(?:json)?\\s*\n([\\s\\S]*?)\n' + FENCE + '\\s*$', 'i');

function stripFences(text) {
  const t = String(text ?? '').trim();
  const m = t.match(FENCE_RE);
  return m ? m[1].trim() : t;
}

// 容忍模型在 JSON 前后多写解释：依次尝试「原文 / 去围栏 / 首个 [..最后 ] / 首个 {..最后 }」。
// 数组切片优先于对象切片——顶层就是数组时，从 [ 到 ] 切出来仍能解析；反过来不行。
function tryJson(text) {
  const candidates = [text];
  const fenced = stripFences(text);
  if (fenced !== text) candidates.push(fenced);
  const arrFirst = text.indexOf('[');
  const arrLast = text.lastIndexOf(']');
  if (arrFirst >= 0 && arrLast > arrFirst) candidates.push(text.slice(arrFirst, arrLast + 1));
  const objFirst = text.indexOf('{');
  const objLast = text.lastIndexOf('}');
  if (objFirst >= 0 && objLast > objFirst) candidates.push(text.slice(objFirst, objLast + 1));
  for (const c of candidates) {
    try { return JSON.parse(c); } catch { /* try next */ }
  }
  return null;
}

// 接受三种等价形状：{terms:[{term,plain}]} / {plain:{term:plain}} / [{term,plain}]。
export function parsePlainOutput(text) {
  const json = tryJson(stripFences(text));
  const out = new Map();
  if (Array.isArray(json)) {
    for (const rec of json) if (isPlainObject(rec) && typeof rec.term === 'string') out.set(rec.term, rec.plain);
    return out;
  }
  if (!isPlainObject(json)) {
    const snippet = String(text ?? '').trim().slice(0, 120);
    throw new Error('lore: glossary backend returned no parseable JSON: ' + JSON.stringify(snippet));
  }
  if (Array.isArray(json.terms)) {
    for (const rec of json.terms) if (isPlainObject(rec) && typeof rec.term === 'string') out.set(rec.term, rec.plain);
    return out;
  }
  if (isPlainObject(json.plain)) {
    for (const [term, plain] of Object.entries(json.plain)) out.set(term, plain);
    return out;
  }
  throw new Error('lore: glossary backend output has neither terms[] nor plain{}');
}

// 一次模型调用：只负责「拿到 JSON 并解析成 Map」。形状/字段校验在 validateBatchOutput。
async function askModel({ batch, backend, repoRoot = null, strict = false }) {
  if (!backend) throw new Error('lore: fillPlain requires a writer backend');
  const prompt = glossaryPrompt(batch, { strict });
  let result;
  if (typeof backend.explainTerms === 'function') {
    result = await backend.explainTerms({ terms: batch, prompt, schema: GLOSSARY_SCHEMA });
  } else if (typeof backend.rewriteSegments === 'function') {
    // dsh / mcode 的既有文本出口：同一份 schema 校验，口径不漂（规格 §8.1）。
    result = await backend.rewriteSegments({ page: { id: 'glossary' }, repoRoot, prompt, schema: GLOSSARY_SCHEMA });
  } else {
    throw new Error('lore: backend cannot explain terms (need explainTerms() or rewriteSegments())');
  }
  const text = typeof result === 'string' ? result : String(result?.text ?? '');
  return parsePlainOutput(text);
}

// 写入前逐条校验（不静默丢弃）：缺 plain / plain 非字符串 / plain 为空 / term 不在候选里
// 各自记一条 dropped，由 fillPlain 汇总、CLI 列出来。
// plain 里的决策史占位令牌不丢弃，而是安全改写为「LORE_JOURNAL 令牌」并记入 tokenRewrites
// （词条仍然可用；改写次数必须能被报告，绝不静默）。
function validateBatchOutput(got, batch) {
  const requested = new Set(batch.map(t => t.term));
  const plains = new Map();
  const dropped = [];
  const tokenRewrites = [];
  for (const t of batch) {
    if (!got.has(t.term)) { dropped.push({ term: t.term, reason: '缺 plain' }); continue; }
    const plain = got.get(t.term);
    if (typeof plain !== 'string') { dropped.push({ term: t.term, reason: 'plain 不是字符串' }); continue; }
    if (plain.trim() === '') { dropped.push({ term: t.term, reason: 'plain 为空' }); continue; }
    const safe = sanitizePlainJournalToken(plain.trim());
    if (safe.replaced > 0) {
      tokenRewrites.push({ term: t.term, count: safe.replaced, from: '{{LORE_JOURNAL}}', to: JOURNAL_TOKEN_PLAIN });
    }
    plains.set(t.term, safe.plain);
  }
  for (const term of got.keys()) if (!requested.has(term)) dropped.push({ term, reason: 'term 不在候选里' });
  return { plains, dropped, tokenRewrites };
}

// 单批：先按正常措辞调一次；失败（非法 JSON / 一个可用条目都没有）就换更严格的
// 「只输出 JSON」措辞重试一次。两次都失败 → 返回 ok:false，由 fillPlain 跳过该批并报告。
async function requestPlain({ batch, backend, repoRoot = null }) {
  let firstError = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    const strict = attempt === 1;
    try {
      const got = await askModel({ batch, backend, repoRoot, strict });
      const checked = validateBatchOutput(got, batch);
      if (checked.plains.size === 0) throw new Error('output has no usable term/plain entry');
      return { ok: true, ...checked, retried: strict, attempts: attempt + 1 };
    } catch (e) {
      if (!firstError) firstError = e;
      if (!strict) continue;
      return {
        ok: false,
        error: firstError.message + '；重试仍失败：' + e.message,
        retried: false,
        attempts: 2,
        plains: new Map(),
        dropped: [],
        tokenRewrites: [],
      };
    }
  }
}

// fillPlain({terms, backend, glossary?, batchSize=3, repoRoot})
// 返回 {
//   glossary, written, skipped, batches, requests, batchSizes,
//   retriedBatches, failedBatches, dropped, skippedTerms, pending,
//   tokenRewrites,   // plain 里的决策史占位令牌被安全改写的词：{ term, count, from, to }[]
// }。
// 纪律：
//   · sourceHash 未变且已有非空 plain 的词不发请求；
//   · 每批默认 3 个（DEFAULT_FILL_BATCH_SIZE），硬上限 30（MAX_FILL_BATCH_SIZE，规格 §7）；
//   · 单批非法 JSON 自动重试一次（更严格的「只输出 JSON」措辞）；两次都坏 → 跳过该批；
//   · 写入前逐条校验：缺 plain / 空 plain / term 不在候选里 → 丢弃并计数；
//   · 一个可用 plain 都拿不到的新词不写进 glossary.json（不制造「有词无解释」的条目），
//     全部列进 skippedTerms 由调用方报告——绝不静默。
export async function fillPlain({
  terms = [], backend = null, glossary = null, batchSize = DEFAULT_FILL_BATCH_SIZE, repoRoot = null,
} = {}) {
  if (!Array.isArray(terms)) throw new Error('lore: fillPlain requires terms[]');
  if (!backend) throw new Error('lore: fillPlain requires a writer backend');
  if (glossary !== null && (!isPlainObject(glossary) || !Array.isArray(glossary.terms))) {
    throw new Error('lore: fillPlain glossary must be { terms: [...] } or null');
  }
  const asked = Number.isFinite(batchSize) ? Math.floor(batchSize) : DEFAULT_FILL_BATCH_SIZE;
  const size = Math.min(MAX_FILL_BATCH_SIZE, Math.max(1, asked));
  // 原文留存：既有记录若已被写脏（plain 带字面令牌），normalizeTermRecord 会安全改写，
  // 这里保留原文以便把「改写了哪些词、几处」计入 tokenRewrites（不静默）。
  const existingRawPlain = new Map((glossary?.terms ?? []).map(t => [String(t.term), typeof t.plain === 'string' ? t.plain : null]));
  const existing = new Map((glossary?.terms ?? []).map(t => [String(t.term), normalizeTermRecord(t)]));
  const candidates = terms.map(t => ({
    ...normalizeTermRecord(t),
    sourceHash: t.sourceHash ?? sourceHashFor(t),
  })).sort((a, b) => (a.term < b.term ? -1 : a.term > b.term ? 1 : 0));

  const pending = [];
  let skipped = 0;
  for (const c of candidates) {
    if (!c.term) throw new Error('lore: fillPlain candidate term must not be empty');
    const prior = existing.get(c.term);
    if (prior && prior.sourceHash === c.sourceHash && typeof prior.plain === 'string' && prior.plain.trim() !== '') { skipped++; continue; }
    pending.push(c);
  }

  const plains = new Map();
  const batchSizes = [];
  const retriedBatches = [];
  const failedBatches = [];
  const dropped = [];
  const tokenRewrites = [];
  let requests = 0;
  for (let i = 0; i < pending.length; i += size) {
    const batch = pending.slice(i, i + size);
    batchSizes.push(batch.length);
    const got = await requestPlain({ batch, backend, repoRoot });
    requests += got.attempts ?? 1;
    if (!got.ok) {
      // 整批失败单独记账（不混进逐条校验的 dropped）：CLI 要按「批次」和「条目」分开报。
      failedBatches.push({ terms: batch.map(t => t.term), error: got.error });
      continue;
    }
    if (got.retried) retriedBatches.push(batch.length);
    for (const [term, plain] of got.plains) plains.set(term, plain);
    for (const d of got.dropped) dropped.push(d);
    for (const rw of got.tokenRewrites ?? []) tokenRewrites.push(rw);
  }

  const byTerm = new Map();
  for (const rec of existing.values()) byTerm.set(rec.term, rec);
  const skippedTerms = [];
  for (const c of candidates) {
    const prior = existing.get(c.term);
    if (plains.has(c.term)) {
      byTerm.set(c.term, {
        term: c.term,
        plain: plains.get(c.term),
        appearsIn: c.appearsIn.length ? c.appearsIn : (prior?.appearsIn ?? []),
        source: c.source ?? prior?.source ?? null,
        sourceHash: c.sourceHash,
        metaphor: prior?.metaphor ?? c.metaphor ?? null,
      });
      continue;
    }
    if (prior && typeof prior.plain === 'string' && prior.plain.trim() !== '') {
      // 本次没拿到新人话、但旧记录有可用 plain：原样保留（连旧 sourceHash 一起）——
      // 不把旧解释伪装成「已按新来源更新」，下次仍会因 sourceHash 不匹配而重试。
      continue;
    }
    // 新词（或旧记录本身就没有人话）一个可用 plain 都没有 → 不写入，列进 skippedTerms 报告。
    byTerm.delete(c.term);
    skippedTerms.push(c.term);
  }

  const out = { version: GLOSSARY_VERSION };
  if (glossary?.metaphor !== undefined) out.metaphor = glossary.metaphor;
  out.terms = [...byTerm.values()].sort((a, b) => (a.term < b.term ? -1 : a.term > b.term ? 1 : 0));

  // 既有 glossary.json 里已被写脏的记录：本轮即使因 sourceHash 未变被跳过，写盘时也会被
  // normalizeTermRecord 安全改写——同样计数，让「改写了几处」在报告里可见。
  for (const rec of out.terms) {
    if (plains.has(rec.term)) continue;              // 本轮新人话已在 validateBatchOutput 计数
    const raw = existingRawPlain.get(rec.term);
    if (typeof raw !== 'string') continue;
    const safe = sanitizePlainJournalToken(raw);
    if (safe.replaced > 0) {
      tokenRewrites.push({ term: rec.term, count: safe.replaced, from: '{{LORE_JOURNAL}}', to: JOURNAL_TOKEN_PLAIN });
    }
  }
  tokenRewrites.sort((a, b) => (a.term < b.term ? -1 : a.term > b.term ? 1 : 0));

  return {
    glossary: out,
    written: pending.filter(t => plains.has(t.term)).length,
    skipped,
    batches: batchSizes.length,
    requests,
    batchSizes,
    retriedBatches,
    failedBatches,
    dropped,
    skippedTerms,
    pending: pending.length,
    tokenRewrites,
  };
}
