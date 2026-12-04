// test/lint.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import {
  lintOrphans, lintMissing, lintStale, lintUnfolded, lintTrailerOnly, lint, lintDeepConfig, componentScopes,
  moduleNameIndex,
} from '../lib/lint.js';

function tmpDir() { return mkdtempSync(join(tmpdir(), 'lore-lint-')); }

test('lintOrphans: page ids not matching any code_root last-segment', () => {
  assert.deepEqual(lintOrphans(['lib', 'gone'], ['lib', 'src/pkg']), ['gone']);
  assert.deepEqual(lintOrphans(['lib', 'pkg'], ['lib', 'src/pkg']), []);   // pkg ← src/pkg
});

test('lintMissing: code_root last-segments with no page', () => {
  assert.deepEqual(lintMissing(['lib'], ['lib', 'src/pkg']), ['pkg']);     // pkg page missing
  assert.deepEqual(lintMissing(['lib', 'pkg'], ['lib', 'src/pkg']), []);
});

test('lintStale: 按页源范围计数；源未动过的页不算 stale；无 scope 兜底全仓', () => {
  const pages = [
    { id: 'a', code_sha: 'old1234' },
    { id: 'b', code_sha: 'cur5678' },   // 自身源范围 0 提交 → 不算 stale
    { id: 'c', code_sha: '' },           // 未 finalize → 跳过
  ];
  const scopes = new Map([['a', ['lib/a.js']], ['b', ['lib/b.js']]]);
  const countSince = (sha, paths) => (sha === 'old1234' && paths?.[0] === 'lib/a.js' ? 3 : 0);
  assert.deepEqual(lintStale(pages, scopes, countSince), [
    { page: 'a', code_sha: 'old1234', behind: 3 },
  ]);
  // 孤儿页（不在 scopes 内）→ pathspec 缺省 = 全仓口径
  const global = (sha, paths) => (paths === undefined ? 2 : 0);
  assert.deepEqual(lintStale([{ id: 'gone', code_sha: 'old1234' }], scopes, global), [
    { page: 'gone', code_sha: 'old1234', behind: 2 },
  ]);
});

test('componentScopes: 鸟瞰页 = 整个 code_root；深度页 = resolver 找到的源文件', () => {
  const root = gitRepo();
  try {
    mkdirSync(join(root, 'lib'), { recursive: true });
    writeFileSync(join(root, 'lib', 'a.js'), 'export const a = 1;');
    writeFileSync(join(root, 'lib', 'b.js'), 'export const b = 2;');
    const scopes = componentScopes(['lib'], { lib: { order: ['a'] } }, root);
    assert.deepEqual(scopes.get('lib'), ['lib']);            // 鸟瞰页看整个 lib/
    assert.deepEqual(scopes.get('a'), ['lib/a.js']);         // 深度页只看自己的源文件
  } finally { rmSync(root, { recursive: true, force: true }); }
});

function gitRepo() {
  const root = tmpDir();
  execFileSync('git', ['init', '-q'], { cwd: root });
  execFileSync('git', ['config', 'user.email', 't@t'], { cwd: root });
  execFileSync('git', ['config', 'user.name', 't'], { cwd: root });
  writeFileSync(join(root, 'f.txt'), 'x');
  execFileSync('git', ['add', '.'], { cwd: root });
  execFileSync('git', ['commit', '-qm', 'c1'], { cwd: root });
  return root;
}
function page(loreDir, id, codeSha) {
  const dir = join(loreDir, 'wiki', 'component');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${id}.md`), `---\ntitle: ${id}\ncode_sha: ${codeSha}\n---\n# ${id}\n\n\`\`\`mermaid\nflowchart TD\n  A --> B\n\`\`\`\n`);
}

