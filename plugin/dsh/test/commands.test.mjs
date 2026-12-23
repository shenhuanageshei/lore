// plugin/dsh/test/commands.test.mjs —— DSH 斜杠命令（/lore、/lore-sync、/lore-stop、/lore-ask）
// 与常驻 agent 路线指引。零真实网络/零真实注册表：fetch 与 ctx 全部注入假实现。
import test from 'node:test';
import assert from 'node:assert/strict';
import { apply } from '../lib/index.mjs';
import {
  registerLoreCommands, registerLorePromptSection,
  LORE_COMMAND_NAMES, LORE_PROMPT_SECTION_NAME,
} from '../lib/commands.mjs';
import { LORE_OFFICIAL_ROUTE_RULE, LORE_AGENT_GUIDANCE, LORE_COMMAND_GUIDE } from '../lib/policy.mjs';
import { makeLoreTools } from '../lib/tools.mjs';
import { REPOS_ROUTE_PATH, START_ROUTE_PATH, PIPELINE_ROUTE_PATH, PIPELINE_STEP_ROUTE_PATH, PIPELINE_STOP_ROUTE_PATH } from '../lib/panel-route.mjs';

const REPO_ROOT = 'D:/workspace/demo-repo';
const REPO_LORE = REPO_ROOT + '/.lore';
const REPO = { name: 'demo', loreDir: REPO_LORE, running: true, port: 7122, url: 'http://127.0.0.1:7122/site/' };
const DSH_COMMAND_NAME = /^[a-z][a-z0-9_-]*$/u; // 与 @deepseek-ai/dsh-commands 的 parseCommand 同式

function invocation(rawInput = '', cwd = REPO_ROOT) {
  return { rawInput, agent: { session: { header: { cwd } } }, signal: new AbortController().signal, attachments: [] };
}

function fakeFetch(routes) {
  const calls = [];
  const fn = async (url, init = {}) => {
    const parsed = new URL(url);
    const method = String(init.method || 'GET').toUpperCase();
    const body = init.body ? JSON.parse(init.body) : undefined;
    calls.push({ url, path: parsed.pathname, search: parsed.search, method, body, headers: Object.assign({}, init.headers) });
    const key = method + ' ' + parsed.pathname;
    let route = routes[key];
    if (route === undefined) throw new Error('unexpected fetch: ' + key);
    if (typeof route === 'function') route = await route({ url: parsed, body, init });
    if (Array.isArray(route)) route = route.length > 0 ? route.shift() : (() => { throw new Error('route exhausted: ' + key); })();
    if (typeof route === 'function') route = await route({ url: parsed, body, init });
    const status = Number.isSafeInteger(route.status) ? route.status : 200;
    return {
      ok: status >= 200 && status < 300,
      status,
      async text() { return typeof route.body === 'string' ? route.body : JSON.stringify(route.body); },
    };
  };
  fn.calls = calls;
  return fn;
}

function commandsHarness(options = {}) {
  const registered = [];
  const disposed = [];
  const commandCtx = {
    commands: { register(definition) { registered.push(definition); return () => disposed.push(definition.name); } },
    webServer: { port: options.port || 43123 },
    get(name) { return name === 'webServer' ? this.webServer : undefined; },
  };
  const disposers = registerLoreCommands(commandCtx, options);
  const byName = new Map(registered.map(def => ['/' + def.name, def]));
  return { registered, disposers, disposed, byName, run: (slash, rawInput, cwd) => byName.get(slash).handler(invocation(rawInput, cwd)) };
}

function applyCtx({ withCommands = true, withPrompt = true } = {}) {
  const tools = [];
  const commands = [];
  const sections = [];
  const routes = [];
  const disposed = [];
  const ctx = {
    tools: { register(tool) { tools.push(tool); } },
    webServer: { port: 43123, register(options) { routes.push(options); return () => {}; } },
    get(name) { return this[name]; },
    inject(deps, callback) {
      if (deps.includes('commands') && !withCommands) return { dispose() {} };
      if (deps.includes('systemPrompt') && !withPrompt) return { dispose() {} };
      callback(this);
      return { dispose() { disposed.push(deps.join(',')); } };
    },
  };
  if (withCommands) ctx.commands = { register(definition) { commands.push(definition); return () => disposed.push('/' + definition.name); } };
  if (withPrompt) ctx.systemPrompt = { getSectionOrder(name) { return name === 'MCP_SERVERS' ? 3110 : 0; }, section(definition) { sections.push(definition); return () => disposed.push('section:' + definition.name); } };
  return { ctx, tools, commands, sections, routes, disposed };
}

