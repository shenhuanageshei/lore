// plugin/dsh/test/panel-route.test.mjs —— S1 看板端点（计划 §7.21）的纯函数 + 路由 + 装配用例。
//
// 零网络：fake req/res + 注入 readFile（不读真实 ~/.lore，不监听端口）。
// 覆盖：
//   · buildReposView：关联命中 / running 判活 / 未运行 url=null / 注册表空 / 坏输入不抛；
//   · handleReposRoute：GET 200 / POST 405 / 文件缺失按空表无 note / 坏注册表 200+逐注册表 note /
//     非本路径 404；
//   · apply：inject 含 webServer、注册六条看板路由（repos / start / selfcheck / sync / write / llm\/models）、
//     服务缺失只 warn 不阻断、重复 apply 幂等；
//   · 面板自动启动（计划 §7.25 / t-63）：未运行 → 自动 POST、启动中 disabled、失败可重试、
//     请求体带 loreDir、**启动请求自身超时**（t-63 确认评审 ①：挂住 → 失败态 + 可点「重试」）、
//     **仓库列表请求自身超时**（同类缺陷：否则 loading 态永久无逃生口）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import {
  buildReposView, handleReposRoute, normalizePort, REGISTRY_UNREADABLE_NOTES, REPOS_ROUTE_PATH,
  START_ROUTE_PATH, SELFCHECK_ROUTE_PATH, SYNC_ROUTE_PATH, WRITE_ROUTE_PATH, LLM_MODELS_ROUTE_PATH,
  PIPELINE_ROUTE_PATH, PIPELINE_STEP_ROUTE_PATH, PIPELINE_SKIP_ROUTE_PATH,
  PIPELINE_STOP_ROUTE_PATH, PIPELINE_SCHEDULE_ROUTE_PATH,
  // t-90（计划 §7.44）：sync plan 的 --out 临时文件解析
  handleSyncRoute, MAX_CHILD_OUTPUT_BYTES, SYNC_PLAN_ROUTE_PATH,
  // t-73 / §7.33 #10：路径单一真源（与引擎既有导出逐字相同）
  defaultReposPath as panelReposPath, defaultServersPath as panelServersPath,
} from '../lib/panel-route.mjs';
import { defaultReposPath as engineReposPath } from '../../../lib/repos.js';
import { registryPath as engineRegistryPath } from '../../../lib/registry.js';
import { apply } from '../lib/index.mjs';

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

// 注入式 readFile：files 里没有的路径 → ENOENT；值是 Error 时直接抛（模拟 EACCES 等）。
function readFileFrom(files) {
  return (path) => {
    if (!Object.prototype.hasOwnProperty.call(files, path)) {
      throw Object.assign(new Error('ENOENT: ' + path), { code: 'ENOENT' });
    }
    const value = files[path];
    if (value instanceof Error) throw value;
    return value;
  };
}

function routeWith({ files = {}, isAlive = () => true, reposPath = 'repos.json', serversPath = 'servers.json' } = {}) {
  const res = fakeRes();
  handleReposRoute(
    { method: 'GET', url: REPOS_ROUTE_PATH },
    res,
    { reposPath, serversPath, isAlive, readFile: readFileFrom(files) },
  );
  return res;
}

const REPO_LORE = join(process.cwd(), 'demo-repo', '.lore');
// 同一个目录的「绕路」写法（**手工拼接**，别让 join 提前归一）：resolve 后必须与 REPO_LORE 相等。
const REPO_LORE_DETOUR = REPO_LORE + '/nested/..';

// 计划 §7.33 #10：注册表路径只该有**一份**实现（lib/repos.js / lib/registry.js）。
// 面板原来各写第三份 join(home, '.lore', '*.json')——两份迟早分叉；本用例锁「同源」。
test('路径单一真源：defaultReposPath / defaultServersPath 必须是 lib 导出的**同一个函数对象**', () => {
  // 断言函数身份而不是「拼出来的字符串相等」：第三份实现（自己写 join(home, '.lore', '...')）
  // 拼出来的字符串当然也一样，但它是另一个函数——本用例因此能真正变红。
  assert.equal(panelReposPath, engineReposPath, 'repos.json 路径必须原样再导出 lib/repos.js 的实现');
  assert.equal(panelServersPath, engineRegistryPath, 'servers.json 路径必须原样再导出 lib/registry.js 的实现');
  const home = join(process.cwd(), 'fake-home');
  assert.equal(panelReposPath(home), engineReposPath(home));
  assert.equal(panelServersPath(home), engineRegistryPath(home));
});

test('buildReposView：按 resolve(loreDir) 关联命中，running 时 url 指向该端口', () => {
  const view = buildReposView({
    repos: [{ name: 'demo', loreDir: REPO_LORE }],
    servers: [{ loreDir: REPO_LORE_DETOUR, pid: 4321, port: 7122, started: 's' }],
    isAlive: (pid) => pid === 4321,
  });
  assert.deepEqual(view, [{
    name: 'demo',
    loreDir: REPO_LORE,
    running: true,
    port: 7122,
    url: 'http://127.0.0.1:7122/site/',
  }]);
});

test('buildReposView：running = isAlive(pid) && port>0（死 pid / 非法端口都不算在跑）', () => {
  const repos = [{ name: 'demo', loreDir: REPO_LORE }];

  const dead = buildReposView({
    repos,
    servers: [{ loreDir: REPO_LORE, pid: 4321, port: 7122 }],
    isAlive: () => false,
  });
  assert.equal(dead[0].running, false);
  assert.equal(dead[0].url, null, '未运行必须 url=null');
  assert.equal(dead[0].port, 7122, '端口是注册表里的读数，如实带回');

  for (const port of [0, -1, 'abc', null]) {
    const bad = buildReposView({
      repos,
      servers: [{ loreDir: REPO_LORE, pid: 4321, port }],
      isAlive: () => true,
    });
    assert.equal(bad[0].running, false, 'port=' + String(port) + ' 不算在跑');
    assert.equal(bad[0].url, null);
    assert.equal(bad[0].port, null);
  }
});

test('buildReposView：端口接受数字字符串（Number 归一后校验正安全整数）；小数/布尔/空串仍非法', () => {
  const repos = [{ name: 'demo', loreDir: REPO_LORE }];

  const stringPort = buildReposView({
    repos,
    servers: [{ loreDir: REPO_LORE, pid: 4321, port: '7122' }],
    isAlive: () => true,
  });
  assert.deepEqual(stringPort[0], {
    name: 'demo',
    loreDir: REPO_LORE,
    running: true,
    port: 7122,
    url: 'http://127.0.0.1:7122/site/',
  }, '数字字符串按 Number 归一后照收（口径写死：JSON 数字与数字字符串都接受）');

  for (const port of ['7122.5', 7122.5, '7122abc', true, '', '   ']) {
    const bad = buildReposView({
      repos,
      servers: [{ loreDir: REPO_LORE, pid: 4321, port }],
      isAlive: () => true,
    });
    assert.equal(bad[0].running, false, 'port=' + JSON.stringify(port) + ' 不算在跑');
    assert.equal(bad[0].url, null);
    assert.equal(bad[0].port, null);
  }
});

// t-63：端口校验的**单一判定点**在 normalizePort 里（注释与实现一致：小数 → NaN，不再由调用方兜）。
// 直接断言它，避免「删掉函数内的 isSafeInteger、只留调用方的兜底」这种改法蒙混过关。
test('normalizePort：JSON 数字与数字字符串收；小数 / 越界 / 布尔 / 空串 / 非数字串一律 NaN', () => {
  assert.equal(normalizePort(7122), 7122);
  assert.equal(normalizePort('7122'), 7122);
  assert.equal(normalizePort(' 7122 '), 7122, '首尾空白由 Number 归一接受');
  assert.equal(normalizePort(0), 0, '0 是安全整数，本函数不判正负（可用性由调用方判 port > 0）');
  assert.equal(normalizePort(-5), -5);

  for (const raw of [1.5, '7122.5', '7122abc', true, false, null, undefined, '', '   ', {}, [],
    Number.MAX_SAFE_INTEGER + 1, 1e999]) {
    assert.equal(Number.isNaN(normalizePort(raw)), true, 'raw=' + String(raw) + ' 必须归一成 NaN');
  }
});

test('buildReposView：未登记的 server 不输出；未关联到 server 的仓 running:false / port:null', () => {
  const other = join(process.cwd(), 'other-repo', '.lore');
  const view = buildReposView({
    repos: [{ name: 'demo', loreDir: REPO_LORE }, { name: 'other', loreDir: other }],
    servers: [{ loreDir: REPO_LORE, pid: 1, port: 7001 }],
    isAlive: () => true,
  });
  assert.deepEqual(view.map((r) => [r.name, r.running, r.port, r.url]), [
    ['demo', true, 7001, 'http://127.0.0.1:7001/site/'],
    ['other', false, null, null],
  ]);
  assert.equal(view.length, 2, 'servers 里多出来的仓不凭空变成仓');
});

test('buildReposView：同一 loreDir 的多条 server 条目取第一条（确定性）', () => {
  const view = buildReposView({
    repos: [{ name: 'demo', loreDir: REPO_LORE }],
    servers: [
      { loreDir: REPO_LORE, pid: 1, port: 7001 },
      { loreDir: REPO_LORE, pid: 2, port: 7002 },
    ],
    isAlive: () => true,
  });
  assert.equal(view[0].pid, undefined, '输出形状不带 pid（计划 §7.21 的五个字段）');
  assert.equal(view[0].port, 7001);
  assert.equal(view[0].url, 'http://127.0.0.1:7001/site/');
});

test('buildReposView：注册表空 / 读不到（null/非数组）/ 坏条目 → 空数组或跳过，不抛', () => {
  assert.deepEqual(buildReposView({ repos: [], servers: [] }), []);
  assert.deepEqual(buildReposView({ repos: null, servers: null }), []);
  assert.deepEqual(buildReposView({ repos: 'bad', servers: { nope: 1 } }), []);
  assert.deepEqual(buildReposView(), [], '无参也不抛');
  assert.deepEqual(
    buildReposView({ repos: [null, { name: 'x' }, { name: 'ok', loreDir: REPO_LORE }], servers: [] }),
    [{ name: 'ok', loreDir: REPO_LORE, running: false, port: null, url: null }],
    '缺 loreDir 的坏条目跳过；name 缺省时回退 loreDir 文本（不编造）',
  );
  assert.deepEqual(
    buildReposView({ repos: [{ loreDir: REPO_LORE }], servers: [] })[0].name,
    REPO_LORE,
  );
});

test('handleReposRoute：GET 200 + 合并视图（query string 不影响路径）', () => {
  const res = fakeRes();
  handleReposRoute(
    { method: 'GET', url: REPOS_ROUTE_PATH + '?cache=0' },
    res,
    {
      reposPath: 'repos.json',
      serversPath: 'servers.json',
      isAlive: () => true,
      readFile: readFileFrom({
        'repos.json': JSON.stringify([{ name: 'demo', loreDir: REPO_LORE }]),
        'servers.json': JSON.stringify([{ loreDir: REPO_LORE, pid: 99, port: 7001, started: 's' }]),
      }),
    },
  );
  assert.equal(res.statusCode, 200);
  assert.equal(res.headers['content-type'], 'application/json; charset=utf-8');
  assert.equal(res.headers['cache-control'], 'no-store');
  const body = res.json();
  assert.deepEqual(body, {
    repos: [{ name: 'demo', loreDir: REPO_LORE, running: true, port: 7001, url: 'http://127.0.0.1:7001/site/' }],
  });
  assert.equal('note' in body, false, '两个注册表都读到时不该有 note');
});

test('handleReposRoute：非 GET → 405（不读注册表）', () => {
  for (const method of ['POST', 'PUT', 'DELETE', 'PATCH', 'HEAD']) {
    const res = fakeRes();
    handleReposRoute(
      { method, url: REPOS_ROUTE_PATH },
      res,
      { readFile: () => { throw new Error('不该读注册表'); } },
    );
    assert.equal(res.statusCode, 405, method + ' 必须 405');
    assert.equal(res.headers.allow, 'GET');
    assert.deepEqual(res.json(), { error: 'method not allowed', allow: 'GET' });
  }
});

// 文件不存在（ENOENT）= 常规首启：从未起过服务时 ~/.lore/servers.json 本来就没有，按空表、**不加 note**。
test('handleReposRoute：注册表不存在（ENOENT）→ 200 + 空表，不加 note（常规首启不是故障）', () => {
  const both = routeWith({ files: {} });
  assert.equal(both.statusCode, 200);
  assert.deepEqual(both.json(), { repos: [] });
  assert.equal('note' in both.json(), false, '缺文件不得报故障');

  const serversMissing = routeWith({
    files: { 'repos.json': JSON.stringify([{ name: 'demo', loreDir: REPO_LORE }]) },
  });
  assert.equal(serversMissing.statusCode, 200);
  assert.deepEqual(serversMissing.json(), {
    repos: [{ name: 'demo', loreDir: REPO_LORE, running: false, port: null, url: null }],
  }, 'servers.json 不存在时仍列出已登记仓，且不加 note');

  const reposMissing = routeWith({
    files: { 'servers.json': JSON.stringify([{ loreDir: REPO_LORE, pid: 7, port: 7007 }]) },
  });
  assert.deepEqual(reposMissing.json(), { repos: [] }, 'repos.json 不存在按空表处理、不加 note');
});

test('handleReposRoute：注册表存在但坏（解析失败/非数组/其它 IO）→ 200 + 逐注册表点名 note', () => {
  for (const files of [
    { 'repos.json': '{bad json', 'servers.json': '\u0000' }, // 都坏：两段都点名
    { 'repos.json': new Error('EACCES'), 'servers.json': new Error('EISDIR') }, // 其它 IO
  ]) {
    const res = routeWith({ files });
    assert.equal(res.statusCode, 200, '坏注册表不许 500 白屏');
    assert.deepEqual(res.json(), {
      repos: [],
      note: [REGISTRY_UNREADABLE_NOTES.repos, REGISTRY_UNREADABLE_NOTES.servers].join('；'),
    });
  }

  const nonArray = routeWith({
    files: { 'repos.json': JSON.stringify({ nope: 1 }), 'servers.json': JSON.stringify([]) },
  });
  assert.deepEqual(nonArray.json(), {
    repos: [],
    note: REGISTRY_UNREADABLE_NOTES.repos,
  }, 'repos 顶层不是数组也算坏，只点名它');

  const single = routeWith({
    files: {
      'repos.json': JSON.stringify([{ name: 'demo', loreDir: REPO_LORE }]),
      'servers.json': '{bad json',
    },
  });
  assert.equal(single.statusCode, 200);
  assert.deepEqual(single.json(), {
    repos: [{ name: 'demo', loreDir: REPO_LORE, running: false, port: null, url: null }],
    note: REGISTRY_UNREADABLE_NOTES.servers,
  }, '只点名坏掉的那一个注册表');
});

