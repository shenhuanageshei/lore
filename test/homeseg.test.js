// test/homeseg.test.js —— 首页 AI 段：schema / prompt 生成 / 双后端同口径校验 / 防编造 / 缓存与失效 / 确定性回退
// 依据：实施计划 §7.3（HOME_SEGMENT_SCHEMA、防编造算法、缓存键 = 真材料哈希）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ALLOWED_TOKENS, CJK_ALLOWED_ADDITIONS, CJK_FIELD_MAX_DEFAULT, CJK_FIELD_MAX_PROSE,
  CJK_MIN_FIELD_CHARS, CJK_UNCOVERED_MAX, FALLBACK_ONELINER, FALLBACK_PAINPOINT,
  HOME_OUTPUT_SCHEMA, HOME_SEGMENT_SCHEMA, antiFabricationIssues, buildHomeBlocksGuide,
  buildHomeMaterial, buildHomePrompt, changedComponents, cjkCoverage, cjkFieldMaxFor,
  decisionTitlesForMaterial, deterministicHomeSegments, ensureHomeState, generateHome, hasCjk,
  homeCachePath, homeCopyCoverage, homeCopyFields, homeRejectPath, materialComponents, materialHash,
  parseHomeSegments, readHomeCache, readHomeReject, tokenizeHomeCopy, validateHomeSegments,
  writeHomeCache,
} from '../lib/homeseg.js';

const GOOD = {
  oneLiner: '把代码变成能读的活文档',
  painPoint: '新人读仓库时不知道从哪开始，也不知道为什么这么设计，于是只能全文搜索。',
  users: ['第一次读这个仓库的人', '维护它的开发者'],
  userFlow: [
    { title: '打开首页', desc: '先看一句话定位与它解决的痛点。' },
    { title: '读前 3 步', desc: '顺着阅读路线建立全局印象。' },
    { title: '点模块', desc: '在分层地图里看它用谁、谁用它。' },
    { title: '查决策', desc: '需要为什么时看决策史与锚点。' },
  ],
  dataFlow: [
    { title: '提交', desc: '一次 commit 触发决策捕获。' },
    { title: '记账本', desc: '决策原子追加进 journal。' },
    { title: '画地图', desc: '扫描源码算出模块与依赖。' },
    { title: '写四段', desc: '每个模块只写四小段人话。' },
  ],
};

// 默认 README 故意包含 GOOD 的每一句：防编造是「只能依据材料」，测试里的合规生成 = 材料里有的句子。
const GOOD_README = '# demo\n\n' + [
  GOOD.oneLiner, GOOD.painPoint, ...GOOD.users,
  ...GOOD.userFlow.map(s => s.title + '：' + s.desc),
  ...GOOD.dataFlow.map(s => s.title + '：' + s.desc),
].join('\n') + '\n';

function repoFixture({ readme = GOOD_README } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'lore-homeseg-'));
  execFileSync('git', ['init', '-q'], { cwd: root });
  execFileSync('git', ['config', 'user.email', 't@t'], { cwd: root });
  execFileSync('git', ['config', 'user.name', 't'], { cwd: root });
  writeFileSync(join(root, 'README.md'), readme);
  writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'demo', version: '1.0.0', description: '把代码变成活文档' }));
  const lore = join(root, '.lore');
  mkdirSync(join(lore, 'wiki'), { recursive: true });
  mkdirSync(join(lore, 'journal'), { recursive: true });
  mkdirSync(join(lore, '.state'), { recursive: true });
  const map = {
    version: 1,
    generated: { at: '2026-12-06T00:00:00Z', sha: 'abc1234' },
    modules: [
      { id: 'lib/a.js', sources: ['lib/a.js'], layer: 0, layerName: '入口层', fanIn: 0, fanOut: 1 },
      { id: 'lib/b.js', sources: ['lib/b.js'], layer: 1, layerName: '编排层', fanIn: 1, fanOut: 0 },
    ],
    edges: [], entryPoints: [], tour: [], unresolved: [],
  };
  writeFileSync(join(lore, 'map.json'), JSON.stringify(map, null, 2) + '\n');
  execFileSync('git', ['add', '.'], { cwd: root });
  execFileSync('git', ['commit', '-qm', 'init'], { cwd: root });
  return { root, lore, map };
}

const fakeBackend = (fn, name = 'mcode') => ({
  name, supportsSchema: true,
  rewriteSegments: fn ?? (async () => ({ text: JSON.stringify(GOOD), requestedModel: 'm', actualModel: 'm' })),
});
const quiet = () => {};

test('HOME_SEGMENT_SCHEMA：计划 §7.3 的字段与长度一字不差（单一真源）', () => {
  const s = HOME_SEGMENT_SCHEMA;
  assert.deepEqual(s.required, ['oneLiner', 'painPoint', 'users', 'userFlow', 'dataFlow']);
  assert.equal(s.additionalProperties, false);
  assert.deepEqual([s.properties.oneLiner.minLength, s.properties.oneLiner.maxLength], [8, 60]);
  assert.deepEqual([s.properties.painPoint.minLength, s.properties.painPoint.maxLength], [20, 120]);
  assert.deepEqual([s.properties.users.minItems, s.properties.users.maxItems], [2, 3]);
  assert.deepEqual([s.$defs.flow.minItems, s.$defs.flow.maxItems], [4, 6]);
  assert.deepEqual([s.$defs.flow.items.properties.title.minLength, s.$defs.flow.items.properties.title.maxLength], [2, 10]);
  assert.deepEqual([s.$defs.flow.items.properties.desc.minLength, s.$defs.flow.items.properties.desc.maxLength], [6, 40]);
  // 后端拿到的 schema 是 $ref 展开后的等价副本（$defs 不支持时的兜底）；长度约束原样。
  assert.equal(HOME_OUTPUT_SCHEMA.$defs, undefined);
  assert.equal(HOME_OUTPUT_SCHEMA.properties.userFlow.type, 'array');
  assert.equal(HOME_OUTPUT_SCHEMA.properties.userFlow.maxItems, 6);
});

test('validateHomeSegments：合法通过；多余字段 / 超长 / 步数 / 缺 desc 全拒（两后端同口径）', () => {
  assert.equal(validateHomeSegments(GOOD).ok, true);
  const bad = [
    { ...GOOD, extra: 'x' },
    { ...GOOD, oneLiner: '太短' },
    { ...GOOD, painPoint: '太短了' },
    { ...GOOD, users: ['只有一个'] },
    { ...GOOD, users: ['a', 'b', 'c', 'd'] },
    { ...GOOD, userFlow: GOOD.userFlow.slice(0, 3) },
    { ...GOOD, userFlow: [...GOOD.userFlow, ...GOOD.userFlow, ...GOOD.userFlow] },
    { ...GOOD, userFlow: [{ title: '太'.repeat(11), desc: '这是一段足够长的描述。' }, ...GOOD.userFlow.slice(1)] },
    { ...GOOD, dataFlow: [{ title: '提交', desc: '短' }, ...GOOD.dataFlow.slice(1)] },
    { ...GOOD, dataFlow: [{ title: '提交' }, ...GOOD.dataFlow.slice(1)] },
    { ...GOOD, dataFlow: [{ title: '提交', desc: '一次 commit 触发捕获。', extra: 1 }, ...GOOD.dataFlow.slice(1)] },
    { ...GOOD, oneLiner: undefined },
  ];
  for (const [i, obj] of bad.entries()) {
    const r = validateHomeSegments(obj);
    assert.equal(r.ok, false, 'case ' + i);
    assert.ok(r.errors.length > 0);
  }
  // 码点计数：40 个汉字的 desc 合法，41 个拒（比 UTF-16 计数更严）
  const long = { ...GOOD, dataFlow: [{ title: '提交', desc: '好'.repeat(40) }, ...GOOD.dataFlow.slice(1)] };
  assert.equal(validateHomeSegments(long).ok, true);
  const tooLong = { ...GOOD, dataFlow: [{ title: '提交', desc: '好'.repeat(41) }, ...GOOD.dataFlow.slice(1)] };
  assert.equal(validateHomeSegments(tooLong).ok, false);
});

test('prompt 由 schema 生成：长度上限来自 schema；README 超长必须标注截断', () => {
  const material = { title: 'demo', description: 'desc', version: '1.0.0', layers: ['入口层'], moduleCount: 2, decisionTitles: ['选 X 弃 Y'], readme: 'R'.repeat(7000), corpus: '' };
  const prompt = buildHomePrompt({ material });
  assert.match(prompt, /至少 8 字，最长 60 字/);
  assert.match(prompt, /至少 20 字，最长 120 字/);
  assert.match(prompt, /4–6 条/);
  assert.match(prompt, /至少 2 字，最长 10 字/);
  assert.match(prompt, /至少 6 字，最长 40 字/);
  assert.match(prompt, /已截断：只给了前 6000 字/);
  assert.match(prompt, /只输出一个 JSON 对象/);
  assert.match(prompt, /材料没说的不要编/);
  assert.doesNotMatch(buildHomePrompt({ material: { ...material, readme: 'short' } }), /已截断/);
  assert.match(buildHomeBlocksGuide(), /=== oneLiner/);
});

