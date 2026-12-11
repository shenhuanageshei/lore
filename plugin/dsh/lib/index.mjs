// plugin/dsh/lib/index.mjs —— Cordis 插件入口：把 lore 的六个只读工具注册进 DSH，
// 并在宿主 webServer 上挂一个极小的看板端点（计划 §7.21 / t-55）。
//
// 依据：计划 §7.19.3（设计 B）+ §7.21（工作台看板）。插件契约（读真实插件源码确认）：
// 包导出 name / inject / apply(ctx, config)，工具注册为 ctx.tools.register(tool)，
// tool 是**手搓对象** { name, description, parameters, execute }。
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
// 看板端点（计划 §7.21）：
//   · inject 追加 'webServer'；注册**一个**前缀路由 /dsh-lore/repos（纯函数在 panel-route.mjs）；
//   · webServer 服务缺失 / register 抛错 → **一行 warn 跳过**，六个工具照常注册（不阻断装配）；
//   · disposer 交给 ctx.effect（宿主有该面时）并同时作为 apply 的返回值，重复 apply 幂等：
//     同一个 ctx 只注册一次（WeakMap 守卫），不会出现「两份路由 / 十二个工具」。
//
// apply 的 config 参数（本次确认评审 🔵 收口）：签名与插件契约一致（apply(ctx, config = {})），
//   但**本期不使用** config——它留给后续能力（例如 loreRoot 注入）；受支持字段集为空。
//   若调用方提供了未支持的字段：注册期**一行** console.warn 说明被忽略，绝不抛错、不阻断装配。
import { makeLoreTools } from './tools.mjs';
import { handleReposRoute, REPOS_ROUTE_PATH } from './panel-route.mjs';

export const name = 'dsh-lore';
export const inject = ['tools', 'webServer'];

// 本期受支持的 config 字段：一个都没有（config 参数只为契约与后续 loreRoot 注入预留）。
const SUPPORTED_CONFIG_KEYS = new Set();

// 重复 apply 守卫：同一个 ctx 只装配一次。值是 apply 的幂等 disposer。
// WeakMap 不阻碍 ctx 回收；不同 ctx（真机重载 / 测试各例）互不影响。
const APPLIED = new WeakMap();

// 返回 config 里本期不支持的字段名（只认普通对象的自有键；null / 数组 / 非对象都算「没提供」）。
function ignoredConfigKeys(config) {
  if (config == null || typeof config !== 'object' || Array.isArray(config)) return [];
  return Object.keys(config).filter((key) => !SUPPORTED_CONFIG_KEYS.has(key));
}

// 挂看板端点：返回 disposer（webServer.register 的返回值；不可用 / 抛错时为 null）。
// 服务缺失只 warn 一行——六个工具不依赖 webServer，绝不能被它拖下水。
function registerReposRoute(ctx) {
  const webServer = ctx?.webServer;
  if (!webServer || typeof webServer.register !== 'function') {
    console.warn(
      '[dsh-lore] webServer 服务不可用——看板端点 ' + REPOS_ROUTE_PATH
      + ' 未注册（六个 lore 只读工具照常）',
    );
    return null;
  }
  try {
    return webServer.register({
      kind: 'prefix',
      path: REPOS_ROUTE_PATH,
      handler: (req, res) => handleReposRoute(req, res),
    });
  } catch (e) {
    console.warn(
      '[dsh-lore] 看板端点 ' + REPOS_ROUTE_PATH + ' 注册失败（六个工具照常）：'
      + String(e?.message ?? e),
    );
    return null;
  }
}

// apply(ctx, config)：不读取也不写任何文件；工具执行时按宿主会话 cwd / 显式 repo 解析项目根。
export function apply(ctx, config = {}) {
  // 幂等：同一个 ctx 重复 apply 直接返回既有 disposer（不重复注册工具/路由）。
  if (ctx && typeof ctx === 'object' && APPLIED.has(ctx)) {
    return APPLIED.get(ctx);
  }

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

  const routeDispose = registerReposRoute(ctx);

  let disposed = false;
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    if (typeof routeDispose === 'function') {
      try { routeDispose(); } catch { /* 已经释放 */ }
    }
  };

  if (ctx && typeof ctx === 'object') APPLIED.set(ctx, dispose);

  // 宿主有 ctx.effect 就走它的清理链（与 thincoder / guizang 同形状）；
  // 没有（测试里的假 ctx）就由调用方消费返回的 disposer。
  if (typeof ctx?.effect === 'function') {
    try {
      ctx.effect(() => dispose);
    } catch (e) {
      console.warn('[dsh-lore] 注册清理器失败（不影响工具与看板端点）：' + String(e?.message ?? e));
    }
  }

  return dispose;
}
