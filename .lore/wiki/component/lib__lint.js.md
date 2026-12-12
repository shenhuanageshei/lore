---
title: lib/lint.js
summary: lint 是 lore 的质量闸门：查页面漂移、结构、术语与坑
last_updated: 2026-12-12
code_sha: 05ea1c2
atoms: 15
commits: 15
map_fp: 9dc5809b34d762c9f744e0965e87efc28a669392d5a145aa0df8f4f5b59517b0
glossary_fp: a40d0db3c65fb68ac03911bf302849f6a3ab1504400b6e7b2fba77c50754ea6a
module: lib/lint.js
layer: 1
layer_name: 编排层
tour_step: 10
---

# lib/lint.js

> 编排层 · 路线第 10 步 · 扇入 4 / 扇出 8

## 01 一句话

lint 是 lore 的质量闸门：查页面漂移、结构、术语与坑

## 02 可以把它想成

**像出版社的终审台：稿件（页面）送进来，逐道过结构、术语、类比、长度、决策史、坑、写作这几道闸；每道闸只在稿件和台账（map、glossary、gates）之间比对，不问作者本人，也不看日历。闸口挂的每张告警牌子都带固定编号，下次再来销账还得凭这张牌子。**

这个比方在哪里不成立：类比在「一句 fixed 就能销账」这点失效：牌子带号归带号，闸口只认台账里的处置记录，编号对不上照红；同理闸门读的是写页产物和 map，不读你脑子里的意图，页面看着新也算它没动过。

## 03 30 秒看懂

lint 是 lore 的质量闸门。输入 lore 目录和 config.yml，输出漂移、孤儿、缺页、未折叠清单，外加结构、术语、类比、长度、决策史、坑、写作这几道闸的告警。判红只读页面、map.json、glossary.json 和写页产物，不调 AI、不看时钟，同一份仓库跑两次结果一样。页是否落后于代码，看该页源范围内从 HEAD 之后动过几次。每条告警带稳定 id，能被 gates.json 里上一轮的 fixed 或 waived 记录认领；没有记录一律算未处理，通过要求无未处理告警且无 blocked。map、glossary、gates 读坏报进 summary，不当没问题。

## 04 它在全局里的位置

- 层：编排层（依赖深度第 2 层）
- 深度：1 · 扇入 / 扇出：4 / 8
- 路线：第 10 步（编排层 · 扇入 4 · 依赖深度第 2 层）

| 关系 | 模块 | 说明 |
| --- | --- | --- |
| 它用谁 | `lib/assemble.js` · `lib/config.js` · `lib/fold.js` · `lib/glossary.js` · `lib/manifest.js` · `lib/section.js` · `lib/source.js` · `lib/write.js` | 本模块 import 的模块（顺着依赖读的下一步） |
| 谁用它 | `lib/cli.js` · `lib/coldreader.js` · `lib/runner.js` · `server.js` | 依赖本模块的模块（入边） |
| 它用到的外部包 | `crypto` · `fs` · `path` · `url` | 本模块 import 的外部包（不计入扇入 / 扇出） |

## 05 入口与约定

- 源文件：`lib/lint.js`
- 解析：已抽取（js）
- 对外出口：`applyDispositions` · `buildGates` · `componentScopes` · `gatesPath` · `hasSymbolAnchor` · `inInlineCode` · `isCodeSymbolTerm` · `lint` · `lintAnalogy` · `lintDecisionHistory` · `lintDeepConfig` · `lintLength` …共 25 个（已列前 12 个）
- 符号规模：函数 52 · 常量 12 · 共 64 个符号
- 入口分：2（一层深；扇出前 10%）
- 外部依赖：`crypto` · `fs` · `path` · `url`（共 4 个）
- 未解析的引用：无

## 06 坑与边界

- 决策史哨兵只查 07 那一节，整页扫会把术语页正文里讲解令牌的字面量误判成没折叠，见 lintUnfolded @ lib/lint.js
- 陈旧度按该页源范围内动过的提交数算，用全仓口径会把源文件从没变过的页误报成 behind 233，见 lintStale @ lib/lint.js
- 跨 root 同基名的源范围要取并集，last-wins 覆盖会漏掉一个源、那个源改动时就不报脏，见 componentScopes @ lib/lint.js
- warning 标了 fixed 但它仍然出现时按未处理算，不能靠一句「已修」把欠账抹掉，见 applyDispositions @ lib/lint.js
- 术语判定前先折小写，CLAUDE 与 Claude 分开算会让同一个词各报一条，见 lintTerminology @ lib/lint.js
- 页面自身的模块名只对本页豁免，同一个词出现在别的页仍要照常判定，绝不做全局白名单，见 selfModuleTerms @ lib/lint.js
- map.json、glossary.json、gates.json 读坏要报到 summary，坏文件不能当没问题悄悄跳过，见 lint @ lib/lint.js
- trailer-only 闸只查已盖章的页，未 finalize 的页不查，别拿空报告当通过，见 lintTrailerOnly @ lib/lint.js
- git 不可用时整道漂移闸被跳过，没报 stale 不等于页面没落后，见 lint @ lib/lint.js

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

## 08 本页用到的词

- `AI` —— 大模型：lore 用它生成术语、地图和页面正文
- `HEAD` —— git 当前分支最新的那个提交，用来判断某页是否落后于代码。
