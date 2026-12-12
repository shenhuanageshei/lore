---
title: lib/home.js
summary: 首页由仓库地图零AI渲染：分层、路线、统计、未解析引用
last_updated: 2026-12-12
code_sha: b52fbe1
atoms: 4
commits: 3
map_fp: b6f5daa81e238cf8ca5768c4bd3a02ee19c6e460857ce83dc09bd18043699a7b
glossary_fp: 3dd39eb878cb76e2c44cfd466ad64a71bc7b6b1be5ae587d940f09488fcee7bb
module: lib/home.js
layer: 1
layer_name: 编排层
tour_step: 0
---

# lib/home.js

> 编排层 · 不在路线里 · 扇入 1 / 扇出 1

## 01 一句话

首页由仓库地图零AI渲染：分层、路线、统计、未解析引用

## 02 可以把它想成

**像自动排版的仓库封面海报：地图是底片，首页是机器印出来的一页目录**

这个比方在哪里不成立：海报上没有对应插图时——模块找不到对应 wiki 页，只能把模块名当普通文字印上去

## 03 30 秒看懂

首页不是手写出来的：renderHomeFromMap 读仓库地图 map.json 和 manifest，用零 AI 的方式拼出 markdown——抬头是标题加一句话定位占位符，下面依次是阅读路线、三层模块清单、模块/依赖边/入口/未解析的统计数字、解析不到的 import 逐条列出、文档页链接。模块名按 component 轴的页面索引去查，命中就变成 wiki 双链，查不到就退成代码字面量，绝不伪造链接。落地时把 {{LORE_HOME_STATUS}} 换成带哨兵注释的状态块，之后重跑 sync 就地替换那块，不会越堆越多。

## 04 它在全局里的位置

- 层：编排层（依赖深度第 2 层）
- 深度：2 · 扇入 / 扇出：1 / 1
- 路线：不在路线里

| 关系 | 模块 | 说明 |
| --- | --- | --- |
| 它用谁 | `lib/homeseg.js` | 本模块 import 的模块（顺着依赖读的下一步） |
| 谁用它 | `lib/sync.js` | 依赖本模块的模块（入边） |

## 05 入口与约定

- 源文件：`lib/home.js`
- 解析：已抽取（js）
- 对外出口：`DECISION_FIFTH_MARGIN` · `DECISION_MAX_SHOWN` · `DECISION_MIN_SHOWN` · `DECISION_VETO_WORDS` · `HOME_LEDE_TOKEN` · `HOME_STATUS_TOKEN` · `decisionScore` · `defaultHomePage` · `finalizeHomeText` · `homeMarkdownStats` · `keyModulesOfLayer` · `renderHomeFromMap` …共 13 个（已列前 12 个）
- 符号规模：函数 18 · 常量 12 · 共 30 个符号
- 入口分：2（一层深；扇入后 25%）
- 外部依赖：无
- 未解析的引用：无

## 06 坑与边界

- 占位符只换一次：首页落地后 {{LORE_HOME_STATUS}} 就消失，之后靠哨兵注释定位状态区；哨兵被手工删掉，finalize 会在文末再插一块状态区 HOME_STATUS_TOKEN @ lib/home.js
- 模块链接只查 component 轴：依次试全名、文件名、去扩展名名，都对不上就退成反引号代码字面量而不是假链接 linkForModule @ lib/home.js
- 空段连标题一起省略：docs 里没有 pitfalls 就不出现调试段，旧版 fallback [[INDEX]] 已删除 section @ lib/home.js
- 分层按 layer 数值升序，缺 layer 当 0；层名缺失时回退成「第 N 层」，N 是 layer+1 layerGroups @ lib/home.js
- 首页正文完全来自 map.json 与 manifest，LLM 只填一句话定位；想改首页结构得改数据而不是改模板 renderHomeFromMap @ lib/home.js
- defaultHomePage 是旧首页渲染器，只作回退，别把它当现行首页的来源 defaultHomePage @ lib/home.js

## 07 决策史

<!-- LORE_JOURNAL:START -->
- **首页 AI 段恢复提示+一键重写+自动档** — owner 指出改造前就是这套：提交后页面提示需要更新/重写，另配自动档可自动重写；本次不该丢。补回时守住提交钩子零 AI 的硬约束：检测只比材料哈希、不调模型；生成只走 lore home / POST /api/home/refresh / 自动档三条路径。 (2026-12-06) <span class="atom-id" title="note:mxbzuuhlu40fyo">note:mxbzuuhlu40fyo</span>
- **feat(home): scaffold HOME with architecture-overview placeholder, drop hardcoded tool-flow mermaid** (e5b881b, 2026-06-16)
- **fix(home): omit empty HOME sections instead of INDEX fallback** (88c0515, 2026-06-07)
- **feat(sync): generate human home page** (19aa253, 2026-06-05)
<!-- LORE_JOURNAL:END -->

## 08 本页用到的词

- `AI` —— 大模型：lore 用它生成术语、地图和页面正文
- `LLM` —— 大语言模型，lore 靠它读源码并重写 wiki 页面
