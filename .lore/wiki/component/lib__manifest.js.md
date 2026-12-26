---
title: lib/manifest.js
summary: 扫描 wiki 目录，把每页元数据汇成一份 manifest 投影
last_updated: 2026-12-26
code_sha: b52fbe1
atoms: 28
commits: 28
map_fp: c6af1064fa1c499857866eeb02aeb713542373a49d0aaf2da5d9155021edb4e3
glossary_fp: 15e090d95b3d18e3ac55c95a7ea24f6fd571c24bcdc18b18216adde3202ab932
module: lib/manifest.js
layer: 1
layer_name: 编排层
tour_step: 0
---

# lib/manifest.js

> 编排层 · 不在路线里 · 扇入 8 / 扇出 1

## 01 一句话

扫描 wiki 目录，把每页元数据汇成一份 manifest 投影

## 02 可以把它想成

**像给一柜子散落的笔记贴目录卡：每张卡写清名字、日期、是否过期、放在哪一格。**

这个比方在哪里不成立：但目录卡不抄正文——页内容仍只在 .md 里，manifest 只存指针和索引，卡坏了笔记还在。

## 03 30 秒看懂

manifest.js 把 wiki 目录扫一遍，逐页读 .md 的 frontmatter，拼成一份 JSON：每页的标题、摘要、路径、章节索引、落后几个 commit、属于第几层。落后度靠 git 算：拿页里记的 code_sha 去问，只在它是 HEAD 祖先时才算数，非祖先一律当 0，免得远端 sha 造出重写风暴。writer、gates 这类运行期状态不进 git，从 .state 的写盘产物和 gates.json 现场汇入。最后落盘成 wiki/.manifest.json，供壳和 MCP 读。

## 04 它在全局里的位置

- 层：编排层（依赖深度第 2 层）
- 深度：1 · 扇入 / 扇出：8 / 1
- 路线：不在路线里

| 关系 | 模块 | 说明 |
| --- | --- | --- |
| 它用谁 | `lib/assemble.js` | 本模块 import 的模块（顺着依赖读的下一步） |
| 谁用它 | `lib/coldreader.js` · `lib/docs.js` · `lib/fingerprint.js` · `lib/glossary.js` · `lib/lint.js` · `lib/pipeline.js` · `lib/runner.js` · `lib/sync.js` | 依赖本模块的模块（入边） |
| 它用到的外部包 | `child_process` · `fs` · `path` · `url` | 本模块 import 的外部包（不计入扇入 / 扇出） |

## 05 入口与约定

- 源文件：`lib/manifest.js`
- 解析：已抽取（js）
- 对外出口：`deriveAxes` · `emitManifest` · `gitCurrentSha` · `makeCountCommitsSince` · `makeIsAncestorOfHead` · `parseFrontmatter` · `runManifestCli`（共 7 个）
- 符号规模：函数 9 · 常量 3 · 共 12 个符号
- 入口分：1（一层深）
- 外部依赖：`child_process` · `fs` · `path` · `url`（共 4 个）
- 未解析的引用：无

## 06 坑与边界

- code_sha 不是 HEAD 祖先（远端 main、rebase 孤儿）时落后度按 0 处理，宁可漏报也不制造重写风暴。makeCountCommitsSince @ lib/manifest.js
- frontmatter 里只有 atoms/commits/stale/layer/tour_step 五个键会转成数字，其余键全是字符串，写不写引号会变类型。parseFrontmatter @ lib/manifest.js
- manifest 是投影不是真源：writer/gates 从 .state 目录现场汇入、不进 git，坏 JSON 被静默跳过，排查时别只看 .md。readStatePageMeta @ lib/manifest.js
- docs 轴的分组顺序写死在 GROUP_RANK 里，分类名改了这里不改，页面排序就会掉到未知垫底。GROUP_RANK @ lib/manifest.js
- component 轴的排序由外部 componentOrder 决定，不在序里的文件按字母序垫后，不是直接按文件名排。componentOrder @ lib/manifest.js

## 07 决策史

