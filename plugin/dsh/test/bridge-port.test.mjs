// plugin/dsh/test/bridge-port.test.mjs —— 计划 §7.43（t-84）桥端口记忆。
//
// 真机问题：DSH 重启后宿主端口变了，上一实例起的 wiki 子进程还活着、env 里的 LORE_WRITER_BRIDGE
// 指向旧端口 → POST /api/ask/ai 得到 {ok:false, reason:'unreachable'}。设计三件事：
//   S1 记录注入端口：插件起 wiki（startRepo）且**真的注入了桥 env** 时，把 bridgePort / bridgeInjectedAt
//      记进 ~/.lore/servers.json 该条目；没注入就不写（旧格式完全兼容）。
//   S2 attach 时一次性对账：桥可用（宿主有 llm）且 entry.bridgePort !== 当前宿主端口（含缺失）→
//      先核对（entry.port 探活**且** isAlive(entry.pid)）→ 才 kill → 重启（注入新端口）→ 重记。
//   S3 可观测：GET /dsh-lore/repos 每仓 bridge{port,stale}；/dsh-lore/selfcheck 的 bridgeRestarts。
//
// 本文件刻意**零真实进程、零真实磁盘**：readFile / writeFile / rename / mkdir / isAlive / kill /
// probe / spawnFn 全部注入假实现（内存注册表）。覆盖验收 ①–⑦ + S1 + hostPortOf。
import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import {
  REPOS_ROUTE_PATH, START_ROUTE_PATH, bridgePortOf, bridgePortOfEnv, buildReposView,
  buildSelfcheckPayload, handleReposRoute, handleStartRoute, hostPortOf, reconcileBridgePorts,
  recordBridgeStamp, startRepo, writerBridgeEnvForPort,
} from '../lib/panel-route.mjs';
import {
  WRITER_TOKEN, apply, bridgeReconcileState, bridgeReconcileTick, resetBridgeReconcileState,
} from '../lib/index.mjs';
import { WRITER_BRIDGE_ENV, WRITER_TOKEN_ENV } from '../../../lib/backend.js';

const LORE_A = join(process.cwd(), 'bridge-repo-a', '.lore');
const LORE_B = join(process.cwd(), 'bridge-repo-b', '.lore');
const HOST_PORT = 54551;          // 本次启动的宿主端口（真机读数）
const OLD_PORT = 61294;           // 上次实例的宿主端口（wiki env 里还指向它）
const NOW = new Date('2026-12-12T10:00:00.000Z');
const LLM = { stream: async function* () { /* 对账只看服务面形状，不调 stream */ } };

// —— 内存注册表：readFile/writeFile/rename/mkdir 都落在 Map 上，跑完不留任何文件 ——
function memoryFs(files = {}) {
  const store = new Map(Object.entries(files));
  const writes = [];
  const enoent = (path) => Object.assign(new Error('ENOENT: ' + path), { code: 'ENOENT' });
  return {
    store,
    writes,
    readFile(path) { if (!store.has(path)) throw enoent(path); return store.get(path); },
    writeFile(path, text) { writes.push(path); store.set(path, String(text)); },
    rename(from, to) { if (!store.has(from)) throw enoent(from); store.set(to, store.get(from)); store.delete(from); },
    mkdir() {},
    json(path) { return JSON.parse(store.get(path)); },
    text(path) { return store.get(path); },
  };
}

function fakeRes() {
  return {
    statusCode: 0,
    headers: {},
    body: null,
    setHeader(name, value) { this.headers[String(name).toLowerCase()] = value; },
    end(body) { this.body = body; },
    json() { return this.body == null ? null : JSON.parse(this.body); },
  };
}

const JSON_HEADERS = { 'content-type': 'application/json' };

async function callStart(options, body = JSON.stringify({ repo: 'a' })) {
  const res = fakeRes();
  await handleStartRoute(
    { method: 'POST', url: START_ROUTE_PATH, headers: JSON_HEADERS },
    res,
    Object.assign({ readBody: async () => body }, options),
  );
  return res;
}

