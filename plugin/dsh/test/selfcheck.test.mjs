// plugin/dsh/test/selfcheck.test.mjs —— t-66 自检端点 GET /dsh-lore/selfcheck（计划 §7.27）。
//
// 目的：真机「新会话没有 lore_* 工具，但面板与 /dsh-lore/repos 都在工作」时，靠这个端点的读数
// 区分三种故障面（宿主没给工具面 / 注册被拒 / 注册成功但宿主不可见），而不是翻读不到宿主日志。
//
// 覆盖（假 ctx，零网络 / 零真实注册表）：
//   · 全成功          → tools 全 ok、toolsService.registerType='function'、六条路由、插件信息齐全；
//   · 某工具 register 抛错 → 该条 ok:false 且**异常原文**保留，其余仍 ok，warn 环缓冲里也有原文；
//   · ctx.tools 缺失  → toolsService.present:false，tools 为空数组，自检端点仍注册；
//   · applyCount 每次 apply 调用都记账（含幂等命中）；
//   · buildSelfcheckPayload 形状归一（空状态诚实空值 / warnings 只留最近 20 条）；
//   · handleSelfcheckRoute 非 GET → 405（allow: GET），非本路径 → 404。
import test from 'node:test';
import assert from 'node:assert/strict';
import { isAbsolute } from 'node:path';
import { apply } from '../lib/index.mjs';
import {
  buildSelfcheckPayload, handleSelfcheckRoute,
  REPOS_ROUTE_PATH, START_ROUTE_PATH, SELFCHECK_ROUTE_PATH, SYNC_ROUTE_PATH, WRITE_ROUTE_PATH,
  LLM_MODELS_ROUTE_PATH, SELFCHECK_WARN_LIMIT,
  PIPELINE_ROUTE_PATH, PIPELINE_STEP_ROUTE_PATH, PIPELINE_SKIP_ROUTE_PATH,
  PIPELINE_STOP_ROUTE_PATH, PIPELINE_SCHEDULE_ROUTE_PATH,
} from '../lib/panel-route.mjs';

const EIGHT = ['lore_ask', 'lore_context', 'lore_glossary', 'lore_graph', 'lore_impact', 'lore_map', 'lore_page', 'lore_tour'];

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

function fakeCtx({ throwOn = null, withTools = true } = {}) {
  const tools = [];
  const routes = [];
  const ctx = {
    webServer: {
      register(options) { routes.push(options); return () => {}; },
    },
  };
  if (withTools) {
    ctx.tools = {
      register(tool) {
        if (throwOn && tool.name === throwOn) throw new Error('name collision: ' + tool.name);
        tools.push(tool);
      },
    };
  }
  return { ctx, tools, routes };
}

// 取出 webServer 实际收到的自检路由并跑一次 GET（走真实 handler，不直接调纯函数）。
function querySelfcheck(routes) {
  const route = routes.find((options) => options && options.path === SELFCHECK_ROUTE_PATH);
  assert.ok(route, '自检端点必须已注册到 webServer');
  const res = fakeRes();
  route.handler({ method: 'GET', url: SELFCHECK_ROUTE_PATH }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.headers['cache-control'], 'no-store');
  return res.json();
}

test('全成功：八个工具全 ok；toolsService.present=true / registerType=function；路由与插件信息齐全', () => {
  const { ctx, routes } = fakeCtx();
  apply(ctx);
  const payload = querySelfcheck(routes);

  // appliedAt 是 ISO 时间串（可解析），applyCount ≥ 1
  assert.equal(typeof payload.appliedAt, 'string');
  assert.equal(Number.isNaN(Date.parse(payload.appliedAt)), false, 'appliedAt 必须是可解析的 ISO 时间');
  assert.equal(Number.isSafeInteger(payload.applyCount), true);
  assert.ok(payload.applyCount >= 1);

  assert.equal(payload.tools.length, 8);
  assert.deepEqual(payload.tools.map((tool) => tool.name).sort(), EIGHT);
  for (const tool of payload.tools) {
    assert.equal(tool.ok, true, tool.name + ' 应注册成功');
    assert.equal(tool.error, null, tool.name + ' 成功时不该有 error');
  }

  assert.deepEqual(payload.toolsService, { present: true, registerType: 'function' });
  assert.deepEqual(payload.routes, [
    REPOS_ROUTE_PATH, START_ROUTE_PATH, SELFCHECK_ROUTE_PATH, SYNC_ROUTE_PATH, WRITE_ROUTE_PATH, LLM_MODELS_ROUTE_PATH,
    PIPELINE_ROUTE_PATH, PIPELINE_STEP_ROUTE_PATH, PIPELINE_SKIP_ROUTE_PATH, PIPELINE_STOP_ROUTE_PATH, PIPELINE_SCHEDULE_ROUTE_PATH,
  ]);

  assert.equal(payload.plugin.name, '@dsh-external/dsh-lore');
  assert.equal(typeof payload.plugin.version, 'string');
  assert.ok(payload.plugin.version.length > 0, '版本号取自本包 package.json（不编造）');
  assert.equal(typeof payload.plugin.entry, 'string');
  assert.equal(isAbsolute(payload.plugin.entry), true, '入口必须是绝对路径');
  assert.ok(payload.plugin.entry.endsWith('index.mjs'), payload.plugin.entry);

  assert.equal(Array.isArray(payload.warnings), true);
});