test('parseHomeSegments：JSON（含围栏 / 前后解释）与 dsh 文本块兜底', () => {
  assert.deepEqual(parseHomeSegments(JSON.stringify(GOOD)), GOOD);
  assert.deepEqual(parseHomeSegments('说明文字\n' + JSON.stringify(GOOD) + '\n结束'), GOOD);
  const fenced = '\u0060\u0060\u0060json\n' + JSON.stringify(GOOD) + '\n\u0060\u0060\u0060';
  assert.deepEqual(parseHomeSegments(fenced), GOOD);
  const blocks = [
    '=== oneLiner', GOOD.oneLiner,
    '=== painPoint', GOOD.painPoint,
    '=== users', '- ' + GOOD.users[0], '- ' + GOOD.users[1],
    '=== userFlow', ...GOOD.userFlow.map(s => '- ' + s.title + '：' + s.desc),
    '=== dataFlow', ...GOOD.dataFlow.map(s => '- ' + s.title + ': ' + s.desc),
  ].join('\n');
  const parsed = parseHomeSegments(blocks);
  assert.equal(parsed.oneLiner, GOOD.oneLiner);
  assert.deepEqual(parsed.users, GOOD.users);
  assert.deepEqual(parsed.userFlow, GOOD.userFlow);
  assert.deepEqual(parsed.dataFlow, GOOD.dataFlow);
  assert.throws(() => parseHomeSegments(''), /empty/);
  assert.throws(() => parseHomeSegments('没有结构的输出'), /cannot parse/);
});

// ---------------------------------------------------------------------------
// 2026-12-07 实测：node lib/cli.js home .lore（已配写手）产出的正常中文被旧口径整盘拒绝
// （.lore/wiki/.home.json 的 failure.message 里点名 11 个「词元」，每个都是一整句）。
// 仓库里没有落盘原始输出的地方（只剩 failure.message），所以夹具按那份失败信息点名的片段 +
// README 词汇重建；下面的断言证明它就是「旧口径 100% 误杀」的那类真实中文。
// ---------------------------------------------------------------------------
const REAL_CN_OLD_TOKENS = Object.freeze([
  '里的决策沉淀成随', '跟踪的活文档', '接手陌生模块时', '踩坑记录和被压缩掉的上下文里', '只能从头',
  '读活文档的人', '冷启动建框架的', '维护仓库的团队', '骨架并装', '自动落一条带',
]);

const REAL_CN_OUTPUT = {
  oneLiner: '把每次 commit 里的决策沉淀成随 git 跟踪的活文档，人读、agent 查',
  painPoint: '代码会变，但「为什么这么做」总在流失——埋在 commit body、CHANGELOG、踩坑记录和被压缩掉的上下文里。下次再碰这块代码，人和 agent 都得重头 grep、重读、重推理；接手陌生模块时，只能从头。',
  users: ['读活文档的人', '冷启动建框架的 agent', '维护仓库的团队'],
  userFlow: [
    { title: '打开首页', desc: '骨架并装起来' },
    { title: '读前 3 步', desc: '自动落一条带上下文' },
    { title: '点模块', desc: '看模块依赖与上下游' },
    { title: '查决策', desc: '查决策史与锚点' },
  ],
  dataFlow: [
    { title: '提交代码', desc: '一次 commit 触发决策捕获，自动留一条带耐久原子' },
    { title: '记账本', desc: '决策原子追加进 journal，永不覆写，随 git 跟踪' },
    { title: '画地图', desc: '算出代码地图：模块 / 依赖边 / 分层 / 阅读路线，零 AI' },
    { title: 'AI 写四段', desc: '再让 AI 只写四段，页面由引擎拼成 8 个编号节' },
    { title: '引擎拼页', desc: '结构确定性，prose 才交给模型' },
    { title: '浏览器读', desc: '浏览器壳给人看，人读、agent 查' },
  ],
};