// 对账用假环境：servers/repos 走内存注册表；kill / probe / spawn 全部记录调用。
//   onKill(pid)  → 'ok'（默认，进程消失）| 'throw'（kill 抛错）| 'ignore'（进程不消失）
//   onSpawn()    → 要写回 servers.json 的**整个数组**（模拟 serve.js 起好服务后的登记）
function bridgeHarness({ servers, repos = [{ name: 'a', loreDir: LORE_A }], alive = [], probeOk = () => true, onKill, onSpawn }) {
  const fs = memoryFs({
    'servers.json': JSON.stringify(servers),
    'repos.json': JSON.stringify(repos),
  });
  const living = new Set(alive);
  const calls = { kill: [], spawn: [], probe: [] };
  return {
    fs,
    living,
    calls,
    readFile: fs.readFile,
    writeFile: fs.writeFile,
    rename: fs.rename,
    mkdir: fs.mkdir,
    isAlive: (pid) => living.has(pid),
    kill(pid) {
      calls.kill.push(pid);
      const verdict = onKill ? onKill(pid) : 'ok';
      if (verdict === 'throw') throw new Error('EPERM: 没有权限 kill ' + pid);
      if (verdict === 'ignore') return;
      living.delete(pid);
    },
    async probe(port) { calls.probe.push(port); return probeOk(port); },
    spawnFn(cmd, args, options) {
      calls.spawn.push({ cmd, args, options });
      const next = onSpawn ? onSpawn({ cmd, args, options, calls, fs }) : null;
      if (Array.isArray(next)) {
        fs.store.set('servers.json', JSON.stringify(next));
        for (const entry of next) {
          if (entry && Number.isSafeInteger(entry.pid)) living.add(entry.pid);
        }
      }
      return { pid: Array.isArray(next) && next[0] ? next[0].pid : null, unref() {}, once() {} };
    },
  };
}

function reconcileOptions(h, extra = {}) {
  return Object.assign({
    hostPort: HOST_PORT,
    token: 'tok-xyz',
    serversPath: 'servers.json',
    reposPath: 'repos.json',
    readFile: h.readFile,
    writeFile: h.writeFile,
    mkdir: h.mkdir,
    rename: h.rename,
    isAlive: h.isAlive,
    kill: h.kill,
    probe: h.probe,
    spawnFn: h.spawnFn,
    timeoutMs: 50,
    pollMs: 1,
    killTimeoutMs: 20,
    now: () => NOW,
  }, extra);
}

// ⌁⌁⌁ S1：记录注入端口 ⌁⌁⌁

test('S1：起 wiki 且真的注入了桥 → servers.json 记 bridgePort / bridgeInjectedAt（ISO）', async () => {
  const fs = memoryFs({
    'repos.json': JSON.stringify([{ name: 'a', loreDir: LORE_A }]),
    'servers.json': '[]',
  });
  const living = new Set([4001]);
  const spawnCalls = [];
  const options = {
    reposPath: 'repos.json',
    serversPath: 'servers.json',
    readFile: fs.readFile,
    writeFile: fs.writeFile,
    mkdir: fs.mkdir,
    rename: fs.rename,
    isAlive: (pid) => living.has(pid),
    probe: async (port) => port === 7122,
    spawnFn: (cmd, args, opts) => {
      spawnCalls.push({ cmd, args, opts });
      // 真 serve.js 自己会登记该仓；模拟那一步（只写它自己的四个字段）。
      fs.store.set('servers.json', JSON.stringify([{ loreDir: LORE_A, pid: 4001, port: 7122, started: 's' }]));
      return { pid: 4001, unref() {}, once() {} };
    },
    timeoutMs: 50,
    pollMs: 1,
    flights: new Map(),
    now: () => NOW,
    writerEnv: () => ({ [WRITER_BRIDGE_ENV]: 'http://127.0.0.1:' + HOST_PORT + '/dsh-lore/write', [WRITER_TOKEN_ENV]: 'tok-xyz' }),
  };

  const res = await callStart(options);
  assert.equal(res.statusCode, 200);
  assert.equal(res.json().running, true);
  assert.deepEqual(res.json().bridge, { port: HOST_PORT, recorded: true, error: null },
    '启动结果如实带回记账结果（不静默）');

  const entry = fs.json('servers.json')[0];
  assert.equal(entry.bridgePort, HOST_PORT, '记录的是**注入的宿主端口**');
  assert.equal(entry.bridgeInjectedAt, NOW.toISOString(), '注入时间是 ISO 串');
  assert.equal(entry.pid, 4001, '其余字段原样保留（旧格式兼容）');
  assert.equal(spawnCalls[0].opts.env[WRITER_BRIDGE_ENV], 'http://127.0.0.1:' + HOST_PORT + '/dsh-lore/write');
});

