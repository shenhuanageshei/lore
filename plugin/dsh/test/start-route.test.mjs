// plugin/dsh/test/start-route.test.mjs —— POST /dsh-lore/start（计划 §7.25 / t-63）的宿主侧用例。
//
// 零网络、零真进程：spawn / 端口探测 / 进程存活 / 注册表读取全部注入假实现。
// 覆盖六条验收（计划 §7.25 验收 1）+ 路由面：
//   ① 未运行 → 恰好 spawn 一次，参数含 serve.js / start / --lore / 该仓 loreDir；
//   ② 并发两次 → 单飞，仍只 spawn 一次；
//   ③ 已在跑（条目 + 存活 pid + 端口可连）→ 零 spawn；
//   ④ 仓名不在 repos.json → 400 且零 spawn（白名单，不猜路径）；
//   ⑤ 超时 → 200 + 人话 error（不抛、不用 5xx、绝不 kill）；
//   ⑥ 引擎根来自插件自身位置（= plugin/dsh 之外三级的 lib/serve.js），绝不来自入参。
// 另附：pid 活着但端口不可连 → 视为未运行（必须 spawn）；非 POST → 405；非本路径 → 404；
// 请求闸（t-63 确认评审 ②）：content-type 必须是 application/json、Origin 必须是宿主自身源——
// 不满足 400 **零 spawn**（判定在读请求体 / 读注册表之前），拿不到 Origin / host 头时只做 content-type。
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createServer } from 'node:http';
import { existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ENGINE_ROOT, REPOS_ROUTE_PATH, START_ROUTE_PATH, START_TIMEOUT_MS, findRepoByName, findRepoByLoreDir,
  handleStartRoute, headerValue, isJsonContentType, isSameOriginRequest, resolveRequestedRepo,
  serveScriptPath, startRequestGuardError,
} from '../lib/panel-route.mjs';

const TEST_DIR = dirname(fileURLToPath(import.meta.url));
// 本测试文件在 plugin/dsh/test/ —— 往上三级是 lore 引擎仓库根，lib/serve.js 在那里。
const EXPECTED_SCRIPT = resolve(TEST_DIR, '..', '..', '..', 'lib', 'serve.js');
const LORE_DIR = join(process.cwd(), 'fake-repo', '.lore');
const REPO = { name: 'demo', loreDir: LORE_DIR };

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

// 假注册表：两份文件都在内存里；servers 可被"服务起来了"的假 spawn 改写。
function registry({ repos = [REPO], servers = [] } = {}) {
  const state = { servers: servers.slice() };
  const readFile = (path) => {
    if (path === 'repos.json') return JSON.stringify(repos);
    if (path === 'servers.json') return JSON.stringify(state.servers);
    throw Object.assign(new Error('ENOENT: ' + path), { code: 'ENOENT' });
  };
  return { readFile, state };
}

// 假 spawn：记录每一次调用；onSpawn 可以模拟「服务起来了」（改写假注册表）。
function spawnRecorder(onSpawn) {
  const calls = [];
  const spawnFn = (cmd, args, options) => {
    const child = { pid: 4000 + calls.length, unrefCalled: false, unref() { child.unrefCalled = true; } };
    calls.push({ cmd, args, options, child });
    if (onSpawn) onSpawn(calls[calls.length - 1]);
    return child;
  };
  return { calls, spawnFn };
}

// 请求闸（t-63 确认评审 ②🔵）之后 POST 必须带 content-type: application/json——默认 req 带上，
// 各用例只在自己的主题上覆盖（Origin / host 同理）。
const JSON_REQUEST_HEADERS = { 'content-type': 'application/json' };

async function callStart(options, body = JSON.stringify({ repo: 'demo' }), req = { headers: JSON_REQUEST_HEADERS }) {
  const res = fakeRes();
  await handleStartRoute(
    Object.assign({ method: 'POST', url: START_ROUTE_PATH }, req),
    res,
    Object.assign({ readBody: async () => body }, options),
  );
  return res;
}

const baseOptions = (reg, spawnFn, extra = {}) => Object.assign({
  reposPath: 'repos.json',
  serversPath: 'servers.json',
  readFile: reg.readFile,
  isAlive: () => true,
  probe: async () => true,
  spawnFn,
  timeoutMs: 200,
  pollMs: 5,
  flights: new Map(),
}, extra);

