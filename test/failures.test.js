// test/failures.test.js —— 失败三档 / 退避间隔 / 自愈重跑 / 成功清零 / 换 key 归零 / 人工放行
// 依据：规格 §2.1-3「失败处理按根因分三档」（2026-12-06 owner 拍板）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  STRUCTURAL_KINDS, SELF_HEALING_KINDS, TRANSIENT_BACKOFF_MS, FAILURE_MESSAGE_LIMIT, classifyFailure,
  normalizeReasonKind, truncateFailureMessage,
  readFailures, writeFailures, failuresPath, shouldAttempt, recordFailure, clearOnSuccess, failureAdvice,
  reasonKindFromError, reasonKindFromMessage, failureEntry, pageFailureKey, sourcesContentHash,
} from '../lib/failures.js';
import { filterAttemptable, attemptPageWithHealing, failureKeyOf } from '../lib/runner.js';
import { homeFailureKey, materialHash } from '../lib/homeseg.js';
import { BackendError } from '../lib/backend.js';

function storeFixture() {
  const root = mkdtempSync(join(tmpdir(), 'lore-failures-'));
  mkdirSync(join(root, '.state'), { recursive: true });
  return root;
}
// 真 repo 形态：<root>/lib/*.js + <root>/.lore（store = lore 目录，repoRoot = dirname(store)）。
// 页面失败 key 要读 sources 内容哈希，所以这里必须给真文件，不能用空目录伪造。
function repoFixture(files = { 'lib/a.js': 'export const x = 1;\n' }) {
  const root = mkdtempSync(join(tmpdir(), 'lore-failures-repo-'));
  const lore = join(root, '.lore');
  mkdirSync(join(lore, '.state'), { recursive: true });
  for (const [rel, body] of Object.entries(files)) {
    const abs = join(root, rel);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, body);
  }
  return { root, lore };
}
const quiet = () => {};

test('三档判据：structural 白名单首败即停；self-healing 单列；其余一律 transient', () => {
  assert.deepEqual([...STRUCTURAL_KINDS].sort(), [
    'anti-fabrication', 'backend-unavailable', 'frontmatter-missing',
    'journal-token-destroyed', 'schema-invalid', 'timeout', 'truncated',
  ]);
  for (const kind of STRUCTURAL_KINDS) assert.equal(classifyFailure(kind), 'structural', kind);
  assert.deepEqual([...SELF_HEALING_KINDS], ['glossary-missing']);
  assert.equal(classifyFailure('glossary-missing'), 'self-healing');
  for (const kind of ['backend-exit', 'boundary-change', 'unknown', 'whatever', '', null, undefined]) {
    assert.equal(classifyFailure(kind), 'transient', String(kind));
  }
  // 别名 / 驼峰 / 下划线都归一到同一 id（分类只看规范 id）
  assert.equal(normalizeReasonKind('journal token destroyed'), 'journal-token-destroyed');
  assert.equal(normalizeReasonKind('journalTokenDestroyed'), 'journal-token-destroyed');
  assert.equal(normalizeReasonKind('SCHEMA INVALID'), 'schema-invalid');
  assert.equal(classifyFailure('journal token destroyed'), 'structural');
});

test('backend.js 暴露 reasonKind：timeout / truncated / 不可用 / 普通退出 各归其档', () => {
  assert.equal(new BackendError('mcode timeout', { reasonKind: 'timeout' }).reasonKind, 'timeout');
  assert.equal(new BackendError('mcode-cli-missing', { unavailable: true }).reasonKind, 'backend-unavailable');
  assert.equal(new BackendError('mcode exit: boom').reasonKind, 'backend-exit');
  // 没有显式 kind 时按后端自身形态兜底（unavailable → backend-unavailable，否则 backend-exit）
  assert.equal(classifyFailure(new BackendError('mcode exit: boom').reasonKind), 'transient');
  // write.js 的三类域错误按类型名归类（不看模型输出）
  assert.equal(reasonKindFromError({ name: 'SegmentValidationError', message: 'bad' }), 'schema-invalid');
  assert.equal(reasonKindFromError({ name: 'SegmentParseError', message: 'bad' }), 'schema-invalid');
  assert.equal(reasonKindFromError({ name: 'BoundaryChangeError', message: 'out-of-bound write detected' }), 'boundary-change');
  // 自己代码的固定措辞（runner 从 sync 结果里只拿得到消息字符串）
  assert.equal(reasonKindFromMessage('mcode timeout'), 'timeout');
  assert.equal(reasonKindFromMessage('mcode output exceeded maxBuffer'), 'truncated');
  assert.equal(reasonKindFromMessage('lore: segment output failed validation: summary is 41 chars'), 'schema-invalid');
  assert.equal(reasonKindFromMessage('lore: no enabled writer backend available'), 'backend-unavailable');
  assert.equal(reasonKindFromMessage('全后端失败[mcode→dsh]: mcode-cli-missing'), 'backend-unavailable');
  assert.equal(reasonKindFromMessage('whatever happened'), 'unknown');
});

