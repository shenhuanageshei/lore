// plugin/dsh/test/sync-route.test.mjs —— 计划 §7.32-C（t-72 / S3）面板写页控制端点。
//
// 覆盖：
//   · GET  /dsh-lore/sync/plan：spawn node lib/sync.js plan <loreDir>（15s 超时）→ 原样返回 plan JSON；
//     仓未登记 → 400 零 spawn；plan 失败 → 502 人话错误；
//   · POST /dsh-lore/sync/rewrite：仓 server 未运行 → 400 且零 fetch；运行中 → 代理到该仓
//     POST /api/sync/rewrite-requests（端口取自 servers.json）；
//   · POST /dsh-lore/sync/run write：**无 confirm:true → 400 且零 spawn**；带 confirm → 先跑 plan 取页数，
//     再单飞后台 spawn（并发/重复 confirm 只有一次 write spawn）；status 可读 running/pid/tail/startedAt；
//   · POST /dsh-lore/sync/run plan|finalize：确定性同步跑、零 AI。
//
// 零网络、零真实子进程：spawn / fetch / 注册表 / 日志读取全部注入假实现。
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { join } from 'node:path';
import {
  handleSyncRoute, SYNC_PLAN_ROUTE_PATH, SYNC_REWRITE_ROUTE_PATH,
  SYNC_RUN_ROUTE_PATH, SYNC_RUN_STATUS_ROUTE_PATH,
} from '../lib/panel-route.mjs';

const LORE_DIR = join(process.cwd(), 'sync-fake-repo', '.lore');
const REPO = { name: 'demo', loreDir: LORE_DIR };
const JSON_HEADERS = { 'content-type': 'application/json' };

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

function fakeChild({ stdout = '', stderr = '', code = 0, pid = 9001, hang = false } = {}) {
  const child = new EventEmitter();
  child.pid = pid;
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.killed = false;
  child.kill = () => { child.killed = true; };
  child.unref = () => {};
  if (!hang) {
    setImmediate(() => {
      if (stdout) child.stdout.emit('data', stdout);
      if (stderr) child.stderr.emit('data', stderr);
      child.emit('exit', code, null);
    });
  }
  return child;
}

function memoryRegistry({ repos = [REPO], servers = [] } = {}) {
  return (path) => {
    if (path === 'repos.json') return JSON.stringify(repos);
    if (path === 'servers.json') return JSON.stringify(servers);
    throw Object.assign(new Error('ENOENT: ' + path), { code: 'ENOENT' });
  };
}

function baseOptions(readFile, extra = {}) {
  return Object.assign({
    reposPath: 'repos.json',
    serversPath: 'servers.json',
    readFile,
  }, extra);
}

async function callPlan(options, repo = 'demo') {
  const res = fakeRes();
  await handleSyncRoute(
    { method: 'GET', url: SYNC_PLAN_ROUTE_PATH + '?repo=' + encodeURIComponent(repo) },
    res,
    options,
  );
  return res;
}

async function callPost(url, body, options) {
  const res = fakeRes();
  await handleSyncRoute(
    { method: 'POST', url, headers: JSON_HEADERS },
    res,
    Object.assign({ readBody: async () => JSON.stringify(body) }, options),
  );
  return res;
}

async function callStatus(options, repo = 'demo') {
  const res = fakeRes();
  await handleSyncRoute(
    { method: 'GET', url: SYNC_RUN_STATUS_ROUTE_PATH + '?repo=' + encodeURIComponent(repo) },
    res,
    options,
  );
  return res;
}

const PLAN = {
  map: { modules: 2 },
  worklist: [
    { page: 'lib/a.js', reason: 'source-changed', ai: true },
    { page: 'lib/b.js', reason: 'map-changed', ai: false },
  ],
  fresh: 0,
  ai: 1,
  mechanical: 1,
  blocked: [],
  issues: [],
};

test('sync/plan：spawn sync.js plan <loreDir>，原样返回 stale 清单 JSON；未登记仓 400 零 spawn', async () => {
  const calls = [];
  const spawnFn = (cmd, args) => { calls.push({ cmd, args }); return fakeChild({ stdout: JSON.stringify(PLAN) }); };
  const options = baseOptions(memoryRegistry(), { spawnFn });

  const res = await callPlan(options);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.json(), PLAN, 'plan JSON 原样返回（不重排字段）');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].cmd, process.execPath);
  assert.match(calls[0].args[0].replace(/\\/g, '/'), /lib\/sync\.js$/);
  assert.deepEqual(calls[0].args.slice(1), ['plan', LORE_DIR], 'sync.js plan <loreDir>');

  const unknown = await callPlan(options, 'not-registered');
  assert.equal(unknown.statusCode, 400);
  assert.equal(calls.length, 1, '未登记仓不得 spawn');
  assert.match(unknown.json().error, /未登记的仓/);

  // 面板发的是 loreDir（不是仓名）：同一条入口必须能按 resolve(loreDir) 命中。
  const byLoreDir = await callPlan(options, LORE_DIR);
  assert.equal(byLoreDir.statusCode, 200, 'repo 参数也接受 loreDir（面板就是这样发的）');
  assert.deepEqual(byLoreDir.json(), PLAN);
  assert.equal(calls.length, 2);
});

