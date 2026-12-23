// test/server.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, existsSync, rmSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { writeSyncMode, readSyncMode, writeBudgetConfig } from '../lib/syncstate.js';
import { appendCost } from '../lib/cost.js';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer, createPortalServer, HOME_REFRESH_TTL_MS, homeRefreshKey, hostModelsUrl, parseWriterModels, parseMinimaxModels,
  askHits, clampAskLimit, buildAskPrompt, ASK_PROMPT_SLICE_BUDGET, ASK_NEEDS_WRITER_MESSAGE,
  ASK_EMPTY_ANSWER_MESSAGE } from '../server.js';
import {
  buildCrossRepoIndex, buildHomeModel, renderHomeFailureBanner, renderPageFailureBanner,
} from '../site/shell.mjs';
import { execFileSync } from 'node:child_process';
import net from 'node:net';
import { buildHomeMaterial, homeFailureKey, materialHash } from '../lib/homeseg.js';

function listen(server) {
  return new Promise(res => server.listen(0, '127.0.0.1', () => res(server.address().port)));
}

test('parseWriterModels: mcode JSON 后跟带 ANSI 的日志也能完整解析 configured custom_provider 模型', () => {
  const stdout = JSON.stringify({ minimaxModelSource: 'token_plan', providers: [
    { providerId: 'custom_provider:llmqax', models: [{ modelId: 'glm-5.3', displayName: 'GLM 5.3' }, { modelId: 'deepseek-v4-pro' }] },
    { providerId: 'minimax_oauth', models: [] },
  ] }) + '\n[2026-12-23T14:21:00.000Z] \u001b[32mINFO\u001b[39m: [] Subagent model rules reloaded {"ok":true}\n';
  assert.deepEqual(parseWriterModels(stdout), [
    { value: 'custom_provider:llmqax/glm-5.3', label: 'GLM 5.3' },
    { value: 'custom_provider:llmqax/deepseek-v4-pro', label: 'deepseek-v4-pro' },
  ]);
  assert.deepEqual(parseWriterModels('not json'), []);
  assert.deepEqual(parseWriterModels('{"providers":[]}'), []);
});


test('parseMinimaxModels: 同时解析内置 provider 与 custom_provider（mcode 冷启动/CLI 超时也能立即列全配置模型）', () => {
  const yaml = [
    'provider:',
    '  minimax:',
    '    models:',
    '      MiniMax-M4:',
    '        name: M4',
    'custom_provider:',
    '  llmqax:',
    '    options:',
    '      apiKey: should-not-leak',
    '    models:',
    '      glm-5.4:',
    '        name: GLM 5.4',
    '  deepseek:',
    '    models:',
    '      deepseek-v4-pro:',
    '        name: Pro',
    '',
  ].join('\n');
  assert.deepEqual(parseMinimaxModels(yaml), [
    { provider: 'minimax', model: 'MiniMax-M4' },
    { provider: 'custom_provider:llmqax', model: 'glm-5.4' },
    { provider: 'custom_provider:deepseek', model: 'deepseek-v4-pro' },
  ]);
});

test('serves a file with correct mime', async () => {
  const root = mkdtempSync(join(tmpdir(), 'lore-srv-'));
  mkdirSync(join(root, 'wiki'), { recursive: true });
  writeFileSync(join(root, 'wiki', '.manifest.json'), '{"ok":true}');
  const server = createServer(root);
  const port = await listen(server);
  try {
    const r = await fetch(`http://127.0.0.1:${port}/wiki/.manifest.json`);
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('content-type'), 'application/json');
    assert.deepEqual(await r.json(), { ok: true });
  } finally {
    server.close(); rmSync(root, { recursive: true, force: true });
  }
});

// The CLI binds a port handed to it by lib/serve.js start(). If that port was stolen in
// the findPort→bind TOCTOU window, listen() emits EADDRINUSE — which must exit cleanly with
// a diagnostic (start() detects the exit and re-rolls), not crash as an uncaught exception.
test('CLI: server.js exits cleanly with a diagnostic when the port is already taken', async () => {
  const root = mkdtempSync(join(tmpdir(), 'lore-bind-'));
  mkdirSync(join(root, 'site'), { recursive: true });
  writeFileSync(join(root, 'site', 'index.html'), 'ok');
  const squatter = net.createServer();
  const port = await new Promise(res => squatter.listen(0, '127.0.0.1', () => res(squatter.address().port)));
  let err = null;
  try {
    execFileSync('node', ['server.js', root, String(port)], { cwd: process.cwd(), stdio: 'pipe', timeout: 8000 });
  } catch (e) { err = e; }
  squatter.close();
  rmSync(root, { recursive: true, force: true });
  assert.notEqual(err, null);                            // non-zero exit, did not hang or bind
  assert.match(String(err.stderr), /failed to bind/i);  // clean message, not an uncaught EADDRINUSE stack
});

test('目录请求无尾斜杠 → 301 加斜杠（相对 import 解析基准）', async () => {
  const root = mkdtempSync(join(tmpdir(), 'lore-srv-'));
  mkdirSync(join(root, 'site'), { recursive: true });
  writeFileSync(join(root, 'site', 'index.html'), '<html></html>');
  const server = createServer(root);
  const port = await listen(server);
  try {
    const r = await fetch(`http://127.0.0.1:${port}/site`, { redirect: 'manual' });
    assert.equal(r.status, 301);
    assert.equal(r.headers.get('location'), '/site/');
    const r2 = await fetch(`http://127.0.0.1:${port}/site/`);          // 带斜杠正常吐 index
    assert.equal(r2.status, 200);
  } finally { server.close(); rmSync(root, { recursive: true, force: true }); }
});

test('portal: /<name>/site 无尾斜杠 → 301 带 repo 前缀', async () => {
  const root = mkdtempSync(join(tmpdir(), 'lore-srv-'));
  mkdirSync(join(root, 'site'), { recursive: true });
  writeFileSync(join(root, 'site', 'index.html'), '<html></html>');
  const server = createPortalServer({ demo: root });
  const port = await listen(server);
  try {
    const r = await fetch(`http://127.0.0.1:${port}/demo/site`, { redirect: 'manual' });
    assert.equal(r.status, 301);
    assert.equal(r.headers.get('location'), '/demo/site/');            // 前缀不能丢
  } finally { server.close(); rmSync(root, { recursive: true, force: true }); }
});

test('404 for missing file', async () => {
  const root = mkdtempSync(join(tmpdir(), 'lore-srv-'));
  const server = createServer(root);
  const port = await listen(server);
  try {
    const r = await fetch(`http://127.0.0.1:${port}/nope.md`);
    assert.equal(r.status, 404);
  } finally {
    server.close(); rmSync(root, { recursive: true, force: true });
  }
});

test('rejects path traversal with 403', async () => {
  const root = mkdtempSync(join(tmpdir(), 'lore-srv-'));
  writeFileSync(join(root, 'inside.txt'), 'in');
  const server = createServer(root);
  const port = await listen(server);
  try {
    // encoded ../ to dodge fetch normalization
    const r = await fetch(`http://127.0.0.1:${port}/..%2f..%2fetc%2fpasswd`);
    assert.equal(r.status, 403);
  } finally {
    server.close(); rmSync(root, { recursive: true, force: true });
  }
});

test('rejects backslash-encoded traversal with 403 (Windows %5c vector)', async () => {
  const root = mkdtempSync(join(tmpdir(), 'lore-srv-'));
  writeFileSync(join(root, 'inside.txt'), 'in');
  const server = createServer(root);
  const port = await listen(server);
  try {
    const r = await fetch(`http://127.0.0.1:${port}/..%5c..%5cwindows%5chosts`);
    assert.equal(r.status, 403);
  } finally {
    server.close(); rmSync(root, { recursive: true, force: true });
  }
});

test('serves index.html for a bare directory request ending in slash', async () => {
  const root = mkdtempSync(join(tmpdir(), 'lore-srv-'));
  mkdirSync(join(root, 'site'), { recursive: true });
  writeFileSync(join(root, 'site', 'index.html'),
    '<!doctype html><title>lore</title><div id="app">MARKER_LORE_SHELL</div>');
  const server = createServer(root);
  const port = await listen(server);
  try {
    const r = await fetch(`http://127.0.0.1:${port}/site/`);
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('content-type'), 'text/html; charset=utf-8');
    assert.match(await r.text(), /MARKER_LORE_SHELL/);
  } finally {
    server.close(); rmSync(root, { recursive: true, force: true });
  }
});

// 计划 §7.37 复验残留（台账 t-78）：Chrome 缓存 ES module → 改了 site/shell.mjs，浏览器仍跑旧 JS。
// 服务端在**返回 index.html 时**把 __SHELL_ASSET_VERSION__ 换成 shell.mjs 的短指纹
// （mtime + size 的 sha1 前 8 位；逐请求 stat），壳据此拼 ?v=<指纹>——壳一变模块 URL 就变。
// 占位符未替换的静态 HTML 仍可直开：壳侧回退成不带参数的 ./shell.mjs（见 test/shell.test.js）。
test('serveStatic: index.html 的壳版本占位符换成 8 位指纹，且随 shell.mjs 变化', async () => {
  const root = mkdtempSync(join(tmpdir(), 'lore-srv-shellver-'));
  mkdirSync(join(root, 'site'), { recursive: true });
  writeFileSync(join(root, 'site', 'shell.mjs'), 'export const v = 1;');
  writeFileSync(join(root, 'site', 'index.html'),
    '<!doctype html><script type="module">const SHELL_MODULE_URL = "x?v=__SHELL_ASSET_VERSION__";</script>');
  const server = createServer(root);
  const port = await listen(server);
  try {
    const first = await (await fetch(`http://127.0.0.1:${port}/site/`)).text();
    const m = first.match(/\?v=([0-9a-f]{8})/);
    assert.ok(m, '服务端必须把占位符换成 8 位指纹：' + first);
    assert.equal(first.includes('__SHELL_ASSET_VERSION__'), false, '占位符不得原样发给浏览器');
    // 指纹口径 = sha1(mtime + ':' + size) 前 8 位（按实现点名的算法断言，不只判形状）
    const st = statSync(join(root, 'site', 'shell.mjs'));
    assert.equal(m[1], createHash('sha1').update(st.mtimeMs + ':' + st.size).digest('hex').slice(0, 8));
    // 改壳（内容长度一起变，不只赌 mtime 的精度）→ 指纹必须变
    writeFileSync(join(root, 'site', 'shell.mjs'), 'export const v = 2; // 内容变长了一点');
    const second = await (await fetch(`http://127.0.0.1:${port}/site/`)).text();
    const m2 = second.match(/\?v=([0-9a-f]{8})/);
    assert.ok(m2, second);
    assert.notEqual(m2[1], m[1], '改了 shell.mjs，指纹必须变（否则浏览器继续跑旧模块）');
    // 没有占位符的静态 HTML 字节级不变（本条只替换占位符，不做模板化）
    writeFileSync(join(root, 'site', 'plain.html'), '<p>plain</p>');
    assert.equal(await (await fetch(`http://127.0.0.1:${port}/site/plain.html`)).text(), '<p>plain</p>');
    // 算不出指纹（shell.mjs 不存在）→ 回退 '0'，不 500；壳侧认不出指纹就退化成无参数 URL
    rmSync(join(root, 'site', 'shell.mjs'));
    const third = await (await fetch(`http://127.0.0.1:${port}/site/`)).text();
    assert.match(third, /\?v=0/);
    assert.equal(third.includes('__SHELL_ASSET_VERSION__'), false);
  } finally { server.close(); rmSync(root, { recursive: true, force: true }); }
});

test('serves correctly when rootDir has a trailing slash', async () => {
  const base = mkdtempSync(join(tmpdir(), 'lore-srv-'));
  writeFileSync(join(base, 'a.txt'), 'hello');
  const server = createServer(base + '/');     // trailing slash
  const port = await listen(server);
  try {
    const r = await fetch(`http://127.0.0.1:${port}/a.txt`);
    assert.equal(r.status, 200);
    assert.equal(await r.text(), 'hello');
  } finally {
    server.close(); rmSync(base, { recursive: true, force: true });
  }
});

function syncFixture() {
  const root = mkdtempSync(join(tmpdir(), 'lore-sync-api-'));
  mkdirSync(join(root, 'wiki'), { recursive: true });
  writeFileSync(join(root, 'wiki', '.manifest.json'),
    JSON.stringify({ generated: '2026-06-09T05:00:00Z', axes: [] }));
  return root;
}

test('GET /api/sync/status → mode + last_finalize', async () => {
  const root = syncFixture();
  const server = createServer(root);
  const port = await listen(server);
  try {
    const r = await fetch(`http://127.0.0.1:${port}/api/sync/status`);
    assert.equal(r.status, 200);
    const body = await r.json();
    assert.equal(body.mode, 'notify');                              // 缺 sync.json → 默认
    assert.equal(body.last_finalize, '2026-06-09T05:00:00Z');       // manifest.generated
    writeSyncMode(join(root, '.state'), 'manual');
    const r2 = await (await fetch(`http://127.0.0.1:${port}/api/sync/status`)).json();
    assert.equal(r2.mode, 'manual');
  } finally { server.close(); rmSync(root, { recursive: true, force: true }); }
});

test('POST /api/sync/mode：合法落盘；auto/非法 → 400；非 local Host → 403', async () => {
  const root = syncFixture();
  const server = createServer(root);
  const port = await listen(server);
  try {
    const post = (body, headers = {}) => fetch(`http://127.0.0.1:${port}/api/sync/mode`, {
      method: 'POST', headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
    });
    const ok = await post({ mode: 'manual' });
    assert.equal(ok.status, 200);
    assert.equal(readSyncMode(join(root, '.state')), 'manual');     // 配置真实生效（硬约束②）
    assert.equal((await post({ mode: 'auto' })).status, 200);       // B2 解锁
    assert.equal(readSyncMode(join(root, '.state')), 'auto');
    assert.equal((await post({ mode: 'manual' })).status, 200);     // 复位，供下面「非法不改盘」断言
    assert.equal((await post({ mode: 'hyper' })).status, 400);
    const status403 = await new Promise((resolve, reject) => {
      const r = http.request(
        { host: '127.0.0.1', port, path: '/api/sync/mode', method: 'POST',
          headers: { 'content-type': 'application/json', host: 'evil.example' } },
        res => { res.resume(); resolve(res.statusCode); });
      r.on('error', reject);
      r.end(JSON.stringify({ mode: 'notify' }));
    });
    assert.equal(status403, 403);
    assert.equal(readSyncMode(join(root, '.state')), 'manual');     // 403/400 都没改盘
  } finally { server.close(); rmSync(root, { recursive: true, force: true }); }
});

test('POST /api/sync/finalize → detached spawn finalize（注入断言）', async () => {
  const root = syncFixture();
  const calls = [];
  const server = createServer(root, { spawnFn: (cmd, args, opts) => { calls.push({ cmd, args, opts }); return { unref() {} }; } });
  const port = await listen(server);
  try {
    const r = await fetch(`http://127.0.0.1:${port}/api/sync/finalize`, { method: 'POST' });
    assert.equal(r.status, 200);
    assert.deepEqual(await r.json(), { spawned: true });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].cmd, process.execPath);
    assert.equal(calls[0].args[0].endsWith('sync.js'), true);
    assert.equal(calls[0].args[1], 'finalize');
    assert.equal(calls[0].args[2], root);
    assert.equal(calls[0].opts.detached, true);
  } finally { server.close(); rmSync(root, { recursive: true, force: true }); }
});

test('GET/POST /api/sync/rewrite-requests：排队 + 读回 + 去重 + 非法 page 400', async () => {
  const root = syncFixture();
  mkdirSync(join(root, 'wiki', 'component'), { recursive: true });
  writeFileSync(join(root, 'wiki', 'component', 'sync.md'), '# x');
  const server = createServer(root);
  const port = await listen(server);
  try {
    const post = page => fetch(`http://127.0.0.1:${port}/api/sync/rewrite-requests`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ page }),
    });
    const r1 = await post('component/sync.md');
    assert.equal(r1.status, 200);
    assert.equal((await r1.json()).queued, true);
    assert.equal((await (await post('component/sync.md')).json()).queued, false);   // 去重
    assert.equal((await post('../../etc/passwd')).status, 400);                     // 越狱拒绝（正则分支）
    assert.equal((await post('../../evil.md')).status, 400);                        // 越狱拒绝（normalize 分支：过正则但出 wiki 根）
    assert.equal((await post('not-md.txt')).status, 400);
    const list = await (await fetch(`http://127.0.0.1:${port}/api/sync/rewrite-requests`)).json();
    assert.equal(list.requests.length, 1);
    assert.equal(list.requests[0].page, 'component/sync.md');
    // 带 instruction 的重写 → 透传 + 更新同页条目（重写/改进语义）
    await fetch(`http://127.0.0.1:${port}/api/sync/rewrite-requests`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ page: 'component/sync.md', instruction: '精简概览段' }),
    });
    const list2 = await (await fetch(`http://127.0.0.1:${port}/api/sync/rewrite-requests`)).json();
    assert.equal(list2.requests.length, 1);                          // 同页更新非新增
    assert.equal(list2.requests[0].instruction, '精简概览段');       // 指令透传持久化
  } finally { server.close(); rmSync(root, { recursive: true, force: true }); }
});

test('GET /api/sync/status: B2 扩展形状（config + runner_running）', async () => {
  const root = syncFixture();
  const server = createServer(root);
  const port = await listen(server);
  try {
    const body = await (await fetch(`http://127.0.0.1:${port}/api/sync/status`)).json();
    assert.deepEqual(body.config, { mode: 'notify', debounce_minutes: 10, schedule: null, max_pages: 5, stale_threshold: 15, backend: 'auto' });
    assert.equal(body.runner_running, false);
  } finally { server.close(); rmSync(root, { recursive: true, force: true }); }
});

