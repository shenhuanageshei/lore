---
title: lib/glossary.js
summary: 术语表写手：批量问模型要人话，写盘前逐条校验
last_updated: 2026-12-16
code_sha: 05ea1c2
atoms: 0
commits: 0
map_fp: 31f7e3b9a7cba68bcb1dc9e40ef171f112094e03637e04793b9169e4e0250fb0
glossary_fp: abfa660e0f3110d1e221844226a70289c8d731ccb1be8c3eb6a13edfc86da424
module: lib/glossary.js
layer: 1
layer_name: 编排层
tour_step: 8
---

# lib/glossary.js

> 编排层 · 路线第 8 步 · 扇入 5 / 扇出 3

## 01 一句话

术语表写手：批量问模型要人话，写盘前逐条校验

## 02 可以把它想成

**像编辑部派活：候选词是选题单，模型是一口气交稿的写手，写盘前的校验台是主编，逐词对清才发排。**

这个比方在哪里不成立：一批全是坏 JSON 时不是换一个写手，而是不交这批稿——宁可这批空着，也不让半张术语表混进排版。

## 03 30 秒看懂

候选从 map、页面正文、config 键、术语闸四个来源收集并确定性排序，闸门点名的词排最前。sourceHash 只由词、出现页面、来源决定，证据没变不重写。默认每批 3 个词问一次模型，硬上限 30。输出要纯 JSON 数组，非法就换严格措辞重试一次；缺一个词整批丢弃，多出来的词也丢。写盘前把 LORE_JOURNAL 占位令牌改写掉并报数。坏 glossary.json 直接抛错，不当空表。

## 04 它在全局里的位置

- 层：编排层（依赖深度第 2 层）
- 深度：1 · 扇入 / 扇出：5 / 3
- 路线：第 8 步（编排层 · 扇入 5 · 依赖深度第 2 层）

| 关系 | 模块 | 说明 |
| --- | --- | --- |
| 它用谁 | `lib/manifest.js` · `lib/terms.js` · `lib/write.js` | 本模块 import 的模块（顺着依赖读的下一步） |
| 谁用它 | `lib/cli.js` · `lib/lint.js` · `lib/pipeline.js` · `lib/runner.js` · `server.js` | 依赖本模块的模块（入边） |
| 它用到的外部包 | `crypto` · `fs` · `path` | 本模块 import 的外部包（不计入扇入 / 扇出） |

## 05 入口与约定

- 源文件：`lib/glossary.js`
- 解析：已抽取（js）
- 对外出口：`DEFAULT_FILL_BATCH_SIZE` · `GATE_SOURCE` · `GLOSSARY_SCHEMA` · `GLOSSARY_VERSION` · `JOURNAL_TOKEN_PLAIN` · `MAX_FILL_BATCH_SIZE` · `SELF_HEAL_SOURCE` · `addTermCandidates` · `collectCandidates` · `extractConfigKeys` · `fillPlain` · `gateTermCandidates` …共 21 个（已列前 12 个）
- 符号规模：函数 24 · 常量 14 · 共 38 个符号
- 入口分：1（一层深）
- 外部依赖：`crypto` · `fs` · `path`（共 3 个）
- 未解析的引用：无

## 06 坑与边界

- 每批词数贪多常被判非法 JSON，默认降到 3、硬上限 30 @ lib/glossary.js
- 人话里混进带双花括号的 LORE_JOURNAL 占位令牌会让决策史闸误判未折叠 @ lib/glossary.js
- glossary.json 坏 JSON 或缺 terms 数组必须抛错，不能当空表静默继续 @ lib/glossary.js
- 模型漏写一个词就整批丢弃并计数，不允许只写半张术语表 @ lib/glossary.js
- sourceHash 只由词、出现页面、来源决定，别把时钟或调用次数算进去 @ lib/glossary.js
- 顶层输出必须是数组且元素只有 term 和 plain，多包一层就判非法 @ lib/glossary.js
- term 必须原样返回不得新增，多出来的词按不在候选里丢弃并计数 @ lib/glossary.js
- 旧记录里已写脏的人话会在写盘时被安全改写，改写几处必须报出来 @ lib/glossary.js

## 07 决策史

<!-- LORE_JOURNAL:START -->
暂无 journal 原子（跑 /lore:mine 补全）。
<!-- LORE_JOURNAL:END -->
