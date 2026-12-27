// lib/serve.js
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { execFileSync, spawn } from 'node:child_process';
import net from 'node:net';
import { createHash } from 'node:crypto';
import { registryPath, registerServer, unregisterServer, listServers } from './registry.js';
import { alignShell, SHELL_FILES } from './migrate.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const SERVER_JS = join(HERE, '..', 'server.js');

const PID_NAME = 'serve.pid';
// 稳定端口文件（计划 §7.26-2）：<lore>/.state/serve.port。存的是**上一次真正绑上的**端口——
// 壳的 URL / 外观偏好 / 面板 iframe 都以 origin 为键，端口每启动一次就变等于每次换一个站点。
const PORT_NAME = 'serve.port';

// start() re-rolls the port up to this many times when its child loses the bind race
// to another process under parallel load (see waitForServer). 3 = the original single
// attempt plus two cheap retries; a child that lost the race is detected in ~tens of ms.
const START_ATTEMPTS = 3;
// 就绪等待预算：server.js 在 listen 前会同步预热 pipelineStatus（实测本仓 ~5.7s，大仓更久）。
// 原 ~3s（50×60ms）会在服务已正常开始预热时误判 did not bind 并把它 kill 掉；留 ~20s 冗余。
const READY_TRIES = 333;
const READY_POLL_MS = 60;

export function writePid(stateDir, info) {
  mkdirSync(stateDir, { recursive: true });
  writeFileSync(join(stateDir, PID_NAME), JSON.stringify(info, null, 2));
}

export function readPid(stateDir) {
  const p = join(stateDir, PID_NAME);
  if (!existsSync(p)) return null;
  try { return JSON.parse(readFileSync(p, 'utf8')); } catch { return null; }
}

export function clearPid(stateDir) {
  rmSync(join(stateDir, PID_NAME), { force: true });
}

// 读稳定端口：只接受纯十进制 1-65535（坏文件 / 空文件 / 越界一律 null，绝不猜）。
export function readServePort(stateDir) {
  try {
    const raw = readFileSync(join(stateDir, PORT_NAME), 'utf8').trim();
    if (!/^\d+$/.test(raw)) return null;
    const port = Number(raw);
    return Number.isSafeInteger(port) && port > 0 && port <= 65535 ? port : null;
  } catch { return null; }
}

// 写回实际端口（start 在子进程就绪后调用）。文件置于 .state/，不进 git。
export function writeServePort(stateDir, port) {
  mkdirSync(stateDir, { recursive: true });
  writeFileSync(join(stateDir, PORT_NAME), String(port) + '\n');
}

export function isAlive(pid) {
  try { process.kill(pid, 0); return true; }
  catch (e) { return e.code === 'EPERM'; }   // EPERM = exists but not ours
}

export function killPid(pid, platform) {
  if (platform === 'win32') {
    try { execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }); }
    catch { /* already gone */ }
  } else {
    try { process.kill(pid, 'SIGTERM'); } catch { /* already gone */ }
  }
}

function nodeRuntime() {
  return {
    kind: 'node', cmd: process.execPath,
    buildArgs: (port, dir) => [SERVER_JS, dir, String(port)],
  };
}

// 默认 node：控制 API + auto ticker + no-cache 都只有 node server 有，且 serve.js 本身就在
// node 里跑——python 兜底永远不该是隐式默认（曾导致控制台全灰 + 浏览器缓存旧页 + auto 档失效）。
// python 仅显式 --python opt-in；要了但没有 → 仍回 node。
export function probeRuntime(canRun = defaultCanRun, { python = false } = {}) {
  if (python) {
    for (const cmd of ['python3', 'python']) {
      if (canRun(cmd)) {
        return {
          kind: 'python', cmd,
          buildArgs: (port, dir) =>
            ['-m', 'http.server', String(port), '--bind', '127.0.0.1', '--directory', dir],
        };
      }
    }
  }
  return nodeRuntime();
}

