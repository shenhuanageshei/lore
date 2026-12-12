// lib/homeseg.js —— 首页 AI 段（homeSegments）：唯一真源 schema / prompt 生成 / 双后端同口径校验
// / 确定性防编造闸 / 缓存（真材料哈希）/ 确定性回退。
//
// 依据：设计规格 §2.1-1 与 §11（首页 = 五屏讲故事）；实施计划 §7.3（五屏 / homeSegments / 缓存键 /
// 防编造算法 / 数据通道）。纪律：
//   · 零依赖，只用 Node 内置模块；
//   · 材料严格限定（README 正文 + description + version + 层名 + 模块数 + 最多 10 条决策标题），
//     不给全文源码；材料截断必须标注；
//   · 缓存 key = **真材料哈希**（绝不含 generated.sha——那个字段每次提交都变，会让缓存永久失效）；
//   · 防编造是确定性的（计划 §7.3，2026-12-07 修正）：拉丁/代码词元逐字比对 + 中文按语料 n-gram
//     覆盖率（整体未覆盖率 > 20%、够长字段按 cjkFieldMaxFor 的字段阈值才失败）→ 不过即整体失败，
//     回退确定性版本；只有「中文覆盖率」类失败才自动重试一次（复用原句强版本，计划 §7.42-A），
//     拉丁词元（假标识符 / 路径 / 版本号）不重试；
//   · 生成前后过写页同一套越界闸（lib/write.js 的 snapshotRepo / assertNoBoundaryChange）；
//   · 失败不静默：失败原因 / 档位 / 建议都进 .home.json 与 failures 账（runner 侧记账）。
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createHash } from 'node:crypto';
import { readmeExtractor } from './docs.js';
import { deriveStatuses } from './confirm.js';
import { assertNoBoundaryChange, charLength, modelLabel, readCodeRoots, snapshotRepo } from './write.js';
import { classifyFailure, failureAdvice, normalizeReasonKind, reasonKindFromError } from './failures.js';

const isPlainObject = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const POSIX = (p) => String(p).replaceAll('\\', '/');

// ---------------------------------------------------------------------------
// HOME_SEGMENT_SCHEMA —— 计划 §7.3 的 JSON 原样（唯一真源：prompt 由它生成，校验按它做）。
// mcode 走 --output-schema（临时文件）；dsh 走文本兜底。**两个后端用同一份 schema 与同一个
// 校验器**，口径不因后端不同而放宽。
// ---------------------------------------------------------------------------
export const HOME_SEGMENT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['oneLiner', 'painPoint', 'users', 'userFlow', 'dataFlow'],
  properties: {
    oneLiner: { type: 'string', minLength: 8, maxLength: 60 },
    painPoint: { type: 'string', minLength: 20, maxLength: 120 },
    users: {
      type: 'array', minItems: 2, maxItems: 3,
      items: { type: 'string', minLength: 4, maxLength: 30 },
    },
    userFlow: { $ref: '#/$defs/flow' },
    dataFlow: { $ref: '#/$defs/flow' },
  },
  $defs: {
    flow: {
      type: 'array', minItems: 4, maxItems: 6,
      items: {
        type: 'object', additionalProperties: false,
        required: ['title', 'desc'],
        properties: {
          title: { type: 'string', minLength: 2, maxLength: 10 },
          desc: { type: 'string', minLength: 6, maxLength: 40 },
        },
      },
    },
  },
};

