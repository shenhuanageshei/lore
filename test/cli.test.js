// test/cli.test.js —— S4b 统一 CLI（不变量④）与 per-human 边界（不变量⑥）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, existsSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync, execFileSync } from 'node:child_process';
import { init } from '../lib/init.js';
import { readHuman, exportHuman } from '../lib/human.js';
import { readAllRecords } from '../lib/journal.js';
import { readBudgetConfig } from '../lib/syncstate.js';
import { main } from '../lib/cli.js';

const CLI = join(process.cwd(), 'lib', 'cli.js');
const SITE = join(process.cwd(), 'site');

function tmp() { return mkdtempSync(join(tmpdir(), 'lore-cli-')); }
function run(...args) {
  const r = spawnSync(process.execPath, [CLI, ...args], { cwd: process.cwd(), encoding: 'utf8' });
  return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
}
const loreOf = root => join(root, '.lore');
const lines = p => readFileSync(p, 'utf8').split('\n').filter(t => t.trim() !== '');

test('未 init 的目录：四个 verb 均明确报错 exit 1，不静默写散文件', () => {
  const root = tmp();
  try {
    const cases = [
      ['visit', 'lib/a.js', '--root', root],
      ['read', 'lib/a.js', '--at', 'sha1', '--root', root],
      ['blackbox', 'runner', '--level', '懂', '--root', root],
      ['human', 'export', '--root', root],
    ];
    for (const c of cases) {
      const r = run(...c);
      assert.equal(r.status, 1, `exit code for: ${c.join(' ')}`);
      assert.match(r.stderr, /no \.lore at/, c.join(' '));
      assert.match(r.stderr, /\/lore:init/, c.join(' '));
      assert.equal(r.stdout, '', c.join(' '));
    }
    assert.equal(existsSync(loreOf(root)), false);        // 没造目录
    assert.deepEqual(readdirSync(root), []);              // 更没写散文件
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// 计划 §7.41-4（台账 t-81）：lore home 的手动重试可换写手；非法 / 缺值的 --backend 是用法错误，
// 绝不静默回落到 auto（否则用户以为换了写手，实际还是同一个）。
test('lore home --backend：非法值 / 缺值 → 用法错误 + exit 1，且不启动生成', async () => {
  const root = tmp();
  try {
    mkdirSync(loreOf(root), { recursive: true });
    const bad = [];
    assert.equal(await main(['home', '.lore', '--backend', 'claude'], { cwd: root, out: s => bad.push(s), err: s => bad.push(s) }), 1);
    assert.match(bad.join('\n'), /home --backend must be mcode\|dsh/);
    assert.equal(existsSync(join(loreOf(root), 'wiki', '.home.json')), false, '参数错误时不得启动生成');

    const missing = [];
    assert.equal(await main(['home', '.lore', '--backend'], { cwd: root, out: s => missing.push(s), err: s => missing.push(s) }), 1);
    assert.match(missing.join('\n'), /home --backend requires <mcode\|dsh>/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('visit/read/blackbox：写入 .lore/human/*.jsonl；重复调用幂等（短窗去重）', () => {
  const root = tmp();
  try {
    mkdirSync(loreOf(root), { recursive: true });

    const v1 = run('visit', 'lib/runner.js', '--root', root);
    assert.equal(v1.status, 0);
    assert.match(v1.stdout, /✓ visit lib\/runner\.js/);
    const v2 = run('visit', 'lib/runner.js', '--root', root);
    assert.equal(v2.status, 0);
    assert.match(v2.stdout, /\(deduped\)/);
    assert.equal(readHuman(loreOf(root), 'visits').length, 1);

    const r1 = run('read', 'lib/fold.js', '--at', 'abc1234', '--root', root);
    assert.equal(r1.status, 0);
    assert.match(r1.stdout, /✓ read lib\/fold\.js @ abc1234/);
    assert.match(run('read', 'lib/fold.js', '--at', 'abc1234', '--root', root).stdout, /\(deduped\)/);
    assert.equal(readHuman(loreOf(root), 'read').length, 1);
    // 换版本戳 = 新记录（确认绑版本，不变量⑧）
    assert.equal(run('read', 'lib/fold.js', '--at', 'def5678', '--root', root).status, 0);
    assert.equal(readHuman(loreOf(root), 'read').length, 2);

    const b1 = run('blackbox', 'runner', '--level', '半懂', '--root', root);
    assert.equal(b1.status, 0);
    assert.match(b1.stdout, /✓ blackbox runner = 半懂/);
    assert.match(run('blackbox', 'runner', '--level', '半懂', '--root', root).stdout, /\(deduped\)/);
    assert.equal(readHuman(loreOf(root), 'blackbox').length, 1);

    // 落盘位置与记录形状（存储层形状的唯一真源在 lib/human.js）
    const rec = JSON.parse(lines(join(loreOf(root), 'human', 'visits.jsonl'))[0]);
    assert.equal(rec.kind, 'visit');
    assert.equal(rec.page, 'lib/runner.js');
    assert.ok(rec.ts);
    assert.deepEqual(readHuman(loreOf(root), 'read')[0], { ts: readHuman(loreOf(root), 'read')[0].ts, kind: 'read', page: 'lib/fold.js', at: 'abc1234' });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('human export：stdout 为含 schemaVersion 的可移植 JSON；--out 落盘且重复导出不改库', () => {
  const root = tmp();
  try {
    mkdirSync(loreOf(root), { recursive: true });
    run('visit', 'a', '--root', root);
    run('blackbox', 'm', '--level', '黑盒', '--root', root);

    const r = run('human', 'export', '--root', root);
    assert.equal(r.status, 0);
    const doc = JSON.parse(r.stdout);
    assert.equal(doc.schemaVersion, 1);
    assert.equal(doc.generator, 'lore');
    assert.deepEqual(doc.counts, { visits: 1, read: 0, blackbox: 1, checks: 0 });
    assert.deepEqual(doc.records.map(x => x.kind), ['visit', 'blackbox']);

    const outFile = join(root, 'out', 'nested', 'human.json');   // 父目录不存在 → CLI 自建
    const r2 = run('human', 'export', '--out', outFile, '--root', root);
    assert.equal(r2.status, 0);
    assert.match(r2.stdout, /✓ exported 2 records → /);
    const doc2 = JSON.parse(readFileSync(outFile, 'utf8'));
    assert.equal(doc2.schemaVersion, 1);
    assert.deepEqual(doc2.records, doc.records);

    assert.deepEqual(exportHuman(loreOf(root)).counts, doc.counts);        // 导出是只读
    assert.equal(lines(join(loreOf(root), 'human', 'visits.jsonl')).length, 1);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('budget：设上限（含维度）/ 清空 / 非法取值；未 init 目录明确报错（审计 D4 的 CLI 出口）', () => {
  const root = tmp();
  try {
    // 未 init → 明确报错，不凭空造 .lore/.state
    const noInit = run('budget', '5', '--root', root);
    assert.equal(noInit.status, 1);
    assert.match(noInit.stderr, /no \.lore at/);
    assert.equal(existsSync(loreOf(root)), false);

    mkdirSync(loreOf(root), { recursive: true });
    const state = join(loreOf(root), '.state');

    const r1 = run('budget', '3', '--dimension', 'calls', '--root', root);
    assert.equal(r1.status, 0);
    assert.match(r1.stdout, /✓ budget 3 \(dimension calls\)/);
    assert.deepEqual(readBudgetConfig(state), { budget: 3, dimension: 'calls' });

    // 缺省维度 = calls（审计 D3：后端不回报 token 用量，token 维度算不出超支）
    assert.equal(run('budget', '2', '--root', root).status, 0);
    assert.deepEqual(readBudgetConfig(state), { budget: 2, dimension: 'calls' });

    assert.equal(run('budget', '2000', '--dimension', 'ms', '--root', root).status, 0);
    assert.deepEqual(readBudgetConfig(state), { budget: 2000, dimension: 'ms' });

    // 清空 = 不阻断
    const r4 = run('budget', '--clear', '--root', root);
    assert.equal(r4.status, 0);
    assert.match(r4.stdout, /budget cleared/);
    assert.deepEqual(readBudgetConfig(state), { budget: null, dimension: 'calls' });
    assert.equal(readFileSync(join(state, 'budget.json'), 'utf8'), '{}\n');

    // 用法错误：消息 + 用法块
    const usage = run('budget', '--root', root);
    assert.equal(usage.status, 1);
    assert.match(usage.stderr, /budget requires <n> or --clear/);
    assert.match(usage.stderr, /usage: node lib\/cli\.js/);
    // --dimension 给了却没值 → 用法错误（直调 main，避免测试壳把它吞成 --root 的值）
    const sink = [];
    assert.equal(main(['budget', '5', '--dimension'], { cwd: root, out: s => sink.push(s), err: s => sink.push(s) }), 1);
    assert.match(sink.join('\n'), /--dimension requires/);

    // 取值非法：校验规则住在 lib/syncstate.js，CLI 不复制一份
    for (const bad of [['budget', '0'], ['budget', '-1'], ['budget', 'lots']]) {
      const r = run(...bad, '--root', root);
      assert.equal(r.status, 1, bad.join(' '));
      assert.match(r.stderr, /invalid budget/, bad.join(' '));
    }
    const badDim = run('budget', '5', '--dimension', 'minutes', '--root', root);
    assert.equal(badDim.status, 1);
    assert.match(badDim.stderr, /invalid budget dimension/);
    assert.deepEqual(readBudgetConfig(state), { budget: null, dimension: 'calls' });   // 非法没落盘
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('human clear：缺 --yes 只报将删条数不删；--yes 才删；按 kind/all；清后可继续追加（不变量⑥）', () => {
  const root = tmp();
  try {
    mkdirSync(loreOf(root), { recursive: true });
    run('visit', 'a', '--root', root);
    run('visit', 'b', '--root', root);
    run('read', 'p', '--at', 'sha1', '--root', root);
    const visitsFile = join(loreOf(root), 'human', 'visits.jsonl');

    // 缺 --yes → 报将删条数、不删、exit 1（不是静默 0）
    const dry = run('human', 'clear', '--kind', 'visits', '--root', root);
    assert.equal(dry.status, 1);
    assert.match(dry.stderr, /will delete 2 record\(s\) from visits/);
    assert.match(dry.stderr, /--yes/);
    assert.equal(readHuman(loreOf(root), 'visits').length, 2);            // 一条没删

    // --yes → 真删（只清该类）
    const done = run('human', 'clear', '--kind', 'visits', '--yes', '--root', root);
    assert.equal(done.status, 0);
    assert.match(done.stdout, /✓ cleared 2 record\(s\) \(visits\)/);
    assert.equal(readHuman(loreOf(root), 'visits').length, 0);
    assert.equal(existsSync(visitsFile), false);
    assert.equal(readHuman(loreOf(root), 'read').length, 1);              // 别的类不受影响

    // 清除后可继续追加（同一页不再被短窗去重挡住）
    const again = run('visit', 'a', '--root', root);
    assert.equal(again.status, 0);
    assert.match(again.stdout, /✓ visit a$/m);
    assert.equal(readHuman(loreOf(root), 'visits').length, 1);

    // --kind all → 清全部
    const all = run('human', 'clear', '--kind', 'all', '--yes', '--root', root);
    assert.equal(all.status, 0);
    assert.match(all.stdout, /✓ cleared 2 record\(s\) \(all\)/);        // 1 visit + 1 read
    assert.deepEqual(exportHuman(loreOf(root)).counts, { visits: 0, read: 0, blackbox: 0, checks: 0 });

    // 用法/取值错误
    for (const [args, re] of [[['human', 'clear'], /human clear requires --kind/],
                              [['human', 'clear', '--kind', 'nope', '--yes'], /kind must be one of/]]) {
      const r = run(...args, '--root', root);
      assert.equal(r.status, 1, args.join(' '));
      assert.match(r.stderr, re, args.join(' '));
    }
    // --kind 给了却没值 → 用法错误（直调 main，避免测试壳把 --root 吞成 --kind 的值）
    const sink = [];
    assert.equal(main(['human', 'clear', '--kind'], { cwd: root, out: s => sink.push(s), err: s => sink.push(s) }), 1);
    assert.match(sink.join('\n'), /--kind requires/);
    assert.match(sink.join('\n'), /usage: node lib\/cli\.js/);
    assert.equal(run('human', 'clear', '--kind', 'visits', '--root', root).status, 1);   // 仍未删（上面已清空）
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('未知 verb / 缺参数 / 非法取值：打印用法并 exit 1', () => {
  const root = tmp();
  try {
    mkdirSync(loreOf(root), { recursive: true });
    // 用法错误：消息 + 用法块（未知 verb / 缺参数 / 未知子命令）
    const usageErrors = [
      [[], /usage: node lib\/cli\.js/],
      [['bogus'], /unknown verb: bogus/],
      [['visit'], /visit requires <page>/],
      [['read', 'p'], /read requires --at/],
      [['blackbox', 'm'], /blackbox requires --level/],
      [['confirm'], /confirm requires <atom-id> or --list/],
      [['human'], /unknown subcommand: human/],
      [['human', 'bogus'], /unknown subcommand: human bogus/],
    ];
    for (const [args, re] of usageErrors) {
      const r = run(...args, '--root', root);
      assert.equal(r.status, 1, args.join(' '));
      assert.match(r.stderr, re, args.join(' '));
      assert.match(r.stderr, /usage: node lib\/cli\.js/, args.join(' '));
    }
    // 取值非法：校验规则住在 lib/human.js，CLI 不复制一份——明确消息 + exit 1（不打印用法块）
    const r = run('blackbox', 'm', '--level', '大概', '--root', root);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /--level must be one of 懂\|半懂\|黑盒/);

    // --out 给了却没值 → 报错，不静默改道 stdout（用 main() 直调，避免测试壳自动补 --root）
    const sink = [];
    const code = main(['human', 'export', '--out'], { cwd: process.cwd(), out: s => sink.push(s), err: s => sink.push(s) });
    assert.equal(code, 1);
    assert.match(sink.join('\n'), /--out requires <file>/);
    assert.equal(existsSync(join(loreOf(root), 'human')), false);          // 参数错误不落任何记录
  } finally { rmSync(root, { recursive: true, force: true }); }
});


test('旗标吞旗标：非布尔旗标的下一个 token 是旗标 → 明确报错 exit 1（不静默吞成值）', () => {
  const root = tmp();
  try {
    mkdirSync(loreOf(root), { recursive: true });
    const cases = [
      [['doctor', '--capture-rate-min', '--json'], /flag --capture-rate-min requires a value/],
      [['doctor', '--gap-days-max', '--json'], /flag --gap-days-max requires a value/],
      [['visit', 'p', '--root', '--json'], /flag --root requires a value/],
      [['budget', '5', '--dimension', '--clear'], /flag --dimension requires a value/],
      [['human', 'export', '--out', '--root', 'x'], /flag --out requires a value/],
    ];
    for (const [args, re] of cases) {
      const r = run(...args);
      assert.equal(r.status, 1, args.join(' '));
      assert.match(r.stderr, re, args.join(' '));
      assert.match(r.stderr, /usage: node lib\/cli\.js/, args.join(' '));
      assert.equal(r.stdout, '', args.join(' '));           // 解析失败 → 一个 verb 都不跑
    }
    // 值确实被消费时照常工作：--capture-rate-min 5 进的是阈值，不是 '--json'
    const ok = run('doctor', '--json', '--capture-rate-min', '5', '--root', root);
    const report = JSON.parse(ok.stdout);
    assert.equal(report.gate.ok, false);                    // 空仓库 → 捕获率 unknown → 闸门红
    assert.match(report.gate.reason, /unknown < 5%/);       // 阈值真的读成了 5
    // 直调 main() 同语义（不依赖测试壳）
    const sink = [];
    assert.equal(main(['doctor', '--capture-rate-min', '--json'], { cwd: process.cwd(), out: s => sink.push(s), err: s => sink.push(s) }), 1);
    assert.match(sink.join('\n'), /flag --capture-rate-min requires a value/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('--root 给了却没值 → 用法 + exit 1（不静默回落 cwd）', () => {
  const r = run('doctor', '--json', '--root');
  assert.equal(r.status, 1);
  assert.match(r.stderr, /--root requires <repo>/);
  assert.match(r.stderr, /usage: node lib\/cli\.js/);
  assert.equal(r.stdout, '');
  // 检查在 verb 分发之前 → 每个 verb 一致
  for (const c of [['visit', 'p', '--root'], ['human', 'export', '--root'], ['bogus', '--root']]) {
    const x = run(...c);
    assert.equal(x.status, 1, c.join(' '));
    assert.match(x.stderr, /--root requires <repo>/, c.join(' '));
  }
  // 直调 main() 也一致（不依赖测试壳）
  const sink = [];
  assert.equal(main(['doctor', '--root'], { cwd: process.cwd(), out: s => sink.push(s), err: s => sink.push(s) }), 1);
  assert.match(sink.join('\n'), /--root requires <repo>/);
});

test('package.json bin: lore → ./lib/cli.js（可执行入口；指向的就是统一 CLI）', () => {
  const pkg = JSON.parse(readFileSync(join(process.cwd(), 'package.json'), 'utf8'));
  assert.deepEqual(pkg.bin, { lore: './lib/cli.js' });
  assert.equal(existsSync(CLI), true);
  // 可执行 = 有 node shebang：POSIX 上 npm 的 bin shim 靠它选解释器（无 shebang 会被当 shell 脚本执行）
  assert.match(readFileSync(CLI, 'utf8').split('\n')[0], /^#!\/usr\/bin\/env node$/);
  const r = spawnSync(process.execPath, [CLI], { cwd: process.cwd(), encoding: 'utf8' });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /usage: node lib\/cli\.js/);
});

test('新 init 的仓库：.lore/human/ 自动进 .gitignore，visit 数据落盘且真被 git 忽略', () => {
  const root = tmp();
  const home = tmp();                                                       // 机器层宿主资产隔离进 tmp
  try {
    execFileSync('git', ['init', '-q'], { cwd: root });
    execFileSync('git', ['config', 'user.email', 't@t'], { cwd: root });
    execFileSync('git', ['config', 'user.name', 't'], { cwd: root });
    init({ repoRoot: root, srcSiteDir: SITE, home });

    assert.match(readFileSync(join(root, '.gitignore'), 'utf8'), /^\.lore\/human\/$/m);

    const r = run('visit', 'lib/a.js', '--root', root);
    assert.equal(r.status, 0);
    assert.equal(existsSync(join(loreOf(root), 'human', 'visits.jsonl')), true);
    assert.equal(spawnSync('git', ['check-ignore', '-q', '.lore/human/visits.jsonl'], { cwd: root }).status, 0);

    const doc = JSON.parse(run('human', 'export', '--root', root).stdout);
    assert.equal(doc.counts.visits, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
  }
});


// ---------- S3：lore confirm（CLI 接线；形状/幂等/派生全在 lib/confirm.js） ----------
function ndjsonFiles(dir) {
  const out = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...ndjsonFiles(p));
    else if (e.name.endsWith('.ndjson')) out.push(p);
  }
  return out;
}
// 夹具：一个已 init 的 repo + 一条 note 草稿决策原子，返回 { root, id }
function notedDecision() {
  const root = tmp();
  mkdirSync(loreOf(root), { recursive: true });
  const r = run('note', '--title', '选 X 弃 Y', '--why', '因为 Z', '--draft', '--root', root);
  assert.equal(r.status, 0);
  const id = r.stdout.match(/note (\S+)/)[1];
  return { root, id };
}

test('confirm：追加 kind:confirmation（原原子字节不变）、幂等、dispute 派生 disputed、--list 列队列', () => {
  const { root, id } = notedDecision();
  try {
    const j = join(loreOf(root), 'journal');
    const shard = ndjsonFiles(j)[0];
    const before = readFileSync(shard, 'utf8');

    const r1 = run('confirm', id, '--why', '读过实现，判断成立', '--root', root);
    assert.equal(r1.status, 0);
    assert.match(r1.stdout, new RegExp('✓ confirm ' + id + ' → confirmed · confirmation:'));

    // append-only：旧字节是新内容的字节前缀，原原子逐字节不变
    const after = readFileSync(shard, 'utf8');
    assert.ok(after.startsWith(before), '旧内容必须是新内容的字节前缀（append-only）');
    const recs = readAllRecords(j);
    assert.equal(recs.length, 2);
    assert.equal(recs[1].kind, 'confirmation');
    assert.equal(recs[1].atom, id);
    assert.equal(recs[1].verdict, 'confirm');
    assert.equal(recs[1].confirmed_by, 'unattributed');   // D1：不带 --by 不冒充 owner（不变量⑦）
    assert.deepEqual(recs[1].provenance, { via: 'cli', by: 'unattributed' });
    assert.ok(recs[1].confirmed_at);
    assert.equal(recs[1].why, '读过实现，判断成立');
    assert.equal(recs[0].status, 'draft');                // 内联 status 未被改写

    // 重复确认幂等：同 (verdict, why) 不写第二行
    const r2 = run('confirm', id, '--why', '读过实现，判断成立', '--root', root);
    assert.equal(r2.status, 0);
    assert.match(r2.stdout, /\(deduped\)/);
    assert.equal(readAllRecords(j).length, 2);

    // --list：已确认 / 待确认 / 已否决（口径与 doctor 的 confirm 行同源）
    const list = run('confirm', '--list', '--root', root);
    assert.equal(list.status, 0);
    assert.match(list.stdout, /决策 已确认 1 · 待确认 0 · 已否决 0（决策 1 · confirmation 记录 1）/);
    assert.match(list.stdout, /已确认 \(1\)/);
    assert.ok(list.stdout.includes(id));

    // --verdict dispute → 派生状态 disputed（追加记录，仍不改原行）
    const d = run('confirm', id, '--verdict', 'dispute', '--why', '锚点已漂移', '--root', root);
    assert.equal(d.status, 0);
    assert.match(d.stdout, /→ disputed/);
    const afterDispute = run('confirm', '--list', '--root', root);
    assert.match(afterDispute.stdout, /决策 已确认 0 · 待确认 0 · 已否决 1（决策 1 · confirmation 记录 2）/);
    assert.match(afterDispute.stdout, /已否决 \(1\)/);
    assert.equal(readAllRecords(j)[0].status, 'draft');
    // doctor 与 --list 同源：确认后体检报「已确认 / 待确认」
    const doc = JSON.parse(run('doctor', '--json', '--root', root).stdout);
    assert.deepEqual(doc.capture.confirmation,
      { records: 2, unattributed: 2, decisions: 1, confirmed: 0, disputed: 1, pending: 0 });
    assert.match(run('doctor', '--root', root).stdout, /confirm\s+已确认 0 · 待确认 0 · 已否决 1 · 未署名 2/);

    // D1：只有显式署名（--by owner）才写 owner；provenance.via 恒为 cli（来源诚实，不变量⑦）
    const byOwner = run('confirm', id, '--by', 'owner', '--why', 'owner 本人确认', '--root', root);
    assert.equal(byOwner.status, 0);
    assert.match(byOwner.stdout, /· by owner/);
    const lastRec = readAllRecords(j).at(-1);
    assert.equal(lastRec.confirmed_by, 'owner');
    assert.deepEqual(lastRec.provenance, { via: 'cli', by: 'owner' });
    // 未署名计数随记录走：前两条（confirm + dispute）都没署名，最后一条署了 owner
    const signedDoc = JSON.parse(run('doctor', '--json', '--root', root).stdout);
    assert.deepEqual(signedDoc.capture.confirmation,
      { records: 3, unattributed: 2, decisions: 1, confirmed: 1, disputed: 0, pending: 0 });
    assert.match(run('evidence', '--root', root).stdout, /未署名确认 2/);
    // evidence --json 与 doctor 同口径（都走 lib/confirm.js 的 isUnattributedConfirmation）
    const ev = JSON.parse(run('evidence', '--json', '--root', root).stdout);
    assert.equal(ev.counts.unattributedConfirmations, signedDoc.capture.confirmation.unattributed);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('confirm 错误路径：未知 atom id / 非法 verdict / 缺 atom-id / 未 init → exit 1，一个字节都不落', () => {
  const { root, id } = notedDecision();
  const other = tmp();
  try {
    const j = join(loreOf(root), 'journal');
    const before = readAllRecords(j);

    // 未知 atom id → 明确报错（不写一条指向空气的确认）
    const unknown = run('confirm', 'decision:does-not-exist', '--root', root);
    assert.equal(unknown.status, 1);
    assert.match(unknown.stderr, /unknown atom id: decision:does-not-exist/);
    assert.equal(unknown.stdout, '');
    assert.deepEqual(readAllRecords(j), before);

    // 非法 verdict → 校验规则住在 lib/confirm.js，CLI 不复制一份（明确消息 + exit 1，不打印用法块）
    const bad = run('confirm', id, '--verdict', 'maybe', '--root', root);
    assert.equal(bad.status, 1);
    assert.match(bad.stderr, /verdict must be one of confirm\|dispute/);
    assert.deepEqual(readAllRecords(j), before);

    // 缺 atom-id（也没给 --list）→ 用法错误 + 用法块
    const missing = run('confirm', '--root', root);
    assert.equal(missing.status, 1);
    assert.match(missing.stderr, /confirm requires <atom-id> or --list/);
    assert.match(missing.stderr, /usage: node lib\/cli\.js/);

    // --verdict 给了却没值 → 用法错误（直调 main，避免测试壳把 --root 吞成 --verdict 的值）
    const sink = [];
    assert.equal(main(['confirm', id, '--verdict'], { cwd: root, out: s => sink.push(s), err: s => sink.push(s) }), 1);
    assert.match(sink.join('\n'), /--verdict requires/);

    // --by 给了却没值 → 用法错误（不静默回落 unattributed：用户明确署名时丢掉署名也是失真）
    const bySink = [];
    assert.equal(main(['confirm', id, '--by'], { cwd: root, out: s => bySink.push(s), err: s => bySink.push(s) }), 1);
    assert.match(bySink.join('\n'), /--by requires <who>/);
    assert.deepEqual(readAllRecords(j), before);

    // 未 init → 明确报错，不凭空造 .lore
    const noInit = run('confirm', 'decision:x', '--root', other);
    assert.equal(noInit.status, 1);
    assert.match(noInit.stderr, /no \.lore at/);
    assert.equal(existsSync(loreOf(other)), false);
    assert.deepEqual(readAllRecords(j), before);
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(other, { recursive: true, force: true });
  }
});

// ---------- ① 期遗留 B③：CLI 写入口的校验拒绝 = 可读错误（exit 1 + 一行消息，不是栈） ----------
test('cli.js 遇 AtomRejected → 可读消息 + exit 1（不打印栈、一个字节不落）', () => {
  const root = tmp();
  try {
    mkdirSync(loreOf(root), { recursive: true });
    // 全空白 title 过得了 cmdNote 的存在性检查（'   ' 是真值），过不了 schema 的 isNonEmptyStr
    // （kind decision 必须有非空标题）→ appendNote 抛 AtomRejected 冒泡到 main 的域错误出口。
    const r = run('note', '--title', '   ', '--why', 'w', '--root', root);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /^lore: refusing to write invalid atom "note:[^"]+": title: missing-title/m);
    assert.equal(r.stdout, '');
    assert.doesNotMatch(r.stderr, /\n\s+at /);                     // 不打印栈（同一条消息埋深一层）
    assert.equal(existsSync(join(loreOf(root), 'journal')), false);   // 拒绝路径不产生半行
    // 直调 main() 同语义（不依赖测试壳）
    const sink = [];
    assert.equal(main(['note', '--title', '  ', '--root', root], { cwd: process.cwd(), out: s => sink.push(s), err: s => sink.push(s) }), 1);
    assert.match(sink.join('\n'), /lore: refusing to write invalid atom/);
    assert.equal(existsSync(join(loreOf(root), 'journal')), false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('旧入口回归：node lib/note.js 位置参数语义不变（cli.js 只新增，不接管旧入口）', () => {
  const root = tmp();
  try {
    const out = execFileSync(process.execPath, ['lib/note.js', root, '--title', 't', '--why', 'w'], { cwd: process.cwd() }).toString();
    assert.match(out, /noted decision atom note:/);
    assert.equal(existsSync(join(loreOf(root), 'journal')), true);
    assert.equal(existsSync(join(loreOf(root), 'human')), false);           // 旧入口不写 per-human
  } finally { rmSync(root, { recursive: true, force: true }); }
});


// ---------- P1：map verb（实现全在 lib/map.js，CLI 只做 --root 映射与转发） ----------
test('map verb：转发 lib/map.js，生成 .lore/map.json；缺 .lore/config.yml 明确报错', () => {
  const root = tmp();
  const bare = tmp();
  try {
    mkdirSync(loreOf(root), { recursive: true });
    writeFileSync(join(loreOf(root), 'config.yml'), 'axes:\n  component:\n    code_roots: [lib]\n');
    mkdirSync(join(root, 'lib'), { recursive: true });
    writeFileSync(join(root, 'lib', 'a.js'), "import { b } from './b.js';\nexport function a() { return b(); }\n");
    writeFileSync(join(root, 'lib', 'b.js'), 'export function b() { return 1; }\n');

    const r = run('map', '--root', root);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /✓ map 2 modules/);
    assert.match(r.stdout, /→ .*map\.json/);
    const map = JSON.parse(readFileSync(join(loreOf(root), 'map.json'), 'utf8'));
    assert.equal(map.version, 5);
    assert.deepEqual(map.modules.map(m => m.id), ['lib/a.js', 'lib/b.js']);
    assert.ok(map.modules.every(m => Number.isInteger(m.loc) && m.loc > 0), 'v3 地图每个模块都带正整数 loc');
    assert.equal(map.edges.length, 1);
    assert.equal(existsSync(join(loreOf(root), 'cache', 'extract.json')), true);

    // 未 init（无 .lore/config.yml）→ 明确报错 exit 1，不写散文件
    const noInit = run('map', '--root', bare);
    assert.equal(noInit.status, 1);
    assert.match(noInit.stderr, /no config\.yml at/);
    assert.equal(existsSync(loreOf(bare)), false);

    // 直调 main() 同语义（不依赖测试壳）
    const sink = [];
    assert.equal(main(['map', '--root', bare], { cwd: process.cwd(), out: s => sink.push(s), err: s => sink.push(s) }), 1);
    assert.match(sink.join('\n'), /no config\.yml at/);
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(bare, { recursive: true, force: true });
  }
});

// ---------- t-30：symbol / refs（定义 + 全部导入方 · 精确匹配 · 类型过滤 · 翻页截断报数） ----------
test('symbol / refs：定义 + 全部导入方（别名）+ 精确匹配 + 类型过滤 + 翻页截断报数', () => {
  const root = tmp();
  const bare = tmp();
  try {
    mkdirSync(loreOf(root), { recursive: true });
    writeFileSync(join(loreOf(root), 'config.yml'), 'axes:\n  component:\n    code_roots: [lib]\n');
    mkdirSync(join(root, 'lib'), { recursive: true });
    writeFileSync(join(root, 'lib', 'advisor.js'),
      'export function startAdvisor() { return 1; }\nexport function helper() { return 2; }\n');
    writeFileSync(join(root, 'lib', 'mcp.js'), [
      "import { startAdvisor as sa } from './advisor.js';",
      "import * as util from './advisor.js';",
      'export function boot() { sa(); util.helper(); }',
    ].join('\n') + '\n');
    writeFileSync(join(root, 'lib', 'other.js'),
      "import { startAdvisor as s2 } from './advisor.js';\nexport function later() { return s2(); }\n");

    const mapped = run('map', '--root', root);
    assert.equal(mapped.status, 0, mapped.stderr);
    const map = JSON.parse(readFileSync(join(loreOf(root), 'map.json'), 'utf8'));
    assert.equal(map.version, 5);

    // 定义 + 全部导入方（含别名）都列出
    const sym = run('symbol', 'startAdvisor', '--root', root);
    assert.equal(sym.status, 0, sym.stderr);
    assert.match(sym.stdout, /定义 1 处/);
    assert.match(sym.stdout, /· lib\/advisor\.js/);
    assert.match(sym.stdout, /· lib\/mcp\.js · 本地名 sa（named）/);
    assert.match(sym.stdout, /· lib\/other\.js · 本地名 s2（named）/);
    assert.match(sym.stdout, /call 2 处/);

    // 近似名不命中，只给「只是相似，不是命中」的候选
    const miss = run('symbol', 'startAdvisors', '--root', root);
    assert.equal(miss.status, 1);
    assert.match(miss.stdout, /没有这个符号：startAdvisors/);
    assert.match(miss.stdout, /只是相似，不是命中：startAdvisor/);

    // --type 过滤：import 只给导入关系，call 只给调用关系
    const importsOnly = run('refs', 'startAdvisor', '--type', 'import', '--root', root);
    assert.equal(importsOnly.status, 0, importsOnly.stderr);
    assert.match(importsOnly.stdout, /import \(2\)/);
    assert.doesNotMatch(importsOnly.stdout, /call \(/);

    const callsOnly = run('refs', 'startAdvisor', '--type', 'call', '--root', root);
    assert.equal(callsOnly.status, 0, callsOnly.stderr);
    assert.match(callsOnly.stdout, /call \(2\)/);
    assert.doesNotMatch(callsOnly.stdout, /import \(/);

    const all = run('refs', 'startAdvisor', '--root', root);
    assert.match(all.stdout, /import \(2\)/);
    assert.match(all.stdout, /call \(2\)/);

    // 命名空间导入展开：helper 的导入关系 + method 调用
    const helper = run('refs', 'helper', '--root', root);
    assert.match(helper.stdout, /本地名 util\.helper（namespace）/);
    assert.match(helper.stdout, /util\.helper（method）/);

    // 别名精确命中：sa 是 startAdvisor 的别名（不走近似候选）
    const alias = run('symbol', 'sa', '--root', root);
    assert.equal(alias.status, 0, alias.stderr);
    assert.match(alias.stdout, /sa 是 startAdvisor 的别名（定义 lib\/advisor\.js）/);
    assert.match(alias.stdout, /· lib\/mcp\.js · 本地名 sa（named）/);
    assert.doesNotMatch(alias.stdout, /只是相似，不是命中/);

    // symbol --json：机器可读（不再被静默忽略）
    const symbolJson = JSON.parse(run('symbol', 'sa', '--json', '--root', root).stdout);
    assert.equal(symbolJson.found, true);
    assert.deepEqual(symbolJson.alias, { from: 'sa', to: 'startAdvisor' });
    assert.deepEqual(symbolJson.definitions, [{ file: 'lib/advisor.js' }]);
    assert.equal(symbolJson.importTotal, 2);
    assert.equal(symbolJson.callTotal, 2);

    // symbol 不支持的旗标 → 用法错误（不静默忽略）
    for (const flag of [['--type', 'call'], ['--offset', '1'], ['--limit', '1']]) {
      const bad = run('symbol', 'startAdvisor', ...flag, '--root', root);
      assert.equal(bad.status, 1, flag.join(' '));
      assert.match(bad.stderr, new RegExp('symbol does not accept ' + flag[0]));
    }

    // 翻页 + 截断必报总数
    const paged = run('refs', 'startAdvisor', '--limit', '2', '--root', root);
    assert.equal(paged.status, 0, paged.stderr);
    assert.match(paged.stdout, /共 4 条，已返回 2 条（offset 0），用 --offset 翻页/);
    const page2 = run('refs', 'startAdvisor', '--offset', '2', '--limit', '2', '--root', root);
    assert.equal(page2.status, 0, page2.stderr);
    assert.match(page2.stdout, /共 4 条，已返回 2 条（offset 2）/);
    assert.doesNotMatch(page2.stdout, /用 --offset 翻页/);
    const beyond = run('refs', 'startAdvisor', '--offset', '9', '--root', root);
    assert.equal(beyond.status, 0, beyond.stderr);
    assert.match(beyond.stdout, /offset 已越界（总数 4）/);

    const json = JSON.parse(run('refs', 'startAdvisor', '--type', 'call', '--json', '--root', root).stdout);
    assert.equal(json.name, 'startAdvisor');
    assert.equal(json.found, true);
    assert.equal(json.importTotal, 2);
    assert.equal(json.callTotal, 2);
    assert.equal(json.total, 2);
    assert.equal(json.returned, 2);

    const badType = run('refs', 'startAdvisor', '--type', 'nope', '--root', root);
    assert.equal(badType.status, 1);
    assert.match(badType.stderr, /--type requires import\|call\|all/);

    const noMap = run('symbol', 'startAdvisor', '--root', bare);
    assert.equal(noMap.status, 1);
    assert.match(noMap.stderr, /map\.json missing/);
    assert.equal(existsSync(loreOf(bare)), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(bare, { recursive: true, force: true });
  }
});

// ---------- t-28：impact / context / overview（影响面 / 上下文包 / 全仓骨架） ----------
test('impact / context / overview：多跳影响 / 缺页明说 / 相似候选 / 不支持旗标 / 截断报数', () => {
  const root = tmp();
  const bare = tmp();
  try {
    mkdirSync(loreOf(root), { recursive: true });
    writeFileSync(join(loreOf(root), 'config.yml'), 'axes:\n  component:\n    code_roots: [lib]\n');
    mkdirSync(join(root, 'lib'), { recursive: true });
    // 链：atom ← journal ← hook ← runner（反向边 = 谁依赖我）
    writeFileSync(join(root, 'lib', 'atom.js'), "import { util } from './util.js';\nexport function makeAtom() { return util(); }\n");
    writeFileSync(join(root, 'lib', 'journal.js'), "import { makeAtom } from './atom.js';\nexport const append = () => makeAtom();\n");
    writeFileSync(join(root, 'lib', 'hook.js'), "import { util } from './util.js';\nimport { append } from './journal.js';\nexport const capture = () => append() + util();\n");
    writeFileSync(join(root, 'lib', 'runner.js'), "import { util } from './util.js';\nimport { capture } from './hook.js';\nexport const run = () => capture() + util();\n");
    // 枢纽：util 被 atom / journal / runner 依赖（扇入 3）
    writeFileSync(join(root, 'lib', 'util.js'), 'export function util() { return 1; }\n');
    // 3 模块环：loop-a → loop-b → loop-c → loop-a（import 方向）
    writeFileSync(join(root, 'lib', 'loop-a.js'), "import { b } from './loop-b.js';\nexport const a = () => b();\n");
    writeFileSync(join(root, 'lib', 'loop-b.js'), "import { c } from './loop-c.js';\nexport const b = () => c();\n");
    writeFileSync(join(root, 'lib', 'loop-c.js'), "import { a } from './loop-a.js';\nexport const c = () => a();\n");
    // 模块级互相依赖（2 环）：pair-a ↔ pair-b
    writeFileSync(join(root, 'lib', 'pair-a.js'), "import { b } from './pair-b.js';\nexport const a = () => b();\n");
    writeFileSync(join(root, 'lib', 'pair-b.js'), "import { a } from './pair-a.js';\nexport const b = () => a();\n");
    // journal 有页面，atom 没有（页面路径 = component/<slug>.md，slug 规则来自 assemble.pageRelFor）
    mkdirSync(join(loreOf(root), 'wiki', 'component'), { recursive: true });
    writeFileSync(join(loreOf(root), 'wiki', 'component', 'lib__journal.js.md'), '---\ntitle: journal\n---\n');

    const mapped = run('map', '--root', root);
    assert.equal(mapped.status, 0, mapped.stderr);

    // impact：A→B→C 时 2 跳含 C（真仓同形：atom → journal(1) → hook(2)）
    const impact = run('impact', 'lib/atom.js', '--depth', '2', '--root', root);
    assert.equal(impact.status, 0, impact.stderr);
    assert.match(impact.stdout, /lib\/journal\.js（1 跳）/);
    assert.match(impact.stdout, /lib\/hook\.js（2 跳）/);
    assert.doesNotMatch(impact.stdout, /lib\/runner\.js（/, 'depth=2 不展开第 3 跳');
    assert.match(impact.stdout, /共 2 个受影响模块（depth ≤ 2）/);

    const impactJson = JSON.parse(run('impact', 'lib/atom.js', '--depth', '2', '--json', '--root', root).stdout);
    assert.equal(impactJson.found, true);
    assert.deepEqual(impactJson.hits, [{ module: 'lib/journal.js', hop: 1 }, { module: 'lib/hook.js', hop: 2 }]);
    assert.equal(impactJson.total, 2);
    assert.equal(impactJson.returned, 2);
    assert.equal(impactJson.truncated, false);

    // 截断必报数（total > returned）
    const cut = run('impact', 'lib/atom.js', '--depth', '2', '--limit', '1', '--root', root);
    assert.match(cut.stdout, /共 2 个受影响模块，已返回 1 个（depth ≤ 2），用 --limit 调大/);
    const cutJson = JSON.parse(run('impact', 'lib/atom.js', '--depth', '2', '--limit', '1', '--json', '--root', root).stdout);
    assert.equal(cutJson.truncated, true);
    assert.ok(cutJson.total > cutJson.returned);

    // 环：有限时间返回并明说（BFS 撞环即停该支，不无限展开）
    const ring = run('impact', 'lib/loop-a.js', '--depth', '5', '--root', root);
    assert.equal(ring.status, 0, ring.stderr);
    assert.match(ring.stdout, /检测到循环依赖：lib\/loop-a\.js → .* → lib\/loop-a\.js，该支已停止展开/);

    // 模块不存在 → 明确说「没有这个模块」+ 「只是相似，不是命中」候选
    const miss = run('impact', 'lib/atom', '--root', root);
    assert.equal(miss.status, 1);
    assert.match(miss.stdout, /没有这个模块：lib\/atom/);
    assert.match(miss.stdout, /只是相似，不是命中：lib\/atom\.js/);
    const missJson = JSON.parse(run('impact', 'lib/atom', '--json', '--root', root).stdout);
    assert.equal(missJson.found, false);

    // context：层 / 上下游 / 行数 / 页面存在性 / 2 跳影响
    const ctx = run('context', 'lib/journal.js', '--root', root);
    assert.equal(ctx.status, 0, ctx.stderr);
    assert.match(ctx.stdout, /页面：component\/lib__journal\.js\.md ✓ 存在/);
    assert.match(ctx.stdout, /行数 \d+ · 扇入 1 · 扇出 1/);
    assert.match(ctx.stdout, /上游（谁依赖它，1）：lib\/hook\.js/);
    assert.match(ctx.stdout, /下游（它依赖谁，1）：lib\/atom\.js/);
    const ctxJson = JSON.parse(run('context', 'lib/journal.js', '--json', '--root', root).stdout);
    assert.equal(ctxJson.found, true);
    assert.equal(ctxJson.page.exists, true);
    assert.ok(Number.isInteger(ctxJson.loc) && ctxJson.loc > 0);
    assert.equal(ctxJson.impact2.count, 2);

    // 页面缺失：明说「该模块还没有页面（跑 lore sync write 生成）」，不空着
    const noPage = run('context', 'lib/atom.js', '--root', root);
    assert.equal(noPage.status, 0, noPage.stderr);
    assert.match(noPage.stdout, /该模块还没有页面（跑 lore sync write 生成）/);
    const noPageJson = JSON.parse(run('context', 'lib/atom.js', '--json', '--root', root).stdout);
    assert.deepEqual(noPageJson.page, { path: 'component/lib__atom.js.md', exists: false });

    // overview：枢纽第一名 = 扇入最大的模块；模块级互相依赖（2 环）被列出
    // 模块总数口径 = overviewOf 的 moduleTotal（单一真源：有非空 id 的模块才计数），
    // 这里按同一口径从磁盘地图反算，防止 CLI 又长出一份自己的过滤判定。
    const mapDoc = JSON.parse(readFileSync(join(loreOf(root), 'map.json'), 'utf8'));
    const moduleTotal = mapDoc.modules.filter(m => m && typeof m.id === 'string' && m.id).length;
    const overview = run('overview', '--root', root);
    assert.equal(overview.status, 0, overview.stderr);
    assert.match(overview.stdout, new RegExp('lore overview — 全仓骨架（' + moduleTotal + ' 个模块）'));
    assert.match(overview.stdout, /1\. lib\/util\.js · 扇入 3/);
    assert.match(overview.stdout, /lib\/pair-a\.js ↔ lib\/pair-b\.js/);
    const overviewJson = JSON.parse(run('overview', '--json', '--root', root).stdout);
    assert.deepEqual(Object.keys(overviewJson).sort(), ['cycles', 'hubs'],
      '对外 JSON 形状不变（moduleTotal 只供人读行使用，不新增对外字段）');
    assert.equal(overviewJson.hubs[0].module, 'lib/util.js');
    assert.equal(overviewJson.hubs[0].fanIn, 3);
    assert.deepEqual(overviewJson.cycles, [['lib/pair-a.js', 'lib/pair-b.js']]);
    const top1 = run('overview', '--hubs', '1', '--root', root);
    assert.match(top1.stdout, new RegExp('共 ' + moduleTotal + ' 个模块，只列了前 1 个（用 --hubs 调大）'));
    assert.equal(JSON.parse(run('overview', '--hubs', '1', '--json', '--root', root).stdout).hubs.length, 1);

    // 不支持的旗标 → 明确报用法错误（不静默忽略）
    const badImpact = run('impact', 'lib/atom.js', '--type', 'call', '--root', root);
    assert.equal(badImpact.status, 1);
    assert.match(badImpact.stderr, /impact does not accept --type/);
    const badContext = run('context', 'lib/atom.js', '--depth', '2', '--root', root);
    assert.equal(badContext.status, 1);
    assert.match(badContext.stderr, /context does not accept --depth/);
    const badOverview = run('overview', '--limit', '2', '--root', root);
    assert.equal(badOverview.status, 1);
    assert.match(badOverview.stderr, /overview does not accept --limit/);
    // 非法数值 → 用法错误（不静默回落默认值）
    const badDepth = run('impact', 'lib/atom.js', '--depth', '0', '--root', root);
    assert.equal(badDepth.status, 1);
    assert.match(badDepth.stderr, /--depth requires a positive integer/);
    const badHubs = run('overview', '--hubs', 'nope', '--root', root);
    assert.equal(badHubs.status, 1);
    assert.match(badHubs.stderr, /--hubs requires a positive integer/);

    // 没有地图 → 明确报错（不输出一张空骨架）
    const noMap = run('impact', 'lib/atom.js', '--root', bare);
    assert.equal(noMap.status, 1);
    assert.match(noMap.stderr, /map\.json missing/);
    assert.equal(existsSync(loreOf(bare)), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(bare, { recursive: true, force: true });
  }
});

test('symbol：同名多处定义全列并标注有歧义；非 JS/TS 导入方给 degraded 行', () => {
  const root = tmp();
  try {
    mkdirSync(loreOf(root), { recursive: true });
    writeFileSync(join(loreOf(root), 'map.json'), JSON.stringify({
      version: 2,
      modules: [
        {
          id: 'lib/a.js', language: 'js', exports: ['dup'],
          symbols: [{ name: 'dup', kind: 'function' }], imports: [], calls: [],
        },
        {
          id: 'lib/b.js', language: 'js', exports: ['dup'],
          symbols: [{ name: 'dup', kind: 'function' }], imports: [], calls: [],
        },
        {
          id: 'lib/advisor.js', language: 'js', exports: ['startAdvisor'],
          symbols: [{ name: 'startAdvisor', kind: 'function' }], imports: [], calls: [],
        },
        {
          id: 'tools/tool.py', language: 'python', exports: [], symbols: [],
          imports: [{ from: 'lib/advisor.js', specifier: 'startAdvisor', localName: 'sa', kind: 'named' }],
          calls: [],
        },
      ],
      edges: [], entryPoints: [], tour: [], unresolved: [],
    }) + '\n');

    const ambiguous = run('symbol', 'dup', '--root', root);
    assert.equal(ambiguous.status, 0, ambiguous.stderr);
    assert.match(ambiguous.stdout, /定义 2 处（有歧义：同名符号多处定义，全部列出，不猜）/);
    assert.match(ambiguous.stdout, /· lib\/a\.js/);
    assert.match(ambiguous.stdout, /· lib\/b\.js/);

    const degraded = run('symbol', 'startAdvisor', '--root', root);
    assert.equal(degraded.status, 0, degraded.stderr);
    assert.match(degraded.stdout,
      /该符号在 1 个非 JS\/TS 文件中只统计了导入关系，调用点未知：tools\/tool\.py/);

    // 定义方与导入方都降级 → 两行都要打（旧实现在第一行后 return，吞掉第二行）
    writeFileSync(join(loreOf(root), 'map.json'), JSON.stringify({
      version: 2,
      modules: [
        {
          id: 'tools/def.py', language: 'python', exports: [], symbols: [{ name: 'shared', kind: 'function' }],
          imports: [], calls: [],
        },
        {
          id: 'tools/use.py', language: 'python', exports: [], symbols: [], calls: [],
          imports: [{ from: 'tools/def.py', specifier: 'shared', localName: 'shared', kind: 'named' }],
        },
      ],
      edges: [], entryPoints: [], tour: [], unresolved: [],
    }) + '\n');
    const both = run('symbol', 'shared', '--root', root);
    assert.equal(both.status, 0, both.stderr);
    assert.match(both.stdout, /该符号在 1 个非 JS\/TS 文件中只统计了导入关系，调用点未知：tools\/use\.py/);
    assert.match(both.stdout, /该符号定义在非 JS\/TS 文件中，调用点未知：tools\/def\.py/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('symbol / refs: 旧 v1 map 与缺 symbols/imports/calls 的 map 都明确报错 exit 1（不伪装「没有这个符号」）', () => {
  const root = tmp();
  try {
    mkdirSync(loreOf(root), { recursive: true });
    writeFileSync(join(loreOf(root), 'map.json'), JSON.stringify({
      version: 1,
      modules: [{ id: 'lib/a.js', sources: ['lib/a.js'], layer: 0 }],
      edges: [], entryPoints: [], tour: [], unresolved: [],
    }) + '\n');
    for (const verb of ['symbol', 'refs']) {
      const r = run(verb, 'whatever', '--root', root);
      assert.equal(r.status, 1, verb);
      assert.match(r.stderr, /map\.json 是旧版本（v1），请先跑 lore map 重新生成/);
      assert.doesNotMatch(r.stdout, /没有这个符号/);
    }

    // version 声称 2，但模块缺 t-30 字段 → 同样拒绝（不静默返回空结果）
    writeFileSync(join(loreOf(root), 'map.json'), JSON.stringify({
      version: 2,
      modules: [{ id: 'lib/a.js', sources: ['lib/a.js'], symbols: [] }],
      edges: [], entryPoints: [], tour: [], unresolved: [],
    }) + '\n');
    const stale = run('refs', 'whatever', '--root', root);
    assert.equal(stale.status, 1);
    assert.match(stale.stderr, /缺少 symbols \/ imports \/ calls 字段/);
    assert.match(stale.stderr, /请先跑 lore map 重新生成/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// ---------- Stage 2（P4 遗留接线）：lore glossary / lore lint ----------
const GLOSSARY_KEYS = Array.from({ length: 31 }, (_, i) => 'term_key_' + String(i + 1).padStart(2, '0'));

// 夹具：map + config（31 个键）+ 两页（每个键都出现在两页 → 跨页候选；config 源优先级最高）。
function glossaryRepo() {
  const root = tmp();
  const lore = loreOf(root);
  mkdirSync(join(lore, 'wiki', 'component'), { recursive: true });
  mkdirSync(join(lore, '.state'), { recursive: true });
  writeFileSync(join(lore, 'config.yml'), GLOSSARY_KEYS.map(k => k + ': 1').join('\n') + '\n');
  writeFileSync(join(lore, 'map.json'), JSON.stringify({
    version: 1,
    modules: [
      { id: 'lib/doctor.js', sources: ['lib/doctor.js'], layer: 0, layerName: '入口层' },
      { id: 'lib/config.js', sources: ['lib/config.js'], layer: 1, layerName: '编排层' },
    ],
    edges: [], entryPoints: [], tour: [], unresolved: [],
  }, null, 2) + '\n');
  const body = '这些词：' + GLOSSARY_KEYS.join('、') + '。\n';
  for (const [rel, mod] of [['component/doctor.md', 'lib/doctor.js'], ['component/config.md', 'lib/config.js']]) {
    writeFileSync(join(lore, 'wiki', rel), '---\ntitle: ' + rel + '\nmodule: ' + mod + '\n---\n' + body);
  }
  return { root, lore };
}

// 新契约：只回一个顶层 JSON 数组（元素只有 term / plain）。
function fakeGlossaryBackend() {
  const calls = [];
  return {
    name: 'fake-glossary',
    calls,
    async explainTerms({ terms }) {
      calls.push(terms.map(t => t.term));
      return { text: JSON.stringify(terms.map(t => ({ term: t.term, plain: t.term + ' 的人话' }))) };
    },
  };
}

test('glossary：collectCandidates → fillPlain（每批 ≤30）→ 落盘 glossary.json；sourceHash 幂等', async () => {
  const { root, lore } = glossaryRepo();
  try {
    const backend = fakeGlossaryBackend();
    const sink = [];
    const code = await main(['glossary', '.lore'], { cwd: root, backend, out: s => sink.push(s), err: s => sink.push(s) });
    const text = sink.join('\n');
    assert.equal(code, 0, text);
    assert.match(text, /候选 31 个/);                          // 候选数
    assert.match(text, /写入 31/);                             // 写入数
    assert.match(text, /批次 11（3 \+ 3 \+ 3 \+ 3 \+ 3 \+ 3 \+ 3 \+ 3 \+ 3 \+ 3 \+ 1）/);   // 默认每批 3
    assert.deepEqual(backend.calls.map(b => b.length), [3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 1]);
    const saved = JSON.parse(readFileSync(join(lore, 'glossary.json'), 'utf8'));
    assert.equal(saved.version, 1);
    assert.equal(saved.terms.length, 31);
    assert.ok(saved.terms.every(t => /^[0-9a-f]{64}$/.test(t.sourceHash)));
    assert.ok(saved.terms.every(t => typeof t.plain === 'string' && t.plain.endsWith(' 的人话')));

    // 同一来源指纹再跑：零请求、零写入（sourceHash 幂等）
    const sink2 = [];
    const code2 = await main(['glossary', '.lore'], { cwd: root, backend, out: s => sink2.push(s), err: s => sink2.push(s) });
    const text2 = sink2.join('\n');
    assert.equal(code2, 0, text2);
    assert.match(text2, /写入 0/);
    assert.match(text2, /批次 0/);
    assert.equal(backend.calls.length, 11, '幂等运行不得再调用后端（首次 11 批，二次 0）');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('glossary --max N：只处理前 N 个候选，输出写明截断（不静默）', async () => {
  const { root, lore } = glossaryRepo();
  try {
    const backend = fakeGlossaryBackend();
    const sink = [];
    const code = await main(['glossary', '.lore', '--max', '10'], { cwd: root, backend, out: s => sink.push(s), err: s => sink.push(s) });
    const text = sink.join('\n');
    assert.equal(code, 0, text);
    assert.match(text, /候选 31 个（--max 10，本次取前 10 个）/);
    assert.match(text, /写入 10/);
    assert.match(text, /批次 4（3 \+ 3 \+ 3 \+ 1）/);          // --max 只限候选数，批次仍是默认 3
    assert.deepEqual(backend.calls.map(b => b.length), [3, 3, 3, 1]);
    assert.equal(JSON.parse(readFileSync(join(lore, 'glossary.json'), 'utf8')).terms.length, 10);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('glossary：单批非法 JSON → 自动重试一次成功，并在输出里报告', async () => {
  const { root, lore } = glossaryRepo();
  try {
    let call = 0;
    const backend = {
      name: 'flaky',
      async explainTerms({ terms }) {
        call++;
        if (call === 1) return { text: 'oops, not json' };
        return { text: JSON.stringify(terms.map(t => ({ term: t.term, plain: '重试成功的人话' }))) };
      },
    };
    const sink = [];
    const code = await main(['glossary', '.lore', '--max', '3'], { cwd: root, backend, out: s => sink.push(s), err: s => sink.push(s) });
    const text = sink.join('\n');
    assert.equal(code, 0, text);
    assert.equal(call, 2);
    assert.match(text, /重试成功 1 批/);
    const saved = JSON.parse(readFileSync(join(lore, 'glossary.json'), 'utf8'));
    assert.equal(saved.terms.length, 3);
    assert.ok(saved.terms.every(t => t.plain === '重试成功的人话'));
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('glossary：两次都非法 JSON → 跳过该批并列出跳过的词（不静默、不写半张表）', async () => {
  const { root, lore } = glossaryRepo();
  try {
    const backend = { name: 'broken', async explainTerms() { return { text: 'not json' }; } };
    const sink = [];
    const code = await main(['glossary', '.lore', '--max', '3'], { cwd: root, backend, out: s => sink.push(s), err: s => sink.push(s) });
    const text = sink.join('\n');
    assert.equal(code, 1, text);
    assert.match(text, /跳过批次（重试后仍非合法 JSON）：term_key_01、term_key_02、term_key_03/);
    assert.match(text, /跳过的词（本次未写入）：term_key_01、term_key_02、term_key_03/);
    assert.equal(existsSync(join(lore, 'glossary.json')), false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('glossary：没有候选时明确输出「没有候选」，不调用后端、不写文件', async () => {
  const root = tmp();
  try {
    const lore = loreOf(root);
    mkdirSync(lore, { recursive: true });
    writeFileSync(join(lore, 'map.json'), JSON.stringify({ version: 1, modules: [], edges: [], entryPoints: [], tour: [], unresolved: [] }) + '\n');
    const backend = fakeGlossaryBackend();
    const sink = [];
    const code = await main(['glossary', '.lore'], { cwd: root, backend, out: s => sink.push(s), err: s => sink.push(s) });
    assert.equal(code, 0);
    assert.match(sink.join('\n'), /没有候选/);
    assert.equal(backend.calls.length, 0);
    assert.equal(existsSync(join(lore, 'glossary.json')), false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('glossary：后端不可用 → 明确报错 exit 1（不静默生成半张术语表）', async () => {
  const { root, lore } = glossaryRepo();
  try {
    const sink = [];
    const code = await main(['glossary', '.lore'], {
      cwd: root, resolveBackends: async () => [], out: s => sink.push(s), err: s => sink.push(s),
    });
    assert.equal(code, 1);
    assert.match(sink.join('\n'), /no writer backend available/);
    assert.equal(existsSync(join(lore, 'glossary.json')), false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('glossary 参数错误：--max 非正整数 / 未 init → exit 1 + 用法', async () => {
  const { root } = glossaryRepo();
  const bare = tmp();
  try {
    for (const bad of [['glossary', '.lore', '--max', '0'], ['glossary', '.lore', '--max', 'abc']]) {
      const sink = [];
      const code = await main(bad, { cwd: root, backend: fakeGlossaryBackend(), out: s => sink.push(s), err: s => sink.push(s) });
      assert.equal(code, 1, bad.join(' '));
      assert.match(sink.join('\n'), /--max requires a positive integer/, bad.join(' '));
      assert.match(sink.join('\n'), /usage: node lib\/cli\.js/, bad.join(' '));
    }
    // --max 缺值（尾部旗标）→ 用法错误
    const sink3 = [];
    assert.equal(await main(['glossary', '.lore', '--max'], { cwd: root, backend: fakeGlossaryBackend(), out: s => sink3.push(s), err: s => sink3.push(s) }), 1);
    assert.match(sink3.join('\n'), /--max requires a positive integer/);
    // 未 init
    const sink4 = [];
    assert.equal(await main(['glossary', '.lore'], { cwd: bare, backend: fakeGlossaryBackend(), out: s => sink4.push(s), err: s => sink4.push(s) }), 1);
    assert.match(sink4.join('\n'), /no \.lore at/);
    assert.equal(existsSync(loreOf(bare)), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(bare, { recursive: true, force: true });
  }
});

test('glossary ← 术语闸：候选含 gates 的 terminology 词；写入后 lint 的对应告警消失（假后端）', async () => {
  const root = tmp();
  const lore = loreOf(root);
  try {
    mkdirSync(join(lore, 'wiki', 'component'), { recursive: true });
    writeFileSync(join(lore, 'map.json'), JSON.stringify({
      version: 1,
      modules: ['a', 'b'].map(n => ({
        id: 'lib/' + n + '.js', sources: ['lib/' + n + '.js'], layer: 0, layerName: '入口层',
        extracted: true, downstream: [], upstream: [],
      })),
      edges: [], entryPoints: [], tour: [], unresolved: [],
    }, null, 2) + '\n');
    for (const n of ['a', 'b']) {
      writeFileSync(join(lore, 'wiki', 'component', 'lib__' + n + '.js.md'),
        '---\ntitle: lib/' + n + '.js\nmodule: lib/' + n + '.js\nsummary: LLM 写页\n---\n## 01 一句话\nLLM 写页。\n');
    }

    // 第一次 lint：LLM 是候选（两页重复）但不在术语表 → 术语闸报警并写进 gates.json。
    const lint1 = [];
    assert.equal(main(['lint', '.lore'], { cwd: root, out: s => lint1.push(s), err: () => {} }), 1);
    const text1 = lint1.join('\n');
    assert.match(text1, /\[terminology\] lib\/a\.js · term:LLM/);
    assert.equal(existsSync(join(lore, 'glossary.json')), false);

    // glossary：闸门点名的 LLM 成为候选（打 fromGate 标记），输出里能看到「其中来自闸门的 N 个」。
    const backend = fakeGlossaryBackend();
    const sink = [];
    const code = await main(['glossary', '.lore'], { cwd: root, backend, out: s => sink.push(s), err: s => sink.push(s) });
    const text = sink.join('\n');
    assert.equal(code, 0, text);
    assert.match(text, /候选 \d+ 个（其中来自闸门的 1 个）/);
    assert.match(text, /写入 1/);
    const saved = JSON.parse(readFileSync(join(lore, 'glossary.json'), 'utf8'));
    const llm = saved.terms.find(t => t.term === 'LLM');
    assert.ok(llm, JSON.stringify(saved.terms));
    assert.equal(llm.plain, 'LLM 的人话');
    // 来源仍是既有三来源（symbol）——闸门只负责「点名」，不覆盖 provenance；
    // 否则闸门告警被 lint 清掉后 sourceHash 漂移，同一批词会被重复丢给 AI。
    assert.equal(llm.source, 'symbol');

    // 第二次 lint：LLM 已进术语表 → 术语闸对应告警消失（用假后端，不调真实 AI）。
    const lint2 = [];
    main(['lint', '.lore'], { cwd: root, out: s => lint2.push(s), err: () => {} });
    assert.doesNotMatch(lint2.join('\n'), /\[terminology\]/);
    const gates = JSON.parse(readFileSync(join(lore, '.state', 'gates.json'), 'utf8'));
    const termWarnings = [];
    for (const rec of Object.values(gates.pages)) {
      for (const w of Object.values(rec.warnings ?? {})) if (w.gate === 'terminology') termWarnings.push(w);
    }
    assert.deepEqual(termWarnings, []);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

function lintRepo(modules) {
  const root = tmp();
  const lore = loreOf(root);
  mkdirSync(lore, { recursive: true });
  writeFileSync(join(lore, 'map.json'), JSON.stringify({
    version: 1, modules, edges: [], entryPoints: [], tour: [], unresolved: [],
  }, null, 2) + '\n');
  return { root, lore };
}

const LINT_MODULE = {
  id: 'lib/a.js', sources: ['lib/a.js'], layer: 0, layerName: '入口层',
  extracted: true, downstream: [], upstream: [],
};

test('lint：跑五道闸并写 gates.json；有未处理 warning → exit 1（warn 语义）', () => {
  const { root, lore } = lintRepo([LINT_MODULE]);
  try {
    const outSink = [];
    const errSink = [];
    const code = main(['lint', '.lore'], { cwd: root, out: s => outSink.push(s), err: s => errSink.push(s) });
    assert.equal(code, 1);
    assert.match(outSink.join('\n'), /\[structure\] lib\/a\.js · page-missing/);   // 每条 warning 的 gate/page/key
    assert.match(errSink.join('\n'), /unhandled warning/);
    const gatesPath = join(lore, '.state', 'gates.json');
    assert.equal(existsSync(gatesPath), true);
    const gates = JSON.parse(readFileSync(gatesPath, 'utf8'));
    assert.equal(gates.summary.unhandled, 1);
    assert.equal(gates.summary.passed, false);
    assert.ok(gates.pages['lib/a.js']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('lint --json：结构化输出 gate/page/key/passed/gatesPath', () => {
  const { root } = lintRepo([LINT_MODULE]);
  try {
    const sink = [];
    const code = main(['lint', '.lore', '--json'], { cwd: root, out: s => sink.push(s), err: () => {} });
    assert.equal(code, 1);
    const doc = JSON.parse(sink.join('\n'));
    assert.equal(doc.passed, false);
    assert.equal(doc.summary.unhandled, 1);
    assert.equal(doc.warnings[0].gate, 'structure');
    assert.equal(doc.warnings[0].page, 'lib/a.js');
    assert.equal(doc.warnings[0].key, 'page-missing');
    assert.match(doc.gatesPath, /gates\.json$/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('lint：无未处理 warning → passed 且 exit 0（gates.json 照写）', () => {
  const { root, lore } = lintRepo([]);
  try {
    const sink = [];
    const code = main(['lint', '.lore'], { cwd: root, out: s => sink.push(s), err: s => sink.push(s) });
    assert.equal(code, 0, sink.join('\n'));
    assert.match(sink.join('\n'), /passed/);
    const gates = JSON.parse(readFileSync(join(lore, '.state', 'gates.json'), 'utf8'));
    assert.equal(gates.summary.warnings, 0);
    assert.equal(gates.summary.passed, true);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('lint 参数错误：未 init 目录 → 明确报错 exit 1（不造 .lore）', () => {
  const bare = tmp();
  try {
    const sink = [];
    const code = main(['lint', '.lore'], { cwd: bare, out: s => sink.push(s), err: s => sink.push(s) });
    assert.equal(code, 1);
    assert.match(sink.join('\n'), /no \.lore at/);
    assert.equal(existsSync(loreOf(bare)), false);
  } finally { rmSync(bare, { recursive: true, force: true }); }
});

// ---------- t-33：tests（测试 ↔ 代码边）与 context 的「相关测试」行 ----------
test('tests / context：三档分组（直接 / 间接 / 启发式）、跨档去重、截断报数、空结果明说、未知旗标报错', () => {
  const root = tmp();
  const bare = tmp();
  try {
    mkdirSync(loreOf(root), { recursive: true });
    writeFileSync(join(loreOf(root), 'config.yml'), 'axes:\n  component:\n    code_roots: [lib]\n');
    mkdirSync(join(root, 'lib'), { recursive: true });
    // 链：b 依赖 a，cli 依赖 b（反向边：a ← b ← cli）
    writeFileSync(join(root, 'lib', 'a.js'), 'export const a = 1;\n');
    writeFileSync(join(root, 'lib', 'b.js'), "import { a } from './a.js';\nexport const b = a;\n");
    writeFileSync(join(root, 'lib', 'cli.js'), "import { b } from './b.js';\nexport const main = () => b;\n");
    writeFileSync(join(root, 'lib', 'isolated.js'), 'export const alone = 1;\n');
    mkdirSync(join(root, 'test'), { recursive: true });
    writeFileSync(join(root, 'test', 'a.test.js'), "import { a } from '../lib/a.js';\n");
    writeFileSync(join(root, 'test', 'b.test.js'), "import { b } from '../lib/b.js';\n");
    writeFileSync(join(root, 'test', 'c.test.js'),
      "import { spawnSync } from 'node:child_process';\nspawnSync(process.execPath, ['lib/cli.js']);\n");
    const mapped = run('map', '--root', root);
    assert.equal(mapped.status, 0, mapped.stderr);

    // 三档分组 + 每档数量；启发式每条带「可能相关」；notes 带动态拼接局限句
    const t = run('tests', 'lib/a.js', '--root', root);
    assert.equal(t.status, 0, t.stderr);
    assert.match(t.stdout, /直接（1）/);
    assert.match(t.stdout, /· test\/a\.test\.js/);
    assert.match(t.stdout, /间接（1）/);
    assert.match(t.stdout, /· test\/b\.test\.js/);
    assert.match(t.stdout, /启发式（1）/);
    assert.match(t.stdout, /· test\/c\.test\.js（可能相关）/);
    assert.match(t.stdout, /动态拼接的路径/);

    // JSON 形状 = 计划 §7.6 的六个键；同一测试不跨档重复
    const json = JSON.parse(run('tests', 'lib/a.js', '--json', '--root', root).stdout);
    assert.deepEqual(Object.keys(json).sort(), ['counts', 'direct', 'heuristic', 'indirect', 'module', 'notes']);
    assert.equal(json.module, 'lib/a.js');
    assert.deepEqual(json.direct, ['test/a.test.js']);
    assert.deepEqual(json.indirect, ['test/b.test.js']);
    assert.deepEqual(json.heuristic, ['test/c.test.js']);
    assert.deepEqual(json.counts, { direct: 1, indirect: 1, heuristic: 1 });
    const allIds = [...json.direct, ...json.indirect, ...json.heuristic];
    assert.equal(new Set(allIds).size, allIds.length, '同一测试不跨档重复');
    assert.ok(json.notes.some(n => n.includes('动态拼接的路径')));

    // context 的「相关测试」行：直接列 ≤3 个且标「直接」，另报间接 / 启发式数量
    const ctx = run('context', 'lib/a.js', '--root', root);
    assert.equal(ctx.status, 0, ctx.stderr);
    assert.match(ctx.stdout,
      /相关测试：直接 1 个 · test\/a\.test\.js（直接） · 另有 1 个间接、1 个启发式（lore tests 查看）/);

    // 一条都没命中：明说「没找到相关测试」，并明说启发式档为空的原因（不沉默、不编造）
    const none = run('tests', 'lib/isolated.js', '--root', root);
    assert.equal(none.status, 0, none.stderr);
    assert.match(none.stdout, /没找到相关测试（静态 import 与子进程入口都没命中）/);
    assert.match(none.stdout, /本仓暂无字面量入口的子进程测试命中/);

    // 模块不存在：沿用「没有这个模块」+「只是相似，不是命中」候选
    const miss = run('tests', 'lib/a', '--root', root);
    assert.equal(miss.status, 1);
    assert.match(miss.stdout, /没有这个模块：lib\/a/);
    assert.match(miss.stdout, /只是相似，不是命中：lib\/a\.js/);
    const missJson = run('tests', 'lib/a', '--json', '--root', root);
    assert.equal(missJson.status, 1);
    assert.deepEqual(JSON.parse(missJson.stdout).direct, []);

    // 不支持的旗标 → 用法错误（不静默忽略）
    const badFlag = run('tests', 'lib/a.js', '--limit', '5', '--root', root);
    assert.equal(badFlag.status, 1);
    assert.match(badFlag.stderr, /tests does not accept --limit/);

    // 某档 > 20 条 → 截断并报数（提示 --json 取全量）
    for (let i = 0; i < 21; i++) {
      writeFileSync(join(root, 'test', 'many-' + String(i).padStart(2, '0') + '.test.js'),
        "import { a } from '../lib/a.js';\n");
    }
    assert.equal(run('map', '--root', root).status, 0);
    const many = run('tests', 'lib/a.js', '--root', root);
    assert.equal(many.status, 0, many.stderr);
    assert.match(many.stdout, /直接（22）/);
    assert.match(many.stdout, /共 22 条，已列 20 条，用 --json 取全量/);
    const manyJson = JSON.parse(run('tests', 'lib/a.js', '--json', '--root', root).stdout);
    assert.equal(manyJson.direct.length, 22);

    // 没有地图 → 明确报错（不输出空三档）
    const noMap = run('tests', 'lib/a.js', '--root', bare);
    assert.equal(noMap.status, 1);
    assert.match(noMap.stderr, /map\.json missing/);
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(bare, { recursive: true, force: true });
  }
});

// 旧地图（v3，没有 tests 字段）在 CLI 组合层的行为：三档全空 = 「不知道」，不是「查过、没有」。
// 这类缺陷只在 context 修过、tests 漏在纯函数直测里（t-33 代码评审二轮 #2 / #5），所以这里补端到端用例。
test('tests / context：旧 v3 地图（无 tests 字段）→ 输出「地图没有 tests 字段」，不冒充「没找到相关测试」', () => {
  const root = tmp();
  try {
    mkdirSync(loreOf(root), { recursive: true });
    // 手写 v3 地图：模块在场、但没有 v4 的 tests 字段。
    writeFileSync(join(loreOf(root), 'map.json'), JSON.stringify({
      version: 3,
      modules: [{
        id: 'lib/a.js', sources: ['lib/a.js'], extracted: true, language: 'js',
        layer: 0, layerName: '入口层', depth: 0, fanIn: 0, fanOut: 0,
        upstream: [], downstream: [], external: [], loc: 1,
        entryScore: 4, reasons: [],
      }],
      edges: [], entryPoints: [], tour: [], unresolved: [],
    }, null, 2) + '\n');

    // ① tests：旧地图提示，且不出现「没找到相关测试」（那是「查过、没有」的断言）
    const t = run('tests', 'lib/a.js', '--root', root);
    assert.equal(t.status, 0, t.stderr);
    assert.match(t.stdout, /（地图没有 tests 字段——跑 lore map 重新生成）/);
    assert.doesNotMatch(t.stdout, /没找到相关测试/);

    // ② context：同一道门（这里原先就写对了，用例把它钉住，防止退化）
    const ctx = run('context', 'lib/a.js', '--root', root);
    assert.equal(ctx.status, 0, ctx.stderr);
    assert.match(ctx.stdout, /相关测试：（地图没有 tests 字段——跑 lore map 重新生成）/);
    assert.doesNotMatch(ctx.stdout, /没找到相关测试/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('USAGE 里列出 glossary / lint / coldread / symbol / refs / impact / context / overview 子命令与旗标', () => {
  const r = run();
  assert.equal(r.status, 1);
  assert.match(r.stderr, /glossary \[loreDir\]/);
  assert.match(r.stderr, /lint \[loreDir\]/);
  assert.match(r.stderr, /coldread \[loreDir\] \[--page <id>\|--home\]/);
  assert.match(r.stderr, /--max <n>/);
  assert.match(r.stderr, /symbol <name> \[--json\]/);
  assert.match(r.stderr, /refs <name> \[--type import\|call\|all\]/);
  assert.match(r.stderr, /--type <t>/);
  assert.match(r.stderr, /--offset <n>/);
  assert.match(r.stderr, /--limit <m>/);
  assert.match(r.stderr, /impact <module> \[--depth N\] \[--limit M\] \[--json\]/);
  assert.match(r.stderr, /context <module> \[--json\]/);
  assert.match(r.stderr, /tests <module> \[--json\]/);
  assert.match(r.stderr, /overview \[--hubs N\] \[--json\]/);
  assert.match(r.stderr, /--depth <n>/);
  assert.match(r.stderr, /--hubs <n>/);
});
// ---------- P3 冷读者接线：coldread verb（首页 / 单页 / 路线扫，写 gates.cold_reader） ----------
const COLD_TOUR = [
  { step: 1, module: 'lib/a.js', why: '入口层 · 扇入 0 · 从这里顺着依赖读' },
  { step: 2, module: 'lib/b.js', why: '编排层 · 扇入 2 · 第 2 层' },
  { step: 3, module: 'lib/c.js', why: '编排层 · 扇入 1 · 第 2 层' },
  { step: 4, module: 'lib/d.js', why: '基础层 · 扇入 0 · 第 3 层' },
];

const COLD_PAGES = {
  'lib/a.js': { summary: '记录最小事实', metaphor: '像前台', breaksAt: '前台不会替你干活', thirtySeconds: '它只负责记录最小事实。' },
  'lib/b.js': { summary: '把所有记录合起来', metaphor: '像账房', breaksAt: '账房不替你做决定', thirtySeconds: '它把记录合成一本。' },
  'lib/c.js': { summary: '统计每次调用', metaphor: '像计时器', breaksAt: '计时器不替你省钱', thirtySeconds: '它统计每次调用的开销。' },
  'lib/d.js': { summary: '出错时兜底', metaphor: '像保险丝', breaksAt: '保险丝不能复用', thirtySeconds: '它只在出错时动作。' },
};

function coldPageText(id, spec) {
  return [
    '---',
    'title: ' + id,
    'module: ' + id,
    'summary: ' + spec.summary,
    'layer_name: 入口层',
    '---',
    '',
    '# ' + id,
    '',
    '## 01 一句话',
    '',
    spec.summary,
    '',
    '## 02 可以把它想成',
    '',
    '**' + spec.metaphor + '**',
    '',
    '这个比方在哪里不成立：' + spec.breaksAt,
    '',
    '## 03 30 秒看懂',
    '',
    spec.thirtySeconds,
    '',
    '## 04 它在全局里的位置',
    '',
    '- 层：入口层',
    '',
    '## 05 入口与约定',
    '',
    '- 源文件：' + id,
    '',
    '## 06 坑与边界',
    '',
    '- 坑一：foo @ ' + id,
    '',
    '## 07 决策史',
    '',
    '- 决策一条',
    '',
    '## 08 本页用到的词',
    '',
    '- 原子 —— 一条最小的记录',
    '',
  ].join('\n');
}

function coldRepo() {
  const root = tmp();
  const lore = loreOf(root);
  mkdirSync(join(lore, 'wiki', 'component'), { recursive: true });
  mkdirSync(join(lore, '.state'), { recursive: true });
  writeFileSync(join(lore, 'map.json'), JSON.stringify({
    version: 1,
    modules: COLD_TOUR.map(t => ({
      id: t.module, sources: [t.module], layer: 0, layerName: t.why.split(' · ')[0],
      downstream: [], upstream: [],
    })),
    edges: [], entryPoints: [], tour: COLD_TOUR, unresolved: [],
  }, null, 2) + '\n');
  writeFileSync(join(lore, 'glossary.json'), JSON.stringify({
    version: 1,
    terms: [
      { term: '原子', plain: '一条最小的记录', appearsIn: ['lib/a.js'], source: 'symbol', sourceHash: 'h1', metaphor: null },
      { term: '账本', plain: '所有记录的合集', appearsIn: ['lib/b.js'], source: 'symbol', sourceHash: 'h2', metaphor: null },
      { term: 'YAML', plain: '一种配置文件格式', appearsIn: ['lib/d.js'], source: 'symbol', sourceHash: 'h3', metaphor: null },
    ],
  }, null, 2) + '\n');
  writeFileSync(join(lore, 'wiki', 'HOME.md'),
    '---\ntitle: Home\nsummary: 从地图读起\n---\n\n# Home\n\n## 路线\n\n1. [[lib/a.js]]\n2. [[lib/b.js]]\n3. [[lib/c.js]]\n');
  for (const [id, spec] of Object.entries(COLD_PAGES)) {
    writeFileSync(join(lore, 'wiki', 'component', id.replace('/', '__') + '.md'), coldPageText(id, spec));
  }
  return { root, lore };
}

function fakeColdReader(result) {
  const calls = [];
  return {
    name: 'fake-cold-reader',
    calls,
    async coldRead({ prompt }) {
      calls.push(prompt);
      return { text: JSON.stringify(result) };
    },
  };
}

function fakeColdQueue(results) {
  const calls = [];
  return {
    name: 'fake-cold-reader',
    calls,
    async coldRead({ prompt }) {
      calls.push(prompt);
      if (!results.length) throw new Error('fake cold reader ran out of canned results');
      return { text: JSON.stringify(results.shift()) };
    },
  };
}

function readColdGates(lore) {
  return JSON.parse(readFileSync(join(lore, '.state', 'gates.json'), 'utf8'));
}

// ---------- t-31：docs（文档 ↔ 代码边）与 context 的「相关文档」行 ----------
// 夹具仓库：docs/ 下同时放「模块 + 真符号」「只提模块」「假符号」「泛词」「多模块同段」五种文档，
// 断言只有第一类成边；顺手一提的模块（lib/x.js 型）不会被冒充成相关文档。
function docsRepo() {
  const root = tmp();
  mkdirSync(loreOf(root), { recursive: true });
  writeFileSync(join(loreOf(root), 'config.yml'), 'axes:\n  component:\n    code_roots: [lib]\n');
  mkdirSync(join(root, 'lib'), { recursive: true });
  mkdirSync(join(root, 'docs'), { recursive: true });
  writeFileSync(join(root, 'lib', 'hook.js'), 'export function captureHead() { return 1; }\n');
  writeFileSync(join(root, 'lib', 'journal.js'), 'export function appendAtom() { return 1; }\n');
  writeFileSync(join(root, 'lib', 'silent.js'), 'export function quiet() { return 1; }\n');
  writeFileSync(join(root, 'docs', 'guide.md'),
    '# 指南\n\n改 `lib/hook.js` 时先看 `captureHead`。\n');
  writeFileSync(join(root, 'docs', 'only-mention.md'), '`lib/hook.js` 只是被提到。\n');
  writeFileSync(join(root, 'docs', 'fake-symbol.md'), '`lib/hook.js` 的 `nopeFn` 不存在。\n');
  writeFileSync(join(root, 'docs', 'generic.md'), '`v2` / `docs` / `open` 这些泛词不产生边。\n');
  writeFileSync(join(root, 'docs', 'multi.md'),
    '`lib/hook.js` 与 `lib/journal.js` 同段出现，`appendAtom` 只属于 journal。\n');
  return root;
}

test('docs：只列「模块 + 真符号」同段命中的文档；JSON 形状稳定；一条都没有就明说', () => {
  const root = docsRepo();
  const bare = tmp();
  try {
    const mapped = run('map', '--root', root);
    assert.equal(mapped.status, 0, mapped.stderr);

    const r = run('docs', 'lib/hook.js', '--root', root);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /lore docs — lib\/hook\.js/);
    assert.match(r.stdout, /相关文档 1 篇（命中 1 个符号）/);
    assert.match(r.stdout, /· docs\/guide\.md（指南） — captureHead/);
    // 只提模块 / 假符号 / 泛词 / 顺手一提（lib/hook.js 同段但真符号属于 journal）都不成边
    for (const id of ['only-mention', 'fake-symbol', 'generic', 'multi']) {
      assert.doesNotMatch(r.stdout, new RegExp('docs/' + id + '\\.md'), id);
    }

    const json = JSON.parse(run('docs', 'lib/hook.js', '--json', '--root', root).stdout);
    assert.deepEqual(Object.keys(json).sort(), ['counts', 'direct', 'found', 'module', 'notes']);
    assert.equal(json.module, 'lib/hook.js');
    assert.equal(json.found, true);
    assert.deepEqual(json.direct.map(doc => doc.id), ['docs/guide.md']);
    assert.equal(json.direct[0].title, '指南');
    assert.deepEqual(json.direct[0].symbols, ['captureHead']);
    assert.deepEqual(json.counts, { documents: 1, symbols: 1 });
    assert.deepEqual(json.notes, []);

    // 多模块同段：真符号归最近的前一个模块提及 → journal 成边、hook 不成边
    const journal = run('docs', 'lib/journal.js', '--root', root);
    assert.equal(journal.status, 0, journal.stderr);
    assert.match(journal.stdout, /docs\/multi\.md/);

    // 一条都没命中：明说「没找到相关文档」，不拿只提模块的文档凑数
    const none = run('docs', 'lib/silent.js', '--root', root);
    assert.equal(none.status, 0, none.stderr);
    assert.match(none.stdout, /没找到相关文档（docs\/ 下没有文档同时点名该模块与其真实符号）/);

    // 模块不存在：沿用「没有这个模块」+ 最多 3 个「只是相似，不是命中」
    const miss = run('docs', 'lib/hook', '--root', root);
    assert.equal(miss.status, 1);
    assert.match(miss.stdout, /没有这个模块：lib\/hook/);
    assert.match(miss.stdout, /只是相似，不是命中：lib\/hook\.js/);
    const missJson = run('docs', 'lib/hook', '--json', '--root', root);
    assert.equal(missJson.status, 1);
    assert.equal(JSON.parse(missJson.stdout).found, false);
    assert.match(missJson.stderr, /没有这个模块：lib\/hook/);

    // 不支持的旗标 → 用法错误（不静默忽略）；缺参数 → 用法
    const badFlag = run('docs', 'lib/hook.js', '--limit', '5', '--root', root);
    assert.equal(badFlag.status, 1);
    assert.match(badFlag.stderr, /docs does not accept --limit/);
    const noArg = run('docs', '--root', root);
    assert.equal(noArg.status, 1);
    assert.match(noArg.stderr, /docs requires <module>/);

    // 没有地图 → 明确报错（不输出空列表）
    const noMap = run('docs', 'lib/hook.js', '--root', bare);
    assert.equal(noMap.status, 1);
    assert.match(noMap.stderr, /map\.json missing/);
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(bare, { recursive: true, force: true });
  }
});

test('docs：相关文档超过 20 篇时截断并提示 --json；--json 返回全量', () => {
  const root = docsRepo();
  try {
    for (let i = 0; i < 21; i++) {
      writeFileSync(join(root, 'docs', 'many-' + String(i).padStart(2, '0') + '.md'),
        '# many ' + i + '\n\n`lib/hook.js` 的 `captureHead`。\n');
    }
    assert.equal(run('map', '--root', root).status, 0);
    const r = run('docs', 'lib/hook.js', '--root', root);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /相关文档 22 篇/);
    assert.match(r.stdout, /（共 22 篇，已列 20 篇，用 --json 取全量）/);
    const json = JSON.parse(run('docs', 'lib/hook.js', '--json', '--root', root).stdout);
    assert.equal(json.direct.length, 22, '--json 取全量（不受 20 篇展示上限影响）');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('context：新增「相关文档」行（≤3 篇 + 另有 N 篇）；旧地图明说「没有 docs 字段」，不冒充「没有相关文档」', () => {
  const root = docsRepo();
  const legacy = tmp();
  try {
    // 22 篇相关文档 → context 只列前 3 篇 + 另有 19 篇
    for (let i = 0; i < 21; i++) {
      writeFileSync(join(root, 'docs', 'many-' + String(i).padStart(2, '0') + '.md'),
        '# many ' + i + '\n\n`lib/hook.js` 的 `captureHead`。\n');
    }
    assert.equal(run('map', '--root', root).status, 0);
    const ctx = run('context', 'lib/hook.js', '--root', root);
    assert.equal(ctx.status, 0, ctx.stderr);
    assert.match(ctx.stdout, /相关文档：docs\/guide\.md、docs\/many-00\.md、docs\/many-01\.md · 另有 19 篇（lore docs 查看）/);
    // 无关模块：明说没找到（不是「另有 0 篇」这种空行）
    const none = run('context', 'lib/silent.js', '--root', root);
    assert.match(none.stdout, /相关文档：没找到相关文档（docs\/ 下没有文档同时点名该模块与其真实符号）/);

    // 旧地图（v4，没有 docs 字段）→ 明说「地图没有 docs 字段」，不许说成「没有相关文档」
    mkdirSync(loreOf(legacy), { recursive: true });
    writeFileSync(join(loreOf(legacy), 'map.json'), JSON.stringify({
      version: 4,
      modules: [{
        id: 'lib/hook.js', sources: ['lib/hook.js'], extracted: true, language: 'js',
        layer: 0, layerName: '入口层', depth: 0, fanIn: 0, fanOut: 0,
        upstream: [], downstream: [], external: [], loc: 1, symbols: [], exports: [], imports: [], calls: [],
        entryScore: 4, reasons: [],
      }, {
        id: 'lib/silent.js', sources: ['lib/silent.js'], extracted: true, language: 'js',
        layer: 0, layerName: '入口层', depth: 0, fanIn: 0, fanOut: 0,
        upstream: [], downstream: [], external: [], loc: 1, symbols: [], exports: [], imports: [], calls: [],
        entryScore: 4, reasons: [],
      }],
      edges: [], entryPoints: [], tour: [], tests: [], unresolved: [],
    }, null, 2) + '\n');

    const oldDocs = run('docs', 'lib/hook.js', '--root', legacy);
    assert.equal(oldDocs.status, 0, oldDocs.stderr);
    assert.match(oldDocs.stdout, /（地图没有 docs 字段——跑 lore map 重新生成）/);
    assert.doesNotMatch(oldDocs.stdout, /没找到相关文档/);

    const oldCtx = run('context', 'lib/hook.js', '--root', legacy);
    assert.equal(oldCtx.status, 0, oldCtx.stderr);
    assert.match(oldCtx.stdout, /相关文档：（地图没有 docs 字段——跑 lore map 重新生成）/);
    assert.doesNotMatch(oldCtx.stdout, /没找到相关文档/);

    // --json 同样不许把「地图太旧」说成「没有相关文档」：direct 为空时必须带口径说明。
    const oldJson = JSON.parse(run('docs', 'lib/hook.js', '--json', '--root', legacy).stdout);
    assert.deepEqual(oldJson.direct, []);
    assert.ok(oldJson.notes.some(note => note.includes('没有 docs 字段')), JSON.stringify(oldJson.notes));
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(legacy, { recursive: true, force: true });
  }
});

test('USAGE 里列出 docs 子命令与 --json', () => {
  const r = run();
  assert.equal(r.status, 1);
  assert.match(r.stderr, /docs <module> \[--json\]/);
  assert.match(r.stderr, /--json +doctor \/ evidence \/ lint \/ symbol \/ refs \/ impact \/ context \/ tests \/ docs/);
});

test('coldread --page：合格复述 → pass 写 gates；退出码 0（输出带复述原文）', async () => {
  const { root, lore } = coldRepo();
  try {
    const backend = fakeColdReader({ recap: '原子是一条最小的记录。', confusing: [], analogyRisk: 'none' });
    const sink = [];
    const code = await main(['coldread', '.lore', '--page', 'lib/a.js'], { cwd: root, backend, out: s => sink.push(s), err: s => sink.push(s) });
    const text = sink.join('\n');
    assert.equal(code, 0, text);
    assert.match(text, /\[1\/1\] lib\/a\.js · 路线第 1 步/);
    assert.match(text, /复述：原子是一条最小的记录。/);
    assert.match(text, /✅ pass/);
    assert.match(text, /gates\.json → /);
    const gates = readColdGates(lore);
    assert.equal(gates.pages['lib/a.js'].cold_reader, 'pass');
    assert.equal(gates.pages['lib/a.js'].failures, 0);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('coldread 默认 warn 档：判红 → gates 记 failed 对象（recap + confusing），输出档位，退出码 0', async () => {
  const { root, lore } = coldRepo();
  try {
    const backend = fakeColdReader({ recap: '账本是原子的集合。', confusing: [], analogyRisk: 'none' });
    const sink = [];
    const code = await main(['coldread', '.lore', '--page', 'lib/a.js'], { cwd: root, backend, out: s => sink.push(s), err: s => sink.push(s) });
    const text = sink.join('\n');
    assert.equal(code, 0, text);                                  // warn 级信号不做阻断级动作
    assert.match(text, /档位：本次以 warn 记录（coldReader\.enforce=false）/);
    assert.match(text, /❌ failed：复述冒出本页术语表之外的词：账本/);
    assert.match(text, /处置：failed —— 判红（coldReader\.enforce=false）/);
    const rec = readColdGates(lore).pages['lib/a.js'];
    assert.deepEqual(rec.cold_reader, { status: 'failed', recap: '账本是原子的集合。', confusing: [] });
    assert.equal(rec.failures, 1);
    assert.equal(rec.blocked, false);
    assert.match(rec.reason, /账本/);
    assert.deepEqual(rec.warnings ?? {}, {});                     // warn 不进 lint 的 passed 判定
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('coldread：confusing 1 条（<3）→ soft warn 改进清单（读者原话写进 gates 供 sync 喂回），退出码 0', async () => {
  const { root, lore } = coldRepo();
  try {
    const backend = fakeColdReader({ recap: '它只负责记录。', confusing: ['不知道账房是什么'], analogyRisk: 'none' });
    const sink = [];
    const code = await main(['coldread', '.lore', '--page', 'lib/a.js'], { cwd: root, backend, out: s => sink.push(s), err: s => sink.push(s) });
    const text = sink.join('\n');
    assert.equal(code, 0, text);
    assert.match(text, /❌ warn：confusing 1 条（<3，仅记改进清单）：不知道账房是什么/);
    const rec = readColdGates(lore).pages['lib/a.js'];
    assert.equal(rec.cold_reader.status, 'warn');
    assert.equal(rec.cold_reader.soft, true);
    assert.deepEqual(rec.cold_reader.confusing, ['不知道账房是什么']);
    assert.deepEqual(rec.confusing, ['不知道账房是什么']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('coldread coldReader.enforce=true：连续 2 次失败 → blocked（停下来等人）；成功后回到 pass 并清零', async () => {
  const { root, lore } = coldRepo();
  try {
    writeFileSync(join(lore, 'config.yml'), 'coldReader:\n  enforce: true\n');
    const bad = fakeColdReader({ recap: '账本是原子的集合。', confusing: [], analogyRisk: 'none' });
    const first = [];
    assert.equal(await main(['coldread', '.lore', '--page', 'lib/a.js'], { cwd: root, backend: bad, out: s => first.push(s), err: s => first.push(s) }), 1);
    assert.match(first.join('\n'), /档位：coldReader\.enforce=true/);
    assert.match(first.join('\n'), /❌ failed/);
    const second = [];
    assert.equal(await main(['coldread', '.lore', '--page', 'lib/a.js'], { cwd: root, backend: bad, out: s => second.push(s), err: s => second.push(s) }), 1);
    assert.match(second.join('\n'), /❌ blocked：/);
    assert.match(second.join('\n'), /处置：blocked —— 连续 2 次失败，停下来等人（coldReader\.enforce=true/);
    assert.equal(readColdGates(lore).pages['lib/a.js'].cold_reader.status, 'blocked');

    const good = fakeColdReader({ recap: '它只负责记录。', confusing: [], analogyRisk: 'none' });
    const third = [];
    assert.equal(await main(['coldread', '.lore', '--page', 'lib/a.js'], { cwd: root, backend: good, out: s => third.push(s), err: s => third.push(s) }), 0);
    const gates = readColdGates(lore);
    assert.equal(gates.pages['lib/a.js'].cold_reader, 'pass');
    assert.equal(gates.pages['lib/a.js'].failures, 0);
    assert.equal(gates.pages['lib/a.js'].blocked, false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('coldread --home：首页切片 = HOME.md + 路线前 3 步摘要；词表按这几页合并；写 pages.HOME', async () => {
  const { root, lore } = coldRepo();
  try {
    const backend = fakeColdReader({ recap: '原子就是最小的记录，先读入口再顺依赖走。', confusing: [], analogyRisk: 'none' });
    const sink = [];
    const code = await main(['coldread', '.lore', '--home'], { cwd: root, backend, out: s => sink.push(s), err: s => sink.push(s) });
    const text = sink.join('\n');
    assert.equal(code, 0, text);
    assert.match(text, /\[1\/1\] HOME · 首页（路线前 3 步）/);
    assert.match(text, /复述：原子就是最小的记录/);
    assert.match(text, /✅ pass/);
    const prompt = backend.calls[0];
    assert.match(prompt, /## 读者能看到的首页/);
    assert.match(prompt, /- 一句话：从地图读起/);
    assert.match(prompt, /1\. lib\/a\.js.*记录最小事实/);
    assert.match(prompt, /3\. lib\/c\.js.*统计每次调用/);
    assert.doesNotMatch(prompt, /lib\/d\.js/);                 // 只取路线前 3 步
    const gates = readColdGates(lore);
    assert.equal(gates.pages.HOME.cold_reader, 'pass');

    // 首页词表 = HOME + 前 3 步各页：YAML（lib/d.js，不在前 3 步）算「术语表之外」→ failed（默认档仍不阻断）
    const red = fakeColdReader({ recap: 'YAML 配置写在这里。', confusing: [], analogyRisk: 'none' });
    const sink2 = [];
    const code2 = await main(['coldread', '.lore', '--home'], { cwd: root, backend: red, out: s => sink2.push(s), err: s => sink2.push(s) });
    assert.equal(code2, 0, sink2.join('\n'));
    assert.match(sink2.join('\n'), /❌ failed：复述冒出本页术语表之外的词：YAML/);
    assert.equal(readColdGates(lore).pages.HOME.cold_reader.status, 'failed');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('coldread 缺省：路线前 3 步各跑一次；--max 2 只跑前 2 步', async () => {
  const { root, lore } = coldRepo();
  try {
    const backend = fakeColdQueue([
      { recap: '原子是一条最小的记录。', confusing: [], analogyRisk: 'none' },
      { recap: '它把记录合成一本。', confusing: [], analogyRisk: 'none' },
      { recap: '它统计每次调用的开销。', confusing: [], analogyRisk: 'none' },
    ]);
    const sink = [];
    const code = await main(['coldread', '.lore'], { cwd: root, backend, out: s => sink.push(s), err: s => sink.push(s) });
    const text = sink.join('\n');
    assert.equal(code, 0, text);
    assert.match(text, /\[1\/3\] lib\/a\.js/);
    assert.match(text, /\[3\/3\] lib\/c\.js/);
    assert.equal(backend.calls.length, 3);
    const gates = readColdGates(lore);
    assert.equal(gates.pages['lib/a.js'].cold_reader, 'pass');
    assert.equal(gates.pages['lib/b.js'].cold_reader, 'pass');
    assert.equal(gates.pages['lib/c.js'].cold_reader, 'pass');
    assert.equal(gates.pages['lib/d.js'], undefined);             // 第 4 步不跑

    const backend2 = fakeColdQueue([
      { recap: '原子是一条最小的记录。', confusing: [], analogyRisk: 'none' },
      { recap: '它把记录合成一本。', confusing: [], analogyRisk: 'none' },
    ]);
    const sink2 = [];
    const code2 = await main(['coldread', '.lore', '--max', '2'], { cwd: root, backend: backend2, out: s => sink2.push(s), err: s => sink2.push(s) });
    assert.equal(code2, 0, sink2.join('\n'));
    assert.equal(backend2.calls.length, 2);
    assert.match(sink2.join('\n'), /\[2\/2\] lib\/b\.js/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('coldread 错误路径：缺页 / --page 与 --home 互斥 / --max 非正整数 / 未 init / 缺 map / 缺后端', async () => {
  const { root, lore } = coldRepo();
  const bare = tmp();
  const noMap = tmp();
  try {
    const sink = [];
    const notFound = await main(['coldread', '.lore', '--page', 'lib/missing.js'], { cwd: root, backend: fakeColdReader({ recap: 'x', confusing: [], analogyRisk: 'none' }), out: s => sink.push(s), err: s => sink.push(s) });
    assert.equal(notFound, 1);
    assert.match(sink.join('\n'), /page "lib\/missing\.js" not found under/);
    assert.equal(existsSync(join(lore, '.state', 'gates.json')), false);   // 解析失败不写半批

    const both = [];
    assert.equal(await main(['coldread', '.lore', '--page', 'lib/a.js', '--home'], { cwd: root, out: s => both.push(s), err: s => both.push(s) }), 1);
    assert.match(both.join('\n'), /--page and --home are mutually exclusive/);

    const badMax = [];
    assert.equal(await main(['coldread', '.lore', '--max', '0'], { cwd: root, out: s => badMax.push(s), err: s => badMax.push(s) }), 1);
    assert.match(badMax.join('\n'), /--max requires a positive integer/);

    const noInit = [];
    assert.equal(await main(['coldread', '.lore'], { cwd: bare, out: s => noInit.push(s), err: s => noInit.push(s) }), 1);
    assert.match(noInit.join('\n'), /no \.lore at/);
    assert.equal(existsSync(loreOf(bare)), false);

    mkdirSync(loreOf(noMap), { recursive: true });
    const missingMap = [];
    assert.equal(await main(['coldread', '.lore'], { cwd: noMap, out: s => missingMap.push(s), err: s => missingMap.push(s) }), 1);
    assert.match(missingMap.join('\n'), /map\.json missing/);

    const noBackend = [];
    assert.equal(await main(['coldread', '.lore'], { cwd: root, resolveBackends: async () => [], out: s => noBackend.push(s), err: s => noBackend.push(s) }), 1);
    assert.match(noBackend.join('\n'), /no writer backend available/);

    rmSync(join(lore, 'wiki', 'HOME.md'));
    const noHome = [];
    assert.equal(await main(['coldread', '.lore', '--home'], { cwd: root, backend: fakeColdReader({ recap: 'x', confusing: [], analogyRisk: 'none' }), out: s => noHome.push(s), err: s => noHome.push(s) }), 1);
    assert.match(noHome.join('\n'), /HOME page missing/);
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(bare, { recursive: true, force: true });
    rmSync(noMap, { recursive: true, force: true });
  }
});
