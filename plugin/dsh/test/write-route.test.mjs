// plugin/dsh/test/write-route.test.mjs —— 写手桥端点 POST /dsh-lore/write（计划 §7.36 / t-76）。
//
// 零网络：fake req/res + 假 llm（记录每次 llm.stream 调用）。覆盖 S1 的四条验收：
//   ① 成功路径：所有 type:'text' 块按序拼接后原样返回；请求形状照抄宿主 llm.stream 契约；
//   ② 无 llm / 无 model 都返回**结构化失败**（reason:'no-llm' / 'no-model'），不用 5xx；
//      t-83 / S2 起：没给 model 时先取宿主默认模型（第一个 provider 的第一个 model）；
//      取不到 → no-model 且**零 stream 调用**；只回 finish 块 → empty-answer 且 stopReason 原样透出。
//   ③ 三道闸（令牌 / 同源 / content-type）与请求体超限 → 400 且**零 llm 调用**（用假 llm 计数断言）；
//   ④ 探活 probe 也是零 llm 调用（探测不能烧钱）。
// 另附：parseWriterModel / writerTokenMatches 的纯函数细节，以及非 POST 405 / 非本路径 404。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  START_ROUTE_PATH, WRITE_BODY_LIMIT_BYTES, WRITE_ROUTE_PATH, WRITER_TOKEN_HEADER,
  LLM_MODELS_ROUTE_PATH, LLM_MODELS_LIMIT,
  handleStartRoute, handleWriteRoute, handleLlmModelsRoute, parseWriterModel, startSyncWrite, writerTokenMatches,
} from '../lib/panel-route.mjs';
// 写手桥的装配面（计划 §7.36 / t-76）：令牌、宿主 llm 判定、env 注入、端点注册。
import { apply, WRITER_TOKEN, bridgeUrlFromRequest, hostLlm, writerBridgeEnvFor } from '../lib/index.mjs';

const TOKEN = 'tok-3f9a1c';
const HOST = '127.0.0.1:57968';
const ORIGIN = 'http://' + HOST;

function fakeRes() {
  return {
    statusCode: 0,
    headers: {},
    body: null,
    setHeader(name, value) { this.headers[String(name).toLowerCase()] = value; },
    end(body) { this.body = body; },
    json() { return this.body == null ? null : JSON.parse(this.body); },
  };
}

// 假请求：headers 是普通对象（headerValue 两种形态都认）；body 走真实的 async iterable，
// 所以「请求体超限」用例走的是**生产路径**（readStartBody 的限长逻辑），不是测试里自己判。
function fakeReq({ method = 'POST', url = WRITE_ROUTE_PATH, headers = {}, body = '', trailer = null } = {}) {
  const merged = Object.assign({
    'content-type': 'application/json',
    origin: ORIGIN,
    host: HOST,
    [WRITER_TOKEN_HEADER]: TOKEN,
  }, headers);
  // null 值 = 「这个头不存在」（便于测缺令牌 / 缺 Origin）。
  for (const key of Object.keys(merged)) if (merged[key] === null) delete merged[key];
  const chunks = [];
  if (body !== '') chunks.push(Buffer.from(String(body), 'utf8'));
  if (trailer) chunks.push(Buffer.from(String(trailer), 'utf8'));
  const req = { method, url, headers: merged };
  req[Symbol.asyncIterator] = async function* iterate() {
    for (const chunk of chunks) yield chunk;
  };
  return req;
}

// 假 llm：记录每次 stream 的请求；chunks 按序吐出（可混入非 text 块），throwError 模拟宿主拒绝。
// providers / models 模拟宿主模型目录（t-83 / S2 的默认模型解析用）：数组 = 直接返回，
// 函数 = 原样挂上（便于注入「抛错」）。
function fakeLlm({ chunks = [], throwError = null, providers = null, models = null } = {}) {
  const calls = [];
  const llm = {
    calls,
    stream(request) {
      calls.push(request);
      return (async function* emit() {
        if (throwError) throw throwError;
        for (const chunk of chunks) yield chunk;
      })();
    },
  };
  if (typeof providers === 'function') llm.listProviders = providers;
  else if (Array.isArray(providers)) llm.listProviders = () => providers;
  if (typeof models === 'function') llm.listModels = models;
  return llm;
}

async function callWrite(options, request) {
  const res = fakeRes();
  await handleWriteRoute(request, res, Object.assign({ token: TOKEN }, options));
  return res;
}

const okBody = (body) => JSON.stringify(body);

test('写手桥成功路径：type:text 块按序拼接；请求形状照抄宿主 llm.stream 契约', async () => {
  const llm = fakeLlm({
    chunks: [
      { type: 'text', text: '{"summary":"一句话，' },
      { type: 'reasoning', text: '（这段不该进页面文本）' },
      { type: 'text', text: '够短"}' },
      null,
      'not-an-object',
    ],
  });
  const res = await callWrite({ llm }, fakeReq({
    body: okBody({ prompt: '请写四段', system: '你是写手', model: 'deepseek-official/deepseek-flash', effort: 'high' }),
  }));

  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.json(), { ok: true, text: '{"summary":"一句话，够短"}' });
  assert.equal(llm.calls.length, 1, '一次请求只该调一次 llm.stream');
  const request = llm.calls[0];
  assert.equal(request.sessionId, 'dsh-lore-writer');
  assert.equal(request.purpose, 'lore-write');
  assert.equal(request.provider, 'deepseek-official', 'model 形如 provider/model → 拆成两段');
  assert.equal(request.model, 'deepseek-flash');
  assert.equal(request.reasoningEffort, 'high', '设置页的思考强度透传为宿主的 reasoningEffort');
  assert.equal(request.system, '你是写手');
  assert.deepEqual(request.messages, [{
    role: 'user',
    content: [{ type: 'text', text: '请写四段' }],
    source: { kind: 'user' },
  }]);
});

