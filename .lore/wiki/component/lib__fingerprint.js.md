---
title: lib/fingerprint.js
summary: 给每页正文算指纹，判断内容有没有真变
last_updated: 2026-12-12
code_sha: b52fbe1
atoms: 1
commits: 1
map_fp: cf60d9f13220279a1c24c9b03899cab6bfef3b07ea2ede69074a3c2f6ab39818
glossary_fp: ee4f9c3af7d3a6c53cfd08469107ee74b846bb10f4f767efa8bfb18183dc2d39
module: lib/fingerprint.js
layer: 0
layer_name: 入口层
tour_step: 0
---

# lib/fingerprint.js

> 入口层 · 不在路线里 · 扇入 0 / 扇出 1

## 01 一句话

给每页正文算指纹，判断内容有没有真变

## 02 可以把它想成

**像给每页正文贴一张手纹贴纸：只认正文的纹路，日期、sha、状态块这些机械戳记一律不算。**

这个比方在哪里不成立：日期、sha、决策史、状态块改了它纹丝不动——那不是内容变了；哨兵区或换行格式变了它也不动。

## 03 30 秒看懂

lib/fingerprint.js 只做一件事：算正文指纹。它先摘掉 frontmatter、剔掉 LORE_*:START/END 哨兵区、把 CRLF 归一成 LF，再对剩下的正文做 sha256，产出 sha256: 开头的字符串。指纹表存在 <loreDir>/.state/fingerprints.json，由 readFingerprints / writeFingerprints 读写，属于本地可重建缓存、还被 gitignore。lib/manifest.js 用它比对某页正文是否真的被改过，从而决定要不要跑机械 finalize。

## 04 它在全局里的位置

- 层：入口层（依赖深度第 1 层）
- 深度：0 · 扇入 / 扇出：0 / 1
- 路线：不在路线里

| 关系 | 模块 | 说明 |
| --- | --- | --- |
| 它用谁 | `lib/manifest.js` | 本模块 import 的模块（顺着依赖读的下一步） |
| 谁用它 | 无 | 依赖本模块的模块（入边） |
| 它用到的外部包 | `crypto` · `fs` · `path` | 本模块 import 的外部包（不计入扇入 / 扇出） |

## 05 入口与约定

- 源文件：`lib/fingerprint.js`
- 解析：已抽取（js）
- 对外出口：`fingerprintsPath` · `proseHash` · `readFingerprints` · `writeFingerprints`（共 4 个）
- 符号规模：函数 4 · 常量 1 · 共 5 个符号
- 入口分：2（一层深；扇入后 25%）
- 外部依赖：`crypto` · `fs` · `path`（共 3 个）
- 未解析的引用：无

## 06 坑与边界

- 改 frontmatter 里的日期、sha、状态块不会让指纹变化，别拿它当内容变更信号 proseHash @ lib/fingerprint.js
- 哨兵区不剔除的话每轮同步指纹都变，缓存永远判为脏 proseHash @ lib/fingerprint.js
- Windows 的 CRLF 若不归一化成 LF，同一份正文会算出两个哈希 proseHash @ lib/fingerprint.js
- 指纹文件解析失败被静默吞掉当成空表，缓存损坏时看不出异常 readFingerprints @ lib/fingerprint.js
- 指纹表是本地可重建缓存、还被 gitignore，别把它当唯一真源 writeFingerprints @ lib/fingerprint.js

## 07 决策史

<!-- LORE_JOURNAL:START -->
- **feat(fingerprint): per-page prose fingerprint store (.state/fingerprints.json)** (69765ac, 2026-06-08)
<!-- LORE_JOURNAL:END -->

## 08 本页用到的词

- `CRLF` —— Windows 的行尾（回车+换行），算指纹前统一成纯换行，避免同内容算两份。
- `Windows` —— 微软的桌面操作系统，本项目需特殊处理其 .cmd 启动方式
