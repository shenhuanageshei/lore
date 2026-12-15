// test/runner.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { shouldRunAuto, qualityGate, axisPrompt, failureKeyOf } from '../lib/runner.js';

const NOW = new Date('2026-06-10T12:00:00');
const cfgAuto = { mode: 'auto', debounce_minutes: 10, schedule: null, max_pages: 5 };

test('shouldRunAuto: 非 auto / runner 活 → false', () => {
  assert.equal(shouldRunAuto({ config: { ...cfgAuto, mode: 'notify' }, pendingTs: '2026-06-10T11:00:00', lastRunDate: null, now: NOW, runnerAlive: false }).run, false);
  assert.equal(shouldRunAuto({ config: cfgAuto, pendingTs: '2026-06-10T11:00:00', lastRunDate: null, now: NOW, runnerAlive: true }).run, false);
});

test('shouldRunAuto: debounce 未到 false；已到 true（reason debounce）', () => {
  assert.equal(shouldRunAuto({ config: cfgAuto, pendingTs: '2026-06-10T11:55:00', lastRunDate: null, now: NOW, runnerAlive: false }).run, false);   // 5 分钟前 < 10
  const r = shouldRunAuto({ config: cfgAuto, pendingTs: '2026-06-10T11:45:00', lastRunDate: null, now: NOW, runnerAlive: false });
  assert.deepEqual(r, { run: true, reason: 'debounce' });
});

test('shouldRunAuto: 轮间冷却——上次 run 距今 < debounce → false（失败页留队不再风暴）；≥ debounce → 放行', () => {
  // pending 很老（必过 debounce），但上次 run 刚结束 5 分钟 → 冷却拦下
  assert.equal(shouldRunAuto({ config: cfgAuto, pendingTs: '2026-06-10T11:00:00', lastRunDate: '2026-06-10', lastRunTs: '2026-06-10T11:55:00', now: NOW, runnerAlive: false }).run, false);
  // 上次 run 已是 15 分钟前 → 放行
  assert.equal(shouldRunAuto({ config: cfgAuto, pendingTs: '2026-06-10T11:00:00', lastRunDate: '2026-06-10', lastRunTs: '2026-06-10T11:45:00', now: NOW, runnerAlive: false }).run, true);
});

test('shouldRunAuto: schedule 到点且今天没跑 → true；今天跑过 → false；无 pending 无 schedule → false', () => {
  const cfg = { ...cfgAuto, schedule: '03:00' };
  const r = shouldRunAuto({ config: cfg, pendingTs: null, lastRunDate: '2026-06-09', now: NOW, runnerAlive: false });
  assert.deepEqual(r, { run: true, reason: 'schedule' });
  assert.equal(shouldRunAuto({ config: cfg, pendingTs: null, lastRunDate: '2026-06-10', now: NOW, runnerAlive: false }).run, false);
  assert.equal(shouldRunAuto({ config: cfgAuto, pendingTs: null, lastRunDate: null, now: NOW, runnerAlive: false }).run, false);
});

test('shouldRunAuto: 非法时段配置 → fail-closed reason=schedule-invalid（t-95 #6）', () => {
  const bad = { writer: 'dsh', peak: [], timezone: 'UTC', holidays: [] };
  const r = shouldRunAuto({
    config: cfgAuto, pendingTs: '2026-06-10T11:00:00', lastRunDate: null,
    now: NOW, runnerAlive: false, schedule: bad,
  });
  assert.deepEqual(r, { run: false, reason: 'schedule-invalid' });
});

const GOOD_PAGE = `---\ntitle: X\nsummary: s\n---\n# X\n\n正文足够长，超过旧文三分之一的长度要求，这里再凑一些字数保证比例没问题。\n\n<!-- LORE_JOURNAL:START -->\n- old\n<!-- LORE_JOURNAL:END -->\n`;
const OLD_PAGE = GOOD_PAGE;

test('qualityGate: 好页过门', () => {
  assert.deepEqual(qualityGate(GOOD_PAGE, OLD_PAGE), { ok: true });
});

test('qualityGate: 空 / 缺 frontmatter / token 与哨兵区全无 / 截断 各拒', () => {
  assert.equal(qualityGate('', OLD_PAGE).ok, false);
  assert.match(qualityGate('no frontmatter body here at all', OLD_PAGE).reason, /frontmatter/);
  assert.match(qualityGate('---\ntitle: X\nsummary: s\n---\n# X\n\n正文够长够长够长够长够长够长够长够长够长够长够长够长够长够长。\n', OLD_PAGE).reason, /journal/);
  const LONG_OLD = GOOD_PAGE + GOOD_PAGE + GOOD_PAGE;        // 3 倍长旧文，短新文必触发 1/3 截断检查
  assert.match(qualityGate('---\ntitle: X\nsummary: s\n---\nx\n<!-- LORE_JOURNAL:START -->\n<!-- LORE_JOURNAL:END -->\n', LONG_OLD).reason, /truncated/);
});

test('qualityGate: mermaid 不再设闸（出图闸已随重设计删除，P4b）', () => {
  const bad = GOOD_PAGE + '\n```mermaid\nflowchart LR\n  x --> graph["g"]\n```\n';
  assert.deepEqual(qualityGate(bad, OLD_PAGE), { ok: true });
});

test('qualityGate: 防截断在 token 态比较——物化态旧页(巨大哨兵区) vs token 态新页 不误杀', () => {
  // 旧页：物化决策史 30K；新页：同等 prose + 单行 token。物化区剥离后两边对等 → 过门
  const bigSentinel = '<!-- LORE_JOURNAL:START -->\n' + '- 决策原子条目。\n'.repeat(1500) + '<!-- LORE_JOURNAL:END -->';
  const prose = '正文内容相当充实，' .repeat(30);
  const oldMaterialized = `---\ntitle: X\nsummary: s\n---\n# X\n\n${prose}\n\n## Decision history\n\n${bigSentinel}\n`;
  const newTokenForm = `---\ntitle: X\nsummary: s\n---\n# X\n\n${prose}\n\n## Decision history\n\n{{LORE_JOURNAL}}\n`;
  assert.deepEqual(qualityGate(newTokenForm, oldMaterialized), { ok: true });
  // 真截断（prose 砍剩零头）仍要拒
  const reallyTruncated = `---\ntitle: X\nsummary: s\n---\n# X\n\n短。\n\n{{LORE_JOURNAL}}\n`;
  assert.match(qualityGate(reallyTruncated, oldMaterialized).reason, /truncated/);
});

