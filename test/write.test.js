// test/write.test.js —— P2 阶段 1：四段契约 / prompt / 文本兜底 / fail-closed / 越界闸 / 中间产物
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import {
  SEGMENT_SCHEMA, buildPrompt, parseSegments, validateSegments, snapshotRepo,
  assertNoBoundaryChange, writePage, writeArtifactPath, listWriteArtifacts,
  BoundaryChangeError, SegmentValidationError, SegmentParseError, charLength,
} from '../lib/write.js';

function good(extra = {}) {
  return {
    summary: '这个文件管提交后记账',
    analogy: { metaphor: '像超市收银条', breaksAt: '收银条不会汇总成报表' },
    thirtySeconds: '每次提交后自动记一条，不拦你。',
    pitfalls: ['hook 没装就完全不记 @ lib/install.js'],
    ...extra,
  };
}

function run(root, ...args) {
  return execFileSync('git', args, { cwd: root, stdio: 'pipe' }).toString().trim();
}

function gitRepo() {
  const root = mkdtempSync(join(tmpdir(), 'lore-write-'));
  run(root, 'init', '-q');
  run(root, 'config', 'user.email', 't@t');
  run(root, 'config', 'user.name', 't');
  return root;
}

function setup() {
  const root = gitRepo();
  mkdirSync(join(root, 'lib'), { recursive: true });
  writeFileSync(join(root, 'lib', 'a.js'), 'export const x = 1;\n');
  const lore = join(root, '.lore');
  mkdirSync(join(lore, '.state'), { recursive: true });
  writeFileSync(join(lore, 'config.yml'), 'axes:\n  component:\n    code_roots: [lib]\n');
  const map = {
    version: 1,
    generated: { at: '2026-12-04T00:00:00Z', sha: null, extractor: 'builtin-1', cache: { hit: 0, miss: 0, corrupt: false } },
    modules: [{
      id: 'lib/a.js', sources: ['lib/a.js'], extracted: true, language: 'js',
      layer: 0, layerName: '入口层', depth: 0, fanIn: 0, fanOut: 1,
      upstream: [], downstream: ['lib/b.js'], entryScore: 4, reasons: ['根级'],
    }],
    edges: [], entryPoints: [{ module: 'lib/a.js', score: 4, reasons: [] }],
    tour: [{ step: 1, module: 'lib/a.js', why: '入口层 · 从这里读' }],
    unresolved: [],
  };
  writeFileSync(join(lore, 'map.json'), JSON.stringify(map, null, 2) + '\n');
  run(root, 'add', '-A');
  run(root, 'commit', '-qm', 'init');
  return { root, lore, map };
}

function fakeBackend(result, { onCall } = {}) {
  return {
    name: 'fake',
    supportsSchema: true,
    async rewriteSegments(args) {
      if (onCall) await onCall(args);
      return typeof result === 'function' ? result(args) : result;
    },
  };
}

test('SEGMENT_SCHEMA is the spec §8.1 JSON verbatim (single source of truth)', () => {
  assert.deepEqual(SEGMENT_SCHEMA, {
    type: 'object',
    required: ['summary', 'analogy', 'thirtySeconds', 'pitfalls'],
    additionalProperties: false,
    properties: {
      summary: { type: 'string', maxLength: 40 },
      analogy: {
        type: 'object',
        required: ['metaphor', 'breaksAt'],
        additionalProperties: false,
        properties: { metaphor: { type: 'string' }, breaksAt: { type: 'string' } },
      },
      thirtySeconds: { type: 'string', maxLength: 300 },
      pitfalls: { type: 'array', items: { type: 'string', pattern: '@ \\S+$' } },
    },
  });
});

test('validateSegments: valid output passes and is normalized', () => {
  const r = validateSegments(good());
  assert.equal(r.ok, true);
  assert.deepEqual(r.value, good());
});

test('validateSegments: extra top-level field is rejected', () => {
  const r = validateSegments(good({ extra: 'x' }));
  assert.equal(r.ok, false);
  assert.match(r.errors.join(';'), /unexpected field "extra"/);
});

test('validateSegments: extra analogy field is rejected', () => {
  const r = validateSegments(good({ analogy: { metaphor: 'a', breaksAt: 'b', extra: 'c' } }));
  assert.equal(r.ok, false);
  assert.match(r.errors.join(';'), /unexpected field "analogy.extra"/);
});

test('validateSegments: missing breaksAt is rejected', () => {
  const r = validateSegments(good({ analogy: { metaphor: 'a' } }));
  assert.equal(r.ok, false);
  assert.match(r.errors.join(';'), /missing required field "analogy.breaksAt"/);
});

