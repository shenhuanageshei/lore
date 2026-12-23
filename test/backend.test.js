// test/backend.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync, rmSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, basename } from 'node:path';
import { claudeBackend, codexBackend, opencodeBackend, dshBackend, backendFor, detectAvailableBackends, probeBackends, resolveBackendChain, BackendError, needsShell, postWriterBridge, resolveWriterModel, writerBridgeConfig, decodeProcessOutput, looksLikeMissingCommand, WRITER_BRIDGE_VIA, WRITER_TOKEN_HEADER } from '../lib/backend.js';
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
import { mcodeBackend, DEFAULT_ENABLED, parseMcodeOutput, staleDiagnosticDirs, DIAG_KEEP } from '../lib/backend.js';
import { SEGMENT_SCHEMA, parseSegments, sameModelIdentity } from '../lib/write.js';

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
  assert.equal(exeCalls[0].opts.shell, false);
  // execFile 对 .cmd + shell:false 是**同步抛**（不是回调错误）→ 探测永不抛，只跳过该后端
  const throwing = () => { const e = new Error('spawn EINVAL'); e.code = 'EINVAL'; throw e; };
  assert.deepEqual(
    await detectAvailableBackends({ exec: throwing, order: ['mcode'], mcodeBin: 'C:/tools/mcode.cmd', platform: 'win32' }),
    [],
  );
});

// 计划 §7.35-C：探测失败要分档（bin-missing / timeout / other），设置页据此在写手选项旁说人话。
// 本机实测：PATH 里没有 dsh —— 旧实现只会得到「不可用」，用户不知道该装 dsh 还是换 mcode。
test('probeBackends: dsh 找不到 → bin-missing（文案含 dsh 与 PATH）；超时 → timeout；其它 → 原文', async () => {
  const miss = await probeBackends({ exec: missingExec(), order: ['dsh'] });
  assert.deepEqual(miss.available, []);
  assert.equal(miss.reasons.dsh.kind, 'bin-missing');
  assert.match(miss.reasons.dsh.message, /dsh/);
  assert.match(miss.reasons.dsh.message, /PATH/);
  assert.match(miss.reasons.dsh.message, /装 dsh CLI 或改选/);

  // shell 模式下「命令根本不存在」是 exit 1 + 这行 stderr（不是 ENOENT）→ 同判 bin-missing。
  const shellMissing = (cmd, args, opts, cb) =>
    cb(new Error('exit 1'), '', "'dsh' is not recognized as an internal or external command");
  const sh = await probeBackends({ exec: shellMissing, order: ['dsh'] });
  assert.equal(sh.reasons.dsh.kind, 'bin-missing');

  // 超时（本端 kill：killed / ETIMEDOUT）→ timeout 档，文案点名写手与探测预算。
  const timedOut = (cmd, args, opts, cb) => { const e = new Error('killed'); e.killed = true; cb(e, '', ''); };
  const to = await probeBackends({ exec: timedOut, order: ['dsh'] });
  assert.equal(to.reasons.dsh.kind, 'timeout');
  assert.match(to.reasons.dsh.message, /dsh/);
  assert.match(to.reasons.dsh.message, /20000ms/);

  // 其它失败：保留命令自己的原文（不概括、不编造）。
  const other = (cmd, args, opts, cb) => cb(new Error('exit 3'), '', 'provider not configured: minimax');
  const o = await probeBackends({ exec: other, order: ['dsh'] });
  assert.equal(o.reasons.dsh.kind, 'other');
  assert.match(o.reasons.dsh.message, /provider not configured: minimax/);
  assert.match(o.reasons.dsh.message, /lore doctor/);

  // 可用时不产出任何原因（不为了好看编一条）。
  const ok = await probeBackends({ exec: okExec(), order: ['dsh'] });
  assert.deepEqual(ok.available, ['dsh']);
  assert.deepEqual(ok.reasons, {});
  // 既有契约不变：detectAvailableBackends 仍只返回名单（调用方不必改）。
  assert.deepEqual(await detectAvailableBackends({ exec: missingExec() }), []);
});

// 计划 §7.37-3：Windows 的 cmd.exe 按 OEM 代码页（简中 GBK/936）写错误，按 UTF-8 解就是满屏 U+FFFD
// （现场原文 `'dsh' �����ڲ����ⲿ���??`）。解码器必须「合法 UTF-8 原样、不是 UTF-8 就按 OEM 重解」。
test('decodeProcessOutput: OEM（GBK）输出重解不留 U+FFFD；合法 UTF-8 原样保留', () => {
  // GBK 的「你好」= C4 E3 BA C3 —— 这四字节不是合法 UTF-8，正是现场那种形态。
  const gbk = Buffer.from([0xC4, 0xE3, 0xBA, 0xC3]);
  const text = decodeProcessOutput(gbk, { platform: 'win32' });
  assert.equal(text.includes('\uFFFD'), false);
  assert.equal(text, '你好');
  // 合法 UTF-8（含中文）绝不改口径：先严格 UTF-8 成功就不进 OEM 分支。
  const utf8 = Buffer.from('普通 UTF-8 输出：写手不可用', 'utf8');
  assert.equal(decodeProcessOutput(utf8, { platform: 'win32' }), '普通 UTF-8 输出：写手不可用');
  // 非 Windows 不乱套 GBK（乱套会把拉丁文错误解成中文乱码）。
  assert.equal(decodeProcessOutput(Buffer.from([0xC4, 0xE3]), { platform: 'linux' }).includes('\uFFFD'), true);
  // 已经是字符串（调用方自己指定了 encoding）→ 原样，不推翻那层选择；空/缺失 → 空串。
  assert.equal(decodeProcessOutput('已经是字符串'), '已经是字符串');
  assert.equal(decodeProcessOutput(null), '');
  assert.equal(decodeProcessOutput(Buffer.alloc(0)), '');
  // 缺命令的判据：英文原文与常见本地化原文都认，命中与否都不回显。
  assert.equal(looksLikeMissingCommand("'dsh' is not recognized as an internal or external command"), true);
  assert.equal(looksLikeMissingCommand("'dsh' 不是内部或外部命令，也不是可运行的程序或批处理文件。"), true);
  assert.equal(looksLikeMissingCommand('provider not configured: minimax'), false);
});

