// test/homeseg.test.js —— 首页 AI 段：schema / prompt 生成 / 双后端同口径校验 / 防编造 / 缓存与失效 / 确定性回退
// 依据：实施计划 §7.3（HOME_SEGMENT_SCHEMA、防编造算法、缓存键 = 真材料哈希）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ALLOWED_TOKENS, CJK_MIN_FIELD_CHARS, CJK_UNCOVERED_MAX, FALLBACK_ONELINER, FALLBACK_PAINPOINT,
  HOME_OUTPUT_SCHEMA, HOME_SEGMENT_SCHEMA, antiFabricationIssues, buildHomeBlocksGuide,
  buildHomeMaterial, buildHomePrompt, changedComponents, cjkCoverage, decisionTitlesForMaterial,
  deterministicHomeSegments, ensureHomeState, generateHome, hasCjk, homeCachePath, homeCopyCoverage,
  homeCopyFields, materialComponents, materialHash, parseHomeSegments, readHomeCache, tokenizeHomeCopy,
  validateHomeSegments,
  writeHomeCache,
} from '../lib/homeseg.js';

const GOOD = {
  oneLiner: '把代码变成能读的活文档',
  painPoint: '新人读仓库时不知道从哪开始，也不知道为什么这么设计，于是只能全文搜索。',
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

// 默认 README 故意包含 GOOD 的每一句：防编造是「只能依据材料」，测试里的合规生成 = 材料里有的句子。
const GOOD_README = '# demo\n\n' + [
  GOOD.oneLiner, GOOD.painPoint, ...GOOD.users,
  ...GOOD.userFlow.map(s => s.title + '：' + s.desc),
  ...GOOD.dataFlow.map(s => s.title + '：' + s.desc),
].join('\n') + '\n';

function repoFixture({ readme = GOOD_README } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'lore-homeseg-'));
  execFileSync('git', ['init', '-q'], { cwd: root });
  execFileSync('git', ['config', 'user.email', 't@t'], { cwd: root });
  execFileSync('git', ['config', 'user.name', 't'], { cwd: root });
  writeFileSync(join(root, 'README.md'), readme);
  writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'demo', version: '1.0.0', description: '把代码变成活文档' }));
  const lore = join(root, '.lore');
  mkdirSync(join(lore, 'wiki'), { recursive: true });
  mkdirSync(join(lore, 'journal'), { recursive: true });
  mkdirSync(join(lore, '.state'), { recursive: true });
  const map = {
    version: 1,
    generated: { at: '2026-12-06T00:00:00Z', sha: 'abc1234' },
    modules: [
      { id: 'lib/a.js', sources: ['lib/a.js'], layer: 0, layerName: '入口层', fanIn: 0, fanOut: 1 },
      { id: 'lib/b.js', sources: ['lib/b.js'], layer: 1, layerName: '编排层', fanIn: 1, fanOut: 0 },
    ],
    edges: [], entryPoints: [], tour: [], unresolved: [],
  };
  writeFileSync(join(lore, 'map.json'), JSON.stringify(map, null, 2) + '\n');
  execFileSync('git', ['add', '.'], { cwd: root });
  execFileSync('git', ['commit', '-qm', 'init'], { cwd: root });
  return { root, lore, map };
}

const fakeBackend = (fn, name = 'mcode') => ({
  name, supportsSchema: true,
  rewriteSegments: fn ?? (async () => ({ text: JSON.stringify(GOOD), requestedModel: 'm', actualModel: 'm' })),
});
const quiet = () => {};

test('HOME_SEGMENT_SCHEMA：计划 §7.3 的字段与长度一字不差（单一真源）', () => {
  const s = HOME_SEGMENT_SCHEMA;
  assert.deepEqual(s.required, ['oneLiner', 'painPoint', 'users', 'userFlow', 'dataFlow']);
  assert.equal(s.additionalProperties, false);
  assert.deepEqual([s.properties.oneLiner.minLength, s.properties.oneLiner.maxLength], [8, 60]);
  assert.deepEqual([s.properties.painPoint.minLength, s.properties.painPoint.maxLength], [20, 120]);
  assert.deepEqual([s.properties.users.minItems, s.properties.users.maxItems], [2, 3]);
  assert.deepEqual([s.$defs.flow.minItems, s.$defs.flow.maxItems], [4, 6]);
  assert.deepEqual([s.$defs.flow.items.properties.title.minLength, s.$defs.flow.items.properties.title.maxLength], [2, 10]);
  assert.deepEqual([s.$defs.flow.items.properties.desc.minLength, s.$defs.flow.items.properties.desc.maxLength], [6, 40]);
  // 后端拿到的 schema 是 $ref 展开后的等价副本（$defs 不支持时的兜底）；长度约束原样。
  assert.equal(HOME_OUTPUT_SCHEMA.$defs, undefined);
  assert.equal(HOME_OUTPUT_SCHEMA.properties.userFlow.type, 'array');
  assert.equal(HOME_OUTPUT_SCHEMA.properties.userFlow.maxItems, 6);
});