// 同 repo 稳定端口（7000-7999）：hash(loreDir) → 端口，同 repo URL 恒定。
export function stablePort(loreDir) {
  const h = createHash('sha1').update(loreDir).digest('hex').slice(0, 6);
  return 7000 + (parseInt(h, 16) % 1000);
}

// registry 中活着的 server；顺带把死条目从 registry 清掉。path/alive 可注入便于测。
export function listRunning(path = registryPath(), alive = isAlive) {
  const running = [];
  for (const s of listServers(path)) {
    if (alive(s.pid)) running.push(s);
    else unregisterServer(s.loreDir, path);
  }
  return running;
}

// 停掉 registry 里所有 server 并注销。返回 kill 数。可注入。
export function stopAllRunning(path = registryPath(), alive = isAlive, kill = killPid, platform = process.platform) {
  let n = 0;
  for (const s of listServers(path)) {
    if (alive(s.pid)) { kill(s.pid, platform); n++; }
    unregisterServer(s.loreDir, path);
  }
  return n;
}

// NOTE: TOCTOU — the probed port is free now but could be claimed before the
// child binds it. Acceptable for single-user local use; if it happens, the child
// fails to bind and start() throws via the waitForPort check.
export function findPort(preferred) {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', () => {
      // preferred busy → ask OS for any free port
      const s2 = net.createServer();
      s2.once('error', reject);
      s2.listen(0, '127.0.0.1', () => {
        const p = s2.address().port; s2.close(() => resolve(p));
      });
    });
    srv.listen(preferred, '127.0.0.1', () => {
      const p = srv.address().port; srv.close(() => resolve(p));
    });
  });
}

// ---------- fresh clone 自愈：.lore/site/ ----------
// .lore/site/ 是 migrate 生成的副本（.gitignore 忽略），而单仓服务的静态根恰恰是 .lore。
// 2026-12-05 实测：新克隆没有 .lore/site → GET /site/ 404、壳打不开（manifest / api 却正常）。
// 启动时把仓库根的 site/ 对齐进 .lore/site；逐字节一致则零动作（复用 alignShell，不另写一套）。
// 复制失败**绝不挡服务**：这里只回可见 warning（CLI 打印），server.js 用仓库根的 site/ 兜底。
// 源顺序：仓库根的 site/（任务口径；本仓与 fresh clone 都走这条）→ 引擎安装目录的 site/
// （引擎装在仓库外时，finalize 用的也是这份）。只认 SHELL_FILES 齐全的目录——
// 避免把用户仓库里恰好叫 site/ 的网站当成 lore 壳复制进来。
export function ensureSite(loreDir, { repoRoot, engineSiteDir, align = alignShell } = {}) {
  const dest = join(loreDir, 'site');
  const repo = repoRoot ? resolve(repoRoot) : dirname(resolve(loreDir));
  const sources = [...new Set([join(repo, 'site'), engineSiteDir ?? join(HERE, '..', 'site')].map(d => resolve(d)))];
  const isShellSource = d => SHELL_FILES.every(f => existsSync(join(d, f)));
  const source = sources.find(isShellSource);
  const destReady = () => isShellSource(dest);
  if (!source) {
    if (destReady()) return { ok: true, source: null, actions: [], warning: null };
    return {
      ok: false, source: null, actions: [],
      warning: `lore: .lore/site 缺失且找不到可对齐的 site/（查过 ${sources.join(', ')}）——/site/ 将尝试从仓库 site/ 兜底`,
    };
  }
  try {
    const actions = align(source, loreDir);
    if (destReady()) return { ok: true, source, actions, warning: null };
    return {
      ok: false, source, actions,
      warning: `lore: site/ 对齐后 .lore/site 仍不完整（源 ${source}）——/site/ 将回退到仓库 site/ 兜底`,
    };
  } catch (e) {
    return {
      ok: false, source, actions: [],
      warning: `lore: site/ 对齐失败（${e?.message ?? e}）——/site/ 将回退到仓库 site/ 兜底`,
    };
  }
}

