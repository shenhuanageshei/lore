---
title: lib/backend.js
summary: 把重写页面的活派给外部 CLI 写手，并管好 spawn、引号、超时与故障分类。
last_updated: 2026-12-27
code_sha: 85d0c7e
atoms: 17
commits: 17
map_fp: 7fb9890699ea1b33c4a334ec25e09360d5ea6687083974a0af7f9d97b403e7e0
glossary_fp: 29559c8e487028624f280ebb53ba0a70852f48d7d7f184e1219d81a43ecc5622
module: lib/backend.js
layer: 1
layer_name: 编排层
tour_step: 5
---

# lib/backend.js

> 编排层 · 路线第 5 步 · 扇入 6 / 扇出 0

## 01 一句话

把重写页面的活派给外部 CLI 写手，并管好 spawn、引号、超时与故障分类。

## 02 可以把它想成

**像一间写手调度台：每种 CLI 是一个写手，这里只管按顺序叫人、把稿子递进去、把稿子接回来，并判断该不该换下一个写手。**

这个比方在哪里不成立：写手本人的判断力不在这里管——这里只保证「叫得醒、递得准、接得干净、坏得能分类」；页面好不好由写手模型和 lib/write.js 的四段校验决定。

## 03 30 秒看懂

lib/backend.js 是写手后端层：lore 不自己写页面，把「重写这一页」包装成一次外部 CLI 调用再收回结果。

造 prompt：axisPrompt 按档位拼指引，只输出 frontmatter 加正文、绝不写盘。选写手：探测装好且已登录的 CLI，拼成 failover 链（默认 mcode + dsh，mcode 走 JSON schema）。跑子进程：prompt 走 stdin、答案走 stdout、诊断走 stderr；Windows 的 .cmd/.bat 垫片必须过 cmd.exe。判失败：只有 unavailable 才换写手，其余原样报错。

## 04 它在全局里的位置

- 层：编排层（依赖深度第 2 层）
- 深度：1 · 扇入 / 扇出：6 / 0
- 路线：第 5 步（编排层 · 扇入 6 · 依赖深度第 2 层）

| 关系 | 模块 | 说明 |
| --- | --- | --- |
| 它用谁 | 无 | 本模块 import 的模块（顺着依赖读的下一步） |
| 谁用它 | `lib/cli.js` · `lib/doctor.js` · `lib/pipeline.js` · `lib/runner.js` · `lib/sync.js` · `server.js` | 依赖本模块的模块（入边） |
| 它用到的外部包 | `child_process` · `fs` · `os` · `path` | 本模块 import 的外部包（不计入扇入 / 扇出） |

## 05 入口与约定

- 源文件：`lib/backend.js`
- 解析：已抽取（js）
- 对外出口：`BACKEND_ORDER` · `BackendError` · `DEFAULT_ENABLED` · `DIAG_KEEP` · `PROBE_REASON_KINDS` · `WRITER_BRIDGE_ENV` · `WRITER_BRIDGE_PROBE_TIMEOUT_MS` · `WRITER_BRIDGE_VIA` · `WRITER_TOKEN_ENV` · `WRITER_TOKEN_HEADER` · `axisPrompt` · `backendFor` …共 34 个（已列前 12 个）
- 符号规模：函数 38 · 常量 14 · 类 1 · 共 53 个符号
- 入口分：1（一层深）
- 外部依赖：`child_process` · `fs` · `os` · `path`（共 4 个）
- 未解析的引用：无

## 06 坑与边界

