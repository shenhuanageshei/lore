---
title: lib/atom.js
summary: 原子的字段契约与校验规范，只定义不写盘
last_updated: 2026-12-04
code_sha: e223a1e
atoms: 3
commits: 3
module: lib/atom.js
layer: 1
layer_name: 编排层
tour_step: 0
---

# lib/atom.js

> 编排层 · 不在路线里 · 扇入 1 / 扇出 0

## 01 一句话

原子的字段契约与校验规范，只定义不写盘

## 02 可以把它想成

**像给一本账先钉死科目表：种类、状态、必填栏都定好，机器只填草稿，人签字才算确认。**

这个比方在哪里不成立：断在「谁写、写到哪去」上：它不接任何写盘路径，也不是入口，只是 lib/journal.js 背后的规则来源。

## 03 30 秒看懂

lib/atom.js 只给原子定字段契约：七种 kind、四种 status；六类理解层原子必须有标题，pitfall 必须有 problem/fix/prevention。validateAtom 只列错不抛，normalizeAtom 通过后补 facets/refs 空壳并保序去重，仅机器来源（agent/miner/hook）补 status=draft，人写的保持无 status。ts 必须补零 ISO-8601，否则 lib/journal.js 切片拼路径会错位。

## 04 它在全局里的位置

- 层：编排层（第 2 层）
- 深度：2 · 扇入 / 扇出：1 / 0
- 路线：不在路线里

| 关系 | 模块 | 说明 |
| --- | --- | --- |
| 它用谁 | 无 | 本模块 import 的模块（顺着依赖读的下一步） |
| 谁用它 | `lib/journal.js` | 依赖 / 触发本模块的模块（入边） |
| 同一层 | `lib/ask.js` · `lib/assemble.js` · `lib/backend.js` · `lib/config.js` · `lib/confirm.js` · `lib/cost.js` · `lib/doctor.js` · `lib/evidence.js` · `lib/fold.js` · `lib/glossary.js` · `lib/graph.js` · `lib/human.js` · `lib/init.js` · `lib/journal.js` · `lib/lint.js` · `lib/manifest.js` · `lib/map.js` · `lib/migrate.js` · `lib/mine.js` · `lib/noise.js` · `lib/note.js` · `lib/registry.js` · `lib/repos.js` · `lib/runner.js` · `lib/section.js` · `lib/serve.js` · `lib/source.js` · `lib/sync.js` · `lib/syncstate.js` · `lib/write.js` · `server.js` | 都属于「编排层」 |

## 05 入口与约定

- 源文件：`lib/atom.js`
- 解析：已抽取（js）
- 未解析的引用：无

## 06 坑与边界

- ts 能被 Date.parse 解析就放行，会写出错位的分片路径，必须补零 ISO-8601 — isPaddedIsoTs @ lib/atom.js
- 无差别给所有原子补 status=draft，会把 owner 手写的 decision 伪造成机器草稿 — normalizeAtom @ lib/atom.js
- pitfall 原子只写标题不写 problem/fix/prevention，质量门会空过 — validateAtom @ lib/atom.js
- 解析 ndjson 时直接 JSON.parse 抛错，会打断整条 journal 读取 — parseAtom @ lib/atom.js
- confirmed 状态不带 confirmed_by，就绕过了只有 owner 能确认的纪律 — validateAtom @ lib/atom.js

## 07 决策史

<!-- LORE_JOURNAL:START -->
- **fix(atom,confirm,doctor,journal,note,hook,cli): ① 期遗留清零** — 审计 D5：deriveStatus 遇未知 verdict 回退内联 status（实测 {status:'draft',from:'inline'}）， (2464e8f, 2026-09-10)
- **fix(cost,budget,human,atom): 审计修复轮 C —— D3/D4 预算闸可触发且有出口 / D6 清除 CLI / D9 语义** — D3：预算维度支持 tokens|calls|ms，未配置 tokens 时用 calls 兜底——此前 used 恒 0， (f4ed36c, 2026-09-09)
- **feat(atom,discipline,mine): ⓪ 期 S1-S3 —— 原子 schema / 写入侧纪律 / 踩坑入库** — eng-coder 首轮因平台墙钟（540s）中止，但已完成前三阶段且自检全绿，此处作为检查点入库。 (ef5fe28, 2026-09-09)
<!-- LORE_JOURNAL:END -->

## 08 本页用到的词

- `CLI` —— 命令行界面：在终端敲命令来操作 lore 的方式，比如 lore ask、lore sync 这类子命令。
- `END` —— 页面 HTML 注释里的 END 标记，和 START 成对，圈出自动生成的决策史那段内容的结尾。
- `LORE_JOURNAL` —— 决策史占位令牌 {{LORE_JOURNAL}}，finalize 时展开成真正的决策史正文。
- `START` —— 页面 HTML 注释里的 START 标记，标出自动生成的决策史内容的开头，和 END 成对。
- `cost` —— 每次 LLM 调用记一笔的成本账：token、耗时、调用数，供预算闸判断。
- `doctor` —— 体检模块与 lore doctor 命令：只读检查 hook 指向、捕获率、断流天数等健康状况。
- `hook` —— git 提交后自动跑的钩子：把这次提交捕获成 journal 原子。
- `journal` —— 记录层：.lore/journal 下只追加的 ndjson，存原子与确认记录。
- `mine` —— 挖掘命令：从 git 提交、changelog 等来源批量补写 journal 原子。
