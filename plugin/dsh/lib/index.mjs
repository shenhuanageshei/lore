// plugin/dsh/lib/index.mjs —— Cordis 插件入口：把 lore 的八个只读工具注册进 DSH，
// 并在宿主 webServer 上挂六个极小的看板端点（计划 §7.21 / t-55 · §7.25 / t-63 · §7.27 / t-66 ·
// §7.32 / t-72 · §7.36 / t-76 · §7.37 / t-77）。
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
//     lib/tools.mjs → ../../../lib/payloads.js、../../../lib/loregraph.js、../../../lib/repos.js
//     lib/panel-route.mjs → ../../../lib/config.js、../../../lib/migrate.js、../../../lib/repos.js
//   若将来发包到 npm 单独分发，需把 lore 的 lib/ 一并打包或改为显式 loreRoot 配置——本期不做。
//
// 注册失败面（计划 §7.19.3 + t-63 收口）：
//   · ctx.tools?.register 不是函数 → **恰一行** console.warn，**不早退**（t-63 修掉的真 bug：早退会把看板
//     端点一起带走，与下面「八个工具与其余端点都不受牵连」自相矛盾）；其余流程照常走完，
//     APPLIED 条目照常写——同一 ctx 重复 apply 只告警一次；
//   · 单个工具注册抛错 → 捕获 + 一行 warn，其余工具继续注册（一个坏名字不许带走另外五个）。
//   · **两条装配线互相独立**：tools 缺失只缺八个工具、webServer 缺失只缺五个端点；各自缺服务时
//     各自打自己的一行 warn，互不阻断、互不吞。
//
// 看板端点（计划 §7.21 + §7.25 + §7.27 + §7.32 + §7.36）：
//   · inject 追加 'webServer'；注册**六个**路由（纯函数在 panel-route.mjs）：
//       GET/POST /dsh-lore/repos[/add|/remove] —— 前缀路由，列已登记仓与运行状态；两个写端点是子路径
//                                  （t-72 / S2：加仓 = 只登记或跑 init；移除登记 = 只摘注册表、绝不删文件）；
//       POST /dsh-lore/start     —— 精确路由，面板自动启动该仓 wiki（只允许注册表内的仓）；
//       GET  /dsh-lore/selfcheck —— 前缀路由，装配自检（计划 §7.27 / t-66：apply 次数、
//                                  逐工具注册结果与异常原文、工具服务面形状、已注册路由、warn 环缓冲）；
//       *    /dsh-lore/sync/*    —— 前缀路由，写页控制（t-72 / S3：plan / rewrite / run / run/status；
//                                  write 必须 confirm:true，否则 400 且零 spawn）；
//       POST /dsh-lore/write     —— 精确路由，**写手桥**（t-76 / §7.36）：引擎的 dsh 写手把 prompt
//                                  POST 过来，插件用宿主的 llm 服务出文本。三闸：同源 + JSON + 共享令牌
//                                  （令牌只注入给插件自己启动的子进程），请求体 ≤ 256 KiB，永不 5xx 裸抛；
//       GET  /dsh-lore/llm/models —— 精确路由，**宿主模型清单**（t-77 / §7.37-4）：设置页 writer=dsh
//                                  的候选来源③。闸门与写手桥同一份（同源 + 同一共享令牌），只读
//                                  listProviders/listModels；**拿不到 llm 也照常挂载**（端点自己回
//                                  {ok:false, reason:'no-llm'}，不把运行期事实当装配期判据）；
//   · webServer 服务缺失 → **一行 warn 跳过**；单个路由注册抛错 → 该路由一行 warn，其余端点照常——
//     八个工具与其余端点都不受牵连（不阻断装配）；
//   · disposer 交给 ctx.effect（宿主有该面时）并同时作为 apply 的返回值，重复 apply 幂等：
//     同一个 ctx 只注册一次（WeakMap 守卫），不会出现「两份路由 / 十六个工具」。
//   · 释放（disposer 被调用）时摘掉 WeakMap 条目：热重载后在同一 ctx 上重新 apply 会**重新**注册
//     工具与路由；未释放时仍幂等（既有行为不变）。
//
// apply 的 config 参数（计划 §7.32-A 起支持 loreRoot）：
//   受支持字段集 = { loreRoot }。**loreRoot 已启用**（原 §7.23.1 的「本期不启用」告警已删除）：
//   工具寻仓的优先级（写死，与 tools.mjs 的 resolveLoreTarget 同源）：
//     ① 显式 repo 参数（绝对路径 / 相对宿主会话 cwd 的路径；非法或解析不出照旧报错，不静默换项目）
//     ② 宿主会话 cwd 自带的 .lore
//     ③ cwd 落在 ~/.lore/repos.json 已登记仓目录内（最长前缀匹配）
//     ④ 本字段 loreRoot：目录含 .lore 直接用；否则找该目录**一层**子目录的 .lore；值本身是 .lore 路径时直接用
//     ⑤ 全落空 → 错误文案列出已登记仓（最多 8 条含名字）并提示传 repo 或先 init。
//   若调用方提供其它未支持字段：注册期逐字段 warn（console.warn + 自检环缓冲）说明被忽略，
//   绝不抛错、不阻断装配；loreRoot 类型不是字符串时同样给**恰一行** warn（不静默吞）。
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeLoreTools } from './tools.mjs';
import {
  handleReposRoute, handleStartRoute, handleSelfcheckRoute, handleSyncRoute, handleWriteRoute,
  handleLlmModelsRoute,
  headerValue, REPOS_ROUTE_PATH, START_ROUTE_PATH, SELFCHECK_ROUTE_PATH, SYNC_ROUTE_PATH,
  WRITE_ROUTE_PATH, LLM_MODELS_ROUTE_PATH, SELFCHECK_WARN_LIMIT,
} from './panel-route.mjs';
// 写手桥的环境变量名与引擎（lib/backend.js）**同一份常量**：插件写、引擎读，字面量绝不各写一份。
import { WRITER_BRIDGE_ENV, WRITER_TOKEN_ENV } from '../../../lib/backend.js';

