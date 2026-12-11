// plugin/dsh/test/panel-route.test.mjs —— S1 看板端点（计划 §7.21）的纯函数 + 路由 + 装配用例。
//
// 零网络：fake req/res + 注入 readFile（不读真实 ~/.lore，不监听端口）。
// 覆盖：
//   · buildReposView：关联命中 / running 判活 / 未运行 url=null / 注册表空 / 坏输入不抛；
//   · handleReposRoute：GET 200 / POST 405 / 文件缺失按空表无 note / 坏注册表 200+逐注册表 note /
//     非本路径 404；
//   · apply：inject 含 webServer、注册一次前缀路由、服务缺失只 warn 不阻断、重复 apply 幂等。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  buildReposView, handleReposRoute, REGISTRY_UNREADABLE_NOTES, REPOS_ROUTE_PATH,
} from '../lib/panel-route.mjs';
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

// —— 装配面：apply 注册一次路由，且服务缺失不阻断八个工具 ——

function fakeApplyCtx({ routeThrows = false } = {}) {
  const tools = [];
  const routes = [];
  const state = { disposed: 0, effects: 0 };
  return {
    tools,
    routes,
    state,
    ctx: {
      tools: {
        register(tool) { tools.push(tool); },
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

test('apply：注册八个工具 + 恰好一条 /dsh-lore/repos 前缀路由', () => {
  const { ctx, tools, routes } = fakeApplyCtx();
  const warns = captureWarn(() => apply(ctx));
  assert.deepEqual(warns, []);
  assert.equal(tools.length, 8);
  assert.equal(routes.length, 1);
  assert.equal(routes[0].kind, 'prefix');
  assert.equal(routes[0].path, REPOS_ROUTE_PATH);
  assert.equal(typeof routes[0].handler, 'function');
});

test('apply：webServer 缺失 → 恰一行 warn，八个工具照常注册', () => {
  const tools = [];
  const ctx = { tools: { register(tool) { tools.push(tool); } } };
  const warns = captureWarn(() => apply(ctx));
  assert.equal(warns.length, 1);
  assert.match(warns[0], /webServer/);
  assert.equal(tools.length, 8, '服务缺失不得阻断八个工具');
});

test('apply：webServer.register 抛错 → 一行 warn，工具照常', () => {
  const { ctx, tools } = fakeApplyCtx({ routeThrows: true });
  const warns = captureWarn(() => apply(ctx));
  assert.equal(warns.length, 1);
  assert.match(warns[0], /注册失败/);
  assert.equal(tools.length, 8);
});

test('apply：重复 apply 同一个 ctx → 不重复注册（工具 8 / 路由 1 / effect 1）', () => {
  const { ctx, tools, routes, state } = fakeApplyCtx();
  const first = captureWarn(() => apply(ctx));
  assert.deepEqual(first, []);
  const dispose = apply(ctx);
  assert.equal(typeof dispose, 'function');
  assert.equal(tools.length, 8, '重复 apply 不得出现十六个工具');
  assert.equal(routes.length, 1, '重复 apply 不得出现两条路由');
  assert.equal(state.effects, 1);
});

test('apply：返回的 disposer 释放路由一次（幂等）', () => {
  const { ctx, state } = fakeApplyCtx();
  let dispose = null;
  const warns = captureWarn(() => { dispose = apply(ctx); });
  assert.deepEqual(warns, []);
  assert.equal(typeof dispose, 'function');
  dispose();
  dispose();
  assert.equal(state.disposed, 1);
});

// 热重载（t-58 收口）：dispose 必须摘掉 WeakMap 条目，否则同一 ctx 上「释放后重新 apply」会拿到
// 已释放的 disposer 直接返回——工具与路由都不重建（插件看起来还在，实际已死）。
test('apply：释放后同一 ctx 重新 apply → 工具与路由重新注册（未释放时仍幂等）', () => {
  const { ctx, tools, routes, state } = fakeApplyCtx();
  const first = apply(ctx);
  assert.equal(tools.length, 8);
  assert.equal(routes.length, 1);
  // 未释放：重复 apply 仍幂等（既有断言语义不变）
  assert.equal(apply(ctx), first);
  assert.equal(tools.length, 8, '未释放时重复 apply 不得出现十六个工具');
  assert.equal(routes.length, 1, '未释放时重复 apply 不得出现两条路由');

  first();
  assert.equal(state.disposed, 1, '释放时路由 disposer 被调用');

  const second = apply(ctx);
  assert.notEqual(second, first, '释放后必须产生新的 disposer');
  assert.equal(tools.length, 16, '释放后重新 apply 必须重新注册八个工具');
  assert.equal(routes.length, 2, '释放后重新 apply 必须重新挂载路由');
  assert.equal(state.effects, 2, '两次装配各注册一次清理器');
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
