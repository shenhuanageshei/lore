// lib/map.js —— P1 骨架：抽取器 → import 解析 → 模块聚合 → 拓扑 → 分层 → 入口 → 路线。
//
// 纪律（设计规格 §6 / 计划 §2）：
//   · 零 AI、零依赖：只用 Node 内置模块；判定与组装都是纯函数，I/O 收在边界（buildMap / writeMap）。
//   · 证据只到「文件 + 符号」，绝不写行号（2026-10-19 定案：带行号的锚点实测 100% 漂移）。
//   · 失败不静默：解析不到的 import 逐条进 unresolved；缓存损坏要降级重算并在 generated.cache.corrupt 可见。
//   · 模块粒度 = 源文件（规格 §6.1 的 map.json 例子里 module id 就是 lib/hook.js）；
//     deep 声明的跨 root 同基名文件合并成一个模块（源范围取并集，规格 §6.2 第 3 步）。
//     计划 §2.4 的人工抽查要求「lib/hook.js 的 downstream 含 lib/journal.js」——只有文件级模块才做得到，
//     所以非 deep 文件也各自成模块，而不是塌成一个 code_root 桶。
//
// 缓存：.lore/cache/extract.json，键 = 相对路径 + size + mtime + 抽取器版本；记录必须带齐
// t-30 的 bindings / calls 与 t-33 的 spawns（缺字段的旧记录按 miss 重算）。只重解析变过的文件。
//
// t-33（测试 ↔ 代码边）：顶层新增 tests[]（{ id, imports[], spawns[] }）。测试文件**不是模块**——
// 不进 modules / 拓扑 / 分层 / 路线；只把「测试 → 模块」的两种边抽出来供查询期判档
// （直接 = 静态 import；启发式 = 子进程入口的字面量路径，只认 spawn 系列调用的字符串参数）。
//
// t-31（文档 ↔ 代码边）：顶层新增 docs[]（{ id, title, modules[], symbols[], truncated }）。
// 文档发现与正文读取复用 lib/docs.js 的 docsExtractor（同一文档抽取只有一处实现），
// 匹配规则全在 lib/docmap.js 的纯函数里（模块 / 符号 / 段落 / 归属）；本文件只负责调用与落盘。
// docs **不进** .lore/cache/extract.json：91 篇全扫是毫秒级，进缓存反而要处理 mtime/size 之外的
// 内容变更（计划 §7.7 抽取规则 6）。old 缓存（缺 docs 能力的地图版本）由 CACHE_VERSION 升级按 miss
// 重算——绝不把「不知道有哪些文档」静默冒充成「docs: []」。
// CLI：node lib/map.js <loreDir>（缺省 .lore）。
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_MAP_LAYER_NAMES, parseConfigCodeRoots, parseConfigDeep, parseConfigMap } from './config.js';
import { docsExtractor } from './docs.js';
import { buildDocEdges } from './docmap.js';
import { CODE_EXT } from './source.js';

// S1/S2（t-30）：map 里新增 modules[].symbols / exports / imports / calls，
// 数据模型升级 → map version 2；抽取记录也多了 bindings / calls，缓存版本同步升级。
// t-28（2026-12-06）：modules[] 新增 loc（= 该模块所有 source 的行数之和），数据模型再升 1 位
// → map version 3；抽取记录多了 loc，抽取器版本与缓存版本同步升级（缺 loc 的旧记录按 miss 重算，
// 绝不把「不知道行数」当成 0 混过去）。
// t-33（2026-12-07）：map 新增顶层 tests[]（测试文件 → 模块的 imports / spawns 边），数据模型升 1 位
// → map version 4；抽取记录多了 spawns，抽取器 / 缓存版本同步升级——缺 spawns 的旧记录按 miss 重算，
// 绝不把「不知道有没有子进程入口」静默当成「没有」（那会让启发式档假装查过）。
// t-31（2026-12-08）：map 新增顶层 docs[]（文档 ↔ 代码的符号边），数据模型升 1 位 → map version 5。
// docs 不进抽取缓存（见文件头），但旧缓存来自没有 docs 能力的版本：抽取器 / 缓存版本同步升级，
// 让「缺 docs 的旧缓存」按 miss 全量重算，而不是拿旧记录假装新地图已经算过文档边。
export const MAP_VERSION = 5;
export const EXTRACTOR_VERSION = 'builtin-5';
export const CACHE_VERSION = 5;
export const TOUR_MAX_STEPS = 15;
// 层名默认值的唯一真源在 lib/config.js（parseConfigMap 也从这里取），避免两处漂移。
export const DEFAULT_LAYER_NAMES = DEFAULT_MAP_LAYER_NAMES;

const BACKTICK = String.fromCharCode(96);
const LAYER_KEYS = ['entry', 'middle', 'foundation'];
const ENTRY_NAME_RE = /^(index|main|app|server|cli|__main__)$/i;
const LANGUAGE_BY_EXT = new Map([
  ['.js', 'js'], ['.mjs', 'js'], ['.cjs', 'js'], ['.jsx', 'js'],
  ['.ts', 'ts'], ['.tsx', 'ts'],
  ['.py', 'python'], ['.go', 'go'], ['.rs', 'rust'], ['.java', 'java'],
]);

function cmpStr(a, b) { return a < b ? -1 : a > b ? 1 : 0; }
function posix(p) { return String(p).replaceAll('\\', '/'); }
function relPath(repoRoot, abs) { return posix(relative(repoRoot, abs)); }
function stripTrailingSlash(p) { return p.replace(/\/+$/, ''); }

function languageOf(path) {
  return LANGUAGE_BY_EXT.get(extname(String(path)).toLowerCase()) ?? null;
}

// 行数口径（t-28 的 modules[].loc）：按换行符计行，文件末尾的那个换行不额外算一行；空文件 = 0 行。
// 固定在这里而不是各消费者各算一遍——CLI / 反查 / 页面里的「行数」必须是同一个数。
function countLines(text) {
  const s = String(text);
  if (!s) return 0;
  let breaks = 0;
  for (let i = 0; i < s.length; i++) if (s.charCodeAt(i) === 10) breaks++;
  return s.charCodeAt(s.length - 1) === 10 ? breaks : breaks + 1;
}

// 仓库相对路径拼接（posix 语义）；跳出仓库上界 → null（调用方记 unresolved，不静默夹断）。
function joinRel(fromFile, spec) {
  const parts = dirname(fromFile).split('/').filter(p => p && p !== '.');
  for (const seg of String(spec).split('/')) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') {
      if (!parts.length) return null;
      parts.pop();
      continue;
    }
    parts.push(seg);
  }
  return parts.join('/');
}

// 裸包名归一：node:fs → fs；@scope/pkg/sub → @scope/pkg；react/jsx-runtime → react。
function packageOf(spec) {
  const s = String(spec).trim();
  if (s.startsWith('node:')) return s.slice(5);
  const segs = s.split('/');
  if (s.startsWith('@') && segs.length >= 2) return segs.slice(0, 2).join('/');
  return segs[0] || s;
}

// ---------- 轻量词法：去注释（保留字符串内容）/ 抹掉字符串与注释（保留换行） ----------

function stripComments(text) {
  let out = '';
  let i = 0;
  const n = text.length;
  while (i < n) {
    const c = text[i];
    const d = text[i + 1];
    if (c === '/' && d === '/') { while (i < n && text[i] !== '\n') { out += ' '; i++; } continue; }
    if (c === '/' && d === '*') {
      out += '  '; i += 2;
      while (i < n && !(text[i] === '*' && text[i + 1] === '/')) { out += text[i] === '\n' ? '\n' : ' '; i++; }
      if (i < n) { out += '  '; i += 2; }
      continue;
    }
    if (c === '"' || c === "'" || c === BACKTICK) {
      const q = c; out += c; i++;
      while (i < n) {
        const ch = text[i];
        if (ch === '\\') { out += ch; if (i + 1 < n) out += text[i + 1]; i += 2; continue; }
        if (ch === '\n' && q !== BACKTICK) { out += ch; i++; break; }   // 单行字符串未闭合 → 截断本行（正则字面量里的引号不得吞掉后文）
        out += ch; i++;
        if (ch === q) break;
      }
      continue;
    }
    out += c; i++;
  }
  return out;
}

function maskCode(text, options) {
  const opts = options ?? {};
  const quotes = opts.quotes ?? ['"', "'"];
  const hashComment = opts.hashComment === true;
  const tripleQuotes = opts.tripleQuotes === true;
  let out = '';
  let i = 0;
  const n = text.length;
  while (i < n) {
    const c = text[i];
    const d = text[i + 1];
    if (hashComment && c === '#') { while (i < n && text[i] !== '\n') { out += ' '; i++; } continue; }
    if (!hashComment && c === '/' && d === '/') { while (i < n && text[i] !== '\n') { out += ' '; i++; } continue; }
    if (!hashComment && c === '/' && d === '*') {
      out += '  '; i += 2;
      while (i < n && !(text[i] === '*' && text[i + 1] === '/')) { out += text[i] === '\n' ? '\n' : ' '; i++; }
      if (i < n) { out += '  '; i += 2; }
      continue;
    }
    if (quotes.includes(c)) {
      if (tripleQuotes && text[i + 1] === c && text[i + 2] === c) {
        out += c + c + c; i += 3;
        while (i < n && !(text[i] === c && text[i + 1] === c && text[i + 2] === c)) { out += text[i] === '\n' ? '\n' : ' '; i++; }
        if (i < n) { out += c + c + c; i += 3; }
        continue;
      }
      out += c; i++;
      while (i < n) {
        const ch = text[i];
        if (ch === '\\') { out += '  '; i += 2; continue; }
        if (ch === c) { out += c; i++; break; }
        if (ch === '\n' && c !== BACKTICK) { out += '\n'; i++; break; }   // 未闭合：按行内截断（保留换行与偏移），别吞掉后文
        out += ch === '\n' ? '\n' : ' '; i++;
      }
      continue;
    }
    out += c; i++;
  }
  return out;
}

function dedupeImports(imports) {
  const seen = new Set();
  const out = [];
  for (const imp of imports) {
    const specifier = String(imp.specifier ?? '').trim();
    if (!specifier) continue;
    const symbol = imp.symbol ?? 'import';
    const key = specifier + '\u0000' + symbol;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ specifier, symbol });
  }
  return out;
}

function dedupeBindings(bindings) {
  const seen = new Set();
  const out = [];
  for (const b of bindings ?? []) {
    if (!b || typeof b.from !== 'string' || !b.from) continue;
    const key = [b.from, b.specifier ?? '', b.localName ?? '', b.kind ?? ''].join('\u0000');
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ from: b.from, specifier: b.specifier ?? '*', localName: b.localName ?? null, kind: b.kind ?? 'named' });
  }
  return out;
}