test('validateHomeSegments：合法通过；多余字段 / 超长 / 步数 / 缺 desc 全拒（两后端同口径）', () => {
  assert.equal(validateHomeSegments(GOOD).ok, true);
  const bad = [
    { ...GOOD, extra: 'x' },
    { ...GOOD, oneLiner: '太短' },
    { ...GOOD, painPoint: '太短了' },
    { ...GOOD, users: ['只有一个'] },
    { ...GOOD, users: ['a', 'b', 'c', 'd'] },
    { ...GOOD, userFlow: GOOD.userFlow.slice(0, 3) },
    { ...GOOD, userFlow: [...GOOD.userFlow, ...GOOD.userFlow, ...GOOD.userFlow] },
    { ...GOOD, userFlow: [{ title: '太'.repeat(11), desc: '这是一段足够长的描述。' }, ...GOOD.userFlow.slice(1)] },
    { ...GOOD, dataFlow: [{ title: '提交', desc: '短' }, ...GOOD.dataFlow.slice(1)] },
    { ...GOOD, dataFlow: [{ title: '提交' }, ...GOOD.dataFlow.slice(1)] },
    { ...GOOD, dataFlow: [{ title: '提交', desc: '一次 commit 触发捕获。', extra: 1 }, ...GOOD.dataFlow.slice(1)] },
    { ...GOOD, oneLiner: undefined },
  ];
  for (const [i, obj] of bad.entries()) {
    const r = validateHomeSegments(obj);
    assert.equal(r.ok, false, 'case ' + i);
    assert.ok(r.errors.length > 0);
  }
  // 码点计数：40 个汉字的 desc 合法，41 个拒（比 UTF-16 计数更严）
  const long = { ...GOOD, dataFlow: [{ title: '提交', desc: '好'.repeat(40) }, ...GOOD.dataFlow.slice(1)] };
  assert.equal(validateHomeSegments(long).ok, true);
  const tooLong = { ...GOOD, dataFlow: [{ title: '提交', desc: '好'.repeat(41) }, ...GOOD.dataFlow.slice(1)] };
  assert.equal(validateHomeSegments(tooLong).ok, false);
});

test('prompt 由 schema 生成：长度上限来自 schema；README 超长必须标注截断', () => {
  const material = { title: 'demo', description: 'desc', version: '1.0.0', layers: ['入口层'], moduleCount: 2, decisionTitles: ['选 X 弃 Y'], readme: 'R'.repeat(7000), corpus: '' };
  const prompt = buildHomePrompt({ material });
  assert.match(prompt, /至少 8 字，最长 60 字/);
  assert.match(prompt, /至少 20 字，最长 120 字/);
  assert.match(prompt, /4–6 条/);
  assert.match(prompt, /至少 2 字，最长 10 字/);
  assert.match(prompt, /至少 6 字，最长 40 字/);
  assert.match(prompt, /已截断：只给了前 6000 字/);
  assert.match(prompt, /只输出一个 JSON 对象/);
  assert.match(prompt, /材料没说的不要编/);
  assert.doesNotMatch(buildHomePrompt({ material: { ...material, readme: 'short' } }), /已截断/);
  assert.match(buildHomeBlocksGuide(), /=== oneLiner/);
});

test('parseHomeSegments：JSON（含围栏 / 前后解释）与 dsh 文本块兜底', () => {
  assert.deepEqual(parseHomeSegments(JSON.stringify(GOOD)), GOOD);
  assert.deepEqual(parseHomeSegments('说明文字\n' + JSON.stringify(GOOD) + '\n结束'), GOOD);
  const fenced = '\u0060\u0060\u0060json\n' + JSON.stringify(GOOD) + '\n\u0060\u0060\u0060';
  assert.deepEqual(parseHomeSegments(fenced), GOOD);
  const blocks = [
    '=== oneLiner', GOOD.oneLiner,
    '=== painPoint', GOOD.painPoint,
    '=== users', '- ' + GOOD.users[0], '- ' + GOOD.users[1],
    '=== userFlow', ...GOOD.userFlow.map(s => '- ' + s.title + '：' + s.desc),
    '=== dataFlow', ...GOOD.dataFlow.map(s => '- ' + s.title + ': ' + s.desc),
  ].join('\n');
  const parsed = parseHomeSegments(blocks);
  assert.equal(parsed.oneLiner, GOOD.oneLiner);
  assert.deepEqual(parsed.users, GOOD.users);
  assert.deepEqual(parsed.userFlow, GOOD.userFlow);
  assert.deepEqual(parsed.dataFlow, GOOD.dataFlow);
  assert.throws(() => parseHomeSegments(''), /empty/);
  assert.throws(() => parseHomeSegments('没有结构的输出'), /cannot parse/);
});

