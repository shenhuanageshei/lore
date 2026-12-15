// lib/schedule.js —— 生成流水线的峰谷时段 / 节假日 / 批次预算配置（纯函数 + 原子读写）。
// 设计：docs/superpowers/specs/2026-12-15-lore-generation-pipeline-design.md §2.1。
//
// 规则（全部按 Asia/Shanghai = UTC+8 本地日历日，无夏令时）：
//   1. 周六、周日全天闲时（含调休补班的周六/周日，按设计按官方字面不特殊处理）。
//   2. holidays 表中的日期全天闲时。
//   3. 其余日期：peak 任一段 [start, end) 内为峰时，否则闲时。
// 本版只支持同日时间段（start < end），只支持时区 'Asia/Shanghai'。
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readSyncConfig } from './syncstate.js';

export const SCHEDULE_VERSION = 1;
export const SCHEDULE_TIMEZONE = 'Asia/Shanghai';
export const SHANGHAI_OFFSET_MS = 8 * 60 * 60 * 1000;
export const SCHEDULE_FILE = 'schedule.json';

export const DEFAULT_PEAK_DSH = Object.freeze([
  Object.freeze({ days: Object.freeze([1, 2, 3, 4, 5]), start: '09:00', end: '12:00' }),
  Object.freeze({ days: Object.freeze([1, 2, 3, 4, 5]), start: '14:00', end: '18:00' }),
]);
export const DEFAULT_BATCH = Object.freeze({ pages: 5, maxCalls: 12, consecutiveFailures: 2, dailyCap: 60 });

// 国务院办公厅 2026 / 2027 年放假日期（设计 §2.1 核对过的原文，展开成完整 YYYY-MM-DD 数组）。
// 2026：元旦 01-01..03；春节 02-15..23；清明 04-04..06；劳动节 05-01..05；端午 06-19..21；
//       中秋 09-25..27；国庆 10-01..07。
// 2027：元旦 01-01..03；春节 02-05..13；清明 04-03..05；劳动节 05-01..05；端午 06-09；
//       中秋 09-15；国庆 10-01..07。
function expandMonthRanges(specs) {
  const out = [];
  for (const [year, month, startDay, endDay] of specs) {
    for (let d = startDay; d <= endDay; d += 1) {
      out.push(year + '-' + String(month).padStart(2, '0') + '-' + String(d).padStart(2, '0'));
    }
  }
  return out;
}
export const DEFAULT_CN_HOLIDAYS = Object.freeze(expandMonthRanges([
  // 2026
  [2026, 1, 1, 3], [2026, 2, 15, 23], [2026, 4, 4, 6], [2026, 5, 1, 5],
  [2026, 6, 19, 21], [2026, 9, 25, 27], [2026, 10, 1, 7],
  // 2027
  [2027, 1, 1, 3], [2027, 2, 5, 13], [2027, 4, 3, 5], [2027, 5, 1, 5],
  [2027, 6, 9, 9], [2027, 9, 15, 15], [2027, 10, 1, 7],
]));

const pad2 = n => String(n).padStart(2, '0');
const isPlainObject = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const clonePeak = seg => ({ days: [...seg.days], start: seg.start, end: seg.end });

export function schedulePath(loreDir) {
  return join(String(loreDir), '.state', SCHEDULE_FILE);
}

// t-95 #7：写手名解析的唯一实现（pipeline.currentWriterName / runner.autoWriterName 共用）。
// 口径：.state/sync.json 的 writer 优先；其次 config.backend（显式传入或 sync.json 读出的）；缺省 dsh。
export function resolveWriterName(stateDir, config = undefined) {
  try {
    const raw = JSON.parse(readFileSync(join(String(stateDir), 'sync.json'), 'utf8'));
    if (raw && (raw.writer === 'mcode' || raw.writer === 'dsh')) return raw.writer;
  } catch { /* ignore */ }
  let cfg = config;
  if (cfg === undefined) {
    try { cfg = readSyncConfig(String(stateDir)); } catch { cfg = null; }
  }
  if (cfg && (cfg.backend === 'mcode' || cfg.backend === 'dsh')) return cfg.backend;
  return 'dsh';
}

export function defaultPeakFor(writer) {
  return writer === 'dsh' ? DEFAULT_PEAK_DSH.map(clonePeak) : [];
}

export function defaultSchedule() {
  return {
    version: SCHEDULE_VERSION,
    writers: {
      dsh: { peak: defaultPeakFor('dsh'), timezone: SCHEDULE_TIMEZONE },
      mcode: { peak: defaultPeakFor('mcode'), timezone: SCHEDULE_TIMEZONE },
    },
    holidays: [...DEFAULT_CN_HOLIDAYS],
    batch: { ...DEFAULT_BATCH },
  };
}

