// test/holiday-feed.test.js —— 节假日联网更新（lib/holiday-feed.js + server 端点 + 月度自动检查）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  holidayFeedUrls, parseHolidayYear, fetchHolidayYear, refreshHolidays, maybeAutoRefreshHolidays,
  loadHolidayMeta,
} from '../lib/holiday-feed.js';
import { loadSchedule, saveSchedule, defaultSchedule } from '../lib/schedule.js';
import { createServer } from '../server.js';

function yearBody(year, dates) {
  const days = [];
  for (const d of dates) {
    days.push({ name: '节日', date: d, isOffDay: true });
    days.push({ name: '调休', date: d, isOffDay: false });
  }
  return JSON.stringify({ year, papers: ['https://www.gov.cn/' + year], days });
}

test('parseHolidayYear：只取 isOffDay=true 的合法日期；年份/形状校验', () => {
  const ok = parseHolidayYear(yearBody(2026, ['2026-01-02', '2026-01-01']), 2026);
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.holidays, ['2026-01-01', '2026-01-02']);
  assert.deepEqual(ok.papers, ['https://www.gov.cn/2026']);
  assert.equal(parseHolidayYear('not json', 2026).ok, false);
  assert.equal(parseHolidayYear(JSON.stringify({ year: 2027, days: [] }), 2026).ok, false);
  assert.equal(parseHolidayYear(JSON.stringify({ year: 2026, days: [{ date: '2026-01-01', isOffDay: false }] }), 2026).ok, false);
});

test('fetchHolidayYear：镜像依次回退；全部失败返回结构化 errors', async () => {
  const seen = [];
  const fetchFn = async (url) => {
    seen.push(url);
    if (seen.length === 1) return { ok: false, status: 503 };
    if (seen.length === 2) return { ok: true, status: 200, text: async () => yearBody(2026, ['2026-10-01']) };
    return { ok: false, status: 500 };
  };
  const r = await fetchHolidayYear({ year: 2026, fetchFn, mirrors: ['https://m1/', 'https://m2/'] });
  assert.equal(r.ok, true);
  assert.equal(r.source, 'https://m2/2026.json');
  assert.deepEqual(r.holidays, ['2026-10-01']);
  assert.equal(seen.length, 2);
  const bad = await fetchHolidayYear({ year: 2026, fetchFn: async () => { throw new Error('boom'); }, mirrors: ['https://a/', 'https://b/'] });
  assert.equal(bad.ok, false);
  assert.equal(bad.errors.length, 2);
  assert.deepEqual(holidayFeedUrls(2026, ['https://x/']), ['https://x/2026.json']);
});

test('refreshHolidays：抓到年份替换、其它年份保留；写 schedule.json 与元数据', async () => {
  const lore = mkdtempSync(join(tmpdir(), 'lore-holiday-'));
  try {
    const s = defaultSchedule();
    s.holidays = ['2025-12-25', '2026-12-25', '2026-02-17'];
    saveSchedule(lore, s);
    const fetchFn = async (url) => {
      const y = url.includes('/2027.json') ? 2027 : 2026;
      return { ok: true, status: 200, text: async () => yearBody(y, y === 2026 ? ['2026-01-01', '2026-02-17'] : ['2027-01-01']) };
    };
    const NOW = new Date('2026-12-16T10:00:00+08:00');
    const r = await refreshHolidays({ loreDir: lore, now: NOW, fetchFn, years: [2026, 2027], mirrors: ['https://m/'] });
    assert.equal(r.ok, true);
    assert.deepEqual(r.years, [2026, 2027]);
    const after = loadSchedule(lore);
    assert.ok(after.holidays.includes('2025-12-25'), '其它年份保留');
    assert.ok(after.holidays.includes('2026-01-01') && after.holidays.includes('2027-01-01'));
    assert.equal(after.holidays.includes('2026-12-25'), false, '抓到的年份用官方数据替换');
    const meta = loadHolidayMeta(lore);
    assert.equal(meta.lastSuccessAt, NOW.toISOString());
    assert.deepEqual(meta.years, [2026, 2027]);
    assert.equal(meta.holidayCount, after.holidays.length);
  } finally { rmSync(lore, { recursive: true, force: true }); }
});

