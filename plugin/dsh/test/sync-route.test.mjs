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
  handleSyncRoute, runProcess, MAX_CHILD_OUTPUT_BYTES, SYNC_PLAN_CACHE_TTL_MS, SYNC_PLAN_ROUTE_PATH,
  SYNC_REWRITE_ROUTE_PATH, SYNC_RUN_ROUTE_PATH, SYNC_RUN_STATUS_ROUTE_PATH,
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
      child.emit('close', code, null);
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
  // 每个用例自带一份 plan 缓存（§7.33 #3 起同仓 15 秒内复用）：否则前一个用例的结果会当成本用例的「缓存命中」。
  const options = baseOptions(memoryRegistry(), { spawnFn, planCache: new Map() });

  const res = await callPlan(options);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.json(), PLAN, 'plan JSON 原样返回（不重排字段）');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].cmd, process.execPath);
  assert.match(calls[0].args[0].replace(/\\/g, '/'), /lib\/sync\.js$/);
  // t-90：plan 改走 --out <临时文件>（完整 JSON 不再经 stdout）；最终路径断言在 panel-route.test.mjs。
  assert.deepEqual(calls[0].args.slice(1, 3), ['plan', LORE_DIR], 'sync.js plan <loreDir>');
  assert.equal(calls[0].args[3], '--out', 'sync.js plan 增带 --out');
  assert.equal(typeof calls[0].args[4], 'string');

  const unknown = await callPlan(options, 'not-registered');
  assert.equal(unknown.statusCode, 400);
  assert.equal(calls.length, 1, '未登记仓不得 spawn');
  assert.match(unknown.json().error, /未登记的仓/);

  // 面板发的是 loreDir（不是仓名）：同一条入口必须能按 resolve(loreDir) 命中。
  // 用**新的缓存**跑这条：同一个仓的 15 秒缓存会命中上一次结果（那是另一个用例的事）。
  const byLoreDirOptions = Object.assign({}, options, { planCache: new Map() });
  const byLoreDir = await callPlan(byLoreDirOptions, LORE_DIR);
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
  assert.deepEqual(calls[0].slice(1, 3), ['plan', LORE_DIR]);
  assert.equal(calls[0][3], '--out', 'plan 通过 --out 临时文件取完整 JSON');
  assert.equal(typeof calls[0][4], 'string');

  const finalize = await callPost(SYNC_RUN_ROUTE_PATH, { repo: 'demo', mode: 'finalize' }, options);
  assert.equal(finalize.statusCode, 200);
  assert.deepEqual(finalize.json(), { ok: true, mode: 'finalize', result: { stamped: 1, pages: ['lib/a.js'] } });
  assert.deepEqual(calls[1].slice(1), ['finalize', LORE_DIR]);

  const badMode = await callPost(SYNC_RUN_ROUTE_PATH, { repo: 'demo', mode: 'nope' }, options);
  assert.equal(badMode.statusCode, 400);
  assert.equal(calls.length, 2, '非法 mode 零 spawn');
});

test('plan 校验：JSON 数组不是 plan（sync/plan 502；sync/run plan 的 result 不当数组）', async () => {
  const arrayPlan = JSON.stringify([{ worklist: [{ page: 'lib/a.js', ai: true }] }]);
  const options = baseOptions(memoryRegistry(), {
    spawnFn: () => fakeChild({ stdout: arrayPlan }),
    planCache: new Map(),
  });
  const plan = await callPlan(options);
  assert.equal(plan.statusCode, 502);
  assert.match(plan.json().error, /sync plan 的输出不是 JSON/);
  const run = await callPost(SYNC_RUN_ROUTE_PATH, { repo: 'demo', mode: 'plan' }, options);
  assert.equal(run.statusCode, 200);
  assert.equal(Array.isArray(run.json().result), false, 'result 不得是数组');
  assert.equal(typeof run.json().result, 'string', '不可用 plan 回落为文本，不把数组当结果');
});

// —— 计划 §7.33 整改（t-73）新增用例 ——

