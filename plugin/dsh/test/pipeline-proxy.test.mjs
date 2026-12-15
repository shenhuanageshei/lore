// plugin/dsh/test/pipeline-proxy.test.mjs —— 设计 §2.5：/dsh-lore/pipeline* 五个代理端点。
// 零网络：注册表 / 存活 / 探活 / fetch 全部注入假实现（不读真实 ~/.lore，不监听端口）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import {
  handlePipelineRoute, PIPELINE_ROUTE_PATH, PIPELINE_STEP_ROUTE_PATH, PIPELINE_SKIP_ROUTE_PATH,
  PIPELINE_STOP_ROUTE_PATH, PIPELINE_SCHEDULE_ROUTE_PATH, PIPELINE_PROXY_TIMEOUT_MS, PIPELINE_PROXY_STEP_TIMEOUT_MS,
} from '../lib/panel-route.mjs';

const LORE_DIR = join(process.cwd(), 'pipeline-fake-repo', '.lore');
const REPO = { name: 'demo', loreDir: LORE_DIR };
const HOST = '127.0.0.1:59493';
const SAME_ORIGIN = 'http://' + HOST;
const JSON_HEADERS = { 'content-type': 'application/json', host: HOST, origin: SAME_ORIGIN };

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

function memoryRegistry({ repos = [REPO], servers = [{ loreDir: LORE_DIR, pid: 4321, port: 7122 }] } = {}) {
  return (path) => {
    if (path === 'repos.json') return JSON.stringify(repos);
    if (path === 'servers.json') return JSON.stringify(servers);
    throw Object.assign(new Error('ENOENT: ' + path), { code: 'ENOENT' });
  };
}

function baseOptions(extra = {}) {
  return Object.assign({
    reposPath: 'repos.json',
    serversPath: 'servers.json',
    readFile: memoryRegistry(),
    isAlive: (pid) => pid === 4321,
    probe: async () => true,
  }, extra);
}

function upstream(status, payload, { textOverride } = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async text() { return textOverride !== undefined ? textOverride : JSON.stringify(payload); },
  };
}

function call(method, url, { headers = JSON_HEADERS, body = '', options = {} } = {}) {
  const res = fakeRes();
  const req = { method, url, headers: Object.assign({}, headers) };
  const opts = Object.assign({}, options, {
    readBody: optsReadBody(options, body),
  });
  // 只有带 body 的方法才挂 readBody（GET 不读 body）。
  if (method !== 'POST' && method !== 'PUT') delete opts.readBody;
  return handlePipelineRoute(req, res, opts).then(() => res);
}

function optsReadBody(options, body) {
  if (typeof options.readBody === 'function') return options.readBody;
  return async () => body;
}

test('流水线代理：五个端点常量字面量（设计 §2.5）', () => {
  assert.equal(PIPELINE_ROUTE_PATH, '/dsh-lore/pipeline');
  assert.equal(PIPELINE_STEP_ROUTE_PATH, '/dsh-lore/pipeline/step');
  assert.equal(PIPELINE_SKIP_ROUTE_PATH, '/dsh-lore/pipeline/skip');
  assert.equal(PIPELINE_STOP_ROUTE_PATH, '/dsh-lore/pipeline/stop');
  assert.equal(PIPELINE_SCHEDULE_ROUTE_PATH, '/dsh-lore/pipeline/schedule');
  assert.equal(PIPELINE_PROXY_TIMEOUT_MS, 10000);
  // step 代理走长档（与客户端请求超时同量级）：非 AI 步在 step 路由同步执行，大仓可能远超 10 秒。
  assert.ok(PIPELINE_PROXY_STEP_TIMEOUT_MS >= 120000, 'step 代理超时至少 120000ms（当前 ' + PIPELINE_PROXY_STEP_TIMEOUT_MS + '）');
  const clientSource = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8');
  const clientTimeout = clientSource.match(/var PIPELINE_REQUEST_TIMEOUT_MS = (\d+)/);
  assert.ok(clientTimeout, 'client.js 里必须能读到 PIPELINE_REQUEST_TIMEOUT_MS');
  assert.ok(PIPELINE_PROXY_STEP_TIMEOUT_MS >= Number(clientTimeout[1]),
    'step 代理超时不得短于客户端请求超时（代理 ' + PIPELINE_PROXY_STEP_TIMEOUT_MS + ' / 客户端 ' + clientTimeout[1] + '）');
});

