---
title: lib/cli.js
summary: 把子命令分给 15 个 lib 模块的薄入口层：只做解析、转发和判定口径
last_updated: 2026-12-05
code_sha: 8afcd10
atoms: 11
commits: 11
map_fp: 81ca135b2116094a0a178d18c8e17adfa084118ceb8473fb59adf83aab7f98f4
glossary_fp: abfa660e0f3110d1e221844226a70289c8d731ccb1be8c3eb6a13edfc86da424
module: lib/cli.js
layer: 0
layer_name: 入口层
tour_step: 1
---

# lib/cli.js

> 入口层 · 路线第 1 步 · 扇入 0 / 扇出 15

## 01 一句话

把子命令分给 15 个 lib 模块的薄入口层：只做解析、转发和判定口径

## 02 可以把它想成

**像总机接线员：只负责把一句人话（子命令加旗标）接到对应的部门（依赖清单里的 15 个 lib 模块，条数以清单为准，不是 14），自己不做业务。**

这个比方在哪里不成立：它自称不判断对错，却定死了判定口径——exit 1 有四种来源、exit 0 也不总是成功。真相是：总机只对「这通请求接得对不对、该不该转」负责，不对请求内容本身的对错负责；口径它定，业务结论归别人。

## 03 30 秒看懂

node lib/cli.js <verb>：parseArgs 按 --flag value 拆参数；BOOLEAN_FLAGS 里 json/draft/clear/yes/list/home 只占位不取值，--json 是全局开关，doctor/evidence/lint 共用。main 用硬编码 switch 把动词转发给 15 个 lib 模块，不是配置表。glossary/coldread 是仅有的两个异步动词，走 resolveBackendChain('auto') 找 AI 写手；coldread 先读 map 再读 glossary。退出码 0 只代表没崩，1 有四种来源。

## 04 它在全局里的位置

- 层：入口层（依赖深度第 1 层）
- 深度：0 · 扇入 / 扇出：0 / 15
- 路线：第 1 步（入口层 · 扇入 0 · 从这里顺着依赖读）

| 关系 | 模块 | 说明 |
| --- | --- | --- |
| 它用谁 | `lib/backend.js` · `lib/coldreader.js` · `lib/confirm.js` · `lib/cost.js` · `lib/doctor.js` · `lib/evidence.js` · `lib/glossary.js` · `lib/human.js` · `lib/journal.js` · `lib/lint.js` · `lib/map.js` · `lib/note.js` · `lib/symbols.js` · `lib/syncstate.js` · `lib/write.js` | 本模块 import 的模块（顺着依赖读的下一步） |
| 谁用它 | 无 | 依赖本模块的模块（入边） |
| 它用到的外部包 | `child_process` · `fs` · `path` · `url` | 本模块 import 的外部包（不计入扇入 / 扇出） |

## 05 入口与约定

- 源文件：`lib/cli.js`
- 解析：已抽取（js）
- 未解析的引用：无

## 06 坑与边界

- 布尔开关必须单列：BOOLEAN_FLAGS 是全局解析层登记的一次性名单（json/draft/clear/yes/list/home），--json 由它管、doctor/evidence/lint 共用同一开关，各 verb 自己决定要不要输出 JSON；漏登记就会出现 doctor --json --root x 把 --root 吞成 --json 的值。BOOLEAN_FLAGS @ lib/cli.js
- 旗标的下一个 token 又是旗标时必须报错（如 doctor --capture-rate-min --json）：旧写法 out[key]=argv[++i] 会把它静默吃掉，--json 失效、阈值变成 '--json'，正是本仓最忌的「安静地不工作」。parseArgs @ lib/cli.js
- --root 给了却没值要显式报错，不能静默回落 cwd，否则读写落到调用者没预期的地方；该检查在任何 verb 分发之前，所有 verb 一致。main @ lib/cli.js
- --now 只影响 doctor：它注入「现在」的 ISO 时刻，断流天数（--gap-days-max 闸门）按它算；给了却没值或解析不了必须报错，绝不静默回落真实时钟（回落会让依赖当天日期的断言随日历自己变红）。--now @ lib/cli.js
- 确认记录默认署名 unattributed：只有 owner 本人显式 --by <who> 才写那个人名；机器代写不带 --by 时最终 confirmed_by 记成 unattributed、via 恒为 'cli'，所以机器代写冒充不了 owner。DEFAULT_CONFIRMED_BY @ lib/cli.js
- 清 human 记录缺 --yes 时只报将删条数并 exit 1：这里的 1 表示「拒绝执行」而不是运行出错，脚本方要按 stderr 文案特判，不能把所有 exit 1 当崩溃，也不能以为 0 就是删过了。cmdHumanClear @ lib/cli.js
- --verdict 与 --by 给了却没值要报错：静默回落会把一次 dispute 变成误确认（verdict 回落 confirm），也会把用户想填的署名悄悄丢掉。cmdConfirm @ lib/cli.js
- exit 1 有四种来源：用法错、拒绝执行（human clear 缺 --yes）、闸门未过（doctor 捕获率、lint 有未处理 warning）、写入被 schema 拒（AtomRejected/RecordRejected）；反过来 exit 0 也不总是成功（doctor 缺 .lore 降级 unknown 仍返回 0）。脚本方先看退出码：非零就读 stderr 的原因，0 也要再读 stdout 的消息才算真成功。main @ lib/cli.js
- glossary 与 coldread 是仅有的两个异步 verb，main 对它们返回 Promise<number>；后端一律走 resolveBackendChain('auto')，拿不到 writer 后端就明确报错，绝不写半张术语表或半批 gates。resolveBackendChain @ lib/cli.js
- verb 与模块的对应写在两处：文件头的 USAGE 帮助文案、main 里的 switch 分支，都是手写、没有注册表驱动；只改一处会让帮助文本和真实行为对不上（新增 verb 必两处同改）。USAGE @ lib/cli.js
- 依赖顺序固定：glossary 是「先 collectCandidates 再找后端、再 fillPlain、最后 writeGlossary」，coldread 是「先 readMap（lib/write.js）拿路线、再 readGlossary（lib/glossary.js）拿术语、再解析目标页」；调换顺序会拿不到路线或术语而整次失败。coldread @ lib/cli.js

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