test('S1：没注入桥 → 零写入、条目里没有 bridgePort/bridgeInjectedAt（旧格式兼容）', async () => {
  const fs = memoryFs({
    'repos.json': JSON.stringify([{ name: 'a', loreDir: LORE_A }]),
    'servers.json': '[]',
  });
  const options = {
    reposPath: 'repos.json',
    serversPath: 'servers.json',
    readFile: fs.readFile,
    writeFile: fs.writeFile,
    mkdir: fs.mkdir,
    rename: fs.rename,
    isAlive: () => true,
    probe: async () => true,
    spawnFn: () => {
      fs.store.set('servers.json', JSON.stringify([{ loreDir: LORE_A, pid: 4001, port: 7122, started: 's' }]));
      return { pid: 4001, unref() {}, once() {} };
    },
    timeoutMs: 50,
    pollMs: 1,
    flights: new Map(),
  };

  const res = await callStart(options);
  assert.equal(res.json().running, true);
  assert.equal('bridge' in res.json(), false, '没注入桥就不该有记账字段');
  assert.equal(fs.writes.length, 0, '没注入桥时零写入（不碰注册表）');
  const entry = fs.json('servers.json')[0];
  assert.equal('bridgePort' in entry, false);
  assert.equal('bridgeInjectedAt' in entry, false);
});

test('S1：「已经在跑」的启动请求不记账（请求里的 env 没有注入到已有进程，记下来就是假读数）', async () => {
  const fs = memoryFs({
    'repos.json': JSON.stringify([{ name: 'a', loreDir: LORE_A }]),
    'servers.json': JSON.stringify([{ loreDir: LORE_A, pid: 4001, port: 7122, started: 's' }]),
  });
  const options = {
    reposPath: 'repos.json',
    serversPath: 'servers.json',
    readFile: fs.readFile,
    writeFile: fs.writeFile,
    mkdir: fs.mkdir,
    rename: fs.rename,
    isAlive: () => true,
    probe: async () => true,
    spawnFn: () => { throw new Error('已在跑时绝不该 spawn'); },
    timeoutMs: 50,
    pollMs: 1,
    flights: new Map(),
    writerEnv: () => ({ [WRITER_BRIDGE_ENV]: 'http://127.0.0.1:' + HOST_PORT + '/dsh-lore/write', [WRITER_TOKEN_ENV]: 'tok-xyz' }),
  };

  const res = await callStart(options);
  assert.equal(res.json().running, true);
  assert.equal(fs.writes.length, 0, '已在跑 → 零写入');
  assert.equal('bridgePort' in fs.json('servers.json')[0], false);
});

test('S1：env 里没有端口 / 不是 URL → bridgePortOfEnv 返回 null（不记账）', () => {
  assert.equal(bridgePortOfEnv({ [WRITER_BRIDGE_ENV]: 'http://127.0.0.1:' + HOST_PORT + '/dsh-lore/write' }), HOST_PORT);
  assert.equal(bridgePortOfEnv({ [WRITER_BRIDGE_ENV]: 'http://127.0.0.1/dsh-lore/write' }), null, '没有端口');
  assert.equal(bridgePortOfEnv({ [WRITER_BRIDGE_ENV]: 'not a url' }), null);
  assert.equal(bridgePortOfEnv({}), null);
  assert.equal(bridgePortOfEnv(null), null);
  assert.equal(bridgePortOf(null), NaN, '条目里没有 bridgePort → NaN（= 未记录，不是 0）');
  assert.equal(bridgePortOf({ bridgePort: String(HOST_PORT) }), HOST_PORT, '数字字符串按 Number 归一（与端口口径一致）');
});

// ⌁⌁⌁ 宿主端口来源 / 注入 env 形状 ⌁⌁⌁

test('hostPortOf：读宿主 WebServer 服务的 listening port；拿不到一律 null（绝不猜）', () => {
  assert.equal(hostPortOf({ get: () => ({ port: HOST_PORT }) }), HOST_PORT);
  assert.equal(hostPortOf({ get: () => ({ port: 0 }) }), null, '还没 listen（port=0/undefined）→ null');
  assert.equal(hostPortOf({ get: () => ({}) }), null);
  assert.equal(hostPortOf({ get: () => null, webServer: { port: 7001 } }), 7001, 'get 拿不到时用 ctx.webServer 兜底');
  assert.equal(hostPortOf({ get: () => ({ getOrigin: () => 'http://127.0.0.1:6000' }) }), 6000, 'getOrigin 兜底');
  assert.equal(hostPortOf({ get: () => ({ getOrigin: () => { throw new Error('origin read before listen'); } }) }), null);
  assert.equal(hostPortOf({ get: () => ({ port: 'abc' }) }), null);
  assert.equal(hostPortOf({ get: () => { throw new Error('no service'); } }), null);
  // 服务代理未激活时**读属性本身**也可能抛（Cordis 服务代理）——不得让一次读端口把 apply 带崩
  assert.equal(hostPortOf({ get: () => ({ get port() { throw new Error('service not active'); } }) }), null);
  assert.equal(hostPortOf({}), null);
  assert.equal(hostPortOf(null), null);
});