// #3 同源闸 + 同仓 15 秒单飞缓存：本端点会 spawn 子进程，挡的是「本机任意网页的简单 GET」。
test('sync/plan：跨源 Origin → 400 且零 spawn；同源两次 → 同仓 15 秒内只 spawn 一次（缓存/单飞）', async () => {
  const calls = [];
  const spawnFn = (cmd, args) => { calls.push({ cmd, args }); return fakeChild({ stdout: JSON.stringify(PLAN) }); };
  let clock = 1000;
  const options = baseOptions(memoryRegistry(), { spawnFn, planCache: new Map(), nowMs: () => clock });

  const cross = fakeRes();
  await handleSyncRoute(
    {
      method: 'GET',
      url: SYNC_PLAN_ROUTE_PATH + '?repo=demo',
      headers: { origin: 'http://evil.example', host: '127.0.0.1:52094' },
    },
    cross,
    options,
  );
  assert.equal(cross.statusCode, 400, '跨源 Origin 必须 400');
  assert.match(cross.json().error, /Origin 不是宿主自身源/);
  assert.equal(calls.length, 0, '跨源必须**零 spawn**');

  const sameOrigin = { origin: 'http://127.0.0.1:52094', host: '127.0.0.1:52094' };
  const ask = async () => {
    const res = fakeRes();
    await handleSyncRoute({ method: 'GET', url: SYNC_PLAN_ROUTE_PATH + '?repo=demo', headers: sameOrigin }, res, options);
    return res;
  };
  const first = await ask();
  assert.equal(first.statusCode, 200);
  assert.deepEqual(first.json(), PLAN);
  clock += 1000;
  const second = await ask();
  assert.equal(second.statusCode, 200);
  assert.deepEqual(second.json(), PLAN);
  assert.equal(calls.length, 1, '同仓 15 秒内第二次命中缓存：只 spawn 一次');

  // 并发单飞：同一 tick 打两次，第二次共用第一次的 pending，不再起第二个子进程。
  clock += SYNC_PLAN_CACHE_TTL_MS + 1;
  const [a, b] = await Promise.all([ask(), ask()]);
  assert.equal(a.statusCode, 200);
  assert.equal(b.statusCode, 200);
  assert.equal(calls.length, 2, '同仓并发只 spawn 一次（单飞）');

  // TTL 过期 → 重新 spawn（缓存不是永久的）。
  clock += SYNC_PLAN_CACHE_TTL_MS + 1;
  await ask();
  assert.equal(calls.length, 3, '超过 15 秒必须重新跑 plan');

  // 缺 Origin（curl / 宿主内部调用）按既有降级口径放行（§7.25 的同一口径）。
  const noOrigin = fakeRes();
  await handleSyncRoute({ method: 'GET', url: SYNC_PLAN_ROUTE_PATH + '?repo=demo', headers: {} }, noOrigin, options);
  assert.equal(noOrigin.statusCode, 200, '没有 Origin 头不得被误杀');
});

// #4 写手单飞占位提前：并发两个 confirm 只能起一个写手，且第二个连 plan 都不再跑。
test('sync/run write：并发两个 confirm:true → 只 spawn 一次 write；plan 失败清除占位（不永久卡住）', async () => {
  const planCalls = [];
  const writeCalls = [];
  let planOutput = JSON.stringify(PLAN);
  const spawnFn = (cmd, args) => {
    if (args[1] === 'plan') {
      planCalls.push(args);
      return fakeChild({ stdout: planOutput });
    }
    writeCalls.push(args);
    return fakeChild({ hang: true, pid: 4242 });
  };
  const runs = new Map();
  const base = {
    spawnFn,
    syncRuns: runs,
    mkdirSync: () => {},
    openLog: () => ({ fd: 0, close() {} }),
    readLog: () => '',
    isAlive: () => true,
    planTimeoutMs: 200,
  };
  const options = baseOptions(memoryRegistry(), base);
  const body = { repo: 'demo', mode: 'write', confirm: true };

  const [a, b] = await Promise.all([
    callPost(SYNC_RUN_ROUTE_PATH, body, options),
    callPost(SYNC_RUN_ROUTE_PATH, body, options),
  ]);
  const payloads = [a.json(), b.json()];
  assert.equal(payloads.filter((p) => p.started === true).length, 1, '恰好一个请求真正开跑');
  assert.equal(payloads.filter((p) => p.alreadyRunning === true).length, 1, '另一个看到占位 → alreadyRunning');
  assert.equal(writeCalls.length, 1, '只 spawn 一次 write（旧实现会起两个并互截日志）');
  assert.equal(planCalls.length, 1, '占位早于 plan：第二个请求不再跑 plan');
  assert.equal(runs.get(LORE_DIR)?.pid, 4242, '跑起来后表里是真运行条目');

  // plan 失败 → 502，且占位必须清除（否则该仓被永久卡在「有人跑」，再点也不会启动写手）。
  const failedRuns = new Map();
  planOutput = 'not json at all';
  const failed = await callPost(SYNC_RUN_ROUTE_PATH, body, {
    ...options,
    syncRuns: failedRuns,
  });
  assert.equal(failed.statusCode, 502);
  assert.match(failed.json().error, /先跑 plan 失败/);
  assert.equal(failedRuns.size, 0, 'plan 失败必须清除占位');
  const statusAfterFail = await callStatus({ ...options, syncRuns: failedRuns });
  assert.equal(statusAfterFail.json().running, false, '占位清除后 status 不得再报 running');
});