export function parseHHMM(value) {
  if (typeof value !== 'string') return null;
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(value.trim());
  if (!m) return null;
  return Number(m[1]) * 60 + Number(m[2]);
}

export function isValidDateString(value) {
  if (typeof value !== 'string') return false;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!m) return false;
  const y = Number(m[1]); const mo = Number(m[2]); const d = Number(m[3]);
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d;
}

function toDate(now) {
  if (now instanceof Date) return new Date(now.getTime());
  if (typeof now === 'number') return new Date(now);
  if (typeof now === 'string') { const d = new Date(now); if (!Number.isNaN(d.getTime())) return d; }
  return new Date();
}

function shanghaiParts(now) {
  const d = toDate(now);
  const shifted = new Date(d.getTime() + SHANGHAI_OFFSET_MS);
  const y = shifted.getUTCFullYear();
  const mo = shifted.getUTCMonth() + 1;
  const da = shifted.getUTCDate();
  const weekday = shifted.getUTCDay() === 0 ? 7 : shifted.getUTCDay(); // 1=周一 .. 7=周日
  return {
    year: y, month: mo, day: da, weekday,
    minutes: shifted.getUTCHours() * 60 + shifted.getUTCMinutes(),
    dateStr: y + '-' + pad2(mo) + '-' + pad2(da),
  };
}

export function shanghaiDateString(now = new Date()) {
  return shanghaiParts(now).dateStr;
}

// 从完整配置解析出某个写手的有效时段视图；缺字段回落到该写手默认模板。
export function resolveSchedule(config, writer = 'dsh') {
  const name = writer === 'mcode' ? 'mcode' : (writer === 'dsh' ? 'dsh' : (writer || 'dsh'));
  const cfg = isPlainObject(config) ? config : {};
  const rawWriters = isPlainObject(cfg.writers) ? cfg.writers : null;
  const rawWriter = rawWriters && isPlainObject(rawWriters[name]) ? rawWriters[name] : null;
  const legacy = !rawWriters && (Array.isArray(cfg.peak) || typeof cfg.timezone === 'string') ? cfg : null;
  const source = rawWriter ?? legacy;
  let peak = defaultPeakFor(name);
  if (source && Array.isArray(source.peak)) {
    const cleaned = [];
    for (const seg of source.peak) {
      if (!isPlainObject(seg)) continue;
      const days = Array.isArray(seg.days) ? [...new Set(seg.days.filter(d => Number.isInteger(d) && d >= 1 && d <= 7))].sort((a, b) => a - b) : null;
      if (!days || !days.length) continue;
      if (parseHHMM(seg.start) === null || parseHHMM(seg.end) === null) continue;
      if (parseHHMM(seg.start) >= parseHHMM(seg.end)) continue;
      cleaned.push({ days, start: seg.start.trim(), end: seg.end.trim() });
    }
    peak = cleaned;
  }
  // t-95 #7：非法/未知时区归一为默认 Asia/Shanghai（PUT 校验入口仍然 400 拒绝，不静默放行配置写入）。
  const timezone = source && source.timezone === SCHEDULE_TIMEZONE ? source.timezone : SCHEDULE_TIMEZONE;
  let holidays = Array.isArray(cfg.holidays) ? cfg.holidays.filter(isValidDateString) : [...DEFAULT_CN_HOLIDAYS];
  return { writer: name, peak, timezone, holidays };
}

// isOffPeak(now, schedule)：schedule 可以是 resolveSchedule 的返回（含 peak/timezone/holidays），
// 也可以是完整 schedule.json 配置（此时按 writer 缺省 dsh 解析）。
export function isOffPeak(now, schedule = null) {
  let sch = schedule;
  if (!isPlainObject(sch)) sch = resolveSchedule(null, 'dsh');
  else if (!Array.isArray(sch.peak)) sch = resolveSchedule(sch, sch.writer ?? 'dsh');
  if (sch.timezone !== SCHEDULE_TIMEZONE) {
    throw new Error('lore: schedule timezone only supports ' + SCHEDULE_TIMEZONE + ' (got ' + String(sch.timezone) + ')');
  }
  const p = shanghaiParts(now);
  // 周六(6) / 周日(7) 全天闲时（含调休补班周六/周日）。
  if (p.weekday === 6 || p.weekday === 7) return true;
  const holidays = Array.isArray(sch.holidays) ? sch.holidays : [];
  if (holidays.includes(p.dateStr)) return true;
  for (const seg of Array.isArray(sch.peak) ? sch.peak : []) {
    if (!isPlainObject(seg) || !Array.isArray(seg.days) || !seg.days.includes(p.weekday)) continue;
    const start = parseHHMM(seg.start); const end = parseHHMM(seg.end);
    if (start === null || end === null || start >= end) continue;
    if (p.minutes >= start && p.minutes < end) return false;
  }
  return true;
}

