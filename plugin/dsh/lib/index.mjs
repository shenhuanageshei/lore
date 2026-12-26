// plugin/dsh/lib/index.mjs —— Cordis 插件入口：把 lore 的八个只读工具注册进 DSH，
// 并在宿主 webServer 上挂十一个极小的看板端点（原六个 + 生成流水线五个；计划 §7.21 / t-55 · §7.25 / t-63 · §7.27 / t-66 ·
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
//   · **两条装配线互相独立**：tools 缺失只缺八个工具、webServer 缺失只缺十一个看板端点；各自缺服务时
//     各自打自己的一行 warn，互不阻断、互不吞。
//
// 看板端点（计划 §7.21 + §7.25 + §7.27 + §7.32 + §7.36 + 生成流水线设计 §2.5）：
//   · inject 追加 'webServer'；注册**十一个**路由（原六个 + 生成流水线五个；纯函数在 panel-route.mjs）：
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
//       GET  /dsh-lore/pipeline       —— 精确路由，流水线状态代理（设计 §2.5）；
//       POST /dsh-lore/pipeline/step  —— 精确路由，代理执行流水线步骤；
//       POST /dsh-lore/pipeline/skip  —— 精确路由，代理跳过步骤；
//       POST /dsh-lore/pipeline/stop  —— 精确路由，代理请求停止；
//       GET/PUT /dsh-lore/pipeline/schedule —— 精确路由，代理读写生成时段配置；
//   · webServer 服务缺失 → **一行 warn 跳过**；单个路由注册抛错 → 该路由一行 warn，其余端点照常——
//     八个工具与其余端点都不受牵连（不阻断装配）；
//   · disposer 交给 ctx.effect（宿主有该面时）并同时作为 apply 的返回值，重复 apply 幂等：
//     同一个 ctx 只注册一次（WeakMap 守卫），不会出现「两份路由 / 十六个工具」。
//   · 释放（disposer 被调用）时摘掉 WeakMap 条目：热重载后在同一 ctx 上重新 apply 会**重新**注册
//     工具与路由；未释放时仍幂等（既有行为不变）。
//   · **桥端口 + 令牌记忆**（计划 §7.43 / t-84、§7.43 补丁 / t-85）：apply 末尾调一次
//     scheduleBridgeReconcile（内部 = 一次 bridgeReconcileTick，带 ≤10 秒的有界就绪等待）—— 按
//     servers.json 的 bridgePort / bridgeTokenHash 记录对账「注入端口 vs 当前宿主端口」**且**
//     「注入令牌指纹 vs 本进程令牌指纹」（端口相同但令牌已轮换 = 必须重启的 stale，否则旧子进程拿着
//     旧令牌问桥只会被拒），只在桥可用（宿主有 llm）且端口可知时动手，每个进程生命周期只跑一次
//     （对账失败不重试）；跳过/失败的原因进 warn 环缓冲，重启记录进自检的 bridgeRestarts（每条带
//     reason: 'port'|'token'|'both'）。GET /dsh-lore/repos 的每仓 bridge{port,stale} 也由同一份读数支撑，
//     且 **t-86** 起 stale 与对账同一判据（端口 **或** 令牌指纹任一不符即为 true，记录字段缺失也算），
//     不再只看端口——只修对账不修这个读数，UI 会在令牌轮换后读到假绿 stale:false。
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
import { registerLoreCommands, registerLorePromptSection } from './commands.mjs';
import {
  handleReposRoute, handleStartRoute, handleSelfcheckRoute, handleSyncRoute, handleWriteRoute,
  handleLlmModelsRoute, handlePipelineRoute, bridgeTokenHashOf, hostPortOf, reconcileBridgePorts,
  headerValue, REPOS_ROUTE_PATH, START_ROUTE_PATH, SELFCHECK_ROUTE_PATH, SYNC_ROUTE_PATH,
  WRITE_ROUTE_PATH, LLM_MODELS_ROUTE_PATH, SELFCHECK_WARN_LIMIT,
  PIPELINE_ROUTE_PATH, PIPELINE_STEP_ROUTE_PATH, PIPELINE_SKIP_ROUTE_PATH,
  PIPELINE_STOP_ROUTE_PATH, PIPELINE_SCHEDULE_ROUTE_PATH,
} from './panel-route.mjs';
// 写手桥的环境变量名与引擎（lib/backend.js）**同一份常量**：插件写、引擎读，字面量绝不各写一份。
import { WRITER_BRIDGE_ENV, WRITER_TOKEN_ENV } from '../../../lib/backend.js';

