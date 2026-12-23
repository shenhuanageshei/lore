// lib/backend.js —— 写手后端（spec 2026-07-19-lore-multi-host；P4b 适配四段契约）。
// 新管线契约：backend = { name, supportsSchema, rewriteSegments({page, repoRoot, prompt, schema, timeoutMs}) }
//   → 四段 JSON/文本（lib/write.js 解析 + 校验）；mcode / dsh 实现它。
// 旧整页契约 rewritePage({page, repoRoot, timeoutMs}) → Promise<string> 保留给 claude / codex / opencode（默认不启用）。
// BackendError.unavailable=true 仅「后端不可用类」（cli-missing/auth/provider/spawn 失败）——runner 只对这类 failover。
import { execFile, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { homedir, tmpdir } from 'node:os';

// reasonKind 是失败分类的唯一输入（lib/failures.js 的三档：structural / transient / self-healing）。
// 只由**后端自身**的失败形态决定，绝不由模型输出内容推断（规格 §2.1「失败处理按根因分三档」）。
export class BackendError extends Error {
  constructor(message, { unavailable = false, reasonKind = null } = {}) {
    super(message);
    this.unavailable = unavailable;
    this.reasonKind = reasonKind ?? (unavailable ? 'backend-unavailable' : 'backend-exit');
  }
}

// 旧整页重写链（claude / codex / opencode，默认不启用）的重写指引。
// 新管线（mcode / dsh）只写四段（lib/write.js），不用这个 prompt。
// theme / flow 轴与出图 / 机制档闸门已随重设计删除（P4b），这里只保留 component / HOME 两档。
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
  // 页面易写成一大段密集文字，强制视觉分层。
  const LAYOUT_NOTE = '排版：用 ### 小标题把正文切成 3-6 段，枚举/对照/规则用列表或表格承载，避免连续大段密集文字（单段控制在 ~150 字内）。';
  const byAxis = {
    component: [
      `源码入口：${page.sourceFiles?.length ? page.sourceFiles.join('、') : page.codeRoot ?? page.sourceFile ?? '相关模块'}。`,
      '按 lore 的两档页面标准（概览档零黑话 + 机制档 <details> 折叠 + 锚点锚符号）重写。',
      LAYOUT_NOTE,
      '枚举型事实整理成表收进机制档：入口全景（功能从哪几条路进来）、途径/分发 dispatch 表、跳过/拒绝原因全集、状态机——散在多个文件的同主题清单是 wiki 最高价值内容，宁全勿略。',
      JOURNAL_NOTE,
    ],
    HOME: [
      '这是全仓认知入口页：一句话定位 → 状态节只输出单行 {{LORE_HOME_STATUS}}（不要搬运物化区，finalize 会重新填充）→ 「理解项目/排查问题/决策与时间线」三个 wikilink 导航节。',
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

// shell 模式（cmd.exe / sh）下「命令根本不存在」的确定性措辞：缺命令在 shell 里是
// exit 1 + 这行 stderr，而不是 spawn ENOENT——必须与 ENOENT 同判 unavailable，否则后端会从
// 「可 failover」退化成「偶发失败重试」（规格 §8.1 ③：shell 模式命令不存在 = 不可用）。
const SHELL_MISSING_RE = Object.freeze([
  /is not recognized as an internal or external command/i,          // cmd.exe
  /command not found/i,                                            // sh / bash
  /(?:errorlevel|exit(?:ed)?(?: with)?(?: code)?)[^0-9]{0,10}9009\b/i,   // cmd 的 9009 形态
]);
// 「命令根本不存在」的**本地化**原文（计划 §7.37-3）。判定不靠这一组也能工作（下面还有
// 「exit≠0 且输出无可识别内容」与 spawn ENOENT 两条兜底），它只是让**已经解码好了**的本地化
// 错误也走 bin-missing 档，而不是掉进 other。命中与否都不回显这句原文给用户。
const LOCALIZED_MISSING_RE = Object.freeze([
  /不是内部或外部命令/,                                   // cmd.exe 简体中文
  /不是內部或外部命令/,                                   // cmd.exe 繁体中文
  /不是内部命令/,                                        // Windows PowerShell 简中（"“dsh”不是内部命令…"）
  /は内部コマンドまたは外部コマンドではありません/,        // cmd.exe 日文
  /コマンドが見つかりません/,                              // sh / 日文工具
  /не является внутренней или внешней командой/i,         // cmd.exe 俄文
]);
// 子进程输出里「没有任何可识别内容」的形态：空 / 只有空白 / 只有控制字符 / 只有解码失败的 U+FFFD。
// 空输出 + exit≠0 是「命令根本没起来」最稳的机器判据（不依赖任何一种语言的文案）。
const UNREADABLE_DETAIL_RE = /^[\s\u0000-\u001F\uFFFD]*$/;

// 子进程输出解码（计划 §7.37-3）：Windows 的 cmd.exe 按 **OEM 代码页**（简中机是 936/GBK）写错误，
// 按 UTF-8 解就成了满屏 U+FFFD（现场原文：`'dsh' �����ڲ����ⲿ���??`）。先严格 UTF-8；解不出来
// 再按本机 OEM 代码页重解——既不乱改正常的 UTF-8 输出（含中文），也不再把乱码喂给分类与文案。
// 已经是字符串（调用方自己指定了 encoding）→ 原样返回：那层编码选择不归这里推翻。
export function decodeProcessOutput(raw, { platform = process.platform } = {}) {
  if (raw == null) return '';
  if (typeof raw === 'string') return raw;
  let bytes;
  try {
    if (Buffer.isBuffer(raw)) bytes = raw;
    else if (raw instanceof Uint8Array) bytes = Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength);
    else return String(raw);
  } catch { return String(raw); }
  if (bytes.length === 0) return '';
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch { /* 不是合法 UTF-8 → 按 OEM 代码页重解 */ }
  const encodings = platform === 'win32' ? ['gbk', 'gb18030', 'utf-8'] : ['utf-8'];
  for (const encoding of encodings) {
    try {
      const text = new TextDecoder(encoding).decode(bytes);
      if (text && !text.includes('\uFFFD')) return text;
    } catch { /* 该代码页在这台机器上不可用 → 试下一个 */ }
  }
  return bytes.toString('utf8');
}

// 「这句输出是不是在说命令不存在」：英文原文 + 常见本地化原文。**不回显**命中文本。
export function looksLikeMissingCommand(detail) {
  const text = String(detail ?? '');
  if (text === '') return false;
  return SHELL_MISSING_RE.some(re => re.test(text)) || LOCALIZED_MISSING_RE.some(re => re.test(text));
}

// 输出里有没有任何可识别内容（空 / 只有空白与乱码 = 没有）。空输出 + exit≠0 → bin-missing。
export function hasRecognizableOutput(raw) {
  const text = String(raw ?? '');
  if (text.trim() === '') return false;
  return !UNREADABLE_DETAIL_RE.test(text);
}
// mcode 自己的 --timeout 先到：进程是**正常退出**（killed=false），但语义就是超时。
// 固定措辞见文件头 mcode 注释（实测原文）——不靠猜，也不许落到 backend-exit 的偶发重试通道。
const MCODE_TIMEOUT_RE = /mcode exec timeout|the run timed out\./i;

function classify(name, err, stderr) {
  // 诊断优先 stderr：err.message 只是命令行回显、不含退出原因（踩坑记录：只记 message 截 80 字符 → 诊断零信息）
  const detail = String(stderr ?? '').trim() || String(err.message ?? '');
  if (err.code === 'ENOENT') return new BackendError(`${name}-cli-missing`, { unavailable: true, reasonKind: 'backend-unavailable' });
  // spawn EINVAL = 「这个后端在这台机器上根本起不来」，不是页面/输出问题 → unavailable，
  // 让 sync.js 的 failover 接下一个后端（mcode → dsh）。实测 Node 24 对 Windows 的
  // .cmd/.bat + shell:false 直接同步抛 EINVAL（CVE-2024-27980 修复后的行为）。
  if (err.code === 'EINVAL') return new BackendError(`${name} spawn EINVAL: ${detail.slice(0, 300)}`, { unavailable: true, reasonKind: 'backend-unavailable' });
  // maxBuffer 溢出同样置 killed=true——必须先判，否则被误报成 timeout（诊断误导：后端没坏只是输出超限）
  if (err.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') return new BackendError(`${name} output exceeded maxBuffer`, { reasonKind: 'truncated' });
  // 缺命令的文案可能是中文 / 日文 / 俄文（Windows 的 OEM 代码页）——见 looksLikeMissingCommand，
  // 与探测同一套判据（解码后识别），否则「命令不存在」会掉进 backend-exit 的偶发重试通道。
  if (looksLikeMissingCommand(detail)) {
    return new BackendError(`${name}-cli-missing: ${detail.slice(0, 300)}`, { unavailable: true, reasonKind: 'backend-unavailable' });
  }
  // 超时 = 本端定时器 kill 后 close（code=null / signal=SIGTERM）。close 分支必须把进程状态
  // 带进 err（e.killed / SIGTERM），否则这里看不到超时 → 归 backend-exit（transient 1h/6h
  // 重试），而规格 §2.1 / §7.4 要求超时 = structural（第一次就停）。
  if (err.killed) return new BackendError(`${name} timeout`, { reasonKind: 'timeout' });
  if (MCODE_TIMEOUT_RE.test(detail)) return new BackendError(`${name} timeout: ${detail.slice(0, 300)}`, { reasonKind: 'timeout' });
  if (/auth|login|unauthor|未登录|api.key/i.test(detail)) return new BackendError(`${name} auth: ${detail.slice(0, 300)}`, { unavailable: true, reasonKind: 'backend-unavailable' });
  return new BackendError(`${name} exit: ${detail.slice(0, 300)}`, { reasonKind: 'backend-exit' });
}


// Windows 上必须过 cmd.exe 的两类命令：
//   ① .cmd/.bat 垫片（shim）——shell:false 直接 spawn 会同步抛 EINVAL（实测 Node 24 /
//      CVE-2024-27980 修复后的行为）；
//   ② **裸命令名**（无扩展名）——CreateProcess 不按 PATHEXT 解析 .cmd 垫片：裸名可能
//      解析到 .exe，也可能解析到 .cmd（本机 mcode 就是只有 mcode.cmd + mcode.ps1 的场景，
//      2026-12-11 现场 bug：裸名 + shell:false → ENOENT）。过 cmd.exe 两者都能起，.exe 走
//      shell 无副作用。
// 显式扩展名（.exe / 绝对路径带扩展名）保持直 spawn；非 Windows 一律直 spawn。
// 「无扩展名」只看最后一段路径（目录里的点号不影响判定）。
export function needsShell(bin, platform = process.platform) {
  if (platform !== 'win32') return false;
  const s = String(bin ?? '');
  if (/\.(cmd|bat)$/i.test(s)) return true;
  const base = s.slice(Math.max(s.lastIndexOf('/'), s.lastIndexOf('\\')) + 1);
  return base !== '' && !base.includes('.');
}

// shell:true 时 Node 只是把 file + args 用空格拼成一行交给 cmd.exe，**不会**替参数加引号：
// 路径里的空格（用户目录 / 仓库路径 / 临时目录）会把一个参数拆成两个。
// 命令行里只有固定旗标 + 本地路径（prompt 走 stdin，没有自由文本），所以按 Windows 规则
// 补双引号即可；不含特殊字符的参数保持原样（argv 可读性、测试断言都不变）。
export function shellQuote(arg) {
  const s = String(arg);
  if (!s || !/[\s"&|<>^()]/.test(s)) return s;
  return '"' + s.replace(/"/g, '""') + '"';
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
    // 输出按**字节**收集、退出时统一解码（计划 §7.37-3）：逐块 toString 会按 UTF-8 解 OEM 代码页的
    // 中文错误（满屏 U+FFFD），而且多字节字符还会被块边界切断。这里与探测用同一个解码器。
    const outChunks = [];
    const errChunks = [];
    const push = (list, chunk) => {
      try { list.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk))); } catch { /* 坏块丢掉 */ }
    };
    const outText = () => decodeProcessOutput(Buffer.concat(outChunks));
    const errText = () => decodeProcessOutput(Buffer.concat(errChunks));
    const timer = setTimeout(() => { try { child.kill(); } catch { /* best-effort */ } }, timeoutMs);
    child.stdout?.on('data', d => push(outChunks, d));
    child.stderr?.on('data', d => push(errChunks, d));
    const errTail = () => errText().split(/\r?\n/).slice(-6).join('\n');
    child.on('error', (e) => { clearTimeout(timer); rejectP(classify(name, e, errTail())); });
    // close 的 code 在「本端 kill 后」是 null，signal 才是 SIGTERM；新建的 Error 默认不带
    // 进程状态 → classify 看不到超时。必须把 state 带进 err，超时才会是 structural。
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      if (code !== 0) {
        const e = new Error('exit ' + code);
        e.killed = Boolean(child.killed) || signal === 'SIGTERM';
        return rejectP(classify(name, e, errTail()));
      }
      resolveP({ stdout: outText(), stderr: errText() });
    });
    try { child.stdin?.end(prompt); }
    catch (e) { clearTimeout(timer); rejectP(classify(name, e, errTail())); }
  });
}

