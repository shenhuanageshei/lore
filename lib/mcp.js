// lib/mcp.js —— 零依赖 stdio MCP server（newline-delimited JSON-RPC 2.0）。
// P4 工具收敛为五个：lore_tour / lore_map / lore_glossary / lore_page / lore_ask。
//   · lore_neighbors 删除（能力并入 lore_map：传 module 查单个模块的上游/下游）。
//   · 数据源：.lore/map.json（模块/层/边/路线）+ .lore/glossary.json + .lore/wiki/.manifest.json（节索引）。
//   · 每次调用现读（post-commit 之后无需重启 MCP）。
// t-34（计划 §7.8）：四个聚合工具一律过输出预算闸（lib/outcap.js，6,000 字符）；
//   lore_page 独立上限 20,000 字符、按节边界截断；数据源坏了走 degradation（fail-open，isError:false），
//   输入错误（未知模块/页/工具、越界路径）仍 isError:true。
//   四类降级语义不许混：ENOENT → notice；坏 JSON / 结构不合规 → degradation；其它 IO → degradation；
//   输入错误 → isError。字段缺失/类型错 → 该字段记 degradation，绝不用 ?? [] 静默当成「没有」。
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';
import { searchPages } from './ask.js';
import { layerSummary, moduleNeighbors } from './graph.js';
import { sliceSection, agentView, extractSections } from './section.js';
import { capPayload, DEFAULT_LIMIT } from './outcap.js';
import { readState, markReadWithReminders } from './readstate.js';
import { pickRelatedUnread } from './remind.js';

const loreDir = join(process.cwd(), '.lore');
const wikiDir = join(loreDir, 'wiki');
const PATHS = {
  map: join(loreDir, 'map.json'),
  glossary: join(loreDir, 'glossary.json'),
  manifest: join(wikiDir, '.manifest.json'),
};

const PAGE_LIMIT = 20000;          // 单页独立上限（预防性护栏；本仓最大页 ~8.5k）
const ASK_MAX = 8;                 // 检索命中上限（条目级截断之前的天花板）

const NOTICE = {
  map: 'map.json 还没生成：跑 "lore map"（或 /lore:map）之后，lore_tour / lore_map 才有内容。',
  manifest: 'wiki/.manifest.json 还没生成：跑 "lore sync finalize"（或 /lore:sync）之后，lore_page / lore_ask 才有内容。',
  glossary: 'glossary.json 还没生成：跑 "lore glossary" 之后，lore_glossary 才有内容。',
};

const FIX = {
  map: '跑 "lore map" 重新生成地图',
  glossary: '跑 "lore glossary" 重新生成术语表',
  manifest: '跑 "lore sync finalize" 重建页面索引',
};

// 降级提示（数据源坏了不是调用方用错：能返回多少返回多少，绝不只给一行报错）。
const HINT = {
  map: '地图数据源不可用：' + FIX.map + '后再查；损坏的 JSON 不会自动修复。',
  glossary: '术语表数据源不可用：' + FIX.glossary + '后再查；损坏的 JSON 不会自动修复。',
  manifest: '页面索引不可用：' + FIX.manifest + '后再查；损坏的 JSON 不会自动修复。',
};

// 两个数据源同时降级 → 两条修复路径都要列（2026-12-09 评审 #2：只指一条会把用户带到错的地方）。
const HINT_BOTH = '地图与页面索引都不可用：' + FIX.map + '；' + FIX.manifest + '；两处都要修（损坏的 JSON 不会自动修复）。';

// hint 按 degradation 的**真实来源**选，不按工具名猜（2026-12-09 评审 #2）：
// lore_tour 的路线数据来自 map.json、页面键来自 .manifest.json——降级来自哪边就把人指到对应修复命令。
function hintForSources(mapLines, manifestLines) {
  const hasMap = (mapLines?.length ?? 0) > 0;
  const hasManifest = (manifestLines?.length ?? 0) > 0;
  if (hasMap && hasManifest) return HINT_BOTH;
  if (hasMap) return HINT.map;
  if (hasManifest) return HINT.manifest;
  return null;
}