// 计划 §7.40-2（真机缺陷②）：桥「成功收完流」但正文是空的——真机里只回了 reasoning，
// 上游拿到 {ok:true, text:""} 就把空答案当答案。桥侧必须自己判失败，并把块类型计数带回去。
test('写手桥：只回 reasoning / 空白正文 / 空流 → 200 {ok:false, reason:\'empty-answer\'} + 块类型计数', async () => {
  // 显式给模型：本用例只测「空答案判定」，不掺默认模型解析（那条另有专门用例）。
  const MODEL = 'deepseek-official/deepseek-flash';
  // ① 只回 reasoning（一个字正文都没有）
  const reasoningOnly = fakeLlm({
    chunks: [
      { type: 'reasoning', text: '先想想……' },
      { type: 'reasoning', text: '再想想……' },
    ],
  });
  const res = await callWrite({ llm: reasoningOnly }, fakeReq({ body: okBody({ prompt: '写一页', model: MODEL }) }));
  assert.equal(res.statusCode, 200, '空答案是结构化失败，不是 5xx');
  assert.deepEqual(res.json(), {
    ok: false, reason: 'empty-answer', chunkTypes: { reasoning: 2 }, chars: 0,
  });

  // ② 有 text 块但正文全是空白 → 同一判定（trim 后为空）
  const blank = fakeLlm({ chunks: [{ type: 'text', text: '   \n\t ' }] });
  const blankBody = (await callWrite({ llm: blank }, fakeReq({ body: okBody({ prompt: '写一页', model: MODEL }) }))).json();
  assert.equal(blankBody.ok, false);
  assert.equal(blankBody.reason, 'empty-answer');
  assert.equal(blankBody.chunkTypes.text, 1);
  assert.equal(blankBody.chars, 6, '空白也有字符数：诊断要能区分「没正文」与「根本没有块」');

  // ③ 空流（宿主什么都没吐）也是空答案：chunkTypes 是空对象——计数确实做过了，不是漏记
  const emptyBody = (await callWrite({ llm: fakeLlm({ chunks: [] }) }, fakeReq({ body: okBody({ prompt: '写一页', model: MODEL }) }))).json();
  assert.deepEqual(emptyBody, { ok: false, reason: 'empty-answer', chunkTypes: {}, chars: 0 });
});

// ————————— t-87：正文块形状兼容（真机 2026-12-12：宿主发 text-delta，旧收集器只认 text）—————————
//
// 真机读数：POST /api/ask/ai → {ok:false, reason:'empty-answer', detail:{chunkTypes:{
//   'block-start':2,'reasoning-delta':94,'block-end':2,'text-delta':26,usage:1,finish:1}}}
// 即正文是 26 段 text-delta 增量块。下面五条钉死收集口径：text-delta 与旧 text 都进正文、
// reasoning(-delta) 只计数、字段名兜底（text → delta → deltaText）、只有 reasoning 仍是空答案。
test('写手桥：只发 text-delta（多段增量块）→ ok:true 且正文按序拼接', async () => {
  const llm = fakeLlm({
    chunks: [
      { type: 'block-start' },
      { type: 'reasoning-delta', text: '（思考过程不进正文）' },
      { type: 'text-delta', text: '{"summary":' },
      { type: 'text-delta', text: '"一句话，' },
      { type: 'text-delta', text: '够短"}' },
      { type: 'block-end' },
      { type: 'usage', tokens: 12 },
      { type: 'finish' },
    ],
  });
  const res = await callWrite({ llm }, fakeReq({ body: okBody({ prompt: '写一页', model: 'p1/m1' }) }));
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.json(), { ok: true, text: '{"summary":"一句话，够短"}', textDeltaKeys: ['type', 'text'] },
    '真机 26 段 text-delta 必须逐段拼进正文，不能只剩空答案；成功路径也带键名（t-88）');
});

test('写手桥：只发旧形状 type:text → 仍 ok:true（向后兼容）', async () => {
  const llm = fakeLlm({
    chunks: [
      { type: 'text', text: '{"summary":"旧形状' },
      { type: 'reasoning', text: '不要这段' },
      { type: 'text', text: '仍然有效"}' },
    ],
  });
  const res = await callWrite({ llm }, fakeReq({ body: okBody({ prompt: '写一页', model: 'p1/m1' }) }));
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.json(), { ok: true, text: '{"summary":"旧形状仍然有效"}' });
});

test('写手桥：reasoning-delta + text-delta 混合 → 正文只含 text 部分', async () => {
  const llm = fakeLlm({
    chunks: [
      { type: 'reasoning-delta', text: '先想想（不该进正文）' },
      { type: 'text-delta', text: '正文一' },
      { type: 'reasoning-delta', text: '再想想（不该进正文）' },
      { type: 'text-delta', text: '正文二' },
      { type: 'finish' },
    ],
  });
  const res = await callWrite({ llm }, fakeReq({ body: okBody({ prompt: '写一页', model: 'p1/m1' }) }));
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.json(), { ok: true, text: '正文一正文二', textDeltaKeys: ['type', 'text'] },
    'reasoning-delta 只计数，绝不拼进页面文本');
});

test('写手桥：只发 reasoning-delta → 200 empty-answer 且 chunkTypes 正确', async () => {
  const llm = fakeLlm({
    chunks: [
      { type: 'reasoning-delta', text: '想了一堆' },
      { type: 'reasoning-delta', text: '还是没写正文' },
      { type: 'finish' },
    ],
  });
  const res = await callWrite({ llm }, fakeReq({ body: okBody({ prompt: '写一页', model: 'p1/m1' }) }));
  assert.equal(res.statusCode, 200, '空答案是结构化失败，不是 5xx');
  assert.deepEqual(res.json(), {
    ok: false,
    reason: 'empty-answer',
    chunkTypes: { 'reasoning-delta': 2, finish: 1 },
    chars: 0,
  }, 'chunkTypes 要能区分「只有 reasoning」与「有 text-delta 但字段读错」');
});

