// lib/testmap.js —— t-33 测试 ↔ 代码边：三档判定（纯函数、零 IO）。
//
// 输入 = lib/map.js 生成的 map（modules[] / tests[]），输出 = 可直接打印或 JSON 化的三档结果。
// 设计口径（计划 §7.6；方向口径钉死按规格 §6.1）：
//   upstream(x)   = 谁依赖 x（入边）；downstream(x) = x 依赖谁（出边）。本文件一律按此，不按口语读。
//
// 三档（同一测试**只出现在最高那一档**：直接 > 间接 > 启发式，跨档去重）：
//   直接   ：tests[].imports 含该模块——测试文件静态 import 了它（精确）；
//   间接   ：测试 import 了模块 M，且 M 依赖目标模块（⇔ M ∈ 目标的 upstream 闭包，深度 ≤ indirectDepth）
//            ——精确（基于地图的边），绝不冒充直接；
//   启发式 ：tests[].spawns 的入口 E 的下游闭包含该模块（含 E 自身：moduleId === E 也算）——
//            「可能相关」，输出层必须显式标注，不得暗示确定性。
//
// 已知局限（notes 里必须明说，验收 2c）：spawns 只来自 spawn 系列调用的**字符串字面量**；
// path.join(...) / 模板字符串拼出来的入口不计入——宁可漏、不可误判。
//
// 本模块不做任何 I/O：读 map、打印都由调用方负责（lib/cli.js）。
import { closureOf } from './impact.js';

export const DEFAULT_INDIRECT_DEPTH = 3;
// 局限句与「空档明说」句是**输出契约**的一部分（计划 §7.6 验收 2c）：两处都从这里取，
// 不在 CLI 里另写一份文案——否则两处措辞迟早漂移，用户会把「没查」读成「没有」。
export const HEURISTIC_LIMITATION_NOTE = '动态拼接的路径（path.join / 模板字符串）不计入启发式';
export const HEURISTIC_EMPTY_NOTE = '本仓暂无字面量入口的子进程测试命中';

function cmpStr(a, b) { return a < b ? -1 : a > b ? 1 : 0; }
function asArray(value) { return Array.isArray(value) ? value : []; }
function stringIds(value) { return asArray(value).filter(v => typeof v === 'string' && v); }

function positiveInt(value, fallback, name) {
  if (value === undefined || value === null) return fallback;
  // 非法值明确报错，不静默回落成默认值（回落 = 用户以为深度生效了，其实没有）。
  if (!Number.isInteger(value) || value < 1) throw new Error(name + ' must be a positive integer');
  return value;
}

// testsOf(map, moduleId, { indirectDepth = 3 }) →
//   { module, found, direct, indirect, heuristic, counts: { direct, indirect, heuristic }, notes }
// 每一档都是按测试文件 id 升序的稳定数组（输出层「按文件名稳定升序」直接用它，不另排）；
// counts 是全量条数（截断是输出层的事，纯函数不截断）。
// 模块不在 map 里：found:false + 三档空 + notes 明确说是「没有这个模块」而不是「没有测试」。
export function testsOf(map, moduleId, options = {}) {
  const indirectDepth = positiveInt(options.indirectDepth, DEFAULT_INDIRECT_DEPTH, 'testsOf: indirectDepth');
  const moduleKey = String(moduleId);
  const modules = asArray(map && map.modules).filter(m => m && typeof m.id === 'string' && m.id);
  const found = modules.some(m => m.id === moduleKey);
  const tests = asArray(map && map.tests).filter(t => t && typeof t.id === 'string' && t.id);
  const notes = [HEURISTIC_LIMITATION_NOTE];

  if (!found) {
    notes.push('没有这个模块：' + moduleKey + '（这不是「没有相关测试」）');
    return {
      module: moduleKey,
      found: false,
      direct: [],
      indirect: [],
      heuristic: [],
      counts: { direct: 0, indirect: 0, heuristic: 0 },
      notes,
    };
  }

  // 间接档：目标的上游闭包（深度 ≤ indirectDepth）= 会被目标影响的模块集合。
  // M 在这个集合里 ⇔ 目标在 M 的 downstream 闭包内 ⇔ M 依赖目标（两种说法等价，计划 §7.6）。
  const upstreamSet = new Set(closureOf(map, moduleKey, { direction: 'upstream', depth: indirectDepth }));

  const directSet = new Set();
  const indirectSet = new Set();
  for (const test of tests) {
    const imports = stringIds(test.imports);
    if (imports.includes(moduleKey)) { directSet.add(test.id); continue; }
    if (imports.some(dep => upstreamSet.has(dep))) indirectSet.add(test.id);
  }

  // 启发式档：只对前两档没判定的测试做（跨档去重 = 同一测试只出现在最高那一档）。
  // 下游闭包按入口缓存一次（同一入口可能在多个测试里出现）；完整闭包（不限深度）——
  // 「该模块在 E 的依赖闭包内」是传递闭包语义，截断会把真实命中漏成「无关」。
  const downstreamCache = new Map();
  const downstreamOf = entry => {
    if (!downstreamCache.has(entry)) {
      downstreamCache.set(entry, new Set(closureOf(map, entry, { direction: 'downstream' })));
    }
    return downstreamCache.get(entry);
  };
  const heuristicSet = new Set();
  const heuristicNotes = [];
  for (const test of tests) {
    if (directSet.has(test.id) || indirectSet.has(test.id)) continue;
    // 含 E 自身：moduleId === E 时同样计入（计划 §7.6 明确要求，别让「入口就是目标」漏档）。
    const entry = stringIds(test.spawns).find(spawn => spawn === moduleKey || downstreamOf(spawn).has(moduleKey));
    if (entry === undefined) continue;
    heuristicSet.add(test.id);
    heuristicNotes.push('启发式：' + test.id + ' 起子进程跑 ' + entry + '，不保证实际触达');
  }

  if (!Array.isArray(map && map.tests)) {
    // 旧地图没有 tests 字段：不能把「不知道」冒充成「没有测试」（与缓存缺字段按 miss 重算同一纪律）。
    // 这里**只**推「旧地图」这一条：「启发式档为空」是断言「查过、没有」，对不知道的地图不成立——
    // 两条一起打印会自相矛盾（先说不代表没有，紧接着说本仓暂无命中）。
    notes.push('map.json 没有 tests 字段（地图是旧版本）——跑 lore map 重新生成；本结果不代表「没有相关测试」');
  } else if (heuristicSet.size === 0) {
    notes.push(HEURISTIC_EMPTY_NOTE);
  } else {
    notes.push(...heuristicNotes);
  }

  const direct = [...directSet].sort(cmpStr);
  const indirect = [...indirectSet].sort(cmpStr);
  const heuristic = [...heuristicSet].sort(cmpStr);
  return {
    module: moduleKey,
    found: true,
    direct,
    indirect,
    heuristic,
    counts: { direct: direct.length, indirect: indirect.length, heuristic: heuristic.length },
    notes,
  };
}
