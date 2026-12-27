// test/serve.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { probeRuntime, readPid, writePid, isAlive, killPid, findPort, start, stop, stablePort, listRunning, stopAllRunning, ensureSite, readServePort, writeServePort } from '../lib/serve.js';
import { spawn, execFileSync as exec } from 'node:child_process';
import net from 'node:net';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync, statSync, utimesSync, mkdirSync as mkd, writeFileSync as wf } from 'node:fs';
import { tmpdir } from 'node:os';
import { join as pjoin } from 'node:path';
import { registerServer, unregisterServer, listServers, sameLoreDir } from '../lib/registry.js';
import { createServer } from '../server.js';

function listen(server) {
  return new Promise(res => server.listen(0, '127.0.0.1', () => res(server.address().port)));
}

test('probeRuntime defaults to node even when python available', () => {
  const r = probeRuntime(cmd => cmd === 'python3');
  assert.equal(r.kind, 'node');
});

test('probeRuntime picks python only with explicit opt-in flag', () => {
  const r = probeRuntime(cmd => cmd === 'python3', { python: true });
  assert.equal(r.kind, 'python');
  assert.equal(r.cmd, 'python3');
  assert.deepEqual(r.buildArgs(7842, '/x'),
    ['-m', 'http.server', '7842', '--bind', '127.0.0.1', '--directory', '/x']);
  const r2 = probeRuntime(() => false, { python: true });   // 显式要 python 但没有 → 仍回 node
  assert.equal(r2.kind, 'node');
});

test('probeRuntime falls back to bundled node server when no python', () => {
  const r = probeRuntime(() => false);
  assert.equal(r.kind, 'node');
  assert.equal(r.cmd, process.execPath);     // current node binary
  const args = r.buildArgs(7842, '/x');
  assert.equal(args[0].endsWith('server.js'), true);
  assert.deepEqual(args.slice(1), ['/x', '7842']);
});

test('writePid then readPid round-trips', () => {
  const state = mkdtempSync(pjoin(tmpdir(), 'lore-state-'));
  try {
    writePid(state, { pid: 4242, port: 7842, runtime: 'python', started: 't' });
    const info = readPid(state);
    assert.equal(info.pid, 4242);
    assert.equal(info.port, 7842);
  } finally { rmSync(state, { recursive: true, force: true }); }
});

test('readPid returns null when absent', () => {
  const state = mkdtempSync(pjoin(tmpdir(), 'lore-state-'));
  try { assert.equal(readPid(state), null); }
  finally { rmSync(state, { recursive: true, force: true }); }
});

test('isAlive is true for current process, false for unused pid', () => {
  assert.equal(isAlive(process.pid), true);
  assert.equal(isAlive(2 ** 31 - 1), false);   // implausible pid
});

test('readPid returns null on corrupt JSON', () => {
  const state = mkdtempSync(pjoin(tmpdir(), 'lore-state-'));
  try {
    writeFileSync(pjoin(state, 'serve.pid'), '{ not valid json');
    assert.equal(readPid(state), null);
  } finally { rmSync(state, { recursive: true, force: true }); }
});

test('killPid terminates a real child process', async () => {
  // long-lived child: node that sleeps
  const child = spawn(process.execPath, ['-e', 'setInterval(()=>{}, 1e9)'],
    { stdio: 'ignore' });
  await new Promise(r => setTimeout(r, 100));
  assert.equal(isAlive(child.pid), true);
  killPid(child.pid, process.platform);
  await new Promise(r => setTimeout(r, 300));
  assert.equal(isAlive(child.pid), false);
});

test('findPort returns the requested port when free', async () => {
  const p = await findPort(0);          // 0 => OS picks a free port, returned as-is rule
  assert.equal(typeof p, 'number');
});

