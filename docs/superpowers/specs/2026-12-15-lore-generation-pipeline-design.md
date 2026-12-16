# lore 生成流水线 / 分批写页 / 峰谷时段 / 面板重设计（设计）

> 需求文档：`docs/superpowers/specs/2026-12-15-lore-generation-pipeline-requirements.md`
> 状态：设计修订版 v2.1（2026-12-15 按评审意见 1–13 与 owner 四条裁决修订；2026-12-16 实施后按 owner 实测反馈调整 UI 布局：流水线改按需抽屉/设置页）。
> 相关既有设计：`docs/superpowers/specs/2026-12-04-lore-wiki-redesign-design.md`（壳/页面设计）、`docs/superpowers/plans/2026-12-04-lore-wiki-redesign.md`（实施计划 §7.33 面板、§7.44 plan --out）。

## 实施后修订（2026-12-16，owner 实测反馈）：主页让位

- **背景**：流水线首版上线后，owner 截图反馈「明明有主页面，非得在主页上方又加一堆按钮和设置，主页都被挤到下面去了」。
- **根因**：插件面板把流水线卡片 `pipelineCard` 作为根 flex 容器的普通子节点放在 `toolbar` 与 `body(iframe)` 之间（`plugin/dsh/lib/client.js`）；步骤展开时卡片可占满首屏大半。网页壳 `renderHome` 又在主页正文顶部重复插入一张同样的卡片（`site/index.html`）。
- **决策**：**主页是主体，生成控制台按需出现**。插件顶栏保持单行（仓库/状态/进度开关/主按钮/⋯）；流水线详情默认收起，只在点击顶栏进度开关时以绝对定位抽屉覆盖在 iframe 之上，不参与文档流。网页壳主页移除流水线卡片与轮询，卡片收到「设置」页顶部；设置页才轮询。
- **非目标**：不改流水线引擎、API、步骤语义与设置页生成时段编辑；不改 `⋯` 菜单 7 项。
- **验收**：插件默认渲染无 `data-lore-pipeline` / `data-step` 节点且 iframe 存在；点开关出现 `position:absolute` 的 `data-lore-pipeline-drawer`，点「收起」或遮罩关闭；状态过期在顶栏开关文案可见。网页主页切片不含 `home-pipeline` / `pipeline-card` / `startPipelinePolling`；设置页含 `#pipeline-section` 并启动轮询。

## 0. 评审修订记录（2026-12-15，对应设计评审 13 条）

| # | 级别 | 处理 |
|---|---|---|
| 1 | 🔴 | 「让写手回答」落点写入 §2.7 与验收 §4.7：wiki 网页「问一句」面板原样保留；插件面板「⋯」菜单新增「问一句（让写手回答）」（owner 裁决）。 |
| 2 | 🔴 | 「计划」确立为**独立零 AI 步骤**（owner 裁决）：§2.3 判定顺序、stage 枚举、验收 §4.2 三处统一为 glossary 后必跑 plan。 |
| 3 | 🔴 | 「跳过」语义补齐：§2.3 定义 skipped 抑制重选与复位条件（owner 裁决）；§2.4 新增 `POST /api/pipeline/skip` 与 `rerun` 参数；验收 §4.2 增加用例。 |
| 4 | 🔴 | 崩溃恢复：§2.1 增加「启动或首次读取时把本进程无活动任务的 `running` 批次改为 `interrupted`」；验收 §4.2 增加用例。 |
| 5 | 🟡 | §2.1 schema 增 `running` 步骤状态与 `interrupted` 批次状态；§2.7 说明 AI 单步「进行中」显示。 |
| 6 | 🟡 | §2.1 写明 glossary 调用口径（每批 ≤3 词一次调用）与后台任务模型；§2.1 预算规则写明中途触顶的收尾与部分结果保留。 |
| 7 | 🟡 | §2.1 写页重试口径：沿用 `writePage` 每页最多重试 1 次、每次调用都计数；成功（含重试后）清零连续失败、最终失败 +1。验收 §4.3 用例按实际口径修正。 |
| 8 | 🟡 | §2.1 闸门写为 `dailyCap > 0 && calls >= dailyCap`；验收 §4.5 加 `dailyCap=0` 不被拦。 |
| 9 | 🟡 | §2.1 时区限定：本版只支持 `Asia/Shanghai`，PUT 其它值 → 400 人话错误（不静默）。 |
| 10 | 🟡 | §2.1 给出内置默认节假日日期数组（2026/2027，来源国务院办公厅通知，已核对原文）；说明周末一律闲时（含调休补班周末，按官方字面不特别处理）。 |
| 11 | 🔵 | `planSync` 已核实为纯读（§2.1 注明）；1.5s 轮询安全。 |
| 12 | 🔵 | 主按钮文案从 `batch.pages` 取数（§2.7、验收 §4.6）。 |
| 13 | 🔵 | 引用路径已核对存在并统一（文首）。 |