test('写手桥：text-delta 的正文在 delta / deltaText 字段 → 仍能取到（形状兜底，text 优先）', async () => {
  const llm = fakeLlm({
    chunks: [
      { type: 'text-delta', delta: '兜底' },
      { type: 'text-delta', deltaText: '字段' },
      { type: 'text-delta', text: '优先', delta: '忽略' },
    ],
  });
  const res = await callWrite({ llm }, fakeReq({ body: okBody({ prompt: '写一页', model: 'p1/m1' }) }));
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.json(), {
    ok: true, text: '兜底字段优先', textDeltaKeys: ['type', 'delta', 'deltaText', 'text'],
  }, '字段名按 text → delta → deltaText 取第一个字符串；同一块有 text 时以 text 为准（不重复拼）');
});

// t-87 取证：text-delta 收到了却拼不出正文 = 字段名猜错。此时只回**键名**（最多 3 块），绝不回内容。
test('写手桥：text-delta 但字段名全不认识 → empty-answer + sampleChunkKeys（仅键名，最多 3 块）', async () => {
  const llm = fakeLlm({
    chunks: [
      { type: 'text-delta', content: 'SECRET-1' },
      { type: 'text-delta', value: 'SECRET-2' },
      { type: 'text-delta', body: 'SECRET-3' },
      { type: 'text-delta', content: 'SECRET-4' },
    ],
  });
  const res = await callWrite({ llm }, fakeReq({ body: okBody({ prompt: '写一页', model: 'p1/m1' }) }));
  assert.equal(res.statusCode, 200);
  const body = res.json();
  assert.equal(body.ok, false);
  assert.equal(body.reason, 'empty-answer');
  assert.equal(body.chunkTypes['text-delta'], 4);
  assert.equal(body.sampleChunkKeys.length, 3, '样本块最多 3 个');
  assert.deepEqual(body.sampleChunkKeys[0], ['type', 'content'], '只回键名，便于定位字段名');
  assert.equal(JSON.stringify(body).includes('SECRET'), false, 'sampleChunkKeys 绝不带内容');
});

// ————————— t-88：textDeltaKeys（成功/失败都带；前 3 个 text-delta 块的键名并集，绝无值）—————————
//
// 真机读数（2026-12-12 重启后）：chunkTypes 里 text-delta 有 28 段，正文却仍是空，sampleChunkKeys
// 只出现在失败路径、且引擎以前只透 chunkTypes——所以「宿主到底把正文放在哪个键」无从查证。
// 这里把**键名并集**补成成功与失败都带的读数（只是键名，绝不带值），供上游一路透到 HTTP 响应。
test('写手桥 t-88：text-delta 键名全不认识 → empty-answer + textDeltaKeys（仅键名，不含任何文本值）', async () => {
  const llm = fakeLlm({
    chunks: [
      { type: 'text-delta', value: 'SECRET-A' },
      { type: 'text-delta', value: 'SECRET-B' },
      { type: 'finish' },
    ],
  });
  const res = await callWrite({ llm }, fakeReq({ body: okBody({ prompt: '写一页', model: 'p1/m1' }) }));
  assert.equal(res.statusCode, 200);
  const body = res.json();
  assert.equal(body.ok, false, '正文仍是空 → 空答案（t-87 的判据不变，本轮只加诊断）');
  assert.equal(body.reason, 'empty-answer');
  assert.deepEqual(body.textDeltaKeys, ['type', 'value'],
    '前 3 个 text-delta 块 Object.keys() 的并集（去重、首见顺序）');
  assert.deepEqual(body.sampleChunkKeys, [['type', 'value'], ['type', 'value']], '原有样本块语义不变');
  assert.equal(JSON.stringify(body).includes('SECRET'), false, 'textDeltaKeys 绝不带值');
});

test('写手桥 t-88：text-delta 也有成功路径（键名照带）；没有 text-delta 时该键不出现', async () => {
  const okStream = (await callWrite(
    { llm: fakeLlm({ chunks: [{ type: 'text-delta', text: '正文' }, { type: 'finish' }] }) },
    fakeReq({ body: okBody({ prompt: '写一页', model: 'p1/m1' }) }),
  )).json();
  assert.deepEqual(okStream, { ok: true, text: '正文', textDeltaKeys: ['type', 'text'] },
    '成功路径同样附 textDeltaKeys（只含键名）');

  const oldShape = (await callWrite(
    { llm: fakeLlm({ chunks: [{ type: 'text', text: '旧形状' }] }) },
    fakeReq({ body: okBody({ prompt: '写一页', model: 'p1/m1' }) }),
  )).json();
  assert.deepEqual(oldShape, { ok: true, text: '旧形状' }, '没有 text-delta 的老形状一个字节都不多');

  const reasoningOnly = (await callWrite(
    { llm: fakeLlm({ chunks: [{ type: 'reasoning-delta', text: '想' }, { type: 'finish' }] }) },
    fakeReq({ body: okBody({ prompt: '写一页', model: 'p1/m1' }) }),
  )).json();
  assert.equal('textDeltaKeys' in reasoningOnly, false, '失败路径同样只在出现过 text-delta 时才带');
});

test('写手桥 t-88：textDeltaKeys 只取前 3 个 text-delta 块（第 4 块才有的新键不进并集）', async () => {
  const llm = fakeLlm({
    chunks: [
      { type: 'text-delta', text: 'a' },
      { type: 'text-delta', text: 'b' },
      { type: 'text-delta', text: 'c' },
      { type: 'text-delta', text: 'd', extra: 'LATE-KEY' },
    ],
  });
  const body = (await callWrite({ llm }, fakeReq({ body: okBody({ prompt: '写一页', model: 'p1/m1' }) }))).json();
  assert.deepEqual(body.textDeltaKeys, ['type', 'text'], '并集只由前 3 块决定（与样本块同口径）');
  assert.equal(JSON.stringify(body).includes('LATE-KEY'), false, '键名并集绝不带值');
});

