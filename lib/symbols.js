// lib/symbols.js —— t-30 符号反查（纯函数、零 IO）。
//
// 输入 = lib/map.js 生成的 map（modules[] 带 symbols / exports / imports / calls）；
// 输出 = 以「符号名」为键的反向索引：
//   { definitions: [{ file }], imports: [{ file, localName, via }],
//     calls: [{ file, localName, kind }], degraded, degradedFiles, definitionDegradedFiles }
//
// 纪律（计划 §7.1）：
//   · 精确匹配：按导出名或本地名精确匹配，绝不回退模糊搜索（模糊交给 lore_ask）；
//   · 引用只记「符号 @ 文件」，不记行号（2026-10-19 定案：行号 100% 漂移）；
//   · 不猜：同名符号多处定义时全部列出（调用方标注「有歧义」）；
//   · 不猜调用：只统计能解析到本仓绑定（本地定义 / 具名·默认导入 / 命名空间或动态导入成员）的调用；
//   · 降级可见：非 JS/TS 文件只统计导入关系，调用点记为未知。
//
// 本模块不做 I/O：读 map、打印都由调用方（lib/cli.js）负责。

const JS_LANGUAGES = new Set(['js', 'ts']);
const REF_TYPES = new Set(['all', 'import', 'call']);

function cmpStr(a, b) { return a < b ? -1 : a > b ? 1 : 0; }
function asArray(value) { return Array.isArray(value) ? value : []; }

function moduleLanguage(module) {
  return module && typeof module.language === 'string' ? module.language : null;
}

function isJsLike(module) {
  return JS_LANGUAGES.has(moduleLanguage(module));
}

// 默认导入指向的符号名：目标模组必须有 default 导出；优先用与本地名同名的顶层符号，
// 否则仅当只有一个非 default 导出名时才归属（不猜多导出里的某一个，也不把普通导出当默认）。
function defaultExportName(byId, targetId, localName) {
  const module = byId.get(targetId);
  if (!module) return null;
  const exported = asArray(module.exports).filter(name => typeof name === 'string' && name);
  if (!exported.includes('default')) return null;
  const symbols = asArray(module.symbols).map(s => (s && typeof s.name === 'string' ? s.name : null)).filter(Boolean);
  if (typeof localName === 'string' && symbols.includes(localName)) return localName;
  const named = exported.filter(name => name !== 'default');
  return named.length === 1 ? named[0] : null;
}

function addUnique(list, entry, keyOf) {
  if (!list.some(existing => keyOf(existing) === keyOf(entry))) list.push(entry);
}

