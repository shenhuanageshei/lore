#!/usr/bin/env node
// lib/cli.js —— 统一 CLI 入口（不变量④ CLI 对等；设计 §7 ⓪ 期）。
//
// 只做分发：参数映射 → 调用既有模块的既有函数。业务逻辑一律不住这里——
// per-human 记录形状与写入纪律在 lib/human.js，本文件不复制一份。
//
// 用法：node lib/cli.js <verb> [args] [--root <repo>]
//   visit <page>                        阅读痕迹（壳调用，同页短窗去重）
//   read <page> --at <version>          已阅 @ 版本戳（缺 --at 即非法：确认绑版本）
//   blackbox <module> --level <懂|半懂|黑盒>   黑盒自评
//   note --title <t> [--why <w>] [--draft]    记一条 kind:decision 原子（形状在 lib/note.js）
//   confirm <atom-id> [--why <w>] [--verdict confirm|dispute] [--by <who>]
//                                        追加一条确认记录（形状/派生在 lib/confirm.js）；
//                                        --by 缺省 unattributed——不署名就不冒充 owner（不变量⑦）
//   confirm --list                       列出决策原子的已确认 / 待确认 / 已否决（口径与 doctor 同源）
//   evidence [--json]                    证据账本（只读）：每条 decision|rejected|correction 的来源 / 定位 / 时间 / 置信 / 确认人
//   human export [--out <file>]         导出 per-human 档案（含 schemaVersion）
//   human clear --kind <k> [--yes]      清除 per-human 记录（不变量⑥「可清除」；缺 --yes 只报将删条数）
//   budget <n> [--dimension <dim>]      设每版本预算上限（dim=tokens|calls|ms，缺省 calls）
//   budget --clear                      清空预算 = 不阻断
//   doctor [--json]                     体检（只读）：报告形状在 lib/doctor.js，本文件不复制一份
//   map                                 重算地图（零 AI）：抽取 → 模块 → 拓扑 / 分层 / 入口 / 路线 → .lore/map.json
//                                       实现全部在 lib/map.js；本文件只做 --root 映射与转发
//   symbol <name> [--json]              符号反查：定义处（多处全列并标「有歧义」）+ 全部导入方 + 调用点
//                                       （本地名别名精确命中；只支持 --json）
//   refs <name> [--type import|call|all] [--offset N] [--limit M] [--json]
//                                       符号引用：--type 分栏、--offset/--limit 翻页、截断必报总数
//   impact <module> [--depth N] [--limit M] [--json]
//                                       影响面：沿反向边（谁依赖它）BFS；纯函数在 lib/impact.js
//   context <module> [--json]           上下文包：层 / 上下游 / 外部包 / 行数 / 页面存在性 / 2 跳影响 / 相关测试 / 相关文档
//   tests <module> [--json]             相关测试（直接 / 间接 / 启发式三档；同一测试只出现在最高那一档）
//   docs <module> [--json]              相关文档：docs/ 下同时点名该模块与其真实符号的文档（各自命中的符号）
//   overview [--hubs N] [--json]        全仓骨架：枢纽（按被依赖数）与模块级互相依赖（2 环）
//   glossary [loreDir] [--max <n>]      术语表：抽候选（含上一轮术语闸点名的行话）→ AI 写一句人话
//                                       （默认每批 3，上限 30）→ .lore/glossary.json
//   lint [loreDir] [--json]             五道闸：跑检查并写 .lore/.state/gates.json；有未处理 warning → exit 1
//   coldread [loreDir] [--page <id>|--home] [--max <n>]
//                                       冷读者小测：AI 只复述，判红由确定性规则做；写 gates.json 的 cold_reader
//                                       （缺省跑路线前 3 步；档位由 config 的 coldReader.enforce 决定：
//                                         false（默认）= 只记 failed / warn、退出码 0；true = 连续 2 次 failed → blocked）
//                                       （[loreDir] 缺省 <root>/.lore，相对路径按 --root 解析）
//
// 未 init（无 .lore）→ 明确报错 exit 1（HumanStoreError 冒泡到这里的唯一出口；note 同一纪律）。
// 写入侧拒绝（AtomRejected / RecordRejected）与 ConfirmError 同列：可读消息 + exit 1，不打印栈。
// 例外：doctor 是报告不是断言——缺 .lore / 非 git 都降级 unknown 并 exit 0；**除非配了捕获闸门阈值**
// （config 的 doctor: 子块或 --capture-rate-min/--gap-days-max），此时闸门不通过 → exit 1。
// 闸门口径 = 窗口捕获率（最近 N 个提交，N 默认 50，--capture-window 或 doctor.capture_window_commits 可配）。
// --now <iso>：注入「现在」——断流天数按它算，缺省真实时钟。给了却没值/解析不了 → 用法错误，
// 绝不静默回落到真实时钟（回落 = 依赖当天日期的断言会随日历自己变红；2026-10-10 实测踩过）。
// 未知 verb / 缺参数 → 用法 + exit 1。

import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  BLACKBOX_LEVELS, CLEAR_KINDS, HumanStoreError, appendHuman, blackboxRecord, clearHuman, exportHuman,
  readRecord, visitRecord,
} from './human.js';
import { diagnose, formatReport } from './doctor.js';
import { appendNote } from './note.js';
import {
  ConfirmError, DEFAULT_CONFIRMED_BY, DEFAULT_VERDICT, VERDICTS, confirmAtom, confirmationSummary, deriveStatuses, readConfirmations,
} from './confirm.js';
import { AtomRejected, RecordRejected, readAllAtoms } from './journal.js';
import { evidenceReport, formatEvidence } from './evidence.js';
import { readBudgetConfig, writeBudgetConfig } from './syncstate.js';
import { BUDGET_DIMENSIONS, DEFAULT_BUDGET_DIMENSION } from './cost.js';
import { runMap } from './map.js';
import { collectCandidates, fillPlain, readGlossary, writeGlossary } from './glossary.js';
import { resolveBackendChain } from './backend.js';
import { gatesPath, lint } from './lint.js';
import { readMap } from './write.js';
// tour[].module 归一（旧 map.json 可能把整个模块对象塞进 module）——读 map 的唯一归一点，
// 与 lib/mapload.js 的 takeMap 同一份实现（计划 t-83 / S1）。
import { normalizeMapTour } from './mapload.js';
import { buildSymbolIndex, findRefs, nearestNames } from './symbols.js';
import {
  DEFAULT_HUB_LIMIT, DEFAULT_IMPACT_DEPTH, DEFAULT_IMPACT_LIMIT,
  contextOf, impactOf, nearestModules, overviewOf,
} from './impact.js';
import { testsOf } from './testmap.js';
import { docsOf } from './docmap.js';
import {
  COLD_READER_HOME_ID, readColdReadHome, readColdReadPage, readColdReaderEnforce, runColdReader,
} from './coldreader.js';
import { refreshHome } from './sync.js';

