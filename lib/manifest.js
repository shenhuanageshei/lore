// lib/manifest.js
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { sectionsOf } from './assemble.js';

// 数值字段白名单。**不放布尔字段**（如 `stale`）：Number('true') === NaN → 0，会把
// 「已过期」说成「0 个提交落后」（2026-12-11 t-42 收口；与 site/shell.mjs 的 NUMERIC_FM 同一口径，
// 不再一边当数字、一边按原文保留）。其余键（含 stale）一律按原样保留字符串，由消费方自行判定。
const NUMERIC_KEYS = new Set(['atoms', 'commits', 'layer', 'tour_step']);

// P2：新页把地图切片写进 frontmatter（module / layer / layer_name / tour_step）；
// writer / gates 属 .state（不进 git，由 runManifestCli 从磁盘汇入）。manifest 只是投影。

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
    // 与 site/shell.mjs 的 parseFrontmatter 口径必须一致：先 trim、再剥首尾各一个引号，
    // 剥完才进数值白名单（否则 `title: "A B"` 在 manifest 侧带引号、壳侧不带）。
    val = val.replace(/^["']|["']$/g, '');
    const n = Number(val);
    // 数值判定用 isFinite，不用 isNaN：`1e999` / `Infinity` 的 Number() 是 Infinity，
    // isNaN 会放行（JSON 序列化成 null），而 site/shell.mjs 用 isFinite 得到 0——
    // 两侧必须逐字同口径，否则同一页的 layer 在 manifest 与壳里是不同值（t-48）。
    data[key] = NUMERIC_KEYS.has(key) ? (Number.isFinite(n) ? n : 0) : val;
  }
  return { data, body };
}

