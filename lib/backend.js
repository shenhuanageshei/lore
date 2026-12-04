// lib/backend.js —— auto 档 LLM 重写后端（spec 2026-07-19-lore-multi-host）。
// 契约：backend = { name, rewritePage({page, repoRoot, timeoutMs}) → Promise<string> }；抛错 = 该页失败。
// BackendError.unavailable=true 仅「后端不可用类」（cli-missing/auth/provider）——runner 只对这类 failover。
import { execFile, spawn } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';

export class BackendError extends Error {
  constructor(message, { unavailable = false } = {}) { super(message); this.unavailable = unavailable; }
}

// 各轴重写指引（B3 扩轴）：哨兵原位保留是共同硬约束；只输出整页 markdown。
export function axisPrompt(page) {
  const COMMON = [
    '你是 lore 的页面重写器。仓库根在当前目录。',
    `读现有页 .lore/wiki/${page.path} 与相关源码，重写整页。`,
  ];
  const TAIL = [
    // code_sha 只能由 finalize 盖章：LLM 抄 page 正文里看到的 origin/main sha 会污染指纹表，
    // 之后 stale 永久非 0 → auto 档无限重写（2026-11-30 threat-intel 事故的入口）。
    '要求：frontmatter 只写 title / summary（code_sha、last_updated、atoms、commits 由 finalize 机械盖章——不要编造、不要抄写任何 sha）；只输出完整 markdown 页面，不要任何解释或代码围栏。',
    '绝不调用 Write/Edit/Bash 等任何写盘工具——页面全文输出到 stdout，由调用者负责写盘。',
  ];
  // 哨兵区一律输出 token 态：物化决策史可达几十 K，让 LLM 回吐会超时且压垮防截断比例
  // （实测：theme 页 95K 物化区 → 3 页 timeout + 1 页误杀）。finalize 会重新物化。
  const JOURNAL_NOTE = '「## Decision history」节只输出单行 {{LORE_JOURNAL}}，不要搬运已物化的哨兵区内容——finalize 会重新物化填充。';
  // theme/flow 是单档页：易写成一大段密集文字，强制视觉分层。
  const LAYOUT_NOTE = '排版：用 ### 小标题把正文切成 3-6 段，枚举/对照/规则用列表或表格承载，避免连续大段密集文字（单段控制在 ~150 字内）。';
  // 机制档标题的**字面量**要求（与 lib/lint.js 的 lintMissingMechanism 同口径）。
  //
  // 漏掉这条会形成第二个自我破坏循环：prompt 只说「机制档」而 lint 认字面量「## 机制详解」——
  // 两者对不上、质量门又不管 → auto 档每次重写深度页都把机制档削成别的标题（## 机制档 / ## 架构图）
  // → lint 报缺机制档 → 壳徽标提示排队 → auto 档再重写 → 还是缺。
  // 2026-10-23 实测：threat-intel 15 个深度页 + mal-analyze-cli 3 个被 auto 档重写后全丢了机制档
  // （内容 400–950 行还在，只是标题名不对 → 修起来是改名，不是重写）。
  // 与 2026-10-19 修的 DIAGRAM_NOTE 是同一个缺陷的另一半：图那半边修了，机制档这半边没修。
  const MECHANISM_NOTE = '两档页面的第二档标题**必须字面量写成 `## 机制详解`**（不是「## 机制档」「## 机制」「## 架构图」）——lint 只认这个字面量，标题写错整页被判缺机制档。';
  // 出图要求（与 lib/lint.js 的 lintMissingDiagram 同口径）：component/flow 页缺 mermaid → lint 报红。
  //
  // 漏掉这条会形成**自我破坏循环**：auto 档重写 component 鸟瞰页 → 必然不带图 → lint 报红
  // → 壳徽标提示排队 → auto 档再重写 → 还是没图。2026-10-19 实测：mal-analyze-cli 的
  // mal_analyze.md / server.md 被 auto 档重写后丢了图；threat-intel 的 195 页缺图多半同源。
  // （flow 轴原本只说「顶部 mermaid 数据流图」，没有节点数与标签约束——同样会画出被 lint 报掉的图。）
  const DIAGRAM_NOTE = '顶部放一张 mermaid 架构图（5–15 个节点，据真实代码画：入口 / 关键模块 / 依赖方向），mermaid 节点标签里不要出现裸的 " 或 <（壳的转义会出问题）。';
  // 深度页 = config deep 声明的子模块（lint 的 lintMissingMechanism / lintThemeDeepPages 只查这类页）。
  // 鸟瞰页（code_root 页）只要概览档 → 不给机制档要求（否则 prompt 要求一个 lint 不查的东西）。
  const isDeep = page.kind === 'deep';
  const byAxis = {
    component: [
      // 源码入口：深度页给**具体源文件**（跨 root 同基名合并页会列出多个），
      // 鸟瞰页给 code_root——「读哪个文件」比「属于哪个目录」更能省掉 LLM 的瞎找。
      `源码入口：${page.sourceFiles?.length ? page.sourceFiles.join('、') : page.codeRoot ?? page.sourceFile ?? '相关模块'}。`,
      '按 lore 的两档页面标准（概览档零黑话 + 机制档 <details> 折叠 + 锚点锚符号）重写。',
      ...(isDeep ? [MECHANISM_NOTE] : []),
      LAYOUT_NOTE,
      DIAGRAM_NOTE,
      '枚举型事实整理成表收进机制档：入口全景（功能从哪几条路进来）、途径/分发 dispatch 表、跳过/拒绝原因全集、状态机——散在多个文件的同主题清单是 wiki 最高价值内容，宁全勿略。',
      JOURNAL_NOTE,
    ],
    theme: [
      '这是横切主线页：重写「Current state」——这条主线的当前状态/约束/为什么重要，据真实源码与近期演进写，非泛词。',
      ...(isDeep ? [MECHANISM_NOTE] : []),
      LAYOUT_NOTE,
      JOURNAL_NOTE,
    ],
    flow: [
      '这是数据流页：重写「End-to-end path」——这条数据流端到端怎么跑（入口 → 各阶段(组件) → 出口）。',
      DIAGRAM_NOTE,
      LAYOUT_NOTE,
      JOURNAL_NOTE,
    ],
    HOME: [
      '这是全仓认知入口页：一句话定位 → 状态节只输出单行 {{LORE_HOME_STATUS}}（不要搬运物化区，finalize 会重新填充）→ 一张「本仓库总览」mermaid → 「理解项目/排查问题/决策与时间线」三个 wikilink 导航节。',
      '「本仓库总览」图：读 .lore/wiki/component/ 各页与 .lore/wiki/flow/ 各页综合，把本仓库的主要组件/包当节点、按真实依赖或端到端数据流连边，让人一眼看懂这个项目由哪几块组成、怎么协作；节点用仓库里的真实名字。不要画 lore 工具自身的 capture/journal/sync 流程。',
    ],
  };
  // 重写/改进（带 instruction）：注入用户对本页的额外要求，从「通用重写」升级为「按你的意图改」。
  // 仍在页面标准前提下满足——写盘照过质量门，指令只影响 prose 走向。
  const userNote = String(page.instruction ?? '').trim();
  const USER = userNote ? [`【用户对本页的额外要求（在保持上述页面标准的前提下满足）】：${userNote}`] : [];
  return [...COMMON, ...(byAxis[page.axis] ?? byAxis.component), ...USER, ...TAIL].join('\n');
}

