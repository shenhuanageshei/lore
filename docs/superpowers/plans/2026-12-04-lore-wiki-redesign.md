# lore 页面重设计 · 实施计划（P1–P4）

> 依据：设计规格 `docs/superpowers/specs/2026-12-04-lore-wiki-redesign-design.md`（下称「规格」）
> 视觉参考：`docs/superpowers/notes/2026-12-03-lore-wiki-redesign/`（四个网页 + `atlas.css` + `atlas.js`）
> 纪律：每阶段独立验收；阶段内先测后码；不跨阶段扩展范围。

## 0. 交付总览

| 阶段 | 目标 | 关键新增 | 验收命令 |
|---|---|---|---|
| P1 骨架（零 AI） | 地图由程序算出来并入库 | `lib/map.js` · `lib/terms.js` · `lib/home.js` 新渲染 | `node --test test/map.test.js test/terms.test.js test/home.test.js` |
| P2 写页与组装 | AI 只写四段，页面由引擎拼 | `lib/write.js` · `lib/assemble.js` · `sync.js` 重写 · `backend.js` 加 mcode | `node --test test/write.test.js test/assemble.test.js test/sync.test.js test/backend.test.js` |
| P3 闸门与术语表 | 页面写完要过检查 | `lib/glossary.js` · `lib/coldreader.js` · `lint.js` 重写 | `node --test test/glossary.test.js test/lint.test.js test/coldreader.test.js` |
| P4 消费端与清理 | 壳 / MCP / 删旧模块 / 发版 | `site/*` · `server.js` · `mcp.js` · `resident.js` | `node --test`（全量）+ 壳手测清单 |

## 1. 全局约束（每阶段都适用）

1. **零依赖**：P1–P3 只用 Node 内置模块；P4 前端无框架、无 CDN、无外部字体。
2. **只写 `.lore/`**（加一个 post-commit hook）；绝不改业务源码。
3. **决策史与证据链一行不动**：`lib/journal.js` / `atom.js` / `hook.js` 的捕获逻辑 / `confirm.js` / `evidence.js` / `noise.js` / `cost.js` / `doctor.js` 不重写（`hook.js` 只允许改「提交后跑什么」）。
4. **纯函数优先**：新模块的判定与渲染尽量是纯函数（输入→输出），I/O 放边界层，便于单测。
5. **失败纪律**：绝不静默回落——后端不可用要报错；模型被替换要警告；抽不出的引用要进 `unresolved`；截断要标注。
6. **进 git / 不进 git**：`wiki/`、`map.json`、`glossary.json` 进 git；`.state/`、`cache/`、`write/` 不进 git。
7. **不碰清单**：spec 里「保留（不动）」的模块；测试里已有的 `test/.tmp/` 隔离约定；`.gitignore` 只按 §14 改两行。

## 2. P1 骨架（零 AI）

### 2.1 目标

把「这个仓库由哪几块组成、谁用谁、从哪读起」算出来，写进 `map.json`，并让首页从地图渲染。

### 2.2 任务

1. **`lib/map.js`（新）**
   - 导出：`extractFile(absPath)`（抽取器接口）、`builtinExtractors`（JS/TS/Python/Go/Rust/Java）、`resolveImports(files, repoRoot)`、`aggregateModules(entries, config)`、`topology(modules)`、`assignLayers(modules, config)`、`scoreEntries(modules, config)`、`buildTour(modules, entries)`、`buildMap({repoRoot, loreDir, config})`、`writeMap(loreDir, map)`。
   - 缓存：`.lore/cache/extract.json`，键 = 相对路径 + size + mtime；只重解析变过的文件。
   - `unresolved`：解析不到的 import 逐条记录 `{file, specifier, reason}`。
   - CLI 入口：`node lib/map.js <loreDir>`。
2. **`lib/terms.js`（新）**
   - 导出 `collectTermCandidates({map, pages})`：跨页重复标识符 / 反引号词 / config 键；滤掉语言关键字、路径、通用词；返回 `[{term, appearsIn[], source}]`。
   - 本期只产候选，不写 `glossary.json`（P3 才写）。
3. **`lib/config.js`（改）**
   - 新增 `parseConfigMap(text)`：`map:` 下的 `layers`（层命名/归属覆盖）、`entry`（入口覆盖）、`extractors`（外部抽取器路径，本期可只解析不加载）。
4. **`lib/home.js`（改）**
   - 新增 `renderHomeFromMap({title, map, axisPages})`：一句话定位（占位可后续由写手填）+ 路线 + 三层模块 + 统计数字；保留旧 `defaultHomePage` 供回退。
5. **`lib/cli.js`（改）**：新增 `map` verb，转发到 `lib/map.js`。
6. **`.gitignore`（改）**：删除 `.lore/wiki/`；新增 `.lore/cache/`。

### 2.3 文件清单

- 新增：`lib/map.js`、`lib/terms.js`、`test/map.test.js`、`test/terms.test.js`
- 修改：`lib/config.js`、`lib/home.js`、`lib/cli.js`、`.gitignore`、`test/config.test.js`、`test/home.test.js`、`test/cli.test.js`
- 不动：`lib/sync.js`、`lib/lint.js`、`lib/backend.js`、`site/`、`server.js`、journal 全家

### 2.4 验收

- **单测**：夹具仓库（系统临时目录 `mkdtempSync`，跑完即删）里放 JS + Python 小模块，断言 import 边、深度、扇入扇出、入口打分、路线顺序、`unresolved` 逐条可见、缓存二次运行只解析变过的文件。
- **检查命令**：`node --test test/map.test.js test/terms.test.js test/home.test.js test/config.test.js test/cli.test.js`
- **冒烟**：`node lib/map.js .lore` 生成 `.lore/map.json`；再跑一次，缓存命中（`generated.at` 变化但抽取耗时显著下降）。
- **人工**：打开 `map.json`，抽查 `lib/hook.js` 的 `downstream` 含 `lib/journal.js`、`lib/sync.js` 的层为「编排层」、路线前 3 步合理。

## 3. P2 写页与组装

### 3.1 目标

AI 只写四段（`summary` / `analogy` / `thirtySeconds` / `pitfalls`），页面由 `assemble` 拼成 8 个编号节；失败不写半页。

### 3.2 任务

1. **`lib/write.js`（新）**
   - `SEGMENT_SCHEMA`（规格 §8.1 的 JSON 原样）、`buildPrompt({page, map, glossary, previous})`、`parseSegments(text)`（dsh 文本兜底）、`validateSegments(obj)`、`snapshotRepo(repoRoot)` / `assertNoBoundaryChange(before, after)`、`writePage({loreDir, repoRoot, page, backend, now})`。
   - 产物：`.lore/.state/write/<page>.json`（四段 + `writer` 溯源 + `at`）。
   - 越界闸：调用前后快照对比，变了就本页失败并报告，不写页。
   - 模型替换：后端回报的 `requested` / `actual` 不一致时写入 `writer.replaced`，留给 lint 出警告。
2. **`lib/assemble.js`（新）**
   - `assemblePage({page, map, write, glossary, journal})` → 完整 markdown（frontmatter + 8 节）；决策史用现有 token 机制物化。
   - `sectionsOf(markdown)` → 供 manifest 建索引。
3. **`lib/sync.js`（重写）**
   - `planSync`（六类 reason，见规格 §10）、`writeSync`、`finalizeSync`（组装 + 盖戳 + 重建 HOME/manifest/graph + 写 `.lore/.state/gates.json` 的占位）。
   - 保留旧 CLI 形状：`sync plan` / `sync finalize`，新增 `sync write`；`node lib/sync.js plan <loreDir>` 参数不变。
4. **`lib/backend.js`（改）**
   - 新增 `mcodeBackend()`：`mcode exec --input - --cwd … --file … --output-schema … --model … --effort … --permission off --timeout … --output-format json`；解析 `requestedModel` / `modelReplacement`。
   - `enabled` 列表（默认 `["mcode","dsh"]`）：failover 只在 enabled 内；claude/codex/opencode 保留代码、默认不启用。
5. **`lib/manifest.js`（改）**：新增 `layer` / `tour_step` / `gates` / `writer` 字段；sections 索引由 `assemble.sectionsOf` 生成。
6. **`lib/hook.js`（改）**：post-commit 只跑 `map` + `finalize`，永不跑 AI（实现为内部 verb `sync refresh`：一个进程顺序跑 map → finalize）。

### 3.3 文件清单

- 新增：`lib/write.js`、`lib/assemble.js`、`test/write.test.js`、`test/assemble.test.js`
- 修改：`lib/sync.js`、`lib/backend.js`、`lib/manifest.js`、`lib/hook.js`、`test/sync.test.js`、`test/backend.test.js`、`test/manifest.test.js`、`test/hook.test.js`
- 不动：`lib/journal.js`、`lib/atom.js`、`lib/fold.js`、`lib/evidence.js`、`lib/confirm.js`

### 3.4 验收

- **单测**：schema 拒绝多余字段 / 超长 / 缺 `breaksAt` / `pitfalls` 不以 `@ 文件` 结尾；dsh 文本兜底解析；越界闸（夹具里让假后端改一个跟踪文件 → 本页失败）；模型替换写入 `writer.replaced`；组装出的页面 8 节齐全、决策史 token 已物化。
- **检查命令**：`node --test test/write.test.js test/assemble.test.js test/sync.test.js test/backend.test.js test/manifest.test.js test/hook.test.js`
- **冒烟**：在 `test/.tmp/` 的夹具仓库跑 `node lib/sync.js plan` → 手工喂一个假后端 → `node lib/sync.js write` → `node lib/sync.js finalize`，断言页面文件出现且 `git status` 只多 `.lore/`。

### 3.5 P2 实施决定（2026-12-04，已落地）

1. **模块 → 页面路径**：页面身份 = map 的模块 id；落盘 `wiki/component/<模块 id 的 / 换成 __>.md`；manifest 用 frontmatter 的 `module` 还原模块 id。
2. **内部 verb `sync refresh`**：post-commit 用；`plan` / `finalize` 参数形状不变，新增 `sync write`。
3. **六类 reason 优先级**：new > user-requested > cold-reader-failed > source-changed > map-changed > glossary-changed；`sync plan --all` 保留为兼容开关（理由标 `all`）。
4. **mcode 调用形态（2026-12-05 dogfood 修正）**：`--output-schema` 传**临时文件路径**（mcode README 明说支持文件路径；内联 JSON 在 `shell:true` 下会被引号撕开）；Windows 的 `.cmd/.bat` 垫片走 `shell:true` 并对含空格的 bin / 路径补引号；`--timeout` 必须传**带单位的 duration**（`240s` / `2m`，裸数字会被当成缺省值 → 5 秒即超时）；spawn 的 `EINVAL` 归为「不可用」以触发 mcode → dsh failover。doctor 的 mcode 探活需同口径（`.cmd` → shell），否则会出现「写页能用、doctor 说不可用」。
5. **既有页补物化**：finalize 递归扫 `wiki/` 下仍含 `{{LORE_JOURNAL}}` 的页面并物化；**不重盖** `code_sha`/`atoms` 戳（保最小修复面）；哨兵落在决策史标题之外时记 `journal-token-unfolded` 交给决策史闸，不强造标题。
6. **HOME** 目前只接 component 轴；docs 轴与翻译统计随 P4 壳重写处理。
7. **05 节「对外函数表」已具备数据条件（2026-12-05 更新）**：t-30 交付后 `map.json` 带 `symbols`/`exports`，页面可机械生成函数表；**登记为后续增强**（不阻塞 P5），届时只需在 `assemble` 的 05 节渲染该模块的 exports。
8. **长度闸按 Unicode 码点**计（比 JSON Schema 的 UTF-16 计数更严）。
9. **`--regen` 不单设旗标（2026-12-05 记录）**：规格 §14.5 的「冲突后重生成单页」由 `sync plan --all` + `sync write --only <page>` 覆盖，不另造 `--regen`。

### 3.6 插画决定（2026-12-04 owner 拍板）

类比小插画 = **内置小图库**：预置 12–16 张手绘风格 SVG（账本 / 地图 / 管道 / 漏斗 / 齿轮 / 传送带 等通用比喻），按 `metaphor` 关键词匹配，匹配不到就不放图；

> **2026-12-09 收口**：匹配与渲染**都在壳**（`site/shell.mjs` 的 `pickIllustration` + fetch 内联注入），**assemble 只输出纯文字类比卡**、MCP 取到的 md 页不含插画。细节以 §7.9 为单一真源。零 AI 成本。落地在 P4 壳渲染前完成（P2 的 assemble 先渲染纯文字类比卡，不阻塞）。

## 4. P3 闸门与术语表

### 4.1 目标

页面写完要过检查；术语表由程序抽候选、AI 写一句人话；冷读者小测只报 warn。

### 4.2 任务

1. **`lib/glossary.js`（新）**：`readGlossary` / `writeGlossary` / `fillPlain({terms, backend})`（每批 ≤30）/ `sourceHash` 幂等。
2. **`lib/lint.js`（重写）**：结构闸 / 术语闸 / 类比闸 / 长度闸 / 决策史闸；`pattern` 二次校验（以 `符号 @ 文件` 结尾）；`gates.json` 读写；`planSync` 消费闸门结果。
3. **`lib/coldreader.js`（新）**：`runColdReader({page, map, glossary, backend})` → `{recap, confusing[], analogyRisk}`；确定性判定（复述冒出本页术语表外的词 / `confusing` 非空 / 类比风险与 `breaksAt` 矛盾）；首版只写 `warn`。
4. **`lib/doctor.js`（改）**：加「写手可用性」检查（mcode/dsh 探活），不可用明确报错。
5. **改 `lib/sync.js`**：plan 读取 `gates.json`，把 `cold-reader-failed` 并进 worklist；连续 2 次失败标 `blocked`。

### 4.3 文件清单

- 新增：`lib/glossary.js`、`lib/coldreader.js`、`test/glossary.test.js`、`test/coldreader.test.js`
- 修改：`lib/lint.js`、`lib/doctor.js`、`lib/sync.js`、`test/lint.test.js`、`test/doctor.test.js`、`test/sync.test.js`

### 4.4 验收

- **单测**：术语闸（未解释术语必红 + 就地解释放行 + 白名单放行）；类比闸（缺 `breaksAt` 必红）；长度闸（41 字 / 301 字必红）；结构闸（自动段与 `map.json` 不一致必红）；冷读者判定（三种红条件各一例）；`gates.json` 处置记录（修复 / 豁免）影响「通过」。
- **检查命令**：`node --test test/glossary.test.js test/lint.test.js test/coldreader.test.js test/doctor.test.js`
- **变异对照**：故意塞一条未解释术语 → 闸门必红；删掉 `breaksAt` → 必红；把 `map.json` 的 `layer` 改一格 → 结构闸必红。

### 4.5 P3 实施决定（2026-12-04）

1. **doctor 写手不可用 = 报告级**（`writer.ok=false` + 醒目行 + `--json` 字段），不改退出码——doctor 的契约是「报告而非断言」；真正的兜底在 `sync write`（无可用写手时 fail-closed）。
2. **通过线用 `lint.passed`**（warn 语义：无未处理 warning 且无 blocked）；`lint.clean` 保留旧 drift 语义供兼容，P4 消费端必须读 `passed`。
3. **`configKeys` 生产者住 `lib/glossary.js`**（`extractConfigKeys`），`lib/terms.js` 保持纯函数——避免 `terms → config` 的反向依赖。
4. **blocked 页无条件跳过**（含 `sync plan --all`）：blocked 的语义就是等人处理，自动重写会掩盖问题。

## 5. P4 消费端与清理

### 5.1 目标

壳按设计稿上线（深色电光蓝默认、浅色/琥珀金可切、路线带、分层地图、8 节页、术语表、设置页）；MCP 五工具；删掉旧模块；发 v1.0.0。

### 5.2 任务

1. **`site/shell.mjs` + `site/index.html`（重写）**：按设计稿实现——顶栏（tab / 搜索 / 外观切换 / 同步状态）、路线带、三栏（左路线+层 / 中 8 节 / 右目录+上下文）、分层地图（点选 + 搜索高亮）、术语表页、设置页；字号、配色、间距照 `docs/superpowers/notes/2026-12-03-lore-wiki-redesign/atlas.css` 的 token；正文 980px；断点照规格 §12.2。
2. **`server.js` + `lib/serve.js`（改）**：新增 `/api/map`、`/api/glossary`、`/api/gates`、`/api/config`（读写 `.lore/.state/sync.json`）、`/api/backend/probe`；保留既有 `/api/sync/status`。
3. **`lib/mcp.js`（重写）**：`lore_tour` / `lore_map` / `lore_glossary` / `lore_page` / `lore_ask`；`lore_page` 支持按节取。
4. **`lib/ask.js` / `lib/section.js` / `lib/graph.js`（重写）**：检索面向新页结构；graph 输出 `map.json` 的模块/层/边。
5. **`lib/resident.js`（改）**：只写 `AGENTS.md`（改指引：先 `lore_tour` + `lore_map` → `lore_glossary` → `lore_page`）；删除 `CLAUDE.md` 生成分支。
6. **删除**：`lib/host.js`、`lib/i18n.js`、`lib/translate.js`、theme / flow 轴代码路径、`lintMissingDiagram` / `lintMissingMechanism` / `mermaidIssues` 及其测试。
7. **迁移**：删旧 `.lore/wiki/`；`config.yml` 删 `axes.theme` / `axes.flow` / `language`，加 `map:` 与 `writer:`；`.mcp.json` 刷新为相对路径。
8. **文档**：README / ROADMAP / CHANGELOG（`[1.0.0]`）/ 版本号；`docs/superpowers/notes/` 的设计稿保留。

### 5.3 文件清单

- 重写：`site/shell.mjs`、`site/index.html`、`lib/mcp.js`、`lib/ask.js`、`lib/section.js`、`lib/graph.js`
- 修改：`server.js`、`lib/serve.js`、`lib/resident.js`、`lib/init.js`、`lib/migrate.js`、`README.md`、`docs/ROADMAP.md`、`CHANGELOG.md`、`package.json`、`.claude-plugin/plugin.json`
- 删除：`lib/host.js`、`lib/i18n.js`、`lib/translate.js`、对应测试与 theme/flow 相关代码路径

### 5.4 验收

- **全量测试**：`node --test`（0 失败；`doctor.test.js` 的两条自指金丝雀按既有口径处理）。
- **壳手测清单**（逐条勾）：深色默认 / 切浅色 / 切琥珀金；路线带 ←/→；地图点选 + 搜索高亮；8 节齐全；概览/深入切换；决策史展开；术语悬浮；设置页保存后 `.lore/.state/sync.json` 变化；窄屏（<1120）单栏。
- **MCP 冒烟**：`node lib/mcp.js` 起 stdio，依次调 `lore_tour` / `lore_map` / `lore_glossary` / `lore_page` / `lore_ask`，断言都返回非空。
- **验收目标**：规格 §2.1 七条全部通过。

### 5.5 真实跑页（dogfood）发现与修复（2026-12-05）

v1.0.0 打 tag 后真跑页面，暴露的问题全部是「静态测试过了、真实链路才现形」的一类：

| # | 现象 | 根因 | 处置 |
|---|---|---|---|
| 1 | `sync write` 直接 `spawn EINVAL` | mcode 是 `.cmd` 垫片，后端 `shell:false` 直 spawn（Windows 不允许） | `.cmd/.bat` 走 shell + 对含空格路径补引号；schema 改传临时文件；EINVAL 归为「不可用」以 failover |
| 2 | mcode 5.5 秒报「run timed out」 | `--timeout` 传裸数字 240，而 mcode 要 `30s`/`2m` 这种 duration | 传 `240s`；同时修 `--diagnostics-dir` 必须为空目录 |
| 3 | 首页顶部红条「页面目录加载失败 404」 | 一页没生成时缺 `wiki/.manifest.json`，壳当成致命错误 | 404 → 空骨架 + 柔和提示「还没有页面」；真异常才报错 |
| 4 | 首页大标题竖着堆成一列 | hero 渲染在 980px 正文栏内，右列 600px 插画把标题列挤到 ~200px | hero 移到三栏网格之外（`#hero-band`），标题列 `min-width:0` |
| 5 | 「谁写的」显示 `mcode · [object Object]`，并误报「模型被替换」 | writer 的模型对象被拼进字符串；`replaced` 比较把 `structuredOutputMode` 当差异 | `replaced` 只比 provider/model/variant；产物里只落人话标签 |
| 6 | fresh clone 里 `/site/` 404（`/wiki/` 与 `/api/map` 正常） | 单仓服务静态根指向 `.lore/site/`（迁移副本，不进 git） | 服务启动时从仓库根 `site/` 对齐，失败不挡服务 |

同类教训（值得记住）：**「文件存在」不等于「路径对」**——mcode 的 `.cmd`、manifest 的 404、`.lore/site` 的副本，三处都是本地能跑、干净环境必挂。验收里「fresh clone」那条不是形式主义。

### 5.6 冷读者小测的首次实测（2026-12-05 03:30）

接线后对 HOME + 4 个模块页各跑一次（每次含 1 次自动重试）。**复述全部准确**，示例：

- `lib/journal.js`：「唯一写入口：原子经 normalizeAtom 校验后按补零 ISO ts 切年月日 ndjson 追加，不合格抛 AtomRejected 零落盘。」
- `lib/map.js`：「用内置抽取器把源码解析成依赖图，按深度分入口/编排/基础三层，从最高分入口 BFS 生成最多 15 步阅读路线写入 map.json；解析不到的依赖记入 unresolved。」
- `lib/sync.js`：「编排同步三段：plan 只看地图与门禁列工单，write 让 AI 只写四段，finalize 零 AI 机械组装成页并重建索引。」
- HOME：「仓库含 43 个模块、108 条依赖边，分入口/编排/基础三层；建议从 lib/cli.js 顺依赖读…」

**误报率实测：5/5 页判红**，原因全部是 `confusing` 非空（每页能挑出 3–7 条「没讲清」）。规格 §9 的判定是「confusing 非空 = 红」，对正常页等于 100% 失败——正是规格预期要观察的现象（首版只 warn，不阻断发布）。

**已裁决（owner 2026-12-05）**：取第 2 种——**`confusing` ≥ 3 条判红，1–2 条只记 warn**；术语越界与 `analogyRisk` 矛盾仍一票判红。规格 §2.1/§9/§10 已同步；默认 `coldReader.enforce=false`（warn 档不进工单、不标 blocked），error 档才进重写队列。实现见提交 8afcd10，真跑实测「confusing 6 条（≥3）→ failed」。

**对第 1 条的判断**：冷读者的复述能准确说出「由哪几块组成 / 怎么协作 / 从哪读起」——这条验收的实质证据已经成立；判红的那些条目是页面质量的改进清单，不是「读不懂」。

### 5.7 七条验收证据（截至 2026-12-05 03:07）

| # | 验收 | 证据 | 状态 |
|---|---|---|---|
| 1 | 新人 5 分钟能说出组成/协作/起点 | 首页已就绪（9 页 / 43 模块 / 15 步路线 / 15 术语）；**待 owner 亲读判定** | ⏳ |
| 2 | 每页可读 | **43/43 页**（缺页归零）· 43 个模块页**零告警**；仅 `(journal)` 伪条目有 127 条历史 trailer-only（仓库既有噪音） | ✅ |
| 3 | 成本：每页一次调用、AI 只写四段 | 43 页实测 · 平均 18.9 秒 · 最长 34.7 秒；成功率 ~92%。**AI 产出量：平均 409 字/页**（最多 550、最少 257；摘要 27 字 / 30 秒 262 字 / 坑 5.5 条），对比旧管线整页重写（400–950 行） | ✅ |
| 4 | 保鲜：无关改动零 AI | **幂等实测**：finalize 后再 `sync write` → 成本账本 9746 → 9746 字节（零调用）；`planSync` 工单 **0 条**（机械类 reason 会清零、冷读者 warn 档不进工单） | ✅ |
| 5 | 零越界 | 默认配置 finalize 后 AGENTS.md 探针字节保留；**整轮 finalize 前后 `.lore` 之外的 git status 行完全一致**（2026-12-05 03:52 实测）；`resident.refresh` 开关显式控制 | ✅ |
| 6 | 决策史不回归 | journal **575 原子**（多轮 sync 后不变）；43 页 07 节均由引擎物化真实决策；`lore evidence` 正常输出 8 条结论；`lore confirm` 仍在（无参时 exit 1 且不打印用法，属小 UX 缺口，已记录） | ✅ |
| 7 | fresh clone 直接可读 | 干净克隆：**43 页都在**、`/site/` 200（69KB）、manifest 200（117KB）、`/api/map` 与 `/api/glossary` 200；`.lore/site` 启动自愈 | ✅ |

**只剩第 1 条**需要人读一遍；其余六条均有机器可复现证据。

### 5.8 P4a 实施决定（2026-12-05）

1. **首页「决策史」锚点**用 manifest 的 atoms 计数（真实读数）链接到各页 07 节，**不新增 journal 聚合端点**；若要全仓决策流，另开决策。
2. **旧壳部件确认下线**：同步控制台页、F1–F5 快捷键、mermaid 灯箱、锚点注记、语言切换、旧底部状态行——设计稿无对应组件。同步状态胶囊保留。
3. **页面路径**：`wiki/component/<id>.md`；`lore_page` 接受 `page:<axis>/<id>`、`<axis>/<id>`、模块 id 与 wiki 路径。
4. **`lib/serve.js` 启动前置**放宽为「`wiki/.manifest.json` 或 `map.json` 至少一个」，让「地图已生成、页还没写」的仓库也能起服务。

## 6. 阶段状态表（每次交付时填）

| 阶段 | 状态 | 交付摘要 | 验收证据 |
|---|---|---|---|
| P1 | 已交付 · 已验收 | 地图 / 术语候选 / 首页渲染器（零 AI；finalize 接线在 P2）；`map.json` 入库 | 提交 `eb3619d` + 修复轮；修复后单测 85/85、全量 924 项 / 921 过（2 条红为既存 doctor 金丝雀）；地图 42 模块 / 90 边 / 15 步 / 0 unresolved |
| P2 | 已交付 · 已验收 | 四段契约 / 八节组装 / mcode 后端 / sync 重写 / HOME 接线 + 决策史物化修复 | 提交 `d7dc072`；P2 验收 138/138；修复轮 54/54；全量 900 项 / 886 过（13 红 = 2 既有金丝雀 + 11 条旧轴用例，归属见 §6.2） |
| P3 | 已交付 · 已验收 | 五道确定性闸 + gates.json / glossary（含 configKeys 生产者）/ coldreader（warn-first）/ doctor 写手探活 | 提交 `1ba59a4`；P3 验收 131 项 / 129 过（2 条红为既有 doctor 金丝雀）；全量 933 项 / 921 过 |
| P4a | 已交付 · 已验收 | 壳重写 / server 五端点 / MCP 五工具与检索 | 提交 `bee14d2`；验收 115/115 全绿；全量 856 项 / 845 过（10 红 = 2 既有金丝雀 + 8 自动档） |
| P4b | 已交付 · 已验收 | 自动档迁移 / 旧模块清理 / 迁移与 v1.0.0 | 提交 `4dc5f0f`；runner+cost 50/50（8 条旧用例按新语义改写）；全量 771 项 / 769 过（仅 2 条 doctor 金丝雀）；版本 1.0.0，tag `v1.0.0` |
| P4c（增量） | 已交付 · 已验收 | 冷读者判红门槛 = `confusing` ≥3（owner 裁决）· 第三套强调色青绿 · 骨架/页面自解释 | 提交 `8afcd10`；真跑实测「confusing 6 条（≥3）→ failed」且 warn 档不阻断；青绿 `#2DD4BF`（深）/`#0F766E`（浅），设置项 + `?accent=teal` 生效 |
| P5a t-30 | 已交付 · 已验收 | 符号/导出抽取 + import 绑定与调用点 + 反向索引 + `lore symbol`/`refs` | 提交 `ae72db5` + 评审修复 `8afcd10`；79/79 单测；真仓 `symbol buildSymbolIndex` / `refs parseSegments` 符合预期；map v2 / 44 模块 / 无行号字段 |
| P5b t-33 | 已交付 · 已验收 | 测试↔代码边：地图 v4 加 `tests[]`（静态 import 归一 + spawn 字面量）、三档判定（直接/间接/启发式）、`lore tests` + `context` 接线 | 提交 `83d0808`；地图 v4 / 52 个测试文件 / 11 条字面量 spawn 边；真实仓 `context lib/hook.js` 带出 `test/hook.test.js` 且标「直接」；三段测试 89/89、全量 1008 项 / 1006 过（仅 2 条 doctor 金丝雀） |
| P5c t-31 | 已交付 · 已验收 | 文档↔代码边：地图 v5 加 `docs[]`（模块+真符号、同段命中、20 条上限）、`lore docs` + `context` 接线 | 提交 `4097e46`；地图 v5 / 91 篇扫出 70 篇成边（21 篇无真符号被正确排除）/ 293 条符号边 / 1 篇截断；真实仓 `lore docs lib/hook.js` 命中 7 篇（captureHead / maybeRefresh）；三段测试 104/104、全量 1032 项 / 1030 过（仅 2 条 doctor 金丝雀） |
| P5d t-35 | 已交付 | 插画库：12 张 SVG 独立文件成唯一真源；壳改 fetch + innerHTML 注入（`<img>` 不继承 `currentColor`，深色主题下会看不见——评审 #1 挡下）；migrate 递归拷 `assets/` | 提交 `10999f7`；`test/shell.test.js` + `test/migrate.test.js` 81/81；实测 12 文件含 `viewBox`/`currentColor`、无 `<text>`，壳内联常量已删 |
| P5e t-29 | 已交付（契约层） | `lore_graph` 最小适配层：只读数据层（复用 outcap 预算闸 + 四类降级）+ 鸭子类型薄壳（面缺失恰一行 warn、卸载幂等） | 提交 `9169971`；`test/loregraph.test.js` + `test/hostadapter.test.js` 17/17；grep 确认两模块零写盘。**真机安装属 owner 步骤**，接线指引见 notes/2026-12-09-lore-graph-host-wiring.md |
| P5f t-32 | 已交付 | 被动提醒注入 + read-state：整档读注入 `relatedUnread`（关系级上限 2 次），部分读不解除，坏读态 fail-open，2,000 条 LRU | 提交 `a0dee09`；`test/readstate+remind+mcp` 32/32；真仓手验读 `lib/hook.js` 注入 3 条邻居（带 why），取 `section` 不注入 |
| P6 t-51 | 已交付 + 已安装 | DSH 原生插件 `plugin/dsh`（`@dsh-external/dsh-lore`）：六个只读工具，`lib/payloads.js` 抽出宿主无关层（MCP 与插件共用）；只读、不写盘、工作区取 `session.header.cwd` | 提交 `9f20daa` → `aef6a7f` → `979bfa2`；S1 `test/mcp+mapload` 82/82 且测试未改；插件单测 **25/25**；**三轮代码评审全部 `VERDICT: PASS`**；真机已装入 desktop profile（备份 `package.json.bak-lore-20261211-230931`），冒烟注册 6 工具、本仓 `lore_map` 5943 字符含 `truncated` |
| P6c t-55 | 已交付（待重启验证） | DSH 工作台看板：侧栏「Lore」+ 主区 iframe **直连** lore 服务器；宿主 `GET /dsh-lore/repos` 合并两份注册表（非 GET 405、坏注册表降级） | 提交 `8152130`；插件单测 41/41；真机 `buildReposView` 输出 lore 仓 `running:true port:7122`；面板需重启 DSH 后肉眼确认 |
| P7 t-52 | 已交付 | `lore_context` / `lore_impact` 原生化：payloads 增两载荷（复用 `impactOf`/`contextOf`）、outcap 增 `impact`/`context` 形状、插件共八工具 | 提交 `5efa27d`；窄测试 129/129（outcap+payloads+mcp+plugin）；`lore_ask` 轴缺 id 回退与 `takeMapFor` 统一见收口轮 |
| P10 t-65 | 已交付（待重启验证） | 外观持久化 `/api/prefs`（服务端为准，换端口/顶层站点不丢）、端口稳定+注册去重、面板 `#home` 与记住仓、写手模型/effort 下拉 `/api/writer/options` | 提交 `d5f28a2`；shell+server+serve **153/153** |
| P10 t-66 | 已交付（待重启验证） | 自检端点 `/dsh-lore/selfcheck`（apply 次数、逐工具 ok/error、toolsService 形态、warn 环形缓冲） | 提交 `d5f28a2`；插件 **90/90** |
| P10 t-67 | 已交付（待重启验证） | 自报名对齐 patch id（`dsh-lore` → `lore`）+ 防漂移测试 | 提交见下一行；插件 **91/91** |
| P11 t-68 | **已交付 · 真机已验证** | 工具补 `output{schema,render}`（宿主原文证明的根因）；重启后 selfcheck 八工具全 `ok:true`，本会话真实调用 lore_context/lore_map 均返回数据 | 提交 `b135a65`；插件 92/92；`lore_context lib/backend.js` → layer=编排层/fanIn=5/upstream 5 个 |
| P11 t-69 | **已交付 · 真机已验证** | 地图永不过期：post-commit 直接重建（best-effort / `LORE_NO_MAP_HOOK=1` 可关）+ 插件按 `generated.sha` 兜底（5s 缓存 / 单飞 / 失败回旧） | hook 24/24 · 插件 98/98；提交 `f59142b` 后 `map.sha=f59142b`、56 模块 |
| P11 t-70 | **已交付 · 真机已验证** | 「05 入口与约定」补实料（exports 12+共 N / 符号规模 / 入口分 / 外部依赖，全部有界）+ 45 页零 AI 重新物化；`lore_map` 单模块补 `entryScore`/`reasons`/`routeNote` | assemble+payloads 34/34；`lore_page … section=05` 已返回实料 |

### 6.1 P1 代码评审修复轮（2026-12-04）

评审产出 11 条（2 🔴 / 7 🟡 / 2 🔵，`VERDICT: FAIL`）。修复轮范围 = 代码 7 条：

1. 🔴 `modules` 投影补 `extracted` / `language`（deep 多源 = 每个源都解析成功才算 `true`）；
2. 🔴 `lib/migrate.js` 的 `GITIGNORE_LINES` 删掉 `.lore/wiki/`，并主动删除已存在的该行（否则 finalize 加回来）；
3. 🟡 `.json` 等「解析得到但非模块」的引用不计入 `unresolved`；
4. 🟡 `parseConfigMap` 支持与 key 同缩进的块序列，无法识别的子行报错而非静默丢弃；
5. 🔵 缓存区分「版本不匹配（重算，corrupt=false）」与「结构损坏（corrupt=true）」；
6. 🔵 删除未使用的 `TOUR_MIN_STEPS` 导出；
7. 🔵 JS import 抽取先屏蔽字符串字面量，避免字符串里的 import 造假边。

文档侧同轮修正：规格 §6.1 增 `extracted`/`language` 与缓存语义、§16 术语统一（`layers.assign` + `entry`，钉边不算 P1）；计划 §2.4 夹具改用系统临时目录。

修复轮结果（2026-12-04 已完成并提交）：7 条全部落地，各带回归测试；额外按设计 §4/§14 把 `.lore/cache/` 补进 `GITIGNORE_LINES`（否则旧仓库会把抽取缓存一起提交），并修正 `maskCode` 未闭合单行字符串的偏移 +1（第 7 条正确取回 specifier 的前提）。

