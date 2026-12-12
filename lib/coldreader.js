// lib/coldreader.js —— P3 冷读者小测：AI 只复述，判红由确定性规则做（规格 §9）。
//
// 读者拿到的只有「框架切片 + 本页四段」，不读源码；输出
// {recap, confusing[], analogyRisk}。判红规则（可解释、可复现；2026-12-05 owner 裁决）：
//   ① 复述里冒出本页术语表之外的词（1 条即红，不看条数）；
//   ② confusing ≥ 3 条（1–2 条只记 warn + 改进清单，不算失败）；
//   ③ analogyRisk 非 none，却与页面 breaksAt 没有共同 token（声称的风险没被页面写明的限制覆盖）。
// 档位由 config 的 coldReader.enforce 决定（默认 false = 规格 §9 的「首版只报 warn」）：
//   false：判红（failed）只记 warn（复述 + confusing 清单），绝不写 blocked，也不进 lint 的 passed 判定；
//   true ：同一页连续 2 次 failed → blocked（停下来等人，sync 不再自动重写）。
//   `confusing` 1–2 条的页在两档下都只是 'warn'（改进清单）：不累计失败、不 blocked、不进工单。
// 豁免（waived + 理由）不累计、不 blocked。
// gates.json 的失败记录是对象 { status: 'warn'|'blocked', recap, confusing }；成功仍是 'pass'
// （旧消费者按字符串读 pass；失败的两类按对象区分，sync / lint 都按 status 消费）。
//
// 本文件同时是「页面 → 冷读者可读内容」的唯一读取点（CLI 不复制解析规则）：
//   · readColdReadPage：从 .lore/wiki 下的页面正文（8 个编号节）取四段（01 / 02 / 03 / 06）；
//   · readColdReadHome：首页切片 = wiki/HOME.md（标题 + 一句话）+ map.json 路线前 N 步的摘要。
// 首页没有类比段，故首页只判①（词表取「首页 + 路线前 N 步各页」的术语并集）与②；
// 规则③只对带类比段的页面生效（checkAnalogy）。
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { isCodeSymbolTerm, moduleNameIndex, readGates, writeGates } from './lint.js';
import { isRetryableSchemaFailure, termsForPage } from './write.js';
import { parseFrontmatter } from './manifest.js';
import { pageRelFor } from './assemble.js';
import { parseConfigColdReaderEnforce, DEFAULT_COLD_READER_ENFORCE } from './config.js';
// tour[].module 归一：旧 map.json 的 module 可能是模块对象（唯一实现见 lib/mapload.js），
// 读路线前先过这一道，别让对象的 String() 变成 "[object Object]" 混进提示词/判据。
import { normalizeMapTour } from './mapload.js';

export const COLD_READER_SCHEMA = {
  type: 'object',
  required: ['recap', 'confusing', 'analogyRisk'],
  additionalProperties: false,
  properties: {
    recap: { type: 'string', maxLength: 100 },
    confusing: { type: 'array', items: { type: 'string' } },
    analogyRisk: { type: 'string' },
  },
};

export const BLOCKED_AFTER_FAILURES = 2;
// 判红门槛（owner 2026-12-05 裁决）：confusing ≥ 3 条才算失败；1–2 条只记改进清单。
export const CONFUSING_FAIL_THRESHOLD = 3;
export const COLD_READER_GATE = 'cold-reader';
// 首页在 gates.json 里的页键（首页不是 map 模块，sync 不会拿它排队；lint 只把它当一条 cold-reader 欠账）。
export const COLD_READER_HOME_ID = 'HOME';

// 冷读者档位：缺配置 = 默认 warn-only（DEFAULT_COLD_READER_ENFORCE）；配置非法直接抛错，
// 由 CLI / sync 当显式失败报出来（绝不静默回落到「看起来没配置」）。
export function readColdReaderEnforce(loreDir) {
  const p = join(loreDir, 'config.yml');
  if (!existsSync(p)) return DEFAULT_COLD_READER_ENFORCE;
  return parseConfigColdReaderEnforce(readFileSync(p, 'utf8'));
}

const BT = String.fromCharCode(96);
const FENCE = BT.repeat(3);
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

