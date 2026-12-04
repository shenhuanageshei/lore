// lib/write.js —— P2 写页：四段输出契约（单一真源）+ prompt 生成 + 文本兜底解析 + fail-closed 校验
// + 越界闸（调用前后指纹比对）+ 中间产物（.lore/.state/write/<page>.json）。
//
// 依据：设计规格 §8（生成管线与四段契约）§8.1–§8.5；实施计划 §3.2 任务 1。
// 纪律：
//   · 零依赖，只用 Node 内置模块。
//   · SEGMENT_SCHEMA 是唯一真源：prompt 的字段说明由它生成，不手写（计划 §7 风险 2）。
//   · 失败不静默：解析失败 / 校验失败 / 越界 / 模型被替换全部可见。
//   · 写页只在 .lore 内落中间产物；AI 后端被 --permission off 放行，所以越界靠跑前跑后指纹侦探（§8.3）。
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import {
  existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync,
} from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { parseConfigCodeRoots } from './config.js';

// ---------------------------------------------------------------------------
// 四段输出契约 —— 设计规格 §8.1 的 JSON 原样。任何消费者都从这里取，不另写一份。
// ---------------------------------------------------------------------------
export const SEGMENT_SCHEMA = {
  type: 'object',
  required: ['summary', 'analogy', 'thirtySeconds', 'pitfalls'],
  additionalProperties: false,
  properties: {
    summary: { type: 'string', maxLength: 40 },
    analogy: {
      type: 'object',
      required: ['metaphor', 'breaksAt'],
      additionalProperties: false,
      properties: { metaphor: { type: 'string' }, breaksAt: { type: 'string' } },
    },
    thirtySeconds: { type: 'string', maxLength: 300 },
    pitfalls: { type: 'array', items: { type: 'string', pattern: '@ \\S+$' } },
  },
};

export const DEFAULT_MAX_SOURCE_BYTES = 512 * 1024;

export class BoundaryChangeError extends Error {
  constructor(message, { changes = [] } = {}) {
    super(message);
    this.name = 'BoundaryChangeError';
    this.changes = changes;
  }
}

export class SegmentValidationError extends Error {
  constructor(errors) {
    super('lore: segment output failed validation: ' + errors.join('; '));
    this.name = 'SegmentValidationError';
    this.errors = [...errors];
  }
}

export class SegmentParseError extends Error {
  constructor(message) {
    super('lore: cannot parse segment output: ' + message);
    this.name = 'SegmentParseError';
  }
}

// ---------------------------------------------------------------------------
// 小工具
// ---------------------------------------------------------------------------
const POSIX = p => String(p).replaceAll('\\', '/');
const isPlainObject = v => Boolean(v) && typeof v === 'object' && !Array.isArray(v);

// 「字」按 Unicode 码点计（中文页面的 40 字上限按码点才符合直觉；surrogate pair 不被算成 2）。
export function charLength(s) {
  return [...String(s)].length;
}

export function sha256Hex(text) {
  return createHash('sha256').update(String(text), 'utf8').digest('hex');
}

function readJsonFile(path) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

function readMaybeJson(path) {
  if (!existsSync(path)) return null;
  return readJsonFile(path);
}

export function readMap(loreDir) {
  const p = join(loreDir, 'map.json');
  if (!existsSync(p)) throw new Error('lore: map.json missing at ' + p + ' — run "lore map" first');
  const map = readJsonFile(p);
  if (!isPlainObject(map) || !Array.isArray(map.modules)) {
    throw new Error('lore: map.json is malformed at ' + p + ' (missing modules array)');
  }
  return map;
}

export function readGlossary(loreDir) {
  const glossary = readMaybeJson(join(loreDir, 'glossary.json'));
  if (glossary === null) return null;
  if (!isPlainObject(glossary) || !Array.isArray(glossary.terms)) {
    throw new Error('lore: glossary.json is malformed (missing terms array)');
  }
  return glossary;
}

export function findModule(map, pageId) {
  const id = String(pageId);
  const modules = (map && map.modules) || [];
  return modules.find(m => m && (m.id === id || (Array.isArray(m.sources) && m.sources.includes(id)))) ?? null;
}

