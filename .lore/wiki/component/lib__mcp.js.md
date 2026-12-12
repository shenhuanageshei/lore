---
title: lib/mcp.js
summary: 逐行读 stdin 的 JSON-RPC 服务，把五个工具接给 AI
last_updated: 2026-12-12
code_sha: b52fbe1
atoms: 5
commits: 5
map_fp: 67c347b92de1f8cad8b381986fd7301558f42d0e50ecd967efcbbce9c828dbb7
glossary_fp: 2224e30b3559f2131c130583eb13a53efc7f2bab5f4d1d9f3862b22ef37ce372
module: lib/mcp.js
layer: 0
layer_name: 入口层
tour_step: 0
---

# lib/mcp.js

> 入口层 · 不在路线里 · 扇入 0 / 扇出 1

## 01 一句话

逐行读 stdin 的 JSON-RPC 服务，把五个工具接给 AI

## 02 可以把它想成

**像银行柜员：stdin 每吐一行 JSON 就当一张委托单，办完回一行回执；柜员自己不查账，账本交给 map.json、glossary.json 和 manifest.json。**

这个比方在哪里不成立：类比在两处破：一是坏行被静默丢弃——柜员不该把写错的单子当没看见；二是 lore_page 直接读 wiki 目录里的 md——柜员其实能进到柜台后面的库房，不只是翻账本。

## 03 30 秒看懂

lib/mcp.js 用 node:readline 逐行读 stdin，每行当一条 JSON-RPC 2.0 消息：initialize 握手、tools/list 报出五个 lore 工具、tools/call 执行后把结果包成 text 段。数据全部现读 .lore/ 下的 map.json、glossary.json 和 wiki/.manifest.json，所以写完提交不用重启服务。检索与切节外包给 lib/ask.js、lib/graph.js、lib/section.js，它自己只管协议、参数和路径越界。

## 04 它在全局里的位置

- 层：入口层（依赖深度第 1 层）
- 深度：0 · 扇入 / 扇出：0 / 1
- 路线：不在路线里

| 关系 | 模块 | 说明 |
| --- | --- | --- |
| 它用谁 | `lib/payloads.js` | 本模块 import 的模块（顺着依赖读的下一步） |
| 谁用它 | 无 | 依赖本模块的模块（入边） |
| 它用到的外部包 | `fs` · `path` · `readline` · `url` | 本模块 import 的外部包（不计入扇入 / 扇出） |

## 05 入口与约定

- 源文件：`lib/mcp.js`
- 解析：已抽取（js）
- 对外出口：`hintForSources`（共 1 个）
- 符号规模：函数 2 · 常量 4 · 共 6 个符号
- 入口分：2（一层深；扇入后 25%）
- 外部依赖：`fs` · `path` · `readline` · `url`（共 4 个）
- 未解析的引用：无

## 06 坑与边界

- loreDir 用 process.cwd() 拼 .lore/，从别的目录启动 MCP 时所有工具只返回 notice —— loreDir @ lib/mcp.js
- map.json / glossary.json / .manifest.json 都用不带兜底的 JSON.parse 读，文件写坏会直接抛异常给调用方 —— readJsonIf @ lib/mcp.js
- tools/call 的异常被包成 isError 文本塞进 result，而不是 JSON-RPC error 字段，客户端走不到错误分支 —— handle @ lib/mcp.js
- JSON.parse 失败的行被静默丢弃，既不回复也不报错，排查时看不到任何线索 —— rl.on @ lib/mcp.js
- 页面 path 只校验没逃出 wiki 目录，目录内任意 md 都能被 id 读到 —— safePageAbs @ lib/mcp.js
- section 参数优先于 view='agent'，两者同时传时 agent 精简视图被跳过 —— toolPage @ lib/mcp.js
- 进程结束靠 readline 自然 EOF，不能改用 process.exit(0)，否则未 flush 的回复会被截断 —— rl @ lib/mcp.js

## 07 决策史

<!-- LORE_JOURNAL:START -->
- **feat(ask/mcp): theme-deep children carry parent/kind metadata in search results** (0ea9456, 2026-08-06)
- **feat(section,mcp): agent view strips decision-history materialization — read thick pages without burning journal** — R1 of the benchmark cost more via wiki (102k>83k) because agentView kept (c2a3bd1, 2026-06-13)
- **feat(resident,mcp): fresh-clone guidance — wiki not in git, run /lore:sync first** (12644c3, 2026-06-11)
- **feat(mcp): trigger-word descriptions, lore_page view=agent/section, lore_ask section slices** (eb00d0f, 2026-06-11)
- **feat(mcp): zero-dep stdio MCP server — lore_ask/page/neighbors** (d3c3f90, 2026-06-07)
<!-- LORE_JOURNAL:END -->

## 08 本页用到的词

- `AI` —— 大模型：lore 用它生成术语、地图和页面正文
