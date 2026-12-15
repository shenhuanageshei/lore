// plugin/dsh/test/repos-manage.test.mjs —— 计划 §7.32-B（t-72 / S2）面板仓库管理端点。
//
// 覆盖：
//   · POST /dsh-lore/repos/add：非法路径（相对 / 不存在 / 非目录）→ 400 且**零 spawn**；
//   · 已含 .lore → 只登记（零 spawn）；重复 add 幂等（注册表仍一条）；
//   · 无 .lore → 恰好一次 spawn node lib/init.js，之后重读注册表、返回 hook / discovered；
//   · init 超时 → 人话错误（200 + ok:false），不抛、不登记；
//   · POST /dsh-lore/repos/remove：只摘登记，**绝不删文件**（.lore 内文件数前后一致）；
//   · 不在册 → 400；
//   · 注册表整写是 **tmp + rename**（§7.33 #11）：不就地半截写，失败不破坏原文件、不留 tmp 文件。
//
// 全部用系统临时目录（mkdtempSync），跑完即删；spawn 一律注入假实现（零真实子进程）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  REPOS_ADD_ROUTE_PATH, REPOS_REMOVE_ROUTE_PATH, handleReposRoute,
} from '../lib/panel-route.mjs';

const JSON_HEADERS = { 'content-type': 'application/json' };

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

// 假子进程：监听器齐全；非 hang 时在下一个 tick 发输出并退出（runProcess 的监听已挂好）。
function fakeChild({ stdout = '', stderr = '', code = 0, pid = 9001, hang = false } = {}) {
  const child = new EventEmitter();
  child.pid = pid;
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.killed = false;
  child.kill = () => { child.killed = true; };
  child.unref = () => {};
  if (!hang) {
    setImmediate(() => {
      if (stdout) child.stdout.emit('data', stdout);
      if (stderr) child.stderr.emit('data', stderr);
      child.emit('exit', code, null);
      child.emit('close', code, null);
    });
  }
  return child;
}

async function callPost(url, body, options = {}) {
  const res = fakeRes();
  await handleReposRoute(
    { method: 'POST', url, headers: JSON_HEADERS },
    res,
    Object.assign({ readBody: async () => JSON.stringify(body) }, options),
  );
  return res;
}

function tempDir(prefix = 'dsh-lore-repos-') {
  return mkdtempSync(join(tmpdir(), prefix));
}

function listFiles(dir) {
  const out = [];
  const walk = (current) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const abs = join(current, entry.name);
      if (entry.isDirectory()) walk(abs);
      else out.push(abs);
    }
  };
  walk(dir);
  return out.sort();
}

function writeConfig(loreDir, codeRoots = ['lib']) {
  mkdirSync(loreDir, { recursive: true });
  writeFileSync(join(loreDir, 'config.yml'),
    'axes:\n  component:\n    discover: auto\n    code_roots: [' + codeRoots.join(', ') + ']\n');
}

