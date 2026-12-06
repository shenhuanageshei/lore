// test/home.test.js —— 首页五屏（HOME.md 渲染 + 屏 4 决策挑选 + 壳的 buildHomeModel 五屏模型）
// 依据：设计规格 §11 / 实施计划 §7.3（五屏顺序 / 屏 3 扇入前 3 / 屏 4 打分公式 / 统计数字在最后）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  DECISION_FIFTH_MARGIN, HOME_STATUS_TOKEN, decisionScore, defaultHomePage, finalizeHomeText,
  homeMarkdownStats, keyModulesOfLayer, renderHomeFromMap, selectDecisions,
} from '../lib/home.js';
import { writeHomeMarkdown } from '../lib/sync.js';
import {
  buildHomeModel, renderHomeHero, renderHomeIntro, renderHomeFlows, renderHomeArchitecture,
  renderHomeDecisions, renderHomeMechanism, renderHomeStaleBanner, renderHomeTiles,
} from '../site/shell.mjs';

const sampleMap = {
  version: 1,
  generated: { at: '2026-12-04T00:00:00.000Z', sha: null, extractor: 'builtin-1' },
  modules: [
    { id: 'lib/cli.js', sources: ['lib/cli.js'], layer: 0, layerName: '入口层', depth: 0, fanIn: 0, fanOut: 2, upstream: [], downstream: ['lib/journal.js'], entryScore: 6, reasons: [] },
    { id: 'lib/run.js', sources: ['lib/run.js'], layer: 0, layerName: '入口层', depth: 0, fanIn: 0, fanOut: 1, upstream: [], downstream: ['lib/journal.js'], entryScore: 2, reasons: [] },
    { id: 'lib/journal.js', sources: ['lib/journal.js'], layer: 1, layerName: '编排层', depth: 1, fanIn: 3, fanOut: 0, upstream: ['lib/cli.js'], downstream: [], entryScore: 1, reasons: [] },
    { id: 'lib/hook.js', sources: ['lib/hook.js'], layer: 1, layerName: '编排层', depth: 1, fanIn: 1, fanOut: 1, upstream: [], downstream: ['lib/journal.js'], entryScore: 1, reasons: [] },
    { id: 'lib/fold.js', sources: ['lib/fold.js'], layer: 2, layerName: '基础层', depth: 2, fanIn: 4, fanOut: 0, upstream: ['lib/journal.js'], downstream: [], entryScore: 0, reasons: [] },
  ],
  edges: [
    { from: 'lib/cli.js', to: 'lib/journal.js', kind: 'import', evidence: ['import @ lib/cli.js'] },
    { from: 'lib/run.js', to: 'lib/journal.js', kind: 'import', evidence: ['import @ lib/run.js'] },
    { from: 'lib/hook.js', to: 'lib/journal.js', kind: 'import', evidence: ['import @ lib/hook.js'] },
    { from: 'lib/journal.js', to: 'lib/fold.js', kind: 'import', evidence: ['import @ lib/journal.js'] },
  ],
  entryPoints: [{ module: 'lib/cli.js', score: 6, reasons: ['文件名命中入口词'] }],
  tour: [
    { step: 1, module: 'lib/cli.js', why: '入口层 · 扇入 0 · 从这里顺着依赖读' },
    { step: 2, module: 'lib/journal.js', why: '编排层 · 扇入 3 · 第 2 层' },
  ],
  unresolved: [{ file: 'lib/cli.js', specifier: './missing.js', reason: '找不到对应文件' }],
};

const HOME_DATA = {
  segments: {
    oneLiner: '把代码变成能读的活文档',
    painPoint: '新人读仓库时不知道从哪开始，也不知道为什么这么设计。',
    users: ['第一次读这个仓库的人', '维护它的开发者'],
    userFlow: [
      { title: '打开首页', desc: '先看一句话定位与痛点。' },
      { title: '读前 3 步', desc: '顺着阅读路线建立全局印象。' },
      { title: '点模块', desc: '看它用谁、谁用它。' },
      { title: '查决策', desc: '需要「为什么」时看决策史。' },
    ],
    dataFlow: [
      { title: '提交', desc: '一次 commit 触发决策捕获。' },
      { title: '记账本', desc: '决策原子追加进 journal。' },
      { title: '画地图', desc: '扫描源码算模块与依赖。' },
      { title: 'AI 写四段', desc: '每个模块只写四小段人话。' },
    ],
  },
  selectedDecisions: {
    items: [{ title: '选 X 弃 Y', why: '因为更简单。', anchor: 'f @ lib/x.js' }],
    total: 1,
    note: '合格决策只有 1 条（需要 why + 锚点）',
  },
  writer: { backend: 'mcode', requested: 'm', actual: 'm', replaced: false },
  stale: false,
  staleReason: [],
};

