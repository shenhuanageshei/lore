// ~/.lore/servers.json 中央登记（活跃 lore server）。path 可注入便于测。
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, dirname, resolve } from 'node:path';

export function registryPath(home = homedir()) {
  return join(home, '.lore', 'servers.json');
}

// 同一仓的「等价 loreDir」判定（计划 §7.26-2）。
// 历史踩坑：旧 registerServer 按**字面量**比较 loreDir，于是 '.lore'（相对路径，注册时 cwd=仓库根）
// 与 'G:\repo\.lore'（绝对路径）并存 → 同一仓两条登记、两个端口、面板里重复出现、端口每启动一次漂一次。
// 注册与注销都按 resolve 后的完整路径收口；Windows 大小写不敏感（同一目录可能以不同大小写出现），
// POSIX 大小写敏感（/repo 与 /Repo 是两个目录，绝不可 toLowerCase）。
export function sameLoreDir(a, b, platform = process.platform) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  let left;
  let right;
  try { left = resolve(a); right = resolve(b); }
  catch { return a === b; }
  return platform === 'win32' ? left.toLowerCase() === right.toLowerCase() : left === right;
}

function read(path) {
  if (!existsSync(path)) return [];
  try { const a = JSON.parse(readFileSync(path, 'utf8')); return Array.isArray(a) ? a : []; }
  catch { return []; }
}
function write(path, arr) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(arr, null, 2) + '\n');
}

export function listServers(path = registryPath()) { return read(path); }

export function registerServer(entry, path = registryPath()) {
  // 按 resolve(loreDir) 去重：清掉「.lore 与绝对路径并存」的历史条目，同一仓只留一条。
  const arr = read(path).filter(e => !sameLoreDir(e?.loreDir, entry?.loreDir));
  arr.push(entry);
  write(path, arr);
  return arr;
}

export function unregisterServer(loreDir, path = registryPath()) {
  const arr = read(path).filter(e => !sameLoreDir(e?.loreDir, loreDir));
  write(path, arr);
  return arr;
}
