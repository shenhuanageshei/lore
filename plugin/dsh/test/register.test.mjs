// plugin/dsh/test/register.test.mjs —— 插件注册面（假 ctx）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { apply, inject, name } from '../lib/index.mjs';
import {
  LLM_MODELS_ROUTE_PATH, REPOS_ROUTE_PATH, START_ROUTE_PATH, WRITE_ROUTE_PATH,
} from '../lib/panel-route.mjs';

const EIGHT = ['lore_ask', 'lore_context', 'lore_glossary', 'lore_graph', 'lore_impact', 'lore_map', 'lore_page', 'lore_tour'];

function fakeCtx({ throwOn = null } = {}) {
  const registered = [];
  return {
    registered,
    ctx: {
      tools: {
        register(tool) {
          if (throwOn && tool.name === throwOn) throw new Error('name collision: ' + tool.name);
          // 抄宿主 ToolsService.register 的**真实**入参校验（DSH 源码原文）：output 必须是对象且
          // render 是函数。真机 2026-12-12 踩过：漏声明 output 时八个工具全被这条拒掉，而插件的
          // 逐工具 try/catch 把它吞成一行 warn —— 面板与路由都正常、新会话零 lore_* 工具。
          if (tool.output === void 0 || typeof tool.output !== 'object'
            || typeof tool.output.render !== 'function'
            || (tool.output.presentationMeta !== void 0 && typeof tool.output.presentationMeta !== 'function')) {
            throw new TypeError(`tool "${tool.name}" must declare output { schema, render, presentationMeta? }`);
          }
          // 紧随其后的另一条宿主硬校验：assertSupportedJsonSchema(output.schema) —— schema 必须是一个
          // JSON Schema 对象（undefined / null / 非对象同样在注册期抛错，即「缺 schema 也红」）。
          if (tool.output.schema === void 0 || tool.output.schema === null || typeof tool.output.schema !== 'object') {
            throw new TypeError(`tool "${tool.name}" output.schema must be a schema object`);
          }
          registered.push(tool);
        },
      },
      // 计划 §7.21：inject 追加 webServer；假 ctx 必须有它，否则「正常注册」会多一行缺失 warn。
      webServer: { register() { return () => {}; } },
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

test('插件契约：name / inject=[tools, webServer] / apply(ctx)', () => {
  assert.equal(typeof name, 'string');
  assert.ok(name.length > 0);
  assert.deepEqual(inject, ['tools', 'webServer'], '计划 §7.21：看板端点需要 webServer 服务');
  assert.equal(typeof apply, 'function');
});

// —— 自报名 = cordis patch 的 id（计划 §7.28 / t-67）——
// 为什么必须一致：Cordis 以 patch 里的 `id` 作为插件实例身份；模块自报 `name` 与之不一致时，
// 宿主「按插件名聚合工具」那一步就查不到本插件（真机现象正是：面板与 /dsh-lore/* 路由都在，工具零个）。
// 本仓 patch 的 id 是 `lore`——不是包名 `@dsh-external/dsh-lore`，也不是旧的自报名 `dsh-lore`。
function patchPluginId() {
  const text = readFileSync(new URL('../cordis.patch.yml', import.meta.url), 'utf8');
  for (const raw of text.split(/\r?\n/)) {
    // 容忍 `- id: x`（列表项，本仓写法）与 `id: x`（映射键）两种形态；值可带单/双引号。
    const match = raw.replace(/^\s*-\s*/, '').match(/^id:\s*(['"]?)([^'"\s#]+)\1\s*(?:#.*)?$/);
    if (match) return match[2];
  }
  assert.fail('plugin/dsh/cordis.patch.yml 里没有可解析的 `id:`（计划 §7.24 要求 patch 必须含 id）');
}

test('自报名必须等于 cordis patch 的 id（§7.28 / t-67）：改回 dsh-lore 必须红', () => {
  assert.equal(
    name,
    patchPluginId(),
    'export const name 必须与 plugin/dsh/cordis.patch.yml 的 id 一致，否则宿主按 id 聚合工具时查不到本插件',
  );
});

test('假 ctx：注册出**恰好八个**工具，名字与描述齐全', () => {
  const { ctx, registered } = fakeCtx();
  const warns = captureWarn(() => apply(ctx));
  assert.deepEqual(warns, [], '正常注册不该有 warn');
  assert.equal(registered.length, 8);
  assert.deepEqual(registered.map(t => t.name).sort(), EIGHT);
  for (const tool of registered) {
    assert.equal(typeof tool.description, 'string');
    assert.ok(tool.description.length > 0, tool.name + ' 缺描述');
    assert.equal(typeof tool.parameters, 'object');
    assert.equal(tool.parameters.type, 'object');
    assert.equal(typeof tool.execute, 'function');
  }
});

test('宿主契约：八个工具的 execute 声明为 async（调用返回 Promise）', () => {
  const { ctx, registered } = fakeCtx();
  apply(ctx);
  assert.equal(registered.length, 8);
  for (const tool of registered) {
    const ret = tool.execute({}, {});
    assert.equal(typeof ret?.then, 'function', tool.name + ' 的 execute 必须返回 Promise（宿主契约为 async execute）');
  }
});

// 宿主契约（2026-12-12 真机翻车后补，计划 §7.29 / t-68）：output 是 ToolsService.register 的**硬前置**——
// 缺 output.schema 或 output.render（非函数）时宿主直接 TypeError，八个工具**一个都注册不上**；失败被
// 逐工具 try/catch 吞成一行 warn，只在 /dsh-lore/selfcheck 里可见，会话侧表现就是「零 lore_* 工具」。
// 缺任一项必红的两道闸：① fakeCtx 的 register 抄了宿主那条入参校验（少了 output 连注册都进不来，
// 上面「恰好八个」等用例随之变红）；② 下面这条逐工具断言 output 的两件套形状与 render 的实际产物。
// 锁的是**行为**不是文案：schema 恒 string（工具面恒返回文本），render 把返回文本原样装成**一片** text 块。
test('宿主契约：八个工具都声明 output（schema + render 函数，render 出纯文本）', () => {
  const { ctx, registered } = fakeCtx();
  apply(ctx);
  assert.equal(registered.length, 8);
  assert.deepEqual(registered.map(t => t.name).sort(), EIGHT, '八个工具必须全部注册成功（缺 output 会被宿主拒掉）');
  for (const tool of registered) {
    assert.ok(tool.output !== undefined && typeof tool.output === 'object', tool.name + ' 缺 output 对象');
    assert.equal(
      typeof tool.output.schema, 'object',
      tool.name + ' 缺 output.schema（宿主契约要求 { type: \'string\' }）',
    );
    assert.equal(
      tool.output.schema?.type, 'string',
      tool.name + ' 的 output.schema 必须是 { type: \'string\' }（工具面恒返回文本）',
    );
    assert.equal(
      typeof tool.output.render, 'function',
      tool.name + ' 的 output.render 必须是函数（宿主 register 硬校验 typeof render === \'function\'）',
    );
    assert.deepEqual(
      tool.output.render(null, 'x'),
      [{ type: 'text', text: 'x' }],
      tool.name + ' 的 render 必须把返回文本包成一片 { type: \'text\' } content block',
    );
  }
});

// t-63（🔵，真 bug）：旧实现 tools 缺失时**提前 return**，于是看板端点（当时是 /dsh-lore/repos 与
// /dsh-lore/start；§7.27 起又加了 /dsh-lore/selfcheck）也一起消失——与文件头「八个工具与其余端点
// 都不受牵连」矛盾；而且早退不写
// APPLIED，重复 apply 会重复 warn。下面三条锁住修复后的语义。
test('宿主工具面缺失：一行 tools warn，看板端点**照常注册**（端点不依赖 tools）', () => {
  for (const tools of [undefined, {}, { register: 'nope' }]) {
    const routes = [];
    const ctx = { webServer: { register(options) { routes.push(options); return () => {}; } } };
    if (tools !== undefined) ctx.tools = tools;
    const warns = captureWarn(() => apply(ctx));
    assert.equal(warns.length, 1, '这里只该有「工具面缺失」那一行（webServer 在，不该多一行）');
    assert.match(warns[0], /dsh-lore/);
    assert.match(warns[0], /工具面缺失/);
    assert.equal(routes.length, 11, 't-63 / t-66 / t-72 / t-76 / t-77 + 流水线五端点：tools 缺失时看板端点仍必须注册');
  }
});

test('两条装配线各自缺服务：各一行 warn，互不阻断（null / undefined ctx 同样两条）', () => {
  for (const ctx of [null, undefined, {}]) {
    const warns = captureWarn(() => apply(ctx));
    assert.equal(warns.length, 2, '缺 tools 一行 + 缺 webServer 一行（各自点名，互不吞）');
    assert.match(warns[0], /工具面缺失/);
    assert.match(warns[1], /webServer/);
  }
});

test('幂等：tools 缺失时同一 ctx 重复 apply 只告警一次（早退路径也写 APPLIED）', () => {
  const routes = [];
  const ctx = { webServer: { register(options) { routes.push(options); return () => {}; } } };
  const first = captureWarn(() => apply(ctx));
  assert.equal(first.length, 1, '第一次 apply：一行 tools warn');
  const second = captureWarn(() => apply(ctx));
  assert.deepEqual(second, [], '第二次 apply 必须幂等命中，不得再 warn（旧 bug：重复 warn）');
  assert.equal(routes.length, 11, '幂等命中不得再次注册端点');
});

// 计划 §7.37-4 / t-77：模型清单端点必须**无条件**挂载——宿主没有 ctx.get（或 llm 服务不可用）时也照挂，
// 由端点自己回 {ok:false, reason:'no-llm'}。若把「有没有 provider 清单」这种运行期事实当装配期判据，
// 设置页在宿主没给 llm 时连失败原因都拿不到（路由 404，而不是可读的结构化失败）。
// 断的是**注册面集合**（含四条既有/新增路径）与「llm/models 恰一次」，不锁路由总数——总数由上面两条
// 既有用例各自锁住（6），这里跟着数量漂移会脆。
test('apply：端点注册面含 /dsh-lore/write 与 /dsh-lore/llm/models（宿主无 llm 也照挂，§7.37-4 / t-77）', () => {
  const hostShapes = [
    { label: '无 ctx.get', extra: {} },
    { label: 'ctx.get 返回 undefined', extra: { get: () => undefined } },
    { label: 'ctx.get 抛错', extra: { get: () => { throw new Error('no llm service'); } } },
  ];
  for (const { label, extra } of hostShapes) {
    const options = [];
    const ctx = Object.assign({
      webServer: { register(config) { options.push(config); return () => {}; } },
    }, extra);
    captureWarn(() => apply(ctx));
    const paths = options.map(o => o.path);
    for (const path of [REPOS_ROUTE_PATH, START_ROUTE_PATH, WRITE_ROUTE_PATH, LLM_MODELS_ROUTE_PATH]) {
      assert.ok(
        paths.includes(path),
        label + '：注册面必须含 ' + path + '（实得：' + paths.join(', ') + '）',
      );
    }
    const models = options.filter(o => o.path === LLM_MODELS_ROUTE_PATH);
    assert.equal(models.length, 1, label + '：llm/models 恰注册一次（重复 apply 由上面的幂等用例锁）');
    assert.equal(models[0].kind, 'exact', label + '：llm/models 是精确路由（不得用 prefix 吞掉 /dsh-lore/llm 下其它路径）');
    assert.equal(typeof models[0].handler, 'function', label + '：llm/models 必须有 handler');
  }
});

test('单个注册抛错：捕获 + 一行 warn，其余七个继续注册', () => {
  const { ctx, registered } = fakeCtx({ throwOn: 'lore_map' });
  const warns = captureWarn(() => apply(ctx));
  assert.equal(warns.length, 1);
  assert.match(warns[0], /lore_map/);
  assert.equal(registered.length, 7);
  assert.equal(registered.some(t => t.name === 'lore_map'), false);
});

// 计划 §7.32-A（t-72）：loreRoot **已启用**（工具体系第④档），不再走「本期忽略」告警；
// 其它未支持字段仍逐条报告，loreRoot 类型不对时给恰一行可诊断 warn（不静默吞）。
test('apply(ctx, config)：loreRoot 受支持（零告警）；未支持字段与错误类型逐条 warn 后忽略', () => {
  const { ctx, registered } = fakeCtx();
  const warns = captureWarn(() => apply(ctx, { loreRoot: 'G:/Code/lore' }));
  assert.deepEqual(warns, [], 'loreRoot 启用后不得再有告警（旧「本期忽略」文案已删）');
  assert.equal(registered.length, 8, '受支持的 config 字段不得阻断八个工具注册');

  // 类型不对：必须有一行可诊断 warn（不静默当没配置），且注册照常。
  const typed = fakeCtx();
  const typedWarns = captureWarn(() => apply(typed.ctx, { loreRoot: 42 }));
  assert.equal(typedWarns.length, 1);
  assert.match(typedWarns[0], /loreRoot/);
  assert.match(typedWarns[0], /字符串/);
  assert.equal(typed.registered.length, 8);

  // 其它未支持字段：一行整句报告（逐字段点名），注册照常。
  const other = fakeCtx();
  const otherWarns = captureWarn(() => apply(other.ctx, { nope: 1, alsoNope: 2 }));
  assert.equal(otherWarns.length, 1);
  assert.match(otherWarns[0], /nope/);
  assert.match(otherWarns[0], /alsoNope/);
  assert.match(otherWarns[0], /loreRoot/, '提示要写清受支持字段是 loreRoot');
  assert.equal(other.registered.length, 8);

  const clean = fakeCtx();
  const cleanWarns = captureWarn(() => apply(clean.ctx, {}));
  assert.deepEqual(cleanWarns, [], '空 config 不该有任何 warn');
  assert.equal(clean.registered.length, 8);
});
