// lib/mcp.js —— 零依赖 stdio MCP server（newline-delimited JSON-RPC 2.0）。
// P4 工具收敛为五个：lore_tour / lore_map / lore_glossary / lore_page / lore_ask。
//   · lore_neighbors 删除（能力并入 lore_map：传 module 查单个模块的上游/下游）。
//   · 数据源：.lore/map.json（模块/层/边/路线）+ .lore/glossary.json + .lore/wiki/.manifest.json（节索引）。
//   · 每次调用现读（post-commit 之后无需重启 MCP）。
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';
import { searchPages } from './ask.js';
import { buildMapGraph, moduleNeighbors } from './graph.js';
import { sliceSection, agentView } from './section.js';

const loreDir = join(process.cwd(), '.lore');
const wikiDir = join(loreDir, 'wiki');
const PATHS = {
  map: join(loreDir, 'map.json'),
  glossary: join(loreDir, 'glossary.json'),
  manifest: join(wikiDir, '.manifest.json'),
};

const NOTICE = {
  map: 'map.json 还没生成：跑 "lore map"（或 /lore:map）之后，lore_tour / lore_map 才有内容。',
  manifest: 'wiki/.manifest.json 还没生成：跑 "lore sync finalize"（或 /lore:sync）之后，lore_page / lore_ask 才有内容。',
  glossary: 'glossary.json 还没生成：跑 "lore glossary" 之后，lore_glossary 才有内容。',
};

function readJsonIf(path) {
  if (!existsSync(path)) return null;
  return JSON.parse(readFileSync(path, 'utf8'));
}

function loadMap({ required = true } = {}) {
  const map = readJsonIf(PATHS.map);
  if (!map) {
    if (required) return null;
    return null;
  }
  if (!Array.isArray(map.modules)) throw new Error('map.json is malformed (missing modules array)');
  return map;
}

function loadManifest() {
  const manifest = readJsonIf(PATHS.manifest);
  if (!manifest) return null;
  if (!Array.isArray(manifest.axes)) throw new Error('.manifest.json is malformed (missing axes array)');
  return manifest;
}

function loadGlossary() {
  const glossary = readJsonIf(PATHS.glossary);
  if (!glossary) return null;
  if (!Array.isArray(glossary.terms)) throw new Error('glossary.json is malformed (missing terms array)');
  return glossary;
}

function pageItems(manifest) {
  const items = [];
  for (const axis of manifest?.axes ?? []) {
    if (axis.id === 'INDEX') continue;
    for (const page of axis.pages ?? []) {
      items.push({ key: axis.id + '/' + page.id, axis: axis.id, page });
    }
  }
  return items;
}

function pageKeyOf(items, moduleId) {
  const hit = items.find(x => x.page.module === moduleId || x.page.id === moduleId);
  return hit ? hit.key : null;
}

// 页面选择器：page:<axis>/<id> / <axis>/<id> / 页 id / 模块 id（含斜杠，如 lib/hook.js）/ wiki 相对 path。
function findPage(manifest, rawId) {
  const raw = String(rawId ?? '').trim();
  if (!raw) return null;
  const key = raw.startsWith('page:') ? raw.slice(5) : raw;
  const items = pageItems(manifest);
  const byKey = items.find(x => x.key === key);
  if (byKey) return byKey;
  const byId = items.find(x => x.page.id === key || x.page.module === key);
  if (byId) return byId;
  const byPath = items.find(x => x.page.path === key);
  return byPath ?? null;
}

function safePageAbs(pagePath) {
  const abs = resolve(join(wikiDir, String(pagePath ?? '')));
  const root = resolve(wikiDir);
  if (abs !== root && !abs.startsWith(root + (process.platform === 'win32' ? '\\' : '/'))) {
    throw new Error('page path escapes the wiki directory: ' + pagePath);
  }
  return abs;
}

const VERSION = (() => {
  try {
    const p = join(dirname(fileURLToPath(import.meta.url)), '..', 'package.json');
    return JSON.parse(readFileSync(p, 'utf8')).version ?? '0';
  } catch { return '0'; }
})();

