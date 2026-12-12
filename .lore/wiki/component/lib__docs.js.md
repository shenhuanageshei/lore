---
title: lib/docs.js
summary: 把仓库里的文档、变更日志和踩坑记录搬成静态 wiki 页面
last_updated: 2026-12-12
code_sha: cea08fe
atoms: 14
commits: 14
map_fp: 45ca99286087c1a12a7feab4e56ad9bb594571898c89fb7013bb28762114c5f5
glossary_fp: 4789cd90bafa039e93423aeab6e5195cad4c5dd4ea809de2ba2b9743a4d576b8
module: lib/docs.js
layer: 1
layer_name: 编排层
tour_step: 0
---

# lib/docs.js

> 编排层 · 不在路线里 · 扇入 2 / 扇出 2

## 01 一句话

把仓库里的文档、变更日志和踩坑记录搬成静态 wiki 页面

## 02 可以把它想成

**像给一堆散落的笔记本做目录卡：翻目录、抽标题、抄首段、贴标签，最后整柜重排一次。**

这个比方在哪里不成立：一旦某篇文档不在 docs/ 下、或 CLAUDE.md 不在仓库根，目录卡就漏页；而每次重建都先清空整柜，手工加的卡片会被丢掉。

## 03 30 秒看懂

lib/docs.js 是零依赖的文档轴提取器：把 docs/ 下的 md 文件、CHANGELOG、README、ROADMAP，以及 CLAUDE.md（给 Anthropic 的编码助手 Claude Code 用的项目说明书）里的踩坑段落，各转成一页静态 wiki。标题取 frontmatter 或首个一级标题，摘要取首段，日期从文件名里抠。buildDocsAxis 先删掉整个 wiki/docs 目录再重建，组别由路径语义决定。整条链不走大语言模型（LLM，即靠大规模语料训练出来的文本生成模型），纯字符串规则，所以结果稳定可复现。

## 04 它在全局里的位置

- 层：编排层（依赖深度第 2 层）
- 深度：2 · 扇入 / 扇出：2 / 2
- 路线：不在路线里

| 关系 | 模块 | 说明 |
| --- | --- | --- |
| 它用谁 | `lib/init.js` · `lib/manifest.js` | 本模块 import 的模块（顺着依赖读的下一步） |
| 谁用它 | `lib/homeseg.js` · `lib/map.js` | 依赖本模块的模块（入边） |
| 它用到的外部包 | `fs` · `path` | 本模块 import 的外部包（不计入扇入 / 扇出） |

## 05 入口与约定

- 源文件：`lib/docs.js`
- 解析：已抽取（js）
- 对外出口：`buildDocsAxis` · `changelogExtractor` · `docGroup` · `docsExtractor` · `extractDate` · `extractSummary` · `extractTitle` · `pairDocs` · `pitfallsExtractor` · `readmeExtractor` · `renderDocsPage` · `roadmapExtractor` …共 13 个（已列前 12 个）
- 符号规模：函数 15 · 常量 6 · 共 21 个符号
- 入口分：1（一层深）
- 外部依赖：`fs` · `path`（共 2 个）
- 未解析的引用：无

## 06 坑与边界

- rmSync 每次先 nukes 整个 wiki/docs 再重建，手工改过的生成页会被静默抹掉 @ lib/docs.js
- findMetaDoc 只在仓库根和一层子目录里找元文档，CHANGELOG 埋得更深就整页收不到 @ lib/docs.js
- CLAUDE.md（给 Anthropic 编码助手 Claude Code 看的项目说明书）必须放仓库根，且踩坑段要写成 **问题**/**修复**/**预防** 三行标签才抓得到 @ lib/docs.js
- slugifyDocPath 把目录分隔符换成连字符，同名目录与同名文件可能撞 id 并被静默覆盖 @ lib/docs.js
- docGroup 只认路径里 specs/plans/api 这类语义目录名，认不出的一律塞进「其它」组 @ lib/docs.js
- 提取链不调大语言模型（LLM，即大规模语料训练出的文本生成模型），摘要就是原文首段，不通顺也不修饰 @ lib/docs.js

## 07 决策史

<!-- LORE_JOURNAL:START -->
- **feat(docs): changelogExtractor accepts '## title (date)' style — real-world changelogs vary** — threat-intel's CHANGELOG uses '## 标题 (2026-06-11)', not Keep-a-Changelog (a89d68c, 2026-06-12)
- **feat(docs): meta-doc extractors find subdir CHANGELOG/README/ROADMAP** (f91db65, 2026-06-12)
- **feat(docs): generic docGroup — meta docs pinned top, semantic dir mapping (specs/plans/debugging/api/arch/notes)** (bdb9aa9, 2026-06-12)
- **feat(docs): materialize group + paired_plan into docs-page frontmatter** (f9b6762, 2026-06-10)
- **feat(docs): docGroup heuristic + spec/plan pairing by date+slug** (d382804, 2026-06-10)
- **feat(docs): buildDocsAxis returns specs sorted by date desc** (c7187a7, 2026-06-05)
- **feat(docs): renderDocsPage embeds full body + plain-text source ref (no 404)** (2c3158e, 2026-06-05)
- **feat(docs): extractors carry source body for embedding** (cd62734, 2026-06-05)
- **fix(docs): no empty docs axis when zero specs; tolerate trailing-slash glob** (93aa86f, 2026-06-05)
- **feat(docs): buildDocsAxis (nuke-rebuild wiki/docs from current files)** (171f2b5, 2026-06-05)
- **feat(docs): renderDocsPage (front-matter + source link + entries)** (11d0225, 2026-06-05)
- **feat(docs): pitfallsExtractor (CLAUDE.md Problem/Fix/Prevention)** (32f3f87, 2026-06-05)
- **feat(docs): changelogExtractor (versions → one folded spec)** (b1c1ea6, 2026-06-05)
- **feat(docs): docsExtractor (docs/**/*.md → page specs)** (65d6ab6, 2026-06-05)
<!-- LORE_JOURNAL:END -->

## 08 本页用到的词

- `LLM` —— 大语言模型，lore 靠它读源码并重写 wiki 页面
- `README` —— 仓库根目录的项目说明文档，介绍这是什么、怎么用
- `ROADMAP` —— 项目规划文档，列出接下来要做的功能和进度