test('writerBridgeEnvForPort：端口/令牌不合法 → null（不注入假 env）', () => {
  assert.deepEqual(writerBridgeEnvForPort(HOST_PORT, 'tok'), {
    [WRITER_BRIDGE_ENV]: 'http://127.0.0.1:' + HOST_PORT + '/dsh-lore/write',
    [WRITER_TOKEN_ENV]: 'tok',
  });
  for (const port of [0, -1, 1.5, '54551abc', null, undefined]) {
    assert.equal(writerBridgeEnvForPort(port, 'tok'), null, '非法端口：' + String(port));
  }
  assert.equal(writerBridgeEnvForPort(HOST_PORT, ''), null, '空令牌 = 桥未启用');
});

// ⌁⌁⌁ S2：对账 ⌁⌁⌁

test('对账①：bridgePort 不匹配 → kill 恰一次 + 重启恰一次 + 条目更新（再跑 = 零动作）', async () => {
  const h = bridgeHarness({
    servers: [{ loreDir: LORE_A, pid: 111, port: 7001, started: 'old', bridgePort: OLD_PORT, bridgeInjectedAt: 'old' }],
    alive: [111],
    onSpawn: () => [{ loreDir: LORE_A, pid: 9002, port: 7102, started: 'now' }],
  });

  const result = await reconcileBridgePorts(reconcileOptions(h));
  assert.equal(result.ran, true);
  assert.equal(result.checked, 1);
  assert.deepEqual(h.calls.kill, [111], 'kill 恰好一次、杀的是注册表里的 pid');
  assert.equal(h.calls.spawn.length, 1, '重启恰好一次');
  assert.match(h.calls.spawn[0].args[0].replace(/\\/g, '/'), /lib\/serve\.js$/, '脚本路径只从引擎根推');
  assert.deepEqual(h.calls.spawn[0].args.slice(1), ['start', '--lore', LORE_A]);
  assert.equal(h.calls.spawn[0].options.env[WRITER_BRIDGE_ENV], 'http://127.0.0.1:' + HOST_PORT + '/dsh-lore/write',
    '重启必须注入**当前**端口的桥 env');
  assert.equal(h.calls.spawn[0].options.env[WRITER_TOKEN_ENV], 'tok-xyz');

  assert.deepEqual(result.restarted, [{ repo: 'a', from: OLD_PORT, to: HOST_PORT, at: NOW.toISOString() }]);
  assert.deepEqual(result.skipped, []);

  const entry = h.fs.json('servers.json')[0];
  assert.equal(entry.bridgePort, HOST_PORT);
  assert.equal(entry.bridgeInjectedAt, NOW.toISOString());
  assert.equal(entry.bridgeRestartedAt, NOW.toISOString(), '对账重启额外留 bridgeRestartedAt（§7.43-2）');
  assert.equal(entry.pid, 9002, '条目跟着重启后的新服务走');

  // 幂等（设计 §7.43-3）：第二次 bridgePort 已等于当前端口 → 零动作零写入
  const writesBefore = h.fs.writes.length;
  const again = await reconcileBridgePorts(reconcileOptions(h));
  assert.deepEqual(again.restarted, []);
  assert.deepEqual(again.skipped, []);
  assert.equal(again.unchanged, 1);
  assert.equal(h.calls.kill.length, 1, '幂等：不再 kill');
  assert.equal(h.calls.spawn.length, 1, '幂等：不再启动');
  assert.equal(h.fs.writes.length, writesBefore, '幂等：零写入');
});