// 计划 §7.37-3：bin-missing 的判定**不依赖本地化文案**——本地化原文、空输出、只有乱码，
// 三种都判 bin-missing；用户文案用我们自己的话（含 dsh 与 PATH），绝不回显乱码原文。
test('probeBackends: 本地化错误 / 空输出 / 只剩乱码 都判 bin-missing（文案含 dsh 与 PATH，无乱码）', async () => {
  // ① 中文「不是内部或外部命令」：解码后必须认出来，且**不回显**这句原文。
  const localized = (cmd, args, opts, cb) =>
    cb(new Error('exit 1'), '', Buffer.from("'dsh' 不是内部或外部命令，也不是可运行的程序或批处理文件。", 'utf8'));
  const cn = await probeBackends({ exec: localized, order: ['dsh'] });
  assert.equal(cn.reasons.dsh.kind, 'bin-missing');
  assert.match(cn.reasons.dsh.message, /dsh/);
  assert.match(cn.reasons.dsh.message, /PATH/);
  assert.equal(cn.reasons.dsh.message.includes('不是内部或外部命令'), false, '不回显命令原文，用我们自己的话');
  assert.equal(cn.reasons.dsh.message.includes('\uFFFD'), false);

  // ② exit≠0 且没有任何输出（连 message 都只有 'exit 1'）→ 同样是「命令根本没起来」。
  const silent = (cmd, args, opts, cb) => { const e = new Error('exit 1'); cb(e, '', ''); };
  const empty = await probeBackends({ exec: silent, order: ['dsh'] });
  assert.equal(empty.reasons.dsh.kind, 'bin-missing');
  assert.match(empty.reasons.dsh.message, /PATH/);

  // ③ 只剩解码失败留下的 U+FFFD（以及空白）也算「没有可识别输出」。
  const garbled = (cmd, args, opts, cb) => cb(new Error('exit 1'), '', ' \uFFFD\uFFFD \r\n');
  assert.equal((await probeBackends({ exec: garbled, order: ['dsh'] })).reasons.dsh.kind, 'bin-missing');

  // ④ 一条读得懂的错误仍然落 other（原文保留，别冒充「没装」）——空输出规则不许吞掉它。
  const readable = (cmd, args, opts, cb) => cb(new Error('exit 3'), '', 'provider not configured: minimax');
  const other = await probeBackends({ exec: readable, order: ['dsh'] });
  assert.equal(other.reasons.dsh.kind, 'other');
  assert.match(other.reasons.dsh.message, /provider not configured: minimax/);
});

test('parseMcodeOutput: non-JSON stdout passes through; model fields stay visible', () => {
  assert.equal(parseMcodeOutput('not json').text, 'not json');
  const out = parseMcodeOutput(JSON.stringify({ result: 'body', requestedModel: 'a', modelReplacement: 'b' }));
  assert.equal(out.text, 'body');
  assert.equal(out.requestedModel, 'a');
  assert.equal(out.modelReplacement, 'b');
  assert.equal(out.actualModel, 'b');
});

// 计划 §7.23.2 ②（t-58）：modelReplacement 的对象形态走**显式 typeof 链**（modelId → to → 旧逻辑）。
// 旧实现的对象形态一律落到 json.model，甚至可能把对象本身当模型名——两条都是本次要钉死的。
test('parseMcodeOutput: modelReplacement 对象取 modelId / to；{} 与 {foo:1} 回退旧逻辑（不拿对象当模型名）', () => {
  const out = (extra) => parseMcodeOutput(JSON.stringify({ output: 'body', requestedModel: 'a', ...extra }));
  assert.equal(out({ modelReplacement: { modelId: 'x' } }).actualModel, 'x');
  assert.equal(out({ modelReplacement: { to: 'y' } }).actualModel, 'y');
  assert.equal(out({ modelReplacement: { modelId: 'x', to: 'y' } }).actualModel, 'x', 'modelId 优先于 to');
  // 无字符串键 → 旧逻辑：json.model 兜底；绝不把对象本身当模型名
  assert.equal(out({ modelReplacement: { foo: 1 }, model: 'm-old' }).actualModel, 'm-old');
  assert.equal(out({ modelReplacement: {} }).actualModel, null, '既无字符串键也无 model → null（不冒充）');
  assert.notEqual(out({ modelReplacement: {} }).actualModel, '[object Object]');
  // 旧逻辑保底顺序不变：actualModel 字段优先于替换值
  assert.equal(out({ modelReplacement: { modelId: 'x' }, actualModel: 'explicit' }).actualModel, 'explicit');
  assert.equal(out({ modelReplacement: 'plain-string' }).actualModel, 'plain-string', '字符串形态行为不变');
});

