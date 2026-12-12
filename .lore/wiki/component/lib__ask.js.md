---
title: lib/ask.js
summary: ask 是 lore 的关键词检索：按词命中页面和节，直接给内容
last_updated: 2026-12-12
code_sha: cea08fe
atoms: 4
commits: 4
map_fp: ebf6505f28f7d51861f8ff9f57e335b428f6016725145d9b8d6b6cff5fe41be3
glossary_fp: 22b7597f16b6fc446b675943c9f13124c2b4e72c728a45ea3bca3461e573ff2f
module: lib/ask.js
layer: 1
layer_name: 编排层
tour_step: 0
---

# lib/ask.js

> 编排层 · 不在路线里 · 扇入 3 / 扇出 1

## 01 一句话

ask 是 lore 的关键词检索：按词命中页面和节，直接给内容

## 02 可以把它想成

**像图书馆的卡片目录：每页的标题、摘要、页号被抄成一张索引卡，读者报一个词，管理员翻卡片找出命中的页，再把那一节的原文直接抽出来摊在桌上。**

这个比方在哪里不成立：卡片上只抄了标题、摘要、页号和模块名，正文一个字没抄，所以读者问一个只在正文里出现过的词，翻遍卡片也找不到；而卡片本身得先由 sync 生成，没生成过，整个目录就是空的。

## 03 30 秒看懂

ask 是 lore 的关键词检索：敲几个词，它只读 .lore/wiki/.manifest.json 这份页面目录，把查询拆成词，去每页的标题、摘要、页 id、模块名里匹配，命中按分数排序。命中到节时（标题含词，或直接写 07 这种节号），它把该节正文切一段贴出，最多 1500 字，超了提示改用 lore_page 取全节。加 --paths 只输出 path#节，方便脚本接。manifest 缺失要先跑一次 sync。

## 04 它在全局里的位置

- 层：编排层（依赖深度第 2 层）
- 深度：1 · 扇入 / 扇出：3 / 1
- 路线：不在路线里

| 关系 | 模块 | 说明 |
| --- | --- | --- |
| 它用谁 | `lib/section.js` | 本模块 import 的模块（顺着依赖读的下一步） |
| 谁用它 | `lib/lorehook.js` · `lib/payloads.js` · `server.js` | 依赖本模块的模块（入边） |
| 它用到的外部包 | `fs` · `path` · `url` | 本模块 import 的外部包（不计入扇入 / 扇出） |

## 05 入口与约定

- 源文件：`lib/ask.js`
- 解析：已抽取（js）
- 对外出口：`formatHits` · `searchPages`（共 2 个）
- 符号规模：函数 3 · 共 3 个符号
- 入口分：1（一层深）
- 外部依赖：`fs` · `path` · `url`（共 3 个）
- 未解析的引用：无

## 06 坑与边界

- 搜索域只有标题、摘要、页 id 和模块名，正文不进检索，正文里的词搜不到 @ lib/ask.js
- 节级命中只看小节标题含词或节号匹配，小节正文本身不参与打分 @ lib/ask.js
- manifest 缺失时直接报错退出，必须先跑一次 sync 生成页面目录 @ lib/ask.js
- formatHits 默认只出前 5 条命中，正文切片超过 1500 字就截断并提示改用 lore_page @ lib/ask.js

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
- `LORE_JOURNAL` —— 决策史占位令牌 LORE_JOURNAL 令牌，finalize 时展开成真正的决策史正文。
- `START` —— 页面 HTML 注释里的 START 标记，标出自动生成的决策史内容的开头，和 END 成对。
- `deep` —— 配置里 deep 声明的源文件级子模块，比 code_root 更细一层的深度页面。
- `doctor` —— 体检模块与 lore doctor 命令：只读检查 hook 指向、捕获率、断流天数等健康状况。
- `fs` —— Node 内置的文件系统模块 node:fs，读写本地文件用的。
- `journal` —— 记录层：.lore/journal 下只追加的 ndjson，存原子与确认记录。
- `mine` —— 挖掘命令：从 git 提交、changelog 等来源批量补写 journal 原子。
- `sync` —— lore 的同步流程（sync plan/write/finalize）：扫描仓库并刷新 wiki 页面与 manifest。
