// test/schedule.test.js —— 峰谷时段纯函数 + 配置校验 / 原子持久化（设计 §4.1）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  DEFAULT_CN_HOLIDAYS, DEFAULT_BATCH, SCHEDULE_TIMEZONE,
  defaultSchedule, resolveSchedule, isOffPeak, nextOffPeakAt,
  validateSchedule, loadSchedule, saveSchedule, schedulePath, shanghaiDateString,
  resolveWriterName,
} from '../lib/schedule.js';

const at = (s) => new Date(s);
const dsh = () => resolveSchedule(defaultSchedule(), 'dsh');
const mcode = () => resolveSchedule(defaultSchedule(), 'mcode');

test('DEFAULT_CN_HOLIDAYS：2026/2027 完整展开（62 天），覆盖设计列出的每一段', () => {
  assert.equal(DEFAULT_CN_HOLIDAYS.length, 62);
  const set = new Set(DEFAULT_CN_HOLIDAYS);
  for (const d of ['2026-01-01', '2026-01-03', '2026-02-15', '2026-02-23', '2026-04-04', '2026-04-06', '2026-05-01', '2026-05-05', '2026-06-19', '2026-06-21', '2026-09-25', '2026-09-27', '2026-10-01', '2026-10-07']) {
    assert.equal(set.has(d), true, '2026 应含 ' + d);
  }
  for (const d of ['2027-01-01', '2027-01-03', '2027-02-05', '2027-02-13', '2027-04-03', '2027-04-05', '2027-05-01', '2027-05-05', '2027-06-09', '2027-09-15', '2027-10-01', '2027-10-07']) {
    assert.equal(set.has(d), true, '2027 应含 ' + d);
  }
  for (const d of ['2026-01-04', '2026-02-14', '2026-02-24', '2026-10-08', '2027-02-14', '2027-06-10', '2027-09-16']) {
    assert.equal(set.has(d), false, '不应含 ' + d);
  }
});

test('dsh 默认模板：周一 2026-12-14 六个边界（09:00/11:59:59 峰，12:00/14:00/17:59:59 峰/18:00 闲）', () => {
  const s = dsh();
  assert.equal(s.timezone, SCHEDULE_TIMEZONE);
  assert.equal(isOffPeak(at('2026-12-14T09:00:00+08:00'), s), false);
  assert.equal(isOffPeak(at('2026-12-14T11:59:59+08:00'), s), false);
  assert.equal(isOffPeak(at('2026-12-14T12:00:00+08:00'), s), true);
  assert.equal(isOffPeak(at('2026-12-14T14:00:00+08:00'), s), false);
  assert.equal(isOffPeak(at('2026-12-14T17:59:59+08:00'), s), false);
  assert.equal(isOffPeak(at('2026-12-14T18:00:00+08:00'), s), true);
  assert.equal(isOffPeak(at('2026-12-14T08:59:59+08:00'), s), true);
  assert.equal(isOffPeak(at('2026-12-14T13:00:00+08:00'), s), true);
});

test('周末一律闲时：周六 2026-12-19 / 周日 2026-12-20，含调休补班周六 2026-02-28', () => {
  const s = dsh();
  assert.equal(isOffPeak(at('2026-12-19T10:00:00+08:00'), s), true);
  assert.equal(isOffPeak(at('2026-12-20T15:00:00+08:00'), s), true);
  assert.equal(isOffPeak(at('2026-02-28T10:00:00+08:00'), s), true);
  // 周日被配置成高峰段也不改变「周末一律闲时」
  const custom = resolveSchedule({ writers: { dsh: { peak: [{ days: [6, 7], start: '09:00', end: '18:00' }], timezone: 'Asia/Shanghai' } } }, 'dsh');
  assert.equal(isOffPeak(at('2026-12-19T10:00:00+08:00'), custom), true);
});

