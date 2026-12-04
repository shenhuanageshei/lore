---
title: lib/assemble.js
summary: 把四段人话、地图切片和术语表拼成一篇完整页面
last_updated: 2026-12-04
code_sha: 85d0c7e
atoms: 0
commits: 0
module: lib/assemble.js
layer: 1
layer_name: 编排层
tour_step: 0
---

# lib/assemble.js

> 编排层 · 不在路线里 · 扇入 3 / 扇出 2

## 01 一句话

把四段人话、地图切片和术语表拼成一篇完整页面

## 02 可以把它想成

**像出版社的拼版台：四块印版（summary、类比、30 秒、坑）已由写手备好，它负责对版、上机、装订成一本能上架的书**

这个比方在哪里不成立：拼版台只管把已有版面拼齐，不评价稿子写得好不好，也不认得仓库里哪个模块有多重要——内容质量、代码指纹和最终落盘都不归它管

## 03 30 秒看懂

assemblePage 是纯函数：吃 page（模块 id）、map.json、write 的四段产物、术语表和一段决策史，吐出一整篇 markdown，不碰磁盘。先确认 map.modules 里有这个模块、write 四段齐全，再拼 frontmatter 和 01–08 编号节：前三节是写手的人话，04/05 节从地图算出上下游与同层邻居，06 节列坑，07 节把决策史包进哨兵区，08 节列出本页术语。没有内容的节整段省掉，但编号保持 01–08 原样不重排。

## 04 它在全局里的位置

- 层：编排层（第 2 层）
- 深度：2 · 扇入 / 扇出：3 / 2
- 路线：不在路线里

| 关系 | 模块 | 说明 |
| --- | --- | --- |
| 它用谁 | `lib/section.js` · `lib/write.js` | 本模块 import 的模块（顺着依赖读的下一步） |
| 谁用它 | `lib/lint.js` · `lib/manifest.js` · `lib/sync.js` | 依赖 / 触发本模块的模块（入边） |
| 同一层 | `lib/ask.js` · `lib/atom.js` · `lib/backend.js` · `lib/config.js` · `lib/confirm.js` · `lib/cost.js` · `lib/doctor.js` · `lib/evidence.js` · `lib/fold.js` · `lib/glossary.js` · `lib/graph.js` · `lib/human.js` · `lib/init.js` · `lib/journal.js` · `lib/lint.js` · `lib/manifest.js` · `lib/map.js` · `lib/migrate.js` · `lib/mine.js` · `lib/noise.js` · `lib/note.js` · `lib/registry.js` · `lib/repos.js` · `lib/runner.js` · `lib/section.js` · `lib/serve.js` · `lib/source.js` · `lib/sync.js` · `lib/syncstate.js` · `lib/write.js` · `server.js` | 都属于「编排层」 |

## 05 入口与约定

- 源文件：`lib/assemble.js`
- 解析：已抽取（js）
- 未解析的引用：无

## 06 坑与边界

- write 缺 summary、analogy 或 thirtySeconds 会直接抛错，不会替你补默认值 @ lib/assemble.js
- analogy 必须是对象且 metaphor、breaksAt 都要非空字符串，缺一个就炸 @ lib/assemble.js
- map.modules 里找不到这个模块 id 就抛错，绝不给你生成一页空壳 @ lib/assemble.js
- pageSlug 把路径分隔符压成 __、非法字符换成 _，但不允许静默丢字 @ lib/assemble.js
- 空段整段省略连标题一起省，编号仍沿用 01–08 的原始号 @ lib/assemble.js
- code_sha 不在这里出现（由 finalize 盖），layer 与 tour_step 一律从地图算 @ lib/assemble.js

## 07 决策史

<!-- LORE_JOURNAL:START -->
暂无 journal 原子（跑 /lore:mine 补全）。
<!-- LORE_JOURNAL:END -->

## 08 本页用到的词

- `END` —— 页面 HTML 注释里的 END 标记，和 START 成对，圈出自动生成的决策史那段内容的结尾。
- `LORE_JOURNAL` —— 决策史占位令牌 {{LORE_JOURNAL}}，finalize 时展开成真正的决策史正文。
- `START` —— 页面 HTML 注释里的 START 标记，标出自动生成的决策史内容的开头，和 END 成对。
- `breaksAt` —— 页面字段：写明这个比方在哪儿就不成立了，也就是类比的失效点。
- `doctor` —— 体检模块与 lore doctor 命令：只读检查 hook 指向、捕获率、断流天数等健康状况。
- `journal` —— 记录层：.lore/journal 下只追加的 ndjson，存原子与确认记录。
- `mine` —— 挖掘命令：从 git 提交、changelog 等来源批量补写 journal 原子。
- `write` —— 写页产物：AI 生成的摘要/类比/30秒/坑点四段 JSON 中间产物。