// ★ 自报名必须与 plugin/dsh/cordis.patch.yml 的 id 一致（计划 §7.28 / t-67），否则宿主按 id
// 聚合工具时查不到本插件（真机现象：面板与 /dsh-lore/* 路由都在，工具零个）。patch id 是 `lore`；
// 防漂移测试在 test/register.test.mjs（改回 'dsh-lore' 即红）。
export const name = 'lore';
export const inject = ['tools', 'webServer'];

// 路由 auth 口径（DSH 0.3.0-rc.1 起，host-webserver 的 authPolicy 默认 'required'，
// 未声明的路由一律 401 'unauthorized'——升级后写手桥与面板整体失效的真因）。
// 为什么可以 anonymous：宿主 connection 的 `webserver/authorize` 瀑布对 anonymous **仍做**
// Host/Origin 可信栅栏（DNS rebinding / 跨站请求照旧被拒）；且 /dsh-lore/write 与
// /dsh-lore/llm/models 另有自己的 `x-lore-writer-token` 闸。不是裸奔。
export const PANEL_ROUTE_AUTH = 'anonymous';

// ——————————— 写手桥（计划 §7.36 / t-76）：共享令牌 + 宿主 llm 可用性 ———————————
//
// 为什么需要令牌：POST /dsh-lore/write 会用**宿主的模型服务**花钱出文本。它只该被插件自己启动的
// wiki 子进程调用——所以插件启动子进程时把 (URL, 令牌) 注入环境，请求必须带上同一个令牌。
// 令牌每个进程一份（模块级常量），绝不落盘、绝不进日志、绝不回给页面。
export const WRITER_TOKEN = randomBytes(24).toString('hex');

// 本进程令牌的**指纹**（§7.43 补丁 t-85 的 sha256 前 12 位；t-86 起也喂给 GET /dsh-lore/repos 的
// stale 判据）。与 servers.json 里记的 bridgeTokenHash 同一口径；它**不是**令牌本身，明文令牌只在
// 注入给插件的 wiki 子进程时出现在 env 里。
const WRITER_TOKEN_HASH = bridgeTokenHashOf(WRITER_TOKEN);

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

// 每仓的桥读数（计划 §7.43 / S3 + 补丁 t-85 / t-86）：交给 GET /dsh-lore/repos 的 bridge 选项。
//   available = 宿主 llm 可用（桥能写页）；
//   hostPort  = 当前宿主端口（WebServer 服务的 listening port；拿不到 → null，**绝不猜**）；
//   tokenHash = 本进程令牌的**指纹**（不是令牌本身）——t-86 起 stale 判据同时看它：同端口轮换令牌时
//               旧子进程的 env 里是旧令牌，桥会被 401 拒掉；只看端口会把这种坏桥读成 stale:false。
export function bridgeReadingOf(ctx) {
  return {
    available: Boolean(hostLlm(ctx)),
    hostPort: hostPortOf(ctx),
    tokenHash: WRITER_TOKEN_HASH,
  };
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
  // 桥端口记忆（计划 §7.43 / S3）：**本进程**做过的重启记录；只报事实，没做过就是空数组。
  // 由 bridgeReconcileTick 在对账完成后 push；apply 重装配时**不清空**（这是进程级事实，不是本轮读数）。
  bridgeRestarts: [],
};

// 既照常打 console（宿主日志 / 测试 captureWarn 都照旧），也进环形缓冲。
function warn(message) {
  const line = String(message);
  WARN_RING.push(line);
  if (WARN_RING.length > SELFCHECK_WARN_LIMIT) WARN_RING.splice(0, WARN_RING.length - SELFCHECK_WARN_LIMIT);
  console.warn(line);
}