test('未运行 → 恰好 spawn 一次：参数含 serve.js / start / --lore / 该仓 loreDir', async () => {
  const reg = registry();
  const { calls, spawnFn } = spawnRecorder(() => {
    // 真 serve.js 会自己把该仓写进 servers.json 并把端口起起来；这里模拟那一步。
    reg.state.servers = [{ loreDir: LORE_DIR, pid: 4001, port: 7122, started: 's' }];
  });

  const res = await callStart(baseOptions(reg, spawnFn));

  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.json(), {
    running: true,
    port: 7122,
    url: 'http://127.0.0.1:7122/site/',
  });
  assert.equal(calls.length, 1, '恰好一次 spawn');
  assert.equal(calls[0].cmd, process.execPath);
  assert.equal(calls[0].args.length, 4);
  assert.match(calls[0].args[0], /serve\.js$/, '第一个参数是引擎的 lib/serve.js');
  assert.deepEqual(calls[0].args.slice(1), ['start', '--lore', LORE_DIR], 'start --lore <该仓 loreDir>');
  assert.deepEqual(calls[0].options, { detached: true, stdio: 'ignore', windowsHide: true });
  assert.equal(calls[0].child.unrefCalled, true, '必须 unref（不让宿主请求等子进程）');
});

test('并发两次 → 单飞：仍只 spawn 一次，两次都拿到同一结果', async () => {
  const reg = registry();
  const { calls, spawnFn } = spawnRecorder(() => {
    reg.state.servers = [{ loreDir: LORE_DIR, pid: 4001, port: 7122 }];
  });
  const options = baseOptions(reg, spawnFn);

  const [first, second] = await Promise.all([callStart(options), callStart(options)]);

  assert.equal(calls.length, 1, '两个并发请求必须合并成一次 spawn');
  assert.equal(first.statusCode, 200);
  assert.equal(second.statusCode, 200);
  assert.deepEqual(first.json(), second.json());
  assert.equal(first.json().running, true);
});

test('已在跑（条目 + 存活 pid + 端口可连）→ 零 spawn', async () => {
  const reg = registry({ servers: [{ loreDir: LORE_DIR, pid: 4321, port: 7122 }] });
  const { calls, spawnFn } = spawnRecorder();

  const res = await callStart(baseOptions(reg, spawnFn));

  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.json(), { running: true, port: 7122, url: 'http://127.0.0.1:7122/site/' });
  assert.equal(calls.length, 0, '已在跑不得再 spawn');
});

test('pid 活着但端口不可连 → 视为未运行，仍 spawn 一次（光有 pid 不能当 wiki 能用）', async () => {
  const reg = registry({ servers: [{ loreDir: LORE_DIR, pid: 4321, port: 7122 }] });
  const { calls, spawnFn } = spawnRecorder(() => {
    reg.state.servers = [{ loreDir: LORE_DIR, pid: 4322, port: 7333 }];
  });

  const res = await callStart(baseOptions(reg, spawnFn, { probe: async () => false }));

  assert.equal(res.statusCode, 200);
  assert.equal(calls.length, 1, '端口不通就必须重新拉起');
  // probe 永远 false → 有界等待超时，返回人话 error（不是 5xx）。
  assert.equal(res.json().running, false);
  assert.match(res.json().error, /启动超时/);
});

// 单飞键必须用**解析后的注册表条目**：同一仓可能以「仓名」或「loreDir 兜底显示名」两种写法并发打进来，
// 按请求字符串分键会各起一个 serve.js（计划 §7.25「同一仓并发合并」就破了）。
test('同一仓的两种写法并发 → 单飞仍只 spawn 一次（键 = 解析后的仓）', async () => {
  const reg = registry();
  const { calls, spawnFn } = spawnRecorder(() => {
    reg.state.servers = [{ loreDir: LORE_DIR, pid: 4001, port: 7122 }];
  });
  const options = baseOptions(reg, spawnFn);

  const [byName, byLoreDir] = await Promise.all([
    callStart(options, JSON.stringify({ repo: 'demo' })),
    callStart(options, JSON.stringify({ repo: LORE_DIR, loreDir: LORE_DIR })),
  ]);

  assert.equal(calls.length, 1, '两种写法解析到同一条登记 → 必须合并成一次 spawn');
  assert.equal(byName.statusCode, 200);
  assert.equal(byLoreDir.statusCode, 200);
  assert.deepEqual(byName.json(), byLoreDir.json());
  assert.equal(byName.json().running, true);
});

test('仓名不在注册表 → 400「未登记的仓」且零 spawn', async () => {
  const reg = registry();
  const { calls, spawnFn } = spawnRecorder();

  const res = await callStart(baseOptions(reg, spawnFn), JSON.stringify({ repo: 'nope' }));

  assert.equal(res.statusCode, 400);
  assert.match(res.json().error, /未登记的仓/);
  assert.equal(calls.length, 0, '白名单：不在注册表的仓零 spawn');
});

