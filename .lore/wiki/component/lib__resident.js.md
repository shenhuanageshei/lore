---
title: lib/resident.js
summary: 给宿主 agent 常驻的仓库指引注入与刷新
last_updated: 2026-12-12
code_sha: b52fbe1
atoms: 7
commits: 7
map_fp: c00897dc1672f85dcc6263d6194f25d03df9236c050c73131427e2516bba819d
glossary_fp: 0014b8600368ee1aa36ba2ea6d190de94fc5ab236cf530e02f1c8e752796dbfa
module: lib/resident.js
layer: 2
layer_name: 基础层
tour_step: 0
---

# lib/resident.js

> 基础层 · 不在路线里 · 扇入 1 / 扇出 0

## 01 一句话

给宿主 agent 常驻的仓库指引注入与刷新

## 02 可以把它想成

**像往用户手写的 AGENTS.md 里贴一张会自动换内容的便签：只动自己那块，用首尾标记圈出边界，其余一字不碰。**

这个比方在哪里不成立：用户把标记节整段删掉 = 撕掉便签，refresh 只当没看见、不复活；但 install 会再贴一张新的。标记没写对或文件被手改，边界就没了。

## 03 30 秒看懂

resident.js 是 lore 给宿主 agent 的常驻触发面：在 AGENTS.md 的 LORE_RESIDENT 标记节内幂等写一段指引（先 tour/map 建框架，再 glossary 统一词汇、page 下钻、ask 检索）。installResident 建节，refreshResident 只刷新已有标记节（删掉就不复活），removeResident 卸载，mergeMcpConfig 往 .mcp.json 合并 lore server 且不覆盖他人条目。页数与更新时间取自 wiki/.manifest.json。

## 04 它在全局里的位置

- 层：基础层（依赖深度第 3 层）
- 深度：3 · 扇入 / 扇出：1 / 0
- 路线：不在路线里

| 关系 | 模块 | 说明 |
| --- | --- | --- |
| 它用谁 | 无 | 本模块 import 的模块（顺着依赖读的下一步） |
| 谁用它 | `lib/migrate.js` | 依赖本模块的模块（入边） |
| 它用到的外部包 | `fs` · `path` | 本模块 import 的外部包（不计入扇入 / 扇出） |

## 05 入口与约定

- 源文件：`lib/resident.js`
- 解析：已抽取（js）
- 对外出口：`RESIDENT_FILE` · `installResident` · `mergeMcpConfig` · `refreshResident` · `removeResident` · `residentSection` · `residentStats`（共 7 个）
- 符号规模：函数 6 · 常量 4 · 共 10 个符号
- 入口分：1（一层深）
- 外部依赖：`fs` · `path`（共 2 个）
- 未解析的引用：无

## 06 坑与边界

- 边界靠 <!-- LORE_RESIDENT:START/END --> 这对标记圈出，标记没写对或用户手改了节内内容，整块替换时用户的字会一起丢。BLOCK_RE @ lib/resident.js
- 刷新只在标记节已存在时才动手：删掉整节后不复活（尊重用户），但 init 路径的 installResident 会无条件把节建回来。refreshResident @ lib/resident.js
- 页数与更新时间来自 wiki/.manifest.json，manifest 缺失或 JSON 解析失败时全部静默回退成 0 页和「尚未 sync」，注入文案里的数字不可信。residentStats @ lib/resident.js
- .mcp.json 解析失败时按空对象重建，整份文件原有的其他 server 条目会被抹掉；合并只保证 lore 这一项以本次为准。mergeMcpConfig @ lib/resident.js
- 卸载时会把 3 行以上空行压成 2 行，节外用户自己排的空行结构也会被顺手改掉，回滚并不完全无损。removeResident @ lib/resident.js

## 07 决策史

<!-- LORE_JOURNAL:START -->
- **feat(evidence,resident): 锚点口径统一到文件级 —— 行号不参与判定** — owner 2026-10-19 拍板：只认文件级 fn @ file，行号不参与判定。 (fa499f0, 2026-10-19)
- **feat(resident,note,doctor,cli): S8 —— agent 代捕获约定 + 捕获召回率闸门（评审 🔴#1/#2）** — lib/resident.js：resident 区块新增捕获约定（做出非显然决策时追加 kind:decision 的 draft 原子， (431eb2d, 2026-09-09)
- **fix(resident): plumb hostsPath isolation through alignAssets + codex-only coverage** (daae24f, 2026-07-19)
- **feat(resident): multi-host instruction files (CLAUDE.md + AGENTS.md) via enabled hosts** (ad8338c, 2026-07-19)
- **feat(resident): hybrid drilldown — wiki builds frame, func@file anchors drill to source, decision-history on demand** (f874af5, 2026-06-13)
- **feat(resident,mcp): fresh-clone guidance — wiki not in git, run /lore:sync first** (12644c3, 2026-06-11)
- **feat(resident): CLAUDE.md marker-section install/refresh/remove + .mcp.json merge + residentStats** (0a77c03, 2026-06-11)
<!-- LORE_JOURNAL:END -->

## 08 本页用到的词

- `AGENTS` —— 仓库根部的 AGENTS.md，供编码 agent 常驻读取的项目说明文件