test('某工具 register 抛错：该条 ok:false 且保留异常原文，其余七个仍 ok（warn 环缓冲同步）', () => {
  const { ctx, routes } = fakeCtx({ throwOn: 'lore_map' });
  apply(ctx);
  const payload = querySelfcheck(routes);

  const bad = payload.tools.find((tool) => tool.name === 'lore_map');
  assert.ok(bad, '失败的工具也必须有条目（不许静默丢弃）');
  assert.equal(bad.ok, false);
  assert.match(bad.error, /name collision: lore_map/, 'error 必须是异常原文');

  assert.equal(payload.tools.filter((tool) => tool.ok).length, 7);
  assert.equal(payload.tools.filter((tool) => tool.ok === false).length, 1);
  assert.equal(payload.toolsService.present, true);

  // 逐工具 try/catch 的 console.warn 也进环形缓冲（宿主日志读不到时的第二份证据）
  assert.equal(
    payload.warnings.some((line) => line.includes('lore_map') && line.includes('name collision')),
    true,
    JSON.stringify(payload.warnings),
  );
});

test('ctx.tools 缺失：toolsService.present:false / registerType="undefined"；自检端点照常注册', () => {
  const { ctx, routes } = fakeCtx({ withTools: false });
  apply(ctx);
  const payload = querySelfcheck(routes);

  assert.deepEqual(payload.toolsService, { present: false, registerType: 'undefined' });
  assert.deepEqual(payload.tools, [], '没有工具面就没有可报告的注册结果（不编造失败条目）');
  assert.deepEqual(payload.routes, [
    REPOS_ROUTE_PATH, START_ROUTE_PATH, SELFCHECK_ROUTE_PATH, SYNC_ROUTE_PATH, WRITE_ROUTE_PATH, LLM_MODELS_ROUTE_PATH,
    PIPELINE_ROUTE_PATH, PIPELINE_STEP_ROUTE_PATH, PIPELINE_SKIP_ROUTE_PATH, PIPELINE_STOP_ROUTE_PATH, PIPELINE_SCHEDULE_ROUTE_PATH,
  ], '工具面缺失不影响看板路由（含流水线五端点）');
});

test('applyCount：每次 apply 调用都记账（含幂等命中）；appliedAt 同步刷新', () => {
  const { ctx, routes } = fakeCtx();
  apply(ctx);
  const first = querySelfcheck(routes);
  apply(ctx);   // 幂等命中：不重复装配，但「apply 被调用了一次」是事实
  const second = querySelfcheck(routes);
  assert.equal(second.applyCount, first.applyCount + 1);
  assert.equal(typeof second.appliedAt, 'string');
});

test('buildSelfcheckPayload：空状态给诚实空值；warnings 只留最近 20 条；坏条目跳过', () => {
  assert.deepEqual(buildSelfcheckPayload(), {
    appliedAt: null,
    applyCount: 0,
    tools: [],
    toolsService: { present: false, registerType: 'undefined' },
    routes: [],
    plugin: { name: null, version: null, entry: null },
    warnings: [],
    // 计划 §7.43 / S3：本进程没重启过 wiki → 诚实空数组（不补历史、不猜）。
    bridgeRestarts: [],
  });

  const many = Array.from({ length: SELFCHECK_WARN_LIMIT + 5 }, (_, i) => 'w' + i);
  const payload = buildSelfcheckPayload({
    appliedAt: '2026-12-12T00:00:00.000Z',
    applyCount: 2,
    warnings: many,
    tools: [{ name: 'a', ok: true }, { name: 'b', ok: false, error: 'boom' }, { nope: 1 }],
    routes: ['/x', 7],
    plugin: { name: 'p', version: 1, entry: '/p/index.mjs' },
  });
  assert.deepEqual(payload.warnings, many.slice(-SELFCHECK_WARN_LIMIT), '环形缓冲 = 省略最旧的');
  assert.equal(payload.warnings.length, SELFCHECK_WARN_LIMIT);
  assert.deepEqual(payload.tools, [
    { name: 'a', ok: true, error: null },
    { name: 'b', ok: false, error: 'boom' },
  ], '缺 name 的坏条目跳过；error 原文保留');
  assert.deepEqual(payload.routes, ['/x'], '非字符串路由跳过');
  assert.deepEqual(payload.plugin, { name: 'p', version: null, entry: '/p/index.mjs' }, '非字符串版本不给假值');

  const bad = buildSelfcheckPayload({ applyCount: -1, toolsService: { present: 'yes', registerType: 5 } });
  assert.equal(bad.applyCount, 0, '非法计数回落 0（不编造）');
  assert.deepEqual(bad.toolsService, { present: false, registerType: 'undefined' });
});

test('handleSelfcheckRoute：非 GET → 405（allow: GET）；非本路径 → 404', () => {
  const res = fakeRes();
  handleSelfcheckRoute({ method: 'POST', url: SELFCHECK_ROUTE_PATH }, res, { state: {} });
  assert.equal(res.statusCode, 405);
  assert.equal(res.headers.allow, 'GET');

  const miss = fakeRes();
  handleSelfcheckRoute({ method: 'GET', url: '/dsh-lore/selfcheck/extra' }, miss, { state: {} });
  assert.equal(miss.statusCode, 404);
  assert.deepEqual(miss.json(), { error: 'not found' });
});
