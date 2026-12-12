---
title: lib/lorehook.js
summary: agent 提示钩子：三档把 wiki 上下文喂进会话
last_updated: 2026-12-12
code_sha: b52fbe1
atoms: 1
commits: 1
map_fp: 8c6a8804bec80c53f926b18a10798f72ffc70d4ebf6dd5b7b20e8cc7cf6cebf7
glossary_fp: abfa660e0f3110d1e221844226a70289c8d731ccb1be8c3eb6a13edfc86da424
module: lib/lorehook.js
layer: 0
layer_name: 入口层
tour_step: 0
---

# lib/lorehook.js

> 入口层 · 不在路线里 · 扇入 0 / 扇出 1

## 01 一句话

agent 提示钩子：三档把 wiki 上下文喂进会话

## 02 可以把它想成

**像在 agent 办公室门口挂迎宾牌：agent 每交一句需求进门，先被递一张纸条；软档连牌子都没有，notice 档递固定的一句话，inject 档递的是当场从 wiki 抄来的相关片段。**

这个比方在哪里不成立：牌子是每轮递的，不是永久挂着的记忆——长对话里 agent 照样会忘前面递过什么；而且「像不像代码问题」只靠关键词正则判断，问法一变牌子就不递了。

## 03 30 秒看懂

lib/lorehook.js 是 agent 的 UserPromptSubmit 钩子：harness 每轮把 prompt 从 stdin 送来，脚本判断该不该把 wiki 内容塞回上下文。三档——软档不装钩子，靠 CLAUDE.md 常驻；notice 档每轮注入一句固定提醒；inject 档先看 prompt 像不像代码问题，是才用关键词去 wiki 检索，命中就附上切片并提醒按 func @ file 锚点下钻源码。装法是往 .claude/settings.local.json 写一条带 --level 的命令，status 可查档位。

## 04 它在全局里的位置

- 层：入口层（依赖深度第 1 层）
- 深度：0 · 扇入 / 扇出：0 / 1
- 路线：不在路线里

| 关系 | 模块 | 说明 |
| --- | --- | --- |
| 它用谁 | `lib/ask.js` | 本模块 import 的模块（顺着依赖读的下一步） |
| 谁用它 | 无 | 依赖本模块的模块（入边） |
| 它用到的外部包 | `fs` · `path` · `url` | 本模块 import 的外部包（不计入扇入 / 扇出） |

## 05 入口与约定

- 源文件：`lib/lorehook.js`
- 解析：已抽取（js）
- 对外出口：`buildSettingsHooks` · `gateEnrich` · `hookStatus` · `installHook` · `keywords` · `looksLikeCodeQuestion` · `uninstallHook`（共 7 个）
- 符号规模：函数 10 · 常量 6 · 共 16 个符号
- 入口分：2（一层深；扇入后 25%）
- 外部依赖：`fs` · `path` · `url`（共 3 个）
- 未解析的引用：无

## 06 坑与边界

- 钩子抛错就会挡住用户 prompt，run 分支必须包 try/catch 并保证 exit(0) @ lib/lorehook.js
- 中文没有词边界，停用词只能当分隔符 replace 成空格再切词，英文才能整词 filter @ lib/lorehook.js
- 注入档命中靠关键词正则，问法不含信号词就静默不注入，别指望语义理解 @ lib/lorehook.js
- 认 hook 靠命令串里含 lorehook.js 这段标记，路径写死了就再也识别不到 @ lib/lorehook.js
- 重装先按标记删旧组再 push，别人配的 UserPromptSubmit 组必须原样留着 @ lib/lorehook.js

## 07 决策史

<!-- LORE_JOURNAL:START -->
- **feat(lorehook): three-tier consumption hook (soft default / notice / inject) — opt-in UserPromptSubmit** — CLAUDE.md resident is session-level and gets diluted in long chats. (b096fc9, 2026-06-13)
<!-- LORE_JOURNAL:END -->
