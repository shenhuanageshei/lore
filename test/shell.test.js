// test/shell.test.js —— atlas 壳（site/shell.mjs + site/index.html）的纯函数与静态契约。
// 口径：规格 §11（消费端）/ §12（主题 / 断点 / 组件 / 图清单）；实施计划 §5.2 任务 1。
// 设计稿：docs/superpowers/notes/2026-12-03-lore-wiki-redesign/（home/page/glossary/config + atlas.css）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import {
  DEFAULT_PREFS, THEMES, ACCENTS, resolvePrefs, normalizePrefs, serializePrefs, parseStoredPrefs,
  LAYOUT, layoutFor, PREFS_STORAGE_KEY,
  PAGE_SECTION_TITLES, PAGE_SECTION_ORDER, parseSectionHeading, parseSections, parseDecisionEntries,
  parseTerms, parsePitfalls, splitPitfall, pickIllustration,
  illustrationSlot, illustrationUrl, injectIllustration, ILLUSTRATION_BASE, ILLUSTRATION_HOST,
  stripFrontmatter, parseFrontmatter, renderMarkdown, escapeHtml,
  buildHomeModel, statByLabel, buildRouteOrder, routePosition, routeNeighbors, renderRouteBand, renderLeftRail,
  layerRoleText, layerDepthLabel, layerWording, buildWhere,
  renderHomeHero, renderHomeTiles, renderHomeMap, renderTourList, renderHomeRail, renderHomeStaleBanner,
  renderHomeFailureDetail, renderHomeIntro, HOME_FAILURE_ENDPOINT, HOME_FAILURE_REASON_TEXT, HOME_FAILURE_FRAGMENT_LIMIT,
  HOME_ACCEPT_ENDPOINT, HOME_ACCEPT_LABEL, HOME_ACCEPT_CONFIRM, HOME_MANUAL_ACCEPT_LABEL,
  failureMessageFragments, failureReasonText, alternateWriter, fmtLocalDateTime,
  emptyManifest, isEmptyManifest, classifyManifestFailure, emptyPagesNote, EMPTY_PAGES_HINT,
  buildPageModel, renderPageHeader, renderPageBody, renderPageRail,
  sectionRewriteInstruction,
  buildGlossaryModel, renderGlossaryView,
  normalizeConfig, validateConfigPatch, renderConfigView, renderConfigRail,
  probeFailureText, probeReasonEntries,
  writerAvailabilityLabel, writerAvailabilityText, WRITER_VIA_PLUGIN_BRIDGE,
  searchManifestPages, searchGlossaryTerms, renderSearchResults, buildCrossRepoIndex,
  askHitKey, renderAskHits, renderAskAnswer, askAiFailureText,
  ASK_EMPTY_HINT, ASK_AI_BUTTON_LABEL, ASK_AI_DISCLAIMER, ASK_ENDPOINT, ASK_AI_ENDPOINT,
  moduleMatches, baseFromPathname,
  syncPillText, syncPillClass,
  PIPELINE_ENDPOINT, PIPELINE_STEP_ENDPOINT, PIPELINE_SKIP_ENDPOINT, PIPELINE_STOP_ENDPOINT, PIPELINE_SCHEDULE_ENDPOINT, PIPELINE_HOLIDAY_META_ENDPOINT, PIPELINE_HOLIDAY_REFRESH_ENDPOINT, PIPELINE_POLL_MS,
  PIPELINE_STEPS, PIPELINE_TIMEZONE_LABEL, PIPELINE_DEFAULT_HOLIDAYS, PIPELINE_DEFAULT_BATCH, PIPELINE_DEFAULT_PEAK_DSH,
  renderPipelineCard, pipelineMainAction, pipelineRunning, pipelineOffPeak, pipelineDailyCap, pipelineTodayCalls, pipelineBatchPages,
  pipelineTimeChip, pipelineRemainingAi, pipelineFormatClock, pipelineStopReasonText,
  pipelineDefaultSchedule, normalizeScheduleConfig, cloneScheduleConfig, scheduleDshTemplate, renderScheduleBody, renderScheduleSection,
} from '../site/shell.mjs';
import { sliceShellFn } from './helpers/shell-slice.js';
// t-48：跨侧一致性用例要同时喂两个解析器——另一侧就是 lib/manifest.js 的 parseFrontmatter。
import { parseFrontmatter as parseManifestFrontmatter } from '../lib/manifest.js';

const BT = String.fromCharCode(96);
const FENCE = BT + BT + BT;
const SHELL_HTML = readFileSync(new URL('../site/index.html', import.meta.url), 'utf8');
const SHELL_SRC = readFileSync(new URL('../site/shell.mjs', import.meta.url), 'utf8');

const pageMd = [
  '---',
  'title: lib/hook.js',
  'summary: 每次提交悄悄记一笔，不问你也不拦你。',
  'module: lib/hook.js',
  'layer: 0',
  'layer_name: 入口层',
  'tour_step: 2',
  'atoms: 3',
  'commits: 1',
  'code_sha: abc1234',
  'last_updated: 2026-12-04',
  '---',
  '# lib/hook.js',
  '',
  '> 入口层 · 路线第 2 步 · 扇入 1 / 扇出 2',
  '',
  '## 01 一句话',
  '',
  '提交完自动记一笔，不问你也不拦你。',
  '',
  '## 02 可以把它想成',
  '',
  '**超市收银条。** 你买完东西出门，机器自动打一张小票。',
  '',
  '这个比方在哪里不成立：收银条不会自己把账汇总成报表。',
  '',
  '## 03 30 秒看懂',
  '',
  '你敲 git commit 之后，git 会顺手执行一段脚本，这段脚本就是 hook。',
  '',
  '## 04 它在全局里的位置',
  '',
  '- 层：入口层（第 1 层）',
  '',
  '| 关系 | 模块 | 说明 |',
  '| --- | --- | --- |',
  '| 它用谁 | lib/journal.js | 账本 |',
  '| 谁用它 | lib/cli.js | 入口 |',
  '',
  '## 05 入口与约定',
  '',
  '- 源文件：lib/hook.js',
  '- 解析：已抽取（js）',
  '',
  '## 06 坑与边界',
  '',
  '- 没装 hook 就完全不记，而且不会有任何人知道。 doctor @ lib/doctor.js',
  '- 它自己的报错被丢掉了，真实提交时看不见。 captureHead @ lib/hook.js',
  '',
  '## 07 决策史',
  '',
  '- **临时分支的提交不再触发主目录刷新** — 事故当天 24 小时跑了 13 轮。 (8b2c39a, 2026-11-30)',
  '- **启动后台任务前先清掉 git 环境变量** — 否则会盖错版本。 (2026-11-30)',
  '',
  '## 08 本页用到的词',
  '',
  '- ' + BT + 'hook' + BT + ' —— git 提交后自动跑的一小段脚本。',
  '- ' + BT + '原子' + BT + ' —— 一条最小的记录。',
].join('\n');

const MAP = {
  generated: { at: '2026-12-04T00:20:00+08:00', sha: '8b2c39a', extractor: 'builtin-1', cache: { hit: 11, miss: 0, corrupt: false } },
  modules: [
    { id: 'lib/cli.js', layer: 0, layerName: '入口层', upstream: [], downstream: ['lib/hook.js'], fanIn: 0, fanOut: 1, depth: 0, sources: ['lib/cli.js'], extracted: true, entryScore: 4 },
    { id: 'lib/hook.js', layer: 0, layerName: '入口层', upstream: ['lib/cli.js', 'git'], downstream: ['lib/journal.js', 'lib/atom.js'], fanIn: 1, fanOut: 2, depth: 1, sources: ['lib/hook.js'], extracted: true, entryScore: 3 },
    { id: 'lib/journal.js', layer: 2, layerName: '基础层', upstream: ['lib/hook.js'], downstream: [], fanIn: 1, fanOut: 0, depth: 2, sources: ['lib/journal.js'], extracted: true, entryScore: 0 },
    { id: 'lib/atom.js', layer: 2, layerName: '基础层', upstream: ['lib/hook.js'], downstream: [], fanIn: 1, fanOut: 0, depth: 2, sources: ['lib/atom.js'], extracted: true, entryScore: 0 },
  ],
  edges: [
    { from: 'lib/cli.js', to: 'lib/hook.js', kind: 'import' },
    { from: 'lib/hook.js', to: 'lib/journal.js', kind: 'import' },
    { from: 'lib/hook.js', to: 'lib/atom.js', kind: 'import' },
  ],
  entryPoints: [{ module: 'lib/cli.js', score: 4 }],
  tour: [
    { step: 1, module: 'lib/cli.js', why: '入口层 · 从这里顺着依赖读' },
    { step: 2, module: 'lib/hook.js', why: '每次提交悄悄记一笔' },
  ],
  unresolved: [{ file: 'lib/hook.js', specifier: './x', reason: '找不到对应文件' }],
};

const PAGE = {
  id: 'lib/hook.js', module: 'lib/hook.js', title: 'hook', summary: '每次提交悄悄记一笔，不问你也不拦你。',
  path: 'component/lib__hook.js.md', layer: 0, tour_step: 2, last_updated: '2026-12-04', code_sha: 'abc1234',
  synthesized_from: { atoms: 3, commits: 1 }, sections: [],
  writer: { backend: 'mcode', requested: 'MiniMax-M4', actual: 'MiniMax-M4', replaced: false },
};
const MANIFEST = {
  generated: 'g1',
  axes: [{ id: 'component', label: 'Component', pages: [PAGE] }],
};
const GLOSSARY = {
  version: 1,
  terms: [
    { term: '原子', plain: '一条最小的记录：什么时候、因为什么、改了哪个文件。', appearsIn: ['lib/hook.js'], source: 'metaphor' },
    { term: 'hook', plain: 'git 提交后自动跑的一小段脚本。', appearsIn: ['lib/hook.js', 'lib/journal.js'], source: 'code' },
    { term: 'code_roots', plain: '配置里声明的「哪些目录算一个模块」。', appearsIn: [], source: 'config' },
  ],
};

function pageModel(over = {}) {
  return buildPageModel({
    page: Object.assign({}, PAGE, over.page || {}),
    markdown: over.markdown || pageMd,
    map: over.map === undefined ? MAP : over.map,
    glossary: over.glossary === undefined ? GLOSSARY : over.glossary,
    gates: over.gates === undefined ? { pages: {} } : over.gates,
    manifest: MANIFEST,
  });
}

// ---------------------------------------------------------------------------
// 主题（规格 §12.1）
// ---------------------------------------------------------------------------
test('prefs: 默认深色 + 电光蓝；?theme=light&accent=gold 生效；?accent=teal 直接指定；localStorage 次之', () => {
  assert.deepEqual(DEFAULT_PREFS, { theme: 'dark', accent: 'blue' });
  assert.deepEqual(resolvePrefs(), { theme: 'dark', accent: 'blue' });
  assert.deepEqual(resolvePrefs({ query: '?theme=light&accent=gold' }), { theme: 'light', accent: 'gold' });
  assert.deepEqual(resolvePrefs({ query: '?accent=teal' }), { theme: 'dark', accent: 'teal' });
  assert.deepEqual(resolvePrefs({ query: '?theme=light&accent=teal' }), { theme: 'light', accent: 'teal' });
  assert.deepEqual(resolvePrefs({ query: { theme: 'light', accent: 'teal' } }), { theme: 'light', accent: 'teal' });
  assert.deepEqual(resolvePrefs({ stored: { theme: 'light', accent: 'gold' } }), { theme: 'light', accent: 'gold' });
  // URL 参数 > localStorage
  assert.deepEqual(resolvePrefs({ query: '?theme=dark', stored: { theme: 'light', accent: 'gold' } }), { theme: 'dark', accent: 'gold' });
  assert.deepEqual(resolvePrefs({ query: '?accent=teal', stored: { theme: 'light', accent: 'gold' } }), { theme: 'light', accent: 'teal' });
});

test('prefs: 非法值被忽略，不静默套成别的值；序列化后可原样读回', () => {
  assert.deepEqual(normalizePrefs({ theme: 'neon', accent: 'pink' }), { theme: 'dark', accent: 'blue' });
  assert.deepEqual(resolvePrefs({ query: '?theme=neon&accent=pink' }), { theme: 'dark', accent: 'blue' });
  assert.deepEqual(parseStoredPrefs('not json'), null);
  const prefs = { theme: 'light', accent: 'gold' };
  assert.deepEqual(parseStoredPrefs(serializePrefs(prefs)), prefs);
  assert.equal(PREFS_STORAGE_KEY, 'lore-atlas-prefs');
  assert.deepEqual(THEMES, ['dark', 'light']);
  assert.deepEqual(ACCENTS, ['blue', 'gold', 'teal']);
});

// 计划 §7.26-1：启动顺序 = URL 参数 > 服务端 prefs > localStorage > 默认。
// 行为锁：从 index.html 抽出真实的 startupPrefs 跑（不是断言源码字样），顺序一改就红。
test('prefs 启动顺序：URL > 服务端 prefs > localStorage > 默认；服务端 updatedAt 为空不算存过', () => {
  const factory = new Function(
    'SERVER_PREFS', 'parseStoredPrefs', 'normalizePrefs', 'LS', 'location', 'PREFS_STORAGE_KEY',
    sliceShellFn('function startupPrefs') + '\nreturn startupPrefs;',
  );
  const run = (serverPrefs, storedRaw, search) => factory(
    serverPrefs,
    parseStoredPrefs,
    normalizePrefs,
    { get: () => storedRaw },
    { search: search || '' },
    PREFS_STORAGE_KEY,
  )();

  // 什么都没有 → 默认深色 + 电光蓝
  assert.deepEqual(run(null, null, ''), { theme: 'dark', accent: 'blue' });
  // localStorage 次之（服务端从没存过时它是本机首选，不能被服务端默认值压掉）
  assert.deepEqual(run({ theme: 'dark', accent: 'blue', updatedAt: null }, '{"theme":"light","accent":"gold"}', ''), { theme: 'light', accent: 'gold' });
  // 服务端 prefs（updatedAt 非空 = 真的存过）压过 localStorage
  assert.deepEqual(run({ theme: 'light', accent: 'teal', updatedAt: 't' }, '{"theme":"dark","accent":"gold"}', ''), { theme: 'light', accent: 'teal' });
  // URL 参数压过两者
  assert.deepEqual(run({ theme: 'light', accent: 'teal', updatedAt: 't' }, '{"theme":"dark","accent":"gold"}', '?theme=dark'), { theme: 'dark', accent: 'teal' });
  // URL 里的非法值不静默套成别的用户选择：回落到下一层（服务端 light）
  assert.deepEqual(run({ theme: 'light', accent: 'blue', updatedAt: 't' }, null, '?theme=neon'), { theme: 'light', accent: 'blue' });
});