// 失败不误归因：repos.json 存在但读不懂时，说「未登记的仓（去 init）」会把用户指去修错地方。
// GET /dsh-lore/repos 早已把「缺文件」与「文件坏」分开（REGISTRY_UNREADABLE_NOTES），这里同口径。
test('repos 注册表坏（存在但解析失败）→ 400 点名注册表，且零 spawn（不说成未登记）', async () => {
  const { calls, spawnFn } = spawnRecorder();
  const options = baseOptions(registry(), spawnFn);
  options.readFile = (path) => {
    if (path === 'repos.json') return '{bad json';
    if (path === 'servers.json') return '[]';
    throw Object.assign(new Error('ENOENT: ' + path), { code: 'ENOENT' });
  };

  const res = await callStart(options);

  assert.equal(res.statusCode, 400);
  assert.match(res.json().error, /注册表读不到/);
  assert.doesNotMatch(res.json().error, /未登记的仓/, '不把坏注册表说成「仓没登记」');
  assert.equal(calls.length, 0);
});

test('仓名必须精确命中：大小写 / 多余空格 / 路径形态都不算', async () => {
  const reg = registry();
  const { calls, spawnFn } = spawnRecorder();
  for (const bad of ['Demo', 'demo ', LORE_DIR, '../demo', '']) {
    const res = await callStart(baseOptions(reg, spawnFn), JSON.stringify({ repo: bad }));
    assert.equal(res.statusCode, 400, JSON.stringify(bad) + ' 不该被接受');
    assert.match(res.json().error, /未登记|缺少 repo/);
  }
  assert.equal(calls.length, 0, '任何非精确命中都零 spawn');
});

// t-63（🔵）：缺 name 的仓（repos.json 里只有 loreDir）在 /dsh-lore/repos 里由服务端用 loreDir 兜底成
// 显示名，客户端因此把 loreDir 当仓名发。旧实现只按名字精确匹配 → 这类仓**必然 400**。现在：
// 名字匹配不到时按 resolve(loreDir) 二次匹配（仍只认注册表内条目）。
test('缺 name 的仓也能启动：name 匹配不到 → 按 resolve(loreDir) 二次匹配（含 .. 绕路写法）', async () => {
  const nameless = { loreDir: LORE_DIR };
  const reg = registry({ repos: [nameless] });
  const { calls, spawnFn } = spawnRecorder(() => {
    reg.state.servers = [{ loreDir: LORE_DIR, pid: 4001, port: 7122 }];
  });

  const res = await callStart(
    baseOptions(reg, spawnFn),
    JSON.stringify({ repo: LORE_DIR, loreDir: LORE_DIR + '/nested/..' }),
  );

  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.json(), { running: true, port: 7122, url: 'http://127.0.0.1:7122/site/' });
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].args.slice(1), ['start', '--lore', LORE_DIR],
    'spawn 的 --lore 取**注册表条目**的 loreDir，不取请求里的绕路写法');
});

test('loreDir 只在注册表内匹配：未登记的 loreDir → 400 且零 spawn（白名单不变）', async () => {
  const elsewhere = join(process.cwd(), 'not-registered', '.lore');
  const reg = registry({ repos: [{ name: 'demo', loreDir: LORE_DIR }] });
  const { calls, spawnFn } = spawnRecorder();

  const res = await callStart(
    baseOptions(reg, spawnFn),
    JSON.stringify({ repo: elsewhere, loreDir: elsewhere }),
  );

  assert.equal(res.statusCode, 400);
  assert.match(res.json().error, /未登记的仓/);
  assert.equal(calls.length, 0, '不在注册表的 loreDir 绝不能被 spawn');
});

test('name 优先于 loreDir：名字命中时即使 loreDir 指向另一条登记记录，也按名字那一条启动', async () => {
  const otherLore = join(process.cwd(), 'other-repo', '.lore');
  const reg = registry({ repos: [{ name: 'demo', loreDir: LORE_DIR }, { loreDir: otherLore }] });
  const { calls, spawnFn } = spawnRecorder(() => {
    reg.state.servers = [{ loreDir: LORE_DIR, pid: 4001, port: 7122 }];
  });

  const res = await callStart(
    baseOptions(reg, spawnFn),
    JSON.stringify({ repo: 'demo', loreDir: otherLore }),
  );

  assert.equal(res.statusCode, 200);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].args.slice(1), ['start', '--lore', LORE_DIR],
    '匹配顺序写死：先按仓名，命中即用该条目（不因 loreDir 改选另一条）');
});