test('validateSegments: summary over 40 chars is rejected (code points)', () => {
  const r = validateSegments(good({ summary: '字'.repeat(41) }));
  assert.equal(r.ok, false);
  assert.match(r.errors.join(';'), /summary is 41 chars/);
  assert.equal(charLength('字'.repeat(40)), 40);
  assert.equal(validateSegments(good({ summary: '字'.repeat(40) })).ok, true);
});

test('validateSegments: thirtySeconds over 300 chars is rejected', () => {
  const r = validateSegments(good({ thirtySeconds: '字'.repeat(301) }));
  assert.equal(r.ok, false);
  assert.match(r.errors.join(';'), /thirtySeconds is 301 chars/);
});

test('validateSegments: pitfall not ending with "@ file" is rejected; valid one passes', () => {
  const bad = validateSegments(good({ pitfalls: ['没有锚点'] }));
  assert.equal(bad.ok, false);
  assert.match(bad.errors.join(';'), /pitfalls\[0\] must end with "@ <file>"/);
  assert.equal(validateSegments(good({ pitfalls: ['有锚点 @ lib/a.js'] })).ok, true);
  assert.equal(validateSegments(good({ pitfalls: [] })).ok, true);
});

test('validateSegments: empty summary / empty metaphor are rejected (fail-closed)', () => {
  assert.equal(validateSegments(good({ summary: '  ' })).ok, false);
  assert.equal(validateSegments(good({ analogy: { metaphor: '', breaksAt: 'b' } })).ok, false);
});

test('parseSegments: JSON, fenced JSON, JSON with prose around it', () => {
  const payload = good();
  assert.deepEqual(parseSegments(JSON.stringify(payload)), payload);
  const fence = String.fromCharCode(96).repeat(3);
  assert.deepEqual(parseSegments(fence + 'json\n' + JSON.stringify(payload) + '\n' + fence), payload);
  assert.deepEqual(parseSegments('说明文字\n' + JSON.stringify(payload) + '\n尾巴'), payload);
});

test('parseSegments: dsh text blocks fallback', () => {
  const text = [
    '=== summary', '这个文件管提交后记账',
    '=== analogy', 'metaphor: 像超市收银条', 'breaksAt: 收银条不会汇总成报表',
    '=== thirtySeconds', '每次提交后自动记一条，不拦你。',
    '=== pitfalls', '- hook 没装就完全不记 @ lib/install.js',
  ].join('\n');
  assert.deepEqual(parseSegments(text), good());
});

test('parseSegments: garbage throws instead of silently returning empty', () => {
  assert.throws(() => parseSegments('完全不是四段'), SegmentParseError);
  assert.throws(() => parseSegments(''), SegmentParseError);
});

test('buildPrompt: framework slice is generated from map + schema (not hand-written)', () => {
  const { map } = setup();
  const prompt = buildPrompt({
    page: {
      module: 'lib/a.js', sources: ['lib/a.js'],
      attachedFiles: ['lib/a.js'], omittedFiles: ['lib/big.js'],
      instruction: '多讲一个坑',
    },
    map,
    glossary: {
      metaphor: '仓库是账本',
      terms: [{ term: 'hook', plain: '提交后自动跑的一段脚本', appearsIn: ['lib/a.js'], sourceHash: 'h1' }],
    },
    previous: { pitfalls: ['旧坑 @ lib/a.js'] },
  }, { format: 'json' });

  assert.match(prompt, /入口层/);
  assert.match(prompt, /路线：第 1 步/);
  assert.match(prompt, /downstream/);
  assert.match(prompt, /hook/);
  assert.match(prompt, /仓库是账本/);
  assert.match(prompt, /上一版坑清单/);
  assert.match(prompt, /旧坑 @ lib\/a\.js/);
  assert.match(prompt, /多讲一个坑/);
  assert.match(prompt, /本模块 1 个文件未附/);
  assert.match(prompt, /最长 40 字/);                 // 由 SEGMENT_SCHEMA.maxLength 生成
  assert.ok(prompt.includes('@ \\S+$'), 'schema pattern must be rendered into the prompt');
  assert.match(prompt, /SEGMENT_SCHEMA/);
});

test('buildPrompt: blocks format for dsh (text fallback)', () => {
  const { map } = setup();
  const prompt = buildPrompt({ page: { module: 'lib/a.js' }, map }, { format: 'blocks' });
  assert.match(prompt, /=== summary/);
  assert.match(prompt, /=== analogy/);
  assert.match(prompt, /metaphor:/);
});

