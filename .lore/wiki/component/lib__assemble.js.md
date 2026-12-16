---
title: lib/assemble.js
summary: 把四段写稿、地图切片和术语表拼成一页 wiki
last_updated: 2026-12-16
code_sha: 05ea1c2
atoms: 3
commits: 3
map_fp: 7d73b9e8393ac5499928c59da411a6b615435ebde76ff128b2d301e105046e7b
glossary_fp: e8e237c92fa195b915b0f3efcd73f1883bb79b88d399f435e8e1113d87425924
module: lib/assemble.js
layer: 1
layer_name: 编排层
tour_step: 0
---

# lib/assemble.js

> 编排层 · 不在路线里 · 扇入 7 / 扇出 3

## 01 一句话

把四段写稿、地图切片和术语表拼成一页 wiki

## 02 可以把它想成

**像出版社的拼版台**

这个比方在哪里不成立：它只负责把已经写好的四段文字、地图数据和术语表按固定节次摆进页面，不负责让 AI 写出这四段；素材不齐时它会当场报错，而不是替你补一段空壳。

## 03 30 秒看懂

assemblePage 是纯函数：拿页面身份、地图、写稿四段、术语表和决策史文本，吐出完整 markdown。它先按模块 id 在 map.json 里定位模块，定位不到就抛错；再校验写稿四段齐不齐，缺 summary、analogy 或 thirtySeconds 直接抛错，analogy 还必须是非空字符串的 metaphor 与 breaksAt。然后拼 frontmatter 和编号节：层、路线、扇入扇出都从地图算，code_sha 不碰；坑点、决策史、术语表有空就整段省，编号仍沿用原号。

## 04 它在全局里的位置

- 层：编排层（依赖深度第 2 层）
- 深度：2 · 扇入 / 扇出：7 / 3
- 路线：不在路线里

| 关系 | 模块 | 说明 |
| --- | --- | --- |
| 它用谁 | `lib/mapload.js` · `lib/section.js` · `lib/write.js` | 本模块 import 的模块（顺着依赖读的下一步） |
| 谁用它 | `lib/coldreader.js` · `lib/impact.js` · `lib/lint.js` · `lib/manifest.js` · `lib/pipeline.js` · `lib/runner.js` · `lib/sync.js` | 依赖本模块的模块（入边） |

## 05 入口与约定

- 源文件：`lib/assemble.js`
- 解析：已抽取（js）
- 对外出口：`JOURNAL_END` · `JOURNAL_PLACEHOLDER` · `JOURNAL_START` · `assemblePage` · `pageRelFor` · `pageSlug` · `sectionsOf`（共 7 个）
- 符号规模：函数 17 · 常量 13 · 共 30 个符号
- 入口分：1（一层深）
- 外部依赖：无
- 未解析的引用：无

## 06 坑与边界

- write 缺 summary、analogy 或 thirtySeconds 会直接抛错，不会替你补默认值 @ lib/assemble.js
- analogy 必须是对象且 metaphor、breaksAt 都要非空字符串，缺一个就炸 @ lib/assemble.js
- pitfalls 必须是数组，传别的类型 requireWrite 立刻抛错 @ lib/assemble.js
- map.modules 里找不到这个模块 id 就抛错，绝不给你生成一页空壳 @ lib/assemble.js
- pageSlug 把路径分隔符压成 __、非法字符换成 _，但不允许静默丢字 @ lib/assemble.js
- 空段整段省略连标题一起省，编号仍沿用 01–08 的原始号 @ lib/assemble.js
- code_sha 不在这里出现（由 finalize 盖），layer 与 tour_step 一律从地图算 @ lib/assemble.js

## 07 决策史

<!-- LORE_JOURNAL:START -->
- **fix(t-83): 旧 map tour 归一化（mapload.normalizeMapTour 唯一实现，对象→id、空项丢弃）+ 壳/负载同口径；写手桥 finish-only 修复（无 model 自动取宿主默认、no-model 指路、stopReason 透出）** — shell 86/86、mapload 24/24、插件 163/163。真机：normalizeMapTour({module:{id}}) → a/b.py；ask/ai 仍 empty-answer（插件需 DSH 重启）。 (17e5dcc, 2026-12-12)
- **fix(t-71): 评审打磨批 —— 地图原子写(tmp+rename)、lore_map 描述补 entryScore/reasons/routeNote、04 节 tour.why 缺失不渲染 undefined、闸门读数失败给柔和提示、/api/map 404 改空态、刷新错误节点不堆叠** — map+assemble+shell 131/131；插件 98/98。 (1fcc82b, 2026-12-12)
- **feat(t-70): 05 入口与约定 补实料（exports/入口分/符号规模/外部依赖，全部有界）+ 45 页零 AI 重新物化** — assemble+payloads 测试 32/32；真机 lore_page section=05 已返回 19 个出口/28 符号/4 外部包。 (499a108, 2026-12-12)
<!-- LORE_JOURNAL:END -->

## 08 本页用到的词

- `AI` —— 大模型：lore 用它生成术语、地图和页面正文
- `END` —— 页面 HTML 注释里的 END 标记，和 START 成对，圈出自动生成的决策史那段内容的结尾。
- `LORE_JOURNAL` —— 决策史占位令牌 LORE_JOURNAL 令牌，finalize 时展开成真正的决策史正文。
- `START` —— 页面 HTML 注释里的 START 标记，标出自动生成的决策史内容的开头，和 END 成对。
- `breaksAt` —— 页面字段：写明这个比方在哪儿就不成立了，也就是类比的失效点。
- `doctor` —— 体检模块与 lore doctor 命令：只读检查 hook 指向、捕获率、断流天数等健康状况。
- `journal` —— 记录层：.lore/journal 下只追加的 ndjson，存原子与确认记录。
- `mine` —— 挖掘命令：从 git 提交、changelog 等来源批量补写 journal 原子。
- `write` —— 写页产物：AI 生成的摘要/类比/30秒/坑点四段 JSON 中间产物。
