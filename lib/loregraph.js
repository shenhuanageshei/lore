// lib/loregraph.js —— t-29 数据层：lore_graph 的只读图查询载荷（纯读，零写盘）。
//
// 依据：计划 §7.10 + 接线指引 docs/superpowers/notes/2026-12-09-lore-graph-host-wiring.md。
// 口径与 MCP 的 lore_map 一致：同一份 <loreDir>/map.json、同一个 lib/outcap.js 预算闸（6,000 字符）、
// 同一套查询参数（{ module? }）——不新增第二套图口径。
//
// 四类降级语义（与 MCP 同纪律，绝不用 ?? [] 把「不知道」说成「没有」）：
//   ① 数据源缺失（ENOENT）        → { notice }（不抛错）
//   ② 坏 JSON / 结构不合规        → { degradation, 结构完整最小骨架 }（不抛错）
//   ③ 其它 IO（EACCES / EISDIR…） → 同样 degradation（数据源不可用，不是调用方用错）
//   ④ 输入错误（未知模块）        → 抛错（宿主据此报 isError，不当降级吞掉）
//
// 只读承诺：本模块只读 map.json，不写任何文件、不建目录、不动全局状态。
//
// 关于 takeMap 的两份实现：lib/mcp.js 的 takeMap 未导出，且 mcp.js 是 stdio 服务端
// （import 即挂 readline 监听），不能被数据层引入。因此这里按同一规则重写字段级校验
// （MAP_ARRAY_FIELDS + modules 缺失即整源不可用），并**在字段级之上补了条目级校验**：
// modules 条目需 string id、edges 条目需 string from/to；被滤掉的条数写进 degradation。
// 「过滤后 modules 为空」（dropped > 0 && 剩下 0 条）才算整源不可用；**modules: [] 且一条没丢**
// 是仓库本来就没有可抽取模块的合法空图（lore map 的正常产出），照常返回其余段
// （2026-12-09 评审 #4）。lib/mcp.js 侧尚未补同一条目级规则（两份实现收敛
// 登记在计划 §7.5 余项 H）；若要收敛成单一实现，需改 lib/mcp.js 抽出共享模块。

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { layerSummary, moduleNeighbors } from './graph.js';
import { capPayload, DEFAULT_LIMIT } from './outcap.js';

const FIX = '跑 "lore map" 重新生成地图';

const NOTICE = 'map.json 还没生成：跑 "lore map" 之后，lore_graph 才有内容。';

// 降级提示（数据源坏了不是调用方用错：能返回多少返回多少，绝不只给一行报错）。
const HINT = '地图数据源不可用：' + FIX + '后再查；损坏的 JSON 不会自动修复。';

const MAP_ARRAY_FIELDS = ['modules', 'edges', 'tour', 'entryPoints', 'unresolved'];

function clip(value, max = 160) {
  const s = String(value ?? '');
  return s.length > max ? s.slice(0, max) + '…' : s;
}

// 读一个 JSON 数据源，只回答「怎么了」，不抛错：{ kind: 'ok' | 'missing' | 'bad' | 'io' }。
function readJsonSource(path) {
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

function sourceDegradation(label, src, fix) {
  const why = src.kind === 'io' ? '不可读（' + String(src.reason) + '）' : '解析失败（' + String(src.reason) + '）';
  return label + ' ' + why + '——已跳过该数据源；' + fix + '。';
}

function fieldDegradation(label, field, value, fix) {
  const state = value === undefined ? '缺失' : '不是数组';
  return label + ' 的 ' + field + ' ' + state + '——已跳过该字段；' + fix + '。';
}

function entryDegradation(label, field, dropped, fix) {
  return label + ' 有 ' + dropped + ' 条 ' + field + ' 条目结构不合规，已跳过；' + fix + '。';
}

// degradation / hint 排在最前面：调用方截断显示时先看到「坏了」，而不是空数组。
function withDegradation(payload, lines, hint) {
  if (!lines || !lines.length) return payload;
  const out = { degradation: lines.slice() };
  for (const [key, value] of Object.entries(payload)) out[key] = value;
  if (!('hint' in out) && hint) out.hint = hint;
  return out;
}

// 条目级契约：modules 条目要有 string id、edges 条目要有 string from/to。
// 字段是数组 **不等于** 条目可用——下游 payload 直接取 m.id / e.from，[null] 会抛 TypeError
// 被宿主报成 isError，违背文件头「结构不合规 → degradation + 最小骨架、不抛错」的承诺
// （2026-12-09 代码评审 #1）。
const isModuleEntry = (entry) => !!entry && typeof entry === 'object' && typeof entry.id === 'string';
const isEdgeEntry = (entry) => !!entry
  && typeof entry === 'object' && typeof entry.from === 'string' && typeof entry.to === 'string';

// 过滤一个已通过字段级校验的数组字段：保留结构合规的条目，丢掉的条数进 degradation。
// 返回丢弃条数——调用方靠它区分「本来就是空图」与「条目被过滤光」（两者处置不同）。
function takeEntries(map, field, keep, degradation) {
  const value = map[field];
  if (!Array.isArray(value)) return 0;                // 字段级缺失 / 类型错已由调用方处理
  const kept = value.filter(keep);
  const dropped = value.length - kept.length;
  if (dropped) degradation.push(entryDegradation('map.json', field, dropped, FIX));
  map[field] = kept;
  return dropped;
}

// 字段级契约：modules / edges / tour / entryPoints / unresolved 必须是数组；
// 缺字段或类型错 → 该字段记 degradation 并从载荷里删掉（绝不用 ?? [] 说成「没有」）。
function takeMap(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { map: null, degradation: ['map.json 结构不合规（顶层不是对象）——已跳过该数据源；' + FIX + '。'] };
  }
  const map = { ...raw };
  const degradation = [];
  for (const field of MAP_ARRAY_FIELDS) {
    const value = raw[field];
    if (Array.isArray(value)) continue;
    degradation.push(fieldDegradation('map.json', field, value, FIX));
    delete map[field];
    if (field === 'modules') return { map: null, degradation };      // 没有模块表 → 整个数据源不可用
  }
  const droppedModules = takeEntries(map, 'modules', isModuleEntry, degradation);
  takeEntries(map, 'edges', isEdgeEntry, degradation);
  if (map.modules.length === 0 && droppedModules > 0) {
    // 条目被过滤光 → 整源不可用（与「modules 不是数组」同一处置：最小骨架 + degradation）。
    // 判据必须是 dropped > 0：modules: [] 且一条没丢是**合法空图**（仓库本来就没有可抽取模块，
    // lore map 正常产出），把它当坏源会让人去「重新生成」一个注定还是空的地图（评审 #4）。
    degradation.push('map.json 过滤后 modules 为空——' + droppedModules + ' 条模块条目结构不合规被跳过，没有可查询的模块，已按最小骨架返回；' + FIX + '。');
    return { map: null, degradation };
  }
  return { map, degradation };
}