遗留 follow-up：`lib/init.js:21` 的注释仍写「.state/wiki/site 三行」，实际已是 state/cache/site/human 且 wiki 不再忽略——P2 顺手改。

暂缓：`terms.configKeys` 的生产者留到 P3 术语表接线；`renderHomeFromMap` 的 finalize 接线留到 P2。

### 6.2 P2 后的已知红清单（2026-12-04）

P2 重写 `sync` 后，旧轴用例按归属分批转绿；期间它们**保持红**以便发现新回归：

| 红 | 条数 | 归属 | 原因 |
|---|---|---|---|
| `test/note.test.js` 决策史物化 | 1 | P2 修复轮（进行中） | finalize 不再物化既有页的 `{{LORE_JOURNAL}}`，踩红线 → 已派修 |
| ~~`test/lint.test.js` stale 集成~~ | ~~2~~ | **P3 已转绿** | 已按 `map.json` + frontmatter `code_sha` 口径改写（未 skip、未删） |
| `test/mcp.test.js` `lore_ask` theme-deep | 1 | P4 | 旧 ask 依赖已删除的 theme-deep 轴结构 |
| `test/runner.test.js` + `test/cost.test.js` 自动档 | 8 | P4 | `planSync` 改为 map 驱动，旧 runner 不消费新工单；自动档需适配或明确下线 |
| doctor 自指金丝雀 | 2 | 既有 | 本仓库 post-commit hook 缺失 + 断流，非本次回归 |

### 6.3 评审缺口记录

- **P1 代码评审**：`advisor(type='code')` 连跑两轮均为空输出（`advisor-dsh-29e40b0829b44087` 9 字节、`advisor-dsh-36bf593602094e7c` 6 字节，无 findings、无 VERDICT）。按纪律不自动重试；改为有界人工自审：非内置依赖（仅 `node:*`）、写盘目标（仅 `.lore/map.json` 与 `.lore/cache/extract.json`）、非确定性来源（只有 `generated.at` 用 `new Date()`）、子进程用途（仅本地 `git rev-parse`，失败返回 null）、缓存键与损坏降级、路径拼接无越界——未发现缺陷。
- **待办**：P2 前若仍要 advisor 评审，需要换评审模型（本会话默认 `zai-coding-cn:glm-5.3` 两轮都只回 2–3 个字）。

## 7. P5 知识图谱（v1.0.0 之后，2026-12-05 排定）

来源：`dsh-thincoder-suite` 交接文档 `handoff/2026-12-04-lore-repo-graph-gap.md`（上游 ThinCoder repo_graph）。**工具名定 `lore_graph`**（owner 2026-12-05 裁决）。

**owner 指定顺序：先「查得到」**（符号 / 影响面 / 测试边），「不用查」类（被动提醒）后置。**2026-12-06 owner 确认**：`context`（动笔前上下文包）提前并入 t-28，与 `impact` / `overview` 同批交付（见 §7.2）。

| 顺位 | 能力 | 说明 | 账本 |
|---|---|---|---|
| 1 | 符号反查 `symbol` / `refs` | 谁在用某个导出符号；**已交付（2026-12-05，S1–S4 + 评审修复）**，map v2 带 symbols/exports/imports/calls | t-30 ✅ |
| 2 | 多跳影响面 `impact` + 上下文包 `context` + 全仓骨架 `overview` | 1–4 跳 BFS；枢纽模块与**模块级互相依赖**；context 含层/上下游/行数/页面（2026-12-06 owner 确认并入） | t-28 |
| 3 | 测试↔代码边 | 改这段代码会挂哪些测试（直接/间接分开） | t-33 |
| 4 | 文档↔代码边 | 复用 docs 轴，不重复扫盘 | t-31 |
| 5 | DSH 适配层 `lore_graph` | 只读工具，宿主面缺失恰一行 warn | t-29 |
| 6 | 被动提醒注入 + read-state | 注记≠已读；依赖宿主缝，最后验证 | t-32 |
| 7 | 输出预算与降级行 | 大仓不失控、失败不静默 | t-34 |

不做：向量检索、LLM 抽边、常驻 watcher、跨仓一张图、改写宿主工具输出、复制 suite 的流程逻辑。

### 7.1 t-30 符号级查询设计（2026-12-05 owner 拍板：包含调用关系）

> **已交付（2026-12-05）**：S1–S4 全部落地（提交 `ae72db5`），代码评审 4🟡+5🔵 的修复见 `8afcd10`；宿主复跑验收 79/79，账本 t-30 已标完成。

**目标**：输入一个符号名，一次回答「它定义在哪个文件、谁在用它、谁在调用它」。这是「先做查得到」的第一刀。

**现状缺口（2026-12-05 实测更正，原稿此处写错；2026-12-08 补注：t-30 交付后已有 `symbols`/`exports`/`imports`/`calls`，但当时确实没有）**：t-30 之前 `map.json` **没有** `symbols` / `exports` 字段——实测 `modules[]` 只有 `id / sources / extracted / language / layer / layerName / depth / fanIn / fanOut / upstream / downstream / external / entryScore / reasons`，`edges[]` 只有文件级边（`{"from":"lib/ask.js","to":"lib/section.js","kind":"import"}`），缓存 `.lore/cache/extract.json` 也只有版本头。

因此 t-30 的**第一步不是补 import 绑定，而是先补符号与导出抽取**（顶层 function / class / const / export 形态），再补 import 绑定，最后补调用点。原稿把这三件事说成「只差最后一件」，是把未实现的能力当成了已有能力。

**数据模型（写进 `map.json`，`version` 升 1 位）**：

```jsonc
// modules[] 里每个模块新增两组（多源模块按并集 + 按名排序去重）
"imports": [
  { "from": "lib/advisor.js", "specifier": "startAdvisor", "localName": "sa", "kind": "named" },
  { "from": "lib/advisor.js", "specifier": "default",       "localName": "Advisor", "kind": "default" },
  { "from": "lib/util.js",     "specifier": "*",            "localName": "util",   "kind": "namespace" }
],
"calls": [ { "name": "startAdvisor", "localName": "sa", "kind": "call|method|construct" } ]
```

**反向索引（纯函数，`lib/symbols.js`）**：

```js
buildSymbolIndex(map) -> {
  "startAdvisor": {
    definitions: [{ file: "lib/advisor.js" }],
    imports:     [{ file: "lib/mcp.js", localName: "sa", via: "named" }],
    calls:       [{ file: "lib/mcp.js", localName: "sa", kind: "call" }],
    degraded:    false   // 该符号的调用点是否可信（非 JS/TS 文件为 true）
  }
}
```


**实施阶段（一次派发，四个阶段按序执行）**：

| 阶段 | 做什么 | 完成判据 |
|---|---|---|
| S1 符号与导出抽取 | `lib/map.js` 抽取器新增：顶层 function / class / const 声明与 export 形态（具名导出、默认导出、re-export），写入 `modules[].symbols` / `modules[].exports`；缓存版本号升级 | 夹具仓能抽出 `startAdvisor` 的定义与导出；本仓 `modules[]` 出现非空 symbols/exports |
| S2 import 绑定与调用点 | 同文件再抽：`imports[]`（default / named / alias / namespace / dynamic）与 `calls[]`（call / method / construct），别名与命名空间展开 | 别名导入 `import { startAdvisor as sa }` 能解析到真实符号名；`.py`/`.go` 标注 `degraded` |
| S3 反向索引与 CLI | 新文件 `lib/symbols.js`（纯函数）+ `lore symbol` / `lore refs` 两个动词（含 `--type` / `--offset` / `--limit` / 截断报数） | 账本 t-30 的三条判据全过 |
| S4 夹具与真仓验收 | 测试夹具 + 本仓库真跑 | `lore symbol buildSymbolIndex` 定位到 `lib/symbols.js`；`lore refs parseSegments` 列出 `lib/write.js` 的调用点 |
**锚点约定（硬约束）**：引用一律记 `符号 @ 文件`，**不记行号**——2026-10-19 定案（实测全库带行号的锚点 100% 漂移，行号不参与判定）。

**CLI（`lib/cli.js` 两个新动词）**：

```bash
lore symbol <name>                    # 定义处（多个定义全列，不猜）
lore refs <name> [--type import|call|all] [--offset N] [--limit M] [--json]
```

行为约定：
- **精确匹配**：按导出名或本地名精确匹配；近似名（`startAdvisors`）**不命中**，不退回模糊搜索（模糊交给已有的 `lore_ask`）。
- **不猜**：同名符号有多处定义时全列出并标注「有歧义」，不挑一个当答案。
- **截断必报数**：结果被 `--limit` 截断时输出「共 N 条，已返回 M 条，用 --offset 翻页」，绝不静默截断。
- **空结果说清楚**：符号不存在 → 明确说「没有这个符号」，并给出最接近的 3 个候选（仅在名字相似度高于阈值时给，标注「只是相似，不是命中」）。
- **降级可见**：非 JS/TS 文件的调用点不可靠 → 该符号 `degraded: true`，输出里带一行「该符号在 N 个非 JS/TS 文件中只统计了导入关系，调用点未知」。

**影响文件**：

| 文件 | 改动 |
|---|---|
| `lib/map.js` | 抽取器补 import 绑定与调用点；`version` 升级；缓存键包含新字段 |
| `lib/symbols.js`（新） | `buildSymbolIndex` / `findDefinitions` / `findRefs` / `nearestNames`（纯函数，零 IO） |
| `lib/cli.js` | 新增 `symbol` / `refs` 两个动词进 USAGE 与分发 |
| `.lore/map.json` | 重新生成并入库（含新字段） |
| `test/symbols.test.js`（新） | 反向索引与 CLI 行为用例 |
| `test/map.test.js` | import 绑定与调用点抽取用例 |

**验收标准（对应账本 t-30）**：

1. 夹具仓 `symbol("startAdvisor")` 返回定义文件（`lib/advisor.js`）+ **全部** import 它的文件（含别名导入 `import { startAdvisor as sa }` 的调用方）。
2. 近似名 `startAdvisors` **不命中**（返回「没有这个符号」+ 可选近似候选，且明确标注只是相似）。
3. `refs --type import` 只返回导入关系；`--type call` 只返回调用关系；`--type all` 两者都给并分栏。
4. `--offset/--limit` 真能翻页；截断时输出总数与翻页提示。
5. 本仓库真跑：`lore symbol buildSymbolIndex` 能定位到 `lib/symbols.js`；`lore refs parseSegments` 能列出 `lib/write.js` 里的调用点。
6. 多语言夹具（`.py`/`.go`）不报错，调用点标注 `degraded`。

**不做**：模糊/语义搜索（交给 `lore_ask`）、跨仓查询、LLM 抽边、常驻监听。

**风险与对策**：

| 风险 | 对策 |
|---|---|
| 调用点误判（同名局部变量、字符串里的调用） | 只统计「解析得到绑定」的调用；`degraded` 标注；不做跨文件类型推断 |
| 别名与命名空间导入漏判 | 夹具覆盖 default / named / alias / namespace / dynamic import 五类 |
| map.json 变大 | 只存符号名与文件，不存行号与代码片段；实测本仓增量 < 15% |
### 7.2 t-28 影响面 / 上下文包 / 全仓骨架设计（2026-12-06 owner 已确认口径）

**目标**：改一个模块之前，能一眼看到「会影响谁、影响多远、这个模块的上下文是什么、全仓的枢纽和循环在哪」。

**现状核实（2026-12-06 实测，避免又按假设设计）**：
- `map.json` 只有 modules / edges / entryPoints / tour / unresolved + （t-30 后）symbols 等模块内字段，**没有文档区**（2026-12-08 补注：该快照写于 t-30 交付前，模块内字段部分已过时，结论「没有文档区」仍成立）；
- `lib/docs.js` 的 `docsExtractor` / `readmeExtractor` / `roadmapExtractor` 只被注册（lib/docs.js:207-210），**没有被任何调用方使用**；
- 模块**没有行数**字段；
- 44 个模块**各有 wiki 页面**（`.lore/wiki/component/<slug>.md`）。

**owner 确认的口径**：
1. 「归属文档」= **该模块自己的 wiki 页面**，不是 `docs/` 下的 md；`docs/` ↔ 代码的边留给 t-31。找不到页面时明确说「该模块还没有页面」。
2. `map.json` 升 **version 3**，新增 `modules[].loc`（该模块所有 source 的行数之和）。行数在 map 阶段算好，查询期零 IO。
3. 影响面只沿**反向边**（谁依赖我）做多跳 BFS；正向依赖已由 t-30 的 `symbol` / `refs` 覆盖。
4. 大结果必须截断并报总数（沿用 t-30 规矩）。

**数据与接口**：

```js
// lib/impact.js —— 纯函数，零 IO
impactOf(map, moduleId, { depth = 2, limit = 50 })
// -> { module, depth, hits: [{ module, hop }], total, returned, truncated, cycles: [...] }
//    只走 upstream（依赖我的模块）；同一模块取最小 hop；出现环不无限展开，记入 cycles 并停止该支

contextOf(map, moduleId, { pageExists })
// -> { id, layer, layerName, depth, fanIn, fanOut, loc,
//      upstream: [...], downstream: [...], external: [...],
//      page: { path, exists },              // pageExists 由调用方注入（保持纯函数）
//      impact2: { count, sample } }         // 2 跳影响计数 + 前 5 个样例

overviewOf(map, { hubs = 10 })
// -> { hubs: [{ module, fanIn, layerName }], cycles: [[a, b]], moduleTotal }
//    cycles = 模块级互相依赖（A→B 且 B→A 的模块对），用于看「互相依赖」的坏味道；不发散到目录粒度
//    moduleTotal = 通过 modulesOf 过滤后的模块数（有非空 id 的才算模块）：CLI 的「共 N 个模块」
//    直接用它，不在 lib/cli.js 里复制一份过滤判定（2026-12-06 代码评审 🔵 清理后单一真源）
```

**CLI（`lib/cli.js` 三个新动词）**：

```bash
lore impact <module> [--depth N] [--limit M] [--json]
lore context <module> [--json]
lore overview [--hubs N] [--json]
```

行为约定：
- **模块不存在**：明确说「没有这个模块」，并给最接近的 3 个候选（按编辑距离，标注「只是相似，不是命中」）。
- **截断必报数**：「共 N 个受影响模块，已返回 M 个（depth ≤ D），用 --limit 调大」。
- **环要明说**：BFS 撞到环时输出「检测到互相依赖：a ↔ b，该支已停止展开」。
- **context 的页面缺失**：输出「该模块还没有页面（跑 lore sync write 生成）」而不是空着。
- **不支持的旗标**：明确报用法错误，不静默忽略（t-30 评审第 5 条的同类问题）。

**影响文件**：

| 文件 | 改动 |
|---|---|
| `lib/map.js` | `MAP_VERSION` 2→3；`modules[].loc` 计算（读 source 行数）；缓存版本同步升级 |
| `lib/impact.js`（新） | `impactOf` / `contextOf` / `overviewOf`，纯函数零 IO |
| `lib/cli.js` | 三个动词 + USAGE |
| `.lore/map.json` | 重新生成（v3，含 loc） |
| `test/impact.test.js`（新） | 三函数用例（多跳、环、截断、缺页面） |
| `test/cli.test.js` | 三动词端到端用例 |
| `test/map.test.js` | loc 字段与版本升级用例 |
| `docs/…design.md` §6.1 | 交付后同步地图 schema 到 version 3（补 `loc` 字段说明），保持「单一真源」不分裂 |

**验收标准（对应账本 t-28）**：

1. 夹具仓 `impactOf(map, 'A')` 的 hits 含 **2 跳的 C**（证明多跳生效），并标注 hop=2。
2. `contextOf(map, 'lib/hook.js')` 返回层、上下游、`loc`、页面路径与存在性；**页面不存在时 `page.exists === false`** 且 CLI 输出明确提示。
3. `overviewOf` 的枢纽排序与 `map.edges` 的入边计数自洽；**模块级互相依赖**能被检出（夹具构造 A↔B）。
4. `--depth` / `--limit` / `--hubs` 生效；截断时输出总数与调大提示。
5. 环不会导致无限展开（夹具构造 3 个模块成环，调用在有限时间内返回）。
6. 真仓验证：`lore impact lib/atom.js --depth 2` 列出 `lib/journal.js`（1 跳）与 `lib/hook.js`（2 跳）；`lore overview` 的枢纽第一名应为 `lib/section.js`。
7. **全量回归**：`node --test` 除既存 2 条 doctor 自指金丝雀外全绿（本阶段改动 `lib/map.js`，依赖方多，必须跑全量）。

**不做**：正向依赖展开（t-30 已覆盖）、`docs/` ↔ 代码边（t-31）、跨仓、LLM 抽边。

**风险与对策**：

| 风险 | 对策 |
|---|---|
| 大仓 BFS 爆炸 | depth 默认 2、limit 默认 50、超限报数；visited 集合去重 |
| 环导致死循环 | visited + cycles 记录，撞环即停该支 |
| loc 让 map 变大 | 只存整数，实测本仓增量可忽略 |
| wiki 页面路径与 slug 规则漂移 | 复用 `lib/assemble.js` 的 `pageRelFor`（**已核实该导出存在**，被 coldreader/lint/sync 使用），不在 impact 里另写一套 |
### 7.3 首页 v2：五屏讲故事（2026-12-06 owner 拍板：业务图两块都要、AI 先写草稿）

**问题（owner 原话）**：「看不懂，上来说了有多少模块，有多少页面，什么什么的，就是没说这个项目是干嘛的，整体架构，业务图是什么，为什么这么设计、怎么达成的。」

**根因**：规格 §12 把首页定义成「地图册目录」（`map.json` + tour 渲染 + 统计数字打头），验收目标 §2.1-1 也只要求「说出由哪几块组成 / 怎么协作 / 从哪读起」——这是**代码导航**目标，不含**项目定位**。两者被混成一件事，于是首页只回答「代码分几块」。

**新信息架构（五屏，顺序即优先级）**：

| 屏 | 内容 | 来源 | 是否花 AI |
|---|---|---|---|
| 1 这是什么 | 一句话定位（≤60 字）+ 解决谁的什么痛点（≤120 字）+ 谁在用（≤3 类） | README + package.json + 决策标题作依据，AI 写 | 是（缓存） |
| 2 业务图 | 上半：**用户视角**流程（谁 → 什么场景 → 4–6 步 → 得到什么）；下半：**数据视角**流水线（提交 → 原子 → 地图 → AI 写四段 → 引擎拼页 → 浏览器） | AI 写步骤文案；程序画 | 是（缓存） |
| 3 整体架构 | 三层各干什么 + 每层关键模块（按扇入） + 为什么这么分层 | `map.json` 确定性 | 否 |
| 4 为什么这么设计 | 3–5 条关键决策：当初否了什么、为什么 | journal 决策原子（确定性挑选规则） | 否 |
| 5 怎么达成的 | 三步机制（扫描 / 画地图 / 讲人话）+ 现状统计数字（**挪到页面最后**） | `map.json` + 状态文件 | 否 |

**新的 AI 产出类型（`homeSegments`，与现有「AI 只写四段」同机制）**：

```jsonc
// HOME_SEGMENT_SCHEMA —— 与 §8.1 同格式的可执行 schema（单一真源，prompt 由它生成）
{
  "type": "object",
  "additionalProperties": false,
  "required": ["oneLiner", "painPoint", "users", "userFlow", "dataFlow"],
  "properties": {
    "oneLiner":  { "type": "string", "minLength": 8, "maxLength": 60 },
    "painPoint": { "type": "string", "minLength": 20, "maxLength": 120 },
    "users":     { "type": "array", "minItems": 2, "maxItems": 3,
                    "items": { "type": "string", "minLength": 4, "maxLength": 30 } },
    "userFlow":  { "$ref": "#/$defs/flow" },
    "dataFlow":  { "$ref": "#/$defs/flow" }
  },
  "$defs": {
    "flow": {
      "type": "array", "minItems": 4, "maxItems": 6,
      "items": {
        "type": "object", "additionalProperties": false,
        "required": ["title", "desc"],
        "properties": {
          "title": { "type": "string", "minLength": 2, "maxLength": 10 },
          "desc":  { "type": "string", "minLength": 6, "maxLength": 40 }
        }
      }
    }
  }
}
```

- mcode 走 `--output-schema`（临时文件）；dsh 文本兜底走同一份 schema 的 `validateSegments` 同口径校验——**两后端校验标准一致**，不因后端不同放宽。

- **依据输入（严格限定，不给全文源码）**：README 正文（复用 `lib/docs.js` 的 `readmeExtractor`，该抽取器此前注册但从未被调用）、`package.json` 的 description/version、`map.json` 的层名与模块数、最多 10 条决策标题（**规则**：取 `confirmed` 的 decision 原子，按 `ts` 降序去重标题后取前 10 条；这批标题同时构成缓存键里的「决策标题集合」，与屏 4 最终挑中的 3–5 条**不是同一集合**——前者是给 AI 的事实线索，后者是页面展示）。
- **硬约束（防编造）**：prompt 明确「只能依据给定材料；材料没说的不要编；不确定就写得更概括」。生成后跑确定性校验。

  > **2026-12-07 修正（实现后实测发现原算法对中文 100% 误杀）**：原稿把「CJK 连续串 ≥2 字」当词元，但中文没有空格——一整句会变成一个长为十几字的“词元”，永远不可能在语料里逐字出现。实测：一次正常中文输出被拒 **11 个片段**（`里的决策沉淀成随`、`跟踪的活文档`、`接手陌生模块时` …），等于**中文永远生成不出来**。以下为修正后的算法。

  1. **拉丁/代码词元（严格）**：≥3 字母的拉丁串、标识符、路径、版本号，统一小写后必须逐字出现在语料里——这是真正会编造的东西（假函数名、假文件名）。
  2. **中文（覆盖率，非逐字）**：把语料切成 **2–6 字的 n-gram 字典**（构建一次）；对输出中的每段中文做**贪心最长匹配**（6→2）；匹配不到的字符记为「未覆盖」；**未覆盖率 > 12%** 判失败（阈值可配，落在 `lib/homeseg.js` 常量）。
  3. **允许表**：虚词与常识词（的 / 和 / 可以 / 项目 / 代码 / 文档 …）命中即算覆盖；允许表同样适用于中文覆盖率计算，避免常用搭配误伤。
  4. **失败可读**：失败信息给出「未覆盖片段」最多 10 段，让人一眼判断是真编造还是语料缺信息。
  5. **单测必须覆盖真实中文**：用本次实测被拒的那段正常中文做夹具，断言**通过**；用含生造专名（如「量子加速器」）的中文断言**失败**；用生造拉丁标识符断言**失败**。
- **缓存与失效（2026-12-06 评审修正）**：落 `.lore/wiki/.home.json`（**进 git、可审**，shell 直接 fetch）；缓存 key = **实际消费输入**的哈希 = README 正文 hash + `description` + `version` + 层名集合 + 模块数 + 所选决策标题集合。**不含 `generated.sha`**——那个字段每次提交都变，会让缓存永久失效（评审 #1 红项）。材料全都没变则**零 AI 调用**；生成失败或校验不过 → 回退到**确定性版本**（逐屏内容见下）。

**第 3 屏的确定性规则（评审 #6 补齐）**：每层列 **扇入前 3** 的模块（不足 3 个则全列），并给出该层模块总数；层名与模块数直接取自 `map.json`，不做二次加工。

**第 4 屏的确定性挑选规则（不花 AI）**：

1. 只取 `kind: decision` 且 `confirmed` 的原子；
2. 必须同时有 `why` 与 `refs.anchors`（没有证据的不上首页）；
3. 打分公式（可断言）：`score = 近度分 + 2 × 否决词命中`；近度分 = `(1 - 该条在合格集内按 ts 降序的名次 / 合格总数)`；否决词命中 = 标题含「选 / 弃 / 改用 / 不采用 / 取代」之一记 1，否则 0；
4. 按 score 降序取前 3–5 条（第 5 条与第 4 条分数差 < 0.05 时才收第 5 条，避免凑数）；
5. **合格决策不足 3 条时**：有几条显示几条，并在该屏底部输出一行「合格决策只有 N 条（需要 why + 锚点）」，不编造、不留空；
6. 每条展示：标题（≤40 字）、为什么（≤80 字，取 `why` 首句）、锚点（`符号 @ 文件`）。

**壳的改动（`site/shell.mjs` + `site/index.html`）**：

- `renderHome` 改为五屏顺序，第一屏必须**首屏可见**（不滚动就能读到 oneLiner + painPoint）；
- 统计数字（页数 / 模块数 / 路线步数 / 术语数）**移到第五屏底部**，不再出现在顶部；
- 主题、三套强调色、搜索、侧栏、路线带**全部不动**；
- 第 2 屏的两块流程图用纯 CSS 横排步骤卡实现（不引第三方库），窄屏自动转竖排。
- **数据通道（评审 #5 补全）**：`.lore/wiki/.home.json` 由 `lore home` 物化三块——`segments`（屏 1/2 的 AI 段）、`selectedDecisions`（屏 4 挑中的决策：标题 / why 首句 / 锚点，**不新增 journal 端点**）、`writer`（署名）。屏 3/5 由 `map.json` 现算。shell 只 fetch `.home.json` + `map.json` + manifest 三份静态文件，**不新增 API 端点**。
- **头图去留（评审 #12）**：保留现有「代码 → 扫描 → 画地图 → 讲人话 → 分层 / 路线 / 术语表」发光路线图，但**压缩到首屏右侧 1/3 宽度**，左侧放定位与痛点；窄屏（<1120px）头图移到定位段下方。
- **溯源与越界闸（评审 #9）**：`.home.json` 记录 `writer`（backend/model/replaced，与页面四段同口径）；生成前后用 `write.js` 已有的 `snapshotRepo` 前后自动核对 `.lore` 之外指纹，变了则本次首页生成判失败（与页面越界闸同规则）。

**新鲜度、提示与刷新（owner 2026-12-06 定稿：恢复改造前的「提示 + 一键重写 + 自动档」三件套）**

分三层，**检测永远零 AI，生成才花钱**：

1. **检测（零 AI，每次都做）**：`sync finalize` / hook 里算一次当前材料哈希（README 正文 + description + version + 层名集合 + 模块数 + 所选决策标题集合），与 `.home.json` 里记的 `materialHash` 比对，不一致就把 `.home.json` 的 `stale` 置 `true`（并在 `staleReason` 里写变了哪几项，如 `readme` / `description` / `decisions`）。耗时毫秒级，hook 仍然是**永不调 AI**。
2. **提示 + 一键重写（人工路径）**：`.home.json` 的 `stale: true` 时，首页顶部出现横幅「**首页介绍已过期**（README 或项目描述变了）」+ 一个「**现在刷新**」按钮。按钮调 `POST /api/home/refresh`：服务端串行执行一次 `lore home`（同一时间只允许一个，返回 `{ started, jobId }` 或 `{ busy }`），完成后页面自动重载。本节新增的接口只有这一个（§7.4 另有一个**只读**的 `GET /api/failures`，供页面显示失败读数）；它只做本地生成、不接受参数、不能指定任意命令。
3. **自动档（可选，用户开启「自动同步」后生效）**：`tickAuto` 的下一轮把「`stale: true` 的首页」纳入既有自动轮（与页面重写同一轮、同一冷却窗口、同一成本账）；关闭自动档时一切照旧（只在提示横幅里等人工点）。

**入口与语义（与上一版一致，仅措辞收口）**：

- `lore home`：直接生成（手动 / 上面那个按钮 / 自动档都走它）；`sync finalize --with-ai` 是同一语义的另一条人工入口。
- `sync finalize` 默认 `--no-ai`：只做确定性渲染 + **新鲜度检测**（不生成）。
- **post-commit hook 跑的 `sync refresh` 强制 `--no-ai`**：只检测、不生成 —— 与规格 §8.5「提交后永不跑 AI」一致；自动档是**用户显式开启**的独立机制，不属于 hook。
- `--no-ai` 精确语义（评审 #13）：跳过生成、沿用已有 `.home.json`（没有则用确定性回退版本），不报错、不写半截文件；**检测照做**。

**为什么这么定（owner 原话）**：「这个不就是之前我们本次修改之前那版嘛，提交后页面会提示需要更新/重写，然后有自动档可以自动重写。」——改造前正是这套，本次不该丢；补回来的同时保持 hook 零 AI 的硬约束。

**确定性回退（逐屏，评审 #8）**——生成失败 / 校验不过时页面显示什么，逐屏可断言：

> **2026-12-07 按实现收口**（评审 #8 指出文档与代码说法不一）：回退不是空洞占位，而是**通用但不编造**的固定文案——下面以实现为准。

| 屏 | 回退内容（现行实现） |
|---|---|
| 1 | 一句话定位：`package.json` 的 `description`；若 description 是纯 ASCII 或缺失，改用「本仓库的活文档」（**不得出现被截断的英文半句**）。痛点段用通用文案并标注「（AI 段未生成，运行 `lore home` 生成）」；使用者给**两类通用身份**：维护这个仓库的开发者 / 读代码建框架的 agent |
| 2 | 上半「用户视角」给**固定 4 步**（打开首页 → 读前 3 步 → 点模块 → 查决策）；下半「数据视角」给**固定 6 步**（提交 → 原子 → 地图 → AI 写四段 → 引擎拼页 → 浏览器）；两块都标注「（AI 段未生成）」 |
| 3 | 不变（本来就是确定性） |
| 4 | 不变（本来就是确定性；合格决策不足 3 条时按实际显示并注明） |
| 5 | 不变（本来就是确定性；统计数字在末尾） |

**影响文件**：

| 文件 | 改动 |
|---|---|
| `lib/home.js` | 首页渲染模型改为五屏（`buildHomeModel` 扩展，新增 intro/flow/decisions 组） |
| `lib/homeseg.js`（新） | `homeSegments` 的 schema、prompt 构造、生成、缓存、防编造校验、确定性回退 |
| `lib/sync.js` | finalize 接线（含 `--no-ai`）与缓存失效判断 |
| `lib/cli.js` | 新增 `home` 动词（进 USAGE） |
| `site/shell.mjs` / `site/index.html` | 五屏布局 + 两块流程图 + 统计挪底部 + **过期横幅与「现在刷新」按钮** |
| `server.js` | 新增 `POST /api/home/refresh`（串行、无参数、只跑本地 `lore home`，返回 started/busy） |
| `lib/runner.js` | 自动档把 `stale` 首页纳入同一轮（同冷却、同成本账） |
| `test/server.test.js` | 新端点用例（正常 / 忙碌时 busy / 非 POST 拒绝） |
| `test/home.test.js`（**修改**，P1 已存在）/ `test/shell.test.js` | 五屏模型、防编造校验、缓存命中零调用、布局含两块流程 |

**验收标准**：

1. 首屏（不滚动）能读到：一句话定位 + 痛点 + **至少 2 类使用者**（AI 段生成时）；回退版本允许只有 1 类使用者，但必须显式标注「使用者待生成」。且**首屏不出现**「N 个模块 / N 页」这类统计。
2. 第二屏同时有**用户视角**与**数据视角**两块流程，各 4–6 步，步骤有先后且用词人话。
3. 第三屏给出三层名称、各层模块数与每层关键模块（与 `map.json` 自洽）。
4. 第四屏显示 **≤5 条**决策（目标 3–5 条），每条含「为什么」与 `符号 @ 文件` 锚点；**合格决策不足 3 条时按实际条数显示并输出「合格决策只有 N 条」**，不编造、不留空。
5. 统计数字仍存在，但位置在页面末尾。
6. **冷读者只读首页**能说出「这个项目是干嘛的」+「我该从哪开始读」——当前冷读者只能说出「45 个模块、三层」，本项不达标即视为失败。
7. 缓存命中时二次渲染**零 AI 调用**（成本账本字节不变）；生成失败时页面回退到确定性版本且不空白。
8. 全量 `node --test` 除既存 2 条 doctor 自指金丝雀外全绿。
9. `lore home` 动词可用：生成后 `.lore/wiki/.home.json` 存在，且含 `HOME_SEGMENT_SCHEMA` 的**五个必需字段**（oneLiner / painPoint / users / userFlow / dataFlow）+ `writer` + `selectedDecisions`；`HOME.md` 同步更新。
10. `--no-ai` 语义明确：**跳过 AI、沿用已有 `.home.json`**（没有则用确定性回退版本），不报错、不写半截文件。
11. 校验不过 → 回退路径可测：注入一段含生造专有名词的输出，断言整体判失败且页面显示确定性回退版本（不空白、不留旧数据）。
12. **过期检测零 AI**：改一次 README 后跑 `sync finalize`（无 `--with-ai`），断言 `.home.json` 的 `stale=true` 且 `staleReason` 含 `readme`，且**成本账本字节不变**（零调用）。
13. **提示与一键重写**：`stale=true` 时首页显示横幅与「现在刷新」按钮；点击后 `POST /api/home/refresh` 返回 `started`，生成完成后 `stale` 变 `false`、横幅消失；并发点击第二个返回 `busy` 而不是起两个进程。
14. **自动档衔接**：开启自动同步且首页 `stale=true` 时，下一轮 `tickAuto` 会触发一次首页生成（计入同一成本账）；关闭自动档时不触发（只有横幅）。

**风险与对策**：

| 风险 | 对策 |
|---|---|
| AI 编造项目定位 | 输入限定 README/package.json/决策标题；输出后做「专名必须出现在材料里」的确定性校验；不过则回退确定性版本 |
| 页面变长导致首屏仍看不到重点 | 第一屏只放定位与痛点；统计、路线、地图全部后移；首屏高度实测 ≤ 视口高度 |
| 生成耗时拖慢 finalize | 缓存命中零调用；未命中才调一次（~20s），且 `--no-ai` 可跳过 |

### 7.4 失败处理：按根因分三档（2026-12-06 owner 拍板：一起补 + 分类）

**为什么要分类（owner 追问「为什么会有必定失败的任务」）**：「必定失败」不是假想——它来自**前提不成立，而重试不改变前提**。已核实的四类真实来源：

| 来源 | 代码/事实依据 | 为什么重试没用 |
|---|---|---|
| 后端整链不可用 | `lib/backend.js:66` `classify()` 区分「不可用」与「偶发」，但整链不可用时每次都判不可用 | 配置错/CLI 没装，重试一万次也一样 |
| 超时 | per-page timeout 1200s；踩坑记录：`autoload` 实测需 625s，卡在旧 600s 外侧连续两轮被砍 | 同一页同一材料，耗时不会自己变短 |
| 确定性质量门 | `lib/runner.js:60-69` 四个 reason：`empty` / `frontmatter missing` / `journal token destroyed` / `truncated (<1/3)` | 同一 prompt 反复跑，往往同样违规（尤其截断与哨兵破坏跟长度相关） |
| 材料缺信息 | 首页防编造校验要求「材料里没有的不许写」 | README 没写「给谁用」时，模型只能失败——这是**输入与约束打架** |
| （可自愈类）术语缺失 | 术语闸要求页面用词都在术语表 | 但补一条候选就能过——**这类该自愈，不该退避** |

