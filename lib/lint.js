// lib/lint.js —— P3 闸门（重写）：五道确定性闸 + pitfalls 二次校验 + gates.json 处置记录。
//
// 依据：设计规格 §9（闸门表 / warn 语义）、§2.1-2（通过 = 无未处理 warning 且无 blocked）；
// 实施计划 §4.2 任务 2。P4b 已删除 mermaid / missing-diagram / missing-mechanism 与 theme-deep
// 旧轴检查（规格 §13 删除清单）；新页只走下面五道闸。
//
// 纪律：
//   · 确定性：判红规则只读页面 + map.json + glossary.json + 写页产物，不调 AI、不依赖时钟。
//   · 可解释：每条 warning 有稳定 id（同一条欠账跨次运行可被处置记录认领）与一句人话。
//   · 可复现：gates.json 每条 warning 的处置 = fixed / waived + 理由；没有记录一律算未处理。
//   · 失败不静默：map / glossary / gates 文件坏了都报到 summary，不静默当「没问题」。
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve, basename, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseFrontmatter, gitCurrentSha, makeCountCommitsSince } from './manifest.js';
import { stripTrailers } from './fold.js';
import { parseConfigCodeRoots, parseConfigDeep } from './config.js';
import { resolveConfiguredDeep, parseDeepEntry, groupDeepEntriesByPage } from './source.js';
import { readMap, charLength, listWriteArtifacts } from './write.js';
import { readGlossary, collectCandidates } from './glossary.js';
import { pageRelFor } from './assemble.js';
import { sliceSection } from './section.js';

function rootName(codeRoot) {
  return codeRoot.split('/').pop();
}

// 合法 component 页 id 集合 = code_roots 末段 + config.deep 声明的子模块（深度页是普通 component 页）
function legalIds(codeRoots, deep = {}, repoRoot = null) {
  const names = new Set(codeRoots.map(rootName));
  if (repoRoot) {
    const invalidRoots = new Set(resolveConfiguredDeep(repoRoot, codeRoots, deep).issues
      .filter(issue => issue.kind === 'deep-root-invalid')
      .map(issue => issue.deepRoot));
    for (const [deepRoot, { order }] of Object.entries(deep)) {
      if (!invalidRoots.has(deepRoot)) for (const mod of order ?? []) names.add(parseDeepEntry(mod).id);
    }
  } else {
    for (const [deepRoot, { order }] of Object.entries(deep)) {
      if (codeRoots.some(cr => deepRoot === cr || deepRoot.startsWith(`${cr}/`))) {
        for (const mod of order ?? []) names.add(parseDeepEntry(mod).id);
      }
    }
  }
  return names;
}

export function lintOrphans(pageIds, codeRoots, deep = {}, repoRoot = null) {
  const names = legalIds(codeRoots, deep, repoRoot);
  return pageIds.filter(id => !names.has(id));
}

export function lintMissing(pageIds, codeRoots, deep = {}, repoRoot = null) {
  const pages = new Set(pageIds);
  return [...legalIds(codeRoots, deep, repoRoot)].filter(c => !pages.has(c));
}

export function lintDeepConfig(repoRoot, codeRoots, deep = {}) {
  return resolveConfiguredDeep(repoRoot, codeRoots, deep).issues.map(issue => {
    if (issue.kind === 'deep-root-invalid') return {
      kind: 'invalid-root', deepRoot: issue.deepRoot,
      message: 'deep root must equal a code_root or be its child',
    };
    if (issue.kind === 'deep-source-missing') {
      if (issue.explicit) return {
        kind: 'missing-source', deepRoot: issue.deepRoot, mod: issue.mod, expected: issue.expected,
        message: `no supported source file found for ${issue.expected} (pinned file)`,
      };
      return {
        kind: 'missing-source', deepRoot: issue.deepRoot, mod: issue.mod,
        message: `no supported source file found for ${issue.deepRoot}/${issue.mod}`,
      };
    }
    if (issue.kind === 'deep-source-ambiguous') return {
      kind: 'ambiguous-source', deepRoot: issue.deepRoot, mod: issue.mod,
      candidates: issue.candidates,
      message: `multiple supported source files found for ${issue.deepRoot}/${issue.mod} — pin one: ${issue.candidates.map(c => c.split('/').pop()).join(' / ')}`,
    };
    if (issue.kind === 'deep-source-collision') return {
      kind: 'collision-source', deepRoot: issue.deepRoot, mod: issue.mod,
      conflictEntry: issue.conflictEntry,
      message: `"${issue.entry}" and "${issue.conflictEntry}" resolve to same page id — keep one`,
    };
    // 闭合集：上游 resolveConfiguredDeep 只产上面四种 kind。新增 kind 会在此显式失败而非静默误标。
    throw new Error(`lintDeepConfig: unknown deep issue kind "${issue.kind}"`);
  });
}

function componentPages(wikiDir) {
  const dir = join(wikiDir, 'component');
  let files = [];
  try {
    files = readdirSync(dir, { withFileTypes: true })
      .filter(e => e.isFile() && e.name.endsWith('.md'))
      .map(e => e.name).sort();
  } catch { return []; }
  return files.map(f => {
    const { data } = parseFrontmatter(readFileSync(join(dir, f), 'utf8'));
    // P2 起页面身份 = map 的模块 id（frontmatter.module）；旧页没有 module 时回退到文件名。
    const id = (typeof data.module === 'string' && data.module.trim()) ? data.module.trim() : basename(f, '.md');
    return { id, code_sha: data.code_sha ?? '' };
  });
}

// 每页源范围（与 planSync/finalize 同一口径）：鸟瞰页 = 整个 code_root；深度页 = resolver 找到的源文件。
// 未知页（孤儿）不在表内 → 调用方兜底成全仓口径（pathspec 缺省）。
// 跨 root 同基名（m3_nlp/pipeline.py + m4_report/pipeline.py → 同一页）→ 源范围取并集，
// 不可 last-wins 覆盖：漏一个源 = 那个源改动时该页不报脏 = 静默失鲜。
export function componentScopes(codeRoots, deep = {}, repoRoot = null) {
  const map = new Map();
  for (const codeRoot of codeRoots) map.set(rootName(codeRoot), [codeRoot]);
  if (repoRoot) {
    const byPage = groupDeepEntriesByPage(resolveConfiguredDeep(repoRoot, codeRoots, deep).entries);
    for (const { mod, sourceFiles } of byPage.values()) map.set(mod, sourceFiles);
  }
  return map;
}

// 陈旧度 = 「动过该页源范围」的提交数，不是全仓提交数。
// 全仓口径会把源文件从未变过的页误报成 stale（实测 dogfood：fingerprint/fold/hook/mine 的源文件
// 自盖章起 0 提交，却被报 behind 233）——与 planSync 的增量判定必须同一口径，否则 lint 每次收敛后
// 仍报一堆误报，真漂移淹在噪声里。code_sha 由 finalize 盖成该页 prose 的 sha，故语义与
// planSync 的 fingerprints[rel].prose_sha 一致。
export function lintStale(pages, scopes, countSince) {
  const out = [];
  for (const p of pages) {
    if (!p.code_sha) continue;                                  // 未 finalize 的页不算漂移
    const behind = countSince(p.code_sha, scopes?.get?.(p.id)); // 无 scope → 全仓兜底
    if (behind > 0) out.push({ page: p.id, code_sha: p.code_sha, behind });
  }
  return out;
}