function containsTerm(text, term) {
  const isWord = ch => /[A-Za-z0-9_$]/.test(ch);
  let from = 0;
  while (true) {
    const i = text.indexOf(term, from);
    if (i === -1) return false;
    const before = i === 0 ? '' : text[i - 1];
    const after = text[i + term.length] ?? '';
    if (!isWord(before) && !isWord(after)) return true;
    from = i + 1;
  }
}

function normalizeRisk(risk) {
  const s = String(risk ?? '').trim();
  if (!s) return '';
  if (/^(?:none|n\/a|null|无|没有|暂无|无风险)$/i.test(s)) return '';
  return s;
}

// 共同 token：英文词（≥2 字符）+ 中文二元组。用来判断「读者说的风险」和
// 「页面写明的失效点」是不是同一处；完全无交集 = 页面没覆盖读者看到的风险。
function tokensOf(text) {
  const out = new Set();
  for (const w of String(text ?? '').toLowerCase().match(/[a-z0-9_]+/g) ?? []) {
    if (w.length >= 2) out.add(w);
  }
  for (const seg of String(text ?? '').match(/[\u4e00-\u9fff]+/g) ?? []) {
    for (let i = 0; i + 2 <= seg.length; i++) out.add(seg.slice(i, i + 2));
  }
  return out;
}

function sharesToken(a, b) {
  const A = tokensOf(a);
  for (const t of tokensOf(b)) if (A.has(t)) return true;
  return false;
}

// 纯判定：输入是冷读者的输出与本页/术语表，输出 {ok, failed, reasons[], improvements[], outside[]}。
//   ok       = 完全干净（无 hard 红、无 confusing）→ status 'pass'；
//   failed   = 任一 hard 红（术语越界 / confusing ≥ 3 条 / 类比矛盾）→ status 'failed'（enforce 档连续 2 次 → blocked）；
//   !ok && !failed = confusing 1–2 条 → status 'warn'（只记改进清单，不算失败）。
// allowedPageIds：复述里允许出现的术语页（缺省 = 本页）。首页切片传「首页 + 路线前 N 步」，
// checkAnalogy=false：没有类比段的页不套规则③（否则任何 risk 都会因「没有 breaksAt」被判红）。
// map：术语闸 2026-12-05 收紧后的同口径排除——代码符号（isCodeSymbolTerm）与「有自己页面的
// 模块名」（moduleNameIndex）不算行话，冷读者复述里出现它们不判红（模块名点进去就是解释）。
// 路径类术语不进这里：术语候选抽取已滤掉路径（规格 §9 ③），glossary 里不会有它们。
export function judgeColdRead(result, { page = {}, glossary = null, allowedPageIds = null, checkAnalogy = true, map = null } = {}) {
  const recap = typeof result?.recap === 'string' ? result.recap : '';
  const confusing = Array.isArray(result?.confusing) ? result.confusing.map(x => String(x ?? '')).filter(x => x.trim()) : [];
  const analogyRisk = typeof result?.analogyRisk === 'string' ? result.analogyRisk.trim() : '';
  const hardReasons = [];
  const pageId = String(page.id ?? page.module ?? '');
  const ids = (Array.isArray(allowedPageIds) && allowedPageIds.length ? allowedPageIds : [pageId])
    .map(x => String(x ?? '')).filter(Boolean);
  const pageTerms = new Set();
  for (const id of ids) for (const t of termsForPage(glossary, id)) pageTerms.add(t.term);
  const allTerms = (glossary?.terms ?? []).map(t => t && t.term).filter(Boolean);
  const moduleNames = map ? moduleNameIndex(map) : new Map();
  const isJargon = term => !isCodeSymbolTerm(term) && !moduleNames.has(String(term ?? '').toLowerCase());
  const outside = [...new Set(allTerms.filter(t => !pageTerms.has(t) && isJargon(t) && containsTerm(recap, t)))].sort();
  if (outside.length) hardReasons.push('复述冒出本页术语表之外的词：' + outside.join('、'));
  const confusingIsFailure = confusing.length >= CONFUSING_FAIL_THRESHOLD;
  if (confusingIsFailure) {
    hardReasons.push('confusing ' + confusing.length + ' 条（≥' + CONFUSING_FAIL_THRESHOLD + '）：' + confusing.join('；'));
  }
  if (checkAnalogy) {
    const breaksAt = String(page.analogy?.breaksAt ?? page.breaksAt ?? '').trim();
    const risk = normalizeRisk(analogyRisk);
    if (risk && !breaksAt) hardReasons.push('analogyRisk 非空但页面没有 breaksAt');
    else if (risk && breaksAt && !sharesToken(risk, breaksAt)) {
      hardReasons.push('analogyRisk 与 breaksAt 矛盾：风险「' + risk + '」未被 breaksAt「' + breaksAt + '」覆盖');
    }
  }
  // 改进清单（1–2 条 confusing）：记录但不算失败。
  const improvements = !confusingIsFailure && confusing.length > 0
    ? ['confusing ' + confusing.length + ' 条（<' + CONFUSING_FAIL_THRESHOLD + '，仅记改进清单）：' + confusing.join('；')]
    : [];
  const failed = hardReasons.length > 0;
  return {
    ok: !failed && confusing.length === 0,
    failed,
    reasons: [...hardReasons, ...improvements],
    hardReasons,
    improvements,
    outside,
    confusing,
    analogyRisk: normalizeRisk(analogyRisk) || 'none',
  };
}