**历史 bug 的现状**：早期失败项留在队列 → ticker 每轮重跑失败页（实测 **5 分钟 3 轮**）。已由「轮间冷却（用上一轮**结束**时间算）+ 静默期」压到每 10 分钟一轮；但代码里**没有「这项失败过几次」的记账**，注定失败的项仍会每 10 分钟烧一次。

**设计：三档分类（`lib/failures.js`，纯函数 + 一个状态文件）**

```jsonc
// .lore/.state/failures.json
{
  "page:lib/atom.js:<sourcesHash>": { "tier": "structural", "failures": 1, "reasonKind": "timeout",
                        "lastReason": "mcode timeout after 1200s", "automatic": false,
                        "advice": "该页材料过大：把 timeout 提到 2400s，或把模块拆成两页" },
  "page:lib/write.js": { "class": "transient", "attempts": 2, "nextEligibleAt": "2026-12-07T...", "automatic": true },
  "home:<materialHash>": { "class": "self-healing", "attempts": 1, "note": "缺术语 TTL，已补候选并重试" }
}
```

**分类判据（确定性，不靠模型）**

| 档 | 判据 | 处理 |
|---|---|---|
| **structural（结构性）** | `lastReasonKind` ∈ {`timeout`, `journal token destroyed`, `truncated`, `frontmatter missing`, `backend unavailable`, `schema invalid`, `anti-fabrication`} | **第一次即 `automatic:false`**，不重试；写入 `advice`（见下表）；页面「需要人工处理」明示 |
| **transient（偶发）** | 其余失败（非零退出但 classify 非不可用、首次空输出、单次网络错误） | 退避：第 1 次 `+1h`、第 2 次 `+6h`、第 3 次起 `automatic:false` |
| **self-healing（可自愈）** | 术语闸命中「术语表里没有的词」 | 自动把该词加入 glossary 候选（既有机制），**同一轮内自动重跑 1 次**；仍失败 → 升级为 structural |

**处置建议映射（`advice` 文案，确定性生成）**

| reasonKind | advice |
|---|---|
| `timeout` | 该页材料过大：把 timeout 提到 2× 实测，或把模块拆成两页 |
| `journal token destroyed` / `truncated` | 该页疑似超长或写手截断：减少 07 节材料，或换更强的写手 |
| `frontmatter missing` | 写手输出不合契约：切到另一个写手，或降思考强度重试一次 |
| `backend unavailable` | 后端不可用：去设置页检查写手命令，或切换后端 |
| `schema invalid` | 输出不合 schema：看「失败详情」里的字段路径，可能是提示与 schema 漂移 |
| `anti-fabrication` | 材料里缺少该段所需信息：补 README / 项目描述，或改写你的定位文案 |

**通用规则**

1. **key（2026-12-07 收口，消解规则 1 与验收 5 的原矛盾）**：页面 = `page:<moduleId>:<该模块 sources 内容哈希>`；首页 = `home:<materialHash>`。
   - 理由：**源码变了就是前提变了**（用户可能按 advice 把大模块拆小、把超时页重写），旧 `automatic:false` 不该继续拦新前提；反过来，源码没变就一直是同一个失败对象，不该自动重试。
   - 旧稿规则 1 曾写「页面 = `page:<moduleId>`」（稳定 key），与验收 5「源码变化即换 key」冲突——以本条为准，验收 5 保持不变。
2. **单轮一次**：一轮里同一项最多 1 次（self-healing 的自愈重试是同一轮内唯一例外，且只允许 1 次）。
3. **成功即清零**：任何一次成功立刻删除该 key。
4. **人工优先**：页面/首页的「重试」按钮无视 `nextEligibleAt` 与 `automatic:false`，立即放行一次；失败继续按当前档累计。
5. **不许静默**：`automatic:false` 的项必须出现在页面顶部「需要人工处理」，写明**已失败 N 次 · 档位 · 原因 · 建议做法**；`.lore/.state/failures.json` 进 git 可审。
6. **预算闸优先**：既有预算上限不动，分类判定在预算闸之后（先看钱，再看该不该试）。

**影响文件**

| 文件 | 改动 |
|---|---|
| `lib/failures.js`（新） | `classifyFailure(reasonKind)` / `shouldAttempt(record, now)` / `recordFailure(store, key, reasonKind, now)` / `clearOnSuccess(store, key)` + 状态读写（临时文件 + rename） |
| `lib/backend.js` | `classify()` 的 `reasonKind` 对外可见（现在只用于切后端），供 `failures.js` 判定档位 |
| `lib/runner.js` | 每轮过滤 `automatic:false` 与 `now < nextEligibleAt`；每项成功/失败写记账；self-healing 触发一次自愈重跑 |
| `lib/glossary.js` | 暴露「把某个词加入候选」的入口供自愈使用（已有候选机制，只补一个函数） |
| `lib/sync.js` | 页面写成、首页生成通过时清对应 key |
| `site/shell.mjs` | 顶部「需要人工处理」（次数 / 档位 / 原因 / 建议）+ 重试按钮 |
| `server.js` | `GET /api/failures`（只读，供壳显示） |
| `test/failures.test.js`（新）/ `test/runner.test.js` | 三档判据、退避表、自愈、成功清零、人工放行、换 key 归零 |

**验收标准**

1. **结构性**：注入 `timeout` 失败 → **只调用 1 次**即 `automatic=false`，`advice` 非空，页面「需要人工处理」可见。
2. **偶发**：注入非结构性非零退出 → 尝试 3 次后停，间隔依次 1 小时 / 6 小时；推进 24 小时后再无调用（成本账本字节不变）。
3. **自愈**：注入「页面用了术语表外的词」→ 断言自动补候选并重跑成功，总调用 2 次、记录被清除；若重跑仍失败，档位升级为 structural。
4. **成功清零**：任一档成功后 key 记录被删除，再次失败从第 1 次计数。
5. **换 key 归零**：材料指纹变化（首页）或源文件变化（页面）→ 新 key 从 0 开始，旧 `automatic:false` 不影响。
6. **人工优先**：`automatic:false` 的项点「重试」立即放行一次，失败后计数不归零。
7. 全量 `node --test` 除既存 2 条 doctor 自指金丝雀外全绿。

**风险与对策**

| 风险 | 对策 |
|---|---|
| 分类把「其实是偶发」误判成结构性、永久停掉 | 结构性判据是**白名单且理由明确**；只要一次成功就清零；人工重试随时可放行；`advice` 直接告诉人怎么改前提 |
| 自愈补候选把术语表撑大 | 候选进 `.lore/glossary.json` 的 `candidates` 区（既有机制），需人确认才升为正式词条；自愈只用它过关一次 |
| 状态文件并发写坏 | 单写入口（runner 串行）+ 临时文件 rename；读坏按空处理并记一条 warn |


### 7.5 首页 v2 代码评审余项（2026-12-07，均非阻断）

第三轮代码评审 `VERDICT: PASS`。下列余项**均非阻断**，登记为后续增强（**A–V 二十二条**，逐行以表内状态列为准，✅ 为已完成；最后更新 2026-12-11）：

| # | 项 | 现状 | 为什么现在不做 |
|---|---|---|---|
| A | `HOME.md` 第五屏「页面」数按模块数兜底（`lib/home.js:287`） | 壳端按 manifest 真实页数，两边只在「页数 == 模块数」时一致；wiki 一页没写时 markdown 会虚高 | 需先定语义（「页面」= 实际 md 文件数，还是「模块（含待写页）」），改完要同步 `test/home.test.js` 既有断言；不影响用户主看的壳 |
| B | 一轮 auto 里 `planSync` 算两遍（`lib/runner.js:221` + `lib/sync.js:395`） | 每遍都跑 `gitCurrentSha` + 逐页 `countSince`，热路径开销翻倍；两快照间的极窄窗口可能口径不一 | 需给 `writeSync` 加可选 `plan` 入参或把过滤下沉，属接口改动；当前无实测性能问题 |
| C | `lore tests` 在旧地图上正文行与 notes 各提示一次（冗余，不矛盾） | 只在旧地图状态出现 | 纯文案打磨，信息一致，不影响判断；已登记待清 |
| D | `lore context --json` 不含「相关测试」计数（人读路径才有） | 机器消费方需另调 `lore tests --json` | 计划 §7.2 钉死的 context JSON 形状本就不含 tests，属按设计交付；若要加只读 counts 字段，需一次小的形状评审 |
| E | `extractSpawnPaths` 对所有源文件执行，只有测试文件的 `spawns` 被消费 | 非测试文件多一遍扫描 | 本仓量级可忽略（毫秒级）；等有性能实测再优化 |
| F | `lib/docmap.js` 每篇按 (module, symbol) 排序取前 20 条：若模块 A 挤掉模块 B 的唯一一条，查 B 时该文档整体消失（截断数只留在 `truncated` 字段） | 极限情形；截断本身就是上限策略 | 已登记；如要更诚实，可在 `docsOf` 对 `truncated>0` 的文档补一句「该篇另有 N 条被上限丢弃，可能涉及本模块」 |
| G | `lore docs` 的「命中 N 个符号」是 (文档 × 符号) 出现次数，不是去重后的符号种数 | 同一符号出现在两篇会显示 2 | 语义选择；若要改成去重计数，需同步 `test/docmap.test.js` 断言与 `--json` 形状 |
| M ✅（台账 **t-39**，已完成；与 J 合并）| `lore_page` 的 hint 一律用 `HINT.manifest`：degradation 可能来自 `loadManifestView`（页面索引）或 `readStateAfterFullRead`（读态读写失败），提示会指去「重建页面索引」 | 与 J 同类、同文件 | 已登记；修法同 J——按来源选 hint（读态失败给独立文案或不带 hint） |
| N ✅（台账 **t-41**，已完成）| `lib/migrate.js` 的 `appendMigration` 直接 `writeFileSync`，非原子；崩在写一半会让 `migrations.json` 读坏（多数资产另有存在性检测兜底） | 影响有限 | 已登记；改 tmp+rename |
| P ✅（台账 **t-43**，已完成）| `lore_page` 页面**不可读**分支（EISDIR/EACCES）仍丢掉已收集的 manifest 降级行；`pages:[{id}]` 缺 `path` 时被报成「页面不可读（EISDIR）」而非「索引条目缺 path」 | 与 K 同类残留；归因误导 | 已登记；两件一起改（不可读分支走同一助手 + 条目级校验补 `path`），K 代码评审 #1/#4 |
| S ✅（台账 **t-46**，已完成）| `lore_map` 的未知模块分支直接 `throw`，把 `takeMap` 刚收集的降级行吞掉（数据源已降级时用户只看到一行 `unknown module`）；`pageItems` 在轴缺 `id` 时生成 `page:undefined/<id>` 键 | P 同类残留（模块侧）+ 键回退 | 已登记；降级存在时走降级返回、只在数据源完好时 throw；轴键用 `AXIS_NO_ID` 回退；双故障用例同步改子串断言 |
| Q ✅（台账 **t-44**，已完成）| `lore_ask` 先 `hits.slice(0, 8)` 再进预算闸：命中 >8 且文本 <6,000 时第 9 条起**静默丢弃**，既不进 `truncated` 也无 `total`，与工具描述承诺矛盾 | 可观测性缺口 | 已登记；保留真实总命中数并在 `truncated` 报 dropped/total，K 代码评审 #2 |
| R ✅（台账 **t-45**，已完成）| `lore_glossary` 的条目级过滤是静默的（坏词条直接 `.filter` 掉，无降级行），与 manifest 侧口径不一致 | 坏数据显示为「变少」而非「坏了」 | 已登记；照 manifest 模式补一条降级行 + dropped 计数，K 代码评审 #3 |
| O ✅（台账 **t-42**，已完成）| `site/shell.mjs` 的 `NUMERIC_FM` 把 `stale` 当数字解析（`stale: true` → `Number('true')` = 0）；当前无人消费，属埋雷 | 潜伏 | 已登记；从 `NUMERIC_FM` 移除或按布尔单独解析 |
| J ✅（台账 **t-39**，已完成；与 M 合并）| `lib/mcp.js` 的 `hintForSources` 按「degradation 非空」选整源文案：字段级/条目级降级也会说「数据源不可用、修坏掉的 JSON」，与事实不符 | 文案粒度问题 | **已完成 2026-12-11**（提交 `eba3a8f` + `b658cca`）：降级带 `level`（source/field），hint 按来源×粒度拼接（新增 `HINT_FIELD.*` / `HINT.readstate`），旧整源文案逐字不变；窄测试 67/67 |
| K ✅（台账 **t-37**，已完成）| `lore_page` 的页面文件缺失分支绕过 `withDegradation`，把已收集的 manifest 降级行丢掉 | 少见的双故障叠加 | **已完成 2026-12-09**（提交 `b988814`）：抽 `pageUnavailable` 助手，两处 return 共用；双故障时 `notice` 与 `degradation` 同留，单故障不多出空字段。同类残留（`EISDIR` 分支 + manifest 缺 path 校验）已登记 **t-43** |
| L ✅（台账 **t-40**，已完成）| `truncateBlock` 的 `droppedChars` 在代码围栏回退时被高估（2026-12-11 补充：`capPageContent` 汇总时把截断标记文本也算进「保留长度」，方向相反、同属报数偏差；两条一起按「实际保留正文长度」统一计）（`src.length - keep`，但 `safeSlice` 可能回退切点） | 只是报数偏差 | 已登记；按实际保留长度算（终审 #5） |
| T ✅（台账 **t-48**，已完成）| `lib/manifest.js` 与 `site/shell.mjs` 两套 `parseFrontmatter` 对「带引号的值」处理不同（前者原样保留、后者剥引号），壳侧还不 `trim` | 当前 assembler 不带引号，暂无用户可见差异；手写带引号页面就会分叉 | **已完成 2026-12-11**（提交 `4a138bd` + `fb2ae39`）：两侧统一「trim → 剥首尾各一个引号」，数值分支都改 `isFinite`（`1e999` 两侧都是 0）；窄测试 114/114 |
| U ✅（台账 **t-49**，已完成）| `site/shell.mjs` 的 home 统计项按数组下标取数（`stats[i].value`），调整顺序会让术语表链接静默显示错数字且无测试可发现 | 隐式契约 | **已完成 2026-12-11**（提交 `08b4750` + `abc7f0f`）：新增 `statByLabel`，链接按 label 取数；补渲染层绑定断言（打乱顺序数字不变） |
| V ✅（台账 **t-50**，已完成）| `lib/remind.js` 对非法 `limit` 静默回落，与 `impact.intOption`「非法即报错」口径相反 | 同仓参数纪律不一致 | **已完成 2026-12-11**（提交 `08b4750` + `abc7f0f`）：非法 limit 抛错、缺省走默认；复用 `impact.intOption` 消掉双份校验 |
| I ✅（台账 **t-38**，已完成）| `lib/remind.js` 每次整档读最多调 `closureOf` 6 次（2 方向 × depth 1..3），每次重建整张 adjacency | 大仓（数千模块）读一页 = 6 遍全图 BFS | **已完成 2026-12-11**（提交 `4a138bd`）：`impact.js` 导出 `reachHops` + 邻接按 map 记忆化（WeakMap），remind 由 6 遍全图 BFS 降到 2 次、邻接只建 1 次（实测 `bfsBuildCount()===1`）；remind 既有用例一行未改仍绿 |
| H ✅ | 地图读取与降级规则在 `lib/mcp.js` 与 `lib/loregraph.js` **各有一份实现**（`takeMap` / `readJsonSource` / 降级文案） | t-29 交付评审时由实现方提出；口径一致但**两处维护** | **已完成 2026-12-09**（提交 `ec88e37` + `f91ce33`）：抽出 `lib/mapload.js` 成唯一实现，mcp/loregraph 均 import；顺带修掉 MCP 侧条目级校验缺失（`modules:[null]` 由抛错改降级）。见 §7.12 |

本轮已修：🟡 顶栏「地图」tab 的 `#home-map` 锚点不存在（点击退化成回顶部）+ 🔵 同步胶囊映射在 `site/index.html` 与 `site/shell.mjs` 各写一份。


### 7.6 t-33 测试↔代码边设计（2026-12-07 owner 确认：静态精确 + 子进程标启发式）

**目标**：改一段代码前，知道**哪些测试会挂**。账本 t-33 的验收原文：「`lib/hook.js` 的 context 带 `test/hook.test.js`；间接依赖的测试标注为间接，不冒充直接测试」。

**现状事实（2026-12-07 实测）**：

- 测试文件**不在代码地图里**：`.lore/config.yml` 的 `code_roots: [lib, server.js]`，地图 45 个模块中 `test/` 前缀为 0；
- 51 个测试文件，其中 **47 个直接 `import` `../lib/*`**，**31 个还会起子进程**跑 `lib/cli.js` / `lib/sync.js` 等入口。

**三个档（同一测试只出现在最高那一档）**：

| 档 | 判据 | 精度 |
|---|---|---|
| **直接** | 测试文件的静态 import 直接指向该模块（`from '../lib/x.js'` / `require('../lib/x.js')`） | 精确 |
| **间接** | 测试 import 了模块 M，而 **M 沿 downstream 依赖到该模块**（即该模块是 M 的依赖；等价说法：M ∈ 目标的 upstream 闭包） | 精确（基于地图的边） |
| **启发式** | 测试起子进程跑入口 E，且该模块在 E 的依赖闭包内 | **可能相关**，必须显式标注，不得暗示确定性 |

**数据模型（地图升 v4）**：

```jsonc
"tests": [
  { "id": "test/hook.test.js",
    "imports": ["lib/hook.js"],
    "spawns":  ["lib/cli.js"] }
]
```

- **文件发现规则**：首版**硬编码** `test/**/*.test.js`（本仓当前扁平 `test/*.test.js` 也在内）；不做 config 键，避免半实现的配置面；将来若需可配置再加 `map.tests` 并在影响文件表补 `lib/config.js` 与 `.lore/config.yml`。
- `imports`：把每个 import 的 `specifier` 相对**测试文件所在目录**解析成绝对路径，再映射到 `code_roots` 内的模块 id（因此 `test/sub/x.test.js` 的 `../../lib/a.js` 也能正确归位）；解析不到 code_roots 内的（测试间互引、第三方包）一律不记。
- `spawns`：只在 `spawn` / `spawnSync` / `execSync` / `exec` / `execFile` / `execFileSync` 的**参数字面量**里提取 `lib/<path>.js` 形态的路径；注释与普通字符串不算。已知边界：① `RegExp.prototype.exec` 形态与 ② 反斜杠转义路径，**均已按代码评审 #4a/#4b 修复**（`isRegexExecCall` / `spawnPathFromLiteral`）；③ 仍登记不修——除法形态 `a /b.exec('lib/x.js')` 会被误判为正则 exec 而漏报（落在「宁可漏、不误判」的容差内，见代码评审二轮 #4）。
- `MAP_VERSION` 3→4、`CACHE_VERSION` 同步升级；缺 `tests` 的旧缓存按 miss 重算（与 v3 加 `loc` 同法）。

**查询模型（`lib/testmap.js`，纯函数、零 IO）**：

```js
testsOf(map, moduleId, { indirectDepth = 3 })
// -> { direct: [...], indirect: [...], heuristic: [...],
//      counts: { direct, indirect, heuristic }, notes: [] }
```

- 直接：`tests[].imports` 含 `moduleId`；
- 间接：对每个测试已 import 的模块 M，若 **`moduleId` 在 M 的 downstream 闭包内**（即 M 依赖目标模块；等价：**M 在 `moduleId` 的 upstream 闭包内**，从目标出发复用 `impact` 的反向 BFS，深度 ≤ `indirectDepth`）→ 间接；已被直接判定的测试不再重复；
  - **方向口径钉死**（规格 §6.1）：`upstream(x)` = 谁依赖 x（入边）；`downstream(x)` = x 依赖谁（出边）。本节一律按此，不许按口语读。
- 启发式：`tests[].spawns` 的入口 E 的**下游**闭包含 `moduleId`（**含 E 自身**：`moduleId === E` 时同样计入）→ 启发式；已被前两档判定的不重复；
- **`notes` 记录口径**（例：`启发式：test/cli.test.js 起子进程跑 lib/cli.js，不保证实际触达`），供输出层如实呈现。

**CLI**：

```bash
lore tests <module> [--json]      # 三档分组：直接 / 间接 / 启发式；每组报数量，超 20 条截断并提示 --json
lore context <module>             # 新增一行「相关测试」：直接列 ≤3 个名字（按测试文件名稳定升序）+ 「另有 N 个间接、M 个启发式（lore tests 查看）」
```

- 模块不存在：沿用现有「没有这个模块」+ 最多 3 个「只是相似，不是命中」候选；
- 一条都没有：输出「没找到相关测试（静态 import 与子进程入口都没命中）」，**不编造**；
- `--json` 形状稳定：`{ module, direct, indirect, heuristic, counts, notes }`。

**影响文件**：

| 文件 | 改动 |
|---|---|
| `lib/map.js` | `MAP_VERSION` 3→4；新增 `tests` 抽取（imports 静态解析 + spawns 参数字面量提取）；缓存版本升级 |
| `lib/testmap.js`（新） | `testsOf` 纯函数（三档判定 + notes）；复用 impact 的反向 BFS |
| `lib/impact.js` | 新增并导出 `closureOf(map, moduleId, { direction: 'upstream' \| 'downstream', depth })`（纯函数，返回模块 id 数组）；`impactOf` / `testmap` 共用这一份，不写第二份 BFS |
| `lib/cli.js` | 新动词 `tests`（进 USAGE）；`context` 增加「相关测试」行 |
| `.lore/map.json` | 重新生成（v4，含 tests） |
| `test/testmap.test.js`（新）/ `test/map.test.js` / `test/cli.test.js` | 三档判据、优先级去重、真仓验收、JSON 形状 |
| `docs/…design.md` §6.1 | 交付后同步地图 schema 到 v4（补 `tests` 说明），保持单一真源 |

**验收标准**：

1. 夹具仓：`test/a.test.js` import `lib/a.js`；`lib/b.js` 依赖 `lib/a.js`；`test/b.test.js` 只 import `lib/b.js`；`test/c.test.js` 只 spawn `lib/cli.js`（cli 链路含 a）。断言 `testsOf('lib/a.js')` → 直接含 `test/a.test.js`、间接含 `test/b.test.js`、启发式含 `test/c.test.js`。
2. **真仓（账本口径）**：`lore tests lib/hook.js` 的直接档含 `test/hook.test.js`；`lore context lib/hook.js` 的「相关测试」行带出 `test/hook.test.js` 且标「直接」。
2b. **启发式档由夹具验证（不用真仓充当验收）**：夹具里 `test/c.test.js` 只字面量 spawn `lib/cli.js`、且不 import 任何 lib 模块；断言它在「某个位于 cli 下游的模块」的启发式档命中、且不出现于直接/间接档。
2c. **真仓只验诚实性，不验非空**：真仓的启发式档**允许为空**（本仓实测：字面量 spawn 的测试多已直接 import 同一入口，其余路径是 `path.join` 动态拼接）。因此只断言两件事：① `notes` 固定带「动态拼接的路径（`path.join` / 模板字符串）不计入启发式」；② 启发式档为空时输出**明说**「本仓暂无字面量入口的子进程测试命中」，不许沉默。
3. **不冒充**：仅间接的测试出现在间接档；启发式档的每条都带「可能相关」标注；同一测试不跨档重复。
4. **不编造**：无任何关联时输出「没找到相关测试」，不列相似名字充当测试。
5. 截断报数：某档 > 20 条时输出「共 N 条，已列 20 条，用 --json 取全量」。
6. 地图升 v4 后，缺 `tests` 的旧缓存按 miss 重算、不冒充空数组。
7. 全量 `node --test` 除既存 2 条 doctor 自指金丝雀外全绿。

**风险与对策**：

| 风险 | 对策 |
|---|---|
| 子进程解析误判（字符串/注释里的 `lib/x.js`） | 只在 spawn 系列调用的参数字面量里提取；结果**一律标启发式**，不参与「直接」判定 |
| 子进程**漏报**（`path.join(...)`、模板字符串拼出的路径） | 这是有意取舍：宁可漏、不可误。验收 2c 要求 `notes` 明示该局限 |
| 真仓**启发式档为空**（本仓即如此） | 不许用真仓「必须非空」当验收（会把实现方逼去放宽抽取口径或违反去重规则）；启发式逻辑由夹具 2b 验证，真仓只验「为空时明说」（2c） |
| 间接档噪音（枢纽模块几乎全仓测试都间接覆盖） | `indirectDepth` 默认 3 且输出报数量；超过 20 条只列代表 + 提示 `--json` |
| 地图变大 | 51 个测试文件 × 少量边，实测增量可忽略；仍只存 id 数组 |
| 测试文件改名/新增后边过期 | `tests` 抽取与地图同一次扫描，`lore map` 即刷新；缓存版本升级保证旧缓存不冒充 |
### 7.7 t-31 文档↔代码边设计（2026-12-07 owner 确认：只扫 docs/、模块+真符号才成边）

> **已交付（2026-12-08）**：提交 `4097e46`；地图 v5 / 70 篇成边 / 293 条符号边；代码评审 PASS（2🟡 + 2🔵，🟡 已在本轮补齐文档、🔵 登记 §7.5）。
> **真仓基准（验收 4 的首轮实跑）**：`lore context lib/hook.js` 的相关文档共 **7 篇**——`docs/superpowers/plans/2026-06-03-lore-theme.md`、`…/2026-06-08-lore-low-friction-sync.md`、`…/2026-06-09-lore-sync-console.md`、`…/2026-06-10-lore-auto-rewrite.md`、`docs/superpowers/specs/2026-06-03-lore-theme-design.md`、`…/2026-06-08-lore-low-friction-sync-design.md`、`…/2026-06-10-lore-auto-rewrite-design.md`；命中符号为 `captureHead` 与 `maybeRefresh`。

**目标**：`lore context <模块>` 能带出「真正讨论过这段代码的文档」；泛词与顺手一提不产生边。账本 t-31 验收原文：「文档点名 `lib/x.js` 与真符号时 context 能带出该文档；泛词（v2/docs/open）不产生边；同一文档抽取只有一处实现」。

**现状事实（2026-12-07 实测）**：

- `docs/` 下 **91 个 .md**，其中 **87 个**正文出现 `lib/xxx.js` 形态路径；根级另有 README / CHANGELOG / AGENTS / CLAUDE 四篇（本轮**不扫**，owner 口径：只扫 `docs/`）；
- `lib/docs.js` **已有** docs 轴（`docsExtractor` / `buildDocsAxis` 等，有 20+ 条单测），但**生产链路未接线**——t-31 复用这套抽取器，不写第二个扫描器（对应验收「同一文档抽取只有一处实现」）。

**数据模型（地图升 v5）**：

```jsonc
"docs": [
  { "id": "docs/superpowers/specs/2026-12-04-lore-wiki-redesign-design.md",
    "title": "lore wiki 重设计",
    "modules": ["lib/hook.js", "lib/journal.js"],
    "symbols": [ { "module": "lib/hook.js", "symbol": "captureHead" } ],
    "truncated": 0 }   // 被丢弃的超出 20 条的符号边数（>0 时 CLI 如实报数）
]
```

- `docs[]` 只收**至少一个真符号命中**的文档；只有模块提及而没有符号的文档**不进**（owner 口径）。
- `modules` = **该文档有真实符号命中的模块**（注意到但与符号无关的模块提及**不入库**，避免“顺手一提成边”）；去重、按 id 排序，稳定。
- `symbols` = 命中的 `{module, symbol}` 对；**每篇最多 20 条**，超出部分丢弃并在 `notes` 报数（不静默截断）。
- `MAP_VERSION` 4→5、`CACHE_VERSION` 同步升级；缺 `docs` 的旧缓存按 miss 重算（与 v3 加 `loc` / v4 加 `tests` 同法）。

**抽取规则（确定性，零 AI）**：

1. **复用抽取器**：文档发现与正文读取一律走 `lib/docs.js` 的 `docsExtractor`（glob `docs/**/*.md`），不另写文件遍历——这是「同一文档抽取只有一处实现」的落点。
2. **模块识别**：正文里匹配**任意仓库相对 js 路径词元**（如 `lib/x.js`、`server.js`、`lib/sub/y.js`），**只保留命中 `map.modules` 的 id**（过滤步骤即挡板：`v2` / `docs` / `open` 这类泛词与不存在的路径天然不产生边）。放宽候选而不是写死单段 `lib/` 正则，是为了让根级模块 `server.js` 与将来嵌套路径也能成边。
3. **符号识别**：取正文里的**反引号词元**（`` `xxx` ``），仅当它在该模块的 `symbols[].name` 或 `exports[]` 里**真实存在**时才算命中；符号归属 = 「它之前最近的一个模块提及」。
4. **同现窗口**：模块与符号必须在**同一段落**内（以空行分段）才算同现，跨越段落不算。
5. **纯函数边界**：抽取结果（doc id / title / 模块 / 符号）由 `lib/docmap.js` 的纯函数计算；`lib/map.js` 只负责调用与落盘，不在抽取器里掺查询逻辑。`title` 一并取自 `docsExtractor` 的既有输出，不另写标题解析。
6. **缓存口径**：**docs 不进 `.lore/cache/extract.json`**——91 篇全扫成本可忽略（毫秒级），进缓存反而要处理除 mtime/size 之外的内容变更；`generated.cache` 只统计源码抽取。围栏代码块内部的反引号词元**同样参与符号匹配**（与模块口径一致、确定性可测）。

**查询模型（`lib/docmap.js`，纯函数、零 IO）**：

```js
docsOf(map, moduleId)  // -> { direct: [{ id, title, symbols: [names] }], counts, notes }
```

- `direct`：**对该模块本身至少有 1 条 `symbols[]` 命中**的文档（等价于 `docs[].modules` 含该模块，因为 `modules` 已按上一条定义为“有符号命中的模块”）；排序 = 「该模块自己的命中符号数降序 → 文档 id 升序」，稳定；
- `notes`：记录「某篇超过 20 条被截断」等口径说明，供输出层如实呈现。

**CLI**：

```bash
lore docs <module> [--json]   # 列全部相关文档 + 各自命中的符号（超 20 篇报数并提示 --json）
lore context <module>         # 新增一行「相关文档」：列 ≤3 篇 + 「另有 N 篇（lore docs 查看）」
```

- 模块不存在：沿用「没有这个模块」+ 最多 3 个「只是相似，不是命中」候选；
- 一条都没有：输出「没找到相关文档（docs/ 下没有文档同时点名该模块与其真实符号）」，**不编造**、不拿只提模块的文档凑数；
- 旧地图（无 `docs` 字段）：明说「地图没有 docs 字段——跑 lore map 重新生成」，**不许**说成「没有相关文档」（与 t-33 旧地图同纪律）。

**影响文件**：

| 文件 | 改动 |
|---|---|
| `lib/docs.js` | 复用 `docsExtractor`；如需补充「段落切分」等小工具，加在此处而不是新文件 |
| `lib/docmap.js`（新） | **匹配纯函数**（模块 / 符号 / 段落 / 归属）+ `docsOf(map, moduleId)` + 截断 notes |
| `lib/map.js` | `MAP_VERSION` 4→5、`CACHE_VERSION` 升级；新增 `docs[]` 抽取（调用 `docsExtractor` + `docmap` 的纯匹配） |
| `lib/cli.js` | 新动词 `docs`（进 USAGE）；`context` 增加「相关文档」行 |
| `.lore/map.json` | 重新生成（v5，含 docs） |
| `test/docmap.test.js`（新）/ `test/map.test.js` / `test/cli.test.js` | 五类夹具、旧地图分支、CLI 输出与 JSON 形状 |
| `docs/…design.md` §6.1 | 交付后同步地图 schema 到 v5（补 `docs` 说明），保持单一真源 |

**验收标准**：

1. **五类夹具**（决定性，各一条；第⑤类见 2b）：① 文档提 `lib/x.js` + 该模块真实符号 → 成边；② 只提 `lib/x.js`、无符号 → **不成边**；③ 只有 `v2` / `docs` / `open` 泛词 → **不成边**；④ 提 `lib/x.js` + 不存在的假符号 → **不成边**。
2. **多模块归属**：夹具里一篇文档先提 `lib/a.js` 再提 `lib/b.js`，各自后面跟一个各自模块的真符号 → 两个符号分别归属正确（不串台）。
2b. **顺手一提不算（第⑤类夹具，评审 #1 要求）**：同一段落里提 `lib/x.js` 与 `lib/y.js`，但只有 `lib/y.js` 的真符号 → `lore docs lib/x.js` **不出现**该文档，`lib/y.js` 出现。这条是「模块+真符号」口径的反向证据。
3. **跨段落不算**：模块在第 1 段、符号在第 2 段 → 不成边。
4. **真仓抽查**：`lore context lib/hook.js` 的「相关文档」非空，且包含实际讨论 hook 的文档（首发基准由交付时实跑给出，写入本节）。
5. **不编造**：无关联时输出「没找到相关文档」；旧地图时输出「地图没有 docs 字段」而不是「没有相关文档」。
6. **截断报数**：某篇符号 > 20 条时 `notes` 明示截断；`lore docs` 超 20 篇时报数并提示 `--json`。
7. 全量 `node --test` 除既存 2 条 doctor 自指金丝雀外全绿。

**风险与对策**：

| 风险 | 对策 |
|---|---|
| 符号归属错配（一篇文档提多个模块） | 按「最近的前一个模块提及」归属；验收 2 用夹具钉死 |
| 同现窗口太宽导致噪音 | 只在**同一段落**内匹配（验收 3） |
| 地图变大 | 每篇 ≤20 条符号边；`modules` 只存 id |
| 正文里的代码块造成假模块引用 | 复用 `docsExtractor` 的正文（含代码块）；**接受**——代码块里出现的 `lib/x.js` 该模块 id 也真实存在，且仍需真符号命中才成边 |
### 7.8 t-34 输出预算与降级行设计（2026-12-08 自主推进；判读走会诊）

**目标**：大仓不失控（工具输出有确定上限、截断必须报数）、失败不静默（数据坏了给降级行，工具仍返回可用结果）。账本 t-34 验收原文：「大仓输出不超预算且报截断数；解析失败有降级行且工具仍返回（fail-open）」。

**现状事实（2026-12-08 实测）**：

- `lore_map` 全图输出 **17,433 字符**（2026-12-09 实测，本仓 49 模块 / 135 边）：其中 `edges` 8,229、`modules` 5,102、`entryPoints` 2,888、`tour` 1,011——已是 6000 预算的 **2.9 倍**，且**光 modules 一段就占预算 85%**（字段级丢弃解决不了，必须有条目级截断）。
- `lore_glossary` 的 `terms` 单段 **8,751 字符**（35 条术语）——同样超预算，优先级表必须覆盖它；`lore_ask` 返回的是**数组**，也必须有对应形状。
- `lore_page` 本仓 47 页实测：最大 8,467 / 中位 2,595 字符，**没有一页超 20k**——20k 是给大仓的**预防性**上限，不是当前需求。
- 数据坏了就走 `throw`：`loadMap` 对结构不合规的 `map.json` 直接抛错 → `tools/call` 返回 `isError:true`，调用方**只拿到一行报错、拿不到任何可用内容**（不是 fail-open）。
- 现有 8 条 MCP 集成测试（`test/mcp.test.js`）覆盖「缺文件 → notice」，**没有**「文件坏 → 降级」用例。