// ---------- 结果取用（S6 成本账本） ----------
// 契约仍是 Promise<string>；后端若能回报用量，可 resolve {text, tokens}（向后兼容的扩展）。
// 当前三个 CLI 后端都不回报 usage → tokensOf 返回 undefined → 账本不写 tokens 键（不伪造 0）。
// 之所以在这里给缝而不是在 runner 里猜：只有后端自己知道 CLI 有没有吐用量。
export function textOf(result) {
  return typeof result === 'string' ? result : String(result?.text ?? '');
}

export function tokensOf(result) {
  const t = (result !== null && typeof result === 'object') ? result.tokens : undefined;
  return Number.isFinite(t) && t >= 0 ? t : undefined;
}

function classify(name, err, stderr) {
  // 诊断优先 stderr：err.message 只是命令行回显、不含退出原因（踩坑记录：只记 message 截 80 字符 → 诊断零信息）
  const detail = String(stderr ?? '').trim() || String(err.message ?? '');
  if (err.code === 'ENOENT') return new BackendError(`${name}-cli-missing`, { unavailable: true });
  // maxBuffer 溢出同样置 killed=true——必须先判，否则被误报成 timeout（诊断误导：后端没坏只是输出超限）
  if (err.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') return new BackendError(`${name} output exceeded maxBuffer`);
  if (err.killed) return new BackendError(`${name} timeout`);
  if (/auth|login|unauthor|未登录|api.key/i.test(detail)) return new BackendError(`${name} auth: ${detail.slice(0, 300)}`, { unavailable: true });
  return new BackendError(`${name} exit: ${detail.slice(0, 300)}`);
}


// ---------------------------------------------------------------------------
// spawn 公共路径（prompt 走 stdin，答案走 stdout，诊断走 stderr）
// ---------------------------------------------------------------------------
function runSpawn({ spawnFn, cmd, args, prompt, cwd, timeoutMs, shell = false, env = process.env, name }) {
  return new Promise((resolveP, rejectP) => {
    let child;
    try {
      child = spawnFn(cmd, args, {
        cwd, shell, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], timeout: timeoutMs, env,
      });
    } catch (e) { return rejectP(classify(name, e, '')); }
    let out = '', err = '';
    const timer = setTimeout(() => { try { child.kill(); } catch { /* best-effort */ } }, timeoutMs);
    child.stdout?.on('data', d => { out += d; });
    child.stderr?.on('data', d => { err += d; });
    const errTail = () => err.split(/\r?\n/).slice(-6).join('\n');
    child.on('error', (e) => { clearTimeout(timer); rejectP(classify(name, e, errTail())); });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code !== 0) return rejectP(classify(name, new Error('exit ' + code), errTail()));
      resolveP({ stdout: out, stderr: err });
    });
    try { child.stdin?.end(prompt); }
    catch (e) { clearTimeout(timer); rejectP(classify(name, e, errTail())); }
  });
}

