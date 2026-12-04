---
title: lib/map.js
summary: 把源码抽成模块依赖图，再分层打分排出阅读路线
last_updated: 2026-12-04
code_sha: b52fbe1
atoms: 0
commits: 0
module: lib/map.js
layer: 1
layer_name: 编排层
tour_step: 8
---

# lib/map.js

> 编排层 · 路线第 8 步 · 扇入 2 / 扇出 2

## 01 一句话

把源码抽成模块依赖图，再分层打分排出阅读路线

## 02 可以把它想成

**像给代码仓库画地铁线路图：每个源文件是一站，import 是轨道，分层是线路分区，入口是换乘大站，tour 就是给新人的参观动线。**

这个比方在哪里不成立：地铁图能照出真实到站顺序，这里不能：解析不到的 import 进 unresolved（轨道画不出来）；依赖成环的模块深度取兜底值（没有明确起点）；外部包被并进 upstream 却不计入扇入扇出（换乘站不参与客流统计）。

## 03 30 秒看懂

lib/map.js 是编排层中枢：先用内置抽取器（零 AI、零依赖）读出每个源文件的 import、符号和导出，按语言把 specifier 解析成模块边，文件级聚合成模块（deep 配置可把跨 root 同基名合并）。再算拓扑（扇入扇出、深度），按深度分入口层/编排层/基础层，给入口打分，最后从最高分入口 BFS 出最多 15 步阅读路线。结果写成 map.json，解析不到的 import 逐条记进 unresolved，绝不静默丢弃。

## 04 它在全局里的位置

- 层：编排层（第 2 层）
- 深度：1 · 扇入 / 扇出：2 / 2
- 路线：第 8 步（编排层 · 扇入 2 · 第 2 层）

| 关系 | 模块 | 说明 |
| --- | --- | --- |
| 它用谁 | `lib/config.js` · `lib/source.js` | 本模块 import 的模块（顺着依赖读的下一步） |
| 谁用它 | `child_process` · `fs` · `lib/cli.js` · `lib/sync.js` · `path` · `url` | 依赖 / 触发本模块的模块（入边） |
| 同一层 | `lib/ask.js` · `lib/assemble.js` · `lib/atom.js` · `lib/backend.js` · `lib/config.js` · `lib/confirm.js` · `lib/cost.js` · `lib/doctor.js` · `lib/evidence.js` · `lib/fold.js` · `lib/glossary.js` · `lib/graph.js` · `lib/human.js` · `lib/init.js` · `lib/journal.js` · `lib/lint.js` · `lib/manifest.js` · `lib/migrate.js` · `lib/mine.js` · `lib/noise.js` · `lib/note.js` · `lib/registry.js` · `lib/repos.js` · `lib/runner.js` · `lib/section.js` · `lib/serve.js` · `lib/source.js` · `lib/sync.js` · `lib/syncstate.js` · `lib/write.js` · `server.js` | 都属于「编排层」 |

## 05 入口与约定

- 源文件：`lib/map.js`
- 解析：已抽取（js）
- 未解析的引用：无

## 06 坑与边界

- 缓存坏掉和抽取器升级是两回事：JSON 解析失败才算 corrupt 并全量重算，版本不匹配只是正常升级，corrupt 保持 false。cache.corrupt @ lib/map.js
- deep 合并必须复用已有分组而不是覆盖成新集合，否则后一个 root 会把前一个 root 的源弄丢。deepGroups @ lib/map.js
- 字符串里写 import 语句会被误当依赖；靠 maskCode 抹掉字符串内容再找关键字，specifier 从原文同偏移取回。maskCode @ lib/map.js
- .json/.css 这类真实存在但不是模块的资产既不建边也不进 unresolved，否则失败清单被噪声淹没。asset @ lib/map.js
- 方向别搞反：downstream 是本模块 import 的模块（顺着依赖读的下一步），upstream 是依赖本模块的（入边）。downstream @ lib/map.js
- 配置漂移必须可见：未知层名或未知模块在分层时直接抛错，不静默忽略。assignLayers @ lib/map.js
- 扇出为 0 不算「扇出前 10%」；纯环无入口时取扇出最大者兜底，环岛统一落在最深一层不冒充入口。scoreEntries @ lib/map.js
- Python 绝对 import 只看文本分不出本仓与第三方，命中多个候选文件就记 unresolved，不猜一个。resolvePython @ lib/map.js

## 07 决策史

<!-- LORE_JOURNAL:START -->
暂无 journal 原子（跑 /lore:mine 补全）。
<!-- LORE_JOURNAL:END -->
