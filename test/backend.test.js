// test/backend.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { claudeBackend, codexBackend, opencodeBackend, dshBackend, backendFor, detectAvailableBackends, resolveBackendChain, BackendError, needsShell } from '../lib/backend.js';
import { EventEmitter } from 'node:events';

const okExec = (stdout = 'v1.0.0') => (cmd, args, opts, cb) => cb(null, stdout, '');
const missingExec = () => (cmd, args, opts, cb) => { const e = new Error('spawn ENOENT'); e.code = 'ENOENT'; cb(e, '', ''); };

test('claudeBackend: argv 白名单 + 从首个 frontmatter 截取 + ENOENT→unavailable', async () => {
  let seen;
  const exec = (cmd, args, opts, cb) => { seen = { cmd, args, opts }; cb(null, 'junk\n---\ntitle: t\n---\nbody', ''); };
  const b = claudeBackend({ exec });
  const text = await b.rewritePage({ page: { path: 'component/x.md', axis: 'component' }, repoRoot: '/r' });
  assert.equal(seen.cmd, 'claude');
  assert.equal(seen.args[0], '-p');
  // prompt 必须排在可变参数（--allowedTools/--disallowedTools <tools...>）之前——
  // 否则被当成工具名吞掉（claude 2.1.191 实测报 "Input must be provided..."，auto 档每页必失败）。
  const promptIdx = seen.args.findIndex(a => typeof a === 'string' && a.includes('component/x.md'));
  assert.ok(promptIdx > 0, 'prompt 应在 argv 中');
  assert.ok(promptIdx < seen.args.indexOf('--allowedTools'), 'prompt 必须在 --allowedTools 之前');
  assert.ok(promptIdx < seen.args.indexOf('--disallowedTools'), 'prompt 必须在 --disallowedTools 之前');
  const allowedIdx = seen.args.indexOf('--allowedTools');
  assert.deepEqual(seen.args.slice(allowedIdx, allowedIdx + 2), ['--allowedTools', 'Read,Grep,Glob']);
  assert.equal(seen.args[seen.args.indexOf('--disallowedTools') + 1], 'Write,Edit,Bash');
  assert.equal(seen.opts.cwd, '/r');
  assert.equal(seen.opts.timeout, 1_200_000);
  assert.equal(text, '---\ntitle: t\n---\nbody');
  await assert.rejects(claudeBackend({ exec: missingExec() }).rewritePage({ page: { path: 'x' }, repoRoot: '/r' }),
    e => e instanceof BackendError && e.unavailable === true && /claude-cli-missing/.test(e.message));
});

test('classify: killed → timeout（不可 failover）；maxBuffer 溢出不误报 timeout', async () => {
  const killedExec = (cmd, args, opts, cb) => { const e = new Error('Command failed'); e.killed = true; cb(e, '', ''); };
  await assert.rejects(claudeBackend({ exec: killedExec }).rewritePage({ page: { path: 'x' }, repoRoot: '/r' }),
    e => e instanceof BackendError && /timeout/.test(e.message) && e.unavailable === false);
  const bufExec = (cmd, args, opts, cb) => {
    const e = new Error('Command failed'); e.killed = true; e.code = 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER'; cb(e, '', '');
  };
  await assert.rejects(claudeBackend({ exec: bufExec }).rewritePage({ page: { path: 'x' }, repoRoot: '/r' }),
    e => e instanceof BackendError && /maxBuffer/.test(e.message) && !/timeout/.test(e.message) && e.unavailable === false);
});