// ---------------------------------------------------------------------------
// mcode —— 默认写手（规格 §8.2）。--output-schema 强约束；机读输出含
// requestedModel / modelReplacement（模型被替换必须可见，绝不静默）。
// ---------------------------------------------------------------------------
function mcodeArgs({ repoRoot, attachedFiles = [], schema = null, model = null, effort = null, timeoutSeconds, diagnosticsDir = null }) {
  const args = ['exec', '--input', '-', '--cwd', repoRoot];
  for (const file of attachedFiles) args.push('--file', String(file));
  if (schema) args.push('--output-schema', JSON.stringify(schema));
  if (model) args.push('--model', String(model));
  if (effort) args.push('--effort', String(effort));
  args.push('--permission', 'off');
  args.push('--timeout', String(timeoutSeconds));
  args.push('--output-format', 'json');
  if (diagnosticsDir) args.push('--diagnostics-dir', diagnosticsDir);
  return args;
}

// mcode 的 --output-format json 契约没有公开文档，这里只依赖设计规格点名的两个字段：
// requestedModel / modelReplacement。正文取常见键（output/result/text/content），
// 都是字符串就原样交给四段解析；对象则序列化后交给同一份 schema 校验。
export function parseMcodeOutput(stdout) {
  const raw = String(stdout ?? '');
  let json = null;
  try { json = JSON.parse(raw); } catch {
    const first = raw.indexOf('{'), last = raw.lastIndexOf('}');
    if (first >= 0 && last > first) { try { json = JSON.parse(raw.slice(first, last + 1)); } catch { /* not json */ } }
  }
  if (!json || typeof json !== 'object' || Array.isArray(json)) {
    return { text: raw, requestedModel: null, actualModel: null, modelReplacement: null };
  }
  const body = json.output ?? json.result ?? json.text ?? json.content ?? json.answer;
  const requestedModel = json.requestedModel ?? json.requested_model ?? null;
  const modelReplacement = json.modelReplacement ?? json.model_replacement ?? null;
  const actualModel = json.actualModel ?? json.actual_model ?? (typeof modelReplacement === 'string' ? modelReplacement : null) ?? json.model ?? null;
  return {
    text: typeof body === 'string' ? body : (body === undefined ? '' : JSON.stringify(body)),
    requestedModel,
    actualModel,
    modelReplacement,
  };
}