function buildPrompt(page, map) {
  const pageId = String(page.id ?? page.module ?? '');
  const module = (map?.modules ?? []).find(m => m && m.id === pageId) ?? null;
  const tour = (normalizeMapTour(map)?.tour ?? []).find(t => t && t.module === pageId) ?? null;
  const lines = [
    '你是一个完全不了解这个仓库的冷读者。只读下面的框架切片与本页四段，不读源码、不查文件。',
    '请输出 JSON：{"recap":"不超过 100 字的复述","confusing":["读不懂/可疑的地方"],"analogyRisk":"这个比方可能让人误解什么；没有就写 none"}',
    '不要解释、不要 markdown 围栏。',
    '',
    '## 框架切片',
    '- 模块：' + pageId,
    '- 层：' + (module?.layerName ?? '未知层'),
    '- 路线：' + (tour ? '第 ' + tour.step + ' 步' : '不在路线里'),
    '- 它用谁：' + ((module?.downstream ?? []).join('、') || '无'),
    '- 谁用它：' + ((module?.upstream ?? []).join('、') || '无'),
    '',
    '## 本页四段',
    '- summary：' + String(page.summary ?? ''),
    '- 类比：' + String(page.analogy?.metaphor ?? ''),
    '- 这个比方在哪里不成立：' + String(page.analogy?.breaksAt ?? ''),
    '- 30 秒看懂：' + String(page.thirtySeconds ?? ''),
  ];
  if (Array.isArray(page.pitfalls) && page.pitfalls.length) {
    lines.push('- 坑与边界：' + page.pitfalls.join('；'));
  }
  return lines.join('\n');
}

// 首页的「读者能看到的框架切片」：wiki/HOME.md 的标题 / 一句话 + map.json 路线前 N 步的摘要。
// 首页没有 01–08 四段，故不套 buildPrompt（不伪造本页四段）。
export function buildHomePrompt({ title = 'Home', summary = '', steps = [], layers = [], map = null } = {}) {
  const modules = Array.isArray(map?.modules) ? map.modules.length : 0;
  const edges = Array.isArray(map?.edges) ? map.edges.length : 0;
  const unresolved = Array.isArray(map?.unresolved) ? map.unresolved.length : 0;
  const lines = [
    '你是一个完全不了解这个仓库的冷读者。只读下面的框架切片，不读源码、不查文件。',
    '请输出 JSON：{"recap":"不超过 100 字的复述","confusing":["读不懂/可疑的地方"],"analogyRisk":"这个比方可能让人误解什么；没有就写 none"}',
    '不要解释、不要 markdown 围栏。',
    '',
    '## 读者能看到的首页',
    '- 标题：' + title,
    '- 一句话：' + (summary || '（首页没写一句话定位）'),
  ];
  if (modules) {
    lines.push('- 统计：模块 ' + modules + ' · 依赖边 ' + edges + (unresolved ? ' · 未解析 ' + unresolved : ''));
  }
  // 首页的「三层模块」栏（HOME.md 原文的 ### 层名（N））——读者在首页看得到，切片也要给。
  if (layers.length) lines.push('- 三层模块：' + layers.join(' · '));
  lines.push('', '## 路线（前 ' + steps.length + ' 步）');
  for (const s of steps) {
    const bits = [];
    // tour.why 本来就是「层 · 扇入 · 一句话」模板句：有 why 就不再重复层名。
    if (s.why) bits.push(s.why);
    else if (s.layerName) bits.push(s.layerName);
    lines.push(String(s.step) + '. ' + s.module
      + (bits.length ? '（' + bits.join(' · ') + '）' : '')
      + (s.summary ? ' —— ' + s.summary : ''));
  }
  return lines.join('\n');
}

