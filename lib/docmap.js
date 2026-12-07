// lib/docmap.js —— t-31 文档 ↔ 代码边：匹配纯函数 + 查询模型（零 IO）。
//
// 设计口径（计划 §7.7，owner 2026-12-07 确认）：
//   · 只扫 docs/**/*.md；文档发现与正文读取**复用 lib/docs.js 的 docsExtractor**（同一文档抽取只有一处实现），
//     本文件不扫盘、不读文件；
//   · 「模块 + 该模块自己的真符号」才算一条边：只提模块、或只命中别的模块的符号，都不成边；
//   · 模块识别 = 正文里的仓库相对 js 路径**词元**（lib/x.js / server.js / lib/sub/y.js），只保留命中
//     map.modules 的 id——过滤步骤即挡板：v2 / docs / open 这类泛词与不存在的路径天然不产生边；
//   · 符号识别 = 正文里的反引号词元（`xxx`），仅当它在该模块的 symbols[].name 或 exports[] 里真实存在
//     时才算命中；归属 = 「它之前最近的一个模块提及」；
//   · 同现窗口 = 同一段落（空行分段）；跨段落不算。围栏代码块内的反引号词元同样参与匹配
//     （不做代码块剥离——文档口径与模块口径一致，确定性可测）；
//   · 每篇最多 20 条符号边，超出部分丢弃并计数（truncated），不静默截断。
//
// 纯函数边界：本文件不做任何 I/O；读文档、落盘、打印都由调用方负责（lib/map.js / lib/cli.js）。

export const MAX_SYMBOL_EDGES_PER_DOC = 20;

function cmpStr(a, b) { return a < b ? -1 : a > b ? 1 : 0; }
function asArray(value) { return Array.isArray(value) ? value : []; }

// 仓库相对 js 路径词元：允许无斜杠（server.js）与多层（lib/sub/y.js）。
// 词法上是「最大路径段串」：匹配从最左的路径字符起，因此 foo/lib/x.js 会整串取出后再过滤，
// 不会把它的尾部 lib/x.js 误当成模块提及（token 语义，而不是子串语义）。
const MODULE_TOKEN_RE = /(?:[A-Za-z0-9_.$-]+\/)*[A-Za-z0-9_.$-]+\.js/g;
// 路径词元之后还能接的位置：路径继续（/ - 字母数字）或 .map 这类同名旁路 → 不是这个模块的提及。
const PATH_CONTINUES_AFTER = /^(?:[A-Za-z0-9_$/-]|\.\w)/;

function normalizeTokenPath(token) {
  let text = String(token).replaceAll('\\', '/');
  while (text.startsWith('./')) text = text.slice(2);
  return text.replace(/\/{2,}/g, '/');
}

// splitParagraphs(body) → [string]
// 段落 = 空行分隔的块（前后多个空行同样只切一次）；不做 markdown 结构解析——
// 「同现窗口 = 同一段落」是确定性规则，越简单越可测。
export function splitParagraphs(body) {
  return String(body ?? '')
    .split(/\r?\n[ \t]*\r?\n/)
    .map(p => p.trim())
    .filter(p => p !== '');
}

// findModuleMentions(paragraph, moduleIds) → [{ id, index }]（按出现位置升序）
// moduleIds 是 Set / Array 均可；只保留命中地图模块 id 的提及（过滤即挡板）。
export function findModuleMentions(paragraph, moduleIds) {
  const known = moduleIds instanceof Set ? moduleIds : new Set(asArray(moduleIds).filter(id => typeof id === 'string' && id));
  const text = String(paragraph ?? '');
  const out = [];
  for (const match of text.matchAll(MODULE_TOKEN_RE)) {
    const index = match.index ?? 0;
    const after = text.slice(index + match[0].length, index + match[0].length + 8);
    if (PATH_CONTINUES_AFTER.test(after)) continue;
    const id = normalizeTokenPath(match[0]);
    if (!known.has(id)) continue;
    out.push({ id, index });
  }
  return out;
}

// findSymbolTokens(paragraph) → [{ raw, symbol, index }]（按出现位置升序）
// 只取单反引号词元；围栏代码块的内容行照常参与（围栏本身的三反引号不会配成词元）。
// 允许 `fn()` 这类写法归一成 fn：括号是调用形态，不是名字的一部分。
export function findSymbolTokens(paragraph) {
  const text = String(paragraph ?? '');
  const out = [];
  for (const match of text.matchAll(/\x60([^\x60\n]+)\x60/g)) {
    const raw = match[1].trim();
    let symbol = raw;
    const call = raw.match(/^([A-Za-z_$][\w$]*)\s*\(\s*\)$/);
    if (call) symbol = call[1];
    if (!/^[A-Za-z_$][\w$]*$/.test(symbol)) continue;
    out.push({ raw, symbol, index: match.index ?? 0 });
  }
  return out;
}

// symbolsOfModule(module) → Set(names)：symbols[].name ∪ exports[]（设计口径：真实存在即可）。
export function symbolsOfModule(module) {
  const names = new Set();
  for (const symbol of asArray(module && module.symbols)) {
    if (symbol && typeof symbol.name === 'string' && symbol.name) names.add(symbol.name);
  }
  for (const name of asArray(module && module.exports)) {
    if (typeof name === 'string' && name) names.add(name);
  }
  return names;
}

