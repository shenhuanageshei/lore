---
title: lib/confirm.js
summary: 确认只追加不改原状态，有效状态靠派生算出来
last_updated: 2026-12-04
code_sha: 1d79eb2
atoms: 3
commits: 3
module: lib/confirm.js
layer: 1
layer_name: 编排层
tour_step: 5
---

# lib/confirm.js

> 编排层 · 路线第 5 步 · 扇入 3 / 扇出 2

## 01 一句话

确认只追加不改原状态，有效状态靠派生算出来

## 02 可以把它想成

**像给决定本贴便签：便签一张张往上贴，条目上原来写的状态一个字都不改，要看当前结论时翻到该条目最新那张便签读出来。**

这个比方在哪里不成立：便签写坏了（verdict 不在 confirm/dispute 里）就不算数——不能拿它盖住原文，只能回退到条目上原本写着的状态，同时把坏便签的条数单独报出来，不让它悄悄消失。

## 03 30 秒看懂

confirm.js 管「owner 认不认这条决定」。它不改原条目，只往 journal 追加一条 kind 为 confirmation 的记录：目标 atom、verdict（confirm/dispute）、署名、时间、理由。原条目的 status 永不改写——机器不替人删改。看状态取该 atom 最新一条确认派生：confirm→confirmed，dispute→disputed；没有确认回退原 status，都没有就是未定。重复同 verdict 同理由不写第二行。署名缺省 unattributed，机器代写不冒充 owner。坏 verdict 不参与派生，但条数照报。

## 04 它在全局里的位置

- 层：编排层（第 2 层）
- 深度：1 · 扇入 / 扇出：3 / 2
- 路线：第 5 步（编排层 · 扇入 3 · 第 2 层）

| 关系 | 模块 | 说明 |
| --- | --- | --- |
| 它用谁 | `lib/fold.js` · `lib/journal.js` | 本模块 import 的模块（顺着依赖读的下一步） |
| 谁用它 | `lib/cli.js` · `lib/doctor.js` · `lib/evidence.js` | 依赖 / 触发本模块的模块（入边） |
| 同一层 | `lib/ask.js` · `lib/assemble.js` · `lib/atom.js` · `lib/backend.js` · `lib/config.js` · `lib/cost.js` · `lib/doctor.js` · `lib/evidence.js` · `lib/fold.js` · `lib/glossary.js` · `lib/graph.js` · `lib/human.js` · `lib/init.js` · `lib/journal.js` · `lib/lint.js` · `lib/manifest.js` · `lib/map.js` · `lib/migrate.js` · `lib/mine.js` · `lib/noise.js` · `lib/note.js` · `lib/registry.js` · `lib/repos.js` · `lib/runner.js` · `lib/section.js` · `lib/serve.js` · `lib/source.js` · `lib/sync.js` · `lib/syncstate.js` · `lib/write.js` · `server.js` | 都属于「编排层」 |

## 05 入口与约定

- 源文件：`lib/confirm.js`
- 解析：已抽取（js）
- 未解析的引用：无

## 06 坑与边界

- 原条目 status 永不改写，有效状态只从最新确认派生 @ effectiveStatus @ lib/confirm.js
- 坏 verdict 不参与派生，却必须单列计数，不能静默丢 @ isBadConfirmation @ lib/confirm.js
- 两条派生入口口径必须一致，否则 doctor 与 evidence 会给出不同答案 @ latestByAtom @ lib/confirm.js
- 重复同 verdict 同理由要幂等，不能追加第二行 @ confirmAtom @ lib/confirm.js
- 指向不存在的原子必须明确报错，不能静默写一条确认 @ confirmAtom @ lib/confirm.js

## 07 决策史

<!-- LORE_JOURNAL:START -->
- **fix(atom,confirm,doctor,journal,note,hook,cli): ① 期遗留清零** — 审计 D5：deriveStatus 遇未知 verdict 回退内联 status（实测 {status:'draft',from:'inline'}）， (2464e8f, 2026-09-10)
- **fix(confirm,doctor,evidence): ① 期审计修复 —— 🔴D1 确认来源可证 + D2/D3/D4/D9** — 🔴D1：lore confirm 的 confirmed_by 默认从 'owner' 改为 'unattributed'，新增 via 字段； (70534bc, 2026-09-09)
- **feat(confirm,evidence,cli,doctor): ① 期 S3+S4 —— 确认闭环 + 证据账本** — S3（42/42）：lib/confirm.js（确认记录 kind:confirmation、有效状态派生、findAtom/confirmAtom/ (c8aadfd, 2026-09-09)
<!-- LORE_JOURNAL:END -->