// ---------------------------------------------------------------------------
// 2026-12-07 实测：node lib/cli.js home .lore（已配写手）产出的正常中文被旧口径整盘拒绝
// （.lore/wiki/.home.json 的 failure.message 里点名 11 个「词元」，每个都是一整句）。
// 仓库里没有落盘原始输出的地方（只剩 failure.message），所以夹具按那份失败信息点名的片段 +
// README 词汇重建；下面的断言证明它就是「旧口径 100% 误杀」的那类真实中文。
// ---------------------------------------------------------------------------
const REAL_CN_OLD_TOKENS = Object.freeze([
  '里的决策沉淀成随', '跟踪的活文档', '接手陌生模块时', '踩坑记录和被压缩掉的上下文里', '只能从头',
  '读活文档的人', '冷启动建框架的', '维护仓库的团队', '骨架并装', '自动落一条带',
]);

const REAL_CN_OUTPUT = {
  oneLiner: '把每次 commit 里的决策沉淀成随 git 跟踪的活文档，人读、agent 查',
  painPoint: '代码会变，但「为什么这么做」总在流失——埋在 commit body、CHANGELOG、踩坑记录和被压缩掉的上下文里。下次再碰这块代码，人和 agent 都得重头 grep、重读、重推理；接手陌生模块时，只能从头。',
  users: ['读活文档的人', '冷启动建框架的 agent', '维护仓库的团队'],
  userFlow: [
    { title: '打开首页', desc: '骨架并装起来' },
    { title: '读前 3 步', desc: '自动落一条带上下文' },
    { title: '点模块', desc: '看模块依赖与上下游' },
    { title: '查决策', desc: '查决策史与锚点' },
  ],
  dataFlow: [
    { title: '提交代码', desc: '一次 commit 触发决策捕获，自动留一条带耐久原子' },
    { title: '记账本', desc: '决策原子追加进 journal，永不覆写，随 git 跟踪' },
    { title: '画地图', desc: '算出代码地图：模块 / 依赖边 / 分层 / 阅读路线，零 AI' },
    { title: 'AI 写四段', desc: '再让 AI 只写四段，页面由引擎拼成 8 个编号节' },
    { title: '引擎拼页', desc: '结构确定性，prose 才交给模型' },
    { title: '浏览器读', desc: '浏览器壳给人看，人读、agent 查' },
  ],
};

// 真实语料：本仓库自己的 README 正文 + description + version（不用自造语料）。
// 注意：这是回归夹具，不是自造样本——README 大改后若覆盖度掉破阈值，先复核夹具与真实输出是否仍同形，
// 别用改阈值来「修绿」。
const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const realRepoMaterial = () => buildHomeMaterial({ repoRoot: REPO_ROOT, map: null, atoms: [], confirmations: [] });

// 旧口径的复刻（本次要修掉的那个）：CJK 连续串 ≥2 字整段当词元、逐字匹配语料。
function legacyVerbatimIssues(segments, corpus) {
  const issues = [];
  for (const { field, text } of homeCopyFields(segments)) {
    for (const m of String(text).matchAll(/[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]{2,}/g)) {
      if (!corpus.includes(m[0])) issues.push({ field, token: m[0] });
    }
  }
  return issues;
}

test('防编造：拉丁/代码词元严格逐字（≥3 字母 / 标识符 / 路径 / 版本号整段比对）', () => {
  // 中文不再切词元（改走覆盖率）；拉丁只留 ≥3 字母的词元，标识符 / 路径 / 版本号整段算一个。
  assert.deepEqual(tokenizeHomeCopy('这是一个 demo 仓库 with AB cd'), ['demo', 'with']);
  assert.deepEqual(tokenizeHomeCopy('见 lib/a.js 的 1.0.0 版本'), ['lib/a.js', '1.0.0']);
  assert.deepEqual(tokenizeHomeCopy('跑 node lib/cli.js home'), ['node', 'lib/cli.js', 'home']);
  assert.deepEqual(tokenizeHomeCopy('AI 与 js 不算'), []);            // 两字母缩写不参与校验
  const corpus = realRepoMaterial().corpus;
  // 材料里有的路径 / 版本号通过（README 里写着 lib/cli.js，package.json 的 version 是 1.0.0）
  const ok = { ...REAL_CN_OUTPUT, dataFlow: [{ title: '提交代码', desc: '跑 node lib/cli.js，版本 1.0.0' }, ...REAL_CN_OUTPUT.dataFlow.slice(1)] };
  assert.deepEqual(antiFabricationIssues(ok, { corpus }).filter((i) => i.kind === 'latin'), []);
});

