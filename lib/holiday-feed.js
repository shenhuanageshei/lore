// lib/holiday-feed.js —— 中国法定节假日：从免费开源数据源 holiday-cn 拉取（手动按钮 + 每月自动检查一次）
//
// 数据源：https://github.com/NateScarlet/holiday-cn
//   · 每日自动抓取国务院办公厅《部分节假日安排的通知》生成按年 JSON（{year}.json）
//   · days: [{ name, date, isOffDay }]；papers: 官方公告 URL 列表
//   · 免费、无需 key；多个 CDN 镜像（fastly.jsdelivr / gcore.jsdelivr / raw.githubusercontent）
// 口径：只取 isOffDay === true 的日期（放假）；调休上班日（isOffDay:false，多在周末）不进表——
//   周末本来就是闲时（与 lib/schedule.js 的判定一致），进表反而会把周末误标。
// 成本与容错：手动刷新失败保留现有表；月度自动检查失败静默保留旧表（元数据记 lastCheckedAt 防抖，
//   30 天内不重复打网络）。元数据单独存 .lore/.state/holidays-feed.json，不进 schedule.json。
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { loadSchedule, saveSchedule, isValidDateString, shanghaiDateString } from './schedule.js';

export const HOLIDAY_FEED_SOURCE = 'NateScarlet/holiday-cn';
export const HOLIDAY_FEED_MIRRORS = Object.freeze([
  'https://fastly.jsdelivr.net/gh/NateScarlet/holiday-cn@master/',
  'https://gcore.jsdelivr.net/gh/NateScarlet/holiday-cn@master/',
  'https://raw.githubusercontent.com/NateScarlet/holiday-cn/master/',
]);
export const HOLIDAY_FEED_TIMEOUT_MS = 8000;
export const HOLIDAY_FEED_AUTO_INTERVAL_MS = 30 * 24 * 60 * 60 * 1000;
export const HOLIDAY_META_FILE = 'holidays-feed.json';

function isPlainObject(v) { return v !== null && typeof v === 'object' && !Array.isArray(v); }

export function holidayMetaPath(loreDir) {
  return join(String(loreDir), '.state', HOLIDAY_META_FILE);
}

// loadHolidayMeta：缺文件 / 坏 JSON → null（不抛出）。
export function loadHolidayMeta(loreDir) {
  const p = holidayMetaPath(loreDir);
  if (!existsSync(p)) return null;
  try {
    const raw = JSON.parse(readFileSync(p, 'utf8'));
    return isPlainObject(raw) ? raw : null;
  } catch { return null; }
}

export function saveHolidayMeta(loreDir, meta) {
  const p = holidayMetaPath(loreDir);
  mkdirSync(dirname(p), { recursive: true });
  const tmp = p + '.tmp-' + process.pid + '-' + Date.now();
  try {
    writeFileSync(tmp, JSON.stringify(meta, null, 2) + '\n');
    renameSync(tmp, p);
  } catch (e) {
    try { rmSync(tmp, { force: true }); } catch { /* 已不存在 */ }
    throw e;
  }
  return p;
}

// 某年的所有镜像 URL（镜像按顺序尝试；末尾自动补斜杠）。
export function holidayFeedUrls(year, mirrors = HOLIDAY_FEED_MIRRORS) {
  const y = String(year);
  return mirrors.map(m => String(m).replace(/\/?$/, '/') + encodeURIComponent(y) + '.json');
}

// 解析单年 JSON：返回 { ok, year, holidays:[YYYY-MM-DD...], papers, errors }。
export function parseHolidayYear(text, year) {
  let raw;
  try { raw = JSON.parse(String(text)); } catch { return { ok: false, errors: ['返回内容不是合法 JSON'] }; }
  if (!isPlainObject(raw)) return { ok: false, errors: ['返回内容不是对象'] };
  if (Number(raw.year) !== Number(year)) {
    return { ok: false, errors: ['年份不符：期望 ' + year + '，收到 ' + JSON.stringify(raw.year)] };
  }
  if (!Array.isArray(raw.days)) return { ok: false, errors: ['缺少 days 数组'] };
  const holidays = new Set();
  for (const d of raw.days) {
    if (!isPlainObject(d)) continue;
    if (d.isOffDay === true && isValidDateString(d.date)) holidays.add(d.date);
  }
  if (!holidays.size) return { ok: false, errors: ['没有可用的放假日期（isOffDay=true 的合法日期为 0 条）'] };
  const papers = Array.isArray(raw.papers)
    ? raw.papers.filter(p => typeof p === 'string' && p.trim() !== '').map(p => p.trim())
    : [];
  return { ok: true, year: Number(year), holidays: [...holidays].sort(), papers, errors: [] };
}

function shortErr(e) { return String(e && e.message ? e.message : e || '未知错误').replace(/\s+/g, ' ').slice(0, 160); }

