// plugin/dsh/test/map-freshness.test.mjs —— t-69 / S2 地图过期兜底（计划 §7.30 设计 B）。
//
// 三态验收（由宿主跑 node --test "plugin/dsh/test/*.test.mjs"）：
//   ① sha 相同      → **零**重建子进程（5 秒缓存窗口内连 HEAD 都不再探）；
//   ② sha 不同      → **恰好一次**重建（并发单飞），且本次工具返回**新**地图；
//   ③ 重建失败/超时 → 照常返回**旧**地图、绝不抛错（工具调用永不因刷新失败而失败）；
//      其中 spawn **启动**抛错这条路径额外打**恰一行** warn（失败不静默，但仍不改工具结果）。
// 零真实子进程：execFn（git rev-parse HEAD）与 spawnFn（引擎重建）都注入假实现；
// 引擎根与参数形状照真实实现断言（node 直接执行 <引擎根>/lib/cli.js；shell:false；cwd=项目根）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createMapFreshnessGuard, makeLoreTools } from '../lib/tools.mjs';

const TEST_DIR = dirname(fileURLToPath(import.meta.url));
// 本测试文件在 plugin/dsh/test/ —— 往上三级是 lore 引擎仓库根（lib/cli.js 在那里）。
const ENGINE_ROOT = resolve(TEST_DIR, '..', '..', '..');

const execIn = (cwd) => ({ agent: { session: { header: { cwd } } } });
const byName = (tools) => Object.fromEntries(tools.map((tool) => [tool.name, tool]));

function writeMap(lore, { sha, modules }) {
  const map = {
    version: 5,
    generated: { at: '2026-12-11T00:00:00.000Z', sha, extractor: 'builtin-5', cache: { hit: 0, miss: 0, corrupt: false } },
    modules: modules.map((id) => ({ id, layer: 1, layerName: '基础层', fanIn: 0, fanOut: 0, extracted: true })),
    edges: [],
    tour: [],
    entryPoints: [],
    unresolved: [],
  };
  writeFileSync(join(lore, 'map.json'), JSON.stringify(map, null, 2) + '\n');
}

// 最小夹具仓：<root>/.lore/map.json（只造数据源，不造写盘目标）。
function repo({ sha = 'abc1234', modules = ['lib/old.js'] } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'dsh-lore-fresh-'));
  const lore = join(root, '.lore');
  mkdirSync(lore, { recursive: true });
  writeMap(lore, { sha, modules });
  return { root, lore, cleanup() { rmSync(root, { recursive: true, force: true }); } };
}

test('t-69 S2①：sha 相同 → 零重建子进程；5 秒窗口内不再探 HEAD', async () => {
  const fx = repo({ sha: 'abc1234' });
  try {
    let clock = 1000;
    const execCalls = [];
    const spawnCalls = [];
    const guard = createMapFreshnessGuard({
      now: () => clock,
      execFn: (cmd, args, options, callback) => {
        execCalls.push({ cmd, args, cwd: options.cwd });
        callback(null, 'abc1234deadbeefcafe\n');            // 全长 HEAD，地图里是短 sha
      },
      spawnFn: () => { spawnCalls.push('spawn'); throw new Error('sha 相同绝不该重建'); },
    });

    await guard.check(fx.lore);
    assert.deepEqual(spawnCalls, [], 'sha 相同 → 零重建子进程');
    assert.equal(execCalls.length, 1);
    assert.equal(execCalls[0].cmd, 'git');
    assert.deepEqual(execCalls[0].args, ['rev-parse', 'HEAD']);
    assert.equal(execCalls[0].cwd, fx.root, 'HEAD 在项目根上探（loreDir 的父目录）');

    await guard.check(fx.lore);
    assert.equal(execCalls.length, 1, '5 秒窗口内复用结果——连 HEAD 都不再探（这是缓存的意义）');
    assert.deepEqual(spawnCalls, []);

    clock += 5001;                                          // 窗口过期：重探 HEAD，仍然零重建
    await guard.check(fx.lore);
    assert.equal(execCalls.length, 2);
    assert.deepEqual(spawnCalls, []);
  } finally {
    fx.cleanup();
  }
});

test('t-69 S2②：sha 不同 → 恰好一次重建（并发单飞），本次调用返回新地图', async () => {
  const fx = repo({ sha: 'oldsha1', modules: ['lib/old.js'] });
  try {
    let spawnCount = 0;
    const spawnFn = (cmd, args, options) => {
      spawnCount += 1;
      assert.equal(cmd, process.execPath, 'Windows 用 node 直接执行脚本路径');
      assert.equal(options.shell, false, '绝不走 shell');
      assert.equal(options.cwd, fx.root, '引擎在项目根上重建（loreDir 的父目录）');
      assert.deepEqual(args.slice(1), ['map'], '引擎自己的 cli.js map verb');
      assert.equal(args[0], join(ENGINE_ROOT, 'lib', 'cli.js'), '引擎根沿用插件自身位置的既有解析（node 直接执行 <引擎根>/lib/cli.js）');
      // 模拟引擎成功：先把 map.json 换成新地图，再异步报 exit 0。
      writeMap(fx.lore, { sha: 'newsha2', modules: ['lib/new.js'] });
      const child = new EventEmitter();
      child.kill = () => {};
      setImmediate(() => child.emit('exit', 0));
      return child;
    };
    const guard = createMapFreshnessGuard({
      engineRoot: ENGINE_ROOT,
      spawnFn,
      execFn: (cmd, args, options, callback) => callback(null, 'newsha2ffff\n'),
    });
    const tools = byName(makeLoreTools({ mapFreshness: guard }));
    const exec = execIn(fx.root);

    const [first, second, third] = await Promise.all([
      tools.lore_map.execute({}, exec),
      tools.lore_map.execute({}, exec),
      tools.lore_map.execute({}, exec),
    ]);
    assert.equal(spawnCount, 1, '并发调用只跑一次重建（单飞）');
    for (const text of [first, second, third]) {
      const payload = JSON.parse(text);
      assert.deepEqual(payload.modules.map((m) => m.id), ['lib/new.js'], '成功重建后本次调用用新地图');
    }
    assert.equal(JSON.parse(third).generated.sha, 'newsha2');
  } finally {
    fx.cleanup();
  }
});