test('handleReposRoute：非本路径 → 404', () => {
  const res = fakeRes();
  handleReposRoute({ method: 'GET', url: '/dsh-lore/repos/extra' }, res, {});
  assert.equal(res.statusCode, 404);
  assert.deepEqual(res.json(), { error: 'not found' });
});

// 真机回归（2026-12-12）：`export { registryPath as defaultServersPath }` 只建立**导出面**、
// **不产生本地绑定**，于是本文件内部那几处 `defaultServersPath(...)` 调用在运行时抛 ReferenceError；
// 单测全都注入 reposPath/serversPath，所以一直是绿的。真机表现：GET /dsh-lore/repos 返回
// `{"repos":[],"note":"看板端点异常：defaultServersPath is not defined"}`（面板仓列表变空）。
//
// 这条用例故意**不注入** reposPath/serversPath：把 homedir 的来源（Windows 的 USERPROFILE / POSIX 的
// HOME）指到临时目录，构造真实的 ~/.lore/repos.json + servers.json，然后走真实默认路径调用路由。
// 修复前它会红在「repos 里没有那条仓」+「note 含 is not defined」。
test('handleReposRoute：真实默认路径（不注入 reposPath/serversPath）不抛错、不丢仓、note 不含 is not defined', async () => {
  const home = mkdtempSync(join(tmpdir(), 'lore-panel-home-'));
  const previous = { USERPROFILE: process.env.USERPROFILE, HOME: process.env.HOME };
  try {
    // Windows 的 homedir() 取 USERPROFILE；POSIX 取 HOME。两个都指到临时目录，用例才与平台无关。
    process.env.USERPROFILE = home;
    process.env.HOME = home;
    // 前提单独立锁：homedir 没跟着环境变量走的话，本用例会在**真实 home**上跑（读不到夹具、断言失去意义）。
    assert.equal(resolve(homedir()), resolve(home), '前提：homedir 必须跟着 USERPROFILE/HOME 走');

    const loreDir = join(home, 'temp-registry-repo', '.lore');
    mkdirSync(loreDir, { recursive: true });
    mkdirSync(join(home, '.lore'), { recursive: true });
    writeFileSync(
      join(home, '.lore', 'repos.json'),
      JSON.stringify([{ name: 'temp-registry-repo', loreDir }]) + '\n',
    );
    writeFileSync(
      join(home, '.lore', 'servers.json'),
      JSON.stringify([{ loreDir, pid: 4321, port: 7122, started: 's' }]) + '\n',
    );

    const res = fakeRes();
    // 只注入 isAlive（判活是纯函数边界，不是路径）——**路径一律不注入**，走的就是缺省值。
    await assert.doesNotReject(
      handleReposRoute({ method: 'GET', url: REPOS_ROUTE_PATH }, res, { isAlive: (pid) => pid === 4321 }),
      '真实默认路径下 repos 路由不得抛错（ReferenceError 会被 catch 吞成空列表 + note）',
    );

    assert.equal(res.statusCode, 200);
    const body = res.json();
    assert.deepEqual(body.repos, [{
      name: 'temp-registry-repo',
      loreDir,
      running: true,
      port: 7122,
      url: 'http://127.0.0.1:7122/site/',
    }], '真实默认路径必须读到临时 home 里的注册表（re-export 缺本地绑定会让它整段丢掉）');
    assert.doesNotMatch(String(body.note ?? ''), /is not defined/, 'note 不得出现 ReferenceError 原文');
    assert.equal('note' in body, false, '两个注册表都读到时不该有 note（降级提示会被这条掩盖）');
  } finally {
    process.env.USERPROFILE = previous.USERPROFILE;
    process.env.HOME = previous.HOME;
    rmSync(home, { recursive: true, force: true });
  }
});

// —— 装配面：apply 注册一次路由，且服务缺失不阻断八个工具 ——

function fakeApplyCtx({ routeThrows = false } = {}) {
  const tools = [];
  const routes = [];
  const state = { disposed: 0, toolsDisposed: 0, effects: 0 };
  return {
    tools,
    routes,
    state,
    ctx: {
      tools: {
        register(tool) {
          tools.push(tool);
          return () => {
            const at = tools.indexOf(tool);
            if (at !== -1) tools.splice(at, 1);
            state.toolsDisposed += 1;
          };
        },
      },
      webServer: {
        register(options) {
          if (routeThrows === true) throw new Error('route boom');
          routes.push(options);
          return () => { state.disposed += 1; };
        },
      },
      effect(fn) { state.effects += 1; return fn(); },
    },
  };
}

function captureWarn(fn) {
  const original = console.warn;
  const lines = [];
  console.warn = (...args) => { lines.push(args.map(String).join(' ')); };
  try { fn(); } finally { console.warn = original; }
  return lines;
}

test('apply：注册八个工具 + 十一条看板路由（repos / start / selfcheck / sync / write / llm/models + 流水线五端点）', () => {
  const { ctx, tools, routes } = fakeApplyCtx();
  const warns = captureWarn(() => apply(ctx));
  assert.deepEqual(warns, []);
  assert.equal(tools.length, 8);
  assert.equal(routes.length, 11, '既有六端点 + 流水线五端点都要注册');
  assert.equal(routes[0].kind, 'prefix');
  assert.equal(routes[0].path, REPOS_ROUTE_PATH);
  assert.equal(typeof routes[0].handler, 'function');
  assert.equal(routes[1].kind, 'exact');
  assert.equal(routes[1].path, START_ROUTE_PATH);
  assert.equal(typeof routes[1].handler, 'function');
  assert.equal(routes[2].kind, 'prefix');
  assert.equal(routes[2].path, SELFCHECK_ROUTE_PATH);
  assert.equal(typeof routes[2].handler, 'function');
  assert.equal(routes[3].kind, 'prefix');
  assert.equal(routes[3].path, SYNC_ROUTE_PATH);
  assert.equal(typeof routes[3].handler, 'function');
  // 写手桥（计划 §7.36 / t-76）：精确路由，端点内部自己兜底失败（永不 5xx）。
  assert.equal(routes[4].kind, 'exact');
  assert.equal(routes[4].path, WRITE_ROUTE_PATH);
  assert.equal(typeof routes[4].handler, 'function');
  // 宿主模型清单（计划 §7.37-4 / t-77）：精确路由；宿主无 llm 也照挂（端点自己回 no-llm）。
  assert.equal(routes[5].kind, 'exact');
  assert.equal(routes[5].path, LLM_MODELS_ROUTE_PATH);
  assert.equal(typeof routes[5].handler, 'function');
  const pipelinePaths = [
    PIPELINE_ROUTE_PATH, PIPELINE_STEP_ROUTE_PATH, PIPELINE_SKIP_ROUTE_PATH,
    PIPELINE_STOP_ROUTE_PATH, PIPELINE_SCHEDULE_ROUTE_PATH,
  ];
  for (let i = 0; i < pipelinePaths.length; i++) {
    assert.equal(routes[6 + i].kind, 'exact');
    assert.equal(routes[6 + i].path, pipelinePaths[i]);
    assert.equal(typeof routes[6 + i].handler, 'function');
  }
});

test('apply：webServer 缺失 → 恰一行 warn，八个工具照常注册', () => {
  const tools = [];
  const ctx = { tools: { register(tool) { tools.push(tool); } } };
  const warns = captureWarn(() => apply(ctx));
  assert.equal(warns.length, 1);
  assert.match(warns[0], /webServer/);
  assert.equal(tools.length, 8, '服务缺失不得阻断八个工具');
});

test('apply：webServer.register 抛错 → 每条路由一行 warn，工具照常', () => {
  const { ctx, tools } = fakeApplyCtx({ routeThrows: true });
  const warns = captureWarn(() => apply(ctx));
  assert.equal(warns.length, 11, '十一条路由各一条 warn（任一条注册失败不许吞掉）');
  for (const line of warns) assert.match(line, /注册失败/);
  assert.equal(tools.length, 8);
});

test('apply：重复 apply 同一个 ctx → 不重复注册（工具 8 / 路由 4 / effect 1）', () => {
  const { ctx, tools, routes, state } = fakeApplyCtx();
  const first = captureWarn(() => apply(ctx));
  assert.deepEqual(first, []);
  const dispose = apply(ctx);
  assert.equal(typeof dispose, 'function');
  assert.equal(tools.length, 8, '重复 apply 不得出现十六个工具');
  assert.equal(routes.length, 11, '重复 apply 不得出现二十二条路由');
  assert.equal(state.effects, 1);
});

test('apply：返回的 disposer 释放全部路由各一次（幂等）', () => {
  const { ctx, state } = fakeApplyCtx();
  let dispose = null;
  const warns = captureWarn(() => { dispose = apply(ctx); });
  assert.deepEqual(warns, []);
  assert.equal(typeof dispose, 'function');
  dispose();
  dispose();
  assert.equal(state.disposed, 11, '十一条路由各释放一次；重复调用不再重复释放');
});

// 热重载（t-58 收口）：dispose 必须摘掉 WeakMap 条目，否则同一 ctx 上「释放后重新 apply」会拿到
// 已释放的 disposer 直接返回——工具与路由都不重建（插件看起来还在，实际已死）。
test('apply：释放后同一 ctx 重新 apply → 工具与路由重新注册（未释放时仍幂等）', () => {
  const { ctx, tools, routes, state } = fakeApplyCtx();
  const first = apply(ctx);
  assert.equal(tools.length, 8);
  assert.equal(routes.length, 11);
  // 未释放：重复 apply 仍幂等（既有断言语义不变）
  assert.equal(apply(ctx), first);
  assert.equal(tools.length, 8, '未释放时重复 apply 不得出现十六个工具');
  assert.equal(routes.length, 11, '未释放时重复 apply 不得出现二十二条路由');

  first();
  assert.equal(state.disposed, 11, '释放时十一条路由的 disposer 都被调用');
  assert.equal(state.toolsDisposed, 8, '释放时八个工具的注册 disposer 也都被调用');
  assert.equal(tools.length, 0, '释放后旧工具注册必须清空（DSH 0.4 宿主按名字拒绝重复注册）');

  const second = apply(ctx);
  assert.notEqual(second, first, '释放后必须产生新的 disposer');
  assert.equal(tools.length, 8, '释放后重新 apply 只保留新注册的八个工具（无旧注册残留）');
  assert.equal(routes.length, 22, '释放后重新 apply 必须重新挂载十一条路由');
  assert.equal(state.effects, 2, '两次装配各注册一次清理器');
});

test('apply：DSH 0.4 同名工具拒绝重注册时，dispose 后热重载仍能成功装配', () => {
  const active = new Map();
  const state = { effects: 0 };
  const ctx = {
    tools: {
      register(tool) {
        if (active.has(tool.name)) throw new Error('name collision: ' + tool.name);
        active.set(tool.name, tool);
        return () => { if (active.get(tool.name) === tool) active.delete(tool.name); };
      },
    },
    webServer: { register() { return () => {}; } },
    effect(fn) { state.effects += 1; return fn(); },
  };
  const first = captureWarn(() => apply(ctx));
  assert.deepEqual(first, []);
  assert.equal(active.size, 8);
  const disposeFirst = apply(ctx);
  disposeFirst();
  assert.equal(active.size, 0);
  const warns = captureWarn(() => { apply(ctx); });
  assert.deepEqual(warns, [], '旧注册释放后同名重注册不得冲突');
  assert.equal(active.size, 8);
});

// —— S2 客户端 bundle：wrapper 形状 / 两个槽位 / 内联 SVG 图标 ——

test('client bundle：wrapper 形状照抄本机插件，注册 sidebar.panellist + main', () => {
  const code = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8');

  let loaded = null;
  const fakeWindow = { __ModuleLoader__: { load(def) { loaded = def; } } };
  // 浏览器里由宿主加载器执行；测试里用 Function 模拟同一个全局入口（零构建、零网络）。
  new Function('window', code)(fakeWindow);

  assert.ok(loaded, '必须调用 window.__ModuleLoader__.load');
  assert.equal(loaded.id, '@dsh-external/dsh-lore');
  assert.equal(typeof loaded.factory, 'function');

  const fakeReact = {
    createElement(type, props, ...children) {
      return { type, props: Object.assign({}, props, children.length ? { children } : {}), children };
    },
    useState(value) { return [value, () => {}]; },
    useEffect() {},
    useMemo(fn) { return fn(); },
  };
  const mod = loaded.factory((requested) => {
    assert.equal(requested, 'react', 'bundle 只允许 require("react")（宿主静态模块表）');
    return fakeReact;
  });

  assert.equal(mod.isPlugin, true);
  assert.deepEqual(mod.inject, ['slots', 'connection']);
  assert.equal(typeof mod.apply, 'function');

  const injected = [];
  const registrations = [];
  const ctx = {
    slots: {
      inject(name, register) { injected.push(name); register(); },
      register(slot, component) { registrations.push({ slot, component }); return () => {}; },
    },
  };
  mod.apply(ctx);

  assert.deepEqual(injected, ['sidebar.panellist', 'main']);
  assert.equal(registrations.length, 2);

  const sidebar = registrations[0].slot;
  assert.equal(sidebar.name, 'sidebar.panellist');
  assert.equal(sidebar.id, 'lore');
  assert.equal(sidebar.order, 7);
  assert.equal(sidebar.label(), 'Lore');
  assert.equal(typeof registrations[0].component, 'function');

  const main = registrations[1].slot;
  assert.equal(main.name, 'main');
  assert.equal(main.key, 'lore');

  // 图标是内联 SVG（计划 §7.21：不用 emoji）。
  const icon = registrations[0].component({ size: 16 });
  assert.equal(icon.type, 'svg');
  assert.equal(icon.props.width, 16);
  assert.doesNotMatch(code, /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u, '图标不得是 emoji');
});

// —— S3 面板自动启动（计划 §7.25 / t-63）：用极小的 hook 运行时真渲染一次 LorePanel ——
//
// 目的：验证**客户端接线**（不是文案）：选中仓 running:false → 自动 POST /dsh-lore/start；
// 启动中显示「正在启动 wiki…」且按钮 disabled；成功后 iframe 换成服务端给的 url；
// 失败显示服务端 error + 「重试」；且**不会反复发启动请求**（失败态不自动重试）。

function loadClientBundle(windowExtras) {
  const code = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8');
  let loaded = null;
  // windowExtras 用来注入 localStorage（计划 §7.26-3「记住所选仓」）；缺省时 window 没有它，
  // 面板按「没有记忆」降级——与真机上隐私模式 / 配额满时同一条路径。
  const fakeWindow = Object.assign({ __ModuleLoader__: { load(def) { loaded = def; } } }, windowExtras || {});
  new Function('window', code)(fakeWindow);
  return loaded;
}

// 最小 localStorage 替身：只要 getItem / setItem（面板只用这两个）。
function fakeStorage(initial) {
  const map = new Map(Object.entries(initial || {}));
  return {
    getItem(key) { return map.has(key) ? map.get(key) : null; },
    setItem(key, value) { map.set(key, String(value)); },
    removeItem(key) { map.delete(key); },
  };
}

