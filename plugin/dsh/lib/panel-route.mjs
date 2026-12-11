// plugin/dsh/lib/panel-route.mjs —— 工作台看板（计划 §7.21 / §7.25）宿主侧的两个 HTTP 端点。
//
// 只回答两件事：「本机登记了哪些 lore 仓、哪个在跑、它的 wiki 地址是什么」（GET /dsh-lore/repos），
// 以及「把这个仓的 wiki 启动起来」（POST /dsh-lore/start）。
//   GET  /dsh-lore/repos → 200 { repos: [{ name, loreDir, running, port, url }], note? }
//   POST /dsh-lore/start  请求体 { repo: <仓名>, loreDir?: <绝对路径> }（t-63：缺 name 的仓靠 loreDir 兜底）
//                        → 200 { running: true, port, url }
//                        | 200 { running: false, error }（启动失败/超时；**不用 5xx**，面板据 error 显示）
//                        | 400 { error }（请求体坏 / 缺 repo / 仓不在注册表：仓名与 loreDir 都匹配不上
//                                        / content-type 不是 application/json / Origin 不是宿主自身源）
//                        | 405 { error, allow: 'POST' }（非 POST）
//
// 设计约束（计划 §7.21，评审 #1 修订后）：
//   · **不代理任何内容**：iframe 直连各仓自己的 lore 服务器（壳是根绝对路径 SPA，
//     前缀代理会让 fetch('/api/...') 打到宿主自己 → 404 → 面板只剩空骨架）；
//   · 本端点只回仓名 / loreDir / 运行状态 / 端口 / url，**不回任何文件内容**（评审 #6 暴露面）；
//     注册表与 url 都指向 127.0.0.1；
//   · 注册表（~/.lore/repos.json / ~/.lore/servers.json）**不存在（ENOENT）→ 按空表且不提示**
//     （从未起过服务时 servers.json 本来就不存在，那是常规首启，不是故障）；存在但解析失败 /
//     结构不合规 / 其它 IO 失败 → **不 500 白屏**：降级成空数组 + 一句**逐注册表**的提示字段；
//   · 非 GET → 405；非本路径 → 404（按 prefix 注册时子路径也会进来）。
//
// 纯函数边界：buildReposView 不碰文件系统、不读进程状态（isAlive 由调用方注入），便于单测；
//   I/O 只发生在 handleReposRoute 的边界上。
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import net from 'node:net';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// 端点路径。客户端 bundle（lib/client.js）里有同一个字面量（两个 bundle 无法共享模块）——
// 改这里必须同步改 client.js 的 REPOS_ENDPOINT。
export const REPOS_ROUTE_PATH = '/dsh-lore/repos';

// 「读不到」提示字段，**逐注册表点名**（计划 §7.21）。逐字固定，测试按此断言。
// **文件不存在（ENOENT）不在此列**——那是常规首启状态，按空表处理、不提示；
// 只有「存在但坏」才提示，免得正常状态天天报故障。
export const REGISTRY_UNREADABLE_NOTES = {
  repos: 'repos 注册表读不到',
  servers: 'servers 注册表读不到',
};

// ~/.lore/repos.json：[{ name, loreDir }]（lib/repos.js 写入；loreDir 是 .lore 目录）。
export function defaultReposPath(home = homedir()) {
  return join(home, '.lore', 'repos.json');
}

// ~/.lore/servers.json：[{ loreDir, pid, port, started }]（lib/registry.js 写入）。
export function defaultServersPath(home = homedir()) {
  return join(home, '.lore', 'servers.json');
}

// 进程存活判定：与 lib/serve.js 的 isAlive 同口径（EPERM = 进程存在但不属于我们）。
// 只回答「这个 pid 现在有进程」，不回答「还是我上次启动的那个」——那是 pid 复用问题，
// 由调用方（以及 serve.js 的 pid+ts 机制）负责；这里保持端点轻量。
export function isPidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e?.code === 'EPERM';
  }
}

// 关联键：loreDir 的绝对归一形式（计划 §7.21「按 resolve(loreDir) 相等关联」）。
// 相对路径按**宿主进程 cwd** 解析——这是 resolve 的既有语义，不是本模块的额外约定。
function loreKey(loreDir) {
  try {
    return resolve(loreDir);
  } catch {
    return null;
  }
}

// 端口归一（口径写死，别再分叉）：**JSON 数字与数字字符串都接受**——统一 Number(port) 后**在本函数内**
// 判 Number.isSafeInteger：布尔 / null / 小数（1.5）/ 越界（1e999 → Infinity）/ 非数字串 / 空串一律 → NaN。
// t-63 收口：判定住在这里，注释与实现一致（旧实现的注释说「小数 → NaN」却把 1.5 原样返回，靠调用方
// 的 isSafeInteger 兜住——两处口径分叉，改一处就漏）。调用方只需再判 port > 0（0 / 负数是安全整数，
// 但不是可用端口）。
export function normalizePort(raw) {
  if (typeof raw !== 'number' && typeof raw !== 'string') return NaN;
  if (typeof raw === 'string' && raw.trim() === '') return NaN;
  const port = Number(raw);
  return Number.isSafeInteger(port) ? port : NaN;
}