test('对账②：bridgePort 已等于当前端口 → 零动作（不探活 / 不 kill / 不 spawn / 零写入）', async () => {
  const h = bridgeHarness({
    servers: [{ loreDir: LORE_A, pid: 111, port: 7001, bridgePort: HOST_PORT, bridgeInjectedAt: 'old' }],
    alive: [111],
  });
  const result = await reconcileBridgePorts(reconcileOptions(h));

  assert.equal(result.ran, true);
  assert.equal(result.unchanged, 1);
  assert.deepEqual(result.restarted, []);
  assert.deepEqual(result.skipped, []);
  assert.deepEqual(h.calls.kill, []);
  assert.deepEqual(h.calls.spawn, []);
  assert.deepEqual(h.calls.probe, [], '连探活都不做（幂等 = 完全零动作）');
  assert.equal(h.fs.writes.length, 0, '零写入');
});

test('对账③：桥不可用（无 llm）/ 端口不可知 → 零动作且不消耗一次性标记', async () => {
  resetBridgeReconcileState();
  const fs = memoryFs({
    'servers.json': JSON.stringify([{ loreDir: LORE_A, pid: 111, port: 7001, bridgePort: OLD_PORT }]),
  });
  const calls = { kill: 0, spawn: 0 };
  const living = new Set([111]);
  const deps = {
    serversPath: 'servers.json',
    readFile: fs.readFile,
    writeFile: fs.writeFile,
    mkdir: fs.mkdir,
    rename: fs.rename,
    isAlive: (pid) => living.has(pid),
    kill: (pid) => { calls.kill += 1; living.delete(pid); },
    probe: async () => true,
    spawnFn: () => {
      calls.spawn += 1;
      // 模拟 serve.js 起好服务后的登记（新 pid 活着、端口可连）
      fs.store.set('servers.json', JSON.stringify([{ loreDir: LORE_A, pid: 9002, port: 7102, started: 'now' }]));
      living.add(9002);
      return { pid: 9002, unref() {}, once() {} };
    },
    timeoutMs: 50,
    pollMs: 1,
    killTimeoutMs: 20,
    now: () => NOW,
  };

  // 无 llm（宿主没给模型服务）→ 一律不动
  const noLlm = { get: (name) => (name === 'llm' ? null : { port: HOST_PORT }) };
  assert.equal(bridgeReconcileTick(noLlm, deps), null);
  // 有 llm 但端口不可知（webServer 服务还没 listen）→ 不动
  const noPort = { get: (name) => (name === 'llm' ? LLM : {}) };
  assert.equal(bridgeReconcileTick(noPort, deps), null);
  assert.equal(calls.kill, 0);
  assert.equal(calls.spawn, 0);
  assert.equal(fs.writes.length, 0);
  assert.equal(bridgeReconcileState().reconciled, false, '「没做成」不消耗一次性标记（服务就绪后还能补跑）');

  // 桥可用 + 端口可知 → 这次真的对账；同一进程再调 = null（每生命周期只跑一次）
  const ready = { get: (name) => (name === 'llm' ? LLM : { port: HOST_PORT }) };
  const promise = bridgeReconcileTick(ready, deps);
  assert.ok(promise, '桥和端口都就绪时必须真的开始对账');
  const result = await promise;
  assert.equal(result.ran, true);
  assert.equal(calls.kill, 1);
  assert.equal(calls.spawn, 1);
  assert.equal(result.restarted.length, 1);
  assert.deepEqual(bridgeReconcileState(), {
    reconciled: true,
    restarts: [{ repo: LORE_A, from: OLD_PORT, to: HOST_PORT, at: NOW.toISOString() }],
  }, 'restarts 只报本进程做过的（无仓名时用 loreDir 作 label，不编造）');
  assert.equal(bridgeReconcileTick(ready, deps), null, '每进程生命周期只跑一次（失败也不重试）');
  resetBridgeReconcileState();
});