// 迷你 React：useState / useEffect(deps) / useMemo 足够跑 LorePanel。
// 不做并发/批处理，只按「渲染 → 跑 effect → 若有 setState 再渲染」驱动到稳定。
function hookRuntime() {
  let component = null;
  const states = [];
  const effects = [];
  let cursor = 0;
  let pendingEffects = [];
  let dirty = false;
  let tree = null;

  const React = {
    createElement(type, props, ...children) {
      return { type, props: Object.assign({}, props, children.length ? { children } : {}) };
    },
    useState(initial) {
      const slot = cursor++;
      if (!(slot in states)) states[slot] = typeof initial === 'function' ? initial() : initial;
      const set = (next) => {
        const value = typeof next === 'function' ? next(states[slot]) : next;
        if (value === states[slot]) return;
        states[slot] = value;
        dirty = true;
      };
      return [states[slot], set];
    },
    useMemo(fn) { return fn(); },
    useEffect(fn, deps) {
      const slot = cursor++;
      const previous = effects[slot];
      const changed = !previous
        || !previous.deps
        || !deps
        || previous.deps.length !== deps.length
        || deps.some((dep, index) => !Object.is(dep, previous.deps[index]));
      if (changed) pendingEffects.push({ slot, fn, deps });
    },
  };

  function render() {
    cursor = 0;
    pendingEffects = [];
    tree = component();
    for (const effect of pendingEffects) {
      const previous = effects[effect.slot];
      if (previous && typeof previous.cleanup === 'function') {
        try { previous.cleanup(); } catch { /* 已清理 */ }
      }
      const cleanup = effect.fn();
      effects[effect.slot] = { deps: effect.deps, cleanup };
    }
    const frame = tree;
    return frame;
  }

  // 渲染到稳定（effect 里可能 setState → 再来一轮）。每轮间让挂起的 promise 落地。
  async function settle(rounds = 20) {
    let frame = null;
    for (let n = 0; n < rounds; n++) {
      // 先清脏标记再渲染：effect 里触发的 setState 不会被这一轮抹掉。
      dirty = false;
      frame = render();
      await new Promise((done) => setTimeout(done, 0));
      if (!dirty) return frame;
    }
    throw new Error('面板渲染没有收敛（' + rounds + ' 轮后仍在 setState）');
  }

  function unmount() {
    for (const effect of effects) {
      if (effect && typeof effect.cleanup === 'function') {
        try { effect.cleanup(); } catch { /* 已清理 */ }
      }
    }
  }

  return { React, mount(fn) { component = fn; }, settle, unmount };
}

function nodeTexts(node, out = []) {
  if (node == null) return out;
  if (typeof node === 'string' || typeof node === 'number') { out.push(String(node)); return out; }
  if (Array.isArray(node)) { for (const child of node) nodeTexts(child, out); return out; }
  if (node.props && Array.isArray(node.props.children)) nodeTexts(node.props.children, out);
  return out;
}

function nodesOf(node, type, out = []) {
  if (node == null || typeof node !== 'object') return out;
  if (Array.isArray(node)) { for (const child of node) nodesOf(child, type, out); return out; }
  if (node.type === type) out.push(node);
  if (node.props && Array.isArray(node.props.children)) nodesOf(node.props.children, type, out);
  return out;
}

function allNodesOf(node, out = []) {
  if (node == null || typeof node !== 'object') return out;
  if (Array.isArray(node)) { for (const child of node) allNodesOf(child, out); return out; }
  out.push(node);
  if (node.props && Array.isArray(node.props.children)) allNodesOf(node.props.children, out);
  return out;
}

function nodeWithProp(tree, prop, value) {
  return allNodesOf(tree).find((node) => node.props && node.props[prop] !== undefined
    && (value === undefined || node.props[prop] === value));
}

function primaryButton(tree) {
  return nodesOf(tree, 'button').find((button) => button.props['data-lore-primary'] === '1');
}

// 流水线详情默认收起在顶栏开关后面：测试先等状态就绪，再像用户一样点开抽屉。
function pipelineToggle(tree) {
  return nodeWithProp(tree, 'data-lore-pipeline-toggle', '1');
}

function pipelineReady(tree) {
  const toggle = pipelineToggle(tree);
  return Boolean(toggle) && toggle.props['data-lore-pipeline-ready'] === '1';
}

async function openPipelineDrawer(runtime, tree) {
  const toggle = pipelineToggle(tree);
  assert.ok(toggle, '顶栏必须有流水线详情开关');
  assert.equal(toggle.props.disabled, false, '运行中的仓应能展开流水线详情');
  toggle.props.onClick();
  return runtime.settle();
}

// 假端点：GET /dsh-lore/repos 读 repos.list；POST /dsh-lore/start 交给 onStart 模拟「服务起来了」。
function fakeEndpoints({ list, startPayload, onStart }) {
  const calls = [];
  const fetchFn = async (url, init = {}) => {
    calls.push({ url, init });
    if (url.indexOf('/dsh-lore/pipeline?') === 0) {
      return { ok: true, status: 200, text: async () => JSON.stringify(defaultPipelineStatus()) };
    }
    if (url === '/dsh-lore/repos') {
      return { ok: true, status: 200, json: async () => ({ repos: list }) };
    }
    if (url === '/dsh-lore/start') {
      const body = JSON.parse(init.body);
      if (onStart) onStart(body);
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify(startPayload),
      };
    }
    throw new Error('unexpected url: ' + url);
  };
  return { fetchFn, calls };
}

// 设计 §2.7：默认流水线状态（未起步；测试按需覆盖字段）。
function defaultPipelineStatus(overrides = {}) {
  return Object.assign({
    version: 1,
    stage: 'map',
    nextStep: 'map',
    steps: {},
    stepsEffective: {},
    batch: null,
    worklist: { total: 0, ai: 0, mechanical: 0 },
    remainingAi: 0,
    counters: { day: '2026-12-16', calls: 0 },
    todayCalls: 0,
    offPeak: true,
    nextOffPeakAt: null,
    batchConfig: { pages: 5, maxCalls: 12, consecutiveFailures: 2, dailyCap: 60 },
    writer: 'dsh',
    schedule: { writer: 'dsh', batch: { pages: 5, maxCalls: 12, consecutiveFailures: 2, dailyCap: 60 } },
    dailyCap: 60,
    active: false,
  }, overrides);
}

// 取出 LorePanel：走 bundle 真实的 apply(ctx, config)（槽位注册），不 import 组件内部。
// config 只有超时/轮询这类可注入值（单测传小值，不真等 15 秒）；
// ctxExtras（t-74）往 apply 的 ctx 上补宿主服务——面板用 `ctx.get('uiWorkspace')` 取目录服务。
function mountPanel(runtime, config, windowExtras, ctxExtras) {
  const bundle = loadClientBundle(windowExtras);
  const mod = bundle.factory((name) => {
    assert.equal(name, 'react', 'bundle 只允许 require("react")');
    return runtime.React;
  });
  const registrations = [];
  const ctx = Object.assign({
    slots: {
      inject(name, register) { register(); },
      register(slot, component) { registrations.push({ slot, component }); return () => {}; },
    },
  }, ctxExtras || {});
  mod.apply(ctx, config);
  assert.equal(registrations.length, 2);
  assert.equal(registrations[1].slot.key, 'lore');
  runtime.mount(registrations[1].component);
  return mod;
}

async function withFetch(fetchFn, run) {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = fetchFn;
  try {
    return await run();
  } finally {
    globalThis.fetch = originalFetch;
  }
}

// 等「某个状态出现」的确定性驱动：反复 settle + 小睡，直到谓词为真（默认最多 ~3s）。
// 比「睡一个固定时长再断言」稳——机器忙时只是多等几轮，不会因为某个超时**先于**首次渲染落地而假红。
async function settleUntil(runtime, predicate, { attempts = 60, waitMs = 50 } = {}) {
  let tree = await runtime.settle();
  for (let n = 0; n < attempts; n++) {
    if (predicate(tree)) return tree;
    await new Promise((done) => setTimeout(done, waitMs));
    tree = await runtime.settle();
  }
  return tree;
}

test('面板：未运行的仓 → 自动 POST /dsh-lore/start，成功后 iframe 指向服务端给的 url', async () => {
  const runtime = hookRuntime();
  mountPanel(runtime);
  const repo = { name: 'demo', loreDir: join(process.cwd(), 'demo', '.lore'), running: false, url: null };
  const list = [repo];
  const { fetchFn, calls } = fakeEndpoints({
    list,
    startPayload: { running: true, port: 7122, url: 'http://127.0.0.1:7122/site/' },
    // 模拟服务端启动成功：注册表里出现该仓 → 下一次 GET /dsh-lore/repos 里 running:true。
    onStart() { repo.running = true; repo.url = 'http://127.0.0.1:7122/site/' },
  });

  let tree = null;
  try {
    await withFetch(fetchFn, async () => { tree = await runtime.settle(); });
  } finally {
    runtime.unmount();
  }

  const startCalls = calls.filter((call) => call.url === '/dsh-lore/start');
  assert.equal(startCalls.length, 1, '自动启动必须恰好发一次 POST（不重复点发起两次）');
  assert.equal(startCalls[0].init.method, 'POST');
  // t-63：请求体必须**同时**带 repo 与 loreDir——缺 name 的仓能被启动的前提（服务端据此二次匹配）。
  assert.deepEqual(JSON.parse(startCalls[0].init.body), { repo: 'demo', loreDir: repo.loreDir });
  assert.equal(calls.filter((call) => call.url === '/dsh-lore/repos').length >= 2, true,
    '成功启动后必须重读仓库列表（拿服务端登记的 port/url）');

  const frames = nodesOf(tree, 'iframe');
  assert.equal(frames.length, 1, '成功后应渲染 iframe');
  assert.equal(frames[0].props.src, 'http://127.0.0.1:7122/site/#home', 'iframe src = 服务端返回的 url + #home（默认进主页）');
  const texts = nodeTexts(tree).join('\n');
  assert.doesNotMatch(texts, /正在启动 wiki/, '启动完成后不该还停在启动中');
});

// t-63（🔵）：缺 name 的条目在 /dsh-lore/repos 里由服务端用 loreDir 兜底成显示名，客户端因此会把
// loreDir 当**仓名**发出去；旧实现只发 { repo } → 服务端按名字精确匹配必然 400 → 这类仓永远起不来。
// 现在请求体带 loreDir，服务端可二次匹配。这里锁住客户端那一半（真值 = 请求体两个字段都在）。
test('面板：缺 name 的仓（显示名回退成 loreDir）→ 启动请求仍带 loreDir，且能正常进 iframe', async () => {
  const runtime = hookRuntime();
  mountPanel(runtime);
  const loreDir = join(process.cwd(), 'nameless', '.lore');
  const repo = { name: loreDir, loreDir, running: false, url: null };
  const bodies = [];
  const { fetchFn, calls } = fakeEndpoints({
    list: [repo],
    startPayload: { running: true, port: 7124, url: 'http://127.0.0.1:7124/site/' },
    onStart(body) {
      bodies.push(body);
      repo.running = true;
      repo.url = 'http://127.0.0.1:7124/site/';
    },
  });

  let tree = null;
  try {
    await withFetch(fetchFn, async () => { tree = await runtime.settle(); });
  } finally {
    runtime.unmount();
  }

  assert.equal(calls.filter((call) => call.url === '/dsh-lore/start').length, 1);
  assert.equal(bodies.length, 1);
  assert.deepEqual(bodies[0], { repo: loreDir, loreDir },
    '缺 name 时 repo 是回退后的显示名，loreDir 必须是真路径（服务端二次匹配只认它）');
  const frames = nodesOf(tree, 'iframe');
  assert.equal(frames.length, 1, '二次匹配成功后必须真的进 iframe');
  assert.equal(frames[0].props.src, 'http://127.0.0.1:7124/site/#home');
});

// 计划 §7.26-3：iframe 默认带 #home；「上次选的仓」存 DSH 侧 localStorage（顶层同源，
// 不受 iframe 第三方存储分区影响），下次打开自动选中；记住的仓不可用 → 回落第一个 running。
test('面板：#home 默认进主页；DSH 侧 localStorage 记住所选仓，下次打开仍选中', async () => {
  const repoA = { name: 'a', loreDir: join(process.cwd(), 'a', '.lore'), running: true, url: 'http://127.0.0.1:7101/site/' };
  const repoB = { name: 'b', loreDir: join(process.cwd(), 'b', '.lore'), running: true, url: 'http://127.0.0.1:7102/site/' };
  const storage = fakeStorage();

  // 第一次打开：没有记忆 → 第一个 running 的仓 a，且 iframe 带 #home。
  const first = hookRuntime();
  let tree = null;
  try {
    mountPanel(first, undefined, { localStorage: storage });
    const { fetchFn } = fakeEndpoints({ list: [repoA, repoB] });
    await withFetch(fetchFn, async () => { tree = await first.settle(); });
  } finally { first.unmount(); }
  assert.equal(nodesOf(tree, 'iframe')[0].props.src, 'http://127.0.0.1:7101/site/#home', '默认进主页');
  assert.equal(nodesOf(tree, 'select')[0].props.value, repoA.loreDir, '没有记忆时选第一个 running 的仓');

  // 用户切到 b：写 DSH 侧 localStorage；切换仓后仍然 #home。
  const second = hookRuntime();
  try {
    mountPanel(second, undefined, { localStorage: storage });
    const { fetchFn } = fakeEndpoints({ list: [repoA, repoB] });
    await withFetch(fetchFn, async () => {
      tree = await second.settle();
      nodesOf(tree, 'select')[0].props.onChange({ target: { value: repoB.loreDir } });
      tree = await second.settle();
    });
  } finally { second.unmount(); }
  assert.equal(storage.getItem('dsh-lore-panel-repo'), repoB.loreDir, '选择存 DSH 侧 localStorage');
  assert.equal(nodesOf(tree, 'iframe')[0].props.src, 'http://127.0.0.1:7102/site/#home', '切换仓后仍 #home');

  // 再次打开（模拟宿主重启）：不重新选，仍自动选中 b。
  const third = hookRuntime();
  try {
    mountPanel(third, undefined, { localStorage: storage });
    const { fetchFn } = fakeEndpoints({ list: [repoA, repoB] });
    await withFetch(fetchFn, async () => { tree = await third.settle(); });
  } finally { third.unmount(); }
  assert.equal(nodesOf(tree, 'select')[0].props.value, repoB.loreDir, '下次打开自动选中上次的仓');
  assert.equal(nodesOf(tree, 'iframe')[0].props.src, 'http://127.0.0.1:7102/site/#home');

  // 记住的仓已不在列表里 → 回落第一个 running（绝不停在一个不存在的选项上）。
  const fourth = hookRuntime();
  try {
    mountPanel(fourth, undefined, { localStorage: storage });
    const { fetchFn } = fakeEndpoints({ list: [repoA] });
    await withFetch(fetchFn, async () => { tree = await fourth.settle(); });
  } finally { fourth.unmount(); }
  assert.equal(nodesOf(tree, 'select')[0].props.value, repoA.loreDir, '记住的仓不可用 → 回落第一个 running');
});