## 1. 问题与现状

- 从零到一个仓库的 wiki 需要：`lore init` → `lore map` → `lore glossary` → `sync plan` → `sync write` → `sync finalize` → `lore home`；目前只能逐个命令跑，面板只有「写页 / 跑写手 / 刷新 stale」等零散按钮，出错时顶部一条大红条（截图见的 256 KiB 截断错误就是一例）。
- 大仓（mal-analyze-cli：763 个待写页）一次写完= 763 次写手调用，花钱且不可控；且没有「峰时/闲时」限制，自动档可能在高峰（价格 2 倍）连续烧调用。
- 模块：引擎 `lib/sync.js`、`lib/cli.js`、`lib/runner.js`、`server.js`；插件 `plugin/dsh/lib/panel-route.mjs`、`index.mjs`、`client.js`；壳 `site/shell.mjs`、`site/index.html`。

## 2. 方案总览

### 2.1 新增两个引擎模块

#### `lib/schedule.js`（峰谷判断，纯函数）
- `isOffPeak(now, schedule)` / `nextOffPeakAt(now, schedule)` / `resolveSchedule(config, writer)`。
- 输入：`{ writer, peak: [{ days:[1..7], start:'HH:MM', end:'HH:MM' }], timezone:'Asia/Shanghai', holidays: ['YYYY-MM-DD', …] }`。
- 规则：
  1. **周六、周日**（本地日历日）全天为闲时——按官方字面「其余时段，包括周末及中国法定节假日全天均为空闲时段」，**调休补班的周六/周日也按周末算闲时**，不做特殊处理。
  2. **法定节假日日期**（在 `holidays` 表中）全天为闲时。
  3. 其余日期：在 `peak` 任一段 `[start, end)` 内为峰时，否则闲时。
  - 本版只支持同日时间段（`start < end`），跨夜段**不支持**（PUT 校验拒绝 `start >= end`）。
- **时区**：本版只支持 `Asia/Shanghai`（UTC+8 无夏令时）。配置里 `timezone` 只接受 `'Asia/Shanghai'`；PUT 其它值 → 400 人话错误，**不静默当北京时间**。
- 默认值（无配置文件/字段缺省时）：
  - `dsh` → DeepSeek 官方模板：`peak = [{days:[1,2,3,4,5], start:'09:00', end:'12:00'}, {days:[1,2,3,4,5], start:'14:00', end:'18:00'}]`；timezone `Asia/Shanghai`。
  - `mcode` → 无峰时段（全天闲时）。
