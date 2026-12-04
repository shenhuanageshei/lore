# lore 路线图

> 2026-12-05：**v1.0.0 页面重设计（地图册式阅读台）已发布**——地图由程序算、AI 只写四段、页面由引擎拼 8 节；见 `CHANGELOG.md` 与 `docs/superpowers/specs/2026-12-04-lore-wiki-redesign-design.md`。下文是历史迭代记录，保留供追溯。
>
> v0.1.0 = 捕获三源 + journal + 三轴合成 + lint + serve + ask（核心闭环完整）。
> 下面是后续迭代，按价值/依赖排序。每项仍走 spec → plan → TDD → 审查 → 合并。
> 母 spec：`docs/superpowers/specs/2026-05-31-lore-repo-wiki-design.md`。

## 北极星（项目目标 —— 缺一不可）

lore 必须**同时**服务两类读者，任何 roadmap 项都按「是否同时推进这两端」排优先级：

1. **人读友好的代码仓库 wiki** —— 一眼看懂：为什么这么设计、关键决策怎么来的、**时间线**（演进顺序）、**最新架构**、**各类数据流**。读文档像读一本活的项目史，不用 grep 源码。
2. **agent 友好的 wiki + graph** —— 不只是给人看的页面，还是机器可遍历的**结构**：节点（页 / 原子 / 组件）+ 边（wikilink / facet / refs / 决策关系），让 agent 检索、问答、顺图谱推理，而非重读代码。

## 当前迭代（2026-09-09/10）：人读理解层 —— 从「生成 wiki」到「项目记忆 + 你的理解档案」

**背景**：harness 厂商（ZCode 等）原生内置「仓库 wiki」，**生成侧已被免费商品化**。lore 的差异化转向厂商结构上拿不到的两样：**时间轴（为什么这么做）** 与 **per-human 理解状态（你懂什么、何时懂的、何时过期）**。
设计：`docs/superpowers/specs/2026-09-09-lore-human-comprehension-and-shell-design.md`（含 **8 条不变量**、记录层 schema、理解层五件、壳设计 tokens 与分期）；实施计划见同目录 `plans/2026-09-09-lore-comprehension-phase{0,1}.md`。

- **⓪ 数据与证据地基** ✅（2026-09-09，8 阶段）：六类原子 schema + **写前校验**（`lib/atom.js` / `lib/journal.js`，非法原子拒绝落盘）· 写入侧 trailer 纪律（剥净后不写 why）· **踩坑入库**（接线长期失效的 `claude_md_pitfalls` → `kind:pitfall`）· **统一 CLI**（`lib/cli.js` + `package.json` 的 `bin: lore`）· per-human 存储与边界（`.lore/human/`，不进 git、可导出可清除）· **体检与捕获闸门**（`lib/doctor.js`：hook 指向 / 断流天数 / 窗口率 + 累计捕获率 / 阈值可配且非零退出）· **成本账本与预算闸**（`lib/cost.js`：tokens/calls/ms 三维度）· 壳打开传感器 · **agent 代捕获约定**（resident 区块规则 + `lore note --draft`）。
- **① 证据清洗与确认** ✅（2026-09-10，4 阶段）：**噪音分类器**（`lib/noise.js`：trailer-only / 模板 / 重复摘要 → none|low|high）· **确认闭环**（`lib/confirm.js`：`kind:'confirmation'` 追加记录、原原子字节不变、有效状态派生、默认署名 `unattributed` 使**机器不可冒充 owner**）· **证据账本**（`lib/evidence.js`：来源 / 定位 / 时间 / 置信 / 确认人，无 `refs.anchors` 显式标「未验证」）。
- **② 一条端到端理解切片**（下一步）：再入简报（离开 N 天回来：变了什么 / 哪些认知过期 / 先读哪三页）+ 证据 + 一个模块端到端打通；**锚点漂移语义**（行号变动 → 标 stale 还是重解析）在本期定案。
- **③ 机械化扩展**：docs 轴**索引化**（82 页镜像 → 索引页）· **痛点雷达**（TODO/lint/缺陷/flaky）· **digest 骨架**（零 LLM、随代码入库，fresh clone 也有可读文档）· auto 追版本 + 版本切分（确定性聚类）· graph 接消费者（否则重演翻译层）· 翻译层删除（0/94 实测）。
- **④ 理解检查与回归**：任务式检查（给场景、定位入口、解释决策、指出风险；opt-in、带预立死亡条款）· 变更影响回归（源码/决策变化后哪些卡片失效）；`lore check` verb 在本期落地。
- **⑤ 答辩与扩展**：`lore prep` **事件驱动**（owner 说「两周后要答辩」才烧钱；5 组 × 5 题 + 追问链，答案四段式：结论 → 机制 → 数字/证据 → 反方案对比）· 持续答辩（不等最后）。