test('超时 → 200 + 人话 error，不抛、不用 5xx、绝不 kill', async () => {
  const reg = registry();
  const { calls, spawnFn } = spawnRecorder(); // 服务永远不起来

  const killCalls = [];
  const originalKill = process.kill;
  process.kill = (...args) => { killCalls.push(args); return true; };
  try {
    const res = await callStart(baseOptions(reg, spawnFn, { timeoutMs: 40, pollMs: 5 }));
    assert.equal(res.statusCode, 200, '超时不用 5xx（面板据 error 文本显示）');
    const body = res.json();
    assert.equal(body.running, false);
    assert.match(body.error, /启动超时/);
    assert.match(body.error, new RegExp('serve\\.js start --lore'), '错误文本给出可执行的手动命令');
    // t-63：stdio:'ignore' 拿不到 stderr——文案不许假称有它，也不许带 stderrTail 字段（旧死代码已删）。
    assert.match(body.error, /请手动跑/);
    assert.match(body.error, /看输出/);
    assert.doesNotMatch(body.error, /stderr|看 \.lore\/\.state 日志/);
    assert.equal('stderrTail' in body, false, '响应不得再带 stderrTail（死代码已删）');
    assert.equal(calls.length, 1);
    assert.equal(killCalls.length, 0, '绝不 kill 任何进程');
    assert.deepEqual(reg.state.servers, [], '失败不改注册表');
  } finally {
    process.kill = originalKill;
  }
});

// 起子进程失败（serve.js 缺失 / 不可执行 / EMFILE）是**异步 'error' 事件**，不是 spawn 的返回值。
// 不挂监听器时 Node 把它当未捕获异常抛到进程上——宿主直接崩，而本端点契约是「不抛错、不 500」。
// 这里用真的 EventEmitter 当假子进程：没有监听器时 emit('error') 会抛（测试进程崩），挂了就安静收场。
test('子进程起不来（异步 spawn error）→ 不把宿主带崩：仍在有界等待后 200 + 人话超时错误', async () => {
  const reg = registry();
  const calls = [];
  const spawnFn = (cmd, args, options) => {
    const child = new EventEmitter();
    child.unref = () => {};
    calls.push({ cmd, args, options, child });
    // serve.js 不存在 → node 以 'error' 事件报错（异步，晚于 spawn 返回）
    setTimeout(() => child.emit('error', Object.assign(new Error('spawn ENOENT'), { code: 'ENOENT' })), 0);
    return child;
  };

  const res = await callStart(baseOptions(reg, spawnFn, { timeoutMs: 40, pollMs: 5 }));

  assert.equal(res.statusCode, 200, '端点仍然 200（不 5xx、不把宿主带崩）');
  assert.equal(res.json().running, false);
  assert.match(res.json().error, /启动超时/, '子进程没起来 → 照常走既有的人话超时错误');
  assert.equal(calls.length, 1);
});

// t-64 / S3：spawn 之前先检查 <引擎根>/lib/serve.js 是否存在；不存在立即返回人话错误（200 + error），
// 不等待超时、不 spawn、不写注册表。
test('t-64：serve.js 缺失 → spawn 前预检立即返回人话错误（200，零 spawn，不等待）', async () => {
  const reg = registry();
  let spawnCalls = 0;
  const missingRoot = join(tmpdir(), 'lore-missing-engine-' + process.pid + '-' + Date.now());
  const startedAt = Date.now();
  const res = await callStart(baseOptions(reg, () => {
    spawnCalls += 1;
    throw new Error('serve.js 缺失时绝不该 spawn');
  }, { engineRoot: missingRoot, timeoutMs: 5000, pollMs: 50 }));
  const elapsed = Date.now() - startedAt;

  assert.equal(res.statusCode, 200);
  const body = res.json();
  assert.equal(body.running, false);
  assert.match(body.error, /serve\.js/, '人话错误点名缺失的引擎脚本');
  assert.match(body.error, /不存在/, '说清是哪类失败');
  assert.ok(body.error.includes(missingRoot.replace(/\\/g, '/')) || body.error.includes(missingRoot),
    '错误文本带出具体查找路径：' + body.error);
  assert.equal(spawnCalls, 0, '预检失败零 spawn');
  assert.ok(elapsed < 1000, '立即返回，不等有界超时（实际 ' + elapsed + 'ms）');
  assert.deepEqual(reg.state.servers, [], '预检失败不改注册表');
});

