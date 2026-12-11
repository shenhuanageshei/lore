// lib/impact.js —— t-28 影响面 / 上下文包 / 全仓骨架（纯函数、零 IO）。
//
// 输入 = lib/map.js 生成的 map（modules[] / edges[]）；输出 = 可直接打印或 JSON 化的对象。
// 本模块不做任何 I/O：读 map、判断页面是否存在、打印都由调用方负责
// （页面存在性用回调注入，见 contextOf 的 pageExists）。
//
// 口径（计划 §7.2，2026-12-06 owner 确认）：
//   · 影响面只走**反向边**（谁依赖我 = upstream）做多跳 BFS；正向依赖由 t-30 的 symbol / refs 覆盖；
//   · 同一模块取**最小 hop**（BFS 首次到达即最短）；visited 去重，绝不重复展开；
//   · 环不会导致无限展开（visited 去重保证有限步终止）；环的**上报**在「depth 内可见子图」上
//     单独做一次 DFS——不能只靠 BFS 就地判定：BFS 的 visited 是「已到达过」而不是「在当前路径上」，
//     兄弟分支先到达某个节点时，后到的那条边仍在环上却不会再入队，就地判定会漏环；
//   · depth 默认 2、limit 默认 50；结果被截断时 total / returned / truncated 必报（绝不静默截断）；
//   · closureOf（t-33）= impactOf 与 lib/testmap.js **共用的一份**多跳 BFS（direction = upstream / downstream；
//     depth 缺省 = 完整闭包）。方向或跳数非法一律报错——静默按 upstream 处理会让「间接测试」整档方向反掉；
//   · reachHops（t-38）= 同一份 BFS 的 **hop 保留面**：closureOf 只回 id，需要「这个邻居几跳」的调用方
//     （lib/remind.js）用它一次拿到 hops；绝不写第二份 BFS，closureOf 的兼容面不变；
//   · 「归属文档」= 该模块自己的 wiki 页面，不是 docs/ 下的 md（docs ↔ 代码的边留给 t-31）；
//     页面路径复用 lib/assemble.js 的 pageRelFor（单一真源，绝不在这里另写一套 slug 规则）；
//   · cycles（overviewOf）= **模块级互相依赖**（A→B 且 B→A 的模块对），不叫「目录级」；
//     orphanCandidates 不属本任务范围，所以不返回（t-28 评审：语义未定义）；
//   · moduleTotal（overviewOf）= 通过 modulesOf 过滤后的模块数：CLI 的「共 N 个模块」直接用它
//     （单一真源，不在 lib/cli.js 里复制一份过滤判定）。
//
// 邻接关系取「modules[].upstream / downstream」与「edges[]」的并集：两者是同一份地图的两种表示，
// 正常地图里恒等；夹具只给其中一种时也能工作（不静默把缺的那一半当成「没有依赖」）。
import { pageRelFor } from './assemble.js';

export const DEFAULT_IMPACT_DEPTH = 2;
export const DEFAULT_IMPACT_LIMIT = 50;
export const DEFAULT_HUB_LIMIT = 10;

function cmpStr(a, b) { return a < b ? -1 : a > b ? 1 : 0; }
function asArray(value) { return Array.isArray(value) ? value : []; }
function modulesOf(map) {
  return asArray(map && map.modules).filter(m => m && typeof m.id === 'string' && m.id);
}

// 正整数参数的唯一实现（导出给 lib/remind.js 等调用方复用，绝不写第二份——两份实现
// 迟早会在「0 / -1 / 1.5 / '2' 怎么报错」这种边角上各自漂移）。
// 缺省（undefined / null）→ fallback；显式给出但非法 → 抛错，不静默回落成默认值
// （回落 = 用户以为过滤生效了，其实没有）。
export function intOption(value, fallback, name) {
  if (value === undefined || value === null) return fallback;
  if (!Number.isInteger(value) || value < 1) {
    throw new Error(name + ' must be a positive integer');
  }
  return value;
}