test('POST /dsh-lore/pipeline/step 走长超时档：不接受短档 pipelineProxyTimeoutMs 的截断，其余路由仍走短档', async () => {
  // 非 step 选项 pipelineProxyTimeoutMs=30 不能截断 step 请求（上游 60ms 后才回仍应成功）。
  const res = await call('POST', PIPELINE_STEP_ROUTE_PATH, {
    body: JSON.stringify({ repo: 'demo', step: 'map' }),
    options: baseOptions({
      pipelineProxyTimeoutMs: 30,
      fetchFn: async () => {
        await new Promise((done) => setTimeout(done, 60));
        return upstream(200, { ok: false, reason: 'peak', message: '现在是高峰时段' });
      },
    }),
  });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.json(), { ok: false, reason: 'peak', message: '现在是高峰时段' });

  // step 自己的超时注入（pipelineStepProxyTimeoutMs）生效：上游挂住 → 40ms 后 502 upstream-timeout。
  let stepSignal = null;
  const timedOut = await call('POST', PIPELINE_STEP_ROUTE_PATH, {
    body: JSON.stringify({ repo: 'demo', step: 'finalize' }),
    options: baseOptions({
      pipelineStepProxyTimeoutMs: 40,
      fetchFn: (url, init) => {
        stepSignal = init.signal || null;
        return new Promise(() => {});
      },
    }),
  });
  assert.equal(timedOut.statusCode, 502);
  assert.equal(timedOut.json().reason, 'upstream-timeout');
  assert.ok(stepSignal && stepSignal.aborted === true, 'step 超时必须 abort 上游请求');
});

test('GET /dsh-lore/pipeline：代理到 /api/pipeline，剥掉 repo 后转发其余查询串并透传状态码与 JSON', async () => {
  const upstreamBody = { version: 1, stage: 'write', offPeak: true, worklist: { total: 763, ai: 763 } };
  const seen = [];
  const res = await call('GET', PIPELINE_ROUTE_PATH + '?repo=demo&trace=1&flag=a%20b', {
    headers: { host: HOST },
    options: baseOptions({
      fetchFn: async (url, init) => {
        seen.push({ url, init });
        return upstream(200, upstreamBody);
      },
    }),
  });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.json(), upstreamBody, '上游 JSON 原样返回');
  assert.equal(seen.length, 1);
  assert.equal(seen[0].url, 'http://127.0.0.1:7122/api/pipeline?trace=1&flag=a%20b', '路径 + 剥掉 repo 后的其余查询串（顺序与编码）透传');
  assert.equal(seen[0].init.method, 'GET');
  assert.equal(seen[0].init.body, undefined, 'GET 不带 body');
  assert.equal(seen[0].init.headers.accept, 'application/json');
  assert.equal(seen[0].init.headers['content-type'], undefined);
});

test('POST /dsh-lore/pipeline/step：方法/路径/查询串透传，JSON 体剥掉 repo 后转发，ok/started 与状态码透传', async () => {
  const rawBody = JSON.stringify({ repo: 'demo', step: 'write', force: true, rerun: false });
  const seen = [];
  const res = await call('POST', PIPELINE_STEP_ROUTE_PATH + '?trace=step', {
    body: rawBody,
    options: baseOptions({
      fetchFn: async (url, init) => {
        seen.push({ url, init });
        return upstream(200, { ok: true, started: true, step: 'write' });
      },
    }),
  });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.json(), { ok: true, started: true, step: 'write' });
  assert.equal(seen.length, 1);
  assert.equal(seen[0].url, 'http://127.0.0.1:7122/api/pipeline/step?trace=step');
  assert.equal(seen[0].init.method, 'POST');
  assert.equal(seen[0].init.body, JSON.stringify({ step: 'write', force: true, rerun: false }), 'JSON 体剥掉 repo 后透传（含 step / force / rerun）');
  assert.equal(seen[0].init.headers['content-type'], 'application/json');
});

