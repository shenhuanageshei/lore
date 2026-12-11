// plugin/dsh/lib/index.mjs —— Cordis 插件入口：把 lore 的八个只读工具注册进 DSH，
// 并在宿主 webServer 上挂三个极小的看板端点（计划 §7.21 / t-55 · §7.25 / t-63 · §7.27 / t-66）。
//
// 依据：计划 §7.19.3（设计 B）+ §7.21（工作台看板）。插件契约（读真实插件源码确认）：
// 包导出 name / inject / apply(ctx, config)，工具注册为 ctx.tools.register(tool)，
// tool 是**手搓对象** { name, description, parameters, output, execute }——output 是宿主 hard requirement
// （缺 output.render 会被 ToolsService.register 直接 TypeError 拒掉，见 tools.mjs 文件头）。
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
//     端点一起带走，与下面「八个工具与其余端点都不受牵连」自相矛盾）；其余流程照常走完，
//     APPLIED 条目照常写——同一 ctx 重复 apply 只告警一次；
//   · 单个工具注册抛错 → 捕获 + 一行 warn，其余工具继续注册（一个坏名字不许带走另外五个）。
//   · **两条装配线互相独立**：tools 缺失只缺八个工具、webServer 缺失只缺三个端点；各自缺服务时
//     各自打自己的一行 warn，互不阻断、互不吞。
//
// 看板端点（计划 §7.21 + §7.25 + §7.27）：
//   · inject 追加 'webServer'；注册**三个**路由（纯函数在 panel-route.mjs）：
//       GET  /dsh-lore/repos     —— 前缀路由，列已登记仓与运行状态；
//       POST /dsh-lore/start     —— 精确路由，面板自动启动该仓 wiki（只允许注册表内的仓）；
//       GET  /dsh-lore/selfcheck —— 前缀路由，装配自检（计划 §7.27 / t-66：apply 次数、
//                                  逐工具注册结果与异常原文、工具服务面形状、已注册路由、warn 环缓冲）；
//   · webServer 服务缺失 → **一行 warn 跳过**；单个路由注册抛错 → 该路由一行 warn，其余端点照常——
//     八个工具与其余端点都不受牵连（不阻断装配）；
//   · disposer 交给 ctx.effect（宿主有该面时）并同时作为 apply 的返回值，重复 apply 幂等：
//     同一个 ctx 只注册一次（WeakMap 守卫），不会出现「两份路由 / 十六个工具」。
//   · 释放（disposer 被调用）时摘掉 WeakMap 条目：热重载后在同一 ctx 上重新 apply 会**重新**注册
//     工具与路由；未释放时仍幂等（既有行为不变）。
//
// apply 的 config 参数（本次确认评审 🔵 收口）：签名与插件契约一致（apply(ctx, config = {})），
//   但**本期不使用** config——受支持字段集为空。**loreRoot 本期明确不启用**（计划 §7.23.1）：
//   工作区根只认宿主会话 cwd 或显式 repo 参数（自动发现仓库登记为台账 t-60，不在本期）。
//   若调用方提供了未支持的字段：注册期逐字段 warn（console.warn + 自检环缓冲）说明被忽略（loreRoot 用 §7.23.1 的
//   唯一文案），绝不抛错、不阻断装配。
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeLoreTools, LORE_ROOT_IGNORED_WARNING } from './tools.mjs';
import {
  handleReposRoute, handleStartRoute, handleSelfcheckRoute,
  REPOS_ROUTE_PATH, START_ROUTE_PATH, SELFCHECK_ROUTE_PATH, SELFCHECK_WARN_LIMIT,
} from './panel-route.mjs';

// ★ 自报名必须与 plugin/dsh/cordis.patch.yml 的 id 一致（计划 §7.28 / t-67），否则宿主按 id
// 聚合工具时查不到本插件（真机现象：面板与 /dsh-lore/* 路由都在，工具零个）。patch id 是 `lore`；
// 防漂移测试在 test/register.test.mjs（改回 'dsh-lore' 即红）。
export const name = 'lore';
export const inject = ['tools', 'webServer'];

