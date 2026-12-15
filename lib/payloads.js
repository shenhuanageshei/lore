// lib/payloads.js —— 宿主无关的载荷层（MCP / DSH 插件共用），**零 stdio**。
//
// 依据：计划 §7.19.2（S1：把 lib/mcp.js 的五个载荷函数抽成宿主无关层）。
// 为什么存在：lib/mcp.js 是 stdio JSON-RPC 服务端——**一被 import 就挂 readline 监听**，
//   宿主插件（plugin/dsh）不能 import 它；载荷构建必须住在没有 stdio 副作用的地方。
//
// 迁入内容（纯搬迁，返回形状逐字不变）：
//   · 视图加载与页面定位：loadManifestView / findPage / pageItems；
//   · 文案：NOTICE / FIX / HINT / HINT_FIELD / HINT_JOIN / PAGE_HINT / hintForSources；
//   · 五个载荷构建：mapPayload / tourPayload / glossaryPayload / pagePayload / askPayload
//     （就是迁移前 lib/mcp.js 的 toolMap / toolTour / toolGlossary / toolPage / toolAsk 函数体）；
//   · t-52（计划 §7.22）再增两个只读载荷：contextPayload / impactPayload（复用 lib/impact.js
//     的 contextOf / impactOf，不写第二套 BFS / 页面存在性判定）。
//
// 依赖纪律（计划 §7.19.2 评审 #4）：
//   · 地图读取 / 字段级 + 条目级校验 / 降级行 / 最小骨架一律来自 lib/mapload.js
//     （readJsonSource / takeMap … 的唯一实现）——本模块**不复制**那套逻辑；
//   · 预算闸在 lib/outcap.js；分节在 lib/section.js；检索在 lib/ask.js；读态在 lib/readstate.js。
//
// 四类降级语义不许混：ENOENT → notice；坏 JSON / 结构不合规 → degradation；其它 IO → degradation；
//   输入错误（未知模块 / 页 / 节、越界路径、非法 depth / limit）→ 抛错（调用方据此决定 isError），
//   并统一打结构标签 err.code = 'lore-input'（导出 isInputError 判定；文案逐字不变，计划 §7.23.1）。
// 路径一律由调用方给的 loreDir 现算，**不**在 import 时绑定 process.cwd()。
import { readFileSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { searchPages } from './ask.js';
import { layerSummary, moduleNeighbors } from './graph.js';
import { contextOf, impactOf } from './impact.js';
import { sliceSection, agentView, extractSections } from './section.js';
import { capPayload, DEFAULT_LIMIT } from './outcap.js';
import {
  EMPTY_GRAPH_NOTE, MAP_HINT,
  FIX as MAP_FIX,
  readJsonSource, sourceDegradation, fieldDegradation, withDegradation,
  takeMap, mapSkeleton,
} from './mapload.js';
import { readState, markReadWithReminders } from './readstate.js';
import { pickRelatedUnread } from './remind.js';

// 单页独立上限（预防性护栏；本仓最大页 ~8.5k）。**导出**：插件的 resolvedBy 守卫要按
// 「本工具自己的预算」判定（t-73 / 计划 §7.33 #5）——lore_page 用 PAGE_LIMIT，其余聚合工具用
// lib/outcap.js 的 DEFAULT_LIMIT；固定按 6,000 判会把 6k–20k 的页面诊断字段白丢。
export const PAGE_LIMIT = 20000;
const ASK_MAX = 8;                 // 检索命中上限（条目级截断之前的天花板）

// 输入错误的**结构化标签**（计划 §7.23.1 / t-53）：调用方用错（未知模块 / 页 / 节、越界路径、
// 非法 depth / limit）统一 err.code = 'lore-input'，插件层据此区分「调用方用错」与「意外异常」。
// 分类靠结构化字段、不嗅文案前缀——与计划 §7.15 的粒度纪律同款，不在同一仓里用两套纪律。
// 错误文案**逐字不变**：mcp.js 的 isError 映射只看「是否抛错」，§7.22 的 payloads 断言按消息匹配。
const INPUT_ERROR_CODE = 'lore-input';

function inputError(message) {
  const err = new Error(message);
  err.code = INPUT_ERROR_CODE;
  return err;
}

export function isInputError(e) {
  return Boolean(e) && e.code === INPUT_ERROR_CODE;
}

export const NOTICE = {
  map: 'map.json 还没生成：跑 "lore map"（或 /lore:map）之后，lore_tour / lore_map 才有内容。',
  manifest: 'wiki/.manifest.json 还没生成：跑 "lore sync finalize"（或 /lore:sync）之后，lore_page / lore_ask 才有内容。',
  glossary: 'glossary.json 还没生成：跑 "lore glossary" 之后，lore_glossary 才有内容。',
};

// 地图侧文案由 lib/mapload.js 提供（单一真源，计划 §7.12）；术语表 / 页面索引是工具专属，留在这里。
export const FIX = {
  map: MAP_FIX,
  glossary: '跑 "lore glossary" 重新生成术语表',
  manifest: '跑 "lore sync finalize" 重建页面索引',
};

// 降级提示（数据源坏了不是调用方用错：能返回多少返回多少，绝不只给一行报错）。
// 旧整源文案逐字不变（计划 §7.15「不改任何降级行文案」）。
export const HINT = {
  map: MAP_HINT,                       // 与 lib/loregraph.js 共用 lib/mapload.js 的唯一真源（代码评审 🔵 #4）
  glossary: '术语表数据源不可用：' + FIX.glossary + '后再查；损坏的 JSON 不会自动修复。',
  manifest: '页面索引不可用：' + FIX.manifest + '后再查；损坏的 JSON 不会自动修复。',
  // 读态（.lore/.state/reads.json）读写失败与页面索引无关：指去 sync finalize 是错的修复方向（计划 §7.15 M）。
  readstate: '读态记录（.lore/.state/reads.json）读写有问题——删掉该文件可重置；页面内容不受影响。',
};

// 字段级 / 条目级降级（数据源**部分**不合规，结果只是不全）：与「整源不可用」区分（计划 §7.15）。
export const HINT_FIELD = {
  map: '地图有部分字段/条目不合规——跑 "lore map" 重新生成可补齐；当前结果只是不全，不是损坏。',
  glossary: '术语表有部分条目不合规——跑 "lore glossary" 重新生成可补齐；当前结果只是不全，不是损坏。',
  manifest: '页面索引有部分条目不合规——跑 "lore sync finalize" 重建可补齐；当前结果只是不全，不是损坏。',
};

// 多段 hint 的连接词（地图侧在前、索引侧在后、读态最后；计划 §7.15 唯一拼接规则）。
export const HINT_JOIN = ' 另外，';

// hint 按「来源 × 粒度」选（计划 §7.15）：粒度由 takeMap / loadManifestView 的 level 结构化传递，
// 不靠文案前缀猜（前缀文案会漂）。level ∈ {'source', 'field', null}：
//   source → 旧整源文案（HINT.map / HINT.manifest 逐字不变）；field → HINT_FIELD.*；null → 不取段。
// 四组合（含混合）都走这一条规则：两段都完整出现，用 HINT_JOIN 连接；读态失败最后再追加一段。
// 拼接顺序写死为「地图 → glossary → 页面索引 → 读态」（计划 §7.16.6）：glossary 段插在中间，
// 不是追加在末尾——同一个数据源在哪个位置出现必须可预期。
// 导出供 test/mcp.test.js 直接做组合单测（函数纯，不读盘）。
export function hintForSources({ mapLevel, glossaryLevel, manifestLevel, readstateFailed } = {}) {
  const segments = [];
  if (mapLevel === 'source') segments.push(HINT.map);
  else if (mapLevel === 'field') segments.push(HINT_FIELD.map);
  if (glossaryLevel === 'source') segments.push(HINT.glossary);
  else if (glossaryLevel === 'field') segments.push(HINT_FIELD.glossary);
  if (manifestLevel === 'source') segments.push(HINT.manifest);
  else if (manifestLevel === 'field') segments.push(HINT_FIELD.manifest);
  if (readstateFailed) segments.push(HINT.readstate);
  if (!segments.length) return null;
  return segments.join(HINT_JOIN);
}

const PAGE_HINT = '页面超过 20,000 字符预算：用 section="07 决策史" 只取单节，或 view="agent"（省约 60%）。';

// 轴缺 id 时的可读占位（否则降级文案会拼出字面量「undefined」——2026-12-11 评审 #3）。
const AXIS_NO_ID = '（无 id 的轴）';

// 数据源路径每次现算：loreDir 由调用方给（MCP 传 process.cwd()/.lore，插件传 <repo>/.lore）。
function pathsFor(loreDir) {
  const base = String(loreDir ?? '');
  const wikiDir = join(base, 'wiki');
  return {
    wikiDir,
    map: join(base, 'map.json'),
    glossary: join(base, 'glossary.json'),
    manifest: join(wikiDir, '.manifest.json'),
  };
}

// 地图数据源的**唯一**读取口：tourPayload / mapPayload / readStateAfterFullRead 的读态注入 /
// contextPayload / impactPayload 共用这一份。缺失 → { missing: true }；坏 JSON / 结构不合规 →
// level 'source'；字段/条目级降级 → level 'field'。
// 五个调用方各自内联同款三段（读 → takeMap / 兜 source 降级）时，任一处只要手滑就会让
// 「缺失 / 整源坏 / 字段级」三档判定分叉——所以只留这一处实现（t-52 引入；2026-12-11 评审 🔵
// 「takeMapFor 与新 glue 三份并存」收口）。
function takeMapFor(loreDir) {
  const src = readJsonSource(pathsFor(loreDir).map);
  if (src.kind === 'missing') return { missing: true };
  const taken = src.kind === 'ok'
    ? takeMap(src.data)
    : { map: null, degradation: [sourceDegradation('map.json', src, FIX.map)], level: 'source' };
  return { taken };
}

// 条目级契约在 loadManifestView 里做（页面条目必须有字符串 id 与非空 path），pageItems 拿到的一定是合规条目。
// 轴**自己**缺 id 不挡页面（轴级只校验 pages 是数组）：键里的轴段回退成 AXIS_NO_ID，
// 否则会拼出字面量「undefined/<页 id>」（计划 §7.16.7 / t-46）。
function pageItems(manifest) {
  const items = [];
  for (const axis of manifest?.axes ?? []) {
    if (axis.id === 'INDEX') continue;
    const axisId = typeof axis.id === 'string' && axis.id ? axis.id : AXIS_NO_ID;
    for (const page of axis.pages ?? []) {
      items.push({ key: axisId + '/' + page.id, axis: axisId, page });
    }
  }
  return items;
}

function pageKeyOf(items, moduleId) {
  const hit = items.find(x => x.page.module === moduleId || x.page.id === moduleId);
  return hit ? hit.key : null;
}

// 页面选择器：page:<axis>/<id> / <axis>/<id> / 页 id / 模块 id（含斜杠，如 lib/hook.js）/ wiki 相对 path。
// 直接吃 loadManifestView 已算好的 items：同一份视图不再算第二遍 pageItems（代码评审 🔵）。
export function findPage(items, rawId) {
  const raw = String(rawId ?? '').trim();
  if (!raw) return null;
  const key = raw.startsWith('page:') ? raw.slice(5) : raw;
  const byKey = items.find(x => x.key === key);
  if (byKey) return byKey;
  const byId = items.find(x => x.page.id === key || x.page.module === key);
  if (byId) return byId;
  const byPath = items.find(x => x.page.path === key);
  return byPath ?? null;
}

function safePageAbs(loreDir, pagePath) {
  const wikiDir = pathsFor(loreDir).wikiDir;
  const abs = resolve(join(wikiDir, String(pagePath ?? '')));
  const root = resolve(wikiDir);
  if (abs !== root && !abs.startsWith(root + (process.platform === 'win32' ? '\\' : '/'))) {
    throw inputError('page path escapes the wiki directory: ' + pagePath);   // 越界路径 = 输入错误
  }
  return abs;
}

// manifest 视图：{ missing, level } / { unavailable, degradation, level } /
//                { manifest, items, degradation, pageEntryDropped, axisDropped, level }。
// 两个丢弃计数都表示「索引不可信」（pagePayload 的未知页分界）：pageEntryDropped = 条目级被跳过，
// axisDropped = 轴级被跳过（轴不是对象 / pages 缺失或不是数组）。轴级跳过原先不计数，
// 于是索引明明少了整条轴，未知页却只给一行 isError、把已收集的降级行整段吞掉（2026-12-11 评审 #1）。
// level 是降级**粒度**（计划 §7.15）：unavailable → 'source'；有降级行 → 'field'；否则 null。
// 只在模块内部供 hint 选择用，**绝不进对外载荷**。
export function loadManifestView(loreDir) {
  const src = readJsonSource(pathsFor(loreDir).manifest);
  if (src.kind === 'missing') return { missing: true, items: [], degradation: [], level: null };
  if (src.kind !== 'ok') {
    return { unavailable: true, items: [], degradation: [sourceDegradation('wiki/.manifest.json', src, FIX.manifest)], level: 'source' };
  }
  const raw = src.data;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || !Array.isArray(raw.axes)) {
    return {
      unavailable: true,
      items: [],
      degradation: ['wiki/.manifest.json 结构不合规（顶层 axes 缺失或不是数组）——已跳过该数据源；' + FIX.manifest + '。'],
      level: 'source',
    };
  }
  const degradation = [];
  const axes = [];
  let pageEntryDropped = 0;
  let axisDropped = 0;
  for (const axis of raw.axes) {
    if (!axis || typeof axis !== 'object') {
      axisDropped += 1;
      degradation.push('wiki/.manifest.json 有结构不合规的轴——已跳过该轴；' + FIX.manifest + '。');
      continue;
    }
    if (!Array.isArray(axis.pages)) {
      axisDropped += 1;
      degradation.push('wiki/.manifest.json 的轴 ' + String(axis.id ?? AXIS_NO_ID) + ' 的 pages 缺失或不是数组——已跳过该轴；' + FIX.manifest + '。');
      continue;
    }
    // 条目级契约（2026-12-09 评审 #3）：字段是数组 ≠ 条目可用。pageItems / searchPages 都直接取
    // page.id，pages:[null] 会抛 TypeError → 被 tools/call 报成 isError，把「索引坏了」说成
    // 「调用方用错」，违背 t-34 的「坏 .manifest.json 走 degradation」。丢弃条数如实进降级行。
    // path 同样是必填：缺 path 的条目会让 safePageAbs(undefined) 把路径解析成 wiki 目录本身，
    // readFileSync 抛 EISDIR → 用户看到「页面文件不可读」而不是「索引条目缺 path」（计划 §7.14）。
    const pages = axis.pages.filter(p => p && typeof p === 'object'
      && typeof p.id === 'string' && typeof p.path === 'string' && p.path.trim() !== '');
    const dropped = axis.pages.length - pages.length;
    if (dropped) {
      pageEntryDropped += dropped;
      degradation.push('wiki/.manifest.json 的轴 ' + String(axis.id ?? AXIS_NO_ID) + ' 有 ' + dropped + ' 条 pages 条目结构不合规（缺字符串 id 或 path）——已跳过；' + FIX.manifest + '。');
    }
    axes.push({ ...axis, pages });
  }
  const manifest = { ...raw, axes };
  return {
    manifest, items: pageItems(manifest), degradation, pageEntryDropped, axisDropped,
    level: degradation.length ? 'field' : null,
  };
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

export function tourPayload(loreDir) {
  const read = takeMapFor(loreDir);
  if (read.missing) return { notice: NOTICE.map };        // ① 缺失 → notice（不变）
  const taken = read.taken;
  const mapDegradation = taken.degradation.slice();
  const view = loadManifestView(loreDir);
  const degradation = [...mapDegradation, ...view.degradation];
  // 按来源 × 粒度选 hint（计划 §7.15）：路线数据来自 map.json、页面键来自 .manifest.json。
  const hint = hintForSources({ mapLevel: taken.level, manifestLevel: view.level, readstateFailed: false });
  if (!taken.map || !Array.isArray(taken.map.tour)) {
    const skeleton = { generated: null, steps: [], entryPoints: [] };
    return capPayload(withDegradation(skeleton, degradation, hint), { limit: DEFAULT_LIMIT, priority: 'tour' });
  }
  const map = taken.map;
  // tour[].module 已在 lib/mapload.js 的 takeMap 里归一（normalizeMapTour）——旧 map 的 module
  // 是模块对象时这里拿到的一定是字符串 id，本层不再各写一套（计划 t-83 / S1）。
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

// ---------- t-70（计划 §7.31）：lore_map 单模块返回补入口打分依据 ----------
// why 是**路线说明**字段（map.tour[].why），只有模块在路线里才有值；不在路线里时它就是 null，
// 调用方无法分辨「不在路线里」与「不知道为什么」。所以这里**只加不删**：
//   · why 保留既有语义 —— 在路线里 = 路线原文，不在路线里 = null（既有调用方行为不变）；
//   · 不在路线里时追加一行可读的 routeNote 说明原因；在路线里时 routeNote 不出现；
//   · entryScore / reasons 恒在（计划 §7.31「影响文件」一条）：调用方不必再自己翻 map.json。
// routeNote 只用地图里已有的入口打分依据拼，**不改地图格式、不新增抽取**。
// 两个字段的「0 / 空」是照实值，不是缺省：entryScore 0 = 该模块一次加分都没拿到（判 truthy 或
// `|| null` 会把它吞掉）；reasons [] = 确实没有加分理由（"可空"）。地图生产者对未打分模块本就
// 记 0（lib/map.js 的 scoreEntries 结果 `score ?? 0` / `reasons ?? []`），载荷沿用同一语义 ⇒
// 手写或旧地图缺这两个字段时字段仍恒在，值取 0 / []。
// 在路线里的判定看 tourStep（moduleNeighbors 只在命中 map.tour 时给出非 null）——不靠 why 是否为空串猜。
const NO_TOUR_WHY = '不在路线里';
const NO_TOUR_REASON_LIMIT = 5;

function entryReasonsOf(record) {
  return (Array.isArray(record?.reasons) ? record.reasons : [])
    .filter(reason => typeof reason === 'string' && reason.trim() !== '');
}

function withEntryFields(detail, record) {
  const out = { ...detail };
  out.entryScore = Number.isFinite(record?.entryScore) ? record.entryScore : 0;
  out.reasons = entryReasonsOf(record);
  if (out.tourStep !== null && out.tourStep !== undefined) return out;   // 在路线里 → routeNote 不出现
  if (!out.reasons.length) {
    out.routeNote = NO_TOUR_WHY;                                        // 没有依据就说「不在路线里」，不编造理由
    return out;
  }
  const shown = out.reasons.slice(0, NO_TOUR_REASON_LIMIT);
  const suffix = out.reasons.length > NO_TOUR_REASON_LIMIT
    ? '…共 ' + out.reasons.length + ' 条'
    : '';
  out.routeNote = NO_TOUR_WHY + '（入口分 ' + out.entryScore + '：' + shown.join('；') + suffix + '）';
  return out;
}

export function mapPayload(loreDir, args) {
  const read = takeMapFor(loreDir);
  if (read.missing) return { notice: NOTICE.map };
  const taken = read.taken;
  const degradation = taken.degradation.slice();
  // 地图侧粒度：source → 旧整源文案；field → 字段级文案；null → 不传 hint（计划 §7.15）。
  const hint = hintForSources({ mapLevel: taken.level, manifestLevel: null, readstateFailed: false });
  if (!taken.map) {
    return capPayload(withDegradation(mapSkeleton(), degradation, hint), { limit: DEFAULT_LIMIT, priority: 'map' });
  }
  const map = taken.map;
  const requested = args?.module ?? args?.id ?? null;
  if (requested) {
    const detail = moduleNeighbors(map, requested);
    if (!detail) {
      // 计划 §7.16.7（细化 §7.8 的「未知模块 → isError」）：数据源**已降级**时，「这个模块不存在」
      // 这个结论不可信（被过滤掉的坏条目很可能正是它，或整段字段都没读进来）。此时走降级返回
      //（最小骨架 + 已收集降级行 + 地图侧 hint），绝不 throw 把降级行吞成一行 unknown module。
      // 只有数据源完好（level === null）时，未知模块才是真正的输入错误。
      if (taken.level !== null) {
        return capPayload(withDegradation(mapSkeleton(), degradation, hint), { limit: DEFAULT_LIMIT, priority: 'map' });
      }
      throw inputError('unknown module: ' + requested);     // ④ 输入错误 → isError
    }
    // t-70（计划 §7.31）：单模块返回补入口打分依据（entryScore / reasons 恒在），
    // 不在路线里时另加一行 routeNote；why 的既有语义不变（路线原文 / null），字段只加不删。
    const record = (map.modules ?? []).find(m => m && m.id === detail.id) ?? null;
    return capPayload(withDegradation(withEntryFields(detail, record), degradation, hint), { limit: DEFAULT_LIMIT, priority: 'map-module' });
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
  if (map.modules.length === 0) {
    // 合法空图（一条没丢）：与 lib/loregraph.js 共用 EMPTY_GRAPH_NOTE——没有这句，用户分不清
    // 「仓库本来没模块」与「地图坏了」（代码评审 🟡 #3）。过滤后为空走上面的最小骨架 + degradation。
    payload.note = EMPTY_GRAPH_NOTE;
  }
  // 可选段：字段不合规已经被 takeMap 删掉并记了 degradation —— 这里只输出「真实存在」的段。
  if (Array.isArray(map.edges)) payload.edges = map.edges.map(e => ({ from: e.from, to: e.to, kind: e.kind ?? 'import' }));
  if (Array.isArray(map.tour)) payload.tour = map.tour;
  if (Array.isArray(map.entryPoints)) payload.entryPoints = map.entryPoints;
  if (Array.isArray(map.unresolved)) payload.unresolved = map.unresolved;
  return capPayload(withDegradation(payload, degradation, hint), { limit: DEFAULT_LIMIT, priority: 'map' });
}

// ---------- t-52（计划 §7.22）：影响面 / 上下文包载荷 ----------
// 与 CLI 的 `lore impact` / `lore context` 共用 lib/impact.js 的同一份纯函数（不写第二套 BFS /
// 页面存在性判定）：impactPayload → impactOf；contextPayload → contextOf（pageExists 由本层注入，
// impact.js 保持零 IO）。输入错误（未知模块 / 非法参数）抛错；数据源降级时按 §7.16.7 走降级返回。

// 模块参数：必填、非空字符串；先 trim 再判定，返回 trim 后的值（与 findPage 的字符串入参口径统一——
// module:' lib/hook.js ' 能命中；纯空白仍是调用方用错，不静默回落成空图查询）。
// 数字 / null / 缺省 / 纯空白都是调用方用错。
function requireModuleArg(args) {
  const raw = args?.module;
  if (typeof raw !== 'string') {
    throw inputError('module must be a non-empty string');
  }
  const trimmed = raw.trim();
  if (trimmed === '') {
    throw inputError('module must be a non-empty string');
  }
  return trimmed;
}

// depth / limit：缺省（undefined）走 impact.js 的默认值；显式给值必须是正整数。
// 与 intOption 的差别写死：intOption 把 null 当「缺省」，而本工具契约把 null 当非法
//（§7.22 评审 #7），所以这里只放行 undefined —— null / '3' / 0 / -1 / 1.5 一律抛输入错误。
function positiveIntArg(value, name) {
  if (value === undefined) return undefined;
  if (!Number.isInteger(value) || value < 1) {
    throw inputError(name + ' must be a positive integer');
  }
  return value;
}

// 未知模块的判定信号写死为 found === false（计划 §7.22 评审 #1，不靠 layer 之类间接推断）。
// 数据源完好（level === null）才把「不在图里」当输入错误；已降级时这个结论不可信，按 §7.16.7
// 返回最小骨架 + 已收集降级行（与 mapPayload 的未知模块分支同款）。文案与 CLI 同源。
const unknownModuleLine = (id) => '没有这个模块：' + id;

// contextPayload(loreDir, { module }) → 上下文包（层 / 扇入扇出 / 上下游 / 外部包 / 页面 / 2 跳影响）。
// pageExists 只读：pageRelFor 给相对路径 → 判 <lore>/wiki/<rel> 是否存在；**不建目录、不猜**。
export function contextPayload(loreDir, args) {
  const id = requireModuleArg(args);
  const read = takeMapFor(loreDir);
  if (read.missing) return { notice: NOTICE.map };
  const taken = read.taken;
  const degradation = taken.degradation.slice();
  const hint = hintForSources({ mapLevel: taken.level });
  const wikiDir = pathsFor(loreDir).wikiDir;
  const pageExists = (rel) => existsSync(join(wikiDir, rel));
  const payload = contextOf(taken.map, id, { pageExists });
  if (!payload.found && taken.level === null) throw inputError(unknownModuleLine(id));   // ④ 输入错误
  return capPayload(withDegradation(payload, degradation, hint), { limit: DEFAULT_LIMIT, priority: 'context' });
}

// impactPayload(loreDir, { module, depth?, limit? }) → 影响面（反向多跳；谁依赖我）。
export function impactPayload(loreDir, args) {
  const id = requireModuleArg(args);
  const depth = positiveIntArg(args?.depth, 'depth');
  const limit = positiveIntArg(args?.limit, 'limit');
  const read = takeMapFor(loreDir);
  if (read.missing) return { notice: NOTICE.map };
  const taken = read.taken;
  const degradation = taken.degradation.slice();
  const hint = hintForSources({ mapLevel: taken.level });
  const impact = impactOf(taken.map, id, { depth, limit });
  if (!impact.found && taken.level === null) throw inputError(unknownModuleLine(id));    // ④ 输入错误
  // impactOf 的 truncated 是**布尔**（limit 截断），而工具契约里 truncated 是 outcap 的数组形状
  //（§7.22 评审 #3「一律数组形状」）——同名会互相顶掉。把 limit 截断折算成 extraTruncated 的
  // hits 条目（与 lore_ask 的 ASK_MAX 完全同一套机制）：预算再截时同一条目复用、total 恒为真实总数。
  const { truncated: limited, ...payload } = impact;
  const preTruncated = limited
    ? [{ field: 'hits', dropped: impact.total - impact.returned, total: impact.total }]
    : undefined;
  const capped = capPayload(withDegradation(payload, degradation, hint), {
    limit: DEFAULT_LIMIT,
    priority: 'impact',
    extraTruncated: preTruncated,
  });
  // 计数跟着最终返回的条目走：预算再砍几条时 returned 必须与 hits.length 一致（不冒充已返回）。
  if (Array.isArray(capped.hits)) capped.returned = capped.hits.length;
  return capped;
}

export function glossaryPayload(loreDir, args) {
  const paths = pathsFor(loreDir);
  const src = readJsonSource(paths.glossary);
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
  // 条目级过滤以前是**静默**的（坏词条直接丢掉，用户只看到「变少了」）——与 manifest 侧口径不一致。
  // 现在逐条计数，非零时补一条降级行点名条数（计划 §7.16.6 / t-45）。
  let droppedTerms = 0;
  const terms = (Array.isArray(termsRaw) ? termsRaw : [])
    .filter(t => {
      // term 必须是**非空**字符串：只校验 typeof 会把 term: '' 当合规条目输出，而壳端按真值过滤
      //（site/shell.mjs 的 `t && t.term`）会把它丢掉 → 两边口径不同（2026-12-11 t-45 收口）。
      // 降级行文案沿用既有字面（计划 §7.16 统一约束：既有降级文案逐字不变）。
      if (t && typeof t.term === 'string' && t.term.trim() !== '') return true;
      droppedTerms += 1;
      return false;
    })
    .filter(t => (source ? (t.source ?? 'other') === source : true))
    .filter(t => !needle || String(t.term).toLowerCase().includes(needle) || String(t.plain ?? '').toLowerCase().includes(needle))
    .map(t => ({ term: t.term, plain: t.plain ?? null, appearsIn: t.appearsIn ?? [], source: t.source ?? null, metaphor: t.metaphor ?? null }));
  if (droppedTerms) {
    degradation.push('glossary.json 有 ' + droppedTerms + ' 条 terms 条目结构不合规（缺字符串 term）——已跳过；' + FIX.glossary + '。');
  }

  const payload = { version: raw?.version ?? null, metaphor: raw?.metaphor ?? null };
  if (Array.isArray(termsRaw)) {
    payload.count = terms.length;
    payload.terms = terms;
  } else if (!raw) {
    payload.count = 0;                 // 整个数据源不可用 → 结构完整的最小骨架（字段在、内容空）
    payload.terms = [];
  }
  // 字段在坏文件里缺失/类型错时整段省略（不拿 [] 冒充「没有术语」），由 degradation 点名。
  // 粒度（计划 §7.15 规则 / §7.16.6）：整源不可用 → source（旧文案逐字不变）；有降级行 → field；
  // 全部合规 → null（不输出 hint 键）。
  const glossaryLevel = raw === null ? 'source' : (degradation.length ? 'field' : null);
  const capped = capPayload(withDegradation(payload, degradation, hintForSources({ glossaryLevel })), { limit: DEFAULT_LIMIT, priority: 'glossary' });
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
// keptChars = safeSlice **之后**的正文长度（标记文本不计入保留）；droppedChars 由它反推，
// 于是代码围栏回退（切点往前挪）不会再把丢弃数高估（计划 §7.16.3 / t-40）。
// 标记里的 N 仍是按切点估算的既有文案（既有截断行为不变）。
function truncateBlock(block, budget) {
  const src = String(block ?? '');
  if (src.length <= budget) return { content: src, droppedChars: 0, keptChars: src.length };
  let keep = Math.max(0, Math.min(src.length, budget - 40));
  for (let i = 0; i < 8; i++) {
    const marker = SECTION_MARKER(src.length - keep);
    if (keep + marker.length <= budget) {
      const body = safeSlice(src, keep);
      return { content: body + marker, droppedChars: src.length - body.length, keptChars: body.length };
    }
    keep = Math.max(0, budget - marker.length);
  }
  return { content: SECTION_MARKER(src.length).slice(0, Math.max(0, budget)), droppedChars: src.length, keptChars: 0 };
}

// lore_page 的独立上限：超 20,000 字符 → 按节边界截断（绝不切在节中），报被丢节标题。
// 节边界复用 lib/section.js 的 extractSections（与 sliceSection 同一套二级标题判定，不另写分节器）。
function capPageContent(content) {
  const src = String(content ?? '');
  if (src.length <= PAGE_LIMIT) return { content: src, truncated: null };
  const lines = src.split('\n');
  const heads = extractSections(src).filter(s => /^##\s/.test(lines[s.line] ?? ''));
  // droppedChars 一律 = 原文长度 − 实际保留的**正文**长度（各节 keptChars 之和 + 保留的分隔换行）。
  // 截断标记文本不计入保留；整节被丢弃时它的全文长度自然落在 dropped 里（计划 §7.16.3）。
  if (!heads.length) {
    const one = truncateBlock(src, PAGE_LIMIT);
    return { content: one.content, truncated: { content: { droppedSections: [], droppedChars: Math.max(0, src.length - one.keptChars) } } };
  }
  const headingOf = (s) => s.heading;
  let out = lines.slice(0, heads[0].line).join('\n');
  if (out.length > PAGE_LIMIT) {
    const one = truncateBlock(out, PAGE_LIMIT);
    return {
      content: one.content,
      truncated: { content: { droppedSections: heads.map(headingOf), droppedChars: Math.max(0, src.length - one.keptChars) } },
    };
  }
  let keptChars = out.length;                      // 首个节标题之前的前缀整段保留
  const droppedSections = [];
  // 单节正文按**位置**取块：extractSections 给出的第 i 个 ## 行到第 i+1 个 ## 行（末节到文末）。
  // 不能按标题文本取——sliceSection 按文本返回**第一个**匹配节，于是同一页出现两个完全相同的
  // `## 标题` 时，第二块仍命中第一块的正文：输出里内容重复、keptChars 重复累加（droppedChars 报数偏）。
  // 位置切片的长度之和 + 分隔换行恰好等于原文长度，keptChars 因此就是「实际保留正文」的真实长度
  //（2026-12-11 评审 #1；节边界仍是 extractSections 的同一套 ## 判定）。
  const blockAt = (i) => {
    const end = i + 1 < heads.length ? heads[i + 1].line : lines.length;
    return lines.slice(heads[i].line, end).join('\n');
  };
  for (let i = 0; i < heads.length; i++) {
    const block = blockAt(i);
    const sep = out ? '\n' : '';
    if (out.length + sep.length + block.length <= PAGE_LIMIT) {
      out = out + sep + block;
      keptChars += sep.length + block.length;
      continue;
    }
    const remaining = PAGE_LIMIT - out.length - sep.length;
    // 首节就放不下 / 单节自身超限 → 该节做字符截断并带显式标记；其后的节全部记为被丢
    if ((i === 0 || block.length > PAGE_LIMIT) && remaining > 200) {
      const cut = truncateBlock(block, remaining);
      out = out + sep + cut.content;
      keptChars += sep.length + cut.keptChars;     // 标记文本不算保留
      for (let j = i + 1; j < heads.length; j++) droppedSections.push(headingOf(heads[j]));
      break;
    }
    for (let j = i; j < heads.length; j++) droppedSections.push(headingOf(heads[j]));
    break;
  }
  return {
    content: out,
    truncated: { content: { droppedSections, droppedChars: Math.max(0, src.length - keptChars) } },
  };
}

// t-32（计划 §7.11）：整档读后的读态 +「关联未读」注入。
// 只在**整档读**（无 section、view 不是 'agent'）调用：relatedUnread + 记读态 + 对注入的每对计数。
// 只注入**确有页面**的邻居（否则模型拿到一个点开就报 unknown page 的 id），标题优先用 manifest 的页面标题。
// 写盘只有**一次**：记已读与所有关系计数合并成 markReadWithReminders（1 + N 次 RMW → 1 次），
//   于是两个进程互相覆盖的窗口从「注入几条就写几次」缩到一次。
// 失败面：reads.json 损坏 / 写失败 / map 坏 → 一行 degradation，读页本身仍成功（fail-open）；
//   地图缺失（还没 map）仍记已读（读页这件事本身成立），只是无从谈关联、不注入。
// 三件返回（计划 §7.15 复审 #6）：mapDegradation 是**内部读 map.json** 产生的行，必须计入地图侧
//   （mapLevel）；degradation 只代表读态模块自身（读 / 写 reads.json），调用方据此决定 readstateFailed。
function readStateAfterFullRead(loreDir, manifestView, pageKey) {
  const degradation = [];
  const mapDegradation = [];
  const seen = new Set();
  const add = (target, lines) => {
    for (const line of lines ?? []) {
      if (!line || seen.has(line)) continue;
      seen.add(line);
      target.push(line);
    }
  };
  const state = readState(loreDir);                          // 先读：候选基于「本次读之前」的读态
  add(degradation, state.degradation);
  const items = [];
  const targets = [];
  let mapLevel = null;
  // 地图读取与 lore_map / lore_tour 同一份 takeMapFor（降级行归属 mapLevel，见 plan §7.15 复审 #6）。
  const mapRead = takeMapFor(loreDir);
  if (!mapRead.missing) {
    const taken = mapRead.taken;
    mapLevel = taken.level;
    add(mapDegradation, taken.degradation);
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
  add(degradation, markReadWithReminders(loreDir, pageKey, targets, new Date()).degradation);
  return { items, degradation, mapDegradation, mapLevel };
}

// opts.readstate === false → **不读不写** .lore/.state/reads.json，也不注入 relatedUnread。
// 这是给只读宿主面（plugin/dsh）用的开关：插件承诺零写盘，而整档读的读态注入本来就要写盘。
// 默认（缺省 / true）与迁移前 MCP 行为逐字一致。
export function pagePayload(loreDir, args, opts = {}) {
  const readstate = opts.readstate !== false;
  const view = loadManifestView(loreDir);
  if (view.missing) return { notice: NOTICE.manifest };
  const degradation = view.degradation.slice();
  // 索引侧 hint 按粒度选（计划 §7.15）：条目级/字段级 → HINT_FIELD.manifest；其余（整源不可用
  // 'source'，或索引完好 null）→ HINT.manifest。两条早先硬编码 HINT.manifest 的路径
  //（整源不可用 / 未知页降级）统一走这里——字段级降级再说「损坏的 JSON」与事实不符（2026-12-11 评审 #1）。
  const manifestHint = view.level === 'field' ? HINT_FIELD.manifest : HINT.manifest;
  if (view.unavailable) {
    return withDegradation(pageSkeleton(), degradation, manifestHint);
  }
  const hit = findPage(view.items, args?.id);
  if (!hit) {
    // 索引里有 pages 条目被条目级过滤丢掉、或有**轴**被轴级过滤丢掉 → 「这页不存在」这个结论
    // 不可信（丢掉的很可能正是它，或整条轴都没读进来），按结构降级返回（isError:false），并让人
    // 去重建索引；只有索引结构完好（两处丢弃计数都为 0）时才判输入错误。
    // 轴级曾不计入这个分界：pageEntryDropped === 0 → throw → 用户只看到一行 isError，
    // loadManifestView 已收集的降级行整段丢失（2026-12-11 评审 #1，t-43 同类残留）。
    if (view.pageEntryDropped > 0 || view.axisDropped > 0) return withDegradation(pageSkeleton(), degradation, manifestHint);
    throw inputError('unknown page id: ' + String(args?.id ?? ''));   // ④ 输入错误 → isError
  }
  const abs = safePageAbs(loreDir, hit.page.path);                          // 越界 → 保持 isError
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
  // 页面不可用的两个分支（判空 / ENOENT）共用这一助手：都走 withDegradation，把**已经收集到的**
  // 降级行（例如 manifest 有 pages 条目被跳过）一并带上——两分支各写一份迟早分叉（计划 §7.13）。
  // withDegradation 对空降级行集原样返回：只有页面缺失、索引完好时**不冒出不存在的 degradation 键**。
  // extra 供「页面不可读」分支追加 IO 行（计划 §7.14）：notice 说不可读，degradation 同时留
  // 已收集的 manifest 行与 IO 行，绝不新建单元素数组把前者整段丢掉。
  // hint 由上面按索引粒度选好的 manifestHint 统一补（计划 §7.15，取代 §7.13 第 4 点与 §7.14
  // 片段里的硬编码）：field → 字段级文案；其余（'source' 或 null）→ 整源文案（索引完好但某页
  // 不可读时说「索引有部分条目不合规」同样是错的）。
  const pageUnavailable = (line, extra = []) => withDegradation(
    { ...base, content: '', notice: line }, degradation.concat(extra), manifestHint);
  if (!existsSync(abs)) return pageUnavailable(missingLine);
  let content;
  try {
    content = readFileSync(abs, 'utf8');
  } catch (e) {
    if (e && e.code === 'ENOENT') return pageUnavailable(missingLine);   // 与判空分支共用同一助手
    const code = (e && e.code) || 'IO';
    // 不可读（EISDIR / EACCES 等）：notice 只留短句，完整句（含「已跳过该页内容」与修复命令）进
    // degradation——同一句话不再既当 notice 又当 degradation（计划 §7.14「notice 说不可读」）。
    // hint 仍由 pageUnavailable 统一补（按索引粒度选，见上）。
    const unreadableLine = '页面文件不可读（' + code + '）。';
    const ioLine = '页面文件不可读（' + code + '）——已跳过该页内容；' + FIX.manifest + '。';
    return pageUnavailable(unreadableLine, [ioLine]);
  }
  if (args?.section) {
    const sliced = sliceSection(content, args.section);
    if (sliced == null) throw inputError('unknown section: ' + args.section + '（可用：' + sections.join(' / ') + '）');
    content = sliced;
  } else if (args?.view === 'agent') {
    content = agentView(content);
  }
  const capped = capPageContent(content);
  const out = { ...base, content: capped.content };
  // 这里只记 truncated；hint 在末尾与数据源降级提示**统一合并**——先占位 PAGE_HINT 会让
  // withDegradation 的「缺 hint 才补」规则失效，于是「页面超预算 + 索引/读态降级」时降级提示整段
  // 丢失（2026-12-11 评审 #2）。
  if (capped.truncated) out.truncated = capped.truncated;
  // t-32：整档读才记读态并注入。判据 = 无 section 且 view 不是 'agent'：view="full" 是与
  // 「不传 view」等价的整档读（schema 里一直有 full，早先的 !args.view 让它退化成部分读又被静默
  // 忽略——2026-12-09 评审 #5 收口）。view='agent' 才是骨架式的部分读。
  // 读态只记**能映射到地图模块 id** 的页：没有 module 的页（索引页 / 未来别的轴）用 page: 回退键
  // 塞进 pages 表只会污染 2,000 条 LRU，而且永远匹配不到地图邻居（2026-12-09 评审 #7）。
  // hint 按「来源 × 粒度」选（计划 §7.15）：索引侧 = view.level；地图侧（内部那次读 map.json）
  // 与读态侧只有整档读才会产生，且**分属不同来源**——地图行计入 mapLevel，读态行决定 readstateFailed。
  let hint = hintForSources({ mapLevel: null, manifestLevel: view.level, readstateFailed: false });
  if (readstate && !args?.section && args?.view !== 'agent') {
    const pageKey = typeof base.module === 'string' && base.module.trim() ? base.module.trim() : null;
    const related = pageKey
      ? readStateAfterFullRead(loreDir, view, pageKey)
      : { items: [], degradation: [], mapDegradation: [], mapLevel: null };
    if (related.items.length) out.relatedUnread = related.items;
    for (const line of related.degradation) if (!degradation.includes(line)) degradation.push(line);
    for (const line of related.mapDegradation) if (!degradation.includes(line)) degradation.push(line);
    hint = hintForSources({
      mapLevel: related.mapLevel,
      manifestLevel: view.level,
      readstateFailed: related.degradation.length > 0,
    });
  }
  // 两类提示必须同时可见：预算提示 + 数据源提示（索引 / 地图 / 读态）用同一连接词拼接。
  // 只有 truncated 才把预算段放进 out.hint；否则交给 withDegradation 按「有降级行才补」处理。
  if (capped.truncated) out.hint = [PAGE_HINT, hint].filter(Boolean).join(HINT_JOIN);
  return withDegradation(out, degradation, hint);
}

export function askPayload(loreDir, args) {
  const view = loadManifestView(loreDir);
  if (view.missing) return { notice: NOTICE.manifest, hits: [] };          // ① 缺失 → notice
  const degradation = view.degradation.slice();
  // 索引侧 hint 按粒度选（计划 §7.15）：条目标记被跳过属字段级 → HINT_FIELD.manifest；
  // 整源不可用（'source'）或索引完好（null）→ HINT.manifest（2026-12-11 评审 #1）。
  const manifestHint = view.level === 'field' ? HINT_FIELD.manifest : HINT.manifest;
  if (view.unavailable) {
    return capPayload(withDegradation({ hits: [] }, degradation, manifestHint), { limit: DEFAULT_LIMIT, priority: 'ask' });
  }
  const hits = searchPages(view.manifest, args?.query ?? '');
  const totalHits = hits.length;                 // 真实命中数：ASK_MAX 之前，截断报数要用它
  let unread = 0;
  const entries = hits.slice(0, ASK_MAX).map(hit => {
    // 轴缺 id 时键里的轴段与 pageItems 用**同一个**回退（计划 §7.16.7 / t-46 只修了 pageItems）：
    // 否则命中条目会拼出 page:undefined/<id>，而 findPage 只认 pageItems 生成的
    // page:（无 id 的轴）/<id> —— 两处键不一致，调用方按 lore_ask 的 id 下钻必然得到 unknown page
    // （2026-12-11 评审 🟡）。id 与 axis 都用回退值，保持自洽。
    const axisId = typeof hit.axis === 'string' && hit.axis ? hit.axis : AXIS_NO_ID;
    const entry = {
      id: 'page:' + axisId + '/' + hit.id,
      title: hit.title,
      axis: axisId,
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
      // 越界 path 是**输入错误**（本模块头部的契约：输入错误 → 抛错），必须在 try 之外算：
      // safePageAbs 抛出来后直接冒泡到调用方，绝不能被下面的 catch 吞成「切片读不到」的降级行。
      const abs = safePageAbs(loreDir, hit.path);
      // 读不到切片不是「没有命中」：条目照常返回，缺了什么写进 degradation，绝不静默吞错。
      try {
        const slice = sliceSection(readFileSync(abs, 'utf8'), hit.section);
        if (slice == null) unread += 1; else entry.slice = slice;
      } catch { unread += 1; }
    }
    return entry;
  });
  if (unread > 0) degradation.push('有 ' + unread + ' 条命中的页面切片读不到（页面文件缺失或节标题与索引不一致）——条目照常返回，只是没有切片。');
  // t-44（计划 §7.16.1）：ASK_MAX 先截一刀，第 9 条起以前既不进 truncated 也没有 total——调用方
  // 分不清「只命中 8 条」与「命中 12 条、4 条被静默丢掉」。把真实命中数与已丢条数交给预算闸
  //（extraTruncated），并补一句可执行的提示。
  //
  // 2026-12-11 评审 #2：这句提示的数字必须与 truncated.dropped **同源**。以前它按 ASK_MAX 在进闸
  // **之前**算：预算还会再砍几刀，于是 hint 说「另有 4 条」而 truncated 报 dropped 7（同一件事两个数）。
  // 现在改为「先过闸 → 按结果里 {field:'hits'} 的 dropped 重算提示 → 带着该提示再过闸」的定式：
  // 预算按**最终**提示计量（多一句说明不会把输出顶超预算），提示数字恒等于最终截断数。
  // 命中提示排最后（沿用 §7.15 的拼接规则）；数据源提示在前。
  const sourceHint = hintForSources({ mapLevel: null, manifestLevel: view.level, readstateFailed: false });
  const askTruncated = totalHits > entries.length
    ? [{ field: 'hits', dropped: totalHits - entries.length, total: totalHits }]
    : undefined;
  const hitsHintOf = (entry) => (entry && entry.dropped > 0
    ? '另有 ' + entry.dropped + ' 条命中未列出——缩小 query 可看到更精确的结果。'
    : null);
  let hitsHint = null;
  let capped = null;
  // 定式收敛：提示变长只会让预算少留条目 → dropped 不减；而 dropped 的取值只在
  // [total − ASK_MAX, total] 这个窗口里（最多少返回 ASK_MAX 条），位数最多跨一次 10 的幂，
  // 所以 3 轮内必稳定；留 4 轮上界，绝不无限循环（同一输入仍逐字节确定）。
  for (let i = 0; i < 4; i++) {
    const hint = [sourceHint, hitsHint].filter(Boolean).join(HINT_JOIN) || null;
    capped = capPayload(withDegradation({ hits: entries }, degradation, hint), {
      limit: DEFAULT_LIMIT,
      priority: 'ask',
      hint,
      extraTruncated: askTruncated,
    });
    const hitsEntry = Array.isArray(capped.truncated) ? capped.truncated.find(e => e.field === 'hits') : null;
    const next = hitsHintOf(hitsEntry);
    if (next === hitsHint) break;          // 提示数字与 truncated.dropped 同源 → 收敛
    hitsHint = next;
  }
  return capped;
}