test('防编造：真实中文（旧口径 100% 误杀的那段）现在必须通过', () => {
  const material = realRepoMaterial();
  const corpus = material.corpus;
  assert.equal(validateHomeSegments(REAL_CN_OUTPUT).ok, true, JSON.stringify(validateHomeSegments(REAL_CN_OUTPUT).errors));
  // 夹具确实是「被拒的那段真实中文」：旧口径必须拒，且拒的正是失败信息点名的片段。
  const legacy = legacyVerbatimIssues(REAL_CN_OUTPUT, corpus);
  assert.ok(legacy.length >= 10, '旧口径应拒 ≥10 个片段，实际 ' + legacy.length);
  for (const fragment of REAL_CN_OLD_TOKENS) {
    assert.ok(legacy.some((i) => i.token.includes(fragment)), '旧口径拒掉的片段里必须有：' + fragment);
  }
  // 新口径：中文走语料 n-gram 覆盖率，这段正常中文整体未覆盖率达标 → 无任何问题。
  const coverage = homeCopyCoverage(REAL_CN_OUTPUT, { corpus });
  assert.ok(coverage.total > 200, '夹具是正常长度的中文输出（' + coverage.total + ' 个中文字）');
  assert.ok(coverage.rate <= CJK_UNCOVERED_MAX, '未覆盖率 ' + (coverage.rate * 100).toFixed(1) + '% 应 ≤ 12%');
  assert.deepEqual(antiFabricationIssues(REAL_CN_OUTPUT, { corpus }), []);
});

test('防编造：同风格中文但把名词换成生造词（「量子加速器」）→ 判失败', () => {
  const corpus = realRepoMaterial().corpus;
  const fabricated = {
    ...REAL_CN_OUTPUT,
    oneLiner: '把每次 commit 里的量子加速器沉淀成随 git 跟踪的活文档，人读、agent 查',
  };
  const issues = antiFabricationIssues(fabricated, { corpus });
  const cjk = issues.filter((i) => i.kind === 'cjk');
  assert.ok(cjk.length > 0, '生造名词必须被判出来');
  assert.ok(cjk.some((i) => i.token.includes('量子加速器')), '未覆盖片段里必须点名：' + JSON.stringify(cjk));
  assert.equal(cjk[0].field, 'oneLiner');
  assert.ok(cjk[0].uncoveredRate > CJK_UNCOVERED_MAX);
});

test('防编造：生造拉丁标识符整体判失败（假函数名 / 假路径）', () => {
  const corpus = realRepoMaterial().corpus;
  const fabricated = {
    ...REAL_CN_OUTPUT,
    oneLiner: '让 fooBarBazQuux 把每次 commit 里的决策沉淀成活文档',
  };
  const latin = antiFabricationIssues(fabricated, { corpus }).filter((i) => i.kind === 'latin');
  assert.deepEqual(latin.map((i) => i.token), ['foobarbazquux']);
  assert.equal(latin[0].field, 'oneLiner');
  // 假路径同理（整段比对，不是拆成 lib / homeseg / js 三个碎片）
  const fakePath = { ...REAL_CN_OUTPUT, dataFlow: [{ title: '提交代码', desc: '实现见 lib/nope/missing.js' }, ...REAL_CN_OUTPUT.dataFlow.slice(1)] };
  assert.deepEqual(antiFabricationIssues(fakePath, { corpus }).filter((i) => i.kind === 'latin').map((i) => i.token), ['lib/nope/missing.js']);
});