<!-- LORE_JOURNAL:START -->
- **feat: DSH 斜杠命令、写手模型修复与 wiki 提速；改用 MITNA 许可** (f752598, 2026-12-23)
- **feat(manifest): theme child optional fields (kind/parent/group/sources) + theme ordering + orphan nav exclusion** — emitManifest 新增 themeOrder/themeDeepMeta/themeDeepActive 三个可选参数 (c04c19b, 2026-08-06)
- **feat(lint,manifest,shell): two-tier quality gate — deep pages missing 机制详解 become visible** — Companion to missing-diagram. Deep pages (config deep submodules) must (c72c8a7, 2026-06-13)
- **feat(lint,manifest,shell): missing-diagram quality gate — component/flow 缺架构图变可见** — sync 的架构图是执行 agent 写的、会漏（jpm 6 页全漏，浏览才发现）。 (06f1046, 2026-06-13)
- **feat(docs): generic docGroup — meta docs pinned top, semantic dir mapping (specs/plans/debugging/api/arch/notes)** (bdb9aa9, 2026-06-12)
- **feat(manifest): per-page section index (headings + mechanism-detail summaries)** (6297491, 2026-06-11)
- **fix: windowsHide on every execFileSync — git.exe spawned its own console inside hidden detached processes** — The detached node windows were already hidden, but git/taskkill/python (e1b89eb, 2026-06-11)
- **feat(manifest): docs-axis group ordering + frontmatter group/paired_plan passthrough (impl)** — Prior commit 077b120 carried the red test only — parallel Edit+Bash misfire, (e3e69a3, 2026-06-10)
- **feat(manifest): component pages ordered by componentOrder + group field (pipeline order)** (a29c43f, 2026-06-09)
- **feat(manifest): thread staleScopes into per-page stale (component=code_root)** (52f1ef2, 2026-06-08)
- **feat(manifest): countCommitsSince accepts optional pathspec (scoped staleness)** (4f7c231, 2026-06-08)
- **fix(meta): docs pages show last-updated only (no atoms/code_sha chips)** (e6a87e3, 2026-06-07)
- **refactor(manifest): runManifestCli returns { manifestPath, manifest }** (b219e9e, 2026-06-06)
- **feat(manifest): read language and preferences** (4477a26, 2026-06-05)
- **feat(manifest): expose home and translations** (ee22de0, 2026-06-05)
- **feat(manifest): sort docs axis pages by last_updated desc** (9f8cc7a, 2026-06-05)
- **feat(sync): finalize builds docs axis; AXIS_ORDER + buildIndex include docs** (2fe6669, 2026-06-05)
- **fix(lint): use real sha in test; revert unrequested manifest stale change** (6e45c4c, 2026-06-03)
- **feat(lint): lintStale + lint orchestrator (config/wiki/git, read-only)** (94b8074, 2026-06-03)
- **refactor(manifest): export gitCurrentSha + makeCountCommitsSince (for lint reuse)** (fec5607, 2026-06-03)
- **feat(shell): nav model, wikilink rewrite, search, meta chips** (fe81cca, 2026-06-01)
- **fix(manifest): clear git-error message, silence rev-list stderr, normalize loreDir** (857d90f, 2026-05-31)
- **feat(manifest): CLI entry wiring real git (rev-parse/rev-list)** (51e5bed, 2026-05-31)
- **refactor(manifest): symmetric file-type filter + deterministic unknown-axis sort** (f93be9b, 2026-05-31)
- **feat(manifest): emitManifest with injected git/clock (deterministic)** (741d8f1, 2026-05-31)
- **feat(manifest): derive ordered axes from wiki subdirs** (2b2beba, 2026-05-31)
- **test(manifest): CRLF + NaN-guard regression tests for front-matter parser** (94ca472, 2026-05-31)
- **feat(manifest): flat front-matter parser** (eace1c1, 2026-05-31)
<!-- LORE_JOURNAL:END -->

## 08 本页用到的词

- `AXIS_ORDER` —— manifest 里的轴排序白名单，决定首页、索引、组件、文档各轴的展示先后。
- `Bash` —— 命令行 shell 解释器；本仓库已去掉对它的依赖，改用纯 Node + git 执行命令。
- `CRLF` —— Windows 的行尾（回车+换行），算指纹前统一成纯换行，避免同内容算两份。
- `HEAD` —— git 当前分支最新的那个提交，用来判断某页是否落后于代码。
- `sources` —— 声明某个页面或模块由哪些源文件构成的清单，配置和 map.json 里都有。