test('引擎根来自插件自身位置：spawn 的脚本 = plugin/dsh 之外三级的 lib/serve.js', async () => {
  assert.equal(ENGINE_ROOT, resolve(TEST_DIR, '..', '..', '..'), '引擎根从 import.meta.url 推');
  assert.equal(serveScriptPath(), EXPECTED_SCRIPT);
  assert.doesNotMatch(EXPECTED_SCRIPT.replace(/\\/g, '/'), /plugin\/dsh\//, '脚本路径不得落在插件包内');
  assert.equal(existsSync(EXPECTED_SCRIPT), true, '推出的路径必须真的存在（不是拍脑袋拼的）');

  const reg = registry();
  const { calls, spawnFn } = spawnRecorder(() => {
    reg.state.servers = [{ loreDir: LORE_DIR, pid: 4001, port: 7122 }];
  });
  await callStart(baseOptions(reg, spawnFn));
  assert.equal(calls.length, 1);
  assert.equal(calls[0].args[0], EXPECTED_SCRIPT, 'spawn 的脚本路径 = 从插件位置推出的 serve.js');
});

test('入参不能指定脚本路径：repo 只接受仓名，多余字段被忽略（引擎根不来自入参）', async () => {
  const reg = registry();
  const { calls, spawnFn } = spawnRecorder(() => {
    reg.state.servers = [{ loreDir: LORE_DIR, pid: 4001, port: 7122 }];
  });

  const res = await callStart(
    baseOptions(reg, spawnFn),
    JSON.stringify({ repo: 'demo', engineRoot: '/tmp/evil', script: '/tmp/evil.js', loreDir: '/tmp/evil/.lore' }),
  );

  assert.equal(res.statusCode, 200);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].args[0], EXPECTED_SCRIPT, '脚本路径只来自插件位置');
  assert.deepEqual(calls[0].args.slice(1), ['start', '--lore', LORE_DIR], 'loreDir 只来自注册表');
});

test('非 POST → 405（allow: POST）；非本路径 → 404；都不读注册表', async () => {
  for (const method of ['GET', 'PUT', 'DELETE', 'PATCH', 'HEAD']) {
    const res = fakeRes();
    await handleStartRoute(
      { method, url: START_ROUTE_PATH },
      res,
      { readFile: () => { throw new Error('不该读注册表'); }, readBody: async () => '' },
    );
    assert.equal(res.statusCode, 405, method + ' 必须 405');
    assert.equal(res.headers.allow, 'POST');
    assert.deepEqual(res.json(), { error: 'method not allowed', allow: 'POST' });
  }

  const wrongPath = fakeRes();
  await handleStartRoute({ method: 'POST', url: '/dsh-lore/repos' }, wrongPath, {
    readFile: () => { throw new Error('不该读注册表'); },
    readBody: async () => '',
  });
  assert.equal(wrongPath.statusCode, 404);
  assert.deepEqual(wrongPath.json(), { error: 'not found' });
});

test('请求体坏 / 缺 repo → 400 且零 spawn', async () => {
  const reg = registry();
  const { calls, spawnFn } = spawnRecorder();

  const badJson = await callStart(baseOptions(reg, spawnFn), '{not json');
  assert.equal(badJson.statusCode, 400);
  assert.match(badJson.json().error, /不是合法 JSON/);

  const missing = await callStart(baseOptions(reg, spawnFn), JSON.stringify({}));
  assert.equal(missing.statusCode, 400);
  assert.match(missing.json().error, /缺少 repo/);

  const notString = await callStart(baseOptions(reg, spawnFn), JSON.stringify({ repo: 42 }));
  assert.equal(notString.statusCode, 400);

  assert.equal(calls.length, 0, '请求体不合法时零 spawn');
});

// ——— 请求闸（t-63 确认评审 ②🔵）：本端点会 spawn 子进程，只该由宿主页面自己点 ———

// 断言 1：content-type 不是 application/json → 400 **零 spawn**。判定必须在**读请求体、读注册表之前**
// （所以这里注入「一碰就炸」的 readBody / readFile：只要闸被挪到它们后面，本用例立刻红）。
test('content-type 不是 application/json → 400 且零 spawn（判定在读取请求体 / 注册表之前）', async () => {
  const reg = registry();
  const { calls, spawnFn } = spawnRecorder();
  const options = baseOptions(reg, spawnFn);
  options.readBody = async () => { throw new Error('请求闸没过就不该读请求体') };
  options.readFile = () => { throw new Error('请求闸没过就不该读注册表') };

  for (const headers of [
    {},                                          // 完全没带
    { 'content-type': 'text/plain' },            // 浏览器「简单请求」的典型样子
    { 'content-type': 'application/x-www-form-urlencoded' },
    { 'content-type': 'application/jsonp' },     // 前缀与 application/json 相同但不是 JSON
    { 'content-type': '' },
  ]) {
    const res = fakeRes();
    await handleStartRoute({ method: 'POST', url: START_ROUTE_PATH, headers }, res, options);
    assert.equal(res.statusCode, 400, 'headers=' + JSON.stringify(headers) + ' 必须 400');
    assert.match(res.json().error, /content-type/, '错误文案要说清是哪一道闸没过');
  }

  assert.equal(calls.length, 0, 'content-type 不对时零 spawn');
});

// 断言 2：正确 content-type（含 charset 参数）+ 同源 Origin → 正常流程（照常 spawn 一次）。
test('正确的 content-type（含 charset 参数）+ 同源 Origin → 正常流程', async () => {
  const reg = registry();
  const { calls, spawnFn } = spawnRecorder(() => {
    reg.state.servers = [{ loreDir: LORE_DIR, pid: 4001, port: 7122 }];
  });

  const res = await callStart(baseOptions(reg, spawnFn), JSON.stringify({ repo: 'demo' }), {
    headers: {
      'content-type': 'application/json; charset=utf-8',
      host: '127.0.0.1:57221',
      origin: 'http://127.0.0.1:57221',
    },
  });

  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.json(), { running: true, port: 7122, url: 'http://127.0.0.1:7122/site/' });
  assert.equal(calls.length, 1, '请求闸放行后照常 spawn 一次');
});