// buildReposView({ repos, servers, isAlive }) → [{ name, loreDir, running, port, url }]
//
//   repos    repos.json 的内容（[{name,loreDir}]）；不是数组（读不到/坏）→ 按空数组处理，不抛。
//   servers  servers.json 的内容（[{loreDir,pid,port,started}]）；同上。
//   isAlive  (pid) => boolean；缺省用 isPidAlive（纯函数边界可注入假实现）。
//
// 规则（写死，别在客户端再猜一遍）：
//   · 以 repos 的顺序输出（这是用户登记的顺序）；servers 里没有对应仓的条目**不输出**
//     （没有仓名就无法展示，属注册表噪音）；
//   · 关联 = resolve(loreDir) 相等；同一 loreDir 有多条 server 条目时取**第一条**（deterministic）；
//   · running = isAlive(pid) && 端口可用——normalizePort **已经**把非安全整数归一成 NaN（单一判定点），
//     这里只再要求 port > 0（0 / 负数是安全整数，但不是可用端口）；
//   · url = running ? 'http://127.0.0.1:<port>/site/' : null；
//   · 坏条目（缺 loreDir 字符串）跳过，不编造。
export function buildReposView({ repos, servers, isAlive } = {}) {
  const repoList = Array.isArray(repos) ? repos : [];
  const serverList = Array.isArray(servers) ? servers : [];
  const alive = typeof isAlive === 'function' ? isAlive : isPidAlive;

  // loreDir → 第一条 server 条目
  const byLoreDir = new Map();
  for (const server of serverList) {
    if (!server || typeof server.loreDir !== 'string' || server.loreDir.trim() === '') continue;
    const key = loreKey(server.loreDir);
    if (key === null || byLoreDir.has(key)) continue;
    byLoreDir.set(key, server);
  }

  const view = [];
  for (const repo of repoList) {
    if (!repo || typeof repo.loreDir !== 'string' || repo.loreDir.trim() === '') continue;
    const key = loreKey(repo.loreDir);
    const server = key === null ? undefined : byLoreDir.get(key);
    const port = server ? normalizePort(server.port) : NaN;
    // normalizePort 是唯一判定点（非安全整数已经是 NaN）；这里只判正数。
    const portOk = port > 0;

    let running = false;
    if (server && portOk) {
      try {
        running = Boolean(alive(server.pid));
      } catch {
        running = false;
      }
    }

    view.push({
      // 缺 name 时用 loreDir 兜底成**显示名**（不编造）：客户端因此会把这段文本当仓名发给
      // POST /dsh-lore/start，所以那边必须同时带 loreDir 才能被 resolveRequestedRepo 二次匹配到（t-63）。
      name: typeof repo.name === 'string' && repo.name.trim() !== '' ? repo.name : repo.loreDir,
      loreDir: repo.loreDir,
      running,
      port: portOk ? port : null,
      url: running ? 'http://127.0.0.1:' + port + '/site/' : null,
    });
  }
  return view;
}

// 请求路径（容忍 query string；相对/绝对 req.url 都收）。
function pathnameOf(rawUrl) {
  const raw = typeof rawUrl === 'string' && rawUrl !== '' ? rawUrl : '/';
  try {
    return new URL(raw, 'http://127.0.0.1').pathname;
  } catch {
    return raw.split('?')[0];
  }
}

// 读一个注册表。返回 { state: 'ok' | 'missing' | 'bad', data }：
//   · ok      → 数组原样；
//   · missing → 文件不存在（ENOENT）：**常规首启**（从未起过服务 / 还没登记仓），按空表、不提示；
//   · bad     → 解析失败 / 顶层不是数组 / 其它 IO（EACCES / EISDIR…）：按空表并提示「读不到」。
// 三种状态分开是为了不让「文件不存在」伪装成故障，也不让「不知道」伪装成「没有」。
function readRegistry(path, readFile) {
  let text;
  try {
    text = readFile(path, 'utf8');
  } catch (e) {
    if (e && e.code === 'ENOENT') return { state: 'missing', data: [] };
    return { state: 'bad', data: [] };
  }
  try {
    const parsed = JSON.parse(text);
    if (Array.isArray(parsed)) return { state: 'ok', data: parsed };
    return { state: 'bad', data: [] };
  } catch {
    return { state: 'bad', data: [] };
  }
}

function sendJson(res, status, payload) {
  if (!res || typeof res.end !== 'function') return;
  const body = JSON.stringify(payload);
  res.statusCode = status;
  if (typeof res.setHeader === 'function') {
    res.setHeader('content-type', 'application/json; charset=utf-8');
    // 实时读数：不缓存（本地重下零体感；避免「服务重启了、面板还是旧端口」的假象）。
    res.setHeader('cache-control', 'no-store');
  }
  res.end(body);
}