**本期硬约束**：捕获与确认先于消费类功能——瓶颈是**日历时间**不是工程时间（实证：hook 曾静默断流 3 个月、85 个提交零原子）。

## 已完成（v0.2 → v0.5，均 spec→plan→TDD→两段审查→opus 终审→合并）

- **v0.2.0** mermaid 架构/数据流图（vendored、客户端渲染、securityLevel strict）· 可安装为 Claude Code 插件 · installHook hooksPath 修复 · sync token exactly-once。
- **v0.3.0** docs 轴 —— 文档摄取（`docs/` + CHANGELOG + CLAUDE.md 踩坑 → 物化视图，零 LLM）。
- **v0.4.0 / 0.4.1** docs 页嵌入文档全文（消 404）· docs 时间降序（侧栏显日期）· mermaid 懒加载 · server 目录索引修复。
- **v0.5.0** 人读 **HOME 首页**（HOME 轴）· 持久化**双语层 i18n**（语言配置 + 翻译 sidecar + `/lore:translate` 命令 + 语言切换器 + 本地 state API + Host-guard 安全）。注：翻译**按需生成**（非 sync 自动），未译时回退源页显「missing」。
- **v0.6.0（portal MVP）** 单机共享门户 —— 固定端口 `7842` 一个常驻 server 聚合本机所有 lore repo（`~/.lore/repos.json` 发现 + init 自动登记 + `/<name>/` 路由 + `/` repo 选择器 + 只读 + 白名单/穿越防护）。`/lore:portal start|stop|list`，与 per-repo `/lore:serve` 共存。设计见 `docs/superpowers/specs/2026-06-07-lore-portal-design.md`。

## 当前迭代（决策 2026-06-06）✅ 全部收尾（2026-06-10 核实）

当时排的三项均已落地：① journal fold-by-id（`lib/fold.js`：孤儿过滤+按 id 合并，sync 消费，8 测试）② agent 端 graph+MCP（见下节 ✅）③ server 运维踏脚石（`serve --list/--stop-all` + `stablePort` 均已在 `lib/serve.js`）。

## 待修复（known issues）✅ 全部已修（2026-06-10 逐条核实，此前条目长期陈旧）

- ~~journal fold-by-id（决策史重复）~~ ✅ A 轮 `lib/fold.js` 实现（孤儿过滤 + mergeById + why 演化追加）；本轮补刀 `stripTrailers`——决策史 why 不再显示 Co-Authored-By 等 commit trailer 噪音（mine 源头净化 + renderDecisionHistory 防御旧原子）。
- ~~HOME 翻译过度 stale~~ ✅ `i18n.js` `SENTINEL_RE` 把所有 `LORE_*` 机械哨兵区剔出 `translationSourceHash`。
- ~~defaultHomePage 空段~~ ✅ `home.js` `section()` 空段整段省略（含标题）。
- ~~docs 页 chips~~ ✅ `shell.mjs` `buildMeta` docs 轴单独返回 `📄 last-updated` chip。
- ~~server 堆积~~ ✅ 大半解决：portal v0.6 聚合 + `stablePort`（同 repo URL 恒定）+ `--list/--stop-all`；余项见「单机共享 server」。

## 北极星 agent 端 —— ✅ 基本已实现