test('面板：启动中显示「正在启动 wiki…」且按钮 disabled', async () => {
  const runtime = hookRuntime();
  mountPanel(runtime);
  const repo = { name: 'demo', loreDir: join(process.cwd(), 'demo', '.lore'), running: false, url: null };
  // 启动请求永远悬挂：面板停在「启动中」态。
  let release = null;
  const hung = new Promise((resolve) => { release = resolve; });
  const { fetchFn } = fakeEndpoints({ list: [repo], startPayload: { running: true, port: 7122, url: 'x' } });
  const hungFetch = async (url, init = {}) => {
    if (url === '/dsh-lore/start') { await hung; }
    return fetchFn(url, init);
  };

  let tree = null;
  try {
    await withFetch(hungFetch, async () => { tree = await runtime.settle(); });
    const texts = nodeTexts(tree).join('\n');
    assert.match(texts, /正在启动 wiki/, '启动中必须显示「正在启动 wiki…」');
    const buttons = nodesOf(tree, 'button');
    assert.equal(buttons.length >= 2, true);
    for (const button of buttons) {
      assert.equal(button.props.disabled, true, '启动中按钮必须 disabled（禁止重复点击）');
    }
  } finally {
    release();
    await new Promise((done) => setTimeout(done, 0));
    runtime.unmount();
  }
});

test('面板：启动失败 → 显示服务端 error 文本 + 可点的「重试」，且不再自动重发请求', async () => {
  const runtime = hookRuntime();
  mountPanel(runtime);
  const repo = { name: 'demo', loreDir: join(process.cwd(), 'demo', '.lore'), running: false, url: null };
  const timeoutError = '启动超时：10 秒内没有等到 wiki 服务就绪（测试注入）';
  const { fetchFn, calls } = fakeEndpoints({
    list: [repo],
    startPayload: { running: false, error: timeoutError },
  });

  let tree = null;
  try {
    await withFetch(fetchFn, async () => { tree = await runtime.settle(); });
    const texts = nodeTexts(tree).join('\n');
    assert.match(texts, /启动超时/, '必须把服务端的 error 文本显示出来');
    const retry = nodesOf(tree, 'button').filter((button) => nodeTexts(button).join('') === '重试');
    assert.equal(retry.length >= 1, true, '失败态必须有「重试」按钮');
    assert.equal(retry[0].props.disabled, undefined, '「重试」必须可点（不是 disabled）');

    const before = calls.filter((call) => call.url === '/dsh-lore/start').length;
    assert.equal(before, 1, '失败后不得自动重发启动请求（要用户点「重试」）');
    // 再多渲染几轮（模拟无关 re-render）也不该重发。
    tree = await runtime.settle();
    const after = calls.filter((call) => call.url === '/dsh-lore/start').length;
    assert.equal(after, before, '无关渲染不得触发新的启动请求');
    assert.match(nodeTexts(tree).join('\n'), /启动超时/);
  } finally {
    runtime.unmount();
  }
});

// t-63 确认评审 ①🔵：面板给 POST /dsh-lore/start 的 fetch **自带超时**（默认 45s，略大于服务端 30s；t-89 抬高
// 等待）。没有它时，宿主迟迟不回应会让面板永久停在「正在启动 wiki…」+ 按钮 disabled——没有逃生口。
// 单测把超时注入成 30ms（不真等 15 秒）：到点必须按失败态显示人话 + 放开「重试」，且挂住的请求被
// AbortController abort 收尾。
test('面板：启动请求悬挂 → 自身超时判失败态（人话原因 + 可点「重试」），不再永久 disabled', async () => {
  const runtime = hookRuntime();
  // 200ms 而不是 30ms：给「挂载 + 首次渲染」留足余量，避免机器忙时超时**先于**首次渲染落地，
  // 让「超时之前仍显示启动中」这条断言假红（真值仍是「注入的小值远小于 15s 缺省」）。
  mountPanel(runtime, { startRequestTimeoutMs: 200 });
  const repo = { name: 'demo', loreDir: join(process.cwd(), 'demo', '.lore'), running: false, url: null };
  const starts = [];
  const hung = new Promise(() => {}); // 宿主路由卡住：请求永远不 settle
  const fetchFn = async (url, init = {}) => {
    if (url === '/dsh-lore/repos') {
      return { ok: true, status: 200, json: async () => ({ repos: [repo] }) };
    }
    if (url === '/dsh-lore/start') {
      starts.push(init);
      await hung;
    }
    throw new Error('unexpected url: ' + url);
  };

  let tree = null;
  try {
    await withFetch(fetchFn, async () => { tree = await runtime.settle(); });
    assert.equal(starts.length, 1, '自动启动恰好发一次');
    assert.match(nodeTexts(tree).join('\n'), /正在启动 wiki/, '超时之前仍显示启动中');
    assert.ok(starts[0].signal, '请求必须挂 AbortController 的 signal（超时要能真的收尾）');
    assert.equal(starts[0].signal.aborted, false);

    // 注入的 200ms 到点 → 面板按失败态收场（有界轮询，不靠「睡固定时长」）。
    tree = await settleUntil(runtime, (frame) => /启动请求超时/.test(nodeTexts(frame).join('\n')));

    const texts = nodeTexts(tree).join('\n');
    assert.match(texts, /启动请求超时/, '到点必须给出人话失败原因');
    assert.doesNotMatch(texts, /正在启动 wiki/, '不能永久停在「正在启动 wiki…」');
    const retry = nodesOf(tree, 'button').filter((button) => nodeTexts(button).join('') === '重试');
    assert.equal(retry.length >= 1, true, '失败态必须有「重试」');
    assert.equal(retry[0].props.disabled, undefined, '超时后「重试」必须可点');
    assert.equal(starts[0].signal.aborted, true, '挂住的请求要被 abort 收尾');
    assert.equal(starts.length, 1, '超时是失败态，不得自动重发启动请求');
  } finally {
    runtime.unmount();
  }
});

// 仓库列表请求属于同一类缺陷：GET /dsh-lore/repos 挂住时，loading 态把「刷新状态」禁用、正文只有
// 「正在读取仓库列表…」——没有逃生口。列表请求自身超时后必须落进既有 error 分支（带可点「重试」）。
test('面板：仓库列表请求悬挂 → 列表请求自身超时，落进可重试的失败态', async () => {
  const runtime = hookRuntime();
  mountPanel(runtime, { listRequestTimeoutMs: 200 });
  const repo = { name: 'demo', loreDir: join(process.cwd(), 'demo', '.lore'), running: true, url: 'http://127.0.0.1:7122/site/' };
  const listed = [];
  const hung = new Promise(() => {}); // 宿主路由卡住：列表请求永远不 settle
  const fetchFn = async (url, init = {}) => {
    if (url === '/dsh-lore/repos') {
      listed.push(init);
      await hung;
    }
    throw new Error('unexpected url: ' + url);
  };

  let tree = null;
  try {
    await withFetch(fetchFn, async () => { tree = await runtime.settle(); });
    assert.match(nodeTexts(tree).join('\n'), /正在读取仓库列表/, '超时之前仍显示读取中');
    assert.equal(listed.length, 1);
    assert.ok(listed[0].signal, '列表请求也要挂 AbortController 的 signal');
    assert.equal(listed[0].signal.aborted, false);

    tree = await settleUntil(runtime, (frame) => /读取仓库列表超时/.test(nodeTexts(frame).join('\n')));

    const texts = nodeTexts(tree).join('\n');
    assert.match(texts, /读取仓库列表超时/, '必须给出人话失败原因（不是永远「正在读取」）');
    assert.doesNotMatch(texts, /正在读取仓库列表/, '不能永久停在读取中');
    const retry = nodesOf(tree, 'button').filter((button) => nodeTexts(button).join('') === '重试');
    assert.equal(retry.length >= 1, true, '列表失败态必须有可点的「重试」');
    assert.equal(retry[0].props.disabled, undefined);
    assert.equal(listed[0].signal.aborted, true, '挂住的列表请求要被 abort 收尾');
    assert.equal(listed.length, 1, '超时是失败态，不得自动重发列表请求');
    assert.equal(nodesOf(tree, 'iframe').length, 0, '列表没读到就不该渲染仓的 iframe');
  } finally {
    runtime.unmount();
  }
});

// t-64 / S3：loadRepos 的 useEffect cleanup 必须 clearTimeout + abort——卸载后不泄漏计时器/请求，
// 挂起的请求回调也不会再向已卸载组件 setState。
test('t-64：loadRepos 卸载清理 → clearTimeout + abort 挂起的列表请求', async () => {
  const runtime = hookRuntime();
  const listTimeoutMs = 300;
  mountPanel(runtime, { listRequestTimeoutMs: listTimeoutMs });
  let signal = null;
  const originalSetTimeout = globalThis.setTimeout;
  const originalClearTimeout = globalThis.clearTimeout;
  const created = [];
  const cleared = [];
  globalThis.setTimeout = function patchedSetTimeout(fn, ms) {
    const handle = originalSetTimeout.apply(this, arguments);
    if (ms === listTimeoutMs) created.push(handle);
    return handle;
  };
  globalThis.clearTimeout = function patchedClearTimeout(handle) {
    if (created.indexOf(handle) !== -1) cleared.push(handle);
    return originalClearTimeout.apply(this, arguments);
  };
  const fetchFn = async (url, init = {}) => {
    if (url === '/dsh-lore/repos') {
      signal = init.signal || null;
      return new Promise(() => {});   // 永远挂着，模拟宿主路由卡住
    }
    throw new Error('unexpected url: ' + url);
  };

  try {
    await withFetch(fetchFn, async () => { await runtime.settle(); });
    assert.equal(created.length, 1, 'loadRepos 创建了一个列表超时计时器');
    assert.ok(signal, '列表请求必须挂 AbortController signal');
    assert.equal(signal.aborted, false);

    runtime.unmount();

    assert.equal(signal.aborted, true, '卸载时必须 abort 挂起的列表请求');
    assert.equal(cleared.indexOf(created[0]) !== -1, true, '卸载时必须 clearTimeout 列表超时计时器');
  } finally {
    globalThis.setTimeout = originalSetTimeout;
    globalThis.clearTimeout = originalClearTimeout;
  }
});

// ——— t-72（S2/S3）：面板控件接线 ——
// 目的：验证**点击后真的打端点**（不是画了按钮就算），以及「写手必须二次确认」在客户端也成立。
// 与上面的自动启动用例共用 hookRuntime / mountPanel / nodesOf / nodeTexts / settleUntil。

test('面板：＋ 加仓 → 输入路径 → POST /dsh-lore/repos/add {path}，成功后刷新列表', async () => {
  const runtime = hookRuntime();
  mountPanel(runtime);
  const repo = { name: 'demo', loreDir: join(process.cwd(), 'demo', '.lore'), running: true, url: 'http://127.0.0.1:7122/site/' };
  const calls = [];
  const fetchFn = async (url, init = {}) => {
    calls.push({ url, init });
    if (url.indexOf('/dsh-lore/pipeline?') === 0) {
      return { ok: true, status: 200, text: async () => JSON.stringify(defaultPipelineStatus()) };
    }
    if (url === '/dsh-lore/repos') {
      return { ok: true, status: 200, json: async () => ({ repos: [repo] }) };
    }
    if (url === '/dsh-lore/repos/add') {
      return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, loreDir: '/new/.lore' }) };
    }
    throw new Error('unexpected url: ' + url);
  };

  let tree = null;
  try {
    await withFetch(fetchFn, async () => {
      tree = await runtime.settle();
      const menuButton = nodesOf(tree, 'button').filter((button) => nodeTexts(button).join('') === '⋯')[0];
      assert.ok(menuButton, '顶栏必须有「⋯」菜单');
      menuButton.props.onClick();
      tree = await runtime.settle();
      const addButton = nodesOf(tree, 'button').filter((button) => nodeTexts(button).join('') === '加仓')[0];
      assert.ok(addButton, '「⋯」菜单必须有「加仓」');
      addButton.props.onClick();
      tree = await runtime.settle();
      const input = nodesOf(tree, 'input')[0];
      assert.ok(input, '点开加仓后必须有路径输入框');
      input.props.onChange({ target: { value: 'G:/Code/new-repo' } });
      tree = await runtime.settle();
      const confirm = nodesOf(tree, 'button').filter((button) => nodeTexts(button).join('') === '确认加仓')[0];
      assert.ok(confirm, '必须有「确认加仓」（写操作要显式触发）');
      confirm.props.onClick();
      tree = await settleUntil(runtime, () => calls.some((call) => call.url === '/dsh-lore/repos/add')
        && calls.filter((call) => call.url === '/dsh-lore/repos').length >= 2);
    });
  } finally {
    runtime.unmount();
  }

  const addCall = calls.find((call) => call.url === '/dsh-lore/repos/add');
  assert.ok(addCall, '点击确认后必须 POST 加仓端点');
  assert.equal(addCall.init.method, 'POST');
  assert.deepEqual(JSON.parse(addCall.init.body), { path: 'G:/Code/new-repo' });
  assert.equal(
    calls.filter((call) => call.url === '/dsh-lore/repos').length >= 2,
    true,
    '加仓成功后必须刷新仓库列表',
  );
});

test('面板：移除登记二次确认写明「不会删文件」，确认后才 POST /dsh-lore/repos/remove', async () => {
  const runtime = hookRuntime();
  mountPanel(runtime);
  const repo = { name: 'demo', loreDir: join(process.cwd(), 'demo', '.lore'), running: true, url: 'http://127.0.0.1:7122/site/' };
  const calls = [];
  const fetchFn = async (url, init = {}) => {
    calls.push({ url, init });
    if (url.indexOf('/dsh-lore/pipeline?') === 0) {
      return { ok: true, status: 200, text: async () => JSON.stringify(defaultPipelineStatus()) };
    }
    if (url === '/dsh-lore/repos') {
      return { ok: true, status: 200, json: async () => ({ repos: [repo] }) };
    }
    if (url === '/dsh-lore/repos/remove') {
      return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, removed: true }) };
    }
    throw new Error('unexpected url: ' + url);
  };

  let tree = null;
  try {
    await withFetch(fetchFn, async () => {
      tree = await runtime.settle();
      const menuButton = nodesOf(tree, 'button').filter((button) => nodeTexts(button).join('') === '⋯')[0];
      menuButton.props.onClick();
      tree = await runtime.settle();
      const remove = nodesOf(tree, 'button').filter((button) => nodeTexts(button).join('') === '移除登记')[0];
      assert.ok(remove, '「⋯」菜单必须有「移除登记」');
      remove.props.onClick();
      tree = await runtime.settle();
      const texts = nodeTexts(tree).join('\n');
      assert.match(texts, /不会删任何文件/, '二次确认文案必须写明不会删文件');
      assert.equal(calls.some((call) => call.url === '/dsh-lore/repos/remove'), false, '确认前不得发请求');

      const confirm = nodesOf(tree, 'button').filter((button) => nodeTexts(button).join('') === '确认移除')[0];
      assert.ok(confirm, '必须有「确认移除」');
      confirm.props.onClick();
      tree = await settleUntil(runtime, () => calls.some((call) => call.url === '/dsh-lore/repos/remove'));
    });
  } finally {
    runtime.unmount();
  }

  const removeCall = calls.find((call) => call.url === '/dsh-lore/repos/remove');
  assert.ok(removeCall, '确认后必须 POST 移除登记端点');
  assert.deepEqual(JSON.parse(removeCall.init.body), { loreDir: repo.loreDir });
});

