---
title: lib/source.js
summary: 深度页条目 → 源码文件解析，并跨目录合并同基名
last_updated: 2026-12-04
code_sha: b52fbe1
atoms: 10
commits: 10
module: lib/source.js
layer: 1
layer_name: 编排层
tour_step: 13
---

# lib/source.js

> 编排层 · 路线第 13 步 · 扇入 4 / 扇出 0

## 01 一句话

深度页条目 → 源码文件解析，并跨目录合并同基名

## 02 可以把它想成

**像门牌认领：条目拿着名字去 deepRoot 目录里认领自己的源文件，认到一份算成功，认不到报缺失，同时认出好几份就不能替人瞎猜、直接报歧义。**

这个比方在哪里不成立：同一个基名在多个目录里各有一份时，认领逻辑会「一稿多投」——这时不能靠排序或后到覆盖决定，必须停下来把候选全交给人。

## 03 30 秒看懂

resolveDeepSource 在 deepRoot 目录里给条目找源文件：带代码扩展名的算显式条目，按原名精确匹配；裸名则按基名在代码扩展名集合里找，恰好一个算 ok，零个 missing，多个 ambiguous。resolveConfiguredDeep 先校验 deepRoot 必须落在某个 codeRoot 里且 realpath 不逃出仓库，再逐条产出 entries 与 issues。groupDeepEntriesByPage 把跨目录同基名的源合并进同一页，避免合并页静默过期。

## 04 它在全局里的位置

- 层：编排层（第 2 层）
- 深度：2 · 扇入 / 扇出：4 / 0
- 路线：第 13 步（编排层 · 扇入 4 · 第 3 层）

| 关系 | 模块 | 说明 |
| --- | --- | --- |
| 它用谁 | 无 | 本模块 import 的模块（顺着依赖读的下一步） |
| 谁用它 | `fs` · `lib/init.js` · `lib/lint.js` · `lib/map.js` · `lib/sync.js` · `path` | 依赖 / 触发本模块的模块（入边） |
| 同一层 | `lib/ask.js` · `lib/assemble.js` · `lib/atom.js` · `lib/backend.js` · `lib/config.js` · `lib/confirm.js` · `lib/cost.js` · `lib/doctor.js` · `lib/evidence.js` · `lib/fold.js` · `lib/glossary.js` · `lib/graph.js` · `lib/human.js` · `lib/init.js` · `lib/journal.js` · `lib/lint.js` · `lib/manifest.js` · `lib/map.js` · `lib/migrate.js` · `lib/mine.js` · `lib/noise.js` · `lib/note.js` · `lib/registry.js` · `lib/repos.js` · `lib/runner.js` · `lib/section.js` · `lib/serve.js` · `lib/sync.js` · `lib/syncstate.js` · `lib/write.js` · `server.js` | 都属于「编排层」 |

## 05 入口与约定

- 源文件：`lib/source.js`
- 解析：已抽取（js）
- 未解析的引用：无

## 06 坑与边界

- 裸名条目命中多份同名不同扩展的文件时不替用户猜，直接报 deep-source-ambiguous @ lib/source.js
- 跨 root 同基名必须成组合并进同一页，last-wins 覆盖会让合并页静默失鲜、该页既不报 stale 也不进重写工单 @ lib/source.js
- deepRoot 经 realpath 规范化后必须仍落在仓库与某个 codeRoot 内，否则整根报 deep-root-invalid @ lib/source.js
- order 为空的根必须跳过校验，否则全局扫 deep 配置会把父主题行误报成 deep-root-invalid @ lib/source.js

## 07 决策史

<!-- LORE_JOURNAL:START -->
- **fix(scope): 跨 root 同基名 deep 的源范围改取并集，不再 last-wins 丢覆盖** — config.deep 里两个不同 root 下的同名模块（m3_nlp/pipeline.py 与 (1badf70, 2026-10-20)
- **docs: theme-deep page syntax (sync.md, init scaffold, resolver vocab)** (15383cf, 2026-08-06)
- **feat(sync): planSync queues theme-deep children with per-source staleness** — planSync 建 theme-deep 子页 work item（canonical id parent--child，kind:deep， (caeb0e9, 2026-08-06)
- **fix(source): glob quotePath=false, symlink-escape check on glob results, fail-closed total budget** (cc71768, 2026-08-06)
- **feat(source): theme-deep source resolution — literal fs + git-pathspec globs, budgets, config validation** (5b4ce3f, 2026-08-06)
- **fix(lint): tighten deep diagnostics — explicit collision branch, dedup, dir-pin guard** — - lintDeepConfig: 显式 deep-source-collision 分支 + 未知 kind 抛错（不再静默 catch-all 误标） (4e4bc5b, 2026-08-05)
- **feat(source): canonical deep mod ids + collision guard in resolveConfiguredDeep** (b88d479, 2026-08-04)
- **feat(source): parseDeepEntry + explicit-file pin resolution in deep entries** (3ac1678, 2026-08-04)
- **fix(lint): validate deep source config** (e652724, 2026-07-12)
- **feat(deep): add shared source resolver** (364e464, 2026-07-12)
<!-- LORE_JOURNAL:END -->