export async function start({ loreDir, port, canRun, spawnFn = spawn, now = new Date().toISOString(), preferPython = false, readyTries = READY_TRIES }) {
  // fresh clone 自愈要先于 spawn：子进程的静态根就是 loreDir，副本不齐时 /site/ 会 404。
  // 复用运行中的 server 也照样对齐一次（内容相同 = 零动作；server 每请求读盘，无需重启）。
  const site = ensureSite(loreDir);
  const stateDir = join(loreDir, '.state');
  // 端口优先级：显式 --port > 上次真正绑上的端口（.state/serve.port）> 目录 hash 的稳定端口。
  // 复用上次端口 = origin 稳定（外观偏好 / 面板 iframe 不因重启换站点）；被占则找新端口并写回。
  const targetPort = port ?? readServePort(stateDir) ?? stablePort(loreDir);
  const existing = readPid(stateDir);
  if (existing && isAlive(existing.pid)) {
    writeServePort(stateDir, existing.port);   // 老仓没有这个文件：顺手把真实端口补上
    return { ...existing, url: `http://127.0.0.1:${existing.port}/site/`, reused: true, site };
  }
  const can = canRun ?? defaultCanRun;
  const runtime = probeRuntime(can, { python: preferPython });

  // findPort→spawn→bind is a TOCTOU window: under parallel load another process can
  // claim the just-probed ephemeral port before our detached child binds it, crashing
  // the child (server.js has no listen-error handler). A bare port probe can't tell our
  // child from the thief now sitting on that port — so waitForServer verifies OUR child
  // is alive, and on a lost race ('died') we re-roll the port instead of trusting it.
  let lastErr = 'unknown';
  for (let attempt = 0; attempt < START_ATTEMPTS; attempt++) {
    const chosen = await findPort(targetPort);
    // detached + unref so the static server outlives this slash-command process.
    // Windows note: a Microsoft-Store python.exe alias stub may not survive parent
    // exit reliably; the bundled node fallback always does.
    const child = spawnFn(runtime.cmd, runtime.buildArgs(chosen, loreDir),
      { detached: true, stdio: 'ignore', windowsHide: true });
    child.unref();
    const info = { pid: child.pid, port: chosen, runtime: runtime.kind, started: now };
    writePid(stateDir, info);
    const status = await waitForServer(chosen, child.pid, readyTries);
    if (status === 'ready') {
      // 写回**实际绑上**的端口（被占顺延后的新端口），下次 start 优先复用同一个 origin。
      writeServePort(stateDir, chosen);
      return { ...info, url: `http://127.0.0.1:${chosen}/site/`, reused: false, site };
    }
    clearPid(stateDir);
    if (isAlive(child.pid)) killPid(child.pid, process.platform);   // never orphan an alive-but-unbound child
    if (status === 'timeout') {                                     // alive yet never bound → broken server, don't retry
      const budgetSec = Math.max(1, Math.round(readyTries * READY_POLL_MS / 1000));
      throw new Error(`lore: server (pid ${child.pid}) did not bind on port ${chosen} within ~${budgetSec}s`);
    }
    lastErr = `server child (pid ${child.pid}) exited before binding port ${chosen}`;   // 'died' → retry fresh port
  }
  throw new Error(`lore: ${lastErr}; gave up after ${START_ATTEMPTS} attempts`);
}

export async function stop({ loreDir }) {
  const stateDir = join(loreDir, '.state');
  const info = readPid(stateDir);
  if (!info) return { stopped: false };
  if (isAlive(info.pid)) killPid(info.pid, process.platform);
  clearPid(stateDir);
  return { stopped: true, pid: info.pid };
}

