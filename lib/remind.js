// lib/remind.js —— t-32 被动提醒的候选选择（计划 §7.11-3）：纯函数、零 IO。
//
// pickRelatedUnread({ map, readKeys, reminders, pageKey, limit = 3 }) → [{ id, title, why }]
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
import { closureOf } from './impact.js';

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

function modulesOf(map) {
  return (Array.isArray(map && map.modules) ? map.modules : [])
    .filter(m => m && typeof m.id === 'string' && m.id);
}

// 每个候选的真实 hop（BFS 最小跳数）。closureOf 只回 id（内部按 hop 排序但不外传 hop），
// 这里用 depth = 1..REMIND_MAX_HOP 的累积闭包做差集还原：depth=d 的闭包减去 depth=d-1 的，
// 新出现的 id hop 恰为 d。复用 impact.js 的同一份 BFS，不在本模块另写邻接。
// （impact.js 不在本轮的允许改动面内，故不从那边加 hop 导出。）
function hopsByModule(map, pageKey, direction) {
  const hops = new Map();
  let seenBefore = new Set();
  for (let depth = 1; depth <= REMIND_MAX_HOP; depth++) {
    const reached = new Set(closureOf(map, pageKey, { direction, depth }));
    for (const id of reached) {
      if (seenBefore.has(id) || hops.has(id)) continue;
      hops.set(id, depth);
    }
    seenBefore = reached;
  }
  return hops;
}

export function pickRelatedUnread({ map, readKeys, reminders, pageKey, limit = REMIND_LIMIT } = {}) {
  const key = String(pageKey ?? '').trim();
  if (!key) return [];
  const modules = modulesOf(map);
  const self = modules.find(m => m.id === key) ?? null;
  if (!self) return [];                                   // 不在图里 → 无从谈关联（不猜）
  const max = Number.isInteger(limit) && limit > 0 ? limit : REMIND_LIMIT;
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