// t-83 / S2 ②（真机缺陷）：宿主只回**一个 finish 块**（没有任何 text 块）——修复前上游只拿到
// {ok:false, reason:'empty-answer', detail:{chunkTypes:{finish:1}}}，宿主为什么没给正文被整块丢掉。
// 现在 finish 块的 reason / error / stopReason 原样带出，诊断可见。
test('写手桥：只收到一个 finish 块 → empty-answer 且 stopReason 原样透出', async () => {
  const onlyFinish = fakeLlm({ chunks: [{ type: 'finish', stopReason: 'provider returned no content' }] });
  const res = await callWrite({ llm: onlyFinish }, fakeReq({ body: okBody({ prompt: '写一页', model: 'p1/m1' }) }));
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.json(), {
    ok: false,
    reason: 'empty-answer',
    chunkTypes: { finish: 1 },
    chars: 0,
    stopReason: 'provider returned no content',
  }, '真机读数 {chunkTypes:{finish:1}} 必须带上宿主原文原因');

  // 字段别名也认（不同宿主版本写法不同）：reason / error 一律原样带出，不改写、不概括。
  const viaReason = fakeLlm({ chunks: [{ type: 'finish', reason: 'max_tokens' }] });
  const byReason = (await callWrite({ llm: viaReason }, fakeReq({ body: okBody({ prompt: '写一页', model: 'p1/m1' }) }))).json();
  assert.equal(byReason.stopReason, 'max_tokens');
  const viaError = fakeLlm({ chunks: [{ type: 'finish', error: 'upstream 502' }] });
  const byError = (await callWrite({ llm: viaError }, fakeReq({ body: okBody({ prompt: '写一页', model: 'p1/m1' }) }))).json();
  assert.equal(byError.stopReason, 'upstream 502');

  // 正常 text 流不受影响：没有 finish 原因时响应里**不出现** stopReason 键。
  const normal = fakeLlm({ chunks: [{ type: 'text', text: '正文' }, { type: 'finish' }] });
  const ok = (await callWrite({ llm: normal }, fakeReq({ body: okBody({ prompt: '写一页', model: 'p1/m1' }) }))).json();
  assert.deepEqual(ok, { ok: true, text: '正文' });
});

// t-83 / S2 ③：没给 model 时**不再发空请求**——先问宿主目录要默认模型（第一个 provider 的第一个
// model）再调用；请求形状仍必须带 purpose / sessionId / messages 完整形状（宿主按这几个字段认写页调用）。
test('写手桥：没给 model → 自动取宿主默认模型（第一个 provider 的第一个 model）再调用', async () => {
  const llm = fakeLlm({
    chunks: [{ type: 'text', text: 'ok' }],
    providers: [{ id: 'deepseek-official', name: 'DeepSeek' }],
    models: () => [{ id: 'deepseek-flash', name: 'DeepSeek Flash' }],
  });
  const res = await callWrite({ llm }, fakeReq({ body: okBody({ prompt: '只给 prompt' }) }));
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.json(), { ok: true, text: 'ok' });
  assert.equal(llm.calls.length, 1, '解析出默认模型后只调一次');
  const request = llm.calls[0];
  assert.equal(request.provider, 'deepseek-official', '默认模型来自宿主目录，不是凭空编造');
  assert.equal(request.model, 'deepseek-flash');
  // 请求形状：即使没有显式 provider/model，关键字段也必须齐全（S2 ①）。
  assert.equal(request.sessionId, 'dsh-lore-writer');
  assert.equal(request.purpose, 'lore-write');
  assert.deepEqual(request.messages, [{
    role: 'user',
    content: [{ type: 'text', text: '只给 prompt' }],
    source: { kind: 'user' },
  }]);
  assert.equal('system' in request, false, '没给 system 就不塞 system');
});

test('写手桥：宿主没有 llm 服务 → {ok:false, reason:\'no-llm\'}（200，不用 5xx、不抛）', async () => {
  for (const options of [{}, { getLlm: () => null }, { getLlm: () => ({}) }]) {
    const res = await callWrite(options, fakeReq({ body: okBody({ prompt: '写一页' }) }));
    assert.equal(res.statusCode, 200, '结构化失败，不是 5xx');
    const body = res.json();
    assert.equal(body.ok, false);
    assert.equal(body.reason, 'no-llm');
    assert.match(body.message, /llm/);
  }
});

// t-83 / S2 ④：列不出默认模型 → no-model + **零 llm.stream 调用**（绝不用空请求去赌宿主默认值）。
test('写手桥：没给 model 且宿主列不出模型 → reason:no-model + 指路去设置里选模型（零 stream 调用）', async () => {
  const cases = [
    ['没有 listProviders/listModels', fakeLlm({ chunks: [{ type: 'text', text: '不该被调用' }] })],
    ['目录为空', fakeLlm({ chunks: [{ type: 'text', text: '不该被调用' }], providers: [], models: () => [] })],
    ['listProviders 抛错', fakeLlm({ chunks: [], providers: () => { throw new Error('catalog down'); }, models: () => [{ id: 'm' }] })],
  ];
  for (const [label, llm] of cases) {
    const res = await callWrite({ llm }, fakeReq({ body: okBody({ prompt: '写一页' }) }));
    assert.equal(res.statusCode, 200, label + '：结构化失败，不是 5xx');
    const body = res.json();
    assert.equal(body.ok, false, label);
    assert.equal(body.reason, 'no-model', label);
    assert.match(body.message, /设置页选一个模型/, label + '：文案必须告诉用户去哪儿选模型');
    assert.match(body.message, /provider\/model/, label);
    assert.equal(llm.calls.length, 0, label + '：拿不到默认模型时绝不许打空请求');
  }
});

