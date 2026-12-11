// lib/outcap.js —— MCP 聚合工具的输出预算闸（纯函数，零 IO）。
// 命名避开 lib/cost.js（那个管的是 AI 成本预算）：这里管的是「工具返回文本的字符上限」。
//
// 依据：计划 §7.8（t-34 输出预算与降级行）。纪律：
//   · 按 JSON.stringify 后的字符数计量 —— 调用方看到的就是这个长度；
//   · 先瘦身再截断：extracted === true 不输出、tourStep == null 不输出（实测模块段 5,102 → 3,725）；
//   · 两级截断：字段级整段丢弃（清成 []，字段仍在 —— 调用方的数组契约不破）
//              + 条目级按重要性排序留前 N（modules / edges / terms / hits / 路线前缀）；
//   · 每次丢弃写 truncated: [{ field, dropped, total }] 并附 hint；两者自身也参与长度判定，
//     绝不让「说明自己超预算」的那几个字符把输出重新顶超预算；
//   · 无处可丢（都裁到 0 条仍超）→ 返回最小骨架（字段在、内容为空数组/null），不抛错、不超预算；
//   · 确定性：同输入 + 同预算 → 逐字节相同输出（固定顺序丢弃、固定排序，无随机/采样）。

export const DEFAULT_LIMIT = 6000;

// 永不参与丢弃的元信息：降级行与截断说明本身就是「失败不静默」的载体。
const NEVER_DROP = new Set(['degradation', 'notice', 'truncated', 'hint']);

const GENERIC_HINT = '输出超出预算被截断：缩小查询范围，或分次取。';

const text = (v) => String(v == null ? '' : v);
const num = (v) => (Number.isFinite(v) ? v : 0);
const cols = (v) => (Array.isArray(v) ? v.length : 0);
// 不用 localeCompare：字符比较必须与运行环境的 locale 无关，否则「逐字节相同」不成立。
const cmpStr = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

// 条目级排序：留下「更重要」的前缀。Array#sort 稳定 ⇒ prefix 保持原序（路线 / 原始上下游顺序）。
const SORTERS = {
  prefix: () => 0,
  modules: (a, b) =>
    (num(b && b.fanIn) + num(b && b.fanOut)) - (num(a && a.fanIn) + num(a && a.fanOut))
    || cmpStr(text(a && a.id), text(b && b.id)),
  edges: (a, b) =>
    cmpStr(text(a && a.from), text(b && b.from)) || cmpStr(text(a && a.to), text(b && b.to)),
  terms: (a, b) => cols(b && b.appearsIn) - cols(a && a.appearsIn) || cmpStr(text(a && a.term), text(b && b.term)),
  hits: (a, b) => num(b && b.score) - num(a && a.score) || cmpStr(text(a && a.id), text(b && b.id)),
};

// 按工具形状的默认丢弃顺序（计划 §7.8）：数组顺序 = 先丢 → 后丢（越靠后越有价值）。
//   mode: 'drop' = 字段级整段丢弃；mode: 'trim' = 条目级截断
const SHAPES = {
  // lore_map 全图：未解析引用 → 入口打分 → 依赖边（条目级）→ 路线 → 层摘要 → 模块（条目级，最后丢）
  map: {
    hint: '全图超出 6,000 字符预算：传 module 查单个模块的上游/下游，再按模块下钻。',
    steps: [
      { field: 'unresolved', mode: 'drop' },
      { field: 'entryPoints', mode: 'drop' },
      { field: 'edges', mode: 'trim', sort: 'edges' },
      { field: 'tour', mode: 'drop' },
      { field: 'layers', mode: 'drop' },
      { field: 'modules', mode: 'trim', sort: 'modules' },
    ],
  },
  // lore_map 单模块：sources / 外部包 → 远端上下游（原始列表）→ 近端（只在仓内的上下游）
  'map-module': {
    hint: '该模块的上下游过多被预算截断：先用 upstreamModules / downstreamModules 看近端。',
    steps: [
      { field: 'sources', mode: 'drop' },
      { field: 'externalUpstream', mode: 'drop' },
      { field: 'upstream', mode: 'trim', sort: 'prefix' },
      { field: 'downstream', mode: 'trim', sort: 'prefix' },
      { field: 'upstreamModules', mode: 'trim', sort: 'prefix' },
      { field: 'downstreamModules', mode: 'trim', sort: 'prefix' },
    ],
  },
  glossary: {
    hint: '术语表超出 6,000 字符预算：传 query 缩小范围，或按 source 筛来源。',
    steps: [{ field: 'terms', mode: 'trim', sort: 'terms' }],
  },
  ask: {
    hint: '命中过多被预算截断：query 换成更具体的实词，或分次检索。',
    steps: [{ field: 'hits', mode: 'trim', sort: 'hits' }],
  },
  tour: {
    hint: '路线超出 6,000 字符预算：先用 lore_page 逐步下钻前几步。',
    steps: [{ field: 'steps', mode: 'trim', sort: 'prefix' }],
  },
  // t-52（计划 §7.22）：影响面。环单独可再查 → 先整段丢 cycles；hits 已由 impact.js 按
  //（hop 升序 → id）排好，payloads 不改序 → sort:'prefix' 就是那只稳定前缀。
  impact: {
    hint: '影响面被预算截断：调小 depth 或 limit。',
    steps: [
      { field: 'cycles', mode: 'drop' },
      { field: 'hits', mode: 'trim', sort: 'prefix' },
    ],
  },
  // t-52：上下文包。外部包最容易再查 → 先丢 external；再按邻接表返回序（impact.js 已排序）
  // 裁 upstream → downstream —— 顺序即设计写死的优先级，payloads 不改序（§7.22 评审 #2）。
  context: {
    hint: '上下文包被截断：先看 upstream / downstream 近端。',
    steps: [
      { field: 'external', mode: 'drop' },
      { field: 'upstream', mode: 'trim', sort: 'prefix' },
      { field: 'downstream', mode: 'trim', sort: 'prefix' },
    ],
  },
};