**设计**：

1. **预算闸**（`lib/outcap.js` 新，纯函数；**命名避开 `lib/cost.js` 的成本预算**，会诊 #1 指出撞名）
   - **先瘦身再截断**（会诊 #1）：`extracted` 恒 true 时不输出该字段、`tourStep` 为 null 时不输出——实测模块段 5,102 → 3,725 字符（省 1,377），按本仓 8,229 字符 / 135 边 ≈ 61 字符/边折算，约等于**多留 23 条边**的预算（评审 #8 复核：初稿写「29 条」算错）。**缺席语义写死**（评审 #10）：`extracted` 字段**缺席 = true**、`tourStep` 缺席 = 不在路线上；这两条要写进 `TOOLS` 描述与验收 2，避免「缺失 vs false」的新歧义。
   - 入口 `capPayload(payload, { limit = 6000, priority })`：对**序列化后的文本长度**计量（客户端看到的就是这个）。
   - **两级截断**（会诊 #1 采纳，原设计只有字段级、对大图不可能收敛）：
     - **字段级**：整段丢弃低价值字段；
     - **条目级**：对仍超预算的数组按**重要性排序后留前 N 条**（`modules` 按 `fanIn+fanOut` 降序、同分按 id 升序；`edges` 按 `from`/`to` 字典序；`terms` 按**词频 = `appearsIn.length`** 降序、同分按 `term` 升序），并报 `dropped/total`。
   - **无处可丢时**（所有字段都已裁到 **0 条**仍超）→ 保留 `degradation`/`hint`/`truncated` 与字段名，返回**最小骨架**（字段存在、内容为空数组或 null），绝不返回超预算文本、也不抛错。
   - 丢弃优先级（先丢后留，高→低保留），**按工具形状分别定义**：
     - `lore_map` 全图：`unresolved` → `entryPoints` → `edges` → `tour` → `layers` → `modules`（条目级截断）；元信息与 `degradation` 只增不丢；
     - `lore_map(module)`：`sources` / 外部包 → 远端上下游 → 近端上下游；
     - `lore_glossary`：`terms` 条目级截断（`truncated` 报 dropped/total）；
     - `lore_ask`：把**数组返回值改为 `{ hits: [...] }`** 后按条目级截断，保留 score 降序前缀——**这是破坏性契约变更**（会诊 #1 指出），必须同时写进 CHANGELOG 的「破坏性」小节，并在 `TOOLS` 描述里说明；
     - `lore_tour`：`steps` 条目级截断（路线前 N 步最有用）。
   - 每次丢弃都写进 `truncated`，并附一句 `hint`（例：「传 module 查单个模块的上游/下游，或缩小 query 范围」）。**形状按工具类型固定两种**（评审 #3：原文未区分，实现方会各解一套）：
     - **聚合工具**（map / tour / glossary / ask）：`truncated: [{ field, dropped, total }]`（数组，字段级与条目级同形）；
     - **`lore_page`**：`truncated: { content: { droppedSections: [...], droppedChars: n } }`（对象——页面截断天然带「被丢的节标题」这一额外信息，塞进数组会丢掉结构）。
     - 两种形状都必须能被消费方稳定解析；`--json` 与 MCP 输出用同一形状。
   - **确定性**：同一输入 + 同一预算 → 逐字节相同输出（固定顺序丢弃，不做随机/采样）。
2. **作用面**
   - `lore_map`（**全图与单模块两种模式都过闸、同一 6000 上限**，评审 #4）/ `lore_tour` / `lore_glossary` / `lore_ask` 一律过预算闸；
   - **实现落点**（评审 #5）：页面分节**复用 `lib/section.js` 既有能力**（`sliceSection` 已按 `## ` 标题切节），不另写分节器；`lore_ask` 的形状变更落在 `lib/mcp.js` 的 `toolAsk`（**不改** `lib/ask.js` 的 `searchPages`，那是 CLI 与 MCP 共用的检索核心）。
   - `lore_page` 用**独立上限**（默认 20,000 字符，本仓各页均未触达——预防性护栏）：超限时**按节边界截断**（绝不切在节中或代码块中），`truncated.content` 报出被丢弃的节标题，并指路 `section=` / `view=agent`（后者已省约 60%）。**单节自身超限的兜底**（会诊 #1：07 决策史在最大页里占 70%，`section=` 也救不了）：该节正文做字符截断，但**必须带显式标记**（`…[本节已截断 N 字符]`），不许假装完整。
3. **降级行（fail-open）**：分**四**类，语义不许混（会诊 #1 补充 IO 类）
   - 文件**缺失**（ENOENT）→ 沿用既有 `notice`（不变）；
   - 文件**坏**（JSON 解析失败 / 结构不合规）→ 返回 `{ degradation: ['map.json 解析失败（<原因>）——已跳过该数据源；跑 lore map 重新生成'], <其余仍可用的段>, truncated }`，且 **`isError: false`**；
   - **其他 IO 失败**（EACCES / EISDIR / 文件被锁等）→ 同样走 `degradation`（数据源不可用，不是调用方用错）；
   - **输入错误**（未知模块 / 未知页 / 未知工具）→ 保持 `isError: true`。
   - **字段级契约**（会诊 #1 关键补充）：拿到 JSON 后逐字段校验最小形状（`modules` / `edges` / `tour` / `entryPoints` 必须是数组）。**字段缺失或类型错 → 该字段记 `degradation`，绝不用 `?? []` 静默变成「没有依赖」**——那是把「不知道」说成「空」，正是本设计要防的。
4. **可观测**：预算与降级都只体现在返回值里（MCP 无日志面），不写日志文件、不静默。
5. **顺带修掉一处白算**（会诊 #1）：`toolMap` 现在为了 `layers` 白算整张图且依赖 manifest，而层摘要不需要 manifest——改为直接用 `layerSummary`，少一次 manifest 读与一次全图构建。

**影响文件**：

| 文件 | 改动 |
|---|---|
| `lib/outcap.js`（新） | `capPayload` 纯函数 + 按工具形状的优先级表 + `truncated` 形状；可单测 |
| `lib/mcp.js` 的 `TOOLS` 描述（模型可见契约） | `lore_ask` 形状变更、预算/降级行为写进描述——**描述面与实现必须一致**（文档卫生第 5 条） |
| `AGENTS.md` | resident 注入里的工具用法若受影响需同步（本次仅 `lore_ask` 返回形状，评估后决定是否改） |
| `CHANGELOG.md` | 新增「破坏性：`lore_ask` 返回 `{hits:[]}`」条目 |
| `lib/mcp.js` | 四个聚合工具过预算闸；`lore_page` 独立上限；坏 JSON 走 `degradation` 而非 `throw`；`isError` 语义按上面三类分。**（2026-12-09 补注：本节所述降级辅助函数已迁至 `lib/mapload.js`，以 §7.12 为准）** |
| `test/outcap.test.js`（新） | 纯函数：超限丢序、truncated 计数、确定性（**随模块改名 `outcap`**，避免与 `test/cost.test.js` 的成本预算相邻混淆——评审 #3） |
| `test/mcp.test.js` | 集成：本仓真图 ≤6000、坏 map → 降级且 isError=false、未知模块仍 isError、page 超限截断 |
| 规格 §11 消费端 | 交付后在该节补「输出预算与降级行」摘要并指向计划 §7.8（会诊 #1：原写的「§7 / §6.5」不可解析——§7 是术语表、无 §6.5） |

**验收标准**：

1. **夹具大图**：造 400 模块 / 1500 边 → `lore_map` 文本 ≤ 6000 字符，`truncated` 报出被丢边数与模块数（与造数总数对得上）。
1b. **单模块模式**（评审 #4 补）：造一个 `sources` 与上下游都极多的模块 → `lore_map(module)` 输出 ≤6000，`truncated` 报出被丢的条目数。
2. **本仓真图（只记录，不当断言）**：17,433 字符 → `lore_map` 输出 ≤ 6000；`truncated` 同时报字段级与条目级计数；保留的 modules 是扇入扇出最高的那些。**不钉「modules 仍在」**——会诊 #1 指出模块均长 104 字符，约 58 个模块时 modules 自身就超 6000，真仓断言会随仓库长大而假红；核心行为由验收 1 的夹具负责。
3. **坏数据 fail-open**（按评审 #1 改成可断言契约）：把 map.json 截断成非法 JSON → `lore_map` / `lore_tour` 返回 **`isError:false` + `degradation` 非空 + `hint` + 结构完整的最小骨架**（字段在、内容空或缺失标注）。**不再要求「仍带可用段」**——这两个工具的数据全部来自 map.json，整文件坏时没有可用段；「部分字段可用」由验收 4b 覆盖。
4. **输入错误不被吞**：未知模块 / 未知页 → 仍 `isError:true`（回归）。
4b. **结构部分缺失不当空**：地图里删掉 `edges` 字段（其余完好）→ 返回 `degradation` 点名「edges 缺失」，**而不是**返回 `edges: []` 让调用方以为没有依赖。
4c. **页面按节截断**：构造超 20k 的页 → 截断点落在节边界（结果里的 `truncated.content.droppedSections` 列出被丢的节标题），正文里不出现半截代码块。
4d. **其它数据源同纪律**（评审 #2）：坏 `glossary.json` → `lore_glossary` 返回 `degradation` + `isError:false`；坏 `.manifest.json` → `lore_ask` / `lore_page` 同样走降级，**不许**只给 `notice` 或直接 `isError:true`。
5. **确定性**：同一输入连跑两次，输出逐字节相同。**适用范围限定**：指「预算/截断载荷」的确定性；`lore_page` 的整档读输出**受读态影响**（第二次读会少掉已读的 `relatedUnread`），不属此条（评审终审 #7）。
6. **窄测试**：`node --test test/outcap.test.js test/mcp.test.js` 全绿（owner 令：不跑全量、不跑可能 OOM 的用例）。

**风险与对策**：

| 风险 | 对策 |
|---|---|
| 砍掉 edges 让人看不出依赖关系 | hint 明确指路 `module=` 查单模块；modules 保留到最后一刻 |
| 按字符不按 token 计量 | 字符是确定性的、无需分词器，且客户端看到的正是字符；token 估算会引入不确定 |
| 客户端自己也截断，截断信息丢失 | 我们给**结构化** `truncated`（字段级计数），不依赖客户端展示 |
| fail-open 让「坏了」看起来像「空的」 | `degradation` 行与 `notice` 分开两个字段，且文案写清「跳过该数据源」而不是「没有内容」；另配字段级契约（缺字段不 `?? []`） |
| 按字符计量对中文重的仓低估 token（本仓 map 载荷 CJK 仅 7–17%，影响小） | 记为**已知偏差**；不引入定权计数，避免为不确定收益增加复杂度 |
| 预算问题一半来自编码冗余（edges 8,229 vs 邻接表折算 2,629，约 3.1x） | 本版先用「两级截断」达标；邻接表压缩登记 §7.5 待办，作为后续降体积选项 |
### 7.9 t-35 插画库设计（2026-12-09 自主推进；机械抽取型，不另行会诊）

**目标**：账本 t-35 验收——`assets/illustrations` 下 ≥12 张 SVG；assemble/壳按 metaphor 关键词匹配并能渲染；匹配不到时不放图（不占位、不报错）；相关用例绿。

**现状事实（2026-12-09 实测）**：

- `site/shell.mjs` **已实现**：`SPOT_SVG` 内联 12 张手绘 SVG（receipt / ledger / map / pipe / funnel / gear / conveyor / mail / door / bridge / warehouse / clock）+ `ILLUSTRATION_KEYWORDS` 中英关键词表 + `export function pickIllustration(metaphor)`（规格 §3.6 认可的匹配方向）。
- **缺三样**：① 独立 SVG 文件（验收要求 `assets/illustrations` 目录，现在只有内联）；② 插画相关测试**零条**（`test/` 里 grep `SPOT_SVG|spotFor|illustration` = 0）；③ 「匹配不到不放图」的渲染路径没有被测试锁住。
- `lib/migrate.js` 只拷壳文件（`copyFileSync`），**不拷目录**——所以外部仓的 `.lore/site/` 里不会有 `assets/`。

**设计**：

1. **文件真源**：新增 `site/assets/illustrations/<name>.svg` **12 个文件**，每个是独立 `<svg viewBox="0 0 120 120" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">…</svg>`；`currentColor` 保证跟随主题色。
2. **壳改为引用文件 + fetch 内联注入**（评审 #1 修正）：删掉 `SPOT_SVG` 内联常量（避免两份真源），`pickIllustration(metaphor)` 保留返回 `{ name }`；渲染时 **`fetch('assets/illustrations/<name>.svg')` 取回后注入容器**（`innerHTML`），**不用 `<img>`**。
   - 理由（评审 #1）：外部 SVG 经 `<img>` 加载是**独立文档**，不继承宿主页的 `currentColor`/CSS 变量，线条会解析成近黑色，在默认深色主题（`--paper: #0B0E13`）上几乎不可见——「跟随主题色」这个承诺在 `<img>` 下不成立。
   - 降级：fetch 失败（404/网络错）→ **不渲染任何节点**，不占位、不报错（与「不命中不放图」同纪律）。
3. **迁移拷贝目录**：`lib/migrate.js` 的壳拷贝从「单文件」升级为「`site/shell.mjs` + `site/index.html` + 递归 `site/assets/`」，落到 `.lore/site/` 同构路径；仍保持「引擎 `site/` 是期望源、`.lore/site/` 是引擎领地」的既有语义。
4. **匹配与降级**：沿用现有 12 组中英关键词（收银条/账本/地图/管道/漏斗/齿轮/传送带/邮局/门/桥/仓库/钟及其英文）；`metaphor` 为空或不命中 → `pickIllustration` 返回 `null` → **渲染层不输出任何节点**（不放占位方块、不打日志、不报错）。
5. **测试**：`test/shell.test.js` 加匹配与渲染用例；`test/migrate.test.js` 加目录拷贝用例。

**影响文件**：

| 文件 | 改动 |
|---|---|
| `site/assets/illustrations/*.svg`（新，12 个） | 手绘风 SVG 独立文件；从现有内联定义抽出，坐标不变 |
| `site/shell.mjs` | 删 `SPOT_SVG` 内联常量；渲染改 **fetch 取回 SVG 文本后 `innerHTML` 注入容器（不用 `<img>`）**；`pickIllustration` 保持签名（只返回 name） |
| `lib/migrate.js` | 壳拷贝升级为「文件 + `assets/` 目录」递归拷贝 |
| `test/shell.test.js` | 12 文件存在且合法、中文/英文命中、不命中返回 null、渲染无匹配时不含 `class="spot"` |
| `test/migrate.test.js` | 迁移后 `.lore/site/assets/illustrations/` 与源同构（含 12 个 svg） |
| 规格 §12.4 与 §16.5 | 交付后把「内置小图库」的落点从「内联」更新为「`site/assets/illustrations` 文件 + 壳 fetch 内联注入」，保持单一真源（评审 #2：原写的「§3.6」不是规格节号，§3 是「约束」表） |

**验收标准**：

1. `site/assets/illustrations/` 下**恰好 12 个** `.svg`，每个含 `<svg`、`viewBox="0 0 120 120"`、`stroke="currentColor"`。
2. **中文命中**：`pickIllustration('像账本一样记账')` → `ledger`；**英文命中**：`pickIllustration('a pipeline of steps')` → `pipe`。
3. **不命中**：`pickIllustration('随便写写')` 与 `pickIllustration('')` → `null`；渲染输出里**不含** `class="spot"`（不放占位、不报错）。
4. **迁移**：`migrate` 跑完后 `.lore/site/assets/illustrations/` 有同样 12 个文件（外部仓拿得到，不靠仓库根 `site/` 兜底）。
5. **窄测试**：`node --test test/shell.test.js test/migrate.test.js` 全绿（owner 令：不跑全量）。

**风险与对策**：

| 风险 | 对策 |
|---|---|
| 改 `<img>` 后路径错 → 白图 | 验收 4 锁住迁移路径；相对路径基于 `/site/`，与壳同源 |
| 内联与文件双份真源漂移 | 交付即删内联常量，`site/assets/` 成唯一真源 |
| 12 张图风格不统一 | 统一 viewBox / stroke 宽度 / currentColor；只做线条不填色 |
| 插画影响 Markdown 页（MCP 取到的 md） | 插画只存在于壳的 HTML 渲染，md 页保持不变（MCP 消费不受影响） |
### 7.10 t-29 DSH 最小适配层 `lore_graph` 设计（2026-12-09 自主推进）

**目标**：给宿主一个**只读**的原生工具面 `lore_graph`（图查询），MCP 之外的第二条入口。账本 t-29 验收原文：「装上后出现 lore_graph 工具且只读；卸载零残留；宿主面缺失时恰一行 warn 不阻断装配；node --test 全绿」。

**现状事实（2026-12-09 实测）**：

- `lib/` 里**没有**宿主适配模块（v1.0.0 移除了旧 `lib/host.js`）；现有对外入口只有 MCP server（`lib/mcp.js`）与 CLI。
- 宿主插件源码在打包的 `app.asar` 里，**本仓进程读不到**（`rg` 直接报 path not found）。⇒ 适配层**不许猜宿主内部 API 的具体形状**，只能对一个**窄的、鸭子类型的约定面**编程，并把「对不上」当成可降级情形。
- 真机安装（把插件装进用户的 DSH 部署）属于**生产环境变更**，按 owner 授权边界**不由本批自动执行**；本批交付的是「可装、可测、可卸」的适配层与其契约测试。

**设计**：

1. **数据层（纯函数）**：`lib/loregraph.js`
   - `buildGraphPayload(loreDir, args)`：读 `.lore/map.json`，产出**只读**图查询载荷（评审 #8：签名统一带 `args`，模块过滤需要它）（模块 / 层 / 边 / 路线 / 未解析），复用既有 `takeMap` 式的字段级校验与 `lib/outcap.js` 的预算闸（6,000 字符）；
   - 查询参数与 MCP 的 `lore_map` 语义对齐（`{ module? }`），**不新增口径**；
   - 降级与 MCP 同纪律：数据源缺失 → `notice`；坏 / 其它 IO → `degradation` + 可用骨架；未知模块 → 明确错误（不是降级）。
2. **适配层（薄壳，鸭子类型）**：`lib/hostadapter.js`
   - `registerLoreGraph(host, { loreDir })`：探测 `host?.tools?.register` 是否是可调用函数；
     - 缺失 → **恰好一行 `warn`**（`console.warn` 一次）并返回 `{ registered: false, reason: 'host-surface-missing' }`，**不抛错、不阻断装配**；
     - 存在 → 调 `register({ name: 'lore_graph', description, inputSchema, handler })`，把返回值（若带 `dispose`/`unregister`）存下来；返回 `{ registered: true, dispose }`；
   - `unregisterLoreGraph(handle)`：调 `dispose()`（或 `host.unregister(name)`），**不写任何文件、不留残留**；重复卸载幂等。
   - **宿主入口（评审 #5）**：`lib/hostadapter.js` 统一导出 `export function registerLoreGraph(host, opts)` 作为**唯一入口**；接线指引 `docs/superpowers/notes/2026-12-09-lore-graph-host-wiring.md` 里给一段最小 manifest/装配片段（`import { registerLoreGraph } from 'lore/lib/hostadapter.js'`）。账本「装上后出现 lore_graph」这一项**标注为：契约已验证（fake host）、真机安装属 owner 步骤**——把缺口写成显式记录，不留悬空。
   - **只读承诺**：handler 只调 `buildGraphPayload`（纯读），适配层自身**零写盘**（测试用一个会记录写入的 fake fs 语境断言）。
3. **失败面**：宿主返回的 register 抛错 → 捕获后一行 warn + `{ registered:false, reason:'register-threw' }`（同样不阻断装配）；契约不匹配（例如缺 `tools`）与「注册抛错」在返回的 `reason` 上分开，便于宿主排查。

**影响文件**：

| 文件 | 改动 |
|---|---|
| `lib/loregraph.js`（新） | `buildGraphPayload(loreDir, args)` 纯读 + 预算闸 + 降级四分类（与 MCP 同纪律） |
| `lib/hostadapter.js`（新） | `registerLoreGraph` / `unregisterLoreGraph`；缺失恰一行 warn；幂等卸载 |
| `test/loregraph.test.js`（新） | 载荷正确、预算闸生效、坏/缺数据降级、未知模块报错 |
| `test/hostadapter.test.js`（新） | fake host：注册成功 / 面缺失恰一行 warn 且不抛 / register 抛错降级 / 卸载幂等且零写盘 |
| `docs/superpowers/notes/2026-12-09-lore-graph-host-wiring.md`（新） | 真机接线指引（owner 装上时才用），含最小装配片段、`TOOLS`/规格 §11 需同步的说明（评审 #7）、以及「不自动安装」的原因与回滚方式 |

**验收标准**：

1. **只读**：fake host 注册后，`buildGraphPayload` 全程零写盘（测试注入的写盘探针零调用）；载荷与 `lore_map` 同语义。
2. **装上出现工具**：fake host 的 `tools.register` 收到 `name === 'lore_graph'` 且 `inputSchema` 含可选 `module`。
3. **卸载零残留**：`unregisterLoreGraph` 后 fake host 的工具表回到注册前状态；重复卸载两次不报错。
4. **宿主面缺失**：传 `{}` / `null` → **恰好一行** warn、`registered:false`、**不抛错**（装配不阻断）。
5. **注册抛错**：`register` 抛异常 → 一行 warn + `reason:'register-threw'`，不抛到调用方。
6. **窄测试**：`node --test test/loregraph.test.js test/hostadapter.test.js` 全绿（owner 令：不跑全量）。
7. **不碰生产**：本批**不**把插件装进用户 DSH；安装属 owner 决定（记录在接线指引里）。

**风险与对策**：

| 风险 | 对策 |
|---|---|
| 猜错宿主 API 形状 | 只对窄约定面编程 + 面缺失/抛错都降级为一行 warn；真机接线留指引，失败不阻断装配 |
| 「只读」只是口头承诺 | 用写盘探针测试断言（零调用），不靠自觉 |
| 与 MCP 口径漂移（两套图查询） | 数据层复用同一 `map.json` 与 `outcap` 预算闸；参数语义与 `lore_map` 对齐，不新增第二套口径 |
| 真机安装变成隐蔽的生产变更 | 明确写成 owner 决定项，本批交付物是「可装可测可卸」而非「已安装」 |
### 7.11 t-32 被动提醒注入 + read-state 设计（2026-12-09 自主推进）

**目标**：agent 读完一页后**顺带**看到「关联但还没读」的页；读过就不再提醒；提醒有上限，不能变成骚扰。账本 t-32 验收原文：「整档读后注入关联未读清单；再整档读该档后不再提醒；每路径最多 2 次；带 offset/limit 的读不解除」。

**现状事实（2026-12-09 实测）**：

- 已有人类阅读痕迹 `.lore/human/*.jsonl`（`lore visit` / `lore read`），但那是**人类**在壳里看的痕迹，与 agent 经 MCP 读页是两条线，**不许混**；
- MCP `lore_page` 目前**无读态、无注入**：每次读都是无状态返回；
- `.lore/.state/` 已列在 `migrate.js` 的 `GITIGNORE_LINES` 内（不污染 git）。

**设计**：

1. **读态文件**：`.lore/.state/reads.json`（与人类痕迹分开）
   ```jsonc
   { "version": 1,
     "pages": { "lib/hook.js": { "reads": 3, "lastReadAt": "2026-12-09T01:00:00Z" } },
     "reminders": { "lib/hook.js|lib/journal.js": 2 } }
   ```
   - `pages` = 整档读过的页；`reminders` = **关系级**提醒计数，键 `<from>|<to>`；规模受地图边数天然约束（≤2×edges），且页被淘汰时其相关键一并回收（评审 #9）；
   - 原子写（tmp+rename）；条数上限 **2,000**，超出按 `lastReadAt` 最旧淘汰（LRU）。
2. **「整档读」判据（写死，不给实现自由度）**：MCP `lore_page` 调用**无 `section` 且 `view` 不是 `agent`**（缺省或 `view:"full"` 都算）→ 整档读，**清除**该页未读态（2026-12-09 代码评审二轮 #5 收口：`full` 与缺省等价，避免「正文一样但语义不同」的静默陷阱）；
   - 带 `section` 或 `view="agent"` → 部分读：不记整档读、不解除提醒；
   - CLI 侧带 `--offset` / `--limit` 的读同样算部分读（对应账本原话）。
3. **注入形状**：整档读页 P 后附 `relatedUnread: [{ id, title, why }]`：
   - 候选 = 地图里 P 的上下游邻居；**排序规则钉死**（评审 #6）：① 同层优先 ② 同层内按 hop 升序 ③ 同 hop 按模块 id 字典序；同层不足 3 条时用 hop 更大的邻居补足；**候选池最多看 3 跳**（2026-12-09 代码评审二轮 #2 收口：实现硬写 `REMIND_MAX_HOP = 3`，文档原未写上限，现补上使二者一致）；排除已整档读过的与 P 自己；
   - 最多 **3 条**；`why` 用人话（「它 import 了当前页讲的模块」/「当前页 import 了它」）；
   - **无候选 → 不输出该字段**（不返回空数组，避免「有但空」的误读）。
4. **防骚扰上限**：按关系级计数，同一对 `<from>|<to>` 最多提醒 **2 次**；到顶后即使对方仍未读也不再提。
5. **失败面（与 t-34 同纪律）**：`reads.json` 缺失 → 视为空态（静默）；**损坏** → 一行 `degradation`（说明按空态处理），**读页本身仍成功**；写盘失败 → 一行 `degradation`，不影响返回内容。
6. **只读边界**：只写 `.lore/.state/reads.json`（已 gitignore）；不动 wiki 页、不动 journal、不动人类痕迹。

**影响文件**：

| 文件 | 改动 |
|---|---|
| `lib/readstate.js`（新） | 读态读写 + 原子写 + LRU 淘汰 + 损坏降级（零网络） |
| `lib/remind.js`（新） | 候选选择（邻居 → 未读 → 关系级计数 → 取 3）+ `why` 生成；纯函数 |
| `lib/mcp.js` | `lore_page`：整档读写读态并注入 `relatedUnread`；部分读不写不注入；**`TOOLS` 描述同步补 `relatedUnread` 说明**（评审 #7） |
| 规格 §11 消费端 | 交付后补「`lore_page` 会注入 `relatedUnread`（关联未读，最多 3 条、关系级上限 2 次）」摘要并指向 §7.11 |
| `test/readstate.test.js`（新）/ `test/remind.test.js`（新）/ `test/mcp.test.js` | 生命周期、上限、损坏降级、注入形状、部分读不解除 |

**验收标准**：

1. **整档读后注入**：读 A（无 section/view）→ 响应含 `relatedUnread`，其中有未读邻居 B，`why` 非空。
2. **读过不再提醒**：随后整档读 B → B 不再出现在 A 后续注入的候选里。
3. **每路径最多 2 次**：连续三次整档读 A（B 始终未读）→ 第 1、2 次含 B，**第 3 次不含**。
4. **部分读不解除**：带 `section` 或 `view=agent` 读 B → B 仍是未读（在未达上限前仍会被提醒）。
5. **坏读态 fail-open**：`reads.json` 写成非法 JSON → 读页成功 + 一行 `degradation`，不抛错。
6. **无候选不输出字段**：孤页（无邻居）→ 响应里**没有** `relatedUnread` 键。
7. **上限淘汰**：造 2,001 条 → 落盘后 ≤2,000 条，最旧优先淘汰。
8. **窄测试**：`node --test test/readstate.test.js test/remind.test.js test/mcp.test.js` 全绿（owner 令：不跑全量）。

**风险与对策**：

| 风险 | 对策 |
|---|---|
| 注入变骚扰 | 关系级上限 2 次 + 每次 ≤3 条 + 读过即消失 |
| 与人类痕迹混成一团 | 独立文件 `.lore/.state/reads.json`，不改 `.lore/human/*.jsonl` |
| 「整档读」口径含糊误清 | 判据写死：无 `section` 且 `view` 不是 `agent`（`full` 与缺省等价；验收 4 锁住反向） |
| 读态无限长大 | 2,000 条 LRU + 原子写 |
### 7.12 H 抽公共 `lib/mapload.js`（2026-12-09 自主推进）

**目标**：把「读地图 → 字段级校验 → 条目级校验 → 降级行 → 最小骨架」收敛成**一份实现**，让 `lib/mcp.js`（MCP 工具面）与 `lib/loregraph.js`（宿主面）共用。计划 §7.5-H 登记，代码评审两轮点名（二轮 #3、终审 #1）。

**现状事实（2026-12-09 实测）**：

- `lib/mcp.js`：`readJsonSource` / `sourceDegradation` / `fieldDegradation` / `withDegradation` / `MAP_ARRAY_FIELDS` / `takeMap` / `mapSkeleton` 各一份，**只有字段级校验**（`modules:[null]` 会在下游 `map.modules.map(m => m.id)` 抛 TypeError → 被报成 `isError`，违背「结构不合规 → 降级、不抛错」）；
- `lib/loregraph.js`：同一套规则**又一份**，且已经**多做了条目级校验**（`isModuleEntry` / `isEdgeEntry` / `takeEntries` + 「过滤后为空才算整源不可用」），并自行声明「mcp 侧尚未补」；
- 两份的注释都写着「与另一边口径一致」——这正是漂移的征兆（一边修了另一边没修）。

**设计**：

1. **新模块 `lib/mapload.js`**（零副作用：只 import `node:fs` / `node:path`，**import 时不挂任何监听、不写盘**）导出：
   - `FIX`（`跑 "lore map" 重新生成地图`）与 `MAP_ARRAY_FIELDS`；
   - `readJsonSource(path)` → `{ kind: 'ok'|'missing'|'bad'|'io', data?, reason? }`（与现状逐字一致）；
   - `sourceDegradation` / `fieldDegradation` / `entryDegradation` / `withDegradation`（文案与现状逐字一致）；
   - `isModuleEntry` / `isEdgeEntry` / `isTourEntry` / `isEntryPointEntry` / `takeEntries`；
   - **文案基准**（评审 #1）：以 `lib/loregraph.js` 的**现状文案为唯一基准**（与校验基准同源），迁入后逐字不变；各类降级的最终文案：
     - 字段级：`map.json 的 <field> <缺失|不是数组>——已跳过该字段；跑 "lore map" 重新生成地图。`
     - 条目级：`map.json 有 N 条 <field> 条目结构不合规，已跳过；跑 "lore map" 重新生成地图。`
     - 整源不可用：`map.json 结构不合规（顶层不是对象）——已跳过该数据源；跑 "lore map" 重新生成地图。`
     - 过滤后为空：`map.json 过滤后 modules 为空——N 条模块条目结构不合规被跳过，没有可查询的模块，已按最小骨架返回；跑 "lore map" 重新生成地图。`
   - `takeMap(raw)` → `{ map, degradation }`：**字段级 + 条目级一起做**（取 `loregraph.js` 的较严版本）：`modules` 校验 string `id`、`edges` 校验 string `from`/`to`、`tour` 校验 string `module`、`entryPoints` 校验 string `module`（评审 #2：`entryPoints:[null]` 与另三个同属「下游直接取成员会 TypeError」的风险）；被滤掉的条数进 degradation；
   - **本批不做的部分（写成决定而非遗漏，评审 #2）**：`docs[]` / `tests[]` / `unresolved[]` 不做条目级校验——前两者是地图 v4/v5 新增、当前无工具直接 `.map(m => m.id)` 解引用；`unresolved` 原样透传。若将来有消费方直接取成员，再补。**「过滤后 modules 为空」判据必须是 `dropped > 0`**（合法空图 `modules: []` 一条没丢 → 照常返回）；
   - `mapSkeleton()`。
2. **`lib/mcp.js` 改为引用**：删掉上述本地函数，只 import；保留工具专属内容（`HINT` / `HINT_BOTH` / `hintForSources` / `PAGE_HINT` / `loadManifestView` / `pageItems` / 各 tool 函数）。**行为变化**：`lore_map`/`lore_tour` 现在也做条目级过滤（坏条目降级而非抛错）——这是本次要修的缺陷，不是回归。
3. **`lib/loregraph.js` 改为引用**：删掉本地副本，`buildGraphPayload` 业务逻辑不变。
4. **不引入循环依赖**：`mapload.js` 不 import `mcp.js`（mcp 是 stdio 服务端，import 即挂 readline）；已有测试锁住这一点。

**影响文件**：

| 文件 | 改动 |
|---|---|
| `lib/mapload.js`（新） | 共享实现（约 120 行），零副作用 |
| `lib/mcp.js` | 删除 5 个本地函数与常量，改 import；工具行为不变（除条目级过滤这条修复） |
| `lib/loregraph.js` | 删除本地副本，改 import；`buildGraphPayload` 逻辑不动 |
| `test/mapload.test.js`（新） | 纯函数：字段级/条目级/合法空图/过滤后为空/坏 JSON/IO 各自的返回形状与文案 |
| `test/mcp.test.js` | 补 `modules:[null]` → degradation + isError=false（不抛 TypeError）；回归既有用例 |
| `test/loregraph.test.js` | 回归（行为不变） |
| `CHANGELOG.md` | 补一行「修复：`lore_map` / `lore_tour` 遇条目结构不合规由抛错改为降级（`isError:false`）」 |

**验收标准**：

1. **单一份实现**（评审 #5 扩）：`readJsonSource` / `sourceDegradation` / `fieldDegradation` / `entryDegradation` / `withDegradation` / `takeMap` / `mapSkeleton` **七个符号在 `lib/*.js` 里各只被 `lib/mapload.js` 定义一次**，且 `lib/mcp.js` 与 `lib/loregraph.js` 各有 `import ... from './mapload.js'`；可用一条脚本断言（`grep -c "function <name>"` 全仓为 1）；
2. **修掉真缺陷**：`map.json` 含 `modules: [null, {"id":"lib/a.js"}]` → `lore_map` 返回 `isError:false` + `degradation`，其文案**逐字等于**「map.json 有 1 条 modules 条目结构不合规，已跳过；跑 "lore map" 重新生成地图。」，且**不抛 TypeError**；
3. **合法空图不误报**：`modules: []`（一条没丢）→ 正常空图（`modules: []` + note），**不**给 degradation；
4. **过滤后为空**：`modules: [null]` → 最小骨架 + degradation（整源不可用）；
5. **四类降级不回退**：缺失 → notice；坏 JSON → degradation + 骨架 + `isError:false`；其它 IO → degradation；未知模块 → `isError:true`；
6. **零副作用**：`import('./lib/mapload.js')` 不挂监听、不写盘（测试用写盘探针）；
7. **窄测试**：`node --test test/mapload.test.js test/mcp.test.js test/loregraph.test.js` 全绿（owner 令：不跑全量）。

**风险与对策**：

| 风险 | 对策 |
|---|---|
| 抽公共后 mcp 行为变严，既有用例假红 | 条目级过滤是本批要修的缺陷；若有用例钉了旧行为，按新契约更新并在提交说明里写清 |
| 循环依赖（mcp ↔ mapload） | mapload 不 import mcp；测试里断言 import 无副作用 |
| 文案漂移（两边用户看到的降级语不同） | 文案统一在 mapload，mcp 与 loregraph 不得覆盖 |
### 7.13 K 修 `lore_page` 页面缺失分支丢降级行（2026-12-09 自主推进）

