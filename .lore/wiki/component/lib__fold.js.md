---
title: lib/fold.js
summary: 把决策史原子按 git 可达性去孤儿、按 id 合并成一条
last_updated: 2026-12-16
code_sha: b52fbe1
atoms: 4
commits: 4
map_fp: eb446e489d80ad96701deb8e48e82868b29b1fededd2ce188436c8480e6208bb
glossary_fp: e2bb2ecbf414056f7201cfe1b41566f945aa3e259bd7919a009e3dddb03fc5d3
module: lib/fold.js
layer: 1
layer_name: 编排层
tour_step: 0
---

# lib/fold.js

> 编排层 · 不在路线里 · 扇入 8 / 扇出 0

## 01 一句话

把决策史原子按 git 可达性去孤儿、按 id 合并成一条

## 02 可以把它想成

**像给一抽屉草稿单据做对账：先把作废的单据划掉，再把同一笔账的几张单据并成一张总单**

这个比方在哪里不成立：一旦某张单据已经被别处改写过，对账员就认不准它是不是原来那笔账，只能整条留下交给人看

## 03 30 秒看懂

foldAtoms 拿到一批决策史原子：传了 reachableShas，就用 git 可达 sha 集合丢掉不可达的 commit 原子（amend、rebase 留下的孤儿）；不传就完全不筛。然后按 id 分组，同 id 的多条合成一条——基底取 ts 最早那条，标题和正文取首个非空值，why 把基底理由和后续 enriched 原子的理由拼起来，files 与 related 做并集，坑引用取最后一条非空，输出顺序按 id 首次出现。旁边的 stripTrailers 剥掉 trailer 和生成器签名行，whyField 保证剥完没正文就不写 why。

## 04 它在全局里的位置

- 层：编排层（依赖深度第 2 层）
- 深度：2 · 扇入 / 扇出：8 / 0
- 路线：不在路线里

| 关系 | 模块 | 说明 |
| --- | --- | --- |
| 它用谁 | 无 | 本模块 import 的模块（顺着依赖读的下一步） |
| 谁用它 | `lib/confirm.js` · `lib/doctor.js` · `lib/lint.js` · `lib/mine.js` · `lib/noise.js` · `lib/note.js` · `lib/pipeline.js` · `lib/sync.js` | 依赖本模块的模块（入边） |

## 05 入口与约定

- 源文件：`lib/fold.js`
- 解析：已抽取（js）
- 对外出口：`foldAtoms` · `stripTrailers` · `whyField`（共 3 个）
- 符号规模：函数 5 · 常量 1 · 共 6 个符号
- 入口分：1（一层深）
- 外部依赖：无
- 未解析的引用：无

## 06 坑与边界

- reachableShas 不传就完全不做孤儿过滤，amend、rebase 留下的孤儿 commit 会混进决策史 @ foldAtoms @ lib/fold.js
- 合并基底固定取 ts 最早那条，后续 enrich 不会把这条决策史往前挪位置 @ mergeGroup @ lib/fold.js
- why 只追加 enriched 原子的理由，没标 enriched 的后来者会被丢掉 @ mergeGroup @ lib/fold.js
- 同 id 多条原子的坑引用被最后一条覆盖，先写的那条坑等于没写 @ mergeGroup @ lib/fold.js
- stripTrailers 只认 -by: 家族与 Generated with 签名行，Note:、Fixes: 这类行原样留着 @ stripTrailers @ lib/fold.js
- 剥完 trailer 正文为空就返回空对象，避免写出空串 why 假装有正文 @ whyField @ lib/fold.js

## 07 决策史

<!-- LORE_JOURNAL:START -->
- **feat(atom,discipline,mine): ⓪ 期 S1-S3 —— 原子 schema / 写入侧纪律 / 踩坑入库** — eng-coder 首轮因平台墙钟（540s）中止，但已完成前三阶段且自检全绿，此处作为检查点入库。 (ef5fe28, 2026-09-09)
- **fix(journal): strip git trailers from decision-history why (Co-Authored-By noise)** — stripTrailers lives in fold.js (data-cleaning layer): mine sanitizes new (ef50bd9, 2026-06-10)
- **feat(fold): drop unreachable (amend/rebase orphan) commit atoms** (632d5b8, 2026-06-06)
- **feat(fold): foldAtoms merge-by-id (why append, refs union, ts earliest)** (9f73a55, 2026-06-06)
<!-- LORE_JOURNAL:END -->

## 08 本页用到的词

- `Authored` —— git 提交里的共同作者署名行（如 Co-Authored-By），只是签名不是原因，lore 会剥掉。