// 邻接表：upstream(X) = 依赖 X 的模块（入边），downstream(X) = X 依赖的模块（出边）。
// 自环（模块 import 自己）与地图外的 id 一律丢弃——它们不是「另一个模块」。
function adjacency(map, modules) {
  const ids = new Set(modules.map(m => m.id));
  const upstream = new Map(modules.map(m => [m.id, new Set()]));
  const downstream = new Map(modules.map(m => [m.id, new Set()]));
  const link = (from, to) => {
    if (from === to || !ids.has(from) || !ids.has(to)) return;
    downstream.get(from).add(to);
    upstream.get(to).add(from);
  };
  for (const edge of asArray(map && map.edges)) {
    if (!edge || typeof edge.from !== 'string' || typeof edge.to !== 'string') continue;
    link(edge.from, edge.to);
  }
  for (const module of modules) {
    if (Array.isArray(module.upstream)) for (const id of module.upstream) if (typeof id === 'string') link(id, module.id);
    if (Array.isArray(module.downstream)) for (const id of module.downstream) if (typeof id === 'string') link(module.id, id);
  }
  const sorted = list => [...list].sort(cmpStr);
  return {
    upstream: new Map(modules.map(m => [m.id, sorted(upstream.get(m.id))])),
    downstream: new Map(modules.map(m => [m.id, sorted(downstream.get(m.id))])),
    ids,
  };
}

// ---------- 邻接表按 map 对象记忆化（t-38 根因治理，计划 §7.17.1） ----------
// 同一张地图上无论查多少次、查几个模块，邻接表**只构建一次**：remind 的一次整档读原来要沿
// 累积闭包差集重建 6 遍整张表（2 方向 × depth 1..3），大仓上是纯浪费。
// 缓存键 = map 对象本身（WeakMap：地图对象被回收时缓存随之消失，不制造常驻内存）。
// 前提：地图对象按**不可变**对待（map.json 的产物只读）。若将来有调用方原地改地图，
// 必须换新对象或即时失效缓存——这里刻意不做深比较（每次查询重扫全图就回到原来的问题）。
// 非对象 map（null / undefined）无法当 WeakMap 键：按「每次现建」处理，并同样计数。
const adjacencyCache = new WeakMap();
let bfsBuilds = 0;

function buildAdjacency(map) {
  bfsBuilds += 1;
  return adjacency(map, modulesOf(map));
}

function adjacencyFor(map) {
  if (map === null || (typeof map !== 'object' && typeof map !== 'function')) return buildAdjacency(map);
  const cached = adjacencyCache.get(map);
  if (cached) return cached;
  const built = buildAdjacency(map);
  adjacencyCache.set(map, built);
  return built;
}

// 仅供测试/诊断：邻接表的**累计构建次数**与计数复位（复位只清计数，不清缓存——
// 「同一 map 只建一次」要靠缓存跨调用存活才能验证）。**生产代码不得依赖这两个函数。**
export function bfsBuildCount() { return bfsBuilds; }
export function resetBfsBuildCount() { bfsBuilds = 0; }

// 环的规范化：去掉闭合重复项，旋转到字典序最小的 id 开头，再把首项补回末尾。
// 同一条环从不同支被发现时（起点不同）得到同一个 key，只报一次。
function canonicalCycle(cycle) {
  const open = cycle.slice(0, -1);
  let best = 0;
  for (let i = 1; i < open.length; i++) if (cmpStr(open[i], open[best]) < 0) best = i;
  const rotated = [...open.slice(best), ...open.slice(0, best)];
  return [...rotated, rotated[0]];
}

