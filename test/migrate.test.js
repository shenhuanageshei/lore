// test/migrate.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { readMigrations, appendMigration, alignShell, SHELL_FILES, alignHookStub, renderHookStub, HOOK_MARKER, alignResidentAssets, mcpJsArg, alignConfig, CONFIG_BLOCKS, alignGitignore, alignGitattributes, GITIGNORE_LINES, STALE_GITIGNORE_LINES, alignAssets } from '../lib/migrate.js';
import { renderConfigYaml, init } from '../lib/init.js';
import { finalizeSync } from '../lib/sync.js';

function tmp() { return mkdtempSync(join(tmpdir(), 'lore-mig-')); }

const OLD_CONFIG = `# old config
axes:
  component:
    discover: auto
    code_roots: [src]
`;

test('migrations: 缺文件/坏 JSON → 空 Set；append → 读回；幂等', () => {
  const st = tmp();
  try {
    assert.equal(readMigrations(st).size, 0);
    writeFileSync(join(st, 'migrations.json'), '{broken');
    assert.equal(readMigrations(st).size, 0);
    appendMigration(st, 'config:axes.docs');
    appendMigration(st, 'config:axes.docs');           // 重复 append 幂等
    appendMigration(st, 'resident:install');
    const s = readMigrations(st);
    assert.deepEqual([...s].sort(), ['config:axes.docs', 'resident:install']);
  } finally { rmSync(st, { recursive: true, force: true }); }
});

// 计划 §7.16.5（t-41 / 台账 N）：appendMigration 改 tmp + rename 原子写。
// 断言：内容正确（含既有格式）、目录里无残留 tmp、同 id 幂等。
test('appendMigration: 原子写（tmp + rename）——内容正确、不留 tmp、同 id 幂等', () => {
  const st = tmp();
  try {
    appendMigration(st, 'shell:index.html');
    assert.deepEqual(
      JSON.parse(readFileSync(join(st, 'migrations.json'), 'utf8')),
      { applied: ['shell:index.html'] },
    );
    assert.deepEqual(readdirSync(st).filter(name => name.includes('tmp')), [], '写完不许留 tmp 文件');
    appendMigration(st, 'shell:index.html');           // 同 id 幂等，不重复
    appendMigration(st, 'hook-stub');
    assert.deepEqual([...readMigrations(st)].sort(), ['hook-stub', 'shell:index.html']);
    assert.deepEqual(readdirSync(st).filter(name => name.includes('tmp')), [], '重复追加也不留 tmp');
    // 落盘格式与旧实现逐字一致（2 空格缩进 + 尾部换行）：既有读方与 git diff 的期望不破
    assert.equal(
      readFileSync(join(st, 'migrations.json'), 'utf8'),
      JSON.stringify({ applied: ['shell:index.html', 'hook-stub'] }, null, 2) + '\n',
    );
  } finally { rmSync(st, { recursive: true, force: true }); }
});

test('alignShell: 目标缺 → installed；内容同 → 零动作；stale → refreshed；引擎缺文件 → 跳过', () => {
  const eng = tmp(); const lore = tmp();
  try {
    writeFileSync(join(eng, 'index.html'), '<html>v2</html>');
    writeFileSync(join(eng, 'shell.mjs'), 'export const v = 2;');
    const a1 = alignShell(eng, lore);
    assert.deepEqual(a1.map(x => x.action), ['installed', 'installed']);
    assert.equal(readFileSync(join(lore, 'site', 'shell.mjs'), 'utf8'), 'export const v = 2;');
    assert.deepEqual(alignShell(eng, lore), []);        // 幂等
    writeFileSync(join(lore, 'site', 'shell.mjs'), 'export const v = 1;');   // stale
    const a2 = alignShell(eng, lore);
    assert.deepEqual(a2, [{ asset: 'shell:shell.mjs', action: 'refreshed' }]);
    assert.equal(readFileSync(join(lore, 'site', 'shell.mjs'), 'utf8'), 'export const v = 2;');
  } finally { rmSync(eng, { recursive: true, force: true }); rmSync(lore, { recursive: true, force: true }); }
});

test('alignShell: site/assets/ 递归同构拷到 .lore/site/assets/（内置插画库随壳一起迁移）', () => {
  const eng = tmp(); const lore = tmp();
  try {
    writeFileSync(join(eng, 'index.html'), '<html/>');
    writeFileSync(join(eng, 'shell.mjs'), 'export const v = 2;');
    const srcDir = join(eng, 'assets', 'illustrations');
    mkdirSync(srcDir, { recursive: true });
    const names = ['ledger', 'pipe', 'clock'];
    for (const n of names) writeFileSync(join(srcDir, n + '.svg'), '<svg viewBox="0 0 120 120" stroke="currentColor"></svg>\n');
    const a1 = alignShell(eng, lore);
    assert.deepEqual(a1.map(x => x.asset), [
      'shell:index.html', 'shell:shell.mjs',
      'shell:assets/illustrations/clock.svg', 'shell:assets/illustrations/ledger.svg', 'shell:assets/illustrations/pipe.svg',
    ]);
    for (const n of names) {
      const dst = join(lore, 'site', 'assets', 'illustrations', n + '.svg');
      assert.equal(existsSync(dst), true, n + ' 必须落到 .lore/site/assets/illustrations/（同构路径）');
      assert.equal(readFileSync(dst, 'utf8'), readFileSync(join(srcDir, n + '.svg'), 'utf8'));
    }
    assert.deepEqual(alignShell(eng, lore), []);                       // 幂等：内容一致 → 零动作
    writeFileSync(join(srcDir, 'ledger.svg'), '<svg v="2"></svg>\n');  // 单张改 → 只刷那一张
    assert.deepEqual(alignShell(eng, lore), [{ asset: 'shell:assets/illustrations/ledger.svg', action: 'refreshed' }]);
    assert.equal(readFileSync(join(lore, 'site', 'assets', 'illustrations', 'ledger.svg'), 'utf8'), '<svg v="2"></svg>\n');
  } finally { rmSync(eng, { recursive: true, force: true }); rmSync(lore, { recursive: true, force: true }); }
});