test('写手桥：给了 model 但 llm 抛错 → {ok:false, reason:\'llm-error\'} 且保留原文', async () => {
  const llm = fakeLlm({ throwError: new Error('unknown model: p1/nope') });
  const res = await callWrite({ llm }, fakeReq({ body: okBody({ prompt: '写一页', model: 'p1/nope' }) }));
  assert.equal(res.statusCode, 200);
  const body = res.json();
  assert.equal(body.ok, false);
  assert.equal(body.reason, 'llm-error');
  assert.match(body.message, /unknown model: p1\/nope/);
});

test('写手桥三道闸：缺令牌 / 令牌不对 / 跨源 / 非 JSON content-type → 400 且零 llm 调用', async () => {
  const cases = [
    ['缺令牌', { [WRITER_TOKEN_HEADER]: null }, /令牌不匹配/],
    ['令牌不对', { [WRITER_TOKEN_HEADER]: 'tok-wrong' }, /令牌不匹配/],
    ['缺 Origin', { origin: null }, /Origin/],
    ['跨源', { origin: 'http://evil.example:7122' }, /Origin 不是宿主自身源/],
    ['Origin 非法', { origin: 'not a url' }, /Origin/],
    ['content-type 不是 JSON', { 'content-type': 'text/plain' }, /content-type/],
  ];
  for (const [label, headers, pattern] of cases) {
    const llm = fakeLlm({ chunks: [{ type: 'text', text: '不该被写出来' }] });
    const res = await callWrite({ llm }, fakeReq({ headers, body: okBody({ prompt: '写一页' }) }));
    assert.equal(res.statusCode, 400, label + ' 必须 400');
    const body = res.json();
    assert.equal(body.ok, false, label);
    assert.equal(body.reason, 'bad-request', label);
    assert.match(body.error, pattern, label);
    assert.equal(llm.calls.length, 0, label + ' 必须零 llm 调用（判定在读体 / 调模型之前）');
  }

  // 插件没生成令牌（桥未启用）也算闸门失败——绝不因为「没令牌」退化成「人人可写」。
  const llm = fakeLlm({ chunks: [] });
  const res = await callWrite({ llm, token: '' }, fakeReq({ body: okBody({ prompt: '写一页' }) }));
  assert.equal(res.statusCode, 400);
  assert.match(res.json().error, /未启用/);
  assert.equal(llm.calls.length, 0);
});

test('写手桥：请求体 > 256 KiB → 400 body-too-large（走生产限长逻辑）且零 llm 调用', async () => {
  const llm = fakeLlm({ chunks: [] });
  const huge = 'x'.repeat(WRITE_BODY_LIMIT_BYTES + 1024);
  const res = await callWrite({ llm }, fakeReq({ body: okBody({ prompt: huge }) }));
  assert.equal(res.statusCode, 400);
  const body = res.json();
  assert.equal(body.ok, false);
  assert.equal(body.reason, 'body-too-large');
  assert.match(body.error, /256 KiB/);
  assert.equal(llm.calls.length, 0, '超限请求绝不许走到 llm');
  assert.equal(WRITE_BODY_LIMIT_BYTES, 256 * 1024, '计划 §7.36 写死的上限');
});

test('写手桥：探活 probe → {ok:true, probe:true} 且零 llm 调用（探测不能烧钱）', async () => {
  const llm = fakeLlm({ chunks: [{ type: 'text', text: '不该被调用' }] });
  const res = await callWrite({ llm }, fakeReq({ body: okBody({ probe: true }) }));
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.json(), { ok: true, probe: true });
  assert.equal(llm.calls.length, 0, '探活只验「桥 + llm 在」，不生成文本');

  // 桥在但宿主没有 llm → 探活必须如实说不通（引擎据此回落 CLI，不假装可用）。
  const res2 = await callWrite({ getLlm: () => null }, fakeReq({ body: okBody({ probe: true }) }));
  const body2 = res2.json();
  assert.equal(body2.ok, false);
  assert.equal(body2.reason, 'no-llm');
});

test('写手桥：请求体坏 / 缺 prompt → 400 零 llm 调用', async () => {
  const llm = fakeLlm({ chunks: [] });
  const badJson = await callWrite({ llm }, fakeReq({ body: '{not json' }));
  assert.equal(badJson.statusCode, 400);
  assert.equal(badJson.json().reason, 'bad-request');
  const emptyPrompt = await callWrite({ llm }, fakeReq({ body: okBody({ prompt: '   ' }) }));
  assert.equal(emptyPrompt.statusCode, 400);
  assert.match(emptyPrompt.json().error, /prompt/);
  assert.equal(llm.calls.length, 0);
});

test('写手桥：非 POST → 405（allow: POST）；非本路径 → 404', async () => {
  const llm = fakeLlm({ chunks: [] });
  const get = await callWrite({ llm }, fakeReq({ method: 'GET', url: WRITE_ROUTE_PATH, body: '' }));
  assert.equal(get.statusCode, 405);
  assert.equal(get.headers.allow, 'POST');
  const other = await callWrite({ llm }, fakeReq({ url: '/dsh-lore/start', body: okBody({ prompt: 'x' }) }));
  assert.equal(other.statusCode, 404);
  assert.equal(llm.calls.length, 0);
});

test('parseWriterModel：provider/model 拆两段；退化形态按「只给模型名」处理', () => {
  assert.deepEqual(parseWriterModel('deepseek-official/deepseek-flash'), {
    provider: 'deepseek-official', model: 'deepseek-flash',
  });
  assert.deepEqual(parseWriterModel('  minimax/MiniMax-M3  '), { provider: 'minimax', model: 'MiniMax-M3' });
  assert.deepEqual(parseWriterModel(''), {});
  assert.deepEqual(parseWriterModel(undefined), {});
  assert.deepEqual(parseWriterModel(null), {});
  assert.deepEqual(parseWriterModel(42), {});
  assert.deepEqual(parseWriterModel('bare-model'), { model: 'bare-model' });
  assert.deepEqual(parseWriterModel('/leading'), { model: '/leading' });
  assert.deepEqual(parseWriterModel('trailing/'), { model: 'trailing/' });
});

