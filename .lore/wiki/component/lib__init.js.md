---
title: lib/init.js
summary: 初始化 lore 仓库：探测组件、生成 config、对齐资产
last_updated: 2026-12-12
code_sha: b52fbe1
atoms: 33
commits: 33
map_fp: 727e031f734e548fe09a80f5c2a028484c8ccd45c15047135ec5488fc75813c3
glossary_fp: 01897f3bd30d3c95aa1c555b3b49f2e5700e747498696022aed5479b170495cf
module: lib/init.js
layer: 2
layer_name: 基础层
tour_step: 0
---

# lib/init.js

> 基础层 · 不在路线里 · 扇入 2 / 扇出 4

## 01 一句话

初始化 lore 仓库：探测组件、生成 config、对齐资产

## 02 可以把它想成

**像给一个陌生仓库做入职体检：量骨架（哪些目录算代码）、抄一份人事清单（config.yml），再把标配工具摆到位。**

这个比方在哪里不成立：体检只看目录结构和文件后缀，看不懂代码真正的语义——所以它挑出的组件和文档位置可能完全不对味，最后得你手工改清单。

## 03 30 秒看懂

init 做四件事：一、在 .lore 下建 journal/wiki/site/.state 四个目录；二、扫仓库找出代码组件（Python 包、JS workspace、含代码的顶层目录）和文档目录，写出 config.yml 的 component/docs/deep 块；三、把壳、hook、gitignore 交给 migrate.js 的期望态对齐器补齐，所以 init 重跑就等于一次手动迁移；四、返回 gitignore/hook/resident 等状态字串。全程零 LLM，纯机械扫描。

## 04 它在全局里的位置

- 层：基础层（依赖深度第 3 层）
- 深度：3 · 扇入 / 扇出：2 / 4
- 路线：不在路线里

| 关系 | 模块 | 说明 |
| --- | --- | --- |
| 它用谁 | `lib/config.js` · `lib/migrate.js` · `lib/repos.js` · `lib/source.js` | 本模块 import 的模块（顺着依赖读的下一步） |
| 谁用它 | `lib/docs.js` · `lib/migrate.js` | 依赖本模块的模块（入边） |
| 它用到的外部包 | `fs` · `path` · `url` | 本模块 import 的外部包（不计入扇入 / 扇出） |

## 05 入口与约定

- 源文件：`lib/init.js`
- 解析：已抽取（js）
- 对外出口：`copyShell` · `discoverComponents` · `discoverDeep` · `discoverDeepModules` · `discoverDocs` · `ensureGitignore` · `findMetaDoc` · `init` · `installHook` · `renderConfigYaml` · `scaffold`（共 11 个）
- 符号规模：函数 20 · 常量 5 · 共 25 个符号
- 入口分：1（一层深）
- 外部依赖：`fs` · `path` · `url`（共 3 个）
- 未解析的引用：无

## 06 坑与边界

- 根目录散落的 md 不算文档目录，否则整个仓库会变成一个 docs glob（扫进生成物）；根级元文档只由 metaDocs 单独收 @ docDirsUnder @ lib/init.js
- 组件轴的 EXCLUDE 排掉 docs/doc 是因为它找代码，文档轴的排除表语义相反，两张表混用会把真正的文档目录整个漏掉 @ DOC_NOISE @ lib/init.js
- 单文件的 code_root 没有子模块概念，deep 块会是空的，得自己去 config.yml 手填 @ discoverDeepModules @ lib/init.js
- 已存在的 config.yml 不会被 init 重写，改了目录结构再跑 init 也不会刷新组件清单 @ renderConfigYaml @ lib/init.js
- portal 登记失败被静默吞掉，仓库可能没进聚合浏览列表，需要手动 /lore:portal start @ registerRepo @ lib/repos.js

## 07 决策史

