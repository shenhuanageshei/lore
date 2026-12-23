// server.js
import http from 'node:http';
import { createReadStream, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { dirname, join, normalize, resolve, sep, extname } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawn, execFileSync, execSync, exec } from 'node:child_process';
import { writeSyncMode, writeSyncConfig, appendRewriteRequest, readRewriteRequests,
  readSyncConfig, readBudgetConfig, runnerAlive, readAutoRuns } from './lib/syncstate.js';
import { budgetStatus, versionStamp } from './lib/cost.js';
import { readMap } from './lib/write.js';
import { readGlossary } from './lib/glossary.js';
import { readGates } from './lib/lint.js';
import { probeBackends, writerBridgeConfig, postWriterBridge, WRITER_TOKEN_HEADER } from './lib/backend.js';
import { searchPages, formatHits } from './lib/ask.js';
import { readFailures } from './lib/failures.js';
import { acceptHomeReject, homeFailureSnapshot } from './lib/sync.js';
import { fuelReadout } from './lib/doctor.js';
import { isAlive } from './lib/serve.js';
import { HumanStoreError, appendHuman, visitRecord } from './lib/human.js';
import { loadSchedule, validateSchedule, saveSchedule } from './lib/schedule.js';
import { loadHolidayMeta, refreshHolidays, maybeAutoRefreshHolidays } from './lib/holiday-feed.js';
import {
  runStep, precheckRunStep, skipStep, requestStop, recoverOnce, pipelineStatus,
  STEPS, AI_STEPS,
} from './lib/pipeline.js';

const HERE = dirname(fileURLToPath(import.meta.url));

async function readJson(req) {
  let body = '';
  for await (const chunk of req) body += chunk;
  return JSON.parse(body || '{}');
}

function sendJson(res, status, value, req = null) {
  // 动态内容一律 no-store（本仓踩过 no-cache 的坑：无验证器时浏览器仍吃 disk cache，
  // 于是「server 是新的、用户看到旧的」。127.0.0.1 重下零体感）。
  const text = JSON.stringify(value) + '\n';
  if (req && text.length >= 16384 && /\bgzip\b/.test(String(req.headers && req.headers['accept-encoding'] || ''))) {
    const gz = gzipSync(Buffer.from(text), { level: 1 });
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store',
      'content-encoding': 'gzip', 'content-length': gz.length, vary: 'Accept-Encoding' });
    res.end(gz);
    return true;
  }
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(text);
  return true;   // handleApi 各分支 `return sendJson(...)` 即「已处理」——调用方据此停止后续路由
}

// 错误文案不暴露仓库外的绝对路径（root 用 .lore 代替）；原始异常照常打到 stderr，不吞。
function publicMessage(root, err) {
  const abs = resolve(root);
  const msg = String(err?.message ?? err ?? 'unknown error');
  return msg.split(abs).join('.lore');
}

// --- GET/PUT /api/config（规格 §11 设置页）---
// 只写 .lore/.state/sync.json：写手 / 模型 / 强度 / 额外规则 / 档位。
// 预算在 budget.json（lore 只读它，不在这个端点里改）；凭证不归 lore。
const ENABLED_WRITERS = Object.freeze(['mcode', 'dsh']);
const ALL_WRITERS = Object.freeze(['mcode', 'dsh', 'claude', 'codex', 'opencode']);
const CONFIG_MODES = new Set(['manual', 'notify', 'auto']);

function readRawStateJson(path) {
  try { return JSON.parse(readFileSync(path, 'utf8')) ?? {}; } catch { return {}; }
}

function readConfigView(root) {
  const stateDir = join(root, '.state');
  const sync = readSyncConfig(stateDir);
  const raw = readRawStateJson(join(stateDir, 'sync.json'));
  const budget = readBudgetConfig(stateDir);
  const text = value => (typeof value === 'string' && value.trim() ? value.trim() : null);
  return {
    mode: sync.mode,
    writer: ENABLED_WRITERS.includes(raw.writer) ? raw.writer : ENABLED_WRITERS[0],
    model: text(raw.model),
    effort: text(raw.effort),
    rules: text(raw.rules),
    enabled: [...ENABLED_WRITERS],
    writers: ALL_WRITERS.map(name => ({ name, enabled: ENABLED_WRITERS.includes(name) })),
    budget: { configured: budget.budget !== null, budget: budget.budget, dimension: budget.dimension },
  };
}

function validateConfigPatch(body) {
  const errors = [];
  const value = {};
  const allowed = new Set(['writer', 'model', 'effort', 'rules', 'mode']);
  for (const key of Object.keys(body ?? {})) {
    if (!allowed.has(key)) errors.push('unsupported field "' + key + '"');
  }
  if ('writer' in body) {
    if (!ENABLED_WRITERS.includes(body.writer)) errors.push('writer must be one of mcode / dsh (others are kept disabled)');
    else value.writer = body.writer;
  }
  for (const key of ['model', 'effort', 'rules']) {
    if (!(key in body)) continue;
    const raw = body[key];
    if (raw === null || raw === '') { value[key] = null; continue; }
    if (typeof raw !== 'string') { errors.push(key + ' must be a string'); continue; }
    const trimmed = raw.trim();
    const max = key === 'rules' ? 4000 : key === 'model' ? 200 : 40;
    if ([...trimmed].length > max) errors.push(key + ' is too long (max ' + max + ' chars)');
    else value[key] = trimmed === '' ? null : trimmed;
  }
  if ('mode' in body) {
    if (!CONFIG_MODES.has(body.mode)) errors.push('mode must be manual / notify / auto');
    else value.mode = body.mode;
  }
  return { errors, value };
}

function applyConfigPatch(stateDir, value) {
  if ('mode' in value) writeSyncMode(stateDir, value.mode);   // 档位写入口只有一个（lib/syncstate.js）
  const rest = {};
  for (const key of ['writer', 'model', 'effort', 'rules']) if (key in value) rest[key] = value[key];
  if (!Object.keys(rest).length) return;
  const p = join(stateDir, 'sync.json');
  const raw = readRawStateJson(p);
  const next = { ...raw };
  for (const [key, stored] of Object.entries(rest)) {
    if (stored === null) delete next[key];                    // null = 清空回默认，不留键
    else next[key] = stored;
  }
  mkdirSync(stateDir, { recursive: true });
  writeFileSync(p, JSON.stringify(next, null, 2) + '\n');
}

// --- GET/PUT /api/prefs（计划 §7.26-1）：外观偏好持久化到 <lore>/.state/prefs.json ---
// 为什么必须落服务端（不是 localStorage）：DSH 看板用 iframe 直连本服务（计划 §7.21），
// iframe 在本机是**第三方存储分区**，分区键含 DSH 顶层站点的端口；宿主端口每次重启都变
// → 壳读不到自己上次写的那份、主题回默认。服务端这份不随宿主端口变，是跨会话的唯一真源。
// 口径：只认白名单键与白名单值（theme: dark|light|sepia；accent: 既有 blue|gold|teal），非法 400；
// 读不到 / 坏文件 → 默认值（不 500：外观端点坏掉不该让壳起不来）；写入原子（tmp + rename）。
const PREFS_THEMES = Object.freeze(['dark', 'light', 'sepia']);
const PREFS_ACCENTS = Object.freeze(['blue', 'gold', 'teal']);
const DEFAULT_PREFS = Object.freeze({ theme: 'dark', accent: 'blue', updatedAt: null });

function prefsPath(root) { return join(root, '.state', 'prefs.json'); }

function readPrefs(root) {
  let raw = null;
  try { raw = JSON.parse(readFileSync(prefsPath(root), 'utf8')); } catch { raw = null; }
  return {
    theme: PREFS_THEMES.includes(raw?.theme) ? raw.theme : DEFAULT_PREFS.theme,
    accent: PREFS_ACCENTS.includes(raw?.accent) ? raw.accent : DEFAULT_PREFS.accent,
    // updatedAt 为 null = 服务端还从没存过。壳据此区分「服务端有偏好」与「只是默认值」——
    // 否则一个从没改过主题的用户会被服务端默认值压掉自己的 localStorage 选择。
    updatedAt: typeof raw?.updatedAt === 'string' ? raw.updatedAt : null,
  };
}

function validatePrefsPatch(body) {
  const errors = [];
  const value = {};
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { errors: ['body must be a JSON object'], value };
  for (const key of Object.keys(body)) {
    if (key === 'theme') {
      if (!PREFS_THEMES.includes(body.theme)) errors.push('theme must be dark / light / sepia');
      else value.theme = body.theme;
    } else if (key === 'accent') {
      if (!PREFS_ACCENTS.includes(body.accent)) errors.push('accent must be blue / gold / teal');
      else value.accent = body.accent;
    } else {
      errors.push('unsupported field "' + key + '"');
    }
  }
  return { errors, value };
}

function writePrefsAtomic(root, prefs) {
  const dir = join(root, '.state');
  mkdirSync(dir, { recursive: true });
  const target = prefsPath(root);
  const tmp = target + '.tmp-' + process.pid + '-' + Date.now();
  writeFileSync(tmp, JSON.stringify(prefs, null, 2) + '\n');
  try { renameSync(tmp, target); }
  catch (e) {
    try { rmSync(tmp, { force: true }); } catch { /* 清理失败不掩盖真实错误 */ }
    throw e;
  }
}

// --- GET /api/writer/options（计划 §7.26-4 / §7.35-B）：设置页「模型 / 思考强度」下拉的数据源 ---
// 来源①：写死的白名单命令 `mcode provider list --json`——**不接任何用户输入**（无 query / body）；
// 5 秒超时、失败降级空列表（设置页据此回退文本框，不报错）。
// 来源②（计划 §7.35-B）：`~/.minimax/config.yaml` 里 `provider.<name>.models` 的**键名**——
// mcode 的托管 provider 把 models 报成 []，真实模型清单只在这份 YAML 里（实测 MiniMax-M3 / M3.1-Flash / M4）。
// 受限解析只认「provider → 提供方 → models → 模型名」这四层，**其余字段一律不读**（apiKey / baseURL
// 等敏感或无关内容连取都不取）；文件缺失 / 读不动 / 结构不符 → 静默跳过（不报错、不编造）。
// 结果缓存 60 秒（provider 列表很少变，而设置页每次打开都 spawn 一次是浪费）。
// efforts 是静态五档：mcode 的 --effort 本身是自由值，这里只给常用档位，用户仍可用「自定义…」填别的。
export const WRITER_EFFORTS = Object.freeze(['off', 'low', 'medium', 'high', 'max']);
const WRITER_COMMAND = 'mcode provider list --json';
// 实测 mcode provider list --json 冷启动 ~14s（不是 5s）：先打印 6KB JSON，再继续打印日志 6s 才退出。
// 原来的 5s timeout 把进程在 JSON 打印前就杀掉，于是永远只剩 minimax 配置的 4 个模型。
const WRITER_TIMEOUT_MS = 30_000;
const WRITER_CACHE_TTL_MS = 60_000;

// 默认读数路径 = ~/.minimax/config.yaml（与 mcode 的 ~/.mcode 同级）。
// 注入点（createServer 的 writerMinimaxPath）让测试用假文件，绝不读本机真实配置。
export function defaultMinimaxConfigPath(home = homedir()) {
  return join(home, '.minimax', 'config.yaml');
}

