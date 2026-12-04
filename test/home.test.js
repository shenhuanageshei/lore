// test/home.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  HOME_LEDE_TOKEN, HOME_STATUS_TOKEN, buildHomeStatus, defaultHomePage, finalizeHomeText, renderHomeFromMap,
} from '../lib/home.js';

const sampleMap = {
  version: 1,
  generated: { at: '2026-12-04T00:00:00.000Z', sha: null, extractor: 'builtin-1' },
  modules: [
    { id: 'lib/cli.js', sources: ['lib/cli.js'], layer: 0, layerName: '入口层', depth: 0, fanIn: 0, fanOut: 2, upstream: ['fs'], downstream: ['lib/journal.js'], entryScore: 6, reasons: ['文件名命中入口词'] },
    { id: 'lib/run.js', sources: ['lib/run.js'], layer: 0, layerName: '入口层', depth: 0, fanIn: 0, fanOut: 1, upstream: [], downstream: ['lib/journal.js'], entryScore: 2, reasons: [] },
    { id: 'lib/journal.js', sources: ['lib/journal.js'], layer: 1, layerName: '编排层', depth: 1, fanIn: 3, fanOut: 0, upstream: ['lib/cli.js'], downstream: [], entryScore: 1, reasons: [] },
    { id: 'lib/hook.js', sources: ['lib/hook.js'], layer: 1, layerName: '编排层', depth: 1, fanIn: 0, fanOut: 1, upstream: [], downstream: ['lib/journal.js'], entryScore: 1, reasons: [] },
    { id: 'lib/fold.js', sources: ['lib/fold.js'], layer: 2, layerName: '基础层', depth: 2, fanIn: 4, fanOut: 0, upstream: ['lib/journal.js'], downstream: [], entryScore: 0, reasons: [] },
  ],
  edges: [
    { from: 'lib/cli.js', to: 'lib/journal.js', kind: 'import', evidence: ['import @ lib/cli.js'] },
    { from: 'lib/run.js', to: 'lib/journal.js', kind: 'import', evidence: ['import @ lib/run.js'] },
    { from: 'lib/hook.js', to: 'lib/journal.js', kind: 'import', evidence: ['import @ lib/hook.js'] },
    { from: 'lib/journal.js', to: 'lib/fold.js', kind: 'import', evidence: ['import @ lib/journal.js'] },
  ],
  entryPoints: [
    { module: 'lib/cli.js', score: 6, reasons: ['文件名命中入口词'] },
    { module: 'lib/run.js', score: 2, reasons: [] },
  ],
  tour: [
    { step: 1, module: 'lib/cli.js', why: '入口层 · 扇入 0 · 从这里顺着依赖读' },
    { step: 2, module: 'lib/run.js', why: '入口层 · 扇入 0 · 第 1 层' },
    { step: 3, module: 'lib/journal.js', why: '编排层 · 扇入 3 · 第 2 层' },
    { step: 4, module: 'lib/hook.js', why: '编排层 · 扇入 0 · 第 2 层' },
    { step: 5, module: 'lib/fold.js', why: '基础层 · 扇入 4 · 第 3 层' },
  ],
  unresolved: [{ file: 'lib/cli.js', specifier: './missing.js', reason: '找不到对应文件' }],
};