// ————————————————— GET /dsh-lore/selfcheck（计划 §7.27 / t-66）—————————————————
//
// 真机取证口：新会话里**没有** lore_* 工具，但侧栏「Lore」面板与 /dsh-lore/repos 都在工作 ——
// 说明宿主 apply 跑过了、webServer 路线通，只有「工具注册」这条线失败（逐工具 try/catch 把异常
// 吞成一行 console.warn，而宿主日志又读不到）。本端点把装配事实一次性摊开，用于区分三种故障面：
//   ① toolsService.present === false → 宿主根本没给工具面（inject 语义 / 服务名不对）；
//   ② tools[] 每条都带 error        → 注册调用被宿主拒绝（形状 / 权限）；
//   ③ tools[] 每条 ok:true 而新会话仍看不到 → 问题在宿主「工具→会话」的可见性策略，不是我们的注册。
//
// 纯函数边界：buildSelfcheckPayload 只做**形状归一**（不读文件、不碰进程状态），便于单测；
// 采集发生在 index.mjs 的 apply 期间，由它把状态注入 handler。
// 路径与 /dsh-lore/repos 同前缀、同 GET 语义（200 / 405 / 404 口径一致）。
export const SELFCHECK_ROUTE_PATH = '/dsh-lore/selfcheck';
// warnings 环形缓冲的容量（计划 §7.27：最近 20 条本插件 warn）。
export const SELFCHECK_WARN_LIMIT = 20;

const stringOrNull = (value) => (typeof value === 'string' ? value : null);

// buildSelfcheckPayload(state) → 端点返回的**固定形状**：
//   { appliedAt, applyCount, tools:[{name, ok, error}], toolsService:{present, registerType},
//     routes:[...], plugin:{name, version, entry}, warnings:[...最近 20 条...] }
// 归一规则（写死，别在客户端再猜一遍）：
//   · 缺字段 / 类型不对 → 给**诚实的空值**（null / 0 / 空数组 / 'undefined'），绝不编造；
//   · tools 条目必须带字符串 name，ok 只认 true（其余 = false），error 保留**原文**（NotNull 时 String 化）；
//   · warnings 取**末尾** SELFCHECK_WARN_LIMIT 条（环形缓冲语义：最新的在后）。
export function buildSelfcheckPayload(state = {}) {
  const source = state && typeof state === 'object' ? state : {};
  const tools = (Array.isArray(source.tools) ? source.tools : [])
    .filter((tool) => tool && typeof tool === 'object' && typeof tool.name === 'string')
    .map((tool) => ({
      name: tool.name,
      ok: tool.ok === true,
      error: tool.error == null ? null : String(tool.error),
    }));
  const service = source.toolsService && typeof source.toolsService === 'object' ? source.toolsService : {};
  const routes = (Array.isArray(source.routes) ? source.routes : []).filter((route) => typeof route === 'string');
  const plugin = source.plugin && typeof source.plugin === 'object' ? source.plugin : {};
  const warnings = (Array.isArray(source.warnings) ? source.warnings : [])
    .filter((line) => typeof line === 'string')
    .slice(-SELFCHECK_WARN_LIMIT);
  return {
    appliedAt: stringOrNull(source.appliedAt),
    applyCount: Number.isSafeInteger(source.applyCount) && source.applyCount >= 0 ? source.applyCount : 0,
    tools,
    toolsService: {
      present: service.present === true,
      registerType: typeof service.registerType === 'string' ? service.registerType : 'undefined',
    },
    routes,
    plugin: {
      name: stringOrNull(plugin.name),
      version: stringOrNull(plugin.version),
      entry: stringOrNull(plugin.entry),
    },
    warnings,
  };
}

// handleSelfcheckRoute(req, res, options) —— 只认 GET /dsh-lore/selfcheck。
//   options.state：index.mjs 的装配状态（缺省 = 空状态，返回诚实空值，不抛错）
// 返回面（不抛错、不 500）：
//   · GET  → 200 buildSelfcheckPayload(state)
//   · 非 GET → 405 { error, allow: 'GET' }
//   · 非本路径 → 404 { error: 'not found' }
export function handleSelfcheckRoute(req, res, options = {}) {
  if (pathnameOf(req?.url) !== SELFCHECK_ROUTE_PATH) {
    sendJson(res, 404, { error: 'not found' });
    return;
  }

  const method = String(req?.method ?? 'GET').toUpperCase();
  if (method !== 'GET') {
    if (typeof res?.setHeader === 'function') res.setHeader('allow', 'GET');
    sendJson(res, 405, { error: 'method not allowed', allow: 'GET' });
    return;
  }

  sendJson(res, 200, buildSelfcheckPayload(options.state));
}

