---
title: Home
summary: 五屏讲清这个项目：是什么 / 业务图 / 整体架构 / 为什么这么设计 / 怎么达成
last_updated: 2026-12-27
code_sha: 497ce9d
atoms: 623
commits: 601
---

# lore

> **首页介绍已过期**（变了：readme / version / modules） —— 跑 `lore home` 或点页面上的「现在刷新」。

## 1 这是什么

**把这些决策与架构知识沉淀成 git 内的活文档**

解决谁的什么痛点：代码会变，但「为什么这么做」总在流失——埋在 commit body、CHANGELOG、踩坑记录、和 agent 被压缩掉的上下文里。下次再碰这块代码，人和 agent 都得重头 grep、重读、重推理。

谁在用：开发者：维护这个仓库 / agent：读代码、建框架 / 读者：决策史、wiki

## 2 业务图

### 用户视角（谁 → 什么场景 → 得到什么）

1. **装到目标仓库** — init 搭 .lore/ 骨架、装 post-commit hook
2. **补上为什么** — note 记 decision 原子、agent 补 why
3. **合成 wiki** — sync plan：agent 读源码、写四段
4. **折页成册** — finalize 折 journal、生成 INDEX、manifest
5. **浏览器壳** — serve 起本地 server、浏览器壳给人看
6. **agent 检索** — ask 按关键词检索 wiki 页

### 数据视角（一条提交怎么变成一页）

1. **commit 触发** — post-commit hook 留一条 commit 骨架原子
2. **写 journal** — journal：append-only 原子、唯一耐久知识层
3. **算代码地图** — 代码算成地图：模块、依赖边、分层、阅读路线
4. **只写四段** — AI 只写四段：一句话、类比、30 秒、坑
5. **拼成 8 节** — 引擎拼成 8 个编号节
6. **人机共读** — 人读 wiki、agent 顺锚点下钻

## 3 整体架构

### 入口层（共 7 个模块 · 通常是发起命令、对外接口）

- [[lib/cli.js]] · 扇入 `0`
- [[lib/fingerprint.js]] · 扇入 `0`
- [[lib/hook.js]] · 扇入 `0`

### 编排层（共 50 个模块 · 通常是承载业务流程）

- [[lib/write.js]] · 扇入 `10`
- [[lib/config.js]] · 扇入 `9`
- [[lib/journal.js]] · 扇入 `9`

### 基础层（共 2 个模块 · 通常是可复用的底座）

- [[lib/init.js]] · 扇入 `2`
- [[lib/resident.js]] · 扇入 `1`

为什么这么分层：按依赖深度分——最浅的一层是入口（发起命令、对外接口），中间层承载业务流程，最深的一层是可复用的底座；层号小 = 离入口近。

### 路线（从哪读起：前 3 步足够建立全局印象）

1. [[lib/cli.js]] — 入口层 · 扇入 0 · 从这里顺着依赖读
2. [[lib/write.js]] — 编排层 · 扇入 10 · 依赖深度第 2 层
3. [[lib/journal.js]] — 编排层 · 扇入 9 · 依赖深度第 2 层
4. [[lib/syncstate.js]] — 编排层 · 扇入 7 · 依赖深度第 2 层
5. [[lib/backend.js]] — 编排层 · 扇入 6 · 依赖深度第 2 层
6. [[lib/confirm.js]] — 编排层 · 扇入 6 · 依赖深度第 2 层
7. [[lib/cost.js]] — 编排层 · 扇入 6 · 依赖深度第 2 层
8. [[lib/glossary.js]] — 编排层 · 扇入 5 · 依赖深度第 2 层
9. [[lib/mapload.js]] — 编排层 · 扇入 5 · 依赖深度第 2 层
10. [[lib/impact.js]] — 编排层 · 扇入 4 · 依赖深度第 2 层
11. [[lib/lint.js]] — 编排层 · 扇入 4 · 依赖深度第 2 层
12. [[lib/map.js]] — 编排层 · 扇入 4 · 依赖深度第 2 层
13. [[lib/sync.js]] — 编排层 · 扇入 4 · 依赖深度第 2 层
14. [[lib/coldreader.js]] — 编排层 · 扇入 2 · 依赖深度第 2 层
15. [[lib/docmap.js]] — 编排层 · 扇入 2 · 依赖深度第 2 层

## 4 为什么这么设计

- **跨仓搜索选同源转发路由，不开 CORS 头** — per-repo 形态下跳转根与 fetch 根混用，跨端口拉 manifest 被浏览器 CORS 静默拦死，且退化成按键级重试风暴。（serveCrossManifest @ server.js:110）
- **壳锚点两形态都收但区别渲染，理由取诚实而非覆盖率** — 实测全库 99 页剥掉代码块后仅 14 页有锚点（14%），放宽格式并不能让签名视觉普及。（renderAnchors @ site/shell.mjs:498）

合格决策只有 2 条（需要 why + 锚点）

## 5 怎么达成的

1. **扫描** — 程序读源码，抽出模块与依赖边（零 AI）。
2. **画地图** — 算深度 / 扇入扇出 / 分层 / 入口 / 阅读路线，写进 `map.json`。
3. **讲人话** — AI 只写每页四小段与首页两屏文案；其余由引擎组装。

### 统计数字

- 页面 `59`
- 模块 `59`
- 路线步数 `15`
- 术语 `35`

<!-- LORE_HOME_STATUS:START -->
## 状态

- 代码版本 `497ce9d` · 最后更新 `2026-12-27` · 模块 `59` · 依赖边 `172`
<!-- LORE_HOME_STATUS:END -->