// ————————————— 桥端口对账（计划 §7.43 / t-84，S2 + S3）—————————————
//
// 真机：DSH 重启后宿主端口变了，而上一实例起的 wiki 子进程还活着、env 里的 LORE_WRITER_BRIDGE 指向旧端口
// → POST /api/ask/ai 得到 {ok:false, reason:'unreachable'}。手动重启后立刻恢复。
// 同端口复用（t-85）：端口恰好相同时，插件仍是**新令牌**而旧子进程拿着旧令牌 → 桥端点拒绝 → 同样写不出页。
// 所以对账的 stale 判据同时包含「令牌指纹」，本模块只负责把本进程的 WRITER_TOKEN 交给对账（它自己算指纹）。
//
// 这里的一次性对账 **每个进程生命周期只跑一次**（设计写死：失败不重试）：
//   · 桥不可用（宿主没有 llm 服务）→ 一律不动；
//   · 当前宿主端口不可知（webServer 还没 listen）→ 不动（**不猜端口**）；
//   · 以上两种「没做成」**不消耗**一次性标记——宿主服务就绪/热重载后再 apply 仍有机会跑；
//   · 真的开始对账就先把标记置 true（后面的失败也不重试，避免每轮 apply 都杀一遍进程）。
const BRIDGE_RECONCILE = { reconciled: false };

// 测试用：把一次性标记复位（生产代码不得调用；与 impact.js 的 resetBfsBuildCount 同款用途）。
export function resetBridgeReconcileState() {
  BRIDGE_RECONCILE.reconciled = false;
  SELFCHECK.bridgeRestarts.length = 0;
}

// 只读快照（自检端点的形状基础 + 测试取证）。
export function bridgeReconcileState() {
  return {
    reconciled: BRIDGE_RECONCILE.reconciled,
    restarts: SELFCHECK.bridgeRestarts.slice(),
  };
}

// bridgeReconcileTick(ctx, deps?) —— apply 时调用一次。
//   deps：测试注入面（serversPath / reposPath / readFile / writeFile / mkdir / rename / isAlive /
//         kill / probe / spawnFn / timeoutMs / pollMs / killTimeoutMs / now），生产不传。
// 返回 reconcileBridgePorts 的 promise（测试可 await；apply 里**不 await**——装配期不能被一个
// 最多 30s/仓（START_TIMEOUT_MS，t-89）的重启拖住），或 null（= 本次没有对账）。
// 所有失败都收敛成一行 warn：不抛给宿主、不阻断工具与看板端点。
export function bridgeReconcileTick(ctx, deps = {}) {
  if (BRIDGE_RECONCILE.reconciled) return null;
  if (!hostLlm(ctx)) return null;                 // 桥不可用 → 一律不动
  const hostPort = hostPortOf(ctx);
  if (hostPort === null) return null;             // 端口不可知 → 不猜、不动
  BRIDGE_RECONCILE.reconciled = true;             // 从这里起算「跑过一次」，失败不重试
  const promise = reconcileBridgePorts(Object.assign({ hostPort, token: WRITER_TOKEN }, deps));
  promise.then((result) => {
    if (result && Array.isArray(result.restarted)) SELFCHECK.bridgeRestarts.push(...result.restarted);
    if (result && Array.isArray(result.skipped)) {
      // 跳过的原因必须可见（not-running / kill-failed / kill-ineffective / restart-failed …），否则「为什么没重启」
      // 只能靠猜（宿主日志读不到时尤其致命——自检端点的 warnings 环缓冲会收下这几行）。
      for (const item of result.skipped) {
        warn('[dsh-lore] 桥端口对账跳过 ' + item.repo + '：' + item.reason
          + (item.detail ? '/' + item.detail : '')
          + (item.error ? '（' + item.error + '）' : ''));
      }
    }
  }, (e) => {
    warn('[dsh-lore] 桥端口对账异常（已忽略，不重试）：' + String(e?.message ?? e));
  });
  return promise;
}