// t-58 收口（确认评审 #3）：空串 / 纯空白串**不是**替换模型名——落回旧逻辑（json.model / null）。
// 旧实现把 '' 当字符串替换名：actualModel 得 '' 且不回退 json.model；lib/write.js 的 replaced
// 分支只认 `replacement.trim()` 非空，两处口径必须一致（空串不算「显式替换」）。
test('parseMcodeOutput: modelReplacement 空串/纯空白不算替换模型名（回退 json.model，不记为替换）', () => {
  const out = (extra) => parseMcodeOutput(JSON.stringify({ output: 'body', ...extra }));
  assert.equal(out({ modelReplacement: '', model: 'm-old' }).actualModel, 'm-old', '空串必须回退 json.model');
  assert.equal(out({ modelReplacement: '' }).actualModel, null, '既无替换名也无 model → null（不冒充）');
  assert.equal(out({ modelReplacement: '   ', model: 'm-old' }).actualModel, 'm-old', '纯空白同样不是模型名');
  assert.equal(out({ modelReplacement: '   ' }).actualModel, null);
  // 原始回报原样保留（可见），只是不再被当成模型名。
  assert.equal(out({ modelReplacement: '' }).modelReplacement, '');
  // 与 lib/write.js 的 replaced 判定同口径：requested 与回退后的 actual 身份相同 → 不记为 replaced。
  const same = out({ requestedModel: 'm', modelReplacement: '', model: 'm' });
  assert.equal(same.actualModel, 'm');
  assert.equal(sameModelIdentity(same.requestedModel, same.actualModel), true, '身份相同 → replaced=false');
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

// 计划 §7.23.2 ①（t-58）：dsh 文本兜底切点。标记集合**只有** '=== summary' 一个。
test('dshBackend: reasoning 里先出现 {、正文块标记更靠后 → 从 === summary 切，四段解析正确（旧实现会红）', async () => {
  // 关键构造：reasoning 里先有一段**能被 JSON.parse 的**假对象（旧的「首个 { 就当切点」会从它开始切，
  // 于是 parseSegments 拿到的是半截推理而不是四段）；真正的正文块标记在它之后。
  const stdout = [
    'thinking: 先看一个假的 {"summary":"推理里的半截 JSON"}',
    '=== summary',
    '真正的一句话',
    '=== analogy',
    'metaphor: 像一本账本',
    'breaksAt: 不记账',
    '=== thirtySeconds',
    '真正的解释',
    '=== pitfalls',
    '- 坑 @ lib/a.js',
    '',
  ].join('\n');
  const res = await dshBackend({ spawnFn: fakeDshSpawn({ stdout }), env: {} })
    .rewriteSegments({ page: {}, repoRoot: '/r', prompt: 'p' });
  assert.ok(res.text.startsWith('=== summary'), '必须从块标记处切：' + res.text.slice(0, 80));
  const segs = parseSegments(res.text);
  assert.equal(segs.summary, '真正的一句话');
  assert.deepEqual(segs.analogy, { metaphor: '像一本账本', breaksAt: '不记账' });
  assert.equal(segs.thirtySeconds, '真正的解释');
  assert.deepEqual(segs.pitfalls, ['坑 @ lib/a.js']);
});

test('dshBackend: 没有 === summary 标记时才退回首个 {（既有行为不变）', async () => {
  const json = { summary: 's', analogy: { metaphor: 'm', breaksAt: 'b' }, thirtySeconds: 't', pitfalls: ['坑 @ lib/a.js'] };
  const stdout = '日志行\n' + JSON.stringify(json) + '\n';
  const res = await dshBackend({ spawnFn: fakeDshSpawn({ stdout }), env: {} })
    .rewriteSegments({ page: {}, repoRoot: '/r', prompt: 'p' });
  assert.ok(res.text.startsWith('{'), res.text.slice(0, 40));
  assert.deepEqual(JSON.parse(res.text), json);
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

// ---------------------------------------------------------------------------
// 修复轮（2026-12-11）：超时判 timeout / shell 缺命令判不可用 / 探活 dshBin /
// 诊断目录无界增长。每条都能在旧实现上变红。
// ---------------------------------------------------------------------------

// fake spawn：模拟 runSpawn 的定时器路径——kill() 之后 close 的 code 是 null、signal 是 SIGTERM。
function fakeKilledSpawn({ signal = 'SIGTERM', killedState = true } = {}) {
  const seen = {};
  const fn = (cmd, args, opts) => {
    Object.assign(seen, { cmd, args, opts });
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.killed = false;
    child.kill = () => { child.killed = true; };
    child.stdin = { end: (payload) => {
      seen.prompt = payload;
      setImmediate(() => {
        child.killed = killedState;
        child.emit('close', null, signal);
      });
    } };
    return child;
  };
  fn.seen = seen;
  return fn;
}

test('mcodeBackend: 定时器 kill 后 close(null) 判 timeout（不是 backend-exit）；SIGTERM 单独也够', async () => {
  // close 的 code=null 时旧实现 new Error('exit null') 不带 killed → 归 backend-exit（transient，
  // 1h/6h 重试）。规格 §2.1 / §7.4：超时 = structural，第一次就停。
  for (const spawnFn of [fakeKilledSpawn(), fakeKilledSpawn({ killedState: false, signal: 'SIGTERM' })]) {
    await assert.rejects(
      mcodeBackend({ spawnFn, env: {} }).rewriteSegments({ page: {}, repoRoot: '/r', prompt: 'p', schema: SEGMENT_SCHEMA }),
      e => e instanceof BackendError && e.reasonKind === 'timeout' && e.unavailable !== true,
    );
  }
});

test('dshBackend: 定时器 kill 后 close(null) 判 timeout（dsh 侧同款）', async () => {
  await assert.rejects(
    dshBackend({ spawnFn: fakeKilledSpawn(), env: {} }).rewritePage({ page: { path: 'x' }, repoRoot: '/r' }),
    e => e instanceof BackendError && e.reasonKind === 'timeout' && e.unavailable !== true,
  );
});

test('mcodeBackend: mcode 自身 --timeout 先到（固定措辞）也判 timeout', async () => {
  const spawnFn = fakeMcSpawn({ code: 1, stderr: 'mcode exec timeout: The run timed out.' });
  await assert.rejects(
    mcodeBackend({ spawnFn, env: {} }).rewriteSegments({ page: {}, repoRoot: '/r', prompt: 'p', schema: SEGMENT_SCHEMA }),
    e => e instanceof BackendError && e.reasonKind === 'timeout' && e.unavailable !== true,
  );
});

test('mcodeBackend: shell 模式缺命令（cmd 未识别 / sh command not found / 9009）判不可用', async () => {
  const stderrs = [
    "'mcode' is not recognized as an internal or external command,\r\noperable program or batch file.",
    'sh: 1: mcode: command not found',
    'cmd.exe exited with errorlevel 9009',
  ];
  for (const stderr of stderrs) {
    const spawnFn = fakeMcSpawn({ code: 1, stderr });
    await assert.rejects(
      mcodeBackend({ spawnFn, env: {} }).rewriteSegments({ page: {}, repoRoot: '/r', prompt: 'p', schema: SEGMENT_SCHEMA }),
      e => e instanceof BackendError && e.unavailable === true && e.reasonKind === 'backend-unavailable',
    );
  }
});

test('staleDiagnosticDirs: 只删最老的 run-* 目录（纯函数，按 mtime 判新旧）', () => {
  const entries = Array.from({ length: 25 }, (_, i) => ({ name: 'run-' + String(i).padStart(6, '0'), mtimeMs: i * 1000 }));
  assert.equal(DIAG_KEEP, 20);
  assert.deepEqual(staleDiagnosticDirs(entries, DIAG_KEEP), [
    'run-000000', 'run-000001', 'run-000002', 'run-000003', 'run-000004',
  ]);
  assert.deepEqual(staleDiagnosticDirs(entries.slice(0, DIAG_KEEP), DIAG_KEEP), []);
  // 非 run- 条目（schema 临时目录之类）不归它管。
  const mixed = staleDiagnosticDirs([{ name: 'keep.json', mtimeMs: 1 }, ...entries], DIAG_KEEP);
  assert.equal(mixed.length, 5);
  assert.ok(!mixed.includes('keep.json'));
  assert.deepEqual(staleDiagnosticDirs([], DIAG_KEEP), []);
});

test('mcodeBackend: 诊断目录只留最近 DIAG_KEEP 个（超出的老目录被清，调用不受影响）', async () => {
  const root = mkdtempSync(join(tmpdir(), 'lore-mc-prune-'));
  try {
    const base = join(root, '.lore', '.state', 'mcode-diagnostics');
    mkdirSync(base, { recursive: true });
    for (let i = 0; i < 21; i += 1) {
      const dir = join(base, 'run-old-' + String(i).padStart(2, '0'));
      mkdirSync(dir);
      const old = new Date(1000 + i * 1000);
      utimesSync(dir, old, old);
    }
    const spawnFn = fakeMcSpawn({ stdout: JSON.stringify({ output: JSON.stringify(SEGMENTS) }) });
    await mcodeBackend({ spawnFn, env: {} }).rewriteSegments({ page: {}, repoRoot: root, prompt: 'p', schema: SEGMENT_SCHEMA });
    const dirs = readdirSync(base).filter(n => n.startsWith('run-'));
    assert.equal(dirs.length, DIAG_KEEP);                       // 21 老 + 1 新 → 留 20
    assert.ok(!dirs.includes('run-old-00'));
    assert.ok(!dirs.includes('run-old-01'));
    const diag = spawnFn.seen.args[spawnFn.seen.args.indexOf('--diagnostics-dir') + 1];
    assert.ok(dirs.includes(basename(diag)), '本次新建的诊断目录必须保留');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('detectAvailableBackends: dsh 探活用 dshBin（不再写死 dsh）', async () => {
  const calls = [];
  const exec = (cmd, args, opts, cb) => { calls.push({ cmd, args, opts }); cb(null, '0.2.1', ''); };
  assert.deepEqual(await detectAvailableBackends({ exec, order: ['dsh'], dshBin: 'C:/tools/dsh.cmd' }), ['dsh']);
  assert.equal(calls[0].cmd, 'C:/tools/dsh.cmd');
  assert.equal(calls[0].opts.shell, true);
});

test('resolveBackendChain: platform / dshBin 透传给探活（win32 裸名 mcode 过 shell）', async () => {
  const calls = [];
  const exec = (cmd, args, opts, cb) => {
    calls.push({ cmd, args, shell: opts.shell });
    if (cmd === 'mcode') return cb(null, 'v1', '');
    return cb(new Error('nope'), '', '');
  };
  const chain = await resolveBackendChain('auto', { exec, platform: 'win32', mcodeBin: 'mcode', dshBin: 'dsh' });
  assert.deepEqual(chain.map(b => b.name), ['mcode']);
  assert.equal(calls[0].cmd, 'mcode');
  assert.equal(calls[0].shell, true);
  // dshBin 同样透传：enabled 只留 dsh 时探活命令必须是传入的那个。
  const dshCalls = [];
  const dshExec = (cmd, args, opts, cb) => { dshCalls.push(cmd); cb(null, 'v1', ''); };
  const dshChain = await resolveBackendChain('auto', { exec: dshExec, enabled: ['dsh'], dshBin: '/opt/dsh' });
  assert.deepEqual(dshChain.map(b => b.name), ['dsh']);
  assert.equal(dshCalls[0], '/opt/dsh');
});

// ---------------------------------------------------------------------------
// 插件桥（计划 §7.36 / t-76）：dsh 写手不再依赖 PATH 里的 CLI，改由宿主 llm 服务出文本。
// 本组用例只注入假 fetch（零网络、零真进程），逐条钉住 S2 的验收：
//   ① 桥可达 → dsh 可用且 via:'plugin-bridge'；
//   ② 桥不可达 → 回落 CLI（无 CLI 时 bin-missing；有 CLI 就照旧可用，且不谎报 via）；
//   ③ 桥模式写页**不 spawn**，prompt / 令牌 / Origin 都到位，回来文本走既有切点与质量门；
//   ④ 桥失败 → BackendError（no-llm 可 failover；timeout 判超时），绝不假装写成功。
// ---------------------------------------------------------------------------

const BRIDGE_URL = 'http://127.0.0.1:57968/dsh-lore/write';
const BRIDGE_TOKEN = 'tok-abc123';
const bridgeEnv = (over = {}) => Object.assign({
  LORE_WRITER_BRIDGE: BRIDGE_URL,
  LORE_WRITER_TOKEN: BRIDGE_TOKEN,
}, over);

// 假插件桥：replies 按序消费（只剩一条就一直用它）；payload 为对象时序列化成 JSON 文本。
// 每一项可以是：{ payload, status } 或一个 Error（模拟不可达 / 网络失败）。
function fakeBridgeFetch(replies = []) {
  const calls = [];
  const fetchFn = async (url, init = {}) => {
    let parsedBody = null;
    try { parsedBody = init.body ? JSON.parse(init.body) : null; } catch { parsedBody = init.body ?? null; }
    calls.push({ url, init, headers: init.headers ?? {}, body: parsedBody });
    const reply = replies.length > 1 ? replies.shift() : replies[0];
    if (reply instanceof Error) throw reply;
    const status = Number.isFinite(reply?.status) ? reply.status : 200;
    const payload = reply?.payload === undefined ? { ok: true, probe: true } : reply.payload;
    return {
      ok: status >= 200 && status < 300,
      status,
      text: async () => (typeof payload === 'string' ? payload : JSON.stringify(payload)),
    };
  };
  return { fetchFn, calls };
}

test('probeBackends: 插件桥可达 → dsh 可用且 via=plugin-bridge（零 spawn、探活零 llm）', async () => {
  const { fetchFn, calls } = fakeBridgeFetch([{ payload: { ok: true, probe: true } }]);
  let spawned = 0;
  const exec = (cmd, args, opts, cb) => { spawned += 1; cb(null, 'v1', ''); };

  const probe = await probeBackends({ exec, order: ['dsh'], env: bridgeEnv(), fetchFn });

  assert.deepEqual(probe.available, ['dsh']);
  assert.equal(probe.via.dsh, WRITER_BRIDGE_VIA);
  assert.equal(probe.via.dsh, 'plugin-bridge');
  assert.deepEqual(probe.reasons, {}, '可用时不编原因');
  assert.equal(spawned, 0, '桥可达就不该再 spawn CLI 探测');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, BRIDGE_URL);
  assert.deepEqual(calls[0].body, { probe: true }, '探活是零 llm 的 probe 请求');
  assert.equal(calls[0].headers[WRITER_TOKEN_HEADER], BRIDGE_TOKEN);
  assert.equal(calls[0].headers.origin, 'http://127.0.0.1:57968',
    '引擎自己带 Origin（插件侧写手桥的同源闸要求 Origin 等于宿主源）');
});

test('probeBackends: 桥不可达 → 回落 CLI 判定（无 CLI 时 bin-missing，不冒充可用）', async () => {
  const { fetchFn } = fakeBridgeFetch([new Error('connect ECONNREFUSED 127.0.0.1:57968')]);
  const probe = await probeBackends({ exec: missingExec(), order: ['dsh'], env: bridgeEnv(), fetchFn });
  assert.deepEqual(probe.available, []);
  assert.equal(probe.reasons.dsh.kind, 'bin-missing');
  assert.deepEqual(probe.via, {}, '没走桥就不该有 via（也不该谎报 plugin-bridge）');
});

test('probeBackends: 桥不可达但 CLI 在 → 仍可用，但 via 为空（不谎报插件桥）', async () => {
  const { fetchFn } = fakeBridgeFetch([new Error('boom')]);
  const probe = await probeBackends({ exec: okExec(), order: ['dsh'], env: bridgeEnv(), fetchFn });
  assert.deepEqual(probe.available, ['dsh']);
  assert.deepEqual(probe.via, {});
});

test('probeBackends: 桥在但拒绝探活（令牌不对）→ 视为不可达 → 回落 CLI', async () => {
  const { fetchFn } = fakeBridgeFetch([{ status: 400, payload: { ok: false, reason: 'bad-request', error: '写手令牌不匹配' } }]);
  let spawned = 0;
  const exec = (cmd, args, opts, cb) => { spawned += 1; cb(null, 'v1', ''); };
  const probe = await probeBackends({ exec, order: ['dsh'], env: bridgeEnv(), fetchFn });
  assert.deepEqual(probe.available, ['dsh'], 'CLI 在 → 仍可用（回落判定）');
  assert.deepEqual(probe.via, {}, '令牌都不对就不能说「经插件桥可用」');
  assert.equal(spawned, 1, '桥判不通时必须真的去探 CLI');
});

test('writerBridgeConfig: 两件套缺一 / URL 非法 → null（回落 CLI，不假装可用）', () => {
  assert.equal(writerBridgeConfig({}), null);
  assert.equal(writerBridgeConfig(null), null);
  assert.equal(writerBridgeConfig({ LORE_WRITER_BRIDGE: BRIDGE_URL }), null, '缺令牌 = 没配桥');
  assert.equal(writerBridgeConfig({ LORE_WRITER_TOKEN: BRIDGE_TOKEN }), null, '缺 URL = 没配桥');
  assert.equal(writerBridgeConfig({ LORE_WRITER_BRIDGE: 'not a url', LORE_WRITER_TOKEN: BRIDGE_TOKEN }), null);
  assert.equal(writerBridgeConfig({ LORE_WRITER_BRIDGE: 'ftp://127.0.0.1/x', LORE_WRITER_TOKEN: BRIDGE_TOKEN }), null);
  assert.deepEqual(
    writerBridgeConfig({ LORE_WRITER_BRIDGE: '  ' + BRIDGE_URL + '  ', LORE_WRITER_TOKEN: '  ' + BRIDGE_TOKEN + '  ' }),
    { url: BRIDGE_URL, token: BRIDGE_TOKEN, origin: 'http://127.0.0.1:57968' },
  );
});

test('dshBackend: 桥模式不 spawn；prompt/令牌/Origin 到位，文本走同一套 === summary 切点', async () => {
  let spawned = 0;
  const spawnFn = () => { spawned += 1; throw new Error('桥模式绝不该 spawn'); };
  const { fetchFn, calls } = fakeBridgeFetch([{
    payload: { ok: true, text: 'dsh: reasoning…\n=== summary\n一句话\n=== analogy\nmetaphor: 管道' },
  }]);
  // model: null 显式声明「没配模型」，避免宿主环境里的 LORE_DSH_MODEL 影响本用例。
  const b = dshBackend({ spawnFn, env: bridgeEnv(), model: null, fetchFn });

  assert.equal(b.name, 'dsh');
  assert.equal(b.via, WRITER_BRIDGE_VIA, '构造期就能看出它是桥模式');

  const res = await b.rewriteSegments({ prompt: '写四段', repoRoot: '/r', timeoutMs: 5000 });

  assert.equal(spawned, 0, '桥模式零 spawn（这正是 t-76 的目的：不依赖 PATH 里的 dsh）');
  assert.equal(res.text, '=== summary\n一句话\n=== analogy\nmetaphor: 管道', 'reasoning 必须在切点之前被切掉');
  assert.deepEqual(calls[0].body, { prompt: '写四段' }, '没配模型时省略 model 字段（由宿主默认决定）');
  assert.equal(calls[0].headers[WRITER_TOKEN_HEADER], BRIDGE_TOKEN);
  assert.equal(calls[0].headers['content-type'], 'application/json');
});

test('dshBackend: 桥模式把模型（形如 provider/model）一起发过去并回报 requestedModel', async () => {
  const { fetchFn, calls } = fakeBridgeFetch([{ payload: { ok: true, text: '=== summary\n好' } }]);
  const b = dshBackend({ env: bridgeEnv(), model: 'minimax/MiniMax-M4', fetchFn });
  const res = await b.rewriteSegments({ prompt: '写四段', repoRoot: '/r', timeoutMs: 5000 });
  assert.deepEqual(calls[0].body, { prompt: '写四段', model: 'minimax/MiniMax-M4' });
  assert.equal(res.requestedModel, 'minimax/MiniMax-M4', '请求的模型要回报（writer 溯源用），actual 由宿主决定、不编造');
  assert.equal('actualModel' in res, false);
});

test('resolveWriterModel: 显式入参 > LORE_DSH_MODEL 缺省 > .lore/.state/sync.json；都拿不到 → null', () => {
  const dir = mkdtempSync(join(tmpdir(), 'lore-bridge-model-'));
  try {
    assert.equal(resolveWriterModel('p/explicit', dir), 'p/explicit');
    mkdirSync(join(dir, '.lore', '.state'), { recursive: true });
    writeFileSync(join(dir, '.lore', '.state', 'sync.json'), JSON.stringify({ model: ' minimax/MiniMax-M3 ' }));
    assert.equal(resolveWriterModel(null, dir), 'minimax/MiniMax-M3', '设置页的模型要真的到得了桥');
    assert.equal(resolveWriterModel('p/explicit', dir), 'p/explicit', '显式入参永远优先');

    // 坏 JSON / 空 model / 没目录 → null（省略 provider/model，不编造）
    writeFileSync(join(dir, '.lore', '.state', 'sync.json'), '{broken');
    assert.equal(resolveWriterModel(null, dir), null);
    writeFileSync(join(dir, '.lore', '.state', 'sync.json'), JSON.stringify({ model: '   ' }));
    assert.equal(resolveWriterModel(null, dir), null);
    assert.equal(resolveWriterModel(undefined, join(dir, 'no-such-repo')), null);
    assert.equal(resolveWriterModel(undefined, null), null);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('dshBackend: 桥失败 → BackendError（no-llm / no-model 可 failover；超时判 timeout）', async () => {
  const noLlm = fakeBridgeFetch([{ payload: { ok: false, reason: 'no-llm', message: '宿主没有 llm 服务' } }]);
  await assert.rejects(
    dshBackend({ env: bridgeEnv(), fetchFn: noLlm.fetchFn }).rewriteSegments({ prompt: 'x', repoRoot: '/r' }),
    (e) => e instanceof BackendError && e.unavailable === true
      && e.reasonKind === 'backend-unavailable' && /no-llm/.test(e.message) && /宿主没有 llm 服务/.test(e.message),
  );

  const noModel = fakeBridgeFetch([{ payload: { ok: false, reason: 'no-model', message: '请去设置页选模型' } }]);
  await assert.rejects(
    dshBackend({ env: bridgeEnv(), fetchFn: noModel.fetchFn }).rewriteSegments({ prompt: 'x', repoRoot: '/r' }),
    (e) => e instanceof BackendError && e.unavailable === true && /no-model/.test(e.message),
  );

  // 挂住的桥：有界等待 → timeout（structural，不 failover、不挂死写页）
  const hung = () => new Promise(() => {});
  await assert.rejects(
    dshBackend({ env: bridgeEnv(), fetchFn: hung }).rewriteSegments({ prompt: 'x', repoRoot: '/r', timeoutMs: 20 }),
    (e) => e instanceof BackendError && e.unavailable === false && e.reasonKind === 'timeout' && /timeout/.test(e.message),
  );
});

test('postWriterBridge: 不可达 / 非 JSON / 拒绝 都收敛成结构化结果（永不抛）', async () => {
  const unreachable = await postWriterBridge({
    url: BRIDGE_URL, token: BRIDGE_TOKEN, body: { probe: true },
    fetchFn: async () => { throw new Error('ECONNREFUSED'); },
  });
  assert.equal(unreachable.ok, false);
  assert.equal(unreachable.reason, 'unreachable');
  assert.match(unreachable.message, /ECONNREFUSED/);

  const notJson = await postWriterBridge({
    url: BRIDGE_URL, token: BRIDGE_TOKEN, body: { probe: true },
    fetchFn: async () => ({ ok: true, status: 200, text: async () => '<html>nope</html>' }),
  });
  assert.equal(notJson.ok, false);
  assert.equal(notJson.reason, 'bridge-bad-response');

  const rejected = await postWriterBridge({
    url: BRIDGE_URL, token: BRIDGE_TOKEN, body: { prompt: 'x' },
    fetchFn: async () => ({
      ok: false, status: 400,
      text: async () => JSON.stringify({ ok: false, reason: 'bad-request', error: '令牌不对' }),
    }),
  });
  assert.equal(rejected.ok, false);
  assert.equal(rejected.reason, 'bad-request');
  assert.equal(rejected.status, 400);
  assert.equal(rejected.message, '令牌不对');
});

// 计划 §7.40-2（真机缺陷②）：桥「成功收完流但正文为空」必须被当**失败**，且诊断（块类型计数）能一路
// 带到上层。成功判据仍是 payload.ok === true；reason='empty-answer' → ok:false + detail.chunkTypes，
// 并且**不标 unavailable**（桥是通的，只是这次没正文）——上层按普通失败返回，不做「桥不可用」的处置。
test('postWriterBridge: text-only → ok + 文本；empty-answer → ok:false + detail.chunkTypes（不当 unreachable）', async () => {
  const textOnly = await postWriterBridge({
    url: BRIDGE_URL, token: BRIDGE_TOKEN, body: { prompt: 'x' },
    fetchFn: async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ ok: true, text: '正文' }) }),
  });
  assert.equal(textOnly.ok, true);
  assert.equal(textOnly.text, '正文');
  assert.equal('detail' in textOnly, false, '成功路径不许多带诊断字段');

  const empty = await postWriterBridge({
    url: BRIDGE_URL, token: BRIDGE_TOKEN, body: { prompt: 'x' },
    fetchFn: async () => ({
      ok: true, status: 200,
      text: async () => JSON.stringify({ ok: false, reason: 'empty-answer', chunkTypes: { reasoning: 12 }, chars: 0 }),
    }),
  });
  assert.equal(empty.ok, false);
  assert.equal(empty.reason, 'empty-answer');
  assert.equal(empty.status, 200);
  assert.deepEqual(empty.detail, { chunkTypes: { reasoning: 12 }, chars: 0 });
  assert.match(empty.message, /没有返回正文/);
  assert.doesNotMatch(empty.message, /HTTP 200/, '空答案不能退化成「插件桥返回 HTTP 200」这种黑话');

  // t-88：桥给的诊断必须原样进 detail——上层（/api/ask/ai）只做原样合并，真因能不能到 HTTP 响应
  // 取决于这一层有没有把它丢掉。stopReason / sampleChunkKeys / textDeltaKeys 都是键名类读数（无正文）。
  const diagnosed = await postWriterBridge({
    url: BRIDGE_URL, token: BRIDGE_TOKEN, body: { prompt: 'x' },
    fetchFn: async () => ({
      ok: true, status: 200,
      text: async () => JSON.stringify({
        ok: false, reason: 'empty-answer',
        chunkTypes: { 'text-delta': 2 }, chars: 0,
        stopReason: 'max_tokens',
        sampleChunkKeys: [['type', 'value'], ['type', 'value']],
        textDeltaKeys: ['type', 'value'],
      }),
    }),
  });
  assert.deepEqual(diagnosed.detail, {
    chunkTypes: { 'text-delta': 2 },
    chars: 0,
    stopReason: 'max_tokens',
    sampleChunkKeys: [['type', 'value'], ['type', 'value']],
    textDeltaKeys: ['type', 'value'],
  }, '诊断字段原样带出（不重写、不概括）');

  // 写页链路：普通失败（unavailable=false → 不触发 failover），消息里点名 empty-answer 便于诊断。
  await assert.rejects(
    dshBackend({
      env: bridgeEnv(),
      fetchFn: async () => ({
        ok: true, status: 200,
        text: async () => JSON.stringify({ ok: false, reason: 'empty-answer', chunkTypes: { reasoning: 3 } }),
      }),
    }).rewriteSegments({ prompt: 'x', repoRoot: '/r' }),
    (e) => e instanceof BackendError && e.unavailable === false && /empty-answer/.test(e.message),
  );
});

test('resolveBackendChain: 桥模式下显式 dsh 与 auto 都带回 via=plugin-bridge', async () => {
  const { fetchFn } = fakeBridgeFetch([{ payload: { ok: true, probe: true } }]);

  const explicit = await resolveBackendChain('dsh', { env: bridgeEnv(), fetchFn });
  assert.equal(explicit.length, 1);
  assert.equal(explicit[0].name, 'dsh');
  assert.equal(explicit[0].via, 'plugin-bridge');

  const auto = await resolveBackendChain('auto', {
    exec: missingExec(), enabled: ['dsh'], env: bridgeEnv(), fetchFn,
  });
  assert.deepEqual(auto.map(b => b.name), ['dsh'], '桥可用 → 默认链里就有 dsh');
  assert.equal(auto[0].via, 'plugin-bridge');
});

test('resolveBackendChain: 设置页保存的 model 透传到 dsh 写手桥的请求体（不是会话默认模型）', async () => {
  const { fetchFn, calls } = fakeBridgeFetch([{ payload: { ok: true, text: '=== summary\nok' } }]);
  const chain = await resolveBackendChain('dsh', {
    env: bridgeEnv(), fetchFn, model: 'deepseek-official/deepseek-flash', effort: 'high',
  });
  assert.equal(chain.length, 1);
  await chain[0].rewriteSegments({ prompt: 'x', repoRoot: '/r' });
  assert.equal(calls.at(-1).body.model, 'deepseek-official/deepseek-flash');
  assert.equal(calls.at(-1).body.effort, 'high');
  // 空 model 不覆盖环境变量默认（不传空串给后端）。
  const noModel = await resolveBackendChain('dsh', { env: bridgeEnv(), fetchFn, model: '', effort: '' });
  assert.equal(noModel[0].name, 'dsh');
});

test('POST /api/backend/probe: backend=auto 等价 enabled 全档（不再 400）；未知值仍 400', async () => {
  // 服务器端断言放在 backend 测试里：本轮允许改的测试文件只有 test/backend.test.js。
  const { createServer } = await import('../server.js');
  const calls = [];
  const server = createServer('/nonexistent-lore-root', {
    probeFn: async ({ order }) => { calls.push(order); return ['mcode', 'dsh']; },
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const { port } = server.address();
  try {
    const r = await fetch('http://127.0.0.1:' + port + '/api/backend/probe', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ backend: 'auto' }),
    });
    assert.equal(r.status, 200);
    const body = await r.json();
    assert.equal(body.ok, true);
    assert.deepEqual(calls[0], ['mcode', 'dsh']);               // 不是 ['auto']
    assert.deepEqual(body.available, ['mcode', 'dsh']);
    const unknown = await fetch('http://127.0.0.1:' + port + '/api/backend/probe', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ backend: 'ghost' }),
    });
    assert.equal(unknown.status, 400);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

// ---------------------------------------------------------------------------
// 台账 t-78（计划 §7.37 复验残留）：探测分类必须收敛到 bin-missing。
// 复验现场：`POST /api/backend/probe {backend:'dsh'}` 返回 kind='other'，而本机确实没有 dsh。
// 根因不是判据缺失（空输出 / 本地化文案两条判据早就在），而是**字节在进入判据之前就丢了**：
// execFile 的 encoding 缺省是 'utf8'，回调拿到的是已经按 UTF-8 解释过的字符串——OEM（GBK）中文
// 变成一串 U+FFFD，既不像「命令不存在」、也不算空输出（还残留 ASCII 的 "'dsh' "）→ other。
// 下面这条用例用「会看 opts.encoding 的假 exec」复刻真实 execFile 行为：旧实现（没传 encoding
// 'buffer'）拿到的就是那串 U+FFFD → other，因此它能变红。
// ---------------------------------------------------------------------------
// 现场原文形态：ASCII 的 "'dsh' " + GBK 的「不是内部或外部命令」+ CRLF。
// ASCII 前缀是关键——它让旧实现那串「乱码 + 'dsh'」被判成「有可识别输出」，于是落 other；
// 只有 U+FFFD 的字符串反而会被空输出规则接住，那样测不出这个 bug。
const GBK_MISSING_STDERR = Buffer.concat([
  Buffer.from("'dsh' "),
  Buffer.from('b2bbcac7c4dab2bfbbf2cde2b2bfc3fcc1ee', 'hex'),   // GBK「不是内部或外部命令」
  Buffer.from('\r\n'),
]);

test('probeBackends: exec 必须按字节取输出（encoding:"buffer"）——GBK 中文错误不能退化成 U+FFFD → other', async () => {
  // 自检夹具字节（手抄的 hex 先经解码器验一遍，防测试自己写错）
  assert.equal(decodeProcessOutput(GBK_MISSING_STDERR, { platform: 'win32' }), "'dsh' 不是内部或外部命令\r\n");
  const exec = (cmd, args, opts, cb) => {
    const e = new Error('Command failed: ' + cmd + ' --version');
    e.code = 1;
    // 真实 execFile：没指定 encoding 就按 UTF-8 解成字符串（这正是丢字节的那一步）。
    const raw = opts.encoding === 'buffer' ? GBK_MISSING_STDERR : GBK_MISSING_STDERR.toString('utf8');
    cb(e, '', raw);
  };
  const r = await probeBackends({ exec, order: ['dsh'], platform: 'win32', env: {} });
  assert.equal(r.reasons.dsh.kind, 'bin-missing', 'GBK 本地化文案必须归 bin-missing：' + JSON.stringify(r.reasons.dsh));
  assert.match(r.reasons.dsh.message, /dsh/);
  assert.match(r.reasons.dsh.message, /PATH/);
  assert.equal(r.reasons.dsh.message.includes('\uFFFD'), false, '文案不回显乱码');

  // 反向证据（把因果钉死）：同一份输出若**已经被 UTF-8 解码**（旧实现拿到的形态），
  // 只剩「乱码 + ASCII 命令名」→ 判 other。这条会在「谁把 encoding 改回去」时先红。
  const alreadyDecoded = (cmd, args, opts, cb) =>
    cb(Object.assign(new Error('exit 1'), { code: 1 }), '', GBK_MISSING_STDERR.toString('utf8'));
  const old = await probeBackends({ exec: alreadyDecoded, order: ['dsh'], platform: 'win32', env: {} });
  assert.equal(old.reasons.dsh.kind, 'other', '字符串形态（字节已丢）只能归 other —— 这正是复验现场');
});

test('probeBackends: 空输出 + exit≠0 → bin-missing；有输出但无法归因 → other（t-78 验收 ①③）', async () => {
  // ① 空输出 + exit≠0：机器判据，不依赖任何语言的文案
  const empty = (cmd, args, opts, cb) => { const e = new Error('exit 1'); e.code = 1; cb(e, '', ''); };
  const r1 = await probeBackends({ exec: empty, order: ['dsh'], env: {} });
  assert.equal(r1.reasons.dsh.kind, 'bin-missing');
  assert.match(r1.reasons.dsh.message, /PATH/);
  // ③ 有输出但无法归因（读得懂的错误原文）→ other，保留原文，别冒充「没装」
  const unattributable = (cmd, args, opts, cb) => { const e = new Error('exit 3'); e.code = 3; cb(e, '', 'provider not configured: minimax'); };
  const r2 = await probeBackends({ exec: unattributable, order: ['dsh'], env: {} });
  assert.equal(r2.reasons.dsh.kind, 'other');
  assert.match(r2.reasons.dsh.message, /provider not configured: minimax/);
});

