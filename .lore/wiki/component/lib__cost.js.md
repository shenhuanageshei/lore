---
title: lib/cost.js
summary: 成本账本记每次模型调用，预算闸按版本窗口拦住超额重写
last_updated: 2026-12-12
code_sha: cea08fe
atoms: 3
commits: 3
map_fp: b565ec49bb687a7acd467ec740d71c081bbfa07dfcfc95ae9b702ca3d2191f7d
glossary_fp: b725e2e9950cf106e07e8e31166b5034baafca3a643ce6f5442f25668a27aa51
module: lib/cost.js
layer: 1
layer_name: 编排层
tour_step: 4
---

# lib/cost.js

> 编排层 · 路线第 4 步 · 扇入 6 / 扇出 0

## 01 一句话

成本账本记每次模型调用，预算闸按版本窗口拦住超额重写

## 02 可以把它想成

**像一本只记「第几页、请谁做的、做了多久、成没成」的流水账，旁边有个按版本发工资的闸门：预算用完，这个版本就不再开新活儿。**

这个比方在哪里不成立：三处会失真：token 拿不到却写 0（闸永远不响）、账本里混进坏行（读账直接崩）、预算按提交而不是按版本切窗口（每个版本都像没花过钱）。

## 03 30 秒看懂

这是编排层的成本账本与预算闸。每次 LLM（大模型）调用，runner（跑批调度进程，负责一版页重写）都无条件往 .lore/.state/cost.ndjson 追加一行，记下页面、后端、耗时、成败。token 用量拿不到就留空，绝不写 0 冒充。预算按「每个版本」算：窗口键取最近的 git tag，取不到就按全部账目合计，宁可多算也不放过。计量维度可回退：tokens、calls、ms——三个后端都不报 token，所以默认按 calls（账目条数）兜底，否则闸永远算不出超支。超支时自动档不启动，等人工清空预算或发新 tag 开新窗口。

## 04 它在全局里的位置

- 层：编排层（依赖深度第 2 层）
- 深度：1 · 扇入 / 扇出：6 / 0
- 路线：第 4 步（编排层 · 扇入 6 · 依赖深度第 2 层）

| 关系 | 模块 | 说明 |
| --- | --- | --- |
| 它用谁 | 无 | 本模块 import 的模块（顺着依赖读的下一步） |
| 谁用它 | `lib/cli.js` · `lib/runner.js` · `lib/sync.js` · `lib/syncstate.js` · `lib/write.js` · `server.js` | 依赖本模块的模块（入边） |
| 它用到的外部包 | `child_process` · `fs` · `path` | 本模块 import 的外部包（不计入扇入 / 扇出） |

## 05 入口与约定

- 源文件：`lib/cost.js`
- 解析：已抽取（js）
- 对外出口：`BUDGET_DIMENSIONS` · `COST_FIELDS` · `COST_FILE` · `COST_SCHEMA_VERSION` · `DEFAULT_BUDGET_DIMENSION` · `UNKNOWN_VERSION` · `appendCost` · `budgetStatus` · `costPath` · `costRecord` · `meterUsage` · `readCost` …共 16 个（已列前 12 个）
- 符号规模：函数 10 · 常量 8 · 共 18 个符号
- 入口分：1（一层深）
- 外部依赖：`child_process` · `fs` · `path`（共 3 个）
- 未解析的引用：无

## 06 坑与边界

- token 用量拿不到时必须留空，写 0 会让预算闸永远算不出超支 @ lib/cost.js
- 版本戳取不到 git tag 时用 unknown，账目全部计入窗口，宁多算不漏闸 @ lib/cost.js
- 未显式选维度时按 calls 兜底，只按 token 计预算在三个 CLI 后端上恒为 0 @ lib/cost.js
- 坏行只跳过并计数，账本会被人工追加所以读账不能崩 @ lib/cost.js
- ms 非有限值的行按 0 计，既不虚增也不让它击落闸 @ lib/cost.js

## 07 决策史

<!-- LORE_JOURNAL:START -->
- **fix(shell,cli,doctor,cost,runner,scripts): 代码评审收口 —— 2 🟡 + 4 🔵** — 🟡#2 壳侧消费预算状态：budgetNotice(SYNC_STATUS) 接入状态灯文案，超限可见、未配置静默。 (72bfe23, 2026-09-09)
- **fix(cost,budget,human,atom): 审计修复轮 C —— D3/D4 预算闸可触发且有出口 / D6 清除 CLI / D9 语义** — D3：预算维度支持 tokens|calls|ms，未配置 tokens 时用 calls 兜底——此前 used 恒 0， (f4ed36c, 2026-09-09)
- **feat(doctor,cost): ⓪ 期 S5+S6 —— 体检与捕获召回率 + 成本账本与预算闸** — S5 体检（lib/doctor.js + test/doctor.test.js，8/8）： (58b7958, 2026-09-09)
<!-- LORE_JOURNAL:END -->

## 08 本页用到的词

- `LLM` —— 大语言模型，lore 靠它读源码并重写 wiki 页面
