---
title: lib/runner.js
summary: 自动重写调度中枢：判定何时跑、派谁写、何时组装
last_updated: 2026-12-27
code_sha: b52fbe1
atoms: 27
commits: 27
map_fp: 5d506a52b0e282904f7d2944a6c63e48bf3aab19e500b1739cdcbc9587f8bf0c
glossary_fp: 32db19ba6dee667e417e8e8cd9492e7f93d04dd0dfbb7e0488faa43daa235d0d
module: lib/runner.js
layer: 1
layer_name: 编排层
tour_step: 0
---

# lib/runner.js

> 编排层 · 不在路线里 · 扇入 2 / 扇出 13

## 01 一句话

自动重写调度中枢：判定何时跑、派谁写、何时组装

## 02 可以把它想成

**像小区门卫加调度室：先看有没有人在跑、等没到静默期、预算够不够，点头才放一台写手车出去逐页涂改。**

这个比方在哪里不成立：门卫不写内容，只管何时开门、派谁去、收没收到货；页面骨架的组装是另一道工序（finalize）。

## 03 30 秒看懂

lib/runner.js 是自动档的调度中枢。shouldRunAuto 是纯函数，判断五件事：有没有 runner 在跑、是不是 auto 模式、预算是否超支、离上轮结束是否过了冷却期、队列静默期或定时点是否到。tickAuto 读配置与账本后调用它，通过才 detach 一个进程跑 runAuto，绝不抛错击落宿主。runAuto 拿后端链调 sync 的 writeSync 逐页写四段，写完清 pid、记一轮历史；只有真写成功才 spawn finalize 组装整页。qualityGate 机械校验非空、frontmatter、哨兵和长度。

## 04 它在全局里的位置

- 层：编排层（依赖深度第 2 层）
- 深度：1 · 扇入 / 扇出：2 / 13
- 路线：不在路线里

| 关系 | 模块 | 说明 |
| --- | --- | --- |
| 它用谁 | `lib/assemble.js` · `lib/backend.js` · `lib/cost.js` · `lib/failures.js` · `lib/glossary.js` · `lib/lint.js` · `lib/manifest.js` · `lib/pipeline.js` · `lib/schedule.js` · `lib/serve.js` · `lib/sync.js` · `lib/syncstate.js` · `lib/write.js` | 本模块 import 的模块（顺着依赖读的下一步） |
| 谁用它 | `lib/portal.js` · `server.js` | 依赖本模块的模块（入边） |
| 它用到的外部包 | `child_process` · `path` · `url` | 本模块 import 的外部包（不计入扇入 / 扇出） |

## 05 入口与约定

- 源文件：`lib/runner.js`
- 解析：已抽取（js）
- 对外出口：`attemptPageWithHealing` · `axisPrompt` · `failureKeyOf` · `filterAttemptable` · `qualityGate` · `runAuto` · `runEndedAt` · `shouldRunAuto` · `tickAuto`（共 9 个）
- 符号规模：函数 8 · 常量 2 · 共 10 个符号
- 入口分：2（一层深；扇出前 10%）
- 外部依赖：`child_process` · `path` · `url`（共 3 个）
- 未解析的引用：无

## 06 坑与边界

- shouldRunAuto 的轮间冷却闸一旦被删，失败页留在队列会让 ticker 每分钟重启一轮失败 run，重试风暴就此复发 @ lib/runner.js
- runnerAlive 只验进程还活着，不验那号是不是自己那台，pid 被复用后 ticker 会永远误判有人在跑而不再触发 @ lib/runner.js
- runAuto 的单页超时只给正常耗时留不到两倍冗余，改 timeoutMs 必须同步抬高 RUNNER_STALE_MS 的过期上限 @ lib/runner.js
- tickAuto 的子进程必须 detached 且由正常 shell 启动，托管式宿主环境里写手 CLI 根本起不来 @ lib/runner.js
- qualityGate 比较长度前必须先剥掉哨兵区归一，token 态新页和物化态旧页直接比长度会把正常重写误判成截断 @ lib/runner.js

## 07 决策史

