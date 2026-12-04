---
title: lib/journal.js
summary: 记录层唯一落盘口：校验不通过一个字节都不写
last_updated: 2026-12-04
code_sha: b52fbe1
atoms: 6
commits: 6
module: lib/journal.js
layer: 1
layer_name: 编排层
tour_step: 2
---

# lib/journal.js

> 编排层 · 路线第 2 步 · 扇入 8 / 扇出 1

## 01 一句话

记录层唯一落盘口：校验不通过一个字节都不写

## 02 可以把它想成

**像仓库唯一的入库闸口：货物先过质检，不合格的连卡车都不许进场**

这个比方在哪里不成立：分片路径只对补零 ISO 时间戳成立，'2026-9-9' 这类时间戳会把货送错货架

## 03 30 秒看懂

lib/journal.js 是 journal 目录唯一写入口。appendAtom 用 lib/atom.js 的 normalizeAtom 校验并规范化原子，不通过就抛 AtomRejected，一个字节都不落；通过后按 ts 切成 年/月/日期.ndjson 追加一行 JSON。确认记录走 appendJournalRecord：kind 必须在 NON_ATOM_KINDS 白名单里，ts 必须是补零 ISO。读侧 readAllRecords 收全部条目、坏行跳过，readAllAtoms 用 isAtomRecord 滤掉非原子条目；未知 kind 仍按原子处理，不静默丢数据。

## 04 它在全局里的位置

- 层：编排层（第 2 层）
- 深度：1 · 扇入 / 扇出：8 / 1
- 路线：第 2 步（编排层 · 扇入 8 · 第 2 层）

| 关系 | 模块 | 说明 |
| --- | --- | --- |
| 它用谁 | `lib/atom.js` | 本模块 import 的模块（顺着依赖读的下一步） |
| 谁用它 | `fs` · `lib/cli.js` · `lib/confirm.js` · `lib/doctor.js` · `lib/evidence.js` · `lib/hook.js` · `lib/mine.js` · `lib/note.js` · `lib/sync.js` · `path` | 依赖 / 触发本模块的模块（入边） |
| 同一层 | `lib/ask.js` · `lib/assemble.js` · `lib/atom.js` · `lib/backend.js` · `lib/config.js` · `lib/confirm.js` · `lib/cost.js` · `lib/doctor.js` · `lib/evidence.js` · `lib/fold.js` · `lib/glossary.js` · `lib/graph.js` · `lib/human.js` · `lib/init.js` · `lib/lint.js` · `lib/manifest.js` · `lib/map.js` · `lib/migrate.js` · `lib/mine.js` · `lib/noise.js` · `lib/note.js` · `lib/registry.js` · `lib/repos.js` · `lib/runner.js` · `lib/section.js` · `lib/serve.js` · `lib/source.js` · `lib/sync.js` · `lib/syncstate.js` · `lib/write.js` · `server.js` | 都属于「编排层」 |

## 05 入口与约定

- 源文件：`lib/journal.js`
- 解析：已抽取（js）
- 未解析的引用：无

## 06 坑与边界

- 非补零 ISO 时间戳会切出怪分片路径 @ lib/journal.js
- 校验不过时 appendAtom 抛 AtomRejected，绝不落半行 @ lib/journal.js
- 确认记录 kind 不在白名单会被 RecordRejected 拒收 @ lib/journal.js
- 原子与非原子条目混在一起会被 fold 当成原子消费 @ lib/journal.js

## 07 决策史

<!-- LORE_JOURNAL:START -->
- **fix(atom,confirm,doctor,journal,note,hook,cli): ① 期遗留清零** — 审计 D5：deriveStatus 遇未知 verdict 回退内联 status（实测 {status:'draft',from:'inline'}）， (2464e8f, 2026-09-10)
- **feat(confirm,evidence,cli,doctor): ① 期 S3+S4 —— 确认闭环 + 证据账本** — S3（42/42）：lib/confirm.js（确认记录 kind:confirmation、有效状态派生、findAtom/confirmAtom/ (c8aadfd, 2026-09-09)
- **feat(journal,noise,doctor): ① 期 S1+S2 —— schema 接线生效 + 噪音分类器** — S1（74/74）：所有原子写入经 lib/atom.js 的 normalizeAtom 校验后落盘（lib/journal.js 统一入口）， (28def1e, 2026-09-09)
- **feat(journal): readAllAtoms + existingIds (recursive ndjson walk)** (4498a29, 2026-06-02)
- **feat(journal): appendAtom (append-only ndjson per day)** (75068b3, 2026-06-01)
- **feat(journal): atomPath shards atoms by ISO date** (f411914, 2026-06-01)
<!-- LORE_JOURNAL:END -->
