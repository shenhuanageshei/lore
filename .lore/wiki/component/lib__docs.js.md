---
title: lib/docs.js
summary: 从仓库 markdown 里确定性抽出可渲染的页面对象
last_updated: 2026-12-04
code_sha: 1d79eb2
atoms: 14
commits: 14
module: lib/docs.js
layer: 0
layer_name: 入口层
tour_step: 0
---

# lib/docs.js

> 入口层 · 不在路线里 · 扇入 0 / 扇出 2

## 01 一句话

从仓库 markdown 里确定性抽出可渲染的页面对象

## 02 可以把它想成

**像给一堆散落的文档装订成册：目录扫描定页序，frontmatter 拆书名与内容摘要，最后按语义贴上分类标签。**

这个比方在哪里不成立：装订只认固定规矩——前缀必须是 docs、日期必须藏在文件名里、分类靠预设关键词表、CHANGELOG 标题必须带版本号或日期、踩坑必须写那三个英文标签；规矩一变就漏页或丢字段。

## 03 30 秒看懂

lib/docs.js 是 docs 轴的确定性抽取器：不调 LLM、不写文件，只把仓库里的 markdown 变成统一的页面对象。它递归扫 docs 目录，按文件名排序、跳过隐藏项、只收 .md，再用 parseFrontmatter 拆出标题和摘要。CHANGELOG、README、ROADMAP、CLAUDE.md 踩坑记录各有专门的抽取器，元文档在哪儿由 init.js 的 findMetaDoc 去找。docGroup 按路径把页面归到设计、计划、架构等组，pairDocs 用日期加 slug 把 specs 和 plans 配成一对。

## 04 它在全局里的位置

- 层：入口层（第 1 层）
- 深度：0 · 扇入 / 扇出：0 / 2
- 路线：不在路线里

| 关系 | 模块 | 说明 |
| --- | --- | --- |
| 它用谁 | `lib/init.js` · `lib/manifest.js` | 本模块 import 的模块（顺着依赖读的下一步） |
| 谁用它 | `fs` · `path` | 依赖 / 触发本模块的模块（入边） |
| 同一层 | `lib/cli.js` · `lib/coldreader.js` · `lib/fingerprint.js` · `lib/hook.js` · `lib/lorehook.js` · `lib/mcp.js` · `lib/portal.js` | 都属于「入口层」 |

## 05 入口与约定

- 源文件：`lib/docs.js`
- 解析：已抽取（js）
- 未解析的引用：无

## 06 坑与边界

- 抽取根目录写死成 docs 前缀，换成别的目录就返回空数组 @ docsExtractor @ lib/docs.js
- 日期只在文件名里找 yyyy-mm-dd，文件一改名日期就丢 @ extractDate @ lib/docs.js
- 摘要取正文第一段，超过 200 字会被截断并补省略号 @ extractSummary @ lib/docs.js
- 分组靠 SEMANTIC_DIR 关键词表，目录改名就掉进「其它」组 @ docGroup @ lib/docs.js
- CHANGELOG 的二级标题必须带版本号或日期，否则整条被跳过 @ changelogExtractor @ lib/docs.js
- 踩坑只认 **Problem**、**Fix**、**Prevention** 三标签格式，标签写错就抽不出 @ pitfallsExtractor @ lib/docs.js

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