<!-- LORE_JOURNAL:START -->
- **feat: DSH 斜杠命令、写手模型修复与 wiki 提速；改用 MITNA 许可** (f752598, 2026-12-23)
- **fix(t-95/t-89/t-61/t-64): 引擎评审 12 条修订（轮询缓存/批满不误判/aborted/portal 恢复/自动档计入日上限/schedule-invalid fail-closed/时区归一/单飞/nextOffPeakAt null/glossary 派生/派生视图/started 预检）+ 桥对账死进程直接重启与超时 30s + requireModuleArg trim + serve.js 预检/字面量锁/loadRepos 清理** — 窄测试：schedule 14/14、pipeline 22/22、pipeline-server+server+runner 138/138、插件 215/215、payloads 16/16。 (a40548d, 2026-12-16)
- **feat(t-92/t-93 引擎侧): 生成流水线 + 分批写页 + 峰谷时段 —— lib/schedule.js（dsh DeepSeek 官方模板/mcode 无峰/内置 2026-2027 节假日/nextOffPeakAt/配置校验）；lib/pipeline.js（六步状态机/skip-reset/recoverOnce/批次预算/术语表批次/首页计数）；server.js 五个 /api/pipeline* 端点 + 后台任务表 + 启动 recoverOnce；runner 峰谷闸与自动档每批 pages** — 窄测试：schedule 11/11、pipeline 16/16、pipeline-server+server+runner 134/134。 (eee5b7f, 2026-12-16)
- **fix(runner): 深度页的「机制档」字面量对齐 lint —— auto 档不再把机制档削掉** — prompt 只说「机制档」，而 lint（lintMissingMechanism）认的是字面量 `## 机制详解`—— (08b09f4, 2026-10-23)
- **fix(shell,cli,doctor,cost,runner,scripts): 代码评审收口 —— 2 🟡 + 4 🔵** — 🟡#2 壳侧消费预算状态：budgetNotice(SYNC_STATUS) 接入状态灯文案，超限可见、未配置静默。 (72bfe23, 2026-09-09)
- **fix(cost,budget,human,atom): 审计修复轮 C —— D3/D4 预算闸可触发且有出口 / D6 清除 CLI / D9 语义** — D3：预算维度支持 tokens|calls|ms，未配置 tokens 时用 calls 兜底——此前 used 恒 0， (f4ed36c, 2026-09-09)
- **feat(doctor,cost): ⓪ 期 S5+S6 —— 体检与捕获召回率 + 成本账本与预算闸** — S5 体检（lib/doctor.js + test/doctor.test.js，8/8）： (58b7958, 2026-09-09)
- **feat(runner): 质量门失败记新页开头片段 —— 格式类失败不再「诊断零信息」** — 7 页收敛中 syncstate/runner 两页栽在「frontmatter missing title/summary」，但 (0a4ccc7, 2026-09-08)
- **fix(runner): chain-exhausted reason names all tried backends** (192e5fb, 2026-07-19)
- **feat(runner): backend chain failover + sync.json backend field + console dropdown** (6de31c1, 2026-07-19)
- **feat(backend): claude/codex/opencode rewrite backends + detect/resolve chain** (456e4b6, 2026-07-19)
- **fix(runner): disallow Write/Edit tools in claude rewrite call — LLM was attempting Write instead of stdout, causing frontmatter quality gate failures (analyst/theme/flow pages all failed with 'frontmatter missing title/summary')** (4f6e931, 2026-06-23)
- **feat(runner): HOME rewrite prompt draws a per-repo overview, not the lore tool-flow** (ffb99ba, 2026-06-16)
- **fix(runner,syncstate): per-page rewrite timeout 600s→1200s; stale upper bound 90→180min** — Auto runs showed component pages timing out at 600s while the one that (36b394b, 2026-06-14)
- **fix(syncstate,runner,server): runner.pid stale detection — kill pid-reuse deadlock** — After a reboot the old runner's pid gets reused by another process; (2ceb415, 2026-06-14)
- **feat(runner): instruction flows queue→page→axisPrompt — rewrite carries user intent** (d782803, 2026-06-13)
- **feat(runner,sync): theme/flow layout standard — sub-headings + lists, no dense walls** (52bd07e, 2026-06-12)
- **fix(runner): token-form rewrites — sentinel regions never round-trip through the LLM** — Materialized decision-history regions reach 95K; making the model echo (6c60230, 2026-06-12)
- **fix(runner): inter-run cooldown + richer failure detail** — Queued pages that fail stay queued, so queueTs stays old and every (bf8d77a, 2026-06-12)
- **feat(runner,sync): enumeration-completeness guidance in rewrite standards** — Round-2 control test: list-type facts (entrypoint panoramas, dispatch (cf2a5fd, 2026-06-12)
- **feat(runner): all-axis worklist (manifest stale>=threshold) + per-axis rewrite prompts** — theme/flow/HOME were a dead end: never in the auto worklist, so their (74ea086, 2026-06-12)
- **feat(runner): per-page sentinel in quality gate — HOME uses HOME_STATUS** (7a2d5a8, 2026-06-12)
- **fix(runner): non-empty rewrite queue counts as pending — queueing alone triggers auto after debounce** (a217597, 2026-06-11)
- **feat(portal): route /api per repo + take over auto ticker — console fully operational behind portal** — v0.6 'portal read-only' flipped by user need: all local APIs extracted into (14ec7cc, 2026-06-11)
- **fix: no-cache static headers (module-cache white screen), windowsHide all detached spawns, config edit UI** — - serveStatic sends Cache-Control: no-cache — stale shell.mjs in the browser (c01c63b, 2026-06-11)
- **feat(runner): claudeBackend (read-only LLM, stdout) + runAuto pipeline + CLI** (963c6d8, 2026-06-10)
- **feat(runner): shouldRunAuto ticker predicate + mechanical qualityGate** (27e6698, 2026-06-10)
<!-- LORE_JOURNAL:END -->

## 08 本页用到的词

- `APIs` —— 本机 HTTP 接口，形如 /api/config、/api/sync，供前端读写配置
- `Auto` —— 自动档（auto）：sync 档位之一，由 runner 在后台定时自动重写过时页面，无需人工触发。
- `LLM` —— 大语言模型，lore 靠它读源码并重写 wiki 页面
