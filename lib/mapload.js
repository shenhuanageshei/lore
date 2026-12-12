// lib/mapload.js —— 地图读取 / 字段级 + 条目级校验 / 降级行 / 最小骨架的**单一实现**。
//
// 依据：计划 §7.12（H 抽公共 lib/mapload.js）+ §7.5-H（两份实现登记）+ §7.8（t-34 降级纪律）。
// 调用方：lib/mcp.js（MCP 工具面）与 lib/loregraph.js（宿主面）共用这一份，不再各写一套。
// 此前两份已经漂移：loregraph 侧多做条目级校验、mcp 侧只有字段级，于是 map.json 的
// modules:[null] 会在下游 map.modules.map(m => m.id) 抛 TypeError 被 tools/call 报成 isError，
// 把「数据源结构不合规」说成「调用方用错」——那正是本模块要收敛掉的缺陷。
//
// 零副作用：只 import node:fs；import 时不读盘、不写盘、不挂监听、不改全局状态。
// 不 import lib/mcp.js —— 那是 stdio 服务端，import 即挂 readline 监听（计划 §7.12 第 4 条）。
//
// tour[].module 归一（normalizeMapTour）：旧 map.json 可能把**整个模块对象**塞进 module
// （mal-analyze-cli 仓实测 14 处被壳渲染成 [object Object]）。读侧的唯一归一点就在这里——
// takeMap 在条目级校验之前调用它，lib/cli.js / lib/coldreader.js / lib/assemble.js 复用同一函数，
// 写侧（lib/map.js）本来就写字符串 id，不改。
//
// 降级语义（绝不用 ?? [] 把「不知道」说成「没有」）：
//   ① 缺失（ENOENT）          → { kind: 'missing' }（调用方给 notice）
//   ② 坏 JSON                → { kind: 'bad', reason }   → degradation
//   ③ 其它 IO（EACCES/EISDIR）→ { kind: 'io', reason }    → degradation
//   ④ 结构不合规              → degradation（字段级 / 条目级 / 过滤后为空）
// 文案唯一基准：迁移前 lib/loregraph.js 的现状文案，迁入后逐字不变（计划 §7.12 评审 #1）。

import { readFileSync } from 'node:fs';

// 地图数据源的修复指引（术语表 / 页面索引的 fix 文案是工具专属，留在 lib/mcp.js）。
export const FIX = '跑 "lore map" 重新生成地图';

// 地图数据源的降级提示（唯一真源）：lib/mcp.js 的 HINT.map 与 lib/loregraph.js 的 HINT 都引用它，
// 不再各写一份字面量——两份副本迟早漂移（计划 §7.12 + 代码评审 🔵 #4）。
export const MAP_HINT = '地图数据源不可用：' + FIX + '后再查；损坏的 JSON 不会自动修复。';

// 合法空图（modules: [] 且一条没丢）的说明文案：这是仓库本来就没有可抽取模块，**不是**数据源损坏。
// lib/mcp.js 的 lore_map 与 lib/loregraph.js 的 buildGraphPayload 共用它——缺了这句，用户分不清
// 「仓库本来没模块」与「地图坏了」（代码评审 🟡 #3）。
export const EMPTY_GRAPH_NOTE = '地图里没有模块（map.json 的 modules 是空数组）——这是合法空图，不是数据源损坏；先确认 config.map 的 code_roots 指对了目录，再重跑 lore map。';

// tour[].module 归一（**唯一实现**，计划 t-83 / S1）。旧 map.json 的 tour 项可能写成
// `{ step, module: { id, kind, sources, fanIn, … } }`（模块对象），而下游一律按字符串 id 用：
// 壳会把它直接插进 HTML 变成 [object Object]（mal-analyze-cli 仓实测 14 处）。
// 规则（写死，不猜）：
//   · module 是字符串            → 原样保留；
//   · module 是对象且 .id 字符串 → 换成 .id；
//   · 其它（数字 / null / 缺字段 / 条目本身不是对象）→ **丢弃该项**（解析不出就不伪造）；
//   · 其它字段（step / why / …）原样不动。
// 返回**浅拷贝**（不就地改调用方对象，与 takeMap 的拷贝纪律一致）；tour 不是数组时原样返回。
export function normalizeMapTour(map) {
  if (!map || typeof map !== 'object' || Array.isArray(map)) return map;
  if (!Array.isArray(map.tour)) return map;
  const tour = [];
  for (const step of map.tour) {
    if (!step || typeof step !== 'object' || Array.isArray(step)) continue;
    let module = step.module;
    if (typeof module !== 'string') {
      if (!module || typeof module !== 'object' || typeof module.id !== 'string') continue;
      module = module.id;
    }
    tour.push(module === step.module ? step : { ...step, module });
  }
  return { ...map, tour };
}

