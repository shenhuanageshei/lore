// test/fixtures/map-fixture.mjs —— 地图夹具工厂（t-52，计划 §7.22 评审 #10）。
//
// 一份工厂、两处共用，避免两份夹具各自漂移：
//   · test/payloads.test.js（contextPayload / impactPayload 的命中 / 未知 / 降级 / 预算四类用例）；
//   · plugin/dsh/test/context-impact.test.mjs（lore_context / lore_impact 的执行级用例）。
//
// 只造**数据源**（.lore/map.json + 按需的 wiki 页面），不造任何写盘目标：目录落在系统临时目录，
// 由调用方 cleanup() 删除。页面相对路径直接复用 lib/assemble.js 的 pageRelFor（与生产同一套 slug
// 规则，夹具不另写一份）；不传 pages 时连 wiki/ 目录都不建——payloads 的 pageExists 只读，不得建目录。
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pageRelFor } from '../../lib/assemble.js';

// createMapFixture({ modules, edges, pages, map, badJson, writeMap = true })
//   → { root, lore, wiki, mapPath, cleanup() }
//   modules / edges：便捷造图（自动补 version / generated / tour / entryPoints / unresolved）；
//   map：原样写入的 map 对象（优先于 modules / edges，用于结构降级用例）；
//   badJson：原样写入的**坏** JSON 文本（用于数据源降级用例）；
//   pages：{ 模块 id: markdown } → 写到 <lore>/wiki/<pageRelFor(id)>（页面存在性用例）；
//   writeMap:false：不写 map.json（数据源缺失用例）。
export function createMapFixture({ modules, edges, pages = {}, map, badJson, writeMap = true } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'lore-map-fixture-'));
  const lore = join(root, '.lore');
  const wiki = join(lore, 'wiki');
  mkdirSync(lore, { recursive: true });
  const mapPath = join(lore, 'map.json');
  if (writeMap) {
    const text = badJson !== undefined ? badJson : JSON.stringify(map ?? buildMap(modules, edges), null, 2) + '\n';
    writeFileSync(mapPath, text);
  }
  for (const [id, content] of Object.entries(pages)) {
    const abs = join(wiki, pageRelFor(id));
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, typeof content === 'string' ? content : '# 页面 ' + id + '\n');
  }
  return {
    root,
    lore,
    wiki,
    mapPath,
    cleanup() { rmSync(root, { recursive: true, force: true }); },
  };
}

function buildMap(modules, edges) {
  return {
    version: 5,
    generated: { at: '2026-12-11T00:00:00.000Z' },
    modules: modules ?? [{ id: 'lib/a.js', layer: 1, layerName: '基础层' }],
    edges: edges ?? [],
    tour: [],
    entryPoints: [],
    unresolved: [],
  };
}