test('对账④：核对不过（探活失败 / pid 已死）→ 不 kill、不重启，skipped 原因可见', async () => {
  // 端口探活失败：pid 活着但端口不可连 → 不 kill
  const h1 = bridgeHarness({
    servers: [{ loreDir: LORE_A, pid: 111, port: 7001, bridgePort: OLD_PORT }],
    alive: [111],
    probeOk: () => false,
  });
  const r1 = await reconcileBridgePorts(reconcileOptions(h1));
  assert.deepEqual(h1.calls.kill, [], '核对不过绝不 kill');
  assert.deepEqual(h1.calls.spawn, []);
  assert.deepEqual(r1.skipped, [{ repo: 'a', reason: 'pid-not-owner', detail: 'port-unreachable', from: OLD_PORT }]);

  // pid 已死：什么都别做（重启由面板/对账之外的路径负责；这里不能误杀别人的端口）
  const h2 = bridgeHarness({
    servers: [{ loreDir: LORE_A, pid: 111, port: 7001, bridgePort: OLD_PORT }],
    alive: [],
  });
  const r2 = await reconcileBridgePorts(reconcileOptions(h2));
  assert.deepEqual(h2.calls.kill, []);
  assert.deepEqual(h2.calls.probe, [], 'pid 不活时连探活都不用做');
  assert.deepEqual(r2.skipped, [{ repo: 'a', reason: 'pid-not-owner', detail: 'pid-not-alive', from: OLD_PORT }]);

  // 条目缺 port/pid（不是「在跑」条目）→ 也不动
  const h3 = bridgeHarness({
    servers: [{ loreDir: LORE_A, pid: 0, port: 0, bridgePort: OLD_PORT }],
    alive: [],
  });
  const r3 = await reconcileBridgePorts(reconcileOptions(h3));
  assert.deepEqual(r3.skipped, [{ repo: 'a', reason: 'not-running', from: OLD_PORT }]);
  assert.equal(h3.fs.writes.length, 0);
});

test('对账⑤：kill 抛错 → 不崩、如实记录，其它仓继续被重启', async () => {
  const h = bridgeHarness({
    servers: [
      { loreDir: LORE_A, pid: 111, port: 7001, bridgePort: OLD_PORT },
      { loreDir: LORE_B, pid: 222, port: 7002, bridgePort: OLD_PORT },
    ],
    repos: [{ name: 'a', loreDir: LORE_A }, { name: 'b', loreDir: LORE_B }],
    alive: [111, 222],
    onKill: (pid) => (pid === 111 ? 'throw' : 'ok'),
    onSpawn: () => [{ loreDir: LORE_B, pid: 9002, port: 7102, started: 'now' }],
  });

  const result = await reconcileBridgePorts(reconcileOptions(h));   // 不得 reject
  assert.equal(result.restarted.length, 1, 'B 继续被重启');
  assert.equal(result.restarted[0].repo, 'b');
  assert.equal(result.skipped.length, 1);
  assert.equal(result.skipped[0].repo, 'a');
  assert.equal(result.skipped[0].reason, 'kill-failed');
  assert.match(result.skipped[0].error, /EPERM/, '错误原文必须留下（不静默）');
  assert.deepEqual(h.calls.kill, [111, 222], '两个仓都尝试过（互不影响）');
  assert.equal(h.calls.spawn.length, 1, '只有 kill 成功的那个仓被重启');
});

test('对账：kill 发出后进程不消失 → 记 kill-ineffective，且不硬起第二个服务', async () => {
  const h = bridgeHarness({
    servers: [{ loreDir: LORE_A, pid: 111, port: 7001, bridgePort: OLD_PORT }],
    alive: [111],
    onKill: () => 'ignore',
  });
  const result = await reconcileBridgePorts(reconcileOptions(h));
  assert.deepEqual(result.skipped, [{ repo: 'a', reason: 'kill-ineffective', from: OLD_PORT }]);
  assert.deepEqual(h.calls.spawn, [], '进程还在时绝不 spawn（否则两个服务抢同一份注册表）');
});

test('对账：重启失败（超时）→ restart-failed 且不写入假 bridgePort', async () => {
  const h = bridgeHarness({
    servers: [{ loreDir: LORE_A, pid: 111, port: 7001, bridgePort: OLD_PORT }],
    alive: [111],
    onSpawn: () => [{ loreDir: LORE_A, pid: 9002, port: 0, started: 'now' }],   // 端口没起来 → 等不到 running
  });
  const result = await reconcileBridgePorts(reconcileOptions(h, { timeoutMs: 30 }));
  assert.equal(result.skipped.length, 1);
  assert.equal(result.skipped[0].reason, 'restart-failed');
  assert.deepEqual(result.restarted, []);
  assert.equal(h.fs.writes.length, 0, '没成功就不许写新的 bridgePort');
});

// ⌁⌁⌁ S3：可观测 ⌁⌁⌁