// 计划 §7.33 #2：加仓走**单独一档超时**（服务端 init 上限 60 秒），且超时文案要说明 init 可能仍在后台。
// 以前复用 sync 的 15 秒：面板先报超时，init 其实还在跑，用户以为失败又点一次 → 再跑一次 init。
test('面板：加仓请求悬挂 → 加仓单独超时（不是 sync 那 15 秒），文案说明 init 可能仍在后台继续', async () => {
  const runtime = hookRuntime();
  mountPanel(runtime, { addRequestTimeoutMs: 200 });
  const repo = { name: 'demo', loreDir: join(process.cwd(), 'demo', '.lore'), running: true, url: 'http://127.0.0.1:7122/site/' };
  const adds = [];
  const hung = new Promise(() => {});          // 宿主那边还在跑 init：请求永远不 settle
  const fetchFn = async (url, init = {}) => {
    if (url.indexOf('/dsh-lore/pipeline?') === 0) {
      return { ok: true, status: 200, text: async () => JSON.stringify(defaultPipelineStatus()) };
    }
    if (url === '/dsh-lore/repos') {
      return { ok: true, status: 200, json: async () => ({ repos: [repo] }) };
    }
    if (url === '/dsh-lore/repos/add') {
      adds.push(init);
      await hung;
    }
    throw new Error('unexpected url: ' + url);
  };

  let tree = null;
  try {
    await withFetch(fetchFn, async () => {
      tree = await runtime.settle();
      nodesOf(tree, 'button').filter((button) => nodeTexts(button).join('') === '⋯')[0].props.onClick();
      tree = await runtime.settle();
      const addButton = nodesOf(tree, 'button').filter((button) => nodeTexts(button).join('') === '加仓')[0];
      addButton.props.onClick();
      tree = await runtime.settle();
      const input = nodesOf(tree, 'input')[0];
      input.props.onChange({ target: { value: 'G:/Code/new-repo' } });
      tree = await runtime.settle();
      const confirm = nodesOf(tree, 'button').filter((button) => nodeTexts(button).join('') === '确认加仓')[0];
      confirm.props.onClick();
      tree = await settleUntil(runtime, (frame) => /加仓超时/.test(nodeTexts(frame).join('\n')));
    });
  } finally {
    runtime.unmount();
  }

  assert.equal(adds.length, 1, '加仓请求只发一次');
  assert.ok(adds[0].signal, '加仓超时要能真的收尾（AbortController）');
  assert.equal(adds[0].signal.aborted, true, '到点后挂住的请求必须被 abort');
  const texts = nodeTexts(tree).join('\n');
  assert.match(texts, /加仓超时/, '必须给出人话超时原因');
  assert.match(texts, /init 可能仍在后台继续/, '必须说明 init 可能还在跑（别让用户以为要重点一次）');
  assert.match(texts, /刷新状态/, '必须给出下一步动作（点「刷新状态」查看）');
});

// —— t-74（计划 §7.34）：加仓行的宿主原生目录选择器 ——
//
// 证的是**接线与降级**（不是画了按钮就算）：`ctx.get('uiWorkspace')?.pickDirectory()` 返回路径 →
// 只填进输入框、**绝不自动加仓**；返回空/取消 → 原状不动且无任何提示；服务缺失 / pickDirectory
// 不是函数 / 调用抛错 → 按钮置灰 + 一行说明，不抛异常、不卡面板（手动输入框照旧可用）。

// 假宿主目录服务：`ctx.get('uiWorkspace')` 返回 `{ pickDirectory }`（宿主服务形状）。
function fakeWorkspaceFor(pickDirectory) {
  return { get(name) { return name === 'uiWorkspace' ? { pickDirectory } : null; } };
}

function repoFixture() {
  return {
    name: 'demo', loreDir: join(process.cwd(), 'demo', '.lore'), running: true, url: 'http://127.0.0.1:7122/site/',
  };
}

// 只读仓库列表 + 加仓端点（其余 URL 一律报错，避免「乱发请求也算通过」）。
function repoListFetch(repo, calls) {
  return async (url, init = {}) => {
    calls.push({ url, init });
    if (url.indexOf('/dsh-lore/pipeline?') === 0) {
      return { ok: true, status: 200, text: async () => JSON.stringify(defaultPipelineStatus()) };
    }
    if (url === '/dsh-lore/repos') {
      return { ok: true, status: 200, json: async () => ({ repos: [repo] }) };
    }
    if (url === '/dsh-lore/repos/add') {
      return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, loreDir: '/picked/.lore' }) };
    }
    throw new Error('unexpected url: ' + url);
  };
}

function buttonByText(tree, text) {
  return nodesOf(tree, 'button').filter((button) => nodeTexts(button).join('') === text)[0];
}

async function openAddRow(runtime) {
  const tree = await runtime.settle();
  const menuButton = buttonByText(tree, '⋯');
  assert.ok(menuButton, '顶栏必须有「⋯」菜单');
  menuButton.props.onClick();
  const menuTree = await runtime.settle();
  const addButton = buttonByText(menuTree, '加仓');
  assert.ok(addButton, '「⋯」菜单必须有「加仓」');
  addButton.props.onClick();
  return runtime.settle();
}

test('面板 t-74：宿主返回目录 → 只填进路径输入框（不自动加仓）', async () => {
  const runtime = hookRuntime();
  const repo = repoFixture();
  const calls = [];
  const picked = 'G:/Code/picked-repo';
  mountPanel(runtime, undefined, undefined, fakeWorkspaceFor(async () => picked));

  let tree = null;
  try {
    await withFetch(repoListFetch(repo, calls), async () => {
      tree = await openAddRow(runtime);
      const browse = buttonByText(tree, '浏览…');
      assert.ok(browse, '加仓行必须有「浏览…」');
      assert.equal(browse.props.disabled, false, '宿主有目录服务时「浏览…」必须可点');
      browse.props.onClick();
      tree = await settleUntil(runtime, (frame) => {
        const input = nodesOf(frame, 'input')[0];
        return Boolean(input) && input.props.value === picked;
      });
      assert.equal(nodesOf(tree, 'input')[0].props.value, picked, '选中的目录必须填进路径输入框');
      assert.equal(calls.some((call) => call.url === '/dsh-lore/repos/add'), false,
        '填路径不得自动提交加仓（仍要用户点「确认加仓」）');
      assert.doesNotMatch(nodeTexts(tree).join('\n'), /不支持目录选择/, '可用时不该出现降级说明');

      // 两条入口并存（计划 §7.34 第 3 条）：手动输入框与「确认加仓」都还在，且提交的就是刚填入的路径。
      const confirm = buttonByText(tree, '确认加仓');
      assert.ok(confirm, '手动输入 + 「确认加仓」必须保留');
      confirm.props.onClick();
      tree = await settleUntil(runtime, () => calls.some((call) => call.url === '/dsh-lore/repos/add'));
    });
  } finally {
    runtime.unmount();
  }

  const addCall = calls.find((call) => call.url === '/dsh-lore/repos/add');
  assert.ok(addCall, '点「确认加仓」后才 POST 加仓端点');
  assert.deepEqual(JSON.parse(addCall.init.body), { path: picked }, '提交的是宿主选中的路径');
});

test('面板 t-74：宿主目录框取消（返回空串）→ 输入框保持原状、无报错', async () => {
  const runtime = hookRuntime();
  const repo = repoFixture();
  const calls = [];
  mountPanel(runtime, undefined, undefined, fakeWorkspaceFor(async () => ''));

  let tree = null;
  try {
    await withFetch(repoListFetch(repo, calls), async () => {
      tree = await openAddRow(runtime);
      nodesOf(tree, 'input')[0].props.onChange({ target: { value: 'G:/Code/manual-repo' } });
      tree = await runtime.settle();
      const browse = buttonByText(tree, '浏览…');
      assert.equal(browse.props.disabled, false);
      browse.props.onClick();
      // 取消是「什么都没发生」：多跑几轮确认没有延迟改写 / 错误回落。
      await runtime.settle();
      tree = await runtime.settle();
    });
  } finally {
    runtime.unmount();
  }

  assert.equal(nodesOf(tree, 'input')[0].props.value, 'G:/Code/manual-repo',
    '取消必须保持原状（手输的路径不能被清掉）');
  const texts = nodeTexts(tree).join('\n');
  assert.doesNotMatch(texts, /失败|错误|不支持目录选择/, '取消不得有任何错误提示或降级提示');
  assert.equal(buttonByText(tree, '浏览…').props.disabled, false, '取消不是失败：按钮仍可用');
  assert.equal(calls.some((call) => call.url === '/dsh-lore/repos/add'), false, '取消绝不加仓');
});

test('面板 t-74：服务缺失 / pickDirectory 不是函数 / 调用抛错 → 按钮置灰 + 说明文案，不抛异常', async () => {
  const scenarios = [
    { name: 'ctx.get 取不到 uiWorkspace（老宿主）', ctx: { get() { return null; } }, failsOnCall: false },
    { name: 'uiWorkspace 没有 pickDirectory', ctx: fakeWorkspaceFor(undefined), failsOnCall: false },
    { name: 'pickDirectory 同步抛错', ctx: fakeWorkspaceFor(() => { throw new Error('boom'); }), failsOnCall: true },
    { name: 'pickDirectory 拒绝（Promise reject）', ctx: fakeWorkspaceFor(async () => { throw new Error('nope'); }), failsOnCall: true },
  ];

  for (const scenario of scenarios) {
    const runtime = hookRuntime();
    const repo = repoFixture();
    const calls = [];
    mountPanel(runtime, undefined, undefined, scenario.ctx);

    let tree = null;
    try {
      await withFetch(repoListFetch(repo, calls), async () => {
        tree = await openAddRow(runtime);
        const browse = buttonByText(tree, '浏览…');
        assert.ok(browse, scenario.name + '：「浏览…」必须存在（降级，不是消失）');

        if (!scenario.failsOnCall) {
          assert.equal(browse.props.disabled, true, scenario.name + '：按钮必须置灰');
        } else {
          // 服务形状是好的：先可点，点下去才暴露失败 → 静默降级成同一条说明。
          assert.equal(browse.props.disabled, false, scenario.name + '：调用前按钮可用');
          assert.doesNotThrow(() => browse.props.onClick(), scenario.name + '：绝不把异常抛给用户');
          await runtime.settle();
          tree = await runtime.settle();
          assert.equal(buttonByText(tree, '浏览…').props.disabled, true,
            scenario.name + '：调用失败后按钮必须置灰');
        }

        const texts = nodeTexts(tree).join('\n');
        assert.match(texts, /此版本宿主不支持目录选择，请手动粘贴路径/,
          scenario.name + '：必须有一行说明（请手动粘贴路径）');
        assert.doesNotMatch(texts, /boom|nope/, scenario.name + '：宿主异常文本不得弹给用户');
        // 面板没有因为目录入口失效而卡住：手动输入框还在，且没有任何加仓请求被发出。
        assert.ok(nodesOf(tree, 'input')[0], scenario.name + '：手动输入框必须保留');
        assert.equal(calls.some((call) => call.url === '/dsh-lore/repos/add'), false,
          scenario.name + '：降级不得触发加仓');
      });
    } finally {
      runtime.unmount();
    }
  }
});

// —— 设计 §2.7：面板顶部重设计（主按钮 + ⋯ 菜单 + 流水线卡片 + 结果单 + 确认 + 轮询）——

// 流水线面板测试用假端点（repos / pipeline / step / skip / stop / stale plan / rewrite）。
function pipelineHarness({
  repo = repoFixture(),
  status = defaultPipelineStatus(),
  pollStatus = null,
  plan = null,
  stepResponse = null,
  skipResponse = null,
  stopResponse = null,
} = {}) {
  const calls = [];
  let pipelineCalls = 0;
  const fetchFn = async (url, init = {}) => {
    calls.push({ url, init });
    if (url === '/dsh-lore/repos') {
      return { ok: true, status: 200, json: async () => ({ repos: [repo] }) };
    }
    if (url.indexOf('/dsh-lore/pipeline?') === 0) {
      pipelineCalls += 1;
      const current = typeof pollStatus === 'function' ? pollStatus(pipelineCalls) : status;
      return { ok: true, status: 200, text: async () => JSON.stringify(current) };
    }
    if (url === '/dsh-lore/pipeline/step') {
      return { ok: true, status: 200, text: async () => JSON.stringify(stepResponse || { ok: true, started: true, step: 'write' }) };
    }
    if (url === '/dsh-lore/pipeline/skip') {
      return { ok: true, status: 200, text: async () => JSON.stringify(skipResponse || { ok: true, skipped: true }) };
    }
    if (url === '/dsh-lore/pipeline/stop') {
      return { ok: true, status: 200, text: async () => JSON.stringify(stopResponse || { ok: true, stopRequested: true }) };
    }
    if (url.indexOf('/dsh-lore/sync/plan') === 0) {
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify(plan || { worklist: [], ai: 0, mechanical: 0, blocked: [], issues: [] }),
      };
    }
    if (url === '/dsh-lore/sync/rewrite') {
      return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, queued: true }) };
    }
    throw new Error('unexpected url: ' + url);
  };
  return { fetchFn, calls, repo, pipelineCalls: () => pipelineCalls };
}

// 「待写」态夹具：前三步完成、下一步写页、待写页数由 remainingAi/worklist.ai 给出。
function writeReadyStatus(overrides = {}) {
  const doneSteps = {
    map: { status: 'done', at: '2026-12-16T01:00:00.000Z', summary: '模块 12 · 边 30' },
    glossary: { status: 'done', at: '2026-12-16T01:05:00.000Z', summary: '已写 8 个词' },
    plan: { status: 'done', at: '2026-12-16T01:06:00.000Z', summary: 'worklist 763 项（AI 763）' },
    write: { status: 'todo', at: null, summary: null, error: null },
    finalize: { status: 'todo', at: null, summary: null, error: null },
    home: { status: 'todo', at: null, summary: null, error: null },
  };
  const steps = overrides.stepsEffective || overrides.steps || doneSteps;
  return defaultPipelineStatus(Object.assign({
    stage: 'write',
    nextStep: 'write',
    steps,
    stepsEffective: steps,
    worklist: { total: 763, ai: 763, mechanical: 0 },
    remainingAi: 763,
    offPeak: true,
    active: false,
    batch: null,
    todayCalls: 0,
    dailyCap: 60,
    batchConfig: { pages: 5, maxCalls: 12, consecutiveFailures: 2, dailyCap: 60 },
  }, overrides));
}

function mountPipelinePanel(runtime, windowExtras, config) {
  mountPanel(runtime, Object.assign({ pipelinePollMs: 5000, syncRequestTimeoutMs: 2000 }, config || {}), windowExtras);
}

