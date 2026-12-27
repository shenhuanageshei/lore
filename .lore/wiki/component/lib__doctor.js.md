---
title: lib/doctor.js
summary: 只读体检 lore：把「没记下来」变成可读数字
last_updated: 2026-12-27
code_sha: b52fbe1
atoms: 11
commits: 11
map_fp: c5cb21f9dc530a61fb75134f1a33705810b77316a2b2d3581cff9407c2c44f45
glossary_fp: 7bfceeb531c8533235c10e730ce88893a70bd3549f4168e30c99378d6cf850cd
module: lib/doctor.js
layer: 1
layer_name: 编排层
tour_step: 0
---

# lib/doctor.js

> 编排层 · 不在路线里 · 扇入 2 / 扇出 6

## 01 一句话

只读体检 lore：把「没记下来」变成可读数字

## 02 可以把它想成

**像给仓库做年度体检：量体温、量血压、看化验单，只报读数不动手改药方；它专治「安静地不工作」——曾经 hook 断流三个月、85 个提交零原子而没人察觉。**

这个比方在哪里不成立：一旦要写盘（改 .git/hooks、替用户改配置）或要替人下「健康/不健康」结论，它就只交出读数：阈值是否越界、闸门通不通过，判定权回到调用方（CLI / 壳状态行 / CI）手里。

## 03 30 秒看懂

lib/doctor.js 是 lore 的只读体检工具，位于编排层第 2 层。它把「安静地不工作」变成数字：hook stub 是否仍指向本引擎、hook 捕获路径沉默了多少天、最近 N 个提交里决策原子的窗口捕获率、决策/踩坑/无正文/噪音分布与确认进度。它只读 git 与 .lore/journal，绝不写盘、绝不调迁移器改 hook；测不出的数字一律标 unknown，绝不用 0 冒充。配置了 doctor: 阈值时闸门生效，低于阈值退出码非零。

## 04 它在全局里的位置

- 层：编排层（依赖深度第 2 层）
- 深度：1 · 扇入 / 扇出：2 / 6
- 路线：不在路线里

| 关系 | 模块 | 说明 |
| --- | --- | --- |
| 它用谁 | `lib/backend.js` · `lib/confirm.js` · `lib/fold.js` · `lib/journal.js` · `lib/migrate.js` · `lib/noise.js` | 本模块 import 的模块（顺着依赖读的下一步） |
| 谁用它 | `lib/cli.js` · `server.js` | 依赖本模块的模块（入边） |
| 它用到的外部包 | `child_process` · `fs` · `path` · `url` | 本模块 import 的外部包（不计入扇入 / 扇出） |

## 05 入口与约定

- 源文件：`lib/doctor.js`
- 解析：已抽取（js）
- 对外出口：`DEFAULT_CAPTURE_WINDOW` · `DOCTOR_SCHEMA_VERSION` · `GATE_LIMITS` · `UNKNOWN` · `WRITER_BACKENDS` · `checkWriter` · `diagnose` · `evaluateGate` · `formatReport` · `fuelReadout` · `gitInfo` · `gitWindow` …共 18 个（已列前 12 个）
- 符号规模：函数 18 · 常量 12 · 共 30 个符号
- 入口分：1（一层深）
- 外部依赖：`child_process` · `fs` · `path` · `url`（共 4 个）
- 未解析的引用：无

## 06 坑与边界

- 把 unknown 读成 0：非 git 目录、无 .lore、无 tag 都是测不出而非零，混起来等于把最危险的失败形态藏起来。UNKNOWN @ lib/doctor.js
- 拿累计捕获率判闸门：85 个历史零原子提交会把闸门永久压红，闸门口径必须是最近 N 个提交的窗口率。capture.window.ratePct @ lib/doctor.js
- 只数 refs.pitfall：那是 S3 之前的旧口径，此后恒为空，数它会报 0 且与记录层事实矛盾，踩坑要按 kind 数。kind==='pitfall' @ lib/doctor.js
- 在体检里顺手对齐 hook stub：改 .git/hooks 违反只读契约，迁移是迁移器的活。HOOK_MARKER @ lib/doctor.js
- Windows 上直 exec 探活写手：.cmd/.bat 垫片必须过 shell，否则同步抛 EINVAL，装好的 mcode 被误报不可用。needsShell @ lib/backend.js

## 07 决策史

<!-- LORE_JOURNAL:START -->
- **feat: DSH 斜杠命令、写手模型修复与 wiki 提速；改用 MITNA 许可** (f752598, 2026-12-23)
- **feat(shell,doctor,server): 壳阶段 A+B —— 浅色精密工作台视觉地基 + 状态行燃料读数** — 阶段 A（site/index.html）：旧视觉语言换成设计 §5.2 tokens（弱色 #6B7280 达标 ≥4.5:1）、 (7472cdb, 2026-09-10)
- **fix(atom,confirm,doctor,journal,note,hook,cli): ① 期遗留清零** — 审计 D5：deriveStatus 遇未知 verdict 回退内联 status（实测 {status:'draft',from:'inline'}）， (2464e8f, 2026-09-10)
- **fix(confirm,doctor,evidence): ① 期审计修复 —— 🔴D1 确认来源可证 + D2/D3/D4/D9** — 🔴D1：lore confirm 的 confirmed_by 默认从 'owner' 改为 'unattributed'，新增 via 字段； (70534bc, 2026-09-09)
- **feat(confirm,evidence,cli,doctor): ① 期 S3+S4 —— 确认闭环 + 证据账本** — S3（42/42）：lib/confirm.js（确认记录 kind:confirmation、有效状态派生、findAtom/confirmAtom/ (c8aadfd, 2026-09-09)
- **feat(journal,noise,doctor): ① 期 S1+S2 —— schema 接线生效 + 噪音分类器** — S1（74/74）：所有原子写入经 lib/atom.js 的 normalizeAtom 校验后落盘（lib/journal.js 统一入口）， (28def1e, 2026-09-09)
- **fix(doctor): 捕获闸门改窗口率 + 文档按设计评审修订** — 评审 🟡#2：设计 §7⓪ 要求「下 N 个提交中 ≥X%」的前向窗口，实现用的是全仓累计率—— (888863e, 2026-09-09)
- **fix(shell,cli,doctor,cost,runner,scripts): 代码评审收口 —— 2 🟡 + 4 🔵** — 🟡#2 壳侧消费预算状态：budgetNotice(SYNC_STATUS) 接入状态灯文案，超限可见、未配置静默。 (72bfe23, 2026-09-09)
- **feat(resident,note,doctor,cli): S8 —— agent 代捕获约定 + 捕获召回率闸门（评审 🔴#1/#2）** — lib/resident.js：resident 区块新增捕获约定（做出非显然决策时追加 kind:decision 的 draft 原子， (431eb2d, 2026-09-09)
- **fix(doctor,lint,cli,shell): 审计修复轮 A —— D1 踩坑可见性 / D9 lint 规则 / D5 portal base / D8 bin / --root 校验** — D1：doctor 增按 kind 统计的踩坑数，与 refs.pitfall 两个口径分列（此前只数 refs.pitfall 恒 0， (aad8c01, 2026-09-09)
- **feat(doctor,cost): ⓪ 期 S5+S6 —— 体检与捕获召回率 + 成本账本与预算闸** — S5 体检（lib/doctor.js + test/doctor.test.js，8/8）： (58b7958, 2026-09-09)
<!-- LORE_JOURNAL:END -->

## 08 本页用到的词

- `Windows` —— 微软的桌面操作系统，本项目需特殊处理其 .cmd 启动方式
