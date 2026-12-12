---
title: lib/coldreader.js
summary: 让冷读者复述页面，判红只按确定性规则，不靠人眼。
last_updated: 2026-12-12
code_sha: 8afcd10
atoms: 0
commits: 0
map_fp: fc6a51fff5a8f6a2424ea5b218d67b15daf5474db7178744b88f9176566b71bc
glossary_fp: d518ccc65c19feafec9b5e8ee9f1fb006cd095e4b3b23fde3e413b95bc33607b
module: lib/coldreader.js
layer: 1
layer_name: 编排层
tour_step: 13
---

# lib/coldreader.js

> 编排层 · 路线第 13 步 · 扇入 2 / 扇出 5

## 01 一句话

让冷读者复述页面，判红只按确定性规则，不靠人眼。

## 02 可以把它想成

**像给页面请了个不懂代码的试读者：只念它写的，不准翻源码。**

这个比方在哪里不成立：试读者只管文字讲不讲得通，不管实现对不对；术语漏登、事实写错它照样盖章通过。

## 03 30 秒看懂

lib/coldreader.js 是编排层的冷读者小测。它把框架切片和页面四段发给写手后端，让模型只做复述，判红交给确定性规则：复述冒出本页术语表之外的词、读者列出三条以上困惑、或类比风险与页面写的失效点没有共同 token。读页面正文、读首页切片、解析后端输出、写 gates.json 都归它，cli 和 sync 是它的上游。

## 04 它在全局里的位置

- 层：编排层（依赖深度第 2 层）
- 深度：1 · 扇入 / 扇出：2 / 5
- 路线：第 13 步（编排层 · 扇入 2 · 依赖深度第 2 层）

| 关系 | 模块 | 说明 |
| --- | --- | --- |
| 它用谁 | `lib/assemble.js` · `lib/config.js` · `lib/lint.js` · `lib/manifest.js` · `lib/write.js` | 本模块 import 的模块（顺着依赖读的下一步） |
| 谁用它 | `lib/cli.js` · `lib/sync.js` | 依赖本模块的模块（入边） |
| 它用到的外部包 | `fs` · `path` | 本模块 import 的外部包（不计入扇入 / 扇出） |

## 05 入口与约定

- 源文件：`lib/coldreader.js`
- 解析：已抽取（js）
- 对外出口：`BLOCKED_AFTER_FAILURES` · `COLD_READER_GATE` · `COLD_READER_HOME_ID` · `COLD_READER_SCHEMA` · `CONFUSING_FAIL_THRESHOLD` · `buildHomePrompt` · `judgeColdRead` · `parseColdReadPageText` · `readColdReadHome` · `readColdReadPage` · `readColdReaderEnforce` · `resolveColdReadPageFile` …共 13 个（已列前 12 个）
- 符号规模：函数 23 · 常量 9 · 共 32 个符号
- 入口分：1（一层深）
- 外部依赖：`fs` · `path`（共 2 个）
- 未解析的引用：无

## 06 坑与边界

- 后端既没有 coldRead() 也没有 rewriteSegments()，冷读直接抛错，一个字读不出来 @ askColdReader @ lib/coldreader.js
- 类比风险靠 token 交集判矛盾，读者换个词说同一处风险就被误伤 @ judgeColdRead @ lib/coldreader.js
- enforce 默认 false，判红只记 warn，连挂两次也不会 blocked @ BLOCKED_AFTER_FAILURES @ lib/coldreader.js
- 不传 loreDir 就只判定不落盘，gates.json 里查不到这次记录 @ runColdReader @ lib/coldreader.js
- 模型输出不是 JSON 对象就抛错，围栏和多余字得先剥掉 @ parseColdRead @ lib/coldreader.js
- 术语表漏登记的词不算 outside，术语漏词等于直接漏判 @ termsForPage @ lib/write.js
- 页面缺 01/02/03 就报错，绝不拿空页去问读者 @ readColdReadPage @ lib/coldreader.js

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