test('renderHomeFromMap：五屏顺序固定，统计数字在最后（首屏无统计）', () => {
  const md = renderHomeFromMap({ title: 'lore', map: sampleMap, axisPages: { component: [{ id: 'lib/cli.js' }] }, homeData: HOME_DATA });
  const at = (s) => md.indexOf(s);
  assert.ok(at('## 1 这是什么') > 0);
  assert.ok(at('## 2 业务图') > at('## 1 这是什么'));
  assert.ok(at('## 3 整体架构') > at('## 2 业务图'));
  assert.ok(at('## 4 为什么这么设计') > at('## 3 整体架构'));
  assert.ok(at('## 5 怎么达成的') > at('## 4 为什么这么设计'));
  assert.ok(at('### 统计数字') > at('## 5 怎么达成的'));
  // 首屏（第 1、2 屏）不出现任何「模块 `N` / 页」统计
  const head = md.slice(0, at('## 3 整体架构'));
  assert.doesNotMatch(head, /- 模块 `\d+`/);
  assert.doesNotMatch(head, /依赖边 `\d+`/);
  // 统计在最后一段，且与壳同口径（页面 / 模块 / 路线步数；术语数需要 glossary，这里没有）
  assert.match(md.slice(at('### 统计数字')), /- 页面 `1`/);
  assert.match(md.slice(at('### 统计数字')), /- 模块 `5`/);
  assert.match(md.slice(at('### 统计数字')), /- 路线步数 `2`/);
  assert.doesNotMatch(md.slice(at('### 统计数字')), /- 依赖边/);
  // 一句话定位进正文（不是 title 占位 token）
  assert.match(md, /\*\*把代码变成能读的活文档\*\*/);
  assert.match(md, /解决谁的什么痛点：新人读仓库时/);
});

test('homeMarkdownStats：与壳的统计口径一致（页面 / 模块 / 路线步数 / 术语数）', () => {
  assert.deepEqual(
    homeMarkdownStats({ map: sampleMap, axisPages: { component: [{ id: 'a' }, { id: 'b' }] }, termCount: 7 }),
    { 页面: 2, 模块: 5, 路线步数: 2, 术语: 7 },
  );
  // 没有 axisPages.component → 页面数按模块数兜底；术语数未知 → 不出现（不编造 0）
  assert.deepEqual(homeMarkdownStats({ map: sampleMap, axisPages: {} }), { 页面: 5, 模块: 5, 路线步数: 2 });
  assert.deepEqual(homeMarkdownStats({ map: null }), { 页面: 0, 模块: 0, 路线步数: 0 });
});