export const USAGE = `lore — unified CLI

usage: node lib/cli.js <verb> [args] [--root <repo>]

verbs:
  visit <page>                         记录一次页面打开（壳调用；同页短窗去重）
  read <page> --at <version>           标记「已阅 @ 版本戳」（版本戳必填）
  blackbox <module> --level <level>    黑盒自评（${BLACKBOX_LEVELS.join('|')}）
  note --title <t> [--why <w>] [--draft]   记一条 kind:decision 原子（--draft = 机器代写草稿）
  confirm <atom-id> [--why <w>] [--verdict <v>] [--by <who>]
                                       确认一条原子（v = confirm|dispute，缺省 confirm；追加记录，不改原行）
                                       --by 缺省 unattributed（不署名就不冒充 owner）
  confirm --list                       列出决策原子的已确认 / 待确认 / 已否决（口径与 doctor 的 confirm 行同源）
  evidence [--json]                    证据账本（只读）：每条 decision|rejected|correction 的来源 / 定位 / 时间 / 置信 / 确认人
  human export [--out <file>]          导出 per-human 档案为可移植 JSON（含 schemaVersion）
  human clear --kind <k> [--yes]       清除 per-human 记录（k = visits|read|blackbox|checks|all）；缺 --yes 只报将删条数
  budget <n> [--dimension <d>]         设每版本预算上限（d = tokens|calls|ms，缺省 calls）
  budget --clear                       清空预算 = 不阻断（auto 立刻放行）
  doctor [--json]                      体检：hook 指向 / 上次捕获 / 断流天数 / 捕获率（窗口 + 累计，只读）
  map                                  重算地图（零 AI）：源码 → 模块 → 拓扑 / 分层 / 入口 / 路线 → .lore/map.json
  symbol <name> [--json]               符号反查：定义处（多处定义全列并标「有歧义」）+ 全部导入方 + 调用点
                                       （精确匹配导出名 / 本地名；引用只记「符号 @ 文件」，不记行号；
                                        只支持 --json，--type/--offset/--limit 属 refs，给了即用法错误）
  refs <name> [--type import|call|all] [--offset N] [--limit M] [--json]
                                       符号引用：--type 分栏；--offset / --limit 翻页；截断必报总数
                                       （非 JS/TS 文件只统计导入关系，调用点标 degraded）
  impact <module> [--depth N] [--limit M] [--json]
                                       影响面：沿反向边（谁依赖它）多跳 BFS；环单独列出、不无限展开；
                                       截断必报总数（共 N 个受影响模块，已返回 M 个）
  context <module> [--json]            上下文包：层 / 上下游 / 外部包 / 行数 / 页面存在性 / 2 跳影响 / 相关测试 / 相关文档
                                       （页面路径复用 assemble 的 pageRelFor；缺页明确说「还没有页面」）
  tests <module> [--json]              相关测试三档：直接（静态 import）/ 间接（依赖方）/ 启发式（子进程入口）
                                       （同一测试只出现在最高那一档；某档超过 20 条时截断并提示用 --json 取全量；
                                        一条都没命中就明说「没找到相关测试」，不编造；
                                        旧地图没有 tests 字段时提示「跑 lore map 重新生成」，不冒充「没有」）
  docs <module> [--json]               相关文档：docs/ 下同时点名该模块与其真实符号的文档（各自命中的符号）
                                       （只收「模块 + 真符号」同段命中的文档——泛词与顺手一提不产生边；
                                        超过 20 篇时截断并提示 --json 取全量；一条都没有就明说「没找到相关文档」；
                                        旧地图没有 docs 字段时提示「跑 lore map 重新生成」，不冒充「没有」）
  overview [--hubs N] [--json]         全仓骨架：枢纽（按被依赖数）与模块级互相依赖（A→B 且 B→A 的模块对）
  home [loreDir] [--backend <mcode|dsh>]
                                       首页五屏：生成 AI 段（homeSegments，缓存命中零调用）→ 重建 HOME.md
                                       （写 .lore/wiki/.home.json；失败回退确定性版本，不写半截文件；
                                        --backend 指定写手——手动重试可换一个，缺省按 auto 探测）
  glossary [loreDir] [--max <n>]       术语表：抽候选（含上一轮术语闸点名的行话）→ AI 写一句人话
                                       （默认每批 3，上限 30）→ .lore/glossary.json
  lint [loreDir] [--json]              五道闸：跑检查并写 .lore/.state/gates.json；有未处理 warning → exit 1
  coldread [loreDir] [--page <id>|--home] [--max <n>]
                                       冷读者小测：AI 只复述，判红由确定性规则做（本页术语表外的词 /
                                       confusing ≥ 3 条 / analogyRisk 与 breaksAt 矛盾），结果写进
                                       .lore/.state/gates.json 的 pages[<id>].cold_reader：
                                       成功 'pass'；{ status:'warn', soft:true, … } = confusing 1–2 条（改进清单）；
                                       { status:'failed'|'blocked', … } = 判红
                                       缺省对「路线前 3 步」各跑一次；档位由 config 的 coldReader.enforce 决定：
                                       false（默认）= 只记 failed / warn、退出码 0；true = 连续 2 次 failed → blocked

options:
  --root <repo>   仓库根目录（默认当前目录）
  --json          doctor / evidence / lint / symbol / refs / impact / context / tests / docs 的机器可读输出
                  （字段契约见各模块的 *_SCHEMA_VERSION；tests 的 JSON 形状 = { module, direct, indirect, heuristic, counts, notes }；
                    docs 的 JSON 形状 = { module, found, direct: [{ id, title, symbols }], counts, notes }）
  --max <n>       glossary：本次最多处理 n 个候选（闸门来源优先，其余按词排序，取前 n 个；缺省处理全部）
                  coldread：路线跑几步 / --home 的路线步数（缺省 3）
  --type <t>      refs：import|call|all（缺省 all）
  --offset <n>    refs：跳过前 n 条（缺省 0）
  --limit <m>     refs：本页最多 m 条（缺省全部；被截断时输出总数与 --offset 翻页提示）
                  impact：最多返回 m 个受影响模块（缺省 50；被截断时输出总数与 --limit 调大提示）
  --depth <n>     impact：反向 BFS 的跳数上限（缺省 2）
  --hubs <n>      overview：列出前 n 个枢纽（缺省 10；截断时输出模块总数与调大提示）
  --page <id>     coldread：只测这一页（模块 id 如 lib/cli.js，或页面路径；读该页 8 节的正文）
  --home          coldread：测首页切片（wiki/HOME.md 的标题 + 一句话 + 路线前 --max 步的摘要）
  --backend <b>   home：指定写手（mcode|dsh；缺省按 auto 探测；手动重试可换一个写手）
  --draft         note：写 status:'draft'（agent 代捕获约定——机器代写只能是草稿）
  --verdict <v>   confirm：判定（confirm|dispute，缺省 confirm）；dispute → 派生状态 disputed
  --by <who>      confirm：署名者（缺省 unattributed——只有 owner 本人署名才写 owner；机器代写不得冒充）
  --list          confirm：列出确认队列（不给 atom-id 时用它）
  --yes             human clear：确认执行（缺失时只报将删条数、不删）
  --dimension <d>   budget 的计量维度（tokens|calls|ms）；缺省 calls（后端不回报 token 用量）
  --clear           budget：清空预算（与 <n> 互斥，同时给了以 --clear 为准）
  --capture-rate-min <pct>   doctor 捕获率下限（百分数 0–100）；也可写进 .lore/config.yml 的 doctor:
  --gap-days-max <days>      doctor 断流上限（天）；也可写进 .lore/config.yml 的 doctor:
  --capture-window <n>       doctor 捕获率窗口（最近 n 个提交，默认 50）；也可写进 doctor.capture_window_commits
  --now <iso>                doctor：注入「现在」的 ISO-8601 时刻（断流天数按它算）；缺省真实时钟`;

// 与 lib/note.js / lib/serve.js 同一套解析约定：--key value + 位置参数进 _。
// 布尔开关（不取值）单列——否则 `doctor --json --root x` 会把 --root 吞成 --json 的值。
const BOOLEAN_FLAGS = new Set(['json', 'draft', 'clear', 'yes', 'list', 'home']);

// 旗标的下一个 token 又是旗标（`doctor --capture-rate-min --json`）→ 解析期报错。
// 旧实现 `out[key] = argv[++i]` 会把它吞成值：--json 静默失效、阈值变成 '--json'——正是本仓最忌的
// 「安静地不工作」（评审 🔵#4）。缺值（旗标在末尾）仍由各 verb 自己的 `--x requires <...>` 兜底，
// 那样消息更具体（--root / --out / --kind 各有各的提示）。
class FlagValueError extends Error {
  constructor(flag) { super(`flag --${flag} requires a value`); this.name = 'FlagValueError'; this.flag = flag; }
}

function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      if (BOOLEAN_FLAGS.has(key)) { out[key] = true; continue; }
      const next = argv[i + 1];
      if (next !== undefined && next.startsWith('--')) throw new FlagValueError(key);
      out[key] = next;
      i++;
    } else out._.push(a);
  }
  return out;
}

const label = r => (r.deduped ? ' (deduped)' : '');
const list = s => (s ? s.split(',').map(x => x.trim()).filter(Boolean) : []);

function cmdVisit({ page, loreDir, out }) {
  const r = appendHuman(loreDir, 'visits', visitRecord({ page }));
  out(`✓ visit ${page}${label(r)}`);
  return 0;
}

function cmdRead({ page, at, loreDir, out }) {
  const r = appendHuman(loreDir, 'read', readRecord({ page, at }));
  out(`✓ read ${page} @ ${at}${label(r)}`);
  return 0;
}

function cmdBlackbox({ module: mod, level, loreDir, out }) {
  const r = appendHuman(loreDir, 'blackbox', blackboxRecord({ module: mod, level }));
  out(`✓ blackbox ${mod} = ${level}${label(r)}`);
  return 0;
}

// note：形状与写入路径全在 lib/note.js（appendNote）——这里只做参数映射与边界检查。
// 未 init 的目录明确报错（与 visit/read/blackbox 同一纪律：不静默写散文件）。
function cmdNote({ repoRoot, loreDir, args, out, err }) {
  if (!args.title) return { code: 1, usage: 'note requires --title <title>' };
  if (!existsSync(loreDir)) {
    err(`lore: no .lore at ${loreDir} — run /lore:init first`);
    return { code: 1 };
  }
  const atom = appendNote(repoRoot, {
    title: args.title,
    why: args.why ?? '',
    component: list(args.component),
    flow: list(args.flow),
    theme: list(args.theme),
    files: list(args.files),
    anchors: list(args.anchors),
    draft: args.draft === true,
  });
  out(`✓ note ${atom.id}${atom.status === 'draft' ? ' (draft)' : ''}`);
  return { code: 0 };
}

// confirm：owner 的确认（形状、幂等、派生全在 lib/confirm.js）——这里只做参数映射与边界检查。
// 未 init 的目录明确报错（与 note/visit 同一纪律：不静默写散文件）。
function cmdConfirm({ journalDir, loreDir, args, rest, out, err }) {
  if (!existsSync(loreDir)) {
    err('lore: no .lore at ' + loreDir + ' — run /lore:init first');
    return { code: 1 };
  }
  if (args.list === true) return cmdConfirmList({ journalDir, loreDir, out });
  const atomId = rest[0];
  if (!atomId) return { code: 1, usage: 'confirm requires <atom-id> or --list' };
  // 未知 atom id / 非法 verdict → ConfirmError（在 main 的 catch 里变 exit 1），绝不静默写一条指向空气的确认。
  // 来源诚实（不变量⑦）：--by 缺省 unattributed，via 恒为 'cli'（本入口就是 CLI）；两者都落进确认记录。
  const r = confirmAtom(journalDir, {
    atom: atomId,
    verdict: args.verdict ?? DEFAULT_VERDICT,
    why: args.why ?? '',
    confirmedBy: args.by ?? DEFAULT_CONFIRMED_BY,
    via: 'cli',
  });
  const status = r.record.verdict === 'dispute' ? 'disputed' : 'confirmed';
  out('✓ confirm ' + atomId + ' → ' + status + ' · ' + r.record.id + ' · by ' + r.record.confirmed_by + label(r));
  return { code: 0 };
}

