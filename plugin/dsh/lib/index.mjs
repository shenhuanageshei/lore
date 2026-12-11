// plugin/dsh/lib/index.mjs —— Cordis 插件入口：把 lore 的八个只读工具注册进 DSH，
// 并在宿主 webServer 上挂两个极小的看板端点（计划 §7.21 / t-55 · §7.25 / t-63）。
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
// 注册失败面（计划 §7.19.3 + t-63 收口）：
//   · ctx.tools?.register 不是函数 → **恰一行** console.warn，**不早退**（t-63 修掉的真 bug：早退会把看板
//     两个端点一起带走，与下面「八个工具与另一个端点都不受牵连」自相矛盾）；其余流程照常走完，
//     APPLIED 条目照常写——同一 ctx 重复 apply 只告警一次；
//   · 单个工具注册抛错 → 捕获 + 一行 warn，其余工具继续注册（一个坏名字不许带走另外五个）。
//   · **两条装配线互相独立**：tools 缺失只缺八个工具、webServer 缺失只缺两个端点；各自缺服务时
//     各自打自己的一行 warn，互不阻断、互不吞。
//
// 看板端点（计划 §7.21 + §7.25）：
//   · inject 追加 'webServer'；注册**两个**路由（纯函数在 panel-route.mjs）：
//       GET  /dsh-lore/repos —— 前缀路由，列已登记仓与运行状态；
//       POST /dsh-lore/start —— 精确路由，面板自动启动该仓 wiki（只允许注册表内的仓）；
//   · webServer 服务缺失 → **一行 warn 跳过**；单个路由注册抛错 → 该路由一行 warn，另一个照常——
//     八个工具与另一个端点都不受牵连（不阻断装配）；
//   · disposer 交给 ctx.effect（宿主有该面时）并同时作为 apply 的返回值，重复 apply 幂等：
//     同一个 ctx 只注册一次（WeakMap 守卫），不会出现「两份路由 / 十六个工具」。
//   · 释放（disposer 被调用）时摘掉 WeakMap 条目：热重载后在同一 ctx 上重新 apply 会**重新**注册
//     工具与路由；未释放时仍幂等（既有行为不变）。
//
// apply 的 config 参数（本次确认评审 🔵 收口）：签名与插件契约一致（apply(ctx, config = {})），
//   但**本期不使用** config——受支持字段集为空。**loreRoot 本期明确不启用**（计划 §7.23.1）：
//   工作区根只认宿主会话 cwd 或显式 repo 参数（自动发现仓库登记为台账 t-60，不在本期）。
//   若调用方提供了未支持的字段：注册期逐字段 console.warn 说明被忽略（loreRoot 用 §7.23.1 的
//   唯一文案），绝不抛错、不阻断装配。
import { makeLoreTools, LORE_ROOT_IGNORED_WARNING } from './tools.mjs';
import { handleReposRoute, handleStartRoute, REPOS_ROUTE_PATH, START_ROUTE_PATH } from './panel-route.mjs';

export const name = 'dsh-lore';
export const inject = ['tools', 'webServer'];

// 本期受支持的 config 字段：一个都没有（config 参数只为契约预留；loreRoot 本期不启用，见 §7.23.1）。
const SUPPORTED_CONFIG_KEYS = new Set();

// 重复 apply 守卫：同一个 ctx 只装配一次（值是 apply 的幂等 disposer）；该 disposer 被调用后
// 条目即被摘掉，允许同一 ctx 重新装配（热重载）。WeakMap 不阻碍 ctx 回收；不同 ctx 互不影响。
const APPLIED = new WeakMap();

// 返回 config 里本期不支持的字段名（只认普通对象的自有键；null / 数组 / 非对象都算「没提供」）。
function ignoredConfigKeys(config) {
  if (config == null || typeof config !== 'object' || Array.isArray(config)) return [];
  return Object.keys(config).filter((key) => !SUPPORTED_CONFIG_KEYS.has(key));
}

