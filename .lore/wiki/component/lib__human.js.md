---
title: lib/human.js
summary: 把「谁读了、懂没懂、查了什么」记成四份追加式档案
last_updated: 2026-12-04
code_sha: b52fbe1
atoms: 2
commits: 2
module: lib/human.js
layer: 1
layer_name: 编排层
tour_step: 7
---

# lib/human.js

> 编排层 · 路线第 7 步 · 扇入 2 / 扇出 0

## 01 一句话

把「谁读了、懂没懂、查了什么」记成四份追加式档案

## 02 可以把它想成

**像四个只往后写、不准改旧账的小账本：访客本记谁来过，已阅本记结论挂在哪个版本上，黑盒本记自己懂到什么程度，检查本记提问与结论。同一页短时间内翻两遍，第二遍不落笔。**

这个比方在哪里不成立：一旦要回头改写已有行、没 init 就想开新本子、或靠机器挂钟而不是记录自带的时间戳判断重复——账本规矩就破了，这些地方必须由存储层直接抛错挡住，而不是悄悄兜底。

## 03 30 秒看懂

lib/human.js 是「人的理解档案」存储层：四类记录各写一个追加式 ndjson（visits 访问、read 已阅且必挂版本戳、blackbox 自评懂/半懂/黑盒、checks 检查记录、附加字段原样保留）。入口先 assertInitialized，没 .lore 就抛 not-initialized。追加按「kind|主体|变体」组去重键，只比同键最后一条，用记录自带 ts 判窗口不看挂钟，窗口内重复不写第二行。读回跳过坏行并计入 skipped，导出带 schemaVersion，清除按 kind 删文件并报将删条数。

## 04 它在全局里的位置

- 层：编排层（第 2 层）
- 深度：1 · 扇入 / 扇出：2 / 0
- 路线：第 7 步（编排层 · 扇入 2 · 第 2 层）

| 关系 | 模块 | 说明 |
| --- | --- | --- |
| 它用谁 | 无 | 本模块 import 的模块（顺着依赖读的下一步） |
| 谁用它 | `fs` · `lib/cli.js` · `path` · `server.js` | 依赖 / 触发本模块的模块（入边） |
| 同一层 | `lib/ask.js` · `lib/assemble.js` · `lib/atom.js` · `lib/backend.js` · `lib/config.js` · `lib/confirm.js` · `lib/cost.js` · `lib/doctor.js` · `lib/evidence.js` · `lib/fold.js` · `lib/glossary.js` · `lib/graph.js` · `lib/init.js` · `lib/journal.js` · `lib/lint.js` · `lib/manifest.js` · `lib/map.js` · `lib/migrate.js` · `lib/mine.js` · `lib/noise.js` · `lib/note.js` · `lib/registry.js` · `lib/repos.js` · `lib/runner.js` · `lib/section.js` · `lib/serve.js` · `lib/source.js` · `lib/sync.js` · `lib/syncstate.js` · `lib/write.js` · `server.js` | 都属于「编排层」 |

## 05 入口与约定

- 源文件：`lib/human.js`
- 解析：已抽取（js）
- 未解析的引用：无

## 06 坑与边界

- 已阅记录缺版本戳会被拒——结论要能机械判过期，别只记「读过了」 @ lib/human.js
- 去重窗口按记录自带的 ts 判定、不读挂钟，换机器搬运时别拿挂钟去推窗口 @ lib/human.js
- 没 init 的 .lore 目录直接抛 not-initialized，别加静默兜底去写散文件 @ lib/human.js
- 坏 JSON 行读回时跳过并计入 skipped，导出时别把它当有效记录算 @ lib/human.js
- 文件名词与记录 kind 一字之差（visits 对 visit）就报 invalid-record @ lib/human.js
- 去重只跟同键的最后一条比，时间戳解析不了就不判重，别改成全量扫描 @ lib/human.js
- 清除是删文件而不是写空行，坏行不计入 cleared 只报进 skipped @ lib/human.js

## 07 决策史

<!-- LORE_JOURNAL:START -->
- **fix(cost,budget,human,atom): 审计修复轮 C —— D3/D4 预算闸可触发且有出口 / D6 清除 CLI / D9 语义** — D3：预算维度支持 tokens|calls|ms，未配置 tokens 时用 calls 兜底——此前 used 恒 0， (f4ed36c, 2026-09-09)
- **feat(human,cli): ⓪ 期 S4 —— per-human 存储层 + 统一 CLI 与边界** — S4a 存储层（lib/human.js + test/human.test.js，7/7）： (489f9cb, 2026-09-09)
<!-- LORE_JOURNAL:END -->
