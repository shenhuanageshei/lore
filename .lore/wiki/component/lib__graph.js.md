---
title: lib/graph.js
summary: 把 map.json 和 manifest 拼成一张模块与页面的关系图
last_updated: 2026-12-12
code_sha: 05ea1c2
atoms: 3
commits: 3
map_fp: a8a164fabfedf5cf9613ae009ed5eddd25d4cce56b7e4ec70edcd3b8906ffe76
glossary_fp: abfa660e0f3110d1e221844226a70289c8d731ccb1be8c3eb6a13edfc86da424
module: lib/graph.js
layer: 1
layer_name: 编排层
tour_step: 0
---

# lib/graph.js

> 编排层 · 不在路线里 · 扇入 2 / 扇出 0

## 01 一句话

把 map.json 和 manifest 拼成一张模块与页面的关系图

## 02 可以把它想成

**像把两张地图叠成一张：map.json 是街区图（模块、层、路），manifest 是钉在街角的门牌（页面），门牌上写着它介绍的是哪栋楼。**

这个比方在哪里不成立：两张图全靠 id 对齐：门牌上的编号对不上楼号，接缝处就直接空白，图上少一条线也不报错——整张图看着完整，其实缺了东西。

## 03 30 秒看懂

输入 map.json（模块、层、依赖边）和 manifest（页面清单），输出 nodes、edges、layers 三样东西。模块边只保留两端 id 都存在于模块集合里的那条；页面节点 id 拼成 page:<轴>/<id>，向它描述的模块连一条 describes 边，父子页面连 contains 边。moduleNeighbors 查单个模块的上下游与外部包，查不到模块返回 null。neighbors 走一跳邻居，resolvePagePath 把 page: 编号换成 wiki 相对路径。

## 04 它在全局里的位置

- 层：编排层（依赖深度第 2 层）
- 深度：2 · 扇入 / 扇出：2 / 0
- 路线：不在路线里

| 关系 | 模块 | 说明 |
| --- | --- | --- |
| 它用谁 | 无 | 本模块 import 的模块（顺着依赖读的下一步） |
| 谁用它 | `lib/loregraph.js` · `lib/payloads.js` | 依赖本模块的模块（入边） |

## 05 入口与约定

- 源文件：`lib/graph.js`
- 解析：已抽取（js）
- 对外出口：`buildMapGraph` · `layerSummary` · `moduleNeighbors` · `neighbors` · `resolvePagePath`（共 5 个）
- 符号规模：函数 7 · 常量 1 · 共 8 个符号
- 入口分：1（一层深）
- 外部依赖：无
- 未解析的引用：无

## 06 坑与边界

- map.edges 里两端模块 id 有一个对不上，这条依赖边就被静默丢掉，图上少一条线也查不出原因 buildMapGraph @ lib/graph.js
- 页面父子关系靠按遍历顺序增量填充的 pageIds 判定，父页排在子页后面时 contains 边就整条丢了 buildMapGraph @ lib/graph.js
- 查不到模块时 moduleNeighbors 返回 null，调用方不判空就当空数组用，上下游会悄悄变空 moduleNeighbors @ lib/graph.js
- INDEX 轴被整体跳过，索引页既不进图也不连边，想从图上看到它得走别的入口 buildMapGraph @ lib/graph.js
- 页面的 module 字段写了个不存在的模块 id，describes 边就整条不生成，那个页面在图上成了孤点 buildMapGraph @ lib/graph.js
- upstream 里混着外部包名，直接当内部依赖看会得出错误结论，得靠 externalUpstream 分开认 moduleNeighbors @ lib/graph.js
- resolvePagePath 遇到不带 page: 前缀的脏 id 会原样当路径返回，拿到的是一个打不开的路径 resolvePagePath @ lib/graph.js

## 07 决策史

<!-- LORE_JOURNAL:START -->
- **feat(graph): theme parent→child contains structural edges** (79a4a4d, 2026-08-06)
- **feat(graph): neighbors + resolvePagePath query helpers** (939b988, 2026-06-07)
- **feat(graph): buildGraph — atom/page nodes + facet/refs_related edges** (00251a1, 2026-06-06)
<!-- LORE_JOURNAL:END -->