<!-- LORE_JOURNAL:START -->
- **docs: deep entry pin syntax (sync.md, init scaffold, defect status)** (644f673, 2026-08-04)
- **fix(resident): plumb hostsPath isolation through alignAssets + codex-only coverage** (daae24f, 2026-07-19)
- **feat(resident): multi-host instruction files (CLAUDE.md + AGENTS.md) via enabled hosts** (ad8338c, 2026-07-19)
- **feat(deep): add shared source resolver** (364e464, 2026-07-12)
- **feat(init): auto-populate deep block in config.yml for out-of-box agent access** — - add discoverDeepModules(): scan top-level code files under a code_root (5f7885e, 2026-06-16)
- **fix(init): exclude third-party dirs (addons/Pods/Assets...) from doc discovery, prefer docs/** — jpm-ysqy (Godot) has addons/godot_mcp/*.md — those are plugin docs, not (86ed187, 2026-06-13)
- **fix(portal,init): portal hot-reloads registry + discoverDocs skips root-scattered md** — portal: createPortalServer now accepts a function (re-reads registry per (6688758, 2026-06-13)
- **feat(init): wire discoverDocs into config — auto docs_glob + meta sources** (9446996, 2026-06-12)
- **feat(init): discoverDocs — find doc dirs + meta docs in subdirs, exclude noise (not docs/)** (c2ea9be, 2026-06-12)
- **feat(migrate): wire aligner into finalize + init + CLI — auto-migrate on every finalize** — Plan deviation (back to spec): finalize-path align only refreshes an (1488ea9, 2026-06-11)
- **feat(migrate): facts-only git boundary — 3-line gitignore + journal merge=union, one-shot** (1e0334d, 2026-06-11)
- **feat(migrate): config gap-fill — CONFIG_BLOCKS single source, anchored insert, byte-safe** (b12eacc, 2026-06-11)
- **feat(migrate): hook stub align (MARKER-gated refresh) — fixes stale-stub-never-updates** (e9d3a5b, 2026-06-11)
- **feat(init,sync): wire resident-mode (inject on init, refresh on finalize, resident:false opt-out)** (9e3f187, 2026-06-11)
- **fix: windowsHide on every execFileSync — git.exe spawned its own console inside hidden detached processes** — The detached node windows were already hidden, but git/taskkill/python (e1b89eb, 2026-06-11)
- **feat(init): auto-register repo in ~/.lore/repos.json on init CLI (best-effort)** (57a30e7, 2026-06-07)
- **feat(init): include language defaults** (36b7101, 2026-06-05)
- **feat(docs): shell dot + init config example + sync.md note; align INDEX/sidebar axis order** (1eb0ad8, 2026-06-05)
- **feat(init): copy vendored mermaid.min.js into .lore/site/** (283c1cf, 2026-06-04)
- **fix(init): install post-commit hook when core.hooksPath is the repo default** — installHook treated any non-empty core.hooksPath as "managed elsewhere" (6ae43a0, 2026-06-04)
- **feat(init): init installs post-commit hook + config hook: true** (36849b2, 2026-06-03)
- **fix(init): installHook resolves common git dir (worktree-safe)** (01676f9, 2026-06-03)
- **feat(init): installHook writes post-commit stub (install-if-absent, strategy A)** (80b7df1, 2026-06-02)
- **feat(init): CLI entry (self-locates plugin site/, prints summary)** (d362fd1, 2026-06-01)
- **feat(init): init orchestrator (config write-if-absent, shell refresh)** (ff39a3d, 2026-06-01)
- **fix(init): quote code_roots containing YAML-special chars** — Adds a fmt predicate that single-quotes any root whose name contains (c7b6015, 2026-06-01)
- **feat(init): renderConfigYaml (component auto + flow/theme seeds + hook:false)** (08f01ff, 2026-06-01)
- **feat(init): discover JS workspaces (dir/* + object form)** (81b798f, 2026-06-01)
- **feat(init): discover Python packages + src layout, ancestor dedup** (86ffd7d, 2026-06-01)
- **feat(init): discoverComponents fallback layer (top-level code dirs)** (30a4401, 2026-06-01)
- **feat(init): ensureGitignore keeps .lore/.state ignored (3-state)** (e93d723, 2026-06-01)
- **feat(init): copyShell copies browser shell into .lore/site (overwrite)** (cfc2487, 2026-06-01)
- **feat(init): scaffold .lore subdirs (idempotent)** (58d7610, 2026-06-01)
<!-- LORE_JOURNAL:END -->

## 08 本页用到的词

- `AGENTS` —— 仓库根部的 AGENTS.md，供编码 agent 常驻读取的项目说明文件
- `LLM` —— 大语言模型，lore 靠它读源码并重写 wiki 页面
- `Python` —— 一门编程语言，lore 用它兜底静态服务并解析 Python 代码
- `YAML` —— 一种靠缩进表示层级的配置文件写法，lore 用它写 .lore/config.yml。
- `sources` —— 声明某个页面或模块由哪些源文件构成的清单，配置和 map.json 里都有。
