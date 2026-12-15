# lore 生成流水线 / 分批写页 / 峰谷时段 / 面板重设计（设计）

> 需求文档：`docs/superpowers/specs/2026-12-15-lore-generation-pipeline-requirements.md`
> 状态：设计初稿（2026-12-15）——待 owner 发起设计评审。
> 相关既有设计：`docs/superpowers/specs/2026-12-04-lore-wiki-redesign-design.md`、`docs/superpowers/plans/2026-12-04-lore-wiki-redesign.md`（§7.33 面板、§7.44 plan --out）。

## 1. 问题与现状

- 从零到一个仓库的 wiki 需要：`lore init` → `lore map` → `lore glossary` → `sync plan` → `sync write` → `sync finalize` → `lore home`；目前只能逐个命令跑，面板只有「写页 / 跑写手 / 刷新 stale」等零散按钮，出错时顶部一条大红条（截图见的 256 KiB 截断错误就是一例）。
- 大仓（mal-analyze-cli：763 个待写页）一次写完= 763 次写手调用，花钱且不可控；且没有「峰时/闲时」限制，自动档可能在高峰（价格 2 倍）连续烧调用。
- 模块：引擎 `lib/sync.js`、`lib/cli.js`、`lib/runner.js`、`server.js`；插件 `plugin/dsh/lib/panel-route.mjs`、`index.mjs`、`client.js`；壳 `site/shell.mjs`、`site/index.html`。

## 2. 方案总览

### 2.1 新增两个引擎模块

- **`lib/schedule.js`（峰谷判断，纯函数）**
  - `resolveSchedule(config, { writer, now, tz })` / `isOffPeak(now, schedule)` / `nextOffPeakAt(now, schedule)`。
  - 输入：`{ writer, peak: [{ days:[1..7], start:'HH:MM', end:'HH:MM' }], timezone:'Asia/Shanghai', holidays: ['YYYY-MM-DD', …] }`。
  - 规则：法定节假日日期（按本地日历日）全天 = 闲时；否则在 `days` 内落在任一段 `[start,end)` 为峰时；其余闲时。
  - 默认值（配置缺省）：`dsh` → DeepSeek 官方模板：周一至周五（1-5）、9:00-12:00 与 14:00-18:00；`mcode` → **无峰时**（全天闲时）。时区默认 `Asia/Shanghai`（UTC+8，无夏令时换算按 +8 处理即可）。
  - 内置中国法定节假日默认表（2026、2027；来源为国务院节假日安排，日期按年维护），用户可在设置里增删；表存在 `.lore/.state/schedule.json`（见 2.2）。
  - 测试：边界（9:00 整是峰、11:59:59 峰、12:00 闲、14:00 峰、18:00 闲）、周末、节假日、跨天段（如 23:00-02:00 段可选支持与否——本版只支持同日段，跨天段**不做**并写明）、`nextOffPeakAt` 在峰中给下一个闲时起点、holiday 编辑后立即生效。

