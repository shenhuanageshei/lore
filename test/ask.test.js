// test/ask.test.js —— 检索（P4：8 节页 + manifest 节索引；旧页 parent/kind 兼容）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { searchPages, formatHits } from '../lib/ask.js';

const BT = String.fromCharCode(96);

function tmpDir() { return mkdtempSync(join(tmpdir(), 'lore-ask-')); }

const PAGE = [
  '---', 'title: lib/hook.js', 'summary: 每次提交悄悄记一笔。', '---',
  '# lib/hook.js', '',
  '## 01 一句话', '', '提交完自动记一笔。', '',
  '## 04 它在全局里的位置', '', '| 关系 | 模块 |', '| --- | --- |', '| 它用谁 | lib/journal.js |', '',
  '## 07 决策史', '', '- **临时分支不再触发主目录刷新** — 事故复盘。 (8b2c39a, 2026-11-30)', '',
  '## 08 本页用到的词', '', '- ' + BT + 'hook' + BT + ' —— git 提交后自动跑的脚本。',
].join('\n');

test('formatHits: 默认带节切片内容；--paths 只列路径；长节截断；空→提示', () => {
  const hits = [{ axis: 'component', id: 'lib/hook.js', title: 'lib/hook.js', path: 'component/lib__hook.js.md', score: 2, section: '07 决策史' }];
  const readPage = () => PAGE;
  const def = formatHits(hits, { readPage });
  assert.match(def, /component\/lib__hook\.js\.md#07 决策史/);        // 路径#节
  assert.match(def, /事故复盘/);                                     // 切片内容（不只路径）
  const paths = formatHits(hits, { paths: true, readPage });
  assert.equal(paths, 'component/lib__hook.js.md#07 决策史');         // --paths 只列路径
  const bigPage = PAGE.replace('事故复盘。', 'A'.repeat(3000));
  assert.match(formatHits(hits, { readPage: () => bigPage, sliceCap: 500 }), /截断/);
  assert.equal(formatHits([], {}), 'no matching pages');
});

const MANIFEST = {
  axes: [
    { id: 'INDEX', pages: [{ id: 'INDEX', title: 'Index', summary: 'toc', path: 'INDEX.md' }] },
    {
      id: 'component',
      pages: [
        {
          id: 'lib/hook.js', module: 'lib/hook.js', title: 'lib/hook.js', summary: '每次提交悄悄记一笔',
          path: 'component/lib__hook.js.md', layer: 0, tour_step: 2,
          sections: [
            { heading: '01 一句话', number: '01', line: 4 },
            { heading: '04 它在全局里的位置', number: '04', line: 8 },
            { heading: '07 决策史', number: '07', line: 14 },
          ],
        },
        {
          id: 'lib/ask.js', module: 'lib/ask.js', title: 'lib/ask.js', summary: '关键词检索 accuracy',
          path: 'component/lib__ask.js.md', layer: 1, tour_step: null, sections: [],
        },
      ],
    },
    {
      id: 'theme', pages: [
        { id: 'quality', title: 'Quality', summary: 'accuracy and false positives', path: 'theme/quality.md', sections: [] },
      ],
    },
  ],
};

test('searchPages: 按 title/summary/id/module 命中，跳过 INDEX；分数按命中词数', () => {
  const hits = searchPages(MANIFEST, 'accuracy');
  assert.deepEqual(hits.map(h => h.path), ['component/lib__ask.js.md', 'theme/quality.md']);
  assert.ok(hits.every(h => h.score === 1));
  assert.equal(hits.some(h => h.axis === 'INDEX'), false);
  assert.equal(searchPages(MANIFEST, 'zzz').length, 0);
  assert.equal(searchPages(MANIFEST, '').length, 0);
});

test('searchPages: 新 8 节页返回 module / layer / tourStep（等价新语义），旧页 parent/kind 原样透传', () => {
  const hits = searchPages(MANIFEST, 'hook');
  const hook = hits.find(h => h.id === 'lib/hook.js');
  assert.equal(hook.module, 'lib/hook.js');
  assert.equal(hook.layer, 0);
  assert.equal(hook.tourStep, 2);

  const legacy = {
    axes: [{
      id: 'theme', pages: [
        { id: 'p', title: 'P', summary: 'decrypt parent', path: 'theme/p.md', sections: [] },
        { id: 'p--c1', title: 'C1', summary: 'decrypt child', path: 'theme/p--c1.md', sections: [], kind: 'deep', parent: 'p' },
      ],
    }],
  };
  const legacyHits = searchPages(legacy, 'decrypt');
  const c1 = legacyHits.find(h => h.id === 'p--c1');
  assert.equal(c1.parent, 'p');
  assert.equal(c1.kind, 'deep');
  assert.equal(legacyHits.find(h => h.id === 'p').parent, undefined);
});

test('searchPages: 节级命中（heading 含词）+ 节号命中（07）→ section 字段；多词加分；不改 manifest', () => {
  const sectionHit = searchPages(MANIFEST, '决策史');
  assert.equal(sectionHit[0].id, 'lib/hook.js');
  assert.equal(sectionHit[0].section, '07 决策史');
  assert.ok(sectionHit[0].score >= 1);

  const numberHit = searchPages(MANIFEST, '07');
  assert.equal(numberHit[0].section, '07 决策史');           // 节号直达

  const multi = searchPages(MANIFEST, 'hook 决策史');
  assert.equal(multi[0].id, 'lib/hook.js');
  assert.ok(multi[0].score >= 2);

  const pageOnly = searchPages(MANIFEST, 'lib/ask.js');
  assert.equal(pageOnly[0].id, 'lib/ask.js');
  assert.equal(pageOnly[0].section, undefined);               // 页级命中无 section

  const before = JSON.stringify(MANIFEST);
  searchPages(MANIFEST, 'accuracy');
  assert.equal(JSON.stringify(MANIFEST), before);
});

test('CLI: 命中输出路径与节切片；无 manifest → 非零退出', () => {
  const root = tmpDir();
  try {
    const lore = join(root, '.lore');
    mkdirSync(join(lore, 'wiki', 'component'), { recursive: true });
    writeFileSync(join(lore, 'wiki', '.manifest.json'), JSON.stringify(MANIFEST));
    writeFileSync(join(lore, 'wiki', 'component', 'lib__hook.js.md'), PAGE);
    const out = execFileSync('node', ['lib/ask.js', lore, '决策史'], { cwd: process.cwd() }).toString();
    assert.match(out, /component\/lib__hook\.js\.md#07 决策史/);
    assert.match(out, /事故复盘/);

    const root2 = tmpDir();
    mkdirSync(join(root2, '.lore', 'wiki'), { recursive: true });   // 有 wiki、无 manifest
    assert.throws(() => execFileSync('node', ['lib/ask.js', join(root2, '.lore'), 'x'], { cwd: process.cwd(), stdio: 'pipe' }));
    rmSync(root2, { recursive: true, force: true });
  } finally { rmSync(root, { recursive: true, force: true }); }
});
