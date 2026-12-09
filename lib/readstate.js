// lib/readstate.js —— t-32 读态（计划 §7.11）：agent 经 MCP **整档读**过的页 + 关系级提醒计数。
//
// 文件：<loreDir>/.state/reads.json（不进 git；与人类阅读痕迹 .lore/human/*.jsonl 是两条线，绝不混写）
//   { "version": 1,
//     "pages":     { "lib/hook.js": { "reads": 3, "lastReadAt": "2026-12-09T01:00:00.000Z" } },
//     "reminders": { "lib/hook.js|lib/journal.js": 2 } }
//
// 纪律（计划 §7.11-1 / -5）：
//   · 原子写：同目录临时文件 + rename（崩溃时要么旧文件、要么新文件，不出现半截 JSON）；
//   · 单次 RMW：一次整档读的「记已读 + N 条提醒计数」合并成**一次**写盘（markReadWithReminders），
//     避免 1 + N 次读改写（两个进程各自读旧值再写回，互相覆盖的窗口随写次数放大）；
//   · pages 上限 2,000 条（MAX_PAGES）：超出按 lastReadAt 最旧淘汰（LRU，同一时间按 key 升序取最旧）；
//     页被淘汰时，凡涉及该页的 reminders 键（任一侧）一并回收；
//   · 读坏 = fail-open：缺失 → 空态（静默）；损坏 / 不可读 → 空态 + degradation 一行（说明按空态处理）；
//     写盘失败 → degradation 一行，不影响调用方的返回值（读页本身仍然成功）；
//   · 零网络、只用 Node 内置模块；loreDir 口径与 readGlossary / readFailures 一致（都传 .lore 目录）。
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export const READSTATE_VERSION = 1;
export const READSTATE_FILE = 'reads.json';
export const MAX_PAGES = 2000;

const cmpStr = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

export function readStatePath(loreDir) {
  return join(String(loreDir), '.state', READSTATE_FILE);
}

function emptyState() {
  return { version: READSTATE_VERSION, pages: {}, reminders: {} };
}

function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

const errorCode = (e) => String((e && e.code) || (e && e.name) || 'IO');

// 降级文案用**实际路径**（readStatePath(loreDir)），不写死 '.lore/.state/reads.json'：
// 自定义 loreDir / 测试临时目录里，写死的那条路径会把人指向一个不存在的地方（2026-12-09 评审 #6）。
const pathLine = (loreDir) => readStatePath(loreDir);
const corruptLine = (loreDir, reason) => '读态文件 ' + pathLine(loreDir) + ' 损坏（' + reason + '）——已按空态处理。';
const unreadableLine = (loreDir, e) => '读态文件 ' + pathLine(loreDir) + ' 不可读（' + errorCode(e) + '）——已按空态处理。';
const writeLine = (loreDir, e) => '读态写入失败（' + pathLine(loreDir) + '：' + errorCode(e) + '）——本次读页不受影响。';

// 本地助手，名字刻意与 lib/mapload.js 的 withDegradation 区分（后者做的是载荷前缀插入 / hint 注入）：
// 两者同名不同义会让「七个共享符号各只定义一次」的验收不成立（代码评审 🔴 #1）。
function withStateDegradation(state, lines) {
  if (!lines.length) return state;
  return { ...state, degradation: lines };
}

// 逐字段校验最小形状：拿到 JSON 不等于拿到可用读态。任何结构不合规 → 整个数据源按空态处理
// （与 t-34 的字段级契约同纪律：不知道 ≠ 没有，宁可重置也不拿半截数据冒充读态）。
function parseState(parsed) {
  if (!isPlainObject(parsed)) return { reason: '顶层不是对象' };
  if (parsed.version !== READSTATE_VERSION) return { reason: 'version 不是 ' + READSTATE_VERSION };
  if (!isPlainObject(parsed.pages)) return { reason: 'pages 缺失或不是对象' };
  if (!isPlainObject(parsed.reminders)) return { reason: 'reminders 缺失或不是对象' };
  const pages = {};
  for (const [key, value] of Object.entries(parsed.pages)) {
    if (!key) return { reason: 'pages 有空键' };
    if (!isPlainObject(value)) return { reason: 'pages.' + key + ' 不是对象' };
    if (!Number.isFinite(value.reads) || value.reads < 0) return { reason: 'pages.' + key + '.reads 不是非负数字' };
    if (typeof value.lastReadAt !== 'string' || !value.lastReadAt) return { reason: 'pages.' + key + '.lastReadAt 不是时间字符串' };
    pages[key] = { reads: value.reads, lastReadAt: value.lastReadAt };
  }
  const reminders = {};
  for (const [key, value] of Object.entries(parsed.reminders)) {
    if (!key.includes('|')) return { reason: 'reminders 键不是 <from>|<to>' };
    if (!Number.isFinite(value) || value < 0) return { reason: 'reminders.' + key + ' 不是非负数字' };
    reminders[key] = value;
  }
  return { state: { version: READSTATE_VERSION, pages, reminders } };
}