const JOURNAL_TOKEN = '{{LORE_JOURNAL}}';
const LINT_AXES = ['component'];   // theme / flow 轴已删除（P4b），只查新管线的 component 轴

// Flag FINALIZED pages (stamped with code_sha) whose DECISION-HISTORY SECTION still holds a literal
// {{LORE_JOURNAL}}. Sync replaces the token at finalize; a survivor in 07 = sync corruption / drift.
// Pre-sync pages (no code_sha) legitimately carry the token, so they are not flagged.
//
// 2026-12-05 真实跑页修复（5 页全误报）：旧口径整页扫描，08「本页用到的词」里术语表的人话把令牌
// 字面量写进正文（「决策史占位令牌 {{LORE_JOURNAL}}，finalize 时展开…」）也被判成 unfolded。
// 现在只查决策史那一节（07 / Decision history / 决策史 / 决策历史；别名解析走 lib/section.js
// 的单一真源）——其余章节（尤其 08 术语解释）与行内代码里出现令牌文本不算 unfolded。
// 没有决策史节的页没有可判定的东西，不报（哨兵只属于 07 节）。
// 判定前剥掉哨兵区（决策史里 commit message 可能字面提到 token）和 inline code span
// （机制档讲 token 的 `{{LORE_JOURNAL}}` 引用）——同款误报 sync 的 foldJournal 修过（94c1269），lint 这里补上。
const SENTINEL_RE = /<!--\s*LORE_[A-Z_]+:START\s*-->[\s\S]*?<!--\s*LORE_[A-Z_]+:END\s*-->/g;
const FENCED_BLOCK_RE = /```[\s\S]*?```/g;

// 决策史节的标题别名（07 / 决策史 / 决策历史 / Decision history / 决策与时间线）由 lib/section.js 统一解析。
const DECISION_HISTORY_SELECTORS = ['07', '决策史', '决策历史', 'Decision history', '决策与时间线'];
function decisionHistorySection(text) {
  for (const selector of DECISION_HISTORY_SELECTORS) {
    const section = sliceSection(text, selector);
    if (section !== null) return section;
  }
  return null;
}