test('法定节假日全天闲时：2026-10-01 国庆、2026-02-17 春节；节后工作日恢复判峰', () => {
  const s = dsh();
  assert.equal(isOffPeak(at('2026-10-01T10:00:00+08:00'), s), true);
  assert.equal(isOffPeak(at('2026-10-01T15:00:00+08:00'), s), true);
  assert.equal(isOffPeak(at('2026-02-17T10:00:00+08:00'), s), true);
  assert.equal(isOffPeak(at('2027-06-09T10:00:00+08:00'), s), true);
  assert.equal(isOffPeak(at('2026-10-08T10:00:00+08:00'), s), false);
});

test('mcode 默认无峰：任意工作日时间全天闲时；可被配置改出峰段', () => {
  assert.equal(isOffPeak(at('2026-12-14T10:00:00+08:00'), mcode()), true);
  assert.equal(isOffPeak(at('2026-12-14T15:00:00+08:00'), mcode()), true);
  assert.equal(isOffPeak(at('2026-12-14T10:00:00+08:00'), defaultSchedule()), false, '直接传完整配置按 dsh 解析');
  const custom = resolveSchedule({ writers: { mcode: { peak: [{ days: [1], start: '09:00', end: '10:00' }], timezone: 'Asia/Shanghai' } } }, 'mcode');
  assert.equal(isOffPeak(at('2026-12-14T09:30:00+08:00'), custom), false);
  assert.equal(isOffPeak(at('2026-12-14T10:00:00+08:00'), custom), true);
});

test('nextOffPeakAt：周一 10:00 → 当日 12:00；周一 16:00 → 18:00；周五 17:00 → 当日 18:00', () => {
  const s = dsh();
  assert.equal(nextOffPeakAt(at('2026-12-14T10:00:00+08:00'), s).toISOString(), at('2026-12-14T12:00:00+08:00').toISOString());
  assert.equal(nextOffPeakAt(at('2026-12-14T16:00:00+08:00'), s).toISOString(), at('2026-12-14T18:00:00+08:00').toISOString());
  assert.equal(nextOffPeakAt(at('2026-12-18T17:00:00+08:00'), s).toISOString(), at('2026-12-18T18:00:00+08:00').toISOString());
  // 已闲时返回 now 本身；周五 18:00 之后即闲时
  assert.equal(nextOffPeakAt(at('2026-12-14T12:30:00+08:00'), s).getTime(), at('2026-12-14T12:30:00+08:00').getTime());
  // 跨到下一个工作日：周一 08:00 闲时返回 now；周二 08:00 也是闲时
  assert.equal(nextOffPeakAt(at('2026-12-14T08:00:00+08:00'), s).getTime(), at('2026-12-14T08:00:00+08:00').getTime());
});

test('改写配置（峰段 / 节假日）后判定变化', () => {
  const cfg = defaultSchedule();
  cfg.writers.dsh.peak = [{ days: [1, 2, 3, 4, 5], start: '10:00', end: '11:00' }];
  cfg.holidays = ['2026-12-15'];
  const s = resolveSchedule(cfg, 'dsh');
  assert.equal(isOffPeak(at('2026-12-14T09:30:00+08:00'), s), true, '改峰段后 09:30 变闲时');
  assert.equal(isOffPeak(at('2026-12-14T10:30:00+08:00'), s), false);
  assert.equal(isOffPeak(at('2026-12-15T10:30:00+08:00'), s), true, '新增节假日 12-15 全天闲时');
  cfg.holidays = [];
  assert.equal(isOffPeak(at('2026-10-01T10:30:00+08:00'), resolveSchedule(cfg, 'dsh')), false, '删掉节假日后 10-01 周四落回峰段 [10:00,11:00)');
  assert.equal(isOffPeak(at('2026-10-01T09:30:00+08:00'), resolveSchedule(cfg, 'dsh')), true, '峰段之外仍闲时');
});

