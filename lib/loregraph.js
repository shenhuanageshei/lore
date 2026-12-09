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
// 读取 / 字段级 + 条目级校验 / 降级文案 / 最小骨架全部来自 lib/mapload.js（计划 §7.12-H 的单一
// 实现）：本模块与 lib/mcp.js 共用这一份，不再各自维护（旧的两份实现早已漂移——loregraph 侧多做
// 条目级校验、mcp 侧没有，modules:[null] 在 MCP 侧会抛 TypeError 被报成 isError）。
// 「过滤后 modules 为空」才算整源不可用；modules: [] 且一条没丢是合法空图（2026-12-09 评审 #4）——
// 两种处置的差别在 mapload.js 的 takeMap 里，本模块只消费结果。

import { join } from 'node:path';
import { layerSummary, moduleNeighbors } from './graph.js';
import { capPayload, DEFAULT_LIMIT } from './outcap.js';
import { FIX, readJsonSource, sourceDegradation, takeMap, mapSkeleton, withDegradation } from './mapload.js';

const NOTICE = 'map.json 还没生成：跑 "lore map" 之后，lore_graph 才有内容。';

// 降级提示（数据源坏了不是调用方用错：能返回多少返回多少，绝不只给一行报错）。
const HINT = '地图数据源不可用：' + FIX + '后再查；损坏的 JSON 不会自动修复。';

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