test('DSH 能力锁定：四条命令名都满足 dsh-commands 的 /^[a-z][a-z0-9_-]*$/（冒号不是合法命令名字符）', () => {
  assert.deepEqual([...LORE_COMMAND_NAMES], ['lore', 'lore-sync', 'lore-stop', 'lore-ask']);
  for (const name of LORE_COMMAND_NAMES) assert.match(name, DSH_COMMAND_NAME, name + ' 必须是合法 DSH 命令名');
  assert.equal(DSH_COMMAND_NAME.test('lore:sync'), false, 'Claude Code 的 lore:sync 不能被 DSH 注册，必须映射成 lore-sync');
});

test('apply：通过可选 commands / systemPrompt 服务注册四条命令与常驻路线指引；缺服务时不告警不阻断', () => {
  const harness = applyCtx();
  const warns = []; const original = console.warn; console.warn = (...args) => warns.push(args.map(String).join(' '));
  let dispose;
  try { dispose = apply(harness.ctx); } finally { console.warn = original; }
  assert.deepEqual(warns, []);
  assert.equal(harness.tools.length, 8);
  assert.equal(harness.routes.length, 11);
  assert.deepEqual(harness.commands.map(def => def.name), ['lore', 'lore-sync', 'lore-stop', 'lore-ask']);
  for (const def of harness.commands) {
    assert.match(def.name, DSH_COMMAND_NAME);
    assert.equal(typeof def.description, 'string');
    assert.ok(def.description.length > 0);
    assert.equal(typeof def.handler, 'function');
  }
  assert.equal(harness.sections.length, 1);
  const section = harness.sections[0];
  assert.equal(section.name, LORE_PROMPT_SECTION_NAME);
  assert.equal(section.order, 3120);
  assert.equal(section.interpolate, false);
  assert.equal(section.text, LORE_AGENT_GUIDANCE);
  assert.match(section.text, /官方生成路线/);
  assert.match(section.text, /~\/\.dsh\/\.credentials\.yaml/);
  assert.match(section.text, /禁止自写脚本/);
  assert.match(section.text, /禁止迁移 \.lore 目录/);
  assert.match(section.retirement, /不得读取凭据/);
  dispose();
  assert.ok(harness.disposed.includes('section:' + LORE_PROMPT_SECTION_NAME), 'disposer 必须释放 prompt section');
  assert.ok(harness.disposed.includes('/lore-sync'), 'disposer 必须释放命令注册');
  assert.ok(harness.disposed.some(x => x === 'commands'), 'disposer 必须释放 commands 子 fiber');
  assert.ok(harness.disposed.some(x => x === 'systemPrompt'), 'disposer 必须释放 systemPrompt 子 fiber');

  const noOptional = applyCtx({ withCommands: false, withPrompt: false });
  const warns2 = []; console.warn = (...args) => warns2.push(args.map(String).join(' '));
  try { dispose = apply(noOptional.ctx); } finally { console.warn = original; }
  assert.deepEqual(warns2, [], '缺 commands/systemPrompt 的宿主静默跳过可选能力');
  assert.equal(noOptional.tools.length, 8);
  assert.equal(noOptional.commands.length, 0);
  assert.equal(noOptional.sections.length, 0);
  dispose();
});

test('工具描述：八个 lore_* 工具都携带官方生成路线红线（单一文案源 policy.mjs）', () => {
  const tools = makeLoreTools({ reposPath: 'C:/__no_such_repos__.json' });
  assert.equal(tools.length, 8);
  for (const tool of tools) {
    assert.ok(tool.description.includes(LORE_OFFICIAL_ROUTE_RULE), tool.name + ' 描述缺官方路线红线');
    assert.match(tool.description, /~\/\.dsh\/\.credentials\.yaml/);
    assert.match(tool.description, /禁止自写脚本绕过生成器/);
    assert.match(tool.description, /禁止迁移 \.lore 目录/);
  }
});