test('防编造：未覆盖率略高但不超 12% 仍通过（阈值是比例，不是一刀切）', () => {
  // 语料缺信息的中文：覆盖率掉一点但没掉破 12% → 照常通过；掉破 12% → 失败。
  const corpus = '把决策与架构知识沉淀成随 git 跟踪的活文档，人读和 agent 查，每个页面只写四小段人话';
  const near = cjkCoverage(corpus + '甲乙', { corpus });
  assert.ok(near.rate > 0, '确实有未覆盖字符（不是全命中）');
  assert.ok(near.rate <= CJK_UNCOVERED_MAX);
  assert.deepEqual(antiFabricationIssues({ oneLiner: corpus + '甲乙' }, { corpus }), []);
  const far = cjkCoverage(corpus + '甲乙丙丁戊', { corpus });
  assert.ok(far.rate > CJK_UNCOVERED_MAX);
  assert.ok(antiFabricationIssues({ oneLiner: corpus + '甲乙丙丁戊' }, { corpus }).length > 0, '超阈值必须判失败');
  // 逐字段读数（自测用）：整体率 + 每个字段的率与未覆盖片段
  const coverage = homeCopyCoverage(REAL_CN_OUTPUT, { corpus: realRepoMaterial().corpus });
  assert.equal(coverage.fields.length, 15);
  assert.ok(coverage.fields.every((f) => f.rate >= 0 && f.rate <= 1));
  assert.equal(coverage.fields.some((f) => f.total >= CJK_MIN_FIELD_CHARS && f.rate > CJK_UNCOVERED_MAX), false);
});

test('防编造：允许表命中即算覆盖（虚词 / 通用词不吃覆盖率）', () => {
  const allowedOnly = cjkCoverage('这个项目可以自动生成文档和代码', { corpus: '' });
  assert.equal(allowedOnly.uncovered, 0);
  assert.equal(allowedOnly.rate, 0);
  // 拉丁同理：允许表里的通用词（repo / readme）命中即算覆盖；表里没有长标识符，
  // 所以生造的函数名 / 路径不会被表放过（见上一个用例）。
  assert.deepEqual(antiFabricationIssues({ oneLiner: '见 repo 与 readme' }, { corpus: '' }).filter((i) => i.kind === 'latin'), []);
  assert.equal(ALLOWED_TOKENS.includes('foobarbazquux'), false);
});

test('防编造：只查计划点名的字段（title 不在校验面内）', () => {
  const corpus = realRepoMaterial().corpus;
  const titleOnly = { ...REAL_CN_OUTPUT, userFlow: [{ title: '量子加速器', desc: REAL_CN_OUTPUT.userFlow[0].desc }, ...REAL_CN_OUTPUT.userFlow.slice(1)] };
  assert.deepEqual(antiFabricationIssues(titleOnly, { corpus }), []);
});

