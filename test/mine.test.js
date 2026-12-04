import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathComponent, parseGitLog, commitAtom, mineCommits, mine } from '../lib/mine.js';
import { init } from '../lib/init.js';
import { readAllAtoms } from '../lib/journal.js';

function tmpDir() { return mkdtempSync(join(tmpdir(), 'lore-mine-')); }

test('pathComponent: prefix match → last segment', () => {
  assert.equal(pathComponent('lib/sync.js', ['lib', 'site']), 'lib');
  assert.equal(pathComponent('site/shell.mjs', ['lib', 'site']), 'site');
});

test('pathComponent: longest match wins, last segment name', () => {
  assert.equal(pathComponent('src/pkg/core.py', ['src', 'src/pkg']), 'pkg');
});

test('pathComponent: no match → null (and prefix-of-name does not falsely match)', () => {
  assert.equal(pathComponent('README.md', ['lib', 'site']), null);
  assert.equal(pathComponent('libfoo/x.js', ['lib']), null);
});

test('parseGitLog parses commits with multi-line body and files', () => {
  const RS = '\x1e', US = '\x1f';
  const stdout =
    `${RS}abc123${US}2026-06-01T08:00:00Z${US}fix bug${US}body line1\nbody line2${US}\n\nlib/a.js\nlib/b.js\n` +
    `${RS}def456${US}2026-05-30T10:00:00+09:00${US}add feature${US}${US}\n\nsite/x.mjs\n`;
  const commits = parseGitLog(stdout);
  assert.equal(commits.length, 2);
  assert.deepEqual(commits[0], {
    sha: 'abc123', ts: '2026-06-01T08:00:00Z', subject: 'fix bug',
    body: 'body line1\nbody line2', files: ['lib/a.js', 'lib/b.js'],
  });
  assert.deepEqual(commits[1], {
    sha: 'def456', ts: '2026-05-30T10:00:00+09:00', subject: 'add feature',
    body: '', files: ['site/x.mjs'],
  });
});

test('parseGitLog: empty stdout → []', () => {
  assert.deepEqual(parseGitLog(''), []);
});

test('commitAtom builds full-schema atom with component facets', () => {
  const raw = {
    sha: 'abc123def', ts: '2026-06-01T08:00:00Z', subject: 'fix crawler',
    body: 'why text', files: ['m1_crawler/fetch.py', 'shared/util.py', 'README.md'],
  };
  const atom = commitAtom(raw, ['m1_crawler', 'shared']);
  assert.equal(atom.id, 'commit:abc123def');
  assert.equal(atom.ts, '2026-06-01T08:00:00Z');
  assert.equal(atom.kind, 'commit');
  assert.equal(atom.commit, 'abc123def');
  assert.equal(atom.title, 'fix crawler');
  assert.equal(atom.why, 'why text');
  assert.equal(atom.what_changed, '');
  assert.deepEqual(atom.facets.component, ['m1_crawler', 'shared']); // sorted, deduped, README excluded
  assert.deepEqual(atom.facets.flow, []);
  assert.deepEqual(atom.facets.theme, []);
  assert.deepEqual(atom.refs.files, ['m1_crawler/fetch.py', 'shared/util.py', 'README.md']);
  assert.equal(atom.refs.pitfall, null);
  assert.deepEqual(atom.refs.related, []);
  assert.equal(atom.source, 'miner:commits');
  assert.equal(atom.enriched, false);
  assert.equal(atom.confidence, 'EXTRACTED');
});

test('commitAtom: no matching component → empty component facet', () => {
  const atom = commitAtom(
    { sha: 'x', ts: '2026-06-01T08:00:00Z', subject: 's', body: '', files: ['README.md'] },
    ['lib'],
  );
  assert.deepEqual(atom.facets.component, []);
});

function gitRepo() {
  const root = tmpDir();
  execFileSync('git', ['init', '-q'], { cwd: root });
  execFileSync('git', ['config', 'user.email', 't@t'], { cwd: root });
  execFileSync('git', ['config', 'user.name', 't'], { cwd: root });
  return root;
}

function commitFile(root, relpath, content, msg) {
  const p = join(root, relpath);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, content);
  execFileSync('git', ['add', '.'], { cwd: root });
  execFileSync('git', ['commit', '-qm', msg], { cwd: root });
}

