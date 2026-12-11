// lib/mcp.js —— 零依赖 stdio MCP server（newline-delimited JSON-RPC 2.0）。
// P4 工具收敛为五个：lore_tour / lore_map / lore_glossary / lore_page / lore_ask。
//   · lore_neighbors 删除（能力并入 lore_map：传 module 查单个模块的上游/下游）。
//   · 数据源：.lore/map.json（模块/层/边/路线）+ .lore/glossary.json + .lore/wiki/.manifest.json（节索引）。
//   · 每次调用现读（post-commit 之后无需重启 MCP）。
// t-34（计划 §7.8）：四个聚合工具一律过输出预算闸（lib/outcap.js，6,000 字符）；
//   lore_page 独立上限 20,000 字符、按节边界截断；数据源坏了走 degradation（fail-open，isError:false），
//   输入错误（未知模块/页/工具、越界路径）仍 isError:true。
//   四类降级语义不许混：ENOENT → notice；坏 JSON / 结构不合规 → degradation；其它 IO → degradation；
//   输入错误 → isError。字段缺失/类型错 → 该字段记 degradation，绝不用 ?? [] 静默当成「没有」。
//
// §7.19.2（S1）：载荷构建整体迁到 **lib/payloads.js**（宿主无关、零 stdio）——本文件只剩
//   stdio 框架（readline + JSON-RPC）、TOOLS 描述、isError 映射，以及 hintForSources 的兼容再导出
//   （test/mcp.test.js 直接 import 它做组合单测）。工具行为的唯一实现在 lib/payloads.js，
//   本文件不再持有任何载荷逻辑，避免 MCP 与宿主插件两个面各写一套。
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';
import {
  mapPayload, tourPayload, glossaryPayload, pagePayload, askPayload, hintForSources,
} from './payloads.js';

// 兼容面：旧调用方（test/mcp.test.js）从本模块 import hintForSources；实现在 lib/payloads.js。
export { hintForSources };

// loreDir 在模块加载时按进程 cwd 定下（MCP server 由宿主以仓库为 cwd 起；post-commit 之后无需重启）。
// 插件面**不**走这条路径：它按显式 repo / 宿主会话 cwd 解析，绝不回落 process.cwd()（计划 §7.19.3）。
const LORE_DIR = join(process.cwd(), '.lore');

const VERSION = (() => {
  try {
    const p = join(dirname(fileURLToPath(import.meta.url)), '..', 'package.json');
    return JSON.parse(readFileSync(p, 'utf8')).version ?? '0';
  } catch { return '0'; }
})();