// 受限 YAML 解析：只按缩进取 provider.<name>.models.<model> 四个键层。
// 用「缩进栈」而不是 YAML 库（零依赖铁律）：同一层缩进出现就弹栈，严格四层才认——
// 结构不符（多/少一层、list 项、注释）一律不产出，绝不把别的块猜成模型清单。
export function parseMinimaxModels(text) {
  const out = [];
  const stack = [];
  for (const raw of String(text ?? '').split(/\r?\n/)) {
    const line = raw.replace(/\t/g, '  ');
    if (!line.trim() || /^\s*#/.test(line)) continue;
    const indent = line.length - line.trimStart().length;
    const keyMatch = /^\s*([^:#][^:]*?)\s*:/.exec(line);
    if (!keyMatch) continue;
    const key = keyMatch[1].trim().replace(/^["']|["']$/g, '');
    if (!key) continue;
    while (stack.length && stack[stack.length - 1].indent >= indent) stack.pop();
    stack.push({ indent, key });
    if (stack.length !== 4) continue;
    if (stack[0].indent !== 0 || stack[2].key !== 'models') continue;
    // provider.<name>.models.<model> → <name>/<model>（内置 minimax 等）
    // custom_provider.<name>.models.<model> → custom_provider:<name>/<model>（与 mcode provider list 的 providerId 同形）
    let provider = null;
    if (stack[0].key === 'provider') provider = stack[1].key;
    else if (stack[0].key === 'custom_provider') provider = 'custom_provider:' + stack[1].key;
    else continue;
    const model = stack[3].key;
    if (!provider || !model) continue;
    if (out.some(entry => entry.provider === provider && entry.model === model)) continue;
    out.push({ provider, model });
  }
  return out;
}

// 读 ~/.minimax/config.yaml 的模型候选；任何失败（缺失 / 权限 / 坏内容）→ 空数组，不抛、不报错、不编造。
export function readMinimaxModels({ minimaxPath = defaultMinimaxConfigPath(), read = null } = {}) {
  try {
    const text = read ? read(minimaxPath) : readFileSync(minimaxPath, 'utf8');
    return parseMinimaxModels(text).map(entry => ({ value: entry.provider + '/' + entry.model, label: entry.model }));
  } catch {
    return [];
  }
}

// 合并来源：按 value 去重（先到先得——mcode 的 displayName 更友好就保留它），再按 value 稳定排序。
// 排序是确定性契约：同一组输入永远给出同一顺序，下拉不随来源遍历顺序抖动。
// 来源③（计划 §7.37-4）是**宿主 llm 清单**：同一 value 已被前两源收录时也要打上 host:true
// （那个模型宿主也能用，设置页据此在 writer=dsh 时优先展示），绝不因为去重就丢掉「来源③有数据」这个事实。
export function mergeWriterModels(mcodeModels, minimaxModels, hostModels = []) {
  const byValue = new Map();
  const add = (list, fromHost) => {
    for (const model of Array.isArray(list) ? list : []) {
      if (!model || typeof model.value !== 'string' || !model.value) continue;
      const existing = byValue.get(model.value);
      if (existing) {
        if (fromHost) existing.host = true;
        continue;
      }
      const label = typeof model.label === 'string' && model.label ? model.label : model.value;
      const entry = { value: model.value, label };
      if (fromHost) entry.host = true;
      byValue.set(model.value, entry);
    }
  };
  add(mcodeModels, false);
  add(minimaxModels, false);
  add(hostModels, true);
  return [...byValue.values()].sort((a, b) => a.value.localeCompare(b.value));
}

// --- 来源③（计划 §7.37-4）：宿主 llm 的模型清单 ---
// 桥地址（LORE_WRITER_BRIDGE）+ 令牌由插件注入给 wiki 子进程；把桥 URL 的路径换成
// /dsh-lore/llm/models 就是插件侧那个只读端点。插件不在 / 端点没挂 / 宿主没有 llm 服务
// → 拿不到就**跳过这一源**（设置页回退现有两源，不报错、更不编造候选）。
export const LLM_MODELS_ROUTE_PATH = '/dsh-lore/llm/models';
export const HOST_MODELS_TIMEOUT_MS = 3000;
export const HOST_MODELS_LIMIT = 200;

// 桥 URL（…/dsh-lore/write）→ 模型清单 URL（同源、同端口，只换路径）。
export function hostModelsUrl(bridgeUrl) {
  try {
    const parsed = new URL(String(bridgeUrl));
    parsed.pathname = LLM_MODELS_ROUTE_PATH;
    parsed.search = '';
    parsed.hash = '';
    return parsed.toString();
  } catch { return null; }
}

// 一次宿主模型清单请求：**永不抛**（网络失败 / 超时 / 非 2xx / 坏 JSON 全部收敛成结构化结果）。
// 返回 { ok:true, models } 或 { ok:false, models:[], reason }；reason='no-bridge' = 根本没配桥
// （= 旧行为，调用方不附任何诊断字段）。
// 同源闸在插件侧：请求必须带 Origin（= 桥 URL 的源，与写手桥同一个做法）+ 令牌头。
export async function fetchHostLlmModels({ env = process.env, fetchFn = fetch, timeoutMs = HOST_MODELS_TIMEOUT_MS } = {}) {
  const bridge = writerBridgeConfig(env);
  if (!bridge) return { ok: false, models: [], reason: 'no-bridge' };
  const url = hostModelsUrl(bridge.url);
  if (!url) return { ok: false, models: [], reason: 'bad-bridge-url' };
  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  let timer = null;
  let response = null;
  let text = '';
  let timedOut = false;
  try {
    response = await Promise.race([
      fetchFn(url, {
        method: 'GET',
        headers: {
          accept: 'application/json',
          [WRITER_TOKEN_HEADER]: String(bridge.token),
          origin: bridge.origin,
        },
        signal: controller ? controller.signal : undefined,
      }),
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          timedOut = true;
          try { controller?.abort?.(); } catch { /* 已结束 */ }
          reject(new Error('模型清单端点 ' + Math.round(timeoutMs / 1000) + ' 秒内没有响应'));
        }, timeoutMs);
      }),
    ]);
    text = typeof response?.text === 'function' ? await response.text() : '';
  } catch {
    return { ok: false, models: [], reason: timedOut ? 'timeout' : 'unreachable' };
  } finally {
    if (timer) clearTimeout(timer);
  }
  if (response && response.ok === false) {
    return { ok: false, models: [], reason: 'http-' + String(response.status ?? 0) };
  }
  let payload = null;
  try { payload = JSON.parse(text); } catch { return { ok: false, models: [], reason: 'bad-json' }; }
  if (!payload || typeof payload !== 'object' || payload.ok !== true || !Array.isArray(payload.models)) {
    return { ok: false, models: [], reason: typeof payload?.reason === 'string' ? payload.reason : 'no-models' };
  }
  const out = [];
  const seen = new Set();
  for (const model of payload.models) {
    const value = typeof model?.value === 'string' ? model.value.trim() : '';
    if (!value || seen.has(value)) continue;
    seen.add(value);
    out.push({
      value,
      label: typeof model?.label === 'string' && model.label.trim() ? model.label.trim() : value,
    });
    if (out.length >= HOST_MODELS_LIMIT) break;
  }
  return { ok: true, models: out, reason: null };
}

// mcode 的形状：{ providers: [{ providerId, models: [{ modelId, displayName }] }] }。
// 只取「值 / 标签」两样：value = '<providerId>/<modelId>'（写进 sync.json 的 model 字段就是这一形态），
// label = displayName（缺了退回 modelId——不编造名字）。坏 JSON / 缺字段逐条跳过，不整体抛错。
export function parseWriterModels(text) {
  const raw = String(text ?? '');
  let data;
  try { data = JSON.parse(raw); } catch {
    // mcode 0.x 在 stdout 的 JSON 后面继续打印带 ANSI 的时间戳日志（
    // 实测 `mcode provider list --json` 末尾有 "[2026-…] INFO: [] Subagent model rules reloaded …"）。
    // 旧实现直接 JSON.parse 整段 → 抛错 → 返回 []，设置页只剩 minimax 的 4 个模型，
    // mcode 自己配置的 custom_provider 全部消失。这里从首个 '{' 起做字符串感知的括号配对，
    // 只截取第一个完整 JSON 对象（之后的日志一律忽略）。
    const start = raw.indexOf('{');
    if (start < 0) return [];
    let depth = 0, inString = false, escaped = false, end = -1;
    for (let i = start; i < raw.length; i++) {
      const ch = raw[i];
      if (inString) {
        if (escaped) escaped = false;
        else if (ch === '\\') escaped = true;
        else if (ch === '"') inString = false;
        continue;
      }
      if (ch === '"') { inString = true; continue; }
      if (ch === '{') depth++;
      else if (ch === '}') { depth--; if (depth === 0) { end = i + 1; break; } }
    }
    if (end < 0) return [];
    try { data = JSON.parse(raw.slice(start, end)); } catch { return []; }
  }
  const providers = Array.isArray(data?.providers) ? data.providers : [];
  const models = [];
  for (const provider of providers) {
    if (!provider || typeof provider !== 'object') continue;
    const providerId = typeof provider.providerId === 'string' ? provider.providerId.trim() : '';
    if (!providerId) continue;
    for (const model of Array.isArray(provider.models) ? provider.models : []) {
      if (!model || typeof model !== 'object') continue;
      const modelId = typeof model.modelId === 'string' ? model.modelId.trim() : '';
      if (!modelId) continue;
      const label = typeof model.displayName === 'string' && model.displayName.trim()
        ? model.displayName.trim() : modelId;
      models.push({ value: providerId + '/' + modelId, label });
    }
  }
  return models;
}

// 跑一次白名单命令。execSync（不是 execFileSync）：Windows 上 mcode 是 .cmd 垫片，裸名必须过
// cmd.exe 才能解析（计划 §7.20 踩过 ENOENT）；命令字符串写死，没有任何用户输入拼进去。
// 失败（缺失 / 超时 / 非零退出 / 坏输出）一律降级为空列表——设置页据此回退文本框，不挡住保存。
// mcode 读不到也不影响 minimax 那份：两个来源各自独立降级，只有都读不到时 models 才是 []。
export function readWriterOptions({ exec = execSync, minimaxPath = defaultMinimaxConfigPath() } = {}) {
  let mcodeModels = [];
  try {
    const out = exec(WRITER_COMMAND, { encoding: 'utf8', timeout: WRITER_TIMEOUT_MS, windowsHide: true });
    mcodeModels = parseWriterModels(out);
  } catch {
    mcodeModels = [];
  }
  const minimaxModels = readMinimaxModels({ minimaxPath });
  return { models: mergeWriterModels(mcodeModels, minimaxModels), efforts: [...WRITER_EFFORTS], source: 'mcode' };
}

// 缓存按 exec 函数对象分桶（与 FUEL_CACHE 同款理由）：生产里恒为 execSync（同一函数对象）→ 60s 命中；
// 测试注入不同 stub 时互不串味，也不需要在进程里清全局缓存。
// 桶内再按 minimax 路径分段：同一进程里两个 server（注入了不同的假 config.yaml）不得互相读到对方的候选。
const WRITER_CACHE = new WeakMap();   // exec → Map(<minimax 路径> → { at, value })
const WRITER_REFRESHING = new Set();   // 生产路径：异步刷新 mcode provider 列表时去重

export function writerOptions({ exec = execSync, minimaxPath = defaultMinimaxConfigPath(), now = Date.now(), ttlMs = WRITER_CACHE_TTL_MS } = {}) {
  // now 有两种注入口径：createServer / handleApi 传的是**函数**（() => Date.now()，与 /api/prefs、
  // 首页刷新同一份注入），单测可能直接传数字。这里统一归一成毫秒数——否则「函数 - 数字」得到 NaN，
  // 缓存判定恒为 false，60 秒缓存形同虚设（设置页每次打开都 spawn 一次 mcode），且与设计 §7.26-4 不符。
  const at = typeof now === 'function' ? now() : now;
  let byKey = WRITER_CACHE.get(exec);
  if (!byKey) { byKey = new Map(); WRITER_CACHE.set(exec, byKey); }
  const key = minimaxPath ?? '';
  const hit = byKey.get(key);
  if (hit && at - hit.at < ttlMs) return hit.value;
  const value = readWriterOptions({ exec, minimaxPath });
  byKey.set(key, { at, value });
  return value;
}

// 生产热路径：绝不在请求上同步 execSync `mcode provider list --json`（本机冷启动 5s，实测阻塞整个
// wiki 事件循环）。命中缓存直接返回；未命中/过期时异步刷新（不阻塞），本次先用已有旧值或 minimax
// 目录的候选（只影响设置页下拉的完整度，几秒后自动补齐）。测试注入自定义 writerExec 时仍走同步
// writerOptions（保证注入桩的调用计数与同步契约）。
function startWriterRefresh(key, minimaxPath) {
  if (WRITER_REFRESHING.has(key)) return;
  WRITER_REFRESHING.add(key);
  try {
    exec(WRITER_COMMAND, { encoding: 'utf8', timeout: WRITER_TIMEOUT_MS, windowsHide: true }, (err, stdout) => {
      WRITER_REFRESHING.delete(key);
      let mcodeModels = [];
      try { if (!err) mcodeModels = parseWriterModels(stdout); } catch { mcodeModels = []; }
      let minimaxModels = [];
      try { minimaxModels = readMinimaxModels({ minimaxPath }); } catch { minimaxModels = []; }
      const value = { models: mergeWriterModels(mcodeModels, minimaxModels), efforts: [...WRITER_EFFORTS], source: 'mcode' };
      let bucket = WRITER_CACHE.get(execSync);
      if (!bucket) { bucket = new Map(); WRITER_CACHE.set(execSync, bucket); }
      bucket.set(key, { at: Date.now(), value });
    });
  } catch { WRITER_REFRESHING.delete(key); }
}

function writerOptionsFast({ minimaxPath = defaultMinimaxConfigPath(), now = Date.now(), ttlMs = WRITER_CACHE_TTL_MS, allowSpawn = false } = {}) {
  const at = typeof now === 'function' ? now() : now;
  let byKey = WRITER_CACHE.get(execSync);
  if (!byKey) { byKey = new Map(); WRITER_CACHE.set(execSync, byKey); }
  const key = minimaxPath ?? '';
  const hit = byKey.get(key);
  if (hit && at - hit.at < ttlMs) return hit.value;
  if (!WRITER_REFRESHING.has(key)) {
    // Windows 上 exec() 自己（创建 cmd.exe 子进程）也会阻塞调用线程 ~0.5s——所以请求路径必须
    // 先发响应，再在下一个事件循环刷新；启动预热（allowSpawn:true）才允许同步发起。
    if (allowSpawn) startWriterRefresh(key, minimaxPath);
    else setImmediate(() => startWriterRefresh(key, minimaxPath));
  }
  if (hit) return hit.value;
  let minimaxModels = [];
  try { minimaxModels = readMinimaxModels({ minimaxPath }); } catch { minimaxModels = []; }
  return { models: mergeWriterModels([], minimaxModels), efforts: [...WRITER_EFFORTS], source: 'mcode' };
}

// Only accept the local-loopback Host header on write APIs — blocks DNS-rebinding
// (a remote page resolving a hostname to 127.0.0.1 to POST against this server).
// 为什么**没有** `[::1]` 分支（遗留 🔵#9）：这里刻意不认 IPv6 回环。全仓所有监听都只绑 IPv4
// 127.0.0.1（本文件 createServer 的 listen、lib/serve.js:115、lib/portal.js:110 同款），IPv6 回环
// 请求根本到不了处理器——认它只是让读者以为存在一条 v6 面（「看起来比实际宽」）。而且 host 头是
// `[::1]:port`，下面按 ':' 切分后取到的是 `[`，那个分支连语法上都命中不了（双重死代码）。
// 将来若真绑 ::1，**必须**在这里同步加回判定，否则那条新监听会把写 API 暴露给任意 Host。
function localHost(req) {
  const host = (req.headers.host || '').split(':')[0];
  return host === '127.0.0.1' || host === 'localhost';
}

// Resolve a wiki-relative page path, refusing anything that escapes <root>/wiki.
function safeWikiPage(root, rel) {
  if (!/^[A-Za-z0-9_./-]+\.md$/.test(rel)) return null;
  const full = normalize(join(root, 'wiki', rel));
  const wikiRoot = normalize(join(root, 'wiki'));
  if (full !== wikiRoot && full.startsWith(wikiRoot + sep)) return full;
  return null;
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.md': 'text/markdown; charset=utf-8',
  '.svg': 'image/svg+xml',
};

// Resolve `rel` under ONE root: traversal guard + stat + dir→index.html.
// Split out of serveStatic so the SAME semantics (traversal guard / dir-301 / index) can be
// retried under a fallback root without a second implementation drifting from this one.
// Returns null when the resolved path escapes the root (→ 403); otherwise a probe object.
function staticProbe(rootDir, rel) {
  const root = normalize(rootDir).replace(/[/\\]+$/, '');
  const full = normalize(join(root, rel));
  // traversal guard: resolved path must stay within root.
  // (full === root is reachable for a bare "" rel, which the dir→index step resolves.)
  if (full !== root && !full.startsWith(root + sep)) return null;
  let st;
  try { st = statSync(full); } catch { return { root, full, st: null, isDir: false }; }
  if (!st.isDirectory()) return { root, full, st, isDir: false };
  let idx;
  try { idx = statSync(join(full, 'index.html')); } catch { idx = null; }
  if (!idx || idx.isDirectory()) return { root, full, st, isDir: true, indexMissing: true };
  return { root, full: join(full, 'index.html'), st: idx, isDir: true };
}

// fresh clone 的静态兜底：把 `site/…` 请求映射到仓库根的 `site/…`。
// 只映射 site 子树（fallback root 就是 <repo>/site），不扩大可读面——
// 否则 `/site/../secret` 会顺着回退读到仓库根的任意文件。
// 非 site 请求 → null（不做兜底）。
function siteFallbackFor(loreDir, rel) {
  if (rel !== 'site' && !rel.startsWith('site/')) return null;
  return {
    rootDir: join(dirname(resolve(loreDir)), 'site'),
    rel: rel.slice('site'.length).replace(/^\/+/, ''),
  };
}

// --- 壳静态资源的缓存击穿（计划 §7.37 复验残留 / 台账 t-78）---
// 现象：改了 site/shell.mjs，浏览器仍跑旧 JS（看起来修复没生效）。
// 原因：Chrome 对 ES module 有独立的模块缓存，静态文件的 no-store 对**已经加载过的模块**无效；
//      模块 URL 不带版本 → 命中旧模块。刷新页面也不一定换（浏览器按 URL 复用模块）。
// 做法：静态返回 HTML 时把占位符 __SHELL_ASSET_VERSION__ 换成 shell.mjs 的短指纹
//      （mtime + size 的 sha1 前 8 位；逐请求 stat 即可，几十微秒），shell.mjs 一变模块 URL 就变。
// 静态文件本身仍可离线直开：占位符没被替换时，壳里的 shellModuleUrl() 退化成本目录不带参数的模块。
export const SHELL_ASSET_PLACEHOLDER = '__SHELL_ASSET_VERSION__';

// shell.mjs 的短指纹。读不到（缺文件 / 权限）→ '0'：壳侧认不出 8 位 hex 就退化成无参数 URL，
// 页面照常可用——绝不因为算不出指纹让静态服务 500。
export function shellAssetVersion(dir, { stat = statSync } = {}) {
  try {
    const st = stat(join(String(dir ?? ''), 'shell.mjs'));
    if (!st || (typeof st.isFile === 'function' && !st.isFile())) return '0';
    return createHash('sha1').update(String(st.mtimeMs) + ':' + String(st.size)).digest('hex').slice(0, 8);
  } catch { return '0'; }
}

// 只替换占位符，HTML 其余字节原样（不做任何模板化，静态文件仍是可直开的普通 HTML）。
export function stampShellAssetVersion(html, version) {
  return String(html).split(SHELL_ASSET_PLACEHOLDER).join(String(version ?? '0'));
}

// Serve <root>/<rel> as a static file: traversal guard, dir→index.html, stream + MIME.
// Extracted so the per-repo server AND the portal share identical static semantics.
// reqPath = 原始请求 pathname（portal 下带 /<repo> 前缀）——目录无尾斜杠时 301 用它拼。
// fallback（可选）：primary 根下找不到目标时，用 { rootDir, rel } 在备用根再探一次。
// fresh clone 里 .lore/site/（migrate 副本，.gitignore）可能不存在，而仓库根有 site/——
// 静态兜底让 /site/ 永不 404 白屏。备用根同样走 traversal guard 与相同的 MIME/no-store。
export function serveStatic(rootDir, rel, res, reqPath = '/' + rel, fallback = null, req = null) {
  const primary = staticProbe(rootDir, rel);
  if (!primary) { res.writeHead(403); return res.end('forbidden'); }
  // usable = 指向真实文件；目录必须已经有 index.html（否则视为找不到，让备用根接手）。
  const usable = p => Boolean(p && p.st && !p.indexMissing && !p.st.isDirectory());
  let pick = usable(primary) ? primary : null;
  if (!pick && fallback) {
    const alt = staticProbe(fallback.rootDir, fallback.rel ?? rel);
    if (usable(alt)) pick = alt;
  }
  if (!pick) {
    // 目录存在但没 index.html：保留原有「先 301 补斜杠」的行为。
    if (primary.st && primary.isDir && !reqPath.endsWith('/')) {
      res.writeHead(301, { location: encodeURI(reqPath) + '/' });
      return res.end();
    }
    res.writeHead(404); return res.end('not found');
  }
  // directory request → serve its index.html, mirroring python http.server.
  // 无尾斜杠先 301 补上（python http.server 同款）：文档 URL 不带斜杠时，
  // 浏览器把 ./shell.mjs 解析到上一级 → 404 → 整壳白屏。
  // reqPath 是**解码后**的 pathname（createServer / portal 都用 decodeURIComponent），而 Location
  // 是 header 值、必须是合法 URI——目录名含空格 / 非 ASCII 时，直接回写解码形态会写出一个
  // 非法（且被浏览器按不同规则再解读）的 Location：`/my dir/`（遗留 🔵#17）。
  // → 重新 encodeURI 回 percent-encoded 形态；`/` 不被编码，路径结构保持原样。
  if (pick.isDir && !reqPath.endsWith('/')) {
    res.writeHead(301, { location: encodeURI(reqPath) + '/' });
    return res.end();
  }

  // 静态大文本（shell.mjs / HTML / manifest 等）gzip：本地 1.3MB manifest 实测 1360KB→83KB、2ms，
  // 首屏三份 JSON 的响应时间从 ~110ms 降到几十 ms。只有客户端声明支持 gzip 才压缩；其余路径字节不变。
  const ext = extname(pick.full).toLowerCase();
  const wantsGzip = Boolean(req && pick.st && pick.st.size >= 8192 && /\bgzip\b/.test(String(req.headers && req.headers['accept-encoding'] || '')));
  if (wantsGzip && ['.html', '.mjs', '.js', '.css', '.json', '.md', '.svg'].includes(ext)) {
    try {
      let buf = readFileSync(pick.full);
      if (ext === '.html') {
        const html = buf.toString('utf8');
        if (html.includes(SHELL_ASSET_PLACEHOLDER)) buf = Buffer.from(stampShellAssetVersion(html, shellAssetVersion(dirname(pick.full))));
      }
      const gz = gzipSync(buf, { level: 1 });
      res.writeHead(200, { 'content-type': MIME[ext] ?? 'application/octet-stream', 'cache-control': 'no-store',
        'content-encoding': 'gzip', 'content-length': gz.length, vary: 'Accept-Encoding' });
      return res.end(gz);
    } catch { /* 读不到就退回下方流式路径 */ }
  }

  // HTML 里的壳版本占位符由**服务端**盖戳（见上方 shellAssetVersion 注释）。
  // 只有真的含占位符的 HTML 走这条路；其余静态文件仍是原来的流式路径（字节级不变）。
  if (ext === '.html') {
    try {
      const html = readFileSync(pick.full, 'utf8');
      if (html.includes(SHELL_ASSET_PLACEHOLDER)) {
        const body = stampShellAssetVersion(html, shellAssetVersion(dirname(pick.full)));
        res.writeHead(200, {
          'content-type': MIME['.html'],
          'cache-control': 'no-store',
          'content-length': Buffer.byteLength(body),
        });
        return res.end(body);
      }
    } catch { /* 读不出来就退回下面的流式路径（错误由 stream.on('error') 统一 500） */ }
  }

  const stream = createReadStream(pick.full);
  stream.on('error', () => {
    if (!res.headersSent) res.writeHead(500);
    res.end();
  });
  // no-store：本地工具彻底不缓存。no-cache 无验证器（无 Last-Modified/ETag）时，
  // 浏览器对 SPA fetch 仍可能吃 disk cache → 显示旧 wiki 页 / 旧 shell.mjs（白屏）。
  // 127.0.0.1 毫秒级重下，零体感——用 no-store 根治，别留缓存歧义。
  res.writeHead(200, {
    'content-type': MIME[extname(pick.full)] ?? 'application/octet-stream',
    'cache-control': 'no-store',
  });
  stream.pipe(res);
}

// --- per-repo 形态的跨仓 manifest **同源**路由（代码评审 R4 🟡#1）---
// 为什么需要它：per-repo 形态下壳跑在 127.0.0.1:<本仓端口>，而**其它仓**只在 portal 端口上有。
// 壳原先直接 fetch `http://127.0.0.1:7842/<repo>/wiki/.manifest.json`——跨源请求，而本 server
// 刻意不发 access-control-allow-origin（见下）→ 浏览器把每个请求都拦掉，跨仓搜索在 per-repo
// 形态下 100% 不可用，且随每次按键重发（请求风暴）。
// 为什么选同源路由而不是给响应加 ACAO：ACAO 一旦发出，本机**任意端口上的任意页面**都能读走本
// server 的全部响应（wiki 正文 / status / 队列读数），本地工具不该开这个读口子；同源路由把新增
// 读面收窄到「一张 manifest」，且数据源是本机注册表——**不经过 portal，portal 没起也能用**。
// 安全：只认注册表里**精确**登记的仓库名（不猜名、不拼路径）；rel 固定为 wiki/.manifest.json——
// 不接任意路径，杜绝把 /cross 变成任意文件读器；未登记 / 注册表缺失 → 404（不泄露本机目录结构）。
const CROSS_MANIFEST_RE = /^\/cross\/([^/]+)\/wiki\/\.manifest\.json$/;

export function serveCrossManifest(req, res, pathname, reposPath) {
  const m = pathname.match(CROSS_MANIFEST_RE);
  if (!m) return false;
  if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); return res.end('method not allowed'); }
  let entries = [];
  try { entries = JSON.parse(readFileSync(reposPath, 'utf8')) ?? []; } catch { entries = []; }
  const hit = Array.isArray(entries)
    ? entries.find(e => e && e.name === m[1] && typeof e.loreDir === 'string') : null;
  if (!hit) { res.writeHead(404); return res.end('unknown repo'); }
  // 复用 serveStatic：同一套 traversal 守卫 / MIME / no-store 语义——本地工具的动态内容必须 no-store，
  // 否则「server 是新的、用户看到旧的」这条老坑会换一张 manifest 重演。
  serveStatic(hit.loreDir, 'wiki/.manifest.json', res, pathname);
  return true;
}