// confirm --list：确认队列的人读出口。口径与 doctor 的 confirm 行**同源**（都出自 lib/confirm.js 的派生），
// 本文件不复制一份派生规则。列出范围 = 决策原子（确认队列本身）+ 任何已被确认过的原子
// （否则「确认过一条 pitfall」在账上凭空消失）。摘要行只报决策口径（与 doctor 一致），故明确标注「决策」。
function cmdConfirmList({ journalDir, loreDir, out }) {
  const atoms = readAllAtoms(journalDir);
  const confirmations = readConfirmations(journalDir);
  const derived = deriveStatuses(atoms, confirmations);
  const summary = confirmationSummary(atoms, confirmations);
  const confirmedIds = new Set(confirmations.map(c => c.atom));
  const rows = atoms
    .map((atom, i) => ({ atom, status: derived[i].status }))
    .filter(r => r.atom.kind === 'decision' || confirmedIds.has(r.atom.id));

  out('lore confirm — ' + loreDir);
  out('  决策 已确认 ' + summary.confirmed + ' · 待确认 ' + summary.pending + ' · 已否决 ' + summary.disputed
    + '（决策 ' + summary.decisions + ' · confirmation 记录 ' + summary.records + '）');
  if (rows.length === 0) { out('  （无决策原子）'); return 0; }
  out('');
  const bucket = status => (status === 'confirmed' ? 'confirmed' : status === 'disputed' ? 'disputed' : 'pending');
  for (const [key, title, mark] of [['confirmed', '已确认', '✓'], ['pending', '待确认', '·'], ['disputed', '已否决', '✗']]) {
    const items = rows.filter(r => bucket(r.status) === key);
    if (items.length === 0) continue;
    out('  ' + title + ' (' + items.length + ')');
    for (const r of items) {
      // 派生状态来自确认记录时不再重复打印（分组名已经说了）；否则标出内联 status（draft / superseded…）
      const inline = bucket(r.status) === 'pending' && r.status ? ' [' + r.status + ']' : '';
      out('    ' + mark + ' ' + r.atom.id + inline + (r.atom.title ? ' — ' + r.atom.title : ''));
    }
  }
  return 0;
}

function cmdHumanExport({ loreDir, outPath, cwd, out }) {
  const doc = exportHuman(loreDir);
  const json = JSON.stringify(doc, null, 2) + '\n';
  if (!outPath) { out(json.trimEnd()); return 0; }
  const p = resolve(cwd, outPath);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, json);
  out(`✓ exported ${doc.records.length} records → ${p}`);
  return 0;
}

// human clear：不变量⑥「可清除」的 CLI 出口。写前只报将删条数，--yes 才真删。
// 缺 --yes → exit 1（不是 0）：静默的「什么都没做」正是本仓最忌讳的失败形态（「安静地不工作」）。
function cmdHumanClear({ loreDir, args, out, err }) {
  if (!args.kind) return { code: 1, usage: 'human clear requires --kind <' + CLEAR_KINDS.join('|') + '>' };
  const preview = clearHuman(loreDir, args.kind, { dryRun: args.yes !== true });
  if (args.yes !== true) {
    err('lore: will delete ' + preview.cleared + ' record(s) from ' + args.kind
      + ' — re-run with --yes to confirm');
    return { code: 1 };
  }
  out('✓ cleared ' + preview.cleared + ' record(s) (' + args.kind + ')');
  return { code: 0 };
}

// budget：每版本预算上限 + 计量维度（审计 D4 的「原因出口」）。
// 形状/校验全在 lib/syncstate.js 的 writeBudgetConfig（这里只做参数映射与边界检查）。
// 未 init（无 .lore）→ 明确报错：别在没初始化的目录里凭空造 .lore/.state。
function cmdBudget({ loreDir, stateDir, args, rest, out, err }) {
  if ('dimension' in args && !args.dimension) return { code: 1, usage: '--dimension requires <tokens|calls|ms>' };
  if (!existsSync(loreDir)) {
    err('lore: no .lore at ' + loreDir + ' — run /lore:init first');
    return { code: 1 };
  }
  try {
    if (args.clear === true) {
      writeBudgetConfig(stateDir, { budget: null });
      out('✓ budget cleared (未配置 = 不阻断)');
      return { code: 0 };
    }
    const raw = rest[0];
    if (raw === undefined) return { code: 1, usage: 'budget requires <n> or --clear' };
    const n = Number(raw);
    writeBudgetConfig(stateDir, { budget: n, dimension: args.dimension ?? DEFAULT_BUDGET_DIMENSION });
    const cfg = readBudgetConfig(stateDir);
    out('✓ budget ' + cfg.budget + ' (dimension ' + cfg.dimension + ')');
    return { code: 0 };
  } catch (e) {
    err('lore: ' + e.message);            // 非法取值：明确消息 + exit 1（不打印用法块，同 --level）
    return { code: 1 };
  }
}

// glossary / lint 的可选位置参数：loreDir（缺省 <root>/.lore；相对路径按 --root 解析）。
function loreDirFromArgs(rest, repoRoot) {
  const raw = rest[0];
  return raw ? resolve(repoRoot, raw) : join(repoRoot, '.lore');
}

// glossary：抽候选（确定性）→ AI 写人话（每批 ≤30）→ 落盘 glossary.json。
// 唯一异步 verb：main() 对它返回 Promise<number>（其余 verb 仍返回 number）。
// 失败纪律：没候选就明确说「没有候选」；后端不可用 / 漏写词条 → 明确报错，绝不写半个术语表。
async function cmdGlossary({ repoRoot, args, rest, out, err, backend = null, resolveBackends = null }) {
  const loreDir = loreDirFromArgs(rest, repoRoot);
  if (!existsSync(loreDir)) {
    err('lore: no .lore at ' + loreDir + ' — run /lore:init first');
    return { code: 1 };
  }
  let max = null;
  if ('max' in args) {
    const raw = String(args.max ?? '');
    if (!/^\d+$/.test(raw) || Number(raw) < 1) return { code: 1, usage: '--max requires a positive integer' };
    max = Number(raw);
  }

  let candidates;
  try {
    candidates = collectCandidates({ loreDir });            // 规则全在 lib/glossary.js + lib/terms.js，本文件不复制
  } catch (e) {
    err('lore: cannot collect glossary candidates: ' + e.message);
    return { code: 1 };
  }
  out('lore glossary — ' + loreDir);
  if (candidates.length === 0) {
    out('没有候选：map.json / 页面 / 上一轮术语闸告警里都没有可收的词（未调用 AI）。');
    return { code: 0 };
  }
  const limited = max === null ? candidates : candidates.slice(0, max);
  // 闸门点名的词置顶（lib/glossary.js 的候选排序）：--max 一次补齐行话，而不是按字母序排到末尾。
  // N 必须可见——用户才知道「这次补的里面有多少是闸门点名的行话」。
  const gateCount = candidates.filter(c => c.fromGate === true).length;
  out('  候选 ' + candidates.length + ' 个'
    + (gateCount > 0 ? '（其中来自闸门的 ' + gateCount + ' 个）' : '')
    + (limited.length < candidates.length ? '（--max ' + max + '，本次取前 ' + limited.length + ' 个）' : ''));

  let chain = null;
  if (backend) chain = [backend];
  else {
    try { chain = await (resolveBackends ? resolveBackends() : resolveBackendChain('auto')); }
    catch (e) { err('lore: cannot resolve writer backend: ' + e.message); return { code: 1 }; }
  }
  const writer = (chain ?? []).filter(Boolean)[0] ?? null;
  if (!writer) {
    err('lore: no writer backend available (mcode/dsh) — run "lore doctor", or set LORE_MCODE_BIN / LORE_DSH_BIN');
    return { code: 1 };
  }

  let prior = null;
  try { prior = readGlossary(loreDir); }
  catch (e) { err('lore: ' + e.message); return { code: 1 }; }

  try {
    const r = await fillPlain({ terms: limited, backend: writer, glossary: prior, repoRoot: dirname(loreDir) });
    // 一条都没写成 → 明确失败且不落盘：写出「有词无解释」的半张表比不写更糟。
    if (r.pending > 0 && r.written === 0) {
      err('lore: glossary failed: ' + r.pending + ' 个词一条都没写成，未写入 glossary.json');
      reportGlossaryIssues(r, err);
      return { code: 1 };
    }
    const p = writeGlossary(loreDir, r.glossary);
    out('  写入 ' + r.written + ' · 跳过 ' + r.skipped + ' · 批次 ' + r.batches
      + (r.batchSizes.length ? '（' + r.batchSizes.join(' + ') + '）' : '')
      + (r.retriedBatches.length ? ' · 重试成功 ' + r.retriedBatches.length + ' 批' : '')
      + (r.failedBatches.length ? ' · 跳过 ' + r.failedBatches.length + ' 批' : '')
      + (r.dropped.length ? ' · 丢弃 ' + r.dropped.length + ' 条' : ''));
    reportGlossaryIssues(r, out);
    out('✓ glossary → ' + p);
    return { code: 0 };
  } catch (e) {
    // 后端不可用 / 坏输出：明确失败，不写半个术语表（fillPlain 失败时什么都还没落盘）。
    err('lore: glossary failed: ' + e.message);
    return { code: 1 };
  }
}

// 失败批次 / 被丢弃的条目 / 最终没写进去的词，一律逐条列出来（本仓纪律：绝不静默）。
function reportGlossaryIssues(r, write) {
  for (const b of r.failedBatches) {
    write('  跳过批次（重试后仍非合法 JSON）：' + b.terms.join('、'));
  }
  for (const d of r.dropped) {
    write('  丢弃条目：' + (d.term || '(缺少 term)') + ' — ' + d.reason);
  }
  if (r.skippedTerms.length) {
    write('  跳过的词（本次未写入）：' + r.skippedTerms.join('、'));
  }
}

