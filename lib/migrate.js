// lib/migrate.js —— 期望态对齐器（spec 2026-06-11-lore-migrate-design）。
// 引擎升级后 repo 内资产自动收敛：收敛型「算期望→比实际→不同才写」；
// 一次性迁移记 .state/migrations.json（applied 后用户删除不复活——用户主权）。
import { existsSync, readFileSync, writeFileSync, copyFileSync, mkdirSync, chmodSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { join, dirname, resolve, relative, isAbsolute, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { installResident, refreshResident, residentStats, mergeMcpConfig, RESIDENT_FILE } from './resident.js';
import { parseConfigResident, parseConfigResidentRefresh, parseConfigCodeRoots } from './config.js';
import { discoverDocs } from './init.js';   // 循环 import（init→migrate 已存在）；仅函数体内运行时用，安全

const HERE = dirname(fileURLToPath(import.meta.url));

// 失败原因截断：只用来把「为什么没做成」带进 actions / report，绝不把整段堆栈塞给调用方。
function clip(value, max = 160) {
  const s = String(value ?? '');
  return s.length > max ? s.slice(0, max) + '…' : s;
}

// ---------- 一次性迁移记录（best-effort：读坏 → 空，同 syncstate 风格） ----------
export function readMigrations(stateDir) {
  try {
    const j = JSON.parse(readFileSync(join(stateDir, 'migrations.json'), 'utf8'));
    return new Set(Array.isArray(j.applied) ? j.applied : []);
  } catch { return new Set(); }
}

// 原子写（计划 §7.16.5 / t-41）：同目录 tmp + rename——崩在写一半时读到的要么是旧文件、要么是
// 新文件，绝不出现半截 JSON 把「已记录的迁移全部遗忘」（与 lib/readstate.js 同款写法）。
// 其余行为不变：缺文件/坏 JSON 读成空集 → 只补这一条；同 id 重复追加幂等。
//
// **原子性 ≠ 并发安全**：这里是「读 → 改 → 写」，两段之间没有锁或比较交换——两个进程同时追加时
// 后写的那个会用自己读到的旧集合覆盖前者（最后一次写赢）。本入口**假定单写者**：现有调用方是
// 一次同步/初始化流程内的串行 recordFn（alignAssets 的 record），不存在并发调用；若将来要让多个
// 进程同时记录迁移，需要另加锁（例如 O_EXCL 锁文件）或改成事件日志式追加，**不要**指望 rename 兜住。
export function appendMigration(stateDir, id) {
  const s = readMigrations(stateDir);
  s.add(id);
  mkdirSync(stateDir, { recursive: true });
  const path = join(stateDir, 'migrations.json');
  const tmp = path + '.tmp-' + process.pid + '-' + Date.now();
  try {
    writeFileSync(tmp, JSON.stringify({ applied: [...s] }, null, 2) + '\n');
    renameSync(tmp, path);
  } catch (e) {
    try { rmSync(tmp, { force: true }); } catch { /* best-effort */ }
    throw e;
  }
}

// ---------- 壳（收敛型）：引擎 site/ 是期望源；.lore/site/ 是引擎领地，手改会被覆盖 ----------
export const SHELL_FILES = ['index.html', 'shell.mjs'];
// 目录资产（计划 §7.9）：site/assets/ 是内置插画库等静态资产的唯一真源，随壳一起**同构**迁到
// .lore/site/assets/——外部仓的 .lore/site/ 里也得有这 12 张 SVG，不能靠仓库根 site/ 兜底。
export const SHELL_ASSET_DIR = 'assets';

// 递归同构拷贝目录（逐文件内容比对：同 → 零动作，不同 → refreshed）。顺序按名字排，动作确定。
// 另外做**差集删除**：源端已不存在的文件在目标端删掉（action: 'removed'）并清掉变空的目录——
// 只增不减不叫「收敛」：引擎删掉的插画会永远留在 .lore/site/assets/ 里（评审 #4）。
// 删除面只限本函数递归的那棵子树（引擎领地 assets/），绝不碰 .lore/site/ 下手写的别的东西。
function copyTree(srcDir, destDir, relPrefix, actions) {
  const kept = new Set();
  const copy = (src, dest, relPrefix) => {
    for (const entry of readdirSync(src, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const rel = relPrefix ? relPrefix + '/' + entry.name : entry.name;
      const srcPath = join(src, entry.name);
      const dst = join(dest, entry.name);
      if (entry.isDirectory()) { copy(srcPath, dst, rel); continue; }
      if (!entry.isFile()) continue;                   // 符号链接等一律不碰
      kept.add(rel);
      mkdirSync(dest, { recursive: true });
      const want = readFileSync(srcPath);
      const had = existsSync(dst);
      if (had && want.equals(readFileSync(dst))) continue;
      copyFileSync(srcPath, dst);
      actions.push({ asset: `shell:${rel}`, action: had ? 'refreshed' : 'installed' });
    }
  };
  copy(srcDir, destDir, relPrefix);

  const present = [];
  const listPresent = (dir, relPrefix) => {
    let entries = [];
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      const rel = relPrefix ? relPrefix + '/' + entry.name : entry.name;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) listPresent(full, rel);
      else if (entry.isFile()) present.push({ rel, full });
    }
  };
  listPresent(destDir, relPrefix);
  for (const file of present) {
    if (kept.has(file.rel)) continue;
    rmSync(file.full, { force: true });
    actions.push({ asset: `shell:${file.rel}`, action: 'removed' });
  }
  // 删空的目录也一并收拾（非空目录原样留着；best-effort，不因删目录失败而报错）。
  // 先递归子目录、再试删自己——只有真的空了才删，绝不带走还留着文件的目录。
  const pruneEmpty = (dir, isRoot) => {
    let entries = [];
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) if (entry.isDirectory()) pruneEmpty(join(dir, entry.name), false);
    if (isRoot) return;
    try {
      if (readdirSync(dir).length === 0) rmSync(dir, { recursive: true, force: true });
    } catch { /* best-effort */ }
  };
  pruneEmpty(destDir, true);
}

