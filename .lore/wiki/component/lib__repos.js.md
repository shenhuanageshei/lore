---
title: lib/repos.js
summary: 把本机各 lore 仓库登记进 ~/.lore/repos.json 的小账本
last_updated: 2026-12-04
code_sha: b52fbe1
atoms: 2
commits: 2
module: lib/repos.js
layer: 1
layer_name: 编排层
tour_step: 0
---

# lib/repos.js

> 编排层 · 不在路线里 · 扇入 2 / 扇出 0

## 01 一句话

把本机各 lore 仓库登记进 ~/.lore/repos.json 的小账本

## 02 可以把它想成

**像门房的名录本：每个仓库来登记一张卡，卡上写名字和它家的地址；地址拆了就把卡作废。**

这个比方在哪里不成立：卡片本身不验证仓库是否还活着；真实校验发生在读出那一刻——现场核对 loreDir 还在不在，目录没了的条目当场作废。

## 03 30 秒看懂

lib/repos.js 管一份全局账本 ~/.lore/repos.json：登记本机每个 lore 仓库，让 portal 能发现它们。listRepos 读文件时顺手丢掉 loreDir 已不存在的条目，算自愈；registerRepo 登记当前仓库，名字取仓库根目录名，同地址幂等、同名不同地址加 -2 后缀。路径先归一成正斜杠再比对，避免 Windows 下重复登记。全是纯函数，路径靠参数注入，测试好写。

## 04 它在全局里的位置

- 层：编排层（第 2 层）
- 深度：1 · 扇入 / 扇出：2 / 0
- 路线：不在路线里

| 关系 | 模块 | 说明 |
| --- | --- | --- |
| 它用谁 | 无 | 本模块 import 的模块（顺着依赖读的下一步） |
| 谁用它 | `fs` · `lib/init.js` · `lib/portal.js` · `os` · `path` | 依赖 / 触发本模块的模块（入边） |
| 同一层 | `lib/ask.js` · `lib/assemble.js` · `lib/atom.js` · `lib/backend.js` · `lib/config.js` · `lib/confirm.js` · `lib/cost.js` · `lib/doctor.js` · `lib/evidence.js` · `lib/fold.js` · `lib/glossary.js` · `lib/graph.js` · `lib/human.js` · `lib/init.js` · `lib/journal.js` · `lib/lint.js` · `lib/manifest.js` · `lib/map.js` · `lib/migrate.js` · `lib/mine.js` · `lib/noise.js` · `lib/note.js` · `lib/registry.js` · `lib/runner.js` · `lib/section.js` · `lib/serve.js` · `lib/source.js` · `lib/sync.js` · `lib/syncstate.js` · `lib/write.js` · `server.js` | 都属于「编排层」 |

## 05 入口与约定

- 源文件：`lib/repos.js`
- 解析：已抽取（js）
- 未解析的引用：无

## 06 坑与边界

- Windows 上 path.join 产出反斜杠，和既有正斜杠条目字符串不相等，同一仓库会被重复登记成 -2，得两边都归一化再比对 @ lib/repos.js
- 同名不同目录会自动加 -2、-3 后缀，登记名和仓库目录名对不上时别按名字反查 @ lib/repos.js
- read 用 try/catch 吞掉 JSON 解析异常，repos.json 损坏时静默变成空列表而不是报错 @ lib/repos.js

## 07 决策史

<!-- LORE_JOURNAL:START -->
- **fix(repos): registerRepo normalizes path separators to dedupe on Windows** — Windows path.join yields a backslash loreDir; the old string-equality dedup (66e6fc4, 2026-06-14)
- **feat(repos): ~/.lore/repos.json repo registry for portal discovery** (6a45fe5, 2026-06-07)
<!-- LORE_JOURNAL:END -->