export function buildSymbolIndex(map) {
  const modules = asArray(map && map.modules).filter(m => m && typeof m.id === 'string');
  const byId = new Map(modules.map(m => [m.id, m]));
  const index = new Map();

  const getEntry = name => {
    let entry = index.get(name);
    if (!entry) {
      entry = { name, definitions: [], imports: [], calls: [], degradedFiles: [], definitionDegradedFiles: [] };
      index.set(name, entry);
    }
    return entry;
  };

  // 1) 定义：顶层符号（symbols 已由 lib/map.js 按源文件聚合；模块 id = 定义文件）。
  for (const module of modules) {
    for (const symbol of asArray(module.symbols)) {
      if (!symbol || typeof symbol.name !== 'string' || !symbol.name) continue;
      const entry = getEntry(symbol.name);
      addUnique(entry.definitions, { file: module.id }, d => d.file);
    }
  }

  // 2) import 绑定 → 被引用的真实符号名（别名按 specifier 还原；default 解析目标默认导出）。
  const bindingsByModule = new Map();
  for (const module of modules) {
    const bindings = new Map();
    for (const binding of asArray(module.imports)) {
      if (!binding || typeof binding.kind !== 'string') continue;
      if (typeof binding.localName === 'string' && binding.localName) bindings.set(binding.localName, binding);
    }
    bindingsByModule.set(module.id, bindings);
  }
  for (const module of modules) {
    for (const binding of asArray(module.imports)) {
      if (!binding || typeof binding.kind !== 'string') continue;
      let name = null;
      if (binding.kind === 'named' && typeof binding.specifier === 'string'
        && binding.specifier !== '*' && binding.specifier !== 'default') {
        name = binding.specifier;
      } else if (binding.kind === 'default' || (binding.kind === 'named' && binding.specifier === 'default')) {
        name = defaultExportName(byId, binding.from, binding.localName);
      }
      if (!name) continue;
      const entry = getEntry(name);
      const localName = typeof binding.localName === 'string' ? binding.localName : name;
      addUnique(entry.imports, { file: module.id, localName, via: binding.kind },
        r => r.file + '\u0000' + r.localName + '\u0000' + r.via);
      if (!isJsLike(module)) addUnique(entry.degradedFiles, module.id, file => file);
    }
  }

  // 3) 调用点归属：本地顶层符号 / 具名·默认导入 / 命名空间·动态导入的成员调用。
  for (const module of modules) {
    const moduleBindings = bindingsByModule.get(module.id) ?? new Map();
    const localSymbols = new Set(asArray(module.symbols)
      .map(s => (s && typeof s.name === 'string' ? s.name : null)).filter(Boolean));
    for (const call of asArray(module.calls)) {
      if (!call || typeof call.name !== 'string' || !call.name) continue;
      let name = null;
      let viaNamespace = null;
      if (call.kind === 'method') {
        const localName = typeof call.localName === 'string' ? call.localName : '';
        const dot = localName.lastIndexOf('.');
        if (dot <= 0) continue;
        const objectName = localName.slice(0, dot);
        const binding = moduleBindings.get(objectName);
        if (!binding || (binding.kind !== 'namespace' && binding.kind !== 'dynamic')) continue;
        const target = byId.get(binding.from);
        if (!target) continue;
        const targetNames = new Set([
          ...asArray(target.symbols).map(s => (s && typeof s.name === 'string' ? s.name : null)).filter(Boolean),
          ...asArray(target.exports).filter(n => typeof n === 'string' && n),
        ]);
        if (!targetNames.has(call.name)) continue;          // 目标模组没有这个导出 → 不猜
        name = call.name;
        viaNamespace = objectName + '.' + call.name;
      } else {
        const binding = moduleBindings.get(call.name);
        if (binding && binding.kind === 'named') name = binding.specifier;
        else if (binding && binding.kind === 'default') name = defaultExportName(byId, binding.from, binding.localName);
        else if (!binding && localSymbols.has(call.name)) name = call.name;
      }
      if (!name) continue;
      const entry = getEntry(name);
      const localName = typeof call.localName === 'string' ? call.localName : name;
      addUnique(entry.calls, { file: module.id, localName, kind: call.kind },
        r => r.file + '\u0000' + r.localName + '\u0000' + r.kind);
      // 命名空间 / 动态导入的成员调用是一种「展开后的导入关系」——让 --type import 也能看到它。
      if (viaNamespace) {
        const binding = moduleBindings.get(viaNamespace.slice(0, viaNamespace.lastIndexOf('.')));
        addUnique(entry.imports, { file: module.id, localName: viaNamespace, via: binding.kind },
          r => r.file + '\u0000' + r.localName + '\u0000' + r.via);
        if (!isJsLike(module)) addUnique(entry.degradedFiles, module.id, file => file);
      }
    }
  }

  // 4) 收口：定义文件同样可能是非 JS/TS（其调用点未知）；稳定排序，便于测试与展示。
  const out = {};
  for (const name of [...index.keys()].sort(cmpStr)) {
    const entry = index.get(name);
    for (const definition of entry.definitions) {
      const module = byId.get(definition.file);
      if (module && !isJsLike(module)) addUnique(entry.definitionDegradedFiles, module.id, file => file);
    }
    entry.definitions.sort((a, b) => cmpStr(a.file, b.file));
    entry.imports.sort((a, b) => cmpStr(a.file, b.file) || cmpStr(a.localName, b.localName) || cmpStr(a.via, b.via));
    entry.calls.sort((a, b) => cmpStr(a.file, b.file) || cmpStr(a.localName, b.localName) || cmpStr(a.kind, b.kind));
    entry.degradedFiles.sort(cmpStr);
    entry.definitionDegradedFiles.sort(cmpStr);
    entry.degraded = entry.degradedFiles.length > 0 || entry.definitionDegradedFiles.length > 0;
    out[name] = entry;
  }
  return out;
}