// 审计 D4：预算闸超限时 auto 静默停摆，原因必须能从状态接口读到（壳状态行的数据源）。
test('GET /api/sync/status: budget{configured,dimension,budget,used,exceeded}——闸的原因出口', async () => {
  const root = syncFixture();
  const state = join(root, '.state');
  // 版本戳注入固定值：临时仓库无 tag，不注入就断言不了窗口键
  const exec = () => 'v1.0.0\n';
  const server = createServer(root, { exec });
  const port = await listen(server);
  try {
    const status = () => fetch(`http://127.0.0.1:${port}/api/sync/status`).then(r => r.json());
    // 未配置预算：照报 budget（configured:false）——「为什么没跑」要能一眼区分没配 vs 超了
    assert.deepEqual((await status()).budget,
      { configured: false, dimension: 'calls', budget: null, used: 0, exceeded: false, version: 'v1.0.0' });

    // 一行账（无 tokens——三个 CLI 后端都不回报）+ calls 维度预算 1 → 闸红（审计 D3/D4）
    appendCost(state, { ts: 't', page: 'component/lib.md', backend: 'claude', ms: 1500, ok: true, version: 'v1.0.0' });
    writeBudgetConfig(state, { budget: 1, dimension: 'calls' });
    assert.deepEqual((await status()).budget,
      { configured: true, dimension: 'calls', budget: 1, used: 1, exceeded: true, version: 'v1.0.0' });

    // 换维度/上限 → 数值跟着变（ms 维度用注入的耗时）
    writeBudgetConfig(state, { budget: 5000, dimension: 'ms' });
    const ms = (await status()).budget;
    assert.equal(ms.dimension, 'ms');
    assert.equal(ms.used, 1500);
    assert.equal(ms.exceeded, false);
  } finally { server.close(); rmSync(root, { recursive: true, force: true }); }
});

// --- 壳阶段 B：GET /api/sync/status 的 fuel（设计 §5.3 状态行 / §5.5 燃料读数）---
// 验收口径：契约只增不改（既有 mode/last_finalize/config/runner_running/budget 一个不动）；
// fuel 的派生**唯一在 lib/doctor.js 的 fuelReadout**，server.js 只传仓库根——不重写一套（计划 D3）。
// 关键口径：createServer(root) 的 root 是 **.lore 目录本身**（见本文件 :420 与 lib/serve.js:219），
// 而 fuelReadout 要的仓库根 = 它的父目录（与同处 budgetStatus 的 repoRoot 一致）。
const FUEL_NUMERIC_KEYS = ['capture_pct', 'window_commits', 'days_since_capture'];

// 取不到一律 'unknown'，绝不用 0 冒充——这个断言是阶段 B 的「不许把 unknown 渲染成 0」在数据侧的闸。
function assertFuelShape(fuel) {
  assert.equal(typeof fuel, 'object');
  assert.deepEqual(Object.keys(fuel).sort(),
    ['capture_pct', 'capture_state', 'days_since_capture', 'last_hook_ts', 'window_commits']);
  assert.equal(['ok', 'none', 'unknown'].includes(fuel.capture_state), true,
    `capture_state 只能是 ok|none|unknown，实际 ${fuel.capture_state}`);
  for (const k of FUEL_NUMERIC_KEYS) {
    assert.equal(Number.isFinite(fuel[k]) || fuel[k] === 'unknown', true,
      `fuel.${k} 只能是有限数或 'unknown'，实际 ${JSON.stringify(fuel[k])}`);
  }
  // last_hook_ts 是**时间戳字符串**（口径同 doctor.capture.lastHookTs），取不到才 'unknown'
  assert.equal(fuel.last_hook_ts === 'unknown'
    || (typeof fuel.last_hook_ts === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(fuel.last_hook_ts)), true,
    `fuel.last_hook_ts 只能是 ISO 时间戳或 'unknown'，实际 ${JSON.stringify(fuel.last_hook_ts)}`);
}

function fuelFixture({ journal = [], initialized = true } = {}) {
  const repo = mkdtempSync(join(tmpdir(), 'lore-fuel-'));
  const root = join(repo, '.lore');                      // 传给 createServer 的就是 .lore 目录
  if (initialized) {
    mkdirSync(join(root, 'wiki'), { recursive: true });
    writeFileSync(join(root, 'wiki', '.manifest.json'),
      JSON.stringify({ generated: '2026-06-09T05:00:00Z', axes: [] }));
  }
  if (journal.length) {
    mkdirSync(join(root, 'journal'), { recursive: true });
    writeFileSync(join(root, 'journal', '2026-09-10.ndjson'),
      journal.map(a => JSON.stringify(a)).join('\n') + '\n');
  }
  return { repo, root, cleanup: () => rmSync(repo, { recursive: true, force: true }) };
}

test('GET /api/sync/status: 未 init / 非 git → 200 且 fuel 五项全 unknown（不崩、不用 0 冒充）', async () => {
  const { root, cleanup } = fuelFixture({ initialized: false });
  const server = createServer(root);
  const port = await listen(server);
  try {
    const r = await fetch(`http://127.0.0.1:${port}/api/sync/status`);
    assert.equal(r.status, 200);
    const body = await r.json();
    assertFuelShape(body.fuel);
    assert.deepEqual(body.fuel, {
      capture_state: 'unknown', capture_pct: 'unknown',
      window_commits: 'unknown', days_since_capture: 'unknown', last_hook_ts: 'unknown',
    });
    // 既有契约字段一个都没被改名/删除（只增不改）
    assert.equal(body.mode, 'notify');
    assert.equal(body.last_finalize, null);                              // 无 manifest
    assert.equal(body.runner_running, false);
    assert.deepEqual(body.config,
      { mode: 'notify', debounce_minutes: 10, schedule: null, max_pages: 5, stale_threshold: 15, backend: 'auto' });
    assert.equal(typeof body.budget, 'object');
    assert.equal(existsSync(root), false);                               // 只读端点：没有凭空造目录
  } finally { server.close(); cleanup(); }
});

test('GET /api/sync/status: fuel 与 doctor 同源同口径（hook 捕获过 → ok + 窗口读数真值）', async () => {
  const { root, cleanup } = fuelFixture({ journal: [
    { id: 'decision:x', kind: 'decision', ts: '2026-09-01T00:00:00Z', source: 'hook', commit: 'sha1', title: 't', why: 'w' },
  ] });
  // 注入 git：版本戳（budgetStatus）与窗口（fuelReadout 的 git log）走同一个 exec 口径。
  const exec = (cmd, args) => {
    if (args[0] === 'describe') return 'v9.9.9\n';
    if (args[0] === 'log') return 'sha1\x1f2026-09-01T00:00:00+00:00\nsha2\x1f2026-09-02T00:00:00+00:00\n';
    return '';
  };
  const server = createServer(root, { exec });
  const port = await listen(server);
  try {
    const body = await (await fetch(`http://127.0.0.1:${port}/api/sync/status`)).json();
    assertFuelShape(body.fuel);
    assert.equal(body.fuel.capture_state, 'ok');                         // 捕获过（hook 来源的原子在上）
    assert.equal(body.fuel.last_hook_ts, '2026-09-01T00:00:00Z');
    assert.equal(body.fuel.window_commits, 2);                           // 窗口内提交数（N=50 默认）
    assert.equal(body.fuel.capture_pct, 50);                             // 窗口率 = 1 decision / 2 commits
    assert.equal(Number.isInteger(body.fuel.days_since_capture), true);  // 断流天数：数字（口径同 doctor.capture.gapDays）
    assert.equal(body.budget.version, 'v9.9.9');                         // 既有预算字段：repoRoot 口径未被改动
  } finally { server.close(); cleanup(); }
});

test('GET /api/sync/status: fuel 区分「测得出但从未捕获」(none) 与「测不出」(unknown)', async () => {
  // 有记录层但没有一条 source==='hook' 的原子 = 「hook 断流 3 个月」的最危险形态：
  // 能测（capture_state 有值）却从未捕获过 → 必须与 unknown 分列，不许混成一个词。
  const { root, cleanup } = fuelFixture({ journal: [
    { id: 'commit:1', kind: 'commit', ts: '2026-09-05T00:00:00Z', source: 'mine', title: 't', why: 'w' },
  ] });
  const server = createServer(root);
  const port = await listen(server);
  try {
    const body = await (await fetch(`http://127.0.0.1:${port}/api/sync/status`)).json();
    assertFuelShape(body.fuel);
    assert.equal(body.fuel.capture_state, 'none');                       // 测得出：从未捕获
    assert.equal(body.fuel.last_hook_ts, 'unknown');                     // 从未有过 hook 原子 → 无时间戳（不是 0）
    assert.notEqual(body.fuel.capture_state, 'unknown');                 // 与「测不出」严格区分
  } finally { server.close(); cleanup(); }
});

// --- 审计 🟡#3：fuel 的短 TTL 缓存（每次 status 请求都同步 spawn git 的性能修复）---
// 缓存的是 fuelReadout 的**返回值**——派生点仍在 lib/doctor.js（D3），server.js 不重写口径。
// 两条断言分别钉住缓存的两个方向：① 命中时不重复派生；② 过期后必须重新派生（不是「一次定终身」）。
// 为什么用 fuelTtlMs=0 而不是 sleep 30s 验过期：同一段代码路径，TTL 为 0 时每次请求都走「未命中」分支。
function fuelExecStub() {
  const calls = { log: 0, describe: 0 };
  return {
    calls,
    exec: (cmd, args) => {
      if (args[0] === 'describe') { calls.describe += 1; return 'v9.9.9\n'; }
      if (args[0] === 'log') { calls.log += 1; return 'sha1\x1f2026-09-01T00:00:00+00:00\n'; }
      return '';
    },
  };
}

test('GET /api/sync/status: fuel 走 TTL 缓存 —— 连续 3 次请求只 spawn 一次 git log', async () => {
  const { root, cleanup } = fuelFixture({ journal: [
    { id: 'decision:x', kind: 'decision', ts: '2026-09-01T00:00:00Z', source: 'hook', commit: 'sha1', title: 't', why: 'w' },
  ] });
  const { calls, exec } = fuelExecStub();
  const server = createServer(root, { exec });        // 默认 TTL（30s）：三次请求落在同一窗口内
  const port = await listen(server);
  try {
    const bodies = [];
    for (let i = 0; i < 3; i += 1) bodies.push(await (await fetch(`http://127.0.0.1:${port}/api/sync/status`)).json());
    assert.equal(calls.log, 1, `连续 3 次 status 只该 spawn 一次 git log，实测 ${calls.log} 次`);
    for (const b of bodies) {
      assertFuelShape(b.fuel);
      assert.deepEqual(b.fuel, bodies[0].fuel);        // 命中缓存不改变 fuel 的键名/取值（语义零改动）
    }
    assert.equal(bodies[0].fuel.window_commits, 1);    // 缓存里存的就是真值，不是空壳
    assert.equal(bodies[0].fuel.capture_pct, 100);
  } finally { server.close(); cleanup(); }
});

test('GET /api/sync/status: TTL 过期（fuelTtlMs=0）→ 每次请求都重新派生，缓存不改变新鲜度语义', async () => {
  const { root, cleanup } = fuelFixture({ journal: [
    { id: 'decision:x', kind: 'decision', ts: '2026-09-01T00:00:00Z', source: 'hook', commit: 'sha1', title: 't', why: 'w' },
  ] });
  const { calls, exec } = fuelExecStub();
  const server = createServer(root, { exec, fuelTtlMs: 0 });
  const port = await listen(server);
  try {
    for (let i = 0; i < 3; i += 1) {
      const b = await (await fetch(`http://127.0.0.1:${port}/api/sync/status`)).json();
      assertFuelShape(b.fuel);
      assert.equal(b.fuel.window_commits, 1);
    }
    assert.equal(calls.log, 3, `TTL=0 时每次请求都该重新派生，实测 ${calls.log} 次`);
  } finally { server.close(); cleanup(); }
});

// --- 代码评审 🟡#1：fuel 缓存键必须含 exec 维度 ---
// 根因：FUEL_CACHE 原先只按 repoRoot 键控，而它派生的 fuelReadout 是**由某个 exec 口径算出来的**；
// 同一进程里两个 createServer 用不同 exec stub 但同 root 时，后者会读到前者口径下的陈旧 fuel。
// 这与同文件 VERSION_STAMP_CACHE 自己声明的不变量（server.js:145-147「同一个目录换一个 exec……就应该重算」）
// 直接矛盾。修法：fuelCached 与 versionStampCached 同构（WeakMap<exec, Map<repoRoot, {at,value}>>）。
// 断言方向：① 同 root 换 exec → 必须重算，不得串用；② 同一 (exec, repoRoot) 在 TTL 内仍命中（性能不回退）。
test('GET /api/sync/status: fuel 缓存按 (exec, repoRoot) 键控 —— 同 root 不同 exec 不共享缓存', async () => {
  const { root, cleanup } = fuelFixture({ journal: [
    { id: 'decision:x', kind: 'decision', ts: '2026-09-01T00:00:00Z', source: 'hook', commit: 'sha1', title: 't', why: 'w' },
  ] });
  const mkExec = commits => {
    const calls = { log: 0, describe: 0 };
    return {
      calls,
      exec: (cmd, args) => {
        if (args[0] === 'describe') { calls.describe += 1; return 'v9.9.9\n'; }
        if (args[0] === 'log') {
          calls.log += 1;
          return commits.map((sha, i) => `${sha}\x1f2026-09-0${i + 1}T00:00:00+00:00`).join('\n') + '\n';
        }
        return '';
      },
    };
  };
  const a = mkExec(['sha1']);                       // 口径 A：窗口内 1 个提交
  const b = mkExec(['sha1', 'sha2', 'sha3']);       // 口径 B：窗口内 3 个提交
  const serverA = createServer(root, { exec: a.exec });
  const serverB = createServer(root, { exec: b.exec });
  const portA = await listen(serverA);
  const portB = await listen(serverB);
  const status = port => fetch(`http://127.0.0.1:${port}/api/sync/status`).then(r => r.json());
  try {
    const fa = (await status(portA)).fuel;
    assertFuelShape(fa);
    assert.equal(fa.window_commits, 1);
    assert.equal(fa.capture_pct, 100);                       // 1 decision / 1 commit

    // 同 root、换 exec → 必须按新村口径重新派生（读到 1 个提交就是串用了 A 的陈旧值）
    const fb = (await status(portB)).fuel;
    assertFuelShape(fb);
    assert.equal(fb.window_commits, 3, `同 root 换 exec 必须重算，实测 window_commits=${fb.window_commits}`);
    assert.equal(fb.capture_pct, 33.33);                     // 1 decision / 3 commits
    assert.equal(b.calls.log, 1);

    // 各自 (exec, repoRoot) 在 TTL 内仍命中：再各请求一次，派生次数不增、取值不变
    assert.deepEqual((await status(portA)).fuel, fa);
    assert.deepEqual((await status(portB)).fuel, fb);
    assert.equal(a.calls.log, 1, `命中缓存不得重复派生，实测 ${a.calls.log} 次`);
    assert.equal(b.calls.log, 1, `命中缓存不得重复派生，实测 ${b.calls.log} 次`);
  } finally { serverA.close(); serverB.close(); cleanup(); }
});

// --- 窄修复：版本戳（预算窗口键）的短 TTL 缓存 ---
// 根因：status 处理里除 fuel 外还有 budgetStatus → versionStamp（lib/cost.js:41）会**同步 spawn 一次
// `git describe --tags`**；fuel 缓存命中后它成了热路径上唯一的 git 冷启动（实测 hot 仍有 ~850ms）。
// 做法：只缓存「版本戳」这一个派生结果（派生点仍在 lib/cost.js，D3），把它当 `version` 注入 budgetStatus，
// 让它跳过内部的 versionStamp 调用——**不**把整个 status 载荷一起缓存（那会把 config / runner_running /
// last_finalize / used / exceeded 一并冻住 TTL 秒，是语义降级而非单纯取舍），也**不改** budget 的任何子字段。
// 下面两条分别钉住缓存的两个方向：① 热态零 git spawn；② 过期后版本戳必须真的重取（不是一次定终身）。
function budgetExecStub(describeValues = ['v9.9.9']) {
  const calls = { describe: 0, log: 0 };
  return {
    calls,
    exec: (cmd, args) => {
      if (args[0] === 'describe') {
        // 连续取值模拟「缓存过期后 repo 出现了新 tag」——用于证明窗口键不会被缓存冻死
        const v = describeValues[Math.min(calls.describe, describeValues.length - 1)];
        calls.describe += 1;
        return `${v}\n`;
      }
      if (args[0] === 'log') { calls.log += 1; return 'sha1\x1f2026-09-01T00:00:00+00:00\n'; }
      return '';
    },
  };
}

const BUDGET_KEYS = ['budget', 'configured', 'dimension', 'exceeded', 'used', 'version'];

test('GET /api/sync/status: 版本戳走 TTL 缓存 —— 连续 3 次请求 describe 与 log 各只 spawn 一次（热态零 git）', async () => {
  const { root, cleanup } = fuelFixture({ journal: [
    { id: 'decision:x', kind: 'decision', ts: '2026-09-01T00:00:00Z', source: 'hook', commit: 'sha1', title: 't', why: 'w' },
  ] });
  const { calls, exec } = budgetExecStub();
  const server = createServer(root, { exec });           // 默认 TTL（30s）：三次请求落在同一窗口内
  const port = await listen(server);
  try {
    const bodies = [];
    for (let i = 0; i < 3; i += 1) bodies.push(await (await fetch(`http://127.0.0.1:${port}/api/sync/status`)).json());
    assert.equal(calls.describe, 1, `连续 3 次 status 只该 spawn 一次 git describe，实测 ${calls.describe} 次`);
    assert.equal(calls.log, 1, `连续 3 次 status 只该 spawn 一次 git log，实测 ${calls.log} 次`);
    // 缓存命中不改内容：既有 budget 子字段一个不多一个不少，取值与首次一致
    for (const b of bodies) {
      assert.deepEqual(Object.keys(b.budget).sort(), BUDGET_KEYS);
      assert.deepEqual(b.budget, bodies[0].budget);
      assertFuelShape(b.fuel);
    }
    assert.equal(bodies[0].budget.version, 'v9.9.9');    // 缓存里存的是真版本戳，不是空壳
  } finally { server.close(); cleanup(); }
});