test('qualityGate: HOME 页查 HOME_STATUS 哨兵；普通页仍查 JOURNAL；互不串味', () => {
  const home = '---\ntitle: H\nsummary: s\n---\n# HOME\n\n{{LORE_HOME_STATUS}}\n\n' + '正文足够长免截断。'.repeat(10);
  assert.equal(qualityGate(home, '', { path: 'HOME.md' }).ok, true);
  const homeLost = '---\ntitle: H\nsummary: s\n---\n# HOME\n\n' + '正文没了哨兵。'.repeat(10);
  assert.match(qualityGate(homeLost, '', { path: 'HOME.md' }).reason, /sentinel/);
  // HOME 哨兵区物化形态也认
  const homeMat = home.replace('{{LORE_HOME_STATUS}}', '<!-- LORE_HOME_STATUS:START -->x<!-- LORE_HOME_STATUS:END -->');
  assert.equal(qualityGate(homeMat, '', { path: 'HOME.md' }).ok, true);
  // 普通页带 HOME 哨兵不算（仍要 JOURNAL）
  assert.equal(qualityGate(homeMat, '', { path: 'theme/x.md' }).ok, false);
});

test('qualityGate: HOME 无 mermaid 不判失败（首页图非必需，避免误杀正文）', () => {
  const home = '---\ntitle: H\nsummary: s\n---\n# repo\n\n一句话定位。\n\n{{LORE_HOME_STATUS}}\n\n' + '导航与正文足够长免截断。'.repeat(10);
  assert.deepEqual(qualityGate(home, '', { path: 'HOME.md' }), { ok: true });
});

test('axisPrompt: 只保留 component / HOME 两档（theme / flow 轴已删除，P4b）', () => {
  assert.match(axisPrompt({ axis: 'component', path: 'component/a.md' }), /两档页面标准/);
  assert.match(axisPrompt({ axis: 'HOME', path: 'HOME.md' }), /LORE_HOME_STATUS/);
  // theme / flow 不再是轴：未知 axis 回落到 component 档，prompt 里不再有旧的轴专属文案。
  assert.doesNotMatch(axisPrompt({ axis: 'theme', path: 'theme/x.md' }), /横切主线/);
  assert.doesNotMatch(axisPrompt({ axis: 'flow', path: 'flow/x.md' }), /端到端/);
  assert.match(axisPrompt({ axis: 'theme', path: 'theme/x.md' }), /两档页面标准/);
});

test('axisPrompt: component 档含排版分层要求（小标题/表格，杜绝大段）', () => {
  assert.match(axisPrompt({ axis: 'component', path: 'component/x.md' }), /小标题|分层|表格/);
});

test('axisPrompt: 不再要求 mermaid（出图闸与图库已删除，P4b）', () => {
  // 设计 §13 删掉 mermaidIssues / lintMissingDiagram——prompt 里再要求出图就是要求一个无人检查的东西。
  for (const axis of ['component', 'HOME']) {
    const p = axisPrompt({ axis, path: `${axis}/x.md` });
    assert.doesNotMatch(p, /mermaid/, `${axis} 档 prompt 不再要求出图`);
  }
});