test('lint orchestrator reports stale + orphan + missing', () => {
  const root = gitRepo();   // has commit c1
  try {
    const lore = join(root, '.lore');
    mkdirSync(lore, { recursive: true });
    const sha1 = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: root }).toString().trim();
    // a second commit that TOUCHES lib/ so HEAD advances past sha1 (scoped: root-level files no longer count)
    mkdirSync(join(root, 'lib'), { recursive: true });
    writeFileSync(join(root, 'lib', 'x.js'), 'export const z = 3;');
    execFileSync('git', ['add', '.'], { cwd: root });
    execFileSync('git', ['commit', '-qm', 'c2'], { cwd: root });

    writeFileSync(join(lore, 'config.yml'), '    code_roots: [lib, site]\n');
    page(lore, 'lib', sha1);    // stale: page stamped at c1, HEAD now at c2 → behind 1
    page(lore, 'gone', execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: root }).toString().trim());   // orphan, current sha → not stale
    // 'site' code_root has no page → missing

    const r = lint({ loreDir: lore });
    assert.deepEqual(r.stale.map(s => s.page), ['lib']);
    assert.equal(r.stale[0].behind, 1);          // exactly 1 commit behind (real reachable sha)
    assert.deepEqual(r.orphans, ['gone']);
    assert.deepEqual(r.missing, ['site']);
    assert.equal(r.clean, false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('lint: clean repo → clean:true', () => {
  const root = gitRepo();
  try {
    const lore = join(root, '.lore');
    mkdirSync(lore, { recursive: true });
    const cur = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: root }).toString().trim();
    writeFileSync(join(lore, 'config.yml'), '    code_roots: [lib]\n');
    page(lore, 'lib', cur);   // current sha, matches root → no drift
    const r = lint({ loreDir: lore });
    // P3 起返回值多了 gates / warnings / summary / passed；legacy 字段口径不变。
    const legacy = {
      stale: r.stale, orphans: r.orphans, missing: r.missing, unfolded: r.unfolded,
      trailerOnly: r.trailerOnly, deepConfig: r.deepConfig, clean: r.clean,
    };
    // mermaid / missing-diagram / missing-mechanism / theme-deep 已删除（P4b）——返回值不再有这些键。
    assert.deepEqual(legacy, { stale: [], orphans: [], missing: [], unfolded: [], trailerOnly: [], deepConfig: [], clean: true });
    assert.equal('mermaid' in r, false);
    assert.equal('themeDeep' in r, false);
    assert.equal(typeof r.passed, 'boolean');
    assert.equal(typeof r.summary.unhandled, 'number');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('CLI: prints report and exits 0 (drift)', () => {
  const root = gitRepo();
  try {
    const lore = join(root, '.lore');
    mkdirSync(lore, { recursive: true });
    writeFileSync(join(lore, 'config.yml'), '    code_roots: [lib, site]\n');
    page(lore, 'gone', '');   // orphan
    const out = execFileSync('node', ['lib/lint.js', lore], { cwd: process.cwd() }).toString();
    assert.match(out, /orphans/);
    assert.match(out, /gone/);
    assert.match(out, /missing/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('CLI: clean repo prints clean and exits 0', () => {
  const root = gitRepo();
  try {
    const lore = join(root, '.lore');
    mkdirSync(lore, { recursive: true });
    const cur = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: root }).toString().trim();
    writeFileSync(join(lore, 'config.yml'), '    code_roots: [lib]\n');
    page(lore, 'lib', cur);
    const out = execFileSync('node', ['lib/lint.js', lore], { cwd: process.cwd() }).toString();
    assert.match(out, /clean/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// ---- P3 新 stale 口径：map.json 的 sources + 页 frontmatter 的 code_sha ----
function writeMapAt(lore, modules) {
  return writeFileSync(join(lore, 'map.json'), JSON.stringify({
    version: 1,
    generated: { at: '2026-12-05T00:00:00Z', sha: null, extractor: 'builtin-1', cache: { hit: 0, miss: 0, corrupt: false } },
    modules: modules.map(m => ({
      id: m.id, sources: m.sources, extracted: true, language: 'js',
      layer: 0, layerName: '入口层', depth: 0, fanIn: 0, fanOut: 0,
      upstream: [], downstream: [], entryScore: 0, reasons: [],
    })),
    edges: [], entryPoints: [], tour: [], unresolved: [],
  }, null, 2) + '\n');
}

function writeNewPage(lore, moduleId, codeSha) {
  const slug = moduleId.replaceAll('/', '__');
  const dir = join(lore, 'wiki', 'component');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, slug + '.md'), [
    '---', 'title: ' + moduleId, 'summary: 一句话', 'module: ' + moduleId,
    'layer: 0', 'layer_name: 入口层', 'tour_step:', 'code_sha: ' + codeSha,
    'last_updated: 2026-12-05', '---', '# ' + moduleId, '',
  ].join('\n'));
}

test('integration (新口径): map.json + 页 frontmatter code_sha —— 模块源的新提交让页 stale', () => {
  const root = gitRepo();
  try {
    mkdirSync(join(root, 'lib'), { recursive: true });
    writeFileSync(join(root, 'lib', 'a.js'), 'export const x = 1;');
    execFileSync('git', ['add', '.'], { cwd: root });
    execFileSync('git', ['commit', '-qm', 'baseline'], { cwd: root });
    const sha = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: root }).toString().trim();
    const lore = join(root, '.lore');
    mkdirSync(lore, { recursive: true });
    writeMapAt(lore, [{ id: 'lib/a.js', sources: ['lib/a.js'] }]);
    writeNewPage(lore, 'lib/a.js', sha);
    assert.deepEqual(lint({ loreDir: lore }).stale, []);   // 页 sha == 最新提交 → 不 stale
    writeFileSync(join(root, 'lib', 'a.js'), 'export const x = 2;');
    execFileSync('git', ['add', '.'], { cwd: root });
    execFileSync('git', ['commit', '-qm', 'change a'], { cwd: root });
    const r = lint({ loreDir: lore });
    assert.deepEqual(r.stale.map(s => s.page), ['lib/a.js']);
    assert.ok(r.stale[0].behind >= 1);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('integration (新口径): 只动 lib/a.js 的提交 → 只有该模块页 stale（site 页不误报）', () => {
  const root = gitRepo();
  try {
    mkdirSync(join(root, 'lib'), { recursive: true });
    mkdirSync(join(root, 'site'), { recursive: true });
    writeFileSync(join(root, 'lib', 'a.js'), 'export const x = 1;');
    writeFileSync(join(root, 'site', 'index.html'), '<html></html>');
    execFileSync('git', ['add', '.'], { cwd: root });
    execFileSync('git', ['commit', '-qm', 'baseline'], { cwd: root });
    const sha = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: root }).toString().trim();
    const lore = join(root, '.lore');
    mkdirSync(lore, { recursive: true });
    writeMapAt(lore, [
      { id: 'lib/a.js', sources: ['lib/a.js'] },
      { id: 'site/index.html', sources: ['site/index.html'] },
    ]);
    writeNewPage(lore, 'lib/a.js', sha);
    writeNewPage(lore, 'site/index.html', sha);
    assert.equal(lint({ loreDir: lore }).stale.length, 0);
    writeFileSync(join(root, 'lib', 'a.js'), 'export const x = 2;');   // 只动 lib/a.js
    execFileSync('git', ['add', '.'], { cwd: root });
    execFileSync('git', ['commit', '-qm', 'lib change'], { cwd: root });
    const r = lint({ loreDir: lore });
    assert.deepEqual(r.stale.map(s => s.page), ['lib/a.js']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

function wikiPage(loreDir, axis, id, frontmatter, body) {
  const dir = join(loreDir, 'wiki', axis);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${id}.md`), `---\n${frontmatter}\n---\n${body}`);
}

// ---- trailer-only 闸门（不变量⑦「无正文不写 why」的会红规则）----

function journalLine(lore, atoms) {
  const dir = join(lore, 'journal', '2026', '09');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, '2026-09-09.ndjson'), atoms.map(a => JSON.stringify(a)).join('\n') + '\n');
}

test('lintTrailerOnly: 原子 why 剥完为空 → 报；有正文（哪怕带 trailer 行）→ 不报', () => {
  const root = tmpDir();
  try {
    const lore = join(root, '.lore');
    journalLine(lore, [
      { id: 'commit:bad', ts: '2026-09-01T00:00:00Z', kind: 'commit', why: 'Co-Authored-By: X <x@y>' },
      { id: 'commit:signed', ts: '2026-09-02T00:00:00Z', kind: 'commit', why: 'Signed-off-by: Y <y@z>' },
      { id: 'commit:gen', ts: '2026-09-03T00:00:00Z', kind: 'commit', why: '🤖 Generated with [Claude Code](https://claude.com/claude-code)' },
      { id: 'commit:good', ts: '2026-09-04T00:00:00Z', kind: 'commit', why: '真的原因\n\nCo-Authored-By: X <x@y>' },
      { id: 'commit:blank', ts: '2026-09-05T00:00:00Z', kind: 'commit', why: '   ' },
      { id: 'commit:none', ts: '2026-09-06T00:00:00Z', kind: 'commit' },
    ]);
    const out = lintTrailerOnly(lore);
    assert.deepEqual(out.map(t => t.where), ['commit:bad', 'commit:signed', 'commit:gen']);
    assert.equal(out.every(t => t.kind === 'atom'), true);
    assert.match(out[0].excerpt, /Co-Authored-By/);
    // 干净样例（只有正文 why / 空 why / 无 why）→ 一条都不报
    const clean = join(tmpDir(), '.lore');
    journalLine(clean, [{ id: 'commit:ok', ts: '2026-09-01T00:00:00Z', kind: 'commit', why: '有正文' }]);
    assert.deepEqual(lintTrailerOnly(clean), []);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('lintTrailerOnly: 已 finalize 页出现 bare trailer 行 → 报；未 finalize / fenced code / inline span → 不报', () => {
  const root = tmpDir();
  try {
    const lore = join(root, '.lore');
    // 已 finalize 且正文有独立成行的 trailer → 无正文的 why 被物化进页
    wikiPage(lore, 'component', 'bad', 'title: B\ncode_sha: abc1234', '# B\n\nCo-Authored-By: Claude <n@a>\n');
    // 已 finalize 但 trailer 只是正文里被引用 → 不报
    wikiPage(lore, 'component', 'good', 'title: G\ncode_sha: abc1234', '# G\n\n真的原因，正文提到 Co-Authored-By: X 会被剥掉。\n');
    // 未 finalize（无 code_sha）→ 不查，同 lintUnfolded
    wikiPage(lore, 'component', 'presync', 'title: P', '# P\n\nCo-Authored-By: X <x@y>\n');
    // fenced code / inline code span 里的字面引用 → 不报
    wikiPage(lore, 'component', 'fenced', 'title: F\ncode_sha: abc1234', '# F\n\n```\nCo-Authored-By: X\n```\n');
    wikiPage(lore, 'component', 'span', 'title: S\ncode_sha: abc1234', '# S\n\n机制：`Co-Authored-By: X` 会被剥。\n');
    const out = lintTrailerOnly(lore);
    assert.deepEqual(out.map(t => t.where), ['component/bad.md']);
    assert.equal(out[0].kind, 'page');
    assert.equal(out[0].line, 3);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('lint: trailer-only 使 clean 变红，并在 CLI 输出里可见', () => {
  const root = gitRepo();
  try {
    const lore = join(root, '.lore');
    mkdirSync(lore, { recursive: true });
    const cur = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: root }).toString().trim();
    writeFileSync(join(lore, 'config.yml'), '    code_roots: [lib]\n');
    page(lore, 'lib', cur);
    assert.equal(lint({ loreDir: lore }).clean, true);          // 干净基线
    journalLine(lore, [{ id: 'commit:bad', ts: '2026-09-01T00:00:00Z', kind: 'commit', why: 'Co-Authored-By: X <x@y>' }]);
    const r = lint({ loreDir: lore });
    assert.equal(r.trailerOnly.length, 1);
    assert.equal(r.clean, false);
    const out = execFileSync('node', ['lib/lint.js', lore], { cwd: process.cwd() }).toString();
    assert.match(out, /trailer-only \(1\)/);
    assert.match(out, /commit:bad/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('lintUnfolded: finalized page (has code_sha) still holding a literal token → flagged', () => {
  const root = tmpDir();
  try {
    const lore = join(root, '.lore');
    wikiPage(lore, 'component', 'lib', 'title: Lib\ncode_sha: abc1234', '# Lib\n\n## Decision history\n\n{{LORE_JOURNAL}}\n');
    assert.deepEqual(lintUnfolded(join(lore, 'wiki')), ['component/lib.md']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('lintUnfolded: finalized page without token → not flagged', () => {
  const root = tmpDir();
  try {
    const lore = join(root, '.lore');
    wikiPage(lore, 'component', 'lib', 'title: Lib\ncode_sha: abc1234', '# Lib\n\nclean body\n');
    assert.deepEqual(lintUnfolded(join(lore, 'wiki')), []);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('lintUnfolded: pre-sync page (no code_sha) with token → not flagged (legit pre-fold state)', () => {
  const root = tmpDir();
  try {
    const lore = join(root, '.lore');
    wikiPage(lore, 'component', 'lib', 'title: Lib', '# Lib\n\n## Decision history\n\n{{LORE_JOURNAL}}\n');
    assert.deepEqual(lintUnfolded(join(lore, 'wiki')), []);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('lintUnfolded: 只扫 component 轴（theme / flow 轴已删除，P4b）', () => {
  const root = tmpDir();
  try {
    const lore = join(root, '.lore');
    wikiPage(lore, 'component', 'lib', 'title: Lib\nmodule: lib/a.js\ncode_sha: abc1234', '# Lib\n\n## 07 决策史\n\n{{LORE_JOURNAL}}\n');
    wikiPage(lore, 'theme', 'quality', 'title: Quality\ncode_sha: abc1234', '# Quality\n\n## 07 决策史\n\n{{LORE_JOURNAL}}\n');
    assert.deepEqual(lintUnfolded(join(lore, 'wiki')), ['component/lib.md']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('lint orchestrator flags unfolded (finalized page with literal token) → clean:false', () => {
  const root = gitRepo();
  try {
    const lore = join(root, '.lore');
    mkdirSync(lore, { recursive: true });
    const cur = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: root }).toString().trim();
    writeFileSync(join(lore, 'config.yml'), '    code_roots: [lib]\n');
    // current sha → not stale; matches root → not orphan/missing; but carries a literal token
    wikiPage(lore, 'component', 'lib', `title: Lib\ncode_sha: ${cur}`, '# Lib\n\n## Decision history\n\n{{LORE_JOURNAL}}\n');
    const r = lint({ loreDir: lore });
    assert.deepEqual(r.unfolded, ['component/lib.md']);
    assert.equal(r.clean, false);
    assert.deepEqual(r.stale, []);
    assert.deepEqual(r.orphans, []);
    assert.deepEqual(r.missing, []);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('CLI: reports unfolded literal token and exits 0', () => {
  const root = gitRepo();
  try {
    const lore = join(root, '.lore');
    mkdirSync(lore, { recursive: true });
    const cur = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: root }).toString().trim();
    writeFileSync(join(lore, 'config.yml'), '    code_roots: [lib]\n');
    wikiPage(lore, 'component', 'lib', `title: Lib\ncode_sha: ${cur}`, '# Lib\n\n## Decision history\n\n{{LORE_JOURNAL}}\n');
    const out = execFileSync('node', ['lib/lint.js', lore], { cwd: process.cwd() }).toString();
    assert.match(out, /unfolded/);
    assert.match(out, /component\/lib\.md/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// --- 实扫暴露的两个误报修复 ---

test('lintUnfolded: 哨兵区内/inline code span 里的字面 token 引用不算残留', () => {
  const root = tmpDir();
  try {
    const lore = join(root, '.lore');
    // 决策史哨兵区内提到 token（commit message 字面引用）→ 不报
    wikiPage(lore, 'component', 'a', 'title: A\ncode_sha: x',
      '# A\n\n## 07 决策史\n\n<!-- LORE_JOURNAL:START -->\n- **fix: fold {{LORE_JOURNAL}} exactly once** (abc, 2026-06-04)\n<!-- LORE_JOURNAL:END -->\n');
    // 正文反引号 code span 引用 → 不报
    wikiPage(lore, 'component', 'b', 'title: B\ncode_sha: x',
      '# B\n\n## 07 决策史\n\n机制：`{{LORE_JOURNAL}}` token 在首次 finalize 跳变。\n');
    // 裸 token（真残留）→ 报
    wikiPage(lore, 'component', 'c', 'title: C\ncode_sha: x', '# C\n\n## 07 决策史\n\n{{LORE_JOURNAL}}\n');
    assert.deepEqual(lintUnfolded(join(lore, 'wiki')), ['component/c.md']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('决策史闸 scoped 到 07 节：08 术语解释里的令牌文本不算 unfolded，07 节残留才算', () => {
  const { root, lore } = gateLore();
  try {
    const glossarySection = [
      '', '## 08 本页用到的词', '',
      '- 决策史占位令牌 {{LORE_JOURNAL}}，finalize 时展开成时间线。', '',
    ].join('\n');

    // 07 节已正常物化；令牌字面量只出现在 08 的术语人话里 → 不报 unfolded
    // （2026-12-05 真实跑页 5 页全误报的回归）
    writeGatePage(lore, fullPageText() + glossarySection);
    let r = lint({ loreDir: lore });
    assert.deepEqual(r.unfolded, []);
    assert.deepEqual(warningsOf(r, 'decision-history').map(w => w.key), []);

    // 07 节哨兵区之外残留裸令牌 → 报
    writeGatePage(lore, fullPageText().replace('<!-- LORE_JOURNAL:END -->', '<!-- LORE_JOURNAL:END -->\n\n{{LORE_JOURNAL}}') + glossarySection);
    r = lint({ loreDir: lore });
    assert.equal(r.unfolded.length, 1, JSON.stringify(r.unfolded));
    assert.ok(warningsOf(r, 'decision-history').some(w => w.key === 'unfolded'));

    // 07 节里的行内代码引用不算残留（08 仍含令牌文本）
    writeGatePage(lore, fullPageText().replace('<!-- LORE_JOURNAL:END -->', '<!-- LORE_JOURNAL:END -->\n\n机制：`{{LORE_JOURNAL}}` 是占位令牌。') + glossarySection);
    r = lint({ loreDir: lore });
    assert.deepEqual(r.unfolded, []);
    assert.deepEqual(warningsOf(r, 'decision-history').map(w => w.key), []);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('lintUnfolded: 只有 08 节含令牌文本 / 没有决策史节 → 不报（哨兵只属于 07 节）', () => {
  const root = tmpDir();
  try {
    const lore = join(root, '.lore');
    wikiPage(lore, 'component', 'glossary-only', 'title: G\ncode_sha: x',
      '# G\n\n## 08 本页用到的词\n\n- 决策史占位令牌 {{LORE_JOURNAL}}，finalize 时展开。\n');
    wikiPage(lore, 'component', 'no-dh', 'title: N\ncode_sha: x', '# N\n\n正文提到 {{LORE_JOURNAL}} 但没有决策史节。\n');
    assert.deepEqual(lintUnfolded(join(lore, 'wiki')), []);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('lintOrphans/lintMissing: deep 页不是孤儿、deep 缺页要报', () => {
  // deep 声明的子模块页是合法 component 页
  assert.deepEqual(lintOrphans(['lib', 'sync', 'rogue'], ['lib'], { lib: { order: ['sync'], groups: [] } }), ['rogue']);
  assert.deepEqual(lintMissing(['lib'], ['lib'], { lib: { order: ['sync'], groups: [] } }), ['sync']);
  // 不传 deep → 行为同旧（向后兼容）
  assert.deepEqual(lintOrphans(['lib', 'sync'], ['lib']), ['sync']);
});

test('lintUnfolded: finalized page with localized decision-history heading and literal token → flagged', () => {
  const root = tmpDir();
  try {
    const lore = join(root, '.lore');
    wikiPage(lore, 'component', 'lib', 'title: Lib\ncode_sha: abc1234', '# Lib\n\n## 决策历史\n\n{{LORE_JOURNAL}}\n');
    assert.deepEqual(lintUnfolded(join(lore, 'wiki')), ['component/lib.md']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('lintDeepConfig: accepts configured code roots and nested roots', () => {
  const root = tmpDir();
  try {
    mkdirSync(join(root, 'mal_analyze', 'native_enrichment'), { recursive: true });
    writeFileSync(join(root, 'mal_analyze', 'cli.py'), '');
    writeFileSync(join(root, 'mal_analyze', 'native_enrichment', 'startup_paths.py'), '');
    assert.deepEqual(lintDeepConfig(root, ['mal_analyze'], {
      mal_analyze: { order: ['cli'], groups: [] },
      'mal_analyze/native_enrichment': { order: ['startup_paths'], groups: [] },
    }), []);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('lintDeepConfig: rejects bare subpackages and similar prefixes', () => {
  const root = tmpDir();
  try {
    mkdirSync(join(root, 'mal_analyze'), { recursive: true });
    assert.deepEqual(lintDeepConfig(root, ['mal_analyze'], {
      native_enrichment: { order: ['startup_paths'], groups: [] },
      'mal_analyze_extra/sub': { order: ['x'], groups: [] },
    }), [
      { kind: 'invalid-root', deepRoot: 'native_enrichment', message: 'deep root must equal a code_root or be its child' },
      { kind: 'invalid-root', deepRoot: 'mal_analyze_extra/sub', message: 'deep root must equal a code_root or be its child' },
    ]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('lintDeepConfig: reports missing and ambiguous direct sources', () => {
  const root = tmpDir();
  try {
    mkdirSync(join(root, 'pkg'), { recursive: true });
    writeFileSync(join(root, 'pkg', 'entry.py'), '');
    writeFileSync(join(root, 'pkg', 'entry.js'), '');
    assert.deepEqual(lintDeepConfig(root, ['pkg'], {
      pkg: { order: ['absent', 'entry', 'missing.sh'], groups: [] },
    }), [
      { kind: 'missing-source', deepRoot: 'pkg', mod: 'absent', message: 'no supported source file found for pkg/absent' },
      { kind: 'ambiguous-source', deepRoot: 'pkg', mod: 'entry', candidates: ['pkg/entry.js', 'pkg/entry.py'], message: 'multiple supported source files found for pkg/entry — pin one: entry.js / entry.py' },
      { kind: 'missing-source', deepRoot: 'pkg', mod: 'missing.sh', expected: 'pkg/missing.sh', message: 'no supported source file found for pkg/missing.sh (pinned file)' },
    ]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('invalid deep roots do not legitimize their module ids', () => {
  const deep = { native_enrichment: { order: ['startup_paths'], groups: [] } };
  assert.deepEqual(lintOrphans(['startup_paths'], ['mal_analyze'], deep), ['startup_paths']);
});

test('valid deep roots keep configured module ids legal when source resolution fails', () => {
  const root = tmpDir();
  try {
    mkdirSync(join(root, 'pkg'), { recursive: true });
    const deep = { pkg: { order: ['absent'], groups: [] } };
    assert.deepEqual(lintOrphans(['absent'], ['pkg'], deep, root), []);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('legalIds normalizes explicit file entries to base ids', () => {
  const root = tmpDir();
  try {
    mkdirSync(join(root, 'scripts'), { recursive: true });
    writeFileSync(join(root, 'scripts', 'e2e_smoke.py'), '');
    writeFileSync(join(root, 'scripts', 'e2e_smoke.sh'), '');
    const deep = { scripts: { order: ['e2e_smoke.sh'], groups: [] } };
    assert.deepEqual(lintOrphans(['e2e_smoke'], ['scripts'], deep, root), []);   // 页 id 是基名 → 不孤儿
    assert.deepEqual(lintMissing(['scripts', 'e2e_smoke'], ['scripts'], deep, root), []);   // 基名页 + code_root 页都在 → 不报缺
    assert.deepEqual(lintMissing(['scripts'], ['scripts'], deep, root), ['e2e_smoke']);   // 页真缺时按基名报
    // 纯配置分支（无 repoRoot，不碰 fs）
    assert.deepEqual(lintOrphans(['e2e_smoke'], ['scripts'], deep), []);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('lintDeepConfig: two explicit pins same base → collision-source diagnostic renders both raw entries', () => {
  const root = tmpDir();
  try {
    mkdirSync(join(root, 'pkg'), { recursive: true });
    writeFileSync(join(root, 'pkg', 'entry.py'), '');
    writeFileSync(join(root, 'pkg', 'entry.sh'), '');
    assert.deepEqual(lintDeepConfig(root, ['pkg'], {
      pkg: { order: ['entry.py', 'entry.sh'], groups: [] },
    }), [
      { kind: 'collision-source', deepRoot: 'pkg', mod: 'entry', conflictEntry: 'entry.sh', message: '"entry.py" and "entry.sh" resolve to same page id — keep one' },
    ]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('lint deepConfig diagnostics make lint unclean and appear in CLI output', () => {
  const root = gitRepo();
  try {
    const lore = join(root, '.lore');
    mkdirSync(join(root, 'mal_analyze'), { recursive: true });
    mkdirSync(lore, { recursive: true });
    writeFileSync(join(lore, 'config.yml'), '    code_roots: [mal_analyze]\n    deep:\n      native_enrichment: [startup_paths]\n');
    const result = lint({ loreDir: lore });
    assert.equal(result.deepConfig[0].kind, 'invalid-root');
    assert.equal(result.clean, false);
    const out = execFileSync('node', ['lib/lint.js', lore], { cwd: process.cwd() }).toString();
    assert.match(out, /deep-config \(1\)/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// ---- P3 五道闸 + pitfalls + gates.json 处置（规格 §9） ----
const BT = String.fromCharCode(96);

function gateLore() {
  const root = tmpDir();
  const lore = join(root, '.lore');
  mkdirSync(lore, { recursive: true });
  const map = {
    version: 1,
    generated: { at: '2026-12-05T00:00:00Z', sha: null, extractor: 'builtin-1', cache: { hit: 0, miss: 0, corrupt: false } },
    modules: [{
      id: 'lib/a.js', sources: ['lib/a.js'], extracted: true, language: 'js',
      layer: 0, layerName: '入口层', depth: 0, fanIn: 0, fanOut: 0,
      upstream: [], downstream: [], entryScore: 0, reasons: [],
    }],
    edges: [], entryPoints: [], tour: [], unresolved: [],
  };
  writeFileSync(join(lore, 'map.json'), JSON.stringify(map, null, 2) + '\n');
  return { root, lore, map };
}

function fullPageText({
  summary = '一句话', thirtySeconds = '三十秒能看懂。', breaksAt = '前台不会替你干活',
  pitfalls = ['坑 @ lib/a.js'], moduleId = 'lib/a.js', layer = 0, layerName = '入口层', tourStep = 0, extra03 = '',
} = {}) {
  const lines = [
    '---', 'title: ' + moduleId, 'summary: ' + summary, 'module: ' + moduleId,
    'layer: ' + layer, 'layer_name: ' + layerName, 'tour_step: ' + tourStep,
    'code_sha: abc1234', 'last_updated: 2026-12-05', '---', '# ' + moduleId, '',
    '## 01 一句话', '', summary, '',
    '## 02 可以把它想成', '', '**像公司前台**', '', '这个比方在哪里不成立：' + breaksAt, '',
    '## 03 30 秒看懂', '', thirtySeconds + extra03, '',
    '## 04 它在全局里的位置', '',
    '| 关系 | 模块 | 说明 |', '| --- | --- | --- |',
    '| 它用谁 | 无 | downstream |', '| 谁用它 | 无 | upstream |', '| 同一层 | 无 | layer |', '',
    '## 05 入口与约定', '',
    '- 源文件：`lib/a.js`', '- 解析：已抽取（js）', '- 未解析的引用：无', '',
    '## 06 坑与边界', '', ...pitfalls.map(p => '- ' + p), '',
    '## 07 决策史', '', '<!-- LORE_JOURNAL:START -->', '暂无', '<!-- LORE_JOURNAL:END -->',
  ];
  return lines.join('\n') + '\n';
}

function writeGatePage(lore, text, moduleId = 'lib/a.js') {
  const dir = join(lore, 'wiki', 'component');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, moduleId.replaceAll('/', '__') + '.md'), text);
}

const warningsOf = (r, gate) => r.warnings.filter(w => w.gate === gate);

test('长度闸：41 字 / 301 字必红；40 / 300 放行；warn 语义下通过 = 无未处理 + 无 blocked', () => {
  const { root, lore } = gateLore();
  try {
    writeGatePage(lore, fullPageText({ summary: '字'.repeat(40) }));
    let r = lint({ loreDir: lore });
    assert.deepEqual(warningsOf(r, 'length'), []);
    assert.equal(r.passed, true, JSON.stringify(r.warnings));
    assert.equal(r.summary.unhandled, 0);

    writeGatePage(lore, fullPageText({ summary: '字'.repeat(41) }));
    r = lint({ loreDir: lore });
    assert.equal(warningsOf(r, 'length').length, 1);
    assert.equal(warningsOf(r, 'length')[0].key, 'summary');
    assert.equal(r.passed, false);

    writeGatePage(lore, fullPageText({ summary: '字'.repeat(40), thirtySeconds: '字'.repeat(301) }));
    r = lint({ loreDir: lore });
    assert.ok(warningsOf(r, 'length').some(w => w.key === 'thirtySeconds'));

    writeGatePage(lore, fullPageText({ summary: '字'.repeat(40), thirtySeconds: '字'.repeat(300) }));
    r = lint({ loreDir: lore });
    assert.deepEqual(warningsOf(r, 'length'), []);
    assert.equal(r.passed, true);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('类比闸：删掉 breaksAt 必红；写回即放行；仓库级比喻冲突也红', () => {
  const { root, lore } = gateLore();
  try {
    const noBreaks = fullPageText().replace(/^这个比方在哪里不成立.*$/m, '');
    writeGatePage(lore, noBreaks);
    let r = lint({ loreDir: lore });
    assert.ok(warningsOf(r, 'analogy').some(w => w.key === 'breaksAt'));
    assert.equal(r.passed, false);

    writeGatePage(lore, fullPageText());
    r = lint({ loreDir: lore });
    assert.deepEqual(warningsOf(r, 'analogy'), []);

    writeFileSync(join(lore, 'glossary.json'), JSON.stringify({
      version: 1, metaphor: 'journal = 账本', terms: [],
    }) + '\n');
    writeGatePage(lore, fullPageText().replace('**像公司前台**', '**journal 像快递柜**'));
    r = lint({ loreDir: lore });
    assert.ok(warningsOf(r, 'analogy').some(w => w.key === 'repo-conflict:journal'));
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('结构闸：map.json 的 layer 改一格 → 必红；机械戳缺失 / 抽取值不符也红', () => {
  const { root, lore, map } = gateLore();
  try {
    writeGatePage(lore, fullPageText());
    let r = lint({ loreDir: lore });
    assert.equal(warningsOf(r, 'structure').length, 0, JSON.stringify(r.warnings));
    assert.equal(r.passed, true);

    const changed = JSON.parse(JSON.stringify(map));
    changed.modules[0].layer = 1;
    changed.modules[0].layerName = '编排层';
    writeFileSync(join(lore, 'map.json'), JSON.stringify(changed, null, 2) + '\n');
    r = lint({ loreDir: lore });
    const keys = warningsOf(r, 'structure').map(w => w.key);
    assert.ok(keys.includes('layer'), JSON.stringify(keys));
    assert.ok(keys.includes('layer-name'));
    assert.equal(r.passed, false);

    // 机械戳缺失
    writeFileSync(join(lore, 'map.json'), JSON.stringify(map, null, 2) + '\n');
    writeGatePage(lore, fullPageText().replace(/^last_updated: .*$/m, ''));
    r = lint({ loreDir: lore });
    assert.ok(warningsOf(r, 'structure').some(w => w.key === 'stamps'));

    // 入口表与抽取结果不符
    writeGatePage(lore, fullPageText().replace('- 解析：已抽取（js）', '- 解析：未抽取（只保证文件级依赖）'));
    r = lint({ loreDir: lore });
    assert.ok(warningsOf(r, 'structure').some(w => w.key === 'extracted'));
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('术语闸：塞一条未解释行话必红；就地解释 / 术语表白名单放行', () => {
  const { root, lore } = gateLore();
  try {
    // 候选来自跨页重复：LLM 在 a 页概览、b 页的非概览段。
    // 用缩写行话（LLM）而不是 camelCase 符号：符号已按规格 §9 ① 排除，只有真行话会报。
    const pageB = [
      '---', 'title: b', 'summary: 一句话', 'module: lib/b.js',
      'layer: 0', 'layer_name: 入口层', 'tour_step:', 'code_sha: abc1234', 'last_updated: 2026-12-05', '---',
      '# lib/b.js', '', '## 04 它在全局里的位置', '', 'LLM 只在这里出现。',
    ].join('\n') + '\n';
    writeGatePage(lore, pageB, 'lib/b.js');

    writeGatePage(lore, fullPageText({ extra03: 'LLM 每轮重写。' }));
    let r = lint({ loreDir: lore });
    const terms = warningsOf(r, 'terminology');
    const termWarning = terms.find(w => w.key === 'term:LLM');
    assert.ok(termWarning, JSON.stringify(terms));
    // 告警要说清怎么消掉：补进 glossary（可执行命令）或页内就地解释。
    assert.match(termWarning.message, /lore glossary --max \d+/);
    assert.match(termWarning.message, /就地解释/);
    assert.equal(r.passed, false);

    // 就地解释（括号）→ 放行
    writeGatePage(lore, fullPageText({ extra03: 'LLM（大语言模型）每轮重写。' }));
    r = lint({ loreDir: lore });
    assert.deepEqual(warningsOf(r, 'terminology'), []);

    // 术语表登记 → 白名单放行（即使没解释）
    writeGatePage(lore, fullPageText({ extra03: 'LLM 每轮重写。' }));
    writeFileSync(join(lore, 'glossary.json'), JSON.stringify({
      version: 1,
      terms: [{ term: 'LLM', plain: '会写字的大模型', appearsIn: ['lib/a.js', 'lib/b.js'], source: 'symbol', sourceHash: 'h1', metaphor: null }],
    }, null, 2) + '\n');
    r = lint({ loreDir: lore });
    assert.deepEqual(warningsOf(r, 'terminology'), []);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// 2026-12-05 真实页误报修复：CLAUDE.md 是 … / 裸词 / 路径 / 大小写归一
function pageBWith(bodyText) {
  return [
    '---', 'title: b', 'summary: 一句话', 'module: lib/b.js',
    'layer: 0', 'layer_name: 入口层', 'tour_step:', 'code_sha: abc1234', 'last_updated: 2026-12-05', '---',
    '# lib/b.js', '', '## 04 它在全局里的位置', '', bodyText, '',
  ].join('\n');
}

test('术语闸：「CLAUDE.md 是 …」视为就地解释；裸 CLAUDE 无解释仍报', () => {
  const { root, lore } = gateLore();
  try {
    // page B 提供跨页重复的候选；概览不读 04 节，所以它只负责让 CLAUDE 成为候选。
    writeGatePage(lore, pageBWith('CLAUDE.md 是项目记忆文件。'), 'lib/b.js');

    // 术语与解释句之间紧邻 .md 后缀 → 视为就地解释（真实页原句）
    writeGatePage(lore, fullPageText({ extra03: 'CLAUDE.md 是 Claude Code 的项目记忆文件。' }));
    let r = lint({ loreDir: lore });
    let claudeWarnings = warningsOf(r, 'terminology').filter(w => /^term:claude$/i.test(w.key));
    assert.deepEqual(claudeWarnings, [], JSON.stringify(warningsOf(r, 'terminology')));

    // 裸词、无解释 → 必须仍报（不降判定强度）；大小写归一后只报一条
    writeGatePage(lore, fullPageText({ extra03: 'CLAUDE 每轮重写所有页。' }));
    r = lint({ loreDir: lore });
    claudeWarnings = warningsOf(r, 'terminology').filter(w => /^term:claude$/i.test(w.key));
    assert.equal(claudeWarnings.length, 1, JSON.stringify(warningsOf(r, 'terminology')));
    assert.equal(claudeWarnings[0].key, 'term:CLAUDE');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('术语闸：lib/runAuto.js 这类路径命中视为文件名 → 不报（记进 info.terms.file）', () => {
  const { root, lore } = gateLore();
  try {
    writeGatePage(lore, pageBWith('runAuto 只在这里出现。'), 'lib/b.js');
    writeGatePage(lore, fullPageText({ extra03: '入口是 lib/runAuto.js，每轮重写。' }));
    const r = lint({ loreDir: lore });
    assert.deepEqual(warningsOf(r, 'terminology').filter(w => /runAuto/.test(w.key)), [], JSON.stringify(warningsOf(r, 'terminology')));
    // 文件名口径先于代码符号口径：命中全是「lib/runAuto.js」里的 → 记 file（而不是 symbol）。
    assert.ok(r.info.terminology.terms.file.includes('runAuto'), JSON.stringify(r.info.terminology));
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('术语闸：Foo 与 FOO 大小写归一 → 只报一条', () => {
  const { root, lore } = gateLore();
  try {
    // 裸写的大小写两种写法都成为候选（候选抽取本身大小写敏感；反引号写法属于代码符号，
    // 按规格 §9 ① 直接排除，不再参与大小写归一）。
    writeGatePage(lore, pageBWith('Foo 与 FOO 都出现在这里。'), 'lib/b.js');
    writeGatePage(lore, fullPageText({ extra03: 'Foo 与 FOO 每轮重写。' }));
    const r = lint({ loreDir: lore });
    const hits = warningsOf(r, 'terminology').filter(w => /^term:foo$/i.test(w.key));
    assert.equal(hits.length, 1, JSON.stringify(warningsOf(r, 'terminology')));
    assert.equal(hits[0].key, 'term:FOO');   // canonical = 候选排序里的第一个（FOO < Foo）
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('术语闸：本页自身模块名进隐含白名单（仅本页；同词在别的页仍报）', () => {
  const { root, lore } = gateLore();
  try {
    // fixture 的 map 不含 lib/confirm.js，所以这里测的是「本页自身名字」这条页面级白名单
    // （map 里存在该模块 → 规格 §9 ② 的模块名排除，另有用例）。
    // confirm 页的标题就是模块名 lib/confirm.js，概览段裸写 "Confirm"（大小写变体）且无解释 → 不报；
    // b 页出现同一个词且无解释 → 仍报（本页白名单不扩散到别的页）。
    writeGatePage(lore, fullPageText({ moduleId: 'lib/confirm.js', extra03: 'Confirm 负责交互确认。' }), 'lib/confirm.js');
    writeGatePage(lore, fullPageText({ moduleId: 'lib/b.js', extra03: 'Confirm 在 b 页出现。' }), 'lib/b.js');

    let r = lint({ loreDir: lore });
    let terms = warningsOf(r, 'terminology');
    const byKey = key => terms.filter(w => w.key.toLowerCase() === key);
    assert.deepEqual(byKey('term:confirm').map(w => w.page), ['lib/b.js'], JSON.stringify(terms));
    assert.ok(r.info.terminology.terms.module.includes('Confirm'), JSON.stringify(r.info.terminology));

    // b 页就地解释 → 放行（术语表白名单 / 本页自身名字两条之外，解释仍然管用）
    writeGatePage(lore, fullPageText({ moduleId: 'lib/b.js', extra03: 'Confirm（交互确认）在 b 页出现。' }), 'lib/b.js');
    r = lint({ loreDir: lore });
    terms = warningsOf(r, 'terminology');
    assert.deepEqual(byKey('term:confirm'), [], JSON.stringify(terms));
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// ---- 规格 §9「术语闸口径（2026-12-05 实测后收紧）」：只对行话报警 ----

test('术语闸：代码符号（驼峰 / 下划线 / 锚点 / 行内代码）不报，只进 info 段', () => {
  const { root, lore } = gateLore();
  try {
    // b 页只是候选来源（无 module / 无 01–03 节 → 概览为空，不参与判定，也不触发别的闸）。
    wikiPage(lore, 'component', 'b', 'title: b\ncode_sha: abc1234',
      '# b\n\nnormalizeAtom 与 code_sha 与 Plan 都在这里，`adopt` 也是。\n');
    // 概览段四个候选：驼峰 normalizeAtom、下划线 code_sha、带「符号 @ 文件」锚点的 Plan、
    // 行内代码里的 adopt —— 都不算行话，一条都不报。
    writeGatePage(lore, fullPageText({
      extra03: 'normalizeAtom 每轮重写，code_sha 盖章，Plan 决定动哪些页，`adopt` 决定是否采纳。',
    }) + '\n锚点：Plan @ lib/sync.js\n');
    const r = lint({ loreDir: lore });
    const terms = warningsOf(r, 'terminology');
    assert.deepEqual(terms, [], JSON.stringify(terms));
    assert.equal(r.passed, true);
    assert.deepEqual(r.info.terminology.byReason, { symbol: 4, module: 0, file: 0 }, JSON.stringify(r.info.terminology));
    for (const t of ['normalizeAtom', 'code_sha', 'Plan', 'adopt']) {
      assert.ok(r.info.terminology.terms.symbol.includes(t), t + ' ← ' + JSON.stringify(r.info.terminology.terms.symbol));
    }
    // gates.json 的 info 段是观测面：排除项不进 warnings / summary / passed。
    const gates = JSON.parse(readFileSync(join(lore, '.state', 'gates.json'), 'utf8'));
    assert.deepEqual(gates.info.terminology.byReason, { symbol: 4, module: 0, file: 0 });
    assert.equal(gates.summary.warnings, 0);
    assert.equal(gates.summary.passed, true);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('moduleNameIndex：lib/x.js / x.js / x 三形态都算「有自己页面」', () => {
  const index = moduleNameIndex({ modules: [
    { id: 'lib/evidence.js', sources: ['lib/evidence.js'] },
    { id: 'server.js', sources: ['server.js'] },
  ] });
  for (const form of ['lib/evidence.js', 'evidence.js', 'evidence', 'server.js', 'server', 'EVIDENCE']) {
    assert.equal(index.has(form.toLowerCase()), true, form);
  }
  assert.equal(index.has('nope'), false);
});

test('术语闸：map 里有自己页面的模块名不报（点进去就是解释）', () => {
  const { root, lore } = gateLore();
  try {
    const map = JSON.parse(readFileSync(join(lore, 'map.json'), 'utf8'));
    map.modules.push({
      id: 'lib/evidence.js', sources: ['lib/evidence.js'], extracted: true, language: 'js',
      layer: 0, layerName: '入口层', depth: 0, fanIn: 0, fanOut: 0,
      upstream: [], downstream: [], entryScore: 0, reasons: [],
    });
    writeFileSync(join(lore, 'map.json'), JSON.stringify(map, null, 2) + '\n');
    // evidence 裸写在两页（map 里存在该模块，所以它也是合法候选词）
    writeGatePage(lore, pageBWith('evidence 只在这里出现。'), 'lib/b.js');
    writeGatePage(lore, fullPageText({ extra03: 'evidence 每轮收集证据。' }));
    const r = lint({ loreDir: lore });
    assert.deepEqual(warningsOf(r, 'terminology'), [], JSON.stringify(warningsOf(r, 'terminology')));
    assert.ok(r.info.terminology.terms.module.includes('evidence'), JSON.stringify(r.info.terminology));
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('术语闸：CLAUDE.md 这类文件名 / 路径不算行话 → 不报，记进 info.file', () => {
  const { root, lore } = gateLore();
  try {
    writeGatePage(lore, pageBWith('CLAUDE 只在这里出现。'), 'lib/b.js');
    // 刻意不写「CLAUDE.md 是 …」的就地解释：走的是「文件名 / 路径不需要解释」③ 这条口径。
    writeGatePage(lore, fullPageText({ extra03: '代码根目录里有 CLAUDE.md，也有 lib/CLAUDE.md。' }));
    const r = lint({ loreDir: lore });
    assert.deepEqual(warningsOf(r, 'terminology').filter(w => /claude/i.test(w.key)), [], JSON.stringify(warningsOf(r, 'terminology')));
    assert.ok(r.info.terminology.terms.file.includes('CLAUDE'), JSON.stringify(r.info.terminology));
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('术语闸：裸 AI 无解释必报；「AI 是 …」就地解释放行（真行话不被排除）', () => {
  const { root, lore } = gateLore();
  try {
    writeGatePage(lore, pageBWith('AI 只在这里出现。'), 'lib/b.js');
    writeGatePage(lore, fullPageText({ extra03: 'AI 每轮重写页面。' }));
    let r = lint({ loreDir: lore });
    const ai = warningsOf(r, 'terminology').filter(w => w.key === 'term:AI');
    assert.equal(ai.length, 1, JSON.stringify(warningsOf(r, 'terminology')));
    // AI 既不是代码符号形态、也不是模块名、也不是路径 → 排除项必须为 0（不许为凑数放过行话）。
    assert.equal(r.info.terminology.excluded, 0, JSON.stringify(r.info.terminology));

    writeGatePage(lore, fullPageText({ extra03: 'AI 是模型写页的统称。' }));
    r = lint({ loreDir: lore });
    assert.deepEqual(warningsOf(r, 'terminology'), []);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('pitfalls 二次校验：每条必须以「符号 @ 文件」结尾', () => {
  const { root, lore } = gateLore();
  try {
    writeGatePage(lore, fullPageText());
    let r = lint({ loreDir: lore });
    assert.deepEqual(warningsOf(r, 'pitfalls'), []);

    writeGatePage(lore, fullPageText({ pitfalls: ['只有坑，没有锚点'] }));
    r = lint({ loreDir: lore });
    assert.equal(warningsOf(r, 'pitfalls').length, 1);
    assert.match(warningsOf(r, 'pitfalls')[0].message, /符号 @ 文件/);
    assert.equal(r.passed, false);

    writeGatePage(lore, fullPageText({ pitfalls: ['符号 @ lib/a.js'] }));
    r = lint({ loreDir: lore });
    assert.deepEqual(warningsOf(r, 'pitfalls'), []);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('决策史闸：哨兵未折叠 / trailer-only 落页 → 红', () => {
  const { root, lore } = gateLore();
  try {
    writeGatePage(lore, fullPageText() + '\n{{LORE_JOURNAL}}\n');
    let r = lint({ loreDir: lore });
    assert.ok(warningsOf(r, 'decision-history').some(w => w.key === 'unfolded'));

    writeGatePage(lore, fullPageText().replace('三十秒能看懂。', '三十秒能看懂。\n\nCo-Authored-By: X <x@y>'));
    r = lint({ loreDir: lore });
    assert.ok(warningsOf(r, 'decision-history').some(w => w.key.startsWith('trailer-only:')));
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('gates.json 处置记录影响通过：无记录 = 未处理；waived + 理由 = 通过；fixed 仍出现 = 未处理', () => {
  const { root, lore } = gateLore();
  try {
    writeGatePage(lore, fullPageText({ summary: '字'.repeat(41) }));
    let r = lint({ loreDir: lore });
    assert.equal(r.summary.unhandled, 1);
    assert.equal(r.passed, false);
    const id = warningsOf(r, 'length')[0].id;

    const gatePath = join(lore, '.state', 'gates.json');
    const gates = JSON.parse(readFileSync(gatePath, 'utf8'));
    assert.equal(gates.pages['lib/a.js'].warnings[id].status, 'unhandled');   // 没有处置记录 = 未处理
    gates.pages['lib/a.js'].warnings[id].status = 'waived';
    gates.pages['lib/a.js'].warnings[id].reason = '文案故意超长，评审豁免';
    writeFileSync(gatePath, JSON.stringify(gates, null, 2) + '\n');

    r = lint({ loreDir: lore });
    assert.equal(warningsOf(r, 'length')[0].status, 'waived');
    assert.equal(warningsOf(r, 'length')[0].handled, true);
    assert.equal(r.summary.unhandled, 0);
    assert.equal(r.passed, true);

    // fixed 但 warning 仍出现 → 未处理（不能靠一句「已修」抹掉欠账）
    const g2 = JSON.parse(readFileSync(gatePath, 'utf8'));
    g2.pages['lib/a.js'].warnings[id].status = 'fixed';
    writeFileSync(gatePath, JSON.stringify(g2, null, 2) + '\n');
    r = lint({ loreDir: lore });
    assert.equal(warningsOf(r, 'length')[0].status, 'fixed');
    assert.equal(warningsOf(r, 'length')[0].handled, false);
    assert.equal(r.passed, false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('变异对照汇总：未解释术语 / 删 breaksAt / map.layer 改一格 → 三处都必红', () => {
  // 三个变异分别由上面三条用例断言（术语/类比/结构），此处再给出一个失败即报的聚合断言，
  // 让“变异对照”在测试输出里可见。
  const { root, lore } = gateLore();
  try {
    writeGatePage(lore, fullPageText({ extra03: 'LLM 每轮重写。' }));
    const pageB = ['---', 'title: b', 'summary: 一句话', 'module: lib/b.js', 'layer: 0', 'layer_name: 入口层', 'tour_step:', 'code_sha: abc1234', 'last_updated: 2026-12-05', '---', '# b', '', '## 04 它在全局里的位置', '', 'LLM 出现。'].join('\n') + '\n';
    writeGatePage(lore, pageB, 'lib/b.js');
    const r = lint({ loreDir: lore });
    assert.ok(warningsOf(r, 'terminology').some(w => w.key === 'term:LLM'));

    writeGatePage(lore, fullPageText().replace(/^这个比方在哪里不成立.*$/m, ''));
    const r2 = lint({ loreDir: lore });
    assert.ok(warningsOf(r2, 'analogy').some(w => w.key === 'breaksAt'));

    writeGatePage(lore, fullPageText());
    const changed = JSON.parse(readFileSync(join(lore, 'map.json'), 'utf8'));
    changed.modules[0].layer = 1;
    writeFileSync(join(lore, 'map.json'), JSON.stringify(changed, null, 2) + '\n');
    const r3 = lint({ loreDir: lore });
    assert.ok(warningsOf(r3, 'structure').some(w => w.key === 'layer'));
  } finally { rmSync(root, { recursive: true, force: true }); }
});