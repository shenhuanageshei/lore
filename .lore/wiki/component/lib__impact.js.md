---
title: lib/impact.js
summary: 按依赖图算出改一处会波及谁，并给出上下文包
last_updated: 2026-12-12
code_sha: 22c60c9
atoms: 0
commits: 0
map_fp: 4b10ea893a264945aed64379e973aae850ec63e5b94ed07952c8dfa03ca3a1c8
glossary_fp: abfa660e0f3110d1e221844226a70289c8d731ccb1be8c3eb6a13edfc86da424
module: lib/impact.js
layer: 1
layer_name: 编排层
tour_step: 10
---

# lib/impact.js

> 编排层 · 路线第 10 步 · 扇入 4 / 扇出 1

## 01 一句话

按依赖图算出改一处会波及谁，并给出上下文包

## 02 可以把它想成

**像在地图上倒着走：从一个路口出发，专看「谁通向这里」，数它上游有几层会跟着你一起改；页面路径则是一路问本地人问出来的官方门牌号。**

这个比方在哪里不成立：环不是路，是死胡同里绕回原地的一圈——BFS 只保证不会无限转圈，看不出「这条边其实在圈上」，所以得另起一趟 DFS 专门报环；门牌号也不归它管，只能从 assemble.js 那张单一真源表里取，取不到就干脆写「不知道」。

## 03 30 秒看懂

impact.js 是纯函数层，不碰磁盘。输入 map.js 产出的地图，输出几样东西：impactOf 沿反向边做多跳 BFS，回答「改这个模块会波及谁」，同一模块只取最小跳数，环另外用 DFS 在可见子图里查一遍；contextOf 组上下文包，含层级、依赖数、代码行数、wiki 页路径和两跳影响样例，页面是否存在由调用方注入回调判定，没注入就如实写 null；overviewOf 列出被依赖最多的枢纽模块、互相依赖的模块对和模块总数；nearestModules 用编辑距离给名字拼错时的候选，但只是像，不是答案。

## 04 它在全局里的位置

- 层：编排层（依赖深度第 2 层）
- 深度：1 · 扇入 / 扇出：4 / 1
- 路线：第 10 步（编排层 · 扇入 4 · 依赖深度第 2 层）

| 关系 | 模块 | 说明 |
| --- | --- | --- |
| 它用谁 | `lib/assemble.js` | 本模块 import 的模块（顺着依赖读的下一步） |
| 谁用它 | `lib/cli.js` · `lib/payloads.js` · `lib/remind.js` · `lib/testmap.js` | 依赖本模块的模块（入边） |

## 05 入口与约定

- 源文件：`lib/impact.js`
- 解析：已抽取（js）
- 对外出口：`DEFAULT_HUB_LIMIT` · `DEFAULT_IMPACT_DEPTH` · `DEFAULT_IMPACT_LIMIT` · `bfsBuildCount` · `closureOf` · `contextOf` · `impactOf` · `intOption` · `nearestModules` · `overviewOf` · `reachHops` · `resetBfsBuildCount`（共 12 个）
- 符号规模：函数 19 · 常量 5 · 变量 1 · 共 25 个符号
- 入口分：1（一层深）
- 外部依赖：无
- 未解析的引用：无

## 06 坑与边界

- 环检测不能在 BFS 里就地判，visited 只表示到达过，兄弟分支先到会漏环 @ lib/impact.js
- depth 与 limit 传非法值直接抛错，不静默回落成默认值 @ lib/impact.js
- 页面是否存在靠 pageExists 回调注入，没注入时 exists 只能是 null @ lib/impact.js
- 页面路径必须复用 assemble 的 pageRelFor，不能另写一套 slug 规则 @ lib/impact.js
- 结果被 limit 截断时 total 与 truncated 必须一起报，不能静默截断 @ lib/impact.js

## 07 决策史

<!-- LORE_JOURNAL:START -->
暂无 journal 原子（跑 /lore:mine 补全）。
<!-- LORE_JOURNAL:END -->