const PAGE_HINT = '页面超过 20,000 字符预算：用 section="07 决策史" 只取单节，或 view="agent"（省约 60%）。';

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
    if (e && e.code === 'ENOENT') return { kind: 'missing' };        // ① 还没生成 → notice
    const code = (e && e.code) || (e && e.name) || 'IO';
    return { kind: 'io', reason: code + ' ' + clip(e && e.message, 120) };   // ③ 其它 IO → degradation
  }
  try {
    return { kind: 'ok', data: JSON.parse(raw) };
  } catch (e) {
    return { kind: 'bad', reason: clip(e && e.message, 160) };       // ② 坏 JSON → degradation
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

// degradation / hint 排在最前面：调用方截断显示时先看到「坏了」，而不是空数组。
function withDegradation(payload, lines, hint) {
  if (!lines || !lines.length) return payload;
  const out = { degradation: lines.slice() };
  for (const [key, value] of Object.entries(payload)) out[key] = value;
  if (!('hint' in out) && hint) out.hint = hint;
  return out;
}

// 字段级契约（会诊 #1）：modules / edges / tour / entryPoints / unresolved 必须是数组；
// 缺字段或类型错 → 该字段记 degradation 并从载荷里删掉（绝不用 ?? [] 说成「没有」）。
const MAP_ARRAY_FIELDS = ['modules', 'edges', 'tour', 'entryPoints', 'unresolved'];

function takeMap(raw) {
  const fix = FIX.map;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { map: null, degradation: ['map.json 结构不合规（顶层不是对象）——已跳过该数据源；' + fix + '。'] };
  }
  const map = { ...raw };
  const degradation = [];
  for (const field of MAP_ARRAY_FIELDS) {
    const value = raw[field];
    if (Array.isArray(value)) continue;
    degradation.push(fieldDegradation('map.json', field, value, fix));
    delete map[field];
    if (field === 'modules') return { map: null, degradation };      // 没有模块表 → 整个数据源不可用
  }
  return { map, degradation };
}

function mapSkeleton() {
  return { generated: null, modules: [], layers: [], edges: [], tour: [], entryPoints: [], unresolved: [] };
}

// 条目级契约在 loadManifestView 里做（页面条目必须有字符串 id），pageItems 拿到的一定是合规条目。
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

// manifest 视图：{ missing } / { unavailable, degradation } /
//                { manifest, items, degradation, pageEntryDropped }。
function loadManifestView() {
  const src = readJsonSource(PATHS.manifest);
  if (src.kind === 'missing') return { missing: true, items: [], degradation: [] };
  if (src.kind !== 'ok') {
    return { unavailable: true, items: [], degradation: [sourceDegradation('wiki/.manifest.json', src, FIX.manifest)] };
  }
  const raw = src.data;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || !Array.isArray(raw.axes)) {
    return {
      unavailable: true,
      items: [],
      degradation: ['wiki/.manifest.json 结构不合规（顶层 axes 缺失或不是数组）——已跳过该数据源；' + FIX.manifest + '。'],
    };
  }
  const degradation = [];
  const axes = [];
  let pageEntryDropped = 0;
  for (const axis of raw.axes) {
    if (!axis || typeof axis !== 'object') {
      degradation.push('wiki/.manifest.json 有结构不合规的轴——已跳过该轴；' + FIX.manifest + '。');
      continue;
    }
    if (!Array.isArray(axis.pages)) {
      degradation.push('wiki/.manifest.json 的轴 ' + String(axis.id) + ' 的 pages 缺失或不是数组——已跳过该轴；' + FIX.manifest + '。');
      continue;
    }
    // 条目级契约（2026-12-09 评审 #3）：字段是数组 ≠ 条目可用。pageItems / searchPages 都直接取
    // page.id，pages:[null] 会抛 TypeError → 被 tools/call 报成 isError，把「索引坏了」说成
    // 「调用方用错」，违背 t-34 的「坏 .manifest.json 走 degradation」。丢弃条数如实进降级行。
    const pages = axis.pages.filter(p => p && typeof p === 'object' && typeof p.id === 'string');
    const dropped = axis.pages.length - pages.length;
    if (dropped) {
      pageEntryDropped += dropped;
      degradation.push('wiki/.manifest.json 的轴 ' + String(axis.id) + ' 有 ' + dropped + ' 条 pages 条目结构不合规（缺字符串 id）——已跳过；' + FIX.manifest + '。');
    }
    axes.push({ ...axis, pages });
  }
  const manifest = { ...raw, axes };
  return { manifest, items: pageItems(manifest), degradation, pageEntryDropped };
}