export function alignShell(engineSiteDir, loreDir) {
  const dest = join(loreDir, 'site');
  mkdirSync(dest, { recursive: true });
  const actions = [];
  for (const f of SHELL_FILES) {
    const src = join(engineSiteDir, f);
    if (!existsSync(src)) continue;                    // 引擎缺该文件（如测试夹具）→ 跳过
    const dst = join(dest, f);
    const want = readFileSync(src);
    const had = existsSync(dst);
    if (had && want.equals(readFileSync(dst))) continue;
    copyFileSync(src, dst);
    actions.push({ asset: `shell:${f}`, action: had ? 'refreshed' : 'installed' });
  }
  // 目录资产：引擎没有 assets/（测试夹具 / 旧引擎）或它不是目录 → 跳过，不报错、不算动作。
  const assetsSrc = join(engineSiteDir, SHELL_ASSET_DIR);
  let assetsIsDir = false;
  try { assetsIsDir = statSync(assetsSrc).isDirectory(); } catch { assetsIsDir = false; }
  if (assetsIsDir) copyTree(assetsSrc, join(dest, SHELL_ASSET_DIR), SHELL_ASSET_DIR, actions);
  return actions;
}

// ---------- hook stub（收敛型）：含 lore MARKER 才动；foreign 永不碰 ----------
export const HOOK_MARKER = '# lore:post-commit';

export function renderHookStub(hookJsPath, repoRoot) {
  const p = hookJsPath.replace(/\\/g, '/');            // forward-slash: sh-safe on Windows
  // 仓库根用 **init 时的 repoRoot 绝对路径**，不在运行时猜 `git rev-parse --show-toplevel`。
  //
  // 为什么：/lore:init 跑在 git 仓库的**子目录**里时，--show-toplevel 指到主仓根，而 .lore/
  // 在子目录 → hook 把原子写到**另一个 .lore/**，而 wiki 读的是子目录那份 → 捕获没断，
  // 但页面上的决策史永远是空的。
  //
  // 2026-10-20 实测（threat-intel）：747 条原子全写在主仓根（且未被 git 跟踪、随时会丢），
  // wiki 一条也读不到——页面上的「决策史」只有 2 条，而真相全在隔壁目录躺着。
  //
  // repoRoot 缺省时保留旧写法（兼容既有调用方/测试）。
  const arg = repoRoot
    ? `"${resolve(repoRoot).replace(/\\/g, '/')}"`
    : '"$(git rev-parse --show-toplevel)"';
  return `#!/bin/sh\n${HOOK_MARKER} (auto-generated by /lore:init)\nnode "${p}" ${arg} >/dev/null 2>&1 || true\n`;
}

