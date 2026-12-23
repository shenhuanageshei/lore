# dsh-lore 斜杠命令与官方生成路线指引（设计说明）

> 状态：已在 `plugin/dsh/**` 落地（未提交 git）；配套测试 `plugin/dsh/test/commands.test.mjs`。

## 1. 背景

用户要求「后续 dsh_lore 必须加命令 /，类似之前 claude code 里的用法，优化 dsh_lore」。会话 `session-1356ff88` 中，agent 为生成 wiki 没有使用 DSH 已配置的官方生成器/流水线，而是绕去读取 `~/.dsh/.credentials.yaml` 并试图自写脚本迁移 `.lore`。

仓库根 `commands/*.md` 里有 Claude Code 用的 `/lore:init`、`/lore:mine`、`/lore:note`、`/lore:sync`、`/lore:serve`、`/lore:portal`、`/lore:ask`、`/lore:lint` 定义；`plugin/dsh/` 此前只注册 MCP/工具（八个 `lore_*` 工具）、看板路由与侧栏面板，没有注册任何 DSH 斜杠命令，也没有在工具描述或会话系统提示里写明官方生成路线。

## 2. 问题与根因

| 现象 | 根因（已核实） |
|---|---|
| DSH 里没有 `/lore...` 命令 | `plugin/dsh/lib/index.mjs` 的 `apply` 只调用 `makeLoreTools` + `registerPanelRoutes`；`plugin/dsh/package.json` 的 `dsh.client.inject` 只声明 slots/connection，无命令注册 |
| agent 不知道生成必须走官方路线 | `plugin/dsh/lib/tools.mjs` 八个工具描述只讲只读查询，没有生成红线；插件未注册 `systemPrompt` section；README 只讲安装与只读工具 |
| 有人按 Claude Code 习惯输入 `/lore:sync` | DSH 命令名有语法限制：`@deepseek-ai/dsh-commands/src/index.ts` 的 `COMMAND_NAME = /^[a-z][a-z0-9_-]*$/u`，`parseCommand` 正则 `/^\/([a-z][a-z0-9_-]*)(?=$|[\t\n\r ])/u` 不接受冒号 |

DSH 包级证据（安装包 `D:/DSH-Desktop-Official/resources/app.asar/dsh/node_modules/@deepseek-ai`，版本 0.3.0-rc.4）：

- `dsh-commands/README.md` 的 *Registering a command*：插件通过 `ctx.commands.register({ name, description, input, handler })` 注册命令；handler 返回 `{ kind: 'success' | 'error', text }`，直接运行、不创建模型消息。
- `dsh-commands/src/index.ts`：`CommandRuntime.register` 调用 `normalizeDefinition` 并挂到 ScopedLayers；`execute` 由 UI 适配器调用并写 `command/run` / `command/done` 事件。
- `dsh-client-ui-input-trigger/README.md`：Web GUI 输入 `/` 时弹出分组菜单；`ui-commands` 把已注册命令接入该 trigger 管线（与本插件 `dsh.client` 无关，只要 Host 注册进 `commands` 服务即可被 `/` 菜单发现）。
- `dsh-system-prompt/README.md`：可用 `ctx.systemPrompt.section({ name, order, text })` 贡献系统提示段，注册随 Cordis 生命周期释放。

## 3. 目标与非目标

**目标**
- 给 dsh-lore 增加最小可用、可被 `/` 菜单发现的 DSH 命令：`/lore`、`/lore-sync`、`/lore-stop`、`/lore-ask`。
- `/lore-sync` 只驱动**官方生成路线**：调插件自己已注册的 `/dsh-lore/pipeline*` 宿主代理（→ 该仓 wiki server 的 `/api/pipeline*`，使用设置页配置的 writer 与时段/预算闸），不直接 spawn `lib/sync.js`。
- 让 agent 在工具描述与会话系统提示里都能看到红线：优先官方生成器/流水线/插件桥；禁止读取 `~/.dsh/.credentials.yaml` 等凭据；禁止自写脚本绕过生成器；禁止迁移 `.lore` 目录。

