---
title: lib/migrate.js
summary: 引擎升级后自动把仓库资产收敛到期望态
last_updated: 2026-12-12
code_sha: b52fbe1
atoms: 15
commits: 15
map_fp: 0a05f3cdf08ecfba207294c30d6a05e3d2a2643f38c806b584a442ff4f30f165
glossary_fp: 0014b8600368ee1aa36ba2ea6d190de94fc5ab236cf530e02f1c8e752796dbfa
module: lib/migrate.js
layer: 1
layer_name: 编排层
tour_step: 0
---

# lib/migrate.js

> 编排层 · 不在路线里 · 扇入 4 / 扇出 3

## 01 一句话

引擎升级后自动把仓库资产收敛到期望态

## 02 可以把它想成

**像园丁巡园：只按样板补缺苗，已有的一根枝都不去掰。**

这个比方在哪里不成立：园丁不管品种：别人的 hook、用户自己删掉的 .mcp.json 条目，一律不碰——用户主权优先。

## 03 30 秒看懂

对齐器只做加法和改写，不做删减：config 缺块就按模板补，缺 docs 轴就用仓库真实文档目录生成能用的 glob；.gitignore 补四条忽略并删掉过时的 .lore/wiki/；.gitattributes 补 journal 合并；壳文件 index.html 和 shell.mjs 从引擎复制过来对齐；post-commit 只在带 lore 标记时刷新；AGENTS.md 与 .mcp.json 默认不刷新；一次性迁移记在 .state/migrations.json，用户删了不复活。

## 04 它在全局里的位置

- 层：编排层（依赖深度第 2 层）
- 深度：2 · 扇入 / 扇出：4 / 3
- 路线：不在路线里

| 关系 | 模块 | 说明 |
| --- | --- | --- |
| 它用谁 | `lib/config.js` · `lib/init.js` · `lib/resident.js` | 本模块 import 的模块（顺着依赖读的下一步） |
| 谁用它 | `lib/doctor.js` · `lib/init.js` · `lib/serve.js` · `lib/sync.js` | 依赖本模块的模块（入边） |
| 它用到的外部包 | `child_process` · `fs` · `path` · `url` | 本模块 import 的外部包（不计入扇入 / 扇出） |

## 05 入口与约定

- 源文件：`lib/migrate.js`
- 解析：已抽取（js）
- 对外出口：`CONFIG_BLOCKS` · `GITIGNORE_LINES` · `HOOK_MARKER` · `SHELL_ASSET_DIR` · `SHELL_FILES` · `STALE_GITIGNORE_LINES` · `alignAssets` · `alignConfig` · `alignGitattributes` · `alignGitignore` · `alignHookStub` · `alignResidentAssets` …共 18 个（已列前 12 个）
- 符号规模：函数 16 · 常量 9 · 共 25 个符号
- 入口分：1（一层深）
- 外部依赖：`child_process` · `fs` · `path` · `url`（共 4 个）
- 未解析的引用：无

## 06 坑与边界

- hook 里的仓库根必须用 init 记下的 repoRoot，运行时去猜 git rev-parse --show-toplevel 会把原子写到隔壁 .lore/，页面决策史永远空白 @ lib/migrate.js
- AGENTS.md 与 .mcp.json 默认不刷新（resident.refresh=false），内容不同也零字节改动 @ lib/migrate.js
- 旧 .gitignore 里的 .lore/wiki/ 必须主动删除，否则每次对齐都当成既有配置留着 @ lib/migrate.js
- post-commit 里已有别人的 hook（无 lore 标记）一律判 foreign，不覆盖 @ lib/migrate.js
- 单资产失败只记 action:error 不挡其他，但 resident 开关解析在 guard 外，非法值直接报错 @ lib/migrate.js

## 07 决策史

<!-- LORE_JOURNAL:START -->
- **fix(migrate): hook 桩用 init 时的 repoRoot 绝对路径（不猜 git toplevel）** — 问题：renderHookStub 生成的桩是 (4788d14, 2026-10-20)
- **fix(migrate): resident 刷新域与启用域分离 —— 修 AGENTS.md 同源漂移** — ① 期全量回归暴露：alignResidentAssets 的刷新域取自机器级 readEnabledHosts() (928d223, 2026-09-09)
- **feat(human,cli): ⓪ 期 S4 —— per-human 存储层 + 统一 CLI 与边界** — S4a 存储层（lib/human.js + test/human.test.js，7/7）： (489f9cb, 2026-09-09)
- **docs: theme-deep page syntax (sync.md, init scaffold, resolver vocab)** (15383cf, 2026-08-06)
- **fix(resident): plumb hostsPath isolation through alignAssets + codex-only coverage** (daae24f, 2026-07-19)
- **feat(resident): multi-host instruction files (CLAUDE.md + AGENTS.md) via enabled hosts** (ad8338c, 2026-07-19)
- **fix(host): isolate host-asset alignment behind injectable home + guard convention** (9f4bfb7, 2026-07-19)
- **feat(host): command generator from single-source commands/*.md + finalize-time alignment** (8f4b057, 2026-07-19)
- **feat(migrate): docs-axis gap-fill uses discoverDocs real glob (not comment default)** — The migrate gap jpm-ysqy hit: a repo init'd before docs auto-discovery (e758cd4, 2026-06-13)
- **feat(migrate): wire aligner into finalize + init + CLI — auto-migrate on every finalize** — Plan deviation (back to spec): finalize-path align only refreshes an (1488ea9, 2026-06-11)
- **feat(migrate): facts-only git boundary — 3-line gitignore + journal merge=union, one-shot** (1e0334d, 2026-06-11)
- **feat(migrate): config gap-fill — CONFIG_BLOCKS single source, anchored insert, byte-safe** (b12eacc, 2026-06-11)
- **feat(migrate): resident assets — converge refresh + one-shot resident:install** (e016401, 2026-06-11)
- **feat(migrate): hook stub align (MARKER-gated refresh) — fixes stale-stub-never-updates** (e9d3a5b, 2026-06-11)
- **feat(migrate): expected-state aligner skeleton — migrations record + shell align + CLI** (4845b0a, 2026-06-11)
<!-- LORE_JOURNAL:END -->

## 08 本页用到的词

- `AGENTS` —— 仓库根部的 AGENTS.md，供编码 agent 常驻读取的项目说明文件
