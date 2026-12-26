---
title: lib/sync.js
summary: 同步三步：算工单、AI写页、盖章组装
last_updated: 2026-12-26
code_sha: 8afcd10
atoms: 57
commits: 57
map_fp: 770be4b904811f4337c79b07acd0151c1abf16ba2f6fe55cd0248ec646b72fa4
glossary_fp: ae13f4b0996ffa645d2ae2144fdd80d6eada2b5df05da57bc91e6688dc45823e
module: lib/sync.js
layer: 1
layer_name: 编排层
tour_step: 13
---

# lib/sync.js

> 编排层 · 路线第 13 步 · 扇入 4 / 扇出 17

## 01 一句话

同步三步：算工单、AI写页、盖章组装

## 02 可以把它想成

**像出版社编辑部：plan 是排期表（哪本书该重印、为什么），write 是约作者写四段正文，finalize 是排版工（贴目录、盖上代码版本章）。只有 write 打电话给 AI（大模型）写手，排期和排版全靠机器算。它不在给人读的阅读路线里，而是给 runner（驱动同步的进程）跑的三道工序。**

这个比方在哪里不成立：编辑部没接上写手，或写手把机械章（代码版本号、地图指纹）自己写上了——排版工就会拒绝这页。

## 03 30 秒看懂

六类原因里 map-changed、glossary-changed 是机械重算；new、source-changed、user-requested、cold-reader-failed、all 五类才归 AI 写手。all 只把剩下的页标成 all，排队页仍按 user-requested 走；连续两次判红的页 blocked，与 all 互斥。write 每页调一次后端，带待解释术语与排队指令；后端不可用才换下一个后端重试同一页，页面自身校验失败不换后端不跳页。finalize 零 AI：盖机械戳、重建 HOME/INDEX；旧页遗留的决策史占位符在标题下补，落在别处没处可补，只能报人工。

## 04 它在全局里的位置

- 层：编排层（依赖深度第 2 层）
- 深度：1 · 扇入 / 扇出：4 / 17
- 路线：第 13 步（编排层 · 扇入 4 · 依赖深度第 2 层）

| 关系 | 模块 | 说明 |
| --- | --- | --- |
| 它用谁 | `lib/assemble.js` · `lib/backend.js` · `lib/coldreader.js` · `lib/config.js` · `lib/confirm.js` · `lib/cost.js` · `lib/failures.js` · `lib/fold.js` · `lib/home.js` · `lib/homeseg.js` · `lib/journal.js` · `lib/manifest.js` · `lib/map.js` · `lib/migrate.js` · `lib/source.js` · `lib/syncstate.js` · `lib/write.js` | 本模块 import 的模块（顺着依赖读的下一步） |
| 谁用它 | `lib/cli.js` · `lib/pipeline.js` · `lib/runner.js` · `server.js` | 依赖本模块的模块（入边） |
| 它用到的外部包 | `child_process` · `fs` · `path` · `url` | 本模块 import 的外部包（不计入扇入 / 扇出） |

## 05 入口与约定

- 源文件：`lib/sync.js`
- 解析：已抽取（js）
- 对外出口：`HOME_ACCEPTS_FILE` · `acceptHomeReject` · `buildIndex` · `finalizeSync` · `foldJournal` · `homeFailureSnapshot` · `homeFreshness` · `planSync` · `refreshHome` · `renderDecisionHistory` · `resolveConfiguredDeep` · `stampFrontmatter` …共 15 个（已列前 12 个）
- 符号规模：函数 39 · 常量 15 · 共 54 个符号
- 入口分：2（一层深；扇出前 10%）
- 外部依赖：`child_process` · `fs` · `path` · `url`（共 4 个）
- 未解析的引用：无

## 06 坑与边界

- map-changed 和 glossary-changed 属机械类，绝不能叫 AI 写手出稿 @ lib/sync.js
- code_sha 这类机械戳只能由 finalize 盖，AI 写手不许自己写 @ lib/sync.js
- 冷读者（验收的人读一遍）连续两次判红的页会被 blocked，即使 --all 也不再自动重写 @ lib/sync.js
- gates.json 损坏不能静默当空表，处置记录丢了就得报给 plan @ lib/sync.js
- appendCost 记账失败单独兜底，不能让整轮写页陪葬 @ lib/sync.js
- 写到一半撞上 BoundaryChangeError 立刻中止，剩下页一律不写 @ lib/sync.js
- 后端不可用才换链上下一个后端，页面自身校验失败不换后端也不跳过整页 @ lib/sync.js
- 六类 reason 里只有 map-changed 和 glossary-changed 走机械，其余五类都要 AI 写手 @ lib/sync.js
- 旧页决策史占位符必须在决策史标题下才物化，落在别处只报人工不静默 @ lib/sync.js
- --all 只是把剩下的页标成 all，排队页仍按 user-requested 处理 @ lib/sync.js
- 机械指纹 map_fp/glossary_fp 得由 finalize 盖，否则同页永远判成机械 stale @ lib/sync.js

## 07 决策史

