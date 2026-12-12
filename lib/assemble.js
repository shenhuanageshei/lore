// lib/assemble.js —— P2 组装：四段（write 中间产物）+ 地图切片 + 术语表 → 完整页面
// （frontmatter + 8 个编号节）。决策史沿用既有 token 机制（{{LORE_JOURNAL}} / 哨兵区）物化。
//
// 依据：设计规格 §5（页面结构）、§8（生成管线）、§10（code_sha 永远由 finalize 盖）；
// 实施计划 §3.2 任务 2。
//
// 纪律：
//   · 纯函数：输入（page / map / write / glossary / journal 文本）→ 输出 markdown；无 IO。
//   · AI 不写机械字段：code_sha 不在这里出现（finalize 盖）；layer / tour_step 由地图算。
//   · 空段整段省略（含标题），不写空壳；编号保持 01–08 的原始号。
//   · 05 节吃地图里已有的实料（exports / defaultExport / symbols / entryScore+reasons / external /
//     unresolved），确定性拼装、每个列表有界并报总数（t-70，计划 §7.31）。
import { extractSections } from './section.js';
import { findModule, termsForPage } from './write.js';
// tour[].module 归一：旧 map.json 的 module 可能是模块对象（唯一实现见 lib/mapload.js）——
// 不归一会让 frontmatter 的 tour_step 与 04 节的「路线第 N 步」静默丢成「不在路线里」。
import { normalizeMapTour } from './mapload.js';

const BT = String.fromCharCode(96);
const code = s => BT + String(s) + BT;

export const JOURNAL_START = '<!-- LORE_JOURNAL:START -->';
export const JOURNAL_END = '<!-- LORE_JOURNAL:END -->';
export const JOURNAL_PLACEHOLDER = '暂无 journal 原子（跑 /lore:mine 补全）。';