- **agent 友好 graph + MCP 暴露** ✅ —— `graph.js` 把 wiki 合成机器可遍历结构（节点：页/原子/组件；边：facet/refs_related），`mcp.js` 暴露 `lore_ask`/`lore_page`/`lore_neighbors` 三工具让 agent 顺图谱检索/推理。**内容质量 C 的源文件级深度页让图谱可遍历到模块级**（dogfood：lib 从 1→7 个 component 节点）。~~resident-mode 消费纪律~~ ✅ 已实现（2026-06-11，agent 常驻消费）：init 默认注入 CLAUDE.md 标记节（动态 N页/M深度页/日期，finalize 刷新，resident:false 关）+ .mcp.json 注册 + 工具描述触发词化；节级检索（manifest sections 索引 → ask 节命中 → lore_page section/view=agent）。**冷启动复测**（新问题集）：wiki+MCP 链路 49.5k tokens vs 基线 65.6k（降 25%），与 source-only 打平（46.7k）但「决策/呈现类」问题 source 组答不全（侧栏行为/设计取舍只有 wiki 有）——非对称优势区实证。设计见 docs/superpowers/specs/2026-06-11-lore-agent-residency-design.md。**余项**：`lore_stale` 工具；ask 返回的 section 标题含行内格式（反引号）时 sliceSection 精确匹配 miss（宽松化 heading 比对，小修复）。
- ~~迁移机制~~ ✅ 已实现（2026-06-11，期望态对齐器）：`lib/migrate.js`——收敛型资产（壳/hook stub/.mcp.json/CLAUDE.md 节）每次 finalize「算期望→比实际→不同才写」；一次性迁移（config 补缺块/resident 首装/gitignore/gitattributes）记 `.state/migrations.json`，用户删除不复活。hook stub 终结「装过就永不更新」（含 lore 标记才动，foreign 永不碰；首装仅 init——finalize 不往没要过 hook 的 repo 塞 hook）。git 边界改 facts-only：wiki/site 出库（可再生，对齐器/sync 再生），journal/config 进库（事实源），journal ndjson `merge=union` 终结多机追加冲突。设计见 docs/superpowers/specs/2026-06-11-lore-migrate-design.md。
- ~~活 wiki 三缺口（A 常驻/C stale 动作化/B 工单扩轴）~~ ✅ 已实现（2026-06-12，threat-intel 四问诊断驱动）：serve 默认 node（python 降为显式 --python，曾致控制台全灰/缓存旧页/auto 失效）；`portal autostart`（Windows Startup vbs，重启自愈）；runner 工单扩到 theme/flow/HOME（manifest stale≥`auto.stale_threshold`(15) 入单、stale 降序、prompt 按轴分支、HOME 用 HOME_STATUS 哨兵门）——theme/ioc 的 stale 63 死局解除；壳 stale 徽标点击即排队（不再误导跑 sync）。**下轮议题 D/E**：D 存量页标准升级工单（单档→两档）；E ask-miss 质量环（lore_ask 落空记录→补页工单——dispatch 表类缺口目前靠人工对比测试才暴露）。

## 近期（高价值、自洽）

### 文档摄取 —— docs/ + changelog + pitfalls（捕获第 4 源，🚧 进行中 v0.2.x）
- **缺口**：journal 只来自 commits + agent note；`docs/` 设计文档/spec/plan、`CHANGELOG`、`CLAUDE.md` 踩坑全不进 wiki。用户明确点的最大缺口。
- **本轮做（Y · 物化视图）**：spec/plan `docs/superpowers/{specs,plans}/2026-06-05-lore-docs-ingestion*`。新 **docs 轴** + `lib/docs.js` 三 extractor（`docs/**/*.md` 每文件一页、`CHANGELOG`/`CLAUDE.md` 踩坑各折一页）→ `buildDocsAxis` nuke-rebuild `wiki/docs/`。**机械薄页、零 LLM、无 journal、永远当前**；config `axes.docs` opt-in。
- **本轮推迟（后续迭代）**：
  - **X · journal 原子 + 跨轴折叠**：让 doc 决策按 facet 露在相关 component/theme 页决策史。依赖下面的 `journal fold-by-id`。
  - **agent 摘要页**：每文档 LLM 写 2-3 行抽象（比机械薄页丰富）。
  - **增量指纹**：现每 sync 全量 nuke-rebuild docs 页；大 `docs/` 时加每页指纹、只重建变动页。
  - ~~docs 页 chips~~ ✅ 已修（`buildMeta` docs 分支）。
  - **小项**：折叠页 id 碰撞前缀（doc 名撞 `changelog`/`pitfalls`）、源链本地壳可点（现仅 github 仓库浏览可点）、pitfalls 标签集对齐 threat-intel 实测格式。