// readState(loreDir) → { version, pages, reminders, degradation? }
// 缺失 → 空态（静默，不写盘）；损坏 / 不可读 → 空态 + degradation（字符串数组，一行说明）。
export function readState(loreDir) {
  const path = readStatePath(loreDir);
  if (!existsSync(path)) return emptyState();
  let text;
  try {
    text = readFileSync(path, 'utf8');
  } catch (e) {
    return withStateDegradation(emptyState(), [unreadableLine(loreDir, e)]);
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (e) {
    return withStateDegradation(emptyState(), [corruptLine(loreDir, String(e && e.message))]);
  }
  const result = parseState(parsed);
  if (!result.state) return withStateDegradation(emptyState(), [corruptLine(loreDir, result.reason)]);
  return result.state;
}

// 原子写（同目录 tmp + rename）。返回 { state, degradation }：写失败只降级，不抛错。
function writeState(loreDir, state) {
  const path = readStatePath(loreDir);
  const next = {
    version: READSTATE_VERSION,
    pages: { ...state.pages },
    reminders: { ...state.reminders },
  };
  const tmp = path + '.tmp-' + process.pid + '-' + Date.now();
  try {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(tmp, JSON.stringify(next, null, 2) + '\n');
    renameSync(tmp, path);
    return { state: next, degradation: [] };
  } catch (e) {
    try { rmSync(tmp, { force: true }); } catch { /* best-effort */ }
    return { state: next, degradation: [writeLine(loreDir, e)] };
  }
}

// LRU：pages 超过上限就按 lastReadAt 从旧到新淘汰，并把被淘汰页相关的 reminders 键一并回收。
// 返回被淘汰的页 key（有序，便于调用方/测试观察；正常情况为空数组）。
function trimPages(state) {
  const keys = Object.keys(state.pages);
  if (keys.length <= MAX_PAGES) return [];
  const age = (key) => {
    const at = Date.parse(state.pages[key].lastReadAt);
    return Number.isNaN(at) ? 0 : at;
  };
  const ordered = keys.slice().sort((a, b) => (age(a) - age(b)) || cmpStr(a, b));
  const evicted = ordered.slice(0, keys.length - MAX_PAGES);
  for (const key of evicted) {
    delete state.pages[key];
    for (const relation of Object.keys(state.reminders)) {
      const sep = relation.indexOf('|');
      const from = sep < 0 ? relation : relation.slice(0, sep);
      const to = sep < 0 ? '' : relation.slice(sep + 1);
      if (from === key || to === key) delete state.reminders[relation];
    }
  }
  return evicted;
}

const toIso = (now) => {
  const date = now instanceof Date ? now : new Date(now ?? Date.now());
  if (Number.isNaN(date.getTime())) throw new Error('lore: markRead got an invalid now');
  return date.toISOString();
};

// 单次读-改-写（RMW）：markRead / bumpReminder / markReadWithReminders 全部只走这一条路径——
// 「读一次 → 改 → 写一次」，绝不在同一逻辑动作里连做多次 RMW（两个进程各自读旧值再写回、
// 互相覆盖的窗口随写次数线性放大；整档读一次要记 1 + N 条，必须合成 1 次写盘）。
function commit(loreDir, mutate) {
  const read = readState(loreDir);
  const degradation = (read.degradation ?? []).slice();
  const state = { version: READSTATE_VERSION, pages: { ...read.pages }, reminders: { ...read.reminders } };
  const result = mutate(state) ?? {};
  const evicted = trimPages(state);            // 任何一次落盘都维持「不超过 2,000 条」的不变量
  const written = writeState(loreDir, state);
  degradation.push(...written.degradation);
  return { ...result, evicted, degradation };
}

function nextReadCount(pages, key) {
  return (Number.isFinite(pages[key]?.reads) ? pages[key].reads : 0) + 1;
}

function nextReminderCount(reminders, relation) {
  return (Number.isFinite(reminders[relation]) ? reminders[relation] : 0) + 1;
}

// markRead(loreDir, pageKey, now) → { pageKey, reads, lastReadAt, evicted, degradation }
// 只由「整档读」调用（MCP lore_page 无 section 且无 view）。同一页再次整档读 → reads + 1。
export function markRead(loreDir, pageKey, now = new Date()) {
  const key = String(pageKey ?? '').trim();
  if (!key) throw new Error('lore: markRead requires a non-empty pageKey');
  const lastReadAt = toIso(now);
  return commit(loreDir, state => {
    const reads = nextReadCount(state.pages, key);
    state.pages[key] = { reads, lastReadAt };
    return { pageKey: key, reads, lastReadAt };
  });
}

// bumpReminder(loreDir, from, to) → { from, to, count, evicted, degradation }
// 关系级提醒计数 + 1（键 <from>|<to>）；写盘失败只降级，不影响本次读页返回的 relatedUnread。
export function bumpReminder(loreDir, from, to) {
  const source = String(from ?? '').trim();
  const target = String(to ?? '').trim();
  if (!source || !target) throw new Error('lore: bumpReminder requires non-empty from/to');
  return commit(loreDir, state => {
    const relation = source + '|' + target;
    const count = nextReminderCount(state.reminders, relation);
    state.reminders[relation] = count;
    return { from: source, to: target, count };
  });
}

// markReadWithReminders(loreDir, pageKey, targets, now) →
//   { pageKey, reads, lastReadAt, counts: { '<from>|<to>': n }, evicted, degradation }
// 整档读的**一次**写盘：记该页已读 + 对本次注入过的每条关系计数 +1（1 + N 次 RMW → 1 次）。
// targets 去重、丢弃空串；重复调用保持与「先 markRead 再逐个 bumpReminder」相同的结果。
export function markReadWithReminders(loreDir, pageKey, targets = [], now = new Date()) {
  const key = String(pageKey ?? '').trim();
  if (!key) throw new Error('lore: markReadWithReminders requires a non-empty pageKey');
  const lastReadAt = toIso(now);
  const list = (Array.isArray(targets) ? targets : [])
    .map(target => String(target ?? '').trim())
    .filter((target, index, all) => Boolean(target) && all.indexOf(target) === index);
  return commit(loreDir, state => {
    const reads = nextReadCount(state.pages, key);
    state.pages[key] = { reads, lastReadAt };
    const counts = {};
    for (const target of list) {
      const relation = key + '|' + target;
      const count = nextReminderCount(state.reminders, relation);
      state.reminders[relation] = count;
      counts[relation] = count;
    }
    return { pageKey: key, reads, lastReadAt, counts };
  });
}

// remindersFor(loreDir, from) → { '<from>|<to>': n }
// 该页作为 from 的提醒计数（键形状与 reads.json 相同，可直接交给 lib/remind.js 的 pickRelatedUnread）。
//
// 这是**只读便捷函数**：它只取 state.reminders，**故意丢弃 state.degradation**（签名词典只回计数）。
// 降级不是被吞掉、只是不在这里：需要「坏读态 / 写失败」可见的调用方必须用 readState(loreDir)
// 读 state.degradation（MCP lore_page 走的正是那条路，降级行会进 payload.degradation）；
// 读态损坏时本函数按空态返回 {}（fail-open，不抛错）——「静默」在这里是契约，不是遗漏
// （2026-12-09 评审 #8）。
export function remindersFor(loreDir, from) {
  const source = String(from ?? '').trim();
  const prefix = source + '|';
  const state = readState(loreDir);
  const out = {};
  for (const [relation, count] of Object.entries(state.reminders)) {
    if (relation.startsWith(prefix)) out[relation] = count;
  }
  return out;
}
