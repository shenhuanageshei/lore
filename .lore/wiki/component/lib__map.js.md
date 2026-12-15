---
title: lib/map.js
summary: 把源码抽成依赖地图：定层、选入口、排一条最多 15 步的阅读路线
last_updated: 2026-12-15
code_sha: 22c60c9
atoms: 1
commits: 1
map_fp: 9e51bc04836536d5c7f3b542f356f91486be81b7df2940ad284a2fafd2ca225c
glossary_fp: fded3c44c9134f49eb62e156a44edebbe308afa72e079090708629b18cb8aa65
module: lib/map.js
layer: 1
layer_name: 编排层
tour_step: 12
---

# lib/map.js

> 编排层 · 路线第 12 步 · 扇入 4 / 扇出 4

## 01 一句话

把源码抽成依赖地图：定层、选入口、排一条最多 15 步的阅读路线

## 02 可以把它想成

**像给一栋楼画导览图：先量出每个房间（每个源文件=一个模块），再画楼梯（import 边），再分底层和顶层（分层），最后排一条参观路线。**

这个比方在哪里不成立：楼里有封死的暗道（纯环、够不到的环岛）或者通到外面的门（第三方包）时，这图就失真：暗道被摊到最底层，外部的门干脆不画，外部包也不进扇入扇出。

## 03 30 秒看懂

lib/map.js 是不调大模型、不引第三方包的 Node 编排层：把源码抽成模块（源文件=模块），把 import 解析成边，再算依赖深度、分层、挑入口、排一条最多 15 步的路线。方向别反：downstream 是我 import 的模块，upstream 是依赖我的模块，第三方包只留在 external，不算扇入扇出。深度是从入口沿 downstream 的最短跳数，纯环用扇出最大者兜底，够不到的环岛摊到最底层。解析不到的 import 逐条进 unresolved，只有两种语义：真缺文件，和 Python（编程语言）同名歧义。缓存 JSON 坏了才 corrupt，升级只重算。

## 04 它在全局里的位置

- 层：编排层（依赖深度第 2 层）
- 深度：1 · 扇入 / 扇出：4 / 4
- 路线：第 12 步（编排层 · 扇入 4 · 依赖深度第 2 层）

| 关系 | 模块 | 说明 |
| --- | --- | --- |
| 它用谁 | `lib/config.js` · `lib/docmap.js` · `lib/docs.js` · `lib/source.js` | 本模块 import 的模块（顺着依赖读的下一步） |
| 谁用它 | `lib/cli.js` · `lib/hook.js` · `lib/pipeline.js` · `lib/sync.js` | 依赖本模块的模块（入边） |
| 它用到的外部包 | `child_process` · `fs` · `path` · `url` | 本模块 import 的外部包（不计入扇入 / 扇出） |

## 05 入口与约定

- 源文件：`lib/map.js`
- 解析：已抽取（js）
- 对外出口：`CACHE_VERSION` · `DEFAULT_LAYER_NAMES` · `EXTRACTOR_VERSION` · `MAP_VERSION` · `TOUR_MAX_STEPS` · `aggregateModules` · `assignLayers` · `buildMap` · `buildTour` · `builtinExtractors` · `extractFile` · `main` …共 17 个（已列前 12 个）
- 符号规模：函数 55 · 常量 17 · 共 72 个符号
- 入口分：1（一层深）
- 外部依赖：`child_process` · `fs` · `path` · `url`（共 4 个）
- 未解析的引用：无

## 06 坑与边界