test('structural：第一次失败就 automatic=false + advice 非空（首败即停自动重试）', () => {
  const store = storeFixture();
  try {
    const at = new Date('2026-12-06T10:00:00Z');
    const entry = recordFailure(store, 'lib/a.js', 'timeout', at, { warn: quiet });
    assert.equal(entry.tier, 'structural');
    assert.equal(entry.automatic, false);
    assert.equal(entry.nextEligibleAt, null);
    assert.equal(entry.failures, 1);
    assert.ok(typeof entry.advice === 'string' && entry.advice.trim().length > 0);
    assert.match(entry.advice, /超时|timeout/i);
    // 落盘可读回（形状稳定）
    assert.equal(failureEntry(readFailures(store, { warn: quiet }), 'lib/a.js').automatic, false);
    // 停止后 shouldAttempt 为 false；人工重试无视
    assert.equal(shouldAttempt(entry, at), false);
    assert.equal(shouldAttempt(entry, at, { manual: true }), true);
  } finally { rmSync(store, { recursive: true, force: true }); }
});

// 计划 §7.41（台账 t-81）：失败账必须留下「人读得懂的那句话」，否则页面只能显示「失败了」。
test('recordFailure 存 lastMessage（截 500 字、按码点）；不传不写；人工重试沿用上一条明细', () => {
  const store = storeFixture();
  try {
    const at = new Date('2026-12-12T07:58:54Z');
    const msg = 'lore: home segments rejected (anti-fabrication): untraceable token(s) / uncovered fragment(s): '
      + 'oneLiner: 未覆盖「里的决策沉淀成随」（40% > 12%）; users[0]: 未覆盖「读活文档的人」（20% > 12%）';
    const entry = recordFailure(store, 'home:abc', 'anti-fabrication', at, { message: msg, warn: quiet });
    assert.equal(entry.lastMessage, msg, '未超长：原样保存');
    // 落盘可读回（GET /api/failures 原样带出）
    assert.equal(failureEntry(readFailures(store, { warn: quiet }), 'home:abc').lastMessage, msg);

    // 超长：截到 500 码点，并以「…」标注截断（不假装完整）
    const long = 'x'.repeat(700);
    const capped = recordFailure(store, 'home:abc', 'anti-fabrication', at, { message: long, warn: quiet });
    assert.equal([...capped.lastMessage].length, FAILURE_MESSAGE_LIMIT);
    assert.equal(capped.lastMessage.length, 500);
    assert.ok(capped.lastMessage.endsWith('…'));
    // 中文按码点截（不能把多字节字符切成半个）
    assert.equal([...truncateFailureMessage('字'.repeat(600))].length, FAILURE_MESSAGE_LIMIT);

    // 不传 message：不写该字段（不凭空造明细）
    const bare = recordFailure(store, 'lib/b.js', 'timeout', at, { warn: quiet });
    assert.equal('lastMessage' in bare, false);

    // 人工重试没带 message：沿用上一条明细（原因没变，只是又试了一次），且不放宽自动重试状态
    const manual = recordFailure(store, 'home:abc', 'anti-fabrication', new Date(at.getTime() + 1000), { manual: true, warn: quiet });
    assert.equal(manual.lastMessage, capped.lastMessage);
    assert.equal(manual.automatic, false);
  } finally { rmSync(store, { recursive: true, force: true }); }
});

