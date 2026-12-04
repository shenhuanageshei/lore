// lib/graph.js —— 图数据层（P4 重写）：模块 / 层 / 边来自 map.json，页面节点来自 manifest。
// 不再依赖已废弃的 theme / flow 轴；页面与模块之间画一条 describes 边（点页面能看到它描述哪个模块）。
//
// 消费者：MCP lore_map（模块上下游与全图）/ lore_page（legacy page: id 解析）。
// 无 IO；now 由调用方注入（确定性）。
//
// 另保留 buildGraph(atoms, manifest, now)：finalize 仍写 .graph.json（消费端已不再依赖它，
// P4b 删旧轴时一并删除）。它只读 component facet，不再遍历 flow / theme 轴。

const SKIP_AXIS = 'INDEX';

function moduleTourStep(map, moduleId) {
  const step = (map?.tour ?? []).find(t => t && t.module === moduleId);
  return step ? step.step : null;
}

function sortModules(modules) {
  return modules.slice().sort((a, b) => String(a.id).localeCompare(String(b.id)));
}

export function layerSummary(modules = []) {
  const groups = new Map();
  for (const m of modules) {
    if (!m || !m.id) continue;
    const layer = Number.isFinite(m.layer) ? m.layer : 0;
    if (!groups.has(layer)) groups.set(layer, { layer, name: m.layerName || '第 ' + (layer + 1) + ' 层', modules: [] });
    groups.get(layer).modules.push(m.id);
  }
  return [...groups.values()]
    .sort((a, b) => a.layer - b.layer)
    .map(g => ({ layer: g.layer, name: g.name, modules: g.modules.slice().sort() }));
}

// buildMapGraph({ map, manifest, now }) → { generated, nodes, edges, layers }
//   module 节点：id = 模块 id，type = 'module'，带 layer / layerName / 扇入扇出 / 路线第几步
//   page 节点：id = page:<axis>/<id>，带 path / module；页面 → 模块一条 describes 边
//   模块边：map.edges（from/to 都是模块 id，kind 保留 import 等）
export function buildMapGraph(map = null, manifest = null, now = null) {
  const nodes = [];
  const edges = [];
  const modules = (map?.modules ?? []).filter(m => m && m.id);
  const moduleIds = new Set(modules.map(m => m.id));
  const stepOf = new Map();
  for (const m of modules) stepOf.set(m.id, moduleTourStep(map, m.id));

  for (const m of sortModules(modules)) {
    nodes.push({
      id: m.id,
      type: 'module',
      layer: Number.isFinite(m.layer) ? m.layer : null,
      layerName: m.layerName ?? null,
      fanIn: m.fanIn ?? 0,
      fanOut: m.fanOut ?? 0,
      tourStep: stepOf.get(m.id) ?? null,
    });
  }
  for (const e of map?.edges ?? []) {
    if (!e || !moduleIds.has(e.from) || !moduleIds.has(e.to)) continue;
    edges.push({ from: e.from, to: e.to, type: e.kind || 'import' });
  }

  const pageIds = new Set();
  for (const axis of manifest?.axes ?? []) {
    if (axis.id === SKIP_AXIS) continue;
    for (const p of axis.pages ?? []) {
      const id = 'page:' + axis.id + '/' + p.id;
      pageIds.add(id);
      nodes.push({
        id,
        type: 'page',
        axis: axis.id,
        title: p.title ?? p.id,
        path: p.path,
        module: p.module ?? null,
        layer: Number.isFinite(p.layer) ? p.layer : null,
        tourStep: Number.isFinite(p.tour_step) ? p.tour_step : null,
      });
      const described = p.module && moduleIds.has(p.module) ? p.module
        : (moduleIds.has(p.id) ? p.id : null);
      if (described) edges.push({ from: id, to: described, type: 'describes' });
      if (p.parent) {
        const from = 'page:' + axis.id + '/' + p.parent;
        if (pageIds.has(from)) edges.push({ from, to: id, type: 'contains' });
      }
    }
  }
  return { generated: now, nodes, edges, layers: layerSummary(modules) };
}

