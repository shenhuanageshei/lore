---
title: lib/graph.js
summary: 把 map.json 与 manifest 拼成模块-页面关系图
last_updated: 2026-12-04
code_sha: b52fbe1
atoms: 3
commits: 3
module: lib/graph.js
layer: 1
layer_name: 编排层
tour_step: 0
---

# lib/graph.js

> 编排层 · 不在路线里 · 扇入 1 / 扇出 0

## 01 一句话

把 map.json 与 manifest 拼成模块-页面关系图

## 02 可以把它想成

**像图书馆门口的导览牌墙：模块是书架，页面是贴在架上的说明卡，卡片用一根细线指着它讲的那本书。**

这个比方在哪里不成立：现实里搬动书架要重贴所有牌子，图数据层不认这个——它只照 map.json 里写死的位置连线，书架换了地方牌子还指着旧位。

## 03 30 秒看懂

lib/graph.js 不读盘也不写盘，只做内存里的拼装：buildMapGraph 把 map.json 的模块、层、依赖边和 manifest 里的页面合成一张图，页面声明了 module 就连一条 describes 边指到那个模块；moduleNeighbors 回答某模块被谁用、用了谁，neighbors 回答任意节点一圈邻居；resolvePagePath 把 page:axis/id 还原成 wiki 相对路径。查不到的模块一律返回 null，不猜。

## 04 它在全局里的位置

- 层：编排层（第 2 层）
- 深度：1 · 扇入 / 扇出：1 / 0
- 路线：不在路线里

| 关系 | 模块 | 说明 |
| --- | --- | --- |
| 它用谁 | 无 | 本模块 import 的模块（顺着依赖读的下一步） |
| 谁用它 | `lib/mcp.js` | 依赖 / 触发本模块的模块（入边） |
| 同一层 | `lib/ask.js` · `lib/assemble.js` · `lib/atom.js` · `lib/backend.js` · `lib/config.js` · `lib/confirm.js` · `lib/cost.js` · `lib/doctor.js` · `lib/evidence.js` · `lib/fold.js` · `lib/glossary.js` · `lib/human.js` · `lib/init.js` · `lib/journal.js` · `lib/lint.js` · `lib/manifest.js` · `lib/map.js` · `lib/migrate.js` · `lib/mine.js` · `lib/noise.js` · `lib/note.js` · `lib/registry.js` · `lib/repos.js` · `lib/runner.js` · `lib/section.js` · `lib/serve.js` · `lib/source.js` · `lib/sync.js` · `lib/syncstate.js` · `lib/write.js` · `server.js` | 都属于「编排层」 |

## 05 入口与约定

- 源文件：`lib/graph.js`
- 解析：已抽取（js）
- 未解析的引用：无

## 06 坑与边界

- map.edges 里两端模块 id 有一个对不上，这条依赖边就被静默丢掉，图上少一条线也查不出原因：buildMapGraph @ lib/graph.js
- 页面父子关系靠按遍历顺序增量填充的 pageIds 判定，父页排在子页后面时 contains 边就整条丢了：buildMapGraph @ lib/graph.js
- 查不到模块时 moduleNeighbors 返回 null，调用方不判空就当空数组用，上下游会悄悄变空：moduleNeighbors @ lib/graph.js
- INDEX 轴被整体跳过，索引页既不进图也不连边，想从图上看到它得走别的入口：buildMapGraph @ lib/graph.js

## 07 决策史

<!-- LORE_JOURNAL:START -->
- **feat(graph): theme parent→child contains structural edges** (79a4a4d, 2026-08-06)
- **feat(graph): neighbors + resolvePagePath query helpers** (939b988, 2026-06-07)
- **feat(graph): buildGraph — atom/page nodes + facet/refs_related edges** (00251a1, 2026-06-06)
<!-- LORE_JOURNAL:END -->
