// plugin/dsh/lib/commands.mjs —— DSH 斜杠命令（ctx.commands.register）：官方生成路线的直通入口。
//
// 能力依据（DSH 0.3.0-rc.4 安装包 @deepseek-ai/dsh-commands）：
//   · 插件用 ctx.commands.register({ name, description, input?, handler }) 注册全局命令；
//   · parseCommand 的名字正则 /^\/([a-z][a-z0-9_-]*)(?=$|[\t\n\r ])/u —— **不允许冒号**，
//     所以 Claude Code 的 /lore:sync 在 DSH 只能叫 /lore-sync；
//   · handler({ agent, rawInput, attachments, signal }) 直接执行，不经模型消息；返回 { kind, text }；
//   · web 客户端的 dsh-client-ui-commands / input-trigger 从 commands 注册表自动发现并渲染 / 菜单。
//
// 官方路线（本文件只做“调用”，不重写生成逻辑）：
//   /lore-sync  → 本插件已注册的宿主代理路由 POST /dsh-lore/pipeline/step（→ 该仓 wiki server 的
//                 /api/pipeline/step，使用设置页配置的 writer 与时段/预算闸）；未运行时先调
//                 POST /dsh-lore/start（官方启动桥）再重试一次。
//   /lore       → GET /dsh-lore/repos + GET /dsh-lore/pipeline?repo=…&loreDir=…（只读状态）。
//   /lore-stop  → POST /dsh-lore/pipeline/stop（当前页/批完成后停）。
//   /lore-ask   → lib/payloads.js 的 askPayload（只读检索，不走网络、不写盘）。
// 绝不读 ~/.dsh/.credentials.yaml 或任何凭据文件；绝不直接 spawn lib/sync.js 绕过生成器。
import { dirname, resolve, sep } from 'node:path';
import { askPayload } from '../../../lib/payloads.js';
import {
  hostPortOf, REPOS_ROUTE_PATH, START_ROUTE_PATH,
  PIPELINE_ROUTE_PATH, PIPELINE_STEP_ROUTE_PATH, PIPELINE_STOP_ROUTE_PATH,
  PIPELINE_PROXY_TIMEOUT_MS, PIPELINE_PROXY_STEP_TIMEOUT_MS,
} from './panel-route.mjs';
import {
  resolveLoreTarget, repoMissingMessage,
  REPO_INVALID_MESSAGE, REPO_UNRESOLVED_MESSAGE,
} from './tools.mjs';
import { LORE_COMMAND_GUIDE, LORE_AGENT_GUIDANCE } from './policy.mjs';

export const LORE_COMMAND_NAMES = Object.freeze(['lore', 'lore-sync', 'lore-stop', 'lore-ask']);
export const LORE_PROMPT_SECTION_NAME = 'lore:generation-route';

const STATUS_TIMEOUT_MS = Math.max(15000, PIPELINE_PROXY_TIMEOUT_MS + 5000);
const STEP_TIMEOUT_MS = Math.max(150000, PIPELINE_PROXY_STEP_TIMEOUT_MS + 30000);
const START_TIMEOUT_MS = 90000;
const ASK_MAX_HITS = 6;
const ASK_SLICE_PREVIEW = 240;

function messageOf(error) {
  return error && typeof error === 'object' && 'message' in error ? String(error.message) : String(error);
}

function normalizePath(value) {
  let text = resolve(String(value));
  if (process.platform === 'win32') text = text.toLowerCase();
  if (text.length > 1 && text.endsWith(sep)) text = text.slice(0, -1);
  return text;
}

function pathContains(root, child) {
  const r = normalizePath(root);
  const c = normalizePath(child);
  if (r === c) return true;
  return c.startsWith(r.endsWith(sep) ? r : r + sep);
}

function samePath(a, b) {
  try { return normalizePath(a) === normalizePath(b); } catch { return false; }
}

function repoRootOf(entry) {
  try { return dirname(resolve(String(entry.loreDir))); } catch { return String(entry.loreDir || ''); }
}