// lint：五道闸（实现全在 lib/lint.js，本文件不复制判定）。lint() 自己写 gates.json。
// 退出码 = warn 语义：有未处理 warning（或 blocked 页）→ 1。
function cmdLint({ repoRoot, args, rest, out, err }) {
  const loreDir = loreDirFromArgs(rest, repoRoot);
  if (!existsSync(loreDir)) {
    err('lore: no .lore at ' + loreDir + ' — run /lore:init first');
    return { code: 1 };
  }
  let r;
  try { r = lint({ loreDir }); }
  catch (e) { err('lore: lint failed: ' + e.message); return { code: 1 }; }

  if (args.json === true) {
    out(JSON.stringify({
      loreDir,
      passed: r.passed,
      summary: r.summary,
      blocked: r.blocked,
      warnings: r.warnings.map(w => ({
        id: w.id, gate: w.gate, page: w.page, key: w.key,
        message: w.message, status: w.status, handled: w.handled, reason: w.reason,
      })),
      gatesPath: r.gatesPath,
    }, null, 2));
  } else {
    out('lore lint — ' + loreDir);
    for (const w of r.warnings) {
      out('  [' + w.gate + '] ' + w.page + ' · ' + w.key + '：' + w.message
        + (w.handled ? '（已处理：' + w.status + '）' : ''));
    }
    if (r.warnings.length === 0) out('  （无 warning）');
    out('  warning ' + r.summary.warnings + ' · 未处理 ' + r.summary.unhandled + ' · 豁免 ' + r.summary.waived
      + ' · 修复 ' + r.summary.fixed + ' · blocked ' + r.summary.blocked + ' → ' + (r.passed ? 'passed' : 'failed'));
    out('  gates.json → ' + r.gatesPath);
  }
  if (!r.passed) {
    err('lore: lint has ' + r.summary.unhandled + ' unhandled warning(s) and ' + r.summary.blocked
      + ' blocked page(s) — fix or waive them in ' + r.gatesPath);
    return { code: 1 };
  }
  return { code: 0 };
}

// home：生成首页 AI 段（规格 §2.1-1 / 计划 §7.3 五屏）+ 重建 HOME.md。
// 这是「手动生成」的唯一 CLI 入口；sync finalize 默认 --no-ai，只有显式 --with-ai 才走同一条语义。
// 失败纪律：失败也把确定性版本落进 .home.json（页面照常可读），但退出码非零（绝不假装成功）。
// 旗标纪律（与 symbol / impact 同一条）：不支持的旗标必须报错——静默忽略会让用户以为它生效了。
const HOME_FLAGS = new Set(['backend']);
// 首页手动重试可指定的写手（与 server.js 的 ENABLED_WRITERS 同一份口径：只认 enabled 的两个）。
const HOME_BACKENDS = Object.freeze(['mcode', 'dsh']);
async function cmdHome({ repoRoot, args = {}, rest, out, err, backend = null, resolveBackends = null }) {
  const loreDir = loreDirFromArgs(rest, repoRoot);
  if (!existsSync(loreDir)) {
    err('lore: no .lore at ' + loreDir + ' — run /lore:init first');
    return { code: 1 };
  }
  const badFlag = rejectUnsupportedFlags('home', args, HOME_FLAGS);
  if (badFlag) return { code: 1, usage: badFlag };
  // --backend（计划 §7.41-4）：手动重试换写手。非法值/空值一律用法错误——
  // 静默回落到 auto 会让用户以为写手换了，实际却还是同一个。
  let requested = null;
  if ('backend' in args) {
    const raw = String(args.backend ?? '').trim();
    if (!raw) return { code: 1, usage: 'home --backend requires <' + HOME_BACKENDS.join('|') + '>' };
    if (!HOME_BACKENDS.includes(raw)) {
      return { code: 1, usage: 'home --backend must be ' + HOME_BACKENDS.join('|') + ' (got "' + raw + '")' };
    }
    requested = raw;
  }
  let chain = null;
  if (backend) chain = [backend];
  else if (requested) {
    try { chain = await (resolveBackends ? resolveBackends(requested) : resolveBackendChain(requested)); }
    catch (e) { err('lore: cannot resolve writer backend: ' + e.message); return { code: 1 }; }
    if (!Array.isArray(chain) || chain.length === 0) {
      err('lore: writer backend unavailable: ' + requested + ' — run "lore doctor" or pick another --backend');
      return { code: 1 };
    }
  } else {
    try { chain = await (resolveBackends ? resolveBackends() : resolveBackendChain('auto')); }
    catch (e) { err('lore: cannot resolve writer backend: ' + e.message); return { code: 1 }; }
  }
  out('lore home — ' + loreDir);
  let r;
  try {
    r = await refreshHome(loreDir, { backends: chain, manual: true });
  } catch (e) {
    err('lore: home generation failed: ' + e.message);
    return { code: 1 };
  }
  if (r.cacheHit) {
    out('  材料没变：缓存命中（零 AI 调用）');
  } else if (r.ok) {
    out('  ✓ AI 段已生成' + (r.writer?.backend ? ' · 写手 ' + r.writer.backend : '')
      + (r.writer?.requested ? ' · 模型 ' + r.writer.requested : ''));
    if (r.writer?.replaced) {
      out('  ⚠ 模型被替换：请求 ' + (r.writer.requested ?? '未知') + '，实际 ' + (r.writer.actual ?? '未知'));
    }
  } else {
    err('lore: home generation failed (' + (r.failure?.reasonKind ?? 'unknown') + '): ' + (r.failure?.message ?? ''));
    out('  已回退确定性版本（页面照常可读）');
  }
  out('  .home.json → ' + join(loreDir, 'wiki', '.home.json'));
  out('  HOME.md → ' + r.homePath);
  return { code: r.ok || r.cacheHit ? 0 : 1 };
}

// coldread：冷读者小测（规格 §9）。AI 只复述，判红由 lib/coldreader.js 的确定性规则做——
// 本文件只做参数映射、目标解析与输出，不复制任何判定。
// 三档可见：warn（confusing 1–2 条的改进清单）/ failed（判红）/ blocked（enforce 档连续 2 次 failed）。
// 档位来自 config 的 coldReader.enforce（缺省 false）：failed 档只记录、退出码 0；
// enforce=true 才「连续 2 次 failed → blocked」并在出现判红时退出码非零（soft warn 不阻断）。
async function cmdColdread({ repoRoot, args, rest, out, err, backend = null, resolveBackends = null }) {
  // map.json / glossary.json / 页面解析的错误消息本来就以 "lore: " 开头：别叠成「lore: lore: …」。
  const failMessage = e => {
    const m = String(e?.message ?? e);
    return m.startsWith('lore: ') ? m : 'lore: ' + m;
  };
  const loreDir = loreDirFromArgs(rest, repoRoot);
  if (!existsSync(loreDir)) {
    err('lore: no .lore at ' + loreDir + ' — run /lore:init first');
    return { code: 1 };
  }
  // 档位解析失败 = 显式失败（不静默回落到 warn：enforce=true 的拼写错误不该被当成「没配置」）。
  let enforce;
  try { enforce = readColdReaderEnforce(loreDir); }
  catch (e) { err(failMessage(e)); return { code: 1 }; }
  if ('page' in args && !args.page) return { code: 1, usage: '--page requires <page-id>' };
  const pageArg = 'page' in args ? String(args.page) : null;
  if (args.home === true && pageArg) return { code: 1, usage: '--page and --home are mutually exclusive' };
  let max = 3;
  if ('max' in args) {
    const raw = String(args.max ?? '');
    if (!/^\d+$/.test(raw) || Number(raw) < 1) return { code: 1, usage: '--max requires a positive integer' };
    max = Number(raw);
  }

  let map;
  let glossary;
  try { map = readMap(loreDir); } catch (e) { err(failMessage(e)); return { code: 1 }; }
  try { glossary = readGlossary(loreDir); } catch (e) { err(failMessage(e)); return { code: 1 }; }

  // 旧 map.json 的 tour[].module 可能是整个模块对象（见 lib/mapload.js 的 normalizeMapTour）：
  // 先归一成字符串 id 再用，否则 --page 的「路线第 N 步」会丢掉、整批还会把对象当 pageId。
  const tour = (normalizeMapTour(map)?.tour ?? []).filter(t => t && t.module);
  const stepOf = id => tour.find(t => t.module === id)?.step ?? null;
  // 先把所有目标页解析完再调用后端：缺页 = 整次失败，不写半批 gates（失败纪律）。
  const targets = [];
  try {
    if (args.home === true) {
      const home = readColdReadHome({ loreDir, map, max });
      targets.push({
        page: home.page,
        prompt: home.prompt,
        allowedPageIds: home.allowedPageIds,
        checkAnalogy: false,                       // 首页没有类比段，规则③不适用
        label: COLD_READER_HOME_ID + ' · 首页（路线前 ' + home.steps.length + ' 步）',
      });
    } else if (pageArg) {
      const { page } = readColdReadPage({ loreDir, pageId: pageArg });
      const step = stepOf(page.id);
      targets.push({
        page, prompt: null, allowedPageIds: null, checkAnalogy: true,
        label: page.id + (step ? ' · 路线第 ' + step + ' 步' : ''),
      });
    } else {
      if (tour.length === 0) {
        err('lore: map.json has no tour — run "lore map" first, or use --page <id>');
        return { code: 1 };
      }
      for (const t of tour.slice(0, max)) {
        const { page } = readColdReadPage({ loreDir, pageId: t.module });
        targets.push({
          page, prompt: null, allowedPageIds: null, checkAnalogy: true,
          label: page.id + ' · 路线第 ' + t.step + ' 步',
        });
      }
    }
  } catch (e) {
    err(failMessage(e));
    return { code: 1 };
  }

  // 后端解析口径与 glossary 一致（单测可注入 backend / resolveBackends）；不可用 = 明确失败。
  let chain = null;
  if (backend) chain = [backend];
  else {
    try { chain = await (resolveBackends ? resolveBackends() : resolveBackendChain('auto')); }
    catch (e) { err('lore: cannot resolve writer backend: ' + e.message); return { code: 1 }; }
  }
  const reader = (chain ?? []).filter(Boolean)[0] ?? null;
  if (!reader) {
    err('lore: no writer backend available (mcode/dsh) — run "lore doctor", or set LORE_MCODE_BIN / LORE_DSH_BIN');
    return { code: 1 };
  }

  out('lore coldread — ' + loreDir);
  // 档位必须可见：warn 档（默认）只记录、不阻断；enforce=true 才沿用旧阻断行为。
  out('  档位：' + (enforce
    ? 'coldReader.enforce=true —— 连续 2 次失败 → blocked（不再自动重写）'
    : '本次以 warn 记录（coldReader.enforce=false）—— 只报 warn，不写 blocked，退出码 0'));
  const results = [];
  for (const target of targets) {
    let r;
    try {
      r = await runColdReader({
        page: target.page, map, glossary, backend: reader, loreDir, repoRoot: dirname(loreDir),
        prompt: target.prompt, allowedPageIds: target.allowedPageIds, checkAnalogy: target.checkAnalogy,
        enforce,
      });
    } catch (e) {
      err('lore: coldread failed for ' + target.page.id + ': ' + e.message);
      return { code: 1 };
    }
    results.push({ target, r });
  }

  const counts = { pass: 0, warn: 0, failed: 0, blocked: 0 };
  results.forEach(({ target, r }, i) => {
    out('[' + (i + 1) + '/' + results.length + '] ' + target.label);
    out('  复述：' + r.recap);
    if (Number(r.attempts) > 1) out('  （冷读者输出不合格，已重试 ' + (r.attempts - 1) + ' 次）');
    // 三档可见（与 gates.json 同口径）：warn = confusing 1–2 条的改进清单；failed = 判红；blocked = enforce 档连续失败。
    const verdict = r.passed ? 'pass' : (r.blocked ? 'blocked' : (r.status === 'failed' ? 'failed' : 'warn'));
    if (r.passed) {
      out('  ✅ pass（warn 口径：不阻断）');
    } else {
      out('  ❌ ' + verdict + '：' + r.reasons.join('；'));
      out(r.blocked
        ? '  处置：blocked —— 连续 ' + r.failures + ' 次失败，停下来等人（coldReader.enforce=true，不再自动重写）'
        : (verdict === 'failed'
          ? '  处置：failed —— 判红（coldReader.enforce=' + enforce + '）；默认 warn 档不进 sync 工单，enforce=true 才进重写队列'
          : '  处置：warn —— confusing 1–2 条只记改进清单，不进工单、不阻断'));
    }
    counts[verdict]++;
  });
  const red = counts.failed + counts.blocked;
  out('汇总：' + results.length + ' 页 · pass ' + counts.pass + ' · warn ' + counts.warn + ' · failed ' + counts.failed
    + ' · blocked ' + counts.blocked
    + (enforce
      ? (red > 0 ? '（enforce=true：判红页不再自动重写；退出码非零）' : '（enforce=true：无判红）')
      : '（warn 档：只记 failed / warn、不阻断）'));
  out('gates.json → ' + gatesPath(loreDir));
  // warn 档（默认）永远 exit 0：soft warn 与 failed 都不做阻断级动作；只有 enforce=true 的判红（failed / blocked）才是失败。
  return { code: enforce && red > 0 ? 1 : 0 };
}

