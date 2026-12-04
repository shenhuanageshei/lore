---
title: lib/section.js
summary: wiki 页的节级手术刀：切出 8 个标准小节供复用
last_updated: 2026-12-04
code_sha: b52fbe1
atoms: 2
commits: 2
module: lib/section.js
layer: 1
layer_name: 编排层
tour_step: 0
---

# lib/section.js

> 编排层 · 不在路线里 · 扇入 3 / 扇出 0

## 01 一句话

wiki 页的节级手术刀：切出 8 个标准小节供复用

## 02 可以把它想成

**像给一本书做目录切页：编号是目录页码，切节是撕下指定那几页，拿到的人不用读全文。**

这个比方在哪里不成立：编号只在 PAGE_SECTIONS 里认。旧页本来没有编号，这里就失效，只能按标题原文精确匹配；代码块里的 ## 也不算数。

## 03 30 秒看懂

它把 wiki 页当编号小节集合：PAGE_SECTIONS 定了 01 一句话到 08 本页用到的词八个标准名，07、决策史、Decision history 这类别名都归到同一处。extractSections 扫出每节的标题、行号、编号，代码块里的 ## 不算标题，旧页 <summary> 折叠节也认。sliceSection 切到下一个同级标题或 </details>，取不到返回 null。agentView 给 agent 只留 01/04/05/06，07 换成指针行，02/03/08 丢掉省约六成 token；旧两档页走 legacyAgentView。

## 04 它在全局里的位置

- 层：编排层（第 2 层）
- 深度：1 · 扇入 / 扇出：3 / 0
- 路线：不在路线里

| 关系 | 模块 | 说明 |
| --- | --- | --- |
| 它用谁 | 无 | 本模块 import 的模块（顺着依赖读的下一步） |
| 谁用它 | `lib/ask.js` · `lib/assemble.js` · `lib/mcp.js` | 依赖 / 触发本模块的模块（入边） |
| 同一层 | `lib/ask.js` · `lib/assemble.js` · `lib/atom.js` · `lib/backend.js` · `lib/config.js` · `lib/confirm.js` · `lib/cost.js` · `lib/doctor.js` · `lib/evidence.js` · `lib/fold.js` · `lib/glossary.js` · `lib/graph.js` · `lib/human.js` · `lib/init.js` · `lib/journal.js` · `lib/lint.js` · `lib/manifest.js` · `lib/map.js` · `lib/migrate.js` · `lib/mine.js` · `lib/noise.js` · `lib/note.js` · `lib/registry.js` · `lib/repos.js` · `lib/runner.js` · `lib/serve.js` · `lib/source.js` · `lib/sync.js` · `lib/syncstate.js` · `lib/write.js` · `server.js` | 都属于「编排层」 |

## 05 入口与约定

- 源文件：`lib/section.js`
- 解析：已抽取（js）
- 未解析的引用：无

## 06 坑与边界

- 节的标准名只有 PAGE_SECTIONS 这一处，别处再抄一份标题表就会和别名解析脱节 @ lib/section.js
- 旧页没有编号时 number 是 null，别当成 01，否则整页被当成第一节 @ lib/section.js
- 标题别名（decision history、决策历史）只映射到节号、不改写页面内容，别拿它做文本替换 @ lib/section.js
- 切节按下一个同级或更高级标题收尾，遇到不存在的节返回 null 而不是空串，调用方得自己判空 @ lib/section.js
- 代码块里的 ## 靠 FENCE_START 挡着不当标题，自己另写解析器时最容易漏掉这条 @ lib/section.js
- agent 视图只留 01/04/05/06，07 换成一 pointers 行，别指望它一次带出完整决策史 @ lib/section.js

## 07 决策史

<!-- LORE_JOURNAL:START -->
- **feat(section,mcp): agent view strips decision-history materialization — read thick pages without burning journal** — R1 of the benchmark cost more via wiki (102k>83k) because agentView kept (c2a3bd1, 2026-06-13)
- **feat(section): section extraction/slicing/agent-view pure functions** (04a7f3b, 2026-06-11)
<!-- LORE_JOURNAL:END -->
