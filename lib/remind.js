// lib/remind.js —— t-32 被动提醒的候选选择（计划 §7.11-3）：纯函数、零 IO。
//
// pickRelatedUnread({ map, readKeys, reminders, pageKey, limit = 3 }) → [{ id, title, why }]
//
// 候选 = 地图里当前页的**直接**上下游邻居（upstream = 谁 import 当前页；downstream = 当前页 import 谁，
// 方向口径沿用 impact.js 的 adjacency：modules[].upstream/downstream 与 edges[] 的并集）。
// 排除：当前页自己 / 已整档读过的页（readKeys）/ 关系级提醒已达上限的
//       （reminders['<pageKey>|<cand>'] >= REMIND_MAX_PER_RELATION，设计原文：每对最多提醒 2 次）。
// 排序钉死（评审 #6）：① 同层优先 ② 同层内 hop 升序 ③ 同 hop 按模块 id 字典序；
// 同层不足 limit 条时用其余层的邻居补足（其余层内部沿用同一套 hop → id 次序）。
//   · 候选池只有直接邻居，hop 恒为 1——多跳候选的 why 文案设计未定义，故不纳入（见交付报告）。
// why（人话，设计原文钉死两种）：
//   · 对方 import 当前页（cand ∈ upstream）→ WHY_UPSTREAM（「它 import 了当前页讲的模块」）；
//   · 当前页 import 对方（cand ∈ downstream）→ WHY_DOWNSTREAM（「当前页 import 了它」）。
// title：地图模块自带 title 优先，否则用模块 id（MCP 层再用 manifest 的页面标题覆盖）。
import { closureOf } from './impact.js';

export const REMIND_LIMIT = 3;
export const REMIND_MAX_PER_RELATION = 2;
export const WHY_UPSTREAM = '它 import 了当前页讲的模块';
export const WHY_DOWNSTREAM = '当前页 import 了它';

const cmpStr = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

function modulesOf(map) {
  return (Array.isArray(map && map.modules) ? map.modules : [])
    .filter(m => m && typeof m.id === 'string' && m.id);
}

// 直接邻居（hop = 1）：复用 impact.js 的 closureOf（同一份 BFS，不在本模块再写一套邻接）。
// closureOf 已丢弃自环与地图外的 id——外部包不会被当成邻居。
function directNeighbors(map, pageKey, direction) {
  return new Set(closureOf(map, pageKey, { direction, depth: 1 }));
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
  const upstream = directNeighbors(map, key, 'upstream');
  const downstream = directNeighbors(map, key, 'downstream');
  const selfLayer = Number.isInteger(self.layer) ? self.layer : null;
  const byId = new Map(modules.map(m => [m.id, m]));

  const candidates = [];
  const seen = new Set();
  for (const id of [...upstream, ...downstream]) {
    if (id === key || seen.has(id)) continue;
    seen.add(id);
    const module = byId.get(id) ?? null;
    if (!module) continue;                                // 地图里没有这条 id → 不是候选
    if (read.has(id)) continue;                           // 已整档读过 → 不再提醒
    const relation = key + '|' + id;
    if (Number(counts[relation]) >= REMIND_MAX_PER_RELATION) continue;   // 关系级上限已到 → 不再出现
    const layer = Number.isInteger(module.layer) ? module.layer : null;
    candidates.push({
      id,
      title: typeof module.title === 'string' && module.title ? module.title : id,
      why: upstream.has(id) ? WHY_UPSTREAM : WHY_DOWNSTREAM,
      layer,
      hop: 1,                                             // 候选池 = 直接邻居
      sameLayer: selfLayer !== null && layer === selfLayer ? 0 : 1,
    });
  }

  candidates.sort((a, b) => (a.sameLayer - b.sameLayer) || (a.hop - b.hop) || cmpStr(a.id, b.id));
  return candidates.slice(0, max).map(c => ({ id: c.id, title: c.title, why: c.why }));
}