test('t-69 S2③：重建失败（exit 1）→ 返回旧地图、不抛错', async () => {
  const fx = repo({ sha: 'oldsha1', modules: ['lib/old.js'] });
  try {
    let spawnCount = 0;
    const guard = createMapFreshnessGuard({
      spawnFn: () => {
        spawnCount += 1;
        const child = new EventEmitter();
        child.kill = () => {};
        setImmediate(() => child.emit('exit', 1));
        return child;
      },
      execFn: (cmd, args, options, callback) => callback(null, 'newsha2ffff\n'),
    });
    const tools = byName(makeLoreTools({ mapFreshness: guard }));
    const text = await tools.lore_map.execute({}, execIn(fx.root));
    assert.equal(spawnCount, 1);
    assert.equal(typeof text, 'string');
    const payload = JSON.parse(text);                       // 不是错误文本：载荷照常可解析
    assert.deepEqual(payload.modules.map((m) => m.id), ['lib/old.js'], '失败 → 照常返回旧地图');
    assert.equal(payload.generated.sha, 'oldsha1');
  } finally {
    fx.cleanup();
  }
});

test('t-69 S2③：重建超时 → kill 子进程并返回旧地图、不抛错', async () => {
  const fx = repo({ sha: 'oldsha1', modules: ['lib/old.js'] });
  try {
    let killed = false;
    const guard = createMapFreshnessGuard({
      rebuildTimeoutMs: 20,
      spawnFn: () => {
        const child = new EventEmitter();
        child.kill = () => { killed = true; };              // 永不 emit exit：只能靠超时收场
        return child;
      },
      execFn: (cmd, args, options, callback) => callback(null, 'newsha2ffff\n'),
    });
    const tools = byName(makeLoreTools({ mapFreshness: guard }));
    const text = await tools.lore_map.execute({}, execIn(fx.root));
    assert.equal(killed, true, '超时必须 kill 子进程（不在后台留下挂死的重建）');
    assert.deepEqual(JSON.parse(text).modules.map((m) => m.id), ['lib/old.js']);
  } finally {
    fx.cleanup();
  }
});

test('t-69 S2③：spawn 同步抛错 → 恰一行 warn 且仍返回旧地图 / git 不可用 → 都不抛给工具', async () => {
  const fx = repo({ sha: 'oldsha1', modules: ['lib/old.js'] });
  try {
    // spawn 同步抛错（ENOENT / EMFILE 之类）：异常不再被静默吞掉——恰一行可诊断 warn（旧的「零日志」正是
    // t-69 缺陷藏身之处），但工具仍返回旧数据、仍不抛。
    const warns = [];
    const guard = createMapFreshnessGuard({
      spawnFn: () => { throw new Error('spawn ENOENT'); },
      execFn: (cmd, args, options, callback) => callback(null, 'newsha2ffff\n'),
      warn: (...args) => { warns.push(args.map(String).join(' ')); },
    });
    const tools = byName(makeLoreTools({ mapFreshness: guard }));
    const payload = JSON.parse(await tools.lore_map.execute({}, execIn(fx.root)));
    assert.deepEqual(payload.modules.map((m) => m.id), ['lib/old.js']);
    assert.equal(payload.generated.sha, 'oldsha1', '抛错 → 照常返回旧地图');
    assert.equal(warns.length, 1, '恰一行 warn（被吞的异常必须可见，但不让工具失败）');
    assert.match(warns[0], /地图重建子进程启动失败（返回旧地图）：spawn ENOENT/);

    // git 不可用（HEAD 探不出）→ 无从判断，零重建、照常返回旧地图
    let spawned = 0;
    const noGit = createMapFreshnessGuard({
      spawnFn: () => { spawned += 1; throw new Error('must not spawn'); },
      execFn: (cmd, args, options, callback) => callback(Object.assign(new Error('not a git repository'), { code: 1 }), ''),
    });
    const tools2 = byName(makeLoreTools({ mapFreshness: noGit }));
    await tools2.lore_map.execute({}, execIn(fx.root));
    assert.equal(spawned, 0);
  } finally {
    fx.cleanup();
  }
});

test('t-69 S2：守卫自身抛错（注入的假守卫）→ 工具仍返回载荷，恰一行 warn', async () => {
  const fx = repo({ sha: 'abc1234', modules: ['lib/old.js'] });
  try {
    const tools = byName(makeLoreTools({ mapFreshness: { check: async () => { throw new Error('guard boom'); } } }));
    const original = console.warn;
    const warns = [];
    console.warn = (...args) => { warns.push(args.map(String).join(' ')); };
    let text = null;
    try {
      text = await tools.lore_map.execute({}, execIn(fx.root));
    } finally {
      console.warn = original;
    }
    assert.deepEqual(JSON.parse(text).modules.map((m) => m.id), ['lib/old.js'], '刷新异常绝不让工具失败');
    assert.equal(warns.length, 1, '恰一行 warn（可诊断，但不失败）');
    assert.match(warns[0], /新鲜度检查异常/);
  } finally {
    fx.cleanup();
  }
});