test('axisPrompt: 不再要求「## 机制详解」（机制档闸已删除，P4b）', () => {
  // 设计 §13 删掉 lintMissingMechanism——prompt 不再要求一个无人检查的字面量。
  for (const axis of ['component', 'HOME']) {
    const p = axisPrompt({ axis, path: `${axis}/x.md`, kind: 'deep' });
    assert.doesNotMatch(p, /##\s*机制详解/);
  }
});

test('axisPrompt: component 轴必须要求小标题分层（实测被重写成 1 个 H3 的 36KB 大段）', () => {
  // theme/flow 早就有 LAYOUT_NOTE，component 轴没有 → auto 档把深度页写成连续大段密集文字。
  // 2026-10-23 实测：threat-intel 的 main.md / metrics_api.md 各 36–38KB，### 小标题只剩 1 个。
  const p = axisPrompt({ axis: 'component', path: 'component/x.md' });
  assert.match(p, /小标题|分层|###/, 'component 轴 prompt 必须要求用 ### 小标题分层');
});

test('qualityGate: 深度页机制档不再设闸（P4b 删除），只保留哨兵/截断兜底', () => {
  const bad = '---\ntitle: T\nsummary: s\n---\n# t\n\n## 概览\n\nx\n\n## 机制档\n\ny\n\n{{LORE_JOURNAL}}\n';
  assert.deepEqual(qualityGate(bad, '', { path: 'component/a.md', kind: 'deep' }), { ok: true });
});

test('axisPrompt: page.instruction 注入「额外要求」段；无指令不变（重写带意图）', () => {
  const withInstr = axisPrompt({ axis: 'component', path: 'component/x.md', instruction: '精简概览段，加个调用例子' });
  assert.match(withInstr, /额外要求/);
  assert.match(withInstr, /精简概览段，加个调用例子/);
  const without = axisPrompt({ axis: 'component', path: 'component/x.md' });
  assert.doesNotMatch(without, /额外要求/);
  assert.doesNotMatch(axisPrompt({ axis: 'component', path: 'component/x.md', instruction: '  ' }), /额外要求/);  // 空白指令不注入
});

// --- runAuto 主流程（P2 新管线：工单 = map 模块；写手只写四段，页体由 finalize 组装）---
import { runAuto } from '../lib/runner.js';
import { finalizeSync } from '../lib/sync.js';
import { mkdtempSync, mkdirSync, writeFileSync as wf, readFileSync as rf, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { appendRewriteRequest, readRewriteRequests, readAutoRuns, readRunnerPid } from '../lib/syncstate.js';

// 四段契约（规格 §8.1）：写手的新输出 = 这一段 JSON，不再是整页 markdown。
const SEGMENTS = {
  summary: '这一页是示例模块',
  analogy: { metaphor: '把模块想成一只抽屉', breaksAt: '抽屉不会互相 import，模块会' },
  thirtySeconds: '三十秒能读懂的一段人话解释。',
  pitfalls: ['改动前先看调用方 @ lib/a.js'],
};
const SEG_TEXT = JSON.stringify(SEGMENTS);
const FAKE_OK = SEG_TEXT;                       // 兼容旧名：新契约的「好输出」= 四段 JSON
const noopSpawn = () => ({ unref() {}, once() {} });

function fakeBackend(name = 'mcode', fn = null) {
  return { name, supportsSchema: true, rewriteSegments: fn ?? (async () => SEG_TEXT) };
}

function moduleOf(id) {
  return {
    id, sources: [id], extracted: true, language: 'js',
    layer: 0, layerName: '入口层', depth: 0, fanIn: 0, fanOut: 0,
    upstream: [], downstream: [], entryScore: 0, reasons: [],
  };
}

function mapFor(ids) {
  return {
    version: 1, generated: { at: '2026-06-10T00:00:00.000Z', sha: null },
    modules: ids.map(moduleOf), edges: [], entryPoints: [], tour: [], unresolved: [],
  };
}

// 页面失败账的 key = page:<moduleId>:<sources 内容哈希>（同一构造器在 lib/runner.js）。
const pageFailureKeyOf = (lore, id) => failureKeyOf({ page: id, sources: [id] }, { store: lore });
// 从 failures.json 里按模块 id 找**当前**哈希 key 的条目（旧 key 留在账上可审计，不能按裸 id 取；
// 同一模块换过源码会有多个 page:<id>:<hash>，当前 key 是最后写入的那个）。
function pageFailureEntry(lore, id) {
  const entries = JSON.parse(rf(join(lore, '.state', 'failures.json'), 'utf8')).entries;
  const keys = Object.keys(entries).filter(k => k.startsWith('page:' + id + ':'));
  const key = keys.length ? keys[keys.length - 1] : undefined;
  return { key, entry: key ? entries[key] : null, entries };
}

// 自动档夹具：真 git 仓库 + .lore/map.json（工单的唯一真源）+ 一个模块源文件。
function autoRepo(ids = ['lib/a.js']) {
  const root = mkdtempSync(join(tmpdir(), 'lore-runner-'));
  execFileSync('git', ['init', '-q'], { cwd: root });
  execFileSync('git', ['config', 'user.email', 't@t'], { cwd: root });
  execFileSync('git', ['config', 'user.name', 't'], { cwd: root });
  mkdirSync(join(root, 'lib'), { recursive: true });
  for (const id of ids) wf(join(root, id), 'export const x = 1;');
  const lore = join(root, '.lore');
  mkdirSync(join(lore, '.state'), { recursive: true });
  wf(join(lore, 'config.yml'), 'axes:\n  component:\n    code_roots: [lib]\n');
  const map = mapFor(ids);
  wf(join(lore, 'map.json'), JSON.stringify(map, null, 2) + '\n');
  execFileSync('git', ['add', '.'], { cwd: root });
  execFileSync('git', ['commit', '-qm', 'init'], { cwd: root });
  return { root, lore, map };
}

const artifactFile = (lore, id = 'lib/a.js') => join(lore, '.state', 'write', ...id.split('/').slice(0, -1), id.split('/').pop() + '.json');
const readArtifact = (lore, id = 'lib/a.js') => {
  const p = artifactFile(lore, id);
  return existsSync(p) ? JSON.parse(rf(p, 'utf8')) : null;
};

test('runAuto: 队列带 instruction → 透传到写手 page.instruction（重写带意图）', async () => {
  const { root, lore } = autoRepo();
  try {
    appendRewriteRequest(join(lore, '.state'), { page: 'lib/a.js', instruction: '精简概览段' });
    let seen;
    const backend = fakeBackend('mcode', async ({ page }) => { seen = page.instruction; return SEG_TEXT; });
    await runAuto(lore, { backend, maxPages: 5, spawnFn: noopSpawn, now: () => new Date('2026-06-10T12:00:00') });
    assert.equal(seen, '精简概览段');
    // 排队的新页写成功即消化队列（否则同一指令下一轮会再跑一次）
    assert.deepEqual(readRewriteRequests(join(lore, '.state')), []);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('runAuto: 排队页置顶——max_pages 截断前先消费用户意图', async () => {
  const { root, lore } = autoRepo(['lib/a.js', 'lib/b.js']);
  try {
    appendRewriteRequest(join(lore, '.state'), { page: 'lib/b.js', instruction: '改 b' });
    const seen = [];
    const backend = fakeBackend('mcode', async ({ page }) => { seen.push(page.module); return SEG_TEXT; });
    await runAuto(lore, { backend, maxPages: 1, spawnFn: noopSpawn, now: () => new Date('2026-06-10T12:00:00') });
    assert.deepEqual(seen, ['lib/b.js']);          // 排队的 b 先于字母序更小的 a
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('runAuto: AI 页只写四段产物（页体等 finalize）+ 轮次历史 + pid 清理 + finalize 触发', async () => {
  const { root, lore } = autoRepo();
  try {
    const spawned = [];
    const backend = fakeBackend();
    const res = await runAuto(lore, { backend, maxPages: 5, now: () => new Date('2026-06-10T12:00:00'),
      spawnFn: (cmd, args) => { spawned.push([cmd, args]); return noopSpawn(); } });
    assert.equal(res.pages.length, 1);
    assert.equal(res.pages[0].ok, true);
    assert.equal(res.pages[0].backend, 'mcode');
    const artifact = readArtifact(lore);
    assert.equal(artifact.page, 'lib/a.js');
    assert.equal(artifact.summary, SEGMENTS.summary);                 // 四段原样落产物
    assert.deepEqual(artifact.analogy, SEGMENTS.analogy);
    assert.equal(artifact.thirtySeconds, SEGMENTS.thirtySeconds);
    assert.deepEqual(artifact.pitfalls, SEGMENTS.pitfalls);
    // 页体不在这里拼：writePage 只落 .state/write/<page>.json，finalize 才组装 8 节页面。
    assert.equal(existsSync(join(lore, 'wiki', 'component', 'lib__a.js.md')), false);
    assert.equal(readAutoRuns(join(lore, '.state')).length, 1);       // 历史
    assert.equal(readRunnerPid(join(lore, '.state')), null);          // pid 清了
    assert.equal(spawned.length, 1);                                  // finalize 触发
    assert.match(spawned[0][1][0], /sync\.js$/);
    assert.equal(spawned[0][1][1], 'finalize');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('runAuto: user-requested 页写成功后队列被消化（新流程的消费点）', async () => {
  const { root, lore } = autoRepo();
  try {
    const at = () => new Date('2026-06-10T12:00:00');
    await runAuto(lore, { backend: fakeBackend(), maxPages: 5, spawnFn: noopSpawn, now: at });
    finalizeSync(lore, '2026-06-10T00:00:00.000Z');                   // 先组装出页（code_sha 盖章）
    assert.equal(existsSync(join(lore, 'wiki', 'component', 'lib__a.js.md')), true);
    appendRewriteRequest(join(lore, '.state'), { page: 'lib/a.js' });  // up-to-date 页 + 排队 = user-requested
    let calls = 0;
    const res = await runAuto(lore, { backend: fakeBackend('mcode', async () => { calls++; return SEG_TEXT; }),
      maxPages: 5, spawnFn: noopSpawn, now: at });
    assert.equal(calls, 1);
    assert.equal(res.pages[0].ok, true);
    assert.deepEqual(readRewriteRequests(join(lore, '.state')), []);   // 队列消化
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('runAuto: 四段校验不过 → 本页失败记 reason，不写产物（fail-closed）', async () => {
  const { root, lore } = autoRepo();
  try {
    const backend = fakeBackend('mcode', async () => '{"summary":"只有一句话"}');
    const res = await runAuto(lore, { backend, maxPages: 5, spawnFn: noopSpawn, now: () => new Date() });
    assert.equal(res.pages[0].ok, false);
    assert.match(res.pages[0].reason, /validation/);
    assert.equal(readArtifact(lore), null);                            // 不许写半页
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('runAuto: 写手抛错 → 该页失败记 reason，不崩', async () => {
  const { root, lore } = autoRepo();
  try {
    const backend = fakeBackend('mcode', async () => { throw new Error('mcode-cli-missing'); });
    const res = await runAuto(lore, { backend, maxPages: 5, spawnFn: noopSpawn, now: () => new Date() });
    assert.equal(res.pages[0].ok, false);
    assert.match(res.pages[0].reason, /mcode-cli-missing/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('runAuto: map-changed 只重算机械段，不叫写手（规格 §10 四类 reason 才调 AI）', async () => {
  const { root, lore } = autoRepo();
  try {
    const at = () => new Date('2026-06-10T12:00:00');
    await runAuto(lore, { backend: fakeBackend(), maxPages: 5, spawnFn: noopSpawn, now: at });
    finalizeSync(lore, '2026-06-10T00:00:00.000Z');
    // 把产物里的地图指纹弄脏 → 工单 reason = map-changed（ai:false），只由 finalize 重算「位置」段。
    const p = artifactFile(lore);
    const art = JSON.parse(rf(p, 'utf8'));
    art.map = { ...art.map, layer: 99 };
    wf(p, JSON.stringify(art, null, 2) + '\n');
    let calls = 0;
    const res = await runAuto(lore, { backend: fakeBackend('mcode', async () => { calls++; return SEG_TEXT; }),
      maxPages: 9, spawnFn: noopSpawn, now: at });
    assert.equal(calls, 0);
    assert.equal(res.pages.length, 0);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('runAuto: blocked 页无条件跳过（工单都不进，更不会调写手）', async () => {
  const { root, lore } = autoRepo();
  try {
    const at = () => new Date('2026-06-10T12:00:00');
    await runAuto(lore, { backend: fakeBackend(), maxPages: 5, spawnFn: noopSpawn, now: at });
    finalizeSync(lore, '2026-06-10T00:00:00.000Z');
    mkdirSync(join(lore, '.state'), { recursive: true });
    wf(join(lore, '.state', 'gates.json'), JSON.stringify({
      version: 1, pages: { 'lib/a.js': { cold_reader: 'blocked', blocked: true, reason: '冷读者连续两次读不懂' } },
    }));
    let calls = 0;
    const res = await runAuto(lore, { backend: fakeBackend('mcode', async () => { calls++; return SEG_TEXT; }),
      maxPages: 9, spawnFn: noopSpawn, now: at });
    assert.equal(calls, 0);
    assert.equal(res.pages.length, 0);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('runAuto: maxPages 截断（0 → 一页不跑）', async () => {
  const { root, lore } = autoRepo();
  try {
    let calls = 0;
    const res = await runAuto(lore, { backend: fakeBackend('mcode', async () => { calls++; return SEG_TEXT; }),
      maxPages: 0, spawnFn: noopSpawn, now: () => new Date() });
    assert.equal(calls, 0);
    assert.equal(res.pages.length, 0);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('runAuto: primary 不可用类错误 → fallback 接管并记录 backend 名', async () => {
  const { root, lore } = autoRepo();
  try {
    const primary = fakeBackend('mcode', async () => { const e = new Error('mcode-cli-missing'); e.unavailable = true; throw e; });
    const fallback = fakeBackend('dsh');
    const res = await runAuto(lore, { backend: primary, fallbackBackends: [fallback], maxPages: 5, spawnFn: noopSpawn, now: () => new Date() });
    assert.equal(res.pages[0].ok, true);
    assert.equal(res.pages[0].backend, 'dsh');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('runAuto: 非不可用类错误（timeout）不 failover', async () => {
  const { root, lore } = autoRepo();
  try {
    let fallbackCalled = false;
    const primary = fakeBackend('mcode', async () => { throw new Error('timeout'); });
    const fallback = fakeBackend('dsh', async () => { fallbackCalled = true; return SEG_TEXT; });
    const res = await runAuto(lore, { backend: primary, fallbackBackends: [fallback], maxPages: 5, spawnFn: noopSpawn, now: () => new Date() });
    assert.equal(res.pages[0].ok, false);
    assert.equal(fallbackCalled, false);
    assert.match(res.pages[0].reason, /timeout/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('runAuto: 账本 I/O 失败（appendCost 抛错）不中断整轮——产物照写、历史照记、finalize 照触发', async () => {
  const { root, lore } = autoRepo();
  try {
    const state = join(lore, '.state');
    mkdirSync(state, { recursive: true });
    mkdirSync(join(state, 'cost.ndjson'), { recursive: true });      // 目录占位 → appendFileSync EISDIR（确定性注入）
    const spawned = [];
    const res = await runAuto(lore, { backend: fakeBackend(), maxPages: 5, now: () => new Date('2026-06-10T12:00:00'),
      spawnFn: (cmd, args) => { spawned.push([cmd, args]); return noopSpawn(); } });
    assert.equal(res.pages[0].ok, true);                              // 页面照写（账本是证据不是运行前提）
    assert.ok(readArtifact(lore));                                    // 四段产物在盘
    assert.equal(readAutoRuns(state).length, 1);                      // 运行历史照记
    assert.equal(spawned.length, 1);                                  // finalize 照触发
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('runAuto: 全链不可用 → 单条 fail 且 reason 带全链 tried', async () => {
  const { root, lore } = autoRepo();
  try {
    const mk = name => fakeBackend(name, async () => { const e = new Error(`${name}-cli-missing`); e.unavailable = true; throw e; });
    const res = await runAuto(lore, { backend: mk('mcode'), fallbackBackends: [mk('dsh')], maxPages: 5, spawnFn: noopSpawn, now: () => new Date() });
    assert.equal(res.pages[0].ok, false);
    assert.match(res.pages[0].reason, /全后端失败\[mcode→dsh\]/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('tickAuto: auto+pending 过期 → spawn runner + 清 pending；notify → 不动', async () => {
  const { tickAuto } = await import('../lib/runner.js');
  const { writeSyncMode, writeAutoPending, readAutoPending } = await import('../lib/syncstate.js');
  const { root, lore } = autoRepo();
  try {
    const state = join(lore, '.state');
    mkdirSync(state, { recursive: true });
    wf(join(state, 'sync.json'), JSON.stringify({ mode: 'auto', debounce_minutes: 0 }));
    writeAutoPending(state, '2026-06-10T00:00:00Z');           // 早已过静默期
    const calls = [];
    const r = tickAuto(lore, { now: new Date('2026-12-14T20:00:00+08:00'), spawnFn: (cmd, args) => { calls.push(args); return { unref() {}, once() {} }; } });
    assert.equal(r.run, true);
    assert.equal(calls.length, 1);
    assert.match(calls[0][0], /runner\.js$/);
    assert.equal(calls[0][1], lore);
    assert.equal(readAutoPending(state), null);                // pending 清了
    // notify 档对照
    writeSyncMode(state, 'notify');
    writeAutoPending(state, '2026-06-10T00:00:00Z');
    assert.equal(tickAuto(lore, { spawnFn: () => { throw new Error('should not spawn'); } }).run, false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('tickAuto: 重写队列非空（无 commit pending）也触发——排队即意图', async () => {
  const { tickAuto } = await import('../lib/runner.js');
  const { appendRewriteRequest: q } = await import('../lib/syncstate.js');
  const { root, lore } = autoRepo();
  try {
    const state = join(lore, '.state');
    mkdirSync(state, { recursive: true });
    wf(join(state, 'sync.json'), JSON.stringify({ mode: 'auto', debounce_minutes: 0 }));
    q(state, { page: 'component/lib.md', now: '2026-06-10T00:00:00Z' });   // 只排队，不 commit
    const calls = [];
    const r = tickAuto(lore, { now: new Date('2026-12-14T20:00:00+08:00'), spawnFn: (cmd, args) => { calls.push(args); return { unref() {}, once() {} }; } });
    assert.equal(r.run, true);
    assert.equal(calls.length, 1);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// --- 轮间冷却以「轮结束」为起点（2026-11-30 threat-intel 27 轮/天事故） ---
import { runEndedAt, tickAuto } from '../lib/runner.js';
import { writeSyncConfig, writeAutoPending, writeSyncMode } from '../lib/syncstate.js';

test('runEndedAt: ended 优先；旧记录用 ts + total_ms 推导；都没有退回 ts', () => {
  assert.equal(runEndedAt(null), null);
  assert.equal(runEndedAt({ ts: '2026-06-10T10:00:00.000Z', ended: '2026-06-10T11:00:00.000Z', total_ms: 1 }), '2026-06-10T11:00:00.000Z');
  assert.equal(runEndedAt({ ts: '2026-06-10T10:00:00.000Z', total_ms: 30 * 60_000 }), '2026-06-10T10:30:00.000Z');
  assert.equal(runEndedAt({ ts: '2026-06-10T10:00:00.000Z' }), '2026-06-10T10:00:00.000Z');
});

test('runAuto: 轮次历史记录 ended（冷却有明确起点）', async () => {
  const { root, lore } = autoRepo();
  try {
    const backend = fakeBackend();
    await runAuto(lore, { backend, maxPages: 5, spawnFn: noopSpawn, now: () => new Date('2026-06-10T12:00:00') });
    const runs = readAutoRuns(join(lore, '.state'));
    assert.equal(runs.length, 1);
    assert.equal(runs[0].ended, new Date('2026-06-10T12:00:00').toISOString());   // 本地时区输入 → ISO
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('tickAuto: 冷却看 ended——50 分钟长轮刚结束 20 分钟时不接下一轮（旧实现会立刻重开）', () => {
  const { root, lore } = autoRepo();
  try {
    const state = join(lore, '.state');
    writeSyncMode(state, 'auto');
    writeSyncConfig(state, { debounce_minutes: 30 });
    const now = Date.now();
    wf(join(state, 'auto-runs.ndjson'),
      JSON.stringify({
        ts: new Date(now - 60 * 60_000).toISOString(),          // 1 小时前开始
        ended: new Date(now - 20 * 60_000).toISOString(),        // 20 分钟前结束（< debounce 30）
        pages: [{ page: 'component/lib.md', ok: true }],
        total_ms: 40 * 60_000,
      }) + '\n');
    writeAutoPending(state, new Date(now - 6 * 60 * 60_000).toISOString());   // pending 很老，必过静默期
    let spawned = false;
    const r = tickAuto(lore, { spawnFn: () => { spawned = true; return { unref() {}, once() {} }; } });
    assert.equal(r.run, false);      // 按 ts 算已过 60 分钟会误放行；按 ended 算 20 分钟 → 拦下
    assert.equal(spawned, false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
// ---------------------------------------------------------------------------
// 首页五屏 S3：自动档纳入 stale 首页（同轮 / 同冷却 / 同成本账）+ 失败三档过滤
// ---------------------------------------------------------------------------
import { BackendError } from '../lib/backend.js';
import { recordFailure } from '../lib/failures.js';

const HOME_SEGMENTS = {
  oneLiner: '把代码变成能读的活文档',
  painPoint: '新人读仓库时不知道从哪开始，也不知道为什么这么设计。',
  users: ['第一次读这个仓库的人', '维护它的开发者'],
  userFlow: [
    { title: '打开首页', desc: '先看一句话定位与它解决的痛点。' },
    { title: '读前 3 步', desc: '顺着阅读路线建立全局印象。' },
    { title: '点模块', desc: '在分层地图里看它用谁、谁用它。' },
    { title: '查决策', desc: '需要为什么时看决策史与锚点。' },
  ],
  dataFlow: [
    { title: '提交', desc: '一次 commit 触发决策捕获。' },
    { title: '记账本', desc: '决策原子追加进 journal。' },
    { title: '画地图', desc: '扫描源码算出模块与依赖。' },
    { title: '写四段', desc: '每个模块只写四小段人话。' },
  ],
};
const HOME_TEXT = JSON.stringify(HOME_SEGMENTS);
// 防编造：合规生成的词元必须都能在材料里找到（README 正文写全这些句子）
const HOME_README = '# demo\n\n' + [
  HOME_SEGMENTS.oneLiner, HOME_SEGMENTS.painPoint, ...HOME_SEGMENTS.users,
  ...HOME_SEGMENTS.userFlow.map(s => s.title + '：' + s.desc),
  ...HOME_SEGMENTS.dataFlow.map(s => s.title + '：' + s.desc),
].join('\n') + '\n';

function autoRepoWithHome(ids = ['lib/a.js'], { mode = 'auto' } = {}) {
  const fx = autoRepo(ids);
  wf(join(fx.root, 'README.md'), HOME_README);
  wf(join(fx.root, 'package.json'), JSON.stringify({ name: 'demo', version: '1.0.0', description: '把代码变成活文档' }));
  mkdirSync(join(fx.lore, '.state'), { recursive: true });
  wf(join(fx.lore, '.state', 'sync.json'), JSON.stringify({ mode }));
  execFileSync('git', ['add', '.'], { cwd: fx.root });
  execFileSync('git', ['commit', '-qm', 'home'], { cwd: fx.root });
  return fx;
}

const homeJson = (lore) => JSON.parse(rf(join(lore, 'wiki', '.home.json'), 'utf8'));
const homeBackend = (onHome) => fakeBackend('mcode', async ({ page }) => {
  if (page?.id === 'home') return onHome();
  return SEG_TEXT;
});

test('runAuto（auto 档）：stale 首页纳入同一轮——写 .home.json、成本账含 home、轮次历史带 home；第二轮缓存命中', async () => {
  const { root, lore } = autoRepoWithHome();
  try {
    let pageCalls = 0;
    let homeCalls = 0;
    const backend = homeBackend(() => {
      homeCalls++;
      return { text: HOME_TEXT, requestedModel: 'm1', actualModel: 'm1' };
    });
    const patched = { ...backend, rewriteSegments: async (args) => {
      if (args?.page?.id !== 'home') pageCalls++;
      return backend.rewriteSegments(args);
    } };
    const at = () => new Date('2026-12-06T12:00:00');
    const res = await runAuto(lore, { backend: patched, maxPages: 5, spawnFn: noopSpawn, now: at });
    assert.equal(pageCalls, 1);
    assert.equal(homeCalls, 1, 'stale 首页必须在同一轮生成');
    assert.equal(res.pages[0].ok, true);
    assert.deepEqual(res.home, { ok: true, cacheHit: false });
    const home = homeJson(lore);
    assert.equal(home.fallback, false);
    assert.deepEqual(home.segments, HOME_SEGMENTS);
    assert.equal(home.writer.backend, 'mcode');
    // 同一本成本账：一页 + 一次首页
    const cost = rf(join(lore, '.state', 'cost.ndjson'), 'utf8').trim().split('\n').map(JSON.parse);
    assert.deepEqual(cost.map(c => c.page).sort(), ['home', 'lib/a.js']);
    assert.equal(readAutoRuns(join(lore, '.state'))[0].home.ok, true);
    // 第二轮：材料没变 → 首页零调用（缓存命中），轮次历史不再带 home
    const res2 = await runAuto(lore, { backend: patched, maxPages: 5, spawnFn: noopSpawn, now: at });
    assert.equal(homeCalls, 1);
    assert.equal(res2.home, undefined);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('runAuto（auto 档）：首页 timeout 首败即停——只调用 1 次，automatic=false 且 advice 非空；下一轮跳过', async () => {
  const { root, lore } = autoRepoWithHome();
  try {
    let homeCalls = 0;
    const backend = homeBackend(() => { homeCalls++; throw new BackendError('mcode timeout', { reasonKind: 'timeout' }); });
    const at = () => new Date('2026-12-06T12:00:00');
    const res = await runAuto(lore, { backend, maxPages: 5, spawnFn: noopSpawn, now: at });
    assert.equal(homeCalls, 1, 'structural 首败即停：绝不自动重试');
    assert.equal(res.home.ok, false);
    assert.equal(res.home.reasonKind, 'timeout');
    const entries = JSON.parse(rf(join(lore, '.state', 'failures.json'), 'utf8')).entries;
    const homeKey = Object.keys(entries).find(k => k.startsWith('home:'));
    assert.match(homeKey, /^home:[0-9a-f]{64}$/, '首页失败 key 必须带材料哈希');
    const entry = entries[homeKey];
    assert.equal(entry.tier, 'structural');
    assert.equal(entry.automatic, false);
    assert.ok(typeof entry.advice === 'string' && entry.advice.length > 0);
    // 下一轮：首页不再调用（停止自动重试），页面照常
    const second = await runAuto(lore, { backend, maxPages: 5, spawnFn: noopSpawn, now: at });
    assert.equal(homeCalls, 1);
    assert.equal(second.home.skipped, true);
    assert.equal(second.home.tier, 'structural');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('runAuto（auto 档）：首页 transient 失败退避 1h——同轮不重试，到期才再试', async () => {
  const { root, lore } = autoRepoWithHome();
  try {
    let homeCalls = 0;
    const backend = homeBackend(() => { homeCalls++; throw new BackendError('mcode exit: boom', { reasonKind: 'backend-exit' }); });
    const t0 = new Date('2026-12-06T12:00:00');
    await runAuto(lore, { backend, maxPages: 5, spawnFn: noopSpawn, now: () => t0 });
    assert.equal(homeCalls, 1);
    const entries = JSON.parse(rf(join(lore, '.state', 'failures.json'), 'utf8')).entries;
    const homeKey = Object.keys(entries).find(k => k.startsWith('home:'));
    assert.match(homeKey, /^home:[0-9a-f]{64}$/);
    const entry = entries[homeKey];
    assert.equal(entry.tier, 'transient');
    assert.equal(entry.automatic, true);
    assert.equal(entry.nextEligibleAt, new Date(t0.getTime() + 3600_000).toISOString());
    // 10 分钟后：仍在退避 → 不调用
    await runAuto(lore, { backend, maxPages: 5, spawnFn: noopSpawn, now: () => new Date(t0.getTime() + 600_000) });
    assert.equal(homeCalls, 1);
    // 退避到期：再试一次
    await runAuto(lore, { backend, maxPages: 5, spawnFn: noopSpawn, now: () => new Date(t0.getTime() + 3600_001) });
    assert.equal(homeCalls, 2);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('runAuto：失败账里 structural 的页在调用写手前被过滤（skipped 带原因），别的页照写', async () => {
  const { root, lore } = autoRepo(['lib/a.js', 'lib/b.js']);
  try {
    // 自动档才做失败过滤（自动重试是 auto 档的能力）；首页纳入也要求 auto 档。
    wf(join(lore, '.state', 'sync.json'), JSON.stringify({ mode: 'auto' }));
    // key 与 runner 同一构造器：page:<id>:<sources 内容哈希>（源码没变 → 仍是同一个失败对象）。
    recordFailure(lore, pageFailureKeyOf(lore, 'lib/a.js'), 'timeout', new Date('2026-12-06T11:00:00Z'));
    const seen = [];
    const backend = fakeBackend('mcode', async ({ page }) => {
      if (page.module !== 'home') seen.push(page.module);
      return SEG_TEXT;
    });
    const res = await runAuto(lore, { backend, maxPages: 9, spawnFn: noopSpawn, now: () => new Date('2026-12-06T12:00:00') });
    assert.deepEqual(seen, ['lib/b.js'], '停止自动重试的页不该再花一次调用');
    assert.deepEqual(res.pages.map(p => p.page), ['lib/b.js']);
    assert.deepEqual(res.skipped.map(s => s.page), ['lib/a.js']);
    assert.equal(res.skipped[0].tier, 'structural');
    assert.ok(res.skipped[0].advice.length > 0);
    assert.equal(readAutoRuns(join(lore, '.state'))[0].skipped[0].page, 'lib/a.js');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('runAuto（auto 档）：页面失败 key 随 sources 内容变——改源码后旧 structural 不再拦，放行一次', async () => {
  const { root, lore } = autoRepo(['lib/a.js']);
  try {
    wf(join(lore, '.state', 'sync.json'), JSON.stringify({ mode: 'auto' }));
    const at = new Date('2026-12-06T12:00:00Z');
    let aCalls = 0;
    const backend = fakeBackend('mcode', async ({ page }) => {
      if (page.module === 'lib/a.js') { aCalls++; throw new BackendError('mcode timeout', { reasonKind: 'timeout' }); }
      return page.module === 'home' ? HOME_TEXT : SEG_TEXT;
    });
    await runAuto(lore, { backend, maxPages: 5, spawnFn: noopSpawn, now: () => at });
    assert.equal(aCalls, 1);
    const first = pageFailureEntry(lore, 'lib/a.js');
    assert.match(first.key, /^page:lib\/a\.js:[0-9a-f]{16}$/);
    assert.equal(first.entry.automatic, false, '源头不成立 → structural 首败即停');

    // 源码没变 → 同一个 key → 继续跳过（不重复烧钱）
    await runAuto(lore, { backend, maxPages: 5, spawnFn: noopSpawn, now: () => at });
    assert.equal(aCalls, 1, '源码不变 → 仍被跳过');

    // 用户按 advice 改了源码（拆模块 / 改实现）→ 前提变了 → 新 key 从 0 开始，放行一次
    wf(join(root, 'lib/a.js'), 'export const x = 2; // 按 advice 改过实现\n');
    assert.notEqual(pageFailureKeyOf(lore, 'lib/a.js'), first.key, '源码变 → key 必须变');
    await runAuto(lore, { backend, maxPages: 5, spawnFn: noopSpawn, now: () => at });
    assert.equal(aCalls, 2, '源码变了 → 自动档必须再试一次');
    const second = pageFailureEntry(lore, 'lib/a.js');
    assert.notEqual(second.key, first.key);
    assert.equal(second.entry.automatic, false);
    // 旧 key 留在账本里可审计，但不再拦新前提
    assert.ok(second.entries[first.key]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('runAuto：术语缺失 → 补候选 + 同轮重跑 1 次成功（自愈），不留下失败记录', async () => {
  const { root, lore } = autoRepo();
  try {
    const gates = {
      version: 1,
      pages: {
        'lib/a.js': {
          warnings: {
            'terminology:lib/a.js:term:黑洞': {
              id: 'terminology:lib/a.js:term:黑洞', gate: 'terminology', key: 'term:黑洞', message: '未解释的行话',
            },
          },
        },
      },
    };
    wf(join(lore, '.state', 'gates.json'), JSON.stringify(gates));
    let calls = 0;
    const backend = fakeBackend('mcode', async () => {
      calls++;
      if (calls === 1) throw new Error('mcode exit: weird');   // 首次失败（不可 failover、非 schema 类）
      return SEG_TEXT;
    });
    const res = await runAuto(lore, { backend, maxPages: 5, spawnFn: noopSpawn, now: () => new Date('2026-12-06T12:00:00') });
    assert.equal(calls, 2, '自愈：补候选后同轮重跑恰好 1 次');
    assert.equal(res.pages[0].ok, true);
    assert.equal(res.healed[0].page, 'lib/a.js');
    assert.equal(res.healed[0].healed, true);
    assert.deepEqual(res.healed[0].added, ['黑洞']);
    assert.equal(existsSync(join(lore, '.state', 'failures.json')), false, '自愈成功后不留失败记录');
    const queued = rf(join(lore, '.state', 'glossary-candidates.ndjson'), 'utf8');
    assert.match(queued, /黑洞/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
// ---------------------------------------------------------------------------
// Stage 2 修复轮：分类只认真实 reasonKind（术语告警不许把 timeout 改写成自愈）
// ---------------------------------------------------------------------------
test('runAuto：timeout + 术语告警 → 仍按 timeout 记账（不重跑、不改写成 glossary-missing）', async () => {
  const { root, lore } = autoRepo();
  try {
    wf(join(lore, '.state', 'gates.json'), JSON.stringify({
      version: 1,
      pages: {
        'lib/a.js': {
          warnings: {
            'terminology:lib/a.js:term:黑洞': { id: 'terminology:lib/a.js:term:黑洞', gate: 'terminology', key: 'term:黑洞', message: '未解释的行话' },
          },
        },
      },
    }));
    let calls = 0;
    const backend = fakeBackend('mcode', async () => { calls++; throw new Error('mcode timeout'); });
    const res = await runAuto(lore, { backend, maxPages: 5, spawnFn: noopSpawn, now: () => new Date('2026-12-06T12:00:00') });
    assert.equal(calls, 1, '真实结构性原因不触发自愈重跑');
    assert.equal(res.pages[0].ok, false);
    assert.deepEqual(res.healed ?? [], [], '真实结构性原因不走自愈：本轮没有 healed 记录');
    const { key, entry } = pageFailureEntry(lore, 'lib/a.js');
    assert.match(key, /^page:lib\/a\.js:[0-9a-f]{16}$/);
    assert.equal(entry.reasonKind, 'timeout', '按真实 reasonKind 记账');
    assert.equal(entry.tier, 'structural');
    assert.equal(entry.automatic, false);
    assert.equal(existsSync(join(lore, '.state', 'glossary-candidates.ndjson')), false, '术语告警不得被当成自愈输入去补候选');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('runAuto：backend-exit（无具体根因）+ 术语告警 → 走自愈一次；重跑仍失败升级 structural', async () => {
  const { root, lore } = autoRepo();
  try {
    wf(join(lore, '.state', 'gates.json'), JSON.stringify({
      version: 1,
      pages: {
        'lib/a.js': {
          warnings: {
            'terminology:lib/a.js:term:黑洞': { id: 'terminology:lib/a.js:term:黑洞', gate: 'terminology', key: 'term:黑洞', message: '未解释的行话' },
          },
        },
      },
    }));
    let calls = 0;
    const backend = fakeBackend('mcode', async () => { calls++; throw new BackendError('mcode exit: boom'); });
    const res = await runAuto(lore, { backend, maxPages: 5, spawnFn: noopSpawn, now: () => new Date('2026-12-06T12:00:00') });
    assert.equal(calls, 2, 'backend-exit 无具体根因（且有术语欠账）→ 补候选后同轮重跑恰好 1 次');
    assert.equal(res.pages[0].ok, false);
    assert.equal(res.healed[0].page, 'lib/a.js');
    assert.equal(res.healed[0].escalated, true);
    const { entry } = pageFailureEntry(lore, 'lib/a.js');
    assert.equal(entry.reasonKind, 'backend-exit', '重跑的失败按真实 reasonKind 记账，不二次改写成术语缺失');
    assert.equal(entry.tier, 'structural', '自愈仍失败 → 升级 structural');
    assert.equal(entry.automatic, false);
    assert.match(rf(join(lore, '.state', 'glossary-candidates.ndjson'), 'utf8'), /黑洞/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// ---------------------------------------------------------------------------
// Stage 1 修复轮：首页失败 key 随材料变 / 人工排队跳过自动闸
// ---------------------------------------------------------------------------
test('runAuto（auto 档）：首页失败 key = home:<材料哈希>——补 README（材料变）后自动档能再试一次', async () => {
  const { root, lore } = autoRepoWithHome();
  try {
    let homeCalls = 0;
    const backend = homeBackend(() => { homeCalls++; throw new BackendError('mcode timeout', { reasonKind: 'timeout' }); });
    const at = () => new Date('2026-12-06T12:00:00');
    await runAuto(lore, { backend, maxPages: 5, spawnFn: noopSpawn, now: at });
    assert.equal(homeCalls, 1);
    const first = JSON.parse(rf(join(lore, '.state', 'failures.json'), 'utf8')).entries;
    const oldKey = Object.keys(first).find(k => k.startsWith('home:'));
    assert.ok(oldKey, '首败必须记在 home:<材料哈希>');
    assert.equal(first[oldKey].automatic, false, 'structural 首败即停');

    // 补完 README → 材料变 → 新 key。旧 key 的 automatic:false 不得拦住新材料（规格 §2.1-3）。
    wf(join(root, 'README.md'), rf(join(root, 'README.md'), 'utf8') + '\n补完 README：说明给谁用。\n');
    await runAuto(lore, { backend, maxPages: 5, spawnFn: noopSpawn, now: at });
    assert.equal(homeCalls, 2, '材料变了 → 新 key 没有失败记录 → 自动档再试一次');
    const second = JSON.parse(rf(join(lore, '.state', 'failures.json'), 'utf8')).entries;
    const keys = Object.keys(second).filter(k => k.startsWith('home:'));
    assert.equal(keys.length, 2, '新旧材料各记各的 key');
    assert.ok(keys.includes(oldKey));
    assert.ok(keys.some(k => k !== oldKey));
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('runAuto（auto 档）：人工排队的页跳过自动闸——automatic:false 也必写一次（人工优先）', async () => {
  const { root, lore } = autoRepo();
  try {
    wf(join(lore, '.state', 'sync.json'), JSON.stringify({ mode: 'auto' }));
    recordFailure(lore, pageFailureKeyOf(lore, 'lib/a.js'), 'timeout', new Date('2026-12-06T11:00:00Z'));   // structural → 自动档停
    appendRewriteRequest(join(lore, '.state'), { page: 'lib/a.js', instruction: '就要现在写' });
    let pageCalls = 0;
    const backend = fakeBackend('mcode', async ({ page }) => {
      if (page.id === 'lib/a.js') pageCalls++;
      return page.id === 'home' ? HOME_TEXT : SEG_TEXT;
    });
    const res = await runAuto(lore, { backend, maxPages: 9, spawnFn: noopSpawn, now: () => new Date('2026-12-06T12:00:00') });
    assert.equal(pageCalls, 1, '排队 = 人工重试：本轮必须写，不被退避闸拦');
    assert.equal(res.pages.find(p => p.page === 'lib/a.js')?.ok, true);
    assert.deepEqual((res.skipped ?? []).filter(s => s.page === 'lib/a.js'), [], '排队页不进 skipped');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('runAuto 日上限（t-95 #5）：自动档调用写入同一 counters，dailyCap=2 时第 3 次被拦 reason=daily-cap', async () => {
  const { root, lore } = autoRepo(['lib/a.js', 'lib/b.js', 'lib/c.js']);
  try {
    const state = join(lore, '.state');
    wf(join(state, 'sync.json'), JSON.stringify({ mode: 'notify', backend: 'mcode' }) + '\n');
    const { defaultSchedule, saveSchedule } = await import('../lib/schedule.js');
    const cfg = defaultSchedule();
    cfg.writers.mcode = { peak: [], timezone: 'Asia/Shanghai' };
    cfg.batch = { pages: 5, maxCalls: 12, consecutiveFailures: 2, dailyCap: 2 };
    saveSchedule(lore, cfg);
    const clock = new Date('2026-12-14T20:00:00+08:00');
    const fakeNow = () => new Date(clock.getTime());
    let calls = 0;
    const backend = fakeBackend('mcode', async () => { calls += 1; return SEG_TEXT; });
    const res = await runAuto(lore, { backend, spawnFn: noopSpawn, now: fakeNow });
    assert.equal(calls, 2, '日上限 2：前两页各 1 次调用');
    assert.equal(res.pages.length, 2);
    assert.equal(res.stopReason, 'daily-cap');
    const { loadPipelineState, pipelineStatus } = await import('../lib/pipeline.js');
    const st = loadPipelineState(lore);
    assert.equal(st.counters.day, '2026-12-14');
    assert.equal(st.counters.calls, 2, '自动档调用写入同一份 counters');
    assert.equal(pipelineStatus(lore, { now: clock }).todayCalls, 2, '与流水线视图同一口径');
    // 第 3 页被日上限拦住：再跑一轮零调用、reason=daily-cap
    let more = 0;
    const res2 = await runAuto(lore, {
      backend: fakeBackend('mcode', async () => { more += 1; return SEG_TEXT; }),
      spawnFn: noopSpawn, now: fakeNow,
    });
    assert.equal(more, 0, '第 3 次调用不发生');
    assert.equal(res2.pages.length, 0);
    assert.equal(res2.stopReason, 'daily-cap');
    assert.equal(loadPipelineState(lore).counters.calls, 2);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