// ---- 页面正文 → 冷读者可读内容（8 个编号节的页面，取 01 / 02 / 03 / 06） ----

const SECTION_HEAD_RE = /^##[ \t]+(\d{2})[ \t]+[^\r\n]*$/gm;

function splitPageSections(body) {
  const found = [];
  let m;
  while ((m = SECTION_HEAD_RE.exec(body))) found.push({ num: m[1], start: m.index, end: SECTION_HEAD_RE.lastIndex });
  const out = {};
  for (let i = 0; i < found.length; i++) {
    const cur = found[i];
    const stop = i + 1 < found.length ? found[i + 1].start : body.length;
    out[cur.num] = body.slice(cur.end, stop).trim();
  }
  return out;
}

function firstNonEmptyLine(text) {
  for (const line of String(text ?? '').split(/\r?\n/)) {
    const t = line.trim();
    if (t) return t;
  }
  return '';
}

// 解析 assemble 产出的页面：frontmatter 的 summary + 02 的比喻 / 失效点 + 03 正文 + 06 的坑清单。
// 02 的段落可能折行：按空行切段后各自压平，再判断哪段是比喻、哪段是「这个比方在哪里不成立」。
export function parseColdReadPageText(markdown, pageId = '') {
  const { data, body } = parseFrontmatter(String(markdown ?? ''));
  const sections = splitPageSections(body);
  const summary = String(data.summary ?? '').trim() || firstNonEmptyLine(sections['01'] ?? '');
  let metaphor = '';
  let breaksAt = '';
  const paragraphs = String(sections['02'] ?? '').split(/\r?\n\s*\r?\n/).map(p => p.trim()).filter(Boolean);
  for (const para of paragraphs) {
    const flat = para.replace(/\r?\n/g, ' ').trim();
    if (/^这个比方在哪里不成立/.test(flat)) {
      breaksAt = flat.replace(/^这个比方在哪里不成立[：:]\s*/, '').trim();
    } else if (!metaphor) {
      metaphor = flat.replace(/^\*\*/, '').replace(/\*\*$/, '').trim();
    }
  }
  const pitfalls = String(sections['06'] ?? '').split(/\r?\n/)
    .map(l => l.trim())
    .filter(l => l.startsWith('- '))
    .map(l => l.slice(2).trim())
    .filter(Boolean);
  return {
    id: String(data.module ?? pageId ?? ''),
    summary,
    analogy: { metaphor, breaksAt },
    thirtySeconds: String(sections['03'] ?? '').trim(),
    pitfalls,
  };
}

function listWikiMarkdown(dir, out = []) {
  let entries = [];
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const entry of entries.slice().sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
    if (entry.name.startsWith('.')) continue;
    const abs = join(dir, entry.name);
    if (entry.isDirectory()) listWikiMarkdown(abs, out);
    else if (entry.isFile() && entry.name.endsWith('.md')) out.push(abs);
  }
  return out;
}