- **`lib/pipeline.js`（流水线状态机 + 批次执行）**
  - 状态文件 `.lore/.state/pipeline.json`（原子写 tmp+rename）：
    ```json
    {
      "version": 1,
      "stage": "map|glossary|plan|write|finalize|home|done",
      "steps": { "map": { "status": "todo|done|failed|skipped", "at": "ISO", "summary": "…", "error": "…" }, … },
      "batch": { "id": "…", "status": "running|done|stopped|failed", "startedAt": "…", "pages": ["…"], "done": 3, "failed": 1, "calls": 7, "consecutiveFailed": 0, "stopRequested": false, "stopReason": "…" },
      "counters": { "day": "2026-12-15", "calls": 12 }
    }
    ```
  - `pipelineStatus(loreDir, { writer, now })` → 给 API 返回的只读视图：每一步状态、当前步骤、worklist 计数（复用 `planSync`）、今日调用、闲/峰、下一闲时时刻、批次进度。
  - `nextStepOf(loreDir)`：按 2.3 的顺序判定第一个未完成/需重做的步骤（纯函数，可测）。
  - `runStep(loreDir, { step?, force?, writer?, now?, budget })`：执行一步：
    - `map` → `runMap({ repoRoot, loreDir })`（零 AI）。
    - `glossary` → 调 `lib/glossary.js` 的生成入口（AI；受时段/预算管）。
    - `plan` → `planSync(loreDir, …)` 并返回 worklist 计数（零 AI）。
    - `write` → **一次批次**：内部对 `planSync` 的 ai 项按顺序逐页调用现有写页入口（`writeSync` 支持 only 或直接复用 `writePage` 的现有路径），每页一次写手调用；到 `pagesPerBatch` 或 `maxCallsPerBatch` 或 `consecutiveFailures` 即停。
    - `finalize` → `finalizeSync(loreDir, now)`（零 AI）。
    - `home` → `refreshHome(loreDir, { manual: true, now })`（AI；失败走既有防编造/回退并返回原因）。
  - **批次写页的进程模型**：写页可能耗时数分钟 → 引擎以**后台任务**（`server.js` 里启动并在内存中持有一次 Promise，状态落盘到 `pipeline.json`）执行批次，API 立即返回 `{started:true}`；前端轮询 `GET /api/pipeline` 读进度。同一仓同一时间只允许一个批次（`batch.status==='running'` 时再点返回 `{ok:false, reason:'busy'}`）。`POST /api/pipeline/stop` 置 `stopRequested`，当前页完成后停止。
  - **预算闸**：`GLOSSARY/HOME/WRITE` 这些 AI 动作在**自动路径**下：
    - 峰时 → 不开始（返回 `{ok:false, reason:'peak', nextOffPeakAt}`）；
    - 手动路径（`force:true`）→ 允许，但 API 层要求前面 UI 弹过确认（见 2.4）。
    - 每批 `calls >= maxCallsPerBatch` → 停批（reason='batch-calls'）；今日 `calls >= dailyCap` → 停（reason='daily-cap'）除非 `force:true` 且确认。
  - **配置**：`.lore/.state/schedule.json`：
    ```json
    { "writers": { "dsh": { "peak": [...], "timezone": "Asia/Shanghai" }, "mcode": { "peak": [] } },
      "holidays": ["2026-01-01", …], "batch": { "pages": 5, "maxCalls": 12, "consecutiveFailures": 2, "dailyCap": 60 } }
    ```
    缺省文件/缺字段 → 用默认（2.1 的默认表）；用户可改；原子写。
  - **落盘语义**：AI 调用计数每发起一次写手调用 +1（含失败/重试）；批次结束写 `done/stopped/failed` 与 `stopReason`。

### 2.2 自动档集成（`lib/runner.js` / `server.js` ticker）
- `shouldRunAuto` 增加闸：当前写手若非闲时 → 不触发（不消耗额度）；并记录 nextOffPeakAt 供界面显示「等待闲时 HH:MM」。
- 自动档的写页改为**每次一批**（`batch.pages` 页）；批末停，等下一次 tick/冷却再下一批。
- 现有 auto 冷却、预算、失败退避逻辑保持。

### 2.3 步骤顺序与判定
1. 无 `.lore/map.json` 或 map 为空 → `map`。
2. 术语表缺失（无 glossary 资产）→ `glossary`。
3. `planSync` 的 ai 工作项 > 0 → `write`（每批 N 页）；非 ai 工作项（map-changed 等机械类）→ 先 `plan` 再视情况 `finalize`。
4. 有已写未终装的页（token 态 / 指纹未盖）→ `finalize`。
5. 首页缺 AI 段或 stale → `home`。
6. 都齐 → `done`。
（准确判定可复用现有 `sync status`/`planSync` 的字段；实施时以 `lib/sync.js` 现有口径为准，并在测试里锁住「新仓从 map 开始 → 三步后到 write」的序列。）