test('start writes pid + returns url, stop kills and clears', async () => {
  const root = mkdtempSync(pjoin(tmpdir(), 'lore-run-'));
  try {
    // minimal .lore with manifest so start does not early-exit
    const wiki = pjoin(root, '.lore', 'wiki');
    mkd(wiki, { recursive: true });
    wf(pjoin(wiki, '.manifest.json'), '{"axes":[]}');
    mkd(pjoin(root, '.lore', 'site'), { recursive: true });
    wf(pjoin(root, '.lore', 'site', 'index.html'), '<!doctype html>ok');

    const info = await start({
      loreDir: pjoin(root, '.lore'),
      port: 0,
      canRun: () => false,              // force node fallback (deterministic)
      now: 't',
    });
    assert.equal(typeof info.port, 'number');
    assert.match(info.url, /^http:\/\/127\.0\.0\.1:\d+\/site\/$/);
    assert.equal(isAlive(info.pid), true);

    // server actually responds
    const r = await fetch(info.url + 'index.html');
    assert.equal(r.status, 200);

    const res = await stop({ loreDir: pjoin(root, '.lore') });
    assert.equal(res.stopped, true);
    await new Promise(r => setTimeout(r, 300));
    assert.equal(isAlive(info.pid), false);
    assert.equal(readPid(pjoin(root, '.lore', '.state')), null);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('start is idempotent: second call reuses running server', async () => {
  const root = mkdtempSync(pjoin(tmpdir(), 'lore-run-'));
  try {
    const wiki = pjoin(root, '.lore', 'wiki');
    mkd(wiki, { recursive: true });
    wf(pjoin(wiki, '.manifest.json'), '{"axes":[]}');
    mkd(pjoin(root, '.lore', 'site'), { recursive: true });
    wf(pjoin(root, '.lore', 'site', 'index.html'), 'ok');
    const a = await start({ loreDir: pjoin(root, '.lore'), port: 0, canRun: () => false, now: 't' });
    const b = await start({ loreDir: pjoin(root, '.lore'), port: 0, canRun: () => false, now: 't' });
    assert.equal(a.pid, b.pid);         // same process, not restarted
    assert.equal(b.reused, true);
    await stop({ loreDir: pjoin(root, '.lore') });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// Regression for the parallel-load flaky: under `node --test test/*.test.js` many
// sibling tests call listen(0), so the ephemeral port that findPort just released can
// be stolen before our detached child binds it. server.js has no listen error handler,
// so the child crashes (EADDRINUSE) — yet a port probe still connects (to the thief),
// which used to make start() report a dead pid as "running". The next start() then saw
// a dead pid and restarted instead of reusing → a.pid≠b.pid / reused≠true. start() must
// detect its child died and retry on a fresh port rather than trust the port alone.
test('start recovers when its first child loses the port race (no dead-pid false-positive)', async () => {
  const root = mkdtempSync(pjoin(tmpdir(), 'lore-race-'));
  const thieves = [];
  try {
    const wiki = pjoin(root, '.lore', 'wiki');
    mkd(wiki, { recursive: true });
    wf(pjoin(wiki, '.manifest.json'), '{"axes":[]}');
    mkd(pjoin(root, '.lore', 'site'), { recursive: true });
    wf(pjoin(root, '.lore', 'site', 'index.html'), 'ok');

    let attempt = 0;
    const spawnFn = (cmd, args, opts) => {
      attempt++;
      const chosen = Number(args[args.length - 1]);   // buildArgs => [server.js, dir, port]
      if (attempt === 1) {
        // thief steals the just-probed port; our child "dies" before binding (dead pid).
        const thief = net.createServer(s => s.destroy());
        thief.listen(chosen, '127.0.0.1');
        thieves.push(thief);
        return { pid: 2 ** 31 - 1, unref() {} };       // implausible pid → already dead
      }
      return spawn(cmd, args, opts);                    // real bundled node server on retry
    };

    const info = await start({ loreDir: pjoin(root, '.lore'), port: 0, canRun: () => false, spawnFn, now: 't' });
    assert.equal(isAlive(info.pid), true);             // a LIVE server, never a dead pid
    assert.equal(info.reused, false);
    const r = await fetch(info.url + 'index.html');    // and it actually serves
    assert.equal(r.status, 200);

    await stop({ loreDir: pjoin(root, '.lore') });
  } finally {
    for (const t of thieves) { try { t.close(); } catch {} }
    rmSync(root, { recursive: true, force: true });
  }
});

// The invariant from the other side: if the port is stolen on *every* attempt, start()
// must give up loudly rather than report a dead pid as a running server (which would
// poison the next start()'s reuse check). No dead pid is ever left in the pid file.
test('start gives up instead of reporting a dead pid when every attempt loses the race', async () => {
  const root = mkdtempSync(pjoin(tmpdir(), 'lore-race2-'));
  const thieves = [];
  try {
    const wiki = pjoin(root, '.lore', 'wiki');
    mkd(wiki, { recursive: true });
    wf(pjoin(wiki, '.manifest.json'), '{"axes":[]}');
    mkd(pjoin(root, '.lore', 'site'), { recursive: true });
    wf(pjoin(root, '.lore', 'site', 'index.html'), 'ok');

    const spawnFn = (cmd, args, opts) => {
      const chosen = Number(args[args.length - 1]);
      const thief = net.createServer(s => s.destroy());
      thief.listen(chosen, '127.0.0.1');                 // steal it every single time
      thieves.push(thief);
      return { pid: 2 ** 31 - 1, unref() {} };           // dead child every single time
    };

    await assert.rejects(
      () => start({ loreDir: pjoin(root, '.lore'), port: 0, canRun: () => false, spawnFn, now: 't' }),
      /gave up after/,
    );
    assert.equal(readPid(pjoin(root, '.lore', '.state')), null);   // no dead pid left behind
  } finally {
    for (const t of thieves) { try { t.close(); } catch {} }
    rmSync(root, { recursive: true, force: true });
  }
});

test('stop on nothing-running is a no-op', async () => {
  const root = mkdtempSync(pjoin(tmpdir(), 'lore-run-'));
  try {
    const res = await stop({ loreDir: pjoin(root, '.lore') });
    assert.equal(res.stopped, false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('start throws if the server never binds within timeout', async () => {
  const root = mkdtempSync(pjoin(tmpdir(), 'lore-nobind-'));
  let spawned = null;
  try {
    const wiki = pjoin(root, '.lore', 'wiki');
    mkd(wiki, { recursive: true });
    wf(pjoin(wiki, '.manifest.json'), '{"axes":[]}');
    const fakeSpawn = (...args) => {
      spawned = spawn(process.execPath, ['-e', 'setInterval(()=>{},1e9)'], { stdio: 'ignore' });
      return spawned;
    };
    await assert.rejects(
      () => start({ loreDir: pjoin(root, '.lore'), port: 0, canRun: () => false, spawnFn: fakeSpawn, now: 't', readyTries: 2 }),
      /did not bind/,
    );
    assert.equal(readPid(pjoin(root, '.lore', '.state')), null);
  } finally {
    if (spawned) { try { spawned.kill('SIGKILL'); } catch {} }
    rmSync(root, { recursive: true, force: true });
  }
});

test('start waits through slow pipelineStatus preheat (>3s) instead of killing a healthy child', async () => {
  const root = mkdtempSync(pjoin(tmpdir(), 'lore-slow-preheat-'));
  let child = null;
  try {
    const wiki = pjoin(root, '.lore', 'wiki');
    mkd(wiki, { recursive: true });
    wf(pjoin(wiki, '.manifest.json'), '{"axes":[]}');
    const slowSpawn = (cmd, args) => {
      const chosen = Number(args[args.length - 1]);
      const code = "setTimeout(()=>require('http').createServer((q,s)=>s.end('ok')).listen(Number(process.argv[1]),'127.0.0.1'),3500)";
      child = spawn(process.execPath, ['-e', code, String(chosen)], { stdio: 'ignore', windowsHide: true });
      return child;
    };
    const info = await start({ loreDir: pjoin(root, '.lore'), port: 0, canRun: () => false, spawnFn: slowSpawn, now: 't' });
    assert.equal(isAlive(info.pid), true);
    const res = await fetch(info.url);
    assert.equal(res.status, 200);
    await stop({ loreDir: pjoin(root, '.lore') });
  } finally {
    if (child) { try { child.kill('SIGKILL'); } catch {} }
    rmSync(root, { recursive: true, force: true });
  }
});

test('CLI: serve start prints URL, serve stop tears down', async () => {
  const root = mkdtempSync(pjoin(tmpdir(), 'lore-cli2-'));
  try {
    const wiki = pjoin(root, '.lore', 'wiki');
    mkd(wiki, { recursive: true });
    wf(pjoin(wiki, '.manifest.json'), '{"axes":[]}');
    mkd(pjoin(root, '.lore', 'site'), { recursive: true });
    wf(pjoin(root, '.lore', 'site', 'index.html'), 'ok');

    const env = { ...process.env, HOME: root, USERPROFILE: root };   // 隔离 registry 到临时 HOME
    const out = exec('node',
      ['lib/serve.js', 'start', '--lore', pjoin(root, '.lore'), '--port', '0'],
      { cwd: process.cwd(), env }).toString();
    assert.match(out, /http:\/\/127\.0\.0\.1:\d+\/site\//);

    const stopOut = exec('node',
      ['lib/serve.js', 'stop', '--lore', pjoin(root, '.lore')],
      { cwd: process.cwd(), env }).toString();
    assert.match(stopOut, /stopped|no running/i);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('CLI: serve start without manifest exits non-zero with hint', () => {
  const root = mkdtempSync(pjoin(tmpdir(), 'lore-cli3-'));
  try {
    mkd(pjoin(root, '.lore'), { recursive: true });
    let err = null;
    try {
      exec('node', ['lib/serve.js', 'start', '--lore', pjoin(root, '.lore')],
        { cwd: process.cwd(), stdio: 'pipe' });
    } catch (e) { err = e; }
    assert.notEqual(err, null);                       // non-zero exit threw
    assert.match(String(err.stderr), /lore:sync/);    // hint present in stderr
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('stablePort: deterministic + in 7000-7999', () => {
  const a = stablePort('/repo/x');
  assert.equal(a, stablePort('/repo/x'));
  assert.ok(a >= 7000 && a <= 7999);
});

test('readServePort / writeServePort: 只认 1-65535 的十进制文本；坏文件 / 空文件 / 越界 → null', () => {
  const state = mkdtempSync(pjoin(tmpdir(), 'lore-port-'));
  try {
    assert.equal(readServePort(state), null, '文件不存在 → null');
    writeServePort(state, 7123);
    assert.equal(readServePort(state), 7123);
    assert.equal(readFileSync(pjoin(state, 'serve.port'), 'utf8').trim(), '7123');
    for (const raw of ['', '0', '-1', '7123.5', 'abc', '70000', '  ', '\u0000']) {
      writeFileSync(pjoin(state, 'serve.port'), raw);
      assert.equal(readServePort(state), null, JSON.stringify(raw));
    }
  } finally { rmSync(state, { recursive: true, force: true }); }
});

// 计划 §7.26-2：端口稳定。两次 start 复用 .state/serve.port 里的同一个端口（origin 稳定）；
// 该端口被占时顺延到新端口，并把**实际绑上的**端口写回文件（下次继续复用它）。
test('start 复用 .state/serve.port 的端口；被占则顺延并写回新端口', async () => {
  const root = mkdtempSync(pjoin(tmpdir(), 'lore-portrun-'));
  const squatter = net.createServer();
  // 等子进程真的放开端口再复用（stop 是异步杀进程；直接睡固定时长在慢机器上会假红）。
  const waitPortFree = async (port) => {
    for (let i = 0; i < 60; i++) {
      const free = await new Promise((resolve) => {
        const probe = net.createServer();
        probe.once('error', () => resolve(false));
        probe.listen(port, '127.0.0.1', () => probe.close(() => resolve(true)));
      });
      if (free) return;
      await new Promise(res => setTimeout(res, 50));
    }
    throw new Error('port ' + port + ' did not free up');
  };
  try {
    const loreDir = pjoin(root, '.lore');
    const stateDir = pjoin(loreDir, '.state');
    mkd(pjoin(loreDir, 'wiki'), { recursive: true });
    wf(pjoin(loreDir, 'wiki', '.manifest.json'), '{"axes":[]}');
    mkd(pjoin(loreDir, 'site'), { recursive: true });
    wf(pjoin(loreDir, 'site', 'index.html'), 'ok');

    const first = await start({ loreDir, canRun: () => false, now: 't' });
    assert.equal(readServePort(stateDir), first.port, '第一次 start 把实际端口写进 serve.port');
    await stop({ loreDir });
    await waitPortFree(first.port);

    const second = await start({ loreDir, canRun: () => false, now: 't' });
    assert.equal(second.port, first.port, '第二次 start 必须复用文件里的端口（origin 稳定）');
    assert.equal(second.reused, false, '上一次已 stop，这是新起的进程');
    await stop({ loreDir });
    await waitPortFree(first.port);

    // 让该端口先被别人占住 → start 顺延，并把新端口写回文件。
    await new Promise(res => squatter.listen(first.port, '127.0.0.1', res));
    const third = await start({ loreDir, canRun: () => false, now: 't' });
    assert.notEqual(third.port, first.port, '端口被占必须顺延');
    assert.equal(readServePort(stateDir), third.port, '写回的是实际绑上的新端口');
    await stop({ loreDir });
  } finally {
    squatter.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('registry: 按 resolve(loreDir) 去重 —— .lore 与绝对路径并存的旧条目只留一条', () => {
  const p = pjoin(mkdtempSync(pjoin(tmpdir(), 'lore-reg2-')), 'servers.json');
  try {
    const abs = pjoin(process.cwd(), '.lore');
    registerServer({ loreDir: '.lore', pid: 1, port: 7001, started: 't' }, p);
    registerServer({ loreDir: abs, pid: 2, port: 7002, started: 't' }, p);
    let all = listServers(p);
    assert.equal(all.length, 1, '同一仓只留一条');
    assert.equal(all[0].loreDir, abs, '最新的登记留下');
    assert.equal(all[0].pid, 2);
    // 注销也按同一判定：用相对写法能清掉绝对路径那条（否则 stop 留下僵尸条目）
    unregisterServer('.lore', p);
    assert.deepEqual(listServers(p), []);
    // POSIX 大小写敏感：/Repo 与 /repo 是两个目录；Windows 不敏感
    assert.equal(sameLoreDir('/Repo/.lore', '/repo/.lore', 'win32'), true);
    assert.equal(sameLoreDir('/Repo/.lore', '/repo/.lore', 'linux'), false);
  } finally { rmSync(pjoin(p, '..'), { recursive: true, force: true }); }
});

test('listRunning: keeps alive, prunes dead from registry', () => {
  const p = pjoin(mkdtempSync(pjoin(tmpdir(), 'lore-lr-')), 'servers.json');
  try {
    registerServer({ loreDir: '/alive', pid: 111, port: 7001, started: 't' }, p);
    registerServer({ loreDir: '/dead', pid: 222, port: 7002, started: 't' }, p);
    const running = listRunning(p, (pid) => pid === 111);
    assert.deepEqual(running.map(s => s.loreDir), ['/alive']);
    assert.deepEqual(listRunning(p, () => true).map(s => s.loreDir), ['/alive']);   // dead 已清
  } finally { rmSync(pjoin(p, '..'), { recursive: true, force: true }); }
});

test('stopAllRunning: kills alive + clears registry', () => {
  const p = pjoin(mkdtempSync(pjoin(tmpdir(), 'lore-sa-')), 'servers.json');
  try {
    registerServer({ loreDir: '/a', pid: 1, port: 7001, started: 't' }, p);
    registerServer({ loreDir: '/b', pid: 2, port: 7002, started: 't' }, p);
    const killed = [];
    const n = stopAllRunning(p, () => true, (pid) => killed.push(pid), 'linux');
    assert.equal(n, 2);
    assert.deepEqual(killed.sort(), [1, 2]);
    assert.deepEqual(listRunning(p, () => true), []);
  } finally { rmSync(pjoin(p, '..'), { recursive: true, force: true }); }
});

// ---------- fresh clone：没有 .lore/site/ 时也要能打开壳 ----------
// 2026-12-05 真实缺陷：新克隆里 .lore/site 是 migrate 副本且被 .gitignore 忽略 → GET /site/ 404、
// 壳打不开（而 /wiki/.manifest.json 与 /api/map 都正常）。夹具按 fresh clone 的真实形态搭：
// 仓库根有 site/、.lore/wiki 有页面、.lore/site 不存在。
function freshCloneRepo(prefix = 'lore-fresh-') {
  const root = mkdtempSync(pjoin(tmpdir(), prefix));
  const lore = pjoin(root, '.lore');
  mkd(pjoin(root, 'site'), { recursive: true });
  wf(pjoin(root, 'site', 'index.html'), '<!doctype html><div id="app">MARKER_FRESH_CLONE_SHELL</div>');
  wf(pjoin(root, 'site', 'shell.mjs'), 'export const shellVersion = 1;');
  mkd(pjoin(lore, 'wiki', 'component'), { recursive: true });
  wf(pjoin(lore, 'wiki', '.manifest.json'), '{"axes":[]}');
  wf(pjoin(lore, 'wiki', 'component', 'demo.md'), '# demo');
  return { root, lore };
}

test('fresh clone: start 自动把仓库 site/ 对齐进 .lore/site，GET /site/ 200 且是 index.html', async () => {
  const { root, lore } = freshCloneRepo();
  let info = null;
  try {
    assert.equal(existsSync(pjoin(lore, 'site')), false);   // fresh clone 的真实状态
    info = await start({ loreDir: lore, port: 0, canRun: () => false, now: 't' });
    assert.equal(info.site.ok, true);
    assert.equal(info.site.actions.length, 2);              // index.html + shell.mjs 各装一次
    assert.match(readFileSync(pjoin(lore, 'site', 'index.html'), 'utf8'), /MARKER_FRESH_CLONE_SHELL/);

    const r = await fetch(info.url);                        // info.url 以 /site/ 结尾
    assert.equal(r.status, 200);
    assert.match(await r.text(), /MARKER_FRESH_CLONE_SHELL/);
    assert.equal((await fetch(info.url + 'shell.mjs')).status, 200);
  } finally {
    if (info) await stop({ loreDir: lore });
    rmSync(root, { recursive: true, force: true });
  }
});

test('fresh clone: 再启动一次幂等（内容相同 → 零复制、零动作、不报错）', async () => {
  const { root, lore } = freshCloneRepo('lore-fresh2-');
  let first = null;
  let second = null;
  try {
    first = await start({ loreDir: lore, port: 0, canRun: () => false, now: 't' });
    await stop({ loreDir: lore });
    first = null;

    // 树桩：真正发生复制会把 mtime 改回 now；内容比对则保持这个旧时间。
    const dest = pjoin(lore, 'site', 'index.html');
    const planted = new Date('2000-01-01T00:00:00Z');
    utimesSync(dest, planted, planted);

    second = await start({ loreDir: lore, port: 0, canRun: () => false, now: 't' });
    assert.equal(second.site.actions.length, 0);            // 已就绪 → 零动作
    assert.ok(statSync(dest).mtimeMs < Date.now() - 60_000, '不应重写已就绪的 .lore/site/index.html');
    assert.equal((await fetch(second.url)).status, 200);
  } finally {
    if (first) await stop({ loreDir: lore });
    if (second) await stop({ loreDir: lore });
    rmSync(root, { recursive: true, force: true });
  }
});

test('ensureSite: 复制失败只回可见 warning，不抛也不挡服务', () => {
  const root = mkdtempSync(pjoin(tmpdir(), 'lore-sitfail-'));
  try {
    const lore = pjoin(root, '.lore');
    mkd(pjoin(root, 'site'), { recursive: true });
    wf(pjoin(root, 'site', 'index.html'), '<html/>');
    wf(pjoin(root, 'site', 'shell.mjs'), 'export const v = 1;');
    mkd(lore, { recursive: true });
    let res = null;
    assert.doesNotThrow(() => {
      res = ensureSite(lore, { align: () => { throw new Error('disk full'); } });
    });
    assert.equal(res.ok, false);
    assert.match(res.warning, /disk full/);                 // 失败原因可见（CLI 打印这一行）
    assert.equal(existsSync(pjoin(lore, 'site', 'index.html')), false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('static 兜底: .lore/site 缺失时 /site/ 用仓库根 site/ 顶上（绝不 404 白屏）', async () => {
  const root = mkdtempSync(pjoin(tmpdir(), 'lore-sitefall-'));
  const lore = pjoin(root, '.lore');
  mkd(pjoin(lore, 'wiki'), { recursive: true });
  wf(pjoin(lore, 'wiki', '.manifest.json'), '{"axes":[]}');
  mkd(pjoin(root, 'site'), { recursive: true });
  wf(pjoin(root, 'site', 'index.html'), '<!doctype html><div id="app">MARKER_REPO_SITE_FALLBACK</div>');
  wf(pjoin(root, 'site', 'shell.mjs'), 'export const fallback = true;');
  assert.equal(existsSync(pjoin(lore, 'site')), false);      // 副本缺失，服务直接起在 .lore 上

  const server = createServer(lore);
  const port = await listen(server);
  try {
    const base = `http://127.0.0.1:${port}/site/`;
    const r = await fetch(base);
    assert.equal(r.status, 200);
    assert.match(await r.text(), /MARKER_REPO_SITE_FALLBACK/);
    assert.equal((await fetch(base + 'shell.mjs')).status, 200);
    const r301 = await fetch(`http://127.0.0.1:${port}/site`, { redirect: 'manual' });
    assert.equal(r301.status, 301);
    assert.equal(r301.headers.get('location'), '/site/');
  } finally {
    server.close();
    rmSync(root, { recursive: true, force: true });
  }
});
