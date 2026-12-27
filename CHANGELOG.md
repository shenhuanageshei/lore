# Changelog

All notable changes to **lore** are documented here. Format loosely follows
[Keep a Changelog](https://keepachangelog.com/); versions follow semver.

## [1.1.0] — 2026-12-27

**DSH 0.4 适配与原生集成、写手模型对齐、wiki 首屏提速；许可证改为 MITNA-1.0。** 同时包含 P5 知识图谱、首页五屏与插画库等 v1.0.0 后的变更。

### 2026-12-27 — DSH 0.4 适配（v0.4.0-rc.1）

**修复（DSH 0.4 兼容性）**

- **工具 schema 收敛到 DSH 0.4 支持的 JSON Schema 子集**（`plugin/dsh/lib/tools.mjs`）：`lore_impact` 的 `depth` / `limit` 去掉 0.4 `assertSupportedJsonSchema` 会拒绝的 `minimum`；正整数约束仍写在参数说明并由执行层校验（非正整数继续返回 `depth/limit must be a positive integer` 错误文本，原有测试锁定）。
- **工具注册 disposer 随插件释放**（`plugin/dsh/lib/index.mjs`）：`apply` 记录每个 `ctx.tools.register()` 返回的 disposer，`dispose()` 时注销八个工具；修复 DSH 0.4 热重载/重装时旧注册残留导致同名注册失败（`name collision`）。
- **声明兼容版本**（`plugin/dsh/package.json`）：新增 `engines.dsh: ">=0.3.0-rc.2 <0.5.0"`（通过 DSH 的 `includePrerelease` 判定，同时覆盖当前 0.3.0-rc.2 与 0.4.0-rc.1）。
- **wiki 服务启动就绪等待放宽到 ~20s**（`lib/serve.js`）：`server.js` 在 `listen` 前同步预热 `pipelineStatus`（本仓实测 ~5.7s），原 ~3s（50×60ms）会把仍在正常预热的子进程误判 `did not bind` 并 kill，导致 DSH 面板自动启动 30 秒超时；等待预算改为 333×60ms≈20s（`readyTries` 可注入用于测试）。新增慢预热 >3s 的真实子进程回归用例。
- **桥端口对账只处理已登记仓**（`plugin/dsh/lib/panel-route.mjs`）：`servers.json` 中未在 `repos.json` 登记的孤儿条目（如历史 `profiles/desktop/.lore`）不再触发 `startRepo` 重启与 30 秒超时告警；修复 DSH 0.4 真机启动后自检出现 4 条重复 `restart-failed` 告警、拖慢桥恢复约 2 分钟的问题（与 `/dsh-lore/start` 的登记白名单同口径）。

**验证**

- 在 DSH v0.4.0-rc.1 源码 checkout 启动临时 host profile 真实加载本插件：`/dsh-lore/selfcheck` 报告 `applyCount=1`、八个工具 8/8 ok、十一条路由、`warnings=[]`；另实测 `lore_map` / `lore_impact` 经 0.4 `ctx.tools.execute` 实际执行返回正常文本、四条斜杠命令可从 `ctx.commands` 查到、`lore:generation-route` 系统提示段存在、`collectLlmChunks` / `collectHostLlmModels` / `firstHostLlmModel` 对真实 0.4 `LlmRuntime`（假 adapter）通过；8 个工具参数/输出 schema 通过 0.4 `assertSupportedJsonSchema`，PTC SDK 对 `lore_impact` 生成有类型的参数（不再退化 `unknown`）。
- 插件单测新增 `schema-subset.test.mjs`（八个工具的 parameters / output schema 全部落在 0.4 支持的子集内；清单 `engines.dsh` 与 bundle/client 声明），并更新 `panel-route.test.mjs` 覆盖释放后同名重注册。

### 2026-12-23 — DSH 命令与官方路线、写手模型对齐、wiki 首屏提速、MITNA 许可

**新增**

- **DSH 原生斜杠命令**（`plugin/dsh/lib/commands.mjs`）：`/lore`（流水线状态/帮助）、`/lore-sync [force] [仓名]`（调用官方 `/dsh-lore/pipeline/step` 桥；未启动时经 `/dsh-lore/start` 启动后重试）、`/lore-stop`、`/lore-ask <问题>`（只读检索）。DSH 命令名不允许冒号，故 Claude Code 的 `/lore:sync` 在 DSH 叫 `/lore-sync`。
- **官方生成路线硬约束**（`plugin/dsh/lib/policy.mjs`）：八个 `lore_*` 工具描述与 `systemPrompt` 常驻段写明只能走设置页/Lore 面板的生成器与流水线桥，禁止读 `~/.dsh/.credentials.yaml` 等凭据、禁止自写脚本绕过、禁止迁移 `.lore`。设计见 [`docs/dsh-lore-slash-commands.md`](docs/dsh-lore-slash-commands.md)。

**修复（写手模型）**

- **mcode 模型清单丢模型 / 冷启动超时**（`server.js`, `parseWriterModels` / `parseMinimaxModels`）：实测本机 `mcode provider list --json` 约 14s 才退出，旧 5s timeout 在 JSON 输出前就杀进程；且 JSON 后还有带 ANSI 的日志让整段 `JSON.parse` 失败。现把 timeout 提到 30s、截取首个完整 JSON 对象，并直接从 `~/.minimax/config.yaml` 的 `provider` + `custom_provider` 受限解析出全部配置模型（无需等慢 CLI）；实测本机 16 个 custom_provider + 4 个 minimax 内置 = 20 个模型，冷启动首次请求即可列出。
- **设置页的模型/强度未真正传给写手**（`lib/syncstate.js`, `lib/backend.js`, `lib/pipeline.js`, `lib/runner.js`, `plugin/dsh/lib/panel-route.mjs`）：流水线 `/lore-sync` 与 auto runner 过去只传 `backend`，mcode 忽略设置页 `model`/`effort`；现新增 `readWriterSelection` 并把设置值透传到写手链。dsh 走插件桥时请求体带 `provider/model` 与 `effort`（宿主 `LlmRuntime.stream` 直接按该 provider/model 派发，`effort` 转为 `reasoningEffort`）；未配置时才回落环境变量/宿主默认。调用会话自身的模型不参与写页。
- **DSH 宿主模型缺少 provider 提示**（`plugin/dsh/lib/panel-route.mjs`）：`/dsh-lore/llm/models` 的 label 改为 `<provider 展示名> · <模型展示名>`，设置页下拉中同名模型可区分渠道（value 仍为稳定的 `provider/model`）。

**性能**

- **`/api/pipeline` 不再卡死整台 wiki**（`lib/manifest.js`, `lib/pipeline.js`, `server.js`）：`makeCountCommitsSince` 对与 HEAD 相同的页面零 git spawn，其他 sha 批量一次 `git log --name-only` 计数；`pipelineStatus` 缓存按输入签名命中后不再每 5s 强制重建，服务启动预热。
- **状态读数轻量路径**（`lib/doctor.js`）：`fuelReadout` 使用轻量 journal 统计，跳过全量噪音/确认派生（实测该路径从 ~11s 降到 ~0.2s）。
- **异步 `/api/writer/options`**（`server.js`）：不再在请求线程同步执行 `mcode provider list`（实测 5s 冷启动），改为启动/后台异步刷新；静态大文本与 map/glossary 响应支持 gzip。
- **首屏并行与延后**（`site/index.html`）：manifest/map/glossary/gates/config/home/schedule 并行加载；`/api/home/failure`、`/api/writer/options`、`/api/sync/status` 移到首屏渲染后；地图连线/术语标注延到首帧后。实测 threat-intel（524 页）浏览器 `lore:first-render` 187ms（优化前约 1.0–2.7s），DSH 插件代理 `/dsh-lore/pipeline` 37–50ms、`/dsh-lore/repos` 5.5ms。

**变更**

- **许可证改为 MITNA-1.0（MIT + NO ANTHROPIC License）**：新增根 `LICENSE`（SPDX `LicenseRef-MITNA-1.0`），`package.json` / `plugin/dsh/package.json` 声明 `SEE LICENSE IN LICENSE`，README 增加许可证说明。该许可为源码可用许可，非 OSI 批准的开源许可。
- 新增依赖 CC Safety Net 的 `~/.dsh/.credentials.yaml` 保护提案（`.artifacts/security-audit-2026-12-23/cc-safety-policy-proposal.json`）；用户应用后常规 shell 读命令触发 `secret.deny-path` 拦截（注意：OS 级/运行时绕过仍不在该工具命令文本分析的覆盖范围）。

### 2026-12-07 — P5 知识图谱 + 首页五屏

**新增**

- **符号级反查**（`lib/symbols.js`，地图 v2 起）：`map.json` 带 `symbols` / `exports` / `imports` / `calls`；`lore symbol <名>` 给定义与使用点，`lore refs <名>` 反向列引用（支持 `--type import|call|all`、`--offset`/`--limit` 翻页）；命中别名按 `import {a as b}` 解析；找不到时给「只是相似，不是命中」的候选。
- **影响面 / 上下文 / 全仓骨架**（`lib/impact.js`，地图 v3 起）：`lore impact <模块> --depth N` 反向多跳（环会终止并报出）；`lore context <模块>` 给层 / 行数 / 上下游 / 外部包 / 该模块的 wiki 页面是否存在；`lore overview` 给枢纽模块（按扇入）与模块级互相依赖。地图 v3 新增 `modules[].loc`（源码行数，查询期零 IO）。
- **首页五屏讲故事**（`lib/homeseg.js` + `lib/home.js` + 壳）：① 这是什么（定位/痛点/使用者）② 业务图（用户视角 + 数据视角两条流程）③ 整体架构（三层 + 每层扇入前 3 + 阅读路线）④ 为什么这么设计（3–5 条带 `符号 @ 文件` 锚点的真实决策）⑤ 怎么达成的（三步机制 + 统计数字置于末尾）。首屏不再出现任何模块数/页数。
- **首页 AI 段的确定性护栏**：`HOME_SEGMENT_SCHEMA` 单一真源；防编造 = 拉丁/代码词逐字查语料 + 中文按「语料 2–6 字 n-gram + 贪心最长匹配」算未覆盖率（>12% 判失败）；任一失败回退到确定性版本（通用两类使用者 + 固定 4/6 步流程，禁截断英文）。
- **首页新鲜度与刷新**：`.lore/wiki/.home.json` 记 `materialHash`（README 正文 + 描述 + 版本 + 层名 + 模块数 + 决策标题，**不含会变的 sha**）、`stale`、`staleReason`；`finalize` 默认零 AI 只做检测；生成走 `lore home`、`POST /api/home/refresh`（串行、忙时返回 busy）或自动档同轮。
- **失败按根因三档**（`lib/failures.js`）：structural（超时 / 哨兵被破坏 / 截断 / 缺头信息 / 后端不可用 / 不合 schema / 防编造不过）**首败即停**并给可执行建议；transient 退避 1h → 6h → 停；self-healing（术语表缺词）自动补候选同轮重跑一次。失败 key 带内容指纹（页面按源码哈希、首页按材料哈希），**前提变了就解锁**；人工重试无视退避。`GET /api/failures` 供页面顶部「需要人工处理」显示。
- **第三套强调色「青绿」**：深色 `#2DD4BF` / 浅色 `#0F766E`，设置页与 `?accent=teal` 生效。

**变更**

- 地图 schema 升 v3；缓存版本同步升级，缺 `loc` 的旧缓存按 miss 重算。
- 冷读者判红门槛（owner 裁决）：`confusing ≥ 3` 条才判红，1–2 条只算改进清单。
- `sync finalize` 默认零 AI（新增 `--with-ai` 才顺带生成首页 AI 段）；提交钩子路径强制零 AI，只做新鲜度检测。

**修复**

- 顶栏「地图」tab 的滚动锚点 `#home-map` 曾缺失 → 点击退化为「回顶部」；已补并加静态断言防漂移。
- 同步状态胶囊的文案映射曾有两份实现（`site/index.html` 内联 + `site/shell.mjs` 导出），现统一复用 `syncPillText` / `syncPillClass`。
- 页面内 markdown 链接的 `href` 加 scheme 白名单（只放行 `#`、`/`、`http(s)://`），`javascript:` 之类按纯文本渲染。
- `HOME.md` 第五屏统计与壳对齐（页数 / 模块数 / 路线步数 / 术语数）。

**已知**

- 本仓 `doctor` 两条自指金丝雀仍红（未装 post-commit hook、capture-rate 2%）——环境事实，非代码回归。
- 计划 §7.5 两条 deferred：`HOME.md` 的「页面数」语义（按模块数兜底 vs 实际 md 文件数）、自动档一轮里 `planSync` 算两遍。

### 2026-12-09 — 输出预算与降级行（t-34）

**新增**

- **工具输出预算闸**（`lib/outcap.js`，纯函数）：聚合工具按序列化字符数封顶 6,000；先瘦身（`extracted=true`、`tourStep=null` 不输出），再字段级丢弃、再条目级截断（模块按扇入扇出、边按字典序、术语按出现页数、命中按分数）；每次丢弃写 `truncated: [{field, dropped, total}]` + `hint`，且说明本身参与长度判定。确定性：同输入同预算逐字节相同。
- **降级行（fail-open）四分类**：数据源缺失 → 既有 `notice`；JSON 坏 / 结构不合规 → `degradation` + `isError:false`；其它 IO 错（EACCES/EISDIR/EBUSY）→ 同样 `degradation`；输入错误（未知模块/页/工具）→ 保持 `isError:true`。
- **字段级契约**：`modules`/`edges`/`tour`/`entryPoints` 必须是数组；缺失或类型错 → 该字段记 `degradation`，**不再用 `?? []` 静默当成「没有依赖」**。
- **`lore_page` 按节边界截断**：独立 20,000 上限（本仓各页最大 8,467，属预防性护栏）；超限只丢整节并列出被丢节标题，单节自身超限才字符截断且带显式标记。

**变更（破坏性）**

- **`lore_ask` 返回值由数组改为 `{ hits: [...] }`**（为过预算闸、并给截断计数留位置）。MCP 客户端若直接遍历返回值需改为读 `.hits`。

**修复**

- `lore_map` 的层摘要改用 `layerSummary(modules)`，不再为层信息白算整张图并多读一次 manifest。

### 2026-12-09 — P5 收尾：插画库 / `lore_graph` / 被动提醒（t-35 / t-29 / t-32）

**新增**

- **类比插画库（t-35）**：`site/assets/illustrations/` 下 **12 张**手绘风 SVG（收银条 / 账本 / 地图 / 管道 / 漏斗 / 齿轮 / 传送带 / 邮局 / 门 / 桥 / 仓库 / 钟），按 `metaphor` 中英关键词匹配；壳用 `fetch` 取回 SVG 文本后 `innerHTML` 注入（**不用 `<img>`**——外部 SVG 经 `<img>` 加载不继承 `currentColor`，深色主题下会看不见）；**匹配不到就不放图**，不占位不报错。`migrate` 递归把 `assets/` 拷进 `.lore/site/`，外部仓拿得到。
- **`lore_graph` 宿主只读工具（t-29）**：`lib/loregraph.js`（只读数据层，复用同一 map 与 6,000 字符预算闸、四类降级）+ `lib/hostadapter.js`（鸭子类型薄壳）。宿主面缺失时**恰好一行 warn、不阻断装配**；卸载幂等零残留。**真机安装属 owner 步骤**，接线指引见 `docs/superpowers/notes/2026-12-09-lore-graph-host-wiring.md`。
- **被动提醒注入（t-32）**：`lore_page` **整档读**（无 `section` 也无 `view`）后附带最多 3 条 `relatedUnread`（`{id,title,why}`，`id` 可直接回喂）；同一对关系**最多提醒 2 次**；带 `section`/`view` 的部分读不解除未读、不注入。读态存 `.lore/.state/reads.json`（gitignored，2,000 条 LRU，坏文件按空态降级、读页照常成功）。

### 2026-12-09 — 地图读取收敛到 `lib/mapload.js`（H）

**变更**

- 地图数据的「读取 / 字段级校验 / 条目级校验 / 降级文案 / 最小骨架」从 `lib/mcp.js` 与 `lib/loregraph.js` 各自的副本**收敛成一份实现**（`lib/mapload.js`），两个消费端只 import，不再各自维护文案与规则。

**修复**

- `lore_map` / `lore_tour` 遇到条目结构不合规（如 `modules: [null]`、`entryPoints: [null]`）时**由抛 TypeError（`isError:true`）改为降级**（`isError:false` + `degradation` 文案点名被跳过的条数）——此前只有宿主侧的 `lore_graph` 做了条目级校验，MCP 侧漏了。
- 合法空图（`modules: []` 且一条没丢）与「条目被过滤光」分开处置：前者正常返回空图并给 note，后者按数据源不可用降级。

### 2026-12-11 — 插件/后端收尾（可诊断性与解析口径）

- `lib/payloads.js`：输入错误统一打结构标签 `err.code='lore-input'`（导出 `isInputError`），**分类靠字段不靠文案嗅探**，与 §7.15 的纪律一致；错误文案逐字不变。
- 插件：错误文本带工具名前缀（`lore_page: …`）；输入错误不告警、意外异常恰一行 `console.warn`；`loreRoot` 本期**显式不启用**（非空只告警，自动发现见台账 t-60）；`dispose` 后清掉幂等表条目（热重载可重建工具与路由）。
- `lib/backend.js`：dsh 文本兜底**优先按 `=== summary` 标记切**（无标记才退回首个 `{`；有标记但解析失败不再回退，避免用半截推理掩盖问题）；`modelReplacement` 显式 typeof 链（对象取 `modelId`/`to`，空串与无字符串键一律走旧逻辑）。

### 2026-12-11 — DSH 工作台看板（wiki 嵌入）

**新增**

- 插件 `plugin/dsh` 增加**工作台看板**：侧栏一项「Lore」+ 主区整页嵌入当前仓的 wiki（`sidebar.panellist` + `main` 槽位，手写 CJS bundle 免构建）。
- 嵌入走 **iframe 直连** lore 服务器（`http://127.0.0.1:<port>/site/`）：壳是根绝对路径的 SPA，走宿主前缀代理会让 `/api/*` 与页面链接 404（只剩空骨架），故不做代理；代价是父页面读不到 iframe DOM。
- 宿主只新增一个极小端点 `GET /dsh-lore/repos`：合并 `~/.lore/repos.json` 与 `servers.json`，返回 `[{name,loreDir,running,port,url}]`；非 GET → 405，注册表坏 → 空数组+note（不 500）。
- 掉线处理：iframe 8s 未 load 显示人话提示 + 重试；未运行的仓给出 `node lib/serve.js start --lore <loreDir>`。

### 2026-12-11 — DSH 原生插件（六个只读工具）

**新增**

- `plugin/dsh/`：DSH 插件包 `@dsh-external/dsh-lore`，把 lore 的查询能力做成**宿主原生工具**——`lore_graph`（图查询）、`lore_map`、`lore_tour`、`lore_page`、`lore_ask`、`lore_glossary`。agent 在 DSH 里可直接查结构，不必先 grep。
- 插件**只读**：不写文件、不建索引；项目缺 `.lore/map.json` 时回一句「先跑 lore map」。工作区取 `session.header.cwd`，**不回落 `process.cwd()`**。
- `lib/payloads.js`：把 MCP 的五个载荷构建抽成**宿主无关层**（`lib/mcp.js` 只留 stdio 框架），MCP 与 DSH 插件共用同一份实现，避免两份口径。

**安装**：profile `package.json` 加 `"@dsh-external/dsh-lore": "link:<lore>/plugin/dsh"` + `dsh.profile.bundles` 追加包名 + `pnpm install` + 重载。详见 README「在 DSH 里装 lore 插件」。

### 2026-10-19 — 历史修复记录

**三处静默故障 + 一处自我破坏循环**（2026-10-19 → 10-20 的排查与修复）

- **auto 档在 main 分支上「每页必失败」**（`lib/backend.js`）：claude 调用的 argv 顺序是
  `['-p', '--allowedTools', …, '--disallowedTools', …, prompt]` —— **prompt 排在可变参数旗标之后**。
  `--disallowedTools` 是可变参数，prompt 被逐个空格切开当工具名校验 → claude 拒启，报
  `Permission deny rule "你是" matches no known tool`。**这条 bug 在 main 上从 2026-07-19 活到 2026-10-19**
  （修复提交 `cb277d9` 写了但从未合进 main，直到 10-19 的一次 pull 才第一次进来），
  期间把 `mal-analyze-cli` 的自动重写打瘫 **75 天、27655 次**。已把 prompt 移到 `-p` 之后。
- **`component` 轴的 prompt 漏了「出图」要求**（`lib/backend.js` `axisPrompt`）：`flow`/`HOME` 轴都写了出图，
  只有 component 轴没写；而 `lint` 的 `lintMissingDiagram` 对**所有** component/flow 页强制要求 mermaid。
  → **自我破坏循环**：auto 档重写 component 鸟瞰页必然抹掉图 → lint 报红 → 壳徽标提示排队 →
  auto 档再重写 → 永远缺图。已把出图要求抽成 `DIAGRAM_NOTE` 由 component/flow 共用
  （含 5–15 节点区间与「标签里不许裸 `"` / `<`」的约束），并加测试把
  「lint 判缺图的轴必须在 prompt 里要求出图」钉死。
- **doctor 的时间炸弹**（`lib/cli.js`）：断流天数按真实时钟算，而测试夹具把「现在」写死 2026-09-10
  → 2026-10-10 之后那条用例必然变红。新增 `--now <iso>` 注入「现在」；给了却没值 / 解析不了
  → 用法错误 exit 1，**绝不静默回落成真实时钟**（回落 = 注入被悄悄忽略 = 本仓最忌的「安静地不工作」）。
  缺省行为不变。
- **`sync/mode` 的 400 文案还停在 B1 口径**（`server.js`）：文案说「auto 非法」，而 `lib/syncstate.js` 的
  `MODES` 早已放行 auto。用户在把一个**合法**的 mode 改错时看到「auto 非法」的提示。已与 `syncstate.js` 对齐。
- **hook 桩在 git 仓库的子目录里 init 时会写错 `.lore`**（`lib/migrate.js` `renderHookStub`）：桩原来用
  `$(git rev-parse --show-toplevel)` 在运行时猜仓库根，而 `.lore/` 的位置由 **init 时的 repoRoot** 决定。
  两者不一致时（`/lore:init` 跑在子目录里），hook 把原子写到**另一个 `.lore/`**——捕获没断，但
  wiki 读的是子目录那份 → **页面的决策史永远是空的**。
  2026-10-20 实测（threat-intel）：747 条原子全写在主仓根（且未被 git 跟踪、随时会丢），
  wiki 一条也读不到，页面上的「决策史」只有 2 条，而真相全在隔壁目录躺着。
  修法：桩改用 init 时的 repoRoot **绝对路径**（`repoRoot` 缺省时保留旧写法，兼容既有调用方）。
- **新增 dsh 后端**（`lib/backend.js`）：auto 档不再依赖 Claude Code。`dsh headless <task>` 是 DeepSeek
  Harness 的 headless 模式（"answer one task, print the result, and exit"），与其它后端同一契约：
  prompt 进、整页 markdown 出（stdout）、诊断走 stderr。三个实现要点：**prompt 走 stdin**（不进命令行
  → 零转义、零 32K 上限、零注入面）· **shell: true**（Windows 上 dsh 是 .cmd，execFile 跑不了）·
  **凭证兜底**（`DEEPSEEK_API_KEY` 不在环境里时从 `~/.dsh/.credentials.yaml` 的 refs 段读）。
  另：**stderr 只取尾部 6 行**喂给 `classify`——dsh 把几百行 reasoning 打到 stderr，整段喂过去会被
  噪音里的偶然字样误判成 auth 类，该 failover 的不 failover。探测序改为 `dsh` 优先；
  config 的 `backend` 字段仍可钉死具体后端。端到端实测 245.8s/页（claude 实测 228–594s/页，同形）。
- **行尾统一 LF**（`.gitattributes`）：`core.autocrlf=true` 把源码 checkout 成 CRLF，带 shebang 的文件
  （`lib/cli.js`、`scripts/*.mjs`）在 POSIX 上失效，逐字比对型断言也会无端变红。
  加 `* text=auto eol=lf`；仓库无 .cmd/.bat/.ps1 等必须 CRLF 的文件，无副作用。
- **锚点口径统一到文件级**（owner 2026-10-19 定案）：实测全库 5 个带行号的锚点 **100% 漂移**（+9 到 +139 行），
  文件级锚点 0 个——行号是零价值信息。`lib/resident.js` 的约定文案改成 `fn @ file`（这是约定的**唯一源头**，
  CLAUDE.md / AGENTS.md 同源渲染）、`lib/evidence.js` 的账本人读渲染只给文件级定位并显式标注
  「行号 N 为生成时记录，可能已漂移」、`test/resident.test.js` 加一条**行为**断言（不许再出现带行号形态）。
- **`backend: dsh` 钉不死**（`lib/syncstate.js` `BACKENDS`）：白名单是 `auto|claude|codex|opencode`——**漏了 dsh**。
  于是「钉死 dsh」这条诉求被**静默**吃掉两遍：读的时候 `readSyncConfig` 判非法 → 回落成 `auto`，
  **不报错、照跑**（探测链第一个恰好也是 dsh → 看不出问题，只在 dsh 挂了、要 fallback 到 claude 时才暴露）；
  写的时候 `writeSyncConfig` 直接 throw → 控制台「保存参数」选 dsh 存不进去（400）。
  后端层其实完全支持（`resolveBackendChain('dsh')` → 单后端、无 fallback），只有这层白名单挡着。
  已把 `dsh` 加进白名单，同步修错误文案与壳的后端下拉框（`site/index.html` 原先也没有 dsh 选项）。
- **auto 档把深度页的「机制档」削掉了**（`lib/backend.js` `axisPrompt` + `lib/runner.js` `qualityGate`）：
  prompt 只说「机制档」，而 lint（`lintMissingMechanism`）认的是字面量 **`## 机制详解`**——两者对不上，
  质量门又不管这一项 → auto 档每次重写深度页都把机制档削成别的标题（`## 机制档` / `## 架构图`）
  → lint 报缺机制档 → 壳徽标提示排队 → auto 档再重写 → 还是缺。**这是第二个自我破坏循环**。
  2026-10-23 实测：threat-intel 15 个深度页 + mal-analyze-cli 3 个被 auto 档重写后全丢了机制档——
  **15 个不合规页 100% 都是被 auto 档动过的，没被动过的一个都没坏**（机制档内容 400–950 行还在，
  只是标题名不对 → 修起来是改名，不是重写）。
  这与 2026-10-19 修的「出图」是同一个缺陷的另一半：**图那半边修了，机制档这半边没修**。
  修法：① prompt 给出字面量 `## 机制详解`，且绑在 `kind==='deep'` 上（与 lint 对「深度页」的定义同源，
  鸟瞰页不要求）；② 质量门加一检——深度页缺 `## 机制详解` → 写盘前拒（坏页不许落盘，旧的好内容保住）；
  ③ component 轴补上分层要求（`LAYOUT_NOTE` 原先只给 theme/flow）——实测有深度页被重写成
  36KB 却只剩 1 个 `###` 的连续大段。
  另：修 17 个被削页（改名）+ 1 个被削掉架构图的页（按真实状态机重画）。
- **捕获闸门**（`.lore/config.yml`）：配 `capture_rate_min: 5` / `gap_days_max: 30`。此前闸门是
  「未配置阈值 → 不阻断」= 仪表没接——本机 post-commit hook 一直没装，捕获断了 38 天都没人知道。
- **跨 root 同基名 deep 会丢掉一页的源范围**（`lib/lint.js` `componentScopes` + `lib/sync.js`
  `planSync`/`finalizeSync`）：`config.deep` 里两个不同 root 下的同名模块（如 `m3_nlp/pipeline.py` 与
  `m4_report/pipeline.py`）解析出**同一个页 id** `component/pipeline.md`，而「页 → 源范围」是
  **last-wins 覆盖** → 只登记一个源。后果链：另一个源改动时，lint 不报 stale、壳徽标显示「最新」、
  该页也不进重写工单 → **合并页静默失鲜**（内容过期但没人知道）。真实事故：threat-intel 的
  `component/pipeline.md` 正是这种合并页。另：`planSync` 还会给同一页产出**两条同 path 工单**，
  白吃 `max_pages` 名额。修法：`lib/source.js` 新增 `groupDeepEntriesByPage`（一页 ↔ 一组源文件），
  三处口径统一取**并集**；工单加 `sourceFiles` 字段并对同一页只产一条；后端 prompt 的「源码入口」
  改为直接列源文件（比「属于哪个目录」更能省掉 LLM 瞎找）。

**测试**：`node --test` 871 项 / 871 通过 / 0 失败（此前 862 项 / 862 通过 / 0 失败，本轮 +9 条行为断言）。

**auto 档 24 小时重写风暴：worktree 共享 hook + `GIT_DIR` 泄漏 + stale 方向反了**（2026-11-30 threat-intel 事故）

- **stale 把「HEAD 领先」当成「页面落后」**（`lib/manifest.js`）：`rev-list --count <page_sha>..HEAD` 只在
  page_sha 是 HEAD 祖先时才有「落后 N 个提交」的语义。页面 `code_sha` 被写成 origin/main 的提交（非祖先）
  后，数出来的是「HEAD 领先它 36」→ 被当成 `stale=36 ≥ 阈值 15` → auto 档每轮必选中、永不收敛。
  新增 `makeIsAncestorOfHead`（按 sha 记忆），非祖先一律按 0；lint 的 stale 走同一判定。
- **finalize 沿用被污染的指纹**（`lib/sync.js` `resolveProseSha`）：正文 hash 未变时沿用上一轮 `prose_sha`——
  一旦指纹被写成非祖先 sha 就永久锁死。改为「hash 未变 **且** sha 是 HEAD 祖先」才沿用，否则重盖当前 HEAD
  （finalize 自带自愈，不必人工清指纹表）。
- **轮间冷却以「轮开始」计时**（`lib/runner.js`）：一轮 `max_pages × per-page` 可达 100+ 分钟，用开始时间算
  冷却等于没有冷却——跑完时早已超过 debounce，立刻接下一轮（实测 27 轮/天）。`appendAutoRun` 新增 `ended`，
  `tickAuto` 改用 `runEndedAt`（旧记录用 `ts + total_ms` 推导，兼容历史 ndjson）。
- **post-commit hook 泄漏 `GIT_DIR`**（`lib/hook.js`）：git worktree 与主检出共享 hooks 目录，hook 环境里
  `GIT_DIR` 指向**被提交的那个 worktree**；后台 finalize 继承后，用 worktree 的 HEAD 给主树 wiki 盖章
  （主树 HEAD `cee9213f`、页面被盖成 worktree 的 `f0568da7`，已用 `GIT_DIR=… git rev-parse HEAD` 复现）。
  新增 `cleanGitEnv`，spawn finalize 前剥掉 `GIT_DIR / GIT_WORK_TREE / GIT_COMMON_DIR / …`。
- **worktree commit 触发主树 auto**（`lib/hook.js` `maybeRefresh`）：新增 `isPrimaryCheckout`——优先看 hook
  注入的 `GIT_DIR`（dsh 用 `git --git-dir=<worktree>/.git` 在任意 cwd 提交，只看 cwd 会误判成主检出），
  与 `git-common-dir` 归一化比对；判定放在 mode 检查**之前**（notify 档同样会 spawn finalize）。
  链接 worktree 的 commit 不再写 pending、不再跑 finalize。
- **LLM 自行填 `code_sha`**（`lib/backend.js` `axisPrompt`）：prompt 只要求保留 title/summary，模型把正文里
  读到的 origin/main sha 抄进 frontmatter。改为「frontmatter 只写 title/summary，`code_sha / last_updated /
  atoms / commits` 由 finalize 机械盖章」。
- **切档丢参数**（`lib/syncstate.js` `writeSyncMode`）：此前覆盖式写整个 `sync.json`，控制台切一次
  auto→notify→auto 就把 `debounce_minutes / max_pages / stale_threshold / backend` 全抹回默认。改合并写。

**实测（threat-intel）**：事故期间 24h 13 轮、112 次 dsh 调用、779 分钟纯重写；7 个 theme 页 stale 恒 36，
HOME 两天被重写 21 次。止血后 `mode: notify`、无 runner、theme 页 `stale=0`、指纹 5 个 distinct sha 全为
HEAD 祖先；在真实 hook 环境（`GIT_DIR` 指 worktree、cwd 主树）下 `maybeRefresh` 返回 `linked-worktree`、不再 spawn。

**测试**：`node --test` 881 项 / 880 通过 / 1 失败（`doctor.test.js` 的 CLI 端到端——本仓 journal 断流 38 天
触发 doctor 捕获闸门；用 `git stash` 暂存本轮 lib 改动后基线同样失败，非本次引入）。

## [1.0.0] — 2026-12-05

**页面重设计：地图册式阅读台。** 从「多轴合成页」改为「确定性骨架 + 薄 prose」——地图由程序算出，AI 只写四段，页面由引擎拼装。设计：`docs/superpowers/specs/2026-12-04-lore-wiki-redesign-design.md`；实施计划：`docs/superpowers/plans/2026-12-04-lore-wiki-redesign.md`。

### 新增

- **代码地图**（`lib/map.js`，零 AI）：六语言内置抽取 → import 解析 → 模块聚合 → BFS 拓扑 → 三层分桶 → 入口打分 → 5–15 步路线；`map.json` 进 git；缓存键 = 路径 + size + mtime + 抽取器版本，损坏可降级且可见。
- **四段契约**（`lib/write.js`）：AI 只写 `summary` / `analogy` / `thirtySeconds` / `pitfalls`，JSON Schema 单一真源；越界闸跑前跑后指纹比对；模型被替换可见。
- **页面组装**（`lib/assemble.js`）：8 个编号节 + 右栏；决策史由引擎物化，不经过模型往返。
- **六类 stale**：`new` / `source-changed` / `user-requested` / `cold-reader-failed` 叫 AI；`map-changed` / `glossary-changed` 只重算机械段。
- **五道确定性闸**（`lib/lint.js`）：结构 / 术语 / 类比 / 长度 / 决策史 + `gates.json` 处置记录；`lint.passed` 才是通过线。
- **冷读者小测**（`lib/coldreader.js`）：复述 + 确定性判，首版只报 warn，连续 2 次失败标 `blocked`。
- **术语表**（`lib/glossary.js`）：程序抽候选、AI 写一句人话，每批 ≤30，`sourceHash` 幂等。
- **壳**（`site/`）：深色电光蓝默认 / 浅色琥珀金可切、`?theme=` 生效；正文 980、三档断点；首页分层地图可点选搜索；术语表与设置页。
- **server 五端点**：`/api/map`、`/api/glossary`、`/api/gates`、`/api/config`、`/api/backend/probe`，动态内容 `no-store`。
- **MCP 五工具**：`lore_tour` / `lore_map` / `lore_glossary` / `lore_page` / `lore_ask`。
- **写手**：`mcode`（`--output-schema` 强约束，默认）+ `dsh`（文本兜底，同一 schema 校验）。

### 变更（破坏性）

- wiki 页结构改为 8 个编号节，页面路径 `.lore/wiki/component/<module-id>.md`；`.lore/wiki/` 不再进 `.gitignore`（页面随 git 跟踪，fresh clone 直接可读）。
- MCP 工具收敛：`lore_neighbors` 删除，能力并入 `lore_map(module)`。
- 后端：`claude` / `codex` / `opencode` 链保留代码但默认不启用；配置面只有 `mcode` / `dsh`。

### 移除

- `lib/host.js`、`lib/i18n.js`、`lib/translate.js`、`site/mermaid.min.js`；`theme` / `flow` 轴与 mermaid / 缺图 / 机制档闸；`.graph.json` 产物；多宿主 `CLAUDE.md` 生成（resident 只写 `AGENTS.md`）。

### 已知

- 本仓 `doctor` 的 2 条自指金丝雀仍红：post-commit hook 缺失 + journal 断流（环境事实，非代码回归）；装上 hook 并恢复捕获后转绿。

## [0.12.0] — 2026-09-10

**壳：浅色精密工作台**（设计 §5 落地；计划 `2026-09-10-lore-shell-light-workbench.md`）

- **视觉地基**（设计 §5.2 tokens）：旧视觉语言换成浅色精密工作台——13 个色值逐值落地（弱色 `#6B7280` 白底 4.83:1，达 WCAG AA）、默认主题改 `light`（dark / sepia 保留并重映射到新 token 角色）、正文列宽改 `ch` 定宽 ≤76ch、圆角 / 阴影 / 缓动按 §5.2 表。**零外部资源引用**（字体走字体栈，不引 CDN）。
- **快捷键栏 F1–F5**（§5.3）：F1 回首页 · F2 聚焦搜索 · F3 滚到决策史 · F4 开关右侧检查器 · F5 触发重写（恒 `preventDefault`，`Ctrl/⌘/Alt` 组合键仍让给浏览器）。**有内容的键才注册**，无内容不注册——不制造死键。
- **底部状态行 + 燃料读数**（§5.3 / §5.5）：`CAPTURE OK / 未捕获 / unknown · 决策捕获率 N% · 断流 N 天 · N 页 · 队列 N · HH:MM`。「队列 N」**可点击**打开同步面板（§5.5 硬要求：状态行必须可操作，否则是装饰性遥测）。读数取不到一律渲染 `unknown`，**绝不用 0 冒充**（0 是「测出来是零」，unknown 是「测不出来」）；`capture_state` 另分 `none`（能测但从未捕获过——正是「hook 断流三个月」那种最危险形态）与 `unknown`（测不出），两者混同就是把最危险的失败模式藏起来。
- **两个专属视觉**（§5.4）：① **源码锚点 = 引出线注记**——正文角标 + 右侧注记栏，点角标高亮对应注记（键盘 Enter/Space 亦可）；② **决策史 = 修改记录表**——`版本 / 日期 / 变更与原因`。版本列取短 sha，无 sha 的原子用 atom id 兜底（实测唯一的多原子提交恰好全无 sha，只靠日期会撞车）；atom id 另挂 `title` 属性供对照 `lore confirm <atom-id>`。
- **锚点两形态都收但区别渲染**：`fn @ file:line` 按生成时行号原样渲染；`fn @ file` 也渲染但**不显示行号**并显式标注「源未给行号」——没有行号就不假装有（不变量⑧）。正则要求完整文件扩展名，杜绝 markdown 硬换行碎片（如 `lib/sync.js` 被截成 `lib/sync.j`）被误渲染成注记。
- **`fuelReadout`**（`lib/doctor.js`）：抽出 `captureReadout` 作为窗口捕获率与断流的**唯一派生点**，`diagnose` 与 `fuelReadout` 共用——两处各算一遍必然漂移。`GET /api/sync/status` **新增** `fuel` 字段（既有字段一字不动），live 实测与 `lore doctor --json` 四个数字逐个相等。
- **热路径性能**：fuel 与 budget 两条派生各自同步 spawn git，实测每请求阻塞事件循环约 1s，而壳每 15s 轮询一次 status。两条路径各加短 TTL 缓存（缓存键含 `exec` 维度，与同文件 `versionStamp` 缓存同构）后，**热态 850ms → 5–7ms**。
- **per-repo 跨仓搜索同源化**：原先跳转根与 fetch 根混用，跨端口拉 manifest 被 CORS 静默拦死，且退化成按键级重试风暴。新增同源只读路由 `/cross/<repo>/wiki/.manifest.json`（数据源为本机注册表、不经过 portal），并把失败分为「确定性失败不再重试」与「瞬时失败带 30s 退避」。**刻意不开 ACAO 头**——那会让本机任意端口的任意页面读走本 server 的全部响应。
- **健壮性**：`boot()` / `route()` / `pollTick` 的容错对齐（manifest 取不到不再让整壳停在死骨架；页缺失不再把 `not found` 当正文渲染；并发切页加序号丢弃过期渲染）；两个请求处理器加顶层兜底，未预期抛错回 500 而非 `unhandledRejection` 击落长时进程。
- **测试**：新增约 73 项（769 → 842），多轮修复均带**变异对照**（改回旧实现 → 测试必失败），确保断言咬住行为而非字样。

**验收边界（如实记账）**：§5.5 的交互层（F1–F5 点击、F4 开关、`[`/`]` 翻注记、窄屏视觉、per-repo 跨仓搜索的浏览器路径）**只有静态与纯函数证据，无实机浏览器验证**——本环境 headless Chrome 产不出 DOM。交付台账、逐轮评审的根因与处置见 `docs/superpowers/plans/2026-09-10-lore-shell-light-workbench.md` §9。

## [0.11.0] — 2026-09-10

**人读理解层地基：⓪ 数据与证据地基 + ① 证据清洗与确认**

- **六类原子 schema 与写前校验**（`lib/atom.js`）：`decision|rejected|correction|question|evidence|pitfall`（`commit` 保留为 legacy）；`status` 四态；机器来源写入恒为 `draft`，只有 owner 的直接动作能产生 `confirmed`；`ts` 收紧为补零 ISO-8601；所有原子经 `lib/journal.js` 统一校验，非法原子**拒绝落盘**并给可读错误。
- **写入侧纪律**：`stripTrailers` 前移到写入侧——剥掉 commit trailer 后为空则**不写 `why` 键**；历史 127 条只降权、不删除、不做 LLM 回填。
- **踩坑入库**：接线 config 里长期失效的 `journal.mine: [..., claude_md_pitfalls]`——CLAUDE.md / AGENTS.md 的「问题/修复/预防」抽成 `kind:pitfall` 原子（内容 hash 幂等、同源去重）。
- **统一 CLI**：`node lib/cli.js <verb>`（`visit|read|blackbox|human export|human clear|confirm|evidence|doctor|budget`）+ `package.json` 的 `bin: lore`；旧 `lib/*.js` 入口行为不变。
- **噪音分类器**（`lib/noise.js`）：给原子标 `none|low|high`（trailer-only / 模板文本 / 重复摘要），`doctor` 报分布。
- **确认闭环**（`lib/confirm.js`）：`lore confirm <atom-id> [--by <who>] [--verdict confirm|dispute]` 以 `kind:'confirmation'` **追加**记录，原原子字节不变；有效状态由最新确认派生；默认署名 `unattributed`（**机器不可冒充 owner**），`doctor`/`evidence` 单列未署名与坏确认记录。
- **证据账本**（`lib/evidence.js`）：`lore evidence [--json]` 为每条结论列来源 / 定位（`refs.anchors`）/ 时间 / 置信 / 确认人；无锚点显式标「未验证」。
- **体检**（`lib/doctor.js`）：hook 指向、上次捕获、断流天数、决策捕获率（**窗口率 + 累计率**）、噪音分布、确认计数、坏行；`--json`；阈值可配，低于阈值**非零退出**。
- **成本账本与预算闸**（`lib/cost.js`）：每次 LLM 调用记账（后端不回报 token 时留空不伪造）；每版本预算支持 `tokens|calls|ms`，超限时 auto 不启动，原因经 `/api/sync/status` 与壳状态灯可见。
- **per-human 存储**（`lib/human.js`）：`.lore/human/{visits,read,blackbox,checks}.jsonl`，默认不进 git（自动 ignore），可导出（带 schemaVersion）、可清除。
- **壳打开传感器**：`POST /api/human/visit`（localhost-only）+ 壳自动记录；portal 形态下 base 正确推导（修此前恒 `no-manifest`、零 visit）。
- **agent 代捕获约定**：resident 区块（CLAUDE.md / AGENTS.md 同源渲染）新增「做出非显然决策时追加 `kind:decision` 的 draft 原子」规则与 `lore note --draft` 示例。
- **resident 刷新域修复**：`alignResidentAssets` 改为刷新所有**已存在**的 instruction file（此前只刷已启用宿主，导致 AGENTS.md 统计长期停在旧值）。
- **文档**：新增设计 `2026-09-09-lore-human-comprehension-and-shell-design.md`（含壳设计与 8 条不变量）、实施计划 ⓪/①、可交互壳原型 `notes/2026-09-09-lore-shell-light.html`。

**本仓库自举实测**：522 原子 · decision 2 · pitfall 11 · trailer-only 127 · 噪音 high 131 / low 76 / none 315 · 未署名确认 1 · 坏确认 0；`node --test` 769 项 / 768 通过 / 0 失败。

## [0.10.0] — 2026-08-06

- **主题多源深度页**（`axes.theme.deep`）：父主题下按分组声明多源子页（`theme/<parent>--<child>`，规范 id `parent--child`）。子页独立源级陈旧度、按 commit 触达源文件的决策史过滤、机制级质量门（`## 机制详解` + mermaid 架构图 + 父子双向链接 lint）；manifest / 图谱 contains 边 / INDEX 嵌套 / 侧栏嵌套 / MCP 元数据全链路可见。
- **docs 解析器块级作用域修复**：`parseConfigDocsAxis` 只认 `axes.docs` 子块——theme-deep 子记录的 `sources:` 不再劫持 docs 轴。
- **零依赖 glob 源解析**：`git ls-files :(glob)`（gitignore 感知、`-c core.quotePath=false` 保非 ASCII 文件名、symlink/junction 逃逸拒绝、预算常量 200/200/1000 fail-closed）。
- **受管孤儿删除**：配置移除子页 → 受管页 + 翻译 sidecar 自动删除；手写页保留但排除出导航并报 `theme-deep-orphan`。
- 顶层主题 id 含保留分隔符 `--` → 非阻断 `theme-id-reserved-separator` 警告。

## [0.9.0] — 2026-07-19

- 多宿主兼容：Codex + opencode 全面对齐（`lib/host.js` 能力矩阵 + `node lib/host.js install codex opencode` 机器层安装）
- AGENTS.md 注入（与 CLAUDE.md 同 LORE_RESIDENT 机制）；codex/opencode 全局命令 + 全局 MCP 注册（改前自动 .lore.bak 备份）
- auto 档多后端：claude/codex/opencode 三后端 + provider 感知探测 + 不可用类 failover；`.state/sync.json` 增 `backend` 配置，控制台加下拉
- opencode/codex prompt-hook 软档封顶（无 UserPromptSubmit 等价机制）

## [0.8.2] — 2026-06-24

- **runner 重写页面 LLM 尝试 Write 工具而非输出 stdout**：LLM 调 Write 被 `--allowedTools Read,Grep,Glob` 拒绝后 stdout 只剩 "awaiting permission" 消息，质量门 `frontmatter missing title/summary` 全挂（analyst/theme/flow 页 100% 失败，只有偶然输出格式正确的 cli-local-agent-flow 幸存）——加 `--disallowedTools Write,Edit,Bash` 显式封杀 + prompt TAIL 强制指令「绝不调用写盘工具」。

## [0.8.1] — 2026-06-13

- **docs 轴在子目录项目上重生**（threat-intel 连环暴露：74 篇文档一篇没收 → 全堆一组 → 元文档找不到）：
  - **docs 自动发现**：`discoverDocs` 探测文档目录（不止根 `docs/`，含子目录如 `<pkg>/docs/`）+ 元文档位置（子目录的 CHANGELOG/README/ROADMAP），init 写进 config；排除 node_modules/.build/dist/worktrees 噪音。
  - **docGroup 通用化**：从「只认 lore 自己 superpowers 路径」改为元文档独立置顶组 + 语义子目录段映射（specs→设计 / plans→计划 / debugging→调试 / api→接口 / architecture→架构 / notes→笔记 / 其余→其它）。
  - **元文档收录**：changelog/readme/roadmap extractor 支持子目录；changelogExtractor 放宽兼容 `## 标题 (date)` 风格（不止 Keep-a-Changelog `## [version]`）。
  - **theme/flow 排版标准**：单档页要求 `###` 小标题分层 + 列表/表格，杜绝大段密集文字（axisPrompt + sync.md）。dogfood：threat-intel 84 篇文档分 7 组、CHANGELOG/README 进「项目状态」置顶组、theme 4 页 + flow 3 页重排分层。

## [0.8.0] — 2026-06-12

- **runner 可靠性包**（threat-intel 真实战场尸检驱动，四病灶全修）：
  - **token 态重写**：物化决策史哨兵区（可达 95K）不再过 LLM 往返——prompt 要求输出单行 `{{LORE_JOURNAL}}`，finalize 重新物化。根治 3/5 超时，输出量降约 20 倍。
  - **质量门对等比较**：防截断阈值改在 token 态比较（两边剥哨兵区）——物化态旧页 vs token 态新页直接比长度必误杀（实测 96K vs 5K 被拒）。
  - **轮间冷却**：失败页留队时队列时间戳恒旧，ticker 每分钟重启失败轮（实测 5 分钟 3 轮重试风暴）——上次 run 距今 < debounce 一律不再触发。
  - 失败原因记 stderr 300 字符（原 80 字符只是命令行回显，等于零信息）。
- **重写标准加「枚举完整性」**：入口全景/dispatch 表/跳过原因全集必须出表——对照实验实证清单型事实是 wiki 相对源码的最高价值内容（源码组 43 次工具调用 vs wiki 一张表）。
- **自动迁移**：引擎升级后 repo 内资产随下次 finalize 自动收敛（壳/hook stub/.mcp.json/CLAUDE.md 节/config 补缺块），无需重跑 init；`node lib/migrate.js <repo>` 可手动触发；一次性动作（config 块/resident 首装/gitignore/gitattributes）记 .state/migrations.json，用户删除不复活。
- **facts-only git 边界**：`.lore/wiki/`、`.lore/site/` 不再进库（生成物，clone 后 /lore:sync 再生）；journal/config 保留进库；journal ndjson 启用 `merge=union`，多机各自 commit 不再冲突。
- **活 wiki 三缺口**：serve 默认 node（python 须显式 --python）；`node lib/portal.js autostart` 开机自启；auto 重写工单扩到 theme/flow/HOME（stale≥阈值入单，prompt 按轴分支）；壳 stale 徽标点击即排队重写。
- hook stub 不再「装过就永不更新」——引擎路径/stub 文案变更自动刷新（含 lore 标记才动，foreign hook 永不碰；首装仍只在 init）。
- fresh-clone 引导：CLAUDE.md resident 节与 lore_ask 在 wiki 缺失时提示先跑 /lore:sync。

## [0.7.0] — 2026-06-11

### 新增
- **同步控制台 B1** — 档位 `manual`/`notify`（`.state/sync.json`，per-machine，hook 真读分流）；控制 API（status / mode / config / finalize / rewrite-requests / runs，localhost-only + `safeWikiPage` 防越狱）；壳顶栏状态灯（🟢/🟡/⚪/🔵 四态）+ 下拉面板 + `#console` 整页；manifest 轮询（15s 慢 + 操作后 1s 快）自动刷新灯/侧栏 + 当前页「⟳ 内容已更新」提示条；重写排队（ndjson 队列去重，按钮三态反馈）。`serve --node` 给单语仓库启用控制 API。
- **自动重写 B2** — `auto` 档兑现「wiki 永远新鲜」：hook 只写 pending 时间戳；ticker（60s）统一判静默期（默认 10min，可配）/ 每日 schedule / 防叠跑 → spawn runner；runner 串行调**只读 claude CLI**（`--allowedTools Read,Grep,Glob`，stdout 收文，写盘权在 runner）→ 机械质量门（frontmatter / journal 哨兵 / mermaid 五检 / 防截断）→ 过门写盘 → `auto-runs.ndjson` 历史 → finalize 收尾。重写队列非空也触发（排队即意图）。控制台可编辑 auto 参数（静默期/定时/单次页数）。e2e 实测：真 claude 后台 8 分钟重写 23KB 鸟瞰页，1/1 过门。
- **docs 轴重构（C-呈现②）** — 侧栏三组分流：「📌 项目状态」（changelog/ROADMAP/pitfalls）置顶常开；「📐 设计与计划」spec↔plan 按 date+slug 配对成行（plan 徽标直达）默认折叠；「📝 notes」折叠。折叠态 localStorage 记忆；搜索穿透折叠组（搜索域含英文 slug）。group/paired_plan 由 docs.js 物化进 frontmatter，manifest 组间排序单一来源。
- **portal 进化** — ① 写面翻转：全部本地 API 抽成共享 `handleApi(root,…)`，portal 剥 `/<name>` 前缀按 repo 转发（同 localHost 防护，写面限对应 repo 的 `.state`）——控制台在 portal 下完全可操作；② portal 接管全部登记仓库的 auto ticker（每 tick 重读 registry）；③ 壳内仓库切换：🏠 + repo 下拉，per-repo 与 portal 双形态（per-repo 经 `/repos.json` 获知 portal 端口跨端口跳转）；④ **跨 repo 全局搜索**：搜索词懒加载其他仓库 manifest，侧栏底部「🌐 其他仓库」命中直达；⑤ 仓库列表页跟随壳主题（共享 CSS 变量 + localStorage key，自带切换器）。
- **mermaid 语法校验（lint 第五检）** — 启发式抓实测坑：保留字节点 id、断箭头（`== >`）、未知图类型、引号不配对。顺带修掉 lint 两个老误报（deep 页误判孤儿、token 字面引用误判残留）。
- **note enrich** — `/lore:note --enrich <sha> --why "…"` 给历史 commit 骨架补 why（append-only，fold 层演化追加）。
- **server.js 组件页** — 文件级 code_root（`pathComponent` 现成支持），dogfood `code_roots: [lib, server.js]`。

### 修复
- **决策史 trailer 噪音** — `stripTrailers`（fold.js）：mine 源头净化 + renderDecisionHistory 防御旧原子，`Co-Authored-By` 等不再出现在 why。
- **Windows 控制台弹窗** — 全部 detached spawn 与 `execFileSync`（git/taskkill/python，共 16 处）加 `windowsHide`。
- **壳白屏（module 缓存）** — serveStatic 加 `Cache-Control: no-cache`；目录请求 301 补尾斜杠（相对路径 `./shell.mjs` 解析错位的根因）。
- ROADMAP 大扫除：8 条长期陈旧的「待修复/余项」逐条核实划掉（fold-by-id、HOME 翻译 stale、空段、docs chips 等均早已修复）。

### 安全
- portal 写面转发沿用 per-repo 全套防护（localHost guard / safeWikiPage / 白名单 loreDir）；零新增暴露面，仍仅绑 `127.0.0.1`。后台 LLM 零写权限（工具白名单 + stdout 收文）。

## [0.6.0] — 2026-06-07

### 新增
- **单机共享门户（portal MVP）** — 一个常驻 server（固定端口 `7842`，仅绑 `127.0.0.1`）聚合本机所有 lore 仓库：顶层 `/` repo 选择器 → `/<name>/site/` 进该仓库多轴 wiki。仓库发现走中央 `~/.lore/repos.json`（`/lore:init` 自动登记、`listRepos` 过滤已失效条目）；路由用 repo 根目录名（同名加 `-2` 后缀兜底）。新 `/lore:portal start|stop|list` 命令；与 per-repo `/lore:serve`（各自 `stablePort`）共存。（`lib/repos.js`、`lib/portal.js`、`server.js`、`commands/portal.md`）
- **共享静态 serve 逻辑** — 从 `server.js` 的 `createServer` 提取 `serveStatic(root, rel, res)`（穿越防护 + dir→index.html + MIME 流式），per-repo server 与 portal 共用同一套静态语义；新 `createPortalServer(repoMap)` 复用之。
- **壳 base 前缀感知** — `site/shell.mjs` 新增 `baseFromPathname`，壳从 `location.pathname` 推断 `/<repo>/site/` 前缀，wiki/api fetch 自动带正确前缀（per-repo 下为 `/`、行为不变；portal 下带 `/<name>/`）。

### 安全
- portal **MVP 只读**：`/<name>/api/…` 一律 404（无 write 面 → 无 DNS-rebind 写风险）；只 serve `~/.lore/repos.json` 白名单内的 loreDir，每 root 独立 normalize 穿越防护；仅绑 `127.0.0.1`。

## [0.5.1] — 2026-06-06

### 修复
- **`parseConfigLanguage` 容忍 `language:` 行的注释 + CRLF** —— v0.5.0 的块正则 `^language:[ \t]*\n` 要求该行仅空白结尾，但 init 生成的 config 在该行带注释、Windows checkout 用 CRLF（`\r\n`）→ 解析失败、**静默退回 `default: en`**，双语 + 语言 sidecar 全失效。修正：尾注释 + `\r` 容忍；块体逐行也加 `\r?`（否则 CRLF 下 JS `.` 不匹配 `\r`，只读到首行、丢失 `available`）。lore 自身（CRLF）与 threat-intel 的 wiki 现正确识别 `default: zh`。v0.5.0 双语在真实 config 上的隐藏 regression（229 测试因都用裸 `language:\n` 未覆盖；dogfood threat-intel 时实测暴露）。

## [0.5.0] — 2026-06-06

### 新增
- **人读 HOME 首页** — 新增 `HOME` 轴（排在 INDEX 前），`/site/` 默认首屏从目录变为「认知入口」：一句话定位 + 机械状态块（版本/sha/轴数/语言/翻译进度，由 finalize 在 `{{LORE_HOME_STATUS}}` 槽位机械替换）+ 核心知识流 mermaid 图 + 理解项目/排查问题/决策时间线入口。INDEX 收窄为完整目录。（`lib/home.js`、`lib/sync.js`、`lib/manifest.js`）
- **持久化双语层（i18n）** — repo 级语言配置（`config.yml` 的 `language: {default, available}`）、用户级偏好（`.lore/.state/preferences.json` + 浏览器 localStorage）、页面级翻译 **sidecar**（`<page>.<lang>.md`，带 `translation_of` + `translation_source_hash` 防陈旧）。manifest 暴露每页 `lang` + `translations[]`（sidecar 不进侧栏）。壳加 `#language` 切换器：当前语言无 sidecar 时回退源页并显示「translation missing/stale」。（`lib/i18n.js`、`lib/config.js`、`lib/manifest.js`、`site/{index.html,shell.mjs}`）
- **页面触发翻译（两段式，agent 可审）** — `/lore:translate` 命令（`lib/translate.js` plan/finalize）：plan 出源正文+目标路径+hash，agent 写 sidecar，finalize 校验并更新 manifest。浏览器「翻译本页」经本地 Node server 写 `.lore/.state/translation-requests.ndjson`（不让浏览器直连 LLM）。翻译**不在 sync 自动跑**——保持确定性核心，LLM 仅此一处且 gated。
- **本地 wiki state API** — 内置 Node `server.js` 新增 `POST /api/preferences` 与 `POST /api/translation-requests`，仅写 `.lore/.state/`；`lore serve` 在启用双语时优先用 Node server（python 静态 server 无 API）。

### 安全
- API 仅绑 `127.0.0.1`、路径白名单防穿越、`Host` 头 loopback 校验防 DNS-rebind 请求伪造；浏览器永不直接写 `.lore/wiki`。

## [0.4.1] — 2026-06-05

### 修复
- **docs 侧栏显示日期** — docs 轴侧栏每条链接下显示 `📅 last_updated`，让 v0.4.0 的时间降序**可见**（此前只排序不显示日期，肉眼分不出新旧）。仅 docs 轴（其他轴页日期同质、显示无意义）；无日期文档不显示日期。纯壳改动（`site/index.html`：`.links a` flex-wrap + `.when` 行 + 侧栏模板）。

## [0.4.0] — 2026-06-05

### 变更
- **docs 轴页嵌入文档全文** — docs 轴页从 v0.3 的「机械薄页（标题+摘要+链）」改为**嵌入源文档完整正文**，经壳渲染（mermaid / 表格 / `[[wikilink]]` 全活）。从此在 wiki 里直接读全文，无需跳出。源文档引用改为**纯文本** `> 源文档：\`path\``（非 markdown 链接）—— 彻底消除点击 404（旧链接 `../../../docs/X.md` 指向 server 不服务的 repo 根）。`renderDocsPage` 以 `spec.body !== undefined` 区分嵌入正文（docs/changelog）vs pitfalls 条目列表；extractor 携带 FM-stripped `body`。
- **docs 轴按时间降序** — docs 侧栏与 INDEX「Docs」段按 `last_updated` 降序（最新文档置顶；无日期沉底，id 次序 tiebreak）。其他轴保持字母序。两处排序一致：`buildDocsAxis`（按 `spec.date`）+ `emitManifest`（docs 轴按 `last_updated`）。

### 性能
- **mermaid 懒加载** — 3.2MB `mermaid.min.js` 不再每页静态加载；壳改为按需注入：仅当渲染后的页面含 `.mermaid` 节点才动态加载（promise 缓存、`onerror`/`onload` 异常均重置可重试）。无图页（如纯文档页）秒开、零 mermaid 开销。

## [0.3.0] — 2026-06-05

### 新增
- **docs 轴 —— 文档摄取（捕获第 4 源）** — `/lore:sync` 的 finalize 机械把当前 `docs/**/*.md` + `CHANGELOG.md` + `CLAUDE.md`(踩坑) 摄入一个新 **docs 轴**：每文档一页（标题 + 摘要 + repo 相对源链 + 日期），CHANGELOG / 踩坑各折一页。**零 LLM、无 journal、物化视图**——每 sync nuke-rebuild，删源文档则对应页消失，永远反映当前文件（架构 Y：直读文件而非 journal 原子）。新 `lib/docs.js`（`docsExtractor` / `changelogExtractor` / `pitfallsExtractor` + `renderDocsPage` + `buildDocsAxis`）；config `axes.docs` opt-in（`sources` + `docs_glob`）；接入 `finalizeSync` + manifest `AXIS_ORDER` + `buildIndex` + 壳配色，serve 零改（复用多轴机制）。dogfood：lore 自身 28 个 `docs/` 文件 + CHANGELOG → 29 个可导航 `wiki/docs` 页。设计/计划见 `docs/superpowers/{specs,plans}/2026-06-05-lore-docs-ingestion*`。

### 修复
- **INDEX / 侧栏轴序对齐** — `buildIndex` 的轴序（曾 theme 在 flow 之前）对齐 manifest `AXIS_ORDER`（component → flow → theme → docs），消除 INDEX 页与侧栏排序不一致（pre-existing）。

## [0.2.0] — 2026-06-04

### 新增
- **mermaid 架构图 / 数据流图** — component 页可含架构图、flow 页可含数据流图，作为页内 ` ```mermaid ` 文本块（git 可 diff、随历史演进，胜过二进制 PNG），浏览器壳客户端渲染。交付：vendored mermaid@11.15.0 全量 UMD（`site/mermaid.min.js`，sha256 记于 commit），由 init 随 shell 拷进 `.lore/site/`；`securityLevel:'strict'`、仅 `127.0.0.1`、不连 CDN——守住零运行时依赖 + 离线两不变量。改动面：壳 `renderMarkdown` 识别 ` ```mermaid ` fence → `<div class="mermaid">`（`site/shell.mjs`）、`index.html` 加载 mermaid + 每次路由后渲染 + 主题联动、`SHELL_FILES` 含 mermaid（`lib/init.js`）、`/lore:sync` 引导 agent 出图（`commands/sync.md`）。向后兼容：旧壳或缺资产时 ` ```mermaid ` 降级为代码块、无报错。设计/计划见 `docs/superpowers/{specs,plans}/2026-06-04-lore-mermaid-diagrams*`。
- **可安装为 Claude Code 插件** — 插件清单 + 本地 marketplace，`/lore:*` 命名空间命令经 `${CLAUDE_PLUGIN_ROOT}` 定位 bundled `lib/`。

### 修复
- **`installHook` 默认 hooksPath 不再误跳过** — 当 `core.hooksPath` 解析后等于仓库默认 hooks 目录（`<git-common-dir>/hooks`）时，照常安装 post-commit hook；仅在指向**不同**目录（真 hook 管理器如 Husky）才跳过返回 `hookspath-set`。修复 lore 自身与 threat-intel 因 `core.hooksPath` 指向默认 `.git/hooks` 而静默无自动捕获 hook 的问题（`lib/init.js`）。
- **`/lore:sync` journal 折叠 exactly-once** — `{{LORE_JOURNAL}}` 占位符精确折叠一次，`/lore:lint` 兜底标记任何残留未替换的 token（`lib/sync.js`、`lib/lint.js`）。

## [0.1.0] — 2026-06-03

First feature-complete v1: the full **capture → synthesize → consume** loop with
three wiki axes, plus drift linting and browser viewing. Zero external
dependencies; zero intrusion to target repos.

### 捕获（三源）
- **post-commit hook** — `/lore:init` 安装 `.git/hooks/post-commit`，每个 commit 自动写一条 commit 骨架原子（`lib/hook.js` `captureHead`）。纯机械、零 LLM、<50ms、best-effort（永不阻断 commit）。安装策略 A（不覆盖已有 hook；`core.hooksPath`/非 git 优雅跳过）；worktree-safe（`git rev-parse --git-common-dir`）。
- **`/lore:mine`** — `git log` 全历史 → commit 原子（`lib/mine.js`），按 `commit:<sha>` 去重、幂等。component facet 由变更路径前缀匹配 `code_roots` 机械推导。
- **`/lore:note`** — agent 决策当下记 `kind:decision`、`source:agent` 原子（why + 语义 facets），`lib/note.js`。

### journal 基座
- `lib/journal.js` — append-only ndjson 原子存储（`atomPath` 按日分片 / `appendAtom` / `readAllAtoms` 递归读 / `existingIds` 去重）。

### 合成（三轴）
- **`/lore:sync`** — O1 两阶段：`plan`（`lib/sync.js` 出 worklist）→ agent 读源码写页正文 → `finalize`（机械盖 front-matter + 折 journal 决策历史 + 建 INDEX + emit `.manifest.json`）。
- **决策历史折叠** — `finalizeSync` 按轴过滤 journal 原子（`facets[axis]`）、ts 倒序、`{{LORE_JOURNAL}}` token 注入（函数式 `.replace` 防 `$`-pattern 腐蚀）。
- **三轴**：`component`（代码结构）· `theme`（横切主线，config `match:` 关键词子串打标）· `flow`（数据流，原子 component ∈ config flow `spans` 打标）。`finalizeSync`/`buildIndex` 按 `SYNC_AXES` 泛化，serve/manifest 零改自动收。

### 消费
- **`/lore:serve`** — 哑静态服务器（探测 `python3`→`python`→内置 Node `server.js` 兜底）+ 免构建浏览器壳（侧栏多轴导航 / Markdown 渲染 / `[[wikilink]]` / 全文搜索 / 鲜度元数据 / 多主题）。仅绑 `127.0.0.1`，只读 `.lore/`。
- **`/lore:ask`** — `lib/ask.js` `searchPages` 按 query 关键词命中页 title+summary 排序，agent 读 top 页从 wiki 答（resident-mode payoff，省 token）。只读，复用 `.manifest.json`。

### 检查
- **`/lore:lint`** — `lib/lint.js` 只读漂移报告：stale（页 `code_sha` 落后 HEAD N commits，复用 manifest stale 逻辑）/ orphan（页无对应 code_root）/ missing（code_root 无页）。exit 0，检测与修复分离。

### 脚手架
- **`/lore:init`** — `lib/init.js` 搭 `.lore/{journal,wiki,site,.state}/`、自动发现组件（兜底顶层代码目录 + Python 包 + JS workspaces）写 `config.yml`、拷浏览器壳、装 hook、追加 `.gitignore`。重跑安全（刷新壳、不毁已编辑 config）。
- **config 解析**（`lib/config.js`，零依赖 YAML 子集）：`parseConfigCodeRoots` / `parseConfigThemes`（`match:`）/ `parseConfigFlows`（`spans:`）。

### 工程
- 152 个 `node --test` 测试，零外部依赖。
- 每功能走 brainstorming → spec → plan → TDD → 两段审查（spec 合规 + 代码质量）→ opus 终审 → fast-forward 合并。
- 设计文档 + 实施计划归档于 `docs/superpowers/{specs,plans,notes}/`。

### 不变量（测试守）
- 零侵入：业务源码 0 改动，唯一写入 `.lore/` + 一个 post-commit hook。
- 物化视图：nuke `wiki/` 重 sync → 同页 + `.manifest.json` 字节一致。
- best-effort hook：失败不阻断 commit。
- journal append-only，永不覆写。

[0.1.0]: https://example.com/lore/releases/tag/v0.1.0
