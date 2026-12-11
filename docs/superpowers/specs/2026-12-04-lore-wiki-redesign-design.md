# lore 页面重设计：地图册式阅读台（设计规格）

> 状态：设计已与 owner 逐节确认（2026-12-03 → 12-04）；**P1–P4 已实施并发布 v1.0.0（2026-12-05）**，实施记录与验收证据见 `docs/superpowers/plans/2026-12-04-lore-wiki-redesign.md` §6。
> 闸门阈值（摘要 40 字 / 30 秒段 300 字等）在 v1 **固定写死**，配置化推迟（2026-12-05 记录）。
> 视觉参考稿：`docs/superpowers/notes/2026-12-03-lore-wiki-redesign/`（四个网页 + `atlas.css` + `atlas.js`）
> 术语对照见 §18。

## 0. 一句话

让程序先把"地图"画出来（哪几块、谁用谁、从哪读起），AI 只负责把每页最关键的四小段用人话写好。页面因此变薄、能被检查、能进 git。

## 1. 为什么重做

### 1.1 现象

很多页面看了也看不懂：不说人话，也没有一个整体框架让人从头或从全局去理解。

### 1.2 三个根因（都有代码证据）

| # | 根因 | 证据 |
|---|---|---|
| 1 | 每页由 AI 从头写到尾（实测 400–950 行），没有统一词表，也没有跨页上下文 | `commands/sync.md` §内容质量标准；`lib/backend.js` `axisPrompt` |
| 2 | "概览零黑话"只是文档里的一句话，没有任何检查在守 | `commands/sync.md` §内容质量标准；`lib/lint.js` 的检查项里没有术语 / 黑话相关条目 |
| 3 | 没有框架层：首页兜底形态 = 英文套话 + 占位符 + 三列链接 | `lib/home.js` `defaultHomePage` |

### 1.3 连带问题

- 生成贵：单页实测 245.8 秒，超时上限 1200 秒；大仓 679 页。
- 保鲜脆弱：过期判定、指纹污染、worktree 共享 hook 各出过一次事故（2026-11-30：实测 27 轮/天；事故期间 24 小时 13 轮、112 次调用、779 分钟纯重写）。
- 交互弱：agent 端只按标题 / 摘要关键词命中；人读端没有路线、没有地图。

## 2. 目标与非目标

### 2.1 目标（可验收）

1. 新人 5 分钟：只读首页 + 路线前 3 步的人（或冷读者）能说出 **① 这个项目是干嘛的、给谁用 ② 整体架构由哪几块组成、怎么协作 ③ 从哪读起**，复述里不含未解释术语。（2026-12-06 owner 反馈：原口径只有 ②③，缺 ① —— 首页曾因此只呈现统计数字，见计划 §7.3）
2. 每页可读：全部页通过术语闸、类比闸、长度闸、结构闸；冷读者小测 v1 只报 warn（**判红门槛 = `confusing` ≥ 3 条**，1–2 条只算改进清单），**通过 = 无未处理 warning（每条 warning 必须记录处置：修复 / 豁免并写理由）且无 `blocked` 页**（见 §9）。
3. 成本：单页 AI 输出只有四段（≤ 300 字 + 类比 + 清单）；六类触发里只有四类会调用 AI，地图变了、术语变了都不调用（见 §10）。**首页 AI 段（`homeSegments`）不计入单页成本**：只在显式 `lore home`、人工 `sync finalize --with-ai`、页面「现在刷新」或**自动档开启时**生成，缓存键 = 真材料哈希（README 正文 / 描述 / 版本 / 层名 / 模块数 / 决策标题），材料不变则零调用；**检测本身永远零 AI**。自动档的首页生成与页面重写同轮同冷却、计入同一成本账。
   **失败处理按根因分三档（页面与首页共用，2026-12-06 owner 拍板）**：
   - **structural（必定失败）**：超时 / 哨兵被破坏 / 截断 / 缺头信息 / 后端全链不可用 / 输出不合 schema / 防编造不过 → **第一次就停止自动重试**，并给出可执行建议（提超时、拆模块、换写手、补材料）；
   - **transient（偶发）**：其余失败 → 退避 1 小时 / 6 小时 / 第 3 次起停；
   - **self-healing（可自愈）**：术语表缺词 → 自动补候选并同轮重跑 1 次，仍失败升级为 structural。
   - 任何一次成功立即清零；材料/源码变化即换 key；停在自动重试的项必须在页面上明示「已失败 N 次 · 档位 · 原因 · 建议做法」并保留人工重试（人工重试无视退避、失败不清零）。设计细节见计划 §7.4。
4. 保鲜：连改无关文件 N 次 → 零 AI 调用；改某模块源文件 → 只重写该页。
5. 零越界：一次全量 sync 后 `.lore/` 之外零改动。**受管资产**（`AGENTS.md` / `.mcp.json`）默认**不在 sync 中改写**——需要 lore 自动维护它们时显式配 `resident.refresh: true`（2026-12-05 owner 裁决：默认算越界，开关打开才允许）。
6. 决策史不回归：journal 原子数不减、决策史段非空、`lore confirm` / `lore evidence` 仍可用。
7. fresh clone：删掉 wiki 与 `.state` 后 clone 出来，首页 / 路线 / 术语表 / 页面直接可读，MCP 可用。

