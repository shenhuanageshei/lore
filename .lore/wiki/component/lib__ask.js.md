---
title: lib/ask.js
summary: 按关键词在 manifest 里找页，命中节直接给内容切片
last_updated: 2026-12-04
code_sha: f4c34b4
atoms: 4
commits: 4
module: lib/ask.js
layer: 1
layer_name: 编排层
tour_step: 0
---

# lib/ask.js

> 编排层 · 不在路线里 · 扇入 2 / 扇出 1

## 01 一句话

按关键词在 manifest 里找页，命中节直接给内容切片

## 02 可以把它想成

**像图书馆目录检索台：只翻卡片（标题、摘要、页号、模块名）找书号，再把被点到的那一节原文抽出来给你，而不是整本搬过来。**

这个比方在哪里不成立：卡片上没有的字就翻不到（正文里的词搜不出来）；找不到目录本（manifest 缺失）就直接报错不干活；卡片写着「07」这类节号能定位到具体节，但节内容太长时只给前 1500 字。

## 03 30 秒看懂

ask.js 是检索层：拿 manifest 当索引，把查询小写后按空格切词，先在每页的标题+摘要+页 id+模块 id 里数命中词数，再在每节标题上数一遍；查询里带「07」这类节号会额外加分。两项相加为分数，>0 即命中，并记下命中的节标题。结果按分数降序、同分按 path 字典序排。formatHits 默认只输出前 5 条，并把命中节的原文切片直接贴出（超 1500 字截断），--paths 模式只列 path#section 给脚本用。

## 04 它在全局里的位置

- 层：编排层（第 2 层）
- 深度：1 · 扇入 / 扇出：2 / 1
- 路线：不在路线里

| 关系 | 模块 | 说明 |
| --- | --- | --- |
| 它用谁 | `lib/section.js` | 本模块 import 的模块（顺着依赖读的下一步） |
| 谁用它 | `fs` · `lib/lorehook.js` · `lib/mcp.js` · `path` · `url` | 依赖 / 触发本模块的模块（入边） |
| 同一层 | `lib/assemble.js` · `lib/atom.js` · `lib/backend.js` · `lib/config.js` · `lib/confirm.js` · `lib/cost.js` · `lib/doctor.js` · `lib/evidence.js` · `lib/fold.js` · `lib/glossary.js` · `lib/graph.js` · `lib/human.js` · `lib/init.js` · `lib/journal.js` · `lib/lint.js` · `lib/manifest.js` · `lib/map.js` · `lib/migrate.js` · `lib/mine.js` · `lib/noise.js` · `lib/note.js` · `lib/registry.js` · `lib/repos.js` · `lib/runner.js` · `lib/section.js` · `lib/serve.js` · `lib/source.js` · `lib/sync.js` · `lib/syncstate.js` · `lib/write.js` · `server.js` | 都属于「编排层」 |

## 05 入口与约定

- 源文件：`lib/ask.js`
- 解析：已抽取（js）
- 未解析的引用：无

## 06 坑与边界

- manifest缺失时 CLI 直接 exit 1 并提示先跑 /lore:sync，不会自动重建 @ lib/ask.js
- 搜索域只有标题、摘要、页 id、模块 id，正文里的词一律搜不到 @ lib/ask.js
- INDEX 轴在遍历时被整条跳过，索引页自己搜不出来 @ lib/ask.js
- 排序只按分数再按 path 字典序，分数相同时的先后看着像巧合 @ lib/ask.js
- 节切片超 1500 字被截断，要全文必须改走 lore_page @ lib/ask.js
- readPage 读不到页时错误被吞掉，输出只剩标题行、内容静默消失 @ lib/ask.js
- 查询按空格切词，中文连写成一整串去子串匹配，命中率比英文低得多 @ lib/ask.js
- 命中结果默认只输出前 5 条，第 6 条往后被静默丢掉，想要全量得自己调 limit @ lib/ask.js

## 07 决策史

<!-- LORE_JOURNAL:START -->
- **feat(ask/mcp): theme-deep children carry parent/kind metadata in search results** (0ea9456, 2026-08-06)
- **feat(ask): CLI returns section slices, not just paths — found page = answer in hand** — The wiki group burned tokens doing ask.js (path only) then Read whole page. (27a53ce, 2026-06-13)
- **feat(ask): section-level hits (+id in search haystack)** (15e8de2, 2026-06-11)
- **feat(ask): searchPages (manifest keyword retrieval) + CLI** (a2d92d0, 2026-06-03)
<!-- LORE_JOURNAL:END -->
