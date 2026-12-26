// plugin/dsh/lib/tools.mjs —— 八个只读工具的手搓定义（lore 的 DSH 原生插件面）。
//
// 依据：计划 §7.19.3（设计 B）。手搓 tool 对象 = { name, description, parameters(JSON Schema), output, execute }，
// 与 DSH 真实插件同款；**刻意不 import @deepseek-ai/dsh-tools**（junction 安装会被 realpath 化，
// 包内相对引用才会 ERR_MODULE_NOT_FOUND）。
// ★ output 是宿主 register 的**硬前置**（DSH ToolsService.register 的入参校验：output 缺失或
//   output.render 不是函数 → 直接 TypeError，工具**一个都注册不上**）。真机翻车 2026-12-12：
//   插件其余部分全部装配成功（applyCount=1、三条路由在、tools 服务 present），八个工具却全数失败，
//   新会话零 lore_* 工具——报错被逐工具 try/catch 吞成一行 warn，只能从 /dsh-lore/selfcheck 里看出来。
//   本工具面恒返回**文本**（JSON 文本或一句人话错误），故 output.schema 恒定 { type: 'string' }。
//
// 模块解析（评审 #3，写死）：本文件用**相对 import** 回仓根 —— ../../../lib/payloads.js、
// ../../../lib/loregraph.js。前置条件：插件必须从 lore 仓库**以 link: 方式安装**
// （node_modules/@dsh-external/dsh-lore → <lore>/plugin/dsh，Node 会 realpath 回来），相对路径才成立；
// 若将来发包到 npm 单独分发，需把 lib/ 一并打包或改为显式 loreRoot 配置——本期不做。
//
// 只读承诺：八个工具只读 .lore 下的数据源；插件代码**零写盘**（不写文件、不建目录）。
//   注意 lore_page：payloads 的整档读默认会记读态（写 .lore/.state/reads.json，MCP 面的既有行为），
//   本插件传 { readstate: false } 关掉它——只读宿主面不许写盘，也不注入 relatedUnread。
//   **唯一例外（计划 §7.30 / t-69，设计 B）**：地图过期（map.generated.sha ≠ HEAD）时，工具调用前会
//   单飞跑一次引擎自己的确定性重建（node <引擎根>/lib/cli.js map），由**引擎**写 .lore/map.json 与抽取缓存。
//   插件自己仍然零写盘：它只起子进程，不直接写任何文件；重建失败 / 超时照常返回旧地图（绝不让工具失败）。
//
// 失败面：单次调用错误（未知模块 / 页 / 节、越界路径、非法 depth / limit）→ 返回**错误文本**，不抛给宿主
//   （工具层自己判定 isError）；数据源缺失 / 损坏仍返回既有 notice / degradation 载荷。
//   错误文本一律带**工具名前缀**（如 'lore_page: …'）。分类靠结构化标签（lib/payloads.js 的
//   isInputError），不嗅文案（计划 §7.23.1）：输入错误不 warn；意外异常 / 非 Error 才补**恰一行** warn。
//
// 宿主契约（计划 §7.19.3 第 1 条记录的 `async execute`）：八个工具的 execute 一律声明为 async，
//   返回值仍是「JSON 文本 / 一句人话提示」字符串（包成 Promise），语义与返回内容逐字不变。
//
// 结构（评审 #3 的 🔵 收口）：各 execute 原先是同一套「守卫 → 取 loreDir → asText」样板逐份复制；
//   现在只有一份 runTool，每个工具各自只声明 name / description / parameters + build 闭包。
//   t-52（计划 §7.22）再增 lore_context / lore_impact：载荷构建在 lib/payloads.js，与 payloads 测试
//   共用同一份地图夹具工厂；**MCP 面仍是五工具**（工具面允许不同，README / 规格分别陈述）。
//   **非法 repo 判定单一实现**：复用 resolve.mjs 的 isRepoArgInvalid / isRepoArgMissing，本文件不再自写。
import { execFile, spawn } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { buildGraphPayload } from '../../../lib/loregraph.js';
import {
  mapPayload, tourPayload, glossaryPayload, pagePayload, askPayload,
  contextPayload, impactPayload, isInputError, PAGE_LIMIT,
} from '../../../lib/payloads.js';
import { DEFAULT_IMPACT_DEPTH, DEFAULT_IMPACT_LIMIT } from '../../../lib/impact.js';
import { DEFAULT_LIMIT } from '../../../lib/outcap.js';
import { isRepoArgInvalid, isRepoArgMissing, resolveRepoRoot } from './resolve.mjs';
import { defaultReposPath, listRepos } from '../../../lib/repos.js';
// 「两个 loreDir 是不是同一个仓」的**唯一**判定（lib/registry.js 既有实现：resolve 相等 +
// win32 忽略大小写）。② 命中后要判它是不是已登记仓——不在插件里另写一份比较。
import { sameLoreDir } from '../../../lib/registry.js';
import { ENGINE_ROOT } from './panel-route.mjs';
import { LORE_OFFICIAL_ROUTE_RULE } from './policy.mjs';