// 页 id → 磁盘文件：模块 id（lib/cli.js）、页面相对路径（component/x.md）与 frontmatter.module 都认。
export function resolveColdReadPageFile({ loreDir, pageId } = {}) {
  const id = String(pageId ?? '').trim();
  if (!id) throw new Error('lore: coldread requires a page id');
  const wikiDir = join(loreDir, 'wiki');
  if (!existsSync(wikiDir)) throw new Error('lore: no wiki at ' + wikiDir + ' — run "lore sync finalize" first');
  const relOf = abs => relative(wikiDir, abs).split(sep).join('/');
  if (id.endsWith('.md')) {
    const direct = join(wikiDir, id);
    if (existsSync(direct)) return { abs: direct, rel: relOf(direct) };
  }
  try {
    const rel = pageRelFor(id);                       // 模块 id → component/<slug>.md
    const abs = join(wikiDir, rel);
    if (existsSync(abs)) return { abs, rel };
  } catch { /* 不安全的 id（../ 等）：不做路径拼接，退回扫描 */ }
  for (const abs of listWikiMarkdown(wikiDir)) {
    const rel = relOf(abs);
    if (rel === id || rel.replace(/\.md$/, '') === id) return { abs, rel };
    let data = {};
    try { data = parseFrontmatter(readFileSync(abs, 'utf8')).data; } catch { continue; }
    if (String(data.module ?? '') === id) return { abs, rel };
  }
  throw new Error('lore: page "' + id + '" not found under ' + wikiDir
    + '（可用模块 id（如 lib/cli.js）、页面路径或 --home）');
}

function pageSummaryOf(loreDir, pageId) {
  try {
    const { abs } = resolveColdReadPageFile({ loreDir, pageId });
    return String(parseFrontmatter(readFileSync(abs, 'utf8')).data.summary ?? '').trim();
  } catch { return ''; }
}

// --page：读该页正文（8 节），取冷读者可见的四段。页面没有 01/02/03 内容 → 明确报错（不拿空页去问读者）。
export function readColdReadPage({ loreDir, pageId } = {}) {
  const { abs, rel } = resolveColdReadPageFile({ loreDir, pageId });
  const page = parseColdReadPageText(readFileSync(abs, 'utf8'), String(pageId ?? '').trim());
  if (!page.summary && !page.analogy.metaphor && !page.thirtySeconds) {
    throw new Error('lore: page "' + pageId + '" has no readable four segments (01/02/03) — run "lore sync finalize" first');
  }
  return { page, rel };
}

