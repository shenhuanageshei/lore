---
title: lib/confirm.js
summary: 确认只追加不改写，有效状态由最新一条确认派生出来
last_updated: 2026-12-04
code_sha: 5641521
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

确认只追加不改写，有效状态由最新一条确认派生出来

## 02 可以把它想成

**像贴在档案卡上的批注贴纸：卡片上原来的状态谁都不许涂掉，最新那张贴纸写着的才算数。**

这个比方在哪里不成立：要撤销一条确认时若去改卡片本身或撕掉贴纸，就破了规矩——journal 只追加不删除，撤销只能再贴一条相反的批条。

## 03 30 秒看懂

lib/confirm.js 只管确认的形状与算法，不管命令分发与落盘。确认不改写原子（atom：journal 里最小的一条知识记录）的 status，而是往 journal 追加一条独立的 confirmation 记录：判确认还是否决、谁签的名、从哪个入口来的、为什么。同一条再确认一次不写第二行；目标原子不存在直接报错。机器代写的确认署名恒为 unattributed，被 doctor、evidence 单列计数。有效状态由最新一条确认派生：confirm 变 confirmed，dispute 变 disputed；没有确认记录才回退原子自带的内联状态，两边都没有就是未定，不编造。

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

- 把确认做成改写原子 status，等于让机器替人删改已有写入 @ lib/confirm.js
- 坏 verdict 参与状态派生会把好数据覆盖成空，须先按 isBadConfirmation 跳过 @ lib/confirm.js
- 署名缺省若悄悄填成 owner，机器代写就会冒充人的宣告，缺省须恒为 unattributed @ lib/confirm.js
- 重复确认不做幂等，会在只追加的 journal 里堆出成片同义记录 @ lib/confirm.js
- 目标原子 id 不校验就写入，会留下指向不存在条目的确认，须 findAtom 报 unknown-atom @ lib/confirm.js

## 07 决策史

<!-- LORE_JOURNAL:START -->
- **fix(atom,confirm,doctor,journal,note,hook,cli): ① 期遗留清零** — 审计 D5：deriveStatus 遇未知 verdict 回退内联 status（实测 {status:'draft',from:'inline'}）， (2464e8f, 2026-09-10)
- **fix(confirm,doctor,evidence): ① 期审计修复 —— 🔴D1 确认来源可证 + D2/D3/D4/D9** — 🔴D1：lore confirm 的 confirmed_by 默认从 'owner' 改为 'unattributed'，新增 via 字段； (70534bc, 2026-09-09)
- **feat(confirm,evidence,cli,doctor): ① 期 S3+S4 —— 确认闭环 + 证据账本** — S3（42/42）：lib/confirm.js（确认记录 kind:confirmation、有效状态派生、findAtom/confirmAtom/ (c8aadfd, 2026-09-09)
<!-- LORE_JOURNAL:END -->
