---
title: lib/ask.js
summary: 在 manifest 里按词搜页面，命中直接带出那一节
last_updated: 2026-12-04
code_sha: e223a1e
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

在 manifest 里按词搜页面，命中直接带出那一节

## 02 可以把它想成

**像查图书馆的目录卡：卡上只有书名和简介，命中后帮你翻到那一页。**

这个比方在哪里不成立：但它不搜正文——词得出现在标题、摘要、页 id 或模块名里才搜得到。

## 03 30 秒看懂

lib/ask.js 是 lore 的关键词检索层：读 .lore/wiki/.manifest.json 的节索引，把查询词按空格拆开，逐轴（跳过 INDEX）扫每页的标题、摘要、id、模块名打分，再看节标题是否命中，命中就把该节标题一起带出来。formatHits 默认只给前 5 条并附上那一节的正文切片（最多 1500 字），--paths 只吐 path#节号 方便脚本消费。它全程只读不改，是 MCP lore_ask、lorehook 注入档和 CLI 共用的底座。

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

- 搜索域只有标题、摘要、页 id、模块 id，正文里的词搜不到——想命中正文只能靠节标题 @ searchPages @ lib/ask.js
- INDEX 轴整轴被跳过，搜「索引」这类词永远零命中 @ searchPages @ lib/ask.js
- 节切片默认只给前 1500 字，超出就截断，完整那节要再走 lore_page 取 @ formatHits @ lib/ask.js
- 页文件读不到时切片静默变空，输出只剩一行标题，看不出是没内容还是没读到 @ formatHits @ lib/ask.js
- manifest 里没有的模块、层级、路线字段一律不补，命中结果只剩裸 id @ pageMetadata @ lib/ask.js

## 07 决策史

<!-- LORE_JOURNAL:START -->
- **feat(ask/mcp): theme-deep children carry parent/kind metadata in search results** (0ea9456, 2026-08-06)
- **feat(ask): CLI returns section slices, not just paths — found page = answer in hand** — The wiki group burned tokens doing ask.js (path only) then Read whole page. (27a53ce, 2026-06-13)
- **feat(ask): section-level hits (+id in search haystack)** (15e8de2, 2026-06-11)
- **feat(ask): searchPages (manifest keyword retrieval) + CLI** (a2d92d0, 2026-06-03)
<!-- LORE_JOURNAL:END -->

## 08 本页用到的词

- `CLI` —— 命令行界面：在终端敲命令来操作 lore 的方式，比如 lore ask、lore sync 这类子命令。
- `END` —— 页面 HTML 注释里的 END 标记，和 START 成对，圈出自动生成的决策史那段内容的结尾。
- `LORE_JOURNAL` —— 决策史占位令牌 {{LORE_JOURNAL}}，finalize 时展开成真正的决策史正文。
- `START` —— 页面 HTML 注释里的 START 标记，标出自动生成的决策史内容的开头，和 END 成对。
- `deep` —— 配置里 deep 声明的源文件级子模块，比 code_root 更细一层的深度页面。
- `doctor` —— 体检模块与 lore doctor 命令：只读检查 hook 指向、捕获率、断流天数等健康状况。
- `fs` —— Node 内置的文件系统模块 node:fs，读写本地文件用的。
- `journal` —— 记录层：.lore/journal 下只追加的 ndjson，存原子与确认记录。
- `mine` —— 挖掘命令：从 git 提交、changelog 等来源批量补写 journal 原子。
- `sync` —— lore 的同步流程（sync plan/write/finalize）：扫描仓库并刷新 wiki 页面与 manifest。