### 2.2 非目标（本期不做）

- theme / flow 轴（flow 将来可由地图的依赖路径派生；theme 是 AI 叙事，属高风险区）。
- 翻译层 / 双语 sidecar。
- 多宿主（只写 `AGENTS.md`，不再生成 `CLAUDE.md`）。
- 图谱的缩放、拖拽、力导向布局（先做静态分层地图 + 点选）。
- 照片配图（页面里的图是代码画的 SVG）。

## 3. 约束（owner 拍板）

| 代号 | 约束 | 含义 |
|---|---|---|
| A | 决策史与证据链必须留 | journal / atom / confirm / evidence / noise 一行不动 |
| D | 成本不能涨，最好明显下降 | 框架零 AI；单页 AI 输出从 400–950 行降到几百字 |
| E | 旧页可以作废 | 不要求迁移现有 wiki |
| F | 框架层进 git | 地图、术语表、页面都入库 |
| B | 零依赖可以破 | 首版仍不引依赖（抽取器插件化 + 内置解析） |
| C | 多宿主可以砍 | 后端只留 dsh + mcode；claude / codex / opencode 代码保留、默认不启用 |

## 4. 产物布局

```
.lore/
  config.yml      结构：code_roots / deep / map（层与入口覆盖）/ writer 缺省 / 闸门阈值
  journal/        账本（不动）
  map.json        新增 · 进 git · 零 AI
  glossary.json   新增 · 进 git · AI 只写 plain
  wiki/           页面 · 进 git（原来被 .gitignore 忽略）
  .state/         不进 git：sync.json（写手 / 模型 / 强度 / 档位 / 预算）、队列、runner 状态
  cache/          新增 · 不进 git：抽取缓存
```

`.gitignore` 改动：删掉 `.lore/wiki/`；新增 `.lore/cache/`。

## 5. 页面结构

每页 = 标题区 + 统计数字条 + 8 个编号节 + 右栏。顺序固定，AI 不能增删节。

| 编号 | 节 | 谁写 | 闸门 |
|---|---|---|---|
| — | 面包屑 / 标题 / 一句话 lede | 程序（lede = AI 的 summary） | summary ≤ 40 字、禁术语 |
| — | 统计数字条 | 程序 | 与 map / 页面数据一致 |
| 01 | 一句话 | AI | 长度闸 |
| 02 | 可以把它想成（类比 + 哪里不成立 + 可选小插画） | AI | 类比闸 |
| 03 | 30 秒看懂 | AI | ≤ 300 字 · 术语闸 |
| 04 | 它在全局里的位置 | 程序 | 结构闸 |
| 05 | 入口与约定 | 程序 | 结构闸（抽不出的必须列出） |
| 06 | 坑与边界 | AI | 每条以 `符号 @ 文件` 结尾 |
| 07 | 决策史（默认收起） | 程序 | 沿用现有闸门 |
| 08 | 本页用到的词 | 程序 | 术语闸 |

右栏：本页目录 · 这一页在哪（上下游小图）· 改这里会影响谁 · 过关检查 · 谁写的 · 改这一页。

## 6. 地图 `map.json`

### 6.1 字段

```json
{
  "version": 5,
  "generated": { "at": "2026-12-05T23:00:00+08:00", "sha": "ae72db5", "extractor": "builtin-2",
                 "cache": { "hit": 44, "miss": 0, "corrupt": false } },
  "modules": [
    { "id": "lib/hook.js", "sources": ["lib/hook.js"], "extracted": true, "language": "js",
      "layer": 0, "layerName": "入口层",
      "depth": 0, "fanIn": 1, "fanOut": 2, "upstream": ["lib/cli.js"], "downstream": ["lib/journal.js", "lib/atom.js"],
      "external": ["git"],
      "loc": 109,
      "symbols": [ { "name": "captureHead", "kind": "function" } ],
      "exports": ["captureHead"],
      "imports": [ { "from": "lib/journal.js", "specifier": "appendAtom", "localName": "appendAtom", "kind": "named" } ],
      "calls": [ { "name": "appendAtom", "localName": "appendAtom", "kind": "call" } ],
      "entryScore": 5, "reasons": ["文件名命中入口词", "根级", "扇出前 10%"] }
  ],
  "docs": [ { "id": "docs/superpowers/plans/2026-06-03-lore-theme.md",
              "title": "theme axis Implementation Plan",
              "modules": ["lib/hook.js"],
              "symbols": [ { "module": "lib/hook.js", "symbol": "captureHead" } ],
              "truncated": 0 } ],
  "tests": [ { "id": "test/hook.test.js",
               "imports": ["lib/atom.js", "lib/hook.js", "lib/init.js"],
               "spawns": [] } ],
  "edges": [ { "from": "lib/hook.js", "to": "lib/journal.js", "kind": "import", "evidence": ["captureHead @ lib/hook.js"] } ],
  "entryPoints": [ { "module": "lib/cli.js", "score": 6, "reasons": ["…"] } ],
  "tour": [ { "step": 1, "module": "lib/cli.js", "why": "入口层 · 全仓被依赖最少 · 从这里顺着依赖读" } ],
  "unresolved": [ { "file": "lib/hook.js", "specifier": "./x", "reason": "找不到对应文件" } ]
}
```