function sortEntries(entries, kind) {
  const cmp = SORTERS[kind] || SORTERS.prefix;
  return entries.slice().sort(cmp);
}

function normalizeStep(step) {
  if (!step) return null;
  if (typeof step === 'string') return { field: step, mode: 'trim', sort: 'prefix' };
  const field = typeof step.field === 'string' && step.field ? step.field : null;
  if (!field) return null;
  return { field, mode: step.mode === 'drop' ? 'drop' : 'trim', sort: SORTERS[step.sort] ? step.sort : 'prefix' };
}

// 先瘦身：去掉恒真 / 恒空的字段（不丢信息：extracted=true 是默认值，tourStep=null 是「不在路线上」）。
function slim(value) {
  if (Array.isArray(value)) return value.map(slim);
  if (value && typeof value === 'object') {
    const out = {};
    for (const [field, v] of Object.entries(value)) {
      if (field === 'extracted' && v === true) continue;
      if (field === 'tourStep' && v == null) continue;
      out[field] = slim(v);
    }
    return out;
  }
  return value;
}

// 最小骨架：字段都在，内容清空（数组 → []、标量 → null），只保身份字段与元信息。
function skeleton(payload) {
  const out = {};
  for (const [field, value] of Object.entries(payload)) {
    if (NEVER_DROP.has(field)) { out[field] = value; continue; }
    if (Array.isArray(value)) { out[field] = []; continue; }
    if (field === 'id') { out[field] = value; continue; }
    if (field === 'count' && typeof value === 'number') { out[field] = 0; continue; }
    out[field] = null;
  }
  return out;
}

function inferShape(payload) {
  if (Array.isArray(payload.hits)) return 'ask';
  if (Array.isArray(payload.terms)) return 'glossary';
  if (Array.isArray(payload.steps)) return 'tour';
  if (Array.isArray(payload.modules)) return 'map';
  if (Array.isArray(payload.upstream) || Array.isArray(payload.upstreamModules) || Array.isArray(payload.externalUpstream)) return 'map-module';
  return 'generic';
}

function genericSteps(payload) {
  const steps = [];
  for (const [field, value] of Object.entries(payload)) {
    if (NEVER_DROP.has(field) || field === 'id') continue;
    if (Array.isArray(value) && value.length) steps.push({ field, mode: 'trim', sort: 'prefix' });
  }
  return steps;
}

function resolveShape(payload, priority) {
  if (Array.isArray(priority)) {
    return { hint: null, steps: priority.map(normalizeStep).filter(Boolean) };
  }
  const key = typeof priority === 'string' && Object.prototype.hasOwnProperty.call(SHAPES, priority)
    ? priority
    : inferShape(payload);
  if (Object.prototype.hasOwnProperty.call(SHAPES, key)) return SHAPES[key];
  return { hint: GENERIC_HINT, steps: genericSteps(payload) };
}