test('GET /api/sync/status: 版本戳 TTL 过期（versionTtlMs=0）→ 每次请求重取窗口键，缓存不改变新鲜度语义', async () => {
  const { root, cleanup } = fuelFixture({ journal: [
    { id: 'decision:x', kind: 'decision', ts: '2026-09-01T00:00:00Z', source: 'hook', commit: 'sha1', title: 't', why: 'w' },
  ] });
  const { calls, exec } = budgetExecStub(['v1.0.0', 'v2.0.0', 'v2.0.0']);
  const server = createServer(root, { exec, versionTtlMs: 0 });
  const port = await listen(server);
  try {
    const versions = [];
    for (let i = 0; i < 3; i += 1) {
      versions.push((await (await fetch(`http://127.0.0.1:${port}/api/sync/status`)).json()).budget.version);
    }
    assert.equal(calls.describe, 3, `TTL=0 时每次请求都该重取版本戳，实测 ${calls.describe} 次`);
    assert.deepEqual(versions, ['v1.0.0', 'v2.0.0', 'v2.0.0']);   // 新 tag 在 TTL 外一定会被看见
  } finally { server.close(); cleanup(); }
});

test('POST /api/sync/config: 部分更新落盘+读回；非法 400 不落盘；非 local 403', async () => {
  const root = syncFixture();
  const server = createServer(root);
  const port = await listen(server);
  try {
    const post = body => fetch(`http://127.0.0.1:${port}/api/sync/config`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    });
    const ok = await post({ debounce_minutes: 5, schedule: '02:00' });
    assert.equal(ok.status, 200);
    const status = await (await fetch(`http://127.0.0.1:${port}/api/sync/status`)).json();
    assert.equal(status.config.debounce_minutes, 5);
    assert.equal(status.config.schedule, '02:00');
    assert.equal((await post({ max_pages: 99 })).status, 400);          // 超上限
    assert.equal((await post({ schedule: 'bad' })).status, 400);
    const after = await (await fetch(`http://127.0.0.1:${port}/api/sync/status`)).json();
    assert.equal(after.config.max_pages, 5);                            // 非法没落盘
  } finally { server.close(); rmSync(root, { recursive: true, force: true }); }
});

test('GET /api/sync/runs: 历史最近 N 条', async () => {
  const root = syncFixture();
  const { appendAutoRun } = await import('../lib/syncstate.js');
  appendAutoRun(join(root, '.state'), { ts: 't1', pages: [], total_ms: 5 });
  const server = createServer(root);
  const port = await listen(server);
  try {
    const body = await (await fetch(`http://127.0.0.1:${port}/api/sync/runs`)).json();
    assert.equal(body.runs.length, 1);
    assert.equal(body.runs[0].ts, 't1');
  } finally { server.close(); rmSync(root, { recursive: true, force: true }); }
});

test('per-repo: GET /repos.json → 中央注册表 + portal 端口 + 当前 repo（壳跳转 portal 用）', async () => {
  const root = mkdtempSync(join(tmpdir(), 'lore-srv-'));
  const reposPath = join(root, 'repos.json');
  writeFileSync(reposPath, JSON.stringify([
    { name: 'alpha', loreDir: root },               // 匹配当前 server root → current
    { name: 'beta', loreDir: 'D:/elsewhere/.lore' },
  ]));
  const server = createServer(root, { reposPath });
  const port = await listen(server);
  try {
    const body = await (await fetch(`http://127.0.0.1:${port}/repos.json`)).json();
    assert.deepEqual(body.repos, ['alpha', 'beta']);
    assert.equal(body.portal, 7842);
    assert.equal(body.current, 'alpha');
  } finally { server.close(); rmSync(root, { recursive: true, force: true }); }
});

test('per-repo: 注册表缺失 → repos 空（壳不显示切换器）', async () => {
  const root = mkdtempSync(join(tmpdir(), 'lore-srv-'));
  const server = createServer(root, { reposPath: join(root, 'nope.json') });
  const port = await listen(server);
  try {
    const body = await (await fetch(`http://127.0.0.1:${port}/repos.json`)).json();
    assert.deepEqual(body, { repos: [], portal: 7842, current: null });
  } finally { server.close(); rmSync(root, { recursive: true, force: true }); }
});

// --- 代码评审 R4 🟡#1：per-repo 形态的跨仓 manifest **同源**路由 ---
// 背景：per-repo 壳读其它仓的 manifest 做跨仓搜索，而其它仓只在 portal 端口上有——原实现直接跨端口
// fetch，被浏览器 CORS 拦（本 server 刻意不发 ACAO），于是每次按键重发一批注定失败的请求。
// 修法是 per-repo server 自己提供同源只读路由（读本机注册表，连 portal 没起也能用）。
// 这里断言的是**服务端可见**的效果——CORS 本身是浏览器行为，stub fetch 证明不了「浏览器里好了」。
test('per-repo: /cross/<repo>/wiki/.manifest.json → 同源读出其它仓的 manifest（R4 🟡#1）', async () => {
  const root = mkdtempSync(join(tmpdir(), 'lore-srv-'));
  const other = mkdtempSync(join(tmpdir(), 'lore-srv-'));
  mkdirSync(join(other, 'wiki'), { recursive: true });
  writeFileSync(join(other, 'wiki', '.manifest.json'), '{"generated":"t1","axes":[{"id":"docs","pages":[]}]}');
  writeFileSync(join(other, 'wiki', 'secret.md'), '# 不该被 /cross 读出来');
  const reposPath = join(root, 'repos.json');
  writeFileSync(reposPath, JSON.stringify([{ name: 'alpha', loreDir: root }, { name: 'beta', loreDir: other }]));
  const server = createServer(root, { reposPath });
  const port = await listen(server);
  try {
    const r = await fetch(`http://127.0.0.1:${port}/cross/beta/wiki/.manifest.json`);
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('content-type'), 'application/json');
    assert.equal(r.headers.get('cache-control'), 'no-store');      // 本地工具的动态内容不缓存
    assert.equal((await r.json()).generated, 't1');
    // 选 (b) 而不是 (a)：本 server 依然**不发** ACAO——本机任意端口上的任意页面都读不走它的响应。
    assert.equal(r.headers.get('access-control-allow-origin'), null, '不许开 CORS 读口子（本地工具不设 ACAO）');

    // 未登记的仓名 → 404（不猜目录、不泄露本机结构）
    assert.equal((await fetch(`http://127.0.0.1:${port}/cross/gamma/wiki/.manifest.json`)).status, 404);
    // 只放行这一条 rel：别的路径走静态（当前仓下不存在 → 404），绝不退化成任意文件读器
    const sneak = await fetch(`http://127.0.0.1:${port}/cross/beta/wiki/secret.md`);
    assert.equal(sneak.status, 404);
    assert.equal((await sneak.text()).includes('不该被'), false);

    // 注册表缺失 → 404（不是 500，也不是 200 空 manifest）
    const noReg = createServer(root, { reposPath: join(root, 'nope.json') });
    const p2 = await listen(noReg);
    try { assert.equal((await fetch(`http://127.0.0.1:${p2}/cross/beta/wiki/.manifest.json`)).status, 404); }
    finally { noReg.close(); }
  } finally {
    server.close();
    rmSync(root, { recursive: true, force: true });
    rmSync(other, { recursive: true, force: true });
  }
});

test('portal: 不开 /cross 读路径（portal 本就是聚合者，壳在它下面走 /<repo>/ 天然同源）', async () => {
  const other = mkdtempSync(join(tmpdir(), 'lore-srv-'));
  mkdirSync(join(other, 'wiki'), { recursive: true });
  writeFileSync(join(other, 'wiki', '.manifest.json'), '{"axes":[]}');
  const server = createPortalServer({ beta: other });
  const port = await listen(server);
  try {
    assert.equal((await fetch(`http://127.0.0.1:${port}/cross/beta/wiki/.manifest.json`)).status, 404);
    assert.equal((await fetch(`http://127.0.0.1:${port}/beta/wiki/.manifest.json`)).status, 200);   // 既有路径不受影响
  } finally { server.close(); rmSync(other, { recursive: true, force: true }); }
});

test('portal: GET /repos.json → 仓库名列表（壳切换下拉数据源）', async () => {
  const root = mkdtempSync(join(tmpdir(), 'lore-srv-'));
  const server = createPortalServer({ alpha: root, beta: root });
  const port = await listen(server);
  try {
    const r = await fetch(`http://127.0.0.1:${port}/repos.json`);
    assert.equal(r.status, 200);
    assert.deepEqual(await r.json(), { repos: ['alpha', 'beta'] });
  } finally { server.close(); rmSync(root, { recursive: true, force: true }); }
});

test('portal: /<name>/api/* 转发到对应 repo（控制台在 portal 下可操作）', async () => {
  const rootA = syncFixture();
  const rootB = syncFixture();
  const server = createPortalServer({ alpha: rootA, beta: rootB });
  const port = await listen(server);
  try {
    // GET status 经转发可达
    const st = await fetch(`http://127.0.0.1:${port}/alpha/api/sync/status`);
    assert.equal(st.status, 200);
    assert.equal((await st.json()).mode, 'notify');
    // POST mode 写到「对应 repo」的 .state（隔离：beta 不受影响）
    const r = await fetch(`http://127.0.0.1:${port}/alpha/api/sync/mode`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ mode: 'manual' }),
    });
    assert.equal(r.status, 200);
    assert.equal(readSyncMode(join(rootA, '.state')), 'manual');
    assert.equal(readSyncMode(join(rootB, '.state')), 'notify');
    // localHost guard 在 portal 转发路径同样生效
    const status403 = await new Promise((resolve, reject) => {
      const rq = http.request(
        { host: '127.0.0.1', port, path: '/alpha/api/sync/mode', method: 'POST',
          headers: { 'content-type': 'application/json', host: 'evil.example' } },
        res => { res.resume(); resolve(res.statusCode); });
      rq.on('error', reject);
      rq.end(JSON.stringify({ mode: 'notify' }));
    });
    assert.equal(status403, 403);
    assert.equal(readSyncMode(join(rootA, '.state')), 'manual');   // 403 没改盘
    // 未登记 repo 的 api 仍 404
    assert.equal((await fetch(`http://127.0.0.1:${port}/ghost/api/sync/status`)).status, 404);
  } finally { server.close(); rmSync(rootA, { recursive: true, force: true }); rmSync(rootB, { recursive: true, force: true }); }
});

test('GET /api/sync/status: 无 manifest → last_finalize null', async () => {
  const root = mkdtempSync(join(tmpdir(), 'lore-sync-api-'));
  const server = createServer(root);
  const port = await listen(server);
  try {
    const body = await (await fetch(`http://127.0.0.1:${port}/api/sync/status`)).json();
    assert.equal(body.mode, 'notify');
    assert.equal(body.last_finalize, null);
  } finally { server.close(); rmSync(root, { recursive: true, force: true }); }
});

test('POST /api/sync/mode: 坏 JSON body → 400', async () => {
  const root = syncFixture();
  const server = createServer(root);
  const port = await listen(server);
  try {
    const r = await fetch(`http://127.0.0.1:${port}/api/sync/mode`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: '{',
    });
    assert.equal(r.status, 400);
  } finally { server.close(); rmSync(root, { recursive: true, force: true }); }
});
// --- S7 壳打开传感器：POST /api/human/visit（localhost-only，写 <root>/human/visits.jsonl）---
// 注：createServer(root) 的 root 就是 .lore 目录（server.js 里 wiki/ 与 .state/ 都挂在它下面）。
function visitFixture() {
  const root = mkdtempSync(join(tmpdir(), 'lore-visit-'));
  mkdirSync(join(root, 'wiki', 'component'), { recursive: true });
  writeFileSync(join(root, 'wiki', 'component', 'lib.md'), '# lib');
  return root;
}
const visitLines = root => {
  try { return readFileSync(join(root, 'human', 'visits.jsonl'), 'utf8').split('\n').filter(Boolean); }
  catch { return []; }
};
const postVisit = (port, body, headers = {}) => fetch(`http://127.0.0.1:${port}/api/human/visit`, {
  method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body),
});

test('POST /api/human/visit 写入一条 visit（kind/page/ts 形状由 lib/human.js 定）', async () => {
  const root = visitFixture();
  const server = createServer(root);
  const port = await listen(server);
  try {
    const r = await postVisit(port, { page: 'component/lib.md' });
    assert.equal(r.status, 200);
    assert.deepEqual(await r.json(), { ok: true, page: 'component/lib.md', deduped: false });
    const lines = visitLines(root);
    assert.equal(lines.length, 1);
    const rec = JSON.parse(lines[0]);
    assert.equal(rec.kind, 'visit');
    assert.equal(rec.page, 'component/lib.md');
    assert.match(rec.ts, /^\d{4}-\d{2}-\d{2}T/);
    // 带点的文件级页（component/server.js.md）同样在白名单内
    writeFileSync(join(root, 'wiki', 'component', 'server.js.md'), '# s');
    assert.equal((await postVisit(port, { page: 'component/server.js.md' })).status, 200);
    assert.equal(visitLines(root).length, 2);
  } finally { server.close(); rmSync(root, { recursive: true, force: true }); }
});

test('POST /api/human/visit 同一页短窗重复打开 → 去重不写第二行；换页照写', async () => {
  const root = visitFixture();
  writeFileSync(join(root, 'wiki', 'component', 'hook.md'), '# hook');
  const server = createServer(root);
  const port = await listen(server);
  try {
    assert.equal((await (await postVisit(port, { page: 'component/lib.md' })).json()).deduped, false);
    const again = await (await postVisit(port, { page: 'component/lib.md' })).json();
    assert.equal(again.deduped, true);                          // 短窗内重复打开 → 去重（窗口 = lib/human.js DEDUPE_WINDOW_MS）
    assert.equal(visitLines(root).length, 1);
    assert.equal((await (await postVisit(port, { page: 'component/hook.md' })).json()).deduped, false);
    assert.equal(visitLines(root).length, 2);                   // 换页是新记录
  } finally { server.close(); rmSync(root, { recursive: true, force: true }); }
});

test('POST /api/human/visit 非法/越界 page → 400 且不写盘', async () => {
  const root = visitFixture();
  const server = createServer(root);
  const port = await listen(server);
  try {
    for (const page of ['../../etc/passwd.md', '../../evil.md', 'not-md.txt', '', 'component/lib.md.bak', 42, null]) {
      const r = await postVisit(port, { page });
      assert.equal(r.status, 400, `page=${String(page)} 应被拒`);
    }
    assert.equal(visitLines(root).length, 0);                   // 拒绝路径零副作用
  } finally { server.close(); rmSync(root, { recursive: true, force: true }); }
});

test('POST /api/human/visit 非 localhost Host → 403（沿用 DNS-rebind 防护）且不写盘', async () => {
  const root = visitFixture();
  const server = createServer(root);
  const port = await listen(server);
  try {
    const status = await new Promise((resolve, reject) => {
      const rq = http.request(
        { host: '127.0.0.1', port, path: '/api/human/visit', method: 'POST',
          headers: { 'content-type': 'application/json', host: 'evil.example' } },
        res => { res.resume(); resolve(res.statusCode); });
      rq.on('error', reject);
      rq.end(JSON.stringify({ page: 'component/lib.md' }));
    });
    assert.equal(status, 403);
    assert.equal(visitLines(root).length, 0);
  } finally { server.close(); rmSync(root, { recursive: true, force: true }); }
});

test('POST /api/human/visit 无 .lore（未 init）→ 404 not-initialized，不崩、不写散文件', async () => {
  const root = join(tmpdir(), `lore-visit-missing-${Date.now()}-${Math.random().toString(16).slice(2)}`);
  const server = createServer(root);
  const port = await listen(server);
  try {
    const r = await postVisit(port, { page: 'component/lib.md' });
    assert.equal(r.status, 404);
    assert.deepEqual(await r.json(), { error: 'not-initialized' });
    assert.equal(existsSync(root), false);                      // 没有凭空造目录
  } finally { server.close(); }
});

test('POST /api/human/visit 坏 JSON body → 400', async () => {
  const root = visitFixture();
  const server = createServer(root);
  const port = await listen(server);
  try {
    const r = await fetch(`http://127.0.0.1:${port}/api/human/visit`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: '{',
    });
    assert.equal(r.status, 400);
    assert.equal(visitLines(root).length, 0);
  } finally { server.close(); rmSync(root, { recursive: true, force: true }); }
});

// --- 代码评审 🔵#4：请求处理器缺顶层 try/catch ---
// 根因：per-repo 处理器是 async 的，处理体里 handleApi 的**未预期**抛错会让返回的 promise reject
// → unhandledRejection → 长时运行的 serve 进程整个挂掉（Node 默认把未处理 rejection 当致命错误）。
// 注入点用确定的 fs 错误，不依赖 exec stub：把 `.state/auto-runs.ndjson` 做成**目录**——
// existsSync 为真、readFileSync 抛 EISDIR，而 readAutoRuns（lib/syncstate.js:203）只 catch 了
// JSON.parse、没 catch 读取本身，于是抛出穿过 handleApi。修复后必须回 500，且进程照旧存活。
const injectFsThrow = root => mkdirSync(join(root, '.state', 'auto-runs.ndjson'), { recursive: true });

test('server: 处理器内未预期抛错 → 500 且响应结束（不变成 unhandledRejection 击落进程）', async () => {
  const root = syncFixture();
  injectFsThrow(root);
  const server = createServer(root);
  const port = await listen(server);
  try {
    const r = await fetch(`http://127.0.0.1:${port}/api/sync/runs`);
    assert.equal(r.status, 500, `未预期抛错必须回 500，实际 ${r.status}`);
    assert.equal(typeof (await r.text()), 'string');        // 响应已结束（可读体，连接可复用）
    // 同一个 server 仍活着且正常路径未被兜底吞掉：显式 404 分支照旧 404、正常端点照旧 200
    assert.equal((await fetch(`http://127.0.0.1:${port}/nope.md`)).status, 404);
    assert.equal((await fetch(`http://127.0.0.1:${port}/api/sync/status`)).status, 200);
  } finally { server.close(); rmSync(root, { recursive: true, force: true }); }
});