// 页面用到的术语：术语表条目明确把本页（模块 id）列进 appearsIn 才算。
// 不做模糊匹配——页码/文件名相似不代表这个词真的用在本页。
export function termsForPage(glossary, pageId) {
  if (!glossary || !Array.isArray(glossary.terms)) return [];
  const id = String(pageId);
  return glossary.terms
    .filter(t => t && typeof t.term === 'string' && Array.isArray(t.appearsIn) && t.appearsIn.includes(id))
    .slice()
    .sort((a, b) => (a.term < b.term ? -1 : a.term > b.term ? 1 : 0));
}

function termsFingerprint(glossary, pageId) {
  if (!glossary) return null;
  return {
    metaphor: glossary.metaphor ?? null,
    terms: termsForPage(glossary, pageId).map(t => [t.term, t.sourceHash ?? sha256Hex(t.plain ?? '')]),
  };
}

export function mapFingerprint(map, module) {
  const id = module.id;
  const tourStep = (map.tour ?? []).find(t => t && t.module === id)?.step ?? null;
  return {
    module: id,
    layer: module.layer ?? null,
    layerName: module.layerName ?? null,
    tour_step: tourStep,
    sources: [...(module.sources ?? [id])].sort(),
    upstream: [...(module.upstream ?? [])].sort(),
    downstream: [...(module.downstream ?? [])].sort(),
  };
}