// 后端拿到的 schema = 把 $ref 就地展开后的等价副本。
// 为什么不让 mcode 直接吃 $defs/$ref：不同 JSON Schema 实现（draft-07 用 definitions、
// 2019-09 用 $defs）对它的支持不一致，一个不被识别的 $ref 会让整次调用被判「输出不合 schema」。
// 展开只改形状、不改任何长度约束——本模块仍以 HOME_SEGMENT_SCHEMA 为唯一真源。
function resolveRefs(node, defs) {
  if (Array.isArray(node)) return node.map((n) => resolveRefs(n, defs));
  if (!isPlainObject(node)) return node;
  if (typeof node.$ref === 'string') {
    const m = node.$ref.match(/^#\/\$defs\/(.+)$/);
    if (m && defs[m[1]]) return resolveRefs(defs[m[1]], defs);
  }
  const out = {};
  for (const [k, v] of Object.entries(node)) {
    if (k === '$defs') continue;
    out[k] = resolveRefs(v, defs);
  }
  return out;
}

export const HOME_OUTPUT_SCHEMA = resolveRefs(HOME_SEGMENT_SCHEMA, HOME_SEGMENT_SCHEMA.$defs);

// ---------------------------------------------------------------------------
// 缓存文件：.lore/wiki/.home.json（进 git、可审；壳直接 fetch）
// 物化三块（计划 §7.3 数据通道）：segments（屏 1/2 的 AI 段）、selectedDecisions（屏 4）、
// writer（署名）。另记 materialHash / components / stale / staleReason / fallback。
// ---------------------------------------------------------------------------
export const HOME_CACHE_REL = 'wiki/.home.json';
export const HOME_CACHE_VERSION = 1;
// 后端调用时的页面身份（不是失败账 key）：首页 AI 段的 page.id 仍是 home。
export const HOME_PAGE_ID = 'home';

// 失败账 key（规格 §2.1-3 / 计划 §7.4）：页面沿用 runner 的模块 id 口径（本修复轮不改页面 key）；
// 首页 = home:<materialHash> —— 材料变了 key 就变，计数天然归零、旧的 automatic:false 不再拦新材料。
export const homeFailureKey = (materialHash) => HOME_PAGE_ID + ':' + String(materialHash ?? 'unknown');

export function homeCachePath(loreDir) {
  return join(String(loreDir), 'wiki', '.home.json');
}

export function readHomeCache(loreDir) {
  const p = homeCachePath(loreDir);
  if (!existsSync(p)) return null;
  try {
    const raw = JSON.parse(readFileSync(p, 'utf8'));
    return isPlainObject(raw) ? raw : null;
  } catch { return null; }
}

// 原子写（同目录临时文件 + rename）：崩在写一半时读者看不到半截 JSON。
export function writeHomeCache(loreDir, data) {
  const p = homeCachePath(loreDir);
  mkdirSync(dirname(p), { recursive: true });
  const tmp = p + '.tmp-' + process.pid + '-' + Date.now();
  // selectedDecisions 必须始终存在（壳端按它渲染屏 4）：空数组时也不能让这个键从 JSON 里消失。
  const payload = {
    version: HOME_CACHE_VERSION,
    ...data,
    selectedDecisions: data?.selectedDecisions ?? [],
  };
  try {
    writeFileSync(tmp, JSON.stringify(payload, null, 2) + '\n');
    renameSync(tmp, p);
  } catch (e) {
    try { rmSync(tmp, { force: true }); } catch { /* best-effort */ }
    throw e;
  }
  return payload;
}

// ---------------------------------------------------------------------------
// 人工放行候选（计划 §7.42-C）：防编造拒收时把**这次的候选段落**落到
// <loreDir>/.state/home-reject.json（{materialHash, segments, issues, backend, at}），
// 供 POST /api/home/accept 在材料未变时人工放行（并记一行审计）；成功生成时删除该文件。
// 只存 schema 合法、仅被防编造拒收的候选——schema 不合法的输出没有可放行的东西。
// 不进 git（.state/ 本就不进 git）；写入走临时文件 + rename，半截 JSON 不会被读到。
// ---------------------------------------------------------------------------
export const HOME_REJECT_REL = '.state/home-reject.json';
export function homeRejectPath(loreDir) {
  return join(String(loreDir), '.state', 'home-reject.json');
}

export function readHomeReject(loreDir) {
  const p = homeRejectPath(loreDir);
  if (!existsSync(p)) return null;
  try {
    const raw = JSON.parse(readFileSync(p, 'utf8'));
    // segments 必须是对象：没有候选段落的残缺文件当作没有（绝不拿半条记录去写 .home.json）。
    return isPlainObject(raw) && isPlainObject(raw.segments) ? raw : null;
  } catch { return null; }
}

export function writeHomeReject(loreDir, data) {
  const p = homeRejectPath(loreDir);
  mkdirSync(dirname(p), { recursive: true });
  const tmp = p + '.tmp-' + process.pid + '-' + Date.now();
  try {
    writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n');
    renameSync(tmp, p);
  } catch (e) {
    try { rmSync(tmp, { force: true }); } catch { /* best-effort */ }
    throw e;
  }
  return data;
}

export function clearHomeReject(loreDir, { warn = (m) => console.error(m) } = {}) {
  try {
    rmSync(homeRejectPath(loreDir), { force: true });
    return true;
  } catch (e) {
    try { warn('lore: cannot remove home-reject.json: ' + e.message); } catch { /* best-effort */ }
    return false;
  }
}

// ---------------------------------------------------------------------------
// 决策原子（屏 4 与材料里的「最多 10 条决策标题」共用同一个 confirmed 判据）
// ---------------------------------------------------------------------------
// confirmed = confirm.js 的派生（确认记录优先，其次原子内联 status）——与 doctor / lint 同源。
export function confirmedDecisionAtoms(atoms = [], confirmations = []) {
  const list = Array.isArray(atoms) ? atoms : [];
  const derived = deriveStatuses(list, Array.isArray(confirmations) ? confirmations : []);
  const out = [];
  list.forEach((atom, i) => {
    if (!isPlainObject(atom) || atom.kind !== 'decision') return;
    const status = derived[i]?.status ?? atom.status ?? null;
    if (status === 'confirmed') out.push(atom);
  });
  return out;
}

const tsOf = (atom) => new Date(atom?.ts ?? 0).getTime() || 0;
const titleOf = (atom) => String(atom?.title ?? '').trim();

// 材料里的决策标题：confirmed 的 decision 原子，按 ts 降序、去重标题后取前 10 条。
// 这批标题同时构成缓存键里的「决策标题集合」，与屏 4 最终挑中的 3–5 条**不是**同一集合。
export const HOME_DECISION_HINT_LIMIT = 10;
export function decisionTitlesForMaterial(atoms = [], confirmations = []) {
  const confirmed = confirmedDecisionAtoms(atoms, confirmations)
    .filter((a) => titleOf(a))
    .sort((a, b) => tsOf(b) - tsOf(a));
  const seen = new Set();
  const out = [];
  for (const atom of confirmed) {
    const title = titleOf(atom);
    if (seen.has(title)) continue;
    seen.add(title);
    out.push(title);
    if (out.length >= HOME_DECISION_HINT_LIMIT) break;
  }
  return out;
}

// ---------------------------------------------------------------------------
// 材料（严格限定）+ 真材料哈希
// ---------------------------------------------------------------------------
export const README_PROMPT_LIMIT = 6000;   // 给模型的 README 上限（超出必须标注截断）

function readPackageMeta(repoRoot) {
  try {
    const pkg = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8'));
    return {
      name: typeof pkg.name === 'string' ? pkg.name : null,
      description: typeof pkg.description === 'string' && pkg.description.trim() ? pkg.description.trim() : null,
      version: typeof pkg.version === 'string' && pkg.version.trim() ? pkg.version.trim() : null,
    };
  } catch { return { name: null, description: null, version: null }; }
}

function readReadmeBody(repoRoot) {
  try {
    const pages = readmeExtractor(repoRoot);
    return pages.length ? String(pages[0].body ?? pages[0].summary ?? '') : '';
  } catch { return ''; }
}

// buildHomeMaterial({ repoRoot, map, atoms, confirmations }) → 缓存键与 prompt 的唯一输入
export function buildHomeMaterial({ repoRoot, map = null, atoms = [], confirmations = [] } = {}) {
  if (!repoRoot) throw new Error('lore: buildHomeMaterial requires repoRoot');
  const pkg = readPackageMeta(repoRoot);
  const readme = readReadmeBody(repoRoot);
  const layers = [];
  const seenLayers = new Set();
  for (const m of (map?.modules ?? [])) {
    const name = String(m?.layerName ?? '').trim();
    if (!name || seenLayers.has(name)) continue;
    seenLayers.add(name);
    layers.push(name);
  }
  layers.sort();
  const moduleIds = [...new Set((map?.modules ?? []).map((m) => String(m?.id ?? '')).filter(Boolean))].sort();
  const decisionTitles = decisionTitlesForMaterial(atoms, confirmations);
  const moduleNames = [...new Set(moduleIds.flatMap((id) => {
    const base = id.split('/').pop() ?? id;
    return [id, base.replace(/\.[^.]+$/, '')];
  }))].filter(Boolean);
  const corpus = [
    readme,
    pkg.description ?? '',
    pkg.version ?? '',
    ...layers,
    ...moduleNames,
    ...decisionTitles,
  ].join('\n').toLowerCase();
  return {
    title: pkg.name || POSIX(repoRoot).split('/').pop() || 'repo',
    description: pkg.description,
    version: pkg.version,
    readme,
    layers,
    moduleCount: moduleIds.length,
    moduleIds,
    decisionTitles,
    corpus,
  };
}

export function sha256Hex(text) {
  return createHash('sha256').update(String(text ?? ''), 'utf8').digest('hex');
}

// 真材料哈希 = README 正文 hash + description + version + 层名集合 + 模块数 + 决策标题集合。
// **绝不含 generated.sha**：那个字段每次提交都变，会让缓存永久失效（计划 §7.3 评审 #1）。
export function materialComponents(material) {
  return {
    readme: sha256Hex(material?.readme ?? ''),
    description: material?.description ?? null,
    version: material?.version ?? null,
    layers: [...(material?.layers ?? [])].sort(),
    moduleCount: Number(material?.moduleCount ?? 0),
    decisions: [...(material?.decisionTitles ?? [])].sort(),
  };
}

export function materialHash(material) {
  return sha256Hex(JSON.stringify(materialComponents(material)));
}

// 逐项比较（staleReason 要写清变了哪几项：readme / description / version / layers / modules / decisions）
export const STALE_REASONS = Object.freeze(['readme', 'description', 'version', 'layers', 'modules', 'decisions']);
export function changedComponents(prev, next) {
  const before = prev ?? {};
  const reasons = [];
  if ((before.readme ?? null) !== (next.readme ?? null)) reasons.push('readme');
  if ((before.description ?? null) !== (next.description ?? null)) reasons.push('description');
  if ((before.version ?? null) !== (next.version ?? null)) reasons.push('version');
  if (JSON.stringify(before.layers ?? []) !== JSON.stringify(next.layers ?? [])) reasons.push('layers');
  if (Number(before.moduleCount ?? -1) !== Number(next.moduleCount ?? -1)) reasons.push('modules');
  if (JSON.stringify(before.decisions ?? []) !== JSON.stringify(next.decisions ?? [])) reasons.push('decisions');
  return reasons;
}

// ---------------------------------------------------------------------------
// prompt（由 schema 生成字段说明——不手写一份「和 schema 差不多」的清单）
// ---------------------------------------------------------------------------
function describeField(schema) {
  const bits = [];
  if (schema.type === 'string') {
    if (schema.minLength) bits.push('至少 ' + schema.minLength + ' 字');
    if (schema.maxLength) bits.push('最长 ' + schema.maxLength + ' 字');
  }
  if (schema.type === 'array') {
    if (schema.minItems) bits.push(schema.minItems + '–' + (schema.maxItems ?? '多') + ' 条');
  }
  if (schema.type === 'object') bits.push('对象');
  return bits.join('，');
}

export function describeHomeSchema(schema = HOME_OUTPUT_SCHEMA) {
  const lines = [];
  const props = schema.properties ?? {};
  for (const key of Object.keys(props)) {
    const spec = props[key];
    const req = (schema.required ?? []).includes(key) ? '（必填）' : '';
    if (spec.type === 'array' && isPlainObject(spec.items) && spec.items.type === 'object') {
      lines.push('- ' + key + '：' + describeField(spec) + req + '，每条是 { title, desc }：');
      for (const sub of Object.keys(spec.items.properties ?? {})) {
        lines.push('  - ' + sub + '：' + describeField(spec.items.properties[sub]));
      }
      lines.push('  - 不得出现其他字段');
    } else if (spec.type === 'array') {
      lines.push('- ' + key + '：' + describeField(spec) + req + '，每条是 ' + describeField(spec.items ?? {}) + '的字符串');
    } else {
      lines.push('- ' + key + '：' + describeField(spec) + req);
    }
  }
  if (schema.additionalProperties === false) lines.push('- 顶层不得出现上述以外的字段');
  return lines;
}

const BLOCK_KEYS = ['oneLiner', 'painPoint', 'users', 'userFlow', 'dataFlow'];

// reusePrompt=true 是「复用材料原句」的强版本（计划 §7.42-A）：只在第一次改写因**中文覆盖率**
// 超阈值时用于第二次调用。它只替换最后的写作要求，材料段与 schema 契约与常规版本逐字一致
// （两轮拿到的都是同一份契约，不会因为换了 prompt 就放宽/收紧输出格式）。
export function buildHomePrompt({ material, reusePrompt = false } = {}) {
  const m = material ?? {};
  const readme = String(m.readme ?? '');
  const truncated = readme.length > README_PROMPT_LIMIT;
  const readmePart = truncated ? readme.slice(0, README_PROMPT_LIMIT) : readme;
  const lines = [];
  lines.push('你是 lore 的首页写手。你要写「这个项目是什么、解决谁的什么痛点、怎么用、数据怎么流」。');
  lines.push('');
  lines.push('## 只能依据的材料（材料没说的不要编；不确定就写得更概括）');
  lines.push('- 项目名：' + (m.title ?? '（未知）'));
  if (m.description) lines.push('- 项目描述（package.json description）：' + m.description);
  if (m.version) lines.push('- 版本：' + m.version);
  lines.push('- 层（代码分层名）：' + ((m.layers ?? []).length ? m.layers.join(' / ') : '（材料里没有层名）'));
  lines.push('- 模块数：' + Number(m.moduleCount ?? 0));
  if ((m.decisionTitles ?? []).length) {
    lines.push('- 已有的决策标题（只能当线索，不要复述整句）：');
    for (const title of m.decisionTitles) lines.push('  - ' + title);
  }
  lines.push('');
  lines.push('## README 正文' + (truncated ? '（已截断：只给了前 ' + README_PROMPT_LIMIT + ' 字）' : ''));
  lines.push(readmePart.trim() ? readmePart.trim() : '（材料里没有 README）');
  lines.push('');
  lines.push('## 输出契约（单一真源：HOME_SEGMENT_SCHEMA）');
  lines.push(...describeHomeSchema());
  lines.push('');
  if (reusePrompt) {
    // 强版本：第一次「写人话」被中文覆盖率判死后，这一轮只要求**摘取/拼接材料原句**。
    lines.push('## 这一轮必须「复用材料原句」（上一次的改写没通过覆盖率校验）');
    lines.push('从上面材料（README 正文 / 项目描述 / 决策标题）里**直接摘取原句或原句片段**拼接成答案：能整句抄就整句抄，不要把一句话换成同义说法。');
    lines.push('专有名词、工具名、流程名、术语一律原样照抄：不改写、不缩写、不翻译、不换近义词。');
    lines.push('宁可写短：一句话定位与痛点以材料原句为主；不够字数下限时就**再拼一句材料原句**，不要自己造过渡句。');
    lines.push('材料没说的就写概括，不要编；使用者角色只能从材料里已有的角色/读者描述里摘。');
    lines.push('两块流程（userFlow = 用户视角，dataFlow = 数据视角）各 4–6 步：步骤标题与描述同样摘材料原句片段。');
    lines.push('只输出一个 JSON 对象，不要解释、不要 markdown 围栏。');
    lines.push('绝不调用任何写盘工具；答案只走 stdout。');
    return lines.join('\n');
  }
  lines.push('写人话：一句话定位（不要口号）、痛点说清「谁在什么场景下卡住」、使用者按角色分 2–3 类。');
  lines.push('两块流程（userFlow = 用户视角，dataFlow = 数据视角）各 4–6 步，每步 6–40 字、标题 2–10 字。');
  lines.push('只说材料能支撑的事；不要出现材料里没有的产品名、数字、人名。');
  // 防编造（计划 §7.3 2026-12-07 修正 / §7.42-B 2026-12-12 放宽）：拉丁标识符 / 路径 / 版本号逐字
  // 比对；中文按语料 n-gram 覆盖率判定（整体 > 20% 判失败）——「换一套近义表达」没问题，凭空造名词才不行。
  lines.push('术语与说法尽量沿用 README 原文（校验会比对：材料里找不到的标识符 / 路径 / 版本号，以及覆盖率过低的中文说法，都会被判成编造，整次生成作废）。');
  lines.push('只输出一个 JSON 对象，不要解释、不要 markdown 围栏。');
  lines.push('绝不调用任何写盘工具；答案只走 stdout。');
  return lines.join('\n');
}

// dsh 的文本兜底格式（同一个校验器——两后端口径一致）
export function buildHomeBlocksGuide() {
  return [
    '（dsh 文本兜底格式：按下面的块输出，不要 JSON）',
    '=== oneLiner',
    '（一句话，8–60 字）',
    '=== painPoint',
    '（一段，20–120 字）',
    '=== users',
    '- （一类使用者，4–30 字）',
    '=== userFlow',
    '- 标题：描述（标题 2–10 字，描述 6–40 字）',
    '=== dataFlow',
    '- 标题：描述',
  ].join('\n');
}

// ---------------------------------------------------------------------------
// 解析（JSON 优先；dsh 文本块兜底）
// ---------------------------------------------------------------------------
const FENCE = String.fromCharCode(96).repeat(3);
const FENCE_RE = new RegExp('^' + FENCE + '(?:json)?\\s*\n([\\s\\S]*?)\n' + FENCE + '\\s*$', 'i');

function stripFences(text) {
  const t = String(text ?? '').trim();
  const m = t.match(FENCE_RE);
  return m ? m[1].trim() : t;
}

function tryJson(text) {
  const candidates = [text, stripFences(text)];
  const first = text.indexOf('{');
  const last = text.lastIndexOf('}');
  if (first >= 0 && last > first) candidates.push(text.slice(first, last + 1));
  for (const c of candidates) {
    try {
      const parsed = JSON.parse(c);
      if (isPlainObject(parsed)) return parsed;
    } catch { /* try next */ }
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
  const readText = (name) => (blocks.get(name) ?? []).join('\n').trim();
  const bullets = (name) => (blocks.get(name) ?? [])
    .map((l) => l.replace(/^\s*[-*]\s+/, '').trim())
    .filter(Boolean);
  const flows = (name) => bullets(name).map((line) => {
    const at = line.search(/[:：]/);
    if (at === -1) return { title: line, desc: '' };
    return { title: line.slice(0, at).trim(), desc: line.slice(at + 1).trim() };
  });
  return {
    oneLiner: readText('oneLiner'),
    painPoint: readText('painPoint'),
    users: bullets('users'),
    userFlow: flows('userFlow'),
    dataFlow: flows('dataFlow'),
  };
}

export function parseHomeSegments(text) {
  const raw = String(text ?? '');
  if (!raw.trim()) throw new Error('lore: home segments output is empty');
  const json = tryJson(raw);
  if (json) return json;
  const blocks = parseBlocks(stripFences(raw));
  if (blocks) return blocks;
  throw new Error('lore: cannot parse home segments output (no JSON object and no "=== oneLiner" blocks)');
}

// ---------------------------------------------------------------------------
// 校验（与 HOME_SEGMENT_SCHEMA 同口径；长度按 Unicode 码点计——比 UTF-16 更严）
// ---------------------------------------------------------------------------
export function validateHomeSegments(obj) {
  const errors = [];
  if (!isPlainObject(obj)) return { ok: false, errors: ['root must be an object'] };
  const allowed = new Set(Object.keys(HOME_SEGMENT_SCHEMA.properties));
  for (const key of Object.keys(obj)) if (!allowed.has(key)) errors.push('unexpected field "' + key + '"');
  for (const key of HOME_SEGMENT_SCHEMA.required) if (!(key in obj)) errors.push('missing required field "' + key + '"');

  const checkText = (value, spec, label, { required = true } = {}) => {
    if (typeof value !== 'string') { errors.push(label + ' must be a string'); return false; }
    const text = value.trim();
    if (!text) { if (required) errors.push(label + ' must not be empty'); return false; }
    if (spec.minLength && charLength(text) < spec.minLength) errors.push(label + ' is ' + charLength(text) + ' chars (min ' + spec.minLength + ')');
    if (spec.maxLength && charLength(text) > spec.maxLength) errors.push(label + ' is ' + charLength(text) + ' chars (max ' + spec.maxLength + ')');
    return true;
  };

  if ('oneLiner' in obj) checkText(obj.oneLiner, HOME_SEGMENT_SCHEMA.properties.oneLiner, 'oneLiner');
  if ('painPoint' in obj) checkText(obj.painPoint, HOME_SEGMENT_SCHEMA.properties.painPoint, 'painPoint');

  const usersSpec = HOME_SEGMENT_SCHEMA.properties.users;
  if ('users' in obj) {
    if (!Array.isArray(obj.users)) errors.push('users must be an array');
    else {
      if (obj.users.length < usersSpec.minItems) errors.push('users has ' + obj.users.length + ' items (min ' + usersSpec.minItems + ')');
      if (obj.users.length > usersSpec.maxItems) errors.push('users has ' + obj.users.length + ' items (max ' + usersSpec.maxItems + ')');
      obj.users.forEach((u, i) => checkText(u, usersSpec.items, 'users[' + i + ']'));
    }
  }

  const flowSpec = HOME_SEGMENT_SCHEMA.$defs.flow;
  for (const key of ['userFlow', 'dataFlow']) {
    if (!(key in obj)) continue;
    const list = obj[key];
    if (!Array.isArray(list)) { errors.push(key + ' must be an array'); continue; }
    if (list.length < flowSpec.minItems) errors.push(key + ' has ' + list.length + ' steps (min ' + flowSpec.minItems + ')');
    if (list.length > flowSpec.maxItems) errors.push(key + ' has ' + list.length + ' steps (max ' + flowSpec.maxItems + ')');
    list.forEach((step, i) => {
      const label = key + '[' + i + ']';
      if (!isPlainObject(step)) { errors.push(label + ' must be an object'); return; }
      for (const extra of Object.keys(step)) {
        if (!['title', 'desc'].includes(extra)) errors.push('unexpected field "' + label + '.' + extra + '"');
      }
      if (!('title' in step)) errors.push('missing required field "' + label + '.title"');
      else checkText(step.title, flowSpec.items.properties.title, label + '.title');
      if (!('desc' in step)) errors.push('missing required field "' + label + '.desc"');
      else checkText(step.desc, flowSpec.items.properties.desc, label + '.desc');
    });
  }

  if (errors.length) return { ok: false, errors };
  return {
    ok: true,
    errors: [],
    value: {
      oneLiner: obj.oneLiner.trim(),
      painPoint: obj.painPoint.trim(),
      users: obj.users.map((u) => u.trim()),
      userFlow: obj.userFlow.map((s) => ({ title: s.title.trim(), desc: s.desc.trim() })),
      dataFlow: obj.dataFlow.map((s) => ({ title: s.title.trim(), desc: s.desc.trim() })),
    },
  };
}

// ---------------------------------------------------------------------------
// 防编造（确定性；计划 §7.3 的算法，2026-12-07 修正）
//   1. 拉丁/代码词元（严格）：≥3 字母的拉丁串、标识符、路径、版本号，统一小写后必须逐字出现在
//      语料里 —— 这是真正会编造的东西（假函数名、假文件名、假版本号）；
//   2. 中文（覆盖率，非逐字）：中文没空格，整句当词元逐字比对必然 100% 误杀（2026-12-07 实测：
//      一次正常中文输出被拒 11 个「词元」，每个都是一整句）。改用**语料**构建 2–6 字 n-gram
//      字典（一次构建、按语料 hash 缓存），对输出每段中文做贪心最长匹配（6→2）；匹配不到的字符
//      记「未覆盖」；未覆盖率 > CJK_UNCOVERED_MAX 判失败（整体口径 + 够长字段的单字段口径）；
//   3. 允许表 = 中文虚词与通用词（常量落在这里）：命中即算覆盖，同样参与中文覆盖判定，
//      避免「的 / 和 / 可以 / 项目」这类常用搭配误伤；
//   4. 失败可读：只报「未覆盖片段」（连续未覆盖字符合并成一段），最多 CJK_FRAGMENT_LIMIT 段。
// 待检字段（计划 §7.3 逐条点名）：oneLiner / painPoint / users[] / userFlow[].desc / dataFlow[].desc。
// ---------------------------------------------------------------------------
// 整体兜底：中文未覆盖率 > CJK_UNCOVERED_MAX 判失败。
// owner 2026-12-12 裁决（计划 §7.42-B）：12% → 20%。
export const CJK_UNCOVERED_MAX = 0.20;
export const CJK_NGRAM_MIN = 2;          // 语料 n-gram 最短
export const CJK_NGRAM_MAX = 6;          // 语料 n-gram 最长（贪心最长匹配从这头开始试）
export const CJK_FRAGMENT_LIMIT = 10;    // 失败信息最多列这么多段未覆盖片段
// 只有够长的字段才单独按字段阈值判（见 antiFabricationIssues）：4–10 字的中文标签里
// 冒出一个陌生词就 > 20%，按字段一刀切会把「读活文档的人」这种正常中文全部误杀。
export const CJK_MIN_FIELD_CHARS = 12;

// 字段级阈值（够长字段单独判，短字段只计入整体率）。
// owner 2026-12-12 裁决（计划 §7.42-B）：painPoint / users[] 是 prose（成段人话，改写自由度最高）
// → 40%；其余长字段仍是 20%（与整体兜底同口径，不让单个字段把整次结果拖死，也不取消字段闸）。
export const CJK_FIELD_MAX_PROSE = 0.40;
export const CJK_FIELD_MAX_DEFAULT = 0.20;
const PROSE_FIELD_RE = /^users\[\d+\]$/;
// cjkFieldMaxFor(field)：某个字段自己的中文未覆盖率上限（字段闸的唯一真源）。
export function cjkFieldMaxFor(field) {
  const name = String(field ?? '');
  if (name === 'painPoint' || PROSE_FIELD_RE.test(name)) return CJK_FIELD_MAX_PROSE;
  return CJK_FIELD_MAX_DEFAULT;
}
// --- 2026-12-12 增补（计划 §7.42-B，owner 裁决放宽中文闸）---
// 口径：只收**换任何领域都成立**的通用中文词/字（日常动作、方位、程度、虚词）；
// **绝不收领域名词**（样本 / 反编译 / 恶意 / 壳 / 载荷 / IDA 这类一律不进）。
// 单独成常量（不是直接塞进 ALLOWED_TOKENS）：测试要守住「只收通用词」的口径与 ≤80 条上限。
// 每条一行注释写清「为什么算通用」。
export const CJK_ALLOWED_ADDITIONS = Object.freeze([
  '手上',   // 通用：泛指「手头有什么」，任何领域都这样说话
  '陌生',   // 通用：陌生代码 / 陌生模块，非领域词
  '凑',   // 通用动词：凑齐、凑一套，非领域词（单字）
  '下手',   // 通用动词短语：无从下手、不好下手
  '这套',   // 通用指示短语：这一套工具 / 这套流程
  '既',   // 通用关联词（既…又…），单字虚词
  '常卡',   // 通用描述：常在…卡住（常 + 卡）
  '之间',   // 通用方位词：两者之间
  '只',   // 通用范围副词：只做…（单字虚词）
  '跑',   // 通用动词：跑一遍、跑起来
  '时',   // 通用时间词：…时（单字虚词）
  '无',   // 通用否定词：无从、没有（单字虚词）
  '取证',   // 通用动作：取证、取证流程（法律/分析都用的普通词，不是某个领域的专名）
  '懂',   // 通用动词：读懂、看不懂（单字）
  '又',   // 通用副词：又难又慢（单字虚词）
  '人又',   // 通用衔接：人又…（上句的人 + 转折又）
  '难',   // 通用形容词：难复现、难读（单字）
  '复现',   // 通用动词：复现问题、可复现（软件工程通识词，不是领域专名）
  '卡在',   // 通用动词短语：卡在某一环
  '定',   // 通用动词/补语：判定、确定、定黑白（单字）
  '再',   // 通用副词：再试、再进（单字虚词）
  '进',   // 通用动词：进入、进行（单字）
  '深挖',   // 通用动词短语：深挖原因（比喻用法，非领域名词）
  '读',   // 通用动词：读代码、读文档（单字）
  '随',   // 通用介词：随报告输出（单字虚词）
  '形成',   // 通用动词：形成判断、形成结论
  '判断',   // 通用名词/动词：做判断、判断真假
  '先',   // 通用副词：先分诊、先读（单字）
]);
export const ALLOWED_TOKENS = Object.freeze([
  // 虚词 / 连接
  '的', '和', '与', '或', '及', '并且', '以及', '一个', '一些', '一种', '一件', '一批', '可以', '能', '会', '要', '把', '被', '从', '到', '对', '在', '是', '有', '没有', '这个', '这些', '那个', '那些', '每个', '所有', '任何', '其他', '这是', '就是', '只是', '还有', '没有',
  // 通用名词 / 动作
  '项目', '代码', '文档', '仓库', '生成', '修改', '读取', '文件', '目录', '自动', '工具', '页面', '模块', '决策', '内容', '信息', '用户', '使用', '读者', '开发者', '维护', '第一次', '打开', '看到', '知道', '理解', '为什么', '怎么', '什么', '哪些', '里面', '后面', '之前', '之后', '当前', '现在', '已经', '需要', '必须', '不会', '不用', '比如', '例如', '等等', '这样', '那样', '一起', '同时', '然后', '所以', '因为', '但是', '如果', '一点', '简单', '清楚', '直接', '默认', '主要', '相关', '支持', '通过', '实现', '提供', '保证', '避免', '负责', '完成', '开始', '结束', '之后', '随时', '一眼',
  // 拉丁通用词
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'into', 'are', 'was', 'its', 'you', 'your', 'our', 'can', 'will', 'not', 'but', 'all', 'any', 'use', 'used', 'one', 'two', 'three', 'repo', 'readme',
  // 2026-12-12 增补的通用中文词（计划 §7.42-B）：单独成常量，见上方 CJK_ALLOWED_ADDITIONS。
  ...CJK_ALLOWED_ADDITIONS,
]);

const CJK_RUN_RE = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]+/g;
const CJK_CHAR_RE = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/;
// 标识符 / 路径整段算一个词元（旧口径按字母数字切碎，路径永远不可能逐字命中）。
const LATIN_RUN_RE = /[A-Za-z][A-Za-z0-9_.\/\\-]*/g;
const VERSION_RE = /\d+\.\d+\.\d+(?:\.\d+)*/g;

// 是否含中日韩字符（回退文案的中文判据）。注意：→ / — / · 这类符号不是 CJK，
// 所以「Repo living-docs / … — capture → synthesize」这种英文描述会被判成非中文。
export const hasCjk = (text) => CJK_CHAR_RE.test(String(text ?? ''));

const latinLetterCount = (text) => (String(text).match(/[A-Za-z]/g) ?? []).length;

// 拉丁/代码词元（严格逐字比对）：≥3 字母的拉丁串 + 标识符 + 路径 + 版本号，统一小写。
export function tokenizeHomeCopy(text) {
  const s = String(text ?? '');
  const out = [];
  for (const m of s.matchAll(LATIN_RUN_RE)) {
    const token = m[0].replace(/[.\/\\-]+$/, '').toLowerCase();   // 只去掉句末标点，不切断路径
    if (!token || latinLetterCount(token) < 3) continue;
    out.push(token);
  }
  for (const m of s.matchAll(VERSION_RE)) out.push(m[0].toLowerCase());
  return out;
}

export function homeCopyFields(segments) {
  const fields = [];
  if (typeof segments?.oneLiner === 'string') fields.push({ field: 'oneLiner', text: segments.oneLiner });
  if (typeof segments?.painPoint === 'string') fields.push({ field: 'painPoint', text: segments.painPoint });
  (Array.isArray(segments?.users) ? segments.users : []).forEach((u, i) => fields.push({ field: 'users[' + i + ']', text: String(u ?? '') }));
  for (const key of ['userFlow', 'dataFlow']) {
    (Array.isArray(segments?.[key]) ? segments[key] : []).forEach((step, i) => {
      fields.push({ field: key + '[' + i + '].desc', text: String(step?.desc ?? '') });
    });
  }
  return fields;
}

// 语料 n-gram 字典：按语料 hash 记忆（一次构建），最多留最近两份语料。
const NGRAM_CACHE_LIMIT = 2;
const cjkNgramCache = new Map();

// 返回 { grams: 2–6 字 n-gram, chars: 语料里出现过的单字 }。
// 单字集合只服务于「1 字的中文片段」——n-gram 最短 2 字，而输出里会因夹着拉丁词出现
// 单字片段（例如「读 wiki 的人」里的「读」「人」），那种片段只能按 1 字对齐；多字片段
// 绝不退化成逐字命中（否则「量子加速器」这种生造专名会被它的单字掩护过去）。
function corpusCjkNgrams(corpus) {
  const text = String(corpus ?? '').toLowerCase();
  const key = sha256Hex(text);
  const cached = cjkNgramCache.get(key);
  if (cached) return cached;
  const grams = new Set();
  const chars = new Set();
  for (const m of text.matchAll(CJK_RUN_RE)) {
    const run = [...m[0]];
    for (const ch of run) chars.add(ch);
    for (let len = CJK_NGRAM_MIN; len <= CJK_NGRAM_MAX && len <= run.length; len++) {
      for (let i = 0; i + len <= run.length; i++) grams.add(run.slice(i, i + len).join(''));
    }
  }
  const dict = { grams, chars };
  while (cjkNgramCache.size >= NGRAM_CACHE_LIMIT) cjkNgramCache.delete(cjkNgramCache.keys().next().value);
  cjkNgramCache.set(key, dict);
  return dict;
}

// 贪心最长匹配（6→2）：命中的字符算「覆盖」，连续未命中的字符合并成一段「未覆盖片段」。
// 允许表里的词（含单字虚词：的 / 和 / 在 …）命中即算覆盖。
function coverCjkRuns(text, { grams, chars, allowed }) {
  let total = 0;
  let uncovered = 0;
  const fragments = [];
  let pending = '';
  const flush = () => { if (pending) { fragments.push(pending); pending = ''; } };
  for (const m of String(text ?? '').matchAll(CJK_RUN_RE)) {
    const run = [...m[0]];
    let i = 0;
    while (i < run.length) {
      let matched = 0;
      for (let len = Math.min(CJK_NGRAM_MAX, run.length - i); len >= CJK_NGRAM_MIN; len--) {
        const piece = run.slice(i, i + len).join('');
        if (grams.has(piece) || allowed.has(piece)) { matched = len; break; }
      }
      // 只有「整段就 1 个字」时，才允许按单字对齐（见 corpusCjkNgrams 的注释）。
      if (!matched && run.length === 1 && (chars.has(run[0]) || allowed.has(run[0]))) matched = 1;
      if (matched) {
        flush();
        total += matched;
        i += matched;
        continue;
      }
      total += 1;
      if (allowed.has(run[i])) flush();
      else { uncovered += 1; pending += run[i]; }
      i += 1;
    }
    flush();
  }
  return { total, uncovered, rate: total ? uncovered / total : 0, fragments };
}

// 中文覆盖率读数（对外可测）：{ total, uncovered, rate, fragments }。
export function cjkCoverage(text, { corpus = '', allow = ALLOWED_TOKENS } = {}) {
  return coverCjkRuns(text, { ...corpusCjkNgrams(corpus), allowed: new Set(allow ?? []) });
}

// 中文覆盖率读数（对外可测/自测）：逐字段 + 整体。
//   fields[i] = { field, total, uncovered, rate, fragments }
//   rate = 整体未覆盖率（未覆盖字符数 / 中文字符总数）
export function homeCopyCoverage(segments, { corpus = '', allow = ALLOWED_TOKENS } = {}) {
  const dict = corpusCjkNgrams(String(corpus ?? '').toLowerCase());
  const allowed = new Set(allow ?? []);
  const fields = [];
  let total = 0;
  let uncovered = 0;
  for (const { field, text } of homeCopyFields(segments)) {
    const cover = coverCjkRuns(text, { ...dict, allowed });
    if (!cover.total) continue;
    total += cover.total;
    uncovered += cover.uncovered;
    fields.push({ field, ...cover });
  }
  return { total, uncovered, rate: total ? uncovered / total : 0, fields };
}

export function antiFabricationIssues(segments, { corpus = '', allow = ALLOWED_TOKENS } = {}) {
  const haystack = String(corpus ?? '').toLowerCase();
  const allowed = new Set(allow ?? []);
  const coverage = homeCopyCoverage(segments, { corpus: haystack, allow });
  const latin = [];
  const seen = new Set();
  const push = (list, issue, id) => {
    if (seen.has(id)) return;
    seen.add(id);
    list.push(issue);
  };
  // 1) 拉丁/代码词元：严格逐字（一个假标识符就整体失败，与覆盖率无关）。
  for (const { field, text } of homeCopyFields(segments)) {
    for (const token of tokenizeHomeCopy(text)) {
      if (allowed.has(token) || haystack.includes(token)) continue;
      push(latin, { field, token, kind: 'latin' }, field + '|latin|' + token);
    }
  }
  // 2) 中文：覆盖率。
  //    · 整体未覆盖率 > 20% → 失败（「输出」口径，见计划 §7.3 / §7.42-B）；
  //    · 或某个够长的字段（≥ CJK_MIN_FIELD_CHARS 个中文字）自身超过**该字段的**上限
  //      （painPoint / users[] = 40%，其余长字段 20%，见 cjkFieldMaxFor）→ 失败
  //      （一个生造专名往往只污染一个字段，整体率会被稀释；反之 4–10 字的短标签
  //       只要有一个陌生词就超阈值，按字段一刀切必误杀，短字段只计入整体率）。
  const tooShortToGate = (f) => f.total < CJK_MIN_FIELD_CHARS;
  const gated = coverage.fields.filter((f) => !tooShortToGate(f) && f.rate > cjkFieldMaxFor(f.field));
  const aggregateFailed = coverage.total > 0 && coverage.rate > CJK_UNCOVERED_MAX;
  const sources = gated.length ? gated : (aggregateFailed ? coverage.fields.filter((f) => f.uncovered > 0) : []);
  const cjk = [];
  for (const source of sources) {
    for (const fragment of source.fragments) {
      push(cjk, {
        field: source.field,
        token: fragment,
        kind: 'cjk',
        uncoveredRate: Number(source.rate.toFixed(3)),
      }, source.field + '|cjk|' + fragment);
    }
  }
  return [...latin, ...cjk.slice(0, CJK_FRAGMENT_LIMIT)];
}

// ---------------------------------------------------------------------------
// 确定性回退（零 AI；材料不足时也必须是**诚实**的：没有描述就直说没有）
// 屏 3/4/5 本来就是确定性的，这里只补屏 1/2 的文案。
// ---------------------------------------------------------------------------
const FLOW_STEPS = Object.freeze({
  userFlow: [
    { title: '打开首页', desc: '先看一句话定位与它解决的痛点。' },
    { title: '读前 3 步', desc: '顺着阅读路线建立全局印象。' },
    { title: '点模块', desc: '在分层地图里看它用谁、谁用它。' },
    { title: '查决策', desc: '需要「为什么」时看决策史与锚点。' },
  ],
  dataFlow: [
    { title: '提交代码', desc: '一次 commit 触发决策捕获。' },
    { title: '记账本', desc: '决策原子追加进 journal。' },
    { title: '画地图', desc: '扫描源码算出模块、依赖与路线。' },
    { title: 'AI 写四段', desc: '每个模块只写四小段人话。' },
    { title: '引擎拼页', desc: '程序把四段拼进 8 个编号节。' },
    { title: '浏览器读', desc: '壳按五屏讲故事渲染首页。' },
  ],
});

function firstParagraph(text) {
  const lines = String(text ?? '').split(/\r?\n/);
  let para = '';
  for (const line of lines) {
    const t = line.trim();
    if (!t || t.startsWith('#') || t.startsWith('>') || t.startsWith('-') || t.startsWith('|')) {
      if (para) break;
      continue;
    }
    para += (para ? ' ' : '') + t;
    if (para.length >= 120) break;
  }
  return para.trim();
}

// 回退文案不许留半句：超长时优先在句末标点处收口，实在没有标点才硬截。
// （2026-12-07 实测：回退 oneLiner = clip 到 60 字的英文 description →
//  "Repo living-docs / decision-history framework — capture → sy"，正好是半句英文。）
function fitSentence(text, max) {
  const s = String(text ?? '').trim();
  const chars = [...s];
  if (chars.length <= max) return s;
  const head = chars.slice(0, max).join('');
  const sentence = Math.max(...['。', '！', '？', '；', '.', '!', '?', ';'].map((p) => head.lastIndexOf(p)));
  if (sentence > 0) return head.slice(0, sentence + 1).trim();
  const clause = Math.max(head.lastIndexOf('，'), head.lastIndexOf(','));
  if (clause > 0) return head.slice(0, clause).trim();   // 逗号不是句末标点，不留在末尾
  return head;
}

// 下限兜底：短材料（一个词的 description / 空 README）也必须产出**能过同一个 schema** 的文案。
// 兜底句只陈述「材料里没有」，不编造项目内容（材料缺就是缺，写清楚比编一句好）。
function ensureMin(text, min, filler) {
  let s = String(text ?? '').trim();
  if (!s) s = filler;
  while (charLength(s) < min) s += filler;
  return s;
}

const PAINPOINT_FILLER = '（材料不足，这里只陈述已有信息。）';
const PAINPOINT_MISSING = 'README 与 package.json 都没有写这个项目解决谁的什么痛点。';

// 回退版本的中文体验（计划 §7.3 屏 1 回退 = description，没有则「本仓库的活文档」）：
//   · description 不是中文（英文仓库的常态）时**不用它**——截出来只会是半句英文；
//   · 用显式中文常量，不靠 clip 碰运气：「本仓库的活文档」只有 7 字（低于 schema 的 8 字下限），
//     补一句「一句话定位待生成」既满足 schema 又不编造项目内容。
export const FALLBACK_ONELINER = '本仓库的活文档（一句话定位待生成）';
export const FALLBACK_PAINPOINT = 'README 与项目描述都不是中文（回退版本不截取英文半句）：跑 lore home 让写手生成中文痛点。';

export function deterministicHomeSegments(material = {}) {
  const description = String(material?.description ?? '').trim();
  const readmePara = firstParagraph(material?.readme);
  const readmeIsChinese = hasCjk(readmePara);
  // 一句定位：description 是中文就用它；不是中文（英文 / 符号）则用中文回退句，绝不截英文半句。
  const oneLinerSource = description
    ? (hasCjk(description) ? description : FALLBACK_ONELINER)
    : (readmeIsChinese ? readmePara : FALLBACK_ONELINER);
  // 痛点：优先 README 首段（中文），其次中文 description；都没有中文材料时明说材料不是中文。
  const painPointSource = readmeIsChinese && readmePara !== description
    ? readmePara
    : (hasCjk(description) ? description
      : (!description && !readmePara ? PAINPOINT_MISSING : FALLBACK_PAINPOINT));
  return {
    oneLiner: fitSentence(ensureMin(oneLinerSource, 8, '（仓库名）'), 60),
    painPoint: fitSentence(ensureMin(painPointSource, 20, PAINPOINT_FILLER), 120),
    users: ['第一次读这个仓库的人', '维护这个仓库的开发者'],
    userFlow: FLOW_STEPS.userFlow.map((s) => ({ ...s })),
    dataFlow: FLOW_STEPS.dataFlow.map((s) => ({ ...s })),
  };
}

// ---------------------------------------------------------------------------
// 新鲜度检测（永远零 AI）：比 materialHash，把 stale / staleReason 写回 .home.json。
// finalize 默认（--no-ai）与 hook 的 sync refresh 都只走这里。
// ---------------------------------------------------------------------------
export function ensureHomeState({ loreDir, material, now = new Date(), warn = (m) => console.error(m) } = {}) {
  if (!loreDir) throw new Error('lore: ensureHomeState requires loreDir');
  if (!material) throw new Error('lore: ensureHomeState requires material');
  const hash = materialHash(material);
  const components = materialComponents(material);
  const cache = readHomeCache(loreDir);
  const at = (now instanceof Date ? now : new Date(now)).toISOString();

  if (!cache) {
    // 没有 .home.json：写确定性回退版本（零 AI），并标 stale（等人工「现在刷新」或自动档）。
    const data = {
      materialHash: hash,
      components,
      segments: deterministicHomeSegments(material),
      selectedDecisions: [],
      writer: null,
      fallback: true,
      stale: true,
      staleReason: ['missing'],
      generatedAt: null,
      checkedAt: at,
    };
    try { writeHomeCache(loreDir, data); }
    catch (e) { warn('lore: cannot write .home.json: ' + e.message); }
    return { stale: true, staleReason: ['missing'], materialHash: hash, data };
  }

  const recorded = cache.materialHash ?? null;
  const prevComponents = cache.components ?? null;
  const reasons = recorded === hash ? [] : (prevComponents ? changedComponents(prevComponents, components) : STALE_REASONS.slice());
  const data = {
    ...cache,
    version: HOME_CACHE_VERSION,
    materialHash: cache.materialHash ?? hash,
    components: prevComponents ?? components,
    selectedDecisions: cache.selectedDecisions ?? [],
    stale: reasons.length > 0,
    staleReason: reasons,
    checkedAt: at,
  };
  if (data.stale !== cache.stale || JSON.stringify(data.staleReason) !== JSON.stringify(cache.staleReason ?? [])) {
    try { writeHomeCache(loreDir, data); }
    catch (e) { warn('lore: cannot update .home.json: ' + e.message); }
  }
  return { stale: data.stale, staleReason: data.staleReason, materialHash: hash, data: readHomeCache(loreDir) ?? data };
}

// ---------------------------------------------------------------------------
// 生成（唯一花 AI 的入口）：缓存命中 → 零调用；失败 / 校验不过 / 防编造不过 / 越界 → 确定性回退。
// 调用方（lib/home.js / lib/sync.js / lib/runner.js）负责记账与退避（failures 三档）。
// ---------------------------------------------------------------------------
export class HomeSegmentError extends Error {
  constructor(reasonKind, message, detail = null) {
    super('lore: home segments rejected (' + reasonKind + '): ' + message);
    this.name = 'HomeSegmentError';
    this.reasonKind = normalizeReasonKind(reasonKind);
    this.detail = detail;
  }
}

function writerOf(result, backend) {
  const requested = result?.requestedModel ?? null;
  const actual = result?.actualModel ?? null;
  const replacement = result?.modelReplacement;
  let replaced = false;
  if (typeof replacement === 'string' && replacement.trim()) {
    replaced = String(modelLabel(requested) ?? '') !== String(modelLabel(replacement) ?? '');
  } else if (replacement === true) replaced = true;
  return {
    backend: backend?.name ?? null,
    requested: modelLabel(requested),
    actual: modelLabel(actual),
    replaced,
  };
}

// generateHome({ loreDir, repoRoot, backend, map, atoms, confirmations, material, now, timeoutMs, onAttempt })
// → { ok, cacheHit, attempts, segments, writer, materialHash, stale, failure?, wrote }
// 两段式（计划 §7.42-A）：第 1 次照常「写人话」；**只有**中文覆盖率类失败（schema 通过、拉丁闸通过）
// 才自动重试一次，prompt 换成「复用材料原句」强版本。拉丁词元（假标识符 / 路径 / 版本号）不参与
// 重试判据——回退原句也救不了，直接拒收。两次都不过才拒收（并留 C 的可放行候选）。
// 每次真实调用都通过 onAttempt 上报一行读数（attempt / ok / ms / backend / reusePrompt），
// 调用方据此**逐 attempt** 记成本账（两次调用 = 两行，不是只留最后一行）。
export async function generateHome({
  loreDir, repoRoot, backend, map = null, atoms = [], confirmations = [],
  material = null, now = new Date(), timeoutMs = 1_200_000,
  onAttempt = null, warn = (m) => console.error(m),
} = {}) {
  if (!loreDir) throw new Error('lore: generateHome requires loreDir');
  if (!repoRoot) throw new Error('lore: generateHome requires repoRoot');
  if (!backend || typeof backend.rewriteSegments !== 'function') {
    throw new Error('lore: generateHome requires a backend with rewriteSegments()');
  }
  const mat = material ?? buildHomeMaterial({ repoRoot, map, atoms, confirmations });
  const hash = materialHash(mat);
  const components = materialComponents(mat);
  const cache = readHomeCache(loreDir);
  const at = (now instanceof Date ? now : new Date(now)).toISOString();

  // 缓存命中（材料没变 + 上次是真生成而非回退 + 四个必需字段都在）→ 零 AI 调用。
  if (cache && !cache.fallback && cache.materialHash === hash && cache.segments && validateHomeSegments(cache.segments).ok) {
    const data = { ...cache, materialHash: hash, components, stale: false, staleReason: [], checkedAt: at };
    if (cache.stale === true) {
      try { writeHomeCache(loreDir, data); } catch { /* 读侧已可渲染；写失败不挡返回 */ }
    }
    // 当前缓存已经是真生成结果 → 上一次拒收留下的候选不再有意义（人工放行入口靠失败横幅出现）。
    clearHomeReject(loreDir, { warn });
    return {
      ok: true, cacheHit: true, attempts: 0, segments: cache.segments, writer: cache.writer ?? null,
      materialHash: hash, stale: false, wrote: false,
    };
  }

  let failure = null;
  let segments = null;
  let writer = null;
  let attempts = 0;
  // 最近一次「schema 合法、只被防编造拒收」的候选段落：C 的人工放行要用它（见 lib/sync.js 的 acceptHomeReject）。
  let candidate = null;
  const codeRoots = (() => { try { return readCodeRoots(loreDir); } catch { return []; } })();
  let before = null;
  try { before = snapshotRepo(repoRoot, { codeRoots }); }
  catch (e) { throw new Error('lore: cannot fingerprint repo before home generation: ' + e.message); }

  const notifyAttempt = (info) => {
    if (typeof onAttempt !== 'function') return;
    try { onAttempt(info); } catch { /* 记账是证据，不是生成前提：回调抛错不影响生成 */ }
  };

  // 单次调用 + 同口径校验（schema → 防编造）。成功返回段落与署名；失败抛 HomeSegmentError，
  // 且「仅防编造拒收」时把候选段落挂在 error.candidate 上（C 的人工放行要用）。
  const attemptOnce = async ({ reusePrompt }) => {
    attempts += 1;
    const attempt = attempts;
    const startedAt = Date.now();
    const base = buildHomePrompt({ material: mat, reusePrompt });
    const provider = backend.supportsSchema === false ? base + '\n\n' + buildHomeBlocksGuide() : base;
    let raw;
    try {
      raw = await backend.rewriteSegments({
        page: { id: HOME_PAGE_ID, module: HOME_PAGE_ID },
        repoRoot,
        prompt: provider,
        schema: HOME_OUTPUT_SCHEMA,
        timeoutMs,
      });
    } catch (e) {
      notifyAttempt({ attempt, ok: false, ms: Date.now() - startedAt, backend: backend?.name ?? null, reusePrompt });
      // 把「已经试到第几次」带回调用方：失败账 / 返回值要知道这是一次真实调用（不是零调用）。
      if (e && typeof e === 'object') e.attempts = attempt;
      throw e;
    }
    try {
      const text = typeof raw === 'string' ? raw : String(raw?.text ?? '');
      const parsed = parseHomeSegments(text);
      const validated = validateHomeSegments(parsed);
      if (!validated.ok) throw new HomeSegmentError('schema-invalid', validated.errors.join('; '), validated.errors);
      const issues = antiFabricationIssues(validated.value, { corpus: mat.corpus });
      if (issues.length) {
        // 最多 10 段：拉丁词元「逐字不中」或中文「未覆盖片段」（连续未覆盖字符合并），
        // 比逐词清单可读——一眼能判断是真编造还是语料缺信息。阈值按字段口径显示。
        const detail = issues.slice(0, CJK_FRAGMENT_LIMIT).map((i) => i.field + ': '
          + (i.kind === 'cjk'
            ? '未覆盖「' + i.token + '」（' + Math.round(i.uncoveredRate * 100) + '% > ' + Math.round(cjkFieldMaxFor(i.field) * 100) + '%）'
            : i.token));
        const err = new HomeSegmentError('anti-fabrication', 'untraceable token(s) / uncovered fragment(s): ' + detail.join('; '), issues);
        // 候选（schema 合法、仅被防编造拒收）留给人工放行；没有候选的失败（schema / 空输出）不伪造候选。
        err.candidate = { segments: validated.value, issues };
        throw err;
      }
      notifyAttempt({ attempt, ok: true, ms: Date.now() - startedAt, backend: backend?.name ?? null, reusePrompt });
      return { value: validated.value, writer: writerOf(raw, backend) };
    } catch (e) {
      notifyAttempt({ attempt, ok: false, ms: Date.now() - startedAt, backend: backend?.name ?? null, reusePrompt });
      throw e;
    }
  };

  try {
    try {
      const first = await attemptOnce({ reusePrompt: false });
      segments = first.value;
      writer = first.writer;
    } catch (firstError) {
      if (firstError && firstError.candidate) candidate = firstError.candidate;
      // 只有「中文覆盖率超阈值」这一种可救：schema 通过 ∧ issues 全是 cjk ∧ 至少一条。
      // 出现拉丁词元（假标识符 / 路径 / 版本号）→ 不重试，直接按现有逻辑拒收。
      const cjkOnly = firstError instanceof HomeSegmentError
        && firstError.reasonKind === 'anti-fabrication'
        && Array.isArray(firstError.detail)
        && firstError.detail.length > 0
        && firstError.detail.every((issue) => issue && issue.kind === 'cjk');
      if (!cjkOnly) throw firstError;
      // 第 2 次：prompt 换「复用材料原句」强版本（摘句/拼接、不改写专有名词、宁可短）。
      const second = await attemptOnce({ reusePrompt: true });
      segments = second.value;
      writer = second.writer;
    }
  } catch (e) {
    if (e && e.candidate) candidate = e.candidate;
    failure = {
      reasonKind: reasonKindFromError(e),
      message: String(e?.message ?? e),
      attempts,
      // 防编造拒收时把 issues 原样带回（refreshHome 的失败账 / 页面片段清单 / C 的 reject 文件同源）。
      ...(candidate ? { issues: candidate.issues } : {}),
    };
  } finally {
    // 越界闸：无论成功失败都要验（--permission off 不是只读，模型可能已经写过盘）。
    try {
      const after = snapshotRepo(repoRoot, { codeRoots });
      assertNoBoundaryChange(before, after);
    } catch (e) {
      if (!failure) failure = { reasonKind: reasonKindFromError(e), message: String(e?.message ?? e) };
    }
  }

  if (!failure) {
    // 生成成功（含第 2 次「复用原句」成功）→ 清掉上一次拒收留下的候选（计划 §7.42-C）。
    clearHomeReject(loreDir, { warn });
    const data = {
      materialHash: hash, components, segments,
      selectedDecisions: cache?.selectedDecisions ?? [],   // 屏 4 由 lib/home.js 的确定性规则单独重算
      writer, fallback: false, stale: false, staleReason: [],
      generatedAt: at, checkedAt: at,
    };
    try { writeHomeCache(loreDir, data); }
    catch (e) { warn('lore: cannot write .home.json: ' + e.message); }
    return { ok: true, cacheHit: false, attempts, segments, writer, materialHash: hash, stale: false, wrote: true, data };
  }

  // 防编造拒收（含两次都没过）：把这次的候选段落落盘，供人工放行（计划 §7.42-C）。
  // 只有「schema 合法、仅被防编造拒收」的候选才写——schema 不合法的输出没有可放行的正文。
  if (failure.reasonKind === 'anti-fabrication' && candidate) {
    try {
      writeHomeReject(loreDir, {
        materialHash: hash,
        segments: candidate.segments,
        issues: candidate.issues,
        backend: backend?.name ?? null,
        at,
      });
    } catch (e) {
      warn('lore: cannot write home-reject.json: ' + e.message);
    }
  }

  // 回退到确定性版本：页面照常可读；失败事实（档位 / 原因 / 建议）留在 .home.json 里，
  // 供 failures 账与 GET /api/failures 报告——绝不静默。
  const tier = classifyFailure(failure.reasonKind);
  const data = {
    materialHash: hash, components,
    segments: deterministicHomeSegments(mat),
    selectedDecisions: cache?.selectedDecisions ?? [],
    writer: null, fallback: true, stale: false, staleReason: [],
    generatedAt: cache?.generatedAt ?? null,
    checkedAt: at,
    failure: { reasonKind: failure.reasonKind, tier, message: failure.message, advice: failureAdvice(tier, failure.reasonKind) },
  };
  try { writeHomeCache(loreDir, data); }
  catch (e) { warn('lore: cannot write .home.json after failure: ' + e.message); }
  return {
    ok: false, cacheHit: false, attempts, segments: data.segments, writer: null,
    materialHash: hash, stale: false, wrote: true, failure, data,
    // C 的人工放行候选（schema 合法、仅被防编造拒收）——没有候选时为 null，绝不伪造。
    rejected: failure.reasonKind === 'anti-fabrication' && candidate ? candidate : null,
  };
}