- **内置默认中国法定节假日（放假日期，2026 与 2027；来源：国务院办公厅通知，已核对 gov.cn 原文）**，落在 `lib/schedule.js` 常量 `DEFAULT_CN_HOLIDAYS`：
  - 2026：`01-01..01-03`（元旦）、`02-15..02-23`（春节）、`04-04..04-06`（清明）、`05-01..05-05`（劳动节）、`06-19..06-21`（端午）、`09-25..09-27`（中秋）、`10-01..10-07`（国庆）
  - 2027：`01-01..01-03`（元旦）、`02-05..02-13`（春节）、`04-03..04-05`（清明）、`05-01..05-05`（劳动节）、`06-09`（端午）、`09-15`（中秋）、`10-01..10-07`（国庆）
  - 展开成完整 `YYYY-MM-DD` 数组（例：2026-01-01、2026-01-02、…、2027-10-07）。用户可在设置里增删，存在 `.lore/.state/schedule.json` 的 `holidays` 里。
- 测试：边界（09:00:00 峰 / 11:59:59 峰 / 12:00:00 闲 / 14:00:00 峰 / 17:59:59 峰 / 18:00:00 闲）、周末（含 2026-02-28 调休上班的周六仍闲）、节假日（如 2026-10-01 闲、2026-02-17 闲）、默认 mcode 全天闲、`nextOffPeakAt`：周一 10:00 → 当日 12:00；周一 16:00 → 18:00；周五 17:00 → 当日 18:00；PUT 非法 timezone / `start>=end` / 非法日期 → 400。

#### `lib/pipeline.js`（流水线状态机 + 批次执行）
- 状态文件 `.lore/.state/pipeline.json`（原子写 tmp+rename）：
  ```json
  {
    "version": 1,
    "stage": "map|glossary|plan|write|finalize|home|done",
    "steps": { "map": { "status": "todo|running|done|failed|skipped|interrupted", "at": "ISO", "summary": "…", "error": "…" }, … },
    "batch": { "id": "…", "kind": "write|glossary|home", "status": "running|done|stopped|interrupted|failed", "startedAt": "…", "pages": ["…"], "done": 3, "failed": 1, "calls": 7, "consecutiveFailed": 0, "stopRequested": false, "stopReason": "…" },
    "counters": { "day": "2026-12-15", "calls": 12 }
  }
  ```
  - 步骤状态：`todo`（未开始）/ `running`（进行中）/ `done`（完成）/ `failed`（失败）/ `skipped`（跳过）；批次被中断时步骤状态可置 `interrupted`（= 失败但原因已知可重试）。
  - `running` 由执行器在启动一个步骤时写入、结束时改回 done/failed；服务重启后若发现 `steps.*.status === 'running'` 或 `batch.status === 'running'` 而本进程没有对应的活动任务 → 见下「崩溃恢复」。