// 就绪等待（实现细节，非设计新增语义）：apply 跑得很早时，宿主可能**还没注册** llm 服务
// （或 webServer 还没 listen），此时 tick 会返回 null（设计口径：桥不可用/端口不可知就不动）。
// 若就这么算了，重启后的一次性对账可能永远不跑（apply 之后没有第二次 attach）——真机验收
// 「重启 DSH 后 bridge.stale 全 false」就会静默失败。所以这里做**有界就绪等待**：
// 每 500ms 重试一次、最多 20 次（10 秒），到点放弃（不刷屏、不无限重试）。
// 语义仍与设计一致：对账本体每进程只跑一次、失败不重试；等待只是「还没就绪」不是「失败」。
// 计时器 unref：绝不因为一次对账等待拖住宿主退出（测试进程也不会被它挂住）。
const BRIDGE_READY_RETRY_MS = 500;
const BRIDGE_READY_ATTEMPTS = 20;

function scheduleBridgeReconcile(ctx, attempt = 0) {
  if (BRIDGE_RECONCILE.reconciled) return;
  let started = null;
  try {
    started = bridgeReconcileTick(ctx);
  } catch (e) {
    // 定时器回调里抛出的异常会变成未捕获异常（宿主直接崩）——这里必须收敛。
    // 已经「尝试过」就置标记，避免每 500ms 重复撞同一个错误。
    BRIDGE_RECONCILE.reconciled = true;
    warn('[dsh-lore] 桥端口对账启动异常（已忽略，不重试）：' + String(e?.message ?? e));
    return;
  }
  if (started !== null) return;                           // 已经开始对账
  if (BRIDGE_RECONCILE.reconciled || attempt >= BRIDGE_READY_ATTEMPTS) return;
  const timer = setTimeout(() => scheduleBridgeReconcile(ctx, attempt + 1), BRIDGE_READY_RETRY_MS);
  if (timer && typeof timer.unref === 'function') timer.unref();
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
// tools 面缺失时它照常注册十一个端点（t-63：端点注册独立于 tools）。
//
// 十一个端点（原六个来自计划 §7.21 + §7.25 + §7.27 + §7.32 + §7.36 + §7.37；另五个来自生成流水线设计 §2.5）：
//   · GET  /dsh-lore/repos      —— 已登记仓与运行状态 + 每仓桥端口读数 bridge{port,stale}
//                                    （prefix：容忍 query string 与子路径 404；§7.43 / S3）；
//   · POST /dsh-lore/start      —— 面板自动启动该仓 wiki（exact：只认这一个路径）；
//   · GET  /dsh-lore/selfcheck  —— 装配自检（prefix：只读 SELFCHECK 状态，纯函数形状）；
//   · POST /dsh-lore/sync/*     —— 写页控制（prefix：四个精确子路径由 handleSyncRoute 分派）；
//   · POST /dsh-lore/write      —— 写手桥（exact；端点内部已兜底，这里再吞一层）；
//   · GET  /dsh-lore/llm/models —— 宿主模型清单（exact；llm 不可用也照挂，端点自己回 no-llm）；
//   · GET  /dsh-lore/pipeline       —— 流水线状态代理（exact，设计 §2.5）；
//   · POST /dsh-lore/pipeline/step  —— 代理执行流水线步骤（exact）；
//   · POST /dsh-lore/pipeline/skip  —— 代理跳过步骤（exact）；
//   · POST /dsh-lore/pipeline/stop  —— 代理请求停止（exact）；
//   · GET/PUT /dsh-lore/pipeline/schedule —— 代理读写生成时段配置（exact）。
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
    // auth 由本插件统一补（见 PANEL_ROUTE_AUTH 注释）。旧宿主可能不认这个选项：
    // 第一次抛错就**去掉 auth 重试一次**，保证老版本 DSH 也能装起来（升级前行为）。
    let dispose = null;
    let usedAuth = true;
    try {
      dispose = webServer.register({ ...options, auth: PANEL_ROUTE_AUTH });
    } catch (e) {
      // 带 auth 被拒可能是「老宿主不认这个选项」，也可能是真错：静默重试一次，只有**两次都失败**
      // 才算注册失败并 warn 一行（旧口径不变：每条路由恰一行 warn，不因兼容期重试变吵）。
      usedAuth = false;
      try {
        dispose = webServer.register(options);
      } catch (e2) {
        warn(
          '[dsh-lore] 看板端点 ' + label + ' 注册失败（工具照常）：'
          + String(e2?.message ?? e2) + '｜带 auth 那次：' + String(e?.message ?? e),
        );
        return;
      }
    }
    if (typeof dispose === 'function') disposers.push(dispose);
    // 自检口径（计划 §7.27）：只记**注册成功**的路径；抛错的那条不算已注册。
    SELFCHECK.routes.push(options.path);
    if (!usedAuth) SELFCHECK.authFallback = (SELFCHECK.authFallback ?? 0) + 1;
  };
  // 写手桥环境（计划 §7.36 / t-76）：只在这个请求里算（端口来自请求的 host 头，llm 来自宿主服务）。
  const writerEnv = (request) => writerBridgeEnvFor(ctx, request);
  // 每仓的桥读数（计划 §7.43 / S3 + t-85 / t-86）：available / hostPort / tokenHash 都由
  // bridgeReadingOf 算（同一份口径，端点与自检不分叉）。端口读不到时不因端口报 stale，但令牌不符
  // 照样报 true——假绿（坏桥显示 stale:false）比不报更坏。
  register({
    kind: 'prefix',
    path: REPOS_ROUTE_PATH,
    handler: (req, res) => handleReposRoute(req, res, { bridge: bridgeReadingOf(ctx) }),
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
  // 生成流水线代理（设计 §2.5）：五个 /dsh-lore/pipeline* 端点，全部转发到该仓 wiki server 的
  // /api/pipeline*。handler 内部已兜底（永不 reject），这里再吞一层防未处理 rejection。
  for (const pipelinePath of [
    PIPELINE_ROUTE_PATH, PIPELINE_STEP_ROUTE_PATH, PIPELINE_SKIP_ROUTE_PATH,
    PIPELINE_STOP_ROUTE_PATH, PIPELINE_SCHEDULE_ROUTE_PATH,
  ]) {
    register({
      kind: 'exact',
      path: pipelinePath,
      handler: (req, res) => {
        handlePipelineRoute(req, res).catch((e) => {
          warn('[dsh-lore] 流水线端点异常（已忽略）：' + String(e?.message ?? e));
        });
      },
    }, pipelinePath);
  }
  return disposers;
}


// 可选宿主能力（commands / systemPrompt）的装配：
//   · 用 ctx.inject([service], cb) 让能力缺失的宿主（旧版/精简 profile）照常保留工具与看板端点；
//   · 回调内注册失败只 warn 一行，不影响其余装配；
//   · 把子 fiber / 注册 disposer 收进 collectors，由本插件 disposer 释放（热重载同一 ctx 可重新 apply）。
function attachOptionalService(ctx, serviceName, setup, collectors, label) {
  const collect = (value) => {
    if (Array.isArray(value)) { for (const item of value) { if (typeof item === 'function') collectors.push(item); } return; }
    if (typeof value === 'function') collectors.push(value);
  };
  const run = (target) => {
    try { collect(setup(target)); } catch (e) {
      warn('[dsh-lore] ' + label + '注册失败（已忽略，其余功能照常）：' + String(e?.message ?? e));
    }
  };
  if (typeof ctx?.inject === 'function') {
    try {
      const fiber = ctx.inject([serviceName], (childCtx) => { run(childCtx || ctx); });
      if (fiber && typeof fiber.dispose === 'function') {
        collectors.push(() => { try { const pending = fiber.dispose(); if (pending && typeof pending.catch === 'function') pending.catch(() => {}); } catch { /* 已释放 */ } });
      }
    } catch (e) {
      warn('[dsh-lore] ' + label + '装配失败（已忽略，其余功能照常）：' + String(e?.message ?? e));
    }
    return;
  }
  // 非 Cordis 的测试假 ctx：服务已直接挂在 ctx 上时立即装配；没有则静默跳过（与可选服务同义）。
  let present = false;
  try {
    present = Boolean(ctx && typeof ctx === 'object' && (ctx[serviceName] != null || (typeof ctx.get === 'function' && ctx.get(serviceName) != null)));
  } catch { present = false; }
  if (present) run(ctx);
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
  // 判定口径与 tools.mjs 的 loreDirUnderRoot 守卫一致：只接受 trim 后非空的字符串（工具层对
  // 非字符串 / 空白同样直接忽略），这里负责在注册期把非字符串的坏类型如实告警，文案与守卫的
  // 「必须是字符串目录路径」同义（不静默吞）。
  let loreRoot = null;
  if (config && typeof config === 'object' && config.loreRoot != null && String(config.loreRoot).trim() !== '') {
    if (typeof config.loreRoot === 'string') loreRoot = config.loreRoot.trim();
    else warn('[dsh-lore] config.loreRoot 必须是字符串目录路径，已忽略（收到类型：' + typeof config.loreRoot + '）');
  }

  // 工具面与看板端点是**两条独立的装配线**（t-63 收口）：工具面缺失只缺八个工具——这里**不再早退**，
  // 免得把十一个看板端点一起带走（旧实现 return 掉，端点静默消失，与文件头「不受牵连」矛盾）。
  const register = ctx?.tools?.register;
  // 工具注册的 disposer 必须由本插件持有并在释放时调用：DSH 0.4 的 ToolsService 按名字拒绝重复注册，
  // 热重载/禁用再启用若只靠路由清理、不注销工具，第二次 apply 会全部报 name collision。
  const toolDisposers = [];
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
        const disposeTool = register.call(ctx.tools, tool);
        if (typeof disposeTool === 'function') toolDisposers.push(disposeTool);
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

  // 可选宿主能力：DSH 斜杠命令（ctx.commands.register → /lore、/lore-sync、/lore-stop、/lore-ask）
  // 与每个会话常驻的 agent 路线指引（ctx.systemPrompt.section）。都走 ctx.inject，能力缺失不阻断装配。
  const optionalDisposers = [];
  attachOptionalService(ctx, 'commands', (childCtx) => registerLoreCommands(childCtx), optionalDisposers, '/ 斜杠命令');
  attachOptionalService(ctx, 'systemPrompt', (childCtx) => registerLorePromptSection(childCtx?.systemPrompt), optionalDisposers, 'agent 路线指引');

  // 桥端口对账（计划 §7.43 / S2）：attach 时一次性核对「记录端口 vs 当前宿主端口」。
  // 不 await（装配期不能被慢重启拖住）；内部把一切失败收敛成一行 warn，不阻断装配。
  // 桥不可用 / 端口不可知时先不动、并在有界窗口内等宿主服务就绪（见 scheduleBridgeReconcile）。
  scheduleBridgeReconcile(ctx);

  let disposed = false;
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    // 热重载：释放后必须把 APPLIED 条目摘掉，否则同一 ctx 上「释放后重新 apply」会拿到
    // 已释放的 disposer 直接返回，工具与路由都不重建（同一 ctx 只认**活着**的那一份装配）。
    // 用身份比较而不是无条件 delete：别的装配若已覆盖该条目，不得被这一份的释放误删。
    if (ctx && typeof ctx === 'object' && APPLIED.get(ctx) === dispose) APPLIED.delete(ctx);
    for (const disposeTool of toolDisposers) {
      try { disposeTool(); } catch { /* 已经释放 */ }
    }
    for (const disposeRoute of routeDisposers) {
      try { disposeRoute(); } catch { /* 已经释放 */ }
    }
    for (const disposeOptional of optionalDisposers) {
      try { disposeOptional(); } catch { /* 已经释放 */ }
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