// ————————————————— 装配面：令牌 / 宿主 llm / env 注入（S4）—————————————————
//
// 计划 §7.36-3：插件启动 wiki 子进程时注入 LORE_WRITER_BRIDGE + LORE_WRITER_TOKEN，**仅当**
// ctx.get('llm') 可用；拿不到就不注入（引擎回落 CLI，不假装可用）。

const LLM = { stream: async function* () { yield { type: 'text', text: 'x' }; } };

test('hostLlm：ctx.get("llm") 有 stream 才算可用；缺失 / 抛错 / 形状不对 → null', () => {
  assert.equal(hostLlm({ get: () => LLM }), LLM);
  assert.equal(hostLlm({ get: () => null }), null);
  assert.equal(hostLlm({ get: () => ({}) }), null, '没有 stream 的服务面不算可用');
  assert.equal(hostLlm({ get: () => { throw new Error('service not ready'); } }), null, '取服务抛错按不可用处理');
  assert.equal(hostLlm({}), null);
  assert.equal(hostLlm(null), null);
});

test('bridgeUrlFromRequest：只从请求的 host 头取端口，永远拼回环 + 写手桥路径', () => {
  const url = (headers) => bridgeUrlFromRequest({ headers });
  assert.equal(url({ host: '127.0.0.1:57968' }), 'http://127.0.0.1:57968' + WRITE_ROUTE_PATH);
  assert.equal(url({ host: 'localhost:7001' }), 'http://127.0.0.1:7001' + WRITE_ROUTE_PATH,
    '宿主用 localhost 访问也拼回环（桥只给本机子进程用）');
  assert.equal(url({ host: '127.0.0.1' }), null, '没有端口就不猜');
  assert.equal(url({ host: '127.0.0.1:0' }), null);
  assert.equal(url({ host: '127.0.0.1:70000' }), null);
  assert.equal(url({ host: '127.0.0.1:abc' }), null);
  assert.equal(url({}), null);
  assert.equal(bridgeUrlFromRequest(null), null);
});

test('writerBridgeEnvFor：llm 可用才注入（两件套齐全、令牌就是本进程令牌）；否则 null', () => {
  const req = { headers: { host: '127.0.0.1:57968' } };
  const env = writerBridgeEnvFor({ get: () => LLM }, req);
  assert.deepEqual(env, {
    LORE_WRITER_BRIDGE: 'http://127.0.0.1:57968' + WRITE_ROUTE_PATH,
    LORE_WRITER_TOKEN: WRITER_TOKEN,
  });
  assert.equal(typeof WRITER_TOKEN, 'string');
  assert.ok(WRITER_TOKEN.length >= 32, '令牌必须够长（随机 24 字节的十六进制）');

  assert.equal(writerBridgeEnvFor({ get: () => null }, req), null, '拿不到 llm → 不注入（引擎回落 CLI）');
  assert.equal(writerBridgeEnvFor({}, req), null);
  assert.equal(writerBridgeEnvFor({ get: () => LLM }, { headers: {} }), null, '拿不到宿主端口 → 不注入');
  // 同一个插件进程里令牌稳定（重启 wiki 子进程不需要换令牌）
  assert.deepEqual(writerBridgeEnvFor({ get: () => LLM }, req), env);
});

test('handleStartRoute：writerEnv 注入到 serve.js 子进程环境；没配桥则不带 env（行为逐字不变）', async () => {
  const LORE_DIR = join(process.cwd(), 'demo-repo', '.lore');
  const makeRegistry = () => {
    const state = { servers: [] };
    return {
      state,
      readFile: (path) => {
        if (path === 'repos.json') return JSON.stringify([{ name: 'demo', loreDir: LORE_DIR }]);
        if (path === 'servers.json') return JSON.stringify(state.servers);
        throw Object.assign(new Error('ENOENT: ' + path), { code: 'ENOENT' });
      },
    };
  };
  const baseOptions = (reg, calls) => ({
    readBody: async () => JSON.stringify({ repo: 'demo' }),
    reposPath: 'repos.json',
    serversPath: 'servers.json',
    readFile: reg.readFile,
    isAlive: () => true,
    probe: async () => true,
    timeoutMs: 200,
    pollMs: 5,
    flights: new Map(),
    // 桥端口记忆（§7.43 / S1）会给 servers.json 记账：本例注入**内存写**，绝不落真实磁盘。
    writeFile: (path, text) => { reg.writes = (reg.writes || []).concat([[path, text]]); },
    mkdir: () => {},
    rename: (from, to) => { reg.writes = (reg.writes || []).concat([['rename', to]]); },
    spawnFn: (cmd, args, options) => {
      calls.push({ cmd, args, options });
      // 真 serve.js 会自己把该仓写进 servers.json 并把端口起起来：这里模拟那一步。
      reg.state.servers = [{ loreDir: LORE_DIR, pid: 4321, port: 7122 }];
      return { pid: 4321, unref() {} };
    },
  });

  const req = { method: 'POST', url: START_ROUTE_PATH, headers: { 'content-type': 'application/json', host: '127.0.0.1:57968' } };

  const withBridge = [];
  const reg1 = makeRegistry();
  const res1 = fakeRes();
  await handleStartRoute(req, res1, Object.assign(baseOptions(reg1, withBridge), {
    writerEnv: () => ({ LORE_WRITER_BRIDGE: 'http://127.0.0.1:57968/dsh-lore/write', LORE_WRITER_TOKEN: 'tok-xyz' }),
  }));
  assert.equal(res1.statusCode, 200);
  assert.equal(withBridge.length, 1);
  assert.equal(withBridge[0].options.env.LORE_WRITER_BRIDGE, 'http://127.0.0.1:57968/dsh-lore/write');
  assert.equal(withBridge[0].options.env.LORE_WRITER_TOKEN, 'tok-xyz');
  assert.ok(Object.keys(withBridge[0].options.env).length > 2, '要继承宿主环境，只覆盖两件套那几个键');

  const withoutBridge = [];
  const reg2 = makeRegistry();
  const res2 = fakeRes();
  await handleStartRoute(req, res2, baseOptions(reg2, withoutBridge));
  assert.equal(res2.statusCode, 200);
  assert.equal('env' in withoutBridge[0].options, false, '没配桥时 spawn 选项与改动前逐字一致（继承环境）');
});