test('portal: 处理器内未预期抛错 → 500（portal 同样是长时进程，不能被打挂）', async () => {
  const root = syncFixture();
  injectFsThrow(root);
  const server = createPortalServer({ alpha: root });
  const port = await listen(server);
  try {
    const r = await fetch(`http://127.0.0.1:${port}/alpha/api/sync/runs`);
    assert.equal(r.status, 500, `portal 转发的未预期抛错必须回 500，实际 ${r.status}`);
    await r.text();
    // portal 自身正常路径不受影响（首页 / repos.json / 未登记 repo 的 404）
    assert.equal((await fetch(`http://127.0.0.1:${port}/repos.json`)).status, 200);
    assert.equal((await fetch(`http://127.0.0.1:${port}/ghost/site/`)).status, 404);
  } finally { server.close(); rmSync(root, { recursive: true, force: true }); }
});

// --- 代码评审 🔵#3：server.js 的未引用 import ---
// 根因：`readSyncMode` / `readAutoPending` / `clearAutoPending` 被 import 进来却全文件无引用
// （pending 状态实际由 lib/runner.js 读写）。死 import 会误导读者以为 server 读了 pending 状态，
// 下次排查「谁改的 pending」会先来这里翻半天。故立一条**通用**不变量：server.js 里每个具名
// import 都必须在 import 行以外真的出现过——不是只盯这三个名字，下次再冒出死 import 一样会被抓。
test('server.js: 没有未被引用的 import（死 import 会误导读者以为 server 读了这些状态）', () => {
  const src = readFileSync(new URL('../server.js', import.meta.url), 'utf8');
  const withoutImports = src.replace(/^import[\s\S]*?from\s+'[^']+';$/gm, '');
  const names = [...src.matchAll(/^import\s*\{([^}]*)\}\s*from/gm)]
    .flatMap(m => m[1].split(','))
    .map(s => s.trim().split(/\s+as\s+/).pop())
    .filter(Boolean);
  assert.ok(names.length > 5, '没解析出 server.js 的具名 import——解析器失效，需同步更新本测试');
  for (const name of names) {
    assert.equal(withoutImports.includes(name), true,
      `server.js 的 import「${name}」在 import 行以外全文件无引用（死 import）`);
  }
});

// --- 代码评审 🟡#2：跨仓索引一次失败即永死 ---
// 注意：被测对象是**壳**的 site/index.html（ensureCrossIndex），与 server.js 无关——放在本文件
// 只因它和上面的死 import 是同一次评审修复的两半，一起回归。壳是 SPA、内联脚本依赖 DOM，
// 本仓零依赖无 jsdom，所以把 ensureCrossIndex 连同它的状态声明抽出来在 Node 里跑：测行为，不测字样。
// 壳源码 + 抽取器从共享 helper 导入（遗留 🔵#18 的**后半**）：这两样原先在本文件与
// test/shell.test.js 里逐字复制了两份，壳里被封装的函数一改形状（或抽取器本身要修边界）就得改两处，
// 而漏一处的后果不是「测试报错」而是**静默失真**——另一份照旧切出旧形状、断言照旧全绿。
// 本地别名 SHELL_HTML_SRC 保留，故下方两个调用点（buildCrossIndexApi / wireRepoSwitch 一处）零改动。
import { SHELL_HTML as SHELL_HTML_SRC, sliceShellFn } from './helpers/shell-slice.js';

function buildCrossIndexApi(fetchStub, reposInfo, { urls = [] } = {}) {
  const decls = SHELL_HTML_SRC.match(/let CROSS_INDEX = null;[\s\S]*?const CROSS_BACKOFF_MS = \d+;/);
  assert.ok(decls, 'site/index.html 的跨仓索引状态声明抽取失败——需同步更新本测试');
  const body = [
    decls[0],
    sliceShellFn('async function ensureCrossIndex'),
    'return { ensureCrossIndex, peek: () => CROSS_INDEX,',
    '  retryAt: () => CROSS_RETRY_AT, backoffMs: CROSS_BACKOFF_MS, clearBackoff: () => { CROSS_RETRY_AT = 0; } };',
  ].join('\n');
  // 记下每次请求的 URL：单源同源断言（跨仓 manifest 一旦走绝对 URL 就是跨源，浏览器必拦）靠它。
  const spy = async (url, ...rest) => { urls.push(String(url)); return fetchStub(url, ...rest); };
  const api = new Function('fetch', 'REPOS_INFO', 'buildCrossRepoIndex', body)(spy, reposInfo, buildCrossRepoIndex);
  api.urls = urls;
  return api;
}

const okManifest = { ok: true, json: async () => ({ axes: [{ id: 'docs', pages: [{ id: 'x', title: 'X' }] }] }) };
// per-repo 形态：壳跑在本仓端口、跳转仍去 portal（绝对 URL），但 **fetch 必须同源**（走本 server 的 /cross/）。
const REPO_INFO_PER_REPO = { cur: 'alpha', repos: ['alpha', 'beta'], portalRoot: 'http://127.0.0.1:7842/', manifestRoot: '/cross/' };

test('ensureCrossIndex: per-repo 形态下 manifest 请求必须同源（跨端口会被 CORS 拦，本机 server 刻意不发 ACAO）', async () => {
  const api = buildCrossIndexApi(async () => okManifest, REPO_INFO_PER_REPO);
  await api.ensureCrossIndex();
  assert.deepEqual(api.urls, ['/cross/beta/wiki/.manifest.json']);
  for (const u of api.urls) {
    assert.equal(/^https?:/i.test(u), false, `跨仓 manifest 走了跨源绝对 URL（浏览器会拦掉，且每次按键重发）：${u}`);
  }
  assert.equal(api.peek().length, 1);          // 同源路由真的取到了 manifest
});

test('ensureCrossIndex: 瞬时失败（响应都没拿到）→ 复位「未加载」可重试，但压退避窗口挡住按键级重发（R4 🟡#1）', async () => {
  const api = buildCrossIndexApi(async () => { throw new Error('瞬时不可用'); }, REPO_INFO_PER_REPO);
  await api.ensureCrossIndex();
  assert.equal(api.urls.length, 1);
  assert.equal(api.peek(), null);              // 关键：不是「加载过的空结果」，而是「没拿到、可重试」
  assert.ok(api.retryAt() > Date.now(), '瞬时失败必须压上退避窗口');
  assert.ok(api.backoffMs >= 5000, '退避窗口太短挡不住按键级重发');
  await api.ensureCrossIndex();                // 下一次按键（窗口内）
  assert.equal(api.urls.length, 1, '窗口内不得重发——那正是「每次按键重发一批注定失败的请求」的 bug');
  api.clearBackoff();                          // 窗口过去
  await api.ensureCrossIndex();
  assert.equal(api.urls.length, 2, '窗口过后必须真能重试——修复前这里永久停在 1（一次故障即永死）');
});

test('ensureCrossIndex: 确定性失败（拿到 404 = 别的仓没有 manifest）→ 落空数组，不再按键级重发（R4 🟡#1）', async () => {
  const api = buildCrossIndexApi(async () => ({ ok: false, status: 404 }),
    { cur: 'alpha', repos: ['alpha', 'beta'], portalRoot: '/', manifestRoot: '/' });
  await api.ensureCrossIndex();
  assert.deepEqual(api.peek(), [], '确定性失败 = 没有可索引的内容：用空数组（已加载语义），不是 null（可重试语义）');
  assert.equal(api.retryAt(), 0);
  await api.ensureCrossIndex();
  assert.equal(api.urls.length, 1, '404 再试一万次还是 404 —— 不许每次按键重发');
});

test('ensureCrossIndex: 拿到过结果（含真的没有其它仓、含部分成功）→ 保留空数组语义，不再重复请求', async () => {
  let calls = 0;
  const api = buildCrossIndexApi(async () => { calls++; return okManifest; },
    { cur: 'alpha', repos: ['alpha', 'beta'], portalRoot: '/', manifestRoot: '/' });
  await api.ensureCrossIndex();
  assert.equal(api.peek().length, 1);        // 索引真的建起来了
  await api.ensureCrossIndex();
  assert.equal(calls, 1);                    // 已加载 → 不重复请求

  // 真的没有其它仓：空数组（不是 null）——没有更多可拉，不该每次输入都再试
  let solo = 0;
  const apiSolo = buildCrossIndexApi(async () => { solo++; throw new Error('nope'); },
    { cur: 'alpha', repos: ['alpha'], portalRoot: '/', manifestRoot: '/' });
  await apiSolo.ensureCrossIndex();
  assert.deepEqual(apiSolo.peek(), []);
  assert.equal(solo, 0);                     // 一个请求都不发
  await apiSolo.ensureCrossIndex();
  assert.equal(solo, 0);

  // 部分成功 = 结果可用：不复位 null（否则失败的仓会被每次输入反复重拉 → 请求风暴）
  let part = 0;
  const apiPart = buildCrossIndexApi(async url => {
    part++;
    if (url.includes('beta')) throw new Error('beta down');
    return okManifest;
  }, { cur: 'alpha', repos: ['alpha', 'beta', 'gamma'], portalRoot: '/', manifestRoot: '/' });
  await apiPart.ensureCrossIndex();
  assert.equal(apiPart.peek().length, 1);
  await apiPart.ensureCrossIndex();
  assert.equal(part, 2);                     // 只发了一轮（beta + gamma），第二次输入不再请求
});

test('ensureCrossIndex: 重入防护仍生效——在途期间再输入不产生重复请求风暴', async () => {
  let calls = 0, release;
  const gate = new Promise(r => { release = r; });
  const api = buildCrossIndexApi(async () => { calls++; await gate; return okManifest; },
    { cur: 'alpha', repos: ['alpha', 'beta', 'gamma'], portalRoot: '/', manifestRoot: '/' });
  const first = api.ensureCrossIndex();
  const second = api.ensureCrossIndex();     // 在途期间的第二次输入（旧实现靠 CROSS_INDEX=[] 占位挡）
  release();
  await Promise.all([first, second]);
  assert.equal(calls, 2);                    // 每个其它仓各一次：并发输入没有翻倍
  assert.equal(api.peek().length, 2);
});

// 两个「根」的接线（R4 🟡#1）：跳转用 portalRoot（per-repo 下得是 portal 的绝对 URL），
// fetch 用 manifestRoot（必须同源）。抽 wireRepoSwitch 的真源码跑，断的是它写进 REPOS_INFO 的接线结果；
// DOM 当桩（它只 createElement + after）。
function buildRepoSwitch({ fetchStub, base }) {
  const body = [
    'let REPOS_INFO = null;',
    sliceShellFn('async function wireRepoSwitch'),
    'return { wireRepoSwitch, peek: () => REPOS_INFO };',
  ].join('\n');
  const doc = { createElement: () => ({ after() {} }), getElementById: () => ({ after() {} }) };
  return new Function('fetch', 'BASE', 'document', 'location', body)(fetchStub, base, doc, { href: '' });
}

test('wireRepoSwitch: per-repo → manifestRoot 同源 /cross/、portalRoot 仍是 portal 绝对 URL；portal → 两者都是 /', async () => {
  const api = buildRepoSwitch({
    fetchStub: async () => ({ json: async () => ({ repos: ['alpha', 'beta'], portal: 7842, current: 'alpha' }) }),
    base: '/',
  });
  await api.wireRepoSwitch();
  assert.equal(api.peek().manifestRoot, '/cross/', 'per-repo 形态的 manifest 请求必须同源');
  assert.equal(api.peek().portalRoot, 'http://127.0.0.1:7842/', '跳转仍要去 portal（跨仓导航本来就跨源，无 CORS 问题）');
  assert.equal(api.peek().cur, 'alpha');

  const onPortal = buildRepoSwitch({
    fetchStub: async () => ({ json: async () => ({ repos: ['alpha', 'beta'] }) }),
    base: '/alpha/',
  });
  await onPortal.wireRepoSwitch();
  assert.equal(onPortal.peek().manifestRoot, '/', 'portal 形态下壳与其它仓同源，保持相对根');
  assert.equal(onPortal.peek().portalRoot, '/');
  assert.equal(onPortal.peek().cur, 'alpha');
});

// ===========================================================================
// P4 消费端 API（设计规格 §11）：map / glossary / gates / config / backend probe
// 口径：动态内容一律 no-store；错误返回 JSON {error}；PUT /api/config 只写 .state/sync.json。
// ===========================================================================
function p4Fixture() {
  const root = mkdtempSync(join(tmpdir(), 'lore-p4-api-'));
  mkdirSync(join(root, '.state'), { recursive: true });
  mkdirSync(join(root, 'wiki'), { recursive: true });
  writeFileSync(join(root, 'wiki', '.manifest.json'), JSON.stringify({ generated: 'g1', axes: [] }));
  writeFileSync(join(root, 'map.json'), JSON.stringify({
    version: 1,
    generated: { at: '2026-12-04T00:20:00+08:00', sha: 'abc1234' },
    modules: [{ id: 'lib/hook.js', layer: 0, layerName: '入口层', sources: ['lib/hook.js'], upstream: [], downstream: [] }],
    edges: [], entryPoints: [], tour: [{ step: 1, module: 'lib/hook.js', why: '入口' }], unresolved: [],
  }));
  writeFileSync(join(root, 'glossary.json'), JSON.stringify({
    version: 1,
    terms: [{ term: '原子', plain: '一条最小的记录。', appearsIn: ['lib/hook.js'], source: 'symbol' }],
  }));
  writeFileSync(join(root, '.state', 'gates.json'), JSON.stringify({
    version: 1, pages: { 'lib/hook.js': { warnings: [], failures: 0 } },
  }));
  return root;
}

const jsonGet = (port, path) => fetch('http://127.0.0.1:' + port + path);

test('GET /api/map: 返回 map.json（模块/边/路线）+ no-store；缺失 404、坏 JSON 500 且不泄露绝对路径', async () => {
  const root = p4Fixture();
  const server = createServer(root);
  const port = await listen(server);
  try {
    const r = await jsonGet(port, '/api/map');
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('cache-control'), 'no-store');
    assert.equal(r.headers.get('content-type'), 'application/json; charset=utf-8');
    const body = await r.json();
    assert.equal(body.version, 1);
    assert.equal(body.modules[0].id, 'lib/hook.js');
    assert.equal(body.tour.length, 1);

    // 缺失 → 404 JSON（壳据此显示「地图取不到」的可见错误态）
    const empty = syncFixture();
    const s2 = createServer(empty);
    const p2 = await listen(s2);
    try {
      const miss = await jsonGet(p2, '/api/map');
      assert.equal(miss.status, 404);
      assert.match((await miss.json()).error, /map\.json missing/);
      // 坏 JSON → 500 JSON；错误文案不暴露仓库外的绝对路径
      writeFileSync(join(empty, 'map.json'), '{ broken');
      const bad = await jsonGet(p2, '/api/map');
      assert.equal(bad.status, 500);
      const text = await bad.text();
      assert.equal(text.includes(empty), false, '错误里不许出现绝对路径');
      assert.match(JSON.parse(text).error, /map\.json/);
    } finally { s2.close(); rmSync(empty, { recursive: true, force: true }); }

    // 方法不对 → 405 JSON
    const post = await fetch('http://127.0.0.1:' + port + '/api/map', { method: 'POST' });
    assert.equal(post.status, 405);
    assert.equal((await post.json()).error, 'method not allowed');
  } finally { server.close(); rmSync(root, { recursive: true, force: true }); }
});

test('GET /api/glossary: 未生成 = 空态 200（不是错误）；有效文件原样返回；坏文件 500', async () => {
  const root = p4Fixture();
  const server = createServer(root);
  const port = await listen(server);
  try {
    const r = await jsonGet(port, '/api/glossary');
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('cache-control'), 'no-store');
    const body = await r.json();
    assert.equal(body.terms.length, 1);
    assert.equal(body.terms[0].term, '原子');

    const empty = syncFixture();
    rmSync(join(empty, 'glossary.json'), { force: true });
    const s2 = createServer(empty);
    const p2 = await listen(s2);
    try {
      const miss = await jsonGet(p2, '/api/glossary');
      assert.equal(miss.status, 200);                       // 空态由壳渲染，不是错误页
      assert.deepEqual(await miss.json(), { version: 1, terms: [] });
      writeFileSync(join(empty, 'glossary.json'), JSON.stringify({ version: 1 }));
      const bad = await jsonGet(p2, '/api/glossary');
      assert.equal(bad.status, 500);
      assert.match((await bad.json()).error, /glossary\.json/);
    } finally { s2.close(); rmSync(empty, { recursive: true, force: true }); }
  } finally { server.close(); rmSync(root, { recursive: true, force: true }); }
});

test('GET /api/gates: 缺文件 → 空占位（pages:{}）；有效记录原样返回；坏文件 500', async () => {
  const root = p4Fixture();
  const server = createServer(root);
  const port = await listen(server);
  try {
    const r = await jsonGet(port, '/api/gates');
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('cache-control'), 'no-store');
    assert.equal((await r.json()).pages['lib/hook.js'].failures, 0);

    const empty = syncFixture();
    const s2 = createServer(empty);
    const p2 = await listen(s2);
    try {
      const miss = await jsonGet(p2, '/api/gates');
      assert.equal(miss.status, 200);
      assert.deepEqual(await miss.json(), { version: 1, pages: {} });
      mkdirSync(join(empty, '.state'), { recursive: true });
      writeFileSync(join(empty, '.state', 'gates.json'), JSON.stringify({ version: 1 }));
      const bad = await jsonGet(p2, '/api/gates');
      assert.equal(bad.status, 500);
      assert.match((await bad.json()).error, /gates\.json/);
    } finally { s2.close(); rmSync(empty, { recursive: true, force: true }); }
  } finally { server.close(); rmSync(root, { recursive: true, force: true }); }
});

