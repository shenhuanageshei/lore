// lib/coldreader.js —— P3 冷读者小测：AI 只复述，判红由确定性规则做（规格 §9）。
//
// 读者拿到的只有「框架切片 + 本页四段」，不读源码；输出
// {recap, confusing[], analogyRisk}。判红规则（可解释、可复现）：
//   ① 复述里冒出本页术语表之外的词；
//   ② confusing 非空；
//   ③ analogyRisk 非 none，却与页面 breaksAt 没有共同 token（声称的风险没被页面写明的限制覆盖）。
// 首版只写 warn；同一页连续 2 次失败 → blocked（停下来等人）。豁免（waived + 理由）不累计、不 blocked。
import { readGates, writeGates } from './lint.js';
import { termsForPage } from './write.js';

export const COLD_READER_SCHEMA = {
  type: 'object',
  required: ['recap', 'confusing', 'analogyRisk'],
  additionalProperties: false,
  properties: {
    recap: { type: 'string', maxLength: 100 },
    confusing: { type: 'array', items: { type: 'string' } },
    analogyRisk: { type: 'string' },
  },
};

export const BLOCKED_AFTER_FAILURES = 2;
export const COLD_READER_GATE = 'cold-reader';

const BT = String.fromCharCode(96);
const FENCE = BT.repeat(3);
const FENCE_RE = new RegExp('^' + FENCE + '(?:json)?\\s*\n([\\s\\S]*?)\n' + FENCE + '\\s*$', 'i');

function stripFences(text) {
  const t = String(text ?? '').trim();
  const m = t.match(FENCE_RE);
  return m ? m[1].trim() : t;
}

function tryJson(text) {
  const candidates = [text];
  const first = text.indexOf('{');
  const last = text.lastIndexOf('}');
  if (first >= 0 && last > first) candidates.push(text.slice(first, last + 1));
  for (const c of candidates) {
    try { return JSON.parse(c); } catch { /* try next */ }
  }
  return null;
}

function containsTerm(text, term) {
  const isWord = ch => /[A-Za-z0-9_$]/.test(ch);
  let from = 0;
  while (true) {
    const i = text.indexOf(term, from);
    if (i === -1) return false;
    const before = i === 0 ? '' : text[i - 1];
    const after = text[i + term.length] ?? '';
    if (!isWord(before) && !isWord(after)) return true;
    from = i + 1;
  }
}

function normalizeRisk(risk) {
  const s = String(risk ?? '').trim();
  if (!s) return '';
  if (/^(?:none|n\/a|null|无|没有|暂无|无风险)$/i.test(s)) return '';
  return s;
}

// 共同 token：英文词（≥2 字符）+ 中文二元组。用来判断「读者说的风险」和
// 「页面写明的失效点」是不是同一处；完全无交集 = 页面没覆盖读者看到的风险。
function tokensOf(text) {
  const out = new Set();
  for (const w of String(text ?? '').toLowerCase().match(/[a-z0-9_]+/g) ?? []) {
    if (w.length >= 2) out.add(w);
  }
  for (const seg of String(text ?? '').match(/[\u4e00-\u9fff]+/g) ?? []) {
    for (let i = 0; i + 2 <= seg.length; i++) out.add(seg.slice(i, i + 2));
  }
  return out;
}

function sharesToken(a, b) {
  const A = tokensOf(a);
  for (const t of tokensOf(b)) if (A.has(t)) return true;
  return false;
}

// 纯判定：输入是冷读者的输出与本页/术语表，输出 {ok, reasons[], outside[]}。
export function judgeColdRead(result, { page = {}, glossary = null } = {}) {
  const recap = typeof result?.recap === 'string' ? result.recap : '';
  const confusing = Array.isArray(result?.confusing) ? result.confusing.map(x => String(x ?? '')).filter(x => x.trim()) : [];
  const analogyRisk = typeof result?.analogyRisk === 'string' ? result.analogyRisk.trim() : '';
  const reasons = [];
  const pageId = String(page.id ?? page.module ?? '');
  const pageTerms = new Set(termsForPage(glossary, pageId).map(t => t.term));
  const allTerms = (glossary?.terms ?? []).map(t => t && t.term).filter(Boolean);
  const outside = [...new Set(allTerms.filter(t => !pageTerms.has(t) && containsTerm(recap, t)))].sort();
  if (outside.length) reasons.push('复述冒出本页术语表之外的词：' + outside.join('、'));
  if (confusing.length) reasons.push('confusing 非空：' + confusing.join('；'));
  const breaksAt = String(page.analogy?.breaksAt ?? page.breaksAt ?? '').trim();
  const risk = normalizeRisk(analogyRisk);
  if (risk && !breaksAt) reasons.push('analogyRisk 非空但页面没有 breaksAt');
  else if (risk && breaksAt && !sharesToken(risk, breaksAt)) {
    reasons.push('analogyRisk 与 breaksAt 矛盾：风险「' + risk + '」未被 breaksAt「' + breaksAt + '」覆盖');
  }
  return { ok: reasons.length === 0, reasons, outside, confusing, analogyRisk: risk || 'none' };
}

