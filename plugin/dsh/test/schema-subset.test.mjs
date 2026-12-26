// plugin/dsh/test/schema-subset.test.mjs —— DSH 0.4 工具 schema 子集兼容回归。
// DSH 0.4 的 @deepseek-ai/dsh-tools 只接受受限 JSON Schema 子集（见 assertSupportedJsonSchema）；
// 旧版 lore_impact 在 depth/limit 上带 minimum，会被 0.4 判为不支持的关键字（PTC 类型退化成 unknown）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { makeLoreTools } from '../lib/tools.mjs';
import { createMapFixture } from '../../../test/fixtures/map-fixture.mjs';

const ALLOWED_KEYS = new Set(['type', 'oneOf', 'properties', 'required', 'additionalProperties', 'items', 'enum', 'const', 'description', 'title', 'default', 'examples']);
const ALLOWED_TYPES = new Set(['object', 'array', 'string', 'number', 'integer', 'boolean', 'null']);

function collectUnsupported(node, path, out) {
  if (node === null || typeof node !== 'object' || Array.isArray(node)) {
    out.push(path + ' must be a schema object');
    return;
  }
  for (const key of Object.keys(node)) {
    if (!ALLOWED_KEYS.has(key)) out.push(path + '.' + key + ' is not supported');
  }
  if (Object.hasOwn(node, 'type') && !ALLOWED_TYPES.has(node.type)) out.push(path + '.type is invalid');
  if (node.properties !== undefined) {
    if (node.type !== 'object' || node.properties === null || typeof node.properties !== 'object' || Array.isArray(node.properties)) {
      out.push(path + '.properties requires an object schema');
    } else {
      for (const [key, child] of Object.entries(node.properties)) collectUnsupported(child, path + '.properties.' + key, out);
    }
  }
  if (node.required !== undefined) {
    if (!Array.isArray(node.required) || node.required.some((key) => typeof key !== 'string')) {
      out.push(path + '.required must be a string array');
    } else {
      const declared = node.properties && typeof node.properties === 'object' ? node.properties : {};
      for (const key of node.required) if (!Object.hasOwn(declared, key)) out.push(path + '.required names undeclared property ' + key);
    }
  }
  if (node.additionalProperties !== undefined && typeof node.additionalProperties !== 'boolean') {
    out.push(path + '.additionalProperties must be boolean');
  }
  if (node.items !== undefined) {
    if (node.type !== 'array') out.push(path + '.items requires an array schema');
    collectUnsupported(node.items, path + '.items', out);
  }
  if (node.oneOf !== undefined) {
    if (!Array.isArray(node.oneOf) || node.oneOf.length < 2) out.push(path + '.oneOf needs at least two branches');
    else node.oneOf.forEach((child, index) => collectUnsupported(child, path + '.oneOf[' + index + ']', out));
  }
}

test('八个工具的 parameters 与 output.schema 都落在 DSH 0.4 支持的 JSON Schema 子集内', () => {
  const tools = makeLoreTools({ mapFreshness: { check: async () => {} } });
  assert.equal(tools.length, 8);
  for (const tool of tools) {
    const problems = [];
    collectUnsupported(tool.parameters, tool.name + '.parameters', problems);
    collectUnsupported(tool.output.schema, tool.name + '.output.schema', problems);
    assert.deepEqual(problems, [], tool.name + ' 的 schema 含 DSH 0.4 不支持的关键字：' + problems.join('; '));
  }
});

test('lore_impact 的 depth / limit 不再带 minimum，正整数约束仍由描述与执行层承担', async () => {
  const tools = Object.fromEntries(makeLoreTools({ mapFreshness: { check: async () => {} } }).map((tool) => [tool.name, tool]));
  const props = tools.lore_impact.parameters.properties;
  assert.equal(props.depth.type, 'integer');
  assert.equal(props.limit.type, 'integer');
  assert.equal(Object.hasOwn(props.depth, 'minimum'), false);
  assert.equal(Object.hasOwn(props.limit, 'minimum'), false);
  assert.match(props.depth.description, /正整数/);
  assert.match(props.limit.description, /正整数/);
  const fx = createMapFixture({ modules: [{ id: 'lib/x.js', layer: 1 }] });
  try {
    const bad = await tools.lore_impact.execute({ module: 'lib/x.js', depth: 0 }, { agent: { session: { header: { cwd: fx.root } } } });
    assert.match(bad, /depth must be a positive integer/);
  } finally {
    fx.cleanup();
  }
});

test('插件清单保留 DSH bundle/client 声明并声明合法的 engines.dsh', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(typeof pkg.engines?.dsh, 'string');
  assert.ok(pkg.engines.dsh.trim().length > 0);
  assert.doesNotMatch(pkg.engines.dsh, /workspace:/);
  assert.equal(pkg.dsh?.bundle?.patch, './cordis.patch.yml');
  assert.equal(pkg.dsh?.client?.platform, 'web');
  assert.ok(Array.isArray(pkg.dsh?.client?.inject));
  assert.equal(pkg.exports?.['./client'], './lib/client.js');
});
