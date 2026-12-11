# lore_graph 宿主接线指引（t-29）

> **2026-12-11 更新**：DSH 的正式安装方式改为 `plugin/dsh/` 的 Cordis 插件（六个工具），见计划 §7.19 与 README「在 DSH 里装 lore 插件」；下面的 `hostadapter` 片段仅适用于**非 DSH** 宿主。
>
> 这份文档给**要把它装进自己 DSH 部署的人**看（历史版本）。代码本身（`lib/loregraph.js` + `lib/hostadapter.js`）已交付并有契约测试；**自动安装不在本批范围内**——往运行中的宿主装插件属生产变更，由 owner 自己决定与执行。

## 1. 它是什么

`lore_graph` 是 MCP 之外的第二条**只读**入口：让宿主 agent 直接查图（模块 / 层 / 依赖边 / 路线 / 未解析），参数与 MCP 的 `lore_map` 同义（可选 `module`）。

| 面 | 入口 |
|---|---|
| MCP（已有） | `lib/mcp.js` 的 `lore_map` 等五工具 |
| 宿主原生工具（**DSH**） | **`plugin/dsh/` 的 Cordis 插件**（设计见计划 §7.19）：`ctx.tools.register` 注册六个只读工具，`lore_graph` 是其中之一 |
| 宿主原生工具（其它宿主 / 通用） | `lib/hostadapter.js` 的 `registerLoreGraph(host, opts)`（鸭式适配面，`inputSchema` 字段；**DSH 不走它**） |

两层共用同一份 `.lore/map.json` 与同一个预算闸（`lib/outcap.js`，6,000 字符），**不新增第二套图口径**。

## 2. 最小装配片段

```js
// 宿主插件入口（示意：按你宿主实际的 register 方式调整）
import { registerLoreGraph, unregisterLoreGraph } from 'lore/lib/hostadapter.js';

const handle = registerLoreGraph(host, { loreDir: '/abs/path/to/repo/.lore' });
// handle.registered === true  → 宿主里出现 lore_graph
// handle.registered === false → 看 handle.reason：
//   'host-surface-missing' = 宿主没有 tools.register（会打恰好一行 warn，不阻断装配）
//   'register-threw'       = 宿主的 register 抛错（同样一行 warn）

// 卸载（幂等，可重复调用）
unregisterLoreGraph(handle);
```

## 3. 为什么本批不自动装

- 往**正在运行的宿主**装插件会改变你的工具面，属于生产变更；owner 授权里明确留给你决定；
- 宿主插件源码在打包的 `app.asar` 内，本仓进程**读不到**——所以我们不猜它的内部 API，只对窄约定面（`host.tools.register`）编程；对不上就一行 warn 降级。

## 4. 装上后怎么验（三条，都能自己跑）

1. **工具出现**：在宿主里问一句「用 lore_graph 看看本仓地图」，应当能调到；或看宿主工具列表含 `lore_graph`。
2. **只读**：调一次后 `git status` 无变化、`.lore/` 下无新增文件（读态写在 `.lore/.state/` 的那是 t-32 的行为，本工具不写）。
3. **卸载零残留**：`unregisterLoreGraph(handle)` 后宿主工具列表不再有 `lore_graph`；重复卸载不报错。

## 5. 回滚

删掉装配那两行即可；`lib/hostadapter.js` / `lib/loregraph.js` 不写任何文件，也不注册全局副作用。

## 6. 已知边界（如实声明）

- **宿主 API 形状未在真机核验**：本仓只对 `host.tools.register({name, description, inputSchema, handler})`（返回值可选 `dispose`）编程；若你的宿主用别的注册形状，需要把这层适配器改薄一层。
- 账本 t-29 的「装上后出现 lore_graph」在**契约层**已验证（fake host 测试）；**真机安装**见 §7.19（DSH 插件安装步骤）。
