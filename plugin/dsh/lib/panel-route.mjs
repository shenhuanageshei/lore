// plugin/dsh/lib/panel-route.mjs —— 工作台看板（计划 §7.21 / §7.25）与写页控制（§7.32）的宿主侧 HTTP 端点。
//
// 回答六件事：「本机登记了哪些 lore 仓、哪个在跑、它的 wiki 地址是什么」（GET /dsh-lore/repos）、
// 「把这个仓的 wiki 启动起来」（POST /dsh-lore/start）、「登记/摘掉一个仓」（/dsh-lore/repos/add|remove）、
// 「看 stale 清单 / 排队改写 / 跑写手 / 读运行状态」（/dsh-lore/sync/*，t-72 / S3）。
//   GET  /dsh-lore/repos → 200 { repos: [{ name, loreDir, running, port, url,
//                                              bridge: { port, stale } }], note? }
//                           bridge 是桥记忆的读数（计划 §7.43 / S3 + 补丁 t-85 / t-86）：记录端口 + 是否已过时；
//                           stale = 「记录端口 ≠ 当前端口」**或**「记录令牌指纹 ≠ 当前令牌指纹」（含字段缺失）；
//                           只有宿主（index.mjs）传了 bridge 选项才出现（旧形状逐字不变）
//   POST /dsh-lore/repos/add    请求体 { path: <项目根绝对路径> }（t-72 / S2）
//                               → 200 { ok, loreDir, name, hook, discovered, initialized }
//                               | 400（路径非法 / 非绝对 / 不存在 / 非目录；**零 spawn**）
//                               | 200 { ok:false, error }（init 超时 / 非零退出；人话错误，不用 5xx）
//   POST /dsh-lore/repos/remove 请求体 { loreDir }（t-72 / S2）
//                               → 200 { ok:true, removed:true, entry }（**只摘登记，绝不删文件**）
//                               | 400（不在册 / 请求体坏）
//   POST /dsh-lore/start  请求体 { repo: <仓名>, loreDir?: <绝对路径> }（t-63：缺 name 的仓靠 loreDir 兜底）
//                        → 200 { running: true, port, url, bridge?: { port, recorded, error } }
//                          bridge 只在这次启动**真的注入了桥 env** 时出现（§7.43 / S1 的记账结果）
//                        | 200 { running: false, error }（启动失败/超时；**不用 5xx**，面板据 error 显示）
//                        | 400 { error }（请求体坏 / 缺 repo / 仓不在注册表：仓名与 loreDir 都匹配不上
//                                        / content-type 不是 application/json / Origin 不是宿主自身源）
//                        | 405 { error, allow: 'POST' }（非 POST）
//   GET  /dsh-lore/sync/plan?repo=                → 200 plan JSON（stale 清单）；同源闸 + 同仓 15 秒单飞缓存
//   POST /dsh-lore/sync/rewrite { repo, page, instruction? }
//                                                → 200 该仓 server 的回包（代理 POST /api/sync/rewrite-requests）
//                                                | 400（仓未运行 / 参数坏）| 502（代理失败）
//   POST /dsh-lore/sync/run { repo, mode, confirm? }
//                                                → 200（plan/finalize 同步结果；write 先 plan 再单飞后台）
//                                                | 400（mode 非法 / write 无 confirm:true：**零 spawn**）
//   GET  /dsh-lore/sync/run/status?repo=          → { running, pid, tail, startedAt }
//   POST /dsh-lore/write  请求体 { prompt, system?, model? }（计划 §7.36 / t-76 写手桥）
//                        → 200 { ok:true, text[, textDeltaKeys] }（宿主 llm 服务出的文本；text 与 text-delta 块都收，t-87；
//                          textDeltaKeys = 前 3 个 text-delta 块的键名并集，**只有键名**，t-88）
//                        | 200 { ok:false, reason }（no-llm / no-model / llm-error /
//                          empty-answer + chunkTypes + stopReason [+ sampleChunkKeys 仅 text-delta 空]
//                          [+ textDeltaKeys 出现过 text-delta 时]；**永不 5xx 裸抛**）
//                          · 没给 model 时先取宿主目录的默认模型（第一个 provider 的第一个 model）；
//                            取不到 → no-model（**绝不发省略 provider/model 的空请求**，t-83 / S2）
//                          · finish 块带 reason/error/stopReason 时原样带出（t-83 / S2）
//                        | 400 { ok:false, reason:'bad-request' | 'body-too-large' }
//                          （缺令牌 / 跨源 / content-type 不是 JSON / 请求体 > 256 KiB：**零 llm 调用**）
//   GET  /dsh-lore/llm/models（计划 §7.37 / t-77：设置页模型下拉的**来源③**）
//                        → 200 { ok:true, models:[{ value:'provider/model', label }] }（去重、稳定排序、≤200）
//                        | 200 { ok:false, reason }（no-llm / no-catalog / llm-error；**永不 5xx 裸抛**）
//                        | 400 { ok:false, error }（缺令牌 / 跨源：**零 llm 调用**）
//                          GET 没有 body，所以不判 content-type（与 /dsh-lore/sync/plan 同口径）
//
// 设计约束（计划 §7.21，评审 #1 修订后；§7.32-C 的代理是唯一的例外）：
//   · **wiki 内容不代理**：iframe 直连各仓自己的 lore 服务器（壳是根绝对路径 SPA，
//     前缀代理会让 fetch('/api/...') 打到宿主自己 → 404 → 面板只剩空骨架）；
//     t-72 / S3 的 /dsh-lore/sync/rewrite 是**显式代理**（只转发一个排队请求，不代理页面/静态资源）；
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
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import {
  closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, writeFileSync,
} from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
// 写手令牌头名与环境变量名与引擎（lib/backend.js）**同一份常量**——插件校验/写入、引擎发送/读取，
// 字面量绝不各写一份（桥端口记忆 §7.43 也要从 env 里读回自己注入的端口）。
import { WRITER_TOKEN_HEADER, WRITER_BRIDGE_ENV, WRITER_TOKEN_ENV } from '../../../lib/backend.js';
import { parseConfigCodeRoots } from '../../../lib/config.js';
import { HOOK_MARKER } from '../../../lib/migrate.js';
// 路径**单一真源**（计划 §7.33 #10）：两个注册表路径不再在本文件里写第三份，
// 一律复用引擎侧既有导出（测试注入口不变：本文件仍导出同名函数、仍接受 home 参数）。
import { defaultReposPath, registerRepo } from '../../../lib/repos.js';
import { registryPath } from '../../../lib/registry.js';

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

// ~/.lore/repos.json：[{ name, loreDir }]（loreDir 是 .lore 目录）。
// **单一真源**（计划 §7.33 #10）：直接复用 lib/repos.js 的实现并原样再导出（同名同签名），
// 本文件不再拼一遍路径——两处路径迟早分叉。
export { defaultReposPath };

// ~/.lore/servers.json：[{ loreDir, pid, port, started }]。
// **单一真源**（计划 §7.33 #10）：直接复用 lib/registry.js 的 registryPath——同一个函数对象
// （签名也一致：registryPath(home = homedir())），不是又包一层。
// **必须是本地绑定**（真机回归 2026-12-12）：`export { registryPath as defaultServersPath }` 只建立
// 导出面、**不产生本地绑定**，而本文件内部（handleReposRoute / sync rewrite / startRepo）要调用它——
// 只写 re-export 时那些调用在运行时抛 ReferenceError，GET /dsh-lore/repos 降级成
// `{"repos":[],"note":"看板端点异常：defaultServersPath is not defined"}`（面板仓列表变空）。
const defaultServersPath = registryPath;
export { defaultServersPath };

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

// —— 相对 loreDir 归一（t-89 / S1）——
// servers.json 里历史条目可能写的是相对路径（如 loreDir: '.lore'，当时 serve.js 的 cwd 是仓库根）。
// 插件进程的 cwd 与那个仓库通常无关，直接 resolve 会得到错误的绝对路径 → 对账/启动/面板全部对不上。
// 归一规则（写死）：
//   · 绝对路径 → resolve 归一（去 .. / 统一分隔符）；
//   · 相对路径 → 优先按 repos 注册表找真实 loreDir：
//       ① 按当前 cwd resolve 后精确命中某条登记（同一路径判定，win32 忽略大小写）；
//       ② 否则取**最长前缀**命中当前 cwd 的已登记仓根（dirname(登记 loreDir)），相对路径按该仓根 resolve；
//       ③ 否则若相对路径（规范化后）唯一地是某条登记 loreDir 的路径后缀，取那条登记；
//       ④ 都找不到 → resolve(entry.loreDir)（按当前 cwd，规范兜底）。
function sameResolvedPath(a, b) {
  const left = String(a).replace(/\\/g, '/');
  const right = String(b).replace(/\\/g, '/');
  return process.platform === 'win32' ? left.toLowerCase() === right.toLowerCase() : left === right;
}

function pathContains(root, target) {
  const left = resolve(root).replace(/\\/g, '/').replace(/\/+$/, '');
  const right = resolve(target).replace(/\\/g, '/').replace(/\/+$/, '');
  const l = process.platform === 'win32' ? left.toLowerCase() : left;
  const r = process.platform === 'win32' ? right.toLowerCase() : right;
  return r === l || r.startsWith(l + '/');
}

// 导出的纯函数（可单测）：给定原始 loreDir 与 repos 注册表数组，返回归一后的绝对路径；无效输入 null。
export function normalizeLoreDir(raw, repos = [], cwd = process.cwd()) {
  if (typeof raw !== 'string' || raw.trim() === '') return null;
  const trimmed = raw.trim();
  let abs;
  try { abs = resolve(trimmed); } catch { return null; }
  if (isAbsolute(trimmed)) return abs;

  const registry = [];
  for (const repo of Array.isArray(repos) ? repos : []) {
    if (!repo || typeof repo.loreDir !== 'string' || repo.loreDir.trim() === '') continue;
    try {
      const rAbs = resolve(repo.loreDir.trim());
      registry.push({ abs: rAbs, root: dirname(rAbs) });
    } catch { /* 坏条目跳过 */ }
  }
  const lookup = (candidate) => registry.find((r) => sameResolvedPath(r.abs, candidate)) || null;

  // ① 相对路径按当前 cwd resolve 后命中登记。
  let cwdResolved = abs;
  try { cwdResolved = resolve(cwd, trimmed); } catch { /* 保持 resolve(trimmed) */ }
  const exact = lookup(cwdResolved);
  if (exact) return exact.abs;

  // ② repos 注册表最长前缀：cwd 落在哪个已登记仓根里（嵌套仓取更长者）。
  let best = null;
  for (const r of registry) {
    if (!pathContains(r.root, cwd)) continue;
    if (!best || r.root.length > best.root.length) best = r;
  }
  if (best) {
    let joined = null;
    try { joined = resolve(best.root, trimmed); } catch { joined = null; }
    if (joined) {
      const hit = lookup(joined);
      return hit ? hit.abs : joined;
    }
  }

  // ③ 唯一后缀命中（旧条目只有 '.lore'；按路径段边界匹配，避免 '.lore' 误配 'x.lore'）。
  const rel = trimmed.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');
  if (rel !== '' && !rel.startsWith('../') && rel !== '..') {
    const matches = registry.filter((r) => {
      const p = r.abs.replace(/\\/g, '/').replace(/\/+$/, '');
      if (process.platform === 'win32') {
        const lp = p.toLowerCase(); const lr = rel.toLowerCase();
        return lp === lr || lp.endsWith('/' + lr);
      }
      return p === rel || p.endsWith('/' + rel);
    });
    if (matches.length === 1) return matches[0].abs;
  }

  return abs;
}

// 把 servers 条目数组里的 loreDir 归一为绝对路径（读入/对账/写出一律走这一处）。
function normalizeServerEntries(servers, repos) {
  const list = Array.isArray(servers) ? servers : [];
  return list.map((entry) => {
    if (!entry || typeof entry !== 'object' || typeof entry.loreDir !== 'string' || entry.loreDir.trim() === '') return entry;
    const normalized = normalizeLoreDir(entry.loreDir, repos);
    if (!normalized || normalized === entry.loreDir) return entry;
    return Object.assign({}, entry, { loreDir: normalized });
  });
}