// ---------------------------------------------------------------------------
// mcode —— 默认写手（规格 §8.2）。--output-schema 强约束；机读输出含
// requestedModel / modelReplacement（模型被替换必须可见，绝不静默）。
// ---------------------------------------------------------------------------
// mcode 的 --timeout 要**带单位的 duration**（README 示例 30s / 2m）：裸数字会被当成
// 缺省值，实测 240 传进去 5.5 秒就报 "mcode exec timeout: The run timed out."。
// 统一用秒级 <n>s；调用方仍以毫秒计时，这里只做单位换算。
function mcodeTimeoutDuration(timeoutSeconds) {
  const seconds = Math.max(1, Math.round(Number(timeoutSeconds) || 0));
  return seconds + 's';
}

function mcodeArgs({ repoRoot, attachedFiles = [], schemaPath = null, model = null, effort = null, timeoutSeconds, diagnosticsDir = null }) {
  const args = ['exec', '--input', '-', '--cwd', repoRoot];
  for (const file of attachedFiles) args.push('--file', String(file));
  if (schemaPath) args.push('--output-schema', schemaPath);
  if (model) args.push('--model', String(model));
  if (effort) args.push('--effort', String(effort));
  args.push('--permission', 'off');
  args.push('--timeout', mcodeTimeoutDuration(timeoutSeconds));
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
  // 模型替换的取值口径（计划 §7.23.2 ②）：显式 typeof 链，**不**用 ?? 字面量——
  //   · 字符串替换（既有形态）→ 用它，但**必须是 trim 非空的字符串**：`''` / 纯空白不是模型名，
  //     否则 actualModel 会得到 '' 且不回退 json.model（lib/write.js 的 replaced 分支同样只认
  //     `replacement.trim()` 非空——两处口径必须一致，空串不算「显式替换」）；
  //   · 对象替换 → modelId，其次 to（两个字符串键）；口径同 lib/write.js 的 modelIdentity（对象不当字符串用）；
  //   · 都没有（{} / {foo:1} / 空串 / 非字符串非对象）→ 返回 null 走**旧逻辑**（json.model 兜底），
  //     绝不把对象本身当模型名（?? 会在两键都缺时把对象原样传下去，与「回退旧逻辑」自相矛盾）。
  const replacedModel = typeof modelReplacement === 'string' && modelReplacement.trim() !== ''
    ? modelReplacement
    : (modelReplacement && typeof modelReplacement === 'object'
      ? (typeof modelReplacement.modelId === 'string'
        ? modelReplacement.modelId
        : (typeof modelReplacement.to === 'string' ? modelReplacement.to : null))
      : null);
  const actualModel = json.actualModel ?? json.actual_model ?? replacedModel ?? json.model ?? null;
  return {
    text: typeof body === 'string' ? body : (body === undefined ? '' : JSON.stringify(body)),
    requestedModel,
    actualModel,
    modelReplacement,
  };
}