- `evidence` 只到"文件 + 符号"，**不写行号**（2026-10-19 定案：全库带行号的锚点实测 100% 漂移）。
- `docs` 为 **map version 5** 新增（2026-12-08，t-31 交付）：每篇「同时点名某模块 + 该模块真实符号」的 `docs/**/*.md` 一条，字段 `{ id, title, modules[], symbols[{module,symbol}], truncated }`。`modules` 只收**有真实符号命中的模块**（顺手提及不入库）；模块与符号必须**同一段落**内同现；符号归属 = 它之前最近的一个模块提及；每篇 ≤20 条，超出数量记在 `truncated`。**文档不进 `modules` / 拓扑 / 分层 / 路线**，也不进源码抽取缓存。
- `tests` 为 **map version 4** 新增（2026-12-07，t-33 交付）：每个测试文件一条，字段 `{ id, imports[], spawns[] }`。`imports` 是测试静态 import 到的模块 id（specifier 相对测试文件目录解析后归一到 `code_roots`）；`spawns` 只从 **`spawn` / `spawnSync` / `execSync` / `exec` / `execFile` / `execFileSync`**（child_process 的六个子进程 API）的**字符串字面量参数**里提取 `lib/<path>.js`（动态拼接的 `path.join` / 模板串不计入）。**测试文件不进 `modules`**，不参与拓扑 / 分层 / 路线，也不占扇入扇出；它们只用于「改这段代码会挂哪些测试」的三档判定（直接 / 间接 / 启发式，见计划 §7.6）。
- `loc` 为 **map version 3** 新增（2026-12-06，t-28 交付）：该模块所有 source 的行数之和，由 `lib/map.js` 在算地图时一次算好，查询期零 IO。
- `symbols` / `exports` / `imports` / `calls` 为 **map version 2** 新增（2026-12-05，t-30 交付）：`symbols` 是顶层 function/class/const 声明，`exports` 是导出名，`imports` 记录导入绑定（default/named/alias/namespace/dynamic），`calls` 记录调用点（call/method/construct，别名按本地名）。**只有 JS/TS 抽调用点**，其它语言只抽导入并在查询时标 `degraded`。
- `unresolved` 有多少列多少，不静默丢弃。
- `downstream` = 本模块 import 的模块（读下去的方向，顺依赖读的下一步）；`upstream` = **依赖 / 触发本模块的模块**（入边）；**外部包单独放 `external`**，不计入扇入扇出，也**不算「谁用它」**（2026-12-05 冷读者实测纠正：把 `fs`/`path` 列成「谁用它」是方向错误）。
- `generated.cache` 记录本次抽取的命中 / 未命中 / 缓存是否损坏；损坏时降级全量重算并把 `corrupt: true` 写出来，不崩、不假装命中。抽取器**版本升级**不算损坏（只是全量重算，`corrupt: false`），只有 JSON / 结构坏了才算。
- `extracted` 表示该模块的源文件是否都被内置抽取器解析过（deep 多源模块 = 每个源都解析成功）；任一源解析不出（如 `.rb` / `.kt`）则 `false`，该模块只是文件级降级。它必须在产物里可见，不能和「解析成功但零 import」混为一谈。`language` 记模块语言，多语言模块为 `null`。

### 6.2 怎么算

1. **抽取**：逐文件抽 import 与顶层符号（抽取器接口见 §6.3）。
2. **解析**：把 import 解析到文件（相对路径、目录 index 折叠）；解析不到进 `unresolved`。
3. **聚合**：**模块粒度 = 源文件**（一个文件一个模块，`id` = 仓库相对路径）；`deep` 声明**只**用于把跨 root 的同基名源文件并成一页（一个模块，`sources` 取并集、`id` 取字典序最小源）。—— 2026-12-04 P1 实施中确认：按 `code_roots` 末段聚合会生成 `lib` 这种超大模块，路线与上下游全部失去意义。
4. **拓扑**：从入口 BFS 得 `depth`；`fanIn` / `fanOut`。
5. **分层**：按 depth 分桶 → 入口层（最浅）/ 编排层（中间）/ 基础层（最深）；`config.map.layers` 可覆盖命名与归属。
6. **入口打分**：文件名命中 `index|main|app|server|cli|__main__` +3；根级或一层深 +1；扇出前 10% +1；扇入后 25% +1。
7. **路线**：从最高分入口顺着 import 边 BFS，按深度分组、组内按扇入降序，取 5–15 步；`why` 是模板句，不让 AI 写。

### 6.3 抽取器

接口：`extract(absPath) → { imports: [{ specifier, line? }], symbols: [{ name, kind }], exports: [...] }`。

- 首版内置解析：JS / TS / Python / Go / Rust / Java（只用 Node 内置模块，正则 + 轻量词法）。
- 抽不出的语言降级为"只认文件级依赖"，并在该模块上标 `extracted: false`。
- 插件化：`config.map.extractors` 可挂外部实现（后续可接 `web-tree-sitter`，WASM、无本地编译）。
- 缓存：`.lore/cache/`，键 = 路径 + 大小 + mtime。

## 7. 术语表 `glossary.json`

```json
{ "version": 1,
  "terms": [ { "term": "原子", "plain": "一条最小的记录：什么时候、因为什么、改了哪个文件。",
               "appearsIn": ["component/journal", "component/atom"], "source": "symbol", "sourceHash": "…", "metaphor": null } ] }
```