export function lintUnfolded(wikiDir) {
  const out = [];
  for (const axis of LINT_AXES) {
    const dir = join(wikiDir, axis);
    let files = [];
    try {
      files = readdirSync(dir, { withFileTypes: true })
        .filter(e => e.isFile() && e.name.endsWith('.md'))
        .map(e => e.name).sort();
    } catch { continue; }
    for (const f of files) {
      const text = readFileSync(join(dir, f), 'utf8');
      const { data, body } = parseFrontmatter(text);
      if (!data.code_sha) continue;
      // 先剥哨兵区再切节：物化的决策史可能含 `## ` 行，先剥掉才不会把 07 节截断在中途。
      const section = decisionHistorySection((body ?? '').replace(SENTINEL_RE, ''));
      if (section === null) continue;
      const bare = section.replace(FENCED_BLOCK_RE, '').replace(/`[^`\n]*`/g, '');
      if (bare.includes(JOURNAL_TOKEN)) out.push(`${axis}/${f}`);
    }
  }
  return out;
}

// ---- trailer-only 闸门（不变量⑦「无正文不写 why」的会红规则）----
// 设计 §3.4：不落 trailer-only 的 why，且「必须做成会红的测试，否则就是约定，约定必腐」；
// 计划 §3 全局验收：「trailer-only → lint/测试会红」。
// 口径（设计附录 B）：why 非空、但剥掉 Co-Authored-By / Signed-off-by / Generated with 后为空 = 「无正文」。
// 两个落点分别查——只查一处就留了安静的回退路径：
//   ① 已 finalize 的页（code_sha 盖章）：正文出现「只由 trailer 组成的行」= 无正文的 why 被物化进页。
//      剥哨兵区外的 fenced code / inline code span（机制档可能字面引用 commit message——同 lintUnfolded 的误报纪律）。
//      未 finalize 的页（无 code_sha）不查：它们还没走完 sync 的写入侧，同 lintUnfolded。
//   ② journal 原子（.lore/journal/**/*.ndjson）：写入侧 whyField 之后仍落进库的 trailer-only why = 写入路径回退。
//      历史存量（附录 B 实测 127 条）按 §3.4 不回填，但必须一直可见——「会红」的意义就在这里。
const TRAILER_LINE = line => line.trim() !== '' && stripTrailers(line) === '';

function ndjsonFiles(dir) {
  let entries = [];
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return []; }
  const out = [];
  for (const e of entries) {
    const full = join(dir, e.name);
    if (e.isDirectory()) out.push(...ndjsonFiles(full));
    else if (e.isFile() && e.name.endsWith('.ndjson')) out.push(full);
  }
  return out;
}

const oneLine = s => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, 80);

export function lintTrailerOnly(loreDir) {
  const out = [];
  const wikiDir = join(loreDir, 'wiki');
  for (const axis of LINT_AXES) {
    let files = [];
    try {
      files = readdirSync(join(wikiDir, axis), { withFileTypes: true })
        .filter(e => e.isFile() && e.name.endsWith('.md'))
        .map(e => e.name).sort();
    } catch { continue; }
    for (const f of files) {
      let text = '';
      try { text = readFileSync(join(wikiDir, axis, f), 'utf8'); } catch { continue; }
      const { data, body } = parseFrontmatter(text);
      if (!data.code_sha) continue;                                  // 未 finalize → 不查（同 lintUnfolded）
      const bare = (body ?? '').replace(SENTINEL_RE, '').replace(FENCED_BLOCK_RE, '').replace(/`[^`\n]*`/g, '');
      bare.split('\n').forEach((line, i) => {
        if (TRAILER_LINE(line)) out.push({ kind: 'page', where: `${axis}/${f}`, line: i + 1, excerpt: oneLine(line) });
      });
    }
  }
  const journalDir = join(loreDir, 'journal');
  for (const file of ndjsonFiles(journalDir)) {
    let text = '';
    try { text = readFileSync(file, 'utf8'); } catch { continue; }
    text.split('\n').forEach((line, i) => {
      const t = line.trim();
      if (!t) return;
      let atom;
      try { atom = JSON.parse(t); } catch { return; }                 // 坏行交给 doctor/readJournalStats 报，这里不重复
      if (atom === null || typeof atom !== 'object' || Array.isArray(atom)) return;
      const why = atom.why;
      if (typeof why !== 'string' || why.trim() === '' || stripTrailers(why) !== '') return;
      out.push({ kind: 'atom', where: atom.id ?? file, line: i + 1, excerpt: oneLine(why) });
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// P3 五道确定性闸 + pitfalls 二次校验 + gates.json 处置记录（规格 §9）
// ---------------------------------------------------------------------------
const BT = String.fromCharCode(96);
const BACKTICK_TOKEN_RE = new RegExp(BT + '([^' + BT + '\\n]+)' + BT, 'g');
const GATE_NAMES = ['structure', 'terminology', 'analogy', 'length', 'decision-history', 'pitfalls', 'writer', 'cold-reader'];

function sha8(text) { return createHash('sha1').update(String(text), 'utf8').digest('hex').slice(0, 8); }

function warning(gate, page, key, message, detail = null) {
  return { id: gate + ':' + page + ':' + key, gate, page, key, message, detail };
}

function normalizeProse(s) {
  return String(s ?? '').replace(new RegExp('[*' + BT + ']', 'g'), '');
}

// 词边界匹配（与 lib/terms.js 同口径：英文标识符不被更长单词吞掉）。
// 2026-12-05 真实页误报修复：比对前先折小写再找位置（CLAUDE / Claude 是同一个词），
// 命中位置回原文切片，后续的「就地解释」判定仍按页面原文走。
function termOccurrences(text, term) {
  if (!text || !term) return [];
  const isWord = ch => /[A-Za-z0-9_$]/.test(ch);
  const hay = String(text).toLowerCase();
  const needle = String(term).toLowerCase();
  const out = [];
  let from = 0;
  while (true) {
    const i = hay.indexOf(needle, from);
    if (i === -1) return out;
    const before = i === 0 ? '' : text[i - 1];
    const after = text[i + term.length] ?? '';
    if (!isWord(before) && !isWord(after)) out.push(i);
    from = i + 1;
  }
}

// 带扩展名 / 路径片段的命中 = 文件名（CLAUDE.md、lib/runAuto.js）。
// 文件名已有「符号 @ 文件」锚点约定覆盖，不要求在术语表里再登记一次——直接跳过。
// 判定只看命中的紧邻字符：前面是路径分隔符，或后面紧跟已知扩展名（或路径分隔符）。
const TERM_FILE_EXT_RE = /^\.(?:js|mjs|cjs|jsx|ts|tsx|py|go|rs|java|kt|rb|php|c|cc|cpp|h|hpp|cs|swift|scala|sh|json|ya?ml|md|txt|toml|lock|html|css)\b/i;
function isFileNameHit(text, start, length) {
  const before = start === 0 ? '' : text[start - 1];
  const after = text.slice(start + length);
  if (before === '/' || before === '\\') return true;
  if (after.startsWith('/') || after.startsWith('\\')) return true;
  return TERM_FILE_EXT_RE.test(after);
}

// 隐含白名单（仅本页）：页面自身的模块 id / 文件名 / 基名（含大小写变体）。
// 页标题就是模块名（lib/confirm.js 的页面标题即 confirm.js），要求页内再解释一遍
// 既冗余，又会与「改页重写 → 又冒回该词」互相打地鼠（2026-12-05 真实页：term:confirm 反复回头）。
// 只排除本页自身的形态；同一个词出现在别的页面仍照常判定——绝不做全局白名单。
function selfModuleTerms(page) {
  const out = new Set();
  for (const raw of [page?.id, page?.data?.module]) {
    if (typeof raw !== 'string') continue;
    const id = raw.trim().replace(/\\/g, '/');
    if (!id) continue;
    const file = id.slice(id.lastIndexOf('/') + 1);
    const dot = file.lastIndexOf('.');
    const base = dot > 0 ? file.slice(0, dot) : file;
    for (const v of [id, file, base]) {
      if (!v) continue;
      out.add(v);
      out.add(v.toLowerCase());
    }
  }
  return out;
}

function sectionBody(body, number) {
  const re = new RegExp('^##\\s+' + number + '\\s+[^\\n]*\\n', 'm');
  const m = re.exec(body ?? '');
  if (!m) return null;
  const rest = body.slice(m.index + m[0].length);
  const next = rest.search(/^##\s+\d+\s+/m);
  return (next === -1 ? rest : rest.slice(0, next)).trim();
}

function walkMarkdown(dir, base, out) {
  let entries = [];
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of entries) {
    if (e.name.startsWith('.')) continue;
    const abs = join(dir, e.name);
    if (e.isDirectory()) { walkMarkdown(abs, base, out); continue; }
    if (!e.isFile() || !e.name.endsWith('.md')) continue;
    let text = '';
    try { text = readFileSync(abs, 'utf8'); } catch { continue; }
    const rel = relative(base, abs).split('\\').join('/');
    const { data, body } = parseFrontmatter(text);
    const id = (typeof data.module === 'string' && data.module.trim()) ? data.module.trim() : rel.replace(/\.md$/, '');
    out.push({ rel, abs, text, data, body, id });
  }
}

function listLintPages(loreDir) {
  const out = [];
  walkMarkdown(join(loreDir, 'wiki'), join(loreDir, 'wiki'), out);
  return out.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
}

function listComponentPages(loreDir) {
  return listLintPages(loreDir).filter(p => p.rel.startsWith('component/'));
}

function isNewStyle(page) {
  return Boolean(page.data.module) || /^##\s+0[1-8]\s+/m.test(page.body ?? '');
}

function overviewText(page) {
  if (!isNewStyle(page)) return '';
  const parts = [];
  if (typeof page.data.summary === 'string') parts.push(page.data.summary);
  for (const n of ['01', '02', '03']) {
    const sec = sectionBody(page.body, n);
    if (sec) parts.push(sec);
  }
  return parts.join('\n');
}

// 就地解释：术语后（允许紧邻的 .md / .js 等文件后缀）紧跟括号 / 冒号 / 破折号 /
// 「是」「即」「指的是」「表示」「也就是」等解释词。真实页「CLAUDE.md 是 …」即属此句式。
const EXPLAIN_AFTER_RE = /^(?:\.[A-Za-z][A-Za-z0-9]{0,7}(?:\.[A-Za-z][A-Za-z0-9]{0,7})*)?\s*(?:（[^）]{2,}）|\([^)]{2,}\)|[:：]|——|—|，即|，也就是|，是指|是|即|就是|指的是|表示)/;

function isExplained(text, term) {
  for (const i of termOccurrences(text, term)) {
    const after = text.slice(i + term.length, i + term.length + 64);
    if (EXPLAIN_AFTER_RE.test(after)) return true;
  }
  return false;
}

function sameSet(a, b) {
  const A = [...new Set(a)].sort();
  const B = [...new Set(b)].sort();
  return JSON.stringify(A) === JSON.stringify(B);
}

function rowTokens(section, label) {
  const re = new RegExp('^\\|\\s*' + label + '\\s*\\|([^|]*)\\|', 'm');
  const m = (section ?? '').match(re);
  if (!m) return null;
  return [...m[1].matchAll(BACKTICK_TOKEN_RE)].map(x => x[1]).sort();
}

function firstLineWith(section, re) {
  return (section ?? '').split(/\r?\n/).find(line => re.test(line)) ?? null;
}

// ---- 结构闸：机械戳 + 自动段（04/05）与 map.json 切片一致 ----
export function lintStructure({ loreDir, map } = {}) {
  if (!loreDir) throw new Error('lintStructure requires loreDir');
  if (!map) return [warning('structure', '(map)', 'map-missing', 'map.json missing — automatic sections cannot be verified')];
  const out = [];
  const byRel = new Map(listComponentPages(loreDir).map(p => [p.rel, p]));
  const tourStep = id => (map.tour ?? []).find(t => t && t.module === id)?.step ?? null;
  for (const module of map.modules ?? []) {
    if (!module || typeof module.id !== 'string') continue;
    const rel = pageRelFor(module.id);
    const page = byRel.get(rel);
    if (!page) {
      out.push(warning('structure', module.id, 'page-missing', '地图里的模块没有页面（' + rel + '）——运行 finalize 组装'));
      continue;
    }
    const required = ['code_sha', 'last_updated', 'module', 'layer', 'layer_name', 'tour_step'];
    const missing = required.filter(k => !Object.prototype.hasOwnProperty.call(page.data, k) || page.data[k] === '');
    if (missing.length) {
      out.push(warning('structure', page.id, 'stamps', '机械戳缺失：' + missing.join(', ') + '（finalize 负责盖章，LLM 不写）'));
    }
    if (page.data.module !== module.id) {
      out.push(warning('structure', page.id, 'module', 'frontmatter.module 与地图模块 id 不一致：' + String(page.data.module) + ' ≠ ' + module.id));
    }
    if (Object.prototype.hasOwnProperty.call(page.data, 'layer') && Number(page.data.layer) !== Number(module.layer ?? 0)) {
      out.push(warning('structure', page.id, 'layer', '自动段与 map.json 不一致：layer ' + String(page.data.layer) + ' ≠ ' + String(module.layer ?? 0)));
    }
    if (Object.prototype.hasOwnProperty.call(page.data, 'layer_name') && String(page.data.layer_name) !== String(module.layerName ?? '')) {
      out.push(warning('structure', page.id, 'layer-name', '自动段与 map.json 不一致：layer_name ' + String(page.data.layer_name) + ' ≠ ' + String(module.layerName ?? '')));
    }
    const expectedTour = tourStep(module.id);
    const wantTour = expectedTour === null ? 0 : Number(expectedTour);
    if (Object.prototype.hasOwnProperty.call(page.data, 'tour_step') && Number(page.data.tour_step) !== wantTour) {
      out.push(warning('structure', page.id, 'tour-step', '自动段与 map.json 不一致：tour_step ' + String(page.data.tour_step) + ' ≠ ' + String(wantTour)));
    }

    const sources = [...(module.sources ?? [module.id])].sort();
    const sec04 = sectionBody(page.body, '04');
    if (sec04 === null) {
      out.push(warning('structure', page.id, 'section-04', '缺第 04 节（它在全局里的位置）——重跑 finalize'));
    } else {
      const down = rowTokens(sec04, '它用谁');
      const up = rowTokens(sec04, '谁用它');
      if (!down) out.push(warning('structure', page.id, 'section-04-form', '第 04 节缺「它用谁」行'));
      else if (!sameSet(down, module.downstream ?? [])) out.push(warning('structure', page.id, 'downstream', '自动段与 map.json 不一致：它用谁 ' + down.join(', ') + ' ≠ ' + [...(module.downstream ?? [])].sort().join(', ')));
      if (!up) out.push(warning('structure', page.id, 'section-04-form-up', '第 04 节缺「谁用它」行'));
      else if (!sameSet(up, module.upstream ?? [])) out.push(warning('structure', page.id, 'upstream', '自动段与 map.json 不一致：谁用它 ' + up.join(', ') + ' ≠ ' + [...(module.upstream ?? [])].sort().join(', ')));
    }

    const sec05 = sectionBody(page.body, '05');
    if (sec05 === null) {
      out.push(warning('structure', page.id, 'section-05', '缺第 05 节（入口与约定）——重跑 finalize'));
    } else {
      const srcLine = firstLineWith(sec05, /^\s*-\s*源文件[：:]/);
      const srcTokens = srcLine ? [...srcLine.matchAll(BACKTICK_TOKEN_RE)].map(x => x[1]).sort() : null;
      if (!srcTokens) out.push(warning('structure', page.id, 'section-05-form', '第 05 节缺「源文件」行'));
      else if (!sameSet(srcTokens, sources)) out.push(warning('structure', page.id, 'sources', '自动段与 map.json 不一致：源文件 ' + srcTokens.join(', ') + ' ≠ ' + sources.join(', ')));
      const parseLine = firstLineWith(sec05, /^\s*-\s*解析[：:]/);
      const wantExtracted = module.extracted ? '已抽取' : '未抽取';
      if (!parseLine) out.push(warning('structure', page.id, 'section-05-parse', '第 05 节缺「解析」行（抽取状态必须可见）'));
      else if (!parseLine.includes(wantExtracted)) out.push(warning('structure', page.id, 'extracted', '入口表与抽取结果不符：写的是「' + parseLine.replace(/^\s*-\s*/, '') + '」，地图是「' + wantExtracted + '」'));
      const expectedUnresolved = (map.unresolved ?? [])
        .filter(u => u && sources.includes(u.file))
        .map(u => u.specifier).sort();
      const unresolvedRe = new RegExp('^\\s*-\\s+' + BT + '([^' + BT + ']+)' + BT + '\\s*←\\s*' + BT + '([^' + BT + ']+)' + BT, 'gm');
      const actualUnresolved = [...sec05.matchAll(unresolvedRe)].map(m => m[2]).sort();
      if (!sameSet(actualUnresolved, expectedUnresolved)) {
        out.push(warning('structure', page.id, 'unresolved', '未解析引用与 map.json 不一致：' + (actualUnresolved.join(', ') || '无') + ' ≠ ' + (expectedUnresolved.join(', ') || '无')));
      }
    }
  }
  return out;
}

// ---- 术语闸：只对「行话」报警（规格 §9「术语闸口径（2026-12-05 实测后收紧）」）----
// 概览段（summary + 01/02/03）出现候选术语、既不在术语表也未就地解释时，只有**真行话**才报警。
// 判定前先排除三类「有自己导航 / 有自己页面 / 本身就是文件」的词（规格 §9 ①②③）：
//   ① 代码符号：驼峰 / 下划线标识符；或本页能找到「符号 @ 文件」锚点、或出现在行内代码里的标识符；
//   ② 有自己页面的模块名：map.json 里存在该模块（lib/x.js / x.js / x 三种形态，大小写归一）；
//   ③ 文件名与路径：词本身带路径分隔符 / 扩展名，或该词在本页的命中全是文件名命中。
// 排除项**不进 warnings**、不影响 passed/summary；只以「计数 + 词表」写进 gates.json 的 info 段供观测。
// 真行话（AI / Windows / Python / ISO / LLM）仍必须解释或进术语表——收紧只针对有自己导航的词，
// 绝不为了「少报几条」把行话顺手排除（2026-12-05 实测：该报的恰是 AI×7 / Windows×3 / Python×2 / ISO×2）。
function escapeRegExp(s) {
  return String(s ?? '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const IDENTIFIER_TERM_RE = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
function isIdentifierTerm(term) { return IDENTIFIER_TERM_RE.test(String(term ?? '')); }

// 驼峰 = 小写紧跟大写（writeSync / appendAtom / AtomRejected）；下划线标识符 = code_sha / lore_page。
// 全大写缩写（AI / ISO / LLM）与首字母大写的普通词（Windows / Python / Auto）**不算**代码符号形态：
// 它们是真行话，不能被这条规则顺带放过。
export function isCodeSymbolTerm(term) {
  const t = String(term ?? '');
  if (!isIdentifierTerm(t)) return false;
  return /[a-z][A-Z]/.test(t) || t.includes('_');
}

// 「符号 @ 文件」锚点（仓库约定：只写符号 + 文件，不写行号——2026-10-19 定案）。
// 目标必须像文件（带路径分隔符或扩展名），否则正文里的「A @ B」会被误当成锚点。
export function hasSymbolAnchor(text, term) {
  if (!isIdentifierTerm(term)) return false;
  const re = new RegExp('(^|[^A-Za-z0-9_$])' + escapeRegExp(term) + '\\s*@\\s*([^\\s' + BT + '|()（）]+)', 'ig');
  for (const hit of String(text ?? '').matchAll(re)) {
    const target = hit[2] ?? '';
    if (target.includes('/') || target.includes('\\')) return true;
    if (/\.[A-Za-z][A-Za-z0-9]{0,7}$/.test(target)) return true;
  }
  return false;
}

// 行内代码里的标识符引用 = 代码符号（反引号就是「这是符号，不是行话」的排版约定）。
export function inInlineCode(text, term) {
  if (!isIdentifierTerm(term)) return false;
  const re = new RegExp(BT + '([^' + BT + '\\n]+)' + BT, 'g');
  for (const span of String(text ?? '').matchAll(re)) {
    if (termOccurrences(span[1], term).length) return true;
  }
  return false;
}

// 词本身就是文件名 / 路径（规格 §9 ③）——候选抽取已滤掉路径，这里是同口径的兜底。
const TERM_FILE_TAIL_RE = /\.(?:js|mjs|cjs|jsx|ts|tsx|py|go|rs|java|kt|rb|php|c|cc|cpp|h|hpp|cs|swift|scala|sh|json|ya?ml|md|txt|toml|lock|html|css)$/i;
function isPathTerm(term) {
  const t = String(term ?? '');
  return t.includes('/') || t.includes('\\') || TERM_FILE_TAIL_RE.test(t);
}

// 「有自己页面的模块名」索引：map.json 的模块三形态（lib/x.js / x.js / x），大小写归一。
// 模块自己的页面就是解释，所以这个词在任何页面都不再要求页内解释（规格 §9 ②）。
export function moduleNameIndex(map) {
  const index = new Map();
  for (const module of map?.modules ?? []) {
    if (!module || typeof module.id !== 'string' || !module.id.trim()) continue;
    for (const src of [module.id, ...(module.sources ?? [])]) {
      const posix = String(src ?? '').trim().replace(/\\/g, '/');
      if (!posix) continue;
      const file = posix.slice(posix.lastIndexOf('/') + 1);
      const dot = file.lastIndexOf('.');
      const stem = dot > 0 ? file.slice(0, dot) : file;
      for (const form of [posix, file, stem]) {
        const key = String(form ?? '').toLowerCase();
        if (key && !index.has(key)) index.set(key, module.id);
      }
    }
  }
  return index;
}

// 排除项汇总（只进 gates.json 的 info 段；不进 warnings、不参与 passed）。
export function summarizeTermExclusions(list = []) {
  const byReason = { symbol: 0, module: 0, file: 0 };
  const terms = { symbol: [], module: [], file: [] };
  for (const entry of list) {
    const reason = entry?.reason;
    if (!Object.prototype.hasOwnProperty.call(byReason, reason)) continue;
    byReason[reason] += 1;
    const term = typeof entry.term === 'string' ? entry.term : '';
    if (term && !terms[reason].includes(term)) terms[reason].push(term);
  }
  for (const reason of Object.keys(terms)) terms[reason].sort();
  return { excluded: byReason.symbol + byReason.module + byReason.file, byReason, terms };
}

export function lintTerminology({ loreDir, map, glossary = null, pages = null, exclusions = null } = {}) {
  if (!map) return [];
  let candidates = [];
  try { candidates = collectCandidates({ loreDir, map }); }
  catch (e) { return [warning('terminology', '(glossary)', 'candidates-failed', '无法抽术语候选：' + e.message)]; }
  // 大小写归一（2026-12-05 真实页：CLAUDE 与 Claude 是同一个词，旧口径各报一条）：
  // 候选按小写分组，白名单也按小写比对；同组只出一条 warning，canonical 取候选排序里的第一个。
  const whitelist = new Set((glossary?.terms ?? [])
    .map(t => t && t.term)
    .filter(t => typeof t === 'string' && t)
    .map(t => t.toLowerCase()));
  const groups = new Map();
  for (const c of candidates) {
    if (!c.term) continue;
    const key = c.term.toLowerCase();
    const prior = groups.get(key);
    if (!prior) {
      groups.set(key, { term: c.term, source: c.source, appearsIn: [...(c.appearsIn ?? [])] });
      continue;
    }
    prior.appearsIn = [...new Set([...(prior.appearsIn ?? []), ...(c.appearsIn ?? [])])].sort();
  }
  // 可执行建议（真实跑页反馈）：新词没登记是正常告警，但读者要能看懂「怎么消掉它」——
  // 补进术语表（--max 取全部候选，已登记且 sourceHash 未变的词不会重复调 AI）或页内就地解释。
  const advice = ' —— 消掉它：把这些词补进 glossary（运行 lore glossary --max ' + candidates.length + '），'
    + '或在本页第一次出现处就地解释（术语后接括号 / 冒号 / 「是」「即」，如「术语（一句人话）」「CLAUDE.md 是 …」）。';
  const out = [];
  const moduleIndex = moduleNameIndex(map);
  // 排除项只记账（gates.json 的 info 段），不进 warnings——绝不把「不要求解释」写成「已处理」。
  const record = (pageId, term, reason) => {
    if (Array.isArray(exclusions)) exclusions.push({ page: pageId, term, reason });
  };
  for (const page of pages ?? listLintPages(loreDir)) {
    const overview = overviewText(page);
    if (!overview) continue;
    const prose = normalizeProse(overview);
    // 锚点 / 行内代码的证据面 = 整页正文（锚点住在 05 / 06 节）；先剥围栏示例代码，
    // 免得示例片段被当成「本页有锚点 / 有行内引用」。
    const evidence = String(page.body ?? '').replace(FENCED_BLOCK_RE, ' ');
    // 本页自身的模块名 / 文件名 / 基名是隐含白名单（页标题本身就是它）——
    // 只对本页生效；同一词出现在别的页仍走下面的判定。
    const selfTerms = selfModuleTerms(page);
    for (const g of groups.values()) {
      const key = g.term.toLowerCase();
      if (whitelist.has(key)) continue;
      const hits = termOccurrences(prose, g.term);
      if (!hits.length) continue;
      // 本页自身的名字（页标题就是它）：再要求解释一遍只会来回打地鼠（2026-12-05 真实页 term:confirm）。
      if (selfTerms.has(key)) { record(page.id, g.term, 'module'); continue; }
      // ③ 文件名与路径：命中紧贴路径分隔符 / 扩展名（CLAUDE.md、lib/runAuto.js）全是文件名命中
      //    → 不要求进术语表；若还有裸命中（非文件名），裸命中仍按「未解释必须报」处理。
      const bareHits = hits.filter(i => !isFileNameHit(prose, i, g.term.length));
      if (isPathTerm(g.term) || bareHits.length === 0) { record(page.id, g.term, 'file'); continue; }
      // ② 有自己页面的模块名：map.json 里存在该模块（lib/x.js / x.js / x 三形态）
      if (moduleIndex.has(key)) { record(page.id, g.term, 'module'); continue; }
      // ① 代码符号：驼峰 / 下划线标识符，或本页能找到「符号 @ 文件」锚点 / 行内代码引用
      if (isCodeSymbolTerm(g.term) || hasSymbolAnchor(evidence, g.term) || inInlineCode(evidence, g.term)) {
        record(page.id, g.term, 'symbol');
        continue;
      }
      // 剩下的才是真行话：术语表白名单已放行，本页就地解释也放行；两条都没有 → 必须报。
      if (isExplained(prose, g.term)) continue;
      out.push(warning('terminology', page.id, 'term:' + g.term, '未解释术语 "' + g.term + '"（概览段；既不在术语表，也没有就地解释）' + advice, { term: g.term, source: g.source, appearsIn: g.appearsIn }));
    }
  }
  return out;
}

// ---- 类比闸：metaphor / breaksAt 非空；与仓库级比喻冲突 ----
export function parseRepoMetaphors(metaphor) {
  if (!metaphor) return [];
  if (typeof metaphor === 'object' && !Array.isArray(metaphor)) {
    return Object.entries(metaphor).filter(([k, v]) => typeof k === 'string' && typeof v === 'string' && k.trim() && v.trim());
  }
  if (typeof metaphor !== 'string') return [];
  const out = [];
  for (const raw of metaphor.split(/[\n;；]+/)) {
    const m = raw.trim().match(/^(.+?)\s*(?:=|→|是)\s*(.+)$/);
    if (m) out.push([m[1].trim(), m[2].trim()]);
  }
  return out;
}

function parseAnalogy(section) {
  const lines = (section ?? '').split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  let metaphor = '';
  let breaksAt = '';
  for (const line of lines) {
    const bm = line.match(/^这个比方在哪里不成立[：:]\s*(.*)$/);
    if (bm) { breaksAt = bm[1].trim(); continue; }
    if (!metaphor && !line.startsWith('-') && !line.startsWith('|')) {
      metaphor = line.replace(/^\*\*|\*\*$/g, '').trim();
    }
  }
  return { metaphor, breaksAt };
}

export function lintAnalogy({ glossary = null, pages = null, loreDir = null } = {}) {
  const list = pages ?? (loreDir ? listLintPages(loreDir) : []);
  const out = [];
  for (const page of list) {
    if (!isNewStyle(page)) continue;
    const sec = sectionBody(page.body, '02');
    if (sec === null) {
      out.push(warning('analogy', page.id, 'section-02', '缺第 02 节（类比）'));
      continue;
    }
    const { metaphor, breaksAt } = parseAnalogy(sec);
    if (!metaphor) out.push(warning('analogy', page.id, 'metaphor', '类比 metaphor 为空'));
    if (!breaksAt) out.push(warning('analogy', page.id, 'breaksAt', '类比 breaksAt 为空（必须写明这个比方在哪里不成立）'));
    for (const [term, vehicle] of parseRepoMetaphors(glossary?.metaphor)) {
      if (metaphor.includes(term) && !metaphor.includes(vehicle)) {
        out.push(warning('analogy', page.id, 'repo-conflict:' + term, '类比与仓库级比喻冲突：' + term + ' 应为「' + vehicle + '」，页面写的是「' + metaphor + '」'));
      }
    }
  }
  return out;
}

// ---- 长度闸：summary > 40 码点 / thirtySeconds > 300 码点 ----
export function lintLength({ pages = null, loreDir = null } = {}) {
  const list = pages ?? (loreDir ? listLintPages(loreDir) : []);
  const out = [];
  for (const page of list) {
    if (!isNewStyle(page)) continue;
    const rawSummary = typeof page.data.summary === 'string' ? page.data.summary : (sectionBody(page.body, '01') ?? '');
    const summary = String(rawSummary).trim();
    if (summary && charLength(summary) > 40) {
      out.push(warning('length', page.id, 'summary', 'summary 是 ' + charLength(summary) + ' 字（上限 40）'));
    }
    const sec03 = sectionBody(page.body, '03');
    if (sec03 !== null) {
      const text = sec03.replace(/\s+/g, ' ').trim();
      if (charLength(text) > 300) out.push(warning('length', page.id, 'thirtySeconds', 'thirtySeconds 是 ' + charLength(text) + ' 字（上限 300）'));
    }
  }
  return out;
}

// ---- 决策史闸：哨兵未折叠 / trailer-only 落页（沿用既有两检） ----
export function lintDecisionHistory({ loreDir, pages = null } = {}) {
  const list = pages ?? listLintPages(loreDir);
  const byRel = new Map(list.map(p => [p.rel, p]));
  const out = [];
  for (const rel of lintUnfolded(join(loreDir, 'wiki'))) {
    const page = byRel.get(rel);
    out.push(warning('decision-history', page?.id ?? rel, 'unfolded', 'finalize 过的页在决策史节里仍含未折叠的 {{LORE_JOURNAL}} 哨兵', { rel }));
  }
  for (const t of lintTrailerOnly(loreDir)) {
    if (t.kind === 'page') {
      const page = byRel.get(t.where);
      out.push(warning('decision-history', page?.id ?? t.where, 'trailer-only:' + sha8(t.excerpt), '页面正文出现 trailer-only 行（无正文的 why）：' + t.excerpt, t));
    } else {
      out.push(warning('decision-history', '(journal)', 'trailer-only:' + sha8(t.where + ':' + t.line + ':' + t.excerpt), 'journal 原子 why 剥掉 trailer 后为空：' + t.where + ' 第 ' + t.line + ' 行', t));
    }
  }
  return out;
}

// ---- pitfalls 二次校验：每条必须以「符号 @ 文件」结尾（schema 的 @ \S+$ 只是第一道） ----
export function lintPitfalls({ pages = null, loreDir = null } = {}) {
  const list = pages ?? (loreDir ? listLintPages(loreDir) : []);
  const out = [];
  for (const page of list) {
    if (!isNewStyle(page)) continue;
    const sec = sectionBody(page.body, '06');
    if (sec === null) continue;
    const items = sec.split(/\r?\n/)
      .map(line => line.trim())
      .filter(line => /^-\s+/.test(line))
      .map(line => line.replace(/^-\s+/, '').trim());
    for (const item of items) {
      if (!/^\S(?:.*?\S)?\s+@\s+\S+$/.test(item)) {
        out.push(warning('pitfalls', page.id, 'item:' + sha8(item), '坑条目不以「符号 @ 文件」结尾：' + item));
      }
    }
  }
  return out;
}

// ---- 模型替换（不是五闸，但规格 §9 要求警告绝不静默） ----
export function lintWriter({ loreDir } = {}) {
  const out = [];
  for (const [page, art] of Object.entries(listWriteArtifacts(loreDir))) {
    const w = art?.writer;
    if (w?.replaced) {
      out.push(warning('writer', page, 'model-replaced', '模型被替换：requested ' + String(w.requested) + ' → actual ' + String(w.actual), w));
    }
  }
  return out;
}

// ---- gates.json：读写 / 处置 / 汇总 ----
export function gatesPath(loreDir) {
  return join(loreDir, '.state', 'gates.json');
}

export function readGates(loreDir) {
  const p = gatesPath(loreDir);
  if (!existsSync(p)) return { version: 1, pages: {} };
  let raw;
  try { raw = JSON.parse(readFileSync(p, 'utf8')); }
  catch (e) { throw new Error('lore: gates.json is not valid JSON at ' + p + ': ' + e.message); }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || !raw.pages || typeof raw.pages !== 'object') {
    throw new Error('lore: gates.json is malformed at ' + p + ' (missing pages object)');
  }
  return raw;
}

export function writeGates(loreDir, gates) {
  const p = gatesPath(loreDir);
  mkdirSync(join(loreDir, '.state'), { recursive: true });
  writeFileSync(p, JSON.stringify(gates, null, 2) + '\n');
  return p;
}

function warningRecordFor(priorPage, id) {
  const ws = priorPage?.warnings;
  if (!ws) return null;
  if (Array.isArray(ws)) return ws.find(w => w && w.id === id) ?? null;
  if (typeof ws === 'object') return ws[id] ?? null;
  return null;
}

// 处置语义：waived + 理由 = 已处理；fixed 只有在 warning 已消失时才算修好——
// 仍出现却标 fixed 的，按未处理算（不能靠一句「已修」把欠账抹掉）。
export function applyDispositions(warnings, prior = {}) {
  const pages = prior.pages ?? {};
  return warnings.map(w => {
    const rec = warningRecordFor(pages[w.page], w.id);
    let status = 'unhandled';
    let reason = null;
    let handled = false;
    if (rec && rec.status === 'waived' && typeof rec.reason === 'string' && rec.reason.trim() !== '') {
      status = 'waived'; reason = rec.reason.trim(); handled = true;
    } else if (rec && rec.status === 'fixed') {
      status = 'fixed';
      reason = typeof rec.reason === 'string' ? rec.reason.trim() : null;
    }
    return { ...w, status, reason, handled };
  });
}

function coldReaderWarnings(prior) {
  const out = [];
  for (const [page, rec] of Object.entries(prior.pages ?? {})) {
    const ws = rec?.warnings;
    const list = Array.isArray(ws) ? ws : (ws && typeof ws === 'object' ? Object.values(ws) : []);
    let found = false;
    for (const w of list) {
      if (!w || w.gate !== 'cold-reader') continue;
      found = true;
      out.push({
        id: w.id ?? ('cold-reader:' + page + ':cold-reader'),
        gate: 'cold-reader', page, key: w.key ?? 'cold-reader',
        message: w.message ?? w.reason ?? '冷读者小测未通过', detail: w.detail ?? null,
      });
    }
    // 兼容 P2 占位 / 手写 gates：没有 warning 记录但 cold_reader 标了 failed，也必须计入欠账。
    if (!found && (rec?.cold_reader === 'failed' || rec?.cold_reader === 'blocked'
      || (rec?.gate === 'cold-reader' && rec?.status === 'failed'))) {
      out.push({
        id: 'cold-reader:' + page + ':cold-reader',
        gate: 'cold-reader', page, key: 'cold-reader',
        message: rec.reason ?? '冷读者小测未通过', detail: null,
      });
    }
  }
  return out;
}

function dedupeById(warnings) {
  const seen = new Set();
  const out = [];
  for (const w of warnings) {
    if (!w || !w.id || seen.has(w.id)) continue;
    seen.add(w.id);
    out.push(w);
  }
  return out;
}

// info = 可观测但不参与判定的读数（当前只有术语闸的排除项计数）：写进 gates.json 的 info 段，
// 不进 warnings / summary / passed——排除项不是「已处理」，也不是「欠账」。
export function buildGates({ warnings = [], prior = { pages: {} }, now = new Date(), info = null } = {}) {
  const nowIso = now instanceof Date ? now.toISOString() : String(now);
  const pages = JSON.parse(JSON.stringify(prior.pages ?? {}));
  const byPage = new Map();
  for (const w of warnings) {
    const list = byPage.get(w.page) ?? [];
    list.push(w);
    byPage.set(w.page, list);
  }
  for (const [page, list] of byPage) {
    const rec = pages[page] ? { ...pages[page] } : {};
    const ws = {};
    for (const w of list) {
      ws[w.id] = {
        gate: w.gate, key: w.key, message: w.message,
        status: w.status, handled: Boolean(w.handled), reason: w.reason ?? null, at: nowIso,
      };
    }
    rec.warnings = ws;
    pages[page] = rec;
  }
  // 欠账已消失的页面：清掉旧 warnings（blocked / cold_reader 等其它字段原样保留）。
  for (const page of Object.keys(pages)) {
    if (byPage.has(page) || !pages[page]?.warnings) continue;
    const copy = { ...pages[page] };
    delete copy.warnings;
    pages[page] = copy;
  }
  const blocked = [];
  for (const [page, rec] of Object.entries(pages)) {
    if (!rec) continue;
    if (rec.blocked === true || rec.cold_reader === 'blocked') {
      blocked.push({ page, reason: rec.reason ?? rec.message ?? '冷读者小测连续失败，停下来等人' });
    }
  }
  const unhandled = warnings.filter(w => !w.handled).length;
  const waived = warnings.filter(w => w.status === 'waived').length;
  const fixed = warnings.filter(w => w.status === 'fixed').length;
  const summary = {
    warnings: warnings.length,
    unhandled,
    waived,
    fixed,
    blocked: blocked.length,
    passed: unhandled === 0 && blocked.length === 0,
  };
  const file = { version: 1, generated_at: nowIso, pages, summary };
  if (info) file.info = info;
  return { file, blocked, summary, info };
}

// 兼容旧 lint() 的返回值形状（P4 前旧轴仍在）；新字段 gates/warnings/summary/passed 是 P3 契约。
export function lint({ loreDir, now = new Date() } = {}) {
  const wikiDir = join(loreDir, 'wiki');
  const configPath = join(loreDir, 'config.yml');
  const configText = existsSync(configPath) ? readFileSync(configPath, 'utf8') : '';
  const codeRoots = configText ? parseConfigCodeRoots(configText) : [];
  const deep = configText ? parseConfigDeep(configText) : {};
  const pages = componentPages(wikiDir);
  const ids = pages.map(p => p.id);
  const repoRoot = join(resolve(loreDir), '..');

  let currentSha = '';
  let countSince = () => 0;
  // 非 git 目录不 spawn git（避免把 "fatal: not a git repository" 泄进 lint 输出）；
  // 有 .git 但 git 失败仍然 catch 降级（worktree / 权限问题不挡其它闸）。
  if (existsSync(join(repoRoot, '.git'))) {
    try {
      currentSha = gitCurrentSha(repoRoot);
      countSince = makeCountCommitsSince(repoRoot);
    } catch { /* non-git / 无 HEAD → skip stale */ }
  }

  // 地图：结构闸的唯一真源；缺 / 坏都报到 summary，不静默跳过。
  let map = null;
  let mapError = null;
  try { map = readMap(loreDir); } catch (e) { mapError = e; }
  let glossary = null;
  let glossaryError = null;
  try { glossary = readGlossary(loreDir); } catch (e) { glossaryError = e; }

  // 新 stale 口径：页身份 = frontmatter.module；源范围 = map.modules[].sources（旧轴 scope 兼容保留）。
  const scopes = componentScopes(codeRoots, deep, repoRoot);
  if (map) {
    for (const m of map.modules ?? []) {
      if (m && typeof m.id === 'string') scopes.set(m.id, [...(m.sources ?? [m.id])]);
    }
  }

  const stale = currentSha ? lintStale(pages, scopes, countSince) : [];
  // P2 起页面身份 = 模块 id：有地图时 orphans/missing 也按地图算（旧轴配置只在无地图时兜底）。
  const mapIds = map ? new Set((map.modules ?? []).map(m => m && m.id).filter(Boolean)) : null;
  const idsSet = new Set(ids);
  const orphans = mapIds ? ids.filter(id => !mapIds.has(id)) : lintOrphans(ids, codeRoots, deep, repoRoot);
  const missing = mapIds ? [...mapIds].filter(id => !idsSet.has(id)) : lintMissing(ids, codeRoots, deep, repoRoot);
  const unfolded = lintUnfolded(wikiDir);
  const trailerOnly = lintTrailerOnly(loreDir);
  const deepConfig = lintDeepConfig(repoRoot, codeRoots, deep);

  // ---- P3 五道闸 + pitfalls + writer 警告 ----
  const lintPages = listLintPages(loreDir);
  const gateWarnings = [];
  if (mapError) gateWarnings.push(warning('structure', '(map)', 'map-invalid', mapError.message));
  else gateWarnings.push(...lintStructure({ loreDir, map }));
  if (glossaryError) gateWarnings.push(warning('terminology', '(glossary)', 'glossary-invalid', glossaryError.message));
  // 术语闸的排除项（代码符号 / 有页模块名 / 文件路径）只进 info，不进 warnings。
  const termExclusions = [];
  gateWarnings.push(...lintTerminology({ loreDir, map, glossary, pages: lintPages, exclusions: termExclusions }));
  gateWarnings.push(...lintAnalogy({ glossary, pages: lintPages }));
  gateWarnings.push(...lintLength({ pages: lintPages }));
  gateWarnings.push(...lintDecisionHistory({ loreDir, pages: lintPages }));
  gateWarnings.push(...lintPitfalls({ pages: lintPages }));
  gateWarnings.push(...lintWriter({ loreDir }));

  // 排序：结构 → 术语 → 类比 → 长度 → 决策史 → 坑 → 写作，稳定输出便于比对。
  const order = new Map(GATE_NAMES.map((n, i) => [n, i]));
  gateWarnings.sort((a, b) => (order.get(a.gate) ?? 99) - (order.get(b.gate) ?? 99) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  let prior = { version: 1, pages: {} };
  try { prior = readGates(loreDir); }
  catch (e) { gateWarnings.push(warning('structure', '(gates)', 'gates-invalid', e.message)); }

  const all = dedupeById([...gateWarnings, ...coldReaderWarnings(prior)]);
  const withDispositions = applyDispositions(all, prior);
  const info = { terminology: summarizeTermExclusions(termExclusions) };
  const built = buildGates({ warnings: withDispositions, prior, now, info });
  writeGates(loreDir, built.file);

  const gates = {};
  for (const name of GATE_NAMES) gates[name] = withDispositions.filter(w => w.gate === name);

  return {
    stale, orphans, missing, unfolded, trailerOnly, deepConfig,
    clean: stale.length === 0 && orphans.length === 0 && missing.length === 0 && unfolded.length === 0 && trailerOnly.length === 0 && deepConfig.length === 0,
    // P3：warn 语义下的通过 = 无未处理 warning 且无 blocked（规格 §2.1-2 / §9）。
    gates, warnings: withDispositions, blocked: built.blocked, summary: built.summary, passed: built.summary.passed,
    info: built.info, gatesPath: gatesPath(loreDir),
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const loreDir = process.argv[2] ?? join(process.cwd(), '.lore');
  const r = lint({ loreDir });
  if (r.clean) {
    console.log('✓ lore lint: clean (no drift)');
  } else {
    if (r.stale.length) console.log(`stale (${r.stale.length}): ` + r.stale.map(s => `${s.page} (behind ${s.behind})`).join(', '));
    if (r.orphans.length) console.log(`orphans (${r.orphans.length}): ${r.orphans.join(', ')}`);
    if (r.missing.length) console.log(`missing (${r.missing.length}): ${r.missing.join(', ')} → run /lore:sync`);
    if (r.unfolded.length) console.log(`unfolded (${r.unfolded.length}): ${r.unfolded.join(', ')} → literal {{LORE_JOURNAL}} (re-run /lore:sync)`);
    if (r.trailerOnly.length) console.log(`trailer-only (${r.trailerOnly.length}): ` + r.trailerOnly.map(t => `${t.where}:${t.line} "${t.excerpt}"`).join('; ') + ' → why 剥掉 trailer 后无正文（不变量⑦：无正文不写 why）');
    if (r.deepConfig.length) console.log(`deep-config (${r.deepConfig.length}): ` + r.deepConfig.map(i => `${i.deepRoot}${i.mod ? `/${i.mod}` : ''} — ${i.message}`).join('; '));
  }

  // P3 闸门：warn 语义下的通过线（无未处理 warning 且无 blocked），与 legacy clean 分开展示。
  if (r.warnings.length || r.blocked.length) {
    const s = r.summary;
    console.log(`gates (${s.warnings} warnings · ${s.unhandled} unhandled · ${s.blocked} blocked): ` + (r.passed ? 'PASS' : 'NOT PASSED') + ' → ' + r.gatesPath);
    for (const w of r.warnings) {
      const tag = w.status === 'waived' ? 'waived: ' + w.reason : (w.status === 'fixed' ? 'fixed (warning still present)' : 'unhandled');
      console.log('  [' + w.gate + '] ' + w.page + ' — ' + w.message + '（' + tag + '）');
    }
    for (const b of r.blocked) console.log('  [blocked] ' + b.page + ' — ' + b.reason);
  } else {
    console.log('✓ gates passed: no warnings, no blocked pages');
  }

  // 术语闸排除项（代码符号 / 有页模块名 / 文件路径）：可观测但不参与 passed——与 gates.json 的 info 段同源。
  const excluded = r.info?.terminology;
  if (excluded && excluded.excluded > 0) {
    const parts = Object.entries(excluded.byReason)
      .filter(([, n]) => n > 0).map(([reason, n]) => reason + ' ' + n);
    console.log(`terminology excluded (${excluded.excluded}): ` + parts.join(' · ')
      + ' → ' + r.gatesPath + ' 的 info 段（不参与 passed 判定）');
    for (const reason of Object.keys(excluded.terms)) {
      if (excluded.terms[reason].length) console.log('  [' + reason + '] ' + excluded.terms[reason].join(', '));
    }
  }
  process.exit(0);
}