test('自检⑦：bridgeRestarts 只报本进程做过的重启；空 = []; 坏条目跳过、字段归一', () => {
  assert.deepEqual(buildSelfcheckPayload().bridgeRestarts, [], '没做过 → 空数组');
  assert.deepEqual(buildSelfcheckPayload({ bridgeRestarts: 'nope' }).bridgeRestarts, []);
  assert.deepEqual(
    buildSelfcheckPayload({
      bridgeRestarts: [
        { repo: 'a', from: OLD_PORT, to: HOST_PORT, at: NOW.toISOString() },
        { repo: 'b', from: null, to: HOST_PORT, at: NOW.toISOString() },
        { repo: 'bad-from', from: '61294', to: 54551, at: 5 },
        { nope: true },
        null,
      ],
    }).bridgeRestarts,
    [
      { repo: 'a', from: OLD_PORT, to: HOST_PORT, at: NOW.toISOString() },
      { repo: 'b', from: null, to: HOST_PORT, at: NOW.toISOString() },
      { repo: 'bad-from', from: null, to: 54551, at: null },
    ],
    '形状固定为 {repo, from, to, at}；缺 repo 的条目跳过（不编造）',
  );
});

test('repos⑥：每个已登记仓的 bridge{port,stale} 两态；不传 bridge 选项时形状逐字不变', async () => {
  const servers = [
    { loreDir: LORE_A, pid: 111, port: 7001, bridgePort: OLD_PORT },
    { loreDir: LORE_B, pid: 222, port: 7002, bridgePort: HOST_PORT },
  ];
  const repos = [{ name: 'a', loreDir: LORE_A }, { name: 'b', loreDir: LORE_B }];
  const base = { repos, servers, isAlive: (pid) => pid === 111 || pid === 222 };

  // 旧形状：不传 bridge → 输出仍只有 §7.21 的五个字段（不给旧调用方添字段）
  assert.deepEqual(buildReposView(base), [
    { name: 'a', loreDir: LORE_A, running: true, port: 7001, url: 'http://127.0.0.1:7001/site/' },
    { name: 'b', loreDir: LORE_B, running: true, port: 7002, url: 'http://127.0.0.1:7002/site/' },
  ]);

  const view = buildReposView(Object.assign({}, base, { bridge: { available: true, hostPort: HOST_PORT } }));
  assert.deepEqual(view[0].bridge, { port: OLD_PORT, stale: true }, '记录端口 ≠ 当前端口 → stale');
  assert.deepEqual(view[1].bridge, { port: HOST_PORT, stale: false }, '相等 → 不 stale');

  // 桥不可用 → 一律不判 stale（设计原式：「桥可用 && 端口不等」）
  const noBridge = buildReposView(Object.assign({}, base, { bridge: { available: false, hostPort: HOST_PORT } }));
  assert.deepEqual(noBridge.map((entry) => entry.bridge.stale), [false, false]);
  // 当前端口不可知 → 不判 stale（不制造假警报），但记录端口照实回
  const noPort = buildReposView(Object.assign({}, base, { bridge: { available: true, hostPort: null } }));
  assert.deepEqual(noPort.map((entry) => entry.bridge), [
    { port: OLD_PORT, stale: false },
    { port: HOST_PORT, stale: false },
  ]);

  // 路由层真的把这个字段发出去（面板/用户看到的就是这个 JSON）
  const fs = memoryFs({
    'repos.json': JSON.stringify(repos),
    'servers.json': JSON.stringify(servers),
  });
  const res = fakeRes();
  await handleReposRoute({ method: 'GET', url: REPOS_ROUTE_PATH }, res, {
    reposPath: 'repos.json',
    serversPath: 'servers.json',
    readFile: fs.readFile,
    isAlive: (pid) => pid === 111 || pid === 222,
    bridge: { available: true, hostPort: HOST_PORT },
  });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.json().repos.map((entry) => entry.bridge), [
    { port: OLD_PORT, stale: true },
    { port: HOST_PORT, stale: false },
  ]);
});

// ⌁⌁⌁ 纯 I/O 边界 / startRepo 直调 ⌁⌁⌁

test('recordBridgeStamp：无命中条目 / 非法端口 / 注册表缺失 → 如实失败（不造条目、不抛）', () => {
  const fs = memoryFs({ 'servers.json': JSON.stringify([{ loreDir: LORE_B, pid: 1, port: 7002 }]) });
  const write = { writeFile: fs.writeFile, mkdir: fs.mkdir, rename: fs.rename, readFile: fs.readFile };
  assert.deepEqual(
    recordBridgeStamp(Object.assign({ serversPath: 'servers.json', loreDir: LORE_A, bridgePort: HOST_PORT }, write)),
    { ok: false, error: 'no-entry' },
    '没有该仓条目 → 不创建假条目',
  );
  assert.deepEqual(
    recordBridgeStamp(Object.assign({ serversPath: 'servers.json', loreDir: LORE_A, bridgePort: 0 }, write)),
    { ok: false, error: 'invalid-port' },
  );
  assert.deepEqual(
    recordBridgeStamp(Object.assign({ serversPath: 'missing.json', loreDir: LORE_A, bridgePort: HOST_PORT }, write)),
    { ok: false, error: 'no-entry' },
  );
  assert.equal(fs.writes.length, 0, '失败路径零写入');
});

