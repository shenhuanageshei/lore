// lib/hook.js
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseGitLog, commitAtom, GIT_FORMAT } from './mine.js';
import { existingIds, appendAtom, AtomRejected } from './journal.js';
import { parseConfigCodeRoots, parseConfigThemes, parseConfigFlows } from './config.js';
import { readSyncMode, writeAutoPending } from './syncstate.js';

// 落盘经 lib/journal.js 的校验闸门（S1）：appendAtom 只接受过 schema 的原子，机器来源（source:'hook'）
// 缺 status 落盘为 draft。若校验失败会抛 AtomRejected——本函数不吞它（那是引擎 bug），
// 但下面 CLI 入口整体 try/catch 兜底：post-commit hook 永不挡 commit。
// 兜底**不再全静默**（写入侧错误可见性）：校验器拒绝（AtomRejected）会向 stderr 打一行
// `lore: <message>`、退出码仍为 0。理由：commit 照常成功、journal 却什么都没有，
// 且没有任何东西留痕，就是「安静地不工作」——机器造出非法原子时没人会去看。
// 非 AtomRejected 的错误（git 不可用 / 配置坏了 …）仍静默：hook 是 best-effort，不该刷屏。
export function captureHead({ repoRoot, journalDir, codeRoots, themes = [], flows = [] }) {
  const stdout = execFileSync(
    'git',
    ['log', '-1', '--no-merges', `--pretty=format:${GIT_FORMAT}`, '--name-only', 'HEAD'],
    { cwd: repoRoot, maxBuffer: 16 * 1024 * 1024, windowsHide: true },
  ).toString();
  const raws = parseGitLog(stdout);
  if (raws.length === 0) return { added: 0 };
  const atom = commitAtom(raws[0], codeRoots, 'hook', themes, flows);
  if (existingIds(journalDir).has(atom.id)) return { added: 0 };
  appendAtom(journalDir, atom);
  return { added: 1 };
}

// 主检出判定：git worktree 与主检出共享同一个 hooks 目录，但 .lore 只属于主检出。
// 不判定的话，每个 worktree 的每次 commit 都会往主树写 auto-pending——ticker 永远有
// 「刚提交过」的信号，auto 档一轮接一轮。2026-11-30 threat-intel 实测：82 个 worktree
// （dsh 分支 17:31 还在提交），主树 HEAD 却停在 11-03，24h 仍跑掉 27 轮重写。
//
// 判据优先用 hook 注入的 GIT_DIR，而不是 cwd：dsh 用 `git --git-dir=<worktree>/.git ...`
// 在任意目录提交（实测 cwd=主树、GIT_DIR 指 worktree），只看 cwd 会判成主检出。
// GIT_DIR 与 git-common-dir 归一化后相等 = 主检出；指向 <common>/worktrees/<name> = 链接 worktree。
// 非 git / git 不可用 → true（保持旧行为，绝不让 hook 因探测失败而失效）。
export function isPrimaryCheckout(repoRoot, { exec = execFileSync, env = process.env } = {}) {
  try {
    const norm = (base, p) => {
      const abs = resolve(base, p);
      try { return realpathSync.native(abs).toLowerCase(); } catch { return abs.toLowerCase(); }
    };
    const commonDir = exec('git', ['rev-parse', '--git-common-dir'], { cwd: repoRoot, windowsHide: true }).toString().trim();
    const hookGitDir = env.GIT_DIR;
    if (hookGitDir) return norm(process.cwd(), hookGitDir) === norm(repoRoot, commonDir);
    const gitDir = exec('git', ['rev-parse', '--git-dir'], { cwd: repoRoot, windowsHide: true }).toString().trim();
    return norm(repoRoot, gitDir) === norm(repoRoot, commonDir);
  } catch { return true; }
}

// post-commit hook 的环境里 git 会导出 GIT_DIR / GIT_WORK_TREE（指向**被提交的那个** worktree）。
// 不清掉它们，spawn 出去的 finalize 会用 worktree 的 HEAD 给主树 wiki 盖章：
// 主树 HEAD=cee9213f、页面却记成 worktree 的 f0568da7（2026-11-30 17:49 实测复现）——
// 非祖先 sha → stale 永不为 0 → auto 档无限重写。finalize 必须按 loreDir 所在仓库解析。
export function cleanGitEnv(env = process.env) {
  const out = { ...env };
  for (const k of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR', 'GIT_INDEX_FILE', 'GIT_PREFIX', 'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES']) delete out[k];
  return out;
}

// 提交后台机械刷新：已 sync 过（有 manifest）的 repo，detached spawn `sync refresh`，
// commit 立刻返回、后台先重算地图再 finalize（组装 / 盖戳 / manifest / graph，零 LLM）。
// post-commit **永不触发 AI**：这里只允许 refresh（map + finalize），绝不 spawn write / runner。
// cwd = 提交发生的工作树（post-commit 的当前目录），不是 loreDir 的父目录——
// 后者永远是主检出，判不出「这次 commit 来自链接 worktree」。
export function maybeRefresh({ loreDir, cwd = process.cwd(), spawnFn = spawn }) {
  try {
    // 链接 worktree 的 commit 不改变主检出的代码：不写 pending、不跑 finalize。
    // 必须放在 mode 判断**之前**——notify 档同样会 spawn finalize（机械刷新），
    // 2026-11-30 18:25 实测：mode=notify 时 worktree commit 仍触发了主树 finalize（114 页重盖章）。
    if (!isPrimaryCheckout(cwd)) return { spawned: false, reason: 'linked-worktree' };
    const mode = readSyncMode(join(loreDir, '.state'));
    if (mode === 'manual') return { spawned: false, reason: 'manual' };
    if (mode === 'auto') writeAutoPending(join(loreDir, '.state'), new Date().toISOString());   // server ticker 据此判静默期；LLM 不在 hook 里跑
    if (!existsSync(join(loreDir, 'wiki', '.manifest.json'))) return { spawned: false };
    const syncJs = join(dirname(fileURLToPath(import.meta.url)), 'sync.js');
    const child = spawnFn(process.execPath, [syncJs, 'refresh', loreDir], {
      detached: true, stdio: 'ignore', windowsHide: true, env: cleanGitEnv(),
    });   // windowsHide：Windows 下 detached 进程不弹控制台窗口
    child.unref();
    return { spawned: true };
  } catch {
    return { spawned: false };   // best-effort：绝不挡 commit
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const repoRoot = process.argv[2] ?? process.cwd();
    const loreDir = join(repoRoot, '.lore');
    const configPath = join(loreDir, 'config.yml');
    const configText = existsSync(configPath) ? readFileSync(configPath, 'utf8') : '';
    const codeRoots = parseConfigCodeRoots(configText);
    const themes = parseConfigThemes(configText);
    const flows = parseConfigFlows(configText);
    captureHead({ repoRoot, journalDir: join(loreDir, 'journal'), codeRoots, themes, flows });
    maybeRefresh({ loreDir });
  } catch (e) {
    // best-effort: a hook must never block a commit
    // 例外（写入侧错误可见性，① 期遗留 B②）：校验器拒绝必须在 stderr 留下痕迹，
    // 否则「提交成功 + journal 空」这一对状态在 hook 里完全不可观测。
    // 只打一行、退出码仍为 0——post-commit 钩子绝不挡提交。
    if (e instanceof AtomRejected) console.error(`lore: ${e.message}`);
  }
  process.exit(0);
}