test('/lore help：返回命令映射与红线（含冒号不可注册的说明）', async () => {
  const h = commandsHarness({ port: 43123, fetchFn: fakeFetch({}) });
  const r = await h.run('/lore', 'help');
  assert.equal(r.kind, 'success');
  assert.equal(r.text, LORE_COMMAND_GUIDE);
  assert.match(r.text, /\/lore-sync/);
  assert.match(r.text, /\/lore:sync/);
  assert.match(r.text, /禁止读取/);
});

test('/lore：经插件桥 GET /dsh-lore/repos 与 /dsh-lore/pipeline 读取状态并格式化', async () => {
  const fetchFn = fakeFetch({
    ['GET ' + REPOS_ROUTE_PATH]: { body: { repos: [REPO] } },
    ['GET ' + PIPELINE_ROUTE_PATH]: { body: {
      version: 1, stage: 'write', nextStep: 'write',
      stepsEffective: { map: { status: 'done' }, glossary: { status: 'done' }, plan: { status: 'done' }, write: { status: 'running' }, finalize: { status: 'todo' }, home: { status: 'todo' } },
      batch: { kind: 'write', status: 'running', pages: ['a', 'b'], done: 1, failed: 0, calls: 1 },
      remainingAi: 3, todayCalls: 2, dailyCap: 60, writer: 'dsh', offPeak: true,
    } },
  });
  const h = commandsHarness({ port: 43123, fetchFn });
  const r = await h.run('/lore', '', REPO_ROOT + '/src/nested');
  assert.equal(r.kind, 'success', r.text);
  assert.match(r.text, /demo/);
  assert.match(r.text, /下一步：write/);
  assert.match(r.text, /写页=running/);
  assert.match(r.text, /批次：write \/ running · 完成 1\/2 · 失败 0 · 调用 1/);
  assert.match(r.text, /待写 AI 页：3/);
  assert.match(r.text, /今日调用：2 \/ 60/);
  assert.match(r.text, /写手：dsh/);
  assert.match(r.text, /时段：闲时/);
  assert.equal(fetchFn.calls.length, 2);
  assert.equal(fetchFn.calls[0].method, 'GET');
  assert.equal(fetchFn.calls[0].path, REPOS_ROUTE_PATH);
  assert.equal(fetchFn.calls[1].method, 'GET');
  assert.equal(fetchFn.calls[1].path, PIPELINE_ROUTE_PATH);
  assert.equal(fetchFn.calls[1].search, '?repo=demo&loreDir=' + encodeURIComponent(REPO_LORE));
});

test('/lore：仓未运行时只读报告状态，不自动启动、不写库', async () => {
  const fetchFn = fakeFetch({ ['GET ' + REPOS_ROUTE_PATH]: { body: { repos: [{ ...REPO, running: false, port: null, url: null }] } } });
  const h = commandsHarness({ port: 43123, fetchFn });
  const r = await h.run('/lore', '', REPO_ROOT);
  assert.equal(r.kind, 'success', r.text);
  assert.match(r.text, /wiki 服务未运行/);
  assert.equal(fetchFn.calls.length, 1);
  assert.equal(fetchFn.calls[0].path, REPOS_ROUTE_PATH);
});

test('/lore-sync：向官方插件桥 POST /dsh-lore/pipeline/step（带 repo/loreDir，不带 force 默认）', async () => {
  const fetchFn = fakeFetch({
    ['GET ' + REPOS_ROUTE_PATH]: { body: { repos: [REPO] } },
    ['POST ' + PIPELINE_STEP_ROUTE_PATH]: { body: { ok: true, started: true, step: 'write' } },
  });
  const h = commandsHarness({ port: 43123, fetchFn });
  const r = await h.run('/lore-sync', '', REPO_ROOT);
  assert.equal(r.kind, 'success', r.text);
  assert.match(r.text, /已通过官方流水线启动步骤「write」/);
  assert.match(r.text, /写手与时段\/预算闸由设置页配置决定/);
  const step = fetchFn.calls.find(c => c.path === PIPELINE_STEP_ROUTE_PATH);
  assert.ok(step, '必须调用官方 /dsh-lore/pipeline/step 代理');
  assert.equal(step.method, 'POST');
  assert.equal(step.headers['content-type'], 'application/json');
  assert.deepEqual(step.body, { repo: 'demo', loreDir: REPO_LORE });
  assert.equal(fetchFn.calls.some(c => c.path.includes('/api/pipeline')), false, '命令不得绕过插件桥直连引擎');
  assert.equal(fetchFn.calls.some(c => c.path.includes('/sync/')), false, '命令不得调用旧 sync 路由/脚本');
});