- upstream 只有一个定义：依赖本模块的模块（入边）。外部包被并进模块的 upstream 邻居列表却不计入扇入扇出，这条边在图里存不存在、算不算入边，两处口径必须一致。upstream @ lib/map.js
- 扇入扇出的单位是模块（模块粒度=源文件）不是文件：fanIn 数 upstream 模块个数、fanOut 数 downstream 模块个数，同一模块内部文件互引按自环丢掉，第三方包一条都不计。fanIn/fanOut @ lib/map.js
- unresolved 一张清单只混两种语义：真解析不到（找不到对应文件、跳出仓库范围）与 Python 撞名歧义（reason 以「多个候选文件:」开头并列候选）；.json/.css 这类资产类被明确排除在清单外，所以清单里没有第三种语义，看 reason 就能分开「真缺依赖」和「解析器分不清」。unresolved @ lib/map.js
- 深度是从入口（扇入 0）沿 downstream 的 BFS 最短跳数、0 起算，不取最长路径；无入口的纯环取扇出最大者当唯一根，够不到的环岛记 maxDepth+1。分层用的 maxDepth 把环岛算进去，所以环岛落基础层、真正最深的可达模块反落中间层。topology @ lib/map.js
- 「最多 15 步」是路线里的模块个数上限（TOUR_MAX_STEPS），不是 15 条边或 15 段阅读，模块不够就少列不凑数；框架切片的「第 12 步」指路线里第 12 个模块，和 why 文案里的「依赖深度第 N 层」（depth+1）是两套编号，本模块自己也在路线里。TOUR_MAX_STEPS @ lib/map.js
- corrupt 只描述缓存文件本身坏了：JSON 解析失败或 files 结构不对才算 corrupt 并全量重算；版本或抽取器不匹配是正常升级——丢掉旧缓存重新全量解析，corrupt 保持 false（它只表示「不是损坏」，不代表旧缓存还能用）。cache.corrupt @ lib/map.js
- deep 合并必须复用已有分组而不是覆盖成新集合，否则后一个 root 会把前一个 root 的源弄丢；合并后模块 id 取字典序最小的源路径，sources 取并集。deepGroups @ lib/map.js
- 分层只认配置里的名字：未知层名或未知模块在分层时直接抛错，不静默忽略；assign 的 key 可命中合并模块的 id 或它任一源路径，所以合并后的 id 若与任一源路径都不在分层表里就会直接抛错，两处口径必须对齐。assignLayers @ lib/map.js
- 字符串里写 import 语句会被误当依赖；靠 maskCode 把字符串内容逐字符等长替换成空格（保留换行、长度不变，删字符会让后面偏移全错）再找关键字，specifier 从原文同偏移取回。maskCode @ lib/map.js
- Python 绝对 import 只看文本分不出本仓与第三方；本仓多个已知 .py 同名命中（同名文件多处存在，或 x.py 与 x/__init__.py 并存）就是歧义，记 unresolved 并列出候选，不猜一个。resolvePython @ lib/map.js
- .json/.css 这类真实存在但不是模块的资产既不建边也不进 unresolved，否则失败清单被噪声淹没——清单里因此没有第三种语义。asset @ lib/map.js
- 方向别搞反：downstream 是本模块 import 的模块（顺着依赖读的下一步），upstream 是依赖本模块的（入边），只含仓内模块，第三方包留在模块自己的 external 字段，两处口径必须一致。downstream @ lib/map.js
- 扇出为 0 不算「扇出前 10%」；纯环无入口时取扇出最大者兜底，环岛统一落在最深一层不冒充入口。scoreEntries @ lib/map.js

## 07 决策史

<!-- LORE_JOURNAL:START -->
- **fix(t-71): 评审打磨批 —— 地图原子写(tmp+rename)、lore_map 描述补 entryScore/reasons/routeNote、04 节 tour.why 缺失不渲染 undefined、闸门读数失败给柔和提示、/api/map 404 改空态、刷新错误节点不堆叠** — map+assemble+shell 131/131；插件 98/98。 (1fcc82b, 2026-12-12)
<!-- LORE_JOURNAL:END -->

## 08 本页用到的词

- `AI` —— 大模型：lore 用它生成术语、地图和页面正文
- `Python` —— 一门编程语言，lore 用它兜底静态服务并解析 Python 代码
