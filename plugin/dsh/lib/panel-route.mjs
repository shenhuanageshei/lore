// plugin/dsh/lib/panel-route.mjs —— 工作台看板（计划 §7.21）宿主侧唯一的 HTTP 端点。
//
// 只回答一件事：「本机登记了哪些 lore 仓、哪个在跑、它的 wiki 地址是什么」。
//   GET /dsh-lore/repos → 200 { repos: [{ name, loreDir, running, port, url }], note? }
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
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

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

// 端口归一（口径写死，别再分叉）：**JSON 数字与数字字符串都接受**——统一 Number(port) 后校验
// Number.isSafeInteger(port) && port > 0；布尔 / null / 小数 / 非数字串 / 空串一律 → NaN（不算端口）。
function normalizePort(raw) {
  if (typeof raw !== 'number' && typeof raw !== 'string') return NaN;
  if (typeof raw === 'string' && raw.trim() === '') return NaN;
  return Number(raw);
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
//   · running = isAlive(pid) && 端口是**正安全整数**（口径写死，见 normalizePort）；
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
    const portOk = Number.isSafeInteger(port) && port > 0;

    let running = false;
    if (server && portOk) {
      try {
        running = Boolean(alive(server.pid));
      } catch {
        running = false;
      }
    }

    view.push({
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
