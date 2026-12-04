---
title: lib/coldreader.js
summary: 冷读者只复述页面，判红全靠写死的规则
last_updated: 2026-12-04
code_sha: 05ea1c2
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

冷读者只复述页面，判红全靠写死的规则

## 02 可以把它想成

**像把刚写完的页面交给一个完全不认识这仓库的新同事通读一遍：只给他框架切片和四段，不给源码，他复述得出什么、卡在哪、这个比方可能让人误解什么，全部由另一张写死的检查表来判红。**

这个比方在哪里不成立：他没读源码，复述只是抽样；他卡住的地方也不等于页面真写坏了。一旦换成真去读源码的人，「哪里误导」的标准就不再由这张检查表说了算。

## 03 30 秒看懂

冷读者拿到框架切片和页面四段，不读源码。它复述一遍、写下自己哪里卡住、再说这个比方可能怎么误导人；AI 只负责复述，判红由写死的规则做：复述冒出本页术语表之外的词、confusing 非空、或它说的风险跟页面 breaksAt 没有共同 token，任一条命中就判红。默认只记 warn，同一页连挂两次才 blocked，豁免过的页不再累计。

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
- readColdReadPage：页面没有 01/02/03 内容就报错，绝不拿空页去问读者 @ readColdReadPage @ lib/coldreader.js
- readColdReadHome：HOME.md 或 map.json 的路线缺失直接抛错，不静默降级 @ readColdReadHome @ lib/coldreader.js
- isRetryableColdFailure：只重试 schema 与解析类失败，网络和超时一律不重试 @ isRetryableColdFailure @ lib/coldreader.js
- parseColdReadPageText：02 节折行时按空行切段压平，比喻与失效点靠开头措辞区分 @ parseColdReadPageText @ lib/coldreader.js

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