test('alignShell: 源端删掉的目录资产在 .lore/site/assets/ 里同步删除（记 removed，清空目录），不留残留', () => {
  const eng = tmp(); const lore = tmp();
  try {
    writeFileSync(join(eng, 'index.html'), '<html/>');
    writeFileSync(join(eng, 'shell.mjs'), 'export const v = 2;');
    const illDir = join(eng, 'assets', 'illustrations');
    const notesDir = join(eng, 'assets', 'notes');
    mkdirSync(illDir, { recursive: true });
    mkdirSync(notesDir, { recursive: true });
    writeFileSync(join(illDir, 'ledger.svg'), '<svg id="ledger"></svg>\n');
    writeFileSync(join(illDir, 'pipe.svg'), '<svg id="pipe"></svg>\n');
    writeFileSync(join(notesDir, 'keep.txt'), 'keep\n');
    alignShell(eng, lore);
    assert.equal(existsSync(join(lore, 'site', 'assets', 'illustrations', 'pipe.svg')), true);

    // 源端删掉一张图 → 目标端同步删除（收敛型：只增不减等于永远留着引擎已删除的资产）
    rmSync(join(illDir, 'pipe.svg'));
    const removed = alignShell(eng, lore);
    assert.deepEqual(removed, [{ asset: 'shell:assets/illustrations/pipe.svg', action: 'removed' }]);
    assert.equal(existsSync(join(lore, 'site', 'assets', 'illustrations', 'pipe.svg')), false);
    assert.equal(existsSync(join(lore, 'site', 'assets', 'illustrations', 'ledger.svg')), true, '没被删的文件原样留着');
    assert.equal(existsSync(join(lore, 'site', 'assets', 'notes', 'keep.txt')), true);
    assert.deepEqual(alignShell(eng, lore), []);                       // 幂等：删完即零动作

    // 源端整个删掉 illustrations/ → 目标端连文件带空目录一起收拾，别留空壳
    rmSync(illDir, { recursive: true, force: true });
    const gone = alignShell(eng, lore);
    assert.deepEqual(gone, [{ asset: 'shell:assets/illustrations/ledger.svg', action: 'removed' }]);
    assert.equal(existsSync(join(lore, 'site', 'assets', 'illustrations')), false, '空目录也要清掉');
    assert.equal(existsSync(join(lore, 'site', 'assets', 'notes', 'keep.txt')), true, '无关子树不碰');
  } finally { rmSync(eng, { recursive: true, force: true }); rmSync(lore, { recursive: true, force: true }); }
});

test('alignShell: 引擎没有 assets 目录 → 跳过不报错（兼容测试夹具 / 旧引擎）', () => {
  const eng = tmp(); const lore = tmp();
  try {
    writeFileSync(join(eng, 'index.html'), '<html/>');
    assert.deepEqual(alignShell(eng, lore), [{ asset: 'shell:index.html', action: 'installed' }]);
    assert.equal(existsSync(join(lore, 'site', 'assets')), false);
  } finally { rmSync(eng, { recursive: true, force: true }); rmSync(lore, { recursive: true, force: true }); }
});

test('alignShell: 本仓真跑 —— 迁移后 .lore/site/assets/illustrations/ 下 12 个 svg 与源逐字节一致', () => {
  const repoSite = fileURLToPath(new URL('../site/', import.meta.url));
  const lore = tmp();
  try {
    alignShell(repoSite, lore);
    const srcDir = join(repoSite, 'assets', 'illustrations');
    const names = readdirSync(srcDir).filter(f => f.endsWith('.svg')).sort();
    assert.equal(names.length, 12);
    for (const f of names) {
      const dst = join(lore, 'site', 'assets', 'illustrations', f);
      assert.equal(existsSync(dst), true, f + ' 必须随迁移落到 .lore/site/assets/illustrations/（外部仓拿得到）');
      assert.equal(readFileSync(dst, 'utf8'), readFileSync(join(srcDir, f), 'utf8'), f + ' 内容与源一致');
    }
  } finally { rmSync(lore, { recursive: true, force: true }); }
});