// ---------- 内置抽取器（JS / TS / Python / Go / Rust / Java） ----------
// 契约：extract(text) → { imports: [{ specifier, symbol }], symbols: [{ name, kind }], exports: [name],
//                          bindings: [{ from, specifier, localName, kind }], calls: [{ name, localName, kind }],
//                          spawns: ["lib/x.js"]（t-33：子进程入口字面量，非 JS/TS 恒为空） }
// symbol = 该 import 的归属符号（顶层 import 记 'import'）；证据只带「符号 @ 文件」，不带行号。

// 在「抹掉字符串内容」的文本上找 import / require / export 的**关键字位置**：
// 字符串里写的 import 语句会随内容一起被抹成空格，不会制造假边 / 假 unresolved
// （2026-12-04 P1 评审）。specifier 仍从原文同偏移取回（两份文本长度与换行一一对应）。
function quotedSpecifierAt(masked, text, openIndex) {
  const quote = masked[openIndex];
  let i = openIndex + 1;
  while (i < masked.length && masked[i] !== quote) i++;
  if (i >= masked.length) return null;                  // 未闭合（按行内截断）→ 不编造 specifier
  return text.slice(openIndex + 1, i);
}

const JS_IMPORT_PATTERNS = [
  /(?:^|[;}\s])import\s+(?:[^'"]*?\s+from\s+)?(['"])/g,
  /(?:^|[;}\s])import\s*\(\s*(['"])/g,
  /(?:^|[;}\s])require\s*\(\s*(['"])/g,
  /(?:^|[;}\s])export\s+(?:type\s+)?(?:\*|\{[^}]*\})\s+from\s+(['"])/g,
  /(?:^|[;}\s])export\s+(?:type\s+)?\*\s+as\s+[A-Za-z_$][\w$]*\s+from\s+(['"])/g,
];

// ---------- S2：import 绑定与调用点（t-30） ----------
// 绑定形状（抽取期 from = 原始模块 specifier；buildMap 再解析成仓库相对文件）：
//   { from, specifier, localName, kind }
// kind ∈ default | named | namespace | dynamic | side-effect（别名 = named 且 localName ≠ specifier）。
// 调用形状（无行号）：{ name, localName, kind }，kind ∈ call | method | construct。
// 只做词法级抽取：解析不到绑定的调用不进入索引（lib/symbols.js 再做精确归属），
// 非 JS/TS 语言不抽调用点（降级为「只统计导入关系」）。
//
// INVARIANT(t-30 调用点归属): 「只统计能解析到本仓绑定的调用」这一策略在三个层各实现一次——
//   ① 抽取层 = 本函数 filterResolvedCalls；② 投影层 = buildMap 的 calls 投影段；
//   ③ 归属层 = lib/symbols.js 的「调用点归属」段。三处必须同口径：任何一处放宽 / 收紧
//   （例如新增一种可解析的绑定形态）都必须三处同步，否则 map 与反向索引会各说各话。
//   这是已知漂移风险点（计划 §7.1 风险表），②③ 处写 INVARIANT-ref 引用本条。
const JS_CALL_KEYWORDS = new Set([
  'if', 'for', 'while', 'do', 'switch', 'case', 'catch', 'finally', 'try', 'else',
  'return', 'throw', 'typeof', 'instanceof', 'void', 'delete', 'yield', 'await',
  'function', 'class', 'new', 'super', 'this', 'import', 'export', 'require', 'async',
  'let', 'const', 'var', 'of', 'in', 'with', 'debugger', 'extends', 'static', 'get', 'set',
  'from', 'as', 'default',
]);

function parseImportClause(raw) {
  const out = [];
  let text = String(raw ?? '').trim().replace(/^type\s+/, '');
  if (!text) return out;
  const brace = text.match(/\{([\s\S]*)\}/);
  if (brace) {
    text = (text.slice(0, brace.index) + ' ' + text.slice(brace.index + brace[0].length)).trim();
    for (const rawPart of brace[1].split(',')) {
      const part = rawPart.trim().replace(/^type\s+/, '');
      if (!part) continue;
      const segs = part.split(/\s+as\s+/);
      const specifier = (segs[0] ?? '').trim();
      const localName = (segs[1] ?? specifier).trim();
      if (!/^[A-Za-z_$][\w$]*$/.test(specifier) || !/^[A-Za-z_$][\w$]*$/.test(localName)) continue;
      out.push({ specifier, localName, kind: 'named' });
    }
  }
  const ns = text.match(/\*\s+as\s+([A-Za-z_$][\w$]*)/);
  if (ns) out.push({ specifier: '*', localName: ns[1], kind: 'namespace' });
  const defPart = text.replace(/\*\s+as\s+[A-Za-z_$][\w$]*/, '')
    .replace(/^\s*,/, '').replace(/,\s*$/, '').trim();
  if (/^[A-Za-z_$][\w$]*$/.test(defPart)) out.push({ specifier: 'default', localName: defPart, kind: 'default' });
  return out;
}

function extractJsBindings(text, masked) {
  const out = [];
  const seen = new Set();
  const add = (from, binding) => {
    if (!from || !binding || !binding.specifier || !binding.kind) return;
    const key = [from, binding.specifier, binding.localName ?? '', binding.kind].join('\u0000');
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ from, ...binding });
  };

  // import <clause> from '<specifier>'（default / named / alias / namespace 都在 clause 里）
  for (const m of masked.matchAll(/(?:^|[;}\s])import\s+(?!\()([^'"`()]*?)\s+from\s+(['"])/g)) {
    const from = quotedSpecifierAt(masked, text, m.index + m[0].length - 1);
    if (!from) continue;
    for (const binding of parseImportClause(m[1])) add(from, binding);
  }
  // 副作用 import：import '<specifier>'
  for (const m of masked.matchAll(/(?:^|[;}\s])import\s+(['"])/g)) {
    const from = quotedSpecifierAt(masked, text, m.index + m[0].length - 1);
    if (from) add(from, { specifier: '*', localName: null, kind: 'side-effect' });
  }
  // re-export：export { a as b } from '<specifier>'
  for (const m of masked.matchAll(/(?:^|[;}\s])export\s+(?:type\s+)?\{([^}]*)\}\s*from\s+(['"])/g)) {
    const from = quotedSpecifierAt(masked, text, m.index + m[0].length - 1);
    if (!from) continue;
    for (const rawPart of m[1].split(',')) {
      const part = rawPart.trim().replace(/^type\s+/, '');
      if (!part) continue;
      const segs = part.split(/\s+as\s+/);
      const specifier = (segs[0] ?? '').trim();
      const localName = (segs[1] ?? specifier).trim();
      if (!/^[A-Za-z_$][\w$]*$/.test(specifier) || !/^[A-Za-z_$][\w$]*$/.test(localName)) continue;
      add(from, { specifier, localName, kind: 'named' });
    }
  }
  // 动态 import：const m = await import('<specifier>') 先记本地名，随后裸 import('<specifier>') 不重复记。
  for (const m of masked.matchAll(/(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:await\s+)?import\s*\(\s*(['"])/g)) {
    const from = quotedSpecifierAt(masked, text, m.index + m[0].length - 1);
    if (!from) continue;
    add(from, { specifier: '*', localName: m[1], kind: 'dynamic' });
  }
  for (const m of masked.matchAll(/(?:^|[^.\w$])import\s*\(\s*(['"])/g)) {
    const importIndex = m.index + m[0].indexOf('import');
    const before = masked.slice(Math.max(0, importIndex - 24), importIndex);
    if (/=\s*(?:await\s+)?$/.test(before)) continue;          // 已由上面的「本地名绑定」记录
    const from = quotedSpecifierAt(masked, text, m.index + m[0].length - 1);
    if (from) add(from, { specifier: '*', localName: null, kind: 'dynamic' });
  }
  return out;
}

// 从调用左括号扫到配对的右括号；抹掉字符串/注释后的文本让括号计数基本可信。
function closingParenAt(masked, openIndex) {
  let depth = 0;
  for (let i = openIndex; i < masked.length; i++) {
    const ch = masked[i];
    if (ch === '(') depth++;
    else if (ch === ')') { depth--; if (depth === 0) return i; }
  }
  return -1;
}

// ---------- t-33：子进程入口（spawns） ----------
// 只从 spawn / spawnSync / exec / execSync / execFile / execFileSync（Node child_process 的全部
// 六个子进程 API）的**字符串参数字面量**里提取 lib/<path>.js 形态的入口（计划 §7.6）：
//   · 注释里的调用不算（stripComments 先去掉注释；被抹成空格的偏移也不满足下面的 '(' 检查）；
//   · 普通字符串里的「看起来像 spawn」的文本不算（同一条 masked 检查）；
//   · path.join(...) / 模板字符串等**动态拼接一律不算**——宁可漏、不可误判（验收 2c 要求 notes 明示该局限）；
//     反引号模板串整类不取（既能拼接也是常见动态形态，放过它会制造假入口）。
// 边界（t-33 评审修复）：裸 exec 与 RegExp.prototype.exec 同名——/x/.exec('lib/a.js') 会被词法
// 命中成子进程调用；命中处回看，若它是正则字面量的成员调用（'.' 之前是正则字面量结尾）则跳过。
const SPAWN_CALL_RE = /\b(spawnSync|spawn|execSync|execFileSync|execFile|exec)\s*\(/g;
const STRING_LITERAL_RE = /'((?:\\.|[^'\\\n])*)'|"((?:\\.|[^"\\\n])*)"/g;
// 路径归一后取「lib/…js」尾段：'./lib/cli.js' / '../lib/cli.js' / 'lib/sub/x.js' 都归位到 lib 段。
const SPAWN_LITERAL_RE = /(?:^|\/)(lib\/[A-Za-z0-9_.\-\/]+\.js)$/;

// 命中名是裸 exec，且它是**正则字面量的成员调用**（RegExp.prototype.exec）→ true。
//   '/x/.exec('      ：名字前一个非空白字符是 '.'，'.' 前是 '/'（正则字面量结尾）；
//   '/x/gi.exec('    ：'.' 前是 flags（gi），再往前才是 '/'——同样跳过；
//   cp.exec('…')     ：'.' 前是标识符（cp）而不是 '/'——保留（成员形态是正当的子进程调用）；
//   exec('…')        ：名字前不是成员运算符——保留。
function isRegexExecCall(text, nameIndex) {
  let i = nameIndex - 1;
  while (i >= 0 && /\s/.test(text[i])) i--;              // 名字前的空白
  if (text[i] === '/') return true;                       // 直接贴着正则字面量结尾（防御性分支）
  if (text[i] !== '.') return false;                      // 不是成员调用 → 子进程 exec
  i--;
  while (i >= 0 && /[a-z]/i.test(text[i])) i--;           // 跳过正则 flags（gi / dgimsuvy …）
  while (i >= 0 && /\s/.test(text[i])) i--;
  return i >= 0 && text[i] === '/';
}

function spawnPathFromLiteral(raw) {
  // 字符串字面量里的转义反斜杠（'lib\\cli.js' 的原文）归一成 '/' 后会留下连续斜杠——
  // 压成一个再查表，否则 lib//cli.js 永远命中不了模块 id（t-33 评审边界修复）。
  const text = String(raw).replaceAll('\\', '/').replace(/\/{2,}/g, '/');
  const m = text.match(SPAWN_LITERAL_RE);
  return m ? m[1] : null;
}

function extractSpawnPaths(text) {
  const out = new Set();
  const stripped = stripComments(text);                    // 去注释、保留字符串内容
  const masked = maskCode(text, { quotes: ['"', "'", BACKTICK] });   // 抹掉字符串与注释，抵消括号计数
  for (const m of stripped.matchAll(SPAWN_CALL_RE)) {
    const openIndex = m.index + m[0].length - 1;
    if (masked[openIndex] !== '(') continue;               // 命中的是字符串 / 注释里的文本，不是真调用
    if (m[1] === 'exec' && isRegexExecCall(stripped, m.index)) continue;   // /x/.exec(...) 不是子进程调用
    const closeIndex = closingParenAt(masked, openIndex);
    if (closeIndex < 0) continue;                          // 括号没闭合：不猜（宁可漏）
    const argsText = stripped.slice(openIndex + 1, closeIndex);
    for (const literal of argsText.matchAll(STRING_LITERAL_RE)) {
      const value = literal[1] ?? literal[2];
      if (value === undefined) continue;
      const path = spawnPathFromLiteral(value);
      if (path) out.add(path);
    }
  }
  return [...out].sort();
}

function extractJsCalls(masked) {
  const out = [];
  const seen = new Set();
  const add = (name, localName, kind) => {
    if (!name) return;
    const key = [name, localName, kind].join('\u0000');
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ name, localName, kind });
  };
  for (const m of masked.matchAll(/\bnew\s+([A-Za-z_$][\w$]*)\s*\(/g)) add(m[1], m[1], 'construct');
  for (const m of masked.matchAll(/\b([A-Za-z_$][\w$]*)\s*\.\s*([A-Za-z_$][\w$]*)\s*\(/g)) {
    if (JS_CALL_KEYWORDS.has(m[1])) continue;
    add(m[2], m[1] + '.' + m[2], 'method');
  }
  for (const m of masked.matchAll(/\b([A-Za-z_$][\w$]*)\s*\(/g)) {
    if (JS_CALL_KEYWORDS.has(m[1])) continue;
    const idx = m.index;
    const before = masked.slice(Math.max(0, idx - 24), idx);
    if (/\.\s*$/.test(before)) continue;                       // 成员调用已由 method 规则记录
    if (/\bnew\s+$/.test(before)) continue;                    // 构造调用已由 construct 规则记录
    if (/function\s*\*?\s*$/.test(before) || /\bclass\s+$/.test(before)) continue;
    const close = closingParenAt(masked, idx + m[0].length - 1);
    if (close >= 0 && /^\s*\{/.test(masked.slice(close + 1, close + 40))) continue;  // 方法/函数定义，不是调用
    add(m[1], m[1], 'call');
  }
  return out;
}

// 只保留「解析得到绑定」的调用（设计 §7.1 风险对策）：本地顶层符号、具名/默认导入、
// 命名空间/动态导入的成员调用。console.log / arr.map 这类未绑定到本仓符号的调用不进 map——
// 它们既不是反向引用，也会让 map.json 无谓膨胀。
function filterResolvedCalls(calls, bindings, symbols) {
  const localNames = new Set((symbols ?? []).map(s => s && s.name).filter(Boolean));
  const bindingKinds = new Map();
  for (const b of bindings ?? []) {
    if (b && typeof b.localName === 'string' && b.localName) bindingKinds.set(b.localName, b.kind);
  }
  return (calls ?? []).filter(c => {
    if (!c || !c.name) return false;
    if (c.kind === 'method') {
      const dot = String(c.localName ?? '').lastIndexOf('.');
      if (dot <= 0) return false;
      const kind = bindingKinds.get(String(c.localName).slice(0, dot));
      return kind === 'namespace' || kind === 'dynamic';
    }
    const kind = bindingKinds.get(c.name);
    if (kind === 'named' || kind === 'default') return true;
    return localNames.has(c.name);
  });
}

function extractJs(text, options) {
  const types = Boolean(options && options.types);
  const masked = maskCode(text, { quotes: ['"', "'", BACKTICK] });
  const imports = [];
  for (const re of JS_IMPORT_PATTERNS) {
    for (const m of masked.matchAll(re)) {
      const specifier = quotedSpecifierAt(masked, text, m.index + m[0].length - 1);
      if (specifier) imports.push({ specifier, symbol: 'import' });
    }
  }
  const bindings = extractJsBindings(text, masked);

  const symbols = [];
  const exports = new Set();
  const seen = new Set();
  const addSymbol = (name, kind, isExport) => {
    if (!name) return;
    const key = kind + ':' + name;
    if (!seen.has(key)) { seen.add(key); symbols.push({ name, kind }); }
    if (isExport) exports.add(name);
  };
  for (const m of masked.matchAll(/^(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)/gm)) addSymbol(m[1], 'function', /^export/.test(m[0]));
  for (const m of masked.matchAll(/^(?:export\s+)?(?:default\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/gm)) addSymbol(m[1], 'class', /^export/.test(m[0]));
  for (const m of masked.matchAll(/^(?:export\s+)?(const|let|var)\s+([A-Za-z_$][\w$]*)\s*=/gm)) addSymbol(m[2], m[1], /^export/.test(m[0]));
  if (types) for (const m of masked.matchAll(/^(?:export\s+)?(?:declare\s+)?(?:interface|type|enum)\s+([A-Za-z_$][\w$]*)/gm)) addSymbol(m[1], 'type', /^export/.test(m[0]));
  for (const m of masked.matchAll(/^export\s+(?:type\s+)?\{([^}]*)\}/gm)) {
    for (const part of m[1].split(',')) {
      const segs = part.trim().replace(/^type\s+/, '').split(/[ \t]+as[ \t]+/);
      const name = segs[segs.length - 1].trim();
      if (name && /^[A-Za-z_$][\w$]*$/.test(name)) exports.add(name);
    }
  }
  // 默认导出：具名 function/class 已由上面的声明规则计入 exports；这里补 'default' 标记与
  // export default <标识符> / export * as ns from 两种形态（再导出也只是导出名，不编造定义）。
  for (const m of masked.matchAll(/^export\s+default\b/gm)) exports.add('default');
  for (const m of masked.matchAll(/^export\s+default\s+([A-Za-z_$][\w$]*)\s*;?\s*$/gm)) exports.add(m[1]);
  for (const m of masked.matchAll(/^export\s*\*\s*as\s+([A-Za-z_$][\w$]*)\s+from/gm)) exports.add(m[1]);

  // 默认导出归属（t-30 评审）：只记录「确实绑定到本文件顶层具名符号」的默认导出——
  // `export default function/class <name>` 或 `export default <标识符>`（且该标识符是本文件顶层符号）。
  // 匿名默认导出 / `export default <表达式>` / 再导出默认值一律记 null：
  // 宁可让默认导入不归属任何符号，也不许把旁边的具名导出猜成默认导出的目标。
  const defaultCandidates = new Set();
  for (const m of masked.matchAll(/^export\s+default\s+(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)/gm)) {
    defaultCandidates.add(m[1]);
  }
  for (const m of masked.matchAll(/^export\s+default\s+(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/gm)) {
    defaultCandidates.add(m[1]);
  }
  for (const m of masked.matchAll(/^export\s+default\s+([A-Za-z_$][\w$]*)\s*;?\s*$/gm)) {
    if (symbols.some(s => s && s.name === m[1])) defaultCandidates.add(m[1]);
  }
  const defaultExport = defaultCandidates.size === 1 ? [...defaultCandidates][0] : null;

  const calls = filterResolvedCalls(extractJsCalls(masked), bindings, symbols);
  // spawns（t-33）：测试文件里的子进程入口字面量——只对 JS/TS 有意义；其它语言一律空数组。
  const spawns = extractSpawnPaths(text);
  return { imports: dedupeImports(imports), bindings, symbols, exports: [...exports].sort(), defaultExport, calls, spawns };
}

// Python：from-import 抽到「导入名 → 本地名」的符号级绑定（含 as 别名），
// import 抽成命名空间绑定；调用点不抽（非 JS/TS，索引里标 degraded）。
function pythonImportParts(raw) {
  const cleaned = String(raw ?? '').trim().replace(/^\(/, '').replace(/\)$/, '');
  const out = [];
  for (const rawPart of cleaned.split(',')) {
    const part = rawPart.trim();
    if (!part || part === '*') continue;
    const m = part.match(/^([A-Za-z_]\w*)(?:\s+as\s+([A-Za-z_]\w*))?$/);
    if (!m) continue;
    out.push({ name: m[1], localName: m[2] ?? m[1] });
  }
  return out;
}

// 已知轻量词法限制（计划 §7.1 风险表登记，不做修复）：跨行 `from x import (\n a,\n b\n)`
// 不抽绑定——本抽取器逐行匹配，括号跨行时 clause 只剩一个 `(`（同一行的单行括号形式仍支持）。
// 这是「轻量词法」的已知边界：不猜、不补，调用点本就因非 JS/TS 而降级为未知。
function extractPython(text) {
  const masked = maskCode(text, { hashComment: true, tripleQuotes: true });
  const lines = masked.split('\n');
  const imports = [];
  const bindings = [];
  const symbols = [];
  const seen = new Set();
  const addSymbol = (name, kind) => {
    if (!name || seen.has(name)) return;
    seen.add(name);
    symbols.push({ name, kind });
  };
  let scope = null;
  let scopeIndent = -1;
  for (const line of lines) {
    const indent = line.match(/^[ \t]*/)[0].length;
    // 出了上层 def/class 的缩进范围 → 不再把 import 归给那个符号
    if (scope !== null && line.trim() !== '' && indent <= scopeIndent
      && !/^[ \t]*(?:async[ \t]+)?def[ \t]+/.test(line) && !/^[ \t]*class[ \t]+/.test(line)) {
      scope = null;
    }
    const defM = line.match(/^([ \t]*)(?:async[ \t]+)?def[ \t]+(\w+)/);
    if (defM) { scope = defM[2]; scopeIndent = defM[1].length; addSymbol(defM[2], 'function'); continue; }
    const clsM = line.match(/^([ \t]*)class[ \t]+(\w+)/);
    if (clsM) { scope = clsM[2]; scopeIndent = clsM[1].length; addSymbol(clsM[2], 'class'); continue; }
    const constM = line.match(/^([A-Za-z_]\w*)\s*=/);
    if (constM) addSymbol(constM[1], 'const');

    const symbol = scope ?? 'import';
    const fromM = line.match(/^[ \t]*from[ \t]+(\.*[A-Za-z_][\w.]*|\.+)[ \t]+import[ \t]+(.+)$/);
    if (fromM) {
      const moduleRaw = fromM[1];
      const parts = pythonImportParts(fromM[2]);
      if (/^\.+$/.test(moduleRaw)) {
        for (const p of parts) {
          const target = moduleRaw + p.name;
          imports.push({ specifier: target, symbol });
          bindings.push({ from: target, specifier: p.name, localName: p.localName, kind: 'named' });
        }
      } else {
        imports.push({ specifier: moduleRaw, symbol });
        for (const p of parts) {
          bindings.push({ from: moduleRaw, specifier: p.name, localName: p.localName, kind: 'named' });
        }
      }
      continue;
    }
    const impM = line.match(/^[ \t]*import[ \t]+(.+)$/);
    if (impM) {
      for (const rawPart of impM[1].split(',')) {
        const part = rawPart.trim();
        const m = part.match(/^([A-Za-z_][\w.]*)(?:\s+as\s+([A-Za-z_]\w*))?$/);
        if (!m) continue;
        imports.push({ specifier: m[1], symbol });
        bindings.push({ from: m[1], specifier: '*', localName: m[2] ?? m[1].split('.')[0], kind: 'namespace' });
      }
    }
  }
  return { imports: dedupeImports(imports), bindings: dedupeBindings(bindings), symbols, exports: [], calls: [], spawns: [] };
}

function extractGo(text) {
  const code = stripComments(text);
  const masked = maskCode(text, { quotes: ['"', BACKTICK] });
  const imports = [];
  for (const m of code.matchAll(/^import[ \t]+\(([\s\S]*?)\)/gm)) {
    for (const s of m[1].matchAll(/"([^"]+)"/g)) imports.push({ specifier: s[1], symbol: 'import' });
  }
  for (const m of code.matchAll(/^import[ \t]+(?:\w+[ \t]+|_[ \t]+|\.[ \t]+)?"([^"]+)"/gm)) imports.push({ specifier: m[1], symbol: 'import' });
  const symbols = [];
  for (const m of masked.matchAll(/^func[ \t]+(?:\([^)]*\)[ \t]+)?(\w+)/gm)) symbols.push({ name: m[1], kind: 'function' });
  for (const m of masked.matchAll(/^type[ \t]+(\w+)/gm)) symbols.push({ name: m[1], kind: 'type' });
  for (const m of masked.matchAll(/^(?:var|const)[ \t]+(\w+)/gm)) symbols.push({ name: m[1], kind: 'const' });
  return { imports: dedupeImports(imports), bindings: [], symbols, exports: [], calls: [], spawns: [] };
}

function extractRust(text) {
  const masked = maskCode(text, { quotes: ['"', "'"] });
  const imports = [];
  for (const m of masked.matchAll(/^[ \t]*mod[ \t]+(\w+)[ \t]*;/gm)) imports.push({ specifier: 'mod:' + m[1], symbol: 'import' });
  for (const m of masked.matchAll(/^[ \t]*extern[ \t]+crate[ \t]+(\w+)[ \t]*;/gm)) imports.push({ specifier: 'extern:' + m[1], symbol: 'import' });
  for (const m of masked.matchAll(/^[ \t]*use[ \t]+([^;]+);/gm)) {
    const path = m[1].split('{')[0].replace(/[ \t]+as[ \t]+\w+$/, '').trim();
    if (path) imports.push({ specifier: 'use:' + path, symbol: 'import' });
  }
  const symbols = [];
  const patterns = [
    [/^(?:pub(?:\([^)]*\))?[ \t]+)?(?:async[ \t]+)?fn[ \t]+(\w+)/gm, 'function'],
    [/^(?:pub(?:\([^)]*\))?[ \t]+)?struct[ \t]+(\w+)/gm, 'type'],
    [/^(?:pub(?:\([^)]*\))?[ \t]+)?enum[ \t]+(\w+)/gm, 'type'],
    [/^(?:pub(?:\([^)]*\))?[ \t]+)?trait[ \t]+(\w+)/gm, 'type'],
    [/^(?:pub(?:\([^)]*\))?[ \t]+)?(?:const|static)[ \t]+(\w+)/gm, 'const'],
  ];
  for (const [re, kind] of patterns) for (const m of masked.matchAll(re)) symbols.push({ name: m[1], kind });
  return { imports: dedupeImports(imports), bindings: [], symbols, exports: [], calls: [], spawns: [] };
}

function extractJava(text) {
  const masked = maskCode(text, { quotes: ['"', "'"] });
  const imports = [];
  for (const m of masked.matchAll(/^[ \t]*import[ \t]+(?:static[ \t]+)?([\w.]+?)(\.\*)?[ \t]*;/gm)) {
    imports.push({ specifier: m[1] + (m[2] ?? ''), symbol: 'import' });
  }
  const symbols = [];
  for (const m of masked.matchAll(/^[ \t]*(?:(?:public|protected|private|abstract|final|static|sealed)[ \t]+)*(class|interface|enum|record)[ \t]+(\w+)/gm)) {
    symbols.push({ name: m[2], kind: m[1] === 'class' ? 'class' : 'type' });
  }
  return { imports: dedupeImports(imports), bindings: [], symbols, exports: [], calls: [], spawns: [] };
}

export const builtinExtractors = {
  js: text => extractJs(text, { types: false }),
  ts: text => extractJs(text, { types: true }),
  python: extractPython,
  go: extractGo,
  rust: extractRust,
  java: extractJava,
};

// 抽取器接口：extract(absPath) → { extractor, language, extracted, imports, symbols, exports, defaultExport, bindings, calls }
// 抽不出的语言 extracted:false —— 只保留文件级依赖（模块身份），不编造 import 边。
// defaultExport = 默认导出确实绑定到的本文件顶层具名符号（否则 null）；默认导入的归属只认它，不猜。
// bindings（符号级 import 绑定）与 calls（调用点）是 t-30 新增字段：缓存记录必须带齐，
// 旧缓存（缺这两个字段）在 extractAll 里按 miss 重算，绝不假装命中。
export function extractFile(absPath) {
  const language = languageOf(absPath);
  // loc 对**所有**文件都要算（含没有抽取器的语言）：它是「这个文件多少行」的事实，
  // 不该因为「抽不出符号」就变成 0（那会让模块行数统计静默少一块）。
  const text = readFileSync(absPath, 'utf8');
  const loc = countLines(text);
  if (!language) {
    return { extractor: EXTRACTOR_VERSION, language: null, extracted: false, loc, imports: [], symbols: [], exports: [], defaultExport: null, bindings: [], calls: [], spawns: [] };
  }
  const parsed = builtinExtractors[language](text);
  return {
    extractor: EXTRACTOR_VERSION,
    language,
    extracted: true,
    loc,
    imports: parsed.imports ?? [],
    symbols: parsed.symbols ?? [],
    exports: parsed.exports ?? [],
    // 默认导出仅 JS/TS 抽取器给出；其它语言没有这个概念（保持 null，不编造）。
    defaultExport: typeof parsed.defaultExport === 'string' && parsed.defaultExport ? parsed.defaultExport : null,
    bindings: dedupeBindings(parsed.bindings),
    calls: parsed.calls ?? [],
    // spawns（t-33）：子进程入口字面量；非 JS/TS 抽取器恒为空数组（不编造），
    // 缓存记录必须带这个字段——缺它按 miss 重算（见 CACHE_RECORD_ARRAYS）。
    spawns: Array.isArray(parsed.spawns) ? parsed.spawns.filter(p => typeof p === 'string' && p) : [],
  };
}

// ---------- import 解析 ----------

function readGoModule(repoRoot) {
  if (!repoRoot) return null;
  try {
    const text = readFileSync(join(repoRoot, 'go.mod'), 'utf8');
    const m = text.match(/^module[ \t]+(\S+)/m);
    return m ? m[1].trim() : null;
  } catch { return null; }
}

const RUST_STD = new Set(['std', 'core', 'alloc', 'proc_macro', 'test']);

// kind: 'files'（模块边）/ 'external'（第三方包）/ 'asset'（真实存在但不是模块，
// 如 .json / .css 数据资产）/ 'unresolved'（真找不到）。
// asset 不计入 unresolved、也不建边（2026-12-04 P1 评审：.json 引用不得污染 unresolved）。
function resolveJsLike(from, spec, known, fileExists) {
  if (!spec.startsWith('.')) return { kind: 'external', package: packageOf(spec) };
  const base = joinRel(from, spec);
  if (base === null) return { kind: 'unresolved', reason: '跳出了仓库范围' };
  const probe = rel => {
    if (known.has(rel)) return { kind: 'files', files: [rel] };
    if (fileExists(rel)) return { kind: 'asset' };
    return null;
  };
  for (const ext of ['', '.js', '.mjs', '.cjs', '.jsx', '.ts', '.tsx', '.json']) {
    const hit = probe(base + ext);
    if (hit) return hit;
  }
  for (const ext of ['.js', '.mjs', '.cjs', '.jsx', '.ts', '.tsx', '.json']) {
    const hit = probe(base + '/index' + ext);
    if (hit) return hit;
  }
  return { kind: 'unresolved', reason: '找不到对应文件' };
}

function resolvePython(from, spec, known) {
  if (spec.startsWith('.')) {
    const m = spec.match(/^(\.+)([\s\S]*)$/);
    const level = m[1].length;
    const rest = m[2].replaceAll('.', '/');
    const parts = dirname(from).split('/').filter(p => p && p !== '.');
    for (let i = 1; i < level; i++) {
      if (!parts.length) return { kind: 'unresolved', reason: '相对 import 跳出了仓库范围' };
      parts.pop();
    }
    const base = [...parts, ...(rest ? rest.split('/') : [])].join('/');
    for (const cand of [base + '.py', base + '/__init__.py']) if (known.has(cand)) return { kind: 'files', files: [cand] };
    return { kind: 'unresolved', reason: '找不到对应文件' };
  }
  // 绝对 import：在本仓库已知文件里按后缀匹配；匹配不到按第三方记（Python 无法只靠文本区分）。
  const path = spec.replaceAll('.', '/');
  const matches = [];
  for (const p of known) {
    if (!p.endsWith('.py')) continue;
    if (p === path + '.py' || p.endsWith('/' + path + '.py')) matches.push(p);
    else if (p === path + '/__init__.py' || p.endsWith('/' + path + '/__init__.py')) matches.push(p);
  }
  if (matches.length === 1) return { kind: 'files', files: matches };
  if (matches.length > 1) return { kind: 'unresolved', reason: '多个候选文件: ' + matches.slice().sort().join(', ') };
  return { kind: 'external', package: packageOf(spec) };
}

function resolveGo(from, spec, known, goModule) {
  if (!goModule) return { kind: 'unresolved', reason: '找不到 go.mod，无法解析模块路径' };
  if (!spec.startsWith(goModule + '/')) return { kind: 'external', package: packageOf(spec) };
  const dir = spec.slice(goModule.length + 1);
  const files = [...known].filter(p => p.endsWith('.go') && p.startsWith(dir + '/')).sort();
  if (!files.length) return { kind: 'unresolved', reason: '找不到对应目录' };
  return { kind: 'files', files };
}

function crateRootParts(from) {
  const parts = from.split('/');
  const i = parts.indexOf('src');
  return i >= 0 ? parts.slice(0, i + 1) : parts.slice(0, 1);
}

function resolveRust(from, spec, known) {
  if (spec.startsWith('extern:')) return { kind: 'external', package: spec.slice(7) };
  if (spec.startsWith('mod:')) {
    const base = joinRel(from, './' + spec.slice(4));
    for (const cand of [base + '.rs', base + '/mod.rs']) if (known.has(cand)) return { kind: 'files', files: [cand] };
    return { kind: 'unresolved', reason: '找不到对应文件' };
  }
  const raw = spec.replace(/^use:/, '').trim();
  const segs = raw.split('::').map(s => s.trim()).filter(Boolean);
  if (!segs.length) return { kind: 'unresolved', reason: '空的 use 路径' };
  let baseParts;
  if (segs[0] === 'crate') { baseParts = crateRootParts(from); segs.shift(); }
  else if (segs[0] === 'super') {
    segs.shift();
    baseParts = dirname(from).split('/').filter(p => p && p !== '.');
    if (baseParts.length) baseParts.pop();
  } else if (segs[0] === 'self') {
    segs.shift();
    baseParts = dirname(from).split('/').filter(p => p && p !== '.');
  } else if (RUST_STD.has(segs[0])) return { kind: 'external', package: segs[0] };
  else baseParts = crateRootParts(from);
  for (let n = segs.length; n >= 1; n--) {
    const rel = [...baseParts, ...segs.slice(0, n)].join('/');
    for (const cand of [rel + '.rs', rel + '/mod.rs']) if (cand && known.has(cand)) return { kind: 'files', files: [cand] };
  }
  return { kind: 'unresolved', reason: '找不到对应文件' };
}

function resolveJava(from, spec, known) {
  const wildcard = spec.endsWith('.*');
  const cleaned = wildcard ? spec.slice(0, -2) : spec;
  const parts = cleaned.split('.').filter(Boolean);
  if (parts.length === 0) return { kind: 'unresolved', reason: '空的 import 路径' };
  if (/^(java|javax|jdk|sun|com\.sun|org\.w3c|org\.xml)\./.test(cleaned) || /^(java|javax|jdk|sun)$/.test(cleaned)) {
    return { kind: 'external', package: parts[0] };
  }
  if (wildcard) {
    const dir = parts.join('/');
    const files = [...known].filter(p => p.endsWith('.java') && p.startsWith(dir + '/')).sort();
    if (files.length) return { kind: 'files', files };
    return { kind: 'unresolved', reason: '找不到对应目录' };
  }
  for (let n = parts.length; n >= 1; n--) {           // static import 的成员段逐层回退到类
    const path = parts.slice(0, n).join('/');
    const hit = [...known].find(f => f.endsWith('/' + path + '.java'));
    if (hit) return { kind: 'files', files: [hit] };
  }
  return { kind: 'unresolved', reason: '找不到对应文件' };
}

function resolveOne(from, spec, language, known, goModule, fileExists) {
  switch (language) {
    case 'js': case 'ts': return resolveJsLike(from, spec, known, fileExists);
    case 'python': return resolvePython(from, spec, known);
    case 'go': return resolveGo(from, spec, known, goModule);
    case 'rust': return resolveRust(from, spec, known);
    case 'java': return resolveJava(from, spec, known);
    default: return { kind: 'unresolved', reason: '没有该语言的抽取器' };
  }
}

// resolveImports(files, repoRoot) → { edges, unresolved, external }
//   files = [{ path, imports: [{ specifier, symbol }] }]（仓库相对 posix 路径）
//   edges: [{ from, to, specifier, symbol }]（文件级；目录目标展开成该目录下的已知文件）
//   unresolved: [{ file, specifier, reason }] —— 逐条记录，绝不静默丢弃
//   external: [{ file, specifier, package, symbol }]
export function resolveImports(files, repoRoot) {
  const list = (files ?? [])
    .filter(f => f && typeof f.path === 'string')
    .map(f => ({ path: posix(f.path), imports: f.imports ?? [] }))
    .sort((a, b) => cmpStr(a.path, b.path));
  const known = new Set(list.map(f => f.path));
  const goModule = readGoModule(repoRoot);
  // 只有「真实存在的普通文件」才可能被当成非模块资产；目录不算（目录靠 index 折叠）。
  const fileExists = repoRoot
    ? rel => { try { return statSync(join(repoRoot, rel)).isFile(); } catch { return false; } }
    : () => false;
  const edges = [];
  const unresolved = [];
  const external = [];
  const edgeSeen = new Set();
  for (const f of list) {
    const language = languageOf(f.path);
    if (!language) continue;
    for (const imp of f.imports) {
      const spec = String(imp.specifier ?? '').trim();
      if (!spec) continue;
      const symbol = imp.symbol ?? 'import';
      const r = resolveOne(f.path, spec, language, known, goModule, fileExists);
      if (r.kind === 'files') {
        for (const to of r.files) {
          if (to === f.path) continue;
          const key = f.path + '\u0000' + to + '\u0000' + spec;
          if (edgeSeen.has(key)) continue;
          edgeSeen.add(key);
          edges.push({ from: f.path, to, specifier: spec, symbol });
        }
      } else if (r.kind === 'external') {
        external.push({ file: f.path, specifier: spec, package: r.package, symbol });
      } else if (r.kind !== 'asset') {
        // asset（真实存在但不是模块）既不是边也不是 unresolved——不污染失败清单。
        unresolved.push({ file: f.path, specifier: spec, reason: r.reason ?? '找不到对应文件' });
      }
    }
  }
  edges.sort((a, b) => cmpStr(a.from, b.from) || cmpStr(a.to, b.to) || cmpStr(a.specifier, b.specifier));
  unresolved.sort((a, b) => cmpStr(a.file, b.file) || cmpStr(a.specifier, b.specifier));
  external.sort((a, b) => cmpStr(a.file, b.file) || cmpStr(a.package, b.package));
  return { edges, unresolved, external };
}

// ---------- 模块聚合 ----------

function isDeepEntryFile(path, root, entryName, modName) {
  const dir = dirname(path);
  const dirNorm = dir === '.' ? '' : stripTrailingSlash(dir);
  if (dirNorm !== root) return false;
  const base = basename(path);
  if (base === entryName) return true;                                    // 显式带扩展名的条目（如 e2e_smoke.sh）
  return base.slice(0, base.length - extname(base).length) === modName;   // 裸名条目
}

// aggregateModules(entries, config) → [{ id, kind, sources }]
// 模块粒度 = 源文件；deep 声明的跨 root 同基名条目合并成一个模块（id 取字典序最小的源），源范围取并集。
export function aggregateModules(entries, config) {
  const cfg = config ?? {};
  const list = (entries ?? [])
    .map(e => (typeof e === 'string' ? { path: e } : e))
    .filter(e => e && typeof e.path === 'string')
    .map(e => ({ path: posix(e.path) }));
  const deep = cfg.deep ?? {};
  const owner = new Map();
  const deepGroups = new Map();
  for (const [rootRaw, decl] of Object.entries(deep)) {
    const root = stripTrailingSlash(posix(rootRaw));
    for (const rawEntry of decl?.order ?? []) {
      const entryName = String(rawEntry);
      const ext = extname(entryName);
      const modName = ext ? entryName.slice(0, entryName.length - ext.length) : entryName;
      // 跨 root 同基名合并：先取已有分组，绝不覆盖成新集合（否则后一个 root 丢前一个 root 的源）。
      let group = deepGroups.get(modName) ?? null;
      for (const e of list) {
        if (owner.has(e.path)) continue;
        if (!isDeepEntryFile(e.path, root, entryName, modName)) continue;
        if (!group) { group = deepGroups.get(modName) ?? new Set(); deepGroups.set(modName, group); }
        owner.set(e.path, 'deep:' + modName);
        group.add(e.path);
      }
    }
  }
  const modules = [];
  for (const [, group] of [...deepGroups.entries()].sort((a, b) => cmpStr(a[0], b[0]))) {
    const sources = [...group].sort();
    if (!sources.length) continue;
    modules.push({ id: sources[0], kind: 'deep', sources });
  }
  for (const e of list.slice().sort((a, b) => cmpStr(a.path, b.path))) {
    if (owner.has(e.path)) continue;
    modules.push({ id: e.path, kind: 'file', sources: [e.path] });
  }
  modules.sort((a, b) => cmpStr(a.id, b.id));
  return modules;
}

// ---------- 拓扑 ----------

// topology(modules) → modules + { depth, fanIn, fanOut, upstream, downstream }
// 入参每个模块需带 deps: [moduleId]（aggregateModules 之后由 buildMap 按边补齐）。
// 口径（设计规格 §6.1，2026-12-05 冷读者实测纠正）：
//   downstream = 本模块 import 的模块（读下去的方向，也就是「顺着依赖读」的下一步）；
//   upstream   = 依赖本模块的模块（入边）——**只含模块，不含外部包**；
//   external   = 本模块 import 的外部包（第三方 / 语言内置），模块级字段，由 buildMap 填；
//   fanOut = downstream 数量、fanIn = upstream 数量（外部包不计入扇入扇出）。
// 把 fs / path 这类外部包列进「谁用它」是方向错误：它们不依赖本模块，是本模块依赖它们。
// depth：从入口（fanIn === 0）沿 downstream 的 BFS 最短跳数；无入口（纯环）取扇出最大者兜底；
// 与入口不连通的环岛统一落在最深一层（不冒充入口）。
export function topology(modules) {
  const list = (modules ?? []).map(m => ({ ...m, sources: m.sources ?? [m.id] }));
  const ids = list.map(m => m.id);
  const idSet = new Set(ids);
  const upstream = new Map(ids.map(id => [id, []]));     // 谁依赖我（入边）
  const downstream = new Map(ids.map(id => [id, []]));   // 我依赖谁（出边 = import）
  for (const m of list) {
    const deps = [...new Set((m.deps ?? []).filter(d => idSet.has(d) && d !== m.id))].sort();
    downstream.set(m.id, deps);
    for (const d of deps) upstream.get(d).push(m.id);
  }
  for (const v of upstream.values()) v.sort();
  const fanIn = new Map(ids.map(id => [id, upstream.get(id).length]));
  const fanOut = new Map(ids.map(id => [id, downstream.get(id).length]));
  const depth = new Map();
  const queue = [];
  let roots = ids.filter(id => fanIn.get(id) === 0).sort();
  if (!roots.length && ids.length) {
    const best = ids.slice().sort((a, b) => (fanOut.get(b) - fanOut.get(a)) || cmpStr(a, b))[0];
    roots = [best];
  }
  for (const id of roots) { depth.set(id, 0); queue.push(id); }
  while (queue.length) {
    const id = queue.shift();
    for (const dep of downstream.get(id)) {
      if (!depth.has(dep)) { depth.set(dep, depth.get(id) + 1); queue.push(dep); }
    }
  }
  const maxDepth = ids.length ? Math.max(0, ...depth.values()) : 0;
  for (const id of ids) if (!depth.has(id)) depth.set(id, maxDepth + 1);
  return list.map(m => ({
    ...m,
    depth: depth.get(m.id),
    fanIn: fanIn.get(m.id),
    fanOut: fanOut.get(m.id),
    upstream: upstream.get(m.id),
    downstream: downstream.get(m.id),
  }));
}

// ---------- 分层 ----------

// assignLayers(modules, config) → modules + { layer, layerName }
// 按 depth 分桶：入口层 = 最浅（0）、基础层 = 最深、编排层 = 中间；
// config.map.layers 可覆盖三层的名字，layers.assign 可把指定模块（id 或源路径）钉到某层——
// 未知的层名 / 未知的模块一律报错（配置漂移必须可见，不静默忽略）。
export function assignLayers(modules, config) {
  const cfg = config ?? {};
  const layersCfg = (cfg.map && cfg.map.layers) || cfg.layers || {};
  const names = { ...DEFAULT_LAYER_NAMES };
  for (const key of LAYER_KEYS) {
    const v = layersCfg[key];
    if (typeof v === 'string' && v.trim()) names[key] = v.trim();
  }
  const assign = layersCfg.assign && typeof layersCfg.assign === 'object' ? layersCfg.assign : {};
  const maxDepth = (modules ?? []).reduce((mx, m) => Math.max(mx, m.depth ?? 0), 0);
  const bucketOf = depth => (maxDepth === 0 || depth <= 0 ? 'entry' : depth >= maxDepth ? 'foundation' : 'middle');
  const overrides = new Map();
  for (const [rawKey, rawLayer] of Object.entries(assign)) {
    const key = String(rawKey);
    const value = String(rawLayer).trim();
    const layerKey = LAYER_KEYS.includes(value) ? value : LAYER_KEYS.find(k => names[k] === value);
    if (!layerKey) throw new Error('config.map.layers.assign: unknown layer "' + rawLayer + '" for ' + key);
    const hits = (modules ?? []).filter(m => m.id === key || (m.sources ?? []).includes(key));
    if (!hits.length) throw new Error('config.map.layers.assign: ' + key + ' is not a known module');
    for (const m of hits) overrides.set(m.id, layerKey);
  }
  return (modules ?? []).map(m => {
    const key = overrides.get(m.id) ?? bucketOf(m.depth ?? 0);
    return { ...m, layer: LAYER_KEYS.indexOf(key), layerName: names[key] };
  });
}

// ---------- 入口打分 ----------

// scoreEntries(modules, config) → [{ module, score, reasons }]（全部模块，按分数降序）
// 公式（规格 §6.2 第 6 步）：文件名命中入口词 +3；根级或一层深 +1；扇出前 10% +1；扇入后 25% +1。
// 分位按 rank set 取（topK = ceil(N*10%)、bottomK = ceil(N*25%)，同分按 id 定序）；
// 扇出为 0 的模块不算「扇出前 10%」（没有扇出就谈不上领先）。
export function scoreEntries(modules, config) {
  const list = modules ?? [];
  const n = list.length;
  if (n === 0) return [];
  const topK = Math.max(1, Math.ceil(n * 0.1));
  const bottomK = Math.max(1, Math.ceil(n * 0.25));
  const fanOutTop = new Set(list.slice()
    .sort((a, b) => ((b.fanOut ?? 0) - (a.fanOut ?? 0)) || cmpStr(a.id, b.id))
    .slice(0, topK).map(m => m.id));
  const fanInBottom = new Set(list.slice()
    .sort((a, b) => ((a.fanIn ?? 0) - (b.fanIn ?? 0)) || cmpStr(a.id, b.id))
    .slice(0, bottomK).map(m => m.id));
  const scored = list.map(m => {
    const reasons = [];
    let score = 0;
    const base = basename(m.id);
    const stem = base.slice(0, base.length - extname(base).length) || base;
    if (ENTRY_NAME_RE.test(stem)) { score += 3; reasons.push('文件名命中入口词'); }
    const dirDepth = m.id.split('/').length - 1;
    if (dirDepth <= 1) { score += 1; reasons.push(dirDepth === 0 ? '根级' : '一层深'); }
    if (fanOutTop.has(m.id) && (m.fanOut ?? 0) > 0) { score += 1; reasons.push('扇出前 10%'); }
    if (fanInBottom.has(m.id)) { score += 1; reasons.push('扇入后 25%'); }
    return { module: m.id, score, reasons };
  });
  const configured = Array.isArray(config?.map?.entry) ? config.map.entry.map(v => String(v).trim()) : [];
  if (configured.length) {
    scored.sort((a, b) => (configured.indexOf(b.module) - configured.indexOf(a.module)) || (b.score - a.score) || cmpStr(a.module, b.module));
  } else {
    scored.sort((a, b) => (b.score - a.score) || cmpStr(a.module, b.module));
  }
  return scored;
}

// buildMap 的入口选择：config.map.entry 给了就只认它（按配置顺序，未知 id 报错）；否则取分数 > 0 的。
function selectEntryPoints(scored, mapCfg) {
  const configured = Array.isArray(mapCfg?.entry) ? mapCfg.entry.map(v => String(v).trim()).filter(Boolean) : [];
  if (!configured.length) return scored.filter(s => s.score > 0);
  const byId = new Map(scored.map(s => [s.module, s]));
  return configured.map(id => {
    const entry = byId.get(id);
    if (!entry) throw new Error('config.map.entry: unknown module "' + id + '"');
    return { module: entry.module, score: entry.score, reasons: [...entry.reasons, '配置指定'] };
  });
}

// ---------- 路线 ----------

// buildTour(modules, entries) → [{ step, module, why }]
// 从最高分入口沿 import 边（downstream）BFS：按深度分组、组内按扇入降序，最多 15 步
//（模块不足 5 个时列出全部，不编造步骤凑数——没有最小步数补足）；
// 与入口不连通的模块按（深度、扇入）补在后面。why 是模板句（不让 AI 写）。
export function buildTour(modules, entries) {
  const list = modules ?? [];
  const byId = new Map(list.map(m => [m.id, m]));
  const entryIds = (entries ?? []).map(e => (typeof e === 'string' ? e : e && e.module)).filter(id => typeof id === 'string');
  const start = entryIds.find(id => byId.has(id));
  if (!start) return [];
  const level = new Map([[start, 0]]);
  const queue = [start];
  while (queue.length) {
    const id = queue.shift();
    for (const dep of byId.get(id).downstream ?? []) {
      if (byId.has(dep) && !level.has(dep)) { level.set(dep, level.get(id) + 1); queue.push(dep); }
    }
  }
  const rank = (a, b) => ((a.depth ?? 0) - (b.depth ?? 0)) || ((b.fanIn ?? 0) - (a.fanIn ?? 0)) || cmpStr(a.id, b.id);
  const reached = [...level.keys()].sort((x, y) => (level.get(x) - level.get(y)) || rank(byId.get(x), byId.get(y)));
  const rest = list.filter(m => !level.has(m.id)).sort(rank);
  const picked = [...reached, ...rest].slice(0, TOUR_MAX_STEPS);
  return picked.map((id, i) => {
    const m = byId.get(id) ?? { id, fanIn: 0, depth: 0, layerName: '' };
    const why = i === 0
      ? (m.layerName ?? '') + ' · 扇入 ' + (m.fanIn ?? 0) + ' · 从这里顺着依赖读'
      : (m.layerName ?? '') + ' · 扇入 ' + (m.fanIn ?? 0) + ' · 依赖深度第 ' + ((m.depth ?? 0) + 1) + ' 层';
    return { step: i + 1, module: id, why };
  });
}

// ---------- 文件枚举 / 缓存 ----------

function listSourceFiles(repoRoot, codeRoots) {
  const out = new Set();
  const walk = dir => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (entry.name.startsWith('.') || entry.name === 'node_modules' || entry.name === '__pycache__') continue;
        walk(join(dir, entry.name));
      } else if (entry.isFile() && CODE_EXT.has(extname(entry.name).toLowerCase())) {
        out.add(relPath(repoRoot, join(dir, entry.name)));
      }
    }
  };
  for (const codeRoot of codeRoots) {
    const abs = resolve(repoRoot, String(codeRoot));
    let st;
    try { st = statSync(abs); } catch { throw new Error('code root not found: ' + codeRoot); }
    if (st.isFile()) out.add(relPath(repoRoot, abs));
    else if (st.isDirectory()) walk(abs);
  }
  return [...out].sort();
}

// t-33 测试文件发现：**硬编码** test/**/*.test.js（计划 §7.6——首版不做 config 键，避免半实现的配置面；
// 本仓当前扁平 test/*.test.js 也在命中范围内）。测试文件与源码分开枚举：它们不是模块，
// 只用来抽 tests[] 的两种边，绝不进 modules / 拓扑 / 分层 / 路线。
function listTestFiles(repoRoot) {
  const out = new Set();
  const walk = dir => {
    let entries;
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }   // 没有 test/ → 空列表
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
        walk(join(dir, entry.name));
      } else if (entry.isFile() && entry.name.endsWith('.test.js')) {
        out.add(relPath(repoRoot, join(dir, entry.name)));
      }
    }
  };
  walk(join(repoRoot, 'test'));
  return [...out].sort();
}

// 缓存语义（2026-12-04 P1 评审；2026-12-05 t-30 升级；2026-12-06 t-28 升级；2026-12-07 t-33 升级；
// 2026-12-08 t-31 升级）：
//   · 抽取器版本 / 缓存版本不匹配 = 正常升级 → 全量重算，corrupt 保持 false；
//   · 缓存记录的键 = 相对路径 + size + mtime + 抽取器版本；记录还必须带齐 t-30 的新字段
//     （bindings / calls / defaultExport，以及 imports / symbols / exports）、t-28 的 loc
//     与 t-33 的 spawns，缺字段一律按 miss 重算——不能拿旧记录冒充新能力（否则 symbols / calls
//     会静默为空、默认导出归属会静默丢失、loc 会静默变 0、测试的启发式档会静默变空）。
//   · t-31 的 docs[] **不在缓存里**（文档边不进 extract.json，见文件头）；CACHE_VERSION 升级的作用是
//     让「来自旧地图版本的缓存」按 miss 全量重算——不能拿旧记录冒充「新地图已经算过文档边」。
//   · 只有 JSON 解析失败或结构不对（缺 files / files 不是对象）才 corrupt:true。
const CACHE_RECORD_ARRAYS = ['imports', 'symbols', 'exports', 'bindings', 'calls', 'spawns'];

function cacheRecordIsCurrent(rec) {
  if (!rec || typeof rec !== 'object') return false;
  if (typeof rec.extracted !== 'boolean') return false;
  // defaultExport 是标量（string|null），旧记录没有这个键 → 按 miss 重算（不静默丢归属能力）。
  if (!('defaultExport' in rec) || (rec.defaultExport !== null && typeof rec.defaultExport !== 'string')) return false;
  // loc（t-28）是正整数（空文件 = 0）：缺这个键的旧记录按 miss 重算——
  // 拿 0 冒充「不知道行数」会让 modules[].loc 静默变 0，比崩溃更难发现。
  if (!Number.isInteger(rec.loc) || rec.loc < 0) return false;
  return CACHE_RECORD_ARRAYS.every(key => Array.isArray(rec[key]));
}

function readExtractCache(cachePath) {
  const empty = { version: CACHE_VERSION, extractor: EXTRACTOR_VERSION, files: {}, corrupt: false };
  if (!existsSync(cachePath)) return empty;
  let raw;
  try { raw = JSON.parse(readFileSync(cachePath, 'utf8')); } catch { return { ...empty, corrupt: true }; }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || !raw.files || typeof raw.files !== 'object'
    || Array.isArray(raw.files)) {
    return { ...empty, corrupt: true };
  }
  if (raw.version !== CACHE_VERSION || raw.extractor !== EXTRACTOR_VERSION) return empty;   // 升级 ≠ 损坏
  return { ...raw, corrupt: false };
}

// 抽取 + 缓存：键 = 相对路径 + size + mtime（+ 抽取器版本）。只重解析变过的文件；
// 缓存损坏 → 全量重算，并把 corrupt:true 带进 generated.cache（不崩、不假装命中）；
// 抽取器升级 → 同样全量重算，但 corrupt:false（升级不是损坏）。
function extractAll(repoRoot, loreDir, paths) {
  const cachePath = loreDir ? join(loreDir, 'cache', 'extract.json') : null;
  const loaded = cachePath ? readExtractCache(cachePath) : { version: CACHE_VERSION, extractor: EXTRACTOR_VERSION, files: {}, corrupt: false };
  const nextFiles = {};
  const extractions = new Map();
  let hit = 0;
  let miss = 0;
  for (const rel of paths) {
    const st = statSync(join(repoRoot, rel));
    const prev = loaded.files[rel];
    if (prev && prev.size === st.size && prev.mtime === st.mtimeMs && prev.extractor === EXTRACTOR_VERSION
      && cacheRecordIsCurrent(prev)) {
      extractions.set(rel, prev);
      nextFiles[rel] = prev;
      hit++;
    } else {
      const rec = { size: st.size, mtime: st.mtimeMs, ...extractFile(join(repoRoot, rel)) };
      extractions.set(rel, rec);
      nextFiles[rel] = rec;
      miss++;
    }
  }
  if (cachePath) {
    mkdirSync(dirname(cachePath), { recursive: true });
    writeFileSync(cachePath, JSON.stringify({ version: CACHE_VERSION, extractor: EXTRACTOR_VERSION, files: nextFiles }) + '\n');
  }
  return { extractions, cache: { hit, miss, corrupt: loaded.corrupt === true } };
}

function gitSha(repoRoot) {
  try {
    const out = execFileSync('git', ['rev-parse', '--short', 'HEAD'], {
      cwd: repoRoot, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    return out || null;
  } catch { return null; }
}

function toIso(now) {
  if (now === undefined || now === null) return new Date().toISOString();
  const d = now instanceof Date ? now : new Date(now);
  if (Number.isNaN(d.getTime())) throw new Error('buildMap: invalid config.now (unparseable date)');
  return d.toISOString();
}

// ---------- buildMap / writeMap ----------

export function buildMap({ repoRoot, loreDir, config } = {}) {
  if (!repoRoot) throw new Error('buildMap requires repoRoot');
  const repo = resolve(repoRoot);
  const cfg = config ?? {};
  const codeRoots = Array.isArray(cfg.codeRoots) ? cfg.codeRoots.filter(Boolean) : [];
  if (!codeRoots.length) throw new Error('buildMap requires config.codeRoots (none configured)');
  const mapCfg = cfg.map ?? {};

  const paths = listSourceFiles(repo, codeRoots);
  // 测试文件也走同一份抽取缓存（键 / 命中规则一致）：tests[] 由抽取记录派生，
  // 因此「缺 spawns 的旧缓存」会按 miss 重算，而不是假装「没有子进程入口」。
  const testPaths = listTestFiles(repo);
  const { extractions, cache } = extractAll(repo, loreDir, [...paths, ...testPaths]);
  // 只有 code_roots 内的源文件进模块图；测试文件不进 resolveImports 的边集（它们不是模块）。
  const files = paths.map(p => ({ path: p, imports: extractions.get(p).imports ?? [] }));
  const resolved = resolveImports(files, repo);

  const modules = aggregateModules(paths.map(p => ({ path: p })), cfg);
  const fileToModule = new Map();
  for (const m of modules) for (const src of m.sources) fileToModule.set(src, m.id);

  // ---------- t-33：测试 ↔ 代码边（tests[]） ----------
  // tests[] = 测试文件对模块的两种边（测试文件本身不是模块）：
  //   imports：把每个 import 的 specifier **相对测试文件所在目录**解析成仓库路径，再映射到 code_roots 内的
  //            模块 id（因此 test/sub/x.test.js 的 ../../lib/a.js 也能正确归位）；解析不到 code_roots 内的
  //            （测试间互引 / 第三方包 / 非模块资产）一律不记——宁可不记，也不编造边。
  //   spawns ：只取 spawn 系列调用的字面量入口（见 extractSpawnPaths）；入口不在 code_roots 内不记。
  const fileExistsInRepo = rel => { try { return statSync(join(repo, rel)).isFile(); } catch { return false; } };
  const knownSourceFiles = new Set(paths);
  const tests = testPaths.map(testPath => {
    const rec = extractions.get(testPath) ?? {};
    const importIds = new Set();
    for (const imp of rec.imports ?? []) {
      const specifier = String(imp?.specifier ?? '').trim();
      if (!specifier.startsWith('.')) continue;               // 第三方 / node: 内置 → 不是仓内模块
      const resolved = resolveJsLike(testPath, specifier, knownSourceFiles, fileExistsInRepo);
      if (resolved.kind !== 'files') continue;                // asset（测试自己的 helper）/ unresolved → 不记
      for (const file of resolved.files) {
        const moduleId = fileToModule.get(file);
        if (moduleId) importIds.add(moduleId);
      }
    }
    const spawnIds = new Set();
    for (const entry of rec.spawns ?? []) {
      const moduleId = fileToModule.get(entry);
      if (moduleId) spawnIds.add(moduleId);                   // 入口不是本仓模块 → 不记（不编造）
    }
    return { id: testPath, imports: [...importIds].sort(cmpStr), spawns: [...spawnIds].sort(cmpStr) };
  });

  const deps = new Map(modules.map(m => [m.id, new Set()]));
  const externals = new Map(modules.map(m => [m.id, new Set()]));
  const edgeMap = new Map();
  for (const e of resolved.edges) {
    const from = fileToModule.get(e.from);
    const to = fileToModule.get(e.to);
    if (!from || !to || from === to) continue;          // 模块内部的文件依赖不画成自环
    deps.get(from).add(to);
    const key = from + '\u0000' + to;
    let edge = edgeMap.get(key);
    if (!edge) { edge = { from, to, kind: 'import', evidence: new Set() }; edgeMap.set(key, edge); }
    edge.evidence.add((e.symbol ?? 'import') + ' @ ' + e.from);
  }
  for (const e of resolved.external) {
    const own = fileToModule.get(e.file);
    if (own) externals.get(own).add(e.package);
  }
  const edges = [...edgeMap.values()]
    .map(e => ({ from: e.from, to: e.to, kind: e.kind, evidence: [...e.evidence].sort() }))
    .sort((a, b) => cmpStr(a.from, b.from) || cmpStr(a.to, b.to));

  // ---------- S1/S2：符号 / 导出 / import 绑定 / 调用点投影 ----------
  // bindings 在抽取期只记原始模块 specifier；这里解析成仓库相对文件（模块 id），
  // 解析不到时保留原 specifier（外部包 / 未解析目标——不静默丢掉）。
  const targetsBySpec = new Map();          // sourceFile + \0 + specifier → Set(moduleId)
  for (const e of resolved.edges) {
    const modId = fileToModule.get(e.to);
    if (!modId) continue;
    const key = e.from + '\u0000' + e.specifier;
    let set = targetsBySpec.get(key);
    if (!set) { set = new Set(); targetsBySpec.set(key, set); }
    set.add(modId);
  }
  const externalBySpec = new Map();         // sourceFile + \0 + specifier → package
  for (const e of resolved.external) externalBySpec.set(e.file + '\u0000' + e.specifier, e.package);
  const bindingTarget = (sourceFile, rawFrom) => {
    const set = targetsBySpec.get(sourceFile + '\u0000' + rawFrom);
    if (set && set.size === 1) return [...set][0];
    const pkg = externalBySpec.get(sourceFile + '\u0000' + rawFrom);
    return pkg ?? rawFrom;
  };

  // ---------- 多源模块（deep）的合并规则（t-28 登记；跨源合并只此一处，消费者不再各算一遍） ----------
  //   · sources      ：并集，字典序（aggregateModules 已排好）；
  //   · loc          ：**求和**（该模块所有 source 的行数之和）——deep 模块的「多少行」是它全部源的总量；
  //   · symbols      ：并集，按（name, kind）排序去重；
  //   · exports      ：并集，按名排序去重（同一个导出名来自哪个源不再区分）；
  //   · imports      ：并集，按（from, specifier, localName, kind）排序去重；
  //   · calls        ：并集，按（name, localName, kind）排序去重；
  //   · extracted    ：每个源都解析成功才 true；language 全部源一致才写，否则 null；
  //   · defaultExport：全部源一致指向同一个本文件顶层具名符号才写，否则 null。
  //   只做「并集 + 稳定排序」，不做交集：deep 模块的任一源被引用都必须能被查到
  //   （t-30 的符号反向索依赖 imports 并集；交集会把只出现在其中一个源里的引用抹掉）。
  const moduleIds = new Set(modules.map(m => m.id));
  const symbolExtras = new Map(modules.map(m => [m.id, {
    symbols: new Map(), exports: new Set(), imports: new Map(), calls: new Map(),
  }]));
  for (const m of modules) {
    const agg = symbolExtras.get(m.id);
    for (const src of m.sources) {
      const rec = extractions.get(src);
      if (!rec) continue;
      for (const s of rec.symbols ?? []) {
        if (!s || typeof s.name !== 'string' || !s.name) continue;
        agg.symbols.set(s.name + '\u0000' + (s.kind ?? ''), { name: s.name, kind: s.kind ?? 'unknown' });
      }
      for (const name of rec.exports ?? []) {
        if (typeof name === 'string' && name) agg.exports.add(name);
      }
      // 符号级引用只在本仓内成立：外部包（node:fs / react）与未解析目标不写进 imports——
      // 它们没有本仓定义，写进来只会让 map.json 膨胀（模块级 external 字段已有记录）。
      const repoBindingKinds = new Map();
      for (const b of rec.bindings ?? []) {
        if (!b || typeof b.specifier !== 'string' || !b.specifier) continue;
        const from = bindingTarget(src, b.from);
        if (!moduleIds.has(from)) continue;
        if (typeof b.localName === 'string' && b.localName) repoBindingKinds.set(b.localName, b.kind);
        const entry = {
          from,
          specifier: b.specifier,
          localName: b.localName ?? null,
          kind: b.kind ?? 'named',
        };
        agg.imports.set([entry.from, entry.specifier, entry.localName ?? '', entry.kind].join('\u0000'), entry);
      }
      // INVARIANT-ref(t-30 调用点归属): 与 filterResolvedCalls 的 INVARIANT 同口径——
      // 本投影层只保留「绑定到本仓符号（本地顶层符号 / named·default 导入 / namespace·dynamic 成员）」的调用。
      // 放宽或收紧必须与抽取层、lib/symbols.js 的归属层三处同步（已知漂移风险点）。
      const localNames = new Set((rec.symbols ?? []).map(s => s && s.name).filter(Boolean));
      for (const c of rec.calls ?? []) {
        if (!c || typeof c.name !== 'string' || !c.name) continue;
        if (c.kind === 'method') {
          const dot = String(c.localName ?? '').lastIndexOf('.');
          if (dot <= 0) continue;                               // this.x()/arr.map() 不是本仓符号
          const kind = repoBindingKinds.get(String(c.localName).slice(0, dot));
          if (kind !== 'namespace' && kind !== 'dynamic') continue;
        } else {
          const kind = repoBindingKinds.get(c.name);
          if (kind !== 'named' && kind !== 'default' && !localNames.has(c.name)) continue;
        }
        const entry = { name: c.name, localName: c.localName ?? c.name, kind: c.kind ?? 'call' };
        agg.calls.set([entry.name, entry.localName, entry.kind].join('\u0000'), entry);
      }
    }
  }

  const withDeps = modules.map(m => ({
    ...m,
    deps: [...deps.get(m.id)].sort(),
    external: [...externals.get(m.id)].sort(),
  }));
  // upstream 只含依赖本模块的模块（入边）；外部包留在模块自己的 external 字段，
  // 绝不并进 upstream——「谁用它」写成 fs / path 是方向错误（2026-12-05 冷读者实测）。
  const topo = topology(withDeps);
  const layered = assignLayers(topo, cfg);
  const scored = scoreEntries(layered, cfg);
  const scoreById = new Map(scored.map(s => [s.module, s]));
  const entryPoints = selectEntryPoints(scored, mapCfg);
  const tour = buildTour(layered, entryPoints);

  // ---------- t-31：文档 ↔ 代码边（docs[]） ----------
  // 文档发现 / 正文读取一律走 docsExtractor（glob docs/**/*.md，title 一同取回），
  // 匹配（模块 / 符号 / 段落 / 归属）全在 lib/docmap.js 的纯函数里；本段只做调用与投影。
  // docs 只收「至少一条真符号命中」的文档；每篇 ≤ 20 条符号边（超出记 truncated）。
  // 缓存口径：docs **不进** extract.json（见文件头），所以这里不碰 extractions / cache。
  const docSources = docsExtractor(repo).map(doc => ({ id: doc.sourcePath, title: doc.title, body: doc.body }));
  const docs = buildDocEdges(docSources, modules.map(m => {
    const extras = symbolExtras.get(m.id);
    return {
      id: m.id,
      symbols: [...extras.symbols.values()],
      exports: [...extras.exports],
    };
  }));

  return {
    version: MAP_VERSION,
    generated: { at: toIso(cfg.now), sha: gitSha(repo), extractor: EXTRACTOR_VERSION, cache },
    modules: layered.map(m => {
      const sources = m.sources ?? [m.id];
      const recs = sources.map(src => extractions.get(src));
      // deep 多源模块：每个源都由内置抽取器解析成功才算 extracted（规格 §6.1）；
      // 任一源解析不出（如 .rb）→ false，该模块只是文件级降级，不能和「解析成功但零 import」混淆。
      const extracted = sources.length > 0 && recs.every(rec => rec && rec.extracted === true);
      // language：全部源同为单一已知语言才写语言 id；多语言或含未知语言为 null。
      const langs = recs.map(rec => (rec && rec.language) || null);
      const language = langs.length > 0 && langs.every(lang => lang && lang === langs[0]) ? langs[0] : null;
      const extras = symbolExtras.get(m.id);
      // 默认导出归属：只在全部源一致指向同一个本文件顶层具名符号时才写；
      // 多源 deep 模块 / 匿名默认导出 / 表达式默认导出 → null（宁可让默认导入不归属，也不许错归属）。
      const defaultExportNames = [...new Set(recs.map(rec => rec?.defaultExport).filter(n => typeof n === 'string' && n))];
      const defaultExport = defaultExportNames.length === 1 ? defaultExportNames[0] : null;
      return {
        id: m.id,
        sources,
        // loc = 各 source 行数之和（t-28）：行数在 map 阶段算好，查询期零 IO。
        loc: recs.reduce((n, rec) => n + (Number.isInteger(rec?.loc) ? rec.loc : 0), 0),
        extracted,
        language,
        symbols: [...extras.symbols.values()].sort((a, b) => cmpStr(a.name, b.name) || cmpStr(a.kind, b.kind)),
        exports: [...extras.exports].sort(cmpStr),
        defaultExport,
        imports: [...extras.imports.values()].sort((a, b) => cmpStr(a.from, b.from)
          || cmpStr(a.specifier, b.specifier) || cmpStr(a.localName ?? '', b.localName ?? '') || cmpStr(a.kind, b.kind)),
        calls: [...extras.calls.values()].sort((a, b) => cmpStr(a.name, b.name)
          || cmpStr(a.localName ?? '', b.localName ?? '') || cmpStr(a.kind, b.kind)),
        layer: m.layer,
        layerName: m.layerName,
        depth: m.depth,
        fanIn: m.fanIn,
        fanOut: m.fanOut,
        upstream: m.upstream ?? [],
        downstream: m.downstream ?? [],
        external: [...(m.external ?? [])].sort(),
        entryScore: scoreById.get(m.id)?.score ?? 0,
        reasons: scoreById.get(m.id)?.reasons ?? [],
      };
    }),
    edges,
    entryPoints,
    tour,
    // t-33：测试文件 → 模块的边（按测试文件 id 升序，确定性）。
    tests,
    // t-31：文档 → 模块的符号边（按文档 id 升序，确定性；只收有真符号命中的文档）。
    docs,
    unresolved: resolved.unresolved,
  };
}

// 原子写（同目录 tmp + rename）。map.json 的读方不止一个：serve 的 /api/map、插件的兜底读取、
// lore_map / lore_graph / context 都可能在任意时刻读它；直接写目标文件会让它们读到**半截 JSON**
// （解析失败 → 被当成「地图坏了」的降级）。同卷 rename 是原子替换：读方要么看到旧完整地图、
// 要么看到新完整地图。写失败时清掉临时文件再把原错误抛给调用方（CLI / post-commit hook 的
// 失败语义不变——hook 仍是 best-effort 一行警告、不阻断提交）。
export function writeMap(loreDir, map) {
  mkdirSync(loreDir, { recursive: true });
  const target = join(loreDir, 'map.json');
  const tmp = target + '.tmp-' + process.pid + '-' + Date.now();
  try {
    writeFileSync(tmp, JSON.stringify(map, null, 2) + '\n');
    renameSync(tmp, target);
  } catch (e) {
    try { rmSync(tmp, { force: true }); } catch { /* best-effort：不掩盖原始错误 */ }
    throw e;
  }
  return target;
}

// ---------- CLI ----------

export function runMap({ repoRoot, loreDir, out = console.log, err = console.error } = {}) {
  try {
    const configPath = join(loreDir, 'config.yml');
    if (!existsSync(configPath)) {
      err('lore: no config.yml at ' + configPath + ' — run /lore:init first');
      return 1;
    }
    const text = readFileSync(configPath, 'utf8');
    const config = {
      codeRoots: parseConfigCodeRoots(text),
      deep: parseConfigDeep(text),
      map: parseConfigMap(text),
    };
    const map = buildMap({ repoRoot, loreDir, config });
    const target = writeMap(loreDir, map);
    out('✓ map ' + map.modules.length + ' modules · ' + map.edges.length + ' edges · '
      + map.tests.length + ' tests · ' + map.docs.length + ' docs · '
      + map.entryPoints.length + ' entries · '
      + map.tour.length + ' tour steps · ' + map.unresolved.length + ' unresolved');
    for (const u of map.unresolved) out('  unresolved: ' + u.file + ' ← ' + u.specifier + '（' + u.reason + '）');
    // 只对真损坏提示；抽取器升级（版本不匹配）不再走这里——那是正常升级，corrupt:false（见 readExtractCache）。
    if (map.generated.cache && map.generated.cache.corrupt) err('lore: extract cache was corrupt — every file was re-parsed');
    out('→ ' + target);
    return 0;
  } catch (e) {
    err('lore: ' + e.message);
    return 1;
  }
}

export function main(argv, { cwd = process.cwd(), out = console.log, err = console.error } = {}) {
  const positional = argv.find(a => !a.startsWith('-'));
  const loreDir = resolve(cwd, positional ?? '.lore');
  return runMap({ repoRoot: dirname(loreDir), loreDir, out, err });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
