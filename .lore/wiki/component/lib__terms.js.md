---
title: lib/terms.js
summary: 从 wiki 页面里挖术语候选，纯函数、零 AI。
last_updated: 2026-12-12
code_sha: b52fbe1
atoms: 0
commits: 0
map_fp: 31b1c4b56be75c8c0f4b24c75efab0abc5023b0b0de856d23d5f5c0e99b67453
glossary_fp: 2224e30b3559f2131c130583eb13a53efc7f2bab5f4d1d9f3862b22ef37ce372
module: lib/terms.js
layer: 1
layer_name: 编排层
tour_step: 0
---

# lib/terms.js

> 编排层 · 不在路线里 · 扇入 1 / 扇出 0

## 01 一句话

从 wiki 页面里挖术语候选，纯函数、零 AI。

## 02 可以把它想成

**像给一堆笔记做词频普查：翻遍所有页，统计哪些词被反复提起，再把「代码」「文件」这类废话和路径、关键字从名单里划掉。**

这个比方在哪里不成立：它只数次数不辨含义，跨页重名的普通词也可能混进候选；真正的解释得等 P3 由人补上。

## 03 30 秒看懂

它是一个纯函数：喂进地图、页面正文和配置键名，吐出术语候选列表。三种来源——反引号里的词、跨页重复出现的标识符、配置键——按 config > backtick > symbol 定优先级。关键字表、通用词表、路径形状的词被滤掉，只有在两页以上出现过的才算候选。地图里的模块名被当作合法标识符，小写英文模块名也能收录。页面开头的 frontmatter 与围栏代码块先剥掉，免得示例代码里的名字冒充术语出现。纯计算，不读盘不看时钟，同样输入永远同样输出。

## 04 它在全局里的位置

- 层：编排层（依赖深度第 2 层）
- 深度：2 · 扇入 / 扇出：1 / 0
- 路线：不在路线里

| 关系 | 模块 | 说明 |
| --- | --- | --- |
| 它用谁 | 无 | 本模块 import 的模块（顺着依赖读的下一步） |
| 谁用它 | `lib/glossary.js` | 依赖本模块的模块（入边） |

## 05 入口与约定

- 源文件：`lib/terms.js`
- 解析：已抽取（js）
- 对外出口：`collectTermCandidates`（共 1 个）
- 符号规模：函数 12 · 常量 5 · 共 17 个符号
- 入口分：1（一层深）
- 外部依赖：无
- 未解析的引用：无

## 06 坑与边界

- 只算出现次数不算含义：跨页重复的普通词也可能被收进来，真解释得等 P3 人写 plain @ collectTermCandidates @ lib/terms.js
- 单页只出现一次的专有名词会被整条丢掉，因为候选必须跨至少两页 @ appearsIn @ lib/terms.js
- config 键优先级最高，页面里只要含该键，来源标签就被盖成 config，看不出它原本是反引号还是标识符 @ SOURCE_PRIORITY @ lib/terms.js
- 围栏代码块与 frontmatter 里的示例标识符不算术语出现，词频统计只认正文 @ stripNoise @ lib/terms.js
- symbol 来源下纯小写词会被拒，只有出现在地图模块名里的才放行，改模块名会连带改候选 @ mapTerms @ lib/terms.js
- 词边界匹配不走正则、不做转义，所以含特殊字符的词不会被正则炸掉，但也不会拆成子串匹配 @ textContains @ lib/terms.js

## 07 决策史

<!-- LORE_JOURNAL:START -->
暂无 journal 原子（跑 /lore:mine 补全）。
<!-- LORE_JOURNAL:END -->

## 08 本页用到的词

- `AI` —— 大模型：lore 用它生成术语、地图和页面正文