function selectRepo(entries, cwd, explicit) {
  const list = Array.isArray(entries) ? entries.filter(e => e && typeof e.loreDir === 'string' && e.loreDir) : [];
  const name = typeof explicit === 'string' ? explicit.trim() : '';
  if (name !== '') {
    const found = list.find(e => e.name === name)
      || list.find(e => samePath(e.loreDir, name))
      || list.find(e => samePath(repoRootOf(e), name));
    if (found) return { entry: found };
    return { error: '未找到已登记的仓「' + name + '」。已登记：' + list.map(e => e.name).join('、') } ;
  }
  if (typeof cwd === 'string' && cwd.trim() !== '') {
    const matches = list.filter(e => { try { return pathContains(repoRootOf(e), cwd); } catch { return false; } });
    if (matches.length > 0) {
      matches.sort((a, b) => normalizePath(repoRootOf(b)).length - normalizePath(repoRootOf(a)).length);
      return { entry: matches[0] };
    }
  }
  if (list.length === 1) return { entry: list[0] };
  if (list.length === 0) return { error: '还没有登记的 lore 仓（~/.lore/repos.json 为空）。先在目标仓初始化 lore 或从 Lore 面板加仓。' };
  return { error: '无法从当前会话目录确定目标仓。已登记：' + list.map(e => e.name).join('、') + '；请追加仓名参数，例如 /lore-sync <仓名>。' };
}

function abortErrorText(signal) {
  return signal && signal.aborted ? '命令已取消' : '';
}

