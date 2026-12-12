---
title: lib/atom.js
summary: atom（原子）是决策史的最小记录单位，这里只做校验和规范化。
last_updated: 2026-12-12
code_sha: cea08fe
atoms: 3
commits: 3
map_fp: 36b06b27a5d9603cff618671875a3a32ec115623288f407e80789fbf59f0f04c
glossary_fp: 1a93979717b97a2c16ef90e8f6a415f6edcf9b0e52f1a07b91b66d110fcc4e4a
module: lib/atom.js
layer: 1
layer_name: 编排层
tour_step: 0
---

# lib/atom.js

> 编排层 · 不在路线里 · 扇入 1 / 扇出 0

## 01 一句话

atom（原子）是决策史的最小记录单位，这里只做校验和规范化。

## 02 可以把它想成

**像机场的行李托运台：每件行李（原子）先过一遍安检（校验），不合规的当场退回，合规的再补齐标签栏（规范化）才放行。**

这个比方在哪里不成立：行李有禁带品（必填字段缺失）、标签日期没补零（ts 写成 2026-9-9），以及过完安检还往箱里塞私人物品——这些地方这个比喻就不成立了。

## 03 30 秒看懂

lib/atom.js 定下一条决策史原子长什么样：必填 id、ts、kind，kind 分六类理解内容（决定、被否决、纠错、待决问题、证据、踩坑）加一类历史骨架 commit。validateAtom 只列错误不改数据：ts 必须是补零的 ISO-8601，因为记录层按位置切片拼分片路径，2026-9-9 会写出怪路径；六类理解原子要有标题，pitfall 还得写清问题、怎么修、怎么防。normalizeAtom 只给机器来源（agent/miner/hook）缺省补 draft，人手写的原子保持没 status，补了等于伪造来源。未知字段全留着，schema 只加不删。

## 04 它在全局里的位置

- 层：编排层（依赖深度第 2 层）
- 深度：2 · 扇入 / 扇出：1 / 0
- 路线：不在路线里

| 关系 | 模块 | 说明 |
| --- | --- | --- |
| 它用谁 | 无 | 本模块 import 的模块（顺着依赖读的下一步） |
| 谁用它 | `lib/journal.js` | 依赖本模块的模块（入边） |

## 05 入口与约定

- 源文件：`lib/atom.js`
- 解析：已抽取（js）
- 对外出口：`ATOM_KINDS` · `ATOM_STATUSES` · `COMPREHENSION_KINDS` · `CONFIDENCES` · `LEGACY_KINDS` · `MACHINE_SOURCES` · `PITFALL_FIELDS` · `isKnownKind` · `isMachineSource` · `isPaddedIsoTs` · `normalizeAtom` · `parseAtom` …共 14 个（已列前 12 个）
- 符号规模：函数 9 · 常量 16 · 共 25 个符号
- 入口分：2（一层深；扇入后 25%）
- 外部依赖：无
- 未解析的引用：无

## 06 坑与边界

- 只靠 Date.parse 放行 ts 会让记录层按位置切片写出错位分片路径，必须先过补零 ISO-8601 校验 @ lib/atom.js
- 缺 status 时无差别补 draft 会把 owner 手写的原子伪造成机器草稿，只有机器来源才该补 @ lib/atom.js
- kind=pitfall 少写 problem、fix、prevention 任一项就整条校验不过 @ lib/atom.js
- 规范化时改写而不是展开原对象，会丢掉 schema 演进留下的未知字段 @ lib/atom.js

## 07 决策史

<!-- LORE_JOURNAL:START -->
- **fix(atom,confirm,doctor,journal,note,hook,cli): ① 期遗留清零** — 审计 D5：deriveStatus 遇未知 verdict 回退内联 status（实测 {status:'draft',from:'inline'}）， (2464e8f, 2026-09-10)
- **fix(cost,budget,human,atom): 审计修复轮 C —— D3/D4 预算闸可触发且有出口 / D6 清除 CLI / D9 语义** — D3：预算维度支持 tokens|calls|ms，未配置 tokens 时用 calls 兜底——此前 used 恒 0， (f4ed36c, 2026-09-09)
- **feat(atom,discipline,mine): ⓪ 期 S1-S3 —— 原子 schema / 写入侧纪律 / 踩坑入库** — eng-coder 首轮因平台墙钟（540s）中止，但已完成前三阶段且自检全绿，此处作为检查点入库。 (ef5fe28, 2026-09-09)
<!-- LORE_JOURNAL:END -->

## 08 本页用到的词

- `CLI` —— 命令行界面：在终端敲命令来操作 lore 的方式，比如 lore ask、lore sync 这类子命令。
- `END` —— 页面 HTML 注释里的 END 标记，和 START 成对，圈出自动生成的决策史那段内容的结尾。
- `ISO` —— 国际标准日期时间格式，指补零的 YYYY-MM-DDTHH:MM:SS 时间戳串
- `LLM` —— 大语言模型，lore 靠它读源码并重写 wiki 页面
- `LORE_JOURNAL` —— 决策史占位令牌 LORE_JOURNAL 令牌，finalize 时展开成真正的决策史正文。
- `START` —— 页面 HTML 注释里的 START 标记，标出自动生成的决策史内容的开头，和 END 成对。
- `cost` —— 每次 LLM 调用记一笔的成本账：token、耗时、调用数，供预算闸判断。
- `doctor` —— 体检模块与 lore doctor 命令：只读检查 hook 指向、捕获率、断流天数等健康状况。
- `hook` —— git 提交后自动跑的钩子：把这次提交捕获成 journal 原子。
- `journal` —— 记录层：.lore/journal 下只追加的 ndjson，存原子与确认记录。
- `mine` —— 挖掘命令：从 git 提交、changelog 等来源批量补写 journal 原子。
