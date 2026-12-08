// lib/hostadapter.js —— t-29 适配层：把只读工具 lore_graph 装到宿主的窄约定面上。
//
// 依据：计划 §7.10 + 接线指引 docs/superpowers/notes/2026-12-09-lore-graph-host-wiring.md。
//
// 硬约束（不许猜宿主内部 API）：
//   · 只对一条窄的鸭子类型约定面编程：host.tools.register({ name, description, inputSchema, handler })，
//     返回值可带 dispose / unregister；或宿主提供 host.tools.unregister(name) 作为兜底。
//     宿主插件源码在打包的 app.asar 里，本仓进程读不到——所以对不上就降级，绝不猜形状。
//   · 面缺失 / register 抛错 → **恰好一行 console.warn** + registered:false，绝不把装配拖垮（不抛错）。
//     两种原因在 reason 上分开（host-surface-missing / register-threw），便于宿主排查。
//   · 适配层自身零写盘：handler 只转调 buildGraphPayload（纯读）。只读承诺由写盘探针测试锁住。
//
// 本模块不注册任何全局副作用：装配、探测、失败降级都只在调用期发生。

import { join } from 'node:path';
import { buildGraphPayload } from './loregraph.js';

export const LORE_GRAPH_TOOL_NAME = 'lore_graph';

// 描述面 = 模型可见契约，必须与实现一致（文档卫生第 5 条）：语义、预算、降级、只读都在这里说清。
const DESCRIPTION =
  'lore_graph：本仓库的只读图查询（模块 / 层 / 依赖边 / 阅读路线 / 未解析引用）。'
  + '传 module 查单个模块的上游（谁用它）与下游（它用谁）；不传返回全图。'
  + '与 MCP 的 lore_map 同语义、同一份 .lore/map.json、同一个 6,000 字符输出预算：'
  + '超了先丢低价值字段、再按重要性截断条目，并在 truncated 里报被丢字段与被丢条数。'
  + '只读，不写任何文件：map.json 缺失返回 notice，数据源坏了返回 degradation（不抛错），'
  + '未知 module 报错。';

// module 是可选参数（required 不含它）。
const INPUT_SCHEMA = { type: 'object', properties: { module: { type: 'string' } } };

// 从注册返回值 / 宿主兜底面上取一个卸载动作；取不到就返回 null（卸载变成安全的空操作）。
//   ① 返回值带 dispose()        —— 设计首选的约定面
//   ② 返回值带 unregister()     —— §7.10 明确允许的另一种形态（按工具名卸载）
//   ③ 宿主提供 host.tools.unregister(name) —— §7.10 点名的兜底
function disposeOf(result, host, name) {
  if (result && typeof result.dispose === 'function') return () => result.dispose();
  if (result && typeof result.unregister === 'function') return () => result.unregister(name);
  const unregister = host && host.tools && host.tools.unregister;
  if (typeof unregister === 'function') return () => unregister.call(host.tools, name);
  return null;
}

// registerLoreGraph(host, { loreDir }) → { registered, reason?, dispose }
//   registered:true  → 宿主里出现 lore_graph；dispose 可能为 null（宿主不给卸载面）
//   registered:false → reason 为 'host-surface-missing' 或 'register-threw'，warn 恰好一行
export function registerLoreGraph(host, opts = {}) {
  const loreDir = opts && opts.loreDir ? opts.loreDir : join(process.cwd(), '.lore');
  const tools = host && host.tools ? host.tools : null;
  const register = tools && typeof tools.register === 'function' ? tools.register : null;

  if (!register) {
    // 面缺失不是错误：装配继续，只是没有这个工具。
    console.warn('[lore] lore_graph 未注册：宿主没有可调用的 tools.register——已跳过，装配继续（回滚：删掉装配那两行）。');
    return { registered: false, reason: 'host-surface-missing', dispose: null };
  }

  const spec = {
    name: LORE_GRAPH_TOOL_NAME,
    description: DESCRIPTION,
    inputSchema: INPUT_SCHEMA,
    handler: (args) => buildGraphPayload(loreDir, args ?? {}),
  };

  let result;
  try {
    // 绑到 tools 上调用：宿主若用 this 存工具表也不至于丢上下文。
    result = register.call(tools, spec);
  } catch (e) {
    const why = String((e && e.message) || e || 'unknown error');
    console.warn('[lore] lore_graph 注册失败（host.tools.register 抛错：' + why + '）——已跳过，装配继续。');
    return { registered: false, reason: 'register-threw', dispose: null };
  }

  return { registered: true, dispose: disposeOf(result, host, LORE_GRAPH_TOOL_NAME) };
}

// unregisterLoreGraph(handle) → boolean（本次是否真的调用了卸载动作）
//   幂等：先把 handle.dispose 置空再调，重复调用是安全的空操作；没有 dispose 时什么都不做。
//   卸载抛错同样不拖垮装配：一行 warn，返回 false。
export function unregisterLoreGraph(handle) {
  if (!handle || typeof handle !== 'object') return false;
  const dispose = handle.dispose;
  if (typeof dispose !== 'function') return false;
  handle.dispose = null;                       // 先置空：即便下面抛错，也不会被重复调用
  try {
    dispose();
    return true;
  } catch (e) {
    const why = String((e && e.message) || e || 'unknown error');
    console.warn('[lore] lore_graph 卸载失败（dispose 抛错：' + why + '）——工具可能仍在宿主工具表里。');
    return false;
  }
}