test('面板 §2.7：主按钮文案随状态变化（未起步→开始生成 / 待写→写下一批（N 页，取配置）/ 全部完成→已是最新）', async () => {
  const allDone = {};
  for (const key of ['map', 'glossary', 'plan', 'write', 'finalize', 'home']) {
    allDone[key] = { status: 'done', at: '2026-12-16T02:00:00.000Z', summary: '完成' };
  }
  const cases = [
    { name: '未起步', status: defaultPipelineStatus({ stage: 'map', nextStep: 'map' }), expected: '开始生成' },
    {
      name: '待写',
      status: writeReadyStatus({ batchConfig: { pages: 7, maxCalls: 12, consecutiveFailures: 2, dailyCap: 60 } }),
      expected: '写下一批（7 页）',
    },
    {
      name: '全部完成',
      status: defaultPipelineStatus({
        stage: 'done', nextStep: 'done', steps: allDone, stepsEffective: allDone,
        worklist: { total: 0, ai: 0, mechanical: 0 }, remainingAi: 0,
      }),
      expected: '已是最新',
    },
  ];
  for (const item of cases) {
    const runtime = hookRuntime();
    mountPipelinePanel(runtime);
    const harness = pipelineHarness({ status: item.status });
    let tree = null;
    try {
      await withFetch(harness.fetchFn, async () => {
        tree = await settleUntil(runtime, (frame) => {
          const button = primaryButton(frame);
          return Boolean(button) && nodeTexts(button).join('') === item.expected && pipelineReady(frame);
        });
        tree = await openPipelineDrawer(runtime, tree);
      });
    } finally {
      runtime.unmount();
    }
    const button = primaryButton(tree);
    assert.ok(button, item.name + '：必须渲染主按钮');
    assert.equal(nodeTexts(button).join(''), item.expected, item.name + '：主按钮文案');
    if (item.name === '待写') {
      assert.match(nodeTexts(tree).join('\n'), /763 项待写/, '写页步骤摘要显示待写页数');
      assert.equal(button.props.disabled, false, '待写态主按钮可点');
    }
    if (item.name === '全部完成') {
      assert.equal(button.props.disabled, true, '已是最新时主按钮禁用');
    }
  }
});

test('面板 §2.7：流水线详情默认收起（不占 iframe 上方空间），点顶栏进度开关才以覆盖层显示并可关闭', async () => {
  const runtime = hookRuntime();
  mountPipelinePanel(runtime);
  const status = writeReadyStatus();
  const harness = pipelineHarness({ status });
  try {
    await withFetch(harness.fetchFn, async () => {
      let tree = await settleUntil(runtime, pipelineReady);
      assert.equal(nodesOf(tree, 'iframe').length, 1, '主页 iframe 必须存在');
      assert.equal(nodeWithProp(tree, 'data-lore-pipeline', '1'), undefined, '默认不渲染流水线卡片');
      assert.equal(nodeWithProp(tree, 'data-lore-pipeline-drawer', '1'), undefined, '默认不渲染流水线抽屉');
      assert.equal(allNodesOf(tree).some((node) => node.props && node.props['data-step'] !== undefined), false, '默认不渲染步骤卡片');
      const toggle = pipelineToggle(tree);
      assert.match(nodeTexts(toggle).join(''), /待写 763/, '收起时顶栏开关显示待写数量');
      assert.equal(toggle.props['aria-expanded'], 'false');

      tree = await openPipelineDrawer(runtime, tree);
      const drawer = nodeWithProp(tree, 'data-lore-pipeline-drawer', '1');
      assert.ok(drawer, '点开关后必须出现流水线抽屉');
      assert.equal(drawer.props.style.position, 'absolute', '抽屉必须悬浮覆盖，不占文档流（不能把主页挤下去）');
      assert.ok(nodeWithProp(tree, 'data-lore-pipeline', '1'), '抽屉里渲染流水线卡片');
      assert.match(nodeTexts(tree).join('\n'), /763 项待写/);
      assert.equal(pipelineToggle(tree).props['aria-expanded'], 'true');
      assert.equal(nodesOf(tree, 'iframe').length, 1, '打开抽屉后主页 iframe 仍在');

      nodeWithProp(tree, 'data-lore-pipeline-close', '1').props.onClick();
      tree = await runtime.settle();
      assert.equal(nodeWithProp(tree, 'data-lore-pipeline-drawer', '1'), undefined, '点「收起」后抽屉消失');
      assert.equal(nodeWithProp(tree, 'data-lore-pipeline', '1'), undefined, '收起后流水线卡片不在 DOM');

      tree = await openPipelineDrawer(runtime, tree);
      nodeWithProp(tree, 'data-lore-pipeline-scrim', '1').props.onClick();
      tree = await runtime.settle();
      assert.equal(nodeWithProp(tree, 'data-lore-pipeline-drawer', '1'), undefined, '点遮罩后抽屉关闭');
    });
  } finally {
    runtime.unmount();
  }
});

test('面板 §2.7：⋯ 菜单固定 7 项（含「问一句（让写手回答）」）；点它把 iframe 切到 <wiki url>#ask', async () => {
  const runtime = hookRuntime();
  mountPipelinePanel(runtime);
  const harness = pipelineHarness({ status: defaultPipelineStatus() });
  let tree = null;
  try {
    await withFetch(harness.fetchFn, async () => {
      tree = await settleUntil(runtime, (frame) => {
        const button = primaryButton(frame);
        return Boolean(button) && nodeTexts(button).join('') === '开始生成';
      });
      const menuButton = buttonByText(tree, '⋯');
      assert.ok(menuButton, '顶栏必须有「⋯」按钮');
      menuButton.props.onClick();
      tree = await runtime.settle();
      const items = allNodesOf(tree).filter((node) => node.props && node.props['data-lore-menu-item'] !== undefined);
      assert.deepEqual(
        items.map((node) => node.props['data-lore-menu-item']),
        ['问一句（让写手回答）', '加仓', '移除登记', '在浏览器打开', '刷新状态', '刷新 stale', '收起写页'],
        '⋯ 菜单项固定 7 项与顺序（设计 §2.7-1）',
      );
      assert.equal(items.length, 7);
      items[0].props.onClick();
      tree = await runtime.settle();
      const frames = nodesOf(tree, 'iframe');
      assert.equal(frames.length, 1);
      assert.equal(frames[0].props.src, harness.repo.url + '#ask', '问一句入口把 iframe 切到 wiki url#ask');
    });
  } finally {
    runtime.unmount();
  }
});

test('面板 §2.7：运行中显示写页进度/预算/进行中文案与闲时 chip，主按钮为「停止」并 POST /pipeline/stop', async () => {
  const runningSteps = {
    map: { status: 'done', summary: '完成' },
    glossary: { status: 'done', summary: '完成' },
    plan: { status: 'done', summary: '完成' },
    write: { status: 'running', summary: '本批 3 页' },
    finalize: { status: 'todo' },
    home: { status: 'todo' },
  };
  const status = writeReadyStatus({
    active: true,
    steps: runningSteps,
    stepsEffective: runningSteps,
    batch: {
      kind: 'write', status: 'running', pages: ['lib/a.js', 'lib/b.js', 'lib/c.js'],
      done: 2, failed: 0, calls: 2, consecutiveFailed: 0, stopRequested: false, stopReason: null,
    },
    worklist: { total: 100, ai: 100, mechanical: 0 },
    remainingAi: 100,
    todayCalls: 2,
    offPeak: true,
  });
  const runtime = hookRuntime();
  mountPipelinePanel(runtime);
  const harness = pipelineHarness({ status });
  let tree = null;
  try {
    await withFetch(harness.fetchFn, async () => {
      tree = await settleUntil(runtime, (frame) => {
        const button = primaryButton(frame);
        return Boolean(button) && nodeTexts(button).join('') === '停止' && pipelineReady(frame);
      });
      assert.match(nodeTexts(pipelineToggle(tree)).join(''), /写页 2\/3/, '收起时顶栏开关显示本批进度');
      tree = await openPipelineDrawer(runtime, tree);
      const texts = nodeTexts(tree).join('\n');
      assert.match(texts, /正在写第 3\/3 页：lib\/c\.js/, '写页进行中文案与当前页');
      assert.match(texts, /已写 2 \/ 待写 100/, '写页进度');
      assert.match(texts, /本批调用 2 \/ 12/, '本批调用计数取配置');
      assert.match(texts, /今天 2 \/ 60/, '今日调用计数');
      assert.match(texts, /闲时（DeepSeek 约半价）/, '闲时 chip');
      primaryButton(tree).props.onClick();
      await settleUntil(runtime, () => harness.calls.some((call) => call.url === '/dsh-lore/pipeline/stop'));
    });
  } finally {
    runtime.unmount();
  }
  const stopCall = harness.calls.find((call) => call.url === '/dsh-lore/pipeline/stop');
  assert.ok(stopCall, '运行中点主按钮必须 POST stop');
  assert.equal(stopCall.init.method, 'POST');
  assert.deepEqual(JSON.parse(stopCall.init.body), { repo: harness.repo.loreDir });
});

test('面板 §2.7：时段 chip 在峰时显示恢复时刻，nextOffPeakAt 为 null 时显示「无闲时」', async () => {
  for (const item of [
    { nextOffPeakAt: '2026-12-16T10:00:00.000Z', expected: '高峰：自动写页暂停，18:00 恢复；手动需确认' },
    { nextOffPeakAt: null, expected: '无闲时' },
  ]) {
    const runtime = hookRuntime();
    mountPipelinePanel(runtime);
    const harness = pipelineHarness({ status: defaultPipelineStatus({ offPeak: false, nextOffPeakAt: item.nextOffPeakAt }) });
    let tree = null;
    try {
      await withFetch(harness.fetchFn, async () => {
        tree = await settleUntil(runtime, pipelineReady);
        tree = await openPipelineDrawer(runtime, tree);
      });
    } finally {
      runtime.unmount();
    }
    const chip = nodeWithProp(tree, 'data-lore-time-chip', 'peak');
    assert.ok(chip, '峰时必须渲染时段 chip');
    const chipText = nodeTexts(chip).join('');
    if (item.nextOffPeakAt === null) {
      assert.match(chipText, /无闲时/, 'nextOffPeakAt=null 时 chip 显示无闲时');
    } else {
      assert.equal(chipText, item.expected, '峰时 chip 文案（上海时区 HH:MM）');
    }
  }
});

test('面板 §2.7：非 dsh 写手闲时 chip 不写 DeepSeek 半价（显示「闲时（当前写手）」）；dsh 仍显示 DeepSeek 约半价', async () => {
  const cases = [
    { name: 'mcode', status: writeReadyStatus({ writer: 'mcode', schedule: { writer: 'mcode', batch: { pages: 5, maxCalls: 12, consecutiveFailures: 2, dailyCap: 60 } } }), expected: '闲时（当前写手）' },
    { name: 'dsh', status: writeReadyStatus({ writer: 'dsh' }), expected: '闲时（DeepSeek 约半价）' },
  ];
  for (const item of cases) {
    const runtime = hookRuntime();
    mountPipelinePanel(runtime);
    const harness = pipelineHarness({ status: item.status });
    let tree = null;
    try {
      await withFetch(harness.fetchFn, async () => {
        tree = await settleUntil(runtime, pipelineReady);
        tree = await openPipelineDrawer(runtime, tree);
      });
    } finally {
      runtime.unmount();
    }
    const chip = nodeWithProp(tree, 'data-lore-time-chip', 'off-peak');
    assert.ok(chip, item.name + '：闲时必须渲染时段 chip');
    assert.equal(nodeTexts(chip).join(''), item.expected, item.name + '：闲时 chip 文案');
    if (item.name === 'mcode') assert.doesNotMatch(nodeTexts(chip).join(''), /DeepSeek/, 'mcode chip 不得写 DeepSeek 半价');
  }
});

test('面板 §2.7：失败错误显示在对应步骤卡片内并可重试/跳过（无整宽红色横幅）', async () => {
  const errorText = '写手返回 256 KiB 截断错误：内容过长';
  const failedSteps = {
    map: { status: 'done' }, glossary: { status: 'done' }, plan: { status: 'done' },
    write: { status: 'failed', at: '2026-12-16T03:00:00.000Z', summary: '成功 0 页', error: errorText },
    finalize: { status: 'todo' }, home: { status: 'todo' },
  };
  const status = writeReadyStatus({ steps: failedSteps, stepsEffective: failedSteps, batch: null });
  const runtime = hookRuntime();
  mountPipelinePanel(runtime);
  const harness = pipelineHarness({ status });
  try {
    await withFetch(harness.fetchFn, async () => {
      let tree = await settleUntil(runtime, pipelineReady);
      tree = await openPipelineDrawer(runtime, tree);
      assert.ok(nodeWithProp(tree, 'data-step-error', 'write'));
      const errorNode = nodeWithProp(tree, 'data-step-error', 'write');
      const card = allNodesOf(tree).find((node) => node.props && node.props['data-step'] === 'write');
      assert.ok(card, '必须渲染写页步骤卡片');
      assert.equal(nodeTexts(errorNode).join(''), errorText, '错误原文显示在步骤错误节点');
      assert.equal(allNodesOf(card).includes(errorNode), true, '错误节点必须在对应步骤卡片内部');
      assert.match(nodeTexts(card).join('\n'), /重试/, '失败步骤卡片内有「重试」');
      assert.match(nodeTexts(card).join('\n'), /跳过这步/, '失败步骤卡片内有「跳过这步」');
      for (const node of allNodesOf(tree)) {
        const style = node.props && node.props.style;
        if (!style) continue;
        const bg = String(style.background || style.backgroundColor || '');
        if (/#c0392b|#b42318|\bred\b/i.test(bg)) {
          assert.notEqual(style.width, '100%', '不得出现整宽红色横幅节点');
          assert.notEqual(style.flexBasis, '100%', '不得出现整宽红色横幅节点');
        }
      }
      const skip = nodesOf(card, 'button').find((button) => nodeTexts(button).join('') === '跳过这步');
      assert.ok(skip, '失败卡片内「跳过这步」按钮');
      skip.props.onClick();
      await settleUntil(runtime, () => harness.calls.some((call) => call.url === '/dsh-lore/pipeline/skip'));
    });
  } finally {
    runtime.unmount();
  }
  const skipCall = harness.calls.find((call) => call.url === '/dsh-lore/pipeline/skip');
  assert.ok(skipCall, '点「跳过这步」必须 POST skip');
  assert.deepEqual(JSON.parse(skipCall.init.body), { repo: harness.repo.loreDir, step: 'write' });
});