test('snapshotRepo + assertNoBoundaryChange: unchanged repo passes, tracked file change is caught', () => {
  const { root } = setup();
  try {
    const before = snapshotRepo(root, { codeRoots: ['lib'] });
    const same = snapshotRepo(root, { codeRoots: ['lib'] });
    assert.doesNotThrow(() => assertNoBoundaryChange(before, same));
    writeFileSync(join(root, 'lib', 'a.js'), 'export const x = 2;\n');
    const after = snapshotRepo(root, { codeRoots: ['lib'] });
    assert.throws(() => assertNoBoundaryChange(before, after), BoundaryChangeError);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('assertNoBoundaryChange: changes inside .lore are allowed', () => {
  const { root, lore } = setup();
  try {
    const before = snapshotRepo(root, { codeRoots: ['lib'] });
    writeFileSync(join(lore, '.state', 'scratch.txt'), 'x');
    const after = snapshotRepo(root, { codeRoots: ['lib'] });
    assert.doesNotThrow(() => assertNoBoundaryChange(before, after));
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('writePage: writes .lore/.state/write/<page>.json (segments + writer + at), no page file', async () => {
  const { root, lore } = setup();
  try {
    const backend = fakeBackend({ text: JSON.stringify(good()) });
    const r = await writePage({
      loreDir: lore, repoRoot: root, page: { id: 'lib/a.js' }, backend,
      now: () => new Date('2026-12-04T01:02:03Z'),
    });
    assert.equal(r.artifact.page, 'lib/a.js');
    assert.equal(r.artifact.summary, good().summary);
    assert.equal(r.artifact.writer.backend, 'fake');
    assert.equal(r.artifact.at, '2026-12-04T01:02:03.000Z');
    assert.equal(r.artifact.code_sha, run(root, 'rev-parse', '--short', 'HEAD'));
    assert.equal(r.artifact.map.module, 'lib/a.js');
    const artifactPath = writeArtifactPath(lore, 'lib/a.js');
    assert.equal(existsSync(artifactPath), true);
    assert.deepEqual(JSON.parse(readFileSync(artifactPath, 'utf8')).pitfalls, good().pitfalls);
    assert.equal(existsSync(join(lore, 'wiki')), false);       // 页面由 finalize 组装，write 只落中间产物
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('writePage: model replacement is recorded in writer.replaced (never silent)', async () => {
  const { root, lore } = setup();
  try {
    const backend = fakeBackend({
      text: JSON.stringify(good()), requestedModel: 'model-a', actualModel: 'model-b',
    });
    const r = await writePage({ loreDir: lore, repoRoot: root, page: { id: 'lib/a.js' }, backend });
    assert.equal(r.writer.requested, 'model-a');
    assert.equal(r.writer.actual, 'model-b');
    assert.equal(r.writer.replaced, true);
    const backend2 = fakeBackend({ text: JSON.stringify(good()), modelReplacement: 'model-c' });
    const r2 = await writePage({ loreDir: lore, repoRoot: root, page: { id: 'lib/a.js' }, backend: backend2 });
    assert.equal(r2.writer.actual, 'model-c');
    assert.equal(r2.writer.replaced, true);
    const backend3 = fakeBackend({ text: JSON.stringify(good()), requestedModel: 'same', actualModel: 'same' });
    const r3 = await writePage({ loreDir: lore, repoRoot: root, page: { id: 'lib/a.js' }, backend: backend3 });
    assert.equal(r3.writer.replaced, false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('writePage: same model identity (only structuredOutputMode differs) → replaced=false, human labels', async () => {
  const { root, lore } = setup();
  try {
    // dogfood 现场：requested = { providerId, modelId, variant }；actual 只多了执行细节
    // structuredOutputMode: 'native_strict'。身份相同就不算替换，也绝不渲染成 [object Object]。
    const requested = { providerId: 'minimax', modelId: 'MiniMax-M3.1-Flash', variant: 'thinking' };
    const actual = { ...requested, structuredOutputMode: 'native_strict' };
    const backend = fakeBackend({ text: JSON.stringify(good()), requestedModel: requested, actualModel: actual });
    const r = await writePage({ loreDir: lore, repoRoot: root, page: { id: 'lib/a.js' }, backend });
    assert.equal(r.writer.replaced, false);
    assert.equal(r.writer.requested, 'MiniMax-M3.1-Flash（thinking）');
    assert.equal(r.writer.actual, 'MiniMax-M3.1-Flash（thinking）');
    assert.doesNotMatch(JSON.stringify(r.artifact), /\[object Object\]/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('writePage: a genuinely different model → replaced=true and both human names are visible', async () => {
  const { root, lore } = setup();
  try {
    const requested = { providerId: 'minimax', modelId: 'MiniMax-M3.1-Flash', variant: 'thinking' };
    const actual = { providerId: 'minimax', modelId: 'MiniMax-M4', variant: 'max' };
    const backend = fakeBackend({ text: JSON.stringify(good()), requestedModel: requested, actualModel: actual });
    const r = await writePage({ loreDir: lore, repoRoot: root, page: { id: 'lib/a.js' }, backend });
    assert.equal(r.writer.replaced, true);
    assert.equal(r.writer.requested, 'MiniMax-M3.1-Flash（thinking）');
    assert.equal(r.writer.actual, 'MiniMax-M4（max）');
    assert.doesNotMatch(JSON.stringify(r.artifact), /\[object Object\]/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('writePage: out-of-bound write → this page fails, no artifact is written', async () => {
  const { root, lore } = setup();
  try {
    let calls = 0;
    const backend = fakeBackend({ text: JSON.stringify(good()) }, {
      async onCall({ repoRoot }) {
        calls++;
        writeFileSync(join(repoRoot, 'lib', 'a.js'), 'export const x = 999;\n');
      },
    });
    await assert.rejects(
      writePage({ loreDir: lore, repoRoot: root, page: { id: 'lib/a.js' }, backend }),
      e => e instanceof BoundaryChangeError && /lib\/a\.js/.test(e.message),
    );
    assert.equal(calls, 1);
    assert.equal(existsSync(writeArtifactPath(lore, 'lib/a.js')), false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('writePage: backend failure still runs the boundary gate (out-of-bound wins, no artifact)', async () => {
  const { root, lore } = setup();
  try {
    const backend = {
      name: 'broken', supportsSchema: true,
      async rewriteSegments() {
        writeFileSync(join(root, 'lib', 'a.js'), 'export const x = 7;\\n');
        throw new Error('backend exploded');
      },
    };
    await assert.rejects(
      writePage({ loreDir: lore, repoRoot: root, page: { id: 'lib/a.js' }, backend }),
      e => e instanceof BoundaryChangeError,
    );
    assert.equal(existsSync(writeArtifactPath(lore, 'lib/a.js')), false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('writePage: invalid segments → fail-closed, no artifact', async () => {
  const { root, lore } = setup();
  try {
    const backend = fakeBackend({ text: JSON.stringify({ ...good(), extra: 1 }) });
    await assert.rejects(
      writePage({ loreDir: lore, repoRoot: root, page: { id: 'lib/a.js' }, backend }),
      e => e instanceof SegmentValidationError && /unexpected field "extra"/.test(e.message),
    );
    assert.equal(existsSync(writeArtifactPath(lore, 'lib/a.js')), false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('writePage: dsh-style text blocks go through the same schema validation', async () => {
  const { root, lore } = setup();
  try {
    const blocks = [
      '=== summary', good().summary,
      '=== analogy', 'metaphor: 像超市收银条', 'breaksAt: 收银条不会汇总成报表',
      '=== thirtySeconds', good().thirtySeconds,
      '=== pitfalls', '- hook 没装就完全不记 @ lib/install.js',
    ].join('\n');
    const backend = { name: 'dsh-like', supportsSchema: false, rewriteSegments: async () => ({ text: blocks }) };
    const r = await writePage({ loreDir: lore, repoRoot: root, page: { id: 'lib/a.js' }, backend });
    assert.deepEqual(r.artifact.pitfalls, good().pitfalls);
    assert.equal(listWriteArtifacts(lore)['lib/a.js'].summary, good().summary);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('writePage: missing map.json fails loudly (no silent fallback)', async () => {
  const { root, lore } = setup();
  try {
    rmSync(join(lore, 'map.json'));
    await assert.rejects(
      writePage({ loreDir: lore, repoRoot: root, page: { id: 'lib/a.js' }, backend: fakeBackend({ text: JSON.stringify(good()) }) }),
      /map\.json missing/,
    );
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('writePage: source attachment over the byte budget is explicitly reported in the prompt', async () => {
  const { root, lore } = setup();
  try {
    writeFileSync(join(root, 'lib', 'b.js'), 'x'.repeat(200));
    run(root, 'add', '-A'); run(root, 'commit', '-qm', 'b');
    const map = JSON.parse(readFileSync(join(lore, 'map.json'), 'utf8'));
    map.modules[0].sources = ['lib/a.js', 'lib/b.js'];
    writeFileSync(join(lore, 'map.json'), JSON.stringify(map, null, 2) + '\n');
    let seenPrompt = '';
    const backend = fakeBackend({ text: JSON.stringify(good()) }, {
      async onCall({ prompt }) { seenPrompt = prompt; },
    });
    await writePage({ loreDir: lore, repoRoot: root, page: { id: 'lib/a.js' }, backend, maxSourceBytes: 120 });
    assert.match(seenPrompt, /本模块 1 个文件未附/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