// 描述按触发词优化：让冷启动 agent 在工具选择时知道「这类问题先来这里」。
const TOOLS = [
  {
    name: 'lore_tour',
    description: '先建框架的第一步：返回本仓库的阅读路线（从入口模块顺着依赖读到出口，每步一句 why），以及入口打分。理解架构/不知道从哪读起时先调它。',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'lore_map',
    description: '仓库地图：模块 / 层 / 依赖边（谁用谁）/ 未解析引用。传 module 查单个模块的上游（谁用它）与下游（它用谁）；不传则返回全图。查模块归属、影响面、上下游时用它（替代已删除的 lore_neighbors）。',
    inputSchema: { type: 'object', properties: { module: { type: 'string' } } },
  },
  {
    name: 'lore_glossary',
    description: '术语表：每个专业词一句人话、出现在哪些页面、来源（代码/配置/比喻）。统一词汇、解释黑话、确认某词在本仓的准确含义时用它；可传 query 过滤、source 筛来源。',
    inputSchema: { type: 'object', properties: { query: { type: 'string' }, source: { type: 'string', enum: ['code', 'config', 'metaphor', 'other'] } } },
  },
  {
    name: 'lore_page',
    description: '取单个页面（每页 8 节：01 一句话 / 02 类比 / 03 30 秒 / 04 位置 / 05 入口 / 06 坑 / 07 决策史 / 08 术语）。id 接受 page:<axis>/<id>、<axis>/<id>、模块 id（如 lib/hook.js）或 wiki 相对 path；section 只取单节（如 "07 决策史" / "06"）；view="agent" 只留机制骨架 + 决策史指针，省约 60% token。',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        section: { type: 'string' },
        view: { type: 'string', enum: ['agent', 'full'] },
      },
      required: ['id'],
    },
  },
  {
    name: 'lore_ask',
    description: '关键词检索活文档：命中页/节（含节内容切片，比读源码省 token，且含源码没有的决策史）。理解架构、查模块职责、查「为什么/决策原因」时优先使用；query 用实词（中文连写可用空格分隔）。',
    inputSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
  },
];

function toolTour() {
  const map = loadMap();
  if (!map) return { notice: NOTICE.map };
  const manifest = loadManifest();
  const items = manifest ? pageItems(manifest) : [];
  const steps = (map.tour ?? []).map(step => {
    const module = (map.modules ?? []).find(m => m && m.id === step.module) ?? null;
    return {
      step: step.step,
      module: step.module,
      layer: module?.layer ?? null,
      layerName: module?.layerName ?? null,
      why: step.why ?? '',
      page: pageKeyOf(items, step.module),
    };
  });
  return {
    generated: map.generated?.at ?? null,
    steps,
    entryPoints: map.entryPoints ?? [],
    note: steps.length ? '前 3 步足够建立全局印象；每步再用 lore_page 下钻。' : '路线为空：检查 config.map 的入口覆盖或源码是否在 code_roots 内。',
  };
}

function toolMap(args) {
  const map = loadMap();
  if (!map) return { notice: NOTICE.map };
  const requested = args?.module ?? args?.id ?? null;
  if (requested) {
    const detail = moduleNeighbors(map, requested);
    if (!detail) throw new Error('unknown module: ' + requested);
    return detail;
  }
  const manifest = loadManifest();
  const graph = buildMapGraph(map, manifest, map.generated?.at ?? null);
  return {
    generated: map.generated ?? null,
    modules: (map.modules ?? []).map(m => ({
      id: m.id,
      layer: m.layer ?? null,
      layerName: m.layerName ?? null,
      fanIn: m.fanIn ?? 0,
      fanOut: m.fanOut ?? 0,
      extracted: m.extracted !== false,
      tourStep: (map.tour ?? []).find(t => t && t.module === m.id)?.step ?? null,
    })),
    layers: graph.layers,
    edges: (map.edges ?? []).map(e => ({ from: e.from, to: e.to, kind: e.kind ?? 'import' })),
    tour: map.tour ?? [],
    entryPoints: map.entryPoints ?? [],
    unresolved: map.unresolved ?? [],
  };
}

function toolGlossary(args) {
  const glossary = loadGlossary();
  if (!glossary) return { notice: NOTICE.glossary, version: 1, terms: [] };
  const needle = String(args?.query ?? '').trim().toLowerCase();
  const source = args?.source == null ? null : String(args.source);
  const terms = (glossary.terms ?? [])
    .filter(t => t && typeof t.term === 'string')
    .filter(t => (source ? (t.source ?? 'other') === source : true))
    .filter(t => !needle || String(t.term).toLowerCase().includes(needle) || String(t.plain ?? '').toLowerCase().includes(needle))
    .map(t => ({ term: t.term, plain: t.plain ?? null, appearsIn: t.appearsIn ?? [], source: t.source ?? null, metaphor: t.metaphor ?? null }));
  return { version: glossary.version ?? 1, metaphor: glossary.metaphor ?? null, count: terms.length, terms };
}

