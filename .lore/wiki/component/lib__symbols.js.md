---
title: lib/symbols.js
summary: 把地图里的符号名反索引成定义、导入、调用三张表
last_updated: 2026-12-12
code_sha: 8afcd10
atoms: 0
commits: 0
map_fp: cc135281c04d0dddef1ef2f2195553873d0a07527fceba3cefc44c51a180f1e8
glossary_fp: abfa660e0f3110d1e221844226a70289c8d731ccb1be8c3eb6a13edfc86da424
module: lib/symbols.js
layer: 1
layer_name: 编排层
tour_step: 0
---

# lib/symbols.js

> 编排层 · 不在路线里 · 扇入 2 / 扇出 0

## 01 一句话

把地图里的符号名反索引成定义、导入、调用三张表

## 02 可以把它想成

**像给仓库做了一本按名字编排的倒排字典：查一个符号名，就能翻出它在哪些文件被定义、被谁导入、在哪儿被调用。**

这个比方在哪里不成立：字典只认精确拼写——名字拼错或一个本地名同时指向多个符号时，它会明说'没有这一条'或'有歧义'，而不是塞一个像的给你。

## 03 30 秒看懂

lib/symbols.js 把 lib/map.js 产出的地图反向索引成一张以符号名为键的表：每个名字挂上它定义在哪些文件、被谁导入、在哪些文件被调用。全部纯函数、零 IO，读图和打印都归 lib/cli.js。它只认精确匹配——导出名，或索引内别名表唯一确定的本地名；同名多义就两边都列出来不挑边，模糊候选另行标注只是相似。引用只记文件不记行号；旧版 map 会显式报错而不是假装符号不存在，非 JS/TS 文件的调用点标为未知。

## 04 它在全局里的位置

- 层：编排层（依赖深度第 2 层）
- 深度：1 · 扇入 / 扇出：2 / 0
- 路线：不在路线里

| 关系 | 模块 | 说明 |
| --- | --- | --- |
| 它用谁 | 无 | 本模块 import 的模块（顺着依赖读的下一步） |
| 谁用它 | `lib/cli.js` · `lib/write.js` | 依赖本模块的模块（入边） |

## 05 入口与约定

- 源文件：`lib/symbols.js`
- 解析：已抽取（js）
- 对外出口：`SYMBOL_MAP_MIN_VERSION` · `assertSymbolMap` · `buildSymbolIndex` · `findDefinitions` · `findRefs` · `nearestNames` · `resolveAlias`（共 7 个）
- 符号规模：函数 16 · 常量 5 · 共 21 个符号
- 入口分：1（一层深）
- 外部依赖：无
- 未解析的引用：无

## 06 坑与边界

- 旧 map（version < 2）会让查询静默返回'没有这个符号'，必须由 assertSymbolMap 拦下并提示重新生成 @ assertSymbolMap @ lib/symbols.js
- 默认导入不猜目标：目标模组没记录 defaultExport 时一律不归属，宁可不挂也不挂错 @ defaultExportName @ lib/symbols.js
- 同一个本地名指向多个规范名时进 aliasConflicts，两边都列出，绝不挑边 @ resolveAlias @ lib/symbols.js
- 调用点归属必须与 map.js 的抽取层和投影层同口径，三处要同步改，否则地图与索引各说各话 @ buildSymbolIndex @ lib/symbols.js
- 非 JS/TS 文件只统计导入关系、调用点记为未知，页面需显式标注降级 @ buildSymbolIndex @ lib/symbols.js
- 近似候选只在相似度≥0.6 时给出且注明只是相似、不算命中，别当答案用 @ nearestNames @ lib/symbols.js

## 07 决策史

<!-- LORE_JOURNAL:START -->
暂无 journal 原子（跑 /lore:mine 补全）。
<!-- LORE_JOURNAL:END -->
