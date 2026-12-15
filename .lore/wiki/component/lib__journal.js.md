---
title: lib/journal.js
summary: journal 是记录层唯一落盘口：原子过闸才写，确认记录同源分片另存。
last_updated: 2026-12-15
code_sha: 05ea1c2
atoms: 6
commits: 6
map_fp: 5e4417990d7c142995b3cb3de5cd39b2cf842c1e8b3c1a27f7a6a3c71d00237e
glossary_fp: ba54959ba516b034a7370ddba27f8b8d7cd28bc8cbbbe38c30234be243136fdb
module: lib/journal.js
layer: 1
layer_name: 编排层
tour_step: 3
---

# lib/journal.js

> 编排层 · 路线第 3 步 · 扇入 9 / 扇出 1

## 01 一句话

journal 是记录层唯一落盘口：原子过闸才写，确认记录同源分片另存。

## 02 可以把它想成

**像档案室的入库台：正经档案要先进目录（不合规就退回、一个字不留），附页类登记另走登记簿；登记页混进档案堆，读者会当档案借走。**

这个比方在哪里不成立：现实柜子里有人手写塞单、旧档案本来就有缺页——入库台不会出坏行，柜子里却可能有，所以取件时必须能跳过坏行。

## 03 30 秒看懂

journal.js 是唯一落盘口。写侧两条通道：appendAtom 经闸门，不合法抛 AtomRejected、零字节落盘；appendJournalRecord 只收 kind 在 NON_ATOM_KINDS（现仅 'confirmation'）的非原子条目。两者都要求 ts 补零 ISO，因为路径是位置切片 journalDir/YYYY/MM/YYYY-MM-DD.ndjson：年、月是目录，日期是文件名。坏行仍可能来自历史数据、手写和崩在半行的写入，readAllRecords 因此跳过坏行。规范读法是 readAllAtoms，未知 kind 仍算原子；fold 只吃它。

## 04 它在全局里的位置

- 层：编排层（依赖深度第 2 层）
- 深度：1 · 扇入 / 扇出：9 / 1
- 路线：第 3 步（编排层 · 扇入 9 · 依赖深度第 2 层）

| 关系 | 模块 | 说明 |
| --- | --- | --- |
| 它用谁 | `lib/atom.js` | 本模块 import 的模块（顺着依赖读的下一步） |
| 谁用它 | `lib/cli.js` · `lib/confirm.js` · `lib/doctor.js` · `lib/evidence.js` · `lib/hook.js` · `lib/mine.js` · `lib/note.js` · `lib/pipeline.js` · `lib/sync.js` | 依赖本模块的模块（入边） |
| 它用到的外部包 | `fs` · `path` | 本模块 import 的外部包（不计入扇入 / 扇出） |

## 05 入口与约定

- 源文件：`lib/journal.js`
- 解析：已抽取（js）
- 对外出口：`AtomRejected` · `CONFIRMATION_KIND` · `NON_ATOM_KINDS` · `RecordRejected` · `appendAtom` · `appendJournalRecord` · `atomPath` · `existingIds` · `isAtomRecord` · `readAllAtoms` · `readAllRecords`（共 11 个）
- 符号规模：函数 8 · 常量 4 · 类 2 · 共 14 个符号
- 入口分：1（一层深）
- 外部依赖：`fs` · `path`（共 2 个）
- 未解析的引用：无

## 06 坑与边界

- 写侧闸门只挡新数据：历史遗留、外部手写、进程崩在半行的 append 都会留下坏行，readAllRecords 只能解析失败就跳过、无法还原内容 @ lib/journal.js
- 「年/月/日期.ndjson」是两层目录加一个文件名：年目录 YYYY、月目录 MM、文件名 YYYY-MM-DD.ndjson，别当成单层路径片段 @ lib/journal.js
- 非补零 ISO 时间戳会切出怪分片路径 @ lib/journal.js
- 校验不过时 appendAtom 抛 AtomRejected，绝不落半行 @ lib/journal.js
- 确认记录 kind 不在白名单会被 RecordRejected 拒收；NON_ATOM_KINDS 目前只有 'confirmation'，其余 kind 一律按原子看待 @ lib/journal.js
- 原子与非原子条目混在一起会被 fold 当成原子消费；喂 fold 的必须是 readAllAtoms 的结果，readAllRecords 只是全量视图 @ lib/journal.js
- 名义上是编排层、实际是底层存储库：八个模块扇入却只依赖 lib/atom.js，落盘规则别往上层搬 @ lib/journal.js

## 07 决策史

<!-- LORE_JOURNAL:START -->
- **fix(atom,confirm,doctor,journal,note,hook,cli): ① 期遗留清零** — 审计 D5：deriveStatus 遇未知 verdict 回退内联 status（实测 {status:'draft',from:'inline'}）， (2464e8f, 2026-09-10)
- **feat(confirm,evidence,cli,doctor): ① 期 S3+S4 —— 确认闭环 + 证据账本** — S3（42/42）：lib/confirm.js（确认记录 kind:confirmation、有效状态派生、findAtom/confirmAtom/ (c8aadfd, 2026-09-09)
- **feat(journal,noise,doctor): ① 期 S1+S2 —— schema 接线生效 + 噪音分类器** — S1（74/74）：所有原子写入经 lib/atom.js 的 normalizeAtom 校验后落盘（lib/journal.js 统一入口）， (28def1e, 2026-09-09)
- **feat(journal): readAllAtoms + existingIds (recursive ndjson walk)** (4498a29, 2026-06-02)
- **feat(journal): appendAtom (append-only ndjson per day)** (75068b3, 2026-06-01)
- **feat(journal): atomPath shards atoms by ISO date** (f411914, 2026-06-01)
<!-- LORE_JOURNAL:END -->

## 08 本页用到的词

- `AtomRejected` —— journal 写入前校验失败抛出的错：原子不合规则一个字节都不落盘。
- `ISO` —— 国际标准日期时间格式，指补零的 YYYY-MM-DDTHH:MM:SS 时间戳串
