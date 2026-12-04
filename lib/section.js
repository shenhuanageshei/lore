// lib/section.js —— wiki 页节级操作（P4：面向新的 8 节页；旧两档页保留兼容出口）。
// manifest（节索引）/ ask（节命中+切片）/ mcp（view=agent / section 参数）/ assemble（sectionsOf）共享。
// 全部机械文本操作：无标题就退化原样，不崩、不编造。
//
// 依据：设计规格 §5（每页 8 个编号节）、§11（消费端 lore_page 支持按节取）。
// 纪律：节的标准名只有一处（PAGE_SECTIONS）；别名解析（07 / 决策史 / Decision history）都走它。

export const PAGE_SECTIONS = Object.freeze([
  { number: '01', title: '一句话' },
  { number: '02', title: '可以把它想成' },
  { number: '03', title: '30 秒看懂' },
  { number: '04', title: '它在全局里的位置' },
  { number: '05', title: '入口与约定' },
  { number: '06', title: '坑与边界' },
  { number: '07', title: '决策史' },
  { number: '08', title: '本页用到的词' },
]);

const SECTION_BY_NUMBER = new Map(PAGE_SECTIONS.map(s => [s.number, s]));
const SECTION_BY_TITLE = new Map(PAGE_SECTIONS.map(s => [s.title, s]));
// 旧页 / agent 惯用别名：只映射到标准节号，不改写页面内容。
const TITLE_ALIASES = new Map([
  ['decision history', '07'],
  ['决策历史', '07'],
  ['决策与时间线', '07'],
]);

const MD_HEADING = /^(#{2,3})\s+(.+?)\s*$/;                       // ## / ### 标题
const SUMMARY_HEADING = /<summary><b>([①②③④⑤⑥⑦⑧][^<]*)<\/b>/;   // 旧机制档折叠节
const NUMBERED = /^(\d{2})\s+(.+)$/;
const BT = String.fromCharCode(96);
const FENCE_START = new RegExp('^' + BT + BT + BT);

export function parseHeading(heading) {
  const text = String(heading ?? '').trim();
  const m = NUMBERED.exec(text);
  if (m && SECTION_BY_NUMBER.has(m[1])) {
    const std = SECTION_BY_NUMBER.get(m[1]);
    return { number: std.number, title: m[2].trim(), heading: text };
  }
  return { number: null, title: text, heading: text };
}

// 提取节列表 [{heading, number, title, line, kind}]（line 从 0 计，指标题所在行）。
// number 只在新 8 节页出现；旧页仍是 number:null——调用方不许把「没编号」当成 01。
export function extractSections(text) {
  const lines = (text ?? '').split('\n');
  const out = [];
  let fence = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (FENCE_START.test(line)) fence = !fence;
    if (!fence) {
      const m = line.match(MD_HEADING);
      if (m) {
        const parsed = parseHeading(m[2]);
        out.push({ heading: parsed.heading, number: parsed.number, title: parsed.title, line: i, kind: 'md' });
        continue;
      }
    }
    const s = line.match(SUMMARY_HEADING);
    if (s) out.push({ heading: s[1].trim(), number: null, title: s[1].trim(), line: i, kind: 'summary' });
  }
  return out;
}

// 任意「节选择器」→ 标准节号：7 / 07 / 07 决策史 / 决策史 / Decision history 都收。
// 无编号旧页的标题按原样返回（调用方再做精确比较）。
export function canonicalSectionKey(value) {
  const raw = String(value ?? '').trim();
  if (!raw) return null;
  if (/^\d$/.test(raw)) {
    const two = '0' + raw;
    return SECTION_BY_NUMBER.has(two) ? two : null;
  }
  if (/^0[1-8]$/.test(raw)) return raw;
  const numbered = NUMBERED.exec(raw);
  if (numbered && SECTION_BY_NUMBER.has(numbered[1])) return numbered[1];
  if (SECTION_BY_TITLE.has(raw)) return SECTION_BY_TITLE.get(raw).number;
  const alias = TITLE_ALIASES.get(raw.toLowerCase());
  if (alias) return alias;
  return null;
}