// 页面骨架：字段都在、内容为空。索引整体不可用 / 页条目被丢弃时用它返回（结构完整 + degradation），
// 绝不因为「我们自己没解析出来」就把调用方判成 isError。
function pageSkeleton() {
  return { id: null, path: null, title: null, module: null, layer: null, tourStep: null, sections: [], content: '' };
}

function viewPageKey(view, moduleId) {
  if (!view || view.missing || view.unavailable) return null;
  return pageKeyOf(view.items, moduleId);
}

const VERSION = (() => {
  try {
    const p = join(dirname(fileURLToPath(import.meta.url)), '..', 'package.json');
    return JSON.parse(readFileSync(p, 'utf8')).version ?? '0';
  } catch { return '0'; }
})();

// 描述按触发词优化：让冷启动 agent 在工具选择时知道「这类问题先来这里」。
// t-34：预算与降级行为写进描述 —— 模型可见契约必须与实现一致。
const TOOLS = [
  {
    name: 'lore_tour',
    description: '先建框架的第一步：返回本仓库的阅读路线（从入口模块顺着依赖读到出口，每步一句 why），以及入口打分。理解架构/不知道从哪读起时先调它。输出有 6,000 字符预算：超了按路线前缀截断并在 truncated 里报被丢步数。',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'lore_map',
    description: '仓库地图：模块 / 层 / 依赖边（谁用谁）/ 未解析引用。传 module 查单个模块的上游（谁用它）与下游（它用谁）；不传则返回全图。查模块归属、影响面、上下游时用它（替代已删除的 lore_neighbors）。全图输出有 6,000 字符预算：超了先丢低价值字段、再按重要性截断条目，并在 truncated 里报被丢字段与被丢条数；数据源坏了返回 degradation（isError 仍为 false）。',
    inputSchema: { type: 'object', properties: { module: { type: 'string' } } },
  },
  {
    name: 'lore_glossary',
    description: '术语表：每个专业词一句人话、出现在哪些页面、来源（代码/配置/比喻）。统一词汇、解释黑话、确认某词在本仓的准确含义时用它；可传 query 过滤、source 筛来源。输出有 6,000 字符预算：超了按词频保留前缀并在 truncated 里报被丢条数；术语表坏了返回 degradation（isError 仍为 false），此时可用 query 收窄范围。',
    inputSchema: { type: 'object', properties: { query: { type: 'string' }, source: { type: 'string', enum: ['code', 'config', 'metaphor', 'other'] } } },
  },
  {
    name: 'lore_page',
    description: '取单个页面（每页 8 节：01 一句话 / 02 类比 / 03 30 秒 / 04 位置 / 05 入口 / 06 坑 / 07 决策史 / 08 术语）。id 接受 page:<axis>/<id>、<axis>/<id>、模块 id（如 lib/hook.js）或 wiki 相对 path；section 只取单节（如 "07 决策史" / "06"）；view="agent" 只留机制骨架 + 决策史指针，省约 60% token（部分读）；view="full" 与不传 view 等价（整档读，显式声明而已）。单页内容上限 20,000 字符：超了按节边界截断（不切在节中或代码块中），truncated.content.droppedSections 列出被丢的节标题。不带 section 且 view 不是 "agent" 的整档读会记一次已读（.lore/.state/reads.json，只记能映射到地图模块 id 的页），并在 relatedUnread 里附最多 3 个「关联但还没读」的邻居页（含多跳间接相关，每对关系最多提醒 2 次；无候选时不输出该字段）；带 section 或 view="agent" 的部分读不记已读、不注入。',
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
    description: '关键词检索活文档：命中页/节（含节内容切片，比读源码省 token，且含源码没有的决策史）。理解架构、查模块职责、查「为什么/决策原因」时优先使用；query 用实词（中文连写可用空格分隔）。返回 { hits: [...] }（旧版返回裸数组，已改为对象）；输出有 6,000 字符预算：超了按 score 保留前缀并在 truncated 里报被丢条数。',
    inputSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
  },
];

