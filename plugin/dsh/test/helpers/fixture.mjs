// plugin/dsh/test/helpers/fixture.mjs —— 最小夹具仓库（.lore 六工具要的数据源）。
//
// 只造**数据源**，不造任何写盘目标：测试用它断言「执行前后目录逐字节不变」。
// 目录一律落在系统临时目录（mkdtempSync），跑完由调用方 rmSync 删除。
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

function pageRelOf(moduleId) {
  return 'component/' + String(moduleId).replace(/[\\/]/g, '__') + '.md';
}

// createFixture({ moduleId }) → { root, lore }
//   root = 项目根（含 .lore/）；lore = <root>/.lore
export function createFixture({ moduleId = 'lib/a.js' } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'dsh-lore-fixture-'));
  const lore = join(root, '.lore');
  mkdirSync(join(lore, 'wiki', 'component'), { recursive: true });

  const map = {
    version: 5,
    generated: { at: '2026-12-11T00:00:00.000Z' },
    modules: [{ id: moduleId, layer: 1, layerName: '基础层', fanIn: 0, fanOut: 0, extracted: true }],
    edges: [],
    tour: [{ step: 1, module: moduleId, why: '最短路径入口' }],
    entryPoints: [{ module: moduleId, score: 1 }],
    unresolved: [],
  };

  const rel = pageRelOf(moduleId);
  const manifest = {
    version: 1,
    generated: 'g',
    axes: [{
      id: 'component',
      label: 'Component',
      pages: [{
        id: moduleId,
        title: '模块 ' + moduleId,
        module: moduleId,
        path: rel,
        layer: 1,
        tour_step: 1,
        sections: [{ number: '01', heading: '01 一句话' }, { number: '02', heading: '02 类比' }],
      }],
    }],
  };

  const glossary = {
    version: 1,
    metaphor: null,
    terms: [{ term: '原子', plain: '一条不可变的记录', appearsIn: [moduleId], source: 'code', metaphor: null }],
  };

  const page = [
    '---',
    'title: 模块 ' + moduleId,
    'module: ' + moduleId,
    '---',
    '',
    '## 01 一句话',
    '',
    '这是 ' + moduleId + ' 的一句话说明。',
    '',
    '## 02 类比',
    '',
    '像一本账本。',
    '',
  ].join('\n');

  writeFileSync(join(lore, 'map.json'), JSON.stringify(map, null, 2) + '\n');
  writeFileSync(join(lore, 'glossary.json'), JSON.stringify(glossary, null, 2) + '\n');
  writeFileSync(join(lore, 'wiki', '.manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  writeFileSync(join(lore, 'wiki', rel), page);

  return { root, lore };
}

// 只造一个空项目根（没有任何 .lore）——用于「缺索引」用例。
export function createEmptyRepo() {
  const root = mkdtempSync(join(tmpdir(), 'dsh-lore-empty-'));
  return { root, lore: join(root, '.lore') };
}