// ---------- t-30：symbol / refs（纯函数在 lib/symbols.js，本文件只做参数映射与输出） ----------

function readMapOrReport(loreDir, err, { requireSymbolMap = false } = {}) {
  try {
    return { map: readMap(loreDir, { requireSymbolMap }) };
  } catch (e) {
    const message = String(e?.message ?? e);
    err(message.startsWith('lore: ') ? message : 'lore: ' + message);
    return { map: null };
  }
}

// 两行独立：导入方降级与定义方降级可以同时成立，任何一行都不得被另一行的 return 吞掉。
function printDegradedLine(refs, out) {
  if (refs.degradedFiles.length > 0) {
    out('  该符号在 ' + refs.degradedFiles.length + ' 个非 JS/TS 文件中只统计了导入关系，调用点未知：'
      + refs.degradedFiles.join('、'));
  }
  if (refs.definitionDegradedFiles.length > 0) {
    out('  该符号定义在非 JS/TS 文件中，调用点未知：' + refs.definitionDegradedFiles.join('、'));
  }
}

// 别名命中：明确告诉用户「查的是本地名，规范名是什么、定义在哪」（计划 §7.1）。
function printAliasLine(refs, out) {
  if (refs.alias) {
    const defs = refs.definitions.length > 0
      ? refs.definitions.map(definition => definition.file).join('、')
      : '本仓未找到定义';
    out('  ' + refs.alias.from + ' 是 ' + refs.alias.to + ' 的别名（定义 ' + defs + '）');
  } else if (refs.aliasConflicts && refs.aliasConflicts.length > 0) {
    out('  别名有歧义：' + refs.name + ' 可能指向 ' + refs.aliasConflicts.join('、') + '（不猜，请用规范名查询）');
  }
}

function printNearest(index, name, out) {
  const nearest = nearestNames(index, name, { limit: 3 });
  if (nearest.length > 0) {
    out('  只是相似，不是命中：' + nearest.map(candidate => candidate.name).join('、'));
  }
}

// symbol：定义处（多处全列，不猜）+ 全部导入方 + 调用点。精确匹配（含本地名别名），不回退模糊搜索。
// 支持的旗标只有 --json；--type / --offset / --limit 属于 refs 的旗标，给了就报用法错误——
// 静默忽略会让用户以为过滤 / 翻页生效了（本仓最忌的「安静地不工作」）。
function cmdSymbol({ args, rest, loreDir, out, err }) {
  const name = rest[0];
  if (!name) return { code: 1, usage: 'symbol requires <name>' };
  for (const key of Object.keys(args)) {
    if (key === '_' || key === 'root' || key === 'json') continue;
    return { code: 1, usage: 'symbol does not accept --' + key + ' (symbol supports only --json)' };
  }
  const { map } = readMapOrReport(loreDir, err, { requireSymbolMap: true });
  if (!map) return { code: 1 };
  const index = buildSymbolIndex(map);
  const refs = findRefs(index, name, { type: 'all' });

  if (args.json === true) {
    out(JSON.stringify({
      name: refs.name,
      resolvedName: refs.resolvedName,
      alias: refs.alias,
      aliasConflicts: refs.aliasConflicts,
      found: refs.found,
      definitions: refs.definitions,
      imports: refs.imports,
      calls: refs.calls,
      importTotal: refs.importTotal,
      callTotal: refs.callTotal,
      total: refs.total,
      degraded: refs.degraded,
      degradedFiles: refs.degradedFiles,
      definitionDegradedFiles: refs.definitionDegradedFiles,
    }, null, 2));
    return { code: refs.found ? 0 : 1 };
  }

  out('lore symbol — ' + name);
  printAliasLine(refs, out);
  if (refs.definitions.length === 0) {
    out('  没有这个符号：' + name + '（本仓没有这个名字的定义）');
    if (refs.importTotal > 0 || refs.callTotal > 0) {
      out('  但看到 ' + refs.importTotal + ' 处导入 / ' + refs.callTotal + ' 处调用（定义可能不在本仓）');
    }
    printNearest(index, name, out);
    printDegradedLine(refs, out);
    return { code: 1 };
  }

  out('  定义 ' + refs.definitions.length + ' 处'
    + (refs.definitions.length > 1 ? '（有歧义：同名符号多处定义，全部列出，不猜）' : ''));
  for (const definition of refs.definitions) out('    · ' + definition.file);

  out('  import ' + refs.importTotal + ' 处');
  if (refs.imports.length === 0) out('    （无）');
  // 与规范名比较（用别名查询时 name 是本地名，拿它比较会把别名后缀吞掉）。
  for (const ref of refs.imports) {
    const alias = ref.localName && ref.localName !== refs.resolvedName ? ' · 本地名 ' + ref.localName : '';
    out('    · ' + ref.file + alias + '（' + ref.via + '）');
  }

  out('  call ' + refs.callTotal + ' 处');
  if (refs.calls.length === 0) out('    （无）');
  for (const ref of refs.calls) {
    out('    · ' + ref.file + ' · ' + ref.localName + '（' + ref.kind + '）');
  }
  printDegradedLine(refs, out);
  return { code: 0 };
}

// refs：--type 分栏、--offset/--limit 翻页；截断必须报总数（绝不静默截断）。
function cmdRefs({ args, rest, loreDir, out, err }) {
  const name = rest[0];
  if (!name) return { code: 1, usage: 'refs requires <name>' };
  const type = 'type' in args ? String(args.type ?? '') : 'all';
  if (type !== 'all' && type !== 'import' && type !== 'call') {
    return { code: 1, usage: '--type requires import|call|all' };
  }
  let offset = 0;
  if ('offset' in args) {
    const raw = String(args.offset ?? '');
    if (!/^\d+$/.test(raw)) return { code: 1, usage: '--offset requires a non-negative integer' };
    offset = Number(raw);
  }
  let limit = null;
  if ('limit' in args) {
    const raw = String(args.limit ?? '');
    if (!/^\d+$/.test(raw) || Number(raw) < 1) return { code: 1, usage: '--limit requires a positive integer' };
    limit = Number(raw);
  }

  const { map } = readMapOrReport(loreDir, err, { requireSymbolMap: true });
  if (!map) return { code: 1 };
  const index = buildSymbolIndex(map);
  const refs = findRefs(index, name, { type });

  const rows = [
    ...refs.imports.map(ref => ({ type: 'import', ...ref })),
    ...refs.calls.map(ref => ({ type: 'call', ...ref })),
  ];
  const total = rows.length;
  const page = rows.slice(offset, limit === null ? undefined : offset + limit);
  const returned = page.length;
  // 「还有下一页」= 本页之后仍有结果（offset 越界时 returned 也是 0，但用 hasMore 区分）。
  const hasMore = offset + returned < total;
  const outOfRange = offset > 0 && offset >= total;
  const truncated = limit !== null && hasMore;
  const pageImports = page.filter(row => row.type === 'import');
  const pageCalls = page.filter(row => row.type === 'call');

  if (args.json === true) {
    out(JSON.stringify({
      name,
      resolvedName: refs.resolvedName,
      alias: refs.alias,
      aliasConflicts: refs.aliasConflicts,
      found: refs.found,
      definitions: refs.definitions,
      imports: pageImports.map(({ type, ...ref }) => ref),
      calls: pageCalls.map(({ type, ...ref }) => ref),
      importTotal: refs.importTotal,
      callTotal: refs.callTotal,
      total,
      offset,
      limit,
      returned,
      truncated,
      hasMore,
      outOfRange,
      degraded: refs.degraded,
      degradedFiles: refs.degradedFiles,
      definitionDegradedFiles: refs.definitionDegradedFiles,
    }, null, 2));
    return { code: refs.found ? 0 : 1 };
  }

  out('lore refs — ' + name);
  if (!refs.found) {
    out('  没有这个符号：' + name);
    printAliasLine(refs, out);
    printNearest(index, name, out);
    return { code: 1 };
  }
  printAliasLine(refs, out);
  out('  定义 ' + refs.definitions.length + ' 处');
  for (const definition of refs.definitions) out('    · ' + definition.file);

  if (type !== 'call') {
    out('  import (' + refs.importTotal + ')');
    if (pageImports.length === 0) out('    （本页无）');
    for (const ref of pageImports) {
      const alias = ref.localName && ref.localName !== refs.resolvedName ? ' · 本地名 ' + ref.localName : '';
      out('    · ' + ref.file + alias + '（' + ref.via + '）');
    }
  }
  if (type !== 'import') {
    out('  call (' + refs.callTotal + ')');
    if (pageCalls.length === 0) out('    （本页无）');
    for (const ref of pageCalls) out('    · ' + ref.file + ' · ' + ref.localName + '（' + ref.kind + '）');
  }
  // 计数口径：只要本页没拿全（returned < total）就必须报「共 N 条，已返回 M 条（offset K）」；
  // offset 越界单独点名，不让用户把「翻到空页」误读成「没有引用」。
  if (returned < total) {
    out('  共 ' + total + ' 条，已返回 ' + returned + ' 条（offset ' + offset + '）'
      + (hasMore ? '，用 --offset 翻页' : ''));
  } else {
    out('  共 ' + total + ' 条');
  }
  // offset 越界：额外明确点名（不让用户把「翻到空页」误读成「没有引用」）。
  if (outOfRange) out('  offset 已越界（总数 ' + total + '）');
  printDegradedLine(refs, out);
  return { code: 0 };
}