// 断言 3：Origin 不是宿主自身源（别的源 / 别的端口 / 'null' / file:）→ 400 零 spawn；
// 拿不到就不校验（没有 Origin 头 / 没有 host 头）→ 只做 content-type，放行（不误杀非浏览器调用方）。
test('Origin 不是宿主自身源 → 400 零 spawn；缺 Origin / 缺 host 头按「只做 content-type」降级', async () => {
  const ownHost = '127.0.0.1:57221';
  const startBody = JSON.stringify({ repo: 'demo' });

  for (const origin of ['http://evil.local:8080', 'http://127.0.0.1:7123', 'null', 'file:///c:/x.html', 'not a url']) {
    const reg = registry();
    const { calls, spawnFn } = spawnRecorder();
    const res = await callStart(baseOptions(reg, spawnFn), startBody, {
      headers: { 'content-type': 'application/json', host: ownHost, origin },
    });
    assert.equal(res.statusCode, 400, 'origin=' + origin + ' 必须 400');
    assert.match(res.json().error, /Origin/);
    assert.equal(calls.length, 0, 'origin=' + origin + ' 不得 spawn');
  }

  // 没有 Origin 头（curl / 宿主内部调用 / 代理剥头）→ 只做 content-type，正常启动
  const noOriginReg = registry();
  const noOrigin = spawnRecorder(() => {
    noOriginReg.state.servers = [{ loreDir: LORE_DIR, pid: 4001, port: 7122 }];
  });
  const noOriginRes = await callStart(baseOptions(noOriginReg, noOrigin.spawnFn), startBody, {
    headers: { 'content-type': 'application/json', host: ownHost },
  });
  assert.equal(noOriginRes.statusCode, 200, '没有 Origin 头不校验（拿不到就不校验）');
  assert.equal(noOrigin.calls.length, 1);

  // 有 Origin 但拿不到 host 头（自身权威不可知）→ 同样降级放行
  const noHostReg = registry();
  const noHost = spawnRecorder(() => {
    noHostReg.state.servers = [{ loreDir: LORE_DIR, pid: 4001, port: 7122 }];
  });
  const noHostRes = await callStart(baseOptions(noHostReg, noHost.spawnFn), startBody, {
    headers: { 'content-type': 'application/json', origin: 'http://127.0.0.1:57221' },
  });
  assert.equal(noHostRes.statusCode, 200, '拿不到 host 头时只做 content-type');
  assert.equal(noHost.calls.length, 1);
});

// 纯函数层：判定口径直接钉住（路由用例只验证接线，不验证每一条边）。
test('请求闸纯函数：media type 相等 / Origin 权威相等 / 拿不到就降级', () => {
  assert.equal(isJsonContentType('application/json'), true);
  assert.equal(isJsonContentType('Application/JSON; charset=UTF-8'), true);
  assert.equal(isJsonContentType('application/json;charset=utf-8'), true);
  for (const bad of ['text/plain', 'application/jsonp', 'application/ld+json', '', ' ', null, undefined, 42]) {
    assert.equal(isJsonContentType(bad), false, 'raw=' + String(bad) + ' 不算 JSON content-type');
  }

  const req = (headers) => ({ headers });
  assert.equal(headerValue(req({ 'Content-Type': 'application/json' }), 'content-type'), 'application/json',
    '头名大小写不敏感');
  assert.equal(headerValue(req({ 'content-type': ['a', 'b'] }), 'content-type'), 'a', '数组值取第一个');
  assert.equal(headerValue({}, 'content-type'), null);
  assert.equal(headerValue(null, 'content-type'), null);

  assert.equal(isSameOriginRequest(req({ origin: 'http://127.0.0.1:57221', host: '127.0.0.1:57221' })), true);
  assert.equal(isSameOriginRequest(req({ origin: 'https://127.0.0.1:57221', host: '127.0.0.1:57221' })), true,
    '只比权威不比协议（本端点绑 127.0.0.1）');
  assert.equal(isSameOriginRequest(req({ origin: 'http://127.0.0.1:57221', host: 'localhost:57221' })), false);
  assert.equal(isSameOriginRequest(req({ origin: 'http://evil.local', host: '127.0.0.1:57221' })), false);
  assert.equal(isSameOriginRequest(req({ origin: 'null', host: '127.0.0.1:57221' })), false);
  assert.equal(isSameOriginRequest(req({ origin: 'not a url', host: '127.0.0.1:57221' })), false);
  assert.equal(isSameOriginRequest(req({ host: '127.0.0.1:57221' })), true, '没有 Origin → 只做 content-type');
  assert.equal(isSameOriginRequest(req({ origin: 'http://evil.local' })), true, '拿不到 host 头 → 降级');
  assert.equal(isSameOriginRequest({}), true, '两个头都没有 → 不校验');

  assert.match(startRequestGuardError(req({})), /content-type/);
  assert.equal(startRequestGuardError(req({ 'content-type': 'application/json; charset=utf-8' })), null);
  assert.match(
    startRequestGuardError(req({ 'content-type': 'application/json', origin: 'http://evil.local', host: '127.0.0.1:57221' })),
    /Origin/,
  );
});