**非目标**
- 不改 DSH 平台、不注册冒号命令、不给 `dsh-commands` 打补丁。
- 不迁移所有 Claude Code 命令：`/lore:init|mine|note|serve|portal|lint` 暂不注册为 DSH 命令（未实现，不假装可用）。
- 不重写生成引擎、writer 选择、调度与预算逻辑（继续由既有流水线/设置页负责）；不修改 `lib/**`、`server.js`、`site/**`。

## 4. 决策与理由

1. **采用 DSH 原生 `ctx.commands.register`，命令名用连字符**：`lore`、`lore-sync`、`lore-stop`、`lore-ask`。理由：这是 DSH 0.3.0-rc.4 真实提供的插件命令面，输入 `/` 自动发现；冒号非法所以 `/lore:sync` 只能映射为 `/lore-sync`。被否决：硬塞 `lore:sync`（注册即非法/不可达）、修改 DSH 解析器（越权且影响全局）。
2. **命令作为官方插件桥的薄客户端**：通过本机 `http://127.0.0.1:<hostPort>/dsh-lore/pipeline*` 调用本插件已注册的宿主代理端点（同 Origin 校验对无 Origin 的本机 Node 请求放行，写请求带 JSON content-type）。理由：复用面板/设置页同一条链路与同一份权限、超时、错误语义；命令里不重写生成逻辑。被否决：命令里直接 `spawn node lib/sync.js`（会绕过官方写手桥、时段/预算闸与流水线状态，正是本次要禁止的旁路）。
3. **未运行自动启动走官方 `/dsh-lore/start`**：`/lore-sync` 收到代理的 `reason:'not-running'` 时先 POST `/dsh-lore/start`（只接受注册表内的仓，单飞、有界等待），成功/已在跑则重试 step 一次。理由：与 Lore 面板「打开自动启动」一致；仍不绕路、不读凭据。被否决：命令自己 spawn `lib/serve.js`。
4. **`/lore-ask` 走只读引擎检索而非模型回合**：调用 `lib/payloads.js` 的 `askPayload` 直接返回命中页与节切片。理由：DSH 命令默认不进模型消息、不耗 token；给 agent 综合回答继续用 `lore_ask` 工具。被否决：在命令 handler 里伪造 user message 调 `agent.steer`（依赖 `dsh-llm` 消息构造细节且会把命令变成隐式模型调用）。
5. **红线三处同源落地**：新增 `plugin/dsh/lib/policy.mjs` 作为单一文案源；八个 `lore_*` 工具描述末尾统一追加 `LORE_OFFICIAL_ROUTE_RULE`；插件通过可选 `ctx.systemPrompt.section()` 注入 `lore:generation-route`（`interpolate:false`，order 取 `MCP_SERVERS`+10 = 3120，retirement 非空）。理由：agent 在工具 schema 与会话系统提示两处都能看到；`ctx.inject` 使缺少 `commands`/`systemPrompt` 的宿主仍保留工具与端点。被否决：只改 README（agent 不一定读 README，模型可见面不生效）。
6. **命令注册失败不阻断主装配**：`attachOptionalService` 在 `ctx.inject([service])` 回调内 try/catch，只打一行 warn；子 fiber 与 disposer 收进插件 disposer，热重载可重装。

## 5. 方案（FR 交付单元）

- **FR-1 命令模块**：`plugin/dsh/lib/commands.mjs` 导出 `LORE_COMMAND_NAMES`、`registerLoreCommands(commandCtx, options)`、`registerLorePromptSection(systemPrompt)`。
- **FR-2 官方路线命令**：
  - `/lore [仓名]` / `/lore help`：GET `/dsh-lore/repos` 选仓（优先当前会话 cwd 的最长前缀匹配，单仓兜底，可显式传仓名）；GET `/dsh-lore/pipeline?repo=&loreDir=` 只读状态；格式化下一步/步骤/批次/待写/今日调用/写手/时段。
  - `/lore-sync [force] [仓名]`：POST `/dsh-lore/pipeline/step`，body `{ repo, loreDir, force? }`；`reason:'not-running'` 时 POST `/dsh-lore/start` 后重试一次；`ok:false`（peak/daily-cap/busy 等）保留官方 `message` 并给 `force`/`stop` 提示；`started:true` 给启动文案，非 AI 步骤同步完成给完成文案，`done:true` 给已最新文案。
  - `/lore-stop [仓名]`：POST `/dsh-lore/pipeline/stop`，报告 `stopRequested`。