// 抓取某一年的节假日（顺序尝试镜像，逐个限时；全部失败返回 {ok:false, errors}，不抛）。
export async function fetchHolidayYear({ year, fetchFn = fetch, timeoutMs = HOLIDAY_FEED_TIMEOUT_MS, mirrors = HOLIDAY_FEED_MIRRORS } = {}) {
  const urls = holidayFeedUrls(year, mirrors);
  const errors = [];
  for (const url of urls) {
    const ac = new AbortController();
    const timer = setTimeout(() => { try { ac.abort(); } catch { /* 已中止 */ } }, Math.max(1, Number(timeoutMs) || HOLIDAY_FEED_TIMEOUT_MS));
    if (timer && typeof timer.unref === 'function') timer.unref();
    try {
      const res = await fetchFn(url, { signal: ac.signal, headers: { accept: 'application/json' }, cache: 'no-store' });
      if (!res || !res.ok) { errors.push(url + ' → HTTP ' + (res ? res.status : '无响应')); continue; }
      const text = typeof res.text === 'function' ? await res.text() : '';
      const parsed = parseHolidayYear(text, year);
      if (!parsed.ok) { errors.push(url + ' → ' + parsed.errors.join('；')); continue; }
      return { ok: true, year: Number(year), holidays: parsed.holidays, papers: parsed.papers, source: url, errors: [] };
    } catch (e) {
      errors.push(url + ' → ' + shortErr(e));
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
  return { ok: false, year: Number(year), holidays: [], papers: [], errors };
}

// 合并：拿到成功的年份集合后，把这些年份的旧日期整体换新（其余年份与用户手工改动保留），再 saveSchedule。
export async function refreshHolidays({ loreDir, now = new Date(), fetchFn = fetch, timeoutMs = HOLIDAY_FEED_TIMEOUT_MS, years = null, mirrors = HOLIDAY_FEED_MIRRORS } = {}) {
  const at = now instanceof Date ? now : new Date(now);
  const valid = !Number.isNaN(at.getTime());
  const clock = valid ? at : new Date();
  const currentYear = Number(shanghaiDateString(clock).slice(0, 4));
  const want = Array.isArray(years) && years.length ? years.map(Number).filter(y => Number.isInteger(y) && y > 2000) : [currentYear, currentYear + 1];
  const results = [];
  for (const y of want) results.push(await fetchHolidayYear({ year: y, fetchFn, timeoutMs, mirrors }));
  const okResults = results.filter(r => r.ok);
  const stamp = clock.toISOString();
  if (!okResults.length) {
    const errors = results.flatMap(r => r.errors || []);
    const meta = Object.assign({}, loadHolidayMeta(loreDir) || {}, { lastCheckedAt: stamp, lastError: errors.slice(0, 6).join('；') });
    try { saveHolidayMeta(loreDir, meta); } catch { /* 元数据写失败不掩盖主结果 */ }
    return { ok: false, message: '节假日联网更新失败（保留现有表）：' + (errors[0] || '没有可用数据源'), errors };
  }
  const schedule = loadSchedule(loreDir);
  const fetchedYears = new Set(okResults.map(r => String(r.year)));
  const set = new Set(Array.isArray(schedule.holidays) ? schedule.holidays : []);
  for (const h of [...set]) if (fetchedYears.has(String(h).slice(0, 4))) set.delete(h);
  for (const r of okResults) for (const h of r.holidays) set.add(h);
  const holidays = [...set].sort();
  try { saveSchedule(loreDir, Object.assign({}, schedule, { holidays })); }
  catch (e) { return { ok: false, message: '节假日已抓到，但写回 schedule.json 失败：' + shortErr(e) }; }
  const papers = [...new Set(okResults.flatMap(r => r.papers || []))];
  const meta = {
    lastCheckedAt: stamp,
    lastSuccessAt: stamp,
    years: okResults.map(r => r.year).sort(),
    sources: [...new Set(okResults.map(r => r.source))],
    papers,
    holidayCount: holidays.length,
  };
  try { saveHolidayMeta(loreDir, meta); } catch { /* 元数据写失败不掩盖主结果 */ }
  const fetchedCount = okResults.reduce((n, r) => n + r.holidays.length, 0);
  const failed = results.filter(r => !r.ok).map(r => r.year);
  return {
    ok: true,
    holidays, total: holidays.length, years: meta.years, papers, sources: meta.sources,
    lastSuccessAt: stamp,
    message: '已更新：抓到 ' + meta.years.join('、') + ' 年共 ' + fetchedCount + ' 个法定节假日（来源 holiday-cn）'
      + (failed.length ? '；' + failed.join('、') + ' 年暂未抓到（保留旧表）' : ''),
  };
}

// 月度自动检查：距上次检查不足 intervalMs → 直接跳过（零网络）；否则尝试刷新（失败静默返回）。
export async function maybeAutoRefreshHolidays({ loreDir, now = new Date(), fetchFn = fetch, timeoutMs = HOLIDAY_FEED_TIMEOUT_MS, intervalMs = HOLIDAY_FEED_AUTO_INTERVAL_MS, years = null, mirrors = HOLIDAY_FEED_MIRRORS } = {}) {
  const at = now instanceof Date ? now : new Date(now);
  const clock = Number.isNaN(at.getTime()) ? new Date() : at;
  const meta = loadHolidayMeta(loreDir);
  const last = meta && typeof meta.lastCheckedAt === 'string' ? Date.parse(meta.lastCheckedAt) : NaN;
  if (Number.isFinite(last) && (clock.getTime() - last) < intervalMs) return { ok: true, skipped: true, reason: 'fresh', meta };
  try {
    return await refreshHolidays({ loreDir, now: clock, fetchFn, timeoutMs, years, mirrors });
  } catch (e) {
    return { ok: false, message: '自动检查节假日失败（保留现有表）：' + shortErr(e) };
  }
}