test('面板 §2.7：失败重试带 rerun:true；已跳过步骤显示「重跑这步」并 POST step {step, rerun:true}', async () => {
  const failedSteps = {
    map: { status: 'done' }, glossary: { status: 'done' }, plan: { status: 'done' },
    write: { status: 'failed', error: '写页失败原因' }, finalize: { status: 'todo' }, home: { status: 'todo' },
  };
  {
    const runtime = hookRuntime();
    mountPipelinePanel(runtime);
    const harness = pipelineHarness({ status: writeReadyStatus({ steps: failedSteps, stepsEffective: failedSteps, batch: null }) });
    try {
      await withFetch(harness.fetchFn, async () => {
        let tree = await settleUntil(runtime, pipelineReady);
        tree = await openPipelineDrawer(runtime, tree);
        assert.ok(nodeWithProp(tree, 'data-step-error', 'write'));
        const card = allNodesOf(tree).find((node) => node.props && node.props['data-step'] === 'write');
        const retry = nodesOf(card, 'button').find((button) => nodeTexts(button).join('') === '重试');
        assert.ok(retry, '失败卡片内必须有「重试」');
        retry.props.onClick();
        await settleUntil(runtime, () => harness.calls.some((call) => call.url === '/dsh-lore/pipeline/step'));
      });
    } finally {
      runtime.unmount();
    }
    const stepCall = harness.calls.find((call) => call.url === '/dsh-lore/pipeline/step');
    assert.ok(stepCall);
    assert.deepEqual(JSON.parse(stepCall.init.body), { repo: harness.repo.loreDir, step: 'write', rerun: true });
  }

  const skippedSteps = {
    map: { status: 'done' }, glossary: { status: 'skipped', summary: '已跳过' }, plan: { status: 'todo' },
    write: { status: 'todo' }, finalize: { status: 'todo' }, home: { status: 'todo' },
  };
  {
    const runtime = hookRuntime();
    mountPipelinePanel(runtime);
    const harness = pipelineHarness({ status: defaultPipelineStatus({ nextStep: 'plan', stage: 'plan', steps: skippedSteps, stepsEffective: skippedSteps }) });
    let tree = null;
    try {
      await withFetch(harness.fetchFn, async () => {
        tree = await settleUntil(runtime, pipelineReady);
        tree = await openPipelineDrawer(runtime, tree);
        assert.ok(nodeWithProp(tree, 'data-step-skipped', 'glossary'));
        const card = allNodesOf(tree).find((node) => node.props && node.props['data-step'] === 'glossary');
        assert.ok(card, '已跳过步骤必须有卡片');
        assert.match(nodeTexts(card).join('\n'), /已跳过/);
        const rerun = nodesOf(card, 'button').find((button) => nodeTexts(button).join('') === '重跑这步');
        assert.ok(rerun, '已跳过步骤卡片内必须有「重跑这步」');
        rerun.props.onClick();
        await settleUntil(runtime, () => harness.calls.some((call) => call.url === '/dsh-lore/pipeline/step'));
      });
    } finally {
      runtime.unmount();
    }
    const stepCall = harness.calls.find((call) => call.url === '/dsh-lore/pipeline/step');
    assert.ok(stepCall, '点「重跑这步」必须 POST step');
    assert.deepEqual(JSON.parse(stepCall.init.body), { repo: harness.repo.loreDir, step: 'glossary', rerun: true });
  }
});

test('面板 §2.7：批次结束结果单显示成功/失败（原因）/调用/剩余 + 「再写一批」带 step=write', async () => {
  const failedSteps = {
    map: { status: 'done' }, glossary: { status: 'done' }, plan: { status: 'done' },
    write: { status: 'failed', summary: '成功 4 页、失败 1 页、用 9 次调用', error: '写手输出被截断：超过上限' },
    finalize: { status: 'todo' }, home: { status: 'todo' },
  };
  const status = writeReadyStatus({
    steps: failedSteps,
    stepsEffective: failedSteps,
    batch: {
      kind: 'write', status: 'done', pages: ['a', 'b', 'c', 'd', 'e'],
      done: 4, failed: 1, calls: 9, consecutiveFailed: 0, stopRequested: false, stopReason: null,
    },
    worklist: { total: 758, ai: 758, mechanical: 0 },
    remainingAi: 758,
    todayCalls: 9,
  });
  const runtime = hookRuntime();
  mountPipelinePanel(runtime);
  const harness = pipelineHarness({ status });
  try {
    await withFetch(harness.fetchFn, async () => {
      let tree = await settleUntil(runtime, pipelineReady);
      tree = await openPipelineDrawer(runtime, tree);
      const result = nodeWithProp(tree, 'data-lore-batch-result', '1');
      const resultText = nodeTexts(result).join('\n');
      assert.match(resultText, /本批成功 4、失败 1（原因：写手输出被截断：超过上限）、用 9 次调用，剩余 758 页/);
      const again = nodesOf(result, 'button').find((button) => nodeTexts(button).join('') === '再写一批');
      assert.ok(again, '结果单必须有「再写一批」');
      assert.ok(nodesOf(result, 'button').some((button) => nodeTexts(button).join('') === '停止'), '结果单必须有「停止」');
      assert.equal(again.props.disabled, false);
      again.props.onClick();
      await settleUntil(runtime, () => harness.calls.some((call) => call.url === '/dsh-lore/pipeline/step'));
    });
  } finally {
    runtime.unmount();
  }
  const stepCall = harness.calls.find((call) => call.url === '/dsh-lore/pipeline/step');
  assert.ok(stepCall, '「再写一批」必须 POST step');
  assert.deepEqual(JSON.parse(stepCall.init.body), { repo: harness.repo.loreDir, step: 'write' });
});

test('面板 §2.7：步骤错误与结果单原因命中停止原因码时翻成人话（batch-calls / error / home-failed），未知串原样', async () => {
  const stepCases = [
    {
      name: '步骤 error=batch-calls',
      status: writeReadyStatus({
        nextStep: 'glossary', stage: 'glossary',
        steps: { map: { status: 'done' }, glossary: { status: 'failed', error: 'batch-calls' } },
        stepsEffective: { map: { status: 'done' }, glossary: { status: 'failed', error: 'batch-calls' } },
      }),
      stepKey: 'glossary', expected: '本批用尽调用上限',
    },
    {
      name: '步骤 error=error',
      status: writeReadyStatus({
        nextStep: 'glossary', stage: 'glossary',
        steps: { map: { status: 'done' }, glossary: { status: 'failed', error: 'error' } },
        stepsEffective: { map: { status: 'done' }, glossary: { status: 'failed', error: 'error' } },
      }),
      stepKey: 'glossary', expected: '执行异常',
    },
    {
      name: '步骤 error=home-failed',
      status: writeReadyStatus({
        nextStep: 'home', stage: 'home',
        steps: { map: { status: 'done' }, glossary: { status: 'done' }, plan: { status: 'done' }, write: { status: 'done' }, finalize: { status: 'done' }, home: { status: 'failed', error: 'home-failed' } },
        stepsEffective: { map: { status: 'done' }, glossary: { status: 'done' }, plan: { status: 'done' }, write: { status: 'done' }, finalize: { status: 'done' }, home: { status: 'failed', error: 'home-failed' } },
      }),
      stepKey: 'home', expected: '首页生成失败',
    },
    {
      name: '未知错误串保持原样',
      status: writeReadyStatus({
        nextStep: 'glossary', stage: 'glossary',
        steps: { map: { status: 'done' }, glossary: { status: 'failed', error: '写手桥超时了' } },
        stepsEffective: { map: { status: 'done' }, glossary: { status: 'failed', error: '写手桥超时了' } },
      }),
      stepKey: 'glossary', expected: '写手桥超时了',
    },
  ];
  for (const item of stepCases) {
    const runtime = hookRuntime();
    mountPipelinePanel(runtime);
    const harness = pipelineHarness({ status: item.status });
    let tree = null;
    try {
      await withFetch(harness.fetchFn, async () => {
        tree = await settleUntil(runtime, pipelineReady);
        tree = await openPipelineDrawer(runtime, tree);
        assert.ok(nodeWithProp(tree, 'data-step-error', item.stepKey), item.name + '：打开抽屉后应有步骤错误节点');
      });
    } finally {
      runtime.unmount();
    }
    const errorNode = nodeWithProp(tree, 'data-step-error', item.stepKey);
    assert.ok(errorNode, item.name + '：必须渲染步骤错误节点');
    assert.equal(nodeTexts(errorNode).join(''), item.expected, item.name + '：错误必须翻成人话（未知串原样）');
  }

  const resultCases = [
    { name: '结果单 writeInfo.error=batch-calls', writeError: 'batch-calls', expected: '本批成功 4、失败 1（原因：本批用尽调用上限）、用 9 次调用，剩余 758 页' },
    { name: '结果单 writeInfo.error=daily-cap', writeError: 'daily-cap', expected: '本批成功 4、失败 1（原因：今天已达调用上限）、用 9 次调用，剩余 758 页' },
  ];
  for (const item of resultCases) {
    const steps = {
      map: { status: 'done' }, glossary: { status: 'done' }, plan: { status: 'done' },
      write: { status: 'failed', error: item.writeError }, finalize: { status: 'todo' }, home: { status: 'todo' },
    };
    const status = writeReadyStatus({
      steps, stepsEffective: steps,
      batch: { kind: 'write', status: 'done', pages: ['a', 'b', 'c', 'd', 'e'], done: 4, failed: 1, calls: 9, stopReason: null },
      worklist: { total: 758, ai: 758, mechanical: 0 }, remainingAi: 758,
    });
    const runtime = hookRuntime();
    mountPipelinePanel(runtime);
    const harness = pipelineHarness({ status });
    let tree = null;
    try {
      await withFetch(harness.fetchFn, async () => {
        tree = await settleUntil(runtime, pipelineReady);
        tree = await openPipelineDrawer(runtime, tree);
      });
    } finally {
      runtime.unmount();
    }
    const result = nodeWithProp(tree, 'data-lore-batch-result', '1');
    assert.ok(result, item.name + '：必须渲染结果单');
    const resultText = nodeTexts(result).join('\n');
    assert.ok(resultText.includes(item.expected), item.name + '：原因应翻成人话，实际：' + resultText);
    assert.equal(resultText.includes(item.writeError), false, item.name + '：结果单不得原样显示机器码');
  }
});

test('面板 §2.7：动作失败（busy）后轮询把 nextStep 推进到别步，该步仍展开并显示 actionError 不静默丢失', async () => {
  const initialStatus = writeReadyStatus();
  const advancedStatus = writeReadyStatus({ nextStep: 'finalize', stage: 'finalize' });
  const runtime = hookRuntime();
  mountPipelinePanel(runtime);
  const harness = pipelineHarness({
    status: initialStatus,
    pollStatus: (n) => (n === 1 ? initialStatus : advancedStatus),
    stepResponse: { ok: false, reason: 'busy', message: '已有批次在运行，稍后再试' },
  });
  let tree = null;
  try {
    await withFetch(harness.fetchFn, async () => {
      tree = await settleUntil(runtime, (frame) => {
        const button = primaryButton(frame);
        return Boolean(button) && nodeTexts(button).join('') === '写下一批（5 页）' && pipelineReady(frame);
      });
      tree = await openPipelineDrawer(runtime, tree);
      assert.ok(primaryButton(tree), '初始应能点主按钮发起写页步骤');
      primaryButton(tree).props.onClick();
      tree = await settleUntil(runtime, (frame) => {
        const errorNode = nodeWithProp(frame, 'data-step-error', 'write');
        return Boolean(errorNode) && harness.pipelineCalls() >= 2;
      });
      await runtime.settle();
    });
  } finally {
    runtime.unmount();
  }
  assert.ok(harness.pipelineCalls() >= 2, '动作后应轮询到推进后的 nextStep=finalize 状态');
  const errorNode = nodeWithProp(tree, 'data-step-error', 'write');
  assert.ok(errorNode, 'nextStep 推进后写页步骤仍必须显示 actionError');
  assert.equal(nodeTexts(errorNode).join(''), '已有批次在运行，稍后再试', 'actionError 文案必须可见');
  const card = allNodesOf(tree).find((node) => node.props && node.props['data-step'] === 'write');
  assert.ok(card, '写页步骤卡片必须仍存在');
  assert.equal(allNodesOf(card).includes(errorNode), true, 'actionError 必须在对应步骤卡片内部');
  assert.ok(nodeWithProp(tree, 'data-step-detail', 'write'), '写页步骤必须保持展开（expanded 含 actionMessage）');
});

test('面板 §2.7：峰时点主按钮先 window.confirm（固定文案含配置页数），确认后带 force:true 重发；取消则零请求', async () => {
  const peakStatus = writeReadyStatus({
    offPeak: false,
    nextOffPeakAt: '2026-12-16T10:00:00.000Z',
    batchConfig: { pages: 4, maxCalls: 12, consecutiveFailures: 2, dailyCap: 60 },
    dailyCap: 60,
    todayCalls: 3,
  });
  {
    const runtime = hookRuntime();
    const messages = [];
    mountPipelinePanel(runtime, { confirm(message) { messages.push(message); return true; } });
    const harness = pipelineHarness({ status: peakStatus });
    try {
      await withFetch(harness.fetchFn, async () => {
        const tree = await settleUntil(runtime, (frame) => {
          const button = primaryButton(frame);
          return Boolean(button) && nodeTexts(button).join('') === '写下一批（4 页）';
        });
        primaryButton(tree).props.onClick();
        await settleUntil(runtime, () => harness.calls.some((call) => call.url === '/dsh-lore/pipeline/step'));
      });
    } finally {
      runtime.unmount();
    }
    assert.equal(messages.length, 1, '峰时必须恰好弹出一次确认');
    assert.match(messages[0], /现在是高峰时段（DeepSeek 价格约为闲时的 2 倍）/, '峰时确认文案固定');
    assert.match(messages[0], /仍要现在写这一批（4 页）吗？/, '确认文案中的页数来自 batchConfig.pages');
    const stepCall = harness.calls.find((call) => call.url === '/dsh-lore/pipeline/step');
    assert.ok(stepCall, '确认后必须 POST step');
    assert.equal(stepCall.init.method, 'POST');
    assert.deepEqual(JSON.parse(stepCall.init.body), { repo: harness.repo.loreDir, step: 'write', force: true });
  }
  {
    const runtime = hookRuntime();
    const messages = [];
    mountPipelinePanel(runtime, { confirm(message) { messages.push(message); return false; } });
    const harness = pipelineHarness({ status: peakStatus });
    try {
      await withFetch(harness.fetchFn, async () => {
        const tree = await settleUntil(runtime, (frame) => {
          const button = primaryButton(frame);
          return Boolean(button) && nodeTexts(button).join('') === '写下一批（4 页）';
        });
        primaryButton(tree).props.onClick();
        await runtime.settle();
        await new Promise((done) => setTimeout(done, 10));
        await runtime.settle();
      });
    } finally {
      runtime.unmount();
    }
    assert.equal(messages.length, 1);
    assert.equal(harness.calls.some((call) => call.url === '/dsh-lore/pipeline/step'), false, '取消确认后不得发 step 请求');
  }
  {
    const capStatus = writeReadyStatus({ todayCalls: 60, dailyCap: 60 });
    const runtime = hookRuntime();
    const messages = [];
    mountPipelinePanel(runtime, { confirm(message) { messages.push(message); return true; } });
    const harness = pipelineHarness({ status: capStatus });
    try {
      await withFetch(harness.fetchFn, async () => {
        const tree = await settleUntil(runtime, (frame) => {
          const button = primaryButton(frame);
          return Boolean(button) && nodeTexts(button).join('') === '写下一批（5 页）';
        });
        primaryButton(tree).props.onClick();
        await settleUntil(runtime, () => harness.calls.some((call) => call.url === '/dsh-lore/pipeline/step'));
      });
    } finally {
      runtime.unmount();
    }
    assert.equal(messages.length, 1);
    assert.match(messages[0], /今天已达调用上限/, '日上限确认文案');
    const stepCall = harness.calls.find((call) => call.url === '/dsh-lore/pipeline/step');
    assert.ok(stepCall);
    assert.equal(JSON.parse(stepCall.init.body).force, true);
  }
});