// 真实语料快照（2026-12-07 的 README 正文 + package.json 的 name/description/version）：
// 这是回归夹具，不是自造样本——保留当时「真实中文形态」的语料，但**不读本仓活文件**：
// README 是活文档、随时会改，依赖它会让防编造用例变成「改文档 → 测试假红/假绿」。
// 需要复核新版 README 时，重新快照这一份常量（别改阈值来「修绿」）。
const README_SNAPSHOT = "# lore\n\n> **代码仓库的活文档 —— 同时面向人和 AI agent，缺一不可：**\n> **① 人读友好**：为什么这么设计、关键决策、时间线、最新架构、各类数据流，一眼看懂，不用 grep 源码。\n> **② agent 友好的 wiki + 代码地图**：机器可遍历的结构（模块 + 边），让 agent 先建框架再下钻，而非重读代码。\n>\n> 捕获每个决策与变更 → 算出代码地图 → 合成 8 节 wiki → 人读、agent 查。\n> 零外部依赖 · 零侵入目标仓库 · 确定性核心可测 / 创造性 prose 交给 agent。\n\n---\n\n## 是什么 / 为什么\n\n代码会变，但**「为什么这么做」**总在流失——埋在 commit body、CHANGELOG、踩坑记录、和 agent 被压缩掉的上下文里。下次再碰这块代码，人和 agent 都得重头 grep、重读、重推理。\n\nlore 把这些**决策与架构知识沉淀成 git 内的活文档**：\n\n- **捕获**（durable）：每个 commit 自动留一条带 what/when/files/component 的耐久原子（抗上下文压缩的地板）；agent 在决策当下补「为什么」；miner 回填历史。\n- **合成**（synthesize）：先把代码算成地图（模块 / 依赖边 / 分层 / 阅读路线，零 AI），再让 AI 只写四段（一句话 / 类比 / 30 秒 / 坑），页面由引擎拼成 8 个编号节——结构确定性、prose 才交给模型。\n- **消费**（consume）：agent 带问题查 wiki（合成页 token 远低于重读代码），浏览器壳给人看。\n\n知识活在 `.lore/` 内、随 git 跟踪 → 「commit X 时架构长啥样」「这条质量主线怎么演进」全靠 git 原生历史免费拿到，分支局部 wiki 匹配分支代码。\n\n## 何时用 lore（优势区）\n\nlore 是**带 `func @ file` 锚点的导航层，不是源码替代**——agent 用 wiki 30 秒建全局框架 + 顺锚点精准下钻，省掉冷启动盲目 grep。冷启动对照测试（3 轮双盲，被测项目脱敏见 [benchmark](docs/superpowers/notes/2026-06-13-lore-agent-consumption-benchmark.md)）显示优势分布不均：\n\n- **强优势**：① **大型多模块 repo 的 agent 冷启动**（跨文件建框架，repo 越大越省）；② **散在多文件的清单型事实**（入口全景 / dispatch 表 / 过滤原因全集——wiki 一张表 vs 源码十几次 grep，实测某子管道问题 wiki 省 55% token、1/3 工具调用）；③ **决策史 / 「为什么不那样做」**（源码注释和 git log 都查不动）。\n- **弱优势**：小 repo（几个文件，源码一眼看完）装了优势不明显——lore 的价值随 repo 规模和模块数增长。\n- **正确姿势**：`lore_tour` + `lore_map` 建框架 → `lore_page` 下钻（页内锚点 `func @ file`）的**混合流程**（resident 机制把这条路径注入每个 agent 的 AGENTS.md）；纯 wiki 到不了实现层细节，纯源码冷启动慢——混合才是最优。\n\n**让 agent 真的用起来（三档可选）**：CLAUDE.md 注入是 session 级软提示、长对话会稀释。要更硬的「每轮注入」，可选装 `UserPromptSubmit` hook：\n\n| 档 | 装法 | 行为 |\n|---|---|---|\n| **软**（默认） | 零配置 | AGENTS.md resident，session 开头一次 |\n| **中** | `node lib/lorehook.js install notice` | 每轮注入「先 lore_ask 建框架 + 锚点下钻」提示 |\n| **强** | `node lib/lorehook.js install inject` | 每轮**门控**：代码问题才自动跑 lore_ask、把命中切片注入 context（agent 开局就有框架）；闲聊不注入 |\n\nopt-in，默认写本机 `.claude/settings.local.json`（`--project` 写团队共享）；`uninstall` 回落软档。\n\n注：中/强档为 Claude Code 专有（`UserPromptSubmit`）；codex / opencode 软档封顶——codex 无 prompt 钩子机制，opencode 的 `tui.prompt.append` 经 spike 证实非插件钩子（证据见 `lib/host.js` 注释）。\n\n## 核心理念\n\n| 理念 | 含义 |\n|---|---|\n| **Journal-first** | `.lore/journal/` 的 append-only 决策原子是**唯一耐久知识层**。wiki 是它的物化视图（可 nuke 重建）。 |\n| **三源捕获** | `hook`（每 commit 机械骨架，零 LLM，<50ms，永不阻断 commit）+ `mine`（回填历史）+ `note`（agent 补 why）。 |\n| **确定性 / LLM 分层** | 确定性活（捕获、folding、manifest、lint、检索）纯 Node 可测；只有「当前架构」prose 交给 agent。→ 廉价的活 commit 后秒级自刷；贵的 LLM 活三档可选：手动 / 排队提醒 / **auto 档后台自动**（只读 claude CLI + 机械质量门把关）。 |\n| **零依赖** | 纯 Node 内置模块，含自写的 config YAML 子集解析器。无 `node_modules`。 |\n| **零侵入** | 只写 `.lore/` + 一个 `.git/hooks/post-commit`（git 机制，非业务源码，唯一例外）。卸载 = 删 `.lore/` + 摘 hook，源码丝毫不动。 |\n\n## 快速上手\n\n```bash\n# 0. 全局装插件（Claude Code 插件）。lore 引擎本身在 D:\\workspace\\lore，与目标 repo 隔离。\n\n# 1. 在目标仓库引导：搭 .lore/、自动发现组件、装 post-commit hook\nnode lib/init.js /path/to/your-repo\n\n# 2.（可选）回填历史：git log → commit 原子\nnode lib/mine.js /path/to/your-repo\n\n# 3. 合成 wiki：plan → agent 读源码写页 → finalize（折 journal + INDEX + manifest）\nnode lib/sync.js plan     /path/to/your-repo/.lore   # agent 据 worklist 逐页写\nnode lib/sync.js finalize /path/to/your-repo/.lore\n\n# 4. 浏览（浏览器，无需 Obsidian）\nnode lib/serve.js start --lore /path/to/your-repo/.lore   # 打印 127.0.0.1 URL\nnode lib/serve.js stop  --lore /path/to/your-repo/.lore\n\n# 4b.（可选，推荐常驻）单机共享门户：一个端口（7842）聚合本机所有已登记 lore 仓库\nnode lib/portal.js start   # 打印 http://127.0.0.1:7842/ ；另有 stop / list\n                           # 壳内可切仓库 / 跨仓搜索 / 操作同步控制台；portal 还接管各仓库 auto 档的后台调度\n\n# 5. agent 答问（从 wiki 检索）\nnode lib/ask.js /path/to/your-repo/.lore \"M3 的准确率为什么这么调\"\n\n# 漂移检查（只读）\nnode lib/lint.js /path/to/your-repo/.lore\n```\n\n非 Claude 宿主（codex / opencode）一次性机器层安装：\n\n```bash\nnode lib/host.js install codex opencode   # 全局命令 + 全局 MCP 注册 + 记入机器启用清单 ~/.lore/hosts.json\nnode lib/host.js status                   # 查状态；node lib/host.js uninstall <name>... 完整还原\n```\n\n- **全局命令**（由 `commands/*.md` 单一真源生成，带 lore 版本标记）：codex → `~/.codex/prompts/lore-*.md`（调 `/prompts:lore-*`）；opencode → `~/.config/opencode/commands/lore-*.md`（调 `/lore-*`）。\n- **全局 MCP 注册**：codex → `~/.codex/config.toml` `[mcp_servers.lore]`；opencode → `~/.config/opencode/opencode.json` `mcp.lore`。改全局配置前自动留 `*.lore.bak` 备份。\n- 启用后 `init` 的 repo 会同时注入 `AGENTS.md`（与 CLAUDE.md 同一 LORE_RESIDENT 机制）。\n\n> 实际使用走 slash 命令（`/lore:init`、`/lore:sync` …，定义在 `commands/`）；上面的 `node lib/*.js` 是其底层 CLI。\n\n## 命令\n\n| 命令 | 角色 | 写什么 | LLM? |\n|---|---|---|---|\n| `/lore:init` | 脚手架 | `.lore/` 骨架 + `config.yml`（自动发现组件）+ 拷壳 + 装 post-commit hook | 否 |\n| **post-commit hook** | 捕获①（自动） | 每 commit 一条 commit 骨架原子（component facet 路径推导） | 否 |\n| `/lore:mine` | 捕获③（回填） | `git log` 全历史 → commit 原子（按 sha 去重，幂等） | 否 |\n| `/lore:note` | 捕获②（人工 why） | agent 决策当下记 `kind:decision` 原子（why + facets） | agent |\n| `/lore:sync` | 合成 | component/theme/flow 三轴页（agent 写架构 prose；Node 折 journal + INDEX + manifest）；theme 多源子页按源增量 | 混合 |\n| `/lore:serve` | 浏览 + 控制 | 本地 server + 浏览器壳（侧栏分组/搜索/多主题/mermaid lightbox）+ **同步控制台**（档位切换/立即刷新/重写排队/auto 参数） | 否 |\n| `/lore:portal` | 浏览（聚合） | 单机常驻门户（7842）聚合本机所有 lore 仓库：切仓下拉、跨仓搜索、控制台可操作（API 按 repo 转发）、接管各仓 auto 调度；`autostart` 子命令开机自启（Windows） | 否 |\n| **migrate**（自动） | 迁移 | 引擎升级后 repo 内资产自动收敛（壳 / hook stub / config 补缺块 / resident），每次 finalize 触发，`node lib/migrate.js <repo>` 可手动 | 否 |\n| `/lore:translate` | 双语 | 按需生成翻译 sidecar（语言切换器 + stale 检测） | agent |\n| `/lore:ask` | 消费 | 按关键词检索 wiki 页 → agent 从合成页答（resident-mode payoff） | agent |\n| `/lore:lint` | 检查 | 只读漂移报告（stale / orphan / missing / unfolded / **mermaid 语法五检**），不自动改 | 否 |\n| **`lore` CLI**（`node lib/cli.js <verb>`，或装了 bin 直接 `lore`） | 统一入口 | `visit`（壳打开痕迹）/ `read`（已阅 @ 版本）/ `blackbox`（黑盒自评）/ `human export|clear`（per-human 档案导出与清除）/ `confirm`（决策确认，追加式）/ `evidence`（证据账本）/ `doctor`（体检 + 捕获闸门）/ `budget`（成本预算闸）/ `note`（决策草稿） | 否（`note` 可为 agent） |\n| **auto 档**（壳里切） | 合成（自动） | commit 静默期后 runner 调只读 LLM CLI 重写 stale 页（后端链 failover），机械质量门过门才落盘，任务历史可查 | claude/codex/opencode CLI（`.state/sync.json` 的 `backend` 可选：auto 探测（含 provider 检查）或显式指定；控制台有下拉） |\n\n## 架构\n\n```\n目标仓库/\n├── .lore/                       # facts-only 进库：journal+config 跟踪；wiki/site/.state gitignored\n│   ├── config.yml               # 唯一存放本 repo 特定信息处（axes / code_roots / theme.match / theme.deep / flow.spans / journal）——进库\n│   ├── journal/YYYY/MM/*.ndjson # append-only 决策原子（耐久知识层）——进库，merge=union 多机不冲突\n│   ├── wiki/                    # 合成的物化视图（生成物，clone 后 /lore:sync 再生）——gitignored\n│   │   ├── INDEX.md             # 全轴目录（人读）\n│   │   ├── .manifest.json       # 机读投影（壳 + ask 消费）\n│   │   ├── component/<id>.md    # 轴：代码结构\n│   │   ├── theme/<id>.md        # 轴：横切主线（关键词 match 打标）\n│   │   ├── theme/<id>--<child>.md # 主题多源子页（axes.theme.deep 声明，源级陈旧度 + 源过滤决策史 + 机制级质量门）\n│   │   └── flow/<id>.md         # 轴：数据流（component ∈ spans 打标）\n│   ├── site/index.html          # 浏览器壳（引擎领地，对齐器自动刷新）——gitignored\n│   └── .state/                  # 引擎缓存 + serve.pid + migrations.json（gitignored）\n└── .git/hooks/post-commit       # lore 装的唯一 .git 产物（引擎升级自动刷新 stub）\n```\n\n**原子 schema**（ndjson 一行一原子）：`id · ts · kind · title · why · what_changed · facets{component,flow,theme} · refs{files,related,pitfall,supersedes,evidence,anchors} · source · status · confirmed_by · confirmed_at · enriched · confidence`。\n\n- **六类 kind**：`decision | rejected | correction | question | evidence | pitfall`（`commit` 为 legacy 保留）。\n- **写入受契约约束**：所有原子经 `lib/journal.js` → `lib/atom.js` 的 `validateAtom`/`normalizeAtom`；非法原子**拒绝落盘**；机器来源（`agent|miner|hook`）写入恒为 `status:'draft'`——**只有 owner 的直接动作能产生 `confirmed`**。\n- **确认是追加记录**（`kind:'confirmation'`）：原原子字节不变，有效状态由最新确认派生；默认署名 `unattributed`（机器不可冒充 owner）。\n- **噪音分级**（`lib/noise.js`）：`none|low|high`（trailer-only / 模板文本 / 重复摘要）。\n\n**三轴打标**：component = 变更路径前缀匹配 `code_roots`；theme = `title+why` 含 config `match:` 关键词（子串，大小写无关）；flow = 原子的 component ∈ config flow 的 `spans`。\n\n**引擎文件**（`lib/`，全零依赖）：`config` `journal` `atom` `confirm` `evidence` `noise` `doctor` `cost` `human` `cli` `mine` `hook` `note` `sync` `fold` `fingerprint` `manifest` `graph` `docs` `home` `i18n` `translate` `syncstate` `runner` `serve` `portal` `repos` `registry` `lint` `ask` `mcp` `init` `host` `backend` + 根 `server.js`（静态壳 + 控制 API + auto ticker + 门户）。\n\n## 不变量（测试显式守）\n\n- **零侵入**：跑完整 `init→mine→sync→serve` 后，`git status` 对业务源码 0 改动；唯一写入 = `.lore/` + `.git/hooks/post-commit`。\n- **物化视图**：nuke `wiki/` 重 sync → 同结构页 + 同 `.manifest.json`。\n- **best-effort hook**：hook 失败/坏 repo → exit 0，绝不阻断 commit。\n- **journal 神圣**：append-only，永不覆写（确认、纠错一律追加；机器可置 `superseded`，不得改写内容）。\n- **来源诚实**：机器推断永不冒充人类宣告——机器写入恒 `draft`，`lore confirm` 默认署名 `unattributed`，未署名的确认在 `doctor`/`evidence` 单列。\n- **证据锚定**：无 `refs.anchors` 的结论在证据账本里显式标「未验证」。\n- **per-human 边界**：`.lore/human/*.jsonl`（阅读痕迹 / 已阅 / 黑盒 / 检查）默认不进 git、可导出、可清除。\n\n## 开发\n\n```bash\nnode --test                       # 全部测试（769 项，零外部依赖）\n```\n\n- 流程：每功能走 brainstorming → spec（`docs/superpowers/specs/`）→ plan（`docs/superpowers/plans/`）→ TDD → 双审 → 合并。\n- 设计文档 + 路线图见 `docs/superpowers/`。\n\n## 路线图\n\n见 [`docs/ROADMAP.md`](docs/ROADMAP.md)。核心链路已完整：捕获三源 + journal + 多轴合成（component/theme/flow/docs + 深度页两档标准）+ lint + serve/portal + ask 节级检索 + **resident-mode**（CLAUDE.md 注入 + MCP，agent 冷启动实测省 25% token）+ **auto 档**（runner token 态重写 + 五道质量门）+ **自动迁移**（引擎升级资产自动收敛）。后续：docs 自动发现、ask-miss 质量环（查询落空→补页工单）、裸 API/codex 后端、codegraph 可选集成。\n\n## 变更\n\n见 [`CHANGELOG.md`](CHANGELOG.md)。\n";
const PACKAGE_SNAPSHOT = {"name":"lore","version":"1.0.0","description":"Repo living-docs / decision-history framework — capture → synthesize (HOME + multi-axis wiki, bilingual) → consume (human read / agent retrieval)"};

