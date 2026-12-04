---
title: lib/lint.js
summary: 五道确定性闸加处置记录，给 lore 页面判红
last_updated: 2026-12-04
code_sha: b52fbe1
atoms: 15
commits: 15
module: lib/lint.js
layer: 1
layer_name: 编排层
tour_step: 0
---

# lib/lint.js

> 编排层 · 不在路线里 · 扇入 2 / 扇出 7

## 01 一句话

五道确定性闸加处置记录，给 lore 页面判红

## 02 可以把它想成

**像机场安检的多道闸门：行李（页面）依次过 X 光、证件核验、人脸比对（结构、术语、类比、长度各一道），每道闸自己盖章盖戳放行或拦下，不合格的行李走不到登机口。**

这个比方在哪里不成立：真安检还有人工复检和主观裁量，这里全是确定性规则，规则漏了就是漏了；而且比喻里没有「模型被替换」和「冷读者小测」这两类靠人或模型裁定的关口——它们不在闸门台上，而在写页产物和 gates.json 的历史记录里。

## 03 30 秒看懂

lib/lint.js 是 lore 的质量闸门。它读页面、map.json、glossary.json 和写页产物，跑结构、术语、类比、长度、决策史、坑等检查，每条不合格都产出一条带稳定 id 的 warning。它不调 AI、不看时钟，同一份输入必得同一份结果。warning 全部写进 .state/gates.json：waived 带理由算处理过，fixed 只有 warning 真消失才算修好，其余算未处理。地图、术语表、gates 坏了都报到 summary，不静默当没问题。

## 04 它在全局里的位置

- 层：编排层（第 2 层）
- 深度：1 · 扇入 / 扇出：2 / 7
- 路线：不在路线里

| 关系 | 模块 | 说明 |
| --- | --- | --- |
| 它用谁 | `lib/assemble.js` · `lib/config.js` · `lib/fold.js` · `lib/glossary.js` · `lib/manifest.js` · `lib/source.js` · `lib/write.js` | 本模块 import 的模块（顺着依赖读的下一步） |
| 谁用它 | `crypto` · `fs` · `lib/coldreader.js` · `path` · `server.js` · `url` | 依赖 / 触发本模块的模块（入边） |
| 同一层 | `lib/ask.js` · `lib/assemble.js` · `lib/atom.js` · `lib/backend.js` · `lib/config.js` · `lib/confirm.js` · `lib/cost.js` · `lib/doctor.js` · `lib/evidence.js` · `lib/fold.js` · `lib/glossary.js` · `lib/graph.js` · `lib/human.js` · `lib/init.js` · `lib/journal.js` · `lib/manifest.js` · `lib/map.js` · `lib/migrate.js` · `lib/mine.js` · `lib/noise.js` · `lib/note.js` · `lib/registry.js` · `lib/repos.js` · `lib/runner.js` · `lib/section.js` · `lib/serve.js` · `lib/source.js` · `lib/sync.js` · `lib/syncstate.js` · `lib/write.js` · `server.js` | 都属于「编排层」 |

## 05 入口与约定

- 源文件：`lib/lint.js`
- 解析：已抽取（js）
- 未解析的引用：无

## 06 坑与边界

- 决策史哨兵只查 07 那一节，整页扫会把术语页正文里讲解令牌的字面量误判成没折叠，见 lintUnfolded @ lib/lint.js
- 陈旧度按该页源范围内动过的提交数算，用全仓口径会把源文件从没变过的页误报成 behind 233，见 lintStale @ lib/lint.js
- 跨 root 同基名的源范围要取并集，last-wins 覆盖会漏掉一个源、那个源改动时就不报脏，见 componentScopes @ lib/lint.js
- warning 标了 fixed 但它仍然出现时按未处理算，不能靠一句「已修」把欠账抹掉，见 applyDispositions @ lib/lint.js
- 术语判定前先折小写，CLAUDE 与 Claude 分开算会让同一个词各报一条，见 lintTerminology @ lib/lint.js
- 页面自身的模块名只对本页豁免，同一个词出现在别的页仍要照常判定，绝不做全局白名单，见 selfModuleTerms @ lib/lint.js
- map.json、glossary.json、gates.json 读坏要报到 summary，坏文件不能当没问题悄悄跳过，见 lint @ lib/lint.js

## 07 决策史

<!-- LORE_JOURNAL:START -->
- **fix(scope): 跨 root 同基名 deep 的源范围改取并集，不再 last-wins 丢覆盖** — config.deep 里两个不同 root 下的同名模块（m3_nlp/pipeline.py 与 (1badf70, 2026-10-20)
- **fix(doctor,lint,cli,shell): 审计修复轮 A —— D1 踩坑可见性 / D9 lint 规则 / D5 portal base / D8 bin / --root 校验** — D1：doctor 增按 kind 统计的踩坑数，与 refs.pitfall 两个口径分列（此前只数 refs.pitfall 恒 0， (aad8c01, 2026-09-09)
- **fix(lint): stale 改源范围口径 —— 与 planSync 同一判定，消除全仓提交数误报** — lintStale 原来对任何 code_sha != HEAD 的页都报 stale、behind = 全仓提交数： (0e361d1, 2026-09-08)
- **fix(lint): surface theme-id-reserved-separator warning on clean repos (print outside else) + split test** (4df9324, 2026-08-06)
- **feat(lint): theme-deep diagnostics (config + page-level) + reserved-separator non-blocking warning** (566112b, 2026-08-06)
- **fix(lint): tighten deep diagnostics — explicit collision branch, dedup, dir-pin guard** — - lintDeepConfig: 显式 deep-source-collision 分支 + 未知 kind 抛错（不再静默 catch-all 误标） (4e4bc5b, 2026-08-05)
- **feat(lint): base-id deep entry ids + actionable disambiguation diagnostics** (d435219, 2026-08-04)
- **fix(lint): validate deep source config** (e652724, 2026-07-12)
- **feat(lint,manifest,shell): two-tier quality gate — deep pages missing 机制详解 become visible** — Companion to missing-diagram. Deep pages (config deep submodules) must (c72c8a7, 2026-06-13)
- **feat(lint,manifest,shell): missing-diagram quality gate — component/flow 缺架构图变可见** — sync 的架构图是执行 agent 写的、会漏（jpm 6 页全漏，浏览才发现）。 (06f1046, 2026-06-13)
- **feat(lint): mermaid syntax heuristics (5th check) + fix orphan/unfolded false positives** — - mermaidIssues/lintMermaid: catch reserved node ids (graph[...]), broken (eef82cd, 2026-06-10)
- **fix(sync): fold journal into exactly-once {{LORE_JOURNAL}} token; lint flags survivors** — finalizeSync replaced only the FIRST {{LORE_JOURNAL}} via String.replace(string, fn), (f3578a0, 2026-06-04)
- **feat(lint): CLI prints drift report (exit 0, advisory)** (5c9b40b, 2026-06-03)
- **feat(lint): lintStale + lint orchestrator (config/wiki/git, read-only)** (94b8074, 2026-06-03)
- **feat(lint): lintOrphans + lintMissing (page↔code_root diff)** (8ee9658, 2026-06-03)
<!-- LORE_JOURNAL:END -->