test('writeHomeMarkdown：HOME.md 第五屏统计含页数/路线步数/术语数（与壳同口径）', () => {
  const root = mkdtempSync(join(tmpdir(), 'lore-home-stats-'));
  const lore = join(root, '.lore');
  try {
    mkdirSync(join(lore, 'wiki'), { recursive: true });
    mkdirSync(join(lore, '.state'), { recursive: true });
    writeFileSync(join(lore, 'map.json'), JSON.stringify(sampleMap));
    writeFileSync(join(lore, 'glossary.json'), JSON.stringify({
      version: 1, terms: [{ term: '原子' }, { term: '决策史' }, { term: '锚点' }],
    }));
    writeFileSync(join(lore, 'wiki', '.home.json'), JSON.stringify(HOME_DATA));
    // writeHomeMarkdown 会盖 code_sha（gitCurrentSha 要求真 repo + 至少一个 commit）。
    execFileSync('git', ['init', '-q'], { cwd: root });
    execFileSync('git', ['config', 'user.email', 't@t'], { cwd: root });
    execFileSync('git', ['config', 'user.name', 't'], { cwd: root });
    execFileSync('git', ['add', '.'], { cwd: root });
    execFileSync('git', ['commit', '-qm', 'init'], { cwd: root });
    const mdPath = writeHomeMarkdown(lore, new Date('2026-12-07T00:00:00Z'), { warn: () => {} });
    const md = readFileSync(mdPath, 'utf8');
    const stats = md.slice(md.indexOf('### 统计数字'));
    assert.match(stats, /- 页面 `5`/);
    assert.match(stats, /- 模块 `5`/);
    assert.match(stats, /- 路线步数 `2`/);
    assert.match(stats, /- 术语 `3`/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('renderHomeFromMap：两块流程各 4–6 步、屏 3 每层扇入前 3、屏 4 带 why/锚点', () => {
  const md = renderHomeFromMap({ title: 'lore', map: sampleMap, axisPages: {}, homeData: HOME_DATA });
  assert.match(md, /### 用户视角/);
  assert.match(md, /### 数据视角/);
  assert.equal((md.match(/^\d+\. \*\*/gm) ?? []).length >= 8, true, '两块流程各 4 步以上');
  // 屏 3：入口层 2 个模块 → 全列；编排层排序按扇入（journal 3 > hook 1）
  assert.match(md, /### 入口层（共 2 个模块 · 通常是发起命令、对外接口）/);
  const arch = md.slice(md.indexOf('## 3 整体架构'), md.indexOf('## 4 为什么这么设计'));
  assert.ok(arch.indexOf('lib/journal.js') < arch.indexOf('lib/hook.js'), '每层按扇入降序');
  // 屏 4：标题 + why 首句 + 锚点；合格不足 3 条时明说
  assert.ok(md.includes('**选 X 弃 Y** — 因为更简单。（f @ lib/x.js）'));
  assert.ok(md.includes('合格决策只有 1 条（需要 why + 锚点）'));
});

test('renderHomeFromMap：没有 AI 段时明确写「还没生成」，不编造、不留空', () => {
  const md = renderHomeFromMap({ title: 'x', map: { modules: [], tour: [], edges: [], entryPoints: [], unresolved: [] }, axisPages: {} });
  assert.match(md, /还没有地图/);
  assert.match(md, /首页 AI 段还没生成/);
  assert.match(md, /还没有用户视角流程/);
  assert.match(md, /## 5 怎么达成的/);          // 确定性内容照常
  assert.match(md, /- 模块 `0`/);
  assert.ok(md.includes(HOME_STATUS_TOKEN));
});

test('renderHomeFromMap：确定性回退不输出被截断的英文半句，并明说 AI 段未生成', () => {
  const BT = String.fromCharCode(96);
  // 实测真实形态：本仓库 package.json 的 description 是英文，旧回退把它 clip 成 60 字半句
  // （.lore/wiki/.home.json 里的 fallback oneLiner 就是 "Repo living-docs / … — capture → sy"）。
  const fallbackData = {
    ...HOME_DATA,
    fallback: true,
    segments: {
      ...HOME_DATA.segments,
      oneLiner: 'Repo living-docs / decision-history framework — capture → sy',
      painPoint: '代码会变，但为什么这么做总在流失。',
    },
  };
  const md = renderHomeFromMap({ title: 'lore', map: sampleMap, axisPages: {}, homeData: fallbackData });
  assert.match(md, /\*\*本仓库的活文档/);
  assert.doesNotMatch(md, /Repo living-docs/);
  assert.ok(md.includes('AI 段未生成（跑 ' + BT + 'lore home' + BT + ' 生成）'), md);
  // AI 段（fallback:false）原样渲染：不改写，也不打「未生成」
  const aiMd = renderHomeFromMap({ title: 'lore', map: sampleMap, axisPages: {}, homeData: HOME_DATA });
  assert.match(aiMd, /\*\*把代码变成能读的活文档\*\*/);
  assert.doesNotMatch(aiMd, /AI 段未生成/);
});

test('renderHomeFromMap：stale 时顶部写过期说明（含变了哪几项）', () => {
  const md = renderHomeFromMap({ title: 'lore', map: sampleMap, axisPages: {}, homeData: { ...HOME_DATA, stale: true, staleReason: ['readme', 'decisions'] } });
  assert.match(md, /首页介绍已过期/);
  assert.ok(md.includes('变了：readme / decisions'));
});

test('selectDecisions：只取 confirmed + 有 why + 有锚点；否决词权重 2；按分排序', () => {
  const atoms = [
    { id: 'a', kind: 'decision', status: 'confirmed', title: '记录一个决定', why: '因为没有否决词。', ts: '2026-01-03T00:00:00Z', refs: { anchors: ['a @ lib/a.js'] } },
    { id: 'b', kind: 'decision', status: 'confirmed', title: '选 B 弃 C', why: '因为 B 更快。第二句不显示。', ts: '2026-01-01T00:00:00Z', refs: { anchors: ['b @ lib/b.js'] } },
    { id: 'c', kind: 'decision', status: 'draft', title: '草稿', why: 'x', refs: { anchors: ['c @ lib/c.js'] } },
    { id: 'd', kind: 'decision', status: 'confirmed', title: '没有 why', refs: { anchors: ['d @ lib/d.js'] } },
    { id: 'e', kind: 'decision', status: 'confirmed', title: '没有锚点', why: 'y', refs: { anchors: [] } },
    { id: 'f', kind: 'rejected', status: 'confirmed', title: '不是 decision', why: 'z', refs: { anchors: ['f @ lib/f.js'] } },
  ];
  const picked = selectDecisions(atoms, {});
  assert.equal(picked.total, 2);
  assert.deepEqual(picked.items.map(i => i.title), ['选 B 弃 C', '记录一个决定']);
  assert.equal(picked.items[0].why, '因为 B 更快。', 'why 取首句');
  assert.equal(picked.items[0].anchor, 'b @ lib/b.js');
  assert.equal(picked.note, '合格决策只有 2 条（需要 why + 锚点）');
  // 打分公式：否决词命中权重 2，足以压过近度分（近度分最大 1）
  const olderVeto = decisionScore({ title: '选 X' }, { rank: 9, total: 10 });
  const newerPlain = decisionScore({ title: '普通标题' }, { rank: 0, total: 10 });
  assert.equal(olderVeto, 0.1 + 2);
  assert.equal(newerPlain, 1);
  assert.ok(olderVeto > newerPlain);
});

test('selectDecisions：3–5 条（第 5 条只在和第 4 条分差 < 0.05 时收）；标题/why 截断', () => {
  const mk = (n, extra = {}) => ({
    id: 'd' + n, kind: 'decision', status: 'confirmed',
    title: '决策标题 ' + n + ' ' + '很长'.repeat(20),
    why: '原因 ' + n + '。第二句',
    ts: '2026-01-' + String(10 + n).padStart(2, '0') + 'T00:00:00Z',
    refs: { anchors: ['f' + n + ' @ lib/x.js'] },
    ...extra,
  });
  const eight = Array.from({ length: 8 }, (_, i) => mk(i));
  const picked = selectDecisions(eight, {});
  assert.ok(picked.items.length >= 3 && picked.items.length <= 5);
  // 8 条同构（无否决词）：近度分依次递减，第 4/5 条分差 = 1/8 = 0.125 ≥ 0.05 → 只收 4 条
  assert.equal(picked.items.length, 4);
  assert.equal([...picked.items[0].title].length, 40);
  assert.ok([...picked.items[0].why].length <= 80);
  // 构造第 4/5 条分差 < 0.05：总数 > 20 时 1/total < 0.05
  const many = Array.from({ length: 30 }, (_, i) => mk(i));
  assert.equal(selectDecisions(many, {}).items.length, 5);
});

test('keyModulesOfLayer：扇入前 3（不足 3 全列），同扇入按 id 稳定', () => {
  const group = { layer: 0, name: '入口层', modules: [
    { id: 'a', fanIn: 1 }, { id: 'b', fanIn: 9 }, { id: 'c', fanIn: 3 }, { id: 'd', fanIn: 9 },
  ] };
  assert.deepEqual(keyModulesOfLayer(group).map(m => m.id), ['b', 'd', 'c']);
  assert.deepEqual(keyModulesOfLayer({ modules: [{ id: 'x', fanIn: 0 }] }).map(m => m.id), ['x']);
});

test('buildHomeModel：五屏模型（intro/flows/architecture/decisions/mechanism+stats），首屏无统计', () => {
  const manifest = { axes: [{ id: 'component', pages: [{ id: 'lib/cli.js', title: 'cli', summary: 's' }] }] };
  const model = buildHomeModel({ map: sampleMap, manifest, glossary: { terms: [{ term: '原子' }] }, home: HOME_DATA });
  assert.deepEqual(Object.keys(model.screens), ['intro', 'flows', 'architecture', 'decisions', 'mechanism']);
  assert.equal(model.screens.intro.oneLiner, HOME_DATA.segments.oneLiner);
  assert.equal(model.screens.intro.source, 'ai');
  assert.equal(model.screens.flows.userFlow.length, 4);
  assert.equal(model.screens.architecture.layers.length, 3);
  assert.equal(model.screens.architecture.layers[1].keyModules[0].id, 'lib/journal.js');  // 扇入 3 第一
  assert.equal(model.screens.decisions.items.length, 1);
  assert.equal(model.screens.mechanism.steps.length, 3);
  assert.equal(model.screens.mechanism.stats.length, 4);        // 统计只在屏 5
  const hero = renderHomeHero(model);
  assert.match(hero, /<div class="hb"><div class="hb-copy">/);
  assert.doesNotMatch(hero, /个模块|个页面|步路线/);
  const intro = renderHomeIntro(model) + renderHomeFlows(model);
  assert.equal(intro.includes('class="tile"'), false, '首屏与业务图不得出现统计块');
  assert.doesNotMatch(intro, /<b>\d+<\/b>/, '首屏不得出现 <b>N</b> 形式的统计数字');
});

test('buildHomeModel：确定性回退标 deterministic；空地图 hero 空态不空白', () => {
  const model = buildHomeModel({ map: null, manifest: { axes: [] }, glossary: null });
  assert.equal(model.empty, true);
  assert.equal(model.screens.intro.oneLiner, null);
  assert.match(renderHomeHero(model), /地图还没算出来/);
  assert.equal(renderHomeMapIncludesUndefined(model), false);
  const fallback = buildHomeModel({ map: sampleMap, manifest: { axes: [] }, home: { ...HOME_DATA, fallback: true } });
  assert.equal(fallback.screens.intro.source, 'deterministic');
  assert.match(renderHomeStaleBanner({ stale: true, staleReason: ['readme'] }), /首页介绍已过期/);
  assert.match(renderHomeStaleBanner({ stale: true, staleReason: ['readme'] }), /现在刷新/);
  assert.equal(renderHomeStaleBanner({ stale: false }), '');
  // 确定性回退也露出横幅（否则生成失败后没有人工重试入口）
  assert.match(renderHomeStaleBanner({ stale: false, home: { fallback: true } }), /首页介绍还没生成/);
  assert.match(renderHomeStaleBanner({ stale: false, home: { fallback: true } }), /现在刷新/);
  assert.equal(renderHomeStaleBanner({ stale: false, home: { fallback: false } }), '');
});

function renderHomeMapIncludesUndefined(model) {
  // 五个渲染函数的公共不变量：不出现 undefined / [object Object] / >null<
  const html = [
    renderHomeHero(model), renderHomeIntro(model), renderHomeFlows(model), renderHomeArchitecture(model),
    renderHomeDecisions(model), renderHomeMechanism(model), renderHomeTiles(model),
  ].join('\n');
  return ['undefined', '[object Object]', '>null<'].some(bad => html.includes(bad));
}

test('五屏渲染：每屏都有可见内容或明确空态（不空白）', () => {
  const model = buildHomeModel({ map: sampleMap, manifest: { axes: [] }, home: HOME_DATA });
  assert.match(renderHomeIntro(model), /一句话定位/);
  assert.match(renderHomeFlows(model), /用户视角/);
  assert.match(renderHomeFlows(model), /数据视角/);
  assert.match(renderHomeArchitecture(model), /依赖深度第 1 层/);
  assert.match(renderHomeArchitecture(model), /为什么这么分层|按依赖深度分层/);
  assert.match(renderHomeDecisions(model), /选 X 弃 Y/);
  assert.match(renderHomeMechanism(model), /现状统计/);
  const empty = buildHomeModel({ map: null, manifest: { axes: [] } });
  assert.match(renderHomeArchitecture(empty), /还没有地图/);
  assert.match(renderHomeFlows(empty), /还没有用户视角流程/);
  assert.match(renderHomeDecisions(empty), /还没有带证据的决策/);
});

test('defaultHomePage / finalizeHomeText：旧契约不变（回退形态仍可用）', () => {
  const md = defaultHomePage({ title: 'lore', axisPages: { component: [{ id: 'lib' }], docs: [{ id: 'pitfalls' }, { id: 'changelog' }] } });
  assert.match(md, /title: Home/);
  assert.match(md, /\{\{LORE_HOME_STATUS\}\}/);
  assert.match(md, /## Understand the project/);
  assert.match(md, /- \[\[lib\]\]/);
  assert.match(defaultHomePage({ title: 'mal', axisPages: {} }), /^# mal$/m);
  assert.doesNotMatch(defaultHomePage({ axisPages: {} }), /\[\[INDEX\]\]/);

  const once = finalizeHomeText('# Home\n\nintro\n\n{{LORE_HOME_STATUS}}\n', '## 状态\n\n- a');
  assert.match(once, /## 状态/);
  assert.doesNotMatch(once, /\{\{LORE_HOME_STATUS\}\}/);
  const twice = finalizeHomeText(once, '## 状态\n\n- b');
  assert.equal((twice.match(/## 状态/g) || []).length, 1);
  assert.match(twice, /- b/);
  assert.doesNotMatch(twice, /- a/);
});