// 环检测（只在上报层做，不影响 BFS 的有限性）：对「depth 内可见子图」做确定性 DFS，
// 命中灰色节点（当前 DFS 栈上）就是回边 = 一个环；环路径取栈上自该节点起的片段并规范化。
// 环只在可见子图内上报——更深的环需要更大的 depth（这是 depth 的定义，不是漏报）。
function findCycles(nodes, upstream) {
  const WHITE = 0; const GRAY = 1; const BLACK = 2;
  const color = new Map([...nodes].map(id => [id, WHITE]));
  const cycles = [];
  const seen = new Set();
  for (const root of [...nodes].sort(cmpStr)) {
    if (color.get(root) !== WHITE) continue;
    const stack = [root];
    const frameIndex = [0];
    const onStack = new Map([[root, 0]]);
    color.set(root, GRAY);
    while (stack.length > 0) {
      const current = stack[stack.length - 1];
      const nexts = upstream.get(current) ?? [];
      const i = frameIndex[frameIndex.length - 1];
      if (i >= nexts.length) {
        color.set(current, BLACK);
        onStack.delete(current);
        stack.pop();
        frameIndex.pop();
        continue;
      }
      frameIndex[frameIndex.length - 1] = i + 1;
      const next = nexts[i];
      if (!color.has(next)) continue;            // 不在 depth 内的可见子图 → 不是本次要报的环
      if (color.get(next) === GRAY) {
        const at = onStack.get(next);
        if (at !== undefined) {
          const cycle = canonicalCycle([...stack.slice(at), next]);
          const key = cycle.join('\u0000');
          if (!seen.has(key)) { seen.add(key); cycles.push(cycle); }
        }
        continue;                                  // 回边：不深入（该支到此为止）
      }
      if (color.get(next) === BLACK) continue;     // 已完成的子树（同一条环不重复报）
      color.set(next, GRAY);
      onStack.set(next, stack.length);
      stack.push(next);
      frameIndex.push(0);
    }
  }
  return cycles;
}

// ---------- 多跳 BFS（t-33：impactOf 与 testmap 共用这一份，不写第二份） ----------

const DIRECTIONS = new Set(['upstream', 'downstream']);

// reachOf(map, moduleId, direction, maxDepth) → { module, found, adj, hits: [{ module, hop }], visited }
// 方向口径（设计规格 §6.1，2026-12-07 钉死）：
//   upstream   = 谁依赖它（入边）：从目标出发沿「谁依赖我」走，得到会被我影响的模块；
//   downstream = 它依赖谁（出边）：从目标出发沿 import 走，得到它会读到的模块。
// 同一模块取最小 hop（BFS 首次到达即最短）；visited 去重保证有限步终止；
// maxDepth = Infinity 表示完整闭包（不做跳数截断）。
function reachOf(map, moduleId, direction, maxDepth) {
  const adj = adjacencyFor(map);              // 记忆化：同一张地图只构建一次邻接表（t-38）
  const start = String(moduleId);
  const found = adj.ids.has(start);
  const hits = [];
  const visited = new Set(found ? [start] : []);
  if (found) {
    const neighbors = direction === 'downstream' ? adj.downstream : adj.upstream;
    const queue = [{ id: start, hop: 0 }];
    while (queue.length > 0) {
      const node = queue.shift();
      if (maxDepth !== Infinity && node.hop >= maxDepth) continue;   // 已到跳数上限：不再展开（该支到此为止）
      for (const next of neighbors.get(node.id) ?? []) {
        if (visited.has(next)) continue;                             // 已从更短（或同长）的路径到达过 → 取最小 hop
        visited.add(next);
        const hop = node.hop + 1;
        hits.push({ module: next, hop });
        queue.push({ id: next, hop });
      }
    }
  }
  hits.sort((a, b) => (a.hop - b.hop) || cmpStr(a.module, b.module));
  return { module: start, found, adj, hits, visited };
}

// closureOf(map, moduleId, { direction, depth }) → [moduleId]
// 纯函数：返回反向（谁依赖它 = upstream）或正向（它依赖谁 = downstream）的可达模块 id 数组，
// 按（hop, id）升序。depth 缺省 = 完整闭包（Infinity）；给了非法值 / 非法方向一律报错——
// 静默把 downstream 当 upstream 会让「间接测试」与「启发式入口」整档方向反掉，是最难发现的一类错。
export function closureOf(map, moduleId, options = {}) {
  const direction = options.direction === undefined || options.direction === null ? 'upstream' : options.direction;
  if (!DIRECTIONS.has(direction)) {
    throw new Error('closureOf: direction must be "upstream" or "downstream"');
  }
  const maxDepth = intOption(options.depth, Infinity, 'closureOf: depth');
  return reachOf(map, moduleId, direction, maxDepth).hits.map(hit => hit.module);
}