- **候选**（确定性）：跨页重复出现的标识符 / 反引号词 / config 键；滤掉语言关键字、路径、通用词。
- **plain**（AI 写）：每批 ≤ 30 个候选，一次调用；已有词条 `sourceHash` 未变不重写。
- **metaphor**：仓库级比喻（如 journal = 账本），写页时作为约束，避免各页各比。
- 术语闸白名单 = `terms[].term` + 页面内就地解释的词。

## 8. 生成管线

| 阶段 | 做什么 | 用不用 AI |
|---|---|---|
| `lore map` | 扫源码 → 边 → 扇入扇出 → 分层 → 入口 → 路线 | 不用 |
| `lore glossary` | 给候选术语写一句人话 | 用（每批一次，低频） |
| `sync plan` | 算哪些页要动、为什么 | 不用 |
| `sync write` | 只写四段 | 用（每页一次） |
| `sync finalize` | 组装页面 + 物化决策史（含**既有页**里残留的 `{{LORE_JOURNAL}}` 补物化）+ 重建首页 / manifest / graph | **默认不用**（`--with-ai` 才顺带生成首页 AI 段，见 §11） |
| `lore home` | 生成首页 AI 段（`homeSegments`）+ 重建 `HOME.md` + 写 `.lore/wiki/.home.json` | **用**（默认唯一的自动入口；另一条是人工显式 `sync finalize --with-ai`，语义相同） |

- **write → finalize 的中间产物**：`.lore/.state/write/<page>.json`（不进 git）。内容 = 四段 JSON + `writer` 溯源 + 生成时间；finalize 读它组装页面、盖机械戳，文件保留供审计，不参与 git。

### 8.1 四段输出契约（单一真源 = 这份 JSON Schema）

```json
{
  "type": "object",
  "required": ["summary", "analogy", "thirtySeconds", "pitfalls"],
  "additionalProperties": false,
  "properties": {
    "summary": { "type": "string", "maxLength": 40 },
    "analogy": { "type": "object", "required": ["metaphor", "breaksAt"], "additionalProperties": false,
                 "properties": { "metaphor": { "type": "string" }, "breaksAt": { "type": "string" } } },
    "thirtySeconds": { "type": "string", "maxLength": 300 },
    "pitfalls": { "type": "array", "items": { "type": "string", "pattern": "@ \\S+$" } }
  }
}
```

- mcode：`--output-schema` 强约束（校验失败不自动修复 → fail-closed）。
- **Windows 调用口径（2026-12-11，写手不可用修复）**：① **裸名命令**（如 `mcode`，没有扩展名）与 `.cmd` / `.bat` 垫片一样，必须经 `cmd.exe`（`shell:true`）启动——CreateProcess 不会按 PATHEXT 解析 `.cmd`，直 spawn 只会得到 `ENOENT`，表现为「写手不可用」；显式 `.exe` / 绝对路径带扩展名仍直 spawn。② 探活（`/api/backend/probe` 与启动期探测）与执行**共用同一判定**（`needsShell`），不许一处过 shell 一处不过；③ **shell 模式下「命令不存在」必须判为不可用**（`unavailable`）——cmd 的 `'x' is not recognized as an internal or external command` 与 sh 的 `command not found` 都要命中，否则后端会从「可 failover」退化成「偶发失败」；④ **超时必须判为 `timeout`**（structural，第一次就停），不得因 spawn 的 close 分支丢了 `killed` 状态而落到 `backend-exit`（transient 重试通道，历史事故「失败页每轮重烧」的复活动线）。
- dsh：没有这个能力，走文本块解析兜底；**两个后端的结果都用同一份 schema 校验**，口径不漂。
- 引擎只解析这四块，其余内容丢弃并报告。
- schema 里的 `"@ \\S+$"` 只是第一道；结构闸再校验一次「每条以 `符号 @ 文件` 结尾」（见 §9）。

### 8.2 后端

| 后端 | 调用 | 关键点 |
|---|---|---|
| mcode（默认） | `mcode exec --input - --cwd <repo> --file <源文件…> --output-schema <schema> --model <m> --effort <e> --permission off --timeout <t> --output-format json --diagnostics-dir <空目录>` | prompt 走 stdin；源码用 `--file` 附送；机读输出含 `requestedModel` / `modelReplacement` |
| dsh | `dsh headless -` | prompt 走 stdin、答案走 stdout、诊断走 stderr |

- `--effort` / `--model` 走旗标，**不走 `model#xhigh` 后缀**（mcode README：后缀的强度会被静默丢弃）。
- **dsh 调用形态校准（2026-12-11）**：实现与测试均为 `dsh headless -`；本表原写 `--profile` 与代码不符，已改。若 dsh 将来要求该旗标，须同步改 `lib/backend.js` 与测试，不许只改文档。
- **模型被替换必须可见**：`requested ≠ actual` 时页面 frontmatter 记两个值，lint 出警告。
- 诊断目录只落 `.lore/.state/mcode-diagnostics/`，且**保留最近 20 个** `run-*`（更老的裁剪掉；mcode README 提醒诊断可能含业务代码，无限累积会同时吃掉磁盘与留下敏感内容）。
- 后端命令路径可配置（`LORE_MCODE_BIN` / `LORE_DSH_BIN`）；`doctor` 体检后端可用性，不可用就明确报错，不静默换写手。
- claude / codex / opencode 三条链保留代码，默认不启用。