test('POST /dsh-lore/pipeline/skip 与 /stop：各自转发到对应上游路径', async () => {
  const seen = [];
  const options = baseOptions({
    fetchFn: async (url, init) => {
      seen.push({ url, init });
      return upstream(200, { ok: true });
    },
  });
  const skip = await call('POST', PIPELINE_SKIP_ROUTE_PATH, {
    body: JSON.stringify({ repo: 'demo', step: 'glossary' }),
    options,
  });
  const stop = await call('POST', PIPELINE_STOP_ROUTE_PATH, {
    body: JSON.stringify({ repo: 'demo' }),
    options,
  });
  assert.equal(skip.statusCode, 200);
  assert.equal(stop.statusCode, 200);
  assert.equal(seen[0].url, 'http://127.0.0.1:7122/api/pipeline/skip');
  assert.equal(seen[0].init.method, 'POST');
  assert.equal(JSON.parse(seen[0].init.body).step, 'glossary');
  assert.equal(Object.prototype.hasOwnProperty.call(JSON.parse(seen[0].init.body), 'repo'), false, 'skip 上游 body 不含 repo');
  assert.equal(seen[1].url, 'http://127.0.0.1:7122/api/pipeline/stop');
  assert.equal(seen[1].init.method, 'POST');
  assert.deepEqual(JSON.parse(seen[1].init.body), {}, 'stop 上游 body 只剩空对象（repo 被剥掉）');
});

test('GET/PUT /dsh-lore/pipeline/schedule：方法、JSON 体、查询串与上游状态码（含 400 校验失败）透传', async () => {
  const seen = [];
  let reply = upstream(200, { batch: { pages: 5, maxCalls: 12, dailyCap: 60 } });
  const options = baseOptions({
    fetchFn: async (url, init) => {
      seen.push({ url, init });
      return reply;
    },
  });
  const get = await call('GET', PIPELINE_SCHEDULE_ROUTE_PATH + '?repo=demo', {
    headers: { host: HOST },
    options,
  });
  assert.equal(get.statusCode, 200);
  assert.deepEqual(get.json(), { batch: { pages: 5, maxCalls: 12, dailyCap: 60 } });
  assert.equal(seen[0].url, 'http://127.0.0.1:7122/api/pipeline/schedule');
  assert.equal(seen[0].init.method, 'GET');

  const putBody = JSON.stringify({ repo: 'demo', batch: { pages: 3, maxCalls: 9, consecutiveFailures: 2, dailyCap: 0 } });
  const put = await call('PUT', PIPELINE_SCHEDULE_ROUTE_PATH + '?repo=demo', { body: putBody, options });
  assert.equal(put.statusCode, 200);
  assert.deepEqual(put.json(), { batch: { pages: 5, maxCalls: 12, dailyCap: 60 } });
  assert.equal(seen[1].url, 'http://127.0.0.1:7122/api/pipeline/schedule');
  assert.equal(seen[1].init.method, 'PUT');
  assert.equal(seen[1].init.body, JSON.stringify({ batch: { pages: 3, maxCalls: 9, consecutiveFailures: 2, dailyCap: 0 } }));

  // 上游 400（非法 schedule）必须原样带状态码与 JSON 回来，不能被改写成 502/200。
  reply = upstream(400, { error: 'timezone 只支持 Asia/Shanghai', errors: ['timezone 只支持 Asia/Shanghai'] });
  const bad = await call('PUT', PIPELINE_SCHEDULE_ROUTE_PATH, { body: JSON.stringify({ repo: 'demo', timezone: 'UTC' }), options });
  assert.equal(bad.statusCode, 400);
  assert.deepEqual(bad.json(), { error: 'timezone 只支持 Asia/Shanghai', errors: ['timezone 只支持 Asia/Shanghai'] });

  // 上游 500 同样透传状态码（不是把上游失败伪装成代理失败）。
  reply = upstream(500, { error: '磁盘写入失败' });
  const failed = await call('PUT', PIPELINE_SCHEDULE_ROUTE_PATH, { body: JSON.stringify({ repo: 'demo' }), options });
  assert.equal(failed.statusCode, 500);
  assert.deepEqual(failed.json(), { error: '磁盘写入失败' });
});

