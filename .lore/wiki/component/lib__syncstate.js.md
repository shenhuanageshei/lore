---
title: lib/syncstate.js
summary: 同步控制的本地状态层：档位、队列、预算、runner 存活
last_updated: 2026-12-27
code_sha: b52fbe1
atoms: 14
commits: 14
map_fp: 8d0b16f13dc1de681ee3402e2dc64373a1100ad4f4c8d4661a6d8db8d4530cac
glossary_fp: 9e628779de294c99a3397ae93c4d1d60d62afd50301a3a0888a840f7ab1df064
module: lib/syncstate.js
layer: 1
layer_name: 编排层
tour_step: 4
---

# lib/syncstate.js

> 编排层 · 路线第 4 步 · 扇入 7 / 扇出 1

## 01 一句话

同步控制的本地状态层：档位、队列、预算、runner 存活

## 02 可以把它想成

**像办公室门口的三个开关加一块值班板：sync.json 是档位旋钮（手动/通知/自动），rewrite 队列是「这页要重写」的便签墙，budget.json 是本月额度条，runner.pid 是交接本上写着的工位号加落笔时间——只写工位号不写时间，就不知道换人没换岗。**

这个比方在哪里不成立：像真的开关面板：断电（.state 目录不存在）时灯全灭但面板不炸，读不出来一律回落默认档 notify；文件被写坏相当于面板被砸扁，读的时候当没配、要写的时候报一句人话错误而不是把调用方炸飞。

## 03 30 秒看懂

lib/syncstate.js 是 lore 的本地状态中枢：状态都落在 .state/ 目录的小文件里——sync.json 存同步档位（manual/notify/auto）和 debounce、max_pages、backend 等参数，rewrite-requests.ndjson 存「这页要重写」的排队意图，budget.json 存成本上限与计量维度，runner.pid 存运行器 pid 加写入时间。读取一律 best-effort：文件缺失、JSON 坏掉、值非法都回默认值，绝不抛错把 ticker 打崩；写入则校验并合并，切档位不会抹掉用户配好的参数。

## 04 它在全局里的位置

- 层：编排层（依赖深度第 2 层）
- 深度：1 · 扇入 / 扇出：7 / 1
- 路线：第 4 步（编排层 · 扇入 7 · 依赖深度第 2 层）

| 关系 | 模块 | 说明 |
| --- | --- | --- |
| 它用谁 | `lib/cost.js` | 本模块 import 的模块（顺着依赖读的下一步） |
| 谁用它 | `lib/cli.js` · `lib/hook.js` · `lib/pipeline.js` · `lib/runner.js` · `lib/schedule.js` · `lib/sync.js` · `server.js` | 依赖本模块的模块（入边） |
| 它用到的外部包 | `fs` · `path` | 本模块 import 的外部包（不计入扇入 / 扇出） |

## 05 入口与约定

- 源文件：`lib/syncstate.js`
- 解析：已抽取（js）
- 对外出口：`BUDGET_DEFAULTS` · `RUNNER_STALE_MS` · `appendAutoRun` · `appendRewriteRequest` · `clearAutoPending` · `clearRunnerPid` · `readAutoPending` · `readAutoRuns` · `readBudgetConfig` · `readRewriteRequests` · `readRunnerPid` · `readSyncConfig` …共 20 个（已列前 12 个）
- 符号规模：函数 18 · 常量 11 · 共 29 个符号
- 入口分：1（一层深）
- 外部依赖：`fs` · `path`（共 2 个）
- 未解析的引用：无

## 06 坑与边界