test('/lore-sync force：透传 force:true；非 AI 步骤同步完成时给出完成文案', async () => {
  const fetchFn = fakeFetch({
    ['GET ' + REPOS_ROUTE_PATH]: { body: { repos: [REPO] } },
    ['POST ' + PIPELINE_STEP_ROUTE_PATH]: { body: { ok: true, started: false, step: 'finalize', summary: '已收尾 2 页' } },
  });
  const h = commandsHarness({ port: 43123, fetchFn });
  const r = await h.run('/lore-sync', 'force', REPO_ROOT);
  assert.equal(r.kind, 'success', r.text);
  assert.match(r.text, /步骤「finalize」已执行完成：已收尾 2 页/);
  assert.deepEqual(fetchFn.calls.find(c => c.path === PIPELINE_STEP_ROUTE_PATH).body, { repo: 'demo', loreDir: REPO_LORE, force: true });
});

test('/lore-sync：官方闸拒绝（peak/daily-cap/busy）返回错误并保留官方 message + force 提示', async () => {
  const fetchFn = fakeFetch({
    ['GET ' + REPOS_ROUTE_PATH]: { body: { repos: [REPO] } },
    ['POST ' + PIPELINE_STEP_ROUTE_PATH]: { body: { ok: false, reason: 'peak', step: 'write', message: '现在是高峰时段，本次未调用写手', nextOffPeakAt: '2026-12-23T10:00:00.000Z' } },
  });
  const h = commandsHarness({ port: 43123, fetchFn });
  const r = await h.run('/lore-sync', '', REPO_ROOT);
  assert.equal(r.kind, 'error');
  assert.match(r.text, /现在是高峰时段，本次未调用写手/);
  assert.match(r.text, /\/lore-sync force/);
  assert.match(r.text, /会消耗调用额度/);
});

test('/lore-sync：代理返回 not-running → 经官方 /dsh-lore/start 自动启动后重试一次 step', async () => {
  const stepReplies = [
    { body: { ok: false, reason: 'not-running', error: '该仓的 wiki 服务没有在运行' } },
    { body: { ok: true, started: true, step: 'write' } },
  ];
  const fetchFn = fakeFetch({
    ['GET ' + REPOS_ROUTE_PATH]: { body: { repos: [{ ...REPO, running: false, port: null, url: null }] } },
    ['POST ' + PIPELINE_STEP_ROUTE_PATH]: stepReplies,
    ['POST ' + START_ROUTE_PATH]: { body: { running: true, port: 7122, url: 'http://127.0.0.1:7122/site/' } },
  });
  const h = commandsHarness({ port: 43123, fetchFn });
  const r = await h.run('/lore-sync', '', REPO_ROOT);
  assert.equal(r.kind, 'success', r.text);
  assert.deepEqual(fetchFn.calls.map(c => c.method + ' ' + c.path), [
    'GET ' + REPOS_ROUTE_PATH,
    'POST ' + PIPELINE_STEP_ROUTE_PATH,
    'POST ' + START_ROUTE_PATH,
    'POST ' + PIPELINE_STEP_ROUTE_PATH,
  ]);
  const start = fetchFn.calls.find(c => c.path === START_ROUTE_PATH);
  assert.deepEqual(start.body, { repo: 'demo', loreDir: REPO_LORE });
  assert.equal(fetchFn.calls.filter(c => c.path === PIPELINE_STEP_ROUTE_PATH).length, 2);
});

test('/lore-sync：自动启动失败 → 报错且不重试 step', async () => {
  const fetchFn = fakeFetch({
    ['GET ' + REPOS_ROUTE_PATH]: { body: { repos: [{ ...REPO, running: false, port: null, url: null }] } },
    ['POST ' + PIPELINE_STEP_ROUTE_PATH]: { body: { ok: false, reason: 'not-running', error: '未运行' } },
    ['POST ' + START_ROUTE_PATH]: { body: { running: false, error: '启动超时' } },
  });
  const h = commandsHarness({ port: 43123, fetchFn });
  const r = await h.run('/lore-sync', '', REPO_ROOT);
  assert.equal(r.kind, 'error');
  assert.match(r.text, /自动启动该仓 wiki 失败：启动超时/);
  assert.equal(fetchFn.calls.filter(c => c.path === PIPELINE_STEP_ROUTE_PATH).length, 1);
});