// --home：读 wiki/HOME.md（标题 + 一句话）与 map.json 路线前 max 步的摘要，构造首页切片。
// 术语白名单 = 首页 + 这 N 步各页（读者看过的就是这几页）。
export function readColdReadHome({ loreDir, map = null, max = 3 } = {}) {
  const homePath = join(loreDir, 'wiki', 'HOME.md');
  if (!existsSync(homePath)) {
    throw new Error('lore: HOME page missing at ' + homePath + ' — run "lore sync finalize" first');
  }
  const { data, body } = parseFrontmatter(readFileSync(homePath, 'utf8'));
  const title = String(data.title ?? '').trim() || 'Home';
  const summary = String(data.summary ?? '').trim();
  // HOME.md 的「三层模块」小节：### 入口层（8） → 「入口层 8」
  const layers = [];
  for (const m of String(body).matchAll(/^###[ \t]+([^\r\n（(]+?)[ \t]*[（(](\d+)[）)]/gm)) {
    layers.push(m[1].trim() + ' ' + m[2]);
  }
  const tour = (normalizeMapTour(map)?.tour ?? []).filter(t => t && t.module);
  if (!tour.length) {
    throw new Error('lore: map.json has no tour — run "lore map" first, or use --page <id>');
  }
  const steps = tour.slice(0, max).map(t => {
    const module = (map?.modules ?? []).find(m => m && m.id === t.module) ?? null;
    return {
      step: t.step,
      module: String(t.module),
      why: String(t.why ?? ''),
      layerName: String(module?.layerName ?? ''),
      summary: pageSummaryOf(loreDir, t.module),
    };
  });
  const page = { id: COLD_READER_HOME_ID, title, summary, analogy: null, thirtySeconds: '', pitfalls: [] };
  return {
    page,
    steps,
    allowedPageIds: [COLD_READER_HOME_ID, ...steps.map(s => s.module)],
    prompt: buildHomePrompt({ title, summary, steps, layers, map }),
  };
}

function parseColdRead(text) {
  const json = tryJson(stripFences(text));
  if (!json || typeof json !== 'object' || Array.isArray(json)) {
    throw new Error('lore: cold reader output is not a JSON object');
  }
  if (typeof json.recap !== 'string') throw new Error('lore: cold reader output missing string recap');
  if (!Array.isArray(json.confusing)) throw new Error('lore: cold reader output missing array confusing');
  if (typeof json.analogyRisk !== 'string') throw new Error('lore: cold reader output missing string analogyRisk');
  return { recap: json.recap, confusing: json.confusing.map(x => String(x)), analogyRisk: json.analogyRisk };
}

// 冷读者输出不合格（mcode 的 --output-schema 拒绝 / 文本不是 JSON）→ 带一条「上次错在哪」重试一次。
// 只重试 schema / 解析类失败；网络 / 超时 / 后端不可用一律不重试（换措辞也读不出来，只白花钱）。
function isRetryableColdFailure(error) {
  if (isRetryableSchemaFailure(error)) return true;
  return /cold reader output (?:is not a JSON object|missing)/.test(String(error?.message ?? error));
}

function retryNoticeOf(error) {
  return [
    '上一次输出没有通过校验：' + String(error?.message ?? error),
    'recap 必须硬性 ≤ 100 个字符（含标点，中文按 1 个字算）：宁可只写一两句话，也绝不能超过 100。',
    '只回一个 JSON 对象，字段固定为 recap / confusing / analogyRisk，不要解释、不要围栏。',
  ].join('\n');
}

async function askColdReader({ page, map, glossary, backend, repoRoot = null, prompt = null, retryNotice = null }) {
  if (!backend) throw new Error('lore: runColdReader requires a writer backend');
  const base = prompt ?? buildPrompt(page, map);
  const text = retryNotice ? base + '\n\n## 上一次的问题\n' + retryNotice : base;
  let result;
  if (typeof backend.coldRead === 'function') {
    result = await backend.coldRead({ page, map, glossary, prompt: text, schema: COLD_READER_SCHEMA });
  } else if (typeof backend.rewriteSegments === 'function') {
    result = await backend.rewriteSegments({
      page: { id: String(page.id ?? page.module ?? '') }, repoRoot, prompt: text, schema: COLD_READER_SCHEMA,
    });
  } else {
    throw new Error('lore: backend cannot run a cold read (need coldRead() or rewriteSegments())');
  }
  return parseColdRead(typeof result === 'string' ? result : String(result?.text ?? ''));
}

// runColdReader({page, map, glossary, backend, loreDir?, now?, prompt?, allowedPageIds?, checkAnalogy?, enforce?})
// 返回 {recap, confusing, analogyRisk, passed, failed, reasons, improvements, failures, blocked, waived, status, enforce, gate}。
// loreDir 给出时把结果写进 .lore/.state/gates.json 的 pages[<id>].cold_reader：
//   成功 'pass'；
//   { status: 'warn', soft: true, … } = confusing 1–2 条（改进清单，不是失败）；
//   { status: 'failed'|'blocked', … } = 判红（enforce=true 时连续 2 次 failed → blocked）。
//   旧 gates 里没有 failed 状态的 { status:'warn' } 记录仍按失败读（sync 靠 soft 缺失区分新旧）。
// enforce 缺省 = 读 loreDir 的 config.yml（coldReader.enforce，默认 false）；不给 loreDir 时按 false。
// 不给 loreDir 则只判定。prompt = 自定义框架切片（首页）；allowedPageIds / checkAnalogy 见 judgeColdRead。
export async function runColdReader({
  page = {}, map = null, glossary = null, backend = null, loreDir = null,
  now = new Date(), repoRoot = null, prompt = null, allowedPageIds = null, checkAnalogy = true,
  enforce = null,
} = {}) {
  const pageId = String(page.id ?? page.module ?? '').trim();
  if (!pageId) throw new Error('lore: runColdReader requires page.id');
  // 一次正常调用；输出不合格（schema / 解析）时带上次错误重试一次，attempts 如实回报。
  let read = null;
  let attempts = 0;
  let lastError = null;
  while (attempts < 2) {
    attempts++;
    try {
      read = await askColdReader({
        page, map, glossary, backend, repoRoot, prompt,
        retryNotice: attempts > 1 ? retryNoticeOf(lastError) : null,
      });
      break;
    } catch (e) {
      lastError = e;
      if (attempts >= 2 || !isRetryableColdFailure(e)) throw e;
    }
  }
  const judged = judgeColdRead(read, { page, glossary, allowedPageIds, checkAnalogy, map });
  const nowIso = now instanceof Date ? now.toISOString() : String(now);
  // enforce 缺省时按 loreDir 的配置决定档位；显式传值优先（测试 / 调用方注入）。
  const effectiveEnforce = (enforce === null || enforce === undefined)
    ? (loreDir ? readColdReaderEnforce(loreDir) : DEFAULT_COLD_READER_ENFORCE)
    : Boolean(enforce);

  if (!loreDir) {
    const status = judged.ok ? 'pass' : (judged.failed ? 'failed' : 'warn');
    return {
      ...read, attempts, passed: judged.ok, failed: judged.failed, reasons: judged.reasons,
      improvements: judged.improvements,
      failures: judged.failed ? 1 : 0, blocked: false, waived: false, status, enforce: effectiveEnforce, gate: null,
    };
  }

  const gates = readGates(loreDir);
  const prev = gates.pages[pageId] ?? {};
  const warningId = COLD_READER_GATE + ':' + pageId + ':' + COLD_READER_GATE;
  const prevWarning = prev.warnings && !Array.isArray(prev.warnings) ? prev.warnings[warningId] : null;
  const waived = Boolean(prevWarning && prevWarning.status === 'waived'
    && typeof prevWarning.reason === 'string' && prevWarning.reason.trim() !== '');
  const warnings = (prev.warnings && !Array.isArray(prev.warnings)) ? { ...prev.warnings } : {};

  let failures = 0;
  let blocked = false;
  let status;
  if (judged.ok) {
    status = 'pass';
    delete warnings[warningId];
  } else if (waived) {
    // 已人工豁免：保留处置记录，不累计、不 blocked。
    status = 'warn';
  } else if (!judged.failed) {
    // 1–2 条 confusing：只记 warn + 改进清单（不算失败）——不累计失败计数、不 blocked、不进工单。
    status = 'warn';
    delete warnings[warningId];
  } else {
    const prevFailures = Number.isFinite(Number(prev.failures)) ? Number(prev.failures) : 0;
    failures = prevFailures + 1;
    if (effectiveEnforce) {
      // enforce=true：连续 2 次 failed → blocked；首次 failed 只报 failed（不进 blocked）。
      blocked = failures >= BLOCKED_AFTER_FAILURES;
      status = blocked ? 'blocked' : 'failed';
    } else {
      // enforce=false（默认，规格 §9）：判红只记 failed，绝不写 blocked。
      blocked = false;
      status = 'failed';
    }
    // 新契约不把 cold-reader 写成 lint 的 unhandled warning：failed / warn 都不进 passed 判定；
    // blocked 由 cold_reader.status / blocked 字段交给 lint 与 sync 判定。
    delete warnings[warningId];
  }

  // 失败记录两类：failed（判红）/ blocked（enforce=true 的连续失败）；
  // 非失败的 warn = confusing 1–2 条的改进清单（soft:true 供 sync 区分新旧 gates 的 warn 语义）。
  const coldReader = status === 'pass'
    ? 'pass'
    : {
      status,
      recap: String(read.recap ?? ''),
      confusing: judged.ok ? [] : read.confusing,
      ...(status === 'warn' && !judged.failed ? { soft: true } : {}),
    };

  gates.pages[pageId] = {
    ...prev,
    cold_reader: coldReader,
    failures,
    blocked,
    reason: judged.ok ? null : (waived ? (prev.reason ?? prevWarning?.reason ?? '已豁免') : judged.reasons.join('；')),
    // 「进重写队列并把 confusing 喂回」：把读者卡住的原文留给 sync → write 的 instruction。
    confusing: judged.ok ? [] : read.confusing,
    recap: String(read.recap ?? ''),
    cold_reader_reasons: judged.ok ? [] : judged.reasons,
    at: nowIso,
    warnings,
  };
  writeGates(loreDir, gates);
  return {
    ...read,
    attempts,
    passed: judged.ok,
    failed: judged.failed,
    reasons: judged.reasons,
    improvements: judged.improvements,
    failures,
    blocked,
    waived,
    status,
    enforce: effectiveEnforce,
    gate: { cold_reader: status, failures, blocked },
  };
}
