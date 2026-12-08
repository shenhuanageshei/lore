// test/hostadapter.test.js —— lib/hostadapter.js 的窄契约（t-29 S2）。
// 覆盖：注册成功且 name / inputSchema / handler 正确 / 宿主面缺失恰一行 warn 且不抛 /
//       register 抛错降级为 registered:false / 卸载后工具表回到注册前且重复卸载幂等 /
//       两个新模块零写盘（写盘探针断言零调用，且探针自带「能捕获写盘」的自检）。
// 纪律：只对窄约定面 host.tools.register({ name, description, inputSchema, handler }) 编程，
//       fake host 就是这个面，不假装知道宿主内部结构。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
// 注意：这里**不**静态 import node:fs —— 原因见下面的探针装配顺序。
import { join } from 'node:path';
import { tmpdir } from 'node:os';

// ---- 写盘探针（装配顺序是正确性的一部分） ----------------------------------
// 事实（Node 24 实测）：node:fs 的 ESM 命名空间是**进程级只建一次**的，其具名绑定在
// 命名空间创建那一刻把 CJS exports 上的属性值快照下来；此后再改写 node:fs 上的函数，
// 已经建好的命名空间看不到（实测 calls = 0）。
// 由此推出唯一可行的顺序，本文件严格照此执行：
//   ① createRequire 拿到 CJS exports 并装计数包装（此时**还没有**人 import 过 node:fs）；
//   ② 这时才第一次 import node:fs（本文件与 lib/ 共用同一命名空间，绑定 = 包装）；
//   ③ 最后动态 import 被测模块。
// 反过来写（先 import node:fs 再打补丁）探针恒为零调用，是**假测试**——本项目首版就踩了。
const fsModule = createRequire(import.meta.url)('node:fs');

const WRITE_FNS = [
  'writeFileSync', 'appendFileSync', 'mkdirSync', 'mkdtempSync', 'rmSync', 'rmdirSync',
  'unlinkSync', 'renameSync', 'copyFileSync', 'cpSync', 'createWriteStream', 'openSync',
  'writeSync', 'truncateSync', 'chmodSync', 'symlinkSync', 'linkSync', 'utimesSync',
];

const writeCalls = [];
for (const name of WRITE_FNS) {
  const original = fsModule[name];
  if (typeof original !== 'function') continue;
  fsModule[name] = function probedWrite(...args) {
    writeCalls.push({ name, target: String(args[0]) });
    return original.apply(fsModule, args);
  };
}

// ② 探针装好后才第一次 import node:fs：本文件与 lib/ 拿到的绑定都是计数包装。
const { mkdtempSync, writeFileSync, readdirSync, rmSync } = await import('node:fs');

// ③ 最后才加载被测模块。
const { registerLoreGraph, unregisterLoreGraph, LORE_GRAPH_TOOL_NAME } = await import('../lib/hostadapter.js');
const { buildGraphPayload } = await import('../lib/loregraph.js');

// 只统计「本次窗口内」的写盘调用（窗口是同步的：单线程下不会有别人的代码插进来）。
function withWriteProbe(fn) {
  const start = writeCalls.length;
  const value = fn();
  return { value, calls: writeCalls.slice(start) };
}

// ---- 计数用的 console.warn（注入式，只数「恰好一行」） ------------------------
function captureWarn(fn) {
  const messages = [];
  const original = console.warn;
  console.warn = (...args) => { messages.push(args.map(String).join(' ')); };
  try {
    return { value: fn(), messages };
  } finally {
    console.warn = original;
  }
}

// ---- 夹具 -------------------------------------------------------------------
function tmpLore() {
  const dir = mkdtempSync(join(tmpdir(), 'lore-graph-host-'));
  writeFileSync(join(dir, 'map.json'), JSON.stringify({
    generated: { at: 'T' },
    modules: [
      { id: 'lib/a.js', layer: 0, layerName: '入口层', fanIn: 0, fanOut: 1, sources: ['lib/a.js'], upstream: [], downstream: ['lib/b.js'] },
      { id: 'lib/b.js', layer: 1, layerName: '基础层', fanIn: 1, fanOut: 0, sources: ['lib/b.js'], upstream: ['lib/a.js'], downstream: [] },
    ],
    edges: [{ from: 'lib/a.js', to: 'lib/b.js', kind: 'import' }],
    tour: [{ step: 1, module: 'lib/a.js', why: '从这里读' }],
    entryPoints: [],
    unresolved: [],
  }), 'utf8');
  return dir;
}

// fake host：只有窄约定面 tools.register / tools.unregister，工具表用 Map 记录。
function fakeHost({ registerImpl } = {}) {
  const table = new Map();
  const tools = {
    register(spec) {
      if (typeof registerImpl === 'function') return registerImpl.call(this, spec, table);
      if (!spec || typeof spec.name !== 'string') throw new Error('bad spec');
      table.set(spec.name, spec);
      return { dispose: () => { table.delete(spec.name); } };
    },
    unregister(name) { table.delete(name); },
  };
  return { host: { tools }, table };
}

// ---- 用例 -------------------------------------------------------------------

test('hostadapter: 写盘探针自检 —— 探针必须真的能捕获写盘（否则「零调用」什么也证明不了）', async () => {
  const probeTarget = join(tmpdir(), '__lore_graph_probe_selfcheck.txt');
  const mod = await import('data:text/javascript,import%20%7B%20writeFileSync%20%7D%20from%20%22node%3Afs%22%3Bexport%20function%20write(p)%20%7B%20writeFileSync(p%2C%20%22x%22)%3B%20%7D');
  try {
    const { calls } = withWriteProbe(() => mod.write(probeTarget));
    assert.equal(calls.length, 1, '探针失效：一次真实写盘应当被计到 1 次（实际 ' + calls.length + '）');
    assert.equal(calls[0].name, 'writeFileSync');
  } finally {
    rmSync(probeTarget, { force: true });       // 本文件的 rmSync 在打补丁前绑定，不会计入探针
  }
});