test('alignHookStub: absent → installed；老内容含 MARKER → refreshed；一致 → present；foreign → foreign 不碰', () => {
  const root = tmp();
  try {
    execFileSync('git', ['init', '-q'], { cwd: root });
    // 默认（finalize 语义）absent → 不装；install:true（init 语义）→ 装
    assert.equal(alignHookStub(root, 'D:/engine/lib/hook.js', '').status, 'absent');
    assert.equal(existsSync(join(root, '.git', 'hooks', 'post-commit')), false);
    const r1 = alignHookStub(root, 'D:/engine/lib/hook.js', 'journal:\n  hook: true\n', { install: true });
    assert.equal(r1.status, 'installed');
    const hookPath = join(root, '.git', 'hooks', 'post-commit');
    assert.match(readFileSync(hookPath, 'utf8'), /D:\/engine\/lib\/hook\.js/);
    assert.equal(alignHookStub(root, 'D:/engine/lib/hook.js', '').status, 'present');     // 幂等
    const r2 = alignHookStub(root, 'D:/engine2/lib/hook.js', '');                          // 引擎挪位置
    assert.equal(r2.status, 'refreshed');
    assert.match(readFileSync(hookPath, 'utf8'), /D:\/engine2\/lib\/hook\.js/);
    writeFileSync(hookPath, '#!/bin/sh\necho mine\n');                                     // foreign
    assert.equal(alignHookStub(root, 'D:/engine/lib/hook.js', '').status, 'foreign');
    assert.match(readFileSync(hookPath, 'utf8'), /echo mine/);                             // 未被碰
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('alignHookStub: 桩里传 init 时的 repoRoot 绝对路径（不猜 git toplevel）', () => {
  // 场景：/lore:init 跑在 git 仓库的**子目录**里 → .lore/ 在子目录，但 `git rev-parse
  // --show-toplevel` 指到主仓根。若桩在运行时猜 git 根，hook 就把原子写到**另一个 .lore/**
  // 里，而 wiki 读的是子目录那份 → 决策史永远是空的（捕获没断，但页面读不到）。
  //
  // 2026-10-20 实测（threat-intel）：747 条原子全写在主仓根，wiki 一条也读不到——
  // 页面上的「决策史」只有 2 条，而真相全在隔壁目录躺着。
  const root = tmp();
  try {
    execFileSync('git', ['init', '-q'], { cwd: root });
    const sub = join(root, 'sub', 'proj');
    mkdirSync(sub, { recursive: true });
    const r = alignHookStub(sub, 'D:/engine/lib/hook.js', 'journal:\n  hook: true\n', { install: true });
    assert.equal(r.status, 'installed');
    const stub = readFileSync(join(root, '.git', 'hooks', 'post-commit'), 'utf8');
    assert.doesNotMatch(stub, /git rev-parse --show-toplevel/, '桩不得在运行时猜 git 根（子目录 init 时会写错 .lore）');
    const subForward = sub.replace(/\\/g, '/');
    assert.ok(stub.includes(subForward), '桩必须含 repoRoot 绝对路径（forward-slash）：' + subForward);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('alignResidentAssets: 首装 AGENTS.md + .mcp.json（都记 applied）；幂等；引擎挪位置 → refreshed', () => {
  const root = tmp();
  try {
    const lore = join(root, '.lore');
    mkdirSync(join(lore, '.state'), { recursive: true });
    const applied = new Set();
    const rec = id => applied.add(id);
    // 引擎在 repo 内 → 相对路径
    const a1 = alignResidentAssets(root, lore, join(root, 'lib', 'mcp.js'), applied, rec);
    assert.ok(a1.some(x => x.asset === 'agents-md' && x.action === 'installed'));
    assert.ok(a1.some(x => x.asset === 'mcp-json' && x.action === 'installed'));
    assert.ok(applied.has('resident:install:AGENTS.md'));
    assert.ok(applied.has('resident:install:mcp-json'));
    assert.match(readFileSync(join(root, 'AGENTS.md'), 'utf8'), /LORE_RESIDENT:START/);
    assert.equal(existsSync(join(root, 'CLAUDE.md')), false);              // 多宿主已砍
    const mcp1 = JSON.parse(readFileSync(join(root, '.mcp.json'), 'utf8'));
    assert.deepEqual(mcp1.mcpServers.lore.args, ['./lib/mcp.js']);         // 相对路径（规格 §14）
    // 幂等：再跑零动作（节在 → refresh 无内容变化；条目路径同 → 不动）
    assert.deepEqual(alignResidentAssets(root, lore, join(root, 'lib', 'mcp.js'), applied, rec), []);
    // 引擎挪位置（repo 外）→ mcp-json refreshed + 绝对路径
    const a2 = alignResidentAssets(root, lore, 'D:/engine2/lib/mcp.js', applied, rec);
    assert.deepEqual(a2, [{ asset: 'mcp-json', action: 'refreshed' }]);
    const mcp2 = JSON.parse(readFileSync(join(root, '.mcp.json'), 'utf8'));
    assert.deepEqual(mcp2.mcpServers.lore.args, ['D:/engine2/lib/mcp.js']);
    // 用户删节 + 删条目，applied 已记 → 不复活
    rmSync(join(root, 'AGENTS.md'));
    writeFileSync(join(root, '.mcp.json'), JSON.stringify({ mcpServers: { other: { command: 'x' } } }));
    assert.deepEqual(alignResidentAssets(root, lore, 'D:/engine2/lib/mcp.js', applied, rec), []);
    assert.equal(existsSync(join(root, 'AGENTS.md')), false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// 2026-12-09 评审 #5（数据丢失级）：.mcp.json **存在但解析不了**时必须整段跳过。
// mergeMcpConfig 内部是 `catch { cfg = {} }`——让它跑就会把整份文件重写成「只有 lore 条目」，
// 用户其它 server 与注释全丢。「文件不存在」（可创建）与「存在但不可解析」（绝不动）必须分开。
test('alignResidentAssets: 存在但不可解析的 .mcp.json → 零写盘（字节不变）+ report.managed 说明跳过原因', () => {
  const root = tmp();
  try {
    const lore = join(root, '.lore');
    mkdirSync(join(lore, '.state'), { recursive: true });
    const broken = '{\n  // 用户注释：JSONC 不是 JSON\n  "mcpServers": { "other": { "command": "x" } }\n';
    writeFileSync(join(root, '.mcp.json'), broken);
    const applied = new Set();
    const rec = id => applied.add(id);
    const report = {};
    const actions = alignResidentAssets(root, lore, join(root, 'lib', 'mcp.js'), applied, rec, { report });
    assert.equal(readFileSync(join(root, '.mcp.json'), 'utf8'), broken, '不可解析的 .mcp.json 必须逐字节不变（绝不覆盖）');
    assert.deepEqual(report.managed, { skipped: ['.mcp.json'], reason: 'unparsable' });
    assert.ok(!actions.some(x => x.asset === 'mcp-json'), '没写盘就不该有 mcp-json 动作');
    assert.equal(applied.has('resident:install:mcp-json'), false, '跳过不算「已覆盖」，不记 applied');

    // 顶层不是对象（数组 / null / 标量）同样按不可解析处置：不是一份可合并的配置，
    // 当成空配置去覆盖 = 同一种数据丢失。
    writeFileSync(join(root, '.mcp.json'), '[]');
    const report2 = {};
    alignResidentAssets(root, lore, join(root, 'lib', 'mcp.js'), applied, rec, { report: report2 });
    assert.equal(readFileSync(join(root, '.mcp.json'), 'utf8'), '[]');
    assert.deepEqual(report2.managed, { skipped: ['.mcp.json'], reason: 'unparsable' });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('mcpJsArg: repo 内 → ./相对；repo 外 → 绝对（forward slash）', () => {
  const root = tmp();
  try {
    assert.equal(mcpJsArg(root, join(root, 'lib', 'mcp.js')), './lib/mcp.js');
    assert.equal(mcpJsArg(root, 'D:/engine/lib/mcp.js'), 'D:/engine/lib/mcp.js');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('alignResidentAssets: AGENTS.md 节文案/stats 过期 → refreshed（节在就刷，不新建 CLAUDE.md）', () => {
  const root = tmp();
  try {
    const lore = join(root, '.lore');
    mkdirSync(join(lore, 'wiki'), { recursive: true });
    const applied = new Set(['resident:install:AGENTS.md']);
    writeFileSync(join(root, 'AGENTS.md'),
      '<!-- LORE_RESIDENT:START -->\nold body\n<!-- LORE_RESIDENT:END -->\n');
    const a = alignResidentAssets(root, lore, join(root, 'lib', 'mcp.js'), applied, () => {});
    assert.ok(a.some(x => x.asset === 'agents-md' && x.action === 'refreshed'));
    assert.doesNotMatch(readFileSync(join(root, 'AGENTS.md'), 'utf8'), /old body/);
    assert.equal(existsSync(join(root, 'CLAUDE.md')), false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('alignResidentAssets: 已有的无标记 AGENTS.md 不追加（用户文件尊重）', () => {
  const root = tmp();
  try {
    const lore = join(root, '.lore');
    mkdirSync(join(lore, '.state'), { recursive: true });
    writeFileSync(join(root, 'AGENTS.md'), '# 用户自己的 AGENTS.md\n');
    const applied = new Set(['resident:install:AGENTS.md', 'resident:install:mcp-json']);
    const actions = alignResidentAssets(root, lore, join(root, 'lib', 'mcp.js'), applied, () => {});
    assert.deepEqual(actions, []);
    assert.equal(readFileSync(join(root, 'AGENTS.md'), 'utf8'), '# 用户自己的 AGENTS.md\n');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('alignConfig: 老 config 补全缺失块 —— 顶层 append + axes 二级锚定插入；已有行逐字节不变', () => {
  const lore = tmp();
  try {
    writeFileSync(join(lore, 'config.yml'), OLD_CONFIG);
    const applied = new Set(); const rec = id => applied.add(id);
    const actions = alignConfig(lore, applied, rec);
    const text = readFileSync(join(lore, 'config.yml'), 'utf8');
    assert.ok(text.startsWith(OLD_CONFIG.trimEnd()));                  // 已有行原样开头
    assert.match(text, /^journal:/m);                                   // 顶层补上
    assert.match(text, /^# resident: true/m);                           // 可发现性注释块
    assert.match(text, /^  docs:/m);                                    // axes 二级补上
    assert.doesNotMatch(text, /^language:/m);                           // language 块已删
    assert.doesNotMatch(text, /^  flow:/m);                             // theme / flow 轴已删
    assert.doesNotMatch(text, /^  theme:/m);
    // 二级块插在 axes 块内（component 之后、下一个顶层键之前）
    assert.ok(text.indexOf('  docs:') > text.indexOf('  component:'));
    assert.ok(applied.has('config:axes.docs') && applied.has('config:journal'));
    assert.ok(actions.length >= 3);
    // 幂等：再跑零动作
    assert.deepEqual(alignConfig(lore, applied, rec), []);
  } finally { rmSync(lore, { recursive: true, force: true }); }
});

test('alignConfig: 删块且 applied → 不复活；fresh 模板 → 零动作；axes 锚缺 → 二级 skip 不记；无 config → 零动作', () => {
  const lore = tmp();
  try {
    // fresh 模板零动作（renderConfigYaml 含全部块）
    writeFileSync(join(lore, 'config.yml'), renderConfigYaml(['lib']));
    assert.deepEqual(alignConfig(lore, new Set(), () => {}), []);
    // 删块 + applied → 不复活
    writeFileSync(join(lore, 'config.yml'), OLD_CONFIG);
    const applied = new Set(CONFIG_BLOCKS.map(b => b.id));
    assert.deepEqual(alignConfig(lore, applied, () => {}), []);
    assert.doesNotMatch(readFileSync(join(lore, 'config.yml'), 'utf8'), /^journal:/m);
    // axes 锚缺 → 二级 skip 且不记 applied
    writeFileSync(join(lore, 'config.yml'), '# bare\n');
    const ap2 = new Set(); const recd = [];
    alignConfig(lore, ap2, id => { ap2.add(id); recd.push(id); });
    assert.ok(!recd.includes('config:axes.docs'));                      // 二级没记
    assert.ok(recd.includes('config:journal'));                         // 顶层照补
    // 无 config.yml → 不是迁移场景
    const lore2 = tmp();
    try { assert.deepEqual(alignConfig(lore2, new Set(), () => {}), []); }
    finally { rmSync(lore2, { recursive: true, force: true }); }
  } finally { rmSync(lore, { recursive: true, force: true }); }
});

test('alignConfig: 缺 docs 轴 + repo 有 docs/ → 补可用真 glob（migrate 缺口修复，非注释默认）', () => {
  const root = mkdtempSync(join(tmpdir(), 'lore-migdocs-'));
  try {
    const lore = join(root, '.lore');
    mkdirSync(lore, { recursive: true });
    writeFileSync(join(lore, 'config.yml'), 'axes:\n  component:\n    code_roots: [src]\n');
    mkdirSync(join(root, 'docs'), { recursive: true });
    for (const f of ['a.md', 'b.md', 'c.md']) writeFileSync(join(root, 'docs', f), '# d');
    const applied = new Set();
    alignConfig(lore, applied, id => applied.add(id));
    const t = readFileSync(join(lore, 'config.yml'), 'utf8');
    assert.match(t, /docs_glob: docs\/\*\*\/\*\.md/);                  // 可用真 glob
    assert.match(t, /sources: \[docs/);                                // 真 sources（非注释 #）
    assert.doesNotMatch(t, /#\s*docs_glob/);                           // 不是注释默认
    assert.ok(applied.has('config:axes.docs'));
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('alignConfig: CRLF config 保持行尾风格，已有行不变', () => {
  const lore = tmp();
  try {
    const crlf = OLD_CONFIG.replace(/\n/g, '\r\n');
    writeFileSync(join(lore, 'config.yml'), crlf);
    alignConfig(lore, new Set(), () => {});
    const text = readFileSync(join(lore, 'config.yml'), 'utf8');
    assert.ok(text.startsWith(crlf.trimEnd()));
    assert.equal(text.split('\r\n').length > 10, true);                 // 新增行也是 CRLF
    assert.doesNotMatch(text, /[^\r]\n  docs:/);                        // docs 块首行不是孤 LF
    // 整档无孤 LF：axes 二级块的**每一行**（不止首行）都必须跟随仓库行尾——
    // 早先 axes 分支漏了 .replace(/\n/g, eol)，模板的后续行会写成 LF（2026-12-09 评审 #6）。
    assert.doesNotMatch(text, /[^\r]\n/, 'CRLF 仓库的整档不得出现孤 LF 行尾');
  } finally { rmSync(lore, { recursive: true, force: true }); }
});

test('renderConfigYaml: 从 CONFIG_BLOCKS 拼装 —— 含全部块 + 动态 code_roots', () => {
  const yaml = renderConfigYaml(['m1', 'm2']);
  assert.match(yaml, /code_roots: \[m1, m2\]/);
  for (const b of CONFIG_BLOCKS) {
    const probe = b.key ? new RegExp(`^(#\\s*)?\\s*${b.key}:`, 'm') : /^# resident: true/m;
    assert.match(yaml, probe, `block ${b.id} missing from template`);
  }
});

test('alignGitignore: 补缺行（含 cache / per-human 边界）+ 已有行保留 + 幂等 + 删行 applied 不复活', () => {
  const root = tmp();
  try {
    writeFileSync(join(root, '.gitignore'), 'node_modules/\n.lore/.state/\n');
    const applied = new Set(); const rec = id => applied.add(id);
    const a1 = alignGitignore(root, applied, rec);
    assert.equal(a1.length, 3);                                          // cache + site + human（.state 已在）
    const txt = readFileSync(join(root, '.gitignore'), 'utf8');
    assert.match(txt, /^node_modules\/$/m);                              // 已有行保留
    for (const l of GITIGNORE_LINES) assert.ok(txt.split(/\r?\n/).some(x => x.trim() === l));
    assert.deepEqual(alignGitignore(root, applied, rec), []);            // 幂等
    // 用户删 cache 行 → applied → 不复活
    writeFileSync(join(root, '.gitignore'), txt.split('\n').filter(l => l !== '.lore/cache/').join('\n'));
    assert.deepEqual(alignGitignore(root, applied, rec), []);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('alignGitignore: CRLF 的 .gitignore 删行 / 补行都保持 CRLF（不把整档改写成 LF）', () => {
  const root = tmp();
  try {
    const crlf = 'node_modules/\r\n.lore/wiki/\r\n.lore/.state/\r\n';
    writeFileSync(join(root, '.gitignore'), crlf);
    const applied = new Set(); const rec = id => applied.add(id);
    const a1 = alignGitignore(root, applied, rec);
    assert.ok(a1.some(x => x.asset === 'gitignore:.lore/wiki/' && x.action === 'removed'));
    assert.ok(a1.some(x => x.asset === 'gitignore:.lore/cache/' && x.action === 'appended'));
    const txt = readFileSync(join(root, '.gitignore'), 'utf8');
    assert.doesNotMatch(txt, /^\.lore\/wiki\/$/m);                    // 旧行删掉
    assert.match(txt, /^node_modules\/\r$/m);                          // 已有行仍是 CRLF
    for (const l of GITIGNORE_LINES) {
      assert.ok(txt.split('\r\n').includes(l), l + ' 必须是 CRLF 行');
      assert.ok(txt.split('\r\n').some(line => line === l));
    }
    assert.equal(/[^\r]\n/.test(txt), false, '整档不得出现孤 LF 行尾（否则 git 把每行都算改动）');
    assert.deepEqual(alignGitignore(root, applied, rec), []);           // 幂等
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('alignGitignore: 已存在的 .lore/wiki/ 行被主动删除；不含则永不再出现（2026-12-04 P1 评审）', () => {
  const root = tmp();
  try {
    writeFileSync(join(root, '.gitignore'), 'node_modules/\n.lore/wiki/\n.lore/.state/\n');
    const applied = new Set(); const rec = id => applied.add(id);
    const a1 = alignGitignore(root, applied, rec);
    assert.ok(a1.some(x => x.asset === 'gitignore:.lore/wiki/' && x.action === 'removed'));
    assert.equal(GITIGNORE_LINES.includes('.lore/wiki/'), false);
    assert.deepEqual(STALE_GITIGNORE_LINES, ['.lore/wiki/']);
    const txt = readFileSync(join(root, '.gitignore'), 'utf8');
    assert.doesNotMatch(txt, /^\.lore\/wiki\/$/m);                       // 旧忽略行消失
    assert.match(txt, /^node_modules\/$/m);                              // 其它行原样保留
    for (const l of GITIGNORE_LINES) assert.ok(txt.split(/\r?\n/).includes(l));
    assert.deepEqual(alignGitignore(root, applied, rec), []);            // 幂等 + 不复活

    // 不含该行的 .gitignore → 永远不会被加回
    const root2 = tmp();
    try {
      writeFileSync(join(root2, '.gitignore'), 'node_modules/\n');
      const applied2 = new Set();
      alignGitignore(root2, applied2, id => applied2.add(id));
      assert.doesNotMatch(readFileSync(join(root2, '.gitignore'), 'utf8'), /\.lore\/wiki\//);
    } finally { rmSync(root2, { recursive: true, force: true }); }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('alignGitattributes: 缺文件创建 / 已有追加 / 幂等 / 删行 applied 不复活', () => {
  const root = tmp();
  try {
    const applied = new Set(); const rec = id => applied.add(id);
    const a1 = alignGitattributes(root, applied, rec);
    assert.deepEqual(a1, [{ asset: 'gitattributes', action: 'appended' }]);
    assert.match(readFileSync(join(root, '.gitattributes'), 'utf8'), /journal\/\*\*\/\*\.ndjson merge=union/);
    assert.deepEqual(alignGitattributes(root, applied, rec), []);
    writeFileSync(join(root, '.gitattributes'), '# emptied\n');
    assert.deepEqual(alignGitattributes(root, applied, rec), []);        // 不复活
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// 2026-12-09 评审 #8：appendLines 早先硬写 '\n'——CRLF 仓库里追加的行会变成孤 LF，
// git 把那一行标成「混合行尾」。eol 必须跟随原文件（文件不存在时用 '\n'）。
test('alignGitattributes: CRLF 的 .gitattributes 追加行也是 CRLF（不留孤 LF）', () => {
  const root = tmp();
  try {
    writeFileSync(join(root, '.gitattributes'), '*.md text eol=lf\r\n');
    const applied = new Set(); const rec = id => applied.add(id);
    const a = alignGitattributes(root, applied, rec);
    assert.deepEqual(a, [{ asset: 'gitattributes', action: 'appended' }]);
    const txt = readFileSync(join(root, '.gitattributes'), 'utf8');
    assert.ok(txt.includes('merge=union\r\n'), '追加行必须跟随原文件 CRLF');
    assert.equal(/[^\r]\n/.test(txt), false, '整档不得出现孤 LF 行尾');
    assert.deepEqual(alignGitattributes(root, applied, rec), []);            // 幂等
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// 2026-12-09 评审 #7：{ asset, action:'error' } 不带原因 = 诊断信息全丢，只剩「坏了」。
test('alignAssets: 单个资产失败 → error 动作带 reason（优先错误码，已 clip 截断）', () => {
  const root = tmp();
  const eng = tmp();
  try {
    const lore = join(root, '.lore');
    mkdirSync(lore, { recursive: true });
    writeFileSync(join(lore, 'config.yml'), 'axes:\n  component:\n    code_roots: [lib]\n');
    writeFileSync(join(eng, 'index.html'), '<html/>');
    // .lore/site 被一个**文件**占着 → alignShell 的 mkdirSync 必然失败（EEXIST / ENOTDIR）
    writeFileSync(join(lore, 'site'), 'not a directory');
    const actions = alignAssets(root, lore, {
      engineSiteDir: eng, hookJsPath: 'D:/e/hook.js', mcpJsPath: join(root, 'lib', 'mcp.js'),
    });
    const err = actions.find(x => x.asset === 'shell' && x.action === 'error');
    assert.ok(err, 'alignShell 失败必须被 guard 记成 error 动作：' + JSON.stringify(actions));
    assert.equal(typeof err.reason, 'string');
    assert.ok(err.reason.length > 0, 'error 动作必须带原因（诊断信息不能被吞）');
    assert.ok(err.reason.length <= 161, '原因用 clip 截断（≤160 + 省略号）：' + err.reason);
    assert.match(err.reason, /EEXIST|ENOTDIR|EPERM|EACCES/, '原因优先取错误码：' + err.reason);
  } finally { rmSync(root, { recursive: true, force: true }); rmSync(eng, { recursive: true, force: true }); }
});

test('alignAssets 集成: 全新 git repo 一把对齐全部资产；再跑零动作', () => {
  const root = tmp();
  try {
    execFileSync('git', ['init', '-q'], { cwd: root });
    const eng = tmp();
    try {
      writeFileSync(join(eng, 'index.html'), '<html/>');
      writeFileSync(join(eng, 'shell.mjs'), 'export const v = 1;');
      const lore = join(root, '.lore');
      mkdirSync(lore, { recursive: true });
      writeFileSync(join(lore, 'config.yml'), OLD_CONFIG);            // 老 config
      // installHook + residentInstall = init 语义：显式初始化时受管资产仍写（resident.refresh 只管 sync/finalize）
      const opts = { engineSiteDir: eng, hookJsPath: 'D:/e/hook.js', mcpJsPath: join(root, 'lib', 'mcp.js'), installHook: true, residentInstall: true };
      const a1 = alignAssets(root, lore, opts);
      const assets = a1.map(x => x.asset);
      assert.ok(assets.some(x => x.startsWith('shell:')));
      assert.ok(assets.includes('hook-stub'));
      assert.ok(assets.some(x => x.startsWith('config:+')));
      assert.ok(assets.some(x => x.startsWith('gitignore:')));
      assert.ok(assets.includes('gitattributes'));
      assert.ok(assets.includes('agents-md') && assets.includes('mcp-json'));
      assert.ok(!a1.some(x => x.action === 'error'));
      assert.deepEqual(alignAssets(root, lore, opts), []);            // 幂等
    } finally { rmSync(eng, { recursive: true, force: true }); }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('alignAssets: resident:false config → 不装 AGENTS.md/.mcp.json，其余照常', () => {
  const root = tmp();
  try {
    execFileSync('git', ['init', '-q'], { cwd: root });
    const lore = join(root, '.lore');
    mkdirSync(lore, { recursive: true });
    writeFileSync(join(lore, 'config.yml'), 'resident: false\n' + OLD_CONFIG);
    const eng = tmp();
    try {
      writeFileSync(join(eng, 'index.html'), '<html/>');
      const a = alignAssets(root, lore, { engineSiteDir: eng, hookJsPath: 'D:/e/hook.js', mcpJsPath: join(root, 'lib', 'mcp.js') });
      assert.ok(!a.some(x => x.asset === 'agents-md' || x.asset === 'mcp-json'));
      assert.equal(existsSync(join(root, 'AGENTS.md')), false);
      assert.ok(a.some(x => x.asset.startsWith('gitignore:')));
    } finally { rmSync(eng, { recursive: true, force: true }); }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('finalizeSync: 返回 migrate 动作数组，migrate 异常不挡 finalize', () => {
  const root = tmp();
  try {
    execFileSync('git', ['init', '-q'], { cwd: root });
    execFileSync('git', ['config', 'user.email', 't@t'], { cwd: root });
    execFileSync('git', ['config', 'user.name', 't'], { cwd: root });
    const lore = join(root, '.lore');
    for (const d of ['journal', 'wiki', '.state']) mkdirSync(join(lore, d), { recursive: true });
    writeFileSync(join(lore, 'config.yml'), renderConfigYaml(['lib']));
    execFileSync('git', ['add', '.'], { cwd: root });
    execFileSync('git', ['commit', '-qm', 'seed'], { cwd: root });
    const r = finalizeSync(lore, '2026-06-11T00:00:00Z');
    assert.ok(Array.isArray(r.migrate));
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// ---------------------------------------------------------------------------
// resident.refresh（2026-12-05 owner 裁决）：默认不刷新受管资产；显式 true 才刷新；init 不受开关影响
// ---------------------------------------------------------------------------
function residentFixture() {
  const root = tmp();
  execFileSync('git', ['init', '-q'], { cwd: root });
  const lore = join(root, '.lore');
  mkdirSync(join(lore, '.state'), { recursive: true });
  writeFileSync(join(lore, 'config.yml'), renderConfigYaml(['lib']));
  writeFileSync(join(lore, '.state', 'migrations.json'),
    JSON.stringify({ applied: ['resident:install:AGENTS.md', 'resident:install:mcp-json'] }, null, 2) + '\n');
  writeFileSync(join(root, 'AGENTS.md'), '<!-- LORE_RESIDENT:START -->\nold body\n<!-- LORE_RESIDENT:END -->\n');
  writeFileSync(join(root, '.mcp.json'),
    JSON.stringify({ mcpServers: { lore: { command: 'node', args: ['./stale.js'] } } }, null, 2) + '\n');
  return { root, lore };
}

test('alignResidentAssets: refresh:false → 零写入（内容不同也不改）+ report.managed 说明跳过原因', () => {
  const { root, lore } = residentFixture();
  try {
    const beforeAgents = readFileSync(join(root, 'AGENTS.md'), 'utf8');
    const beforeMcp = readFileSync(join(root, '.mcp.json'), 'utf8');
    const applied = new Set(['resident:install:AGENTS.md', 'resident:install:mcp-json']);
    const report = {};
    const actions = alignResidentAssets(root, lore, join(root, 'lib', 'mcp.js'), applied,
      () => { throw new Error('refresh:false 不得记录任何迁移'); }, { refresh: false, report });
    assert.deepEqual(actions, []);
    assert.equal(readFileSync(join(root, 'AGENTS.md'), 'utf8'), beforeAgents);   // 字节不变
    assert.equal(readFileSync(join(root, '.mcp.json'), 'utf8'), beforeMcp);
    assert.deepEqual(report.managed, { skipped: ['AGENTS.md', '.mcp.json'], reason: 'resident.refresh=false' });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('alignAssets: 默认 config（无 resident.refresh）→ 不刷新受管资产；refresh:true → 刷新', () => {
  const eng = tmp();
  try {
    // 默认：配置里只有注释形态 → refresh=false
    const a = residentFixture();
    try {
      const beforeAgents = readFileSync(join(a.root, 'AGENTS.md'), 'utf8');
      const beforeMcp = readFileSync(join(a.root, '.mcp.json'), 'utf8');
      const report = {};
      const actions = alignAssets(a.root, a.lore, {
        engineSiteDir: eng, hookJsPath: 'D:/e/hook.js', mcpJsPath: join(a.root, 'lib', 'mcp.js'), report,
      });
      assert.ok(!actions.some(x => x.asset === 'agents-md' || x.asset === 'mcp-json'));
      assert.equal(readFileSync(join(a.root, 'AGENTS.md'), 'utf8'), beforeAgents);
      assert.equal(readFileSync(join(a.root, '.mcp.json'), 'utf8'), beforeMcp);
      assert.deepEqual(report.managed, { skipped: ['AGENTS.md', '.mcp.json'], reason: 'resident.refresh=false' });
    } finally { rmSync(a.root, { recursive: true, force: true }); }

    // 显式开启：块形态 resident.refresh: true → 两个资产都刷新
    const b = residentFixture();
    try {
      writeFileSync(join(b.lore, 'config.yml'),
        readFileSync(join(b.lore, 'config.yml'), 'utf8') + '\nresident:\n  refresh: true\n');
      const actions = alignAssets(b.root, b.lore, {
        engineSiteDir: eng, hookJsPath: 'D:/e/hook.js', mcpJsPath: join(b.root, 'lib', 'mcp.js'),
      });
      assert.ok(actions.some(x => x.asset === 'agents-md' && x.action === 'refreshed'));
      assert.ok(actions.some(x => x.asset === 'mcp-json' && x.action === 'refreshed'));
      const agents = readFileSync(join(b.root, 'AGENTS.md'), 'utf8');
      assert.doesNotMatch(agents, /old body/);
      assert.match(agents, /个模块页/);
      assert.deepEqual(JSON.parse(readFileSync(join(b.root, '.mcp.json'), 'utf8')).mcpServers.lore.args, ['./lib/mcp.js']);
    } finally { rmSync(b.root, { recursive: true, force: true }); }
  } finally { rmSync(eng, { recursive: true, force: true }); }
});

test('alignAssets: 非法 resident.refresh 值 → 抛错（不被 guard 吞成 error 动作）', () => {
  const root = tmp();
  try {
    const lore = join(root, '.lore');
    mkdirSync(lore, { recursive: true });
    writeFileSync(join(lore, 'config.yml'), 'resident:\n  refresh: nope\naxes:\n  component:\n    code_roots: [lib]\n');
    assert.throws(() => alignAssets(root, lore, { hookJsPath: 'D:/e/hook.js', mcpJsPath: join(root, 'lib', 'mcp.js') }),
      /invalid resident\.refresh/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('init: 即使 resident.refresh:false 仍写一次 AGENTS.md/.mcp.json（显式初始化不受开关影响）', () => {
  const root = tmp();
  const eng = tmp();
  try {
    const lore = join(root, '.lore');
    mkdirSync(lore, { recursive: true });
    writeFileSync(join(lore, 'config.yml'), 'resident:\n  refresh: false\naxes:\n  component:\n    code_roots: [lib]\n');
    mkdirSync(join(root, 'lib'), { recursive: true });
    writeFileSync(join(root, 'lib', 'a.js'), 'export const a = 1;\n');
    const r = init({ repoRoot: root, srcSiteDir: eng, mcpJsPath: join(root, 'lib', 'mcp.js') });
    assert.match(readFileSync(join(root, 'AGENTS.md'), 'utf8'), /LORE_RESIDENT:START/);
    assert.deepEqual(JSON.parse(readFileSync(join(root, '.mcp.json'), 'utf8')).mcpServers.lore.args, ['./lib/mcp.js']);
    assert.equal(r.resident, true);
    assert.match(readFileSync(join(lore, 'config.yml'), 'utf8'), /refresh: false/);   // 用户配置原样保留
  } finally { rmSync(root, { recursive: true, force: true }); rmSync(eng, { recursive: true, force: true }); }
});

test('alignHookStub: journal hook:false → disabled 不装；非 git 目录 → no-git', () => {
  const root = tmp();
  try {
    execFileSync('git', ['init', '-q'], { cwd: root });
    assert.equal(alignHookStub(root, 'D:/e/hook.js', 'journal:\n  hook: false\n', { install: true }).status, 'disabled');
    assert.equal(existsSync(join(root, '.git', 'hooks', 'post-commit')), false);
    const plain = tmp();
    try { assert.equal(alignHookStub(plain, 'D:/e/hook.js', '').status, 'no-git'); }
    finally { rmSync(plain, { recursive: true, force: true }); }
  } finally { rmSync(root, { recursive: true, force: true }); }
});