test('真材料哈希：README / 描述 / 层名 / 模块数 / 决策标题变了才变；generated.sha 不参与', () => {
  const { root, map } = repoFixture();
  try {
    const m1 = buildHomeMaterial({ repoRoot: root, map, atoms: [], confirmations: [] });
    const m2 = buildHomeMaterial({ repoRoot: root, map, atoms: [], confirmations: [] });
    assert.equal(materialHash(m1), materialHash(m2));
    // generated.sha 每次都变——缓存绝不能因此失效
    const shuffled = { ...map, generated: { at: '2030-01-01T00:00:00Z', sha: 'deadbee' } };
    assert.equal(materialHash(buildHomeMaterial({ repoRoot: root, map: shuffled, atoms: [] })), materialHash(m1));
    writeFileSync(join(root, 'README.md'), '# demo\n\n换了一段 README 正文，讲的是完全不同的东西。\n');
    const m3 = buildHomeMaterial({ repoRoot: root, map, atoms: [] });
    assert.notEqual(materialHash(m3), materialHash(m1));
    assert.deepEqual(changedComponents(materialComponents(m1), materialComponents(m3)), ['readme']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('决策标题：只取 confirmed decision、按 ts 降序去重、最多 10 条', () => {
  const atoms = [];
  for (let i = 0; i < 14; i++) {
    atoms.push({ id: 'd' + i, kind: 'decision', status: 'confirmed', title: '决策 ' + i, ts: '2026-01-' + String(10 + i).padStart(2, '0') + 'T00:00:00Z', why: 'w' });
  }
  atoms.push({ id: 'dup', kind: 'decision', status: 'confirmed', title: '决策 13', ts: '2026-01-01T00:00:00Z', why: 'w' });
  atoms.push({ id: 'draft', kind: 'decision', status: 'draft', title: '草稿不该出现', ts: '2026-01-30T00:00:00Z', why: 'w' });
  atoms.push({ id: 'other', kind: 'rejected', status: 'confirmed', title: 'rejected 不算', ts: '2026-01-30T00:00:00Z', why: 'w' });
  const titles = decisionTitlesForMaterial(atoms, []);
  assert.equal(titles.length, 10);
  assert.equal(titles[0], '决策 13');
  assert.equal(titles.includes('草稿不该出现'), false);
  assert.equal(titles.includes('rejected 不算'), false);
});

test('确定性回退：逐屏内容合法（能过同一个 schema）+ 材料空时明说没有', () => {
  const { root, map } = repoFixture();
  try {
    const withReadme = deterministicHomeSegments(buildHomeMaterial({ repoRoot: root, map, atoms: [] }));
    assert.equal(validateHomeSegments(withReadme).ok, true, JSON.stringify(validateHomeSegments(withReadme).errors));
    assert.equal(withReadme.userFlow.length, 4);
    assert.equal(withReadme.dataFlow.length, 6);
    const emptyRoot = mkdtempSync(join(tmpdir(), 'lore-homeseg-empty-'));
    try {
      const empty = deterministicHomeSegments(buildHomeMaterial({ repoRoot: emptyRoot, map: null, atoms: [] }));
      assert.equal(validateHomeSegments(empty).ok, true, JSON.stringify(validateHomeSegments(empty).errors));
      assert.equal(empty.oneLiner.trim().length > 0, true);
      assert.match(empty.painPoint, /材料不足|没有写/);
      // 极短材料（一个词的 description、空 README）也必须产出能过 schema 的文案
      writeFileSync(join(emptyRoot, 'package.json'), JSON.stringify({ name: 'tiny', description: 'x' }));
      const tiny = deterministicHomeSegments(buildHomeMaterial({ repoRoot: emptyRoot, map: null, atoms: [] }));
      assert.equal(validateHomeSegments(tiny).ok, true, JSON.stringify(validateHomeSegments(tiny).errors));
    } finally { rmSync(emptyRoot, { recursive: true, force: true }); }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('确定性回退：description 不是中文时不截半句（中文回退句，仍能过同一份 schema）', () => {
  const root = mkdtempSync(join(tmpdir(), 'lore-homeseg-fallback-'));
  try {
    const writePkg = (description) => writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'demo', version: '1.0.0', description }));
    // 实测里的真实形态：package.json description 是英文（本仓库就是），旧实现会 clip 成
    // "Repo living-docs / decision-history framework — capture → sy" 这种半句英文，挂在第 1 屏上。
    writeFileSync(join(root, 'README.md'), '# demo\n\nA living-docs framework that captures decisions and renders a wiki.\n');
    writePkg('Repo living-docs / decision-history framework — capture, synthesize and consume');
    const englishOnly = deterministicHomeSegments(buildHomeMaterial({ repoRoot: root, map: null, atoms: [] }));
    assert.equal(englishOnly.oneLiner, FALLBACK_ONELINER);
    assert.equal(hasCjk(englishOnly.oneLiner), true);
    assert.doesNotMatch(englishOnly.oneLiner, /Repo living-docs|framework/);
    assert.equal(englishOnly.painPoint, FALLBACK_PAINPOINT);
    assert.equal(validateHomeSegments(englishOnly).ok, true, JSON.stringify(validateHomeSegments(englishOnly).errors));
    // 中文 description：直接用（不换成回退句）
    writePkg('把代码仓库里的决策沉淀成随 git 跟踪的活文档');
    const chinese = deterministicHomeSegments(buildHomeMaterial({ repoRoot: root, map: null, atoms: [] }));
    assert.equal(chinese.oneLiner, '把代码仓库里的决策沉淀成随 git 跟踪的活文档');
    // 超长的中文 description：在句末标点收口，不硬截半句
    writePkg('把代码仓库里的决策沉淀成随 git 跟踪的活文档。它同时面向人和 agent，缺一不可：架构、决策史与数据流都得讲清，否则读代码的人还得自己 grep。');
    const longChinese = deterministicHomeSegments(buildHomeMaterial({ repoRoot: root, map: null, atoms: [] }));
    assert.equal(longChinese.oneLiner, '把代码仓库里的决策沉淀成随 git 跟踪的活文档。');
    assert.equal([...longChinese.oneLiner].length <= 60, true);
    assert.equal(validateHomeSegments(longChinese).ok, true, JSON.stringify(validateHomeSegments(longChinese).errors));
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('ensureHomeState：无缓存 → 确定性版本 + stale(missing)；材料不变 → stale=false；变了 → staleReason', () => {
  const { root, lore, map } = repoFixture();
  try {
    const material = buildHomeMaterial({ repoRoot: root, map, atoms: [] });
    const first = ensureHomeState({ loreDir: lore, material, warn: quiet });
    assert.equal(first.stale, true);
    assert.deepEqual(first.staleReason, ['missing']);
    const cache = readHomeCache(lore);
    assert.equal(cache.fallback, true);
    assert.equal(validateHomeSegments(cache.segments).ok, true);
    // 材料没变：仍标 stale（因为还没真生成过），但不再误报成分项变化
    const again = ensureHomeState({ loreDir: lore, material, warn: quiet });
    assert.deepEqual(again.staleReason, []);
    // 改了 README → stale + reason=readme
    writeFileSync(join(root, 'README.md'), '# demo\n\nREADME 换了一段内容。\n');
    const changed = ensureHomeState({ loreDir: lore, material: buildHomeMaterial({ repoRoot: root, map, atoms: [] }), warn: quiet });
    assert.equal(changed.stale, true);
    assert.deepEqual(changed.staleReason, ['readme']);
    // 检查是原子的：文件始终是合法 JSON
    assert.equal(typeof JSON.parse(readFileSync(homeCachePath(lore), 'utf8')).segments.oneLiner, 'string');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('generateHome：成功写缓存 + 记录 writer；第二次材料没变 → 缓存命中零调用', async () => {
  const { root, lore, map } = repoFixture();
  try {
    let calls = 0;
    const backend = fakeBackend(async () => { calls++; return { text: JSON.stringify(GOOD), requestedModel: { modelId: 'MiniMax-M3.1-Flash' }, actualModel: { modelId: 'MiniMax-M3.1-Flash' } }; });
    const first = await generateHome({ loreDir: lore, repoRoot: root, backend, map, now: new Date('2026-12-06T10:00:00Z'), warn: quiet });
    assert.equal(first.ok, true);
    assert.equal(first.cacheHit, false);
    assert.equal(calls, 1);
    const cache = readHomeCache(lore);
    assert.equal(cache.fallback, false);
    assert.deepEqual(cache.segments, GOOD);
    assert.equal(cache.writer.backend, 'mcode');
    assert.equal(cache.writer.requested, 'MiniMax-M3.1-Flash');
    const second = await generateHome({ loreDir: lore, repoRoot: root, backend, map, now: new Date('2026-12-06T11:00:00Z'), warn: quiet });
    assert.equal(second.cacheHit, true);
    assert.equal(calls, 1, '材料没变时必须零 AI 调用');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('generateHome：防编造不过 / 不合 schema → 回退确定性版本并报告 reasonKind（不写坏缓存）', async () => {
  const { root, lore, map } = repoFixture();
  try {
    const fabricated = fakeBackend(async () => ({ text: JSON.stringify({ ...GOOD, oneLiner: '量子浏览器把代码变成能读的活文档' }) }));
    const r = await generateHome({ loreDir: lore, repoRoot: root, backend: fabricated, map, now: new Date(), warn: quiet });
    assert.equal(r.ok, false);
    assert.equal(r.failure.reasonKind, 'anti-fabrication');
    const cache = readHomeCache(lore);
    assert.equal(cache.fallback, true);
    assert.equal(validateHomeSegments(cache.segments).ok, true);
    assert.equal(cache.failure.tier, 'structural');
    assert.ok(cache.failure.advice.length > 0);

    const schemaBad = fakeBackend(async () => ({ text: JSON.stringify({ summary: '只有一句话' }) }));
    const r2 = await generateHome({ loreDir: lore, repoRoot: root, backend: schemaBad, map, now: new Date(), warn: quiet });
    assert.equal(r2.ok, false);
    assert.equal(r2.failure.reasonKind, 'schema-invalid');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('generateHome：越界闸与写页同规则——写手改了 .lore 之外的文件即判失败', async () => {
  const { root, lore, map } = repoFixture();
  try {
    const boundaryBreaking = fakeBackend(async () => {
      writeFileSync(join(root, 'outside.txt'), 'oops');
      return { text: JSON.stringify(GOOD) };
    });
    const r = await generateHome({ loreDir: lore, repoRoot: root, backend: boundaryBreaking, map, now: new Date(), warn: quiet });
    assert.equal(r.ok, false);
    assert.equal(r.failure.reasonKind, 'boundary-change');
    assert.match(r.failure.message, /out-of-bound/);
    assert.equal(existsSync(join(lore, 'wiki', '.home.json')), true, '失败也要落确定性版本，页面照常可读');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// ---------------------------------------------------------------------------
// Stage 3 修复轮：cmdHome 旗标纪律 / refreshHome 成本账逐后端
// ---------------------------------------------------------------------------
test('lore home 拒绝未知旗标（不静默忽略）：--foo bar → 用法错误 + exit 1', () => {
  const { root, lore } = repoFixture();
  try {
    const cli = join(dirname(fileURLToPath(import.meta.url)), '..', 'lib', 'cli.js');
    let failed = null;
    try {
      execFileSync(process.execPath, [cli, 'home', '--foo', 'bar'], { cwd: root, stdio: 'pipe' });
    } catch (e) {
      failed = e;
    }
    assert.ok(failed, '未知旗标必须非零退出');
    assert.equal(failed.status, 1);
    assert.match(String(failed.stderr ?? ''), /home does not accept --foo/);
    assert.equal(existsSync(join(lore, 'wiki', '.home.json')), false, '参数错误时不得启动生成');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('refreshHome：成本账按「每个尝试过的后端一行」记（failover 两行，与 writeSync 同口径）', async () => {
  const { refreshHome } = await import('../lib/sync.js');
  const { BackendError } = await import('../lib/backend.js');
  const { root, lore } = repoFixture();
  try {
    const gone = {
      name: 'gone', supportsSchema: true,
      async rewriteSegments() { throw new BackendError('gone-cli-missing', { unavailable: true }); },
    };
    const good = fakeBackend(async () => ({
      text: JSON.stringify(GOOD), requestedModel: 'm', actualModel: 'm',
    }), 'good');
    const at = new Date('2026-12-06T10:00:00Z');
    const r = await refreshHome(lore, { backends: [gone, good], manual: true, now: at, warn: quiet });
    assert.equal(r.ok, true);
    const cost = readFileSync(join(lore, '.state', 'cost.ndjson'), 'utf8').trim().split('\n').map(JSON.parse);
    assert.equal(cost.length, 2, '每个尝试过的后端各一行（不是只留最后一行）');
    assert.deepEqual(cost.map(c => c.backend), ['gone', 'good']);
    assert.deepEqual(cost.map(c => c.ok), [false, true]);
    assert.ok(cost.every(c => c.page === 'home'));
    assert.ok(cost.every(c => typeof c.ms === 'number' && Number.isFinite(c.ms)));
    // 缓存命中 = 零 AI 调用 → 不再记成本行。
    const hit = await refreshHome(lore, { backends: [good], manual: true, now: new Date('2026-12-06T11:00:00Z'), warn: quiet });
    assert.equal(hit.cacheHit, true);
    assert.equal(readFileSync(join(lore, '.state', 'cost.ndjson'), 'utf8').trim().split('\n').length, 2);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('finalize（默认 --no-ai）：写 .home.json + stale 检测；README 改了 stale=true 且成本账本字节不变', async () => {
  const { finalizeSync } = await import('../lib/sync.js');
  const { root, lore, map } = repoFixture();
  try {
    const costPath = join(lore, '.state', 'cost.ndjson');
    const before = existsSync(costPath) ? readFileSync(costPath, 'utf8') : null;
    finalizeSync(lore, '2026-12-06T10:00:00.000Z');
    const first = readHomeCache(lore);
    assert.equal(first.fallback, true, '没有真生成过 → 确定性回退');
    assert.equal(first.stale, true);
    assert.deepEqual(first.staleReason, ['missing']);
    assert.equal(validateHomeSegments(first.segments).ok, true);
    // 一条合格决策都没有时 selectedDecisions 也必须存在（壳端只认这个键，缺了屏 4 就是空白）
    assert.ok('selectedDecisions' in first, '空列表时 selectedDecisions 也不能从 .home.json 里消失');
    assert.ok(Array.isArray(first.selectedDecisions) || Array.isArray(first.selectedDecisions.items));
    const homeMd = readFileSync(join(lore, 'wiki', 'HOME.md'), 'utf8');
    assert.match(homeMd, /## 1 这是什么/);
    assert.equal(existsSync(costPath), before !== null, '零 AI：finalize 不写成本账本');

    // 再跑一次（材料没变）→ stale 归零，不重复写
    finalizeSync(lore, '2026-12-06T10:05:00.000Z');
    assert.deepEqual(readHomeCache(lore).staleReason, []);

    // 改一行 README → finalize 只检测：stale=true（reason=readme），成本账本字节不变
    writeFileSync(join(root, 'README.md'), (readFileSync(join(root, 'README.md'), 'utf8')) + '\n又改了一行。\n');
    finalizeSync(lore, '2026-12-06T10:10:00.000Z');
    const after = readHomeCache(lore);
    assert.equal(after.stale, true);
    assert.deepEqual(after.staleReason, ['readme']);
    const costAfter = existsSync(costPath) ? readFileSync(costPath, 'utf8') : null;
    assert.equal(costAfter, before, '零 AI：成本账本字节不变');

    // 写入口兜底：任何一次写 .home.json 都必须带 selectedDecisions（缺省补空数组）。
    writeHomeCache(lore, { materialHash: after.materialHash, segments: after.segments, fallback: true });
    const normalized = readHomeCache(lore);
    assert.ok('selectedDecisions' in normalized, '写入时缺省也必须补上 selectedDecisions');
    assert.deepEqual(normalized.selectedDecisions, []);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