// 真 HTTP 往返（本机 127.0.0.1 回环，**不 spawn 任何进程**）：验证生产的 readStartBody 走
// IncomingMessage 真的能读到 JSON 请求体——上面的用例都注入了 readBody，这条补上那段真实链路。
test('真实 HTTP 往返：POST 的 JSON 请求体被正确解析（readStartBody 走 IncomingMessage）', async () => {
  const reg = registry({ servers: [{ loreDir: LORE_DIR, pid: 4321, port: 7122 }] });
  const { calls, spawnFn } = spawnRecorder();
  const server = createServer((req, res) => {
    void handleStartRoute(req, res, {
      reposPath: 'repos.json',
      serversPath: 'servers.json',
      readFile: reg.readFile,
      isAlive: () => true,
      probe: async () => true,
      spawnFn,
      flights: new Map(),
    });
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  const { port } = server.address();
  try {
    const response = await fetch('http://127.0.0.1:' + port + START_ROUTE_PATH, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ repo: 'demo' }),
    });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      running: true,
      port: 7122,
      url: 'http://127.0.0.1:7122/site/',
    });
    assert.equal(calls.length, 0, '已在跑 → 零 spawn');

    const bad = await fetch('http://127.0.0.1:' + port + START_ROUTE_PATH, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ repo: 'nope' }),
    });
    assert.equal(bad.status, 400);
    assert.match((await bad.json()).error, /未登记的仓/);

    const wrongMethod = await fetch('http://127.0.0.1:' + port + START_ROUTE_PATH);
    assert.equal(wrongMethod.status, 405);
    assert.equal(wrongMethod.headers.get('allow'), 'POST');

    // t-63 确认评审 ②🔵：请求闸也在**真 IncomingMessage** 上生效（上面的注入用例只走 fake req）。
    const wrongType = await fetch('http://127.0.0.1:' + port + START_ROUTE_PATH, {
      method: 'POST',
      headers: { 'content-type': 'text/plain' },
      body: JSON.stringify({ repo: 'demo' }),
    });
    assert.equal(wrongType.status, 400);
    assert.match((await wrongType.json()).error, /content-type/);
    assert.equal(calls.length, 0, '请求闸没过 → 零 spawn');

    // 同源 Origin 在真链路上放行（真实 HTTP：Host 头 = 127.0.0.1:<port>，Origin 与之同权威）。
    const sameOrigin = await fetch('http://127.0.0.1:' + port + START_ROUTE_PATH, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        host: '127.0.0.1:' + port,
        origin: 'http://127.0.0.1:' + port,
      },
      body: JSON.stringify({ repo: 'demo' }),
    });
    assert.equal(sameOrigin.status, 200);
  } finally {
    await new Promise((done) => server.close(done));
  }
});

test('findRepoByName 只做精确相等', () => {
  const repos = [{ name: 'demo', loreDir: LORE_DIR }, { name: 'other', loreDir: '/tmp/o/.lore' }];
  assert.equal(findRepoByName(repos, 'demo'), repos[0]);
  assert.equal(findRepoByName(repos, 'demo '), null);
  assert.equal(findRepoByName(repos, 'Demo'), null);
  assert.equal(findRepoByName(repos, ''), null);
  assert.equal(findRepoByName(repos, null), null);
  assert.equal(findRepoByName(null, 'demo'), null);
  assert.equal(
    findRepoByName([{ name: 'broken' }, { name: 'blank', loreDir: '   ' }], 'broken'),
    null,
    '缺 loreDir 的坏条目不算命中（否则会 spawn 一个 --lore undefined）',
  );
  assert.equal(findRepoByName([{ name: 'blank', loreDir: '   ' }], 'blank'), null);
});

