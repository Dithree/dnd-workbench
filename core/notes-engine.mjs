/**
 * dnd-workbench 经验笔记库（shared notes library）。
 *
 * 核心思路：
 *   · 对话里总结出来的结论 / 踩过的坑 → 写成一篇 md 笔记存起来（dnd_notes_write）
 *   · 下次遇到 D&D 问题 → 先搜自己的经验（dnd_notes_search / dnd_notes_read），
 *     找到就直接用，不要重查书、不要再踩同一个坑
 *   · 若配置了可选 Gemini Embedding Key/网关，自动升级为「关键词 + Int8 向量 RRF 混合检索」，
 *     按文件 SHA-256 增量缓存；未配置或网络异常时 0ms 无缝退化为本地关键词检索。
 *
 * 目录：<插件根目录>/notes/library（随插件走，相对路径）
 *       （可用环境变量 DND_WORKBENCH_NOTES_DIR 覆盖，正常不用设）
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  base64ToInt8,
  dotInt8,
  embedQueryCached,
  embedTexts,
  getEmbeddingConfig,
  int8ToBase64,
  quantizeInt8,
} from './embed-client.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = path.join(HERE, '..');

/** 默认就是插件自带的 notes/library（相对插件根目录，整包可搬）。 */
export const NOTES_LIBRARY_DIR = process.env.DND_WORKBENCH_NOTES_DIR
  ? path.resolve(process.env.DND_WORKBENCH_NOTES_DIR)
  : path.join(PLUGIN_ROOT, 'notes', 'library');

const MAX_READ_CHARS = 30000;
const MAX_WRITE_CHARS = 8000;
const EMBED_CACHE_FILE = '.notes-embed-cache.json';
const MAX_NEW_EMBEDS_PER_CALL = 32;
const RRF_K = 60;

/** 把用户给的路径规范成 `note/library` 下的相对 posix 路径；非法返回 ''。 */
function normalizeNotePath(input) {
  let s = String(input ?? '').trim().replace(/\\/g, '/');
  if (!s) return '';
  s = s.replace(/^\.\//, '').replace(/^\/+/, '');
  const parts = s.split('/').filter((x) => x && x !== '.');
  if (!parts.length || parts.some((x) => x === '..')) return '';
  if (!/\.md$/i.test(parts[parts.length - 1])) parts[parts.length - 1] += '.md';
  return parts.join('/');
}

function absOf(rel) {
  const root = path.resolve(NOTES_LIBRARY_DIR);
  const abs = path.resolve(root, ...rel.split('/'));
  if (abs !== root && !abs.startsWith(root + path.sep)) throw new Error('path escapes notes library');
  return abs;
}

/** 递归列出所有 .md（返回 posix 相对路径，按字典序）。 */
function listNotePaths() {
  const out = [];
  const walk = (dir, rel) => {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(path.join(dir, e.name), r);
      else if (e.isFile() && e.name.toLowerCase().endsWith('.md')) out.push(r);
    }
  };
  walk(NOTES_LIBRARY_DIR, '');
  out.sort((a, b) => a.localeCompare(b, 'zh-Hans-CN'));
  return out;
}

function readNoteText(rel) {
  return fs.readFileSync(absOf(rel), 'utf8');
}

function headingOf(text) {
  const m = /^#\s+(.*)$/m.exec(text);
  return m ? m[1].trim().slice(0, 80) : '';
}

function excerptAround(text, terms) {
  const lines = text.split(/\r?\n/);
  let hit = -1;
  outer: for (let i = 0; i < lines.length; i++) {
    const l = lines[i].toLowerCase();
    for (const t of terms) if (l.includes(t)) { hit = i; break outer; }
  }
  if (hit < 0) hit = 0;
  const from = Math.max(0, hit - 2);
  const to = Math.min(lines.length, hit + 9);
  let s = lines.slice(from, to).join('\n').trim();
  if (s.length > 1200) s = s.slice(0, 1200) + '…';
  return s;
}