// ---------------------------------------------------------------------------
// 诊断目录保留策略（不新增依赖、不因清理失败让调用失败）
// mcode 每次调用都建一个唯一的 run-* 目录，从不清理 → .lore/.state 无界增长。
// 只保留**最近 N 个**（按 mtime 判新旧；mkdtemp 的随机后缀字典序 ≠ 时间序，绝不能按名字排）。
// staleDiagnosticDirs 是纯函数（输入 {name, mtimeMs}[]，输出要删的 name[]），便于单测。
// ---------------------------------------------------------------------------
export const DIAG_KEEP = 20;

export function staleDiagnosticDirs(entries, keep = DIAG_KEEP) {
  const limit = Number.isFinite(keep) && keep >= 0 ? Math.floor(keep) : DIAG_KEEP;
  const runs = (Array.isArray(entries) ? entries : [])
    .filter(e => e && typeof e.name === 'string' && e.name.startsWith('run-'))
    .map(e => ({ name: e.name, mtimeMs: Number.isFinite(e.mtimeMs) ? e.mtimeMs : 0 }));
  runs.sort((a, b) => (a.mtimeMs - b.mtimeMs) || a.name.localeCompare(b.name));
  const excess = runs.length - limit;
  return excess > 0 ? runs.slice(0, excess).map(e => e.name) : [];
}

// 清理 base 下过老的 run-* 目录：任何一步失败都静默——诊断目录清理绝不能成为调用失败的原因。
function pruneDiagnosticDirs(base) {
  try {
    const entries = [];
    for (const name of readdirSync(base)) {
      try { entries.push({ name, mtimeMs: statSync(join(base, name)).mtimeMs }); } catch { /* 单个条目读不到就跳过 */ }
    }
    for (const name of staleDiagnosticDirs(entries, DIAG_KEEP)) {
      try { rmSync(join(base, name), { recursive: true, force: true }); } catch { /* best-effort */ }
    }
  } catch { /* best-effort */ }
}