// ---------- t-28：impact / context / overview（纯函数在 lib/impact.js，本文件只做参数映射与输出） ----------

// 每个动词支持的旗标集合：给了别的旗标必须报用法错误——静默忽略会让用户以为过滤生效了（t-30 评审第 5 条同类）。
const IMPACT_FLAGS = new Set(['depth', 'limit', 'json']);
const CONTEXT_FLAGS = new Set(['json']);
const OVERVIEW_FLAGS = new Set(['hubs', 'json']);
const TESTS_FLAGS = new Set(['json']);
const DOCS_FLAGS = new Set(['json']);
// context 的「相关测试」只列直接档前 3 个（其余两档只报数量，明细交给 lore tests）。
const CONTEXT_TESTS_SAMPLE = 3;
// context 的「相关文档」只列前 3 篇（其余只报数量，明细交给 lore docs）。
const CONTEXT_DOCS_SAMPLE = 3;
// 单档展示上限（计划 §7.6 验收 5 / §7.7 验收 6）：超过就截断并提示 --json 取全量，绝不静默截断。
const TESTS_TRUNCATE_AT = 20;
const DOCS_TRUNCATE_AT = 20;

function rejectUnsupportedFlags(verb, args, allowed) {
  const supported = [...allowed].sort().map(key => '--' + key).join(' / ');
  for (const key of Object.keys(args)) {
    if (key === '_' || key === 'root' || allowed.has(key)) continue;
    return verb + ' does not accept --' + key + ' (' + verb + ' supports ' + supported + ')';
  }
  return null;
}

// 正整数旗标：缺省 → { value: null }（调用方用模块自己的默认值）；非法 → 用法错误，不静默回落默认值。
function positiveIntArg(args, key) {
  if (!(key in args)) return { value: null };
  const raw = String(args[key] ?? '');
  if (!/^\d+$/.test(raw) || Number(raw) < 1) return { usage: '--' + key + ' requires a positive integer' };
  return { value: Number(raw) };
}

function printNearestModules(map, moduleArg, out) {
  const nearest = nearestModules(map, moduleArg, { limit: 3 });
  if (nearest.length > 0) out('  只是相似，不是命中：' + nearest.map(candidate => candidate.module).join('、'));
}

// impact：影响面（谁会被我影响）。只走反向边，正向依赖交给 symbol / refs。
function cmdImpact({ args, rest, loreDir, out, err }) {
  const moduleArg = rest[0];
  if (!moduleArg) return { code: 1, usage: 'impact requires <module>' };
  const badFlag = rejectUnsupportedFlags('impact', args, IMPACT_FLAGS);
  if (badFlag) return { code: 1, usage: badFlag };
  const depth = positiveIntArg(args, 'depth');
  if (depth.usage) return { code: 1, usage: depth.usage };
  const limit = positiveIntArg(args, 'limit');
  if (limit.usage) return { code: 1, usage: limit.usage };

  const { map } = readMapOrReport(loreDir, err);
  if (!map) return { code: 1 };
  const r = impactOf(map, moduleArg, {
    depth: depth.value ?? DEFAULT_IMPACT_DEPTH,
    limit: limit.value ?? DEFAULT_IMPACT_LIMIT,
  });

  if (args.json === true) {
    out(JSON.stringify(r, null, 2));
    return { code: r.found ? 0 : 1 };
  }

  out('lore impact — ' + moduleArg + '（depth ≤ ' + r.depth + '）');
  if (!r.found) {
    out('  没有这个模块：' + moduleArg);
    printNearestModules(map, moduleArg, out);
    return { code: 1 };
  }
  if (r.total === 0) out('  （没有模块依赖它）');
  for (const hit of r.hits) out('  ' + hit.module + '（' + hit.hop + ' 跳）');
  for (const cycle of r.cycles) {
    out(cycle.length === 3
      ? '  检测到互相依赖：' + cycle[0] + ' ↔ ' + cycle[1] + '，该支已停止展开'
      : '  检测到循环依赖：' + cycle.join(' → ') + '，该支已停止展开');
  }
  // 截断必报数（沿用 t-30 规矩）：绝不静默截断。
  if (r.truncated) {
    out('  共 ' + r.total + ' 个受影响模块，已返回 ' + r.returned + ' 个（depth ≤ ' + r.depth + '），用 --limit 调大');
  } else {
    out('  共 ' + r.total + ' 个受影响模块（depth ≤ ' + r.depth + '）');
  }
  return { code: 0 };
}

// context：改这个模块之前的上下文包。页面存在性在这一层注入（lib/impact.js 保持纯函数、零 IO）。
function cmdContext({ args, rest, loreDir, out, err }) {
  const moduleArg = rest[0];
  if (!moduleArg) return { code: 1, usage: 'context requires <module>' };
  const badFlag = rejectUnsupportedFlags('context', args, CONTEXT_FLAGS);
  if (badFlag) return { code: 1, usage: badFlag };

  const { map } = readMapOrReport(loreDir, err);
  if (!map) return { code: 1 };
  const pageExists = rel => existsSync(join(loreDir, 'wiki', rel));
  const ctx = contextOf(map, moduleArg, { pageExists });

  if (args.json === true) {
    out(JSON.stringify(ctx, null, 2));
    return { code: ctx.found ? 0 : 1 };
  }

  out('lore context — ' + moduleArg);
  if (!ctx.found) {
    out('  没有这个模块：' + moduleArg);
    printNearestModules(map, moduleArg, out);
    return { code: 1 };
  }
  out('  层：' + (ctx.layerName ?? '未知') + (ctx.layer === null ? '' : '（layer ' + ctx.layer + '）')
    + ' · 依赖深度 ' + (ctx.depth === null ? '未知' : ctx.depth));
  out('  行数 ' + (ctx.loc === null ? '未知（map 是旧版本？跑 lore map 重新生成）' : ctx.loc)
    + ' · 扇入 ' + ctx.fanIn + ' · 扇出 ' + ctx.fanOut);
  out('  上游（谁依赖它，' + ctx.upstream.length + '）：' + (ctx.upstream.length ? ctx.upstream.join('、') : '（无）'));
  out('  下游（它依赖谁，' + ctx.downstream.length + '）：' + (ctx.downstream.length ? ctx.downstream.join('、') : '（无）'));
  out('  外部包（' + ctx.external.length + '）：' + (ctx.external.length ? ctx.external.join('、') : '（无）'));
  if (ctx.page.path === null) {
    out('  页面：无法由模块 id 得出页面路径（id 不安全）');
  } else if (ctx.page.exists === true) {
    out('  页面：' + ctx.page.path + ' ✓ 存在');
  } else if (ctx.page.exists === false) {
    out('  页面：' + ctx.page.path + ' —— 该模块还没有页面（跑 lore sync write 生成）');
  } else {
    out('  页面：' + ctx.page.path + ' · 存在性未知（未注入 pageExists）');
  }
  out('  2 跳影响：' + ctx.impact2.count + ' 个'
    + (ctx.impact2.sample.length
      ? '（' + ctx.impact2.sample.join('、') + (ctx.impact2.count > ctx.impact2.sample.length ? ' …' : '') + '）'
      : ''));
  // t-33「相关测试」：直接档按测试文件名稳定升序列 ≤3 个（testsOf 已排序），其余两档只报数量。
  // 旧地图没有 tests 字段时明说「地图太旧」，不把它冒充成「没有相关测试」（与 symbol 的版本闸同纪律）。
  if (!Array.isArray(map.tests)) {
    out('  相关测试：（地图没有 tests 字段——跑 lore map 重新生成）');
  } else {
    const related = testsOf(map, ctx.id);
    const direct = related.direct.slice(0, CONTEXT_TESTS_SAMPLE);
    const indirectCount = related.counts.indirect;
    const heuristicCount = related.counts.heuristic;
    if (direct.length === 0 && indirectCount === 0 && heuristicCount === 0) {
      out('  相关测试：没找到相关测试（静态 import 与子进程入口都没命中）');
    } else if (direct.length === 0) {
      out('  相关测试：直接 0 个 · 另有 ' + indirectCount + ' 个间接、' + heuristicCount + ' 个启发式（lore tests 查看）');
    } else {
      out('  相关测试：直接 ' + related.counts.direct + ' 个 · '
        + direct.map(id => id + '（直接）').join('、')
        + ' · 另有 ' + indirectCount + ' 个间接、' + heuristicCount + ' 个启发式（lore tests 查看）');
    }
  }
  // t-31「相关文档」：≤3 篇 + 「另有 N 篇（lore docs 查看）」。
  // 旧地图没有 docs 字段时明说「地图太旧」，绝不能把它冒充成「没有相关文档」（与 tests 同一道门）。
  if (!Array.isArray(map.docs)) {
    out('  相关文档：（地图没有 docs 字段——跑 lore map 重新生成）');
  } else {
    const relatedDocs = docsOf(map, ctx.id);
    const docSample = relatedDocs.direct.slice(0, CONTEXT_DOCS_SAMPLE);
    if (relatedDocs.direct.length === 0) {
      out('  相关文档：没找到相关文档（docs/ 下没有文档同时点名该模块与其真实符号）');
    } else {
      const remainingDocs = relatedDocs.direct.length - docSample.length;
      out('  相关文档：' + docSample.map(doc => doc.id).join('、')
        + (remainingDocs > 0 ? ' · 另有 ' + remainingDocs + ' 篇（lore docs 查看）' : ''));
    }
  }
  return { code: 0 };
}

