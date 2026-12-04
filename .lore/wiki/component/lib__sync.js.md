---
title: lib/sync.js
summary: 把地图差异变成工单，让写手只写四段，再机械组装成页
last_updated: 2026-12-04
code_sha: b52fbe1
atoms: 52
commits: 52
module: lib/sync.js
layer: 1
layer_name: 编排层
tour_step: 0
---

# lib/sync.js

> 编排层 · 不在路线里 · 扇入 1 / 扇出 12

## 01 一句话

把地图差异变成工单，让写手只写四段，再机械组装成页

## 02 可以把它想成

**像后厨的一条工序：先照菜单和保鲜记录列出要重做的菜（plan），再请厨师只写配料表（write），最后由值日chef拼盘、贴日期章、重写今日菜单（finalize）。**

这个比方在哪里不成立：菜单本身不见了（map.json 缺失），工序第一步就得停下报错；若菜里还剩 {{LORE_JOURNAL}} 占位符却不在「决策史」标题下，值日chef不会硬塞进去，而是把该页标成待人工处理。

## 03 30 秒看懂

lib/sync.js 是同步管线的三段编排。planSync 只看地图、门禁和 git 提交数，把模块分成六类原因：new、source-changed、user-requested、cold-reader-failed、all，以及只做机械重算的 map-changed、glossary-changed。writeSync 只对需要 AI 的页调后端，每页一次，带待解释术语和排队指令，后端不可用才换下一个。finalizeSync 零 AI，负责组装页面、盖 code_sha、补旧页决策史哨兵、重建 HOME/INDEX/manifest。

## 04 它在全局里的位置

- 层：编排层（第 2 层）
- 深度：2 · 扇入 / 扇出：1 / 12
- 路线：不在路线里

| 关系 | 模块 | 说明 |
| --- | --- | --- |
| 它用谁 | `lib/assemble.js` · `lib/backend.js` · `lib/cost.js` · `lib/fold.js` · `lib/home.js` · `lib/journal.js` · `lib/manifest.js` · `lib/map.js` · `lib/migrate.js` · `lib/source.js` · `lib/syncstate.js` · `lib/write.js` | 本模块 import 的模块（顺着依赖读的下一步） |
| 谁用它 | `child_process` · `fs` · `lib/runner.js` · `path` · `url` | 依赖 / 触发本模块的模块（入边） |
| 同一层 | `lib/ask.js` · `lib/assemble.js` · `lib/atom.js` · `lib/backend.js` · `lib/config.js` · `lib/confirm.js` · `lib/cost.js` · `lib/doctor.js` · `lib/evidence.js` · `lib/fold.js` · `lib/glossary.js` · `lib/graph.js` · `lib/human.js` · `lib/init.js` · `lib/journal.js` · `lib/lint.js` · `lib/manifest.js` · `lib/map.js` · `lib/migrate.js` · `lib/mine.js` · `lib/noise.js` · `lib/note.js` · `lib/registry.js` · `lib/repos.js` · `lib/runner.js` · `lib/section.js` · `lib/serve.js` · `lib/source.js` · `lib/syncstate.js` · `lib/write.js` · `server.js` | 都属于「编排层」 |

## 05 入口与约定

- 源文件：`lib/sync.js`
- 解析：已抽取（js）
- 未解析的引用：无

## 06 坑与边界

- map-changed 和 glossary-changed 属机械类，绝不能叫 AI 写手出稿 @ lib/sync.js
- code_sha 这类机械戳只能由 finalize 盖，LLM 不许自己写 @ lib/sync.js
- 冷读者连续失败两次的页会被 blocked，即使 --all 也不再自动重写 @ lib/sync.js
- gates.json 损坏不能静默当空表，处置记录丢了就得报给 plan @ lib/sync.js
- appendCost 记账失败单独兜底，不能让整轮写页陪葬 @ lib/sync.js
- 写到一半撞上 BoundaryChangeError 立刻中止，剩下页一律不写 @ lib/sync.js

## 07 决策史

<!-- LORE_JOURNAL:START -->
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