test('GET /api/config: 默认值 + 五个写手（后三个未启用）+ 预算读数（只读）', async () => {
  const root = p4Fixture();
  const server = createServer(root);
  const port = await listen(server);
  try {
    const r = await jsonGet(port, '/api/config');
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('cache-control'), 'no-store');
    const body = await r.json();
    assert.equal(body.mode, 'notify');
    assert.equal(body.writer, 'mcode');
    assert.deepEqual(body.enabled, ['mcode', 'dsh']);
    assert.deepEqual(body.writers.map(w => w.name), ['mcode', 'dsh', 'claude', 'codex', 'opencode']);
    assert.deepEqual(body.writers.map(w => w.enabled), [true, true, false, false, false]);
    assert.deepEqual(body.budget, { configured: false, budget: null, dimension: 'calls' });
    assert.equal(body.model, null);
  } finally { server.close(); rmSync(root, { recursive: true, force: true }); }
});

test('PUT /api/config: 写入 .state/sync.json（只写这一个文件）；读回一致；非法不落盘', async () => {
  const root = p4Fixture();
  const server = createServer(root);
  const port = await listen(server);
  const put = body => fetch('http://127.0.0.1:' + port + '/api/config', {
    method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  try {
    const ok = await put({ writer: 'dsh', model: '', effort: 'high', rules: '例子用中文变量名', mode: 'auto' });
    assert.equal(ok.status, 200);
    const body = await ok.json();
    assert.equal(body.ok, true);
    assert.equal(body.config.writer, 'dsh');
    assert.equal(body.config.mode, 'auto');
    assert.equal(body.config.effort, 'high');
    assert.equal(body.config.model, null);                 // 空串 = 清空
    assert.equal(body.config.rules, '例子用中文变量名');

    // 只写 sync.json：sync.json 里有全部新字段，没有凭空造 budget.json 等文件
    const state = join(root, '.state');
    const raw = JSON.parse(readFileSync(join(state, 'sync.json'), 'utf8'));
    assert.equal(raw.writer, 'dsh');
    assert.equal(raw.mode, 'auto');
    assert.equal(raw.model, undefined);                    // null 不留键
    assert.equal(existsSync(join(state, 'budget.json')), false);

    const readBack = await (await jsonGet(port, '/api/config')).json();
    assert.equal(readBack.writer, 'dsh');
    assert.equal(readBack.mode, 'auto');

    // 非法：未启用写手 / 未知字段 / 非法档位 / 坏 JSON —— 400 且不改盘
    assert.equal((await put({ writer: 'claude' })).status, 400);
    assert.equal((await put({ nope: 1 })).status, 400);
    assert.equal((await put({ mode: 'hyper' })).status, 400);
    const badJson = await fetch('http://127.0.0.1:' + port + '/api/config', {
      method: 'PUT', headers: { 'content-type': 'application/json' }, body: '{',
    });
    assert.equal(badJson.status, 400);
    const after = await (await jsonGet(port, '/api/config')).json();
    assert.equal(after.writer, 'dsh');
    assert.equal(after.mode, 'auto');

    // 非 localhost Host → 403（PUT 与 POST 同权，防 DNS-rebinding）
    const status403 = await new Promise((resolve, reject) => {
      const rq = http.request(
        { host: '127.0.0.1', port, path: '/api/config', method: 'PUT',
          headers: { 'content-type': 'application/json', host: 'evil.example' } },
        res => { res.resume(); resolve(res.statusCode); });
      rq.on('error', reject);
      rq.end(JSON.stringify({ writer: 'mcode' }));
    });
    assert.equal(status403, 403);
    assert.equal((await (await jsonGet(port, '/api/config')).json()).writer, 'dsh');   // 403 没改盘
  } finally { server.close(); rmSync(root, { recursive: true, force: true }); }
});

test('GET/PUT /api/prefs: 外观落 .state/prefs.json（原子写）；白名单外 400；缺失 → 默认值', async () => {
  const root = p4Fixture();
  const server = createServer(root);
  const port = await listen(server);
  const get = async () => (await jsonGet(port, '/api/prefs')).json();
  const put = body => fetch('http://127.0.0.1:' + port + '/api/prefs', {
    method: 'PUT', headers: { 'content-type': 'application/json' },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
  const readFile = () => JSON.parse(readFileSync(join(root, '.state', 'prefs.json'), 'utf8'));
  try {
    // 从没存过 → 200 + 默认值 + updatedAt:null（不是 500，也不落盘）
    const initial = await jsonGet(port, '/api/prefs');
    assert.equal(initial.status, 200);
    assert.equal(initial.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await initial.json(), { theme: 'dark', accent: 'blue', updatedAt: null });
    assert.equal(existsSync(join(root, '.state', 'prefs.json')), false, 'GET 只读，不落盘');

    // PUT 只给 theme：accent 由当前值补全；文件形状固定 {theme, accent, updatedAt}
    const ok = await put({ theme: 'sepia' });
    assert.equal(ok.status, 200);
    assert.equal((await ok.json()).ok, true);
    const saved = readFile();
    assert.deepEqual(Object.keys(saved).sort(), ['accent', 'theme', 'updatedAt']);
    assert.equal(saved.theme, 'sepia');
    assert.equal(saved.accent, 'blue');
    assert.equal(typeof saved.updatedAt, 'string');
    assert.deepEqual(await get(), saved, 'GET 读回同一份（服务端才是跨 iframe 分区的真源）');

    // 补丁语义：只改 accent 不动 theme
    assert.equal((await put({ accent: 'gold' })).status, 200);
    const patched = readFile();
    assert.deepEqual([patched.theme, patched.accent], ['sepia', 'gold']);

    // 重建 server（宿主重启 / 换端口）→ 仍是服务端那份，不依赖 localStorage
    const restarted = createServer(root);
    const p2 = await listen(restarted);
    try { assert.deepEqual(await (await jsonGet(p2, '/api/prefs')).json(), patched); }
    finally { restarted.close(); }

    // 白名单外 / 非法值 / 坏 JSON → 400 且不落盘
    for (const body of [{ theme: 'neon' }, { accent: 'pink' }, { nope: 1 }, { theme: 5 }, { theme: 'dark', nope: 1 }, []]) {
      assert.equal((await put(body)).status, 400, JSON.stringify(body));
    }
    assert.equal((await put('{')).status, 400);
    assert.deepEqual(readFile(), patched, '400 一次都不改盘');

    // 原子写：目录里只留 prefs.json，没有 tmp 残留
    assert.deepEqual(readdirSync(join(root, '.state')).filter(f => f.startsWith('prefs.json')), ['prefs.json']);

    // 非 localhost Host → 403（PUT 与 POST 同权，防 DNS-rebinding）
    const status403 = await new Promise((resolve, reject) => {
      const rq = http.request(
        { host: '127.0.0.1', port, path: '/api/prefs', method: 'PUT',
          headers: { 'content-type': 'application/json', host: 'evil.example' } },
        res => { res.resume(); resolve(res.statusCode); });
      rq.on('error', reject);
      rq.end(JSON.stringify({ theme: 'light' }));
    });
    assert.equal(status403, 403);
    assert.deepEqual(readFile(), patched);

    // 非 GET/PUT → 405
    assert.equal((await fetch('http://127.0.0.1:' + port + '/api/prefs', { method: 'DELETE' })).status, 405);

    // 文件坏了 → GET 回默认值（不 500）
    writeFileSync(join(root, '.state', 'prefs.json'), '{ broken');
    assert.deepEqual(await get(), { theme: 'dark', accent: 'blue', updatedAt: null });
  } finally { server.close(); rmSync(root, { recursive: true, force: true }); }
});

test('POST /api/backend/probe: 探活结果结构化（注入 probeFn）；未知写手 400；失败也 500 JSON', async () => {
  const root = p4Fixture();
  const calls = [];
  const server = createServer(root, { probeFn: async ({ order }) => { calls.push(order); return order.includes('mcode') ? ['mcode'] : []; } });
  const port = await listen(server);
  try {
    const r = await fetch('http://127.0.0.1:' + port + '/api/backend/probe', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ backend: 'mcode' }),
    });
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('cache-control'), 'no-store');
    const body = await r.json();
    assert.equal(body.ok, true);
    assert.deepEqual(body.available, ['mcode']);
    assert.equal(body.backends.mcode.ok, true);
    assert.equal(body.backends.dsh.ok, false);
    assert.equal(body.backends.dsh.enabled, true);
    assert.equal(body.backends.claude.enabled, false);
    assert.equal(Number.isFinite(body.elapsedMs), true);
    assert.deepEqual(calls[0], ['mcode']);

    const unknown = await fetch('http://127.0.0.1:' + port + '/api/backend/probe', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ backend: 'ghost' }),
    });
    assert.equal(unknown.status, 400);

    // 探测抛错 = 明确失败（绝不假装可用）
    const broken = createServer(root, { probeFn: async () => { throw new Error('probe exploded'); } });
    const p2 = await listen(broken);
    try {
      const fail = await fetch('http://127.0.0.1:' + p2 + '/api/backend/probe', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({}),
      });
      assert.equal(fail.status, 500);
      assert.match((await fail.json()).error, /probe exploded/);
    } finally { broken.close(); }
  } finally { server.close(); rmSync(root, { recursive: true, force: true }); }
});

// 计划 §7.36（t-76）：dsh 写手可以走插件桥。探测端点必须把 via 透出来——
// 设置页据此说「可用（经 DSH 插件桥）」，而不是只给一个名字让人猜它是 CLI 还是桥。
test('POST /api/backend/probe: via 透传（dsh 经插件桥 → via.plugin-bridge + backends.dsh.via）', async () => {
  const root = p4Fixture();
  const server = createServer(root, {
    probeFn: async () => ({
      available: ['dsh'],
      reasons: {},
      via: { dsh: 'plugin-bridge' },
    }),
  });
  const port = await listen(server);
  try {
    const r = await fetch('http://127.0.0.1:' + port + '/api/backend/probe', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ backend: 'dsh' }),
    });
    assert.equal(r.status, 200);
    const body = await r.json();
    assert.equal(body.ok, true);
    assert.deepEqual(body.available, ['dsh']);
    assert.equal(body.via.dsh, 'plugin-bridge');
    assert.equal(body.backends.dsh.ok, true);
    assert.equal(body.backends.dsh.via, 'plugin-bridge');
    assert.equal(body.backends.mcode.via, undefined, '没走桥的写手不带 via');

    // 老注入口径（只有可用名单）→ via 为 {}，响应形状不变（既有的设置页照常工作）。
    const legacy = createServer(root, { probeFn: async () => ['mcode'] });
    const p2 = await listen(legacy);
    try {
      const oldBody = await (await fetch('http://127.0.0.1:' + p2 + '/api/backend/probe', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ backend: 'mcode' }),
      })).json();
      assert.deepEqual(oldBody.via, {});
      assert.equal(oldBody.backends.mcode.via, undefined);
    } finally { legacy.close(); }
  } finally { server.close(); rmSync(root, { recursive: true, force: true }); }
});

test('GET /api/writer/options: 白名单命令 → providerId/modelId 选项；失败降级空；缓存 60s；非 GET 405', async () => {
  const root = p4Fixture();
  const calls = [];
  const okExec = (cmd, opts) => {
    calls.push({ cmd, opts });
    return JSON.stringify({
      providers: [
        { providerId: 'custom_provider:x', models: [{ modelId: 'glm-5', displayName: 'GLM-5' }, { modelId: 'kimi' }] },
        { name: 'no-id-provider', models: [{ modelId: 'ignored' }] },   // 缺 providerId → 整条跳过
      ],
    });
  };
  let clock = 1000;
  // minimax 那份显式指向不存在的文件：这条用例只验 mcode 来源，绝不读本机真实 ~/.minimax/config.yaml。
  // bridgeEnv: {} = 本用例只验两源（绝不读本机真实的 LORE_WRITER_BRIDGE，避免测试依赖环境）。
  const server = createServer(root, { writerExec: okExec, now: () => clock, writerMinimaxPath: join(root, 'no-such-minimax.yaml'), bridgeEnv: {} });
  const port = await listen(server);
  const get = () => jsonGet(port, '/api/writer/options');
  try {
    const r = await get();
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await r.json(), {
      models: [
        { value: 'custom_provider:x/glm-5', label: 'GLM-5' },
        { value: 'custom_provider:x/kimi', label: 'kimi' },
      ],
      efforts: ['off', 'low', 'medium', 'high', 'max'],
      source: 'mcode',
    });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].cmd, 'mcode provider list --json', '唯一允许执行的命令（命令字符串写死，不接用户输入）');
    assert.equal(calls[0].opts.encoding, 'utf8');
    assert.equal(calls[0].opts.timeout, 30000);

    // 60 秒内命中缓存（每次打开设置页都 spawn 一次是浪费）；过期后重取
    clock += 59_000;
    await get();
    assert.equal(calls.length, 1, '60 秒内不重复执行命令');
    clock += 2_000;
    await get();
    assert.equal(calls.length, 2, '缓存过期后重新取');

    // 失败（缺失 / 超时 / 非零退出）→ 降级空列表，不报错（设置页据此回退文本框）
    const failing = createServer(root, {
      writerExec: () => { throw new Error('ENOENT: mcode not found'); },
      writerMinimaxPath: join(root, 'no-such-minimax.yaml'),
      bridgeEnv: {},
    });
    const p2 = await listen(failing);
    try {
      const f = await jsonGet(p2, '/api/writer/options');
      assert.equal(f.status, 200);
      assert.deepEqual(await f.json(), { models: [], efforts: ['off', 'low', 'medium', 'high', 'max'], source: 'mcode' });
    } finally { failing.close(); }

    // 非 GET → 405
    assert.equal((await fetch('http://127.0.0.1:' + port + '/api/writer/options', { method: 'POST' })).status, 405);
  } finally { server.close(); rmSync(root, { recursive: true, force: true }); }
});

// 计划 §7.35-B（owner 实测）：mcode 的托管 provider 把 models 报成 []，真实模型清单在
// ~/.minimax/config.yaml 的 provider.<name>.models 键下 → 只有这份文件时也要能选出 minimax 系列。
test('GET /api/writer/options：只有 ~/.minimax/config.yaml（注入假文件）也返回 minimax 候选；文件缺失不报错', async () => {
  const root = p4Fixture();
  const minimaxPath = join(root, 'minimax-config.yaml');
  writeFileSync(minimaxPath, [
    'logLevel: info',
    'provider:',
    '  minimax:',
    '    name: MiniMax',
    '    options:',
    '      apiKey: sk-should-never-be-read',
    '      baseURL: https://example.invalid/v1',
    '    models:',
    '      MiniMax-M3:',
    '        name: M3',
    '        reasoning: true',
    '        limit:',
    '          context: 512000',
    '      MiniMax-M4:',
    '        name: M4',
    '        variants:',
    '          thinking:',
    '            thinking:',
    '              type: adaptive',
    '  otherhost:',
    '    models:',
    '      SomeModel-1:',
    '        name: S1',
    '',
  ].join('\n'));
  // mcode 这条路故意不可用：证明候选完全来自 config.yaml（不是编造、也不是 mcode 回显）。
  const server = createServer(root, {
    writerExec: () => { throw new Error('mcode missing'); },
    writerMinimaxPath: minimaxPath,
    bridgeEnv: {},
  });
  const port = await listen(server);
  const get = () => jsonGet(port, '/api/writer/options');
  try {
    const r = await get();
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('cache-control'), 'no-store');
    const body = await r.json();
    assert.deepEqual(body.models, [
      { value: 'minimax/MiniMax-M3', label: 'MiniMax-M3' },
      { value: 'minimax/MiniMax-M4', label: 'MiniMax-M4' },
      { value: 'otherhost/SomeModel-1', label: 'SomeModel-1' },
    ], '按 value 稳定排序、去重；只取 models 的键名');
    assert.deepEqual(body.efforts, ['off', 'low', 'medium', 'high', 'max']);
    assert.equal(JSON.stringify(body).includes('sk-should-never-be-read'), false, '受限解析：绝不把 apiKey 读出来');
    assert.equal(JSON.stringify(body).includes('baseURL'), false);

    // 文件缺失（这条 server 用同一个 exec 桩、另一个路径）→ 空列表，不报错、不编造。
    const missing = createServer(root, {
      writerExec: () => { throw new Error('mcode missing'); },
      writerMinimaxPath: join(root, 'no-such-minimax.yaml'),
      bridgeEnv: {},
    });
    const p2 = await listen(missing);
    try {
      const r2 = await jsonGet(p2, '/api/writer/options');
      assert.equal(r2.status, 200);
      assert.deepEqual((await r2.json()).models, []);
    } finally { missing.close(); }

    // 两个来源合并去重 + 稳定排序：同一 exec 桩换成能给 models 的 mcode 输出，重复项只留一条。
    const merged = createServer(root, {
      writerExec: () => JSON.stringify({
        providers: [{ providerId: 'minimax', models: [{ modelId: 'MiniMax-M3', displayName: 'M3 (mcode)' }] }],
      }),
      writerMinimaxPath: minimaxPath,
      bridgeEnv: {},
    });
    const p3 = await listen(merged);
    try {
      const body3 = await (await jsonGet(p3, '/api/writer/options')).json();
      assert.deepEqual(body3.models, [
        { value: 'minimax/MiniMax-M3', label: 'M3 (mcode)' },     // 先到先得：mcode 的友好名保留
        { value: 'minimax/MiniMax-M4', label: 'MiniMax-M4' },
        { value: 'otherhost/SomeModel-1', label: 'SomeModel-1' },
      ]);
    } finally { merged.close(); }
  } finally { server.close(); rmSync(root, { recursive: true, force: true }); }
});

