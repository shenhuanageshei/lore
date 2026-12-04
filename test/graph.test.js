// test/graph.test.js —— 图数据层（P4：模块/层/边来自 map.json，页面节点来自 manifest）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildMapGraph, moduleNeighbors, neighbors, resolvePagePath, layerSummary } from '../lib/graph.js';

const MAP = {
  generated: { at: '2026-12-04T00:20:00+08:00' },
  modules: [
    { id: 'lib/cli.js', layer: 0, layerName: '入口层', fanIn: 0, fanOut: 1, depth: 0, sources: ['lib/cli.js'], extracted: true, upstream: [], downstream: ['lib/hook.js'] },
    { id: 'lib/hook.js', layer: 0, layerName: '入口层', fanIn: 1, fanOut: 2, depth: 1, sources: ['lib/hook.js'], extracted: true, upstream: ['lib/cli.js', 'git'], downstream: ['lib/journal.js', 'lib/atom.js'] },
    { id: 'lib/journal.js', layer: 2, layerName: '基础层', fanIn: 1, fanOut: 0, depth: 2, sources: ['lib/journal.js'], extracted: true, upstream: ['lib/hook.js'], downstream: [] },
  ],
  edges: [
    { from: 'lib/cli.js', to: 'lib/hook.js', kind: 'import' },
    { from: 'lib/hook.js', to: 'lib/journal.js', kind: 'import' },
    { from: 'lib/hook.js', to: 'lib/ghost.js', kind: 'import' },       // 悬挂边 → 丢弃
  ],
  tour: [{ step: 1, module: 'lib/cli.js', why: '入口' }, { step: 2, module: 'lib/hook.js', why: '每次提交' }],
  entryPoints: [{ module: 'lib/cli.js', score: 4 }],
  unresolved: [],
};

const MANIFEST = {
  axes: [
    { id: 'INDEX', pages: [{ id: 'INDEX', title: 'Index', path: 'INDEX.md' }] },
    { id: 'component', pages: [
      { id: 'lib/hook.js', module: 'lib/hook.js', title: 'hook', path: 'component/lib__hook.js.md', layer: 0, tour_step: 2 },
      { id: 'docs-x', title: 'Doc', path: 'component/docs-x.md' },
    ] },
    { id: 'theme', pages: [
      { id: 'p', title: 'P', path: 'theme/p.md' },
      { id: 'p--c1', title: 'C1', parent: 'p', kind: 'deep', path: 'theme/p--c1.md' },
    ] },
  ],
};

test('buildMapGraph: 模块节点带层/扇入扇出/路线步；页面节点带 path；INDEX 轴跳过', () => {
  const graph = buildMapGraph(MAP, MANIFEST, 'NOW');
  assert.equal(graph.generated, 'NOW');
  const modules = graph.nodes.filter(n => n.type === 'module');
  assert.deepEqual(modules.map(n => n.id), ['lib/cli.js', 'lib/hook.js', 'lib/journal.js']);
  const hook = modules.find(n => n.id === 'lib/hook.js');
  assert.deepEqual(hook, { id: 'lib/hook.js', type: 'module', layer: 0, layerName: '入口层', fanIn: 1, fanOut: 2, tourStep: 2 });
  const pages = graph.nodes.filter(n => n.type === 'page');
  assert.ok(pages.some(p => p.id === 'page:component/lib/hook.js' && p.module === 'lib/hook.js' && p.path === 'component/lib__hook.js.md'));
  assert.ok(pages.some(p => p.id === 'page:theme/p--c1' && p.parent === undefined));
  assert.equal(pages.some(p => p.axis === 'INDEX'), false);

  assert.deepEqual(graph.layers, [
    { layer: 0, name: '入口层', modules: ['lib/cli.js', 'lib/hook.js'] },
    { layer: 2, name: '基础层', modules: ['lib/journal.js'] },
  ]);
});

test('buildMapGraph: 模块边来自 map.edges（悬挂丢弃）+ 页面 describes 边 + 旧页 parent contains', () => {
  const graph = buildMapGraph(MAP, MANIFEST, 'NOW');
  assert.deepEqual(graph.edges.filter(e => e.type === 'import'), [
    { from: 'lib/cli.js', to: 'lib/hook.js', type: 'import' },
    { from: 'lib/hook.js', to: 'lib/journal.js', type: 'import' },
  ]);
  assert.deepEqual(graph.edges.filter(e => e.type === 'describes'), [
    { from: 'page:component/lib/hook.js', to: 'lib/hook.js', type: 'describes' },
  ]);
  assert.deepEqual(graph.edges.filter(e => e.type === 'contains'), [
    { from: 'page:theme/p', to: 'page:theme/p--c1', type: 'contains' },
  ]);
});

test('buildMapGraph: 空 map / 空 manifest → 空图（不崩、不编造节点）', () => {
  const graph = buildMapGraph(null, null, 'NOW');
  assert.deepEqual(graph, { generated: 'NOW', nodes: [], edges: [], layers: [] });
});

test('moduleNeighbors: 单模块上下游 + 外部包只进 upstream + 路线步；未知模块 null', () => {
  const hook = moduleNeighbors(MAP, 'lib/hook.js');
  assert.equal(hook.id, 'lib/hook.js');
  assert.equal(hook.layerName, '入口层');
  assert.equal(hook.fanIn, 1);
  assert.equal(hook.fanOut, 2);
  assert.equal(hook.tourStep, 2);
  assert.equal(hook.why, '每次提交');
  assert.deepEqual(hook.upstream, ['lib/cli.js', 'git']);
  assert.deepEqual(hook.upstreamModules, ['lib/cli.js']);
  assert.deepEqual(hook.externalUpstream, ['git']);
  assert.deepEqual(hook.downstreamModules, ['lib/journal.js']);
  assert.equal(moduleNeighbors(MAP, 'lib/ghost.js'), null);
});

test('neighbors: out/in 双向、边类型与节点标题；未知节点 []', () => {
  const graph = buildMapGraph(MAP, MANIFEST, 'NOW');
  const out = neighbors(graph, 'lib/hook.js');
  assert.ok(out.some(n => n.id === 'lib/journal.js' && n.dir === 'out' && n.edge === 'import' && n.type === 'module'));
  assert.ok(out.some(n => n.id === 'lib/cli.js' && n.dir === 'in'));
  assert.ok(out.some(n => n.id === 'page:component/lib/hook.js' && n.dir === 'in' && n.edge === 'describes' && n.type === 'page'));
  assert.deepEqual(neighbors({ nodes: [], edges: [] }, 'nope'), []);
});

test('resolvePagePath: page id → path；普通 path 原样；未知 page id null', () => {
  const graph = buildMapGraph(MAP, MANIFEST, 'NOW');
  assert.equal(resolvePagePath(graph, 'page:component/lib/hook.js'), 'component/lib__hook.js.md');
  assert.equal(resolvePagePath(graph, 'component/lib__hook.js.md'), 'component/lib__hook.js.md');
  assert.equal(resolvePagePath(graph, 'page:component/ghost'), null);
});

test('layerSummary: 层聚合按层号升序、模块名字排序', () => {
  assert.deepEqual(layerSummary(MAP.modules), [
    { layer: 0, name: '入口层', modules: ['lib/cli.js', 'lib/hook.js'] },
    { layer: 2, name: '基础层', modules: ['lib/journal.js'] },
  ]);
});
