// lib/manifest.js
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { discoverTranslations, isTranslationSidecar, readPreferences } from './i18n.js';
import { parseConfigLanguage } from './config.js';
import { extractSections } from './section.js';

const NUMERIC_KEYS = new Set(['atoms', 'commits', 'stale']);

export function parseFrontmatter(text) {
  if (!text.startsWith('---')) return { data: {}, body: text };
  const end = text.indexOf('\n---', 3);
  if (end === -1) return { data: {}, body: text };
  const block = text.slice(3, end).trim();
  const body = text.slice(end + 4).replace(/^\r?\n/, '');
  const data = {};
  for (const line of block.split('\n')) {
    const idx = line.indexOf(':');
    if (idx === -1) continue;                       // skip malformed
    const key = line.slice(0, idx).trim();
    let val = line.slice(idx + 1).trim();
    if (!key) continue;
    const n = Number(val);
    data[key] = NUMERIC_KEYS.has(key) ? (Number.isNaN(n) ? 0 : n) : val;
  }
  return { data, body };
}

const AXIS_ORDER = ['HOME', 'INDEX', 'component', 'flow', 'theme', 'docs'];
const ROOT_AXIS_FILES = { HOME: 'HOME.md', INDEX: 'INDEX.md' };

export function deriveAxes(subdirNames) {
  const known = AXIS_ORDER.filter(id => subdirNames.includes(id));
  const rest = subdirNames.filter(id => !AXIS_ORDER.includes(id)).sort();
  return [...known, ...rest].map(id => ({
    id,
    label: id === 'INDEX' ? 'INDEX' : id.charAt(0).toUpperCase() + id.slice(1),
  }));
}

export function emitManifest({
  wikiDir,
  currentSha,
  countCommitsSince,
  now,
  axes,
  language = { default: 'en', available: ['en'] },
  preferences = {},
  staleScopes = {},
  componentOrder = [],
  pageGroups = {},
  themeOrder = [],
  themeDeepMeta = {},
  themeDeepActive = false,
}) {
  const entries = readdirSync(wikiDir, { withFileTypes: true });
  const subdirs = entries.filter(e => e.isDirectory()).map(e => e.name);
  const rootAxes = Object.entries(ROOT_AXIS_FILES)
    .filter(([, file]) => entries.some(e => e.isFile() && e.name === file))
    .map(([axis]) => axis);
  const axisDefs = axes ?? deriveAxes([...rootAxes, ...subdirs]);

  const builtAxes = [];
  for (const ax of axisDefs) {
    const pages = [];
    if (ROOT_AXIS_FILES[ax.id]) {
      if (rootAxes.includes(ax.id)) {
        pages.push(pageEntry(wikiDir, '', ax.id, currentSha, countCommitsSince, language, staleScopes));
      }
    } else {
      const axisDir = join(wikiDir, ax.id);
      let files = [];
      try {
        files = readdirSync(axisDir, { withFileTypes: true })
          .filter(e => e.isFile() && e.name.endsWith('.md'))
          .filter(e => !isTranslationSidecar(e.name, language.available, language.default))
          .map(e => e.name);
      } catch { files = []; }
      if (ax.id === 'component' && componentOrder.length) {
        const rank = id => { const i = componentOrder.indexOf(id); return i === -1 ? Infinity : i; };
        files.sort((a, b) => {
          const ra = rank(a.replace(/\.md$/, '')), rb = rank(b.replace(/\.md$/, ''));
          return ra !== rb ? ra - rb : a.localeCompare(b);     // 不在序里的字母序垫后
        });
      } else if (ax.id === 'theme' && themeDeepActive && themeOrder.length) {
        const rank = id => { const i = themeOrder.indexOf(id); return i === -1 ? Infinity : i; };
        files.sort((a, b) => {
          const ra = rank(a.replace(/\.md$/, '')), rb = rank(b.replace(/\.md$/, ''));
          return ra !== rb ? ra - rb : a.localeCompare(b);
        });
      } else {
        files.sort();
      }
      for (const f of files) {
        const id = f.replace(/\.md$/, '');
        // theme-deep 激活时：含 `--` 且不在配置（themeOrder）里的页 = 孤儿子路径 → 排除出导航（lint 报 theme-deep-orphan）
        if (ax.id === 'theme' && themeDeepActive && id.includes('--') && !themeOrder.includes(id)) continue;
        const entry = pageEntry(wikiDir, ax.id, id, currentSha, countCommitsSince, language, staleScopes, pageGroups);
        if (ax.id === 'theme' && id in themeDeepMeta) {
          entry.kind = 'deep';
          entry.parent = themeDeepMeta[id].parent;
          entry.group = themeDeepMeta[id].group;
          entry.sources = themeDeepMeta[id].sources;
        }
        pages.push(entry);
      }
      if (ax.id === 'docs') {
        const GROUP_RANK = { '项目状态': 0, '设计': 1, '计划': 2, '架构': 3, '接口': 4, '调试': 5, '笔记': 6, '其它': 7 };   // 元文档置顶；未知 99 垫底；排序单一来源在此，壳不重排
        pages.sort((a, b) =>
          ((GROUP_RANK[a.group] ?? 99) - (GROUP_RANK[b.group] ?? 99))
          || (b.last_updated || '').localeCompare(a.last_updated || '')
          || a.id.localeCompare(b.id));
      }
    }
    builtAxes.push({ id: ax.id, label: ax.label, pages });
  }
  return { generated: now, current_code_sha: currentSha, language, user_preferences: preferences, axes: builtAxes };
}