function toolTour() {
  const src = readJsonSource(PATHS.map);
  if (src.kind === 'missing') return { notice: NOTICE.map };        // ① 缺失 → notice（不变）
  const taken = src.kind === 'ok' ? takeMap(src.data) : { map: null, degradation: [sourceDegradation('map.json', src, FIX.map)] };
  const mapDegradation = taken.degradation.slice();
  const view = loadManifestView();
  const degradation = [...mapDegradation, ...view.degradation];
  // 按来源选 hint（2026-12-09 评审 #2）：只看工具名给 HINT.manifest 会把「map 坏了」指去重建页面索引。
  const hint = hintForSources(mapDegradation, view.degradation);
  if (!taken.map || !Array.isArray(taken.map.tour)) {
    const skeleton = { generated: null, steps: [], entryPoints: [] };
    return capPayload(withDegradation(skeleton, degradation, hint), { limit: DEFAULT_LIMIT, priority: 'tour' });
  }
  const map = taken.map;
  const steps = map.tour.map(step => {
    const module = (map.modules ?? []).find(m => m && m.id === step.module) ?? null;
    return {
      step: step.step,
      module: step.module,
      layer: module?.layer ?? null,
      layerName: module?.layerName ?? null,
      why: step.why ?? '',
      page: viewPageKey(view, step.module),
    };
  });
  const payload = { generated: map.generated?.at ?? null, steps };
  if (Array.isArray(map.entryPoints)) payload.entryPoints = map.entryPoints;
  payload.note = steps.length ? '前 3 步足够建立全局印象；每步再用 lore_page 下钻。' : '路线为空：检查 config.map 的入口覆盖或源码是否在 code_roots 内。';
  return capPayload(withDegradation(payload, degradation, hint), { limit: DEFAULT_LIMIT, priority: 'tour' });
}

function toolMap(args) {
  const src = readJsonSource(PATHS.map);
  if (src.kind === 'missing') return { notice: NOTICE.map };
  const taken = src.kind === 'ok' ? takeMap(src.data) : { map: null, degradation: [sourceDegradation('map.json', src, FIX.map)] };
  const degradation = taken.degradation.slice();
  if (!taken.map) {
    return capPayload(withDegradation(mapSkeleton(), degradation, HINT.map), { limit: DEFAULT_LIMIT, priority: 'map' });
  }
  const map = taken.map;
  const requested = args?.module ?? args?.id ?? null;
  if (requested) {
    const detail = moduleNeighbors(map, requested);
    if (!detail) throw new Error('unknown module: ' + requested);     // ④ 输入错误 → isError
    return capPayload(withDegradation(detail, degradation, HINT.map), { limit: DEFAULT_LIMIT, priority: 'map-module' });
  }
  // 层摘要直接由 modules 算（layerSummary 不需要 manifest）——不再为它白算整张图、白读一次 manifest。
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
  // 可选段：字段不合规已经被 takeMap 删掉并记了 degradation —— 这里只输出「真实存在」的段。
  if (Array.isArray(map.edges)) payload.edges = map.edges.map(e => ({ from: e.from, to: e.to, kind: e.kind ?? 'import' }));
  if (Array.isArray(map.tour)) payload.tour = map.tour;
  if (Array.isArray(map.entryPoints)) payload.entryPoints = map.entryPoints;
  if (Array.isArray(map.unresolved)) payload.unresolved = map.unresolved;
  return capPayload(withDegradation(payload, degradation, HINT.map), { limit: DEFAULT_LIMIT, priority: 'map' });
}

