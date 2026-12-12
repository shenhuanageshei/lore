---
title: lib/note.js
summary: note.js 把决策理由打包成原子，交给 journal 追加落盘
last_updated: 2026-12-12
code_sha: b52fbe1
atoms: 7
commits: 7
map_fp: 86834390667f41e5d0d7d06abbbfa1591910e797f0284a4377b2418ee377ba72
glossary_fp: abfa660e0f3110d1e221844226a70289c8d731ccb1be8c3eb6a13edfc86da424
module: lib/note.js
layer: 1
layer_name: 编排层
tour_step: 0
---

# lib/note.js

> 编排层 · 不在路线里 · 扇入 1 / 扇出 2

## 01 一句话

note.js 把决策理由打包成原子，交给 journal 追加落盘

## 02 可以把它想成

**像档案馆里的一张便签：先按统一格式填好标题、理由和标签，再投进只许往后写的卷宗，旧行不涂改。**

这个比方在哪里不成立：便签只管写和贴，不管卷宗最后被读成什么故事——合并与取舍是 fold 层的事；便签自己也不会拒绝格式错误，那道校验闸在 journal.js。

## 03 30 秒看懂

note.js 是决策进 journal 的单一入口：noteAtom 拼出标准原子（标题、why、component/flow/theme 三个切面、files 与源码锚点），draft 才加 status；appendNote 交给 journal.js 的校验闸落盘并返回规范化结果。enrichAtom 另开一条 append-only 路，给已有 commit 追加 why 理由，骨架标题留空。CLI 层负责把旗标映射成字段，格式错只打印一句人话并退出，绝不安静地写坏数据。

## 04 它在全局里的位置

- 层：编排层（依赖深度第 2 层）
- 深度：1 · 扇入 / 扇出：1 / 2
- 路线：不在路线里

| 关系 | 模块 | 说明 |
| --- | --- | --- |
| 它用谁 | `lib/fold.js` · `lib/journal.js` | 本模块 import 的模块（顺着依赖读的下一步） |
| 谁用它 | `lib/cli.js` | 依赖本模块的模块（入边） |
| 它用到的外部包 | `child_process` · `path` · `url` | 本模块 import 的外部包（不计入扇入 / 扇出） |

## 05 入口与约定

- 源文件：`lib/note.js`
- 解析：已抽取（js）
- 对外出口：`appendNote` · `enrichAtom` · `newNoteId` · `noteAtom`（共 4 个）
- 符号规模：函数 5 · 常量 2 · 类 1 · 共 8 个符号
- 入口分：2（一层深；扇入后 25%）
- 外部依赖：`child_process` · `path` · `url`（共 3 个）
- 未解析的引用：无

## 06 坑与边界

- 旗标后紧跟另一个旗标时，旧的取值写法会把 '--why' 当成标题并静默吞掉 --why，落一条标题是旗标的坏原子 @ lib/note.js
- 机器来源的原子只能是草稿，只有 owner 的直接动作才能产出 confirmed；不给 draft 就一个字都不加，以免既有形状漂移 @ lib/note.js
- why 正文剥掉 trailer 后为空就不写 why 键，空数组 anchors 不落键，否则与既有 refs 形状对不上 @ lib/note.js
- enrich 只往后追加不改旧行，标题留空让合并时的基底优先，免得补写的理由抢掉骨架标题 @ lib/note.js

## 07 决策史

<!-- LORE_JOURNAL:START -->
- **fix(atom,confirm,doctor,journal,note,hook,cli): ① 期遗留清零** — 审计 D5：deriveStatus 遇未知 verdict 回退内联 status（实测 {status:'draft',from:'inline'}）， (2464e8f, 2026-09-10)
- **feat(journal,noise,doctor): ① 期 S1+S2 —— schema 接线生效 + 噪音分类器** — S1（74/74）：所有原子写入经 lib/atom.js 的 normalizeAtom 校验后落盘（lib/journal.js 统一入口）， (28def1e, 2026-09-09)
- **feat(resident,note,doctor,cli): S8 —— agent 代捕获约定 + 捕获召回率闸门（评审 🔴#1/#2）** — lib/resident.js：resident 区块新增捕获约定（做出非显然决策时追加 kind:decision 的 draft 原子， (431eb2d, 2026-09-09)
- **feat(atom,discipline,mine): ⓪ 期 S1-S3 —— 原子 schema / 写入侧纪律 / 踩坑入库** — eng-coder 首轮因平台墙钟（540s）中止，但已完成前三阶段且自检全绿，此处作为检查点入库。 (ef5fe28, 2026-09-09)
- **fix: windowsHide on every execFileSync — git.exe spawned its own console inside hidden detached processes** — The detached node windows were already hidden, but git/taskkill/python (e1b89eb, 2026-06-11)
- **feat(note): enrich mode — append why to an existing commit skeleton (append-only, fold merges)** — /lore:note --enrich <sha> --why ... resolves short shas via rev-parse, (ddd27b9, 2026-06-10)
- **feat(note): noteAtom + CLI (agent decision atom, source=agent)** (51de636, 2026-06-03)
<!-- LORE_JOURNAL:END -->