test('transient：+1h → +6h → 第 3 次停（退避终点可断言，期间 shouldAttempt 为 false）', () => {
  const store = storeFixture();
  try {
    const t0 = new Date('2026-12-06T10:00:00Z');
    const first = recordFailure(store, 'lib/a.js', 'backend-exit', t0, { warn: quiet });
    assert.equal(first.tier, 'transient');
    assert.equal(first.automatic, true);
    assert.equal(first.nextEligibleAt, new Date(t0.getTime() + TRANSIENT_BACKOFF_MS[0]).toISOString());
    assert.equal(shouldAttempt(first, new Date(t0.getTime() + TRANSIENT_BACKOFF_MS[0] - 1)), false);
    assert.equal(shouldAttempt(first, new Date(t0.getTime() + TRANSIENT_BACKOFF_MS[0])), true);

    const t1 = new Date(t0.getTime() + TRANSIENT_BACKOFF_MS[0]);
    const second = recordFailure(store, 'lib/a.js', 'backend-exit', t1, { warn: quiet });
    assert.equal(second.failures, 2);
    assert.equal(second.automatic, true);
    assert.equal(second.nextEligibleAt, new Date(t1.getTime() + TRANSIENT_BACKOFF_MS[1]).toISOString());
    assert.equal(TRANSIENT_BACKOFF_MS[0], 60 * 60 * 1000);
    assert.equal(TRANSIENT_BACKOFF_MS[1], 6 * 60 * 60 * 1000);

    const t2 = new Date(t1.getTime() + TRANSIENT_BACKOFF_MS[1]);
    const third = recordFailure(store, 'lib/a.js', 'backend-exit', t2, { warn: quiet });
    assert.equal(third.failures, 3);
    assert.equal(third.automatic, false);
    assert.equal(third.nextEligibleAt, null);
    assert.ok(third.advice.trim().length > 0, '停下来的项必须能说清原因与做法');
    assert.match(third.advice, /连续 3 次/);
    assert.equal(shouldAttempt(third, new Date(t2.getTime() + 365 * 24 * 3600_000)), false);
  } finally { rmSync(store, { recursive: true, force: true }); }
});

test('自愈重跑：失败 → 补候选 → 同轮重跑 1 次成功即清零（healed 标记可见）', async () => {
  const store = storeFixture();
  try {
    const now = new Date('2026-12-06T10:00:00Z');
    let calls = 0;
    const healCalls = [];
    const r = await attemptPageWithHealing({
      key: 'lib/a.js', store, now, warn: quiet,
      attempt: async () => {
        calls++;
        return calls === 1
          ? { ok: false, reason: 'page mentions 术语 not in glossary', reasonKind: 'glossary-missing' }
          : { ok: true, page: 'lib/a.js' };
      },
      heal: async ({ key }) => { healCalls.push(key); return { added: ['术语'] }; },
    });
    assert.equal(calls, 2, '自愈只许同轮重跑 1 次');
    assert.deepEqual(healCalls, ['lib/a.js']);
    assert.equal(r.ok, true);
    assert.equal(r.healed, true);
    assert.equal(r.failures, 0);
    assert.deepEqual(readFailures(store, { warn: quiet }).entries, {});   // 成功清零
  } finally { rmSync(store, { recursive: true, force: true }); }
});

test('自愈重跑仍失败 → 升级 structural（automatic=false + advice），不再无限重试', async () => {
  const store = storeFixture();
  try {
    const now = new Date('2026-12-06T10:00:00Z');
    let calls = 0;
    const r = await attemptPageWithHealing({
      key: 'home', store, now, warn: quiet,
      attempt: async () => { calls++; return { ok: false, reason: 'glossary missing', reasonKind: 'glossary-missing' }; },
      heal: async () => ({ added: [] }),
    });
    assert.equal(calls, 2);
    assert.equal(r.ok, false);
    assert.equal(r.escalated, true);
    assert.equal(r.failure.tier, 'structural');
    assert.equal(r.failure.automatic, false);
    assert.ok(r.failure.advice.trim().length > 0);
    const entry = failureEntry(readFailures(store, { warn: quiet }), 'home');
    assert.equal(entry.automatic, false);
    assert.equal(entry.failures, 1);
  } finally { rmSync(store, { recursive: true, force: true }); }
});