test('hostadapter: 注册成功 —— name / 可选 module / handler 返回图载荷', () => {
  const dir = tmpLore();
  try {
    const { host, table } = fakeHost();
    const { value: handle, messages } = captureWarn(() => registerLoreGraph(host, { loreDir: dir }));
    assert.equal(handle.registered, true);
    assert.equal(messages.length, 0, '成功注册不该有 warn');
    assert.equal(table.size, 1);
    assert.equal(typeof handle.dispose, 'function');

    const spec = table.get('lore_graph');
    assert.equal(spec.name, 'lore_graph');
    assert.equal(LORE_GRAPH_TOOL_NAME, 'lore_graph');
    assert.equal(spec.inputSchema.type, 'object');
    assert.equal(spec.inputSchema.properties.module.type, 'string');
    assert.ok(!(spec.inputSchema.required ?? []).includes('module'), 'module 必须是可选参数');
    assert.equal(typeof spec.description, 'string');
    assert.ok(spec.description.length > 0);

    // handler 就是 buildGraphPayload 的转调：全图与单模块两种语义都要一致
    assert.deepEqual(spec.handler({}), buildGraphPayload(dir));
    assert.deepEqual(spec.handler({ module: 'lib/a.js' }), buildGraphPayload(dir, { module: 'lib/a.js' }));
    assert.equal(spec.handler({ module: 'lib/a.js' }).id, 'lib/a.js');
    // 输入错误不被吞：未知模块从 handler 抛出，由宿主报 isError
    assert.throws(() => spec.handler({ module: 'lib/nope.js' }), /unknown module/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('hostadapter: 宿主面缺失 —— 恰好一行 warn、registered:false、不抛错（装配不阻断）', () => {
  const dir = tmpLore();
  try {
    for (const host of [{}, null, undefined, { tools: {} }, { tools: { register: 'not-a-function' } }]) {
      const { value: handle, messages } = captureWarn(() => registerLoreGraph(host, { loreDir: dir }));
      assert.equal(handle.registered, false);
      assert.equal(handle.reason, 'host-surface-missing');
      assert.equal(handle.dispose, null);
      assert.equal(messages.length, 1, '必须是恰好一行 warn，实际 ' + messages.length);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('hostadapter: register 抛错 → 捕获、恰好一行 warn、reason=register-threw、不抛到调用方', () => {
  const dir = tmpLore();
  try {
    const { host, table } = fakeHost({ registerImpl: () => { throw new Error('boom from host'); } });
    const { value: handle, messages } = captureWarn(() => registerLoreGraph(host, { loreDir: dir }));
    assert.equal(handle.registered, false);
    assert.equal(handle.reason, 'register-threw');
    assert.equal(handle.dispose, null);
    assert.equal(messages.length, 1);
    assert.ok(messages[0].includes('boom from host'), 'warn 要带宿主抛错原因，便于排查');
    assert.equal(table.size, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('hostadapter: 卸载后工具表回到注册前；重复卸载幂等，不抛', () => {
  const dir = tmpLore();
  try {
    const { host, table } = fakeHost();
    const before = table.size;
    const handle = registerLoreGraph(host, { loreDir: dir });
    assert.equal(table.has('lore_graph'), true);
    assert.equal(unregisterLoreGraph(handle), true);
    assert.equal(table.size, before, '卸载后工具表必须回到注册前');
    assert.equal(table.has('lore_graph'), false);
    assert.equal(unregisterLoreGraph(handle), false, '第二次是安全的空操作');
    assert.doesNotThrow(() => unregisterLoreGraph(handle));
    assert.equal(unregisterLoreGraph(null), false);
    assert.equal(unregisterLoreGraph({ registered: true, dispose: null }), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('hostadapter: 注册返回值不带 dispose 时，用宿主 tools.unregister(name) 兜底（§7.10）', () => {
  const dir = tmpLore();
  try {
    const { host, table } = fakeHost({ registerImpl: (spec, t) => { t.set(spec.name, spec); } });
    const handle = registerLoreGraph(host, { loreDir: dir });
    assert.equal(handle.registered, true);
    assert.equal(typeof handle.dispose, 'function');
    assert.equal(table.has('lore_graph'), true);
    assert.equal(unregisterLoreGraph(handle), true);
    assert.equal(table.size, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('hostadapter: 只读 —— 两个新模块零写盘（写盘探针零调用）', () => {
  const dir = tmpLore();
  try {
    const { host, table } = fakeHost();
    const handle = registerLoreGraph(host, { loreDir: dir });
    const spec = table.get('lore_graph');
    const before = readdirSync(dir).sort();

    const full = withWriteProbe(() => spec.handler({}));
    assert.deepEqual(full.calls, [], 'handler 全图查询不得写盘：' + JSON.stringify(full.calls));
    assert.ok(Array.isArray(full.value.modules));

    const single = withWriteProbe(() => spec.handler({ module: 'lib/a.js' }));
    assert.deepEqual(single.calls, [], 'handler 单模块查询不得写盘：' + JSON.stringify(single.calls));

    const direct = withWriteProbe(() => buildGraphPayload(dir));
    assert.deepEqual(direct.calls, [], 'buildGraphPayload 直接调用不得写盘：' + JSON.stringify(direct.calls));

    assert.deepEqual(readdirSync(dir).sort(), before, '.lore 目录里不该多出任何文件');
    unregisterLoreGraph(handle);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
