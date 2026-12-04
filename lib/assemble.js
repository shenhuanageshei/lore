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
import { extractSections } from './section.js';
import { findModule, termsForPage } from './write.js';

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
  return (map?.tour ?? []).find(t => t && t.module === moduleId) ?? null;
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
  const meta = [
    '- 层：' + (module.layerName ?? '未知层') + '（依赖深度第 ' + (Number(module.layer ?? 0) + 1) + ' 层）',
    '- 深度：' + (module.depth ?? 0) + ' · 扇入 / 扇出：' + (module.fanIn ?? 0) + ' / ' + (module.fanOut ?? 0),
    '- 路线：' + (tour ? '第 ' + tour.step + ' 步（' + tour.why + '）' : '不在路线里'),
  ];
  return section('04', '它在全局里的位置', [...meta, '', ...rows]);
}

function entriesSection(map, module) {
  const sources = module.sources ?? [module.id];
  const lines = ['- 源文件：' + sources.map(code).join(' · ')];
  lines.push('- 解析：' + (module.extracted
    ? '已抽取' + (module.language ? '（' + module.language + '）' : '（语言未知）')
    : '未抽取（只保证文件级依赖，不编造 import 边）'));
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