function sameJson(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

export function mapChanged(artifact, map, module) {
  return !sameJson(artifact?.map ?? null, mapFingerprint(map, module));
}

export function glossaryChanged(artifact, glossary, pageId) {
  const want = termsFingerprint(glossary, pageId);
  return !sameJson(artifact?.glossary ?? null, want);
}

// ---------------------------------------------------------------------------
// prompt（由 SEGMENT_SCHEMA 生成字段说明）
// ---------------------------------------------------------------------------
function describeProperty(name, spec) {
  const type = spec.type === 'array' ? 'string[]' : spec.type;
  const bits = [type];
  if (spec.maxLength) bits.push('最长 ' + spec.maxLength + ' 字');
  const pattern = spec.pattern ?? spec.items?.pattern;
  if (pattern) bits.push('每条必须以「符号 @ 文件」结尾（正则 ' + pattern + '）');
  return '- ' + name + '：' + bits.join('，');
}

export function describeSchema(schema) {
  const required = new Set(schema.required ?? []);
  const lines = [];
  for (const [name, spec] of Object.entries(schema.properties ?? {})) {
    lines.push(describeProperty(name, spec) + (required.has(name) ? '（必填）' : ''));
    if (spec.type === 'object' && spec.properties) {
      const subRequired = new Set(spec.required ?? []);
      for (const [sub, subSpec] of Object.entries(spec.properties)) {
        lines.push('  - ' + sub + '：' + subSpec.type + (subRequired.has(sub) ? '（必填）' : ''));
      }
      if (spec.additionalProperties === false) lines.push('  - 不得出现其他字段');
    }
  }
  if (schema.additionalProperties === false) lines.push('- 顶层不得出现上述以外的字段');
  return lines;
}

export function buildPrompt({ page = {}, map, glossary = null, previous = null } = {}, { format = 'json' } = {}) {
  const pageId = String(page.module ?? page.id ?? '');
  const module = findModule(map, pageId) ?? null;
  const layer = module?.layerName ?? '未知层';
  const tour = (map?.tour ?? []).find(t => t && t.module === pageId) ?? null;
  const terms = termsForPage(glossary, pageId);
  const tick = "`";
  const code = s => tick + s + tick;
  const lines = [];

  lines.push('你是 lore 的页面写手。你只写四段人话，不写页面骨架，也不写 frontmatter。');
  lines.push('');
  lines.push('## 框架切片');
  lines.push('- 模块：' + code(pageId));
  lines.push('- 层：' + layer + (module ? '（第 ' + (Number(module.layer ?? 0) + 1) + ' 层）' : ''));
  lines.push('- 路线：' + (tour ? '第 ' + tour.step + ' 步（' + tour.why + '）' : '不在路线里'));
  lines.push('- 它用谁（downstream）：' + ((module?.downstream ?? []).length ? module.downstream.map(code).join('、') : '无'));
  lines.push('- 谁用它（upstream）：' + ((module?.upstream ?? []).length ? module.upstream.map(code).join('、') : '无'));
  if (page.sources?.length) lines.push('- 本页源文件：' + page.sources.map(code).join('、'));
  if (glossary?.metaphor) lines.push('- 仓库级比喻（必须一致）：' + glossary.metaphor);
  if (terms.length) {
    lines.push('- 允许使用的术语表条目（用词以这里的人话为准）：');
    for (const t of terms) lines.push('  - ' + code(t.term) + '：' + (t.plain ?? ''));
  } else {
    lines.push('- 术语表：本页没有登记在册的术语；不认识的词要么别用，要么就地用一句人话解释。');
  }
  if (page.attachedFiles?.length) lines.push('- 已附源码（--file）：' + page.attachedFiles.map(code).join('、'));
  if (page.omittedFiles?.length) {
    lines.push('- 本模块 ' + page.omittedFiles.length + ' 个文件未附（超出单次附加上限）：' + page.omittedFiles.map(code).join('、'));
  }
  if (previous?.pitfalls?.length) {
    lines.push('');
    lines.push('## 上一版坑清单（增删而不是重写）');
    for (const p of previous.pitfalls) lines.push('- ' + p);
  }
  const instruction = String(page.instruction ?? '').trim();
  if (instruction) {
    lines.push('');
    lines.push('## 用户对本页的额外要求（在满足输出契约的前提下执行）');
    lines.push(instruction);
  }

  lines.push('');
  lines.push('## 输出契约（单一真源：SEGMENT_SCHEMA）');
  lines.push(...describeSchema(SEGMENT_SCHEMA));
  if (format === 'blocks') {
    lines.push('');
    lines.push('按下面这种纯文本块输出（不要 JSON、不要 markdown 围栏、不要解释）：');
    lines.push('=== summary');
    lines.push('（一句话，≤40 字）');
    lines.push('=== analogy');
    lines.push('metaphor: （把本模块比成什么）');
    lines.push('breaksAt: （这个比方在哪里不成立）');
    lines.push('=== thirtySeconds');
    lines.push('（30 秒能读懂的解释，≤300 字）');
    lines.push('=== pitfalls');
    lines.push('- （每条以「符号 @ 文件」结尾）');
  } else {
    lines.push('');
    lines.push('只输出一个 JSON 对象，不要解释、不要 markdown 围栏。');
  }
  lines.push('');
  lines.push('绝不调用任何写盘工具；答案只走 stdout。');
  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// 校验（fail-closed）
// ---------------------------------------------------------------------------
export function validateSegments(obj) {
  const errors = [];
  if (!isPlainObject(obj)) {
    return { ok: false, errors: ['root must be an object'] };
  }
  const allowed = new Set(Object.keys(SEGMENT_SCHEMA.properties));
  for (const key of Object.keys(obj)) if (!allowed.has(key)) errors.push('unexpected field "' + key + '"');
  for (const key of SEGMENT_SCHEMA.required) {
    if (!(key in obj)) errors.push('missing required field "' + key + '"');
  }

  if ('summary' in obj) {
    if (typeof obj.summary !== 'string') errors.push('summary must be a string');
    else {
      if (obj.summary.trim() === '') errors.push('summary must not be empty');
      if (charLength(obj.summary) > SEGMENT_SCHEMA.properties.summary.maxLength) {
        errors.push('summary is ' + charLength(obj.summary) + ' chars (max ' + SEGMENT_SCHEMA.properties.summary.maxLength + ')');
      }
    }
  }

  if ('analogy' in obj) {
    const a = obj.analogy;
    if (!isPlainObject(a)) errors.push('analogy must be an object');
    else {
      for (const key of Object.keys(a)) if (!['metaphor', 'breaksAt'].includes(key)) errors.push('unexpected field "analogy.' + key + '"');
      for (const key of ['metaphor', 'breaksAt']) {
        if (!(key in a)) errors.push('missing required field "analogy.' + key + '"');
        else if (typeof a[key] !== 'string') errors.push('analogy.' + key + ' must be a string');
        else if (a[key].trim() === '') errors.push('analogy.' + key + ' must not be empty');
      }
    }
  }

  if ('thirtySeconds' in obj) {
    if (typeof obj.thirtySeconds !== 'string') errors.push('thirtySeconds must be a string');
    else {
      if (obj.thirtySeconds.trim() === '') errors.push('thirtySeconds must not be empty');
      if (charLength(obj.thirtySeconds) > SEGMENT_SCHEMA.properties.thirtySeconds.maxLength) {
        errors.push('thirtySeconds is ' + charLength(obj.thirtySeconds) + ' chars (max ' + SEGMENT_SCHEMA.properties.thirtySeconds.maxLength + ')');
      }
    }
  }

  if ('pitfalls' in obj) {
    if (!Array.isArray(obj.pitfalls)) errors.push('pitfalls must be an array');
    else {
      obj.pitfalls.forEach((p, i) => {
        if (typeof p !== 'string') { errors.push('pitfalls[' + i + '] must be a string'); return; }
        if (p.trim() === '') errors.push('pitfalls[' + i + '] must not be empty');
        else if (!/@ \S+$/.test(p)) errors.push('pitfalls[' + i + '] must end with "@ <file>"');
      });
    }
  }

  if (errors.length) return { ok: false, errors };
  return {
    ok: true,
    errors: [],
    value: {
      summary: obj.summary,
      analogy: { metaphor: obj.analogy.metaphor, breaksAt: obj.analogy.breaksAt },
      thirtySeconds: obj.thirtySeconds,
      pitfalls: [...obj.pitfalls],
    },
  };
}

// ---------------------------------------------------------------------------
// 文本兜底解析（dsh 没有 --output-schema）
// ---------------------------------------------------------------------------
const FENCE = String.fromCharCode(96).repeat(3);
const FENCE_RE = new RegExp('^' + FENCE + '(?:json)?\\s*\\n([\\s\\S]*?)\\n' + FENCE + '\\s*$', 'i');

function stripFences(text) {
  const t = String(text).trim();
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

function parseBlocks(text) {
  const lines = String(text).replace(/\r\n?/g, '\n').split('\n');
  const blocks = new Map();
  let current = null;
  for (const raw of lines) {
    const m = raw.match(/^===\s*([A-Za-z][\w-]*)\s*$/);
    if (m) { current = m[1]; blocks.set(current, []); continue; }
    if (current) blocks.get(current).push(raw);
  }
  if (!blocks.size) return null;
  const readText = name => (blocks.get(name) ?? []).join('\n').trim();
  const analogyRaw = readText('analogy');
  const analogy = {};
  for (const line of analogyRaw.split('\n')) {
    const m = line.match(/^(metaphor|breaksAt)\s*:\s*(.*)$/);
    if (m) analogy[m[1]] = m[2].trim();
  }
  const pitfalls = (blocks.get('pitfalls') ?? [])
    .map(l => l.replace(/^\s*[-*]\s+/, '').trim())
    .filter(Boolean);
  return {
    summary: readText('summary'),
    analogy,
    thirtySeconds: readText('thirtySeconds'),
    pitfalls,
  };
}

export function parseSegments(text) {
  const raw = String(text ?? '');
  if (!raw.trim()) throw new SegmentParseError('empty output');
  const cleaned = stripFences(raw);
  const json = tryJson(cleaned);
  if (json !== null) return json;
  const blocks = parseBlocks(cleaned);
  if (blocks !== null) return blocks;
  throw new SegmentParseError('no JSON object and no "=== summary" blocks found');
}

// ---------------------------------------------------------------------------
// 越界闸（§8.3）：.lore/ 之外的所有跟踪文件 + code_roots 内容 hash 的指纹比对。
// --permission off 是「不询问」不是「只读」，所以只读性只能靠侦探。
// ---------------------------------------------------------------------------
function isInsideLore(relPath) {
  const p = POSIX(relPath);
  return p === '.lore' || p.startsWith('.lore/');
}

function statusPath(line) {
  // porcelain: "XY path" / "XY old -> new"
  const rest = line.slice(3);
  const arrow = rest.indexOf(' -> ');
  return POSIX(arrow === -1 ? rest : rest.slice(arrow + 4)).replace(/^"|"$/g, '');
}

const SKIP_DIRS = new Set(['.git', '.lore', 'node_modules', '__pycache__']);

function walkFiles(rootAbs, baseAbs, out) {
  let entries;
  try { entries = readdirSync(rootAbs, { withFileTypes: true }); } catch { return; }
  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue;                       // 不跟符号链接，避免环 / 越界
    const abs = join(rootAbs, entry.name);
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      walkFiles(abs, baseAbs, out);
    } else if (entry.isFile()) {
      out.push(POSIX(relative(baseAbs, abs)));
    }
  }
}

export function snapshotRepo(repoRoot, { codeRoots = [] } = {}) {
  const repo = resolve(repoRoot);
  let statusText;
  try {
    statusText = execFileSync('git', ['status', '--porcelain', '--untracked-files=all'], {
      cwd: repo, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, windowsHide: true,
    });
  } catch (e) {
    throw new Error('lore: cannot fingerprint repo (git status failed in ' + repo + '): ' + e.message);
  }
  const status = statusText
    .split(/\r?\n/)
    .filter(Boolean)
    .filter(line => !isInsideLore(statusPath(line)))
    .sort();

  const hashes = {};
  for (const root of codeRoots) {
    const abs = resolve(repo, String(root));
    let st;
    try { st = statSync(abs); } catch { continue; }
    const files = [];
    if (st.isFile()) files.push(POSIX(relative(repo, abs)));
    else if (st.isDirectory()) {
      const found = [];
      walkFiles(abs, repo, found);
      files.push(...found.sort());
    }
    for (const rel of files) {
      if (isInsideLore(rel)) continue;
      try {
        hashes[rel] = sha256Hex(readFileSync(join(repo, rel)));
      } catch { hashes[rel] = 'unreadable'; }
    }
  }
  return { status, hashes };
}

export function assertNoBoundaryChange(before, after) {
  if (!before || !after) throw new Error('lore: boundary check needs both snapshots');
  const changes = [];
  const beforeStatus = new Set(before.status ?? []);
  const afterStatus = new Set(after.status ?? []);
  for (const line of after.status ?? []) if (!beforeStatus.has(line)) changes.push('git status + ' + line);
  for (const line of before.status ?? []) if (!afterStatus.has(line)) changes.push('git status - ' + line);
  const beforeKeys = new Set(Object.keys(before.hashes ?? {}));
  const afterKeys = new Set(Object.keys(after.hashes ?? {}));
  for (const key of afterKeys) {
    if (!beforeKeys.has(key)) changes.push('added ' + key);
    else if (before.hashes[key] !== after.hashes[key]) changes.push('changed ' + key);
  }
  for (const key of beforeKeys) {
    if (!afterKeys.has(key)) changes.push('removed ' + key);
  }
  if (changes.length) {
    throw new BoundaryChangeError(
      'lore: out-of-bound write detected (.lore/ 之外发生变化): ' + changes.join('; '),
      { changes },
    );
  }
  return { ok: true, changes: [] };
}

// ---------------------------------------------------------------------------
// 附件选择（源码超限必须标注「本模块 N 个文件未附」）
// ---------------------------------------------------------------------------
export function selectSourceFiles(repoRoot, sources, maxBytes = DEFAULT_MAX_SOURCE_BYTES) {
  const attached = [];
  const omitted = [];
  let used = 0;
  for (const rel of sources) {
    let size = 0;
    try { size = statSync(join(repoRoot, rel)).size; } catch { omitted.push(rel); continue; }
    if (attached.length === 0 || used + size <= maxBytes) { attached.push(rel); used += size; }
    else omitted.push(rel);
  }
  return { attached, omitted, bytes: used };
}

// ---------------------------------------------------------------------------
// 中间产物 .lore/.state/write/<page>.json
// ---------------------------------------------------------------------------
function safeSegments(pageId) {
  const raw = POSIX(pageId);
  const segs = raw.split('/');
  if (!raw || raw.startsWith('/')) throw new Error('lore: unsafe page id "' + pageId + '"');
  return segs.map(seg => {
    if (!seg || seg === '.' || seg === '..') throw new Error('lore: unsafe page id "' + pageId + '"');
    if (/[:*?"<>|\x00-\x1f]/.test(seg)) {
      throw new Error('lore: page id "' + pageId + '" contains characters that are unsafe in a path');
    }
    return seg;
  });
}

export function writeArtifactPath(loreDir, pageId) {
  const segs = safeSegments(pageId);
  const last = segs.pop() + '.json';
  return join(loreDir, '.state', 'write', ...segs, last);
}

export function readWriteArtifact(loreDir, pageId) {
  const p = writeArtifactPath(loreDir, pageId);
  if (!existsSync(p)) return null;
  return readJsonFile(p);
}

export function listWriteArtifacts(loreDir) {
  const root = join(loreDir, '.state', 'write');
  const out = {};
  const walk = dir => {
    let entries;
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const abs = join(dir, e.name);
      if (e.isDirectory()) { walk(abs); continue; }
      if (!e.isFile() || !e.name.endsWith('.json')) continue;
      try {
        const art = JSON.parse(readFileSync(abs, 'utf8'));
        if (art && typeof art.page === 'string') out[art.page] = art;
      } catch { /* 坏产物由 finalize/plan 报，不在读取层崩 */ }
    }
  };
  walk(root);
  return out;
}

function writeArtifact(loreDir, pageId, artifact) {
  const p = writeArtifactPath(loreDir, pageId);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, JSON.stringify(artifact, null, 2) + '\n');
  return p;
}

