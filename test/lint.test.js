// test/lint.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { lintOrphans, lintMissing, lintStale, lintUnfolded, lintTrailerOnly, lint, lintMissingDiagram, lintMissingMechanism, lintDeepConfig, lintThemeDeepConfig, lintThemeDeepPages, componentScopes } from '../lib/lint.js';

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
      trailerOnly: r.trailerOnly, mermaid: r.mermaid, missingDiagram: r.missingDiagram,
      missingMechanism: r.missingMechanism, deepConfig: r.deepConfig,
      themeDeep: r.themeDeep, themeDeepWarnings: r.themeDeepWarnings, clean: r.clean,
    };
    assert.deepEqual(legacy, { stale: [], orphans: [], missing: [], unfolded: [], trailerOnly: [], mermaid: [], missingDiagram: [], missingMechanism: [], deepConfig: [], themeDeep: [], themeDeepWarnings: [], clean: true });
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
    wikiPage(lore, 'component', 'lib', 'title: Lib', '# Lib\n\n{{LORE_JOURNAL}}\n');
    assert.deepEqual(lintUnfolded(join(lore, 'wiki')), []);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('lintUnfolded: scans theme + flow axes too', () => {
  const root = tmpDir();
  try {
    const lore = join(root, '.lore');
    wikiPage(lore, 'theme', 'quality', 'title: Quality\ncode_sha: abc1234', '# Quality\n\n{{LORE_JOURNAL}}\n');
    wikiPage(lore, 'flow', 'pipe', 'title: Pipe\ncode_sha: abc1234', '# Pipe\n\nclean\n');
    assert.deepEqual(lintUnfolded(join(lore, 'wiki')), ['theme/quality.md']);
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
    wikiPage(lore, 'component', 'lib', `title: Lib\ncode_sha: ${cur}`, '# Lib\n\n{{LORE_JOURNAL}}\n');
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
    wikiPage(lore, 'component', 'lib', `title: Lib\ncode_sha: ${cur}`, '# Lib\n\n{{LORE_JOURNAL}}\n');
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
      '# A\n\n<!-- LORE_JOURNAL:START -->\n- **fix: fold {{LORE_JOURNAL}} exactly once** (abc, 2026-06-04)\n<!-- LORE_JOURNAL:END -->\n');
    // 正文反引号 code span 引用 → 不报
    wikiPage(lore, 'component', 'b', 'title: B\ncode_sha: x',
      '# B\n\n机制：`{{LORE_JOURNAL}}` token 在首次 finalize 跳变。\n');
    // 裸 token（真残留）→ 报
    wikiPage(lore, 'component', 'c', 'title: C\ncode_sha: x', '# C\n\n{{LORE_JOURNAL}}\n');
    assert.deepEqual(lintUnfolded(join(lore, 'wiki')), ['component/c.md']);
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

test('lintMissingMechanism checks the base-id page for explicit entries', () => {
  const root = tmpDir();
  try {
    mkdirSync(join(root, 'wiki', 'component'), { recursive: true });
    const deep = { scripts: { order: ['e2e_smoke.sh'], groups: [] } };
    writeFileSync(join(root, 'wiki', 'component', 'e2e_smoke.md'),
      '---\ntitle: e2e_smoke\nsummary: s\n---\n# component: e2e_smoke\n\n## 机制详解\n\nok\n');
    assert.deepEqual(lintMissingMechanism(join(root, 'wiki'), deep), []);
    writeFileSync(join(root, 'wiki', 'component', 'e2e_smoke.md'),
      '---\ntitle: e2e_smoke\nsummary: s\n---\n# component: e2e_smoke\n\nprose\n');
    assert.deepEqual(lintMissingMechanism(join(root, 'wiki'), deep), ['component/e2e_smoke.md']);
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

// --- mermaid 语法启发式校验（第五检）---
import { mermaidIssues, lintMermaid } from '../lib/lint.js';

test('mermaidIssues: 合法图 → []', () => {
  assert.deepEqual(mermaidIssues('flowchart LR\n  a["A 标签"] --> b{"判断?"}\n  b -->|yes| c'), []);
  assert.deepEqual(mermaidIssues('stateDiagram-v2\n  [*] --> seed\n  seed --> 保持: hash 不变'), []);
  assert.deepEqual(mermaidIssues('graph TD\n  a --> b'), []);                  // graph 作图类型合法
  assert.deepEqual(mermaidIssues('flowchart LR\n  a -- yes --> b'), []);       // 带文本老语法箭头合法
});

test('mermaidIssues: 保留字节点 id（实测踩过 graph[...]）', () => {
  const issues = mermaidIssues('flowchart LR\n  finalize --> graph[".graph.json"]');
  assert.equal(issues.length, 1);
  assert.match(issues[0], /reserved id.*graph/);
  assert.match(mermaidIssues('flowchart TD\n  end["收尾"] --> x')[0], /reserved id.*end/);
});

test('mermaidIssues: 断箭头（实测踩过 == >）', () => {
  assert.match(mermaidIssues('flowchart LR\n  a ==立刻返回== > b')[0], /broken arrow/);
  assert.match(mermaidIssues('flowchart LR\n  a -- > b')[0], /broken arrow/);
});

test('mermaidIssues: 未知图类型 / 引号不配对', () => {
  assert.match(mermaidIssues('flowchat LR\n  a --> b')[0], /unknown diagram type/);
  assert.match(mermaidIssues('flowchart LR\n  a["未闭合 --> b')[0], /unbalanced quote/);
});

test('lintMermaid: 扫页报坏图（页名+第几个图+问题）；好页不报', () => {
  const root = tmpDir();
  try {
    const lore = join(root, '.lore');
    wikiPage(lore, 'component', 'good', 'title: G', '# G\n\n```mermaid\nflowchart LR\n  a --> b\n```\n');
    wikiPage(lore, 'component', 'bad', 'title: B', '# B\n\n```mermaid\nflowchart LR\n  x --> graph["g"]\n```\n');
    const out = lintMermaid(join(lore, 'wiki'));
    assert.equal(out.length, 1);
    assert.equal(out[0].page, 'component/bad.md');
    assert.equal(out[0].diagram, 1);
    assert.match(out[0].issue, /reserved id/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('lintMissingDiagram: component/flow 缺 mermaid → 报；有图不报；翻译 sidecar 跳过', () => {
  const lore = tmpDir();
  try {
    const wiki = join(lore, 'wiki');
    mkdirSync(join(wiki, 'component'), { recursive: true });
    mkdirSync(join(wiki, 'flow'), { recursive: true });
    writeFileSync(join(wiki, 'component', 'good.md'), '# x\n\n```mermaid\nflowchart TD\n  A --> B\n```\n');
    writeFileSync(join(wiki, 'component', 'bad.md'), '# x\n\n没有架构图\n');
    writeFileSync(join(wiki, 'component', 'bad.en.md'), '# x\n\n翻译 sidecar 不检测\n');
    writeFileSync(join(wiki, 'flow', 'f.md'), '# f\n\n无图\n');
    const out = lintMissingDiagram(wiki).sort();
    assert.deepEqual(out, ['component/bad.md', 'flow/f.md']);   // good 有图、.en 翻译跳过
  } finally { rmSync(lore, { recursive: true, force: true }); }
});

test('lintMissingMechanism: 深度页缺「## 机制详解」→ 报；有档不报；非深度页（不在 deep）不检测', () => {
  const lore = tmpDir();
  try {
    const wiki = join(lore, 'wiki');
    mkdirSync(join(wiki, 'component'), { recursive: true });
    const deep = { lib: { order: ['sync', 'runner'], groups: [] } };
    writeFileSync(join(wiki, 'component', 'sync.md'), '# sync\n\n## 概览\n\nx\n\n## 机制详解\n\n<details>...</details>\n');
    writeFileSync(join(wiki, 'component', 'runner.md'), '# runner\n\n## 概览\n\n只有概览，没机制档\n');
    writeFileSync(join(wiki, 'component', 'lib.md'), '# lib\n\n## 概览\n\n鸟瞰页不在 deep order，不检测\n');
    const out = lintMissingMechanism(wiki, deep);
    assert.deepEqual(out, ['component/runner.md']);   // sync 有档、runner 缺档、lib 非深度页不查
  } finally { rmSync(lore, { recursive: true, force: true }); }
});

test('lintThemeDeepConfig maps resolution issues to actionable diagnostics', () => {
  const root = tmpDir();
  try {
    mkdirSync(join(root, 'pkg'), { recursive: true });
    writeFileSync(join(root, 'pkg', 'a.py'), 'x');
    const themes = [{ id: 'p', match: [] }];
    const themeDeep = { parents: ['p', 'ghost'], children: [
      { parent: 'p', id: 'c1', group: '', sources: ['pkg/a.py'] },
      { parent: 'p', id: 'c1', group: '', sources: ['pkg/b.py'] },        // 父内重复
      { parent: 'p', id: 'c2', group: '', sources: [] },                  // 空 sources
      { parent: 'p', id: 'c3', group: '', sources: ['pkg/missing.py'] },  // 源缺失
      { parent: 'ghost', id: 'c4', group: '', sources: ['pkg/a.py'] },    // 父缺失
    ] };
    const diag = lintThemeDeepConfig(root, themes, themeDeep);
    const kinds = diag.map(d => d.kind);
    assert.ok(kinds.includes('theme-deep-id-collision'));
    assert.ok(kinds.includes('theme-deep-sources-empty'));
    assert.ok(kinds.includes('theme-deep-source-missing'));
    assert.ok(kinds.includes('theme-deep-parent-missing'));
    const missing = diag.find(d => d.kind === 'theme-deep-source-missing');
    assert.equal(missing.entry, 'pkg/missing.py');
    assert.match(missing.message, /no source file matched/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('lintThemeDeepPages: mechanism, diagram, links, missing page, orphan, separator warning', () => {
  const root = tmpDir();
  try {
    const themeDir = join(root, 'wiki', 'theme');
    mkdirSync(themeDir, { recursive: true });
    // 合法子页：机制 + 图 + 父链接齐全
    writeFileSync(join(themeDir, 'p--good.md'),
      '---\ntitle: G\nsummary: s\n---\n# x\n\n[[p]]\n\n## 机制详解\n\nok\n\n```mermaid\nflowchart LR\n  a-->b\n```\n');
    // 缺机制 + 缺图 + 缺父链接
    writeFileSync(join(themeDir, 'p--bad.md'), '---\ntitle: B\nsummary: s\n---\n# x\n\nprose\n');
    // 父页缺子链接
    writeFileSync(join(themeDir, 'p.md'), '---\ntitle: P\nsummary: s\n---\n# x\n');
    // 孤儿子路径 + 历史 `--` 顶层主题
    writeFileSync(join(themeDir, 'p--ghost.md'), '---\ntitle: G2\nsummary: s\n---\n# x\n');
    writeFileSync(join(themeDir, 'legacy--theme.md'), '---\ntitle: L\nsummary: s\n---\n# x\n');
    const children = [
      { parent: 'p', id: 'good', group: 'g1', sourceFiles: ['a.py'] },
      { parent: 'p', id: 'bad', group: 'g1', sourceFiles: ['b.py'] },
      { parent: 'p', id: 'missing', group: 'g1', sourceFiles: ['c.py'] },
    ];
    const themes = [{ id: 'p', match: [] }, { id: 'legacy--theme', match: [] }];
    const diag = lintThemeDeepPages(join(root, 'wiki'), children, themes);
    const byKind = k => diag.filter(d => d.kind === k);
    assert.equal(byKind('theme-deep-mechanism-missing').some(d => d.child === 'bad'), true);
    assert.equal(byKind('theme-deep-diagram-missing').some(d => d.child === 'bad'), true);
    assert.equal(byKind('theme-deep-parent-link-missing').some(d => d.child === 'bad'), true);
    assert.equal(byKind('theme-deep-child-link-missing').some(d => d.child === 'good'), true);
    assert.equal(byKind('theme-deep-page-missing').some(d => d.child === 'missing'), true);
    assert.equal(byKind('theme-deep-orphan').some(d => d.child === 'p--ghost'), true);
    assert.equal(byKind('theme-id-reserved-separator').some(d => d.parent === 'legacy--theme'), true);
    // good 页零诊断
    assert.equal(byKind('theme-deep-mechanism-missing').some(d => d.child === 'good'), false);
    assert.equal(byKind('theme-deep-diagram-missing').some(d => d.child === 'good'), false);
    assert.equal(byKind('theme-deep-parent-link-missing').some(d => d.child === 'good'), false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('lint: separator-only warning keeps clean true but surfaces themeDeepWarnings', () => {
  const root = tmpDir();
  try {
    const lore = join(root, '.lore');
    mkdirSync(join(lore, 'wiki', 'theme'), { recursive: true });
    writeFileSync(join(lore, 'config.yml'), 'axes:\n  theme:\n    values:\n      - { id: legacy--theme, desc: d, match: [x] }\n');
    writeFileSync(join(lore, 'wiki', 'theme', 'legacy--theme.md'), '---\ntitle: L\nsummary: s\n---\n# x\n');
    const r = lint({ loreDir: lore });
    assert.equal(r.clean, true);                                   // separator 是非阻断警告
    assert.equal(r.themeDeep.length, 0);
    assert.equal(r.themeDeepWarnings.length, 1);
    assert.equal(r.themeDeepWarnings[0].kind, 'theme-id-reserved-separator');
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

test('术语闸：塞一条未解释术语必红；就地解释 / 术语表白名单放行', () => {
  const { root, lore } = gateLore();
  try {
    // 候选来自跨页重复：runAuto 在 a 页概览、b 页的非概览段
    const pageB = [
      '---', 'title: b', 'summary: 一句话', 'module: lib/b.js',
      'layer: 0', 'layer_name: 入口层', 'tour_step:', 'code_sha: abc1234', 'last_updated: 2026-12-05', '---',
      '# lib/b.js', '', '## 04 它在全局里的位置', '', 'runAuto 只在这里出现。',
    ].join('\n') + '\n';
    writeGatePage(lore, pageB, 'lib/b.js');

    writeGatePage(lore, fullPageText({ extra03: 'runAuto 每轮重写。' }));
    let r = lint({ loreDir: lore });
    const terms = warningsOf(r, 'terminology');
    assert.ok(terms.some(w => w.key === 'term:runAuto'), JSON.stringify(terms));
    assert.equal(r.passed, false);

    // 就地解释（括号）→ 放行
    writeGatePage(lore, fullPageText({ extra03: 'runAuto（每轮重写所有页）。' }));
    r = lint({ loreDir: lore });
    assert.deepEqual(warningsOf(r, 'terminology'), []);

    // 术语表登记 → 白名单放行（即使没解释）
    writeGatePage(lore, fullPageText({ extra03: 'runAuto 每轮重写。' }));
    writeFileSync(join(lore, 'glossary.json'), JSON.stringify({
      version: 1,
      terms: [{ term: 'runAuto', plain: '每轮自动重写过期页', appearsIn: ['lib/a.js', 'lib/b.js'], source: 'symbol', sourceHash: 'h1', metaphor: null }],
    }, null, 2) + '\n');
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
    writeGatePage(lore, fullPageText({ extra03: 'runAuto 每轮重写。' }));
    const pageB = ['---', 'title: b', 'summary: 一句话', 'module: lib/b.js', 'layer: 0', 'layer_name: 入口层', 'tour_step:', 'code_sha: abc1234', 'last_updated: 2026-12-05', '---', '# b', '', '## 04 它在全局里的位置', '', 'runAuto 出现。'].join('\n') + '\n';
    writeGatePage(lore, pageB, 'lib/b.js');
    const r = lint({ loreDir: lore });
    assert.ok(warningsOf(r, 'terminology').some(w => w.key === 'term:runAuto'));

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

test('CLI: separator-only warning prints even on a clean repo (not swallowed by else branch)', () => {
  const root = tmpDir();
  try {
    const lore = join(root, '.lore');
    mkdirSync(join(lore, 'wiki', 'theme'), { recursive: true });
    writeFileSync(join(lore, 'config.yml'), 'axes:\n  theme:\n    values:\n      - { id: legacy--theme, desc: d, match: [x] }\n');
    writeFileSync(join(lore, 'wiki', 'theme', 'legacy--theme.md'), '---\ntitle: L\nsummary: s\n---\n# x\n');
    const out = execFileSync('node', ['lib/lint.js', lore], { cwd: process.cwd() }).toString();
    assert.match(out, /clean/);                      // 仍报 clean（警告不阻断）
    assert.match(out, /theme-deep-warning \(1\)/);   // 但警告必须被打印
    assert.match(out, /legacy--theme/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