- writeSyncMode 覆盖式写会把用户配的 debounce_minutes、max_pages、backend 静默抹回默认，控制台来回切一次档就变成「配了却像没配」——切档必须合并而非覆盖 @ lib/syncstate.js
- runnerAlive 只看 pid 存活会被 pid 复用骗过，机器重启后 ticker 以为运行器还在跑就永不触发；必须同时校验 ts 未超 RUNNER_STALE_MS @ lib/syncstate.js
- BACKENDS 白名单漏掉 dsh 时，「钉死 dsh」读侧会静默回落成 auto（探测链第一个恰好也是 dsh，看不出问题），写侧却直接 400，控制台存不进去 @ lib/syncstate.js
- appendRewriteRequest 纯 append 不去重会让同一页在队列里堆多行；有新指令时要先删旧行再重写，无指令的重复排队直接跳过 @ lib/syncstate.js
- readBudgetConfig 遇到坏配置必须回落成「未配置」，否则一个损坏的 budget.json 就能让 ticker 直接崩掉，坏配置不该比好配置更致命 @ lib/syncstate.js

## 07 决策史

<!-- LORE_JOURNAL:START -->
- **feat: DSH 斜杠命令、写手模型修复与 wiki 提速；改用 MITNA 许可** (f752598, 2026-12-23)
- **fix(syncstate): backend 白名单补上 dsh —— 「钉死 dsh」此前被静默吃掉** — 白名单是 auto|claude|codex|opencode，漏了 dsh。于是「钉死 dsh」这条诉求 (b9eb5cc, 2026-10-20)
- **fix(cost,budget,human,atom): 审计修复轮 C —— D3/D4 预算闸可触发且有出口 / D6 清除 CLI / D9 语义** — D3：预算维度支持 tokens|calls|ms，未配置 tokens 时用 calls 兜底——此前 used 恒 0， (f4ed36c, 2026-09-09)
- **feat(doctor,cost): ⓪ 期 S5+S6 —— 体检与捕获召回率 + 成本账本与预算闸** — S5 体检（lib/doctor.js + test/doctor.test.js，8/8）： (58b7958, 2026-09-09)
- **feat(runner): backend chain failover + sync.json backend field + console dropdown** (6de31c1, 2026-07-19)
- **fix(runner,syncstate): per-page rewrite timeout 600s→1200s; stale upper bound 90→180min** — Auto runs showed component pages timing out at 600s while the one that (36b394b, 2026-06-14)
- **fix(syncstate,runner,server): runner.pid stale detection — kill pid-reuse deadlock** — After a reboot the old runner's pid gets reused by another process; (2ceb415, 2026-06-14)
- **feat(syncstate): rewrite-request carries optional instruction — sync (no-instr) dedupes, rewrite (instr) updates in place** (1287b15, 2026-06-13)
- **feat(syncstate): auto.stale_threshold config (default 15)** (28a4fab, 2026-06-12)
- **fix: no-cache static headers (module-cache white screen), windowsHide all detached spawns, config edit UI** — - serveStatic sends Cache-Control: no-cache — stale shell.mjs in the browser (c01c63b, 2026-06-11)
- **feat(syncstate): auto mode + config/pending/pid/runs state (B2)** — B1 'auto rejected' assertions flipped (syncstate throw + server 400 → 200) (f2a8209, 2026-06-10)
- **feat(server): finalize-spawn + rewrite-request queue API (safeWikiPage-guarded)** — Polish from prior reviews: echo sanitized mode value, symmetric page guard (852c5d5, 2026-06-09)
- **feat(syncstate): rewrite-request queue (ndjson append, per-page dedupe)** — Also align spec wording: sync.json write is whole-file overwrite (torn reads (79a30f2, 2026-06-09)
- **feat(syncstate): per-machine sync mode read/write (.state/sync.json, default notify)** (c44e73d, 2026-06-09)
<!-- LORE_JOURNAL:END -->

## 08 本页用到的词

- `Auto` —— 自动档（auto）：sync 档位之一，由 runner 在后台定时自动重写过时页面，无需人工触发。
- `B1` —— 同步控制台第一期（B1 控制面）：提供 manual/notify 档位、控制 API 与壳控制台，零 LLM。