test('流水线代理：转发前剥掉面板内部路由字段 repo / loreDir（query 与 JSON body），其余字段透传', async () => {
  const seen = [];
  const options = baseOptions({
    fetchFn: async (url, init) => {
      seen.push({ url, init });
      return upstream(200, { ok: true });
    },
  });
  const res = await call('POST', PIPELINE_STEP_ROUTE_PATH + '?repo=demo&loreDir=' + encodeURIComponent(LORE_DIR) + '&trace=1&flag=a%20b', {
    body: JSON.stringify({
      repo: 'demo', loreDir: LORE_DIR, step: 'write', force: true, rerun: false,
      nested: { repo: 'keep-me', loreDir: 'keep-me-too' }, extra: 0,
    }),
    options,
  });
  assert.equal(res.statusCode, 200);
  assert.equal(seen[0].url, 'http://127.0.0.1:7122/api/pipeline/step?trace=1&flag=a%20b', 'query 剥掉 repo/loreDir，其余参数顺序与编码透传');
  assert.equal(seen[0].url.includes('repo='), false);
  assert.equal(seen[0].url.includes('loreDir='), false);
  const forwarded = JSON.parse(seen[0].init.body);
  assert.equal(Object.prototype.hasOwnProperty.call(forwarded, 'repo'), false, 'body 不含 repo');
  assert.equal(Object.prototype.hasOwnProperty.call(forwarded, 'loreDir'), false, 'body 不含 loreDir');
  assert.deepEqual(forwarded, {
    step: 'write', force: true, rerun: false,
    nested: { repo: 'keep-me', loreDir: 'keep-me-too' }, extra: 0,
  }, '其余字段（含嵌套对象）透传');

  // 仅带 loreDir 的 GET：仍能按 loreDir 解析仓；剥掉后没有剩余参数就不带 '?'
  const onlyLoreDir = await call('GET', PIPELINE_ROUTE_PATH + '?loreDir=' + encodeURIComponent(LORE_DIR), {
    headers: { host: HOST },
    options,
  });
  assert.equal(onlyLoreDir.statusCode, 200);
  assert.equal(seen[1].url, 'http://127.0.0.1:7122/api/pipeline');

  // PUT：query 带 loreDir、body 带 repo，两处内部字段都剥掉，其余透传
  const put = await call('PUT', PIPELINE_SCHEDULE_ROUTE_PATH + '?loreDir=' + encodeURIComponent(LORE_DIR) + '&trace=keep', {
    body: JSON.stringify({ repo: 'demo', batch: { pages: 2 } }),
    options,
  });
  assert.equal(put.statusCode, 200);
  assert.equal(seen[2].url, 'http://127.0.0.1:7122/api/pipeline/schedule?trace=keep');
  assert.deepEqual(JSON.parse(seen[2].init.body), { batch: { pages: 2 } });
});