function noteEmbedDigest(rel, text) {
  const snippet = `${rel}\n${text.slice(0, 1500)}`;
  const hash = createHash('sha256').update(snippet).digest('hex').slice(0, 16);
  return { snippet, hash };
}

function loadEmbedCache(cfg) {
  const cachePath = path.join(NOTES_LIBRARY_DIR, EMBED_CACHE_FILE);
  try {
    if (!fs.existsSync(cachePath)) return { model: cfg.model, dim: cfg.dim, items: {} };
    const parsed = JSON.parse(fs.readFileSync(cachePath, 'utf8'));
    if (parsed && parsed.model === cfg.model && parsed.dim === cfg.dim && parsed.items && typeof parsed.items === 'object') {
      return parsed;
    }
  } catch { /* ignore */ }
  return { model: cfg.model, dim: cfg.dim, items: {} };
}

function saveEmbedCache(cache) {
  const cachePath = path.join(NOTES_LIBRARY_DIR, EMBED_CACHE_FILE);
  try {
    fs.writeFileSync(cachePath, JSON.stringify(cache), 'utf8');
  } catch { /* 只读目录时静默忽略 */ }
}

/** dnd_notes_search —— 在经验笔记库中检索（支持可选 Gemini Embedding 混合检索，未配 Key 自动 local-only）。 */
export async function notesSearch(args = {}, opts = {}) {
  const query = String(args.query ?? '').trim();
  if (!query) return '[bad input] 给个关键词（query）';
  const rels = listNotePaths();
  if (!rels.length) return `[notes] 笔记库是空的（${NOTES_LIBRARY_DIR}）。`;
  const terms = [...new Set(query.toLowerCase().split(/\s+/).filter(Boolean))];
  const rawLimit = Number(args.limit);
  const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(20, Math.floor(rawLimit))) : 8;

  const docs = [];
  const scoredAll = [];
  const scoredPartial = [];
  for (const rel of rels) {
    let text = '';
    try { text = readNoteText(rel); } catch { continue; }
    docs.push({ rel, text });
    const lower = text.toLowerCase();
    const relLower = rel.toLowerCase();
    const scores = terms.map((term) => {
      let s = 0;
      if (relLower.includes(term)) s += 12;
      let i = lower.indexOf(term);
      if (i >= 0) {
        s += 4;
        let c = 0;
        while ((i = lower.indexOf(term, i + 1)) >= 0 && c < 20) c++;
        s += c;
      }
      return s;
    });
    const score = scores.reduce((a, b) => a + b, 0);
    if (scores.every((s) => s > 0)) scoredAll.push({ rel, text, score });
    else if (score > 0) scoredPartial.push({ rel, text, score });
  }

  scoredAll.sort((a, b) => b.score - a.score || a.rel.localeCompare(b.rel));
  scoredPartial.sort((a, b) => b.score - a.score || a.rel.localeCompare(b.rel));

  // 可选：Gemini Embedding 语义检索轨（未配 Key 或网络异常时静默退化）
  let vectorHits = [];
  let mode = 'local-only';
  const isMock = typeof opts.embedFn === 'function';
  const cfg = getEmbeddingConfig(opts);
  if (!opts.disableEmbed && (isMock || cfg.enabled)) {
    const qVec = await embedQueryCached(query, opts);
    if (qVec) {
      const cache = isMock ? { model: 'mock', dim: qVec.length, items: {} } : loadEmbedCache(cfg);
      const missing = [];
      for (const d of docs) {
        const { snippet, hash } = noteEmbedDigest(d.rel, d.text);
        d._hash = hash;
        d._snippet = snippet;
        const cached = cache.items[d.rel];
        if (!cached || cached.h !== hash || typeof cached.v !== 'string') {
          missing.push(d);
        }
      }

      const maxBatch = Number(opts.maxEmbedPerCall) > 0 ? Number(opts.maxEmbedPerCall) : MAX_NEW_EMBEDS_PER_CALL;
      const toEmbed = missing.slice(0, maxBatch);
      if (toEmbed.length > 0) {
        const vecs = await embedTexts(toEmbed.map((d) => d._snippet), opts);
        if (vecs && vecs.length === toEmbed.length) {
          for (let i = 0; i < toEmbed.length; i++) {
            cache.items[toEmbed[i].rel] = {
              h: toEmbed[i]._hash,
              v: int8ToBase64(quantizeInt8(vecs[i])),
            };
          }
          if (!isMock) saveEmbedCache(cache);
        }
      }

      const minSim = Number.isFinite(Number(opts.minSim)) ? Number(opts.minSim) : 0.35;
      for (const d of docs) {
        const entry = cache.items[d.rel];
        if (!entry || typeof entry.v !== 'string') continue;
        const sim = dotInt8(qVec, base64ToInt8(entry.v));
        if (sim >= minSim) vectorHits.push({ rel: d.rel, text: d.text, sim });
      }
      if (vectorHits.length > 0) {
        vectorHits.sort((a, b) => b.sim - a.sim || a.rel.localeCompare(b.rel));
        vectorHits = vectorHits.slice(0, 20);
        mode = 'hybrid';
      }
    }
  }

  // RRF 融合（hybrid 模式）或纯关键词模式（local-only）
  let top = [];
  if (mode === 'hybrid') {
    const kwPool = scoredAll.length ? scoredAll : scoredPartial;
    const byRel = new Map();
    const addRrf = (item, delta, tag) => {
      const cur = byRel.get(item.rel) || { rel: item.rel, text: item.text, rrf: 0, tags: new Set() };
      cur.rrf += delta;
      cur.tags.add(tag);
      byRel.set(item.rel, cur);
    };
    kwPool.forEach((item, idx) => {
      const fullBoost = scoredAll.length ? 0.02 : 0;
      addRrf(item, fullBoost + 1 / (RRF_K + idx + 1), 'kw');
    });
    vectorHits.forEach((item, idx) => {
      addRrf(item, 1 / (RRF_K + idx + 1), 'vec');
    });
    top = [...byRel.values()]
      .sort((a, b) => b.rrf - a.rrf || a.rel.localeCompare(b.rel))
      .slice(0, limit);
  } else {
    const pool = scoredAll.length ? scoredAll : scoredPartial;
    top = pool.slice(0, limit);
  }

  if (!top.length) {
    return `[notes] 读了 ${rels.length} 篇经验笔记，没搜到「${query}」（${mode}）。\n`
      + '换个说法（拆成 2~3 个关键词）再搜；确认笔记里没有，再 dnd_search 查书。';
  }

  const head = mode === 'hybrid'
    ? `[notes] 笔记库 ${rels.length} 篇语义+关键词混合检索命中（hybrid，按融合相关度取前 ${top.length}）：`
    : (scoredAll.length
        ? `[notes] 笔记库 ${rels.length} 篇里命中 ${scoredAll.length} 篇（local-only，按相关度取前 ${top.length}）：`
        : `[notes] 没有全词命中的；只匹配部分关键词的有 ${scoredPartial.length} 篇（local-only，按相关度取前 ${top.length}）：`);

  const blocks = top.map((x, i) => `── ${i + 1}. ${x.rel} ──\n${excerptAround(x.text, terms)}`).join('\n\n');
  return `${head}\n\n${blocks}\n\n（用 dnd_notes_read 看全文；读完仍不确定再去查书。解决了新问题记得用 dnd_notes_write 补一篇。）`;
}

