// site/shell.mjs —— atlas 壳的纯函数层（零依赖；Node 可直测，浏览器由 site/index.html import）。
//
// 依据：设计规格 §11（消费端）、§12（视觉规范：主题 / 断点 / 组件 / 图清单）；
// 实施计划 §5.2 任务 1；视觉参考 docs/superpowers/notes/2026-12-03-lore-wiki-redesign/。
//
// 纪律：
//   · 渲染仍是纯函数：输入（manifest / map.json / glossary / gates / 页面 markdown）→ 输出（模型 / HTML 片段）；
//     没有取数、没有 DOM 交互。
//   · **唯一例外**：lore-spot 自定义元素的取图水合（injectIllustration：fetch SVG 文本 → innerHTML 注入，
//     仅浏览器；Node 里没有 HTMLElement 时整块跳过）。除此之外，取数与 DOM 交互仍只在 site/index.html 里。
//   · 零依赖：只用标准 JS，无框架、无 CDN、无外部字体。
//   · 不撒谎：取不到的值显示「—」/「未知」，绝不输出 undefined / [object Object] / null。
//   · 页面结构固定：8 个编号节，缺哪节就显式显示空态文案，不伪造内容。

const BT = String.fromCharCode(96);
const FENCE_RE = new RegExp('^' + BT + BT + BT);

// ---------------------------------------------------------------------------
// 主题（规格 §12.1）：html[data-theme][data-accent] + CSS 变量；默认深色 + 电光蓝。
// ---------------------------------------------------------------------------
export const PREFS_STORAGE_KEY = 'lore-atlas-prefs';
export const THEMES = Object.freeze(['dark', 'light']);
export const ACCENTS = Object.freeze(['blue', 'gold', 'teal']);
export const DEFAULT_PREFS = Object.freeze({ theme: 'dark', accent: 'blue' });

const hasOwn = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);

function queryParam(query, key) {
  if (query == null) return null;
  if (typeof query === 'string') {
    const q = query.replace(/^\?/, '');
    for (const part of q.split('&')) {
      const i = part.indexOf('=');
      if (i <= 0) continue;
      try {
        if (decodeURIComponent(part.slice(0, i)) === key) return decodeURIComponent(part.slice(i + 1));
      } catch { /* 坏 escape 当没有这个参数 */ }
    }
    return null;
  }
  if (typeof query.get === 'function') {
    try { return query.get(key); } catch { return null; }
  }
  return hasOwn(query, key) ? query[key] : null;
}

// 只接受白名单取值；非法值忽略（不写进偏好，也不静默套一个别的值扮成用户选择）。
export function normalizePrefs(input, fallback = DEFAULT_PREFS) {
  const base = fallback ?? DEFAULT_PREFS;
  const theme = THEMES.includes(input?.theme) ? input.theme : (THEMES.includes(base.theme) ? base.theme : DEFAULT_PREFS.theme);
  const accent = ACCENTS.includes(input?.accent) ? input.accent : (ACCENTS.includes(base.accent) ? base.accent : DEFAULT_PREFS.accent);
  return { theme, accent };
}

// 优先级：URL 参数 > localStorage > 默认（与设计稿 atlas.js 同口径）。
export function resolvePrefs({ query = null, stored = null } = {}) {
  let base = DEFAULT_PREFS;
  if (stored && typeof stored === 'object') base = normalizePrefs(stored, DEFAULT_PREFS);
  return normalizePrefs({
    theme: queryParam(query, 'theme') ?? base.theme,
    accent: queryParam(query, 'accent') ?? base.accent,
  }, base);
}

export function serializePrefs(prefs) {
  return JSON.stringify(normalizePrefs(prefs, DEFAULT_PREFS));
}

export function parseStoredPrefs(raw) {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(String(raw));
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch { return null; }
}

// ---------------------------------------------------------------------------
// 布局断点（规格 §12.2）。数值是契约：CSS 的媒体查询与本函数必须同口径。
// ---------------------------------------------------------------------------
export const LAYOUT = Object.freeze({
  proseWidth: 980,
  wide: 2000,          // ≥2000：三栏（左 320 / 正文 980 / 右 ≥420，整体最大 2080）
  mid: 1440,           // 1440–1999：两栏（正文 980 可收缩 + 右 ≥400，整体最大 1560）
  narrow: 1120,        // 1120–1439：两栏（正文自适应 + 右 400）
  leftWidth: 320,
  railWide: 420,
  railMid: 400,
  railNarrow: 400,
  maxWide: 2080,
  maxMid: 1560,
});

// 断点判定：给窗口宽度 → 栏结构与各列宽度。UI 与测试共用这一个判定，不各写一套。
export function layoutFor(width) {
  const w = Number(width);
  if (!Number.isFinite(w) || w <= 0) {
    return { mode: 'single', columns: 1, left: false, rail: 'stacked', proseWidth: 'auto', railWidth: null, maxWidth: null };
  }
  if (w >= LAYOUT.wide) {
    return { mode: 'wide', columns: 3, left: true, rail: 'side', proseWidth: LAYOUT.proseWidth, railWidth: LAYOUT.railWide, maxWidth: LAYOUT.maxWide };
  }
  if (w >= LAYOUT.mid) {
    return { mode: 'mid', columns: 2, left: false, rail: 'side', proseWidth: LAYOUT.proseWidth, railWidth: LAYOUT.railMid, maxWidth: LAYOUT.maxMid };
  }
  if (w >= LAYOUT.narrow) {
    return { mode: 'narrow', columns: 2, left: false, rail: 'side', proseWidth: 'auto', railWidth: LAYOUT.railNarrow, maxWidth: null };
  }
  return { mode: 'single', columns: 1, left: false, rail: 'stacked', proseWidth: 'auto', railWidth: null, maxWidth: null };
}

// ---------------------------------------------------------------------------
// 小工具
// ---------------------------------------------------------------------------
export function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
}

const dash = value => (value === null || value === undefined || value === '' ? '—' : String(value));
const codeHtml = value => '<code>' + escapeHtml(value) + '</code>';

export function fmtDate(iso) {
  const s = String(iso ?? '');
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if (!m) return dash(iso);
  return m[1] + '-' + m[2] + '-' + m[3];
}

export function fmtDateTime(iso) {
  const s = String(iso ?? '');
  const m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})/.exec(s);
  if (!m) return fmtDate(iso);
  return m[1] + '-' + m[2] + '-' + m[3] + ' ' + m[4] + ':' + m[5];
}

// 时间戳 → **浏览器本地时间**（计划 §7.41：「自动重试将在此之后再试」必须按用户的钟显示）。
// 与 fmtDateTime 的区别：那个只把 ISO 里的字段摆好看（等于 UTC 读数），这个真的换时区。
export function fmtLocalDateTime(iso) {
  const d = new Date(String(iso ?? ''));
  if (Number.isNaN(d.getTime())) return dash(iso);
  const p = n => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate())
    + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
}

export function countChars(text) {
  return [...String(text ?? '')].length;
}

// ---------------------------------------------------------------------------
// markdown（页面正文由 lib/assemble.js 生成；这里只渲染生成器会产出的子集）
// 刻意**不**放行裸 HTML：输入是机器生成的，但渲染器仍按文本转义，避免将来复用时变成注入面。
// ---------------------------------------------------------------------------
export function stripFrontmatter(md) {
  const text = String(md ?? '');
  if (!text.startsWith('---')) return text;
  const end = text.indexOf('\n---', 3);
  if (end === -1) return text;
  return text.slice(end + 4).replace(/^\r?\n/, '');
}

// 数值字段白名单。**不放布尔字段**（如 stale）：Number('true') === NaN → 0，会把「已过期」
// 读成「不过期」（计划 §7.16.4 / t-42，此前是埋雷；当前无消费方）。布尔字段按原文透传，见下。
const NUMERIC_FM = new Set(['layer', 'tour_step', 'atoms', 'commits']);