### 2.4 API（引擎 `server.js`）

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/pipeline` | 状态视图（步骤、worklist 计数、批次进度、今日调用、闲/峰、下一闲时、配置摘要）。只读，无副作用。 |
| POST | `/api/pipeline/step` | `{step?:'map|glossary|plan|write|finalize|home', force?:boolean}` → 未给 step 时按 nextStep；峰时/超额且未 force → `{ok:false, reason:'peak'|'daily-cap', message, nextOffPeakAt?}`（HTTP 200，人话）；`force:true` 照跑。写页批次返回 `{ok:true, started:true}` 随后轮询。 |
| POST | `/api/pipeline/stop` | 请求停止当前批次（当前页完成后停）。 |
| GET/PUT | `/api/pipeline/schedule` | 读/写 `.state/schedule.json`（writers 的峰段、holidays、batch 参数）。PUT 校验形状，非法 400 人话错误。 |

- 全部与现有 `/api/*` 同样的 CORS/同源策略（现有 server 路由的统一处理）。
- `force` 的语义：UI 在峰时/日上限到达时先弹 `confirm` 文案（例：「现在是高峰时段（DeepSeek 价格约为闲时的 2 倍），仍要现在写这一批（5 页）吗？」），用户确认后才带 `force:true` 重发；服务端不判断 UI 是否弹过，**但无 force 时一律拒绝并说明**。

### 2.5 插件侧（`plugin/dsh`）
- 新增代理路由（沿用既有 reproxy/启动逻辑）：
  - `GET /dsh-lore/pipeline?repo=` → 代理该仓 wiki server 的 `/api/pipeline`（仓未运行 → 现有自动启动流程后重试/返回未运行状态）。
  - `POST /dsh-lore/pipeline/step`、`POST /dsh-lore/pipeline/stop`、`GET/PUT /dsh-lore/pipeline/schedule` 同样代理（带现有同源/JSON 请求闸）。
  - 端点字面量集中在 `panel-route.mjs` 导出常量，测试锁；注册进 `index.mjs`（`auth:'anonymous'`，与其余六端点一致）。
- `client.js` 面板重构（见 2.7 交互规格）。

### 2.6 网页壳（`site/shell.mjs` + `site/index.html`）
- 仓库主页（`#home`）顶部（在「现在刷新」同一区域）加**流水线卡片**：
  - 一行步骤条 + 主按钮（「开始生成 / 继续 / 写下一批（5 页）」）+ 批次结果摘要（成功/失败/调用数/剩余）+ 时段提示 + 「⋯ 更多」里的设置入口。
- `#config` 设置页新增「生成时段」区：
  - 写手切换（dsh / mcode）：峰时段表格（星期多选 + 起止时间 + 增删行）、时区（默认北京时间）、节假日表（日期列表 + 增删）；
  - 批次设置：每批页数（默认 5）、每批调用上限（默认 12）、连续失败停批（默认 2）、每日调用上限（默认 60，0=不限）；
  - 「恢复 DeepSeek 官方模板」/「恢复默认」按钮；保存后立即生效（PUT schedule）。
- 页面与 DSH 面板共用同一接口与状态形状；样式复用现有卡片/按钮/徽标的 CSS 类，不写内联大段样式。

### 2.7 交互规格（面板顶部重设计，逐条）

**现在（要替换掉的）**：第一行「仓库下拉 / +加仓 / 移除登记 / 刷新状态 / 在浏览器打开」；第二行「收起写页」；再下面大红错误条 + 「重试」 + 「跑写手（0 页）」+「刷新 stale」。

**改为**：

1. **顶栏（一行）**：`[仓库下拉 ▾]  ● 已运行/未启动  ……  [主按钮]  [⋯]`
   - 主按钮文案由状态决定：未起步 →「开始生成」；有未完成步骤 →「继续：<下一步名>」；写页进行中 →「写下一批（5 页）」；运行中 →「停止」（或禁用+spinner）；全完成 →「已是最新」。
   - `⋯` 菜单项：加仓、移除登记、在浏览器打开、刷新状态、刷新 stale、收起写页。（低频操作全部收进来，顶栏不再平铺。）
2. **流水线卡片**（主区顶部）：六个步骤条，每步显示图标 + 名称 + 一行状态（如「763 项待写」「完成 · 今日 09:12」）；当前步骤高亮并展开详情：
   - 写页步：进度条「已写 0 / 待写 763」；本批「第 1–5 页」；「本批调用 3 / 12」；「今天 3 / 60」；主按钮；次要按钮「停止」；
   - 时段 chip：「🟢 闲时（DeepSeek 约半价）」或「🟠 高峰：自动写页暂停，18:00 恢复；手动写需确认」；
   - 若失败（如首页被防编造拒收）：错误文本在对应步骤卡片内（人话原因 + 片段），加「重试」「跳过」按钮。
3. **写页进行中**：在主按钮区显示「正在写第 3/5 页：component/xxx.md…」实时（轮询 1.5s）；批次结束切换为结果单：「本批成功 4、失败 1（原因：…）、用 9 次调用，剩余 758 页」+「再写一批」/「停止」。
4. **峰时确认**：点主按钮时若现在是峰时（或今天到上限）→ 浏览器 `confirm` 弹窗（文案固定，见 2.4），确认后带 `force:true` 重发；取消则无动作。
5. **窄屏**：步骤条自动换行成两行/竖排；按钮与状态文字不截断。

**视觉**：沿用现有 wiki 壳的配色（浅底、细边、圆角 10-12px、次级文字灰）与 DSH 面板既有样式；不再用大红整宽条显示错误（改卡片内提示）。步骤图标不用 emoji（用现有 CSS 点/对勾/圆点或文字）。

## 3. 影响文件

- 引擎新增：`lib/schedule.js`、`lib/pipeline.js`、`test/schedule.test.js`、`test/pipeline.test.js`。
- 引擎修改：`server.js`（`/api/pipeline*` 四个端点 + 后台批次执行 + 自动档 tick 集成）、`lib/runner.js`（`shouldRunAuto` 峰谷闸 + 每批页数）、`lib/cli.js`（usage 可选提示）。
- 插件修改：`plugin/dsh/lib/panel-route.mjs`（五个代理端点 + 常量）、`plugin/dsh/lib/index.mjs`（注册）、`plugin/dsh/lib/client.js`（面板重构）、`plugin/dsh/test/*.test.mjs`。
- 壳修改：`site/shell.mjs`、`site/index.html`、`site/atlas.css`（或现有样式表）：主页流水线卡片、设置页时段/批次编辑、轮询与确认。
- 文档：`test/shell.test.js` 的渲染断言与 `docs/superpowers/plans/2026-12-04-lore-wiki-redesign.md` 实施记录（由实施回填）。

## 4. 验收标准（可机器验证）

1. **时段**（`test/schedule.test.js`）：
   - dsh 默认：周一 09:00 峰、11:59 峰、12:00 闲、14:00 峰、17:59 峰、18:00 闲；周六/周日全天闲；节假日日期全天闲；
   - mcode 默认全天闲；
   - `nextOffPeakAt` 在峰中返回下一个闲时起点（如周一 10:00 → 12:00；周五 17:00 → 下周一 09:00 前的周末起点 = 周五 18:00）；
   - 改写配置（峰段/节假日）后判定随之变化；PUT schedule 非法形状 → 400。
2. **状态机**（`test/pipeline.test.js`）：新仓（有 map 无 glossary/页面）`nextStep` = `glossary`，之后 `plan` → `write`；写完一批后仍 `write` 直到 worklist 为空 → `finalize` → `home` → `done`；各步状态持久化（重新读文件一致）。
3. **分批**：假写手每页成功 → 一批恰 5 页、calls=5 结束；每页失败 → 连续 2 页失败提前停、reason='consecutive-failures'、calls=2；假写手慢/超时且调用上限 12 → 到 12 次停 `reason='batch-calls'`；`/stop` 后批结束且 done 页保留。
4. **峰谷闸**：峰时 `POST /api/pipeline/step {step:'write'}`（无 force）→ `ok:false, reason:'peak', nextOffPeakAt` 且**零写手调用**；带 `force:true` → 执行。自动 tick 在峰时不动（测试假时钟）。
5. **预算**：日上限到达后自动路径停、手动需 force；次日（假时钟）计数重置。
6. **双入口**：`GET /dsh-lore/pipeline?repo=` 代理到引擎返回同形状；壳的主页渲染出步骤条与主按钮（DOM 断言），设置页能渲染/保存 schedule（断 PUT 请求）。
7. **回归**：`node --test test/schedule.test.js test/pipeline.test.js test/server.test.js test/shell.test.js "plugin/dsh/test/*.test.mjs"` 全绿（窄集合，不跑全量）；既有 `sync/write/finalize/home` 命令与测试不受影响。
8. 真机（验收人）：mal-analyze-cli 打开面板 → 看到六步流水线、主按钮「开始生成/继续」、闲/峰 chip；点一次 → 干净执行并停在一批后给出结果单；在峰时（或改配置让现在=峰）点主按钮 → 弹确认，确认后可跑。

## 5. 开放的实现选择（不阻塞需求，实施时可定）
- 批次是否用单个后台子进程（spawn `sync.js write --only … --max-pages 5 --timeout …`）还是引擎内的异步执行：设计倾向**复用现有 `writeSync` 的按页路径**在 server 进程内顺序执行（便于逐页更新 `pipeline.json` 与立即响应 `/stop`）；若担心阻塞，用 `setImmediate`/异步。
- 写页批次的 `--only` 列表从 `planSync` 的 ai worklist 取前 N 个；写一页成功后重算 plan（或只移除该页）再取下一页——以现有 `writeSync` 行为为准，保证不会重复写同一页。
- `lib/cli.js` 是否加 `pipeline` 子命令（可加 `node lib/pipeline.js status|step <loreDir>` 供命令行调试）。