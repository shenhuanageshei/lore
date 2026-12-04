---
title: lib/cli.js
summary: lore 的统一 CLI 入口：只做参数解析和分发，业务都在别的模块
last_updated: 2026-12-04
code_sha: b52fbe1
atoms: 11
commits: 11
module: lib/cli.js
layer: 0
layer_name: 入口层
tour_step: 1
---

# lib/cli.js

> 入口层 · 路线第 1 步 · 扇入 0 / 扇出 9

## 01 一句话

lore 的统一 CLI 入口：只做参数解析和分发，业务都在别的模块

## 02 可以把它想成

**像总机转接台：所有命令先到这里登记，它只负责听清要办什么、找到对应科室、把听不懂或缺料的话退回去，绝不自己替科室干活。**

这个比方在哪里不成立：一旦它开始自己判断业务规则（记录长什么样、状态怎么派生、什么算合格），同一套规则就会出现两份，改一处必漏另一处；那时它不再是转接台，而是第二个实现。

## 03 30 秒看懂

lib/cli.js 是 lore 唯一的命令行入口，本身不存业务逻辑：它先把命令行切成动词加旗标，再按动词转交给 human、confirm、journal、doctor、evidence、cost、map、note、syncstate 等模块，自己只干三件事——查参数齐不齐、把目录路径算对、把模块抛出的已知错误翻译成一句人话加退出码。所有「给了旗标却没值」的地方都显式报用法错误，绝不静默回落默认值；缺 --yes 的清除只报条数并以退出码 1 结束；确认记录默认署名为 unattributed，机器代写不得冒充 owner。

## 04 它在全局里的位置

- 层：入口层（第 1 层）
- 深度：0 · 扇入 / 扇出：0 / 9
- 路线：第 1 步（入口层 · 扇入 0 · 从这里顺着依赖读）

| 关系 | 模块 | 说明 |
| --- | --- | --- |
| 它用谁 | `lib/confirm.js` · `lib/cost.js` · `lib/doctor.js` · `lib/evidence.js` · `lib/human.js` · `lib/journal.js` · `lib/map.js` · `lib/note.js` · `lib/syncstate.js` | 本模块 import 的模块（顺着依赖读的下一步） |
| 谁用它 | `child_process` · `fs` · `path` · `url` | 依赖 / 触发本模块的模块（入边） |
| 同一层 | `lib/coldreader.js` · `lib/docs.js` · `lib/fingerprint.js` · `lib/hook.js` · `lib/lorehook.js` · `lib/mcp.js` · `lib/portal.js` | 都属于「入口层」 |

## 05 入口与约定

- 源文件：`lib/cli.js`
- 解析：已抽取（js）
- 未解析的引用：无

## 06 坑与边界

- 布尔开关必须单列，否则 doctor --json --root x 会把 --root 吞成 --json 的值：BOOLEAN_FLAGS @ lib/cli.js
- 旗标的下一个 token 又是旗标时必须报错，旧写法 out[key]=argv[++i] 会把它静默吃掉：parseArgs @ lib/cli.js
- --root 给了却没值要显式报错，不能静默回落 cwd，否则读写落到调用者没预期的地方：main @ lib/cli.js
- --now 给了却解析不了要报错，静默回落真实时钟会让依赖日期的断言随日历自己变红：main @ lib/cli.js
- 确认记录默认署名 unattributed，机器代写不得冒充 owner：DEFAULT_CONFIRMED_BY @ lib/cli.js
- 清 human 记录缺 --yes 时只报将删条数并 exit 1，不能 exit 0 装成没事发生：cmdHumanClear @ lib/cli.js
- --verdict 与 --by 给了却没值要报错，静默回落会把 dispute 变成一次误确认：cmdConfirm @ lib/cli.js

## 07 决策史

<!-- LORE_JOURNAL:START -->
- **feat(cli): doctor --now 注入时钟 —— 断流天数不再依赖当天日期** — 问题：doctor 的断流天数用真实时钟算，而测试夹具把「现在」写死在 2026-09-10。 (9d71771, 2026-10-19)
- **fix(atom,confirm,doctor,journal,note,hook,cli): ① 期遗留清零** — 审计 D5：deriveStatus 遇未知 verdict 回退内联 status（实测 {status:'draft',from:'inline'}）， (2464e8f, 2026-09-10)
- **fix(confirm,doctor,evidence): ① 期审计修复 —— 🔴D1 确认来源可证 + D2/D3/D4/D9** — 🔴D1：lore confirm 的 confirmed_by 默认从 'owner' 改为 'unattributed'，新增 via 字段； (70534bc, 2026-09-09)
- **feat(confirm,evidence,cli,doctor): ① 期 S3+S4 —— 确认闭环 + 证据账本** — S3（42/42）：lib/confirm.js（确认记录 kind:confirmation、有效状态派生、findAtom/confirmAtom/ (c8aadfd, 2026-09-09)
- **fix(doctor): 捕获闸门改窗口率 + 文档按设计评审修订** — 评审 🟡#2：设计 §7⓪ 要求「下 N 个提交中 ≥X%」的前向窗口，实现用的是全仓累计率—— (888863e, 2026-09-09)
- **fix(shell,cli,doctor,cost,runner,scripts): 代码评审收口 —— 2 🟡 + 4 🔵** — 🟡#2 壳侧消费预算状态：budgetNotice(SYNC_STATUS) 接入状态灯文案，超限可见、未配置静默。 (72bfe23, 2026-09-09)
- **fix(cost,budget,human,atom): 审计修复轮 C —— D3/D4 预算闸可触发且有出口 / D6 清除 CLI / D9 语义** — D3：预算维度支持 tokens|calls|ms，未配置 tokens 时用 calls 兜底——此前 used 恒 0， (f4ed36c, 2026-09-09)
- **feat(resident,note,doctor,cli): S8 —— agent 代捕获约定 + 捕获召回率闸门（评审 🔴#1/#2）** — lib/resident.js：resident 区块新增捕获约定（做出非显然决策时追加 kind:decision 的 draft 原子， (431eb2d, 2026-09-09)
- **fix(doctor,lint,cli,shell): 审计修复轮 A —— D1 踩坑可见性 / D9 lint 规则 / D5 portal base / D8 bin / --root 校验** — D1：doctor 增按 kind 统计的踩坑数，与 refs.pitfall 两个口径分列（此前只数 refs.pitfall 恒 0， (aad8c01, 2026-09-09)
- **feat(doctor,cost): ⓪ 期 S5+S6 —— 体检与捕获召回率 + 成本账本与预算闸** — S5 体检（lib/doctor.js + test/doctor.test.js，8/8）： (58b7958, 2026-09-09)
- **feat(human,cli): ⓪ 期 S4 —— per-human 存储层 + 统一 CLI 与边界** — S4a 存储层（lib/human.js + test/human.test.js，7/7）： (489f9cb, 2026-09-09)
<!-- LORE_JOURNAL:END -->