test('refreshHolidays：全部失败保留现有表并记 lastError', async () => {
  const lore = mkdtempSync(join(tmpdir(), 'lore-holiday-'));
  try {
    const s = defaultSchedule();
    s.holidays = ['2026-03-03'];
    saveSchedule(lore, s);
    const r = await refreshHolidays({ loreDir: lore, now: new Date('2026-12-16T10:00:00+08:00'), fetchFn: async () => ({ ok: false, status: 500 }), years: [2026, 2027], mirrors: ['https://m/'] });
    assert.equal(r.ok, false);
    assert.deepEqual(loadSchedule(lore).holidays, ['2026-03-03']);
    const meta = loadHolidayMeta(lore);
    assert.ok(meta && meta.lastCheckedAt && typeof meta.lastError === 'string' && meta.lastError.length > 0);
  } finally { rmSync(lore, { recursive: true, force: true }); }
});

test('maybeAutoRefreshHolidays：30 天内跳过（零网络）；超过 30 天再拉', async () => {
  const lore = mkdtempSync(join(tmpdir(), 'lore-holiday-'));
  try {
    let calls = 0;
    const fetchFn = async (url) => { calls += 1; const y = url.includes('/2027.json') ? 2027 : 2026; return { ok: true, status: 200, text: async () => yearBody(y, y === 2026 ? ['2026-01-01'] : ['2027-01-01']) }; };
    const T0 = new Date('2026-12-16T10:00:00+08:00').getTime();
    const a = await maybeAutoRefreshHolidays({ loreDir: lore, now: new Date(T0), fetchFn, years: [2026], mirrors: ['https://m/'] });
    assert.equal(a.ok, true);
    const c1 = calls;
    const b = await maybeAutoRefreshHolidays({ loreDir: lore, now: new Date(T0 + 24 * 3600 * 1000), fetchFn, years: [2026], mirrors: ['https://m/'] });
    assert.equal(b.skipped, true);
    assert.equal(calls, c1, '未超过 30 天不得打网络');
    const c = await maybeAutoRefreshHolidays({ loreDir: lore, now: new Date(T0 + 31 * 24 * 3600 * 1000), fetchFn, years: [2026], mirrors: ['https://m/'] });
    assert.equal(c.ok, true);
    assert.ok(calls > c1);
  } finally { rmSync(lore, { recursive: true, force: true }); }
});

test('server：GET/POST /api/pipeline/holidays* 走注入 fetch', async () => {
  const lore = mkdtempSync(join(tmpdir(), 'lore-holiday-'));
  let calls = 0;
  const fakeFetch = async (url) => {
    calls += 1;
    const y = url.includes('/2027.json') ? 2027 : 2026;
    return { ok: true, status: 200, text: async () => yearBody(y, y === 2026 ? ['2026-01-01'] : ['2027-01-01']) };
  };
  const srv = createServer(lore, { hostFetch: fakeFetch, now: () => Date.parse('2026-12-16T10:00:00+08:00') });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  const port = srv.address().port;
  const base = 'http://127.0.0.1:' + port;
  try {
    const g1 = await (await fetch(base + '/api/pipeline/holidays')).json();
    assert.equal(g1.ok, true);
    assert.equal(g1.meta, null);
    const bad = await fetch(base + '/api/pipeline/holidays/refresh', { method: 'GET' });
    assert.equal(bad.status, 405);
    const rr = await (await fetch(base + '/api/pipeline/holidays/refresh', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
    })).json();
    assert.equal(rr.ok, true);
    assert.ok(rr.holidays.includes('2026-01-01'));
    assert.ok(calls >= 1);
    const g2 = await (await fetch(base + '/api/pipeline/holidays')).json();
    assert.equal(g2.meta.lastSuccessAt, '2026-12-16T02:00:00.000Z');
    const sched = loadSchedule(lore);
    assert.ok(sched.holidays.includes('2026-01-01'));
  } finally {
    await new Promise(r => srv.close(r));
    rmSync(lore, { recursive: true, force: true });
  }
});