test('startSyncWrite：后台写手进程同样拿到桥环境（不给就不带 env）', () => {
  const dir = mkdtempSync(join(tmpdir(), 'lore-sync-env-'));
  try {
    const calls = [];
    const spawnFn = (cmd, args, options) => {
      calls.push({ cmd, args, options });
      return { pid: 99, unref() {}, once() {} };
    };
    const started = startSyncWrite({
      loreDir: dir,
      repoRoot: dir,
      engineRoot: dir,
      spawnFn,
      openLog: () => ({ fd: 0, close() {} }),
      mkdir: () => {},
      env: { LORE_WRITER_BRIDGE: 'http://127.0.0.1:57968/dsh-lore/write', LORE_WRITER_TOKEN: 'tok-xyz' },
    });
    assert.equal(started.ok, true);
    assert.equal(calls[0].options.env.LORE_WRITER_TOKEN, 'tok-xyz', '面板「跑写手」的进程不经过 wiki 服务，必须也拿到桥环境');

    const plainCalls = [];
    startSyncWrite({
      loreDir: dir,
      repoRoot: dir,
      engineRoot: dir,
      mkdir: () => {},
      openLog: () => ({ fd: 0, close() {} }),
      spawnFn: (cmd, args, options) => { plainCalls.push({ options }); return { pid: 100, unref() {}, once() {} }; },
    });
    assert.equal('env' in plainCalls[0].options, false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('apply：写手桥端点真的挂上了 webServer，并用宿主 llm 出文本（令牌相同才放行）', async () => {
  const routes = [];
  const ctx = {
    tools: { register() {} },
    webServer: { register(options) { routes.push(options); return () => {}; } },
    get(name) {
      if (name !== 'llm') return null;
      // 真机宿主（t-77 实测）同一份服务面既有 stream 也有模型目录方法：写手桥没给 model 时
      // 它会先取默认模型，再 call stream（t-83 / S2）。
      return {
        stream: async function* () { yield { type: 'text', text: '宿主 llm 出的文本' }; },
        listProviders: () => [{ id: 'deepseek-official' }],
        listModels: () => [{ id: 'deepseek-flash' }],
      };
    },
  };
  apply(ctx);

  const route = routes.find((options) => options.path === WRITE_ROUTE_PATH);
  assert.ok(route, 'POST /dsh-lore/write 必须注册到宿主 webServer');

  // handler 内部是 fire-and-forget（自己 catch），用轮询等它把响应写完。
  const waitForBody = async (res) => {
    for (let i = 0; i < 200 && res.body === null; i++) await new Promise((done) => setTimeout(done, 5));
    return res;
  };

  const good = fakeRes();
  route.handler(fakeReq({
    headers: { [WRITER_TOKEN_HEADER]: WRITER_TOKEN },
    body: JSON.stringify({ prompt: '写一页' }),
  }), good);
  await waitForBody(good);
  assert.equal(good.statusCode, 200);
  assert.deepEqual(good.json(), { ok: true, text: '宿主 llm 出的文本' });

  // 令牌不对 → 400 且不调 llm（与直接调 handleWriteRoute 的行为一致：同一份令牌、同一套闸）。
  const bad = fakeRes();
  route.handler(fakeReq({
    headers: { [WRITER_TOKEN_HEADER]: 'tok-wrong' },
    body: JSON.stringify({ prompt: '写一页' }),
  }), bad);
  await waitForBody(bad);
  assert.equal(bad.statusCode, 400);
  assert.equal(bad.json().ok, false);
});

test('writerTokenMatches：等值通过；空令牌 / 空请求 / 不等长 / 非字符串一律不通过', () => {
  assert.equal(writerTokenMatches(TOKEN, TOKEN), true);
  assert.equal(writerTokenMatches('', ''), false, '空令牌 = 桥未启用，不许当成「都为空所以相等」');
  assert.equal(writerTokenMatches(TOKEN, ''), false);
  assert.equal(writerTokenMatches(TOKEN, null), false);
  assert.equal(writerTokenMatches(TOKEN, 12345), false);
  assert.equal(writerTokenMatches(TOKEN, TOKEN + 'x'), false);
  assert.equal(writerTokenMatches(TOKEN, 'TOK-3F9A1C'), false);
  assert.equal(writerTokenMatches(null, TOKEN), false);
});
// ————— 宿主 llm 模型清单：GET /dsh-lore/llm/models（计划 §7.37-4 / t-77：设置页模型候选的来源③）—————

function fakeCatalog({ providers = [], models = () => [], throwOnProviders = null, missingListModels = false } = {}) {
  const calls = { providers: 0, models: [] };
  const llm = {
    listProviders() {
      calls.providers += 1;
      if (throwOnProviders) throw throwOnProviders;
      return providers;
    },
  };
  if (!missingListModels) {
    llm.listModels = (provider) => {
      calls.models.push(provider);
      return models(provider);
    };
  }
  return { llm, calls };
}

async function callModels(options, request) {
  const res = fakeRes();
  await handleLlmModelsRoute(request, res, Object.assign({ token: TOKEN }, options));
  return res;
}

test('llm/models：令牌不对 / 缺 Origin 一律 400，且零 llm 调用', async () => {
  const catalog = fakeCatalog({ providers: [{ id: 'p' }], models: () => [{ id: 'm' }] });
  const noToken = await callModels({ llm: catalog.llm }, fakeReq({
    method: 'GET', url: LLM_MODELS_ROUTE_PATH, headers: { [WRITER_TOKEN_HEADER]: null },
  }));
  assert.equal(noToken.statusCode, 400);
  assert.equal(noToken.json().ok, false);
  // 令牌不对 → 400：fakeReq 默认带**正确**令牌（:44），这里必须显式换成错的，
  // 否则「令牌不对」用例测的是成功路径（旧写法就是这样，断言 400 必红）。
  const wrongToken = await callModels({ llm: catalog.llm }, fakeReq({
    method: 'GET', url: LLM_MODELS_ROUTE_PATH, headers: { [WRITER_TOKEN_HEADER]: 'wrong-token' },
  }));
  assert.equal(wrongToken.statusCode, 400);
  assert.equal(wrongToken.json().ok, false);
  const crossOrigin = await callModels({ llm: catalog.llm }, fakeReq({
    method: 'GET', url: LLM_MODELS_ROUTE_PATH, headers: { origin: 'http://evil.example' },
  }));
  assert.equal(crossOrigin.statusCode, 400);
  assert.match(crossOrigin.json().error, /Origin/);
  // 端点未启用（宿主没生成令牌）→ 也是 400，绝不因为令牌为空就放行。
  const disabled = await callModels({ token: '', llm: catalog.llm }, fakeReq({ method: 'GET', url: LLM_MODELS_ROUTE_PATH }));
  assert.equal(disabled.statusCode, 400);
  assert.equal(catalog.calls.providers, 0, '闸门不过时必须零 llm 调用');
});

test('llm/models：无 llm / 无 listModels / 列出抛错 都是 200 + 结构化失败（永不 5xx）', async () => {
  const noLlm = await callModels({}, fakeReq({ method: 'GET', url: LLM_MODELS_ROUTE_PATH, headers: {} }));
  assert.equal(noLlm.statusCode, 200);
  assert.equal(noLlm.json().reason, 'no-llm');

  const noCatalog = fakeCatalog({ missingListModels: true });
  const missing = await callModels({ llm: noCatalog.llm }, fakeReq({ method: 'GET', url: LLM_MODELS_ROUTE_PATH, headers: {} }));
  assert.equal(missing.statusCode, 200);
  assert.equal(missing.json().reason, 'no-catalog');

  const broken = fakeCatalog({ throwOnProviders: new Error('provider registry unavailable') });
  const failed = await callModels({ llm: broken.llm }, fakeReq({ method: 'GET', url: LLM_MODELS_ROUTE_PATH, headers: {} }));
  assert.equal(failed.statusCode, 200);
  assert.equal(failed.json().reason, 'llm-error');
  assert.match(failed.json().message, /provider registry unavailable/);
});

test('llm/models：成功 → provider/model 去重 + 稳定排序；单个 provider 抛错只跳过它；上限 200', async () => {
  const catalog = fakeCatalog({
    providers: [{ id: 'deepseek-official', name: 'DeepSeek' }, { route: 'proxy' }, { id: 'deepseek-official' }, null],
    models: (provider) => (provider === 'proxy'
      ? [{ name: 'm1' }]
      : [{ id: 'deepseek-pro', name: 'DeepSeek Pro' }, { id: 'deepseek-flash', name: 'DeepSeek Flash' }, null]),
  });
  const res = await callModels({ llm: catalog.llm }, fakeReq({ method: 'GET', url: LLM_MODELS_ROUTE_PATH, headers: {} }));
  assert.equal(res.statusCode, 200);
  assert.equal(res.json().ok, true);
  assert.deepEqual(res.json().models, [
    { value: 'deepseek-official/deepseek-flash', label: 'DeepSeek · DeepSeek Flash' },
    { value: 'deepseek-official/deepseek-pro', label: 'DeepSeek · DeepSeek Pro' },
    { value: 'proxy/m1', label: 'proxy · m1' },
  ], '去重（重复 provider 不重复列）+ 按 value 稳定排序 + label 带 provider 展示名（缺省退回 provider id）');

  // 某个 provider 的 listModels 抛错 → 只跳过它，其余照常（不整份失败）。
  const partial = fakeCatalog({
    providers: [{ id: 'a' }, { id: 'b' }],
    models: (provider) => {
      if (provider === 'a') throw new Error('boom');
      return [{ id: 'only' }];
    },
  });
  const kept = await callModels({ llm: partial.llm }, fakeReq({ method: 'GET', url: LLM_MODELS_ROUTE_PATH, headers: {} }));
  assert.deepEqual(kept.json().models, [{ value: 'b/only', label: 'b · only' }]);

  // 上限 200：多出来的截掉（下拉不该被一个巨型 provider 撑爆）。
  const many = Array.from({ length: 205 }, (_, i) => ({ id: 'm' + String(i).padStart(3, '0') }));
  const huge = fakeCatalog({ providers: [{ id: 'p' }], models: () => many });
  const capped = await callModels({ llm: huge.llm }, fakeReq({ method: 'GET', url: LLM_MODELS_ROUTE_PATH, headers: {} }));
  assert.equal(capped.json().models.length, LLM_MODELS_LIMIT);
  assert.equal(capped.json().models[0].value, 'p/m000', '排序在截断之后仍然稳定');
});

test('llm/models：非 GET → 405；非本路径 → 404', async () => {
  const catalog = fakeCatalog({ providers: [] });
  const post = await callModels({ llm: catalog.llm }, fakeReq({ url: LLM_MODELS_ROUTE_PATH, headers: {} }));
  assert.equal(post.statusCode, 405);
  assert.equal(post.headers.allow, 'GET');
  const wrongPath = await callModels({ llm: catalog.llm }, fakeReq({ method: 'GET', url: '/dsh-lore/llm', headers: {} }));
  assert.equal(wrongPath.statusCode, 404);
});