function sectionMatches(section, wanted) {
  const raw = String(wanted ?? '').trim();
  if (!raw) return false;
  if (section.heading === raw) return true;
  const key = canonicalSectionKey(raw);
  if (key && section.number === key) return true;
  if (!key) return section.title === raw;                            // 旧页：按原标题精确匹配
  return false;
}

// 取单节内容：md 标题切到下一同级/更高级标题；<summary> 节切到 </details>。未知节 → null。
export function sliceSection(text, heading) {
  const lines = (text ?? '').split('\n');
  const sections = extractSections(text);
  const hit = sections.find(s => sectionMatches(s, heading));
  if (!hit) return null;
  const startLine = lines[hit.line];
  const md = startLine.match(MD_HEADING);
  let end = lines.length;
  if (md) {
    const level = md[1].length;
    for (let i = hit.line + 1; i < lines.length; i++) {
      const m = lines[i].match(MD_HEADING);
      if (m && m[1].length <= level) { end = i; break; }
    }
  } else {
    for (let i = hit.line + 1; i < lines.length; i++) {
      if (lines[i].includes('</details>')) { end = i + 1; break; }
    }
  }
  return lines.slice(hit.line, end).join('\n');
}

// agent 视图（P4）：8 节页只留机制骨架 —— 01（一句话）/ 04（位置）/ 05（入口）/ 06（坑），
// 07（决策史）换成按需取的指针；02 类比 / 03 大白话 / 08 术语留给人类读者（省约 60% token）。
// 旧两档页（无编号节）走下方 legacyAgentView，行为与原实现一致（P4b 删旧页前仍可用）。
const DH_POINTER = '> 决策史按需取：lore_page section="07 决策史"（或 lore_ask "<主题> 为什么"）。';
const AGENT_KEEP = new Set(['01', '04', '05', '06']);

export function agentView(text) {
  const src = String(text ?? '');
  const numbered = extractSections(src).filter(s => s.number);
  if (!numbered.length) return legacyAgentView(src);
  const lines = src.split('\n');
  const heads = [];
  let fence = false;
  for (let i = 0; i < lines.length; i++) {
    if (FENCE_START.test(lines[i])) fence = !fence;
    if (fence) continue;
    const m = lines[i].match(/^##\s+(.+?)\s*$/);
    if (m) {
      const parsed = parseHeading(m[1]);
      heads.push({ line: i, number: parsed.number, title: parsed.title });
    }
  }
  if (!heads.length) return src;
  const out = [];
  out.push(...lines.slice(0, heads[0].line));                       // frontmatter / 标题 / 导语
  for (let k = 0; k < heads.length; k++) {
    const start = heads[k].line;
    const end = k + 1 < heads.length ? heads[k + 1].line : lines.length;
    const number = heads[k].number;
    if (number && AGENT_KEEP.has(number)) {
      out.push(...lines.slice(start, end));
      continue;
    }
    if (number === '07') {
      out.push(lines[start], '', DH_POINTER, '');
    }
    // 02 / 03 / 08 与未编号的旧节一律丢弃（机制骨架之外的人读内容）
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').replace(/\s+$/, '') + '\n';
}

function legacyAgentView(text) {
  let lines = String(text ?? '').split('\n');
  // 1. 剥旧「概览」档（## 概览 → ## 机制详解 之间；无两档结构则跳过）
  let start = -1, end = -1;
  for (let i = 0; i < lines.length; i++) {
    if (/^##\s+概览\s*$/.test(lines[i]) && start === -1) start = i;
    else if (/^##\s+机制详解\s*$/.test(lines[i])) { end = i; break; }
  }
  if (start !== -1 && end !== -1 && end > start) lines = [...lines.slice(0, start), ...lines.slice(end)];
  // 2. 决策史物化区 → 指针行
  const di = lines.findIndex(l => /^##\s+(?:Decision history|决策史|决策历史|决策与时间线)\s*$/i.test(l));
  if (di !== -1) {
    let dEnd = lines.length;
    for (let i = di + 1; i < lines.length; i++) if (/^##\s+/.test(lines[i])) { dEnd = i; break; }
    lines = [...lines.slice(0, di + 1), '', DH_POINTER, '', ...lines.slice(dEnd)];
  }
  return lines.join('\n');
}
