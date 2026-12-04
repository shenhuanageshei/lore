---
title: lib/config.js
summary: 把 config.yml 里的文字设置解析成各模块能直接用的对象
last_updated: 2026-12-04
code_sha: cea08fe
atoms: 11
commits: 11
module: lib/config.js
layer: 1
layer_name: 编排层
tour_step: 11
---

# lib/config.js

> 编排层 · 路线第 11 步 · 扇入 7 / 扇出 0

## 01 一句话

把 config.yml 里的文字设置解析成各模块能直接用的对象

## 02 可以把它想成

**像给一大段 YAML 体检后分装成药方：每个解析函数认领自己那块字段，其余原样放着不管，谁也别越界。**

这个比方在哪里不成立：缩进或键名写错时不猜、不静默补默认，直接报错中止；只有 docs 轴这种纯读取处才允许「没找到就是没有」。

## 03 30 秒看懂

config.js 是 .lore/config.yml 的唯一解读器：把 YAML 文本切成对象，给七个上游模块各取所需。纪律有三条：docs 轴只认 axes 块内 docs 子块，免得别的 sources 行劫持；map 与 resident.refresh 认不出的行、重复键、非法值一律带行号报错，绝不静默回落默认值；resident.refresh 默认关，要显式 refresh: true 才刷新受管资产。CLAUDE.md 是 Claude Code 的项目记忆文件，resident: false 会关掉它的注入。

## 04 它在全局里的位置

- 层：编排层（第 2 层）
- 深度：1 · 扇入 / 扇出：7 / 0
- 路线：第 11 步（编排层 · 扇入 7 · 第 2 层）

| 关系 | 模块 | 说明 |
| --- | --- | --- |
| 它用谁 | 无 | 本模块 import 的模块（顺着依赖读的下一步） |
| 谁用它 | `lib/hook.js` · `lib/init.js` · `lib/lint.js` · `lib/map.js` · `lib/migrate.js` · `lib/mine.js` · `lib/write.js` | 依赖 / 触发本模块的模块（入边） |
| 同一层 | `lib/ask.js` · `lib/assemble.js` · `lib/atom.js` · `lib/backend.js` · `lib/confirm.js` · `lib/cost.js` · `lib/doctor.js` · `lib/evidence.js` · `lib/fold.js` · `lib/glossary.js` · `lib/graph.js` · `lib/human.js` · `lib/init.js` · `lib/journal.js` · `lib/lint.js` · `lib/manifest.js` · `lib/map.js` · `lib/migrate.js` · `lib/mine.js` · `lib/noise.js` · `lib/note.js` · `lib/registry.js` · `lib/repos.js` · `lib/runner.js` · `lib/section.js` · `lib/serve.js` · `lib/source.js` · `lib/sync.js` · `lib/syncstate.js` · `lib/write.js` · `server.js` | 都属于「编排层」 |

## 05 入口与约定

- 源文件：`lib/config.js`
- 解析：已抽取（js）
- 未解析的引用：无

## 06 坑与边界

- parseConfigDocsAxis 只认 axes 块内 docs 子块的 sources，块外同名 sources 行会被静默忽略，文档来源悄悄变成默认值 @ lib/config.js
- parseConfigResidentRefresh 对未知子键、重复 refresh、非法值一律带行号抛错，配置笔误会直接中断整轮而不是回落默认值 @ lib/config.js
- parseConfigMap 允许 entry 的序列项与键同缩进，其它同缩进子行会被当成 map 的直接子键而误解析 @ lib/config.js
- DEFAULT_RESIDENT_REFRESH 默认关闭，AGENTS.md 与 .mcp.json 在 finalize 后不会刷新，看起来像改了配置没生效 @ lib/config.js

## 07 决策史

<!-- LORE_JOURNAL:START -->
- **feat(config): parseConfigThemeDeep — parent→group→child records (one-line canonical, multi-line tolerant)** (63d2a40, 2026-08-06)
- **fix(config): block-scope parseConfigDocsAxis to axes.docs (theme.deep sources no longer hijack docs)** (6832a54, 2026-08-06)
- **feat(config): parseConfigResident (resident:false opt-out, default on)** — Prior commit 0a77c03 missed this — parallel Edit+Bash misfire again. (5e52da6, 2026-06-11)
- **feat(config): parseConfigDeep returns {order, groups} (grouped deep map + flat back-compat)** (6d42790, 2026-06-09)
- **feat(config): parseConfigDeep — per-file deep-page declarations** (6335e61, 2026-06-08)
- **fix(config): parseConfigLanguage tolerates comment + CRLF on language: line** — v0.5.0's block regex required `language:` to end in whitespace+newline, so (988d48e, 2026-06-06)
- **feat(config): parse wiki language preferences** (5d99c32, 2026-06-05)
- **feat(config): parseConfigDocsAxis (docs axis sources + glob)** (75bf160, 2026-06-05)
- **feat(config): parseConfigFlows (flow id + spans)** (65bacd5, 2026-06-03)
- **feat(config): parseConfigThemes (theme id + match keywords)** (9f9ad5a, 2026-06-03)
- **refactor: extract parseConfigCodeRoots into lib/config.js (shared by sync + mine)** (f6bd6a2, 2026-06-01)
<!-- LORE_JOURNAL:END -->