// handleReposRoute(req, res, options) —— 只认 GET /dsh-lore/repos。
//
//   options.reposPath / options.serversPath  注册表路径（测试注入用；缺省 ~/.lore/*.json）
//   options.isAlive                          (pid) => boolean（测试注入用）
//   options.readFile                         (path, 'utf8') => string（测试注入用；缺省 readFileSync）
//
// 返回面（不抛错、不 500）：
//   · GET 正常                     → 200 { repos: [...] }
//   · 注册表文件不存在（ENOENT）    → 200 { repos: [...] }，**不加 note**（常规首启，不是故障）
//   · 注册表存在但坏 / 其它 IO 失败 → 200 { repos: [...], note: '<repos|servers> 注册表读不到[；…]' }
//                                    （逐注册表点名；两个都坏时两段用 '；' 连接，repos 自然为空）
//   · 非 GET                       → 405 { error: 'method not allowed', allow: 'GET' }
//   · 非本路径                     → 404 { error: 'not found' }
export function handleReposRoute(req, res, options = {}) {
  if (pathnameOf(req?.url) !== REPOS_ROUTE_PATH) {
    sendJson(res, 404, { error: 'not found' });
    return;
  }

  const method = String(req?.method ?? 'GET').toUpperCase();
  if (method !== 'GET') {
    if (typeof res?.setHeader === 'function') res.setHeader('allow', 'GET');
    sendJson(res, 405, { error: 'method not allowed', allow: 'GET' });
    return;
  }

  const readFile = typeof options.readFile === 'function' ? options.readFile : readFileSync;
  const repos = readRegistry(options.reposPath ?? defaultReposPath(), readFile);
  const servers = readRegistry(options.serversPath ?? defaultServersPath(), readFile);
  const isAlive = typeof options.isAlive === 'function' ? options.isAlive : isPidAlive;

  const payload = { repos: buildReposView({ repos: repos.data, servers: servers.data, isAlive }) };
  // 只有「文件存在但读不懂」才提示；文件不存在是常规首启（从未起过服务时 servers.json 本来就没有），
  // 提示要**逐注册表点名**，用户才知道去修哪一个。两个都坏时两段用 '；' 连接。
  const unreadable = [];
  if (repos.state === 'bad') unreadable.push(REGISTRY_UNREADABLE_NOTES.repos);
  if (servers.state === 'bad') unreadable.push(REGISTRY_UNREADABLE_NOTES.servers);
  if (unreadable.length > 0) payload.note = unreadable.join('；');

  sendJson(res, 200, payload);
}

// ——————————————————————— POST /dsh-lore/start（计划 §7.25 / t-63）———————————————————————
//
// 面板打开/切仓时若该仓 wiki 没在跑，**插件自己把它启动起来**（owner 原话：「为什么不能 dsh 里
// 可以默认启动啊？」）。安全边界（计划 §7.25 风险表，逐条写死）：
//   · 入参只有 { repo, loreDir? }，且必须命中 ~/.lore/repos.json 里的一条记录——**不接任意路径**，
//     否则等于给面板开一个「spawn 任意脚本指向任意目录」的洞。命中顺序写死（t-63）：**先按仓名精确
//     匹配**（缺 name 的条目匹配不到），再按请求里的 loreDir 做 resolve 相等的**二次匹配**；
//     两次都只返回注册表里的条目，因此 spawn 的 --lore 永远取自注册表，请求里的 loreDir 只用于选中；
//   · spawn 的脚本路径**只从插件自身文件位置推**（import.meta.url → ../../../lib/serve.js），
//     **绝不来自入参**；
//   · 单飞：同一仓的并发启动请求合并成一个（Map<repo, Promise>），完成即清除；
//   · 有界等待（默认 ≤10s）：轮询注册表 + 端口可连；超时返回**人话错误**（HTTP 200，不用 5xx）；
//   · **绝不 kill** 任何进程；**失败不写注册表**（注册表只由 serve.js 自己写）。
//
// 已运行判定与 GET /dsh-lore/repos 的 running 略有不同：这里还要求**端口可连**——面板要拿它当
// iframe 的 src，光有存活 pid 不够（进程活着但端口没起来时嵌进去只会白屏）。

export const START_ROUTE_PATH = '/dsh-lore/start';

// 有界等待的默认值（计划 §7.25：≤10s）。测试注入更小的值，不真等 10 秒。
export const START_TIMEOUT_MS = 10000;
export const START_POLL_MS = 200;

// 请求体上限：这个端点只收 {"repo":"...","loreDir":"..."}，给 64 KiB 已经是极大方了。
const MAX_START_BODY_BYTES = 64 * 1024;

// 引擎根：**只从插件自身位置推**——plugin/dsh/lib/panel-route.mjs 往上三级就是 lore 引擎仓库根，
// lib/serve.js 在那里。绝不接受 HTTP 入参给出的路径（计划 §7.25 风险表）。
export function resolveEngineRoot(moduleUrl = import.meta.url) {
  return resolve(dirname(fileURLToPath(moduleUrl)), '..', '..', '..');
}

export const ENGINE_ROOT = resolveEngineRoot();

export function serveScriptPath(engineRoot = ENGINE_ROOT) {
  return join(engineRoot, 'lib', 'serve.js');
}

