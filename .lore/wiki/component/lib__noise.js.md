---
title: lib/noise.js
summary: 给原子贴噪音标签：只降权，不改写不回填
last_updated: 2026-12-04
code_sha: b52fbe1
atoms: 2
commits: 2
module: lib/noise.js
layer: 1
layer_name: 编排层
tour_step: 15
---

# lib/noise.js

> 编排层 · 路线第 15 步 · 扇入 2 / 扇出 1

## 01 一句话

给原子贴噪音标签：只降权，不改写不回填

## 02 可以把它想成

**像给一箱积灰的旧卡片贴分级标签：全空白的贴红标，只混着灰的贴黄标，但一张卡片都不扔。**

这个比方在哪里不成立：标签只描述卡片现状，不替卡片写字——想让它干净只能重新写 why，那不是这一页能干的事。

## 03 30 秒看懂

lib/noise.js 给每条原子打噪音标签：why 剥掉 trailer 和生成器样板后为空算 high，只是混着算 low，重复的 title/why 也算噪音。纯函数、无 I/O、不读挂钟，同一组原子换顺序结论不变。判 trailer 复用 lib/fold.js 的 stripTrailers，保证渲染、写入、分类口径一致。批量接口返回与输入等长同序的结果，doctor 与 evidence 直接消费。

## 04 它在全局里的位置

- 层：编排层（第 2 层）
- 深度：2 · 扇入 / 扇出：2 / 1
- 路线：第 15 步（编排层 · 扇入 2 · 第 3 层）

| 关系 | 模块 | 说明 |
| --- | --- | --- |
| 它用谁 | `lib/fold.js` | 本模块 import 的模块（顺着依赖读的下一步） |
| 谁用它 | `lib/doctor.js` · `lib/evidence.js` | 依赖 / 触发本模块的模块（入边） |
| 同一层 | `lib/ask.js` · `lib/assemble.js` · `lib/atom.js` · `lib/backend.js` · `lib/config.js` · `lib/confirm.js` · `lib/cost.js` · `lib/doctor.js` · `lib/evidence.js` · `lib/fold.js` · `lib/glossary.js` · `lib/graph.js` · `lib/human.js` · `lib/init.js` · `lib/journal.js` · `lib/lint.js` · `lib/manifest.js` · `lib/map.js` · `lib/migrate.js` · `lib/mine.js` · `lib/note.js` · `lib/registry.js` · `lib/repos.js` · `lib/runner.js` · `lib/section.js` · `lib/serve.js` · `lib/source.js` · `lib/sync.js` · `lib/syncstate.js` · `lib/write.js` · `server.js` | 都属于「编排层」 |

## 05 入口与约定

- 源文件：`lib/noise.js`
- 解析：已抽取（js）
- 未解析的引用：无

## 06 坑与边界

- 生成器签名行同时命中模板与 trailer 两套正则，归属顺序反了会错标成 trailer-only @ lib/noise.js
- 模板口径放宽就会把 update README 这类真标题误伤成样板 @ lib/noise.js
- 近重复判定靠最少 token 数兜底，短文本只交给精确重复判定 @ lib/noise.js
- 原因码是 doctor 等下游消费的稳定契约，只能增不能改语义 @ lib/noise.js
- 改判 trailer 规则必须同步改 lib/fold.js，否则渲染与分类口径分叉 @ lib/fold.js

## 07 决策史

<!-- LORE_JOURNAL:START -->
- **feat(confirm,evidence,cli,doctor): ① 期 S3+S4 —— 确认闭环 + 证据账本** — S3（42/42）：lib/confirm.js（确认记录 kind:confirmation、有效状态派生、findAtom/confirmAtom/ (c8aadfd, 2026-09-09)
- **feat(journal,noise,doctor): ① 期 S1+S2 —— schema 接线生效 + 噪音分类器** — S1（74/74）：所有原子写入经 lib/atom.js 的 normalizeAtom 校验后落盘（lib/journal.js 统一入口）， (28def1e, 2026-09-09)
<!-- LORE_JOURNAL:END -->