### per-facet confidence 显示（母 §4 line 190）⏸ 依赖 flow/theme 启用
- 现 commit 原子整体 `confidence:'EXTRACTED'`。母 spec：component=EXTRACTED、flow/theme=INFERRED（机械推断）。
- 改为 **per-facet confidence**；`renderDecisionHistory` / serve 壳给 INFERRED facet 显「(推断)」；`/lore:lint` 把 AMBIGUOUS 推人确认。
- **2026-06-10 评估：YAGNI 暂缓**——dogfood 的 flow/theme 轴均为空（`values: []`），per-facet 标注在空轴上无意义。flow/theme 真实启用后再做。

### ~~note enrich 骨架（母 §4② 后半）~~ ✅ 已实现（2026-06-10）
- `/lore:note --enrich <sha> --why "..."`：短 sha rev-parse 展开对齐骨架 id，追加同 `commit:<sha>` 的 enriched 原子（append-only 不改旧行）；fold 层 mergeById 合并——骨架 title 保留、新 why 演化追加（轨迹可审计）。
- ~~配套 journal fold-by-id~~ ✅ 已实现（`lib/fold.js` mergeById，sync 消费）。注：ask 读 manifest、lint 读 frontmatter，均不消费原子，无需接入。

## 呈现（wiki 渲染，⭐ 用户明确要）

### ~~mermaid 架构图 + 数据流图~~ ✅ 已实现（v0.2 + C-呈现①增强 + 语法校验）
- vendored 客户端渲染 + securityLevel strict（v0.2）；点击 lightbox 放大 + 主题感知重渲染（C-呈现①）；**语法启发式校验进 `/lore:lint` 第五检**（保留字节点 id / 断箭头 / 未知图类型 / 引号不配对——dogfood 实测坑全覆盖，8 真图零误报，2026-06-10）。~~`<br/>` 统一~~ 核实为伪需求：`<br/>` 全在 mermaid 节点标签内，是 mermaid 标准且唯一的标签换行语法，无可统一之物。

### ~~双语切换（中/EN）~~ ✅ 已实现（v0.5 持久化双语层）
- 语言配置 + 翻译 sidecar + `/lore:translate` + 切换器 + state API（v0.5）。决策史保持源语言（诚实约束已落实）。

## 中期（消费纪律 + 质量）

### 单机共享 wiki server（多 repo 聚合门户）✅ MVP 已实现（v0.6）· 余项待迭代
> MVP 已实现（见上「已完成 v0.6.0」）：单进程聚合 + 中央 registry + `/<name>/` 路由 + repo 选择器 + 只读白名单。**余项（后续迭代）**：~~跨 repo 全局搜索~~ ✅（2026-06-11 侧栏「🌐 其他仓库」懒加载聚合）；~~namespace 高级冲突策略~~ ✅ 核实已有（registerRepo 同名 -2/-3 后缀消歧 + listRepos 自愈过滤）；~~per-repo serve 自动迁移~~ ⊘ YAGNI 关闭（portal 偷停用户手起的 serve 是惊吓，共存即设计本意；stablePort + --stop-all 已覆盖运维面）。~~write API 多路由~~ ✅（2026-06-11 handleApi 按 repo 转发+portal 接管 ticker）；~~壳内「切 repo」下拉~~ ✅（2026-06-11 双形态 🏠+下拉）。
- ~~现状痛点 / 待定 / 踏脚石~~ ✅ 均已被 v0.6 MVP + `serve --list/--stop-all` + `stablePort` 落地（旧计划文本删除，2026-06-10 清理）。

### resident-mode（母 §5 消费）
- 让 agent **grep / 读大文件排查前先查 `.lore/wiki/INDEX.md` + 相关 facet 页**。
- 形态：插件注入 CLAUDE.md 规则 / PreToolUse 提醒（plugin 打包 / hook 配置活，非可测 lib）。把 `/lore:ask` 的「按需查」升级成「always-on 纪律」。
- 未来项：opencode 中/强档可研 `chat.message` 插件钩子注入（spike 2026-07-19 证实 `tui.prompt.append` 非插件钩子后的替代路径）。