- **FR-3 只读检索命令**：`/lore-ask <问题>` 调 `resolveLoreTarget` + `askPayload`，输出最多 6 条命中（标题/轴/id/节切片前 240 字）与 `hint`，不写盘、不调网络。
- **FR-4 装配**：`plugin/dsh/lib/index.mjs` 的 `apply` 调用 `attachOptionalService(ctx, 'commands', ...)` 与 `attachOptionalService(ctx, 'systemPrompt', ...)`；导出 `inject` 仍为 `['tools','webServer']`（可选能力不阻塞旧 profile）。
- **FR-5 文案与文档**：`plugin/dsh/lib/policy.mjs`；`plugin/dsh/lib/tools.mjs` 的 `defineTool` 为八个工具描述追加统一红线；`plugin/dsh/package.json` 描述更新；`README.md` 的 DSH 小节新增命令表、命名差异与官方路线硬约束；`commands/sync.md`、`commands/ask.md` 增加 DSH 宿主说明；本文件记录设计与证据。

## 6. 机制伪代码

```text
apply(ctx, config):
  # 既有：工具（makeLoreTools）→ registerPanelRoutes → scheduleBridgeReconcile
  attachOptionalService(ctx, 'commands', child => registerLoreCommands(child))
  attachOptionalService(ctx, 'systemPrompt', child => registerLorePromptSection(child.systemPrompt))
  # dispose：先释放路由，再释放可选服务 disposer / 子 fiber

registerLoreCommands(commandCtx, options):
  pre: commandCtx.commands.register 是函数（否则抛出，由 attachOptionalService 捕获并 warn）
  post: 注册恰好 4 条全局命令；返回每条 register 的 disposer 数组

/lore-sync(rawInput):
  1. 解析 force / 仓名（未知 flag、多余参数 → kind:'error'）
  2. GET /dsh-lore/repos → selectRepo(cwd, 显式仓名)；失败 → kind:'error'
  3. POST /dsh-lore/pipeline/step {repo, loreDir, force?}
  4. 若 data.ok===false && data.reason==='not-running'：POST /dsh-lore/start {repo,loreDir}；失败 → error；成功 → 重试第 3 步一次
  5. data.ok===false → error(stepFailureText(data))
     否则 → success(根据 done/started/summary 渲染)
  post: 除插件桥（host webServer 本机回环）外零副作用；所有生成副作用由官方流水线/引擎持有
```

```mermaid
sequenceDiagram
  participant U as 用户（DSH 输入框）
  participant C as dsh-lore 命令处理器
  participant P as 插件宿主代理（/dsh-lore/*）
  participant S as 该仓 wiki server（/api/pipeline*）
  participant E as 官方生成引擎（设置页配置的 writer）
  U->>C: /lore-sync
  C->>P: GET /dsh-lore/repos
  P-->>C: 已登记仓列表（含 running）
  C->>P: POST /dsh-lore/pipeline/step {repo,loreDir}
  P->>S: POST /api/pipeline/step
  alt 服务未运行
    S-->>P: {ok:false, reason:'not-running'}
    P-->>C: not-running
    C->>P: POST /dsh-lore/start {repo,loreDir}
    P-->>C: {running:true}
    C->>P: POST /dsh-lore/pipeline/step（重试一次）
  end
  alt AI 步骤（write/glossary/home）
    S-->>P: {ok:true, started:true, step}
    P-->>C: started
    C-->>U: 已启动，用 /lore 看进度
    S->>E: 按设置 writer/时段/预算执行
  else 机械步骤（map/plan/finalize）或拒绝（peak/daily-cap/busy）
    S-->>P: 完成摘要 或 {ok:false, reason, message}
    P-->>C: 结果
    C-->>U: 完成文案 或 错误 + force 提示
  end
```

## 7. 状态与 schema

