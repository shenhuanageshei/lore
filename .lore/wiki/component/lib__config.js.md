---
title: lib/config.js
summary: 把 .lore/config.yml 切成各模块能直接用的配置片段
last_updated: 2026-12-12
code_sha: 05ea1c2
atoms: 11
commits: 11
map_fp: 96897c79a5a2de89849f59f8196319c71c176480c637f15f20fd6f883e0e1730
glossary_fp: ef27abebdeb086596fb76c11db39d3e041a60bb4a4fb6dab0733f8dfc27cbe31
module: lib/config.js
layer: 1
layer_name: 编排层
tour_step: 0
---

# lib/config.js

> 编排层 · 不在路线里 · 扇入 9 / 扇出 0

## 01 一句话

把 .lore/config.yml 切成各模块能直接用的配置片段

## 02 可以把它想成

**config.yml 是一张总菜单，lib/config.js 是报菜名的服务员：谁来说自己想吃什么，它就照单把那一行端过去。**

这个比方在哪里不成立：遇到认不出的缩进它不猜也不静默跳过，而是直接报出 config.yml 的行号——笔误当场被抓，而不是照默认值跑完一整轮。

## 03 30 秒看懂

lib/config.js 自己不读文件，只把 .lore/config.yml 的原文切成分片交给别的模块：code_roots 给代码扫描；docs 轴给文档页的 sources 与 docs_glob；resident 决定要不要注入 AGENTS.md、注册 MCP；resident.refresh 决定 finalize 后要不要刷新受管资产；deep 管 component 页的模块分组与顺序；map 管层命名、入口覆盖和外部抽取器路径。纪律只有一条：拿不准就带行号抛错，绝不静默回落默认值。

## 04 它在全局里的位置

- 层：编排层（依赖深度第 2 层）
- 深度：1 · 扇入 / 扇出：9 / 0
- 路线：不在路线里

| 关系 | 模块 | 说明 |
| --- | --- | --- |
| 它用谁 | 无 | 本模块 import 的模块（顺着依赖读的下一步） |
| 谁用它 | `lib/coldreader.js` · `lib/hook.js` · `lib/init.js` · `lib/lint.js` · `lib/map.js` · `lib/migrate.js` · `lib/mine.js` · `lib/sync.js` · `lib/write.js` | 依赖本模块的模块（入边） |

## 05 入口与约定

- 源文件：`lib/config.js`
- 解析：已抽取（js）
- 对外出口：`DEFAULT_COLD_READER_ENFORCE` · `DEFAULT_MAP_LAYER_NAMES` · `DEFAULT_RESIDENT_REFRESH` · `parseConfigCodeRoots` · `parseConfigColdReaderEnforce` · `parseConfigDeep` · `parseConfigDocsAxis` · `parseConfigMap` · `parseConfigResident` · `parseConfigResidentRefresh`（共 10 个）
- 符号规模：函数 7 · 常量 3 · 共 10 个符号
- 入口分：1（一层深）
- 外部依赖：无
- 未解析的引用：无

## 06 坑与边界

- parseConfigDocsAxis 只认 axes 块内 docs 子块的 sources，块外同名 sources 行会被静默忽略，文档来源悄悄变成默认值 @ lib/config.js
- parseConfigResidentRefresh 对未知子键、重复 refresh、非法值一律带行号抛错，配置笔误会直接中断整轮而不是回落默认值 @ lib/config.js
- parseConfigMap 允许 entry 的序列项与键同缩进，其它同缩进子行会被当成 map 的直接子键而误解析 @ lib/config.js
- DEFAULT_RESIDENT_REFRESH 默认关闭，AGENTS.md 与 .mcp.json 在 finalize 后不会刷新，看起来像改了配置没生效 @ lib/config.js
- parseConfigCodeRoots 只认行内数组 code_roots: [a, b]，改成 YAML 块状列表就解析不到，代码扫描范围悄悄变空 @ lib/config.js
- parseConfigDeep 全靠缩进判层级，分组名缩进写错会被当成新的 root 键，component 页的模块分组看着像被合并了 @ lib/config.js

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

## 08 本页用到的词

- `AGENTS` —— 仓库根部的 AGENTS.md，供编码 agent 常驻读取的项目说明文件
- `Bash` —— 命令行 shell 解释器；本仓库已去掉对它的依赖，改用纯 Node + git 执行命令。
- `CRLF` —— Windows 的行尾（回车+换行），算指纹前统一成纯换行，避免同内容算两份。
- `YAML` —— 一种靠缩进表示层级的配置文件写法，lore 用它写 .lore/config.yml。
- `sources` —— 声明某个页面或模块由哪些源文件构成的清单，配置和 map.json 里都有。