// 返回 {status}: installed|refreshed|present|absent|foreign|hookspath-set|no-git|disabled
// install:false（finalize 自动迁移的缺省）= 只刷新已装 stub（spec：含 MARKER 才动）；
// 首装仅 init 场景（install:true）——避免把 hook 塞进从未要过它的 repo。
export function alignHookStub(repoRoot, hookJsPath, configText = '', { install = false } = {}) {
  if (/^\s*hook:\s*false\b/m.test(configText)) return { status: 'disabled' };
  let gitCommonDir = '';
  try {
    gitCommonDir = execFileSync('git', ['rev-parse', '--git-common-dir'], { cwd: repoRoot, windowsHide: true })
      .toString().trim();
  } catch { return { status: 'no-git' }; }
  let hooksPath = '';
  try {
    hooksPath = execFileSync('git', ['config', '--get', 'core.hooksPath'], { cwd: repoRoot, windowsHide: true })
      .toString().trim();
  } catch { /* unset → empty */ }
  const defaultHooks = resolve(resolve(repoRoot, gitCommonDir), 'hooks');
  if (hooksPath && resolve(repoRoot, hooksPath) !== defaultHooks) return { status: 'hookspath-set' };
  const hookPath = join(defaultHooks, 'post-commit');
  const want = renderHookStub(hookJsPath, repoRoot);
  if (existsSync(hookPath)) {
    const cur = readFileSync(hookPath, 'utf8');
    if (!cur.includes(HOOK_MARKER)) return { status: 'foreign' };
    if (cur === want) return { status: 'present' };
    writeFileSync(hookPath, want);
    try { chmodSync(hookPath, 0o755); } catch { /* Windows ignores */ }
    return { status: 'refreshed' };
  }
  if (!install) return { status: 'absent' };
  mkdirSync(dirname(hookPath), { recursive: true });
  writeFileSync(hookPath, want);
  try { chmodSync(hookPath, 0o755); } catch { /* Windows ignores */ }
  return { status: 'installed' };
}

// ---------- resident 资产：AGENTS.md 标记节 + .mcp.json lore 条目 ----------
// 多宿主已砍（P4b）：只写 AGENTS.md；.mcp.json 用**仓库相对路径**（规格 §14），引擎不在 repo 内时才回退绝对路径。
const RESIDENT_ASSET = { [RESIDENT_FILE]: 'agents-md' };

// .mcp.json 的 lore 条目路径：能相对就相对（'./lib/mcp.js'），否则保留绝对路径（外部引擎安装）。
export function mcpJsArg(repoRoot, mcpJsPath) {
  const rel = relative(resolve(repoRoot), resolve(mcpJsPath));
  const inside = rel && !rel.startsWith('..') && !isAbsolute(rel);
  return inside ? './' + rel.split(sep).join('/') : String(mcpJsPath).replace(/\\/g, '/');
}