// overview：全仓骨架（枢纽 + 模块级互相依赖）。
function cmdOverview({ args, loreDir, out, err }) {
  const badFlag = rejectUnsupportedFlags('overview', args, OVERVIEW_FLAGS);
  if (badFlag) return { code: 1, usage: badFlag };
  const hubsArg = positiveIntArg(args, 'hubs');
  if (hubsArg.usage) return { code: 1, usage: hubsArg.usage };

  const { map } = readMapOrReport(loreDir, err);
  if (!map) return { code: 1 };
  const r = overviewOf(map, { hubs: hubsArg.value ?? DEFAULT_HUB_LIMIT });

  if (args.json === true) {
    // JSON 形状保持 { hubs, cycles } 不变（moduleTotal 是内部口径，人读行用它；对外字段不增）。
    out(JSON.stringify({ hubs: r.hubs, cycles: r.cycles }, null, 2));
    return { code: 0 };
  }
  // 模块总数口径由 overviewOf 给出（单一真源 = lib/impact.js 的 modulesOf：有非空 id 的才算模块）。
  // 本文件不再复制一份过滤判定——两处口径迟早各自漂移，「只列了前 N 个」就会少算一个。
  const total = r.moduleTotal;
  out('lore overview — 全仓骨架（' + total + ' 个模块）');
  out('  枢纽（按被依赖数，前 ' + r.hubs.length + '）：');
  if (r.hubs.length === 0) out('    （无模块）');
  r.hubs.forEach((hub, i) => {
    out('    ' + (i + 1) + '. ' + hub.module + ' · 扇入 ' + hub.fanIn + (hub.layerName ? ' · ' + hub.layerName : ''));
  });
  if (r.cycles.length === 0) {
    out('  互相依赖（模块级 2 环）：（无）');
  } else {
    out('  互相依赖（模块级 2 环）：');
    for (const pair of r.cycles) out('    ' + pair[0] + ' ↔ ' + pair[1]);
  }
  // 截断必报数（--hubs 只决定列出几个，不改变全仓模块总数）。
  if (total > r.hubs.length) out('  共 ' + total + ' 个模块，只列了前 ' + r.hubs.length + ' 个（用 --hubs 调大）');
  return { code: 0 };
}

// ---------- t-33：tests（三档判定在 lib/testmap.js，本文件只做参数映射与输出） ----------

// tests <module>：三档分组、每档报数量；某档 > 20 条截断并提示 --json；
// 一条都没命中就明说「没找到相关测试」，不编造（也不列相似名字充当测试）。
// 旧地图（没有 tests 字段）=「不知道」：明说「地图没有 tests 字段——跑 lore map 重新生成」，
// 不能把缺数据退避出的三档全空说成「查过、没有」（与 context 的 tests 字段门同一口径）。
function cmdTests({ args, rest, loreDir, out, err }) {
  const moduleArg = rest[0];
  if (!moduleArg) return { code: 1, usage: 'tests requires <module>' };
  const badFlag = rejectUnsupportedFlags('tests', args, TESTS_FLAGS);
  if (badFlag) return { code: 1, usage: badFlag };

  const { map } = readMapOrReport(loreDir, err);
  if (!map) return { code: 1 };
  const r = testsOf(map, moduleArg);
  // JSON 形状 = 计划 §7.6 钉死的那六个键（不额外加字段：形状稳定比顺手多塞更有用）。
  if (args.json === true) {
    out(JSON.stringify({
      module: r.module,
      direct: r.direct,
      indirect: r.indirect,
      heuristic: r.heuristic,
      counts: r.counts,
      notes: r.notes,
    }, null, 2));
    // 模块不存在时 JSON 里没有 found 字段（形状稳定），所以在 stderr 明说一句，别让空数组被读成「没有测试」。
    if (!r.found) err('lore: 没有这个模块：' + moduleArg);
    return { code: r.found ? 0 : 1 };
  }

  out('lore tests — ' + moduleArg);
  if (!r.found) {
    out('  没有这个模块：' + moduleArg);
    printNearestModules(map, moduleArg, out);
    return { code: 1 };
  }

  const groups = [
    ['直接', r.direct, ''],
    ['间接', r.indirect, ''],
    ['启发式', r.heuristic, '（可能相关）'],
  ];
  const total = r.counts.direct + r.counts.indirect + r.counts.heuristic;
  if (total === 0) {
    // 旧地图没有 tests 字段：三档全空是「不知道」，不是「查过、没有」——
    // 此时只报「地图没有 tests 字段」，绝不打印「没找到相关测试」（否则与下面的 notes 同屏自相矛盾）。
    out(Array.isArray(map.tests)
      ? '  没找到相关测试（静态 import 与子进程入口都没命中）'
      : '  （地图没有 tests 字段——跑 lore map 重新生成）');
  } else {
    for (const [label, ids, mark] of groups) {
      out('  ' + label + '（' + ids.length + '）');
      if (ids.length === 0) { out('    （无）'); continue; }
      for (const id of ids.slice(0, TESTS_TRUNCATE_AT)) out('    · ' + id + mark);
      if (ids.length > TESTS_TRUNCATE_AT) {
        out('    （共 ' + ids.length + ' 条，已列 ' + TESTS_TRUNCATE_AT + ' 条，用 --json 取全量）');
      }
    }
  }
  // notes 是口径的一部分（「动态拼接不计入」+ 空档明说 + 每条启发式的「可能相关」说明）：照原样打印。
  if (r.notes.length > 0) {
    out('  说明：');
    for (const note of r.notes) out('    · ' + note);
  }
  return { code: 0 };
}

// ---------- t-31：docs（匹配纯函数在 lib/docmap.js，本文件只做参数映射与输出） ----------

// docs <module>：列全部相关文档 + 各自命中的符号；相关文档 > 20 篇时截断并提示 --json 取全量。
// 「相关」的口径在 lib/docmap.js（模块 + 该模块自己的真符号、同一段落）——本文件不复制一份判定。
// 旧地图（没有 docs 字段）=「不知道」：明说「地图没有 docs 字段——跑 lore map 重新生成」，
// 绝不把缺数据退避出的空列表说成「没找到相关文档」（与 tests 的版本门同一纪律）。
function cmdDocs({ args, rest, loreDir, out, err }) {
  const moduleArg = rest[0];
  if (!moduleArg) return { code: 1, usage: 'docs requires <module>' };
  const badFlag = rejectUnsupportedFlags('docs', args, DOCS_FLAGS);
  if (badFlag) return { code: 1, usage: badFlag };

  const { map } = readMapOrReport(loreDir, err);
  if (!map) return { code: 1 };
  const r = docsOf(map, moduleArg);

  // 旧地图（没有 docs 字段）在 JSON 里也必须可见：否则 {"direct": []} 会被读成「查过、没有」。
  // 形状保持 { module, found, direct, counts, notes } 不变，用 notes 如实说明「地图太旧」。
  const legacyNote = Array.isArray(map.docs)
    ? null
    : 'map.json 没有 docs 字段（地图是旧版本）——跑 lore map 重新生成；本结果不代表「没有相关文档」';
  if (args.json === true) {
    out(JSON.stringify({
      module: r.module,
      found: r.found,
      direct: r.direct,
      counts: r.counts,
      notes: legacyNote ? [...r.notes, legacyNote] : r.notes,
    }, null, 2));
    // JSON 里靠 found 区分「没有这个模块」与「没有相关文档」；stderr 再明说一句（与 tests 同口径）。
    if (!r.found) err('lore: 没有这个模块：' + moduleArg);
    return { code: r.found ? 0 : 1 };
  }

  out('lore docs — ' + moduleArg);
  if (!r.found) {
    out('  没有这个模块：' + moduleArg);
    printNearestModules(map, moduleArg, out);
    return { code: 1 };
  }
  // 旧地图：纯函数只会给空列表，必须在这里明说「地图太旧」——否则「地图没有 docs 字段」
  // 会被用户读成「docs/ 下没有文档讨论它」。
  if (!Array.isArray(map.docs)) {
    out('  （地图没有 docs 字段——跑 lore map 重新生成）');
    return { code: 0 };
  }
  if (r.direct.length === 0) {
    out('  没找到相关文档（docs/ 下没有文档同时点名该模块与其真实符号）');
    return { code: 0 };
  }
  out('  相关文档 ' + r.counts.documents + ' 篇（命中 ' + r.counts.symbols + ' 个符号）：');
  for (const doc of r.direct.slice(0, DOCS_TRUNCATE_AT)) {
    out('    · ' + doc.id + (doc.title ? '（' + doc.title + '）' : '') + ' — ' + doc.symbols.join('、'));
  }
  // 截断必报数（计划 §7.7 验收 6）：--json 给全量。
  if (r.direct.length > DOCS_TRUNCATE_AT) {
    out('    （共 ' + r.direct.length + ' 篇，已列 ' + DOCS_TRUNCATE_AT + ' 篇，用 --json 取全量）');
  }
  if (r.notes.length > 0) {
    out('  说明：');
    for (const note of r.notes) out('    · ' + note);
  }
  return { code: 0 };
}