test('repos/add：非法路径 → 400 且零 spawn（相对路径 / 不存在 / 非目录）', async () => {
  const home = tempDir();
  const spawnCalls = [];
  const reposPath = join(home, 'repos.json');
  const options = {
    reposPath,
    spawnFn: (...args) => { spawnCalls.push(args); return fakeChild(); },
  };
  try {
    const filePath = join(home, 'not-a-dir.txt');
    writeFileSync(filePath, 'x');
    const cases = ['relative/path', join(home, 'missing-dir'), filePath];
    for (const badPath of cases) {
      const res = await callPost(REPOS_ADD_ROUTE_PATH, { path: badPath }, options);
      assert.equal(res.statusCode, 400, '非法路径必须 400：' + badPath);
      assert.equal(spawnCalls.length, 0, '非法路径必须零 spawn：' + badPath);
      assert.equal(existsSync(reposPath), false, '非法路径不得写注册表');
    }
    // 缺 path / 非 JSON content-type 同样是 400 零 spawn（请求闸在读体之前）。
    const missing = await callPost(REPOS_ADD_ROUTE_PATH, {}, options);
    assert.equal(missing.statusCode, 400);
    const noJson = fakeRes();
    await handleReposRoute(
      { method: 'POST', url: REPOS_ADD_ROUTE_PATH, headers: {} },
      noJson,
      Object.assign({ readBody: async () => JSON.stringify({ path: home }) }, options),
    );
    assert.equal(noJson.statusCode, 400);
    assert.equal(spawnCalls.length, 0, '请求闸没过 = 零 spawn');
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('repos/add：已含 .lore → 只登记、零 spawn；重复 add 幂等（注册表仍一条）', async () => {
  const home = tempDir();
  const repoRoot = join(home, 'existing-repo');
  const loreDir = join(repoRoot, '.lore');
  mkdirSync(join(repoRoot, '.git', 'hooks'), { recursive: true });
  writeFileSync(join(repoRoot, '.git', 'hooks', 'post-commit'), '#!/bin/sh\n# lore:post-commit (auto-generated)\n');
  writeConfig(loreDir, ['lib', 'src']);
  const reposPath = join(home, 'repos.json');
  const spawnCalls = [];
  const options = {
    reposPath,
    spawnFn: (...args) => { spawnCalls.push(args); return fakeChild(); },
  };
  try {
    const first = await callPost(REPOS_ADD_ROUTE_PATH, { path: repoRoot }, options);
    assert.equal(first.statusCode, 200);
    const payload = first.json();
    assert.equal(payload.ok, true);
    assert.equal(payload.initialized, false, '已含 .lore 不跑 init');
    assert.deepEqual(payload.discovered, ['lib', 'src']);
    assert.equal(payload.hook, 'present', '装好 lore stub 的 .git/hooks 应报 present');

    const second = await callPost(REPOS_ADD_ROUTE_PATH, { path: repoRoot }, options);
    assert.equal(second.statusCode, 200);
    assert.equal(second.json().ok, true);
    assert.equal(spawnCalls.length, 0, '两种「只登记」路径都不得 spawn');

    const registry = JSON.parse(readFileSync(reposPath, 'utf8'));
    assert.equal(registry.length, 1, '重复 add 幂等：注册表仍只有一条');
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('repos/add：无 .lore → 恰好一次 init spawn，之后重读注册表并返回 hook / discovered', async () => {
  const home = tempDir();
  const repoRoot = join(home, 'fresh-repo');
  mkdirSync(join(repoRoot, '.git', 'hooks'), { recursive: true });
  writeFileSync(join(repoRoot, '.git', 'hooks', 'post-commit'), '#!/bin/sh\n# lore:post-commit (auto-generated)\n');
  const reposPath = join(home, 'repos.json');
  const spawnCalls = [];
  const spawnFn = (cmd, args) => {
    spawnCalls.push({ cmd, args });
    // 模拟引擎 init 的成功副作用：建 .lore/config.yml（真实 init 还会装 hook / 登记；这里只验接线）。
    writeConfig(join(args[1], '.lore'), ['lib']);
    return fakeChild({ code: 0, pid: 9100 });
  };
  const options = { reposPath, spawnFn };
  try {
    const res = await callPost(REPOS_ADD_ROUTE_PATH, { path: repoRoot }, options);
    assert.equal(res.statusCode, 200);
    const payload = res.json();
    assert.equal(payload.ok, true);
    assert.equal(payload.initialized, true);
    assert.deepEqual(payload.discovered, ['lib']);
    assert.equal(payload.hook, 'present');
    assert.equal(spawnCalls.length, 1, '无 .lore 时恰好一次 spawn');
    assert.equal(spawnCalls[0].cmd, process.execPath);
    assert.match(spawnCalls[0].args[0].replace(/\\/g, '/'), /lib\/init\.js$/);
    assert.equal(spawnCalls[0].args[1], repoRoot);

    const loreDir = join(repoRoot, '.lore');
    assert.equal(existsSync(join(loreDir, 'config.yml')), true, 'init 之后 .lore/config.yml 应在');
    const registry = JSON.parse(readFileSync(reposPath, 'utf8'));
    assert.equal(registry.length, 1, 'init 后必须重读/兜底登记');
    assert.equal(registry[0].loreDir.replace(/\\/g, '/'), loreDir.replace(/\\/g, '/'));

    const again = await callPost(REPOS_ADD_ROUTE_PATH, { path: repoRoot }, options);
    assert.equal(again.json().ok, true);
    assert.equal(spawnCalls.length, 1, '第二次 add 命中已有 .lore，零新 spawn（幂等）');
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('repos/add：init 超时 → 人话错误（200 + ok:false），不登记、不抛', async () => {
  const home = tempDir();
  const repoRoot = join(home, 'slow-repo');
  mkdirSync(repoRoot, { recursive: true });
  const reposPath = join(home, 'repos.json');
  const spawnCalls = [];
  const options = {
    reposPath,
    addTimeoutMs: 20,
    spawnFn: (...args) => {
      spawnCalls.push(args);
      return fakeChild({ hang: true, pid: 9200 });
    },
  };
  try {
    const res = await callPost(REPOS_ADD_ROUTE_PATH, { path: repoRoot }, options);
    assert.equal(res.statusCode, 200, '运行期失败不用 5xx');
    const payload = res.json();
    assert.equal(payload.ok, false);
    assert.match(payload.error, /超时/);
    assert.equal(spawnCalls.length, 1, '超时前恰好起过一次 init');
    assert.equal(existsSync(reposPath), false, '超时不得登记');
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('repos/remove：只摘登记、绝不删文件（.lore 文件数前后一致）；不在册 → 400', async () => {
  const home = tempDir();
  const repoA = join(home, 'a');
  const repoB = join(home, 'b');
  const loreA = join(repoA, '.lore');
  const loreB = join(repoB, '.lore');
  const reposPath = join(home, 'repos.json');
  try {
    writeConfig(loreA);
    writeConfig(loreB);
    writeFileSync(join(loreA, 'map.json'), '{}');
    writeFileSync(join(loreB, 'map.json'), '{}');
    writeFileSync(join(loreB, 'glossary.json'), '{}');
    writeFileSync(reposPath, JSON.stringify([
      { name: 'a', loreDir: loreA },
      { name: 'b', loreDir: loreB },
    ], null, 2) + '\n');

    const filesBefore = listFiles(loreB).slice();
    assert.equal(filesBefore.length, 3);

    const res = await callPost(REPOS_REMOVE_ROUTE_PATH, { loreDir: loreB }, { reposPath });
    assert.equal(res.statusCode, 200);
    const payload = res.json();
    assert.equal(payload.ok, true);
    assert.equal(payload.removed, true);
    assert.equal(payload.entry.name, 'b');

    const registry = JSON.parse(readFileSync(reposPath, 'utf8'));
    assert.deepEqual(registry.map((entry) => entry.name), ['a'], '只摘掉匹配的那一条');

    assert.deepEqual(listFiles(loreB), filesBefore, '移除登记绝不删文件（文件数/清单前后一致）');
    assert.equal(existsSync(join(loreB, 'map.json')), true);
    assert.equal(existsSync(join(loreB, 'glossary.json')), true);
    assert.equal(existsSync(loreA), true, '另一条登记不受影响');

    const missing = await callPost(REPOS_REMOVE_ROUTE_PATH, { loreDir: loreB }, { reposPath });
    assert.equal(missing.statusCode, 400, '不在册 → 400');
    assert.match(missing.json().error, /不会删任何文件/);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

// 计划 §7.33 #11：注册表整写必须**原子**（同目录 tmp → rename）。
// 直接 writeFileSync 到目标路径时，崩在写一半就会把 ~/.lore/repos.json 写成半截 JSON——
// 那等于把用户所有登记一次抹掉（读侧会把坏 JSON 当空表）。
test('repos/remove：注册表写盘走 tmp+rename（不就地半截写；失败不破坏原文件、不留 tmp 文件）', async () => {
  const home = tempDir();
  const repoA = join(home, 'a');
  const repoB = join(home, 'b');
  const loreA = join(repoA, '.lore');
  const loreB = join(repoB, '.lore');
  const reposPath = join(home, 'repos.json');
  try {
    writeConfig(loreA);
    writeConfig(loreB);
    writeFileSync(reposPath, JSON.stringify([
      { name: 'a', loreDir: loreA },
      { name: 'b', loreDir: loreB },
    ], null, 2) + '\n');

    const written = [];
    const options = {
      reposPath,
      writeFile: (path, text) => { written.push({ path, text }); writeFileSync(path, text); },
    };
    const res = await callPost(REPOS_REMOVE_ROUTE_PATH, { loreDir: loreB }, options);
    assert.equal(res.statusCode, 200);
    assert.equal(res.json().ok, true);

    assert.equal(written.length, 1, '一次整写 = 一次落盘');
    assert.notEqual(written[0].path, reposPath, '必须先写**同目录 tmp**，绝不能就地写目标文件');
    assert.match(written[0].path.split(/[\\/]/).pop(), /^\.repos\.json\.tmp-/, 'tmp 文件名可识别（隐藏 + 带 pid/随机段）');
    assert.deepEqual(
      readdirSync(home).filter((name) => name.indexOf('.tmp-') >= 0),
      [],
      'rename 之后不得留下 tmp 文件',
    );
    assert.deepEqual(JSON.parse(readFileSync(reposPath, 'utf8')).map((entry) => entry.name), ['a'],
      '内容仍正确（只摘掉匹配的那一条）');

    // 写失败（磁盘满 / 权限）：原注册表必须逐字节不变，tmp 也要清掉。
    const before = readFileSync(reposPath, 'utf8');
    const failing = {
      reposPath,
      writeFile: () => { throw Object.assign(new Error('ENOSPC: no space left'), { code: 'ENOSPC' }); },
    };
    const failed = await callPost(REPOS_REMOVE_ROUTE_PATH, { loreDir: loreA }, failing);
    assert.equal(failed.statusCode, 200, '运行期失败不用 5xx');
    assert.equal(failed.json().ok, false);
    assert.match(failed.json().error, /ENOSPC/);
    assert.equal(readFileSync(reposPath, 'utf8'), before, '原子写失败绝不能破坏原注册表');
    assert.deepEqual(
      readdirSync(home).filter((name) => name.indexOf('.tmp-') >= 0),
      [],
      '失败路径必须清掉 tmp 文件',
    );
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('repos/remove：非 POST → 405；请求体缺 loreDir → 400', async () => {
  const res = fakeRes();
  await handleReposRoute({ method: 'GET', url: REPOS_REMOVE_ROUTE_PATH }, res, {});
  assert.equal(res.statusCode, 405);
  assert.equal(res.headers.allow, 'POST');

  const home = tempDir();
  try {
    const missing = await callPost(REPOS_REMOVE_ROUTE_PATH, {}, { reposPath: join(home, 'repos.json') });
    assert.equal(missing.statusCode, 400);
    assert.match(missing.json().error, /loreDir/);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