test('成功清零：失败过（含退避中）后一次成功即清空该 key 的记录', async () => {
  const store = storeFixture();
  try {
    const t0 = new Date('2026-12-06T10:00:00Z');
    recordFailure(store, 'lib/a.js', 'backend-exit', t0, { warn: quiet });
    assert.ok(failureEntry(readFailures(store, { warn: quiet }), 'lib/a.js'));
    const r = await attemptPageWithHealing({ key: 'lib/a.js', store, now: t0, warn: quiet, attempt: async () => ({ ok: true }) });
    assert.equal(r.ok, true);
    assert.equal(failureEntry(readFailures(store, { warn: quiet }), 'lib/a.js'), null);
    // 没有记录时清零是幂等的 no-op（不抛、不写坏文件）
    assert.equal(clearOnSuccess(store, 'lib/a.js', { warn: quiet }), false);
  } finally { rmSync(store, { recursive: true, force: true }); }
});

test('首页 key 随材料变：旧 home:<旧 hash> 的 automatic:false 不拦新材料（新 key 放行）', () => {
  const store = storeFixture();
  try {
    const t0 = new Date('2026-12-06T10:00:00Z');
    const base = { layers: ['入口层'], moduleCount: 2, decisionTitles: [] };
    const oldKey = homeFailureKey(materialHash({ ...base, readme: '旧 README', description: null, version: '1.0.0' }));
    const newKey = homeFailureKey(materialHash({ ...base, readme: '补完 README（材料变了）', description: null, version: '1.0.0' }));
    assert.match(oldKey, /^home:[0-9a-f]{64}$/);
    assert.match(newKey, /^home:[0-9a-f]{64}$/);
    assert.notEqual(newKey, oldKey, '材料变 → key 必须变');
    const old = recordFailure(store, oldKey, 'timeout', t0, { warn: quiet });
    assert.equal(old.automatic, false);
    assert.equal(shouldAttempt(old, t0), false);
    // 新材料 = 新 key = 没有记录 → 自动档可以再试一次（首页结构性失败的后果消失）。
    assert.equal(failureEntry(readFailures(store, { warn: quiet }), newKey), null);
    assert.equal(shouldAttempt(failureEntry(readFailures(store, { warn: quiet }), newKey), t0), true);
    // 旧 key 的记录仍在（可审计），只是不再作用于新材料。
    assert.equal(failureEntry(readFailures(store, { warn: quiet }), oldKey).automatic, false);
  } finally { rmSync(store, { recursive: true, force: true }); }
});

test('换 key 归零：不同页面各记各的，一个页失败不影响另一个页', () => {
  const store = storeFixture();
  try {
    const t0 = new Date('2026-12-06T10:00:00Z');
    recordFailure(store, 'lib/a.js', 'backend-exit', t0, { warn: quiet });
    recordFailure(store, 'lib/a.js', 'backend-exit', t0, { warn: quiet });
    const b = recordFailure(store, 'lib/b.js', 'backend-exit', t0, { warn: quiet });
    assert.equal(b.failures, 1, '换 key = 重新计数');
    assert.equal(failureEntry(readFailures(store, { warn: quiet }), 'lib/a.js').failures, 2);
    // 材料/源码变化即换 key：新 key 没有退避
    assert.equal(shouldAttempt(failureEntry(readFailures(store, { warn: quiet }), 'lib/b.js'), t0), false);
    assert.equal(shouldAttempt(failureEntry(readFailures(store, { warn: quiet }), 'lib/c.js'), t0), true);
  } finally { rmSync(store, { recursive: true, force: true }); }
});

test('人工放行：manual 重试无视停止与退避；失败只记账、不放宽也不收紧自动重试状态', () => {
  const store = storeFixture();
  try {
    const t0 = new Date('2026-12-06T10:00:00Z');
    const stopped = recordFailure(store, 'lib/a.js', 'timeout', t0, { warn: quiet });
    assert.equal(stopped.automatic, false);
    assert.equal(shouldAttempt(stopped, t0, { manual: true }), true);
    const manualFail = recordFailure(store, 'lib/a.js', 'timeout', new Date(t0.getTime() + 1000), { manual: true, warn: quiet });
    assert.equal(manualFail.failures, 2);
    assert.equal(manualFail.automatic, false, '人工重试失败不能把「已停」放宽成可自动重试');
    assert.equal(manualFail.nextEligibleAt, null);
    assert.ok(manualFail.advice);

    // 退避中的 transient：人工重试失败后仍保持原退避点（不清零、不放宽）
    const store2 = storeFixture();
    try {
      const first = recordFailure(store2, 'lib/x.js', 'backend-exit', t0, { warn: quiet });
      const at = new Date(t0.getTime() + 60_000);
      const m = recordFailure(store2, 'lib/x.js', 'backend-exit', at, { manual: true, warn: quiet });
      assert.equal(m.automatic, true);
      assert.equal(m.nextEligibleAt, first.nextEligibleAt);
    } finally { rmSync(store2, { recursive: true, force: true }); }
  } finally { rmSync(store, { recursive: true, force: true }); }
});