/** dnd_notes_read —— 读一篇经验笔记的全文。 */
export function notesRead(args = {}) {
  const rel = normalizeNotePath(args.path ?? args.name ?? '');
  if (!rel) return '[bad input] 给个笔记 path（来自 dnd_notes_search / dnd_notes_list，可省 .md）';
  let text;
  try { text = readNoteText(rel); } catch {
    const stem = path.basename(rel, '.md').toLowerCase();
    const guesses = listNotePaths()
      .filter((p) => { const pl = p.toLowerCase(); return stem && (pl.includes(stem) || stem.includes(path.basename(pl, '.md'))); })
      .slice(0, 5);
    return `[notes] 没这篇：${rel}。${guesses.length ? '要找的可能是：\n- ' + guesses.join('\n- ') : '用 dnd_notes_list 看看有哪些篇名。'}`;
  }
  let body = text;
  if (body.length > MAX_READ_CHARS) body = body.slice(0, MAX_READ_CHARS) + '\n\n…（超长，已截断）';
  return `── ${rel} ──\n\n${body}`;
}

/** dnd_notes_write —— 把这次总结出的经验写成笔记（同名默认追加，append:false 才覆盖）。 */
export function notesWrite(args = {}) {
  const rel = normalizeNotePath(args.path ?? '');
  if (!rel) return '[bad input] 给个笔记 path：note/library 下的相对文件名，如 "规则-跳跃术.md"';
  const content = String(args.content ?? '').trim();
  if (content.length < 10) return '[bad input] 内容太短（至少 10 个字）——写结论 + 为什么 + 出处。';
  if (content.length > MAX_WRITE_CHARS) {
    return `[bad input] 内容 ${content.length} 字，超过 ${MAX_WRITE_CHARS} 字上限——一篇讲一件事，别整篇抄书。`;
  }
  let abs;
  try { abs = absOf(rel); } catch (e) { return `[bad input] ${e.message}`; }
  const existed = fs.existsSync(abs);
  try {
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    if (existed && args.append !== false) {
      const prev = fs.readFileSync(abs, 'utf8');
      fs.writeFileSync(abs, `${prev.trimEnd()}\n\n${content}\n`, 'utf8');
      return `[notes] 已追加到 ${rel}（原 ${prev.length} 字 → 现 ${prev.length + content.length} 字）`;
    }
    fs.writeFileSync(abs, `${content}\n`, 'utf8');
    return existed ? `[notes] 已覆盖 ${rel}（${content.length} 字）` : `[notes] 已新建 ${rel}（${content.length} 字）`;
  } catch (e) {
    return `[save failed] ${e instanceof Error ? e.message : String(e)}`;
  }
}

