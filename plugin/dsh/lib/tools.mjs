// plugin/dsh/lib/tools.mjs —— 八个只读工具的手搓定义（lore 的 DSH 原生插件面）。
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
// 只读承诺：八个工具只读 .lore 下的数据源；插件代码**零写盘**（不写文件、不建目录）。
//   注意 lore_page：payloads 的整档读默认会记读态（写 .lore/.state/reads.json，MCP 面的既有行为），
//   本插件传 { readstate: false } 关掉它——只读宿主面不许写盘，也不注入 relatedUnread。
//
// 失败面：单次调用错误（未知模块 / 页 / 节、越界路径）→ 返回**错误文本**，不抛给宿主
//   （工具层自己判定 isError）；数据源缺失 / 损坏仍返回既有 notice / degradation 载荷。
//
// 宿主契约（计划 §7.19.3 第 1 条记录的 `async execute`）：八个工具的 execute 一律声明为 async，
//   返回值仍是「JSON 文本 / 一句人话提示」字符串（包成 Promise），语义与返回内容逐字不变。
//
// 结构（评审 #3 的 🔵 收口）：各 execute 原先是同一套「守卫 → 取 loreDir → asText」样板逐份复制；
//   现在只有一份 runTool，每个工具各自只声明 name / description / parameters + build 闭包。
//   t-52（计划 §7.22）再增 lore_context / lore_impact：载荷构建在 lib/payloads.js，与 payloads 测试
//   共用同一份地图夹具工厂；**MCP 面仍是五工具**（工具面允许不同，README / 规格分别陈述）。
//   **非法 repo 判定单一实现**：复用 resolve.mjs 的 isRepoArgInvalid / isRepoArgMissing，本文件不再自写。
import { join } from 'node:path';
import { buildGraphPayload } from '../../../lib/loregraph.js';
import {
  mapPayload, tourPayload, glossaryPayload, pagePayload, askPayload,
  contextPayload, impactPayload,
} from '../../../lib/payloads.js';
import { DEFAULT_IMPACT_DEPTH, DEFAULT_IMPACT_LIMIT } from '../../../lib/impact.js';
import { isRepoArgInvalid, isRepoArgMissing, resolveRepoRoot } from './resolve.mjs';

// 工作区根拿不到时给调用方的**一句人话**（计划 §7.19.3 第 1 步）。逐字固定，便于宿主/测试识别。
export const REPO_MISSING_MESSAGE = '无法确定当前项目目录：请传 repo=<项目根>';

// 非法 repo 参数（非 null/undefined 但**不是字符串**，如数字 / 对象）的**可识别**提示。
//   非法参数不是「未提供」：绝不静默回落到宿主会话 cwd / loreRoot（本仓口径：非法参数不静默回落）。
export const REPO_INVALID_MESSAGE = 'repo 必须是字符串路径：请传 repo=<项目根>（字符串，绝对路径或相对宿主会话 cwd）';

// **显式 repo 解析不出**（给了相对路径，但拿不到宿主会话 cwd）的**可区分**提示。
//   它不是「未提供」：绝不静默改用 loreRoot——那可能是完全不同的项目。
export const REPO_UNRESOLVED_MESSAGE = 'repo 是相对路径且拿不到宿主会话 cwd：请传绝对路径 repo=<项目根>';

const repoParam = {
  type: 'string',
  description: '项目根（可选；缺省取宿主会话的 cwd，绝不回落进程目录）',
};

const moduleParam = {
  type: 'string',
  description: '模块 id（如 lib/hook.js）；给了只查该模块的上游/下游',
};

// t-52：impact / context 的 module 是**必填**参数（同一个字段、不同语义），描述不复用上面的「可选」措辞。
const requiredModuleParam = {
  type: 'string',
  description: '模块 id（必填，如 lib/hook.js）',
};

const depthParam = {
  type: 'integer',
  minimum: 1,
  description: '影响面跳数上限（正整数；缺省 ' + DEFAULT_IMPACT_DEPTH + '）',
};

const limitParam = {
  type: 'integer',
  minimum: 1,
  description: '影响面最多返回多少个模块（正整数；缺省 ' + DEFAULT_IMPACT_LIMIT + '）',
};

// 统一返回面：载荷 → JSON 文本；调用错误 → 错误文本（不抛）。
function asText(build) {
  try {
    return JSON.stringify(build());
  } catch (e) {
    return String(e?.message ?? e);
  }
}