### 8.3 越界闸（只读靠侦探，不靠后端权限）

写页前后对 `.lore/` 之外的所有跟踪文件做指纹比对（`git status --porcelain` + `code_roots` 内容 hash）；有差异 → 本页失败 + 报告 + 不写页。`--permission off` 是"不询问"而不是"只读"，不能当只读用。

### 8.4 写页输入

prompt = 框架切片（层、路线第几步、上下游、**允许使用的术语表条目**、仓库级比喻）+ 该模块源文件（`--file`）+ 上一版坑清单（让模型增删而不是重写）+ 用户 instruction（如有）。源码超限时截断，**必须标注"本模块 N 个文件未附"**。

### 8.5 hook

post-commit 只跑 `map` + `finalize --no-ai`，**永不跑 AI**——含首页 AI 段；但**每次都做零成本的新鲜度检测**（比对材料哈希，变了就把 `.home.json` 的 `stale` 置 `true`，见计划 §7.3）。首页生成只发生在三处：手动 `lore home`、页面「现在刷新」按钮（`POST /api/home/refresh`）、或用户开启的**自动档**。沿用现有的主检出判定与 `GIT_DIR` 清理。

## 9. 闸门

| 闸门 | 谁判 | 判红条件 | 处置 |
|---|---|---|---|
| 结构闸 | 确定性 | 自动段与 `map.json` 切片不一致 / 机械戳缺失 / 入口表与抽取结果不符 | 重跑 finalize；仍不一致 → 红 |
| 术语闸 | 确定性 | 概览段出现不在术语表、未就地解释、也不在白名单的候选术语 | 带术语清单重写该页 |

> **术语闸口径（2026-12-05 实测后收紧）**：只对**行话**报警。以下三类不算行话、不要求页内解释：① **代码符号**（`appendAtom`、`writeSync`、`code_sha` 这类标识符，按仓库约定已由 `符号 @ 文件` 锚点导航）；② **有自己页面的模块名**（`evidence` / `portal` / `glossary` 等，点进去就是解释）；③ **文件名与路径**（`CLAUDE.md`、`lib/x.js`）。真正的行话（`AI`、`Windows`、`Python`、`ISO`、`LLM`）仍必须解释或进术语表。
| 类比闸 | 确定性 | `metaphor` 或 `breaksAt` 为空 / 与仓库级比喻冲突 | 重写该页 |
| 长度闸 | 确定性 | `summary` > 40 字 或 `thirtySeconds` > 300 字 | 重写该页 |
| 决策史闸 | 确定性 | 哨兵 token 未折叠 / trailer-only 落页 | 沿用现有处置 |
| 越界闸 | 运行时 | 写页前后 `.lore` 之外指纹变了 | 本页失败 + 报告 + 不写页 |
| 模型替换 | 确定性 | `writer.requested ≠ writer.actual` | 警告（绝不静默） |
| 冷读者小测 | AI 复述 + 确定性判 | 复述里冒出本页术语表之外的词 / **`confusing` ≥ 3 条** / `analogyRisk` 与 `breaksAt` 矛盾 | 判红时进重写队列并把 `confusing` 喂回；1–2 条只记成改进清单（2026-12-05 owner 裁决） |

- **冷读者小测不引入"裁判 AI"**：只让一个不带源码的读者读"框架切片 + 本页四段"，输出 `{"recap": "≤100 字复述", "confusing": [...], "analogyRisk": "…或 none"}`；判红由确定性规则做，理由可解释、可复现。
- **首版只报 warn 不阻断**（收集误报率后再升 error），避免又造一个"闸门逼着 auto 档无限重写"的循环。
- 同一页连续 2 次冷读者失败 → 标 `blocked`，停下来等人——**只在 `coldReader.enforce=true`（error 档）时生效**。默认 warn 档下既不标 `blocked`、也不进 `sync` 工单（2026-12-05 实测：误报 5/5，若照旧处理会锁死全部页面）。
- **warn 语义下的「通过」**：无未处理 warning + 无 `blocked` 页。每条 warning 的处置（修复 / 豁免 + 理由）记在 `.lore/.state/gates.json`（不进 git）；没有处置记录的一律算「未处理」，P4 不得通过。

## 10. stale 新口径

| reason | 触发 | 叫不叫 AI |
|---|---|---|
| `new` | 页不存在 | 叫 |
| `source-changed` | 该模块源文件在页的 `code_sha` 之后动过（沿用已修好的祖先判定，非祖先一律算 0） | 叫 |
| `user-requested` | 壳里排队 / 带 instruction | 叫 |
| `cold-reader-failed` | 冷读者小测没过（`confusing` ≥ 3 条） | **只在 error 档（`coldReader.enforce=true`）才叫**；默认 warn 档不进工单 |
| `map-changed` | 层 / 路线第几步 / 上下游集合变了 | **不叫**，只重算「位置」段 |
| `home-seg-break` | 首页 AI 段的材料变了（`stale=true`）或校验不过 | **检测零 AI**（hook 只打标记）；生成发生在 `lore home` / 页面「现在刷新」/ 自动档 |
| `glossary-changed` | 本页用到的某个词的 `plain` 改了 | **不叫**，只重摘「本页用到的词」 |