// #6 多字节字符跨 chunk：以前逐块 String(chunk) 会在 chunk 边界把 UTF-8 字符劈成 U+FFFD。
test('runProcess：多字节字符被 chunk 边界劈开 → 仍按 UTF-8 正确解码（JSON 可解析）', async () => {
  const text = JSON.stringify({ worklist: [{ page: 'lib/中文模块.js', reason: '源码已变更' }] });
  const bytes = Buffer.from(text, 'utf8');
  const firstMultiByte = bytes.findIndex((byte) => byte >= 0x80);
  assert.ok(firstMultiByte > 0, '夹具里必须有多字节字符');
  const cut = firstMultiByte + 1;          // 正好切在一个 3 字节汉字的中间
  const child = new EventEmitter();
  child.pid = 5555;
  child.killed = false;
  child.kill = () => { child.killed = true; };
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  setImmediate(() => {
    child.stdout.emit('data', bytes.subarray(0, cut));
    child.stdout.emit('data', bytes.subarray(cut));
    child.emit('exit', 0, null);
    child.emit('close', 0, null);
  });

  const result = await runProcess({ command: process.execPath, args: [], spawnFn: () => child });
  assert.equal(result.ok, true);
  assert.doesNotMatch(result.stdout, /\uFFFD/, '不得出现替换字符（跨 chunk 乱码）');
  assert.deepEqual(JSON.parse(result.stdout), JSON.parse(text), '分块后仍可 JSON 解析');
});

test('runProcess：exit 之后才到达的数据仍会被采样（等到 close 才收口）', async () => {
  const child = new EventEmitter();
  child.pid = 5556;
  child.killed = false;
  child.kill = () => { child.killed = true; };
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  setImmediate(() => {
    child.emit('exit', 0, null);
    // 模拟 Node：'exit' 先到，管道里的尾段输出与 'close' 后到。
    setImmediate(() => {
      child.stdout.emit('data', 'late-stdout');
      child.stderr.emit('data', 'late-stderr');
      child.emit('close', 0, null);
    });
  });
  const result = await runProcess({ command: process.execPath, args: [], spawnFn: () => child, timeoutMs: 1000 });
  assert.equal(result.ok, true);
  assert.equal(result.stdout, 'late-stdout', 'exit 后到达的 stdout 必须进入采样');
  assert.equal(result.stderr, 'late-stderr', 'exit 后到达的 stderr 必须进入采样');
});

// #7 截断必须可见：输出被我们砍掉时，错误文案要明说是「超过上限被截断」，不是「引擎输出不是 JSON」。
test('sync/plan：stdout 超过上限被截断 → 错误文案明说「输出超过上限被截断」', async () => {
  const bloated = 'x'.repeat(MAX_CHILD_OUTPUT_BYTES + 4096);
  const spawnFn = () => fakeChild({ stdout: bloated });
  const options = baseOptions(memoryRegistry(), { spawnFn, planCache: new Map() });
  const res = await callPlan(options);
  assert.equal(res.statusCode, 502);
  assert.match(res.json().error, /超过上限被截断/, '必须报出是我们截断了输出');
  assert.match(res.json().error, /256 KiB|KiB/, '顺带给出上限量级');
});

// #8 日志 fd 不泄漏：spawn 同步抛错时，插件自己 openSync 的那一个 fd 必须先关掉。
test('sync/run write：write 的 spawn 同步抛错 → 先关日志 fd 再回报结构化错误（占位同时清除）', async () => {
  const closed = [];
  const spawnFn = (cmd, args) => {
    if (args[1] === 'plan') return fakeChild({ stdout: JSON.stringify(PLAN) });
    throw new Error('spawn EMFILE');
  };
  const runs = new Map();
  const options = baseOptions(memoryRegistry(), {
    spawnFn,
    syncRuns: runs,
    mkdirSync: () => {},
    openLog: () => ({ fd: 7, close() { closed.push(7); } }),
    readLog: () => '',
    isAlive: () => true,
    planTimeoutMs: 200,
  });
  const res = await callPost(SYNC_RUN_ROUTE_PATH, { repo: 'demo', mode: 'write', confirm: true }, options);
  assert.equal(res.statusCode, 200, '运行期失败不用 5xx');
  assert.equal(res.json().ok, false);
  assert.match(res.json().error, /spawn EMFILE/);
  assert.equal(closed.length, 1, '日志 fd 必须被关掉（否则每次失败泄漏一个 fd）');
  assert.equal(runs.size, 0, '失败后占位必须清除');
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
