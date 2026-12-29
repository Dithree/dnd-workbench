/**
 * 全文检索（正文命中）—— CHM 式「只给位置，不给正文」
 *
 * ── 设计依据（2026-10-29 交接语 §6.3~6.4，不是本次新设计）──────────────
 *
 * CHM（`DND五版不全书26.09.13….chm`）有全文本倒排索引 `$FIftiMain`，
 * 搜正文原句时**返回的是位置**，不是正文。我们照抄这个行为。
 *
 * 三条红线（`docs/索引重建-子代理任务书-v1.md` §6.3.3 写死）：
 *
 *   ① **用户 `.bqs` 一个字都不能变** —— 永远只搜标题。
 *      本模块只在 `audience === 'agent'` 且**标题零命中**时被调用。
 *   ② **正文命中不吐正文**，只给「书 › 章 › 节」路径。
 *      倒正文会立刻变成噪音：一个常用词能命中几百条，全倒进上下文等于什么都没给。
 *   ③ **整串字面匹配，不做 ngram / 不做容错**（操作员明确不允许）。
 *      实测「无论使用哪种哪些选项」在原文里逐字存在 —— 用户是记得原话才搜正文。
 *
 * ── 性能（2026-11-10 实测，全库 16627 条）────────────────────────────
 *
 *   加载期解析 317ms + 正文规范化 72ms（一次性）
 *   查询 2~5 ms（5 次取中位）
 *   ⇒ 不需要倒排索引、不需要预建、不需要缓存
 *
 * ── 输出形态（操作员 2026-11-10 定案）────────────────────────────────
 *
 *   · 命中 1 条 → 只给路径（没什么可纠结的）
 *   · 命中 >1 条 → 路径 + 命中片段（让人看出**为什么**命中，才能取舍）
 *   ⇒ 平均成本贴近「只给路径」，判别力等同「带片段」。
 *
 *   片段控制在 ~40 字，且**只在多命中时出现** ——
 *   这不违反红线②，因为红线②防的是「几百条正文全倒进去」。
 */

/** 片段里命中词前后各取多少字 */
const SNIPPET_PAD = 18;
/** 正文命中最多返回几条（再多就只是噪音） */
export const FULLTEXT_MAX = 8;
/** 低于这个字数的正文不参与全文检索（多是空壳） */
const MIN_BODY = 24;

/** 与 v2-search 保持一致的规范化：去空白 + 小写
 * @param {any} s
 * @returns {string}
 */
function norm(s) {
  return String(s ?? '').replace(/\s+/g, '').toLowerCase();
}

/** 懒建正文档。key = entry，value = 规范化后的正文 */
/** @type {{ body: Array<{e:any, raw:string, n:string}>, count:number } | null} */
let cache = null;

/**
 * @param {any[]} entries 全量条目（未过滤）
 * @returns {{body: Array<{e:any, raw:string, n:string}>, count:number} | null}
 */
function buildIndex(entries) {
  if (cache) return cache;
  const body = [];
  for (const e of entries) {
    if (e.searchable === false) continue;
    const raw = String(e.body ?? '');
    if (raw.length < MIN_BODY) continue;
    const n = norm(raw);
    if (!n) continue;
    body.push({ e, raw, n });
  }
  cache = { body, count: body.length };
  return cache;
}

/** 供测试和 reload 用 */
export function resetFulltextCache() {
  cache = null;
}

/**
 * 在正文里做整串字面检索。
 *
 * @param {any[]} entries 全量条目（loadV2().entries）
 * @param {string} query 查询串
 * @param {{ max?: number, exclude?: (e:any)=>boolean }} [opts]
 * @returns {Array<{ entry:any, at:number, snippet:string }>}
 */
export function searchBody(entries, query, opts = {}) {
  const k = norm(query);
  if (!k || k.length < 2) return [];
  const idx = buildIndex(entries);
  if (!idx) return [];

  const { max = FULLTEXT_MAX, exclude } = opts;
  const out = [];

  for (const row of idx.body) {
    if (exclude && exclude(row.e)) continue;
    const at = row.n.indexOf(k);
    if (at < 0) continue;
    out.push({ entry: row.e, at, raw: row.raw, normLen: row.n.length });
    /* 命中太多了，早点停 —— 反正后面也只取前 max 条 */
    if (out.length > 400) break;
  }

  /* 按「命中位置靠前」排，其次按正文长度（短的更可能是正主） */
  out.sort((a, b) => a.at - b.at || String(a.entry.body).length - String(b.entry.body).length);

  return out.slice(0, max).map((row) => ({
    entry: row.entry,
    at: row.at,
    snippet: makeSnippet(row.raw, query),
  }));
}

/**
 * 取命中片段。
 *
 * ⚠️ `at` 是在**规范化后**字符串里的下标（空白已被删掉），
 *    不能直接拿去切原文。所以在原文里重新找一次。
 */
/**
 * @param {any} raw
 * @param {any} query
 * @returns {string}
 */
function makeSnippet(raw, query) {
  /** @type {string} */
  const text = String(raw);
  /** @type {string} */
  const q = String(query).replace(/\s+/g, '');
  if (!q) return '';

  /* 优先直接找原文里的完整串 */
  let pos = text.indexOf(q);
  if (pos < 0 && q.length >= 2) {
    /* 原文可能被换行拆开，逐字宽松匹配：找首字，再验证后续字符是否按序出现（允许中间夹空白） */
    for (let i = 0; i < text.length && pos < 0; i += 1) {
      if (text[i] !== q[0]) continue;
      let ti = i;
      let ok = true;
      for (let qi = 0; qi < q.length; qi += 1) {
        while (ti < text.length && /\s/.test(text[ti])) ti += 1;
        if (text[ti] !== q[qi]) { ok = false; break; }
        ti += 1;
      }
      if (ok) pos = i;
    }
  }
  if (pos < 0) return '';

  const start = Math.max(0, pos - SNIPPET_PAD);
  const end = Math.min(text.length, pos + q.length + SNIPPET_PAD);
  const body = text.slice(start, end).replace(/\s+/g, ' ').trim();
  return `${start > 0 ? '…' : ''}${body}${end < text.length ? '…' : ''}`;
}

/**
 * 把命中渲染成给**模型**看的指路清单。
 *
 * 输出形态（操作员 2026-11-10 定案）：
 *   1 条 → 只给路径
 *   >1 条 → 路径 + 片段
 *
 * @param {Array<{entry:any, at:number, snippet:string}>} hits searchBody 的返回值
 * @param {string} query
 * @returns {string}
 */
export function renderBodyHits(hits, query) {
  if (!hits.length) return '';

  const lines = [];
  lines.push(`📖 「${query}」在**正文里**出现（标题中没有）：`);

  if (hits.length === 1) {
    const h = hits[0];
    lines.push(`   ${h.entry.titleCn}　—　${h.entry.sourceLine}`);
    lines.push('   （要看内容：用 .bqs 查这个条目名）');
    return lines.join('\n');
  }

  hits.forEach((h, i) => {
    lines.push(`${i + 1}. ${h.entry.titleCn}　—　${h.entry.sourceLine}`);
    if (h.snippet) lines.push(`   ${h.snippet}`);
  });
  lines.push('（这些是正文命中，只是指路；要用哪条就用 .bqs 查它的名字）');
  return lines.join('\n');
}