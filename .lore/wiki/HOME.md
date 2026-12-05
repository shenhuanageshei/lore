---
title: Home
summary: 从地图读起：这个仓库由哪几块组成、谁用谁、从哪读起
last_updated: 2026-12-05
code_sha: 22c60c9
atoms: 559
commits: 540
---

# lore

{{LORE_HOME_LEDE}}

<!-- LORE_HOME_STATUS:START -->
## 状态

- 代码版本 `22c60c9` · 最后更新 `2026-12-05` · 模块 `45` · 依赖边 `115`
<!-- LORE_HOME_STATUS:END -->

## 路线

按依赖顺序读；前 3 步足够建立全局印象。

1. [[lib/cli.js]] — 入口层 · 扇入 0 · 从这里顺着依赖读
2. [[lib/journal.js]] — 编排层 · 扇入 8 · 依赖深度第 2 层
3. [[lib/write.js]] — 编排层 · 扇入 7 · 依赖深度第 2 层
4. [[lib/cost.js]] — 编排层 · 扇入 6 · 依赖深度第 2 层
5. [[lib/backend.js]] — 编排层 · 扇入 5 · 依赖深度第 2 层
6. [[lib/syncstate.js]] — 编排层 · 扇入 5 · 依赖深度第 2 层
7. [[lib/confirm.js]] — 编排层 · 扇入 3 · 依赖深度第 2 层
8. [[lib/glossary.js]] — 编排层 · 扇入 3 · 依赖深度第 2 层
9. [[lib/lint.js]] — 编排层 · 扇入 3 · 依赖深度第 2 层
10. [[lib/coldreader.js]] — 编排层 · 扇入 2 · 依赖深度第 2 层
11. [[lib/doctor.js]] — 编排层 · 扇入 2 · 依赖深度第 2 层
12. [[lib/human.js]] — 编排层 · 扇入 2 · 依赖深度第 2 层
13. [[lib/map.js]] — 编排层 · 扇入 2 · 依赖深度第 2 层
14. [[lib/symbols.js]] — 编排层 · 扇入 2 · 依赖深度第 2 层
15. [[lib/evidence.js]] — 编排层 · 扇入 1 · 依赖深度第 2 层

## 三层模块

### 入口层（7）

- [[lib/cli.js]] · 入口分 `6`
- [[lib/docs.js]] · 入口分 `2`
- [[lib/fingerprint.js]] · 入口分 `2`
- [[lib/hook.js]] · 入口分 `2`
- [[lib/lorehook.js]] · 入口分 `2`
- [[lib/mcp.js]] · 入口分 `2`
- [[lib/portal.js]] · 入口分 `2`

### 编排层（36）

- [[server.js]] · 入口分 `5`
- [[lib/atom.js]] · 入口分 `2`
- [[lib/doctor.js]] · 入口分 `2`
- [[lib/evidence.js]] · 入口分 `2`
- [[lib/graph.js]] · 入口分 `2`
- [[lib/impact.js]] · 入口分 `2`
- [[lib/lint.js]] · 入口分 `2`
- [[lib/sync.js]] · 入口分 `2`
- [[lib/ask.js]] · 入口分 `1`
- [[lib/assemble.js]] · 入口分 `1`
- [[lib/backend.js]] · 入口分 `1`
- [[lib/coldreader.js]] · 入口分 `1`
- [[lib/config.js]] · 入口分 `1`
- [[lib/confirm.js]] · 入口分 `1`
- [[lib/cost.js]] · 入口分 `1`
- [[lib/fold.js]] · 入口分 `1`
- [[lib/glossary.js]] · 入口分 `1`
- [[lib/human.js]] · 入口分 `1`
- [[lib/init.js]] · 入口分 `1`
- [[lib/journal.js]] · 入口分 `1`
- [[lib/manifest.js]] · 入口分 `1`
- [[lib/map.js]] · 入口分 `1`
- [[lib/migrate.js]] · 入口分 `1`
- [[lib/mine.js]] · 入口分 `1`
- [[lib/noise.js]] · 入口分 `1`
- [[lib/note.js]] · 入口分 `1`
- [[lib/registry.js]] · 入口分 `1`
- [[lib/repos.js]] · 入口分 `1`
- [[lib/runner.js]] · 入口分 `1`
- [[lib/section.js]] · 入口分 `1`
- [[lib/serve.js]] · 入口分 `1`
- [[lib/source.js]] · 入口分 `1`
- [[lib/symbols.js]] · 入口分 `1`
- [[lib/syncstate.js]] · 入口分 `1`
- [[lib/terms.js]] · 入口分 `1`
- [[lib/write.js]] · 入口分 `1`

### 基础层（2）

- [[lib/home.js]] · 入口分 `2`
- [[lib/resident.js]] · 入口分 `1`

## 统计数字

- 模块 `45`
- 依赖边 `115`
- 入口 `45`
- 未解析 `0`
- 层 `3`