// 工作区根拿不到时给调用方的**一句人话**（计划 §7.19.3 第 1 步）。逐字固定，便于宿主/测试识别。
// 这三条常量是**文案本体**（不带前缀）：runTool 返回时统一加 `<工具名>: ` 前缀，
// 与载荷错误（asText）同一口径——用户看到的每条工具错误都能直接看出是哪个工具。
export const REPO_MISSING_MESSAGE = '无法确定当前项目目录：请传 repo=<项目根>';

// 非法 repo 参数（非 null/undefined 但**不是字符串**，如数字 / 对象）的**可识别**提示。
//   非法参数不是「未提供」：绝不静默回落到宿主会话 cwd 或别的默认根（本仓口径：非法参数不静默回落）。
export const REPO_INVALID_MESSAGE = 'repo 必须是字符串路径：请传 repo=<项目根>（字符串，绝对路径或相对宿主会话 cwd）';

// **显式 repo 解析不出**（给了相对路径，但拿不到宿主会话 cwd）的**可区分**提示。
//   它不是「未提供」：绝不静默改用别的项目根（注册表 / loreRoot 都只在「repo 未提供」时才参与，
//   进程目录更是永远不允许）——那可能是完全不同的项目。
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

// DSH 0.4 起工具 schema 必须落在宿主支持的 JSON Schema 子集内（不支持 minimum）：
// 正整数约束写在参数说明里，并由执行层 impactPayload 实际校验（非正整数仍回错误文本）。
const depthParam = {
  type: 'integer',
  description: '影响面跳数上限（正整数；缺省 ' + DEFAULT_IMPACT_DEPTH + '）',
};

const limitParam = {
  type: 'integer',
  description: '影响面最多返回多少个模块（正整数；缺省 ' + DEFAULT_IMPACT_LIMIT + '）',
};

// 错误类型名：真 Error 取 e.name（TypeError / RangeError …）；抛出的**非 Error**（字符串 / 数字 /
// null）取 typeof——warn 里必须能看出「这是什么类型的意外」，否则只剩一句无来源的文本。
function errorKindOf(e) {
  if (e instanceof Error) return e.name || 'Error';
  return e === null ? 'null' : typeof e;
}

// 统一返回面：载荷 → JSON 文本；调用错误（含 repo 守卫的三条固定提示）→ **带工具名前缀**的文本（不抛给宿主）。
// 分类靠结构化标签（计划 §7.23.1）：
//   · 输入错误（isInputError：未知模块 / 页 / 节、越界路径、非法 depth / limit）→ 纯错误文本，**不 warn**
//     （调用方用错不是插件故障，warn 会变成噪音）；
//   · 其它（意外异常 / 非 Error）→ 错误文本 + **恰一行** warn（含工具名与错误类型），仍然不抛。
// 前缀只加在插件渲染层：lib/payloads.js 的错误文案逐字不变（§7.22 的 payloads 断言按消息匹配）。
function asText(name, build) {
  try {
    return JSON.stringify(build());
  } catch (e) {
    const message = String(e?.message ?? e);
    if (!isInputError(e)) {
      console.warn('[dsh-lore] ' + name + ' 执行失败（' + errorKindOf(e) + '）：' + message);
    }
    return name + ': ' + message;
  }
}

// ——————————————————————— t-69 / S2：地图过期兜底（计划 §7.30 设计 B）———————————————————————
//
// post-commit hook（设计 A）保证「提交后就新」；这里兜的是「钩子没装 / 别的机器 / 钩子失败」。
// 判定 = map.generated.sha 与当前 HEAD 是否一致（常数成本，不扫源码 mtime）：
//   · 检查结果按 loreDir 缓存 5 秒——不是每次工具调用都起 git 子进程；
//   · 过期 → **单飞**（并发调用只跑一次）执行引擎的确定性重建（node <引擎根>/lib/cli.js map，10 秒超时）；
//   · 重建成功 → 本次调用读到新地图；失败 / 超时 / git 不可用 → **照常返回旧地图**，绝不抛给工具。
// 引擎根沿用 panel-route.mjs 的既有解析（从插件自身文件位置推，绝不读 process.cwd()）。
export const MAP_STALE_TTL_MS = 5000;
export const MAP_REBUILD_TIMEOUT_MS = 10000;
// HEAD 探测的超时：git rev-parse HEAD 实测 ≤10ms，2 秒已是极宽冗余（卡住时按「无从判断」处理）。
const MAP_HEAD_TIMEOUT_MS = 2000;

