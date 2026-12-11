// plugin/dsh/lib/panel-route.mjs —— 工作台看板（计划 §7.21 / §7.25）宿主侧的两个 HTTP 端点。
//
// 只回答两件事：「本机登记了哪些 lore 仓、哪个在跑、它的 wiki 地址是什么」（GET /dsh-lore/repos），
// 以及「把这个仓的 wiki 启动起来」（POST /dsh-lore/start）。
//   GET  /dsh-lore/repos → 200 { repos: [{ name, loreDir, running, port, url }], note? }
//   POST /dsh-lore/start  请求体 { repo: <仓名>, loreDir?: <绝对路径> }（t-63：缺 name 的仓靠 loreDir 兜底）
//                        → 200 { running: true, port, url }
//                        | 200 { running: false, error }（启动失败/超时；**不用 5xx**，面板据 error 显示）
//                        | 400 { error }（请求体坏 / 缺 repo / 仓不在注册表：仓名与 loreDir 都匹配不上）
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
    const repo = resolveRequestedRepo(readRegistry(reposPath, readFile).data, repoName, requestedLoreDir);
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

    // 单飞：同一仓并发合并。startRepo 自己的错误在下面统一转成人话（**绝不 rejected**）。
    const flights = options.flights instanceof Map ? options.flights : START_FLIGHTS;
    let flight = flights.get(repoName);
    if (!flight) {
      flight = startRepo(startOptions).then(
        (ok) => ok,
        (e) => ({ running: false, error: '启动失败：' + String(e?.message ?? e) }),
      );
      flights.set(repoName, flight);
    }
    const result = await flight;
    if (flights.get(repoName) === flight) flights.delete(repoName);

    sendJson(res, 200, result);
  } catch (e) {
    // 兜底：本端点**永不用 5xx**（面板据 error 文本显示，不会因为一个异常白屏）。
    sendJson(res, 200, { running: false, error: '启动失败：' + String(e?.message ?? e) });
  }
}