// 端口可连探测（默认实现，零外部依赖）。不可连 / 超时 / 任何错误一律 false，不抛。
export function probePort(port, { timeoutMs = 500 } = {}) {
  return new Promise((resolveProbe) => {
    let settled = false;
    let socket = null;
    const done = (ok) => {
      if (settled) return;
      settled = true;
      try { socket?.destroy(); } catch { /* 已断开 */ }
      resolveProbe(ok);
    };
    try {
      socket = net.connect({ port, host: '127.0.0.1' });
    } catch {
      done(false);
      return;
    }
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
    socket.once('timeout', () => done(false));
    if (typeof socket.setTimeout === 'function') socket.setTimeout(timeoutMs);
  });
}

function sleep(ms) {
  return new Promise((done) => setTimeout(done, ms));
}

// 读请求体（node IncomingMessage 是 async iterable；大小有上限，不无界吃内存）。
async function readStartBody(req, limit = MAX_START_BODY_BYTES) {
  if (!req || typeof req[Symbol.asyncIterator] !== 'function') return '';
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
    size += buf.length;
    if (size > limit) throw new Error('请求体过大（> ' + limit + ' 字节）');
    chunks.push(buf);
  }
  return Buffer.concat(chunks).toString('utf8');
}

// ——— 请求闸（t-63 确认评审 ②🔵）：本端点会 spawn 子进程，只该由宿主页面自己点 ———
//
// 不设闸的话，**本机上任意网页**都能用「简单请求」（CORS 预检之外的形态）把它打一遍——影响面被
// 「必须是已登记仓」的注册表白名单压小，但仍能触发一次启动。两道闸：
//   ① content-type 必须是 application/json：浏览器对 text/plain / 表单这些「简单请求」不预检，而
//      application/json 会先发预检（宿主未放行跨源时连预检都过不去）；这条同时挡住表单 / 图片式提交；
//   ② Origin 必须是**宿主自身源**（与请求的 host 头同权威）。**拿不到就不校验**（计划口径：能拿到就
//      校验，拿不到就只做 content-type）——没有 Origin 头的调用方（curl / 宿主内部调用 / 旧代理剥头）
//      与拿不到 host 头的请求按「只做 ①」降级，绝不把非浏览器调用方误杀成 400。
//
// 两道闸都在**读请求体、读注册表、spawn 之前**判定（400 = 零 spawn）。
const JSON_CONTENT_TYPE = 'application/json';

// 头取值：Node 的 IncomingMessage 头键已小写；这里兼容 Headers 风格对象（headers.get）与数组值，
// 测试注入普通对象时也照常工作。取不到 → null（「没有这个头」与「空串头」在下面分别判定）。
export function headerValue(req, name) {
  const headers = req?.headers;
  if (!headers || typeof headers !== 'object') return null;
  if (typeof headers.get === 'function') {
    const viaGet = headers.get(name);
    return typeof viaGet === 'string' ? viaGet : null;
  }
  const wanted = String(name).toLowerCase();
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() !== wanted) continue;
    const value = headers[key];
    if (Array.isArray(value)) return typeof value[0] === 'string' ? value[0] : null;
    return typeof value === 'string' ? value : null;
  }
  return null;
}

// media type 本身是否 application/json（容忍参数：'application/json; charset=utf-8' 照收）。
// **不做前缀比较**：'application/jsonp' 不是 JSON，按「以 application/json 开头」的字面前缀匹配会把它放过去，
// 所以判定落在 media type 相等上（media type 之后合法的只有 ';' 参数）。
export function isJsonContentType(raw) {
  if (typeof raw !== 'string') return false;
  const mediaType = raw.split(';')[0].trim().toLowerCase();
  return mediaType === JSON_CONTENT_TYPE;
}

// 同源判定（②）。返回 false 的三类：Origin 解析不出来 / Origin 是 'null'（file:// 与沙箱 iframe，
// 解析会抛）/ Origin 的权威（hostname:port）与请求的 host 头不相等。
// 返回 true 的三类：没有 Origin 头（非浏览器调用方）／host 头拿不到（自身权威不可知）／权威相等。
// 只比权威、不比协议：本端点绑 127.0.0.1，挡的是「别的源」，不是协议降级。
export function isSameOriginRequest(req) {
  const origin = headerValue(req, 'origin');
  if (origin === null || origin.trim() === '') return true;
  const ownHost = headerValue(req, 'host');
  if (ownHost === null || ownHost.trim() === '') return true;
  let parsed = null;
  try {
    parsed = new URL(origin);
  } catch {
    return false;
  }
  return parsed.host.toLowerCase() === ownHost.trim().toLowerCase();
}

// 两道闸的合并判定：null = 放行；否则是**人话**错误文本（调用方直接 400 回出去）。逐字固定，测试按此断言。
export function startRequestGuardError(req) {
  const contentType = headerValue(req, 'content-type');
  if (!isJsonContentType(contentType)) {
    return 'content-type 必须是 application/json（收到：'
      + (contentType === null ? '（缺失）' : contentType) + '）——本端点只接受宿主页面自己的 JSON 请求';
  }
  if (!isSameOriginRequest(req)) {
    const origin = headerValue(req, 'origin');
    return 'Origin 不是宿主自身源（收到：' + (origin === null ? '（缺失）' : origin)
      + '）——本端点只接受宿主页面自己的请求';
  }
  return null;
}

