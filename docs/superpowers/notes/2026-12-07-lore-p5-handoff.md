# lore 交接说明（2026-12-07，P5 中途）

> 一句话：v1.0.0 之后又落地了**三件大事**——① 符号级反查（`symbol`/`refs`）、② 影响面/上下文/全仓骨架（`impact`/`context`/`overview`，地图升 v3 带行数）、③ **首页从「数字仪表盘」改成「五屏讲故事」**，并补上了**失败按根因三档**的重试保护。

## 1. 现在能做什么（都是实测过的）

```bash
# 首页：五屏讲故事（是什么 / 业务图 / 架构 / 为什么这么设计 / 怎么达成）
node lib/cli.js home .lore          # 生成首页 AI 段（约 20 秒，需先配写手：LORE_MCODE_BIN 或 .lore/.state/sync.json）
node lib/sync.js finalize .lore     # 默认零 AI：只重新渲染 + 检测首页是否过期（毫秒级）

# 符号级反查（t-30，地图 v2 起）
node lib/cli.js symbol buildSymbolIndex   # 谁定义 / 谁 import / 谁调用
node lib/cli.js refs parseSegments        # 反向：谁在用它

# 影响面 / 上下文 / 全仓骨架（t-28，地图 v3 起）
node lib/cli.js impact lib/atom.js --depth 2   # 改它会波及谁（多跳，标第几跳）
node lib/cli.js context lib/hook.js            # 层 / 行数 / 上下游 / 页面是否存在
node lib/cli.js overview                       # 枢纽模块 + 模块级互相依赖（2 环）
```

浏览器：`node lib/serve.js start --lore .lore --port 7821 --node` → http://127.0.0.1:7821/site/

## 2. 这一批交付了什么

| 能力 | 入口 | 关键实现 | 设计出处 |
|---|---|---|---|
| 符号反查 | `lore symbol` / `lore refs` | `lib/symbols.js`；地图 v2 带 `symbols`/`exports`/`imports`/`calls` | 计划 §7.1 |
| 影响面 / 上下文 / 骨架 | `lore impact` / `lore context` / `lore overview` | `lib/impact.js` 纯函数；地图 v3 带 `modules[].loc` | 计划 §7.2 |
| 首页五屏 | `lore home` / 页面「现在刷新」 | `lib/homeseg.js`（schema/缓存/防编造）+ `lib/home.js`（五屏模型）+ `site/shell.mjs` | 计划 §7.3 |
| 失败按根因三档 | 自动档 / 页面「需要人工处理」 | `lib/failures.js`：结构性首败即停、偶发 1h→6h→停、缺术语自愈 | 计划 §7.4 |
| 首页新鲜度 | finalize 自动检测 | `.home.json` 的 `materialHash`/`stale`/`staleReason`；生成走 `lore home`、`POST /api/home/refresh` 或自动档 | 计划 §7.3 |
| 第三套强调色 | 设置页 / `?accent=teal` | 青绿 `#2DD4BF`（深）/ `#0F766E`（浅） | 规格 §12.1 |
| 冷读者判红门槛 | 冷读者小测 | `confusing ≥ 3` 条才判红（owner 裁决） | 规格 §2.1/§9/§10 |

## 3. 当前读数（可复核）

| 项 | 数值 | 怎么复核 |
|---|---|---|
| 模块 / 依赖边 / 路线步 | 45 / 115 / 15 | `node -e "const m=require('./.lore/map.json');console.log(m.modules.length, m.edges.length, m.tour.length)"` |
| 地图版本 | v3（含 `loc`） | `node -e "console.log(require('./.lore/map.json').version)"` |
| wiki 页数 | 45（缺页 0） | `node lib/cli.js lint .lore` |
| 术语 | 35 条 | `/api/glossary` 或 `.lore/glossary.json` |
| 全量测试 | 995 项 / 993 过 | `node --test` |
| 2 条红灯 | 既存自指金丝雀：仓库没装 post-commit hook / capture-rate 2% | 同上，见 CHANGELOG「已知」 |

## 4. 踩过的坑（下一个人别再踩）

1. **中文防编造校验不能按「整句当词」查**：中文没有空格，一整句会变成一个“词”，永远命不中语料 → 中文首页 100% 生成不出来。现算法：拉丁/代码词严格逐字查；中文用「语料 2–6 字 n-gram + 贪心最长匹配」算未覆盖率，>12% 才判失败。
2. **缓存键绝不能用会变的东西**：早稿用 `map.json` 的 `generated.sha`（每次提交都变）当首页缓存键 → 每次提交都触发 AI。现键 = README 正文 + 描述 + 版本 + 层名 + 模块数 + 决策标题。
3. **失败记录不带「前提指纹」会永久卡死**：页面 key 改为 `page:<模块>:<源码内容哈希>`，首页 key 改为 `home:<材料哈希>`——前提变了就换 key 重新计数；否则用户按建议改了代码/补了 README，系统还在「已停止自动重试」。
4. **页面服务读的是 `.lore/site/` 的拷贝**：改了仓库 `site/` 必须重启 `lore serve` 才生效（否则「代码改了页面没变」）。
5. **AI 生成需要写手可用**：`LORE_MCODE_BIN` 指向 mcode，或在 `.lore/.state/sync.json` 配 `backend`；否则 `lore home` 会明确报 `no enabled writer backend available`（不是静默失败）。

## 5. 已知未尽事项

- 计划 §7.5 两条 deferred：`HOME.md` 的「页面数」语义（按模块数兜底 vs 实际 md 文件数）、自动档一轮里 `planSync` 算两遍（接口改动）。
- 2 条 doctor 自指金丝雀（装 hook + 恢复捕获即转绿，属环境事实）。
- 本批只在本地提交，**推远端由 owner 决定**；打 tag 前需先验证。

## 6. 下一步（P5 剩六条）

| 顺位 | 能力 | 账本 |
|---|---|---|
| 下一顺位 | 测试↔代码边（改这段代码会挂哪些测试，直接/间接分开） | t-33 |
| 之后 | 文档↔代码边（复用 docs 轴，不重复扫盘） | t-31 |
| | 输出预算 / 降级 | t-34 |
| | `lore_graph` 宿主适配（只读工具，缺失恰一行 warn） | t-29 |
| | 被动提醒注入 + read-state | t-32 |
| | 插画库（12–16 张 SVG） | t-35 |