test('renderHomeFromMap: 路线 5 步 / 三层模块 / 统计数字 / 未解析可见', () => {
  const axisPages = { component: [{ id: 'cli' }, { id: 'journal' }], docs: [{ id: 'pitfalls' }] };
  const md = renderHomeFromMap({ title: 'lore', map: sampleMap, axisPages });

  assert.match(md, /^title: Home$/m);
  assert.match(md, /^# lore$/m);
  assert.ok(md.includes(HOME_LEDE_TOKEN), '一句话定位留给写手（占位 token 必须在）');
  assert.ok(md.includes(HOME_STATUS_TOKEN), '状态哨兵必须保留，finalizeHomeText 才换得进');
  assert.doesNotMatch(md, /^title: 首页$/m);

  // 路线：恰好 5 步，why 原样来自 map
  assert.match(md, /## 路线/);
  assert.equal((md.match(/^\d+\. /gm) ?? []).length, 5);
  assert.ok(md.includes('1. [[cli]] — 入口层 · 扇入 0 · 从这里顺着依赖读'), md);
  assert.ok(md.includes('5. `lib/fold.js` — 基础层 · 扇入 4 · 第 3 层'), md);   // 无同名组件页 → 代码字面量

  // 三层模块：按 layer 分组、带层名与数量；模块能链到 component 页
  assert.match(md, /### 入口层（2）/);
  assert.match(md, /### 编排层（2）/);
  assert.match(md, /### 基础层（1）/);
  assert.ok(md.includes('- [[cli]] · 入口分 `6`'), md);
  assert.ok(md.includes('- `lib/fold.js`'), md);   // 没有同名页 → 退回代码字面量

  // 统计数字
  assert.ok(md.includes('- 模块 `5`'), md);
  assert.ok(md.includes('- 依赖边 `4`'), md);
  assert.ok(md.includes('- 入口 `2`'), md);
  assert.ok(md.includes('- 未解析 `1`'), md);
  assert.ok(md.includes('- 层 `3`'), md);

  // 未解析逐条可见（不静默）
  assert.match(md, /## 未解析的引用/);
  assert.ok(md.includes('`lib/cli.js`'), md);
  assert.ok(md.includes('./missing.js'), md);
  assert.ok(md.includes('找不到对应文件'), md);

  // 文档轴照旧给链接
  assert.ok(md.includes('- [[pitfalls]]'), md);
});

test('renderHomeFromMap: 空地图不崩（无路线 / 无模块时省略空段）', () => {
  const md = renderHomeFromMap({ title: 'x', map: { modules: [], tour: [], edges: [], entryPoints: [], unresolved: [] }, axisPages: {} });
  assert.match(md, /^# x$/m);
  assert.match(md, /## 统计数字/);
  assert.doesNotMatch(md, /## 路线/);                    // 空路线段整段省略（不塞假步骤）
  assert.doesNotMatch(md, /## 未解析的引用/);
});

test('defaultHomePage contains the home status token and required sections', () => {
  const md = defaultHomePage({ title: 'lore', axisPages: { component: [{ id: 'lib' }], docs: [{ id: 'pitfalls' }, { id: 'changelog' }] } });
  assert.match(md, /title: Home/);
  assert.match(md, /\{\{LORE_HOME_STATUS\}\}/);
  assert.match(md, /## Architecture overview/);
  assert.doesNotMatch(md, /## Knowledge flow/);
  assert.doesNotMatch(md, /```mermaid/);
  assert.match(md, /## Understand the project/);
  assert.match(md, /## Debug a problem/);
  assert.match(md, /## Decisions and timeline/);
});

test('defaultHomePage: title renders as the H1 heading', () => {
  assert.match(defaultHomePage({ title: 'mal-analyze-cli', axisPages: {} }), /^# mal-analyze-cli$/m);
});

test('buildHomeStatus renders code, axes, language, and translation counts', () => {
  const md = buildHomeStatus({
    version: '0.4.1',
    codeSha: 'abc1234',
    lastUpdated: '2026-06-06',
    axisPages: {
      component: [{ id: 'lib' }],
      docs: [{ id: 'changelog' }],
    },
    language: { default: 'zh', available: ['zh', 'en'] },
    translationStats: { ready: 2, stale: 1, missing: 3 },
  });
  assert.match(md, /## Status/);
  assert.match(md, /Version: `0.4.1`/);
  assert.match(md, /Code: `abc1234`/);
  assert.match(md, /component 1/);
  assert.match(md, /docs 1/);
  assert.match(md, /Language: `zh` default/);
  assert.match(md, /Translations: `2 ready`/);
});

test('finalizeHomeText replaces the token once and leaves prose intact', () => {
  const out = finalizeHomeText('# Home\n\nintro\n\n{{LORE_HOME_STATUS}}\n', '## Status\n\n- x');
  assert.match(out, /intro/);
  assert.match(out, /## Status/);
  assert.doesNotMatch(out, /\{\{LORE_HOME_STATUS\}\}/);
});

test('finalizeHomeText is idempotent: re-finalize swaps the region, no duplicate Status', () => {
  const once = finalizeHomeText('# Home\n\nintro\n\n{{LORE_HOME_STATUS}}\n', '## Status\n\n- a');
  const twice = finalizeHomeText(once, '## Status\n\n- b');
  assert.equal((twice.match(/## Status/g) || []).length, 1);
  assert.match(twice, /- b/);
  assert.doesNotMatch(twice, /- a/);
  assert.doesNotMatch(twice, /\{\{LORE_HOME_STATUS\}\}/);
});

test('defaultHomePage: omits empty sections (no INDEX fallback)', () => {
  const md = defaultHomePage({ axisPages: { component: [{ id: 'lib' }] } });
  assert.match(md, /## Understand the project/);
  assert.match(md, /- \[\[lib\]\]/);
  assert.doesNotMatch(md, /## Debug a problem/);
  assert.doesNotMatch(md, /## Decisions and timeline/);
  assert.doesNotMatch(md, /\[\[INDEX\]\]/);
});

test('defaultHomePage: renders sections when docs present', () => {
  const md = defaultHomePage({ axisPages: { component: [{ id: 'lib' }], docs: [{ id: 'pitfalls' }, { id: 'changelog' }] } });
  assert.match(md, /## Debug a problem/);
  assert.match(md, /- \[\[pitfalls\]\]/);
  assert.match(md, /## Decisions and timeline/);
  assert.match(md, /- \[\[changelog\]\]/);
});

// P2 阶段 4：finalize 的 HOME 接线（renderHomeFromMap → finalizeHomeText 状态哨兵替换）。
test('finalize-style HOME: renderHomeFromMap + finalizeHomeText leaves no token and stays idempotent', () => {
  const map = {
    modules: [
      { id: 'lib/cli.js', layer: 0, layerName: '入口层', depth: 0, fanIn: 0, fanOut: 1, entryScore: 6, upstream: [], downstream: ['lib/journal.js'] },
    ],
    edges: [{ from: 'lib/cli.js', to: 'lib/journal.js', kind: 'import', evidence: ['import @ lib/cli.js'] }],
    entryPoints: [{ module: 'lib/cli.js', score: 6, reasons: [] }],
    tour: [{ step: 1, module: 'lib/cli.js', why: '入口层 · 从这里顺着依赖读' }],
    unresolved: [],
  };
  const base = renderHomeFromMap({ title: 'lore', map, axisPages: { component: [{ id: 'lib/cli.js' }] } });
  const status = '## 状态\n\n- 代码版本 ' + String.fromCharCode(96) + 'abc1234' + String.fromCharCode(96);
  const once = finalizeHomeText(base, status);
  assert.doesNotMatch(once, /\{\{LORE_HOME_STATUS\}\}/);
  assert.match(once, /## 路线/);
  assert.match(once, /## 状态/);
  assert.match(once, /abc1234/);
  const twice = finalizeHomeText(once, status);
  assert.equal(twice, once);
  assert.equal((twice.match(/## 状态/g) ?? []).length, 1);
});