// 字段级契约：modules / edges / tour / entryPoints / unresolved 必须是数组；
// 缺字段或类型错 → 该字段记 degradation 并从载荷里删掉（绝不用 ?? [] 说成「没有」）。
export const MAP_ARRAY_FIELDS = ['modules', 'edges', 'tour', 'entryPoints', 'unresolved'];

function clip(value, max = 160) {
  const s = String(value ?? '');
  return s.length > max ? s.slice(0, max) + '…' : s;
}

// 读一个 JSON 数据源，只回答「怎么了」，不抛错：{ kind: 'ok' | 'missing' | 'bad' | 'io' }。
export function readJsonSource(path) {
  let raw;
  try {
    raw = readFileSync(path, 'utf8');
  } catch (e) {
    if (e && e.code === 'ENOENT') return { kind: 'missing' };                 // ① 还没生成 → notice
    const code = (e && e.code) || (e && e.name) || 'IO';
    return { kind: 'io', reason: code + ' ' + clip(e && e.message, 120) };    // ③ 其它 IO → degradation
  }
  try {
    return { kind: 'ok', data: JSON.parse(raw) };
  } catch (e) {
    return { kind: 'bad', reason: clip(e && e.message, 160) };                // ② 坏 JSON → degradation
  }
}

// 只接受「真的降级」来源：bad（坏 JSON）/ io（不可读）。
// missing 不是降级——文件还没生成时调用方应先按 notice 处理；误传会把缺失说成
// 「解析失败（undefined）」。未知 kind 同样是调用方 bug，抛错而不是编一句话（代码评审 🔵 #6）。
export function sourceDegradation(label, src, fix) {
  const kind = src && src.kind;
  if (kind === 'missing') {
    throw new Error('lore: sourceDegradation does not accept kind "missing"——缺失应由调用方按 notice 处理，不是降级');
  }
  if (kind !== 'bad' && kind !== 'io') {
    throw new Error('lore: sourceDegradation got unknown src.kind: ' + String(kind) + '（只接受 "bad" / "io"）');
  }
  const why = kind === 'io' ? '不可读（' + String(src.reason) + '）' : '解析失败（' + String(src.reason) + '）';
  return label + ' ' + why + '——已跳过该数据源；' + fix + '。';
}

export function fieldDegradation(label, field, value, fix) {
  const state = value === undefined ? '缺失' : '不是数组';
  return label + ' 的 ' + field + ' ' + state + '——已跳过该字段；' + fix + '。';
}

export function entryDegradation(label, field, dropped, fix) {
  return label + ' 有 ' + dropped + ' 条 ' + field + ' 条目结构不合规，已跳过；' + fix + '。';
}

// degradation / hint 排在最前面：调用方截断显示时先看到「坏了」，而不是空数组。
export function withDegradation(payload, lines, hint) {
  if (!lines || !lines.length) return payload;
  const out = { degradation: lines.slice() };
  for (const [key, value] of Object.entries(payload)) out[key] = value;
  if (!('hint' in out) && hint) out.hint = hint;
  return out;
}

// 条目级契约：字段是数组 **不等于** 条目可用——下游直接取 m.id / e.from / t.module，
// [null] 会抛 TypeError 被报成 isError，违背「结构不合规 → degradation + 最小骨架、不抛错」。
// modules 要 string id、edges 要 string from + to、tour 与 entryPoints 要 string module
// （2026-12-09 评审 #2：四类同属「下游直接取成员会 TypeError」的风险）。
export const isModuleEntry = (entry) => !!entry && typeof entry === 'object' && typeof entry.id === 'string';
export const isEdgeEntry = (entry) => !!entry
  && typeof entry === 'object' && typeof entry.from === 'string' && typeof entry.to === 'string';
export const isTourEntry = (entry) => !!entry && typeof entry === 'object' && typeof entry.module === 'string';
export const isEntryPointEntry = (entry) => !!entry && typeof entry === 'object' && typeof entry.module === 'string';