- 新增持久化状态：**无**。命令只读/驱动已有流水线；DSH 自身的 `command/run` / `command/done` 会话事件由 `CommandRuntime.execute` 记录（插件不直接 append）。
- 命令定义（`CommandDefinition`）：`{ name, description, input?: { hint, attachments? }, handler }`；本插件四条均不声明 attachments。
- handler 返回：`CommandResult = { kind: 'success', text? } | { kind: 'error', text }`。
- 系统提示 section：`name: 'lore:generation-route'`、`order: getSectionOrder('MCP_SERVERS') + 10`（实测 3120）、`interpolate: false`、`retirement` 非空；注册归 `systemPrompt` 服务，读方是每个 agent 的 system prompt 装配。
- 插件桥传输：`GET /dsh-lore/repos`；`GET /dsh-lore/pipeline?repo=&loreDir=`；`POST /dsh-lore/pipeline/step` body `{repo,loreDir,force?}`（代理转发前剥掉 `repo/loreDir`）；`POST /dsh-lore/pipeline/stop`；`POST /dsh-lore/start`。全部 `127.0.0.1` + 宿主端口 + JSON。

## 8. 防偏离（机械验证）

- `node --test plugin/dsh/test/commands.test.mjs`（15 项）：
  - 命令名全部匹配 `/^[a-z][a-z0-9_-]*$/` 且断言 `lore:sync` 不合法；
  - `apply` 经可选服务注册四条命令与一条 section；缺 `commands`/`systemPrompt` 时不告警、工具与路由照常（8 工具 / 11 端点）；disposer 释放子 fiber 与注册；
  - 八个工具描述全部包含 `LORE_OFFICIAL_ROUTE_RULE`（含凭据/脚本/迁移三条红线）；
  - `/lore` 只发 GET repos + pipeline、格式化状态；未运行只读报告不启动；
  - `/lore-sync` 只调 `/dsh-lore/pipeline/step`，断言不直连 `/api/pipeline`、不调旧 `/sync/`；force 透传；peak 等官方拒绝保留 message + force 提示；not-running 自动走 `/dsh-lore/start` 后重试恰一次；启动失败不重试；
  - `/lore-stop` 只 POST stop；`/lore-ask` 只读格式化、空 query 报错、无命中提示先 `/lore-sync`；
  - 负向断言：命令名正则拒绝 `lore:sync`；`/lore-sync` 的网络调用清单里不出现 `/api/pipeline` 或旧 `/sync/` 旁路。`policy.mjs`/`commands.mjs` 只含文案与路由调用，无任何凭据文件读取代码。
- 回归：`node --test plugin/dsh/test/register.test.mjs plugin/dsh/test/selfcheck.test.mjs plugin/dsh/test/execute.test.mjs` 30/30 通过。
- 全量 `plugin/dsh/test/*.test.mjs` 在改动前已有 5 个 `repo-resolve.test.mjs` 失败（与并发中的 `lib/**` 改动相关，不在本批允许修改范围内）；本批新增用例不依赖真实注册表/网络。

## 9. 边界

- **空输入**：`/lore` 默认状态；`/lore help` 指北；`/lore-ask` 空 query 返回错误；`/lore-sync` 空参数按配置的 nextStep 执行。
- **畸形/未知参数**：未知 flag 或多余参数 → `kind:'error'`，不静默忽略。
- **仓解析**：只认已登记仓（repos 路由），cwd 最长前缀匹配；多仓歧义要求显式仓名；注册表为空给出加仓提示。
- **并发**：`/lore-sync` 并发时由官方流水线返回 `reason:'busy'`，命令只报告不重试；`/lore-stop` 幂等。
- **服务缺失/端口未知**：`commands`/`systemPrompt` 缺失静默跳过（主功能不受影响）；host webServer 端口拿不到时 `/lore*` 返回人话错误，不猜端口。
- **超时/取消**：桥请求带 AbortController 与超时（status 15s+、step 150s、start 90s），并监听 invocation.signal；取消返回错误文本，不遗留未清理 timer。
- **失败方向**：fail-closed——命令失败只返回错误文本，不自行 spawn 脚本、不读凭据、不写 `.lore`；AI 步骤的峰时/日上限仍由官方流水线闸门拒绝，命令不绕过（除用户显式 `force`）。
- **重启/升级**：无新增持久状态；DSH 若未加载 `commands` 服务则命令不出现但插件其余功能不变；升级 DSH 时需复核 `parseCommand` 名字正则与 `ctx.commands` / `ctx.systemPrompt` 服务名（记录于此）。