export function mcodeBackend({
  spawnFn = spawn, mcodeBin = process.env.LORE_MCODE_BIN || 'mcode',
  model = process.env.LORE_MCODE_MODEL, effort = process.env.LORE_MCODE_EFFORT,
  diagnosticsDir, env = process.env, platform = process.platform,
} = {}) {
  // Windows + .cmd/.bat 垫片：必须 shell:true（否则 spawn EINVAL）；其余保持现状。
  const shell = needsShell(mcodeBin, platform);
  const cmd = shell ? shellQuote(mcodeBin) : mcodeBin;
  const run = (args, prompt, repoRoot, timeoutMs) => runSpawn({
    spawnFn,
    cmd,
    args: shell ? args.map(shellQuote) : args,
    prompt, cwd: repoRoot, timeoutMs, shell, env, name: 'mcode',
  });
  const finish = (result) => {
    const parsed = parseMcodeOutput(result.stdout);
    return { ...parsed, stderr: result.stderr };
  };
  // mcode 要求 --diagnostics-dir 是**空目录**（实测原文：Diagnostics directory must be
  // empty.）。固定复用一个目录会让第二次调用起必失败；每次调用建一个唯一空目录，
  // 仍落在 .lore/.state/ 下（README 提醒诊断可能含业务代码，不能进系统临时目录）。
  const freshDiagnosticsDir = (repoRoot) => {
    const base = join(repoRoot, '.lore', '.state', 'mcode-diagnostics');
    try {
      mkdirSync(base, { recursive: true });
      const dir = mkdtempSync(join(base, 'run-'));
      // 只留最近 DIAG_KEEP 个（新目录刚建、mtime 最新，必然被保留）；清理失败不影响本次调用。
      pruneDiagnosticDirs(base);
      return dir;
    } catch {
      return base;   // 建不出来就退回旧行为；错误会由 mcode 自己报出，不静默吞掉
    }
  };
  return {
    name: 'mcode',
    supportsSchema: true,
    async rewriteSegments({ page, repoRoot, prompt, schema, timeoutMs = 1_200_000 }) {
      const timeoutSeconds = Math.max(1, Math.round(timeoutMs / 1000));
      let diag = diagnosticsDir;
      if (diag === undefined) diag = freshDiagnosticsDir(repoRoot);
      if (diag) { try { mkdirSync(diag, { recursive: true }); } catch { /* diagnostics are best-effort */ } }
      // schema 走临时文件而不是内联 JSON：mcode README 明说「--output-schema accepts an
      // inline JSON object or file path」（并给了 --output-schema ./review-schema.json 的
      // 示例）。shell:true 下内联 JSON 要过 cmd.exe 的引号/转义，路径 + JSON 两层引号极
      // 易被撕开；文件路径只需一次参数引用。临时目录用完即删，不落仓库。
      let schemaDir = null;
      try {
        let schemaPath = null;
        if (schema) {
          schemaDir = mkdtempSync(join(tmpdir(), 'lore-mcode-schema-'));
          schemaPath = join(schemaDir, 'schema.json');
          writeFileSync(schemaPath, JSON.stringify(schema), 'utf8');
        }
        const args = mcodeArgs({
          repoRoot,
          attachedFiles: page?.attachedFiles ?? [],
          schemaPath, model, effort, timeoutSeconds, diagnosticsDir: diag,
        });
        const result = await run(args, prompt, repoRoot, timeoutMs);
        return finish(result);
      } finally {
        // 成功/失败都清理（临时文件只活一次调用）
        if (schemaDir) { try { rmSync(schemaDir, { recursive: true, force: true }); } catch { /* best-effort */ } }
      }
    },
    async rewritePage({ page, repoRoot, timeoutMs = 1_200_000 }) {
      const timeoutSeconds = Math.max(1, Math.round(timeoutMs / 1000));
      let diag = diagnosticsDir;
      if (diag === undefined) diag = freshDiagnosticsDir(repoRoot);
      if (diag) { try { mkdirSync(diag, { recursive: true }); } catch { /* best-effort */ } }
      const args = mcodeArgs({ repoRoot, schemaPath: null, model, effort, timeoutSeconds, diagnosticsDir: diag });
      const result = await run(args, axisPrompt(page), repoRoot, timeoutMs);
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

// ---------------------------------------------------------------------------
// 插件桥（计划 §7.36 / t-76）：dsh 写手**不再 spawn CLI**，而是把 prompt POST 给 DSH 插件，
// 由宿主的 llm 服务出文本。为什么：本机 PATH 里根本没有 dsh（全局 npm / 安装目录都没有可执行入口），
// CLI 路径必然探测失败；而插件就在 DSH 进程内，能直接拿 ctx.get('llm')。
//
// 环境契约（插件启动 wiki 子进程时注入，两个都在才算启用）：
//   LORE_WRITER_BRIDGE = http://127.0.0.1:<宿主端口>/dsh-lore/write
//   LORE_WRITER_TOKEN  = <共享令牌>（请求头 x-lore-writer-token）
// 缺一个 = 没配桥 → **回落既有 CLI 路径**（有 dsh 就 spawn，没有就如实报 bin-missing），绝不假装可用。
// ---------------------------------------------------------------------------
export const WRITER_BRIDGE_ENV = 'LORE_WRITER_BRIDGE';
export const WRITER_TOKEN_ENV = 'LORE_WRITER_TOKEN';
export const WRITER_TOKEN_HEADER = 'x-lore-writer-token';
// 「这个 dsh 是怎么可用的」标记：探测 / 设置页据此说「可用（经 DSH 插件桥）」。
export const WRITER_BRIDGE_VIA = 'plugin-bridge';
// 探活预算：桥是本机回环 + 零 llm 调用（POST {probe:true}），5 秒绰绰有余；超时按「不可达」处理。
export const WRITER_BRIDGE_PROBE_TIMEOUT_MS = 5000;

// 从环境读桥配置：URL + 令牌都在、URL 是 http(s) 才返回 { url, token, origin }，否则 null。
// 只读环境变量——桥地址**不接受**任何页面 / 模型输入（插件注入什么就是什么）。
export function writerBridgeConfig(env = process.env) {
  const source = env && typeof env === 'object' ? env : {};
  const url = typeof source[WRITER_BRIDGE_ENV] === 'string' ? source[WRITER_BRIDGE_ENV].trim() : '';
  const token = typeof source[WRITER_TOKEN_ENV] === 'string' ? source[WRITER_TOKEN_ENV].trim() : '';
  if (!url || !token) return null;
  let parsed = null;
  try { parsed = new URL(url); } catch { return null; }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  return { url, token, origin: parsed.origin };
}

function bridgeMessageOf(reply) {
  const message = typeof reply?.message === 'string' && reply.message.trim() ? reply.message.trim() : '';
  return message || ('插件桥返回 ' + (reply?.status ? 'HTTP ' + reply.status : '了无法解析的响应'));
}

function parseBridgeJson(text) {
  try {
    const parsed = JSON.parse(String(text ?? ''));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch { return null; }
}

// POST 一次插件桥。**永不抛**：网络失败 / 超时 / 非 2xx / 坏 JSON 全部收敛成结构化结果。
//   { ok:true, text } / { ok:true, probe:true } / { ok:false, reason, status, message, detail? }
// reason 取值：'timeout' | 'unreachable' | 'no-llm' | 'no-model' | 'llm-error' | 'bad-request'
//             | 'body-too-large' | 'bridge-bad-response' | 'bridge-http' | 'empty-answer'
// 'empty-answer'（计划 §7.40-2）：桥收完流但正文为空（只回了思考过程）→ **失败**，不是成功；
// 诊断放 detail，**只在失败路径出现**（成功路径一个字节都不多）：块类型计数 chunkTypes、正文总字符数
// chars，以及桥给了就**原样**带出的 stopReason / sampleChunkKeys / textDeltaKeys（台账 t-88——
// 「text-delta 收到了却空」只能靠这些键名类读数定位，只透 chunkTypes 等于把真因丢在桥里）。
// 它**不算 unreachable**——桥是通的，只是这次没写出正文；上层按普通失败返回，不做「桥不可用」的处置。
export async function postWriterBridge({
  url, token, origin, body, timeoutMs = 1_200_000, fetchFn = fetch,
} = {}) {
  const wait = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : 1_200_000;
  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  const headers = {
    'content-type': 'application/json',
    accept: 'application/json',
    [WRITER_TOKEN_HEADER]: String(token ?? ''),
  };
  // 同源闸（插件侧）要求 Origin 必须等于宿主自身源：引擎自己就是请求发起方，带上 bridge URL 的 origin。
  // 不依赖任何浏览器行为，也不用猜端口——origin 就是从注入的 URL 推出来的。
  if (typeof origin === 'string' && origin.trim() !== '') headers.origin = origin;
  const init = { method: 'POST', headers, body: JSON.stringify(body ?? {}) };
  if (controller) init.signal = controller.signal;

  let response = null;
  let text = '';
  let timer = null;
  let timedOut = false;
  try {
    response = await Promise.race([
      fetchFn(url, init),
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          timedOut = true;
          try { controller?.abort?.(); } catch { /* 已结束 */ }
          reject(new Error('插件桥 ' + Math.round(wait / 1000) + ' 秒内没有响应'));
        }, wait);
      }),
    ]);
    text = await response.text();
  } catch (e) {
    return {
      ok: false,
      reason: timedOut ? 'timeout' : 'unreachable',
      status: 0,
      message: String(e?.message ?? e),
    };
  } finally {
    if (timer) clearTimeout(timer);   // 响应先回来就收掉计时器，别让进程多挂一秒
  }

  const payload = parseBridgeJson(text);
  if (!payload) {
    return {
      ok: false,
      reason: 'bridge-bad-response',
      status: typeof response?.status === 'number' ? response.status : 0,
      message: '插件桥返回的不是 JSON 对象：' + String(text ?? '').replace(/\s+/g, ' ').slice(0, 200),
    };
  }
  if (payload.ok === true) {
    if (payload.probe === true) return { ok: true, probe: true };
    return { ok: true, text: typeof payload.text === 'string' ? payload.text : String(payload.text ?? '') };
  }
  const reason = typeof payload.reason === 'string' && payload.reason
    ? payload.reason
    : (response && response.ok === false ? 'bridge-http' : 'bridge-rejected');
  const status = typeof response?.status === 'number' ? response.status : 0;
  const message = typeof payload.message === 'string' && payload.message
    ? payload.message
    : (typeof payload.error === 'string' ? payload.error : '');
  // 计划 §7.40-2：桥报「空答案」= 这次没写出正文（reasoning-only / 空白），**不是成功**。
  // 结构与别的失败一致（ok:false），另带 detail 里的块类型计数；**不标 unavailable**，
  // 也不归到 unreachable（桥是通的）——上层按普通失败返回，保持最小改动。
  if (reason === 'empty-answer') {
    const chunkTypes = payload.chunkTypes && typeof payload.chunkTypes === 'object' && !Array.isArray(payload.chunkTypes)
      ? payload.chunkTypes : null;
    const chars = Number.isFinite(payload.chars) ? payload.chars : null;
    // detail 是**失败诊断的完整通道**（台账 t-88）：块类型计数只是其中一项——真机「text-delta 28 段
    // 却正文空」（字段名猜错）要靠 stopReason / sampleChunkKeys / textDeltaKeys 才定位得到。
    // 这里把桥给的诊断**原样**带出（只收键名类数据、不重写内容）；桥没给的字段**不出现**——
    // 只给 chunkTypes 的老桥仍然落到 { chunkTypes }，形状与旧版逐字一致。
    const detail = chars === null ? { chunkTypes } : { chunkTypes, chars };
    if (typeof payload.stopReason === 'string' && payload.stopReason.trim() !== '') {
      detail.stopReason = payload.stopReason;
    }
    if (Array.isArray(payload.sampleChunkKeys)) detail.sampleChunkKeys = payload.sampleChunkKeys;
    if (Array.isArray(payload.textDeltaKeys)) detail.textDeltaKeys = payload.textDeltaKeys;
    return {
      ok: false,
      reason: 'empty-answer',
      status,
      message: message || '插件桥没有返回正文（可能只返回了思考过程）',
      detail,
    };
  }
  return { ok: false, reason, status, message };
}