test('validateSchedule：合法输入通过并规范化；timezone / start>=end / 坏日期 / days / batch 逐条人话报错', () => {
  const base = defaultSchedule();
  const good = validateSchedule({
    version: 1,
    writers: { dsh: { peak: [{ days: [1, 3, 5], start: '08:30', end: '10:00' }], timezone: 'Asia/Shanghai' }, mcode: { peak: [], timezone: 'Asia/Shanghai' } },
    holidays: ['2026-12-25', '2026-12-25'],
    batch: { pages: 3, maxCalls: 8, consecutiveFailures: 1, dailyCap: 0 },
  }, { base });
  assert.equal(good.ok, true);
  assert.deepEqual(good.errors, []);
  assert.deepEqual(good.value.writers.dsh.peak[0], { days: [1, 3, 5], start: '08:30', end: '10:00' });
  assert.deepEqual(good.value.holidays, ['2026-12-25']);
  assert.equal(good.value.batch.dailyCap, 0);
  assert.equal(good.value.batch.pages, 3);

  const bad = validateSchedule({
    writers: { dsh: { timezone: 'UTC', peak: [{ days: [1, 9], start: '12:00', end: '09:00' }, { days: [], start: '9:00', end: '10:00' }] } },
    holidays: ['2026-02-30', '2026-13-01', 'not-a-date'],
    batch: { pages: 0, maxCalls: 1.5, consecutiveFailures: -1, dailyCap: -2 },
  }, { base });
  assert.equal(bad.ok, false);
  const all = bad.errors.join('\n');
  assert.match(all, /时区只支持 Asia\/Shanghai/);
  assert.match(all, /days 含非法星期 9/);
  assert.match(all, /start 必须早于 end/);
  assert.match(all, /days 必须是非空的 1\.\.7 整数数组/);
  assert.match(all, /start\/end 必须是 HH:MM/);
  assert.match(all, /holidays\[0\] 不是合法日期/);
  assert.match(all, /holidays\[1\] 不是合法日期/);
  assert.match(all, /holidays\[2\] 不是合法日期/);
  assert.match(all, /batch\.pages 必须是 ≥1 的整数/);
  assert.match(all, /batch\.maxCalls 必须是 ≥1 的整数/);
  assert.match(all, /batch\.consecutiveFailures 必须是 ≥1 的整数/);
  assert.match(all, /batch\.dailyCap 必须是 ≥0 的整数/);
  assert.ok(bad.errors.length >= 10, '逐条错误，不做一句笼统报错');
  // batch.dailyCap=0 是合法的（不限制）
  assert.equal(validateSchedule({ batch: { dailyCap: 0 } }, { base }).ok, true);
});

