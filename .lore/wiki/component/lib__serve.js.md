---
title: lib/serve.js
summary: 起停本地 wiki 服务：探端口、认自己子进程、对齐 site/
last_updated: 2026-12-27
code_sha: b52fbe1
atoms: 19
commits: 18
map_fp: 5beb976f852512b432565ed5967f70e9d9a3710b16f9041ea71853bffccae0ee
glossary_fp: 4a4d8175b4739183e06ab8e4743dbc1be44074077d7e454c5ba45ad277a1d297
module: lib/serve.js
layer: 1
layer_name: 编排层
tour_step: 0
---

# lib/serve.js

> 编排层 · 不在路线里 · 扇入 3 / 扇出 2

## 01 一句话

起停本地 wiki 服务：探端口、认自己子进程、对齐 site/

## 02 可以把它想成

**像茶馆门口的迎宾牌：先占号（探端口），再确认进门的真是自家伙计（自己的子进程），临时换号也行。**

这个比方在哪里不成立：换号三次仍没进门，或伙计活着却一直不迎客——后者要立刻报错，不能一直换号。

## 03 30 秒看懂

serve.js 是本地 wiki 服务器的开关层。start 先把仓库 site/ 对齐进 .lore/site（缺了自愈，失败只警告不挡服务），再探端口、spawn 一个 detached 的 node server.js 子进程，把 pid/port 写进 .lore/serve.pid。就绪判定不看「端口上有没有人应答」，而确认那后面站的是自己的子进程：是自己人就绪，子进程没了就换端口重试（最多 3 次），人还在却不绑定就是服务坏了、立刻报错。默认 node，python 只是显式残缺兜底。stop 读 pid 杀进程清文件，list/stop-all 走 registry 清单。

## 04 它在全局里的位置

- 层：编排层（依赖深度第 2 层）
- 深度：1 · 扇入 / 扇出：3 / 2
- 路线：不在路线里

| 关系 | 模块 | 说明 |
| --- | --- | --- |
| 它用谁 | `lib/migrate.js` · `lib/registry.js` | 本模块 import 的模块（顺着依赖读的下一步） |
| 谁用它 | `lib/portal.js` · `lib/runner.js` · `server.js` | 依赖本模块的模块（入边） |
| 它用到的外部包 | `child_process` · `crypto` · `fs` · `net` · `path` · `url` | 本模块 import 的外部包（不计入扇入 / 扇出） |

## 05 入口与约定

- 源文件：`lib/serve.js`
- 解析：已抽取（js）
- 对外出口：`clearPid` · `ensureSite` · `findPort` · `isAlive` · `killPid` · `listRunning` · `probeRuntime` · `readPid` · `readServePort` · `stablePort` · `start` · `stop` …共 15 个（已列前 12 个）
- 符号规模：函数 19 · 常量 7 · 共 26 个符号
- 入口分：1（一层深）
- 外部依赖：`child_process` · `crypto` · `fs` · `net` · `path` · `url`（共 6 个）
- 未解析的引用：无

## 06 坑与边界

- 只探端口不验子进程，端口被别人抢走也误判就绪 @ waitForServer @ lib/serve.js
- python 兜底当默认，控制台 API、auto ticker、缓存头全丢 @ probeRuntime @ lib/serve.js
- 站点副本缺失让 /site/ 404，且复制失败被当成致命错误挡住服务 @ ensureSite @ lib/serve.js
- 复用 pid 只看进程活着，不看端口与身份，pid 被系统复用就错连旧服务 @ start @ lib/serve.js

## 07 决策史

<!-- LORE_JOURNAL:START -->
- **fix: DSH 0.4 真机验收修复（孤儿 servers 对账 / wiki 慢预热启动超时）** (2d9ff14, 2026-12-27)
- **fix(serve,server): child-aware readiness kills idempotent-test port race** — start() waitForPort only checked that something was listening on the port, not that OUR spawned child was alive. Under parallel node --test, many sibling tests call listen(0), so the ephemeral port findPort just released gets stolen before the detached child binds it; the child crashed on EADDRINUSE (server.js had no listen-error handler) while waitForPort connected to the thief. start() then returned a dead pid, so the next start() saw it dead and restarted instead of reusing (a.pid != b.pid). Flaky only under parallel load; serve.test.js alone stayed stable. (696509e, 2026-06-15)
- **feat(serve): node by default — python demoted to explicit --python opt-in** — Python static mode silently broke the console (no API), auto tier (no (028ea35, 2026-06-12)
- **fix(serve): default to Node server — Python http.server lacks .mjs MIME** — probeRuntime previously preferred Python static server, which returns (299cd40, 2026-06-11)
- **fix: windowsHide on every execFileSync — git.exe spawned its own console inside hidden detached processes** — The detached node windows were already hidden, but git/taskkill/python (e1b89eb, 2026-06-11)
- **fix: no-cache static headers (module-cache white screen), windowsHide all detached spawns, config edit UI** — - serveStatic sends Cache-Control: no-cache — stale shell.mjs in the browser (c01c63b, 2026-06-11)
- **fix(serve): surface runtime on reuse; warn when --node is ignored by a live non-node server** (b87d275, 2026-06-09)
- **docs(serve): mention --node in usage line** (cd6eead, 2026-06-09)
- **feat(serve): --node flag forces bundled Node server (enables control API on monolingual repos)** (3abe597, 2026-06-09)
- **feat(serve): stable per-repo port + registry list/stop-all** (21e2bf7, 2026-06-07)
- **feat(serve): prefer node server for bilingual repos** (4974cb2, 2026-06-05)
- **暂缓单机共享 wiki server，记入 ROADMAP 待头脑风暴** — 现状每 repo 独立 serve、各占端口（7842 先到先得，其余 listen(0) 随机），detached 常驻 → 易堆积、无 stop-all、2+ repo 端口不固定、无中央登记。理想是单机一个常驻 server 聚合本机所有 lore repo、顶层按 repo 分页导航。决定 v0.1 不做：注册表(~/.lore/registry.json)、路由/namespace、跨 repo 只读安全(白名单防穿越)、壳 repo 选择器都需先设计；故记入 docs/ROADMAP.md 中期段待头脑风暴。过渡踏脚石：先做 serve --list/--stop-all + hash(loreDir)→7000-7999 稳定端口。 (2026-06-04) <span class="atom-id" title="note:mpzar1nlhusdol">note:mpzar1nlhusdol</span>
- **fix(serve): clean CLI error handling + URL spacing + assert sync hint** (1410f81, 2026-06-01)
- **feat(serve): start/stop CLI entry with manifest precheck** (4cf9152, 2026-06-01)
- **fix(serve): throw on server-never-binds, default now, document edge cases** (473f4b7, 2026-06-01)
- **feat(serve): port selection + idempotent start/stop orchestration** (2a5cdcb, 2026-05-31)
- **feat(serve): cross-platform process kill (taskkill/SIGTERM)** (617bdbc, 2026-05-31)
- **feat(serve): pid file read/write + liveness check** (72c0219, 2026-05-31)
- **feat(serve): runtime probe chain python3->python->node fallback** (4d66da3, 2026-05-31)
<!-- LORE_JOURNAL:END -->

## 08 本页用到的词

- `Python` —— 一门编程语言，lore 用它兜底静态服务并解析 Python 代码
- `ROADMAP` —— 项目规划文档，列出接下来要做的功能和进度