// map.generated.sha 是**短 sha**（lib/map.js 的 git rev-parse --short），HEAD 是全长 sha——
// 只比前缀，别把「短/长形态不同」误判成过期（那会让兜底每次都重建）。
function shaMatches(headSha, mapSha) {
  const head = String(headSha ?? '').trim();
  const map = String(mapSha ?? '').trim();
  if (!head || !map) return false;
  return head === map || head.startsWith(map) || map.startsWith(head);
}

// createMapFreshnessGuard(options) → { check(loreDir) }
//   check 永不 reject、永不直接写盘：所有失败都在内部降级成「返回旧地图」（最多一行 warn）。
// 可注入项全部只为测试（零真实子进程）：now / readFile / execFn / spawnFn / engineRoot / 超时。
export function createMapFreshnessGuard({
  engineRoot = ENGINE_ROOT,
  ttlMs = MAP_STALE_TTL_MS,
  rebuildTimeoutMs = MAP_REBUILD_TIMEOUT_MS,
  headTimeoutMs = MAP_HEAD_TIMEOUT_MS,
  now = () => Date.now(),
  readFile = readFileSync,
  execFn = execFile,
  spawnFn = spawn,
  warn = (...args) => console.warn(...args),
} = {}) {
  const checked = new Map();    // loreDir 键 → { at, fresh, reason }（5 秒窗口内直接复用，失败也退避）
  const inflight = new Map();   // loreDir 键 → Promise（单飞：并发只跑一次重建）

  const readMapSha = (loreDir) => {
    try {
      const map = JSON.parse(readFile(join(loreDir, 'map.json'), 'utf8'));
      const sha = map?.generated?.sha;
      return typeof sha === 'string' && sha.trim() !== '' ? sha.trim() : null;
    } catch {
      return null;              // 没地图 / 坏 JSON：无从对照（交给既有的 notice / degradation 语义）
    }
  };

  const headOf = (repoRoot) => new Promise((done) => {
    try {
      execFn('git', ['rev-parse', 'HEAD'], { cwd: repoRoot, windowsHide: true, timeout: headTimeoutMs },
        (error, stdout) => done(error ? null : (String(stdout ?? '').trim() || null)));
    } catch {
      done(null);
    }
  });

  // 引擎自己的地图重建：Windows 上 node 直接执行脚本路径（shell:false，不经 cmd）。
  // 10 秒超时 → kill 并把本次判为失败；调用方随后照常返回旧地图。
  const rebuild = (repoRoot) => new Promise((done) => {
    let child = null;
    let timer = null;
    let settled = false;
    const finish = (ok) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      done(ok);
    };
    try {
      child = spawnFn(process.execPath, [join(engineRoot, 'lib', 'cli.js'), 'map'], {
        cwd: repoRoot, stdio: 'ignore', windowsHide: true, shell: false,
      });
    } catch (e) {
      // 启动期抛错（ENOENT / EMFILE 之类）不再被吞掉：照常返回旧地图，但必须留**恰一行**可诊断的 warn——
      // 否则「重建从未真正跑过」与「重建跑了但失败」在外部完全不可区分（t-69 交付缺陷即藏在这里）。
      warn('[dsh-lore] 地图重建子进程启动失败（返回旧地图）：' + String(e?.message ?? e));
      done(false);
      return;
    }
    if (typeof child?.on !== 'function' || typeof child?.kill !== 'function') {
      done(false);   // 形状不对的 child（含假实现）按失败处理，绝不挂住工具调用
      return;
    }
    timer = setTimeout(() => {
      try { child.kill(); } catch { /* 已退出 */ }
      finish(false);
    }, rebuildTimeoutMs);
    child.on('error', () => finish(false));
    child.on('exit', (code) => finish(code === 0));
  });

  const refresh = async (loreDir, repoRoot) => {
    const mapSha = readMapSha(loreDir);
    if (mapSha === null) return { fresh: true, reason: 'no-sha' };   // 没有可对照的 sha：零子进程、保持旧行为
    const head = await headOf(repoRoot);
    if (head === null) return { fresh: true, reason: 'no-head' };    // git 不可用：无从判断，绝不因此重建
    if (shaMatches(head, mapSha)) return { fresh: true, reason: 'fresh' };
    const ok = await rebuild(repoRoot);
    return { fresh: ok, reason: ok ? 'rebuilt' : 'rebuild-failed' };
  };

  return {
    async check(loreDir) {
      if (!loreDir) return { fresh: true, reason: 'no-lore' };
      let key;
      try { key = resolve(loreDir); } catch { key = String(loreDir); }
      const cached = checked.get(key);
      if (cached && now() - cached.at < ttlMs) return cached;
      const running = inflight.get(key);
      if (running) return running;
      const task = (async () => {
        let result;
        try {
          result = await refresh(loreDir, dirname(key));
        } catch (e) {
          // 兜底自身出错（配置坏 / 注入的实现抛错）：照常返回旧地图，只留一行可诊断的 warn。
          warn('[dsh-lore] map 新鲜度检查失败（返回旧地图）：' + String(e?.message ?? e));
          result = { fresh: false, reason: 'error' };
        }
        const entry = { ...result, at: now() };
        checked.set(key, entry);
        return entry;
      })();
      inflight.set(key, task);
      try {
        return await task;
      } finally {
        inflight.delete(key);
      }
    },
  };
}

