---
title: lib/coldreader.js
summary: 让模型只读页面四段复述，红线由确定性规则判
last_updated: 2026-12-04
code_sha: cea08fe
atoms: 0
commits: 0
module: lib/coldreader.js
layer: 1
layer_name: 编排层
tour_step: 13
---

# lib/coldreader.js

> 编排层 · 路线第 13 步 · 扇入 1 / 扇出 4

## 01 一句话

让模型只读页面四段复述，红线由确定性规则判

## 02 可以把它想成

**像给写好的页面做一次盲读考试：只递上框架切片和四段正文，掐掉源码，看复述会不会跑偏**

这个比方在哪里不成立：考试只查自洽、不查对错；风险和失效点用词不一致会误判，读者自己不确定也算读不懂

## 03 30 秒看懂

AI（写页面正文的大模型）拿到框架切片和本页四段，不给源码，输出复述、哪里读不懂、比方可能误导什么。判红不由它说了算：复述冒出本页术语表之外的词、有读不懂的地方、或声称的风险和页面写明的失效点没共同词，都算红。首版只警告，同一页连挂两次才叫停等人；人工豁免过的页不累计。读不懂的点还会带回 sync 的重写指令。

## 04 它在全局里的位置

- 层：编排层（依赖深度第 2 层）
- 深度：1 · 扇入 / 扇出：1 / 4
- 路线：第 13 步（编排层 · 扇入 1 · 依赖深度第 2 层）

| 关系 | 模块 | 说明 |
| --- | --- | --- |
| 它用谁 | `lib/assemble.js` · `lib/lint.js` · `lib/manifest.js` · `lib/write.js` | 本模块 import 的模块（顺着依赖读的下一步） |
| 谁用它 | `lib/cli.js` | 依赖本模块的模块（入边） |
| 它用到的外部包 | `fs` · `path` | 本模块 import 的外部包（不计入扇入 / 扇出） |

## 05 入口与约定

- 源文件：`lib/coldreader.js`
- 解析：已抽取（js）
- 未解析的引用：无

## 06 坑与边界

- askColdReader：后端没有 coldRead() 或 rewriteSegments() 就直接抛错，冷读根本跑不起来 @ askColdReader @ lib/coldreader.js
- judgeColdRead：判红靠 token 交集，读者说的风险和失效点换个词表达就被判矛盾，会误伤页面 @ judgeColdRead @ lib/coldreader.js
- BLOCKED_AFTER_FAILURES：同一页连挂两次才 blocked，首版只写 warn；人工豁免过的页不再累计 @ BLOCKED_AFTER_FAILURES @ lib/coldreader.js
- parseColdRead：模型输出不是 JSON 对象就抛错，围栏和多余字也得能剥掉 @ parseColdRead @ lib/coldreader.js
- runColdReader：不传 loreDir 就只判定不落盘，gates.json 里不会留下这次记录 @ runColdReader @ lib/coldreader.js
- termsForPage：本页术语表没登记的词就不算 outside，术语表漏词会直接漏判 @ termsForPage @ lib/write.js

## 07 决策史

<!-- LORE_JOURNAL:START -->
暂无 journal 原子（跑 /lore:mine 补全）。
<!-- LORE_JOURNAL:END -->

## 08 本页用到的词

- `AI` —— 大模型：lore 用它生成术语、地图和页面正文
- `END` —— 页面 HTML 注释里的 END 标记，和 START 成对，圈出自动生成的决策史那段内容的结尾。
- `LORE_JOURNAL` —— 决策史占位令牌 LORE_JOURNAL 令牌，finalize 时展开成真正的决策史正文。
- `START` —— 页面 HTML 注释里的 START 标记，标出自动生成的决策史内容的开头，和 END 成对。
- `backend` —— 写手后端：实际调用模型写页面正文的后端（mcode / dsh），对外提供 rewriteSegments 等接口。
- `breaksAt` —— 页面字段：写明这个比方在哪儿就不成立了，也就是类比的失效点。
- `hook` —— git 提交后自动跑的钩子：把这次提交捕获成 journal 原子。
- `journal` —— 记录层：.lore/journal 下只追加的 ndjson，存原子与确认记录。
- `mine` —— 挖掘命令：从 git 提交、changelog 等来源批量补写 journal 原子。
- `sync` —— lore 的同步流程（sync plan/write/finalize）：扫描仓库并刷新 wiki 页面与 manifest。
- `write` —— 写页产物：AI 生成的摘要/类比/30秒/坑点四段 JSON 中间产物。