// 返回退出码（不调 process.exit —— 便于测试直接调用 main）。
// 注意：glossary / coldread 是异步 verb，main 对它们返回 Promise<number>；调用方应 await 或 Promise.resolve 收口。
export function main(argv, {
  cwd = process.cwd(), out = console.log, err = console.error,
  backend = null, resolveBackends = null,
} = {}) {
  const badUsage = msg => { if (msg) err(`lore: ${msg}`); err(USAGE); return 1; };
  let args;
  try { args = parseArgs(argv); }
  catch (e) {
    if (e instanceof FlagValueError) return badUsage(e.message);   // 旗标吞旗标 → 用法错误 + exit 1
    throw e;
  }
  const [verb, ...rest] = args._;
  // --root 给了却没值 → 显式报错（与 --out 同一纪律），不静默回落 cwd：静默回落会把读写落到
  // 调用者没预期的地方（审计 D9-cli）。检查在任何 verb 分发之前，所有 verb 一致。
  if ('root' in args && !args.root) return badUsage('--root requires <repo>');
  const repoRoot = resolve(cwd, args.root ?? '.');
  const loreDir = join(repoRoot, '.lore');

  try {
    switch (verb) {
      case 'visit': {
        const page = rest[0];
        if (!page) return badUsage('visit requires <page>');
        return cmdVisit({ page, loreDir, out });
      }
      case 'read': {
        const page = rest[0];
        if (!page) return badUsage('read requires <page>');
        if (!args.at) return badUsage('read requires --at <version> (已阅 @ 版本戳)');
        return cmdRead({ page, at: args.at, loreDir, out });
      }
      case 'blackbox': {
        const mod = rest[0];
        if (!mod) return badUsage('blackbox requires <module>');
        if (!args.level) return badUsage(`blackbox requires --level <${BLACKBOX_LEVELS.join('|')}>`);
        return cmdBlackbox({ module: mod, level: args.level, loreDir, out });
      }
      case 'note': {
        const r = cmdNote({ repoRoot, loreDir, args, out, err });
        if (r.usage) return badUsage(r.usage);
        return r.code;
      }
      case 'confirm': {
        // --verdict 给了却没值 → 用法错误（不静默回落 confirm：那会让 dispute 变成一次误确认）
        if ('verdict' in args && !args.verdict) return badUsage('--verdict requires <' + VERDICTS.join('|') + '>');
        // --by 给了却没值 → 用法错误（不静默回落 unattributed：用户明确想署名时静默丢掉署名才是失真）
        if ('by' in args && !args.by) return badUsage('--by requires <who>');
        const r = cmdConfirm({ journalDir: join(loreDir, 'journal'), loreDir, args, rest, out, err });
        if (r.usage) return badUsage(r.usage);
        return r.code;
      }
      case 'doctor': {
        // 阈值旗标给了却没值 → 用法错误（不静默回落成「未配置」——那会让闸门悄悄失效）
        if ('capture-rate-min' in args && !args['capture-rate-min']) return badUsage('--capture-rate-min requires <percent>');
        if ('gap-days-max' in args && !args['gap-days-max']) return badUsage('--gap-days-max requires <days>');
        if ('capture-window' in args && !args['capture-window']) return badUsage('--capture-window requires <commits>');
        // --now：注入「现在」。给了却没值 → 用法错误（不静默回落成真实时钟——那会让依赖日期的
        // 断言随日历自己变红，2026-10-10 实测：doctor 的闸门用例红在真实时钟上，39d > 30d）。
        if ('now' in args && !args.now) return badUsage('--now requires <iso>');
        let now;
        if (args.now) {
          now = new Date(args.now);
          // 解析不了 → 明确报错。静默回落成真实时钟 = 注入被悄悄忽略，那正是本仓最忌的「安静地不工作」。
          if (Number.isNaN(now.getTime())) return badUsage('--now requires <iso> (unparseable date)');
        }
        const report = diagnose(repoRoot, {
          now,                                   // 缺省 undefined → diagnose 用真实时钟（不变量：缺省行为与今天一致）
          exec: execFileSync,
          gate: {
            captureRateMinPct: args['capture-rate-min'],
            gapDaysMax: args['gap-days-max'],
            captureWindowCommits: args['capture-window'],
          },
        });
        out(args.json ? JSON.stringify(report, null, 2) : formatReport(report));
        // 闸门不通过 → 非零退出（CI 与壳状态行的机器可读出口；人读告警已在 formatReport 里）
        if (!report.gate.ok) { err(`lore: capture gate failed — ${report.gate.reason}`); return 1; }
        return 0;
      }
      case 'evidence': {
        // 只读账本。未 init → 明确报错（0 条结论会被误读成「查过了、没有结论」，那是 doctor 明令禁止的 0 冒充 unknown）。
        if (!existsSync(loreDir)) {
          err('lore: no .lore at ' + loreDir + ' — run /lore:init first');
          return 1;
        }
        const report = evidenceReport(repoRoot);
        out(args.json ? JSON.stringify(report, null, 2) : formatEvidence(report));
        return 0;
      }
      case 'budget': {
        const r = cmdBudget({ loreDir, stateDir: join(loreDir, '.state'), args, rest, out, err });
        if (r.usage) return badUsage(r.usage);
        return r.code;
      }
      case 'map': {
        // 转发 lib/map.js：配置读取、抽取、缓存、写入全在那边（本文件不复制一份）
        return runMap({ repoRoot, loreDir, out, err });
      }
      case 'symbol': {
        const r = cmdSymbol({ args, rest, loreDir, out, err });
        if (r.usage) return badUsage(r.usage);
        return r.code;
      }
      case 'refs': {
        const r = cmdRefs({ args, rest, loreDir, out, err });
        if (r.usage) return badUsage(r.usage);
        return r.code;
      }
      case 'impact': {
        const r = cmdImpact({ args, rest, loreDir, out, err });
        if (r.usage) return badUsage(r.usage);
        return r.code;
      }
      case 'context': {
        const r = cmdContext({ args, rest, loreDir, out, err });
        if (r.usage) return badUsage(r.usage);
        return r.code;
      }
      case 'overview': {
        const r = cmdOverview({ args, loreDir, out, err });
        if (r.usage) return badUsage(r.usage);
        return r.code;
      }
      case 'tests': {
        const r = cmdTests({ args, rest, loreDir, out, err });
        if (r.usage) return badUsage(r.usage);
        return r.code;
      }
      case 'docs': {
        const r = cmdDocs({ args, rest, loreDir, out, err });
        if (r.usage) return badUsage(r.usage);
        return r.code;
      }
      case 'home': {
        // 异步 verb（要调 AI）：错误在 cmdHome 内转成可读消息 + exit 1。
        return cmdHome({ repoRoot, args, rest, out, err, backend, resolveBackends }).then(r => {
          if (r.usage) return badUsage(r.usage);
          return r.code;
        });
      }
      case 'glossary': {
        // 异步 verb：cmdGlossary 内部把错误转成可读消息 + exit 1（不抛栈）。
        return cmdGlossary({ repoRoot, args, rest, out, err, backend, resolveBackends }).then(r => {
          if (r.usage) return badUsage(r.usage);
          return r.code;
        });
      }
      case 'lint': {
        const r = cmdLint({ repoRoot, args, rest, out, err });
        if (r.usage) return badUsage(r.usage);
        return r.code;
      }
      case 'coldread': {
        // 异步 verb（要调 AI）：错误在 cmdColdread 内转成可读消息 + exit 1。
        return cmdColdread({ repoRoot, args, rest, out, err, backend, resolveBackends }).then(r => {
          if (r.usage) return badUsage(r.usage);
          return r.code;
        });
      }
      case 'human': {
        const sub = rest[0];
        if (sub === 'clear') {
          // --kind 给了却没值 → 用法错误（不静默当「没给」）
          if ('kind' in args && !args.kind) return badUsage('--kind requires <' + CLEAR_KINDS.join('|') + '>');
          const r = cmdHumanClear({ loreDir, args, out, err });
          if (r.usage) return badUsage(r.usage);
          return r.code;
        }
        if (sub !== 'export') return badUsage(`unknown subcommand: human ${sub ?? '(none)'} (expected: human export|clear)`);
        // --out 给了却没值 → 报错，别静默改道 stdout（用户要的是文件）
        if ('out' in args && !args.out) return badUsage('human export --out requires <file>');
        return cmdHumanExport({ loreDir, outPath: args.out, cwd, out });
      }
      default:
        return badUsage(verb ? `unknown verb: ${verb}` : null);
    }
  } catch (e) {
    // 域错误 → 可读消息 + exit 1（不打印栈：那只是把同一条消息埋深一层）。
    // AtomRejected / RecordRejected 同列（① 期遗留 B③）：写入被 schema / 记录层拒了是可预期的
    // 用户错误（如 --title 全是空白过得了存在性检查、过不了校验器），不是崩溃——
    // 与 lib/note.js / lib/mine.js 入口同一纪律，别让用户读到一段栈。
    if (e instanceof HumanStoreError || e instanceof ConfirmError
      || e instanceof AtomRejected || e instanceof RecordRejected) { err(`lore: ${e.message}`); return 1; }
    throw e;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  // glossary / coldread 返回 Promise（异步 verb），其余 verb 返回 number：统一在入口收口。
  const code = main(process.argv.slice(2));
  if (code && typeof code.then === 'function') {
    code.then(c => { process.exitCode = c; },
      e => { console.error('lore: ' + (e?.message ?? e)); process.exitCode = 1; });
  } else {
    process.exitCode = code;
  }
}