**目标**：`lore_page` 在「页面文件缺失」时**不要丢掉已经收集到的 manifest 降级行**。计划 §7.5-K 登记；代码评审终审 #4 提出。

**现状事实（2026-12-09 实测）**：

- `lib/mcp.js:476`：`if (!existsSync(abs)) return { ...base, content: '', notice: missingLine };`
- `lib/mcp.js:481`：`catch (e)` 里 ENOENT 分支同样 `return { ...base, content: '', notice: missingLine };`
- 两处都**绕过 `withDegradation`**，因此 `degradation`（例如「manifest 有 N 条 pages 条目结构不合规，已跳过」）被整段丢弃。
- 触发条件是**双故障叠加**：索引有坏条目（被跳过）**且**目标页文件不在。此时用户只看到「页面文件不存在」，不知道索引本身也有问题——违背「失败不静默」纪律。

**设计**：

1. 在 `toolPage` 内抽一个局部助手：
   ```js
   const pageUnavailable = (line) => withDegradation(
     { ...base, content: '', notice: line }, degradation, HINT.manifest);
   ```
   - 关键点：`notice` 与 `degradation` **同时保留**；`withDegradation` 只在 payload 没有 `hint` 时补 hint，不会覆盖 `notice`。
2. 两处 return 改为 `return pageUnavailable(missingLine);`（`existsSync` 判空分支与 ENOENT catch 分支**共用同一助手**，避免再次分叉）。
3. **不改**其它分支语义：越界路径仍 `isError`；索引完好时未知页仍 `isError`；索引有丢条目时仍按降级返回；`EISDIR` 等其它 IO 仍走原有 IO 降级。
4. **hint 选择说明**（评审 #4；**已被 §7.15 取代，以 §7.15 为准**）：本处 hint 用 `HINT.manifest` 是当时的准确用法（降级确由 manifest 条目丢产生）；后续 §7.15 引入粒度后，字段级改走 `HINT_FIELD.manifest`。

**影响文件**：

| 文件 | 改动 |
|---|---|
| `lib/mcp.js` | 抽 `pageUnavailable` 助手；两处 `return` 改用它（净增约 3 行） |
| `test/mcp.test.js` | 新增：`pages:[null]` 的 manifest + 目标页文件缺失 → 响应**同时**含 `notice` 与 `degradation`，`isError:false`；回归：正常读页、未知页 `isError` |

**验收标准**：

1. **双故障可见**：manifest 含 `pages:[null, {id:'x', path:'wiki/component/x.md'}]` 且 `wiki/component/x.md` 不存在 → `lore_page x` 返回 `isError:false`，`notice` 含「页面文件不存在」，`degradation` 含「有 1 条 pages 条目结构不合规」；
2. **单故障不多出空字段**（评审 #1）：manifest **完好** + 页面文件缺失 → 响应**不含** `degradation` 键（`withDegradation` 对空行集原样返回），只有 `notice`；
3. **正常路径不变**：普通整页/按节/`view=agent`/超 20k 截断的既有用例全绿；
4. **输入错误不变**：索引完好时未知页仍 `isError:true`；越界 path 仍 `isError:true`；
5. **前提单独立锁**（评审 #3）：一条独立断言——`withDegradation` 对**带 `notice`** 的 payload **保留 notice 原文**且补 hint；与验收 1 分开写，防止前提随实现演进静默失效；
6. **pages 文案真源**（评审 #2）：验收 1 里「有 N 条 pages 条目结构不合规」这句由 `loadManifestView` 产出（**不在** `mapload.js` 里），本批**沿用既有文案不改**，测试按现状逐字断言；
7. **窄测试**：`node --test test/mcp.test.js` 全绿（owner 令：不跑全量）。

**风险与对策**：

| 风险 | 对策 |
|---|---|
| `withDegradation` 覆盖 `notice` | 它只在 payload 缺 `hint` 时补 hint，`notice` 原样保留；验收 1 同时断言两者 |
| ENOENT catch 分支难以在集成测试里触发 | 两分支共用同一助手，集成覆盖 `existsSync` 分支即可；ENOENT 分支由代码结构保证等价（评审可查） |
### 7.14 P 修 `lore_page` 不可读分支丢降级行 + manifest 条目缺 path 误归因（2026-12-11 自主推进）

**目标**：把 K 的同类残留收干净，并让「索引条目缺 path」在索引层就被点名，而不是落到 `EISDIR` 被说成「页面不可读」。台账 **t-43**；来源：K 代码评审 #1 + #4（计划 §7.5-P）。

**现状事实（2026-12-11 实测）**：

- `lib/mcp.js` 的页面**不可读**分支（`EISDIR` / `EACCES` 等）返回 `withDegradation({ ...base, content: '' }, ['页面文件不可读（<code>）——已跳过该页内容；…'], HINT.manifest)`——降级行是**新建的单元素数组**，把 `loadManifestView` 已收集的 manifest 降级行整段丢掉（与 K 修的两个分支同一缺陷）。
- `lib/mcp.js` 的 manifest 条目过滤只校验 `typeof p.id === 'string'`，**不校验 `path`**；`pages:[{id:'x'}]` 能通过过滤，`safePageAbs(undefined)` 把路径解析成 `wikiDir` 本身 → `readFileSync` 抛 `EISDIR` → 用户看到「页面文件不可读（EISDIR）」而不是「索引条目缺 path」。

**设计**：

1. **不可读分支带上已收集降级行**：把该分支改为在既有 `degradation` 末尾追加 IO 行再交给 `withDegradation`（复用 K 的 `pageUnavailable` 思路，允许它接受附加行）：
   ```js
   // 注：hint 参数由 §7.15 按 `view.level` 决定（字段级 → HINT_FIELD.manifest），此处片段以 §7.15 为准。
   const pageUnavailable = (line, extra = []) => withDegradation(
     { ...base, content: '', notice: line }, degradation.concat(extra), HINT.manifest);
   ```
   - 缺失分支：`pageUnavailable(missingLine)`（与 K 行为一致，`notice` 保留）；
   - 不可读分支：`pageUnavailable(unreadableLine, [ioLine])`——`notice` 说「不可读」，`degradation` 同时含 manifest 行与 IO 行。
2. **manifest 条目契约补 `path`**：`loadManifestView` 的条目过滤加 `typeof p.path === 'string' && p.path.trim() !== ''`；不合格条目仍按**现有** `pageEntryDropped` 机制计一条（**沿用既有降级文案，不改字面**）。
3. **不改**其它语义：越界路径 `isError`、K 已修的两处缺失分支、读态注入与预算闸全部不动。**未知页的判定路径写死**（评审 #4）：**条目级或轴级任一有丢弃**（`pageEntryDropped > 0 || axisDropped > 0`，2026-12-11 确认评审 #1 扩写——轴级跳过同样意味着索引不可信）→ 未知页走**降级返回**（`isError:false`）；两者都为 0 → 未知页 `isError:true`。这是「索引完好」与「索引有丢弃」的分界，不许实现方猜。

**影响文件**：

| 文件 | 改动 |
|---|---|
| `lib/mcp.js` | `pageUnavailable` 接受附加行；不可读分支改用它；manifest 条目过滤补 `path` 校验 |
| `test/mcp.test.js` | ① 双故障（索引有被丢条目 + 页面路径不可读，用「目录当文件」构造 EISDIR）→ `degradation` 同时含 manifest 行与 IO 行，`isError` 不出现；② `pages:[{id:'x'}]` 缺 path → 该条目被计入丢弃且 `lore_page` 走索引降级（`isError:false`），文案含「pages 条目结构不合规」 |

**验收标准**：

1. **双故障可见**：manifest 有被丢条目 + 目标页路径是目录（EISDIR）→ 响应的 `degradation` **同时**含 manifest 行与「页面文件不可读（EISDIR）」，且 **`isError:false`**（评审 #1：与 §7.13 验收 1 统一口径——工具层允许「键缺失」，测试按 `!!reply.result.isError === false` 断言，两种写法等价但措辞统一为 `isError:false`）；
2. **缺 path 在索引层点名**：`pages:[{id:'x'}]` → 过滤时计入 `pageEntryDropped`，降级文案沿用 `loadManifestView` **现状句式**（真源在那里，`mapload.js` 不产此文案）：「`wiki/.manifest.json 的轴 <axis.id> 有 N 条 pages 条目结构不合规（缺字符串 id 或 path）——已跳过；跑 "lore sync finalize" 重建页面索引。`」——**唯一改动是把括号里的「缺字符串 id」扩成「缺字符串 id 或 path」**（因为条目契约新增了 path 必填，原文案会与实际判定不符）。测试按**含这段子串**断言并同时断言 N 值，不做整句逐字锁（评审 N1：整句锁定会随轴 id 变化假红）；`lore_page x` 不抛「页面不可读」，走既有索引降级返回；
3. **不回退**：K 的两个缺失分支仍 `notice` + 已收集 `degradation`；单故障不多出空 `degradation`；未知页/越界仍 `isError`；
4. **窄测试**：`node --test test/mcp.test.js` 全绿（owner 令：不跑全量）。

**风险与对策**：

| 风险 | 对策 |
|---|---|
| 改条目过滤会否让既有 manifest 意外失配 | 只加 `path` 必填；本仓页面条目都带 path（实测）。**评审 #3 补充**：这是全局收紧，除 `test/mcp.test.js` 外需自查其它构造 manifest 的夹具（`test/server.test.js`、读态/提醒相关用例、`test/shell.test.js` 若经 API）；窄测试令下**只跑 `test/mcp.test.js`**，其余文件由宿主在实现后读一遍夹具确认是否带 path，不带则在报告中列名 |
| `EISDIR` 难构造 | 用「目录路径当页面文件」构造（`mkdirSync` 一个与 path 同名的目录）；测试里已可复现 |
### 7.15 J+M hint 按降级来源与粒度选择（2026-12-11 自主推进）

**目标**：修复提示（hint）要说对两件事——**哪个数据源**坏了，**坏到什么程度**。台账 **t-39**（计划 §7.5-J 与 M 合并）。

**现状事实（2026-12-11 实测）**：

- `lib/mcp.js` 的 `hintForSources(mapLines, manifestLines)` **只看「有没有降级行」**，不区分粒度：字段级/条目级降级（例如 map.json 少了 `edges`、某条 pages 条目被跳过）也会被说成「数据源不可用……损坏的 JSON 不会自动修复」，与事实不符；
- `lore_page` 的降级行有两个来源：`loadManifestView`（页面索引）与 `readStateAfterFullRead`（读态读写失败），但末尾一律用 `HINT.manifest`——读态写失败时用户被指去「重建页面索引」，指错。

**设计**：

0. **签名与拼接规则写死**（评审 #8 + 复审 #3：只留**一条**规则，取消「混合用半句」的说法）：
   - 签名：`hintForSources({ mapLevel, manifestLevel, readstateFailed })` → `string | null`；`level ∈ {'source','field',null}`；
   - 逐源取段：`source` → `HINT.map` / `HINT.manifest`（**旧文案逐字不变**）；`field` → `HINT_FIELD.map` / `HINT_FIELD.manifest`；`null` → 不取段；
   - 拼接：按**地图侧在前、索引侧在后**的顺序，用 `' 另外，'` 连接各段；`readstateFailed` 为真时**最后**再追加一段 `' 另外，' + HINT.readstate`；
   - 全部为空 → 返回 `null`（**不输出 `hint` 键**）；
   - **混合（一侧 source 一侧 field）也走这条规则**：两段都完整出现（不是半句）；因此断言口径是「`'损坏的 JSON'` 恰好出现 1 次（来自源段）+ 含 `'部分'`（来自字段段）」，因为 `HINT_FIELD.*` 只写「不是损坏」、不含 `'损坏的 JSON'` 这个短语（复审 #3 已核对措辞）；
   - **`pageUnavailable` 的口径**（复审 #5）：`view.level === 'field'` → `HINT_FIELD.manifest`；**其余（`source` 或 `null`）→ `HINT.manifest`**——索引完好但某页不可读时，说「索引有部分条目不合规」是错的。

1. **给降级加「粒度」标签**（结构性，不靠文案前缀猜）：
   - `lib/mapload.js` 的 `takeMap` 返回值增加 `level`：`map === null` → `'source'`（**包含「过滤后 modules 为空」这条路**——它本来就返回 `map:null`，评审 #3 显式写死，不许实现方在骨架路径上返回可用 map）；有降级行但 map 可用 → `'field'`；无降级 → `null`；
   - `lib/mcp.js` 的 `loadManifestView` 返回值增加 `level`：`unavailable` → `'source'`；有降级行 → `'field'`；否则 `null`。
2. **hint 选择扩成「来源 × 粒度」**：
   | 粒度 | 地图侧 | 页面索引侧 |
   |---|---|---|
   | source | `HINT.map`（现有文案不变） | `HINT.manifest`（现有文案不变） |
   | field | **新增** `HINT_FIELD.map`：「地图有部分字段/条目不合规——跑 `lore map` 重新生成可补齐；当前结果只是不全，不是损坏。」 | **新增** `HINT_FIELD.manifest`：「页面索引有部分条目不合规——跑 `lore sync finalize` 重建可补齐；当前结果只是不全，不是损坏。」 |
   | 页面文件 IO（EISDIR/EACCES） | — | 沿用 `HINT.manifest`（该页拿不到内容，属页面级不可用；若索引本身是 field 级则用 `HINT_FIELD.manifest`） |
   | glossary.json | **本期不覆盖**（`lore_glossary` 继续用 `HINT.glossary`）；条目级降级行与字段级 hint 由 **t-45** 一并做，设计见届时 §7.5-R。写明是为了让实现方知道这是**决定**不是遗漏 | — |
   - 两侧都有时**一律按上面第 0 条的拼接规则**处理（两段完整出现、`' 另外，'` 连接）：**不另设** `HINT_FIELD.both`，也**不再使用**「半句补充」的说法；`HINT_BOTH` 自本节起**废弃**——**代码侧已删除**（2026-12-11 交付，`lib/mcp.js` 已无引用；本节与 §7.12 里它的出现只是历史记录，评审 #5）；
   - **`pageUnavailable` 也要按 level 选 hint**（🔴 评审 #1：这是必须改、却原设计漏掉的代码路径）：它现在把 `HINT.manifest` 硬编码进助手，改为按 `view.level` 选——`source` → `HINT.manifest`（现行文案），`field` → `HINT_FIELD.manifest`；**本条取代** §7.13 第 4 点「本处 hint 用 `HINT.manifest` 属准确用法」的结论，也取代 §7.14 代码片段里的硬编码 `HINT.manifest`；
   - **`readStateAfterFullRead` 里混入的 map 行归属**（复审 #6）：该函数内部会读 `map.json` 并把其降级行并入同一数组；**`readstateFailed` 只代表读态模块自身产生的行**（读/写 `reads.json` 失败），来自 map 的行必须计入 `mapLevel`——实现上让该函数返回 `{ items, degradation, mapDegradation }` 三件，调用方把 `mapDegradation` 计入地图侧、`degradation` 计入读态侧；
   - **读态降级单独成类**（M）：`lore_page` 里来自读态的降级行用 **新增** `HINT.readstate`：「读态记录（`.lore/.state/reads.json`）读写有问题——删掉该文件可重置；页面内容不受影响。」；若同时还有索引降级，则两条 hint 都要出现（按第 0 条规则用 `' 另外，'` 连接），不许只留一条。
3. **不改**任何降级**行文案**（用户看到的 `degradation` 句子保持逐字不变）；本次只改 `hint` 的选择逻辑与新增文案。

**影响文件**：

| 文件 | 改动 |
|---|---|
| `lib/mapload.js` | `takeMap` 返回值加 `level` |
| `lib/mcp.js` | `loadManifestView` 加 `level`；`hintForSources` 改为「来源 × 粒度」；**`pageUnavailable` 改按 `view.level` 选 hint**（复审 #1：原表漏点此路径）；`toolPage` 区分读态降级并给 `HINT.readstate`；`toolTour` 用新逻辑取 hint |
| `test/mapload.test.js` / `test/mcp.test.js` | 字段级降级 → hint 含「部分」且**不含**「损坏的 JSON」；整源降级 → 文案与现状逐字一致；读态写失败 → hint 提 `.lore/.state/reads.json` 且不提 `sync finalize` |

**验收标准**：

1. **字段级不说损坏**：`map.json` 删掉 `edges` 字段 → `lore_map` 的 `hint` 含「部分」、**不含**「损坏的 JSON」；`degradation` 文案与现状逐字一致；
2. **整源不变**：坏 JSON → `hint` 与现状逐字相同（含「损坏的 JSON 不会自动修复」）；
3. **读态单独成类**（评审 #7：Windows 上目录只读对属主不生效，不用权限构造）：把 `.lore/.state/reads.json` 位置做成**目录**（写时 EISDIR）→ `lore_page` 的 `hint` 提 `.lore/.state/reads.json` 且**不含** `sync finalize`；若同时有索引降级，两条都在；
4. **混合两侧**（评审 #5：直接对 `hintForSources` 做单测；**注意** `lore_tour` 确实同时消费两源，所以工具层也可用 tour 做一次集成验证，复审 #4 已纠正「不可达」的说法）：入参 `{ mapLevel:'field', manifestLevel:'source' }` → `'损坏的 JSON'` **恰好 1 次**、含 `'部分'`、两段以 `' 另外，'` 连接；四种组合（source/source、field/field、mixed、none）各一条用例；
5. **`lore_page` 的索引字段级**（评审 #2）：`pages:[null, 正常页]` + 目标页文件**正常存在** → `hint` 含「部分条目不合规」、**不含**「损坏的 JSON」（这条正是 t-43 引入的高频路径）；
6. **索引字段级 + 页面不可用**（复审 #2 补）：`pages:[null,…]` + 目标页**缺失或不可读** → `hint` 含「部分条目不合规」、**不含**「损坏的 JSON」（这条覆盖 `pageUnavailable` 走 `HINT_FIELD.manifest` 的分支，是 t-43 引入的高频路径）；
7. **窄测试**：`node --test test/mapload.test.js test/mcp.test.js` 全绿（owner 令：不跑全量）。

**风险与对策**：

| 风险 | 对策 |
|---|---|
| 靠文案前缀猜粒度会漂 | 粒度作为**结构化字段**（`level`）传递，不解析字符串 |
| 新文案与旧行为冲突 | 旧的整源文案逐字保留；只新增字段级/读态文案；验收 2 逐字锁旧行为 |
| `level` 影响 `capPayload` 形状 | `level` 只在模块内部使用，**不进**对外载荷（验收里断言输出无 `level` 键） |
### 7.16 P5 收尾批次（t-40 / t-41 / t-42 / t-44 / t-45 / t-46 / t-47，2026-12-11 自主推进）

一条设计、七条独立验收、一次实现（分阶段）。**本批覆盖 t-40/41/42/44/45/46/47 七条**；`t-38`（I：remind 6 次 BFS，§7.5-I）**不在本批**，另行单独推进（评审 #1）。其中 **t-47 是本轮新增的边角测试项**（评审 #8），其余六条为既有台账条目，**不新增功能范围**。

#### 7.16.1 t-44（Q）`lore_ask` 命中数截断要报出来

- **现状**：`lib/mcp.js` 的 `toolAsk` 用 `hits.slice(0, ASK_MAX=8)`，当命中 >8 且输出仍 <6,000 字符时，第 9 条起**静默丢弃**：既不写 `truncated`、也没有 `total`，与工具描述「超了在 `truncated` 里报被丢条数」矛盾。
- **做法**：
  1. `lib/outcap.js` 的 `capPayload` 增加选项 `extraTruncated`（`[{field,dropped,total}]`）：把它**预先并入**内部 `truncated` 列表；**关键**：即使总长度未超预算，只要 `extraTruncated` 非空也必须输出（现在的早退分支 `if (size() <= limit) return base;` 会把它们丢掉——实现时必须让 extras 参与输出判定）；
  2. `toolAsk`：`const total = hits.length; const shown = entries.length;`，`total > shown` 时传 `extraTruncated: [{ field: 'hits', dropped: total - shown, total }]`；
  3. hint：命中被截断时追加「另有 N 条命中未列出——缩小 query 可看到更精确的结果」，用 `' 另外，'` 与索引侧 hint 连接（沿用 §7.15 的拼接规则）。
- **验收**：① 12 条命中且总长 <6,000 → `truncated` 恰含 `{field:'hits',dropped:4,total:12}`，hint 含「另外」与「缩小 query」；② ≤8 条命中 → 无 `hits` 条目、无该 hint；③ 12 条命中 + 长切片（预算也截断）→ **`{field:'hits'}` 只出现一次**（评审 #6：不合并会出现两条、`total` 打架），其 `total` 恒为**真实命中数 12**、`dropped` = 12 − 最终实际返回条数；其余字段的预算条目照常并存；④ 命中被 `ASK_MAX` 截断但内容未超预算（最容易漏的边界）→ extras 仍出现。

#### 7.16.2 t-47 补 §7.15 两条边角用例（只加测试）

> 说明：t-47 是**纯测试项**，不单独占 §7.5 余项行（余项表登记的是代码缺陷/优化）；它的台账条目与提交记录即追溯，特此注明避免查找时误以为漏行（评审 #8）。

- `axes: [null, …]` → 降级行 + 索引不可信（走「未知页降级返回」而不是 `isError`）；
- 「索引完好 + 单页 EISDIR」→ `hint === HINT.manifest`、`notice` 为短句（不含「已跳过该页内容」）。

#### 7.16.3 t-40（L）`droppedChars` 按「实际保留的正文字符数」计

- **现状**：`truncateBlock` 在代码围栏回退时用 `src.length - keep`（高估丢弃数）；`capPageContent` 汇总时用 `src.length - one.content.length`，而 `content` 里**含截断标记文本**（少报丢弃数）。方向相反、同属报数偏差。
- **做法**：`truncateBlock` 额外返回 `keptChars`（`safeSlice` 后正文长度），`droppedChars = src.length - keptChars`；`capPageContent` 汇总用各节 `keptChars` 之和；**标记文本不计入保留长度**。
- **验收**：围栏回退用例里 `droppedChars === src.length - 实际保留正文长度`（用测试内可算的期望值断言）；多节页汇总数字 = 各节 `droppedChars` 之和，**整节被丢弃的节按其全文长度计入 dropped**（评审 #11，补一条「含整节丢弃」的多节用例）；既有截断行为（哪些节被丢、marker 文本）不变。

#### 7.16.4 t-42（O）`NUMERIC_FM` 不再把 `stale` 当数字

- **现状**：`site/shell.mjs` 的 `NUMERIC_FM` 含 `stale`，`stale: true` 被 `Number('true')` 解析成 `0`；当前无人消费，属埋雷。
- **做法**：从 `NUMERIC_FM` 移除 `stale`；若 `parseFrontmatter` 有布尔解析分支则按布尔解析（`'true'`/`'false'` → `true`/`false`），没有就保持原样解析成字符串并加一行注释说明「保留原文」。
- **验收**：`stale: true` 解析结果 **不是** `0`（`true` 或 `'true'` 均可，取实现所选并断言）；其它数值字段（`layer` / `tour_step` / `atoms` / `commits`）解析行为不变。

#### 7.16.5 t-41（N）`appendMigration` 改原子写

- **现状**：`lib/migrate.js` 的 `appendMigration` 直接 `writeFileSync`；崩在写一半 → `migrations.json` 读坏 → 已记录迁移全部遗忘（多数资产另有存在性检测兜底）。
- **做法**：改 `tmp + rename` 原子写（复用 `lib/readstate.js` 同款写法：同目录 tmp 文件 `writeFileSync` 后 `renameSync`）。
- **验收**：写入后内容正确、目录内**无残留 tmp 文件**；连续两次追加幂等（同 id 不重复）；读坏时既有 `applied` 兜底行为不变。

#### 7.16.6 t-45（R）`lore_glossary` 坏词条不再静默

- **现状**：`toolGlossary` 用 `.filter(t => t && typeof t.term === 'string')` 静默丢弃坏词条，无降级行、无计数，与 manifest 侧口径不一致。
- **做法**：过滤时统计 `dropped`，非零时追加一条降级行「glossary.json 有 N 条 terms 条目结构不合规（缺字符串 term）——已跳过；跑 `lore glossary` 重新生成。」（该 CLI 动词**存在**：`lib/cli.js:353` 处理 glossary 子命令，汇报 #5 已核实）；并按 §7.15 的粒度规则给 **字段级 hint**：`hintForSources` 签名扩展为 `{ mapLevel, manifestLevel, glossaryLevel, readstateFailed }`，**拼接顺序写死**为「地图 → glossary → 页面索引 → 读态」，分隔符统一 `' 另外，'`（评审 #4/#7：与已交付实现 `eba3a8f` 一致）；新增 `HINT_FIELD.glossary`（「术语表有部分条目不合规——跑 `lore glossary` 重新生成可补齐；当前结果只是不全，不是损坏。」）。
- **验收**：`terms: [null, {term:'x',…}]` → `lore_glossary` 返回合法词条 + 降级行点名 1 条 + hint 为字段级文案（含「部分」不含「损坏的 JSON」）；全部合规 → 无降级行，且**响应不含 `hint` 键**（评审 #9：二选一钉死「不出现」）。

#### 7.16.7 t-46（S）`lore_map` 未知模块分支别吞降级行 + 轴缺 id 的键回退

- **现状**：① `toolMap` 的未知模块分支直接 `throw`，把 `takeMap` 刚收集的降级行吞掉（数据源已降级时用户只看到 `unknown module`）；② `pageItems` 在轴缺 `id` 时生成 `page:undefined/<id>` 键。
- **做法**：① `degradation.length > 0` 时不再 throw，改走降级返回（`mapSkeleton` + 该档降级行 + `HINT.map`/`HINT_FIELD.map` 按 `takeMap.level`）；数据源完好（`level === null`）时才 throw。**本条细化了 §7.8「输入错误（未知模块）→ `isError:true`」**：只有数据源完好时未知模块才算输入错误；数据源已降级时「未知」不可信，按降级返回（评审 #3，与 §7.14 对未知页的细化同款）；② `pageItems` 生成键时轴缺 id 用 `AXIS_NO_ID` 回退——**常量值是 `'（无 id 的轴）'`**（`AXIS_NO_ID`，由 t-43 修复轮引入；评审 #2/#10：写死值，测试按该子串断言，`undefined` 不可能通过）。
- **验收**：① `map.json` 有坏条目（降级行非空）且 `module` 未知 → `isError` 不出现、`degradation` 保留、hint 为地图侧；`map.json` 完好且模块未知 → 仍 `isError:true`；② 轴缺 `id` 且该轴有正常页 → 返回的 `id` 不含 `undefined`（用回退文案）。

**影响文件（汇总）**：`lib/outcap.js`、`lib/mcp.js`、`lib/migrate.js`、`site/shell.mjs` + 对应测试（`test/outcap` / `test/mcp` / `test/migrate` / `test/shell`）。

**统一约束**：① 既有降级/hint 文案**逐字不变**（除本节明确新增的）；② 每条都要有能变红的测试；③ owner 令：**不跑全量**，只跑受影响的那几个测试文件；④ **交付步骤含台账与 §7.5/§6 状态同步**（评审 #8：目标要求台账与 §7.5 一致，这一步写在设计里）——每条完成后由宿主把该行标 ✅ 并挂提交号，七条全部完成后本批结项。
### 7.17 t-38（I）remind 单次 BFS + t-48 frontmatter 解析口径统一（2026-12-11 自主推进）

#### 7.17.1 t-38（I）`remind` 每次整档读最多 6 遍全图 BFS → 2 遍

**现状（实测）**：`lib/remind.js` 的 `hopsByModule` 用累积闭包差集还原 hop：`depth = 1..REMIND_MAX_HOP(3)` × 2 个方向 = **6 次 `closureOf`**，而 `closureOf` 每次都走 `reachOf` → `adjacency(map, modules)` 重建整张邻接表（`lib/impact.js`）。数千模块的仓读一页 = 6 遍全图 BFS + 6 次邻接构建。

**设计**：
1. **现状**：`reachOf`（`lib/impact.js`）**已经**返回 `{ module, found, adj, hits: [{ module, hop }], visited }`——hop 信息本来就有，`closureOf` 只是把它压成 id 数组。所以本条**不是**去改 BFS，而是：① 把 hop 保留并提供出来；② 让 `remind` 别再用「逐层闭包差集」这种 6 遍的重算法（评审 #1）。
2. `lib/impact.js` 新增导出 `reachHops(map, moduleId, { direction, depth })`：
   - 返回 `{ found, hops: Map<id, hop>, hits: [{ module, hop }] }`，hop 是 **BFS 最小跳数**；
   - 实现 = 调用 `reachOf` 后把 `hits` 转成 `Map`（**不写第二份 BFS**）；
   - **`depth` 语义逐条写死**（评审 #3）：省略或 `null` → `Infinity`（完整闭包）；显式给值必须是**正整数**，否则**抛错**（`impact.js` 现有 `intOption` 就是这个语义）；
   - 非法 `direction` **抛错**（与 `closureOf` 同一句错误文案口径）；模块不在图里 → `found:false`、`hops` 为空 Map、`hits` 为空数组；
   - `hits` 排序固定为 `(hop 升序, module id 字典序)`（沿用 `reachOf` 的排序），`hops` 与 `hits` 必须一一对应；
   - 文档头注明「供 remind 等需要 hop 的调用方使用；`closureOf` 仍保持只回 id 的兼容面」。
3. **邻接表按 `map` 对象记忆化**（根因治理）：`lib/impact.js` 内部加一个 `WeakMap<map, adjacency>` 缓存，`reachOf` 用缓存版本——同一个 `map` 对象上无论调几次 `reachHops`，邻接表**只构建一次**（评审 #2 要的可计数证据由此产生）。
   - 为可测性额外导出两个**仅测试/诊断用**函数并注明用途：`bfsBuildCount()`（累计邻接构建次数）与 `resetBfsBuildCount()`；生产代码不得依赖它们。
4. `lib/remind.js` 的 `hopsByModule` 改为**一次** `reachHops(map, key, { direction, depth: REMIND_MAX_HOP })` 取 `hops`，两个方向共 2 次调用（原 6 次）。
5. **行为必须逐字不变**：候选集合、排序键（同层 → hop → id）、`why` 两档文案、`REMIND_*` 常量全部不变——`test/remind.test.js` 既有用例**一行不改**仍须全绿（这是本条的硬证据）。

**验收**：⓪ **可计数证据**（评审 #2）：`resetBfsBuildCount()` 后连调 3 次 `pickRelatedUnread(同一个 map)` → `bfsBuildCount() === 1`（邻接只建一次）；单次 pick 内 `reachHops` 恰好 2 次（上游 + 下游）——用「hops 结果与两次单方向调用一致」间接断言；① `grep -c "closureOf" lib/remind.js` = 0（不再按累积闭包还原 hop）；② `reachHops` 单测：最小 hop 正确（多路径取短）、`depth` 截断、非法 direction 抛错、模块缺失 `found:false`、`hits` 与 `hops` 一致；③ `test/remind.test.js` 全绿且**用例未改**；④ 窄测试只跑 `test/impact.test.js test/remind.test.js`。

#### 7.17.2 t-48 frontmatter 解析口径统一（manifest 侧不剥引号 vs 壳侧剥）

**现状（实测）**：`site/shell.mjs` 的 `parseFrontmatter` 对值做 `value.replace(/^["']|["']$/g, '')`（剥首尾各一个引号）；`lib/manifest.js` 的 `parseFrontmatter` 取值后**原样保留**。当前 assembler 写出的 frontmatter 不带引号，故暂无用户可见差异；一旦某页手写带引号的 `title:` / `summary:`，MCP 侧（manifest 投影）会带引号、壳侧不带。

**设计**：
1. **两侧统一为同一条规则**（评审 #4：现状壳侧**没有** `trim()`，所以不是「以壳为准」，而是两侧都改）：值先 `trim()`，再剥**首尾各一个** `"` 或 `'`（`value.replace(/^["']|["']$/g, '')`，与现有壳正则同款）；`site/shell.mjs` 与 `lib/manifest.js` 都按此实现；
2. `lib/manifest.js` 的 `parseFrontmatter` 补这一步；**数值字段的解析顺序不变**（先剥引号再 `Number`，与壳一致）；
3. 两处文件都加一行注释互相指认（「与 site/shell.mjs / lib/manifest.js 口径必须一致」），避免将来单边再改。

**验收**：⓪ **取证**（评审 #7）：全仓 `parseFrontmatter` 实现处**恰好两处**（`lib/manifest.js` 与 `site/shell.mjs`，`Select-String -Path lib\*.js,site\*.mjs -Pattern 'function parseFrontmatter'` 实测 2 命中）——若实现时发现第三处，必须一并列入；① 带引号的 `title: "A "B" C"` 形态（首尾各有引号）→ 两侧都得到剥壳后的同值；② 不带引号的值两侧结果不变；③ 数值字段（`layer` / `tour_step`）两侧都解析为数字；④ 补一条跨侧一致性用例（同一段 frontmatter 喂两个解析器 → `title` / `summary` 相等）；⑤ **边界也只需一致、不求「正确」**（评审 #5）：未闭合首引号（`title: "foo`）与纯引号值（`title: ""`）两侧结果**逐字相等**；⑥ 值前后带空白（`title:   spaced   `）两侧 trim 后相等；⑤ 窄测试只跑 `test/manifest.test.js test/shell.test.js`。

**影响文件**：`lib/impact.js`、`lib/remind.js`、`lib/manifest.js`、`site/shell.mjs` + `test/impact.test.js`、`test/remind.test.js`、`test/manifest.test.js`、`test/shell.test.js`。

**统一约束**：① owner 令不跑全量；② 既有行为逐字不变；③ 两个子项各自独立可验证；④ **交付步骤含台账与 §7.5 同步**（评审 #6）：t-38 完成后把 §7.5-I 标 ✅ 并挂提交号；**t-48 在 §7.5 新增一行 T**（现状 / 为什么现在做 / 台账号），与 §7.16 统一约束 ④ 同款。
### 7.18 t-49 壳侧统计项按 label 查找 + t-50 remind limit 口径对齐（2026-12-11 自主推进）

#### 7.18.1 t-49：home 统计项不再依赖数组下标

**现状（实测）**：`site/shell.mjs` 的 `buildHomeModel` 生成 `stats` 数组（`{label, value}` 顺序固定），首页/术语表链接按**下标**取数（如 `stats[3].value`）。一旦有人调整 `stats` 的顺序或增删项，链接数字会**静默显示错值**，且没有测试能发现（同文件内隐式契约）。

**做法**：新增一个按 label 取数的小助手（`statByLabel(model, label, fallback = '0')`）供链接使用；`buildHomeModel` 的 `stats` 结构**不变**（避免波及壳的渲染与既有测试）。

**验收**：① 把 `stats` 顺序人为打乱后，术语表链接数字不变（新增用例）；② label 不存在时回退 `'0'`；③ `test/shell.test.js` 全绿。

#### 7.18.2 t-50：`remind` 的非法 `limit` 与 `impact.intOption` 口径对齐