export function mcodeBackend({
  spawnFn = spawn, mcodeBin = process.env.LORE_MCODE_BIN || 'mcode',
  model = process.env.LORE_MCODE_MODEL, effort = process.env.LORE_MCODE_EFFORT,
  diagnosticsDir, env = process.env,
} = {}) {
  const finish = (result) => {
    const parsed = parseMcodeOutput(result.stdout);
    return { ...parsed, stderr: result.stderr };
  };
  return {
    name: 'mcode',
    supportsSchema: true,
    async rewriteSegments({ page, repoRoot, prompt, schema, timeoutMs = 1_200_000 }) {
      const timeoutSeconds = Math.max(1, Math.round(timeoutMs / 1000));
      let diag = diagnosticsDir;
      if (diag === undefined) diag = join(repoRoot, '.lore', '.state', 'mcode-diagnostics');
      if (diag) { try { mkdirSync(diag, { recursive: true }); } catch { /* diagnostics are best-effort */ } }
      const args = mcodeArgs({
        repoRoot,
        attachedFiles: page?.attachedFiles ?? [],
        schema, model, effort, timeoutSeconds, diagnosticsDir: diag,
      });
      const result = await runSpawn({ spawnFn, cmd: mcodeBin, args, prompt, cwd: repoRoot, timeoutMs, env, name: 'mcode' });
      return finish(result);
    },
    async rewritePage({ page, repoRoot, timeoutMs = 1_200_000 }) {
      const timeoutSeconds = Math.max(1, Math.round(timeoutMs / 1000));
      let diag = diagnosticsDir;
      if (diag === undefined) diag = join(repoRoot, '.lore', '.state', 'mcode-diagnostics');
      if (diag) { try { mkdirSync(diag, { recursive: true }); } catch { /* best-effort */ } }
      const args = mcodeArgs({ repoRoot, schema: null, model, effort, timeoutSeconds, diagnosticsDir: diag });
      const result = await runSpawn({ spawnFn, cmd: mcodeBin, args, prompt: axisPrompt(page), cwd: repoRoot, timeoutMs, env, name: 'mcode' });
      const parsed = parseMcodeOutput(result.stdout);
      const i = parsed.text.indexOf('---');
      return i >= 0 ? parsed.text.slice(i) : parsed.text;
    },
  };
}

