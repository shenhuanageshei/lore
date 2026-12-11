// plugin/dsh/lib/tools.mjs —— 六个只读工具的手搓定义（lore 的 DSH 原生插件面）。
//
// 依据：计划 §7.19.3（设计 B）。手搓 tool 对象 = { name, description, parameters(JSON Schema), execute }，
// 与 DSH 真实插件同款；**刻意不 import @deepseek-ai/dsh-tools**（junction 安装会被 realpath 化，
// 包内相对引用才会 ERR_MODULE_NOT_FOUND）。
//
// 模块解析（评审 #3，写死）：本文件用**相对 import** 回仓根 —— ../../../lib/payloads.js、
// ../../../lib/loregraph.js。前置条件：插件必须从 lore 仓库**以 link: 方式安装**
// （node_modules/@dsh-external/dsh-lore → <lore>/plugin/dsh，Node 会 realpath 回来），相对路径才成立；
// 若将来发包到 npm 单独分发，需把 lib/ 一并打包或改为显式 loreRoot 配置——本期不做。
//
// 只读承诺：六个工具只读 .lore 下的数据源；插件代码**零写盘**（不写文件、不建目录）。
//   注意 lore_page：payloads 的整档读默认会记读态（写 .lore/.state/reads.json，MCP 面的既有行为），
//   本插件传 { readstate: false } 关掉它——只读宿主面不许写盘，也不注入 relatedUnread。
//
// 失败面：单次调用错误（未知模块 / 页 / 节、越界路径）→ 返回**错误文本**，不抛给宿主
//   （工具层自己判定 isError）；数据源缺失 / 损坏仍返回既有 notice / degradation 载荷。
//
// 宿主契约（计划 §7.19.3 第 1 条记录的 `async execute`）：六个工具的 execute 一律声明为 async，
//   返回值仍是「JSON 文本 / 一句人话提示」字符串（包成 Promise），语义与返回内容逐字不变。
import { join } from 'node:path';
import { buildGraphPayload } from '../../../lib/loregraph.js';
import {
  mapPayload, tourPayload, glossaryPayload, pagePayload, askPayload,
} from '../../../lib/payloads.js';
import { resolveRepoRoot } from './resolve.mjs';

// 工作区根拿不到时给调用方的**一句人话**（计划 §7.19.3 第 1 步）。逐字固定，便于宿主/测试识别。
export const REPO_MISSING_MESSAGE = '无法确定当前项目目录：请传 repo=<项目根>';

// 非法 repo 参数（非 null/undefined 但**不是字符串**，如数字 / 对象）的**可识别**提示。
//   非法参数不是「未提供」：绝不静默回落到宿主会话 cwd / loreRoot（本仓口径：非法参数不静默回落）。
export const REPO_INVALID_MESSAGE = 'repo 必须是字符串路径：请传 repo=<项目根>（字符串，绝对路径或相对宿主会话 cwd）';

const repoParam = {
  type: 'string',
  description: '项目根（可选；缺省取宿主会话的 cwd，绝不回落进程目录）',
};

const moduleParam = {
  type: 'string',
  description: '模块 id（如 lib/hook.js）；给了只查该模块的上游/下游',
};

// 统一返回面：载荷 → JSON 文本；调用错误 → 错误文本（不抛）。
function asText(build) {
  try {
    return JSON.stringify(build());
  } catch (e) {
    return String(e?.message ?? e);
  }
}

