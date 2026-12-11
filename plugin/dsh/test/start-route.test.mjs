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
// 另附：pid 活着但端口不可连 → 视为未运行（必须 spawn）；非 POST → 405；非本路径 → 404。
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ENGINE_ROOT, START_ROUTE_PATH, findRepoByName, findRepoByLoreDir, handleStartRoute, resolveRequestedRepo,
  serveScriptPath,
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

async function callStart(options, body = JSON.stringify({ repo: 'demo' }), req = {}) {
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

test('仓名不在注册表 → 400「未登记的仓」且零 spawn', async () => {
  const reg = registry();
  const { calls, spawnFn } = spawnRecorder();

  const res = await callStart(baseOptions(reg, spawnFn), JSON.stringify({ repo: 'nope' }));

  assert.equal(res.statusCode, 400);
  assert.match(res.json().error, /未登记的仓/);
  assert.equal(calls.length, 0, '白名单：不在注册表的仓零 spawn');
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