test('仓未运行：五个端点一律 200 {ok:false, reason:"not-running", error:人话}，零 fetch', async () => {
  const endpoints = [
    ['GET', PIPELINE_ROUTE_PATH + '?repo=demo', '{}'],
    ['POST', PIPELINE_STEP_ROUTE_PATH, JSON.stringify({ repo: 'demo', step: 'write' })],
    ['POST', PIPELINE_SKIP_ROUTE_PATH, JSON.stringify({ repo: 'demo', step: 'write' })],
    ['POST', PIPELINE_STOP_ROUTE_PATH, JSON.stringify({ repo: 'demo' })],
    ['GET', PIPELINE_SCHEDULE_ROUTE_PATH + '?repo=demo', '{}'],
    ['PUT', PIPELINE_SCHEDULE_ROUTE_PATH, JSON.stringify({ repo: 'demo', batch: { pages: 2 } })],
  ];
  for (const [method, url, body] of endpoints) {
    let fetched = 0;
    const options = baseOptions({
      readFile: memoryRegistry({ servers: [] }),
      fetchFn: async () => { fetched += 1; return upstream(200, { ok: true }); },
    });
    const headers = method === 'GET' ? { host: HOST } : JSON_HEADERS;
    const res = await call(method, url, { headers, body, options });
    assert.equal(res.statusCode, 200, method + ' ' + url + ' 未运行不得 5xx');
    const payload = res.json();
    assert.equal(payload.ok, false);
    assert.equal(payload.reason, 'not-running');
    assert.equal(typeof payload.error, 'string');
    assert.ok(payload.error.length > 0, '必须带人话 error');
    assert.equal(fetched, 0, '未运行不得 fetch 上游');
  }
  // 端口不可连（pid 存活但 probe=false）同样算未运行，结构化 200。
  let fetched = 0;
  const down = await call('GET', PIPELINE_ROUTE_PATH + '?repo=demo', {
    headers: { host: HOST },
    options: baseOptions({ probe: async () => false, fetchFn: async () => { fetched += 1; return upstream(200, {}); } }),
  });
  assert.equal(down.statusCode, 200);
  assert.equal(down.json().reason, 'not-running');
  assert.equal(fetched, 0);
});

test('请求闸：跨源 POST 被拒（400，零 fetch、不读 body）；GET 跨源也被拒；非 JSON content-type 被拒', async () => {
  let fetched = 0;
  let read = 0;
  const options = baseOptions({
    readBody: async () => { read += 1; return JSON.stringify({ repo: 'demo', step: 'write' }); },
    fetchFn: async () => { fetched += 1; return upstream(200, { ok: true }); },
  });
  const crossOrigin = { 'content-type': 'application/json', host: HOST, origin: 'http://evil.example' };
  const res = await call('POST', PIPELINE_STEP_ROUTE_PATH, { headers: crossOrigin, options });
  assert.equal(res.statusCode, 400);
  assert.match(res.json().error, /Origin 不是宿主自身源/);
  assert.equal(fetched, 0, '跨源请求不得触发上游 fetch');
  assert.equal(read, 0, '闸门在读请求体之前');

  for (const url of [PIPELINE_ROUTE_PATH + '?repo=demo', PIPELINE_SCHEDULE_ROUTE_PATH + '?repo=demo']) {
    const get = await call('GET', url, { headers: { host: HOST, origin: 'http://evil.example' }, options });
    assert.equal(get.statusCode, 400, '跨源 GET 也被拒');
    assert.match(get.json().error, /Origin/);
  }
  assert.equal(fetched, 0);

  const plain = await call('POST', PIPELINE_SKIP_ROUTE_PATH, {
    headers: { 'content-type': 'text/plain', host: HOST, origin: SAME_ORIGIN },
    options,
  });
  assert.equal(plain.statusCode, 400);
  assert.match(plain.json().error, /content-type 必须是 application\/json/);
  assert.equal(fetched, 0);
  assert.equal(read, 0);
});

