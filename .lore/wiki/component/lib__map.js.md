---
title: lib/map.js
summary: 把源码抽成模块图，分层打分后排出阅读路线
last_updated: 2026-12-04
code_sha: 05ea1c2
atoms: 0
commits: 0
module: lib/map.js
layer: 1
layer_name: 编排层
tour_step: 12
---

# lib/map.js

> 编排层 · 路线第 12 步 · 扇入 2 / 扇出 2

## 01 一句话

把源码抽成模块图，分层打分后排出阅读路线

## 02 可以把它想成

**像给一堆积木拍 X 光片：照出每块积木的凸榫（它 import 谁）和凹槽（谁插着它），再按受力深浅摆进架子（层），最后照架子开一条动手动线（阅读路线）。**

这个比方在哪里不成立：三处对不上。一、方向词会歧义：upstream 在这页只指「谁插着我」即入边，第三方包绝不并进来，它挂在模块自己的 external 字段，也不进扇入扇出，所以任何一块积木的「扇入」只数得清仓内积木。二、架子的深浅不是一条链：depth 是从入口沿 downstream 的 BFS 最短跳数（0 起），纯环时兜底根是环中扇出最大的那块（depth 0），够不到的环岛记成 maxDepth+1；分层用的 maxDepth 把环岛算了进去，于是环岛落基础层，真正最深的可达积木反落中层。三、「装不上」清单只混两种货：真缺件（找不到对应文件、跳出仓库范围）与 Python 绝对导入撞名（reason 以「多个候选文件:」开头并列出候选路径）；资产件（.json/.css 这类真实存在但不是模块的）根本不在清单里，不占位。

## 03 30 秒看懂

lib/map.js 把源码变成一张能读的模块地图：逐文件抽出 import 与符号，解析成文件级边，再按文件聚成模块（deep 声明的跨 root 同基名合并成一个模块），算出谁依赖我（upstream，入边）与我依赖谁（downstream，出边）、扇入扇出、依赖深度，分成入口/中间/编排/基础四层，给入口打分，最后从最高分入口沿依赖排出最多 15 步的阅读路线。第三方包只进模块的 external，不算扇入扇出；解析不到的 import 逐条进清单，缓存坏了会降级重算。

## 04 它在全局里的位置

- 层：编排层（依赖深度第 2 层）
- 深度：1 · 扇入 / 扇出：2 / 2
- 路线：第 12 步（编排层 · 扇入 2 · 依赖深度第 2 层）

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

- corrupt 只描述缓存文件本身坏了：JSON 解析失败或 files 结构不对才算 corrupt 并全量重算；版本或抽取器不匹配是正常升级——丢掉旧缓存重新全量解析，corrupt 保持 false，不复用旧 map.json。cache.corrupt @ lib/map.js
- deep 合并必须复用已有分组而不是覆盖成新集合，否则后一个 root 会把前一个 root 的源弄丢；合并后模块 id 取字典序最小的源路径，sources 取并集。deepGroups @ lib/map.js
- 字符串里写 import 语句会被误当依赖；靠 maskCode 把字符串内容逐字符等长替换成空格（保留换行、长度不变，删字符会让后面偏移全错）再找关键字，specifier 从原文同偏移取回。maskCode @ lib/map.js
- .json/.css 这类真实存在但不是模块的资产既不建边也不进 unresolved，否则失败清单被噪声淹没——所以清单里没有第三种语义。asset @ lib/map.js
- 方向别搞反：downstream 是本模块 import 的模块（顺着依赖读的下一步），upstream 是依赖本模块的（入边），只含仓内模块，第三方包留在模块自己的 external 字段，两处口径必须一致。downstream @ lib/map.js
- 配置漂移必须可见：未知层名或未知模块在分层时直接抛错，不静默忽略；assign 的 key 可命中合并模块的 id 或它任一源路径。assignLayers @ lib/map.js
- 扇出为 0 不算「扇出前 10%」；纯环无入口时取扇出最大者兜底，环岛统一落在最深一层不冒充入口。scoreEntries @ lib/map.js
- Python 绝对 import 只看文本分不出本仓与第三方；本仓多个已知 .py 同名命中（同名文件多处存在，或 x.py 与 x/__init__.py 并存）就是歧义，记 unresolved 并列出候选，不猜一个。resolvePython @ lib/map.js
- 扇入扇出的单位是模块（模块粒度=源文件）不是文件：fanIn 数 upstream 模块个数、fanOut 数 downstream 模块个数，模块内部文件互引按自环丢掉，外部包一条都不计。fanIn/fanOut @ lib/map.js
- depth 是从入口（扇入 0）沿 downstream 的 BFS 最短跳数，0 起算；无入口的纯环取扇出最大者当唯一根，够不到的环岛记 maxDepth+1。分层用的 maxDepth 把环岛算进去，所以环岛落基础层、真正最深的可达模块反落中间层。topology @ lib/map.js
- 「最多 15 步」是路线里的模块个数上限（TOUR_MAX_STEPS），不是 15 条边或 15 段阅读，模块不够就少列不凑数。框架切片的「第 12 步」指路线里第 12 个模块，和 why 文案里的「依赖深度第 N 层」（depth+1）是两套编号；本模块自己也在路线里。TOUR_MAX_STEPS @ lib/map.js
- unresolved 清单只混两种语义：真解析不到（找不到对应文件、跳出仓库范围）与 Python 撞名歧义（reason 以「多个候选文件:」开头并列候选），看 reason 就能分开。unresolved @ lib/map.js

## 07 决策史

<!-- LORE_JOURNAL:START -->
暂无 journal 原子（跑 /lore:mine 补全）。
<!-- LORE_JOURNAL:END -->

## 08 本页用到的词

- `AI` —— 大模型：lore 用它生成术语、地图和页面正文
- `Python` —— 一门编程语言，lore 用它兜底静态服务并解析 Python 代码