**现状（实测）**：`lib/remind.js` 的 `pickRelatedUnread` 对非法 `limit` 静默回落 `REMIND_LIMIT`（`Number.isInteger(limit) && limit > 0 ? limit : REMIND_LIMIT`），而 `lib/impact.js` 的 `intOption` 对非法值**明确抛错**（注释：静默回落＝用户以为过滤生效了其实没有）。同仓两种纪律。

**做法**：`pickRelatedUnread` 对**显式给出**的非法 `limit`（非正整数）**抛错**；`undefined`/`null` 仍用默认 `REMIND_LIMIT`（与 `intOption` 的缺省语义一致）。MCP 调用方当前**不传** `limit`，无行为变化。

**验收**：① `pickRelatedUnread({..., limit: 0})` / `limit: -1` / `limit: 1.5` 抛错；② 不传 `limit` 时行为与现在**逐字一致**（既有用例不改仍绿）；③ `test/remind.test.js` 全绿。

**影响文件**：`site/shell.mjs`、`lib/remind.js` + `test/shell.test.js`、`test/remind.test.js`。

**统一约束**：owner 令不跑全量；既有行为（除本节明确的两处）逐字不变；交付步骤含台账与 §7.5 同步（§7.5 的 U/V 两行已存在且标「在办」，交付后**改为 ✅ 并挂提交号**）。
### 7.19 DSH 原生插件（t-51）：把 lore 的六个只读工具装进宿主（2026-12-11 自主推进）

**需求（owner 原话）**：「lore应该默认原生支持dsh插件……最理想的效果就是dsh想看项目的某一个代码，除了grep等方法之外，可以直接使用lore的graph来快速检查」；经弹窗确认：**六个工具全原生**、**只读不写盘**。

> **取代声明（🔴 评审 #1，本节为 DSH 的唯一安装入口）**
> - **DSH 侧**：只有本节这一条路——Cordis 插件 + `ctx.tools.register` + 手搓 `{name, description, parameters, execute}`。**DSH 不走** `lib/hostadapter.js`。
> - **`lib/hostadapter.js`（t-29）的去留**：**保留**，但定位改为「**通用鸭式适配面**」——给非 DSH 宿主（或未来别的宿主）用，契约是 `host.tools.register` + 工具对象字段 `inputSchema`；它的 fake-host 用例继续有效。**两份不是同一机制的两种写法，而是两个宿主面**：DSH 用原生插件（字段名 `parameters`），其它宿主用 hostadapter（字段名 `inputSchema`）。
> - **§7.10 验收 7「不碰生产」**由本节覆盖：owner 已在 2026-12-11 弹窗中明确要求「做成 dsh 的插件」，安装步骤属已批准的 owner 决策；`notes/2026-12-09-lore-graph-host-wiring.md` 里「DSH 最小装配片段」改为指向本节（真机改为 Cordis 插件）。

#### 7.19.1 现状与机制（实测取证，非推测）

- DSH 插件 = 装进 `~/.dsh/profiles/desktop/node_modules/` 的 npm 包，profile `package.json` 里以 `link:<本地路径>` 引本地包（本机已有先例：`@dsh-external/dsh-thincoder-suite`）；
- 生效路径：profile `package.json` 的 `dsh.profile.bundles` 数组列出要加载的包 → `pnpm install` → DSH 重载/重启；
- 插件契约（读真实插件源码确认）：包导出 `name` / `inject`（数组，含 `"tools"`）/ `apply(ctx, config)`；工具注册为 **`ctx.tools.register(tool)`**，tool 是**手搓对象** `{ name, description, parameters(JSON Schema), async execute(args, exec) }`——真实插件**刻意不 import `@deepseek-ai/dsh-tools`**（junction 安装会被 realpath 化导致 `ERR_MODULE_NOT_FOUND`）；
- **工作区根** = `exec.agent.session.header.cwd`；真实插件注释明确**禁止**回落到 `process.cwd()`（那会把数据写到 DSH 自己的目录）。

#### 7.19.2 设计 A：把 mcp.js 的五个载荷函数抽成宿主无关层

**为什么**：`lore_page` / `lore_ask` / `lore_map` / `lore_tour` / `lore_glossary` 的业务实现现在都在 `lib/mcp.js` 里（与 stdio JSON-RPC 混在一起），插件**不能 import mcp.js**（它一被 import 就挂 readline 监听）。

**做法**：抽出 `lib/payloads.js`（宿主无关、纯读、零 stdio）：
- **依赖契约（评审 #4）**：`lib/payloads.js` **import `lib/mapload.js`**（`readJsonSource` / `takeMap` / 降级文案的唯一实现），**不复制**地图读取或降级逻辑；验收加一条 grep 断言：`takeMap` / `readJsonSource` 在全仓仍各只有 `mapload.js` 一处定义；
- 迁入：`loadManifestView`、`findPage`、`pageItems`、`NOTICE`/`FIX`/`HINT*`/`hintForSources`、以及五个工具的**载荷构建**（`mapPayload(loreDir, args)`、`tourPayload(loreDir)`、`glossaryPayload(loreDir, args)`、`pagePayload(loreDir, args)`、`askPayload(loreDir, args)`）；
- 语义不变：输入错误（未知模块/页/节、越界路径）仍**抛错**；数据源坏仍返回 `degradation`/`notice`/`truncated`；预算闸仍在 `lib/outcap.js`；
- `lib/mcp.js` 只留：readline + JSON-RPC 框架、`TOOLS` 描述、`isError` 映射，调 `lib/payloads.js`；
- **硬证据**：`test/mcp.test.js` 既有用例**一行不改**必须全绿（输出逐字不变）。

#### 7.19.3 设计 B：插件包 `plugin/dsh/`（放在 lore 仓库内，「原生支持」落地）

```
plugin/dsh/
  package.json      name=@dsh-external/dsh-lore, type=module, main=lib/index.mjs
  lib/index.mjs     Cordis 插件：name/inject/apply → 注册六个工具
  lib/tools.mjs     makeLoreTools({...})：手搓 tool 对象（可单测，注入假 ctx）
  lib/resolve.mjs   resolveRepoRoot({repoArg, agentCwd}) 纯函数
  test/*.test.mjs   假 ctx + 假 tool registry 的单测
```

> **范围决定（评审 #2，写成决定而非遗漏）**：本期（t-51）**六个**工具；`lore_context` / `lore_impact` 已于 t-52（§7.22）补齐；`lore_symbol` / `lore_tests` / `lore_docs` 仍**不在本期**——它们属「影响面 / 上下文包 / 符号反查」，与「查图」不同层，且 CLI 已可用（`context` / `impact` / `symbol` / `tests` / `docs`）；另立 **t-52** 排期。owner 若想把 `lore_context` 提到本期，一句话即可改。

**`loreRoot` 口径（§7.23.1）**：本期**不启用**——`makeLoreTools({ loreRoot })` 传入非空值只在注册期一行 warn，工作区**只认**宿主会话 `cwd` 或显式 `repo`；自动发现登记为台账 t-60。

**工具面（全部只读）**：本批六个 —— `lore_graph`（图查询，走 `lib/loregraph.js`）、`lore_map`、`lore_tour`、`lore_page`、`lore_ask`、`lore_glossary`（后五个走 `lib/payloads.js`）；**t-52 起总数为八个**（+`lore_context` / `lore_impact`，见 §7.22）。

**模块解析（评审 #3，写死）**：插件用**相对 import** 回仓根：`plugin/dsh/lib/index.mjs` → `../../../lib/payloads.js`、`../../../lib/loregraph.js`。**前置条件**：插件必须从 lore 仓库**以 `link:` 方式安装**（`node_modules/@dsh-external/dsh-lore` 指向 `G:/Code/lore/plugin/dsh`，Node 会 realpath 回来，相对路径才成立）；若将来发包到 npm 单独分发，需把 `lib/` 一并打包或改为显式 `loreRoot` 配置——**本期不做**，`G:/Code/lore` 是本机示例路径、安装时按实际路径替换。

**每个工具的执行序**：
1. 解析仓库根：显式参数 `repo`（可选，绝对或相对 cwd）→ 否则 `exec.agent.session.header.cwd`；都拿不到 → 返回**一句人话**（「无法确定当前项目目录：请传 repo=<项目根>」），**不回落 `process.cwd()`**；
2. 定位 `<repo>/.lore`；`.lore/map.json` 或 manifest 缺失 → 返回 `notice`（提示跑 `lore map` / `lore sync finalize`），**不写盘、不自动建索引**（owner 选择）；
3. 调对应载荷 → `JSON.stringify` 作为工具文本返回（已过 6000 字符预算闸，`truncated` 自带报数）。

**失败面**：插件自身错误（拿不到 lore 库、工具名冲突）→ 注册期 `console.warn` **一行**、不抛错、不阻断宿主装配；单次调用错误 → 返回错误文本（不做 `isError` 语义，因为宿主工具层自己判定）。

**测试位置决定（评审 #6 + 确认评审 #2 修正）**：插件测试放 `plugin/dsh/test/*.test.mjs`，**用显式 glob 单独跑**（`node --test "plugin/dsh/test/*.test.mjs"`——Node 24 不认目录参数，首次验收就踩了这个坑）。注意：根 `npm test`（`node --test` 无参）会**递归顺带发现**它们，这是 Node 的默认行为（不是遗漏也不是禁止）；owner 的「不跑全量」令仍然有效——插件测试按显式 glob 单独跑。它们**不进**地图 `tests[]` 边（地图抽取只认仓库既有测试目录约定）。

#### 7.19.4 设计 C：安装与回滚（生产变更，先备份）

1. 备份 `~/.dsh/profiles/desktop/package.json`（带时间戳）；
2. 依赖加 `"@dsh-external/dsh-lore": "link:G:/Code/lore/plugin/dsh"`；
3. `dsh.profile.bundles` 追加 `"@dsh-external/dsh-lore"`；
4. profile 目录 `pnpm install`；
5. 让宿主重载（bundles 的 `patchReload: live` 或重启 DSH）；
6. **回滚**：删第 2/3 步两行 → `pnpm install` → 重载；插件包本体留在 lore 仓库里，不影响未装的人。

#### 7.19.5 验收

1. **不改变既有行为**：`test/mcp.test.js`、`test/mapload.test.js`、`test/loregraph.test.js` 一行不改全绿（payloads 抽取是纯搬迁）；
2. **插件单测**：假 ctx 注册出**恰好六个**工具（t-52 后该断言已改为八个，见 §7.22 验收 5）、名字与描述齐全；**执行级**（评审 #5）：假 ctx + 假 `exec.agent.session.header.cwd` + 夹具 `.lore/` → 逐个调六个工具的 `execute({})`，断言返回文本非空且含预期形状（有 `truncated` / `notice` / `hits` 等）；再补一条「显式 `repo` 参数优先于 cwd」；只读以**写盘探针零调用为主证据**（评审 #8），grep 无 `writeFile` / `mkdir` 等为辅助；缺工作区 cwd、缺 `.lore/map.json` 两种情形各返回人话提示、不抛错；
3. **真机（owner 执行，本批交付契约+单测为准；评审 #9，口径同 §7.10 验收 7）**：安装后宿主工具列表出现 `lore_*`（t-51 六 + t-52 两 = 八个）；在**本仓**调 `lore_map` 返回本仓图（≤6000 字符、`truncated` 报数）；调 `lore_page lib/hook.js` 返回页面；调 `lore_graph` 返回图载荷；在**没有 `.lore` 的项目**调任一工具 → 返回「先跑 lore map」提示；
4. **回滚**：按 7.19.4 回滚后六个工具消失；
5. owner 令：**不跑全量**，只跑受影响测试文件。

#### 7.19.5b 影响文件与文档同步（评审 #7，沿用全文纪律）

| 文件 | 改动 |
|---|---|
| `lib/payloads.js`（新） | 从 `mcp.js` 迁出五个载荷 + 视图加载；import `lib/mapload.js` |
| `lib/mcp.js` | 变薄：只留 stdio/JSON-RPC/TOOLS/isError 映射 |
| `plugin/dsh/**`（新） | 插件包：`package.json`、`lib/index.mjs`、`lib/tools.mjs`、`lib/resolve.mjs`、`test/*.test.mjs` |
| `package.json`（lore 根） | **本期不动**：插件只以 `link:` 方式安装，**不发布 npm**；将来真要发包时再把 `plugin/` 纳入 `files`（评审 #7 把未决项拍死） |
| `docs/superpowers/notes/2026-12-09-lore-graph-host-wiring.md` | DSH 装配片段改为「指向 §7.19」，真机改为 Cordis 插件 |
| `README.md` | 新增「在 DSH 里装 lore 插件」三行安装说明 |
| `CHANGELOG.md` | 新增条目：六个只读工具 + payloads 抽取 + 安装/回滚 |
| 规格 §11 | 补「DSH 原生插件（六个只读工具）」摘要并指向 §7.19 |

#### 7.19.6 风险

| 风险 | 对策 |
|---|---|
| DSH 插件 API 形状变化 | 只用手搓 ToolDefinition + `ctx.tools.register`（本机真实插件同款）；注册失败降级一行 warn，不阻断宿主 |
| 抽取 payloads 改变 mcp 行为 | 既有 mcp 测试逐字锁；先搬后删、不重写逻辑 |
| 改 profile 破坏启动 | 先备份 package.json；只加两行；回滚步骤写死 |
| 插件读到错误仓库 | 只用 `exec.agent.session.header.cwd` + 显式 `repo` 参数；**禁回 process.cwd()** |
### 7.20 修复「写手不可用」：Windows 裸名命令必须过 cmd.exe（2026-12-11 现场 bug）

**现象**：设置页「测试写手」红字 `测试失败：写手不可用`。

**现场证据（实测）**：

