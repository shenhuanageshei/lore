// lib/fingerprint.js — 每页 prose 指纹（解耦 prose 新鲜度 与 机械 finalize）。
// 存 <loreDir>/.state/fingerprints.json（gitignored、本地缓存、可重建）。纯函数 + 路径注入。
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, dirname } from 'node:path';
import { parseFrontmatter } from './manifest.js';

export function fingerprintsPath(stateDir) {
  return join(stateDir, 'fingerprints.json');
}

// 机械哨兵区间（如 HOME 状态块）每 sync 变，不应让 prose 指纹变化 → hash 前剔除。
const SENTINEL_RE = /<!--\s*LORE_[A-Z_]+:START\s*-->[\s\S]*?<!--\s*LORE_[A-Z_]+:END\s*-->/g;

// prose 指纹 = 排除 frontmatter + LORE_*:START/END 哨兵区后的正文 hash。
// 改日期/sha/决策史/状态块都不变；只有 agent 重写架构正文才变。
// （原实现借已删除的翻译层 helper；重设计删掉 i18n 后，口径原样搬到这里。）
export function proseHash(pageText) {
  const body = parseFrontmatter(pageText).body.replace(/\r\n/g, '\n').replace(SENTINEL_RE, '').trimEnd();
  return `sha256:${createHash('sha256').update(body).digest('hex')}`;
}

export function readFingerprints(stateDir) {
  const p = fingerprintsPath(stateDir);
  if (!existsSync(p)) return {};
  try {
    const v = JSON.parse(readFileSync(p, 'utf8'));
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  } catch { return {}; }
}

export function writeFingerprints(stateDir, map) {
  const p = fingerprintsPath(stateDir);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, JSON.stringify(map, null, 2) + '\n');
}