/** dnd_notes_list —— 列出经验笔记的篇名。 */
export function notesList(args = {}) {
  const prefix = String(args.prefix ?? '').trim().toLowerCase();
  let rels = listNotePaths();
  if (prefix) rels = rels.filter((r) => r.toLowerCase().includes(prefix));
  const rawLimit = Number(args.limit);
  const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(500, Math.floor(rawLimit))) : 200;
  if (!rels.length) return `[notes] ${prefix ? `没有前缀含「${prefix}」的笔记` : '笔记库是空的'}（目录 ${NOTES_LIBRARY_DIR}）。`;
  const shown = rels.slice(0, limit);
  const lines = shown.map((r) => {
    let h = '';
    try { h = headingOf(readNoteText(r)); } catch { /* ignore */ }
    return h ? `- ${r} — ${h}` : `- ${r}`;
  });
  return `[notes] 共 ${rels.length} 篇${rels.length > shown.length ? `，下面只列前 ${shown.length}` : ''}：\n${lines.join('\n')}`
    + `${rels.length > shown.length ? '\n（用 prefix 过滤，比如 dnd_notes_list({prefix:"规则-"})）' : ''}`;
}

/** 给 selftest 用：返回笔记库的统计数字。 */
export function notesStats() {
  const rels = listNotePaths();
  let bytes = 0;
  for (const r of rels) { try { bytes += fs.statSync(absOf(r)).size; } catch { /* ignore */ } }
  return { dir: NOTES_LIBRARY_DIR, count: rels.length, bytes };
}