// LLM 只读：claude 工具白名单；页面全文走 stdout，写盘权在 runner。
export function claudeBackend({ exec = execFile } = {}) {
  return {
    name: 'claude',
    rewritePage({ page, repoRoot, timeoutMs = 1_200_000 }) {
      const prompt = axisPrompt(page);
      return new Promise((resolveP, rejectP) => {
        // prompt 必须紧跟 -p：--allowedTools/--disallowedTools 是可变参数（<tools...>），
        // 放在它们之后会被当成工具名吞掉（claude 2.1.191 实测报 "Input must be provided..."，
        // auto 档每页必失败）。spec 2026-06-10 原始 argv 亦为 prompt 在前。
        exec('claude', ['-p', prompt, '--allowedTools', 'Read,Grep,Glob', '--disallowedTools', 'Write,Edit,Bash'],
          { cwd: repoRoot, timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024, windowsHide: true },
          (err, stdout, stderr) => {
            if (err) return rejectP(classify('claude', err, stderr));
            const i = stdout.indexOf('---');               // stdout 可能混入日志：取首个 frontmatter 起到文末
            resolveP(i >= 0 ? stdout.slice(i) : stdout);
          });
      });
    },
  };
}

// codex：--sandbox read-only 内核级只读；--output-last-message 直取最终消息（失败回落 stdout 截取）。
export function codexBackend({ exec = execFile } = {}) {
  return {
    name: 'codex',
    rewritePage({ page, repoRoot, timeoutMs = 1_200_000 }) {
      const prompt = axisPrompt(page);
      const outFile = join(repoRoot, '.lore', '.state', 'codex-last-message.md');
      try { rmSync(outFile, { force: true }); } catch { /* best-effort：预清防上一轮残留文件被当本轮输出 */ }
      return new Promise((resolveP, rejectP) => {
        exec('codex', ['exec', prompt, '-C', repoRoot, '--sandbox', 'read-only', '--output-last-message', outFile],
          { cwd: repoRoot, timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024, windowsHide: true },
          (err, stdout, stderr) => {
            if (err) {
              try { rmSync(outFile, { force: true }); } catch { /* best-effort：错误路径同样不留残留，防下一轮误当输出 */ }
              return rejectP(classify('codex', err, stderr));
            }
            let text = '';
            try { text = readFileSync(outFile, 'utf8'); } catch { /* 文件缺 → stdout 回落 */ }
            try { rmSync(outFile, { force: true }); } catch { /* best-effort */ }
            if (!text.trim()) {
              const i = stdout.indexOf('---');
              text = i >= 0 ? stdout.slice(i) : stdout;
            }
            resolveP(text);
          });
      });
    },
  };
}

// opencode：无 CLI 级 sandbox 旗标——prompt TAIL「绝不调用写盘工具」+ 质量门双保险（与 claude 加
// --disallowedTools 前的风险同级；LLM 即使违规写盘，页面落盘仍只认 stdout 且过质量门）。
export function opencodeBackend({ exec = execFile } = {}) {
  return {
    name: 'opencode',
    rewritePage({ page, repoRoot, timeoutMs = 1_200_000 }) {
      const prompt = axisPrompt(page);
      return new Promise((resolveP, rejectP) => {
        exec('opencode', ['run', prompt],
          { cwd: repoRoot, timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024, windowsHide: true },
          (err, stdout, stderr) => {
            if (err) return rejectP(classify('opencode', err, stderr));
            const i = stdout.indexOf('---');
            resolveP(i >= 0 ? stdout.slice(i) : stdout);
          });
      });
    },
  };
}

