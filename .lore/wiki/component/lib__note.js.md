---
title: lib/note.js
summary: note.js 把决策理由打包成原子，交给 journal 追加落盘
last_updated: 2026-12-04
code_sha: b52fbe1
atoms: 7
commits: 7
module: lib/note.js
layer: 1
layer_name: 编排层
tour_step: 10
---

# lib/note.js

> 编排层 · 路线第 10 步 · 扇入 1 / 扇出 2

## 01 一句话

note.js 把决策理由打包成原子，交给 journal 追加落盘

## 02 可以把它想成

**像档案馆里的一张便签：先按统一格式填好标题、理由和标签，再投进只许往后写的卷宗，旧行不涂改。**

这个比方在哪里不成立：便签只管写和贴，不管卷宗最后被读成什么故事——合并与取舍是 fold 层的事；便签自己也不会拒绝格式错误，那道校验闸在 journal.js。

## 03 30 秒看懂

note.js 是决策进 journal 的单一入口：noteAtom 拼出标准原子（标题、why、component/flow/theme 三个切面、files 与源码锚点），draft 才加 status；appendNote 交给 journal.js 的校验闸落盘并返回规范化结果。enrichAtom 另开一条 append-only 路，给已有 commit 追加 why 理由，骨架标题留空。CLI 层负责把旗标映射成字段，格式错只打印一句人话并退出，绝不安静地写坏数据。

## 04 它在全局里的位置

- 层：编排层（第 2 层）
- 深度：1 · 扇入 / 扇出：1 / 2
- 路线：第 10 步（编排层 · 扇入 1 · 第 2 层）

| 关系 | 模块 | 说明 |
| --- | --- | --- |
| 它用谁 | `lib/fold.js` · `lib/journal.js` | 本模块 import 的模块（顺着依赖读的下一步） |
| 谁用它 | `child_process` · `lib/cli.js` · `path` · `url` | 依赖 / 触发本模块的模块（入边） |
| 同一层 | `lib/ask.js` · `lib/assemble.js` · `lib/atom.js` · `lib/backend.js` · `lib/config.js` · `lib/confirm.js` · `lib/cost.js` · `lib/doctor.js` · `lib/evidence.js` · `lib/fold.js` · `lib/glossary.js` · `lib/graph.js` · `lib/human.js` · `lib/init.js` · `lib/journal.js` · `lib/lint.js` · `lib/manifest.js` · `lib/map.js` · `lib/migrate.js` · `lib/mine.js` · `lib/noise.js` · `lib/registry.js` · `lib/repos.js` · `lib/runner.js` · `lib/section.js` · `lib/serve.js` · `lib/source.js` · `lib/sync.js` · `lib/syncstate.js` · `lib/write.js` · `server.js` | 都属于「编排层」 |

## 05 入口与约定

- 源文件：`lib/note.js`
- 解析：已抽取（js）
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