// 本期受支持的 config 字段：一个都没有（config 参数只为契约预留；loreRoot 本期不启用，见 §7.23.1）。
const SUPPORTED_CONFIG_KEYS = new Set();

// —— 装配自检状态（计划 §7.27 / t-66）——
// 端点只**读**这份状态（不现场采集）：看到的就是「本进程最近一次 apply 的结果」。
// 为什么需要它：真机上「新会话没有 lore_* 工具」但面板与 /dsh-lore/repos 都好使，而逐工具的
// try/catch 把异常吞成一行 console.warn、宿主日志又读不到——没有这层取证就只能猜。
const PLUGIN_ENTRY = fileURLToPath(import.meta.url);
const PLUGIN_DIR = dirname(dirname(PLUGIN_ENTRY));   // plugin/dsh（index.mjs 在 lib/ 下）

// 包名 / 版本 / 入口绝对路径：只读本包自己的 package.json（零写盘）。读不到 → name/version 为 null
// （诚实空值），entry 恒可用（它就是本文件），绝不编造版本号。
function readPluginInfo() {
  try {
    const pkg = JSON.parse(readFileSync(join(PLUGIN_DIR, 'package.json'), 'utf8'));
    return {
      name: typeof pkg?.name === 'string' ? pkg.name : null,
      version: typeof pkg?.version === 'string' ? pkg.version : null,
      entry: PLUGIN_ENTRY,
    };
  } catch {
    return { name: null, version: null, entry: PLUGIN_ENTRY };
  }
}

const PLUGIN_INFO = readPluginInfo();

// 本插件装配期的 warn 环形缓冲（最近 SELFCHECK_WARN_LIMIT 条，最新的在后）。
// 覆盖范围写死：**本入口模块发出的**所有装配期 warn（工具面缺失 / 单工具注册失败 / 单路由注册失败 /
// config 被忽略 / 清理器注册失败 / 启动端点异常）。tools.mjs 的**运行期执行失败** warn 仍只走 console
// ——那一层不属于装配诊断（它发生在每次工具调用，会把注册期的证据挤出缓冲）。
const WARN_RING = [];

const SELFCHECK = {
  appliedAt: null,
  applyCount: 0,
  tools: [],
  toolsService: { present: false, registerType: 'undefined' },
  routes: [],
  plugin: PLUGIN_INFO,
  warnings: WARN_RING,
};

// 既照常打 console（宿主日志 / 测试 captureWarn 都照旧），也进环形缓冲。
function warn(message) {
  const line = String(message);
  WARN_RING.push(line);
  if (WARN_RING.length > SELFCHECK_WARN_LIMIT) WARN_RING.splice(0, WARN_RING.length - SELFCHECK_WARN_LIMIT);
  console.warn(line);
}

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
// tools 面缺失时它照常注册三个端点（t-63：端点注册独立于 tools）。
//
// 三个端点（计划 §7.21 + §7.25 + §7.27）：
//   · GET  /dsh-lore/repos     —— 已登记仓与运行状态（prefix：容忍 query string 与子路径 404）；
//   · POST /dsh-lore/start     —— 面板自动启动该仓 wiki（exact：只认这一个路径）；
//   · GET  /dsh-lore/selfcheck —— 装配自检（prefix：只读 SELFCHECK 状态，纯函数形状）。
function registerPanelRoutes(ctx) {
  const webServer = ctx?.webServer;
  if (!webServer || typeof webServer.register !== 'function') {
    warn(
      '[dsh-lore] webServer 服务不可用——看板端点 ' + REPOS_ROUTE_PATH + ' / ' + START_ROUTE_PATH
      + ' / ' + SELFCHECK_ROUTE_PATH + ' 未注册（八个 lore 只读工具照常）',
    );
    return [];
  }
  const disposers = [];
  const register = (options, label) => {
    try {
      const dispose = webServer.register(options);
      if (typeof dispose === 'function') disposers.push(dispose);
      // 自检口径（计划 §7.27）：只记**注册成功**的路径；抛错的那条不算已注册。
      SELFCHECK.routes.push(options.path);
    } catch (e) {
      warn(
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
        warn('[dsh-lore] 启动端点异常（已忽略）：' + String(e?.message ?? e));
      });
    },
  }, START_ROUTE_PATH);
  // 自检端点（计划 §7.27 / t-66）：只读 SELFCHECK，不现场采集；GET 语义与 /dsh-lore/repos 一致。
  register({
    kind: 'prefix',
    path: SELFCHECK_ROUTE_PATH,
    handler: (req, res) => handleSelfcheckRoute(req, res, { state: SELFCHECK }),
  }, SELFCHECK_ROUTE_PATH);
  return disposers;
}

