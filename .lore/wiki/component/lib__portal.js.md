---
title: lib/portal.js
summary: 一个固定端口常驻的门户进程，聚合本机所有 lore 仓库。
last_updated: 2026-12-12
code_sha: b52fbe1
atoms: 5
commits: 5
map_fp: 1809549e81894530beb12aaf6ff21042c818d5408bf5cd3371845f8297172ef7
glossary_fp: 6456ca15d2bede11213f70da631bd9c0c57355f41097a28d24d546b50ddaae31
module: lib/portal.js
layer: 0
layer_name: 入口层
tour_step: 0
---

# lib/portal.js

> 入口层 · 不在路线里 · 扇入 0 / 扇出 4

## 01 一句话

一个固定端口常驻的门户进程，聚合本机所有 lore 仓库。

## 02 可以把它想成

**像小区门口的总机前台：所有仓库的页面都挂在同一个门牌号（7842）下，谁来取都从一个窗口拿。**

这个比方在哪里不成立：当要停服务时——窗口关了，前台本人却还坐在屋里，门牌号记录（pid 文件）先被抹掉。

## 03 30 秒看懂

portal.js 管门户的生命周期，不管页面本身。start 时它把自己再跑成一个后台常驻子进程（__run 子命令），把 pid 和端口写进 ~/.lore/portal.pid，轮询端口直到绑上才算启动成功；已在跑就复用地址。stop 读 pid 文件、杀进程、清文件。真正提供 HTTP 的是 server.js 的 createPortalServer，仓库清单由 repos.js 提供且每请求重读，所以新 init 的仓库不用重启门户就能出现。它还每分钟调一次 runner.js 的 tickAuto，跑自动重写；开机自启只在 Windows 落地，其他系统只打印手动指引。

## 04 它在全局里的位置

- 层：入口层（依赖深度第 1 层）
- 深度：0 · 扇入 / 扇出：0 / 4
- 路线：不在路线里

| 关系 | 模块 | 说明 |
| --- | --- | --- |
| 它用谁 | `lib/repos.js` · `lib/runner.js` · `lib/serve.js` · `server.js` | 本模块 import 的模块（顺着依赖读的下一步） |
| 谁用它 | 无 | 依赖本模块的模块（入边） |
| 它用到的外部包 | `child_process` · `fs` · `net` · `os` · `path` · `url` | 本模块 import 的外部包（不计入扇入 / 扇出） |

## 05 入口与约定

- 源文件：`lib/portal.js`
- 解析：已抽取（js）
- 对外出口：`PORTAL_PORT` · `autostart` · `portalPidPath` · `start` · `stop` · `toMap`（共 6 个）
- 符号规模：函数 9 · 常量 2 · 共 11 个符号
- 入口分：2（一层深；扇入后 25%）
- 外部依赖：`child_process` · `fs` · `net` · `os` · `path` · `url`（共 6 个）
- 未解析的引用：无

## 06 坑与边界

- 开机自启的 vbs 里必须写 node 的绝对路径（process.execPath），裸 node 在登录启动环境 PATH 里没有会静默失败 @ lib/portal.js
- portal.pid 只存 pid 没有时间戳，机器重启后 pid 被别的进程复用会让 start 误判已在跑并返回 reused @ lib/portal.js
- waitForPort 只验端口上有人应答、不验是不是自己 spawn 的子进程，端口被抢时会把别人当门户 @ lib/portal.js
- stop 杀完 pid 就清文件，不确认端口是否真的释放，kill 失败时门户还活着但已无人知道 @ lib/portal.js

## 07 决策史

<!-- LORE_JOURNAL:START -->
- **fix(portal): autostart vbs uses node absolute path — bare 'node' fails in Startup env** — Machine reboot didn't bring portal up: the Startup .vbs ran 'node ...' (0ba7511, 2026-06-14)
- **fix(portal,init): portal hot-reloads registry + discoverDocs skips root-scattered md** — portal: createPortalServer now accepts a function (re-reads registry per (6688758, 2026-06-13)
- **feat(portal): autostart on|off — Startup vbs, portal survives reboot** (c58fdb9, 2026-06-12)
- **feat(portal): route /api per repo + take over auto ticker — console fully operational behind portal** — v0.6 'portal read-only' flipped by user need: all local APIs extracted into (14ec7cc, 2026-06-11)
- **feat(portal): portal lifecycle CLI (start/stop/list) on fixed port 7842** (e7de56d, 2026-06-07)
<!-- LORE_JOURNAL:END -->

## 08 本页用到的词

- `APIs` —— 本机 HTTP 接口，形如 /api/config、/api/sync，供前端读写配置
- `Windows` —— 微软的桌面操作系统，本项目需特殊处理其 .cmd 启动方式