test('读坏状态按空处理并 warn；写入是「临时文件再 rename」的原子形态', () => {
  const store = storeFixture();
  try {
    const p = failuresPath(store);
    writeFileSync(p, '{ not json');
    const warnings = [];
    const state = readFailures(store, { warn: (m) => warnings.push(m) });
    assert.deepEqual(state.entries, {});
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /failures\.json/);
    // 坏文件不影响记账（写回后是合法 JSON）
    recordFailure(store, 'lib/a.js', 'timeout', new Date('2026-12-06T10:00:00Z'), { warn: quiet });
    const parsed = JSON.parse(readFileSync(p, 'utf8'));
    assert.equal(parsed.entries['lib/a.js'].tier, 'structural');
    // 不存在 = 空表，不 warn
    const empty = storeFixture();
    try {
      assert.deepEqual(readFailures(empty, { warn: () => { throw new Error('should not warn'); } }).entries, {});
    } finally { rmSync(empty, { recursive: true, force: true }); }
    // 结构不对（entries 不是对象）同样按空处理
    writeFailures(store, { entries: { ok: { failures: 1 } } }, { warn: quiet });
    writeFileSync(p, JSON.stringify({ version: 1, entries: [] }));
    const bad = [];
    assert.deepEqual(readFailures(store, { warn: (m) => bad.push(m) }).entries, {});
    assert.equal(bad.length, 1);
    assert.equal(existsSync(failuresPath(store)), true);
  } finally { rmSync(store, { recursive: true, force: true }); }
});