let cachedRealRepoMaterial = null;
// 把快照写进临时 repo 再走与生产同一份 buildHomeMaterial（README 抽取口径不变），
// 用完即删——语料是常量，material 里只剩字符串。
function realRepoMaterial() {
  if (cachedRealRepoMaterial) return cachedRealRepoMaterial;
  const root = mkdtempSync(join(tmpdir(), 'lore-homeseg-snapshot-'));
  try {
    writeFileSync(join(root, 'README.md'), README_SNAPSHOT);
    writeFileSync(join(root, 'package.json'), JSON.stringify(PACKAGE_SNAPSHOT) + '\n');
    cachedRealRepoMaterial = buildHomeMaterial({ repoRoot: root, map: null, atoms: [], confirmations: [] });
    return cachedRealRepoMaterial;
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

// 旧口径的复刻（本次要修掉的那个）：CJK 连续串 ≥2 字整段当词元、逐字匹配语料。
function legacyVerbatimIssues(segments, corpus) {
  const issues = [];
  for (const { field, text } of homeCopyFields(segments)) {
    for (const m of String(text).matchAll(/[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]{2,}/g)) {
      if (!corpus.includes(m[0])) issues.push({ field, token: m[0] });
    }
  }
  return issues;
}

test('防编造：拉丁/代码词元严格逐字（≥3 字母 / 标识符 / 路径 / 版本号整段比对）', () => {
  // 中文不再切词元（改走覆盖率）；拉丁只留 ≥3 字母的词元，标识符 / 路径 / 版本号整段算一个。
  assert.deepEqual(tokenizeHomeCopy('这是一个 demo 仓库 with AB cd'), ['demo', 'with']);
  assert.deepEqual(tokenizeHomeCopy('见 lib/a.js 的 1.0.0 版本'), ['lib/a.js', '1.0.0']);
  assert.deepEqual(tokenizeHomeCopy('跑 node lib/cli.js home'), ['node', 'lib/cli.js', 'home']);
  assert.deepEqual(tokenizeHomeCopy('AI 与 js 不算'), []);            // 两字母缩写不参与校验
  const corpus = realRepoMaterial().corpus;
  // 材料里有的路径 / 版本号通过（README 里写着 lib/cli.js，package.json 的 version 是 1.0.0）
  const ok = { ...REAL_CN_OUTPUT, dataFlow: [{ title: '提交代码', desc: '跑 node lib/cli.js，版本 1.0.0' }, ...REAL_CN_OUTPUT.dataFlow.slice(1)] };
  assert.deepEqual(antiFabricationIssues(ok, { corpus }).filter((i) => i.kind === 'latin'), []);
});

test('防编造：真实中文（旧口径 100% 误杀的那段）现在必须通过', () => {
  const material = realRepoMaterial();
  const corpus = material.corpus;
  assert.equal(validateHomeSegments(REAL_CN_OUTPUT).ok, true, JSON.stringify(validateHomeSegments(REAL_CN_OUTPUT).errors));
  // 夹具确实是「被拒的那段真实中文」：旧口径必须拒，且拒的正是失败信息点名的片段。
  const legacy = legacyVerbatimIssues(REAL_CN_OUTPUT, corpus);
  assert.ok(legacy.length >= 10, '旧口径应拒 ≥10 个片段，实际 ' + legacy.length);
  for (const fragment of REAL_CN_OLD_TOKENS) {
    assert.ok(legacy.some((i) => i.token.includes(fragment)), '旧口径拒掉的片段里必须有：' + fragment);
  }
  // 新口径：中文走语料 n-gram 覆盖率，这段正常中文整体未覆盖率达标 → 无任何问题。
  const coverage = homeCopyCoverage(REAL_CN_OUTPUT, { corpus });
  assert.ok(coverage.total > 200, '夹具是正常长度的中文输出（' + coverage.total + ' 个中文字）');
  assert.ok(coverage.rate <= CJK_UNCOVERED_MAX, '未覆盖率 ' + (coverage.rate * 100).toFixed(1) + '% 应 ≤ 12%');
  assert.deepEqual(antiFabricationIssues(REAL_CN_OUTPUT, { corpus }), []);
});

test('防编造：同风格中文但把名词换成生造词（「量子加速器」）→ 判失败', () => {
  const corpus = realRepoMaterial().corpus;
  const fabricated = {
    ...REAL_CN_OUTPUT,
    oneLiner: '把每次 commit 里的量子加速器沉淀成随 git 跟踪的活文档，人读、agent 查',
  };
  const issues = antiFabricationIssues(fabricated, { corpus });
  const cjk = issues.filter((i) => i.kind === 'cjk');
  assert.ok(cjk.length > 0, '生造名词必须被判出来');
  assert.ok(cjk.some((i) => i.token.includes('量子加速器')), '未覆盖片段里必须点名：' + JSON.stringify(cjk));
  assert.equal(cjk[0].field, 'oneLiner');
  assert.ok(cjk[0].uncoveredRate > CJK_UNCOVERED_MAX);
});

test('防编造：生造拉丁标识符整体判失败（假函数名 / 假路径）', () => {
  const corpus = realRepoMaterial().corpus;
  const fabricated = {
    ...REAL_CN_OUTPUT,
    oneLiner: '让 fooBarBazQuux 把每次 commit 里的决策沉淀成活文档',
  };
  const latin = antiFabricationIssues(fabricated, { corpus }).filter((i) => i.kind === 'latin');
  assert.deepEqual(latin.map((i) => i.token), ['foobarbazquux']);
  assert.equal(latin[0].field, 'oneLiner');
  // 假路径同理（整段比对，不是拆成 lib / homeseg / js 三个碎片）
  const fakePath = { ...REAL_CN_OUTPUT, dataFlow: [{ title: '提交代码', desc: '实现见 lib/nope/missing.js' }, ...REAL_CN_OUTPUT.dataFlow.slice(1)] };
  assert.deepEqual(antiFabricationIssues(fakePath, { corpus }).filter((i) => i.kind === 'latin').map((i) => i.token), ['lib/nope/missing.js']);
});

test('防编造：未覆盖率略高但不超 20% 仍通过（阈值是比例，不是一刀切）', () => {
  // 语料缺信息的中文：覆盖率掉一点但没掉破整体兜底 20% → 照常通过；掉破 → 失败。
  // 2026-12-12（计划 §7.42-B）：整体兜底 12% → 20%，painPoint / users 字段 40%，其余长字段 20%。
  const corpus = '把决策与架构知识沉淀成随 git 跟踪的活文档，人读和 agent 查，每个页面只写四小段人话';
  const near = cjkCoverage(corpus + '甲乙', { corpus });
  assert.ok(near.rate > 0, '确实有未覆盖字符（不是全命中）');
  assert.ok(near.rate <= CJK_UNCOVERED_MAX);
  assert.deepEqual(antiFabricationIssues({ oneLiner: corpus + '甲乙' }, { corpus }), []);
  const far = cjkCoverage(corpus + '甲乙丙丁戊己庚辛壬癸', { corpus });
  assert.ok(far.rate > CJK_UNCOVERED_MAX);
  assert.ok(antiFabricationIssues({ oneLiner: corpus + '甲乙丙丁戊己庚辛壬癸' }, { corpus }).length > 0, '超阈值必须判失败');
  // 逐字段读数（自测用）：整体率 + 每个字段的率与未覆盖片段
  const coverage = homeCopyCoverage(REAL_CN_OUTPUT, { corpus: realRepoMaterial().corpus });
  assert.equal(coverage.fields.length, 15);
  assert.ok(coverage.fields.every((f) => f.rate >= 0 && f.rate <= 1));
  // 字段闸按该字段自己的上限（painPoint / users 40%，其余 20%），不是一律 20%
  assert.equal(coverage.fields.some((f) => f.total >= CJK_MIN_FIELD_CHARS && f.rate > cjkFieldMaxFor(f.field)), false);
});

test('防编造：允许表命中即算覆盖（虚词 / 通用词不吃覆盖率）', () => {
  const allowedOnly = cjkCoverage('这个项目可以自动生成文档和代码', { corpus: '' });
  assert.equal(allowedOnly.uncovered, 0);
  assert.equal(allowedOnly.rate, 0);
  // 拉丁同理：允许表里的通用词（repo / readme）命中即算覆盖；表里没有长标识符，
  // 所以生造的函数名 / 路径不会被表放过（见上一个用例）。
  assert.deepEqual(antiFabricationIssues({ oneLiner: '见 repo 与 readme' }, { corpus: '' }).filter((i) => i.kind === 'latin'), []);
  assert.equal(ALLOWED_TOKENS.includes('foobarbazquux'), false);
});

test('防编造：只查计划点名的字段（title 不在校验面内）', () => {
  const corpus = realRepoMaterial().corpus;
  const titleOnly = { ...REAL_CN_OUTPUT, userFlow: [{ title: '量子加速器', desc: REAL_CN_OUTPUT.userFlow[0].desc }, ...REAL_CN_OUTPUT.userFlow.slice(1)] };
  assert.deepEqual(antiFabricationIssues(titleOnly, { corpus }), []);
});

test('真材料哈希：README / 描述 / 层名 / 模块数 / 决策标题变了才变；generated.sha 不参与', () => {
  const { root, map } = repoFixture();
  try {
    const m1 = buildHomeMaterial({ repoRoot: root, map, atoms: [], confirmations: [] });
    const m2 = buildHomeMaterial({ repoRoot: root, map, atoms: [], confirmations: [] });
    assert.equal(materialHash(m1), materialHash(m2));
    // generated.sha 每次都变——缓存绝不能因此失效
    const shuffled = { ...map, generated: { at: '2030-01-01T00:00:00Z', sha: 'deadbee' } };
    assert.equal(materialHash(buildHomeMaterial({ repoRoot: root, map: shuffled, atoms: [] })), materialHash(m1));
    writeFileSync(join(root, 'README.md'), '# demo\n\n换了一段 README 正文，讲的是完全不同的东西。\n');
    const m3 = buildHomeMaterial({ repoRoot: root, map, atoms: [] });
    assert.notEqual(materialHash(m3), materialHash(m1));
    assert.deepEqual(changedComponents(materialComponents(m1), materialComponents(m3)), ['readme']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('决策标题：只取 confirmed decision、按 ts 降序去重、最多 10 条', () => {
  const atoms = [];
  for (let i = 0; i < 14; i++) {
    atoms.push({ id: 'd' + i, kind: 'decision', status: 'confirmed', title: '决策 ' + i, ts: '2026-01-' + String(10 + i).padStart(2, '0') + 'T00:00:00Z', why: 'w' });
  }
  atoms.push({ id: 'dup', kind: 'decision', status: 'confirmed', title: '决策 13', ts: '2026-01-01T00:00:00Z', why: 'w' });
  atoms.push({ id: 'draft', kind: 'decision', status: 'draft', title: '草稿不该出现', ts: '2026-01-30T00:00:00Z', why: 'w' });
  atoms.push({ id: 'other', kind: 'rejected', status: 'confirmed', title: 'rejected 不算', ts: '2026-01-30T00:00:00Z', why: 'w' });
  const titles = decisionTitlesForMaterial(atoms, []);
  assert.equal(titles.length, 10);
  assert.equal(titles[0], '决策 13');
  assert.equal(titles.includes('草稿不该出现'), false);
  assert.equal(titles.includes('rejected 不算'), false);
});

test('确定性回退：逐屏内容合法（能过同一个 schema）+ 材料空时明说没有', () => {
  const { root, map } = repoFixture();
  try {
    const withReadme = deterministicHomeSegments(buildHomeMaterial({ repoRoot: root, map, atoms: [] }));
    assert.equal(validateHomeSegments(withReadme).ok, true, JSON.stringify(validateHomeSegments(withReadme).errors));
    assert.equal(withReadme.userFlow.length, 4);
    assert.equal(withReadme.dataFlow.length, 6);
    const emptyRoot = mkdtempSync(join(tmpdir(), 'lore-homeseg-empty-'));
    try {
      const empty = deterministicHomeSegments(buildHomeMaterial({ repoRoot: emptyRoot, map: null, atoms: [] }));
      assert.equal(validateHomeSegments(empty).ok, true, JSON.stringify(validateHomeSegments(empty).errors));
      assert.equal(empty.oneLiner.trim().length > 0, true);
      assert.match(empty.painPoint, /材料不足|没有写/);
      // 极短材料（一个词的 description、空 README）也必须产出能过 schema 的文案
      writeFileSync(join(emptyRoot, 'package.json'), JSON.stringify({ name: 'tiny', description: 'x' }));
      const tiny = deterministicHomeSegments(buildHomeMaterial({ repoRoot: emptyRoot, map: null, atoms: [] }));
      assert.equal(validateHomeSegments(tiny).ok, true, JSON.stringify(validateHomeSegments(tiny).errors));
    } finally { rmSync(emptyRoot, { recursive: true, force: true }); }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('确定性回退：description 不是中文时不截半句（中文回退句，仍能过同一份 schema）', () => {
  const root = mkdtempSync(join(tmpdir(), 'lore-homeseg-fallback-'));
  try {
    const writePkg = (description) => writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'demo', version: '1.0.0', description }));
    // 实测里的真实形态：package.json description 是英文（本仓库就是），旧实现会 clip 成
    // "Repo living-docs / decision-history framework — capture → sy" 这种半句英文，挂在第 1 屏上。
    writeFileSync(join(root, 'README.md'), '# demo\n\nA living-docs framework that captures decisions and renders a wiki.\n');
    writePkg('Repo living-docs / decision-history framework — capture, synthesize and consume');
    const englishOnly = deterministicHomeSegments(buildHomeMaterial({ repoRoot: root, map: null, atoms: [] }));
    assert.equal(englishOnly.oneLiner, FALLBACK_ONELINER);
    assert.equal(hasCjk(englishOnly.oneLiner), true);
    assert.doesNotMatch(englishOnly.oneLiner, /Repo living-docs|framework/);
    assert.equal(englishOnly.painPoint, FALLBACK_PAINPOINT);
    assert.equal(validateHomeSegments(englishOnly).ok, true, JSON.stringify(validateHomeSegments(englishOnly).errors));
    // 中文 description：直接用（不换成回退句）
    writePkg('把代码仓库里的决策沉淀成随 git 跟踪的活文档');
    const chinese = deterministicHomeSegments(buildHomeMaterial({ repoRoot: root, map: null, atoms: [] }));
    assert.equal(chinese.oneLiner, '把代码仓库里的决策沉淀成随 git 跟踪的活文档');
    // 超长的中文 description：在句末标点收口，不硬截半句
    writePkg('把代码仓库里的决策沉淀成随 git 跟踪的活文档。它同时面向人和 agent，缺一不可：架构、决策史与数据流都得讲清，否则读代码的人还得自己 grep。');
    const longChinese = deterministicHomeSegments(buildHomeMaterial({ repoRoot: root, map: null, atoms: [] }));
    assert.equal(longChinese.oneLiner, '把代码仓库里的决策沉淀成随 git 跟踪的活文档。');
    assert.equal([...longChinese.oneLiner].length <= 60, true);
    assert.equal(validateHomeSegments(longChinese).ok, true, JSON.stringify(validateHomeSegments(longChinese).errors));
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('ensureHomeState：无缓存 → 确定性版本 + stale(missing)；材料不变 → stale=false；变了 → staleReason', () => {
  const { root, lore, map } = repoFixture();
  try {
    const material = buildHomeMaterial({ repoRoot: root, map, atoms: [] });
    const first = ensureHomeState({ loreDir: lore, material, warn: quiet });
    assert.equal(first.stale, true);
    assert.deepEqual(first.staleReason, ['missing']);
    const cache = readHomeCache(lore);
    assert.equal(cache.fallback, true);
    assert.equal(validateHomeSegments(cache.segments).ok, true);
    // 材料没变：仍标 stale（因为还没真生成过），但不再误报成分项变化
    const again = ensureHomeState({ loreDir: lore, material, warn: quiet });
    assert.deepEqual(again.staleReason, []);
    // 改了 README → stale + reason=readme
    writeFileSync(join(root, 'README.md'), '# demo\n\nREADME 换了一段内容。\n');
    const changed = ensureHomeState({ loreDir: lore, material: buildHomeMaterial({ repoRoot: root, map, atoms: [] }), warn: quiet });
    assert.equal(changed.stale, true);
    assert.deepEqual(changed.staleReason, ['readme']);
    // 检查是原子的：文件始终是合法 JSON
    assert.equal(typeof JSON.parse(readFileSync(homeCachePath(lore), 'utf8')).segments.oneLiner, 'string');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('generateHome：成功写缓存 + 记录 writer；第二次材料没变 → 缓存命中零调用', async () => {
  const { root, lore, map } = repoFixture();
  try {
    let calls = 0;
    const backend = fakeBackend(async () => { calls++; return { text: JSON.stringify(GOOD), requestedModel: { modelId: 'MiniMax-M3.1-Flash' }, actualModel: { modelId: 'MiniMax-M3.1-Flash' } }; });
    const first = await generateHome({ loreDir: lore, repoRoot: root, backend, map, now: new Date('2026-12-06T10:00:00Z'), warn: quiet });
    assert.equal(first.ok, true);
    assert.equal(first.cacheHit, false);
    assert.equal(calls, 1);
    const cache = readHomeCache(lore);
    assert.equal(cache.fallback, false);
    assert.deepEqual(cache.segments, GOOD);
    assert.equal(cache.writer.backend, 'mcode');
    assert.equal(cache.writer.requested, 'MiniMax-M3.1-Flash');
    const second = await generateHome({ loreDir: lore, repoRoot: root, backend, map, now: new Date('2026-12-06T11:00:00Z'), warn: quiet });
    assert.equal(second.cacheHit, true);
    assert.equal(calls, 1, '材料没变时必须零 AI 调用');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('generateHome：防编造不过 / 不合 schema → 回退确定性版本并报告 reasonKind（不写坏缓存）', async () => {
  const { root, lore, map } = repoFixture();
  try {
    const fabricated = fakeBackend(async () => ({ text: JSON.stringify({ ...GOOD, oneLiner: '量子浏览器把代码变成能读的活文档' }) }));
    const r = await generateHome({ loreDir: lore, repoRoot: root, backend: fabricated, map, now: new Date(), warn: quiet });
    assert.equal(r.ok, false);
    assert.equal(r.failure.reasonKind, 'anti-fabrication');
    const cache = readHomeCache(lore);
    assert.equal(cache.fallback, true);
    assert.equal(validateHomeSegments(cache.segments).ok, true);
    assert.equal(cache.failure.tier, 'structural');
    assert.ok(cache.failure.advice.length > 0);

    const schemaBad = fakeBackend(async () => ({ text: JSON.stringify({ summary: '只有一句话' }) }));
    const r2 = await generateHome({ loreDir: lore, repoRoot: root, backend: schemaBad, map, now: new Date(), warn: quiet });
    assert.equal(r2.ok, false);
    assert.equal(r2.failure.reasonKind, 'schema-invalid');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('generateHome：越界闸与写页同规则——写手改了 .lore 之外的文件即判失败', async () => {
  const { root, lore, map } = repoFixture();
  try {
    const boundaryBreaking = fakeBackend(async () => {
      writeFileSync(join(root, 'outside.txt'), 'oops');
      return { text: JSON.stringify(GOOD) };
    });
    const r = await generateHome({ loreDir: lore, repoRoot: root, backend: boundaryBreaking, map, now: new Date(), warn: quiet });
    assert.equal(r.ok, false);
    assert.equal(r.failure.reasonKind, 'boundary-change');
    assert.match(r.failure.message, /out-of-bound/);
    assert.equal(existsSync(join(lore, 'wiki', '.home.json')), true, '失败也要落确定性版本，页面照常可读');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// ---------------------------------------------------------------------------
// Stage 3 修复轮：cmdHome 旗标纪律 / refreshHome 成本账逐后端
// ---------------------------------------------------------------------------
test('lore home 拒绝未知旗标（不静默忽略）：--foo bar → 用法错误 + exit 1', () => {
  const { root, lore } = repoFixture();
  try {
    const cli = join(dirname(fileURLToPath(import.meta.url)), '..', 'lib', 'cli.js');
    let failed = null;
    try {
      execFileSync(process.execPath, [cli, 'home', '--foo', 'bar'], { cwd: root, stdio: 'pipe' });
    } catch (e) {
      failed = e;
    }
    assert.ok(failed, '未知旗标必须非零退出');
    assert.equal(failed.status, 1);
    assert.match(String(failed.stderr ?? ''), /home does not accept --foo/);
    assert.equal(existsSync(join(lore, 'wiki', '.home.json')), false, '参数错误时不得启动生成');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('refreshHome：成本账按「每个尝试过的后端一行」记（failover 两行，与 writeSync 同口径）', async () => {
  const { refreshHome } = await import('../lib/sync.js');
  const { BackendError } = await import('../lib/backend.js');
  const { root, lore } = repoFixture();
  try {
    const gone = {
      name: 'gone', supportsSchema: true,
      async rewriteSegments() { throw new BackendError('gone-cli-missing', { unavailable: true }); },
    };
    const good = fakeBackend(async () => ({
      text: JSON.stringify(GOOD), requestedModel: 'm', actualModel: 'm',
    }), 'good');
    const at = new Date('2026-12-06T10:00:00Z');
    const r = await refreshHome(lore, { backends: [gone, good], manual: true, now: at, warn: quiet });
    assert.equal(r.ok, true);
    const cost = readFileSync(join(lore, '.state', 'cost.ndjson'), 'utf8').trim().split('\n').map(JSON.parse);
    assert.equal(cost.length, 2, '每个尝试过的后端各一行（不是只留最后一行）');
    assert.deepEqual(cost.map(c => c.backend), ['gone', 'good']);
    assert.deepEqual(cost.map(c => c.ok), [false, true]);
    assert.ok(cost.every(c => c.page === 'home'));
    assert.ok(cost.every(c => typeof c.ms === 'number' && Number.isFinite(c.ms)));
    // 缓存命中 = 零 AI 调用 → 不再记成本行。
    const hit = await refreshHome(lore, { backends: [good], manual: true, now: new Date('2026-12-06T11:00:00Z'), warn: quiet });
    assert.equal(hit.cacheHit, true);
    assert.equal(readFileSync(join(lore, '.state', 'cost.ndjson'), 'utf8').trim().split('\n').length, 2);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('finalize（默认 --no-ai）：写 .home.json + stale 检测；README 改了 stale=true 且成本账本字节不变', async () => {
  const { finalizeSync } = await import('../lib/sync.js');
  const { root, lore, map } = repoFixture();
  try {
    const costPath = join(lore, '.state', 'cost.ndjson');
    const before = existsSync(costPath) ? readFileSync(costPath, 'utf8') : null;
    finalizeSync(lore, '2026-12-06T10:00:00.000Z');
    const first = readHomeCache(lore);
    assert.equal(first.fallback, true, '没有真生成过 → 确定性回退');
    assert.equal(first.stale, true);
    assert.deepEqual(first.staleReason, ['missing']);
    assert.equal(validateHomeSegments(first.segments).ok, true);
    // 一条合格决策都没有时 selectedDecisions 也必须存在（壳端只认这个键，缺了屏 4 就是空白）
    assert.ok('selectedDecisions' in first, '空列表时 selectedDecisions 也不能从 .home.json 里消失');
    assert.ok(Array.isArray(first.selectedDecisions) || Array.isArray(first.selectedDecisions.items));
    const homeMd = readFileSync(join(lore, 'wiki', 'HOME.md'), 'utf8');
    assert.match(homeMd, /## 1 这是什么/);
    assert.equal(existsSync(costPath), before !== null, '零 AI：finalize 不写成本账本');

    // 再跑一次（材料没变）→ stale 归零，不重复写
    finalizeSync(lore, '2026-12-06T10:05:00.000Z');
    assert.deepEqual(readHomeCache(lore).staleReason, []);

    // 改一行 README → finalize 只检测：stale=true（reason=readme），成本账本字节不变
    writeFileSync(join(root, 'README.md'), (readFileSync(join(root, 'README.md'), 'utf8')) + '\n又改了一行。\n');
    finalizeSync(lore, '2026-12-06T10:10:00.000Z');
    const after = readHomeCache(lore);
    assert.equal(after.stale, true);
    assert.deepEqual(after.staleReason, ['readme']);
    const costAfter = existsSync(costPath) ? readFileSync(costPath, 'utf8') : null;
    assert.equal(costAfter, before, '零 AI：成本账本字节不变');

    // 写入口兜底：任何一次写 .home.json 都必须带 selectedDecisions（缺省补空数组）。
    writeHomeCache(lore, { materialHash: after.materialHash, segments: after.segments, fallback: true });
    const normalized = readHomeCache(lore);
    assert.ok('selectedDecisions' in normalized, '写入时缺省也必须补上 selectedDecisions');
    assert.deepEqual(normalized.selectedDecisions, []);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// ---------------------------------------------------------------------------
// A 两段式（计划 §7.42-A）：第 1 次「写人话」；只有**中文覆盖率**失败才自动重试「复用原句」，
// 拉丁词元（假标识符 / 路径 / 版本号）失败不重试。每次真实调用都通过 onAttempt 上报一行读数，
// 成本账由 refreshHome 按 attempt 记（见文件末尾的 refreshHome 成本用例）。
// ---------------------------------------------------------------------------
// 第 1 次候选：schema 合法，只有 painPoint 因为大量生造字超字段阈值（40%）/ 整体阈值。
const CJK_ONLY_BAD = {
  ...GOOD,
  painPoint: '甲乙丙丁戊己庚辛壬癸子丑寅卯辰巳午未申酉戌亥把代码变成文档，读完还是不知道为什么这么设计。',
};

test('A 两段式：schema 通过但中文覆盖率超阈值 → 自动重试「复用原句」，最终 ok 且 attempts=2', async () => {
  const { root, lore, map } = repoFixture();
  try {
    const prompts = [];
    const outcomes = [];
    let calls = 0;
    const backend = fakeBackend(async ({ prompt }) => {
      prompts.push(prompt);
      calls++;
      return { text: JSON.stringify(calls === 1 ? CJK_ONLY_BAD : GOOD), requestedModel: 'm', actualModel: 'm' };
    });
    const r = await generateHome({
      loreDir: lore, repoRoot: root, backend, map, now: new Date(), warn: quiet,
      onAttempt: (info) => outcomes.push(info),
    });
    assert.equal(r.ok, true);
    assert.equal(r.attempts, 2);
    assert.equal(calls, 2);
    assert.equal(outcomes.length, 2, '每次真实调用一行读数（两次调用两行）');
    assert.deepEqual(outcomes.map(o => o.ok), [false, true]);
    assert.deepEqual(outcomes.map(o => o.attempt), [1, 2]);
    assert.deepEqual(outcomes.map(o => o.reusePrompt), [false, true]);
    assert.ok(outcomes.every(o => o.backend === 'mcode'));
    assert.ok(outcomes.every(o => typeof o.ms === 'number' && o.ms >= 0));
    // 第 2 次的 prompt 是「复用材料原句」强版本；第 1 次仍是常规改写版本
    assert.match(prompts[1], /复用材料原句/);
    assert.doesNotMatch(prompts[0], /复用材料原句/);
    // 最终写入的是第 2 次的合规文案 + 最终 writer
    const cache = readHomeCache(lore);
    assert.deepEqual(cache.segments, GOOD);
    assert.equal(cache.fallback, false);
    assert.equal(cache.writer.backend, 'mcode');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('A 两段式：拉丁词元失败不重试（假后端只被调用 1 次，attempts=1）', async () => {
  const { root, lore, map } = repoFixture();
  try {
    let calls = 0;
    const backend = fakeBackend(async () => {
      calls++;
      return { text: JSON.stringify({ ...GOOD, oneLiner: 'fake_module_xyz 把代码变成能读的活文档' }) };
    });
    const outcomes = [];
    const r = await generateHome({
      loreDir: lore, repoRoot: root, backend, map, now: new Date(), warn: quiet,
      onAttempt: (info) => outcomes.push(info),
    });
    assert.equal(r.ok, false);
    assert.equal(r.failure.reasonKind, 'anti-fabrication');
    assert.equal(r.attempts, 1);
    assert.equal(calls, 1, '出现假标识符时绝不自动重试（回退原句也救不了）');
    assert.equal(outcomes.length, 1);
    const latin = (r.rejected?.issues ?? []).filter(i => i.kind === 'latin').map(i => i.token);
    assert.deepEqual(latin, ['fake_module_xyz']);
    // 两次都不行也只是拒收：缓存回到确定性版本，页面照常可读
    assert.equal(readHomeCache(lore).fallback, true);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('buildHomePrompt reusePrompt：强版本要求摘取原句 / 不改写专有名词 / 宁可短；常规版本不变', () => {
  const material = {
    title: 'demo', description: 'desc', version: '1.0.0', layers: ['入口层'],
    moduleCount: 2, decisionTitles: [], readme: 'README 正文内容', corpus: '',
  };
  const normal = buildHomePrompt({ material });
  const reuse = buildHomePrompt({ material, reusePrompt: true });
  assert.doesNotMatch(normal, /复用材料原句/);
  assert.match(normal, /写人话/);
  assert.match(reuse, /复用材料原句/);
  assert.match(reuse, /摘取原句/);
  assert.match(reuse, /不改写/);
  assert.match(reuse, /宁可写短/);
  assert.match(reuse, /只输出一个 JSON 对象/);
  // 材料段与 schema 契约两版一致（换 prompt 不放宽输出契约）
  assert.match(reuse, /至少 20 字，最长 120 字/);
  assert.match(reuse, /README 正文内容/);
});

// ---------------------------------------------------------------------------
// B 阈值放宽 + 通用词表 + 真实 fixture（计划 §7.42-B）
// fixture = 2026-12-12 两条被拒的真实 mcode 回答（原样保存，不裁剪）：
//   test/fixtures/home/a1.json · a2.json · latin-fabricated.json
// 语料 = mal-analyze-cli 仓库的真实 README（test/fixtures/home/readme.md）+ 该仓 map.json 的层名。
// 为什么快照 README：活文档会变，依赖它会让「放行后必须 0 条」的用例假红/假绿。
// ---------------------------------------------------------------------------
const HOMESEG_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const HOME_FIXTURE_DIR = join(HOMESEG_ROOT, 'test', 'fixtures', 'home');
const homeFixture = (name) => JSON.parse(readFileSync(join(HOME_FIXTURE_DIR, name), 'utf8'));

let cachedMalMaterial = null;
function malRepoMaterial() {
  if (cachedMalMaterial) return cachedMalMaterial;
  const root = mkdtempSync(join(tmpdir(), 'lore-home-fixture-'));
  try {
    // 真实仓库没有 package.json（Python 项目）→ description / version 为空，与原仓一致。
    writeFileSync(join(root, 'README.md'), readFileSync(join(HOME_FIXTURE_DIR, 'readme.md'), 'utf8'));
    const map = {
      version: 1,
      modules: [
        { id: 'mal_analyze/cli.py', layer: 0, layerName: '入口层' },
        { id: 'mal_analyze/triage.py', layer: 1, layerName: '基础层' },
      ],
      edges: [], entryPoints: [], tour: [], unresolved: [],
    };
    cachedMalMaterial = buildHomeMaterial({ repoRoot: root, map, atoms: [], confirmations: [] });
    return cachedMalMaterial;
  } finally { rmSync(root, { recursive: true, force: true }); }
}

test('B 字段阈值：painPoint / users[] = 40%，其它长字段 = 20%（cjkFieldMaxFor 是唯一真源）', () => {
  assert.equal(CJK_UNCOVERED_MAX, 0.20, '整体兜底放宽到 20%');
  assert.equal(CJK_FIELD_MAX_PROSE, 0.40);
  assert.equal(CJK_FIELD_MAX_DEFAULT, 0.20);
  assert.equal(cjkFieldMaxFor('painPoint'), 0.40);
  assert.equal(cjkFieldMaxFor('users[0]'), 0.40);
  assert.equal(cjkFieldMaxFor('users[2]'), 0.40);
  assert.equal(cjkFieldMaxFor('oneLiner'), 0.20);
  assert.equal(cjkFieldMaxFor('userFlow[0].desc'), 0.20);
  assert.equal(cjkFieldMaxFor('dataFlow[3].desc'), 0.20);
  assert.equal(cjkFieldMaxFor(''), 0.20);
  // 字段闸仍按字段自己的上限生效：一个长字段超自己的阈值仍判失败
  const corpus = '把决策与架构知识沉淀成随 git 跟踪的活文档，人读和 agent 查，每个页面只写四小段人话';
  const tooMuch = { dataFlow: [{ title: '画地图', desc: '甲乙丙丁戊己庚辛壬癸子丑寅卯辰巳午未申酉' }, ...GOOD.dataFlow.slice(1)] };
  const issues = antiFabricationIssues(tooMuch, { corpus });
  assert.ok(issues.some(i => i.field === 'dataFlow[0].desc' && i.kind === 'cjk'));
});

test('B 通用词表：增补 ≤80 条、必须覆盖 owner 点名的词、且不含领域名词', () => {
  assert.ok(CJK_ALLOWED_ADDITIONS.length <= 80, '新增 ' + CJK_ALLOWED_ADDITIONS.length + ' 条（上限 80）');
  for (const word of ['手上', '陌生', '凑', '下手', '这套', '既', '常卡', '之间', '只', '跑', '时', '无',
    '取证', '懂', '又', '人又', '难', '复现', '卡在']) {
    assert.ok(CJK_ALLOWED_ADDITIONS.includes(word), '必须包含通用词：' + word);
    assert.ok(ALLOWED_TOKENS.includes(word), 'ALLOWED_TOKENS 里必须真的生效：' + word);
  }
  const forbidden = ['样本', '反编译', '恶意', '壳', '载荷', 'ida', 'ghidra', 'pyinstaller', '逆向', '漏洞', '加壳'];
  for (const bad of forbidden) {
    assert.equal(CJK_ALLOWED_ADDITIONS.includes(bad), false, '领域名词不许进通用词表：' + bad);
    assert.equal(ALLOWED_TOKENS.includes(bad), false, 'ALLOWED_TOKENS 里也不许有：' + bad);
  }
  // 每条一行注释写「通用理由」（设计显式要求）：源码里每个增补条目都带 // 通用…
  const source = readFileSync(join(HOMESEG_ROOT, 'lib', 'homeseg.js'), 'utf8');
  const start = source.indexOf('export const CJK_ALLOWED_ADDITIONS');
  const block = source.slice(start, source.indexOf(']);', start));
  const entryLines = block.split('\n').filter(line => /^\s*'[^']+',/.test(line));
  assert.equal(entryLines.length, CJK_ALLOWED_ADDITIONS.length);
  for (const line of entryLines) assert.match(line, /\/\/\s*通用/, line);
});

test('B 真实 fixture：放宽后 a1 / a2 的防编造检查都是 0 条（逐字段读数在断言里留证）', () => {
  const corpus = malRepoMaterial().corpus;
  const cases = [
    ['a1', homeFixture('a1.json')],
    ['a2', homeFixture('a2.json')],
  ];
  for (const [name, fixture] of cases) {
    assert.equal(validateHomeSegments(fixture).ok, true, name + ' 必须是 schema 合法的真实回答');
    const coverage = homeCopyCoverage(fixture, { corpus });
    assert.ok(coverage.rate <= CJK_UNCOVERED_MAX,
      name + ' 整体未覆盖率 ' + (coverage.rate * 100).toFixed(1) + '% 必须 ≤ 20%');
    const pain = coverage.fields.find(f => f.field === 'painPoint');
    assert.ok(pain, name + ' 必须有 painPoint 读数');
    assert.ok(pain.rate <= CJK_FIELD_MAX_PROSE,
      name + ' painPoint ' + (pain.rate * 100).toFixed(1) + '% 必须 ≤ 40%');
    for (const user of coverage.fields.filter(f => /^users\[\d+\]$/.test(f.field))) {
      assert.ok(user.rate <= CJK_FIELD_MAX_PROSE, name + ' ' + user.field + ' ' + (user.rate * 100).toFixed(1) + '% 必须 ≤ 40%');
    }
    // 任何够长字段都不得超它自己的字段阈值
    for (const field of coverage.fields) {
      if (field.total < CJK_MIN_FIELD_CHARS) continue;
      assert.ok(field.rate <= cjkFieldMaxFor(field.field),
        name + ' ' + field.field + ' ' + (field.rate * 100).toFixed(1) + '% 超字段上限');
    }
    assert.deepEqual(antiFabricationIssues(fixture, { corpus }), [], name + ' 放宽后必须 0 条');
  }
});

test('B 对照：旧口径（12% + 未增补词表）会拒这两条真实回答——放宽不是无根据的放行', () => {
  const corpus = malRepoMaterial().corpus;
  // 旧允许表 = 现在的表减去 2026-12-12 的增补条目（保证「未加词前」的口径可复现）。
  const legacyAllow = ALLOWED_TOKENS.filter(word => !CJK_ALLOWED_ADDITIONS.includes(word));
  for (const name of ['a1', 'a2']) {
    const coverage = homeCopyCoverage(homeFixture(name + '.json'), { corpus, allow: legacyAllow });
    // 旧口径：整体 > 12%，或任一够长字段 > 12%（字段阈值当时也是 12%）→ 整次拒收。
    const tooLong = coverage.fields.filter(f => f.total >= CJK_MIN_FIELD_CHARS && f.rate > 0.12);
    assert.ok(coverage.rate > 0.12 || tooLong.length > 0,
      name + ' 在旧口径下必被拒（整体 ' + (coverage.rate * 100).toFixed(1) + '%）');
  }
});

test('B 拉丁闸不变：真实回答变体带 fake_module_xyz 仍判 latin issue（与中文放宽无关）', () => {
  const corpus = malRepoMaterial().corpus;
  const latin = homeFixture('latin-fabricated.json');
  const issues = antiFabricationIssues(latin, { corpus });
  assert.deepEqual(issues.filter(i => i.kind === 'latin').map(i => i.token), ['fake_module_xyz']);
  assert.ok(issues.length > 0);
});

// ---------------------------------------------------------------------------
// C 人工放行（计划 §7.42-C）：拒收落候选 → 当前材料哈希才可放行 → 写 .home.json + 恰一行审计 →
// 重复幂等（不再加第二行）→ 材料变了拒绝；成功生成时清掉候选。
// ---------------------------------------------------------------------------
const REJECTED_SEGMENTS = { ...GOOD, oneLiner: 'fake_module_xyz 把代码变成能读的活文档' };

test('C 拒收落候选：anti-fabrication 失败写 .state/home-reject.json；下一次成功生成时删除', async () => {
  const { root, lore, map } = repoFixture();
  try {
    const bad = fakeBackend(async () => ({ text: JSON.stringify(REJECTED_SEGMENTS) }));
    const failed = await generateHome({
      loreDir: lore, repoRoot: root, backend: bad, map, now: new Date('2026-12-06T10:00:00Z'), warn: quiet,
    });
    assert.equal(failed.ok, false);
    const reject = readHomeReject(lore);
    assert.ok(reject, '防编造拒收必须留下可放行的候选');
    assert.equal(reject.materialHash, materialHash(buildHomeMaterial({ repoRoot: root, map, atoms: [], confirmations: [] })));
    assert.deepEqual(reject.segments, REJECTED_SEGMENTS, '候选段落原样保存（不裁剪、不改写）');
    assert.ok(reject.issues.some(i => i.kind === 'latin' && i.token === 'fake_module_xyz'));
    assert.equal(reject.backend, 'mcode');
    assert.match(reject.at, /^\d{4}-\d{2}-\d{2}T/);

    // 成功生成（材料没变、候选合规）→ 删除候选文件：没有待放行的东西就不该留着按钮。
    const good = fakeBackend(async () => ({ text: JSON.stringify(GOOD) }));
    const ok = await generateHome({
      loreDir: lore, repoRoot: root, backend: good, map, now: new Date('2026-12-06T11:00:00Z'), warn: quiet,
    });
    assert.equal(ok.ok, true);
    assert.equal(readHomeReject(lore), null);
    assert.equal(existsSync(homeRejectPath(lore)), false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('C 人工放行：当前哈希成功（fallback:false + manualAccept + 审计一行 + 清零失败）；重复幂等；哈希变化拒绝', async () => {
  const { acceptHomeReject, refreshHome } = await import('../lib/sync.js');
  const { homeFailureKey } = await import('../lib/homeseg.js');
  const { root, lore } = repoFixture();
  try {
    const warn = () => {};
    // 没有候选 → 明确拒绝（不是静默成功）
    let none = null;
    try { acceptHomeReject(lore, { warn }); } catch (e) { none = e; }
    assert.equal(none?.code, 'no-reject');

    // 造一次真实拒收：refreshHome 记失败 + generateHome 落候选
    const bad = fakeBackend(async () => ({ text: JSON.stringify(REJECTED_SEGMENTS) }));
    const failed = await refreshHome(lore, {
      backends: [bad], manual: true, now: new Date('2026-12-06T10:00:00Z'), warn,
    });
    assert.equal(failed.ok, false);
    const hash = failed.materialHash;
    assert.ok(readHomeReject(lore), '先有候选才谈放行');

    const accepted = acceptHomeReject(lore, {
      materialHash: hash, note: 'owner 看过并同意', now: new Date('2026-12-06T12:00:00Z'), warn,
    });
    assert.equal(accepted.ok, true);
    assert.equal(accepted.already, false);
    const cache = readHomeCache(lore);
    assert.equal(cache.fallback, false);
    assert.equal(cache.stale, false);
    assert.equal(cache.materialHash, hash);
    assert.deepEqual(cache.segments, REJECTED_SEGMENTS);
    assert.equal(cache.manualAccept.note, 'owner 看过并同意');
    assert.ok(Array.isArray(cache.manualAccept.issues) && cache.manualAccept.issues.length > 0);
    assert.equal('failure' in cache, false, '放行 = 采纳这次结果：旧的失败详情不再成立');

    const auditPath = join(lore, '.state', 'home-accepts.ndjson');
    const auditLines = () => readFileSync(auditPath, 'utf8').trim().split('\n').map(JSON.parse);
    assert.equal(auditLines().length, 1, '审计恰好一行');
    assert.equal(auditLines()[0].materialHash, hash);
    assert.equal(auditLines()[0].note, 'owner 看过并同意');
    assert.ok(auditLines()[0].issueCount > 0);

    // 放行即清零：同一次失败不再挂「需要人工处理」
    const failures = JSON.parse(readFileSync(join(lore, '.state', 'failures.json'), 'utf8'));
    assert.equal(failures.entries[homeFailureKey(hash)], undefined);

    // 重复调用：already:true，且**不再追加第二行**；.home.json 仍是放行结果
    const again = acceptHomeReject(lore, {
      materialHash: hash, note: '又说了一遍', now: new Date('2026-12-06T13:00:00Z'), warn,
    });
    assert.equal(again.ok, true);
    assert.equal(again.already, true);
    assert.equal(auditLines().length, 1, '幂等：审计只加一次');
    assert.deepEqual(readHomeCache(lore).segments, REJECTED_SEGMENTS);

    // 材料变了 → material-changed（旧文案绝不放行到新 README 上）
    writeFileSync(join(root, 'README.md'), '# demo\n\n换了一段完全不同的 README 正文。\n');
    let changed = null;
    try { acceptHomeReject(lore, { materialHash: hash, warn }); } catch (e) { changed = e; }
    assert.equal(changed?.code, 'material-changed');
    assert.equal(changed.message, '材料已变化，请重新生成后再放行');
    assert.equal(auditLines().length, 1, '拒绝的请求不写审计');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('A 两段式成本账：第 1 次中文失败 + 第 2 次成功 → cost.ndjson 两行（ok 逐行），attempts=2', async () => {
  const { refreshHome } = await import('../lib/sync.js');
  const { root, lore } = repoFixture();
  try {
    let calls = 0;
    const backend = fakeBackend(async () => {
      calls++;
      return { text: JSON.stringify(calls === 1 ? CJK_ONLY_BAD : GOOD), requestedModel: 'm', actualModel: 'm' };
    }, 'two-step');
    const r = await refreshHome(lore, {
      backends: [backend], manual: true, now: new Date('2026-12-06T10:00:00Z'), warn: quiet,
    });
    assert.equal(r.ok, true);
    assert.equal(r.attempts, 2);
    assert.equal(calls, 2);
    const cost = readFileSync(join(lore, '.state', 'cost.ndjson'), 'utf8').trim().split('\n').map(JSON.parse);
    assert.equal(cost.length, 2, '两次真实调用 = 两行成本（不是只留最后一行）');
    assert.deepEqual(cost.map(c => c.ok), [false, true], '每行 ok 反映那一次调用的结局');
    assert.ok(cost.every(c => c.page === 'home' && c.backend === 'two-step'));
    assert.ok(cost.every(c => typeof c.ms === 'number' && Number.isFinite(c.ms)));
  } finally { rmSync(root, { recursive: true, force: true }); }
});


