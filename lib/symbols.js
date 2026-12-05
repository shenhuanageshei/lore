// lib/symbols.js —— t-30 符号反查（纯函数、零 IO）。
//
// 输入 = lib/map.js 生成的 map（modules[] 带 symbols / exports / imports / calls）；
// 输出 = 以「符号名」为键的反向索引：
//   { definitions: [{ file }], imports: [{ file, localName, via }],
//     calls: [{ file, localName, kind }], degraded, degradedFiles, definitionDegradedFiles }
//
// 纪律（计划 §7.1）：
//   · 精确匹配：按导出名或本地名精确匹配，绝不回退模糊搜索（模糊交给 lore_ask）；
//     本地名别名由索引内的精确别名表（localName → 规范名）解析；同一本地名多义 → 不猜；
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

// 默认导入指向的符号名：目标模组必须有 default 导出，且 map 的抽取结果必须明确记录
// `defaultExport`（= 默认导出确实绑定到的本文件顶层具名符号）。
//
// 这里**不猜**：绝不靠「除 default 外只剩一个导出名」来挑一个当默认导出目标——
// `export const onlyNamed = 1; export default 42;` 会因此被错归给 onlyNamed。
// 抽取期已经把「匿名默认导出 / 表达式默认导出 / 再导出默认值」记为 null；
// 旧 map（没有 defaultExport 字段）同样归 null：宁可不归属，不许错归属。
function defaultExportName(byId, targetId) {
  const module = byId.get(targetId);
  if (!module) return null;
  const exported = asArray(module.exports).filter(name => typeof name === 'string' && name);
  if (!exported.includes('default')) return null;
  const bound = typeof module.defaultExport === 'string' && module.defaultExport ? module.defaultExport : null;
  if (!bound) return null;
  // 防御：抽取期已校验过；这里再确认该名字确实是目标模组的顶层符号，避免人写 / 旧 map 错值。
  const symbols = asArray(module.symbols).map(s => (s && typeof s.name === 'string' ? s.name : null)).filter(Boolean);
  return symbols.includes(bound) ? bound : null;
}

function addUnique(list, entry, keyOf) {
  if (!list.some(existing => keyOf(existing) === keyOf(entry))) list.push(entry);
}

// 精确别名表：本地名 → 规范符号名。只在别名能唯一确定一个规范名时才进 aliases；
// 同一个本地名在不同文件里指向不同符号 → 进 aliasConflicts（不猜，也不走近似候选）。
// 用 Symbol 作键：绝不与真实符号名（某个仓库里完全可能叫 aliases）撞名，也不进 Object.keys / JSON。
const ALIAS = Symbol('lore.aliases');
const ALIAS_CONFLICTS = Symbol('lore.aliasConflicts');

function aliasMapsOf(index) {
  if (!index || typeof index !== 'object') return null;
  const aliases = index[ALIAS];
  const conflicts = index[ALIAS_CONFLICTS];
  if (!(aliases instanceof Map) || !(conflicts instanceof Map)) return null;
  return { aliases, conflicts };
}

// resolveAlias(index, name) → null（不是别名）| { target, conflicts: [] }（唯一命中）
//                         | { target: null, conflicts: [规范名…] }（别名有歧义，不选边）。
export function resolveAlias(index, name) {
  const maps = aliasMapsOf(index);
  if (!maps) return null;
  const key = String(name);
  const target = maps.aliases.get(key);
  if (typeof target === 'string' && target) return { target, conflicts: [] };
  const conflicts = maps.conflicts.get(key);
  if (Array.isArray(conflicts) && conflicts.length) return { target: null, conflicts: [...conflicts] };
  return null;
}

