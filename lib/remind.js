// lib/remind.js —— t-32 被动提醒的候选选择（计划 §7.11-3）：纯函数、零 IO。
//
// pickRelatedUnread({ map, readKeys, reminders, pageKey, limit = 3 }) → [{ id, title, why }]
//
// limit 口径（计划 §7.18.2 / t-50，与 lib/impact.js 的 intOption 同一纪律）：
//   · 缺省（undefined / null）→ REMIND_LIMIT；
//   · **显式给出**但非法（0、负数、小数、非数字）→ 抛错，绝不静默回落到默认值
//     （静默回落＝调用方以为自己的 limit 生效了，其实没有——这正是同仓两种纪律要消掉的那一种）。
//
// 候选池 = 地图里当前页 **1–REMIND_MAX_HOP 跳**的上下游邻居（upstream = 谁 import 当前页；
// downstream = 当前页 import 谁，方向口径沿用 impact.js 的 adjacency：modules[].upstream/downstream
// 与 edges[] 的并集）。每个候选自带**真实 hop**（BFS 最小跳数），不是恒为 1。
// 排除：当前页自己 / 已整档读过的页（readKeys）/ 关系级提醒已达上限的
//       （reminders['<pageKey>|<cand>'] >= REMIND_MAX_PER_RELATION，设计原文：每对最多提醒 2 次）。
// 排序钉死（设计 §7.11-3 / 评审 #6）：① 同层优先 ② 同层内 hop 升序 ③ 同 hop 按模块 id 字典序；
// **同层不足 limit 条时用 hop 更大的邻居补足**——补足候选走同一套排序键（先同层，再 hop，再 id），
// 所以「同层不够就把 2 跳、3 跳的补进来」是排序的自然结果，不另写一段特判。
// why（设计原文两档）：
//   · hop = 1：对方 import 当前页（cand ∈ upstream）→ WHY_UPSTREAM；当前页 import 对方 → WHY_DOWNSTREAM
//     （同一对双向 import 且同为 1 跳时按上游口径说「谁在用我」）；
//   · hop > 1：间接相关（相隔 N 跳）——绝不把多跳候选冒充成直接邻居。
// title：地图模块自带 title 优先，否则用模块 id（MCP 层再用 manifest 的页面标题覆盖）。
import { reachHops } from './impact.js';

export const REMIND_LIMIT = 3;
export const REMIND_MAX_PER_RELATION = 2;
// 候选池最多看 3 跳：2 跳用于「同层不足 3 条时补足」，3 跳是补足仍不够时的兜底上限
// （再远的邻居已经很难说清「为什么和这页有关」，不无限放宽）。
export const REMIND_MAX_HOP = 3;
export const WHY_UPSTREAM = '它 import 了当前页讲的模块';
export const WHY_DOWNSTREAM = '当前页 import 了它';

// hop > 1 的 why 文案（设计 §7.11-3 之外必须区分的一档：多跳候选要明说是间接相关）。
export function whyIndirect(hop) {
  return '间接相关（相隔 ' + hop + ' 跳）';
}

const cmpStr = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

// 与 lib/impact.js 的 intOption 同口径（参数纪律：非法即报错，不静默回落成默认值）。
// 缺省（undefined / null）才用 fallback——显式传 0 / 负数 / 小数 / 非数字一律抛错。
function limitOption(value, fallback, name) {
  if (value === undefined || value === null) return fallback;
  if (!Number.isInteger(value) || value < 1) {
    throw new Error(name + ' must be a positive integer');
  }
  return value;
}

function modulesOf(map) {
  return (Array.isArray(map && map.modules) ? map.modules : [])
    .filter(m => m && typeof m.id === 'string' && m.id);
}

// 每个候选的真实 hop（BFS 最小跳数）：**一次** reachHops（depth = REMIND_MAX_HOP）直接取 hops。
// 不再用「逐层闭包差集」还原（那要 depth 1..REMIND_MAX_HOP 各查一遍，每遍还重建整张邻接表——
// 计划 §7.17.1 / t-38），两个方向共 2 次查询。复用 impact.js 的同一份 BFS，不在本模块另写邻接。
function hopsByModule(map, pageKey, direction) {
  return reachHops(map, pageKey, { direction, depth: REMIND_MAX_HOP }).hops;
}

export function pickRelatedUnread({ map, readKeys, reminders, pageKey, limit = REMIND_LIMIT } = {}) {
  // 先校验 limit：显式非法值是调用方的错，与「这一页有没有邻居」无关，所以在任何早退之前抛。
  const max = limitOption(limit, REMIND_LIMIT, 'pickRelatedUnread: limit');
  const key = String(pageKey ?? '').trim();
  if (!key) return [];
  const modules = modulesOf(map);
  const self = modules.find(m => m.id === key) ?? null;
  if (!self) return [];                                   // 不在图里 → 无从谈关联（不猜）
  const read = new Set((Array.isArray(readKeys) ? readKeys : []).map(String));
  const counts = reminders && typeof reminders === 'object' && !Array.isArray(reminders) ? reminders : {};
  const upstream = hopsByModule(map, key, 'upstream');
  const downstream = hopsByModule(map, key, 'downstream');
  const selfLayer = Number.isInteger(self.layer) ? self.layer : null;
  const byId = new Map(modules.map(m => [m.id, m]));

  const candidates = [];
  for (const id of new Set([...upstream.keys(), ...downstream.keys()])) {
    if (id === key) continue;
    const module = byId.get(id) ?? null;
    if (!module) continue;                                // 地图里没有这条 id → 不是候选
    if (read.has(id)) continue;                           // 已整档读过 → 不再提醒
    const relation = key + '|' + id;
    if (Number(counts[relation]) >= REMIND_MAX_PER_RELATION) continue;   // 关系级上限已到 → 不再出现
    const upHop = upstream.get(id) ?? Infinity;
    const downHop = downstream.get(id) ?? Infinity;
    const hop = Math.min(upHop, downHop);
    const layer = Number.isInteger(module.layer) ? module.layer : null;
    candidates.push({
      id,
      title: typeof module.title === 'string' && module.title ? module.title : id,
      // hop = 1 分方向（同跳双向时优先上游）；hop > 1 只给「间接相关」，不冒充直接邻居。
      why: hop === 1 ? (upHop <= downHop ? WHY_UPSTREAM : WHY_DOWNSTREAM) : whyIndirect(hop),
      layer,
      hop,
      sameLayer: selfLayer !== null && layer === selfLayer ? 0 : 1,
    });
  }

  // 三键排序：同层优先 → hop 升序 → id 字典序。跨层候选只可能出现在同层候选之后，
  // 于是「同层不足 limit 条时用 hop 更大的邻居补足」自动成立。
  candidates.sort((a, b) => (a.sameLayer - b.sameLayer) || (a.hop - b.hop) || cmpStr(a.id, b.id));
  return candidates.slice(0, max).map(c => ({ id: c.id, title: c.title, why: c.why }));
}