// ——————————————————— t-72 / S1：自动寻仓链（计划 §7.32-A）———————————————————
//
// 解析顺序（后者只在前者全落空时使用）：
//   ① 工具参数 repo           —— 既有三种错误文案**逐字不变**（非法 / 相对路径无 cwd / 解析不出）；
//   ② 会话 cwd **逐级向上**找 .lore —— 从 cwd 起一层层往上，第一个存在的 .lore 就是**最近的项目边界**
//                                （等于最长前缀）。命中已登记仓 → 仍按最长前缀语义报 resolvedBy:'registry'
//                                （与第③档同一判定，嵌套仓取更深的那个）；命中未登记目录 → resolvedBy:'updir'；
//   ③ 已登记仓目录内           —— cwd 落在某个 ~/.lore/repos.json 条目的项目根内 → **最长前缀**命中
//                                （resolvedBy:'registry'）；② 已经能覆盖绝大多数情况，本档留作兜底
//                                （例如注册表条目与 cwd 之间隔着一层符号链接）；
//   ④ 配置 loreRoot            —— 目录含 .lore 直接用；否则找**一层**子目录的 .lore；值本身是 .lore
//                                路径时直接用（resolvedBy:'loreRoot'）；
//   ⑤ 全落空                   —— 错误文案列出已登记仓（最多 8 条含名字）并提示传 repo 或先 init；
//                                **注册表有条目但 .lore 全已失效**时另给一档文案（提示重新 init 或从面板
//                                移除登记），绝不把它说成「还没登记任何仓」。
//
// 注册表坏 JSON / 不存在 → **当空表**（lib/repos.js 的 listRepos 是唯一读取实现：ENOENT / 坏 JSON 都返回
// 空数组、且过滤掉 loreDir 已不存在的失效条目），绝不因此抛错。命中时返回里带 resolvedBy，
// 供调用方/自检诊断「这次读的是哪个仓、为什么是它」。
//
// 2026-12-12 评审（计划 §7.33 #1）收口：② 原先只查 cwd/.lore，与「向上找」的书面语义不符（cwd 落在
// 仓的子目录时八个工具全报「找不到仓库」）——现在真的逐级向上；注释同步改写，不再声称「逐条对齐」却少一步。
export const MAX_REPO_CANDIDATES = 8;

export const RESOLVED_BY = Object.freeze({
  arg: 'arg',
  updir: 'updir',
  registry: 'registry',
  loreRoot: 'loreRoot',
});

// parent 是否包含 child（含相等）。用 path.relative 判定，天然处理分隔符与盘符；
// 只排除 '..' 与 '../…'，绝不把「同名前缀目录」（repo 与 repo2）误判成包含。
function containsPath(parent, child) {
  const rel = relative(parent, child);
  return rel === '' || (rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel));
}

