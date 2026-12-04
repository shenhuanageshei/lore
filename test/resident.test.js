// test/resident.test.js —— P4b：多宿主已砍，resident 只写 AGENTS.md（CLAUDE.md 生成分支已删除）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { residentSection, installResident, refreshResident, removeResident, mergeMcpConfig, residentStats, RESIDENT_FILE } from '../lib/resident.js';
import { init } from '../lib/init.js';

function tmp() { return mkdtempSync(join(tmpdir(), 'lore-res-')); }
const STATS = { pages: 40, updated: '2026-06-11' };

test('residentSection: 动态状态进文案 + 标记包裹 + 新管线指引', () => {
  const s = residentSection(STATS);
  assert.match(s, /<!-- LORE_RESIDENT:START -->/);
  assert.match(s, /40 个模块页 · 最后更新 2026-06-11/);
  assert.match(s, /lore_tour/);            // 先建框架
  assert.match(s, /lore_map/);
  assert.match(s, /lore_glossary/);        // 统一词汇
  assert.match(s, /lore_page/);            // 下钻
  assert.match(s, /section="05"/);         // 按节取
  assert.match(s, /锚点/);                  // 按 func@file 锚点下钻
  assert.match(s, /<!-- LORE_RESIDENT:END -->/);
});

test('installResident: AGENTS.md 不存在 → 创建（仅标记节）；已存在 → 追加；重复跑幂等替换', () => {
  const root = tmp();
  try {
    assert.equal(RESIDENT_FILE, 'AGENTS.md');          // 只写 AGENTS.md
    installResident(root, STATS);
    const t1 = readFileSync(join(root, 'AGENTS.md'), 'utf8');
    assert.match(t1, /LORE_RESIDENT:START/);
    assert.equal(existsSync(join(root, 'CLAUDE.md')), false);   // 不再生成 CLAUDE.md
    writeFileSync(join(root, 'AGENTS.md'), '# 用户自己的内容\n\n' + t1);
    installResident(root, { ...STATS, pages: 41 });
    const t2 = readFileSync(join(root, 'AGENTS.md'), 'utf8');
    assert.match(t2, /用户自己的内容/);                    // 用户内容保留
    assert.match(t2, /41 个模块页/);
    assert.equal((t2.match(/LORE_RESIDENT:START/g)).length, 1);   // 不重复注入
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('refreshResident: 有标记节才更新；无 AGENTS.md / 无标记节 → no-op 不创建', () => {
  const root = tmp();
  try {
    assert.equal(refreshResident(root, STATS), false);     // 无文件 no-op
    assert.equal(existsSync(join(root, 'AGENTS.md')), false);
    writeFileSync(join(root, 'AGENTS.md'), '# mine\n');
    assert.equal(refreshResident(root, STATS), false);     // 无标记节 no-op
    installResident(root, STATS);
    assert.equal(refreshResident(root, { ...STATS, pages: 99 }), true);
    assert.match(readFileSync(join(root, 'AGENTS.md'), 'utf8'), /99 个模块页/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('removeResident: 删标记节留其余；mergeMcpConfig: 创建/保既有/幂等', () => {
  const root = tmp();
  try {
    writeFileSync(join(root, 'AGENTS.md'), '# keep\n');
    installResident(root, STATS);
    removeResident(root);
    const t = readFileSync(join(root, 'AGENTS.md'), 'utf8');
    assert.match(t, /keep/);
    assert.doesNotMatch(t, /LORE_RESIDENT/);

    mergeMcpConfig(root, './lib/mcp.js');
    const m1 = JSON.parse(readFileSync(join(root, '.mcp.json'), 'utf8'));
    assert.equal(m1.mcpServers.lore.command, 'node');
    assert.deepEqual(m1.mcpServers.lore.args, ['./lib/mcp.js']);
    writeFileSync(join(root, '.mcp.json'), JSON.stringify({ mcpServers: { other: { command: 'x' }, lore: { command: 'old' } } }));
    mergeMcpConfig(root, './lib/mcp.js');
    const m2 = JSON.parse(readFileSync(join(root, '.mcp.json'), 'utf8'));
    assert.equal(m2.mcpServers.other.command, 'x');        // 既有别家 server 保留
    assert.equal(m2.mcpServers.lore.command, 'node');      // lore 条目刷新
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('init 集成: 默认注入 AGENTS.md 标记节 + 相对路径 .mcp.json；config resident:false 跳过', () => {
  const root = tmp();
  const root2 = tmp();
  try {
    execFileSync('git', ['init', '-q'], { cwd: root });
    mkdirSync(join(root, 'lib'), { recursive: true });
    writeFileSync(join(root, 'lib', 'a.js'), 'export const x=1;');
    initAt(root);
    assert.match(readFileSync(join(root, 'AGENTS.md'), 'utf8'), /LORE_RESIDENT:START/);
    assert.equal(existsSync(join(root, 'CLAUDE.md')), false);
    const mcp = JSON.parse(readFileSync(join(root, '.mcp.json'), 'utf8'));
    assert.deepEqual(mcp.mcpServers.lore.args, ['./lib/mcp.js']);   // 仓库相对路径（规格 §14）
    // resident:false 的 repo：预置 config 关掉
    execFileSync('git', ['init', '-q'], { cwd: root2 });
    mkdirSync(join(root2, '.lore'), { recursive: true });
    writeFileSync(join(root2, '.lore', 'config.yml'), 'resident: false\naxes:\n  component:\n    code_roots: [lib]\n');
    mkdirSync(join(root2, 'lib'), { recursive: true });
    writeFileSync(join(root2, 'lib', 'a.js'), 'export const x=1;');
    initAt(root2);
    assert.equal(existsSync(join(root2, 'AGENTS.md')), false);
    assert.equal(existsSync(join(root2, '.mcp.json')), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(root2, { recursive: true, force: true });
  }
});

// init 用真实 site/；mcpJsPath 指向 repo 内（模拟「引擎就在本仓」）→ 相对路径 './lib/mcp.js'。
function initAt(repoRoot) {
  return init({ repoRoot, srcSiteDir: join(process.cwd(), 'site'), mcpJsPath: join(repoRoot, 'lib', 'mcp.js') });
}

// ---------- S8：agent 代捕获约定（评审 🔴#1） ----------
test('residentSection: agent 代捕获约定（kind:decision 的 draft 原子 + why + 源码锚点 + CLI 示例）', () => {
  const s = residentSection(STATS);
  assert.match(s, /决策当下就记/);
  assert.match(s, /\`kind:decision\`/);
  assert.match(s, /\*\*draft\*\*/);
  assert.match(s, /\`why\` 写清因果/);
  assert.match(s, /\`refs\.anchors\` 挂源码锚点 \`fn @ file\`/);
  assert.match(s, /lore note --draft --title/);          // CLI 示例可直接照抄
  assert.match(s, /--anchors "runAuto @ lib\/runner\.js"/);
  assert.match(s, /只有 owner 的直接动作能产生 confirmed/);   // 不变量⑦ 的口径写进约定
  // 锚点纪律（2026-10-19 owner 定案）：resident 区块里不得再出现带行号的锚点形态。
  assert.doesNotMatch(s, /@ [^\s\`"]+:\d+/);
});

test('residentStats: 从 manifest 数 component 模块页；无 manifest → 零值', () => {
  const root = tmp();
  try {
    const lore = join(root, '.lore');
    assert.deepEqual(residentStats(lore), { pages: 0, updated: '尚未 sync' });
    mkdirSync(join(lore, 'wiki'), { recursive: true });
    writeFileSync(join(lore, 'wiki', '.manifest.json'), JSON.stringify({
      generated: '2026-06-11T08:00:00Z',
      axes: [
        { id: 'component', pages: [{ id: 'lib/a.js' }, { id: 'lib/sync.js' }, { id: 'lib/hook.js' }] },
        { id: 'docs', pages: [{ id: 'ROADMAP' }] },
      ],
    }));
    assert.deepEqual(residentStats(lore), { pages: 3, updated: '2026-06-11' });
  } finally { rmSync(root, { recursive: true, force: true }); }
});