// attributeEdges(paragraph, symbolSets) → [{ module, symbol }]
// 归属 = 「该符号之前最近的一个模块提及」；没有前置提及 → 不归属（不猜）。
// 同一段落里提多个模块时各归各的（多模块归属，验收 2）。
export function attributeEdges(paragraph, symbolSets) {
  const known = symbolSets instanceof Map ? symbolSets : new Map(Object.entries(symbolSets ?? {}));
  const mentions = findModuleMentions(paragraph, new Set(known.keys()));
  const tokens = findSymbolTokens(paragraph);
  const edges = [];
  const seen = new Set();
  for (const token of tokens) {
    let owner = null;
    for (const mention of mentions) {
      if (mention.index >= token.index) break;
      owner = mention.id;
    }
    if (owner === null) continue;
    const names = known.get(owner);
    if (!names || typeof names.has !== 'function' || !names.has(token.symbol)) continue;
    const key = owner + '\u0000' + token.symbol;
    if (seen.has(key)) continue;
    seen.add(key);
    edges.push({ module: owner, symbol: token.symbol });
  }
  return edges;
}

// matchDocument(doc, symbolSetsById) → { id, title, modules, symbols, truncated }
// doc = { id, title, body }；symbolSetsById = Map(moduleId → Set(symbol names))。
// 只收「至少一条真符号命中」的文档（modules 也按此定义 = 有真实符号命中的模块）。
// symbols 按（module, symbol）升序去重，再截断到 20 条：截断口径稳定，且与文档措辞顺序无关。
export function matchDocument(doc, symbolSetsById) {
  const id = String((doc && doc.id) ?? '');
  if (!id) return null;
  const known = symbolSetsById instanceof Map ? symbolSetsById : new Map(Object.entries(symbolSetsById ?? {}));
  const edges = [];
  const seen = new Set();
  for (const paragraph of splitParagraphs(doc && doc.body)) {
    for (const edge of attributeEdges(paragraph, known)) {
      const key = edge.module + '\u0000' + edge.symbol;
      if (seen.has(key)) continue;
      seen.add(key);
      edges.push(edge);
    }
  }
  if (edges.length === 0) return null;                    // 只提模块 / 泛词 / 假符号 → 不成边
  edges.sort((a, b) => cmpStr(a.module, b.module) || cmpStr(a.symbol, b.symbol));
  const kept = edges.slice(0, MAX_SYMBOL_EDGES_PER_DOC);
  const truncated = edges.length - kept.length;
  const modules = [...new Set(kept.map(edge => edge.module))].sort(cmpStr);
  return {
    id,
    title: typeof doc.title === 'string' ? doc.title : '',
    modules,
    symbols: kept.map(edge => ({ module: edge.module, symbol: edge.symbol })),
    truncated,
  };
}

// buildDocEdges(docSources, modules) → docs[]（按文档 id 升序）
// docSources = docsExtractor 的输出（本模块只读 id / title / body 三个字段）；
// modules = [{ id, symbols[], exports[] }]（地图模块；symbols 是 [{ name, kind }]）。
// 只有至少一条真符号命中的文档入库——「注意到但无符号」的提及不入库（owner 口径）。
export function buildDocEdges(docSources, modules) {
  const symbolSets = new Map();
  for (const module of asArray(modules)) {
    if (!module || typeof module.id !== 'string' || !module.id) continue;
    symbolSets.set(module.id, symbolsOfModule(module));
  }
  const docs = [];
  for (const doc of asArray(docSources)) {
    const entry = matchDocument(doc, symbolSets);
    if (entry) docs.push(entry);
  }
  docs.sort((a, b) => cmpStr(a.id, b.id));
  return docs;
}

// docsOf(map, moduleId) →
//   { module, found, direct: [{ id, title, symbols: [names] }], counts: { documents, symbols }, notes }
// direct = **对该模块本身至少有 1 条 symbols[] 命中**的文档（等价于 docs[].modules 含该模块，
// 因为 modules 已按上一条定义为「有符号命中的模块」）。排序 = 该模块命中符号数降序 → 文档 id 升序。
// notes 记录「某篇超过 20 条被截断」这类口径说明，供输出层如实呈现。
// 旧地图（没有 docs 字段）不由本函数兜底：调用方必须先看 map.docs 是否存在，再决定说「地图太旧」
// 还是「没有相关文档」（纯函数不冒充「查过、没有」）。
export function docsOf(map, moduleId) {
  const moduleKey = String(moduleId);
  const modules = asArray(map && map.modules).filter(m => m && typeof m.id === 'string' && m.id);
  const found = modules.some(m => m.id === moduleKey);
  const direct = [];
  const notes = [];
  let symbolTotal = 0;
  for (const doc of asArray(map && map.docs)) {
    if (!doc || typeof doc.id !== 'string' || !doc.id) continue;
    const names = [...new Set(asArray(doc.symbols)
      .filter(edge => edge && edge.module === moduleKey && typeof edge.symbol === 'string' && edge.symbol)
      .map(edge => edge.symbol))].sort(cmpStr);
    if (names.length === 0) continue;
    direct.push({ id: doc.id, title: typeof doc.title === 'string' ? doc.title : '', symbols: names });
    symbolTotal += names.length;
    if (Number.isInteger(doc.truncated) && doc.truncated > 0) {
      notes.push('文档 ' + doc.id + ' 的符号边超过 ' + MAX_SYMBOL_EDGES_PER_DOC + ' 条，已丢弃 '
        + doc.truncated + ' 条（该文档的符号清单不完整）');
    }
  }
  direct.sort((a, b) => (b.symbols.length - a.symbols.length) || cmpStr(a.id, b.id));
  return { module: moduleKey, found, direct, counts: { documents: direct.length, symbols: symbolTotal }, notes };
}