// apply(ctx, config)：不读取也不写任何文件；工具执行时按宿主会话 cwd / 显式 repo 解析项目根。
export function apply(ctx, config = {}) {
  // 自检（计划 §7.27）：**每次** apply 调用都记账——含幂等命中。本端点要回答的第一个问题就是
  // 「apply 到底跑过没有、跑了几次」，所以计数放在守卫之前；下面真正装配时才重置其余采集项。
  SELFCHECK.applyCount += 1;
  SELFCHECK.appliedAt = new Date().toISOString();

  // 幂等：同一个 ctx 重复 apply 直接返回既有 disposer（不重复注册工具/路由）。
  // **这条守卫现在也覆盖「什么都没注册成」的路径**（t-63）：工具面 / webServer 缺失时也会写到
  // APPLIED（见函数尾部），所以「同一 ctx 只告警一次」的旧语义在缺服务时同样成立。
  if (ctx && typeof ctx === 'object' && APPLIED.has(ctx)) {
    return APPLIED.get(ctx);
  }

  // 新一轮真实装配：清掉上一轮的采集结果（applyCount / appliedAt 保持累计语义）。
  SELFCHECK.tools = [];
  SELFCHECK.toolsService = { present: false, registerType: 'undefined' };
  SELFCHECK.routes = [];

  const ignored = ignoredConfigKeys(config);
  if (ignored.length > 0) {
    // loreRoot 走**唯一文案**（与 makeLoreTools 的形参告警同一份，计划 §7.23.1）：本期明确不启用。
    // 其余未支持字段仍按既有整句报告——每条被忽略的字段都可见，不静默吞。
    if (ignored.includes('loreRoot')) {
      warn('[dsh-lore] ' + LORE_ROOT_IGNORED_WARNING);
    }
    const others = ignored.filter((key) => key !== 'loreRoot');
    if (others.length > 0) {
      warn('[dsh-lore] config 字段本期不支持，已忽略：' + others.join(', ') + '（受支持字段集为空）');
    }
  }

  // 工具面与看板端点是**两条独立的装配线**（t-63 收口）：工具面缺失只缺八个工具——这里**不再早退**，
  // 免得把三个看板端点一起带走（旧实现 return 掉，端点静默消失，与文件头「不受牵连」矛盾）。
  const register = ctx?.tools?.register;
  // 工具服务面形状（自检字段）：present = ctx.tools 这个服务对象**存在**（不管形状对不对），
  // registerType = typeof ctx.tools.register。两者分开才能区分「宿主没给工具面」与「给了但形状不对」。
  SELFCHECK.toolsService = {
    present: Boolean(ctx && typeof ctx === 'object' && ctx.tools != null),
    registerType: typeof register,
  };
  if (typeof register !== 'function') {
    warn('[dsh-lore] 宿主工具面缺失（ctx.tools.register 不是函数）：八个 lore 只读工具未注册');
  } else {
    const tools = makeLoreTools({});
    for (const tool of tools) {
      try {
        register.call(ctx.tools, tool);
        SELFCHECK.tools.push({ name: tool.name, ok: true, error: null });
      } catch (e) {
        // 异常**原文**必须留下（计划 §7.27：不要只 console.warn 后丢弃）——宿主日志读不到，
        // 自检端点就是唯一的取证口。
        const error = String(e?.message ?? e);
        SELFCHECK.tools.push({ name: tool.name, ok: false, error });
        warn('[dsh-lore] 注册工具 ' + tool.name + ' 失败（其余工具继续注册）：' + error);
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
      warn('[dsh-lore] 注册清理器失败（不影响工具与看板端点）：' + String(e?.message ?? e));
    }
  }

  return dispose;
}