// opts.refresh：受管资产是否刷新（alignAssets 从 config 的 resident.refresh 传值；直接调用默认 true 保持既有语义）。
// opts.report：可选出参对象，跳过时写 report.managed = { skipped, reason } —— finalize 用它把「没写」说出来，不静默。
export function alignResidentAssets(repoRoot, loreDir, mcpJsPath, applied, recordFn, opts = {}) {
  const refresh = opts.refresh !== false;
  if (!refresh) {
    // 2026-12-05 owner 裁决（规格 §2.1-5 / §10）：默认不刷新受管资产——内容不同也不改（零字节变化）。
    if (opts.report) opts.report.managed = { skipped: ['AGENTS.md', '.mcp.json'], reason: 'resident.refresh=false' };
    return [];
  }
  const actions = [];
  const stats = residentStats(loreDir);
  const p = join(repoRoot, RESIDENT_FILE);
  const covered = applied.has(`resident:install:${RESIDENT_FILE}`);
  const has = existsSync(p) && /<!--\s*LORE_RESIDENT:START\s*-->/.test(readFileSync(p, 'utf8'));
  if (has) {
    const before = readFileSync(p, 'utf8');
    refreshResident(repoRoot, stats, [RESIDENT_FILE]);
    if (readFileSync(p, 'utf8') !== before) actions.push({ asset: RESIDENT_ASSET[RESIDENT_FILE], action: 'refreshed' });
  } else if (!covered) {
    installResident(repoRoot, stats, [RESIDENT_FILE]);
    recordFn(`resident:install:${RESIDENT_FILE}`);
    actions.push({ asset: RESIDENT_ASSET[RESIDENT_FILE], action: 'installed' });
  }

  // .mcp.json lore 条目：首装才装、用户删了不复活；已有条目 → 路径过期才刷（相对路径口径统一）。
  //
  // 文件**存在但解析不了**时必须整段跳过（2026-12-09 评审 #5，数据丢失级）：mergeMcpConfig 内部是
  // `catch { cfg = {} }`，让它跑就等于把用户整份 .mcp.json 重写成「只有 lore 条目」——其它 server
  // 与注释全丢。「文件不存在」（可创建）与「存在但不可解析」（绝不动）必须分开；后者零写盘，
  // 并把「没写、为什么」写进 report.managed（finalize 会转述，不静默）。
  const mcpPath = join(repoRoot, '.mcp.json');
  let mcpCfg = null;
  let mcpUnusable = false;
  if (existsSync(mcpPath)) {
    try {
      const parsed = JSON.parse(readFileSync(mcpPath, 'utf8'));
      // null / 数组 / 标量同样是「不可用」：它们不是一份可合并的配置，不能当成空配置覆盖。
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) mcpCfg = parsed;
      else mcpUnusable = true;
    } catch { mcpUnusable = true; }
  }
  if (mcpUnusable) {
    if (opts.report) opts.report.managed = { skipped: ['.mcp.json'], reason: 'unparsable' };
  } else {
    const loreEntry = mcpCfg?.mcpServers?.lore;
    const wantEntry = { command: 'node', args: [mcpJsArg(repoRoot, mcpJsPath)] };
    if (loreEntry) {
      // 已有条目 = 已覆盖（用户之后删掉它 = 尊重，不再复活）。
      if (!applied.has('resident:install:mcp-json')) recordFn('resident:install:mcp-json');
      if (JSON.stringify(loreEntry) !== JSON.stringify(wantEntry)) {
        mergeMcpConfig(repoRoot, wantEntry.args[0]);
        actions.push({ asset: 'mcp-json', action: 'refreshed' });
      }
    } else if (!applied.has('resident:install:mcp-json')) {
      mergeMcpConfig(repoRoot, wantEntry.args[0]);
      recordFn('resident:install:mcp-json');
      actions.push({ asset: 'mcp-json', action: 'installed' });
    }
  }
  return actions;
}

// ---------- config 补缺块（一次性 per block）：已有行永不改一个字 ----------
// template 中 <component> 为示例组件占位，插入/拼装时替换。
// 注意：renderConfigYaml（init.js）从这些块拼装首生成模板——单一真源。
export const CONFIG_BLOCKS = [
  {
    id: 'config:axes.docs', level: 'axes', key: 'docs',
    detectRe: /^\s*docs:/m,
    template: `  docs:                      # 文档轴 — 把 docs/ + CHANGELOG 收进 wiki（机械、物化视图、零 LLM）
    # sources: [docs, changelog]
    # docs_glob: docs/**/*.md`,
  },
  {
    id: 'config:journal', level: 'top', key: 'journal',
    detectRe: /^journal:/m,
    template: `journal:
  hook: true                 # post-commit hook 已装（每 commit 写 journal 骨架原子）
  mine: [commits, changelog, claude_md_pitfalls]`,
  },
  {
    id: 'config:resident-note', level: 'top', key: null,
    detectRe: /^#?\s*resident:/m,
    template: `# resident: true             # AGENTS.md 注入 + .mcp.json 注册开关（false 关；详见 README agent 常驻）
# 受管资产默认不随 sync 刷新（一次 sync 后 .lore/ 之外零改动，2026-12-05 owner 裁决）；要 lore 自动维护时写成块形态：
#   resident:
#     refresh: true`,
  },
];

