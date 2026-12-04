---
title: lib/registry.js
summary: 登记本机活跃 lore server 的中央 JSON 名录
last_updated: 2026-12-04
code_sha: b52fbe1
atoms: 1
commits: 1
module: lib/registry.js
layer: 1
layer_name: 编排层
tour_step: 0
---

# lib/registry.js

> 编排层 · 不在路线里 · 扇入 1 / 扇出 0

## 01 一句话

登记本机活跃 lore server 的中央 JSON 名录

## 02 可以把它想成

**像小区门房的名人录：谁在这儿办公就登记一条，离场就划掉**

这个比方在哪里不成立：只认门牌号（loreDir），不认人；同一个人换名字仍是同一条记录

## 03 30 秒看懂

registry.js 管一份叫 servers.json 的名单，放在 ~/.lore/ 下，用 homedir 拼路径，方便测试时把 home 指到临时目录。四个导出函数：registryPath 拼路径，listServers 读全量，registerServer 按 loreDir 去重后追加并写回，unregisterServer 按 loreDir 过滤掉再写回。读的时候文件不存在返回空数组，JSON 坏了也吞掉异常当空数组，绝不让脏数据把调用方带崩。写的时候先建目录再落盘，格式化成两空格缩进。

## 04 它在全局里的位置

- 层：编排层（第 2 层）
- 深度：2 · 扇入 / 扇出：1 / 0
- 路线：不在路线里

| 关系 | 模块 | 说明 |
| --- | --- | --- |
| 它用谁 | 无 | 本模块 import 的模块（顺着依赖读的下一步） |
| 谁用它 | `fs` · `lib/serve.js` · `os` · `path` | 依赖 / 触发本模块的模块（入边） |
| 同一层 | `lib/ask.js` · `lib/assemble.js` · `lib/atom.js` · `lib/backend.js` · `lib/config.js` · `lib/confirm.js` · `lib/cost.js` · `lib/doctor.js` · `lib/evidence.js` · `lib/fold.js` · `lib/glossary.js` · `lib/graph.js` · `lib/human.js` · `lib/init.js` · `lib/journal.js` · `lib/lint.js` · `lib/manifest.js` · `lib/map.js` · `lib/migrate.js` · `lib/mine.js` · `lib/noise.js` · `lib/note.js` · `lib/repos.js` · `lib/runner.js` · `lib/section.js` · `lib/serve.js` · `lib/source.js` · `lib/sync.js` · `lib/syncstate.js` · `lib/write.js` · `server.js` | 都属于「编排层」 |

## 05 入口与约定

- 源文件：`lib/registry.js`
- 解析：已抽取（js）
- 未解析的引用：无

## 06 坑与边界

- 以 loreDir 为唯一键，同目录重复登记会顶掉旧条目而不是报错 @ lib/registry.js
- JSON 解析失败被静默吞成空数组，脏数据会让整份名单看似被清空 @ lib/registry.js
- 写入无锁且先读后写，多进程同时登记可能互相覆盖 @ lib/registry.js
- 名单里的进程是否还活着由 serve.js 判定，registry 自己只存条目不管生死 @ lib/registry.js

## 07 决策史

<!-- LORE_JOURNAL:START -->
- **feat(registry): ~/.lore/servers.json server registry** (cb31cf4, 2026-06-07)
<!-- LORE_JOURNAL:END -->