const PORTAL_PORT = 7842;   // 与 lib/portal.js 固定端口一致

// 首页刷新串行闸：模块级（per-repo root）。进程内单例即可——刷新动作本身就是本服务器的子进程。
// 首页刷新串行闸：key → 启动时间戳。子进程挂死（永不 exit）时按 TTL 过期放行，
// 否则一次挂死会让「现在刷新」永久 busy。TTL 必须大于一次生成的最坏耗时（25 分钟）。
export const HOME_REFRESH_TTL_MS = 25 * 60 * 1000;
const HOME_REFRESH_INFLIGHT = new Map();

// 流水线后台任务表（进程内）：Map(归一化 loreDir → { kind, promise })。
// 同一仓同一时间只允许一个活动任务；磁盘残留 running 由启动时 recoverOnce 处理。
const PIPELINE_TASKS = new Map();
function pipelineTaskKey(root) { return homeRefreshKey(root); }

// 串行闸的 key：同一份 lore 目录只能有一个刷新在飞。
// Windows 路径大小写不敏感（同一目录可能以不同大小写出现）→ 归一；POSIX 大小写敏感
// （/repo 与 /Repo 是两个目录）→ 绝不 toLowerCase，否则两个不同仓库会误共享一把闸。
export function homeRefreshKey(root, platform = process.platform) {
  const key = resolve(root);
  return platform === 'win32' ? key.toLowerCase() : key;
}
// --- 写手可用性（刷新端点的失败文案必须点名「哪个写手、为什么」，计划 §7.35-A）---
// 探测器有两种形状：
//   ① lib/backend.js 的 probeBackends → { available: [...], reasons: { name: { kind, message } }, via }；
//   ② 老注入口径 / 既有测试桩 → 直接一个可用名单数组。
// 两种都认（normalizeProbe），绝不让「注入口径」决定文案精度。
// via（计划 §7.36）：写手「怎么可用的」——目前唯一取值 'plugin-bridge'（dsh 经 DSH 插件桥）。
export function normalizeProbe(result) {
  if (Array.isArray(result)) return { available: result, reasons: {}, via: {} };
  const available = Array.isArray(result?.available) ? result.available : [];
  const reasons = result && typeof result.reasons === 'object' && result.reasons ? result.reasons : {};
  const via = result && typeof result.via === 'object' && result.via ? result.via : {};
  return { available, reasons, via };
}

