// test/runner.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { shouldRunAuto, qualityGate, axisPrompt } from '../lib/runner.js';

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

test('qualityGate: mermaid 坏图拒（复用 lint 第五检）', () => {
  const bad = GOOD_PAGE + '\n```mermaid\nflowchart LR\n  x --> graph["g"]\n```\n';
  assert.match(qualityGate(bad, OLD_PAGE).reason, /mermaid/);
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

test('axisPrompt: 四轴 prompt 关键词正确', () => {
  assert.match(axisPrompt({ axis: 'component', path: 'component/a.md' }), /两档页面标准/);
  assert.match(axisPrompt({ axis: 'theme', path: 'theme/x.md' }), /横切主线/);
  assert.match(axisPrompt({ axis: 'flow', path: 'flow/x.md' }), /端到端/);
  assert.match(axisPrompt({ axis: 'HOME', path: 'HOME.md' }), /LORE_HOME_STATUS/);
  assert.match(axisPrompt({ axis: 'HOME', path: 'HOME.md' }), /本仓库总览/);
  assert.doesNotMatch(axisPrompt({ axis: 'HOME', path: 'HOME.md' }), /Knowledge flow/i);
});

test('axisPrompt: theme/flow 含排版分层要求（小标题/表格，杜绝大段）', () => {
  assert.match(axisPrompt({ axis: 'theme', path: 'theme/x.md' }), /小标题|分层|表格/);
  assert.match(axisPrompt({ axis: 'flow', path: 'flow/x.md' }), /小标题|分层|表格/);
});

test('axisPrompt: lint 判缺图的轴（component/flow）必须在 prompt 里要求出图', () => {
  // 与 lib/lint.js 的 lintMissingDiagram 同口径：component/flow 页缺 mermaid → lint 报红。
  //
  // 钉这条是因为踩过：component 轴的 prompt 漏了出图要求（flow/HOME 都有）→ auto 档重写
  // component 鸟瞰页必然不带图 → lint 报红 → 壳徽标提示排队 → auto 档再重写 → 还是没图。
  // 自我破坏循环（2026-10-19 实测：mal-analyze-cli 的 mal_analyze.md / server.md 被 auto 档
  // 重写后丢了图；threat-intel 的 195 页缺图多半同源）。
  //
  // 不只钉「提到 mermaid」——还钉住约束本身：节点数区间 + 标签里不许裸 " / <。
  // 少一句约束就可能画出 3 节点的图或带裸引号的标签（lint 的 mermaid 检查会报）。
  for (const axis of ['component', 'flow']) {
    const p = axisPrompt({ axis, path: `${axis}/x.md` });
    assert.match(p, /mermaid/, `${axis} 轴 prompt 必须要求出图`);
    assert.match(p, /5.{0,3}15|5 到 15/, `${axis} 轴 prompt 必须给节点数区间`);
    assert.match(p, /裸|" |<|引号/, `${axis} 轴 prompt 必须给标签的转义约束`);
  }
});

test('axisPrompt: 深度页（kind=deep）必须在 prompt 里给出「## 机制详解」字面量', () => {
  // 与 lib/lint.js 的 lintMissingMechanism 同口径：深度页缺「## 机制详解」→ lint 报红。
  //
  // 钉这条是因为踩过：prompt 只说「机制档」而 lint 认字面量「## 机制详解」——两者对不上，
  // 质量门又不管这一项 → auto 档每次重写深度页都把机制档削成别的标题（## 机制档 / ## 架构图）。
  // 2026-10-23 实测：threat-intel 15 个深度页 + mal-analyze-cli 3 个，**全部**是 auto 档重写过的，
  // 机制档内容（400–950 行）还在、只是标题名不对 → lint 报 missing-mechanism 18 条。
  // 与 2026-10-19 修的「出图」是同一个缺陷的另一半：图那半边修了，机制档这半边没修。
  for (const axis of ['component', 'theme']) {
    const p = axisPrompt({ axis, path: `${axis}/x.md`, kind: 'deep' });
    assert.match(p, /##\s*机制详解/, `${axis} 轴深度页 prompt 必须给出「## 机制详解」字面量`);
  }
  // 鸟瞰页不受此约束（lint 对非深度页不查机制档）——别让 prompt 要求一个 lint 不查的东西
  const bird = axisPrompt({ axis: 'component', path: 'component/lib.md' });
  assert.doesNotMatch(bird, /##\s*机制详解/);
});

test('axisPrompt: component 轴必须要求小标题分层（实测被重写成 1 个 H3 的 36KB 大段）', () => {
  // theme/flow 早就有 LAYOUT_NOTE，component 轴没有 → auto 档把深度页写成连续大段密集文字。
  // 2026-10-23 实测：threat-intel 的 main.md / metrics_api.md 各 36–38KB，### 小标题只剩 1 个。
  const p = axisPrompt({ axis: 'component', path: 'component/x.md' });
  assert.match(p, /小标题|分层|###/, 'component 轴 prompt 必须要求用 ### 小标题分层');
});

test('qualityGate: 深度页缺「## 机制详解」→ 判失败（坏页不许写盘）', () => {
  // 质量门是「写盘前」的最后一道闸：机制档被削的页若放行，auto 档等于在持续劣化 wiki。
  const bad = '---\ntitle: T\nsummary: s\n---\n# t\n\n## 概览\n\nx\n\n## 机制档\n\ny\n\n{{LORE_JOURNAL}}\n';
  const r = qualityGate(bad, '', { path: 'component/a.md', kind: 'deep' });
  assert.equal(r.ok, false, '深度页缺「## 机制详解」必须判失败');
  assert.match(r.reason, /机制详解/);
  // 非深度页（鸟瞰页）只要概览档 → 不受此门约束
  const bird = '---\ntitle: T\nsummary: s\n---\n# t\n\n## 概览\n\nx\n\n{{LORE_JOURNAL}}\n';
  assert.equal(qualityGate(bird, '', { path: 'component/lib.md' }).ok, true);
});

test('axisPrompt: page.instruction 注入「额外要求」段；无指令不变（重写带意图）', () => {
  const withInstr = axisPrompt({ axis: 'component', path: 'component/x.md', instruction: '精简概览段，加个调用例子' });
  assert.match(withInstr, /额外要求/);
  assert.match(withInstr, /精简概览段，加个调用例子/);
  const without = axisPrompt({ axis: 'component', path: 'component/x.md' });
  assert.doesNotMatch(without, /额外要求/);
  assert.doesNotMatch(axisPrompt({ axis: 'component', path: 'component/x.md', instruction: '  ' }), /额外要求/);  // 空白指令不注入
});

// --- runAuto 主流程（fake backend 注入，不真调 claude）---
import { runAuto } from '../lib/runner.js';
import { mkdtempSync, mkdirSync, writeFileSync as wf, readFileSync as rf, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { appendRewriteRequest, readRewriteRequests, readAutoRuns, readRunnerPid } from '../lib/syncstate.js';

function autoRepo() {
  const root = mkdtempSync(join(tmpdir(), 'lore-runner-'));
  execFileSync('git', ['init', '-q'], { cwd: root });
  execFileSync('git', ['config', 'user.email', 't@t'], { cwd: root });
  execFileSync('git', ['config', 'user.name', 't'], { cwd: root });
  mkdirSync(join(root, 'lib'), { recursive: true });
  wf(join(root, 'lib', 'a.js'), 'export const x = 1;');
  const lore = join(root, '.lore');
  mkdirSync(join(lore, 'wiki', 'component'), { recursive: true });
  wf(join(lore, 'config.yml'), 'axes:\n  component:\n    code_roots: [lib]\n');
  wf(join(lore, 'wiki', 'component', 'lib.md'),
    '---\ntitle: Lib\nsummary: s\n---\n# Lib\n\n旧正文。\n\n<!-- LORE_JOURNAL:START -->\n- x\n<!-- LORE_JOURNAL:END -->\n');
  execFileSync('git', ['add', '.'], { cwd: root });
  execFileSync('git', ['commit', '-qm', 'init'], { cwd: root });
  return { root, lore };
}

const FAKE_OK = `---\ntitle: Lib\nsummary: better\n---\n# Lib\n\n新正文，质量门要求长度不短于旧文三分之一，这里足够长完全没问题。\n\n<!-- LORE_JOURNAL:START -->\n- x\n<!-- LORE_JOURNAL:END -->\n`;
const noopSpawn = () => ({ unref() {}, once() {} });

test('runAuto: 队列带 instruction → 透传到 backend 的 page.instruction（重写带意图）', async () => {
  const { root, lore } = autoRepo();
  try {
    appendRewriteRequest(join(lore, '.state'), { page: 'component/lib.md', instruction: '精简概览段' });
    let seen;
    const backend = { rewritePage: async ({ page }) => { seen = page.instruction; return FAKE_OK; } };
    await runAuto(lore, { backend, maxPages: 5, spawnFn: noopSpawn, now: () => new Date('2026-06-10T12:00:00') });
    assert.equal(seen, '精简概览段');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('runAuto: 好页写盘+队列移除+历史记录+pid 清理', async () => {
  const { root, lore } = autoRepo();
  try {
    appendRewriteRequest(join(lore, '.state'), { page: 'component/lib.md' });
    let calls = 0;
    const backend = { rewritePage: async () => { calls++; return FAKE_OK; } };
    const res = await runAuto(lore, { backend, maxPages: 5, spawnFn: noopSpawn, now: () => new Date('2026-06-10T12:00:00') });
    assert.equal(calls, 1);                                              // 只有 lib 一页
    assert.equal(res.pages[0].ok, true);
    assert.match(rf(join(lore, 'wiki', 'component', 'lib.md'), 'utf8'), /新正文/);   // 写盘了
    assert.deepEqual(readRewriteRequests(join(lore, '.state')), []);     // 队列消化
    assert.equal(readAutoRuns(join(lore, '.state')).length, 1);          // 历史
    assert.equal(readRunnerPid(join(lore, '.state')), null);             // pid 清了
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('runAuto: 质量门不过 → 页面原样 + reason 入历史', async () => {
  const { root, lore } = autoRepo();
  try {
    const backend = { rewritePage: async () => 'garbage no frontmatter' };
    const res = await runAuto(lore, { backend, maxPages: 5, spawnFn: noopSpawn, now: () => new Date() });
    assert.equal(res.pages[0].ok, false);
    assert.match(res.pages[0].reason, /frontmatter/);
    assert.match(res.pages[0].reason, /head: garbage no frontmatter/);   // 诊断带新页开头片段
    assert.match(rf(join(lore, 'wiki', 'component', 'lib.md'), 'utf8'), /旧正文/);   // 没动
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('runAuto: backend 抛错 → 该页失败记 reason，不崩', async () => {
  const { root, lore } = autoRepo();
  try {
    const backend = { rewritePage: async () => { throw new Error('claude-cli-missing'); } };
    const res = await runAuto(lore, { backend, maxPages: 5, spawnFn: noopSpawn, now: () => new Date() });
    assert.equal(res.pages[0].ok, false);
    assert.match(res.pages[0].reason, /claude-cli-missing/);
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
    const r = tickAuto(lore, { spawnFn: (cmd, args) => { calls.push(args); return { unref() {}, once() {} }; } });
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
    const r = tickAuto(lore, { spawnFn: (cmd, args) => { calls.push(args); return { unref() {}, once() {} }; } });
    assert.equal(r.run, true);
    assert.equal(calls.length, 1);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('runAuto: maxPages 截断', async () => {
  const { root, lore } = autoRepo();
  try {
    const backend = { rewritePage: async () => FAKE_OK };
    const res = await runAuto(lore, { backend, maxPages: 0, spawnFn: noopSpawn, now: () => new Date() });
    assert.equal(res.pages.length, 0);                       // 0 页上限 → 啥都不跑（截断生效）
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('runAuto 扩轴: 非 component 页按 manifest stale≥阈值入单且 stale 降序；低于阈值不入', async () => {
  const root = mkdtempSync(join(tmpdir(), 'lore-runax-'));
  try {
    execFileSync('git', ['init', '-q'], { cwd: root });
    const lore = join(root, '.lore');
    for (const d of ['journal', '.state', 'wiki/component', 'wiki/theme', 'wiki/flow']) mkdirSync(join(lore, d), { recursive: true });
    wf(join(lore, 'config.yml'),
      'axes:\n  component:\n    code_roots: [lib]\n  theme:\n    values:\n    - { id: ioc, desc: d, match: [x] }\n  flow:\n    values:\n    - { id: pipe, spans: [lib] }\n');
    mkdirSync(join(root, 'lib'), { recursive: true });
    wf(join(root, 'lib', 'a.js'), 'export const x = 1;');
    const PAGE = (t, sent) => `---\ntitle: ${t}\nsummary: s\n---\n# ${t}\n\n${sent}\n\n` + '正文足够长一点免截断检查。'.repeat(5);
    wf(join(lore, 'wiki', 'HOME.md'), PAGE('HOME', '{{LORE_HOME_STATUS}}'));
    wf(join(lore, 'wiki', 'theme', 'ioc.md'), PAGE('ioc', '{{LORE_JOURNAL}}'));
    wf(join(lore, 'wiki', 'flow', 'pipe.md'), PAGE('pipe', '{{LORE_JOURNAL}}'));
    wf(join(lore, 'wiki', '.manifest.json'), JSON.stringify({
      generated: 'x', axes: [
        { id: 'HOME', pages: [{ id: 'HOME', path: 'HOME.md', stale: 5 }] },
        { id: 'theme', pages: [{ id: 'ioc', path: 'theme/ioc.md', stale: 40 }] },
        { id: 'flow', pages: [{ id: 'pipe', path: 'flow/pipe.md', stale: 20 }] },
      ],
    }));
    const backend = { rewritePage({ page }) { return Promise.resolve(rf(join(lore, 'wiki', page.path), 'utf8')); } };
    const r = await runAuto(lore, { backend, maxPages: 9, spawnFn: noopSpawn, now: () => new Date() });
    const order = r.pages.map(x => x.page);
    assert.ok(order.includes('theme/ioc.md') && order.includes('flow/pipe.md'));
    assert.ok(!order.includes('HOME.md'));                                       // 5 < 阈值 15
    assert.ok(order.indexOf('theme/ioc.md') < order.indexOf('flow/pipe.md'));    // stale 降序
    for (const p of ['theme/ioc.md', 'flow/pipe.md']) {                          // 原样回吐过门（component/lib 页 fixture 未建，不查它）
      assert.equal(r.pages.find(x => x.page === p)?.ok, true);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('runAuto: primary 不可用类错误 → fallback 接管并记录 backend 名', async () => {
  const { root, lore } = autoRepo();
  try {
    const primary = { name: 'claude', rewritePage: async () => { const e = new Error('claude-cli-missing'); e.unavailable = true; throw e; } };
    const fallback = { name: 'codex', rewritePage: async () => FAKE_OK };
    const res = await runAuto(lore, { backend: primary, fallbackBackends: [fallback], maxPages: 5, spawnFn: noopSpawn, now: () => new Date() });
    assert.equal(res.pages[0].ok, true);
    assert.equal(res.pages[0].backend, 'codex');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('runAuto: 非不可用类错误（timeout）不 failover', async () => {
  const { root, lore } = autoRepo();
  try {
    let fallbackCalled = false;
    const primary = { name: 'claude', rewritePage: async () => { throw new Error('timeout'); } };
    const fallback = { name: 'codex', rewritePage: async () => { fallbackCalled = true; return FAKE_OK; } };
    const res = await runAuto(lore, { backend: primary, fallbackBackends: [fallback], maxPages: 5, spawnFn: noopSpawn, now: () => new Date() });
    assert.equal(res.pages[0].ok, false);
    assert.equal(fallbackCalled, false);
    assert.match(res.pages[0].reason, /timeout/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('runAuto: 账本 I/O 失败（appendCost 抛错）不中断整轮——页面照写、历史照记、finalize 照触发', async () => {
  const { root, lore } = autoRepo();
  try {
    const state = join(lore, '.state');
    mkdirSync(state, { recursive: true });
    mkdirSync(join(state, 'cost.ndjson'), { recursive: true });      // 目录占位 → appendFileSync EISDIR（确定性注入）
    appendRewriteRequest(state, { page: 'component/lib.md' });
    const spawned = [];
    const backend = { rewritePage: async () => FAKE_OK };
    const res = await runAuto(lore, { backend, maxPages: 5, now: () => new Date('2026-06-10T12:00:00'),
      spawnFn: (cmd, args) => { spawned.push([cmd, args]); return { unref() {}, once() {} }; } });
    assert.equal(res.pages[0].ok, true);                              // 页面照写（账本是证据不是运行前提）
    assert.match(rf(join(lore, 'wiki', 'component', 'lib.md'), 'utf8'), /新正文/);
    assert.equal(readAutoRuns(state).length, 1);                      // 运行历史照记
    assert.equal(spawned.length, 1);                                  // finalize 照触发
    assert.equal(spawned[0][0], process.execPath);                    // finalize spawn 形状：spawnFn(execPath, [syncJs, 'finalize', loreDir])
    assert.match(spawned[0][1][0], /sync\.js$/);                       // 脚本路径在 args[0]（不在 cmd）
    assert.equal(spawned[0][1][1], 'finalize');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('runAuto: 全链不可用 → 单条 fail 且 reason 带全链 tried', async () => {
  const { root, lore } = autoRepo();
  try {
    const mk = name => ({ name, rewritePage: async () => { const e = new Error(`${name}-cli-missing`); e.unavailable = true; throw e; } });
    const res = await runAuto(lore, { backend: mk('claude'), fallbackBackends: [mk('codex')], maxPages: 5, spawnFn: noopSpawn, now: () => new Date() });
    assert.equal(res.pages[0].ok, false);
    assert.match(res.pages[0].reason, /全后端不可用\[claude→codex\]/);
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
    const backend = { rewritePage: async () => FAKE_OK };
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