// capPayload(payload, { limit = 6000, priority, hint, extraTruncated }) → 新对象（不改入参）
//   priority: 形状名（map / map-module / glossary / ask / tour / impact / context）或显式的步骤数组；
//             省略时按 payload 形状推断（t-52 新增的两个形状由调用方显式传名，不加推断分支）。
//   hint:     截断提示；payload 自带的 hint（降级行）优先，绝不被预算闸覆盖。
//   extraTruncated: 调用方在进闸**之前**已经丢掉的条目 [{field, dropped, total}]（如 lore_ask 的
//             ASK_MAX 上限）。它们预先并入内部 truncated：即使总长未超预算也必须输出（否则早退分支
//             会把「命中被截断」吞掉，正是 t-44 要修的静默丢弃）；同 field 的条目级截断复用同一条目，
//             只更新 dropped，total 保持调用方给的真实命中数。
export function capPayload(payload, options = {}) {
  if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) return payload;
  const limit = Number.isFinite(options.limit) ? Math.max(0, Math.floor(options.limit)) : DEFAULT_LIMIT;
  const shape = resolveShape(payload, options.priority);
  let base = slim(payload);

  const ownHint = typeof base.hint === 'string' && base.hint ? base.hint : null;
  const hint = ownHint || (typeof options.hint === 'string' && options.hint ? options.hint : (shape.hint || GENERIC_HINT));
  const truncated = [];

  // extraTruncated：调用方在进闸之前已经丢掉的条目（例如 lore_ask 的 ASK_MAX 上限）。
  // 预先并入内部列表 ⇒ ① 参与长度判定；② 同 field 的条目级截断复用它，不出现两条 total 打架。
  for (const extra of Array.isArray(options.extraTruncated) ? options.extraTruncated : []) {
    if (!extra || typeof extra.field !== 'string' || !extra.field) continue;
    truncated.push({ field: extra.field, dropped: num(extra.dropped), total: num(extra.total) });
  }

  const build = (withHint) => {
    if (!truncated.length) return base;
    const out = { ...base, truncated: truncated.map(e => ({ field: e.field, dropped: e.dropped, total: e.total })) };
    if (withHint !== false && hint) out.hint = hint;
    return out;
  };
  const size = () => JSON.stringify(build(true)).length;

  // 没超限：不加 truncated / hint —— 但 extras 非空时仍必须输出（早退分支曾把它们吞掉，t-44）。
  if (size() <= limit) return truncated.length ? build(true) : base;

  // 两级截断（设计原文 ①②），两级共用同一份优先级表（表内顺序在两个层级内各自成立）：
  //   ① 字段级：按表顺序把低价值字段整段丢弃；
  //   ② 条目级：① 之后仍超 → 再按表顺序做「排序后留前 N」（二分找能放下的最大前缀）。
  // 先做完全部整段丢弃再做条目级截断，是因为整段丢弃腾出的空间通常足够条目级用；
  // 否则（单循环）会在丢掉全部 edges 之前还留着 tour / layers —— 真实大图会被砍成「零条边的地图」。
  for (const step of shape.steps) {
    if (size() <= limit) break;
    if (step.mode !== 'drop') continue;
    const current = base[step.field];
    if (!Array.isArray(current) || current.length === 0) continue;
    base[step.field] = [];
    // 同 field 已有条目（例如 extraTruncated 的命中行）时只更新它，日志里不出现两条。
    const dropped = truncated.find(entry => entry.field === step.field);
    if (dropped) dropped.dropped = dropped.total;
    else truncated.push({ field: step.field, dropped: current.length, total: current.length });
  }

  for (const step of shape.steps) {
    if (size() <= limit) break;
    if (step.mode === 'drop') continue;
    const current = base[step.field];
    if (!Array.isArray(current) || current.length === 0) continue;
    const sorted = sortEntries(current, step.sort);
    // 复用同 field 的既有条目（extraTruncated / 字段级丢弃）：只更新 dropped，
    // total 恒为「真实命中数」（12 条命中先按 ASK_MAX 留 8 条 → total 仍是 12，不是 8）。
    const existing = truncated.find(entry => entry.field === step.field);
    const total = existing && existing.total >= current.length ? existing.total : current.length;
    const entry = existing ?? { field: step.field, dropped: total, total };
    if (!existing) truncated.push(entry);
    entry.total = total;
    let lo = 0;
    let hi = current.length;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      entry.dropped = total - mid;
      base[step.field] = sorted.slice(0, mid);
      if (size() <= limit) lo = mid; else hi = mid - 1;
    }
    entry.dropped = total - lo;
    base[step.field] = sorted.slice(0, lo);
    if (lo === current.length && !existing) truncated.pop();   // 保守：一条都没丢就不报（extras 行保留）
  }

  if (size() <= limit) return build(true);

  // 无处可丢：所有数组都裁到 0 条仍超 → 最小骨架（字段在、内容空/null），绝不抛错。
  const previous = base;
  base = skeleton(previous);
  for (const [field, value] of Object.entries(previous)) {
    if (!Array.isArray(value) || value.length === 0) continue;
    if (truncated.some(e => e.field === field)) continue;   // 已经报过的不重复报
    truncated.push({ field, dropped: value.length, total: value.length });
  }

  let out = build(true);
  if (JSON.stringify(out).length <= limit) return out;
  // 极端：预算比「骨架 + 截断说明」的元信息地板还小。硬指标是「不超预算」：
  // 先丢 hint，再从后往前丢 truncated 条目（元信息地板以下无法两全，文档化）。
  out = build(false);
  if (JSON.stringify(out).length <= limit) return out;
  while (truncated.length > 1) {
    truncated.pop();
    out = build(false);
    if (JSON.stringify(out).length <= limit) return out;
  }
  return out;
}