// 仓名 → 注册表条目。**精确相等**（不 trim、不模糊、不按 loreDir 猜）——计划 §7.25 写死
// 「必须精确命中 repos.json 的仓名」。这是**第一步**：名字匹配不到时由 resolveRequestedRepo 用
// 请求里的 loreDir 兜底（t-63，缺 name 的条目），本函数语义不变。
// 缺 loreDir 的坏条目不算命中（与 buildReposView 的过滤同口径：拿不到 loreDir 就没法起服务，
// 把它当「登记过」只会 spawn 一个 --lore undefined）。
export function findRepoByName(repos, name) {
  if (typeof name !== 'string' || name === '') return null;
  for (const repo of Array.isArray(repos) ? repos : []) {
    if (!repo || typeof repo.name !== 'string' || repo.name !== name) continue;
    if (typeof repo.loreDir !== 'string' || repo.loreDir.trim() === '') continue;
    return repo;
  }
  return null;
}

// 按 loreDir 匹配注册表条目（resolve 相等；t-63：缺 name 的仓只能靠这一条路被启动）。
// **仍只允许注册表内条目**：返回的是注册表里的那条记录，spawn 的 --lore 永远取它的 loreDir，
// 请求里的 loreDir 只用来**选中**条目，绝不会被当成路径直接用（白名单性质不变）。
export function findRepoByLoreDir(repos, loreDir) {
  if (typeof loreDir !== 'string' || loreDir.trim() === '') return null;
  const key = loreKey(loreDir);
  if (key === null) return null;
  for (const repo of Array.isArray(repos) ? repos : []) {
    if (!repo || typeof repo.loreDir !== 'string' || repo.loreDir.trim() === '') continue;
    if (loreKey(repo.loreDir) === key) return repo;
  }
  return null;
}

// 请求 → 注册表条目（t-63 写死两步，顺序不可换）：
//   ① **优先按仓名精确匹配**（现状语义逐字不变）；
//   ② 名字匹配不到时，再用请求里的 loreDir 按 resolve 相等匹配一次。
// 为什么需要第②步：buildReposView 对缺 name 的条目用 loreDir 兜底成显示名，客户端因此会把 loreDir
// 当仓名发过来——只按 name 匹配会让这类仓**必然 400**（旧 bug）。两步都只认注册表内条目。
export function resolveRequestedRepo(repos, name, loreDir) {
  return findRepoByName(repos, name) ?? findRepoByLoreDir(repos, loreDir);
}

// servers 注册表里与 loreDir 关联（resolve 相等）的第一条条目。
function findServer(loreDir, servers) {
  const key = loreKey(loreDir);
  if (key === null) return null;
  for (const server of Array.isArray(servers) ? servers : []) {
    if (!server || typeof server.loreDir !== 'string' || server.loreDir.trim() === '') continue;
    if (loreKey(server.loreDir) === key) return server;
  }
  return null;
}

// 「这个仓的 wiki 现在真的能用吗」——条目存在 + pid 存活 + 端口可连，三者全中才算 running。
async function runningStateOf({ loreDir, servers, isAlive, probe }) {
  const server = findServer(loreDir, servers);
  if (!server) return null;
  const port = normalizePort(server.port);
  if (!(port > 0)) return null;
  let alive = false;
  try { alive = Boolean(isAlive(server.pid)); } catch { alive = false; }
  if (!alive) return null;
  let open = false;
  try { open = Boolean(await probe(port)); } catch { open = false; }
  if (!open) return null;
  return { running: true, port, url: 'http://127.0.0.1:' + port + '/site/' };
}

// 有界等待 / 超时文案。秒级用「秒」，亚秒级（测试注入的小超时）用「毫秒」——文案始终人话。
function waitHuman(timeoutMs) {
  return timeoutMs >= 1000 ? (timeoutMs / 1000) + ' 秒' : timeoutMs + ' 毫秒';
}

// 超时文案（t-63 收口）：说清「等什么 / 下一步」，且**不谎报诊断手段**——子进程以 stdio:'ignore' 起，
// 根本拿不到 stderr，所以这里只说「手动跑这条命令看输出」，不暗示有 stderr 尾巴。命令里的 loreDir
// 来自注册表（不是 HTTP 入参）。
function startTimeoutError({ loreDir, timeoutMs }) {
  return '启动超时：' + waitHuman(timeoutMs) + '内没有等到 wiki 服务就绪（~/.lore/servers.json 里还没有该仓的'
    + '存活端口）。请手动跑 node lib/serve.js start --lore ' + loreDir + ' 看输出'
    + '（该命令要求 .lore/map.json 或 .lore/wiki/.manifest.json 至少存在一个，否则会直接退出）。';
}