### 增量 sync（母 §5「增量合成」）✅ 已实现（低摩擦合成 A）
- 已实现：`.state/fingerprints.json` 每页 `{prose_hash, prose_sha}`（`prose_hash` 复用 `translationSourceHash`）；finalize 只在正文变了才推进 `prose_sha`、frontmatter `code_sha` 盖 `prose_sha` → `stale` 诚实（按 code_root 精确）；`planSync` 只挑动过 code_root 的 component 页（`--all` 兜底）；post-commit hook detached 跑机械 `finalize`。设计见 `docs/superpowers/specs/2026-06-08-lore-low-friction-sync-design.md`。余项（B 前端控制台/档位）另立 spec。

### 同步控制台 B1（档位 + 控制 API + 壳控制台）✅ 已实现
- 已实现：档位 `manual`/`notify`（`.state/sync.json`，per-machine，hook 真读分流——manual 档 commit 零后台动作）；控制 API 四端点（status / mode / finalize-spawn / rewrite-requests，localhost-only + safeWikiPage 防越狱，portal 仍只读 404）；壳顶栏状态灯（🟢/🟡/⚪ 三态）+ 下拉面板 + `#console` 整页（全 CSS 主题变量，三主题跟随）；manifest 轮询（15s 慢 + 操作后 1s 快，`no-store` 防 python 缓存）自动刷新灯/侧栏 + 当前页「⟳ 内容已更新」提示条；重写排队（ndjson 队列去重，`/lore:sync` 优先消化）。serve `--node` 给单语 repo 启用控制 API。7 项端到端验收全过（含「切 manual → commit → manifest 纹丝不动」反空壳）。设计见 `docs/superpowers/specs/2026-06-09-lore-sync-console-design.md`。
### 自动重写 B2（LLM 运行器 + auto 档 + schedule + 质量门）✅ 已实现
- 已实现：auto 档（`.state/sync.json` 扩展 debounce/schedule/max_pages）；hook 只写 pending 时间戳，server ticker（60s，仅 per-repo）统一判静默期/schedule/防叠跑 → spawn runner；runner 串行调 **只读 claude CLI**（--allowedTools Read,Grep,Glob，stdout 收文）→ 机械质量门（frontmatter/journal token/mermaid 第五检/防截断）→ 过门写盘 → `.state/auto-runs.ndjson` 历史 → finalize 收尾；壳 auto 解锁 + 灯 busy 态 + console 任务历史表。设计见 `docs/superpowers/specs/2026-06-10-lore-auto-rewrite-design.md`。~~余项（裸 API/codex 后端）~~ codex/opencode 后端 ✅（2026-07-19 多宿主：host.js 能力矩阵 + AGENTS.md 注入 + 全局命令/MCP + runner 多后端 failover；注：opencode 后端只读约束 = prompt 指令 + 质量门，无 CLI 级 sandbox 旗标，OPENCODE_CONFIG 合并语义未采用——风险与 claude 加 `--disallowedTools` 前同级，spec D6 已声明）；~~配置编辑 UI~~ ✅（2026-06-11 控制台可编辑静默期/定时/单次页数）；补：重写队列非空也触发 auto（排队即意图，2026-06-11）。

### 内容质量（两档好页 + 源文件级深度页）✅ 已实现（C-内容）
- 已实现：定义「好 wiki 页」**两档标准**（**概览档**零黑话 + **机制档** 9 节 `<details>` 折叠 + **锚点锚符号**），写进 `commands/sync.md` + golden page 标杆（`docs/superpowers/notes/2026-06-08-lore-golden-page-sync.{html,md}`）；**两层粒度**——config `axes.component.deep.<root>:[子模块…]` 声明源文件级深度页，`planSync` 列深度页工单（增量按源文件）、`finalizeSync` 按源文件精确算 stale；深度页是普通 component 页 → manifest/graph 自动支持（**graph 可遍历到模块级**）。dogfood：lib 一页 → 鸟瞰页 + 6 深度页（graph 1→7 节点）。设计见 `docs/superpowers/specs/2026-06-08-lore-content-quality-design.md`。余项（壳深度切换 UX、产出校验、文件级决策史分流）另立。