// 计划 §7.37-4：设置页模型候选的**来源③** = 宿主 llm 清单（插件 GET /dsh-lore/llm/models）。
// 桥可用时引擎去要一份，合并去重；把桥 URL 的路径换成 /dsh-lore/llm/models，带上令牌与 Origin。
test('GET /api/writer/options：来源③ 宿主 llm 模型合并去重（host 标记）；取不到静默跳过', async () => {
  const root = p4Fixture();
  assert.equal(hostModelsUrl('http://127.0.0.1:7511/dsh-lore/write'), 'http://127.0.0.1:7511/dsh-lore/llm/models');
  assert.equal(hostModelsUrl('not a url'), null);

  const bridgeEnv = {
    LORE_WRITER_BRIDGE: 'http://127.0.0.1:7511/dsh-lore/write',
    LORE_WRITER_TOKEN: 'tok-123',
  };
  const calls = [];
  const hostFetch = async (url, init) => {
    calls.push({ url, init });
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({
        ok: true,
        models: [
          { value: 'deepseek-official/deepseek-flash', label: 'DeepSeek Flash' },
          { value: 'minimax/MiniMax-M4', label: 'MiniMax-M4' },     // 与前两源重复 → 只打 host 标记
          { value: 'deepseek-official/deepseek-flash', label: 'dup' },
        ],
      }),
    };
  };
  const server = createServer(root, {
    writerExec: () => JSON.stringify({ providers: [{ providerId: 'minimax', models: [{ modelId: 'MiniMax-M4' }] }] }),
    writerMinimaxPath: join(root, 'no-such-minimax.yaml'),
    bridgeEnv,
    hostFetch,
  });
  const port = await listen(server);
  try {
    const body = await (await jsonGet(port, '/api/writer/options')).json();
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, 'http://127.0.0.1:7511/dsh-lore/llm/models', '只换路径，端口与源不变');
    assert.equal(calls[0].init.method, 'GET');
    assert.equal(calls[0].init.headers['x-lore-writer-token'], 'tok-123');
    assert.equal(calls[0].init.headers.origin, 'http://127.0.0.1:7511', '插件侧的同源闸要求带 Origin');
    assert.deepEqual(body.models, [
      { value: 'deepseek-official/deepseek-flash', label: 'DeepSeek Flash', host: true },
      { value: 'minimax/MiniMax-M4', label: 'MiniMax-M4', host: true },
    ], '去重 + 稳定排序 + 来自宿主的条目标 host:true（设置页据此在 dsh 时优先展示并标「宿主」）');
    assert.deepEqual(body.host, { ok: true, count: 2 });
  } finally { server.close(); }

  // 桥配了但取不到（端点没挂 / 网络坏）：候选回退现有两源，只附一条诊断，不报错、不 500。
  const failing = createServer(root, {
    writerExec: () => JSON.stringify({ providers: [{ providerId: 'minimax', models: [{ modelId: 'MiniMax-M4' }] }] }),
    writerMinimaxPath: join(root, 'no-such-minimax.yaml'),
    bridgeEnv,
    hostFetch: async () => { throw new Error('connect ECONNREFUSED 127.0.0.1:7511'); },
  });
  const p2 = await listen(failing);
  try {
    const body2 = await (await jsonGet(p2, '/api/writer/options')).json();
    assert.deepEqual(body2.models, [{ value: 'minimax/MiniMax-M4', label: 'MiniMax-M4' }]);
    assert.deepEqual(body2.host, { ok: false, reason: 'unreachable' });
    // 端点 404（插件没挂这条路由）同样是「少一源」，不是错误。
    const notMounted = createServer(root, {
      writerExec: () => { throw new Error('mcode missing'); },
      writerMinimaxPath: join(root, 'no-such-minimax.yaml'),
      bridgeEnv,
      hostFetch: async () => ({ ok: false, status: 404, text: async () => 'not found' }),
    });
    const p3 = await listen(notMounted);
    try {
      const body3 = await (await jsonGet(p3, '/api/writer/options')).json();
      assert.deepEqual(body3.models, []);
      assert.deepEqual(body3.host, { ok: false, reason: 'http-404' });
    } finally { notMounted.close(); }
  } finally { failing.close(); }

  // 没配桥 = 旧行为：响应逐字不含 host 字段，也**一次请求都不发**。
  const legacyCalls = [];
  const legacy = createServer(root, {
    writerExec: () => { throw new Error('mcode missing'); },
    writerMinimaxPath: join(root, 'no-such-minimax.yaml'),
    bridgeEnv: {},
    hostFetch: async (...args) => { legacyCalls.push(args); throw new Error('不该被调用'); },
  });
  const p4 = await listen(legacy);
  try {
    const body4 = await (await jsonGet(p4, '/api/writer/options')).json();
    assert.equal('host' in body4, false);
    assert.equal(legacyCalls.length, 0, '没配桥就不该发任何宿主请求');
  } finally { legacy.close(); rmSync(root, { recursive: true, force: true }); }
});

test('P4 API: 五个新端点都发 cache-control: no-store（动态内容不缓存）', async () => {
  const root = p4Fixture();
  const server = createServer(root, { probeFn: async () => ['mcode'] });
  const port = await listen(server);
  try {
    const gets = ['/api/map', '/api/glossary', '/api/gates', '/api/config'];
    for (const path of gets) {
      const r = await jsonGet(port, path);
      assert.equal(r.headers.get('cache-control'), 'no-store', path);
    }
    const probe = await fetch('http://127.0.0.1:' + port + '/api/backend/probe', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({}),
    });
    assert.equal(probe.headers.get('cache-control'), 'no-store');
  } finally { server.close(); rmSync(root, { recursive: true, force: true }); }
});
// ---------------------------------------------------------------------------
// 首页五屏 S3：POST /api/home/refresh（串行）+ GET /api/failures（只读）
// ---------------------------------------------------------------------------
test('homeRefreshKey：Windows 归一小写（同一目录不同大小写共享一把闸）；POSIX 大小写敏感', () => {
  // 非 Windows 不能 toLowerCase：/repo 与 /Repo 是两个不同仓库，误共享闸会让第二个仓库永远 busy。
  assert.notEqual(homeRefreshKey('lore-repo-a', 'linux'), homeRefreshKey('LORE-REPO-A', 'linux'));
  assert.notEqual(homeRefreshKey('lore-repo-a', 'darwin'), homeRefreshKey('LORE-REPO-A', 'darwin'));
  // Windows 路径大小写不敏感：同一目录的不同写法必须落到同一把闸。
  assert.equal(homeRefreshKey('lore-repo-a', 'win32'), homeRefreshKey('LORE-REPO-A', 'win32'));
});

test('POST /api/home/refresh：只跑本地 lore home，串行（第二次 busy），非 POST 405', async () => {
  const root = p4Fixture();
  const spawned = [];
  const server = createServer(root, {
    spawnFn: (cmd, args) => { spawned.push([cmd, args]); return { unref() {}, once() {} }; },   // 永不 exit → 串行闸保持
    probeFn: async () => ['mcode'],   // 刷新前会先问写手可用性（计划 §7.35-A）：测试里注入，不 spawn 真 CLI
  });
  const port = await listen(server);
  try {
    const r = await fetch('http://127.0.0.1:' + port + '/api/home/refresh', { method: 'POST' });
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('cache-control'), 'no-store');
    const body = await r.json();
    assert.equal(body.started, true);
    assert.match(body.jobId, /^home-/);
    assert.equal(spawned.length, 1);
    assert.match(spawned[0][1][0], /lib[\\/]cli\.js$/);
    assert.equal(spawned[0][1][1], 'home');
    assert.equal(spawned[0][1][2], root);

    const again = await fetch('http://127.0.0.1:' + port + '/api/home/refresh', { method: 'POST' });
    assert.deepEqual(await again.json(), { busy: true });
    assert.equal(spawned.length, 1, '串行：同一时间只启动一个');

    for (const method of ['GET', 'PUT', 'DELETE']) {
      const bad = await fetch('http://127.0.0.1:' + port + '/api/home/refresh', { method });
      assert.equal(bad.status, 405);
      assert.equal((await bad.json()).error, 'method not allowed');
    }
    // 不接受参数：带 body 也不改变行为（只跑本地的 lore home）
    const withBody = await fetch('http://127.0.0.1:' + port + '/api/home/refresh', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ cmd: 'rm -rf /' }),
    });
    assert.equal(withBody.status, 200);
    assert.equal((await withBody.json()).busy, true);
  } finally { server.close(); rmSync(root, { recursive: true, force: true }); }
});

// 计划 §7.41-4（台账 t-81）：手动重试可换写手——?backend=mcode|dsh 透传成 `lore home --backend <name>`；
// 缺省 argv 与改动前逐字一致（不带旗标）；非法值 400 且**不 spawn**（绝不静默回落 auto）。
test('POST /api/home/refresh?backend=dsh|mcode：透传 --backend；缺省不带旗标；非法值 400 不 spawn', async () => {
  const root = p4Fixture();
  const spawned = [];
  const probes = [];
  const server = createServer(root, {
    // 立刻 exit → 串行闸释放，同一 root 连续启动多次
    spawnFn: (cmd, args) => { spawned.push([cmd, args]); return { unref() {}, once(ev, cb) { if (ev === 'exit') cb(0); } }; },
    probeFn: async (opts) => { probes.push(opts); return ['mcode', 'dsh']; },
  });
  const port = await listen(server);
  const base = 'http://127.0.0.1:' + port + '/api/home/refresh';
  try {
    // 指定写手：argv = [cli.js, home, root, --backend, dsh]；探活只探被指定的那个
    const one = await (await fetch(base + '?backend=dsh', { method: 'POST' })).json();
    assert.equal(one.started, true);
    assert.equal(spawned.length, 1);
    assert.match(spawned[0][1][0], /lib[\\/]cli\.js$/);
    assert.deepEqual(spawned[0][1].slice(1), ['home', root, '--backend', 'dsh']);
    assert.deepEqual(probes[0].order, ['dsh'], '指定写手时只探它（否则别的写手可用会盖住它不可用）');

    // 换一个写手：mcode
    const two = await (await fetch(base + '?backend=mcode', { method: 'POST' })).json();
    assert.equal(two.started, true);
    assert.deepEqual(spawned[1][1].slice(1), ['home', root, '--backend', 'mcode']);
    assert.deepEqual(probes[1].order, ['mcode']);

    // 缺省：形状与改动前一致（不带 --backend），探活整条 enabled 链
    const dflt = await (await fetch(base, { method: 'POST' })).json();
    assert.equal(dflt.started, true);
    assert.deepEqual(spawned[2][1].slice(1), ['home', root]);
    assert.deepEqual(probes[2].order, ['mcode', 'dsh']);

    // 非法值：400 + 点名可选值；不 spawn、不探活（错误发生在任何动作之前）
    for (const bad of ['claude', '', 'mcode; rm -rf /']) {
      const r = await fetch(base + '?backend=' + encodeURIComponent(bad), { method: 'POST' });
      assert.equal(r.status, 400, JSON.stringify(bad));
      assert.match((await r.json()).error, /unknown backend/);
    }
    assert.equal(spawned.length, 3, '非法写手绝不启动子进程');
    assert.equal(probes.length, 3, '非法写手连探活都不做');

    // 指定写手不可用 → 503 只点名它（不拿另一个写手的「可用」掩盖）
    const half = createServer(root, {
      spawnFn: (cmd, args) => { spawned.push([cmd, args]); return { unref() {}, once() {} }; },
      probeFn: async () => ({ available: [], reasons: { dsh: { kind: 'bin-missing', message: '本机 PATH 里找不到 dsh 命令' } } }),
    });
    const p2 = await listen(half);
    try {
      const r = await fetch('http://127.0.0.1:' + p2 + '/api/home/refresh?backend=dsh', { method: 'POST' });
      assert.equal(r.status, 503);
      const body = await r.json();
      assert.match(body.error, /dsh：本机 PATH 里找不到 dsh 命令/);
      assert.doesNotMatch(body.error, /mcode：/, '指定 dsh 时不该把 mcode 的原因也报出来');
      assert.deepEqual(body.writers, ['dsh']);
      assert.equal(spawned.length, 3, '写手不可用不启动子进程');
    } finally { half.close(); }
  } finally { server.close(); rmSync(root, { recursive: true, force: true }); }
});

test('POST /api/home/refresh：子进程退出即释放串行闸（失败也不会永久 busy）', async () => {
  const root = p4Fixture();
  const server = createServer(root, {
    // 立刻 exit → 闸必须释放，下一次请求还能启动
    spawnFn: () => ({ unref() {}, once(ev, cb) { if (ev === 'exit') cb(0); } }),
    probeFn: async () => ['mcode'],
  });
  const port = await listen(server);
  try {
    const first = await (await fetch('http://127.0.0.1:' + port + '/api/home/refresh', { method: 'POST' })).json();
    assert.equal(first.started, true);
    const second = await (await fetch('http://127.0.0.1:' + port + '/api/home/refresh', { method: 'POST' })).json();
    assert.equal(second.started, true, '上一个已退出 → 不是 busy');
    assert.notEqual(second.jobId, first.jobId);
  } finally { server.close(); rmSync(root, { recursive: true, force: true }); }
});


test('POST /api/home/refresh：在飞标记带时间戳，超过生成超时（25 分钟）自动过期放行（挂死不永久 busy）', async () => {
  const root = p4Fixture();
  const spawned = [];
  let clock = 1_700_000_000_000;
  const server = createServer(root, {
    // 永不 exit → 模拟子进程挂死：串行闸只能靠 TTL 放行。
    spawnFn: (cmd, args) => { spawned.push([cmd, args]); return { unref() {}, once() {} }; },
    refreshTtlMs: HOME_REFRESH_TTL_MS,
    now: () => clock,
    probeFn: async () => ['mcode'],
  });
  const port = await listen(server);
  try {
    assert.equal(HOME_REFRESH_TTL_MS, 25 * 60 * 1000, 'TTL = 生成超时 25 分钟');
    const first = await (await fetch('http://127.0.0.1:' + port + '/api/home/refresh', { method: 'POST' })).json();
    assert.equal(first.started, true);
    assert.equal(spawned.length, 1);
    // TTL 未到 → 仍是 busy（不会因为第二个请求就放行）。
    clock += HOME_REFRESH_TTL_MS - 1;
    assert.deepEqual(await (await fetch('http://127.0.0.1:' + port + '/api/home/refresh', { method: 'POST' })).json(), { busy: true });
    assert.equal(spawned.length, 1);
    // TTL 到（>= 25 分钟）→ 旧标记过期，放行新的一次。
    clock += 1;
    const third = await (await fetch('http://127.0.0.1:' + port + '/api/home/refresh', { method: 'POST' })).json();
    assert.equal(third.started, true, '过期后必须放行，不能永久 busy');
    assert.notEqual(third.jobId, first.jobId);
    assert.equal(spawned.length, 2);
  } finally { server.close(); rmSync(root, { recursive: true, force: true }); }
});

// 计划 §7.35-A：没有可用写手时，刷新端点必须点名「哪个写手、为什么」——
// 以前只剩一句「写手不可用」，用户无法判断该装 dsh、重新登录 mcode，还是等超时缓解。
test('POST /api/home/refresh：没有可用写手 → 503 点名写手与原因（dsh CLI 不在 PATH / mcode 超时），且不启动子进程', async () => {
  const root = p4Fixture();
  const spawned = [];
  const server = createServer(root, {
    spawnFn: (cmd, args) => { spawned.push([cmd, args]); return { unref() {}, once() {} }; },
    probeFn: async () => ({
      available: [],
      reasons: {
        mcode: { kind: 'timeout', message: 'mcode 命令 20000ms 内没有响应（探测超时）' },
        dsh: { kind: 'bin-missing', message: '本机 PATH 里找不到 dsh 命令（dsh CLI 不在 PATH；装 dsh CLI 或改选 mcode）' },
      },
    }),
  });
  const port = await listen(server);
  try {
    const r = await fetch('http://127.0.0.1:' + port + '/api/home/refresh', { method: 'POST' });
    assert.equal(r.status, 503);
    assert.equal(r.headers.get('cache-control'), 'no-store');
    const body = await r.json();
    assert.match(body.error, /^写手不可用：/, '开头就说明是写手不可用');
    assert.match(body.error, /mcode：mcode 命令 20000ms 内没有响应/, '点名 mcode 与超时原因');
    assert.match(body.error, /dsh：本机 PATH 里找不到 dsh 命令/, '点名 dsh 与「不在 PATH」原因');
    assert.match(body.error, /PATH/);
    assert.equal(spawned.length, 0, '写手不可用时绝不启动写页子进程');
    assert.deepEqual(body.writers, ['mcode', 'dsh']);

    // 不可用不占串行闸：同一份 lore 目录换一个可用探测后，立刻能正常启动。
    const recovered = createServer(root, {
      probeFn: async () => ['mcode'],
      spawnFn: (cmd, args) => { spawned.push([cmd, args]); return { unref() {}, once() {} }; },
    });
    const p2 = await listen(recovered);
    try {
      const started = await (await fetch('http://127.0.0.1:' + p2 + '/api/home/refresh', { method: 'POST' })).json();
      assert.equal(started.started, true);
      assert.equal(spawned.length, 1);
    } finally { recovered.close(); }
  } finally {
    server.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('GET /api/failures：只读读出 failures.json（含档位/原因/建议）；POST 405；缺失 = 空表', async () => {
  const root = p4Fixture();
  const server = createServer(root);
  const port = await listen(server);
  try {
    const empty = await fetch('http://127.0.0.1:' + port + '/api/failures');
    assert.equal(empty.status, 200);
    assert.equal(empty.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await empty.json(), { version: 1, count: 0, entries: [] });

    const file = join(root, '.state', 'failures.json');
    writeFileSync(file, JSON.stringify({
      version: 1,
      entries: {
        'lib/hook.js': {
          key: 'lib/hook.js', failures: 1, tier: 'structural', reasonKind: 'timeout', automatic: false,
          advice: '把单页超时调大', lastMessage: 'mcode timed out after 1200s',
        },
        'lib/journal.js': { key: 'lib/journal.js', failures: 2, tier: 'transient', reasonKind: 'backend-exit', automatic: true, nextEligibleAt: '2026-12-06T11:00:00.000Z', advice: '退避中' },
      },
    }) + '\n');
    const before = readFileSync(file, 'utf8');
    const r = await fetch('http://127.0.0.1:' + port + '/api/failures');
    assert.equal(r.status, 200);
    const body = await r.json();
    assert.equal(body.count, 2);
    assert.deepEqual(body.entries.map(e => e.key), ['lib/hook.js', 'lib/journal.js']);
    assert.equal(body.entries[0].automatic, false);
    assert.ok(body.entries[0].advice.length > 0);
    assert.equal(body.entries[0].lastMessage, 'mcode timed out after 1200s', 'lastMessage 原样带出（计划 §7.41）');
    assert.equal(readFileSync(file, 'utf8'), before, 'GET /api/failures 只读：文件字节不变');

    const post = await fetch('http://127.0.0.1:' + port + '/api/failures', { method: 'POST' });
    assert.equal(post.status, 405);
  } finally { server.close(); rmSync(root, { recursive: true, force: true }); }
});

// ---------------------------------------------------------------------------
// 计划 §7.41（台账 t-81）：首页失败必须「说清为什么」——GET /api/home/failure 只读快照。
// 口径：算**当前材料**哈希 → 取 home:<hash> 那条；无失败 = entry:null；坏文件 fail-soft（不 500）。
// ---------------------------------------------------------------------------
// 真 repo 形态：<root>/package.json + README.md + <root>/.lore（server 的 root 就是 .lore）。
function homeFailureFixture() {
  const root = mkdtempSync(join(tmpdir(), 'lore-home-failure-'));
  const lore = join(root, '.lore');
  mkdirSync(join(lore, '.state'), { recursive: true });
  mkdirSync(join(lore, 'wiki'), { recursive: true });
  writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'demo', version: '1.2.3', description: '演示仓库' }));
  writeFileSync(join(root, 'README.md'), '# demo\n\n这是一个演示仓库。\n');
  writeFileSync(join(lore, 'map.json'), JSON.stringify({
    version: 1,
    modules: [{ id: 'lib/a.js', layer: 0, layerName: '入口层', sources: ['lib/a.js'], upstream: [], downstream: [] }],
    edges: [], entryPoints: [], tour: [], unresolved: [],
  }));
  return { root, lore };
}