function toolPage(args) {
  const manifest = loadManifest();
  if (!manifest) return { notice: NOTICE.manifest };
  const hit = findPage(manifest, args?.id);
  if (!hit) throw new Error('unknown page id: ' + String(args?.id ?? ''));
  const abs = safePageAbs(hit.page.path);
  if (!existsSync(abs)) throw new Error('page file not found: ' + hit.page.path);
  let content = readFileSync(abs, 'utf8');
  const sections = (hit.page.sections ?? []).map(s => s.heading);
  if (args?.section) {
    const sliced = sliceSection(content, args.section);
    if (sliced == null) throw new Error('unknown section: ' + args.section + '（可用：' + sections.join(' / ') + '）');
    content = sliced;
  } else if (args?.view === 'agent') {
    content = agentView(content);
  }
  return {
    id: 'page:' + hit.key,
    path: hit.page.path,
    title: hit.page.title ?? hit.page.id,
    module: hit.page.module ?? null,
    layer: hit.page.layer ?? null,
    tourStep: hit.page.tour_step ?? null,
    sections,
    content,
  };
}

function toolAsk(args) {
  const manifest = loadManifest();
  if (!manifest) return { notice: NOTICE.manifest };
  const hits = searchPages(manifest, args?.query ?? '');
  return hits.slice(0, 8).map(hit => {
    const entry = {
      id: 'page:' + hit.axis + '/' + hit.id,
      title: hit.title,
      axis: hit.axis,
      score: hit.score,
    };
    // 新语义（8 节页）：module / layer / tourStep；旧页的 parent / kind 原样透传。
    if (hit.module) entry.module = hit.module;
    if (typeof hit.layer === 'number') entry.layer = hit.layer;
    if (typeof hit.tourStep === 'number') entry.tourStep = hit.tourStep;
    if (hit.parent) entry.parent = hit.parent;
    if (hit.kind) entry.kind = hit.kind;
    if (hit.section) {
      entry.section = hit.section;
      try {
        const abs = safePageAbs(hit.path);
        entry.slice = sliceSection(readFileSync(abs, 'utf8'), hit.section) ?? undefined;
      } catch { /* 页文件缺失 → 无切片，条目仍返回 */ }
    }
    return entry;
  });
}

function callTool(name, args) {
  if (name === 'lore_tour') return toolTour();
  if (name === 'lore_map') return toolMap(args);
  if (name === 'lore_glossary') return toolGlossary(args);
  if (name === 'lore_page') return toolPage(args);
  if (name === 'lore_ask') return toolAsk(args);
  throw new Error('unknown tool: ' + name);
}

function handle(msg) {
  const { id, method, params } = msg;
  if (method === 'initialize') {
    return { jsonrpc: '2.0', id, result: {
      protocolVersion: params?.protocolVersion ?? '2024-11-05',
      capabilities: { tools: {} },
      serverInfo: { name: 'lore', version: VERSION },
    } };
  }
  if (method === 'notifications/initialized' || method === 'initialized') return null;
  if (method === 'tools/list') return { jsonrpc: '2.0', id, result: { tools: TOOLS } };
  if (method === 'tools/call') {
    try {
      const payload = callTool(params?.name, params?.arguments ?? {});
      return { jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: JSON.stringify(payload) }] } };
    } catch (e) {
      return { jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: String(e?.message ?? e) }], isError: true } };
    }
  }
  if (id === undefined) return null;                       // 未知 notification
  return { jsonrpc: '2.0', id, error: { code: -32601, message: 'method not found: ' + method } };
}

const rl = createInterface({ input: process.stdin });
rl.on('line', (line) => {
  const t = line.trim();
  if (!t) return;
  let msg;
  try { msg = JSON.parse(t); } catch { return; }          // 忽略坏行
  const reply = handle(msg);
  if (reply) process.stdout.write(JSON.stringify(reply) + '\n');
});
// stdin EOF → readline 'close' → event loop 空 → 进程自然退出（Node 退出时 flush stdout）。
// 不用 process.exit(0)：会截断未 drain 的 stdout pipe，集成测试可能丢最后一条回复。