// dsh：DeepSeek Harness 的 headless 模式（"answer one task, print the result, and exit"）。
// 与其它三个后端同一契约：prompt 进、整页 markdown 出（stdout），诊断走 stderr。
//
// 三个实现要点（都是实测踩出来的）：
//   ① **prompt 走 stdin**（`dsh headless -`）而不是命令行参数。prompt 有换行和引号，进命令行
//      要转义（Windows 还会撞 32K 上限）；stdin 零转义、零长度问题、零注入面。
//   ② **shell: true**。Windows 上 dsh 是 .cmd（shim 转调 `DeepSeek Harness.exe`），
//      execFile 跑不了 .cmd。命令行里只有固定的 'headless' + '-' 两个 token（prompt 不在里面），
//      所以 shell 模式不引入注入面。
//   ③ **凭证兜底**：dsh 的 provider 路由要 DEEPSEEK_API_KEY 在**环境变量**里；
//      没设时从 ~/.dsh/.credentials.yaml 的 refs 段读（DSH 自己的凭证服务在某些路由下不解析 refs）。
//      读不到就照常失败——让后端链 failover，不静默降级。
export function dshBackend({ spawnFn = spawn, dshBin = process.env.LORE_DSH_BIN || 'dsh', env = process.env } = {}) {
  return {
    name: 'dsh',
    supportsSchema: false,
    rewritePage({ page, repoRoot, timeoutMs = 1_200_000 }) {
      const prompt = axisPrompt(page);
      return new Promise((resolveP, rejectP) => {
        let child;
        try {
          child = spawnFn(dshBin, ['headless', '-'], {
            cwd: repoRoot, shell: true, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
            timeout: timeoutMs,
            env: dshEnv(env),
          });
        } catch (e) { return rejectP(classify('dsh', e, '')); }
        let out = '', err = '';
        const timer = setTimeout(() => { try { child.kill(); } catch { /* best-effort */ } }, timeoutMs);
        child.stdout?.on('data', d => { out += d; });
        child.stderr?.on('data', d => { err += d; });
        // dsh 的 stderr 混着几百行 reasoning（"dsh: reasoning: ..."）→ 整段喂给 classify 会被
        // 噪音里的偶然字样（如 "api key"）误判成 auth 类。真正的错误在**最后**几行 → 只取尾部。
        const errTail = () => err.split(/\r?\n/).slice(-6).join('\n');
        child.on('error', (e) => { clearTimeout(timer); rejectP(classify('dsh', e, errTail())); });
        child.on('close', (code) => {
          clearTimeout(timer);
          if (code !== 0) return rejectP(classify('dsh', new Error(`exit ${code}`), errTail()));
          const i = out.indexOf('---');            // stdout 可能混入日志：取首个 frontmatter 起到文末
          resolveP(i >= 0 ? out.slice(i) : out);
        });
        try { child.stdin?.end(prompt); }
        catch (e) { clearTimeout(timer); rejectP(classify('dsh', e, errTail())); }
      });
    },
    // 四段契约的文本兜底：dsh 没有 --output-schema，prompt 要求 === 块；解析/校验收口在 lib/write.js。
    async rewriteSegments({ prompt, repoRoot, timeoutMs = 1_200_000 }) {
      const result = await runSpawn({
        spawnFn, cmd: dshBin, args: ['headless', '-'], prompt, cwd: repoRoot,
        timeoutMs, shell: true, env: dshEnv(env), name: 'dsh',
      });
      const out = String(result.stdout ?? '');
      const blockIdx = out.indexOf('=== summary');
      const jsonIdx = out.indexOf('{');
      const idx = [blockIdx, jsonIdx].filter(i => i >= 0).sort((a, b) => a - b)[0];
      return { text: idx === undefined ? out : out.slice(idx) };
    },
  };
}

// dsh 的 provider 路由要 DEEPSEEK_API_KEY 在**环境变量**里（DSH 报错原话：export DEEPSEEK_API_KEY
// in the launching environment）。没设时从 ~/.dsh/.credentials.yaml 的 refs 段兜底读——
// 那份文件是明文的 `NAME: value` 映射。只在缺 key 时读，别的什么都不动。
function dshEnv(env) {
  const out = { ...env };
  if (out.DEEPSEEK_API_KEY) return out;
  try {
    const p = join(homedir(), '.dsh', '.credentials.yaml');
    const txt = readFileSync(p, 'utf8');
    const m = txt.match(/^\s*DEEPSEEK_API_KEY:\s*"?([^"\r\n]+)"?\s*$/m);
    if (m) out.DEEPSEEK_API_KEY = m[1].trim();
  } catch { /* 读不到就照常失败 → 后端链 failover */ }
  return out;
}