// map 版本闸（t-30 评审）：symbol / refs 只认 map version ≥ 2 且带 symbols / imports / calls 的模块。
// 旧 v1 map 会让查询静默返回「没有这个符号」——那是把「地图太旧」伪装成「符号不存在」，必须显式报错。
export const SYMBOL_MAP_MIN_VERSION = 2;
export function assertSymbolMap(map) {
  const version = Number(map?.version);
  if (!Number.isInteger(version) || version < SYMBOL_MAP_MIN_VERSION) {
    throw new Error('map.json 是旧版本（v' + (map?.version ?? '?') + '），请先跑 lore map 重新生成');
  }
  const modules = asArray(map && map.modules);
  const missing = modules.find(m => m && (!Array.isArray(m.symbols) || !Array.isArray(m.imports) || !Array.isArray(m.calls)));
  if (missing) {
    throw new Error('map.json 缺少 symbols / imports / calls 字段（v' + version + '，模块 ' + String(missing.id ?? '?') + '），请先跑 lore map 重新生成');
  }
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

  // 别名候选：本地名 → 规范名集合。最后按「唯一才入 aliases」收口。
  const aliasTargets = new Map();
  const addAlias = (localName, name) => {
    if (typeof localName !== 'string' || !localName || !name || localName === name) return;
    let set = aliasTargets.get(localName);
    if (!set) { set = new Set(); aliasTargets.set(localName, set); }
    set.add(name);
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
        name = defaultExportName(byId, binding.from);
      }
      if (!name) continue;
      const entry = getEntry(name);
      const localName = typeof binding.localName === 'string' ? binding.localName : name;
      addAlias(localName, name);
      addUnique(entry.imports, { file: module.id, localName, via: binding.kind },
        r => r.file + '\u0000' + r.localName + '\u0000' + r.via);
      if (!isJsLike(module)) addUnique(entry.degradedFiles, module.id, file => file);
    }
  }

  // 3) 调用点归属：本地顶层符号 / 具名·默认导入 / 命名空间·动态导入的成员调用。
  //    INVARIANT-ref(t-30 调用点归属): 与 lib/map.js 的 filterResolvedCalls（抽取层）和
  //    buildMap 的 calls 投影（投影层）同口径——只统计「能解析到本仓绑定」的调用。
  //    三处必须同步修改（已知漂移风险点），任何一处单独放宽都会让 map 与索引各说各话。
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
        addAlias(viaNamespace, name);
      } else {
        const binding = moduleBindings.get(call.name);
        if (binding && binding.kind === 'named') name = binding.specifier;
        else if (binding && binding.kind === 'default') name = defaultExportName(byId, binding.from);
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

  // 别名表收口：唯一 → aliases；多义 → aliasConflicts（不猜）。
  // 非枚举属性：不污染符号键（nearestNames / Object.keys 只看规范名），也不进 JSON。
  const aliases = new Map();
  const aliasConflicts = new Map();
  for (const localName of [...aliasTargets.keys()].sort(cmpStr)) {
    const names = [...aliasTargets.get(localName)].sort(cmpStr);
    if (names.length === 1) aliases.set(localName, names[0]);
    else aliasConflicts.set(localName, names);
  }
  Object.defineProperty(out, ALIAS, { value: aliases, enumerable: false });
  Object.defineProperty(out, ALIAS_CONFLICTS, { value: aliasConflicts, enumerable: false });
  return out;
}

function entryOf(index, name) {
  if (!index || typeof index !== 'object') return null;
  return Object.prototype.hasOwnProperty.call(index, name) ? index[name] : null;
}

// 精确匹配：先按规范名（symbols 键）命中；未命中再看是否恰好是某个导入的本地名（别名）。
// 别名命中算命中（计划 §7.1「按导出名或本地名精确匹配」），绝不退回近似候选。
function lookupSymbol(index, name) {
  const wanted = String(name);
  const direct = entryOf(index, wanted);
  if (direct) return { wanted, resolvedName: wanted, entry: direct, alias: null, conflicts: [] };
  const resolved = resolveAlias(index, wanted);
  if (resolved && resolved.target) {
    const entry = entryOf(index, resolved.target);
    if (entry) {
      return { wanted, resolvedName: resolved.target, entry, alias: { from: wanted, to: resolved.target }, conflicts: [] };
    }
  }
  return { wanted, resolvedName: wanted, entry: null, alias: null, conflicts: resolved ? resolved.conflicts : [] };
}

export function findDefinitions(index, name) {
  const { entry } = lookupSymbol(index, name);
  if (!entry) return [];
  return entry.definitions.map(definition => ({ ...definition }));
}

export function findRefs(index, name, options = {}) {
  const type = options.type ?? 'all';
  if (!REF_TYPES.has(type)) {
    throw new Error('findRefs: unknown type "' + type + '" (expected import|call|all)');
  }
  const { wanted, resolvedName, entry, alias, conflicts } = lookupSymbol(index, name);
  const imports = entry ? entry.imports.map(ref => ({ ...ref })) : [];
  const calls = entry ? entry.calls.map(ref => ({ ...ref })) : [];
  const selectedImports = type === 'call' ? [] : imports;
  const selectedCalls = type === 'import' ? [] : calls;
  return {
    name: wanted,
    resolvedName,
    alias,
    aliasConflicts: conflicts,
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