test('/lore-stop：POST /dsh-lore/pipeline/stop 并回报 stopRequested', async () => {
  const fetchFn = fakeFetch({
    ['GET ' + REPOS_ROUTE_PATH]: { body: { repos: [REPO] } },
    ['POST ' + PIPELINE_STOP_ROUTE_PATH]: { body: { ok: true, stopRequested: true } },
  });
  const h = commandsHarness({ port: 43123, fetchFn });
  const r = await h.run('/lore-stop', '', REPO_ROOT);
  assert.equal(r.kind, 'success', r.text);
  assert.match(r.text, /已请求停止当前流水线任务/);
  assert.deepEqual(fetchFn.calls.find(c => c.path === PIPELINE_STOP_ROUTE_PATH).body, { repo: 'demo', loreDir: REPO_LORE });
});

test('/lore-ask：只读检索（注入 askPayload）并格式化命中；空 query 报错', async () => {
  const seen = [];
  const h = commandsHarness({
    resolveTarget: ({ cwd }) => { seen.push(cwd); return { loreDir: REPO_LORE }; },
    ask: (loreDir, args) => {
      seen.push(loreDir, args.query);
      return {
        hits: Array.from({ length: 8 }, (_, i) => ({ id: 'page:component/demo' + i, title: 'Demo 组件 ' + i, axis: 'component', slice: '第一行\n第二行', score: 10 - i })),
        hint: '还有提示',
      };
    },
  });
  const empty = await h.run('/lore-ask', '   ', REPO_ROOT);
  assert.equal(empty.kind, 'error');
  assert.match(empty.text, /需要问题/);
  assert.deepEqual(seen, []);
  const r = await h.run('/lore-ask', '如何生成 wiki', REPO_ROOT + '/sub');
  assert.equal(r.kind, 'success', r.text);
  assert.match(r.text, /8 条命中/);
  assert.match(r.text, /1\. Demo 组件 0 \[component\] — page:component\/demo0/);
  assert.match(r.text, /第一行 第二行/);
  assert.match(r.text, /另有 2 条未列出/);
  assert.match(r.text, /还有提示/);
  assert.match(r.text, /只读检索结果/);
  assert.deepEqual(seen, [REPO_ROOT + '/sub', REPO_LORE, '如何生成 wiki']);
});

test('/lore-ask：数据源缺失给出可操作错误；无命中时提示先 /lore-sync', async () => {
  const h = commandsHarness({
    resolveTarget: () => ({ error: 'repo-missing', candidates: [], staleCount: 0 }),
    ask: () => { throw new Error('should not ask'); },
  });
  const r = await h.run('/lore-ask', 'M3', REPO_ROOT);
  assert.equal(r.kind, 'error');
  assert.match(r.text, /\/lore-ask：/);
  const h2 = commandsHarness({ resolveTarget: () => ({ loreDir: REPO_LORE }), ask: () => ({ notice: '先跑 lore map', hits: [] }) });
  const r2 = await h2.run('/lore-ask', 'M3', REPO_ROOT);
  assert.equal(r2.kind, 'success', r2.text);
  assert.match(r2.text, /没有命中（先跑 lore map）/);
  assert.match(r2.text, /\/lore-sync/);
});

test('registerLorePromptSection：正确调用 systemPrompt.section 并返回 disposer', () => {
  const calls = [];
  const sp = {
    getSectionOrder(name) { calls.push(['order', name]); return 3110; },
    section(definition) { calls.push(['section', definition]); return () => { calls.push(['dispose']); }; },
  };
  const dispose = registerLorePromptSection(sp);
  assert.equal(typeof dispose, 'function');
  assert.deepEqual(calls[0], ['order', 'MCP_SERVERS']);
  assert.equal(calls[1][0], 'section');
  const def = calls[1][1];
  assert.equal(def.name, 'lore:generation-route');
  assert.equal(def.order, 3120);
  assert.equal(def.text, LORE_AGENT_GUIDANCE);
  dispose();
  assert.deepEqual(calls[2], ['dispose']);
  assert.equal(registerLorePromptSection(null), null);
});