test('loadSchedule / saveSchedule：缺文件默认；原子写后重读一致；无残留 tmp 文件', () => {
  const root = mkdtempSync(join(tmpdir(), 'lore-sched-'));
  const lore = join(root, '.lore');
  try {
    assert.deepEqual(loadSchedule(lore), defaultSchedule());
    const custom = defaultSchedule();
    custom.writers.mcode.peak = [{ days: [2, 4], start: '09:00', end: '10:00' }];
    custom.holidays = ['2026-12-25'];
    custom.batch = { pages: 2, maxCalls: 4, consecutiveFailures: 1, dailyCap: 0 };
    const saved = saveSchedule(lore, custom);
    assert.equal(saved.batch.pages, 2);
    assert.deepEqual(loadSchedule(lore), saved);
    const stateDir = join(lore, '.state');
    assert.equal(join(stateDir, 'schedule.json'), schedulePath(lore));
    assert.deepEqual(readdirSync(stateDir).filter(n => n.includes('.tmp-')), []);
    assert.equal(JSON.parse(readFileSync(schedulePath(lore), 'utf8')).writers.mcode.peak[0].start, '09:00');
    assert.throws(() => saveSchedule(lore, { batch: { pages: 0 } }), /invalid schedule/);
    // 坏 JSON 容错回默认
    mkdirSync(stateDir, { recursive: true });
    writeFileSync(schedulePath(lore), '{broken');
    assert.deepEqual(loadSchedule(lore), defaultSchedule());
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('shanghaiDateString：按北京时间切日（UTC 16:00 已是次日）', () => {
  assert.equal(shanghaiDateString(new Date('2026-12-14T15:59:59Z')), '2026-12-14');
  assert.equal(shanghaiDateString(new Date('2026-12-14T16:00:00Z')), '2026-12-15');
});

test('非法时区不会静默当北京时间：isOffPeak 显式抛错，validateSchedule 400 人话', () => {
  assert.throws(() => isOffPeak(at('2026-12-14T10:00:00+08:00'), { peak: [], timezone: 'UTC', holidays: [] }), /Asia\/Shanghai/);
  assert.equal(validateSchedule({ writers: { dsh: { timezone: 'America/New_York', peak: [] } } }).ok, false);
});

test('时区归一（t-95 #7）：resolveSchedule 把非法/未知 timezone 归一为 Asia/Shanghai，isOffPeak 不再因它抛', () => {
  const cfg = {
    writers: {
      dsh: { peak: [{ days: [1], start: '09:00', end: '12:00' }], timezone: 'Mars/Olympus' },
      mcode: { peak: [], timezone: 'UTC' },
    },
    holidays: [],
  };
  const s = resolveSchedule(cfg, 'dsh');
  assert.equal(s.timezone, SCHEDULE_TIMEZONE);
  assert.equal(isOffPeak(at('2026-12-14T10:00:00+08:00'), s), false, '归一后仍按北京时间判峰');
  assert.equal(isOffPeak(at('2026-12-14T12:00:00+08:00'), s), true);
  const m = resolveSchedule(cfg, 'mcode');
  assert.equal(m.timezone, SCHEDULE_TIMEZONE);
  assert.equal(isOffPeak(at('2026-12-14T10:00:00+08:00'), m), true);
  // 完整配置直接传 isOffPeak（无顶层 peak）也经 resolveSchedule 归一，不再抛
  assert.equal(isOffPeak(at('2026-12-14T10:00:00+08:00'), cfg), false);
});

test('写手名解析单一实现 resolveWriterName（t-95 #7）：sync.json.writer 优先，其次 config.backend，缺省 dsh', () => {
  const root = mkdtempSync(join(tmpdir(), 'lore-writer-'));
  const stateDir = join(root, '.state');
  try {
    mkdirSync(stateDir, { recursive: true });
    assert.equal(resolveWriterName(stateDir), 'dsh', '无配置缺省 dsh');
    assert.equal(resolveWriterName(stateDir, { backend: 'mcode' }), 'mcode', '显式 config.backend');
    writeFileSync(join(stateDir, 'sync.json'), JSON.stringify({ writer: 'dsh', backend: 'mcode' }) + '\n');
    assert.equal(resolveWriterName(stateDir), 'dsh', 'sync.json.writer 优先于 backend');
    assert.equal(resolveWriterName(stateDir, { backend: 'dsh' }), 'dsh');
    writeFileSync(join(stateDir, 'sync.json'), JSON.stringify({ writer: 'codex', backend: 'mcode' }) + '\n');
    assert.equal(resolveWriterName(stateDir), 'mcode', '非法 writer 回落到 backend');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('nextOffPeakAt：扫描窗口内找不到闲时 → null，绝不返回仍是峰时的 Date（t-95 #9）', () => {
  const s = dsh();
  const monday10 = at('2026-12-14T10:00:00+08:00');
  assert.equal(nextOffPeakAt(monday10, s, { horizonMinutes: 30 }), null, '30 分钟内没有闲时（12:00 才恢复）');
  assert.equal(nextOffPeakAt(monday10, s, { horizonMinutes: 0 }), null, '窗口 0 不扫描');
  assert.equal(nextOffPeakAt(monday10, s).toISOString(), at('2026-12-14T12:00:00+08:00').toISOString(), '默认窗口仍找到 12:00');
  // 全周 00:00-23:59 峰段：按设计周末仍全天闲时；若返回 Date 必须真的是闲时
  const allPeak = {
    writer: 'dsh', peak: [{ days: [1, 2, 3, 4, 5, 6, 7], start: '00:00', end: '23:59' }],
    timezone: 'Asia/Shanghai', holidays: [],
  };
  const nxt = nextOffPeakAt(monday10, allPeak);
  if (nxt !== null) assert.equal(isOffPeak(nxt, allPeak), true, '返回的时刻必须是闲时');
});