// nextOffPeakAt(now, schedule, { horizonMinutes })：下一个闲时起点。
// 当前已闲时返回 now 本身；峰时返回最近的闲时边界（Date）；扫描窗口内找不到闲时返回 null（绝不返回仍是峰时的 Date）。
export function nextOffPeakAt(now, schedule = null, { horizonMinutes = 8 * 24 * 60 } = {}) {
  const base = toDate(now);
  if (isOffPeak(base, schedule)) return new Date(base.getTime());
  // 峰段边界精确到分钟：从下一分钟整点起逐分钟找第一个闲时点（最多扫 8 天）。
  let t = Math.floor(base.getTime() / 60000) * 60000 + 60000;
  const limit = Number.isFinite(horizonMinutes) && horizonMinutes > 0 ? Math.floor(horizonMinutes) : 0;
  for (let i = 0; i < limit; i += 1) {
    const d = new Date(t);
    if (isOffPeak(d, schedule)) return d;
    t += 60000;
  }
  return null;
}

function mergeLoaded(raw) {
  const base = defaultSchedule();
  if (!isPlainObject(raw)) return base;
  const writers = {
    dsh: { ...base.writers.dsh, peak: base.writers.dsh.peak.map(clonePeak) },
    mcode: { ...base.writers.mcode, peak: base.writers.mcode.peak.map(clonePeak) },
  };
  if (isPlainObject(raw.writers)) {
    for (const name of ['dsh', 'mcode']) {
      const w = raw.writers[name];
      if (!isPlainObject(w)) continue;
      if (Array.isArray(w.peak)) {
        const cleaned = [];
        for (const seg of w.peak) {
          if (!isPlainObject(seg)) continue;
          const days = Array.isArray(seg.days) ? [...new Set(seg.days.filter(d => Number.isInteger(d) && d >= 1 && d <= 7))].sort((a, b) => a - b) : [];
          if (!days.length || parseHHMM(seg.start) === null || parseHHMM(seg.end) === null || parseHHMM(seg.start) >= parseHHMM(seg.end)) continue;
          cleaned.push({ days, start: seg.start.trim(), end: seg.end.trim() });
        }
        writers[name].peak = cleaned;
      }
      if (typeof w.timezone === 'string' && w.timezone === SCHEDULE_TIMEZONE) writers[name].timezone = w.timezone;
    }
  }
  const holidays = Array.isArray(raw.holidays) ? raw.holidays.filter(isValidDateString) : base.holidays;
  const batch = { ...base.batch };
  if (isPlainObject(raw.batch)) {
    const b = raw.batch;
    if (Number.isInteger(b.pages) && b.pages >= 1) batch.pages = b.pages;
    if (Number.isInteger(b.maxCalls) && b.maxCalls >= 1) batch.maxCalls = b.maxCalls;
    if (Number.isInteger(b.consecutiveFailures) && b.consecutiveFailures >= 1) batch.consecutiveFailures = b.consecutiveFailures;
    if (Number.isInteger(b.dailyCap) && b.dailyCap >= 0) batch.dailyCap = b.dailyCap;
  }
  return { version: SCHEDULE_VERSION, writers, holidays, batch };
}

// loadSchedule：缺文件 / 缺字段 / 坏 JSON → 默认值（绝不因坏配置让服务起不来）。
export function loadSchedule(loreDir) {
  const p = schedulePath(loreDir);
  if (!existsSync(p)) return defaultSchedule();
  try { return mergeLoaded(JSON.parse(readFileSync(p, 'utf8'))); }
  catch { return defaultSchedule(); }
}

