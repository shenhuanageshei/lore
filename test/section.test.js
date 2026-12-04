// test/section.test.js —— 节级操作（P4：新的 8 节页 + 旧两档页兼容）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  PAGE_SECTIONS, parseHeading, extractSections, canonicalSectionKey, sliceSection, agentView,
} from '../lib/section.js';

const BT = String.fromCharCode(96);
const FENCE = BT + BT + BT;

const PAGE = [
  '---',
  'title: lib/hook.js',
  'summary: 每次提交悄悄记一笔。',
  '---',
  '# lib/hook.js',
  '',
  '> 入口层 · 路线第 2 步',
  '',
  '## 01 一句话',
  '',
  '提交完自动记一笔。',
  '',
  '## 02 可以把它想成',
  '',
  '**超市收银条。** 出门自动打一张小票。',
  '',
  '这个比方在哪里不成立：收银条不会汇总成报表。',
  '',
  '## 03 30 秒看懂',
  '',
  '你敲 git commit 之后，git 会顺手执行一段脚本。',
  '',
  '## 04 它在全局里的位置',
  '',
  '| 关系 | 模块 |',
  '| --- | --- |',
  '| 它用谁 | lib/journal.js |',
  '',
  '## 05 入口与约定',
  '',
  '- 源文件：lib/hook.js',
  '',
  '## 06 坑与边界',
  '',
  '- 没装 hook 就完全不记。 doctor @ lib/doctor.js',
  '',
  '## 07 决策史',
  '',
  '- **临时分支不再触发主目录刷新** — 事故复盘。 (8b2c39a, 2026-11-30)',
  '',
  '## 08 本页用到的词',
  '',
  '- ' + BT + 'hook' + BT + ' —— git 提交后自动跑的脚本。',
].join('\n');

const LEGACY = [
  '---',
  'title: X',
  '---',
  '# component: x',
  '',
  '## 概览',
  '',
  '**一句话**：比喻给人看的。',
  '',
  '## 机制详解',
  '',
  '<details>',
  '<summary><b>① 接口</b> —— 导出</summary>',
  '',
  '- f(a) → b',
  '',
  '</details>',
  '',
  '## Decision history',
  '',
  '<!-- LORE_JOURNAL:START -->',
  '- old',
  '<!-- LORE_JOURNAL:END -->',
].join('\n');

test('PAGE_SECTIONS: 8 个编号节的标准名（单一真源）', () => {
  assert.deepEqual(PAGE_SECTIONS.map(s => s.number), ['01', '02', '03', '04', '05', '06', '07', '08']);
  assert.deepEqual(PAGE_SECTIONS.map(s => s.title), ['一句话', '可以把它想成', '30 秒看懂', '它在全局里的位置', '入口与约定', '坑与边界', '决策史', '本页用到的词']);
});

test('extractSections: 编号节带 number/title；围栏里的 ## 不算；旧 <summary> 仍收', () => {
  const sections = extractSections(PAGE);
  assert.deepEqual(sections.map(s => s.number), ['01', '02', '03', '04', '05', '06', '07', '08']);
  assert.equal(sections[0].title, '一句话');
  assert.equal(sections[6].title, '决策史');
  for (const s of sections) assert.equal(typeof s.line, 'number');

  const fenced = extractSections('## 01 一句话\n\n' + FENCE + '\n## 不是标题\n' + FENCE + '\n## 02 类比\n');
  assert.deepEqual(fenced.map(s => s.number), ['01', '02']);

  const legacy = extractSections(LEGACY);
  assert.ok(legacy.some(s => s.heading === '① 接口' && s.number === null));
  assert.equal(parseHeading('07 决策史').number, '07');
  assert.equal(parseHeading('Decision history').number, null);
});

test('canonicalSectionKey: 数字 / 编号 / 标题 / 旧英文别名都归一到一个节号', () => {
  assert.equal(canonicalSectionKey('7'), '07');
  assert.equal(canonicalSectionKey('07'), '07');
  assert.equal(canonicalSectionKey('07 决策史'), '07');
  assert.equal(canonicalSectionKey('决策史'), '07');
  assert.equal(canonicalSectionKey('Decision history'), '07');
  assert.equal(canonicalSectionKey('30 秒看懂'), '03');
  assert.equal(canonicalSectionKey('09'), null);
  assert.equal(canonicalSectionKey('不存在的节'), null);
});

test('sliceSection: 按 07 / 07 决策史 / 决策史 / 英文别名取节；未知节 null', () => {
  for (const selector of ['07', '7', '07 决策史', '决策史', 'Decision history']) {
    const slice = sliceSection(PAGE, selector);
    assert.ok(slice, selector);
    assert.match(slice, /临时分支不再触发主目录刷新/, selector);
    assert.doesNotMatch(slice, /提交完自动记一笔/, selector);       // 不串到 01
    assert.doesNotMatch(slice, /本页用到的词/, selector);            // 不串到 08
  }
  const terms = sliceSection(PAGE, '08');
  assert.match(terms, /git 提交后自动跑的脚本/);
  assert.equal(sliceSection(PAGE, '不存在'), null);
  // 旧节按原标题精确取
  assert.match(sliceSection(LEGACY, '概览'), /比喻给人看的/);
});

test('agentView: 8 节页只留 01/04/05/06；02/03/08 丢掉；07 换成按需取指针', () => {
  const view = agentView(PAGE);
  assert.match(view, /^---\ntitle: lib\/hook\.js/);                 // frontmatter 保留
  assert.match(view, /## 01 一句话/);
  assert.match(view, /提交完自动记一笔/);
  assert.match(view, /## 04 它在全局里的位置/);
  assert.match(view, /## 05 入口与约定/);
  assert.match(view, /## 06 坑与边界/);
  assert.match(view, /doctor @ lib\/doctor\.js/);
  assert.doesNotMatch(view, /超市收银条/);                          // 02 类比（人读）
  assert.doesNotMatch(view, /你敲 git commit 之后/);                 // 03 大白话（人读）
  assert.doesNotMatch(view, /git 提交后自动跑的脚本/);               // 08 术语（有 lore_glossary）
  assert.match(view, /决策史按需取：lore_page section="07 决策史"/);  // 07 指针
  assert.doesNotMatch(view, /事故复盘/);                             // 决策史正文不塞进 agent 视图
});

test('agentView: 旧两档页走兼容出口（剥概览档、决策史换指针、机制档保留）', () => {
  const view = agentView(LEGACY);
  assert.doesNotMatch(view, /比喻给人看的/);
  assert.match(view, /机制详解/);
  assert.match(view, /f\(a\) → b/);
  assert.doesNotMatch(view, /LORE_JOURNAL:START/);
  assert.match(view, /决策史按需取/);
  assert.match(view, /^---\ntitle: X/);
  assert.equal(agentView('# 普通页\n\n没有两档结构。\n'), '# 普通页\n\n没有两档结构。\n');
});
