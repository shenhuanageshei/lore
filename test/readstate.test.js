// test/readstate.test.js —— t-32 读态（计划 §7.11）：生命周期 / 原子写 / 损坏降级 / 2,000 条 LRU。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  MAX_PAGES, READSTATE_FILE, bumpReminder, markRead, markReadWithReminders, readState, readStatePath, remindersFor,
} from '../lib/readstate.js';

function tempLore() {
  const root = mkdtempSync(join(tmpdir(), 'lore-readstate-'));
  const lore = join(root, '.lore');
  mkdirSync(lore, { recursive: true });
  return { root, lore };
}

const iso = (minute) => new Date(Date.UTC(2026, 11, 9, 1, minute, 0)).toISOString();

test('readstate: 缺失 → 空态（静默，不落盘，无 degradation）', () => {
  const { root, lore } = tempLore();
  try {
    const state = readState(lore);
    assert.equal(state.version, 1);
    assert.deepEqual(state.pages, {});
    assert.deepEqual(state.reminders, {});
    assert.equal('degradation' in state, false);
    assert.equal(existsSync(readStatePath(lore)), false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('readstate: markRead 累加 reads / lastReadAt；原子写无 tmp 残留；remindersFor 只回该页的键', () => {
  const { root, lore } = tempLore();
  try {
    const first = markRead(lore, 'lib/a.js', iso(0));
    assert.equal(first.reads, 1);
    assert.equal(first.lastReadAt, iso(0));
    assert.deepEqual(first.degradation, []);
    assert.deepEqual(first.evicted, []);

    const second = markRead(lore, 'lib/a.js', iso(1));
    assert.equal(second.reads, 2);
    assert.equal(second.lastReadAt, iso(1));

    const raw = JSON.parse(readFileSync(readStatePath(lore), 'utf8'));
    assert.equal(raw.version, 1);
    assert.deepEqual(raw.pages['lib/a.js'], { reads: 2, lastReadAt: iso(1) });
    const tmpLeft = readdirSync(join(lore, '.state')).filter(name => name.includes('.tmp-'));
    assert.deepEqual(tmpLeft, [], '原子写（tmp+rename）不应残留临时文件');

    assert.equal(bumpReminder(lore, 'lib/a.js', 'lib/b.js').count, 1);
    assert.equal(bumpReminder(lore, 'lib/a.js', 'lib/b.js').count, 2);
    bumpReminder(lore, 'lib/c.js', 'lib/a.js');
    assert.deepEqual(remindersFor(lore, 'lib/a.js'), { 'lib/a.js|lib/b.js': 2 });
    assert.deepEqual(remindersFor(lore, 'lib/c.js'), { 'lib/c.js|lib/a.js': 1 });
    assert.deepEqual(remindersFor(lore, 'lib/ghost.js'), {});
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('readstate: 坏 JSON / 结构不合规 → 空态 + degradation（按空态处理），下一次写盘自愈', () => {
  const { root, lore } = tempLore();
  try {
    mkdirSync(join(lore, '.state'), { recursive: true });
    writeFileSync(readStatePath(lore), '{"pages": {');
    const broken = readState(lore);
    assert.deepEqual(broken.pages, {});
    assert.deepEqual(broken.reminders, {});
    assert.ok(Array.isArray(broken.degradation));
    assert.match(broken.degradation[0], /reads\.json/);
    assert.match(broken.degradation[0], /按空态处理/);

    const marked = markRead(lore, 'lib/a.js', iso(0));
    assert.equal(marked.reads, 1);
    assert.ok(marked.degradation.some(line => /按空态处理/.test(line)), '记已读也要报告「发生过损坏」');

    const healed = readState(lore);
    assert.equal('degradation' in healed, false);
    assert.deepEqual(healed.pages['lib/a.js'], { reads: 1, lastReadAt: iso(0) });

    // 结构不合规（pages 不是对象）同样按空态处理，不半信半疑地采信。
    writeFileSync(readStatePath(lore), JSON.stringify({ version: 1, pages: [], reminders: {} }));
    const structural = readState(lore);
    assert.deepEqual(structural.pages, {});
    assert.match(structural.degradation[0], /pages 缺失或不是对象/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('readstate: 写盘失败 → degradation 一行，返回值不受影响', () => {
  const { root, lore } = tempLore();
  try {
    writeFileSync(join(lore, '.state'), 'not a directory');   // .state 被一个普通文件占位 → 无法建目录/落盘
    const marked = markRead(lore, 'lib/a.js', iso(0));
    assert.equal(marked.reads, 1, '写失败不影响调用方的读数');
    assert.equal(marked.lastReadAt, iso(0));
    assert.ok(Array.isArray(marked.degradation) && marked.degradation.length > 0);
    assert.ok(marked.degradation.some(line => /写入失败/.test(line)));
    const bumped = bumpReminder(lore, 'lib/a.js', 'lib/b.js');
    assert.equal(bumped.count, 1);
    assert.ok(bumped.degradation.some(line => /写入失败/.test(line)));
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('readstate: 2,000 条上限——超出按 lastReadAt 最旧淘汰（LRU），相关 reminders 键一并回收', () => {
  const { root, lore } = tempLore();
  try {
    const stateDir = join(lore, '.state');
    mkdirSync(stateDir, { recursive: true });
    const pages = {};
    for (let i = 0; i < MAX_PAGES; i++) {
      pages['p' + String(i).padStart(4, '0')] = { reads: 1, lastReadAt: new Date(Date.UTC(2020, 0, 1, 0, 0, i)).toISOString() };
    }
    const reminders = {
      'p0000|p0001': 1,          // 被淘汰页作为 from → 回收
      'p0005|p0000': 2,          // 被淘汰页作为 to → 回收
      'p0001|p0002': 1,          // 与淘汰无关 → 保留
    };
    writeFileSync(readStatePath(lore), JSON.stringify({ version: 1, pages, reminders }));

    const marked = markRead(lore, 'fresh', new Date('2026-12-09T00:00:00.000Z'));
    assert.deepEqual(marked.evicted.map(key => key), ['p0000']);

    const state = readState(lore);
    assert.equal(Object.keys(state.pages).length, MAX_PAGES, '落盘后不超过 2,000 条');
    assert.equal('p0000' in state.pages, false, '最旧的一条被淘汰');
    assert.equal('p0001' in state.pages, true, '第二旧的还在');
    assert.equal('fresh' in state.pages, true);
    assert.equal('p0000|p0001' in state.reminders, false);
    assert.equal('p0005|p0000' in state.reminders, false);
    assert.deepEqual(state.reminders, { 'p0001|p0002': 1 });
    assert.equal(READSTATE_FILE, 'reads.json');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('readstate: 到 2,000 条整不淘汰（上限是「不超过」）', () => {
  const { root, lore } = tempLore();
  try {
    mkdirSync(join(lore, '.state'), { recursive: true });
    const pages = {};
    for (let i = 0; i < MAX_PAGES - 1; i++) {
      pages['q' + String(i).padStart(4, '0')] = { reads: 1, lastReadAt: new Date(Date.UTC(2020, 0, 1, 0, 0, i)).toISOString() };
    }
    writeFileSync(readStatePath(lore), JSON.stringify({ version: 1, pages, reminders: {} }));
    const marked = markRead(lore, 'fresh', new Date('2026-12-09T00:00:00.000Z'));
    assert.deepEqual(marked.evicted, []);
    assert.equal(Object.keys(readState(lore).pages).length, MAX_PAGES);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('readstate: 降级文案用实际 readStatePath（自定义 loreDir / 临时目录才可诊断）', () => {
  const { root, lore } = tempLore();
  try {
    mkdirSync(join(lore, '.state'), { recursive: true });
    writeFileSync(readStatePath(lore), '{"pages": {');
    const broken = readState(lore);
    assert.ok(broken.degradation[0].includes(readStatePath(lore)), '必须写出实际路径：' + broken.degradation[0]);
    assert.equal(broken.degradation[0].includes('.lore/.state/reads.json'), false, '不得写死默认路径');

    // 写盘失败同样用实际路径（否则自定义 loreDir 的人照着提示找不到文件）
    const other = join(root, 'other-lore');
    mkdirSync(other, { recursive: true });
    writeFileSync(join(other, '.state'), 'not a directory');   // .state 被普通文件占位 → 无法落盘
    const failed = markRead(other, 'lib/a.js', iso(0));
    assert.ok(Array.isArray(failed.degradation) && failed.degradation.length > 0);
    assert.ok(failed.degradation.some(line => line.includes(readStatePath(other))), failed.degradation.join(' | '));
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// remindersFor 是只读便捷函数：只回计数，**故意**丢弃 degradation（签名词典不扩）。
// 纪律可见的判据：坏读态下它 fail-open 回 {}，同一份状态用 readState 能拿到降级行
// （2026-12-09 评审 #8）。
test('readstate: remindersFor 坏读态 fail-open 回 {}；降级由 readState 取（便捷函数不吞纪律）', () => {
  const { root, lore } = tempLore();
  try {
    mkdirSync(join(lore, '.state'), { recursive: true });
    writeFileSync(readStatePath(lore), '{"pages": {');
    assert.deepEqual(remindersFor(lore, 'lib/a.js'), {}, '坏读态不抛错、按空态回空计数');
    const state = readState(lore);
    assert.ok(Array.isArray(state.degradation) && state.degradation.length > 0, '降级仍可从 readState 取到');
    assert.match(state.degradation[0], /按空态处理/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('readstate: markReadWithReminders 一次写盘 = 已读 + 全部关系计数（去重 / 忽略空串），与逐个调用等价', () => {
  const a = tempLore();
  const b = tempLore();
  try {
    const viaBatch = markReadWithReminders(a.lore, 'lib/a.js', ['lib/b.js', 'lib/b.js', '', 'lib/c.js'], iso(0));
    assert.equal(viaBatch.reads, 1);
    assert.deepEqual(viaBatch.counts, { 'lib/a.js|lib/b.js': 1, 'lib/a.js|lib/c.js': 1 });
    assert.deepEqual(viaBatch.degradation, []);
    const batchState = readState(a.lore);
    assert.deepEqual(batchState.pages['lib/a.js'], { reads: 1, lastReadAt: iso(0) });
    assert.deepEqual(batchState.reminders, { 'lib/a.js|lib/b.js': 1, 'lib/a.js|lib/c.js': 1 });

    markRead(b.lore, 'lib/a.js', iso(0));
    bumpReminder(b.lore, 'lib/a.js', 'lib/b.js');
    bumpReminder(b.lore, 'lib/a.js', 'lib/c.js');
    assert.deepEqual(readState(b.lore), batchState, '批量写与逐个调用结果等价（只是少了几次 RMW）');

    const second = markReadWithReminders(a.lore, 'lib/a.js', ['lib/b.js'], iso(1));
    assert.equal(second.reads, 2);
    assert.deepEqual(second.counts, { 'lib/a.js|lib/b.js': 2 });
    assert.equal(readState(a.lore).pages['lib/a.js'].lastReadAt, iso(1));
    assert.throws(() => markReadWithReminders(a.lore, '  '), /non-empty pageKey/);
    assert.throws(() => markReadWithReminders(a.lore, 'lib/x.js', [], new Date('nope')), /invalid now/);
  } finally {
    rmSync(a.root, { recursive: true, force: true });
    rmSync(b.root, { recursive: true, force: true });
  }
});