### 壳呈现（mermaid 放大 + component 排序分组）✅ 已实现（C-呈现 ①）
- 已实现：壳大 mermaid 图点击 → lightbox（弹层内拖拽 + 滚轮缩放，缩放圈在弹层内不扰正文；**按当前主题重渲染**，亮/暗主题大图节点色与正文逐字一致）；`config.deep` 升级分组 map（捕获/合成），`manifest` component 页按流水线序排（lib 鸟瞰置顶）+ 带 `group` 字段，壳侧栏插分组小标题。设计见 `docs/superpowers/specs/2026-06-09-lore-shell-presentation-design.md`。余项收尾（2026-06-10）：mermaid 语法校验 ✅（lint 第五检）、br 统一 ✅（核实伪需求）、server.js 根文件组件页 ✅（文件级 code_root 现成支持，dogfood `code_roots: [lib, server.js]` + 两档标准页；历史 journal 原子 facet 不含 server.js，决策史从今往后积累）。仅余：文件级决策史分流（远期，需文件级 facet）。

### docs 轴重构（分组置顶 + feature 配对 + 默认折叠）✅ 已实现（C-呈现 ②）
- 已实现：docs 轴侧栏三组分流——「📌 项目状态」（changelog/ROADMAP/pitfalls）置顶常开、「📐 设计与计划」spec↔plan 按 date+slug 配对成行（plan 徽标直达，dogfood 25 对）默认折叠、「📝 notes」折叠；折叠态 localStorage 记忆；搜索穿透折叠组（data-search 含英文 slug）。group/paired_plan 由 `docs.js` 物化进 frontmatter，manifest 组间排序（单一来源），壳 `buildDocsRows` 纯函数可测。无 superpowers 结构 repo 零影响。设计见 `docs/superpowers/specs/2026-06-10-lore-docs-axis-regroup-design.md`。

### docs 轴 + 呈现质量升级（子目录项目 / 元文档 / 排版）✅ 已实现（2026-06-13）
- 已实现：threat-intel 连环暴露——「代码/文档在子目录」的项目 docs 轴开箱即空、85 页堆一组、CHANGELOG/README 找不到、theme 页大段难读。修复：`discoverDocs` 自动探测文档目录（含子目录）+ 元文档位置（排噪音）；`docGroup` 通用化（元文档置顶组 + 语义子目录段映射 specs/plans/debugging/api/arch/notes）；元文档 extractor 子目录适配 + changelog 格式放宽（`## 标题 (date)`）；theme/flow 排版标准（`###` 分层 + 列表/表格，axisPrompt + sync.md）。dogfood：threat-intel 84 篇分 7 组、元文档进「项目状态」置顶、theme 4 + flow 3 页重排。设计见 `docs/superpowers/specs/2026-06-13-lore-docs-axis-presentation.md`。

### lint：未打标 / 矛盾检查（母 §5）
- 现 lint 三检（stale/orphan/missing）。加：未打标原子（只 component 缺 flow/theme，flow/theme 落地后才有意义）、矛盾（页「当前架构」声明 vs 更新原子冲突 → 轻 LLM）。

## 远期（结构接地 + 集成）

### codegraph 可选集成（AST 接地架构段）
- 见 `docs/superpowers/notes/2026-06-02-codegraph-integration-roadmap.md`。
- 「当前架构」段现全 agent LLM 写源码（有幻觉风险）。最轻形态：`/lore:sync` 命令层引导——agent 合成时若检测到 [codegraph](https://github.com/colbymchenry/codegraph) 可用，用其 MCP/CLI 取结构事实接地架构段；否则回退现状。lore 零代码改、保零依赖。
- 触发：lore 架构段幻觉成实测痛点。

### MCP 暴露
- 把消费 MCP 化（`lore_ask` / `lore_page` / `lore_stale`）→ agent 紧集成。

### 其他生态 / 检索升级
- mine 的 `pathComponent` / discover：Go 等更多生态探测器（YAGNI，按需）。
- `/lore:ask` 检索：正文全文 / TF-IDF 权重 / 语义向量（v1 只 title+summary 命中计数）。
- theme/flow match：regex（v1 子串）。

## 不做（明确 out of scope）
- call graph / impact analysis（caller/callee/blast radius）—— 非 lore 目标（那是 codegraph 的地盘；lore 的 flow 轴 + atom `refs.related` 是粗粒度类比，够了）。
- SQLite 存储 —— lore 故意用 git 跟踪 markdown（历史/diff/分支局部全免费）。

---

*v1 把耐久捕获 + 薄合成 + lint + 消费跑通，给后续 query 层留了干净接缝（策略 A「Journal-first 薄合成」，母 spec §1）。*