function gitShortSha(repoRoot) {
  try {
    return execFileSync('git', ['rev-parse', '--short', 'HEAD'], {
      cwd: repoRoot, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch { return null; }
}

export function readCodeRoots(loreDir) {
  const configPath = join(loreDir, 'config.yml');
  if (!existsSync(configPath)) return [];
  return parseConfigCodeRoots(readFileSync(configPath, 'utf8'));
}

// ---------------------------------------------------------------------------
// 模型身份与文案（2026-12-05 dogfood）：replaced 只比身份，不比执行细节。
// mcode 回报的 requested / actual 是对象（形状如
// { providerId, modelId, variant, structuredOutputMode }）。身份 = providerId + modelId + variant；
// structuredOutputMode 这类执行细节不属于身份——实测 actual 只多了
// structuredOutputMode: 'native_strict' 就被判成 replaced=true，页面还渲染成 [object Object]。
// ---------------------------------------------------------------------------
const MODEL_KEYS = {
  providerId: ['providerId', 'provider_id', 'provider'],
  modelId: ['modelId', 'model_id', 'model'],
  variant: ['variant'],
};

function pickModelField(model, keys) {
  for (const key of keys) {
    const value = model[key];
    if (value === undefined || value === null) continue;
    if (typeof value === 'object') continue;          // 嵌套对象不是身份字段
    const text = String(value).trim();
    if (text) return text;
  }
  return null;
}

// 把任意后端回报规整成身份三元组；无法识别返回 null（调用方显示「未记录」，绝不拼对象）。
export function modelIdentity(model) {
  if (model === undefined || model === null || model === '') return null;
  if (typeof model === 'string') {
    const modelId = model.trim();
    return modelId ? { providerId: null, modelId, variant: null } : null;
  }
  if (typeof model !== 'object' || Array.isArray(model)) {
    return { providerId: null, modelId: String(model), variant: null };
  }
  const identity = {
    providerId: pickModelField(model, MODEL_KEYS.providerId),
    modelId: pickModelField(model, MODEL_KEYS.modelId),
    variant: pickModelField(model, MODEL_KEYS.variant),
  };
  if (!identity.providerId && !identity.modelId && !identity.variant) return null;
  return identity;
}

// 身份相同 = 已知字段逐一相等。某一侧缺的字段当「未知」，不据此断言不同
// （requested 可能只带 modelId，actual 才补全 variant——那不是替换）。
export function sameModelIdentity(a, b) {
  const left = modelIdentity(a);
  const right = modelIdentity(b);
  if (!left || !right) return !left && !right;
  for (const key of ['providerId', 'modelId', 'variant']) {
    if (left[key] && right[key] && left[key] !== right[key]) return false;
  }
  return true;
}

// 人话：MiniMax-M3.1-Flash（thinking）。未知返回 null，调用方显示「未记录」。
export function modelLabel(model) {
  const identity = modelIdentity(model);
  if (!identity) return null;
  const base = identity.modelId ?? identity.providerId ?? identity.variant;
  if (!base) return null;
  return identity.variant && identity.variant !== base ? base + '（' + identity.variant + '）' : base;
}

function writerOf(result, backend) {
  const requestedRaw = result?.requestedModel ?? null;
  let actualRaw = result?.actualModel ?? null;
  const replacement = result?.modelReplacement;
  let replaced = false;
  if (typeof replacement === 'string' && replacement.trim()) {
    actualRaw = replacement;
    // 显式回报了替换也要过身份比较：同名模型不算替换（需求：replaced 只认身份）。
    replaced = !sameModelIdentity(requestedRaw, actualRaw);
  } else if (replacement === true) replaced = true;
  else if (replacement && typeof replacement === 'object') {
    if (!actualRaw) actualRaw = replacement;
    if (!sameModelIdentity(requestedRaw, actualRaw)) replaced = true;
  }
  if (!replaced && requestedRaw && actualRaw) replaced = !sameModelIdentity(requestedRaw, actualRaw);
  return {
    backend: backend.name ?? null,
    // 只存人话标签：下游（lint / 壳 / 日志）拿到的永远是字符串，不会再拼出 [object Object]。
    requested: modelLabel(requestedRaw),
    actual: modelLabel(actualRaw),
    replaced,
  };
}

// ---------------------------------------------------------------------------
// writePage：写一页的四段到中间产物；页面本体由 finalize 组装。
// 返回 { artifactPath, artifact }；任何失败都抛（不写半页）。
// ---------------------------------------------------------------------------
export async function writePage({ loreDir, repoRoot, page, backend, now = () => new Date(), maxSourceBytes = DEFAULT_MAX_SOURCE_BYTES } = {}) {
  if (!loreDir) throw new Error('writePage requires loreDir');
  if (!repoRoot) throw new Error('writePage requires repoRoot');
  if (!page) throw new Error('writePage requires page');
  if (!backend || typeof backend.rewriteSegments !== 'function') {
    throw new Error('writePage requires a backend with rewriteSegments({page, repoRoot, prompt, schema, timeoutMs})');
  }
  const repo = resolve(repoRoot);
  const pageId = String(typeof page === 'string' ? page : (page.module ?? page.id ?? '')).trim();
  if (!pageId) throw new Error('writePage requires page.id (module id)');
  safeSegments(pageId);                                      // 提前校验路径安全

  const map = readMap(loreDir);
  const module = findModule(map, pageId);
  if (!module) throw new Error('lore: module "' + pageId + '" not found in map.json');
  const glossary = readGlossary(loreDir);
  const previous = readWriteArtifact(loreDir, pageId);
  const sources = Array.isArray(page.sources) && page.sources.length ? page.sources : (module.sources ?? [module.id]);
  const selected = selectSourceFiles(repo, sources, maxSourceBytes);
  const promptPage = {
    ...page,
    id: pageId,
    module: module.id,
    title: page.title ?? module.id,
    sources,
    attachedFiles: selected.attached,
    omittedFiles: selected.omitted,
  };
  const prompt = buildPrompt({ page: promptPage, map, glossary, previous }, { format: backend.supportsSchema ? 'json' : 'blocks' });

  const codeRoots = readCodeRoots(loreDir);
  const before = snapshotRepo(repo, { codeRoots });
  let result = null;
  let backendError = null;
  try {
    result = await backend.rewriteSegments({
      page: promptPage,
      repoRoot: repo,
      prompt,
      schema: SEGMENT_SCHEMA,
      timeoutMs: page.timeoutMs,
    });
  } catch (e) {
    backendError = e;                                         // 后端失败也要验越界：它可能已经写过盘
  }
  const after = snapshotRepo(repo, { codeRoots });
  assertNoBoundaryChange(before, after);                      // 先判越界：即使是模型输出错，越界也要先报
  if (backendError) throw backendError;

  const text = typeof result === 'string' ? result : String(result?.text ?? '');
  const parsed = parseSegments(text);
  const validated = validateSegments(parsed);
  if (!validated.ok) throw new SegmentValidationError(validated.errors);

  const at = typeof now === 'function' ? now() : now;
  const atIso = at instanceof Date ? at.toISOString() : String(at);
  const artifact = {
    page: module.id,
    ...validated.value,
    writer: writerOf(result, backend),
    at: atIso,
    code_sha: gitShortSha(repo),
    map: mapFingerprint(map, module),
    glossary: termsFingerprint(glossary, module.id),
  };
  const artifactPath = writeArtifact(loreDir, module.id, artifact);
  // 写手回报用量就原样带出（成本账本用）；没回报就留 undefined——绝不伪造 0。
  const tokens = Number.isFinite(result?.tokens) && result.tokens >= 0 ? result.tokens : undefined;
  return { artifactPath, artifact, writer: artifact.writer, ...(tokens === undefined ? {} : { tokens }) };
}

// ---------------------------------------------------------------------------
// 库模块：正常入口是 "node lib/sync.js write <loreDir>"
// ---------------------------------------------------------------------------
if (process.argv[1] && process.argv[1].endsWith('write.js')) {
  console.error('usage: node lib/write.js is a library module — use "node lib/sync.js write <loreDir>"');
  process.exitCode = 1;
}