// callPluginBridge：向本插件在宿主 webServer 上注册的官方代理端点发本地 HTTP 请求。
// Node 的 fetch 不带 Origin 头（panel-route 的 isSameOriginRequest 对无 Origin 的本机调用放行），
// 写请求带 content-type: application/json；全部字段与面板/客户端请求同口径。
async function callPluginBridge({ port, path, method = 'GET', body, signal, fetchFn, timeoutMs }) {
  const fetchImpl = typeof fetchFn === 'function' ? fetchFn : globalThis.fetch;
  if (typeof fetchImpl !== 'function') return { ok: false, error: '当前 Node 运行时没有 fetch，无法调用插件桥' };
  if (!Number.isSafeInteger(port) || port <= 0 || port > 65535) {
    return { ok: false, error: '无法确定宿主 webServer 端口（插件桥暂不可用）——请确认 DSH Web 服务已就绪后重试' };
  }
  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  let timer = null;
  let onAbort = null;
  if (controller) {
    timer = setTimeout(() => { try { controller.abort(); } catch { /* 已结束 */ } }, timeoutMs);
    if (timer && typeof timer.unref === 'function') timer.unref();
    if (signal && typeof signal.addEventListener === 'function') {
      onAbort = () => { try { controller.abort(); } catch { /* 已结束 */ } };
      if (signal.aborted) onAbort();
      else signal.addEventListener('abort', onAbort, { once: true });
    }
  }
  const headers = { accept: 'application/json' };
  const init = { method, headers };
  if (body !== undefined) {
    headers['content-type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  if (controller) init.signal = controller.signal;
  try {
    const response = await fetchImpl('http://127.0.0.1:' + port + path, init);
    const text = response && typeof response.text === 'function' ? await response.text() : '';
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = null; }
    const status = response && Number.isSafeInteger(response.status) ? response.status : 0;
    if (!response || response.ok === false) {
      const detail = data && typeof data === 'object'
        ? (data.error || data.message || data.reason || '')
        : '';
      return { ok: false, status, error: detail ? String(detail) : ('插件桥 HTTP ' + status + (text ? '：' + String(text).slice(0, 200) : '')) };
    }
    if (data === null || typeof data !== 'object') {
      return { ok: false, status, error: '插件桥返回了非 JSON 响应（HTTP ' + status + '）' };
    }
    return { ok: true, status, data };
  } catch (error) {
    const aborted = signal && signal.aborted;
    return { ok: false, error: aborted ? '命令已取消' : ('调用插件桥失败：' + messageOf(error)) };
  } finally {
    if (timer) clearTimeout(timer);
    if (signal && onAbort && typeof signal.removeEventListener === 'function') signal.removeEventListener('abort', onAbort);
  }
}

function parseArgs(rawInput, { allowForce = false } = {}) {
  const tokens = String(rawInput ?? '').trim().split(/\s+/).filter(Boolean);
  let force = false;
  let repo = '';
  for (const token of tokens) {
    if (allowForce && (token === 'force' || token === '--force')) { force = true; continue; }
    if (token.startsWith('-')) return { error: '未知参数：' + token + (allowForce ? '（可用：force 或仓名）' : '（可用：仓名）') };
    if (!repo) { repo = token; continue; }
    return { error: '多余参数：' + token + '（只接受一个仓名' + (allowForce ? ' 与可选 force' : '') + '）' };
  }
  return { force, repo };
}

function cwdOf(invocation) {
  try { return invocation?.agent?.session?.header?.cwd ?? ''; } catch { return ''; }
}

const STEP_ORDER = ['map', 'glossary', 'plan', 'write', 'finalize', 'home'];
const STEP_LABEL = { map: '地图', glossary: '术语表', plan: '计划', write: '写页', finalize: '收尾', home: '首页' };

function stepStatusOf(status, key) {
  const effective = status.stepsEffective && typeof status.stepsEffective === 'object' ? status.stepsEffective : null;
  const base = effective && typeof effective[key] === 'object' ? effective[key] : null;
  const disk = status.steps && typeof status.steps === 'object' && typeof status.steps[key] === 'object' ? status.steps[key] : null;
  const info = base || disk;
  return { status: info && typeof info.status === 'string' ? info.status : 'todo', info: info || {} };
}

function formatPipelineStatus(entry, data) {
  const status = data && typeof data === 'object' ? data : {};
  const lines = [];
  lines.push('lore 官方生成流水线 · ' + (entry.name || entry.loreDir));
  const next = status.nextStep || status.stage || '未知';
  lines.push('下一步：' + next + (status.stage ? '（stage：' + status.stage + '）' : ''));
  const steps = STEP_ORDER.map(key => {
    const { status: st, info } = stepStatusOf(status, key);
    const suffix = info && info.error ? '（' + String(info.error).slice(0, 80) + '）' : '';
    return STEP_LABEL[key] + '=' + st + suffix;
  });
  lines.push('步骤：' + steps.join(' · '));
  if (status.batch && typeof status.batch === 'object') {
    const b = status.batch;
    const total = Array.isArray(b.pages) ? b.pages.length : 0;
    lines.push('批次：' + (b.kind || '?') + ' / ' + (b.status || '?') + ' · 完成 ' + (Number(b.done) || 0) + '/' + total + ' · 失败 ' + (Number(b.failed) || 0) + ' · 调用 ' + (Number(b.calls) || 0) + (b.stopReason ? ' · 停止原因 ' + b.stopReason : ''));
  }
  if (typeof status.remainingAi === 'number') lines.push('待写 AI 页：' + status.remainingAi);
  const today = typeof status.todayCalls === 'number' ? status.todayCalls : (status.counters && typeof status.counters.calls === 'number' ? status.counters.calls : null);
  const dailyCap = typeof status.dailyCap === 'number' ? status.dailyCap : (status.batchConfig && typeof status.batchConfig.dailyCap === 'number' ? status.batchConfig.dailyCap : null);
  if (today !== null) lines.push('今日调用：' + today + (dailyCap !== null ? ' / ' + (dailyCap === 0 ? '不限' : dailyCap) : ''));
  const writer = status.writer || status.scheduleWriter || (status.scheduleConfig && status.scheduleConfig.writer) || (status.schedule && status.schedule.writer) || '';
  if (writer) lines.push('写手：' + writer + '（由设置页/流水线配置决定）');
  if (typeof status.offPeak === 'boolean') lines.push('时段：' + (status.offPeak ? '闲时' : '高峰（AI 步骤默认暂停，手动需确认）'));
  lines.push('');
  lines.push('官方路线：/lore-sync 触发下一步；/lore-stop 停止；/lore help 查看命令与红线。');
  return lines.join('\n');
}

function stepFailureText(data) {
  const reason = data && typeof data.reason === 'string' ? data.reason : '';
  const message = data && typeof data.message === 'string' && data.message ? data.message : '';
  const hints = {
    peak: '高峰期受保护：如确需现在写，可显式执行 /lore-sync force（会消耗调用额度）。',
    'daily-cap': '今日调用上限已达：如确需继续，可显式执行 /lore-sync force。',
    busy: '该仓已有流水线任务在运行：等待完成，或用 /lore-stop 请求停止。',
    'not-running': '该仓 wiki 服务没有在运行：可先执行 /lore-sync 由官方桥自动启动。',
  };
  const head = message || (reason ? '流水线拒绝执行（' + reason + '）' : '流水线拒绝执行');
  return head + (hints[reason] ? '\n' + hints[reason] : '');
}

function askErrorText(resolved) {
  if (resolved.error === 'repo-invalid') return REPO_INVALID_MESSAGE;
  if (resolved.error === 'repo-unresolved') return REPO_UNRESOLVED_MESSAGE;
  if (resolved.error === 'repo-missing') return repoMissingMessage(resolved.candidates, { staleCount: resolved.staleCount });
  return '无法定位 lore 数据源';
}

// registerLoreCommands(commandCtx, options) → disposer[]
//   commandCtx 必须带 commands.register（由 Cordis ctx.inject(['commands']) 子上下文提供或测试假实现）。
//   options：fetchFn / port / getPort / resolveTarget / ask / 超时，仅供测试注入；生产不传。
export function registerLoreCommands(commandCtx, options = {}) {
  const commands = commandCtx && commandCtx.commands;
  if (!commands || typeof commands.register !== 'function') {
    throw new Error('commands 服务不可用（ctx.commands.register 不是函数）');
  }
  const getPort = () => {
    if (Number.isSafeInteger(options.port) && options.port > 0) return options.port;
    if (typeof options.getPort === 'function') { try { const p = options.getPort(); if (Number.isSafeInteger(p) && p > 0) return p; } catch { /* 继续 */ } }
    try { return hostPortOf(commandCtx); } catch { return null; }
  };
  const bridge = (path, method, body, signal, timeoutMs) => callPluginBridge({
    port: getPort(), path, method, body, signal, timeoutMs,
    fetchFn: options.fetchFn,
  });
  const reposOf = async (signal) => {
    const res = await bridge(REPOS_ROUTE_PATH, 'GET', undefined, signal, STATUS_TIMEOUT_MS);
    if (!res.ok) return { error: res.error };
    const repos = res.data && Array.isArray(res.data.repos) ? res.data.repos : [];
    return { repos, note: res.data && typeof res.data.note === 'string' ? res.data.note : '' };
  };
  const pickFromCwd = async (invocation, rawRepo, signal) => {
    const listed = await reposOf(signal);
    if (listed.error) return { error: listed.error };
    const chosen = selectRepo(listed.repos, cwdOf(invocation), rawRepo);
    if (chosen.error) return { error: chosen.error };
    return { entry: chosen.entry, note: listed.note };
  };

  const statusCommand = async (invocation) => {
    const raw = String(invocation?.rawInput ?? '').trim();
    if (/^(help|-h|--help|\?)$/i.test(raw)) return { kind: 'success', text: LORE_COMMAND_GUIDE };
    const parsed = parseArgs(raw);
    if (parsed.error) return { kind: 'error', text: '/lore：' + parsed.error };
    const picked = await pickFromCwd(invocation, parsed.repo, invocation?.signal);
    if (picked.error) return { kind: 'error', text: '/lore：' + picked.error };
    const entry = picked.entry;
    if (!entry.running) {
      return {
        kind: 'success',
        text: ['lore 官方生成流水线 · ' + (entry.name || entry.loreDir), '状态：该仓 wiki 服务未运行。', '可执行 /lore-sync（会先经官方 /dsh-lore/start 自动启动），或从 Lore 侧栏启动。', '', '官方生成路线：Lore 侧栏/设置页的生成器与流水线；禁止读凭据/自写脚本/迁移 .lore。'].join('\n'),
      };
    }
    const query = '?repo=' + encodeURIComponent(entry.name) + '&loreDir=' + encodeURIComponent(entry.loreDir);
    const res = await bridge(PIPELINE_ROUTE_PATH + query, 'GET', undefined, invocation?.signal, STATUS_TIMEOUT_MS);
    if (!res.ok) return { kind: 'error', text: '/lore：读取流水线状态失败：' + res.error };
    if (res.data.ok === false) return { kind: 'error', text: '/lore：' + (res.data.error || res.data.message || ('流水线状态不可用（' + (res.data.reason || 'unknown') + '）')) };
    return { kind: 'success', text: formatPipelineStatus(entry, res.data) };
  };

  const startIfNeeded = async (entry, signal) => {
    const res = await bridge(START_ROUTE_PATH, 'POST', { repo: entry.name, loreDir: entry.loreDir }, signal, START_TIMEOUT_MS);
    if (!res.ok) return { error: res.error };
    const data = res.data && typeof res.data === 'object' ? res.data : {};
    if (data.running !== true) return { error: data.error || data.message || '官方启动桥没有返回 running:true' };
    return { ok: true, port: data.port, url: data.url };
  };

  const syncCommand = async (invocation) => {
    const parsed = parseArgs(invocation?.rawInput, { allowForce: true });
    if (parsed.error) return { kind: 'error', text: '/lore-sync：' + parsed.error };
    const picked = await pickFromCwd(invocation, parsed.repo, invocation?.signal);
    if (picked.error) return { kind: 'error', text: '/lore-sync：' + picked.error };
    const entry = picked.entry;
    const body = { repo: entry.name, loreDir: entry.loreDir };
    if (parsed.force) body.force = true;
    const stepPath = PIPELINE_STEP_ROUTE_PATH;
    let res = await bridge(stepPath, 'POST', body, invocation?.signal, STEP_TIMEOUT_MS);
    let started = null;
    if (res.ok && res.data && res.data.ok === false && res.data.reason === 'not-running') {
      started = await startIfNeeded(entry, invocation?.signal);
      if (started.error) return { kind: 'error', text: '/lore-sync：自动启动该仓 wiki 失败：' + started.error };
      res = await bridge(stepPath, 'POST', body, invocation?.signal, STEP_TIMEOUT_MS);
    }
    if (!res.ok) return { kind: 'error', text: '/lore-sync：官方流水线代理调用失败：' + res.error };
    const data = res.data || {};
    if (data.ok === false) return { kind: 'error', text: '/lore-sync：' + stepFailureText(data) };
    if (data.done === true) {
      return { kind: 'success', text: '/lore-sync：流水线已是最新' + (data.message ? '：' + data.message : '') };
    }
    if (data.started === true) {
      return {
        kind: 'success',
        text: '/lore-sync：已通过官方流水线启动步骤「' + (data.step || '?') + '」' + (parsed.force ? '（force）' : '') + '。写手与时段/预算闸由设置页配置决定；用 /lore 查看进度，/lore-stop 请求停止。',
      };
    }
    const summary = data.summary || (data.result && typeof data.result.summary === 'string' ? data.result.summary : '') || '';
    return {
      kind: 'success',
      text: '/lore-sync：步骤「' + (data.step || '?') + '」已执行完成' + (summary ? '：' + summary : '') + '。用 /lore 查看流水线状态。',
    };
  };

  const stopCommand = async (invocation) => {
    const parsed = parseArgs(invocation?.rawInput);
    if (parsed.error) return { kind: 'error', text: '/lore-stop：' + parsed.error };
    const picked = await pickFromCwd(invocation, parsed.repo, invocation?.signal);
    if (picked.error) return { kind: 'error', text: '/lore-stop：' + picked.error };
    const entry = picked.entry;
    const res = await bridge(PIPELINE_STOP_ROUTE_PATH, 'POST', { repo: entry.name, loreDir: entry.loreDir }, invocation?.signal, STATUS_TIMEOUT_MS);
    if (!res.ok) return { kind: 'error', text: '/lore-stop：官方流水线代理调用失败：' + res.error };
    const data = res.data || {};
    if (data.ok === false) return { kind: 'error', text: '/lore-stop：' + (data.error || data.message || data.reason || '请求失败') };
    return {
      kind: 'success',
      text: '/lore-stop：' + (data.stopRequested === true ? '已请求停止当前流水线任务（当前页/当前批完成后停）。' : '当前没有运行中的流水线任务。'),
    };
  };

  const askCommand = async (invocation) => {
    const query = String(invocation?.rawInput ?? '').trim();
    if (query === '') return { kind: 'error', text: '/lore-ask 需要问题：/lore-ask "问题"' };
    const cwd = cwdOf(invocation);
    let resolved;
    try {
      resolved = typeof options.resolveTarget === 'function'
        ? options.resolveTarget({ cwd })
        : resolveLoreTarget({ repoArg: undefined, agentCwd: cwd });
    } catch (error) {
      return { kind: 'error', text: '/lore-ask：定位 lore 数据源失败：' + messageOf(error) };
    }
    if (resolved && resolved.error) return { kind: 'error', text: '/lore-ask：' + askErrorText(resolved) };
    let payload;
    try {
      payload = typeof options.ask === 'function'
        ? options.ask(resolved.loreDir, { query })
        : askPayload(resolved.loreDir, { query });
    } catch (error) {
      return { kind: 'error', text: '/lore-ask：检索失败：' + messageOf(error) };
    }
    const hits = payload && Array.isArray(payload.hits) ? payload.hits : [];
    if (hits.length === 0) {
      return { kind: 'success', text: '/lore-ask：没有命中' + (payload && payload.notice ? '（' + payload.notice + '）' : '') + '。可先 /lore-sync 生成 wiki，或换个关键词。' };
    }
    const lines = ['lore 检索（只读）· ' + hits.length + ' 条命中'];
    hits.slice(0, ASK_MAX_HITS).forEach((hit, index) => {
      const title = hit && hit.title ? String(hit.title) : '(无标题)';
      const id = hit && hit.id ? String(hit.id) : '';
      const axis = hit && hit.axis ? String(hit.axis) : '';
      lines.push((index + 1) + '. ' + title + (axis ? ' [' + axis + ']' : '') + (id ? ' — ' + id : ''));
      if (hit && typeof hit.slice === 'string' && hit.slice.trim() !== '') {
        const preview = hit.slice.replace(/\s+/g, ' ').trim().slice(0, ASK_SLICE_PREVIEW);
        lines.push('   ' + preview + (hit.slice.length > ASK_SLICE_PREVIEW ? '…' : ''));
      }
    });
    if (hits.length > ASK_MAX_HITS) lines.push('…另有 ' + (hits.length - ASK_MAX_HITS) + ' 条未列出。');
    if (payload && payload.hint) lines.push(String(payload.hint));
    lines.push('提示：这是只读检索结果；要让 agent 综合回答，直接在对话里问，它会用 lore_ask / lore_page。');
    return { kind: 'success', text: lines.join('\n') };
  };

  const wrap = (slash, fn) => async (invocation) => {
    try { return await fn(invocation); } catch (error) {
      return { kind: 'error', text: slash + ' 执行失败：' + messageOf(error) };
    }
  };

  const definitions = [
    {
      name: 'lore',
      description: '查看 lore 官方生成流水线状态与官方路线（只读；/lore help 看说明）',
      input: { hint: '[仓名|help]' },
      handler: wrap('/lore', statusCommand),
    },
    {
      name: 'lore-sync',
      description: '触发 lore 官方生成流水线：使用设置页配置的生成器与写手（不经脚本绕过）',
      input: { hint: '[force] [仓名]' },
      handler: wrap('/lore-sync', syncCommand),
    },
    {
      name: 'lore-stop',
      description: '请求停止当前 lore 官方生成流水线任务（当前页/当前批完成后停）',
      input: { hint: '[仓名]' },
      handler: wrap('/lore-stop', stopCommand),
    },
    {
      name: 'lore-ask',
      description: '只读检索 lore wiki：命中页与节切片（不写盘；不替代 agent 的 lore_ask 工具）',
      input: { hint: '<问题>' },
      handler: wrap('/lore-ask', askCommand),
    },
  ];
  return definitions.map(definition => commands.register(definition));
}

// registerLorePromptSection(systemPrompt) → disposer | null
// 把官方路线红线注入每个会话的 system prompt（dsh-system-prompt 的 ctx.systemPrompt.section）。
export function registerLorePromptSection(systemPrompt) {
  if (!systemPrompt || typeof systemPrompt.section !== 'function') return null;
  let order = 3110;
  if (typeof systemPrompt.getSectionOrder === 'function') {
    try { const base = systemPrompt.getSectionOrder('MCP_SERVERS'); if (Number.isFinite(base)) order = base + 10; } catch { /* 回退固定序号 */ }
  }
  return systemPrompt.section({
    name: LORE_PROMPT_SECTION_NAME,
    order,
    interpolate: false,
    text: LORE_AGENT_GUIDANCE,
    retirement: 'lore 官方生成路线指引已卸载；仍不得读取凭据或用旁路脚本绕过已配置的生成器。',
  });
}