// 桥可达 = POST {probe:true} 拿到 {ok:true, probe:true}（插件侧**零 llm 调用**）。
// 令牌不对 / 桥没启用 / 超时 / 任何异常都按「不可达」→ 调用方回落 CLI 判定。
export async function probeWriterBridge({
  url, token, origin, timeoutMs = WRITER_BRIDGE_PROBE_TIMEOUT_MS, fetchFn = fetch,
} = {}) {
  const reply = await postWriterBridge({ url, token, origin, body: { probe: true }, timeoutMs, fetchFn });
  return reply.ok === true;
}

// 桥模式下的模型口径（计划 §7.36-4）：设置页的 model 是 provider/model 形态。
// 优先级：显式入参 > LORE_DSH_MODEL > <repoRoot>/.lore/.state/sync.json 的 model。
// 都没有就返回 null（省略 provider/model，由宿主默认决定）——桥在宿主拒绝时回 no-model 并指路去设置页，
// 绝不假装写成功。sync.json 的读取是 best-effort：读不到 / 坏 JSON / 不是字符串都当没配。
export function resolveWriterModel(model, repoRoot, readFile = readFileSync) {
  const explicit = typeof model === 'string' ? model.trim() : '';
  if (explicit) return explicit;
  if (!repoRoot) return null;
  try {
    const raw = JSON.parse(String(readFile(join(String(repoRoot), '.lore', '.state', 'sync.json'), 'utf8')));
    const value = raw && typeof raw.model === 'string' ? raw.model.trim() : '';
    return value || null;
  } catch { return null; }
}

// 桥模式下的思考强度口径：显式入参（设置页保存的 effort）> LORE_DSH_EFFORT > sync.json 的 effort。
export function resolveWriterEffort(effort, repoRoot, readFile = readFileSync) {
  const explicit = typeof effort === 'string' ? effort.trim() : '';
  if (explicit) return explicit;
  if (!repoRoot) return null;
  try {
    const raw = JSON.parse(String(readFile(join(String(repoRoot), '.lore', '.state', 'sync.json'), 'utf8')));
    const value = raw && typeof raw.effort === 'string' ? raw.effort.trim() : '';
    return value || null;
  } catch { return null; }
}

// 桥回复 → 四段文本的切点：与 CLI 路径**同一口径**（标记集合写死为 '=== summary'；没有才退回首个 '{'），
// 之后照旧交给 lib/write.js 的 parseSegments / validateSegments（质量门只有一处）。
function segmentsTextFromBridge(text) {
  const out = String(text ?? '');
  const blockIdx = out.indexOf('=== summary');
  const idx = blockIdx >= 0 ? blockIdx : out.indexOf('{');
  return idx >= 0 ? out.slice(idx) : out;
}