- **崩溃恢复**：**服务启动初始化时做一次（`recoverOnce()`），且只在启动时做**；`pipelineStatus` 与 `GET /api/pipeline` 永远纯只读不写盘。启动检查 `batch.status === 'running'`（或任一步骤 `status === 'running'`）且当前进程没有该批的活动任务 → 原子写回 `batch.status = 'interrupted'`、`stopReason = 'server-restarted'`，并把对应步骤 `steps[batch.kind].status` 从 `running` 改为 `failed`（error 写「服务重启，批次中断」）；之后允许开新批（单飞只看本进程的活动任务 + 磁盘状态，二者一致后不再 `busy`）。测试：预置 `running` 文件 + 无活动任务 → 首次读变 `interrupted` → `step write` 可开新批。
- `pipelineStatus(loreDir, { writer, now })`：只读视图（**零副作用**——`planSync` 已核实纯读不写盘（`lib/sync.js:253-375` 内无任何 write/mkdir/rename）；轮询每 1.5s 安全）。返回：六步状态、当前步骤、worklist 总数/ai 数（`planSync` 的 worklist）、批次进度、今日调用、闲/峰、下一闲时时刻、配置摘要。**注意**：`pipelineStatus` 本身不写盘；崩溃恢复写在 server 启动/进程首次访问时单独做一次。
- `nextStepOf(loreDir)`：按 2.3 顺序判定第一个候选步骤；候选步骤若 `status === 'skipped'` 则**越过**它继续判定下一步。
- **跳过语义（owner 裁决）**：`POST /api/pipeline/skip {step}` 把该步置 `skipped`；`nextStepOf` 越过它直到：① 用户对该步显式 `POST /api/pipeline/step {step, rerun:true}`（先把 status 重置 `todo` 再执行）；② 相关输入变化（map.json 变化 → 复位 map/plan/skipped；glossary 变化 → 复位 plan/write；git HEAD 变化 / worklist 变化 → 复位 write/finalize）。复位检测按文件 mtime/hash 或 `planSync` 的指纹字段实现，复位的步写回 `todo`。
- `runStep(loreDir, { step?, force?, rerun?, writer?, now? })`：
  - `map` → `runMap({ repoRoot, loreDir })`（零 AI）。
  - `glossary` → `lib/glossary.js` 的生成入口：**每批 ≤3 个词一次写手调用**（`DEFAULT_FILL_BATCH_SIZE=3`，`--max` 可调），逐批执行；AI 步骤，**走后台任务**（同写页模型），每批调用计数。
  - `plan` → `planSync(loreDir, …)`（纯读，零 AI），返回 worklist 计数。
  - `write` → **一次批次**：取 `planSync` 的 ai worklist 前 N 个，逐页调用现有写页入口（`writeSync` 的按页路径），每页成功后更新计数；到 `pagesPerBatch`、`maxCallsPerBatch`、`consecutiveFailures`、`stopRequested` 任一条件即停。
  - `finalize` → `finalizeSync(loreDir, now)`（零 AI）。
  - `home` → `refreshHome(loreDir, { manual: true, now })`（AI，1 次调用；若触发两段式改写则 2 次，均计数）；失败走既有防编造/回退并返回原因。
- **后台任务模型（三类 AI 步骤统一）**：写页 / 术语表 / 首页都可能耗时数十秒到数分钟；`server.js` 用一次进程内活动任务表（Map repo → {kind, promise, abort?}）执行，状态实时写 `pipeline.json`（每页/每批后原子写）。API 立即返回 `{ok:true, started:true}`；前端轮询 `GET /api/pipeline`。同一仓同一时间只允许一个活动任务（重复请求返回 `{ok:false, reason:'busy'}`，`busy` 仅在**本进程确有活动任务**时返回；磁盘残留由崩溃恢复处理）。`POST /api/pipeline/stop` 置 `stopRequested`，当前页/当前批完成后停。
- **预算与时段闸（AI 动作：glossary/write/home）**：
  - 峰时（`!isOffPeak(now, schedule)`）且 `force !== true` → 不开始，返回 `{ok:false, reason:'peak', nextOffPeakAt, message}`（HTTP 200，人话）；`force:true`（UI 弹过确认）→ 允许。
  - 每批调用上限：`calls >= maxCallsPerBatch` → 停批，reason='batch-calls'（**硬上限，force 不覆盖**）。
  -  dailyCap：`dailyCap > 0 && (day 为今天) && counters.calls >= dailyCap` → 不开始/中途停，reason='daily-cap'；`dailyCap === 0` 表示不限（条件永远不成立）。`force:true` 可越过每日上限（一次性授权本次步骤/批次），批次 cap 不可越过。
  - **中途触顶**：在 glossary/home 进行中触达 dailyCap 或被迫峰时开跑时，**当前正在进行的调用/批次完成后停止**，已完成结果保留（术语表已写的词保留，写页已写的页保留），state 记 `stopped` + `stopReason`；不丢已付费结果。
  - 计数：每次真实写手调用 +1（含失败、含重试、含两段式的第二次）；按本地日历日（Asia/Shanghai 的日期）重置。