// 结构完整的最小骨架：字段都在、内容为空（数组 → []、generated → null）。
function mapSkeleton() {
  return { generated: null, modules: [], layers: [], edges: [], tour: [], entryPoints: [], unresolved: [] };
}

// buildGraphPayload(loreDir, args = {}) → 只读图查询载荷。
//   args.module 给了 → 单模块上下文（上游 / 下游 / 外部包 / 层 / 路线步），与 MCP lore_map 同语义；
//   不给 → 全图（模块 / 层 / 边 / 路线 / 入口 / 未解析）。
//   args.id 是 MCP 既有的同义别名（lore_map 的旧参数），一并认，不新增口径。
export function buildGraphPayload(loreDir, args = {}) {
  const src = readJsonSource(join(loreDir, 'map.json'));
  if (src.kind === 'missing') return { notice: NOTICE };              // ① 缺失 → notice（不变）

  const taken = src.kind === 'ok'
    ? takeMap(src.data)
    : { map: null, degradation: [sourceDegradation('map.json', src, FIX)] };
  const degradation = taken.degradation.slice();

  if (!taken.map) {
    return capPayload(withDegradation(mapSkeleton(), degradation, HINT), { limit: DEFAULT_LIMIT, priority: 'map' });
  }

  const map = taken.map;
  const requested = args?.module ?? args?.id ?? null;
  if (requested) {
    const detail = moduleNeighbors(map, requested);
    if (!detail) throw new Error('unknown module: ' + requested);      // ④ 输入错误 → 抛错（不是降级）
    return capPayload(withDegradation(detail, degradation, HINT), { limit: DEFAULT_LIMIT, priority: 'map-module' });
  }

  const payload = {
    generated: map.generated ?? null,
    modules: map.modules.map(m => ({
      id: m.id,
      layer: m.layer ?? null,
      layerName: m.layerName ?? null,
      fanIn: m.fanIn ?? 0,
      fanOut: m.fanOut ?? 0,
      extracted: m.extracted !== false,
      tourStep: Array.isArray(map.tour) ? (map.tour.find(t => t && t.module === m.id)?.step ?? null) : null,
    })),
    layers: layerSummary(map.modules),
  };
  if (map.modules.length === 0) {
    // 合法空图（不是坏源）：modules 本来就是空数组、没有任何条目被过滤掉。
    // 文案与「过滤后 modules 为空」刻意不同——后者走最小骨架 + degradation（见 takeMap）。
    payload.note = '地图里没有模块（map.json 的 modules 是空数组）——这是合法空图，不是数据源损坏；先确认 config.map 的 code_roots 指对了目录，再重跑 lore map。';
  }
  // 可选段：字段不合规已被 takeMap 删掉并记了 degradation —— 这里只输出「真实存在」的段。
  if (Array.isArray(map.edges)) payload.edges = map.edges.map(e => ({ from: e.from, to: e.to, kind: e.kind ?? 'import' }));
  if (Array.isArray(map.tour)) payload.tour = map.tour;
  if (Array.isArray(map.entryPoints)) payload.entryPoints = map.entryPoints;
  if (Array.isArray(map.unresolved)) payload.unresolved = map.unresolved;
  return capPayload(withDegradation(payload, degradation, HINT), { limit: DEFAULT_LIMIT, priority: 'map' });
}