test('面板 §2.7：面板打开期间按 pipelinePollMs 轮询 GET /dsh-lore/pipeline?repo=…，卸载后停止（清理定时器）', async () => {
  const runtime = hookRuntime();
  mountPipelinePanel(runtime, undefined, { pipelinePollMs: 15 });
  const harness = pipelineHarness({ status: defaultPipelineStatus() });
  let unmounted = false;
  try {
    await withFetch(harness.fetchFn, async () => {
      await settleUntil(runtime, pipelineReady);
      await new Promise((done) => setTimeout(done, 80));
      const before = harness.pipelineCalls();
      assert.ok(before >= 2, '面板打开期间必须反复轮询（实际 ' + before + ' 次）');
      const pipelineCall = harness.calls.find((call) => call.url.indexOf('/dsh-lore/pipeline?') === 0);
      assert.ok(pipelineCall.url.includes('repo=' + encodeURIComponent(harness.repo.loreDir)), '轮询带 repo 查询参数');
      runtime.unmount();
      unmounted = true;
      await new Promise((done) => setTimeout(done, 90));
      assert.equal(harness.pipelineCalls(), before, '卸载后必须清掉轮询定时器，不再发请求');
    });
  } finally {
    if (!unmounted) runtime.unmount();
  }
});

test('面板 §2.7：轮询连续失败 ≥2 次 → 卡片标「状态已过期（读取失败）」且主按钮禁用，不基于旧状态发动作；恢复成功后清除', async () => {
  const runtime = hookRuntime();
  mountPipelinePanel(runtime, undefined, { pipelinePollMs: 15 });
  const status = writeReadyStatus();
  let failing = false;
  let failures = 0;
  const harness = pipelineHarness({
    status,
    pollStatus: () => {
      if (failing) {
        failures += 1;
        throw new Error('连接中断');
      }
      return status;
    },
  });
  try {
    await withFetch(harness.fetchFn, async () => {
      // 首轮成功 → 主按钮可点（写下一批）
      let tree = await settleUntil(runtime, (frame) => {
        const button = primaryButton(frame);
        return Boolean(button) && nodeTexts(button).join('') === '写下一批（5 页）';
      });
      assert.equal(primaryButton(tree).props.disabled, false, '首轮成功后主按钮可用');

      // 首轮成功断言稳定通过后再打开失败开关 → 之后的轮询连续失败 → 两次失败后显示过期提示并禁用主按钮
      failing = true;
      tree = await settleUntil(runtime, (frame) => {
        const toggle = pipelineToggle(frame);
        return Boolean(toggle) && toggle.props['data-lore-pipeline-stale'] === '1';
      }, { attempts: 100, waitMs: 30 });
      assert.match(nodeTexts(pipelineToggle(tree)).join(''), /状态已过期/, '收起时顶栏开关也要暴露状态过期，不能静默');
      tree = await openPipelineDrawer(runtime, tree);
      assert.match(nodeTexts(tree).join('\n'), /状态已过期（读取失败）/, '连续失败后必须标状态已过期');
      assert.ok(failures >= 2, '过期提示出现前必须已连续失败至少 2 次（实际 ' + failures + ' 次）');
      assert.ok(nodeWithProp(tree, 'data-lore-pipeline-stale', '1'), '过期错误节点带 data-lore-pipeline-stale');
      const staleButton = primaryButton(tree);
      assert.ok(staleButton);
      assert.equal(staleButton.props.disabled, true, '过期时主按钮必须禁用');
      staleButton.props.onClick();
      await runtime.settle();
      await new Promise((done) => setTimeout(done, 20));
      assert.equal(harness.calls.some((call) => call.url === '/dsh-lore/pipeline/step'), false, '过期状态不得发 step 动作');

      // 恢复成功后：过期标注清除、主按钮重新可用
      failing = false;
      tree = await settleUntil(runtime, (frame) => {
        const button = primaryButton(frame);
        return Boolean(button) && button.props.disabled === false
          && nodeTexts(frame).join('\n').indexOf('状态已过期') < 0;
      }, { attempts: 100, waitMs: 30 });
      assert.equal(primaryButton(tree).props.disabled, false, '恢复成功后主按钮重新可用');
      assert.equal(nodeTexts(tree).join('\n').indexOf('状态已过期'), -1, '恢复成功后过期标注清除');
    });
  } finally {
    runtime.unmount();
  }
});

test('面板 §2.7：⋯「刷新 stale」展开待写清单并保留排队改写，「收起写页」收起（不再调旧 sync/run）', async () => {
  const plan = {
    worklist: [{ page: 'lib/a.js', reason: 'source-changed', ai: true }],
    ai: 1, mechanical: 0, blocked: [], issues: [],
  };
  const runtime = hookRuntime();
  mountPipelinePanel(runtime);
  const harness = pipelineHarness({ status: defaultPipelineStatus(), plan });
  try {
    await withFetch(harness.fetchFn, async () => {
      let tree = await settleUntil(runtime, (frame) => Boolean(primaryButton(frame)));
      buttonByText(tree, '⋯').props.onClick();
      tree = await runtime.settle();
      buttonByText(tree, '刷新 stale').props.onClick();
      tree = await settleUntil(runtime, (frame) => nodeTexts(frame).join('\n').indexOf('lib/a.js') >= 0);
      assert.ok(nodeWithProp(tree, 'data-lore-write-panel', '1'), '「刷新 stale」应展开待写清单面板');
      assert.match(nodeTexts(tree).join('\n'), /source-changed/, 'stale 清单必须显示原因');
      const input = nodesOf(tree, 'input')[0];
      assert.ok(input, '每页必须有改写要求输入框');
      input.props.onChange({ target: { value: '讲清调度' } });
      tree = await runtime.settle();
      const queue = nodesOf(tree, 'button').find((button) => nodeTexts(button).join('') === '排队改写');
      assert.ok(queue, '每页必须有「排队改写」');
      queue.props.onClick();
      await settleUntil(runtime, () => harness.calls.some((call) => call.url === '/dsh-lore/sync/rewrite'));
      const rewriteCall = harness.calls.find((call) => call.url === '/dsh-lore/sync/rewrite');
      assert.deepEqual(JSON.parse(rewriteCall.init.body), {
        repo: harness.repo.loreDir, page: 'lib/a.js', instruction: '讲清调度',
      });
      tree = await runtime.settle();
      buttonByText(tree, '⋯').props.onClick();
      tree = await runtime.settle();
      buttonByText(tree, '收起写页').props.onClick();
      tree = await runtime.settle();
      assert.equal(nodeWithProp(tree, 'data-lore-write-panel', '1'), undefined, '「收起写页」应隐藏待写清单');
      assert.equal(harness.calls.some((call) => call.url === '/dsh-lore/sync/run'), false, '旧跑写手入口不再被调用');
    });
  } finally {
    runtime.unmount();
  }
});

// ---------------------------------------------------------------------------
// t-90（计划 §7.44）：sync plan 的完整 JSON 走 --out 临时文件，stdout 只收小回执
// ---------------------------------------------------------------------------
const T90_LORE = join(process.cwd(), 't90-fake-repo', '.lore');
const T90_REPO = { name: 'demo', loreDir: T90_LORE };

function syncFakeChild({ stdout = '', stderr = '', code = 0, pid = 9100 } = {}) {
  const child = new EventEmitter();
  child.pid = pid;
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.killed = false;
  child.kill = () => { child.killed = true; };
  child.unref = () => {};
  setImmediate(() => {
    if (stdout) child.stdout.emit('data', stdout);
    if (stderr) child.stderr.emit('data', stderr);
    child.emit('exit', code, null);
    child.emit('close', code, null);
  });
  return child;
}

function t90Options(extra = {}) {
  const files = { 'repos.json': JSON.stringify([T90_REPO]), 'servers.json': '[]' };
  return {
    reposPath: 'repos.json',
    serversPath: 'servers.json',
    readFile: (path) => {
      if (Object.prototype.hasOwnProperty.call(files, path)) return files[path];
      throw Object.assign(new Error('ENOENT: ' + path), { code: 'ENOENT' });
    },
    planCache: new Map(),
    ...extra,
  };
}

async function callT90Plan(options) {
  const res = fakeRes();
  await handleSyncRoute({ method: 'GET', url: SYNC_PLAN_ROUTE_PATH + '?repo=demo', headers: {} }, res, options);
  return res;
}

function outPathOf(args) {
  const i = args.indexOf('--out');
  assert.ok(i >= 0, '子进程 args 必须含 --out');
  const outPath = args[i + 1];
  assert.equal(typeof outPath, 'string');
  assert.ok(outPath.length > 0);
  return outPath;
}

test('t-90 sync/plan：>300 KiB 完整 plan 经 --out 文件解析成功（763 项，不经 stdout 截断）', async () => {
  const worklist = Array.from({ length: 763 }, (_, i) => {
    const id = 'lib/module-' + String(i).padStart(3, '0') + '.js';
    return {
      page: id, module: id, path: 'component/lib__module-' + String(i).padStart(3, '0') + '.js.md',
      sources: [id], reason: 'new', ai: true, prior_exists: false, stale: null,
      detail: 'x'.repeat(400),
    };
  });
  const bigPlan = { map: { modules: 763 }, worklist, fresh: 0, ai: 763, mechanical: 0, blocked: [], issues: [] };
  const bigText = JSON.stringify(bigPlan);
  assert.ok(Buffer.byteLength(bigText) > 300 * 1024, '夹具必须 >300 KiB（超过 256 KiB 子进程输出上限）');
  assert.ok(Buffer.byteLength(bigText) > MAX_CHILD_OUTPUT_BYTES);
  let seenArgs = null;
  let outPath = null;
  const spawnFn = (cmd, args) => {
    seenArgs = args;
    outPath = outPathOf(args);
    writeFileSync(outPath, bigText + '\n');
    // stdout 只有一行小回执（远小于上限）。
    return syncFakeChild({ stdout: JSON.stringify({ out: outPath, worklist: 763, ai: 763 }) });
  };
  const res = await callT90Plan(t90Options({ spawnFn }));
  assert.equal(res.statusCode, 200, JSON.stringify(res.json()).slice(0, 300));
  const payload = res.json();
  assert.equal(payload.worklist.length, 763);
  assert.equal(payload.ai, 763);
  assert.equal(payload.worklist[0].page, 'lib/module-000.js');
  assert.equal(payload.worklist[762].detail.length, 400);
  assert.equal(seenArgs[1], 'plan');
  assert.equal(existsSync(outPath), false, '调用结束后临时文件必须已删除');
});

test('t-90 sync/plan：args 含 --out 与 os.tmpdir() 下唯一临时路径；调用后临时文件不存在', async () => {
  const seen = [];
  const spawnFn = (cmd, args) => {
    const outPath = outPathOf(args);
    seen.push({ args: [...args], outPath });
    // 旧引擎行为：不写文件，stdout 小 plan JSON → 走回落也能成功。
    return syncFakeChild({ stdout: JSON.stringify({ worklist: [], ai: 0 }) });
  };
  const first = await callT90Plan(t90Options({ spawnFn }));
  assert.equal(first.statusCode, 200);
  assert.deepEqual(first.json(), { worklist: [], ai: 0 });
  const second = await callT90Plan(t90Options({ spawnFn }));
  assert.equal(second.statusCode, 200);
  assert.equal(seen.length, 2, '每次 plan 各 spawn 一次');
  for (const call of seen) {
    assert.deepEqual(call.args.slice(1, 3), ['plan', T90_LORE]);
    assert.equal(call.args[3], '--out');
    assert.equal(dirname(resolve(call.outPath)), resolve(tmpdir()), '临时文件必须在 os.tmpdir() 下');
    assert.equal(existsSync(call.outPath), false, '调用结束后临时文件不存在');
  }
  assert.notEqual(seen[0].outPath, seen[1].outPath, '临时文件名必须唯一（含随机段）');
  assert.match(basename(seen[0].outPath), new RegExp('^dsh-lore-sync-plan-' + process.pid + '-'));
});

test('t-90 sync/plan：--out 文件没生成或不是合法 JSON → 回落解析 stdout（老引擎兼容）', async () => {
  const noFile = t90Options({
    spawnFn: () => syncFakeChild({ stdout: JSON.stringify({ worklist: [{ page: 'lib/a.js', ai: true }], ai: 1 }) }),
  });
  const a = await callT90Plan(noFile);
  assert.equal(a.statusCode, 200);
  assert.equal(a.json().worklist.length, 1);

  let badOut = null;
  const badFile = t90Options({
    spawnFn: (cmd, args) => {
      badOut = outPathOf(args);
      writeFileSync(badOut, '{not json');
      return syncFakeChild({ stdout: JSON.stringify({ worklist: [], ai: 0, source: 'stdout-fallback' }) });
    },
  });
  const b = await callT90Plan(badFile);
  assert.equal(b.statusCode, 200);
  assert.equal(b.json().source, 'stdout-fallback');
  assert.equal(existsSync(badOut), false, '坏文件也必须在 finally 里删掉');
});

test('t-90 sync/plan：--out 文件与 stdout 都不可用 → 502 人话报错（保留「不是 JSON」与截断提示）', async () => {
  let out1 = null;
  const smallBad = t90Options({
    spawnFn: (cmd, args) => {
      out1 = outPathOf(args);
      writeFileSync(out1, '{broken');
      return syncFakeChild({ stdout: 'not json at all' });
    },
  });
  const a = await callT90Plan(smallBad);
  assert.equal(a.statusCode, 502);
  assert.match(a.json().error, /sync plan 的输出不是 JSON/);
  assert.match(a.json().error, /not json at all/);
  assert.equal(existsSync(out1), false, '失败路径也必须清理临时文件');

  let out2 = null;
  const bloated = 'x'.repeat(MAX_CHILD_OUTPUT_BYTES + 4096);
  const bigBad = t90Options({
    spawnFn: (cmd, args) => {
      out2 = outPathOf(args);
      return syncFakeChild({ stdout: bloated });
    },
  });
  const b = await callT90Plan(bigBad);
  assert.equal(b.statusCode, 502);
  assert.match(b.json().error, /sync plan 的输出不是 JSON/);
  assert.match(b.json().error, /超过上限被截断/);
  assert.match(b.json().error, /256 KiB/);
  assert.equal(existsSync(out2), false, '失败路径也必须清理临时文件');
});