- **写页重试口径（评审 #7）**：沿用 `lib/write.js writePage` 现行行为——每页最多重试 **1 次**（仅「可重试的 schema/校验失败」；其它错误直接失败）。**每次真实调用都计数**（第一次失败的尝试 + 重试 + 成功那次）。页最终成功（含重试后）→ `done++`、`consecutiveFailed = 0`；页最终失败 → `failed++`、`consecutiveFailed++`。因此「第 1 页第一次失败、重试后成功」→ `calls=2`，不触发连续失败。
- **glossary 调用口径（评审 #6）**：用现有 `lib/glossary.js` 的批量入口——每批 ≤3 个词 = 1 次写手调用；调用次数 ≈ 批次数，**若单批遇到非法 JSON 现有逻辑会重试一次，那次也计入 calls**（与写页口径同）；超上限或失败时按 2.1 的「中途触顶」保留已完成的词。
- **配置 `.lore/.state/schedule.json`**：
  ```json
  { "version": 1,
    "writers": { "dsh": { "peak": [{ "days": [1,2,3,4,5], "start": "09:00", "end": "12:00" }, { "days": [1,2,3,4,5], "start": "14:00", "end": "18:00" }], "timezone": "Asia/Shanghai" },
                  "mcode": { "peak": [], "timezone": "Asia/Shanghai" } },
    "holidays": ["2026-01-01", …],
    "batch": { "pages": 5, "maxCalls": 12, "consecutiveFailures": 2, "dailyCap": 60 } }
  ```
  - 缺文件/缺字段 → 用 §2.1 默认。PUT 校验：`timezone` 仅 `Asia/Shanghai`；`start < end`；`days` 为 1..7 非空整数数组；`holidays` 为 `YYYY-MM-DD` 且合法日期；`batch.pages`/`maxCalls` 为 ≥1 整数、`consecutiveFailures` ≥1、`dailyCap` ≥0。非法 → 400 + 人话（逐条）。

### 2.2 自动档集成（`lib/runner.js` / `server.js` ticker）
- `shouldRunAuto` 增加闸：当前写手若非闲时 → 不触发（不消耗额度），界面显示「等待闲时 HH:MM」；到点后的下一次 tick 再评估。
- 自动档的写页改为**每次一批**（`batch.pages` 页）；批末停，等下一次 tick/冷却再下一批。
- 自动档触发的 glossary / home 同样受峰谷与预算闸；现有 auto 冷却、预算、失败退避逻辑保持。
- 峰时中正在跑的自动批次：当前页完成后停（同 `/stop` 语义），reason='peak'。

### 2.3 步骤顺序与判定
1. 无 `.lore/map.json` 或 map 为空 → `map`。
2. `glossary` 步骤未完成（`steps.glossary.status !== 'done'`）且术语表缺失 → `glossary`。
3. `steps.plan.status !== 'done'`，或 map/glossary 在上次 plan 之后发生变化（输入指纹变了）→ `plan`（**独立零 AI 步骤，必跑**）。
4. `plan` 的 ai 工作项 > 0 → `write`（每批 N 页）；非 ai 工作项（map-changed 等机械类）→ 先跑 `plan` 再视情况 `finalize`。
5. 有已写未终装的页（token 态 / 指纹未盖）→ `finalize`。
6. 首页缺 AI 段或 stale → `home`。
7. 都齐 → `done`。
**跳过抑制**：以上每一步判定为候选后，若 `steps[step].status === 'skipped'` → 越过它按后续规则继续；所有步骤都 skipped/done 时 `nextStep = 'done'`。
（实施以 `lib/sync.js` 现有口径为准，测试锁定：新仓（有 map 无 glossary/页面）`nextStep` 依次为 `glossary` → `plan` → `write`，一批写完后仍 `write` 直到 ai worklist 为空 → `finalize` → `home` → `done`。）