test('GET /api/home/failure：当前材料 key 的失败（含 lastMessage）+ .home.json 读数；无失败 / 坏文件两态；只读', async () => {
  const { root, lore } = homeFailureFixture();
  const server = createServer(lore);
  const port = await listen(server);
  try {
    // ① 没有失败记录：entry:null（绝不拿 .home.json 的旧字段伪造一条失败）
    const none = await fetch('http://127.0.0.1:' + port + '/api/home/failure');
    assert.equal(none.status, 200);
    assert.equal(none.headers.get('cache-control'), 'no-store');
    const empty = await none.json();
    assert.equal(empty.entry, null);
    assert.equal(empty.home.fallback, false);

    // ② 当前材料 key 的那条被选中（旧材料 key 不抢）；lastMessage 原样带出
    const material = buildHomeMaterial({ repoRoot: root, map: JSON.parse(readFileSync(join(lore, 'map.json'), 'utf8')) });
    const hash = materialHash(material);
    const key = homeFailureKey(hash);
    writeFileSync(join(lore, 'wiki', '.home.json'), JSON.stringify({
      version: 1, materialHash: hash, fallback: true, stale: false, staleReason: [],
    }));
    const lastMessage = 'lore: home segments rejected (anti-fabrication): untraceable token(s) / uncovered fragment(s): '
      + 'oneLiner: 未覆盖「里的决策沉淀成随」（40% > 12%）';
    writeFileSync(join(lore, '.state', 'failures.json'), JSON.stringify({
      version: 1,
      entries: {
        [key]: {
          key, failures: 2, tier: 'structural', reasonKind: 'anti-fabrication',
          automatic: false, nextEligibleAt: null, advice: '防编造校验没过：补齐 README / description 等材料。',
          lastMessage,
        },
        'home:stale-old-hash': {
          key: 'home:stale-old-hash', failures: 9, tier: 'transient', reasonKind: 'timeout',
          automatic: true, nextEligibleAt: '2026-12-12T09:36:01.000Z',
        },
      },
    }) + '\n');
    const failuresBefore = readFileSync(join(lore, '.state', 'failures.json'), 'utf8');
    const homeBefore = readFileSync(join(lore, 'wiki', '.home.json'), 'utf8');
    const hit = await (await fetch('http://127.0.0.1:' + port + '/api/home/failure')).json();
    assert.equal(hit.entry.key, key, '按当前材料哈希选条目，旧材料 key 不抢');
    assert.equal(hit.entry.reasonKind, 'anti-fabrication');
    assert.equal(hit.entry.failures, 2);
    assert.match(hit.entry.lastMessage, /未覆盖/, 'lastMessage（含无法溯源片段）必须带出');
    assert.deepEqual(hit.home, { fallback: true, stale: false, staleReason: [] });
    assert.equal(readFileSync(join(lore, '.state', 'failures.json'), 'utf8'), failuresBefore, '只读：failures.json 字节不变');
    assert.equal(readFileSync(join(lore, 'wiki', '.home.json'), 'utf8'), homeBefore, '只读：不写 .home.json（不调 ensureHomeState）');

    // ②b 升级前的记录（没有 lastMessage）：用 .home.json 里**同一次失败**的 message 补齐明细。
    // 真机验收（mal 仓）依赖这条：旧版 recordFailure 不存 lastMessage，但详情在 failure.message 里。
    writeFileSync(join(lore, 'wiki', '.home.json'), JSON.stringify({
      version: 1, materialHash: hash, fallback: true, stale: false, staleReason: [],
      failure: { reasonKind: 'anti-fabrication', tier: 'structural', message: lastMessage },
    }));
    writeFileSync(join(lore, '.state', 'failures.json'), JSON.stringify({
      version: 1,
      entries: { [key]: { key, failures: 2, tier: 'structural', reasonKind: 'anti-fabrication', automatic: false, nextEligibleAt: null, advice: '防编造校验没过。' } },
    }) + '\n');
    const recovered = await (await fetch('http://127.0.0.1:' + port + '/api/home/failure')).json();
    assert.equal(recovered.entry.lastMessage, lastMessage, '旧记录从 .home.json 的同一失败补齐明细');
    // 材料哈希对不上 / reasonKind 不一致 → 不补（绝不张冠李戴）
    writeFileSync(join(lore, 'wiki', '.home.json'), JSON.stringify({
      version: 1, materialHash: 'b'.repeat(64), fallback: true, stale: false, staleReason: [],
      failure: { reasonKind: 'anti-fabrication', tier: 'structural', message: lastMessage },
    }));
    const notRecovered = await (await fetch('http://127.0.0.1:' + port + '/api/home/failure')).json();
    assert.equal('lastMessage' in notRecovered.entry, false, '材料哈希不符 → 不补明细');
    writeFileSync(join(lore, 'wiki', '.home.json'), JSON.stringify({
      version: 1, materialHash: hash, fallback: true, stale: false, staleReason: [],
      failure: { reasonKind: 'timeout', tier: 'structural', message: lastMessage },
    }));
    const kindMismatch = await (await fetch('http://127.0.0.1:' + port + '/api/home/failure')).json();
    assert.equal('lastMessage' in kindMismatch.entry, false, 'reasonKind 不符 → 不补明细');

    // ③ 坏 failures.json → fail-soft（200 + entry:null），不是 500
    writeFileSync(join(lore, '.state', 'failures.json'), '{ broken');
    const broken = await fetch('http://127.0.0.1:' + port + '/api/home/failure');
    assert.equal(broken.status, 200);
    assert.equal((await broken.json()).entry, null);

    // ④ 非 GET → 405
    const post = await fetch('http://127.0.0.1:' + port + '/api/home/failure', { method: 'POST' });
    assert.equal(post.status, 405);
    assert.equal((await post.json()).error, 'method not allowed');
  } finally { server.close(); rmSync(root, { recursive: true, force: true }); }
});

// ---------------------------------------------------------------------------
// Stage 2 修复轮：首页失败也必须进页面顶部「需要人工处理」横幅（规格 §2.1-3）
// ---------------------------------------------------------------------------
test('顶部「需要人工处理」横幅：首页失败（home:<材料哈希>）显示次数/档位/原因/建议 + 现在刷新', () => {
  const home = {
    materialHash: 'a'.repeat(64),
    fallback: true,
    failure: { tier: 'structural', reasonKind: 'anti-fabrication', advice: '补 README' },
  };
  const failures = [{
    key: 'home:' + 'a'.repeat(64), failures: 3, tier: 'structural',
    reasonKind: 'timeout', advice: '把单页超时调大', automatic: false,
  }];
  const model = buildHomeModel({ home, failures });
  assert.equal(model.homeFailure.key, 'home:' + 'a'.repeat(64), '优先当前材料 key，而不是 .home.json 的旧 failure');
  const html = renderHomeFailureBanner(model);
  assert.match(html, /需要人工处理/);
  assert.match(html, /已失败 3 次/);
  assert.match(html, /档位 structural/);
  assert.match(html, /原因 timeout/);
  assert.match(html, /建议：把单页超时调大/);
  assert.match(html, /现在刷新/);
  assert.match(html, /data-failure-banner="home"/);

  // /api/failures 还没有条目（首败刚回退）→ 用 .home.json.failure，同样要可见（不静默）。
  const onlyCache = buildHomeModel({ home, failures: null });
  const cacheHtml = renderHomeFailureBanner(onlyCache);
  assert.match(cacheHtml, /原因 anti-fabrication/);
  assert.match(cacheHtml, /建议：补 README/);
  // 旧格式 key 'home' 仍认（可审计的历史记录），但不抢占当前材料 key。
  const legacy = buildHomeModel({ home, failures: [{ key: 'home', failures: 1, tier: 'transient', reasonKind: 'backend-exit', advice: '退避中' }] });
  assert.equal(legacy.homeFailure.reasonKind, 'anti-fabrication', '当前材料 key 优先；没有时才退回 .home.json.failure');
  // 没有失败 → 不出横幅（不能拿「过期」冒充失败）。
  assert.equal(renderHomeFailureBanner(buildHomeModel({ home: { materialHash: 'x', fallback: true } })), '');
  // 退避中的偶发失败不算「需要人工处理」（仍在右栏说明），不占顶部横幅。
  const backoff = buildHomeModel({ home: { materialHash: 'x' }, failures: [{ key: 'home:x', failures: 1, automatic: true, tier: 'transient', reasonKind: 'backend-exit' }] });
  assert.equal(renderHomeFailureBanner(backoff), '');
});



// ---------------------------------------------------------------------------
// 计划 §7.39（台账 t-79）：页面内「问一句」——本地检索零 AI + 显式让写手回答 1 次
// 纪律：GET /api/ask 不写盘、不调模型；POST /api/ask/ai 没桥就 400 且**零**调用，
// 有桥就**恰好一次** POST（通用 prompt，不碰 writePage 的四段契约）。
// ---------------------------------------------------------------------------
const ASK_PAGE_MD = [
  '# lib/auto.js',
  '',
  '## 01 一句话',
  '',
  'auto 档让 runner 在静默期结束时自动开始一轮。',
  '',
  '## 07 决策史',
  '',
  '- **自动档默认关闭** — 因为会花钱。 (abc1234, 2026-12-01)',
].join('\n');

// 大页：单节 3000 字（formatHits 的 sliceCap=1500 会截断）——用来测 8000 字符总量预算。
const ASK_BIG_MD = ['# lib/big.js', '', '## 05 入口与约定', '', 'A'.repeat(3000)].join('\n');

function askFixture() {
  const root = mkdtempSync(join(tmpdir(), 'lore-ask-srv-'));
  mkdirSync(join(root, 'wiki', 'component'), { recursive: true });
  const manifest = {
    axes: [
      { id: 'INDEX', pages: [{ id: 'INDEX', title: 'Index', summary: '目录', path: 'INDEX.md', sections: [] }] },
      {
        id: 'component',
        pages: [
          {
            id: 'lib/auto.js', module: 'lib/auto.js', title: '自动档', summary: 'auto 档何时触发 runner',
            path: 'component/lib__auto.js.md',
            sections: [{ heading: '01 一句话', number: '01', line: 2 }, { heading: '07 决策史', number: '07', line: 6 }],
          },
          {
            id: 'lib/runner.js', module: 'lib/runner.js', title: 'runner', summary: 'auto 档 ticker',
            path: 'component/lib__runner.js.md', sections: [],
          },
          {
            id: 'lib/big.js', module: 'lib/big.js', title: 'big', summary: '大页',
            path: 'component/lib__big.js.md',
            sections: [{ heading: '05 入口与约定', number: '05', line: 2 }],
          },
        ],
      },
    ],
  };
  writeFileSync(join(root, 'wiki', '.manifest.json'), JSON.stringify(manifest, null, 2));
  writeFileSync(join(root, 'wiki', 'component', 'lib__auto.js.md'), ASK_PAGE_MD);
  writeFileSync(join(root, 'wiki', 'component', 'lib__runner.js.md'), '# lib/runner.js\n\n## 01 一句话\n\n跑一轮。\n');
  writeFileSync(join(root, 'wiki', 'component', 'lib__big.js.md'), ASK_BIG_MD);
  return root;
}

// 假的插件桥响应（postWriterBridge 只读 response.text() / status / ok）。
function bridgeReply(text) {
  return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, text }) };
}

test('GET /api/ask: 本地检索零 AI——空 q 400 / 命中字段齐 / 无命中空数组 / limit 夹 1..8 / 不写盘', async () => {
  const root = askFixture();
  const server = createServer(root);
  const port = await listen(server);
  const base = 'http://127.0.0.1:' + port + '/api/ask';
  try {
    // ① 空 / 缺 q → 400（不是空命中）
    assert.equal((await fetch(base)).status, 400);
    assert.equal((await fetch(base + '?q=')).status, 400);
    assert.equal((await fetch(base + '?q=%20%20')).status, 400);

    // ② 有命中 → 字段齐（page/title/section/snippet/path），page 是壳的页面键
    const r = await fetch(base + '?q=' + encodeURIComponent('决策史'));
    assert.equal(r.status, 200);
    const body = await r.json();
    assert.ok(Array.isArray(body.hits) && body.hits.length >= 1, '「决策史」应命中 auto 页的 07 节');
    const hit = body.hits[0];
    assert.deepEqual(Object.keys(hit).sort(), ['page', 'path', 'section', 'snippet', 'title']);
    assert.equal(hit.page, 'component/lib/auto.js');
    assert.equal(hit.title, '自动档');
    assert.equal(hit.section, '07 决策史');
    assert.equal(hit.path, 'component/lib__auto.js.md');
    assert.match(hit.snippet, /自动档默认关闭/);

    // 标题命中但没有节命中 → section 为 null、snippet 为空串（字段仍然在，不省略）
    const titleOnly = (await (await fetch(base + '?q=' + encodeURIComponent('自动档'))).json()).hits[0];
    assert.equal(titleOnly.section, null);
    assert.equal(titleOnly.snippet, '');

    // ③ 无命中 → { hits: [] }（不是错误）
    const none = await fetch(base + '?q=zzzz-not-here');
    assert.equal(none.status, 200);
    assert.deepEqual(await none.json(), { hits: [] });

    // limit 夹在 1..8：'auto' 命中两页；limit=1 → 1 条，limit=99 → 2 条（页数不够 8），limit=0 → 1 条
    const one = (await (await fetch(base + '?q=auto&limit=1')).json()).hits;
    assert.equal(one.length, 1);
    const max = (await (await fetch(base + '?q=auto&limit=99')).json()).hits;
    assert.equal(max.length, 2);
    const zero = (await (await fetch(base + '?q=auto&limit=0')).json()).hits;
    assert.equal(zero.length, 1);
    assert.deepEqual([clampAskLimit('99'), clampAskLimit('0'), clampAskLimit('x'), clampAskLimit(3)], [8, 1, 5, 3]);

    // 非 GET → 405
    assert.equal((await fetch(base, { method: 'POST' })).status, 405);
    // 不写盘：检索不建 .state、不改 manifest
    assert.equal(existsSync(join(root, '.state')), false, 'GET /api/ask 只读：不许写盘');
  } finally { server.close(); rmSync(root, { recursive: true, force: true }); }
});

test('POST /api/ask/ai: 没桥 → 400 + 一次也不调用；空 q → 400 且同样零调用', async () => {
  const root = askFixture();
  const calls = [];
  const fakeFetch = async (url, init) => { calls.push({ url, init }); return bridgeReply('不该到这里'); };
  const server = createServer(root, { bridgeEnv: {}, hostFetch: fakeFetch });
  const port = await listen(server);
  const url = 'http://127.0.0.1:' + port + '/api/ask/ai';
  try {
    const r = await fetch(url, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ q: '自动档' }),
    });
    assert.equal(r.status, 400);
    const body = await r.json();
    assert.equal(body.error, ASK_NEEDS_WRITER_MESSAGE);
    assert.match(body.error, /需要写手/);
    assert.match(body.error, /只能看本地命中/);
    assert.equal(calls.length, 0, '没桥时一次桥调用都不许发');

    const noQ = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    assert.equal(noQ.status, 400);
    assert.equal(calls.length, 0);

    assert.equal((await fetch(url)).status, 405);
  } finally { server.close(); rmSync(root, { recursive: true, force: true }); }
});

