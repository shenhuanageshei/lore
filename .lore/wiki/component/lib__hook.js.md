---
title: lib/hook.js
summary: git 提交后把这次提交记进 journal，并后台刷新 wiki
last_updated: 2026-12-12
code_sha: b52fbe1
atoms: 10
commits: 10
map_fp: 9922aee1dc050e4beb52f5001f41b0417b309d6e428a9ea7c6a6c569f6796a1f
glossary_fp: a40d0db3c65fb68ac03911bf302849f6a3ab1504400b6e7b2fba77c50754ea6a
module: lib/hook.js
layer: 0
layer_name: 入口层
tour_step: 0
---

# lib/hook.js

> 入口层 · 不在路线里 · 扇入 0 / 扇出 5

## 01 一句话

git 提交后把这次提交记进 journal，并后台刷新 wiki

## 02 可以把它想成

**像门房的登记簿：有人进门就记一笔，再顺手让清洁工去重画墙上的地图。**

这个比方在哪里不成立：登记簿只认主店的门牌号——附属门店的访客照样进不来，清洁工也不会替主店重画地图。

## 03 30 秒看懂

post-commit 钩子跑三件事：一、用 git log 读最近一次非合并提交，变成 journal 原子后去重落盘；二、判自己是不是主检出（看 GIT_DIR 是否等于 git-common-dir），不是就什么都不做，免得 worktree 提交污染主树；三、按 sync 档位决定是否后台 detached spawn sync refresh，auto 档顺手写 auto-pending 给 ticker 判静默期。刷新只做组装、盖戳、地图这些机械活，绝不在提交时调 AI。兜底：hook 永不挡 commit，校验器拒绝时只往 stderr 打一行 lore:，退出码仍是 0。

## 04 它在全局里的位置

- 层：入口层（依赖深度第 1 层）
- 深度：0 · 扇入 / 扇出：0 / 5
- 路线：不在路线里

| 关系 | 模块 | 说明 |
| --- | --- | --- |
| 它用谁 | `lib/config.js` · `lib/journal.js` · `lib/map.js` · `lib/mine.js` · `lib/syncstate.js` | 本模块 import 的模块（顺着依赖读的下一步） |
| 谁用它 | 无 | 依赖本模块的模块（入边） |
| 它用到的外部包 | `child_process` · `fs` · `path` · `url` | 本模块 import 的外部包（不计入扇入 / 扇出） |

## 05 入口与约定

- 源文件：`lib/hook.js`
- 解析：已抽取（js）
- 对外出口：`MAP_REFRESH_DISABLED_ENV` · `captureHead` · `cleanGitEnv` · `isPrimaryCheckout` · `maybeRefresh` · `refreshMap` · `runPostCommit`（共 7 个）
- 符号规模：函数 6 · 常量 1 · 共 7 个符号
- 入口分：2（一层深；扇入后 25%）
- 外部依赖：`child_process` · `fs` · `path` · `url`（共 4 个）
- 未解析的引用：无

## 06 坑与边界

- worktree 与主检出共用同一个 hooks 目录，只看 cwd 会让每个 worktree 的提交都往主树写 auto-pending，ticker 一轮接一轮重写 → isPrimaryCheckout @ lib/hook.js
- post-commit 环境里的 GIT_DIR 指向被提交的那个 worktree，不清掉就会拿 worktree 的 HEAD 给主树盖章，sha 非祖先让 stale 永不为 0、auto 档无限重写 → cleanGitEnv @ lib/hook.js
- 校验器拒绝时若彻底静默，就会出现「commit 成功但 journal 空」这种没人察觉的失败，所以只往 stderr 打一行 lore: 且退出码仍为 0 → captureHead @ lib/hook.js
- 后台刷新必须 detached 且 unref，否则 commit 会卡住等子进程；hook 里只允许机械刷新，绝不 spawn write/runner 去跑 AI → maybeRefresh @ lib/hook.js

## 07 决策史

<!-- LORE_JOURNAL:START -->
- **fix(atom,confirm,doctor,journal,note,hook,cli): ① 期遗留清零** — 审计 D5：deriveStatus 遇未知 verdict 回退内联 status（实测 {status:'draft',from:'inline'}）， (2464e8f, 2026-09-10)
- **feat(journal,noise,doctor): ① 期 S1+S2 —— schema 接线生效 + 噪音分类器** — S1（74/74）：所有原子写入经 lib/atom.js 的 normalizeAtom 校验后落盘（lib/journal.js 统一入口）， (28def1e, 2026-09-09)
- **fix: windowsHide on every execFileSync — git.exe spawned its own console inside hidden detached processes** — The detached node windows were already hidden, but git/taskkill/python (e1b89eb, 2026-06-11)
- **fix: no-cache static headers (module-cache white screen), windowsHide all detached spawns, config edit UI** — - serveStatic sends Cache-Control: no-cache — stale shell.mjs in the browser (c01c63b, 2026-06-11)
- **feat(hook): auto mode stamps pending timestamp (mechanical finalize unchanged)** (1444530, 2026-06-10)
- **feat(hook): manual mode skips commit-time auto finalize** (432ba94, 2026-06-09)
- **feat(hook): detached mechanical finalize on commit (non-blocking, manifest-gated)** (40cf3c9, 2026-06-08)
- **feat(hook): captureHead tags flow from config flows** (c673a96, 2026-06-03)
- **feat(hook): captureHead tags theme from config themes** (81edefb, 2026-06-03)
- **feat(hook): captureHead writes HEAD commit atom (best-effort, source=hook)** (60a2727, 2026-06-02)
<!-- LORE_JOURNAL:END -->

## 08 本页用到的词

- `AI` —— 大模型：lore 用它生成术语、地图和页面正文
- `HEAD` —— git 当前分支最新的那个提交，用来判断某页是否落后于代码。