test('未登记仓 / 缺 repo → 400；未知路径 404；方法不对 405 + allow', async () => {
  const options = baseOptions({ fetchFn: async () => { throw new Error('不该 fetch'); } });
  const unknown = await call('GET', PIPELINE_ROUTE_PATH + '?repo=nope', { headers: { host: HOST }, options });
  assert.equal(unknown.statusCode, 400);
  assert.match(unknown.json().error, /未登记的仓/);
  const missing = await call('GET', PIPELINE_ROUTE_PATH, { headers: { host: HOST }, options });
  assert.equal(missing.statusCode, 400);
  assert.match(missing.json().error, /缺少 repo/);
  const notFound = await call('GET', PIPELINE_ROUTE_PATH + '/nope', { headers: { host: HOST }, options });
  assert.equal(notFound.statusCode, 404);
  const wrong = await call('DELETE', PIPELINE_STEP_ROUTE_PATH, { headers: JSON_HEADERS, options });
  assert.equal(wrong.statusCode, 405);
  assert.equal(wrong.headers.allow, 'POST');
  const wrongSchedule = await call('POST', PIPELINE_SCHEDULE_ROUTE_PATH, { body: '{}', options });
  assert.equal(wrongSchedule.statusCode, 405);
  assert.equal(wrongSchedule.headers.allow, 'GET, PUT');
});

test('上游超时 → 502 结构化 {ok:false, reason:"upstream-timeout", error}，并 abort 挂起请求', async () => {
  let signal = null;
  const options = baseOptions({
    pipelineProxyTimeoutMs: 40,
    fetchFn: (url, init) => {
      signal = init.signal || null;
      return new Promise(() => {}); // 上游永远不回
    },
  });
  const res = await call('GET', PIPELINE_ROUTE_PATH + '?repo=demo', { headers: { host: HOST }, options });
  assert.equal(res.statusCode, 502);
  const payload = res.json();
  assert.equal(payload.ok, false);
  assert.equal(payload.reason, 'upstream-timeout');
  assert.match(payload.error, /超时/);
  assert.match(payload.error, /demo/);
  assert.ok(signal, '代理请求必须挂 AbortController signal');
  assert.equal(signal.aborted, true, '超时必须 abort 挂起的上游请求');
});

test('上游连接失败 / 返回非 JSON → 502 结构化 error，不崩溃', async () => {
  const network = await call('POST', PIPELINE_STEP_ROUTE_PATH, {
    body: JSON.stringify({ repo: 'demo', step: 'map' }),
    options: baseOptions({ fetchFn: async () => { throw new Error('connect ECONNREFUSED'); } }),
  });
  assert.equal(network.statusCode, 502);
  assert.equal(network.json().ok, false);
  assert.equal(network.json().reason, 'upstream-error');
  assert.match(network.json().error, /ECONNREFUSED/);

  const html = await call('GET', PIPELINE_ROUTE_PATH + '?repo=demo', {
    headers: { host: HOST },
    options: baseOptions({ fetchFn: async () => upstream(200, null, { textOverride: '<html>oops</html>' }) }),
  });
  assert.equal(html.statusCode, 502);
  assert.equal(html.json().ok, false);
  assert.equal(html.json().reason, 'upstream-invalid');
  assert.match(html.json().error, /非 JSON/);
  assert.match(html.json().error, /oops/);
});

test('非法 JSON 请求体 / 非对象 JSON 体 → 400，零 fetch；空 POST 体按 {} 处理（仓仍可走查询串）', async () => {
  let fetched = 0;
  const options = baseOptions({ fetchFn: async () => { fetched += 1; return upstream(200, { ok: true }); } });
  const bad = await call('POST', PIPELINE_STEP_ROUTE_PATH, { body: '{not json', options });
  assert.equal(bad.statusCode, 400);
  assert.match(bad.json().error, /合法 JSON/);
  const arr = await call('PUT', PIPELINE_SCHEDULE_ROUTE_PATH, { body: '[]', options });
  assert.equal(arr.statusCode, 400);
  assert.match(arr.json().error, /JSON 对象/);
  assert.equal(fetched, 0);
  const empty = await call('POST', PIPELINE_STOP_ROUTE_PATH + '?repo=demo', { body: '', options });
  assert.equal(empty.statusCode, 200);
  assert.equal(fetched, 1);
});
