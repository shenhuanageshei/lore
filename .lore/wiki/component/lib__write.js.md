---
title: lib/write.js
summary: 写页四段契约的生成、校验与越界闸
last_updated: 2026-12-04
code_sha: b52fbe1
atoms: 0
commits: 0
module: lib/write.js
layer: 1
layer_name: 编排层
tour_step: 0
---

# lib/write.js

> 编排层 · 不在路线里 · 扇入 6 / 扇出 1

## 01 一句话

写页四段契约的生成、校验与越界闸

## 02 可以把它想成

**像一份出厂检验单：先把四段格式写死，再逐项核对，签字前还要翻一遍仓库看有没有人动过手。**

这个比方在哪里不成立：它管的是模型吐出来的文字和越界改仓库这两件事，真正的页面拼装由 assemble 那一步做；检验单不负责排版。

## 03 30 秒看懂

write.js 是写页流程的编排层：SEGMENT_SCHEMA 是唯一真源，prompt 里的字段说明、字数硬限和坑条目格式都从它生成，不另抄一份。后端不支持 schema 时退回按 === 分块的纯文本解析；解析和校验 fail-closed，多字段、缺必填、坑没以「符号 @ 文件」结尾都判失败。调后端前后各做仓库指纹比对，.lore 之外有变化就报越界，且越界先于后端错误上报。schema 或字数超限只重试一次，并把超了几个字写进重试提示。产物落在 .lore/.state/write/<page>.json，模型是否被替换只比 provider、model、variant 三元组。

## 04 它在全局里的位置

- 层：编排层（第 2 层）
- 深度：1 · 扇入 / 扇出：6 / 1
- 路线：不在路线里

| 关系 | 模块 | 说明 |
| --- | --- | --- |
| 它用谁 | `lib/config.js` | 本模块 import 的模块（顺着依赖读的下一步） |
| 谁用它 | `child_process` · `crypto` · `fs` · `lib/assemble.js` · `lib/coldreader.js` · `lib/glossary.js` · `lib/lint.js` · `lib/sync.js` · `path` · `server.js` | 依赖 / 触发本模块的模块（入边） |
| 同一层 | `lib/ask.js` · `lib/assemble.js` · `lib/atom.js` · `lib/backend.js` · `lib/config.js` · `lib/confirm.js` · `lib/cost.js` · `lib/doctor.js` · `lib/evidence.js` · `lib/fold.js` · `lib/glossary.js` · `lib/graph.js` · `lib/human.js` · `lib/init.js` · `lib/journal.js` · `lib/lint.js` · `lib/manifest.js` · `lib/map.js` · `lib/migrate.js` · `lib/mine.js` · `lib/noise.js` · `lib/note.js` · `lib/registry.js` · `lib/repos.js` · `lib/runner.js` · `lib/section.js` · `lib/serve.js` · `lib/source.js` · `lib/sync.js` · `lib/syncstate.js` · `server.js` | 都属于「编排层」 |

## 05 入口与约定

- 源文件：`lib/write.js`
- 解析：已抽取（js）
- 未解析的引用：无

## 06 坑与边界

- 字上限按 Unicode 码点算，代理对算一个字符，别拿字符串 length 顶替 charLength @ lib/write.js
- 校验 fail-closed：顶层多字段、缺必填、坑条目没以「符号 @ 文件」结尾，一律判失败不放过 @ lib/write.js
- prompt 的字段说明和硬限数字全从 SEGMENT_SCHEMA 生成，别在别处再手抄一份 @ lib/write.js
- 越界闸优先于错误上报：后端抛错后也要先比对指纹再抛，别把越界吞成后端失败 @ lib/write.js
- 只有 schema 或字数超限才重试一次，网络、超时和越界一律不重试 @ lib/write.js
- 模型是否被替换只比 providerId、modelId、variant，structuredOutputMode 变了不算替换 @ lib/write.js
- 页面 id 会拼成产物路径，. 或 .. 这类段直接拒掉，防止写到 .lore 之外 @ lib/write.js

## 07 决策史

<!-- LORE_JOURNAL:START -->
暂无 journal 原子（跑 /lore:mine 补全）。
<!-- LORE_JOURNAL:END -->