function toolGlossary(args) {
  const src = readJsonSource(PATHS.glossary);
  if (src.kind === 'missing') return { notice: NOTICE.glossary, version: 1, terms: [] };
  const degradation = [];
  let raw = src.kind === 'ok' ? src.data : null;
  if (src.kind !== 'ok') {
    degradation.push(sourceDegradation('glossary.json', src, FIX.glossary));
  } else if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    degradation.push('glossary.json 结构不合规（顶层不是对象）——已跳过该数据源；' + FIX.glossary + '。');
    raw = null;
  }
  const termsRaw = raw ? raw.terms : undefined;
  if (raw && !Array.isArray(termsRaw)) degradation.push(fieldDegradation('glossary.json', 'terms', termsRaw, FIX.glossary));

  const needle = String(args?.query ?? '').trim().toLowerCase();
  const source = args?.source == null ? null : String(args.source);
  const terms = (Array.isArray(termsRaw) ? termsRaw : [])
    .filter(t => t && typeof t.term === 'string')
    .filter(t => (source ? (t.source ?? 'other') === source : true))
    .filter(t => !needle || String(t.term).toLowerCase().includes(needle) || String(t.plain ?? '').toLowerCase().includes(needle))
    .map(t => ({ term: t.term, plain: t.plain ?? null, appearsIn: t.appearsIn ?? [], source: t.source ?? null, metaphor: t.metaphor ?? null }));

  const payload = { version: raw?.version ?? null, metaphor: raw?.metaphor ?? null };
  if (Array.isArray(termsRaw)) {
    payload.count = terms.length;
    payload.terms = terms;
  } else if (!raw) {
    payload.count = 0;                 // 整个数据源不可用 → 结构完整的最小骨架（字段在、内容空）
    payload.terms = [];
  }
  // 字段在坏文件里缺失/类型错时整段省略（不拿 [] 冒充「没有术语」），由 degradation 点名。
  const capped = capPayload(withDegradation(payload, degradation, HINT.glossary), { limit: DEFAULT_LIMIT, priority: 'glossary' });
  // 计数跟着「实际返回的条目」走（只会更短，不会把输出顶超预算）。
  if (Array.isArray(capped.terms)) capped.count = capped.terms.length;
  return capped;
}

const SECTION_MARKER = (n) => '\n…[本节已截断 ' + n + ' 字符]';

// 不把代码围栏切成半截：切点落在未闭合的围栏行之后 → 回退到该围栏行之前。
function safeSlice(text, keep) {
  let out = String(text ?? '').slice(0, Math.max(0, keep));
  const fences = out.split('\n').filter(line => line.trimStart().startsWith('```')).length;
  if (fences % 2 === 1) {
    const lines = out.split('\n');
    for (let i = lines.length - 1; i >= 0; i--) {
      if (lines[i].trimStart().startsWith('```')) { out = lines.slice(0, i).join('\n'); break; }
    }
  }
  return out;
}

// 单块字符截断（预算内尽量多留正文），带显式标记 —— 绝不假装完整。
function truncateBlock(block, budget) {
  const src = String(block ?? '');
  if (src.length <= budget) return { content: src, droppedChars: 0 };
  let keep = Math.max(0, Math.min(src.length, budget - 40));
  for (let i = 0; i < 8; i++) {
    const dropped = src.length - keep;
    const marker = SECTION_MARKER(dropped);
    if (keep + marker.length <= budget) return { content: safeSlice(src, keep) + marker, droppedChars: dropped };
    keep = Math.max(0, budget - marker.length);
  }
  const dropped = src.length;
  return { content: SECTION_MARKER(dropped).slice(0, Math.max(0, budget)), droppedChars: dropped };
}