// makeLoreTools({ loreRoot }) → 恰好六个工具对象（数组顺序与计划 §7.19.3 一致）。
//   loreRoot：可选的**显式默认项目根**（绝对路径，不含 .lore 后缀）——只在每次调用的 repo 参数与
//   宿主会话 cwd 都拿不到时兜底；传 null / 省略则不兜底（返回 REPO_MISSING_MESSAGE）。
//   它**不是** process.cwd()：绝不把进程目录当项目根。
export function makeLoreTools({ loreRoot = null } = {}) {
  // 用同一个纯函数解析配置兜底：相对路径没有锚点 → 解析为 null（不偷偷用 cwd 当锚）。
  const fallbackRoot = typeof loreRoot === 'string' && loreRoot.trim()
    ? resolveRepoRoot({ repoArg: loreRoot, agentCwd: null })
    : null;

  // 非法 repo 判定与 resolve.mjs 同口径：null / undefined = 未提供；非字符串 = 非法。
  const hasInvalidRepo = (args) => args != null && args.repo != null && typeof args.repo !== 'string';

  const loreDirOf = (args, exec) => {
    const root = resolveRepoRoot({
      repoArg: args?.repo,
      agentCwd: exec?.agent?.session?.header?.cwd,
    }) ?? fallbackRoot;
    return root ? join(root, '.lore') : null;
  };

  const tools = [
    {
      name: 'lore_graph',
      description: '仓库图查询（只读）：模块 / 层 / 依赖边 / 路线 / 未解析引用。传 module 只查该模块的上游与下游；不传返回全图。与 lore_map 同一份 .lore/map.json 与同一套 6,000 字符预算闸；数据源缺失返回 notice，损坏返回 degradation（仍返回可用骨架）。',
      parameters: { type: 'object', properties: { module: moduleParam, repo: repoParam } },
      async execute(args, exec) {
        if (hasInvalidRepo(args)) return REPO_INVALID_MESSAGE;
        const loreDir = loreDirOf(args, exec);
        if (!loreDir) return REPO_MISSING_MESSAGE;
        return asText(() => buildGraphPayload(loreDir, args ?? {}));
      },
    },
    {
      name: 'lore_map',
      description: '仓库地图（只读）：模块 / 层 / 依赖边（谁用谁）/ 路线 / 入口 / 未解析引用。传 module 查单个模块的上游（谁用它）与下游（它用谁）；不传返回全图。全图输出有 6,000 字符预算，超了按优先级丢字段/截条目并在 truncated 里报被丢数量。',
      parameters: { type: 'object', properties: { module: moduleParam, repo: repoParam } },
      async execute(args, exec) {
        if (hasInvalidRepo(args)) return REPO_INVALID_MESSAGE;
        const loreDir = loreDirOf(args, exec);
        if (!loreDir) return REPO_MISSING_MESSAGE;
        return asText(() => mapPayload(loreDir, args ?? {}));
      },
    },
    {
      name: 'lore_tour',
      description: '阅读路线（只读）：从入口模块顺着依赖读到出口，每步一句 why，并附入口打分。理解架构、不知道从哪读起时先调它。输出有 6,000 字符预算，超了按路线前缀截断并在 truncated 里报被丢步数。',
      parameters: { type: 'object', properties: { repo: repoParam } },
      async execute(args, exec) {
        if (hasInvalidRepo(args)) return REPO_INVALID_MESSAGE;
        const loreDir = loreDirOf(args, exec);
        if (!loreDir) return REPO_MISSING_MESSAGE;
        return asText(() => tourPayload(loreDir));
      },
    },
    {
      name: 'lore_page',
      description: '取单个活文档页面（只读；每页 8 节）。id 接受 page:<axis>/<id>、<axis>/<id>、模块 id（如 lib/hook.js）或 wiki 相对 path；section 只取单节（如 "07 决策史"）；view="agent" 只留机制骨架 + 决策史指针（省约 60%）。单页上限 20,000 字符，超了按节边界截断并列出被丢节标题。本插件不记读态、不写盘。',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: '页面 id / 模块 id / wiki 相对 path' },
          section: { type: 'string', description: '只取单节（节号或节标题）' },
          view: { type: 'string', enum: ['agent', 'full'], description: 'agent=骨架式部分读；full=整档读（与不传等价）' },
          repo: repoParam,
        },
        required: ['id'],
      },
      async execute(args, exec) {
        if (hasInvalidRepo(args)) return REPO_INVALID_MESSAGE;
        const loreDir = loreDirOf(args, exec);
        if (!loreDir) return REPO_MISSING_MESSAGE;
        return asText(() => pagePayload(loreDir, args ?? {}, { readstate: false }));
      },
    },
    {
      name: 'lore_ask',
      description: '关键词检索活文档（只读）：命中页/节并带节内容切片（比读源码省 token，且含源码没有的决策史）。返回 { hits: [...] }；命中数封顶 8 条、输出另有 6,000 字符预算，超了按 score 保留前缀并在 truncated 里报被丢条数与真实命中数。',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: '检索词（实词；中文连写可用空格分隔）' },
          repo: repoParam,
        },
        required: ['query'],
      },
      async execute(args, exec) {
        if (hasInvalidRepo(args)) return REPO_INVALID_MESSAGE;
        const loreDir = loreDirOf(args, exec);
        if (!loreDir) return REPO_MISSING_MESSAGE;
        return asText(() => askPayload(loreDir, args ?? {}));
      },
    },
    {
      name: 'lore_glossary',
      description: '术语表（只读）：每个专业词一句人话、出现在哪些页面、来源（代码/配置/比喻）。可传 query 过滤、source 筛来源。输出有 6,000 字符预算，超了按词频保留前缀并在 truncated 里报被丢条数；术语表损坏返回 degradation 并可用 query 收窄。',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: '按词/释义过滤' },
          source: { type: 'string', enum: ['code', 'config', 'metaphor', 'other'], description: '按来源筛选' },
          repo: repoParam,
        },
      },
      async execute(args, exec) {
        if (hasInvalidRepo(args)) return REPO_INVALID_MESSAGE;
        const loreDir = loreDirOf(args, exec);
        if (!loreDir) return REPO_MISSING_MESSAGE;
        return asText(() => glossaryPayload(loreDir, args ?? {}));
      },
    },
  ];
  return tools;
}