// 注册表条目 → 候选清单（{name, loreDir}）。名字缺省时用 loreDir 的父目录名兜底（不编造）。
export function registryCandidates(reposPath = defaultReposPath()) {
  let entries = [];
  try { entries = listRepos(reposPath); } catch { entries = []; }
  return entries
    .filter((entry) => entry && typeof entry.loreDir === 'string' && entry.loreDir.trim() !== '')
    .map((entry) => ({
      name: typeof entry.name === 'string' && entry.name.trim() !== ''
        ? entry.name.trim()
        : (basename(dirname(entry.loreDir)) || entry.loreDir),
      loreDir: entry.loreDir,
    }));
}

// 注册表里「有条目、但 .lore 已不存在」的条数（计划 §7.33 #12）。
// 为什么需要它：listRepos 会**过滤掉**失效条目（best-effort 自愈），于是「登记过但目录被删/搬家」与
// 「从来没登记过」在候选清单上长得一模一样——第⑤档文案要是只说「本机还没有登记任何 lore 仓」，
// 用户会去 init 一个新仓，而真正该做的是恢复/移除那几条失效登记。
// 只读、零写盘：读不懂 / 文件不存在 → 0（绝不因此抛错）。loreDir 缺失的坏条目不计（那是「坏」，不是「失效」）。
export function staleRegistryCount(reposPath = defaultReposPath(), { readFile = readFileSync } = {}) {
  let entries = [];
  try {
    const parsed = JSON.parse(String(readFile(reposPath, 'utf8')));
    entries = Array.isArray(parsed) ? parsed : [];
  } catch {
    return 0;
  }
  let stale = 0;
  for (const entry of entries) {
    if (!entry || typeof entry.loreDir !== 'string' || entry.loreDir.trim() === '') continue;
    if (!existsSync(entry.loreDir)) stale += 1;
  }
  return stale;
}

// ②：从 cwd 起**逐级向上**找 .lore（第一个存在的就是最近的项目边界 = 最长前缀）。
// 到盘符根 / 文件系统根即停（dirname 收敛），绝不上网、绝不猜。
//
// **必须跳过「注册表根」**（~/.lore，即 defaultReposPath() 的父目录）：它在本机几乎必然存在
// （repos.json / servers.json 就住那儿），而它**不是任何项目的 loreDir**。不跳过时，cwd 在 home 之下
// 的任意临时目录都会被解析成 home/.lore（真机实测：C:/Users/<user>/.lore 命中），于是第⑤档
// 「列出已登记仓」的可操作提示永远出不来。跳过的是**未登记**的那一个：若用户真把 home 登记成仓，
// 第③档的注册表匹配仍会正常命中。
export function registryLoreDir() {
  return dirname(defaultReposPath());
}