test('mineCommits returns commit atoms with component facets from a real repo', () => {
  const root = gitRepo();
  try {
    commitFile(root, 'lib/a.js', 'x', 'add lib');
    commitFile(root, 'site/b.mjs', 'y', 'add site');
    const atoms = mineCommits(root, ['lib', 'site']);
    assert.equal(atoms.length, 2);
    const byTitle = Object.fromEntries(atoms.map(a => [a.title, a]));
    assert.deepEqual(byTitle['add lib'].facets.component, ['lib']);
    assert.deepEqual(byTitle['add site'].facets.component, ['site']);
    assert.equal(byTitle['add lib'].kind, 'commit');
    assert.match(byTitle['add lib'].id, /^commit:[0-9a-f]{40}$/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('mine appends new atoms; re-run is idempotent (dedup by id)', () => {
  const root = gitRepo();
  try {
    commitFile(root, 'lib/a.js', 'x', 'c1');
    commitFile(root, 'lib/b.js', 'y', 'c2');
    const journalDir = join(root, '.lore', 'journal');
    const r1 = mine({ repoRoot: root, journalDir, codeRoots: ['lib'] });
    assert.deepEqual(r1, { scanned: 2, added: 2, skipped: 0, bySource: { commits: { scanned: 2, added: 2, skipped: 0 } } });
    const r2 = mine({ repoRoot: root, journalDir, codeRoots: ['lib'] });
    assert.deepEqual(r2, { scanned: 2, added: 0, skipped: 2, bySource: { commits: { scanned: 2, added: 0, skipped: 2 } } });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// ---------- S1：mine 入口经 lib/journal.js 校验闸门 ----------
test('mine 落盘原子过校验且 status:draft（commit 与 pitfall 两口径，机器来源诚实）', () => {
  const root = gitRepo();
  try {
    commitFile(root, 'lib/a.js', 'x', 'feat: y\n\nreal rationale\nCo-Authored-By: Bot <b@x.com>');
    commitFile(root, 'lib/b.js', 'y', 'feat: trailer only\n\n🤖 Generated with [Claude Code](https://x)');
    writeFileSync(join(root, 'CLAUDE.md'), '**问题**：p\n**修复**：f\n**预防**：v\n');
    const journalDir = join(root, '.lore', 'journal');
    const res = mine({ repoRoot: root, journalDir, codeRoots: ['lib'], mines: ['commits', 'claude_md_pitfalls'] });
    assert.equal(res.added, 3);
    const atoms = readAllAtoms(journalDir);
    assert.equal(atoms.length, 3);
    for (const a of atoms) {
      assert.equal(validateAtom(a).ok, true, `${a.id}: ${JSON.stringify(validateAtom(a).errors)}`);
      assert.equal(a.status, 'draft', a.id);                          // 机器来源缺 status → draft
    }
    const withWhy = atoms.find(a => a.title === 'feat: y');
    assert.equal(withWhy.why, 'real rationale');                      // 写入侧 trailer 闭合
    assert.equal('why' in atoms.find(a => a.title === 'feat: trailer only'), false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('commitAtom: source param overrides default', () => {
  const raw = { sha: 'abc', ts: '2026-06-01T08:00:00Z', subject: 's', body: '', files: [] };
  assert.equal(commitAtom(raw, []).source, 'miner:commits');         // default unchanged
  assert.equal(commitAtom(raw, [], 'hook').source, 'hook');          // override
});

test('CLI integration: init + mine populates journal with component facets, idempotent', () => {
  const root = gitRepo();
  try {
    commitFile(root, 'lib/a.js', 'export const x = 1;', 'add lib module');
    // real init writes .lore/config.yml (discovers lib/ → code_roots: [lib]) + shell
    init({ repoRoot: root, srcSiteDir: join(process.cwd(), 'site') });
    const journalDir = join(root, '.lore', 'journal');

    const out = execFileSync('node', ['lib/mine.js', root], { cwd: process.cwd() }).toString();
    assert.match(out, /mined 1 new commit atom/);

    const atoms = readAllAtoms(journalDir);
    assert.equal(atoms.length, 1);
    assert.equal(atoms[0].title, 'add lib module');
    assert.deepEqual(atoms[0].facets.component, ['lib']);
    assert.equal(atoms[0].source, 'miner:commits');

    // idempotent re-run via CLI
    const out2 = execFileSync('node', ['lib/mine.js', root], { cwd: process.cwd() }).toString();
    assert.match(out2, /mined 0 new commit atom/);
    assert.equal(readAllAtoms(journalDir).length, 1);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

import { tagThemes } from '../lib/mine.js';

const THEMES = [{ id: 'quality', match: ['质量', 'accuracy'] }, { id: 'perf', match: ['性能', 'latency'] }];

test('tagThemes: substring case-insensitive, sorted unique', () => {
  assert.deepEqual(tagThemes('fix Accuracy and 性能 issue', THEMES), ['perf', 'quality']);
  assert.deepEqual(tagThemes('improve LATENCY', THEMES), ['perf']);
  assert.deepEqual(tagThemes('unrelated change', THEMES), []);
});

test('tagThemes: empty text / does not mutate input', () => {
  assert.deepEqual(tagThemes('', THEMES), []);
  const t = [{ id: 'a', match: ['x'] }];
  tagThemes('x', t);
  assert.equal(t.length, 1);
});

test('commitAtom: themes param tags facets.theme; default empty', () => {
  const raw = { sha: 'a', ts: '2026-06-03T00:00:00Z', subject: 'fix accuracy bug', body: 'better 质量', files: [] };
  assert.deepEqual(commitAtom(raw, [], 'miner:commits', [{ id: 'quality', match: ['accuracy', '质量'] }]).facets.theme, ['quality']);
  assert.deepEqual(commitAtom(raw, []).facets.theme, []);          // default no themes
  assert.equal(commitAtom(raw, []).source, 'miner:commits');       // 3-arg default still works
});

test('mineCommits: passes themes → commit atoms get facets.theme', () => {
  const root = gitRepo();
  try {
    commitFile(root, 'lib/a.js', 'x', 'improve accuracy');
    const atoms = mineCommits(root, ['lib'], [{ id: 'quality', match: ['accuracy'] }]);
    assert.deepEqual(atoms[0].facets.theme, ['quality']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('mine CLI: theme 轴已删除 → 不再从 config 打 facets.theme（原子形状不变，空数组）', () => {
  const root = gitRepo();
  try {
    commitFile(root, 'lib/a.js', 'x', 'fix latency');
    const lore = join(root, '.lore');
    mkdirSync(lore, { recursive: true });
    // 旧仓库里残留的 theme 配置：解析器已删，CLI 必须无视它而不是崩。
    writeFileSync(join(lore, 'config.yml'), '    code_roots: [lib]\n  theme:\n    values:\n    - { id: perf, match: [latency] }\n');
    execFileSync('node', ['lib/mine.js', root], { cwd: process.cwd() });
    const atoms = readAllAtoms(join(lore, 'journal'));
    const a = atoms.find(x => x.title === 'fix latency');
    assert.deepEqual(a.facets.theme, []);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

import { tagFlows } from '../lib/mine.js';

const FLOWS = [{ id: 'pipeline', spans: ['m1', 'm3'] }, { id: 'dedup', spans: ['shared'] }];

test('tagFlows: component∩spans non-empty → flow id, sorted', () => {
  assert.deepEqual(tagFlows(['m3', 'shared'], FLOWS), ['dedup', 'pipeline']);
  assert.deepEqual(tagFlows(['m1'], FLOWS), ['pipeline']);
  assert.deepEqual(tagFlows(['lib'], FLOWS), []);
  assert.deepEqual(tagFlows([], FLOWS), []);
});

test('tagFlows: does not mutate input', () => {
  const f = [{ id: 'a', spans: ['x'] }];
  tagFlows(['x'], f);
  assert.equal(f.length, 1);
});

test('commitAtom: flows param tags facets.flow; default empty', () => {
  const raw = { sha: 'a', ts: '2026-06-03T00:00:00Z', subject: 's', body: '', files: ['lib/x.js'] };
  assert.deepEqual(commitAtom(raw, ['lib'], 'miner:commits', [], [{ id: 'f1', spans: ['lib'] }]).facets.flow, ['f1']);
  assert.deepEqual(commitAtom(raw, ['lib']).facets.flow, []);   // default no flows
  assert.deepEqual(commitAtom(raw, ['lib'], 'miner:commits', [{ id: 'q', match: ['s'] }]).facets.theme, ['q']);   // themes (4-arg) still works
});

test('mineCommits: passes flows → commit atoms get facets.flow', () => {
  const root = gitRepo();
  try {
    commitFile(root, 'lib/a.js', 'x', 'change lib');
    const atoms = mineCommits(root, ['lib'], [], [{ id: 'f1', spans: ['lib'] }]);
    assert.deepEqual(atoms[0].facets.flow, ['f1']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('mine CLI: flow 轴已删除 → 不再从 config 打 facets.flow（原子形状不变，空数组）', () => {
  const root = gitRepo();
  try {
    commitFile(root, 'lib/a.js', 'x', 'touch lib');
    const lore = join(root, '.lore');
    mkdirSync(lore, { recursive: true });
    writeFileSync(join(lore, 'config.yml'), '    code_roots: [lib]\n  flow:\n    values:\n    - { id: pipe, spans: [lib] }\n');
    execFileSync('node', ['lib/mine.js', root], { cwd: process.cwd() });
    const a = readAllAtoms(join(lore, 'journal')).find(x => x.title === 'touch lib');
    assert.deepEqual(a.facets.flow, []);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('commitAtom: why strips git trailers (Co-Authored-By noise)', () => {
  const raw = {
    sha: 'fff111222', ts: '2026-06-10T01:00:00Z', subject: 'feat: x',
    body: 'because reasons\n\nCo-Authored-By: Claude Fable 5 <noreply@anthropic.com>', files: ['lib/a.js'],
  };
  assert.equal(commitAtom(raw, ['lib']).why, 'because reasons');
});

test('commitAtom: trailer-only / 空 body → 不写 why 键（而非写空串）', () => {
  const raw = { sha: 'fff111222', ts: '2026-06-10T01:00:00Z', subject: 'feat: x', files: ['lib/a.js'] };
  for (const body of ['Co-Authored-By: Bot <b@x.com>', '🤖 Generated with [Claude Code](https://x)', '', '   ']) {
    const atom = commitAtom({ ...raw, body }, ['lib']);
    assert.equal('why' in atom, false, JSON.stringify(body));
    assert.equal(atom.why, undefined);
  }
  // 新写入的 why 绝不含三类签名
  const withWhy = commitAtom({ ...raw, body: 'real why\nSigned-off-by: D <d@x.com>\n🤖 Generated with [Claude Code](https://x)' }, ['lib']);
  assert.equal(withWhy.why, 'real why');
  assert.doesNotMatch(withWhy.why, /Co-Authored-By|Signed-off-by|Generated with/);
});

// ---------- S3：踩坑入库（接线 claude_md_pitfalls 死声明） ----------
import { parsePitfallEntries, pitfallKey, pitfallId, pitfallAtom, minePitfalls, parseConfigMine, MINE_SOURCES } from '../lib/mine.js';
import { validateAtom } from '../lib/atom.js';

const PIT_MD = `# x

## 踩坑记录

**问题**：第一个问题
**修复**：第一个修复
**预防**：第一个预防

**问题**：第二个问题（含 \`code\` 片段）
**修复**：第二个修复
**预防**：第二个预防
`;

test('parsePitfallEntries: 抽三段（问题/修复/预防），英文标签亦可', () => {
  const e = parsePitfallEntries(PIT_MD);
  assert.equal(e.length, 2);
  assert.deepEqual(e[0], { problem: '第一个问题', fix: '第一个修复', prevention: '第一个预防' });
  assert.equal(e[1].problem, '第二个问题（含 `code` 片段）');
  const en = parsePitfallEntries('**Problem**: p\n**Fix**: f\n**Prevention**: v');
  assert.deepEqual(en, [{ problem: 'p', fix: 'f', prevention: 'v' }]);
  assert.deepEqual(parsePitfallEntries('no pitfalls here'), []);
});

test('parseConfigMine: 读 journal.mine 声明；缺声明 → [commits]', () => {
  assert.deepEqual(parseConfigMine('journal:\n  mine: [commits, claude_md_pitfalls]\n'), ['commits', 'claude_md_pitfalls']);
  assert.deepEqual(parseConfigMine('journal:\n  hook: true\n'), ['commits']);
  assert.deepEqual(parseConfigMine(''), ['commits']);
  assert.deepEqual(parseConfigMine('journal:\n  mine: []\n'), ['commits']);
  assert.deepEqual([...MINE_SOURCES], ['commits', 'claude_md_pitfalls']);
});

test('pitfallKey/pitfallId: 内联代码段遮蔽 → 同源漂移得同一 id；内容不同则不同 id', () => {
  const a = { problem: 'x（`claude exit: Command failed`）y', fix: 'f', prevention: 'p' };
  const b = { problem: 'x（`Codex exit: Command failed`）y', fix: 'f', prevention: 'p' };
  assert.equal(pitfallKey(a), pitfallKey(b));
  assert.equal(pitfallId(a), pitfallId(b));
  assert.match(pitfallId(a), /^pitfall:[0-9a-f]{16}$/);
  assert.notEqual(pitfallId(a), pitfallId({ ...a, problem: '完全不同的另一个问题' }));
});

test('pitfallAtom: 过 S1 校验、kind=pitfall、三段固定、status=draft、sources 有序', () => {
  const atom = pitfallAtom(
    { problem: 'p', fix: 'f', prevention: 'v' },
    { ts: '2026-09-09T00:00:00Z', sources: ['CLAUDE.md', 'AGENTS.md'] },
  );
  assert.equal(validateAtom(atom).ok, true, JSON.stringify(validateAtom(atom).errors));
  assert.equal(atom.kind, 'pitfall');
  assert.equal(atom.status, 'draft');
  assert.equal(atom.source, 'miner:claude_md_pitfalls');
  assert.deepEqual(atom.sources, ['AGENTS.md', 'CLAUDE.md']);
  assert.equal(atom.problem, 'p');
  assert.equal(atom.fix, 'f');
  assert.equal(atom.prevention, 'v');
  assert.equal('why' in atom, false);            // 踩坑三段即正文，不写 why
  assert.equal(atom.commit, null);
});

test('本仓库 11 条踩坑 → 11 条 pitfall 原子，全部过 S1 校验，双份文件同源去重', () => {
  const atoms = minePitfalls({ repoRoot: process.cwd(), now: '2026-09-09T00:00:00Z' });
  assert.equal(atoms.length, 11);
  assert.equal(new Set(atoms.map(a => a.id)).size, 11);
  for (const a of atoms) assert.equal(validateAtom(a).ok, true, a.id);
  for (const a of atoms) assert.deepEqual(a.sources, ['AGENTS.md', 'CLAUDE.md']);   // 两文件皆承载、只落一条
});

test('mine(mines:[claude_md_pitfalls]) 幂等：首轮落 11 条、重复 mine 不新增', () => {
  const root = mkdtempSync(join(tmpdir(), 'lore-pit-'));
  try {
    const journalDir = join(root, '.lore', 'journal');
    const r1 = mine({ repoRoot: process.cwd(), journalDir, mines: ['claude_md_pitfalls'] });
    assert.equal(r1.added, 11);
    assert.deepEqual(r1.bySource.claude_md_pitfalls, { scanned: 11, added: 11, skipped: 0 });
    const r2 = mine({ repoRoot: process.cwd(), journalDir, mines: ['claude_md_pitfalls'] });
    assert.deepEqual(r2.bySource.claude_md_pitfalls, { scanned: 11, added: 0, skipped: 11 });
    assert.equal(readAllAtoms(journalDir).length, 11);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('CLAUDE.md 与 AGENTS.md 同源去重：漂移条目（backend 名不同）只落一条', () => {
  const root = mkdtempSync(join(tmpdir(), 'lore-pit2-'));
  try {
    const body = (backend) => `## 踩坑记录

**问题**：共享问题
**修复**：共享修复
**预防**：共享预防

**问题**：漂移问题（\`${backend} exit: Command failed\`）
**修复**：漂移修复
**预防**：\`${backend}\` 专属预防
`;
    writeFileSync(join(root, 'CLAUDE.md'), body('claude'));
    writeFileSync(join(root, 'AGENTS.md'), body('Codex'));
    const atoms = minePitfalls({ repoRoot: root, now: '2026-09-09T00:00:00Z' });
    assert.equal(atoms.length, 2);
    for (const a of atoms) assert.deepEqual(a.sources, ['AGENTS.md', 'CLAUDE.md']);
    assert.equal(atoms[0].prevention, '共享预防');                 // 先见者（CLAUDE.md）为准
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('CLI: config mine 声明含 claude_md_pitfalls → 落 pitfall 原子且幂等', () => {
  const root = mkdtempSync(join(tmpdir(), 'lore-pit3-'));
  try {
    writeFileSync(join(root, 'CLAUDE.md'), '**问题**：p\n**修复**：f\n**预防**：v\n');
    const lore = join(root, '.lore');
    mkdirSync(lore, { recursive: true });
    writeFileSync(join(lore, 'config.yml'), 'journal:\n  mine: [claude_md_pitfalls]\n');
    const out1 = execFileSync('node', ['lib/mine.js', root], { cwd: process.cwd() }).toString();
    assert.match(out1, /mined 1 new pitfall atom/);
    const atoms = readAllAtoms(join(lore, 'journal'));
    assert.equal(atoms.length, 1);
    assert.equal(atoms[0].kind, 'pitfall');
    const out2 = execFileSync('node', ['lib/mine.js', root], { cwd: process.cwd() }).toString();
    assert.match(out2, /mined 0 new pitfall atom/);
    assert.equal(readAllAtoms(join(lore, 'journal')).length, 1);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