test('sync/run write：无 confirm → 400 且零 spawn（写手绝不默认开跑）', async () => {
  const calls = [];
  const spawnFn = (...args) => { calls.push(args); return fakeChild({ stdout: JSON.stringify(PLAN) }); };
  const options = baseOptions(memoryRegistry(), { spawnFn });

  for (const body of [
    { repo: 'demo', mode: 'write' },
    { repo: 'demo', mode: 'write', confirm: false },
    { repo: 'demo', mode: 'write', confirm: 'true' },
  ]) {
    const res = await callPost(SYNC_RUN_ROUTE_PATH, body, options);
    assert.equal(res.statusCode, 400, '无 confirm:true 必须 400：' + JSON.stringify(body));
    assert.equal(calls.length, 0, '无 confirm 时**零子进程**');
    assert.match(res.json().error, /confirm/);
    assert.match(res.json().error, /没有启动任何子进程/);
  }
});

test('sync/run write：带 confirm 先 plan 取页数、单飞后台一次；第二次 confirm 不重复 spawn；status 可读', async () => {
  const planCalls = [];
  const writeCalls = [];
  const writeChild = fakeChild({ hang: true, pid: 4242 });
  const spawnFn = (cmd, args, spawnOptions) => {
    if (args[1] === 'plan') {
      planCalls.push({ cmd, args, spawnOptions });
      return fakeChild({ stdout: JSON.stringify(PLAN), pid: 4100 + planCalls.length });
    }
    writeCalls.push({ cmd, args, spawnOptions });
    return writeChild;
  };
  const runs = new Map();
  const options = baseOptions(memoryRegistry(), {
    spawnFn,
    syncRuns: runs,
    mkdirSync: () => {},
    openLog: () => ({ fd: 0, close() {} }),
    readLog: () => 'line-1\nline-2\n',
    isAlive: () => true,
    now: () => new Date('2026-12-12T00:00:00.000Z'),
    planTimeoutMs: 200,
  });

  const first = await callPost(SYNC_RUN_ROUTE_PATH, { repo: 'demo', mode: 'write', confirm: true }, options);
  assert.equal(first.statusCode, 200);
  const payload = first.json();
  assert.equal(payload.ok, true);
  assert.equal(payload.started, true);
  assert.equal(payload.running, true);
  assert.equal(payload.pages, 1, '页数 = plan.worklist 里 ai:true 的条数');
  assert.equal(payload.ai, 1);
  assert.equal(payload.pid, 4242);
  assert.equal(payload.startedAt, '2026-12-12T00:00:00.000Z');
  assert.equal(planCalls.length, 1, 'confirm 后先跑了一次 plan（取页数）');
  assert.equal(writeCalls.length, 1, '恰好一次 write spawn');
  assert.match(writeCalls[0].args[0].replace(/\\/g, '/'), /lib\/sync\.js$/);
  assert.deepEqual(writeCalls[0].args.slice(1), ['write', LORE_DIR]);
  assert.equal(writeCalls[0].spawnOptions.detached, true, '写手必须 detached（活得比请求长）');
  assert.equal(Array.isArray(writeCalls[0].spawnOptions.stdio), true, '日志经 fd 重定向（不占宿主事件循环）');

  const status = await callStatus(options);
  assert.equal(status.statusCode, 200);
  assert.deepEqual(status.json(), {
    running: true,
    pid: 4242,
    tail: 'line-1\nline-2',
    startedAt: '2026-12-12T00:00:00.000Z',
  });

  // 单飞：第二次 confirm 只回 alreadyRunning，不再 spawn（也没再跑 plan）。
  const second = await callPost(SYNC_RUN_ROUTE_PATH, { repo: 'demo', mode: 'write', confirm: true }, options);
  assert.equal(second.statusCode, 200);
  assert.equal(second.json().started, false);
  assert.equal(second.json().alreadyRunning, true);
  assert.equal(second.json().running, true);
  assert.equal(writeCalls.length, 1, '单飞：第二次 confirm 不得再起写手');
  assert.equal(planCalls.length, 1, '已有人跑：无需再跑 plan');

  // 子进程退出 → status 转 running:false（条目保留，tail 仍可读）。
  writeChild.emit('exit', 0, null);
  await new Promise((done) => setImmediate(done));
  const finished = await callStatus(options);
  assert.equal(finished.json().running, false);
  assert.equal(finished.json().tail, 'line-1\nline-2', '结束后 tail 仍可读');
});