export function findLoreUpward(cwd, exists = existsSync, { skip = [registryLoreDir()] } = {}) {
  if (typeof cwd !== 'string' || cwd.trim() === '') return null;
  const skipped = (Array.isArray(skip) ? skip : []).filter((p) => typeof p === 'string' && p.trim() !== '');
  let dir;
  try { dir = resolve(cwd.trim()); } catch { return null; }
  for (;;) {
    const loreDir = join(dir, '.lore');
    const isSkipped = skipped.some((p) => sameLoreDir(p, loreDir));
    if (!isSkipped && exists(loreDir)) return { loreDir, repoRoot: dir };
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

// 第⑤档的错误文案：基础句（三条固定文案之一）保持不变，后面补「已登记仓」候选与下一步动作。
// 候选最多 8 条（计划 §7.32-A 写死），超出时给出总数，绝不静默截断。
//
// 两种「空候选」必须分开说（计划 §7.33 #12）：注册表**有条目但 .lore 已失效**（staleCount > 0）时
// 说「登记已失效、请重新 init 或从面板移除」，绝不冒充「还没登记任何仓」——后者会把用户指去 init 新仓。
export function repoMissingMessage(candidates = [], { staleCount = 0 } = {}) {
  const list = Array.isArray(candidates) ? candidates.filter((c) => c && typeof c.name === 'string') : [];
  if (list.length === 0) {
    if (Number.isSafeInteger(staleCount) && staleCount > 0) {
      return REPO_MISSING_MESSAGE + '；注册表里有 ' + staleCount + ' 条登记，但它们的 .lore 目录已不存在'
        + '（被删、被移动或盘符变了）：先在那个项目里重新跑一次 init（如 /lore:init）恢复，'
        + '或在 DSH 面板「移除登记」清掉失效条目；也可直接传 repo=<项目根>。';
    }
    return REPO_MISSING_MESSAGE + '；本机还没有登记任何 lore 仓：先在项目里跑一次 init（如 /lore:init）登记，'
      + '或直接传 repo=<项目根>。';
  }
  const shown = list.slice(0, MAX_REPO_CANDIDATES).map((c) => c.name + '（' + c.loreDir + '）');
  const rest = list.length > MAX_REPO_CANDIDATES ? ' 等 ' + list.length + ' 个' : '';
  return REPO_MISSING_MESSAGE + '；已登记的仓（最多列 ' + MAX_REPO_CANDIDATES + ' 个）：'
    + shown.join('、') + rest + '。可传 repo=<项目根> 指定，或先在项目里跑一次 init 登记新仓。';
}

// 注册表里与这个 .lore 等价的条目（② 命中后判「是不是已登记仓」）：命中返回**注册表那条**的 loreDir，
// 否则 null。判定复用 lib/registry.js 的 sameLoreDir（resolve 相等 + win32 忽略大小写）。
function registeredLoreDirFor(candidates, loreDir) {
  for (const entry of Array.isArray(candidates) ? candidates : []) {
    if (!entry || typeof entry.loreDir !== 'string' || entry.loreDir.trim() === '') continue;
    if (sameLoreDir(entry.loreDir, loreDir)) return entry.loreDir;
  }
  return null;
}

// 第④档：loreRoot 值的三种形态（目录含 .lore / 目录下一层子目录含 .lore / 直接是 .lore 路径）。
// 只扫一层（计划写死）：再深就是在猜项目边界；多个子目录命中时按名字排序取第一个（确定性）。
function loreDirUnderRoot(value, { exists = existsSync, readDir = readdirSync } = {}) {
  if (typeof value !== 'string' || value.trim() === '') return null;
  const abs = resolve(value.trim());
  if (!exists(abs)) return null;
  if (basename(abs) === '.lore') return abs;
  const direct = join(abs, '.lore');
  if (exists(direct)) return direct;
  let entries = [];
  try { entries = readDir(abs, { withFileTypes: true }); } catch { return null; }
  const dirs = entries
    .filter((entry) => entry && typeof entry.isDirectory === 'function' && entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  for (const name of dirs) {
    const candidate = join(abs, name, '.lore');
    if (exists(candidate)) return candidate;
  }
  return null;
}

// resolveLoreTarget({ repoArg, agentCwd, loreRoot, reposPath, ... }) → { loreDir, resolvedBy } | { error, candidates? }
//
// 纯边界：只做路径归一与 exists 判定（exists / readDir / list 都可注入，单测零真实注册表）。
// 返回的 error 只有三种（与 runTool 的三条固定文案一一对应）：repo-invalid / repo-unresolved / repo-missing。
// repo-missing 带 candidates（第⑤档的错误文案要用它列已登记仓）。
export function resolveLoreTarget({
  repoArg,
  agentCwd,
  loreRoot = null,
  reposPath = defaultReposPath(),
  exists = existsSync,
  readDir = readdirSync,
  list = registryCandidates,
} = {}) {
  if (isRepoArgInvalid(repoArg)) return { error: 'repo-invalid' };

  // ① 显式 repo：既有语义逐字不变（绝对路径直接归一；相对路径要求有 cwd）。
  if (!isRepoArgMissing(repoArg)) {
    const root = resolveRepoRoot({ repoArg, agentCwd });
    if (!root) return { error: 'repo-unresolved' };
    return { loreDir: join(root, '.lore'), resolvedBy: RESOLVED_BY.arg };
  }

  const cwd = typeof agentCwd === 'string' && agentCwd.trim() !== '' ? resolve(agentCwd.trim()) : null;

  // 注册表候选（② 判定「命中的是不是已登记仓」也要用它）。注册表坏/缺 → 空数组（绝不抛）。
  let candidates = [];
  try { candidates = list(reposPath); } catch { candidates = []; }

  // ② 会话 cwd **逐级向上**找 .lore（计划 §7.32-A 第 2 条，§7.33 #1 修正）。
  // 命中的是**已登记仓** → 仍按最长前缀语义（第③档的判定）：登记表是真源，报 resolvedBy:'registry'，
  // 且返回的 loreDir 取注册表那一条（两边 resolve 相等，仅口径统一）；其余命中报 'updir'。
  if (cwd) {
    // 跳过「注册表根」：本次解析用的 reposPath 的父目录 + 缺省 defaultReposPath() 的父目录（~/.lore）。
    // 两个都跳过是为了让注入路径的单测与生产同口径（见 findLoreUpward 的注释）。
    const registryRoots = [
      typeof reposPath === 'string' && reposPath.trim() !== '' ? dirname(reposPath) : null,
      registryLoreDir(),
    ].filter(Boolean);
    const upward = findLoreUpward(cwd, exists, { skip: registryRoots });
    if (upward) {
      const registered = registeredLoreDirFor(candidates, upward.loreDir);
      return registered
        ? { loreDir: registered, resolvedBy: RESOLVED_BY.registry }
        : { loreDir: upward.loreDir, resolvedBy: RESOLVED_BY.updir };
    }
  }

  // ③ 已登记仓目录内 → 最长前缀（② 已覆盖绝大多数情况；本档兜底，例如路径中间隔着符号链接）。
  if (cwd) {
    let best = null;
    let bestLength = -1;
    for (const entry of Array.isArray(candidates) ? candidates : []) {
      if (!entry || typeof entry.loreDir !== 'string' || entry.loreDir.trim() === '') continue;
      let loreDir;
      try { loreDir = resolve(entry.loreDir); } catch { continue; }
      const repoRoot = dirname(loreDir);
      if (!containsPath(repoRoot, cwd)) continue;
      if (repoRoot.length > bestLength) {
        best = { loreDir, resolvedBy: RESOLVED_BY.registry };
        bestLength = repoRoot.length;
      }
    }
    if (best) return best;
  }

  // ④ 配置 loreRoot（index.mjs 的 config 字段；显式 repo 未给时才参与）。
  const viaRoot = loreDirUnderRoot(loreRoot, { exists, readDir });
  if (viaRoot) return { loreDir: viaRoot, resolvedBy: RESOLVED_BY.loreRoot };

  // ⑤ 全落空：把候选与「失效登记」条数一起带回去（文案由 repoMissingMessage 组装）。
  // 候选为空但 staleCount > 0 ⇒ 「登记过、但 .lore 全已失效」，与「从没登记过」必须分开说（§7.33 #12）。
  let staleCount = 0;
  if (candidates.length === 0) {
    try { staleCount = staleRegistryCount(reposPath); } catch { staleCount = 0; }
  }
  return { error: 'repo-missing', candidates, staleCount };
}

// 命中时把 resolvedBy 并进载荷（所有载荷都是 JSON 对象；数组/原始值保持原样，不硬塞字段）。
//
// **先量后并**（t-72 / 计划 §7.32-A）：预算在 build 内部就已经用掉了——各载荷在 `lib/payloads.js` 里
// 已过 `capPayload`（6,000 字符），而 resolvedBy 是**截断之后**才补进来的。直接并进去会把本就贴着
// 预算的输出顶破：2026-12-12 实测 lore_impact 大图用例 5,995 字符，加上 resolvedBy 变 6,016，宿主用例红。
// 所以这里把**合并后的对象**序列化后再量一次：
//   · 放得下（≤ 本工具预算）→ 用合并版（诊断字段照常带）；
//   · 放不下 → **放弃 resolvedBy**、原样返回 build 的载荷。诊断字段可丢，预算不可破。
// **预算按各工具自己的上限**（计划 §7.33 #5）：lore_page 是 20,000（`lib/payloads.js` 的 PAGE_LIMIT，
// 已导出），聚合工具是 6,000（outcap 的 DEFAULT_LIMIT）。以前固定按 6,000 判，于是 6,000–20,000 的
// 页面会把诊断字段白丢（页面内容本身没事）。
function withResolvedBy(value, resolvedBy, limit = DEFAULT_LIMIT) {
  if (resolvedBy == null) return value;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  const merged = Object.assign({}, value, { resolvedBy });
  return JSON.stringify(merged).length <= limit ? merged : value;
}

// makeLoreTools({ loreRoot, mapFreshness, reposPath }) → 恰好八个工具对象（前六个顺序与计划 §7.19.3 一致，
// t-52 的两个追加在后）。
//   loreRoot：**已启用**（计划 §7.32-A 第④档）：目录含 .lore / 目录下一层子目录含 .lore / 直接 .lore 路径。
//   仅当显式 repo 与 cwd 两条路都落空时才使用——优先级见 resolveLoreTarget 的注释（配置说明同源）。
//   mapFreshness：t-69 / S2 的地图新鲜度守卫（缺省 createMapFreshnessGuard()；测试注入假实现，
//   生产不传——引擎根与子进程能力都由守卫自己解析，index.mjs 无需注入任何东西）。
//   reposPath：~/.lore/repos.json 的路径（测试注入；生产不传，用引擎的 defaultReposPath()）。
export function makeLoreTools({
  loreRoot = null,
  mapFreshness = null,
  reposPath = defaultReposPath(),
  exists = existsSync,
  readDir = readdirSync,
  list = registryCandidates,
} = {}) {
  const mapGuard = mapFreshness ?? createMapFreshnessGuard();

  // 每次调用的解析结果：{ loreDir, resolvedBy } 或 { error, candidates? }。三条失败路径必须可区分：
  //   repo-invalid    显式 repo 类型非法；
  //   repo-unresolved 显式 repo 无法解析（相对路径 + 无 cwd）——**绝不**静默换项目；
  //   repo-missing    四档全落空 → 文案列出已登记仓（第⑤档，可操作）。
  //   ★ 显式但解析不出的 repo 不等于「没传 repo」：静默换项目会让调用方以为 repo 生效了。
  const resolveTarget = (args, exec) => resolveLoreTarget({
    repoArg: args?.repo,
    agentCwd: exec?.agent?.session?.header?.cwd,
    loreRoot,
    reposPath,
    exists,
    readDir,
    list,
  });

  // 八个工具共用的唯一一份执行序（守卫 → 取 loreDir → 地图新鲜度 → asText）；工具名用于错误文本前缀与 warn。
  // 守卫文案也带前缀：三条常量本身逐字不变，前缀只在本渲染层加（与载荷错误同一口径）。
  const runTool = async (name, args, exec, build, limit) => {
    const resolved = resolveTarget(args, exec);
    if (resolved.error === 'repo-invalid') return name + ': ' + REPO_INVALID_MESSAGE;
    if (resolved.error === 'repo-unresolved') return name + ': ' + REPO_UNRESOLVED_MESSAGE;
    if (resolved.error === 'repo-missing') {
      return name + ': ' + repoMissingMessage(resolved.candidates, { staleCount: resolved.staleCount });
    }
    // t-69 / S2：构建 payload 之前做一次带 5 秒缓存的过期检查。守卫内部已把失败降级成「返回旧地图」，
    // 这里再兜一层：任何异常（含注入的假守卫）都不得让工具调用失败——最多一行 warn。
    try {
      await mapGuard?.check?.(resolved.loreDir);
    } catch (e) {
      console.warn('[dsh-lore] ' + name + ' 前的地图新鲜度检查异常（忽略，返回旧地图）：' + String(e?.message ?? e));
    }
    // t-72：命中路径写进返回（resolvedBy），便于诊断「这次读的是哪个仓、走的是哪一档」。
    // 先量后并（withResolvedBy 按**本工具预算**判定，§7.33 #5）：诊断只在不顶破该工具预算时才带。
    return asText(name, () => withResolvedBy(build(resolved.loreDir, args ?? {}), resolved.resolvedBy, limit));
  };

  // 单个工具 = 声明 name / description / parameters / output + build 闭包；execute 统一由 runTool 驱动。
  // output 是宿主硬前置（见文件头）：runTool 恒返回字符串，故 schema 恒 string、render 恒一片纯文本。
  // limit：该工具的**载荷预算**（与 lib/payloads.js 里 build 用的同一档）：聚合工具缺省 6,000，
  //   lore_page 显式传 PAGE_LIMIT（20,000）——resolvedBy 守卫据此判定，不再一刀切按 6,000。
  const defineTool = ({ name, description, parameters, build, limit = DEFAULT_LIMIT }) => ({
    name,
    // 每个 lore_* 工具描述都带同一条官方生成路线红线（单一文案源 policy.mjs）：模型在工具列表里
    // 就能看到「生成/重写 wiki 只走 DSH 设置页的生成器与流水线桥；禁读凭据、禁自写脚本绕过、禁迁 .lore」。
    description: description + '\n' + LORE_OFFICIAL_ROUTE_RULE,
    parameters,
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: String(value ?? '') }],
    },
    async execute(args, exec) {
      return runTool(name, args, exec, build, limit);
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
      description: '仓库地图（只读）：模块 / 层 / 依赖边（谁用谁）/ 路线 / 入口 / 未解析引用。传 module 查单个模块的上游（谁用它）与下游（它用谁），并附入口打分（entryScore / reasons）；不在路线里时给 routeNote。不传返回全图。全图输出有 6,000 字符预算，超了按优先级丢字段/截条目并在 truncated 里报被丢数量。',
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
      // 页面预算与聚合工具不同（20,000）：resolvedBy 守卫按这一档判定（§7.33 #5）。
      limit: PAGE_LIMIT,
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