// 挂看板端点：返回 disposer 数组（webServer.register 的返回值；不可用 / 抛错时为空数组）。
// 服务缺失只 warn 一行——八个工具不依赖 webServer，绝不能被它拖下水；反过来本函数**无条件被调用**，
// tools 面缺失时它照常注册两个端点（t-63：端点注册独立于 tools）。
//
// 两个端点（计划 §7.21 + §7.25）：
//   · GET  /dsh-lore/repos —— 已登记仓与运行状态（prefix：容忍 query string 与子路径 404）；
//   · POST /dsh-lore/start —— 面板自动启动该仓 wiki（exact：只认这一个路径）。
function registerPanelRoutes(ctx) {
  const webServer = ctx?.webServer;
  if (!webServer || typeof webServer.register !== 'function') {
    console.warn(
      '[dsh-lore] webServer 服务不可用——看板端点 ' + REPOS_ROUTE_PATH + ' / ' + START_ROUTE_PATH
      + ' 未注册（八个 lore 只读工具照常）',
    );
    return [];
  }
  const disposers = [];
  const register = (options, label) => {
    try {
      const dispose = webServer.register(options);
      if (typeof dispose === 'function') disposers.push(dispose);
    } catch (e) {
      console.warn(
        '[dsh-lore] 看板端点 ' + label + ' 注册失败（工具照常）：' + String(e?.message ?? e),
      );
    }
  };
  register({
    kind: 'prefix',
    path: REPOS_ROUTE_PATH,
    handler: (req, res) => handleReposRoute(req, res),
  }, REPOS_ROUTE_PATH);
  // 启动端点**永不用 5xx、永不抛**（失败以 200 + error 文本回报，面板据此显示「重试」）。
  register({
    kind: 'exact',
    path: START_ROUTE_PATH,
    handler: (req, res) => {
      // handleStartRoute 内部已兜底（失败一律 200 + error，永不 5xx）；这里再吞一层，
      // 免得一个未处理的 rejection 把宿主装配带下水。
      handleStartRoute(req, res).catch((e) => {
        console.warn('[dsh-lore] 启动端点异常（已忽略）：' + String(e?.message ?? e));
      });
    },
  }, START_ROUTE_PATH);
  return disposers;
}

// apply(ctx, config)：不读取也不写任何文件；工具执行时按宿主会话 cwd / 显式 repo 解析项目根。
export function apply(ctx, config = {}) {
  // 幂等：同一个 ctx 重复 apply 直接返回既有 disposer（不重复注册工具/路由）。
  // **这条守卫现在也覆盖「什么都没注册成」的路径**（t-63）：工具面 / webServer 缺失时也会写到
  // APPLIED（见函数尾部），所以「同一 ctx 只告警一次」的旧语义在缺服务时同样成立。
  if (ctx && typeof ctx === 'object' && APPLIED.has(ctx)) {
    return APPLIED.get(ctx);
  }

  const ignored = ignoredConfigKeys(config);
  if (ignored.length > 0) {
    // loreRoot 走**唯一文案**（与 makeLoreTools 的形参告警同一份，计划 §7.23.1）：本期明确不启用。
    // 其余未支持字段仍按既有整句报告——每条被忽略的字段都可见，不静默吞。
    if (ignored.includes('loreRoot')) {
      console.warn('[dsh-lore] ' + LORE_ROOT_IGNORED_WARNING);
    }
    const others = ignored.filter((key) => key !== 'loreRoot');
    if (others.length > 0) {
      console.warn('[dsh-lore] config 字段本期不支持，已忽略：' + others.join(', ') + '（受支持字段集为空）');
    }
  }

  // 工具面与看板端点是**两条独立的装配线**（t-63 收口）：工具面缺失只缺八个工具——这里**不再早退**，
  // 免得把两个看板端点一起带走（旧实现 return 掉，端点静默消失，与文件头「不受牵连」矛盾）。
  const register = ctx?.tools?.register;
  if (typeof register !== 'function') {
    console.warn('[dsh-lore] 宿主工具面缺失（ctx.tools.register 不是函数）：八个 lore 只读工具未注册');
  } else {
    const tools = makeLoreTools({});
    for (const tool of tools) {
      try {
        register.call(ctx.tools, tool);
      } catch (e) {
        console.warn('[dsh-lore] 注册工具 ' + tool.name + ' 失败（其余工具继续注册）：' + String(e?.message ?? e));
      }
    }
  }

  // **无条件**挂看板端点（不依赖 tools 面是否可用）；它自己缺 webServer 时只打自己那一行 warn。
  const routeDisposers = registerPanelRoutes(ctx);

  let disposed = false;
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    // 热重载：释放后必须把 APPLIED 条目摘掉，否则同一 ctx 上「释放后重新 apply」会拿到
    // 已释放的 disposer 直接返回，工具与路由都不重建（同一 ctx 只认**活着**的那一份装配）。
    // 用身份比较而不是无条件 delete：别的装配若已覆盖该条目，不得被这一份的释放误删。
    if (ctx && typeof ctx === 'object' && APPLIED.get(ctx) === dispose) APPLIED.delete(ctx);
    for (const disposeRoute of routeDisposers) {
      try { disposeRoute(); } catch { /* 已经释放 */ }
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
