// lib/terms.js —— P1 术语候选（零 AI、确定性）。
//
// 候选三源（设计规格 §7）：反引号词 / 跨页重复标识符 / config 键。
// 滤掉语言关键字、路径、通用词；只有跨 >= 2 页重复的词才算候选（单页出现的不是「跨页术语」）。
// 优先级：config > backtick > symbol（config 键最能代表本仓库的词汇）。
// 本期只产候选，不写 glossary.json（P3 才写 plain）；纯函数，无 I/O、无时钟。
//
// map 的作用：把「已知模块名」（如 journal）当作合法标识符——纯小写英文单词本身不像标识符，
// 但它在多页里反复出现、又确实是本仓库的模块名时，正是术语表最该收的词。

const BACKTICK = String.fromCharCode(96);
const EDGE_CHARS = ' \t' + BACKTICK + '\'"「『」』,;:()[]{}<>';
const SOURCE_PRIORITY = { config: 3, backtick: 2, symbol: 1 };

const KEYWORDS = new Set([
  // JS / TS
  'const', 'let', 'var', 'function', 'return', 'if', 'else', 'for', 'while', 'do', 'switch', 'case',
  'break', 'continue', 'import', 'export', 'from', 'as', 'default', 'class', 'extends', 'new', 'this',
  'super', 'async', 'await', 'try', 'catch', 'finally', 'throw', 'typeof', 'instanceof', 'in', 'of',
  'yield', 'delete', 'void', 'null', 'undefined', 'true', 'false', 'interface', 'type', 'enum',
  'implements', 'public', 'private', 'protected', 'static', 'readonly', 'declare', 'namespace',
  'abstract', 'constructor', 'get', 'set', 'require', 'module', 'exports',
  // Python
  'def', 'elif', 'except', 'pass', 'raise', 'with', 'lambda', 'global', 'nonlocal', 'assert', 'del',
  'is', 'not', 'and', 'or', 'none', 'self', 'print', 'elif',
  // Go
  'func', 'package', 'struct', 'map', 'chan', 'go', 'defer', 'select', 'range', 'fallthrough',
  // Rust
  'fn', 'mut', 'pub', 'use', 'mod', 'impl', 'trait', 'match', 'loop', 'where', 'unsafe', 'crate',
  'extern', 'dyn', 'ref', 'move', 'box',
  // Java
  'int', 'boolean', 'char', 'long', 'double', 'float', 'byte', 'short', 'final', 'synchronized',
  'throws', 'native', 'transient', 'volatile', 'strictfp',
]);

const GENERIC = new Set([
  'code', 'file', 'files', 'page', 'pages', 'wiki', 'repo', 'repository', 'module', 'modules',
  'function', 'functions', 'test', 'tests', 'docs', 'doc', 'document', 'data', 'value', 'values',
  'name', 'names', 'type', 'types', 'list', 'lists', 'map', 'maps', 'set', 'sets', 'get', 'add',
  'run', 'main', 'index', 'home', 'config', 'string', 'strings', 'number', 'numbers', 'object',
  'objects', 'array', 'arrays', 'error', 'errors', 'result', 'results', 'item', 'items', 'key',
  'keys', 'node', 'nodes', 'path', 'paths', 'line', 'lines', 'use', 'used', 'using', 'example',
  'examples', 'support', 'system', 'service', 'services', 'tool', 'tools', 'process', 'http',
  'https', 'api', 'json', 'html', 'css', 'id', 'ids', 'url', 'urls', 'arg', 'args', 'cmd', 'env',
  'log', 'logs', 'src', 'lib', 'app', 'new', 'old', 'one', 'two', 'all', 'any', 'and', 'the', 'for',
  'with', 'from', 'that', 'this', 'when', 'where', 'how', 'why', 'what', 'who', 'will', 'can',
  'not', 'you', 'your', 'are', 'was', 'were', 'has', 'have', 'had', 'but', 'its', 'our', 'their',
  'there', 'here', 'also', 'into', 'than', 'then', 'them', 'they', 'each', 'more', 'most', 'less',
  'only', 'just', 'like', 'over', 'under', 'about', 'after', 'before', 'between', 'during', 'some',
  'such', 'other', 'same', 'very', 'well', 'make', 'made', 'see', 'need', 'needs', 'may', 'might',
  'must', 'should', 'would', 'could', 'does', 'did', 'done', 'being', 'been', 'because', 'however',
  'therefore', 'note', 'notes', 'usage', 'via', 'component', 'manifest', 'axis', 'axes',
  // 中文通用词
  '项目', '文件', '代码', '仓库', '页面', '模块', '函数', '测试', '文档', '数据', '系统', '服务',
  '工具', '流程', '配置', '内容', '方式', '方法', '时候', '问题', '结果', '信息', '记录', '实现',
  '逻辑', '部分', '结构', '入口', '输出', '输入', '一个', '这个', '那个', '我们', '可以', '需要',
  '如果', '因为', '所以', '现在', '之后', '之前', '这里', '那里',
]);

function cmpStr(a, b) { return a < b ? -1 : a > b ? 1 : 0; }