1. 本机 `mcode` 装在 `G:\Software\minicode-cli\`，同时有 `mcode.ps1` 与 **`mcode.cmd`**；`dsh` 不在 PATH；
2. `spawn('mcode', ['--version'], { shell:false })` → **ENOENT**；
3. 过 cmd.exe：`mcode --version` → **0.8.2**（可用）；
4. `resolveBackendChain('auto')` → **空链**（探测 45ms 即失败）→ 上层报 `backend-unavailable`（`failures.js` 文案「写手不可用」）。

**根因**：`lib/backend.js` 的 `needsShell(bin)` 只对 `\.(cmd|bat)$` 返回 true；**裸名**（如 `mcode`，无扩展名）在 Windows 上会被判为「可直接 spawn」，而 CreateProcess 不会按 PATHEXT 解析 `.cmd` 垫片 → ENOENT。`dsh` 的 `.cmd` 场景早就踩过同一个坑（文件里注释写着），但裸名这条路没覆盖。

**修复**：`needsShell(bin, platform)` 在 `win32` 下扩成两类：
- 扩展名是 `.cmd` / `.bat`；**或**
- **没有扩展名**（裸命令名——它可能解析到 `.exe` 也可能解析到 `.cmd`，过 cmd.exe 两者都能起；`.exe` 走 shell 也无害）。
- 显式 `.exe` / 绝对路径带扩展名：保持直 spawn（现状不变）。
探测路径与执行路径**必须同一判定**：`probe()` 复用 `needsShell`；并用**假 spawn** 断言两条——裸名在 `win32` 下以 `shell:true` 调用、`mcode.exe` 以 `shell:false` 调用（评审 #5：把「核对」换成可红测试）。

**验收**：
1. 单测：`needsShell('mcode','win32') === true`、`needsShell('mcode.exe','win32') === false`、`needsShell('mcode.cmd','win32') === true`、`needsShell('mcode','linux') === false`；
2. **真机**：`resolveBackendChain('auto')` 在本机返回 `['mcode']`（不再是空链）；
3. 回归：既有 backend/probe 用例全绿；不跑全量。

**补充（2026-12-11 交付后）**：`/api/backend/probe` 接受 `backend:'auto'`（等价于不传，按已启用档探活）；诊断目录保留最近 20 个 `run-*`。两条都已落到代码与规格。

**影响文件**：`lib/backend.js`、`test/backend.test.js`（或既有 backend 测试文件）、**规格「后端 / 失败分类」节**（交付后补两句：「win32 裸名命令过 shell 解析」与「shell 模式下命令不存在 = 不可用」，保持单一真源；评审 #8）。
### 7.21 DSH 工作台看板：把 wiki 嵌进宿主主区（t-55，2026-12-11 自主推进）

**需求（owner 弹窗确认 A）**：「lore wiki 的看板，侧栏列一项 + 主区整页嵌入」——像现有「歸藏设计」那样：左栏多一个 Lore 入口，点开主区就是 wiki 页面。

> **口径修订（评审 N3）**：弹窗原话是「只读浏览、设置类操作仍在浏览器里做」；但直连 iframe 方案下拦截写操作只能靠代理，而代理会让整个 wiki 坏掉（见下方方案修订）。因此本期**嵌入态 = 与浏览器完全一致**（刷新/重试/保存都能点，打的是 lore 自己的源）；若将来确实要「只读嵌入」，那属于 Plan B（同源代理 + 路径重写）的一部分，另立票。

**机制事实（读真实插件源码取证，非推测）**：

- 客户端插件契约：`package.json` 的 `dsh.client`（`inject`/`platform`）+ 手写 CJS bundle，形如 `window.__ModuleLoader__.load({ id, factory: (require) => ({ inject, apply }) })`，零构建；参考 `@dsh-external/dsh-thincoder-suite` 与 `dsh-guizang-design`；
- 槽位：`sidebar.panellist`（侧栏列一项）+ `main`（主区面板，`key` 与 panellist 的 `id` 对应）——guizang 的注册形态实测为 `ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({name:'sidebar.panellist', id, order, label}, Icon))` 与 `ctx.slots.inject('main', () => ctx.slots.register({name:'main', key: id}, Panel))`；
- 宿主侧可注册 HTTP 前缀路由（`webServer` 服务，thincoder 用它做 `/thincoder-suite/api`）；
- lore 服务器**不发** `X-Frame-Options` / `frame-ancestors`，且本地注册表 `~/.lore/servers.json`（loreDir/port/pid）与 `repos.json`（name/loreDir）可读。

**设计**：

> **方案修订（🔴 评审 #1，取代前缀代理）**：原设计让 iframe 走宿主前缀 `/dsh-lore/wiki/<repo>/site/`，但**壳是根绝对路径的单页**（`fetch('/api/failures')`、`/api/config`、页面链接均为 `/…`）。前缀代理会让这些子请求打到宿主自己的 web 服务 → 404 → **面板只剩空骨架**。
> 因此改为 **直连 iframe**：`<iframe src="http://127.0.0.1:<该仓端口>/site/">`。wiki 本就是能独立运行的 SPA，以**它自己的源**加载时，所有 `/api/*` 与页面链接自然落到 lore 服务器，刷新/重试按钮也能正常工作。宿主侧只保留一个**极小的注册表端点**（不代理内容）。
> 代价如实声明：iframe 跨源 → 父页面**读不到**其中内容（验收需人眼 + 服务端 curl 双证据）；若 DSH web 的 CSP `frame-src` 禁止嵌入，则退回 Plan B（同源代理 + `<base>`/路径重写），Plan B 另立票、不在本期。

1. **宿主侧（`plugin/dsh/lib/panel-route.mjs`，新）**：`inject` 增加 `webServer`；只注册**一个**端点：
   - `GET /dsh-lore/repos` → 合并 `~/.lore/repos.json`（`[{name, loreDir}]`）与 `~/.lore/servers.json`（`[{loreDir, pid, port, started}]`），按 **`resolve(loreDir)` 相等**关联，返回 `[{name, loreDir, running, port, url}]`；`url = http://127.0.0.1:<port>/site/`；
   - **不注册任何内容代理**（修订后不需要）；非 GET → 405；注册表读不到 → 空数组 + 一句提示字段；



   - 未运行的仓 → `running:false, url:null`，客户端显示人话提示，并注明**在 lore 引擎目录执行**：「这个仓的 wiki 没在跑——在 lore 引擎目录执行 `node lib/serve.js start --lore <loreDir>`」；
   - **空态与故障要分开**（评审 #4）：注册表**文件不存在（ENOENT）**按空表处理、**不加告警**（`servers.json` 在从未起过服务时本就不存在）；只有**解析失败/其它 IO** 才逐注册表点名提示。端口只接受 JSON 正安全整数（字符串视为非法，评审 #5）。
   - **暴露面**（评审 #6）：本端点只回**仓名/端口**，不回任何文件内容；lore 服务器与 DSH web 均绑 `127.0.0.1`（本次会话 GUI URL 即 127.0.0.1）——如将来把宿主对局域网开放，须另行评估。
   - **写操作**（评审 #3 修订后）：iframe 内一切交互**原样可用**（刷新/重试/保存都打 lore 自己的源，不经宿主），不再有 403 静默失败；面板不隐藏按钮，行为与浏览器一致。
   - **运行中掉线**（评审 #5）：iframe 加载失败/超时（8s 未 load）→ 面板覆盖人话提示 + 「重试」按钮；服务端不参与该判定（避免假阳性）。
2. **客户端侧（`plugin/dsh/lib/client.js`，新）**：手写 CJS bundle，`inject = ['slots', 'connection']`；
   - `sidebar.panellist` 注册 `{id:'lore', order: 7, label: () => 'Lore'}`（图标用内联 SVG，不用 emoji）；
   - `main` 注册 `{name:'main', key:'lore'}` 组件：顶部一行「仓库：<select>」+「在浏览器打开」链接；主体 `<iframe src={该仓的 url} referrerpolicy="no-referrer" />`（**直连 lore 自己的源**；**无 CORS 需求**——iframe 不需要 CORS；CSP `frame-src` 是否放行见验收 7）；
   - 仓库列表来自 `/dsh-lore/repos`；默认选第一个 running 的仓；空列表显示提示。
3. **`package.json`**：加 `dsh.client = { inject: ['@deepseek-ai/dsh-client-ui-slots','@deepseek-ai/dsh-client-connection'], platform: 'web' }`，`exports` 增加 `./client`。

**影响文件**：`plugin/dsh/package.json`、`plugin/dsh/lib/index.mjs`（inject 增 webServer + 注册路由）、`plugin/dsh/lib/panel-route.mjs`（新，纯函数化以便单测）、`plugin/dsh/lib/client.js`（新）、`plugin/dsh/test/panel-route.test.mjs`（新）；**文档**：README（看板一句 + 截图说明）、CHANGELOG、规格 §11 补一句「DSH 工作台看板（只读嵌入）」。

**验收**：

1. **面板出现**：DSH 重启后侧栏出现「Lore」，点开主区加载 wiki；**服务端证据**：`curl` 该仓 `url` 返回 200 且含 `<title>`；**内容渲染由用户肉眼确认**（跨源 iframe 父页面读不到 DOM，评审 #7 已接受该限制）；
2. **切仓**：下拉列出所有已登记仓（来自 `/dsh-lore/repos`）；选中后 iframe `src` 变为**该仓自己的 url**（断言含该仓端口/名字，不残留上一仓）；「在浏览器打开」链接指向同一 url；
3. **没在跑**：未运行 server 的仓 → 主区显示人话提示（`node lib/serve.js start --lore <loreDir>`），**不白屏**；
4. **掉线恢复**：iframe 8s 未 load → 覆盖提示 + 「重试」按钮；点重试重设 src；
5. **写操作可用**（修订）：嵌入态点「刷新/重试/保存」与浏览器一致（不再 403）；验收以用户手动点一次「现在刷新」不报错为准；
6. **单测**：`panel-route` 纯函数对「repos+servers 关联命中 / 未运行 / 注册表缺失 → 空数组 / 非法方法 → 405」各一条（fake req/res，零网络）；**不引入内容代理，故无路径穿越面**；
7. **CSP 回退判定**：若宿主 web 的 CSP `frame-src` 阻止跨源嵌入（浏览器控制台报 blocked）→ 本期**判定失败并停**，另立 Plan B 票（同源代理 + 路径重写），不在本批硬改；
8. owner 令：不跑全量；只跑插件测试。

**风险与对策**：

| 风险 | 对策 |
|---|---|
| 客户端 bundle 契约变动 | 照抄本机已有插件（thincoder/guizang）的同款 wrapper；加载失败只影响面板，不影响六个工具 |
| 跨源 iframe 被 CSP 拦 | 验收 7 先判定；被拦则停并另立 Plan B（同源代理 + 路径重写），不做半吊子 |
| 暴露面 | `/dsh-lore/repos` 只回仓名/端口；lore 与 DSH 均绑 127.0.0.1；不对局域网开放 |
### 7.22 t-52 把 `lore_context` / `lore_impact` 也做成原生工具（2026-12-11 自主推进）

**需求**：owner 原话「dsh 想看项目的某一段代码，除了 grep 之外直接用 lore 的 graph 快速检查」。六个工具解决「查图 / 查页」，但「**这段代码改下去会牵动谁、它周围长什么样**」还只能开终端跑 CLI。本条补两个只读工具。

**复用（不写第二套判定）**：
- `lib/impact.js` 的 `impactOf(map, id, {depth, limit})` → `{ module, depth, found, hits:[{module,hop}], total, returned, truncated, cycles }`；
- `lib/impact.js` 的 `contextOf(map, id, {pageExists})` → `{ id, found, layer, layerName, depth, fanIn, fanOut, loc, upstream, downstream, external, page:{path,exists}, impact2:{count,sample} }`；
- 地图读取走 `lib/mapload.js`（`readJsonSource` / `takeMap`）——与 `lore_map` 同一份降级逻辑；
- 预算走 `lib/outcap.js`（6,000 字符 + `truncated` 报数）。

**设计**：

1. **`lib/payloads.js` 新增两个载荷构建**（宿主无关，MCP 与插件都能用）：
   - **未知模块的判定信号（评审 #1，写死）**：`contextOf` 返回 `found:false`（`id` 仍在）；`impactOf` 返回 `found:false`。**`found === false` 即「不在图里」**——不再靠 `layer` 为空之类间接推断；§7.2 里的 CLI 形状是文本透镜、不含 `found`，两者不冲突（§7.2 为 CLI 渲染面，载荷面以本节为准）。数据源 `level !== null` 时按降级返回，`level === null` 时**抛输入错误**（与 §7.16.7 同款）。
   - `contextPayload(loreDir, { module })`：模块不在图里 → **数据源完好时抛输入错误**（文案与 CLI 的「没找到模块」同源），数据源已降级时按 §7.16.7 的规则走降级返回；`pageExists` 由 payloads 自己注入（`assemble.pageRelFor` + 读 `<lore>/wiki/<rel>` 是否存在，**只读**，不猜测）。
   - `impactPayload(loreDir, { module, depth?, limit? })`：`depth` / `limit` 用**正整数**校验（与 `impact.js` 的 `intOption` 同口径，非法即抛错，不静默回落）；未知模块规则同上。
2. **`lib/outcap.js` 增两个形状**（保证大仓也不爆预算）：
   - **`truncated` 编码（评审 #3，写死）**：两者一律用聚合工具的**数组形状** `[{field, dropped, total}]`；整字段丢弃（`cycles` / `external`）按 `dropped = total = 该数组原长度` 记账（与 `outcap` 的 `drop` 步骤既有口径一致）。
   - `impact`：先丢 `cycles`（环单独可再查），再条目级裁 `hits`（按 hop 升序 → id）；hint「影响面被预算截断：调小 `depth` 或 `limit`」。
   - `context`：先丢 `external`，再裁 `upstream` / `downstream`——**顺序沿用 `impact.js` 邻接表返回序，payloads 不改序**（评审 #2）；测试用「同一夹具跑两次逐字节相同」+「截断后是可断言的稳定前缀」锁定确定性；hint「上下文包被截断：先看 `upstream` / `downstream` 近端」。
3. **插件侧**：`plugin/dsh/lib/tools.mjs` 增两个工具（走同一个 `runTool` 守卫与 `asText`）：`lore_context { module, repo? }`、`lore_impact { module, depth?, limit?, repo? }` → 返回 `JSON.stringify(payload)`。
4. **不做 MCP 侧扩展**（明确决定）：MCP 仍五工具，本条的交付面只在 DSH 插件；MCP 若要加，另立票（避免一次改动跨两个宿主面、评审面翻倍）。**工具面允许不同**（评审 #8）：MCP 五 / 插件八，README 与规格 §11 分别陈述，不视为回归。
5. **交付步骤含台账与文档同步**（评审 #6）：完成后 §6 增 `P7 t-52` 行、§7.19.5 验收 2 的「六个」改为「八个（含 t-52）」、README 工具清单 6→8、CHANGELOG 条目、规格 §11 摘要；台账 t-52 标完成并写证据。

**影响文件**：`lib/payloads.js`、`lib/outcap.js`、`plugin/dsh/lib/tools.mjs`、`plugin/dsh/test/*.test.mjs`（工具数与执行级用例）、**新增** `test/payloads.test.js`（夹具 `.lore/map.json`）；**文档**：README 工具清单 6→8、CHANGELOG、规格 §11、计划 §7.19.3 的「六个工具」括注（改为「六个 + t-52 增两个」）。

**验收**：
1. 插件注册出**恰好八个**工具（新增 `lore_context` / `lore_impact`），名字/描述齐全；
2. `lore_context` 对真实模块返回含 `layer` / `fanIn` / `fanOut` / `upstream` / `downstream` / `page` 的 JSON；未知模块 → 错误文本（不抛给宿主）；
3. `lore_impact` 返回 `hits` 与 `total`；`depth` 非法（0 / -1 / 1.5）→ 错误文本；大图触发预算 → `truncated` 有 `hits` 条目；
4. `test/payloads.test.js` 覆盖「命中 / 未知模块 / 数据源降级 / 预算截断」四类，且能变红；
5. **除「工具数 6→8」那一处断言外**，`test/mcp.test.js` 与插件其余用例**一行不改**仍全绿（评审 #4：唯一允许改动的断言 = §7.19.5 的「恰好六个」→「恰好八个」）；
6. **`outcap` 回归 + 新形状**（评审 #5）：`node --test test/outcap.test.js test/payloads.test.js test/mcp.test.js "plugin/dsh/test/*.test.mjs"` 全绿；新形状是**新增键**（`impact` / `context`），**不改动既有形状的步骤顺序**——既有 outcap 用例即回归；
7. **参数契约（评审 #7）**：`module` **必填**（字符串）；`depth` / `limit` 为 `integer`≥1；缺 `module`、`depth` 为 `"3"` / `null` / `0` / `-1` / `1.5` → 返回**错误文本**（不抛给宿主）；
8. **只读**（评审 #9）：两个载荷构建在夹具上运行时**写盘探针零调用**（读 `wiki/<rel>` 是否存在只读，不得建目录）；
9. **夹具来源（评审 #10）**：`test/payloads.test.js` 用 `test/fixtures/` 下的同一份地图夹具工厂（与插件测试共用形状），不各自漂移；
10. 不跑全量（owner 令）——第 6 条列出的就是本条的窄测试清单。
### 7.23 收尾两条小项：t-53 插件可诊断性 + t-58 backend 两处解析口径（2026-12-11 自主推进）

#### 7.23.1 t-53 插件两处打磨

**① `loreRoot` 形参语义（评审 #1 遗留）**：现在 `makeLoreTools({ loreRoot })` 的 `loreRoot` 只在「显式 repo 缺省 + 宿主 cwd 缺失」时兜底，而这大概率指向**另一个项目**。本期**明确不启用**：
- 签名保留 `loreRoot = null`，但**传入非空值时注册期打一行 warn**「本期忽略 loreRoot（工作区只认宿主会话 cwd 或显式 repo；自动发现留待接入）」并**不使用**它；
- 注释与 §7.19.3 口径一致；生产调用 `makeLoreTools({})` 行为不变。

**② `asText` 错误可诊断性（评审 #4 + #1 + #2 修订：结构化判定，不嗅字符串）**：
- `lib/payloads.js` 抛出的**输入错误统一打结构标签**：`err.code = 'lore-input'`（新增导出 `isInputError(e)` 判定；`mcp.js` 的 `isError` 映射照旧——它只看「是否抛错」，不受影响）；
- 插件 `asText` 分支：`isInputError(e)` → 纯错误文本（**不 warn**）；其它（意外异常/非 Error）→ 错误文本 + **恰一行** `console.warn`（含工具名与错误类型），仍然不抛给宿主；
- 错误文本加**工具名前缀**：`lore_page: 没找到页面 …`（两类都带）。**这套前缀只在插件渲染层加**，`lib/payloads.js` 的错误文案**逐字不变**——§7.22 的 payloads 断言（按消息匹配）不受影响（评审 #6 已核：测试是消息断言，不是整串等值）；
- 这样与 §7.15 的纪律一致：**分类靠结构化字段（`code`），不靠文案前缀嗅探**——不在同一仓里对两个分类问题用两套纪律。

**验收**：① 假 ctx + `loreRoot` 非空 → 一行 warn 且不切换工作区（用 cwd 的仓仍然生效）；② `lore_page` 未知页 → 文本以 `lore_page: ` 开头，且**不产生 warn**（`isInputError` 命中）；③ 意外异常（注入一个抛 `TypeError` 的依赖，无 `code` 标签）→ 返回文本带头 + `console.warn` 恰一行；④ 插件测试全绿。

#### 7.23.2 t-58 backend 两处解析口径

**① dsh 文本兜底切点（评审 #9）**：现在用首个 `{` 作 JSON 切点；reasoning/日志里先出现 `{` 会从半截推理开始切 → `schema-invalid`（structural 首次即停）。
- 标记集合**写死为唯一一个** `'=== summary'`（代码现状即此，评审 #4 要求点名集合）：优先从该标记处切；**完全没有该标记时**才退回首个 `{`；**有标记但正文解析失败时不再退回 `{`**（保持从标记处切，让 `lib/write.js` 的结构校验按 structural 报错，避免用半截推理掩盖问题）。

**② `modelReplacement` 对象形态（评审 #10）**：对象形态时 `actualModel` 退回 `json.model`，可能取到非替换值。
- 改为**显式 typeof 链**（评审 #3：`??` 字面量会在两键都缺时返回对象自身，与「都不是字符串则回退旧逻辑」自相矛盾）：
  `typeof replacement.modelId === 'string' ? replacement.modelId : typeof replacement.to === 'string' ? replacement.to : <旧逻辑>`；与 `lib/write.js` 的 `modelIdentity` 口径对齐。

**验收**：① 造一段「reasoning 里先有 `{`、正文块标记更靠后」的 dsh stdout → 解析出的四段正确（现有实现会红的用例）；② 无块标记时退回 `{` 的行为不变（既有用例保住）；③ `modelReplacement` 为对象（`{modelId:'x'}` / `{to:'y'}`）时 `actualModel` 为对应值；**`{}` / `{foo:1}` 这类无字符串键的对象 → 回退旧逻辑**（不得把对象本身当模型名）；④ `test/backend.test.js` 全绿。

**延期登记（评审 #7）**：自动发现仓库（`loreRoot` 真正启用）登记为台账 **t-60**，不在本期。

**影响文件**：`plugin/dsh/lib/tools.mjs`、`plugin/dsh/lib/index.mjs`（warn）、`plugin/dsh/test/*.test.mjs`、`lib/backend.js`、`test/backend.test.js`。**文档**：§7.19.3 一格（loreRoot 口径）+ CHANGELOG 一行。

**统一约束**：owner 令不跑全量；既有行为除本节明确处逐字不变；两条各自有用例。
### 7.24 修复：插件根本没被装进宿主组合（2026-12-12 真机发现）

**现象**：DSH 重启后，工具列表没有 `lore_*`，侧栏也没有「Lore」。

**根因（读本机现有插件取证）**：DSH profile 的合成逻辑是「按 `dsh.profile.bundles` 里每个包**各自的 `cordis.patch.yml`** 装配」——本机四个能工作的插件（`dsh-guizang-design` / `dsh-task-status` / `dsh-navbar` / `thincoder-suite`）**都有**：
1. 一个 `cordis.patch.yml`，内容就是 `- insert:` 一个 `{id, name}` 条目；
2. `package.json` 的 `dsh.bundle.patch` 指向它，并在 `exports` 里导出 `./cordis.patch.yml`。
我们的包**两样都没有** → profile 里只有依赖被装上，**组合里没有这个插件**，于是 apply 从未执行（工具零、路由零、客户端 bundle 零）。

**修复**：
1. 新增 `plugin/dsh/cordis.patch.yml`：`- insert:` / `- id: lore` / `name: '@dsh-external/dsh-lore'`（照最小样例，一字不多）。
2. `plugin/dsh/package.json`：`dsh.bundle = { patch: './cordis.patch.yml' }`；`exports` 增 `"./cordis.patch.yml": "./cordis.patch.yml"`。
3. 客户端 `dsh.client.inject` **对齐已验证的最小路径**（guizang 用 `[]` 也能注册槽位）：保留现有两个 inject 若它们可解析，否则改 `[]`——实现时以「宿主管家能加载」为准，并在报告里写明选了哪个。
4. 不动六个/八个工具与面板逻辑（它们在假 ctx 下已验证）。

**验收**：
1. `node -e` 读 profile 的 `package.json`：`dsh.profile.bundles` 含本包 + 包内 `dsh.bundle.patch` 指向的文件存在；
2. 重新 `pnpm install` 后 `node_modules/@dsh-external/dsh-lore/cordis.patch.yml` 可见（link 生效）；
3. **真机（owner）**：重启 DSH → 工具列表出现 `lore_*`、侧栏出现「Lore」；
4. 插件单测仍全绿（本次不改逻辑）。

**影响文件**：`plugin/dsh/cordis.patch.yml`（新）、`plugin/dsh/package.json`。
### 7.25 t-63 插件托管 wiki 生命周期：面板自动启动（2026-12-12 真机需求）

**需求（owner 原话）**：「不行啊，为什么不能 dsh 里可以默认启动啊？」——面板打开时若该仓 wiki 没在跑，**插件自动把它启动起来**，而不是让用户去终端敲命令。

**真机事实**：① 面板与 `/dsh-lore/repos` 路由已工作（截图里仓库下拉与「未运行」提示都来自插件）；② `lib/serve.js` 虽以 `detached+unref` 起子进程，但 DSH 重启仍把整棵进程树带走（Windows 上宿主 job object 会杀子进程），所以「每次都要手动起」必然复发；③ 工具面在**会话创建时**绑定，本会话（早于插件安装）看不到 `lore_*` 属预期，新会话才有。

**设计**：

1. **宿主侧新增 `POST /dsh-lore/start`**（`plugin/dsh/lib/panel-route.mjs` + `lib/index.mjs`）：
   - 入参 `{ repo }`：必须**精确命中** `~/.lore/repos.json` 的仓名（不接任意路径）；
   - 已在跑（`servers.json` 有存活 pid + 端口通）→ 直接 `{running:true, url}`；
   - 未在跑 → `spawn(process.execPath, [<引擎根>/lib/serve.js, 'start', '--lore', <loreDir>], {detached:true, stdio:'ignore', windowsHide:true})` 后 `unref()`；**引擎根来自插件自身文件位置**（`../../../`），绝不接用户输入；
   - **单飞**：同一仓并发的启动请求合并成一个（Map<repo, Promise>），避免点两下起两个服务；
   - 有界等待：轮询 `servers.json` 该 `loreDir` 的 `{pid,port}` 且端口可连，**≤10s**；超时返回人话错误（含 stderr 尾巴/「看 `.lore/.state` 日志」）；
   - **绝不 kill** 任何进程；失败不改注册表。
2. **面板（`lib/client.js`）**：
   - 选中仓后若 `running:false` → 自动 `POST /dsh-lore/start`，UI 显示「正在启动 wiki…」，成功后重设 iframe `src`；失败显示错误文本 + 「重试」；
   - 保留「刷新状态」「在浏览器打开」；启动中禁止重复点击（按钮 disabled）；
   - 若该仓在跑但 iframe 8s 未 load → 显示「启动可能失败」+ 重试（复用现有掉线处理）。
3. **工具面不变**（只读，不因工具调用偷偷起服务）——启动只发生在面板打开/切仓，属用户可见动作。

**影响文件**：`plugin/dsh/lib/panel-route.mjs`、`plugin/dsh/lib/index.mjs`、`plugin/dsh/lib/client.js`、`plugin/dsh/test/*.test.mjs`。

**验收**：
1. 单测（不真起进程，注入 `spawnFn`/`probePort`）：未运行 → 恰好 spawn 一次且参数含 `serve.js start --lore <loreDir>`；并发两次 → 仍只 spawn 一次；已在跑 → 零 spawn；仓名不在注册表 → 400 且零 spawn；超时 → 错误文本且不抛；
2. 面板：未运行仓 → 自动启动 → iframe 显示 wiki（真机 owner 确认）；
3. `node --test "plugin/dsh/test/*.test.mjs"` 全绿；
4. 既有只读工具行为不变（不因本条改动而写盘/起进程）。

**风险**：插件会 spawn 进程——对策：只允许注册表内的仓、引擎根写死来自插件位置、单飞 + 10s 超时、绝不 kill、失败不写注册表。
### 7.26 t-65 看板体验三项：外观不丢、默认进主页、写手下拉（2026-12-12 owner 实测反馈）

**owner 原话**：①「每次重新点进去 Lore，就重置了外观配置，这个不能固定保留吗？」②「不能每次默认进主页么（不同项目的导览页）」③「选 mcode 和 dsh，写模型应该可以下拉选中以及下拉选 effort，不需要人手动填」。

**根因（实测定位）**：
- **外观丢**：DSH GUI 端口每次重启都变（本会话实测 `52856 → 63525 → 60401`）。Chromium 的**第三方存储分区**按顶层站点切分，iframe（lore 的源）在 DSH 页面里是第三方上下文；顶层端口一变 → 分区键变 → localStorage 里的 `lore-atlas-prefs` 读不到 → 主题回默认。**只固定 lore 端口不能解决**。
- **端口还会漂**：`servers.json` 里同一仓存在**两条记录**（`.lore` 与 `G:\Code\lore\.lore`），`serve.js` 的 `findPort` 每次挑新端口；这加剧了上面的问题，也会起重复服务。
- **进主页**：壳支持 hash 路由（`currentHash()` 默认 `home`），但面板 iframe 只给 `/site/`，落到哪由壳内部状态决定。
- **下拉数据源已具备**：`mcode provider list --json` 实测返回 `providers[].models[{modelId,displayName}]`（本机 5 个模型），`--effort` 是自由值。

**设计**：

1. **外观持久化到服务端（主修复）**：
   - 新增 `GET /api/prefs` / `PUT /api/prefs`：写 `<lore>/.state/prefs.json`（`{theme, accent, updatedAt}`；**不进 git**）；只接受白名单键与白名单值（theme: dark/light/sepia；accent: 既有枚举），非法值 400；
   - 壳启动顺序改为 **URL 参数 > 服务端 prefs > localStorage > 默认**，且用户改主题时**同时写 localStorage 与 `PUT /api/prefs`**（失败静默，不挡交互）。
2. **端口稳定 + 登记去重**：
   - `serve.js` 起服务时读 `<lore>/.state/serve.port`：能绑就复用（origin 稳定），被占则顺延并把新端口写回；
   - 注册表写入前按 `resolve(loreDir)` 去重（清掉历史相对路径重复条目），同一仓只留一条。
3. **面板默认进主页 + 记住所选仓**：iframe `src = <url>#home`；面板把「上次选的仓」存**DSH 侧 localStorage**（顶层同源，不受分区影响），下次打开直接选中它。
4. **写手下拉（设置页）**：
   - 新增 `GET /api/writer/options`：执行白名单命令 `mcode provider list --json`（5s 超时、失败降级空列表、结果缓存 60s），返回 `{models:[{value:'<providerId>/<modelId>', label:'<displayName>'}], efforts:['off','low','medium','high','max'], source:'mcode'}`；**不接任何用户输入**；
   - 壳把「模型」「思考强度」从文本框改为 `<select>`：模型选项来自上面端点 + 末尾「自定义…」（选中后显示输入框）；effort 同样；**保存仍写 `sync.json` 的同名字段**，不新增配置键；
   - 端点不可用（mcode 缺失/超时）→ 保持现有文本框行为（降级不报错）。

**影响文件**：`lib/serve.js`、`lib/registry.js`、`server.js`、`site/shell.mjs`、`site/index.html`（启动顺序）、`plugin/dsh/lib/client.js`（`#home` + 记住仓）+ 对应测试。

**验收**：
1. 外观：改主题 → `PUT /api/prefs` 落地 `.state/prefs.json` → **重建 iframe（换端口/换顶层站点）后仍是该主题**（服务端读回，不依赖 localStorage）；
2. 端口：连续两次 `serve start` 复用同一端口；`servers.json` 同一仓只剩一条；
3. 主页：面板打开即 `#home`（URL 断言）；切换仓后仍 `#home`；
4. 下拉：`GET /api/writer/options` 实测返回本机 5 个模型（`providerId/modelId`）；设置页模型/effort 是 `<select>`，选「自定义…」仍可手填；端点失败时回退文本框；
5. 既有测试全绿（shell/serve/server 相关窄测试）；不跑全量。
### 7.27 t-66 插件自检端点（真机工具缺失的取证口）

**现象**：新会话里**仍然没有** `lore_*` 工具（owner 实测 + 引用会话复现）；但侧栏「Lore」面板与 `/dsh-lore/repos` 端点都在工作 → 说明宿主 `apply` 跑过了、`webServer` 路线通，**只有工具注册这条线失败**（我们的逐工具 `try/catch` 把异常吞成一行 console.warn，宿主日志又读不到）。

**设计**：新增 `GET /dsh-lore/selfcheck`（与 `/dsh-lore/repos` 同源同前缀），返回：
- `appliedAt` / `applyCount`（apply 是否真的跑过、跑了几次）；
- `tools`：每个工具一条 `{name, ok, error}`（注册成功与**异常原文**都记下来）；
- `toolsService`：`{present, registerType}`（`typeof ctx.tools.register`，以及 `ctx.tools` 是否可枚举）；
- `routes`：已注册的路径清单；
- `plugin`：包名/版本/入口文件绝对路径；
- `warnings`：本进程内本插件发出的 warn 文案（环形缓冲，最近 20 条）。

**为什么这样能定性**：① 若 `toolsService.present === false` → 宿主根本没给工具面（inject 语义/服务名不对）；② 若 `tools` 里每条都有 `error` → 是注册调用被宿主拒绝（形状/权限）；③ 若每条 `ok:true` 而新会话仍看不到 → 问题在宿主「工具→会话」的可见性策略，不是我们的注册。

**影响文件**：`plugin/dsh/lib/index.mjs`、`plugin/dsh/lib/panel-route.mjs`（自检载荷构建，纯函数化）、`plugin/dsh/test/*.test.mjs`。

**验收**：① 假 ctx 单测：工具全成功 → `tools` 全 ok；某工具 register 抛错 → 该条 `ok:false` 且带原文，其余仍 ok；`ctx.tools` 缺失 → `toolsService.present:false`；② 真机：重启后 `curl http://<dsh>/dsh-lore/selfcheck` 能读到以上字段。
### 7.28 t-67 插件自报名必须等于 cordis patch 的 id（真机零工具的**首要嫌疑**）

**证据**：`plugin/dsh/lib/index.mjs` 的 `export const name = 'dsh-lore'`，而 `plugin/dsh/cordis.patch.yml` 里写的是 `- id: lore`。对照本机**能正常注册工具**的插件：`thincoder-suite` 的 patch `id: thincoder-suite` 与其导出 `name = "thincoder-suite"` **完全一致**；`guizang-design` 同样一致。

**为什么这会导致工具缺失**：Cordis 以 patch 里的 `id` 作为插件实例身份；模块自报 `name` 与实例 id 不一致时，宿主按 id 记录的装配结果与模块自我标识对不上——工具/listener 归属到 id `lore`，而模块声称自己叫 `dsh-lore`，宿主侧「按插件名聚合工具」的那一步就查不到。面板与路由不受影响（它们注册在宿主服务上、不按插件名聚合），与真机现象（**面板在、工具无**）完全吻合。

**设计**：把 `export const name` 改为 **`'lore'`**（与 patch id 一致），并加一条测试：解析 `cordis.patch.yml` 的 `id`，断言 `name === id`（防止再次漂移）。

> **状态（2026-12-12）**：已修 —— `export const name = 'lore'`，新增防漂移断言，插件单测 91/91。上面引用的 `'dsh-lore'` 是修复前状态，保留作为证据。

**验收**：① 单测断言 `name === patch id`（能红：改回 `dsh-lore` 即失败）；② 重启后 `/dsh-lore/selfcheck` 的 `tools` 全 `ok:true`；③ 新会话出现八个 `lore_*` 工具。
### 7.29 t-68 工具必须声明 `output { schema, render }`（真机零工具的**确证根因**）

**取证（自检端点返回的宿主原文，逐字）**：

```
tool "lore_graph" must declare output { schema, render, presentationMeta? }
…（八个工具同一条错误）…
toolsService: { present: true, registerType: "function" }
routes: ["/dsh-lore/repos", "/dsh-lore/start", "/dsh-lore/selfcheck"]
```

结论：宿主**工具面存在**、端点全部注册成功、`apply` 只跑了一次——**唯一**失败点是每个工具的 `ctx.tools.register` 都抛「必须声明 output」。我们的工具对象只有 `{name, description, parameters, execute}`，宿主契约要求再加：

```js
output: {
  schema: { type: 'string' },              // 我们 execute 返回 JSON 字符串
  render: (_args, result) => [{ type: 'text', text: String(result) }],
}
```

（同形状可在 `@deepseek-ai/dsh-tool-subagent` 的 `defineTool({... output: { schema, render } })` 里对照。）

**设计**：`plugin/dsh/lib/tools.mjs` 的 `defineTool` 包装统一补 `output`（**一处**，不给八个工具各写一遍）：`schema: {type:'string'}`、`render` 返回单条 text——与 execute 返回值一致。**既有参数形状与执行逻辑一律不动**。

**防漂移**：新增断言——每个工具对象都有 `output.schema` 与 `output.render`（函数），且 `output.render(null, 'x')` 返回 `[{type:'text', text:'x'}]`。这样下次谁删掉 output，测试立刻红。

**影响文件**：`plugin/dsh/lib/tools.mjs`、`plugin/dsh/test/*.test.mjs`。

**验收**：① 插件单测全绿且新断言覆盖八个工具；② 重启 DSH 后 `/dsh-lore/selfcheck` 的 `tools` 全部 `ok:true`；③ 新会话出现八个 `lore_*` 工具。

> **状态（2026-12-12 真机）**：三条全中 —— selfcheck 八工具 `ok:true`；本会话工具表出现八个 `lore_*` 并实际调用成功（`lore_context` 返回 layer/fanIn/upstream/page，`lore_map` 返回上下游）。
### 7.30 t-69 地图永不过期：提交即刷新 + 插件侧兜底（owner 裁决：两个都要）

**现象（2026-12-12 真机）**：`lore_map {module:'lib/remind.js'}` 返回 `unknown module`，因为 `lib/remind.js` 是后加的文件，而 `.lore/map.json` 停在旧版本（49 模块）；手动 `node lib/cli.js map` 后变 56 模块 / 146 边，同一调用立刻返回 upstream/downstream。根因：**仓库没有装 post-commit hook**，地图不随提交更新。

**可用的判新旧依据（实测）**：`map.json` 顶层有 `generated: { at, sha, extractor, cache }`，其中 `sha` 就是生成时的 HEAD 提交号（当前 `b135a65`）。因此「地图是否过期」= `generated.sha !== 当前 HEAD`，判定是**常数成本**，不需要扫描源码 mtime。

**设计 A —— 提交即刷新（hook）**
- 注入点：`lib/hook.js`（post-commit 运行体，`.git/hooks/post-commit` 只是壳，由 `lib/migrate.js` 的 `alignHookStub` 对齐）。在既有「捕获 commit 原子」之后追加一步 **刷新地图**：直接调用引擎的确定性抽取器写 `.lore/map.json`（**不走 AI、不上网**）。
- 语义：**best-effort**——刷新失败只打一行警告，绝不阻断提交、不改退出码；`LORE_NO_MAP_HOOK=1` 可关（CI/大仓可选）。
- 已经装了旧 hook 的仓库：`alignHookStub` 的期望态比对会自动把壳更新到新版本（既有对齐机制，不新增迁移）。

**设计 B —— 插件侧兜底（工具调用前）**
- `plugin/dsh/lib/tools.mjs` 在构建 payload 之前做一次**带缓存的过期检查**：`git rev-parse HEAD`（≤10ms）与 `map.generated.sha` 比对；结果缓存 5 秒，避免每工具调用都起子进程。
- 判定过期 → **单飞**（并发调用只跑一次）执行引擎的地图重建（`node <引擎根>/lib/cli.js map`，10 秒超时），成功则本次调用用新地图；失败/超时则**照常返回旧地图**（绝不因为刷新失败让工具报错）。
- 与 A 的关系：A 保证「提交后就新」，B 兜「钩子没装/别的机器/钩子失败」。两条都开时 B 几乎不会触发（sha 相同），成本为零。

**影响文件**：`lib/hook.js`、`lib/migrate.js`（若需带开关文案）、`plugin/dsh/lib/tools.mjs`、`plugin/dsh/lib/index.mjs`（注入引擎根/子进程能力，如尚未注入）+ 对应测试（`test/hook.test.js`、`plugin/dsh/test/*.test.mjs`）。**不动 docs 之外的既有语义**。

**验收**
1. A：在测试仓里提交一次 → hook 跑完 `.lore/map.json` 的 `generated.sha` 等于新 HEAD；刷新失败（注入抛错的假抽取器）→ 退出码仍 0 且只多一行警告；`LORE_NO_MAP_HOOK=1` → 不刷新。
2. B：插件单测三态——sha 相同 → **零**子进程；sha 不同 → 恰好一次重建并返回新数据；重建失败 → 返回旧数据且不抛错。
3. 真机：本仓库装/更新 hook 后提交一次，`generated.sha` 跟随 HEAD；新会话 `lore_map{module:'lib/remind.js'}` 直接命中（无需人工重建）。

> **字段语义（2026-12-12 评审 #2 收口）**：`lore_map` 单模块返回的 `why` **语义不变**（仅表示「路线里的那一步说明」，不在路线里时仍为 `null`）；「为什么不在路线里」放独立字段 `routeNote`，入口分与理由放 `entryScore` / `reasons`。只读 `why` 的调用方行为不受影响。
### 7.31 t-70 让「05 入口与约定」有实料（现在只输出三行占位）

**现象（2026-12-12 真机，新会话回报）**：`lore_page lib/backend.js section="05"` 返回的全文只有三行——`源文件` / `解析：已抽取（js）` / `未解析的引用：无`。而该文件实际有 **568 行 / 19 个顶层 export / 30+ 符号**，读这一节拿不到任何「入口与约定」的信息。

**根因（实测 `lib/assemble.js:105-121` 的 `entriesSection`）**：这一节只拼接 `sources` / `extracted` / `unresolved` 三个字段，**没有消费地图里已有的实料**。而 `map.json` 的模块记录里早就有：`exports[]`、`defaultExport`、`symbols[{name,kind}]`、`external[]`、`entryScore`、`reasons[]`（实测键：`id,sources,loc,extracted,language,symbols,exports,defaultExport,imports,calls,layer,layerName,depth,fanIn,fanOut,upstream,downstream,external,entryScore,reasons`）。

**设计：05 改为确定性拼装（零 AI、零新增抽取）**
1. **对外出口**：列出 `exports`（稳定排序，最多 12 个，超出写「…共 N 个」），`defaultExport` 单独一行；无出口时写 **「无对外出口（模块靠副作用工作）」**，不留空白。
2. **入口分**：`entryScore` 有值时给出分数与 `reasons`（最多 5 条）——这正是「为什么从这里读起」的依据。
3. **符号规模**：按 `kind` 分组计数，例如「函数 33 · 常量 9 · 类 3 · 共 45 个符号」。
4. **外部依赖**：`external[]` 清单（最多 10 个，超出写总数）。
5. **未解析引用**：维持现状（逐条列出，不静默丢弃）。
6. 全部有界：任何列表都带「共 N 个」兜底，避免大模块把页面撑爆。

**顺带修一处同类稀疏**：`lore_map {module}` 的返回里 `why` 常为 `null`（那是路线说明字段）。当模块不在路线里但有 `reasons`/`entryScore` 时，返回应给出这些理由，而不是一个 `null` 让人猜。

**影响文件**：`lib/assemble.js`、`lib/payloads.js`（lore_map 单模块返回补 `entryScore`/`reasons`）、`test/assemble.test.js`、`test/payloads*.test.js`（或现有对应测试）。**不新增抽取逻辑、不改地图格式**。

**验收**
1. `node lib/cli.js page lib/backend.js --section 05`（或等价调用）输出含：对外出口（12 个 + 共 19 个）、入口分或符号规模、外部依赖、未解析引用；**不再是三行**。
2. 单测：① exports 排序稳定且截断带总数；② 空 exports → 明确写「无对外出口（模块靠副作用工作）」；③ 无 entryScore → 该行不出现（不写 `null`）；④ 未解析引用仍逐条。
3. `lore_map {module:'lib/remind.js'}` 的 `why` 不再是裸 `null` 且有 reasons 时改为理由行（或明确写「不在路线里」）。
4. 明确写出「没有跑全量」。
### 7.32 t-72 插件自动寻仓 + 面板仓库管理 + 面板写页控制（owner 2026-12-12 裁决：三项都做）

**背景（实测）**：① 工具寻仓只有「会话 cwd 往上找 `.lore`」与「显式 `repo` 参数」两条路，会话不在仓库目录时八个工具全部报「找不到仓库」，而 `~/.lore/repos.json` 里其实已登记三个仓；`loreRoot` 目前**显式禁用**（只打一行 warn，见 §7.23.1）。② 面板只能「选仓 + 启动 wiki」，加仓要跑 `node lib/init.js <路径>`，重写要进 wiki 页点「改这一页」再命令行跑 sync。

#### A. t-60 自动寻仓链（含可操作的错误）

解析顺序（后者只在前者全落空时使用）：
1. 工具参数 `repo`（现状不变：非法/不存在仍是既有三种错误文案）；
2. 会话 cwd 向上找 `.lore`（现状不变）；
3. **cwd 落在某个已登记仓目录内** → 取**最长前缀**匹配那一仓（避免嵌套仓误判）；
4. 配置 `loreRoot`（现在启用）：值是目录时，若其下含 `.lore` 直接用，否则在该目录下按一层子目录找 `.lore`；值是 `.lore` 路径时直接用；
5. 全落空 → 错误文案**列出已登记仓**（最多 8 条，含名字），并提示可传 `repo` 或先 `init`。

约束：注册表坏 JSON / 不存在 → 当作空表（不抛错）；第 3/4 步命中后仍在返回里带 `resolvedBy`（`arg|updir|registry|loreRoot`），便于诊断。

#### B. 面板仓库管理（新增端点 + 面板控件）

| 端点 | 语义 | 安全边界 |
|---|---|---|
| `POST /dsh-lore/repos/add` `{path}` | 校验绝对路径存在 → 若已含 `.lore` 只做登记；否则执行 `node <引擎根>/lib/init.js <path>`（60s 超时）后重读注册表 | **只写 `.lore/` 与注册表 + 装 post-commit 钩子**（init 既有行为）；不覆盖已有 config.yml；返回 `{ok, loreDir, hook, discovered}` |
| `POST /dsh-lore/repos/remove` `{loreDir}` | 从 `~/.lore/repos.json` 摘掉该条（按 `resolve` 精确匹配） | **绝不删仓库文件**；返回 `{ok, removed}`；不在册 → 400 |
| `GET /dsh-lore/repos` | 现状（含 running/port/url） | 只读 |

面板：仓库下拉旁加「＋ 加仓」（输入路径 + 确认）、每条仓旁「移除登记」（二次确认文案写明「不会删文件」）。所有写操作**必须点击触发**，无自动扫描。

#### C. 面板写页控制（新增端点 + 面板控件）

| 端点 | 语义 | 说明 |
|---|---|---|
| `GET /dsh-lore/sync/plan?repo=` | spawn `node <引擎根>/lib/sync.js plan <loreDir>`（15s 超时）→ 原样返回 JSON（stale 清单与原因） | 零 AI |
| `POST /dsh-lore/sync/rewrite` `{repo, page, instruction?}` | 代理到该仓 server 的 `POST /api/sync/rewrite-requests` | 仓 server 未运行 → 400 并提示先启动 |
| `POST /dsh-lore/sync/run` `{repo, mode:'plan'|'write'|'finalize', confirm?}` | `plan/finalize` 同步跑（零 AI）；`write` **必须 `confirm:true`**，先跑 plan 得到将重写页数并随返回值给出，然后**单飞后台**执行 `node lib/sync.js write <loreDir>`，日志落 `<lore>/.state/sync-run.log` | 写手会花钱：无 `confirm:true` 一律 400，**绝不默认开跑** |
| `GET /dsh-lore/sync/run/status?repo=` | `{running, pid, tail, startedAt}` | 轮询用 |

面板：显示 stale 清单（页 + 原因）、每页「排队改写（可填要求）」、底部「跑写手（N 页）」——点开先展示 plan 结果与页数，二次确认后才发 `confirm:true`。

#### 影响文件
`plugin/dsh/lib/tools.mjs`（寻仓链 + 错误文案 + `resolvedBy`）、`plugin/dsh/lib/index.mjs`（启用 `loreRoot`）、`plugin/dsh/lib/panel-route.mjs`（新端点 + 单飞/超时/日志）、`plugin/dsh/lib/client.js`（面板控件）、`plugin/dsh/test/*.test.mjs`。

#### 验收
1. **寻仓**：cwd 在非仓库目录 → 报错列出已登记仓；cwd 在某仓子目录 → 自动命中（`resolvedBy:'registry'`）；`loreRoot` 指向仓目录 → 命中（`resolvedBy:'loreRoot'`）；注册表坏 JSON → 当空表不抛错。
2. **仓库管理**：`repos/add` 对临时目录执行后注册表出现该条、`.lore/config.yml` 生成、钩子已装；重复 add 幂等；`repos/remove` 只摘登记（`.lore/` 仍在）。
3. **写页控制**：`sync/plan` 返回 stale 清单；`rewrite` 排队后该页在 plan 里变 `user-requested`；`sync/run write` 无 `confirm` → 400 且零子进程；带 `confirm` → 恰好一次单飞、status 可读。
4. 全部窄测试；报告写明「没有跑全量」。
### 7.33 t-73 §7.32 评审整改（advisor-dsh-4b7edc47a8d148ed，VERDICT PASS：0 🔴 / 5 🟡 / 7 🔵）

**已按严重度逐条整改**（全部落在 `plugin/dsh` 与 `lib/payloads.js` 的导出上）：

| # | 级别 | 事实 | 整改 |
|---|---|---|---|
| 1 | 🟡 | 寻仓第②档只查 `cwd/.lore`、未逐级向上，与 §7.32-A 第 2 条「向上找」矛盾（注释还声称逐条对齐） | 实现逐级向上；删掉错误表述；补「cwd 在子目录 → 向上命中」用例 |
| 2 | 🟡 | 面板加仓 15s 超时 < 服务端 init 60s → 面板报超时但实际稍后成功 | add 单独 60s+ 超时；超时文案说明「init 可能仍在后台」 |
| 3 | 🟡 | `GET /dsh-lore/sync/plan` 会 spawn 却无同源闸（本机任意网页简单 GET 可反复触发） | 加 `isSameOriginRequest` + 同仓 15s 单飞缓存 |
| 4 | 🟡 | write 单飞有时间窗（先 await plan 后占位）→ 并发各自 spawn 且互截日志 | 占位提前到 await plan 之前，失败清除 |
| 5 | 🟡 | `withResolvedBy` 固定按 6000 判，`lore_page` 预算 20000 → 6k–20k 页面白丢诊断字段 | 导出 `PAGE_LIMIT`，按各工具预算判定 |
| 6 | 🔵 | stdout 逐块 `String()` 解码，中文跨 chunk 乱码 → plan JSON 解析失败 | `setEncoding('utf8')` |
| 7 | 🔵 | stdout 只留最后 64 KiB 且截断不告警 → 大仓 plan 静默变 502 | 提高上限/改取计数；截断时文案明说 |
| 8 | 🔵 | `startSyncWrite` spawn 抛错时日志 fd 泄漏 | try/catch 内先 closeLog |
| 9 | 🔵 | 写手跑完面板不刷新 stale 清单 | `done` 补一次 loadPlan |
| 10 | 🔵 | `defaultReposPath`/`defaultServersPath` 第三份实现 | 复用 `lib/repos.js` / `lib/registry.js` 导出 |
| 11 | 🔵 | 注册表 `writeFileSync` 非原子，崩一半会写坏 `~/.lore/repos.json` | tmp+rename |
| 12 | 🔵 | 第⑤档文案在「有登记但 .lore 已删」时也说「还没登记任何仓」 | 区分「没登记」与「登记已失效」 |

**验收**：插件窄测试全绿且上述至少 10 条有对应用例名；#7/#8 若仅代码改动需在交付报告里说明理由。

> **真机回归（2026-12-12，重启后 curl 立即暴露）**：`GET /dsh-lore/repos` 返回 `{"repos":[],"note":"看板端点异常：defaultServersPath is not defined"}` —— 第 10 条整改时把 helper 换成引擎导出的同时，只写了一个 **re-export**（`export { registryPath as defaultServersPath }`），而 re-export **不产生本地绑定**，文件内 `defaultServersPath(...)` 四处调用在运行时抛 `ReferenceError`。单测全注入路径所以全绿。
>
> **修复**：`import { registryPath } from '../../../lib/registry.js'` + 本地 `const defaultServersPath = registryPath;`（导出面不变），并补一条「用**真实默认路径**（USERPROFILE 指临时目录）调用 repos 路由」的用例——它会在回归时立刻红。提交 `75f2de7`，插件 135/135。
>
> **验证方式（不依赖重启）**：在 node 里直接 import `panel-route.mjs`，用真实默认路径调用 handler —— 返回 3 条仓与正确 running 状态；再把 handler 挂到临时 HTTP 服务上做 add→幂等 add→remove：注册表 4→4→3、`.lore/config.yml` 生成、`discovered:["lib"]`、**移除后 `.lore` 与源文件都还在**、跨源 Origin 被 400 拒绝。
### 7.34 t-74 面板「加仓」改用宿主原生目录选择器（owner：应该能打开资源管理器选目录）

**背景（实测）**：面板「＋ 加仓」目前只有一个文本框，要手打绝对路径。owner 明确要求「能直接从工作区或者打开资源管理器窗口选中文件目录」。

**可行性（已取证）**：宿主客户端插件可经 `ctx.get("uiWorkspace")` 取到目录服务并调 `pickDirectory()` 弹**系统**目录对话框——同机插件 `dsh-dream-skin` 就是这么用的（其注释记下真机教训：插件自己起对话框会跑到浏览器窗口后面，必须用宿主这个）。故本功能**不自己造浏览器**，也不在宿主侧起子进程弹窗。

**设计**
1. 「＋ 加仓」行加一个 **「浏览…」** 按钮：调用 `ctx.get("uiWorkspace")?.pickDirectory()`；返回字符串 → 填进路径输入框（不自动提交，仍需点「确认加仓」）；返回空/取消 → 保持原状、无错误提示。
2. **降级**：服务不存在或 `pickDirectory` 不是函数（老宿主）→ 按钮置灰 + 一行说明「此版本宿主不支持目录选择，请手动粘贴路径」；调用抛错 → 同样落到这条说明，不抛给用户。
3. 手动输入框**保留**（粘贴路径仍可用），两条入口并存。
4. 安全边界不变：加仓不自动执行，必须点「确认加仓」；后端只跑 `init`（写 `.lore/`、钩子、登记），不删任何文件。

**影响文件**：`plugin/dsh/lib/client.js`（按钮 + 降级文案）、`plugin/dsh/test/*.test.mjs`（服务缺失/取消/成功三态；注入假 uiWorkspace）。

**验收**
1. 三态用例：① 服务返回路径 → 输入框被填、按钮可用；② 服务返回空（取消）→ 输入框不变、无报错；③ 服务缺失/抛错 → 按钮置灰 + 说明文案，不抛异常。
2. 真机（重启后）：点「浏览…」弹系统目录框，选中后路径出现在输入框，点「确认加仓」走既有 add 流程。
3. 既有 135 条插件用例全绿；报告写明「没有跑全量」。
### 7.35 t-75 页面内动作补全 + 写手取数/报错修正（owner 2026-12-12 实测四问）

**owner 原话要点**：① 首页提示「点页面上的『现在刷新』」但**看不到按钮**；② 「某一页不满意怎么重新生成？某一段不满意呢？某个名词不懂怎么问？必须回 DSH 会话吗？」；③ 选 `dsh` 写手「测试失败：写手不可用」且无法选模型；④ 选 `mcode` 时模型下拉**没有已登录的 minimax 系列**。

**根因（实测定位）**
| 现象 | 根因（文件:行） |
|---|---|
| 看不到「现在刷新」 | 首页「AI 段还没生成」的空态只渲染提示文字，**没有渲染按钮**；`data-home-refresh` 按钮只出现在「过期/需人工」横幅里（`site/shell.mjs:1276` vs `:1337/:1365`） |
| 段落级重写无处点 | 排队重写支持 `instruction`（`site/index.html:1072`），但 UI 只有整页入口（右栏「改这一页」`shell.mjs:1521`），没有「只改第 N 节」 |
| dsh 写手不可用 | 本机 **PATH 里没有 `dsh`**（全局 npm/安装目录均无）；`resolveBackendChain('dsh')` 仍返回 dsh 一项，探测失败后只给「写手不可用」一句 |
| mcode 下拉缺 minimax | `/api/writer/options` 只读 `mcode provider list --json`，而托管 provider 的 `models: []` 为空；真实模型清单在 `~/.minimax/config.yaml` 的 `provider.<name>.models` 键下（实测含 `MiniMax-M3` 等） |

#### A. 首页空态补按钮（一行渲染 + 失败原因具体化）
- 「AI 段还没生成」这一屏也渲染 `data-home-refresh` 按钮（与过期横幅同一个动作、同一条 POST `/api/home/refresh`）。
- 刷新端点失败时，返回文案必须点名**哪个写手**、**为什么**：`dsh CLI 不在 PATH`／`mcode 未登录`／`超时`，而不是「写手不可用」。

#### B. 写手下拉取数补全（mcode/minimax）
- `GET /api/writer/options` 在现有 `mcode provider list --json` 之外，再读 `~/.minimax/config.yaml`（YAML 用**受限**解析：只取 `provider.*.models` 的键名），合并为 `provider/model` 形式候选（如 `minimax/MiniMax-M3`），去重、稳定排序；读不到文件就跳过（不报错）。
- 仍然允许手填（「自定义…」保留）；不猜任何不存在的模型名。

#### C. dsh 写手状态说人话
- 探测失败按原因分档：`bin-missing`（PATH 找不到 dsh）→ 文案「本机没有 dsh 命令；装 dsh CLI 或改选 mcode」；`timeout` → 「dsh 响应超时」；其他 → 原文 + 建议。
- 设置页在 `dsh` 选项旁显示该原因（探测后），不让人对着「写手不可用」猜。模型字段对 dsh 保持「dsh 不接受模型覆盖」的解释。

#### D. 段落级重写入口（不花钱，只排队）
- 每个节标题右侧加「改这节」按钮：点击 → 排队重写该页，`instruction` 预填「只重写第 <N> 节（<标题>）：<可选补充要求>」；行为与整页排队一致（零 AI，只是入队）。
- 术语解释维持现状（页内术语可点，弹层给一句人话）；**页面内自由问答**（输入问题 → 本地检索命中切片）登记为下一阶段 t-76，不在本批。

**影响文件**：`site/shell.mjs`、`site/index.html`、`server.js`（writer/options + 刷新端点文案）、`lib/backend.js`（探测原因分档）、对应测试。

**验收**
1. 首页空态**有按钮**且点击发出 `POST /api/home/refresh`（用例断言节点存在 + 端点被调）。
2. `/api/writer/options` 在只有 `~/.minimax/config.yaml`（无 mcode provider models）时仍返回 minimax 系列候选；文件缺失 → 空列表不报错。
3. dsh 探测失败文案含 `dsh` 与「PATH」字样（`bin-missing` 档）；设置页可见该原因。
4. 节级「改这节」排队后，该页在 `sync/plan` 里变 `user-requested`，且 `instruction` 含「第 N 节」。
5. 窄测试全绿；报告写明「没有跑全量」。
### 7.36 t-76 dsh 写手改为「插件桥」：用宿主自己的 llm 服务写页面（无需 CLI、无需 PATH）

**owner 提问**：「dsh 写手不可用——dsh 有无头模式，dsh-lore 更是应该可以起会话来写吧？」

**事实（实测）**：本机 PATH 里**没有 `dsh`**（全局 npm、安装目录都没有可执行入口），所以现有 `dsh` 写手必然探测失败。但**插件运行在 DSH 进程内**，可直接拿宿主的模型服务：

```js
const llm = ctx.get('llm');                       // dsh-pet / better-sidebar 同款
for await (const chunk of llm.stream({
  provider, model,                               // 例如 deepseek-official / deepseek-flash
  sessionId: 'dsh-lore-writer', purpose: 'lore-write',
  system, messages: [{ role: 'user', content: [{ type: 'text', text: prompt }], source: { kind: 'user' } }],
})) collector.push(chunk);                        // 块形状：{ type:'text', text }
```

**设计**
1. 插件新增 `POST /dsh-lore/write`：同源闸 + `content-type: application/json` + **共享令牌**（`LORE_WRITER_TOKEN`，插件启动 wiki 时通过环境变量传给子进程）+ 请求体上限；参数 `{prompt, system?, model?}`（`model` 形如 `provider/model`）；返回 `{ok, text}` 或 `{ok:false, reason}`。内部用 `ctx.get('llm').stream(...)` 收集文本；**无 provider/model 时先尝试省略**，失败回 `{ok:false, reason:'no-model'}` 并提示在设置里选模型。
2. 引擎 `lib/backend.js` 的 `dsh` 后端增加**桥接模式**：当环境有 `LORE_WRITER_BRIDGE`（URL）+ `LORE_WRITER_TOKEN` 时，写页改为 `POST` 到该 URL（不再 spawn 进程）；否则维持现状（spawn CLI）。探测（`/api/backend/probe`）同样走桥：桥可达即「可用」，并回报 `via:'plugin-bridge'`。
3. 插件在启动 wiki 子进程时注入上述两个环境变量（仅当它能拿到宿主 llm 服务时）；拿不到就不注入（引擎回落到 CLI 行为，不会假装可用）。
4. 设置页：`dsh` 写手的可用性文案改为「可用（经 DSH 插件桥）」；模型字段对 dsh **不再禁用**——桥接受 `provider/model`，由 `~/.minimax/config.yaml` + 现有 options 端点提供候选。

**安全边界**：桥只绑回环；要求同源 + 令牌；请求体 ≤ 256 KiB；不写文件、不起子进程；不把 prompt 落盘。

**影响文件**：`plugin/dsh/lib/panel-route.mjs`（write 端点）、`plugin/dsh/lib/index.mjs`（注入 env/llm 可用性）、`lib/backend.js`（桥接分支 + 探测）、`server.js`（probe 透传 via）、`site/*`（文案/模型可选）、测试三处。

**验收**
1. 单测：① 桥可达 → `dsh` 探测返回可用且 `via:'plugin-bridge'`；② 桥不可达 → 回落 CLI 行为（有 CLI 就 spawn、没有就如实失败）；③ 无令牌/跨源/大 body → 400，且**零 llm 调用**。
2. 真机：设置里选 `dsh` → 测试连接**通过**（文案含「插件桥」）；点首页「现在刷新」→ 生成出 AI 段（或明确失败原因）。
3. 窄测试全绿；报告写明「没有跑全量」。
### 7.37 t-77 设置页交互修复 + dsh 模型候选（浏览器实测三缺陷）

> **t-77 复验结果（2026-12-12，ego 绕过缓存后）**：选 `dsh` 点测试仍选 dsh ✓；选 `auto` 点测试仍选 auto ✓；探测文案不再乱码 ✓。**两个残留问题**交由 §7.38（t-78）：① 分类落到 `other` 而非 `bin-missing`（空输出/本地化文案未收敛）；② 浏览器缓存旧 `shell.mjs` 使修复看起来无效（需自动版本化）。

**实测（2026-12-12，ego 驱动 7511 设置页，逐字节读 DOM）**
| 现象 | 读数 |
|---|---|
| 选 `dsh` 后点「测试连接」→ 打回 `mcode` | 点击后 `writers=[mcode,dsh*]`；测试后 `[mcode*]`（`WRITER_PICK` 被丢弃） |
| 选 `auto` 档后点测试 → 打回 `notify` | 点击后 `modes=[manual,notify,auto*]`；测试后 `[manual,notify*,auto]`（`MODE_PICK` 被丢弃） |
| 探测失败文案乱码 | `'dsh' �����ڲ����ⲿ���??`（Windows cmd 输出为 GBK/OEM，被按 UTF-8 解码） |

**根因**：`renderConfig()` 每次重渲染只按 `CONFIG`（**已保存值**）画选中态；`WRITER_PICK` / `MODE_PICK`（用户未保存的选择）没有参与渲染。点「测试连接」会 `renderConfig()` → 界面回到磁盘状态，而内存里的 PICK 仍在——表现就是「跳回 mcode」。

**设计**
1. **渲染必须认「未保存选择」**：`renderConfigView(config, { probeResult, writerOptions, writerPick, modePick })` 新增两个可选入参；`selected = pick || config.<field>`；`index.html` 的 `renderConfig()` 把 `WRITER_PICK/MODE_PICK` 传进去。保存成功后清空两个 PICK（此时磁盘值就是用户选择）。
2. **状态消息不被重渲染吞**：`configMessage()` 的文本存入 `CONFIG_MSG = {text, isError}`，`renderConfig()` 之后重新写回（现测：保存成功提示保存后立刻消失）。
3. **探测错误不乱码、不说黑话**：`lib/backend.js` 的子进程输出解码改「UTF-8 失败则按本机 OEM 代码页解码」（Windows 用 `chcp` 对应，常见 936/GBK；可用 `Buffer` + `TextDecoder('gbk')`）；且 `bin-missing` 判定**不依赖本地化文案**——spawn `ENOENT`、或「exit≠0 且 stdout/stderr 无可识别输出」都归 `bin-missing`；最终文案用我们自己的话（含 `dsh` 与「PATH」），不回显乱码原文。
4. **dsh 的模型候选用宿主清单**：插件新增 `GET /dsh-lore/llm/models`（同源+令牌；用 `ctx.get('llm').listProviders()` 与 `listModels(provider)`，失败返 `{ok:false, reason}`）；引擎 `/api/writer/options` 增加来源③：当 `LORE_WRITER_BRIDGE` 可用时拉该端点，合并为 `provider/model` 候选；设置页在 writer=dsh 时优先展示这部分（带来源标注）。拉不到就退回现有两源，不报错。

**影响文件**：`site/shell.mjs`、`site/index.html`、`server.js`、`lib/backend.js`、`plugin/dsh/lib/panel-route.mjs` + 对应测试。

**验收**
1. 单测：① `renderConfigView` 传入 `writerPick/modePick` 时选中态跟随 pick（不传时行为不变）；② 保存成功消息在重渲染后仍可见；③ `bin-missing` 在「本地化错误文案」与「空输出 exit 1」两种输入下都判对；④ `/dsh-lore/llm/models` 的令牌/同源/失败降级三态。
2. **浏览器实测（ego，写进报告）**：选 dsh → 点测试 → **仍选中 dsh**；选 auto → 点测试 → **仍选中 auto**；探测失败文案**无乱码**且含 `dsh`/`PATH`；dsh 时模型下拉出现宿主 provider 项。
3. 窄测试全绿；报告写明「没有跑全量」。
### 7.39 t-79 页面内「问一句」：本地检索（零 AI）+ 显式让写手回答（1 次调用）

**owner 需求（2026-12-12）**：「页面加一个提问框 → 后端调本地检索（零 AI、不花钱）返回命中切片；需要 AI 归纳时再显式点『让写手回答』」——可以。

**已具备**：`lib/ask.js` 的 `searchPages(manifest, query)` 与 `formatHits(hits, {readPage, limit, sliceCap})` 就是 CLI/MCP 用的同一份检索（零 AI）；页面已有的搜索框只查 manifest/术语，不做问答。

**设计**
1. `GET /api/ask?q=<问题>&limit=<1..8>`：用 `searchPages` + `formatHits` 返回 `{ hits:[{page, title, section, snippet, path}] }`；空查询 400；无命中返回空数组（不是错误）。零 AI、不写盘。
2. `POST /api/ask/ai { q, hits? }`：**显式**用写手归纳。仅当写手桥可用（`LORE_WRITER_BRIDGE`+令牌）时执行；组装 prompt =「只依据下列文档切片回答；不确定就说不确定；不编造」+ 命中切片（≤8000 字符）+ 问题 → 调桥一次（沿用 `postWriterBridge` 的超时与失败映射）→ 返回 `{ok:true, answer, usedHits:n}`。桥不可用 → `400 {error:'需要写手（插件桥或 CLI）：本机未配置，只能看本地命中'}`。**每次点击只调用一次**，UI 明写「会调用写手 1 次」。
3. UI（`site/index.html` + `shell.mjs`）：
   - 顶栏搜索框旁加「问一句」按钮，或页面右栏一个问答卡片；
   - 提交 → 显示「本地命中」列表（可点跳页）+ 「让写手回答（1 次调用）」按钮；
   - 写手回答区显示文本 + 来源页链接 + 一行「AI 可能不准，请以命中页面为准」。
4. 不新增写手协议：AI 路径**直接复用插件桥的通用 prompt**（`/dsh-lore/write`），不碰 `writePage` 的四段契约。

**影响文件**：`server.js`、`site/index.html`、`site/shell.mjs` + 测试（`test/server.test.js`、`test/shell.test.js`）。

**验收**
1. `GET /api/ask?q=自动档` 返回命中（本仓库应命中 sync/runner 相关页）；`q` 空 → 400；无命中 → `{hits:[]}`。
2. `POST /api/ask/ai` 在**无桥**时 400 且不 spawn/不调用；有假桥时恰好一次 POST、返回 answer。
3. 浏览器实测：页面输入问题 → 出现命中列表 → 点「让写手回答」→ 出答案或可操作的失败文案（不出现乱码/黑话）。
4. 窄测试全绿；报告写明「没有跑全量」。
### 7.40 t-80 重启后真机复验：桥可用，但两个缺陷（切写手不刷新模型下拉；让写手回答空答案当成功）

**真机读数（2026-12-12，DSH 重启后）**
| 项 | 读数 |
|---|---|
| 插件路由 | `applyCount=1`、8/8 工具 ok、routes 含 `/dsh-lore/write`、`/dsh-lore/llm/models` |
| 插件启动的 wiki | `POST /api/backend/probe {backend:dsh}` → `ok:true, available:[dsh], via:{dsh:'plugin-bridge'}`（7511 与 7596 均如此） |
| 设置页测试 | 点「测试连接」后文案「测试通过：dsh：可用（经 DSH 插件桥）」✓；模型下拉 47 项，宿主模型（`deepseek-account/...`、`deepseek-official/...`）排最前 ✓ |
| **缺陷①** | **只点写手按钮不会刷新模型下拉**：点 dsh 后仍是 10 项（mcode 的清单）；必须先点「测试连接」触发重渲染才变 47 项。根因：`index.html` 写手按钮 onclick 只切 class + `syncModelState()`，没有触发重渲染，而模型候选是按 `selectedWriter` 在渲染时算的。 |
| **缺陷②** | `POST /api/ask/ai` 返回 `{ok:true, answer:"", usedHits:8}`——**空答案被当成成功**。`server.js:997` 直接 `answer: reply.text`，没有对空文本做失败判定；桥侧为何空（reasoning-only 块 / 被截断 / 上游空回复）尚未取证。 |

**设计**
1. **切写手立即刷新**（`site/index.html`）：写手按钮 onclick 在设置 `WRITER_PICK` 后调用 `renderConfig()`（渲染已认 PICK，见 §7.37-1），使模型下拉立刻按新写手重算；不再只切 class。
2. **空答案不是成功**（`server.js` + `lib/backend.js`）：
   - 桥回复 `{ok:true,text:""}` 或纯空白 → 归类为失败 `{ok:false, reason:'empty-answer'}`；
   - `postWriterBridge` 增加**诊断字段**：把收到的块类型计数（如 `{text:0, reasoning:12}`）与总字符数带回来（只在失败时进 detail，不污染成功路径）；
   - `/api/ask/ai` 在空答案时返回 `200 {ok:false, reason:'empty-answer', message:'写手没有返回正文（可能只返回了思考过程）——换一次再试或换个写手'}`，**绝不 ok:true + 空串**。
3. 单测（假桥）：① text-only → ok 且文本正确；② reasoning-only（无 text 块）→ `ok:false, reason:'empty-answer'` 且 detail 带块类型计数；③ 空白文本 → 同上；④ 正常混合块 → 只取 text；⑤ `renderConfigView` 在 `writerPick` 改变时模型候选随之改变（断言宿主项只在该写手下出现）。

**影响文件**：`site/index.html`、`server.js`、`lib/backend.js`、`plugin/dsh/lib/panel-route.mjs`（块类型计数）+ 对应测试。

**验收**
1. 浏览器实测：**只点 dsh** → 模型下拉立刻出现宿主模型（无需先点测试）；点回 mcode → 宿主项消失。
2. 真机：`POST /api/ask/ai` 在桥返回空文本时给出 `ok:false + 可操作文案`；正常时应返回非空 answer（**若仍空，报告必须贴出 detail 里的块类型计数**，不许再报 ok:true）。
3. 窄测试全绿；报告写明「没有跑全量」。
### 7.41 t-81 首页刷新失败必须「说清为什么 + 给下一步」（真机：mcode 写了两次都被防编造拒收，页面静默不变）

**真机取证（mal-analyze-cli，2026-12-12）**
- `.lore/.state/failures.json`：`home:eb9d…` → `failures:2`、`reasonKind:"anti-fabrication"`、`tier:"structural"`、`firstAt 07:58:54Z`、`lastAt 08:36:01Z`（= owner 点了两次）。
- `.lore/.state/cost.ndjson` 两条 `page:"home", backend:"mcode", ms 28444 / 14468, ok:false` → **写手被调用过、拿到了文本**。
- 根因一（校验）：`lib/homeseg.js:913` 抛 `anti-fabrication`（untraceable token(s) / uncovered fragment(s)）；AI 文案里有材料里找不到出处的说法，被拒收是**设计如此**。
- 根因二（体验）：`/api/home/refresh` 只 `spawn` 一个 `lib/cli.js home` 后台子进程并立刻返回 `{started:true}`；失败的 `reasonKind/advice` 只落 `failures.json`，页面只轮询首页状态 → **用户看不到「为什么没更新」**。

**设计**
1. **失败细节落盘可读**（`lib/failures.js` + `lib/sync.js`）：`recordFailure` 增存 `lastMessage`（截 500 字，含 untraceable 片段清单）与 `nextEligibleAt`（已有）；`/api/failures` 原样返回（已存在的只读端点）。
2. **首页专用的失败快照**（`server.js`）：`GET /api/home/failure?repo=` → `{ entry, home:{fallback,stale,staleReason} }`（只读，取当前 materialHash 对应的那条）；无失败返回 `{entry:null}`。
3. **页面必须显示**（`site/index.html` + `shell.mjs`）：首页在「确定性回退版本」旁边渲染一条**失败横幅**：
   - 人话原因（`anti-fabrication` → 「AI 文案里有材料里查不到出处的说法，被防编造校验拒收」）；
   - 列出 ≤5 条无法溯源片段（来自 `lastMessage`）；
   - 给三个可点动作：**重试（换写手）**（`POST /api/home/refresh?backend=<另一个>`）、**用确定性版本**（说明：正是当前展示的版本，零 AI）、**去设置改模型**（跳 `#config`）；
   - 显示「自动重试将在此时间后再试」（`nextEligibleAt`，本地时间）。
4. **手动重试不受退避挡**：`POST /api/home/refresh` 支持可选 `?backend=mcode|dsh` 并透传给 `lore home --backend`；手动点击**不读** `shouldAttempt` 退避（退避只约束自动路径），但每次尝试照旧记账。

**影响文件**：`lib/failures.js`、`lib/sync.js`、`server.js`、`site/index.html`、`site/shell.mjs`、`cli.js`（透传 `--backend`）+ 测试。

**验收（宿主真机 + 浏览器）**
1. `GET /api/home/failure` 在 mal 仓返回 `reasonKind:'anti-fabrication'` 与 `lastMessage`（含无法溯源片段）。
2. 浏览器：首页出现失败横幅（原因 + 片段 + 三个动作 + 下次自动重试时间），点「重试（换写手）」会真的再跑一次（cost.ndjson 新增一行）。
3. 单测：① `recordFailure` 存 `lastMessage`（截断）；② `/api/home/failure` 有/无失败两态；③ 手动 refresh 带 `backend` 参数透传；④ 页面渲染含原因/片段/动作（断言 DOM 关键属性，不做文案锁）。
4. 窄测试全绿；报告写明「没有跑全量」。
### 7.42 t-82 首页防编造：owner 裁决 A+B+C（prompt 复用原句 / 中文闸放宽 / 人工放行）

**owner 裁决（2026-12-12，弹窗多选 A+B+C 全选）**
实测证据：两条 mcode 回答 **零假标识符**（拉丁闸全过），被拒全是中文改写——答案1 painPoint 未覆盖 **44%**（片段：手上 / 师缺一条可复现 / 取证 / 只 / 跑 / 人又 / 懂 / 常卡 / 之间；users[1]「取证人员」31%）；答案2 painPoint **35%**（手上 / 陌生 / 时 / 无 / 下手 / 凑 / 这套 / 既 / 又难复现）。机制原文：`lib/homeseg.js` 中文按 2–6 字 n-gram 查材料，字段 ≥12 字且未覆盖率 >12% 即整次作废（`CJK_UNCOVERED_MAX=0.12`、`CJK_MIN_FIELD_CHARS=12`）。prompt 要求「写人话」与该闸互斥，这是**设计冲突**，不是模型编造。

**A. 两段式：先改写，超阈值再回退「复用原句」**（owner 2026-12-12 追加裁决）
- 第 1 次：照常「写人话改写」prompt（现文案不动）；
- 判定用同一校验器；若**仅**因中文覆盖率超阈值（拉丁闸通过、schema 通过）→ **自动重试一次**，prompt 换成「复用材料原句」强版本（摘取/拼接 README 原句、不改写专有名词、宁可短）；
- 两次都不过才拒收并进入 C 的人工放行；**成本**：最坏 2 次调用，cost.ndjson 记两行，UI 明写「可能多花 1 次调用」；
- 拉丁词元（标识符/路径/版本号）**不参与重试判据**：出现假标识符直接拒收（回退原句也救不了）。

**B. 中文闸继续放宽（拉丁闸不动）**（`lib/homeseg.js`；owner 追加「阈值继续放宽」，2026-12-12）
- `painPoint` / `users[]`（prose 字段）逐字段阈值 12% → **40%**；**整体未覆盖率 12% → 20%**（总兜底仍在，只是放宽）；短字段（<12 中文字）仍只计入整体率；
- `ALLOWED_TOKENS` 增补**通用中文词**（≤ 80 条，全部是非领域词：手上 / 陌生 / 凑 / 下手 / 这套 / 既 / 常卡 / 之间 / 只 / 跑 / 时 / 无 等），**禁止**加入任何领域名词（样本 / 反编译 / 恶意 / 壳 …）；每条加注释说明「为什么算通用」；
- 以**这两条真实回答为 fixture**：放宽后两条都必须**通过**（若某条仍不过，逐条说明是哪个片段、为什么不给放行——不为了过测试而无限加词）。

**C. 人工放行（记审计）**
- 拒收时把候选段落到 `.lore/.state/home-reject.json`（`{segments, issues, materialHash, at, backend}`）；
- `POST /api/home/accept {materialHash, note?}`：仅当 reject 文件的 materialHash 与**当前**材料哈希一致才允许（材料变了必须重新生成）；把候选写入 `.home.json`（`fallback:false`、`manualAccept:{at, issues, note}`）并**追加一行** `.lore/.state/home-accepts.ndjson`（谁看/何时/放行了几条 issue）；
- 页面失败横幅在列出片段后给按钮「仍然采用这次结果（记审计）」，点击前明写「会把 AI 文案当正式版本，并记一行审计」。

**影响文件**：`lib/homeseg.js`、`lib/sync.js`、`server.js`、`site/index.html`、`site/shell.mjs` + 测试（含上面两条真实回答的 fixture）。

**验收**
1. 两条真实 fixture：放宽后 `antiFabricationIssues` 返回 0 条（逐条留证据）；未加词前的旧行为有对照测试。
2. 拉丁闸不变：造一个假标识符（如 `fake_module_xyz`）仍必须拒收。
3. 人工放行：API 只对当前 materialHash 生效；重复调用幂等；审计行恰好一行；材料变化后拒绝并给出「请重新生成」。
4. 页面：失败横幅出现「仍然采用」按钮，点击后首页变为 AI 段并显示「人工放行」标记。
5. 窄测试全绿；报告写明「没有跑全量」。
### 7.43 t-84 桥端口记忆：DSH 重启后自动重启端口不匹配的 wiki（消除 fetch failed 这一类坑）

**真机证据（2026-12-12）**：DSH 重启后宿主端口从 61294 变为 54551；上一实例启动的 wiki 子进程仍活着，env 里的 `LORE_WRITER_BRIDGE` 指向**旧端口**，于是 `POST /api/ask/ai` → `{ok:false, reason:'unreachable', message:'fetch failed'}`。手动「CLI stop + 插件 start」后立刻恢复（`via:plugin-bridge`）。

**设计**
1. 插件在启动 wiki 子进程时，把**注入的宿主端口**记进 `~/.lore/servers.json` 的该仓条目：`{pid, port, bridgePort, bridgeInjectedAt}`（只在真的注入了桥时写 bridgePort）。
2. 插件 attach（apply）时做一次**一次性对账**：对每个在跑的仓，若当前进程能拿到 llm（即桥可用）且 `entry.bridgePort !== 当前宿主端口`（含 `bridgePort` 缺失）→ **先核对** `entry.port` 上确实是该 pid 起的服务（避免误杀复用 pid 的无关进程）→ `process.kill(pid)` → `startRepo` 重启 → 记录新的 `bridgePort` 与 `bridgeRestartedAt`。
3. **幂等**：第二次 attach 时 `bridgePort` 已等于当前端口 → 零动作（不重启、不写盘）。**不注入桥时**（宿主无 llm）一律不动任何服务。
4. 可观测：`GET /dsh-lore/repos` 每仓多一个 `bridge:{port, stale:boolean}` 字段；`/dsh-lore/selfcheck` 增一行 `bridgeRestarts:[{repo, from, to, at}]`（只报本次进程做过的）。

**t-85 补丁（eng 在 t-84 报告里自己指出的 gap）**：端口对账漏掉「同端口复用」。DSH 重启后端口**恰好相同**时判一致不重启，但插件每进程生成**新令牌**，旧子进程 env 里是旧值 → 桥 401 → 用户看到「写手没回答」。
- servers.json 条目增 `bridgeTokenHash`（`sha256(token)` 前 12 位，**不落明文**），与 `bridgePort`/`bridgeInjectedAt` 同写；
- stale 判据改为「端口不一致 **或** 令牌指纹不一致（含字段缺失）」→ 命中走既有流程（先核对 pid/port → kill → 重启 → 写新值）；
- `selfcheck.bridgeRestarts` 每条带 `reason: 'port' | 'token' | 'both'`；端口未变时 `from`/`to` 相同属语义正确；
- **遗留（t-86）**：`GET /dsh-lore/repos` 的 `bridge.stale` 目前只看端口，需一并纳入令牌口径，否则 UI 会在令牌轮换时误报「不 stale」。

**影响文件**：`plugin/dsh/lib/panel-route.mjs`、`plugin/dsh/lib/index.mjs` + `plugin/dsh/test/*.test.mjs`。

**验收**
1. 单测（假 isAlive/kill/spawn/readFile）：① `bridgePort` 不匹配 → kill 恰好一次 + 重启一次 + 条目更新；② 匹配 → 零动作零写入；③ 无 llm（桥不可用）→ 零动作；④ `entry.port` 上不是该 pid 的服务 → **不 kill**（只重启/或跳过并如实报）；⑤ kill 抛错 → 不崩、如实报。
2. 真机：重启 DSH 后 `GET /dsh-lore/repos` 的 `bridge.stale` 全为 false（插件已自动重启并注入新端口），`/api/ask/ai` 不再 `unreachable`。
3. 窄测试全绿；报告写明「没有跑全量」。
### 7.44 t-90 大仓「写页」报错：sync plan 输出超过 256 KiB 被截尾 → JSON 不是 JSON（真机实锤）

**真机证据（2026-12-15，mal-analyze-cli，763 个模块）**：插件点「写页」→ 报错「sync plan 的输出不是 JSON …（stdout 输出超过上限被截断：只保留了末尾 256 KiB）」。实测 `node lib/sync.js plan .lore` 输出 **265,833 字节**；保留末尾 262,144 字节后再 `JSON.parse` → **失败**；完整输出 → 合法（`worklist=763，ai=763`）。即：只差 3,689 字节就越过了 `MAX_CHILD_OUTPUT_BYTES = 256 KiB`（`plugin/dsh/lib/panel-route.mjs:300`）的截尾上限。

**病根**：`runProcess`+`makeOutputSink` 设计成「只留尾部 N 字节」（为诊断 stderr/stdout 用的通用上限），但 `sync plan` 的 stdout 是**必须完整才能解析**的 JSON 载荷——大仓一超限就必然解析失败。调大上限只是把悬崖挪远（模块再多还会踩）。

**修法（不给 stdout 限长，而不是把上限调大）**
1. 引擎 `lib/sync.js`：`plan` 子命令支持 `--out <file>`——把**完整** plan JSON 原子写入该文件（同目录 tmp + rename），stdout 只打一行**回执 JSON** `{ out, worklist, ai }`（小到永远不触发上限）；**不带 `--out` 时行为逐字不变**（仍向 stdout 打完整 plan JSON，CLI 旧用法不变）。
2. 插件 `plugin/dsh/lib/panel-route.mjs`：`syncRun('plan')` 改为带 `--out <临时文件>`（系统临时目录，唯一文件名）→ 子进程退出后读该文件并解析 → **finally 删临时文件**；引擎没写文件时（老引擎 / 异常）回落「解析 stdout」，两者都失败才报错，错误文案保留截断提示（`truncationNote`）。返回给上层/面板的形状不变。
3. `write` / `finalize` 的输出都是小摘要，**不改**；`MAX_CHILD_OUTPUT_BYTES` 保持 256 KiB（不再承担 JSON 载荷）。

**影响文件**：`lib/sync.js`、`plugin/dsh/lib/panel-route.mjs`、`test/sync.test.js`（或相邻 sync 测试）、`plugin/dsh/test/panel-route.test.mjs`。

**验收**
1. 引擎：`node lib/sync.js plan <loreDir> --out <file>` → 退出 0、文件是**完整合法 JSON**（含 worklist）、stdout 只有回执一行；不带 `--out` 时 stdout 仍是完整 plan JSON（旧行为逐字不变）；`--all` 等既有 flag 与 `--out` 可共存。
2. 插件：假 `sync.js` 产出 > 256 KiB 的 plan JSON（例：763 项）→ 走 `--out` 能成功解析并得到 worklist 长度 763（**不经 stdout 截断**）；临时文件用后不存在；老行为回落（子进程不写文件）+ stdout 可用 → 仍成功；两者都不可用 → 报错含截断/原因，不崩。
3. 窄测试：`node --test test/sync.test.js "plugin/dsh/test/*.test.mjs"` 全绿（贴计数，没有跑全量）。
4. 真机：mal 仓面板点「写页」→ 不再报「不是 JSON」；计划条目数显示真实值（763 个待写，其中 ai 763）。
### 7.45 生成流水线 + 分批写页 + 峰谷时段 + 面板重设计（2026-12-15 需求与设计文档）

- 需求：`docs/superpowers/specs/2026-12-15-lore-generation-pipeline-requirements.md`
- 设计：`docs/superpowers/specs/2026-12-15-lore-generation-pipeline-design.md`
- owner 裁决（2026-12-15）：分批 A（一批 5 页、可暂停/继续、每批最多 12 次调用、连续 2 页失败提前停、可选日上限 60）；双入口（DSH 插件侧栏面板 + wiki 仓库主页，照「现在刷新」的位置）；峰谷时段：dsh 默认 DeepSeek 官方模板（北京时间周一至周五非节假日 9:00-12:00、14:00-18:00 为峰，其余闲时），mcode 默认不限制，法定节假日内置可编辑；峰时手动点写页弹确认后可强行。
- 设计评审（2026-12-15）：第一轮 FAIL 13 条（4 🔴 + 6 🟡 + 3 🔵）→ 按 owner 四条裁决修订 v2 → 第二轮 PASS（原 4 🔴 全清；新增 N1–N3 🔵 已在 v3 修正：恢复仅启动做一次 `recoverOnce`、`batch.kind`、glossary 单批重试也计数）。
- owner 批准实施（2026-12-15 23:48）：先派第一批引擎侧（t-93 峰谷 + t-92 流水线/分批 + server 端点 + runner 闸），第二批界面（t-94）等第一批交付后派。
- owner 裁决（2026-12-15 晚）：t-89（DSH 0.3 桥端口对账三处跳过）要修；t-61、t-64 要做；排在第一批之后派工（平台一次只允许一个实现任务在飞）。
- 2026-12-15 owner 授权：目标由我自主推进（含立项、评审放行、派工），重要设计决策走会诊；禁止全量测试与可能 OOM 的测试。

**实施记录（2026-12-15/16）**
- 引擎侧（t-92/t-93）：提交 `eee5b7f`（lib/schedule.js、lib/pipeline.js、lib/runner.js、server.js 五端点 + recoverOnce）→ 窄测试 schedule 11/11、pipeline 16/16、pipeline-server+server+runner 134/134（修正 4 处测试期望后全绿）。
- 引擎代码评审（2026-12-16）：PASS，12 条非阻塞 → t-95 全部修订并提交（轮询缓存、满批不误判 failed、aborted 传播、portal recoverOnce、自动档计入日上限、schedule-invalid fail-closed、时区归一、库层单飞、nextOffPeakAt null、glossary 派生 done、视图不改盘、started 前预检）；复测 schedule 14/14、pipeline 22/22、pipeline-server+server+runner 138/138。
- 小票（t-89/t-61/t-64）已交付并提交（桥对账死 pid 直接重启 / 相对路径归一 / START_TIMEOUT_MS 30000；requireModuleArg trim；serve.js 预检 / 字面量锁 / loadRepos 清理）；插件测试 215/215、payloads 16/16。
- 界面侧（t-94）：插件侧提交（五代理端点 + 面板重设计，插件 234/234）；网页壳侧提交（主页流水线卡片 + 设置页生成时段 + #ask，shell 95→96/96，修主按钮非写页步不渲染缺陷）。
- 界面代码评审：第一轮 FAIL（2 🔴：设置页根 id `#schedule-section` 不匹配整块不可用、代理 step 超时 10s 太短；+1🟡+2🔵）→ 修复并提交（12 files, 454 insertions）；第二轮 PASS（9 条非阻塞：4🟡+5🔵）→ 全部修复并提交（停止原因码翻人话、同步步失败原因读 result、步骤卡展开含动作错误、stopReason 表补齐、去死常量、注释路由数对齐、代理剥内部字段）；窄测试 shell 100/100、插件 240/240（两次）。
- 真机（mal，wiki 页面 7596，新引擎 + migrate 后新壳）：`GET /api/pipeline` 六步状态/闲峰/今日调用 12/60 正常；`GET /api/pipeline/schedule` 默认 dsh 模板 + 节假日表，非法 timezone 400；峰时 chip「高峰：自动写页暂停，23:59 恢复；手动需确认」、点主按钮弹 confirm 文案正确且取消零请求；点「开始生成」→ POST step glossary → 后台跑到 12 次调用停（done 36，stopReason batch-calls），页面显示「失败 本批用尽调用上限」；设置页保存发 PUT 1109 字节成功。
- 待办 t-96：**DSH 重启**后复验插件面板（`/dsh-lore/pipeline*` 代理、面板新 UI、⋯ 菜单、bridge.stale）。此项需 owner 重启 DSH；在此之前目标保持 active。

## 8. 风险与回滚

（本节 2026-12-07 恢复：上次修 §7.4 整行乱码时误删了本节标题行，条目未丢。）

1. **抽取器质量**：多语言降级为文件级依赖；`unresolved` 必须可见；`config.map.overrides` 可人工钉边/钉层。
2. **schema 与 prompt 漂移**：schema 是单一真源，prompt 由 `SEGMENT_SCHEMA` 生成，不手写字段说明。
3. **冷读者误报**：首版只 warn；`gates.json` 记处置，不阻断发布。
4. **回滚**：每阶段独立提交；P1–P3 不动 `site/`，旧壳在 P4 前始终可用；P4 前打 tag `v0.12.0-pre-redesign` 以便对比。