// ★ 自报名必须与 plugin/dsh/cordis.patch.yml 的 id 一致（计划 §7.28 / t-67），否则宿主按 id
// 聚合工具时查不到本插件（真机现象：面板与 /dsh-lore/* 路由都在，工具零个）。patch id 是 `lore`；
// 防漂移测试在 test/register.test.mjs（改回 'dsh-lore' 即红）。
export const name = 'lore';
export const inject = ['tools', 'webServer'];

// ——————————— 写手桥（计划 §7.36 / t-76）：共享令牌 + 宿主 llm 可用性 ———————————
//
// 为什么需要令牌：POST /dsh-lore/write 会用**宿主的模型服务**花钱出文本。它只该被插件自己启动的
// wiki 子进程调用——所以插件启动子进程时把 (URL, 令牌) 注入环境，请求必须带上同一个令牌。
// 令牌每个进程一份（模块级常量），绝不落盘、绝不进日志、绝不回给页面。
export const WRITER_TOKEN = randomBytes(24).toString('hex');

// 宿主的 llm 服务（与 dsh-pet 同款：ctx.get('llm')）。拿不到 / 形状不对（没有 stream）→ null：
// 「仅在 llm 可用时注入 env」的判据就是这个 null（计划 §7.36-3）。
export function hostLlm(ctx) {
  try {
    const service = typeof ctx?.get === 'function' ? ctx.get('llm') : null;
    return service && typeof service.stream === 'function' ? service : null;
  } catch { return null; }
}

// 由请求的 host 头拼出桥 URL：http://127.0.0.1:<宿主端口>/dsh-lore/write。
// 端口只能来自「这次请求打到了哪个端口」——不去猜、不读配置；拿不到就返回 null（不注入）。
// 永远拼回环地址：宿主哪怕被别的机器名访问，桥也只给本机子进程用。
export function bridgeUrlFromRequest(req) {
  const host = headerValue(req, 'host');
  if (typeof host !== 'string') return null;
  const match = /^(?:\[[^\]]+\]|[^:]+):(\d{1,5})$/.exec(host.trim());
  if (!match) return null;
  const port = Number(match[1]);
  if (!Number.isSafeInteger(port) || port <= 0 || port > 65535) return null;
  return 'http://127.0.0.1:' + port + WRITE_ROUTE_PATH;
}

// 要注入给子进程的桥环境。**仅当宿主 llm 可用**（拿不到就不注入 → 引擎回落 CLI，不假装可用）。
export function writerBridgeEnvFor(ctx, req) {
  if (!hostLlm(ctx)) return null;
  const url = bridgeUrlFromRequest(req);
  if (!url) return null;
  return { [WRITER_BRIDGE_ENV]: url, [WRITER_TOKEN_ENV]: WRITER_TOKEN };
}