- mcode 的 --timeout 必须带单位（如 240s），裸数字被当缺省值，5.5 秒就报超时 @ mcodeTimeoutDuration @ lib/backend.js
- Windows 的 .cmd/.bat 垫片必须走 shell:true，Node 24 对 shell:false 直接同步抛 EINVAL，装好的后端也被判不可用 @ needsShell @ lib/backend.js
- shell:true 时 Node 不替参数加引号，路径里的空格会把一个参数拆成两个 @ shellQuote @ lib/backend.js
- mcode 的 --diagnostics-dir 必须是空目录，复用同一目录第二次调用必失败 @ freshDiagnosticsDir @ lib/backend.js
- schema 走临时文件而非内联 JSON，shell 模式下路径加 JSON 两层引号会被 cmd.exe 撕开 @ mcodeBackend @ lib/backend.js
- claude 的 prompt 必须紧跟 -p，放在 --allowedTools 之后会被可变参数吞成工具名 @ claudeBackend @ lib/backend.js
- 失败原因优先取 stderr，err.message 只是命令行回显、不含退出原因 @ classify @ lib/backend.js
- dsh 的 stderr 混着几百行 reasoning，整段喂给 classify 会被噪音里的偶然字样误判成 auth 类 @ dshBackend @ lib/backend.js
- codex 的 --output-last-message 残留文件会被下一轮误当本轮输出，前后都要删 @ codexBackend @ lib/backend.js
- 只有 unavailable 类的错才允许换下一个后端，页面或输出问题换写手等于掩盖问题 @ BackendError @ lib/backend.js

## 07 决策史

<!-- LORE_JOURNAL:START -->
- **feat: DSH 斜杠命令、写手模型修复与 wiki 提速；改用 MITNA 许可** (f752598, 2026-12-23)
- **fix(t-88): 空答案自证字段名 —— engine /api/ask/ai 原样透传 detail（stopReason/sampleChunkKeys/textDeltaKeys/chars）；插件对 text-delta 恒带 textDeltaKeys（前3块键名并集，绝不含值）** — 插件 202/202、server 80/80；真机待重启后读取真实键名。 (3591ad7, 2026-12-12)
- **fix(t-80): 切写手立即重渲染（模型下拉当场按新写手重算）+ 空答案不再当成功（桥统计块类型，reasoning-only/空白→empty-answer；/api/ask/ai 绝不 ok:true+空串）** — shell 79/79、server+backend 129/129、插件 162/162。 (bce2992, 2026-12-12)
- **fix(t-78): dsh 探测分类补 bin-missing（空输出/本地化文案收敛，文案含 dsh+PATH）；壳资源自动版本化（index.html 注入 shell.mjs 指纹，改壳后刷新即生效，EOF 无占位符时退化无参数）** — backend+server+shell 196/196；真机 probe dsh → kind=bin-missing；服务端已注入 shellModuleUrl(013f18e3)。 (18cc00e, 2026-12-12)
- **fix(t-77): 设置页重渲染认未保存选择（writer/mode 不再被打回）、保存提示不被吞；探测输出按 GBK 兜底解码 + bin-missing 不依赖本地化文案；插件新增 /dsh-lore/llm/models 并挂载（宿主 llm 清单），writer/options 合并来源③** — 插件 161/161；shell+server+backend 192/192。 (74f28c3, 2026-12-12)
- **feat(t-76): dsh 写手改插件桥 —— 插件 /dsh-lore/write 用宿主 llm.stream 出文本（同源+令牌+体上限），引擎 LORE_WRITER_BRIDGE 走桥不 spawn、探测报 via=plugin-bridge、dsh 可选模型** — 插件+引擎 226/226；假桥实测 probe=true、post 返回文本。 (b4cd573, 2026-12-12)
- **fix(t-75): 首页空态补「现在刷新」按钮、writer/options 读 ~/.minimax/config.yaml 补 minimax 模型、dsh 探测原因分档（bin-missing 说人话）、节标题旁「改这节」排队入口** — shell+server+backend 172/172。 (92a3b9b, 2026-12-12)
- **fix(runner): 深度页的「机制档」字面量对齐 lint —— auto 档不再把机制档削掉** — prompt 只说「机制档」，而 lint（lintMissingMechanism）认的是字面量 `## 机制详解`—— (08b09f4, 2026-10-23)
- **fix(scope): 跨 root 同基名 deep 的源范围改取并集，不再 last-wins 丢覆盖** — config.deep 里两个不同 root 下的同名模块（m3_nlp/pipeline.py 与 (1badf70, 2026-10-20)
- **feat(backend): 新增 dsh 后端 —— auto 档不再依赖 claude code** — 背景：owner 明确不再用 Claude Code（2026-10-20）。但 lore 的 auto 档只有 (2133da3, 2026-10-20)
- **fix(backend): component 轴的 prompt 必须要求出图 —— 掐断 auto 档的自我破坏循环** — 问题：lib/backend.js 的 axisPrompt 里，flow 轴写了「顶部 mermaid 数据流图」、 (1c855a2, 2026-10-20)
- **feat(doctor,cost): ⓪ 期 S5+S6 —— 体检与捕获召回率 + 成本账本与预算闸** — S5 体检（lib/doctor.js + test/doctor.test.js，8/8）： (58b7958, 2026-09-09)
- **fix(backend): 探测预算 5s→20s —— CLI 冷启动 7.5s 会被误判「后端不可用」** — 实测：claude CLI 冷启动 `--version` 耗时 7.5s（claude 2.1.x），而 detectAvailableBackends (a69bda5, 2026-09-08)
- **fix(backend): 复审整改 —— maxBuffer 不误报 timeout / instruction 兜底 / codex 错误路径清理** — - classify：ERR_CHILD_PROCESS_STDIO_MAXBUFFER 先于 killed 判定——maxBuffer 溢出同样置 (f1a5fc4, 2026-09-08)
- **fix(backend): claude prompt 必须排在可变参数之前 —— auto 档每页必失败** — --allowedTools/--disallowedTools 是可变参数（<tools...>），prompt 放在它们之后会被 (cb277d9, 2026-09-08)
- **feat(runner): backend chain failover + sync.json backend field + console dropdown** (6de31c1, 2026-07-19)
- **feat(backend): claude/codex/opencode rewrite backends + detect/resolve chain** (456e4b6, 2026-07-19)
<!-- LORE_JOURNAL:END -->

