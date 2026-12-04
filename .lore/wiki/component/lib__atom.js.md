---
title: lib/atom.js
summary: ⓪ 期原子的 schema 守门人：校验、规范化、解析，不接任何写盘路径
last_updated: 2026-12-04
code_sha: f4c34b4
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

⓪ 期原子的 schema 守门人：校验、规范化、解析，不接任何写盘路径

## 02 可以把它想成

**像图书馆借书台的编目员：每条知识（原子）先核对编号、日期和类型，合格的才发一张规范化借书卡，不合格的当场退回并说明哪一栏不对。**

这个比方在哪里不成立：它只管编目，不存书也不还书——真正拼分片路径、把 ndjson 落到磁盘的是 lib/journal.js。

## 03 30 秒看懂

lib/atom.js 是 ⓪ 期「原子」的守门人，不接写盘路径。原子就是一条知识记录：决定、否决方案、纠错、待决问题、证据、踩坑。它干三件事：validateAtom 纯校验，不抛不改，错误可枚举；normalizeAtom 规范化，通过才给副本，补 facets/refs 空壳、机器来源补 status=draft、人工来源不补、未知字段全留；parseAtom 解析单行 ndjson，坏 JSON 只报 bad-json。硬约束：id 非空；ts 必须补零 ISO-8601；六类原子要有非空 title，pitfall 另需 problem/fix/prevention 齐全。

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

- ts 能被 Date.parse 解析不等于能用——'2026-9-9' 宽松解析会过，但 lib/journal.js 按位置切片拼分片路径会写出怪目录，所以校验期就拒掉非补零 ts @ lib/atom.js
- status 缺省只对 agent/miner/hook 这类机器来源补 'draft'，owner 手写的原子保持没有 status；无差别补齐会把人的决定伪装成机器草稿 @ lib/atom.js
- kind=pitfall 光写「踩过坑」过不了校验，problem/fix/prevention 三者必须都非空，缺一个就整条拒写 @ lib/atom.js
- status=confirmed 必须同时带非空 confirmed_by，否则校验不通过——只有 owner 的直接动作才算确认 @ lib/atom.js
- validateAtom 是纯函数，不抛异常也不改入参，错误只能从返回的 errors 里读；按 try/catch 判失败的调用方永远走不到那条分支 @ lib/atom.js
- normalizeAtom 返回的是新副本，facets/refs 会被补成空壳数组与 null 字段；把它当原对象直接回写会给磁盘凭空多出空字段 @ lib/atom.js
- parseAtom 遇到坏 JSON 不抛异常，只在 errors 里报 bad-json；读 ndjson 的调用方必须显式判 ok，否则一行脏数据就会污染后续全部原子 @ lib/atom.js

## 07 决策史

<!-- LORE_JOURNAL:START -->
- **fix(atom,confirm,doctor,journal,note,hook,cli): ① 期遗留清零** — 审计 D5：deriveStatus 遇未知 verdict 回退内联 status（实测 {status:'draft',from:'inline'}）， (2464e8f, 2026-09-10)
- **fix(cost,budget,human,atom): 审计修复轮 C —— D3/D4 预算闸可触发且有出口 / D6 清除 CLI / D9 语义** — D3：预算维度支持 tokens|calls|ms，未配置 tokens 时用 calls 兜底——此前 used 恒 0， (f4ed36c, 2026-09-09)
- **feat(atom,discipline,mine): ⓪ 期 S1-S3 —— 原子 schema / 写入侧纪律 / 踩坑入库** — eng-coder 首轮因平台墙钟（540s）中止，但已完成前三阶段且自检全绿，此处作为检查点入库。 (ef5fe28, 2026-09-09)
<!-- LORE_JOURNAL:END -->
