// 深度页源解析（component.deep）：resolveDeepSource / resolveConfiguredDeep —— 目录内裸名/显式扫描，
// 4 态 {status: ok|missing|ambiguous}；theme.deep 的路径/glob 解析已随 theme 轴删除（P4b）。
import { readdirSync, realpathSync, lstatSync } from 'node:fs';
import { basename, dirname, extname, isAbsolute, join, relative, resolve } from 'node:path';

export const CODE_EXT = new Set([
  '.py', '.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.go', '.rs',
  '.java', '.kt', '.rb', '.php', '.c', '.cc', '.cpp', '.h', '.hpp', '.cs', '.swift', '.scala', '.sh',
]);

// 深度页条目的「显式/裸名」判定 + 页 id 推导（纯语法，不碰 fs）。
// 显式 = 条目带 CODE_EXT 里的扩展名（如 e2e_smoke.sh）→ 页 id 为去扩展名的基名；
// 裸名 = 其余（含全扩展名 .py、大写扩展名）→ id 即条目原文。
export function parseDeepEntry(entry) {
  const ext = extname(entry);
  const explicit = ext !== '' && CODE_EXT.has(ext);
  return { id: explicit ? entry.slice(0, entry.length - ext.length) : entry, explicit };
}

export function resolveDeepSource(repoRoot, deepRoot, entry) {
  const absRoot = join(repoRoot, deepRoot);
  let entries = [];
  try { entries = readdirSync(absRoot, { withFileTypes: true }); } catch {}
  const { id, explicit } = parseDeepEntry(entry);
  if (explicit) {
    const hit = entries.find(e => e.isFile() && e.name === entry);
    if (hit) return { status: 'ok', sourceFile: relative(repoRoot, join(absRoot, hit.name)).replaceAll('\\', '/') };
    return { status: 'missing', candidates: [], expected: `${deepRoot}/${entry}` };
  }
  const candidates = entries
    .filter(e => {
      const ext = extname(e.name);
      return e.isFile()
        && CODE_EXT.has(ext)
        && e.name.slice(0, e.name.length - ext.length) === id;
    })
    .map(e => relative(repoRoot, join(absRoot, e.name)).replaceAll('\\', '/'))
    .sort();

  if (candidates.length === 1) return { status: 'ok', sourceFile: candidates[0] };
  if (candidates.length === 0) return { status: 'missing', candidates: [] };
  return { status: 'ambiguous', candidates };
}

function pathContains(parent, child) {
  const rel = relative(parent, child);
  return rel === '' || (!isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${process.platform === 'win32' ? '\\' : '/'}`));
}

function canonicalizeFromExisting(path) {
  let cursor = path;
  const suffix = [];
  while (true) {
    try {
      lstatSync(cursor);
      break;
    } catch (err) {
      if (err.code !== 'ENOENT') return null;
    }
    const parent = dirname(cursor);
    if (parent === cursor) return null;
    suffix.unshift(basename(cursor));
    cursor = parent;
  }
  try {
    const real = realpathSync(cursor);
    if (!lstatSync(real).isDirectory()) return null;
    return resolve(real, ...suffix);
  } catch { return null; }
}

function validDeepRoot(repoRoot, deepRoot, codeRoots) {
  const repoPath = resolve(repoRoot);
  const deepPath = resolve(repoPath, deepRoot);
  if (!pathContains(repoPath, deepPath)) return false;
  let repoReal;
  try { repoReal = realpathSync(repoPath); } catch { return false; }
  const deepReal = canonicalizeFromExisting(deepPath);
  if (!deepReal || !pathContains(repoReal, deepReal)) return false;
  return codeRoots.some(cr => {
    if (deepRoot !== cr && !deepRoot.startsWith(`${cr}/`)) return false;
    const codePath = resolve(repoPath, cr);
    if (!pathContains(repoPath, codePath) || !pathContains(codePath, deepPath)) return false;
    const codeReal = canonicalizeFromExisting(codePath);
    return codeReal !== null && pathContains(repoReal, codeReal) && pathContains(codeReal, deepReal);
  });
}

export function resolveConfiguredDeep(repoRoot, codeRoots, deep) {
  const entries = [], issues = [];
  for (const [deepRoot, { order = [] }] of Object.entries(deep)) {
    // 空 order = 没声明任何模块 → 无可解析、根校验无意义。parseConfigDeep 全局扫 `deep:` 会把
    // axes.theme.deep 的父主题行扫成空 order 根（theme.deep 子记录是 `- { id }` 行，parseConfigDeep
    // 不解析）→ 此处跳过，绝不让 theme 父主题误报 deep-root-invalid。
    if (order.length === 0) continue;
    if (!validDeepRoot(repoRoot, deepRoot, codeRoots)) {
      issues.push({ kind: 'deep-root-invalid', deepRoot });
      continue;
    }
    const seen = new Map();
    for (const entry of order) {
      const { id } = parseDeepEntry(entry);
      const result = resolveDeepSource(repoRoot, deepRoot, entry);
      if (result.status === 'ok') {
        if (seen.has(id)) {
          // 重复条目（原文相同）静默取一；真正不同写法撞同基名（如 e2e_smoke.py 与 e2e_smoke.sh）才报碰撞。
          if (seen.get(id) !== entry) issues.push({ kind: 'deep-source-collision', deepRoot, mod: id, entry: seen.get(id), conflictEntry: entry });
          continue;
        }
        seen.set(id, entry);
        entries.push({ deepRoot, entry, mod: id, sourceFile: result.sourceFile });
      } else if (result.status === 'missing') {
        if (result.expected) issues.push({ kind: 'deep-source-missing', deepRoot, mod: entry, explicit: true, expected: result.expected });
        else issues.push({ kind: 'deep-source-missing', deepRoot, mod: entry, expectedBase: `${deepRoot}/${entry}` });
      } else {
        issues.push({ kind: 'deep-source-ambiguous', deepRoot, mod: entry, candidates: result.candidates });
      }
    }
  }
  return { entries, issues };
}

// deep 条目 → 页 → 源文件集合。**跨 root 同基名必须合并进同一页的源范围**——
// 真实案例：m3_nlp/pipeline.py + m4_report/pipeline.py 抢同一个页 id component/pipeline.md。
// 若「页 → 源」用 last-wins 覆盖（先到先得或后到覆盖），只登记一个源 → 另一个源改动时
// 该页既不报 stale 也不进重写工单 → 合并页静默失鲜（内容过期但没人知道）。故此处显式成组。
export function groupDeepEntriesByPage(entries) {
  const byPage = new Map();
  for (const e of entries) {
    let g = byPage.get(e.mod);
    if (!g) { g = { mod: e.mod, sourceFiles: [], deepRoots: [] }; byPage.set(e.mod, g); }
    if (!g.sourceFiles.includes(e.sourceFile)) g.sourceFiles.push(e.sourceFile);
    if (!g.deepRoots.includes(e.deepRoot)) g.deepRoots.push(e.deepRoot);
  }
  for (const g of byPage.values()) { g.sourceFiles.sort(); g.deepRoots.sort(); }
  return byPage;
}