test('codexBackend: 错误路径同样清理 last-message 残留', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'lore-codex-err-'));
  try {
    const failing = (cmd, args, opts, cb) => {
      const outFile = args[args.indexOf('--output-last-message') + 1];
      mkdirSync(dirname(outFile), { recursive: true });
      writeFileSync(outFile, 'stale-from-previous-run');
      cb(new Error('exit 1'), '', 'boom');
    };
    await assert.rejects(codexBackend({ exec: failing }).rewritePage({ page: { path: 'x' }, repoRoot: dir }));
    assert.ok(!existsSync(join(dir, '.lore', '.state', 'codex-last-message.md')));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('codexBackend: --sandbox read-only 必含 + last-message 文件优先 + auth 错误→unavailable', async () => {
  let seen;
  const exec = (cmd, args, opts, cb) => { seen = { cmd, args }; cb(null, '---\ntitle: s\n---\nstdout-body', ''); };
  const b = codexBackend({ exec });
  const text = await b.rewritePage({ page: { path: 'component/x.md', axis: 'component' }, repoRoot: '/r' });
  assert.equal(seen.cmd, 'codex');
  assert.ok(seen.args.includes('exec'));
  const si = seen.args.indexOf('--sandbox');
  assert.equal(seen.args[si + 1], 'read-only');
  assert.ok(seen.args.includes('--output-last-message'));
  assert.equal(text, '---\ntitle: s\n---\nstdout-body');   // last-message 文件读不到 → stdout 回落
  const authExec = (cmd, args, opts, cb) => { const e = new Error('exit 1'); cb(e, '', 'Not logged in. Please run codex login'); };
  await assert.rejects(codexBackend({ exec: authExec }).rewritePage({ page: { path: 'x' }, repoRoot: '/r' }),
    e => e.unavailable === true);
});

test('opencodeBackend: opencode run + stderr 截断', async () => {
  let seen;
  const exec = (cmd, args, opts, cb) => { seen = { cmd, args }; cb(null, '---\ntitle: o\n---\nbody', ''); };
  const b = opencodeBackend({ exec });
  await b.rewritePage({ page: { path: 'component/x.md', axis: 'component' }, repoRoot: '/r' });
  assert.equal(seen.cmd, 'opencode');
  assert.equal(seen.args[0], 'run');
  const errExec = (cmd, args, opts, cb) => { const e = new Error('exit 1'); e.killed = false; cb(e, '', 'x'.repeat(500)); };
  await assert.rejects(opencodeBackend({ exec: errExec }).rewritePage({ page: { path: 'x' }, repoRoot: '/r' }),
    e => e.message.length <= 320 && e.unavailable === false);
});

test('detectAvailableBackends: binary 缺/provider 挂都跳过', async () => {
  const allOk = okExec();
  // 探测序 = BACKEND_ORDER：mcode 优先（2026-12-03 定：mcode + dsh 是默认写手）；
  // claude / codex / opencode 代码保留，探测仍可见，但默认不进 failover 链。
  assert.deepEqual(await detectAvailableBackends({ exec: allOk }), ['mcode', 'dsh', 'claude', 'codex', 'opencode']);
  const noCodexLogin = (cmd, args, opts, cb) => {
    if (cmd === 'codex' && args[0] === 'login') return cb(new Error('exit 1'), '', 'not logged in');
    cb(null, 'v1', '');
  };
  assert.deepEqual(await detectAvailableBackends({ exec: noCodexLogin }), ['mcode', 'dsh', 'claude', 'opencode']);
  assert.deepEqual(await detectAvailableBackends({ exec: missingExec() }), []);
  let seenTimeout = 0;
  await detectAvailableBackends({ exec: (cmd, args, opts, cb) => { seenTimeout = opts.timeout; cb(null, 'v1', ''); } });
  assert.ok(seenTimeout >= 20000, `探测预算需容 CLI 冷启动（实测 7.5s），实为 ${seenTimeout}`);
});

// dsh：DeepSeek Harness 的 headless 模式。fake spawn 桩——记录 argv/opts，并在 stdin.end 时回吐 stdout。
function fakeDshSpawn({ stdout = 'junk\n---\ntitle: t\n---\nbody', stderr = '', code = 0, onStdin = null } = {}) {
  const seen = {};
  const fn = (cmd, args, opts) => {
    Object.assign(seen, { cmd, args, opts });
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.stdin = {
      end: (payload) => {
        seen.prompt = payload;
        if (onStdin) return onStdin(child, payload);
        setImmediate(() => {
          if (stderr) child.stderr.emit('data', stderr);
          child.stdout.emit('data', stdout);
          child.emit('close', code);
        });
      },
    };
    return child;
  };
  fn.seen = seen;
  return fn;
}

test('dshBackend: prompt 走 stdin（不进命令行）+ headless 子命令 + 从首个 frontmatter 截取', async () => {
  const spawnFn = fakeDshSpawn();
  const b = dshBackend({ spawnFn, env: {} });
  const text = await b.rewritePage({ page: { path: 'component/x.md', axis: 'component' }, repoRoot: '/r' });
  const s = spawnFn.seen;
  assert.equal(s.cmd, 'dsh');
  // **prompt 必须在 stdin，不在命令行**：prompt 有换行和引号，进命令行要转义（Windows 还撞 32K 上限），
  // 且 shell 模式下命令行参数是注入面。argv 里只应有固定的 'headless' + '-'。
  assert.deepEqual(s.args, ['headless', '-']);
  assert.ok(!s.args.some(a => typeof a === 'string' && a.includes('component/x.md')), 'prompt 不得出现在 argv');
  assert.ok(s.prompt.includes('component/x.md'), 'prompt 内容应从 stdin 送出');
  assert.equal(s.opts.cwd, '/r');
  assert.equal(s.opts.shell, true);          // Windows 上 dsh 是 .cmd，execFile 跑不了
  assert.equal(s.opts.timeout, 1_200_000);
  assert.equal(text, '---\ntitle: t\n---\nbody');
});

test('dshBackend: 缺凭证 → auth 类（unavailable 可 failover）；普通非零退出 → 不可用类之外', async () => {
  // dsh 缺 provider 凭证时报 MISSING_CREDENTIAL ... no API key → classify 命中 auth 规则 →
  // 标 unavailable → runner 会 failover 到下一个后端（这正是想要的：dsh 没凭证不该让整轮重写陪葬）
  const credFail = fakeDshSpawn({ stdout: '', stderr: 'dsh: MISSING_CREDENTIAL: llm-deepseek: no API key for provider route "deepseek-official"', code: 1 });
  await assert.rejects(dshBackend({ spawnFn: credFail, env: {} }).rewritePage({ page: { path: 'x' }, repoRoot: '/r' }),
    e => e instanceof BackendError && e.unavailable === true && /MISSING_CREDENTIAL/.test(e.message));
  // 普通非零退出（非凭证类）→ 不可 failover（页/后端的问题，不是「后端没装」）
  const plainFail = fakeDshSpawn({ stdout: '', stderr: 'dsh: boom', code: 2 });
  await assert.rejects(dshBackend({ spawnFn: plainFail, env: {} }).rewritePage({ page: { path: 'x' }, repoRoot: '/r' }),
    e => e instanceof BackendError && e.unavailable === false && /dsh exit/.test(e.message));
  // spawn 报 ENOENT（dsh 没装）→ 不可用类 → runner 会 failover 到下一个后端
  const enoent = () => { const c = new EventEmitter(); c.stdout = new EventEmitter(); c.stderr = new EventEmitter(); c.stdin = { end: () => {} };
    setImmediate(() => { const e = new Error('spawn ENOENT'); e.code = 'ENOENT'; c.emit('error', e); }); return c; };
  await assert.rejects(dshBackend({ spawnFn: enoent, env: {} }).rewritePage({ page: { path: 'x' }, repoRoot: '/r' }),
    e => e instanceof BackendError && e.unavailable === true && /dsh-cli-missing/.test(e.message));
});

test('dshBackend: 缺 DEEPSEEK_API_KEY 时从 ~/.dsh/.credentials.yaml 兜底读（refs 段明文）', async () => {
  const spawnFn = fakeDshSpawn();
  const env = { PATH: process.env.PATH };
  await dshBackend({ spawnFn, env }).rewritePage({ page: { path: 'x' }, repoRoot: '/r' });
  const passed = spawnFn.seen.opts.env;
  assert.ok(passed.DEEPSEEK_API_KEY, '应从 credentials.yaml 兜底注入 DEEPSEEK_API_KEY');
  assert.ok(passed.DEEPSEEK_API_KEY.length >= 20, '注入的应是真实 key 而非空串');
  // 已经在环境里时**不重复注入**（环境优先）
  const spawnFn2 = fakeDshSpawn();
  await dshBackend({ spawnFn: spawnFn2, env: { DEEPSEEK_API_KEY: 'already-set' } }).rewritePage({ page: { path: 'x' }, repoRoot: '/r' });
  assert.equal(spawnFn2.seen.opts.env.DEEPSEEK_API_KEY, 'already-set');
});

test('detectAvailableBackends: dsh 探测用 shell（Windows 上 dsh 是 .cmd）', async () => {
  const calls = [];
  const exec = (cmd, args, opts, cb) => { calls.push({ cmd, args, opts }); cb(null, '0.2.1-rc.2', ''); };
  const names = await detectAvailableBackends({ exec, order: ['dsh'] });
  assert.deepEqual(names, ['dsh']);
  assert.equal(calls[0].cmd, 'dsh');
  assert.equal(calls[0].opts.shell, true);
});

test('resolveBackendChain: 配置指定短路；auto 按探测序', async () => {
  const chain = await resolveBackendChain('codex', { exec: okExec() });
  assert.equal(chain.length, 1);
  assert.equal(chain[0].name, 'codex');
  const auto = await resolveBackendChain('auto', { exec: okExec() });
  assert.deepEqual(auto.map(b => b.name), ['mcode', 'dsh']);   // failover 只在 enabled 内
  const wider = await resolveBackendChain('auto', { exec: okExec(), enabled: ['dsh', 'claude'] });
  assert.deepEqual(wider.map(b => b.name), ['dsh', 'claude']);
  await assert.rejects(resolveBackendChain('auto', { exec: okExec(), enabled: ['vim'] }), /unknown backend/);
  assert.equal(backendFor('vim'), null);
});

test('codexBackend: --output-last-message 文件存在时优先于 stdout，且读后清理', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'lore-codex-'));
  try {
    const exec = (cmd, args, opts, cb) => {
      const outFile = args[args.indexOf('--output-last-message') + 1];
      mkdirSync(dirname(outFile), { recursive: true });
      writeFileSync(outFile, '---\ntitle: file\n---\nfrom-file');
      cb(null, '---\ntitle: stdout\n---\nfrom-stdout', '');
    };
    const b = codexBackend({ exec });
    const text = await b.rewritePage({ page: { path: 'component/x.md', axis: 'component' }, repoRoot: dir });
    assert.equal(text, '---\ntitle: file\n---\nfrom-file');                          // 文件优先
    assert.ok(!existsSync(join(dir, '.lore', '.state', 'codex-last-message.md')));    // 读后已清理
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// ---------------------------------------------------------------------------
// mcode（默认写手，规格 §8.2）
// ---------------------------------------------------------------------------
import { mcodeBackend, DEFAULT_ENABLED, parseMcodeOutput } from '../lib/backend.js';
import { SEGMENT_SCHEMA } from '../lib/write.js';

const SEGMENTS = {
  summary: '一句话', analogy: { metaphor: '像收银条', breaksAt: '不汇总' },
  thirtySeconds: '解释', pitfalls: ['坑 @ lib/a.js'],
};

function fakeMcSpawn({ stdout = '', stderr = '', code = 0, onSpawn = null } = {}) {
  const seen = {};
  const fn = (cmd, args, opts) => {
    Object.assign(seen, { cmd, args, opts });
    if (onSpawn) onSpawn(cmd, args, opts);
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.stdin = { end: (payload) => {
      seen.prompt = payload;
      setImmediate(() => {
        if (stderr) child.stderr.emit('data', stderr);
        if (stdout) child.stdout.emit('data', stdout);
        child.emit('close', code);
      });
    } };
    return child;
  };
  fn.seen = seen;
  return fn;
}

test('mcodeBackend: argv 含 --output-schema / --permission off / --file / --model / --effort / --timeout', async () => {
  // schema 走临时文件（mcode README：--output-schema 接受文件路径）。fake spawn 在**调用时**
  // 读文件内容——真 spawn 也只有在子进程运行期间才需要它（调用结束即清理）。
  let schemaSnap = null;
  const spawnFn = fakeMcSpawn({
    stdout: JSON.stringify({ output: JSON.stringify(SEGMENTS), requestedModel: 'm-a', modelReplacement: 'm-b' }),
    onSpawn: (cmd, args) => {
      const i = args.indexOf('--output-schema');
      if (i < 0) return;
      const p = args[i + 1];
      schemaSnap = { path: p, raw: existsSync(p) ? readFileSync(p, 'utf8') : null };
    },
  });
  const b = mcodeBackend({ spawnFn, model: 'model-x', effort: 'high', diagnosticsDir: '/diag', env: {} });
  const res = await b.rewriteSegments({
    page: { attachedFiles: ['lib/a.js', 'lib/b.js'] }, repoRoot: '/r', prompt: 'PROMPT',
    schema: SEGMENT_SCHEMA, timeoutMs: 600_000,
  });
  const s = spawnFn.seen;
  assert.equal(s.cmd, 'mcode');
  assert.deepEqual(s.args.slice(0, 4), ['exec', '--input', '-', '--cwd']);
  assert.equal(s.args[4], '/r');
  const fileIdx = s.args.indexOf('--file');
  assert.deepEqual(s.args.slice(fileIdx, fileIdx + 4), ['--file', 'lib/a.js', '--file', 'lib/b.js']);
  const schemaIdx = s.args.indexOf('--output-schema');
  assert.ok(schemaIdx > 0);
  assert.ok(schemaSnap && schemaSnap.raw !== null, '--output-schema 必须指向一个当时可读的文件');
  assert.deepEqual(JSON.parse(schemaSnap.raw), SEGMENT_SCHEMA);          // 同一份 schema，不另写
  assert.ok(!String(schemaSnap.path).trim().startsWith('{'), '--output-schema 传路径而不是内联 JSON');
  assert.equal(existsSync(schemaSnap.path), false, '临时 schema 用完即删');
  assert.equal(s.args[s.args.indexOf('--model') + 1], 'model-x');
  assert.equal(s.args[s.args.indexOf('--effort') + 1], 'high');
  assert.equal(s.args[s.args.indexOf('--permission') + 1], 'off');
  // --timeout 是带单位的 duration（mcode README：30s / 2m）；裸数字会被当成缺省值，
  // 实测 240 传进去 5.5 秒就超时。锁死「数字 + s/m」形态，防回归成纯数字。
  const timeoutArg = s.args[s.args.indexOf('--timeout') + 1];
  assert.match(timeoutArg, /^\d+[sm]$/);
  assert.equal(timeoutArg, '600s');
  assert.equal(s.args[s.args.indexOf('--output-format') + 1], 'json');
  assert.equal(s.args[s.args.indexOf('--diagnostics-dir') + 1], '/diag');
  assert.equal(s.prompt, 'PROMPT');                                    // prompt 走 stdin
  assert.equal(res.requestedModel, 'm-a');
  assert.equal(res.actualModel, 'm-b');
  assert.deepEqual(JSON.parse(res.text), SEGMENTS);
});

test('mcodeBackend: 240000ms → --timeout 240s（真实超时单位，不是裸数字）', async () => {
  const spawnFn = fakeMcSpawn({ stdout: JSON.stringify({ output: JSON.stringify(SEGMENTS) }) });
  const b = mcodeBackend({ spawnFn, env: {} });
  await b.rewriteSegments({ page: {}, repoRoot: '/r', prompt: 'p', schema: SEGMENT_SCHEMA, timeoutMs: 240_000 });
  const arg = spawnFn.seen.args[spawnFn.seen.args.indexOf('--timeout') + 1];
  assert.match(arg, /^\d+[sm]$/, '必须是 240s / 4m 这类 duration');
  assert.equal(arg, '240s');
});

test('mcodeBackend: diagnostics 缺省落在 .lore/.state/ 且每次是空目录（mcode 要求 empty）', async () => {
  const root = mkdtempSync(join(tmpdir(), 'lore-mc-diag-'));
  try {
    let diagAtSpawn = null;
    const spawnFn = fakeMcSpawn({
      stdout: JSON.stringify({ output: JSON.stringify(SEGMENTS) }),
      onSpawn: (cmd, args) => {
        const diag = args[args.indexOf('--diagnostics-dir') + 1];
        diagAtSpawn = { diag, entries: existsSync(diag) ? readdirSync(diag) : null };
      },
    });
    const b = mcodeBackend({ spawnFn, env: {} });
    await b.rewriteSegments({ page: {}, repoRoot: root, prompt: 'p', schema: SEGMENT_SCHEMA });
    const diag = spawnFn.seen.args[spawnFn.seen.args.indexOf('--diagnostics-dir') + 1];
    assert.ok(diag.replaceAll('\\', '/').startsWith(root.replaceAll('\\', '/') + '/.lore/.state/'), diag);
    assert.equal(existsSync(diag), true);
    // mcode 实测：Diagnostics directory must be empty. 固定复用目录会让第二次调用必失败。
    assert.deepEqual(diagAtSpawn.entries, []);
    // 第二次调用也是新的空目录，不复用上一次的
    const spawnFn2 = fakeMcSpawn({ stdout: JSON.stringify({ output: JSON.stringify(SEGMENTS) }) });
    await mcodeBackend({ spawnFn: spawnFn2, env: {} }).rewriteSegments({ page: {}, repoRoot: root, prompt: 'p', schema: SEGMENT_SCHEMA });
    const diag2 = spawnFn2.seen.args[spawnFn2.seen.args.indexOf('--diagnostics-dir') + 1];
    assert.notEqual(diag2, diag);
    assert.deepEqual(existsSync(diag2) ? readdirSync(diag2) : null, []);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('mcodeBackend: 缺 CLI → unavailable（可 failover），普通失败 → unavailable=false', async () => {
  const enoent = () => {
    const c = new EventEmitter(); c.stdout = new EventEmitter(); c.stderr = new EventEmitter(); c.stdin = { end: () => {} };
    setImmediate(() => { const e = new Error('spawn ENOENT'); e.code = 'ENOENT'; c.emit('error', e); });
    return c;
  };
  await assert.rejects(
    mcodeBackend({ spawnFn: enoent, env: {} }).rewriteSegments({ page: {}, repoRoot: '/r', prompt: 'p', schema: SEGMENT_SCHEMA }),
    e => e instanceof BackendError && e.unavailable === true && /mcode-cli-missing/.test(e.message),
  );
  const fail = fakeMcSpawn({ stderr: 'boom', code: 2 });
  await assert.rejects(
    mcodeBackend({ spawnFn: fail, env: {} }).rewriteSegments({ page: {}, repoRoot: '/r', prompt: 'p', schema: SEGMENT_SCHEMA }),
    e => e instanceof BackendError && e.unavailable === false && /mcode exit/.test(e.message),
  );
});

test('needsShell: win32 下 .cmd/.bat 与裸名过 shell，显式 .exe / 非 Windows 直 spawn', () => {
  // 本机现场（2026-12-11）：只有 mcode.cmd + mcode.ps1，裸名 `mcode` + shell:false → ENOENT；
  // 过 cmd.exe → `mcode --version` = 0.8.2。裸名必须与 .cmd 同一判定。
  assert.equal(needsShell('mcode', 'win32'), true);
  assert.equal(needsShell('mcode.cmd', 'win32'), true);
  assert.equal(needsShell('mcode.exe', 'win32'), false);
  assert.equal(needsShell('mcode', 'linux'), false);
  // 边界：大小写 / 绝对路径（带目录点号不影响）/ 其他显式扩展名 / 空值
  assert.equal(needsShell('mcode.CMD', 'win32'), true);
  assert.equal(needsShell('C:/Program Files/mcode', 'win32'), true);
  assert.equal(needsShell('C:\\tools\\mcode.bat', 'win32'), true);
  assert.equal(needsShell('C:/tools/mcode.exe', 'win32'), false);
  assert.equal(needsShell('C:/tools/mcode.ps1', 'win32'), false);
  assert.equal(needsShell('', 'win32'), false);
  assert.equal(needsShell(undefined, 'win32'), false);
});

test('mcodeBackend: win32 下 .cmd/.bat 与裸名走 shell:true，.exe / 非 Windows 保持直 spawn', async () => {
  const runWith = async (mcodeBin, platform) => {
    const spawnFn = fakeMcSpawn({ stdout: JSON.stringify({ output: JSON.stringify(SEGMENTS) }) });
    const b = mcodeBackend({ spawnFn, mcodeBin, platform, env: {} });
    await b.rewriteSegments({ page: {}, repoRoot: '/r', prompt: 'p', schema: SEGMENT_SCHEMA });
    return spawnFn.seen;
  };
  // Windows 上 .cmd/.bat 垫片不能用 shell:false 直接 spawn（Node 抛 EINVAL）→ 必须过 cmd.exe
  assert.equal((await runWith('C:/tools/mcode.cmd', 'win32')).opts.shell, true);
  assert.equal((await runWith('C:/tools/mcode.bat', 'win32')).opts.shell, true);
  // 裸命令名同 `.cmd` 判定：CreateProcess 不按 PATHEXT 解析 .cmd 垫片，裸名可能解析到 .cmd
  // （本机 mcode 就是 mcode.cmd 垫片）→ 必须过 cmd.exe；可能会解析到 .exe，过 shell 也无害。
  assert.equal((await runWith('mcode', 'win32')).opts.shell, true);
  assert.equal((await runWith('mcode', 'win32')).cmd, 'mcode');   // 无空格的裸名不需要引号
  // 显式 .exe / 非 Windows：保持直 spawn
  assert.equal((await runWith('C:/tools/mcode.exe', 'win32')).opts.shell, false);
  assert.equal((await runWith('/opt/mcode.cmd', 'linux')).opts.shell, false);
  // shell:true 下 Node 只拼空格、不替参数加引号 → 含空格的 bin / 路径必须自己补
  const spawnFn = fakeMcSpawn({ stdout: JSON.stringify({ output: JSON.stringify(SEGMENTS) }) });
  await mcodeBackend({ spawnFn, mcodeBin: 'C:/Program Files/mcode.cmd', platform: 'win32', env: {} })
    .rewriteSegments({ page: {}, repoRoot: 'C:/my repo', prompt: 'p', schema: SEGMENT_SCHEMA });
  assert.equal(spawnFn.seen.cmd, '"C:/Program Files/mcode.cmd"');
  assert.equal(spawnFn.seen.args[spawnFn.seen.args.indexOf('--cwd') + 1], '"C:/my repo"');
});

test('detectAvailableBackends: 裸名 mcode 在 win32 以 shell:true 探测，.exe 以 shell:false（与执行同一判定）', async () => {
  const bareCalls = [];
  const bareExec = (cmd, args, opts, cb) => { bareCalls.push({ cmd, args, opts }); cb(null, '0.8.2', ''); };
  assert.deepEqual(
    await detectAvailableBackends({ exec: bareExec, order: ['mcode'], mcodeBin: 'mcode', platform: 'win32' }),
    ['mcode'],
  );
  assert.equal(bareCalls[0].cmd, 'mcode');
  assert.equal(bareCalls[0].opts.shell, true);
  const exeCalls = [];
  const exeExec = (cmd, args, opts, cb) => { exeCalls.push({ cmd, args, opts }); cb(null, '0.8.2', ''); };
  assert.deepEqual(
    await detectAvailableBackends({ exec: exeExec, order: ['mcode'], mcodeBin: 'C:/tools/mcode.exe', platform: 'win32' }),
    ['mcode'],
  );
  assert.equal(exeCalls[0].cmd, 'C:/tools/mcode.exe');
  assert.equal(exeCalls[0].opts.shell, false);
});

test('mcodeBackend: spawn EINVAL 判为 unavailable（sync.js 据此 failover 到 dsh）', async () => {
  // Node 对 Windows 的 .cmd/.bat + shell:false 会**同步**抛 EINVAL。这是「后端起不来」
  // 而不是页面/输出问题：unavailable=true 才会让 sync.js 在 writeSync 里 continue 到下一个
  // 写手（mcode → dsh）；两层都不可用时 sync.js 才 fail-closed 报错。
  const syncThrow = () => { const e = new Error('spawn EINVAL'); e.code = 'EINVAL'; throw e; };
  await assert.rejects(
    mcodeBackend({ spawnFn: syncThrow, env: {} }).rewriteSegments({ page: {}, repoRoot: '/r', prompt: 'p', schema: SEGMENT_SCHEMA }),
    e => e instanceof BackendError && e.unavailable === true && /spawn EINVAL/.test(e.message),
  );
  const asyncEmit = () => {
    const c = new EventEmitter(); c.stdout = new EventEmitter(); c.stderr = new EventEmitter(); c.stdin = { end: () => {} };
    setImmediate(() => { const e = new Error('spawn EINVAL'); e.code = 'EINVAL'; c.emit('error', e); });
    return c;
  };
  await assert.rejects(
    mcodeBackend({ spawnFn: asyncEmit, env: {} }).rewriteSegments({ page: {}, repoRoot: '/r', prompt: 'p', schema: SEGMENT_SCHEMA }),
    e => e instanceof BackendError && e.unavailable === true && /spawn EINVAL/.test(e.message),
  );
});

test('detectAvailableBackends: mcode 是 .cmd 时探测也过 shell；execFile 同步抛 EINVAL 不炸', async () => {
  const calls = [];
  const exec = (cmd, args, opts, cb) => { calls.push({ cmd, args, opts }); cb(null, '0.8.2', ''); };
  assert.deepEqual(
    await detectAvailableBackends({ exec, order: ['mcode'], mcodeBin: 'C:/tools/mcode.cmd', platform: 'win32' }),
    ['mcode'],
  );
  assert.equal(calls[0].opts.shell, true);
  const exeCalls = [];
  await detectAvailableBackends({
    exec: (cmd, args, opts, cb) => { exeCalls.push({ cmd, args, opts }); cb(null, '0.8.2', ''); },
    order: ['mcode'], mcodeBin: 'C:/tools/mcode.exe', platform: 'win32',
  });
  assert.notEqual(exeCalls[0].opts.shell, true);
  // execFile 对 .cmd + shell:false 是**同步抛**（不是回调错误）→ 探测永不抛，只跳过该后端
  const throwing = () => { const e = new Error('spawn EINVAL'); e.code = 'EINVAL'; throw e; };
  assert.deepEqual(
    await detectAvailableBackends({ exec: throwing, order: ['mcode'], mcodeBin: 'C:/tools/mcode.cmd', platform: 'win32' }),
    [],
  );
});

test('parseMcodeOutput: non-JSON stdout passes through; model fields stay visible', () => {
  assert.equal(parseMcodeOutput('not json').text, 'not json');
  const out = parseMcodeOutput(JSON.stringify({ result: 'body', requestedModel: 'a', modelReplacement: 'b' }));
  assert.equal(out.text, 'body');
  assert.equal(out.requestedModel, 'a');
  assert.equal(out.modelReplacement, 'b');
  assert.equal(out.actualModel, 'b');
});

test('dshBackend: rewriteSegments 走同一 stdin 契约（文本兜底，无 schema 能力）', async () => {
  const spawnFn = fakeDshSpawn({ stdout: 'junk\n=== summary\n一句话\n=== analogy\nmetaphor: 像收银条\nbreaksAt: 不汇总\n=== thirtySeconds\n解释\n=== pitfalls\n- 坑 @ lib/a.js\n' });
  const b = dshBackend({ spawnFn, env: {} });
  assert.equal(b.supportsSchema, false);
  const res = await b.rewriteSegments({ page: {}, repoRoot: '/r', prompt: 'BLOCK PROMPT' });
  assert.ok(res.text.startsWith('=== summary'), res.text);
  assert.equal(spawnFn.seen.prompt, 'BLOCK PROMPT');
  assert.deepEqual(spawnFn.seen.args, ['headless', '-']);
});

test('DEFAULT_ENABLED: 默认只有 mcode / dsh；三个旧后端保留代码但不在默认链', async () => {
  assert.deepEqual(DEFAULT_ENABLED, ['mcode', 'dsh']);
  const b = backendFor('claude');
  assert.equal(b.name, 'claude');                          // 显式 opt-in 仍可用
  const chain = await resolveBackendChain('auto', {
    exec: (cmd, args, opts, cb) => cb(null, 'v1', ''),
  });
  assert.deepEqual(chain.map(x => x.name), ['mcode', 'dsh']);
});