// 默认启用 = mcode + dsh（规格 §8.2 / 计划 §3.2 任务 4）。claude / codex / opencode
// 代码保留、默认不启用；显式配置仍可用（opt-in，不是 failover 面）。
export const BACKEND_ORDER = ['mcode', 'dsh', 'claude', 'codex', 'opencode'];
export const DEFAULT_ENABLED = ['mcode', 'dsh'];

// 回调式 exec 探测（永不抛：ENOENT/超时/非零退出都归一 ok:false）。
// 20s 预算：CLI 冷启动实测可达 7.5s（claude 2.1.x 首次拉起），5s 会把装好的后端误判不可用
// ——探测只在 runner CLI 启动时跑一次，宽预算无副作用。
function probe(exec, cmd, args, timeoutMs = 20_000, opts = {}) {
  return new Promise(res => {
    exec(cmd, args, { timeout: timeoutMs, windowsHide: true, ...opts }, (err, stdout) => {
      res({ ok: !err, stdout: String(stdout ?? '') });
    });
  });
}

// 探测 = binary on PATH + provider 可用（装了但没登录/没配 provider 要跳过）。
// claude 无廉价 auth 探针 → 只验 binary（auth 失败走运行时 failover）。
export async function detectAvailableBackends({ exec = execFile, order = BACKEND_ORDER, mcodeBin = process.env.LORE_MCODE_BIN || 'mcode' } = {}) {
  const out = [];
  for (const name of order) {
    if (name === 'mcode') {
      // 与执行同口径：不用 shell（--output-schema 的 JSON 过 shell 会被引号撕开）。
      if ((await probe(exec, mcodeBin, ['--version'])).ok) out.push('mcode');
    } else if (name === 'claude') {
      if ((await probe(exec, 'claude', ['--version'])).ok) out.push('claude');
    } else if (name === 'codex') {
      if ((await probe(exec, 'codex', ['--version'])).ok && (await probe(exec, 'codex', ['login', 'status'])).ok) out.push('codex');
    } else if (name === 'opencode') {
      if ((await probe(exec, 'opencode', ['--version'])).ok && (await probe(exec, 'opencode', ['auth', 'list'])).ok) out.push('opencode');
    } else if (name === 'dsh') {
      // shell: true —— Windows 上 dsh 是 .cmd（shim），execFile 跑不了
      if ((await probe(exec, 'dsh', ['--version'], 20_000, { shell: true })).ok) out.push('dsh');
    }
  }
  return out;
}

export function backendFor(name, opts = {}) {
  return { mcode: mcodeBackend, dsh: dshBackend, claude: claudeBackend, codex: codexBackend, opencode: opencodeBackend }[name]?.(opts) ?? null;
}

// configured: 'auto' | 具体后端名。返回链 [primary, ...fallbacks]。
// failover 只在 enabled 内（默认 ['mcode','dsh']）；显式 configured 是 opt-in，不受 enabled 限制。
// enabled 里出现未知后端名 → 报错（配置漂移必须可见，不静默忽略）。
export async function resolveBackendChain(configured = 'auto', { exec = execFile, enabled = DEFAULT_ENABLED, mcodeBin } = {}) {
  if (configured && configured !== 'auto') {
    const b = backendFor(configured, { exec, mcodeBin });
    return b ? [b] : [];
  }
  const list = Array.isArray(enabled) ? enabled : DEFAULT_ENABLED;
  const unknown = list.filter(n => !BACKEND_ORDER.includes(n));
  if (unknown.length) throw new Error('lore: unknown backend(s) in enabled list: ' + unknown.join(', '));
  const names = await detectAvailableBackends({ exec, order: list, mcodeBin });
  return names.map(n => backendFor(n, { exec, mcodeBin }));
}