`code_sha` 永远由 finalize 盖；LLM 不写 frontmatter 的机械字段（2026-11-30 事故的入口）。

> **越界口径（2026-12-05）**：越界闸保护的是「业务源码 + 一切非 `.lore` 文件」。`AGENTS.md` / `.mcp.json` 这类 lore 受管资产也受同一口径约束——默认不动它们，只有 `resident.refresh: true` 时才在 finalize 里刷新。

## 11. 消费端

- **首页「从零开始」= 五屏讲故事**（2026-12-06 owner 拍板）：① 这是什么（定位/痛点/使用者）② 业务图（用户视角 + 数据视角两条流程）③ 整体架构（三层 + 每层关键模块 + 为何分层）④ 为什么这么设计（3–5 条带证据的决策）⑤ 怎么达成的（三步机制 + **统计数字置于末尾**）。
  - **机制细节以计划 §7.3 为单一真源**（本规格只留摘要，不重复实现约定）：AI 段 `homeSegments` 的 schema、缓存键（= 真材料哈希，**不含 `generated.sha`**）、防编造校验算法、确定性回退的逐屏内容、`.lore/wiki/.home.json` 数据通道、`lore home` 与 `--no-ai` 语义，均见计划 §7.3。
  - 主题、三套强调色、搜索、侧栏、「变了什么」入口不变。
- **页面视图**：8 个编号节 + 右栏；「概览 / 深入」切换（深入才显示 05–07）。
- **术语表页**：词 / 人话 / 出现在 / 来源；按来源筛选。
- **设置页**：写手（mcode / dsh，另三个标未启用）、模型、思考强度、额外规则、测试连接、档位与预算、"什么时候花 AI 的钱"表。存 `.lore/.state/sync.json`，凭证不归 lore 管。
- **MCP 五工具**：`lore_tour` · `lore_map` · `lore_glossary` · `lore_page` · `lore_ask`（`lore_neighbors` 被 `lore_map` 覆盖，删）。
  - **DSH 工作台看板（2026-12-11，t-55 交付）**：侧栏一项「Lore」+ 主区整页嵌入当前仓 wiki —— `sidebar.panellist` + `main` 槽位，iframe **直连** lore 服务器（跨源；父页面读不到 DOM），宿主只提供 `GET /dsh-lore/repos`（合并 `repos.json` × `servers.json`，返回 name/loreDir/running/port/url；非 GET 405、坏注册表降级空数组）。不做内容代理：壳是根绝对路径 SPA，前缀代理会让 `/api/*` 404。设计见计划 §7.21。
  - **DSH 原生插件：八个只读工具（2026-12-11，t-51 交付六个 + t-52 增 `lore_context` / `lore_impact`）**：`plugin/dsh/`（包名 `@dsh-external/dsh-lore`）以 Cordis 插件装进 DSH —— `lore_graph` / `lore_map` / `lore_tour` / `lore_page` / `lore_ask` / `lore_glossary`，**只读、不写盘**（缺索引只回提示），工作区取 `session.header.cwd`。与 MCP 共用 `lib/payloads.js` 的同一份载荷实现；安装/回滚见计划 §7.19 与 README。
  - **`lore_graph` 为第二条只读入口（2026-12-09，t-29 交付；**DSH 侧已由上面的插件取代**，`hostadapter` 留给非 DSH 宿主）**：宿主原生工具，与 `lore_map` **同语义同数据源**（同一 `.lore/map.json` + 同一 6,000 字符预算闸）。适配层为窄约定面（`host.tools.register`），宿主面缺失时**恰好一行 warn**、不阻断装配；卸载零残留。**真机安装属 owner 步骤**（接线指引见 `docs/superpowers/notes/2026-12-09-lore-graph-host-wiring.md`）。
  - **`lore_page` 注入 `relatedUnread`（2026-12-09，t-32 交付）**：**整档读**（无 `section` 且 `view` 不是 `agent`；`view="full"` 与缺省等价）后附带最多 3 条关联未读页（`{ id, title, why }`，`id` 可直接回喂 `lore_page`）；同一对关系**最多提醒 2 次**；带 `section` 或 `view="agent"` 的部分读**不解除**未读、不注入（`view="full"` 与缺省等价，都算整档读）。读态存 `.lore/.state/reads.json`（gitignored，2,000 条 LRU，坏了按空态降级）。机制细节以计划 §7.11 为单一真源。
  - **输出预算与降级线（2026-12-09，t-34 交付）**：聚合工具（map/tour/glossary/ask）输出按**序列化字符数**封顶 **6,000**，超了按「先瘦身 → 字段级丢弃 → 条目级截断」收敛，并在 `truncated`（字段级 + 条目级计数）与 `hint` 里报出来；`lore_page` 用独立 **20,000** 上限、**按节边界**截断。数据源坏（JSON 坏 / 其它 IO 错）→ `degradation` 行 + **`isError:false`**（fail-open），而输入错误（未知模块/页/工具）仍是 `isError:true`；**字段缺失不许用 `?? []` 冒充「没有」**。注意 `lore_ask` 返回形状已由数组改为 `{ hits: [...] }`（破坏性）。**机制细节以计划 §7.8 为单一真源**。