// 读 repos 注册表（归一后的条目；缺失/坏 → 空数组，不抛）。
function readReposRegistry(reposPath, readFile) {
  if (typeof reposPath !== 'string' || reposPath === '') return [];
  const registry = readRegistry(reposPath, readFile);
  return registry.state === 'ok' ? registry.data : [];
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

// buildReposView({ repos, servers, isAlive, bridge }) → [{ name, loreDir, running, port, url, bridge? }]
//
//   repos    repos.json 的内容（[{name,loreDir}]）；不是数组（读不到/坏）→ 按空数组处理，不抛。
//   servers  servers.json 的内容（[{loreDir,pid,port,started,bridgePort?,bridgeTokenHash?,bridgeInjectedAt?}]）；同上。
//   isAlive  (pid) => boolean；缺省用 isPidAlive（纯函数边界可注入假实现）。
//   bridge   { available: boolean, hostPort: number|null, tokenHash?: string }（计划 §7.43 / S3，
//            §7.43 补丁 t-85 / t-86）。**给了才**给每仓加 bridge:{port,stale}——不给时输出形状与
//            §7.21 的五个字段逐字一致（旧调用方零影响）：
//              · port  = 注册表里记的注入端口（缺失/非法 → null，不编造）；语义与改动前逐字相同；
//              · stale = 桥可用 && （记录端口 ≠ 当前端口 **或** 记录令牌指纹 ≠ 当前令牌指纹）。
//                （设计 §7.43 补丁 t-85-2 的判据；t-86 把它并入本端点，否则同端口轮换令牌后 UI 会
//                 读到 stale:false，而旧子进程的旧令牌早已被桥端点 401 拒掉。）
//            tokenHash **可选**：不给 = 只比端口（输出与改动前逐字一致）；给了（本进程令牌的指纹，
//            index.mjs 用 bridgeTokenHashOf(WRITER_TOKEN) 算）才启用令牌口径——记录侧缺字段 / 形状
//            不对（旧条目）一律算不符。当前宿主端口不可知时端口不比（宁可不说，也不制造假警报），
//            但令牌仍然比：令牌轮换与端口无关，漏判正是 t-86 要修的假读数。
//
// 规则（写死，别在客户端再猜一遍）：
//   · 以 repos 的顺序输出（这是用户登记的顺序）；servers 里没有对应仓的条目**不输出**
//     （没有仓名就无法展示，属注册表噪音）；
//   · 关联 = resolve(loreDir) 相等；同一 loreDir 有多条 server 条目时取**第一条**（deterministic）；
//   · running = isAlive(pid) && 端口可用——normalizePort **已经**把非安全整数归一成 NaN（单一判定点），
//     这里只再要求 port > 0（0 / 负数是安全整数，但不是可用端口）；
//   · url = running ? 'http://127.0.0.1:<port>/site/' : null；
//   · 坏条目（缺 loreDir 字符串）跳过，不编造。
export function buildReposView({ repos, servers, isAlive, bridge } = {}) {
  const rawRepos = Array.isArray(repos) ? repos : [];
  // t-89：repos / servers 的 loreDir 一律按绝对路径归一（关联键与输出都用归一后的路径）。
  const repoList = rawRepos.map((repo) => {
    if (!repo || typeof repo.loreDir !== 'string' || repo.loreDir.trim() === '') return repo;
    const normalized = normalizeLoreDir(repo.loreDir, rawRepos);
    return normalized && normalized !== repo.loreDir ? Object.assign({}, repo, { loreDir: normalized }) : repo;
  });
  const serverList = normalizeServerEntries(servers, repoList);
  const alive = typeof isAlive === 'function' ? isAlive : isPidAlive;
  // 桥读数（§7.43 / S3）：只有调用方明确给出 bridge 才输出该字段（旧形状逐字不变）。
  const bridgeInfo = bridge && typeof bridge === 'object' ? bridge : null;
  const bridgeAvailable = bridgeInfo !== null && bridgeInfo.available === true;
  const hostPort = bridgeInfo === null ? NaN : normalizePort(bridgeInfo.hostPort);
  const hostPortKnown = hostPort > 0 && hostPort <= 65535;
  // 当前进程的令牌指纹（t-86）：**只有调用方给了**才启用令牌口径；缺省 / 空串 = 旧口径（只比端口），
  // 输出与改动前逐字一致。给了就按原值比较（不猜、不换算）——它应由 bridgeTokenHashOf 算出。
  const hostTokenHash = bridgeInfo === null || typeof bridgeInfo.tokenHash !== 'string'
    || bridgeInfo.tokenHash === ''
    ? null
    : bridgeInfo.tokenHash;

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

    const entry = {
      // 缺 name 时用 loreDir 兜底成**显示名**（不编造）：客户端因此会把这段文本当仓名发给
      // POST /dsh-lore/start，所以那边必须同时带 loreDir 才能被 resolveRequestedRepo 二次匹配到（t-63）。
      name: typeof repo.name === 'string' && repo.name.trim() !== '' ? repo.name : repo.loreDir,
      loreDir: repo.loreDir,
      running,
      port: portOk ? port : null,
      url: running ? 'http://127.0.0.1:' + port + '/site/' : null,
    };
    if (bridgeInfo !== null) {
      // 记录端口是「插件上次注入的宿主端口」，与 running 无关（没在跑的仓也可能留有记录）。
      const recorded = server ? bridgePortOf(server) : NaN;
      // 记录指纹与对账同一读数（缺字段 / 形状不对 → null，与当前指纹永不相等 → 旧条目算 stale）。
      const recordedTokenHash = server ? bridgeTokenHashRecorded(server) : null;
      // 端口不符只在当前端口**可知**时才算（不猜端口；与旧口径逐字一致）。
      const portMismatch = hostPortKnown && recorded !== hostPort;
      // 令牌不符：只有调用方给了当前指纹才判（没给 = 旧调用方，一条输出都不许变）。
      const tokenMismatch = hostTokenHash !== null && recordedTokenHash !== hostTokenHash;
      entry.bridge = {
        port: recorded > 0 && recorded <= 65535 ? recorded : null,
        stale: bridgeAvailable && (portMismatch || tokenMismatch),
      };
    }
    view.push(entry);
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
function readRegistry(path, readFile = readFileSync) {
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

// ——————————————— 仓库管理：POST /dsh-lore/repos/add | /dsh-lore/repos/remove（t-72 / S2）———————————————
//
// 面板「＋ 加仓 / 移除登记」的服务端。安全边界（计划 §7.32-B）：
//   · add 的 path 必须是**绝对路径且存在**（还必须是目录）——不合法一律 400，**零 spawn**；
//   · 已含 .lore → 只登记（不跑 init，不覆盖任何既有 config.yml）；否则 spawn 引擎自己的
//     node lib/init.js <path>（60 秒超时、shell:false），退出后**重读注册表**再回报；
//   · add 幂等：registerRepo 按 resolve(loreDir) 去重，重复 add 不会出现第二条登记；
//   · remove 只按 resolve(loreDir) 从 ~/.lore/repos.json 摘**一条**，**绝不删任何文件**；
//   · 两个端点都会 spawn / 写注册表，因此沿用 /dsh-lore/start 的请求闸（content-type=application/json
//     + Origin 同源）——判定在读请求体 / 写盘 / spawn 之前（400 = 零副作用）。
//   · 运行期失败一律 200 + 人话 error（不 5xx）：面板据 error 显示，不会因为一次失败白屏。
export const REPOS_ADD_ROUTE_PATH = '/dsh-lore/repos/add';
export const REPOS_REMOVE_ROUTE_PATH = '/dsh-lore/repos/remove';
export const REPOS_ADD_TIMEOUT_MS = 60000;

// 子进程 stdout / stderr 各自保留的**尾部**上限（计划 §7.33 #7：原 64 KiB 太小，大仓的 plan JSON
// 会被静默截成半截 → 502「输出不是 JSON」，用户完全看不出是截断。256 KiB 对本仓量级足够宽裕。
// **导出**给测试用（别让测试里再写一份数字）。
export const MAX_CHILD_OUTPUT_BYTES = 256 * 1024;
const MAX_ERROR_TEXT = 500;

// 子进程输出 / 错误文本的有界摘要（stderr 优先，诊断别被 stdout 噪音淹没）。
function shortText(text, limit = MAX_ERROR_TEXT) {
  const flat = String(text ?? '').replace(/\s+/g, ' ').trim();
  return flat.length > limit ? flat.slice(0, limit) + '…' : flat;
}

// 读请求体 + 解析 JSON。返回 { body } 或 { error }（error 是**人话**，调用方补自己的形状提示后 400）。
async function readJsonBody(req, options = {}) {
  const readBody = typeof options.readBody === 'function' ? options.readBody : readStartBody;
  let text = '';
  try {
    text = await readBody(req);
  } catch (e) {
    return { error: '请求体读取失败：' + String(e?.message ?? e) };
  }
  try {
    return { body: JSON.parse(typeof text === 'string' && text.trim() !== '' ? text : '{}') };
  } catch {
    return { error: '请求体不是合法 JSON' };
  }
}

// 注册表整写（仅 remove 用）：保留其余条目原样，缩进/尾换行与 lib/repos.js 一致。
// **原子写**（计划 §7.33 #11）：同目录 tmp 文件写完后 rename 覆盖——崩在写一半不会把
// ~/.lore/repos.json 写成半截 JSON（那等于把用户所有登记一次抹掉）。失败时清掉 tmp 再抛。
// 与 lib/readstate.js / lib/migrate.js 的写法同款（tmp + rename）。
function writeRegistryFile(path, entries, writeFile = writeFileSync, { rename = renameSync, mkdir = mkdirSync } = {}) {
  const dir = dirname(path);
  mkdir(dir, { recursive: true });
  const tmp = join(dir, '.' + basename(path) + '.tmp-' + process.pid + '-' + Date.now().toString(36)
    + '-' + Math.random().toString(36).slice(2, 8));
  try {
    writeFile(tmp, JSON.stringify(entries, null, 2) + '\n');
    rename(tmp, path);
  } catch (e) {
    try { rmSync(tmp, { force: true }); } catch { /* 已不存在 */ }
    throw e;
  }
}

// 子进程序列化输出的**唯一**收集器（stdout / stderr 各一个）：按**字节**累积、只留尾部 N 字节、
// 结束时**一次性**解码 UTF-8（计划 §7.33 #6）。
// 为什么不再逐块 String(chunk)：中文 / emoji 被 chunk 边界劈开时，两块各自解码会各出一个 U+FFFD，
// 拼起来就是坏 JSON（大仓 plan 才会复现，本机小仓永远看不到）。真实流优先交给 setEncoding('utf8')
// （Node 自己按字符边界切）；没有 setEncoding 的流（单测里的假 child）走 Buffer.concat 后 toString。
function makeOutputSink() {
  const chunks = [];
  let bytes = 0;
  let truncated = false;
  return {
    push(chunk) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8');
      if (buf.length === 0) return;
      chunks.push(buf);
      bytes += buf.length;
      while (bytes > MAX_CHILD_OUTPUT_BYTES && chunks.length > 1) {
        const dropped = chunks.shift();
        bytes -= dropped.length;
        truncated = true;
      }
      if (bytes > MAX_CHILD_OUTPUT_BYTES) {          // 单块自身就超限：只留它的尾部
        const tail = chunks[0].subarray(bytes - MAX_CHILD_OUTPUT_BYTES);
        chunks[0] = tail;
        bytes = tail.length;
        truncated = true;
      }
    },
    text() { return Buffer.concat(chunks, bytes).toString('utf8'); },
    get truncated() { return truncated; },
  };
}

// 跑一个**有界**子进程并收集输出（add 的 init / sync 的 plan|finalize 共用）。
// 永不 reject：启动失败 / 超时 / 非零退出都收敛成结构化结果（调用方决定人话文案）。
//   { ok, code, timedOut, stdout, stderr, error, stdoutTruncated, stderrTruncated }
// stdoutTruncated / stderrTruncated：命中 MAX_CHILD_OUTPUT_BYTES 上限时为 true——**必须报出来**，
// 否则「输出不是 JSON」会被当成写手/引擎的错，而真相是微信道被砍（计划 §7.33 #7）。
export function runProcess({
  command,
  args = [],
  cwd,
  timeoutMs = 15000,
  spawnFn = spawn,
} = {}) {
  return new Promise((settleProcess) => {
    let child = null;
    let timer = null;
    let settled = false;
    const out = makeOutputSink();
    const err = makeOutputSink();
    const sample = () => ({
      stdout: out.text(),
      stderr: err.text(),
      stdoutTruncated: out.truncated,
      stderrTruncated: err.truncated,
    });
    let exitCode = null;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      if (timer) { clearTimeout(timer); timer = null; }
      settleProcess(Object.assign({}, result, sample()));
    };
    try {
      child = spawnFn(command, args, {
        cwd,
        windowsHide: true,
        shell: false,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (e) {
      finish({ ok: false, code: null, timedOut: false, error: String(e?.message ?? e) });
      return;
    }
    if (!child || typeof child.once !== 'function') {
      finish({ ok: false, code: null, timedOut: false, error: '子进程没有返回可监听的句柄' });
      return;
    }
    const watch = (stream, sink) => {
      if (!stream || typeof stream.on !== 'function') return;
      // 真实流：让 Node 按 UTF-8 字符边界切（比逐块 Buffer 再拼更省事，也绝不出 U+FFFD）。
      if (typeof stream.setEncoding === 'function') {
        try { stream.setEncoding('utf8'); } catch { /* 某些流不支持：退回字节路径 */ }
      }
      stream.on('data', (chunk) => sink.push(chunk));
    };
    watch(child.stdout, out);
    watch(child.stderr, err);
    // 不用 unref：这是一次**有界等待**（调用方在等这个 promise），计时器必须撑着，否则等待方可能误判。
    timer = setTimeout(() => {
      try { child.kill(); } catch { /* 已退出 */ }
      finish({ ok: false, code: null, timedOut: true, error: '超时' });
    }, timeoutMs);
    child.once('error', (e) => finish({
      ok: false, code: null, timedOut: false, error: String(e?.message ?? e),
    }));
    // 'exit' 可能先于 stdout/stderr 管道读完触发（Node 在 'close' 才保证 stdio 已关闭）：
    // 这里只记录退出码，真正的收口放到 'close'，否则尾段输出会被漏采样。
    child.once('exit', (code) => {
      exitCode = typeof code === 'number' ? code : null;
    });
    child.once('close', (code) => {
      const finalCode = typeof exitCode === 'number' ? exitCode : (typeof code === 'number' ? code : null);
      finish({ ok: finalCode === 0, code: finalCode, timedOut: false, error: null });
    });
  });
}

// post-commit 钩子现状（只读探测，不写盘、不起同步子进程——web 请求里不阻塞事件循环）：
//   present / foreign（文件存在但不是 lore 的 stub）/ absent / no-git / unknown（worktree 指针读不懂）。
// 判定与 lib/migrate.js 的 alignHookStub 同口径（同一 HOOK_MARKER；core.hooksPath 指向别处时这里可能
// 报 absent——那是**只读探测**的已知边界，init 自己会按 git 的真实 hooksPath 装）。
function hookStatusOf(repoRoot, options = {}) {
  const readFile = typeof options.readFile === 'function' ? options.readFile : readFileSync;
  const statOf = typeof options.statSync === 'function' ? options.statSync : statSync;
  const gitPath = join(repoRoot, '.git');
  let hooksDir = null;
  let stat = null;
  try { stat = statOf(gitPath); } catch { return 'no-git'; }
  if (stat && typeof stat.isDirectory === 'function' && stat.isDirectory()) {
    hooksDir = join(gitPath, 'hooks');
  } else if (stat && typeof stat.isFile === 'function' && stat.isFile()) {
    try {
      const pointer = String(readFile(gitPath, 'utf8')).match(/^gitdir:\s*(.+)$/m);
      if (!pointer) return 'unknown';
      const worktreeGit = resolve(repoRoot, pointer[1].trim());
      let common = worktreeGit;
      try { common = resolve(worktreeGit, String(readFile(join(worktreeGit, 'commondir'), 'utf8')).trim()); }
      catch { /* 没有 commondir：gitdir 就是公共目录 */ }
      hooksDir = join(common, 'hooks');
    } catch {
      return 'unknown';
    }
  } else {
    return 'unknown';
  }
  try {
    const text = String(readFile(join(hooksDir, 'post-commit'), 'utf8'));
    return text.includes(HOOK_MARKER) ? 'present' : 'foreign';
  } catch {
    return 'absent';
  }
}

// init 自动发现的 code_roots（读 .lore/config.yml；读不到 → []，绝不编造）。
function discoveredOf(loreDir, readFile) {
  try {
    return parseConfigCodeRoots(String(readFile(join(loreDir, 'config.yml'), 'utf8')));
  } catch {
    return [];
  }
}

async function handleReposAdd(req, res, options = {}) {
  const method = String(req?.method ?? 'GET').toUpperCase();
  if (method !== 'POST') {
    if (typeof res?.setHeader === 'function') res.setHeader('allow', 'POST');
    sendJson(res, 405, { error: 'method not allowed', allow: 'POST' });
    return;
  }
  const guardError = startRequestGuardError(req);
  if (guardError !== null) {
    sendJson(res, 400, { error: guardError });
    return;
  }
  const parsed = await readJsonBody(req, options);
  if (parsed.error) {
    sendJson(res, 400, { error: parsed.error + '（形如 {"path":"<项目根绝对路径>"}）' });
    return;
  }
  const body = parsed.body && typeof parsed.body === 'object' && !Array.isArray(parsed.body) ? parsed.body : {};
  const raw = typeof body.path === 'string' ? body.path.trim() : '';
  if (raw === '') {
    sendJson(res, 400, { error: '请求体缺少 path 字段（形如 {"path":"<项目根绝对路径>"}）' });
    return;
  }
  if (!isAbsolute(raw)) {
    sendJson(res, 400, { error: 'path 必须是绝对路径（收到：' + raw + '）' });
    return;
  }
  let repoRoot;
  try { repoRoot = resolve(raw); } catch {
    sendJson(res, 400, { error: 'path 不是可用路径：' + raw });
    return;
  }
  const statOf = typeof options.statSync === 'function' ? options.statSync : statSync;
  let stat = null;
  try { stat = statOf(repoRoot); } catch {
    sendJson(res, 400, { error: '路径不存在：' + repoRoot });
    return;
  }
  if (!stat || typeof stat.isDirectory !== 'function' || !stat.isDirectory()) {
    sendJson(res, 400, { error: 'path 不是目录：' + repoRoot });
    return;
  }

  const exists = typeof options.existsSync === 'function' ? options.existsSync : existsSync;
  const readFile = typeof options.readFile === 'function' ? options.readFile : readFileSync;
  const reposPath = options.reposPath ?? defaultReposPath();
  const register = typeof options.registerRepo === 'function' ? options.registerRepo : registerRepo;
  const loreDir = join(repoRoot, '.lore');
  const reply = (entry, extra) => sendJson(res, 200, Object.assign({
    ok: true,
    loreDir: entry && typeof entry.loreDir === 'string' && entry.loreDir !== '' ? entry.loreDir : loreDir,
    name: entry && typeof entry.name === 'string' ? entry.name : null,
    hook: hookStatusOf(repoRoot, options),
    discovered: discoveredOf(loreDir, readFile),
  }, extra || {}));

  // 已含 .lore：只登记（绝不覆盖既有 config.yml / 绝不重跑 init）。
  if (exists(loreDir)) {
    let entry = null;
    try {
      entry = register(reposPath, { loreDir });
    } catch (e) {
      sendJson(res, 200, { ok: false, error: '登记失败（' + reposPath + '）：' + String(e?.message ?? e) });
      return;
    }
    reply(entry, { initialized: false });
    return;
  }

  // 没有 .lore：spawn 引擎自己的 init（60 秒超时；shell:false，Windows 上直接跑 node 脚本路径）。
  const engineRoot = typeof options.engineRoot === 'string' && options.engineRoot !== ''
    ? options.engineRoot
    : ENGINE_ROOT;
  const timeoutMs = Number.isSafeInteger(options.addTimeoutMs) && options.addTimeoutMs > 0
    ? options.addTimeoutMs
    : REPOS_ADD_TIMEOUT_MS;
  const result = await runProcess({
    command: process.execPath,
    args: [join(engineRoot, 'lib', 'init.js'), repoRoot],
    cwd: repoRoot,
    timeoutMs,
    spawnFn: typeof options.spawnFn === 'function' ? options.spawnFn : spawn,
  });
  if (result.timedOut) {
    sendJson(res, 200, {
      ok: false,
      error: 'init 超时：' + waitHuman(timeoutMs) + '内没有跑完（可能卡在 git 探测）。路径已校验但未登记；'
        + '可手动跑 node lib/init.js ' + repoRoot + ' 看输出',
    });
    return;
  }
  if (!result.ok) {
    sendJson(res, 200, {
      ok: false,
      error: 'init 失败（退出码 ' + String(result.code) + '）：'
        + shortText(result.stderr || result.stdout || result.error || '没有输出'),
    });
    return;
  }

  // 退出后**重读注册表**（init 的 CLI 自己会登记；这里再兜一次 registerRepo，保证幂等且口径一致）。
  let entry = null;
  try {
    const registry = readRegistry(reposPath, readFile);
    entry = (registry.data || []).find((candidate) => candidate
      && typeof candidate.loreDir === 'string'
      && loreKey(candidate.loreDir) === loreKey(loreDir)) ?? null;
    if (!entry) entry = register(reposPath, { loreDir });
  } catch (e) {
    sendJson(res, 200, { ok: false, error: 'init 成功但登记失败（' + reposPath + '）：' + String(e?.message ?? e) });
    return;
  }
  reply(entry, { initialized: true });
}

async function handleReposRemove(req, res, options = {}) {
  const method = String(req?.method ?? 'GET').toUpperCase();
  if (method !== 'POST') {
    if (typeof res?.setHeader === 'function') res.setHeader('allow', 'POST');
    sendJson(res, 405, { error: 'method not allowed', allow: 'POST' });
    return;
  }
  const guardError = startRequestGuardError(req);
  if (guardError !== null) {
    sendJson(res, 400, { error: guardError });
    return;
  }
  const parsed = await readJsonBody(req, options);
  if (parsed.error) {
    sendJson(res, 400, { error: parsed.error + '（形如 {"loreDir":"<绝对路径>"}）' });
    return;
  }
  const body = parsed.body && typeof parsed.body === 'object' && !Array.isArray(parsed.body) ? parsed.body : {};
  const loreDirRaw = typeof body.loreDir === 'string' ? body.loreDir.trim() : '';
  if (loreDirRaw === '') {
    sendJson(res, 400, { error: '请求体缺少 loreDir 字段（形如 {"loreDir":"<绝对路径>"}）' });
    return;
  }
  const targetKey = loreKey(loreDirRaw);
  if (targetKey === null) {
    sendJson(res, 400, { error: 'loreDir 不是可用路径：' + loreDirRaw });
    return;
  }

  const readFile = typeof options.readFile === 'function' ? options.readFile : readFileSync;
  const reposPath = options.reposPath ?? defaultReposPath();
  const registry = readRegistry(reposPath, readFile);
  if (registry.state === 'bad') {
    sendJson(res, 400, {
      error: 'repos 注册表读不到（~/.lore/repos.json 存在但解析失败 / 结构不合规 / 其它 IO 失败）'
        + '——修好它（或重新登记这个仓）后再试',
    });
    return;
  }
  const entries = registry.data;
  const index = entries.findIndex((entry) => entry
    && typeof entry.loreDir === 'string'
    && entry.loreDir.trim() !== ''
    && loreKey(entry.loreDir) === targetKey);
  if (index < 0) {
    sendJson(res, 400, {
      error: '不在登记表里：' + loreDirRaw + '（移除登记只摘 ~/.lore/repos.json 的一条，不会删任何文件）',
    });
    return;
  }
  const removed = entries[index];
  const remaining = entries.slice(0, index).concat(entries.slice(index + 1));
  try {
    writeRegistryFile(reposPath, remaining, typeof options.writeFile === 'function' ? options.writeFile : writeFileSync);
  } catch (e) {
    sendJson(res, 200, { ok: false, error: '写注册表失败（' + reposPath + '）：' + String(e?.message ?? e) });
    return;
  }
  sendJson(res, 200, { ok: true, removed: true, entry: removed });
}

// ————————————————— 写页控制：/dsh-lore/sync/*（t-72 / S3）—————————————————
//
// 四个端点（计划 §7.32-C），全部**用户点击才发生**，没有任何自动同步：
//   GET  /dsh-lore/sync/plan?repo=<仓名|loreDir>   spawn node lib/sync.js plan <loreDir>（15s 超时）
//                                                  → 200 原样返回 plan JSON（stale 清单 + reason）
//                                                  **同源闸**（只判 Origin，GET 无 content-type）+ **同仓
//                                                  15 秒单飞缓存**（评审 §7.33 #3：本机任意网页的简单 GET
//                                                  都能把它反复打起来；缓存顺带消掉面板轮询的重复 spawn）
//   POST /dsh-lore/sync/rewrite {repo, page, instruction?}
//                                                  代理到该仓 server 的 POST /api/sync/rewrite-requests；
//                                                  仓未运行 → 400 提示先启动（零 fetch）
//   POST /dsh-lore/sync/run {repo, mode, confirm?}
//                                                  plan|finalize 同步跑（零 AI）；write **必须 confirm:true**
//                                                  → **先占单飞位**（占位早于 plan，§7.33 #4），再跑 plan 取页数，
//                                                  然后后台 spawn write，日志落 <lore>/.state/sync-run.log；
//                                                  无 confirm → 400 **零 spawn**；占位在 plan 失败 / spawn 抛错时清除
//   GET  /dsh-lore/sync/run/status?repo=          {running, pid, tail, startedAt}（轮询用）
//
// 安全边界：plan/finalize 是确定性零 AI；write 会花钱，所以 confirm 是服务端硬门（绝不相信前端文案）。
// spawn 的脚本路径只从插件自身位置推（ENGINE_ROOT），仓必须命中 ~/.lore/repos.json，loreDir 只用于选中。
// plan 端点虽然零 AI 但**会 spawn**，所以也过同源闸（只判 Origin）并带 15 秒同仓单飞缓存（§7.33 #3）。
export const SYNC_ROUTE_PATH = '/dsh-lore/sync';
export const SYNC_PLAN_ROUTE_PATH = '/dsh-lore/sync/plan';
export const SYNC_REWRITE_ROUTE_PATH = '/dsh-lore/sync/rewrite';
export const SYNC_RUN_ROUTE_PATH = '/dsh-lore/sync/run';
export const SYNC_RUN_STATUS_ROUTE_PATH = '/dsh-lore/sync/run/status';

export const SYNC_PLAN_TIMEOUT_MS = 15000;
export const SYNC_FINALIZE_TIMEOUT_MS = 60000;
export const REWRITE_PROXY_TIMEOUT_MS = 10000;
export const SYNC_RUN_TAIL_LINES = 20;
const SYNC_TAIL_MAX_LINES = 200;
const SYNC_TAIL_MAX_BYTES = 64 * 1024;

// 单飞表：loreDir(resolve) → 后台 write 的运行条目。两种形态：
//   · **占位**（pending:true，pid:null）：从「决定开跑」到「write 子进程起来」之间先占位，
//     并发的第二个 confirm 直接看到它 → 不会再跑一次 plan、不会再 spawn 第二个写手（§7.33 #4）；
//   · **运行条目**：{child, pid, startedAt, logPath, exited, exitCode, pages}。
// 进程级共享（同一宿主里的所有面板请求）；跑完不删条目——status 要继续能读到「已结束 + 尾巴」。
// 占位在 plan 失败 / spawn 抛错时**清除**（不然一次失败会把该仓永久卡在「有人跑」）。
const SYNC_RUNS = new Map();

// plan 端点缓存（§7.33 #3）：loreDir(resolve) → { at, value } 或 { at, pending }。
// 15 秒内同仓直接复用上一次结果；并发（pending）共用同一个 promise——**单飞**，绝不重复 spawn。
const SYNC_PLAN_CACHE = new Map();
export const SYNC_PLAN_CACHE_TTL_MS = 15000;

function planCacheOf(options = {}) {
  return options.planCache instanceof Map ? options.planCache : SYNC_PLAN_CACHE;
}

function queryParam(rawUrl, name) {
  const raw = typeof rawUrl === 'string' && rawUrl !== '' ? rawUrl : '/';
  try {
    const url = new URL(raw, 'http://127.0.0.1');
    const value = url.searchParams.get(name);
    return typeof value === 'string' ? value : '';
  } catch {
    return '';
  }
}

// 仓参数 → 注册表条目（与 /dsh-lore/start 同一白名单：只认 repos.json 里的仓；repo 可写仓名或 loreDir）。
function resolveSyncTarget(options = {}, repoParam, loreDirParam = '') {
  const readFile = typeof options.readFile === 'function' ? options.readFile : readFileSync;
  const registry = readRegistry(options.reposPath ?? defaultReposPath(), readFile);
  if (registry.state === 'bad') {
    return {
      error: 'repos 注册表读不到（~/.lore/repos.json 存在但解析失败 / 结构不合规 / 其它 IO 失败）'
        + '——修好它（或重新登记这个仓）后再试',
    };
  }
  const name = typeof repoParam === 'string' ? repoParam.trim() : '';
  if (name === '') {
    return { error: '缺少 repo 参数（仓名或 loreDir；GET /dsh-lore/repos 可看已登记仓）' };
  }
  // repo 参数按既有两步匹配（先仓名、再 loreDir）；两步都落空时把 repo 本身也当 loreDir 试一次——
  // 面板发的就是 active.loreDir（客户端不保证知道仓名），与 /dsh-lore/start 的二次匹配同一口径。
  const fallbackLoreDir = typeof loreDirParam === 'string' && loreDirParam.trim() !== '' ? loreDirParam : name;
  const entry = resolveRequestedRepo(registry.data, name, fallbackLoreDir);
  if (!entry) {
    return {
      error: '未登记的仓：' + name + '（只允许 ~/.lore/repos.json 里登记过的仓；'
        + 'GET /dsh-lore/repos 可看列表）',
    };
  }
  return {
    repo: entry,
    name: typeof entry.name === 'string' && entry.name !== '' ? entry.name : entry.loreDir,
    loreDir: entry.loreDir,
    repoRoot: dirname(resolve(entry.loreDir)),
  };
}

function syncScriptPath(engineRoot = ENGINE_ROOT) {
  return join(engineRoot, 'lib', 'sync.js');
}

// 同步跑一次 sync.js 子命令（finalize；plan 已改走 runSyncPlan 的 --out 临时文件）。永不 reject。
async function runSyncCli({ mode, loreDir, repoRoot, options = {}, timeoutMs }) {
  const engineRoot = typeof options.engineRoot === 'string' && options.engineRoot !== ''
    ? options.engineRoot
    : ENGINE_ROOT;
  return runProcess({
    command: process.execPath,
    args: [syncScriptPath(engineRoot), mode, loreDir],
    cwd: repoRoot,
    timeoutMs,
    spawnFn: typeof options.spawnFn === 'function' ? options.spawnFn : spawn,
  });
}

function parseJsonText(text) {
  try { return JSON.parse(String(text)); } catch { return null; }
}

// plan 必须是带 worklist 数组的普通对象：JSON 数组也满足 typeof === 'object'，
// 不显式拒绝就会被当成合法 plan 透传（甚至把数组塞进 sync/run 的 result）。
function isPlanObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    && Array.isArray(value.worklist);
}

// sync plan 的完整 JSON 走临时文件（计划 §7.44）：大仓 plan 可超过 MAX_CHILD_OUTPUT_BYTES，
// 若靠 stdout 收集会被截尾 → JSON.parse 失败。改为让引擎用 --out <临时文件> 原子写完整 JSON，
// stdout 只回一行小回执；子进程退出后读文件解析，文件没生成 / 不是合法 JSON（老引擎 / 异常）
// 再回落解析 stdout（旧行为）。临时文件放 os.tmpdir()，名字含 pid + 随机段，finally 里**必删**
// （删不掉不抛，绝不因清理失败把一次成功的 plan 变成报错）。
// 永不 reject：runProcess 的结构化结果 + 解析出的 plan（失败为 null）一起返回。
async function runSyncPlan({ loreDir, repoRoot, options = {}, timeoutMs }) {
  const engineRoot = typeof options.engineRoot === 'string' && options.engineRoot !== ''
    ? options.engineRoot
    : ENGINE_ROOT;
  const outFile = join(tmpdir(), 'dsh-lore-sync-plan-' + process.pid + '-' + Date.now().toString(36)
    + '-' + randomBytes(6).toString('hex') + '.json');
  let result = null;
  let plan = null;
  try {
    result = await runProcess({
      command: process.execPath,
      args: [syncScriptPath(engineRoot), 'plan', loreDir, '--out', outFile],
      cwd: repoRoot,
      timeoutMs,
      spawnFn: typeof options.spawnFn === 'function' ? options.spawnFn : spawn,
    });
    if (result.ok) {
      try {
        const fromFile = parseJsonText(readFileSync(outFile, 'utf8'));
        plan = isPlanObject(fromFile) ? fromFile : null;
      } catch { plan = null; }
      if (!plan) {
        const fromStdout = parseJsonText(result.stdout);
        plan = isPlanObject(fromStdout) ? fromStdout : null;
      }
    }
    return { result, plan };
  } finally {
    try { rmSync(outFile, { force: true }); } catch { /* 临时文件删不掉不抛 */ }
  }
}

// 截断**必须可见**（计划 §7.33 #7）：命中 MAX_CHILD_OUTPUT_BYTES 时补一句，绝不把「我们砍了输出」
// 说成「引擎输出不是 JSON」——否则用户会去查写手/引擎，而真相是取证窗口不够大。
function truncationNote(result) {
  if (!result) return '';
  const parts = [];
  if (result.stdoutTruncated) parts.push('stdout');
  if (result.stderrTruncated) parts.push('stderr');
  if (!parts.length) return '';
  return '（' + parts.join(' / ') + ' 输出超过上限被截断：只保留了末尾 '
    + Math.round(MAX_CHILD_OUTPUT_BYTES / 1024) + ' KiB）';
}

function syncFailureText({ mode, timeoutMs, target, result }) {
  if (result.timedOut) {
    return 'sync ' + mode + ' 超时：' + waitHuman(timeoutMs) + '内没有返回（仓：' + target.name + '）'
      + '——页面多时先在引擎目录跑 node lib/sync.js ' + mode + ' ' + target.loreDir + ' 看输出。';
  }
  return 'sync ' + mode + ' 失败（退出码 ' + String(result.code) + '，仓：' + target.name + '）：'
    + shortText(result.stderr || result.stdout || result.error || '没有输出')
    + truncationNote(result);
}

// 后台 write 的日志文件：截断式（每次 run 一份，tail 就是本轮）；fd 直接交给子进程，插件不持有流。
function defaultOpenLog(logPath) {
  const fd = openSync(logPath, 'w');
  return {
    fd,
    close() {
      try { closeSync(fd); } catch { /* 已关闭 */ }
    },
  };
}

// 起后台 write（detached + unref）：成功返回 { ok:true, entry }（条目放进 SYNC_RUNS），
// 失败返回 { ok:false, error }（**结构化**，不靠抛错穿过端点）。语义与 /dsh-lore/start 的子进程一致：
// 不 kill、不写注册表；忙等由 status 轮询。
//
// 失败路径**先 closeLog 再回报**（计划 §7.33 #8）：spawn 同步抛错（EMFILE / EINVAL / 假 spawn）时，
// 日志 fd 是插件自己 openSync 出来的，调用方根本不持有它——不在这里关就是**每次失败泄漏一个 fd**，
// 面板反复点几次「跑写手」就能把宿主进程的 fd 用光。
export function startSyncWrite({
  loreDir,
  repoRoot,
  engineRoot,
  spawnFn = spawn,
  openLog = defaultOpenLog,
  mkdir = mkdirSync,
  now = () => new Date(),
  // 写手桥环境（计划 §7.36 / t-76）：插件注入的 LORE_WRITER_BRIDGE + LORE_WRITER_TOKEN。
  // 缺省 null = 不注入（继承宿主环境）——没配桥时行为与改动前逐字一致。
  env = null,
}) {
  const stateDir = join(loreDir, '.state');
  mkdir(stateDir, { recursive: true });
  const logPath = join(stateDir, 'sync-run.log');
  const log = openLog(logPath);
  const closeLog = () => { try { log.close(); } catch { /* 已关闭 */ } };
  let child = null;
  try {
    const spawnOptions = {
      cwd: repoRoot,
      detached: true,
      stdio: ['ignore', log.fd, log.fd],
      windowsHide: true,
    };
    if (env) spawnOptions.env = { ...process.env, ...env };
    child = spawnFn(process.execPath, [syncScriptPath(engineRoot), 'write', loreDir], spawnOptions);
  } catch (e) {
    closeLog();                                      // ★ 先关 fd，再回报
    return { ok: false, error: String(e?.message ?? e) };
  }
  const at = typeof now === 'function' ? now() : now;
  const entry = {
    child,
    pid: child && Number.isSafeInteger(child.pid) ? child.pid : null,
    startedAt: at instanceof Date ? at.toISOString() : String(at),
    logPath,
    exited: false,
    exitCode: null,
    pages: null,
  };
  if (child && typeof child.once === 'function') {
    child.once('error', () => { entry.exited = true; closeLog(); });
    child.once('exit', (code) => {
      entry.exited = true;
      entry.exitCode = typeof code === 'number' ? code : null;
      closeLog();
    });
  }
  try { child?.unref?.(); } catch { /* 假 spawn / 已回收 */ }
  return { ok: true, entry };
}

function clampTailLines(raw) {
  const parsed = Number.parseInt(String(raw ?? ''), 10);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) return SYNC_RUN_TAIL_LINES;
  return Math.min(parsed, SYNC_TAIL_MAX_LINES);
}

// 读日志尾（有界）：只取最后 N 行；文件不存在 / 读失败 → ''（status 不因日志缺失报错）。
function readRunTail(logPath, lineCount, options = {}) {
  const readLog = typeof options.readLog === 'function'
    ? options.readLog
    : (path) => readFileSync(path, 'utf8');
  let text = '';
  try { text = String(readLog(logPath)); } catch { return ''; }
  if (text.length > SYNC_TAIL_MAX_BYTES) text = text.slice(-SYNC_TAIL_MAX_BYTES);
  const lines = text.split(/\r?\n/);
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  return lines.slice(-lineCount).join('\n');
}

// plan 的单飞结果 → { status, body }（端点只负责 sendJson，判定留在这里可被缓存复用）。
async function planResponseOf({ target, options, timeoutMs }) {
  const { result, plan } = await runSyncPlan({
    loreDir: target.loreDir, repoRoot: target.repoRoot, options, timeoutMs,
  });
  if (!result.ok) {
    return { status: 502, body: { error: syncFailureText({ mode: 'plan', timeoutMs, target, result }) } };
  }
  if (!isPlanObject(plan)) {
    return {
      status: 502,
      body: {
        error: 'sync plan 的输出不是 JSON（仓：' + target.name + '）：'
          + shortText(result.stdout || result.stderr || '没有输出') + truncationNote(result),
      },
    };
  }
  return { status: 200, body: plan };
}

// 同仓 plan 的**单飞 + 15 秒缓存**（计划 §7.33 #3）：并发共用一次 spawn；TTL 内直接复用上次结果。
// 只缓存成功：一次故障不该把该仓锁 15 秒（失败立刻放开，下一次重试照常 spawn）。
async function planWithCache({ key, options, make }) {
  const cache = planCacheOf(options);
  const nowMs = typeof options.nowMs === 'function' ? options.nowMs : Date.now;
  const cached = cache.get(key);
  if (cached) {
    if (cached.pending) return cached.pending;                          // 单飞：共用同一份结果
    if (nowMs() - cached.at < SYNC_PLAN_CACHE_TTL_MS) return cached.value;
    cache.delete(key);
  }
  const pending = (async () => {
    let value;
    try {
      value = await make();
    } catch (e) {
      value = { status: 502, body: { error: 'sync plan 异常：' + String(e?.message ?? e) } };
    }
    if (value && value.status === 200) cache.set(key, { at: nowMs(), value });
    else if (cache.get(key)?.pending === pending) cache.delete(key);
    return value;
  })();
  cache.set(key, { at: nowMs(), pending });
  return pending;
}

async function handleSyncPlanRoute(req, res, options = {}) {
  const method = String(req?.method ?? 'GET').toUpperCase();
  if (method !== 'GET') {
    if (typeof res?.setHeader === 'function') res.setHeader('allow', 'GET');
    sendJson(res, 405, { error: 'method not allowed', allow: 'GET' });
    return;
  }
  // 同源闸（§7.33 #3）：本端点会 spawn 子进程，不设闸时**本机任意网页**都能用简单 GET 反复触发。
  // GET 没有 content-type，故只判 Origin；没有 Origin 头的调用方（curl / 宿主内部）按既有降级口径放行。
  const originError = originGuardError(req);
  if (originError !== null) {
    sendJson(res, 400, { error: originError });
    return;
  }
  const target = resolveSyncTarget(options, queryParam(req?.url, 'repo'), queryParam(req?.url, 'loreDir'));
  if (target.error) {
    sendJson(res, 400, { error: target.error });
    return;
  }
  const timeoutMs = Number.isSafeInteger(options.planTimeoutMs) && options.planTimeoutMs > 0
    ? options.planTimeoutMs
    : SYNC_PLAN_TIMEOUT_MS;
  const key = loreKey(target.loreDir) ?? target.loreDir;
  const outcome = await planWithCache({
    key,
    options,
    make: () => planResponseOf({ target, options, timeoutMs }),
  });
  sendJson(res, outcome.status, outcome.body);
}

async function handleSyncRewriteRoute(req, res, options = {}) {
  const method = String(req?.method ?? 'GET').toUpperCase();
  if (method !== 'POST') {
    if (typeof res?.setHeader === 'function') res.setHeader('allow', 'POST');
    sendJson(res, 405, { error: 'method not allowed', allow: 'POST' });
    return;
  }
  const guardError = startRequestGuardError(req);
  if (guardError !== null) {
    sendJson(res, 400, { error: guardError });
    return;
  }
  const parsed = await readJsonBody(req, options);
  if (parsed.error) {
    sendJson(res, 400, { error: parsed.error + '（形如 {"repo":"<仓名>","page":"<模块 id>","instruction":"可选"}）' });
    return;
  }
  const body = parsed.body && typeof parsed.body === 'object' && !Array.isArray(parsed.body) ? parsed.body : {};
  const page = typeof body.page === 'string' ? body.page.trim() : '';
  if (page === '') {
    sendJson(res, 400, { error: '请求体缺少 page 字段（形如 {"repo":"<仓名>","page":"<模块 id>"}）' });
    return;
  }
  const target = resolveSyncTarget(
    options,
    typeof body.repo === 'string' ? body.repo : '',
    typeof body.loreDir === 'string' ? body.loreDir : '',
  );
  if (target.error) {
    sendJson(res, 400, { error: target.error });
    return;
  }
  // 仓的 wiki 服务没在跑 → 没有可代理的目标：400 + 「先启动」（**零 fetch**）。
  const readFile = typeof options.readFile === 'function' ? options.readFile : readFileSync;
  const servers = readRegistry(options.serversPath ?? defaultServersPath(), readFile);
  const reposForServers = readReposRegistry(options.reposPath ?? defaultReposPath(), readFile);
  const state = await runningStateOf({
    loreDir: target.loreDir,
    servers: normalizeServerEntries(servers.data, reposForServers),
    isAlive: typeof options.isAlive === 'function' ? options.isAlive : isPidAlive,
    probe: typeof options.probe === 'function' ? options.probe : probePort,
  });
  if (!state) {
    sendJson(res, 400, {
      error: '「' + target.name + '」的 wiki 服务没有在运行：请先在面板启动它（或 POST /dsh-lore/start），'
        + '再排队改写',
    });
    return;
  }
  const instruction = body.instruction != null && String(body.instruction).trim() !== ''
    ? String(body.instruction).trim().slice(0, 500)
    : '';
  const url = 'http://127.0.0.1:' + state.port + '/api/sync/rewrite-requests';
  const timeoutMs = Number.isSafeInteger(options.rewriteTimeoutMs) && options.rewriteTimeoutMs > 0
    ? options.rewriteTimeoutMs
    : REWRITE_PROXY_TIMEOUT_MS;
  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  const fetchFn = typeof options.fetchFn === 'function' ? options.fetchFn : fetch;
  const payload = instruction ? { page, instruction } : { page };
  const init = {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify(payload),
  };
  if (controller) init.signal = controller.signal;
  let response;
  let text = '';
  let proxyTimer = null;
  try {
    response = await Promise.race([
      fetchFn(url, init),
      new Promise((_, reject) => {
        proxyTimer = setTimeout(() => {
          try { controller?.abort?.(); } catch { /* 已结束 */ }
          reject(new Error('代理超时：' + waitHuman(timeoutMs) + '内没有等到该仓 server 回应'));
        }, timeoutMs);
      }),
    ]);
    text = await response.text();
  } catch (e) {
    sendJson(res, 502, {
      error: '代理到该仓 server 失败（' + target.name + '）：' + shortText(e?.message ?? e),
    });
    return;
  } finally {
    if (proxyTimer) clearTimeout(proxyTimer);   // 请求先回来就把计时器收掉，别让进程多等 10 秒
  }
  const upstream = parseJsonText(text);
  if (response.ok) {
    if (upstream && typeof upstream === 'object') {
      sendJson(res, 200, upstream);
      return;
    }
    sendJson(res, 502, {
      error: '该仓 server 返回了非 JSON（HTTP ' + response.status + '）：' + shortText(text || '没有输出'),
    });
    return;
  }
  if (upstream && typeof upstream === 'object') {
    sendJson(res, response.status, upstream);
    return;
  }
  sendJson(res, 502, {
    error: '该仓 server 返回 HTTP ' + response.status + '：' + shortText(text || '没有输出'),
  });
}

async function handleSyncRunRoute(req, res, options = {}) {
  const method = String(req?.method ?? 'GET').toUpperCase();
  if (method !== 'POST') {
    if (typeof res?.setHeader === 'function') res.setHeader('allow', 'POST');
    sendJson(res, 405, { error: 'method not allowed', allow: 'POST' });
    return;
  }
  const guardError = startRequestGuardError(req);
  if (guardError !== null) {
    sendJson(res, 400, { error: guardError });
    return;
  }
  const parsed = await readJsonBody(req, options);
  if (parsed.error) {
    sendJson(res, 400, { error: parsed.error + '（形如 {"repo":"<仓名>","mode":"plan|write|finalize"}）' });
    return;
  }
  const body = parsed.body && typeof parsed.body === 'object' && !Array.isArray(parsed.body) ? parsed.body : {};
  const mode = typeof body.mode === 'string' ? body.mode.trim() : '';
  if (mode !== 'plan' && mode !== 'write' && mode !== 'finalize') {
    sendJson(res, 400, { error: 'mode 必须是 plan / write / finalize（收到：' + (mode || '（缺失）') + '）' });
    return;
  }
  const target = resolveSyncTarget(
    options,
    typeof body.repo === 'string' ? body.repo : '',
    typeof body.loreDir === 'string' ? body.loreDir : '',
  );
  if (target.error) {
    sendJson(res, 400, { error: target.error });
    return;
  }

  // —— 写手：先确认、先 plan、再单飞后台。任何一步不满足都**零写手 spawn**。——
  if (mode === 'write') {
    if (body.confirm !== true) {
      sendJson(res, 400, {
        error: '写手会花钱：write 必须显式 confirm:true（本请求没有启动任何子进程）。'
          + '先 GET /dsh-lore/sync/plan?repo=… 看 stale 页数，再二次确认。',
      });
      return;
    }
    const runs = options.syncRuns instanceof Map ? options.syncRuns : SYNC_RUNS;
    const key = loreKey(target.loreDir);
    const existing = key === null ? null : runs.get(key);
    if (existing && existing.exited !== true) {
      sendJson(res, 200, {
        ok: true,
        started: false,
        alreadyRunning: true,
        running: true,
        pending: existing.pending === true,
        pid: existing.pid ?? null,
        startedAt: existing.startedAt,
      });
      return;
    }

    // —— 单飞**占位提前**（计划 §7.33 #4）——
    // 旧实现在 await plan **之后**才写 runs，两个并发的 confirm 会各跑一次 plan、各 spawn 一个写手，
    // 而且两个写手往同一个 .state/sync-run.log 里写（互截日志）。现在先占位再做任何 await：
    // 第二个请求立刻看到 exited:false 的占位 → 走上面的 alreadyRunning 分支；status 也照常报 running:true
    // （占位条目 pending:true、pid:null，与「真跑起来」在同一张表里）。plan 失败 / spawn 抛错时**清除**占位。
    const clock = typeof options.now === 'function' ? options.now : () => new Date();
    const at = clock();
    const placeholder = {
      child: null,
      pid: null,
      startedAt: at instanceof Date ? at.toISOString() : String(at),
      logPath: null,
      exited: false,
      exitCode: null,
      pages: null,
      pending: true,
    };
    if (key !== null) runs.set(key, placeholder);
    // 占位前那一条若是**已结束**的运行，失败时要把它放回去——它的尾巴仍是 status 的有效读数，
    // 不该因为一次启动失败被抹掉。身份比较保证绝不删/覆盖别人（已真跑起来）的条目。
    const previous = existing && existing.exited === true ? existing : null;
    const dropPlaceholder = () => {
      if (key === null) return;
      if (runs.get(key) !== placeholder) return;
      if (previous) runs.set(key, previous);
      else runs.delete(key);
    };

    // 先跑 plan 得到「将重写多少页」（AI 工单）。失败 → 不启动写手（人话错误），并放开占位。
    const planTimeoutMs = Number.isSafeInteger(options.planTimeoutMs) && options.planTimeoutMs > 0
      ? options.planTimeoutMs
      : SYNC_PLAN_TIMEOUT_MS;
    const { result: planResult, plan } = await runSyncPlan({
      loreDir: target.loreDir, repoRoot: target.repoRoot, options, timeoutMs: planTimeoutMs,
    });
    if (!planResult.ok) {
      dropPlaceholder();
      sendJson(res, 502, {
        error: '启动写手前先跑 plan 失败，未启动写手：'
          + syncFailureText({ mode: 'plan', timeoutMs: planTimeoutMs, target, result: planResult }),
      });
      return;
    }
    if (!isPlanObject(plan)) {
      dropPlaceholder();
      sendJson(res, 502, {
        error: '启动写手前先跑 plan 失败，未启动写手：sync plan 的输出不是可用的 JSON（仓：' + target.name + '）'
          + truncationNote(planResult),
      });
      return;
    }
    const pages = plan.worklist.filter((item) => item && item.ai === true).length;

    const engineRoot = typeof options.engineRoot === 'string' && options.engineRoot !== ''
      ? options.engineRoot
      : ENGINE_ROOT;
    let started = null;
    try {
      started = startSyncWrite({
        loreDir: target.loreDir,
        repoRoot: target.repoRoot,
        engineRoot,
        spawnFn: typeof options.spawnFn === 'function' ? options.spawnFn : spawn,
        openLog: typeof options.openLog === 'function' ? options.openLog : defaultOpenLog,
        mkdir: typeof options.mkdirSync === 'function' ? options.mkdirSync : mkdirSync,
        now: clock,
        // 写手桥环境（计划 §7.36 / t-76）：后台写手进程**同样**要能走桥——它不经过 wiki 服务，
        // 是插件直接 spawn 的 node lib/sync.js write，不给这份 env 就会回落 CLI（本机必然不可用）。
        env: writerEnvOf(options, req),
      });
    } catch (e) {
      dropPlaceholder();
      sendJson(res, 200, { ok: false, error: '启动写手失败：' + String(e?.message ?? e) });
      return;
    }
    if (!started || started.ok !== true || !started.entry) {
      dropPlaceholder();
      sendJson(res, 200, { ok: false, error: '启动写手失败：' + ((started && started.error) || '未知原因') });
      return;
    }
    const entry = started.entry;
    entry.pages = pages;
    if (key !== null) runs.set(key, entry);
    sendJson(res, 200, {
      ok: true,
      started: true,
      running: true,
      pages,
      ai: pages,
      pid: entry.pid,
      startedAt: entry.startedAt,
      logPath: entry.logPath,
    });
    return;
  }

  // —— plan / finalize：确定性、同步跑（零 AI）。——
  if (mode === 'plan') {
    const planTimeoutMs = Number.isSafeInteger(options.planTimeoutMs) && options.planTimeoutMs > 0
      ? options.planTimeoutMs
      : SYNC_PLAN_TIMEOUT_MS;
    const { result: planResult, plan } = await runSyncPlan({
      loreDir: target.loreDir, repoRoot: target.repoRoot, options, timeoutMs: planTimeoutMs,
    });
    if (!planResult.ok) {
      sendJson(res, 502, { error: syncFailureText({ mode: 'plan', timeoutMs: planTimeoutMs, target, result: planResult }) });
      return;
    }
    sendJson(res, 200, {
      ok: true,
      mode: 'plan',
      result: plan ?? shortText(planResult.stdout || planResult.stderr || '没有输出', 4000),
    });
    return;
  }
  const timeoutMs = Number.isSafeInteger(options.finalizeTimeoutMs) && options.finalizeTimeoutMs > 0
    ? options.finalizeTimeoutMs
    : SYNC_FINALIZE_TIMEOUT_MS;
  const result = await runSyncCli({ mode: 'finalize', loreDir: target.loreDir, repoRoot: target.repoRoot, options, timeoutMs });
  if (!result.ok) {
    sendJson(res, 502, { error: syncFailureText({ mode, timeoutMs, target, result }) });
    return;
  }
  const output = parseJsonText(result.stdout);
  sendJson(res, 200, {
    ok: true,
    mode: 'finalize',
    result: output ?? shortText(result.stdout || result.stderr || '没有输出', 4000),
  });
}

async function handleSyncStatusRoute(req, res, options = {}) {
  const method = String(req?.method ?? 'GET').toUpperCase();
  if (method !== 'GET') {
    if (typeof res?.setHeader === 'function') res.setHeader('allow', 'GET');
    sendJson(res, 405, { error: 'method not allowed', allow: 'GET' });
    return;
  }
  const target = resolveSyncTarget(options, queryParam(req?.url, 'repo'), queryParam(req?.url, 'loreDir'));
  if (target.error) {
    sendJson(res, 400, { error: target.error });
    return;
  }
  const runs = options.syncRuns instanceof Map ? options.syncRuns : SYNC_RUNS;
  const key = loreKey(target.loreDir);
  const entry = key === null ? null : runs.get(key);
  if (!entry) {
    sendJson(res, 200, { running: false, pid: null, tail: '', startedAt: null });
    return;
  }
  let running = entry.exited !== true;
  if (running && entry.pid !== null && entry.pid !== undefined) {
    try {
      running = Boolean((typeof options.isAlive === 'function' ? options.isAlive : isPidAlive)(entry.pid));
    } catch {
      running = false;
    }
  }
  const lineCount = clampTailLines(queryParam(req?.url, 'lines'));
  sendJson(res, 200, {
    running,
    pid: entry.pid ?? null,
    tail: readRunTail(entry.logPath, lineCount, options),
    startedAt: entry.startedAt,
  });
}

// 前缀分派：/dsh-lore/sync 下四个精确路径；其余 404（与既有端点同一口径）。
export async function handleSyncRoute(req, res, options = {}) {
  try {
    const pathname = pathnameOf(req?.url);
    if (pathname === SYNC_PLAN_ROUTE_PATH) { await handleSyncPlanRoute(req, res, options); return; }
    if (pathname === SYNC_REWRITE_ROUTE_PATH) { await handleSyncRewriteRoute(req, res, options); return; }
    if (pathname === SYNC_RUN_STATUS_ROUTE_PATH) { await handleSyncStatusRoute(req, res, options); return; }
    if (pathname === SYNC_RUN_ROUTE_PATH) { await handleSyncRunRoute(req, res, options); return; }
    sendJson(res, 404, { error: 'not found' });
  } catch (e) {
    sendJson(res, 200, { ok: false, error: '同步端点异常：' + String(e?.message ?? e) });
  }
}

// ————————————————— 生成流水线代理：/dsh-lore/pipeline*（设计 §2.5）—————————————————
//
// 五个代理端点（字面量集中在这里导出，client.js 里有同值常量，测试锁一致）：
//   GET      /dsh-lore/pipeline?repo=            → 该仓 wiki server GET  /api/pipeline
//   POST     /dsh-lore/pipeline/step             → POST /api/pipeline/step
//   POST     /dsh-lore/pipeline/skip             → POST /api/pipeline/skip
//   POST     /dsh-lore/pipeline/stop             → POST /api/pipeline/stop
//   GET/PUT  /dsh-lore/pipeline/schedule         → GET/PUT /api/pipeline/schedule
//
// 规则：
//   · 仓解析与运行判定复用既有 sync 代理那一套（resolveSyncTarget / runningStateOf：只认注册表
//     里登记过的仓；pid 存活 + 端口可连才算运行）；
//   · 未运行 → 200 + { ok:false, reason:'not-running', error:人话 }（不 5xx、不崩、零 fetch）；
//   · 转发方法 / 上游路径 / 剥掉面板内部路由字段（repo / loreDir）后的查询串与 JSON 体，以及上游状态码；
//     上游回非 JSON → 502 结构化 error；
//   · 上游超时 / 连接失败 → 502 + { ok:false, reason:'upstream-timeout'|'upstream-error', error }；
//   · 请求闸沿用既有口径：GET 只判 Origin（同源）；POST/PUT 判 Origin + content-type=application/json；
//     闸门在读请求体 / 读注册表 / fetch 之前（400 = 零副作用）；
//   · 未知路径 → 404；方法不对 → 405（带 allow）；任何异常都收敛成结构化 JSON，绝不裸抛。
export const PIPELINE_ROUTE_PATH = '/dsh-lore/pipeline';
export const PIPELINE_STEP_ROUTE_PATH = '/dsh-lore/pipeline/step';
export const PIPELINE_SKIP_ROUTE_PATH = '/dsh-lore/pipeline/skip';
export const PIPELINE_STOP_ROUTE_PATH = '/dsh-lore/pipeline/stop';
export const PIPELINE_SCHEDULE_ROUTE_PATH = '/dsh-lore/pipeline/schedule';
// 代理超时分两档（设计 §2.4：map/plan/finalize 等非 AI 步在 POST /api/pipeline/step 内同步执行完才回包，
// 大仓 763 页可能远超 10 秒；client.js 给该请求 PIPELINE_REQUEST_TIMEOUT_MS=120000 的余量）：
//   · POST /dsh-lore/pipeline/step → PIPELINE_PROXY_STEP_TIMEOUT_MS（120000ms，与客户端请求超时一致）；
//   · 其余代理路由（状态 GET / skip / stop / schedule）→ PIPELINE_PROXY_TIMEOUT_MS（10000ms）。
export const PIPELINE_PROXY_TIMEOUT_MS = 10000;
export const PIPELINE_PROXY_STEP_TIMEOUT_MS = 120000;

const PIPELINE_PROXY_ROUTES = [
  { path: PIPELINE_ROUTE_PATH, upstream: '/api/pipeline', methods: ['GET'] },
  { path: PIPELINE_STEP_ROUTE_PATH, upstream: '/api/pipeline/step', methods: ['POST'] },
  { path: PIPELINE_SKIP_ROUTE_PATH, upstream: '/api/pipeline/skip', methods: ['POST'] },
  { path: PIPELINE_STOP_ROUTE_PATH, upstream: '/api/pipeline/stop', methods: ['POST'] },
  { path: PIPELINE_SCHEDULE_ROUTE_PATH, upstream: '/api/pipeline/schedule', methods: ['GET', 'PUT'] },
];

// 原始查询串（含前导 '?'；没有 query 返回 ''）。
function rawSearchOf(rawUrl) {
  const raw = typeof rawUrl === 'string' ? rawUrl : '';
  const at = raw.indexOf('?');
  return at >= 0 ? raw.slice(at) : '';
}

// repo / loreDir 只用于插件的仓解析，不属于上游 /api/pipeline* 的入参：转发前从 query 与 JSON body 剥掉，
// 其余字段（顺序、编码、嵌套结构）保持透传。
const PANEL_ROUTING_FIELDS = new Set(['repo', 'loreDir']);

function decodeQueryKey(rawKey) {
  try { return decodeURIComponent(String(rawKey).replace(/\+/g, ' ')); } catch { return String(rawKey); }
}

function stripPanelRoutingSearch(search) {
  if (typeof search !== 'string' || search === '') return '';
  const raw = search.charAt(0) === '?' ? search.slice(1) : search;
  if (raw === '') return '';
  const kept = raw.split('&').filter((part) => {
    if (part === '') return false;
    const eq = part.indexOf('=');
    const key = decodeQueryKey(eq >= 0 ? part.slice(0, eq) : part);
    return !PANEL_ROUTING_FIELDS.has(key);
  });
  return kept.length ? '?' + kept.join('&') : '';
}

function stripPanelRoutingBody(parsed) {
  return Object.fromEntries(Object.keys(parsed)
    .filter((key) => !PANEL_ROUTING_FIELDS.has(key))
    .map((key) => [key, parsed[key]]));
}

export async function handlePipelineRoute(req, res, options = {}) {
  try {
    const pathname = pathnameOf(req?.url);
    const route = PIPELINE_PROXY_ROUTES.find((candidate) => candidate.path === pathname) || null;
    if (!route) {
      sendJson(res, 404, { error: 'not found' });
      return;
    }
    const method = String(req?.method ?? 'GET').toUpperCase();
    if (!route.methods.includes(method)) {
      const allow = route.methods.join(', ');
      if (typeof res?.setHeader === 'function') res.setHeader('allow', allow);
      sendJson(res, 405, { error: 'method not allowed', allow });
      return;
    }

    // 请求闸：写操作（POST/PUT）要求同源 Origin + content-type=application/json；
    // GET 没有 body，只判 Origin（与 /dsh-lore/sync/plan 同口径）。
    const hasBody = method === 'POST' || method === 'PUT';
    const guardError = hasBody ? startRequestGuardError(req) : originGuardError(req);
    if (guardError !== null) {
      sendJson(res, 400, { error: guardError });
      return;
    }

    let body = null;
    let forwardedBody = null;
    if (hasBody) {
      const readBody = typeof options.readBody === 'function' ? options.readBody : readStartBody;
      let text = '';
      try {
        text = await readBody(req);
      } catch (e) {
        sendJson(res, 400, { error: '请求体读取失败：' + String(e?.message ?? e) });
        return;
      }
      let parsed = null;
      try {
        parsed = JSON.parse(typeof text === 'string' && text.trim() !== '' ? text : '{}');
      } catch {
        sendJson(res, 400, { error: '请求体不是合法 JSON' });
        return;
      }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        sendJson(res, 400, { error: '请求体必须是一个 JSON 对象' });
        return;
      }
      body = parsed;
      forwardedBody = JSON.stringify(stripPanelRoutingBody(parsed));
    }

    // 仓参数：GET/PUT 通常走查询串；POST 走 JSON 体里的 repo（或 loreDir），查询串作后备。
    const queryRepo = queryParam(req?.url, 'repo');
    const queryLoreDir = queryParam(req?.url, 'loreDir');
    const bodyRepo = body && typeof body.repo === 'string' ? body.repo : '';
    const bodyLoreDir = body && typeof body.loreDir === 'string' ? body.loreDir : '';
    const target = resolveSyncTarget(
      options,
      queryRepo || bodyRepo || queryLoreDir || '',
      queryLoreDir || bodyLoreDir || '',
    );
    if (target.error) {
      sendJson(res, 400, { error: target.error });
      return;
    }

    const readFile = typeof options.readFile === 'function' ? options.readFile : readFileSync;
    const servers = readRegistry(options.serversPath ?? defaultServersPath(), readFile);
    const reposForServers = readReposRegistry(options.reposPath ?? defaultReposPath(), readFile);
    const state = await runningStateOf({
      loreDir: target.loreDir,
      servers: normalizeServerEntries(servers.data, reposForServers),
      isAlive: typeof options.isAlive === 'function' ? options.isAlive : isPidAlive,
      probe: typeof options.probe === 'function' ? options.probe : probePort,
    });
    if (!state) {
      sendJson(res, 200, {
        ok: false,
        reason: 'not-running',
        error: '「' + target.name + '」的 wiki 服务没有在运行：请先启动它，再查看或操作生成流水线',
      });
      return;
    }

    const url = 'http://127.0.0.1:' + state.port + route.upstream + stripPanelRoutingSearch(rawSearchOf(req?.url));
    const defaultTimeoutMs = Number.isSafeInteger(options.pipelineProxyTimeoutMs) && options.pipelineProxyTimeoutMs > 0
      ? options.pipelineProxyTimeoutMs
      : PIPELINE_PROXY_TIMEOUT_MS;
    const stepTimeoutMs = Number.isSafeInteger(options.pipelineStepProxyTimeoutMs) && options.pipelineStepProxyTimeoutMs > 0
      ? options.pipelineStepProxyTimeoutMs
      : PIPELINE_PROXY_STEP_TIMEOUT_MS;
    const timeoutMs = route.path === PIPELINE_STEP_ROUTE_PATH ? stepTimeoutMs : defaultTimeoutMs;
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    const fetchFn = typeof options.fetchFn === 'function' ? options.fetchFn : fetch;
    const headers = { accept: 'application/json' };
    if (hasBody) headers['content-type'] = 'application/json';
    const init = { method, headers };
    if (hasBody) init.body = forwardedBody;
    if (controller) init.signal = controller.signal;
    let response = null;
    let text = '';
    let upstreamTimer = null;
    let timedOut = false;
    try {
      response = await Promise.race([
        fetchFn(url, init),
        new Promise((_, reject) => {
          upstreamTimer = setTimeout(() => {
            timedOut = true;
            try { controller?.abort?.(); } catch { /* 已结束 */ }
            reject(new Error('上游超时'));
          }, timeoutMs);
        }),
      ]);
      text = await response.text();
    } catch (e) {
      sendJson(res, 502, {
        ok: false,
        reason: timedOut ? 'upstream-timeout' : 'upstream-error',
        error: timedOut
          ? '代理到该仓 server 超时：' + waitHuman(timeoutMs) + '内没有等到回应（仓：' + target.name + '）'
          : '代理到该仓 server 失败（' + target.name + '）：' + shortText(e?.message ?? e),
      });
      return;
    } finally {
      if (upstreamTimer) clearTimeout(upstreamTimer);
    }
    const upstream = parseJsonText(text);
    if (upstream === null || typeof upstream !== 'object') {
      sendJson(res, 502, {
        ok: false,
        reason: 'upstream-invalid',
        error: '该仓 server 返回了非 JSON（HTTP ' + response.status + '）：' + shortText(text || '没有输出'),
      });
      return;
    }
    const status = Number.isSafeInteger(response.status) && response.status >= 100 && response.status <= 599
      ? response.status
      : 200;
    sendJson(res, status, upstream);
  } catch (e) {
    sendJson(res, 200, { ok: false, reason: 'proxy-error', error: '流水线代理异常：' + String(e?.message ?? e) });
  }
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
// 桥重启原因的**闭集**（§7.43 补丁 / t-85-4）：端口轮换 / 令牌轮换 / 两者同时变。
// 自检端点只认这三个值，其余一律 null（不编造原因）。
export const BRIDGE_RESTART_REASONS = new Set(['port', 'token', 'both']);

const stringOrNull = (value) => (typeof value === 'string' ? value : null);

// buildSelfcheckPayload(state) → 端点返回的**固定形状**：
//   { appliedAt, applyCount, tools:[{name, ok, error}], toolsService:{present, registerType},
//     routes:[...], plugin:{name, version, entry}, warnings:[...最近 20 条...],
//     bridgeRestarts:[{repo, from, to, reason, at}] }
// 归一规则（写死，别在客户端再猜一遍）：
//   · 缺字段 / 类型不对 → 给**诚实的空值**（null / 0 / 空数组 / 'undefined'），绝不编造；
//   · tools 条目必须带字符串 name，ok 只认 true（其余 = false），error 保留**原文**（NotNull 时 String 化）；
//   · warnings 取**末尾** SELFCHECK_WARN_LIMIT 条（环形缓冲语义：最新的在后）；
//   · bridgeRestarts（§7.43 / S3）只报**本进程做过的**重启；没做过就是 []（不猜、不补历史）。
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
  // 桥端口重启记录（§7.43 / S3 + t-85 补丁-4）：形状固定 {repo, from, to, reason, at}；
  // 坏条目跳过而不是塞假数据。from 可以是 null（原来是「没记录过端口」），to 必须是端口号
  // （记录时本来就是合法端口），reason 只认 'port' | 'token' | 'both'（其余 → null，不编造）。
  const bridgeRestarts = (Array.isArray(source.bridgeRestarts) ? source.bridgeRestarts : [])
    .filter((item) => item && typeof item === 'object'
      && typeof item.repo === 'string' && item.repo !== '')
    .map((item) => ({
      repo: item.repo,
      from: Number.isSafeInteger(item.from) && item.from > 0 ? item.from : null,
      to: Number.isSafeInteger(item.to) && item.to > 0 ? item.to : null,
      reason: BRIDGE_RESTART_REASONS.has(item.reason) ? item.reason : null,
      at: typeof item.at === 'string' && item.at !== '' ? item.at : null,
    }));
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
    bridgeRestarts,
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
//   options.bridge                           { available, hostPort, tokenHash? }（§7.43 / S3 + t-86：
//                                            每仓 bridge{port,stale}，stale 同时看端口与令牌指纹）；
//                                            缺省 / 不给 tokenHash = 不输出 bridge 或只比端口（旧形状逐字不变）
//
// 返回面（不抛错、不 500）：
//   · GET 正常                     → 200 { repos: [...] }
//   · 注册表文件不存在（ENOENT）    → 200 { repos: [...] }，**不加 note**（常规首启，不是故障）
//   · 注册表存在但坏 / 其它 IO 失败 → 200 { repos: [...], note: '<repos|servers> 注册表读不到[；…]' }
//                                    （逐注册表点名；两个都坏时两段用 '；' 连接，repos 自然为空）
//   · 非 GET                       → 405 { error: 'method not allowed', allow: 'GET' }
//   · 非本路径                     → 404 { error: 'not found' }
export async function handleReposRoute(req, res, options = {}) {
  try {
    const pathname = pathnameOf(req?.url);
    // 前缀路由（kind:'prefix'）会把 /dsh-lore/repos/* 一并送进来：两个写端点是它的子路径（t-72 / S2），
    // 其余子路径仍是 404（既有语义不变）。
    if (pathname === REPOS_ADD_ROUTE_PATH) {
      await handleReposAdd(req, res, options);
      return;
    }
    if (pathname === REPOS_REMOVE_ROUTE_PATH) {
      await handleReposRemove(req, res, options);
      return;
    }
    if (pathname !== REPOS_ROUTE_PATH) {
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

  const bridge = options.bridge && typeof options.bridge === 'object' ? options.bridge : null;
  const payload = {
    repos: buildReposView({ repos: repos.data, servers: servers.data, isAlive, bridge }),
  };
  // 只有「文件存在但读不懂」才提示；文件不存在是常规首启（从未起过服务时 servers.json 本来就没有），
  // 提示要**逐注册表点名**，用户才知道去修哪一个。两个都坏时两段用 '；' 连接。
  const unreadable = [];
  if (repos.state === 'bad') unreadable.push(REGISTRY_UNREADABLE_NOTES.repos);
  if (servers.state === 'bad') unreadable.push(REGISTRY_UNREADABLE_NOTES.servers);
  if (unreadable.length > 0) payload.note = unreadable.join('；');

    sendJson(res, 200, payload);
  } catch (e) {
    // 永不把异常抛给宿主（GET 白屏 / 未处理 rejection）：读端点降级成「空列表 + 一句提示」，
    // 写端点收敛成人话 error——两者都不用 5xx（面板据字段显示，不会因为一次异常白屏）。
    const message = String(e?.message ?? e);
    const method = String(req?.method ?? 'GET').toUpperCase();
    if (method === 'GET') sendJson(res, 200, { repos: [], note: '看板端点异常：' + message });
    else sendJson(res, 200, { ok: false, error: '看板端点异常：' + message });
  }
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
//   · 有界等待（默认 30s，t-89 从 10s 抬高）：轮询注册表 + 端口可连；超时返回**人话错误**（HTTP 200，不用 5xx）；
//   · **绝不 kill** 任何进程；**失败不写注册表**（注册表只由 serve.js 自己写）。
//
// 已运行判定与 GET /dsh-lore/repos 的 running 略有不同：这里还要求**端口可连**——面板要拿它当
// iframe 的 src，光有存活 pid 不够（进程活着但端口没起来时嵌进去只会白屏）。

export const START_ROUTE_PATH = '/dsh-lore/start';

// 有界等待的默认值。t-89：10s 太短（真机冷启动常超时 → 对账 restart-failed），抬到 30s；
// 对账（reconcileBridgePorts）与启动端点（startRepo / handleStartRoute）共用这一份缺省。
// 客户端 client.js 的 SERVER_START_TIMEOUT_MS 必须与这里相等（跨 bundle 无法共享模块，测试锁相等）。
export const START_TIMEOUT_MS = 30000;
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

// ————————————————— 桥端口 + 令牌记忆（计划 §7.43 / t-84，§7.43 补丁 / t-85）—————————————————
//
// 真机坑（2026-12-12）：DSH 重启后宿主端口从 61294 变成 54551；上一实例启动的 wiki 子进程**还活着**，
// env 里的 LORE_WRITER_BRIDGE 仍指向旧端口 → 引擎写页得到 {ok:false, reason:'unreachable'}。
// 手动重启（CLI stop + 插件 start）立刻恢复（via:'plugin-bridge'）。
//
// **同端口复用**的坑（t-85，eng 在 t-84 报告里指出）：DSH 重启后端口**恰好相同**时，端口对账命中「一致」
// → 不重启；但插件每个进程都生成**新令牌**（index.mjs 的 WRITER_TOKEN），旧子进程 env 里仍是旧令牌 →
// 桥端点回 400 {ok:false, reason:'bad-request', error:'写手令牌不匹配…'}，引擎这一步失败，用户看到
// 「写手没回答」。所以 stale 判据必须**同时**看端口与令牌指纹。
//
// 因此这里落三件事：
//   S1 记：插件启动 wiki 时把**注入的宿主端口**与**注入令牌的指纹**记进 servers.json 该条目
//          （bridgePort / bridgeTokenHash / bridgeInjectedAt）。指纹 = sha256(token) 前 12 位 hex，
//          **绝不落明文令牌**——servers.json 是磁盘上的普通 JSON，写令牌等于把它泄露到磁盘。
//   S2 对账：attach（apply）时一次性核对「记录端口 vs 当前宿主端口」**且**「记录指纹 vs 当前令牌指纹」，
//          任一不符（含字段缺失）才 kill + 重启 + 重记；
//   S3 可观测：GET /dsh-lore/repos 的 bridge{port,stale} 与 /dsh-lore/selfcheck 的 bridgeRestarts
//          （每条重启带 reason: 'port' | 'token' | 'both'，事后能分清是哪一类轮换）。
//          **t-86**：repos 的 stale 也走令牌口径（宿主传 bridge.tokenHash 时）—— 只修对账、不修这个读数，
//          同端口轮换令牌后 UI 会显示 stale:false，而桥其实已被旧令牌的 401 打断（假绿比不报更坏）。
//
// 纪律写死（与设计 §7.43 + t-85 补丁逐条对齐）：
//   · **只记真的注入了桥的那次启动**；没注入就不写这三个字段（旧格式完全兼容）；
//   · 「已经在跑」的启动请求**不记**——请求里的 env 并没有注入到那个已有进程，记下来是假读数；
//   · 对账只在桥可用（宿主有 llm）且当前宿主端口可知时动手；否则**一律不动**（不猜端口）；
//   · 只有在 entry.port 上探活成功**且** isAlive(entry.pid) 时才 kill（避免误杀复用 pid 的无关进程）；
//   · kill 抛错 → 捕获、如实记录，不崩、不影响其它仓；重启失败同样只记录；
//   · 幂等：端口与令牌指纹**都**与当前一致 → 零动作零写入（连 skipped 都不记）；
//   · 一个仓一次对账**最多重启一次**：端口异 + 令牌异合并成 reason:'both'，**绝不重启两次**。
export const BRIDGE_PORT_KEY = 'bridgePort';
export const BRIDGE_INJECTED_AT_KEY = 'bridgeInjectedAt';
export const BRIDGE_RESTARTED_AT_KEY = 'bridgeRestartedAt';
// 令牌指纹（t-85）：只存 sha256(token) 前 12 位 hex，**绝不存明文令牌**。
export const BRIDGE_TOKEN_HASH_KEY = 'bridgeTokenHash';
export const BRIDGE_TOKEN_HASH_HEX_LEN = 12;
const BRIDGE_TOKEN_HASH_PATTERN = /^[0-9a-f]{12}$/;

// 对账时等待被 kill 的进程**真正消失**的上限。不等待会撞出 startRepo 的 already-running 分支
// （旧进程还活着、旧端口还可连）——那会把旧 env 的服务当成「重启完成」，于是记下一个假的 bridgePort。
export const BRIDGE_KILL_TIMEOUT_MS = 2000;

// 一次注入记录的时间戳（Date 或函数，都收敛成 ISO 串）。
function stampTime(now) {
  const value = typeof now === 'function' ? now() : now;
  return value instanceof Date ? value.toISOString() : String(value);
}

// 一条 servers 记录的桥端口读数：缺失 / 非法 → NaN（调用方据此判「未记录」）。
export function bridgePortOf(entry) {
  return normalizePort(entry && typeof entry === 'object' ? entry[BRIDGE_PORT_KEY] : undefined);
}

// 从**注入给子进程的 env** 里读回桥端口（唯一真源：我们写进去的那条 URL）。
// 没有该 env / 不是合法 URL / 没有端口 → null（= 这次启动没有注入桥，不该记）。
export function bridgePortOfEnv(env) {
  const url = env && typeof env === 'object' ? env[WRITER_BRIDGE_ENV] : null;
  if (typeof url !== 'string' || url.trim() === '') return null;
  let parsed = null;
  try { parsed = new URL(url.trim()); } catch { return null; }
  const port = Number(parsed.port);
  return Number.isSafeInteger(port) && port > 0 && port <= 65535 ? port : null;
}

// 令牌指纹（t-85）：sha256(token) 前 BRIDGE_TOKEN_HASH_HEX_LEN 位 hex。
// 令牌缺失 / 空串 / 非字符串 → null（= 这次没有可记的指纹，调用方据此不写半截记录）。
// **只出指纹、不出令牌**：servers.json 是磁盘上的普通 JSON，明文令牌落盘等于泄露。
export function bridgeTokenHashOf(token) {
  if (typeof token !== 'string' || token === '') return null;
  return createHash('sha256').update(token, 'utf8').digest('hex').slice(0, BRIDGE_TOKEN_HASH_HEX_LEN);
}

// 从**注入给子进程的 env** 里读回令牌指纹（与 bridgePortOfEnv 同一真源：我们写进去的那份 env）。
// 没有令牌 env → null（这次启动没注入可用的桥令牌）。
export function bridgeTokenHashOfEnv(env) {
  const token = env && typeof env === 'object' ? env[WRITER_TOKEN_ENV] : null;
  return bridgeTokenHashOf(token);
}

// 一条 servers 记录的令牌指纹读数：缺失 / 形状不合法（长度不对、非小写 hex）→ null。
// null 与「当前指纹」永不相等 → 旧条目（无 bridgeTokenHash）**一律算 stale**（设计 t-85-2 的「含缺失」）。
export function bridgeTokenHashRecorded(entry) {
  const value = entry && typeof entry === 'object' ? entry[BRIDGE_TOKEN_HASH_KEY] : undefined;
  return typeof value === 'string' && BRIDGE_TOKEN_HASH_PATTERN.test(value) ? value : null;
}

// 当前宿主端口。宿主的 WebServer 服务（@deepseek-ai/dsh-host-webserver）暴露 `get port()`
// ——listen 成功后 listenedPort 才有值，而本插件 inject 了 'webServer'，apply 时服务已就绪。
// 拿不到（服务缺失 / 还没 listen / 形状不认识）→ null：**绝不猜端口**（猜错就会杀掉本不该动的服务）。
export function hostPortOf(ctx) {
  let service = null;
  if (typeof ctx?.get === 'function') {
    try { service = ctx.get('webServer'); } catch { service = null; }
  }
  if (!service && ctx && typeof ctx === 'object') service = ctx.webServer ?? null;
  if (!service) return null;
  // 服务代理在未激活时读属性也可能抛——属性访问也必须在闸内，否则一次装配期读端口就能把 apply 带崩。
  let direct = NaN;
  try { direct = normalizePort(service.port); } catch { direct = NaN; }
  if (direct > 0 && direct <= 65535) return direct;
  if (typeof service.getOrigin === 'function') {
    try {
      const parsed = new URL(String(service.getOrigin()));
      const port = Number(parsed.port);
      if (Number.isSafeInteger(port) && port > 0 && port <= 65535) return port;
    } catch { /* 还没 listen / 地址不可表达 → 当作拿不到 */ }
  }
  return null;
}

// 由「宿主端口 + 共享令牌」拼出要注入的桥 env（形状与请求期 writerEnvOf 完全一致）。
// 对账发生在 apply，没有请求可以借 host 头，所以端口必须显式给出；给不出来 → null（不注入）。
export function writerBridgeEnvForPort(port, token) {
  const value = normalizePort(port);
  if (!(value > 0 && value <= 65535)) return null;
  if (typeof token !== 'string' || token === '') return null;
  return {
    [WRITER_BRIDGE_ENV]: 'http://127.0.0.1:' + value + WRITE_ROUTE_PATH,
    [WRITER_TOKEN_ENV]: token,
  };
}

// 纯函数：把一次注入记录写进 servers 条目（返回**新数组** + 是否命中）。
// 只改**第一条**匹配条目（与 findServer / buildReposView 的「同 loreDir 取第一条」同口径）；
// 匹配用 resolve(loreDir) 相等（与注册登记去重同一口径）。
//
// t-85：端口、令牌指纹、注入时间**同写同清**——给得出合法指纹就一起写，给不出就**一并清掉**
// （绝不留下「端口是新的、指纹是旧的」这种半截记录：旧指纹会演成「看起来已轮换、其实没轮换」，
// 那正是同端口复用这个坑本身；而没有指纹 = stale，下一次对账会自己补上）。
export function bridgeStampPatch(entries, loreDir, { bridgePort, at, tokenHash = null, restarted = false, repos = [] } = {}) {
  const list = Array.isArray(entries) ? entries : [];
  // t-89：写出时也把 loreDir 归一为绝对路径（旧 servers.json 可能带相对条目录入）。
  const normalizedEntries = normalizeServerEntries(list, repos);
  const targetLoreDir = normalizeLoreDir(loreDir, repos) || loreDir;
  const key = loreKey(targetLoreDir);
  const hash = typeof tokenHash === 'string' && BRIDGE_TOKEN_HASH_PATTERN.test(tokenHash) ? tokenHash : null;
  let updated = false;
  let entry = null;
  const next = normalizedEntries.map((raw) => {
    if (updated || !raw || typeof raw !== 'object' || typeof raw.loreDir !== 'string') return raw;
    if (key === null || loreKey(raw.loreDir) !== key) return raw;
    updated = true;
    entry = Object.assign({}, raw, {
      [BRIDGE_PORT_KEY]: bridgePort,
      // 这次**确实**又注入了一遍 env（重启 = 重新注入），两个时间戳都刷新；
      // bridgeRestartedAt 只是「这次是插件在对账里重启的」的额外证据（设计 §7.43-2 的字段）。
      [BRIDGE_INJECTED_AT_KEY]: at,
    });
    if (hash !== null) entry[BRIDGE_TOKEN_HASH_KEY] = hash;
    else delete entry[BRIDGE_TOKEN_HASH_KEY];
    if (restarted) entry[BRIDGE_RESTARTED_AT_KEY] = at;
    return entry;
  });
  return { entries: next, updated, entry };
}

// 把一次注入记录落盘（端口 + 令牌指纹 + 注入时间；原子写：tmp + rename，与 repos.json 同一份实现）。
// 永不抛：失败收敛成 { ok:false, error }，调用方（startRepo / 对账）如实带回，不静默吞。
export function recordBridgeStamp({
  serversPath = defaultServersPath(),
  reposPath = defaultReposPath(),
  repos = null,
  loreDir,
  bridgePort,
  // 令牌指纹（t-85）：sha256(token) 前 12 位 hex；null = 这次拿不到指纹（该字段随记录一起清掉）。
  tokenHash = null,
  at = new Date().toISOString(),
  restarted = false,
  readFile = readFileSync,
  writeFile = writeFileSync,
  mkdir = mkdirSync,
  rename = renameSync,
} = {}) {
  const port = normalizePort(bridgePort);
  if (!(port > 0 && port <= 65535)) return { ok: false, error: 'invalid-port' };
  if (typeof loreDir !== 'string' || loreDir.trim() === '') return { ok: false, error: 'invalid-loreDir' };
  const registry = readRegistry(serversPath, readFile);
  if (registry.state !== 'ok') {
    return { ok: false, error: registry.state === 'missing' ? 'no-entry' : 'servers-unreadable' };
  }
  const reposList = Array.isArray(repos) ? repos : readReposRegistry(reposPath, readFile);
  const patched = bridgeStampPatch(registry.data, loreDir, { bridgePort: port, at, tokenHash, restarted, repos: reposList });
  if (!patched.updated) return { ok: false, error: 'no-entry' };
  try {
    writeRegistryFile(serversPath, patched.entries, writeFile, { mkdir, rename });
  } catch (e) {
    return { ok: false, error: 'write-failed: ' + String(e?.message ?? e) };
  }
  return { ok: true, entry: patched.entry };
}

// 默认 kill：SIGTERM（serve 的 server 没有父窗口依赖，信号即可退出）。测试注入假实现。
function killProcess(pid) {
  process.kill(pid, 'SIGTERM');
}

// reconcileBridgePorts({ hostPort, token, ...注入项 }) → 对账结果
//
//   { ran, hostPort, checked, unchanged, restarted:[{repo,from,to,reason,at}],
//     skipped:[{repo,reason,detail?,from?,error?}], note?, reason? }
//
// 语义（设计 §7.43-2 + t-85 补丁，逐条写死）：
//   · hostPort 不可知 / 令牌缺失 → ran:false + reason（**零副作用**）；
//   · servers.json 读不到（坏）→ checked:0 + note（照 repos 端点同款提示），不抛；
//   · 对每个条目 stale = 「记录端口 ≠ 当前端口」**或**「记录令牌指纹 ≠ 当前令牌指纹」（两者含缺失）；
//     都不 stale → 零动作（unchanged++）；
//     stale（t-89 修正，不再因旧进程已死/端口已关就跳过）：
//       · pid 活 + entry.port 探活成功（正常老服务）→ 先核对再 kill、等它消失 → startRepo 重启；
//       · pid 不在（!isAlive）→ 无需 kill → 直接 startRepo 重启（记录 restarted）；
//       · pid 在但端口探活失败 → **不 kill**（避免误杀复用 pid 的无关进程）→ 直接 startRepo 启动新实例；
//     重启注入**当前端口 + 当前令牌**的桥 env，写新 bridgePort/bridgeTokenHash/bridgeInjectedAt/
//     bridgeRestartedAt；两类不符合并成**一次**重启，reason 记 'port'|'token'|'both'；
//   · 相对 loreDir（如 '.lore'）读入/对账/写出时归一为绝对路径（优先 repos 注册表最长匹配，找不到 resolve）；
//   · 条目本身没有 pid/端口 → 仍记 skipped reason:'not-running'（既有 skipped 语义保留）；
//   · kill 抛错 → skipped reason:'kill-failed' + 原文，**继续下一个仓**（绝不崩）；
//   · 重启失败 / 超时 → skipped reason:'restart-failed' + 人话原文，继续下一个仓；
//     为了让「仓库启动后立刻可见」，条目更新由 startRepo 自己完成（同一份注入项），这里只补 bridgeRestartedAt。
export async function reconcileBridgePorts({
  hostPort,
  token = '',
  serversPath = defaultServersPath(),
  reposPath = defaultReposPath(),
  readFile = readFileSync,
  writeFile = writeFileSync,
  mkdir = mkdirSync,
  rename = renameSync,
  isAlive = isPidAlive,
  kill = killProcess,
  probe = probePort,
  spawnFn = spawn,
  engineRoot = ENGINE_ROOT,
  timeoutMs = START_TIMEOUT_MS,
  pollMs = START_POLL_MS,
  killTimeoutMs = BRIDGE_KILL_TIMEOUT_MS,
  now = () => new Date(),
} = {}) {
  const port = normalizePort(hostPort);
  const result = {
    ran: false,
    hostPort: port > 0 && port <= 65535 ? port : null,
    checked: 0,
    unchanged: 0,
    restarted: [],
    skipped: [],
  };
  if (!(result.hostPort > 0)) { result.reason = 'no-host-port'; return result; }
  const env = writerBridgeEnvForPort(result.hostPort, token);
  if (!env) { result.reason = 'no-bridge-env'; return result; }
  // 当前进程的令牌指纹（t-85）：env 校验已经要求令牌是非空字符串，所以这里必有值；
  // 万一算不出来（实现漂移）就退化成「只按端口对账」——绝不因为指纹算不出就杀掉所有服务。
  const currentHash = bridgeTokenHashOf(token);
  result.ran = true;

  const registry = readRegistry(serversPath, readFile);
  if (registry.state === 'bad') {
    result.note = REGISTRY_UNREADABLE_NOTES.servers;
    return result;
  }
  result.checked = registry.data.length;

  // repos 注册表：既给 restarted 记录提供仓名 label，也给相对 loreDir 归一提供真实路径（t-89）。
  // 读不到 → 空数组（不抛、不编造）。
  const repos = readReposRegistry(reposPath, readFile);
  const names = new Map();
  for (const repo of repos) {
    if (!repo || typeof repo.loreDir !== 'string' || repo.loreDir.trim() === '') continue;
    const normalized = normalizeLoreDir(repo.loreDir, repos) || resolve(repo.loreDir);
    const key = loreKey(normalized);
    if (key === null || names.has(key)) continue;
    names.set(key, typeof repo.name === 'string' && repo.name.trim() !== '' ? repo.name : normalized);
  }

  // 读入归一：相对 loreDir 先按 repos 注册表（最长匹配）/ resolve 变成绝对路径，后续对账/启动/写回都用绝对值。
  const servers = normalizeServerEntries(registry.data, repos);
  for (const entry of servers) {
    if (!entry || typeof entry !== 'object' || typeof entry.loreDir !== 'string' || entry.loreDir.trim() === '') continue;
    const key = loreKey(entry.loreDir);
    // 只对账 repos.json 里已登记的仓：servers.json 可能留着被移除/历史遗留的孤儿条目（如旧的 profile/.lore），
    // 它们不在白名单内，绝不该触发重启、30 秒超时与自检告警（与 /dsh-lore/start 的登记白名单同一口径）。
    if (key === null || !names.has(key)) continue;
    const label = names.get(key) || entry.loreDir;
    const recorded = bridgePortOf(entry);
    const recordedHash = bridgeTokenHashRecorded(entry);
    const portMismatch = recorded !== result.hostPort;
    // 指纹缺失（旧条目）/ 形状不对 / 与当前不同都算 token stale（设计 t-85-2「含字段缺失」）。
    // currentHash 为 null 时（理论上到不了）**跳过令牌判据**——否则所有条目每轮都会 stale。
    const tokenMismatch = currentHash !== null && recordedHash !== currentHash;
    if (!portMismatch && !tokenMismatch) { result.unchanged += 1; continue; }   // 幂等：零动作零写入
    const mismatch = portMismatch && tokenMismatch ? 'both' : (portMismatch ? 'port' : 'token');
    const from = Number.isNaN(recorded) ? null : recorded;

    const serverPort = normalizePort(entry.port);
    const pid = Number.isSafeInteger(entry.pid) && entry.pid > 0 ? entry.pid : null;
    if (!(serverPort > 0) || pid === null) {
      result.skipped.push({ repo: label, reason: 'not-running', from });
      continue;
    }
    let alive = false;
    try { alive = Boolean(isAlive(pid)); } catch { alive = false; }
    let open = false;
    if (alive) {
      // pid 还在：探活确认端口上是否仍是我们的服务。
      try { open = Boolean(await probe(serverPort)); } catch { open = false; }
    }
    if (alive && open) {
      // 正常老服务（pid 活 + 端口可达）→ 先核对再 kill，等它真正消失后重启。
      try {
        kill(pid);
      } catch (e) {
        result.skipped.push({ repo: label, reason: 'kill-failed', from, error: shortText(e?.message ?? e) });
        continue;
      }
      const deadline = Date.now() + Math.max(0, killTimeoutMs);
      let stillAlive = true;
      for (;;) {
        try { stillAlive = Boolean(isAlive(pid)); } catch { stillAlive = true; }
        if (!stillAlive) break;
        if (Date.now() >= deadline) break;
        await sleep(pollMs);
      }
      if (stillAlive) {
        // kill 发出去了但进程还在：不硬起第二个（那会出现两个服务抢同一份注册表）——如实记下。
        result.skipped.push({ repo: label, reason: 'kill-ineffective', from });
        continue;
      }
    }
    // t-89：!alive（pid 已死）或 alive && !open（pid 可能被复用、端口早已失联）都不 kill：
    // 直接按当前端口 + 令牌启动新实例（startRepo）。旧 pid 已死无需 kill；pid 活着但探不到服务时
    // 杀它可能误杀复用该 pid 的无关进程。

    let started = null;
    try {
      started = await startRepo({
        repo: { loreDir: entry.loreDir },
        readFile,
        isAlive,
        probe,
        spawnFn,
        engineRoot,
        serversPath,
        reposPath,
        repos,
        timeoutMs,
        pollMs,
        env,
        writeFile,
        mkdir,
        rename,
        now,
      });
    } catch (e) {
      result.skipped.push({ repo: label, reason: 'restart-failed', from, error: shortText(e?.message ?? e) });
      continue;
    }
    if (!started || started.running !== true) {
      result.skipped.push({
        repo: label,
        reason: 'restart-failed',
        from,
        error: shortText(started?.error ?? '启动没有返回 running:true'),
      });
      continue;
    }

    // 重启成功：startRepo 已写 bridgeInjectedAt；这里补 bridgeRestartedAt（设计 §7.43-2），
    // 并把最终值钉在**本次端口**上。写失败不谎报成功——记一条 skipped 但 restarted 照记（重启是事实）。
    const at = stampTime(now);
    const stamp = recordBridgeStamp({
      serversPath, reposPath, repos, loreDir: entry.loreDir, bridgePort: result.hostPort, tokenHash: currentHash, at, restarted: true,
      readFile, writeFile, mkdir, rename,
    });
    if (!stamp || stamp.ok !== true) {
      result.skipped.push({ repo: label, reason: 'stamp-failed', from, error: shortText(stamp?.error ?? '未知') });
    }
    // reason 写进记录本身（§7.43 补丁-4）：自检的 bridgeRestarts 原样带出，事后能分清是哪一类轮换。
    result.restarted.push({ repo: label, from, to: result.hostPort, reason: mismatch, at });
  }
  return result;
}

// 读请求体（node IncomingMessage 是 async iterable；大小有上限，不无界吃内存）。
// 超限的错误**带 code**（写入桥端点据此回 reason:'body-too-large'，而不是靠匹配中文文案）。
async function readStartBody(req, limit = MAX_START_BODY_BYTES) {
  if (!req || typeof req[Symbol.asyncIterator] !== 'function') return '';
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
    size += buf.length;
    if (size > limit) {
      const error = new Error('请求体过大（> ' + limit + ' 字节）');
      error.code = 'BODY_TOO_LARGE';
      throw error;
    }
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

// 同源闸的**单一实现**：null = 放行；否则是人话错误文本。
// 抽出来是因为 GET 端点（/dsh-lore/sync/plan）只判 Origin、不判 content-type（GET 根本没有 body），
// 但错误文案必须与 POST 端点逐字一致（计划 §7.33 #3）。
export function originGuardError(req) {
  if (isSameOriginRequest(req)) return null;
  const origin = headerValue(req, 'origin');
  return 'Origin 不是宿主自身源（收到：' + (origin === null ? '（缺失）' : origin)
    + '）——本端点只接受宿主页面自己的请求';
}

// 写手桥环境（计划 §7.36 / t-76）：由宿主（index.mjs）注入的 `writerEnv(req)` 决定。
// 返回 { LORE_WRITER_BRIDGE, LORE_WRITER_TOKEN } 或 null（null = 不注入，子进程继承宿主环境，
// 引擎回落既有 CLI 行为——绝不会拿一个假的环境变量假装可用）。键值都必须是字符串。
export function writerEnvOf(options, req) {
  if (typeof options?.writerEnv !== 'function') return null;
  let env = null;
  try { env = options.writerEnv(req); } catch { return null; }
  if (!env || typeof env !== 'object' || Array.isArray(env)) return null;
  const entries = Object.entries(env)
    .filter(([key, value]) => typeof key === 'string' && key !== '' && typeof value === 'string' && value !== '');
  return entries.length ? Object.fromEntries(entries) : null;
}

// 两道闸的合并判定：null = 放行；否则是**人话**错误文本（调用方直接 400 回出去）。逐字固定，测试按此断言。
export function startRequestGuardError(req) {
  const contentType = headerValue(req, 'content-type');
  if (!isJsonContentType(contentType)) {
    return 'content-type 必须是 application/json（收到：'
      + (contentType === null ? '（缺失）' : contentType) + '）——本端点只接受宿主页面自己的 JSON 请求';
  }
  return originGuardError(req);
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

// startRepo({ repo, ...注入项 }) → { running:true, port, url, bridge? } | { running:false, error }
//
// 注入项（测试用假实现，生产用缺省）：
//   readFile   (path, 'utf8') => string        注册表读取
//   isAlive    (pid) => boolean                进程存活
//   probe      (port) => Promise<boolean>      端口可连
//   spawnFn    (cmd, args, options) => child   起子进程
//   engineRoot 引擎根（**缺省 = 从 import.meta.url 推**；注入只为单测断言）
//   timeoutMs / pollMs                         有界等待
//   env        bridge env（注入给子进程；null = 不注入）
//   writeFile / mkdir / rename / now           桥端口记账的写入面（§7.43 / S1）
//
// 语义写死：**已运行 → 零 spawn、也不记账**（请求里的 env 没有注入到那个已有进程）；
// 未运行 → **恰好一次** spawn；完成后轮询注册表 + 端口；超时 → 人话 error（不抛）；**绝不 kill**；
// **只在真的注入了桥 env 的成功启动上**写 servers.json 该条目的 bridgePort / bridgeTokenHash /
// bridgeInjectedAt（没注入就一个字节都不写 → 旧格式完全兼容）；记账失败不改变启动结果，只把原因带回
// bridge.error。bridgeTokenHash 是注入令牌的 sha256 前 12 位（t-85），明文令牌绝不落盘。
export async function startRepo({
  repo,
  readFile = readFileSync,
  isAlive = isPidAlive,
  probe = probePort,
  spawnFn = spawn,
  engineRoot = ENGINE_ROOT,
  serversPath = defaultServersPath(),
  reposPath = defaultReposPath(),
  repos = null,
  exists = existsSync,
  timeoutMs = START_TIMEOUT_MS,
  pollMs = START_POLL_MS,
  // 写手桥环境（计划 §7.36 / t-76）：起 wiki 时把它注入子进程（serve.js → server.js 逐级继承）。
  // null = 不注入（继承宿主环境）——没配桥时行为逐字不变。
  env = null,
  // 桥端口记忆（计划 §7.43 / S1）需要的写入面（测试注入假实现；缺省走真实原子写）。
  writeFile = writeFileSync,
  mkdir = mkdirSync,
  rename = renameSync,
  now = () => new Date(),
} = {}) {
  const reposList = Array.isArray(repos) ? repos : readReposRegistry(reposPath, readFile);
  // t-89：新写入/新启动的条目必须是绝对路径。
  const loreDir = normalizeLoreDir(repo?.loreDir, reposList) || repo?.loreDir;
  const readServers = () => normalizeServerEntries(readRegistry(serversPath, readFile).data, reposList);

  // 1) 已在跑 → 直接回答，零 spawn（点两下不会起两个服务）。
  const already = await runningStateOf({ loreDir, servers: readServers(), isAlive, probe });
  if (already) return already;

  // 2) 起子进程：detached + unref，让它活得比宿主请求长（Windows 上宿主 job object 仍可能带走整棵
  //    进程树——那是宿主行为，本端点只负责「打开面板时把它拉起来」，见计划 §7.25 真机事实）。
  const script = serveScriptPath(engineRoot);
  // t-64 / S3：spawn 之前先确认引擎脚本真的存在。缺失时立即返回人话错误（不等待、不 spawn、不写注册表），
  // 不再白等一个超时周期。
  if (typeof exists !== 'function' || !exists(script)) {
    return {
      running: false,
      error: '启动失败：lore 引擎脚本不存在（' + script + '）——找不到 <引擎根>/lib/serve.js，'
        + '插件可能不是从完整的 lore 仓库以 link: 方式安装的；请修复引擎路径后重试（未启动任何进程）。',
    };
  }
  const spawnOptions = { detached: true, stdio: 'ignore', windowsHide: true };
  if (env) spawnOptions.env = { ...process.env, ...env };
  const child = spawnFn(process.execPath, [script, 'start', '--lore', loreDir], spawnOptions);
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
  let started = null;
  for (;;) {
    started = await runningStateOf({ loreDir, servers: readServers(), isAlive, probe });
    if (started) break;
    if (Date.now() >= deadline) break;
    await sleep(pollMs);
  }

  if (!started) {
    // 超时 → 人话 error（**不含 stderr**：stdio:'ignore' 下根本没有它；面板据 error 显示「重试」）。
    return { running: false, error: startTimeoutError({ loreDir, timeoutMs }) };
  }

  // 4) 桥端口记忆（计划 §7.43 / S1）：**只有真注入了桥 env 的那次启动**才记。
  // 记在「刚起成功」这条路上——上面「已经在跑」的分支直接 return，因为这次请求的 env 并没有
  // 注入到那个已有进程；把它的端口记成新端口就是假读数（旧 env 的坑会被掩盖）。
  const bridgePort = bridgePortOfEnv(env);
  if (bridgePort === null) return started;
  // 令牌指纹与端口同一真源（都从要注入的那份 env 里读回）：servers.json 只留 sha256 前 12 位，
  // **绝不留明文令牌**（t-85 / §7.43 补丁-1）。
  const tokenHash = bridgeTokenHashOfEnv(env);
  const stamp = recordBridgeStamp({
    serversPath,
    reposPath,
    repos: reposList,
    loreDir,
    bridgePort,
    tokenHash,
    at: stampTime(now),
    restarted: false,
    readFile,
    writeFile,
    mkdir,
    rename,
  });
  return Object.assign({}, started, {
    bridge: {
      port: bridgePort,
      recorded: stamp.ok === true,
      error: stamp.ok === true ? null : (stamp.error ?? '未知'),
    },
  });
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
//   · 启动成功 / 已在跑   → 200 { running:true, port, url, bridge? }
//                          bridge 只在这次启动真的注入了桥 env 时出现（§7.43 / S1 的记账结果）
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
      repo: Object.assign({}, repo, { loreDir: normalizeLoreDir(repo.loreDir, reposRegistry.data) || repo.loreDir }),
      readFile,
      serversPath,
      reposPath,
      repos: reposRegistry.data,
      exists: typeof options.existsSync === 'function' ? options.existsSync : existsSync,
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
      // 写手桥环境（计划 §7.36 / t-76）：只在这个请求里算一次，注入给即将起的 wiki 子进程
      // （serve.js 再 spawn server.js 时继承同一份环境，引擎在那里读 LORE_WRITER_BRIDGE）。
      env: writerEnvOf(options, req),
      // 桥端口记忆（计划 §7.43 / S1）：起成功后把**注入的宿主端口**记进 servers.json 该条目。
      // 写入面可注入（测试用假 readFile/writeFile/mkdir/rename）；缺省走真实原子写。
      writeFile: typeof options.writeFile === 'function' ? options.writeFile : writeFileSync,
      mkdir: typeof options.mkdir === 'function' ? options.mkdir : mkdirSync,
      rename: typeof options.rename === 'function' ? options.rename : renameSync,
      now: typeof options.now === 'function' ? options.now : () => new Date(),
    };

    // 单飞：同一仓并发合并。键用**解析后的注册表条目**（resolve(loreDir)），不用请求里的字符串：
    // 同一仓可能以「仓名」或「loreDir 兜底显示名」两种写法先后打进来（t-63 的二次匹配让两者等价），
    // 按请求字符串分键会让它们各起一个 serve.js——计划 §7.25「同一仓并发合并」就破了。
    // startRepo 自己的错误在下面统一转成人话（**绝不 rejected**）。
    const flights = options.flights instanceof Map ? options.flights : START_FLIGHTS;
    const flightKey = loreKey(startOptions.repo.loreDir) ?? repoName;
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

// ————————————————— 写手桥：POST /dsh-lore/write（计划 §7.36 / t-76）—————————————————
//
// 为什么要有它：本机 PATH 里没有 dsh（实测：全局 npm 与安装目录都没有可执行入口），所以「dsh 写手」
// 以前必然探测失败。但插件就住在 DSH 进程里，能直接拿宿主的模型服务（ctx.get('llm')）——于是写页
// 不再需要 CLI：引擎（lib/backend.js 的 dsh 写手）在 `LORE_WRITER_BRIDGE` 有值时把 prompt POST 到
// 这里，插件替它调一次 llm.stream 再把文本拼回去。
//
// 安全边界（计划 §7.36「安全边界」，逐条落成闸门；判定全在**读请求体 / 调 llm 之前**）：
//   ① 同源：Origin **必须存在**且等于宿主自身源（host 头）。引擎自己会带上 bridge URL 的 origin，
//      浏览器里的第三方页面则必然被挡（且它们还拿不到令牌）；
//   ② content-type 必须是 application/json（挡表单 / 图片式「简单请求」）；
//   ③ 共享令牌：请求头 x-lore-writer-token 必须等于 `LORE_WRITER_TOKEN`——令牌由插件生成并只注入给它
//      自己启动的 wiki 子进程，页面 / 别的网页都拿不到；令牌缺失（插件未启用桥）或不等 → 400；
//   ④ 请求体 ≤ 256 KiB；
//   ⑤ 不写文件、不起子进程、不把 prompt 落盘（纯转发）。
//
// 返回面（**永不 5xx 裸抛**——引擎据 ok/reason 决定失败文案，端点崩了只会让失败原因变成一句 HTTP）：
//   · 200 { ok:true, text[, textDeltaKeys] }      成功（`text` 旧块与 `text-delta` 增量块按序拼接；t-87）
//                                                 出现过 text-delta 就附 textDeltaKeys（前 3 块的键名并集，t-88）
//   · 200 { ok:false, reason:'empty-answer', chunkTypes, chars[, stopReason][, sampleChunkKeys][, textDeltaKeys] }
//                                                  收集结束但正文 trim 后为空（reasoning-only / 空白正文 /
//                                                  **只回一个 finish 块**）——**空答案不是成功**（计划 §7.40-2）；
//                                                  块类型计数供诊断；finish 块的 reason/error/stopReason 原样带出（t-83 / S2）；
//                                                  收到 text-delta 却仍空时带 sampleChunkKeys（≤3 个样本块的键名，**无内容**）
//   · 200 { ok:true, probe:true }                 探活（**零 llm 调用**；探测端点据此判「桥可达」）
//   · 200 { ok:false, reason:'no-llm' }           宿主没有 llm 服务（或没有 stream）
//   · 200 { ok:false, reason:'no-model' }         没给 model，且向宿主目录要默认模型也取不到（去设置里选模型）
//                                                  —— 此时**零 llm.stream 调用**，绝不发空请求（t-83 / S2）
//   · 200 { ok:false, reason:'llm-error', message }  llm.stream 抛错（模型名不对 / 宿主拒绝等）
//   · 400 { ok:false, reason:'bad-request' | 'body-too-large', error }  闸门 / 请求体坏（零 llm 调用）
export const WRITE_ROUTE_PATH = '/dsh-lore/write';
// 令牌头名：从引擎侧原样再导出（单一真源），插件内部的校验与引擎的发送必须同一个名字。
export { WRITER_TOKEN_HEADER };
export const WRITE_BODY_LIMIT_BYTES = 256 * 1024;
export const WRITE_LLM_SESSION_ID = 'dsh-lore-writer';
export const WRITE_LLM_PURPOSE = 'lore-write';
export const NO_LLM_MESSAGE = '宿主没有可用的 llm 服务（ctx.get("llm") 拿不到 stream）——插件桥无法写页；'
  + '请在 DSH 里确认模型服务可用，或改选 mcode 写手。';

// model 参数形如 `provider/model`（与 /api/writer/options 的候选同形）。退化形态（没有斜杠 /
// 斜杠在首尾）按「只给模型名、provider 交给宿主默认」处理——不猜、不编造 provider。
export function parseWriterModel(raw) {
  const text = typeof raw === 'string' ? raw.trim() : '';
  if (text === '') return {};
  const at = text.indexOf('/');
  if (at <= 0 || at >= text.length - 1) return { model: text };
  return { provider: text.slice(0, at), model: text.slice(at + 1) };
}

// 共享令牌的比较：等长才逐字节比（timingSafeEqual 对不等长会抛）。**空令牌一律不通过**——
// 它等于「桥没启用」，绝不能因为插件忘了生成令牌就变成「人人可写」。
export function writerTokenMatches(expected, received) {
  if (typeof expected !== 'string' || expected === '') return false;
  if (typeof received !== 'string' || received === '') return false;
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(received, 'utf8');
  if (a.length !== b.length) return false;
  try { return timingSafeEqual(a, b); } catch { return false; }
}

// 写手桥的同源闸：**Origin 必须存在且等于 host 头**（比 /dsh-lore/start 更严：那边没有 Origin 头就只做
// content-type；这里引擎自己会带 Origin，所以缺头也算不可信）。
export function writerOriginGuardError(req) {
  const origin = headerValue(req, 'origin');
  if (origin === null || origin.trim() === '') {
    return '缺少 Origin 头——写手桥只接受宿主自己发起的请求（引擎侧应带上 bridge URL 的 origin）';
  }
  const ownHost = headerValue(req, 'host');
  if (ownHost === null || ownHost.trim() === '') {
    return '缺少 host 头——无法判定请求是否同源，已拒绝';
  }
  let parsed = null;
  try { parsed = new URL(origin); } catch {
    return 'Origin 不是合法 URL（收到：' + origin + '）——写手桥只接受宿主自己发起的请求';
  }
  if (parsed.host.toLowerCase() !== ownHost.trim().toLowerCase()) {
    return 'Origin 不是宿主自身源（收到：' + origin + '）——写手桥只接受宿主自己发起的请求';
  }
  return null;
}

// 三道闸的合并判定：null = 放行；否则是**人话**错误文本（调用方 400 回出去）。逐字固定，测试按此断言。
export function writerBridgeGuardError(req, token) {
  const contentType = headerValue(req, 'content-type');
  if (!isJsonContentType(contentType)) {
    return 'content-type 必须是 application/json（收到：'
      + (contentType === null ? '（缺失）' : contentType) + '）——写手桥只接受 JSON 请求';
  }
  const originError = writerOriginGuardError(req);
  if (originError !== null) return originError;
  if (typeof token !== 'string' || token === '') {
    return '写手桥未启用：宿主没有生成共享令牌（插件未注入 ' + WRITER_TOKEN_HEADER + '，引擎应回落 CLI 行为）';
  }
  const received = headerValue(req, WRITER_TOKEN_HEADER);
  if (!writerTokenMatches(token, received)) {
    return '写手令牌不匹配（' + WRITER_TOKEN_HEADER + ' 缺失或不对）——本端点只接受插件自己启动的 wiki 子进程';
  }
  return null;
}

// 宿主 llm 服务的取用：注入面两种都认（getLlm 函数 = ctx.get('llm') 的包装；llm 对象 = 直接注入）。
// 拿不到 / 形状不对（没有 stream）→ null（调用方回 no-llm，**不假装可用**）。
function resolveLlmService(options = {}) {
  if (options.llm && typeof options.llm.stream === 'function') return options.llm;
  if (typeof options.getLlm === 'function') {
    try {
      const service = options.getLlm();
      if (service && typeof service.stream === 'function') return service;
    } catch { return null; }
  }
  return null;
}

// 一次 llm.stream 调用：请求形状与同机插件（dsh-pet）逐字一致——
//   { provider, model, sessionId, purpose, system, messages: [{ role:'user', content:[{type:'text',text}], source:{kind:'user'} }] }
//
// 正文块**形状兼容**（t-87，2026-12-12 真机缺陷）：宿主 llm.stream 发的是**增量块**——真机读数为
// `text-delta` 26 段 + `reasoning-delta` 94 段（还有 block-start / block-end / usage / finish），
// 而旧宿主/旧用例的正文块是 `type:'text'`。修复前收集器只认 `text`，真机正文被整段丢掉 → 空答案。
// 收集口径（写死）：
//   · `type:'text'`       → 取 chunk.text（旧形状，向后兼容）
//   · `type:'text-delta'` → 按序取第一个字符串字段：text → delta → deltaText（不同宿主写法不同）
//   · `reasoning` / `reasoning-delta`（以及 tool 等其它块）→ **不拼正文**，只计数
//
// 计划 §7.40-2（真机缺陷②：「空答案被当成功」）：光拼文本不够——**只回 reasoning** 的流在宿主侧是
// 成功结束，对写页却等于空答案。所以这里顺带统计**收到了哪些类型的块**（{text:n, 'text-delta':m}）
// 与正文总字符数，交给 handleWriteRoute 判「空答案」并把诊断带回去（只在失败路径出现）。
// 若 `text-delta` 收到了却仍拼不出正文，说明字段名猜错：额外留下最多 3 个样本块的 `Object.keys`
// （**只有键名，不含任何内容**），随失败路径带出（t-87）。
// t-88（诊断增强）：只要本轮流里出现过 `text-delta`，就再算一份 **textDeltaKeys** =
// 前 3 个 text-delta 块各自 `Object.keys()` 的**键名并集**（去重、首见顺序、**绝不含值**）。
// 它与 sampleChunkKeys 的差别：后者只在**失败**且仍空时出现（数组的数组，逐块看样本），
// 前者**成功与失败都带**（扁平的键名清单，一眼看出宿主到底用了哪个正文键）。
// stopReason 的来源（t-83 / S2）：宿主「只回一个 finish 块」时，真因通常写在 finish 块的
// reason / error / stopReason 上，而它此前被整块丢掉，用户只看到「空答案」。这里按这三个键
// 依次取第一个非空字符串，**原样**带给失败路径（不概括、不改写）。
const FINISH_REASON_KEYS = ['stopReason', 'reason', 'error'];
// text-delta 的正文取值优先级（首个是宿主真机形状；后两个是其它版本的等价写法）。
const TEXT_DELTA_TEXT_KEYS = ['text', 'delta', 'deltaText'];
// 样本块上限（取证用；只回键名，绝不回值）。
const SAMPLE_CHUNK_KEYS_LIMIT = 3;

// 单个块的正文片段：只认旧 `text` 与新增量 `text-delta`；取不到字符串就返回 null（只计数）。
function bodyTextOf(chunk) {
  if (chunk.type === 'text') return typeof chunk.text === 'string' ? chunk.text : null;
  if (chunk.type !== 'text-delta') return null;
  for (const key of TEXT_DELTA_TEXT_KEYS) {
    if (typeof chunk[key] === 'string') return chunk[key];
  }
  return null;
}

export async function collectLlmChunks(llm, { provider, model, system, prompt, effort } = {}) {
  // 请求形状与宿主 llm.stream 契约逐字一致：**即使没有 provider/model**，purpose / sessionId /
  // messages 也必须显式齐全（宿主按这几个字段认「这是一次写页调用」；缺了会被当成残缺请求）。
  const request = {
    sessionId: WRITE_LLM_SESSION_ID,
    purpose: WRITE_LLM_PURPOSE,
    messages: [{ role: 'user', content: [{ type: 'text', text: String(prompt ?? '') }], source: { kind: 'user' } }],
  };
  if (typeof system === 'string' && system.trim() !== '') request.system = system;
  if (typeof provider === 'string' && provider !== '') request.provider = provider;
  if (typeof model === 'string' && model !== '') request.model = model;
  // 设置页的思考强度（off/low/medium/high/max）：作为宿主 LlmRuntime 的 reasoningEffort 透传；
  // 具体模型若不支持该档位，宿主会报错回来，绝不静默换档。
  if (typeof effort === 'string' && effort.trim() !== '') request.reasoningEffort = effort.trim();
  const parts = [];
  const chunkTypes = {};
  const sampleChunkKeys = [];
  // t-88：前 3 个 text-delta 块的**键名并集**（扁平、去重、首见顺序）——成功路径也要能看出宿主
  // 用的正文键名（真机「有 text-delta 却空」正是键名猜错，而 sampleChunkKeys 只在失败路径出现）。
  const textDeltaKeys = [];
  let textDeltaKeyChunks = 0;
  let stopReason = null;
  for await (const chunk of llm.stream(request)) {
    if (!chunk || typeof chunk !== 'object') continue;
    const type = typeof chunk.type === 'string' && chunk.type !== '' ? chunk.type : 'unknown';
    chunkTypes[type] = (chunkTypes[type] || 0) + 1;
    // 正文只拼 text / text-delta；reasoning(-delta) 与其它块不进来（只计数）。
    const piece = bodyTextOf(chunk);
    if (piece !== null) parts.push(piece);
    // 字段名猜错时的取证：只留样本块的**键名**（前 N 个 text-delta 块），值一律不落到返回面。
    if (type === 'text-delta' && sampleChunkKeys.length < SAMPLE_CHUNK_KEYS_LIMIT) {
      sampleChunkKeys.push(Object.keys(chunk));
    }
    // 键名并集只取前 3 个 text-delta 块（与样本块同口径；再多也不会带来新键）。
    if (type === 'text-delta' && textDeltaKeyChunks < SAMPLE_CHUNK_KEYS_LIMIT) {
      textDeltaKeyChunks += 1;
      for (const key of Object.keys(chunk)) {
        if (!textDeltaKeys.includes(key)) textDeltaKeys.push(key);
      }
    }
    if (chunk.type === 'finish' && stopReason === null) {
      for (const key of FINISH_REASON_KEYS) {
        const value = chunk[key];
        if (typeof value === 'string' && value.trim() !== '') { stopReason = value; break; }
      }
    }
  }
  const text = parts.join('');
  return { text, chunkTypes, chars: text.length, sampleChunkKeys, textDeltaKeys, stopReason };
}

// 老签名（只取文本）：给「不关心诊断」的调用方用，含真机已确认的 reasoning-only 空文本场景。
export async function collectLlmText(llm, options = {}) {
  const { text } = await collectLlmChunks(llm, options);
  return text;
}

// 没选模型时的默认写手模型（t-83 / S2 ②）：取「第一个 provider 的第一个 model」。
// 读法与 GET /dsh-lore/llm/models 同口径（providerEntryOf / modelEntryOf 的宽容字段），不编造。
// 拿不到（没有 listProviders/listModels、目录为空、抛错）→ null；调用方据此回 no-model 并指路设置页。
// **绝不**改用「省略 provider/model 的空请求」去赌宿主默认值——真机缺陷正是那样换回一个 finish 块。
export async function firstHostLlmModel(llm) {
  if (!llm || typeof llm.listProviders !== 'function' || typeof llm.listModels !== 'function') return null;
  try {
    const providers = await Promise.resolve(llm.listProviders());
    for (const entry of Array.isArray(providers) ? providers : []) {
      const provider = providerEntryOf(entry);
      if (!provider) continue;
      let listed = [];
      try { listed = await Promise.resolve(llm.listModels(provider.provider)); }
      catch { continue; }                       // 单个 provider 抛错 → 试下一个（与模型清单端点同口径）
      for (const raw of Array.isArray(listed) ? listed : []) {
        const model = modelEntryOf(raw);
        if (model) return { provider: provider.provider, model: model.id };
      }
    }
  } catch { return null; }                       // listProviders 抛错也算「取不到」，不是 llm-error
  return null;
}

// no-model 的人话：说清「没得用」与「去哪选」。逐字固定，测试按此断言。
export const NO_MODEL_MESSAGE = '没有选模型，且宿主没有默认模型可列（listProviders / listModels 取不到）——'
  + '请去 lore 设置页选一个模型（形如 provider/model），再点一次「现在刷新」或「重试」。';

// handleWriteRoute(req, res, options) —— 只认 POST /dsh-lore/write。
//
//   options.token          共享令牌（**必需**；空 = 桥未启用，一律 400）
//   options.getLlm         () => 宿主 llm 服务（index.mjs 传 ctx.get('llm') 的包装）
//   options.llm            直接注入 llm 对象（等价；测试用）
//   options.readBody       (req, limit) => Promise<string>（测试注入口；缺省读 req 流并限长）
//   options.maxBodyBytes   请求体上限（缺省 WRITE_BODY_LIMIT_BYTES = 256 KiB）
export async function handleWriteRoute(req, res, options = {}) {
  try {
    if (pathnameOf(req?.url) !== WRITE_ROUTE_PATH) {
      sendJson(res, 404, { ok: false, error: 'not found' });
      return;
    }

    const method = String(req?.method ?? 'GET').toUpperCase();
    if (method !== 'POST') {
      if (typeof res?.setHeader === 'function') res.setHeader('allow', 'POST');
      sendJson(res, 405, { ok: false, error: 'method not allowed', allow: 'POST' });
      return;
    }

    // 三道闸：判定在读请求体 / 调 llm **之前**——400 就是零 llm 调用。
    const token = typeof options.token === 'string' ? options.token : '';
    const guardError = writerBridgeGuardError(req, token);
    if (guardError !== null) {
      sendJson(res, 400, { ok: false, reason: 'bad-request', error: guardError });
      return;
    }

    const limit = Number.isSafeInteger(options.maxBodyBytes) && options.maxBodyBytes > 0
      ? options.maxBodyBytes
      : WRITE_BODY_LIMIT_BYTES;
    const readBody = typeof options.readBody === 'function'
      ? options.readBody
      : (request) => readStartBody(request, limit);
    let text = '';
    try {
      text = await readBody(req, limit);
    } catch (e) {
      const tooLarge = e?.code === 'BODY_TOO_LARGE' || /请求体过大/.test(String(e?.message ?? e));
      sendJson(res, 400, {
        ok: false,
        reason: tooLarge ? 'body-too-large' : 'bad-request',
        error: tooLarge
          ? '请求体过大（上限 ' + limit + ' 字节 = ' + Math.round(limit / 1024) + ' KiB）——写手桥不接超大 prompt'
          : '请求体读取失败：' + String(e?.message ?? e),
      });
      return;
    }

    let body = {};
    try {
      body = JSON.parse(typeof text === 'string' && text.trim() !== '' ? text : '{}');
    } catch {
      sendJson(res, 400, {
        ok: false,
        reason: 'bad-request',
        error: '请求体不是合法 JSON（形如 {"prompt":"…","model":"provider/model"}）',
      });
      return;
    }
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      sendJson(res, 400, { ok: false, reason: 'bad-request', error: '请求体必须是一个 JSON 对象' });
      return;
    }

    const llm = resolveLlmService(options);

    // 探活（零 llm 调用）：引擎的探测端点据此判「桥可达 = dsh 写手可用（via:'plugin-bridge'）」。
    if (body.probe === true) {
      if (!llm) {
        sendJson(res, 200, { ok: false, reason: 'no-llm', message: NO_LLM_MESSAGE });
        return;
      }
      sendJson(res, 200, { ok: true, probe: true });
      return;
    }

    const prompt = typeof body.prompt === 'string' ? body.prompt : '';
    if (prompt.trim() === '') {
      sendJson(res, 400, {
        ok: false,
        reason: 'bad-request',
        error: '请求体缺少 prompt 字段（形如 {"prompt":"…","model":"provider/model"}）',
      });
      return;
    }
    const system = typeof body.system === 'string' && body.system.trim() !== '' ? body.system : null;
    const effortRaw = body.effort ?? body.reasoningEffort;
    const effort = typeof effortRaw === 'string' && effortRaw.trim() !== '' ? effortRaw.trim() : null;

    if (!llm) {
      sendJson(res, 200, { ok: false, reason: 'no-llm', message: NO_LLM_MESSAGE });
      return;
    }

    // 模型解析（t-83 / S2 ②）：给了 model 就用它；没给就向宿主目录要默认模型（第一个 provider 的
    // 第一个 model）。**绝不发空请求**——真机缺陷正是「省略 provider/model」的请求只换回一个 finish 块。
    const modelSpec = parseWriterModel(body.model);
    let provider = modelSpec.provider;
    let model = modelSpec.model;
    if (!model) {
      const fallback = await firstHostLlmModel(llm);
      if (!fallback) {
        sendJson(res, 200, { ok: false, reason: 'no-model', message: NO_MODEL_MESSAGE });
        return;
      }
      provider = fallback.provider;
      model = fallback.model;
    }

    let collected = null;
    try {
      collected = await collectLlmChunks(llm, { provider, model, system, prompt, effort });
    } catch (e) {
      // 到这里 provider/model 一定已确定（空模型不会走到 stream）→ 失败就是 llm-error（保留原文）。
      sendJson(res, 200, { ok: false, reason: 'llm-error', message: String(e?.message ?? e) });
      return;
    }

    // 计划 §7.40-2：**空答案不是成功**。真机实测桥返回 {ok:true, text:""}（只回了思考过程），
    // 上游却把它当答案显示。判据只看正文 trim 后的内容——reasoning / tool 块本来就不拼进正文，
    // 所以「只有 reasoning」与「空白正文」落到同一条失败上，块类型计数（chunkTypes）随失败带回去。
    if (collected.text.trim() === '') {
      const payload = {
        ok: false,
        reason: 'empty-answer',
        chunkTypes: collected.chunkTypes,
        chars: collected.chars,
      };
      // finish 块带 reason / error / stopReason 时**原样带出**（t-83 / S2 ①）：
      // 真机只有 { chunkTypes: { finish: 1 } }，用户看不到宿主为什么没给正文。
      if (collected.stopReason !== null) payload.stopReason = collected.stopReason;
      // t-87：收到了 text-delta 却仍拼不出正文 = **字段名猜错**（旧收集器只认 text 时真机就是这样丢掉正文的）。
      // 带出最多 3 个样本块的**键名**（无内容），让「text-delta > 0 却空」能一眼定位到字段名。
      if ((collected.chunkTypes['text-delta'] || 0) > 0 && collected.sampleChunkKeys.length > 0) {
        payload.sampleChunkKeys = collected.sampleChunkKeys;
      }
      // t-88：只要出现过 text-delta，失败路径也带键名并集（扁平清单，与上一条逐块样本互补）。
      if ((collected.chunkTypes['text-delta'] || 0) > 0) {
        payload.textDeltaKeys = collected.textDeltaKeys;
      }
      sendJson(res, 200, payload);
      return;
    }
    // t-88：成功路径同样带 textDeltaKeys（只在出现过 text-delta 时出现——旧形状一个字节都不多）。
    const okPayload = { ok: true, text: collected.text };
    if ((collected.chunkTypes['text-delta'] || 0) > 0) okPayload.textDeltaKeys = collected.textDeltaKeys;
    sendJson(res, 200, okPayload);
  } catch (e) {
    // 兜底：桥端点**永不 5xx 裸抛**（引擎拿到的永远是一个可读的失败原因）。
    sendJson(res, 200, { ok: false, reason: 'bridge-error', message: String(e?.message ?? e) });
  }
}

// ————————————— 宿主 llm 模型清单：GET /dsh-lore/llm/models（计划 §7.37-4 / t-77）—————————————
//
// 为什么需要它：设置页「模型」下拉以前只有两个来源（mcode provider list、~/.minimax/config.yaml），
// 而 writer=dsh 时真正干活的是**宿主**的 llm 服务——可选模型就是宿主装的那些 provider/model，
// 只有插件问得到（ctx.get('llm').listProviders() / listModels(provider.id)）。引擎（server.js）
// 住在 wiki 子进程里，拿不到这个服务，所以桥可用时向本端点要一份清单当**来源③**。
//
// 闸门与写手桥同一套（计划 §7.36 的安全边界）：同源 + 共享令牌，判定全在调 llm 之前（400 = 零 llm 调用）。
// GET 没有 body，因此不判 content-type（与 GET /dsh-lore/sync/plan 同口径）。
//
// 返回面（**永不 5xx 裸抛**——引擎据 ok/reason 决定「静默跳过」，端点崩了只会让候选悄悄少一源）：
//   · 200 { ok:true, models:[{ value, label }] }   成功；去重、按 value 稳定排序、最多 LLM_MODELS_LIMIT 条
//   · 200 { ok:false, reason:'no-llm' }            宿主没有 llm 服务（或没有 listProviders）
//   · 200 { ok:false, reason:'no-catalog' }        有 llm 服务但没有 listModels（形状不对，不假装能列）
//   · 200 { ok:false, reason:'llm-error', message } 列出过程抛错（原文保留，便于诊断）
//   · 400 { ok:false, reason:'bad-request', error } 令牌 / 同源不通过（零 llm 调用）
export const LLM_MODELS_ROUTE_PATH = '/dsh-lore/llm/models';
export const LLM_MODELS_LIMIT = 200;
export const NO_LLM_CATALOG_MESSAGE = '宿主没有可用的 llm 服务（ctx.get("llm") 拿不到 listProviders）——'
  + '插件列不出宿主模型；引擎应回退现有两源候选（mcode / minimax），不影响写页。';

// 宿主的条目形状不保证（不同 adapter / 版本字段名不同）——宽容读，读不出来就跳过，绝不编造。
function firstStringValue(...values) {
  for (const value of values) {
    if (typeof value === 'string' && value.trim() !== '') return value.trim();
  }
  return '';
}

// provider 条目：id 取 provider / route / id，展示名取 name / displayName / label / title（与同机插件同口径）。
export function providerEntryOf(entry) {
  if (entry === null || typeof entry !== 'object') return null;
  const provider = firstStringValue(entry.provider, entry.route, entry.id);
  if (!provider) return null;
  return { provider, label: firstStringValue(entry.name, entry.displayName, entry.label, entry.title, provider) };
}

// model 条目：id 取 id / model / name，展示名取 name / displayName / label / title（退回 id）。
export function modelEntryOf(entry) {
  if (entry === null || typeof entry !== 'object') return null;
  const id = firstStringValue(entry.id, entry.model, entry.name);
  if (!id) return null;
  return { id, label: firstStringValue(entry.name, entry.displayName, entry.label, entry.title, id) };
}

// 一份宿主模型清单：value = '<provider>/<model>'（与 /api/writer/options 的候选同形、与 sync.json 的
// model 字段同形），label = 模型展示名。去重（同一 value 先到先得）、上限 200、结果按 value 稳定排序。
// 单个 provider 的 listModels 抛错 → 跳过它（其余照常）；listProviders 抛错 → 让调用方回 llm-error。
export async function collectHostLlmModels(llm, { limit = LLM_MODELS_LIMIT } = {}) {
  const providers = await Promise.resolve(llm.listProviders());
  const entries = Array.isArray(providers) ? providers : [];
  const byValue = new Map();
  for (const entry of entries) {
    const provider = providerEntryOf(entry);
    if (!provider) continue;
    let listed = [];
    try { listed = await Promise.resolve(llm.listModels(provider.provider)); }
    catch { listed = []; }
    for (const raw of Array.isArray(listed) ? listed : []) {
      const model = modelEntryOf(raw);
      if (!model) continue;
      const value = provider.provider + '/' + model.id;
      if (byValue.has(value)) continue;
      // 设置页下拉的 label 带上 provider 展示名：不同 provider 可能有同名模型（如多个 deepseek 渠道），
      // 只显示模型名会分不清该选哪个渠道；value 仍是稳定的 '<provider>/<model>'。
      byValue.set(value, { value, label: provider.label + ' · ' + model.label });
      if (byValue.size >= limit) break;
    }
    if (byValue.size >= limit) break;
  }
  return [...byValue.values()].sort((a, b) => a.value.localeCompare(b.value));
}

// 列模型的 llm 服务取用：注入面两种都认（getLlm 函数 / llm 对象）。要求的形状比写手桥**窄**：
// 只需要 listProviders（listModels 在 handler 里单独判），因为「能写页」与「能列模型」不是一回事。
function resolveLlmCatalogService(options = {}) {
  if (options.llm && typeof options.llm.listProviders === 'function') return options.llm;
  if (typeof options.getLlm === 'function') {
    try {
      const service = options.getLlm();
      if (service && typeof service.listProviders === 'function') return service;
    } catch { return null; }
  }
  return null;
}

// 模型端点的人话闸门：同源（Origin 必须等于 host）+ 令牌。null = 放行。
export function llmModelsGuardError(req, token) {
  const originError = writerOriginGuardError(req);
  if (originError !== null) return originError;
  if (typeof token !== 'string' || token === '') {
    return '模型清单端点未启用：宿主没有生成共享令牌（插件未注入 ' + WRITER_TOKEN_HEADER + '）';
  }
  const received = headerValue(req, WRITER_TOKEN_HEADER);
  if (!writerTokenMatches(token, received)) {
    return '写手令牌不匹配（' + WRITER_TOKEN_HEADER + ' 缺失或不对）——本端点只接受插件自己启动的 wiki 子进程';
  }
  return null;
}

// handleLlmModelsRoute(req, res, options) —— 只认 GET /dsh-lore/llm/models。
//   options.token    共享令牌（**必需**；空 = 端点未启用，一律 400）
//   options.getLlm   () => 宿主 llm 服务（index.mjs 传 ctx.get('llm') 的包装）
//   options.llm      直接注入 llm 对象（等价；测试用）
export async function handleLlmModelsRoute(req, res, options = {}) {
  try {
    if (pathnameOf(req?.url) !== LLM_MODELS_ROUTE_PATH) {
      sendJson(res, 404, { ok: false, error: 'not found' });
      return;
    }
    const method = String(req?.method ?? 'GET').toUpperCase();
    if (method !== 'GET') {
      if (typeof res?.setHeader === 'function') res.setHeader('allow', 'GET');
      sendJson(res, 405, { ok: false, error: 'method not allowed', allow: 'GET' });
      return;
    }
    // 闸门在调 llm **之前**：400 就是零 llm 调用。
    const token = typeof options.token === 'string' ? options.token : '';
    const guardError = llmModelsGuardError(req, token);
    if (guardError !== null) {
      sendJson(res, 400, { ok: false, reason: 'bad-request', error: guardError });
      return;
    }
    const llm = resolveLlmCatalogService(options);
    if (!llm) {
      sendJson(res, 200, { ok: false, reason: 'no-llm', message: NO_LLM_CATALOG_MESSAGE });
      return;
    }
    if (typeof llm.listModels !== 'function') {
      sendJson(res, 200, {
        ok: false,
        reason: 'no-catalog',
        message: '宿主的 llm 服务没有 listModels（形状不对）——插件无法列出模型，引擎应回退现有两源',
      });
      return;
    }
    let models = [];
    try {
      models = await collectHostLlmModels(llm);
    } catch (e) {
      sendJson(res, 200, { ok: false, reason: 'llm-error', message: String(e?.message ?? e) });
      return;
    }
    sendJson(res, 200, { ok: true, models });
  } catch (e) {
    // 兜底：端点**永不 5xx 裸抛**（引擎拿到的永远是一个可读的失败原因）。
    sendJson(res, 200, { ok: false, reason: 'bridge-error', message: String(e?.message ?? e) });
  }
}