// makeLoreTools({ loreRoot }) → 恰好八个工具对象（前六个顺序与计划 §7.19.3 一致，t-52 的两个追加在后）。
//   loreRoot：可选的**显式默认项目根**（绝对路径，不含 .lore 后缀）——只在每次调用的 repo 参数与
//   宿主会话 cwd 都拿不到时兜底；传 null / 省略则不兜底（返回 REPO_MISSING_MESSAGE）。
//   它**不是** process.cwd()：绝不把进程目录当项目根。
export function makeLoreTools({ loreRoot = null } = {}) {
  // 用同一个纯函数解析配置兜底：相对路径没有锚点 → 解析为 null（不偷偷用 cwd 当锚）。
  const fallbackRoot = typeof loreRoot === 'string' && loreRoot.trim()
    ? resolveRepoRoot({ repoArg: loreRoot, agentCwd: null })
    : null;

  // 每次调用的解析结果：{ loreDir } 或 { error }。三条失败路径必须可区分：
  //   repo-invalid    显式 repo 类型非法；
  //   repo-unresolved 显式 repo 无法解析（相对路径 + 无 cwd）——**绝不**改用 fallbackRoot；
  //   repo-missing    repo 缺省且没有 cwd / fallbackRoot。
  //   ★ 只有 repo **缺省**时才允许落到 fallbackRoot（语义 bug 收口：显式但解析不出的 repo
  //     不等于「没传 repo」，静默换项目会让调用方以为 repo 生效了）。
  const loreDirOf = (args, exec) => {
    const repoArg = args?.repo;
    if (isRepoArgInvalid(repoArg)) return { error: 'repo-invalid' };
    const root = resolveRepoRoot({
      repoArg,
      agentCwd: exec?.agent?.session?.header?.cwd,
    });
    if (root) return { loreDir: join(root, '.lore') };
    if (!isRepoArgMissing(repoArg)) return { error: 'repo-unresolved' };
    return fallbackRoot
      ? { loreDir: join(fallbackRoot, '.lore') }
      : { error: 'repo-missing' };
  };

  // 八个工具共用的唯一一份执行序（守卫 → 取 loreDir → asText）；错误文本逐字不变。
  const runTool = (args, exec, build) => {
    const resolved = loreDirOf(args, exec);
    if (resolved.error === 'repo-invalid') return REPO_INVALID_MESSAGE;
    if (resolved.error === 'repo-unresolved') return REPO_UNRESOLVED_MESSAGE;
    if (resolved.error === 'repo-missing') return REPO_MISSING_MESSAGE;
    return asText(() => build(resolved.loreDir, args ?? {}));
  };

  // 单个工具 = 声明 name / description / parameters + build 闭包；execute 统一由 runTool 驱动。
  const defineTool = ({ name, description, parameters, build }) => ({
    name,
    description,
    parameters,
    async execute(args, exec) {
      return runTool(args, exec, build);
    },
  });

  return [
    defineTool({
      name: 'lore_graph',
      description: '仓库图查询（只读）：模块 / 层 / 依赖边 / 路线 / 未解析引用。传 module 只查该模块的上游与下游；不传返回全图。与 lore_map 同一份 .lore/map.json 与同一套 6,000 字符预算闸；数据源缺失返回 notice，损坏返回 degradation（仍返回可用骨架）。',
      parameters: { type: 'object', properties: { module: moduleParam, repo: repoParam } },
      build: (loreDir, args) => buildGraphPayload(loreDir, args),
    }),
    defineTool({
      name: 'lore_map',
      description: '仓库地图（只读）：模块 / 层 / 依赖边（谁用谁）/ 路线 / 入口 / 未解析引用。传 module 查单个模块的上游（谁用它）与下游（它用谁）；不传返回全图。全图输出有 6,000 字符预算，超了按优先级丢字段/截条目并在 truncated 里报被丢数量。',
      parameters: { type: 'object', properties: { module: moduleParam, repo: repoParam } },
      build: (loreDir, args) => mapPayload(loreDir, args),
    }),
    defineTool({
      name: 'lore_tour',
      description: '阅读路线（只读）：从入口模块顺着依赖读到出口，每步一句 why，并附入口打分。理解架构、不知道从哪读起时先调它。输出有 6,000 字符预算，超了按路线前缀截断并在 truncated 里报被丢步数。',
      parameters: { type: 'object', properties: { repo: repoParam } },
      build: (loreDir) => tourPayload(loreDir),
    }),
    defineTool({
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
      build: (loreDir, args) => pagePayload(loreDir, args, { readstate: false }),
    }),
    defineTool({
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
      build: (loreDir, args) => askPayload(loreDir, args),
    }),
    defineTool({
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
      build: (loreDir, args) => glossaryPayload(loreDir, args),
    }),
    defineTool({
      name: 'lore_context',
      description: '模块上下文包（只读）：改这段代码前先看它周围——层 / 扇入扇出 / 上游（谁依赖它）/ 下游（它依赖谁）/ 外部包 / 归属 wiki 页面是否存在 / 2 跳影响计数。module 必填；未知模块返回错误文本。输出有 6,000 字符预算，超了先整段丢 external、再按序裁 upstream / downstream，并在 truncated 里报 dropped/total。',
      parameters: {
        type: 'object',
        properties: { module: requiredModuleParam, repo: repoParam },
        required: ['module'],
      },
      build: (loreDir, args) => contextPayload(loreDir, args),
    }),
    defineTool({
      name: 'lore_impact',
      description: '模块影响面（只读）：谁会受这段代码影响——只走反向依赖（谁依赖我）做多跳 BFS，按跳数升序列出，并带环与真实总数。depth / limit 必须是正整数（缺省 ' + DEFAULT_IMPACT_DEPTH + ' / ' + DEFAULT_IMPACT_LIMIT + '），非法值返回错误文本；未知模块返回错误文本。输出有 6,000 字符预算，超了先丢 cycles 再裁 hits，并在 truncated 里报 dropped/total。',
      parameters: {
        type: 'object',
        properties: {
          module: requiredModuleParam,
          depth: depthParam,
          limit: limitParam,
          repo: repoParam,
        },
        required: ['module'],
      },
      build: (loreDir, args) => impactPayload(loreDir, args),
    }),
  ];
}