// 过滤一个已通过字段级校验的数组字段：保留结构合规的条目，丢掉的条数进 degradation。
// 返回丢弃条数——调用方靠它区分「本来就是空图」与「条目被过滤光」（两者处置不同）。
export function takeEntries(map, field, keep, degradation) {
  const value = map[field];
  if (!Array.isArray(value)) return 0;                // 字段级缺失 / 类型错已由调用方处理
  const kept = value.filter(keep);
  const dropped = value.length - kept.length;
  if (dropped) degradation.push(entryDegradation('map.json', field, dropped, FIX));
  map[field] = kept;
  return dropped;
}

// 字段级 + 条目级一起做（取两份旧实现里较严的那份）：
//   字段缺失 / 类型错（含 modules 不是数组）→ 该字段记 degradation、从载荷里删掉；
//   modules 不是数组 → 整源不可用；条目被过滤光 → 整源不可用（最小骨架 + degradation）；
//   modules: [] 且一条没丢 = **合法空图**，照常返回（判据必须 dropped > 0，2026-12-09 评审 #4）。
// 返回值另有 level（降级**粒度**，计划 §7.15）：map === null → 'source'（含「过滤后 modules 为空」这条路）；
// map 可用但有降级行 → 'field'；无降级 → null。level 只在模块内部供调用方选 hint，**绝不进对外载荷**。
// docs / tests / unresolved 不做条目级校验（计划 §7.12 评审 #2 的决定，不是遗漏）：
// docs/tests 是地图 v5/v4 新增，当前无工具直接 .map(m => m.id) 解引用；unresolved 原样透传。
// 将来若有消费方直接取成员，再在这里补一条 keep 函数即可。
export function takeMap(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { map: null, degradation: ['map.json 结构不合规（顶层不是对象）——已跳过该数据源；' + FIX + '。'], level: 'source' };
  }
  const map = { ...raw };
  const degradation = [];
  for (const field of MAP_ARRAY_FIELDS) {
    const value = raw[field];
    if (Array.isArray(value)) continue;
    degradation.push(fieldDegradation('map.json', field, value, FIX));
    delete map[field];
    if (field === 'modules') return { map: null, degradation, level: 'source' };   // 没有模块表 → 整个数据源不可用
  }
  // tour[].module 归一（唯一实现见 normalizeMapTour）：必须在条目级校验**之前**做——
  // isTourEntry 要求字符串 module，旧格式（module 是模块对象）会被整条丢掉，用户看到的是
  // 「路线空了」而不是「地图旧了」。归一中被丢弃的条目（module 既不是字符串、也没有字符串 id）
  // 仍按条目级违约如实报数：归一前先数一遍，保证降级行顺序与文案与归一前完全一致。
  const rawTour = Array.isArray(raw.tour) ? raw.tour : null;
  let tourDroppedByNormalize = 0;
  if (rawTour) {
    const normalized = normalizeMapTour(map);
    tourDroppedByNormalize = rawTour.length - normalized.tour.length;
    map.tour = normalized.tour;
  }
  const droppedModules = takeEntries(map, 'modules', isModuleEntry, degradation);
  takeEntries(map, 'edges', isEdgeEntry, degradation);
  if (tourDroppedByNormalize) degradation.push(entryDegradation('map.json', 'tour', tourDroppedByNormalize, FIX));
  takeEntries(map, 'tour', isTourEntry, degradation);   // 归一后应恒为 0（保留入口，仍走同一份条目级过滤）
  takeEntries(map, 'entryPoints', isEntryPointEntry, degradation);
  if (map.modules.length === 0 && droppedModules > 0) {
    // 条目被过滤光 → 整源不可用（与「modules 不是数组」同一处置：最小骨架 + degradation）。
    // 判据必须是 dropped > 0：modules: [] 且一条没丢是**合法空图**（仓库本来就没有可抽取模块，
    // lore map 正常产出），把它当坏源会让人去「重新生成」一个注定还是空的地图。
    degradation.push('map.json 过滤后 modules 为空——' + droppedModules + ' 条模块条目结构不合规被跳过，没有可查询的模块，已按最小骨架返回；' + FIX + '。');
    return { map: null, degradation, level: 'source' };
  }
  return { map, degradation, level: degradation.length ? 'field' : null };
}

// 结构完整的最小骨架：字段都在、内容为空（数组 → []、generated → null）。
export function mapSkeleton() {
  return { generated: null, modules: [], layers: [], edges: [], tour: [], entryPoints: [], unresolved: [] };
}