// 页面相对路径：模块 id 是页面身份（spec §6.1 的 module id = 仓库相对路径），
// 落盘时压成 component/<slug>.md（一个轴目录下的扁平文件，manifest 的轴扫描才看得见）。
// slug = 路径分隔符换成 __；其它文件系统非法字符换成 _（不允许静默丢字）。
export function pageSlug(moduleId) {
  const raw = String(moduleId).replaceAll('\\', '/');
  const segs = raw.split('/');
  if (!raw || raw.startsWith('/')) throw new Error('lore: unsafe module id "' + moduleId + '"');
  return segs.map(seg => {
    if (!seg || seg === '.' || seg === '..') throw new Error('lore: unsafe module id "' + moduleId + '"');
    return seg.replace(/[<>:"|?*\x00-\x1f]/g, '_');
  }).join('__');
}

export function pageRelFor(moduleId) {
  return 'component/' + pageSlug(moduleId) + '.md';
}

// sections 索引：供 manifest 建索引（ask 节级命中 / lore_page(section) 切片）。
// 口径 = 既有 H2/H3 + <summary><b>①…</b> 提取器（新页的 8 个节标题也走这一条）。
export function sectionsOf(markdown) {
  return extractSections(markdown);
}

function tourStepOf(map, moduleId) {
  return (normalizeMapTour(map)?.tour ?? []).find(t => t && t.module === moduleId) ?? null;
}

function linkList(items) {
  return items.length ? items.map(code).join(' · ') : '无';
}

function requireWrite(write) {
  if (!write || typeof write !== 'object') throw new Error('lore: assemblePage requires the four-segment write artifact');
  for (const key of ['summary', 'analogy', 'thirtySeconds']) {
    if (!(key in write)) throw new Error('lore: write artifact is missing "' + key + '"');
  }
  if (!write.analogy || typeof write.analogy !== 'object') throw new Error('lore: write artifact analogy must be an object');
  for (const key of ['metaphor', 'breaksAt']) {
    if (typeof write.analogy[key] !== 'string' || write.analogy[key].trim() === '') {
      throw new Error('lore: write artifact analogy.' + key + ' must be a non-empty string');
    }
  }
  if (!Array.isArray(write.pitfalls)) throw new Error('lore: write artifact pitfalls must be an array');
  return write;
}

function frontmatter({ title, summary, module, tourStep }) {
  const lines = ['---'];
  lines.push('title: ' + title);
  lines.push('summary: ' + summary);
  lines.push('module: ' + module.id);
  lines.push('layer: ' + (module.layer ?? 0));
  lines.push('layer_name: ' + (module.layerName ?? ''));
  lines.push('tour_step: ' + (tourStep ? tourStep.step : ''));
  lines.push('---');
  return lines.join('\n');
}

function section(number, heading, bodyLines) {
  return ['## ' + number + ' ' + heading, '', ...bodyLines].join('\n');
}

// 04 节的「关系」三行：它用谁（本模块 import 的模块）/ 谁用它（依赖本模块的模块）/
// 它用到的外部包（有才列，没有就整行不出现）。
// 外部包绝不列进「谁用它」——fs / path 不依赖本模块，是本模块依赖它们（2026-12-05 冷读者实测纠正）。
function positionSection(module, tour) {
  const rows = [
    '| 关系 | 模块 | 说明 |',
    '| --- | --- | --- |',
    '| 它用谁 | ' + linkList(module.downstream ?? []) + ' | 本模块 import 的模块（顺着依赖读的下一步） |',
    '| 谁用它 | ' + linkList(module.upstream ?? []) + ' | 依赖本模块的模块（入边） |',
  ];
  const external = (module.external ?? []).filter(Boolean);
  if (external.length) {
    rows.push('| 它用到的外部包 | ' + linkList(external) + ' | 本模块 import 的外部包（不计入扇入 / 扇出） |');
  }
  // 路线说明 why 容错：手改 / 旧地图可能缺该字段（或写成空白）。缺失时只输出「第 N 步」，
  // 绝不渲染成「第 N 步（undefined）」——也不拿别的字段冒充路线说明。
  const tourWhy = tour && typeof tour.why === 'string' ? tour.why.trim() : '';
  const meta = [
    '- 层：' + (module.layerName ?? '未知层') + '（依赖深度第 ' + (Number(module.layer ?? 0) + 1) + ' 层）',
    '- 深度：' + (module.depth ?? 0) + ' · 扇入 / 扇出：' + (module.fanIn ?? 0) + ' / ' + (module.fanOut ?? 0),
    '- 路线：' + (tour ? '第 ' + tour.step + ' 步' + (tourWhy ? '（' + tourWhy + '）' : '') : '不在路线里'),
  ];
  return section('04', '它在全局里的位置', [...meta, '', ...rows]);
}

// ---------- 05 节「入口与约定」（t-70，计划 §7.31）----------
// 这一节以前只拼 sources / extracted / unresolved 三行——对一个 568 行、19 个 export 的模块，
// 读完拿不到任何「入口与约定」的信息。地图里其实早就有 exports / defaultExport / symbols /
// entryScore+reasons / external（map v2 起），本节只是**确定性拼装**它们：
//   · 零 AI、零新增抽取、不改地图格式；输入仍是 assemblePage 拿到的同一份 map 切片。
//   · 每个列表都有界（EXPORT_LIMIT / REASON_LIMIT / EXTERNAL_LIMIT）并带「共 N 个」兜底，
//     绝不静默截断（大模块不撑爆页面，也不让人以为列全了）。
//   · 字段缺失 ≠ 「没有」：exports 不是数组（旧地图）时如实说「地图里没有 exports 字段」，
//     不冒充「无对外出口（模块靠副作用工作）」——后者只用于「字段在且为空」这一种事实。
const EXPORT_LIMIT = 12;          // 设计原文：最多 12 个，超出写「…共 N 个」
const REASON_LIMIT = 5;           // 设计原文：reasons 最多 5 条
const EXTERNAL_LIMIT = 10;        // 设计原文：external 最多 10 个，超出写总数
const NO_EXPORT_LINE = '无对外出口（模块靠副作用工作）';
const OLD_MAP_EXPORT_LINE = '地图里没有 exports 字段（地图太旧：跑 "lore map" 重新生成后再看）';

// 确定性排序：按字符码点比较（与 lib/outcap.js 的 cmpStr 同口径），不依赖运行环境的 locale，
// 于是「同一份 map → 逐字节相同的页面」成立（map 本身的 exports 已排序，这里再排一次是为了
// 让旧地图 / 手改地图也稳定）。
const cmpStr = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

// 符号 kind 的中文标签（只影响标签，不参与计数）；没登记的 kind 原样输出，不吞、不猜。
const SYMBOL_KIND_LABEL = new Map([
  ['function', '函数'],
  ['const', '常量'],
  ['class', '类'],
  ['let', '变量'],
  ['var', '变量'],
  ['method', '方法'],
  ['interface', '接口'],
  ['type', '类型'],
  ['enum', '枚举'],
]);
// 固定顺序 = 设计原文的「函数 · 常量 · 类」；未登记的 kind 排后面按名字升序（确定性）。
const SYMBOL_KIND_ORDER = ['function', 'const', 'class', 'let', 'var', 'method', 'interface', 'type', 'enum'];

// 有界列表：列表体 + 截断兜底。截断时把**真实总数**写出来，绝不静默丢弃。
function boundedList(items, limit) {
  const total = items.length;
  const body = items.slice(0, limit).map(code).join(' · ');
  if (total > limit) return body + ' …共 ' + total + ' 个（已列前 ' + limit + ' 个）';
  return body + '（共 ' + total + ' 个）';
}

// 符号规模：按 symbols[].kind 分组计数，形如「函数 33 · 常量 9 · 类 3 · 共 45 个符号」。
// 空/缺省 → null（该行整行不出现，不写空壳）；不同 kind 落到同一个标签（let / var → 变量）时合并计数。
function symbolScaleLine(symbols) {
  if (!Array.isArray(symbols) || symbols.length === 0) return null;
  const counts = new Map();
  const rank = new Map();
  for (const sym of symbols) {
    const kind = typeof sym?.kind === 'string' && sym.kind ? sym.kind : 'other';
    const label = SYMBOL_KIND_LABEL.get(kind) ?? kind;
    const idx = SYMBOL_KIND_ORDER.indexOf(kind);
    if (!counts.has(label)) {
      counts.set(label, 0);
      rank.set(label, idx < 0 ? SYMBOL_KIND_ORDER.length : idx);
    }
    counts.set(label, counts.get(label) + 1);
  }
  const labels = [...counts.keys()].sort((a, b) => rank.get(a) - rank.get(b) || cmpStr(a, b));
  const parts = labels.map(label => label + ' ' + counts.get(label));
  return '- 符号规模：' + parts.join(' · ') + ' · 共 ' + symbols.length + ' 个符号';
}

// 入口分 + 理由（「为什么从这里读起」的依据）。
// entryScore 缺失 / 非数值 → null（该行不出现，绝不写 null）；数值（含 0）照实给出。
function entryScoreLine(module) {
  const score = Number.isFinite(module.entryScore) ? module.entryScore : null;
  if (score === null) return null;
  const reasons = (Array.isArray(module.reasons) ? module.reasons : [])
    .filter(reason => typeof reason === 'string' && reason.trim() !== '');
  if (score <= 0 && reasons.length === 0) return '- 入口分：' + score + '（不是入口点）';
  const shown = reasons.slice(0, REASON_LIMIT);
  const suffix = reasons.length > REASON_LIMIT
    ? '…共 ' + reasons.length + ' 条（已列前 ' + REASON_LIMIT + ' 条）'
    : '';
  const trail = shown.length ? shown.join('；') + suffix : '无加分理由';
  return '- 入口分：' + score + '（' + trail + '）';
}

function entriesSection(map, module) {
  const sources = module.sources ?? [module.id];
  const lines = ['- 源文件：' + sources.map(code).join(' · ')];
  lines.push('- 解析：' + (module.extracted
    ? '已抽取' + (module.language ? '（' + module.language + '）' : '（语言未知）')
    : '未抽取（只保证文件级依赖，不编造 import 边）'));

  // 对外出口：稳定排序 + 有界。字段缺失（旧地图）与「字段在但为空」是两件不同的事实。
  if (Array.isArray(module.exports)) {
    const exportList = module.exports.filter(name => typeof name === 'string' && name.trim() !== '').sort(cmpStr);
    lines.push('- 对外出口：' + (exportList.length ? boundedList(exportList, EXPORT_LIMIT) : NO_EXPORT_LINE));
  } else {
    lines.push('- 对外出口：' + OLD_MAP_EXPORT_LINE);
  }
  // 默认导出单独一行（不是 exports 的一项）；没有就不写这一行（不编造、不占位）。
  const defaultExport = typeof module.defaultExport === 'string' ? module.defaultExport.trim() : '';
  if (defaultExport) lines.push('- 默认导出：' + code(defaultExport));

  const scale = symbolScaleLine(module.symbols);
  if (scale) lines.push(scale);

  const scoreLine = entryScoreLine(module);
  if (scoreLine) lines.push(scoreLine);

  // 外部依赖：有界清单；字段在但为空 → 「无」；字段缺失（旧地图）→ 整行不出现（不冒充「没有」）。
  if (Array.isArray(module.external)) {
    const external = module.external
      .filter(name => typeof name === 'string' && name.trim() !== '')
      .sort(cmpStr);
    lines.push('- 外部依赖：' + (external.length ? boundedList(external, EXTERNAL_LIMIT) : '无'));
  }

  // 未解析引用：维持既有口径（逐条列出，不静默丢弃）。
  const unresolved = (map?.unresolved ?? []).filter(u => u && sources.includes(u.file));
  if (unresolved.length) {
    lines.push('- 未解析的引用（逐条列出，不静默丢弃）：');
    for (const u of unresolved) {
      lines.push('  - ' + code(u.file) + ' ← ' + code(u.specifier) + '（' + u.reason + '）');
    }
  } else {
    lines.push('- 未解析的引用：无');
  }
  return section('05', '入口与约定', lines);
}

function pitfallsSection(pitfalls) {
  return section('06', '坑与边界', pitfalls.map(p => '- ' + p));
}

function termsSection(glossary, module) {
  const terms = termsForPage(glossary, module.id);
  if (!terms.length) return null;
  const lines = [];
  for (const t of terms) lines.push('- ' + code(t.term) + ' —— ' + (t.plain ?? '（术语表未写人话）'));
  return section('08', '本页用到的词', lines);
}

function journalSection(journal) {
  const md = typeof journal === 'string' && journal.trim() ? journal.trim() : JOURNAL_PLACEHOLDER;
  return section('07', '决策史', [JOURNAL_START, md, JOURNAL_END]);
}

// assemblePage({page, map, write, glossary, journal}) → 完整 markdown。
//   page: {id | module, title?, path?}
//   map:  map.json
//   write: .state/write/<page>.json（四段在顶层）
//   glossary: glossary.json（可选）
//   journal: 已渲染的决策史 markdown（可选；缺省用占位，finalize 会传真实内容）
export function assemblePage({ page = {}, map, write, glossary = null, journal = null } = {}) {
  if (!map || !Array.isArray(map.modules)) throw new Error('lore: assemblePage requires map.json');
  const pageId = String(page.module ?? page.id ?? '').trim();
  if (!pageId) throw new Error('lore: assemblePage requires page.id (module id)');
  const module = findModule(map, pageId);
  if (!module) throw new Error('lore: module "' + pageId + '" not found in map.json — cannot assemble its page');
  const segments = requireWrite(write);
  const tour = tourStepOf(map, module.id);
  const title = String(page.title ?? module.id);
  const out = [];

  out.push(frontmatter({ title, summary: segments.summary, module, tourStep: tour }));
  out.push('');
  out.push('# ' + title);
  out.push('');
  out.push('> ' + [
    (module.layerName ?? '未知层'),
    tour ? '路线第 ' + tour.step + ' 步' : '不在路线里',
    '扇入 ' + (module.fanIn ?? 0) + ' / 扇出 ' + (module.fanOut ?? 0),
  ].join(' · '));
  out.push('');
  out.push(section('01', '一句话', [segments.summary]));
  out.push('');
  out.push(section('02', '可以把它想成', [
    '**' + segments.analogy.metaphor + '**',
    '',
    '这个比方在哪里不成立：' + segments.analogy.breaksAt,
  ]));
  out.push('');
  out.push(section('03', '30 秒看懂', [segments.thirtySeconds]));
  out.push('');
  out.push(positionSection(module, tour));
  out.push('');
  out.push(entriesSection(map, module));

  const pitfalls = segments.pitfalls ?? [];
  if (pitfalls.length) {
    out.push('');
    out.push(pitfallsSection(pitfalls));
  }
  out.push('');
  out.push(journalSection(journal));

  const terms = termsSection(glossary, module);
  if (terms) {
    out.push('');
    out.push(terms);
  }

  return out.join('\n').replace(/\n+$/, '') + '\n';
}
