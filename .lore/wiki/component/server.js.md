---
title: server.js
summary: 本机 lore 静态服务与 API 的总闸门
last_updated: 2026-12-26
code_sha: b52fbe1
atoms: 46
commits: 45
map_fp: 5fe9f54b3dee5422440873ce0ee80b202cc820d9254f6baca8c080eca6e262d7
glossary_fp: 5a37f4a0906b8090100d932f23d5cd0679b29427db3b3181de6e9f4df596932d
module: server.js
layer: 1
layer_name: 编排层
tour_step: 0
---

# server.js

> 编排层 · 不在路线里 · 扇入 1 / 扇出 16

## 01 一句话

本机 lore 静态服务与 API 的总闸门

## 02 可以把它想成

**小区前台：只接本小区地址来的访客，问什么事就转给哪个科室（各 lib/*.js），能落笔的只有 .state 抽屉；portal 则把几个小区门脸合成一个总台。**

这个比方在哪里不成立：比喻到此为止：portal 总台按 URL 前缀把请求转给对应仓库，前缀判错或漏了 localHost 校验，等于给陌生人开了别家的抽屉；再往后的 git 派生读数、预算口径已经不是前台的人情事，而是各自独立的口径来源。

## 03 30 秒看懂

server.js 是 lore 的本机门面：createServer 起一个只绑 127.0.0.1 的 http 服务，createPortalServer 把多仓聚到 7842 一端口。请求先过 handleApi，写操作只碰 <root>/.state 下的 sync.json，wiki 页面走 safeWikiPage 白名单，写 API 先查 Host 头防 DNS-rebinding；其余交给 serveStatic，带目录补斜杠 301、site/ 兜底，一律 no-store。status 里要跑 git 的读数缓存 30 秒。

## 04 它在全局里的位置

- 层：编排层（依赖深度第 2 层）
- 深度：1 · 扇入 / 扇出：1 / 16
- 路线：不在路线里

| 关系 | 模块 | 说明 |
| --- | --- | --- |
| 它用谁 | `lib/ask.js` · `lib/backend.js` · `lib/cost.js` · `lib/doctor.js` · `lib/failures.js` · `lib/glossary.js` · `lib/holiday-feed.js` · `lib/human.js` · `lib/lint.js` · `lib/pipeline.js` · `lib/runner.js` · `lib/schedule.js` · `lib/serve.js` · `lib/sync.js` · `lib/syncstate.js` · `lib/write.js` | 本模块 import 的模块（顺着依赖读的下一步） |
| 谁用它 | `lib/portal.js` | 依赖本模块的模块（入边） |
| 它用到的外部包 | `child_process` · `crypto` · `fs` · `http` · `os` · `path` · `url` · `zlib` | 本模块 import 的外部包（不计入扇入 / 扇出） |

## 05 入口与约定

- 源文件：`server.js`
- 解析：已抽取（js）
- 对外出口：`ASK_BRIDGE_TIMEOUT_MS` · `ASK_DEFAULT_LIMIT` · `ASK_EMPTY_ANSWER_MESSAGE` · `ASK_HIT_LIMIT_MAX` · `ASK_NEEDS_WRITER_MESSAGE` · `ASK_PROMPT_SLICE_BUDGET` · `ASK_PROMPT_SLICE_CAP` · `ASK_SNIPPET_CAP` · `ASK_TRUNCATION_NOTE` · `HOME_REFRESH_TTL_MS` · `HOST_MODELS_LIMIT` · `HOST_MODELS_TIMEOUT_MS` …共 38 个（已列前 12 个）
- 符号规模：函数 46 · 常量 38 · 变量 1 · 共 85 个符号
- 入口分：5（文件名命中入口词；根级；扇出前 10%）
- 外部依赖：`child_process` · `crypto` · `fs` · `http` · `os` · `path` · `url` · `zlib`（共 8 个）
- 未解析的引用：无

## 06 坑与边界

- 写接口不查 Host 头，外部页面可借 DNS-rebinding 改本机设置 @ localHost @ server.js
- no-cache 不等于 no-store，浏览器照样缓存旧页面和旧壳文件 @ serveStatic @ server.js
- wiki 页面路径不经白名单就能越出 wiki 目录读到别的文件 @ safeWikiPage @ server.js
- status 热路径同步 spawn git，一次请求能卡住事件循环一秒 @ fuelCached @ server.js
- 起服务不挂 error 监听，端口被抢占时进程无声崩溃 @ createServer @ server.js

## 07 决策史

<!-- LORE_JOURNAL:START -->
- **feat: DSH 斜杠命令、写手模型修复与 wiki 提速；改用 MITNA 许可** (f752598, 2026-12-23)
- **feat: 节假日联网更新（手动按钮 + 30 天自动检查）—— lib/holiday-feed.js 从 free 源 holiday-cn（三镜像回退/8s 超时）拉当年+次年 JSON，isOffDay=true 合并进 schedule.json（抓到年份替换、其它年份保留），元数据落 holidays-feed.json；server.js 新增 GET /api/pipeline/holidays 与 POST /api/pipeline/holidays/refresh，主入口启动后自动检查（30 天节流）；设置页节假日区加按钮与「上次联网更新」元数据** — holiday-feed 6/6、shell 102/102、server+pipeline-server 91/91。真机（mal）：启动自动抓取 62 天（2026:33、2027:29），浏览器点按钮 21:04:15→21:04:25 并提示「已更新：抓到 2026、2027 年共 62 个法定节假日（来源 holiday-cn）」。 (298d99e, 2026-12-16)
- **fix(t-95/t-89/t-61/t-64): 引擎评审 12 条修订（轮询缓存/批满不误判/aborted/portal 恢复/自动档计入日上限/schedule-invalid fail-closed/时区归一/单飞/nextOffPeakAt null/glossary 派生/派生视图/started 预检）+ 桥对账死进程直接重启与超时 30s + requireModuleArg trim + serve.js 预检/字面量锁/loadRepos 清理** — 窄测试：schedule 14/14、pipeline 22/22、pipeline-server+server+runner 138/138、插件 215/215、payloads 16/16。 (a40548d, 2026-12-16)
- **feat(t-92/t-93 引擎侧): 生成流水线 + 分批写页 + 峰谷时段 —— lib/schedule.js（dsh DeepSeek 官方模板/mcode 无峰/内置 2026-2027 节假日/nextOffPeakAt/配置校验）；lib/pipeline.js（六步状态机/skip-reset/recoverOnce/批次预算/术语表批次/首页计数）；server.js 五个 /api/pipeline* 端点 + 后台任务表 + 启动 recoverOnce；runner 峰谷闸与自动档每批 pages** — 窄测试：schedule 11/11、pipeline 16/16、pipeline-server+server+runner 134/134。 (eee5b7f, 2026-12-16)
- **fix(t-88): 空答案自证字段名 —— engine /api/ask/ai 原样透传 detail（stopReason/sampleChunkKeys/textDeltaKeys/chars）；插件对 text-delta 恒带 textDeltaKeys（前3块键名并集，绝不含值）** — 插件 202/202、server 80/80；真机待重启后读取真实键名。 (3591ad7, 2026-12-12)
- **feat(t-82): 首页防编造 owner 裁决 A+B+C —— 两段式（仅中文覆盖超阈值才自动回退复用原句，latin 不重试）、中文闸放宽（整体 20%、prose 40%、通用词表）、人工放行（home-reject + /api/home/accept + 审计行 + 页面按钮）** — homeseg 33/33、server+shell+failures 180/180；真实 fixture a1/a2 issues=0、latin-fabricated 仍被拒；真机两段式：第1次 47s ok:false、第2次 15s ok:true → .home.json fallback=false。 (c8a7b36, 2026-12-12)
- **feat(t-81): 首页刷新失败可见化 —— failures 存 lastMessage、新增 GET /api/home/failure、refresh 支持 ?backend= 透传；页面失败横幅（人话原因+无法溯源片段+换写手重试/确定性版本/去设置+下次自动重试时间）** — failures+server+shell 175/175；真机：/api/home/failure 返回 anti-fabrication+lastMessage；ego 实测 mal 首页横幅渲染完整。 (b4ec266, 2026-12-12)
- **fix(t-80): 切写手立即重渲染（模型下拉当场按新写手重算）+ 空答案不再当成功（桥统计块类型，reasoning-only/空白→empty-answer；/api/ask/ai 绝不 ok:true+空串）** — shell 79/79、server+backend 129/129、插件 162/162。 (bce2992, 2026-12-12)
- **feat(t-79): 页面内问一句 —— /api/ask 本地检索（零 AI，命中可点跳页）+ /api/ask/ai 显式写手归纳（1 次调用，无桥则给可操作提示）；壳副本随 migrate 刷新** — server+shell 151/151；ego 实测：问「写手」→ 命中 lib/backend.js、lib/glossary.js；点让写手回答 → 可操作失败文案（桥未配置）。 (43e03ae, 2026-12-12)
- **fix(t-78): dsh 探测分类补 bin-missing（空输出/本地化文案收敛，文案含 dsh+PATH）；壳资源自动版本化（index.html 注入 shell.mjs 指纹，改壳后刷新即生效，EOF 无占位符时退化无参数）** — backend+server+shell 196/196；真机 probe dsh → kind=bin-missing；服务端已注入 shellModuleUrl(013f18e3)。 (18cc00e, 2026-12-12)
- **fix(t-77): 设置页重渲染认未保存选择（writer/mode 不再被打回）、保存提示不被吞；探测输出按 GBK 兜底解码 + bin-missing 不依赖本地化文案；插件新增 /dsh-lore/llm/models 并挂载（宿主 llm 清单），writer/options 合并来源③** — 插件 161/161；shell+server+backend 192/192。 (74f28c3, 2026-12-12)
- **feat(t-76): dsh 写手改插件桥 —— 插件 /dsh-lore/write 用宿主 llm.stream 出文本（同源+令牌+体上限），引擎 LORE_WRITER_BRIDGE 走桥不 spawn、探测报 via=plugin-bridge、dsh 可选模型** — 插件+引擎 226/226；假桥实测 probe=true、post 返回文本。 (b4cd573, 2026-12-12)
- **fix(t-75): 首页空态补「现在刷新」按钮、writer/options 读 ~/.minimax/config.yaml 补 minimax 模型、dsh 探测原因分档（bin-missing 说人话）、节标题旁「改这节」排队入口** — shell+server+backend 172/172。 (92a3b9b, 2026-12-12)
- **fix(server): sync/mode 的 400 文案还停在 B1 口径（auto 早已合法）** — `/api/sync/mode` 传非法值时回的是： (a11dfff, 2026-10-19)
- **fix(shell,server): 遗留 🔵 清理第 1 批 —— 低风险缺陷 8 条** — 业主批准的分批方案：第 1 批（低风险缺陷）本轮做完，#6（preprocessWikilinks (2c9c6e3, 2026-09-10)
- **fix(server,shell): 代码评审 R4 —— per-repo 跨仓搜索同源化 + 阶段 A 机检项入库** — 🟡 per-repo 跨仓搜索被 CORS 锁死且按键级重试（server.js / site/index.html） (85e2bcc, 2026-09-10)
- **fix(shell,server): 代码评审第二轮 —— 调用点凭空造 0 / 跨仓索引一次失败即永死 / 死 import** — 🟡 调用点把「取不到的队列数」伪造成 0（site/index.html）——**这是上一轮修复被架空的**： (5da26aa, 2026-09-10)
- **fix(server,shell): 交付代码评审修复轮 —— 缓存键 / 降级连坐 / 表格散文 / 处理器兜底** — 评审结论无 🔴，四条建议已修： (ead3d09, 2026-09-10)
- **fix(shell,server): 偏离审计修复轮 —— 死键 / F4 开关与注记导航 / status 端点毫秒级** — 审计发现 1 🔴 + 2 🟡 + 4 🔵，本轮修复其中 1🔴 + 2🟡 + 部分🔵。 (34e4d09, 2026-09-10)
- **feat(shell,doctor,server): 壳阶段 A+B —— 浅色精密工作台视觉地基 + 状态行燃料读数** — 阶段 A（site/index.html）：旧视觉语言换成设计 §5.2 tokens（弱色 #6B7280 达标 ≥4.5:1）、 (7472cdb, 2026-09-10)
- **fix(cost,budget,human,atom): 审计修复轮 C —— D3/D4 预算闸可触发且有出口 / D6 清除 CLI / D9 语义** — D3：预算维度支持 tokens|calls|ms，未配置 tokens 时用 calls 兜底——此前 used 恒 0， (f4ed36c, 2026-09-09)
- **feat(shell,server): ⓪ 期 S7 —— 壳打开传感器（installVisitSensor + /api/human/visit）** — server.js：新增 localhost-only POST /api/human/visit，复用 S4 的 lib/human.js 落盘。 (5b45d86, 2026-09-09)
- **feat(runner): backend chain failover + sync.json backend field + console dropdown** (6de31c1, 2026-07-19)
- **fix(serve,server): child-aware readiness kills idempotent-test port race** — start() waitForPort only checked that something was listening on the port, not that OUR spawned child was alive. Under parallel node --test, many sibling tests call listen(0), so the ephemeral port findPort just released gets stolen before the detached child binds it; the child crashed on EADDRINUSE (server.js had no listen-error handler) while waitForPort connected to the thief. start() then returned a dead pid, so the next start() saw it dead and restarted instead of reusing (a.pid != b.pid). Flaky only under parallel load; serve.test.js alone stayed stable. (696509e, 2026-06-15)
- **fix(syncstate,runner,server): runner.pid stale detection — kill pid-reuse deadlock** — After a reboot the old runner's pid gets reused by another process; (2ceb415, 2026-06-14)
- **feat(server): rewrite-requests POST passes through instruction (truncated 500)** (304f606, 2026-06-13)
- **fix(portal,init): portal hot-reloads registry + discoverDocs skips root-scattered md** — portal: createPortalServer now accepts a function (re-reads registry per (6688758, 2026-06-13)
- **fix(server): no-store for local static — no-cache without validators let SPA fetch serve stale wiki pages** — no-cache != no-store: without Last-Modified/ETag, browsers can still (2b95d91, 2026-06-12)
- **feat(portal): route /api per repo + take over auto ticker — console fully operational behind portal** — v0.6 'portal read-only' flipped by user need: all local APIs extracted into (14ec7cc, 2026-06-11)
- **fix(portal): repo-list page follows shell theme (shared CSS vars + same localStorage key, with its own switcher)** (89f7615, 2026-06-11)
- **feat(shell): repo switcher on per-repo serve too — jumps via portal** — Per-repo server now serves /repos.json (central registry + portal port + (cc3326e, 2026-06-11)
- **feat(portal): in-shell repo switcher + home button** — GET /repos.json (read-only list, zero-write invariant intact); shell detects (9d34c3f, 2026-06-11)
- **fix(server): 301 trailing-slash redirect on directory requests (white-screen root cause)** — User hit http://127.0.0.1:7001/site (no trailing slash): serveStatic served (1003574, 2026-06-11)
- **fix: no-cache static headers (module-cache white screen), windowsHide all detached spawns, config edit UI** — - serveStatic sends Cache-Control: no-cache — stale shell.mjs in the browser (c01c63b, 2026-06-11)
- **feat(server): status config/runner_running, GET runs, 60s auto ticker (per-repo only)** (469ac6d, 2026-06-10)
- **fix(server): swallow async spawn errors on finalize endpoint; pin normalize-branch page rejection** — Long-lived server must not die on ChildProcess 'error' (EMFILE-class); also (0e78d2b, 2026-06-09)
- **feat(server): finalize-spawn + rewrite-request queue API (safeWikiPage-guarded)** — Polish from prior reviews: echo sanitized mode value, symmetric page guard (852c5d5, 2026-06-09)
- **feat(server): sync status + mode control API (localhost-only, enum-guarded)** (854e699, 2026-06-09)
- **feat(portal): createPortalServer aggregates repos by /<name>/ (read-only, whitelisted)** (d574622, 2026-06-07)
- **refactor(server): extract serveStatic from createServer (no behavior change)** (8564484, 2026-06-07)
- **fix(server): reject non-loopback Host on write APIs (DNS-rebind guard)** — The /api/preferences + /api/translation-requests POST endpoints now (e105652, 2026-06-06)
- **feat(server): add local wiki state APIs** (9d72397, 2026-06-05)
- **fix(server): serve index.html for bare directory requests** — The bundled Node static-server fallback (server.js, used when python is (648ccd0, 2026-06-04)
- **暂缓单机共享 wiki server，记入 ROADMAP 待头脑风暴** — 现状每 repo 独立 serve、各占端口（7842 先到先得，其余 listen(0) 随机），detached 常驻 → 易堆积、无 stop-all、2+ repo 端口不固定、无中央登记。理想是单机一个常驻 server 聚合本机所有 lore repo、顶层按 repo 分页导航。决定 v0.1 不做：注册表(~/.lore/registry.json)、路由/namespace、跨 repo 只读安全(白名单防穿越)、壳 repo 选择器都需先设计；故记入 docs/ROADMAP.md 中期段待头脑风暴。过渡踏脚石：先做 serve --list/--stop-all + hash(loreDir)→7000-7999 稳定端口。 (2026-06-04) <span class="atom-id" title="note:mpzar1nlhusdol">note:mpzar1nlhusdol</span>
- **fix(server): handle ReadStream errors, strip trailing-slash root, harden traversal tests** (7d8bdee, 2026-05-31)
- **feat(server): zero-dep static file server with traversal guard** (7946a27, 2026-05-31)
<!-- LORE_JOURNAL:END -->

## 08 本页用到的词

- `APIs` —— 本机 HTTP 接口，形如 /api/config、/api/sync，供前端读写配置
- `B1` —— 同步控制台第一期（B1 控制面）：提供 manual/notify 档位、控制 API 与壳控制台，零 LLM。
- `ROADMAP` —— 项目规划文档，列出接下来要做的功能和进度
