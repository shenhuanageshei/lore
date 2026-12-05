---
title: lib/map.js
summary: 把源码里的 import 变成仓库的模块地图和阅读路线。
last_updated: 2026-12-05
code_sha: 8afcd10
atoms: 0
commits: 0
map_fp: ac7a22be6c601e39a2ecfc7573623fe45621c26735761b29611a7135707aff90
glossary_fp: fded3c44c9134f49eb62e156a44edebbe308afa72e079090708629b18cb8aa65
module: lib/map.js
layer: 1
layer_name: 编排层
tour_step: 13
---

# lib/map.js

> 编排层 · 路线第 13 步 · 扇入 2 / 扇出 2

## 01 一句话

把源码里的 import 变成仓库的模块地图和阅读路线。

## 02 可以把它想成

**像给一堆积木画依赖地图：每块积木是一个源文件，箭头是它伸出去的 import；地图再告诉你哪些块是入口、哪些垫在底下、最多 15 块该怎么顺着读。**

这个比方在哪里不成立：破缺在两处：一是外部包被并进 upstream 邻居列表却不计入扇入扇出，这条边在图里到底存不存在、算不算入边，两处对不上；二是深度只说「按深度分层、成环取兜底值」，兜底值是多少、深度取最长路径还是拓扑层都没写，深度口径一变分层就跟着变。

## 03 30 秒看懂

lib/map.js 是编排层：先用内置抽取器读出每个源文件的 import、符号和调用点，再把 import 解析成仓内文件边、第三方包、找不到的文件三种结果；然后按模块聚合，算扇入扇出和深度、切成三层、挑入口，最后排出最多 15 个模块的阅读路线。全程只用 Node 内置模块，不调用大模型，产物写进 map.json。

## 04 它在全局里的位置

- 层：编排层（依赖深度第 2 层）
- 深度：1 · 扇入 / 扇出：2 / 2
- 路线：第 13 步（编排层 · 扇入 2 · 依赖深度第 2 层）

| 关系 | 模块 | 说明 |
| --- | --- | --- |
| 它用谁 | `lib/config.js` · `lib/source.js` | 本模块 import 的模块（顺着依赖读的下一步） |
| 谁用它 | `lib/cli.js` · `lib/sync.js` | 依赖本模块的模块（入边） |
| 它用到的外部包 | `child_process` · `fs` · `path` · `url` | 本模块 import 的外部包（不计入扇入 / 扇出） |

## 05 入口与约定

- 源文件：`lib/map.js`
- 解析：已抽取（js）
- 未解析的引用：无

## 06 坑与边界

- 外部包被并进模块的 upstream 邻居列表，却不计入扇入扇出——这条边在图里存不存在、算不算入边，两处口径必须一致；upstream 只有一个定义：依赖本模块的模块（入边）。upstream @ lib/map.js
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
暂无 journal 原子（跑 /lore:mine 补全）。
<!-- LORE_JOURNAL:END -->

## 08 本页用到的词

- `AI` —— 大模型：lore 用它生成术语、地图和页面正文
- `Python` —— 一门编程语言，lore 用它兜底静态服务并解析 Python 代码
