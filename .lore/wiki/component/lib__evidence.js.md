---
title: lib/evidence.js
summary: 证据账本：每条人向结论的来源、锚点与置信都可查
last_updated: 2026-12-12
code_sha: b52fbe1
atoms: 3
commits: 3
map_fp: 3b7acaa0522fced3eb955149e5bcd5b69496adf1c7734751fd32c0db4dbe1a23
glossary_fp: abfa660e0f3110d1e221844226a70289c8d731ccb1be8c3eb6a13edfc86da424
module: lib/evidence.js
layer: 1
layer_name: 编排层
tour_step: 0
---

# lib/evidence.js

> 编排层 · 不在路线里 · 扇入 1 / 扇出 3

## 01 一句话

证据账本：每条人向结论的来源、锚点与置信都可查

## 02 可以把它想成

**像一叠带批注的会议纪要：每条决议后面钉着出处、定位和谁拍板，没钉的明写「未验证」，绝不替它编一个。**

这个比方在哪里不成立：像法有两处会失效：一是未署名确认属于「整本纪要的记录层」，不算在某一条决议头上；二是带行号的定位像会漂的页码钉，只能钉到文件，不能当确切位置。

## 03 30 秒看懂

lib/evidence.js 把 journal 里 kind 为 decision/rejected/correction 的原子汇成一张账本：每条结论列时间、来源、定位、置信、确认人。定位取自 refs.anchors，缺锚点显式标「未验证」，不猜不回填；噪音 high 标「低置信」，两者独立可同时成立。噪音分级与 doctor 同源走 lib/noise.js 全集分类器；未署名确认按记录数统计走 lib/confirm.js。带行号锚点只渲染成文件级定位并注明可能漂移。只读 journal，不写 .lore，不 import human.js。

## 04 它在全局里的位置

- 层：编排层（依赖深度第 2 层）
- 深度：1 · 扇入 / 扇出：1 / 3
- 路线：不在路线里

| 关系 | 模块 | 说明 |
| --- | --- | --- |
| 它用谁 | `lib/confirm.js` · `lib/journal.js` · `lib/noise.js` | 本模块 import 的模块（顺着依赖读的下一步） |
| 谁用它 | `lib/cli.js` | 依赖本模块的模块（入边） |
| 它用到的外部包 | `path` | 本模块 import 的外部包（不计入扇入 / 扇出） |

## 05 入口与约定

- 源文件：`lib/evidence.js`
- 解析：已抽取（js）
- 对外出口：`CONFIDENCE_LEVELS` · `EVIDENCE_KINDS` · `EVIDENCE_SCHEMA_VERSION` · `anchorLocation` · `anchorsOf` · `confidenceOf` · `countEvidence` · `evidenceEntries` · `evidenceReport` · `formatEvidence` · `isEvidenceAtom`（共 11 个）
- 符号规模：函数 8 · 常量 6 · 共 14 个符号
- 入口分：2（一层深；扇入后 25%）
- 外部依赖：`path`（共 1 个）
- 未解析的引用：无

## 06 坑与边界

- 噪音判定必须在原子全集上跑，重复摘要是集合性质，逐条判会和 doctor 得出两套结果 @ lib/noise.js
- 带行号的锚点实测 100% 漂移，只能渲染成文件级定位并注明可能已漂 @ lib/evidence.js
- 缺 refs.anchors 必须显式标未验证，不猜、不回填、不省略该行 @ lib/evidence.js
- 未验证与低置信是两个独立维度，同时成立时两个都要显示 @ lib/evidence.js
- 未署名确认按确认记录数统计，不按账本行数算 @ lib/confirm.js
- 账本只读 journal，不写 .lore 任何字节，也不 import human.js @ lib/evidence.js
- 排序靠 ts 加 id 稳定排，别依赖文件遍历顺序也别读挂钟 @ lib/evidence.js

## 07 决策史

<!-- LORE_JOURNAL:START -->
- **feat(evidence,resident): 锚点口径统一到文件级 —— 行号不参与判定** — owner 2026-10-19 拍板：只认文件级 fn @ file，行号不参与判定。 (fa499f0, 2026-10-19)
- **fix(confirm,doctor,evidence): ① 期审计修复 —— 🔴D1 确认来源可证 + D2/D3/D4/D9** — 🔴D1：lore confirm 的 confirmed_by 默认从 'owner' 改为 'unattributed'，新增 via 字段； (70534bc, 2026-09-09)
- **feat(confirm,evidence,cli,doctor): ① 期 S3+S4 —— 确认闭环 + 证据账本** — S3（42/42）：lib/confirm.js（确认记录 kind:confirmation、有效状态派生、findAtom/confirmAtom/ (c8aadfd, 2026-09-09)
<!-- LORE_JOURNAL:END -->