test('startRepo 直调：注入桥 env 时返回 bridge 记账结果；写不进去也如实带回 error', async () => {
  const fs = memoryFs({ 'servers.json': JSON.stringify([]) });
  const ok = await startRepo({
    repo: { loreDir: LORE_A },
    readFile: fs.readFile,
    writeFile: fs.writeFile,
    mkdir: fs.mkdir,
    rename: fs.rename,
    serversPath: 'servers.json',
    isAlive: () => true,
    probe: async () => true,
    spawnFn: () => {
      fs.store.set('servers.json', JSON.stringify([{ loreDir: LORE_A, pid: 4001, port: 7122, started: 's' }]));
      return { pid: 4001, unref() {}, once() {} };
    },
    timeoutMs: 50,
    pollMs: 1,
    now: () => NOW,
    env: { [WRITER_BRIDGE_ENV]: 'http://127.0.0.1:' + HOST_PORT + '/dsh-lore/write', [WRITER_TOKEN_ENV]: 'tok' },
  });
  assert.equal(ok.running, true);
  assert.deepEqual(ok.bridge, { port: HOST_PORT, recorded: true, error: null });
  assert.equal(fs.json('servers.json')[0].bridgePort, HOST_PORT);

  // 写入失败（rename 抛错）→ startRepo 不崩，把失败原因带回。
  // 先把注册表清空，否则上次启动留下的存活条目会让本行走「已经在跑」分支（那条路不记账）。
  fs.store.set('servers.json', JSON.stringify([]));
  const broken = await startRepo({
    repo: { loreDir: LORE_A },
    readFile: fs.readFile,
    writeFile: fs.writeFile,
    mkdir: fs.mkdir,
    rename: () => { throw new Error('EPERM: rename denied'); },
    serversPath: 'servers.json',
    isAlive: () => true,
    probe: async () => true,
    spawnFn: () => {
      fs.store.set('servers.json', JSON.stringify([{ loreDir: LORE_A, pid: 4001, port: 7122, started: 's' }]));
      return { pid: 4001, unref() {}, once() {} };
    },
    timeoutMs: 50,
    pollMs: 1,
    env: { [WRITER_BRIDGE_ENV]: 'http://127.0.0.1:' + HOST_PORT + '/dsh-lore/write', [WRITER_TOKEN_ENV]: 'tok' },
  });
  assert.equal(broken.running, true, '记账失败不影响启动结果');
  assert.equal(broken.bridge.recorded, false);
  assert.match(broken.bridge.error, /EPERM/);
});

test('apply：桥不可用 / 端口不可知时对账不启动（不消耗一次性标记、不抛、不读真实注册表）', () => {
  resetBridgeReconcileState();
  const makeCtx = (get) => ({
    tools: { register() {} },
    webServer: { register() { return () => {}; } },
    get,
  });

  // 端口不可知（fake webServer 没有 port/getOrigin）
  apply(makeCtx((name) => (name === 'llm' ? LLM : null)));
  assert.equal(bridgeReconcileState().reconciled, false, '端口不可知 → 不消耗标记');
  assert.deepEqual(bridgeReconcileState().restarts, []);

  // 桥不可用
  const ctx = makeCtx(() => null);
  ctx.webServer.port = HOST_PORT;
  apply(ctx);
  assert.equal(bridgeReconcileState().reconciled, false, '桥不可用 → 不消耗标记');
  assert.deepEqual(bridgeReconcileState().restarts, []);
});

test('WRITER_TOKEN 形状：插件进程内令牌稳定，既用于请求闸也用于对账注入的 env', () => {
  assert.equal(typeof WRITER_TOKEN, 'string');
  assert.ok(WRITER_TOKEN.length >= 32);
  assert.deepEqual(writerBridgeEnvForPort(HOST_PORT, WRITER_TOKEN), {
    [WRITER_BRIDGE_ENV]: 'http://127.0.0.1:' + HOST_PORT + '/dsh-lore/write',
    [WRITER_TOKEN_ENV]: WRITER_TOKEN,
  });
});