<!-- LORE_JOURNAL:START -->
- **feat: DSH 斜杠命令、写手模型修复与 wiki 提速；改用 MITNA 许可** (f752598, 2026-12-23)
- **fix(t-91): t-90 评审意见 5 条 —— plan --out 缺值用法错；write 数值旗标校验；runProcess 改 close 采样；plan 校验拒绝非对象(要求 worklist 数组)；usage 补参数** — sync + 插件 260/260。真机：plan --out 缺值 exit 1 + stderr 人话；write --timeout 缺值 exit 1。 (9564671, 2026-12-15)
- **fix(t-90): 大仓写页不再被 stdout 截断 —— sync.js plan 支持 --out <file>（完整 JSON 原子写 + stdout 小回执），插件 syncRun(plan) 走 --out 临时文件解析并在 finally 删除，失败回落 stdout** — sync 49/49、插件 206/206。真机：mal plan --out → 文件 265,833 字节合法 JSON（worklist=763 ai=763），stdout 回执 {worklist:763,ai:763}。 (5f1246c, 2026-12-15)
- **feat(t-82): 首页防编造 owner 裁决 A+B+C —— 两段式（仅中文覆盖超阈值才自动回退复用原句，latin 不重试）、中文闸放宽（整体 20%、prose 40%、通用词表）、人工放行（home-reject + /api/home/accept + 审计行 + 页面按钮）** — homeseg 33/33、server+shell+failures 180/180；真实 fixture a1/a2 issues=0、latin-fabricated 仍被拒；真机两段式：第1次 47s ok:false、第2次 15s ok:true → .home.json fallback=false。 (c8a7b36, 2026-12-12)
- **feat(t-81): 首页刷新失败可见化 —— failures 存 lastMessage、新增 GET /api/home/failure、refresh 支持 ?backend= 透传；页面失败横幅（人话原因+无法溯源片段+换写手重试/确定性版本/去设置+下次自动重试时间）** — failures+server+shell 175/175；真机：/api/home/failure 返回 anti-fabrication+lastMessage；ego 实测 mal 首页横幅渲染完整。 (b4ec266, 2026-12-12)
- **fix(scope): 跨 root 同基名 deep 的源范围改取并集，不再 last-wins 丢覆盖** — config.deep 里两个不同 root 下的同名模块（m3_nlp/pipeline.py 与 (1badf70, 2026-10-20)
- **fix(shell,server): 遗留 🔵 清理第 1 批 —— 低风险缺陷 8 条** — 业主批准的分批方案：第 1 批（低风险缺陷）本轮做完，#6（preprocessWikilinks (2c9c6e3, 2026-09-10)
- **feat(shell,sync): 壳阶段 C（纯函数部分）—— 锚点注记与决策史表的解析/渲染** — site/shell.mjs 新增两个纯函数（无 DOM，Node 可直测）： (afa88f5, 2026-09-10)
- **feat(sync): INDEX nests theme children under parents (group labels)** (2d4b286, 2026-08-06)
- **feat(sync): finalizeSync theme-deep — source-filtered decision history, staleScopes, managed orphan removal, theme order/meta** (7ceffef, 2026-08-06)
- **feat(sync): planSync queues theme-deep children with per-source staleness** — planSync 建 theme-deep 子页 work item（canonical id parent--child，kind:deep， (caeb0e9, 2026-08-06)
- **fix(sync): base-id component order + page groups for pinned deep entries** (9dce916, 2026-08-04)
- **fix(sync): bound journal heading aliases** (672f2e0, 2026-07-12)
- **fix(sync): fold localized journal headings** (d5fe018, 2026-07-12)
- **fix(lint): validate deep source config** (e652724, 2026-07-12)
- **fix(sync): require deep root directories** (9493015, 2026-07-12)
- **fix(sync): reject file deep ancestors** (e3eab53, 2026-07-12)
- **fix(sync): reject broken deep links** (aaeea13, 2026-07-12)
- **fix(sync): preserve missing deep roots** (5d549b3, 2026-07-12)
- **fix(sync): block deep symlink escapes** (c2110e6, 2026-07-12)
- **fix(sync): enforce deep root segments** (80935c6, 2026-07-12)
- **fix(sync): reject deep path traversal** (4c9f871, 2026-07-12)
- **fix(sync): resolve deep source paths** (f546c25, 2026-07-12)
- **fix(sync): scaffold HOME title uses package.json name / repo dir, not hardcoded lore** (8e08bf8, 2026-06-16)
- **feat(migrate): wire aligner into finalize + init + CLI — auto-migrate on every finalize** — Plan deviation (back to spec): finalize-path align only refreshes an (1488ea9, 2026-06-11)
- **feat(init,sync): wire resident-mode (inject on init, refresh on finalize, resident:false opt-out)** (9e3f187, 2026-06-11)
- **fix: windowsHide on every execFileSync — git.exe spawned its own console inside hidden detached processes** — The detached node windows were already hidden, but git/taskkill/python (e1b89eb, 2026-06-11)
- **fix(journal): strip git trailers from decision-history why (Co-Authored-By noise)** — stripTrailers lives in fold.js (data-cleaning layer): mine sanitizes new (ef50bd9, 2026-06-10)
- **feat(manifest): component pages ordered by componentOrder + group field (pipeline order)** (a29c43f, 2026-06-09)
- **refactor(sync): consume parseConfigDeep .order (grouped-deep schema)** (3d63da4, 2026-06-09)
- **feat(sync): finalize maps deep pages to per-file staleScopes (honest per-module stale)** (7e37b19, 2026-06-08)
- **feat(sync): planSync lists per-file deep-page worklist items (incremental by source file)** (b94e048, 2026-06-08)
- **feat(sync): incremental planSync — skip fresh component pages, --all override** (c0c3604, 2026-06-08)
- **feat(sync): finalize stamps prose_sha via fingerprint (honest stale, GC orphans)** — Fingerprint is computed on the post-fold / post-status text (not the read-in (3fbb170, 2026-06-08)
- **feat(sync): emit wiki/.graph.json (agent graph) in finalizeSync** (43d4277, 2026-06-06)
- **refactor(manifest): runManifestCli returns { manifestPath, manifest }** (b219e9e, 2026-06-06)
- **fix(sync): foldJournal warns only on first migration, not literal in-content tokens** — dogfood 暴露：决策史里若有 commit message 字面引用 {{LORE_JOURNAL}}（讲该 token 的 (94c1269, 2026-06-06)
- **fix(sync): rebuild decision-history section idempotently (sentinel region)** — foldJournal 从一次性 token 替换改为 ## Decision history section 整段重建 + (bb4c05f, 2026-06-06)
- **feat(sync): fold journal atoms in finalizeSync (orphan-free decision history)** — finalizeSync 先 foldAtoms(rawAtoms, {reachableShas: rev-list --all}) 再喂下游：决策史去重 + HOME/INDEX 计数一致。6 个旧单元测试改用真实可达 sha 的 fixture（realSha helper），反映 journal commit sha 是真实 commit 的前提；断言意图不变。 (cb06d75, 2026-06-06)
- **feat(sync): generate human home page** (19aa253, 2026-06-05)
- **feat(docs): shell dot + init config example + sync.md note; align INDEX/sidebar axis order** (1eb0ad8, 2026-06-05)
- **feat(sync): finalize builds docs axis; AXIS_ORDER + buildIndex include docs** (2fe6669, 2026-06-05)
- **fix(sync): fold journal into exactly-once {{LORE_JOURNAL}} token; lint flags survivors** — finalizeSync replaced only the FIRST {{LORE_JOURNAL}} via String.replace(string, fn), (f3578a0, 2026-06-04)
- **feat(sync): planSync flow worklist + SYNC_AXES includes flow** (1da0a61, 2026-06-03)
- **feat(sync): finalizeSync + buildIndex generalize to multi-axis (component + theme)** (dc6ab17, 2026-06-03)
- **feat(sync): planSync adds theme worklist items (axis field)** (f707b63, 2026-06-03)
- **feat(sync): renderDecisionHistory omits sha for commit-less (decision) atoms** (389bb21, 2026-06-03)
- **feat(sync): finalizeSync folds journal atoms into decision-history (token + per-page counts)** (5b872a2, 2026-06-02)
- **feat(sync): renderDecisionHistory (mechanical ts-desc atom bullets)** (494097b, 2026-06-02)
- **refactor: extract parseConfigCodeRoots into lib/config.js (shared by sync + mine)** (f6bd6a2, 2026-06-01)
- **feat(sync): CLI plan/finalize subcommands** (0b8eb4f, 2026-06-01)
- **fix(sync): resolve loreDir for repoRoot parity with manifest.js** (f25df5a, 2026-06-01)
- **feat(sync): finalizeSync stamps pages + builds INDEX + emits manifest** (0bb9f1f, 2026-06-01)
- **feat(sync): buildIndex renders mechanical component TOC** (f89bf6c, 2026-06-01)
- **feat(sync): stampFrontmatter merges mechanical fields (reuses manifest.parseFrontmatter)** (38bf660, 2026-06-01)
- **feat(sync): planSync builds component worklist from config** (1b3846a, 2026-06-01)
- **feat(sync): parseConfigCodeRoots (zero-dep YAML subset)** (b877739, 2026-06-01)
<!-- LORE_JOURNAL:END -->

## 08 本页用到的词

- `AI` —— 大模型：lore 用它生成术语、地图和页面正文
- `AXIS_ORDER` —— manifest 里的轴排序白名单，决定首页、索引、组件、文档各轴的展示先后。
- `Authored` —— git 提交里的共同作者署名行（如 Co-Authored-By），只是签名不是原因，lore 会剥掉。
- `Decision` —— 决策史小节（Decision history），记录当初为什么这么设计、后来改过什么。
- `LLM` —— 大语言模型，lore 靠它读源码并重写 wiki 页面
- `YAML` —— 一种靠缩进表示层级的配置文件写法，lore 用它写 .lore/config.yml。