// t-63：缺 name 条目的兜底匹配（纯函数层单测，与上面的路由用例互补）。
test('findRepoByLoreDir 按 resolve 相等匹配；resolveRequestedRepo 先 name 后 loreDir', () => {
  const otherLore = join(process.cwd(), 'demo2', '.lore');
  const repos = [{ loreDir: LORE_DIR }, { name: 'demo', loreDir: otherLore }];

  assert.equal(findRepoByLoreDir(repos, LORE_DIR), repos[0]);
  assert.equal(findRepoByLoreDir(repos, LORE_DIR + '/nested/..'), repos[0], '绕路写法 resolve 归一后相等');
  assert.equal(findRepoByLoreDir(repos, join(process.cwd(), 'nope', '.lore')), null);
  assert.equal(findRepoByLoreDir(repos, ''), null);
  assert.equal(findRepoByLoreDir(repos, null), null);
  assert.equal(findRepoByLoreDir(null, LORE_DIR), null);
  assert.equal(findRepoByLoreDir([{ loreDir: '   ' }], '   '), null, '空白 loreDir 的坏条目不算命中');

  assert.equal(resolveRequestedRepo(repos, 'demo', LORE_DIR), repos[1], '名字命中优先于 loreDir');
  assert.equal(resolveRequestedRepo(repos, 'demo', ''), repos[1], '没带 loreDir 时名字照常命中');
  assert.equal(resolveRequestedRepo(repos, LORE_DIR, LORE_DIR), repos[0], '名字匹配不到 → 按 loreDir 兜底');
  assert.equal(resolveRequestedRepo([{ name: 'demo', loreDir: LORE_DIR }], 'demo', otherLore)?.loreDir, LORE_DIR,
    '名字命中时忽略不匹配的 loreDir（名字优先）');
});

test('resolveRequestedRepo：名字与 loreDir 都不命中时明确返回 null（不猜）', () => {
  const repos = [{ name: 'demo', loreDir: LORE_DIR }];
  assert.equal(resolveRequestedRepo(repos, 'nope', ''), null);
  assert.equal(resolveRequestedRepo(repos, '', join(process.cwd(), 'nope', '.lore')), null,
    '空仓名 + 不匹配的 loreDir 都不算命中（路由层更早一步就挡 400 缺 repo）');
  assert.equal(resolveRequestedRepo([], 'demo', LORE_DIR), null);
});

// t-64 / S3：跨 bundle 不能 import，所以从两个文件各读一次源文本，锁端点字面量与启动等待秒数相等。
test('t-64 / t-89：端点字面量与 START_TIMEOUT_MS 在 panel-route.mjs 与 client.js 两边一致', () => {
  const serverSrc = readFileSync(new URL('../lib/panel-route.mjs', import.meta.url), 'utf8');
  const clientSrc = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8');
  const serverRepos = /export const REPOS_ROUTE_PATH = '([^']+)'/.exec(serverSrc)?.[1];
  const serverStart = /export const START_ROUTE_PATH = '([^']+)'/.exec(serverSrc)?.[1];
  const clientRepos = /var REPOS_ENDPOINT = '([^']+)'/.exec(clientSrc)?.[1];
  const clientStart = /var START_ENDPOINT = '([^']+)'/.exec(clientSrc)?.[1];
  assert.equal(serverRepos, REPOS_ROUTE_PATH);
  assert.equal(serverStart, START_ROUTE_PATH);
  assert.equal(clientRepos, serverRepos, 'client.js 的 REPOS_ENDPOINT 必须等于 REPOS_ROUTE_PATH');
  assert.equal(clientStart, serverStart, 'client.js 的 START_ENDPOINT 必须等于 START_ROUTE_PATH');

  const serverTimeout = Number(/export const START_TIMEOUT_MS = (\d+)/.exec(serverSrc)?.[1]);
  const clientServerTimeout = Number(/var SERVER_START_TIMEOUT_MS = (\d+)/.exec(clientSrc)?.[1]);
  assert.equal(serverTimeout, START_TIMEOUT_MS);
  assert.equal(clientServerTimeout, serverTimeout,
    'client.js 的 SERVER_START_TIMEOUT_MS 必须与 panel-route.mjs 的 START_TIMEOUT_MS 相等');
  assert.ok(serverTimeout >= 30000, '服务端启动等待必须 ≥30 秒（t-89）');

  const marginMatch = /var START_REQUEST_TIMEOUT_MS = SERVER_START_TIMEOUT_MS \+ (\d+)/.exec(clientSrc);
  assert.ok(marginMatch, '客户端启动请求超时应写成 SERVER_START_TIMEOUT_MS + 余量');
  const clientRequestTimeout = clientServerTimeout + Number(marginMatch[1]);
  assert.ok(clientRequestTimeout > serverTimeout, '客户端自身超时必须大于服务端等待');
  assert.match(clientSrc, /waitText\(SERVER_START_TIMEOUT_MS\)/, '等待说明文案由同一常量派生');
  assert.doesNotMatch(clientSrc, /服务端自己的等待是 10 秒/, '旧 10 秒文案不得残留');
});