// 本期受支持的 config 字段：loreRoot（工具寻仓第④档；优先级见文件头）。
const SUPPORTED_CONFIG_KEYS = new Set(['loreRoot']);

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
// tools 面缺失时它照常注册六个端点（t-63：端点注册独立于 tools）。
//
// 六个端点（计划 §7.21 + §7.25 + §7.27 + §7.32 + §7.36 + §7.37）：
//   · GET  /dsh-lore/repos      —— 已登记仓与运行状态（prefix：容忍 query string 与子路径 404）；
//   · POST /dsh-lore/start      —— 面板自动启动该仓 wiki（exact：只认这一个路径）；
//   · GET  /dsh-lore/selfcheck  —— 装配自检（prefix：只读 SELFCHECK 状态，纯函数形状）；
//   · POST /dsh-lore/sync/*     —— 写页控制（prefix：四个精确子路径由 handleSyncRoute 分派）；
//   · POST /dsh-lore/write      —— 写手桥（exact；端点内部已兜底，这里再吞一层）；
//   · GET  /dsh-lore/llm/models —— 宿主模型清单（exact；llm 不可用也照挂，端点自己回 no-llm）。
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
  // 写手桥环境（计划 §7.36 / t-76）：只在这个请求里算（端口来自请求的 host 头，llm 来自宿主服务）。
  const writerEnv = (request) => writerBridgeEnvFor(ctx, request);
  register({
    kind: 'prefix',
    path: REPOS_ROUTE_PATH,
    handler: (req, res) => handleReposRoute(req, res),
  }, REPOS_ROUTE_PATH);
  // 启动端点**永不用 5xx、永不抛**（失败以 200 + error 文本回报，面板据此显示「重试」）。
  // 起 wiki 时把写手桥环境注入子进程（只在宿主 llm 可用时注；拿不到就不注，引擎回落 CLI）。
  register({
    kind: 'exact',
    path: START_ROUTE_PATH,
    handler: (req, res) => {
      // handleStartRoute 内部已兜底（失败一律 200 + error，永不 5xx）；这里再吞一层，
      // 免得一个未处理的 rejection 把宿主装配带下水。
      handleStartRoute(req, res, { writerEnv }).catch((e) => {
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
  // 写页控制（t-72 / S3）：前缀路由下四个精确路径由 handleSyncRoute 分派。handler 内部已兜底
  // （永不 reject），这里再吞一层，免得一个未处理的 rejection 把宿主装配带下水。
  register({
    kind: 'prefix',
    path: SYNC_ROUTE_PATH,
    handler: (req, res) => {
      // 后台写手（POST /dsh-lore/sync/run write）是插件直接 spawn 的 sync.js，同样要拿到桥环境，
      // 否则它在本机会回落 CLI 并必然不可用（计划 §7.36 的目的就没了）。
      handleSyncRoute(req, res, { writerEnv }).catch((e) => {
        warn('[dsh-lore] 同步端点异常（已忽略）：' + String(e?.message ?? e));
      });
    },
  }, SYNC_ROUTE_PATH);
  // 写手桥（计划 §7.36 / t-76）：POST /dsh-lore/write。
  // 端点自己**永不 5xx 裸抛**（失败一律 200 + {ok:false, reason}）；这里再吞一层，防未处理 rejection。
  register({
    kind: 'exact',
    path: WRITE_ROUTE_PATH,
    handler: (req, res) => {
      handleWriteRoute(req, res, {
        token: WRITER_TOKEN,
        getLlm: () => hostLlm(ctx),
      }).catch((e) => {
        warn('[dsh-lore] 写手桥端点异常（已忽略）：' + String(e?.message ?? e));
      });
    },
  }, WRITE_ROUTE_PATH);
  // 宿主模型清单（t-77 / §7.37-4）：GET /dsh-lore/llm/models。
  // **挂载判据与 llm 在不在无关**：宿主没有 ctx.get、或 llm 服务形状不对时照常注册——端点内部自己回
  // {ok:false, reason:'no-llm'}。「有没有 provider 清单」是运行期事实，若拿它当装配期判据，设置页在
  // 宿主没给 llm 时连失败原因都拿不到（路由 404 而不是结构化失败），与 §7.37-4「拉不到就退回现有两源，
  // 不报错」的精神相反。
  // 令牌与写手桥**同一份**（WRITER_TOKEN）：两个端点都只服务插件自己启动的 wiki 子进程。
  // getLlm 直接问宿主：模型清单只需要 listProviders/listModels（比写手桥的 stream 窄），
  // 所以**不能**复用 hostLlm（它要求 stream，会把「能列模型但流式接口形状不同」误判成 no-llm）。
  register({
    kind: 'exact',
    path: LLM_MODELS_ROUTE_PATH,
    handler: (req, res) => {
      handleLlmModelsRoute(req, res, {
        token: WRITER_TOKEN,
        getLlm: () => ctx.get('llm'),
      }).catch((e) => {
        warn('[dsh-lore] 模型清单端点异常（已忽略）：' + String(e?.message ?? e));
      });
    },
  }, LLM_MODELS_ROUTE_PATH);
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
    // 未支持字段逐条报告——每条被忽略的字段都可见，不静默吞。
    warn('[dsh-lore] config 字段本期不支持，已忽略：' + ignored.join(', ') + '（受支持字段：loreRoot）');
  }
  // loreRoot 已启用（§7.32-A 第④档）。类型不对时给**恰一行**可诊断的 warn（不静默当没配置），
  // 空串 / null 视为「未配置」（与既有 config 口径一致）。
  let loreRoot = null;
  if (config && typeof config === 'object' && config.loreRoot != null && String(config.loreRoot).trim() !== '') {
    if (typeof config.loreRoot === 'string') loreRoot = config.loreRoot.trim();
    else warn('[dsh-lore] config.loreRoot 必须是字符串目录路径，已忽略（收到类型：' + typeof config.loreRoot + '）');
  }

  // 工具面与看板端点是**两条独立的装配线**（t-63 收口）：工具面缺失只缺八个工具——这里**不再早退**，
  // 免得把六个看板端点一起带走（旧实现 return 掉，端点静默消失，与文件头「不受牵连」矛盾）。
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
    const tools = makeLoreTools({ loreRoot });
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
