---
title: lib/coldreader.js
summary: 冷读者小测：AI 只复述页面，判红交给确定性规则
last_updated: 2026-12-04
code_sha: 85d0c7e
atoms: 0
commits: 0
module: lib/coldreader.js
layer: 0
layer_name: 入口层
tour_step: 0
---

# lib/coldreader.js

> 入口层 · 不在路线里 · 扇入 0 / 扇出 2

## 01 一句话

冷读者小测：AI 只复述页面，判红交给确定性规则

## 02 可以把它想成

**像让一个没进过车间的新人看完操作说明后复述一遍：他说错了什么不算数，只有对照车间术语表和说明里写明的失效点，才能判定他到底听懂了没。**

这个比方在哪里不成立：这个比方只在「复述」这一步成立——真正的判红是纯字符串规则（越界术语、confusing 非空、风险与 breaksAt 无共同 token），不判断语义是否说对；而且它只喂本页四段和框架切片，页面没写进去的东西读者自然读不到，不会被判红。

## 03 30 秒看懂

冷读者小测是页面质量门的一道关：拿框架切片（模块、层、上下游）和本页四段去问一个完全没读过源码的 AI，它只输出 recap 复述、confusing 读不懂的点、analogyRisk 比方可能误导什么。判红不靠 AI 自觉，而由 judgeColdRead 用确定性规则做：复述里冒出本页术语表之外的词、confusing 非空、analogyRisk 声称的风险与页面自己写明的失效点 breaksAt 没有任何共同 token，任一条命中就红。默认只 warn，同一页连续两次失败才 blocked 等人；人工豁免不累计。

## 04 它在全局里的位置

- 层：入口层（第 1 层）
- 深度：0 · 扇入 / 扇出：0 / 2
- 路线：不在路线里

| 关系 | 模块 | 说明 |
| --- | --- | --- |
| 它用谁 | `lib/lint.js` · `lib/write.js` | 本模块 import 的模块（顺着依赖读的下一步） |
| 谁用它 | 无 | 依赖 / 触发本模块的模块（入边） |
| 同一层 | `lib/cli.js` · `lib/docs.js` · `lib/fingerprint.js` · `lib/hook.js` · `lib/lorehook.js` · `lib/mcp.js` · `lib/portal.js` | 都属于「入口层」 |

## 05 入口与约定

- 源文件：`lib/coldreader.js`
- 解析：已抽取（js）
- 未解析的引用：无

## 06 坑与边界

- 判红第三条只靠共同 token 判定矛盾，中文按二元组切、英文按 ≥2 字符词切，措辞一换就漏判 @ lib/coldreader.js
- containsTerm 要求术语前后不是字母数字下划线 $，术语本身含中文或短词时越界检测会误判 @ lib/coldreader.js
- normalizeRisk 只把 none/n/a/null/无/没有/暂无/无风险 归零，其他任何非空写法都当真风险 @ lib/coldreader.js
- stripFences 与 tryJson 是两道松耦合的兜底，围栏没闭合时靠取第一个 { 到最后一个 } 硬切，切坏了才抛 not a JSON object @ lib/coldreader.js
- runColdReader 不传 loreDir 时只判定不落盘，failures 恒为 1、blocked 恒为 false，别拿它当累计状态读 @ lib/coldreader.js
- backend 必须同时支持 coldRead 或 rewriteSegments，缺一个就抛 backend cannot run a cold read @ lib/coldreader.js
- 豁免判定要求 warning 的 status 是 waived 且 reason 非空，缺 reason 会被当成没豁免从而累计失败 @ lib/coldreader.js
- 本页失败时会把 confusing 原样存进 gates.json 当重写指令喂回 sync → write，别在写盘前把它清空 @ lib/coldreader.js

## 07 决策史

<!-- LORE_JOURNAL:START -->
暂无 journal 原子（跑 /lore:mine 补全）。
<!-- LORE_JOURNAL:END -->

## 08 本页用到的词

- `END` —— 页面 HTML 注释里的 END 标记，和 START 成对，圈出自动生成的决策史那段内容的结尾。
- `LORE_JOURNAL` —— 决策史占位令牌 {{LORE_JOURNAL}}，finalize 时展开成真正的决策史正文。
- `START` —— 页面 HTML 注释里的 START 标记，标出自动生成的决策史内容的开头，和 END 成对。
- `backend` —— 写手后端：实际调用模型写页面正文的后端（mcode / dsh），对外提供 rewriteSegments 等接口。
- `breaksAt` —— 页面字段：写明这个比方在哪儿就不成立了，也就是类比的失效点。
- `hook` —— git 提交后自动跑的钩子：把这次提交捕获成 journal 原子。
- `journal` —— 记录层：.lore/journal 下只追加的 ndjson，存原子与确认记录。
- `mine` —— 挖掘命令：从 git 提交、changelog 等来源批量补写 journal 原子。
- `sync` —— lore 的同步流程（sync plan/write/finalize）：扫描仓库并刷新 wiki 页面与 manifest。
- `write` —— 写页产物：AI 生成的摘要/类比/30秒/坑点四段 JSON 中间产物。