// startRepo({ repo, ...注入项 }) → { running:true, port, url } | { running:false, error }
//
// 注入项（测试用假实现，生产用缺省）：
//   readFile   (path, 'utf8') => string        注册表读取
//   isAlive    (pid) => boolean                进程存活
//   probe      (port) => Promise<boolean>      端口可连
//   spawnFn    (cmd, args, options) => child   起子进程
//   engineRoot 引擎根（**缺省 = 从 import.meta.url 推**；注入只为单测断言）
//   timeoutMs / pollMs                         有界等待
//
// 语义写死：**已运行 → 零 spawn**；未运行 → **恰好一次** spawn；完成后轮询注册表 + 端口；
// 超时 → 人话 error（不抛）；**绝不 kill、绝不写注册表**。
export async function startRepo({
  repo,
  readFile = readFileSync,
  isAlive = isPidAlive,
  probe = probePort,
  spawnFn = spawn,
  engineRoot = ENGINE_ROOT,
  serversPath = defaultServersPath(),
  timeoutMs = START_TIMEOUT_MS,
  pollMs = START_POLL_MS,
} = {}) {
  const loreDir = repo?.loreDir;
  const readServers = () => readRegistry(serversPath, readFile).data;

  // 1) 已在跑 → 直接回答，零 spawn（点两下不会起两个服务）。
  const already = await runningStateOf({ loreDir, servers: readServers(), isAlive, probe });
  if (already) return already;

  // 2) 起子进程：detached + unref，让它活得比宿主请求长（Windows 上宿主 job object 仍可能带走整棵
  //    进程树——那是宿主行为，本端点只负责「打开面板时把它拉起来」，见计划 §7.25 真机事实）。
  const script = serveScriptPath(engineRoot);
  const child = spawnFn(process.execPath, [script, 'start', '--lore', loreDir], {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
  });
  // 起不来（serve.js 缺失 / 不可执行 / EMFILE…）是**异步 'error' 事件**，不在 spawn 的返回值里：
  // 没有监听器时 Node 会把它当未捕获异常抛到进程上——宿主直接崩，而本端点的契约是「不抛错、不 500」。
  // 挂一个空监听器把失败收敛成「子进程没起来」：下面的有界等待照常超时，返回既有的人话超时错误。
  if (typeof child?.once === 'function') child.once('error', () => {});
  try { child?.unref?.(); } catch { /* 假 spawn / 已被回收 */ }
  // 子进程以 stdio:'ignore' 起——**拿不到 stderr**（t-63：旧实现留了个永远为 null 的 stderrTail
  // 死代码，超时文案却暗示「看 stderr 尾巴」，那是假称有诊断信息）。要看输出只能手动跑超时文案里
  // 那条命令。

  // 3) 有界等待：轮询注册表 + 端口可连。
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const state = await runningStateOf({ loreDir, servers: readServers(), isAlive, probe });
    if (state) return state;
    if (Date.now() >= deadline) break;
    await sleep(pollMs);
  }

  // 超时 → 人话 error（**不含 stderr**：stdio:'ignore' 下根本没有它；面板据 error 显示「重试」）。
  return { running: false, error: startTimeoutError({ loreDir, timeoutMs }) };
}

// 单飞表：同一仓的并发启动请求合并成一个 Promise（完成即清除）。进程级共享——两次点击/两个面板
// 都走同一份，测试可注入自己的 Map。
const START_FLIGHTS = new Map();

