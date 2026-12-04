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
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { parseFrontmatter } from './manifest.js';
import { collectTermCandidates } from './terms.js';
import { readMap } from './write.js';

export const GLOSSARY_VERSION = 1;
export const FILL_PLAIN_BATCH_SIZE = 30;

const POSIX = p => String(p).replaceAll('\\', '/');
const isPlainObject = v => v !== null && typeof v === 'object' && !Array.isArray(v);

export const GLOSSARY_SCHEMA = {
  type: 'object',
  required: ['terms'],
  additionalProperties: false,
  properties: {
    terms: {
      type: 'array',
      items: {
        type: 'object',
        required: ['term', 'plain'],
        additionalProperties: false,
        properties: { term: { type: 'string' }, plain: { type: 'string' } },
      },
    },
  },
};

function sha256(text) {
  return createHash('sha256').update(String(text), 'utf8').digest('hex');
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
  return {
    term: String(rec.term ?? ''),
    plain: typeof rec.plain === 'string' ? rec.plain : (rec.plain == null ? null : String(rec.plain)),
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

function glossaryPrompt(batch) {
  const lines = [
    '你是 lore 的术语表写手。只给下面每个术语写一句人话（一条最小解释），不写页面、不写 frontmatter。',
    '要求：',
    '- 每个术语一条，按 term 原样返回；不得遗漏、不得新增。',
    '- plain 是一句中文人话，尽量 ≤40 字；说清它「是什么 / 做什么」，不要用别的黑话解释黑话。',
    '- 只输出 JSON：{"terms":[{"term":"…","plain":"…"}]}',
    '',
    '术语（来源页面只是上下文，不要复述）：',
  ];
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

function tryJson(text) {
  const candidates = [text];
  const first = text.indexOf('{');
  const last = text.lastIndexOf('}');
  if (first >= 0 && last > first) candidates.push(text.slice(first, last + 1));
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
  if (!isPlainObject(json)) throw new Error('lore: glossary backend returned no JSON object');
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

async function requestPlain({ batch, backend, repoRoot = null }) {
  if (!backend) throw new Error('lore: fillPlain requires a writer backend');
  const prompt = glossaryPrompt(batch);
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
  const got = parsePlainOutput(text);
  const requested = new Set(batch.map(t => t.term));
  const errors = [];
  for (const term of requested) {
    if (!got.has(term)) { errors.push('missing plain for "' + term + '"'); continue; }
    const plain = got.get(term);
    if (typeof plain !== 'string' || plain.trim() === '') errors.push('empty plain for "' + term + '"');
  }
  for (const term of got.keys()) if (!requested.has(term)) errors.push('unexpected term "' + term + '"');
  if (errors.length) throw new Error('lore: glossary fillPlain failed: ' + errors.join('; '));
  return got;
}

// fillPlain({terms, backend, glossary?, batchSize=30})
// 返回 { glossary, written, skipped, batches, requests, batchSizes }。
// sourceHash 未变且已有非空 plain 的词不发请求；每批最多 30 个词，一批一次调用。
export async function fillPlain({
  terms = [], backend = null, glossary = null, batchSize = FILL_PLAIN_BATCH_SIZE, repoRoot = null,
} = {}) {
  if (!Array.isArray(terms)) throw new Error('lore: fillPlain requires terms[]');
  if (!backend) throw new Error('lore: fillPlain requires a writer backend');
  if (glossary !== null && (!isPlainObject(glossary) || !Array.isArray(glossary.terms))) {
    throw new Error('lore: fillPlain glossary must be { terms: [...] } or null');
  }
  const size = Math.min(FILL_PLAIN_BATCH_SIZE, Math.max(1, Number.isFinite(batchSize) ? Math.floor(batchSize) : FILL_PLAIN_BATCH_SIZE));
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
  for (let i = 0; i < pending.length; i += size) {
    const batch = pending.slice(i, i + size);
    batchSizes.push(batch.length);
    const got = await requestPlain({ batch, backend, repoRoot });
    for (const t of batch) plains.set(t.term, String(got.get(t.term)).trim());
  }

  const byTerm = new Map();
  for (const rec of existing.values()) byTerm.set(rec.term, rec);
  for (const c of candidates) {
    const prior = existing.get(c.term);
    byTerm.set(c.term, {
      term: c.term,
      plain: plains.has(c.term) ? plains.get(c.term) : (prior?.plain ?? null),
      appearsIn: c.appearsIn.length ? c.appearsIn : (prior?.appearsIn ?? []),
      source: c.source ?? prior?.source ?? null,
      sourceHash: c.sourceHash,
      metaphor: prior?.metaphor ?? c.metaphor ?? null,
    });
  }

  const out = { version: GLOSSARY_VERSION };
  if (glossary?.metaphor !== undefined) out.metaphor = glossary.metaphor;
  out.terms = [...byTerm.values()].sort((a, b) => (a.term < b.term ? -1 : a.term > b.term ? 1 : 0));
  return {
    glossary: out,
    written: pending.length,
    skipped,
    batches: batchSizes.length,
    requests: batchSizes.length,
    batchSizes,
  };
}