test('POST /api/ask/ai: 有假桥 → 恰好一次 POST（通用 prompt）+ 返回 answer；切片超 8000 → 截断注明', async () => {
  const root = askFixture();
  const calls = [];
  const fetchFn = async (url, init) => { calls.push({ url, init }); return bridgeReply('auto 档在静默期结束时触发。来源 component/lib__auto.js.md'); };
  const env = { LORE_WRITER_BRIDGE: 'http://127.0.0.1:5999/dsh-lore/write', LORE_WRITER_TOKEN: 'tok-ask' };
  const server = createServer(root, { bridgeEnv: env, hostFetch: fetchFn });
  const port = await listen(server);
  const url = 'http://127.0.0.1:' + port + '/api/ask/ai';
  try {
    const hits = askHits(root, '自动档', { limit: 8 });
    assert.equal(hits.length, 1);
    const r = await fetch(url, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ q: '自动档', hits }),
    });
    assert.equal(r.status, 200);
    const body = await r.json();
    assert.equal(body.ok, true);
    assert.match(body.answer, /静默期结束时触发/);
    assert.ok(body.answer.trim() !== '', '正常回答必须非空（§7.40 验收 ⑤）');
    assert.equal(body.usedHits, 1);
    assert.equal(calls.length, 1, '每次点击恰好一次桥调用');
    assert.equal(calls[0].url, env.LORE_WRITER_BRIDGE);
    const payload = JSON.parse(calls[0].init.body);
    assert.deepEqual(Object.keys(payload), ['prompt'], '不新增写手协议：只发通用 prompt');
    assert.match(payload.prompt, /只依据下列文档切片回答问题/);
    assert.match(payload.prompt, /不确定就说不确定/);
    assert.match(payload.prompt, /不编造/);
    assert.match(payload.prompt, /结尾附来源页/);
    assert.ok(payload.prompt.trim().endsWith('问题：自动档'));

    // 切片超 8000 字符 → 按序截断并注明（8 条大页命中，每条 sliceCap 1500）
    const bigHits = Array.from({ length: 8 }, () => ({
      page: 'component/lib/big.js', title: 'big', section: '05 入口与约定', path: 'component/lib__big.js.md',
    }));
    const big = await fetch(url, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ q: '入口约定', hits: bigHits }),
    });
    assert.equal(big.status, 200);
    const bigBody = await big.json();
    assert.equal(bigBody.ok, true);
    assert.ok(bigBody.usedHits < 8, '超预算时要少用几条命中');
    assert.equal(calls.length, 2);
    const bigPrompt = JSON.parse(calls[1].init.body).prompt;
    assert.match(bigPrompt, /已按顺序截断/);
    assert.match(bigPrompt, /8000 字符/);
    assert.ok(bigPrompt.length < ASK_PROMPT_SLICE_BUDGET + 1000, 'prompt 不应远超切片预算');
  } finally { server.close(); rmSync(root, { recursive: true, force: true }); }
});

test('POST /api/ask/ai: 桥调用失败 → 200 {ok:false, reason, message}（不是 5xx）', async () => {
  const root = askFixture();
  const fetchFn = async () => ({
    ok: false, status: 500,
    text: async () => JSON.stringify({ ok: false, reason: 'timeout', message: '插件桥 120 秒内没有响应' }),
  });
  const server = createServer(root, {
    bridgeEnv: { LORE_WRITER_BRIDGE: 'http://127.0.0.1:5999/dsh-lore/write', LORE_WRITER_TOKEN: 'tok-ask' },
    hostFetch: fetchFn,
  });
  const port = await listen(server);
  try {
    const r = await fetch('http://127.0.0.1:' + port + '/api/ask/ai', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ q: '自动档' }),
    });
    assert.equal(r.status, 200, '这是「这次没答上」，不是服务器坏了');
    const body = await r.json();
    assert.equal(body.ok, false);
    assert.equal(body.reason, 'timeout');
    assert.match(body.message, /没有响应/);
  } finally { server.close(); rmSync(root, { recursive: true, force: true }); }
});

// 计划 §7.40-2（真机缺陷②）：真机实测 POST /api/ask/ai 返回 {ok:true, answer:"", usedHits:8}——
// 桥只回了思考过程，页面把空串当答案显示。服务端必须永远不这么答：
//   ① 桥报 empty-answer（新版桥）→ 200 {ok:false, reason:'empty-answer', message + detail.chunkTypes}；
//   ② 老桥 / 别的实现回 {ok:true, text:"   "} → 本端兜底按同一失败返回（绝不 ok:true + 空串）。
test('POST /api/ask/ai: 空答案 → 200 {ok:false, reason:\'empty-answer\'} + 可操作文案 + detail.chunkTypes', async () => {
  const root = askFixture();
  const env = { LORE_WRITER_BRIDGE: 'http://127.0.0.1:5999/dsh-lore/write', LORE_WRITER_TOKEN: 'tok-ask' };
  const calls = [];
  const replies = [
    // ① 新版桥：自己判定空答案并带回块类型计数
    { ok: true, status: 200, text: async () => JSON.stringify({ ok: false, reason: 'empty-answer', chunkTypes: { reasoning: 12 }, chars: 0 }) },
    // ② 老桥：ok:true 但正文全空白
    { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, text: '   ' }) },
  ];
  const fetchFn = async (url, init) => { calls.push({ url, init }); return replies.length > 1 ? replies.shift() : replies[0]; };
  const server = createServer(root, { bridgeEnv: env, hostFetch: fetchFn });
  const port = await listen(server);
  const url = 'http://127.0.0.1:' + port + '/api/ask/ai';
  try {
    const post = () => fetch(url, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ q: '自动档' }),
    });

    const bridged = await post();
    assert.equal(bridged.status, 200, '这是「这次没答上」，不是服务器坏了');
    const body = await bridged.json();
    assert.equal(body.ok, false);
    assert.equal(body.reason, 'empty-answer');
    assert.equal(body.message, ASK_EMPTY_ANSWER_MESSAGE);
    assert.match(body.message, /没有返回正文/);
    assert.match(body.message, /再点一次或换个写手/, '文案必须可操作');
    assert.deepEqual(body.detail.chunkTypes, { reasoning: 12 }, '诊断要有块类型计数');
    assert.equal('answer' in body, false, '失败路径不许带 answer（空串会被当答案）');
    assert.equal(calls.length, 1);

    const legacyBody = await (await post()).json();
    assert.equal(legacyBody.ok, false);
    assert.equal(legacyBody.reason, 'empty-answer');
    assert.equal(legacyBody.message, ASK_EMPTY_ANSWER_MESSAGE);
    assert.equal('answer' in legacyBody, false, '桥回 ok:true + 空白文本也必须落到失败分支');
    assert.equal(legacyBody.detail.chunkTypes, null, '没有块类型计数就如实给 null，不编造');
    assert.equal(calls.length, 2, '每次点击仍然只调用一次桥');
  } finally { server.close(); rmSync(root, { recursive: true, force: true }); }
});

// 台账 t-88（诊断增强）：`/api/ask/ai` 的失败分支必须把桥返回的 detail **原样合并**进 HTTP 响应——
// 只挑 chunkTypes 会让「text-delta 有 28 段却正文空」的真因（宿主正文键名猜错）止步于引擎：
// 插件回来的 stopReason / sampleChunkKeys / textDeltaKeys / chars 都要看得见；桥没给的字段**不出现**。
test('POST /api/ask/ai t-88: 桥的 detail 原样合并（chunkTypes/stopReason/sampleChunkKeys/textDeltaKeys/chars）', async () => {
  const root = askFixture();
  const env = { LORE_WRITER_BRIDGE: 'http://127.0.0.1:5999/dsh-lore/write', LORE_WRITER_TOKEN: 'tok-ask' };
  // ① 完整诊断（真机形状：text-delta 有数却空 + 键名样本）  ② 老桥：只给块类型计数
  const replies = [
    {
      ok: false,
      reason: 'empty-answer',
      chunkTypes: { 'text-delta': 2, finish: 1 },
      chars: 0,
      stopReason: 'max_tokens',
      sampleChunkKeys: [['type', 'value'], ['type', 'value']],
      textDeltaKeys: ['type', 'value'],
    },
    { ok: false, reason: 'empty-answer', chunkTypes: { reasoning: 12 } },
  ];
  const fetchFn = async () => ({
    ok: true, status: 200,
    text: async () => JSON.stringify(replies.length > 1 ? replies.shift() : replies[0]),
  });
  const server = createServer(root, { bridgeEnv: env, hostFetch: fetchFn });
  const port = await listen(server);
  const url = 'http://127.0.0.1:' + port + '/api/ask/ai';
  try {
    const post = () => fetch(url, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ q: '自动档' }),
    });

    const full = await (await post()).json();
    assert.equal(full.ok, false);
    assert.equal(full.reason, 'empty-answer');
    assert.deepEqual(full.detail, {
      chunkTypes: { 'text-delta': 2, finish: 1 },
      chars: 0,
      stopReason: 'max_tokens',
      sampleChunkKeys: [['type', 'value'], ['type', 'value']],
      textDeltaKeys: ['type', 'value'],
    }, '桥回来的 detail 原样合并（一个字段都不许挑）');

    const legacy = await (await post()).json();
    assert.equal(legacy.ok, false);
    assert.deepEqual(legacy.detail, { chunkTypes: { reasoning: 12 } },
      '只给 chunkTypes 时形状与旧版逐字一致');
    assert.equal('stopReason' in legacy.detail, false);
    assert.equal('sampleChunkKeys' in legacy.detail, false);
    assert.equal('textDeltaKeys' in legacy.detail, false);
    assert.equal('chars' in legacy.detail, false);
  } finally { server.close(); rmSync(root, { recursive: true, force: true }); }
});

test('buildAskPrompt: 命中切片总量 ≤8000 字符；超出按序截断并注明；不超时不出截断说明', () => {
  const page = ASK_BIG_MD;
  const hit = { path: 'component/lib__big.js.md', title: 'big', section: '05 入口与约定' };
  const built = buildAskPrompt({ question: '自动档怎么触发', hits: Array.from({ length: 8 }, () => hit), readPage: () => page });
  assert.equal(built.truncated, true);
  assert.match(built.prompt, /已按顺序截断/);
  assert.ok(built.usedHits < 8);
  assert.ok(built.sliceChars <= ASK_PROMPT_SLICE_BUDGET);

  const small = buildAskPrompt({ question: '自动档怎么触发', hits: [hit], readPage: () => '# x\n\n## 05 入口与约定\n\n很短的一节' });
  assert.equal(small.truncated, false);
  assert.doesNotMatch(small.prompt, /已按顺序截断/);
  assert.equal(small.usedHits, 1);
  assert.match(small.prompt, /很短的一节/);
  assert.ok(small.prompt.trim().endsWith('问题：自动档怎么触发'));

  // 没有命中切片也要如实说明（不让模型以为「没资料 = 可以编」）。
  const empty = buildAskPrompt({ question: 'q', hits: [], readPage: () => '' });
  assert.equal(empty.usedHits, 0);
  assert.match(empty.prompt, /没有命中切片/);
});

test('页面级失败记录的汇总行移到顶部（次数/档位/原因/建议），与右栏检查卡并存', () => {
  const html = renderPageFailureBanner({
    path: 'component/lib__a.js.md',
    failure: { failures: 2, tier: 'transient', reasonKind: 'backend-exit', advice: '偶发失败，已安排退避重试', automatic: false },
  });
  assert.match(html, /需要人工处理/);
  assert.match(html, /已失败 2 次/);
  assert.match(html, /档位 transient/);
  assert.match(html, /原因 backend-exit/);
  assert.match(html, /排队重写/);
  assert.match(html, /data-rewrite-page="component\/lib__a\.js\.md"/);
  assert.match(html, /data-failure-banner="page"/);
  // 没有记录（或记录里没有次数）→ 不出汇总行。
  assert.equal(renderPageFailureBanner({ path: 'x.md', failure: null }), '');
  assert.equal(renderPageFailureBanner({ path: 'x.md', failure: { tier: 'structural' } }), '');
  assert.equal(renderPageFailureBanner({ path: 'x.md', failure: { failures: 1, automatic: true, tier: 'transient' } }), '', '退避中不进人工横幅');
});

// ---------------------------------------------------------------------------
// 计划 §7.42-C（台账 t-82）：POST /api/home/accept —— 人工放行被防编造拒收的候选。
// 口径：只认**当前材料哈希**；写 .home.json（fallback:false + manualAccept）+ 恰一行审计；
// 重复调用幂等（already:true，审计仍一行）；材料变了 400「请重新生成」；没有候选 400。
// ---------------------------------------------------------------------------
const HOME_ACCEPT_SEGMENTS = {
  oneLiner: '把每次提交里的决策沉淀成随 git 跟踪的活文档',
  painPoint: '新人接手时不知道这个仓库为什么这么设计，只能全文搜索，读完还是不知道来龙去脉。',
  users: ['第一次读这个仓库的人', '维护仓库的开发者'],
  userFlow: [
    { title: '打开首页', desc: '先看一句话定位与它解决的痛点。' },
    { title: '读前 3 步', desc: '顺着阅读路线建立全局印象。' },
    { title: '点模块', desc: '在分层地图里看它用谁、谁用它。' },
    { title: '查决策', desc: '需要为什么时看决策史与锚点。' },
  ],
  dataFlow: [
    { title: '提交', desc: '一次 commit 触发决策捕获。' },
    { title: '记账本', desc: '决策原子追加进 journal。' },
    { title: '画地图', desc: '扫描源码算出模块与依赖。' },
    { title: '写四段', desc: '每个模块只写四小段人话。' },
  ],
};

function writeHomeRejectFixture(lore, root, { issues = [{ field: 'painPoint', token: '师缺一条可复现', kind: 'cjk', uncoveredRate: 0.44 }], backend = 'mcode' } = {}) {
  const material = buildHomeMaterial({ repoRoot: root, map: JSON.parse(readFileSync(join(lore, 'map.json'), 'utf8')) });
  const hash = materialHash(material);
  writeFileSync(join(lore, '.state', 'home-reject.json'), JSON.stringify({
    materialHash: hash,
    segments: HOME_ACCEPT_SEGMENTS,
    issues,
    backend,
    at: '2026-12-12T08:36:01.000Z',
  }, null, 2) + '\n');
  return hash;
}

test('POST /api/home/accept：当前哈希放行（fallback:false + manualAccept + 恰一行审计）；重复幂等；哈希变化 400', async () => {
  const { root, lore } = homeFailureFixture();
  const server = createServer(lore);
  const port = await listen(server);
  const url = 'http://127.0.0.1:' + port + '/api/home/accept';
  const auditPath = join(lore, '.state', 'home-accepts.ndjson');
  try {
    // ① 没有候选文件（但哈希是当前材料）→ 400 且可读（不是 500、也不是假成功）
    const currentHash = materialHash(buildHomeMaterial({ repoRoot: root, map: JSON.parse(readFileSync(join(lore, 'map.json'), 'utf8')) }));
    let r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ materialHash: currentHash }) });
    assert.equal(r.status, 400);
    assert.match((await r.json()).error, /没有待放行/);
    assert.equal(existsSync(auditPath), false);

    // ② 当前哈希放行 → 200；.home.json 变成正式版本 + manualAccept；审计恰好一行
    const hash = writeHomeRejectFixture(lore, root);
    r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ materialHash: hash, note: 'owner 看过' }) });
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('cache-control'), 'no-store');
    const body = await r.json();
    assert.equal(body.ok, true);
    assert.equal(body.already, false);
    assert.equal(body.materialHash, hash);
    assert.ok(body.issueCount >= 1);
    const home = JSON.parse(readFileSync(join(lore, 'wiki', '.home.json'), 'utf8'));
    assert.equal(home.fallback, false);
    assert.equal(home.materialHash, hash);
    assert.deepEqual(home.segments, HOME_ACCEPT_SEGMENTS);
    assert.equal(home.manualAccept.note, 'owner 看过');
    assert.ok(Array.isArray(home.manualAccept.issues) && home.manualAccept.issues.length >= 1);
    const lines = readFileSync(auditPath, 'utf8').trim().split('\n').map(JSON.parse);
    assert.equal(lines.length, 1, '审计恰好一行');
    assert.equal(lines[0].materialHash, hash);
    assert.equal(lines[0].backend, 'mcode');
    assert.equal(lines[0].note, 'owner 看过');

    // ③ 重复调用幂等 → already:true，且审计仍恰好一行（不再追加）
    r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ materialHash: hash }) });
    assert.equal(r.status, 200);
    const again = await r.json();
    assert.equal(again.ok, true);
    assert.equal(again.already, true);
    assert.equal(readFileSync(auditPath, 'utf8').trim().split('\n').length, 1);

    // ④ 材料变了 → 400 且文案明说「请重新生成后再放行」；审计不变
    writeFileSync(join(root, 'README.md'), '# demo\n\n换了一段完全不同的 README。\n');
    r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ materialHash: hash }) });
    assert.equal(r.status, 400);
    assert.equal((await r.json()).error, '材料已变化，请重新生成后再放行');
    assert.equal(readFileSync(auditPath, 'utf8').trim().split('\n').length, 1);

    // ⑤ 请求不带 materialHash → 400（参数错误先于任何写动作，绝不「猜一个哈希」去放行）
    r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    assert.equal(r.status, 400);
    assert.match((await r.json()).error, /materialHash/);

    // ⑥ 方法 / 坏 body 的两态
    r = await fetch(url);
    assert.equal(r.status, 405);
    r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{ broken' });
    assert.equal(r.status, 400);
    assert.equal((await r.json()).error, 'bad json');
  } finally { server.close(); rmSync(root, { recursive: true, force: true }); }
});

test('POST /api/home/accept：缺 materialHash 400；reject 文件 materialHash 与当前材料不一致 400（不放行旧文案）', async () => {
  const { root, lore } = homeFailureFixture();
  const server = createServer(lore);
  const port = await listen(server);
  const url = 'http://127.0.0.1:' + port + '/api/home/accept';
  try {
    let r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ note: '只有备注' }) });
    assert.equal(r.status, 400);
    assert.match((await r.json()).error, /materialHash/);
    // reject 文件是旧材料写的（哈希不匹配）→ 400 请重新生成
    writeFileSync(join(lore, '.state', 'home-reject.json'), JSON.stringify({
      materialHash: 'deadbeef'.repeat(8),
      segments: HOME_ACCEPT_SEGMENTS,
      issues: [],
      backend: 'mcode',
      at: '2026-12-12T08:36:01.000Z',
    }) + '\n');
    r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({}) });
    assert.equal(r.status, 400);
    assert.match((await r.json()).error, /materialHash/);
    // 带当前哈希也不行：reject 文件的 materialHash 才是判据
    const hash = materialHash(buildHomeMaterial({ repoRoot: root, map: JSON.parse(readFileSync(join(lore, 'map.json'), 'utf8')) }));
    r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ materialHash: hash }) });
    assert.equal(r.status, 400);
    assert.equal((await r.json()).error, '材料已变化，请重新生成后再放行');
    assert.equal(existsSync(join(lore, '.state', 'home-accepts.ndjson')), false, '拒绝的请求绝不写审计');
  } finally { server.close(); rmSync(root, { recursive: true, force: true }); }
});