- **AGENTS.md 指引**：先 `lore_tour` + `lore_map` 建框架 → `lore_glossary` 统一词汇 → `lore_page` 下钻 → 决策史按需取。
- **壳的其余部件（P4 交付）**：顶部搜索（**复用现有 manifest 检索，不新建全文索引**；`/` 聚焦）· 顶部 tab（从零开始 / 术语表 / 设置 为独立视图；地图、决策史 为首页锚点，不另开页）· 同步状态胶囊（读现有 `/api/sync/status`）。

## 12. 视觉规范

### 12.1 主题

- 默认：**深色 + 电光蓝**；可切 **浅色**；强调色三选：电光蓝 / 琥珀金 / 青绿（**青绿 2026-12-05 owner 裁决补上**，P4 已交付前两套，青绿已交付（P4c，2026-12-07；原括注「随下一批补」已过期）。
- 结构：`html[data-theme][data-accent]` + CSS 变量；选择存浏览器 localStorage；支持 `?theme=light&accent=gold` 直接指定。
- 规矩：一个强调色 + 灰阶；不用纯白纯黑；卡片用底色；等宽字体放元信息。

| 变量 | 深色 | 浅色 |
|---|---|---|
| `--paper` | `#0B0E13` | `#F4F6F9` |
| `--card` | `#141A23` | `#FCFDFE` |
| `--ink` | `#E8EEF6` | `#0E1520` |
| `--muted` | `#7F8C9D` | `#5F6B7C` |
| `--accent` | `#4C8DFF` | `#2563EB` |
| 层色 | 蓝 / 青 / 灰蓝 | 蓝 / 青 / 灰 |

### 12.2 布局

| 视口宽度 | 栏结构 | 说明 |
|---|---|---|
| ≥ 2000px | 左 320 + 正文 980 + 右 ≥ 420（整体最大 2080） | 左栏（路线 + 三层模块）只在 ≥ 2000 出现 |
| 1440–1999px | 正文 980（可收缩）+ 右 ≥ 400（整体最大 1560） | 左栏隐藏；路线入口归到顶栏 |
| 1120–1439px | 正文自适应（≥ 600）+ 右 400 | 左栏隐藏；右栏可收起 |
| < 1120px | 单栏 | **本期未设计窄屏** |

左栏只在 ≥ 2000 出现；< 2000 时整体隐藏（不折成抽屉），路线入口归到顶栏。

### 12.3 组件

路线带（顶部，贯穿每页）· 统计数字 · 章节号（01–08）· 节点卡片（左侧色条 + 文件名 + 摘要）· 虚线层容器 · 带标签的边 · 反白表头表格 · 类比卡（+ 小插画）· 决策时间线 · 上下游小图 · 点阵纹理 · 发光路线头图。

### 12.4 图清单

| 位置 | 图 | 来源 |
|---|---|---|
| 首页头图 | 发光的路线图（代码 → 扫描 → 画地图 → 讲人话 → 分层 / 路线 / 术语表） | 程序生成 SVG |
| 首页主体 | 可点选的分层地图 | 程序生成 |
| 页面 | 类比小插画 | **内置小图库**（手绘风格 SVG，按比喻关键词匹配；匹配不到就不放图） |
| 页面右栏 | 上下游小图 | 程序生成 |

## 13. 范围

| 保留（不动） | 重写 | 删除 |
|---|---|---|
| `journal` / `atom` / `hook` / `mine` / `confirm` / `evidence` / `noise` / `cost` / `doctor` / `serve` / `portal` / `server.js`（只做适配） | `sync.js`（新 plan / write / finalize + 组装器）· `lint.js`（闸门）· `ask.js` / `section.js` / `graph.js` / `mcp.js`（五工具）· `manifest.js`（新字段）· `backend.js`（mcode + dsh） | `i18n.js` / `translate.js` / 双语 sidecar · `host.js` 多宿主层 · `resident.js` 的双 instruction file 渲染 · theme / flow 轴 · `lintMissingDiagram` / `lintMissingMechanism` / `mermaidIssues` |

## 14. 迁移

1. 旧 `.lore/wiki/` 整个删除重建；`journal/` 一行不动。
2. `config.yml`：新增 `map:`（层命名、入口覆盖、extractor）与 `writer:`（缺省写手 / 模型 / 强度）；删 `axes.theme` / `axes.flow` / `language`。
3. `.gitignore`：删 `.lore/wiki/`；加 `.lore/cache/`。
4. `.mcp.json`：现在写死 `D:\workspace\lore\lib\mcp.js`（已失效），改为 `lore init` 刷新或相对路径。
5. 页面进 git 后，两个分支同时改同一页的冲突 → `lore sync --regen <page>` 重新生成，不手工合并。

## 15. 分期与验收

| 期 | 内容 | 验收 |
|---|---|---|
| P1 骨架（零 AI） | 抽取器 + 拓扑 + 分层 + 路线 → `map.json` 入库；新首页渲染；术语候选抽取 | 人工核对若干模块的上下游 / 层 / 路线顺序 |
| P2 写页与组装 | 新 plan / write / finalize；四段 schema；mcode + dsh；组装器；provenance；越界闸 | 全量重写本仓 wiki，实测单页成本对比 |
| P3 闸门与术语表 | glossary；术语 / 类比 / 长度 / 结构闸；冷读者小测；新 stale 口径；lint 重写 | lint 全绿；变异对照（故意塞未解释术语 → 必红） |
| P4 消费端与清理 | 壳（路线 / 地图 / 术语 / 设置）；MCP 五工具；AGENTS.md 改写；删旧模块；文档；发 v1.0.0 | §2.1 七条全部通过 |