## 08 本页用到的词

- `AI` —— 大模型：lore 用它生成术语、地图和页面正文
- `CLI` —— 命令行界面：在终端敲命令来操作 lore 的方式，比如 lore ask、lore sync 这类子命令。
- `END` —— 页面 HTML 注释里的 END 标记，和 START 成对，圈出自动生成的决策史那段内容的结尾。
- `LLM` —— 大语言模型，lore 靠它读源码并重写 wiki 页面
- `LORE_JOURNAL` —— 决策史占位令牌 LORE_JOURNAL 令牌，finalize 时展开成真正的决策史正文。
- `START` —— 页面 HTML 注释里的 START 标记，标出自动生成的决策史内容的开头，和 END 成对。
- `Windows` —— 微软的桌面操作系统，本项目需特殊处理其 .cmd 启动方式
- `backend` —— 写手后端：实际调用模型写页面正文的后端（mcode / dsh），对外提供 rewriteSegments 等接口。
- `cost` —— 每次 LLM 调用记一笔的成本账：token、耗时、调用数，供预算闸判断。
- `deep` —— 配置里 deep 声明的源文件级子模块，比 code_root 更细一层的深度页面。
- `doctor` —— 体检模块与 lore doctor 命令：只读检查 hook 指向、捕获率、断流天数等健康状况。
- `fs` —— Node 内置的文件系统模块 node:fs，读写本地文件用的。
- `journal` —— 记录层：.lore/journal 下只追加的 ndjson，存原子与确认记录。
- `mine` —— 挖掘命令：从 git 提交、changelog 等来源批量补写 journal 原子。
- `sync` —— lore 的同步流程（sync plan/write/finalize）：扫描仓库并刷新 wiki 页面与 manifest。
- `write` —— 写页产物：AI 生成的摘要/类比/30秒/坑点四段 JSON 中间产物。
