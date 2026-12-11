// plugin/dsh/lib/resolve.mjs —— 工作区根解析（纯函数，零 I/O、零副作用）。
//
// 依据：计划 §7.19.3「每个工具的执行序」第 1 步。
//   显式参数 repo（可选，绝对路径或相对宿主会话 cwd 的路径）
//   → 否则 exec.agent.session.header.cwd
//   → 都拿不到 → null（调用方返回一句人话提示）
//
// **绝不回落 process.cwd()**：DSH 自己的进程工作目录不是用户的项目，静默回落到它会把
//   「找不到项目」伪装成「项目里没有索引」，也会让插件读到错误仓库（计划 §7.19.6 风险表）。
//
// **显式 repo 不可解析也绝不回落**：区分「repo 缺省」与「给了 repo 但解析不出」两件事——
//   只有前者才允许用调用方的 fallbackRoot（见 tools.mjs 的 loreDirOf）；后者必须报可识别提示，
//   否则相对 repo + 无 cwd 会静默读到完全不同的项目（与「非法 repo 不静默回落」同一族）。
//
// 纯函数边界：只做路径归一，不 stat、不读盘——「这个目录是否存在」由调用方按数据源缺失处理。
import { isAbsolute, normalize, resolve } from 'node:path';

// isRepoArgInvalid(repoArg) → 显式给了 repo 但类型非法（非 null/undefined 且非字符串）。
//   单一实现：resolveRepoRoot 与 tools.mjs 都复用它，不再各写一份判定。
export function isRepoArgInvalid(repoArg) {
  return repoArg != null && typeof repoArg !== 'string';
}

// isRepoArgMissing(repoArg) → **没有显式给出** repo（null / undefined / 纯空白字符串）。
//   空串与纯空白沿用既有口径算「未提供」（回落到 cwd / fallbackRoot），行为不变。
export function isRepoArgMissing(repoArg) {
  return repoArg == null || (typeof repoArg === 'string' && repoArg.trim() === '');
}

// resolveRepoRoot({ repoArg, agentCwd }) → 绝对路径字符串 | null
//   repoArg  非空字符串：绝对 → 归一化；相对 → 相对 agentCwd 解析（无 agentCwd 则 null）
//            非 null/undefined 但**不是字符串**（数字 / 对象 / 布尔）→ null：非法参数不是「未提供」，
//            绝不当成缺省继续回落到 cwd（本仓口径：非法参数不静默回落；提示文本由调用方给）
//   agentCwd 非空字符串：归一化为绝对路径
//   两个都拿不到 → null（**不**回落 process.cwd()）
export function resolveRepoRoot({ repoArg, agentCwd } = {}) {
  if (isRepoArgInvalid(repoArg)) return null;
  const repo = typeof repoArg === 'string' ? repoArg.trim() : '';
  const cwd = typeof agentCwd === 'string' ? agentCwd.trim() : '';
  if (repo) {
    if (isAbsolute(repo)) return normalize(repo);
    if (cwd) return resolve(cwd, repo);
    return null;
  }
  if (cwd) return resolve(cwd);
  return null;
}