function pageEntry(wikiDir, axisId, id, currentSha, countCommitsSince, language, staleScopes = {}, pageGroups = {}) {
  const rel = axisId ? `${axisId}/${id}.md` : `${id}.md`;
  const text = readFileSync(join(wikiDir, rel), 'utf8');
  const { data, body } = parseFrontmatter(text);
  const sha = data.code_sha ?? '';
  const stale = sha && sha !== currentSha ? countCommitsSince(sha, staleScopes[rel]) : 0;
  return {
    id,
    axis: axisId,
    title: data.title ?? id,
    summary: data.summary ?? '',
    last_updated: data.last_updated ?? '',
    path: rel,
    lang: data.lang ?? language.default,
    translations: discoverTranslations({
      wikiDir,
      pagePath: rel,
      pageText: text,
      available: language.available,
      defaultLang: language.default,
    }),
    stale,
    code_sha: sha,
    synthesized_from: { atoms: data.atoms ?? 0, commits: data.commits ?? 0 },
    group: data.group ?? pageGroups[id] ?? '',          // frontmatter 优先（docs 物化写入）、map 兜底（component finalize 构造）
    paired_plan: data.paired_plan ?? '',
    sections: extractSections(body),                    // 节索引：ask 节级命中 / lore_page(section) 切片的数据源
    // 架构图质量门：component/flow 页 sync.md 要求 mermaid 架构图——缺了标记出来（壳徽标 + lint），
    // 防 sync 执行 agent 漏图默默接受（jpm 6 页全漏的根因）。theme/docs/HOME 不强制图，无此字段。
    ...((axisId === 'component' || axisId === 'flow') ? { hasDiagram: /```mermaid/.test(body) } : {}),
    // 两档质量门：深度页（component 轴 + 有分组 = config deep 声明的子模块）要完整两档——
    // 缺「## 机制详解」折叠档标记出来。鸟瞰页只要概览档、theme/flow 单档，不检测（无此字段）。
    ...((axisId === 'component' && pageGroups[id]) ? { hasMechanism: /^##\s+机制详解/m.test(body) } : {}),
  };
}

export function gitCurrentSha(repoRoot) {
  try {
    return execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: repoRoot, windowsHide: true })
      .toString().trim();
  } catch (e) {
    throw new Error(`lore: git rev-parse failed in ${repoRoot} — is this a git repo with at least one commit?\n${e.message}`);
  }
}

// sha 是否为 HEAD 祖先（memo）：stale 判定与 finalize 指纹自愈共用。
// 非祖先（远端 main / 分叉 / rebase 孤儿）的 sha 与本地 HEAD 无可比性——
// `rev-list --count sha..HEAD` 数的是「HEAD 领先它多少」，方向与「页面落后多少」相反。
export function makeIsAncestorOfHead(repoRoot) {
  const memo = new Map();
  return (sha) => {
    if (!sha) return false;
    if (memo.has(sha)) return memo.get(sha);
    let ok = false;
    try {
      execFileSync('git', ['merge-base', '--is-ancestor', sha, 'HEAD'], { cwd: repoRoot, stdio: 'ignore', windowsHide: true });
      ok = true;   // exit 0 = ancestor
    } catch { ok = false; }   // exit 1 = not ancestor / 128 = unknown sha
    memo.set(sha, ok);
    return ok;
  };
}

export function makeCountCommitsSince(repoRoot) {
  // 页面落后度只在 code_sha 是 HEAD 祖先时才有意义。非祖先下按 0 处理（宁可漏报一次，
  // 也不制造重写风暴）。2026-11-30 threat-intel 实测：auto 档把 origin/main 的 sha 写进
  // frontmatter，stale 恒 36，6 个 theme 页每 50 分钟被重写一轮，24h 烧掉 27 轮 dsh 调用。
  const isAncestorOfHead = makeIsAncestorOfHead(repoRoot);
  return (sha, pathspec) => {
    if (!isAncestorOfHead(sha)) return 0;
    try {
      const args = ['rev-list', '--count', `${sha}..HEAD`];
      if (pathspec && pathspec.length) args.push('--', ...pathspec);
      const out = execFileSync('git', args, { cwd: repoRoot, stdio: 'pipe', windowsHide: true }).toString().trim();
      return Number(out) || 0;
    } catch {
      return 0;   // unknown/unreachable sha or empty diff → treat as not-stale
    }
  };
}

export function runManifestCli(loreDir, nowIso, staleScopes = {}, componentOrder = [], pageGroups = {}, themeOrder = [], themeDeepMeta = {}, themeDeepActive = false) {
  const repoRoot = join(resolve(loreDir), '..');
  const wikiDir = join(loreDir, 'wiki');
  const configPath = join(loreDir, 'config.yml');
  const language = existsSync(configPath)
    ? parseConfigLanguage(readFileSync(configPath, 'utf8'))
    : { default: 'en', available: ['en'] };
  const preferences = readPreferences(join(loreDir, '.state'));
  const manifest = emitManifest({
    wikiDir,
    currentSha: gitCurrentSha(repoRoot),
    countCommitsSince: makeCountCommitsSince(repoRoot),
    now: nowIso,
    language,
    preferences,
    staleScopes,
    componentOrder,
    pageGroups,
    themeOrder,
    themeDeepMeta,
    themeDeepActive,
  });
  const out = join(wikiDir, '.manifest.json');
  writeFileSync(out, JSON.stringify(manifest, null, 2) + '\n');
  return { manifestPath: out, manifest };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const loreDir = process.argv[2];
  if (!loreDir) { console.error('usage: node lib/manifest.js <loreDir>'); process.exit(1); }
  const { manifestPath } = runManifestCli(loreDir, new Date().toISOString());
  console.log(`wrote ${manifestPath}`);
}