// 没有可用写手时的失败文案：逐个点名 enabled 写手与它的原因（bin-missing / timeout / other 原文）。
// 探测没给原因时也如实说「原因未记录」——绝不退回笼统的「写手不可用」。
export function writerUnavailableMessage(probeResult, writers = ENABLED_WRITERS) {
  const { available, reasons } = normalizeProbe(probeResult);
  if (available.length) return null;
  const parts = writers.map(name => {
    const reason = reasons[name];
    const message = typeof reason?.message === 'string' && reason.message.trim() ? reason.message.trim() : null;
    const kind = typeof reason?.kind === 'string' && reason.kind.trim() ? reason.kind.trim() : null;
    return name + '：' + (message ?? ('探测失败（' + (kind ?? '原因未记录') + '）'));
  });
  return '写手不可用：' + parts.join('；') + '。跑 lore doctor 看细节，或在设置页改选另一个写手。';
}

let HOME_JOB_SEQ = 0;
const slashLower = p => normalize(p ?? '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();

// 全部本地 API 的共享处理器：per-repo server 直挂根路径；portal 剥 /<name> 前缀后按 repo 转发。
// 返回 true = 已响应；false = 非 API 路径（调用方继续静态/404）。
// Local write APIs (only reachable on 127.0.0.1). Scoped to <root>/.state and
// a read of <root>/wiki; never write arbitrary paths.
//
// --- fuel 的短 TTL 缓存（审计 🟡#3 / 阶段 B 验收 8）---
// 为什么必须缓存：fuelReadout → captureReadout → gitWindow 会 **spawn 一次 `git log`**，
// 而 execFileSync 是同步的——每个 /api/sync/status 请求都会把事件循环卡住约 1 秒（实测 0.98/1.08/1.10s），
// 壳却每 15s 轮询一次 status，这个热路径花不起。
// 为什么 30s 的陈旧可以接受：fuel 的两个可变读数的最小变化粒度是「天」（days_since_capture）
// 与「提交数」（capture_pct = 窗口内 decision/commit）——30 秒的延迟不会把 38% 读成别的数，
// 只会在真实提交刚落地后晚 30 秒反映；换来的是轮询请求从 ~1s 降到毫秒级。
// 只做缓存：派生逻辑仍**唯一在 lib/doctor.js 的 fuelReadout**（D3），这里绝不重写一套口径，
// 缓存的就是那个函数的返回值本身（键名/取值原样，契约零改动）。
// 键是 (exec, repoRoot) 两段、与下方 VERSION_STAMP_CACHE 同构：fuel 同样**由某个 exec 口径派生**
// （fuelReadout → captureReadout → gitWindow 里那次 `git log` 走的就是这个 exec），
// 同一个目录换一个 exec（测试注入 stub、或将来接入别的 git 封装）就应该重算，
// 否则同一进程里两个 createServer（不同 exec stub、同 root）会互相读到对方口径的陈旧 fuel
// ——那正是隔壁函数明文拒绝的事，这里不能自相矛盾。生产里 exec 恒为 execFileSync（同一函数对象），
// WeakMap 按函数对象分桶，命中率不受影响。
const FUEL_CACHE_TTL_MS = 30_000;
const FUEL_CACHE = new WeakMap();   // exec → Map(repoRoot → { at, value })；portal 形态下每个 repo 各一条

function fuelCached(repoRoot, exec, ttlMs = FUEL_CACHE_TTL_MS, now = Date.now()) {
  let byRepo = FUEL_CACHE.get(exec);
  if (!byRepo) { byRepo = new Map(); FUEL_CACHE.set(exec, byRepo); }
  const key = resolve(repoRoot);
  const hit = byRepo.get(key);
  if (hit && now - hit.at < ttlMs) return hit.value;
  const value = fuelReadout(key, { exec });
  byRepo.set(key, { at: now, value });
  // 惰性清过期项：只在这一条 key 被访问时顺带扫一遍——portal 的 repo 数是个位数，够用且无需定时器。
  for (const [k, v] of byRepo) if (now - v.at >= ttlMs) byRepo.delete(k);
  return value;
}

// --- 版本戳（预算窗口键）的短 TTL 缓存 ---
// 为什么必须缓存：budgetStatus → versionStamp（lib/cost.js:41）会 **spawn 一次 `git describe --tags`**，
// 同样是同步的 execFileSync。fuel 缓存命中后，这一条是 status 热路径上**唯一**剩余的 git 冷启动
// （实测单独 506/682ms，via budgetStatus 877ms），不消除就永远到不了毫秒级。
// 为什么选「只缓存版本戳」而不是「把整个 status 载荷一起缓存」（二选一里选更简的）：
//   ① 更简——status 载荷里 config / runner_running / last_finalize / used / exceeded 都是**便宜且会变**的
//      读数（各读一个 json / ndjson 文件），整载荷缓存会把它们一并冻住 30s：壳刚切的模式、刚跑起来的 runner
//      最长 30s 看不到，这是**语义降级**，不只是性能取舍；
//   ② 精度——贵的只有「派生」，所以只缓存派生结果（版本戳），其余每次照样现读，缓存面最小。
//   ③ 口径不动——缓存的是 lib/cost.js 的 versionStamp **本身的返回值**（D3：派生点唯一在 lib/cost.js），
//      这里只是把它当作 budgetStatus 的 `version` 入参注入（budgetStatus 签名本就支持 version 注入），
//      不重写任何预算口径、不改 budget 对象任何子字段。
// 为什么 30s 够（版本戳的变化粒度是「发版」= `git describe --tags`，比 fuel 的「天」还粗）：
//   发 tag 后 ≤30s 内，壳读到的可能是上一个版本的窗口键——可观察后果仅为「壳状态行的 used/exceeded 暂时按旧
//   窗口显示」；而**真正的闸本身不受影响**（lib/runner.js:87 每轮自算新鲜 versionStamp，不经过这个缓存），
//   且错报方向是保守（旧窗口条目只会让 used 更大，不会静默放行）。与 FUEL_CACHE_TTL_MS 同值，减少记忆负担。
// 为什么键是 (exec, repoRoot) 两段（FUEL_CACHE 同款同理由）：版本戳是**由某个 exec 口径派生的**，
//   缓存必须与口径绑定——同一个目录换一个 exec（测试注入 stub、或将来接入别的 git 封装）就应该重算，
//   否则会读到另一个口径的陈旧值。生产里 exec 恒为 execFileSync（同一函数对象），命中率不受影响。
const VERSION_STAMP_TTL_MS = 30_000;
const VERSION_STAMP_CACHE = new WeakMap();   // exec → Map(repoRoot → { at, value })；portal 形态下每个 repo 各一条

function versionStampCached(repoRoot, exec, ttlMs = VERSION_STAMP_TTL_MS, now = Date.now()) {
  let byRepo = VERSION_STAMP_CACHE.get(exec);
  if (!byRepo) { byRepo = new Map(); VERSION_STAMP_CACHE.set(exec, byRepo); }
  const key = resolve(repoRoot);
  const hit = byRepo.get(key);
  if (hit && now - hit.at < ttlMs) return hit.value;
  const value = versionStamp(key, { exec });
  byRepo.set(key, { at: now, value });
  // 惰性清过期项：与 fuelCached 同款（portal 的 repo 数是个位数，无需定时器）。
  for (const [k, v] of byRepo) if (now - v.at >= ttlMs) byRepo.delete(k);
  return value;
}

// --- 页面内「问一句」（实施计划 §7.39 / 台账 t-79）---
// 两段式：① GET /api/ask 本地检索（复用 lib/ask.js 的 searchPages + formatHits——与 CLI / MCP
// 完全同一份零 AI 检索，不新建索引、不写盘）；② POST /api/ask/ai 显式让写手归纳**一次**。
// 为什么 AI 单独一个端点、还必须由用户再点一下：检索是免费的本机读，归纳是花钱的模型调用；
// 一问就自动调模型会静默烧预算（本仓对「花钱的动作必须显式」的纪律）。
export const ASK_HIT_LIMIT_MAX = 8;            // 设计 §7.39-1：limit 夹在 1..8
export const ASK_DEFAULT_LIMIT = 5;
export const ASK_SNIPPET_CAP = 600;            // 列表里的切片：够判断「这条讲的是不是我要的」
export const ASK_PROMPT_SLICE_CAP = 1500;      // 喂给写手的单条切片上限（与 CLI 默认同口径）
export const ASK_PROMPT_SLICE_BUDGET = 8000;   // 设计 §7.39-2：命中切片总量 ≤8000 字符
export const ASK_TRUNCATION_NOTE = '（说明：切片总量超过 ' + ASK_PROMPT_SLICE_BUDGET
  + ' 字符，已按顺序截断；被截掉的部分请回答「不确定」。）';
export const ASK_NEEDS_WRITER_MESSAGE = '需要写手（插件桥或 CLI）：本机未配置，只能看本地命中';
// 计划 §7.40-2（真机缺陷②）：**空答案不是成功**。真机实测（2026-12-12 重启后）
// POST /api/ask/ai 返回 {ok:true, answer:"", usedHits:8}——桥只回了思考过程，页面却把空串当答案。
// 统一成这句可操作的人话（再点一次 / 换个写手），绝不 ok:true + 空串。
export const ASK_EMPTY_ANSWER_MESSAGE = '写手没有返回正文（可能只返回了思考过程）——再点一次或换个写手';
// 交互式提问的等待预算：写页是后台任务（插件桥默认 20 分钟），这里是用户盯着页面等答案——
// 2 分钟没回就按 postWriterBridge 的**既有**失败映射收敛成 {ok:false, reason:'timeout'}，
// 绝不让浏览器为一个点击挂十几分钟（超时/失败映射本身逐字沿用，没有新协议）。
export const ASK_BRIDGE_TIMEOUT_MS = 120_000;

// limit 归一：1..8，缺省 5；非数字也按缺省（不 400——limit 是分页提示，不是内容参数）。
export function clampAskLimit(value) {
  const n = typeof value === 'number' ? value : Number.parseInt(String(value ?? ''), 10);
  if (!Number.isFinite(n)) return ASK_DEFAULT_LIMIT;
  return Math.min(ASK_HIT_LIMIT_MAX, Math.max(1, Math.trunc(n)));
}

// wiki 页读取（现有读页口径：safeWikiPage 白名单 + readFileSync）。读不到返回 ''——
// 检索照常，只是那条命中没有切片（绝不因为一个坏页让整个问答失败）。
export function askReadPage(root, read = readFileSync) {
  return rel => {
    const full = safeWikiPage(root, String(rel ?? ''));
    if (!full) return '';
    try { return read(full, 'utf8'); } catch { return ''; }
  };
}

// 单条命中的切片正文：**复用 formatHits** 的切点 / 截断口径（只去掉它那行头部），
// 页面里的检索与 CLI / MCP 展示的切片才会逐字一致——不另写一套分节器。
function askSnippet(hit, readPage, sliceCap) {
  if (!hit || typeof readPage !== 'function') return '';
  const text = formatHits([hit], { readPage, limit: 1, sliceCap });
  const nl = text.indexOf('\n');
  return nl === -1 ? '' : text.slice(nl + 1);
}

// GET /api/ask 的载荷：hits = [{ page, title, section, snippet, path }]。
// page = 壳的页面键（<axis>/<id>，与 site/shell.mjs 的 FLAT 同键）——命中行点一下就跳该页；
// path = wiki 里的相对文件（页不存在于当前 manifest 时壳用它直开原文）。
// 无命中 = 空数组（不是错误）；manifest 缺失 = 空数组（还没 sync，不是 500）。
export function askHits(root, query, { limit = ASK_DEFAULT_LIMIT, sliceCap = ASK_SNIPPET_CAP, read = readFileSync } = {}) {
  const readPage = askReadPage(root, read);
  let manifest = null;
  try { manifest = JSON.parse(String(read(join(root, 'wiki', '.manifest.json'), 'utf8'))); } catch { manifest = null; }
  if (!manifest) return [];
  return searchPages(manifest, query).slice(0, clampAskLimit(limit)).map(hit => ({
    page: hit.axis + '/' + hit.id,
    title: hit.title || hit.id,
    section: hit.section ?? null,
    snippet: askSnippet(hit, readPage, sliceCap),
    path: hit.path,
  }));
}

// 组装一次 AI 问答的 prompt（纯函数，端点与单测共用）：指令 + ≤8000 字符切片 + 问题。
// 切片正文**永远在服务端现读**（只接受 path / section 这种选择器，不接受客户端塞进来的文本），
// 免得任意内容被拼进模型 prompt。设计 §7.39-2 的指令原样落在这里：只依据切片、不确定就说不确定、
// 不编造、结尾附来源页。
export function buildAskPrompt({ question, hits = [], root = null, readPage = null, sliceCap = ASK_PROMPT_SLICE_CAP, budget = ASK_PROMPT_SLICE_BUDGET } = {}) {
  const q = String(question ?? '').trim();
  const reader = typeof readPage === 'function' ? readPage : (root ? askReadPage(root) : () => '');
  const list = (Array.isArray(hits) ? hits : []).slice(0, ASK_HIT_LIMIT_MAX)
    .filter(hit => hit && typeof hit === 'object');
  const head = [
    '只依据下列文档切片回答问题；不确定就说不确定；不编造；结尾附来源页（用切片标题里的路径）。',
    '切片没有覆盖的问题，直接说「切片里没有」，不要用切片之外的知识补全。',
  ].join('\n');
  const blocks = [];
  let used = 0;
  let usedHits = 0;
  let truncated = false;
  for (const hit of list) {
    const body = askSnippet({ path: hit.path, section: hit.section ?? null, axis: hit.axis, id: hit.id, title: hit.title, score: hit.score }, reader, sliceCap);
    const label = String(hit.path ?? '（未知页）') + (hit.section ? '#' + hit.section : '') + (hit.title ? '（' + hit.title + '）' : '');
    const block = '### ' + label + '\n' + (body || '（这一页没有可用的节切片）');
    const room = budget - used;
    if (block.length > room) {
      if (room > 0) { blocks.push(block.slice(0, room)); usedHits += 1; }
      truncated = true;
      break;
    }
    blocks.push(block);
    used += block.length;
    usedHits += 1;
  }
  if (!blocks.length) blocks.push('（本地没有命中切片：请回答「不确定」，并说明没有可用资料。）');
  const prompt = head + '\n\n' + blocks.join('\n\n') + (truncated ? '\n\n' + ASK_TRUNCATION_NOTE : '')
    + '\n\n问题：' + q;
  return { prompt, usedHits, truncated, sliceChars: used };
}

export async function handleApi(root, req, res, pathname, { spawnFn = spawn, reposPath = join(homedir(), '.lore', 'repos.json'), exec = execFileSync, fuelTtlMs = FUEL_CACHE_TTL_MS, versionTtlMs = VERSION_STAMP_TTL_MS, probeFn = probeBackends, refreshTtlMs = HOME_REFRESH_TTL_MS, writerExec = execSync, writerTtlMs = WRITER_CACHE_TTL_MS, writerMinimaxPath = defaultMinimaxConfigPath(), now = () => Date.now(), bridgeEnv = process.env, hostFetch = fetch, writer = null, pipelineWriter = null, resolveWriter = null, pipeline = null } = {}) {
  const pipelineClock = () => {
    const v = typeof now === 'function' ? now() : now;
    if (v instanceof Date) return new Date(v.getTime());
    const d = new Date(Number(v));
    return Number.isNaN(d.getTime()) ? new Date() : d;
  };
  // 写 API 都必须过 localhost Host 检查（防 DNS-rebinding）；PUT 与 POST 同权。
  if ((req.method === 'POST' || req.method === 'PUT') && pathname.startsWith('/api/') && !localHost(req)) {
    sendJson(res, 403, { error: 'forbidden host' });
    return true;
  }
  // --- S7 壳打开传感器（设计 2026-09-09 §7 / §4.4）：壳记 page-open，喂 ② 期再入简报与 wiki 健康度 ---
  // 记录形状与写入纪律的唯一真源在 lib/human.js（S4 存储层），这里只做「校验 → 追加」。
  // localHost 防护由上方统一 POST /api/* 闸门覆盖；page 沿用 safeWikiPage 白名单（仅 root/wiki 内的 .md）。
  if (req.method === 'POST' && pathname === '/api/human/visit') {
    let body;
    try { body = await readJson(req); } catch { return sendJson(res, 400, { error: 'bad json' }); }
    const page = String(body.page ?? '');
    if (!safeWikiPage(root, page)) return sendJson(res, 400, { error: 'invalid page' });
    try {
      const r = appendHuman(root, 'visits', visitRecord({ page }));
      return sendJson(res, 200, { ok: true, page, deduped: r.deduped });
    } catch (e) {
      // 未 init（无 .lore）→ 明确报错（绝不静默写散文件）；壳侧 catch 掉即降级，阅读不受影响。
      if (e instanceof HumanStoreError) return sendJson(res, 404, { error: e.code });
      return sendJson(res, 500, { error: 'visit failed' });
    }
  }

  // --- B1 同步控制 API（spec 2026-06-09-lore-sync-console）---
  if (req.method === 'GET' && pathname === '/api/sync/status') {
    const stateDir = join(root, '.state');
    const config = readSyncConfig(stateDir);
    let lastFinalize = null;
    try { lastFinalize = JSON.parse(readFileSync(join(root, 'wiki', '.manifest.json'), 'utf8')).generated ?? null; }
    catch { /* 无 manifest（未 sync）→ null */ }
    // 预算闸的**可见出口**（审计 D4）：auto 因超预算静默停摆时，壳状态行必须读得到原因。
    // 未配置预算也照报（configured:false）——「为什么没跑」要能一眼看出是没配还是超了。
    // repoRoot：createServer(root) 的 root **就是 .lore 目录本身**（test/server.test.js:420、lib/serve.js:219），
    // 而预算版本戳与下面的 fuel 都要的是**仓库根**——统一从 root 的父目录推导，不猜、不"顺手修"传参。
    const repoRoot = join(resolve(root), '..');
    const budgetCfg = readBudgetConfig(stateDir);
    // 版本戳（预算窗口键）：唯一剩余的 per-request git spawn 就在这里，走上面的 30s TTL 缓存。
    // 传 `version` 进 budgetStatus 即让它跳过内部 versionStamp(repoRoot,{exec})——口径与 library 完全同一份。
    const budgetVersion = versionStampCached(repoRoot, exec, versionTtlMs);
    const bs = budgetStatus({
      stateDir, repoRoot,
      budget: budgetCfg.budget, dimension: budgetCfg.dimension, exec,
      version: budgetVersion,
    });
    // 壳状态行的燃料读数（设计 §5.3 底部 / §5.5；壳阶段 B）。派生**唯一在 lib/doctor.js 的 fuelReadout**
    // （计划 D3：同源同口径，绝不在 server.js 重写一套，否则与 `lore doctor` 漂移即可信度崩塌）。
    // 取不到的数一律 'unknown'（UNKNOWN），**绝不用 0 冒充**；未 init / 非 git 也不崩（全 unknown）。
    // 性能：fuelReadout 的窗口派生内部要 spawn 一次 `git log`（同步、约 1s）→ 走上面的 30s TTL 缓存，
    // 否则壳每 15s 一次的状态轮询会各自阻塞事件循环一秒（审计 🟡#3）。
    const fuel = fuelCached(repoRoot, exec, fuelTtlMs);
    return sendJson(res, 200, {
      mode: config.mode, last_finalize: lastFinalize, config,
      runner_running: runnerAlive(stateDir, isAlive),
      budget: {
        configured: bs.configured, dimension: bs.dimension, budget: bs.budget,
        used: bs.used, exceeded: bs.exceeded, version: bs.version,
      },
      fuel,
    });
  }

  if (req.method === 'POST' && pathname === '/api/sync/config') {
    try {
      const body = await readJson(req);
      const patch = {};
      if ('debounce_minutes' in body) patch.debounce_minutes = Number(body.debounce_minutes);
      if ('schedule' in body) patch.schedule = body.schedule === null || body.schedule === '' ? null : String(body.schedule);
      if ('max_pages' in body) patch.max_pages = Number(body.max_pages);
      if ('backend' in body) patch.backend = String(body.backend);
      writeSyncConfig(join(root, '.state'), patch);      // 非法值 throw → 400
      return sendJson(res, 200, { ok: true, config: readSyncConfig(join(root, '.state')) });
    } catch { return sendJson(res, 400, { error: 'invalid config (debounce 0-1440, schedule HH:MM|null, max_pages 1-50, backend auto|mcode|dsh|claude|codex|opencode)' }); }
  }

  if (req.method === 'GET' && pathname === '/api/sync/runs') {
    return sendJson(res, 200, { runs: readAutoRuns(join(root, '.state')) });
  }

  // per-repo 形态的仓库切换数据源：读中央注册表 + 报告 portal 端口（壳跳 portal 切仓库）。
  if (req.method === 'GET' && pathname === '/repos.json') {
    let entries = [];
    try { entries = JSON.parse(readFileSync(reposPath, 'utf8')) ?? []; } catch { entries = []; }
    const current = entries.find(e => slashLower(e.loreDir) === slashLower(root))?.name ?? null;
    return sendJson(res, 200, { repos: entries.map(e => e.name), portal: PORTAL_PORT, current });
  }

  if (req.method === 'POST' && pathname === '/api/sync/mode') {
    try {
      const body = await readJson(req);
      const mode = String(body.mode ?? '');
      writeSyncMode(join(root, '.state'), mode);   // 非法值 throw → 400
      return sendJson(res, 200, { ok: true, mode });
    } catch {
      return sendJson(res, 400, { error: 'invalid mode (manual|notify|auto)' });
    }
  }

  if (req.method === 'POST' && pathname === '/api/sync/finalize') {
    try {
      // 与 hook.maybeRefresh 同款 detached finalize（A 接缝③）。不加防抖：finalize 幂等、最后写赢。
      // 刻意不 gate mode：manual 档关的是「自动」刷新，手动 ⟳ 正是 manual 档的用法——别给这里补 mode 检查。
      const child = spawnFn(process.execPath, [join(HERE, 'lib', 'sync.js'), 'finalize', root],
        { detached: true, stdio: 'ignore', windowsHide: true });
      child.once?.('error', () => {});   // 异步 spawn 失败（EMFILE 等）不能击落常驻 server
      child.unref();
      return sendJson(res, 200, { spawned: true });
    } catch { return sendJson(res, 500, { error: 'spawn failed' }); }
  }

  if (pathname === '/api/sync/rewrite-requests') {
    if (req.method === 'GET') {
      return sendJson(res, 200, { requests: readRewriteRequests(join(root, '.state')) });
    }
    if (req.method === 'POST') {
      try {
        const body = await readJson(req);
        const page = String(body.page ?? '');
        if (!safeWikiPage(root, page)) return sendJson(res, 400, { error: 'invalid page' });
        // 重写/改进：透传用户指令（截断防滥用）；无指令 = 排队/同步语义
        const instruction = body.instruction != null && String(body.instruction).trim()
          ? String(body.instruction).slice(0, 500) : undefined;
        return sendJson(res, 200, { ok: true, ...appendRewriteRequest(join(root, '.state'), { page, instruction }) });
      } catch { return sendJson(res, 400, { error: 'bad json' }); }
    }
  }

  // --- P4 消费端数据源（规格 §11；全部只读或只写 .state，动态内容 no-store）---
  if (pathname === '/api/map') {
    if (req.method !== 'GET') return sendJson(res, 405, { error: 'method not allowed' });
    try {
      return sendJson(res, 200, readMap(root), req);
    } catch (e) {
      const message = publicMessage(root, e);
      // readMap 对坏 JSON 只回 JSON.parse 原文（不带文件名）——这里补上「哪个文件坏了」，别让读者猜。
      const text = /map\.json/.test(message) ? message : 'map.json: ' + message;
      return sendJson(res, /map\.json missing/.test(text) ? 404 : 500, { error: text });
    }
  }

  if (pathname === '/api/glossary') {
    if (req.method !== 'GET') return sendJson(res, 405, { error: 'method not allowed' });
    try {
      // 未生成（缺文件）= 空态，不是错误：壳要能显示「术语表还没生成」而不是报错页。
      const glossary = readGlossary(root);
      return sendJson(res, 200, glossary ?? { version: 1, terms: [] }, req);
    } catch (e) {
      return sendJson(res, 500, { error: publicMessage(root, e) });
    }
  }

  if (pathname === '/api/gates') {
    if (req.method !== 'GET') return sendJson(res, 405, { error: 'method not allowed' });
    try {
      return sendJson(res, 200, readGates(root));
    } catch (e) {
      return sendJson(res, 500, { error: publicMessage(root, e) });
    }
  }

  // --- 页面内「问一句」①：本地检索（零 AI、不写盘；计划 §7.39 / t-79）---
  // 无命中 = {hits: []}（不是错误：页面据此提示「换个词试试」）；q 空 / 缺失 → 400。
  if (pathname === '/api/ask') {
    if (req.method !== 'GET') return sendJson(res, 405, { error: 'method not allowed' });
    let params;
    try { params = new URL(String(req.url ?? ''), 'http://x').searchParams; }
    catch { return sendJson(res, 400, { error: 'bad query' }); }
    const q = params.get('q');
    if (typeof q !== 'string' || !q.trim()) {
      return sendJson(res, 400, { error: 'q 必须是非空字符串（例如 /api/ask?q=自动档）' });
    }
    return sendJson(res, 200, { hits: askHits(root, q.trim(), { limit: clampAskLimit(params.get('limit')) }) });
  }

  // --- 页面内「问一句」②：显式让写手回答（**一次**调用；计划 §7.39-2）---
  // 不新增写手协议：直接把通用 prompt POST 给插件桥（/dsh-lore/write），不碰 writePage 的四段契约。
  if (pathname === '/api/ask/ai') {
    if (req.method !== 'POST') return sendJson(res, 405, { error: 'method not allowed' });
    let body;
    try { body = await readJson(req); } catch { return sendJson(res, 400, { error: 'bad json' }); }
    const q = typeof body?.q === 'string' ? body.q.trim() : '';
    if (!q) return sendJson(res, 400, { error: 'q 必须是非空字符串' });
    const bridge = writerBridgeConfig(bridgeEnv);
    // 没桥 = 本机没配写手：400 + 明确指路，且**一次也不调**（不假装成功、也不回落 CLI）。
    if (!bridge) return sendJson(res, 400, { error: ASK_NEEDS_WRITER_MESSAGE });
    // hits 是页面已经拿到的命中（只当选择器用：path / section）；没给就现搜一遍。
    const provided = Array.isArray(body.hits)
      ? body.hits.filter(hit => hit && typeof hit === 'object' && typeof hit.path === 'string')
      : [];
    const hits = provided.length ? provided : askHits(root, q, { limit: ASK_HIT_LIMIT_MAX });
    const built = buildAskPrompt({ question: q, hits, root });
    const reply = await postWriterBridge({
      url: bridge.url, token: bridge.token, origin: bridge.origin,
      body: { prompt: built.prompt }, timeoutMs: ASK_BRIDGE_TIMEOUT_MS, fetchFn: hostFetch,
    });
    // 桥返回的 detail **原样合并**（计划 §7.40-2 / 台账 t-88）：诊断不止块类型计数——
    // stopReason / sampleChunkKeys / textDeltaKeys / chars 才是定位「空答案真因」的读数。
    // 只挑 chunkTypes 会让上游看不见（真机：text-delta 28 段却正文空 = 字段名猜错，
    // 插件回来的 sampleChunkKeys 被这一层整段丢掉，于是只能看到块类型）。
    // 没有 detail 就是空对象：一个诊断字段都不编造。
    const failureDetail = () => (reply.detail && typeof reply.detail === 'object' && !Array.isArray(reply.detail)
      ? { ...reply.detail } : {});
    const emptyAnswer = () => {
      const detail = failureDetail();
      // 形状不回归：空答案的 detail 里 chunkTypes 键**恒在**（桥没给就是 null，与旧版逐字一致）。
      if (!('chunkTypes' in detail)) detail.chunkTypes = null;
      return sendJson(res, 200, {
        ok: false,
        reason: 'empty-answer',
        message: ASK_EMPTY_ANSWER_MESSAGE,
        detail,
      });
    };
    // 调用失败 → 200 {ok:false, reason, message}（不是 5xx：这是「这次没答上」，不是服务器坏了）。
    if (!reply.ok) {
      // 桥已经判定「空答案」→ 统一成本端这句文案（带上完整诊断）；其余失败照旧透传原因。
      if (reply.reason === 'empty-answer') return emptyAnswer();
      return sendJson(res, 200, {
        ok: false,
        reason: reply.reason ?? 'bridge-failed',
        message: reply.message || '写手桥没有给出原因',
        // 其它失败如果桥也带了 detail（诊断），同样原样合并；没有就**不出现**该键（形状不回归）。
        ...(reply.detail && typeof reply.detail === 'object' && !Array.isArray(reply.detail)
          ? { detail: failureDetail() } : {}),
      });
    }
    const answer = typeof reply.text === 'string' ? reply.text : '';
    // **绝不 ok:true + 空串**（计划 §7.40-2）：正常桥现在会自己报 empty-answer，这里再兜一层——
    // 老版本桥 / 别的实现回 {ok:true, text:"   "} 时同样按失败返回。
    if (answer.trim() === '') return emptyAnswer();
    return sendJson(res, 200, { ok: true, answer, usedHits: built.usedHits });
  }

  if (pathname === '/api/config') {
    if (req.method === 'GET') {
      try {
        return sendJson(res, 200, readConfigView(root));
      } catch (e) {
        return sendJson(res, 500, { error: publicMessage(root, e) });
      }
    }
    if (req.method === 'PUT') {
      let body;
      try { body = await readJson(req); }
      catch { return sendJson(res, 400, { error: 'bad json' }); }
      const checked = validateConfigPatch(body);
      if (checked.errors.length) return sendJson(res, 400, { error: checked.errors.join('; ') });
      try {
        // 只写 .lore/.state/sync.json：不改 budget.json、不碰仓库外任何路径。
        applyConfigPatch(join(root, '.state'), checked.value);
        return sendJson(res, 200, { ok: true, config: readConfigView(root) });
      } catch (e) {
        return sendJson(res, 500, { error: publicMessage(root, e) });
      }
    }
    return sendJson(res, 405, { error: 'method not allowed' });
  }

  // --- 外观偏好（计划 §7.26-1）---
  // GET 永远 200（读不到 = 默认值）；PUT 只接受白名单键值，非法 400 且不碰文件。
  if (pathname === '/api/prefs') {
    if (req.method === 'GET') return sendJson(res, 200, readPrefs(root));
    if (req.method === 'PUT') {
      let body;
      try { body = await readJson(req); }
      catch { return sendJson(res, 400, { error: 'bad json' }); }
      const checked = validatePrefsPatch(body);
      if (checked.errors.length) return sendJson(res, 400, { error: checked.errors.join('; ') });
      try {
        const current = readPrefs(root);
        const next = {
          theme: 'theme' in checked.value ? checked.value.theme : current.theme,
          accent: 'accent' in checked.value ? checked.value.accent : current.accent,
          updatedAt: new Date(now()).toISOString(),
        };
        writePrefsAtomic(root, next);
        return sendJson(res, 200, { ok: true, prefs: next });
      } catch (e) {
        return sendJson(res, 500, { error: publicMessage(root, e) });
      }
    }
    return sendJson(res, 405, { error: 'method not allowed' });
  }

  // --- 写手下拉数据源（计划 §7.26-4）：只跑写死的白名单命令，不接任何用户输入 ---
  if (pathname === '/api/writer/options') {
    if (req.method !== 'GET') return sendJson(res, 405, { error: 'method not allowed' });
    const base = writerExec === execSync
      ? writerOptionsFast({ minimaxPath: writerMinimaxPath, now, ttlMs: writerTtlMs })
      : writerOptions({ exec: writerExec, minimaxPath: writerMinimaxPath, now, ttlMs: writerTtlMs });
    // 来源③（计划 §7.37-4）：宿主 llm 的模型清单（dsh 写手真正能用的那些）。取不到就只保留现有两源；
    // 桥**配了但取不到**时附一条 host 诊断（不报错、不改候选）——静默少一源也是要能被查出来的。
    // hostFetch 是**所有宿主桥调用**的注入点（这里 + 下面的 /api/ask/ai）；生产恒为全局 fetch，
    // 单测注入假桥即可计数「一次都没调 / 恰好调了一次」。
    const host = await fetchHostLlmModels({ env: bridgeEnv, fetchFn: hostFetch });
    if (!host.ok) {
      if (host.reason === 'no-bridge') return sendJson(res, 200, base);
      return sendJson(res, 200, { ...base, host: { ok: false, reason: host.reason } });
    }
    return sendJson(res, 200, {
      ...base,
      models: mergeWriterModels(base.models, [], host.models),
      host: { ok: true, count: host.models.length },
    });
  }

  // --- 生成流水线（设计 2026-12-15 §2.4）---
  // GET /api/pipeline：纯只读视图（不写盘、不调 recoverOnce）。
  if (pathname === '/api/pipeline') {
    if (req.method !== 'GET') return sendJson(res, 405, { error: 'method not allowed' });
    const t = pipelineClock();
    return sendJson(res, 200, pipelineStatus(root, { now: t }));
  }

  if (pathname === '/api/pipeline/step') {
    if (req.method !== 'POST') return sendJson(res, 405, { error: 'method not allowed' });
    let body;
    try { body = await readJson(req); } catch { return sendJson(res, 400, { error: 'bad json' }); }
    const rawStep = body && body.step != null ? String(body.step) : '';
    if (rawStep && !STEPS.includes(rawStep)) {
      return sendJson(res, 400, { error: '未知步骤 "' + rawStep + '"（可选：' + STEPS.join('|') + '）' });
    }
    const force = body && body.force === true;
    const rerun = body && body.rerun === true;
    const clock = pipelineClock;
    const t = clock();
    // t-95 #12：先同步完成 runStep 的同一份闸门预检（峰时/日上限/busy）——
    // 预检被拒直接回 {ok:false, reason}，绝不先回 started:true 再由后台悄悄失败。
    const pre = precheckRunStep(root, { step: rawStep || undefined, force, now: t });
    if (pre.done) return sendJson(res, 200, { ok: true, done: true, step: 'done', message: pre.message || '流水线已是最新，没有待执行步骤' });
    if (!pre.ok) {
      if (pre.reason === 'busy') return sendJson(res, 200, { ok: false, reason: 'busy', message: pre.message || '该仓库已有流水线任务在运行' });
      if (pre.reason === 'peak') {
        return sendJson(res, 200, {
          ok: false, reason: 'peak', ...(pre.step ? { step: pre.step } : {}),
          nextOffPeakAt: pre.nextOffPeakAt ?? null,
          ...(pre.noOffPeak ? { noOffPeak: true } : {}),
          writer: pre.writerName,
          message: pre.message || '现在是高峰时段，本次未调用写手',
        });
      }
      if (pre.reason === 'daily-cap') {
        return sendJson(res, 200, {
          ok: false, reason: 'daily-cap', ...(pre.step ? { step: pre.step } : {}),
          used: pre.used, dailyCap: pre.dailyCap,
          message: pre.message || '今天已达调用上限',
        });
      }
      return sendJson(res, 200, {
        ok: false, reason: pre.reason, ...(pre.step ? { step: pre.step } : {}),
        ...(pre.message ? { message: pre.message } : {}),
      });
    }
    const target = pre.step;
    const key = pipelineTaskKey(root);
    const active = PIPELINE_TASKS.get(key);
    if (active) return sendJson(res, 200, { ok: false, reason: 'busy', message: '该仓库已有流水线任务在运行（' + (active.kind || 'task') + '）' });
    const isAi = AI_STEPS.includes(target);
    const writerName = pre.writerName;
    const taskWriter = pipelineWriter ?? writer ?? (pipeline && pipeline.writer) ?? null;
    const taskResolveWriter = resolveWriter ?? (pipeline && pipeline.resolveWriter) ?? null;
    const entry = { kind: target, startedAt: Date.now() };
    const p = (async () => {
      try {
        return await runStep(root, {
          step: target, force, rerun, writer: taskWriter, resolveWriter: taskResolveWriter, scheduleWriter: writerName,
          now: clock,
        });
      } catch (e) {
        return { ok: false, step: target, reason: 'error', message: String(e?.message ?? e) };
      }
    })();
    entry.promise = p;
    PIPELINE_TASKS.set(key, entry);
    const release = () => { if (PIPELINE_TASKS.get(key) === entry) PIPELINE_TASKS.delete(key); };
    p.then(release, release);
    if (isAi) return sendJson(res, 200, { ok: true, started: true, step: target });
    try {
      const result = await p;
      return sendJson(res, 200, {
        ok: !(result && result.ok === false), started: false, step: target, result,
        ...(result && result.summary ? { summary: result.summary } : {}),
      });
    } finally {
      release();
    }
  }

  if (pathname === '/api/pipeline/skip') {
    if (req.method !== 'POST') return sendJson(res, 405, { error: 'method not allowed' });
    let body;
    try { body = await readJson(req); } catch { return sendJson(res, 400, { error: 'bad json' }); }
    const step = body && body.step != null ? String(body.step) : '';
    if (!STEPS.includes(step)) return sendJson(res, 400, { error: '未知步骤 "' + step + '"（可选：' + STEPS.join('|') + '）' });
    const key = pipelineTaskKey(root);
    if (PIPELINE_TASKS.has(key)) return sendJson(res, 200, { ok: false, reason: 'busy', message: '该仓库已有流水线任务在运行，不能跳过正在执行的步骤' });
    const r = skipStep(root, { step, now: pipelineClock() });
    return sendJson(res, 200, { ...r, skipped: true });
  }

  if (pathname === '/api/pipeline/stop') {
    if (req.method !== 'POST') return sendJson(res, 405, { error: 'method not allowed' });
    let body = null;
    try { body = await readJson(req); } catch { /* body 可选：stop 不需要参数 */ }
    const r = requestStop(root, { now: pipelineClock() });
    return sendJson(res, 200, { ...r, ok: true, stopRequested: r.stopRequested === true });
  }

  if (pathname === '/api/pipeline/schedule') {
    if (req.method === 'GET') return sendJson(res, 200, loadSchedule(root));
    if (req.method === 'PUT') {
      let body;
      try { body = await readJson(req); } catch { return sendJson(res, 400, { error: 'bad json' }); }
      const current = loadSchedule(root);
      const checked = validateSchedule(body, { base: current });
      if (!checked.ok) return sendJson(res, 400, { error: checked.errors.join('；'), errors: checked.errors });
      try {
        const saved = saveSchedule(root, checked.value);
        return sendJson(res, 200, { ok: true, schedule: saved });
      } catch (e) {
        return sendJson(res, 500, { error: publicMessage(root, e) });
      }
    }
    return sendJson(res, 405, { error: 'method not allowed' });
  }

  // --- 节假日联网更新（2026-12-16）：GET 读上次结果元数据；POST 手动刷新（免费源 holiday-cn，当年+次年）。
  // 只在用户点「联网更新节假日」时打网络；失败返回 ok:false + 人话、保留现有表。
  if (pathname === '/api/pipeline/holidays') {
    if (req.method !== 'GET') return sendJson(res, 405, { error: 'method not allowed' });
    return sendJson(res, 200, { ok: true, meta: loadHolidayMeta(root) });
  }
  if (pathname === '/api/pipeline/holidays/refresh') {
    if (req.method !== 'POST') return sendJson(res, 405, { error: 'method not allowed' });
    let result;
    try { result = await refreshHolidays({ loreDir: root, now: pipelineClock(), fetchFn: hostFetch }); }
    catch (e) { result = { ok: false, message: '节假日更新失败：' + publicMessage(root, e) }; }
    return sendJson(res, 200, result);
  }

  // --- 首页刷新（规格 §8.5 / 计划 §7.3）：写端点之一（另一个是上面的 /api/prefs） ---
  // 只跑本地 `lore home`（不接受任意命令）；串行——同一时间只允许一个，
  // 忙时返回 { busy:true }，启动成功返回 { started:true, jobId }。非 POST → 405。
  // 可选 ?backend=mcode|dsh（计划 §7.41-4）：手动重试可换写手，透传成 `lore home --backend <name>`；
  // 缺省行为与以前逐字一致（不带该旗标）。手动点击不受 failures 退避限制——退避只约束自动档，
  // 每次尝试照旧记账（lib/sync.js 的 refreshHome(manual:true)）。
  if (pathname === '/api/home/refresh') {
    if (req.method !== 'POST') return sendJson(res, 405, { error: 'method not allowed' });
    let query = null;
    try { query = new URL(req.url, 'http://x').searchParams; } catch { query = null; }
    const backendParam = query ? query.get('backend') : null;
    let requested = null;
    if (backendParam !== null) {
      const name = String(backendParam).trim();
      // 白名单 + 字面量拼接：任何名字都不会被拼进 argv（只可能是这两个常量之一）。
      if (!ENABLED_WRITERS.includes(name)) {
        return sendJson(res, 400, { error: 'unknown backend: ' + name + '（可选：' + ENABLED_WRITERS.join('|') + '）' });
      }
      requested = name;
    }
    // 先探活写手再占闸（计划 §7.35-A）：没有可用写手时返回 503 并**点名哪个写手、为什么**
    // （dsh CLI 不在 PATH / mcode 超时 / 其它原文），绝不退回笼统的「写手不可用」。
    // 指定了写手就只探它——否则「mcode 可用」会盖住「你点的 dsh 不可用」，重试照样白跑。
    // 探测自身抛错不挡刷新——健康检查不该成为新的失败点（真正的失败仍进 failures.json，横幅照旧可见）。
    const probeOrder = requested ? [requested] : [...ENABLED_WRITERS];
    let unavailable = null;
    try { unavailable = writerUnavailableMessage(await probeFn({ order: probeOrder }), probeOrder); }
    catch { unavailable = null; }
    if (unavailable) return sendJson(res, 503, { error: unavailable, available: [], writers: probeOrder });
    const key = homeRefreshKey(root);
    const requestedAt = now();
    const startedAt = HOME_REFRESH_INFLIGHT.get(key);
    // 在飞且未超时 → busy；超过 TTL（子进程挂死）→ 视为已死，删掉旧标记后放行新的一次。
    if (startedAt != null && requestedAt - startedAt < refreshTtlMs) return sendJson(res, 200, { busy: true });
    if (startedAt != null) HOME_REFRESH_INFLIGHT.delete(key);
    HOME_REFRESH_INFLIGHT.set(key, requestedAt);
    // 只删除**本次**登记的那条（过期后可能已有新的一次登记，别把新标记删掉）。
    const done = () => { if (HOME_REFRESH_INFLIGHT.get(key) === requestedAt) HOME_REFRESH_INFLIGHT.delete(key); };
    const jobId = 'home-' + Date.now() + '-' + (++HOME_JOB_SEQ);
    // argv 只由常量组成：cli 路径 / 'home' / root / 可选 ['--backend', 'mcode'|'dsh']。
    const argv = [join(HERE, 'lib', 'cli.js'), 'home', root];
    if (requested) argv.push('--backend', requested);
    try {
      const child = spawnFn(process.execPath, argv,
        { detached: true, stdio: 'ignore', windowsHide: true });
      // 串行标记的释放点：进程退出（成功/失败都释放，绝不会永久 busy）+ TTL 兜底挂死。
      child.once?.('exit', done);
      child.once?.('error', done);
      child.unref?.();
      return sendJson(res, 200, { started: true, jobId });
    } catch (e) {
      done();
      return sendJson(res, 500, { error: 'spawn failed: ' + publicMessage(root, e) });
    }
  }

  // --- 首页失败快照（只读；计划 §7.41 / 台账 t-81）---
  // 为什么需要它：POST /api/home/refresh 立刻返回 {started:true}，失败细节只落 failures.json，
  // 页面看不到「为什么没更新」。这里给出**当前材料**对应的那条失败（含 lastMessage 里的
  // 无法溯源片段）与 .home.json 的回退/过期读数，壳据此渲染可操作的失败横幅。
  // 只读：派生唯一在 lib/sync.js 的 homeFailureSnapshot（绝不在这里读一遍 journal 另算一套哈希）。
  if (pathname === '/api/home/failure') {
    if (req.method !== 'GET') return sendJson(res, 405, { error: 'method not allowed' });
    try {
      return sendJson(res, 200, homeFailureSnapshot(root, { warn: () => {} }));
    } catch (e) {
      // 坏文件 fail-soft：壳拿不到详情也不该看到 500（首页其余部分照常可读）。
      return sendJson(res, 200, { entry: null });
    }
  }

  // --- 人工放行（写端点；计划 §7.42-C / 台账 t-82）---
  // POST /api/home/accept {materialHash, note?}：只有 .state/home-reject.json 存在、且它的 materialHash
  // 等于**当前**材料哈希时，才把候选段落写成正式版本（.home.json 的 fallback:false + manualAccept），
  // 并向 .state/home-accepts.ndjson 追加**一行**审计。材料变了 → 400（必须重新生成，绝不放行旧文案）。
  // 幂等：同一材料重复调用返回 { ok:true, already:true }，审计仍是同一行（不再追加）。
  if (pathname === '/api/home/accept') {
    if (req.method !== 'POST') return sendJson(res, 405, { error: 'method not allowed' });
    let body;
    try { body = await readJson(req); }
    catch { return sendJson(res, 400, { error: 'bad json' }); }
    const requestedHash = body && typeof body.materialHash === 'string' ? body.materialHash.trim() : '';
    if (!requestedHash) return sendJson(res, 400, { error: 'missing materialHash' });
    const note = body && typeof body.note === 'string' ? (body.note.trim().slice(0, 500) || null) : null;
    try {
      return sendJson(res, 200, acceptHomeReject(root, {
        materialHash: requestedHash, note, now: new Date(now()),
      }));
    } catch (e) {
      // 材料变了是**可操作**的 400：页面按钮旁边就能显示「请重新生成后再放行」。
      if (e && e.code === 'material-changed') {
        return sendJson(res, 400, { error: '材料已变化，请重新生成后再放行' });
      }
      return sendJson(res, 400, { error: publicMessage(root, e) });
    }
  }

  // --- 失败账（只读；规格 §2.1-3「停在自动重试的项必须在页面上明示」的数据出口）---
  if (pathname === '/api/failures') {
    if (req.method !== 'GET') return sendJson(res, 405, { error: 'method not allowed' });
    try {
      // 只读端点：坏文件不往 stderr 刷（读取口径本身已 fail-soft 成空表）。
      const state = readFailures(root, { warn: () => {} });
      const entries = Object.values(state.entries)
        .filter(e => e && typeof e === 'object')
        .sort((a, b) => String(a.key ?? '').localeCompare(String(b.key ?? '')));
      return sendJson(res, 200, { version: state.version, count: entries.length, entries });
    } catch (e) {
      return sendJson(res, 500, { error: publicMessage(root, e) });
    }
  }

  if (pathname === '/api/backend/probe') {
    if (req.method !== 'POST') return sendJson(res, 405, { error: 'method not allowed' });
    let body;
    try { body = await readJson(req); }
    catch { return sendJson(res, 400, { error: 'bad json' }); }
    // 'auto' 是合法档位（sync.json 的 backend 允许 auto）：它不等于某个具体写手，而是
    // 「enabled 全档」——等价于不传 backend。其余未知值仍是 400（配置漂移必须可见）。
    const raw = body?.backend == null ? null : String(body.backend);
    const requested = raw === 'auto' ? null : raw;
    if (requested !== null && !ALL_WRITERS.includes(requested)) {
      return sendJson(res, 400, { error: 'unknown backend: ' + requested });
    }
    const order = requested !== null ? [requested] : [...ENABLED_WRITERS];
    try {
      const started = Date.now();
      // 探测结果两种形状都认（probeBackends 的 {available, reasons} / 老桩的名单数组）——
      // reasons 让设置页能在写手选项旁直接说「为什么不可用」（计划 §7.35-C）。
      const probed = normalizeProbe(await probeFn({ order }));
      const list = probed.available;
      const backends = {};
      for (const name of ALL_WRITERS) {
        backends[name] = { enabled: ENABLED_WRITERS.includes(name), ok: list.includes(name) };
        if (probed.reasons[name]) backends[name].reason = probed.reasons[name];
        // via（计划 §7.36）：dsh 经插件桥可用时告诉设置页「可用（经 DSH 插件桥）」，不只说 ok。
        if (probed.via[name]) backends[name].via = probed.via[name];
      }
      return sendJson(res, 200, {
        ok: list.length > 0,
        requested,
        available: list,
        reasons: probed.reasons,
        via: probed.via,
        backends,
        elapsedMs: Date.now() - started,
      });
    } catch (e) {
      // 探测本身抛错 = 明确失败（绝不假装可用）
      return sendJson(res, 500, { error: publicMessage(root, e) });
    }
  }

  return false;   // 非 API 路径
}

// 顶层 catch 的统一收尾（代码评审 🔵#4）。这里**绝不能再抛**：响应可能已经开始/结束，
// 二次抛错又变回 unhandledRejection，兜底就白加了。头没发就 500（客户端拿到明确失败），
// 已发（流已开始 pipe）就只能结束响应；error 打进 stderr——长时进程里静默的 500 无法诊断。
function failInternal(res, req, e) {
  console.error(`lore: unhandled error on ${req.method} ${req.url}: ${e?.stack ?? e}`);
  // /api/* 的错误一律 JSON {error}（规格 §11：错误返回 JSON，不吞异常）。
  const isApi = /^\/(?:[^/]+\/)?api\//.test(String(req.url ?? ''));
  if (!res.headersSent) {
    res.writeHead(500, isApi
      ? { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }
      : { 'content-type': 'text/plain; charset=utf-8' });
  }
  if (!res.writableEnded) res.end(isApi ? JSON.stringify({ error: 'internal error' }) + '\n' : 'internal error');
}

export function createServer(rootDir, { spawnFn = spawn, reposPath = join(homedir(), '.lore', 'repos.json'), exec = execFileSync, fuelTtlMs = FUEL_CACHE_TTL_MS, versionTtlMs = VERSION_STAMP_TTL_MS, probeFn = probeBackends, refreshTtlMs = HOME_REFRESH_TTL_MS, writerExec = execSync, writerTtlMs = WRITER_CACHE_TTL_MS, writerMinimaxPath = defaultMinimaxConfigPath(), now = () => Date.now(), bridgeEnv = process.env, hostFetch = fetch, writer = null, pipelineWriter = null, resolveWriter = null, pipeline = null } = {}) {
  const root = normalize(rootDir).replace(/[/\\]+$/, '');
  // 崩溃恢复只在服务启动初始化时做一次（幂等；GET /api/pipeline 永远纯只读）。
  try { recoverOnce(root); } catch { /* 启动恢复失败不阻断服务创建 */ }
  const taskWriter = writer ?? pipelineWriter ?? (pipeline && pipeline.writer) ?? null;
  const taskResolveWriter = resolveWriter ?? (pipeline && pipeline.resolveWriter) ?? null;
  return http.createServer(async (req, res) => {
    let pathname;
    try { pathname = decodeURIComponent(new URL(req.url, 'http://x').pathname); }
    catch { res.writeHead(400); return res.end('bad request'); }

    // 顶层兜底：这是 async 处理器，promise 一旦 reject 就是 unhandledRejection ——
    // 长时运行的 serve 进程会整个挂掉（Node 默认把未处理的 rejection 当致命错误）。
    // handleApi 内部只覆盖各自**预期**的错误（400/403/404/… 都是正常 return），
    // fs 之类的意外抛错（readSyncConfig / readFileSync / readAutoRuns）会一路冒到这里。
    // 注意：既有的显式分支本来就是正常返回，走不到 catch——兜底不吞任何正常路径。
    try {
      if (await handleApi(root, req, res, pathname, { spawnFn, reposPath, exec, fuelTtlMs, versionTtlMs, probeFn, refreshTtlMs, writerExec, writerTtlMs, writerMinimaxPath, now, bridgeEnv, hostFetch, writer: taskWriter, resolveWriter: taskResolveWriter })) return;
      // 跨仓 manifest 同源路由（R4 🟡#1）：只在 per-repo server 上开——portal 自己就是聚合者，
      // 壳在 portal 形态下走 /<repo>/… 本就是同源，无需（也不该）多一条读路径。
      if (serveCrossManifest(req, res, pathname, reposPath)) return;

      const rel = pathname.replace(/^\/+/, '');
      // fresh clone：`.lore/site/` 是 migrate 副本（.gitignore 忽略），而单仓服务的静态根是 `.lore`。
      // 副本缺失（或复制失败）时用仓库根的 site/ 兜底，绝不让 /site/ 404 白屏。
      return serveStatic(root, rel, res, pathname, siteFallbackFor(root, rel), req);
    } catch (e) {
      return failInternal(res, req, e);
    }
  });
}

const escHtml = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function renderRepoList(names) {
  const items = names.length
    ? names.map(n => `<li><a href="/${encodeURIComponent(n)}/site/">${escHtml(n)}</a></li>`).join('')
    : '<li class="empty">（暂无登记仓库：在某个 repo 跑 <code>/lore:init</code>）</li>';
  // 主题变量与壳同源同 key（localStorage 'lore-theme'）：壳里切的主题，列表页自动跟随。
  return `<!doctype html><html lang="zh"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>lore portal</title>
<script>document.documentElement.setAttribute('data-theme', localStorage.getItem('lore-theme') || 'dark');</script>
<style>
:root{--bg:#1a1b26;--fg:#c0caf5;--fg-dim:#565f89;--fg-bright:#fff;--accent:#7aa2f7;--panel:#1f2130;--border:#2a2e42;--code-bg:#1e202e}
:root[data-theme="light"]{--bg:#ffffff;--fg:#24283b;--fg-dim:#787c99;--fg-bright:#1a1b26;--accent:#3760bf;--panel:#eef0f4;--border:#dcdfe6;--code-bg:#eef0f4}
:root[data-theme="sepia"]{--bg:#f4ecd8;--fg:#5b4636;--fg-dim:#9c8b73;--fg-bright:#3b2f25;--accent:#9a6a3a;--panel:#e7dcc0;--border:#d9c9a3;--code-bg:#e7dcc0}
body{font:14px/1.6 -apple-system,"Segoe UI","Microsoft YaHei",sans-serif;background:var(--bg);color:var(--fg);max-width:680px;margin:48px auto;padding:0 20px}
h1{color:var(--fg-bright);font-size:22px;display:flex;align-items:center;justify-content:space-between}
a{color:var(--accent);text-decoration:none}a:hover{text-decoration:underline}
ul{list-style:none;padding:0}li{margin:10px 0;font-size:16px}.empty{color:var(--fg-dim);font-size:13px}
code{background:var(--code-bg);padding:2px 6px;border-radius:4px}
#theme{background:var(--panel);border:1px solid var(--border);color:var(--fg);padding:5px 9px;border-radius:7px;font-size:13px;cursor:pointer}
</style>
</head><body><h1>lore portal <select id="theme" title="主题">
<option value="dark">🌙 暗</option><option value="light">☀ 亮</option><option value="sepia">🌿 护眼</option>
</select></h1><p>本机已登记的 lore 仓库：</p><ul>${items}</ul>
<script>
const sel=document.getElementById('theme');
sel.value=localStorage.getItem('lore-theme')||'dark';
sel.onchange=()=>{document.documentElement.setAttribute('data-theme',sel.value);localStorage.setItem('lore-theme',sel.value);};
</script></body></html>`;
}

// 单机共享门户：一个端口聚合本机所有 lore repo。
// 入参可为固定 map { name -> loreDir } 或 **函数** ()=>map——传函数则每请求重读 registry，
// 新 /lore:init 的仓库免重启 portal 自动出现在路由+切仓下拉（修「启动快照」bug）。
export function createPortalServer(repoMapOrFn) {
  const getMap = typeof repoMapOrFn === 'function' ? repoMapOrFn : () => repoMapOrFn;
  // 崩溃恢复（t-95 #4）：portal 转发 /api/pipeline* 时按进程/实例内 once-set 对每个仓做一次
  // recoverOnce（失败不阻断转发）。GET /api/pipeline 本身仍永远纯只读。
  const recoveredRepos = new Set();
  return http.createServer(async (req, res) => {
    // 顶层兜底（与 createServer 同款同理由）：portal 也是长时进程，未预期的抛错同样会以
    // unhandledRejection 击落它。整段处理体都在 try 里——含 getMap()（注册表读取）与 handleApi 转发。
    try {
      const repoMap = getMap();
      let pathname;
      try { pathname = decodeURIComponent(new URL(req.url, 'http://x').pathname); }
      catch { res.writeHead(400); return res.end('bad request'); }

      if (pathname === '/' || pathname === '') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        return res.end(renderRepoList(Object.keys(repoMap)));
      }

      if (pathname === '/repos.json') {                // 只读列表：壳的 repo 切换下拉数据源（不破门户零写面铁律）
        return sendJson(res, 200, { repos: Object.keys(repoMap) });
      }

      const m = pathname.match(/^\/([^/]+)(\/.*)?$/);
      const name = m && m[1];
      // hasOwnProperty（非 `in`）：避免 'constructor'/'__proto__' 这类继承键误判为已登记 repo。
      if (!name || !Object.prototype.hasOwnProperty.call(repoMap, name)) {
        res.writeHead(404); return res.end('not found');
      }
      if (m[2] === undefined) {                        // "/<name>" 无尾斜杠 → 跳到壳
        res.writeHead(302, { location: `/${name}/site/` });
        return res.end();
      }
      const rel = m[2].replace(/^\/+/, '');
      // portal 形态同样有 fresh-clone 问题：副本缺失时用仓库根 site/ 兜底。
      if (rel === 'api' || rel.startsWith('api/')) {
        // v0.6「portal 只读」翻转（用户需求：portal 下控制台可操作）：API 按 repo 转发，
        // localHost guard 在 handleApi 内同样生效，写面仍限对应 repo 的 .state。
        if (rel === 'api/pipeline' || rel.startsWith('api/pipeline/')) {
          const loreDir = repoMap[name];
          const rkey = homeRefreshKey(loreDir);
          if (!recoveredRepos.has(rkey)) {
            recoveredRepos.add(rkey);
            try { recoverOnce(loreDir); } catch { /* 恢复失败不阻断后续转发 */ }
          }
        }
        if (await handleApi(repoMap[name], req, res, '/' + rel, {})) return;
        res.writeHead(404); return res.end('not found');
      }
      return serveStatic(repoMap[name], rel, res, pathname, siteFallbackFor(repoMap[name], rel), req);
    } catch (e) {
      return failInternal(res, req, e);
    }
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [, , rootDir, portStr] = process.argv;
  if (!rootDir || !portStr) { console.error('usage: node server.js <rootDir> <port>'); process.exit(1); }
  const srv = createServer(rootDir);
  // 预计算热缓存（2026-12-23 性能）：大仓首次 pipelineStatus 约 1s（planSync 读页/HTML 指纹），
  // 不预热的话 DSH 面板一开轮询就会把事件循环堵住，连 iframe 的静态文件都要排队。
  // 只在真实服务主入口预热（测试 createServer 零影响）；启动多花 ~1s，换来每次打开面板 <200ms。
  try { pipelineStatus(rootDir); } catch { /* 预热失败不影响启动 */ }
  try { writerOptionsFast({ allowSpawn: true }); } catch { /* 异步刷新，失败自然降级 */ }
  // EADDRINUSE: the port was stolen between start()'s probe and our bind (findPort TOCTOU).
  // Exit cleanly with a diagnostic instead of crashing as an uncaught 'error' event — lib/serve.js
  // start() watches for this non-zero exit and re-rolls the port. stdio is 'ignore' under start(),
  // so the message only surfaces when server.js is run by hand, which is exactly when it's useful.
  srv.on('error', (e) => {
    console.error(`lore: server failed to bind 127.0.0.1:${portStr}: ${e.code || e.message}`);
    process.exit(1);
  });
  srv.listen(Number(portStr), '127.0.0.1',
    () => console.log(`lore static server on 127.0.0.1:${portStr} root=${rootDir}`));
  // B2 ticker：统一调度静默期与 schedule。判定+触发在 runner.tickAuto（与 portal 共用，永不抛）。
  // 动态 import——ticker 是进程级关注点，不把判定链拖进 createServer 工厂（测试零影响）。
  setInterval(async () => {
    try { (await import('./lib/runner.js')).tickAuto(rootDir); }
    catch { /* ticker 永不击落 server */ }
  }, 60_000).unref();
  // 节假日月度自动检查（2026-12-16）：只在真实服务主入口启动（测试 createServer 不触发网络）；
  // 距上次检查不足 30 天直接跳过；失败静默保留现有表。每日打一次判断 + 启动后 3 秒首跑。
  const holidayAutoCheck = () => { maybeAutoRefreshHolidays({ loreDir: rootDir }).catch(() => { /* 自动检查失败不击落 server */ }); };
  setTimeout(holidayAutoCheck, 3000).unref();
  setInterval(holidayAutoCheck, 24 * 60 * 60 * 1000).unref();
}