function defaultCanRun(cmd) {
  try { execFileSync(cmd, ['--version'], { stdio: 'ignore', windowsHide: true }); return true; }
  catch { return false; }
}

// Resolve once we know whether OUR child is the one serving on `port`:
//   'ready'   — port accepts a connection AND our child (pid) is still alive
//   'died'    — our child is gone (crashed / lost the bind race) → caller re-rolls the port
//   'timeout' — child alive but never bound within the readiness budget (~20s; a genuinely broken server)
// The isAlive checks are what make this race-safe: a port probe alone cannot distinguish
// our child from another process that grabbed the same ephemeral port. Telling 'died'
// (transient, retry) apart from 'timeout' (broken, fail fast) keeps the no-bind path fast.
function waitForServer(port, pid, tries = READY_TRIES) {
  return new Promise((resolve) => {
    const attempt = (n) => {
      if (pid != null && !isAlive(pid)) return resolve('died');
      const s = net.connect(port, '127.0.0.1');
      s.once('connect', () => { s.destroy(); resolve(pid == null || isAlive(pid) ? 'ready' : 'died'); });
      s.once('error', () => {
        s.destroy();
        if (pid != null && !isAlive(pid)) return resolve('died');
        if (n <= 0) return resolve('timeout');
        setTimeout(() => attempt(n - 1), READY_POLL_MS);
      });
    };
    attempt(tries);
  });
}

function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--lore') out.lore = argv[++i];
    else if (a === '--port') out.port = Number(argv[++i]);
    else if (a === '--node') out.node = true;
    else out._.push(a);
  }
  return out;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = parseArgs(process.argv.slice(2));
  const sub = args._[0];
  const loreDir = args.lore ?? join(process.cwd(), '.lore');
  (async () => {
    if (sub === 'start') {
      // 新壳（P4）首页由 map.json 渲染，页面正文来自 wiki/。只要两者至少有一个就能起服务：
      // 只断言 manifest 会把「地图已生成、页还没写」的仓库挡在门外（此时首页仍有分层地图可读）。
      if (!existsSync(join(loreDir, 'wiki', '.manifest.json')) && !existsSync(join(loreDir, 'map.json'))) {
        console.error('No .lore/wiki/.manifest.json or .lore/map.json — run /lore:map and /lore:sync first.');
        process.exit(1);
      }
      // --node 现为默认行为，保留旗标兼容（no-op）；--python 显式要静态 python（功能残缺，慎用）
      const info = await start({ loreDir, port: args.port, now: new Date().toISOString(), preferPython: !!args.python });
      if (info.site?.warning) console.warn(info.site.warning);   // 复制失败可见：服务仍起，server.js 用仓库 site/ 兜底
      registerServer({ loreDir, pid: info.pid, port: info.port, started: info.started ?? new Date().toISOString() });
      const tag = info.reused ? ` (already running, ${info.runtime})` : '';
      console.log(`▶ lore wiki${tag} ${info.url}   stop: /lore:serve --stop`);
      if (info.runtime === 'python') {
        console.log('  ⚠ python 静态模式：无控制台 API / 无 auto ticker / 无缓存头——仅在特殊场景使用');
      }
    } else if (sub === 'stop') {
      const res = await stop({ loreDir });
      unregisterServer(loreDir);
      console.log(res.stopped ? '■ stopped' : 'no running lore server');
    } else if (sub === 'list') {
      const running = listRunning();
      if (!running.length) console.log('no running lore servers');
      else for (const s of running) console.log(`▶ ${s.port}  ${s.loreDir}  (pid ${s.pid})`);
    } else if (sub === 'stop-all') {
      const n = stopAllRunning();
      console.log(n ? `■ stopped ${n} server(s)` : 'no running lore servers');
    } else {
      console.error('usage: node lib/serve.js start|stop|list|stop-all [--lore <dir>] [--port N] [--node]');
      process.exit(1);
    }
  })().catch((e) => { console.error(e.message); process.exit(1); });
}