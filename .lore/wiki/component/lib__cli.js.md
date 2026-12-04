---
title: lib/cli.js
summary: CLI 唯一入口：只做参数映射，把活儿转给 14 个模块
last_updated: 2026-12-04
code_sha: 05ea1c2
atoms: 11
commits: 11
module: lib/cli.js
layer: 0
layer_name: 入口层
tour_step: 1
---

# lib/cli.js

> 入口层 · 路线第 1 步 · 扇入 0 / 扇出 14

## 01 一句话

CLI 唯一入口：只做参数映射，把活儿转给 14 个模块

## 02 可以把它想成

**像公司总机：访客报需求，总机不判断对错、不办业务，只按词条把电话转给 14 个部门（human、confirm、journal、doctor、evidence、cost、map、note、syncstate、lint、glossary、coldreader、backend、write），并在最后报一句「这事办成了没」。**

这个比方在哪里不成立：总机不办业务，但总机定「什么算办成」的判定口径——这层语义在总机身上：exit 1 兼表用法错/拒绝执行/闸门失败/写入被拒，doctor 缺 .lore 降级却仍 exit 0；这类「退出码当契约用」的地方正是类比失效处，得去 main 的 switch 和各 cmd* 函数看。

## 03 30 秒看懂

node lib/cli.js 只做参数映射，不写业务：visit/read/blackbox→human，note→note，confirm→confirm（--list 读 journal），evidence→evidence，budget→syncstate+cost，doctor→doctor，map→map，glossary→glossary+backend，lint→lint，coldread→coldreader+write+backend+glossary；--json 是全局布尔开关，doctor/evidence/lint 共用。

## 04 它在全局里的位置

- 层：入口层（依赖深度第 1 层）
- 深度：0 · 扇入 / 扇出：0 / 14
- 路线：第 1 步（入口层 · 扇入 0 · 从这里顺着依赖读）

| 关系 | 模块 | 说明 |
| --- | --- | --- |
| 它用谁 | `lib/backend.js` · `lib/coldreader.js` · `lib/confirm.js` · `lib/cost.js` · `lib/doctor.js` · `lib/evidence.js` · `lib/glossary.js` · `lib/human.js` · `lib/journal.js` · `lib/lint.js` · `lib/map.js` · `lib/note.js` · `lib/syncstate.js` · `lib/write.js` | 本模块 import 的模块（顺着依赖读的下一步） |
| 谁用它 | 无 | 依赖本模块的模块（入边） |
| 它用到的外部包 | `child_process` · `fs` · `path` · `url` | 本模块 import 的外部包（不计入扇入 / 扇出） |

## 05 入口与约定

- 源文件：`lib/cli.js`
- 解析：已抽取（js）
- 未解析的引用：无

## 06 坑与边界

- 布尔开关必须单列：BOOLEAN_FLAGS 是全局解析层登记的一次性名单（json/draft/clear/yes/list/home），--json 虽归 doctor 也由它管，evidence、lint 共用同一个开关；漏登记就会出现 doctor --json --root x 把 --root 吞成 --json 的值。BOOLEAN_FLAGS @ lib/cli.js
- 旗标的下一个 token 又是旗标时必须报错（如 doctor --capture-rate-min --json）：旧写法 out[key]=argv[++i] 会把它静默吃掉，--json 失效、阈值变成 '--json'，正是本仓最忌的「安静地不工作」。parseArgs @ lib/cli.js
- --root 给了却没值要显式报错，不能静默回落 cwd，否则读写落到调用者没预期的地方；该检查在任何 verb 分发之前，所有 verb 一致。main @ lib/cli.js
- --now 只影响 doctor：它注入「现在」的 ISO 时刻，断流天数（--gap-days-max 闸门）按它算，doctor 的捕获率/断流断言依赖它；缺省走真实时钟，所以依赖当天日期的断言会随日历自己变红（2026-10-10 实测 39d>30d）。给了却没值或解析不了必须报错。--now @ lib/cli.js
- 确认记录默认署名 unattributed：只有 owner 本人显式 --by <who> 才写那个人名；机器代写（agent 自动捕获）不带 --by 时最终 confirmed_by 记成 unattributed、via 恒为 'cli'，所以机器代写冒充不了 owner。DEFAULT_CONFIRMED_BY @ lib/cli.js
- 清 human 记录缺 --yes 时只报将删条数并 exit 1：这里的 1 表示「拒绝执行」而不是运行出错，脚本方要按 stderr 文案特判，不能把所有 exit 1 当崩溃，也不能以为 0 就是删过了。cmdHumanClear @ lib/cli.js
- --verdict 与 --by 给了却没值要报错：静默回落会把一次 dispute 变成误确认（verdict 回落 confirm），也会把用户想填的署名悄悄丢掉。cmdConfirm @ lib/cli.js
- exit 1 有四种来源：用法错、拒绝执行（human clear 缺 --yes）、闸门未过（doctor 捕获率、lint 有未处理 warning）、写入被 schema 拒（AtomRejected/RecordRejected）；反过来 exit 0 也不总是成功（doctor 缺 .lore 降级 unknown 仍返回 0），脚本方必须读 stdout 消息再判断。main @ lib/cli.js
- glossary 与 coldread 是仅有的两个异步 verb，main 对它们返回 Promise<number>；后端一律走 resolveBackendChain('auto')，拿不到 writer 后端就明确报错，绝不写半张术语表或半批 gates。resolveBackendChain @ lib/cli.js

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
