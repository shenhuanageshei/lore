import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, basename } from 'node:path';
import { execFileSync } from 'node:child_process';
import { planSync, stampFrontmatter, buildIndex, finalizeSync, renderDecisionHistory, foldJournal } from '../lib/sync.js';
import { init } from '../lib/init.js';
import { start, stop } from '../lib/serve.js';
import { appendAtom } from '../lib/journal.js';

function tmpDir() { return mkdtempSync(join(tmpdir(), 'lore-sync-')); }

test('planSync builds worklist from config code_roots', () => {
  const root = tmpDir();
  try {
    const lore = join(root, '.lore');
    mkdirSync(join(lore, 'wiki', 'component'), { recursive: true });
    writeFileSync(join(lore, 'config.yml'), 'axes:\n  component:\n    code_roots: [lib, src/pkg]\n');
    writeFileSync(join(lore, 'wiki', 'component', 'lib.md'), 'x');   // makes priorExists true for lib
    const { codeRoots, worklist } = planSync(lore);
    assert.deepEqual(codeRoots, ['lib', 'src/pkg']);
    assert.deepEqual(worklist, [
      { axis: 'HOME', id: 'HOME', path: 'HOME.md', priorExists: false },
      { axis: 'component', id: 'lib', component: 'lib', codeRoot: 'lib', path: 'component/lib.md', priorExists: true, stale: null, reason: 'new' },
      { axis: 'component', id: 'pkg', component: 'pkg', codeRoot: 'src/pkg', path: 'component/pkg.md', priorExists: false, stale: null, reason: 'new' },
    ]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('planSync returns empty when config missing', () => {
  const root = tmpDir();
  try {
    const lore = join(root, '.lore');
    mkdirSync(lore, { recursive: true });
    assert.deepEqual(planSync(lore), { codeRoots: [], themes: [], flows: [], worklist: [{ axis: 'HOME', id: 'HOME', path: 'HOME.md', priorExists: false }], configIssues: [] });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('stampFrontmatter merges mechanical fields, preserves title/summary + body', () => {
  const page =
    '---\ntitle: M3 NLP\nsummary: entity extraction\n---\n' +
    '# component: m3_nlp\n\n## Current architecture\n\nprose\n';
  const out = stampFrontmatter(page, { codeSha: 'abc1234', lastUpdated: '2026-06-01', commits: 0, atoms: 0 });
  assert.match(out, /^---\n/);
  assert.match(out, /title: M3 NLP/);
  assert.match(out, /summary: entity extraction/);
  assert.match(out, /last_updated: 2026-06-01/);
  assert.match(out, /code_sha: abc1234/);
  assert.match(out, /atoms: 0/);
  assert.match(out, /commits: 0/);
  // body preserved
  assert.match(out, /# component: m3_nlp/);
  assert.match(out, /## Current architecture/);
  assert.match(out, /prose/);
});

test('buildIndex renders TOC with half front-matter and component links', () => {
  const out = buildIndex({ component: [{ id: 'm3_nlp', title: 'M3 NLP' }, { id: 'lib', title: 'Lib' }] });
  assert.match(out, /title: Index/);
  assert.match(out, /summary: table of contents/);
  assert.match(out, /# lore wiki — index/);
  assert.match(out, /## Component/);
  assert.match(out, /- \[\[m3_nlp\]\]/);
  assert.match(out, /- \[\[lib\]\]/);
});

function gitRepo() {
  const root = tmpDir();
  execFileSync('git', ['init', '-q'], { cwd: root });
  execFileSync('git', ['config', 'user.email', 't@t'], { cwd: root });
  execFileSync('git', ['config', 'user.name', 't'], { cwd: root });
  writeFileSync(join(root, 'f.txt'), 'x');
  execFileSync('git', ['add', '.'], { cwd: root });
  execFileSync('git', ['commit', '-qm', 'init'], { cwd: root });
  return root;
}

// 建一个空 commit 返回完整 sha —— 让 fixture 的 commit 原子在 repo 里真实可达，
// 不被 finalizeSync 的孤儿折叠（git rev-list --all 可达性）丢弃。
function realSha(root, msg = 'fixture') {
  execFileSync('git', ['commit', '-q', '--allow-empty', '-m', msg], { cwd: root });
  return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root }).toString().trim();
}

function agentPage(title, summary) {
  return `---\ntitle: ${title}\nsummary: ${summary}\n---\n# component: ${title}\n\n` +
    `## Current architecture\n\narch prose\n\n## Decision history\n\n暂无 journal 原子。\n\n` +
    `## Cross-links\n\n- [[other]]\n`;
}

test('finalizeSync stamps pages, writes INDEX + manifest', () => {
  const root = gitRepo();
  try {
    const lore = join(root, '.lore');
    const compDir = join(lore, 'wiki', 'component');
    mkdirSync(compDir, { recursive: true });
    writeFileSync(join(compDir, 'm3_nlp.md'), agentPage('M3 NLP', 'entity extraction'));
    writeFileSync(join(compDir, 'lib.md'), agentPage('Lib', 'core lib'));

    const sha = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: root }).toString().trim();
    const r = finalizeSync(lore, '2026-06-01T08:00:00Z');

    assert.deepEqual(r.stamped.slice().sort(), ['component/lib.md', 'component/m3_nlp.md']);
    assert.equal(r.indexWritten, true);

    // pages stamped, body preserved
    const page = readFileSync(join(compDir, 'm3_nlp.md'), 'utf8');
    assert.match(page, new RegExp('code_sha: ' + sha));
    assert.match(page, /last_updated: 2026-06-01/);
    assert.match(page, /atoms: 0/);
    assert.match(page, /title: M3 NLP/);
    assert.match(page, /## Current architecture/);

    // INDEX
    const index = readFileSync(join(lore, 'wiki', 'INDEX.md'), 'utf8');
    assert.match(index, /- \[\[m3_nlp\]\]/);
    assert.match(index, /- \[\[lib\]\]/);
    assert.match(index, new RegExp('code_sha: ' + sha));

    // manifest
    const manifest = JSON.parse(readFileSync(join(lore, 'wiki', '.manifest.json'), 'utf8'));
    const comp = manifest.axes.find(a => a.id === 'component');
    assert.equal(comp.pages.length, 2);
    assert.deepEqual(comp.pages.map(p => p.id).slice().sort(), ['lib', 'm3_nlp']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('CLI plan prints worklist JSON', () => {
  const root = tmpDir();
  try {
    const lore = join(root, '.lore');
    mkdirSync(lore, { recursive: true });
    writeFileSync(join(lore, 'config.yml'), '    code_roots: [lib, site]\n');
    const out = execFileSync('node', ['lib/sync.js', 'plan', lore], { cwd: process.cwd() }).toString();
    const parsed = JSON.parse(out);
    assert.deepEqual(parsed.codeRoots, ['lib', 'site']);
    assert.equal(parsed.worklist.length, 3);
    assert.equal(parsed.worklist[0].axis, 'HOME');
    assert.equal(parsed.worklist[1].component, 'lib');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('CLI without args exits non-zero', () => {
  assert.throws(() => execFileSync('node', ['lib/sync.js'], { cwd: process.cwd(), stdio: 'pipe' }));
});

test('renderDecisionHistory: empty → placeholder', () => {
  assert.equal(renderDecisionHistory([]), '暂无 journal 原子（跑 /lore:mine 补全）。');
});

test('renderDecisionHistory: atom with why → bullet with why, short sha, date', () => {
  const out = renderDecisionHistory([
    { title: 'fix crawler', why: 'anti data blowup\nsecond line', commit: 'abc1234567', ts: '2026-06-01T08:00:00Z', kind: 'commit' },
  ]);
  assert.equal(out, '- **fix crawler** — anti data blowup (abc1234, 2026-06-01)');
});

test('renderDecisionHistory: atom without why → no why segment', () => {
  const out = renderDecisionHistory([
    { title: 'add site', why: '', commit: 'def4567890', ts: '2026-05-30T10:00:00Z', kind: 'commit' },
  ]);
  assert.equal(out, '- **add site** (def4567, 2026-05-30)');
});

test('renderDecisionHistory: multiple atoms sorted ts-desc; input not mutated', () => {
  const atoms = [
    { title: 'older', why: '', commit: 'aaaaaaa0', ts: '2026-05-01T00:00:00Z', kind: 'commit' },
    { title: 'newer', why: '', commit: 'bbbbbbb0', ts: '2026-06-01T00:00:00Z', kind: 'commit' },
  ];
  const out = renderDecisionHistory(atoms);
  assert.match(out, /newer[\s\S]*older/);   // newer first
  assert.equal(atoms[0].title, 'older');     // input order unchanged
});

test('integration: init -> agent page -> sync finalize -> serve renders', async () => {
  const root = gitRepo();
  try {
    // a discoverable code dir so init writes code_roots: [lib]
    mkdirSync(join(root, 'lib'));
    writeFileSync(join(root, 'lib', 'a.js'), 'export const x = 1;');
    init({ repoRoot: root, srcSiteDir: join(process.cwd(), 'site') });
    const lore = join(root, '.lore');

    // plan sees the component
    const plan = JSON.parse(execFileSync('node', ['lib/sync.js', 'plan', lore], { cwd: process.cwd() }).toString());
    assert.ok(plan.worklist.some(w => w.component === 'lib'));

    // simulate the agent synthesis step
    const compDir = join(lore, 'wiki', 'component');
    mkdirSync(compDir, { recursive: true });
    writeFileSync(join(compDir, 'lib.md'), agentPage('Lib', 'core lib'));

    // real finalize via CLI
    execFileSync('node', ['lib/sync.js', 'finalize', lore], { cwd: process.cwd() });

    // serve (force node fallback for determinism) + fetch
    const info = await start({ loreDir: lore, port: 0, canRun: () => false, now: 't' });
    try {
      assert.equal((await fetch(info.url + '../wiki/INDEX.md')).status, 200);
      const page = await fetch(info.url + '../wiki/component/lib.md');
      assert.equal(page.status, 200);
      assert.match(await page.text(), /Current architecture/);
      assert.equal((await fetch(info.url + '../wiki/.manifest.json')).status, 200);
    } finally {
      await stop({ loreDir: lore });
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// agent page whose Decision history section is the injection token (new command format)
function tokenPage(title, summary) {
  return `---\ntitle: ${title}\nsummary: ${summary}\n---\n# component: ${title}\n\n` +
    `## Current architecture\n\narch prose\n\n## Decision history\n\n{{LORE_JOURNAL}}\n\n` +
    `## Cross-links\n\n- [[other]]\n`;
}

test('finalizeSync folds journal atoms into the {{LORE_JOURNAL}} token + stamps per-page counts', () => {
  const root = gitRepo();
  try {
    const lore = join(root, '.lore');
    const compDir = join(lore, 'wiki', 'component');
    mkdirSync(compDir, { recursive: true });
    writeFileSync(join(compDir, 'lib.md'), tokenPage('Lib', 'core'));
    writeFileSync(join(compDir, 'other.md'), tokenPage('Other', 'x'));   // no matching atoms

    const journalDir = join(lore, 'journal');
    const shaNewer = realSha(root, 'newer fix');
    const shaOlder = realSha(root, 'older fix');
    appendAtom(journalDir, { id: 'commit:a', ts: '2026-06-01T08:00:00Z', kind: 'commit', commit: shaNewer, title: 'newer fix', why: 'because', facets: { component: ['lib'] } });
    appendAtom(journalDir, { id: 'commit:b', ts: '2026-05-01T08:00:00Z', kind: 'commit', commit: shaOlder, title: 'older fix', why: '', facets: { component: ['lib'] } });

    finalizeSync(lore, '2026-06-02T00:00:00Z');

    const libPage = readFileSync(join(compDir, 'lib.md'), 'utf8');
    assert.doesNotMatch(libPage, /\{\{LORE_JOURNAL\}\}/);                       // token replaced
    assert.match(libPage, new RegExp(`- \\*\\*newer fix\\*\\* — because \\(${shaNewer.slice(0, 7)}, 2026-06-01\\)`));
    assert.match(libPage, new RegExp(`- \\*\\*older fix\\*\\* \\(${shaOlder.slice(0, 7)}, 2026-05-01\\)`));
    assert.match(libPage, /newer fix[\s\S]*older fix/);                          // ts desc
    assert.match(libPage, /atoms: 2/);
    assert.match(libPage, /commits: 2/);

    const otherPage = readFileSync(join(compDir, 'other.md'), 'utf8');
    assert.match(otherPage, /暂无 journal 原子/);
    assert.match(otherPage, /atoms: 0/);

    const index = readFileSync(join(lore, 'wiki', 'INDEX.md'), 'utf8');
    assert.match(index, /atoms: 2/);                                            // grand totals
    assert.match(index, /commits: 2/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('finalizeSync backward-compat: page without token does not crash, still stamps counts', () => {
  const root = gitRepo();
  try {
    const lore = join(root, '.lore');
    const compDir = join(lore, 'wiki', 'component');
    mkdirSync(compDir, { recursive: true });
    writeFileSync(join(compDir, 'lib.md'), agentPage('Lib', 'core'));   // old format, no token
    const journalDir = join(lore, 'journal');
    const sha = realSha(root, 't');
    appendAtom(journalDir, { id: 'commit:a', ts: '2026-06-01T08:00:00Z', kind: 'commit', commit: sha, title: 't', why: '', facets: { component: ['lib'] } });

    finalizeSync(lore, '2026-06-02T00:00:00Z');
    const libPage = readFileSync(join(compDir, 'lib.md'), 'utf8');
    assert.match(libPage, /暂无 journal 原子/);   // agent's own placeholder untouched (no token)
    assert.match(libPage, /atoms: 1/);            // counts still stamped from journal
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('integration: init → mine → sync folds commit atom into component page', () => {
  const root = gitRepo();   // has an initial commit (f.txt)
  try {
    // a commit touching lib/ so mine tags it component:[lib]
    mkdirSync(join(root, 'lib'), { recursive: true });
    writeFileSync(join(root, 'lib', 'a.js'), 'export const x = 1;');
    execFileSync('git', ['add', '.'], { cwd: root });
    execFileSync('git', ['commit', '-qm', 'add lib feature'], { cwd: root });

    init({ repoRoot: root, srcSiteDir: join(process.cwd(), 'site') });   // config code_roots: [lib]
    const lore = join(root, '.lore');
    const compDir = join(lore, 'wiki', 'component');
    mkdirSync(compDir, { recursive: true });
    writeFileSync(join(compDir, 'lib.md'), tokenPage('Lib', 'core'));   // agent page with the token

    execFileSync('node', ['lib/mine.js', root], { cwd: process.cwd() });             // populate journal
    execFileSync('node', ['lib/sync.js', 'finalize', lore], { cwd: process.cwd() }); // fold + manifest

    const libPage = readFileSync(join(compDir, 'lib.md'), 'utf8');
    assert.match(libPage, /add lib feature/);            // commit atom title now in decision history
    assert.doesNotMatch(libPage, /\{\{LORE_JOURNAL\}\}/);
    assert.match(libPage, /atoms: 1/);                   // only the lib-touching commit matches

    const manifest = JSON.parse(readFileSync(join(lore, 'wiki', '.manifest.json'), 'utf8'));
    const libEntry = manifest.axes.find(a => a.id === 'component').pages.find(p => p.id === 'lib');
    assert.equal(libEntry.synthesized_from.atoms, 1);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('finalizeSync injects journal markdown literally — no $-pattern corruption', () => {
  const root = gitRepo();
  try {
    const lore = join(root, '.lore');
    const compDir = join(lore, 'wiki', 'component');
    mkdirSync(compDir, { recursive: true });
    writeFileSync(join(compDir, 'lib.md'), tokenPage('Lib', 'core'));
    const journalDir = join(lore, 'journal');
    // commit title containing replacement-pattern special sequences
    const sha = realSha(root, 'patterns');
    appendAtom(journalDir, {
      id: 'commit:a', ts: '2026-06-01T08:00:00Z', kind: 'commit', commit: sha,
      title: 'fix $& and $$ and $1 patterns', why: '', facets: { component: ['lib'] },
    });

    finalizeSync(lore, '2026-06-02T00:00:00Z');

    const libPage = readFileSync(join(compDir, 'lib.md'), 'utf8');
    // function-form replace inserts md literally; the string form would turn
    // $& into the token text and $$ into a single $ — these assertions catch that.
    assert.match(libPage, /fix \$& and \$\$ and \$1 patterns/);
    assert.doesNotMatch(libPage, /\{\{LORE_JOURNAL\}\}/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('renderDecisionHistory: decision atom (no commit) omits sha', () => {
  const out = renderDecisionHistory([
    { title: 'use ZSET', why: 'range queries', commit: null, ts: '2026-06-03T08:00:00Z', kind: 'decision' },
  ]);
  assert.equal(out, '- **use ZSET** — range queries (2026-06-03)');
});

test('renderDecisionHistory: mixes commit + decision atoms, ts-desc', () => {
  const out = renderDecisionHistory([
    { title: 'old commit', why: '', commit: 'aaaaaaa0', ts: '2026-06-01T00:00:00Z', kind: 'commit' },
    { title: 'new note', why: 'because', commit: null, ts: '2026-06-03T00:00:00Z', kind: 'decision' },
  ]);
  assert.match(out, /new note[\s\S]*old commit/);                          // ts desc
  assert.match(out, /- \*\*new note\*\* — because \(2026-06-03\)/);        // decision: (date)
  assert.match(out, /- \*\*old commit\*\* \(aaaaaaa, 2026-06-01\)/);       // commit: (sha, date)
});

test('planSync includes theme worklist items with axis', () => {
  const root = tmpDir();
  try {
    const lore = join(root, '.lore');
    mkdirSync(lore, { recursive: true });
    writeFileSync(join(lore, 'config.yml'), '    code_roots: [lib]\n  theme:\n    values:\n    - { id: quality, match: [质量] }\n');
    const { worklist, themes } = planSync(lore);
    assert.deepEqual(themes, [{ id: 'quality', match: ['质量'] }]);
    assert.ok(worklist.some(w => w.axis === 'component' && w.id === 'lib' && w.path === 'component/lib.md'));
    assert.ok(worklist.some(w => w.axis === 'theme' && w.id === 'quality' && w.path === 'theme/quality.md'));
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('buildIndex: object form renders per-axis sections', () => {
  const out = buildIndex({ component: [{ id: 'lib', title: 'Lib' }], theme: [{ id: 'quality', title: 'Quality' }] });
  assert.match(out, /## Component\n- \[\[lib\]\]/);
  assert.match(out, /## Theme\n- \[\[quality\]\]/);
});

test('finalizeSync folds both component and theme axes', () => {
  const root = gitRepo();
  try {
    const lore = join(root, '.lore');
    for (const axis of ['component', 'theme']) mkdirSync(join(lore, 'wiki', axis), { recursive: true });
    writeFileSync(join(lore, 'wiki', 'component', 'lib.md'), tokenPage('Lib', 'c'));
    writeFileSync(join(lore, 'wiki', 'theme', 'quality.md'), tokenPage('Quality', 't'));
    const journalDir = join(lore, 'journal');
    const sha = realSha(root, 'lib fix');
    appendAtom(journalDir, { id: 'commit:a', ts: '2026-06-03T00:00:00Z', kind: 'commit', commit: sha, title: 'lib fix', why: '', facets: { component: ['lib'], flow: [], theme: ['quality'] } });

    finalizeSync(lore, '2026-06-03T00:00:00Z');

    assert.match(readFileSync(join(lore, 'wiki', 'component', 'lib.md'), 'utf8'), /- \*\*lib fix\*\*/);
    assert.match(readFileSync(join(lore, 'wiki', 'theme', 'quality.md'), 'utf8'), /- \*\*lib fix\*\*/);
    const index = readFileSync(join(lore, 'wiki', 'INDEX.md'), 'utf8');
    assert.match(index, /## Component/);
    assert.match(index, /## Theme/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('integration: config theme → mine tags it → sync folds into theme page', () => {
  const root = gitRepo();
  try {
    mkdirSync(join(root, 'lib'), { recursive: true });
    writeFileSync(join(root, 'lib', 'a.js'), 'export const x = 1;');
    init({ repoRoot: root, srcSiteDir: join(process.cwd(), 'site') });
    const lore = join(root, '.lore');
    // rewrite config with code_roots + a theme whose keyword the commit will contain
    writeFileSync(join(lore, 'config.yml'), '    code_roots: [lib]\n  theme:\n    values:\n    - { id: quality, match: [accuracy] }\n');
    // a commit whose subject contains the keyword
    writeFileSync(join(root, 'lib', 'b.js'), 'y');
    execFileSync('git', ['add', '.'], { cwd: root });
    execFileSync('git', ['commit', '-qm', 'improve accuracy'], { cwd: root });
    execFileSync('node', ['lib/mine.js', root], { cwd: process.cwd() });   // tags theme:quality

    const themeDir = join(lore, 'wiki', 'theme');
    mkdirSync(themeDir, { recursive: true });
    writeFileSync(join(themeDir, 'quality.md'), tokenPage('Quality', 'q'));   // agent theme page (stub)
    execFileSync('node', ['lib/sync.js', 'finalize', lore], { cwd: process.cwd() });

    assert.match(readFileSync(join(themeDir, 'quality.md'), 'utf8'), /improve accuracy/);   // theme page folds the commit
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('commands/sync.md documents HOME work item', () => {
  const doc = readFileSync(join(process.cwd(), 'commands', 'sync.md'), 'utf8');
  assert.match(doc, /HOME page/);
  assert.match(doc, /\{\{LORE_HOME_STATUS\}\}/);
  assert.match(doc, /Knowledge flow/);
});

test('planSync includes HOME as the first work item', () => {
  const root = tmpDir();
  try {
    const lore = join(root, '.lore');
    mkdirSync(join(lore, 'wiki'), { recursive: true });
    writeFileSync(join(lore, 'config.yml'), 'axes:\n  component:\n    code_roots: [lib]\n');
    const r = planSync(lore);
    assert.equal(r.worklist[0].axis, 'HOME');
    assert.equal(r.worklist[0].path, 'HOME.md');
    assert.equal(r.worklist[0].priorExists, false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('finalizeSync writes HOME before manifest and keeps INDEX', () => {
  const root = gitRepo();
  try {
    const lore = join(root, '.lore');
    mkdirSync(join(lore, 'wiki'), { recursive: true });
    writeFileSync(join(lore, 'config.yml'), 'language:\n  default: zh\n  available: [zh, en]\n');
    finalizeSync(lore, '2026-06-06T00:00:00Z');
    const home = readFileSync(join(lore, 'wiki', 'HOME.md'), 'utf8');
    assert.match(home, /title: Home/);
    assert.match(home, /## Status/);
    assert.doesNotMatch(home, /\{\{LORE_HOME_STATUS\}\}/);
    assert.equal(existsSync(join(lore, 'wiki', 'INDEX.md')), true);
    const manifest = JSON.parse(readFileSync(join(lore, 'wiki', '.manifest.json'), 'utf8'));
    assert.deepEqual(manifest.axes.slice(0, 2).map(a => a.id), ['HOME', 'INDEX']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('finalizeSync: 脚手架 HOME 标题取 package.json name（无现有 HOME 时）', () => {
  const root = gitRepo();
  try {
    const lore = join(root, '.lore');
    mkdirSync(join(lore, 'wiki'), { recursive: true });
    writeFileSync(join(lore, 'config.yml'), 'language:\n  default: zh\n  available: [zh]\n');
    writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'my-cli', version: '1.2.3' }));
    finalizeSync(lore, '2026-06-06T00:00:00Z');
    const home = readFileSync(join(lore, 'wiki', 'HOME.md'), 'utf8');
    assert.match(home, /^# my-cli$/m);          // H1 用 package.json name，不再写死 lore
    assert.doesNotMatch(home, /^# lore$/m);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('finalizeSync: 无 package.json 时 HOME 标题回退到仓库目录名', () => {
  const root = gitRepo();
  try {
    const lore = join(root, '.lore');
    mkdirSync(join(lore, 'wiki'), { recursive: true });
    writeFileSync(join(lore, 'config.yml'), 'language:\n  default: zh\n  available: [zh]\n');
    finalizeSync(lore, '2026-06-06T00:00:00Z');
    const home = readFileSync(join(lore, 'wiki', 'HOME.md'), 'utf8');
    assert.match(home, new RegExp('^# ' + basename(root) + '$', 'm'));
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('finalizeSync HOME status is idempotent across re-syncs (no duplicate ## Status)', () => {
  const root = gitRepo();
  try {
    const lore = join(root, '.lore');
    mkdirSync(join(lore, 'wiki'), { recursive: true });
    writeFileSync(join(lore, 'config.yml'), 'language:\n  default: zh\n  available: [zh, en]\n');
    finalizeSync(lore, '2026-06-06T00:00:00Z');
    finalizeSync(lore, '2026-06-07T00:00:00Z');
    const home = readFileSync(join(lore, 'wiki', 'HOME.md'), 'utf8');
    assert.equal((home.match(/## Status/g) || []).length, 1);   // sentinel region swapped, not appended
    assert.doesNotMatch(home, /\{\{LORE_HOME_STATUS\}\}/);
    assert.match(home, /Updated: `2026-06-07`/);                // status refreshed to the 2nd run
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('planSync includes flow worklist items', () => {
  const root = tmpDir();
  try {
    const lore = join(root, '.lore');
    mkdirSync(lore, { recursive: true });
    writeFileSync(join(lore, 'config.yml'), '    code_roots: [lib]\n  flow:\n    values:\n    - { id: pipe, spans: [lib] }\n');
    const { worklist, flows } = planSync(lore);
    assert.deepEqual(flows, [{ id: 'pipe', spans: ['lib'] }]);
    assert.ok(worklist.some(w => w.axis === 'flow' && w.id === 'pipe' && w.path === 'flow/pipe.md'));
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('finalizeSync folds the flow axis', () => {
  const root = gitRepo();
  try {
    const lore = join(root, '.lore');
    mkdirSync(join(lore, 'wiki', 'flow'), { recursive: true });
    writeFileSync(join(lore, 'wiki', 'flow', 'pipe.md'), tokenPage('Pipe', 'p'));
    const sha = realSha(root, 'flow fix');
    appendAtom(join(lore, 'journal'), { id: 'commit:a', ts: '2026-06-03T00:00:00Z', kind: 'commit', commit: sha, title: 'flow fix', why: '', facets: { component: ['lib'], flow: ['pipe'], theme: [] } });
    finalizeSync(lore, '2026-06-03T00:00:00Z');
    assert.match(readFileSync(join(lore, 'wiki', 'flow', 'pipe.md'), 'utf8'), /- \*\*flow fix\*\*/);
    assert.match(readFileSync(join(lore, 'wiki', 'INDEX.md'), 'utf8'), /## Flow/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('integration: config flow → mine tags it → sync folds into flow page', () => {
  const root = gitRepo();
  try {
    mkdirSync(join(root, 'lib'), { recursive: true });
    writeFileSync(join(root, 'lib', 'a.js'), 'export const x = 1;');
    init({ repoRoot: root, srcSiteDir: join(process.cwd(), 'site') });
    const lore = join(root, '.lore');
    writeFileSync(join(lore, 'config.yml'), '    code_roots: [lib]\n  flow:\n    values:\n    - { id: pipe, spans: [lib] }\n');
    writeFileSync(join(root, 'lib', 'b.js'), 'y');
    execFileSync('git', ['add', '.'], { cwd: root });
    execFileSync('git', ['commit', '-qm', 'touch lib pipeline'], { cwd: root });
    execFileSync('node', ['lib/mine.js', root], { cwd: process.cwd() });   // atom component:[lib] → flow:[pipe]

    const flowDir = join(lore, 'wiki', 'flow');
    mkdirSync(flowDir, { recursive: true });
    writeFileSync(join(flowDir, 'pipe.md'), tokenPage('Pipe', 'p'));
    execFileSync('node', ['lib/sync.js', 'finalize', lore], { cwd: process.cwd() });

    assert.match(readFileSync(join(flowDir, 'pipe.md'), 'utf8'), /touch lib pipeline/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('finalizeSync builds docs axis from config + files (INDEX + manifest)', () => {
  const root = mkdtempSync(join(tmpdir(), 'lore-sync-docs-'));
  try {
    execFileSync('git', ['init', '-q'], { cwd: root });
    execFileSync('git', ['commit', '-q', '--allow-empty', '-m', 'init'], { cwd: root,
      env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } });
    const lore = join(root, '.lore');
    // a component page so the journal-fold (SYNC_AXES) path also runs alongside the docs axis
    mkdirSync(join(lore, 'wiki', 'component'), { recursive: true });
    mkdirSync(join(lore, 'journal'), { recursive: true });
    writeFileSync(join(lore, 'config.yml'),
      'axes:\n  component:\n    code_roots: [lib]\n  docs:\n    sources: [docs, changelog]\n    docs_glob: docs/**/*.md\n');
    writeFileSync(join(lore, 'wiki', 'component', 'lib.md'), '---\ntitle: lib\nsummary: s\n---\n# component: lib\n## Decision history\n{{LORE_JOURNAL}}\n');
    mkdirSync(join(root, 'docs'), { recursive: true });
    writeFileSync(join(root, 'docs', 'design.md'), '# Design\n\nthe design.\n');
    writeFileSync(join(root, 'CHANGELOG.md'), '## [0.1.0] — 2026-06-03\n- x\n');

    finalizeSync(lore, '2026-06-05T00:00:00Z', { warn() {} });

    assert.ok(existsSync(join(lore, 'wiki', 'docs', 'design.md')));
    assert.ok(existsSync(join(lore, 'wiki', 'docs', 'changelog.md')));
    assert.match(readFileSync(join(lore, 'wiki', 'docs', 'changelog.md'), 'utf8'), /0\.1\.0/);
    const index = readFileSync(join(lore, 'wiki', 'INDEX.md'), 'utf8');
    assert.match(index, /## Docs/);
    assert.match(index, /\[\[design\]\]/);
    const manifest = JSON.parse(readFileSync(join(lore, 'wiki', '.manifest.json'), 'utf8'));
    assert.ok(manifest.axes.some(a => a.id === 'docs' && a.pages.some(p => p.id === 'design')));
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('finalizeSync folds amend orphans out of a component decision history', () => {
  const root = gitRepo();
  try {
    const lore = join(root, '.lore');

    // 提交一个 lib 改动，再 amend 改 message → 旧 sha 变不可达孤儿
    mkdirSync(join(root, 'lib'), { recursive: true });
    writeFileSync(join(root, 'lib', 'feature.js'), 'export const x = 1;\n');
    execFileSync('git', ['add', '.'], { cwd: root });
    execFileSync('git', ['commit', '-qm', 'feat: widget alpha'], { cwd: root });
    const oldSha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root }).toString().trim();
    execFileSync('git', ['commit', '--amend', '-qm', 'feat: widget bravo'], { cwd: root });
    const newSha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root }).toString().trim();

    // journal append-only 同时带着孤儿与重生两条原子
    const journalDir = join(lore, 'journal');
    const mkAtom = (sha, title) => ({
      id: `commit:${sha}`, ts: '2026-06-06T01:00:00-07:00', kind: 'commit', commit: sha,
      title, why: 'body', what_changed: '',
      facets: { component: ['lib'], flow: [], theme: [] },
      refs: { files: ['lib/feature.js'], pitfall: null, related: [] },
      source: 'hook', enriched: false, confidence: 'EXTRACTED',
    });
    appendAtom(journalDir, mkAtom(oldSha, 'feat: widget alpha'));
    appendAtom(journalDir, mkAtom(newSha, 'feat: widget bravo'));

    // 带 {{LORE_JOURNAL}} token 的 component 页，决策史才会被注入
    const compDir = join(lore, 'wiki', 'component');
    mkdirSync(compDir, { recursive: true });
    writeFileSync(join(compDir, 'lib.md'),
      '---\ntitle: Lib\nsummary: s\n---\n# component: lib\n\n## Decision history\n\n{{LORE_JOURNAL}}\n');

    finalizeSync(lore, '2026-06-06T08:00:00Z', { warn() {} });

    const page = readFileSync(join(compDir, 'lib.md'), 'utf8');
    assert.match(page, /feat: widget bravo/);         // 重生在
    assert.doesNotMatch(page, /feat: widget alpha/);   // 孤儿被折掉
    assert.match(page, /\ncommits: 1\n/);             // 计数反映折叠后(1)，不是 2
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// --- foldJournal: H2-section rebuild + sentinel ---
const DH = '## Decision history';
const DH_START = '<!-- LORE_JOURNAL:START -->';
const DH_END = '<!-- LORE_JOURNAL:END -->';

test('foldJournal: heading + token → rebuild into sentinel region, token gone', () => {
  const text = `# C\n\n${DH}\n\n{{LORE_JOURNAL}}\n\n## Cross-links\n\n- [[x]]\n`;
  const out = foldJournal(text, '- **a** (2026-06-01)', { page: 'c.md', warn: () => {} });
  assert.match(out, /- \*\*a\*\* \(2026-06-01\)/);
  assert.doesNotMatch(out, /\{\{LORE_JOURNAL\}\}/);
  assert.match(out, /<!-- LORE_JOURNAL:START -->[\s\S]*<!-- LORE_JOURNAL:END -->/);
  assert.match(out, /## Cross-links/);                                  // 下游 section 保留
});

test('foldJournal: heading + sentinel region → swap in place (idempotent)', () => {
  const text = `# C\n\n${DH}\n\n${DH_START}\n- **old** (2026-05-01)\n${DH_END}\n\n## Cross-links\n`;
  const out = foldJournal(text, '- **new** (2026-06-01)', { page: 'c.md', warn: () => {} });
  assert.match(out, /- \*\*new\*\* \(2026-06-01\)/);
  assert.doesNotMatch(out, /old/);                                      // 旧内容被换掉
  assert.equal((out.match(/LORE_JOURNAL:START/g) || []).length, 1);     // 仍单区间
});

test('foldJournal: accumulated bullets + multiple tokens → single region, no residue (self-heal)', () => {
  const text = `# C\n\n${DH}\n\n` +
    `- **a** (aaaaaaa, 2026-06-01)\n- **a** (aaaaaaa, 2026-06-01)\n{{LORE_JOURNAL}}\n` +
    `- **b** (bbbbbbb, 2026-05-01)\n{{LORE_JOURNAL}}\n\n## Cross-links\n\n- [[x]]\n`;
  const out = foldJournal(text, '- **fresh** (2026-06-02)', { page: 'c.md', warn: () => {} });
  assert.equal((out.match(/^- \*\*/gm) || []).length, 1);              // 只剩注入的一条
  assert.match(out, /- \*\*fresh\*\*/);
  assert.doesNotMatch(out, /\{\{LORE_JOURNAL\}\}/);
  assert.equal((out.match(/LORE_JOURNAL:START/g) || []).length, 1);
  assert.match(out, /## Cross-links\n\n- \[\[x\]\]/);                   // 下游完整
});

test('foldJournal: no "## Decision history" heading → no-op', () => {
  const text = '# C\n\n## Current architecture\n\nprose\n';
  assert.equal(foldJournal(text, '- **a**', { page: 'c.md', warn: () => {} }), text);
});

test('foldJournal: heading + hand-written (no token/sentinel) → no-op (self-managed)', () => {
  const text = `# C\n\n${DH}\n\n手写决策，sync 不要碰。\n\n## Cross-links\n`;
  assert.equal(foldJournal(text, '- **a**', { page: 'c.md', warn: () => {} }), text);
});

test('foldJournal: md with $-patterns injected literally', () => {
  const text = `# C\n\n${DH}\n\n{{LORE_JOURNAL}}\n`;
  const out = foldJournal(text, '- **fix $& and $$ and $1**', { page: 'c.md', warn: () => {} });
  assert.match(out, /- \*\*fix \$& and \$\$ and \$1\*\*/);
});

test('foldJournal: decision history is last section (no next H2) → replace to EOF, single trailing newline', () => {
  const text = `# C\n\n${DH}\n\n{{LORE_JOURNAL}}\n`;
  const out = foldJournal(text, '- **a** (2026-06-01)', { page: 'c.md', warn: () => {} });
  assert.match(out, /- \*\*a\*\* \(2026-06-01\)\n<!-- LORE_JOURNAL:END -->\n$/);   // 末尾单换行
});

test('foldJournal: multiple tokens → warn once', () => {
  const warnings = [];
  const text = `# C\n\n${DH}\n\n{{LORE_JOURNAL}}\n{{LORE_JOURNAL}}\n\n## Cross-links\n`;
  foldJournal(text, '- **a**', { page: 'component/c.md', warn: m => warnings.push(m) });
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /component\/c\.md/);
});

test('foldJournal: sentinel region whose content literally contains the token → swap, no false warn', () => {
  // a real commit message that talks ABOUT {{LORE_JOURNAL}} renders into the
  // decision history; once the page is on sentinels, those literal tokens are
  // CONTENT, not placeholders — re-sync must swap silently, never "accumulated" warn.
  const warnings = [];
  const text = `# C\n\n${DH}\n\n${DH_START}\n` +
    `- **explain {{LORE_JOURNAL}} replaced only the FIRST {{LORE_JOURNAL}}** (abc1234, 2026-06-01)\n` +
    `${DH_END}\n\n## Cross-links\n`;
  const out = foldJournal(text, '- **fresh** (2026-06-02)', { page: 'component/c.md', warn: m => warnings.push(m) });
  assert.match(out, /- \*\*fresh\*\*/);
  assert.equal((out.match(/LORE_JOURNAL:START/g) || []).length, 1);   // 仍单区间
  assert.equal(warnings.length, 0);                                    // 哨兵稳态：内容里的字面 token 不算损坏
});

test('finalizeSync: decision-history rebuild is idempotent across re-syncs (no accumulation)', () => {
  const root = gitRepo();
  try {
    const lore = join(root, '.lore');
    const compDir = join(lore, 'wiki', 'component');
    mkdirSync(compDir, { recursive: true });
    writeFileSync(join(compDir, 'lib.md'), tokenPage('Lib', 'core'));
    const journalDir = join(lore, 'journal');
    const shaA = realSha(root, 'alpha');
    const shaB = realSha(root, 'bravo');
    const mk = (sha, title, ts) => ({
      id: `commit:${sha}`, ts, kind: 'commit', commit: sha, title, why: '', what_changed: '',
      facets: { component: ['lib'], flow: [], theme: [] },
      refs: { files: ['lib/x.js'], pitfall: null, related: [] },
      source: 'hook', enriched: false, confidence: 'EXTRACTED',
    });
    appendAtom(journalDir, mk(shaA, 'commit alpha', '2026-06-01T00:00:00Z'));
    appendAtom(journalDir, mk(shaB, 'commit bravo', '2026-06-02T00:00:00Z'));

    finalizeSync(lore, '2026-06-03T00:00:00Z', { warn() {} });
    let page = readFileSync(join(compDir, 'lib.md'), 'utf8');
    assert.doesNotMatch(page, /\{\{LORE_JOURNAL\}\}/);                              // token 被吞
    assert.match(page, /<!-- LORE_JOURNAL:START -->/);                             // 落了哨兵
    assert.equal((page.match(/commit alpha/g) || []).length, 1);
    assert.equal((page.match(/commit bravo/g) || []).length, 1);

    finalizeSync(lore, '2026-06-04T00:00:00Z', { warn() {} });                     // 再 sync
    page = readFileSync(join(compDir, 'lib.md'), 'utf8');
    assert.equal((page.match(/commit alpha/g) || []).length, 1);                  // 幂等：仍各一条
    assert.equal((page.match(/commit bravo/g) || []).length, 1);
    assert.equal((page.match(/LORE_JOURNAL:START/g) || []).length, 1);            // 仍单区间
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('finalizeSync writes .graph.json with page/atom nodes and a facet edge', () => {
  const root = gitRepo();
  try {
    const lore = join(root, '.lore');
    mkdirSync(lore, { recursive: true });
    writeFileSync(join(lore, 'config.yml'), 'axes:\n  component:\n    code_roots: [lib]\n');
    mkdirSync(join(root, 'lib'), { recursive: true });
    writeFileSync(join(root, 'lib', 'feature.js'), 'export const x = 1;\n');
    execFileSync('git', ['add', '.'], { cwd: root });
    execFileSync('git', ['commit', '-qm', 'feat: graph thing'], { cwd: root });
    execFileSync('node', ['lib/mine.js', root], { cwd: process.cwd() });   // commit atom, facets.component=['lib']

    const compDir = join(lore, 'wiki', 'component');
    mkdirSync(compDir, { recursive: true });
    writeFileSync(join(compDir, 'lib.md'),
      '---\ntitle: Lib\nsummary: s\n---\n# component: lib\n\n## Decision history\n\n{{LORE_JOURNAL}}\n');

    finalizeSync(lore, '2026-06-06T08:00:00Z');

    const graph = JSON.parse(readFileSync(join(lore, 'wiki', '.graph.json'), 'utf8'));
    const pageNode = graph.nodes.find(n => n.id === 'page:component/lib');
    const atomNode = graph.nodes.find(n => n.type === 'atom' && n.kind === 'commit');
    const facetEdge = graph.edges.find(e => e.type === 'facet' && e.to === 'page:component/lib');
    assert.ok(pageNode, 'page node present');
    assert.ok(atomNode, 'commit atom node present');
    assert.ok(facetEdge, 'facet edge present');
    assert.equal(facetEdge.from, atomNode.id);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// --- fingerprint semantics (Task 4): prose_sha decoupled from mechanical finalize ---
import { finalizeSync as fz } from '../lib/sync.js';
import { readFingerprints as rfp } from '../lib/fingerprint.js';
import { parseFrontmatter as pfm } from '../lib/manifest.js';
import { mkdtempSync as mkN, rmSync as rmN, mkdirSync as mdN, writeFileSync as wfN, readFileSync as rdN, symlinkSync as symlinkN } from 'node:fs';
import { tmpdir as tmpN } from 'node:os';
import { join as jN } from 'node:path';
import { execFileSync as exN2 } from 'node:child_process';

// 建一个真 git repo + 最小 .lore（1 component 页 lib），返回 {root, loreDir, git, sha}
function fzRepo() {
  const root = mkN(jN(tmpN(), 'lore-fz-'));
  const git = (...a) => exN2('git', a, { cwd: root, stdio: 'pipe' }).toString().trim();
  git('init', '-q'); git('config', 'user.email', 't@t'); git('config', 'user.name', 't');
  mdN(jN(root, 'lib'), { recursive: true });
  wfN(jN(root, 'lib', 'a.js'), 'export const x = 1;\n');
  wfN(jN(root, 'config.yml'), 'axes:\n  component:\n    code_roots: [lib]\n');
  const lore = jN(root, '.lore');
  mdN(jN(lore, 'wiki', 'component'), { recursive: true });
  mdN(jN(lore, 'journal'), { recursive: true });
  mdN(jN(lore, '.state'), { recursive: true });
  // config 进 .lore（finalize 读 .lore/config.yml）
  wfN(jN(lore, 'config.yml'), 'axes:\n  component:\n    code_roots: [lib]\n');
  wfN(jN(lore, 'wiki', 'component', 'lib.md'),
    '---\ntitle: lib\nsummary: s\n---\n# component: lib\n\n## Current architecture\n\n架构 v1\n\n## Decision history\n\n{{LORE_JOURNAL}}\n');
  exN2('git', ['add', '-A'], { cwd: root, stdio: 'pipe' });
  exN2('git', ['commit', '-q', '-m', 'init'], { cwd: root, stdio: 'pipe' });
  return { root, loreDir: lore, git, sha: () => git('rev-parse', '--short', 'HEAD') };
}

test('finalize: 正文不变 + 新 commit → prose_sha 保持、code_sha 不前移', () => {
  const r = fzRepo();
  try {
    fz(r.loreDir, '2026-06-08T00:00:00Z');
    const fp1 = rfp(jN(r.loreDir, '.state'))['component/lib.md'];
    const sha1 = r.sha();
    assert.equal(fp1.prose_sha, sha1);                       // seed = 当前
    // 动代码、提交（正文不动）
    wfN(jN(r.root, 'lib', 'a.js'), 'export const x = 2;\n');
    exN2('git', ['commit', '-aqm', 'change code'], { cwd: r.root, stdio: 'pipe' });
    fz(r.loreDir, '2026-06-08T00:00:00Z');
    const fp2 = rfp(jN(r.loreDir, '.state'))['component/lib.md'];
    assert.equal(fp2.prose_sha, sha1);                       // 保持旧 sha（正文 hash 未变）
    const { data } = pfm(rdN(jN(r.loreDir, 'wiki', 'component', 'lib.md'), 'utf8'));
    assert.equal(data.code_sha, sha1);                       // frontmatter 盖 prose_sha，不是当前
  } finally { rmN(r.root, { recursive: true, force: true }); }
});

test('finalize: 正文改了 → prose_sha 前移到当前', () => {
  const r = fzRepo();
  try {
    fz(r.loreDir, '2026-06-08T00:00:00Z');
    wfN(jN(r.root, 'lib', 'a.js'), 'export const x = 3;\n');
    exN2('git', ['commit', '-aqm', 'change'], { cwd: r.root, stdio: 'pipe' });
    // 重写架构正文（模拟 agent）
    const pPath = jN(r.loreDir, 'wiki', 'component', 'lib.md');
    wfN(pPath, rdN(pPath, 'utf8').replace('架构 v1', '架构 v2 重写'));
    fz(r.loreDir, '2026-06-08T00:00:00Z');
    const fp = rfp(jN(r.loreDir, '.state'))['component/lib.md'];
    assert.equal(fp.prose_sha, r.sha());                     // 前移到当前
  } finally { rmN(r.root, { recursive: true, force: true }); }
});

test('finalize: 删页后 GC 掉孤儿指纹', () => {
  const r = fzRepo();
  try {
    fz(r.loreDir, '2026-06-08T00:00:00Z');
    assert.ok(rfp(jN(r.loreDir, '.state'))['component/lib.md']);
    rmN(jN(r.loreDir, 'wiki', 'component', 'lib.md'), { force: true });
    fz(r.loreDir, '2026-06-08T00:00:00Z');
    assert.equal(rfp(jN(r.loreDir, '.state'))['component/lib.md'], undefined);  // 已 GC
  } finally { rmN(r.root, { recursive: true, force: true }); }
});

// --- incremental planSync (Task 5) ---
import { planSync as pl } from '../lib/sync.js';
import { parseConfigDeep as pcd } from '../lib/config.js';
import { componentScopes as cs } from '../lib/lint.js';

test('planSync 增量：未动 code_root 的 component 页跳过，动了的入 worklist', () => {
  const r = fzRepo();
  try {
    fz(r.loreDir, '2026-06-08T00:00:00Z');                  // seed 指纹（lib 此刻 fresh）
    let wl = pl(r.loreDir).worklist.filter(w => w.axis === 'component');
    assert.equal(wl.length, 0);                             // lib fresh → 不入
    // 动 lib 代码 + 提交
    wfN(jN(r.root, 'lib', 'a.js'), 'export const x = 9;\n');
    exN2('git', ['commit', '-aqm', 'touch lib'], { cwd: r.root, stdio: 'pipe' });
    wl = pl(r.loreDir).worklist.filter(w => w.axis === 'component');
    assert.equal(wl.length, 1);                             // lib 代码动了 → 入
    assert.equal(wl[0].id, 'lib');
    assert.equal(wl[0].reason, 'code-changed');
  } finally { rmN(r.root, { recursive: true, force: true }); }
});

test('planSync --all 强制全量', () => {
  const r = fzRepo();
  try {
    fz(r.loreDir, '2026-06-08T00:00:00Z');                  // lib fresh
    const wl = pl(r.loreDir, { all: true }).worklist.filter(w => w.axis === 'component');
    assert.equal(wl.length, 1);                             // --all 忽略指纹
    assert.equal(wl[0].reason, 'all');
  } finally { rmN(r.root, { recursive: true, force: true }); }
});

// --- deep pages (content-quality) ---
function fzRepoDeep() {
  const root = mkN(jN(tmpN(), 'lore-deep-'));
  const git = (...a) => exN2('git', a, { cwd: root, stdio: 'pipe' }).toString().trim();
  git('init', '-q'); git('config', 'user.email', 't@t'); git('config', 'user.name', 't');
  mdN(jN(root, 'lib'), { recursive: true });
  wfN(jN(root, 'lib', 'sync.js'), 'export const a = 1;\n');
  wfN(jN(root, 'lib', 'manifest.js'), 'export const b = 1;\n');
  const lore = jN(root, '.lore');
  mdN(jN(lore, 'wiki', 'component'), { recursive: true });
  mdN(jN(lore, 'journal'), { recursive: true });
  mdN(jN(lore, '.state'), { recursive: true });
  wfN(jN(lore, 'config.yml'), 'axes:\n  component:\n    code_roots: [lib]\n    deep:\n      lib: [sync, manifest]\n');
  exN2('git', ['add', '-A'], { cwd: root, stdio: 'pipe' });
  exN2('git', ['commit', '-q', '-m', 'init'], { cwd: root, stdio: 'pipe' });
  return { root, loreDir: lore, git, sha: () => git('rev-parse', '--short', 'HEAD') };
}

function fzRepoDeepPython() {
  const root = mkN(jN(tmpN(), 'lore-deep-python-'));
  const git = (...a) => exN2('git', a, { cwd: root, stdio: 'pipe' }).toString().trim();
  git('init', '-q'); git('config', 'user.email', 't@t'); git('config', 'user.name', 't');
  mdN(jN(root, 'mal_analyze', 'native_enrichment'), { recursive: true });
  wfN(jN(root, 'mal_analyze', 'cli.py'), 'CLI = 1\n');
  wfN(jN(root, 'mal_analyze', 'native_enrichment', 'startup_paths.py'), 'PATHS = 1\n');
  const lore = jN(root, '.lore');
  mdN(jN(lore, 'wiki', 'component'), { recursive: true });
  mdN(jN(lore, 'journal'), { recursive: true });
  mdN(jN(lore, '.state'), { recursive: true });
  wfN(jN(lore, 'config.yml'), 'axes:\n  component:\n    code_roots: [mal_analyze]\n    deep:\n      mal_analyze: [cli]\n      mal_analyze/native_enrichment: [startup_paths]\n');
  exN2('git', ['add', '-A'], { cwd: root, stdio: 'pipe' });
  exN2('git', ['commit', '-q', '-m', 'init'], { cwd: root, stdio: 'pipe' });
  return { root, loreDir: lore, git };
}

// 同名不同扩展的真实案例：scripts/e2e_smoke.py + e2e_smoke.sh（钉 .sh），scripts/abc.py（裸名唯一）
function fzRepoDeepPin() {
  const root = mkN(jN(tmpN(), 'lore-deep-pin-'));
  const git = (...a) => exN2('git', a, { cwd: root, stdio: 'pipe' }).toString().trim();
  git('init', '-q'); git('config', 'user.email', 't@t'); git('config', 'user.name', 't');
  mdN(jN(root, 'scripts'), { recursive: true });
  wfN(jN(root, 'scripts', 'e2e_smoke.py'), 'DRIVER = 1\n');
  wfN(jN(root, 'scripts', 'e2e_smoke.sh'), 'exec python e2e_smoke.py\n');
  wfN(jN(root, 'scripts', 'abc.py'), 'ABC = 1\n');
  const lore = jN(root, '.lore');
  mdN(jN(lore, 'wiki', 'component'), { recursive: true });
  mdN(jN(lore, 'journal'), { recursive: true });
  mdN(jN(lore, '.state'), { recursive: true });
  wfN(jN(lore, 'config.yml'),
    'axes:\n  component:\n    code_roots: [scripts]\n    deep:\n      scripts: [e2e_smoke.sh, abc]\n');
  exN2('git', ['add', '-A'], { cwd: root, stdio: 'pipe' });
  exN2('git', ['commit', '-q', '-m', 'init'], { cwd: root, stdio: 'pipe' });
  return { root, loreDir: lore, git, sha: () => git('rev-parse', '--short', 'HEAD') };
}

test('planSync: explicit pin → worklist id is base name, sourceFile pinned', () => {
  const r = fzRepoDeepPin();
  try {
    const plan = pl(r.loreDir, { all: true });
    const e2e = plan.worklist.find(w => w.kind === 'deep' && w.id === 'e2e_smoke');
    const abc = plan.worklist.find(w => w.kind === 'deep' && w.id === 'abc');
    assert.deepEqual([e2e.sourceFile, e2e.path], ['scripts/e2e_smoke.sh', 'component/e2e_smoke.md']);
    assert.deepEqual([abc.sourceFile, abc.codeRoot], ['scripts/abc.py', 'scripts']);   // 裸名回归
    assert.deepEqual(plan.configIssues, []);
  } finally { rmN(r.root, { recursive: true, force: true }); }
});

test('planSync: explicit pin missing → issue with expected, no worklist item, no bare fallback', () => {
  const r = fzRepoDeepPin();
  try {
    rmN(jN(r.root, 'scripts', 'e2e_smoke.sh'), { force: true });
    const plan = pl(r.loreDir, { all: true });
    assert.equal(plan.worklist.some(w => w.kind === 'deep' && w.id === 'e2e_smoke'), false);
    assert.ok(plan.worklist.some(w => w.kind === 'deep' && w.id === 'abc'));   // 其余条目不受影响
    assert.deepEqual(plan.configIssues, [{
      kind: 'deep-source-missing', deepRoot: 'scripts', mod: 'e2e_smoke.sh',
      explicit: true, expected: 'scripts/e2e_smoke.sh',
    }]);
  } finally { rmN(r.root, { recursive: true, force: true }); }
});

test('finalizeSync: pinned deep entries → component order by base id (not raw entry)', () => {
  const r = fzRepoDeepPin();
  try {
    for (const id of ['scripts', 'e2e_smoke', 'abc']) {
      wfN(jN(r.loreDir, 'wiki', 'component', `${id}.md`),
        `---\ntitle: ${id}\nsummary: s\n---\n# component: ${id}\n\n## Current architecture\n\nv1\n`);
    }
    fz(r.loreDir, '2026-08-03T00:00:00Z');
    const manifest = JSON.parse(rdN(jN(r.loreDir, 'wiki', '.manifest.json'), 'utf8'));
    const ids = manifest.axes.find(a => a.id === 'component').pages.map(p => p.id);
    // config order: [e2e_smoke.sh, abc] → 基名序 [scripts(鸟瞰), e2e_smoke, abc]；
    // 未归一化时 e2e_smoke 排不到 order 里会退字母序 → ['scripts', 'abc', 'e2e_smoke']
    assert.deepEqual(ids, ['scripts', 'e2e_smoke', 'abc']);
  } finally { rmN(r.root, { recursive: true, force: true }); }
});

test('finalizeSync: explicit pin inside a group → pageGroups keyed by base id', () => {
  const r = fzRepoDeepPin();
  try {
    wfN(jN(r.loreDir, 'config.yml'),
      'axes:\n  component:\n    code_roots: [scripts]\n    deep:\n      scripts:\n        入口: [e2e_smoke.sh]\n');
    wfN(jN(r.loreDir, 'wiki', 'component', 'e2e_smoke.md'),
      '---\ntitle: e2e_smoke\nsummary: s\n---\n# component: e2e_smoke\n\n## Current architecture\n\nv1\n');
    fz(r.loreDir, '2026-08-03T00:00:00Z');
    const manifest = JSON.parse(rdN(jN(r.loreDir, 'wiki', '.manifest.json'), 'utf8'));
    const page = manifest.axes.find(a => a.id === 'component').pages.find(p => p.id === 'e2e_smoke');
    assert.equal(page.group, '入口');
  } finally { rmN(r.root, { recursive: true, force: true }); }
});

test('planSync resolves Python and nested deep worklist metadata', () => {
  const r = fzRepoDeepPython();
  try {
    const plan = pl(r.loreDir, { all: true });
    const cli = plan.worklist.find(w => w.kind === 'deep' && w.id === 'cli');
    const startup = plan.worklist.find(w => w.kind === 'deep' && w.id === 'startup_paths');
    assert.deepEqual([cli.codeRoot, cli.sourceFile], ['mal_analyze', 'mal_analyze/cli.py']);
    assert.deepEqual([startup.codeRoot, startup.sourceFile], [
      'mal_analyze/native_enrichment',
      'mal_analyze/native_enrichment/startup_paths.py',
    ]);
    assert.deepEqual(plan.configIssues, []);
  } finally { rmN(r.root, { recursive: true, force: true }); }
});

// --- 跨 root 同基名 deep（真实案例：m3_nlp/pipeline.py + m4_report/pipeline.py → 同一页 component/pipeline.md）---
// 事故链：同基名跨 root 抢同一个页 id → 若「页 → 源范围」是 last-wins 覆盖，只登记一个源 →
// 另一个源改动时该页既不报 stale 也不进重写工单 → 合并页静默失鲜（内容过期但没人知道）。
function fzRepoDeepCrossRootSameName() {
  const root = mkN(jN(tmpN(), 'lore-deep-crossroot-'));
  const git = (...a) => exN2('git', a, { cwd: root, stdio: 'pipe' }).toString().trim();
  git('init', '-q'); git('config', 'user.email', 't@t'); git('config', 'user.name', 't');
  mdN(jN(root, 'm3_nlp'), { recursive: true });
  wfN(jN(root, 'm3_nlp', 'pipeline.py'), 'P1 = 1\n');
  mdN(jN(root, 'm4_report'), { recursive: true });
  wfN(jN(root, 'm4_report', 'pipeline.py'), 'P2 = 1\n');
  const lore = jN(root, '.lore');
  mdN(jN(lore, 'wiki', 'component'), { recursive: true });
  mdN(jN(lore, 'journal'), { recursive: true });
  mdN(jN(lore, '.state'), { recursive: true });
  wfN(jN(lore, 'config.yml'),
    'axes:\n  component:\n    code_roots: [m3_nlp, m4_report]\n    deep:\n      m3_nlp: [pipeline]\n      m4_report: [pipeline]\n');
  exN2('git', ['add', '-A'], { cwd: root, stdio: 'pipe' });
  exN2('git', ['commit', '-q', '-m', 'init'], { cwd: root, stdio: 'pipe' });
  return { root, loreDir: lore, git };
}

test('lint scope: 跨 root 同基名 deep → 一页的源范围覆盖两个源（不 last-wins 丢覆盖）', () => {
  const r = fzRepoDeepCrossRootSameName();
  try {
    const deep = pcd(rdN(jN(r.loreDir, 'config.yml'), 'utf8'));
    const scopes = cs(['m3_nlp', 'm4_report'], deep, r.root);
    assert.deepEqual(scopes.get('pipeline').slice().sort(),
      ['m3_nlp/pipeline.py', 'm4_report/pipeline.py']);
  } finally { rmN(r.root, { recursive: true, force: true }); }
});

// 两个源都要测：last-wins 恰好保留哪一个取决于条目顺序，只测一个会假绿。
for (const changed of ['m3_nlp/pipeline.py', 'm4_report/pipeline.py']) {
  test(`finalizeSync: 跨 root 同基名 deep → 合并页 stale 覆盖两个源（改 ${changed} 也报脏）`, () => {
    const r = fzRepoDeepCrossRootSameName();
    try {
      for (const id of ['m3_nlp', 'm4_report', 'pipeline']) {
        wfN(jN(r.loreDir, 'wiki', 'component', `${id}.md`),
          `---\ntitle: ${id}\nsummary: s\n---\n# component: ${id}\n\n## Current architecture\n\nv1\n`);
      }
      fz(r.loreDir, '2026-08-03T00:00:00Z');                 // 盖章：code_sha = commit A
      const shaA = r.git('rev-parse', '--short', 'HEAD');
      wfN(jN(r.root, changed), 'CHANGED = 2\n');
      exN2('git', ['commit', '-aqm', 'touch ' + changed], { cwd: r.root, stdio: 'pipe' });
      fz(r.loreDir, '2026-08-03T01:00:00Z');                 // 正文未变 → code_sha 仍为 A
      const manifest = JSON.parse(rdN(jN(r.loreDir, 'wiki', '.manifest.json'), 'utf8'));
      const page = manifest.axes.find(a => a.id === 'component').pages.find(p => p.id === 'pipeline');
      assert.equal(page.code_sha, shaA);
      assert.ok(page.stale >= 1,
        `改 ${changed} 后 component/pipeline.md 应报脏，实际 stale=${page.stale}`);
    } finally { rmN(r.root, { recursive: true, force: true }); }
  });
}

test('planSync: 跨 root 同基名 deep → 同一页只产一条工单 + 工单源范围含两个源', () => {
  const r = fzRepoDeepCrossRootSameName();
  try {
    const plan = pl(r.loreDir, { all: true });
    const items = plan.worklist.filter(w => w.kind === 'deep' && w.id === 'pipeline');
    assert.equal(items.length, 1,
      '同一页只能有一条工单——两条会让 auto 档重复重写同一页，还白吃 max_pages 名额');
    assert.deepEqual(items[0].sourceFiles.slice().sort(),
      ['m3_nlp/pipeline.py', 'm4_report/pipeline.py']);
  } finally { rmN(r.root, { recursive: true, force: true }); }
});

for (const heading of ['## 决策史', '## 决策历史', '## 决策历史 (Decision history)']) {
  test(`foldJournal: localized heading ${heading} → canonical idempotent sentinel region`, () => {
    const text = `# C\n\n${heading}\n\n{{LORE_JOURNAL}}\n\n## Cross-links\n\n- [[x]]\n`;
    const once = foldJournal(text, '- **a** (2026-06-01)', { page: 'c.md', warn: () => {} });
    assert.match(once, /^## Decision history$/m);
    assert.doesNotMatch(once, new RegExp(`^${heading.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'm'));
    assert.doesNotMatch(once, /\{\{LORE_JOURNAL\}\}/);
    assert.equal((once.match(/LORE_JOURNAL:START/g) || []).length, 1);
    assert.match(once, /## Cross-links\n\n- \[\[x\]\]/);

    const twice = foldJournal(once, '- **a** (2026-06-01)', { page: 'c.md', warn: () => {} });
    assert.equal(twice, once);
  });
}

test('foldJournal: localized heading + sentinel region → replace content and canonicalize', () => {
  const text = `# C\n\n## 决策历史\n\n${DH_START}\n- **old** (2026-05-01)\n${DH_END}\n\n## Cross-links\n`;
  const out = foldJournal(text, '- **new** (2026-06-01)', { page: 'c.md', warn: () => {} });
  assert.match(out, /^## Decision history$/m);
  assert.doesNotMatch(out, /^## 决策历史$/m);
  assert.match(out, /- \*\*new\*\* \(2026-06-01\)/);
  assert.doesNotMatch(out, /old/);
  assert.equal((out.match(/LORE_JOURNAL:START/g) || []).length, 1);
  assert.equal((out.match(/LORE_JOURNAL:END/g) || []).length, 1);
});

test('foldJournal: English heading suffix remains compatible and canonicalizes', () => {
  const text = '# C\n\n## Decision history (legacy)\n\n{{LORE_JOURNAL}}\n\n## Cross-links\n';
  const out = foldJournal(text, '- **new** (2026-06-01)', { page: 'c.md', warn: () => {} });
  assert.match(out, /^## Decision history$/m);
  assert.doesNotMatch(out, /^## Decision history \(legacy\)$/m);
  assert.match(out, /- \*\*new\*\* \(2026-06-01\)/);
  assert.doesNotMatch(out, /\{\{LORE_JOURNAL\}\}/);
  assert.equal((out.match(/LORE_JOURNAL:START/g) || []).length, 1);
  assert.match(out, /## Cross-links/);
});

for (const heading of ['## 决策历史', '## Decision history']) {
  test(`foldJournal: CRLF heading ${heading} → fold and canonicalize`, () => {
    const text = `# C\r\n\r\n${heading}\r\n\r\n{{LORE_JOURNAL}}\r\n\r\n## Cross-links\r\n`;
    const out = foldJournal(text, '- **new** (2026-06-01)', { page: 'c.md', warn: () => {} });
    assert.match(out, /^## Decision history$/m);
    assert.doesNotMatch(out, /\{\{LORE_JOURNAL\}\}/);
    assert.equal((out.match(/LORE_JOURNAL:START/g) || []).length, 1);
    assert.match(out, /## Cross-links\r\n/);
  });
}

for (const heading of ['## Decision historybook', '## Decision history中文', '## 决策历史附录']) {
  test(`foldJournal: lookalike heading ${heading} → no-op`, () => {
    const text = `# C\n\n${heading}\n\n{{LORE_JOURNAL}}\n`;
    assert.equal(foldJournal(text, '- **new**', { page: 'c.md', warn: () => {} }), text);
  });
}

test('planSync skips unresolved deep entries and reports configIssues', () => {
  const r = fzRepoDeepPython();
  try {
    wfN(jN(r.loreDir, 'config.yml'),
      'axes:\n  component:\n    code_roots: [mal_analyze]\n    deep:\n      mal_analyze: [absent]\n');
    const plan = pl(r.loreDir, { all: true });
    assert.equal(plan.worklist.some(w => w.kind === 'deep'), false);
    assert.deepEqual(plan.configIssues, [{
      kind: 'deep-source-missing', deepRoot: 'mal_analyze', mod: 'absent',
      expectedBase: 'mal_analyze/absent',
    }]);
  } finally { rmN(r.root, { recursive: true, force: true }); }
});

test('planSync reports a missing source for a valid deep root not created yet', () => {
  const r = fzRepoDeepPython();
  try {
    wfN(jN(r.loreDir, 'config.yml'),
      'axes:\n  component:\n    code_roots: [mal_analyze]\n    deep:\n      mal_analyze: [cli]\n      mal_analyze/not_created: [foo]\n');
    const plan = pl(r.loreDir, { all: true });
    assert.ok(plan.worklist.some(w => w.kind === 'deep' && w.id === 'cli'));
    assert.equal(plan.worklist.some(w => w.kind === 'deep' && w.id === 'foo'), false);
    assert.deepEqual(plan.configIssues, [{
      kind: 'deep-source-missing', deepRoot: 'mal_analyze/not_created', mod: 'foo',
      expectedBase: 'mal_analyze/not_created/foo',
    }]);
  } finally { rmN(r.root, { recursive: true, force: true }); }
});

test('planSync skips ambiguous and invalid deep entries without blocking valid entries', () => {
  const r = fzRepoDeepPython();
  try {
    wfN(jN(r.root, 'mal_analyze', 'cli.js'), 'export const CLI = 1;\n');
    wfN(jN(r.loreDir, 'config.yml'),
      'axes:\n  component:\n    code_roots: [mal_analyze]\n    deep:\n      mal_analyze: [cli]\n      mal_analyze/native_enrichment: [startup_paths]\n      elsewhere: [ghost]\n');
    const plan = pl(r.loreDir, { all: true });
    assert.equal(plan.worklist.some(w => w.kind === 'deep' && w.id === 'cli'), false);
    assert.ok(plan.worklist.some(w => w.kind === 'deep' && w.id === 'startup_paths'));
    assert.deepEqual(plan.configIssues, [
      { kind: 'deep-source-ambiguous', deepRoot: 'mal_analyze', mod: 'cli', candidates: ['mal_analyze/cli.js', 'mal_analyze/cli.py'] },
      { kind: 'deep-root-invalid', deepRoot: 'elsewhere' },
    ]);
  } finally { rmN(r.root, { recursive: true, force: true }); }
});

test('planSync rejects a deep root that traverses outside the repository', () => {
  const r = fzRepoDeepPython();
  const escapeName = `${basename(r.root)}-escape`;
  const escapeDir = jN(r.root, '..', escapeName);
  const deepRoot = `mal_analyze/../../${escapeName}`;
  try {
    mdN(escapeDir, { recursive: true });
    wfN(jN(escapeDir, 'payload.py'), 'PAYLOAD = 1\n');
    wfN(jN(r.loreDir, 'config.yml'),
      `axes:\n  component:\n    code_roots: [mal_analyze]\n    deep:\n      ${deepRoot}: [payload]\n`);
    const plan = pl(r.loreDir, { all: true });
    assert.equal(plan.worklist.some(w => w.kind === 'deep'), false);
    assert.deepEqual(plan.configIssues, [{ kind: 'deep-root-invalid', deepRoot }]);
  } finally {
    rmN(r.root, { recursive: true, force: true });
    rmN(escapeDir, { recursive: true, force: true });
  }
});

test('planSync rejects a normalized alias outside the configured deep-root segment', () => {
  const r = fzRepoDeepPython();
  const invalidRoot = 'other/../mal_analyze/native_enrichment';
  try {
    wfN(jN(r.loreDir, 'config.yml'),
      `axes:\n  component:\n    code_roots: [mal_analyze]\n    deep:\n      mal_analyze: [cli]\n      ${invalidRoot}: [startup_paths]\n`);
    const plan = pl(r.loreDir, { all: true });
    assert.ok(plan.worklist.some(w => w.kind === 'deep' && w.id === 'cli'));
    assert.equal(plan.worklist.some(w => w.kind === 'deep' && w.id === 'startup_paths'), false);
    assert.deepEqual(plan.configIssues, [{ kind: 'deep-root-invalid', deepRoot: invalidRoot }]);
  } finally { rmN(r.root, { recursive: true, force: true }); }
});

test('planSync rejects a deep root symlink that escapes the repository', t => {
  const r = fzRepoDeepPython();
  const escapeDir = jN(r.root, '..', `${basename(r.root)}-link-target`);
  const linkDir = jN(r.root, 'mal_analyze', 'linked');
  try {
    mdN(escapeDir, { recursive: true });
    wfN(jN(escapeDir, 'payload.py'), 'PAYLOAD = 1\n');
    try {
      symlinkN(escapeDir, linkDir, process.platform === 'win32' ? 'junction' : 'dir');
    } catch (err) {
      if (['EPERM', 'EACCES', 'ENOTSUP'].includes(err.code)) {
        t.skip(`directory links unavailable: ${err.code}`);
        return;
      }
      throw err;
    }
    wfN(jN(r.loreDir, 'config.yml'),
      'axes:\n  component:\n    code_roots: [mal_analyze]\n    deep:\n      mal_analyze/linked: [payload]\n');
    const plan = pl(r.loreDir, { all: true });
    assert.equal(plan.worklist.some(w => w.kind === 'deep'), false);
    assert.deepEqual(plan.configIssues, [{
      kind: 'deep-root-invalid', deepRoot: 'mal_analyze/linked',
    }]);
  } finally {
    rmN(r.root, { recursive: true, force: true });
    rmN(escapeDir, { recursive: true, force: true });
  }
});

test('planSync rejects a code root symlink that escapes the repository', t => {
  const r = fzRepoDeepPython();
  const escapeDir = jN(r.root, '..', `${basename(r.root)}-root-link-target`);
  const linkDir = jN(r.root, 'linked_root');
  try {
    mdN(escapeDir, { recursive: true });
    wfN(jN(escapeDir, 'payload.py'), 'PAYLOAD = 1\n');
    try {
      symlinkN(escapeDir, linkDir, process.platform === 'win32' ? 'junction' : 'dir');
    } catch (err) {
      if (['EPERM', 'EACCES', 'ENOTSUP'].includes(err.code)) {
        t.skip(`directory links unavailable: ${err.code}`);
        return;
      }
      throw err;
    }
    wfN(jN(r.loreDir, 'config.yml'),
      'axes:\n  component:\n    code_roots: [linked_root]\n    deep:\n      linked_root: [payload]\n');
    const plan = pl(r.loreDir, { all: true });
    assert.equal(plan.worklist.some(w => w.kind === 'deep'), false);
    assert.deepEqual(plan.configIssues, [{
      kind: 'deep-root-invalid', deepRoot: 'linked_root',
    }]);
  } finally {
    rmN(r.root, { recursive: true, force: true });
    rmN(escapeDir, { recursive: true, force: true });
  }
});

test('planSync rejects a dangling deep-root directory link', t => {
  const r = fzRepoDeepPython();
  const linkDir = jN(r.root, 'mal_analyze', 'dangling');
  const missingTarget = jN(r.root, '..', `${basename(r.root)}-missing-target`);
  try {
    try {
      symlinkN(missingTarget, linkDir, process.platform === 'win32' ? 'junction' : 'dir');
    } catch (err) {
      if (['EPERM', 'EACCES', 'ENOTSUP'].includes(err.code)) {
        t.skip(`directory links unavailable: ${err.code}`);
        return;
      }
      throw err;
    }
    wfN(jN(r.loreDir, 'config.yml'),
      'axes:\n  component:\n    code_roots: [mal_analyze]\n    deep:\n      mal_analyze/dangling: [payload]\n');
    const plan = pl(r.loreDir, { all: true });
    assert.equal(plan.worklist.some(w => w.kind === 'deep'), false);
    assert.deepEqual(plan.configIssues, [{
      kind: 'deep-root-invalid', deepRoot: 'mal_analyze/dangling',
    }]);
  } finally { rmN(r.root, { recursive: true, force: true }); }
});

test('planSync rejects a cyclic deep-root directory link', t => {
  const r = fzRepoDeepPython();
  const linkDir = jN(r.root, 'mal_analyze', 'cycle');
  try {
    try {
      symlinkN(linkDir, linkDir, process.platform === 'win32' ? 'junction' : 'dir');
    } catch (err) {
      if (['EPERM', 'EACCES', 'ENOTSUP', 'EINVAL'].includes(err.code)) {
        t.skip(`cyclic directory links unavailable: ${err.code}`);
        return;
      }
      throw err;
    }
    wfN(jN(r.loreDir, 'config.yml'),
      'axes:\n  component:\n    code_roots: [mal_analyze]\n    deep:\n      mal_analyze/cycle: [payload]\n');
    const plan = pl(r.loreDir, { all: true });
    assert.equal(plan.worklist.some(w => w.kind === 'deep'), false);
    assert.deepEqual(plan.configIssues, [{
      kind: 'deep-root-invalid', deepRoot: 'mal_analyze/cycle',
    }]);
  } finally { rmN(r.root, { recursive: true, force: true }); }
});

test('planSync rejects a deep root whose ancestor is a file', () => {
  const r = fzRepoDeepPython();
  try {
    wfN(jN(r.loreDir, 'config.yml'),
      'axes:\n  component:\n    code_roots: [mal_analyze]\n    deep:\n      mal_analyze/cli.py/subdir: [payload]\n');
    const plan = pl(r.loreDir, { all: true });
    assert.equal(plan.worklist.some(w => w.kind === 'deep'), false);
    assert.deepEqual(plan.configIssues, [{
      kind: 'deep-root-invalid', deepRoot: 'mal_analyze/cli.py/subdir',
    }]);
  } finally { rmN(r.root, { recursive: true, force: true }); }
});

test('planSync rejects an existing file used as the exact deep root', () => {
  const r = fzRepoDeepPython();
  try {
    wfN(jN(r.loreDir, 'config.yml'),
      'axes:\n  component:\n    code_roots: [mal_analyze]\n    deep:\n      mal_analyze/cli.py: [payload]\n');
    const plan = pl(r.loreDir, { all: true });
    assert.equal(plan.worklist.some(w => w.kind === 'deep'), false);
    assert.deepEqual(plan.configIssues, [{
      kind: 'deep-root-invalid', deepRoot: 'mal_analyze/cli.py',
    }]);
  } finally { rmN(r.root, { recursive: true, force: true }); }
});

test('planSync: deep 声明 → 列深度页工单（kind:deep, sourceFile, path）', () => {
  const r = fzRepoDeep();
  try {
    const wl = pl(r.loreDir, { all: true }).worklist.filter(w => w.kind === 'deep');
    assert.equal(wl.length, 2);
    const s = wl.find(w => w.id === 'sync');
    assert.equal(s.sourceFile, 'lib/sync.js');
    assert.equal(s.codeRoot, 'lib');
    assert.equal(s.path, 'component/sync.md');
    assert.equal(s.reason, 'all');
  } finally { rmN(r.root, { recursive: true, force: true }); }
});

test('planSync 增量：深度页无指纹 → new 入；动其源文件 → code-changed', () => {
  const r = fzRepoDeep();
  try {
    let deep = pl(r.loreDir).worklist.filter(w => w.kind === 'deep');
    assert.equal(deep.length, 2);
    assert.equal(deep.find(w => w.id === 'sync').reason, 'new');

    wfN(jN(r.loreDir, 'wiki', 'component', 'sync.md'),
      '---\ntitle: sync\nsummary: s\n---\n# component: sync\n\n## Current architecture\n\nv1\n');
    wfN(jN(r.loreDir, 'wiki', 'component', 'manifest.md'),
      '---\ntitle: manifest\nsummary: s\n---\n# component: manifest\n\n## Current architecture\n\nv1\n');
    fz(r.loreDir, '2026-06-08T00:00:00Z');
    deep = pl(r.loreDir).worklist.filter(w => w.kind === 'deep');
    assert.equal(deep.length, 0);                           // 都 fresh → 跳

    wfN(jN(r.root, 'lib', 'sync.js'), 'export const a = 2;\n');
    exN2('git', ['commit', '-aqm', 'touch sync'], { cwd: r.root, stdio: 'pipe' });
    deep = pl(r.loreDir).worklist.filter(w => w.kind === 'deep');
    assert.equal(deep.length, 1);
    assert.equal(deep[0].id, 'sync');
    assert.equal(deep[0].reason, 'code-changed');
  } finally { rmN(r.root, { recursive: true, force: true }); }
});

test('planSync Python source only: only the changed real source enters deep worklist', () => {
  const r = fzRepoDeepPython();
  try {
    for (const id of ['cli', 'startup_paths']) {
      wfN(jN(r.loreDir, 'wiki', 'component', `${id}.md`),
        `---\ntitle: ${id}\nsummary: s\n---\n# component: ${id}\n\n## Current architecture\n\nv1\n`);
    }
    fz(r.loreDir, '2026-06-08T00:00:00Z');
    assert.equal(pl(r.loreDir).worklist.filter(w => w.kind === 'deep').length, 0);

    wfN(jN(r.root, 'mal_analyze', 'cli.py'), 'CLI = 2\n');
    exN2('git', ['commit', '-aqm', 'touch cli'], { cwd: r.root, stdio: 'pipe' });
    const deep = pl(r.loreDir).worklist.filter(w => w.kind === 'deep');
    assert.equal(deep.length, 1);
    assert.deepEqual([deep[0].id, deep[0].reason, deep[0].sourceFile],
      ['cli', 'code-changed', 'mal_analyze/cli.py']);
  } finally { rmN(r.root, { recursive: true, force: true }); }
});

test('finalize Python manifest stale follows the resolved source file', () => {
  const r = fzRepoDeepPython();
  try {
    wfN(jN(r.loreDir, 'wiki', 'component', 'cli.md'),
      '---\ntitle: cli\nsummary: s\n---\n# component: cli\n\n## Current architecture\n\nv1\n');
    fz(r.loreDir, '2026-06-08T00:00:00Z');

    wfN(jN(r.root, 'mal_analyze', 'native_enrichment', 'startup_paths.py'), 'PATHS = 2\n');
    exN2('git', ['commit', '-aqm', 'touch startup paths'], { cwd: r.root, stdio: 'pipe' });
    fz(r.loreDir, '2026-06-08T00:00:00Z');
    let manifest = JSON.parse(rdN(jN(r.loreDir, 'wiki', '.manifest.json'), 'utf8'));
    let cli = manifest.axes.find(a => a.id === 'component').pages.find(p => p.id === 'cli');
    assert.equal(cli.stale, 0);

    wfN(jN(r.root, 'mal_analyze', 'cli.py'), 'CLI = 2\n');
    exN2('git', ['commit', '-aqm', 'touch cli'], { cwd: r.root, stdio: 'pipe' });
    fz(r.loreDir, '2026-06-08T00:00:00Z');
    manifest = JSON.parse(rdN(jN(r.loreDir, 'wiki', '.manifest.json'), 'utf8'));
    cli = manifest.axes.find(a => a.id === 'component').pages.find(p => p.id === 'cli');
    assert.equal(cli.stale, 1);
  } finally { rmN(r.root, { recursive: true, force: true }); }
});

test('finalize: 深度页 staleScopes → [源文件]，stale 按源文件精确', () => {
  const r = fzRepoDeep();
  try {
    const syncPage = jN(r.loreDir, 'wiki', 'component', 'sync.md');
    wfN(syncPage, '---\ntitle: sync\nsummary: s\n---\n# component: sync\n\n## Current architecture\n\nv1\n');
    fz(r.loreDir, '2026-06-08T00:00:00Z');                  // seed：prose_sha = 当前
    // 动 lib/manifest.js（不是 sync.js）+ commit
    wfN(jN(r.root, 'lib', 'manifest.js'), 'export const b = 2;\n');
    exN2('git', ['commit', '-aqm', 'touch manifest'], { cwd: r.root, stdio: 'pipe' });
    fz(r.loreDir, '2026-06-08T00:00:00Z');                  // 机械刷新（正文未变 → prose_sha 保持）
    const manifest = JSON.parse(rdN(jN(r.loreDir, 'wiki', '.manifest.json'), 'utf8'));
    const page = manifest.axes.find(a => a.id === 'component').pages.find(p => p.id === 'sync');
    assert.equal(page.stale, 0);                            // 动的是 manifest.js，不是 sync.js → sync 深度页 stale 0
  } finally { rmN(r.root, { recursive: true, force: true }); }
});

test('深度页自动进 manifest + graph 模块级节点（manifest/graph 无需改）', () => {
  const r = fzRepoDeep();
  try {
    wfN(jN(r.loreDir, 'wiki', 'component', 'sync.md'),
      '---\ntitle: sync\nsummary: s\n---\n# component: sync\n\n## Current architecture\n\nv1\n');
    fz(r.loreDir, '2026-06-08T00:00:00Z');
    const manifest = JSON.parse(rdN(jN(r.loreDir, 'wiki', '.manifest.json'), 'utf8'));
    const ids = manifest.axes.find(a => a.id === 'component').pages.map(p => p.id);
    assert.ok(ids.includes('sync'));                        // 深度页进 manifest
    const graph = JSON.parse(rdN(jN(r.loreDir, 'wiki', '.graph.json'), 'utf8'));
    assert.ok(graph.nodes.some(n => n.id === 'page:component/sync'));   // graph 模块级节点
  } finally { rmN(r.root, { recursive: true, force: true }); }
});

test('commands/sync.md documents two-tier page standard + deep pages', () => {
  const doc = readFileSync(join(process.cwd(), 'commands', 'sync.md'), 'utf8');
  assert.match(doc, /概览档/);                  // 两档标准
  assert.match(doc, /机制档/);
  assert.match(doc, /深度页/);                  // 粒度
  assert.match(doc, /鸟瞰页/);
  assert.match(doc, /符号/);                    // 锚点锚符号
});

test('renderDecisionHistory: 旧原子 why 首行是 trailer → 渲染跳过噪音取真 why', () => {
  const out = renderDecisionHistory([
    { title: 'feat: y', why: 'Co-Authored-By: Bot <b@x.com>\nreal rationale', commit: 'aaa1234567', ts: '2026-06-09T08:00:00Z', kind: 'commit' },
  ]);
  assert.equal(out, '- **feat: y** — real rationale (aaa1234, 2026-06-09)');
  const pure = renderDecisionHistory([
    { title: 'docs: z', why: 'Co-Authored-By: Bot <b@x.com>', commit: 'bbb1234567', ts: '2026-06-09T09:00:00Z', kind: 'commit' },
  ]);
  assert.equal(pure, '- **docs: z** (bbb1234, 2026-06-09)');
});

// --- theme-deep pages (multi-source children; Task 4 planSync, fixture reused by Task 6) ---
// theme-deep fixture（Task 6 用例复用）：父主题 + 1 分组 1 子（源 2 文件）；
// language zh/en —— en 是翻译 sidecar 语言（孤儿测试要删 .en.md）
function fzRepoThemeDeep() {
  const root = mkN(tmpN() + 'lore-theme-deep-');
  const git = (...a) => exN2('git', a, { cwd: root, stdio: 'pipe' }).toString().trim();
  git('init', '-q'); git('config', 'user.email', 't@t'); git('config', 'user.name', 't');
  mdN(jN(root, 'sidecar'), { recursive: true });
  wfN(jN(root, 'sidecar', 'probe.py'), 'PROBE = 1\n');
  wfN(jN(root, 'sidecar', 'assoc.py'), 'ASSOC = 1\n');
  mdN(jN(root, 'server'), { recursive: true });
  wfN(jN(root, 'server', 'finalize.py'), 'FINAL = 1\n');
  const lore = jN(root, '.lore');
  mdN(jN(lore, 'wiki', 'theme'), { recursive: true });
  mdN(jN(lore, 'journal'), { recursive: true });
  mdN(jN(lore, '.state'), { recursive: true });
  wfN(jN(lore, 'config.yml'),
    'language:\n  default: zh\n  available: [zh, en]\naxes:\n  theme:\n    values:\n      - { id: sidecar-config-decryption, desc: d, match: [sidecar] }\n    deep:\n      sidecar-config-decryption:\n        发现与关联:\n          - { id: discovery-association, sources: [sidecar/probe.py, sidecar/assoc.py] }\n');
  exN2('git', ['add', '-A'], { cwd: root, stdio: 'pipe' });
  exN2('git', ['commit', '-qm', 'init'], { cwd: root, stdio: 'pipe' });
  return { root, loreDir: lore, git };
}

test('planSync: theme-deep child work item with canonical id, sources, missing-page reason', () => {
  const r = fzRepoThemeDeep();
  try {
    const plan = pl(r.loreDir, { all: true });
    const child = plan.worklist.find(w => w.kind === 'deep' && w.axis === 'theme');
    assert.deepEqual(child, {
      axis: 'theme', id: 'sidecar-config-decryption--discovery-association', kind: 'deep',
      parent: 'sidecar-config-decryption', group: '发现与关联',
      sourceFiles: ['sidecar/assoc.py', 'sidecar/probe.py'],
      path: 'theme/sidecar-config-decryption--discovery-association.md',
      priorExists: false, stale: null, reason: 'all',
    });
    assert.deepEqual(plan.configIssues, []);
  } finally { rmN(r.root, { recursive: true, force: true }); }
});

test('planSync: incremental — one changed source queues only the affected child', () => {
  const r = fzRepoThemeDeep();
  try {
    const lore = r.loreDir;
    const themeDir = jN(lore, 'wiki', 'theme');
    // 两个子页都先落盘（第二次 finalize 后都有指纹）
    wfN(jN(themeDir, 'sidecar-config-decryption--discovery-association.md'),
      '---\ntitle: DA\nsummary: s\n---\n# theme-deep: discovery-association\n\n## 机制详解\n\nv1\n');
    wfN(jN(themeDir, 'sidecar-config-decryption--canonical-propagation.md'),
      '---\ntitle: CP\nsummary: s\n---\n# theme-deep: canonical-propagation\n\n## 机制详解\n\nv1\n');
    // 加第二个子（源 server/finalize.py）
    const cfg = rdN(jN(lore, 'config.yml'), 'utf8');
    wfN(jN(lore, 'config.yml'), cfg + '        执行与传播:\n          - { id: canonical-propagation, sources: [server/finalize.py] }\n');
    const plan1 = pl(lore);                       // 首次：两子都 new
    assert.ok(plan1.worklist.some(w => w.kind === 'deep' && w.id === 'sidecar-config-decryption--discovery-association'));
    fz(lore, '2026-08-05T00:00:00Z');             // finalize 建立两子指纹
    // 只改 probe.py
    wfN(jN(r.root, 'sidecar', 'probe.py'), 'PROBE = 2\n');
    exN2('git', ['add', '-A'], { cwd: r.root, stdio: 'pipe' });
    exN2('git', ['commit', '-qm', 'change probe'], { cwd: r.root, stdio: 'pipe' });
    const plan2 = pl(lore);
    const da = plan2.worklist.find(w => w.kind === 'deep' && w.id === 'sidecar-config-decryption--discovery-association');
    const cp = plan2.worklist.find(w => w.kind === 'deep' && w.id === 'sidecar-config-decryption--canonical-propagation');
    assert.equal(da.reason, 'source-changed');
    assert.ok((da.stale ?? 0) >= 1);
    assert.equal(cp, undefined);                  // 兄弟子源没变 → 不排队（fresh）
  } finally { rmN(r.root, { recursive: true, force: true }); }
});

test('finalizeSync: theme-deep child decision history is source-filtered (Amendment 1)', () => {
  const r = fzRepoThemeDeep();
  try {
    const lore = r.loreDir;
    const git = r.git;
    // 三个真实可达 commit 原子：init（触达 probe+assoc）、probe change（触达 probe）、unrelated（只触达别处）
    const sha1 = git('rev-parse', 'HEAD');
    wfN(jN(r.root, 'sidecar', 'probe.py'), 'PROBE = 2\n');
    exN2('git', ['add', '-A'], { cwd: r.root, stdio: 'pipe' });
    exN2('git', ['commit', '-qm', 'probe change'], { cwd: r.root, stdio: 'pipe' });
    const sha2 = git('rev-parse', 'HEAD');
    wfN(jN(r.root, 'unrelated.txt'), 'x\n');
    exN2('git', ['add', '-A'], { cwd: r.root, stdio: 'pipe' });
    exN2('git', ['commit', '-qm', 'unrelated'], { cwd: r.root, stdio: 'pipe' });
    const sha3 = git('rev-parse', 'HEAD');
    const atoms = [
      { id: `commit:${sha1}`, ts: '2026-08-04T00:00:00Z', kind: 'commit', commit: sha1, title: 'init', why: 'seed', facets: { theme: ['sidecar-config-decryption'], component: [], flow: [] }, refs: { files: ['sidecar/probe.py', 'sidecar/assoc.py'], pitfall: null, related: [] } },
      { id: `commit:${sha2}`, ts: '2026-08-05T00:00:00Z', kind: 'commit', commit: sha2, title: 'probe change', why: 'touched probe', facets: { theme: ['sidecar-config-decryption'], component: [], flow: [] }, refs: { files: ['sidecar/probe.py'], pitfall: null, related: [] } },
      { id: `commit:${sha3}`, ts: '2026-08-05T01:00:00Z', kind: 'commit', commit: sha3, title: 'unrelated', why: 'not sidecar', facets: { theme: ['sidecar-config-decryption'], component: [], flow: [] }, refs: { files: ['unrelated.txt'], pitfall: null, related: [] } },
    ];
    for (const a of atoms) appendAtom(jN(lore, 'journal'), a);
    // 父页 + 子页（含 Decision history token，foldJournal 才物化）
    wfN(jN(lore, 'wiki', 'theme', 'sidecar-config-decryption.md'), '---\ntitle: SCD\nsummary: s\n---\n# theme: sidecar-config-decryption\n');
    wfN(jN(lore, 'wiki', 'theme', 'sidecar-config-decryption--discovery-association.md'),
      '---\ntitle: DA\nsummary: s\n---\n# theme-deep: discovery-association\n\n## 机制详解\n\nv1\n\n## Decision history\n\n{{LORE_JOURNAL}}\n');
    fz(lore, '2026-08-05T02:00:00Z');
    const childText = rdN(jN(lore, 'wiki', 'theme', 'sidecar-config-decryption--discovery-association.md'), 'utf8');
    assert.match(childText, /probe change/);          // 触达 probe 的原子在
    assert.doesNotMatch(childText, /unrelated/);      // 无关原子被过滤
    assert.match(childText, /seed/);                  // 触达 probe/assoc 的 init 原子在
  } finally { rmN(r.root, { recursive: true, force: true }); }
});

test('finalizeSync: managed theme-deep orphan removed with translation sidecar (Amendment 5)', () => {
  const r = fzRepoThemeDeep();
  try {
    const lore = r.loreDir;
    const wd = jN(lore, 'wiki');
    const childRel = 'theme/sidecar-config-decryption--discovery-association.md';
    wfN(jN(wd, childRel), '---\ntitle: DA\nsummary: s\n---\n# x\n\n## 机制详解\n\nv1\n');
    wfN(jN(wd, 'theme', 'sidecar-config-decryption--discovery-association.en.md'), '---\ntitle: DA\nsummary: s\ntranslation_source_hash: x\n---\n# x\n');
    fz(lore, '2026-08-05T00:00:00Z');                 // 第一轮：manifest 建立 kind:deep 证明（Task 5 已实现）
    // 第二轮：config 移除该子 → 受管孤儿应被删（含 .en.md sidecar；zh 默认 en 非默认）
    const cfg = rdN(jN(lore, 'config.yml'), 'utf8');
    wfN(jN(lore, 'config.yml'), cfg.replace(/    deep:[\s\S]*$/, ''));
    fz(lore, '2026-08-05T01:00:00Z');
    assert.equal(existsSync(jN(wd, childRel)), false);
    assert.equal(existsSync(jN(wd, 'theme', 'sidecar-config-decryption--discovery-association.en.md')), false);
  } finally { rmN(r.root, { recursive: true, force: true }); }
});

test('buildIndex nests theme children under parents with group labels', () => {
  const out = buildIndex({
    theme: [
      { id: 'p', title: 'P' },
      { id: 'p--c1', title: 'C1', parent: 'p', kind: 'deep', group: 'g1' },
      { id: 'p--c2', title: 'C2', parent: 'p', kind: 'deep', group: 'g1' },
      { id: 'p--c3', title: 'C3', parent: 'p', kind: 'deep', group: 'g2' },
    ],
  });
  assert.match(out, /## Theme/);
  assert.match(out, /- \[\[p\]\]/);
  assert.match(out, /  - g1/);
  assert.match(out, /    - \[\[p--c1\]\]/);
  assert.match(out, /    - \[\[p--c2\]\]/);
  assert.match(out, /  - g2/);
  assert.match(out, /    - \[\[p--c3\]\]/);
  // 无 parent 的普通主题页保持平铺
  const flat = buildIndex({ theme: [{ id: 'a', title: 'A' }, { id: 'b', title: 'B' }] });
  assert.match(flat, /- \[\[a\]\]\n- \[\[b\]\]/);
});

test('finalizeSync 自愈：指纹里的 sha 不是 HEAD 祖先 → 重盖成 HEAD（不再永 stale）', () => {
  // 2026-11-30 threat-intel 事故的防线：即使有人（或 LLM）把远端 main 的 sha 写进
  // frontmatter / fingerprints，下一次 finalize 也必须把它拉回当前 HEAD，而不是沿用。
  const root = gitRepo();
  try {
    const lore = join(root, '.lore');
    const themeDir = join(lore, 'wiki', 'theme');
    mkdirSync(themeDir, { recursive: true });
    const pagePath = join(themeDir, 'quality.md');
    writeFileSync(pagePath, tokenPage('Quality', 'q'));
    finalizeSync(lore, '2026-06-02T00:00:00Z');
    const head = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: root }).toString().trim();

    // 造一个非祖先 sha：side 分支上的提交（HEAD 看不到）
    const mainBranch = execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: root }).toString().trim();
    execFileSync('git', ['checkout', '-q', '-b', 'side'], { cwd: root });
    execFileSync('git', ['commit', '-q', '--allow-empty', '-m', 'remote-only'], { cwd: root });
    const sideSha = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: root }).toString().trim();
    execFileSync('git', ['checkout', '-q', mainBranch], { cwd: root });

    // 污染：页面与指纹都指向 side，正文不动（prose_hash 保持上一轮）
    const fpPath = join(lore, '.state', 'fingerprints.json');
    const fps = JSON.parse(readFileSync(fpPath, 'utf8'));
    assert.ok(fps['theme/quality.md'], 'first finalize must write fingerprints');
    fps['theme/quality.md'].prose_sha = sideSha;
    writeFileSync(fpPath, JSON.stringify(fps, null, 2) + '\n');
    writeFileSync(pagePath, readFileSync(pagePath, 'utf8').replace(/^code_sha: .*$/m, `code_sha: ${sideSha}`));

    finalizeSync(lore, '2026-06-03T00:00:00Z');

    assert.match(readFileSync(pagePath, 'utf8'), new RegExp(`code_sha: ${head}`));   // 页面盖回 HEAD
    assert.equal(JSON.parse(readFileSync(fpPath, 'utf8'))['theme/quality.md'].prose_sha, head);   // 指纹自愈
  } finally { rmSync(root, { recursive: true, force: true }); }
});