// lore_page 的独立上限：超 20,000 字符 → 按节边界截断（绝不切在节中），报被丢节标题。
// 节边界复用 lib/section.js 的 extractSections（与 sliceSection 同一套二级标题判定，不另写分节器）。
function capPageContent(content) {
  const src = String(content ?? '');
  if (src.length <= PAGE_LIMIT) return { content: src, truncated: null };
  const lines = src.split('\n');
  const heads = extractSections(src).filter(s => /^##\s/.test(lines[s.line] ?? ''));
  if (!heads.length) {
    const one = truncateBlock(src, PAGE_LIMIT);
    return { content: one.content, truncated: { content: { droppedSections: [], droppedChars: Math.max(0, src.length - one.content.length) } } };
  }
  const headingOf = (s) => s.heading;
  let out = lines.slice(0, heads[0].line).join('\n');
  if (out.length > PAGE_LIMIT) {
    const one = truncateBlock(out, PAGE_LIMIT);
    return {
      content: one.content,
      truncated: { content: { droppedSections: heads.map(headingOf), droppedChars: Math.max(0, src.length - one.content.length) } },
    };
  }
  const droppedSections = [];
  // 单节正文优先用 lib/section.js 的 sliceSection 取（与按节取页同一套边界）；
  // 同名节 / 旧页取不到期望那一段时回退到行边界（同一套 extractSections 判定）。
  const blockAt = (i) => {
    const headingLine = lines[heads[i].line];
    const sliced = sliceSection(src, heads[i].heading);
    if (sliced != null && sliced.split('\n')[0] === headingLine) return sliced;
    const end = i + 1 < heads.length ? heads[i + 1].line : lines.length;
    return lines.slice(heads[i].line, end).join('\n');
  };
  for (let i = 0; i < heads.length; i++) {
    const block = blockAt(i);
    const sep = out ? '\n' : '';
    if (out.length + sep.length + block.length <= PAGE_LIMIT) { out = out + sep + block; continue; }
    const remaining = PAGE_LIMIT - out.length - sep.length;
    // 首节就放不下 / 单节自身超限 → 该节做字符截断并带显式标记；其后的节全部记为被丢
    if ((i === 0 || block.length > PAGE_LIMIT) && remaining > 200) {
      const cut = truncateBlock(block, remaining);
      out = out + sep + cut.content;
      for (let j = i + 1; j < heads.length; j++) droppedSections.push(headingOf(heads[j]));
      break;
    }
    for (let j = i; j < heads.length; j++) droppedSections.push(headingOf(heads[j]));
    break;
  }
  return {
    content: out,
    truncated: { content: { droppedSections, droppedChars: Math.max(0, src.length - out.length) } },
  };
}

// t-32（计划 §7.11）：整档读后的读态 +「关联未读」注入。
// 只在**整档读**（无 section、view 不是 'agent'）调用：relatedUnread + 记读态 + 对注入的每对计数。
// 只注入**确有页面**的邻居（否则模型拿到一个点开就报 unknown page 的 id），标题优先用 manifest 的页面标题。
// 写盘只有**一次**：记已读与所有关系计数合并成 markReadWithReminders（1 + N 次 RMW → 1 次），
//   于是两个进程互相覆盖的窗口从「注入几条就写几次」缩到一次。
// 失败面：reads.json 损坏 / 写失败 / map 坏 → 一行 degradation，读页本身仍成功（fail-open）；
//   地图缺失（还没 map）仍记已读（读页这件事本身成立），只是无从谈关联、不注入。
function readStateAfterFullRead(manifestView, pageKey) {
  const degradation = [];
  const seen = new Set();
  const add = (lines) => {
    for (const line of lines ?? []) {
      if (!line || seen.has(line)) continue;
      seen.add(line);
      degradation.push(line);
    }
  };
  const state = readState(loreDir);                          // 先读：候选基于「本次读之前」的读态
  add(state.degradation);
  const items = [];
  const targets = [];
  const src = readJsonSource(PATHS.map);
  if (src.kind !== 'missing') {
    const taken = src.kind === 'ok' ? takeMap(src.data) : { map: null, degradation: [sourceDegradation('map.json', src, FIX.map)] };
    add(taken.degradation);
    if (taken.map) {
      const picked = pickRelatedUnread({
        map: taken.map,
        readKeys: Object.keys(state.pages ?? {}),
        reminders: state.reminders ?? {},
        pageKey,
      });
      for (const candidate of picked) {
        const key = viewPageKey(manifestView, candidate.id);
        if (!key) continue;                                   // 该邻居没有页面 → 不提醒（不制造死链）
        const page = (manifestView.items ?? []).find(item => item.key === key)?.page ?? null;
        items.push({ id: 'page:' + key, title: page?.title ?? candidate.title, why: candidate.why });
        targets.push(candidate.id);
      }
    }
  }
  add(markReadWithReminders(loreDir, pageKey, targets, new Date()).degradation);
  return { items, degradation };
}

function toolPage(args) {
  const view = loadManifestView();
  if (view.missing) return { notice: NOTICE.manifest };
  const degradation = view.degradation.slice();
  if (view.unavailable) {
    return withDegradation(pageSkeleton(), degradation, HINT.manifest);
  }
  const hit = findPage(view.manifest, args?.id);
  if (!hit) {
    // 索引里有 pages 条目被条目级过滤丢掉 → 「这页不存在」这个结论不可信（丢掉的很可能正是它），
    // 按结构降级返回（isError:false），并让人去重建索引；只有索引结构完好时才判输入错误。
    if (view.pageEntryDropped > 0) return withDegradation(pageSkeleton(), degradation, HINT.manifest);
    throw new Error('unknown page id: ' + String(args?.id ?? ''));   // ④ 输入错误 → isError
  }
  const abs = safePageAbs(hit.page.path);                                    // 越界 → 保持 isError
  const sections = Array.isArray(hit.page.sections) ? hit.page.sections.map(s => s && s.heading).filter(Boolean) : [];
  const base = {
    id: 'page:' + hit.key,
    path: hit.page.path,
    title: hit.page.title ?? hit.page.id,
    module: hit.page.module ?? null,
    layer: hit.page.layer ?? null,
    tourStep: hit.page.tour_step ?? null,
    sections,
  };
  const missingLine = '页面文件不存在：' + hit.page.path + '（manifest 里有记录但文件不在）——' + FIX.manifest + '。';
  if (!existsSync(abs)) return { ...base, content: '', notice: missingLine };
  let content;
  try {
    content = readFileSync(abs, 'utf8');
  } catch (e) {
    if (e && e.code === 'ENOENT') return { ...base, content: '', notice: missingLine };
    const code = (e && e.code) || 'IO';
    return withDegradation({ ...base, content: '' }, ['页面文件不可读（' + code + '）——已跳过该页内容；' + FIX.manifest + '。'], HINT.manifest);
  }
  if (args?.section) {
    const sliced = sliceSection(content, args.section);
    if (sliced == null) throw new Error('unknown section: ' + args.section + '（可用：' + sections.join(' / ') + '）');
    content = sliced;
  } else if (args?.view === 'agent') {
    content = agentView(content);
  }
  const capped = capPageContent(content);
  const out = { ...base, content: capped.content };
  if (capped.truncated) {
    out.truncated = capped.truncated;
    out.hint = PAGE_HINT;
  }
  // t-32：整档读才记读态并注入。判据 = 无 section 且 view 不是 'agent'：view="full" 是与
  // 「不传 view」等价的整档读（schema 里一直有 full，早先的 !args.view 让它退化成部分读又被静默
  // 忽略——2026-12-09 评审 #5 收口）。view='agent' 才是骨架式的部分读。
  // 读态只记**能映射到地图模块 id** 的页：没有 module 的页（索引页 / 未来别的轴）用 page: 回退键
  // 塞进 pages 表只会污染 2,000 条 LRU，而且永远匹配不到地图邻居（2026-12-09 评审 #7）。
  if (!args?.section && args?.view !== 'agent') {
    const pageKey = typeof base.module === 'string' && base.module.trim() ? base.module.trim() : null;
    const related = pageKey ? readStateAfterFullRead(view, pageKey) : { items: [], degradation: [] };
    if (related.items.length) out.relatedUnread = related.items;
    for (const line of related.degradation) if (!degradation.includes(line)) degradation.push(line);
  }
  return withDegradation(out, degradation, HINT.manifest);
}

function toolAsk(args) {
  const view = loadManifestView();
  if (view.missing) return { notice: NOTICE.manifest, hits: [] };          // ① 缺失 → notice
  const degradation = view.degradation.slice();
  if (view.unavailable) {
    return capPayload(withDegradation({ hits: [] }, degradation, HINT.manifest), { limit: DEFAULT_LIMIT, priority: 'ask' });
  }
  const hits = searchPages(view.manifest, args?.query ?? '');
  let unread = 0;
  const entries = hits.slice(0, ASK_MAX).map(hit => {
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
      // 读不到切片不是「没有命中」：条目照常返回，缺了什么写进 degradation，绝不静默吞错。
      try {
        const slice = sliceSection(readFileSync(safePageAbs(hit.path), 'utf8'), hit.section);
        if (slice == null) unread += 1; else entry.slice = slice;
      } catch { unread += 1; }
    }
    return entry;
  });
  if (unread > 0) degradation.push('有 ' + unread + ' 条命中的页面切片读不到（页面文件缺失或节标题与索引不一致）——条目照常返回，只是没有切片。');
  return capPayload(withDegradation({ hits: entries }, degradation, HINT.manifest), { limit: DEFAULT_LIMIT, priority: 'ask' });
}

function callTool(name, args) {
  if (name === 'lore_tour') return toolTour();
  if (name === 'lore_map') return toolMap(args);
  if (name === 'lore_glossary') return toolGlossary(args);
  if (name === 'lore_page') return toolPage(args);
  if (name === 'lore_ask') return toolAsk(args);
  throw new Error('unknown tool: ' + name);                                // ④ 输入错误 → isError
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
