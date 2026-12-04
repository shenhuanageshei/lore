// lib/resident.js —— agent 常驻消费的触发面（spec 2026-06-11-lore-agent-residency；P4b：只写 AGENTS.md）。
// AGENTS.md 是用户文件：只动 LORE_RESIDENT 标记节内、幂等替换、可一键卸载——侵入克制。
// 多宿主已砍（规格 §2.2 / §11）：不再生成 CLAUDE.md；指引改为先 lore_tour + lore_map 建框架
// → lore_glossary 统一词汇 → lore_page 下钻 → 决策史按需取。
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const START = '<!-- LORE_RESIDENT:START -->';
const END = '<!-- LORE_RESIDENT:END -->';
const BLOCK_RE = /<!--\s*LORE_RESIDENT:START\s*-->[\s\S]*?<!--\s*LORE_RESIDENT:END\s*-->/;

export const RESIDENT_FILE = 'AGENTS.md';

export function residentSection({ pages, updated } = {}) {
  return `${START}
## lore wiki（本仓库的活文档）

本 repo 由 lore 维护地图册式 wiki（${pages} 个模块页 · 最后更新 ${updated}）。
**理解架构/查模块/查决策时，先用 wiki 建框架、再按锚点下钻源码——别一上来全文 grep。**
- **建框架**：\`lore_tour\`（阅读路线）+ \`lore_map\`（分层地图 / 谁用谁）→ 先建立全局印象。
- **统一词汇**：\`lore_glossary\`（术语表：每个词一句人话）。
- **下钻**：\`lore_page <模块 id>\`（8 个编号节；\`section="05"\` 按节取）→ 页内锚点写作 \`func @ file\`，顺锚点直接 Read 那个函数/文件，不要全文 grep（wiki 是带导航的源码地图）。
- **查「为什么/决策史」**：\`lore_page\` 的 07 节（决策史只有 wiki 有，源码注释和 git log 都查不动）。
- **检索**：\`lore_ask "<关键词>"\`（返回命中节切片，含内容）。无 MCP 时跑 \`node <lore>/lib/ask.js .lore "<关键词>"\` 或读 \`.lore/wiki/INDEX.md\` 定位。
- **决策当下就记（agent 代捕获约定）**：做出非显然决策（选型 / 否决 / 权衡）时，追加一条 \`kind:decision\` 的 **draft** 原子——\`why\` 写清因果、\`refs.anchors\` 挂源码锚点 \`fn @ file\`（**只写符号 + 文件，不写行号** —— 2026-10-19 定案：实测全库带行号的锚点 100% 漂移，行号不参与判定）：\`lore note --draft --title "选 X 弃 Y" --why "因为 Z" --component <模块> --anchors "runAuto @ lib/runner.js"\`（无 \`lore\` bin 时 \`node <lore>/lib/cli.js note --draft …\`）。draft = 机器代写；只有 owner 的直接动作能产生 confirmed。
- **写页**：\`lore map\` → \`lore sync plan/write/finalize\`（AI 只写四段，页面由引擎组装；写手配置见 \`.lore/.state/sync.json\`）。
${END}`;
}

// 从 manifest 算注入文案的动态状态。无 manifest（未 sync）→ 零值占位。
export function residentStats(loreDir) {
  const p = join(loreDir, 'wiki', '.manifest.json');
  if (!existsSync(p)) return { pages: 0, updated: '尚未 sync' };
  try {
    const m = JSON.parse(readFileSync(p, 'utf8'));
    let pages = 0;
    for (const ax of m.axes ?? []) {
      if (ax.id === 'component') pages += (ax.pages ?? []).length;
    }
    return { pages, updated: (m.generated ?? '').slice(0, 10) || '未知' };
  } catch { return { pages: 0, updated: '尚未 sync' }; }
}

// init 时注入：目标文件不存在创建；有则替换标记节或末尾追加。幂等。
// files 默认只写 AGENTS.md（多宿主已砍；CLAUDE.md 不再生成）。
export function installResident(repoRoot, stats, files = [RESIDENT_FILE]) {
  for (const f of files) {
    const p = join(repoRoot, f);
    const block = residentSection(stats);
    if (!existsSync(p)) { writeFileSync(p, block + '\n'); continue; }
    const text = readFileSync(p, 'utf8');
    writeFileSync(p, BLOCK_RE.test(text)
      ? text.replace(BLOCK_RE, block)
      : text.replace(/\n*$/, '\n\n') + block + '\n');
  }
}

// finalize 末尾刷新：仅当文件存在且已有标记节（用户关掉/删掉 = 尊重，不复活）。
// 返回「是否有文件被刷新」。
export function refreshResident(repoRoot, stats, files = [RESIDENT_FILE]) {
  let changed = false;
  for (const f of files) {
    const p = join(repoRoot, f);
    if (!existsSync(p)) continue;
    const text = readFileSync(p, 'utf8');
    if (!BLOCK_RE.test(text)) continue;
    writeFileSync(p, text.replace(BLOCK_RE, residentSection(stats)));
    changed = true;
  }
  return changed;
}

export function removeResident(repoRoot, files = [RESIDENT_FILE]) {
  for (const f of files) {
    const p = join(repoRoot, f);
    if (!existsSync(p)) continue;
    const text = readFileSync(p, 'utf8');
    if (!BLOCK_RE.test(text)) continue;
    writeFileSync(p, text.replace(BLOCK_RE, '').replace(/\n{3,}/g, '\n\n'));
  }
}

// .mcp.json merge：不覆盖其他 server；lore 条目以本次为准（优先相对路径，见规格 §14）。
export function mergeMcpConfig(repoRoot, mcpJsPath) {
  const p = join(repoRoot, '.mcp.json');
  let cfg = {};
  if (existsSync(p)) { try { cfg = JSON.parse(readFileSync(p, 'utf8')) ?? {}; } catch { cfg = {}; } }
  cfg.mcpServers = { ...(cfg.mcpServers ?? {}), lore: { command: 'node', args: [mcpJsPath] } };
  writeFileSync(p, JSON.stringify(cfg, null, 2) + '\n');
}