// 描述按触发词优化：让冷启动 agent 在工具选择时知道「这类问题先来这里」。
// t-34：预算与降级行为写进描述 —— 模型可见契约必须与实现一致。
const TOOLS = [
  {
    name: 'lore_tour',
    description: '先建框架的第一步：返回本仓库的阅读路线（从入口模块顺着依赖读到出口，每步一句 why），以及入口打分。理解架构/不知道从哪读起时先调它。输出有 6,000 字符预算：超了按路线前缀截断并在 truncated 里报被丢步数。',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'lore_map',
    description: '仓库地图：模块 / 层 / 依赖边（谁用谁）/ 未解析引用。传 module 查单个模块的上游（谁用它）与下游（它用谁）；不传则返回全图。查模块归属、影响面、上下游时用它（替代已删除的 lore_neighbors）。全图输出有 6,000 字符预算：超了先丢低价值字段、再按重要性截断条目，并在 truncated 里报被丢字段与被丢条数；数据源坏了返回 degradation（isError 仍为 false）。',
    inputSchema: { type: 'object', properties: { module: { type: 'string' } } },
  },
  {
    name: 'lore_glossary',
    description: '术语表：每个专业词一句人话、出现在哪些页面、来源（代码/配置/比喻）。统一词汇、解释黑话、确认某词在本仓的准确含义时用它；可传 query 过滤、source 筛来源。输出有 6,000 字符预算：超了按词频保留前缀并在 truncated 里报被丢条数；术语表坏了返回 degradation（isError 仍为 false），此时可用 query 收窄范围。',
    inputSchema: { type: 'object', properties: { query: { type: 'string' }, source: { type: 'string', enum: ['code', 'config', 'metaphor', 'other'] } } },
  },
  {
    name: 'lore_page',
    description: '取单个页面（每页 8 节：01 一句话 / 02 类比 / 03 30 秒 / 04 位置 / 05 入口 / 06 坑 / 07 决策史 / 08 术语）。id 接受 page:<axis>/<id>、<axis>/<id>、模块 id（如 lib/hook.js）或 wiki 相对 path；section 只取单节（如 "07 决策史" / "06"）；view="agent" 只留机制骨架 + 决策史指针，省约 60% token（部分读）；view="full" 与不传 view 等价（整档读，显式声明而已）。单页内容上限 20,000 字符：超了按节边界截断（不切在节中或代码块中），truncated.content.droppedSections 列出被丢的节标题。不带 section 且 view 不是 "agent" 的整档读会记一次已读（.lore/.state/reads.json，只记能映射到地图模块 id 的页），并在 relatedUnread 里附最多 3 个「关联但还没读」的邻居页（含多跳间接相关，每对关系最多提醒 2 次；无候选时不输出该字段）；带 section 或 view="agent" 的部分读不记已读、不注入。',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        section: { type: 'string' },
        view: { type: 'string', enum: ['agent', 'full'] },
      },
      required: ['id'],
    },
  },
  {
    name: 'lore_ask',
    description: '关键词检索活文档：命中页/节（含节内容切片，比读源码省 token，且含源码没有的决策史）。理解架构、查模块职责、查「为什么/决策原因」时优先使用；query 用实词（中文连写可用空格分隔）。返回 { hits: [...] }（旧版返回裸数组，已改为对象）；命中数本身封顶 8 条、输出另有 6,000 字符预算：超出时按 score 保留前缀，并在 truncated 里用 {field:"hits",dropped,total} 报被丢条数与真实命中数。',
    inputSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
  },
];

function callTool(name, args) {
  if (name === 'lore_tour') return tourPayload(LORE_DIR);
  if (name === 'lore_map') return mapPayload(LORE_DIR, args);
  if (name === 'lore_glossary') return glossaryPayload(LORE_DIR, args);
  if (name === 'lore_page') return pagePayload(LORE_DIR, args);
  if (name === 'lore_ask') return askPayload(LORE_DIR, args);
  throw new Error('unknown tool: ' + name);                                // ④ 输入错误 → isError
}

function handle(msg) {
  const { id, method, params } = msg;
  if (method === 'initialize') {
    return { jsonrpc: '2.0', id, result: {
      protocolVersion: params?.protocolVersion ?? '2024-11-05',
      capabilities: { tools: {} },
      serverInfo: { name: 'lore', version: VERSION },
    } };
  }
  if (method === 'notifications/initialized' || method === 'initialized') return null;
  if (method === 'tools/list') return { jsonrpc: '2.0', id, result: { tools: TOOLS } };
  if (method === 'tools/call') {
    try {
      const payload = callTool(params?.name, params?.arguments ?? {});
      return { jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: JSON.stringify(payload) }] } };
    } catch (e) {
      return { jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: String(e?.message ?? e) }], isError: true } };
    }
  }
  if (id === undefined) return null;                       // 未知 notification
  return { jsonrpc: '2.0', id, error: { code: -32601, message: 'method not found: ' + method } };
}

const rl = createInterface({ input: process.stdin });
rl.on('line', (line) => {
  const t = line.trim();
  if (!t) return;
  let msg;
  try { msg = JSON.parse(t); } catch { return; }          // 忽略坏行
  const reply = handle(msg);
  if (reply) process.stdout.write(JSON.stringify(reply) + '\n');
});
// stdin EOF → readline 'close' → event loop 空 → 进程自然退出（Node 退出时 flush stdout）。
// 不用 process.exit(0)：会截断未 drain 的 stdout pipe，集成测试可能丢最后一条回复。
