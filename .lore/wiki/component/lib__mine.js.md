---
title: lib/mine.js
summary: 挖 git 提交与指令文件里的踩坑，写成 journal 原子
last_updated: 2026-12-12
code_sha: b52fbe1
atoms: 17
commits: 17
map_fp: 6928e005e3c5e7f3d700303da9a869d04fef95691d664fb6b3b978ef87186e9c
glossary_fp: 30852afd34b762fd1333b873dad07865742c4f9efa2a5e65399d1959c727d949
module: lib/mine.js
layer: 1
layer_name: 编排层
tour_step: 0
---

# lib/mine.js

> 编排层 · 不在路线里 · 扇入 1 / 扇出 3

## 01 一句话

挖 git 提交与指令文件里的踩坑，写成 journal 原子

## 02 可以把它想成

**像个淘金工：在 git 矿脉和两份手写笔记里刨出带标签的矿块，装进 journal 的罐子，罐子里的旧货（已有 id）先记在册，免得重复下矿**

这个比方在哪里不成立：一旦笔记里少了「预防」段、或提交改的文件不在 codeRoots 之下，刨出来就只是碎矿不成原子；而且矿块本身不过 journal 的校验闸门，闸门一拒就得当场停工而不是把碎矿偷偷扫进角落

## 03 30 秒看懂

mine.js 是编排层的挖掘器：mine() 先读 journal 已有 id 当去重底表，再按配置里的 mine 清单跑两类矿——commits 用 git log 取提交和改动文件，按 codeRoots 归组件、打主题和流程标签；claude_md_pitfalls 读 CLAUDE.md/AGENTS.md 的「问题/修复/预防」三段。两条矿都造原子，交给 journal.appendAtom 的校验闸门，不合法就抛 AtomRejected，CLI 打可读错误并退 1。

## 04 它在全局里的位置

- 层：编排层（依赖深度第 2 层）
- 深度：1 · 扇入 / 扇出：1 / 3
- 路线：不在路线里

| 关系 | 模块 | 说明 |
| --- | --- | --- |
| 它用谁 | `lib/config.js` · `lib/fold.js` · `lib/journal.js` | 本模块 import 的模块（顺着依赖读的下一步） |
| 谁用它 | `lib/hook.js` | 依赖本模块的模块（入边） |
| 它用到的外部包 | `child_process` · `crypto` · `fs` · `path` · `url` | 本模块 import 的外部包（不计入扇入 / 扇出） |

## 05 入口与约定

- 源文件：`lib/mine.js`
- 解析：已抽取（js）
- 对外出口：`GIT_FORMAT` · `MINE_SOURCES` · `PITFALL_FILES` · `PITFALL_SOURCE` · `commitAtom` · `mineCommits` · `parseGitLog` · `parsePitfallEntries` · `pathComponent` · `pitfallKey`（共 10 个）
- 符号规模：函数 6 · 常量 6 · 共 12 个符号
- 入口分：2（一层深；扇入后 25%）
- 外部依赖：`child_process` · `crypto` · `fs` · `path` · `url`（共 5 个）
- 未解析的引用：无

## 06 坑与边界

- 同一份踩坑清单在 CLAUDE.md 和 AGENTS.md 里手工存了两份，逐字内容会漂移（同一坑的预防段 backend 名不同），不按规范化「问题」+遮蔽内联代码做身份键就会当成两条原子 @ pitfallKey @ lib/mine.js
- 三段不全的条目（缺问题/修复/预防之一）直接整条丢弃，笔记里漏写一段就等于这条坑没被记下 @ parsePitfallEntries @ lib/mine.js
- 机器挖出来的踩坑状态是 draft，只有 owner 的直接动作才能变 confirmed，别把挖掘结果当定论 @ pitfallAtom @ lib/mine.js
- 写入必须过校验闸门，非法原子抛 AtomRejected 且不能吞掉：自己造出非法原子是 bug，静默跳过就是「安静地不工作」 @ appendAtom @ lib/mine.js
- 提交 body 里的 trailer（Co-Authored-By、Generated with 等）是签名不是 rationale，剥掉后没正文就不要写 why 键 @ whyField @ lib/mine.js
- config 没声明 journal.mine 时只跑 commits，claude_md_pitfalls 必须显式写进 mine 清单才会被挖 @ parseConfigMine @ lib/mine.js
- codeRoots 有嵌套时必须取最长匹配的那个根，否则文件会被归到外层组件、facets 全错 @ pathComponent @ lib/mine.js
- git log 用控制字符分隔记录和字段，切分要先按记录符切再丢前导段，字段顺序固定为 sha、时间、标题、正文、文件列表 @ GIT_FORMAT @ lib/mine.js

## 07 决策史

<!-- LORE_JOURNAL:START -->
- **feat(journal,noise,doctor): ① 期 S1+S2 —— schema 接线生效 + 噪音分类器** — S1（74/74）：所有原子写入经 lib/atom.js 的 normalizeAtom 校验后落盘（lib/journal.js 统一入口）， (28def1e, 2026-09-09)
- **feat(atom,discipline,mine): ⓪ 期 S1-S3 —— 原子 schema / 写入侧纪律 / 踩坑入库** — eng-coder 首轮因平台墙钟（540s）中止，但已完成前三阶段且自检全绿，此处作为检查点入库。 (ef5fe28, 2026-09-09)
- **fix: windowsHide on every execFileSync — git.exe spawned its own console inside hidden detached processes** — The detached node windows were already hidden, but git/taskkill/python (e1b89eb, 2026-06-11)
- **fix(journal): strip git trailers from decision-history why (Co-Authored-By noise)** — stripTrailers lives in fold.js (data-cleaning layer): mine sanitizes new (ef50bd9, 2026-06-10)
- **feat(mine): thread config flows through mineCommits/mine/CLI** (e43c1ac, 2026-06-03)
- **feat(mine): commitAtom flows param → facets.flow** (f1c875a, 2026-06-03)
- **feat(mine): tagFlows (component-membership in flow spans)** (10655b5, 2026-06-03)
- **feat(mine): thread config themes through mineCommits/mine/CLI** (cbebc0f, 2026-06-03)
- **feat(mine): commitAtom themes param → facets.theme** (9e14cc4, 2026-06-03)
- **feat(mine): tagThemes (case-insensitive keyword substring)** (3caff5a, 2026-06-03)
- **refactor(mine): export GIT_FORMAT + commitAtom source param (for hook reuse)** (1f9a6b2, 2026-06-02)
- **feat(mine): CLI entry + init→mine integration (component facets, idempotent)** (2c80419, 2026-06-02)
- **feat(mine): mine orchestration with id-based dedup (idempotent)** (e21d14d, 2026-06-02)
- **feat(mine): mineCommits runs git log → commit atoms** (055bc17, 2026-06-02)
- **feat(mine): commitAtom builds full journal atom + component facets** (1167930, 2026-06-02)
- **feat(mine): parseGitLog (RS/US-delimited git log → raw commits)** (868581b, 2026-06-02)
- **feat(mine): pathComponent maps file path to component (longest code_root)** (4bab629, 2026-06-02)
<!-- LORE_JOURNAL:END -->

## 08 本页用到的词

- `AGENTS` —— 仓库根部的 AGENTS.md，供编码 agent 常驻读取的项目说明文件
- `AtomRejected` —— journal 写入前校验失败抛出的错：原子不合规则一个字节都不落盘。
- `Authored` —— git 提交里的共同作者署名行（如 Co-Authored-By），只是签名不是原因，lore 会剥掉。