function entryOf(index, name) {
  if (!index || typeof index !== 'object') return null;
  return Object.prototype.hasOwnProperty.call(index, name) ? index[name] : null;
}

export function findDefinitions(index, name) {
  const entry = entryOf(index, String(name));
  if (!entry) return [];
  return entry.definitions.map(definition => ({ ...definition }));
}

export function findRefs(index, name, options = {}) {
  const type = options.type ?? 'all';
  if (!REF_TYPES.has(type)) {
    throw new Error('findRefs: unknown type "' + type + '" (expected import|call|all)');
  }
  const entry = entryOf(index, String(name));
  const imports = entry ? entry.imports.map(ref => ({ ...ref })) : [];
  const calls = entry ? entry.calls.map(ref => ({ ...ref })) : [];
  const selectedImports = type === 'call' ? [] : imports;
  const selectedCalls = type === 'import' ? [] : calls;
  return {
    name: String(name),
    found: Boolean(entry),
    definitions: entry ? entry.definitions.map(definition => ({ ...definition })) : [],
    imports: selectedImports,
    calls: selectedCalls,
    importTotal: imports.length,
    callTotal: calls.length,
    total: selectedImports.length + selectedCalls.length,
    degraded: Boolean(entry && entry.degraded),
    degradedFiles: entry ? [...entry.degradedFiles] : [],
    definitionDegradedFiles: entry ? [...entry.definitionDegradedFiles] : [],
  };
}

function levenshtein(a, b) {
  const left = String(a);
  const right = String(b);
  if (left === right) return 0;
  if (!left.length) return right.length;
  if (!right.length) return left.length;
  let previous = Array.from({ length: right.length + 1 }, (_, i) => i);
  for (let i = 1; i <= left.length; i++) {
    const current = [i];
    for (let j = 1; j <= right.length; j++) {
      const cost = left[i - 1] === right[j - 1] ? 0 : 1;
      current[j] = Math.min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + cost);
    }
    previous = current;
  }
  return previous[right.length];
}

// 「最接近的候选」只在相似度高于阈值时给，并明确标注「只是相似，不是命中」。
// 阈值 = 编辑距离相似度 ≥ 0.6（短名同样适用；不做前缀 / 模糊检索）。
export function nearestNames(index, name, options = {}) {
  const limit = Number.isInteger(options.limit) && options.limit > 0 ? options.limit : 3;
  const want = String(name);
  if (!index || typeof index !== 'object') return [];
  const wantFold = want.toLowerCase();
  const scored = [];
  for (const candidate of Object.keys(index)) {
    if (candidate === want) continue;
    const candidateFold = candidate.toLowerCase();
    const distance = levenshtein(wantFold, candidateFold);
    const maxLen = Math.max(wantFold.length, candidateFold.length);
    const similarity = maxLen === 0 ? 1 : 1 - distance / maxLen;
    if (similarity < 0.6) continue;
    scored.push({ name: candidate, distance, similarity: Number(similarity.toFixed(3)) });
  }
  scored.sort((a, b) => (a.distance - b.distance) || (b.similarity - a.similarity) || cmpStr(a.name, b.name));
  return scored.slice(0, limit);
}
