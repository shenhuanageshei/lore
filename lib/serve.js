// lib/serve.js
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { execFileSync, spawn } from 'node:child_process';
import net from 'node:net';
import { parseConfigLanguage } from './config.js';
import { createHash } from 'node:crypto';
import { registryPath, registerServer, unregisterServer, listServers } from './registry.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const SERVER_JS = join(HERE, '..', 'server.js');

const PID_NAME = 'serve.pid';

// start() re-rolls the port up to this many times when its child loses the bind race
// to another process under parallel load (see waitForServer). 3 = the original single
// attempt plus two cheap retries; a child that lost the race is detected in ~tens of ms.
const START_ATTEMPTS = 3;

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

export async function start({ loreDir, port, canRun, spawnFn = spawn, now = new Date().toISOString(), preferPython = false }) {
  const stateDir = join(loreDir, '.state');
  const targetPort = port ?? stablePort(loreDir);
  const existing = readPid(stateDir);
  if (existing && isAlive(existing.pid)) {
    return { ...existing, url: `http://127.0.0.1:${existing.port}/site/`, reused: true };
  }
  const can = canRun ?? defaultCanRun;
  // 双语 repo 的写 API 只有 node 有——即使显式 --python 也强制回 node。
  const cfgPath = join(loreDir, 'config.yml');
  const language = existsSync(cfgPath)
    ? parseConfigLanguage(readFileSync(cfgPath, 'utf8'))
    : { default: 'en', available: ['en'] };
  const runtime = probeRuntime(can, { python: preferPython && language.available.length <= 1 });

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
    const status = await waitForServer(chosen, child.pid);
    if (status === 'ready') {
      return { ...info, url: `http://127.0.0.1:${chosen}/site/`, reused: false };
    }
    clearPid(stateDir);
    if (isAlive(child.pid)) killPid(child.pid, process.platform);   // never orphan an alive-but-unbound child
    if (status === 'timeout') {                                     // alive yet never bound → broken server, don't retry
      throw new Error(`lore: server (pid ${child.pid}) did not bind on port ${chosen} within ~3s`);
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
//   'timeout' — child alive but never bound within ~3s (a genuinely broken server)
// The isAlive checks are what make this race-safe: a port probe alone cannot distinguish
// our child from another process that grabbed the same ephemeral port. Telling 'died'
// (transient, retry) apart from 'timeout' (broken, fail fast) keeps the no-bind path fast.
function waitForServer(port, pid, tries = 50) {
  return new Promise((resolve) => {
    const attempt = (n) => {
      if (pid != null && !isAlive(pid)) return resolve('died');
      const s = net.connect(port, '127.0.0.1');
      s.once('connect', () => { s.destroy(); resolve(pid == null || isAlive(pid) ? 'ready' : 'died'); });
      s.once('error', () => {
        s.destroy();
        if (pid != null && !isAlive(pid)) return resolve('died');
        if (n <= 0) return resolve('timeout');
        setTimeout(() => attempt(n - 1), 60);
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
