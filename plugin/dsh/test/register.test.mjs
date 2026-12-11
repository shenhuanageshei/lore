// plugin/dsh/test/register.test.mjs —— 插件注册面（假 ctx）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { apply, inject, name } from '../lib/index.mjs';

const EIGHT = ['lore_ask', 'lore_context', 'lore_glossary', 'lore_graph', 'lore_impact', 'lore_map', 'lore_page', 'lore_tour'];

function fakeCtx({ throwOn = null } = {}) {
  const registered = [];
  return {
    registered,
    ctx: {
      tools: {
        register(tool) {
          if (throwOn && tool.name === throwOn) throw new Error('name collision: ' + tool.name);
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

test('宿主面缺失：ctx.tools.register 不是函数 → 恰一行 warn、不抛错', () => {
  for (const ctx of [{}, { tools: {} }, { tools: { register: 'nope' } }, null, undefined]) {
    const warns = captureWarn(() => apply(ctx));
    assert.equal(warns.length, 1, '每次 apply 恰好一行 warn');
    assert.match(warns[0], /dsh-lore/);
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

test('apply(ctx, config)：config 本期不使用；未支持字段一行 warn 后忽略，注册照常', () => {
  const { ctx, registered } = fakeCtx();
  const warns = captureWarn(() => apply(ctx, { loreRoot: 'G:/Code/lore' }));
  assert.equal(warns.length, 1, '恰好一行 warn（不抛错、不重复）');
  assert.match(warns[0], /dsh-lore/);
  assert.match(warns[0], /loreRoot/, '提示要点名被忽略的字段');
  assert.match(warns[0], /忽略/);
  // 计划 §7.23.1：loreRoot 本期明确不启用，文案与 makeLoreTools 的形参告警同源（t-60 是延期台账）。
  assert.match(warns[0], /本期忽略 loreRoot/);
  assert.match(warns[0], /t-60/);
  assert.equal(registered.length, 8, '未支持的 config 字段不得阻断八个工具注册');

  const clean = fakeCtx();
  const cleanWarns = captureWarn(() => apply(clean.ctx, {}));
  assert.deepEqual(cleanWarns, [], '空 config 不该有任何 warn');
  assert.equal(clean.registered.length, 8);
});
