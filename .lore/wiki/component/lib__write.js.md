---
title: lib/write.js
summary: 写页模块：让模型按四段契约产出，再严格校验
last_updated: 2026-12-15
code_sha: 8afcd10
atoms: 0
commits: 0
map_fp: 04ede59f8be5f3f2498c8a49b0795bba25c28471270ae35058b145cce41a6c60
glossary_fp: abfa660e0f3110d1e221844226a70289c8d731ccb1be8c3eb6a13edfc86da424
module: lib/write.js
layer: 1
layer_name: 编排层
tour_step: 2
---

# lib/write.js

> 编排层 · 路线第 2 步 · 扇入 10 / 扇出 3

## 01 一句话

写页模块：让模型按四段契约产出，再严格校验

## 02 可以把它想成

**像稿台边的责任编辑：模型送来四段话，稿台只按一张固定的清单验收（summary、analogy、thirtySeconds、pitfalls），多一个字段、少一段、字数超限、坑条目没写「符号 @ 文件」，一律退回重写；返回之前还要对着仓库拍一张指纹照，看它有没有顺手改了别处的代码。**

这个比方在哪里不成立：这个比方默认编辑只管文本，而真实写页还要管边界与身份：模型是在有执行权限的后端里跑的，跑完要核仓库指纹确认没越界写盘；模型被换成谁也要比对 providerId/modelId/variant，否则稿台会误判。

## 03 30 秒看懂

lib/write.js 是编排层的写页中枢：它从 map.json 找出模块、挑出要附的源码，生成带四段契约的 prompt 交给后端模型；模型返回后先比对仓库指纹看有没有越界改动，再解析、fail-closed 校验，只在 schema 或字数超限时重试一次，最后把四段人话写成 .lore/.state/write/<page>.json 中间产物，页面骨架留给 assemble 组装。

## 04 它在全局里的位置

- 层：编排层（依赖深度第 2 层）
- 深度：1 · 扇入 / 扇出：10 / 3
- 路线：第 2 步（编排层 · 扇入 10 · 依赖深度第 2 层）

| 关系 | 模块 | 说明 |
| --- | --- | --- |
| 它用谁 | `lib/config.js` · `lib/cost.js` · `lib/symbols.js` | 本模块 import 的模块（顺着依赖读的下一步） |
| 谁用它 | `lib/assemble.js` · `lib/cli.js` · `lib/coldreader.js` · `lib/glossary.js` · `lib/homeseg.js` · `lib/lint.js` · `lib/pipeline.js` · `lib/runner.js` · `lib/sync.js` · `server.js` | 依赖本模块的模块（入边） |
| 它用到的外部包 | `child_process` · `crypto` · `fs` · `path` | 本模块 import 的外部包（不计入扇入 / 扇出） |

## 05 入口与约定

- 源文件：`lib/write.js`
- 解析：已抽取（js）
- 对外出口：`BoundaryChangeError` · `DEFAULT_MAX_SOURCE_BYTES` · `SEGMENT_SCHEMA` · `SegmentParseError` · `SegmentValidationError` · `assertNoBoundaryChange` · `buildPrompt` · `buildRetryNotice` · `charLength` · `describeSchema` · `findModule` · `glossaryChanged` …共 31 个（已列前 12 个）
- 符号规模：函数 48 · 常量 8 · 类 3 · 共 59 个符号
- 入口分：1（一层深）
- 外部依赖：`child_process` · `crypto` · `fs` · `path`（共 4 个）
- 未解析的引用：无

## 06 坑与边界

- 字数按 Unicode 码点算，代理对算一个字符，别拿字符串 length 顶替 charLength @ lib/write.js
- 校验 fail-closed：顶层多字段、缺必填、坑条目没以「符号 @ 文件」结尾，一律判失败不放过 @ lib/write.js
- prompt 的字段说明和硬限数字全从 SEGMENT_SCHEMA 生成，别在别处再手抄一份 @ lib/write.js
- 越界闸优先于错误上报：后端抛错后也要先比对指纹再抛，别把越界吞成后端失败 @ lib/write.js
- 只有 schema 或字数超限才重试一次，网络、超时和越界一律不重试 @ lib/write.js
- 模型是否被替换只比 providerId、modelId、variant，structuredOutputMode 变了不算替换 @ lib/write.js
- 页面 id 会拼成产物路径，. 或 .. 这类段直接拒掉，防止写到 .lore 之外 @ lib/write.js
- 重试掉的那次失败调用也要补记一行成本账，否则 calls 预算会漏算一次 @ lib/write.js
- 写手身份只存人话标签，下游拿到的是字符串，不会再渲染成 [object Object] @ lib/write.js

## 07 决策史

<!-- LORE_JOURNAL:START -->
暂无 journal 原子（跑 /lore:mine 补全）。
<!-- LORE_JOURNAL:END -->