## 16. 风险与开放问题

1. **抽取质量决定地图质量**：多语言仓库降级为文件级依赖（模块上标 `extracted: false`）；缓解 = `unresolved` 必须可见 + `config.map.layers.assign`（钉层）+ `config.map.entry`（钉入口）。「钉边」P1 不交付，登记为后续。
2. **冷读者小测的确定性判法会误报**：首版只 warn。
3. **类比可能编造**：缓解 = `breaksAt` 强制非空 + 类比闸查与仓库级比喻冲突 + 冷读者 `analogyRisk`。
4. **`--file` 附源码有上限**：截断必须显式标注。
5. **类比小插画来源（2026-12-04 定案）**：用**内置小图库**——预置 12–16 张手绘风格 SVG，按 `metaphor` 里的关键词匹配，匹配不到就不放图。理由：零 AI 成本、不会出现画坏的图、风格统一；代价是覆盖面有限。写手画 SVG 方案不采用（多一次生成、要防坏图、风格不统一）。
6. **窄屏未设计**。
7. **正文 980px** 是 owner 在"太窄"与"一行 59 字偏长"之间的折中；可再调。

## 17. 决策记录（owner 拍板）

| 日期 | 决策 | 理由 |
|---|---|---|
| 12-03 | 重做动机是技术评估；根因是"不说人话 + 没有整体框架" | 其余问题（贵、脆弱、交互弱）也存在 |
| 12-03 | 读者场景全都要，主轴是"从零建立全局认知" | — |
| 12-03 | 不可丢：A 决策史 / D 成本 / E 旧页可作废 / F 框架进 git | — |
| 12-03 | 方向选 ③ 确定性骨架 + 薄 prose | 框架零 AI、不会漂移、成本最低 |
| 12-03 | 零依赖可破、多宿主可砍 | 首版仍不引依赖；后端只留 dsh + mcode |
| 12-03 | 页面进 git | fresh clone 直接可读 |
| 12-03 | 抽取器插件化 + 首版内置解析 | 先验证"算出来的框架对不对" |
| 12-03 | 四段契约（summary / analogy / thirtySeconds / pitfalls） | 原三段太薄；类比必须写明哪里不成立 |
| 12-03 | mcode 为主；配置页可指定 agent / model / effort；不 patch 钉模型 | — |
| 12-03 | mcode 用 `--output-schema` 强约束；dsh 文本兜底；同一 schema 校验 | 口径不漂 |
| 12-03 | 只读靠跑前跑后指纹比对 | 后端权限档不是只读 |
| 12-03 | 设置存 `.lore/.state/sync.json`；凭证不归 lore | 机器本地偏好不进仓库 |
| 12-03 | 冷读者 = 复述 + 确定性判，不引入裁判 AI | 省一次调用、判红可解释 |
| 12-03 | `map-changed` / `glossary-changed` 不叫 AI | 框架变了不必重写 prose |
| 12-03 | claude / codex / opencode 链保留、默认不启用 | 以后要开只是勾一下 |
| 12-04 | 默认深色 + 电光蓝；浅色主题 + 琥珀金可切 | 科技感；白天读长文用浅色 |
| 12-04 | 正文 980px | 1180 偏长（59 字 / 行），更窄又回到"太窄" |
| 12-04 | 采纳评审建议 1–6（补布局区间 / warn 通过条件 / 壳部件归 P4 / write 中间产物 / 示例分数改 5 / pattern 锚定） | 顾问 PASS；逐条提议经 owner 同意 |
| 12-04 | 模块粒度 = 源文件；`deep` 只做跨 root 同基名并页 | 按 root 末段聚合会生成超大模块，路线/上下游失效 |
| 12-04 | `map.json` 增 `generated.cache`；上下游口径写死 | 缓存损坏必须可见；口径不写会被各页各解 |
| 12-04 | 类比小插画用内置小图库（12–16 张，按关键词匹配） | 零 AI 成本、风格统一、不会出现坏图；覆盖面有限可接受 |
| 12-05 | 图谱工具名定 `lore_graph`（不叫 repo_graph） | 与 lore 既有 `lore_*` 命名一致，避免与上游混淆 |
| 12-05 | 本地提交暂不推送，待 owner 验证后再议 | 发版前先看真实页面 |
| 12-05 | `AGENTS.md` / `.mcp.json` 默认不在 sync 中刷新；显式 `resident.refresh: true` 才更新 | 零越界是硬指标；默认改仓库外文件会让人分不清「lore 更新」和「意外改动」 |

## 18. 术语对照

| 本文用词 | 代码 / 文件里的名字 |
|---|---|
| 账本 | `.lore/journal/`（`lib/journal.js`） |
| 原子 | `lib/atom.js` 的六类原子 |
| 地图 | `.lore/map.json` |
| 术语表 | `.lore/glossary.json` |
| 路线 | `map.json` 的 `tour[]` |
| 写手 | `lib/backend.js` 的后端（mcode / dsh） |
| 闸门 | `lib/lint.js` 的检查 |
| 冷读者 | 冷读者小测（§9） |
| 过期 | `stale` |