// axes: 块的范围：标题行 + 之后连续的「空行/缩进行」；0 缩进非空行（含注释）为界。
function sliceAxesBlock(lines) {
  const start = lines.findIndex(l => /^axes:\s*(#.*)?$/.test(l));
  if (start < 0) return null;
  let end = start;
  for (let i = start + 1; i < lines.length; i++) {
    if (lines[i].trim() === '') continue;              // 块中空行：跳过但不收尾
    if (/^\s/.test(lines[i])) { end = i; continue; }
    break;
  }
  return { start, end };
}

export function alignConfig(loreDir, applied, recordFn) {
  const p = join(loreDir, 'config.yml');
  if (!existsSync(p)) return [];                       // 没 init 过 ≠ 迁移场景
  let text = readFileSync(p, 'utf8');
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const sample = (parseConfigCodeRoots(text)[0] ?? 'module');
  const fill = t => t.replace('<component>', sample);
  const actions = [];

  for (const b of CONFIG_BLOCKS.filter(x => x.level === 'top')) {
    if (b.detectRe.test(text)) continue;
    if (applied.has(b.id)) continue;
    const sep = text.endsWith('\n') ? '' : eol;        // 不动已有尾部，只按需补换行
    text = text + sep + eol + fill(b.template).replace(/\n/g, eol) + eol;
    recordFn(b.id);
    actions.push({ asset: `config:+${b.key ?? 'resident-note'}`, action: 'appended' });
  }

  for (const b of CONFIG_BLOCKS.filter(x => x.level === 'axes')) {
    const lines = text.split(eol);
    const ax = sliceAxesBlock(lines);
    if (!ax) break;                                    // 锚缺 → 二级全 skip 且不记
    const body = lines.slice(ax.start + 1, ax.end + 1).join('\n');
    if (b.detectRe.test(body)) continue;
    if (applied.has(b.id)) continue;
    // EOL 跟随原文件（与 alignGitignore 同口径）：模板里的 \n 必须换成仓库的 eol，
    // 否则 CRLF 仓库会写出混合行尾（2026-12-09 代码评审 #6）。
    let tmpl = fill(b.template).replace(/\n/g, eol);
    // docs 轴特殊：repo 有专门文档目录 → 补「可用的真 glob」而非注释默认。
    // 这是 migrate 缺口的核心修复——早 init 的仓库，引擎后加 docs 自动发现，跑一次 finalize 即自动收 docs。
    if (b.key === 'docs') {
      const disc = discoverDocs(join(resolve(loreDir), '..'));
      if (disc.docsGlobs.length) {
        const srcs = ['docs', ...disc.metaDocs.map(m => m.kind), 'claude_md_pitfalls'];
        tmpl = `  docs:                      # 文档轴（引擎升级自动发现）${eol}    sources: [${srcs.join(', ')}]${eol}    docs_glob: ${disc.docsGlobs[0]}`;
      }
    }
    lines.splice(ax.end + 1, 0, ...tmpl.split(eol));
    text = lines.join(eol);
    recordFn(b.id);
    actions.push({ asset: `config:+axes.${b.key}`, action: 'inserted' });
  }

  if (actions.length) writeFileSync(p, text);
  return actions;
}

// ---------- git 边界（facts-only）：wiki/site 出库，journal/config 进库 ----------
// .lore/wiki/ 已进 git（规格 §4 / §14）；.lore/cache/ 是本地抽取缓存，不进 git（规格 §14）。
// .lore/human/ = per-human 理解档案：默认不进 git（设计 §3.3 / 不变量⑥），可经 `lore human export` 导出。
export const GITIGNORE_LINES = ['.lore/.state/', '.lore/cache/', '.lore/site/', '.lore/human/'];
// 旧口径行：wiki 进 git 后必须从 .gitignore 里**主动删除**——旧仓库的忽略行不删，
// 每次 finalize/init 的 alignAssets 都会把它当既有配置留着（2026-12-04 P1 评审）。
export const STALE_GITIGNORE_LINES = ['.lore/wiki/'];
const GITATTR_LINE = '.lore/journal/**/*.ndjson merge=union';

// eol 由调用方按原文件决定（2026-12-09 评审 #8）：CRLF 仓库里追加一行，不能把新行写成孤 LF
// ——那会让 git diff 把那一行标成「混合行尾」。文件不存在（无原文可跟随）时用 '\n'。
function appendLines(filePath, missing, eol = '\n') {
  const cur = existsSync(filePath) ? readFileSync(filePath, 'utf8') : '';
  const sep = cur === '' || cur.endsWith('\n') ? '' : eol;
  writeFileSync(filePath, cur + sep + missing.join(eol) + eol);
}

export function alignGitignore(repoRoot, applied, recordFn) {
  const p = join(repoRoot, '.gitignore');
  const stale = new Set(STALE_GITIGNORE_LINES);
  const cur = existsSync(p) ? readFileSync(p, 'utf8') : '';
  // EOL 跟随原文件（与 alignConfig 同口径）：CRLF 仓库里删一行 / 补几行，不能把整档改写成 LF
  // ——那会让 git diff 把每一行都标成改动（2026-12-09 代码评审 #5）。
  const eol = cur.includes('\r\n') ? '\r\n' : '\n';
  const kept = [];
  const removed = [];
  for (const line of (cur === '' ? [] : cur.split(/\r?\n/))) {
    if (stale.has(line.trim())) { removed.push(line.trim()); continue; }
    kept.push(line);
  }
  let text = kept.join(eol);
  const actions = removed.map(l => ({ asset: `gitignore:${l}`, action: 'removed' }));
  const have = text.split(/\r?\n/).map(l => l.trim());
  const todo = GITIGNORE_LINES.filter(l => !have.includes(l) && !applied.has(`gitignore:${l}`));
  if (todo.length) {
    const sep = text === '' || text.endsWith('\n') ? '' : eol;    // 两种 EOL 都以 '\n' 结尾，判定同一条
    text = text + sep + todo.join(eol) + eol;
    for (const l of todo) recordFn(`gitignore:${l}`);
    actions.push(...todo.map(l => ({ asset: `gitignore:${l}`, action: 'appended' })));
  }
  if (actions.length) writeFileSync(p, text);
  return actions;
}

export function alignGitattributes(repoRoot, applied, recordFn) {
  const id = 'gitattributes:journal-union';
  const p = join(repoRoot, '.gitattributes');
  const cur = existsSync(p) ? readFileSync(p, 'utf8') : '';
  const have = cur.split(/\r?\n/).map(l => l.trim());
  if (have.includes(GITATTR_LINE) || applied.has(id)) return [];
  // EOL 跟随原文件（与 alignConfig / alignGitignore 同口径）；文件不存在 → '\n'。
  appendLines(p, [GITATTR_LINE], cur.includes('\r\n') ? '\r\n' : '\n');
  recordFn(id);
  return [{ asset: 'gitattributes', action: 'appended' }];
}

// ---------- 总入口（后续逐资产挂载；单资产失败不挡其他） ----------
export function alignAssets(repoRoot, loreDir, opts = {}) {
  const engineSiteDir = opts.engineSiteDir ?? join(HERE, '..', 'site');
  const hookJsPath = opts.hookJsPath ?? join(HERE, 'hook.js');
  const mcpJsPath = opts.mcpJsPath ?? join(HERE, 'mcp.js');
  const stateDir = join(loreDir, '.state');
  const applied = readMigrations(stateDir);
  const record = id => { appendMigration(stateDir, id); applied.add(id); };
  const actions = [];
  const guard = (name, fn) => {
    try { actions.push(...fn()); }
    // 失败原因必须可见（2026-12-09 评审 #7）：只记 {asset, action:'error'} 等于把诊断信息丢掉，
    // 调用方只知道「坏了」、不知道为什么坏。优先错误码（ECODE 比 message 稳），退到 message。
    catch (e) { actions.push({ asset: name, action: 'error', reason: clip(String(e?.code ?? e?.message ?? e)) }); }
  };

  guard('config', () => alignConfig(loreDir, applied, record));
  const cfgPath = join(loreDir, 'config.yml');
  const cfgText = existsSync(cfgPath) ? readFileSync(cfgPath, 'utf8') : '';   // config 对齐后再读

  guard('gitignore', () => alignGitignore(repoRoot, applied, record));
  guard('gitattributes', () => alignGitattributes(repoRoot, applied, record));
  guard('shell', () => alignShell(engineSiteDir, loreDir));
  guard('hook-stub', () => {
    const { status } = alignHookStub(repoRoot, hookJsPath, cfgText, { install: opts.installHook ?? false });
    return (status === 'installed' || status === 'refreshed') ? [{ asset: 'hook-stub', action: status }] : [];
  });
  // 受管资产开关在 guard 之外解析：非法值必须显式报错，不能被 guard 吞成 {action:'error'}。
  const residentEnabled = parseConfigResident(cfgText);
  const residentRefresh = parseConfigResidentRefresh(cfgText);
  if (residentEnabled) {
    guard('resident', () => alignResidentAssets(repoRoot, loreDir, mcpJsPath, applied, record, {
      // init（用户显式初始化）不受开关影响：仍写一次（owner 裁决）。
      refresh: opts.residentInstall ? true : residentRefresh,
      report: opts.report,
    }));
  } else if (opts.report) {
    opts.report.managed = { skipped: ['AGENTS.md', '.mcp.json'], reason: 'resident=false' };
  }
  return actions;
}

export function formatActions(actions) {
  return actions.map(a => `${a.asset}:${a.action}`).join(', ');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const repoRoot = resolve(process.argv[2] ?? process.cwd());
  const loreDir = join(repoRoot, '.lore');
  if (!existsSync(loreDir)) {
    console.error(`no .lore at ${repoRoot} — run /lore:init first`);
    process.exit(1);
  }
  const actions = alignAssets(repoRoot, loreDir);
  if (actions.length) console.log('migrate: ' + formatActions(actions));
}