// reachHops(map, moduleId, { direction, depth }) → { found, hops: Map<id, hop>, hits: [{ module, hop }] }
// 供 remind 等需要 hop 的调用方使用（计划 §7.17.1 / t-38）；closureOf 仍保持只回 id 的兼容面。
// 实现 = 调 reachOf 后把 hits 转 Map——**不写第二份 BFS**：
//   · hop = BFS 最小跳数（首次到达即最短；同一模块取最短路径）；
//   · hits 排序沿用 reachOf：(hop 升序, module id 字典序)；hops 与 hits 一一对应；
//   · depth 省略或 null = 完整闭包（Infinity）；显式值必须是正整数，否则抛错（intOption 语义）；
//   · 非法 direction 抛错（与 closureOf 同一句文案口径）；
//   · 模块不在图里 → found:false、空 Map、空数组。
export function reachHops(map, moduleId, options = {}) {
  const direction = options.direction === undefined || options.direction === null ? 'upstream' : options.direction;
  if (!DIRECTIONS.has(direction)) {
    throw new Error('reachHops: direction must be "upstream" or "downstream"');
  }
  const maxDepth = intOption(options.depth, Infinity, 'reachHops: depth');
  const reach = reachOf(map, moduleId, direction, maxDepth);
  return {
    found: reach.found,
    hops: new Map(reach.hits.map(hit => [hit.module, hit.hop])),
    hits: reach.hits,
  };
}

// impactOf(map, moduleId, { depth, limit }) →
//   { module, depth, found, hits: [{ module, hop }], total, returned, truncated, cycles }
// hits 按（hop, module）升序；cycles = 被发现的环（首尾同 id 的模块路径，已规范化去重）。
// 模块不在 map 里时 found:false 且各计数为 0（调用方负责说「没有这个模块」+ 给相似候选）。
export function impactOf(map, moduleId, options = {}) {
  const depth = intOption(options.depth, DEFAULT_IMPACT_DEPTH, 'impactOf: depth');
  const limit = intOption(options.limit, DEFAULT_IMPACT_LIMIT, 'impactOf: limit');
  const reach = reachOf(map, moduleId, 'upstream', depth);
  const hits = reach.hits;
  const cycles = [];
  if (reach.found) {
    // 环只上报不阻断：BFS 的 visited 已经保证有限步终止，这里再对可见子图做一次 DFS 把环列出来。
    for (const cycle of findCycles(reach.visited, reach.adj.upstream)) cycles.push(cycle);
  }
  const total = hits.length;
  const returned = Math.min(total, limit);
  return {
    module: reach.module,
    depth,
    found: reach.found,
    hits: hits.slice(0, returned),
    total,
    returned,
    truncated: returned < total,
    cycles,
  };
}

// contextOf(map, moduleId, { pageExists }) →
//   { id, found, layer, layerName, depth, fanIn, fanOut, loc,
//     upstream, downstream, external,
//     page: { path, exists }, impact2: { count, sample } }
// page.path = wiki 页相对路径（component/<slug>.md，来自 assemble.pageRelFor 的单一真源），
// page.exists 由**调用方注入的 pageExists 回调**判定；未注入时 exists = null（= 未知，绝不假装「没有页面」）。
// 旧地图（v2，没有 modules[].loc）时 loc = null（= 未知，不冒充 0 行）。
// impact2 = 2 跳影响计数 + 前 5 个样例（与 impactOf(default depth 2) 同源，不另算一套）。
export function contextOf(map, moduleId, options = {}) {
  const modules = modulesOf(map);
  const id = String(moduleId);
  const module = modules.find(m => m.id === id) ?? null;
  const pageExists = typeof options.pageExists === 'function' ? options.pageExists : null;
  let pagePath = null;
  try { pagePath = pageRelFor(id); } catch { pagePath = null; }   // 不安全 id 不拼路径（不猜）

  if (!module) {
    return {
      id,
      found: false,
      layer: null,
      layerName: null,
      depth: null,
      fanIn: null,
      fanOut: null,
      loc: null,
      upstream: [],
      downstream: [],
      external: [],
      page: { path: pagePath, exists: null },
      impact2: { count: 0, sample: [] },
    };
  }

  const adj = adjacencyFor(map);              // 与 reachOf / overviewOf 共用同一份缓存（t-38）
  const upstream = adj.upstream.get(id) ?? [];
  const downstream = adj.downstream.get(id) ?? [];
  const impact = impactOf(map, id, { depth: 2, limit: 5 });
  return {
    id,
    found: true,
    layer: Number.isInteger(module.layer) ? module.layer : null,
    layerName: typeof module.layerName === 'string' && module.layerName ? module.layerName : null,
    depth: Number.isInteger(module.depth) ? module.depth : null,
    fanIn: upstream.length,
    fanOut: downstream.length,
    // loc 在 map 阶段算好（modules[].loc）；旧地图没有这个字段时如实给 null（不冒充 0 行）。
    loc: Number.isInteger(module.loc) ? module.loc : null,
    upstream: [...upstream],
    downstream: [...downstream],
    external: asArray(module.external).filter(p => typeof p === 'string').sort(cmpStr),
    page: {
      path: pagePath,
      exists: pagePath !== null && pageExists !== null ? pageExists(pagePath) === true : null,
    },
    impact2: { count: impact.total, sample: impact.hits.map(hit => hit.module) },
  };
}