function buildPrompt(page, map) {
  const pageId = String(page.id ?? page.module ?? '');
  const module = (map?.modules ?? []).find(m => m && m.id === pageId) ?? null;
  const tour = (map?.tour ?? []).find(t => t && t.module === pageId) ?? null;
  const lines = [
    '你是一个完全不了解这个仓库的冷读者。只读下面的框架切片与本页四段，不读源码、不查文件。',
    '请输出 JSON：{"recap":"不超过 100 字的复述","confusing":["读不懂/可疑的地方"],"analogyRisk":"这个比方可能让人误解什么；没有就写 none"}',
    '不要解释、不要 markdown 围栏。',
    '',
    '## 框架切片',
    '- 模块：' + pageId,
    '- 层：' + (module?.layerName ?? '未知层'),
    '- 路线：' + (tour ? '第 ' + tour.step + ' 步' : '不在路线里'),
    '- 它用谁：' + ((module?.downstream ?? []).join('、') || '无'),
    '- 谁用它：' + ((module?.upstream ?? []).join('、') || '无'),
    '',
    '## 本页四段',
    '- summary：' + String(page.summary ?? ''),
    '- 类比：' + String(page.analogy?.metaphor ?? ''),
    '- 这个比方在哪里不成立：' + String(page.analogy?.breaksAt ?? ''),
    '- 30 秒看懂：' + String(page.thirtySeconds ?? ''),
  ];
  return lines.join('\n');
}

function parseColdRead(text) {
  const json = tryJson(stripFences(text));
  if (!json || typeof json !== 'object' || Array.isArray(json)) {
    throw new Error('lore: cold reader output is not a JSON object');
  }
  if (typeof json.recap !== 'string') throw new Error('lore: cold reader output missing string recap');
  if (!Array.isArray(json.confusing)) throw new Error('lore: cold reader output missing array confusing');
  if (typeof json.analogyRisk !== 'string') throw new Error('lore: cold reader output missing string analogyRisk');
  return { recap: json.recap, confusing: json.confusing.map(x => String(x)), analogyRisk: json.analogyRisk };
}

async function askColdReader({ page, map, glossary, backend, repoRoot = null }) {
  if (!backend) throw new Error('lore: runColdReader requires a writer backend');
  const prompt = buildPrompt(page, map);
  let result;
  if (typeof backend.coldRead === 'function') {
    result = await backend.coldRead({ page, map, glossary, prompt, schema: COLD_READER_SCHEMA });
  } else if (typeof backend.rewriteSegments === 'function') {
    result = await backend.rewriteSegments({
      page: { id: String(page.id ?? page.module ?? '') }, repoRoot, prompt, schema: COLD_READER_SCHEMA,
    });
  } else {
    throw new Error('lore: backend cannot run a cold read (need coldRead() or rewriteSegments())');
  }
  const text = typeof result === 'string' ? result : String(result?.text ?? '');
  return parseColdRead(text);
}

// runColdReader({page, map, glossary, backend, loreDir?, now?})
// 返回 {recap, confusing, analogyRisk, passed, reasons, failures, blocked, waived, gate}。
// loreDir 给出时把 warn / failures / blocked 写进 .lore/.state/gates.json；不给则只判定。
export async function runColdReader({ page = {}, map = null, glossary = null, backend = null, loreDir = null, now = new Date(), repoRoot = null } = {}) {
  const pageId = String(page.id ?? page.module ?? '').trim();
  if (!pageId) throw new Error('lore: runColdReader requires page.id');
  const read = await askColdReader({ page, map, glossary, backend, repoRoot });
  const judged = judgeColdRead(read, { page, glossary });
  const nowIso = now instanceof Date ? now.toISOString() : String(now);

  if (!loreDir) {
    return { ...read, passed: judged.ok, reasons: judged.reasons, failures: judged.ok ? 0 : 1, blocked: false, waived: false, gate: null };
  }

  const gates = readGates(loreDir);
  const prev = gates.pages[pageId] ?? {};
  const warningId = COLD_READER_GATE + ':' + pageId + ':' + COLD_READER_GATE;
  const prevWarning = prev.warnings && !Array.isArray(prev.warnings) ? prev.warnings[warningId] : null;
  const waived = Boolean(prevWarning && prevWarning.status === 'waived'
    && typeof prevWarning.reason === 'string' && prevWarning.reason.trim() !== '');
  const warnings = (prev.warnings && !Array.isArray(prev.warnings)) ? { ...prev.warnings } : {};

  let failures = 0;
  let blocked = false;
  if (judged.ok) {
    delete warnings[warningId];
  } else if (waived) {
    // 已人工豁免：保留处置记录，不累计、不 blocked。
  } else {
    const prevFailures = Number.isFinite(Number(prev.failures)) ? Number(prev.failures) : 0;
    failures = prevFailures + 1;
    blocked = failures >= BLOCKED_AFTER_FAILURES;
    warnings[warningId] = {
      gate: COLD_READER_GATE, key: COLD_READER_GATE, message: judged.reasons.join('；'),
      status: 'unhandled', handled: false, reason: null, at: nowIso, failures,
    };
  }

  gates.pages[pageId] = {
    ...prev,
    cold_reader: judged.ok ? 'passed' : 'failed',
    failures,
    blocked,
    reason: judged.ok ? null : (waived ? (prev.reason ?? prevWarning?.reason ?? '已豁免') : judged.reasons.join('；')),
    // 「进重写队列并把 confusing 喂回」：把读者卡住的原文留给 sync → write 的 instruction。
    confusing: judged.ok ? [] : read.confusing,
    cold_reader_reasons: judged.ok ? [] : judged.reasons,
    at: nowIso,
    warnings,
  };
  writeGates(loreDir, gates);
  return {
    ...read,
    passed: judged.ok,
    reasons: judged.reasons,
    failures,
    blocked,
    waived,
    gate: { cold_reader: gates.pages[pageId].cold_reader, failures, blocked },
  };
}