### 2.4 API（引擎 `server.js`）

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/pipeline` | 状态视图（步骤、worklist 计数、批次进度、今日调用、闲/峰、下一闲时、配置摘要）。只读无副作用（`planSync` 纯读已核实）。 |
| POST | `/api/pipeline/step` | `{step?: 'map|glossary|plan|write|finalize|home', force?:boolean, rerun?:boolean}`：无 step 按 nextStep；AI 步峰时/超额且无 force → `{ok:false, reason:'peak'|'daily-cap', message, nextOffPeakAt?}`（HTTP 200）；有 force → 执行；`rerun:true` 先把 skipped（或 failed）复位 todo 再执行。写页等 AI 步返回 `{ok:true, started:true}` 后靠轮询。 |
| POST | `/api/pipeline/skip` | `{step}` → 该步置 `skipped`（零 AI、零调用）；`nextStep` 越过它直到复位。 |
| POST | `/api/pipeline/stop` | 请求停止当前活动任务（当前页/当前批完成后停）。 |
| GET/PUT | `/api/pipeline/schedule` | 读/写 `.state/schedule.json`；PUT 校验形状（§2.1），非法 400 人话。 |

- 全部与现有 `/api/*` 同样的 CORS/同源策略（现有 server 路由的统一处理）。
- `force` 的语义：UI 在峰时/日上限到达时先弹 `confirm`（文案固定，例：「现在是高峰时段（DeepSeek 价格约为闲时的 2 倍），仍要现在写这一批（N 页）吗？」），确认后才带 `force:true` 重发；服务端无 force 一律拒绝并说明。

### 2.5 插件侧（`plugin/dsh`）
- 新增代理路由（沿用既有 reproxy/启动逻辑）：
  - `GET /dsh-lore/pipeline?repo=` → 代理该仓 wiki server 的 `/api/pipeline`；
  - `POST /dsh-lore/pipeline/step`、`POST /dsh-lore/pipeline/skip`、`POST /dsh-lore/pipeline/stop`、`GET/PUT /dsh-lore/pipeline/schedule` 同样代理；
  - 端点字面量集中在 `panel-route.mjs` 导出常量并测试锁；注册进 `index.mjs`（`auth:'anonymous'`，与其余六端点一致）。
- `client.js` 面板重构（交互规格 §2.7）。

### 2.6 网页壳（`site/shell.mjs` + `site/index.html`）
- 仓库主页（`#home`）**不放**流水线卡片：主页只留阅读内容（hero / 首页各屏）。
- **设置页**（`#config`）顶部放流水线卡片（`#pipeline-section`）：步骤条 + 主按钮 + 批次结果单 + 时段提示；轮询只在设置页运行，离开设置页即停。
- `#config` 设置页新增「生成时段」区：写手切换（dsh/mcode）的峰段表格、时区（固定显示北京时间）、节假日表（增删）、批次参数（每批页数/每批调用/连续失败停批/每日上限）；「恢复 DeepSeek 官方模板」「恢复默认」按钮；保存立即生效（PUT schedule）。
- **不动**页面里的「问一句」面板（含「让写手回答」按钮，§7.39 实现）——它保留原位置与行为。
- 页面与 DSH 面板共用同一接口与状态形状；样式复用现有卡片/按钮/徽标 CSS 类。

### 2.7 交互规格（面板顶部重设计，逐条）

**现在（要替换掉的）**：第一行「仓库下拉 / +加仓 / 移除登记 / 刷新状态 / 在浏览器打开」；第二行「收起写页」；再下面大红错误条 + 「重试」 + 「跑写手（0 页）」+「刷新 stale」。

**改为**：

1. **顶栏（一行）**：`[仓库下拉 ▾]  ● 已运行/未启动  ……  [进度开关]  [主按钮]  [⋯]`
   - 主按钮文案由状态决定：未起步 →「开始生成」；有未完成步骤 →「继续：<下一步名>」；写页待做 →「写下一批（N 页）」（N 取 `batch.pages` 配置，不写死）；运行中 →「停止」或禁用+进行中文案；全完成 →「已是最新」。
   - 进度开关（`data-lore-pipeline-toggle`）：默认文案「流水线」，有待写页时「流水线 · 待写 N」，运行中显示「写页 X/Y」等本批进度，失败/完成/状态过期也在文案上体现；点击展开/收起流水线抽屉。
   - `⋯` 菜单项：**问一句（让写手回答）**、加仓、移除登记、在浏览器打开、刷新状态、刷新 stale、收起写页。（低频操作全部收进来；「让写手回答」保留在菜单里，不丢。）
2. **流水线抽屉**（默认收起；按需覆盖在 iframe 上，不占文档流）：点击顶栏进度开关后出现；六步步骤条，每步显示状态图标 + 名称 + 一行状态（如「763 项待写」「完成 · 今日 09:12」「已跳过」）；当前步高亮并展开详情：
   - 写页步：进度条「已写 X / 待写 763」；「本批调用 3 / 12」；「今天 3 / 60」；主按钮；次要按钮「停止」「跳过这步」；
   - 进行中（glossary/home/write）：该步骤标 `running`，显示「正在写第 3/5 页：…」/「正在写术语表 第 2 批：…」/「正在写首页…」（轮询 1.5s）；
   - 时段 chip：「闲时（DeepSeek 约半价 / 当前写手）」或「高峰：自动写页暂停，18:00 恢复；手动需确认」；
   - 失败/跳过：错误文本在对应步骤卡片内（人话原因 + 片段），按钮「重试」「跳过这步」「重跑这步」（跳过后的恢复入口，见 §2.3 跳过语义）。
   - 抽屉右上「收起」按钮与点击遮罩都关闭抽屉；关闭后不渲染卡片与步骤 DOM。
3. **批次结束结果单**：「本批成功 4、失败 1（原因：…）、用 9 次调用，剩余 758 页」+「再写一批」/「停止」。
4. **峰时/日上限确认**：点主按钮时若峰时或今天到上限 → `confirm` 弹窗（文案见 §2.4），确认后带 `force:true` 重发；取消则无动作。
5. **窄屏**：步骤条自动换行；按钮与状态文字不截断。

**视觉**：沿用现有 wiki 壳配色（浅底、细边、圆角 10-12px、次级文字灰）与 DSH 面板既有样式；错误改卡片内提示，不再用整宽大红条；步骤图标不用 emoji（用 CSS 点/对勾/圆点或文字）。

## 3. 影响文件

- 引擎新增：`lib/schedule.js`、`lib/pipeline.js`、`test/schedule.test.js`、`test/pipeline.test.js`。
- 引擎修改：`server.js`（`/api/pipeline*` 端点 + 后台任务表 + 崩溃恢复 + 自动档 tick 集成）、`lib/runner.js`（峰谷闸 + 每批页数）、`lib/cli.js`（usage 可选提示）。
- 插件修改：`plugin/dsh/lib/panel-route.mjs`（代理端点 + 常量）、`plugin/dsh/lib/index.mjs`（注册）、`plugin/dsh/lib/client.js`（面板重构）、`plugin/dsh/test/*.test.mjs`。
- 壳修改：`site/shell.mjs`、`site/index.html`、现样式表（设置页流水线卡片、生成时段/批次编辑、轮询与确认；主页不放流水线卡片）。
- 文档与测试：`test/shell.test.js` 渲染断言；实施后回填 `docs/superpowers/plans/2026-12-04-lore-wiki-redesign.md`。

## 4. 验收标准（可机器验证）

1. **时段**（`test/schedule.test.js`）：
   - dsh 默认：周一 2026-12-14 09:00 峰、11:59:59 峰、12:00 闲、14:00 峰、17:59:59 峰、18:00 闲；周六 2026-12-19 全天闲、周日 2026-12-20 全天闲；调休上班周六 2026-02-28 仍闲；节假日 2026-10-01 闲、2026-02-17 闲；
   - mcode 默认任意时间闲；
   - `nextOffPeakAt`：周一 10:00 → 2026-12-14 12:00；周一 16:00 → 18:00；周五 17:00 → 当日 18:00；
   - 改写配置（峰段/节假日）后判定变化；PUT schedule 非法（timezone≠Asia/Shanghai、start≥end、坏日期）→ 400 人话。
2. **状态机**（`test/pipeline.test.js`）：新仓（有 map 无 glossary/页面）`nextStep` 依次 `glossary` → `plan` → `write`；一批写完后仍 `write` 直到 ai worklist 为空 → `finalize` → `home` → `done`；状态持久化重读一致；
   - **跳过**：skip glossary → `nextStepOf` 直接到 `plan`（不回弹）；`rerun:true` 复位后重新执行；输入变化（改 map.json mtime）后 skipped 复位为 todo。
   - **崩溃恢复**：预置 `batch.status='running'` 且无活动任务 → 首次读/启动后变 `interrupted`、`stopReason='server-restarted'` → 可开新批。
3. **分批与预算**：假写手每页成功 → 一批恰 5 页、calls=5 结束；每页都失败 → 连续 2 页失败提前停、reason='consecutive-failures'、calls=2；第 1 页首次失败、重试后成功 → calls=2、`consecutiveFailed=0`、`done=1`；假写手慢/调用上限 12 → 到 12 次停 `reason='batch-calls'`；`/stop` 后批结束且已写页保留；
   - **glossary**：每批 3 词一次调用；假写手 7 个候选 → 调用 3 次；日上限 2 → 中途停、已完成词保留、`stopReason='daily-cap'`；
   - **home**：1 次调用计数；两段式触发时 2 次。
4. **峰谷闸**：峰时 `POST /api/pipeline/step {step:'write'}` 无 force → `ok:false, reason:'peak', nextOffPeakAt`，**零写手调用**；`force:true` → 执行；自动 tick 在峰时不动（假时钟）；`POST /api/pipeline/skip` 零调用。
5. **预算**：`dailyCap=0` 时不被拦（任意多调用照跑，断言不进 daily-cap）；`dailyCap=2` 时第 3 次被拦 reason='daily-cap'、force:true 可越过；次日（假时钟）计数重置为 0。
6. **双入口**：`GET /dsh-lore/pipeline?repo=` 代理到引擎返回同形状；壳**设置页**渲染步骤条与主按钮（DOM 断言），主页不再挂卡片；主按钮文案含配置页数 N；设置页渲染/保存 schedule（断 PUT 请求）；插件「⋯」菜单包含「问一句（让写手回答）」。
7. **回归**：`node --test test/schedule.test.js test/pipeline.test.js test/server.test.js test/shell.test.js "plugin/dsh/test/*.test.mjs"` 全绿（窄集合，不跑全量）；既有 `sync/write/finalize/home` 与「问一句/让写手回答」（`site/shell.mjs` 的 ask 面板）行为不变。
8. 真机（验收人）：打开面板 → 首屏直接看到主页，没有被流水线卡片挤下去；顶栏显示进度开关与主按钮；点开关 → 抽屉里是六步流水线 + 闲/峰 chip，点一次 → 执行并停在一批后给结果单；点「收起」/遮罩回主页；峰时（或把配置改到当前是峰）点主按钮 → 弹确认、确认后可跑。

## 5. 开放的实现选择（不阻塞需求，实施时可定）
- 批次执行复用现有 `writeSync` 的按页路径、在 server 进程内顺序执行（便于逐页更新 `pipeline.json` 与立即响应 `/stop`）；不再另起子进程。
- 写页批次的 `--only`/`only` 列表从 `planSync` 的 ai worklist 取前 N 个；每写一页从 worklist 移除/重算（以现有 `writeSync` 行为为准，保证不重复写同一页）。
- `lib/cli.js` 是否加 `pipeline` 子命令（可加 `node lib/pipeline.js status|step <loreDir>` 供命令行调试）。