test('theme css: 深/浅主题变量与三种强调色都在（与设计稿 atlas.css 同值）', () => {
  assert.match(SHELL_HTML, /html\[data-theme="dark"\]\{/);
  assert.match(SHELL_HTML, /--paper:#0B0E13/);
  assert.match(SHELL_HTML, /--ink:#E8EEF6/);
  assert.match(SHELL_HTML, /--accent:#4C8DFF/);
  assert.match(SHELL_HTML, /html\[data-theme="light"\]\{/);
  assert.match(SHELL_HTML, /--paper:#F4F6F9/);
  assert.match(SHELL_HTML, /--accent:#2563EB/);
  assert.match(SHELL_HTML, /\[data-accent="gold"\]/);
  assert.match(SHELL_HTML, /--accent:#E0A94A/);
  assert.match(SHELL_HTML, /\[data-accent="teal"\]/);
  assert.match(SHELL_HTML, /--accent:#2DD4BF/);
  // 三套 accent × 深 / 浅两主题的 token 映射都在（青绿 2026-12-05 补）
  assert.match(SHELL_HTML, /html\[data-theme="light"\]\[data-accent="gold"\]\{[^}]*--accent:#A16207/);
  assert.match(SHELL_HTML, /html\[data-theme="dark"\]\[data-accent="teal"\]\{[^}]*--accent:#2DD4BF/);
  assert.match(SHELL_HTML, /html\[data-theme="light"\]\[data-accent="teal"\]\{[^}]*--accent:#0F766E/);
  // 默认深色 + 电光蓝写在 html 上（无 JS 时也是对的，不闪白）
  assert.match(SHELL_HTML, /<html lang="zh-CN" data-theme="dark" data-accent="blue">/);
});

// 相对亮度 / 对比度（WCAG 2.1）：青绿在深、浅两主题下都必须 ≥ 4.5:1（正文级），
// 强调色只用于链接 / 高亮 / 进度条，不替换正文色（正文仍用 --ink）。
function relLuminance(hex) {
  const ch = [1, 3, 5].map(i => parseInt(String(hex).slice(i, i + 2), 16) / 255)
    .map(v => (v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4)));
  return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
}
function contrastRatio(a, b) {
  const la = relLuminance(a);
  const lb = relLuminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

test('accent teal: 深色 #2DD4BF / 浅色 #0F766E 在各自 paper / card 上对比度 ≥ 4.5:1', () => {
  // 与 site/index.html 的 teal 规则同值（dark: #2DD4BF / light: #0F766E）
  assert.equal(SHELL_HTML.includes('--accent:#2DD4BF'), true);
  assert.equal(SHELL_HTML.includes('--accent:#0F766E'), true);
  for (const [accent, bg] of [
    ['#2DD4BF', '#0B0E13'],   // dark paper
    ['#2DD4BF', '#141A23'],   // dark card
    ['#0F766E', '#F4F6F9'],   // light paper
    ['#0F766E', '#FCFDFE'],   // light card
  ]) {
    const ratio = contrastRatio(accent, bg);
    assert.ok(ratio >= 4.5, accent + ' on ' + bg + ' = ' + ratio.toFixed(2) + ':1（要求 ≥ 4.5）');
  }
  // 已有两套保持原值，不被青绿改动
  assert.match(SHELL_HTML, /html\[data-theme="dark"\]\{[^}]*--accent:#4C8DFF/);
  assert.match(SHELL_HTML, /html\[data-theme="light"\]\{[^}]*--accent:#2563EB/);
});

// ---------------------------------------------------------------------------
// 断点（规格 §12.2）
// ---------------------------------------------------------------------------
test('layoutFor: ≥2000 三栏 / 1440–1999 两栏 980 / 1120–1439 两栏自适应 / <1120 单栏', () => {
  const wide = layoutFor(2000);
  assert.equal(wide.mode, 'wide');
  assert.equal(wide.columns, 3);
  assert.equal(wide.left, true);
  assert.equal(wide.proseWidth, 980);
  assert.equal(wide.railWidth, 420);
  assert.equal(wide.maxWidth, 2080);
  assert.equal(LAYOUT.leftWidth, 320);

  const mid = layoutFor(1999);
  assert.equal(mid.mode, 'mid');
  assert.equal(mid.left, false);
  assert.equal(mid.proseWidth, 980);
  assert.equal(mid.railWidth, 400);
  assert.equal(mid.maxWidth, 1560);

  const narrow = layoutFor(1120);
  assert.equal(narrow.mode, 'narrow');
  assert.equal(narrow.proseWidth, 'auto');
  assert.equal(narrow.railWidth, 400);
  assert.equal(narrow.left, false);

  assert.equal(layoutFor(1119).mode, 'single');
  assert.equal(layoutFor(1119).columns, 1);
  assert.equal(layoutFor(700).rail, 'stacked');
  assert.equal(layoutFor(NaN).mode, 'single');      // 取不到宽度 → 单栏，不猜一个假的宽屏
});

test('layout css: 媒体查询与 LAYOUT 同口径；正文固定 980；左栏只在 ≥2000 出现', () => {
  assert.match(SHELL_HTML, /@media \(min-width:2000px\)/);
  assert.match(SHELL_HTML, /@media \(min-width:1440px\) and \(max-width:1999px\)/);
  assert.match(SHELL_HTML, /@media \(min-width:1120px\) and \(max-width:1439px\)/);
  assert.match(SHELL_HTML, /@media \(max-width:1119px\)/);
  assert.match(SHELL_HTML, /grid-template-columns:320px minmax\(0,980px\) minmax\(420px,1fr\)/);
  assert.match(SHELL_HTML, /max-width:980px/);
  assert.match(SHELL_HTML, /\.left\{display:none\}/);
  assert.match(SHELL_HTML, /\.main\{display:grid;grid-template-columns:minmax\(0,980px\) minmax\(400px,1fr\)/);
});

// ---------------------------------------------------------------------------
// markdown / 页面结构
// ---------------------------------------------------------------------------
test('renderMarkdown: 标题 / 段落 / 列表 / 表格 / 围栏代码 / 行内代码 / HTML 转义', () => {
  const md = ['## 标题', '', '一段 **粗体** 与 ' + BT + 'code' + BT + '。', '', '- a', '- b', '', '| k | v |', '| --- | --- |', '| x | y |', '', FENCE + 'js', 'const x = 1 < 2;', FENCE].join('\n');
  const html = renderMarkdown(md);
  assert.match(html, /<h3>标题<\/h3>/);
  assert.match(html, /<b>粗体<\/b>/);
  assert.match(html, /<code>code<\/code>/);
  assert.match(html, /<ul><li>a<\/li><li>b<\/li><\/ul>/);
  assert.match(html, /<table><tr><th>k<\/th><th>v<\/th><\/tr><tr><td>x<\/td><td>y<\/td><\/tr><\/table>/);
  assert.match(html, /const x = 1 &lt; 2;/);
  assert.doesNotMatch(renderMarkdown('<script>alert(1)</script>'), /<script>/);   // 裸 HTML 不放行
  assert.equal(escapeHtml('a & b < c "d"'), 'a &amp; b &lt; c &quot;d&quot;');
});

test('renderMarkdown: markdown 链接 href 白名单——javascript:/data:/vbscript: 按纯文本，不生成 <a>', () => {
  // 放行的四种：页内锚点 / 站内路径 / 站内相对 / http(s)
  assert.match(renderMarkdown('[锚](#sec-01)'), /<a href="#sec-01">锚<\/a>/);
  assert.match(renderMarkdown('[页](/component/lib__a.js.md)'), /<a href="\/component\/lib__a\.js\.md">页<\/a>/);
  assert.match(renderMarkdown('[简](https://example.com/x)'), /<a href="https:\/\/example\.com\/x">简<\/a>/);
  assert.match(renderMarkdown('[纯](HTTP://example.com)'), /<a href="HTTP:\/\/example\.com">纯<\/a>/);
  // 不存在的 scheme / 协议相对 / 内嵌在句子里：只留文字，不留链接
  for (const bad of ['javascript:alert(1)', 'data:text/html,<script>x</script>', 'vbscript:msgbox', '//evil.example/x', 'file:///etc/passwd']) {
    const html = renderMarkdown('[点我](' + bad + ')');
    assert.doesNotMatch(html, /<a /, bad + ' 不得生成 <a>');
    assert.match(html, /点我/, '链接文字仍按纯文本显示');
  }
});

test('frontmatter: 解析 + stripFrontmatter 不吞正文', () => {
  const { data, body } = parseFrontmatter(pageMd);
  assert.equal(data.title, 'lib/hook.js');
  assert.equal(data.layer, 0);
  assert.equal(data.tour_step, 2);
  assert.match(body, /^# lib\/hook\.js/);
  assert.equal(stripFrontmatter(pageMd), body);
  assert.equal(parseFrontmatter('# plain').data.title, undefined);
});

// 计划 §7.16.4（t-42 / 台账 O）：stale 曾被列进 NUMERIC_FM，Number('true') → 0，
// 把「已过期」读成「不过期」。现在按原文透传；其它数值字段口径不变。
test('frontmatter: stale 不再被当数字（true ≠ 0）；其它数值字段行为不变', () => {
  const { data } = parseFrontmatter([
    '---', 'stale: true', 'layer: 2', 'tour_step: 3', 'atoms: 4', 'commits: 5', '---', '# x',
  ].join('\n'));
  assert.notEqual(data.stale, 0, 'stale: true 不许解析成 0');
  assert.equal(data.stale, 'true', '布尔字段保留原文（本实现选择：字符串透传）');
  assert.equal(parseFrontmatter('---\nstale: false\n---\n').data.stale, 'false');
  assert.deepEqual([data.layer, data.tour_step, data.atoms, data.commits], [2, 3, 4, 5]);
  for (const key of ['layer', 'tour_step', 'atoms', 'commits']) {
    assert.equal(typeof data[key], 'number', key + ' 仍是数字（既有口径不变）');
  }
  // 数值字段的既有降级（非数字 → 0）不因本次改动漂移
  assert.equal(parseFrontmatter('---\nlayer: abc\n---\n').data.layer, 0);
});

test('parseSections: 8 个编号节被认出；围栏里的 ## 不是标题；缺节留空', () => {
  const parsed = parseSections(pageMd);
  assert.deepEqual(parsed.sections.map(s => s.number), ['01', '02', '03', '04', '05', '06', '07', '08']);
  assert.equal(parsed.sections[0].title, '一句话');
  const fenced = parseSections('## 01 一句话\n\n' + FENCE + '\n## 不是标题\n' + FENCE + '\n');
  assert.equal(fenced.sections.length, 1);
  assert.deepEqual(parseSectionHeading('07 决策史'), { number: '07', title: '决策史' });
  assert.deepEqual(parseSectionHeading('Decision history'), { number: null, title: 'Decision history' });
  assert.deepEqual(PAGE_SECTION_ORDER, ['01', '02', '03', '04', '05', '06', '07', '08']);
  assert.equal(PAGE_SECTION_TITLES['08'], '本页用到的词');
});

test('parseDecisionEntries: (sha, date) / (date) / 解析失败降级，一行不丢', () => {
  const rows = parseDecisionEntries([
    '- **标题一** — 原因一。 (8b2c39a, 2026-11-30)',
    '- **标题二** — 原因二。 (2026-11-30)',
    '- **标题三** 没有元信息',
  ].join('\n'));
  assert.equal(rows.length, 3);
  assert.deepEqual({ title: rows[0].title, why: rows[0].why, date: rows[0].date, version: rows[0].version },
    { title: '标题一', why: '原因一。', date: '2026-11-30', version: '8b2c39a' });
  assert.equal(rows[1].version, '—');                 // 无 sha → 不编造
  assert.equal(rows[1].date, '2026-11-30');
  assert.equal(rows[2].date, '—');                    // 认不出元信息 → 降级，不丢行
  assert.deepEqual(parseDecisionEntries(''), []);
});

test('parseTerms / parsePitfalls / splitPitfall: 真实生成格式', () => {
  const termsBody = '- ' + BT + 'hook' + BT + ' —— git 提交后自动跑的一小段脚本。\n- ' + BT + '原子' + BT + ' —— 一条最小的记录。';
  assert.deepEqual(parseTerms(termsBody), [
    { term: 'hook', plain: 'git 提交后自动跑的一小段脚本。' },
    { term: '原子', plain: '一条最小的记录。' },
  ]);
  const pits = parsePitfalls('- 没装 hook 就完全不记。 doctor @ lib/doctor.js\n- 报错被丢掉了。 captureHead @ lib/hook.js');
  assert.deepEqual(pits[0], { text: '没装 hook 就完全不记。', anchor: 'doctor @ lib/doctor.js' });
  assert.deepEqual(splitPitfall('没有锚点的一行'), { text: '没有锚点的一行', anchor: null });
});

test('pickIllustration: 只返回 { name }——SVG 本体在 site/assets/illustrations/ 文件里，壳不留第二份真源', () => {
  const receipt = pickIllustration('超市收银条：出门自动打一张小票');
  assert.deepEqual(receipt, { name: 'receipt' });
  assert.equal('svg' in receipt, false, '壳不许再内联 SVG（唯一真源 = 文件）');
  assert.equal(pickIllustration('一条不断追加的账本').name, 'ledger');
  assert.equal(pickIllustration('管道').name, 'pipe');
});

test('pickIllustration: 中文命中（像账本一样记账 → ledger）与英文命中（a pipeline of steps → pipe）', () => {
  assert.deepEqual(pickIllustration('像账本一样记账'), { name: 'ledger' });
  assert.deepEqual(pickIllustration('a pipeline of steps'), { name: 'pipe' });
  assert.deepEqual(pickIllustration('地铁闸门'), { name: 'door' });
  assert.deepEqual(pickIllustration('a conveyor belt'), { name: 'conveyor' });
});

test('pickIllustration: 不命中 → null（随便写写 / 空串 / 未知比喻），渲染层不输出节点', () => {
  assert.equal(pickIllustration('随便写写'), null);
  assert.equal(pickIllustration(''), null);
  assert.equal(pickIllustration(null), null);
  assert.equal(pickIllustration('完全不认识的东西'), null);
  assert.equal(illustrationSlot('随便写写'), '');
});

// ---------------------------------------------------------------------------
// 插画库（计划 §7.9 / 账本 t-35）：12 个独立 SVG 是唯一真源；壳 fetch + innerHTML 注入；
// 不命中与 fetch 失败都不输出节点（不占位、不报错）。
// ---------------------------------------------------------------------------
const ILLUSTRATION_DIR = new URL('../site/assets/illustrations/', import.meta.url);
const ILLUSTRATION_NAMES = ['receipt', 'ledger', 'map', 'pipe', 'funnel', 'gear', 'conveyor', 'mail', 'door', 'bridge', 'warehouse', 'clock'];

test('插画库: 恰好 12 个独立 SVG 文件，风格统一（<svg / viewBox 120 / currentColor / 只线条）', () => {
  const files = readdirSync(ILLUSTRATION_DIR).filter(f => f.endsWith('.svg')).sort();
  assert.deepEqual(files, ILLUSTRATION_NAMES.slice().sort().map(n => n + '.svg'));
  for (const name of ILLUSTRATION_NAMES) {
    const text = readFileSync(new URL(name + '.svg', ILLUSTRATION_DIR), 'utf8');
    assert.match(text, /^<svg /, name + ': 必须以 <svg 开头');
    assert.match(text, /viewBox="0 0 120 120"/, name);
    assert.match(text, /stroke="currentColor"/, name);
    assert.match(text, /fill="none"/, name);
    assert.match(text, /role="img"/, name);
    assert.match(text, /aria-label="[^"]*插画"/, name);
    assert.doesNotMatch(text, /<text|<image|<use|<style/i, name + ': 不许文字 / 位图 / 外部引用');
    assert.doesNotMatch(text, /href=|xlink:|url\(/i, name + ': 不许外部引用');
    assert.equal(/fill="(?!none")/.test(text), false, name + ': 只许 fill="none"（纯线条，无填充）');
  }
});

test('插画渲染: 有匹配 → 类比卡给注入容器（不是内联 SVG）；无匹配 → 页面里不出现 class="spot"', () => {
  // 有匹配：容器带 data-illustration，SVG 已不在 HTML 里（要 fetch 才拿得到）
  const matched = renderPageBody(pageModel());
  assert.match(matched, /data-illustration="receipt"/);
  assert.doesNotMatch(matched, /<svg class="spot"/);
  assert.match(illustrationSlot('账本'), new RegExp('data-illustration="ledger"'));
  assert.equal(illustrationSlot('账本').includes('<svg'), false);

  // 无匹配：一个节点都不输出（连占位都没有），类比卡收起右侧那一栏
  const noMatch = pageMd.replace('**超市收银条。** 你买完东西出门，机器自动打一张小票。', '**随便写写。** 这个比方里没有任何图库关键词。');
  const body = renderPageBody(pageModel({ markdown: noMatch }));
  assert.equal(body.includes('class="spot"'), false);
  assert.equal(body.includes('data-illustration'), false);
  assert.match(body, /class="analogy no-art"/);
});

function fakeSpot(name) {
  const parent = { classes: new Set(), classList: { add(c) { parent.classes.add(c); } } };
  const node = {
    innerHTML: '',
    removed: false,
    parentElement: parent,
    firstElementChild: null,
    getAttribute: key => (key === 'data-illustration' ? name : null),
    // 按 DOM 语义：remove() 之后 parentElement 就是 null。假节点清了它，才能让
    // 「先 remove 再读 parentElement」这类取值错误在测试里红，而不是被绿测藏住（评审 #2）。
    remove() { node.removed = true; node.parentElement = null; },
  };
  return node;
}

test('插画渲染: 有匹配 → fetch assets/illustrations/<name>.svg，取回的 SVG 文本 innerHTML 注入容器', async () => {
  const svg = readFileSync(new URL('ledger.svg', ILLUSTRATION_DIR), 'utf8');
  const calls = [];
  const node = fakeSpot('ledger');
  const ok = await injectIllustration(node, {
    fetchImpl: async url => { calls.push(url); return { ok: true, status: 200, text: async () => svg }; },
  });
  assert.equal(ok, true);
  assert.deepEqual(calls, ['assets/illustrations/ledger.svg']);   // 请求路径 = 壳同源的相对路径
  assert.equal(node.innerHTML, svg);
  assert.equal(node.removed, false);
  assert.equal(ILLUSTRATION_BASE, 'assets/illustrations/');
  assert.equal(ILLUSTRATION_HOST, 'lore-spot');
  assert.equal(illustrationUrl('ledger'), 'assets/illustrations/ledger.svg');
  assert.equal(illustrationUrl('../x'), null);                    // 名字白名单：拼不出越界路径
});

test('插画渲染: fetch 失败（404 / 网络错 / 返回的不是 SVG）→ 无节点、不占位、不抛异常', async () => {
  const cases = [
    async () => { throw new Error('network down'); },
    async () => ({ ok: false, status: 404, text: async () => 'not found' }),
    async () => ({ ok: true, status: 200, text: async () => '<html><body>oops</body></html>' }),
  ];
  for (const fetchImpl of cases) {
    const node = fakeSpot('ledger');
    const parent = node.parentElement;                             // remove() 之后 parentElement 会变 null，先留住
    let ok = null;
    await assert.doesNotReject(async () => { ok = await injectIllustration(node, { fetchImpl }); });
    assert.equal(ok, false);
    assert.equal(node.innerHTML, '');
    assert.equal(node.removed, true);                              // 节点被摘掉（不占位）
    assert.equal(node.parentElement, null, '假节点按 DOM 语义：remove() 之后 parentElement 是 null');
    assert.equal(parent.classes.has('no-art'), true, 'fetch 失败后父级必须带 no-art（否则留下 136px 空白栏）');
  }
  // 名字非法 → 连请求都不发
  const calls = [];
  const node = fakeSpot('../../etc/passwd');
  const ok = await injectIllustration(node, {
    fetchImpl: async url => { calls.push(url); return { ok: true, text: async () => '<svg/>' }; },
  });
  assert.equal(ok, false);
  assert.deepEqual(calls, []);
  assert.equal(node.removed, true);
});

// ---------------------------------------------------------------------------
// 页面模型（规格 §5 / §11）
// ---------------------------------------------------------------------------
test('buildPageModel: 8 节齐全 / 目录 8 项 / 决策 2 条 / 术语 2 个 / 上下位置来自 map', () => {
  const model = pageModel();
  assert.equal(model.sections.length, 8);
  assert.ok(model.sections.every(s => s.title));
  assert.equal(model.toc.length, 8);
  assert.equal(model.decisions.length, 2);
  assert.equal(model.terms.length, 2);
  assert.equal(model.where.id, 'lib/hook.js');
  assert.deepEqual(model.where.downstreamModules.sort(), ['lib/atom.js', 'lib/journal.js']);
  assert.deepEqual(model.where.upstreamModules, ['lib/cli.js']);
  assert.deepEqual(model.where.externalUpstream, ['git']);     // 旧 map.json 把外部包混在 upstream：只当外部包，不画成模块
  assert.equal(model.where.step, 2);
  assert.equal(model.layerName, '入口层');
  assert.equal(model.tourStep, 2);
  assert.equal(model.title, 'lib/hook.js');
  assert.equal(model.lede, PAGE.summary);
  assert.match(model.whereSvg, /lib\/hook\.js/);
});

test('buildPageModel：失败账 key = page:<id>:<sources 哈希> 时右栏仍能显示（旧裸 id 也兼容）', () => {
  const hashed = {
    'page:lib/hook.js:0123456789abcdef': {
      key: 'page:lib/hook.js:0123456789abcdef', failures: 1, tier: 'structural',
      reasonKind: 'timeout', automatic: false, advice: '把单页超时调大',
    },
  };
  const model = buildPageModel({ page: PAGE, markdown: pageMd, map: MAP, glossary: GLOSSARY, gates: { pages: {} }, manifest: MANIFEST, failures: hashed });
  assert.equal(model.failure.tier, 'structural');
  assert.ok(model.checks.some(c => /自动重试已停/.test(String(c.text ?? ''))), '右栏检查卡必须看到停止自动重试');
  assert.ok(renderPageRail(model).includes('自动重试已停'));
  // 旧格式（裸模块 id）继续可读：升级前写下的失败记录不能突然从界面消失
  const legacy = buildPageModel({
    page: PAGE, markdown: pageMd, map: MAP, glossary: GLOSSARY, gates: { pages: {} }, manifest: MANIFEST,
    failures: { 'lib/hook.js': { failures: 2, tier: 'transient', reasonKind: 'backend-exit', automatic: true, advice: '偶发失败' } },
  });
  assert.equal(legacy.failure.failures, 2);
  assert.equal(legacy.failure.tier, 'transient');
});

test('buildPageModel: 缺节显式空态（不伪造内容），且绝不出现 undefined/[object Object]', () => {
  const onlyOne = pageModel({ markdown: '---\ntitle: x\n---\n## 01 一句话\n\n只有一句话。\n' });
  assert.equal(onlyOne.sections.length, 8);
  const empty = onlyOne.sections.filter(s => s.empty).map(s => s.number);
  assert.deepEqual(empty, ['02', '03', '04', '05', '06', '07', '08']);
  const body = renderPageBody(onlyOne);
  assert.match(body, /这一节还没有内容/);
  for (const bad of ['undefined', '[object Object]', '>null<']) assert.equal(body.includes(bad), false, bad);
});

test('renderPageHeader / renderPageBody / renderPageRail: 设计稿组件与右栏六张卡都在', () => {
  const model = pageModel();
  const header = renderPageHeader(model);
  assert.match(header, /class="crumbs"/);
  assert.match(header, /class="chip l0"/);
  assert.match(header, /路线第 2 步/);
  assert.match(header, /class="modes"/);
  assert.match(header, /data-mode="ov"/);
  assert.match(header, /class="tiles"/);
  assert.match(header, /最后更新 2026-12-04/);

  const body = renderPageBody(model);
  for (const n of PAGE_SECTION_ORDER) assert.match(body, new RegExp('id="sec-' + n + '"'));
  assert.match(body, /class="analogy/);               // 02 类比卡
  assert.match(body, /class="spot"/);                 // 插画（收银条）
  assert.match(body, /class="pit"/);                  // 06 坑清单
  assert.match(body, /class="tl"/);                   // 07 时间线
  assert.match(body, /class="terms"/);                // 08 术语卡
  assert.match(body, /class="src ai"/);
  assert.match(body, /class="src prog"/);
  assert.match(body, /class="sec dp"/);               // 05–07 是「深入」档

  const rail = renderPageRail(model, { wikiHref: '/wiki/' });
  for (const card of ['本页目录', '这一页在哪', '改这里会影响谁', '这一页过关了吗', '谁写的', '改这一页']) {
    assert.match(rail, new RegExp(card));
  }
  assert.match(rail, /data-rewrite-page="component\/lib__hook\.js\.md"/);
  assert.match(rail, /href="\/wiki\/component\/lib__hook\.js\.md"/);
  assert.match(rail, /class="nb"/);
});

// 计划 §7.35-D（owner：某一段不满意怎么办）：每个节标题右侧一个「改这节」按钮——
// 点击走既有排队（POST /api/sync/rewrite-requests + instruction），**零 AI、不自动跑写手**。
test('节级重写：每节都有「改这节」按钮（data-rewrite-section），排队 instruction 含「第 N 节」', () => {
  const model = pageModel();
  const body = renderPageBody(model);
  for (const n of PAGE_SECTION_ORDER) {
    assert.match(body, new RegExp('data-rewrite-page="component\\/lib__hook\\.js\\.md" data-rewrite-section="' + n + '"'), n);
  }
  assert.equal((body.match(/data-rewrite-section=/g) || []).length, 8, '八节各一个入口，不多不少');
  assert.match(body, /改这节/);
  assert.equal(/fetch\(/.test(body), false, '渲染期不发请求：它只是按钮');

  // instruction 预填「只重写第 N 节（标题）：」；有补充就接在后面，没补充就只写节号说明。
  assert.equal(sectionRewriteInstruction({ number: '03', title: '30 秒看懂' }, ''), '只重写第 03 节（30 秒看懂）：');
  assert.equal(
    sectionRewriteInstruction({ number: '03', title: '30 秒看懂' }, '把例子换成快递驿站'),
    '只重写第 03 节（30 秒看懂）：把例子换成快递驿站',
  );
  assert.equal(sectionRewriteInstruction({ number: '06', title: '坑与边界' }), '只重写第 06 节（坑与边界）：');
  assert.match(sectionRewriteInstruction({ number: '01', title: '一句话' }, '  '), /只重写第 01 节/);
  assert.equal(sectionRewriteInstruction(null, '整页随便改'), '整页随便改');

  // 壳（index.html）真的消费这些钩子：同一条既有端点，不新增 POST。
  assert.match(SHELL_HTML, /sectionRewriteInstruction\(/);
  assert.match(SHELL_HTML, /rewrite\.dataset\.rewriteSection/);
  assert.match(SHELL_HTML, /'api\/sync\/rewrite-requests'/);
  assert.match(SHELL_HTML, /instruction: instruction \|\| undefined/);
});

test('buildPageModel: gates 记录 → 过关检查读真实 warning；模型被替换 → 明说不假装', () => {
  const gates = { pages: { 'lib/hook.js': { warnings: [{ gate: 'structure', id: 'x', message: '位置与地图不一致' }] } } };
  const model = pageModel({ gates });
  const structure = model.checks.find(c => c.text.includes('结构闸'));
  assert.equal(structure.ok, false);
  assert.match(structure.text, /位置与地图不一致/);

  const replaced = pageModel({ page: { writer: { backend: 'mcode', requested: 'A', actual: 'B', replaced: true } } });
  assert.equal(replaced.writer.replaced, true);
  assert.match(renderPageRail(replaced), /不是同一个/);
});

test('谁写的卡: 模型对象按身份显示「后端 · 模型（变体）」，旧产物自愈且无 [object Object]', () => {
  const requested = { providerId: 'minimax', modelId: 'MiniMax-M3.1-Flash', variant: 'thinking' };
  const actual = { ...requested, structuredOutputMode: 'native_strict' };
  // 旧产物：requested/actual 是对象，replaced 还被误判成 true——壳按身份重算，不该报警。
  const model = pageModel({ page: { writer: { backend: 'mcode', requested, actual, replaced: true } } });
  assert.equal(model.writer.replaced, false);
  assert.equal(model.writer.model, 'MiniMax-M3.1-Flash（thinking）');
  const rail = renderPageRail(model);
  assert.equal(rail.includes('[object Object]'), false);
  assert.match(rail, /mcode · MiniMax-M3\.1-Flash（thinking）/);
  assert.doesNotMatch(rail, /不是同一个/);
});

test('谁写的卡: 真替换时追加「请求 X，实际 Y」两名人话，且无 [object Object]', () => {
  const requested = { providerId: 'minimax', modelId: 'MiniMax-M3.1-Flash', variant: 'thinking' };
  const actual = { providerId: 'minimax', modelId: 'MiniMax-M4', variant: 'max' };
  const model = pageModel({ page: { writer: { backend: 'mcode', requested, actual, replaced: true } } });
  assert.equal(model.writer.replaced, true);
  const rail = renderPageRail(model);
  assert.equal(rail.includes('[object Object]'), false);
  assert.match(rail, /请求的模型 MiniMax-M3\.1-Flash（thinking）/);
  assert.match(rail, /实际运行的 MiniMax-M4（max）/);
});

// ---------------------------------------------------------------------------
// 首页（规格 §11）
// ---------------------------------------------------------------------------
test('buildHomeModel: 统计 / 三层 / 路线 / 边 / 模块元信息 / 最近更新 / 术语', () => {
  const model = buildHomeModel({ map: MAP, manifest: MANIFEST, glossary: GLOSSARY });
  assert.equal(model.modules.length, 4);
  assert.equal(model.pageCount, 1);
  assert.deepEqual(model.layers.map(l => l.name), ['入口层', '基础层']);
  assert.equal(model.edges.length, 3);
  assert.equal(model.tour.length, 2);
  assert.equal(model.meta['lib/hook.js'].uses.length, 2);
  assert.equal(model.meta['lib/hook.js'].usedBy.length, 1);
  assert.equal(model.meta['lib/hook.js'].step, 2);
  assert.equal(model.meta['lib/hook.js'].pageKey, 'component/lib/hook.js');
  assert.equal(model.recent[0].key, 'component/lib/hook.js');
  assert.equal(model.stats[0].value, '1');
  assert.equal(model.stats[1].value, '4');
  assert.equal(model.stats[2].value, '2');
  assert.equal(model.stats[3].value, '3');
  assert.equal(model.empty, false);
  assert.equal(model.topDecisions.length, 1);          // 首页决策史锚点用真实 atoms 读数
  assert.deepEqual(model.topDecisions[0], { key: 'component/lib/hook.js', title: 'hook', atoms: 3 });
});

// t-49（计划 §7.18.1）：首页统计项按 **label** 取数，不依赖 stats 数组下标。
// 用例钉死两件事：① 打乱 stats 顺序后术语表链接的数字不变（下标取数会静默错位）；
// ② label 不存在 → 回退 '0'（不输出 undefined，也不猜一个别的项）。
test('statByLabel: 打乱 stats 顺序后术语表链接数字不变；label 缺失回退 \'0\'', () => {
  const model = buildHomeModel({ map: MAP, manifest: MANIFEST, glossary: GLOSSARY });
  assert.equal(statByLabel(model, '术语'), '3');
  assert.match(renderHomeRail(model), /术语表里全部 3 个/);

  // 内容与顺序脱钩：倒序后的 stats 仍按 label 取到同一个数字（这本是一条隐式契约，现在显式钉住）
  const shuffled = { ...model, stats: model.stats.slice().reverse() };
  assert.deepEqual(shuffled.stats.map(item => item.label), model.stats.map(item => item.label).reverse());
  assert.equal(statByLabel(shuffled, '术语'), '3');
  assert.match(renderHomeRail(shuffled), /术语表里全部 3 个/);
  assert.equal(statByLabel(shuffled, '模块'), '4');

  // label 不存在 / stats 缺失 → 回退（默认 '0'，也可显式给）
  assert.equal(statByLabel(model, '没有这一项'), '0');
  assert.equal(statByLabel(model, '没有这一项', '—'), '—');
  assert.equal(statByLabel({}, '术语'), '0');
  assert.equal(statByLabel(null, '术语'), '0');
});

// 评审 #3（计划 §7.18.1）：把「链接 ↔ label」的绑定钉在**渲染层**。只断言 statByLabel
// 函数本身，发现不了 renderHomeRail 误用别的 label（或退回按下标取数）——那种错误只在
// 渲染输出里露出来。这里用与其它三项都不同的术语数（5）做哨兵。
test('renderHomeRail: 术语表链接写的是本 model 的「术语」项，不随 stats 顺序或别的 label 漂移', () => {
  const glossary = {
    ...GLOSSARY,
    terms: [...GLOSSARY.terms,
      { term: '闸门', plain: '页面写完要过的检查。', appearsIn: [], source: 'code' },
      { term: '冷读者', plain: '不带上下文只读一遍的人。', appearsIn: [], source: 'code' }],
  };
  const model = buildHomeModel({ map: MAP, manifest: MANIFEST, glossary });
  const termCount = String(model.stats.find(item => item.label === '术语').value);
  assert.equal(termCount, '5', '前置：术语数与其它统计项（1 / 4 / 2）都不同，错用 label 必露馅');

  // 顺序打乱后仍取「术语」这一项：下标取数会显示 1（打乱后 stats[3] 是「页面」）。
  const shuffled = { ...model, stats: model.stats.slice().reverse() };
  assert.match(renderHomeRail(shuffled), new RegExp('术语表里全部 ' + termCount + ' 个'));

  // 反证：渲染出的数字不可能来自其它任一统计项（排除「碰巧数字相同」的假通过）。
  const html = renderHomeRail(shuffled);
  for (const item of model.stats.filter(entry => entry.label !== '术语')) {
    assert.equal(html.includes('术语表里全部 ' + item.value + ' 个'), false,
      '链接数字不应是「' + item.label + '」项（' + item.value + '）');
  }
});

test('home: 空地图 → 可见空态文案，不是空白/undefined', () => {
  const model = buildHomeModel({ map: null, manifest: { axes: [] }, glossary: null });
  assert.equal(model.empty, true);
  assert.match(renderHomeHero(model), /地图还没算出来/);
  assert.match(renderHomeMap(model), /还没有地图/);
  assert.match(renderTourList(model, null), /路线还没算出来/);
  assert.match(renderHomeRail(model), /术语表还没生成/);
  assert.equal(renderHomeMap(model).includes('undefined'), false);
});

test('manifest 404：空骨架走空态（不是红条）；真 500 / 坏 JSON / 网络错误仍报错', () => {
  assert.deepEqual(emptyManifest(), { axes: [] });
  assert.equal(isEmptyManifest({ axes: [] }), true);
  assert.equal(isEmptyManifest({ axes: [{ id: 'component', pages: [] }] }), true);
  assert.equal(isEmptyManifest({ axes: [{ id: 'component', pages: [PAGE] }] }), false);
  assert.equal(isEmptyManifest(null), true);

  const notFound = Object.assign(new Error('响应不是 JSON（HTTP 404）'), { status: 404 });
  assert.deepEqual(classifyManifestFailure(notFound), { missing: true, error: null });
  const server = Object.assign(new Error('HTTP 500'), { status: 500 });
  assert.deepEqual(classifyManifestFailure(server), { missing: false, error: 'HTTP 500' });
  const badJson = Object.assign(new Error('响应不是 JSON（HTTP 200）'), { status: 200 });
  assert.deepEqual(classifyManifestFailure(badJson), { missing: false, error: '响应不是 JSON（HTTP 200）' });
  assert.deepEqual(classifyManifestFailure(new Error('Failed to fetch')),
    { missing: false, error: 'Failed to fetch' });

  assert.equal(EMPTY_PAGES_HINT, '还没有页面 —— 先跑 <code>lore sync</code> 生成');
  const note = emptyPagesNote();
  assert.match(note, /^<p class="note empty-hint">/);
  assert.match(note, /还没有页面 —— 先跑 <code>lore sync<\/code> 生成/);
  assert.doesNotMatch(note, /error-state/);

  // 结构：404 分支只把 missing 交给空骨架；BOOT_ERROR 只接非 404 的真异常。
  assert.match(SHELL_HTML, /const state = classifyManifestFailure\(e\);/);
  assert.match(SHELL_HTML, /MANIFEST_MISSING = state\.missing;/);
  assert.match(SHELL_HTML, /BOOT_ERROR = state\.error;/);
  // 页面视图在空 manifest 下走可读空态，不落到「无此页」红字。
  assert.match(SHELL_HTML, /if \(isEmptyManifest\(MANIFEST\)\) \{[\s\S]*?还没有页面[\s\S]*?return;/);
});

test('hero 标题不在 .prose 窄容器里：全宽 hero slot + hb-copy；1440/2000 断点留白足够', () => {
  const heroIdx = SHELL_HTML.indexOf('id="hero-band"');
  const mainIdx = SHELL_HTML.indexOf('<div class="main" id="main">');
  const proseIdx = SHELL_HTML.indexOf('<article class="prose" id="prose">');
  assert.ok(heroIdx > 0, 'index.html 必须有 hero slot');
  assert.ok(heroIdx < mainIdx, 'hero slot 必须在三栏网格之前（不在 .prose 里）');
  assert.ok(mainIdx < proseIdx);
  assert.match(SHELL_HTML, /#hero-band\{max-width:1560px;margin:0 auto\}/);
  assert.match(SHELL_HTML, /@media \(min-width:2000px\)\{#hero-band\{max-width:2080px\}\}/);
  assert.match(SHELL_HTML, /\.hb\{[^}]*grid-template-columns:minmax\(0,1fr\) minmax\(0,600px\)/);
  assert.match(SHELL_HTML, /\.hb-copy\{min-width:0\}/);
  const hero = renderHomeHero(buildHomeModel({ map: MAP, manifest: MANIFEST, glossary: GLOSSARY }));
  assert.match(hero, /<div class="hb"><div class="hb-copy">/);
});

test('route band: 首页 + 路线步；无页面的步不可点；箭头只落在有页面的步骤上', () => {
  const order = buildRouteOrder({ map: MAP, manifest: MANIFEST });
  // lib/cli.js 在地图路线里，但 fixture 没有它的页面 → key 为空（不可点），不伪造链接
  assert.deepEqual(order.map(o => o.key), ['home', '', 'component/lib/hook.js']);
  assert.equal(routePosition(order, 'home').prev, null);
  assert.equal(routeNeighbors(order, 'home').prev, null);
  assert.equal(routeNeighbors(order, 'home').next.key, 'component/lib/hook.js');   // 跳过无页面的步
  const last = routeNeighbors(order, 'component/lib/hook.js');
  assert.equal(last.next, null);
  assert.equal(last.prev.key, 'home');

  const home = renderRouteBand({ map: MAP, manifest: MANIFEST }, 'home');
  assert.match(home, /阅读路线/);
  assert.match(home, /data-go="component\/lib\/hook\.js"/);
  assert.match(home, /data-route="1"/);
  assert.match(home, /data-route="-1" disabled/);
  assert.match(home, /（还没有页面）/);
  const lastBand = renderRouteBand({ map: MAP, manifest: MANIFEST }, 'component/lib/hook.js');
  assert.match(lastBand, /class="stop now"[^>]*title="lib\/hook\.js"/);
  assert.match(lastBand, /下一步 →<\/button>/);
  assert.match(lastBand, /data-route="1" disabled/);
});

// t-83 / S1：旧 map.json 的 tour[].module 是**整个模块对象**（mal-analyze-cli 仓实测 14 处被渲染成
// [object Object]）。第一层保险是 lib/mapload.js 的 normalizeMapTour（读 map 的唯一入口）；
// 壳有自己的数据通道（直接 fetch map.json），所以 buildRouteOrder / renderRouteBand / renderHome*
// 也要各自兜一层：只把字符串 id 插进 HTML，对象绝不打到页面上。
test('旧 map 的 tour[].module 是模块对象 → 壳渲染 0 个 [object Object]（路线带 / 首页 / 地图）', () => {
  const moduleOf = id => MAP.modules.find(m => m.id === id);
  const legacyMap = {
    ...MAP,
    tour: [
      { step: 1, module: moduleOf('lib/cli.js'), why: '入口层 · 从这里顺着依赖读' },
      { step: 2, module: moduleOf('lib/hook.js'), why: '每次提交悄悄记一笔' },
    ],
  };

  // 路线顺序：label / title 取字符串 id（以前对象会被当 label 插进按钮）
  const order = buildRouteOrder({ map: legacyMap, manifest: MANIFEST });
  assert.deepEqual(order.map(item => item.label), ['首页', 'lib/cli.js', 'lib/hook.js']);
  assert.equal(order.every(item => typeof item.label === 'string'), true);

  // 首页模型：步骤的 module 归一成字符串 id（地图 / 路线列表 / 元信息查找都靠它）
  const model = buildHomeModel({ map: legacyMap, manifest: MANIFEST, glossary: GLOSSARY });
  assert.deepEqual(model.tour.map(step => step.module), ['lib/cli.js', 'lib/hook.js']);
  assert.equal(model.meta['lib/hook.js'].step, 2);

  const html = [
    renderRouteBand({ map: legacyMap, manifest: MANIFEST }, 'home'),
    renderLeftRail(model, MANIFEST, 'home'),
    renderHomeMap(model),
    renderTourList(model, MANIFEST),
    renderHomeHero(model),
    renderHomeTiles(model),
    renderHomeIntro(model),
    renderHomeRail(model),
  ].join('\n');
  assert.equal(html.includes('[object Object]'), false);
  assert.match(html, /lib\/hook\.js/);
  // 层标题的「路线第 N 步」按字符串 id 查到（旧格式以前整段丢掉）
  assert.match(renderHomeMap(model), /路线第 1, 2 步/);
  // buildWhere 的路线说明同理：拿得到步号，就不会把「路线第 2 步」显示成「不在路线里」
  assert.equal(buildWhere(legacyMap, 'lib/hook.js').step, 2);
});

test('home map: 节点带 data-id、边带 data-edges；点选/搜索所需的 meta 都在', () => {
  const model = buildHomeModel({ map: MAP, manifest: MANIFEST, glossary: GLOSSARY });
  const html = renderHomeMap(model);
  assert.match(html, /class="mapwrap"/);
  assert.match(html, /data-edges='/);
  assert.match(html, /data-meta='/);
  assert.match(html, /data-id="lib\/hook\.js"/);
  assert.match(html, /class="band" data-layer="0"/);
  assert.match(html, /class="band" data-layer="2"/);
  assert.match(html, /class="mapinfo"/);
  assert.match(html, /class="legend"/);
  assert.match(html, /class="node"/);
});

test('home map: 顶栏「地图」tab 的锚点 #home-map 真实存在（防静默回顶部）', () => {
  // index.html 的滚锚分支查 $('#home-map')；这个 id 必须出现在 renderHomeMap 的输出里，
  // 否则条件恒 false，「地图」tab 会静默回落到 scrollTo({top:0})——等于回顶部（规格 §11）。
  assert.ok(SHELL_HTML.includes('#home-map'), 'index.html 必须引用 #home-map 锚点');
  const html = renderHomeMap(buildHomeModel({ map: MAP, manifest: MANIFEST, glossary: GLOSSARY }));
  assert.ok(html.includes('id="home-map"'), 'renderHomeMap 输出必须带 id="home-map"');
});

test('home map: 扇入/扇出定义与「模块 id 即页面名」两条固定说明（不新增数据源）', () => {
  const html = renderHomeMap(buildHomeModel({ map: MAP, manifest: MANIFEST, glossary: GLOSSARY }));
  assert.match(html, /扇入 = 有多少模块依赖它；扇出 = 它依赖多少模块。/);
  assert.match(html, /模块 id 即页面名，例如 lib\/journal\.js 的页面就是 lib\/journal\.js。/);
  assert.equal(html.includes('undefined'), false);
});

test('home map: 层标题 = 名字 + 依赖深度第 N 层 + 模块数 + 「这一层通常是…」', () => {
  const html = renderHomeMap(buildHomeModel({ map: MAP, manifest: MANIFEST, glossary: GLOSSARY }));
  assert.match(html, /<b>入口层 · 依赖深度第 1 层<\/b>/);
  assert.match(html, /2 个模块 · 这一层通常是发起命令、对外接口/);
  assert.match(html, /<b>基础层 · 依赖深度第 3 层<\/b>/);
  assert.match(html, /2 个模块 · 这一层通常是可复用的底座/);
  assert.deepEqual([layerRoleText(0), layerRoleText(1), layerRoleText(2)],
    ['发起命令、对外接口', '业务流程', '可复用的底座']);
  assert.equal(layerDepthLabel(1), '依赖深度第 2 层');
  // 两套编号措辞分开：裸「第 N 层」不再出现，只允许「依赖深度第 N 层」
  assert.equal(/(?<!依赖深度)第 \d+ 层/.test(html), false, html);
});

test('home map: 模块卡有页面 → 「看这一页」真链接；没页面 → 明确写「还没有页面」', () => {
  const html = renderHomeMap(buildHomeModel({ map: MAP, manifest: MANIFEST, glossary: GLOSSARY }));
  assert.match(html, /<a class="n-go" href="#component\/lib\/hook\.js">看这一页 →<\/a>/);
  assert.match(html, /<span class="n-go nopage">还没有页面<\/span>/);
  // 没有页面的 lib/cli.js：明确标注，且不给假链接
  const cli = html.slice(html.indexOf('data-id="lib/cli.js"'));
  const cliNode = cli.slice(0, cli.indexOf('</div>'));
  assert.match(cliNode, /还没有页面/);
  assert.equal(cliNode.includes('n-go" href'), false, '没页面就不给链接，不伪造入口');
  // 有页面的 lib/hook.js：卡片里有到该页的链接
  const hook = html.slice(html.indexOf('data-id="lib/hook.js"'));
  const hookNode = hook.slice(0, hook.indexOf('</div>'));
  assert.match(hookNode, /href="#component\/lib\/hook\.js"/);
  assert.equal(hookNode.includes('还没有页面'), false);
});

test('tour: 每步写「路线第 M 步」+ 依赖深度；路线区说明完整步数（数字跟数据走）', () => {
  const model = buildHomeModel({ map: MAP, manifest: MANIFEST, glossary: GLOSSARY });
  const html = renderTourList(model, MANIFEST);
  assert.match(html, /完整路线 2 步，其余在第 2–3 层，可直接点地图或在搜索框输入模块名。/);
  assert.match(html, /路线第 1 步 · 入口层 · 扇入 0/);
  assert.match(html, /路线第 2 步 · 入口层 · 扇入 1/);
  assert.equal(/(?<!依赖深度)第 \d+ 层/.test(html), false, html);

  // 15 步的仓库（现状）：说明句里的步数由 map.json 的 tour 长度决定
  const many = {
    ...MAP,
    tour: Array.from({ length: 15 }, (_, i) => ({ step: i + 1, module: MAP.modules[i % MAP.modules.length].id, why: '' })),
  };
  const m15 = buildHomeModel({ map: many, manifest: MANIFEST, glossary: GLOSSARY });
  assert.match(renderTourList(m15, MANIFEST), /完整路线 15 步，其余在第 2–3 层/);
});

// §7.26 新增两个端点（api/prefs 外观持久化、api/writer/options 写手下拉），锁随之更新。
test('home: 自解释文案是纯函数输出，不引入新请求（端点清单与壳同步）', () => {
  const model = buildHomeModel({ map: MAP, manifest: MANIFEST, glossary: GLOSSARY });
  const parts = [
    renderHomeHero(model), renderHomeTiles(model), renderHomeMap(model),
    renderTourList(model, MANIFEST), renderHomeRail(model), renderLeftRail(model, MANIFEST, 'home'),
  ];
  for (const html of parts) assert.equal(/fetch\(|XMLHttpRequest/.test(html), false);
  const endpoints = [...new Set([...SHELL_HTML.matchAll(/'api\/[a-z/-]+'/g)].map(m => m[0]))].sort();
  assert.deepEqual(endpoints, [
    "'api/backend/probe'", "'api/config'", "'api/gates'", "'api/glossary'",
    "'api/human/visit'", "'api/map'", "'api/prefs'", "'api/sync/rewrite-requests'",
    "'api/sync/status'", "'api/writer/options'",
  ]);
});

test('layerWording: 旧 map.json 的「第 N 层」在显示层归一为「依赖深度第 N 层」（新数据原样）', () => {
  assert.equal(layerWording('入口层 · 扇入 1 · 第 2 层'), '入口层 · 扇入 1 · 依赖深度第 2 层');
  assert.equal(layerWording('入口层 · 扇入 1 · 依赖深度第 2 层'), '入口层 · 扇入 1 · 依赖深度第 2 层');   // 幂等
  assert.equal(layerWording('入口层 · 扇入 0 · 从这里顺着依赖读'), '入口层 · 扇入 0 · 从这里顺着依赖读');
  assert.equal(layerWording(''), '');
  // 左栏走的就是归一后的文案：旧 map.json 也不会把「第 N 层」混进首页
  const legacy = { ...MAP, tour: [{ step: 1, module: 'lib/cli.js', why: '入口层 · 扇入 0 · 第 1 层' }] };
  const model = buildHomeModel({ map: legacy, manifest: MANIFEST, glossary: GLOSSARY });
  const rail = renderLeftRail(model, MANIFEST, 'home');
  assert.match(rail, /依赖深度第 1 层/);
  assert.equal(/(?<!依赖深度)第 1 层/.test(rail), false, rail);
});

test('buildWhere: 外部包读 module.external（新 map.json）；旧 map 混在 upstream 里也认', () => {
  const map = {
    modules: [
      { id: 'a.js', sources: ['a.js'], upstream: ['b.js'], downstream: [], external: ['fs'] },
      { id: 'b.js', sources: ['b.js'], upstream: [], downstream: ['a.js'], external: [] },
    ],
  };
  const w = buildWhere(map, 'a.js');
  assert.deepEqual(w.upstream, ['b.js']);                 // 「谁用它」只含模块
  assert.deepEqual(w.upstreamModules, ['b.js']);
  assert.deepEqual(w.externalUpstream, ['fs']);           // 外部包单独读，不冒充模块
});

test('moduleMatches: 按 id / 层名 / 摘要 / 上下游匹配（顶部搜索高亮用）', () => {
  const model = buildHomeModel({ map: MAP, manifest: MANIFEST, glossary: GLOSSARY });
  const hook = { id: 'lib/hook.js' };
  assert.equal(moduleMatches(model.meta, hook, 'hook'), true);
  assert.equal(moduleMatches(model.meta, hook, '入口层'), true);
  assert.equal(moduleMatches(model.meta, hook, '悄悄记一笔'), true);
  assert.equal(moduleMatches(model.meta, hook, 'journal'), true);
  assert.equal(moduleMatches(model.meta, hook, '不存在'), false);
  assert.equal(moduleMatches(model.meta, hook, ''), false);
});

test('renderHomeHero/Tiles/Rail/LeftRail: 无 undefined、统计数字与状态读数可见', () => {
  const model = buildHomeModel({ map: MAP, manifest: MANIFEST, glossary: GLOSSARY });
  const html = [renderHomeHero(model), renderHomeTiles(model), renderHomeRail(model), renderLeftRail(model, MANIFEST, 'component/lib/hook.js')].join('\n');
  for (const bad of ['undefined', '[object Object]', '>null<']) assert.equal(html.includes(bad), false, bad);
  assert.match(renderHomeTiles(model), /<b>4<\/b><span>模块/);
  assert.match(renderHomeRail(model), /变了什么/);
  assert.match(renderHomeRail(model), /现在什么状态/);
  assert.match(renderLeftRail(model, MANIFEST, 'component/lib/hook.js'), /class="here"/);
});

// 计划 §7.35-A（owner 2026-12-12 实测）：首页「AI 段还没生成」的空态以前只渲染提示文字——
// 文案让你「点页面上的『现在刷新』」，而按钮只出现在过期 / 失败横幅里，于是那句提示指向一个不存在的按钮。
test('首页空态：AI 段还没生成时 hero 里有「现在刷新」按钮（data-home-refresh），横幅在场时不重复渲染', () => {
  const model = buildHomeModel({ map: MAP, manifest: MANIFEST, glossary: GLOSSARY });
  assert.equal(model.empty, false);
  assert.equal(model.screens.intro.painPoint, null);
  const hero = renderHomeHero(model);
  assert.match(hero, /AI 段还没生成/);
  assert.match(hero, /<button class="btn primary" data-home-refresh>现在刷新<\/button>/);
  // 同一个动作：index.html 的 wireHomeRefresh 绑 [data-home-refresh] → POST /api/home/refresh（不新增端点）。
  assert.match(SHELL_HTML, /\$\$\('\[data-home-refresh\]'\)/);
  assert.match(SHELL_HTML, /HOME_REFRESH_ENDPOINT, \{ method: 'POST' \}/);

  // 横幅已经在场（过期 / 确定性回退）→ hero 不再出第二个「现在刷新」，同一屏只有一个入口。
  for (const home of [{ stale: true, staleReason: ['readme'] }, { fallback: true }]) {
    const m = buildHomeModel({ map: MAP, manifest: MANIFEST, glossary: GLOSSARY, home });
    assert.doesNotMatch(renderHomeHero(m), /data-home-refresh/);
    assert.match(renderHomeStaleBanner(m), /data-home-refresh/);
  }

  // 有 AI 段 → 空态文案与按钮都不出现（不拿按钮冒充「还没生成」）。
  const filled = buildHomeModel({
    map: MAP, manifest: MANIFEST, glossary: GLOSSARY,
    home: {
      segments: {
        oneLiner: '一句话定位说得清这个仓库。',
        painPoint: '解决接手动笔前先读三天源码的痛点。',
        users: ['新人'], userFlow: [], dataFlow: [],
      },
    },
  });
  assert.doesNotMatch(renderHomeHero(filled), /data-home-refresh/);
  assert.doesNotMatch(renderHomeHero(filled), /AI 段还没生成/);
});

// ---------------------------------------------------------------------------
// 计划 §7.41（台账 t-81）：首页失败必须「说清为什么 + 给下一步」
// 断言 DOM 关键属性（横幅 / 片段 / 动作 / 下次重试），不做整段文案锁。
// ---------------------------------------------------------------------------
test('首页失败详情：anti-fabrication 人话原因 + ≤5 条片段 + 三个动作 + 下次重试本地时间', () => {
  const lastMessage = 'lore: home segments rejected (anti-fabrication): untraceable token(s) / uncovered fragment(s): '
    + [1, 2, 3, 4, 5, 6].map(i => 'users[' + i + ']: 未覆盖「片段' + i + '」（40% > 12%）').join('; ');
  const nextEligibleAt = '2026-12-12T09:36:01.000Z';
  const entry = {
    key: 'home:' + 'a'.repeat(64), failures: 2, tier: 'transient', reasonKind: 'anti-fabrication',
    automatic: true, nextEligibleAt, advice: '防编造校验没过：补齐材料。', lastMessage,
  };
  const model = buildHomeModel({
    map: MAP, manifest: MANIFEST, glossary: GLOSSARY,
    home: { materialHash: 'a'.repeat(64), fallback: true, stale: false, staleReason: [] },
    failureSnapshot: { entry, home: { fallback: true, stale: false, staleReason: [] } },
    configuredWriter: 'mcode',
  });
  assert.equal(model.retryBackend, 'dsh', '「换写手」= 当前设置写手的另一个');
  const html = renderHomeFailureDetail(model);
  // ① 人话原因：anti-fabrication 用专用解释（常量即真源），其余用账本 advice（见下一条用例）
  assert.match(html, /data-failure-banner="home-detail"/);
  assert.match(html, /data-reason-kind="anti-fabrication"/);
  assert.match(html, /data-failure-reason="anti-fabrication"/);
  assert.ok(html.includes(escapeHtml(HOME_FAILURE_REASON_TEXT['anti-fabrication'])));
  assert.equal(html.includes('需要人工处理'), false, '详情横幅不是旧的汇总横幅');

  // ② 片段最多 5 条（第 6 条被截掉），每条都是独立 li
  assert.equal([...html.matchAll(/data-failure-fragment>/g)].length, HOME_FAILURE_FRAGMENT_LIMIT);
  assert.ok(html.includes('片段1'));
  assert.equal(html.includes('片段6'), false, '最多列 5 条');

  // ③ 三个动作：重试（换写手，带另一个写手）/ 用确定性版本（纯说明）/ 去设置改模型
  assert.match(html, /data-home-refresh data-home-refresh-backend="dsh"/);
  assert.match(html, /data-home-use-fallback/);
  assert.match(html, /href="#config" data-home-config/);
  assert.match(html, /data-fallback-note hidden/, '「用确定性版本」的解释默认收起（点开只露说明）');

  // ④ 下次自动重试：属性带原始 ISO，展示文本是本地时间
  assert.match(html, new RegExp('data-failure-next-retry="' + nextEligibleAt.replace(/\./g, '\\.') + '"'));
  assert.match(html, new RegExp('datetime="' + nextEligibleAt.replace(/\./g, '\\.') + '"'));
  assert.ok(html.includes(escapeHtml(fmtLocalDateTime(nextEligibleAt))), '显示本地时间，不是 ISO 原串');

  // 结构性失败（nextEligibleAt=null）→ 明说自动重试已停，不显示假时间；换写手方向相反
  const stopped = buildHomeModel({
    map: MAP, manifest: MANIFEST, glossary: GLOSSARY,
    failureSnapshot: { entry: { ...entry, automatic: false, nextEligibleAt: null } }, configuredWriter: 'dsh',
  });
  assert.equal(stopped.retryBackend, 'mcode');
  const stoppedHtml = renderHomeFailureDetail(stopped);
  assert.match(stoppedHtml, /data-failure-auto="stopped"/);
  assert.equal(stoppedHtml.includes('data-failure-next-retry'), false);
  assert.match(stoppedHtml, /data-home-refresh-backend="mcode"/);

  // 其它 reasonKind 用 lib/failures.js 写进账本的 advice（这里不复制第二份建议）
  const other = renderHomeFailureDetail({
    homeFailureSnapshot: { entry: { reasonKind: 'timeout', advice: '把单页超时调大', lastMessage: null } },
  });
  assert.ok(other.includes(escapeHtml('把单页超时调大')));
  assert.match(other, /data-failure-fragments-empty/, '旧记录没有 lastMessage → 如实说没有明细，不编造');

  // 没有条目 → 不出横幅（不能拿「过期」冒充失败）
  assert.equal(renderHomeFailureDetail(buildHomeModel({ map: MAP, manifest: MANIFEST })), '');
  assert.equal(renderHomeFailureDetail(buildHomeModel({ failureSnapshot: { entry: null } })), '');
});

test('failureMessageFragments / failureReasonText / alternateWriter / fmtLocalDateTime：解析与方向', () => {
  const marker = 'lore: home segments rejected (anti-fabrication): untraceable token(s) / uncovered fragment(s): '
    + 'oneLiner: 未覆盖「里的决策沉淀成随」（40% > 12%）; users[0]: 未覆盖「读活文档的人」（20% > 12%）';
  assert.deepEqual(failureMessageFragments(marker), [
    'oneLiner: 未覆盖「里的决策沉淀成随」（40% > 12%）',
    'users[0]: 未覆盖「读活文档的人」（20% > 12%）',
  ]);
  // 没有标记 → 只取引号片段（不把整段报错糊成一条假明细）
  assert.deepEqual(failureMessageFragments('随手写的「某片段」'), ['某片段']);
  assert.deepEqual(failureMessageFragments(''), []);
  assert.deepEqual(failureMessageFragments(null), []);

  assert.equal(failureReasonText({ reasonKind: 'anti-fabrication', advice: '别用' }), HOME_FAILURE_REASON_TEXT['anti-fabrication']);
  assert.equal(failureReasonText({ reasonKind: 'timeout', advice: '调大超时' }), '调大超时');
  assert.ok(failureReasonText({ reasonKind: 'unknown' }).length > 0, '没有 advice 也要有一句可读的话');

  assert.equal(alternateWriter('mcode'), 'dsh');
  assert.equal(alternateWriter('dsh'), 'mcode');
  assert.equal(alternateWriter(null), 'dsh');

  // 本地时间：用本地分量构造再回读，断言与运行环境时区无关
  const local = new Date(2026, 11, 12, 16, 36, 5);
  assert.equal(fmtLocalDateTime(local.toISOString()), '2026-12-12 16:36');
});

test('首页失败横幅接线：端点常量在 shell.mjs，index.html 通过常量取数（不出现第二个端点字符串）', () => {
  assert.equal(HOME_FAILURE_ENDPOINT, 'api/home/failure');
  assert.match(SHELL_HTML, /HOME_FAILURE_ENDPOINT/);
  assert.equal(SHELL_HTML.includes("'api/home/failure'"), false, '端点路径只许在 shell.mjs 里写一份');
  // 详情横幅渲染在过期 / 回退横幅之前（「确定性回退版本」提示旁）
  assert.match(SHELL_HTML, /renderHomeFailureDetail\(HOME_MODEL\)/);
  // 重试按钮的写手参数从 DOM 属性取（不带它的入口仍然发原样的请求）
  assert.match(SHELL_HTML, /data-home-refresh-backend/);
  // 「用确定性版本」只露说明、不发请求：绑定里没有 fetch
  const wire = sliceShellFn('function wireHomeRefresh');
  assert.match(wire, /\[data-home-use-fallback\]/);
  assert.equal(/fetch\(|XMLHttpRequest/.test(wire.slice(0, wire.indexOf('[data-home-refresh]'))), false);
});

// ---------------------------------------------------------------------------
// 术语表（规格 §11）
// ---------------------------------------------------------------------------
test('buildGlossaryModel: 行 / 来源计数 / 筛选按钮 / 页面链接', () => {
  const model = buildGlossaryModel(GLOSSARY, MANIFEST);
  assert.equal(model.rows.length, 3);
  assert.deepEqual(model.counts, { all: 3, code: 1, config: 1, metaphor: 1, other: 0 });
  assert.equal(model.filters[0].id, 'all');
  assert.equal(model.filters[0].count, 3);
  const hook = model.rows.find(r => r.term === 'hook');
  assert.equal(hook.sourceLabel, '代码');
  assert.equal(hook.appearsIn[0].key, 'component/lib/hook.js');
  const config = model.rows.find(r => r.term === 'code_roots');
  assert.equal(config.appearsIn.length, 0);
  assert.match(renderGlossaryView(model), /data-filter="code"/);
  assert.match(renderGlossaryView(model), /class="tw"/);
});

test('glossary: 空术语表 → 可见空态（不是空表）', () => {
  const model = buildGlossaryModel({ terms: [] }, MANIFEST);
  assert.equal(model.empty, true);
  const html = renderGlossaryView(model);
  assert.match(html, /术语表还没生成/);
  assert.match(html, /还没有内容|跑 <code>lore glossary<\/code>/);
  assert.equal(html.includes('undefined'), false);
});

// ---------------------------------------------------------------------------
// 设置页（规格 §11）
// ---------------------------------------------------------------------------
test('config: 默认值 + 五个写手（后三个未启用）/ 三档 / 预算读数 / 花钱表', () => {
  const cfg = normalizeConfig(null);
  assert.equal(cfg.writer, 'mcode');
  assert.equal(cfg.mode, 'notify');
  assert.deepEqual(cfg.writers.map(w => w.enabled), [true, true, false, false, false]);
  const html = renderConfigView({ mode: 'auto', writer: 'dsh', model: null, effort: 'high', budget: { configured: true, budget: 500, dimension: 'calls' } });
  for (const name of ['mcode', 'dsh', 'claude', 'codex', 'opencode']) assert.match(html, new RegExp(name));
  assert.match(html, /未启用/);
  assert.match(html, /data-mode="auto" class="on"/);
  assert.match(html, /什么时候花 AI 的钱/);
  assert.match(html, /每版本上限 500/);
  assert.match(html, /\.lore\/\.state\/sync\.json/);
  for (const row of ['某个模块的代码改了', '地图变了（层、上下游、路线）', '术语表里某个词改了', '检查没过 / 你点名要改']) {
    assert.match(html, new RegExp(row));
  }
  assert.match(renderConfigRail(), /账号密码在哪/);
});

// 计划 §7.26-4：设置页「模型 / 思考强度」改下拉，选项来自 GET /api/writer/options；
// 末尾「自定义…」保证仍能手填；端点不可用（models 为空 / 没给）→ 回退文本框（与改动前一致）。
test('config: 有模型列表 → 模型/effort 是 <select>（含自定义…兜底）；端点不可用 → 回退文本框', () => {
  const writerOptions = {
    models: [{ value: 'p1/m1', label: 'M1' }, { value: 'p1/m2', label: 'M2' }],
    efforts: ['off', 'low', 'high'],
    source: 'mcode',
  };
  const html = renderConfigView({ writer: 'mcode', model: 'p1/m2', effort: 'high' }, { writerOptions });
  assert.match(html, /<select class="select" data-config="model">/);
  assert.match(html, /<option value="p1\/m1">M1<\/option>/);
  assert.match(html, /<option value="p1\/m2" selected>M2<\/option>/);
  assert.match(html, /<option value="__custom__">自定义…<\/option>/);
  assert.match(html, /data-config-custom="model"/);
  assert.match(html, /<select class="select" data-config="effort">/);
  assert.match(html, /<option value="high" selected>high<\/option>/);
  assert.match(html, /data-config-custom="effort"/);
  assert.match(html, /常用五档/);
  assert.doesNotMatch(html, /（默认：不指定）/, '两个字段都有值时不该出现空值项');

  // 已保存的值不在选项里 → 补一项（绝不静默丢掉已有配置）
  const kept = renderConfigView({ model: 'legacy/model' }, { writerOptions });
  assert.match(kept, /value="legacy\/model" selected>legacy\/model（当前已保存）</);
  // 没设值的字段：空值项被选中（否则浏览器默认选第一项，保存一次就把「不指定」改成第一个模型）
  assert.match(kept, /<option value="" selected>（默认：不指定）<\/option>/);

  // 端点不可用（没给 / models 为空）→ 两个字段回到文本框
  for (const options of [undefined, { models: [] }]) {
    const text = renderConfigView({ model: 'p1/m1', effort: 'high' }, { writerOptions: options });
    assert.match(text, /<input class="input" data-config="model" value="p1\/m1"/);
    assert.match(text, /<input class="input" data-config="effort" value="high"/);
    assert.doesNotMatch(text, /data-config-custom/);
  }
});

// 计划 §7.37-1：设置页选中态必须认「未保存的选择」。浏览器实测：选 dsh 点「测试连接」→ 打回 mcode，
// 根因是 renderConfigView 只按 CONFIG（磁盘值）画选中态。pick 参与后，重渲染不会再把用户的选择抹掉。
test('config: 未保存的选择（writerPick / modePick）参与选中态；不传时行为逐字不变', () => {
  const saved = { writer: 'mcode', mode: 'notify' };
  const plain = renderConfigView(saved);
  assert.match(plain, /data-writer="mcode" class="on"/);
  assert.match(plain, /data-mode="notify" class="on"/);
  // 传了 pick：选中态跟随 pick（不是磁盘值）
  const picked = renderConfigView(saved, { writerPick: 'dsh', modePick: 'auto' });
  assert.match(picked, /data-writer="dsh" class="on"/);
  assert.doesNotMatch(picked, /data-writer="mcode" class="on"/);
  assert.match(picked, /data-mode="auto" class="on"/);
  assert.doesNotMatch(picked, /data-mode="notify" class="on"/);
  // 非法 / 未启用的 pick 不生效：绝不因为内存里的坏值把写手换成没启用的（claude），档位也不认未知值。
  const ignored = renderConfigView(saved, { writerPick: 'claude', modePick: 'hyper' });
  assert.match(ignored, /data-writer="mcode" class="on"/);
  assert.match(ignored, /data-mode="notify" class="on"/);
  assert.doesNotMatch(ignored, /data-writer="claude" class="on"/);
  // 不传 pick 与传 null 逐字一致（旧行为不变）。
  assert.equal(plain, renderConfigView(saved, { writerPick: null, modePick: null }));
});

// 计划 §7.37-4：设置页模型候选的**来源③**是宿主 llm 清单（server.js 合并时打 host:true）。
// writer=dsh 时优先展示并标注「宿主」；别的写手看不到宿主项（mcode 的下拉不该混进宿主 provider）。
test('config: writer=dsh 时宿主模型优先展示并标「宿主」；其它写手退回现有两源', () => {
  const writerOptions = {
    models: [
      { value: 'minimax/MiniMax-M4', label: 'MiniMax-M4' },
      { value: 'deepseek-official/deepseek-flash', label: 'DeepSeek Flash', host: true },
    ],
  };
  const dsh = renderConfigView({ writer: 'dsh' }, { writerOptions });
  assert.match(dsh, /<option value="deepseek-official\/deepseek-flash">DeepSeek Flash（宿主）<\/option>/);
  // 宿主项排在前面（「优先展示」）。
  assert.ok(dsh.indexOf('deepseek-official/deepseek-flash') < dsh.indexOf('minimax/MiniMax-M4'));
  assert.match(dsh, /标「宿主」的项来自宿主 llm 服务/);
  // mcode 写手：宿主项不混进来。
  const mcode = renderConfigView({ writer: 'mcode' }, { writerOptions });
  assert.doesNotMatch(mcode, /DeepSeek Flash/);
  assert.match(mcode, /MiniMax-M4/);
  // 来源③没有数据（或写手不是 dsh）→ 退回现有两源：不标注、不加提示文案。
  const twoSources = { models: [{ value: 'minimax/MiniMax-M4', label: 'MiniMax-M4' }] };
  const before = renderConfigView({ writer: 'dsh' }, { writerOptions: twoSources });
  assert.match(before, /<option value="minimax\/MiniMax-M4">MiniMax-M4<\/option>/);
  assert.doesNotMatch(before, /（宿主）/);
  assert.doesNotMatch(before, /宿主 llm 服务/);
});

// 计划 §7.40-1（真机缺陷①）：写手下拉要随**未保存的选择**变——点 dsh 后模型候选立刻按 dsh 重算
// （宿主项出现），点回 mcode 宿主项消失。这条锁的是 renderConfigView 的 pick→候选链路；
// 「只点按钮就重渲染」由下一条 index.html 用例锁（那里跑的是真实的写手按钮 onclick）。
test('config: writerPick 改变 → 模型候选随之改变（宿主项只在该写手下出现，§7.40-1）', () => {
  const writerOptions = {
    models: [
      { value: 'minimax/MiniMax-M4', label: 'MiniMax-M4' },
      { value: 'deepseek-official/deepseek-flash', label: 'DeepSeek Flash', host: true },
    ],
  };
  // 磁盘值是 dsh，但用户点了 mcode：候选按 pick 算 → 宿主项不出现。
  const pickedMcode = renderConfigView({ writer: 'dsh' }, { writerOptions, writerPick: 'mcode' });
  assert.doesNotMatch(pickedMcode, /deepseek-official\/deepseek-flash/);
  assert.match(pickedMcode, /<option value="minimax\/MiniMax-M4">MiniMax-M4<\/option>/);
  // 磁盘值是 mcode，但用户点了 dsh：候选立刻按 dsh 算 → 宿主项出现并标「宿主」（不必先点「测试连接」）。
  const pickedDsh = renderConfigView({ writer: 'mcode' }, { writerOptions, writerPick: 'dsh' });
  assert.match(pickedDsh, /<option value="deepseek-official\/deepseek-flash">DeepSeek Flash（宿主）<\/option>/);
  assert.ok(pickedDsh.indexOf('deepseek-official/deepseek-flash') < pickedDsh.indexOf('minimax/MiniMax-M4'),
    '宿主项排在前面（与 renderConfigView 的「优先展示」一致）');
});

// 计划 §7.37-2：保存成功的提示被 renderConfig() 的 innerHTML 重写吞掉（实测「保存后立刻消失」）。
// 这里跑 index.html 真实的 configMessage + renderConfig：提示存在模块级 CONFIG_MSG，重渲染后写回。
test('index.html: 设置提示在重渲染后仍在（CONFIG_MSG 写回）；重渲染把未保存的 PICK 交给视图', () => {
  const msgEl = { textContent: '', style: { color: '' } };
  const nodes = {
    prose: { innerHTML: '' }, rail: { innerHTML: '' }, left: { innerHTML: '' }, band: { innerHTML: '' },
  };
  const viewCalls = [];
  const make = new Function(
    'CONFIG', 'CONFIG_ERROR', 'PROBE_RESULT', 'WRITER_OPTIONS', 'WRITER_PICK', 'MODE_PICK',
    'renderConfigView', 'renderConfigRail', 'wireConfig', 'errorHtml', 'loadingHtml', 'renderRouteBand',
    'MAP', 'MANIFEST', 'document', 'window', 'nodes', 'msgEl',
    [
      'let CURRENT_KEY = "home";',
      'let ROUTE_SEQ = 0;',
      'let CONFIG_MSG = null;',
      'const $ = (sel) => {',
      '  if (sel === "#prose") return nodes.prose;',
      '  if (sel === "#rail") return nodes.rail;',
      '  if (sel === "#left-rail") return nodes.left;',
      '  if (sel === "#route-band .wrap") return nodes.band;',
      '  if (sel === "[data-config-msg]") return msgEl;',
      '  return null;',
      '};',
      sliceShellFn('function configMessage'),
      sliceShellFn('function renderConfig'),
      'return { configMessage, renderConfig };',
    ].join('\n'),
  );
  const h = make(
    { writer: 'dsh', mode: 'auto' }, null, null, null, 'mcode', 'manual',
    (config, options) => { viewCalls.push({ config, options }); return '<p>form</p>'; },
    () => '<p>rail</p>', () => {}, (title) => '<p>' + title + '</p>', () => '<p>loading</p>',
    () => '', null, { axes: [] }, { body: { dataset: {} } }, { scrollTo() {} }, nodes, msgEl,
  );
  h.configMessage('已保存（写入 .lore/.state/sync.json）。', false);
  assert.match(msgEl.textContent, /已保存/);
  assert.equal(msgEl.style.color, 'var(--muted)');
  // 重渲染（模拟 innerHTML 整块换掉 → 旧提示元素消失）后提示必须还在。
  msgEl.textContent = '';
  h.renderConfig();
  assert.match(msgEl.textContent, /已保存/);
  assert.equal(msgEl.style.color, 'var(--muted)');
  // 未保存的选择随重渲染交给视图（选中态 = pick || 磁盘值；renderConfig 不得先抹掉 PICK）。
  assert.equal(viewCalls.length, 1);
  assert.equal(viewCalls[0].options.writerPick, 'mcode');
  assert.equal(viewCalls[0].options.modePick, 'manual');
  // 错误态的颜色也保留（不是只留文字）。
  h.configMessage('保存失败：写手未启用', true);
  msgEl.textContent = '';
  h.renderConfig();
  assert.match(msgEl.textContent, /保存失败/);
  assert.equal(msgEl.style.color, 'var(--bad)');
});

// 计划 §7.35-C：选 dsh 写手时「测试失败：写手不可用」是 owner 的原话痛点——
// 设置页必须在写手选项旁说清哪个写手、为什么（bin-missing / timeout / 其它原文）。
test('config: 探测失败 → 写手选项旁显示原因分档（dsh bin-missing 文案含 dsh 与 PATH）', () => {
  const probeResult = {
    ok: false, available: [], elapsedMs: 42,
    reasons: {
      dsh: { kind: 'bin-missing', message: '本机 PATH 里找不到 dsh 命令（dsh CLI 不在 PATH；装 dsh CLI 或改选 mcode）' },
      mcode: { kind: 'timeout', message: 'mcode 命令 20000ms 内没有响应（探测超时）' },
    },
  };
  const html = renderConfigView({ writer: 'dsh' }, { probeResult });
  assert.match(html, /data-writer-reason="dsh"/);
  assert.match(html, /本机 PATH 里找不到 dsh 命令/);
  assert.match(html, /data-writer-reason="mcode"/);
  assert.match(html, /20000ms 内没有响应/);
  assert.doesNotMatch(html, /测试失败：写手不可用/, '旧文案只说一句「写手不可用」，正是这次要修的');
  assert.match(html, /测试失败：dsh：本机 PATH 里找不到 dsh 命令/);
  // 原因按写手名稳定排序：dsh 在前（与选项顺序一致，便于对着读）。
  assert.ok(html.indexOf('data-writer-reason="dsh"') < html.indexOf('data-writer-reason="mcode"'));
  // 计划 §7.36（t-76）：dsh 经插件桥写页、模型字段不再灰掉——旧解释必须已经改掉。
  assert.doesNotMatch(html, /选 dsh 时这一项会灰掉/);
  assert.match(html, /经 DSH 插件桥写页/);
  assert.match(html, /provider\/model/);

  // 探测成功 → 不出现原因行（不给可用写手编理由）。
  assert.doesNotMatch(renderConfigView({ writer: 'mcode' }, { probeResult: { ok: true, available: ['mcode'], reasons: {} } }), /data-writer-reason=/);
  // 没有 reasons（老端点 / 探测没给原因）→ 如实说没给原因，绝不冒充「写手不可用」。
  assert.match(probeFailureText({ ok: false, available: [] }), /没有给出原因/);
  assert.match(probeFailureText({ ok: false, available: [], error: 'HTTP 500' }), /HTTP 500/);
  assert.equal(probeFailureText(null), '写手不可用');
  assert.deepEqual(probeReasonEntries(null), []);
});

// 计划 §7.36（t-76）：dsh 经 DSH 插件桥可用时，设置页必须把「怎么可用」说出来，
// 并且模型字段对 dsh 不再禁用（桥接受 provider/model）。
test('config: 桥可用 → 文案含「可用（经 DSH 插件桥）」；无 via 时退回普通「可用」', () => {
  const bridged = { ok: true, available: ['dsh'], reasons: {}, via: { dsh: WRITER_VIA_PLUGIN_BRIDGE }, elapsedMs: 42 };
  assert.equal(writerAvailabilityLabel('dsh', bridged), '可用（经 DSH 插件桥）');
  assert.equal(writerAvailabilityLabel('mcode', bridged), '可用', '没走桥的写手不许冒充插件桥');
  assert.equal(writerAvailabilityText(bridged), 'dsh：可用（经 DSH 插件桥）');

  const html = renderConfigView({ writer: 'dsh' }, { probeResult: bridged });
  assert.match(html, /测试通过：dsh：可用（经 DSH 插件桥）/);
  assert.match(html, /42 ms/);

  // 多个可用写手时逐个点名（桥那段只在 dsh 上）
  assert.equal(
    writerAvailabilityText({ ok: true, available: ['mcode', 'dsh'], via: { dsh: 'plugin-bridge' } }),
    'mcode：可用 / dsh：可用（经 DSH 插件桥）',
  );
  // 没有可用写手 → 旧文案不变
  assert.equal(writerAvailabilityText({ ok: true, available: [] }), '无可用写手');
  assert.equal(writerAvailabilityText(null), '无可用写手');
  // 探测失败的分支不受影响（仍是逐写手原因）
  assert.match(renderConfigView({ writer: 'dsh' }, { probeResult: { ok: false, available: [], reasons: { dsh: { kind: 'bin-missing', message: '本机 PATH 里找不到 dsh 命令' } } } }),
    /测试失败：dsh：本机 PATH 里找不到 dsh 命令/);
});

test('index.html: dsh 写手的模型字段不再禁用（桥接受 provider/model，计划 §7.36）', () => {
  // 抽真实的 syncModelState 跑：以前它把 dsh 的模型字段 disabled=true（dsh CLI 不接受模型覆盖）。
  const source = sliceShellFn('const syncModelState = function');
  assert.doesNotMatch(source, /disabled = writer === 'dsh'/, '不许再按写手关掉模型字段');
  assert.match(source, /disabled = false/);
  // 桥的说法也要在提示里（用户才知道 dsh 现在接受 provider/model）。
  const html = readFileSync(new URL('../site/index.html', import.meta.url), 'utf8');
  assert.match(html, /经 DSH 插件桥写页/);
  assert.match(html, /via: body\.via \|\| \{\}/, '探测结果必须带上 via，否则设置页无从判断「经插件桥」');
});

// 计划 §7.40-1（真机缺陷①，实测读数）：**只点写手按钮**时模型下拉不刷新——点 dsh 后仍是 mcode 的 10 项，
// 必须先点「测试连接」才变 47 项。根因：onclick 只 classList.toggle + syncModelState()，而模型候选是在
// renderConfig() → renderConfigView(selectedWriter) 里按写手**现算**的。这条跑 index.html 真实的
// wireConfig：点写手必须触发一次重渲染，且重渲染时 WRITER_PICK 已经设好（否则候选仍按旧写手算）。
test('index.html: 只点写手按钮就重渲染（模型下拉按新写手重算，§7.40-1 缺陷①）', () => {
  const buttons = [
    { dataset: { writer: 'mcode' }, disabled: false, classList: { toggle() {} } },
    { dataset: { writer: 'dsh' }, disabled: false, classList: { toggle() {} } },
  ];
  const renders = [];
  const make = new Function(
    'buttons', 'renders',
    [
      'let WRITER_PICK = null;',
      'const $ = () => null;',
      'const $$ = (sel) => (String(sel).indexOf("[data-writer]") !== -1 ? buttons : []);',
      'const configFieldElements = () => [];',
      'const selectedWriter = () => WRITER_PICK || "mcode";',
      'const syncCustomVisibility = () => {};',
      'const saveConfig = () => {};',
      'const probeBackend = () => {};',
      'const renderConfig = () => { renders.push(WRITER_PICK); };',
      sliceShellFn('function wireConfig'),
      'return { wireConfig, getPick: () => WRITER_PICK };',
    ].join('\n'),
  );
  const h = make(buttons, renders);
  h.wireConfig();
  assert.equal(renders.length, 0, '只是绑定，不该在装配时就重渲染');
  // 只点 dsh（不点「测试连接」）→ 必须重渲染；重渲染拿到的 PICK 已是 dsh（模型候选因此按 dsh 算）。
  buttons[1].onclick();
  assert.deepEqual(renders, ['dsh'], '写手按钮必须触发重渲染，且是在设好 PICK 之后');
  assert.equal(h.getPick(), 'dsh');
  // 点回 mcode 同样重渲染（宿主项随之消失）。
  buttons[0].onclick();
  assert.deepEqual(renders, ['dsh', 'mcode']);
  // 静态兜底：onclick 里不许只剩 classList.toggle（旧实现正是这么写的）。
  const source = sliceShellFn('function wireConfig');
  assert.match(source, /WRITER_PICK = b\.dataset\.writer;[\s\S]*?renderConfig\(\);/,
    '设完 PICK 必须重渲染，否则模型下拉按旧写手算');
});

test('validateConfigPatch: 合法 patch 归一化；未知字段 / 未启用写手 / 超长 / 非法档位都报错', () => {
  const ok = validateConfigPatch({ writer: 'dsh', model: '  ', effort: 'high', rules: null, mode: 'auto' });
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.value, { writer: 'dsh', model: null, effort: 'high', rules: null, mode: 'auto' });

  assert.equal(validateConfigPatch({ nope: 1 }).ok, false);
  assert.match(validateConfigPatch({ writer: 'claude' }).errors[0], /未启用/);
  assert.equal(validateConfigPatch({ mode: 'hyper' }).ok, false);
  assert.equal(validateConfigPatch({ model: 'x'.repeat(201) }).ok, false);
  assert.equal(validateConfigPatch({ rules: 'x'.repeat(4001) }).ok, false);
});

// ---------------------------------------------------------------------------
// 搜索（复用 manifest；portal 跨仓索引）
// ---------------------------------------------------------------------------
test('searchManifestPages / searchGlossaryTerms / renderSearchResults / buildCrossRepoIndex', () => {
  const pages = searchManifestPages(MANIFEST, 'hook');
  assert.equal(pages.length, 1);
  assert.equal(pages[0].key, 'component/lib/hook.js');
  assert.deepEqual(searchManifestPages(MANIFEST, ''), []);
  assert.deepEqual(searchManifestPages(MANIFEST, 'zzz'), []);

  const terms = searchGlossaryTerms(GLOSSARY, '账本');
  assert.equal(terms.length, 0);                      // 只搜词与人话，不搜页面正文
  assert.equal(searchGlossaryTerms(GLOSSARY, '原子').length, 1);

  const html = renderSearchResults({ pages, terms: [{ term: 'hook', plain: 'x' }], term: 'hook' });
  assert.match(html, /data-go="component\/lib\/hook\.js"/);
  assert.match(html, /data-term-jump="hook"/);
  assert.match(renderSearchResults({ term: 'zzz', pages: [], terms: [] }), /没有命中/);
  assert.equal(renderSearchResults({ term: '' }), '');

  const index = buildCrossRepoIndex([
    { repo: 'alpha', manifest: { axes: [{ id: 'component', pages: [{ id: 'lib', title: 'Lib', summary: 'core' }] }] } },
    { repo: 'beta', manifest: { axes: [] } },
  ]);
  assert.deepEqual(index, [{ repo: 'alpha', key: 'component/lib', title: 'Lib', search: 'lib core lib' }]);
});

// ---------------------------------------------------------------------------
// 计划 §7.39（台账 t-79）：页面内「问一句」——本地命中（零 AI）→ 显式让写手回答（1 次调用）
// 这里测渲染与文案（纯函数）+ 壳静态契约：命中可点跳页、空命中给人下一步、
// 写手答案附来源页与「AI 可能不准」，失败文案可操作（不回显乱码、不说黑话）。
// ---------------------------------------------------------------------------
test('ask: 命中列表每条可点跳页（data-ask-go = 页面键）；空命中提示「换个词试试」；标题/切片都转义', () => {
  const hits = [
    { page: 'component/lib/auto.js', title: '<script>alert(1)</script>', section: '07 决策史', snippet: '<b>切片</b>', path: 'component/lib__auto.js.md' },
    { page: '', title: '无键页', section: null, snippet: '', path: 'theme/x.md' },
  ];
  const html = renderAskHits({ hits, term: '自动档' });
  assert.equal(askHitKey(hits[0]), 'component/lib/auto.js');
  assert.equal(askHitKey({}), '');
  assert.match(html, /class="ask-hits"/);
  assert.match(html, /data-ask-go="component\/lib\/auto\.js"/);
  assert.equal(html.includes('<script>'), false, '标题必须转义（模型/仓库内容不可信）');
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.match(html, /07 决策史/);
  assert.match(html, /&lt;b&gt;切片&lt;\/b&gt;/);
  // 没有页面键的那条：按钮禁用（只能看原文），不假装能跳页
  assert.match(html, /data-ask-go=""[^>]*disabled/);

  const empty = renderAskHits({ hits: [], term: '没这词' });
  assert.match(empty, /换个词试试/);
  assert.match(empty, /没这词/);
  assert.match(renderAskHits(), /换个词试试/);
  assert.match(ASK_EMPTY_HINT, /换个词试试/);
  assert.equal(renderAskHits({ hits: [] }).includes('ask-hits'), false);
});

test('ask: 写手回答区 = 答案 + 来源页链接 + 「AI 可能不准」；失败文案可操作', () => {
  const hits = [{ page: 'component/lib/auto.js', title: '自动档', path: 'component/lib__auto.js.md' }];
  const ok = renderAskAnswer({ ok: true, answer: 'auto 档在静默期结束时触发。', hits, usedHits: 1, wikiHref: 'wiki/' });
  assert.match(ok, /class="ask-answer-text"/);
  assert.match(ok, /auto 档在静默期结束时触发/);
  assert.match(ok, /href="wiki\/component\/lib__auto\.js\.md"/);
  assert.match(ok, /data-ask-go="component\/lib\/auto\.js"/);
  assert.ok(ok.includes(ASK_AI_DISCLAIMER), '答案下方必须有「AI 可能不准，请以命中页面为准」');
  // 答案里的 HTML 也转义（模型输出不可信）
  assert.equal(renderAskAnswer({ ok: true, answer: '<img src=x onerror=1>', hits }).includes('<img'), false);
  // 空答案也如实说，不冒充「没有内容」
  assert.match(renderAskAnswer({ ok: true, answer: '', hits, usedHits: 1 }), /写手返回了空答案/);
  // 只列真正喂给写手的来源（usedHits）
  const two = renderAskAnswer({
    ok: true, answer: 'a', usedHits: 1,
    hits: [{ page: 'p/1', title: '第一页', path: 'a.md' }, { page: 'p/2', title: '第二页', path: 'b.md' }],
  });
  assert.match(two, /第一页/);
  assert.equal(two.includes('第二页'), false);

  // 失败：可操作文案（换词 / 再点一次 / 去设置页），且不出现乱码或 exception 原文黑话
  const timeout = renderAskAnswer({ ok: false, reason: 'timeout', message: '插件桥 120 秒内没有响应', hits, wikiHref: 'wiki/' });
  assert.match(timeout, /写手没能回答/);
  assert.match(timeout, /再点一次按钮/);
  assert.match(timeout, /本地命中照样能看/);
  assert.match(timeout, /插件桥 120 秒内没有响应/);
  assert.match(renderAskAnswer({ ok: false, reason: 'no-model' }), /去设置页选一个模型/);
  assert.match(renderAskAnswer({ ok: false, reason: 'network' }), /静态 serve/);
  assert.match(renderAskAnswer({ ok: false, reason: 'unreachable' }), /插件桥不可达/);

  // 失败文案本身：没有桥 = 服务端 400 的原话（可操作，不是黑话）
  assert.equal(askAiFailureText({ reason: 'no-bridge', message: '需要写手（插件桥或 CLI）：本机未配置，只能看本地命中' }),
    '需要写手（插件桥或 CLI）：本机未配置，只能看本地命中');
  assert.match(askAiFailureText({ reason: 'no-bridge' }), /DSH 面板/);
  assert.match(askAiFailureText({ reason: 'weird-reason', message: 'HTTP 500' }), /HTTP 500/);
  assert.match(askAiFailureText({}), /再点一次按钮/);
});

test('index.html: 顶栏有「问一句」入口；写手按钮明写会调用写手 1 次；答案区有免责行', () => {
  assert.match(SHELL_HTML, /id="ask-open"/);
  assert.match(SHELL_HTML, /id="ask-panel"/);
  assert.match(SHELL_HTML, /id="ask-q"/);
  assert.match(SHELL_HTML, /id="ask-ai"/);
  assert.match(SHELL_HTML, /id="ask-hits"/);
  assert.match(SHELL_HTML, /id="ask-answer"/);
  // 点之前就知道代价：按钮文案 + 旁边那行都写明「会调用写手 1 次」
  assert.match(SHELL_HTML, /会调用写手 1 次/);
  assert.match(SHELL_HTML, /AI 可能不准，请以命中页面为准/);
  assert.ok(ASK_AI_BUTTON_LABEL.includes('会调用写手 1 次'));
  assert.equal(ASK_AI_DISCLAIMER, 'AI 可能不准，请以命中页面为准');
  // 渲染与端点都走 shell.mjs 的同一份真源（不内联第二份路径 / 第二份文案）
  assert.match(SHELL_HTML, /renderAskHits\(/);
  assert.match(SHELL_HTML, /renderAskAnswer\(/);
  assert.match(SHELL_HTML, /wireAsk\(\)/);
  assert.match(SHELL_HTML, /ASK_ENDPOINT/);
  assert.match(SHELL_HTML, /ASK_AI_ENDPOINT/);
  assert.equal(SHELL_HTML.includes("'/api/ask'"), false, '端点路径只许在 shell.mjs 里写一份');
  assert.equal(ASK_ENDPOINT, 'api/ask');
  assert.equal(ASK_AI_ENDPOINT, 'api/ask/ai');
});

test('baseFromPathname: per-repo "/" 与 portal "/<repo>/" 都能推出 fetch 前缀', () => {
  assert.equal(baseFromPathname('/site/'), '/');
  assert.equal(baseFromPathname('/alpha/site/'), '/alpha/');
  assert.equal(baseFromPathname('/x/y/site/index.html'), '/x/y/');
});

// ---------------------------------------------------------------------------
// 壳静态契约（零依赖 / 无 CDN / 无外部字体 / 五 tab / 三态）
// ---------------------------------------------------------------------------
test('index.html: 零外部依赖 —— 不加载 CDN、不用 @import、字体只用本机字体栈', () => {
  assert.equal(/https?:\/\//.test(SHELL_HTML.replace(/http:\/\/127\.0\.0\.1:[^"']*/g, '')), false, '壳里不许出现外部 URL');
  assert.equal(/@import/.test(SHELL_HTML), false);
  assert.equal(/<link[^>]+href="https?:/i.test(SHELL_HTML), false);
  assert.equal(/cdn|unpkg|jsdelivr/i.test(SHELL_HTML), false);
  assert.match(SHELL_HTML, /--font-sans:'Inter','Noto Sans SC'/);   // 本机字体栈，不是 webfont
  // 壳模块仍只从同目录的相对路径导入（零外部依赖）；版本占位符由服务端盖戳（台账 t-78）。
  assert.match(SHELL_HTML, /await import\(SHELL_MODULE_URL\)/);
  assert.match(SHELL_HTML, /const SHELL_MODULE_URL = shellModuleUrl\('__SHELL_ASSET_VERSION__'\)/);
});

// 计划 §7.37 复验残留（台账 t-78）：Chrome 缓存 ES module → 改了壳浏览器仍跑旧 JS。
// 壳的模块 URL 由占位符决定：服务端换成 shell.mjs 的 8 位短指纹；未替换时退化**无参数**
// （file:// 直开 / 旧服务 / 迁移副本下照样能导入，绝不把非法 query 拼进 URL）。
test('index.html: 壳模块 URL 带版本指纹；占位符未替换时退化无参数且仍可导入', async () => {
  const factory = new Function(sliceShellFn('function shellModuleUrl') + '\nreturn shellModuleUrl;');
  const url = factory();
  // 服务端盖戳后的形态（8 位小写 hex 指纹）→ 带 ?v=
  assert.equal(url('a1b2c3d4'), './shell.mjs?v=a1b2c3d4');
  // 未替换的占位符 / 服务端算不出指纹时的 '0' / 空值 → 一律不带参数
  assert.equal(url('__SHELL_ASSET_VERSION__'), './shell.mjs');
  assert.equal(url('0'), './shell.mjs');
  assert.equal(url(''), './shell.mjs');
  assert.equal(url(null), './shell.mjs');
  // 形态不对的不拼版本（大写 / 长度不对 / 非 hex）
  assert.equal(url('A1B2C3D4'), './shell.mjs');
  assert.equal(url('a1b2c3'), './shell.mjs');
  assert.equal(url('zzzzzzzz'), './shell.mjs');
  // 退化后的 URL 真的能导入：与 index.html 同目录，就是本文件顶部 import 的那个 shell.mjs。
  const resolved = new URL(url('__SHELL_ASSET_VERSION__'), new URL('../site/index.html', import.meta.url));
  await assert.doesNotReject(() => import(resolved.href));
});

test('index.html: 五 tab（从零开始/地图/术语表/决策史/设置）+ 搜索 + 同步胶囊 + 外观切换', () => {
  for (const tab of ['home', 'map', 'glossary', 'decisions', 'config']) {
    assert.match(SHELL_HTML, new RegExp('data-tab="' + tab + '"'));
  }
  assert.match(SHELL_HTML, /id="q"/);
  assert.match(SHELL_HTML, /id="search-results"/);
  assert.match(SHELL_HTML, /id="sync-pill"/);
  assert.match(SHELL_HTML, /data-set-theme="dark"/);
  assert.match(SHELL_HTML, /data-set-accent="blue"/);
  assert.match(SHELL_HTML, /data-set-accent="gold"/);
  assert.match(SHELL_HTML, /data-set-accent="teal"/);   // 设置面板第三个可选项（青绿）
  assert.match(SHELL_HTML, /id="term-pop"/);
});

test('同步胶囊：index.html 复用 shell.mjs 的 syncPillText / syncPillClass，不再内联映射', () => {
  // 映射只有一份真源（shell.mjs 的纯函数）；index.html 只做 DOM 赋值。
  assert.match(SHELL_HTML, /syncPillText\(SYNC_STATUS\)/);
  assert.match(SHELL_HTML, /syncPillClass\(SYNC_STATUS\)/);
  assert.equal(SHELL_HTML.includes("const modes = { manual:"), false, 'index.html 不许再留一份 mode→文案');
  assert.equal(SHELL_HTML.includes('modes[SYNC_STATUS.mode]'), false, 'index.html 不许再留一份状态→class');

  // 纯函数口径（旧内联副本在「预算超限」上已经漂移：只换颜色、不写文案）
  assert.equal(syncPillText(null), '同步状态未知');
  assert.equal(syncPillClass(null), 'unknown');
  assert.equal(syncPillText({ mode: 'manual' }), '手动');
  assert.equal(syncPillClass({ mode: 'manual' }), 'off');
  assert.equal(syncPillText({ mode: 'notify' }), '自动同步');
  assert.equal(syncPillClass({ mode: 'notify' }), 'ok');
  assert.equal(syncPillText({ mode: 'auto', runner_running: true }), '全自动 · 正在重写…');
  assert.equal(syncPillClass({ mode: 'auto', runner_running: true }), 'busy');
  assert.equal(syncPillText({ mode: 'notify', budget: { exceeded: true } }), '自动同步 · 预算超限');
  assert.equal(syncPillClass({ mode: 'notify', budget: { exceeded: true } }), 'warn');
});

test('index.html: 首页刷新轮询上限对齐 25 分钟生成 TTL（不再 90 秒提前 reload）', () => {
  // 一次生成最坏 20+ 分钟；旧上限 60×1.5s=90s，会在生成中途 reload，读者看到旧内容、再点撞 busy。
  assert.match(SHELL_HTML, /HOME_REFRESH_POLL_TRIES/);
  assert.match(SHELL_HTML, /25 \* 60 \* 1000/);
  assert.doesNotMatch(SHELL_HTML, /waitForHomeRefresh\(startedAt, 60\)/, '不许再传 60 次（90 秒）的旧上限');
  assert.match(SHELL_HTML, /homeRefresh|HOME_REFRESH_TTL_MS|25 分钟/, '注释里写明与服务端 TTL 对齐');
});

// t-71 打磨批（5）：/api/map 404（还没跑 lore map）与 manifest 同口径走**空态**，
// 只有非 404 / 坏 JSON / 网络失败才用红条。404 以前被当成硬错误，首页顶一条红字。
test('/api/map 404 → 空态（与 manifest 同口径）；500 / 坏 JSON / 网络失败才是红条', () => {
  const factory = new Function(
    'emptyHtml', 'errorHtml',
    sliceShellFn('function classifyMapFailure') + '\n'
    + sliceShellFn('function mapNoticeHtml') + '\n'
    + 'return { classifyMapFailure, mapNoticeHtml };',
  );
  const empty = (title, hint) => '<div class="empty-state"><b>' + title + '</b><span>' + hint + '</span></div>';
  const error = (title, err, hint) => '<div class="error-state"><b>' + title + '</b><span>'
    + (err && err.message ? err.message : String(err || '未知错误')) + '</span><span>' + hint + '</span></div>';
  const { classifyMapFailure, mapNoticeHtml } = factory(empty, error);

  // 404 = 还没跑 lore map → 空态；不出现红条，并提示先跑 lore map。
  const notFound = Object.assign(new Error('HTTP 404'), { status: 404 });
  assert.deepEqual(classifyMapFailure(notFound), { missing: true, error: null });
  const emptyState = mapNoticeHtml(classifyMapFailure(notFound));
  assert.match(emptyState, /class="empty-state"/);
  assert.doesNotMatch(emptyState, /error-state/);
  assert.match(emptyState, /lore map/);

  // 非 404 一律红条（500 / 坏 JSON 是 status 200 的解析错 / 网络失败），错误原文保留。
  for (const e of [
    Object.assign(new Error('HTTP 500'), { status: 500 }),
    Object.assign(new Error('响应不是 JSON（HTTP 200）'), { status: 200 }),
    new Error('Failed to fetch'),
  ]) {
    const state = classifyMapFailure(e);
    assert.equal(state.missing, false);
    const html = mapNoticeHtml(state);
    assert.match(html, /class="error-state"/);
    assert.equal(html.includes(e.message), true, '错误原文必须可见：' + e.message);
  }

  // 结构：boot 用同一个分类器落状态，首页只经 mapNoticeHtml 渲染（404 不再走红条分支）。
  assert.match(SHELL_HTML, /MAP_MISSING = state\.missing;/);
  assert.match(SHELL_HTML, /if \(MAP_MISSING \|\| MAP_ERROR\) html \+= mapNoticeHtml\(/);
});

// t-71 打磨批（4）：GATES_ERROR 以前是死状态（赋值但无人渲染）。读不到闸门时右栏给一条
// 柔和提示（不挡正文），但不能冒充「检查全过」。
test('闸门读数取不到不静默：页面右栏一条柔和提示（GATES_ERROR 不再是死状态）', () => {
  const factory = new Function('escapeHtml',
    sliceShellFn('function gatesErrorNote') + '\nreturn gatesErrorNote;');
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const note = factory(esc);
  assert.equal(note(null), '');
  assert.equal(note(''), '');
  const html = note('HTTP 500');
  assert.match(html, /data-gates-error/);
  assert.match(html, /闸门读数取不到：HTTP 500；不影响正文/);
  assert.doesNotMatch(html, /error-state/);
  assert.doesNotMatch(html, /全过|全部通过/);
  // 右栏真的消费它（否则又回到「赋值但无人渲染」的死状态）。
  assert.match(SHELL_HTML, /rail\.innerHTML = gatesErrorNote\(GATES_ERROR\) \+ renderPageRail\(/);
});

// t-71 打磨批（6）：刷新失败每次都 append 一个 warn span，连点会堆一排。
// 现在复用同一节点（data-refresh-error）：先找旧的、没有才创建。
test('刷新失败提示复用同一节点：连点两次不堆叠（data-refresh-error）', () => {
  const factory = new Function('document',
    sliceShellFn('function setRefreshError') + '\nreturn setRefreshError;');
  let created = 0;
  const children = [];
  const host = {
    querySelector(sel) {
      assert.equal(sel, '[data-refresh-error]');
      return children.find(n => Object.prototype.hasOwnProperty.call(n.attrs, 'data-refresh-error')) || null;
    },
    appendChild(node) { children.push(node); },
  };
  const doc = {
    createElement() {
      created++;
      return { className: '', textContent: '', attrs: {}, setAttribute(k, v) { this.attrs[k] = v; } };
    },
  };
  const set = factory(doc);
  const first = set(host, '刷新失败：第一次');
  const second = set(host, '刷新失败：第二次');
  assert.equal(created, 1, '只创建一个提示节点');
  assert.equal(children.length, 1, '连点两次不得堆叠');
  assert.equal(first, second);
  assert.equal(children[0].className, 'warn-text');
  assert.equal(children[0].textContent, '刷新失败：第二次');
  assert.equal(set(null, '刷新失败：无宿主'), null);
});

test('index.html: 加载态 / 错误态 / 空态都有可见文案（不是空白骨架）', () => {
  assert.match(SHELL_HTML, /class="loading-state"/);
  assert.match(SHELL_HTML, /class="error-state"/);
  assert.match(SHELL_HTML, /class="empty-state"/);
  assert.match(SHELL_HTML, /正在载入/);
  assert.match(SHELL_HTML, /页面目录加载失败/);
  assert.match(SHELL_HTML, /地图取不到/);
  assert.match(SHELL_HTML, /正文没能取到/);
  assert.match(SHELL_HTML, /还没有页面/);
});

test('shell.mjs: 不 import 任何 Node 内置模块（浏览器可直接跑），也不含外部 URL', () => {
  assert.equal(/from 'node:/.test(SHELL_SRC), false);
  assert.equal(/require\(/.test(SHELL_SRC), false);
  assert.equal(/https?:\/\//.test(SHELL_SRC), false);
  assert.match(SHELL_SRC, /export function buildPageModel/);
});

// ---------------------------------------------------------------------------
// 计划 §7.17.2（t-48）：frontmatter 解析口径两侧统一（先 trim、再剥首尾各一个引号）
// 边界只要求**两侧一致**，不要求「正确」（未闭合首引号 / 纯引号值都按同一规则处理）。
// ---------------------------------------------------------------------------
test('frontmatter 两侧口径一致：同一段输入 → title / summary 逐字相等（引号 / 空白 / 未闭合 / 纯引号）', () => {
  const cases = [
    '---\ntitle: "A "B" C"\nsummary: "带引号"\n---\nbody',      // 首尾各有引号，内层引号原样保留
    '---\ntitle:   前后带空白   \nsummary: plain\n---\nbody',    // 值前后带空白 → 两侧都 trim
    '---\ntitle: "foo\nsummary: \'bar\n---\nbody',              // 未闭合首引号：只剥首部那一个
    '---\ntitle: ""\nsummary: \'\'\n---\nbody',                 // 纯引号值 → 空字符串
  ];
  for (const md of cases) {
    const shell = parseFrontmatter(md).data;
    const manifest = parseManifestFrontmatter(md).data;
    assert.equal(shell.title, manifest.title, md);
    assert.equal(shell.summary, manifest.summary, md);
  }
  // 两侧 trim 后的值可见（不是只在比对里相等）
  assert.equal(parseFrontmatter('---\ntitle:   前后带空白   \n---\n').data.title, '前后带空白');
  assert.equal(parseManifestFrontmatter('---\ntitle:   前后带空白   \n---\n').data.title, '前后带空白');
});

test('frontmatter 两侧数值字段一致：layer / tour_step 都解析为数字（先剥引号再 Number）', () => {
  const md = '---\nlayer: "2"\ntour_step: \'3\'\natoms: 4\ncommits: "5"\n---\nbody';
  const shell = parseFrontmatter(md).data;
  const manifest = parseManifestFrontmatter(md).data;
  for (const key of ['layer', 'tour_step', 'atoms', 'commits']) {
    assert.equal(shell[key], manifest[key], key + ' 两侧同值');
  }
  assert.deepEqual([shell.layer, shell.tour_step, shell.atoms, shell.commits], [2, 3, 4, 5]);
  // 剥完引号仍非数字 → 两侧都降级为 0（既有口径不变）
  assert.equal(parseFrontmatter('---\nlayer: "abc"\n---\n').data.layer, 0);
  assert.equal(parseManifestFrontmatter('---\nlayer: "abc"\n---\n').data.layer, 0);
});

// t-48 评审 #2：数值判定两侧都用 isFinite（manifest 曾是 isNaN）——1e999 / Infinity
// 经 Number() 得 Infinity，isNaN 会放行并 JSON 序列化成 null，而壳得到 0；这条锁死「同值」。
test('frontmatter 数值字段两侧一致：layer: 1e999 / Infinity 两侧都降级为 0（不是 Infinity / null）', () => {
  for (const raw of ['1e999', 'Infinity']) {
    const md = '---\nlayer: ' + raw + '\n---\nbody';
    const shell = parseFrontmatter(md).data;
    const manifest = parseManifestFrontmatter(md).data;
    assert.equal(shell.layer, 0, '壳：' + raw);
    assert.equal(manifest.layer, 0, 'manifest：' + raw);
    assert.equal(JSON.stringify({ layer: manifest.layer }), '{"layer":0}', 'manifest 序列化不是 null：' + raw);
    assert.equal(JSON.stringify({ layer: shell.layer }), '{"layer":0}', '壳序列化不是 null：' + raw);
  }
});

// ---------------------------------------------------------------------------
// 计划 §7.42-C（台账 t-82）：人工放行 —— 失败横幅按钮 / 「人工放行」标记 / 页面 confirm 接线。
// 断言 DOM 关键属性，不做整段文案锁。
// ---------------------------------------------------------------------------
test('首页人工放行：防编造失败横幅带「仍然采用这次结果（记审计）」按钮 + 材料哈希；其它原因不给入口', () => {
  const hash = 'c'.repeat(64);
  const entry = {
    key: 'home:' + hash, failures: 2, tier: 'structural', reasonKind: 'anti-fabrication',
    automatic: false, nextEligibleAt: null, advice: '防编造校验没过：补齐材料。',
    lastMessage: 'lore: home segments rejected (anti-fabrication): untraceable token(s) / uncovered fragment(s): '
      + 'painPoint: 未覆盖「师缺一条可复现」（44% > 40%）',
  };
  const model = buildHomeModel({
    map: MAP, manifest: MANIFEST, glossary: GLOSSARY,
    home: { materialHash: hash, fallback: true, stale: false, staleReason: [] },
    failureSnapshot: { entry, home: { fallback: true, stale: false, staleReason: [] } },
    configuredWriter: 'mcode',
  });
  const html = renderHomeFailureDetail(model);
  assert.equal(HOME_ACCEPT_ENDPOINT, 'api/home/accept');
  assert.match(html, /data-home-accept/);
  assert.match(html, new RegExp('data-home-accept-hash="' + hash + '"'));
  assert.ok(html.includes(escapeHtml(HOME_ACCEPT_LABEL)));
  assert.ok(html.includes('仍然采用这次结果'));

  // 其它 reasonKind（没有可放行候选）→ 不提供放行入口
  const timeout = renderHomeFailureDetail({
    homeFailureSnapshot: { entry: { key: 'home:' + hash, reasonKind: 'timeout', advice: '把单页超时调大' } },
  });
  assert.doesNotMatch(timeout, /data-home-accept/);

  // 失败账 key 不是 home:<hash> 时，退回 .home.json 的 materialHash（服务端仍会重算并拒绝不一致）
  const noKey = renderHomeFailureDetail({
    home: { materialHash: hash },
    homeFailureSnapshot: { entry: { reasonKind: 'anti-fabrication', advice: 'x' } },
  });
  assert.match(noKey, new RegExp('data-home-accept-hash="' + hash + '"'));
});

test('首页人工放行标记：「人工放行」出现在首屏与 01 节（data-manual-accept）；没有 manualAccept 时不出现', () => {
  const home = {
    materialHash: 'd'.repeat(64), fallback: false, stale: false, staleReason: [],
    manualAccept: { at: '2026-12-12T12:00:00.000Z', issues: [], note: null },
  };
  const model = buildHomeModel({ map: MAP, manifest: MANIFEST, glossary: GLOSSARY, home });
  assert.equal(model.manualAccept.at, home.manualAccept.at);
  const hero = renderHomeHero(model);
  assert.match(hero, /data-manual-accept/);
  assert.ok(hero.includes(HOME_MANUAL_ACCEPT_LABEL));
  const intro = renderHomeIntro(model);
  assert.match(intro, /data-manual-accept/);
  assert.ok(intro.includes(HOME_MANUAL_ACCEPT_LABEL));

  const plain = buildHomeModel({
    map: MAP, manifest: MANIFEST, glossary: GLOSSARY,
    home: { materialHash: 'e'.repeat(64), fallback: false },
  });
  assert.equal(plain.manualAccept, null);
  assert.doesNotMatch(renderHomeHero(plain), /data-manual-accept/);
  assert.doesNotMatch(renderHomeIntro(plain), /data-manual-accept/);
});

test('首页人工放行接线：端点与确认文案都来自 shell.mjs；index.html 用 confirm，且不出现第二个端点字符串', () => {
  assert.equal(HOME_ACCEPT_ENDPOINT, 'api/home/accept');
  assert.ok(HOME_ACCEPT_CONFIRM.includes('正式版本'), '确认文案必须明写「会把 AI 文案当正式版本」');
  assert.ok(HOME_ACCEPT_CONFIRM.includes('审计'), '确认文案必须明写「记一行审计」');
  assert.match(SHELL_HTML, /\[data-home-accept\]/);
  assert.match(SHELL_HTML, /HOME_ACCEPT_ENDPOINT/);
  assert.match(SHELL_HTML, /confirm\(HOME_ACCEPT_CONFIRM\)/);
  assert.match(SHELL_HTML, /location\.reload\(\)/, '放行成功后重新载入首页（显示「人工放行」标记）');
  assert.equal(SHELL_HTML.includes("'api/home/accept'"), false, '端点路径只许在 shell.mjs 里写一份');
});

// ---------------------------------------------------------------------------
// 生成流水线 / 生成时段 / #ask（设计 2026-12-15 §2.6 / §2.7）
// ---------------------------------------------------------------------------
function pipelineStatusFixture(over = {}) {
  const steps = {};
  const effectiveStatuses = {};
  for (const def of PIPELINE_STEPS) {
    steps[def.id] = { status: 'todo', at: null, summary: null, error: null };
    effectiveStatuses[def.id] = 'todo';
  }
  const base = {
    version: 1, stage: 'map', nextStep: 'map', currentStep: 'map',
    steps: JSON.parse(JSON.stringify(steps)), stepsEffective: JSON.parse(JSON.stringify(steps)), effectiveStatuses: effectiveStatuses,
    batch: null, counters: { day: '2026-12-15', calls: 0 }, todayCalls: 0,
    worklist: { total: 0, ai: 0, mechanical: 0 }, remainingAi: 0,
    schedule: { writer: 'dsh', peak: [], timezone: 'Asia/Shanghai', holidays: [], batch: { pages: 5, maxCalls: 12, consecutiveFailures: 2, dailyCap: 60 } },
    batchConfig: { pages: 5, maxCalls: 12, consecutiveFailures: 2, dailyCap: 60 },
    dailyCap: 60, offPeak: true, nextOffPeakAt: null, active: false,
  };
  return Object.assign(base, over);
}

function pipelineWithSteps(statusMap, over = {}) {
  const base = pipelineStatusFixture(over);
  for (const def of PIPELINE_STEPS) {
    const st = statusMap[def.id] || 'todo';
    base.steps[def.id].status = st;
    base.stepsEffective[def.id].status = st;
    base.effectiveStatuses[def.id] = st;
  }
  if (over.effectiveStatuses) base.effectiveStatuses = over.effectiveStatuses;
  return base;
}

test('pipeline 卡片: 六步步骤条（地图→术语表→计划→写页→终装→首页）+ 主按钮 + 只接在设置页 + 1.5s 轮询', () => {
  const status = pipelineWithSteps({ map: 'done', glossary: 'done', plan: 'done' }, {
    nextStep: 'write', stage: 'write', remainingAi: 763, worklist: { total: 763, ai: 763, mechanical: 0 },
  });
  status.stepsEffective.map.summary = '地图已生成';
  status.stepsEffective.glossary.summary = '已写 20 个词';
  status.stepsEffective.plan.summary = 'worklist 763 项';
  const html = renderPipelineCard(status);
  assert.match(html, /data-pipeline-card/);
  const ids = [...html.matchAll(/data-step="([a-z]+)"/g)].map(m => m[1]);
  assert.deepEqual(ids, ['map', 'glossary', 'plan', 'write', 'finalize', 'home']);
  for (const name of ['地图', '术语表', '计划', '写页', '终装', '首页']) assert.ok(html.includes('>' + name + '<'), '缺步骤名 ' + name);
  assert.match(html, /data-pipeline-primary/);
  assert.equal((html.match(/<button[^>]*data-pipeline-primary/g) || []).length, 1, '主按钮只有一个');
  assert.match(html, /763 项待写/);
  assert.match(html, /完成 · 地图已生成/);
  // 步骤状态用 CSS 图形/文字，不用 emoji
  assert.equal(/[🟢🟠🟡🔴✅❌⏳]/.test(html), false);
  // index.html 接线：模块常量 + 渲染 + 1.5s 轮询 + 切走/卸载清理
  assert.match(SHELL_HTML, /renderPipelineCard\(PIPELINE_STATUS/);
  assert.match(SHELL_HTML, /id="pipeline-section"/, '设置页必须有流水线卡片宿主');
  assert.match(sliceShellFn('function renderConfig'), /renderPipelineCardNow\(\)/, '设置页渲染流水线卡片');
  assert.match(sliceShellFn('function renderConfig'), /startPipelinePolling\(\)/, '设置页开始轮询流水线');
  assert.doesNotMatch(sliceShellFn('function renderHome'), /startPipelinePolling|pipeline-card|home-pipeline/, '主页不再插入或轮询流水线（阅读页不被控制台挤下去）');
  assert.doesNotMatch(SHELL_HTML, /id="home-pipeline"|data-home-pipeline/, '主页旧卡片宿主必须移除');
  assert.match(sliceShellFn('function route'), /if \(view !== 'config'\) stopPipelinePolling\(\)/, '离开设置页即停止流水线轮询');
  assert.match(sliceShellFn('function startPipelinePolling'), /CURRENT_KEY !== 'config'/, '只有当前是设置页才继续轮询');
  assert.match(SHELL_HTML, /PIPELINE_POLL_MS/);
  assert.match(SHELL_HTML, /clearInterval\(/);
  assert.match(SHELL_HTML, /pagehide/);
  assert.match(SHELL_HTML, /beforeunload/);
  assert.equal(PIPELINE_POLL_MS, 1500);
  assert.equal(PIPELINE_ENDPOINT, 'api/pipeline');
  assert.equal(PIPELINE_STEP_ENDPOINT, 'api/pipeline/step');
  assert.equal(PIPELINE_SKIP_ENDPOINT, 'api/pipeline/skip');
  assert.equal(PIPELINE_STOP_ENDPOINT, 'api/pipeline/stop');
  assert.equal(PIPELINE_SCHEDULE_ENDPOINT, 'api/pipeline/schedule');
  assert.equal(SHELL_HTML.includes("'api/pipeline"), false, '端点路径只许在 shell.mjs 里写一份');
});

test('pipeline 主按钮文案随状态: 开始生成 / 继续：<下一步> / 写下一批（N 页，N 取配置）/ 停止 / 已是最新', () => {
  const fresh = pipelineStatusFixture();
  assert.equal(pipelineMainAction(fresh).label, '开始生成');
  assert.match(renderPipelineCard(fresh), /data-pipeline-primary[^>]*>开始生成</);

  const continuing = pipelineWithSteps({ map: 'done' }, { nextStep: 'glossary', stage: 'glossary' });
  assert.equal(pipelineMainAction(continuing).label, '继续：术语表');

  const writing = pipelineWithSteps({ map: 'done', glossary: 'done', plan: 'done' }, {
    nextStep: 'write', stage: 'write', remainingAi: 763, worklist: { total: 763, ai: 763, mechanical: 0 },
  });
  writing.batchConfig = { pages: 7, maxCalls: 12, consecutiveFailures: 2, dailyCap: 60 };
  writing.schedule.batch = { pages: 7, maxCalls: 12, consecutiveFailures: 2, dailyCap: 60 };
  assert.equal(pipelineBatchPages(writing), 7);
  assert.equal(pipelineMainAction(writing).label, '写下一批（7 页）');
  assert.match(renderPipelineCard(writing), /写下一批（7 页）/);
  // 只有 schedule.batch.pages 时也从状态取（不写死 5）
  const viaSchedule = JSON.parse(JSON.stringify(writing));
  viaSchedule.batchConfig = {};
  viaSchedule.schedule.batch.pages = 3;
  assert.equal(pipelineBatchPages(viaSchedule), 3);
  assert.equal(pipelineMainAction(viaSchedule).label, '写下一批（3 页）');

  const done = pipelineWithSteps({ map: 'done', glossary: 'done', plan: 'done', write: 'done', finalize: 'done', home: 'done' }, { nextStep: 'done', stage: 'done' });
  assert.equal(pipelineMainAction(done).label, '已是最新');
  assert.match(renderPipelineCard(done), /data-pipeline-primary[^>]*disabled[^>]*>已是最新</);

  const running = pipelineWithSteps({ map: 'done', glossary: 'done', plan: 'done', write: 'running' }, {
    nextStep: 'write', stage: 'write', active: true,
    batch: { id: 'w1', kind: 'write', status: 'running', pages: ['a.md', 'b.md', 'c.md'], done: 2, failed: 0, calls: 2, consecutiveFailed: 0, stopRequested: false, stopReason: null },
  });
  assert.equal(pipelineRunning(running), true);
  assert.equal(pipelineMainAction(running).label, '停止');
  assert.match(renderPipelineCard(running), /data-pipeline-primary[^>]*>停止</);
});

test('pipeline 主按钮: 每个有效状态都恰好一个 data-pipeline-primary；文案与 pipelineMainAction 一致；写页当前步在详情内，其余在卡片底部操作行', () => {
  const primaryButtons = html => html.match(/<button[^>]*data-pipeline-primary[^>]*>[^<]*<\/button>/g) || [];
  const checkOne = (label, status) => {
    const html = renderPipelineCard(status);
    const main = pipelineMainAction(status);
    const btns = primaryButtons(html);
    assert.equal(btns.length, 1, label + '：主按钮必须恰好一个');
    assert.ok(btns[0].includes('>' + main.label + '<'), label + '：文案与 pipelineMainAction 一致');
    if (main.disabled) assert.match(btns[0], /\bdisabled\b/, label + '：禁用态应带 disabled');
    return html;
  };
  const expectCardActions = (label, status) => {
    const html = checkOne(label, status);
    assert.match(html, /<div class="row pl-actions pl-card-actions"><button[^>]*data-pipeline-primary/, label + '：主按钮应在卡片底部操作行');
    return html;
  };
  const expectWriteDetail = (label, status) => {
    const html = checkOne(label, status);
    assert.doesNotMatch(html, /pl-card-actions/, label + '：写页为当前步时底部不再重复渲染主按钮');
    const detail = html.slice(html.indexOf('data-step-detail="write"'), html.indexOf('data-step="finalize"'));
    assert.match(detail, /data-pipeline-primary/, label + '：主按钮应在写页步骤详情内');
    return { html, detail };
  };

  // 新仓第一屏：地图是当前步，主按钮「开始生成」在卡片底部
  const fresh = expectCardActions('新仓第一屏', pipelineStatusFixture());
  assert.match(fresh, /data-pipeline-primary[^>]*>开始生成</);

  // 其余非写页步骤为当前步 → 继续：<步骤名>，均在卡片底部
  const continuingCases = [
    ['继续：术语表', pipelineWithSteps({ map: 'done' }, { nextStep: 'glossary', stage: 'glossary' })],
    ['继续：计划', pipelineWithSteps({ map: 'done', glossary: 'done' }, { nextStep: 'plan', stage: 'plan' })],
    ['继续：终装', pipelineWithSteps({ map: 'done', glossary: 'done', plan: 'done', write: 'done' }, { nextStep: 'finalize', stage: 'finalize' })],
    ['继续：首页', pipelineWithSteps({ map: 'done', glossary: 'done', plan: 'done', write: 'done', finalize: 'done' }, { nextStep: 'home', stage: 'home' })],
  ];
  for (const [label, status] of continuingCases) {
    assert.equal(pipelineMainAction(status).label, label);
    expectCardActions(label, status);
  }

  // 写页为当前步：主按钮在写页步详情内，文案取配置页数
  const writing = pipelineWithSteps({ map: 'done', glossary: 'done', plan: 'done' }, {
    nextStep: 'write', stage: 'write', remainingAi: 763, worklist: { total: 763, ai: 763, mechanical: 0 },
  });
  writing.batchConfig = { pages: 7, maxCalls: 12, consecutiveFailures: 2, dailyCap: 60 };
  writing.schedule.batch = { pages: 7, maxCalls: 12, consecutiveFailures: 2, dailyCap: 60 };
  const w = expectWriteDetail('写页当前步', writing);
  assert.match(w.detail, /data-pipeline-primary[^>]*>写下一批（7 页）</);

  // 写页运行中：主按钮在写页步详情内，文案「停止」
  const runningWrite = pipelineWithSteps({ map: 'done', glossary: 'done', plan: 'done', write: 'running' }, {
    nextStep: 'write', stage: 'write', active: true,
    batch: { id: 'w1', kind: 'write', status: 'running', pages: ['a.md', 'b.md'], done: 1, failed: 0, calls: 1, stopRequested: false },
  });
  const rw = expectWriteDetail('写页运行中', runningWrite);
  assert.match(rw.detail, /data-pipeline-primary[^>]*>停止</);

  // 停止请求中：文案「正在停止…」且禁用
  const stopping = JSON.parse(JSON.stringify(runningWrite));
  stopping.batch.stopRequested = true;
  const sw = expectWriteDetail('写页停止中', stopping);
  assert.match(sw.detail, /data-pipeline-primary[^>]*disabled[^>]*>正在停止…</);

  // 全完成：主按钮「已是最新」禁用，在卡片底部
  const doneHtml = expectCardActions('已是最新', pipelineWithSteps(
    { map: 'done', glossary: 'done', plan: 'done', write: 'done', finalize: 'done', home: 'done' },
    { nextStep: 'done', stage: 'done' }));
  assert.match(doneHtml, /data-pipeline-primary[^>]*disabled[^>]*>已是最新</);

  // 写页失败 / 跳过：写页详情里是重试/重跑，主按钮仍恰好一个并在卡片底部
  const failed = pipelineWithSteps({ map: 'done', glossary: 'done', plan: 'done', write: 'failed' }, { nextStep: 'write', stage: 'write', remainingAi: 40 });
  const failedHtml = expectCardActions('写页失败', failed);
  const failedDetail = failedHtml.slice(failedHtml.indexOf('data-step-detail="write"'), failedHtml.indexOf('data-step="finalize"'));
  assert.doesNotMatch(failedDetail, /data-pipeline-primary/, '失败详情的操作行不应放主按钮');

  const skippedWrite = pipelineWithSteps({ map: 'done', glossary: 'done', plan: 'done', write: 'skipped' }, { nextStep: 'finalize', stage: 'finalize' });
  expectCardActions('写页已跳过', skippedWrite);

  const skippedOnly = pipelineWithSteps({ write: 'skipped' }, { nextStep: 'write', stage: 'write', remainingAi: 5 });
  expectCardActions('写页跳过但仍是下一步', skippedOnly);

  // 其它 AI 步运行中：写页未展开，主按钮「停止」必须在卡片底部出现
  const runningGloss = pipelineWithSteps({ map: 'done', glossary: 'running' }, {
    nextStep: 'glossary', stage: 'glossary', active: true,
    batch: { id: 'g1', kind: 'glossary', status: 'running', pages: ['alpha', 'beta', 'gamma'], done: 0, failed: 0, calls: 0 },
  });
  const gHtml = expectCardActions('术语表运行中', runningGloss);
  assert.match(gHtml, /data-pipeline-primary[^>]*>停止</);
  const runningHome = pipelineWithSteps({ map: 'done', glossary: 'done', plan: 'done', write: 'done', finalize: 'done', home: 'running' }, {
    nextStep: 'home', stage: 'home', active: true,
    batch: { id: 'h1', kind: 'home', status: 'running', pages: ['home'], done: 0, failed: 0, calls: 0 },
  });
  const hHtml = expectCardActions('首页运行中', runningHome);
  assert.match(hHtml, /data-pipeline-primary[^>]*>停止</);

  // 待处理(pending)时唯一主按钮禁用
  const pendingHtml = renderPipelineCard(pipelineStatusFixture(), { pending: true });
  const pendingBtns = primaryButtons(pendingHtml);
  assert.equal(pendingBtns.length, 1);
  assert.match(pendingBtns[0], /\bdisabled\b/);
});

test('pipeline 运行中: 写页进度/本批调用/今天 + 术语表与首页进行中文案 + 时段 chip', () => {
  const writing = pipelineWithSteps({ map: 'done', glossary: 'done', plan: 'done', write: 'running' }, {
    nextStep: 'write', stage: 'write', active: true, remainingAi: 10, todayCalls: 3,
    batch: { id: 'w1', kind: 'write', status: 'running', pages: ['a.md', 'b.md', 'c.md', 'd.md', 'e.md'], done: 2, failed: 0, calls: 2 },
  });
  const html = renderPipelineCard(writing);
  assert.match(html, /data-step="write" data-step-status="running"/);
  assert.match(html, /正在写第 3\/5 页：c\.md/);
  assert.match(html, /已写 2 \/ 待写 10/);
  assert.match(html, /role="progressbar"[^>]*aria-valuenow="17"/);
  assert.match(html, /本批调用 2 \/ 12/);
  assert.match(html, /今天 3 \/ 60/);
  assert.match(html, /data-pipeline-action="stop"/);
  assert.match(html, /data-pipeline-action="skip" data-pipeline-step="write"/);

  const gloss = pipelineWithSteps({ map: 'done', glossary: 'running' }, {
    nextStep: 'glossary', stage: 'glossary', active: true,
    batch: { id: 'g1', kind: 'glossary', status: 'running', pages: ['alpha', 'beta', 'gamma', 'delta'], done: 3, failed: 0, calls: 1 },
  });
  const ghtml = renderPipelineCard(gloss);
  assert.match(ghtml, /data-step="glossary" data-step-status="running"/);
  assert.match(ghtml, /正在写术语表 第 2 批：delta/);

  const homeRun = pipelineWithSteps({ map: 'done', glossary: 'done', plan: 'done', write: 'done', finalize: 'done', home: 'running' }, {
    nextStep: 'home', stage: 'home', active: true,
    batch: { id: 'h1', kind: 'home', status: 'running', pages: ['home'], done: 0, failed: 0, calls: 0 },
  });
  assert.match(renderPipelineCard(homeRun), /正在写首页…/);

  // 时段 chip
  assert.deepEqual(pipelineTimeChip(pipelineStatusFixture({ offPeak: true })), { kind: 'off-peak', text: '闲时（DeepSeek 约半价）' });
  assert.match(renderPipelineCard(pipelineStatusFixture({ offPeak: true })), /闲时（DeepSeek 约半价）/);
  // 非 dsh 写手（例 mcode）不写 DeepSeek 半价；dsh 才写。
  const mcodeStatus = pipelineStatusFixture({
    offPeak: true, writer: 'mcode',
    schedule: { writer: 'mcode', peak: [], timezone: 'Asia/Shanghai', holidays: [], batch: { pages: 5, maxCalls: 12, consecutiveFailures: 2, dailyCap: 60 } },
  });
  assert.deepEqual(pipelineTimeChip(mcodeStatus), { kind: 'off-peak', text: '闲时（当前写手）' });
  const mcodeHtml = renderPipelineCard(mcodeStatus);
  assert.match(mcodeHtml, /闲时（当前写手）/);
  assert.doesNotMatch(mcodeHtml, /闲时（DeepSeek 约半价）/, 'mcode 写手的闲时 chip 不得写 DeepSeek 半价');
  assert.deepEqual(pipelineTimeChip(pipelineStatusFixture({ offPeak: true, writer: 'dsh' })), { kind: 'off-peak', text: '闲时（DeepSeek 约半价）' });
  assert.equal(pipelineFormatClock('2026-12-15T10:00:00.000Z'), '18:00');
  const peak = pipelineStatusFixture({ offPeak: false, nextOffPeakAt: '2026-12-15T10:00:00.000Z' });
  assert.equal(pipelineOffPeak(peak), false);
  assert.equal(pipelineTimeChip(peak).kind, 'peak');
  assert.equal(pipelineTimeChip(peak).text, '高峰：自动写页暂停，18:00 恢复；手动需确认');
  assert.match(renderPipelineCard(peak), /高峰：自动写页暂停，18:00 恢复；手动需确认/);
  const noOff = pipelineTimeChip(pipelineStatusFixture({ offPeak: false, nextOffPeakAt: null }));
  assert.match(noOff.text, /无闲时/);
});

test('pipeline 失败: 错误文本在对应步骤卡片内（可重试/跳过），跳过步骤显示重跑这步，不画顶部错误横幅', () => {
  const failed = pipelineWithSteps({ map: 'done', glossary: 'done', plan: 'done', write: 'failed' }, { nextStep: 'write', stage: 'write', remainingAi: 40 });
  failed.stepsEffective.write = { status: 'failed', at: '2026-12-15T01:00:00.000Z', summary: null, error: '写手拒绝了这次调用：上下文太长' };
  const html = renderPipelineCard(failed);
  const stepHtml = html.slice(html.indexOf('data-step="write"'), html.indexOf('data-step="finalize"'));
  assert.match(stepHtml, /data-step-error="write"/);
  assert.ok(stepHtml.includes('写手拒绝了这次调用：上下文太长'));
  assert.match(stepHtml, /data-pipeline-action="retry" data-pipeline-step="write"/);
  assert.match(stepHtml, /data-pipeline-action="skip" data-pipeline-step="write"/);
  assert.match(stepHtml, />重试</);
  assert.match(stepHtml, />跳过这步</);
  assert.doesNotMatch(html, /class="error-state"/);
  assert.doesNotMatch(html, /class="stale-banner/);
  assert.equal(html.indexOf('写手拒绝了这次调用：上下文太长') > html.indexOf('data-step="write"'), true, '错误节点在写页步骤卡片内');
  // 动作失败（POST 返回 ok:false 或网络错）也只落在对应步骤卡片内
  const actionErr = renderPipelineCard(failed, { actionError: { step: 'write', message: '写手额度用完了' } });
  assert.ok(actionErr.includes('写手额度用完了'));
  assert.equal(actionErr.indexOf('写手额度用完了') > actionErr.indexOf('data-step="write"'), true);

  const skipped = pipelineWithSteps({ map: 'done', glossary: 'skipped' }, { nextStep: 'plan', stage: 'plan' });
  const shtml = renderPipelineCard(skipped);
  const sstep = shtml.slice(shtml.indexOf('data-step="glossary"'), shtml.indexOf('data-step="plan"'));
  assert.match(sstep, /已跳过/);
  assert.match(sstep, /data-step-status="skipped"/);
  assert.match(sstep, /data-pipeline-action="rerun" data-pipeline-step="glossary"/);
  assert.match(sstep, />重跑这步</);
  // index.html 把流水线错误交给卡片里的错误节点，不调用顶部 errorHtml 横幅
  assert.match(SHELL_HTML, /actionError: PIPELINE_ACTION_ERROR/);
  assert.doesNotMatch(sliceShellFn('function renderPipelineCardNow'), /errorHtml/);
});

test('pipeline 批次结果单: 本批成功/失败（原因）/调用/剩余 + 再写一批/停止；一个结束批次只展示一次', () => {
  const status = pipelineWithSteps({ map: 'done', glossary: 'done', plan: 'done', write: 'failed' }, {
    nextStep: 'write', stage: 'write', remainingAi: 758, active: false,
    batch: { id: 'w1', kind: 'write', status: 'stopped', pages: ['a', 'b'], done: 4, failed: 1, calls: 9, stopReason: 'consecutive-failures' },
  });
  status.stepsEffective.write.error = '写手拒绝了这次调用';
  const slip = { id: 'w1', kind: 'write', status: 'stopped', done: 4, failed: 1, calls: 9, stopReason: 'consecutive-failures' };
  const html = renderPipelineCard(status, { resultBatch: slip });
  assert.match(html, /data-pipeline-batch-result/);
  assert.ok(html.includes('本批成功 4、失败 1（原因：写手拒绝了这次调用）、用 9 次调用，剩余 758 页'));
  assert.match(html, /data-pipeline-action="again"[^>]*>再写一批</);
  assert.match(html, /data-pipeline-action="result-stop"[^>]*>停止</);
  // 进行中的批次不弹结果单；未传 resultBatch（已读过 / 已关闭）不弹
  const running = JSON.parse(JSON.stringify(status));
  running.active = true; running.batch.status = 'running';
  assert.doesNotMatch(renderPipelineCard(running, { resultBatch: slip }), /data-pipeline-batch-result/);
  assert.doesNotMatch(renderPipelineCard(status), /data-pipeline-batch-result/);
  // 「读完展示一次」状态机：同一批次再次轮询到不重复弹；新批次结束再展示
  const tracker = new Function([
    'let PIPELINE_RESULT = null;',
    'let PIPELINE_RESULT_SEEN_ID = null;',
    sliceShellFn('function readPipelineBatchResult'),
    'return { read: readPipelineBatchResult, getResult: () => PIPELINE_RESULT, clear: () => { PIPELINE_RESULT = null; } };',
  ].join('\n'))();
  tracker.read({ batch: { id: 'w1', status: 'running' } });
  assert.equal(tracker.getResult(), null);
  tracker.read({ batch: { id: 'w1', status: 'done', done: 5, failed: 0, calls: 5 } });
  assert.equal(tracker.getResult().id, 'w1');
  tracker.clear();
  tracker.read({ batch: { id: 'w1', status: 'done', done: 5, failed: 0, calls: 5 } });
  assert.equal(tracker.getResult(), null, '同一批次只展示一次');
  tracker.read({ batch: { id: 'w2', status: 'done', done: 3, failed: 0, calls: 3 } });
  assert.equal(tracker.getResult().id, 'w2');
});

test('index.html 行为: 峰时点主按钮先 confirm；取消零请求；确认后 POST /api/pipeline/step 带 force:true（页数 N 取状态）', async () => {
  const peakStatus = pipelineWithSteps({ map: 'done', glossary: 'done', plan: 'done' }, {
    nextStep: 'write', stage: 'write', remainingAi: 9, offPeak: false, nextOffPeakAt: '2026-12-15T10:00:00.000Z',
  });
  peakStatus.batchConfig = { pages: 4, maxCalls: 12, consecutiveFailures: 2, dailyCap: 60 };
  peakStatus.schedule.batch = { pages: 4, maxCalls: 12, consecutiveFailures: 2, dailyCap: 60 };
  const makeConfirmHarness = function (initialStatus, confirmAnswer) {
    const calls = { confirm: [], fetch: [], stop: 0, render: 0, load: 0 };
    const windowStub = { confirm: function (message) { calls.confirm.push(message); return confirmAnswer; } };
    const fetchJsonStub = async function (url, init) { calls.fetch.push({ url: url, init: init }); return { ok: true, started: true }; };
    const stopStub = async function () { calls.stop += 1; return { ok: true }; };
    const factory = new Function(
      'initialStatus', 'calls', 'window', 'fetchJson', 'pipelineRunning', 'pipelineMainAction',
      'pipelineOffPeak', 'pipelineDailyCap', 'pipelineTodayCalls', 'pipelineBatchPages', 'pipelineStop', 'BASE', 'PIPELINE_STEP_ENDPOINT',
      [
        'let PIPELINE_STATUS = initialStatus;',
        'let PIPELINE_PENDING = false;',
        'let PIPELINE_ACTION_ERROR = null;',
        'let PIPELINE_RESULT = null;',
        'function renderPipelineCardNow() { calls.render += 1; }',
        'function loadPipelineStatus() { calls.load += 1; return Promise.resolve(); }',
        sliceShellFn('function pipelineIsAiStep'),
        sliceShellFn('function pipelineConfirmText'),
        sliceShellFn('async function pipelineRunStep'),
        sliceShellFn('async function pipelinePrimaryClick'),
        'return { primary: pipelinePrimaryClick, run: pipelineRunStep, state: () => ({ PIPELINE_ACTION_ERROR, PIPELINE_PENDING }) };',
      ].join('\n'),
    );
    return {
      calls: calls,
      h: factory(initialStatus, calls, windowStub, fetchJsonStub, pipelineRunning, pipelineMainAction,
        pipelineOffPeak, pipelineDailyCap, pipelineTodayCalls, pipelineBatchPages, stopStub, '/', PIPELINE_STEP_ENDPOINT),
    };
  };

  const cancelled = makeConfirmHarness(peakStatus, false);
  await cancelled.h.primary();
  assert.equal(cancelled.calls.confirm.length, 1);
  assert.equal(cancelled.calls.confirm[0], '现在是高峰时段（DeepSeek 价格约为闲时的 2 倍），仍要现在写这一批（4 页）吗？');
  assert.equal(cancelled.calls.fetch.length, 0, '取消确认后零请求');
  assert.equal(cancelled.calls.stop, 0);

  const confirmed = makeConfirmHarness(peakStatus, true);
  await confirmed.h.primary();
  assert.equal(confirmed.calls.confirm.length, 1);
  assert.equal(confirmed.calls.fetch.length, 1);
  assert.equal(confirmed.calls.fetch[0].url, '/api/pipeline/step');
  assert.equal(confirmed.calls.fetch[0].init.method, 'POST');
  assert.deepEqual(JSON.parse(confirmed.calls.fetch[0].init.body), { step: 'write', force: true });
  assert.equal(confirmed.calls.load, 1, '动作结束后刷新状态');

  // 闲时且未到日上限：不弹确认，请求体不带 force
  const offPeak = pipelineWithSteps({ map: 'done', glossary: 'done', plan: 'done' }, { nextStep: 'write', stage: 'write', remainingAi: 9, offPeak: true });
  const normal = makeConfirmHarness(offPeak, true);
  await normal.h.primary();
  assert.equal(normal.calls.confirm.length, 0);
  assert.deepEqual(JSON.parse(normal.calls.fetch[0].init.body), { step: 'write' });

  // 今天已达每日上限：先 confirm（人话含用量与上限），确认后才带 force:true
  const cappedStatus = pipelineWithSteps({ map: 'done', glossary: 'done', plan: 'done' }, { nextStep: 'write', stage: 'write', remainingAi: 9, offPeak: true, todayCalls: 60, dailyCap: 60 });
  const capRun = makeConfirmHarness(cappedStatus, true);
  await capRun.h.primary();
  assert.equal(capRun.calls.confirm.length, 1);
  assert.match(capRun.calls.confirm[0], /每日上限/);
  assert.match(capRun.calls.confirm[0], /60/);
  assert.deepEqual(JSON.parse(capRun.calls.fetch[0].init.body), { step: 'write', force: true });
  // 运行中点主按钮 = 停止（POST /api/pipeline/stop），不弹确认
  const runningStatus = pipelineWithSteps({ map: 'done', glossary: 'done', plan: 'done', write: 'running' }, {
    nextStep: 'write', stage: 'write', active: true,
    batch: { id: 'w1', kind: 'write', status: 'running', pages: ['a'], done: 0, failed: 0, calls: 0, stopRequested: false },
  });
  const stopRun = makeConfirmHarness(runningStatus, true);
  await stopRun.h.primary();
  assert.equal(stopRun.calls.stop, 1);
  assert.equal(stopRun.calls.fetch.length, 0);
  assert.equal(stopRun.calls.confirm.length, 0);
});

test('pipeline 停止原因码显示为人话: 步骤 error 与结果单 writeInfo.error 命中停止原因键时翻译，未知串原样保留', () => {
  // 步骤卡片：error='batch-calls'（真机术语表步出现过的机器码）翻成人话
  const failedStep = pipelineWithSteps({ map: 'done', glossary: 'failed' }, { nextStep: 'glossary', stage: 'glossary' });
  failedStep.stepsEffective.glossary = { status: 'failed', error: 'batch-calls' };
  const stepHtml = renderPipelineCard(failedStep);
  const glossaryCard = stepHtml.slice(stepHtml.indexOf('data-step="glossary"'), stepHtml.indexOf('data-step="plan"'));
  const stepErrorMatch = glossaryCard.match(/data-step-error="glossary"[^>]*>([^<]*)</);
  assert.ok(stepErrorMatch, '术语表失败卡片必须有错误节点');
  assert.equal(stepErrorMatch[1], '本批用尽调用上限', 'batch-calls 必须翻译成人话');
  assert.equal(stepErrorMatch[1].includes('batch-calls'), false, '不得原样显示机器码');
  for (const [code, text] of [
    ['daily-cap', '今天已达调用上限'], ['peak', '高峰时段自动暂停'], ['stopped', '已手动停止'],
    ['aborted', '越界写入已中止'], ['consecutive-failures', '连续失败达到上限'],
    ['error', '执行异常'], ['home-failed', '首页生成失败'],
  ]) {
    assert.equal(pipelineStopReasonText(code), text, code + ' 必须翻成 ' + text);
  }
  // 未知串保持原样
  const unknownStep = pipelineWithSteps({ map: 'done', glossary: 'failed' }, { nextStep: 'glossary', stage: 'glossary' });
  unknownStep.stepsEffective.glossary = { status: 'failed', error: '写手桥超时了' };
  assert.match(renderPipelineCard(unknownStep), /data-step-error="glossary"[^>]*>写手桥超时了</);
  // 结果单：writeInfo.error='batch-calls' 同样翻成人话；未知串保持原样
  const status = pipelineWithSteps({ map: 'done', glossary: 'done', plan: 'done', write: 'failed' }, { nextStep: 'write', stage: 'write', remainingAi: 758 });
  status.stepsEffective.write.error = 'batch-calls';
  const slip = { id: 'w1', kind: 'write', status: 'stopped', done: 4, failed: 1, calls: 9, stopReason: 'batch-calls' };
  const resultHtml = renderPipelineCard(status, { resultBatch: slip });
  assert.ok(resultHtml.includes('本批成功 4、失败 1（原因：本批用尽调用上限）、用 9 次调用，剩余 758 页'));
  assert.equal(resultHtml.includes('原因：batch-calls'), false);
  const unknownResult = pipelineWithSteps({ map: 'done', glossary: 'done', plan: 'done', write: 'failed' }, { nextStep: 'write', stage: 'write', remainingAi: 758 });
  unknownResult.stepsEffective.write.error = '写手拒绝了这次调用';
  assert.ok(renderPipelineCard(unknownResult, { resultBatch: slip }).includes('本批成功 4、失败 1（原因：写手拒绝了这次调用）、用 9 次调用，剩余 758 页'));
});

test('index.html 行为: 同步步骤失败 {ok:false, started:false, step, result} 时显示 result.message / result.error，不再落「未知原因」', async () => {
  const makeErrorHarness = function (initialStatus) {
    const calls = { fetch: [], render: 0, load: 0 };
    let responseBody = null;
    const fetchJsonStub = async function (url, init) { calls.fetch.push({ url: url, init: init }); return responseBody; };
    const factory = new Function(
      'initialStatus', 'calls', 'fetchJson', 'pipelineRunning', 'pipelineMainAction',
      'pipelineOffPeak', 'pipelineDailyCap', 'pipelineTodayCalls', 'pipelineBatchPages', 'pipelineStop', 'BASE', 'PIPELINE_STEP_ENDPOINT',
      [
        'let PIPELINE_STATUS = initialStatus;',
        'let PIPELINE_PENDING = false;',
        'let PIPELINE_ACTION_ERROR = null;',
        'let PIPELINE_RESULT = null;',
        'function renderPipelineCardNow() { calls.render += 1; }',
        'function loadPipelineStatus() { calls.load += 1; return Promise.resolve(); }',
        sliceShellFn('function pipelineIsAiStep'),
        sliceShellFn('function pipelineConfirmText'),
        sliceShellFn('async function pipelineRunStep'),
        'return { run: pipelineRunStep, state: () => ({ PIPELINE_ACTION_ERROR, PIPELINE_PENDING }) };',
      ].join('\n'),
    );
    const h = factory(initialStatus, calls, fetchJsonStub, pipelineRunning, pipelineMainAction,
      pipelineOffPeak, pipelineDailyCap, pipelineTodayCalls, pipelineBatchPages, async () => ({ ok: true }), '/', PIPELINE_STEP_ENDPOINT);
    return {
      calls: calls,
      setResponse: (body) => { responseBody = body; },
      h: h,
    };
  };
  const harness = makeErrorHarness(pipelineStatusFixture());
  const cases = [
    {
      name: 'result.message', body: { ok: false, started: false, step: 'map', result: { message: '地图生成失败：map.json 写入失败', error: 'raw-detail' } },
      expected: '地图生成失败：map.json 写入失败',
    },
    {
      name: 'result.error', body: { ok: false, started: false, step: 'plan', result: { error: '计划步骤异常：磁盘已满' } },
      expected: '计划步骤异常：磁盘已满',
    },
    {
      name: '顶层 message 优先', body: { ok: false, started: false, step: 'finalize', message: '顶层人话原因', result: { message: '子结果原因' } },
      expected: '顶层人话原因',
    },
    {
      name: '缺省原因用 reason 兜底', body: { ok: false, started: false, step: 'finalize', reason: 'busy' },
      expected: '步骤未执行（busy）',
    },
    {
      name: '缺省原因无 reason', body: { ok: false, started: false, step: 'finalize' },
      expected: '步骤未执行（未知原因）',
    },
  ];
  for (const item of cases) {
    harness.setResponse(item.body);
    await harness.h.run(item.body.step, {});
    const state = harness.h.state();
    assert.ok(state.PIPELINE_ACTION_ERROR, item.name + '：必须有 actionError');
    assert.equal(state.PIPELINE_ACTION_ERROR.step, item.body.step, item.name + '：错误挂在对应步骤');
    assert.equal(state.PIPELINE_ACTION_ERROR.message, item.expected, item.name + '：错误文案');
  }
  // 每次 run 都真的 POST 了 step，且 finally 后 pending 复位
  assert.equal(harness.calls.fetch.length, cases.length);
  assert.equal(harness.calls.fetch[0].url, '/api/pipeline/step');
  assert.equal(harness.h.state().PIPELINE_PENDING, false);
});

test('设置页「生成时段」: 渲染峰段表/节假日表/批次参数/保存/恢复模板（仅 dsh 写手区块有官方模板）', () => {
  const schedule = pipelineDefaultSchedule();
  schedule.writers.dsh.peak = [{ days: [1, 3, 5], start: '08:30', end: '11:00' }];
  schedule.holidays = ['2026-01-01', '2026-12-31'];
  schedule.batch = { pages: 8, maxCalls: 20, consecutiveFailures: 3, dailyCap: 0 };
  const html = renderScheduleSection(schedule, { writer: 'dsh' });
  // 渲染根 id 必须与 index.html 的 wireSchedule/readScheduleDom 选择器 #schedule-section 一致。
  assert.match(html, /<section class="sec" id="schedule-section" data-schedule-section>/);
  assert.doesNotMatch(html, /id="schedule"/, '不得再渲染 id="schedule"（index.html 查不到它）');
  assert.match(html, /data-schedule-section/);
  assert.match(html, /<h2>生成时段<\/h2>/);
  assert.match(html, /北京时间（Asia\/Shanghai）/);
  assert.equal(PIPELINE_TIMEZONE_LABEL, '北京时间（Asia/Shanghai）');
  assert.match(html, /data-schedule-writer="dsh" class="on"/);
  assert.match(html, /data-schedule-writer="mcode"/);
  assert.match(html, /data-schedule-peak-row="0"/);
  for (const [day, label] of [[1, '周一'], [2, '周二'], [3, '周三'], [4, '周四'], [5, '周五'], [6, '周六'], [7, '周日']]) {
    assert.match(html, new RegExp('data-schedule-day value="' + day + '"'), '缺星期 ' + day);
    assert.ok(html.includes('<span>' + label + '</span>'), '缺星期标签 ' + label);
  }
  assert.match(html, /data-schedule-day value="1" checked><span>周一/);
  assert.match(html, /data-schedule-day value="2"><span>周二/);
  assert.match(html, /data-schedule-day value="3" checked><span>周三/);
  assert.match(html, /type="checkbox"[^>]*data-schedule-day/, '星期必须是真的 checkbox');
  assert.match(html, /data-schedule-start value="08:30"/);
  assert.match(html, /data-schedule-end value="11:00"/);
  assert.match(html, /data-schedule-peak-del="0"/);
  assert.match(html, /data-schedule-add-peak[^>]*>添加时段</);
  assert.match(html, /data-schedule-holiday-row data-date="2026-01-01"/);
  assert.match(html, /data-schedule-holiday-row data-date="2026-12-31"/);
  assert.match(html, /data-schedule-holiday-del="1"/);
  assert.match(html, /data-schedule-holiday-input[^>]*placeholder="添加日期（YYYY-MM-DD）"/);
  assert.match(html, /data-schedule-holiday-add[^>]*>添加日期</);
  assert.match(html, /data-schedule-batch="pages" value="8"/);
  assert.match(html, /data-schedule-batch="maxCalls" value="20"/);
  assert.match(html, /data-schedule-batch="consecutiveFailures" value="3"/);
  assert.match(html, /data-schedule-batch="dailyCap" value="0"/);
  assert.match(html, /type="number"/);
  assert.match(html, /data-schedule-save[^>]*>保存</);
  assert.match(html, /data-schedule-template[^>]*>恢复 DeepSeek 官方模板</);
  assert.match(html, /data-schedule-reset[^>]*>恢复默认</);
  // mcode 写手区块没有「恢复 DeepSeek 官方模板」
  const mhtml = renderScheduleSection(schedule, { writer: 'mcode' });
  assert.match(mhtml, /data-schedule-writer="mcode" class="on"/);
  assert.doesNotMatch(mhtml, /data-schedule-template/);
  assert.match(mhtml, /data-schedule-peak-empty/);
  assert.match(mhtml, /峰时段（mcode）/);
  // 设置页整页包含「生成时段」+ 提示消息（错误色）
  const configHtml = renderConfigView({ writer: 'dsh' }, { schedule: schedule, scheduleWriter: 'dsh', scheduleMsg: { text: '保存失败：示例错误', isError: true } });
  assert.match(configHtml, /<h2>生成时段<\/h2>/);
  assert.match(configHtml, /data-schedule-msg[^>]*>保存失败：示例错误</);
  // 内置默认与设计 §2.1 同口径
  const defaults = pipelineDefaultSchedule();
  assert.deepEqual(defaults.batch, { pages: 5, maxCalls: 12, consecutiveFailures: 2, dailyCap: 60 });
  assert.deepEqual(defaults.batch, normalizeScheduleConfig(null).batch);
  assert.deepEqual(PIPELINE_DEFAULT_BATCH, { pages: 5, maxCalls: 12, consecutiveFailures: 2, dailyCap: 60 });
  assert.deepEqual(defaults.writers.dsh.peak, [
    { days: [1, 2, 3, 4, 5], start: '09:00', end: '12:00' },
    { days: [1, 2, 3, 4, 5], start: '14:00', end: '18:00' },
  ]);
  assert.deepEqual(defaults.writers.mcode.peak, []);
  assert.equal(defaults.writers.dsh.timezone, 'Asia/Shanghai');
  assert.equal(defaults.holidays.length, 62);
  assert.ok(defaults.holidays.includes('2026-01-01') && defaults.holidays.includes('2026-10-07') && defaults.holidays.includes('2027-01-01') && defaults.holidays.includes('2027-10-07'));
  assert.equal(defaults.holidays.length, PIPELINE_DEFAULT_HOLIDAYS.length);
  // 「恢复 DeepSeek 官方模板」：只改 dsh 峰段（与时区）；mcode、批次参数与用户自定义的全局节假日都保留
  const edited = cloneScheduleConfig(schedule);
  edited.writers.mcode.peak = [{ days: [6, 7], start: '10:00', end: '12:00' }];
  edited.batch.pages = 9;
  edited.holidays = ['2026-01-01'];
  edited.writers.dsh.peak = [{ days: [2], start: '09:00', end: '10:00' }];
  const restored = scheduleDshTemplate(edited);
  assert.deepEqual(restored.writers.dsh.peak, PIPELINE_DEFAULT_PEAK_DSH.map(s => ({ days: [...s.days], start: s.start, end: s.end })));
  assert.equal(restored.writers.dsh.timezone, 'Asia/Shanghai');
  assert.deepEqual(restored.holidays, ['2026-01-01'], '恢复 DeepSeek 官方模板不得抹掉用户自定义的全局节假日');
  assert.deepEqual(restored.writers.mcode.peak, [{ days: [6, 7], start: '10:00', end: '12:00' }]);
  assert.equal(restored.batch.pages, 9);
  // index.html 接线：设置页走模块常量与渲染函数，不新增端点字面量
  assert.match(SHELL_HTML, /renderScheduleBody\(/);
  assert.match(SHELL_HTML, /PIPELINE_SCHEDULE_ENDPOINT/);
  assert.match(SHELL_HTML, /data-schedule-save/);
  assert.equal(SHELL_HTML.includes("'api/pipeline"), false);
});

test('index.html 行为: 生成时段表单读回草稿并发 PUT api/pipeline/schedule（断请求体）；校验失败显示服务端人话错误', async () => {
  const root = { id: 'schedule-section' };
  const row = {
    days: [
      { value: '1', checked: true }, { value: '2', checked: false }, { value: '3', checked: true }, { value: '4', checked: false },
      { value: '5', checked: true }, { value: '6', checked: false }, { value: '7', checked: false },
    ],
    start: { value: '08:30' }, end: { value: '11:45' },
  };
  const holidayRows = [{ dataset: { date: '2026-01-01' } }, { dataset: { date: '2026-02-17' } }];
  const batchEls = [
    { dataset: { scheduleBatch: 'pages' }, value: '8' },
    { dataset: { scheduleBatch: 'maxCalls' }, value: '20' },
    { dataset: { scheduleBatch: 'consecutiveFailures' }, value: '3' },
    { dataset: { scheduleBatch: 'dailyCap' }, value: '0' },
  ];
  const makeScheduleHarness = function (fetchStub) {
    const msgs = [];
    const saveBtn = { disabled: false, textContent: '保存' };
    const counts = { refresh: 0, render: 0 };
    const $ = function (sel, scope) {
      if (sel === '#schedule-section') return root;
      if (sel === '[data-schedule-save]') return saveBtn;
      if (scope === row) {
        if (sel === '[data-schedule-start]') return row.start;
        if (sel === '[data-schedule-end]') return row.end;
      }
      return null;
    };
    const $$ = function (sel, scope) {
      if (scope === root) {
        if (sel === '[data-schedule-peak-row]') return [row];
        if (sel === '[data-schedule-holiday-row]') return holidayRows;
        if (sel === '[data-schedule-batch]') return batchEls;
      }
      if (scope === row && sel === '[data-schedule-day]') return row.days;
      return [];
    };
    const factory = new Function(
      'SCHEDULE_DRAFT', 'pipelineDefaultSchedule', 'scheduleActiveWriter', '$', '$$', 'BASE', 'PIPELINE_SCHEDULE_ENDPOINT',
      'fetch', 'scheduleMessage', 'CURRENT_KEY', 'renderConfig', 'loadPipelineStatus', 'cloneScheduleConfig', 'counts',
      [
        'let SCHEDULE = null;',
        'let SCHEDULE_ERROR = null;',
        'let SCHEDULE_MSG = null;',
        sliceShellFn('function readScheduleDom'),
        sliceShellFn('async function saveScheduleConfig'),
        'return { readScheduleDom, saveScheduleConfig, getSchedule: () => SCHEDULE, getDraft: () => SCHEDULE_DRAFT, getMsg: () => SCHEDULE_MSG };',
      ].join('\n'),
    );
    const h = factory(
      cloneScheduleConfig(pipelineDefaultSchedule()), pipelineDefaultSchedule, function () { return 'dsh'; }, $, $$, '/', PIPELINE_SCHEDULE_ENDPOINT,
      fetchStub, function (text, isError) { msgs.push({ text: text, isError: isError }); }, 'home',
      function () { counts.render += 1; }, async function () { counts.refresh += 1; }, cloneScheduleConfig, counts,
    );
    return { h: h, msgs: msgs, saveBtn: saveBtn, counts: counts };
  };

  const expectedBody = {
    version: 1,
    writers: {
      dsh: { peak: [{ days: [1, 3, 5], start: '08:30', end: '11:45' }], timezone: 'Asia/Shanghai' },
      mcode: { peak: [], timezone: 'Asia/Shanghai' },
    },
    holidays: ['2026-01-01', '2026-02-17'],
    batch: { pages: 8, maxCalls: 20, consecutiveFailures: 3, dailyCap: 0 },
  };
  const requests = [];
  const okFetch = async function (url, init) {
    requests.push({ url: url, init: init });
    return { ok: true, status: 200, json: async function () { return { ok: true, schedule: JSON.parse(init.body) }; } };
  };
  const okRun = makeScheduleHarness(okFetch);
  assert.deepEqual(okRun.h.readScheduleDom(), expectedBody, '表单草稿 = 当前写手峰段 + 节假日 + 批次参数');
  await okRun.h.saveScheduleConfig();
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, '/api/pipeline/schedule');
  assert.equal(requests[0].init.method, 'PUT');
  assert.match(requests[0].init.headers['content-type'], /application\/json/);
  assert.deepEqual(JSON.parse(requests[0].init.body), expectedBody, 'PUT 请求体 = 完整 schedule 配置');
  assert.equal(okRun.counts.refresh, 1, '保存成功后刷新流水线状态');
  assert.ok(okRun.h.getSchedule());
  assert.equal(okRun.h.getMsg().isError, false);
  assert.match(okRun.h.getMsg().text, /已保存/);

  // 服务端校验失败（400 + 人话 error）：显示服务端错误原文、恢复按钮、不刷新状态
  const humanError = 'writers.dsh.peak[0] 的 start 必须早于 end（收到 12:00–09:00；本版不支持跨夜时段）';
  const badFetch = async function () { return { ok: false, status: 400, json: async function () { return { error: humanError }; } }; };
  const badRun = makeScheduleHarness(badFetch);
  await badRun.h.saveScheduleConfig();
  assert.equal(badRun.counts.refresh, 0);
  const lastMsg = badRun.msgs[badRun.msgs.length - 1];
  assert.equal(lastMsg.isError, true);
  assert.ok(lastMsg.text.includes(humanError), '必须显示服务端人话错误原文');
  assert.equal(badRun.saveBtn.disabled, false);
  assert.equal(badRun.saveBtn.textContent, '保存');
});

test('index.html 行为: loadPipelineStatus 自带超时（AbortController）——挂起的 fetch 到点 abort、写 PIPELINE_ERROR、复位 INFLIGHT 后后续轮询可继续', async () => {
  assert.match(SHELL_HTML, /const PIPELINE_STATUS_TIMEOUT_MS = 10000;/);
  const makeLoadHarness = function (timeoutMs) {
    const calls = { render: 0, fetch: 0, signals: [] };
    let impl = null;
    const factory = new Function(
      'fetchJson', 'BASE', 'PIPELINE_ENDPOINT', 'PIPELINE_STATUS_TIMEOUT_MS', 'calls',
      [
        'let PIPELINE_STATUS = null;',
        'let PIPELINE_ERROR = null;',
        'let PIPELINE_RESULT = null;',
        'let PIPELINE_RESULT_SEEN_ID = null;',
        'let PIPELINE_INFLIGHT = false;',
        sliceShellFn('function readPipelineBatchResult'),
        'function renderPipelineCardNow() { calls.render += 1; }',
        sliceShellFn('async function loadPipelineStatus'),
        'return { load: loadPipelineStatus, state: () => ({ status: PIPELINE_STATUS, error: PIPELINE_ERROR, inflight: PIPELINE_INFLIGHT }) };',
      ].join('\n'),
    );
    const fetchJsonStub = function (url, init) {
      calls.fetch += 1;
      calls.signals.push(init && init.signal);
      return impl(url, init);
    };
    return {
      h: factory(fetchJsonStub, '', PIPELINE_ENDPOINT, timeoutMs, calls),
      calls: calls,
      setImpl: function (fn) { impl = fn; },
    };
  };

  const hanging = makeLoadHarness(25);
  // 假 fetch 永不回包（连 abort 都不理）：靠自带超时 race 也能收尾，不能把轮询卡死。
  hanging.setImpl(function () { return new Promise(function () {}); });
  const first = hanging.h.load();
  await new Promise(function (done) { setTimeout(done, 70); });
  await first;
  let st = hanging.h.state();
  assert.equal(st.inflight, false, '超时后必须复位 PIPELINE_INFLIGHT');
  assert.equal(st.status, null);
  assert.match(st.error, /超时/, '超时错误写入 PIPELINE_ERROR');
  assert.equal(hanging.calls.signals[0].aborted, true, '到点必须 abort 挂起的请求');
  assert.ok(hanging.calls.render >= 1, '超时后要重渲染卡片显示读取失败');
  assert.match(renderPipelineCard(pipelineStatusFixture(), { error: st.error }), /读取流水线状态失败：[\s\S]*超时/);

  // 后续轮询能继续：换回正常 fetch → 状态读入、错误清空、INFLIGHT 再次复位。
  hanging.setImpl(async function () { return pipelineStatusFixture(); });
  await hanging.h.load();
  st = hanging.h.state();
  assert.equal(st.inflight, false);
  assert.ok(st.status && st.status.nextStep === 'map', '超时后下一次轮询必须能继续并读入新状态');
  assert.equal(st.error, null, '成功读取后清空 PIPELINE_ERROR');
  assert.equal(hanging.calls.fetch, 2);
});

test('index.html 行为: 生成时段 wireSchedule 绑定的保存按钮真的 PUT api/pipeline/schedule（读回根 #schedule-section 的表单）；「恢复 DeepSeek 官方模板」保留自定义节假日', async () => {
  // 渲染根 id 与 index.html 选择器一致（原缺陷：渲染 id="schedule" → wireSchedule 立刻 return → 保存无事件）。
  const rendered = renderScheduleSection(cloneScheduleConfig(pipelineDefaultSchedule()), { writer: 'dsh' });
  assert.match(rendered, /<section class="sec" id="schedule-section" data-schedule-section>/);
  assert.match(rendered, /data-schedule-save[^>]*>保存</);
  assert.match(rendered, /data-schedule-holiday-add[^>]*>添加日期</);
  assert.equal((SHELL_HTML.match(/\$\('#schedule-section'\)/g) || []).length, 2, 'readScheduleDom 与 wireSchedule 都必须查 #schedule-section');
  assert.equal(SHELL_HTML.includes("$('#schedule')"), false, '不得再查不存在的 #schedule');

  const root = { id: 'schedule-section', oninput: null, onchange: null };
  const row = {
    days: [
      { value: '1', checked: true }, { value: '2', checked: false }, { value: '3', checked: true }, { value: '4', checked: false },
      { value: '5', checked: true }, { value: '6', checked: false }, { value: '7', checked: false },
    ],
    start: { value: '08:30' }, end: { value: '11:45' },
  };
  const holidayRows = [{ dataset: { date: '2026-01-01' } }, { dataset: { date: '2026-12-31' } }];
  const batchEls = [
    { dataset: { scheduleBatch: 'pages' }, value: '8' },
    { dataset: { scheduleBatch: 'maxCalls' }, value: '20' },
    { dataset: { scheduleBatch: 'consecutiveFailures' }, value: '3' },
    { dataset: { scheduleBatch: 'dailyCap' }, value: '0' },
  ];
  const saveBtn = { disabled: false, textContent: '保存', onclick: null };
  const templateBtn = { onclick: null };
  const resetBtn = { onclick: null };
  const addPeakBtn = { onclick: null };
  const peakDelBtn = { dataset: { schedulePeakDel: '0' }, onclick: null };
  const holidayAddBtn = { onclick: null };
  const holidayInput = { value: '2026-05-01' };
  const holidayDelBtn = { dataset: { scheduleHolidayDel: '1' }, onclick: null };
  const writerBtns = [
    { dataset: { scheduleWriter: 'dsh' }, onclick: null },
    { dataset: { scheduleWriter: 'mcode' }, onclick: null },
  ];
  const bodyHost = { innerHTML: '' };
  const msgEl = { textContent: '', style: {} };
  const counts = { refresh: 0, render: 0 };
  const requests = [];
  const fetchStub = async function (url, init) {
    requests.push({ url: url, init: init });
    return { ok: true, status: 200, json: async function () { return { ok: true, schedule: JSON.parse(init.body) }; } };
  };
  const $ = function (sel, scope) {
    if (sel === '#schedule-section') return root;
    if (sel === '#schedule-body') return bodyHost;
    if (sel === '[data-schedule-save]') return saveBtn;
    if (sel === '[data-schedule-msg]') return msgEl;
    if (sel === '[data-schedule-template]') return templateBtn;
    if (sel === '[data-schedule-reset]') return resetBtn;
    if (sel === '[data-schedule-holiday-add]' && scope === root) return holidayAddBtn;
    if (sel === '[data-schedule-holiday-input]' && scope === root) return holidayInput;
    if (scope === row) {
      if (sel === '[data-schedule-start]') return row.start;
      if (sel === '[data-schedule-end]') return row.end;
    }
    return null;
  };
  const $$ = function (sel, scope) {
    if (scope === root) {
      if (sel === '[data-schedule-peak-row]') return [row];
      if (sel === '[data-schedule-holiday-row]') return holidayRows;
      if (sel === '[data-schedule-batch]') return batchEls;
      if (sel === '[data-schedule-writer]') return writerBtns;
      if (sel === '[data-schedule-add-peak]') return [addPeakBtn];
      if (sel === '[data-schedule-peak-del]') return [peakDelBtn];
      if (sel === '[data-schedule-holiday-del]') return [holidayDelBtn];
    }
    if (scope === row && sel === '[data-schedule-day]') return row.days;
    return [];
  };
  const initialDraft = cloneScheduleConfig(pipelineDefaultSchedule());
  initialDraft.writers.dsh.peak = [{ days: [1, 3, 5], start: '08:30', end: '11:45' }];
  initialDraft.holidays = ['2026-01-01', '2026-12-31'];
  initialDraft.batch = { pages: 8, maxCalls: 20, consecutiveFailures: 3, dailyCap: 0 };
  const factory = new Function(
    'SCHEDULE_DRAFT', 'pipelineDefaultSchedule', 'cloneScheduleConfig', 'scheduleDshTemplate', 'renderScheduleBody', '$', '$$',
    'BASE', 'PIPELINE_SCHEDULE_ENDPOINT', 'fetch', 'CURRENT_KEY', 'renderConfig', 'loadPipelineStatus', 'counts',
    [
      'let SCHEDULE = null;',
      'let SCHEDULE_ERROR = null;',
      'let SCHEDULE_MSG = null;',
      'let SCHEDULE_WRITER = null;',
      sliceShellFn('function scheduleActiveWriter'),
      sliceShellFn('function scheduleMessage'),
      sliceShellFn('function rerenderScheduleBody'),
      sliceShellFn('function readScheduleDom'),
      sliceShellFn('function scheduleSetDraft'),
      sliceShellFn('async function saveScheduleConfig'),
      sliceShellFn('function wireSchedule'),
      'return { wireSchedule, readScheduleDom, getDraft: () => SCHEDULE_DRAFT, getMsg: () => SCHEDULE_MSG, getSchedule: () => SCHEDULE };',
    ].join('\n'),
  );
  const h = factory(
    initialDraft, pipelineDefaultSchedule, cloneScheduleConfig, scheduleDshTemplate, renderScheduleBody, $, $$,
    '/', PIPELINE_SCHEDULE_ENDPOINT, fetchStub, 'config',
    function () { counts.render += 1; }, async function () { counts.refresh += 1; }, counts,
  );

  // wireSchedule 必须在根上找到 save/template/reset 等控件并真正绑定。
  h.wireSchedule();
  assert.equal(typeof root.oninput, 'function', '根 oninput 必须绑定（草稿同步）');
  assert.equal(typeof root.onchange, 'function', '根 onchange 必须绑定');
  assert.equal(typeof saveBtn.onclick, 'function', 'data-schedule-save 必须绑定保存处理');
  assert.equal(typeof templateBtn.onclick, 'function', 'data-schedule-template 必须绑定模板处理');
  assert.equal(typeof resetBtn.onclick, 'function', 'data-schedule-reset 必须绑定恢复默认');
  assert.equal(typeof addPeakBtn.onclick, 'function', 'data-schedule-add-peak 必须绑定');
  assert.equal(typeof holidayAddBtn.onclick, 'function', 'data-schedule-holiday-add 必须绑定');
  assert.equal(typeof writerBtns[1].onclick, 'function', '写手切换按钮必须绑定');

  // 表单编辑经根 oninput 同步进草稿。
  batchEls[0].value = '7';
  root.oninput();
  assert.equal(h.getDraft().batch.pages, 7, '根 oninput 后草稿必须读回 DOM 修改');

  // 点保存 → 真的发 PUT api/pipeline/schedule，请求体来自 readScheduleDom 读回的草稿。
  const saveResult = saveBtn.onclick();
  assert.equal(typeof saveResult.then, 'function');
  await saveResult;
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, '/api/pipeline/schedule');
  assert.equal(requests[0].init.method, 'PUT');
  assert.match(requests[0].init.headers['content-type'], /application\/json/);
  const sent = JSON.parse(requests[0].init.body);
  assert.deepEqual(sent.writers.dsh.peak, [{ days: [1, 3, 5], start: '08:30', end: '11:45' }]);
  assert.deepEqual(sent.holidays, ['2026-01-01', '2026-12-31']);
  assert.deepEqual(sent.batch, { pages: 7, maxCalls: 20, consecutiveFailures: 3, dailyCap: 0 });
  assert.equal(counts.refresh, 1, '保存成功后刷新流水线状态');
  assert.match(h.getMsg().text, /已保存/);

  // 自定义全局节假日 → 点「恢复 DeepSeek 官方模板」→ 只重置 dsh 峰段，节假日保持自定义。
  templateBtn.onclick();
  assert.deepEqual(h.getDraft().holidays, ['2026-01-01', '2026-12-31'], '模板按钮不得改写全局节假日');
  assert.deepEqual(h.getDraft().writers.dsh.peak, PIPELINE_DEFAULT_PEAK_DSH.map(s => ({ days: [...s.days], start: s.start, end: s.end })));
  assert.match(h.getMsg().text, /节假日表保持不动/);

  // 「恢复默认」仍会把全部（含节假日）改回初始值。
  resetBtn.onclick();
  assert.equal(h.getDraft().holidays.length, PIPELINE_DEFAULT_HOLIDAYS.length, '恢复默认仍应重置节假日到内置默认');
});

test('index.html 行为: #ask 自动展开既有「问一句」面板；「让写手回答」按钮与 data-ask-* 仍在', () => {
  // 既有 ask 面板不丢：按钮文案、data-ask-* 选择器、渲染函数、hashchange 路由
  assert.match(SHELL_HTML, /id="ask-ai"[^>]*>让写手回答（会调用写手 1 次）</);
  assert.match(SHELL_HTML, /class="ask-panel hidden" id="ask-panel"/);
  assert.match(SHELL_HTML, /id="ask-ai"/);
  assert.match(SHELL_HTML, /renderAskHits\(/);
  assert.match(SHELL_HTML, /renderAskAnswer\(/);
  assert.match(SHELL_HTML, /data-ask-go/);
  assert.match(SHELL_HTML, /ASK_AI_BUTTON_LABEL/);
  assert.match(SHELL_HTML, /window\.addEventListener\('hashchange', route\)/);

  const makeRouteHarness = function (hash, view) {
    const classes = new Set(['hidden']);
    let focused = 0;
    let rendered = 0;
    const tabs = [];
    const panel = {
      classList: {
        toggle: function (name, force) {
          if (force === undefined) { if (classes.has(name)) classes.delete(name); else classes.add(name); }
          else if (force) classes.add(name); else classes.delete(name);
        },
        contains: function (name) { return classes.has(name); },
      },
    };
    const q = { focus: function () { focused += 1; }, select: function () {} };
    const documentStub = {
      body: { dataset: view ? { view: view } : {} },
      querySelector: function (sel) { if (sel === '#ask-panel') return panel; if (sel === '#ask-q') return q; return null; },
    };
    const factory = new Function(
      'currentHash', 'document', '$', 'renderHome', 'syncTabs',
      [sliceShellFn('function setAskOpen'), sliceShellFn('function route'), 'return route;'].join('\n'),
    );
    const routeFn = factory(function () { return hash; }, documentStub, function (sel) { return documentStub.querySelector(sel); },
      function () { rendered += 1; }, function (a, b) { tabs.push([a, b]); });
    return {
      route: routeFn, panel: panel, classes: classes,
      stats: function () { return { focused: focused, rendered: rendered, tabs: tabs }; },
    };
  };

  // hashchange 变成 #ask：展开既有面板（移除 hidden、焦点给输入框），保留当前页面不重渲染
  const fromHome = makeRouteHarness('ask', 'home');
  fromHome.route();
  assert.equal(fromHome.classes.has('hidden'), false, '#ask 应展开问一句面板');
  assert.equal(fromHome.stats().focused, 1);
  assert.equal(fromHome.stats().rendered, 0, '已有页面时不重渲染');

  // 页面加载就是 #ask：先铺首页，再展开面板（不把 ask 当页面 key 渲染不存在的页面）
  const initial = makeRouteHarness('ask', null);
  initial.route();
  assert.deepEqual(initial.stats().tabs, [['home', 'home']]);
  assert.equal(initial.stats().rendered, 1);
  assert.equal(initial.classes.has('hidden'), false);

  // 从设置页切到 #ask：面板展开，不重渲染设置页
  const fromConfig = makeRouteHarness('ask', 'config');
  fromConfig.route();
  assert.equal(fromConfig.stats().rendered, 0);
  assert.equal(fromConfig.classes.has('hidden'), false);
});

test('生成时段：节假日联网更新按钮 + 上次更新元数据（renderScheduleBody）', () => {
  assert.equal(PIPELINE_HOLIDAY_META_ENDPOINT, 'api/pipeline/holidays');
  assert.equal(PIPELINE_HOLIDAY_REFRESH_ENDPOINT, 'api/pipeline/holidays/refresh');
  const noMeta = renderScheduleBody(undefined, { writer: 'dsh' });
  assert.match(noMeta, /data-schedule-holiday-refresh[^>]*>联网更新节假日</);
  assert.match(noMeta, /data-schedule-holiday-meta[^>]*>尚未联网更新过/);
  const withMeta = renderScheduleBody(undefined, {
    writer: 'dsh',
    holidayFeed: { lastSuccessAt: '2026-12-16T00:00:00.000Z', years: [2026, 2027], holidayCount: 33 },
  });
  assert.match(withMeta, /data-schedule-holiday-meta[^>]*>上次联网更新：/);
  assert.match(withMeta, /已抓 2026、2027 年/);
  assert.match(withMeta, /表内共 33 天/);
});

test('index.html 接线：节假日联网更新按钮走 POST 并刷新配置；配置页读元数据端点', () => {
  const html = String(SHELL_HTML);
  assert.match(html, /data-schedule-holiday-refresh/);
  assert.match(html, /PIPELINE_HOLIDAY_REFRESH_ENDPOINT/);
  assert.match(html, /PIPELINE_HOLIDAY_META_ENDPOINT/);
  assert.match(html, /holidayFeed/);
});