const AXIS_ORDER = ['HOME', 'INDEX', 'component', 'docs'];   // theme / flow 轴已删除（P4b）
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
  staleScopes = {},
  componentOrder = [],
  pageGroups = {},
  pageMeta = {},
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
        pages.push(pageEntry(wikiDir, '', ax.id, currentSha, countCommitsSince, staleScopes, {}, pageMeta));
      }
    } else {
      const axisDir = join(wikiDir, ax.id);
      let files = [];
      try {
        files = readdirSync(axisDir, { withFileTypes: true })
          .filter(e => e.isFile() && e.name.endsWith('.md'))
          .map(e => e.name);
      } catch { files = []; }
      if (ax.id === 'component' && componentOrder.length) {
        const rank = id => { const i = componentOrder.indexOf(id); return i === -1 ? Infinity : i; };
        files.sort((a, b) => {
          const ra = rank(a.replace(/\.md$/, '')), rb = rank(b.replace(/\.md$/, ''));
          return ra !== rb ? ra - rb : a.localeCompare(b);     // 不在序里的字母序垫后
        });
      } else {
        files.sort();
      }
      for (const f of files) {
        const id = f.replace(/\.md$/, '');
        pages.push(pageEntry(wikiDir, ax.id, id, currentSha, countCommitsSince, staleScopes, pageGroups, pageMeta));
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
  return { generated: now, current_code_sha: currentSha, axes: builtAxes };
}

function pageEntry(wikiDir, axisId, id, currentSha, countCommitsSince, staleScopes = {}, pageGroups = {}, pageMeta = {}) {
  const rel = axisId ? `${axisId}/${id}.md` : `${id}.md`;
  const text = readFileSync(join(wikiDir, rel), 'utf8');
  const { data, body } = parseFrontmatter(text);
  const sha = data.code_sha ?? '';
  const stale = sha && sha !== currentSha ? countCommitsSince(sha, staleScopes[rel]) : 0;
  // P2 新页：页面身份 = 模块 id（frontmatter.module）；旧页没有 module → 沿用文件名 id。
  const pageKey = data.module || id;
  const meta = { ...(pageMeta[rel] ?? {}), ...(pageMeta[pageKey] ?? {}) };
  const layer = meta.layer ?? (typeof data.layer === 'number' ? data.layer : null);
  const tourStep = meta.tour_step ?? (typeof data.tour_step === 'number' ? data.tour_step : null);
  return {
    id: pageKey,
    axis: axisId,
    title: data.title ?? id,
    summary: data.summary ?? '',
    last_updated: data.last_updated ?? '',
    path: rel,
    stale,
    code_sha: sha,
    synthesized_from: { atoms: data.atoms ?? 0, commits: data.commits ?? 0 },
    group: data.group ?? pageGroups[pageKey] ?? pageGroups[id] ?? '',   // frontmatter 优先（docs 物化写入）、map 兜底（component finalize 构造）
    paired_plan: data.paired_plan ?? '',
    // 节索引：ask 节级命中 / lore_page(section) 切片的数据源。
    // P2 起由 assemble.sectionsOf 生成（与组装器同一口径），旧页的 H2/H3 + ① 折叠节同样被收。
    sections: sectionsOf(body),
    ...(data.module ? { module: data.module } : {}),
    layer,
    tour_step: tourStep,
    gates: meta.gates ?? null,
    writer: meta.writer ?? null,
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

export function makeCountCommitsSince(repoRoot, { head = null } = {}) {
  // 页面落后度只在 code_sha 是 HEAD 祖先时才有意义。非祖先下按 0 处理（宁可漏报一次，
  // 也不制造重写风暴）。2026-11-30 threat-intel 实测：auto 档把 origin/main 的 sha 写进
  // frontmatter，stale 恒 36，6 个 theme 页每 50 分钟被重写一轮，24h 烧掉 27 轮 dsh 调用。
  const isAncestorOfHead = makeIsAncestorOfHead(repoRoot);
  // 性能（2026-12-23）：大仓 526 页共用同一个 code_sha 时，旧实现每页 spawn 一次 git
  // （Windows 实测 0.18s/次 → planSync 90s+）。现在 ① 与 HEAD 相同的 sha 直接 0（无需 spawn）；
  // ② 其它 sha 每个只跑一次 `git log --name-only`，在内存里按 pathspec 并集计数。
  let headFull = head ? String(head).trim() : null;
  if (!headFull) {
    try {
      headFull = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repoRoot, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true }).toString().trim();
    } catch { headFull = null; }
  }
  const commitFilesBySha = new Map();
  const loadCommitFiles = (sha) => {
    if (commitFilesBySha.has(sha)) return commitFilesBySha.get(sha);
    let rows = [];
    try {
      const out = execFileSync('git', ['log', '--format=%x1e%H', '--name-only', `${sha}..HEAD`], {
        cwd: repoRoot, encoding: 'utf8', maxBuffer: 128 * 1024 * 1024, windowsHide: true,
      });
      for (const chunk of String(out).split('\x1e')) {
        if (!chunk.trim()) continue;
        const lines = chunk.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
        if (!lines.length) continue;
        rows.push({ sha: lines[0], files: lines.slice(1) });
      }
    } catch { rows = []; }
    commitFilesBySha.set(sha, rows);
    return rows;
  };
  return (sha, pathspec) => {
    if (!sha) return 0;
    if (headFull && (headFull === String(sha) || headFull.startsWith(String(sha)) || String(sha).startsWith(headFull))) return 0;
    if (!isAncestorOfHead(sha)) return 0;
    try {
      if (!pathspec || !pathspec.length) {
        const out = execFileSync('git', ['rev-list', '--count', `${sha}..HEAD`], { cwd: repoRoot, stdio: 'pipe', windowsHide: true }).toString().trim();
        return Number(out) || 0;
      }
      const specs = pathspec.map(s => String(s).replace(/^\.\//, '').replace(/\/+$/, '')).filter(Boolean);
      if (!specs.length) return 0;
      const hitCommits = new Set();
      for (const row of loadCommitFiles(sha)) {
        if (row.files.some(f => specs.some(spec => f === spec || f.startsWith(spec + '/')))) hitCommits.add(row.sha);
      }
      return hitCommits.size;
    } catch {
      return 0;   // unknown/unreachable sha or empty diff → treat as not-stale
    }
  };
}

// P2：manifest 的 writer / gates 来自 .state（不进 git）；layer / tour_step 既可从 frontmatter 读，
// 也从 write 产物兜底。finalize 不需要额外传参——manifest 自己汇入磁盘事实（仍是纯投影）。
function readStatePageMeta(loreDir) {
  const meta = {};
  const ensure = key => { if (!meta[key]) meta[key] = {}; return meta[key]; };
  const writeRoot = join(loreDir, '.state', 'write');
  const walk = dir => {
    let entries;
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const abs = join(dir, e.name);
      if (e.isDirectory()) { walk(abs); continue; }
      if (!e.isFile() || !e.name.endsWith('.json')) continue;
      try {
        const art = JSON.parse(readFileSync(abs, 'utf8'));
        if (!art || typeof art.page !== 'string') continue;
        const m = ensure(art.page);
        if (art.writer) m.writer = art.writer;
        if (art.map) {
          if (m.layer === undefined) m.layer = art.map.layer ?? null;
          if (m.tour_step === undefined) m.tour_step = art.map.tour_step ?? null;
        }
      } catch { /* 坏产物由 sync 报告，不在投影层崩 */ }
    }
  };
  walk(writeRoot);
  try {
    const gates = JSON.parse(readFileSync(join(loreDir, '.state', 'gates.json'), 'utf8'));
    for (const [key, value] of Object.entries(gates?.pages ?? {})) ensure(key).gates = value;
  } catch { /* gates 不存在 = 没有闸门记录 */ }
  return meta;
}

export function runManifestCli(loreDir, nowIso, staleScopes = {}, componentOrder = [], pageGroups = {}, pageMeta = null) {
  const repoRoot = join(resolve(loreDir), '..');
  const wikiDir = join(loreDir, 'wiki');
  const meta = pageMeta ?? readStatePageMeta(loreDir);
  const manifest = emitManifest({
    wikiDir,
    currentSha: gitCurrentSha(repoRoot),
    countCommitsSince: makeCountCommitsSince(repoRoot),
    now: nowIso,
    staleScopes,
    componentOrder,
    pageGroups,
    pageMeta: meta,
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
