# lore v1.0.0 交付说明（2026-12-05）

> 一句话：wiki 从「AI 重写整页」改成「程序算骨架 + AI 只写四段」，43 个模块页全部生成、页页过闸、fresh clone 直接可读。

## 现在能做什么

```bash
node lib/map.js .lore                # 算地图（零 AI）
node lib/sync.js plan .lore          # 看哪些页要动（零 AI）
node lib/sync.js write .lore --max-pages 5   # AI 只写四段
node lib/sync.js finalize .lore      # 引擎拼页面（零 AI）
node lib/cli.js lint .lore           # 五道闸
node lib/cli.js glossary .lore --max 20      # 术语表（AI 写人话）
node lib/cli.js coldread .lore --home        # 冷读者复述
node lib/serve.js start --lore .lore --port 7821 --node   # 打开 http://127.0.0.1:7821/site/
```

## 实测读数

| 指标 | 数值 |
|---|---|
| 页面 | 43/43，缺页 0，模块页告警 0 |
| 术语表 | 35 条（含闸门回流 13 条） |
| AI 产出量 | 平均 409 字/页（摘要 27 / 30 秒 262 / 坑 5.5 条） |
| 单页耗时 | 平均 18.9 秒，成功率 ~92%（超限重试后） |
| 保鲜 | `sync plan` 零 AI（成本账本字节不变） |
| 零越界 | 默认不动 AGENTS.md/.mcp.json（`resident.refresh` 显式开关） |
| 决策史 | journal 575 原子不变，页面 07 节由引擎物化 |
| fresh clone | 43 页齐全，`/site/` 200、manifest 200、map/glossary 200 |
| 全量测试 | 855 项 / 853 过（2 条既有 doctor 自指金丝雀） |

## 冷读者实测（第 1 条验收的依据）

复述全部准确（5/5），例如：

- `lib/sync.js`：「编排同步三段：plan 只看地图与门禁列工单，write 让 AI 只写四段，finalize 零 AI 机械组装成页并重建索引。」
- `lib/map.js`：「用内置抽取器把源码解析成依赖图，按深度分三层，从最高分入口 BFS 生成最多 15 步路线写入 map.json。」

但判定 5/5 全红——因为「`confusing` 非空即红」对正常页等于必失败。这是规格预料内的误报，首版只记 warn 不阻断（本次已把实现改回 warn-only）。

## 已知问题

1. **冷读者阈值待裁决**（≥3 条才红 / 只看术语违规 / 维持现状）——需要 owner 拍板。
2. **mcode schema 严格**：摘要 40 字、30 秒 300 字是硬限制，超了整页失败（已有一次重试，成功率 ~92%）。
3. **journal 历史噪音**：127 条 trailer-only 原子（老提交只带 `Co-Authored-By`），不是页面问题。
4. **05 节「对外函数表」缺失**：需要 map.json 带 `exports`，属于 P5 知识图谱范围。

## 未推送

本地 tag `v1.0.0`，`origin/main..HEAD` 有 40+ 提交未推送——按 owner 决定，等验证后再推。