// 单模块上下游（lore_map 的「查单模块」分支）。未知模块 → null（调用方报错，不猜）。
export function moduleNeighbors(map, moduleId) {
  const id = String(moduleId ?? '');
  const module = (map?.modules ?? []).find(m => m && m.id === id) ?? null;
  if (!module) return null;
  const step = (map?.tour ?? []).find(t => t && t.module === id) ?? null;
  const ids = new Set((map?.modules ?? []).map(m => m && m.id).filter(Boolean));
  const upstream = (module.upstream ?? []).map(String);
  const downstream = (module.downstream ?? []).map(String);
  return {
    id,
    layer: Number.isFinite(module.layer) ? module.layer : null,
    layerName: module.layerName ?? null,
    fanIn: module.fanIn ?? 0,
    fanOut: module.fanOut ?? 0,
    depth: module.depth ?? 0,
    tourStep: step ? step.step : null,
    why: step?.why ?? null,
    sources: module.sources ?? [id],
    upstream,
    downstream,
    upstreamModules: upstream.filter(x => ids.has(x)),
    downstreamModules: downstream.filter(x => ids.has(x)),
    externalUpstream: upstream.filter(x => !ids.has(x)),
  };
}

// 某节点的 1-hop 邻居：from===id 为 out 边，to===id 为 in 边。通用（module / page / atom 都行）。
export function neighbors(graph, nodeId) {
  const byId = new Map((graph?.nodes ?? []).map(n => [n.id, n]));
  const out = [];
  for (const e of graph?.edges ?? []) {
    if (e.from === nodeId) {
      const n = byId.get(e.to);
      out.push({ id: e.to, type: n?.type ?? '', title: n?.title ?? '', edge: e.type, dir: 'out' });
    } else if (e.to === nodeId) {
      const n = byId.get(e.from);
      out.push({ id: e.from, type: n?.type ?? '', title: n?.title ?? '', edge: e.type, dir: 'in' });
    }
  }
  return out;
}

// page node id（page:<axis>/<id>）→ wiki 相对 path；非 page: 前缀 → 原样当 path；未知 page id → null。
export function resolvePagePath(graph, id) {
  if (typeof id === 'string' && id.startsWith('page:')) {
    const n = (graph?.nodes ?? []).find(x => x.id === id);
    return n ? n.path : null;
  }
  return id;
}

// --- 兼容出口：finalize 仍写 .graph.json（消费端已改为直接读 map.json / manifest） ------------
// 节点：页面（跳过 INDEX 轴）+ 原子；边：component facet / refs_related / 旧页 parent 的 contains。
// 刻意不再遍历 flow / theme 轴（P4 已废弃）；旧轴页面只剩页面节点与 contains，不伪造 facet 边。
export function buildGraph(atoms, manifest, now) {
  const nodes = [];
  const edges = [];
  const pageIds = new Set();
  const atomIds = new Set();

  for (const ax of manifest?.axes ?? []) {
    if (ax.id === SKIP_AXIS) continue;
    for (const p of ax.pages ?? []) {
      const id = 'page:' + ax.id + '/' + p.id;
      pageIds.add(id);
      nodes.push({ id, type: 'page', axis: ax.id, title: p.title ?? p.id, path: p.path });
    }
  }

  for (const a of atoms ?? []) {
    atomIds.add(a.id);
    nodes.push({ id: a.id, type: 'atom', kind: a.kind, title: a.title ?? '', ts: a.ts ?? '' });
  }

  for (const a of atoms ?? []) {
    const facet = a.facets?.component ?? [];
    for (const v of facet) {
      const to = 'page:component/' + v;
      if (pageIds.has(to)) edges.push({ from: a.id, to, type: 'facet' });
    }
    for (const rid of (a.refs?.related ?? [])) {
      if (atomIds.has(rid)) edges.push({ from: a.id, to: rid, type: 'refs_related' });
    }
  }

  for (const ax of manifest?.axes ?? []) {
    if (ax.id === SKIP_AXIS) continue;
    for (const p of ax.pages ?? []) {
      if (!p.parent) continue;
      const from = 'page:' + ax.id + '/' + p.parent;
      const to = 'page:' + ax.id + '/' + p.id;
      if (pageIds.has(from) && pageIds.has(to)) edges.push({ from, to, type: 'contains' });
    }
  }

  return { generated: now, nodes, edges };
}