test('sync/rewrite：仓 server 未运行 → 400 且零 fetch；运行中 → 代理到该仓 /api/sync/rewrite-requests', async () => {
  const fetchCalls = [];
  const fetchFn = async (url, init) => {
    fetchCalls.push({ url, init });
    return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, queued: true }) };
  };
  const stopped = baseOptions(memoryRegistry({ servers: [] }), { fetchFn });
  const notRunning = await callPost(SYNC_REWRITE_ROUTE_PATH, { repo: 'demo', page: 'lib/a.js' }, stopped);
  assert.equal(notRunning.statusCode, 400);
  assert.equal(fetchCalls.length, 0, '仓未运行 → 零 fetch');
  assert.match(notRunning.json().error, /没有在运行/);

  const running = baseOptions(memoryRegistry({
    servers: [{ loreDir: LORE_DIR, pid: 4321, port: 7122 }],
  }), { fetchFn, isAlive: () => true, probe: async () => true });
  const queued = await callPost(SYNC_REWRITE_ROUTE_PATH, {
    repo: 'demo', page: 'lib/a.js', instruction: '讲清调度',
  }, running);
  assert.equal(queued.statusCode, 200);
  assert.deepEqual(queued.json(), { ok: true, queued: true }, '原样转发该仓 server 的回包');
  assert.equal(fetchCalls.length, 1);
  assert.equal(fetchCalls[0].url, 'http://127.0.0.1:7122/api/sync/rewrite-requests');
  assert.equal(fetchCalls[0].init.method, 'POST');
  assert.deepEqual(JSON.parse(fetchCalls[0].init.body), { page: 'lib/a.js', instruction: '讲清调度' });
});

test('sync/run plan|finalize：同步跑（零 AI），返回 { ok, mode, result }', async () => {
  const calls = [];
  const spawnFn = (cmd, args) => {
    calls.push(args);
    const payload = args[1] === 'plan' ? PLAN : { stamped: 1, pages: ['lib/a.js'] };
    return fakeChild({ stdout: JSON.stringify(payload) });
  };
  const options = baseOptions(memoryRegistry(), { spawnFn });

  const plan = await callPost(SYNC_RUN_ROUTE_PATH, { repo: 'demo', mode: 'plan' }, options);
  assert.equal(plan.statusCode, 200);
  assert.deepEqual(plan.json(), { ok: true, mode: 'plan', result: PLAN });
  assert.deepEqual(calls[0].slice(1), ['plan', LORE_DIR]);

  const finalize = await callPost(SYNC_RUN_ROUTE_PATH, { repo: 'demo', mode: 'finalize' }, options);
  assert.equal(finalize.statusCode, 200);
  assert.deepEqual(finalize.json(), { ok: true, mode: 'finalize', result: { stamped: 1, pages: ['lib/a.js'] } });
  assert.deepEqual(calls[1].slice(1), ['finalize', LORE_DIR]);

  const badMode = await callPost(SYNC_RUN_ROUTE_PATH, { repo: 'demo', mode: 'nope' }, options);
  assert.equal(badMode.statusCode, 400);
  assert.equal(calls.length, 2, '非法 mode 零 spawn');
});

test('sync 路由面：未知子路径 404；非 GET/POST 405', async () => {
  const res = fakeRes();
  await handleSyncRoute({ method: 'GET', url: '/dsh-lore/sync/nope' }, res, {});
  assert.equal(res.statusCode, 404);
  assert.deepEqual(res.json(), { error: 'not found' });

  const postPlan = fakeRes();
  await handleSyncRoute({ method: 'POST', url: SYNC_PLAN_ROUTE_PATH }, postPlan, {});
  assert.equal(postPlan.statusCode, 405);
  assert.equal(postPlan.headers.allow, 'GET');

  const getRun = fakeRes();
  await handleSyncRoute({ method: 'GET', url: SYNC_RUN_ROUTE_PATH }, getRun, {});
  assert.equal(getRun.statusCode, 405);
  assert.equal(getRun.headers.allow, 'POST');
});