// 桥失败 → BackendError（reasonKind 供 lib/failures.js 三档判定；unavailable 决定是否 failover）。
function bridgeFailure(reply, requestedModel) {
  const reason = typeof reply?.reason === 'string' ? reply.reason : '';
  const detail = 'dsh plugin-bridge' + (reason ? ' ' + reason : '') + ': ' + bridgeMessageOf(reply);
  if (reason === 'timeout') return new BackendError(detail, { reasonKind: 'timeout' });
  if (reason === 'unreachable') return new BackendError(detail, { unavailable: true, reasonKind: 'backend-unavailable' });
  if (reason === 'no-llm') return new BackendError(detail, { unavailable: true, reasonKind: 'backend-unavailable' });
  if (reason === 'no-model') {
    return new BackendError(
      detail + (requestedModel ? '（请求的模型：' + requestedModel + '）' : ''),
      { unavailable: true, reasonKind: 'backend-unavailable' },
    );
  }
  return new BackendError(detail, { reasonKind: 'backend-exit' });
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
//
// ★ 桥模式（计划 §7.36 / t-76）：env 里同时有 LORE_WRITER_BRIDGE + LORE_WRITER_TOKEN 时，
// **不 spawn 任何进程**，改成 POST 到插件桥（宿主的 llm 服务出文本）；via:'plugin-bridge' 让探测 /
// 设置页能说清「这个 dsh 是怎么可用的」。没有桥 → 下面这套 CLI 行为**逐字不变**。
export function dshBackend({
  spawnFn = spawn,
  dshBin = process.env.LORE_DSH_BIN || 'dsh',
  env = process.env,
  model = process.env.LORE_DSH_MODEL || null,
  effort = process.env.LORE_DSH_EFFORT || null,
  bridgeUrl = null,
  bridgeToken = null,
  fetchFn = fetch,
} = {}) {
  // 显式桥参数（测试 / 调用方）优先于环境；两件套缺一 → null = 没配桥（回落 CLI）。
  const explicitBridge = (typeof bridgeUrl === 'string' && bridgeUrl.trim() !== ''
    && typeof bridgeToken === 'string' && bridgeToken !== '')
    ? writerBridgeConfig({ [WRITER_BRIDGE_ENV]: bridgeUrl, [WRITER_TOKEN_ENV]: bridgeToken })
    : null;
  const bridge = explicitBridge ?? writerBridgeConfig(env);
  return {
    name: 'dsh',
    supportsSchema: false,
    via: bridge ? WRITER_BRIDGE_VIA : null,
    rewritePage({ page, repoRoot, timeoutMs = 1_200_000 }) {
      const prompt = axisPrompt(page);
      return new Promise((resolveP, rejectP) => {
        let child;
        try {
          // shell:true 只拼空格、不补引号——路径含空格时与 mcode 同款补引（裸名 'dsh' 不变）。
          child = spawnFn(shellQuote(dshBin), ['headless', '-'], {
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
        // 同 runSpawn：kill 后 close 的 code=null，超时状态（child.killed / SIGTERM）必须带进 err，
        // 否则 dsh 超时被归 backend-exit（transient 重试）——规格要求超时 = structural。
        child.on('close', (code, signal) => {
          clearTimeout(timer);
          if (code !== 0) {
            const e = new Error(`exit ${code}`);
            e.killed = Boolean(child.killed) || signal === 'SIGTERM';
            return rejectP(classify('dsh', e, errTail()));
          }
          const i = out.indexOf('---');            // stdout 可能混入日志：取首个 frontmatter 起到文末
          resolveP(i >= 0 ? out.slice(i) : out);
        });
        try { child.stdin?.end(prompt); }
        catch (e) { clearTimeout(timer); rejectP(classify('dsh', e, errTail())); }
      });
    },
    // 四段契约的文本兜底：dsh 没有 --output-schema，prompt 要求 === 块；解析/校验收口在 lib/write.js。
    // 桥模式：prompt 直接 POST 给插件桥（零 spawn），回来的文本走**同一套**切点与质量门。
    async rewriteSegments({ prompt, repoRoot, timeoutMs = 1_200_000 }) {
      if (bridge) {
        const requestedModel = resolveWriterModel(model, repoRoot);
        const requestedEffort = resolveWriterEffort(effort, repoRoot);
        const body = { prompt };
        if (requestedModel) body.model = requestedModel;
        if (requestedEffort) body.effort = requestedEffort;
        const reply = await postWriterBridge({
          url: bridge.url,
          token: bridge.token,
          origin: bridge.origin,
          body,
          timeoutMs,
          fetchFn,
        });
        if (!reply.ok) throw bridgeFailure(reply, requestedModel);
        // 请求的模型一并回报（writer 溯源用）：实际由宿主决定，桥不回报 actual——绝不编造。
        return {
          text: segmentsTextFromBridge(reply.text),
          ...(requestedModel ? { requestedModel } : {}),
        };
      }
      const result = await runSpawn({
        spawnFn, cmd: shellQuote(dshBin), args: ['headless', '-'], prompt, cwd: repoRoot,
        timeoutMs, shell: true, env: dshEnv(env), name: 'dsh',
      });
      const out = String(result.stdout ?? '');
      // 切点口径（计划 §7.23.2 ①，评审 #9 / #4）：标记集合**写死为唯一一个** '=== summary'。
      //   ① 有标记 → **从标记处切**：reasoning / 日志里先出现的 '{' 不再是切点（否则从半截推理
      //      开始切、交给 lib/write.js 只会得到 schema-invalid）；且**正文解析失败也不再退回首个 '{'**
      //      ——保持从标记处切，让结构校验按 structural 报错，不用半截推理掩盖问题。
      //   ② 完全没有该标记 → 才退回首个 '{'（既有文本兜底行为不变）。
      const blockIdx = out.indexOf('=== summary');
      const idx = blockIdx >= 0 ? blockIdx : out.indexOf('{');
      return { text: idx >= 0 ? out.slice(idx) : out };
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

// 探测失败的原因分档（计划 §7.35-C）：设置页要能**在写手选项旁**说人话，
// 而不是把三件完全不同的事（没装 / 卡住 / 其它）都写成一句「写手不可用」。
//   bin-missing —— PATH 里找不到这个命令（含 shell 模式下 cmd.exe / sh 的「命令不存在」原文形态）
//   timeout     —— 命令在探测预算内没有返回
//   other       —— 其它失败：保留命令自己的原文（不吞、不概括、不编造）
export const PROBE_REASON_KINDS = Object.freeze(['bin-missing', 'timeout', 'other']);

function probeMessage(name, kind, detail, timeoutMs) {
  if (kind === 'bin-missing') {
    // 说人话（计划 §7.35-C 的文案口径 + 台账 t-78 的可操作要求）：点名「装哪个 CLI」与「改选哪个写手」。
    // dsh 与 mcode 是仅有的两个启用写手（lib/backend.js 的 DEFAULT_ENABLED），互相点名；
    // claude / codex / opencode 默认不启用，保持泛称，不编一个「改选谁」。
    const alternative = name === 'dsh' ? 'mcode' : (name === 'mcode' ? 'dsh' : '另一个写手');
    return '本机 PATH 里找不到 ' + name + ' 命令（' + name + ' CLI 不在 PATH；装 ' + name + ' CLI 或改选 ' + alternative + '）';
  }
  if (kind === 'timeout') {
    return name + ' 命令 ' + timeoutMs + 'ms 内没有响应（探测超时）';
  }
  const raw = String(detail ?? '').trim().replace(/\s+/g, ' ');
  // 解码失败留下的 U+FFFD 绝不回显（计划 §7.37-3：文案用我们自己的话，不甩乱码原文）。
  const text = raw.includes('\uFFFD') ? '' : raw.slice(0, 200);
  return name + ' 探测失败：' + (text || '命令没有给出可读的错误文本（输出为空或无法解码）') + '（跑 lore doctor 看细节）';
}

// 一个失败 → { kind, message }。判定只看后端自身的失败形态（与 classify 同纪律：不猜模型输出）。
// 顺序是判据的一部分（计划 §7.37-3）：
//   ① spawn ENOENT                       → bin-missing（最硬，且与语言无关）
//   ② 超时（killed / ETIMEDOUT / 超时原文）→ timeout —— **必须在「空输出」之前**：
//      超时的输出本来就是空的，先判空会把超时误报成「没装」
//   ③ 解码后的「命令不存在」原文（英文 + 常见本地化）→ bin-missing
//   ④ exit≠0 且 stdout/stderr 里没有任何可识别内容 → bin-missing（不依赖任何语言的文案）
//   ⑤ 其余 → other（保留原文）
function classifyProbe(name, err, stderr, timeoutMs, stdout = '') {
  if (!err) return null;
  const code = String(err.code ?? '');
  const stderrText = String(stderr ?? '');
  const stdoutText = String(stdout ?? '');
  const detail = stderrText.trim() || String(err.message ?? '');
  if (code === 'ENOENT') {
    return { kind: 'bin-missing', message: probeMessage(name, 'bin-missing', '', timeoutMs) };
  }
  if (err.killed === true || code === 'ETIMEDOUT' || /time(?:d)?\s*-?\s*out/i.test(detail)) {
    return { kind: 'timeout', message: probeMessage(name, 'timeout', detail, timeoutMs) };
  }
  // 裸名 / .cmd 走 shell 时，「命令不存在」是 exit 1 + 一行 stderr（不是 ENOENT）→ 同判 bin-missing。
  if (looksLikeMissingCommand(detail)) {
    return { kind: 'bin-missing', message: probeMessage(name, 'bin-missing', '', timeoutMs) };
  }
  if (!hasRecognizableOutput(stderrText) && !hasRecognizableOutput(stdoutText)) {
    return { kind: 'bin-missing', message: probeMessage(name, 'bin-missing', '', timeoutMs) };
  }
  // 同步 EINVAL（Windows .cmd + shell:false）等形态落到 other：原文保留，别冒充「没装」。
  return { kind: 'other', message: probeMessage(name, 'other', detail, timeoutMs) };
}

// 探测必须**自己拿字节**（台账 t-78 的残留问题，计划 §7.37-3 的落点）：
// execFile 的 encoding 缺省是 'utf8'，它会在回调**之前**把 stdout/stderr 解成字符串。
// Windows 的 cmd.exe 是按 OEM 代码页（简中机 936/GBK）写错误的，那一步就把中文换成了 U+FFFD
// （现场实测：`'dsh' 不是内部或外部命令` → `'dsh' �����ڲ����⾿���…`）——字节已丢，
// 之后 decodeProcessOutput 再怎么写都救不回来。后果正是复验里看到的：既不像「命令不存在」、
// 也不算空输出（还残留 ASCII 的 "'dsh' "）→ 掉进 other，而不是 bin-missing。
// `encoding:'buffer'` 让回调拿到原始 Buffer，解码只在本层做一次。
const PROBE_BYTE_ENCODING = 'buffer';

// 回调式 exec 探测（永不抛：ENOENT/超时/非零退出都归一 ok:false + reason）。
// 20s 预算：CLI 冷启动实测可达 7.5s（claude 2.1.x 首次拉起），5s 会把装好的后端误判不可用
// ——探测只在 runner CLI 启动时跑一次，宽预算无副作用。
// name 是给用户看的写手名（bin-missing / timeout 文案里点名它），与 cmd 分开传入。
// platform 只影响解码（OEM 代码页重解只在 win32 开），透传是为了单测在任何宿主上都能断言 GBK 分支。
function probe(exec, cmd, args, timeoutMs = 20_000, opts = {}, name = null, platform = process.platform) {
  const label = name ?? String(cmd ?? '').trim();
  return new Promise(res => {
    try {
      exec(cmd, args, { timeout: timeoutMs, windowsHide: true, ...opts, encoding: PROBE_BYTE_ENCODING }, (err, stdout, stderr) => {
        // 解码在本层完成（计划 §7.37-3）：先严格 UTF-8，失败再按本机 OEM 代码页重解——
        // 分类与文案都不拿乱码当原文。
        const outText = decodeProcessOutput(stdout, { platform });
        const errText = decodeProcessOutput(stderr, { platform });
        if (!err) return res({ ok: true, stdout: outText, reason: null });
        res({ ok: false, stdout: outText, reason: classifyProbe(label, err, errText, timeoutMs, outText) });
      });
    } catch (err) {
      // execFile 对 Windows 的 .cmd/.bat + shell:false 会**同步**抛 EINVAL（不是回调错误）。
      // 探测只回答「可用吗」，永不抛：一个后端起不来不该让整条链的解析崩掉。
      res({ ok: false, stdout: '', reason: classifyProbe(label, err, '', timeoutMs) });
    }
  });
}

// 探测 = binary on PATH + provider 可用（装了但没登录/没配 provider 要跳过）。
// claude 无廉价 auth 探针 → 只验 binary（auth 失败走运行时 failover）。
// 返回 { available, reasons, via }：available 是原有契约（可用名单），reasons 是**失败后**的逐写手
// 原因分档（成功的写手不出现在 reasons 里；没探测到的写手也不编一条原因），via 记录「它是怎么可用的」
// ——目前只有一种取值：dsh 经插件桥（'plugin-bridge'）。没走桥的写手不出现在 via 里。
export async function probeBackends({
  exec = execFile,
  order = BACKEND_ORDER,
  mcodeBin = process.env.LORE_MCODE_BIN || 'mcode',
  dshBin = process.env.LORE_DSH_BIN || 'dsh',
  platform = process.platform,
  env = process.env,
  fetchFn = fetch,
  bridgeProbeTimeoutMs = WRITER_BRIDGE_PROBE_TIMEOUT_MS,
} = {}) {
  const available = [];
  const reasons = {};
  const via = {};
  const fail = (name, result) => { if (result.reason) reasons[name] = result.reason; };
  for (const name of order) {
    if (name === 'mcode') {
      // 与执行同一判定（同一个 needsShell）：Windows 上 .cmd/.bat 与**裸命令名**都必须以
      // shell 探测——execFile + shell:false 会同步抛 EINVAL / 对 .cmd 垫片报 ENOENT，装好的
      // mcode 也探测不到，默认链里就只剩 dsh。schema 已改临时文件，shell 模式不再有 JSON
      // 引号风险；显式 .exe / 非 Windows 仍走直 exec（shell:false 显式传入，便于断言与两路同口径）。
      const shell = needsShell(mcodeBin, platform);
      const probeCmd = shell ? shellQuote(mcodeBin) : mcodeBin;
      const r = await probe(exec, probeCmd, ['--version'], 20_000, { shell }, 'mcode', platform);
      if (r.ok) available.push('mcode'); else fail('mcode', r);
    } else if (name === 'claude') {
      const r = await probe(exec, 'claude', ['--version'], 20_000, {}, 'claude', platform);
      if (r.ok) available.push('claude'); else fail('claude', r);
    } else if (name === 'codex') {
      const version = await probe(exec, 'codex', ['--version'], 20_000, {}, 'codex', platform);
      if (!version.ok) { fail('codex', version); continue; }
      const login = await probe(exec, 'codex', ['login', 'status'], 20_000, {}, 'codex', platform);
      if (login.ok) available.push('codex'); else fail('codex', login);
    } else if (name === 'opencode') {
      const version = await probe(exec, 'opencode', ['--version'], 20_000, {}, 'opencode', platform);
      if (!version.ok) { fail('opencode', version); continue; }
      const auth = await probe(exec, 'opencode', ['auth', 'list'], 20_000, {}, 'opencode', platform);
      if (auth.ok) available.push('opencode'); else fail('opencode', auth);
    } else if (name === 'dsh') {
      // ① 桥优先（计划 §7.36）：插件桥可达 = dsh 写手可用（**零 spawn、零 llm**），并记 via。
      //    桥不可达 → **回落**下面的 CLI 判定（有 dsh 就用，没有就如实报 bin-missing），
      //    绝不因为「配了桥但它没起来」就假装不可用 / 假装可用。
      const bridge = writerBridgeConfig(env);
      if (bridge) {
        const reachable = await probeWriterBridge({
          url: bridge.url, token: bridge.token, origin: bridge.origin,
          timeoutMs: bridgeProbeTimeoutMs, fetchFn,
        });
        if (reachable) {
          available.push('dsh');
          via.dsh = WRITER_BRIDGE_VIA;
          continue;
        }
      }
      // ② 回落 CLI：shell: true —— Windows 上 dsh 是 .cmd（shim），execFile 跑不了。
      // 探活必须与执行用**同一个** dshBin（LORE_DSH_BIN / 入参），否则写死 'dsh' 会让自定义
      // 路径的后端「执行能用、探活永远不可用」→ 默认链里被静默丢掉。
      const r = await probe(exec, shellQuote(dshBin), ['--version'], 20_000, { shell: true }, 'dsh', platform);
      if (r.ok) available.push('dsh'); else fail('dsh', r);
    }
  }
  return { available, reasons, via };
}

// 既有契约（多个调用方只要名单）：探测结果投影成名单，语义逐字不变。
export async function detectAvailableBackends(opts = {}) {
  return (await probeBackends(opts)).available;
}

export function backendFor(name, opts = {}) {
  return { mcode: mcodeBackend, dsh: dshBackend, claude: claudeBackend, codex: codexBackend, opencode: opencodeBackend }[name]?.(opts) ?? null;
}

// configured: 'auto' | 具体后端名。返回链 [primary, ...fallbacks]。
// failover 只在 enabled 内（默认 ['mcode','dsh']）；显式 configured 是 opt-in，不受 enabled 限制。
// enabled 里出现未知后端名 → 报错（配置漂移必须可见，不静默忽略）。
export async function resolveBackendChain(configured = 'auto', { exec = execFile, enabled = DEFAULT_ENABLED, mcodeBin, dshBin, platform, env, fetchFn, model, effort } = {}) {
  // env / fetchFn 只用于「探测 + 构造 dsh 的插件桥模式」；不传 = 生产缺省（process.env / 全局 fetch）。
  // model / effort = 设置页保存的写手选择（sync.json），透传给 mcodeBackend / dshBackend；
  // 不传或空串时不覆盖后端默认（环境变量 LORE_MCODE_MODEL / LORE_DSH_MODEL 仍生效）。
  // 显式 configured 是 opt-in：不走探测，但 backendFor 仍用同一份 env 判桥（否则「执行走桥、探测看 CLI」分叉）。
  if (configured && configured !== 'auto') {
    const b = backendFor(configured, withBridgeOpts({ exec, mcodeBin, dshBin, platform }, { env, fetchFn, model, effort }));
    return b ? [b] : [];
  }
  const list = Array.isArray(enabled) ? enabled : DEFAULT_ENABLED;
  const unknown = list.filter(n => !BACKEND_ORDER.includes(n));
  if (unknown.length) throw new Error('lore: unknown backend(s) in enabled list: ' + unknown.join(', '));
  // 透传 dshBin / platform：探活与执行必须同口径（.cmd 判定、自定义命令路径都在这里决定）。
  // env / fetchFn 同理：探测判桥与执行走桥必须是**同一份**环境。
  const names = await detectAvailableBackends(withBridgeOpts({ exec, order: list, mcodeBin, dshBin, platform }, { env, fetchFn }));
  return names.map(n => backendFor(n, withBridgeOpts({ exec, mcodeBin, dshBin, platform }, { env, fetchFn, model, effort })));
}

// 只把**给了的**桥参数放进 opts：env / fetchFn 传 undefined 会让后端构造器的默认值失效
// （mcodeBackend 的 model 默认取自 environment，绝不能因为这里传了个空值被打掉）。
// 口径统一为「不传就不出现」，绝不覆盖既有默认。
function withBridgeOpts(base, { env, fetchFn, model, effort } = {}) {
  const opts = { ...base };
  if (env !== undefined) opts.env = env;
  if (fetchFn !== undefined) opts.fetchFn = fetchFn;
  // 空 / null / undefined 不放进 opts：否则会打掉后端构造函数的环境变量默认值。
  if (typeof model === 'string' && model.trim() !== '') opts.model = model.trim();
  if (typeof effort === 'string' && effort.trim() !== '') opts.effort = effort.trim();
  return opts;
}