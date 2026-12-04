// lib/config.js
export function parseConfigCodeRoots(configText) {
  const m = configText.match(/^\s*code_roots:\s*\[([^\]]*)\]/m);
  if (!m) return [];
  return m[1]
    .split(',')
    .map(s => s.trim().replace(/^['"]|['"]$/g, '').trim())
    .filter(Boolean);
}

export function parseConfigDocsAxis(configText) {
  // 块级作用域：只认 axes 块内 docs: 子块的 sources:/docs_glob:。
  // 否则其它子块（或多行记录）的 `sources:` 行会劫持 docs 检测
  // （config.js 原 ASSUMPTION「无其他块用 sources:」已被 docs 轴打破）。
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

// resident: false 关闭 CLAUDE.md 注入与 MCP 注册（默认开——resident 的全部意义）。
export function parseConfigResident(configText) {
  const m = (configText ?? '').match(/^resident:\s*(\S+)/m);
  return m ? m[1] !== 'false' : true;
}

// 受管资产（AGENTS.md / .mcp.json）的刷新开关 resident.refresh（2026-12-05 owner 裁决，规格 §2.1-5 / §10）。
// 默认 **false**：一次全量 sync 后 .lore/ 之外零改动；只有显式 `resident:\n  refresh: true` 才在 finalize 刷新。
// 解析位置与既有 resident 配置一致（.lore/config.yml 的 resident: 块）；旧标量形态（resident: true / false 等）
// 不含 refresh 子键 → 仍是默认 false，不报错（既有 resident 开关语义一行不动）。refresh 的值不是 true/false
// （含空值、未知子键、重复键）一律 fail-closed 并带 1-based 行号，绝不静默回落（与 parseConfigMap 同一纪律）。
export const DEFAULT_RESIDENT_REFRESH = false;

export function parseConfigResidentRefresh(configText) {
  const lines = String(configText ?? '').split(/\r?\n/).map(l => l.replace(/\r$/, ''));
  const indentOf = line => line.match(/^\s*/)[0].length;
  const isIgnorable = line => line.trim() === '' || line.trim().startsWith('#');
  const fail = (index, content, reason) => {
    const err = new Error('config.yml:' + (index + 1) + ': ' + reason + ': ' + String(content).trim());
    err.line = index + 1;
    throw err;
  };

  // 单块作用域：与 parseConfigMap 同纪律——取缩进最小的那次 resident:（注释行不算），其余同名块不劫持。
  let headIndex = -1, headIndent = -1, inlineRaw = '';
  for (let i = 0; i < lines.length; i++) {
    if (isIgnorable(lines[i])) continue;
    const m = lines[i].match(/^(\s*)resident:\s*(.*)$/);
    if (!m) continue;
    const ind = m[1].length;
    if (headIndex === -1 || ind < headIndent) {
      headIndex = i;
      headIndent = ind;
      inlineRaw = m[2];
    }
  }
  if (headIndex === -1) return DEFAULT_RESIDENT_REFRESH;
  // 旧标量形态（resident: true / resident: false）没有 refresh 子键 → 默认不刷新。
  if (inlineRaw.replace(/#.*$/, '').trim() !== '') return DEFAULT_RESIDENT_REFRESH;

  const rows = [];
  for (let i = headIndex + 1; i < lines.length; i++) {
    if (isIgnorable(lines[i])) continue;
    if (indentOf(lines[i]) <= headIndent) break;           // 出 resident 块
    rows.push({ line: lines[i], index: i });
  }
  if (!rows.length) return DEFAULT_RESIDENT_REFRESH;

  const childIndent = Math.min(...rows.map(r => indentOf(r.line)));
  let value = DEFAULT_RESIDENT_REFRESH;
  let seen = false;
  for (const row of rows) {
    const indent = indentOf(row.line);
    const content = row.line.slice(indent);
    if (indent !== childIndent) fail(row.index, content, 'unrecognized nested line under "resident"');
    const kv = content.match(/^refresh:\s*(.*)$/);
    if (!kv) fail(row.index, content, 'unrecognized line under "resident"');
    if (seen) fail(row.index, content, 'duplicate resident.refresh');
    seen = true;
    const raw = String(kv[1]).replace(/#.*$/, '').trim().replace(/^['"]|['"]$/g, '').trim();
    if (raw === 'true') value = true;
    else if (raw === 'false') value = false;
    else fail(row.index, content, 'invalid resident.refresh value (expected true or false)');
  }
  return value;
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

// 冷读者小测的档位开关 coldReader.enforce（规格 §9「首版只报 warn、不阻断」）。
// 默认 **false**：冷读者失败只记 warn（复述 + confusing 清单），不写 blocked、不进 lint 的 passed 判定，
// sync 仍把这些页当可重写。显式 `coldReader:\n  enforce: true` 才沿用旧行为：连续 2 次失败标 blocked、
// sync 不再自动重写（留给以后把闸门升级为 error）。配置非法（非块形态 / 未知子键 / 非法值 / 重复键）
// 一律 fail-closed 并带 1-based 行号，绝不静默回落（与 parseConfigResidentRefresh 同一纪律）。
export const DEFAULT_COLD_READER_ENFORCE = false;

export function parseConfigColdReaderEnforce(configText) {
  const lines = String(configText ?? '').split(/\r?\n/).map(l => l.replace(/\r$/, ''));
  const indentOf = line => line.match(/^\s*/)[0].length;
  const isIgnorable = line => line.trim() === '' || line.trim().startsWith('#');
  const fail = (index, content, reason) => {
    const err = new Error('config.yml:' + (index + 1) + ': ' + reason + ': ' + String(content).trim());
    err.line = index + 1;
    throw err;
  };

  // 单块作用域（与 parseConfigResidentRefresh 同纪律）：取缩进最小的那次 coldReader:，其余同名块不劫持。
  let headIndex = -1, headIndent = -1, inlineRaw = '';
  for (let i = 0; i < lines.length; i++) {
    if (isIgnorable(lines[i])) continue;
    const m = lines[i].match(/^(\s*)coldReader:\s*(.*)$/);
    if (!m) continue;
    const ind = m[1].length;
    if (headIndex === -1 || ind < headIndent) {
      headIndex = i;
      headIndent = ind;
      inlineRaw = m[2];
    }
  }
  if (headIndex === -1) return DEFAULT_COLD_READER_ENFORCE;
  // coldReader 只接受块形态（enforce 子键）；行内标量 / 流式 mapping 都不是本配置的形状 → 明确报错。
  if (inlineRaw.replace(/#.*$/, '').trim() !== '') {
    fail(headIndex, lines[headIndex], 'coldReader must be a block with an enforce: true|false child');
  }

  const rows = [];
  for (let i = headIndex + 1; i < lines.length; i++) {
    if (isIgnorable(lines[i])) continue;
    if (indentOf(lines[i]) <= headIndent) break;           // 出 coldReader 块
    rows.push({ line: lines[i], index: i });
  }
  if (!rows.length) return DEFAULT_COLD_READER_ENFORCE;

  const childIndent = Math.min(...rows.map(r => indentOf(r.line)));
  let value = DEFAULT_COLD_READER_ENFORCE;
  let seen = false;
  for (const row of rows) {
    const indent = indentOf(row.line);
    const content = row.line.slice(indent);
    if (indent !== childIndent) fail(row.index, content, 'unrecognized nested line under "coldReader"');
    const kv = content.match(/^enforce:\s*(.*)$/);
    if (!kv) fail(row.index, content, 'unrecognized line under "coldReader"');
    if (seen) fail(row.index, content, 'duplicate coldReader.enforce');
    seen = true;
    const raw = String(kv[1]).replace(/#.*$/, '').trim().replace(/^['"]|['"]$/g, '').trim();
    if (raw === 'true') value = true;
    else if (raw === 'false') value = false;
    else fail(row.index, content, 'invalid coldReader.enforce value (expected true or false)');
  }
  return value;
}