// handleStartRoute(req, res, options) —— 只认 POST /dsh-lore/start。
//
//   options.reposPath / options.serversPath  注册表路径（测试注入用；缺省 ~/.lore/*.json）
//   options.readFile / isAlive / probe / spawnFn / engineRoot / timeoutMs / pollMs  透传给 startRepo
//   options.readBody                         (req) => Promise<string>（测试注入用；缺省读 req 流）
//   options.flights                          Map<repoName, Promise>（测试注入用；缺省进程级单飞表）
//
// 返回面（**不抛错、不 500**）：
//   · 启动成功 / 已在跑   → 200 { running:true, port, url }
//   · 超时 / 启动失败     → 200 { running:false, error }（面板据 error 显示；不含 stderr，见 t-63）
//   · 路径不是本端点      → 404 { error: 'not found' }
//   · 非 POST             → 405 { error, allow: 'POST' }
//   · content-type 不是 JSON / Origin 不是宿主自身源 → 400 { error }，**零 spawn、不读注册表**
//   · 请求体坏 / 缺 repo  → 400 { error }
//   · 仓名不在 repos.json → 400 { error: '未登记的仓：…' }，**零 spawn**
export async function handleStartRoute(req, res, options = {}) {
  if (pathnameOf(req?.url) !== START_ROUTE_PATH) {
    sendJson(res, 404, { error: 'not found' });
    return;
  }

  const method = String(req?.method ?? 'GET').toUpperCase();
  if (method !== 'POST') {
    if (typeof res?.setHeader === 'function') res.setHeader('allow', 'POST');
    sendJson(res, 405, { error: 'method not allowed', allow: 'POST' });
    return;
  }

  // 请求闸（t-63 确认评审 ②🔵）：判定在**读请求体、读注册表、spawn 之前**——400 就是零 spawn。
  const guardError = startRequestGuardError(req);
  if (guardError !== null) {
    sendJson(res, 400, { error: guardError });
    return;
  }

  try {
    const readBody = typeof options.readBody === 'function' ? options.readBody : readStartBody;
    let text = '';
    try {
      text = await readBody(req);
    } catch (e) {
      sendJson(res, 400, { error: '请求体读取失败：' + String(e?.message ?? e) });
      return;
    }

    let body = null;
    try {
      body = JSON.parse(typeof text === 'string' && text.trim() !== '' ? text : '{}');
    } catch {
      sendJson(res, 400, { error: '请求体不是合法 JSON（形如 {"repo":"<仓名>"}）' });
      return;
    }

    const repoName = body && typeof body.repo === 'string' ? body.repo : '';
    if (repoName === '') {
      sendJson(res, 400, { error: '请求体缺少 repo 字段（形如 {"repo":"<仓名>"}）' });
      return;
    }

    const readFile = typeof options.readFile === 'function' ? options.readFile : readFileSync;
    const reposPath = options.reposPath ?? defaultReposPath();
    const serversPath = options.serversPath ?? defaultServersPath();
    // t-63：请求可带 loreDir（客户端对缺 name 的仓会把 loreDir 当显示名发过来）。
    // 匹配顺序写死：**先按仓名**，名字匹配不到再按 resolve(loreDir)。两步都只认注册表内条目
    // ——spawn 的 --lore 始终取注册表条目的 loreDir，请求里的 loreDir 从不直接当路径用。
    const requestedLoreDir = body && typeof body.loreDir === 'string' ? body.loreDir : '';
    // 「注册表坏了」≠「仓没登记」（失败不误归因）：repos.json 存在但读不懂时，说成「未登记的仓」会把
    // 用户指去重新 init（修错了地方）。GET /dsh-lore/repos 已用 REGISTRY_UNREADABLE_NOTES 区分，这里同口径。
    const reposRegistry = readRegistry(reposPath, readFile);
    if (reposRegistry.state === 'bad') {
      sendJson(res, 400, {
        error: 'repos 注册表读不到（~/.lore/repos.json 存在但解析失败 / 结构不合规 / 其它 IO 失败）'
          + '——修好它（或重新登记这个仓）后再试',
      });
      return;
    }
    const repo = resolveRequestedRepo(reposRegistry.data, repoName, requestedLoreDir);
    if (!repo) {
      // 白名单：只允许 repos.json 里登记过的仓。**零 spawn**，也不去猜路径。
      sendJson(res, 400, {
        error: '未登记的仓：' + repoName + '（只允许 ~/.lore/repos.json 里登记过的仓：先按仓名精确匹配，'
          + '匹配不到再按 loreDir 的绝对路径匹配；都没有就先去项目里跑一次 init）',
      });
      return;
    }

    const startOptions = {
      repo,
      readFile,
      serversPath,
      isAlive: typeof options.isAlive === 'function' ? options.isAlive : isPidAlive,
      probe: typeof options.probe === 'function' ? options.probe : probePort,
      spawnFn: typeof options.spawnFn === 'function' ? options.spawnFn : spawn,
      engineRoot: typeof options.engineRoot === 'string' && options.engineRoot !== ''
        ? options.engineRoot
        : ENGINE_ROOT,
      timeoutMs: Number.isSafeInteger(options.timeoutMs) && options.timeoutMs > 0
        ? options.timeoutMs
        : START_TIMEOUT_MS,
      pollMs: Number.isSafeInteger(options.pollMs) && options.pollMs > 0 ? options.pollMs : START_POLL_MS,
    };

    // 单飞：同一仓并发合并。键用**解析后的注册表条目**（resolve(loreDir)），不用请求里的字符串：
    // 同一仓可能以「仓名」或「loreDir 兜底显示名」两种写法先后打进来（t-63 的二次匹配让两者等价），
    // 按请求字符串分键会让它们各起一个 serve.js——计划 §7.25「同一仓并发合并」就破了。
    // startRepo 自己的错误在下面统一转成人话（**绝不 rejected**）。
    const flights = options.flights instanceof Map ? options.flights : START_FLIGHTS;
    const flightKey = loreKey(repo.loreDir) ?? repoName;
    let flight = flights.get(flightKey);
    if (!flight) {
      flight = startRepo(startOptions).then(
        (ok) => ok,
        (e) => ({ running: false, error: '启动失败：' + String(e?.message ?? e) }),
      );
      flights.set(flightKey, flight);
    }
    const result = await flight;
    if (flights.get(flightKey) === flight) flights.delete(flightKey);

    sendJson(res, 200, result);
  } catch (e) {
    // 兜底：本端点**永不用 5xx**（面板据 error 文本显示，不会因为一个异常白屏）。
    sendJson(res, 200, { running: false, error: '启动失败：' + String(e?.message ?? e) });
  }
}
