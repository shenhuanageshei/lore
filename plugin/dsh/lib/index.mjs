// plugin/dsh/lib/index.mjs —— Cordis 插件入口：把 lore 的六个只读工具注册进 DSH。
//
// 依据：计划 §7.19.3（设计 B）。插件契约（读真实插件源码确认）：包导出 name / inject / apply(ctx, config)，
// 工具注册为 ctx.tools.register(tool)，tool 是**手搓对象** { name, description, parameters, execute }。
// **刻意不 import @deepseek-ai/dsh-tools**：junction 安装会被 realpath 化，包内相对引用会
// ERR_MODULE_NOT_FOUND（真实插件同款取舍）。
//
// ★ 模块解析前置条件（写死）：插件必须从 lore 仓库**以 link: 方式安装**
//   （~/.dsh/profiles/<profile>/node_modules/@dsh-external/dsh-lore → <lore>/plugin/dsh，
//   Node 会 realpath 回真实目录），下面的相对 import 才成立：
//     lib/tools.mjs → ../../../lib/payloads.js、../../../lib/loregraph.js
//   若将来发包到 npm 单独分发，需把 lore 的 lib/ 一并打包或改为显式 loreRoot 配置——本期不做。
//
// 注册失败面（计划 §7.19.3）：
//   · ctx.tools?.register 不是函数 → **恰一行** console.warn 后返回，不抛错、不阻断宿主装配；
//   · 单个工具注册抛错 → 捕获 + 一行 warn，其余工具继续注册（一个坏名字不许带走另外五个）。
//
// apply 的 config 参数（本次确认评审 🔵 收口）：签名与插件契约一致（apply(ctx, config = {})），
//   但**本期不使用** config——它留给后续能力（例如 loreRoot 注入）；受支持字段集为空。
//   若调用方提供了未支持的字段：注册期**一行** console.warn 说明被忽略，绝不抛错、不阻断装配。
import { makeLoreTools } from './tools.mjs';

export const name = 'dsh-lore';
export const inject = ['tools'];

// 本期受支持的 config 字段：一个都没有（config 参数只为契约与后续 loreRoot 注入预留）。
const SUPPORTED_CONFIG_KEYS = new Set();

// 返回 config 里本期不支持的字段名（只认普通对象的自有键；null / 数组 / 非对象都算「没提供」）。
function ignoredConfigKeys(config) {
  if (config == null || typeof config !== 'object' || Array.isArray(config)) return [];
  return Object.keys(config).filter((key) => !SUPPORTED_CONFIG_KEYS.has(key));
}

// apply(ctx, config)：不读取也不写任何文件；工具执行时按宿主会话 cwd / 显式 repo 解析项目根。
export function apply(ctx, config = {}) {
  const ignored = ignoredConfigKeys(config);
  if (ignored.length > 0) {
    console.warn(
      '[dsh-lore] config 字段本期不支持，已忽略：' + ignored.join(', ')
      + '（config 预留给 loreRoot 注入等后续能力）',
    );
  }

  const register = ctx?.tools?.register;
  if (typeof register !== 'function') {
    console.warn('[dsh-lore] 宿主工具面缺失（ctx.tools.register 不是函数）：六个 lore 只读工具未注册');
    return;
  }
  const tools = makeLoreTools({});
  for (const tool of tools) {
    try {
      register.call(ctx.tools, tool);
    } catch (e) {
      console.warn('[dsh-lore] 注册工具 ' + tool.name + ' 失败（其余工具继续注册）：' + String(e?.message ?? e));
    }
  }
}
