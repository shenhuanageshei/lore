// lib/config.js
export function parseConfigCodeRoots(configText) {
  const m = configText.match(/^\s*code_roots:\s*\[([^\]]*)\]/m);
  if (!m) return [];
  return m[1]
    .split(',')
    .map(s => s.trim().replace(/^['"]|['"]$/g, '').trim())
    .filter(Boolean);
}

export function parseConfigThemes(configText) {
  const themes = [];
  for (const line of configText.split(/\r?\n/)) {
    const t = line.trim();
    if (!t.startsWith('- {') || !/\bmatch:/.test(t)) continue;
    const idM = t.match(/\bid:\s*([A-Za-z0-9_-]+)/);
    const matchM = t.match(/\bmatch:\s*\[([^\]]*)\]/);
    if (!idM || !matchM) continue;
    const match = matchM[1].split(',').map(s => s.trim().replace(/^['"]|['"]$/g, '').trim()).filter(Boolean);
    themes.push({ id: idM[1], match });
  }
  return themes;
}

export function parseConfigFlows(configText) {
  const flows = [];
  for (const line of configText.split(/\r?\n/)) {
    const t = line.trim();
    if (!t.startsWith('- {') || !/\bspans:/.test(t)) continue;
    const idM = t.match(/\bid:\s*([A-Za-z0-9_-]+)/);
    const spansM = t.match(/\bspans:\s*\[([^\]]*)\]/);
    if (!idM || !spansM) continue;
    const spans = spansM[1].split(',').map(s => s.trim().replace(/^['"]|['"]$/g, '').trim()).filter(Boolean);
    flows.push({ id: idM[1], spans });
  }
  return flows;
}

export function parseConfigDocsAxis(configText) {
  // 块级作用域：只认 axes 块内 docs: 子块的 sources:/docs_glob:。
  // 否则 theme.deep 子记录的 `sources:` 行（多行写法）会劫持 docs 检测
  // （config.js 原 ASSUMPTION「无其他块用 sources:」已被本功能打破）。
  const lines = configText.split(/\r?\n/);
  let inAxes = false, axesIndent = -1, docsIndent = -1;
  const docsLines = [];
  for (const raw of lines) {
    const line = raw.replace(/\r$/, '');
    const t = line.trim();
    if (t === '' || t.startsWith('#')) continue;
    const indent = line.match(/^\s*/)[0].length;
    const content = line.slice(indent);
    if (!inAxes) {
      if (content === 'axes:') { inAxes = true; axesIndent = indent; }
      continue;
    }
    if (indent <= axesIndent) break;                       // 出 axes 块
    if (docsIndent === -1) {
      if (/^docs:\s*(?:#.*)?$/.test(content)) docsIndent = indent;
      continue;
    }
    if (indent <= docsIndent) break;                       // 出 docs 子块
    docsLines.push(line);
  }
  const block = docsLines.join('\n');
  const srcM = block.match(/^[ \t]*sources:[ \t]*\[([^\]]*)\]/m);
  if (!srcM) return null;
  const sources = srcM[1].split(',').map(s => s.trim().replace(/^['"]|['"]$/g, '').trim()).filter(Boolean);
  if (!sources.length) return null;
  const globM = block.match(/^[ \t]*docs_glob:[ \t]*(\S+)/m);
  const docsGlob = globM ? globM[1].trim().replace(/^['"]|['"]$/g, '') : 'docs/**/*.md';
  return { sources, docsGlob };
}

function parseList(raw) {
  return raw
    .split(',')
    .map(s => s.trim().replace(/^['"]|['"]$/g, '').trim())
    .filter(Boolean);
}

function validLang(s) {
  return /^[a-z]{2}(?:-[A-Za-z0-9]+)?$/.test(s);
}

export function parseConfigLanguage(configText) {
  // Scope to the `language:` block so a stray `default:`/`available:` in another
  // axis can't leak in (same single-block discipline as parseConfigDocsAxis).
  // Tolerate a trailing comment and CRLF on the `language:` line (init-generated
  // configs carry a comment there; Windows checkouts use CRLF).
  const blockM = configText.match(/^language:[ \t]*(?:#[^\n]*)?\r?\n((?:[ \t]+.*\r?\n?)*)/m);
  const block = blockM ? blockM[1] : '';

  const defM = block.match(/^\s*default:\s*([^\n#]+)/m);
  let defaultLang = defM ? defM[1].trim().replace(/^['"]|['"]$/g, '').trim() : 'en';
  if (!validLang(defaultLang)) defaultLang = 'en';

  const availM = block.match(/^\s*available:\s*\[([^\]]*)\]/m);
  const rawAvailable = availM ? parseList(availM[1]).filter(validLang) : [defaultLang];
  const available = [];
  for (const lang of [defaultLang, ...rawAvailable]) {
    if (!available.includes(lang)) available.push(lang);
  }
  return { default: defaultLang, available };
}

// resident: false 关闭 CLAUDE.md 注入与 MCP 注册（默认开——resident 的全部意义）。
export function parseConfigResident(configText) {
  const m = (configText ?? '').match(/^resident:\s*(\S+)/m);
  return m ? m[1] !== 'false' : true;
}

// 解析 component.deep —— 支持两种形态：
//   flat:   lib: [a, b]            → { lib: { order:[a,b], groups:[] } }
//   分组:   lib:\n  捕获: [a,b]    → { lib: { order:[a,b,…], groups:[{name:'捕获',mods:[a,b]},…] } }
// 缺 deep → {}。遇到缩进 <= deep: 的行即出块（不泄漏同级轴）。
export function parseConfigDeep(configText) {
  const lines = configText.split(/\r?\n/);
  const list = raw => raw.split(',').map(s => s.trim().replace(/^['"]|['"]$/g, '').trim()).filter(Boolean);
  const deep = {};
  let inBlock = false, baseIndent = 0, curRoot = null, rootIndent = 0;
  for (const line of lines) {
    if (!inBlock) {
      const m = line.match(/^(\s*)deep:\s*(?:#.*)?$/);
      if (m) { inBlock = true; baseIndent = m[1].length; }
      continue;
    }
    if (line.trim() === '') continue;
    const indent = line.match(/^\s*/)[0].length;
    if (indent <= baseIndent) break;                          // 出 deep 块
    // 分组组行：在某 root 之下、且缩进更深、且形如 `<name>: [list]`
    if (curRoot && indent > rootIndent) {
      const gm = line.match(/^\s*([^:\s][^:]*):\s*\[([^\]]*)\]/);
      if (gm) {
        const mods = list(gm[2]);
        if (mods.length) { deep[curRoot].groups.push({ name: gm[1].trim(), mods }); deep[curRoot].order.push(...mods); }
      }
      continue;
    }
    // root 行（缩进回到 root 层）：flat `root: [list]` 或 group-head `root:`
    const flatM = line.match(/^\s*([A-Za-z0-9_.\/-]+):\s*\[([^\]]*)\]/);
    if (flatM) {
      const mods = list(flatM[2]);
      if (mods.length) deep[flatM[1].trim()] = { order: mods, groups: [] };
      curRoot = null;
    } else {
      const headM = line.match(/^\s*([A-Za-z0-9_.\/-]+):\s*(?:#.*)?$/);
      if (headM) { curRoot = headM[1].trim(); rootIndent = indent; deep[curRoot] = { order: [], groups: [] }; }
    }
  }
  return deep;
}

// 解析 axes.theme.deep —— 父主题 → 分组 → 子记录（`- { id, sources: [...] }`）。
// 规范形为单行记录；容忍多行记录（sources 续行，{ } 配平后收束）。缺 deep → { parents: [], children: [] }。
export function parseConfigThemeDeep(configText) {
  const lines = configText.split(/\r?\n/).map(l => l.replace(/\r$/, ''));
  const children = [];
  const parents = [];
  let axesIndent = -1, themeIndent = -1, deepIndent = -1;
  let curParent = null, curGroup = '', parentIndent = -1;
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    i++;
    const t = line.trim();
    if (t === '' || t.startsWith('#')) continue;
    const indent = line.match(/^\s*/)[0].length;
    const content = line.slice(indent);
    if (axesIndent === -1) {
      if (content === 'axes:') axesIndent = indent;
      continue;
    }
    if (indent <= axesIndent) break;                       // 出 axes 块
    if (themeIndent === -1) {
      if (/^theme:\s*(?:#.*)?$/.test(content)) themeIndent = indent;
      continue;
    }
    if (indent <= themeIndent) break;                      // 出 theme 子块（到别的轴）
    if (deepIndent === -1) {
      if (/^deep:\s*(?:#.*)?$/.test(content)) deepIndent = indent;
      continue;
    }
    if (indent <= deepIndent) break;                       // 出 deep 块
    if (curParent === null || indent === parentIndent) {
      const parentM = content.match(/^([A-Za-z0-9_-]+):\s*(?:#.*)?$/);
      if (parentM) {
        curParent = parentM[1]; parentIndent = indent; curGroup = '';
        if (!parents.includes(curParent)) parents.push(curParent);
        continue;
      }
    }
    if (indent > parentIndent && content.startsWith('- {')) {
      // 子记录：{ } 配平前继续吃续行（容忍多行 sources）
      let buf = content;
      let depth = (content.match(/\{/g) ?? []).length - (content.match(/\}/g) ?? []).length;
      while (depth > 0 && i < lines.length) {
        const more = lines[i];
        buf += '\n' + more.trim();
        depth += (more.match(/\{/g) ?? []).length - (more.match(/\}/g) ?? []).length;
        i++;
      }
      const rec = parseThemeDeepRecordText(buf);
      if (rec) children.push({ parent: curParent, id: rec.id, group: curGroup, sources: rec.sources });
      continue;
    }
    if (indent > parentIndent) {
      const groupM = content.match(/^([^:{][^:]*):\s*(?:#.*)?$/);
      if (groupM) { curGroup = groupM[1].trim(); }
    }
  }
  return { parents, children };
}

// 解析顶层 map: 块（计划 §2.2）：layers（层命名 / 归属覆盖）、entry（入口覆盖）、
// extractors（外部抽取器路径 —— 本期只解析、不加载，见规格 §6.3）。
// 单块作用域（与 parseConfigDocsAxis 同一纪律）：只认缩进最小的那次 map:，注释行不算。
// 缺块 → 默认值；既有 parseConfig* 一行不改（parseConfigMap 是纯新增）。
export const DEFAULT_MAP_LAYER_NAMES = Object.freeze({ entry: '入口层', middle: '编排层', foundation: '基础层' });

export function parseConfigMap(configText) {
  const lines = String(configText ?? '').split(/\r?\n/).map(l => l.replace(/\r$/, ''));
  const defaults = () => ({
    layers: {
      entry: DEFAULT_MAP_LAYER_NAMES.entry,
      middle: DEFAULT_MAP_LAYER_NAMES.middle,
      foundation: DEFAULT_MAP_LAYER_NAMES.foundation,
      assign: {},
    },
    entry: [],
    extractors: {},
  });
  const unquote = s => String(s).trim().replace(/^['"]|['"]$/g, '').trim();
  const splitList = raw => String(raw).split(',').map(unquote).filter(Boolean);
  const indentOf = line => line.match(/^\s*/)[0].length;
  const isIgnorable = line => line.trim() === '' || line.trim().startsWith('#');
  const isSequenceLine = line => /^\s*-(?:\s|$)/.test(line);
  // 无法识别的直接子行一律 fail-closed（带 1-based 行号），绝不静默跳过（2026-12-04 P1 评审）。
  const fail = (index, scope, content) => {
    const err = new Error('config.yml:' + (index + 1) + ': unrecognized line under "' + scope + '": ' + String(content).trim());
    err.line = index + 1;
    throw err;
  };

  // 收集从 startIdx 开始、缩进 > parentIndent 的块行（空行/注释不终止块；遇到同级或更浅的非空行即出块）。
  // allowSameIndentSequence：合法 YAML 允许序列项与所属 key 同缩进（entry 的下一行以 `- ` 开头、与 key 同列），
  // 这些行归给前一个 key，不算出块。
  const blockOf = (startIdx, parentIndent, allowSameIndentSequence = false) => {
    const rows = [];
    for (let i = startIdx; i < lines.length; i++) {
      const line = lines[i];
      if (isIgnorable(line)) { rows.push({ line, index: i }); continue; }
      const indent = indentOf(line);
      if (indent > parentIndent) { rows.push({ line, index: i }); continue; }
      if (allowSameIndentSequence && indent === parentIndent && isSequenceLine(line)) {
        rows.push({ line, index: i });
        continue;
      }
      break;
    }
    return rows;
  };
  // 块内的直接子行（缩进 = 块内最小缩进）
  const directChildren = rows => {
    const nonEmpty = rows.filter(r => !isIgnorable(r.line));
    if (!nonEmpty.length) return [];
    const indent = Math.min(...nonEmpty.map(r => indentOf(r.line)));
    return nonEmpty
      .filter(r => indentOf(r.line) === indent)
      .map(r => ({ indent, content: r.line.slice(indent), index: r.index }));
  };

  let mapIndex = -1;
  let mapIndent = -1;
  for (let i = 0; i < lines.length; i++) {
    if (isIgnorable(lines[i])) continue;
    const m = lines[i].match(/^(\s*)map:\s*(?:#.*)?$/);
    if (!m) continue;
    const ind = m[1].length;
    if (mapIndex === -1 || ind < mapIndent) { mapIndex = i; mapIndent = ind; }
  }
  if (mapIndex === -1) return defaults();

  const out = defaults();
  for (const child of directChildren(blockOf(mapIndex + 1, mapIndent))) {
    // 与 key 同缩进的序列项属于前一个 key，不是 map 的直接子键。
    if (isSequenceLine(child.content)) continue;
    const content = child.content;
    if (/^layers:/.test(content)) {
      const layerRows = blockOf(child.index + 1, child.indent);
      let assignIndex = -1;
      let assignIndent = -1;
      for (const layerChild of directChildren(layerRows)) {
        if (isSequenceLine(layerChild.content)) fail(layerChild.index, 'map.layers', layerChild.content);
        if (/^assign:\s*(?:\{\s*\}|(?:#.*)?)$/.test(layerChild.content)) {
          assignIndex = layerChild.index;
          assignIndent = layerChild.indent;
          continue;
        }
        const nameM = layerChild.content.match(/^(entry|middle|foundation):\s*([^#]+)/);
        if (!nameM) fail(layerChild.index, 'map.layers', layerChild.content);
        out.layers[nameM[1]] = unquote(nameM[2]);
      }
      if (assignIndex !== -1) {
        for (const row of directChildren(blockOf(assignIndex + 1, assignIndent))) {
          const kv = row.content.match(/^(.+?):\s*([^#]+)/);
          if (!kv) fail(row.index, 'map.layers.assign', row.content);
          out.layers.assign[unquote(kv[1])] = unquote(kv[2]);
        }
      }
      continue;
    }
    if (/^entry:/.test(content)) {
      const inline = content.match(/^entry:\s*\[([\s\S]*)\]/);
      if (inline) {
        out.entry = splitList(inline[1]);
      } else {
        // allowSameIndentSequence：entry 下的 `- ` 行可与 entry: 同缩进。
        for (const row of blockOf(child.index + 1, child.indent, true)) {
          if (isIgnorable(row.line)) continue;
          if (!isSequenceLine(row.line)) fail(row.index, 'map.entry', row.line.trim());
          const item = unquote(row.line.trim().replace(/^-\s*/, ''));
          if (item) out.entry.push(item);
        }
      }
      continue;
    }
    if (/^extractors:/.test(content)) {
      const inline = content.match(/^extractors:\s*\[([\s\S]*)\]/);
      if (inline) {
        for (const path of splitList(inline[1])) out.extractors[path] = [];
      } else {
        for (const row of blockOf(child.index + 1, child.indent, true)) {
          if (isIgnorable(row.line)) continue;
          const t = row.line.trim();
          const item = t.match(/^-\s*(.+)$/);
          if (item) { const path = unquote(item[1]); if (path) out.extractors[path] = []; continue; }
          const kv = t.match(/^([^:]+):\s*(?:\[([\s\S]*)\])?/);
          if (!kv) fail(row.index, 'map.extractors', t);
          out.extractors[unquote(kv[1])] = kv[2] === undefined ? [] : splitList(kv[2]);
        }
      }
      continue;
    }
    fail(child.index, 'map', content);
  }
  return out;
}

// 单条子记录：`{ id: X, sources: [a, b] }`（可能跨行）。返回 { id, sources } 或 null。
function parseThemeDeepRecordText(text) {
  const m = text.match(/\{\s*id:\s*([A-Za-z0-9_-]+)\s*,\s*sources:\s*\[([\s\S]*?)\]\s*\}/);
  if (!m) return null;
  const sources = m[2].split(',').map(s => s.trim().replace(/^['"]|['"]$/g, '').trim()).filter(Boolean);
  return { id: m[1], sources };
}
