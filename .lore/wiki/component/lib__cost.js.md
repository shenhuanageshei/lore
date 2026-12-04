---
title: lib/cost.js
summary: 每次LLM调用记一行账，超预算就把自动档挡在门外
last_updated: 2026-12-04
code_sha: 1d79eb2
atoms: 3
commits: 3
module: lib/cost.js
layer: 1
layer_name: 编排层
tour_step: 3
---

# lib/cost.js

> 编排层 · 路线第 3 步 · 扇入 5 / 扇出 0

## 01 一句话

每次LLM调用记一行账，超预算就把自动档挡在门外

## 02 可以把它想成

**像一本记账本兼门卫：每回LLM调用都登记一行，用满了窗口就把自动档挡在门外。**

这个比方在哪里不成立：账本容得下人工手写的坏行（坏JSON跳过并计数），门卫却只认配置里的上限；上限为null时直接放行。

## 03 30 秒看懂

lib/cost.js 做两件事。一是记账：runner 每调一次 LLM 就往 .lore/.state/cost.ndjson 追加一行（ts/page/backend/ms/ok/tokens/version），成功失败都记；后端不回报 token 时 tokens 键不写，绝不用 0 冒充，否则预算闸永远算不出超支。二是预算闸：按版本（最近 git tag）切窗口，计量维度可选 tokens/calls/ms，没显式配就用 calls 兜底，因为三个 CLI 后端都不回报用量。超上限时自动档不启动，只能人工清预算或发新 tag 放行。

## 04 它在全局里的位置

- 层：编排层（第 2 层）
- 深度：1 · 扇入 / 扇出：5 / 0
- 路线：第 3 步（编排层 · 扇入 5 · 第 2 层）

| 关系 | 模块 | 说明 |
| --- | --- | --- |
| 它用谁 | 无 | 本模块 import 的模块（顺着依赖读的下一步） |
| 谁用它 | `child_process` · `fs` · `lib/cli.js` · `lib/runner.js` · `lib/sync.js` · `lib/syncstate.js` · `path` · `server.js` | 依赖 / 触发本模块的模块（入边） |
| 同一层 | `lib/ask.js` · `lib/assemble.js` · `lib/atom.js` · `lib/backend.js` · `lib/config.js` · `lib/confirm.js` · `lib/doctor.js` · `lib/evidence.js` · `lib/fold.js` · `lib/glossary.js` · `lib/graph.js` · `lib/human.js` · `lib/init.js` · `lib/journal.js` · `lib/lint.js` · `lib/manifest.js` · `lib/map.js` · `lib/migrate.js` · `lib/mine.js` · `lib/noise.js` · `lib/note.js` · `lib/registry.js` · `lib/repos.js` · `lib/runner.js` · `lib/section.js` · `lib/serve.js` · `lib/source.js` · `lib/sync.js` · `lib/syncstate.js` · `lib/write.js` · `server.js` | 都属于「编排层」 |

## 05 入口与约定

- 源文件：`lib/cost.js`
- 解析：已抽取（js）
- 未解析的引用：无

## 06 坑与边界

- tokens 拿不到就留空，写 0 冒充会让预算闸永远算不出超支 @ lib/cost.js
- 三个 CLI 后端都不回报 token，只按 tokens 计预算闸永不触发 @ lib/cost.js
- 未显式选计量维度时要用 calls 兜底，别硬套 tokens @ lib/cost.js
- 版本戳取不到 tag 时按全部账目合计，宁多算不可不闸 @ lib/cost.js
- 非法预算值在配置层就归一成 null，budgetStatus 里不再兜查 @ lib/cost.js

## 07 决策史

<!-- LORE_JOURNAL:START -->
- **fix(shell,cli,doctor,cost,runner,scripts): 代码评审收口 —— 2 🟡 + 4 🔵** — 🟡#2 壳侧消费预算状态：budgetNotice(SYNC_STATUS) 接入状态灯文案，超限可见、未配置静默。 (72bfe23, 2026-09-09)
- **fix(cost,budget,human,atom): 审计修复轮 C —— D3/D4 预算闸可触发且有出口 / D6 清除 CLI / D9 语义** — D3：预算维度支持 tokens|calls|ms，未配置 tokens 时用 calls 兜底——此前 used 恒 0， (f4ed36c, 2026-09-09)
- **feat(doctor,cost): ⓪ 期 S5+S6 —— 体检与捕获召回率 + 成本账本与预算闸** — S5 体检（lib/doctor.js + test/doctor.test.js，8/8）： (58b7958, 2026-09-09)
<!-- LORE_JOURNAL:END -->