test('filterAttemptable：跳过 automatic:false 与退避中的 key，skipped 带可读 readout', () => {
  const { root, lore } = repoFixture({
    'lib/stopped.js': 'export const s = 1;\n',
    'lib/backoff.js': 'export const b = 1;\n',
    'lib/fresh.js': 'export const f = 1;\n',
  });
  try {
    const t0 = new Date('2026-12-06T10:00:00Z');
    const items = [
      { page: 'lib/stopped.js', sources: ['lib/stopped.js'] },
      { page: 'lib/backoff.js', sources: ['lib/backoff.js'] },
      { page: 'lib/fresh.js', sources: ['lib/fresh.js'] },
    ];
    const keyOf = (id) => failureKeyOf(items.find(i => i.page === id), { store: lore });
    recordFailure(lore, keyOf('lib/stopped.js'), 'timeout', t0, { warn: quiet });        // structural → 停
    recordFailure(lore, keyOf('lib/backoff.js'), 'backend-exit', t0, { warn: quiet });   // transient → +1h
    const early = filterAttemptable(items, { store: lore, now: new Date(t0.getTime() + 60_000), warn: quiet });
    assert.deepEqual(early.kept.map(i => i.page), ['lib/fresh.js']);
    assert.deepEqual(early.skipped.map(s => s.page).sort(), ['lib/backoff.js', 'lib/stopped.js']);
    const stopped = early.skipped.find(s => s.page === 'lib/stopped.js');
    assert.equal(stopped.record.tier, 'structural');
    assert.ok(stopped.record.advice);
    assert.equal(stopped.key, keyOf('lib/stopped.js'), 'skipped 的 key 与写账同一构造器');
    // 退避到期后放行；停止的仍不放行
    const later = filterAttemptable(items, { store: lore, now: new Date(t0.getTime() + TRANSIENT_BACKOFF_MS[0]), warn: quiet });
    assert.deepEqual(later.kept.map(i => i.page), ['lib/backoff.js', 'lib/fresh.js']);
    // 无 store（或 items 非数组）时不过滤、不崩
    assert.deepEqual(filterAttemptable(items, {}).skipped, []);
    assert.deepEqual(filterAttemptable(null, { store: lore }).kept, []);
    // 没有 store 时 key 仍稳定可构造（repoRoot 未知 → 只看 sources 名单，不读盘）
    assert.match(failureKeyOf({ page: 'p' }), /^page:p:[0-9a-f]{16}$/);
    assert.match(failureKeyOf({ module: 'm' }), /^page:m:[0-9a-f]{16}$/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('页面失败 key 带 sources 内容哈希：源码变 → 放行一次；源码不变 → 仍跳过', () => {
  const { root, lore } = repoFixture({ 'lib/a.js': 'export const x = 1;\n' });
  try {
    const now = new Date('2026-12-07T00:00:00Z');
    const item = { page: 'lib/a.js', sources: ['lib/a.js'] };
    const key1 = failureKeyOf(item, { store: lore });
    // 构造只有一处：failureKeyOf 就是 pageFailureKey + sourcesContentHash 的组合
    assert.equal(key1, pageFailureKey('lib/a.js', sourcesContentHash(root, ['lib/a.js'])));
    assert.match(key1, /^page:lib\/a\.js:[0-9a-f]{16}$/);

    recordFailure(lore, key1, 'timeout', now, { warn: quiet });   // structural → automatic:false
    const blocked = filterAttemptable([item], { store: lore, now, warn: quiet });
    assert.deepEqual(blocked.kept, [], '源码没变 → 同一个失败对象，不上自动档');
    assert.equal(blocked.skipped[0].page, 'lib/a.js');
    assert.equal(blocked.skipped[0].key, key1);

    // 按 advice 改了源码（拆模块 / 改实现都行：这里改内容）→ 前提变了 → 新 key 从 0 开始
    writeFileSync(join(root, 'lib/a.js'), 'export const x = 2;\n');
    const key2 = failureKeyOf(item, { store: lore });
    assert.notEqual(key2, key1, '源码变 → key 必须变');
    const once = filterAttemptable([item], { store: lore, now, warn: quiet });
    assert.deepEqual(once.kept.map(i => i.page), ['lib/a.js'], '新 key 没有记录 → 放行一次');

    // 新前提再失败 → 记在新 key；源码不再变 → 继续跳过（不重复烧钱）
    recordFailure(lore, key2, 'timeout', now, { warn: quiet });
    const again = filterAttemptable([item], { store: lore, now, warn: quiet });
    assert.deepEqual(again.kept, []);
    assert.equal(again.skipped[0].key, key2);
    // 旧 key 的记录仍在（可审计），只是不再作用于新前提
    assert.equal(failureEntry(readFailures(lore, { warn: quiet }), key1).automatic, false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('成功清零（源哈希 key）：写成即删；sync 的裸页面 id 清零也覆盖哈希 key', async () => {
  const { root, lore } = repoFixture({ 'lib/a.js': 'export const x = 1;\n' });
  try {
    const now = new Date('2026-12-07T00:00:00Z');
    const key = failureKeyOf({ page: 'lib/a.js', sources: ['lib/a.js'] }, { store: lore });
    recordFailure(lore, key, 'timeout', now, { warn: quiet });
    const r = await attemptPageWithHealing({ key, store: lore, now, warn: quiet, attempt: async () => ({ ok: true }) });
    assert.equal(r.ok, true);
    assert.equal(failureEntry(readFailures(lore, { warn: quiet }), key), null, '成功 → 该 key 记录删除');

    // sync.js 写成一页时仍按裸页面 id 清账：必须一起清掉带哈希的页 key（否则永远拦着自动档）
    recordFailure(lore, key, 'timeout', now, { warn: quiet });
    assert.equal(clearOnSuccess(lore, 'lib/a.js', { warn: quiet }), true);
    assert.deepEqual(readFailures(lore, { warn: quiet }).entries, {});
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('failureAdvice：structural 必给可执行建议；transient 给退避说明', () => {
  for (const kind of STRUCTURAL_KINDS) {
    const advice = failureAdvice('structural', kind);
    assert.ok(advice.trim().length > 0, kind);
  }
  assert.match(failureAdvice('structural', 'backend-unavailable'), /doctor/);
  assert.match(failureAdvice('transient', 'backend-exit'), /退避/);
});