function isPathLike(term) {
  if (term.includes('/') || term.includes('\\')) return true;
  if (/^[A-Za-z]:/.test(term)) return true;
  return /\.(?:js|mjs|cjs|jsx|ts|tsx|py|go|rs|java|kt|rb|php|c|cc|cpp|h|hpp|cs|swift|scala|sh|json|ya?ml|md|txt|toml|lock|html|css)$/i.test(term);
}

function trimEdge(raw) {
  let s = String(raw ?? '').trim();
  let changed = true;
  while (changed && s) {
    changed = false;
    if (EDGE_CHARS.includes(s[0])) { s = s.slice(1); changed = true; }
    if (s && EDGE_CHARS.includes(s[s.length - 1])) { s = s.slice(0, -1); changed = true; }
    const trimmed = s.trim();
    if (trimmed !== s) { s = trimmed; changed = true; }
  }
  return s;
}

function normalizeTerm(raw) {
  const t = trimEdge(raw);
  return t || null;
}

function isAsciiTerm(t) { return /^[A-Za-z_][A-Za-z0-9_.]*$/.test(t) && !t.endsWith('.'); }
function isCjkTerm(t) { return /^[\u4e00-\u9fff][\u4e00-\u9fffA-Za-z0-9_]*$/.test(t); }
function isCodeish(t) { return isAsciiTerm(t) && (/[A-Z]/.test(t) || t.includes('_')); }

function validTerm(term, source, known) {
  if (!term) return false;
  if (term.length < 2 || term.length > 40) return false;
  if (/^\d+$/.test(term)) return false;
  if (isPathLike(term)) return false;
  const lower = term.toLowerCase();
  if (KEYWORDS.has(lower) || GENERIC.has(lower)) return false;
  if (source === 'symbol') return isCodeish(term) || known.has(term);
  return isAsciiTerm(term) || isCjkTerm(term);
}

// 去掉 frontmatter 与围栏代码块：页面里的示例代码是「字面样本」，不算术语出现。
function stripNoise(text) {
  let t = String(text ?? '');
  t = t.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '');
  const fence = BACKTICK + BACKTICK + BACKTICK;
  const fenceRe = new RegExp('^(?:' + fence + '|~~~)[^\\n]*\\n[\\s\\S]*?^(?:' + fence + '|~~~)[ \\t]*$', 'gm');
  return t.replace(fenceRe, ' ');
}

// 词边界匹配（不依赖正则转义，避免把用户词汇里的特殊字符当正则）
function textContains(text, term) {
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

function mapTerms(map) {
  const names = new Set();
  for (const m of map?.modules ?? []) {
    for (const src of m.sources ?? []) {
      const base = String(src).split('/').pop() ?? '';
      const stem = base.replace(/\.[^.]+$/, '');
      if (stem) names.add(stem);
    }
    const idBase = String(m.id ?? '').split('/').pop() ?? '';
    const idStem = idBase.replace(/\.[^.]+$/, '');
    if (idStem) names.add(idStem);
  }
  return names;
}

// collectTermCandidates({ map, pages, configKeys }) → [{ term, appearsIn, source }]
//   pages: [{ id, text }]（text = 页面 markdown）
//   configKeys: 可选，config 键名列表（来自 .lore/config.yml；本期由调用方给，不在这里读盘）
export function collectTermCandidates({ map, pages, configKeys } = {}) {
  const pageList = (pages ?? [])
    .map(p => (typeof p === 'string' ? { id: p, text: '' } : p))
    .filter(p => p && typeof p.id === 'string' && typeof p.text === 'string');
  const known = mapTerms(map);
  const found = new Map();

  const add = (rawTerm, pageId, source) => {
    const term = normalizeTerm(rawTerm);
    if (!validTerm(term, source, known)) return;
    let rec = found.get(term);
    if (!rec) { rec = { term, appearsIn: new Set(), source }; found.set(term, rec); }
    rec.appearsIn.add(pageId);
    if ((SOURCE_PRIORITY[source] ?? 0) > (SOURCE_PRIORITY[rec.source] ?? 0)) rec.source = source;
  };

  const inlineRe = new RegExp(BACKTICK + '([^' + BACKTICK + '\\n]+)' + BACKTICK, 'g');
  const identRe = /(?<![A-Za-z0-9_$.])([A-Za-z_][A-Za-z0-9_]{1,})(?![A-Za-z0-9_$])/g;

  for (const page of pageList) {
    const text = stripNoise(page.text);
    for (const m of text.matchAll(inlineRe)) add(m[1], page.id, 'backtick');
    const bare = text.replace(inlineRe, ' ');
    for (const m of bare.matchAll(identRe)) add(m[1], page.id, 'symbol');
  }

  for (const rawKey of configKeys ?? []) {
    const term = normalizeTerm(rawKey);
    if (!term) continue;
    for (const page of pageList) {
      if (textContains(stripNoise(page.text), term)) add(term, page.id, 'config');
    }
  }

  return [...found.values()]
    .filter(rec => rec.appearsIn.size >= 2)
    .map(rec => ({ term: rec.term, appearsIn: [...rec.appearsIn].sort(), source: rec.source }))
    .sort((a, b) => cmpStr(a.term, b.term));
}