// overviewOf(map, { hubs }) →
//   { hubs: [{ module, fanIn, layerName }], cycles: [[a, b]], moduleTotal }
// hubs 按被依赖数（upstream 边数 = 入边数）降序、同分按 id 升序——与 map.edges 的入边计数自洽。
// cycles = 模块级互相依赖（A 依赖 B 且 B 依赖 A 的模块对），用于看「互相依赖」的坏味道。
// moduleTotal = 通过 modulesOf 过滤后的模块数（**单一真源**：CLI 的「共 N 个模块」直接用它，
// 不在 lib/cli.js 里复制一份 modulesOf 的过滤判定——两处口径迟早各自漂移，见 2026-12-06 代码评审 🔵）。
export function overviewOf(map, options = {}) {
  const hubLimit = intOption(options.hubs, DEFAULT_HUB_LIMIT, 'overviewOf: hubs');
  const modules = modulesOf(map);
  const adj = adjacencyFor(map);              // 与 reachOf / contextOf 共用同一份缓存（t-38）

  const hubs = modules
    .map(module => ({
      module: module.id,
      fanIn: (adj.upstream.get(module.id) ?? []).length,
      layerName: typeof module.layerName === 'string' && module.layerName ? module.layerName : null,
    }))
    .sort((a, b) => (b.fanIn - a.fanIn) || cmpStr(a.module, b.module))
    .slice(0, hubLimit);

  const cycles = [];
  const seen = new Set();
  for (const module of modules) {
    for (const other of adj.upstream.get(module.id) ?? []) {
      if (!(adj.upstream.get(other) ?? []).includes(module.id)) continue;    // 单向依赖不是环
      const pair = [module.id, other].sort(cmpStr);
      const key = pair.join('\u0000');
      if (seen.has(key)) continue;
      seen.add(key);
      cycles.push(pair);
    }
  }
  cycles.sort((a, b) => cmpStr(a[0], b[0]) || cmpStr(a[1], b[1]));
  return { hubs, cycles, moduleTotal: modules.length };
}

// 编辑距离（与 lib/symbols.js 的 nearestNames 同口径；那边未导出，这里不跨模块耦合）。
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

// nearestModules(map, moduleId, { limit }) → [{ module, distance }]
// 「最接近的候选」：按编辑距离（大小写不敏感）升序、同分按 id 升序；缺省 3 个。
// 调用方必须标注「只是相似，不是命中」——候选不是答案。
export function nearestModules(map, moduleId, options = {}) {
  const limit = intOption(options.limit, 3, 'nearestModules: limit');
  const want = String(moduleId);
  const wantFold = want.toLowerCase();
  const scored = modulesOf(map)
    .filter(module => module.id !== want)
    .map(module => ({ module: module.id, distance: levenshtein(wantFold, module.id.toLowerCase()) }))
    .sort((a, b) => (a.distance - b.distance) || cmpStr(a.module, b.module));
  return scored.slice(0, limit);
}