export function parseFrontmatter(md) {
  const text = String(md ?? '');
  if (!text.startsWith('---')) return { data: {}, body: text };
  const end = text.indexOf('\n---', 3);
  if (end === -1) return { data: {}, body: text };
  const block = text.slice(3, end).trim();
  const body = text.slice(end + 4).replace(/^\r?\n/, '');
  const data = {};
  for (const line of block.split('\n')) {
    const idx = line.indexOf(':');
    if (idx === -1) continue;
    const key = line.slice(0, idx).trim();
    if (!key) continue;
    let value = line.slice(idx + 1).trim();
    // 与 lib/manifest.js 的 parseFrontmatter 口径必须一致：先 trim、再剥首尾各一个引号（顺序不许换），
    // 剥完才进数值白名单——同一段 frontmatter 在两个解析器里必须给出同一个值。
    value = value.replace(/^["']|["']$/g, '');
    if (NUMERIC_FM.has(key)) {
      const n = Number(value);
      data[key] = Number.isFinite(n) ? n : 0;
    } else {
      // 非数值字段保留原文（布尔字段 stale 就在这里：'true' / 'false' 原样透传，
      // 绝不 Number()——那会把 true 变成 0，见表头注释）。
      data[key] = value;
    }
  }
  return { data, body };
}

const INLINE_CODE_RE = new RegExp(BT + '([^' + BT + ']+)' + BT, 'g');

// markdown 链接的 href 白名单（XSS 面，2026-12-07）：只放行页内锚点 #、站内绝对/相对路径 /，
// 以及 http(s)://。javascript: / data: / vbscript: / 协议相对 //host 等一律按纯文本渲染——
// 绝不生成 <a>（读者看到一个链接文字，但点不动、也执行不了脚本）。
const SAFE_HREF_RE = /^(?:#|\/(?!\/)|https?:\/\/)/i;

function renderInline(text) {
  return escapeHtml(text)
    .replace(INLINE_CODE_RE, (_, c) => '<code>' + c + '</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_, label, href) => {
      const target = String(href ?? '').trim();
      if (!SAFE_HREF_RE.test(target)) return label;
      return '<a href="' + target.replace(/"/g, '&quot;') + '">' + label + '</a>';
    });
}

// 行级 markdown 渲染：标题 / 段落 / 列表 / 引用 / 表格 / 围栏代码。LF 输入约定（wiki 由 sync 以 LF 写出）。
export function renderMarkdown(md) {
  const lines = String(md ?? '').split('\n');
  let html = '';
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (FENCE_RE.test(line)) {
      const lang = line.slice(3).trim();
      let buf = '';
      i++;
      while (i < lines.length && !FENCE_RE.test(lines[i])) { buf += lines[i] + '\n'; i++; }
      i++;
      html += '<pre data-lang="' + escapeHtml(lang) + '"><code>' + escapeHtml(buf) + '</code></pre>';
      continue;
    }
    if (/^### /.test(line)) { html += '<h3>' + renderInline(line.slice(4)) + '</h3>'; i++; continue; }
    if (/^## /.test(line)) { html += '<h3>' + renderInline(line.slice(3)) + '</h3>'; i++; continue; }
    if (/^# /.test(line)) { html += '<h3>' + renderInline(line.slice(2)) + '</h3>'; i++; continue; }
    if (/^> ?/.test(line)) {
      const parts = [];
      while (i < lines.length && /^> ?/.test(lines[i])) { parts.push(renderInline(lines[i].replace(/^> ?/, ''))); i++; }
      html += '<blockquote>' + parts.join('<br>') + '</blockquote>';
      continue;
    }
    if (/^[-*] /.test(line)) {
      let buf = '<ul>';
      while (i < lines.length && /^[-*] /.test(lines[i])) { buf += '<li>' + renderInline(lines[i].slice(2)) + '</li>'; i++; }
      html += buf + '</ul>';
      continue;
    }
    if (/^\|/.test(line)) {
      const rows = [];
      while (i < lines.length && /^\|/.test(lines[i])) { rows.push(lines[i]); i++; }
      const body = rows
        .filter(r => !/^\|[\s\-:|]+\|?\s*$/.test(r))
        .map((r, ri) => {
          const cells = r.replace(/^\||\|$/g, '').split('|').map(c => c.trim());
          const tag = ri === 0 ? 'th' : 'td';
          return '<tr>' + cells.map(c => '<' + tag + '>' + renderInline(c) + '</' + tag + '>').join('') + '</tr>';
        }).join('');
      html += '<table>' + body + '</table>';
      continue;
    }
    if (/^---\s*$/.test(line)) { html += '<hr>'; i++; continue; }
    if (line.trim() === '') { i++; continue; }
    html += '<p>' + renderInline(line) + '</p>';
    i++;
  }
  return html;
}

// ---------------------------------------------------------------------------
// 页面结构（规格 §5 / §11）：8 个编号节，顺序固定。缺失 → 显式空态，不伪造。
// ---------------------------------------------------------------------------
export const PAGE_SECTION_TITLES = Object.freeze({
  '01': '一句话',
  '02': '可以把它想成',
  '03': '30 秒看懂',
  '04': '它在全局里的位置',
  '05': '入口与约定',
  '06': '坑与边界',
  '07': '决策史',
  '08': '本页用到的词',
});
export const PAGE_SECTION_ORDER = Object.freeze(['01', '02', '03', '04', '05', '06', '07', '08']);
export const SECTION_SOURCE = Object.freeze({
  '01': 'ai', '02': 'ai', '03': 'ai', '04': 'prog', '05': 'prog', '06': 'ai', '07': 'prog', '08': 'prog',
});
export const EMPTY_SECTION_TEXT = '这一节还没有内容（生成器省略了空节，不写空壳）。';

export function parseSectionHeading(heading) {
  const text = String(heading ?? '').trim();
  const m = /^(\d{2})\s+(.+)$/.exec(text);
  if (m && hasOwn(PAGE_SECTION_TITLES, m[1])) return { number: m[1], title: m[2].trim() };
  return { number: null, title: text };
}

// 把整页 markdown 切成 frontmatter / 导语 / H2 节。围栏代码块里的 ## 不是标题。
export function parseSections(md) {
  const { data, body } = parseFrontmatter(md);
  const lines = body.split('\n');
  const sections = [];
  const pre = [];
  let current = null;
  let fence = false;
  for (const line of lines) {
    if (FENCE_RE.test(line)) fence = !fence;
    if (!fence) {
      const m = /^##\s+(.+?)\s*$/.exec(line);
      if (m) {
        const head = parseSectionHeading(m[1]);
        current = { heading: m[1], number: head.number, title: head.title, lines: [] };
        sections.push(current);
        continue;
      }
    }
    if (current) current.lines.push(line); else pre.push(line);
  }
  return {
    frontmatter: data,
    preamble: pre.join('\n').trim(),
    sections: sections.map(s => ({ number: s.number, title: s.title, heading: s.heading, body: s.lines.join('\n').trim() })),
  };
}

// 决策史列表 → 时间线条目。格式真源是 lib/sync.js 的 renderDecisionHistory：
// - **title** — why (sha, date)（无 sha 的是 (date)），无 sha 原子另带 atom-id 载体。
const DECISION_ID_SPAN = / ?<span class="atom-id" title="([^"]*)"[^>]*>[\s\S]*?<\/span>\s*$/;
const DECISION_SHA_DATE = /^([0-9a-f]{4,40}),\s*(\d{4}-\d{2}-\d{2})$/i;
const DECISION_DATE_ONLY = /^(\d{4}-\d{2}-\d{2})$/;

export function parseDecisionEntries(md) {
  const out = [];
  for (const raw of String(md ?? '').split('\n')) {
    let line = raw.trim();
    if (!line || line.startsWith('<!--') || /^#{1,6}\s/.test(line)) continue;
    if (!/^[-*]\s+/.test(line)) continue;
    line = line.replace(/^[-*]\s+/, '');
    let atomId = null;
    const idm = DECISION_ID_SPAN.exec(line);
    if (idm) { atomId = idm[1]; line = line.slice(0, idm.index).trim(); }
    const meta = /\(([^()]*)\)\s*$/.exec(line);
    const fields = meta ? meta[1].trim() : '';
    const shaDate = DECISION_SHA_DATE.exec(fields);
    const dateOnly = DECISION_DATE_ONLY.exec(fields);
    let version = '—';
    let date = '—';
    let change = line;
    if (meta && (shaDate || dateOnly)) {
      change = line.slice(0, meta.index).trim();
      if (shaDate) { version = shaDate[1]; date = shaDate[2]; }
      else { version = atomId ?? '—'; date = dateOnly[1]; }
    }
    const split = /^\*\*([^*]+)\*\*\s*(?:—\s*)?([\s\S]*)$/.exec(change);
    out.push({
      title: split ? split[1].trim() : change,
      why: split ? split[2].trim() : '',
      date,
      version,
      atomId,
    });
  }
  return out;
}

// 「本页用到的词」列表：- **term** —— plain（assemble.termsSection 的格式；term 在反引号里）。
const TERM_LINE_RE = new RegExp('^[-*]\\s+' + BT + '([^' + BT + ']+)' + BT + '\\s*(?:——|—|-{1,2})\\s*([\\s\\S]*)$');

export function parseTerms(md) {
  const out = [];
  for (const raw of String(md ?? '').split('\n')) {
    const line = raw.trim();
    if (!/^[-*]\s+/.test(line)) continue;
    const m = TERM_LINE_RE.exec(line);
    if (!m) continue;
    out.push({ term: m[1].trim(), plain: m[2].trim() || '（术语表未写人话）' });
  }
  return out;
}

// 坑清单一行：正文 + 末尾的「符号 @ 文件」锚点（分开渲染成代码样式）。
const PITFALL_ANCHOR = /^(.*?)([A-Za-z_$][\w$]*(?:[./][\w$]+)*(?:\(\))?) @ ([A-Za-z0-9_][\w./-]*\.[A-Za-z0-9]{2,})$/;

export function splitPitfall(text) {
  const line = String(text ?? '').replace(/^[-*]\s+/, '').trim();
  const m = PITFALL_ANCHOR.exec(line);
  if (!m) return { text: line, anchor: null };
  return { text: m[1].trim(), anchor: m[2] + ' @ ' + m[3] };
}

export function parsePitfalls(md) {
  return String(md ?? '').split('\n')
    .filter(line => /^[-*]\s+/.test(line.trim()))
    .map(line => splitPitfall(line));
}

// ---------------------------------------------------------------------------
// 类比小插画（规格 §3.6 / §12.4：内置小图库，按 metaphor 关键词匹配；匹配不到就不放图）
//
// 唯一真源 = site/assets/illustrations/<name>.svg（12 个独立文件，只线条、currentColor）。
// 壳里**不再内联 SVG**（内联 + 文件两份真源必漂移）：渲染只输出一个注入容器，由 fetch 取回
// SVG 文本后 innerHTML 注进容器。
// **绝不用 <img>**：外部 SVG 经 <img> 加载是独立文档，不继承宿主页的 currentColor / CSS 变量，
// 线条会解析成近黑色，在默认深色主题（--paper #0B0E13）上几乎看不见（设计评审 #1）。
// 降级：fetch 失败（404 / 网络错 / 取回的不是 SVG）→ 连容器一起摘掉，不占位、不报错、不打日志。
// 迁移：lib/migrate.js 的 alignShell 递归拷 site/assets/ → .lore/site/assets/（同构路径）。
// ---------------------------------------------------------------------------
export const ILLUSTRATION_BASE = 'assets/illustrations/';
// 容器用自定义元素：index.html 是「拼一整段 HTML 再 innerHTML」的渲染法，只有「挂上 DOM 就自己取图」
// 的元素才能在**不动 index.html** 的前提下完成 fetch + innerHTML 注入。Node（测试）里没有
// HTMLElement，整块跳过——纯函数与 injectIllustration 仍可直接单测。
export const ILLUSTRATION_HOST = 'lore-spot';
const ILLUSTRATION_NAME_RE = /^[a-z][a-z0-9-]*$/;
const ILLUSTRATION_KEYWORDS = [
  ['receipt', ['收银条', '小票', '收据', 'receipt', 'invoice']],
  ['ledger', ['账本', '记账', '台账', 'ledger', 'journal', '笔记本', '本子']],
  ['map', ['地图', '导航', 'map', 'atlas']],
  ['pipe', ['管道', '管线', '水管', 'pipeline', 'pipe', '导管']],
  ['funnel', ['漏斗', '筛选', 'funnel', 'filter']],
  ['gear', ['齿轮', '机器', '发动机', 'gear', 'cog', '引擎', 'engine']],
  ['conveyor', ['传送带', '流水线', 'conveyor', '流水']],
  ['mail', ['邮局', '邮差', '投递', '快递', 'mail', 'post', '邮筒']],
  ['door', ['门', '闸门', '入口', 'door', 'gate', '关口']],
  ['bridge', ['桥', '连接器', 'bridge']],
  ['warehouse', ['仓库', '仓储', 'warehouse', 'storage', '货架']],
  ['clock', ['钟', '时钟', '时间线', 'clock', 'timeline', '秒表']],
];

// 匹配 → { name }（只给名字；SVG 本体在 site/assets/illustrations/<name>.svg，壳里没有第二份）。
// 匹配不到 → null：渲染层一个节点都不输出（不放占位方块、不打日志、不报错）。
export function pickIllustration(metaphor) {
  const hay = String(metaphor ?? '').toLowerCase();
  if (!hay) return null;
  for (const pair of ILLUSTRATION_KEYWORDS) {
    const name = pair[0];
    for (const word of pair[1]) {
      if (hay.includes(String(word).toLowerCase())) return { name };
    }
  }
  return null;
}

// 名字 → 请求路径。只认白名单形态的短名（名字是内置表里的字面量，绝不把外来串拼进 URL）。
export function illustrationUrl(name, base = ILLUSTRATION_BASE) {
  const key = String(name ?? '').trim();
  if (!ILLUSTRATION_NAME_RE.test(key)) return null;
  return String(base ?? ILLUSTRATION_BASE) + key + '.svg';
}

// 类比卡里的插画位：有匹配才输出注入容器；无匹配输出空串（页面里不出现 class="spot"）。
export function illustrationSlot(metaphor) {
  const picked = pickIllustration(metaphor);
  if (!picked) return '';
  return '<' + ILLUSTRATION_HOST + ' class="spot" style="display:block" data-illustration="'
    + escapeHtml(picked.name) + '"></' + ILLUSTRATION_HOST + '>';
}

// 注入后把 SVG 根节点撑满 .spot 的 136×136（SVG 文件本身不带 width/height，保持纯线条可复用）。
function fitInjectedSvg(node) {
  const svg = node?.firstElementChild ?? null;
  if (!svg || typeof svg.setAttribute !== 'function') return;
  svg.setAttribute('width', '136');
  svg.setAttribute('height', '136');
}

// 唯一渲染路径：fetch 取回 SVG 文本 → innerHTML 注入容器。
// 失败（名字非法 / 没有 fetch / 404 / 网络错 / 取回的不是 SVG）→ 摘掉容器 + 父级补 no-art（收起那一栏），
// 不占位、不报错、不打日志（与「不命中不放图」同纪律）。options.fetchImpl / options.base 供单测注入。
export async function injectIllustration(node, options = {}) {
  const drop = () => {
    // 父级必须在 remove() **之前**取：按 DOM 语义，remove() 之后 node.parentElement 就是 null，
    // 先删后取会让 parent.classList.add('no-art') 永不执行——降级路径在真实浏览器里等于没有，
    // 页面上留下 136px 空白栏（2026-12-09 代码评审 #2）。
    const parent = node?.parentElement ?? null;
    if (typeof node?.remove === 'function') node.remove();
    if (parent && typeof parent.classList?.add === 'function') parent.classList.add('no-art');
    return false;
  };
  const name = typeof node?.getAttribute === 'function' ? node.getAttribute('data-illustration') : null;
  const url = illustrationUrl(name, options.base);
  if (!url) return drop();
  const fetchImpl = options.fetchImpl ?? (typeof fetch === 'function' ? fetch.bind(globalThis) : null);
  if (!fetchImpl) return drop();
  let res = null;
  try { res = await fetchImpl(url); } catch { return drop(); }
  if (!res || res.ok === false) return drop();
  let text = '';
  try { text = String(await res.text()); } catch { return drop(); }
  if (!/<svg[\s>]/i.test(text)) return drop();        // 取回的不是 SVG：当失败，绝不把别的内容塞进页面
  node.innerHTML = text;
  fitInjectedSvg(node);
  return true;
}

// 浏览器侧水合：容器一挂上 DOM 就自己取图注入（index.html 不需要懂插画这件事）。
if (typeof HTMLElement !== 'undefined' && typeof customElements !== 'undefined'
  && typeof customElements.get === 'function' && typeof customElements.define === 'function'
  && !customElements.get(ILLUSTRATION_HOST)) {
  class LoreSpot extends HTMLElement {
    connectedCallback() { injectIllustration(this); }
  }
  customElements.define(ILLUSTRATION_HOST, LoreSpot);
}

// ---------------------------------------------------------------------------
// 地图 / 层 / 上下游（map.json）
// ---------------------------------------------------------------------------
export function findModule(map, id) {
  const key = String(id ?? '');
  if (!key) return null;
  return (map?.modules ?? []).find(m => m && (m.id === key || (Array.isArray(m.sources) && m.sources.includes(key)))) ?? null;
}

export function layerKind(layer) {
  if (layer === 0) return 'l0';
  if (layer === 1) return 'l1';
  return 'l2';
}

export function groupLayers(map) {
  const groups = new Map();
  for (const module of map?.modules ?? []) {
    if (!module || !module.id) continue;
    const layer = Number.isFinite(module.layer) ? module.layer : 0;
    if (!groups.has(layer)) groups.set(layer, { layer, name: module.layerName || '未命名层', modules: [] });
    groups.get(layer).modules.push(module);
  }
  return [...groups.values()]
    .sort((a, b) => a.layer - b.layer)
    .map(group => ({ ...group, modules: group.modules.slice().sort((a, b) => String(a.id).localeCompare(String(b.id))) }));
}

// 首页自解释：每一层「通常是干什么的」+ 层号的唯一说法。
// 层号与路线步是两套编号，措辞必须分开（2026-12-05 冷读者实测：混用「第 N 层」会读错）。
export const LAYER_ROLE_TEXT = Object.freeze({
  0: '发起命令、对外接口',
  1: '业务流程',
  2: '可复用的底座',
});

export function layerRoleText(layer) {
  return LAYER_ROLE_TEXT[Number(layer)] ?? '更深的一层';
}

export function layerDepthLabel(layer) {
  return '依赖深度第 ' + (Number(layer) + 1) + ' 层';
}

// 旧 map.json 的 tour.why 写的是「第 N 层」；首页一律显示「依赖深度第 N 层」。
// 在显示层归一（不给已经入库的 map.json 提要求），新数据原样通过。
export function layerWording(text) {
  return String(text ?? '').replace(/(^|[^度])第 (\d+) 层/g, '$1依赖深度第 $2 层');
}

// tour[].module 取字符串 id（**壳侧第二层保险**）。
// 第一层在 lib/mapload.js 的 normalizeMapTour（读 map 的唯一入口）；但壳有自己的数据通道
// （site/index.html 直接 fetch map.json，旧副本 / 旧缓存可能绕过 mapload），而旧 map 的
// tour[].module 可能是**整个模块对象**——直接插进 HTML 就是 [object Object]
// （mal-analyze-cli 仓实测 14 处）。所以任何消费 tour[].module 的渲染点都先过这一道：
// 字符串直接用；对象取 .id（字符串）；其它一律空串（调用方据此跳过，不伪造）。
export function tourModuleId(step) {
  const value = step && typeof step === 'object' ? step.module : null;
  if (typeof value === 'string') return value;
  if (value && typeof value === 'object' && typeof value.id === 'string') return value.id;
  return '';
}

// 把 map.tour 归一成「module 一定是字符串」的步骤数组：解析不出 id 的项直接丢掉（不猜）。
// 与 lib/mapload.js 的 normalizeMapTour 同一口径（那边返回整张 map；壳这里只取路线数组）。
export function normalizeTourSteps(map) {
  const tour = Array.isArray(map?.tour) ? map.tour : [];
  const out = [];
  for (const step of tour) {
    if (!step || typeof step !== 'object') continue;
    const module = tourModuleId(step);
    if (!module) continue;
    out.push(module === step.module ? step : { ...step, module });
  }
  return out;
}

export function modulePageKey(manifest, moduleId) {
  for (const axis of manifest?.axes ?? []) {
    for (const page of axis.pages ?? []) {
      if (page && (page.id === moduleId || page.module === moduleId)) return axis.id + '/' + page.id;
    }
  }
  return null;
}

export function buildWhere(map, moduleId) {
  const module = findModule(map, moduleId);
  const ids = new Set((map?.modules ?? []).map(m => m && m.id).filter(Boolean));
  const upstream = (module?.upstream ?? []).map(String);
  const downstream = (module?.downstream ?? []).map(String);
  // 外部包住模块自己的 external 字段（规格 §6.1）；旧 map.json 混在 upstream 里的形态也认。
  const external = (module?.external ?? []).map(String);
  // 旧 map 的 tour[].module 可能是模块对象：先取字符串 id 再比较（见 tourModuleId）。
  const step = (map?.tour ?? []).find(t => {
    const id = tourModuleId(t);
    return Boolean(id) && (id === moduleId || id === module?.id);
  }) ?? null;
  return {
    module,
    id: module?.id ?? String(moduleId ?? ''),
    layer: module?.layer ?? null,
    layerName: module?.layerName ?? '未知层',
    fanIn: module?.fanIn ?? 0,
    fanOut: module?.fanOut ?? 0,
    depth: module?.depth ?? 0,
    sources: module?.sources ?? (module?.id ? [module.id] : []),
    upstream,
    downstream,
    upstreamModules: upstream.filter(id => ids.has(id)),
    downstreamModules: downstream.filter(id => ids.has(id)),
    externalUpstream: [...new Set([...external, ...upstream.filter(id => !ids.has(id))])].sort(),
    step: step ? step.step : null,
    tourWhy: step?.why ?? '',
  };
}

export function unresolvedFor(map, where) {
  const sources = new Set(where?.sources ?? []);
  return (map?.unresolved ?? []).filter(u => u && sources.has(u.file));
}

// 上下游小图（右栏）：谁用它 → 本模块 → 它用谁。无邻居时画一个说明框，不画假边。
export function renderNeighborSvg(where) {
  const up = (where?.upstreamModules ?? []).slice(0, 3);
  const down = (where?.downstreamModules ?? []).slice(0, 3);
  const id = where?.id ?? '';
  const rowY = (n, i) => 46 + i * 40 + (n <= 1 ? 8 : 0);
  const box = (x, y, w, h, text, accent) => {
    const fill = accent ? 'var(--card)' : 'var(--card-2)';
    const stroke = accent ? 'var(--accent)' : 'var(--line-2)';
    return '<rect x="' + x + '" y="' + y + '" width="' + w + '" height="' + h + '" rx="4" style="fill:' + fill + ';stroke:' + stroke + '"/>'
      + '<text x="' + (x + w / 2) + '" y="' + (y + h / 2 + 4) + '" text-anchor="middle" style="font:600 9.5px var(--font-mono);fill:' + (accent ? 'var(--ink)' : 'var(--ink-2)') + '">'
      + escapeHtml(text) + '</text>';
  };
  let inner = '';
  inner += '<text x="6" y="14" style="font:600 10px var(--font-mono);fill:var(--dim);letter-spacing:.08em">谁用它</text>';
  inner += '<text x="314" y="14" text-anchor="end" style="font:600 10px var(--font-mono);fill:var(--dim);letter-spacing:.08em">它用谁</text>';
  const upX = 6, upW = 92, midX = 116, midW = 88, downX = 222, downW = 92;
  if (up.length) {
    up.forEach((m, i) => {
      const y = rowY(up.length, i);
      inner += box(upX, y, upW, 30, shortenId(m, 14), false);
      inner += '<path d="M' + (upX + upW) + ' ' + (y + 15) + ' L' + (midX - 2) + ' ' + (y + 15) + '" style="stroke:var(--line-2);fill:none" marker-end="url(#lore-ar)"/>';
    });
  } else {
    inner += box(upX, 62, upW, 30, '无入边', false);
  }
  inner += box(midX, 54, midW, 42, shortenId(id, 15), true);
  if (down.length) {
    down.forEach((m, i) => {
      const y = rowY(down.length, i);
      inner += '<path d="M' + (midX + midW) + ' 75 C' + (midX + midW + 10) + ' 75 ' + (downX - 10) + ' ' + (y + 15) + ' ' + downX + ' ' + (y + 15) + '" style="stroke:var(--line-2);fill:none" marker-end="url(#lore-ar)"/>';
      inner += box(downX, y, downW, 30, shortenId(m, 14), false);
    });
  } else {
    inner += box(downX, 62, downW, 30, '无出边', false);
  }
  return '<svg class="nb" viewBox="0 0 320 170" role="img" aria-label="谁用它、它用谁">'
    + '<defs><marker id="lore-ar" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">'
    + '<path d="M0 0 L10 5 L0 10 z" style="fill:var(--line-2)"/></marker></defs>'
    + inner + '</svg>';
}

function shortenId(id, max) {
  const s = String(id ?? '');
  if (s.length <= max) return s;
  const parts = s.split('/');
  const tail = parts[parts.length - 1];
  return tail.length <= max ? tail : tail.slice(0, max - 1) + '…';
}

// 改这里会影响谁：依赖本模块的模块页要重算「位置」，首页地图要重画连线；不改 AI 段落。
export function buildImpact(where) {
  const list = [];
  for (const id of where?.upstreamModules ?? []) {
    list.push({ kind: 'page', text: codeHtml(id) + ' 的页面要重算「位置」' });
  }
  list.push({ kind: 'map', text: '首页地图重画一条连线' });
  list.push({ kind: 'ai', warn: true, text: '不触发任何 AI 重写（只有本页要）' });
  return list;
}

// 过关检查（右栏）：五道闸 + 未解析引用的可见读数。gates.json 里没有记录就显式说「还没跑过」。
export function buildChecks({ page = null, gates = null, map = null, where = null, sections = [], failure = null } = {}) {
  const record = (gates?.pages ?? {})[page?.id] ?? (gates?.pages ?? {})[page?.path] ?? null;
  const warnings = Array.isArray(record?.warnings) ? record.warnings : [];
  const gateWarning = gate => warnings.find(w => w && w.gate === gate) ?? null;
  const bodyOf = number => sections.find(s => s.number === number)?.body ?? '';
  const summary = bodyOf('01');
  const thirty = bodyOf('03');
  const analogy = bodyOf('02');
  const termCount = parseTerms(bodyOf('08')).length;
  const out = [];
  const termWarn = gateWarning('terminology');
  out.push(termWarn
    ? { ok: false, warn: true, text: '术语闸有提醒：' + (termWarn.message ?? '有未解释的词') }
    : { ok: true, text: termCount ? '没有未解释的术语' : '本页没有登记在册的术语' });
  const analogyWarn = gateWarning('analogy');
  out.push(analogyWarn
    ? { ok: false, warn: true, text: '类比闸有提醒：' + (analogyWarn.message ?? '类比不完整') }
    : { ok: analogy.includes('不成立'), text: analogy.includes('不成立') ? '类比写明了哪里不成立' : '类比段缺少「哪里不成立」' });
  const lengthWarn = gateWarning('length');
  out.push(lengthWarn
    ? { ok: false, warn: true, text: '长度闸有提醒：' + (lengthWarn.message ?? '超长') }
    : { ok: true, text: '长度在范围内（' + countChars(summary) + ' / ' + countChars(thirty) + ' 字）' });
  const structureWarn = gateWarning('structure');
  out.push(structureWarn
    ? { ok: false, warn: true, text: '结构闸有提醒：' + (structureWarn.message ?? '与地图不一致') }
    : { ok: true, text: '「位置」与地图一致' });
  const coldWarn = gateWarning('cold-reader');
  const blocked = record?.blocked === true || record?.cold_reader === 'blocked';
  out.push(blocked
    ? { ok: false, warn: true, text: '冷读者连续失败：已标 blocked，停下来等人' }
    : coldWarn
      ? { ok: false, warn: true, text: '冷读者小测有提醒：' + (coldWarn.message ?? '没看懂') }
      : { ok: true, text: '冷读者能复述' });
  const unresolved = unresolvedFor(map, where);
  if (unresolved.length) out.push({ ok: false, warn: true, text: '有 ' + unresolved.length + ' 处引用没认出来（不影响阅读）' });
  // 失败三档的可见出口（规格 §2.1-3）：停在自动重试的项必须明示「已失败 N 次 · 档位 · 原因 · 做法」。
  // 人工重试不受影响：右栏的「排队重写」永远可用（它不经过自动档的退避闸）。
  if (failure && Number.isFinite(Number(failure.failures))) {
    const head = failure.automatic === false ? '自动重试已停' : '自动重试退避中';
    const bits = ['已失败 ' + failure.failures + ' 次', String(failure.tier ?? '未知档位'), String(failure.reasonKind ?? '未知原因')];
    if (failure.advice) bits.push('建议：' + failure.advice);
    out.push({ ok: false, warn: true, text: head + ' · ' + bits.join(' · ') + '（人工重试：点下面的「排队重写」）' });
  }
  if (!record) out.push({ ok: null, text: '闸门记录还没生成（跑 lore lint 后出现）' });
  return out;
}

export function buildTiles({ page = null, frontmatter = {}, where = null, map = null, sections = [] } = {}) {
  const unresolved = unresolvedFor(map, where);
  const thirty = sections.find(s => s.number === '03')?.body ?? '';
  return [
    { value: dash(frontmatter.atoms ?? page?.synthesized_from?.atoms ?? 0), label: '条决策', hint: '按时间倒序' },
    { value: dash((where?.fanIn ?? 0) + ' / ' + (where?.fanOut ?? 0)), label: '扇入 / 扇出', hint: where?.layerName ?? '未知层' },
    { value: String(unresolved.length), label: '处没认出来', hint: '已列出，不假装没有' },
    { value: String(countChars(thirty)), label: '字大白话', hint: '上限 300 字' },
  ];
}

// ---------------------------------------------------------------------------
// 写页模型的身份与文案（与 lib/write.js 同一口径；壳跑在浏览器里，不能 import Node 模块）。
// 身份 = providerId + modelId + variant；structuredOutputMode 这类执行细节不算替换。
// 页面「谁写的」卡只显示人话标签，绝不把对象拼成 [object Object]。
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
    if (typeof value === 'object') continue;
    const text = String(value).trim();
    if (text) return text;
  }
  return null;
}

function modelIdentity(model) {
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

function sameModelIdentity(a, b) {
  const left = modelIdentity(a);
  const right = modelIdentity(b);
  if (!left || !right) return !left && !right;
  for (const key of ['providerId', 'modelId', 'variant']) {
    if (left[key] && right[key] && left[key] !== right[key]) return false;
  }
  return true;
}

function modelLabel(model) {
  const identity = modelIdentity(model);
  if (!identity) return null;
  const base = identity.modelId ?? identity.providerId ?? identity.variant;
  if (!base) return null;
  return identity.variant && identity.variant !== base ? base + '（' + identity.variant + '）' : base;
}

const isModelObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

export function buildWriter(page = null) {
  const writer = page?.writer ?? null;
  const backend = writer?.backend ?? null;
  const requestedRaw = writer?.requested ?? writer?.actual ?? null;
  const actualRaw = writer?.actual ?? null;
  // 旧产物（dogfood 修复前）里 requested / actual 是模型对象，replaced 也可能被误判成 true：
  // 两侧都是对象时按身份重算，让页面自愈；其余情况尊重存储值（缺一侧时信显式替换信号）。
  const replaced = (isModelObject(requestedRaw) && isModelObject(actualRaw))
    ? !sameModelIdentity(requestedRaw, actualRaw)
    : (writer?.replaced === true || (requestedRaw && actualRaw && !sameModelIdentity(requestedRaw, actualRaw)));
  const requestedLabel = modelLabel(requestedRaw);
  const actualLabel = modelLabel(actualRaw);
  return {
    backend: backend ?? '未记录',
    model: requestedLabel ?? actualLabel ?? '未记录',
    effort: writer?.effort ?? null,
    actual: actualLabel,
    replaced: Boolean(replaced),
    at: page?.last_updated ?? page?.at ?? null,
    program: '引擎生成（分层 / 路线 / 位置 / 决策史 / 术语）',
  };
}

// 页面失败读数：failures.json 的 key = page:<moduleId>:<sources 内容哈希>（计划 §7.4）。
// 壳拿到的 failures 可能是完整 key（新格式）或裸模块 id / path（旧格式）——统一按前缀查，
// 界面不必知道哈希（页面右栏「自动重试已停 / 退避中」照旧可见）。
export function pageFailureEntry(failures = null, id = '', path = '') {
  if (!failures || typeof failures !== 'object') return null;
  for (const key of [String(id ?? ''), String(path ?? '')]) {
    if (!key) continue;
    if (failures[key]) return failures[key];
    const prefix = 'page:' + key + ':';
    const hit = Object.keys(failures).find(k => k.startsWith(prefix));
    if (hit) return failures[hit];
  }
  return null;
}

// 整页模型：页面标题 / 8 节 / 右栏（目录 / 位置 / 影响 / 检查 / 谁写的 / 改这一页）。
export function buildPageModel({ page = {}, markdown = '', map = null, glossary = null, gates = null, manifest = null, failures = null } = {}) {
  const parsed = parseSections(markdown);
  const fm = parsed.frontmatter;
  const id = String(page?.module ?? page?.id ?? fm.module ?? '').trim();
  const title = fm.title || page?.title || id || '未命名页';
  const summary = fm.summary || page?.summary || '';
  const where = buildWhere(map, id);
  const moduleTermList = glossary?.terms ?? [];
  const sections = PAGE_SECTION_ORDER.map(number => {
    const found = parsed.sections.find(s => s.number === number);
    const body = found?.body ?? '';
    return {
      number,
      title: PAGE_SECTION_TITLES[number],
      id: 'sec-' + number,
      source: SECTION_SOURCE[number],
      body,
      html: renderSectionBody(number, body, { where, page, glossary, terms: moduleTermList }),
      empty: body === '',
    };
  });
  const decisions = parseDecisionEntries(sections.find(s => s.number === '07')?.body ?? '');
  const failure = pageFailureEntry(failures, id, page?.path);
  const writer = buildWriter({
    id,
    writer: page?.writer ?? null,
    last_updated: fm.last_updated ?? page?.last_updated ?? '',
  });
  return {
    id,
    key: String(page?.key ?? ''),
    path: page?.path ?? '',
    title,
    lede: summary,
    frontmatter: fm,
    codeSha: fm.code_sha || page?.code_sha || '',
    lastUpdated: fm.last_updated || page?.last_updated || '',
    layer: fm.layer ?? page?.layer ?? where.layer,
    layerName: fm.layer_name || page?.layer_name || where.layerName,
    tourStep: fm.tour_step ?? page?.tour_step ?? where.step,
    sections,
    decisions,
    terms: parseTerms(sections.find(s => s.number === '08')?.body ?? ''),
    toc: sections.map(s => ({ id: s.id, number: s.number, title: s.title })),
    where,
    whereSvg: renderNeighborSvg(where),
    impact: buildImpact(where),
    failure,
    checks: buildChecks({ page: { ...page, id }, gates, map, where, sections, failure }),
    tiles: buildTiles({ page: { ...page, id }, frontmatter: fm, where, map, sections }),
    writer,
    crumbs: buildCrumbs(id, page),
    hasAnyContent: sections.some(s => !s.empty),
  };
}

export function buildCrumbs(id, page = null) {
  const parts = String(id ?? '').split('/').filter(Boolean);
  const out = [];
  if (page?.layerName) out.push(page.layerName);
  if (parts.length > 1) {
    for (const part of parts.slice(0, -1)) out.push(part);
    out.push(parts[parts.length - 1]);
  } else {
    out.push(id || '—');
  }
  return out;
}

function renderSectionBody(number, body, ctx = {}) {
  if (!body) return '';
  if (number === '01') return '<p>' + renderInline(body.replace(/\n+/g, ' ')) + '</p>';
  if (number === '02') return renderAnalogy(body);
  if (number === '06') {
    const items = parsePitfalls(body);
    if (!items.length) return '';
    return '<ol class="pit">' + items.map((item, i) =>
      '<li><span class="n">' + (i + 1) + '</span><div>' + renderInline(item.text)
      + (item.anchor ? '<br>' + codeHtml(item.anchor) : '') + '</div></li>').join('') + '</ol>';
  }
  if (number === '07') {
    const entries = parseDecisionEntries(body);
    if (!entries.length) return '';
    const items = entries.map((entry, i) =>
      '<button class="tl-i' + (i === 0 ? ' on' : '') + '" data-date="' + escapeHtml(entry.date) + '" data-sha="' + escapeHtml(entry.version) + '" data-why="' + escapeHtml(entry.why || entry.title) + '">'
      + '<div class="date">' + escapeHtml(shortDate(entry.date)) + '</div>'
      + '<div class="t">' + escapeHtml(entry.title) + '</div></button>').join('');
    const first = entries[0];
    return '<div class="tl" data-decisions="' + entries.length + '">' + items + '</div>'
      + '<div class="tl-detail" data-tl-detail><div class="hd">' + escapeHtml(first.date) + ' · ' + escapeHtml(first.version) + '</div>'
      + escapeHtml(first.why || first.title) + '</div>';
  }
  if (number === '08') {
    const terms = parseTerms(body);
    if (!terms.length) return '';
    return '<div class="terms">' + terms.map(t =>
      '<div class="termcard"><b>' + escapeHtml(t.term) + '</b><p>' + escapeHtml(t.plain) + '</p></div>').join('') + '</div>';
  }
  return renderMarkdown(body);
}

function shortDate(date) {
  const s = String(date ?? '');
  const m = /^\d{4}-(\d{2})-(\d{2})$/.exec(s);
  return m ? m[1] + '-' + m[2] : (s || '—');
}

function renderAnalogy(body) {
  const lines = body.split('\n').map(l => l.trim()).filter(Boolean);
  let metaphor = lines.shift() ?? '';
  metaphor = metaphor.replace(/^\*\*|\*\*$/g, '').trim();
  let breaks = lines.join(' ').trim();
  breaks = breaks.replace(/^这个比方在哪里不成立[:：]\s*/, '');
  const spot = illustrationSlot(metaphor);
  return '<div class="analogy' + (spot ? '' : ' no-art') + '"><div>'
    + '<p class="metaphor">' + renderInline(metaphor) + '</p>'
    + '<div class="breaks"><b>这个比方在哪里不成立：</b>' + renderInline(breaks) + '</div>'
    + '</div>' + spot + '</div>';
}

// ---------------------------------------------------------------------------
// manifest 取数状态（P4 dogfood）：404 = 「还没 sync 过」的空骨架，不是错误；
// 只有非 404 / 坏 JSON / 网络错误才是真异常，外壳必须把它报出来（不静默吞掉）。
// ---------------------------------------------------------------------------
export const EMPTY_PAGES_HINT = '还没有页面 —— 先跑 <code>lore sync</code> 生成';

export function emptyManifest() {
  return { axes: [] };
}

// 空骨架 / 所有轴都没有页面 → 页面视图应显示「还没有页面」，而不是红字 404。
export function isEmptyManifest(manifest) {
  const axes = Array.isArray(manifest?.axes) ? manifest.axes : [];
  if (axes.length === 0) return true;
  return axes.every(axis => !Array.isArray(axis?.pages) || axis.pages.length === 0);
}

// fetch 错误 → {missing, error}。404 归「还没生成」，其余（非 404 / 坏 JSON / 网络）保留为错误。
export function classifyManifestFailure(error) {
  const status = Number(error?.status ?? error?.response?.status);
  if (status === 404) return { missing: true, error: null };
  return { missing: false, error: error?.message ? String(error.message) : String(error) };
}

// 柔和提示：不是 error-state 红条，只是一行 note。extra 是纯文本（会转义）。
export function emptyPagesNote(extra = '') {
  return '<p class="note empty-hint">' + EMPTY_PAGES_HINT + '。'
    + (extra ? ' ' + escapeHtml(extra) : '') + '</p>';
}

// ---------------------------------------------------------------------------
// 首页 v2（规格 §11 / 计划 §7.3）：五屏讲故事
//   1 这是什么（oneLiner / painPoint / users）· 2 业务图（用户视角 + 数据视角）
//   3 整体架构（三层 + 每层扇入前 3 + 为何分层）· 4 为什么这么设计（3–5 条带证据决策）
//   5 怎么达成的（三步机制 + **统计数字在最后**）
// 数据通道（计划 §7.3）：.home.json 的 segments / selectedDecisions / writer + map.json + manifest；
// **不新增 API 端点**。新增的 refresh 端点只由「现在刷新」按钮用，常量也住在 shell.mjs
// （index.html 的端点清单被既有测试钉死，新端点必须从模块常量来，不能在那里多一个字符串）。
// ---------------------------------------------------------------------------
export const HOME_REFRESH_ENDPOINT = 'api/home/refresh';
// 失败账的只读端点（规格 §2.1-3「停在自动重试的项必须在页面上明示」的数据出口）。
// 与 HOME_REFRESH_ENDPOINT 同理住在模块里：index.html 的端点清单被既有测试钉死。
export const FAILURES_ENDPOINT = 'api/failures';
// 首页失败快照（计划 §7.41）：只读端点，给出「当前材料」对应的失败条目（含 lastMessage 里的
// 无法溯源片段）与 .home.json 的回退/过期读数。同样住在模块里，index.html 不出现第二个端点字符串。
export const HOME_FAILURE_ENDPOINT = 'api/home/failure';
// 人工放行（写端点；计划 §7.42-C）：把被防编造拒收的候选段落写成正式版本，并记一行审计。
// 与上面两个端点同理住在模块里：index.html 的端点清单被既有测试钉死（只认模块常量，不出现第二个字符串）。
export const HOME_ACCEPT_ENDPOINT = 'api/home/accept';
export const HOME_ACCEPT_LABEL = '仍然采用这次结果（记审计）';
// 点击前的确认文案（明写后果）：index.html 的 confirm 直接用这条常量，不在页面里另写一份。
export const HOME_ACCEPT_CONFIRM = '会把 AI 文案当正式版本，并记一行审计。确定继续？';
// 放行成功后首页上的标记（人一眼知道这一版是人工放行的，不是自动通过的）。
export const HOME_MANUAL_ACCEPT_LABEL = '人工放行';

function normalizeHomeDecisions(home) {
  const raw = home?.selectedDecisions ?? null;
  if (raw && Array.isArray(raw.items)) {
    return { items: raw.items, total: Number.isFinite(raw.total) ? raw.total : raw.items.length, note: raw.note ?? null };
  }
  if (Array.isArray(raw)) return { items: raw, total: raw.length, note: null };
  return { items: [], total: 0, note: null };
}

// failureSnapshot = GET /api/home/failure 的返回值（计划 §7.41）；configuredWriter = 设置页当前写手
// （决定「重试（换写手）」该换成哪一个）。两者都可缺省——缺了就不渲染详情横幅 / 回落到 dsh。
export function buildHomeModel({
  map = null, manifest = null, glossary = null, home = null, failures = null,
  failureSnapshot = null, configuredWriter = null,
} = {}) {
  const modules = (map?.modules ?? []).filter(m => m && m.id);
  const ids = new Set(modules.map(m => m.id));
  // 路线步骤归一（旧 map 的 tour[].module 可能是模块对象）：首页/地图/路线带都只吃字符串 id。
  const tour = normalizeTourSteps(map);
  const edges = (map?.edges ?? []).filter(e => e && ids.has(e.from) && ids.has(e.to)).map(e => [e.from, e.to]);
  const pages = [];
  for (const axis of manifest?.axes ?? []) {
    if (axis.id === 'INDEX') continue;
    for (const page of axis.pages ?? []) pages.push({ ...page, axis: axis.id, key: axis.id + '/' + page.id });
  }
  const pageById = new Map();
  for (const page of pages) {
    pageById.set(page.id, page);
    if (page.module) pageById.set(page.module, page);
  }
  const meta = {};
  for (const module of modules) {
    const page = pageById.get(module.id) ?? null;
    const down = (module.downstream ?? []).filter(id => ids.has(id));
    const up = (module.upstream ?? []).filter(id => ids.has(id));
    const step = tour.find(t => t && t.module === module.id);
    meta[module.id] = {
      layer: Number.isFinite(module.layer) ? module.layer : 0,
      layerName: module.layerName || '未知层',
      step: step ? step.step : null,
      uses: down,
      usedBy: up,
      summary: page?.summary || '',
      pageKey: page?.key || null,
      fanIn: module.fanIn ?? 0,
      fanOut: module.fanOut ?? 0,
    };
  }
  const layers = groupLayers(map);
  const componentPages = pages.filter(p => p.axis === 'component');
  const recent = componentPages
    .filter(p => p.last_updated)
    .sort((a, b) => String(b.last_updated).localeCompare(String(a.last_updated)) || String(a.key).localeCompare(String(b.key)))
    .slice(0, 5)
    .map(p => ({ when: p.last_updated, title: p.title || p.id, key: p.key }));
  const terms = (glossary?.terms ?? [])
    .filter(t => t && t.term)
    .slice()
    .sort((a, b) => (b.appearsIn?.length ?? 0) - (a.appearsIn?.length ?? 0) || String(a.term).localeCompare(String(b.term)))
    .slice(0, 4);
  // 首页「决策史」锚点的数据源：每页 frontmatter 的 atoms 数（决策条目本身在页面 07 节）。
  // 没有独立 journal 聚合端点——不发明端点，用已有读数把读者送到决策最多的页面。
  const topDecisions = componentPages
    .map(p => ({ key: p.key, title: p.title || p.id, atoms: p.synthesized_from?.atoms ?? 0 }))
    .filter(p => p.atoms > 0)
    .sort((a, b) => b.atoms - a.atoms || String(a.key).localeCompare(String(b.key)))
    .slice(0, 5);
  const stats = [
    { value: String(componentPages.length), label: '页面', hint: '每页 8 节' },
    { value: String(modules.length), label: '模块', hint: layers.length + ' 层' },
    { value: String(tour.length), label: '步路线', hint: '从入口读到出口' },
    { value: String((glossary?.terms ?? []).length), label: '术语', hint: '每个都有人话' },
  ];
  // 五屏模型：屏 3/5 由 map 现算；屏 1/2/4 来自 .home.json（AI 段可缺失 → 明确空态，不编造）。
  const segments = home?.segments ?? null;
  const fromAi = Boolean(segments) && home?.fallback !== true;
  const architecture = layers.map(group => {
    const byFanIn = [...group.modules].sort((a, b) => ((b.fanIn ?? 0) - (a.fanIn ?? 0)) || String(a.id).localeCompare(String(b.id)));
    return {
      layer: group.layer,
      name: group.name,
      total: group.modules.length,
      keyModules: byFanIn.slice(0, 3).map(m => ({ id: m.id, fanIn: m.fanIn ?? 0, pageKey: meta[m.id]?.pageKey ?? null })),
    };
  });
  const screens = {
    intro: {
      oneLiner: typeof segments?.oneLiner === 'string' ? segments.oneLiner : null,
      painPoint: typeof segments?.painPoint === 'string' ? segments.painPoint : null,
      users: Array.isArray(segments?.users) ? segments.users.filter(u => typeof u === 'string' && u.trim()) : [],
      source: fromAi ? 'ai' : 'deterministic',
      writer: home?.writer ?? null,
    },
    flows: {
      userFlow: Array.isArray(segments?.userFlow) ? segments.userFlow : [],
      dataFlow: Array.isArray(segments?.dataFlow) ? segments.dataFlow : [],
      source: fromAi ? 'ai' : 'deterministic',
    },
    architecture: { layers: architecture, whyLayered: '按依赖深度分层：最浅一层是入口（发起命令、对外接口），中间层承载业务流程，最深一层是可复用的底座。' },
    decisions: normalizeHomeDecisions(home),
    mechanism: {
      steps: [
        { title: '扫描', desc: '程序读源码，抽出模块与依赖边（零 AI）。' },
        { title: '画地图', desc: '算深度 / 扇入扇出 / 分层 / 入口 / 阅读路线，写进 map.json。' },
        { title: '讲人话', desc: 'AI 只写每页四小段与首页两屏文案，其余由引擎组装。' },
      ],
      stats,
    },
  };
  return {
    generatedAt: map?.generated?.at ?? null,
    stats,
    screens,
    home: home ?? null,
    // 首页 AI 段的失败读数（/api/failures 的 home:<materialHash> 条目，其次 .home.json.failure）。
    homeFailure: homeFailureEntry(home, failures),
    // /api/home/failure 的只读快照（entry + .home.json 读数）：详见 renderHomeFailureDetail。
    homeFailureSnapshot: failureSnapshot && typeof failureSnapshot === 'object' ? failureSnapshot : null,
    // 人工放行读数（计划 §7.42-C）：.home.json 里的 manualAccept（{at, issues, note}）；没有就是 null。
    manualAccept: home && typeof home.manualAccept === 'object' && !Array.isArray(home.manualAccept)
      ? home.manualAccept
      : null,
    // 「重试（换写手）」的目标写手 = 当前设置写手的另一个（mcode ↔ dsh）。
    retryBackend: alternateWriter(configuredWriter),
    stale: home?.stale === true,
    staleReason: Array.isArray(home?.staleReason) ? home.staleReason.filter(Boolean) : [],
    modules,
    layers,
    tour,
    edges,
    meta,
    recent,
    terms,
    topDecisions,
    unresolved: (map?.unresolved ?? []).length,
    pageCount: componentPages.length,
    empty: modules.length === 0,
  };
}

// 首页统计项按 **label** 取数（计划 §7.18.1 / t-49）：`stats[]` 的顺序只是渲染细节，不是取数契约。
// 术语表链接等消费方一律说「要哪个 label 的数字」，这样调整 stats 顺序或增删项都不会让链接
// 静默显示错值；label 不存在（或 stats 缺失）→ 回退 fallback，绝不输出 undefined。
export function statByLabel(model, label, fallback = '0') {
  const stats = Array.isArray(model?.stats) ? model.stats : [];
  const hit = stats.find(item => item && item.label === label) ?? null;
  const value = hit ? hit.value : null;
  return value === null || value === undefined ? fallback : String(value);
}

export function moduleMatches(meta, module, term) {
  const needle = String(term ?? '').trim().toLowerCase();
  if (!needle) return false;
  const info = meta?.[module?.id] ?? {};
  const hay = [module?.id, info.layerName, info.summary, ...(info.uses ?? []), ...(info.usedBy ?? [])]
    .filter(Boolean).join(' ').toLowerCase();
  return hay.includes(needle);
}

// 路线顺序。tour 先过 normalizeTourSteps：旧 map 的 tour[].module 是整个模块对象时，
// 以前会把它当 label/title 插进 HTML → 路线带显示 [object Object]（见 tourModuleId）。
export function buildRouteOrder({ map = null, manifest = null } = {}) {
  const order = [{ key: 'home', label: '首页', title: '从零开始' }];
  for (const step of normalizeTourSteps(map)) {
    const moduleId = step.module;                      // 归一后一定是字符串
    if (!moduleId) continue;
    const key = modulePageKey(manifest, moduleId);
    order.push({ key: key ?? '', label: moduleId, title: moduleId, step: step.step, why: layerWording(step.why ?? '') });
  }
  return order;
}

export function routePosition(order, currentKey) {
  const idx = order.findIndex(item => item.key === currentKey);
  return { index: idx, prev: idx > 0 ? order[idx - 1] : null, next: idx >= 0 && idx < order.length - 1 ? order[idx + 1] : null };
}

// 上一步 / 下一步只落在**有页面**的步骤上：路线里的模块可能还没写页，跳过它而不是跳到空 hash。
export function routeNeighbors(order, currentKey) {
  const idx = order.findIndex(item => item.key === currentKey);
  if (idx < 0) return { prev: null, next: null };
  let prev = null;
  for (let i = idx - 1; i >= 0; i--) { if (order[i].key) { prev = order[i]; break; } }
  let next = null;
  for (let i = idx + 1; i < order.length; i++) { if (order[i].key) { next = order[i]; break; } }
  return { prev, next };
}

export function renderRouteBand({ map = null, manifest = null } = {}, currentKey = 'home') {
  const order = buildRouteOrder({ map, manifest });
  const pos = routePosition(order, currentKey);
  const nav = routeNeighbors(order, currentKey);
  const stops = order.map((item, i) => {
    // 名字只认字符串（旧 map 的 tour[].module 是对象时会把 [object Object] 插进按钮）——
    // 路线步已由 buildRouteOrder 归一，这里再兜一层：非字符串渲染成空串，绝不输出对象。
    const label = typeof item.label === 'string' ? item.label : '';
    const cls = i === pos.index ? 'stop now' : (pos.index >= 0 && i < pos.index ? 'stop done' : 'stop');
    const disabled = item.key ? '' : ' disabled';
    const go = item.key ? ' data-go="' + escapeHtml(item.key) + '"' : '';
    return (i ? '<i class="leg' + (pos.index >= 0 && i <= pos.index ? ' done' : '') + '"></i>' : '')
      + '<button class="' + cls + '"' + go + disabled + ' title="' + escapeHtml(label) + (item.key ? '' : '（还没有页面）') + '">'
      + '<i class="d"></i>' + escapeHtml(label) + '</button>';
  }).join('');
  return '<span class="lbl">阅读路线</span><div class="stops">' + stops + '</div>'
    + '<div class="rnav"><button class="rbtn" data-route="-1"' + (nav.prev ? '' : ' disabled') + '>← 上一步</button>'
    + '<button class="rbtn" data-route="1"' + (nav.next ? '' : ' disabled') + '>下一步 →</button></div>';
}

// 左栏（≥2000 才显示）：竖向路线 + 三层模块。当前页高亮。
export function renderLeftRail(model, manifest = null, currentKey = 'home') {
  const order = buildRouteOrder({ map: model, manifest });
  const pos = routePosition(order, currentKey);
  const route = order.map((item, i) => {
    const cls = i === pos.index ? 'now' : (pos.index >= 0 && i < pos.index ? 'done' : '');
    return '<li class="' + cls + '"><span class="d"></span><div><b>' + escapeHtml(item.label) + '</b><em>'
      + escapeHtml(item.why || (i === 0 ? '先建立全局印象。' : '路线一步。')) + '</em></div></li>';
  }).join('');
  const layers = model.layers.map(group =>
    '<div class="mb ' + layerKind(group.layer) + '">' + escapeHtml(group.name + ' · ' + layerDepthLabel(group.layer))
    + '<div class="chips">' + group.modules.map(m => {
      const key = modulePageKey(manifest, m.id);
      const here = key && key === currentKey ? ' class="here"' : '';
      return key
        ? '<a' + here + ' href="#' + escapeHtml(key) + '" title="' + escapeHtml(m.id) + '">' + escapeHtml(shortenId(m.id, 22)) + '</a>'
        : '<a' + here + ' title="' + escapeHtml(m.id) + '（还没有页面）">' + escapeHtml(shortenId(m.id, 22)) + '</a>';
    }).join('') + '</div></div>').join('');
  return '<section class="card"><h3>阅读路线 · 每步一句话</h3><ol class="vroute">' + route + '</ol></section>'
    + '<section class="card"><h3>三层 · 全部模块</h3><div class="navmods">' + layers + '</div></section>'
    + '<section class="card"><h3>这份文档怎么来的</h3>'
    + '<p class="note" style="margin:0 0 8px"><span class="src prog">程序算的</span> 分层、路线、连线、每页的「位置」和「入口表」、决策史</p>'
    + '<p class="note" style="margin:0"><span class="src ai">AI 写</span> 每页的一句话、类比、300 字大白话、坑清单</p></section>';
}

// 分层地图：点阵画布 + 虚线层容器 + 节点卡片（边由 index.html 按真实 DOM 位置画）。
// 首页自解释（2026-12-05 冷读者实测）：
//   · 固定一行「扇入 / 扇出」定义——方向不写清会被读反；
//   · 层标题写「依赖深度第 N 层」，与路线的「路线第 M 步」用不同措辞；
//   · 每层标题旁标模块数 + 一句「这一层通常是…」；
//   · 模块卡：有页面显示「看这一页」（真链接），没页面明确写「还没有页面」，不伪造入口。
// id="home-map" 是顶栏「地图」tab 的滚动锚点（规格 §11：地图、决策史是首页锚点）。
// 这个 id 必须落在渲染输出里——index.html 的滚锚条件查 $('#home-map')，缺了就会静默回顶部。
export function renderHomeMap(model) {
  if (!model || model.empty) {
    return '<div class="empty-state"><b>还没有地图。</b><span>先跑 <code>lore map</code> 生成 <code>.lore/map.json</code>，首页会自动出现分层地图。</span></div>';
  }
  const bands = model.layers.map(group => {
    const nodes = group.modules.map(m => {
      const info = model.meta[m.id] ?? {};
      const summary = info.summary || (m.extracted === false ? '只认到文件级依赖' : '（还没有页面，先看层与上下游）');
      const go = info.pageKey
        ? '<a class="n-go" href="#' + escapeHtml(info.pageKey) + '">看这一页 →</a>'
        : '<span class="n-go nopage">还没有页面</span>';
      return '<div class="node' + (info.pageKey ? '' : ' nopage') + '" role="button" tabindex="0" data-id="' + escapeHtml(m.id) + '">'
        + '<span class="n-top"><i>' + escapeHtml((group.layer === 0 ? '入口' : group.layer === 1 ? '编排' : '基础')) + '</i><i>模块</i></span>'
        + '<b>' + escapeHtml(m.id) + '</b><span class="n-sum">' + escapeHtml(summary) + '</span>' + go + '</div>';
    }).join('');
    // 旧 map 的 tour[].module 可能是模块对象：先取字符串 id 再查元信息（见 tourModuleId）。
    const steps = model.tour.filter(t => (model.meta[tourModuleId(t)]?.layer ?? -1) === group.layer).map(t => t.step);
    const stepText = steps.length ? ' · 路线第 ' + steps.join(', ') + ' 步' : '';
    return '<div class="band" data-layer="' + group.layer + '"><div class="band-h"><b>' + escapeHtml(group.name)
      + ' · ' + escapeHtml(layerDepthLabel(group.layer)) + '</b>'
      + '<span>' + group.modules.length + ' 个模块 · 这一层通常是' + escapeHtml(layerRoleText(group.layer)) + stepText + '</span></div>'
      + '<div class="nodes">' + nodes + '</div></div>';
  }).join('');
  const edgesJson = JSON.stringify(model.edges).replace(/'/g, '&#39;');
  const metaJson = JSON.stringify(model.meta).replace(/'/g, '&#39;');
  return '<div class="mapwrap" id="home-map" data-edges=\'' + edgesJson + '\' data-meta=\'' + metaJson + '\'>'
    + '<svg></svg>'
    + '<p class="note map-glossary">扇入 = 有多少模块依赖它；扇出 = 它依赖多少模块。</p>'
    + '<p class="note map-naming">模块 id 即页面名，例如 lib/journal.js 的页面就是 lib/journal.js。</p>'
    + '<div class="strata">' + bands + '</div>'
    + '<div class="mapinfo" data-mapinfo><span class="note">点任意一个方框：只看它用谁、谁用它。</span></div>'
    + '<div class="legend"><span><i></i>跨层：上层用下层</span><span><i class="dash"></i>同层：互相调用</span>'
    + '<span>没连线的两块不代表没关系，只代表程序没能从代码里直接看出来——这种情况会在「没认出来」里列出。</span></div>'
    + '</div>';
}

export function renderHomeTiles(model) {
  return model.stats.map(t => '<div class="tile"><b>' + escapeHtml(t.value) + '</b><span>'
    + escapeHtml(t.label) + '</span><small>' + escapeHtml(t.hint) + '</small></div>').join('');
}

export function renderTourList(model, manifest = null) {
  if (!model?.tour?.length) {
    return '<div class="empty-state"><b>路线还没算出来。</b><span>跑一次 <code>lore map</code> 后，从入口顺着依赖排出来的阅读顺序会出现在这里。</span></div>';
  }
  // 首页自解释（2026-12-05 冷读者实测）：
  //   · 路线是「路线第 M 步」，层是「依赖深度第 N 层」——两套编号措辞必须分开，不混用「第 N 层」；
  //   · 固定说明完整路线有多少步、其余模块在哪、怎么直达（地图点选 / 搜索框输入模块名）。
  const summary = '<p class="note tour-note">完整路线 ' + model.tour.length
    + ' 步，其余在第 2–3 层，可直接点地图或在搜索框输入模块名。</p>';
  const items = model.tour.map(step => {
    // 旧 map 的 tour[].module 可能是模块对象：先取字符串 id（见 tourModuleId），
    // 解析不出来就跳过这一行——绝不把对象插进 HTML 变成 [object Object]。
    const moduleId = tourModuleId(step);
    if (!moduleId) return '';
    const key = modulePageKey(manifest, moduleId);
    const info = model.meta[moduleId] ?? {};
    // 路线行只写「路线第 M 步」；层号留给层标题写「依赖深度第 N 层」，两套编号不混用。
    const where = '路线第 ' + step.step + ' 步'
      + (info.layerName ? ' · ' + info.layerName : '')
      + ' · 扇入 ' + (info.fanIn ?? 0);
    return '<li><span class="step-no">' + escapeHtml(step.step) + '</span><div><b>'
      + (key ? '<a href="#' + escapeHtml(key) + '">' + escapeHtml(moduleId) + '</a>' : codeHtml(moduleId))
      + '</b><span class="note">' + escapeHtml(where) + '</span></div></li>';
  }).join('');
  return summary + '<ol class="tourlist">' + items + '</ol>';
}

export function renderHomeRail(model) {
  const terms = model.terms.length
    ? '<div class="terms">' + model.terms.map(t => '<div class="termcard"><b>' + escapeHtml(t.term) + '</b><p>'
      + escapeHtml(t.plain || '（术语表还没写人话）') + '</p></div>').join('') + '</div>'
    : '<p class="note" style="margin:0">术语表还没生成。跑 <code>lore glossary</code> 后，这里会出现最常用的几个词。</p>';
  const changed = model.recent.length
    ? '<ul class="feed">' + model.recent.map(item => '<li><time>' + escapeHtml(fmtDate(item.when)) + '</time>'
      + '<span><a href="#' + escapeHtml(item.key) + '">' + escapeHtml(item.title) + '</a></span></li>').join('') + '</ul>'
    : '<p class="note" style="margin:0">还没有带更新时间的页面。</p>';
  return '<section class="card wide"><h3>先看这几个词</h3>' + terms
    + '<p class="note" style="margin-top:12px"><a href="#glossary">术语表里全部 ' + escapeHtml(statByLabel(model, '术语')) + ' 个 →</a></p></section>'
    + '<section class="card"><h3>变了什么</h3>'
    + '<ul class="feed"><li><time>' + escapeHtml(model.generatedAt ? '地图' : '—') + '</time><span>'
    + (model.generatedAt ? '地图重算于 <code>' + escapeHtml(fmtDateTime(model.generatedAt)) + '</code>' : '地图还没生成过')
    + '</span></li></ul>' + changed + '</section>'
    + '<section class="card"><h3>现在什么状态</h3><dl class="kv">'
    + '<dt>地图</dt><dd>' + (model.generatedAt ? '重算于 ' + escapeHtml(fmtDateTime(model.generatedAt)) : '还没生成过') + '</dd>'
    // 首屏不出现任何「N 个模块 / N 页」统计（计划 §7.3）：数字统一在第五屏底部，这里只指路。
    + '<dt>统计</dt><dd><a href="#home-mechanism">在第五屏「怎么达成的」底部</a>（页面数 / 模块数 / 路线步数 / 术语数）</dd>'
    + '</dl></section>';
}

// 屏 1（首屏）：一句话定位 + 痛点 + 谁在用。**首屏不出现任何「N 个模块 / N 页」统计**——
// 统计数字统一挪到第五屏底部（计划 §7.3）。无 AI 段时明确说没生成，不编造定位。
export function renderHomeHero(model) {
  const intro = model?.screens?.intro ?? {};
  const hasStory = typeof intro.oneLiner === 'string' && intro.oneLiner.trim() !== '';
  const hasPain = typeof intro.painPoint === 'string' && intro.painPoint.trim() !== '';
  const lede = model.empty
    ? '地图还没算出来：先跑 <code>lore map</code>，再把源码扫一遍，这里就会出现分层、路线和每页的位置。'
    : (hasPain
      ? escapeHtml(intro.painPoint)
      : '这一屏讲「这是什么、解决谁的什么痛点」。AI 段还没生成 —— 跑 <code>lore home</code>，或点下面的「现在刷新」。');
  const users = (intro.users ?? []).length
    ? '<div class="intents">' + intro.users.map((u, i) =>
      '<div class="intent"><span class="k">谁在用 ' + (i + 1) + '</span><b>' + escapeHtml(u) + '</b></div>').join('') + '</div>'
    : '';
  // 「AI 段还没生成」空态必须自己带按钮（owner 2026-12-12 实测：文案写「点页面上的『现在刷新』」，
  // 页面上却看不到按钮——按钮原先只出现在过期 / 失败横幅里，见计划 §7.35-A）。
  // 动作与横幅完全相同：index.html 的 wireHomeRefresh 绑 [data-home-refresh] → POST /api/home/refresh，
  // **不新增端点**。横幅已经在场时不再渲染第二个入口（同一屏不出现两个「现在刷新」）。
  const bannerShown = model?.stale === true || model?.home?.fallback === true
    || (Boolean(model?.homeFailure) && model.homeFailure.automatic !== true);
  const refresh = (!model?.empty && !hasPain && !bannerShown)
    ? '<div class="row" style="margin-top:18px"><button class="btn primary" data-home-refresh>现在刷新</button>'
      + '<span class="note">只跑本地 <code>lore home</code>，让写手补上这一屏的介绍。</span></div>'
    : '';
  // 人工放行标记（计划 §7.42-C 验收 4）：这一版是防编造拒收后由人确认采用的——人一眼可见。
  const manualBadge = model?.manualAccept
    ? ' <span class="manual-accept" data-manual-accept="' + escapeHtml(String(model.manualAccept.at ?? ''))
      + '" title="这一版是人工放行的：防编造拒收后由人确认采用，并记了一行审计">'
      + escapeHtml(HOME_MANUAL_ACCEPT_LABEL) + '</span>'
    : '';
  return '<section class="hero-band"><div class="hb"><div class="hb-copy">'
    + '<p class="eyebrow">LORE 仓库 · 活文档' + manualBadge + '</p>'
    + '<h1>' + escapeHtml(hasStory ? intro.oneLiner : (model.empty ? '从零开始读懂这个仓库' : '这个项目是什么')) + '</h1>'
    + '<p class="lede">' + lede + '</p>' + users + refresh
    + '</div>' + HOME_ART + '</div></section>';
}

// 过期横幅（计划 §7.3「提示 + 一键重写」）：stale 时首页顶部出现「首页介绍已过期」+「现在刷新」。
export const STALE_REASON_LABELS = Object.freeze({
  readme: 'README', description: '项目描述', version: '版本', layers: '层名', modules: '模块数',
  decisions: '决策标题', missing: '还没生成过',
});

// ---------------------------------------------------------------------------
// 失败三档的顶部汇总（规格 §2.1-3「不许静默」/ 计划 §7.4）：
//   · 首页 key = home:<materialHash>（材料变即新 key）；兼容旧格式 'home'；
//   · 没有 failures 记录但 .home.json.failure 在（首败刚回退）时也要露出来；
//   · 页面级记录的汇总行放在正文顶部（右栏的检查卡继续并存）。
// ---------------------------------------------------------------------------
export function homeFailureEntry(home = null, failures = null) {
  const list = Array.isArray(failures) ? failures : [];
  const hash = typeof home?.materialHash === 'string' ? home.materialHash : null;
  const currentKey = hash ? 'home:' + hash : null;
  // 优先级：当前材料 key → .home.json.failure（与缓存里的 materialHash 同批）→ 旧格式 'home'（兼容）。
  const current = currentKey ? list.find(e => e && e.key === currentKey) : null;
  if (current) return current;
  const failure = home?.failure;
  if (failure && typeof failure === 'object') {
    return {
      key: currentKey, failures: null, tier: failure.tier ?? null,
      reasonKind: failure.reasonKind ?? null, advice: failure.advice ?? null,
      automatic: false, message: failure.message ?? null,
    };
  }
  // 旧格式 'home' 只在缓存还没有 materialHash（升级前的 .home.json）时兼容：
  // 新缓存已有 key 纪元，再回落到旧记录会把「早已修好的旧失败」永久挂在顶部（假阳性）。
  return hash ? null : (list.find(e => e && e.key === 'home') ?? null);
}

// 一句话汇总：已失败 N 次 · 档位 · 原因 · 建议（structural 必有 advice）。
function failureSummaryBits(failure) {
  const bits = [];
  bits.push(Number.isFinite(Number(failure.failures)) ? '已失败 ' + failure.failures + ' 次' : '已失败（次数未记录）');
  bits.push('档位 ' + String(failure.tier ?? '未知'));
  bits.push('原因 ' + String(failure.reasonKind ?? '未知'));
  if (failure.advice) bits.push('建议：' + String(failure.advice));
  return bits.join(' · ');
}

// 首页顶部「需要人工处理」：与过期横幅共存，按钮用同一个「现在刷新」动作。
export function renderHomeFailureBanner(model) {
  const failure = model?.homeFailure ?? null;
  // 「需要人工处理」只收停止自动重试的项（automatic:false / 未知）；退避中的仍在右栏说明，不冒充人工活。
  if (!failure || failure.automatic === true) return '';
  return '<div class="stale-banner failure-banner" data-failure-banner="home" role="status">'
    + '<div><b>需要人工处理</b><span class="note"> 首页 AI 段 · ' + escapeHtml(failureSummaryBits(failure)) + '</span></div>'
    + '<button class="btn primary" data-home-refresh>现在刷新</button></div>';
}

// ---------------------------------------------------------------------------
// 首页失败**详情**横幅（计划 §7.41 / 台账 t-81）：让「为什么没更新」说得清、给得出下一步。
//   数据：GET /api/home/failure 的 { entry, home }（entry = 当前材料 key 的失败记录，含 lastMessage）；
//   位置：紧跟「确定性回退版本」提示（index.html 把它渲染在过期横幅之前）；
//   内容：① 人话原因（anti-fabrication 有专门解释，其余直接用账本里的 advice）
//         ② lastMessage 里的无法溯源片段（≤5 条）③ 三个动作 ④ 下次自动重试的**本地时间**。
// 纪律：三个动作里只有「重试（换写手）」会发请求；「用确定性版本」是纯说明（零 AI、零请求）。
// ---------------------------------------------------------------------------
export const HOME_FAILURE_FRAGMENT_LIMIT = 5;
const UNTRACEABLE_MARKER_RE = /untraceable token\(s\)\s*\/\s*uncovered fragment\(s\)\s*[:：]\s*/i;

// anti-fabrication 的人话解释（其余 reasonKind 一律用 lib/failures.js 写进账本的 advice，
// 不在这里复制第二份建议文案——两份必然漂移）。
export const HOME_FAILURE_REASON_TEXT = Object.freeze({
  'anti-fabrication': 'AI 文案里有材料里查不到出处的说法，被防编造校验拒收',
});

// 「重试（换写手）」换成哪一个：当前设置写手的另一个（只认 enabled 的两个）。
export function alternateWriter(writer) {
  return String(writer ?? '').trim() === 'dsh' ? 'mcode' : 'dsh';
}

export function failureReasonText(entry) {
  const kind = String(entry?.reasonKind ?? '').trim();
  if (kind && HOME_FAILURE_REASON_TEXT[kind]) return HOME_FAILURE_REASON_TEXT[kind];
  const advice = typeof entry?.advice === 'string' ? entry.advice.trim() : '';
  return advice || '原因未记录——查 .lore/.state/failures.json';
}

// 从 lastMessage 里抽出「无法溯源片段」（≤5 条）：generateHome 的消息形状是
// 「…untraceable token(s) / uncovered fragment(s): 字段: 片段; 字段: 片段」——按分号切分即可；
// 没有该标记时只取引号里的片段（绝不把整段报错糊成一条假明细）。
export function failureMessageFragments(message, { limit = HOME_FAILURE_FRAGMENT_LIMIT } = {}) {
  const text = String(message ?? '');
  if (!text.trim()) return [];
  const max = Math.max(0, Number(limit) || 0);
  const marker = UNTRACEABLE_MARKER_RE.exec(text);
  if (marker) {
    const tail = text.slice(marker.index + marker[0].length);
    const items = tail.split(/[;；]/).map(s => s.trim()).filter(Boolean);
    return items.slice(0, max);
  }
  const quoted = [...text.matchAll(/「([^」]+)」/g)].map(m => m[1].trim()).filter(Boolean);
  return quoted.slice(0, max);
}

export function renderHomeFailureDetail(model) {
  const snapshot = model?.homeFailureSnapshot ?? null;
  const entry = snapshot && typeof snapshot.entry === 'object' ? snapshot.entry : null;
  if (!entry) return '';
  const kind = String(entry.reasonKind ?? '').trim() || 'unknown';
  const fragments = failureMessageFragments(entry.lastMessage);
  const attempts = Number.isFinite(Number(entry.failures)) ? '已失败 ' + Number(entry.failures) + ' 次' : '';
  const backend = model?.retryBackend === 'mcode' || model?.retryBackend === 'dsh'
    ? model.retryBackend
    : alternateWriter(null);
  const nextAt = typeof entry.nextEligibleAt === 'string' && entry.nextEligibleAt.trim()
    ? entry.nextEligibleAt.trim()
    : null;
  const next = nextAt
    ? '<p class="note" data-failure-next-retry="' + escapeHtml(nextAt) + '">自动重试将在此之后再试：'
      + '<time datetime="' + escapeHtml(nextAt) + '">' + escapeHtml(fmtLocalDateTime(nextAt)) + '</time>（本地时间）</p>'
    : '<p class="note" data-failure-auto="stopped">自动重试已停止（这个原因不会自己好转）；下面三个动作可以立刻试。</p>';
  const fragmentList = fragments.length
    ? '<ul class="failure-fragments" data-failure-fragments>' + fragments.map(fragment =>
      '<li data-failure-fragment>' + escapeHtml(fragment) + '</li>').join('') + '</ul>'
    : '<p class="note" data-failure-fragments-empty>这条记录没有留下片段明细（升级前的记录只存了原因）；换写手重试会重新校验并记下明细。</p>';
  // 人工放行（计划 §7.42-C）：只有防编造拒收才有可放行的候选（lib/homeseg.js 写 .state/home-reject.json）。
  // materialHash 从失败账 key（home:<hash>）取，取不到再退回 .home.json 的 materialHash——
  // 服务端仍会重算当前材料哈希并拒绝不一致的请求，这里只是把「针对哪次材料」带到请求上。
  const acceptHash = (() => {
    const key = typeof entry.key === 'string' ? entry.key : '';
    if (key.startsWith('home:') && key.length > 'home:'.length) return key.slice('home:'.length);
    return typeof model?.home?.materialHash === 'string' && model.home.materialHash ? model.home.materialHash : null;
  })();
  const acceptButton = (kind === 'anti-fabrication' && acceptHash)
    ? '<button class="btn" data-home-accept data-home-accept-hash="' + escapeHtml(acceptHash)
      + '" title="把这一次的 AI 文案当正式版本，并记一行审计（.state/home-accepts.ndjson）">'
      + escapeHtml(HOME_ACCEPT_LABEL) + '</button>'
    : '';
  return '<div class="stale-banner failure-banner" data-failure-banner="home-detail" data-reason-kind="' + escapeHtml(kind) + '" role="status">'
    + '<div>'
    + '<b>首页 AI 段没生成成功' + (attempts ? '（' + escapeHtml(attempts) + '）' : '') + '</b>'
    + '<p class="note" data-failure-reason="' + escapeHtml(kind) + '">原因：' + escapeHtml(failureReasonText(entry)) + '</p>'
    + fragmentList
    + next
    // 计划 §7.42-A：成本对用户可见——最坏 2 次调用（先改写；只有中文覆盖率不够才回退「复用原句」）。
    + '<p class="note" data-two-step-note>重试最多花 2 次调用：先按「改写」生成；只有中文覆盖率不够时，才会自动改用材料原句再试一次。</p>'
    + '<p class="note" data-fallback-note hidden>当前展示的就是确定性版本（程序拼的、零 AI）——这个选项不会发起任何请求。</p>'
    + '</div>'
    + '<div class="failure-actions">'
    + acceptButton
    + '<button class="btn primary" data-home-refresh data-home-refresh-backend="' + escapeHtml(backend)
    + '" title="换一个写手立刻重试一次（手动重试不受自动退避限制）">重试（换写手）</button>'
    + '<button class="btn" data-home-use-fallback title="当前展示的就是确定性版本（零 AI），不会发起请求">用确定性版本</button>'
    + '<a class="btn" href="#config" data-home-config>去设置改模型</a>'
    + '</div></div>';
}

// 页面级记录的顶部汇总行（右栏的「过关检查」卡继续保留，两处并存）。
export function renderPageFailureBanner(model) {
  const failure = model?.failure ?? null;
  if (!failure || failure.automatic === true || !Number.isFinite(Number(failure.failures))) return '';
  return '<div class="stale-banner failure-banner" data-failure-banner="page" role="status">'
    + '<div><b>需要人工处理</b><span class="note"> 这一页 · ' + escapeHtml(failureSummaryBits(failure))
    + '（人工重试：点「排队重写」，无视退避）</span></div>'
    + '<button class="btn" data-rewrite-page="' + escapeHtml(model.path ?? '') + '">排队重写</button></div>';
}

// 过期 / 未生成横幅：stale 之外，**确定性回退版本**也露出横幅（否则生成失败后横幅消失、
// 人工重试入口就没了——规格 §2.1-3 要求「保留人工重试」）。
export function renderHomeStaleBanner(model) {
  if (!model) return '';
  const stale = model.stale === true;
  const fallback = model.home?.fallback === true;
  if (!stale && !fallback) return '';
  const reasons = (model.staleReason ?? []).map(r => STALE_REASON_LABELS[r] ?? String(r));
  const title = stale ? '首页介绍已过期' : '首页介绍还没生成';
  const note = stale
    ? ' 材料变了；点「现在刷新」重新生成，或跑 <code>lore home</code>。'
    : ' 现在显示的是确定性回退版本；点「现在刷新」让写手生成，或跑 <code>lore home</code>。';
  return '<div class="stale-banner" data-stale-banner role="status">'
    + '<div><b>' + title + '</b>' + (reasons.length ? '（变了：' + escapeHtml(reasons.join(' / ')) + '）' : '')
    + '<span class="note">' + note + '</span></div>'
    + '<button class="btn primary" data-home-refresh>现在刷新</button></div>';
}

// 屏 1：这是什么（定位 / 痛点 / 谁在用）——hero 已经把定位与痛点讲在首屏，这里给出处与完整信息。
export function renderHomeIntro(model) {
  const intro = model?.screens?.intro ?? {};
  const rows = [];
  if (intro.oneLiner) rows.push('<dt>一句话定位</dt><dd>' + escapeHtml(intro.oneLiner) + '</dd>');
  if (intro.painPoint) rows.push('<dt>解决谁的什么痛点</dt><dd>' + escapeHtml(intro.painPoint) + '</dd>');
  if ((intro.users ?? []).length) rows.push('<dt>谁在用</dt><dd>' + intro.users.map(u => escapeHtml(u)).join(' · ') + '</dd>');
  const source = intro.source === 'ai'
    ? '<span class="src ai">AI 写</span>'
    : '<span class="src prog">确定性回退</span>';
  // 人工放行标记（计划 §7.42-C）：与「AI 写 / 确定性回退」同一位置，来源一目了然。
  const manual = model?.manualAccept
    ? '<span class="manual-accept" data-manual-accept="' + escapeHtml(String(model.manualAccept.at ?? ''))
      + '" title="这一版是人工放行的：防编造拒收后由人确认采用，并记了一行审计">'
      + escapeHtml(HOME_MANUAL_ACCEPT_LABEL) + '</span>'
    : '';
  return '<div class="sec-h"><span class="sec-n">01</span><h2>这是什么</h2>' + source + manual + '</div>'
    + (rows.length
      ? '<dl class="kv">' + rows.join('') + '</dl>'
      : '<p class="note">还没有 AI 段：跑 <code>lore home</code> 生成一句话定位与痛点，或点「现在刷新」。</p>');
}

// 屏 2：业务图——两块纯 CSS 步骤卡（用户视角 / 数据视角），窄屏自动转竖排。
function renderFlowCards(title, steps, emptyText) {
  if (!steps.length) return '<div class="flow"><h4>' + escapeHtml(title) + '</h4><p class="note">' + emptyText + '</p></div>';
  return '<div class="flow"><h4>' + escapeHtml(title) + '</h4><ol class="flow-steps">'
    + steps.map((step, i) => '<li><span class="n">' + (i + 1) + '</span><b>' + escapeHtml(step.title ?? '')
      + '</b><span>' + escapeHtml(step.desc ?? '') + '</span></li>').join('')
    + '</ol></div>';
}

export function renderHomeFlows(model) {
  const flows = model?.screens?.flows ?? {};
  const source = flows.source === 'ai' ? '<span class="src ai">AI 写</span>' : '<span class="src prog">确定性回退</span>';
  return '<div class="sec-h"><span class="sec-n">02</span><h2>业务图</h2>' + source + '</div>'
    + '<p class="note">上半看「谁 → 什么场景 → 得到什么」；下半看「一条提交怎么变成一页」。</p>'
    + '<div class="flows">'
    + renderFlowCards('用户视角', (flows.userFlow ?? []).slice(0, 6), '还没有用户视角流程（跑 <code>lore home</code> 生成）。')
    + renderFlowCards('数据视角', (flows.dataFlow ?? []).slice(0, 6), '还没有数据视角流程（跑 <code>lore home</code> 生成）。')
    + '</div>';
}

// 屏 3：整体架构——每层扇入前 3（不足 3 个全列）+ 该层模块总数 + 为什么这么分层。
export function renderHomeArchitecture(model) {
  const arch = model?.screens?.architecture ?? { layers: [] };
  if (!arch.layers.length) {
    return '<div class="sec-h"><span class="sec-n">03</span><h2>整体架构</h2><span class="src prog">程序算的</span></div>'
      + '<div class="empty-state"><b>还没有地图。</b><span>先跑 <code>lore map</code> 生成 <code>.lore/map.json</code>。</span></div>';
  }
  const layers = arch.layers.map(group => {
    const mods = group.keyModules.map(m => (m.pageKey
      ? '<a href="#' + escapeHtml(m.pageKey) + '">' + escapeHtml(m.id) + '</a>'
      : codeHtml(m.id)) + ' <span class="note">扇入 ' + m.fanIn + '</span>').join(' · ');
    return '<div class="mb ' + layerKind(group.layer) + '">' + escapeHtml(group.name + ' · 依赖深度第 ' + (group.layer + 1) + ' 层')
      + '<div class="chips"><span class="note">共 ' + group.total + ' 个模块，关键：' + mods + '</span></div></div>';
  }).join('');
  return '<div class="sec-h"><span class="sec-n">03</span><h2>整体架构</h2><span class="src prog">程序算的</span></div>'
    + '<p class="note">每层只列扇入前 3 的关键模块（不足 3 个全列）；点模块名进页面，下方地图可点选。</p>'
    + '<div class="navmods">' + layers + '</div>'
    + '<p class="note">' + escapeHtml(arch.whyLayered) + '</p>';
}

// 屏 4：为什么这么设计——selectedDecisions（标题 / why 首句 / 锚点），不足 3 条时明说。
export function renderHomeDecisions(model) {
  const decisions = model?.screens?.decisions ?? { items: [], total: 0, note: null };
  const items = decisions.items ?? [];
  const rows = items.map(item => '<li><b>' + escapeHtml(item.title ?? '') + '</b>'
    + (item.why ? ' — ' + escapeHtml(item.why) : '')
    + (item.anchor ? ' <code>' + escapeHtml(item.anchor) + '</code>' : '') + '</li>').join('');
  return '<div class="sec-h"><span class="sec-n">04</span><h2>为什么这么设计</h2><span class="src prog">程序算的</span></div>'
    + (items.length
      ? '<ul class="dotlist">' + rows + '</ul>'
      : '<p class="note">还没有带证据的决策：每条决策要有 why 与「符号 @ 文件」锚点才会出现在这里（跑 <code>lore confirm</code> 把决策确认掉）。</p>')
    + (decisions.note ? '<p class="note">' + escapeHtml(decisions.note) + '</p>' : '');
}

// 屏 5：怎么达成的——三步机制 + 统计数字（**在页面最后**）。
export function renderHomeMechanism(model) {
  const mech = model?.screens?.mechanism ?? { steps: [], stats: [] };
  const steps = (mech.steps ?? []).map((step, i) => '<li><span class="step-no">' + (i + 1) + '</span><div><b>'
    + escapeHtml(step.title) + '</b><span class="note">' + escapeHtml(step.desc) + '</span></div></li>').join('');
  return '<div class="sec-h"><span class="sec-n">05</span><h2>怎么达成的</h2><span class="src prog">程序算的</span></div>'
    + '<ol class="tourlist">' + steps + '</ol>'
    + '<h3 class="stats-head">现状统计</h3>'
    + '<div class="tiles">' + renderHomeTiles(model) + '</div>';
}

// 首页头图（规格 §12.4：发光的路线图，程序生成 SVG）。
const HOME_ART = '<svg class="hb-art" viewBox="0 0 620 300" role="img" aria-label="从一团代码到三张图：扫描、画地图、讲人话">'
  + '<text x="26" y="30" style="font:600 11px var(--font-mono);fill:var(--dim);letter-spacing:.1em">你的代码</text>'
  + '<text x="600" y="30" text-anchor="end" style="font:600 11px var(--font-mono);fill:var(--dim);letter-spacing:.1em">读得懂的活文档</text>'
  + '<g style="stroke:var(--line-2);fill:none;stroke-width:1"><path d="M40 90 C90 60 120 140 70 170 S110 230 60 250"/>'
  + '<path d="M70 60 C130 100 60 160 120 200 S80 260 110 280"/><path d="M30 150 C80 120 100 200 50 220"/></g>'
  + '<g style="fill:var(--card-2);stroke:var(--line-2)"><rect x="26" y="62" width="34" height="42" rx="3"/>'
  + '<rect x="72" y="46" width="34" height="42" rx="3"/><rect x="112" y="78" width="34" height="42" rx="3"/>'
  + '<rect x="42" y="122" width="34" height="42" rx="3"/><rect x="92" y="136" width="34" height="42" rx="3"/>'
  + '<rect x="28" y="190" width="34" height="42" rx="3"/><rect x="78" y="206" width="34" height="42" rx="3"/></g>'
  + '<path class="glow" d="M150 150 L198 150 M232 150 L288 150 M322 150 L378 150 M412 150 C452 150 462 78 500 78 M412 150 L500 150 M412 150 C452 150 462 222 500 222" style="fill:none;stroke:var(--accent);stroke-width:2"/>'
  + '<g class="glow" style="fill:var(--accent)"><circle cx="215" cy="150" r="16"/><circle cx="305" cy="150" r="16"/><circle cx="395" cy="150" r="16"/></g>'
  + '<g style="fill:var(--accent-on);font:700 13px var(--font-mono);text-anchor:middle"><text x="215" y="155">1</text><text x="305" y="155">2</text><text x="395" y="155">3</text></g>'
  + '<g style="fill:var(--ink-2);font:600 11px var(--font-mono);text-anchor:middle"><text x="215" y="122">扫描</text><text x="305" y="122">画地图</text><text x="395" y="122">讲人话</text></g>'
  + '<g class="glow" style="stroke:var(--accent);stroke-width:1.4;fill:var(--accent)">'
  + '<path d="M508 78 L538 66 L538 90 Z M538 66 L570 78 L538 90" style="fill:none"/><circle cx="508" cy="78" r="5"/><circle cx="538" cy="66" r="5"/><circle cx="538" cy="90" r="5"/><circle cx="570" cy="78" r="5"/>'
  + '<path d="M508 150 L538 150 L570 150" style="fill:none"/><circle cx="508" cy="150" r="5"/><circle cx="538" cy="150" r="5"/><circle cx="570" cy="150" r="5"/>'
  + '<path d="M508 222 L538 210 L570 222 L538 234 Z" style="fill:none"/><circle cx="508" cy="222" r="5"/><circle cx="538" cy="210" r="5"/><circle cx="570" cy="222" r="5"/><circle cx="538" cy="234" r="5"/></g>'
  + '<g style="fill:var(--ink-2);font:600 11px var(--font-mono);text-anchor:middle"><text x="538" y="108">分层</text><text x="538" y="176">路线</text><text x="538" y="258">术语表</text></g></svg>';

// ---------------------------------------------------------------------------
// 页面右栏 / 头部片段
// ---------------------------------------------------------------------------
export function renderPageHeader(model) {
  const crumbs = model.crumbs.map((part, i) => (i ? '<span>›</span>' : '')
    + (i === model.crumbs.length - 1 ? '<b>' + escapeHtml(part) + '</b>' : escapeHtml(part))).join('');
  const chips = '<span class="chip ' + layerKind(model.layer) + '">' + escapeHtml(model.layerName) + '</span>'
    + (model.tourStep ? '<span class="chip step">路线第 ' + escapeHtml(model.tourStep) + ' 步</span>' : '');
  const tiles = model.tiles.map(t => '<div class="tile"><b>' + escapeHtml(t.value) + '</b><span>'
    + escapeHtml(t.label) + '</span><small>' + escapeHtml(t.hint) + '</small></div>').join('');
  return '<div class="crumbs">' + crumbs + chips + '</div>'
    + '<h1>' + escapeHtml(model.title) + '</h1>'
    + '<p class="lede">' + escapeHtml(model.lede || '（这一页还没写一句话定位。）') + '</p>'
    + '<div class="meta"><span>最后更新 ' + escapeHtml(fmtDate(model.lastUpdated)) + '</span>'
    + '<span>对应代码版本 ' + escapeHtml(dash(model.codeSha)) + '</span>'
    + '<div class="modes"><button data-mode="ov">概览</button><button data-mode="deep" class="on">深入</button></div></div>'
    + '<div class="tiles">' + tiles + '</div>';
}

// 节级重写的排队指令（计划 §7.35-D）：纯函数，壳与 index.html 共用同一份措辞。
// 预填形式 = 「只重写第 <N> 节（<标题>）：」+ 用户可选补充；没有补充就只写节号说明。
// **零 AI**：它只是排队文案，点击走既有的 POST /api/sync/rewrite-requests（写手不会自动开跑）。
export function sectionRewriteInstruction(section, supplement = '') {
  const number = String(section?.number ?? '').trim();
  const extra = String(supplement ?? '').trim();
  if (!number) return extra;
  const title = String(section?.title ?? '').trim();
  return '只重写第 ' + number + ' 节' + (title ? '（' + title + '）' : '') + '：' + extra;
}

// 「改这节」按钮：与整页「排队重写」共用同一套数据钩子（data-rewrite-page + data-rewrite-section），
// 由 index.html 的既有排队逻辑处理——**不新增端点、不在渲染期发请求**。
// 页面路径缺失时不渲染（不制造点了会 400 的死按钮）。
function sectionRewriteButton(model, section) {
  const path = String(model?.path ?? '');
  if (!path) return '';
  return '<button class="btn sec-rewrite" data-rewrite-page="' + escapeHtml(path)
    + '" data-rewrite-section="' + escapeHtml(section.number) + '"'
    + ' title="只把「改这一节」排进重写队列（不花钱、不自动跑写手）">改这节</button>';
}

export function renderPageBody(model) {
  return model.sections.map(section => {
    const empty = section.empty ? '<p class="note">' + EMPTY_SECTION_TEXT + '</p>' : section.html;
    const deepOnly = ['05', '06', '07'].includes(section.number) ? ' dp' : '';
    return '<section class="sec' + deepOnly + '" id="' + section.id + '">'
      + '<div class="sec-h"><span class="sec-n">' + section.number + '</span><h2>' + escapeHtml(section.title) + '</h2>'
      + '<span class="src ' + section.source + '">' + (section.source === 'ai' ? 'AI 写' : '程序算的') + '</span>'
      + sectionRewriteButton(model, section) + '</div>'
      + empty + '</section>';
  }).join('');
}

export function renderPageRail(model, { wikiHref = '' } = {}) {
  const toc = model.toc.map((item, i) => '<li><button class="toc-link' + (i === 0 ? ' on' : '') + '" data-toc="' + item.id + '">'
    + escapeHtml(item.title) + '</button></li>').join('');
  const impact = model.impact.map(item => '<li><span class="ic' + (item.warn ? ' w' : '') + '">' + (item.warn ? '!' : '→')
    + '</span><span>' + item.text + '</span></li>').join('');
  const checks = model.checks.map(item => '<li><span class="ic' + (item.ok === true ? '' : item.ok === null ? ' u' : ' w') + '">'
    + (item.ok === true ? '✓' : item.ok === null ? '·' : '!') + '</span><span>' + escapeHtml(item.text) + '</span></li>').join('');
  const writer = model.writer;
  const writerHtml = '<dl class="kv"><dt>AI 段落</dt><dd>' + escapeHtml(writer.backend)
    + (writer.model && writer.model !== '未记录' ? ' · ' + escapeHtml(writer.model) : '')
    + '</dd><dt>程序段落</dt><dd>' + escapeHtml(writer.program) + '</dd><dt>写于</dt><dd>'
    + escapeHtml(fmtDateTime(writer.at)) + '</dd></dl>'
    + (writer.replaced
      ? '<p class="warn-text">请求的模型 ' + escapeHtml(writer.model) + ' 与实际运行的 ' + escapeHtml(writer.actual ?? '未知')
        + ' 不是同一个——这里按实际情况显示，不假装一样。</p>'
      : '');
  return '<section class="card"><h3>本页目录</h3><ul class="toc">' + toc + '</ul></section>'
    + '<section class="card"><h3>这一页在哪</h3>' + model.whereSvg
    + '<p class="note" style="margin:10px 0 0">在 <a href="#home">首页地图</a> 里点这个模块，会看到同样的上下游。</p></section>'
    + '<section class="card"><h3>改这里会影响谁</h3><ul class="checks">' + impact + '</ul></section>'
    + '<section class="card"><h3>这一页过关了吗</h3><ul class="checks">' + checks + '</ul></section>'
    + '<section class="card"><h3>谁写的</h3>' + writerHtml + '</section>'
    + '<section class="card wide"><h3>改这一页</h3>'
    + '<input class="ask" data-rewrite-input placeholder="写一句要求，例：把类比换成快递驿站">'
    + '<div class="row" style="margin-top:9px"><button class="btn primary" data-rewrite-page="'
    + escapeHtml(model.path) + '">排队重写</button>'
    + (model.path ? '<a class="btn" href="' + escapeHtml(wikiHref + model.path) + '" target="_blank" rel="noopener">自己改</a>' : '')
    + '</div><p class="note" data-rewrite-msg style="margin:8px 0 0"></p></section>';
}

// ---------------------------------------------------------------------------
// 术语表（规格 §11）：词 / 人话 / 出现在 / 来源 + 按来源筛选。
// ---------------------------------------------------------------------------
export const GLOSSARY_SOURCES = Object.freeze([
  { id: 'code', label: '代码里的名字' },
  { id: 'config', label: '配置项' },
  { id: 'metaphor', label: '我们自己的比喻' },
  { id: 'other', label: '其它' },
]);

export function glossarySourceLabel(source) {
  if (source === 'code') return '代码';
  if (source === 'config') return '配置';
  if (source === 'metaphor') return '比喻';
  return '其它';
}

export function buildGlossaryModel(glossary = null, manifest = null) {
  const terms = Array.isArray(glossary?.terms) ? glossary.terms.filter(t => t && t.term) : [];
  const pageKeyByModule = new Map();
  for (const axis of manifest?.axes ?? []) {
    for (const page of axis.pages ?? []) {
      pageKeyByModule.set(page.id, axis.id + '/' + page.id);
      if (page.module) pageKeyByModule.set(page.module, axis.id + '/' + page.id);
    }
  }
  const rows = terms.slice().sort((a, b) => String(a.term).localeCompare(String(b.term))).map(t => {
    const source = ['code', 'config', 'metaphor'].includes(t.source) ? t.source : 'other';
    return {
      term: t.term,
      plain: t.plain || '（术语表还没写人话）',
      source,
      sourceLabel: glossarySourceLabel(source),
      appearsIn: (Array.isArray(t.appearsIn) ? t.appearsIn : []).map(id => ({ id, key: pageKeyByModule.get(id) ?? null })),
    };
  });
  const counts = { all: rows.length, code: 0, config: 0, metaphor: 0, other: 0 };
  for (const row of rows) counts[row.source] += 1;
  const filters = [{ id: 'all', label: '全部', count: counts.all }]
    .concat(GLOSSARY_SOURCES.map(s => ({ id: s.id, label: s.label, count: counts[s.id] })));
  return { terms, rows, counts, filters, empty: rows.length === 0 };
}

export function renderGlossaryView(model) {
  const tiles = [
    { value: String(model.counts.all), label: '个词', hint: '全部有人话' },
    { value: String(model.counts.code), label: '代码里的名字', hint: '函数 · 文件 · 变量' },
    { value: String(model.counts.config), label: '配置项', hint: 'config.yml 里的键' },
    { value: String(model.counts.metaphor + model.counts.other), label: '我们自己的比喻', hint: '冷读者 · 路线 …' },
  ].map(t => '<div class="tile"><b>' + escapeHtml(t.value) + '</b><span>' + escapeHtml(t.label)
    + '</span><small>' + escapeHtml(t.hint) + '</small></div>').join('');
  if (model.empty) {
    return '<p class="eyebrow">LORE 仓库 · 术语表</p><h1>术语表</h1>'
      + '<div class="empty-state"><b>术语表还没生成。</b><span>跑 <code>lore glossary</code> 之后，这里会列出每个专业词的一句人话、它出现在哪些页面、以及来源。</span></div>';
  }
  const filters = model.filters.map(f => '<button data-filter="' + f.id + '"' + (f.id === 'all' ? ' class="on"' : '')
    + '>' + escapeHtml(f.label) + ' ' + f.count + '</button>').join('');
  const rows = model.rows.map(row => '<tr data-src="' + row.source + '"><td><code>' + escapeHtml(row.term) + '</code></td>'
    + '<td>' + escapeHtml(row.plain) + '</td><td><div class="where">'
    + (row.appearsIn.length
      ? row.appearsIn.map(a => a.key ? '<a href="#' + escapeHtml(a.key) + '">' + escapeHtml(a.id) + '</a>' : codeHtml(a.id)).join(' · ')
      : '—')
    + '</div></td><td><span class="src ' + (row.source === 'metaphor' ? 'ai' : 'prog') + '">' + escapeHtml(row.sourceLabel) + '</span></td></tr>').join('');
  return '<p class="eyebrow">LORE 仓库 · 术语表</p><h1>术语表</h1>'
    + '<p class="lede">' + model.counts.all + ' 个词。每个词一句人话：它是什么、为什么存在、在哪些页面出现。'
    + '页面里出现这张表里没有、又没当场解释的词，算不合格。</p>'
    + '<div class="tiles">' + tiles + '</div>'
    + '<div class="filters" data-glossary-filters>' + filters + '</div>'
    + '<div class="tw"><table><thead><tr><th style="width:170px">词</th><th>人话</th>'
    + '<th style="width:230px">出现在</th><th style="width:90px">来源</th></tr></thead><tbody>'
    + rows + '</tbody></table></div>';
}

// ---------------------------------------------------------------------------
// 生成流水线（设计 2026-12-15 §2.6 / §2.7）：设置页管理区里的流水线卡片（主页只做阅读）。
// 纯渲染 + 纯状态读取；取数 / 轮询 / 确认框都在 site/index.html。
// ---------------------------------------------------------------------------
export const PIPELINE_ENDPOINT = 'api/pipeline';
export const PIPELINE_STEP_ENDPOINT = 'api/pipeline/step';
export const PIPELINE_SKIP_ENDPOINT = 'api/pipeline/skip';
export const PIPELINE_STOP_ENDPOINT = 'api/pipeline/stop';
export const PIPELINE_SCHEDULE_ENDPOINT = 'api/pipeline/schedule';
// 节假日联网更新（2026-12-16）：免费源 holiday-cn；GET 读元数据，POST 触发刷新。
export const PIPELINE_HOLIDAY_META_ENDPOINT = 'api/pipeline/holidays';
export const PIPELINE_HOLIDAY_REFRESH_ENDPOINT = 'api/pipeline/holidays/refresh';
export const PIPELINE_POLL_MS = 1500;
export const PIPELINE_STEPS = Object.freeze([
  Object.freeze({ id: 'map', name: '地图', ai: false }),
  Object.freeze({ id: 'glossary', name: '术语表', ai: true }),
  Object.freeze({ id: 'plan', name: '计划', ai: false }),
  Object.freeze({ id: 'write', name: '写页', ai: true }),
  Object.freeze({ id: 'finalize', name: '终装', ai: false }),
  Object.freeze({ id: 'home', name: '首页', ai: true }),
]);
export const PIPELINE_STATUS_LABELS = Object.freeze({
  todo: '未开始', running: '进行中', done: '完成', failed: '失败', skipped: '跳过', interrupted: '失败',
});
export const PIPELINE_STOP_REASON_TEXT = Object.freeze({
  stopped: '已手动停止',
  'batch-calls': '本批用尽调用上限',
  'consecutive-failures': '连续失败达到上限',
  'daily-cap': '今天已达调用上限',
  peak: '高峰时段自动暂停',
  aborted: '越界写入已中止',
  'glossary-failed': '术语表生成失败',
  'server-restarted': '服务重启，批次中断',
  'home-failed': '首页生成失败',
  error: '执行异常',
});

function pipelineNum(value, fallback) {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function pipelineEffectiveSteps(status) {
  if (!status || typeof status !== 'object') return {};
  if (status.stepsEffective && typeof status.stepsEffective === 'object') return status.stepsEffective;
  if (status.steps && typeof status.steps === 'object') return status.steps;
  return {};
}

export function pipelineStepStatus(status, id) {
  if (!status || typeof status !== 'object') return 'todo';
  const statuses = status.effectiveStatuses;
  if (statuses && typeof statuses[id] === 'string' && statuses[id]) return statuses[id];
  const effective = pipelineEffectiveSteps(status);
  if (effective[id] && typeof effective[id].status === 'string' && effective[id].status) return effective[id].status;
  const disk = status.steps;
  if (disk && disk[id] && typeof disk[id].status === 'string' && disk[id].status) return disk[id].status;
  return 'todo';
}

export function pipelineRemainingAi(status) {
  if (!status || typeof status !== 'object') return 0;
  if (typeof status.remainingAi === 'number' && Number.isFinite(status.remainingAi)) return status.remainingAi;
  if (status.worklist && typeof status.worklist.ai === 'number' && Number.isFinite(status.worklist.ai)) return status.worklist.ai;
  if (typeof status.worklistAi === 'number' && Number.isFinite(status.worklistAi)) return status.worklistAi;
  return 0;
}

export function pipelineBatchPages(status) {
  if (!status || typeof status !== 'object') return null;
  if (status.batchConfig && typeof status.batchConfig.pages === 'number' && Number.isFinite(status.batchConfig.pages)) return status.batchConfig.pages;
  if (status.schedule && status.schedule.batch && typeof status.schedule.batch.pages === 'number' && Number.isFinite(status.schedule.batch.pages)) return status.schedule.batch.pages;
  if (status.scheduleConfig && status.scheduleConfig.batch && typeof status.scheduleConfig.batch.pages === 'number' && Number.isFinite(status.scheduleConfig.batch.pages)) return status.scheduleConfig.batch.pages;
  if (status.config && status.config.batch && typeof status.config.batch.pages === 'number' && Number.isFinite(status.config.batch.pages)) return status.config.batch.pages;
  return null;
}

export function pipelineMaxCalls(status) {
  if (!status || typeof status !== 'object') return null;
  if (status.batchConfig && typeof status.batchConfig.maxCalls === 'number' && Number.isFinite(status.batchConfig.maxCalls)) return status.batchConfig.maxCalls;
  if (status.schedule && status.schedule.batch && typeof status.schedule.batch.maxCalls === 'number' && Number.isFinite(status.schedule.batch.maxCalls)) return status.schedule.batch.maxCalls;
  if (status.scheduleConfig && status.scheduleConfig.batch && typeof status.scheduleConfig.batch.maxCalls === 'number' && Number.isFinite(status.scheduleConfig.batch.maxCalls)) return status.scheduleConfig.batch.maxCalls;
  return null;
}

export function pipelineDailyCap(status) {
  if (!status || typeof status !== 'object') return null;
  if (typeof status.dailyCap === 'number' && Number.isFinite(status.dailyCap)) return status.dailyCap;
  if (status.batchConfig && typeof status.batchConfig.dailyCap === 'number' && Number.isFinite(status.batchConfig.dailyCap)) return status.batchConfig.dailyCap;
  if (status.schedule && status.schedule.batch && typeof status.schedule.batch.dailyCap === 'number' && Number.isFinite(status.schedule.batch.dailyCap)) return status.schedule.batch.dailyCap;
  if (status.scheduleConfig && status.scheduleConfig.batch && typeof status.scheduleConfig.batch.dailyCap === 'number' && Number.isFinite(status.scheduleConfig.batch.dailyCap)) return status.scheduleConfig.batch.dailyCap;
  return null;
}

export function pipelineTodayCalls(status) {
  if (!status || typeof status !== 'object') return 0;
  if (typeof status.todayCalls === 'number' && Number.isFinite(status.todayCalls)) return status.todayCalls;
  if (status.counters && typeof status.counters.calls === 'number' && Number.isFinite(status.counters.calls)) return status.counters.calls;
  if (typeof status.callsToday === 'number' && Number.isFinite(status.callsToday)) return status.callsToday;
  return 0;
}

// null = 状态里没给（不擅自当作峰/闲）；true = 闲时；false = 峰时。
export function pipelineOffPeak(status) {
  if (!status || typeof status !== 'object') return null;
  if (typeof status.offPeak === 'boolean') return status.offPeak;
  if (typeof status.isOffPeak === 'boolean') return status.isOffPeak;
  if (typeof status.peak === 'boolean') return !status.peak;
  return null;
}

export function pipelineRunning(status) {
  if (!status || typeof status !== 'object') return false;
  if (status.active === true) return true;
  if (status.batch && status.batch.status === 'running') return true;
  const effective = pipelineEffectiveSteps(status);
  for (const def of PIPELINE_STEPS) {
    if (effective[def.id] && effective[def.id].status === 'running') return true;
  }
  const disk = status.steps;
  if (disk && typeof disk === 'object') {
    for (const def of PIPELINE_STEPS) {
      if (disk[def.id] && disk[def.id].status === 'running') return true;
    }
  }
  return false;
}

export function pipelineStarted(status) {
  if (!status || typeof status !== 'object') return false;
  if (status.batch) return true;
  if (pipelineTodayCalls(status) > 0) return true;
  const steps = pipelineEffectiveSteps(status);
  for (const def of PIPELINE_STEPS) {
    const info = steps[def.id];
    if (info && typeof info.status === 'string' && info.status !== 'todo') return true;
  }
  return false;
}

export function pipelineStepName(id) {
  const hit = PIPELINE_STEPS.find(def => def.id === id);
  return hit ? hit.name : String(id ?? '');
}

export function pipelineStopReasonText(reason) {
  if (!reason) return '';
  return hasOwn(PIPELINE_STOP_REASON_TEXT, reason) ? PIPELINE_STOP_REASON_TEXT[reason] : String(reason);
}

// nextOffPeakAt 是 UTC ISO 串；本版引擎只支持 Asia/Shanghai（UTC+8 无夏令时），直接换算成 HH:MM。
export function pipelineFormatClock(iso) {
  const t = Date.parse(String(iso ?? ''));
  if (!Number.isFinite(t)) return '';
  const d = new Date(t + 8 * 60 * 60 * 1000);
  const p = n => String(n).padStart(2, '0');
  return p(d.getUTCHours()) + ':' + p(d.getUTCMinutes());
}

export function pipelineTimeChip(status) {
  const offPeak = pipelineOffPeak(status);
  if (offPeak === null) return null;
  if (offPeak === true) {
    // 只有 dsh 写手走 DeepSeek 官方峰谷价；mcode / 未知写手不能谎称 DeepSeek 半价。
    const writer = pipelineWriterName(status);
    return { kind: 'off-peak', text: writer === 'dsh' ? '闲时（DeepSeek 约半价）' : '闲时（当前写手）' };
  }
  const clock = status && status.nextOffPeakAt ? pipelineFormatClock(status.nextOffPeakAt) : '';
  return {
    kind: 'peak',
    text: clock ? '高峰：自动写页暂停，' + clock + ' 恢复；手动需确认' : '高峰：自动写页暂停，无闲时；手动需确认',
  };
}

// 当前写手名（状态里 writer / scheduleWriter / schedule.writer / scheduleConfig.writer 任一给出）。
export function pipelineWriterName(status) {
  if (!status || typeof status !== 'object') return '';
  const candidates = [
    status.writer,
    status.scheduleWriter,
    status.schedule && status.schedule.writer,
    status.scheduleConfig && status.scheduleConfig.writer,
  ];
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim()) return candidate.trim();
  }
  return '';
}

export function pipelineRunningText(status, id) {
  const batch = status && status.batch && typeof status.batch === 'object' ? status.batch : null;
  const pages = batch && Array.isArray(batch.pages) ? batch.pages : [];
  const done = batch ? pipelineNum(batch.done, 0) : 0;
  const failed = batch ? pipelineNum(batch.failed, 0) : 0;
  if (id === 'write') {
    if (batch && batch.kind === 'write' && pages.length > 0) {
      const total = pages.length;
      const idx = Math.min(total, done + failed + 1);
      const page = pages[done + failed] || pages[total - 1] || '';
      return '正在写第 ' + idx + '/' + total + ' 页' + (page ? '：' + page : '');
    }
    return '正在写页…';
  }
  if (id === 'glossary') {
    const k = Math.floor(done / 3) + 1;
    const terms = pages.slice((k - 1) * 3, k * 3);
    return '正在写术语表 第 ' + k + ' 批' + (terms.length ? '：' + terms.join('、') : '');
  }
  if (id === 'home') return '正在写首页…';
  const info = pipelineEffectiveSteps(status)[id];
  return (info && info.summary) || '进行中…';
}

// 主按钮文案由状态决定（设计 §2.7-1）：运行中→停止；全部完成→已是最新；
// 写页待做→写下一批（N 页，N 取配置）；未起步→开始生成；其它未完成步骤→继续：<下一步名>。
export function pipelineMainAction(status) {
  if (!status || typeof status !== 'object') return { kind: 'start', label: '开始生成', step: null, disabled: true };
  const next = String(status.nextStep || status.currentStep || status.stage || '');
  if (pipelineRunning(status)) {
    const stopRequested = Boolean(status.batch && status.batch.stopRequested === true) || status.stopRequested === true;
    return { kind: 'stop', label: stopRequested ? '正在停止…' : '停止', step: (status.batch && status.batch.kind) || next || null, disabled: stopRequested };
  }
  if (next === 'done') return { kind: 'done', label: '已是最新', step: 'done', disabled: true };
  if (next === 'write') {
    const pages = pipelineBatchPages(status);
    return { kind: 'step', label: pages !== null ? '写下一批（' + pages + ' 页）' : '写下一批', step: 'write', disabled: false };
  }
  if (!pipelineStarted(status)) return { kind: 'step', label: '开始生成', step: next || 'map', disabled: false };
  if (!next) return { kind: 'step', label: '继续', step: null, disabled: true };
  return { kind: 'step', label: '继续：' + pipelineStepName(next), step: next, disabled: false };
}

function pipelineButtonHtml(label, action, step, disabled) {
  return '<button type="button" class="btn pl-btn" data-pipeline-action="' + escapeHtml(action) + '"'
    + (step ? ' data-pipeline-step="' + escapeHtml(step) + '"' : '')
    + (disabled ? ' disabled' : '') + '>' + escapeHtml(label) + '</button>';
}

function pipelinePrimaryHtml(main, pending) {
  return '<button type="button" class="btn primary pl-primary" data-pipeline-primary data-pipeline-action="primary"'
    + (pending || main.disabled ? ' disabled' : '') + '>' + escapeHtml(main.label) + '</button>';
}

function pipelineStepIcon(displayStatus) {
  const st = displayStatus === 'done' || displayStatus === 'running' || displayStatus === 'failed' || displayStatus === 'skipped'
    ? displayStatus : 'todo';
  return '<span class="pl-ico" data-status="' + st + '" aria-hidden="true"></span>';
}

// 设置页流水线卡片（设计 §2.6 / §2.7）：六步步骤条 + 主按钮 + 当前步详情 + 时段 chip +
// 批次结果单 + 失败卡片内提示。resultBatch 由 index.html 的「读完即一次」状态传入。
export function renderPipelineCard(status, opts = {}) {
  const options = opts && typeof opts === 'object' ? opts : {};
  const resultBatch = options.resultBatch && typeof options.resultBatch === 'object' ? options.resultBatch : null;
  const pollError = options.error ? String(options.error) : '';
  const actionError = options.actionError && options.actionError.message ? options.actionError : null;
  const pending = options.pending === true;
  const valid = Boolean(status && typeof status === 'object');
  const chip = valid ? pipelineTimeChip(status) : null;
  const head = '<div class="pl-head"><div class="pl-title"><span class="pl-eyebrow">生成流水线</span><b>从零到最新</b></div>'
    + (chip ? '<span class="pl-time pl-time-' + chip.kind + '" data-pipeline-time-chip="' + chip.kind + '"><i class="pl-time-dot" aria-hidden="true"></i>' + escapeHtml(chip.text) + '</span>' : '')
    + '</div>';
  if (!valid) {
    return '<div class="card pl-card" data-pipeline-card>' + head
      + '<p class="note pl-note">正在读取生成流水线状态…</p>'
      + (pollError ? '<p class="pl-error" data-pipeline-poll-error role="status">读取流水线状态失败：' + escapeHtml(pollError) + '</p>' : '')
      + '</div>';
  }
  const next = String(status.nextStep || status.currentStep || status.stage || '');
  const running = pipelineRunning(status);
  const batch = status.batch && typeof status.batch === 'object' ? status.batch : null;
  const remaining = pipelineRemainingAi(status);
  const maxCalls = pipelineMaxCalls(status);
  const dailyCap = pipelineDailyCap(status);
  const todayCalls = pipelineTodayCalls(status);
  const main = pipelineMainAction(status);
  const writeBatch = batch && batch.kind === 'write' ? batch : null;
  const writeDone = writeBatch ? pipelineNum(writeBatch.done, 0) : 0;
  const writeCalls = writeBatch ? pipelineNum(writeBatch.calls, 0) : 0;
  const stopRequested = Boolean(batch && batch.stopRequested === true) || status.stopRequested === true;
  const effective = pipelineEffectiveSteps(status);
  let primaryRendered = false;
  let stepsHtml = '';
  for (const def of PIPELINE_STEPS) {
    const id = def.id;
    const info = effective[id] && typeof effective[id] === 'object' ? effective[id] : {};
    const disk = status.steps && status.steps[id] && typeof status.steps[id] === 'object' ? status.steps[id] : {};
    const rawStatus = pipelineStepStatus(status, id);
    const stRunning = rawStatus === 'running' || Boolean(running && batch && batch.kind === id && batch.status === 'running');
    const failed = rawStatus === 'failed' || rawStatus === 'interrupted';
    const displayStatus = stRunning ? 'running' : (failed ? 'failed' : rawStatus);
    const isCurrent = next === id;
    const stepActionError = actionError && actionError.step === id ? String(actionError.message) : '';
    const expanded = Boolean(isCurrent || stRunning || failed || rawStatus === 'skipped' || stepActionError);
    let summaryText = '';
    if (stRunning) summaryText = pipelineRunningText(status, id);
    else if (failed) summaryText = '失败';
    else if (rawStatus === 'skipped') summaryText = '已跳过';
    else if (rawStatus === 'done') {
      const doneSummary = (typeof info.summary === 'string' && info.summary) || (typeof disk.summary === 'string' && disk.summary) || '';
      const doneAt = info.at || disk.at || '';
      summaryText = '完成' + (doneSummary ? ' · ' + doneSummary : (doneAt ? ' · ' + pipelineFormatClock(doneAt) : ''));
    } else if (id === 'write' && remaining > 0) summaryText = remaining + ' 项待写';
    else summaryText = '未开始';
    const parts = [];
    if (stRunning) parts.push('<div class="pl-running" data-running-line="' + id + '">' + escapeHtml(pipelineRunningText(status, id)) + '</div>');
    if (id === 'write' && rawStatus !== 'skipped' && !failed) {
      const barTotal = writeDone + remaining;
      const pct = barTotal > 0 ? Math.max(0, Math.min(100, Math.round(writeDone * 100 / barTotal))) : 0;
      parts.push('<div class="pl-progress" data-pipeline-progress="write">'
        + '<div class="pl-progress-label"><span>已写 ' + writeDone + ' / 待写 ' + remaining + '</span><span class="note">进度 ' + pct + '%</span></div>'
        + '<div class="pl-bar" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="' + pct + '"><i style="width:' + pct + '%"></i></div>'
        + '<div class="pl-budget"><span>本批调用 ' + writeCalls + ' / ' + (maxCalls !== null ? maxCalls : '—') + '</span>'
        + '<span>今天 ' + todayCalls + ' / ' + (dailyCap !== null && dailyCap > 0 ? dailyCap : '不限') + '</span></div>'
        + '</div>');
    }
    if (failed || stepActionError) {
      const rawStepError = (typeof info.error === 'string' && info.error) || (typeof disk.error === 'string' && disk.error) || (failed ? '这一步失败了（服务端没有给出原因）' : '');
      // 引擎在 steps.<step>.error 里可能写入停止原因机器码（如 batch-calls）：已知键翻成人话，未知串原样保留。
      const stepError = rawStepError ? pipelineStopReasonText(rawStepError) : '';
      let shownError = stepError || stepActionError;
      if (stepError && stepActionError && stepActionError !== stepError) shownError = stepError + '；' + stepActionError;
      parts.push('<div class="pl-error" data-step-error="' + id + '" role="alert">' + escapeHtml(shownError) + '</div>');
      if (failed) parts.push('<div class="row pl-actions">' + pipelineButtonHtml('重试', 'retry', id, pending) + pipelineButtonHtml('跳过这步', 'skip', id, pending) + '</div>');
    }
    if (rawStatus === 'skipped') {
      parts.push('<div class="pl-skipped" data-step-skipped="' + id + '"><span>已跳过</span>' + pipelineButtonHtml('重跑这步', 'rerun', id, pending) + '</div>');
    }
    if (id === 'write' && !failed && rawStatus !== 'skipped') {
      // 主按钮只在写页步真正展开（进入 HTML 输出）时才算已渲染；未展开时交给卡片底部操作行。
      if (expanded) {
        parts.push('<div class="row pl-actions">'
          + pipelinePrimaryHtml(main, pending)
          + pipelineButtonHtml('停止', 'stop', null, pending || !running || stopRequested)
          + pipelineButtonHtml('跳过这步', 'skip', 'write', pending || running)
          + '</div>');
        primaryRendered = true;
      }
    } else if (!failed && rawStatus !== 'skipped') {
      if (running) parts.push('<div class="row pl-actions">' + pipelineButtonHtml('停止', 'stop', null, pending || stopRequested) + '</div>');
      else parts.push('<div class="row pl-actions">' + pipelineButtonHtml('跳过这步', 'skip', id, pending || stRunning) + '</div>');
    }
    stepsHtml += '<div class="pl-step' + (expanded ? ' open' : '') + (isCurrent ? ' cur' : '') + '" data-step="' + id + '" data-step-status="' + displayStatus + '"'
      + (isCurrent ? ' aria-current="step"' : '') + '>'
      + '<div class="pl-step-head">' + pipelineStepIcon(displayStatus) + '<span class="pl-step-name">' + escapeHtml(def.name) + '</span></div>'
      + '<div class="pl-step-sum" data-step-summary="' + id + '">' + escapeHtml(summaryText) + '</div>'
      + (expanded ? '<div class="pl-step-detail" data-step-detail="' + id + '">' + parts.join('') + '</div>' : '')
      + '</div>';
  }
  let resultHtml = '';
  const finishedBatch = resultBatch && resultBatch.status && resultBatch.status !== 'running' && (!resultBatch.kind || resultBatch.kind === 'write') ? resultBatch : null;
  if (finishedBatch && !running && (!batch || !batch.id || batch.id === finishedBatch.id)) {
    const bDone = pipelineNum(finishedBatch.done, 0);
    const bFailed = pipelineNum(finishedBatch.failed, 0);
    const bCalls = pipelineNum(finishedBatch.calls, 0);
    const writeInfo = effective.write && typeof effective.write === 'object' ? effective.write : {};
    let reason = '';
    if (bFailed > 0) reason = (typeof writeInfo.error === 'string' && writeInfo.error) || (typeof finishedBatch.error === 'string' && finishedBatch.error) || pipelineStopReasonText(finishedBatch.stopReason) || '写手调用失败';
    else if (finishedBatch.stopReason) reason = pipelineStopReasonText(finishedBatch.stopReason);
    // 与步骤卡片同口径：writeInfo.error 等原始字段若恰为已知停止原因键，翻成人话再展示。
    if (reason) reason = pipelineStopReasonText(reason);
    const resultText = '本批成功 ' + bDone + '、失败 ' + bFailed + (reason ? '（原因：' + reason + '）' : '') + '、用 ' + bCalls + ' 次调用，剩余 ' + remaining + ' 页';
    resultHtml = '<div class="pl-result" data-pipeline-batch-result role="status"><div class="pl-result-title">本批结果</div>'
      + '<div class="pl-result-text">' + escapeHtml(resultText) + '</div>'
      + '<div class="row pl-actions">'
      + '<button type="button" class="btn primary" data-pipeline-action="again"' + (pending || running || remaining <= 0 ? ' disabled' : '') + '>再写一批</button>'
      + '<button type="button" class="btn" data-pipeline-action="result-stop"' + (pending ? ' disabled' : '') + '>停止</button>'
      + '</div></div>';
  }
  const cardActions = primaryRendered ? '' : '<div class="row pl-actions pl-card-actions">' + pipelinePrimaryHtml(main, pending) + '</div>';
  const pollErrorHtml = pollError ? '<p class="pl-error" data-pipeline-poll-error role="status">读取流水线状态失败：' + escapeHtml(pollError) + '</p>' : '';
  return '<div class="card pl-card" data-pipeline-card>' + head + pollErrorHtml
    + '<div class="pl-steps" data-pipeline-steps>' + stepsHtml + '</div>'
    + resultHtml + cardActions
    + '<p class="note pl-foot">每批写完自动停下；闲时自动写，峰时手动需确认。</p>'
    + '</div>';
}

// 生成时段（设计 2026-12-15 §2.1 / §2.6）：设置页「生成时段」区的默认值与纯渲染。
// 默认值与 lib/schedule.js 同口径（浏览器壳不 import Node 模块，这里留一份只读默认）。
export const PIPELINE_TIMEZONE = 'Asia/Shanghai';
export const PIPELINE_TIMEZONE_LABEL = '北京时间（Asia/Shanghai）';
export const PIPELINE_DEFAULT_BATCH = Object.freeze({ pages: 5, maxCalls: 12, consecutiveFailures: 2, dailyCap: 60 });
export const PIPELINE_DEFAULT_PEAK_DSH = Object.freeze([
  Object.freeze({ days: Object.freeze([1, 2, 3, 4, 5]), start: '09:00', end: '12:00' }),
  Object.freeze({ days: Object.freeze([1, 2, 3, 4, 5]), start: '14:00', end: '18:00' }),
]);
export const PIPELINE_WEEKDAYS = Object.freeze([
  Object.freeze({ day: 1, label: '周一' }),
  Object.freeze({ day: 2, label: '周二' }),
  Object.freeze({ day: 3, label: '周三' }),
  Object.freeze({ day: 4, label: '周四' }),
  Object.freeze({ day: 5, label: '周五' }),
  Object.freeze({ day: 6, label: '周六' }),
  Object.freeze({ day: 7, label: '周日' }),
]);
const PIPELINE_HOLIDAY_SPECS = [
  [2026, 1, 1, 3], [2026, 2, 15, 23], [2026, 4, 4, 6], [2026, 5, 1, 5],
  [2026, 6, 19, 21], [2026, 9, 25, 27], [2026, 10, 1, 7],
  [2027, 1, 1, 3], [2027, 2, 5, 13], [2027, 4, 3, 5], [2027, 5, 1, 5],
  [2027, 6, 9, 9], [2027, 9, 15, 15], [2027, 10, 1, 7],
];
export const PIPELINE_DEFAULT_HOLIDAYS = Object.freeze(PIPELINE_HOLIDAY_SPECS.flatMap(function (spec) {
  const out = [];
  const year = spec[0];
  const month = String(spec[1]).padStart(2, '0');
  for (let day = spec[2]; day <= spec[3]; day += 1) out.push(year + '-' + month + '-' + String(day).padStart(2, '0'));
  return out;
}));

export function pipelineDefaultSchedule() {
  return {
    version: 1,
    writers: {
      dsh: { peak: PIPELINE_DEFAULT_PEAK_DSH.map(seg => ({ days: [...seg.days], start: seg.start, end: seg.end })), timezone: PIPELINE_TIMEZONE },
      mcode: { peak: [], timezone: PIPELINE_TIMEZONE },
    },
    holidays: [...PIPELINE_DEFAULT_HOLIDAYS],
    batch: { ...PIPELINE_DEFAULT_BATCH },
  };
}

export function normalizeScheduleConfig(input) {
  const base = pipelineDefaultSchedule();
  if (!input || typeof input !== 'object' || Array.isArray(input)) return base;
  const rawWriters = input.writers && typeof input.writers === 'object' && !Array.isArray(input.writers) ? input.writers : {};
  for (const name of ['dsh', 'mcode']) {
    const raw = rawWriters[name];
    if (!raw || typeof raw !== 'object') continue;
    if (Array.isArray(raw.peak)) {
      base.writers[name].peak = raw.peak.filter(seg => seg && typeof seg === 'object').map(seg => ({
        days: Array.isArray(seg.days) ? [...new Set(seg.days.filter(d => Number.isInteger(d) && d >= 1 && d <= 7))].sort((a, b) => a - b) : [],
        start: typeof seg.start === 'string' ? seg.start : String(seg.start ?? ''),
        end: typeof seg.end === 'string' ? seg.end : String(seg.end ?? ''),
      }));
    }
    base.writers[name].timezone = PIPELINE_TIMEZONE;
  }
  if (Array.isArray(input.holidays)) base.holidays = input.holidays.filter(h => typeof h === 'string');
  if (input.batch && typeof input.batch === 'object' && !Array.isArray(input.batch)) {
    for (const key of ['pages', 'maxCalls', 'consecutiveFailures', 'dailyCap']) {
      if (typeof input.batch[key] === 'number' && Number.isFinite(input.batch[key])) base.batch[key] = input.batch[key];
    }
  }
  return base;
}

export function cloneScheduleConfig(input) {
  return normalizeScheduleConfig(input);
}

// 「恢复 DeepSeek 官方模板」（仅 dsh 写手区块）：只把 dsh 的峰段与时区改回内置默认；
// 不动 mcode、批次参数，也不动全局节假日表（节假日归「恢复默认」按钮管）。
export function scheduleDshTemplate(input) {
  const next = input && typeof input === 'object' && !Array.isArray(input)
    ? JSON.parse(JSON.stringify(input))
    : pipelineDefaultSchedule();
  if (!next.writers || typeof next.writers !== 'object') next.writers = {};
  if (!next.writers.mcode || typeof next.writers.mcode !== 'object') next.writers.mcode = { peak: [], timezone: PIPELINE_TIMEZONE };
  if (!Array.isArray(next.writers.mcode.peak)) next.writers.mcode.peak = [];
  if (!next.batch || typeof next.batch !== 'object') next.batch = { ...PIPELINE_DEFAULT_BATCH };
  next.version = 1;
  if (!next.writers.dsh || typeof next.writers.dsh !== 'object') next.writers.dsh = {};
  next.writers.dsh.peak = PIPELINE_DEFAULT_PEAK_DSH.map(seg => ({ days: [...seg.days], start: seg.start, end: seg.end }));
  next.writers.dsh.timezone = PIPELINE_TIMEZONE;
  return next;
}

export function renderScheduleBody(config, opts = {}) {
  const options = opts && typeof opts === 'object' ? opts : {};
  const cfg = normalizeScheduleConfig(config);
  const writer = options.writer === 'mcode' ? 'mcode' : 'dsh';
  const wcfg = cfg.writers[writer];
  let message = null;
  if (options.message && typeof options.message === 'object') {
    message = { text: String(options.message.text ?? ''), isError: Boolean(options.message.isError) };
  } else if (typeof options.message === 'string' && options.message) {
    message = { text: options.message, isError: false };
  }
  const loadError = options.error ? String(options.error) : '';
  const writerButtons = ['dsh', 'mcode'].map(name => '<button type="button" data-schedule-writer="' + name + '"'
    + (name === writer ? ' class="on"' : '') + '>' + escapeHtml(name) + '</button>').join('');
  const peakRows = wcfg.peak.length
    ? wcfg.peak.map((seg, i) => {
      const days = Array.isArray(seg.days) ? seg.days : [];
      const dayBoxes = PIPELINE_WEEKDAYS.map(d => '<label class="sched-day"><input type="checkbox" data-schedule-day value="' + d.day + '"'
        + (days.includes(d.day) ? ' checked' : '') + '><span>' + escapeHtml(d.label) + '</span></label>').join('');
      return '<tr data-schedule-peak-row="' + i + '"><td><div class="sched-days">' + dayBoxes + '</div></td>'
        + '<td><input type="time" class="input sched-time" data-schedule-start value="' + escapeHtml(seg.start ?? '') + '" aria-label="开始时间"></td>'
        + '<td><input type="time" class="input sched-time" data-schedule-end value="' + escapeHtml(seg.end ?? '') + '" aria-label="结束时间"></td>'
        + '<td><button type="button" class="btn pl-btn" data-schedule-peak-del="' + i + '">删除</button></td></tr>';
    }).join('')
    : '<tr data-schedule-peak-empty><td colspan="4" class="note">这个写手还没有峰时段（全天闲时）。</td></tr>';
  const holidayRows = cfg.holidays.length
    ? cfg.holidays.map((date, i) => '<tr data-schedule-holiday-row data-date="' + escapeHtml(date) + '"><td class="sched-date">' + escapeHtml(date) + '</td>'
      + '<td><button type="button" class="btn pl-btn" data-schedule-holiday-del="' + i + '">删除</button></td></tr>').join('')
    : '<tr data-schedule-holiday-empty><td colspan="2" class="note">节假日表为空。</td></tr>';
  const batchFields = [
    ['pages', '每批页数', 1],
    ['maxCalls', '每批调用上限', 1],
    ['consecutiveFailures', '连续失败停批', 1],
    ['dailyCap', '每日调用上限（0 = 不限）', 0],
  ].map(item => '<label class="sched-field"><span>' + escapeHtml(item[1]) + '</span>'
    + '<input type="number" class="input sched-num" min="' + item[2] + '" step="1" data-schedule-batch="' + item[0] + '" value="' + escapeHtml(cfg.batch[item[0]]) + '"></label>').join('');
  const templateButton = writer === 'dsh'
    ? '<button type="button" class="btn" data-schedule-template>恢复 DeepSeek 官方模板</button>'
    : '';
  // 节假日联网更新（2026-12-16）：元数据来自 GET /api/pipeline/holidays（options.holidayFeed）。
  const feedMeta = options.holidayFeed && typeof options.holidayFeed === 'object' ? options.holidayFeed : null;
  const feedAt = feedMeta && typeof feedMeta.lastSuccessAt === 'string' ? feedMeta.lastSuccessAt : '';
  let feedLabel;
  if (feedAt) {
    const d = new Date(feedAt);
    const when = Number.isNaN(d.getTime()) ? feedAt : d.toLocaleString('zh-CN', { hour12: false, timeZone: 'Asia/Shanghai' });
    const yrs = Array.isArray(feedMeta.years) && feedMeta.years.length ? ' · 已抓 ' + feedMeta.years.join('、') + ' 年' : '';
    feedLabel = '上次联网更新：' + when + '（来源 holiday-cn' + yrs + (typeof feedMeta.holidayCount === 'number' ? ' · 表内共 ' + feedMeta.holidayCount + ' 天' : '') + '）';
  } else {
    feedLabel = '尚未联网更新过（当前用内置默认表 2026/2027；可点右侧按钮从 holiday-cn 拉取官方放假日期）';
  }
  return '<div class="sched-wrap" data-schedule-form>'
    + (loadError ? '<p class="note" data-schedule-error style="color:var(--bad);margin:0">读取生成时段配置失败：' + escapeHtml(loadError) + '（下面显示默认值）。</p>' : '')
    + '<div class="sched-block"><div class="sched-head"><div class="seg" data-schedule-writers>' + writerButtons + '</div>'
    + '<span class="sched-tz" data-schedule-timezone>时区：' + escapeHtml(PIPELINE_TIMEZONE_LABEL) + '</span></div>'
    + '<div class="hint">每种写手各自一套峰段；时区固定为' + escapeHtml(PIPELINE_TIMEZONE_LABEL) + '，周末与下面列出的节假日全天按闲时算。</div></div>'
    + '<div class="sched-block"><h3>峰时段（' + escapeHtml(writer) + '）</h3>'
    + '<div class="sched-table-wrap"><table class="sched-table"><thead><tr><th>星期（可多选）</th><th>开始</th><th>结束</th><th>操作</th></tr></thead>'
    + '<tbody>' + peakRows + '</tbody></table></div>'
    + '<div class="row"><button type="button" class="btn" data-schedule-add-peak>添加时段</button>'
    + templateButton + '</div></div>'
    + '<div class="sched-block"><h3>法定节假日</h3>'
    + '<p class="note" data-schedule-holiday-meta style="margin:0 0 6px">' + escapeHtml(feedLabel) + '</p>'
    + '<div class="row" style="margin-bottom:6px"><button type="button" class="btn" data-schedule-holiday-refresh>联网更新节假日</button>'
    + '<span class="note">从免费开源数据源 holiday-cn（每日抓取国务院公告）拉取当年 + 次年，抓到的年份会用官方放假日期替换（其它年份与手工添加的其它年份保留）；失败保留现有表。</span></div>'
    + '<div class="sched-table-wrap"><table class="sched-table"><thead><tr><th>日期（YYYY-MM-DD）</th><th>操作</th></tr></thead>'
    + '<tbody>' + holidayRows + '</tbody></table></div>'
    + '<div class="sched-add"><input class="input" data-schedule-holiday-input placeholder="添加日期（YYYY-MM-DD）" aria-label="添加日期">'
    + '<button type="button" class="btn" data-schedule-holiday-add>添加日期</button></div></div>'
    + '<div class="sched-block"><h3>批次设置</h3><div class="sched-nums">' + batchFields + '</div>'
    + '<div class="hint">每批页数、每批调用上限与连续失败停批都是硬上限（手动确认也不越过调用上限）；每日调用上限填 0 表示不限。</div></div>'
    + '<div class="row"><button type="button" class="btn primary" data-schedule-save>保存</button>'
    + '<button type="button" class="btn" data-schedule-reset>恢复默认</button>'
    + '<span class="note sched-hint">「恢复默认」把全部写手、节假日与批次参数改回初始值；改完点「保存」才写入磁盘。</span></div>'
    + '<p class="note" data-schedule-msg role="status" style="margin:0;color:' + (message && message.isError ? 'var(--bad)' : 'var(--muted)') + '">' + escapeHtml(message ? message.text : '') + '</p>'
    + '</div>';
}

export function renderScheduleSection(config, opts = {}) {
  return '<section class="sec" id="schedule-section" data-schedule-section><div class="sec-h"><span class="sec-n">03</span><h2>生成时段</h2>'
    + '<span class="src prog">程序判定</span></div>'
    + '<div id="schedule-body">' + renderScheduleBody(config, opts) + '</div></section>';
}

// ---------------------------------------------------------------------------
// 设置页（规格 §11）：写手 / 模型 / 思考强度 / 额外规则 / 测试连接 / 档位 / 预算 / 花钱表。
// 数据源 GET /api/config；保存走 PUT /api/config（只写 .lore/.state/sync.json）。
// ---------------------------------------------------------------------------
export const WRITER_NAMES = Object.freeze(['mcode', 'dsh', 'claude', 'codex', 'opencode']);
export const ENABLED_WRITERS = Object.freeze(['mcode', 'dsh']);
export const SYNC_MODES = Object.freeze([
  { id: 'manual', label: '手动', desc: 'commit 不触发任何后台动作' },
  { id: 'notify', label: '提醒', desc: 'commit 后自动机械刷新，prose 重写排队提醒' },
  { id: 'auto', label: '全自动', desc: 'commit 静默期后自动重写 stale 页（后台只读 LLM）' },
]);
export const AI_COST_ROWS = Object.freeze([
  ['某个模块的代码改了', '只重写那一页的四个段落', '花'],
  ['地图变了（层、上下游、路线）', '只重算那一页的「位置」段', '不花'],
  ['术语表里某个词改了', '只更新那一页的「本页用到的词」', '不花'],
  ['检查没过 / 你点名要改', '带着原因重写那一页', '花'],
]);

// 设置页下拉（计划 §7.26-4）：模型选项来自 GET /api/writer/options（本机 mcode），
// effort 是静态五档；末尾恒有「自定义…」（选中后由壳显示输入框，仍可手填）。
// 端点不可用（models 为空 / 没给）→ 两个字段都回退文本框，与改动前逐字一致（降级不报错）。
export const WRITER_EFFORT_VALUES = Object.freeze(['off', 'low', 'medium', 'high', 'max']);
export const CUSTOM_OPTION_VALUE = '__custom__';

// 选项归一：只认非空的 value；当前值不在列表里就补一项（绝不悄悄丢掉已保存的值）。
function configSelectOptions(options, current) {
  const list = [];
  const seen = new Set();
  for (const option of Array.isArray(options) ? options : []) {
    if (!option || typeof option !== 'object') continue;
    const value = typeof option.value === 'string' ? option.value.trim() : '';
    if (!value || seen.has(value)) continue;
    seen.add(value);
    const label = typeof option.label === 'string' && option.label.trim() ? option.label.trim() : value;
    list.push({ value, label });
  }
  if (current && !seen.has(current)) list.push({ value: current, label: current + '（当前已保存）' });
  return list;
}

// 一个字段：options 为 null → 文本框（旧行为）；否则 <select> + 隐藏的自定义输入框。
function renderConfigField(key, current, options, hint, placeholder) {
  if (!options) {
    return '<input class="input" data-config="' + key + '" value="' + escapeHtml(current ?? '')
      + '" placeholder="' + escapeHtml(placeholder) + '">'
      + '<div class="hint">' + hint + '</div>';
  }
  const list = configSelectOptions(options, current);
  // 当前没设值（空 =「用默认」）：补一个空值选项并让它被选中，否则浏览器会默认选中第一项，
  // 用户什么都没改、一点保存就把「不指定模型」静默变成第一个模型。空值仍落成 null（validateConfigPatch）。
  if (!current) list.unshift({ value: '', label: '（默认：不指定）' });
  const opts = list.map(o => '<option value="' + escapeHtml(o.value) + '"'
    + (o.value === current ? ' selected' : '') + '>' + escapeHtml(o.label) + '</option>').join('');
  return '<select class="select" data-config="' + key + '">' + opts
    + '<option value="' + CUSTOM_OPTION_VALUE + '">自定义…</option></select>'
    + '<input class="input" data-config-custom="' + key + '" value="" placeholder="' + escapeHtml(placeholder)
    + '" style="display:none">'
    + '<div class="hint">' + hint + '</div>';
}

// 探测失败的原因分档（计划 §7.35-C）：设置页在**写手选项旁**直接说「哪一行不可用、为什么」——
// 不让人对着一句「写手不可用」猜该装 dsh、重新登录 mcode，还是等超时缓解。
// 数据源＝GET /api/backend/probe 的 reasons（{ name: { kind, message } }，lib/backend.js 分档）；
// 拿不到原因时如实说「没有给出原因」，绝不退回笼统的「写手不可用」。
export const PROBE_REASON_KINDS = Object.freeze(['bin-missing', 'timeout', 'other']);

export function probeReasonEntries(probeResult) {
  const reasons = probeResult && typeof probeResult.reasons === 'object' && probeResult.reasons ? probeResult.reasons : {};
  return Object.keys(reasons)
    .filter(name => reasons[name] && typeof reasons[name] === 'object')
    .sort((a, b) => a.localeCompare(b))
    .map(name => {
      const reason = reasons[name];
      const message = typeof reason.message === 'string' && reason.message.trim() ? reason.message.trim() : '';
      const kind = typeof reason.kind === 'string' && reason.kind.trim() ? reason.kind.trim() : null;
      return { name, kind, message: message || ('没有给出原因（' + (kind ?? '未记录') + '）') };
    });
}

// 写手「怎么可用」的人话（计划 §7.36 / t-76）：dsh 走插件桥时**必须**说出来——
// 「可用（经 DSH 插件桥）」比一个光秃秃的名字更能解释「本机没有 dsh 命令为什么还能写页」。
// 数据源＝GET /api/backend/probe 的 via（{ name: 'plugin-bridge' }）；没有 via 就是普通可用。
export const WRITER_VIA_PLUGIN_BRIDGE = 'plugin-bridge';

export function writerAvailabilityLabel(name, probeResult) {
  const via = probeResult && typeof probeResult.via === 'object' && probeResult.via ? probeResult.via : {};
  return via[name] === WRITER_VIA_PLUGIN_BRIDGE ? '可用（经 DSH 插件桥）' : '可用';
}

// 测试通过的一句话：逐个点名可用写手，走桥的带上「（经 DSH 插件桥）」。
export function writerAvailabilityText(probeResult) {
  const available = Array.isArray(probeResult?.available)
    ? probeResult.available.filter(name => typeof name === 'string' && name !== '')
    : [];
  if (!available.length) return '无可用写手';
  return available.map(name => name + '：' + writerAvailabilityLabel(name, probeResult)).join(' / ');
}

// 探测失败的一句话：逐个点名不可用的写手与原因（bin-missing / timeout / other 原文）。
export function probeFailureText(probeResult) {
  if (!probeResult) return '写手不可用';
  const entries = probeReasonEntries(probeResult);
  if (entries.length) return entries.map(entry => entry.name + '：' + entry.message).join('；');
  if (typeof probeResult.error === 'string' && probeResult.error.trim()) return probeResult.error.trim();
  return '写手不可用（探测没有给出原因，跑 lore doctor 看细节）';
}

export function normalizeConfig(config = null) {
  const raw = config && typeof config === 'object' ? config : {};
  const writer = ENABLED_WRITERS.includes(raw.writer) ? raw.writer : ENABLED_WRITERS[0];
  const text = value => (typeof value === 'string' && value.trim() ? value.trim() : null);
  return {
    writer,
    model: text(raw.model),
    effort: text(raw.effort),
    rules: text(raw.rules),
    mode: ['manual', 'notify', 'auto'].includes(raw.mode) ? raw.mode : 'notify',
    budget: {
      configured: raw.budget?.configured === true,
      budget: Number.isFinite(raw.budget?.budget) ? raw.budget.budget : null,
      dimension: typeof raw.budget?.dimension === 'string' ? raw.budget.dimension : 'calls',
    },
    writers: WRITER_NAMES.map(name => ({ name, enabled: ENABLED_WRITERS.includes(name), selected: name === writer })),
  };
}

// 表单值 → PUT body。校验失败返回 errors（绝不静默丢字段）。
export function validateConfigPatch(patch = {}) {
  const errors = [];
  const value = {};
  const allowed = new Set(['writer', 'model', 'effort', 'rules', 'mode']);
  for (const key of Object.keys(patch ?? {})) if (!allowed.has(key)) errors.push('不支持字段 "' + key + '"');
  if ('writer' in patch) {
    if (!ENABLED_WRITERS.includes(patch.writer)) errors.push('写手 "' + String(patch.writer) + '" 未启用（只支持 mcode / dsh）');
    else value.writer = patch.writer;
  }
  for (const key of ['model', 'effort', 'rules']) {
    if (!(key in patch)) continue;
    const raw = patch[key];
    if (raw === null || raw === '') { value[key] = null; continue; }
    if (typeof raw !== 'string') { errors.push(key + ' 必须是字符串'); continue; }
    const trimmed = raw.trim();
    const max = key === 'rules' ? 4000 : key === 'model' ? 200 : 40;
    if (countChars(trimmed) > max) errors.push(key + ' 太长（上限 ' + max + ' 字）');
    else value[key] = trimmed === '' ? null : trimmed;
  }
  if ('mode' in patch) {
    if (!['manual', 'notify', 'auto'].includes(patch.mode)) errors.push('档位只能是 manual / notify / auto');
    else value.mode = patch.mode;
  }
  return { ok: errors.length === 0, errors, value };
}

export function renderConfigView(config = null, { stateFile = '.lore/.state/sync.json', probeResult = null, writerOptions = null, writerPick = null, modePick = null, schedule = null, scheduleWriter = null, scheduleMsg = null, scheduleError = null, scheduleHolidayFeed = null } = {}) {
  const cfg = normalizeConfig(config);
  // 选中态 = **未保存的选择** || 已保存值（计划 §7.37-1）。以前只认 CONFIG（磁盘值），点「测试连接」
  // 触发重渲染就把用户刚点的 dsh / auto 打回 mcode / notify（浏览器实测三缺陷之一）。
  // pick 非法 / 未启用时**不生效**（绝不因为内存里有个坏值就把写手换成没启用的），退回落盘的选中态。
  const selectedWriter = ENABLED_WRITERS.includes(writerPick) ? writerPick : cfg.writer;
  const selectedMode = SYNC_MODES.some(m => m.id === modePick) ? modePick : cfg.mode;
  // 下拉数据（计划 §7.26-4）：只有拿到**非空 models** 才换成 <select>；否则两个字段都是文本框。
  // 来源③（计划 §7.37-4，server.js 合并进来的宿主 llm 清单）在条目上用 host:true 标记：
  // 选中 dsh 时**优先展示**并标注「宿主」——dsh 经 DSH 插件桥写页，模型就是宿主那些 provider/model；
  // 其它写手看不到宿主项（mcode 的下拉不该混进 DSH 宿主的 provider），于是退回现有两源。
  const listedModels = writerOptions && Array.isArray(writerOptions.models) && writerOptions.models.length
    ? writerOptions.models.map(m => ({ value: m && m.value, label: m && m.label, host: Boolean(m && m.host) })) : null;
  const hostModels = listedModels ? listedModels.filter(m => m.host && typeof m.value === 'string' && m.value) : [];
  const showHostModels = selectedWriter === 'dsh' && hostModels.length > 0;
  const visibleModels = listedModels
    ? (showHostModels ? hostModels.concat(listedModels.filter(m => !m.host)) : listedModels.filter(m => !m.host))
    : null;
  const modelOptions = visibleModels && visibleModels.length
    ? visibleModels.map(m => ({
      value: m.value,
      label: showHostModels && m.host && typeof m.label === 'string' ? m.label + '（宿主）' : m.label,
    })) : null;
  const effortValues = writerOptions && Array.isArray(writerOptions.efforts) && writerOptions.efforts.length
    ? writerOptions.efforts : WRITER_EFFORT_VALUES;
  const effortOptions = modelOptions ? effortValues.map(v => ({ value: v, label: v })) : null;
  // 模型对 dsh **不再禁用**（计划 §7.36-4）：桥接受 provider/model，候选同上（mcode + minimax 两源）。
  const modelHint = modelOptions
    ? 'mcode / dsh 都支持；下拉选项来自本机 mcode 与 minimax'
      + (showHostModels ? '，以及 DSH 宿主的模型清单（标「宿主」的项来自宿主 llm 服务）' : '')
      + '，没有你要的选「自定义…」。dsh 经 DSH 插件桥写页，模型填 provider/model（留空 = 用宿主默认模型）。'
    : 'mcode / dsh 都支持；dsh 经 DSH 插件桥写页，模型填 provider/model（留空 = 用宿主默认模型）。';
  const effortHint = effortOptions
    ? '下拉是常用五档；mcode 的 --effort 本身是自由值，没有你要的选「自定义…」。填了不合法会在开跑前直接报错，不会悄悄降级。'
    : '留空 = 用模型默认。填了不合法会在开跑前直接报错，不会悄悄降级。';
  const writerButtons = cfg.writers.map(w => '<button data-writer="' + w.name + '"'
    + (w.name === selectedWriter ? ' class="on"' : '') + (w.enabled ? '' : ' class="off" disabled')
    + '>' + escapeHtml(w.name) + (w.enabled ? '' : '（未启用）') + '</button>').join('');
  const modes = SYNC_MODES.map(m => '<button data-mode="' + m.id + '"' + (m.id === selectedMode ? ' class="on"' : '') + '>'
    + escapeHtml(m.label) + '</button>').join('');
  const costRows = AI_COST_ROWS.map(row => '<tr><td class="k">' + escapeHtml(row[0]) + '</td><td>'
    + escapeHtml(row[1]) + '</td><td><span class="src ' + (row[2] === '花' ? 'ai' : 'prog') + '">'
    + escapeHtml(row[2]) + '</span></td></tr>').join('');
  const budgetText = cfg.budget.configured
    ? '已配置：每版本上限 ' + cfg.budget.budget + '（' + cfg.budget.dimension + '）；超限时 auto 档停止。'
    : '未配置预算：不阻断。预算存在 .lore/.state/budget.json（lore 只读它，不在这里改）。';
  const probeText = probeResult
    ? (probeResult.ok
      ? '测试通过：' + writerAvailabilityText(probeResult) + ' · ' + (probeResult.elapsedMs ?? '?') + ' ms'
      : '测试失败：' + probeFailureText(probeResult))
    : '还没测试过。测试只探活，不写任何配置。';
  // 每个不可用的写手一条原因（排在写手选项下面，紧挨着按钮组）——dsh 找不到命令时，
  // 这里会写「本机 PATH 里找不到 dsh 命令…」，而不是让人对着「写手不可用」猜。
  const writerReasons = probeReasonEntries(probeResult)
    .map(entry => '<div class="hint" data-writer-reason="' + escapeHtml(entry.name) + '">'
      + '原因：' + escapeHtml(entry.message) + '</div>').join('');
  return '<p class="eyebrow">设置 · 谁来写页面</p><h1>谁来写页面</h1>'
    + '<p class="lede">每页只有四小段由 AI 写：一句话、类比、300 字大白话、坑清单。其余全是程序算的。这里选让哪个程序来写。</p>'
    + '<div class="form" data-config-form>'
    + '<div class="field"><label>写手</label><div class="seg">' + writerButtons + '</div>'
    + writerReasons
    + '<div class="hint">后三个先留着不启用——它们按同一套接口写，哪天要开只是点一下。</div></div>'
    + '<div class="field"><label>模型</label>'
    + renderConfigField('model', cfg.model ?? '', modelOptions, modelHint, '例如 minimax-cn/MiniMax-M4') + '</div>'
    + '<div class="field"><label>思考强度</label>'
    + renderConfigField('effort', cfg.effort ?? '', effortOptions, effortHint, 'high') + '</div>'
    + '<div class="field"><label>额外规则（可选）</label><textarea class="input" rows="3" data-config="rules" placeholder="例：所有页面里的例子都用中文变量名…">'
    + escapeHtml(cfg.rules ?? '') + '</textarea><div class="hint">会附在每次写页的要求后面。</div></div>'
    + '<div class="row"><button class="btn primary" data-config-save>保存</button>'
    + '<button class="btn" data-backend-probe>测试连接</button>'
    + '<span class="note" data-probe-msg>' + escapeHtml(probeText) + '</span></div>'
    + '<div class="hint">这些设置只存在这台电脑上（<code>' + escapeHtml(stateFile) + '</code>），不会跟着仓库提交去影响别人。'
    + '仓库里只共享结构：哪些目录算一个模块、层怎么分、检查阈值。</div>'
    + '</div>'
    + '<section class="sec" id="when"><div class="sec-h"><span class="sec-n">01</span><h2>什么时候花 AI 的钱</h2>'
    + '<span class="src prog">程序判定</span></div><div class="tw"><table>'
    + '<thead><tr><th style="width:30%">情况</th><th>会做什么</th><th style="width:120px">花不花 AI</th></tr></thead>'
    + '<tbody>' + costRows + '</tbody></table></div></section>'
    + '<section class="sec" id="tier"><div class="sec-h"><span class="sec-n">02</span><h2>档位与预算</h2>'
    + '<span class="src prog">程序判定</span></div>'
    + '<div class="field"><label>同步档位</label><div class="seg" data-mode-group>' + modes + '</div>'
    + '<div class="hint">' + SYNC_MODES.map(m => m.id + ' = ' + m.desc).join('；') + '</div></div>'
    + '<p class="note">' + escapeHtml(budgetText) + '</p></section>'
    + renderScheduleSection(schedule, { writer: scheduleWriter, message: scheduleMsg, error: scheduleError, holidayFeed: scheduleHolidayFeed });
}

// 设置页右栏 / 说明卡（设计稿 config.html 的三张卡）。
export function renderConfigRail() {
  return '<section class="card"><h3>连不上会怎样</h3><p class="note" style="margin:0">'
    + '会明确报错并停下，绝不悄悄换一个写手、也绝不假装成功。选中的写手不可用时，体检里会有一条红色提示。</p></section>'
    + '<section class="card"><h3>账号密码在哪</h3><p class="note" style="margin:0">'
    + 'lore 不碰、不存你的账号和密钥。mcode 用 <code>mcode login</code> 自己管；dsh 用它自己的登录。</p></section>'
    + '<section class="card"><h3>为什么只能选一个</h3><p class="note" style="margin:0">'
    + '同时让两个写手写同一页会打架，而且没人知道哪一版是对的。要换就换，不搞自动接力。</p></section>';
}

// ---------------------------------------------------------------------------
// 顶部搜索（复用 manifest 检索，不新建全文索引）+ 跨仓索引（portal 形态）
// ---------------------------------------------------------------------------
export function searchManifestPages(manifest, term, limit = 8) {
  const needle = String(term ?? '').trim().toLowerCase();
  if (!needle) return [];
  const hits = [];
  for (const axis of manifest?.axes ?? []) {
    if (axis.id === 'INDEX') continue;
    for (const page of axis.pages ?? []) {
      const hay = [page.title, page.summary, page.id, page.module, page.path].filter(Boolean).join(' ').toLowerCase();
      if (!hay.includes(needle)) continue;
      hits.push({ key: axis.id + '/' + page.id, title: page.title || page.id, summary: page.summary || '', path: page.path || '' });
    }
  }
  return hits.slice(0, limit);
}

export function searchGlossaryTerms(glossary, term, limit = 6) {
  const needle = String(term ?? '').trim().toLowerCase();
  if (!needle) return [];
  return (glossary?.terms ?? [])
    .filter(t => t && t.term && (String(t.term).toLowerCase().includes(needle) || String(t.plain ?? '').toLowerCase().includes(needle)))
    .slice(0, limit)
    .map(t => ({ term: t.term, plain: t.plain || '（术语表还没写人话）' }));
}

export function renderSearchResults({ pages = [], terms = [], cross = [], term = '' } = {}) {
  if (!String(term).trim()) return '';
  const rows = [];
  for (const hit of pages) {
    rows.push('<button class="hit" data-go="' + escapeHtml(hit.key) + '"><b>' + escapeHtml(hit.title) + '</b>'
      + '<span>' + escapeHtml(hit.key) + (hit.summary ? ' · ' + escapeHtml(hit.summary) : '') + '</span></button>');
  }
  for (const hit of terms) {
    rows.push('<button class="hit" data-term-jump="' + escapeHtml(hit.term) + '"><b>' + escapeHtml(hit.term) + '</b><span>术语 · ' + escapeHtml(hit.plain) + '</span></button>');
  }
  for (const hit of cross) {
    rows.push('<button class="hit" data-href="' + escapeHtml(hit.href) + '"><b>' + escapeHtml(hit.title) + '</b><span>其他仓库 · ' + escapeHtml(hit.repo) + '</span></button>');
  }
  if (!rows.length) return '<p class="note" style="padding:10px 14px;margin:0">没有命中。换个词，或先看术语表。</p>';
  return rows.join('');
}

// 跨 repo 搜索索引（portal 形态）：各 repo manifest 拍平成 {repo, key, title, search}。
// 保留该纯函数（旧壳的跨仓搜索行为不退化；新壳的搜索下拉复用同一索引）。
export function buildCrossRepoIndex(entries) {
  const out = [];
  for (const { repo, manifest } of entries ?? []) {
    for (const axis of manifest?.axes ?? []) {
      for (const page of axis.pages ?? []) {
        out.push({
          repo,
          key: axis.id + '/' + page.id,
          title: page.title ?? page.id,
          search: [page.title, page.summary, page.id].filter(Boolean).join(' ').toLowerCase(),
        });
      }
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// 页面内「问一句」（实施计划 §7.39 / 台账 t-79）
// 本地命中（GET /api/ask，零 AI、不花钱）→ 用户**显式**点一次「让写手回答」（POST /api/ask/ai，1 次调用）。
// 这里只有渲染与文案（纯函数）：不在这里发请求，也不在这里决定要不要调模型——「花不花钱」由人决定。
// ---------------------------------------------------------------------------
export const ASK_ENDPOINT = 'api/ask';
export const ASK_AI_ENDPOINT = 'api/ask/ai';
export const ASK_AI_BUTTON_LABEL = '让写手回答（会调用写手 1 次）';
export const ASK_AI_DISCLAIMER = 'AI 可能不准，请以命中页面为准';
export const ASK_EMPTY_HINT = '没有本地命中。换个词试试（命中都没有时，写手也不会凭空回答）。';

// 命中 → 壳的页面键（服务端给的 page = <axis>/<id>，与 FLAT 同键）。缺了就是空串（退化成原文链接）。
export function askHitKey(hit) {
  return hit && typeof hit.page === 'string' ? hit.page : '';
}

// 本地命中列表：每条可点跳页（data-ask-go = 页面键，由壳的委托点击处理器接住）。
// 空列表说明「这条问题在本地没命中」——必须给人下一步（换个词），不能留一块空白。
export function renderAskHits({ hits = [], term = '' } = {}) {
  const list = Array.isArray(hits) ? hits.filter(hit => hit && typeof hit === 'object') : [];
  const query = String(term ?? '').trim();
  if (!list.length) {
    return '<p class="note" data-ask-empty style="margin:0">' + escapeHtml(ASK_EMPTY_HINT)
      + (query ? '（查的是「' + escapeHtml(query) + '」）' : '') + '</p>';
  }
  return '<ul class="ask-hits" data-ask-results>' + list.map(hit => {
    const key = askHitKey(hit);
    const title = String(hit.title || hit.path || key || '（无标题）');
    const sub = [key || String(hit.path || ''), hit.section ? String(hit.section) : ''].filter(Boolean).join(' · ');
    return '<li class="ask-hit"><button type="button" class="ask-hit-btn" data-ask-go="' + escapeHtml(key) + '"'
      + (key ? '' : ' disabled') + ' title="' + (key ? '打开这一页' : '这一条没有页面键，只能看原文') + '">'
      + '<b>' + escapeHtml(title) + '</b>'
      + '<span>' + escapeHtml(sub) + '</span></button>'
      + (hit.snippet ? '<pre class="ask-snippet">' + escapeHtml(String(hit.snippet)) + '</pre>' : '')
      + '</li>';
  }).join('') + '</ul>';
}

// 写手失败 → 可操作的中文（不回显乱码、不说黑话）。reason 来自服务端（postWriterBridge 的既有映射）。
export function askAiFailureText({ reason = '', message = '' } = {}) {
  const detail = typeof message === 'string' && message.trim() ? message.trim() : '';
  const tail = detail ? '（' + detail + '）' : '';
  switch (String(reason || '')) {
    case 'no-bridge':
      return detail || '需要写手（插件桥或 CLI）：本机未配置，只能看本地命中。用 DSH 面板打开本页会自动注入写手桥；也可以在设置页配好写手再来。';
    case 'timeout':
      return '写手 2 分钟内没有回答（模型可能排满了）。本地命中照样能看；要再试就再点一次按钮（每次 1 次调用）。' + tail;
    case 'unreachable':
    case 'no-llm':
      return '写手服务连不上（插件桥不可达）。用 DSH 面板打开本页会注入写手桥；否则只能看本地命中。' + tail;
    case 'no-model':
      return '宿主没有可用的模型：去设置页选一个模型，再回来点一次。' + tail;
    case 'network':
      return '本地服务没有响应（静态 serve 没有写 API）。用 lore serve 或 DSH 面板打开本页。' + tail;
    case 'bridge-http':
    case 'bridge-bad-response':
    case 'bridge-rejected':
    case 'llm-error':
    case 'bad-request':
    case 'body-too-large':
      return '写手拒绝了这次请求' + (detail ? '：' + detail : '（没给出原因）') + '。本地命中照样能看。';
    default:
      return detail
        ? '写手没有答上来：' + detail + '。本地命中照样能看；要再试就再点一次按钮（每次 1 次调用）。'
        : '写手没有给出原因。本地命中照样能看；要再试就再点一次按钮（每次 1 次调用）。';
  }
}

// 写手回答区：答案 + 来源页链接 + 「AI 可能不准」那一行。
// 失败时给可操作文案（不是红叉一片）；成功但没有答案也如实说，并把命中页面推回前台。
export function renderAskAnswer({ ok = false, answer = '', reason = '', message = '', hits = [], usedHits = 0, wikiHref = '' } = {}) {
  const list = Array.isArray(hits) ? hits.filter(hit => hit && typeof hit === 'object') : [];
  const used = Number.isFinite(usedHits) && usedHits > 0 ? Math.min(Math.trunc(usedHits), list.length) : list.length;
  const sources = list.slice(0, used).map(hit => {
    const key = askHitKey(hit);
    const label = String(hit.title || hit.path || key || '（无标题）');
    const href = wikiHref && hit.path ? String(wikiHref) + String(hit.path) : '#';
    return '<a class="ask-src" data-ask-go="' + escapeHtml(key) + '" href="' + escapeHtml(href) + '">'
      + escapeHtml(label) + '</a>';
  });
  if (!ok) {
    return '<div class="ask-answer">'
      + '<div class="error-state"><b>写手没能回答</b><span>'
      + escapeHtml(askAiFailureText({ reason, message }))
      + '</span><span>上面这些本地命中仍然可以直接点开看。</span></div></div>';
  }
  const body = String(answer ?? '').trim();
  return '<div class="ask-answer">'
    + (body
      ? '<div class="ask-answer-text">' + escapeHtml(body) + '</div>'
      : '<p class="note" style="margin:0">写手返回了空答案；上面这些命中页面仍然是权威。</p>')
    + (sources.length
      ? '<div class="ask-srcs"><span class="note">来源页：</span>' + sources.join('') + '</div>'
      : '')
    + '<p class="note" data-ask-disclaimer style="margin:0">' + escapeHtml(ASK_AI_DISCLAIMER) + '</p>'
    + '</div>';
}

// ---------------------------------------------------------------------------
// 状态胶囊（保留旧 UI 的「不拿 0 冒充 unknown」纪律）
// ---------------------------------------------------------------------------
export function syncPillText(status) {
  if (!status || typeof status !== 'object') return '同步状态未知';
  const mode = status.mode === 'manual' ? '手动' : status.mode === 'auto' ? '全自动' : '自动同步';
  if (status.runner_running) return mode + ' · 正在重写…';
  if (status.budget?.exceeded === true) return mode + ' · 预算超限';
  return mode;
}

export function syncPillClass(status) {
  if (!status || typeof status !== 'object') return 'unknown';
  if (status.runner_running) return 'busy';
  if (status.budget?.exceeded === true) return 'warn';
  if (status.mode === 'manual') return 'off';
  return 'ok';
}

// 路径前缀：壳被 serve 在 <base>site/(index.html)：per-repo 下 <base> 为 "/"，portal 下为 "/<repo>/"。
export function baseFromPathname(pathname) {
  const i = String(pathname ?? '').lastIndexOf('/site');
  return i >= 0 ? String(pathname).slice(0, i + 1) : '/';
}
