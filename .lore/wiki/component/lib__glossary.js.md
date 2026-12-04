---
title: lib/glossary.js
summary: 术语表编排层：候选采集、人话生成与幂等落盘
last_updated: 2026-12-04
code_sha: b52fbe1
atoms: 0
commits: 0
module: lib/glossary.js
layer: 1
layer_name: 编排层
tour_step: 0
---

# lib/glossary.js

> 编排层 · 不在路线里 · 扇入 2 / 扇出 3

## 01 一句话

术语表编排层：候选采集、人话生成与幂等落盘

## 02 可以把它想成

**像图书馆的术语编纂台：候选词靠全库扫描自动攒出来，模型只负责给新词写一句人话，只有证据变了的词才重新请人写。**

这个比方在哪里不成立：模型写坏一批 JSON、或漏写某个词时，整批会被丢弃；术语表只认磁盘上已有的旧解释，绝不凭空补词，也不会把旧解释伪装成按新来源更新过的。

## 03 30 秒看懂

lib/glossary.js 是术语表的总管。collectCandidates 把 wiki 页面、config.yml 的键和已有术语表合成候选词，并用 sourceHash（词 + 出现页面 + 来源）当指纹：指纹没变就不重写。fillPlain 每批默认 3 个词（硬上限 30）叫模型写一句人话，输出不是合法 JSON 就换更严格的措辞重试一次，仍失败则整批跳过并记账。写盘前逐条校验：缺词、空话、多写的词各记一条。写盘时按词名排序、查重，并把误入人话的决策史占位令牌改写成不带花括号的写法，改写次数一并报告。

## 04 它在全局里的位置

- 层：编排层（第 2 层）
- 深度：2 · 扇入 / 扇出：2 / 3
- 路线：不在路线里

| 关系 | 模块 | 说明 |
| --- | --- | --- |
| 它用谁 | `lib/manifest.js` · `lib/terms.js` · `lib/write.js` | 本模块 import 的模块（顺着依赖读的下一步） |
| 谁用它 | `crypto` · `fs` · `lib/lint.js` · `path` · `server.js` | 依赖 / 触发本模块的模块（入边） |
| 同一层 | `lib/ask.js` · `lib/assemble.js` · `lib/atom.js` · `lib/backend.js` · `lib/config.js` · `lib/confirm.js` · `lib/cost.js` · `lib/doctor.js` · `lib/evidence.js` · `lib/fold.js` · `lib/graph.js` · `lib/human.js` · `lib/init.js` · `lib/journal.js` · `lib/lint.js` · `lib/manifest.js` · `lib/map.js` · `lib/migrate.js` · `lib/mine.js` · `lib/noise.js` · `lib/note.js` · `lib/registry.js` · `lib/repos.js` · `lib/runner.js` · `lib/section.js` · `lib/serve.js` · `lib/source.js` · `lib/sync.js` · `lib/syncstate.js` · `lib/write.js` · `server.js` | 都属于「编排层」 |

## 05 入口与约定

- 源文件：`lib/glossary.js`
- 解析：已抽取（js）
- 未解析的引用：无

## 06 坑与边界

- 每批别贪多：真实跑里 5 个、8 个词一批模型输出常被判非法 JSON，默认降到 3 个才稳，30 仍是硬上限 @ lib/glossary.js
- 人话里绝不能出现带双花括号的 LORE_JOURNAL 占位令牌，否则整页扫描会把决策史误判成未折叠；写入前统一改写并计数 @ lib/glossary.js
- 读 glossary.json 时坏 JSON 或缺 terms 数组要抛错，不能当空表静默继续 @ lib/glossary.js
- 模型漏写一个词就整批丢弃并计数，不允许只写半张术语表 @ lib/glossary.js
- 来源指纹只由词、出现页面、来源决定，别把时钟或调用次数算进去，否则每次跑都要重写 @ lib/glossary.js
- 结构化输出顶层必须是数组、元素只有 term 和 plain，多包一层 terms 对象会被整次判成非法 JSON @ lib/glossary.js
- term 必须原样返回且不得新增，多出来的词按「term 不在候选里」丢弃并计数 @ lib/glossary.js
- 旧记录里已写脏的人话也会在写盘时被安全改写，改写几处必须报出来而不是静默 @ lib/glossary.js

## 07 决策史

<!-- LORE_JOURNAL:START -->
暂无 journal 原子（跑 /lore:mine 补全）。
<!-- LORE_JOURNAL:END -->