// validateSchedule(input, { base }) → { ok, errors, value }；中文人话错误逐条列出。
// base 缺省 = 默认配置；PUT 部分更新时以当前磁盘配置为 base 合并。
export function validateSchedule(input, { base = null } = {}) {
  const errors = [];
  const next = mergeLoaded(base ? mergeLoaded(base) : defaultSchedule());
  if (input === null || input === undefined) return { ok: true, errors: [], value: next };
  if (!isPlainObject(input)) {
    return { ok: false, errors: ['schedule 必须是一个 JSON 对象'], value: null };
  }
  const checkTz = (tz, where) => {
    if (tz !== SCHEDULE_TIMEZONE) {
      errors.push(where + ' 的时区只支持 ' + SCHEDULE_TIMEZONE + '（收到 ' + JSON.stringify(tz) + '，不支持其它时区，不会静默按北京时间处理）');
      return false;
    }
    return true;
  };
  if ('timezone' in input) {
    if (checkTz(input.timezone, 'schedule')) {
      next.writers.dsh.timezone = input.timezone;
      next.writers.mcode.timezone = input.timezone;
    }
  }
  if ('writers' in input) {
    if (!isPlainObject(input.writers)) errors.push('writers 必须是一个对象（含 dsh / mcode）');
    else {
      for (const name of Object.keys(input.writers)) {
        if (name !== 'dsh' && name !== 'mcode') { errors.push('不支持的写手 "' + name + '"（只支持 dsh / mcode）'); continue; }
        const w = input.writers[name];
        if (!isPlainObject(w)) { errors.push('writers.' + name + ' 必须是一个对象'); continue; }
        if ('timezone' in w) {
          if (checkTz(w.timezone, 'writers.' + name)) next.writers[name].timezone = w.timezone;
        }
        if ('peak' in w) {
          if (!Array.isArray(w.peak)) { errors.push('writers.' + name + '.peak 必须是数组'); continue; }
          const segments = [];
          w.peak.forEach((seg, i) => {
            const where = 'writers.' + name + '.peak[' + i + ']';
            if (!isPlainObject(seg)) { errors.push(where + ' 必须是对象 { days, start, end }'); return; }
            let daysOk = true;
            if (!Array.isArray(seg.days) || seg.days.length === 0) {
              errors.push(where + '.days 必须是非空的 1..7 整数数组（1=周一 … 7=周日）'); daysOk = false;
            } else {
              for (const d of seg.days) {
                if (!Number.isInteger(d) || d < 1 || d > 7) { errors.push(where + '.days 含非法星期 ' + JSON.stringify(d) + '（必须是 1..7 的整数）'); daysOk = false; break; }
              }
            }
            const sMin = parseHHMM(seg.start); const eMin = parseHHMM(seg.end);
            let timeOk = true;
            if (sMin === null || eMin === null) { errors.push(where + ' 的 start/end 必须是 HH:MM（例如 09:00）'); timeOk = false; }
            else if (sMin >= eMin) { errors.push(where + ' 的 start 必须早于 end（收到 ' + seg.start + '–' + seg.end + '；本版不支持跨夜时段）'); timeOk = false; }
            if (daysOk && timeOk) {
              const days = [...new Set(seg.days)].sort((a, b) => a - b);
              segments.push({ days, start: seg.start.trim(), end: seg.end.trim() });
            }
          });
          next.writers[name].peak = segments;
        }
      }
    }
  }
  if ('holidays' in input) {
    if (!Array.isArray(input.holidays)) errors.push('holidays 必须是日期字符串数组（YYYY-MM-DD）');
    else {
      const seen = new Set(); const list = [];
      input.holidays.forEach((h, i) => {
        if (!isValidDateString(h)) { errors.push('holidays[' + i + '] 不是合法日期：' + JSON.stringify(h) + '（应为 YYYY-MM-DD 的真实日历日期）'); return; }
        if (!seen.has(h)) { seen.add(h); list.push(h); }
      });
      next.holidays = list;
    }
  }
  if ('batch' in input) {
    if (!isPlainObject(input.batch)) errors.push('batch 必须是一个对象');
    else {
      const b = input.batch;
      const intField = (key, min) => {
        if (!(key in b)) return;
        if (!Number.isInteger(b[key]) || b[key] < min) { errors.push('batch.' + key + ' 必须是 ≥' + min + ' 的整数（收到 ' + JSON.stringify(b[key]) + '）'); return; }
        next.batch[key] = b[key];
      };
      intField('pages', 1);
      intField('maxCalls', 1);
      intField('consecutiveFailures', 1);
      intField('dailyCap', 0);
    }
  }
  next.version = SCHEDULE_VERSION;
  return errors.length ? { ok: false, errors, value: null } : { ok: true, errors: [], value: next };
}

// saveSchedule：原子写 .lore/.state/schedule.json（同目录 tmp + rename）。
export function saveSchedule(loreDir, schedule) {
  const checked = validateSchedule(schedule);
  if (!checked.ok) {
    const err = new Error('lore: invalid schedule: ' + checked.errors.join('；'));
    err.errors = checked.errors;
    throw err;
  }
  const target = schedulePath(loreDir);
  const dir = join(String(loreDir), '.state');
  mkdirSync(dir, { recursive: true });
  const tmp = target + '.tmp-' + process.pid + '-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8);
  try {
    writeFileSync(tmp, JSON.stringify(checked.value, null, 2) + '\n');
    renameSync(tmp, target);
  } catch (e) {
    try { rmSync(tmp, { force: true }); } catch { /* 清理失败不掩盖原错误 */ }
    throw e;
  }
  return checked.value;
}
