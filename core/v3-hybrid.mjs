// @ts-nocheck
/**
 * D&D 2024 v3 运行时三轨混合检索引擎（SQLite + FTS5 BM25 + Int8 向量余弦 + SQL 结构化筛选）。
 * 纯 .mjs，零第三方依赖（原生 node:sqlite + http CONNECT/tls）。
 */
import { existsSync, readFileSync, statSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import tls from 'node:tls';
import { fileURLToPath } from 'node:url';

import { FILTERABLE, renderFacets, renderFilterHits } from './v2-filter.mjs';
import { tidyTrail } from './v2-render.mjs';
import { splitBilingual } from './v2-search.mjs';
import { buildFtsQuery, dotInt8, normText, quantizeInt8 } from './v3-tokenize.mjs';
import { embedTexts, getEmbeddingConfig } from './embed-client.mjs';
import { ensureDataFile } from './ensure-data.mjs';

const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite');
const HERE = dirname(fileURLToPath(import.meta.url));
/** 插件根目录（core 的上一级）。所有数据文件都按相对路径找。 */
const PLUGIN_ROOT = join(HERE, '..');
const DEFAULT_DB_PATH = join(PLUGIN_ROOT, 'data', 'rules.sqlite');
// 可选：你自己的 Gemini Embedding 配置。不存在 = 不用向量轨（自动退化为本地两轨检索）。
const GEMINI_ENV_PATH = process.env.DND_GEMINI_ENV || join(PLUGIN_ROOT, 'gemini-embedding.env');
const GEMINI_CFG_PATH = process.env.DND_GEMINI_CFG || join(PLUGIN_ROOT, 'gemini-embedding.json');
const QUOTA_LOCKS_PATH = join(PLUGIN_ROOT, 'quota-locks.json');
const EMBED_URL = 'https://generativelanguage.googleapis.com/v1beta/openai/embeddings';
const EMBED_MODEL = 'gemini-embedding-001';
const EMBED_DIM = 768;
const EMBED_TIMEOUT_MS = 5000;
const LRU_MAX = 500;
const RRF_K = 60;
const CORE_BOOST = 0.008;

/** @type {Map<string, any>} */
const dbCache = new Map();
/** @type {Map<string, Float32Array>} */
const queryVecLru = new Map();

/** 清空缓存并关闭所有已打开的 SQLite 句柄（供测试与热重载使用）。 */
export function resetV3Cache() {
  for (const state of dbCache.values()) {
    try { state.db?.close(); } catch { /* ignore */ }
  }
  dbCache.clear();
  queryVecLru.clear();
}

function resolveDbPath(overridePath) {
  return overridePath || process.env.DND_V3_SQLITE || DEFAULT_DB_PATH;
}

function loadV3(overridePath) {
  const filePath = resolveDbPath(overridePath);
  ensureDataFile(filePath);
  if (!existsSync(filePath)) {
    const prev = dbCache.get(filePath);
    if (prev) {
      try { prev.db?.close(); } catch { /* ignore */ }
      dbCache.delete(filePath);
    }
    return null;
  }

  let mtimeMs = 0;
  try { mtimeMs = statSync(filePath).mtimeMs; } catch { return null; }

  const cached = dbCache.get(filePath);
  if (cached && cached.mtimeMs === mtimeMs) return cached;

  if (cached) {
    try { cached.db?.close(); } catch { /* ignore */ }
    dbCache.delete(filePath);
  }

  try {
    const db = new DatabaseSync(filePath, { readOnly: true });
    const state = {
      filePath,
      mtimeMs,
      db,
      vecsLoaded: false,
      dim: EMBED_DIM,
      ids: [],
      isCore: new Uint8Array(0),
      isBanned: new Uint8Array(0),
      scales: new Float32Array(0),
      vecs: new Int8Array(0),
    };
    dbCache.set(filePath, state);
    return state;
  } catch {
    return null;
  }
}

function ensureVectorsLoaded(state) {
  if (state.vecsLoaded) return state;
  state.vecsLoaded = true;

  try {
    const metaDim = state.db.prepare("SELECT value FROM meta WHERE key = 'embed_dim'").get();
    const parsedDim = Number(metaDim?.value);
    let dim = Number.isFinite(parsedDim) && parsedDim > 0 ? parsedDim : 0;

    const rows = state.db.prepare(`
      SELECT v.entry_id, v.scale, v.vec, e.is_core, e.is_banned
      FROM entry_vectors v
      JOIN entries e ON e.id = v.entry_id
      WHERE e.searchable = 1
    `).all();

    if (!rows.length) return state;
    if (!dim && rows[0]?.vec) dim = rows[0].vec.byteLength;
    if (!dim) return state;

    const n = rows.length;
    const ids = new Array(n);
    const isCore = new Uint8Array(n);
    const isBanned = new Uint8Array(n);
    const scales = new Float32Array(n);
    const vecs = new Int8Array(n * dim);

    let valid = 0;
    for (let i = 0; i < n; i += 1) {
      const r = rows[i];
      const buf = r.vec;
      if (!buf || buf.byteLength !== dim) continue;
      ids[valid] = String(r.entry_id);
      isCore[valid] = r.is_core ? 1 : 0;
      isBanned[valid] = r.is_banned ? 1 : 0;
      scales[valid] = Number(r.scale) || 0;
      const view = new Int8Array(buf.buffer, buf.byteOffset, dim);
      vecs.set(view, valid * dim);
      valid += 1;
    }

    state.dim = dim;
    state.ids = valid === n ? ids : ids.slice(0, valid);
    state.isCore = valid === n ? isCore : isCore.subarray(0, valid);
    state.isBanned = valid === n ? isBanned : isBanned.subarray(0, valid);
    state.scales = valid === n ? scales : scales.subarray(0, valid);
    state.vecs = valid === n ? vecs : vecs.subarray(0, valid * dim);
  } catch {
    // 向量加载失败时优雅退化为仅轨道 1 + 轨道 2
  }
  return state;
}

function readGeminiApiKey() {
  const direct = String(process.env.DND_GEMINI_API_KEY ?? '').trim();
  if (direct) return direct;
  if (!existsSync(GEMINI_ENV_PATH)) return '';
  try {
    const lines = readFileSync(GEMINI_ENV_PATH, 'utf8').split(/\r?\n/);
    let fallbackVal = '';
    for (const line of lines) {
      const t = line.trim();
      if (!t || t.startsWith('#')) continue;
      const eq = t.indexOf('=');
      if (eq < 0) continue;
      const key = t.slice(0, eq).trim();
      if (key !== 'GEMINI_API_KEY' && key !== 'LUNA_API_KEY') continue;
      let v = t.slice(eq + 1).trim();
      if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
        v = v.slice(1, -1);
      }
      if (key === 'GEMINI_API_KEY') return v;
      fallbackVal = v;
    }
    return fallbackVal;
  } catch {
    return '';
  }
}

function readGeminiProxy() {
  if (!existsSync(GEMINI_CFG_PATH)) return '';
  try {
    const cfg = JSON.parse(readFileSync(GEMINI_CFG_PATH, 'utf8'));
    return String(cfg?.options?.proxy ?? '').trim();
  } catch {
    return '';
  }
}

function isGeminiQuotaLocked(quotaLocksPath = QUOTA_LOCKS_PATH) {
  if (!quotaLocksPath || !existsSync(quotaLocksPath)) return false;
  try {
    const raw = JSON.parse(readFileSync(quotaLocksPath, 'utf8'));
    const gem = raw?.providers?.gemini;
    if (gem?.keepEmbedding === true) return false;
    return typeof gem?.lockedUntilMs === 'number' && gem.lockedUntilMs > Date.now();
  } catch {
    return false;
  }
}

function postJsonWithTimeout(targetUrl, bodyObj, headers, proxyUrl, timeoutMs) {
  const u = new URL(targetUrl);
  const payload = Buffer.from(JSON.stringify(bodyObj), 'utf8');
  const reqHeaders = {
    'Content-Type': 'application/json',
    'Content-Length': String(payload.length),
    ...headers,
  };

  if (!proxyUrl) {
    return new Promise((resolvePromise, rejectPromise) => {
      const req = https.request(
        {
          hostname: u.hostname,
          port: u.port ? Number(u.port) : 443,
          path: u.pathname + u.search,
          method: 'POST',
          headers: reqHeaders,
          timeout: timeoutMs,
        },
        (res) => {
          const chunks = [];
          res.on('data', (c) => chunks.push(c));
          res.on('end', () => resolvePromise({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }));
        },
      );
      req.on('timeout', () => req.destroy(new Error('Embed timeout')));
      req.on('error', rejectPromise);
      req.write(payload);
      req.end();
    });
  }

  const p = new URL(proxyUrl);
  const targetPort = u.port ? Number(u.port) : 443;
  return new Promise((resolvePromise, rejectPromise) => {
    let settled = false;
    const finish = (fn, val) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn(val);
    };
    const connectReq = http.request({
      host: p.hostname,
      port: p.port ? Number(p.port) : 80,
      method: 'CONNECT',
      path: `${u.hostname}:${targetPort}`,
    });
    let tlsSock = null;
    const timer = setTimeout(() => {
      connectReq.destroy();
      if (tlsSock) tlsSock.destroy();
      finish(rejectPromise, new Error('Embed proxy timeout'));
    }, timeoutMs);

    connectReq.on('connect', (res, socket) => {
      if (res.statusCode !== 200) {
        socket.destroy();
        finish(rejectPromise, new Error(`CONNECT HTTP ${res.statusCode}`));
        return;
      }
      tlsSock = tls.connect({ socket, servername: u.hostname });
      const req = https.request(
        {
          hostname: u.hostname,
          port: targetPort,
          path: u.pathname + u.search,
          method: 'POST',
          headers: reqHeaders,
          createConnection: () => tlsSock,
        },
        (httpRes) => {
          const chunks = [];
          httpRes.on('data', (c) => chunks.push(c));
          httpRes.on('end', () => finish(resolvePromise, {
            status: httpRes.statusCode ?? 0,
            body: Buffer.concat(chunks).toString('utf8'),
          }));
        },
      );
      req.on('error', (err) => finish(rejectPromise, err));
      req.write(payload);
      req.end();
    });
    connectReq.on('error', (err) => finish(rejectPromise, err));
    connectReq.end();
  });
}

function lruGet(key) {
  if (!queryVecLru.has(key)) return null;
  const val = queryVecLru.get(key);
  queryVecLru.delete(key);
  queryVecLru.set(key, val);
  return val;
}

function lruSet(key, val) {
  if (queryVecLru.has(key)) queryVecLru.delete(key);
  queryVecLru.set(key, val);
  if (queryVecLru.size > LRU_MAX) {
    const oldest = queryVecLru.keys().next().value;
    queryVecLru.delete(oldest);
  }
}

async function embedQueryNorm(query, dim, opts = {}) {
  if (opts.disableEmbed) return null;
  if (isGeminiQuotaLocked(opts.quotaLocksPath)) return null;

  const cacheKey = `${dim}|${normText(query)}`;
  if (!opts.skipCache && !opts.embedFn) {
    const hit = lruGet(cacheKey);
    if (hit) return hit;
  }

  const timeoutMs = Number(opts.embedTimeoutMs) > 0 ? Number(opts.embedTimeoutMs) : EMBED_TIMEOUT_MS;

  try {
    let rawVec;
    if (typeof opts.embedFn === 'function') {
      let timer;
      const timeoutPromise = new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('Embed timeout')), timeoutMs);
      });
      try {
        const res = await Promise.race([Promise.resolve(opts.embedFn([query])), timeoutPromise]);
        rawVec = Array.isArray(res) && Array.isArray(res[0]) || (res?.[0] instanceof Float32Array) ? res[0] : res;
      } finally {
        clearTimeout(timer);
      }
    } else {
      const cfg = getEmbeddingConfig({
        ...(opts.apiKey !== undefined ? { apiKey: opts.apiKey } : {}),
        ...(opts.baseUrl !== undefined ? { baseUrl: opts.baseUrl } : {}),
        ...(opts.proxyUrl !== undefined ? { proxyUrl: opts.proxyUrl } : {}),
        dim,
      });
      if (!cfg.enabled) return null;
      const vecs = await embedTexts([query], {
        apiKey: cfg.apiKey,
        baseUrl: cfg.baseUrl,
        proxyUrl: cfg.proxyUrl,
        model: cfg.model,
        dim,
        timeoutMs,
      });
      rawVec = vecs?.[0];
    }

    if (!rawVec || rawVec.length !== dim) return null;
    const { normVec } = quantizeInt8(rawVec);
    if (!opts.skipCache && !opts.embedFn) lruSet(cacheKey, normVec);
    return normVec;
  } catch {
    return null;
  }
}

function hydrateEntry(row) {
  let fields = {};
  let children = [];
  try { fields = row.fields_json ? JSON.parse(row.fields_json) : {}; } catch { fields = {}; }
  try { children = row.children_json ? JSON.parse(row.children_json) : []; } catch { children = []; }
  return {
    id: String(row.id),
    titleCn: String(row.title_cn ?? ''),
    titleEn: String(row.title_en ?? ''),
    kind: String(row.kind ?? ''),
    book: String(row.book ?? ''),
    isCore: Boolean(row.is_core),
    isBanned: Boolean(row.is_banned),
    page: String(row.page ?? ''),
    sourceLine: String(row.source_line ?? ''),
    parentId: String(row.parent_id ?? ''),
    body: String(row.body ?? ''),
    fields,
    children,
    embeddedIn: String(row.embedded_in ?? ''),
  };
}

/**
 * 三轨混合检索（轨道1精确/标题 + 轨道2 FTS5 BM25 + 轨道3 Int8 向量余弦，RRF 融合）。
 * @param {string} query
 * @param {object} [opts]
 */
export async function hybridSearchV3(query, opts = {}) {
  const t0 = Date.now();
  const state = loadV3(opts.dbPath);
  if (!state) {
    return { available: false, mode: 'local-only', hits: [], elapsedMs: Date.now() - t0, embedMs: 0 };
  }

  const q = String(query ?? '').trim();
  if (!q) {
    return { available: true, mode: 'local-only', hits: [], elapsedMs: Date.now() - t0, embedMs: 0 };
  }

  const audience = opts.audience ?? 'agent';
  const filterBanned = audience === 'agent';
  const limit = Math.max(1, Math.min(30, Number(opts.limit) || 12));
  const bannedClause = filterBanned ? 'AND is_banned = 0' : '';
  const bannedClauseAlias = filterBanned ? 'AND e.is_banned = 0' : '';

  const scores = new Map();
  const tracksById = new Map();
  const addScore = (id, delta, track) => {
    scores.set(id, (scores.get(id) ?? 0) + delta);
    let set = tracksById.get(id);
    if (!set) { set = new Set(); tracksById.set(id, set); }
    set.add(track);
  };

  // ── 轨道 1：精确标题 / 英文名 / 中英混排 splitBilingual ──
  const qNorm = normText(q);
  const exactIds = new Set();
  const exactRows = state.db.prepare(`
    SELECT id FROM entries
    WHERE searchable = 1 ${bannedClause}
      AND (title_cn_norm = ? OR title_en_norm = ?)
    ORDER BY is_core DESC, length(title_cn) ASC
    LIMIT 30
  `).all(qNorm, qNorm);

  exactRows.forEach((r, idx) => {
    const id = String(r.id);
    exactIds.add(id);
    addScore(id, 0.05 + 1.5 / (RRF_K + idx + 1), 'exact');
  });

  const bi = splitBilingual(q);
  if (bi) {
    const cnNorm = normText(bi.cn);
    if (cnNorm) {
      const cnExact = state.db.prepare(`
        SELECT id FROM entries
        WHERE searchable = 1 ${bannedClause} AND title_cn_norm = ?
        ORDER BY is_core DESC LIMIT 20
      `).all(cnNorm);
      cnExact.forEach((r, idx) => {
        const id = String(r.id);
        if (!exactIds.has(id)) {
          exactIds.add(id);
          addScore(id, 0.045 + 1.3 / (RRF_K + idx + 1), 'exact');
        }
      });
    }
    for (const enWord of bi.en) {
      const enNorm = normText(enWord);
      if (!enNorm) continue;
      const enExact = state.db.prepare(`
        SELECT id FROM entries
        WHERE searchable = 1 ${bannedClause}
          AND (title_en_norm = ? OR (length(?) >= 4 AND title_en_norm LIKE ?))
        ORDER BY (title_en_norm = ?) DESC, is_core DESC, length(title_en_norm) ASC
        LIMIT 20
      `).all(enNorm, enNorm, `%${enNorm}%`, enNorm);
      enExact.forEach((r, idx) => {
        const id = String(r.id);
        if (!exactIds.has(id)) {
          exactIds.add(id);
          addScore(id, 0.05 + 1.5 / (RRF_K + idx + 1), 'bilingual');
        }
      });
    }
  }

  // 包含命中
  if (qNorm.length >= 2) {
    const likePattern = `%${qNorm}%`;
    const containRows = state.db.prepare(`
      SELECT id FROM entries
      WHERE searchable = 1 ${bannedClause}
        AND (title_cn_norm LIKE ? OR (length(?) >= 3 AND title_en_norm LIKE ?))
      ORDER BY is_core DESC, length(title_cn) ASC
      LIMIT 35
    `).all(likePattern, qNorm, likePattern);
    containRows.forEach((r, idx) => {
      const id = String(r.id);
      if (!exactIds.has(id)) {
        addScore(id, 1.0 / (RRF_K + idx + 1), 'title');
      }
    });
  }

  // ── 轨道 2：FTS5 BM25 ──
  const ftsQuery = buildFtsQuery(q);
  if (ftsQuery) {
    try {
      const ftsRows = state.db.prepare(`
        SELECT f.entry_id AS id, bm25(entries_fts, 0.0, 4.0, 1.0) AS bm
        FROM entries_fts f
        JOIN entries e ON e.id = f.entry_id
        WHERE entries_fts MATCH ? AND e.searchable = 1 ${bannedClauseAlias}
        ORDER BY bm ASC
        LIMIT 35
      `).all(ftsQuery);
      ftsRows.forEach((r, idx) => {
        addScore(String(r.id), 1.0 / (RRF_K + idx + 1), 'fts');
      });
    } catch {
      // FTS 异常时忽略本轨道，不影响其他轨道
    }
  }

  // ── 轨道 3：Int8 向量余弦 ──
  let mode = 'local-only';
  let embedMs = 0;
  ensureVectorsLoaded(state);
  if (state.ids.length > 0 && !opts.disableEmbed) {
    const et0 = Date.now();
    const qVec = await embedQueryNorm(q, state.dim, opts);
    embedMs = Date.now() - et0;
    if (qVec) {
      mode = 'hybrid';
      const n = state.ids.length;
      const dim = state.dim;
      const vecs = state.vecs;
      const scales = state.scales;
      const isBanned = state.isBanned;
      const top = [];
      let minScore = -Infinity;
      let minIdx = -1;

      for (let i = 0; i < n; i += 1) {
        if (filterBanned && isBanned[i]) continue;
        const sc = dotInt8(qVec, vecs, i * dim, dim, scales[i]);
        // 过滤明显不相关的低余弦噪音，避免其仅凭排名挤占 RRF 分数
        if (sc < 0.3) continue;
        if (top.length < 35) {
          top.push({ id: state.ids[i], score: sc });
          if (top.length === 35) {
            minScore = top[0].score;
            minIdx = 0;
            for (let k = 1; k < 35; k += 1) {
              if (top[k].score < minScore) { minScore = top[k].score; minIdx = k; }
            }
          }
        } else if (sc > minScore) {
          top[minIdx] = { id: state.ids[i], score: sc };
          minScore = top[0].score;
          minIdx = 0;
          for (let k = 1; k < 35; k += 1) {
            if (top[k].score < minScore) { minScore = top[k].score; minIdx = k; }
          }
        }
      }
      top.sort((a, b) => b.score - a.score);
      top.forEach((item, idx) => {
        addScore(item.id, 1.0 / (RRF_K + idx + 1), 'vector');
      });
    }
  }

  if (!scores.size) {
    return { available: true, mode, hits: [], elapsedMs: Date.now() - t0, embedMs };
  }

  const candIds = [...scores.keys()];
  const placeholders = candIds.map(() => '?').join(',');
  const candRows = state.db.prepare(`
    SELECT * FROM entries WHERE id IN (${placeholders})
  `).all(...candIds);

  const hydrated = [];
  for (const row of candRows) {
    if (filterBanned && row.is_banned) continue;
    const e = hydrateEntry(row);
    const baseScore = scores.get(e.id) ?? 0;
    const totalScore = baseScore + (e.isCore ? CORE_BOOST : 0);
    hydrated.push({
      ...e,
      score: totalScore,
      tracks: [...(tracksById.get(e.id) ?? [])],
    });
  }

  // 按 book|kind|titleCn|sourceLine|page 去重，保留高分/更长正文
  const dedupMap = new Map();
  for (const h of hydrated) {
    const key = `${h.book}|${h.kind}|${normText(h.titleCn)}|${h.sourceLine}|${h.page}`;
    const prev = dedupMap.get(key);
    if (!prev || h.score > prev.score || (h.score === prev.score && h.body.length > prev.body.length)) {
      dedupMap.set(key, h);
    }
  }

  const finalHits = [...dedupMap.values()]
    .sort((a, b) => b.score - a.score || Number(b.isCore) - Number(a.isCore) || a.titleCn.length - b.titleCn.length)
    .slice(0, limit);

  return {
    available: true,
    mode,
    hits: finalHits,
    elapsedMs: Date.now() - t0,
    embedMs,
  };
}

const NAV_FIELDS = new Set(['属于', '所属', '父条目', '上级', '类型', '职业', '子职', '类别', '主题']);

function formatEntryFields(fields) {
  if (!fields || typeof fields !== 'object') return '';
  const parts = [];
  for (const [k, v] of Object.entries(fields)) {
    if (NAV_FIELDS.has(k) || v === undefined || v === null || v === '') continue;
    if (Array.isArray(v)) {
      if (v.length) parts.push(`${k}：${v.join('、')}`);
    } else if (typeof v === 'object') {
      const sub = Object.entries(v).map(([sk, sv]) => `${sk}${sv}`).join(' ');
      if (sub) parts.push(`${k}：${sub}`);
    } else {
      parts.push(`${k}：${v}`);
    }
  }
  return parts.join(' ｜ ');
}

/**
 * 渲染混合检索结果：前 5 条完整正文 + 关键字段 + 出处，#6~#12 标题 + 出处 + 简短摘要。
 * @param {object} res
 * @param {object} [opts]
 */
export function renderHybridSearchResult(res, opts = {}) {
  if (!res?.available) return '';
  const bodies = Math.max(0, Math.min(12, opts.bodies !== undefined ? Number(opts.bodies) : 5));
  const maxChars = Math.max(1000, Number(opts.maxChars) || 10_000);
  const query = String(opts.query ?? '').trim();
  const hits = Array.isArray(res.hits) ? res.hits : [];

  if (!hits.length) {
    return `🔎 未找到与「${query || '查询'}」相关的条目。`;
  }

  const lines = [];
  const head = query
    ? `🔎 检索「${query}」共命中 ${hits.length} 条（${res.mode}）：`
    : `🔎 共命中 ${hits.length} 条（${res.mode}）：`;
  lines.push(head);
  let used = head.length;

  const fullCount = Math.min(bodies, hits.length);
  const seenIds = opts.seenIds instanceof Set ? opts.seenIds : null;
  const writeMemory = opts.memory instanceof Map ? opts.memory : null;
  const checkMemory = writeMemory && !opts.repeat ? writeMemory : null;

  for (let i = 0; i < fullCount; i += 1) {
    const h = hits[i];
    const title = h.titleEn ? `${h.titleCn} (${h.titleEn})` : h.titleCn;
    const trail = tidyTrail(h.sourceLine || h.book);
    let block;
    if (seenIds?.has(h.id)) {
      block = `\n${i + 1}. 【${h.kind || '条目'}】${title} — 同批前词已给出正文（${trail}）`;
    } else if (checkMemory?.has(h.id)) {
      block = `\n${i + 1}. 【${h.kind || '条目'}】${title} — 已读过：${h.titleCn}（需重看传 repeat:true）`;
    } else {
      const fieldLine = formatEntryFields(h.fields);
      const blockParts = [
        `\n${i + 1}. 【${h.kind || '条目'}】${title}`,
        `   出处：${trail}`,
      ];
      if (fieldLine) blockParts.push(`   字段：${fieldLine}`);
      if (h.body) blockParts.push(h.body.trim());
      block = blockParts.join('\n');
      seenIds?.add(h.id);
      writeMemory?.set(h.id, h.titleCn || h.id);
    }
    if (used + block.length > maxChars) {
      const remain = maxChars - used - 24;
      if (remain > 80) {
        lines.push(`${block.slice(0, remain)}…（已截断）`);
        used = maxChars;
      }
      break;
    }
    lines.push(block);
    used += block.length;
  }

  const tailHits = hits.slice(fullCount, 12);
  if (tailHits.length && used < maxChars - 60) {
    lines.push('\n── 其余相关候选 ──');
    for (let j = 0; j < tailHits.length; j += 1) {
      const h = tailHits[j];
      const idx = fullCount + j + 1;
      const title = h.titleEn ? `${h.titleCn} (${h.titleEn})` : h.titleCn;
      const trail = tidyTrail(h.sourceLine || h.book);
      const snippet = String(h.body ?? '').replace(/\s+/g, ' ').trim().slice(0, 90);
      const line = `${idx}. 【${h.kind || '条目'}】${title} — ${trail}${snippet ? `\n   ${snippet}…` : ''}`;
      if (used + line.length > maxChars) break;
      lines.push(line);
      used += line.length;
    }
  }

  return lines.join('\n');
}

const FIELD_TO_COL = {
  生物类型: 'creature_type',
  体型: 'size',
  阵营: 'alignment',
  CR: 'cr',
  AC: 'ac',
  抗性: 'resist',
  免疫: 'immune',
  易伤: 'vulnerable',
  感官: 'senses',
  技能: 'skills',
  语言: 'languages',
  装备: 'gear',
  环阶: 'spell_level',
  学派: 'spell_school',
  职业: 'spell_classes',
  有豁免: 'spell_save',
  稀有度: 'item_rarity',
  需同调: 'item_attune',
  品类: 'item_category',
  类别: 'item_category',
};

function parseCrNum(raw) {
  const t = String(raw ?? '').trim();
  if (!t) return null;
  const m = /^(\d+)\s*\/\s*(\d+)$/.exec(t);
  if (m) return Number(m[1]) / Number(m[2]);
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}

function buildSqlFacets(db, kindFilter) {
  const kinds = kindFilter ? [kindFilter] : Object.keys(FILTERABLE);
  const out = {};
  for (const kind of kinds) {
    const fields = FILTERABLE[kind];
    if (!fields) continue;
    const fieldMap = {};
    for (const f of fields) {
      const col = FIELD_TO_COL[f];
      if (!col) continue;
      const rows = db.prepare(`
        SELECT DISTINCT ${col} AS v FROM entries
        WHERE searchable = 1 AND is_banned = 0 AND kind = ? AND ${col} IS NOT NULL AND ${col} != ''
        ORDER BY v ASC
        LIMIT 100
      `).all(kind);
      const vals = [];
      const seen = new Set();
      for (const r of rows) {
        const s = String(r.v ?? '').trim();
        if (!s) continue;
        if (f === '职业') {
          for (const part of s.split(',')) {
            const p = part.trim();
            if (p && !seen.has(p)) { seen.add(p); vals.push(p); }
          }
        } else if (!seen.has(s)) {
          seen.add(s);
          vals.push(s);
        }
      }
      if (vals.length) fieldMap[f] = vals.sort();
    }
    if (Object.keys(fieldMap).length) out[kind] = fieldMap;
  }
  return out;
}

const MULTIPLE_RARITIES = new Set(['多种稀有度', '多种珍稀度']);
const EXACT_FILTER_FIELDS = new Set(['有豁免', '稀有度', '需同调', '环阶']);
const VARIANT_RARITY = /^[^\r\n]*(?:\r?\n[ \t]*)?[（(](普通|非普通|珍稀|极珍稀|传说|神器)[）)][。.]?[ \t]*(?:\r?\n|$)/;

/** @param {string} raw @param {string} want */
function matchSizeValue(raw, want) {
  const s = String(raw ?? '').trim();
  const w = String(want ?? '').trim();
  if (!s || !w) return false;
  const esc = w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?:^|或)${esc}(?:$|或|（|\\()`).test(s);
}

/**
 * 直接查询 SQLite `entries` 与 `entry_tags` 做结构化筛选。
 * 输出格式兼容 `renderFilterHits` / `renderFacets`；SQLite 不存在时返回 `null`。
 * @param {object} spec
 * @param {object} [opts]
 * @returns {string | null}
 */
export function sqlFilterV3(spec, opts = {}) {
  const state = loadV3(opts.dbPath);
  if (!state) return null;

  const q = spec && typeof spec === 'object' ? spec : {};
  const kind = String(q.kind ?? '').trim();

  if (q.facets === true) {
    const facets = buildSqlFacets(state.db, kind);
    return renderFacets(facets, kind);
  }

  if (!kind) return '📋 请指定条目类型（kind），例如 怪物 / 法术 / 魔法物品。';

  const max = Math.max(1, Math.min(500, Number(q.max) || 200));
  const conds = Array.isArray(q.all) && q.all.length
    ? q.all.map((c) => ({ field: String(c?.field ?? '').trim(), value: String(c?.value ?? '').trim() }))
    : (q.field ? [{ field: String(q.field).trim(), value: String(q.value ?? '').trim() }] : []);

  const hasTag = Boolean(q.tag && q.tag.parent);
  const rarityConds = conds.filter((c) => c.field === '稀有度' && c.value);
  const where = ['e.searchable = 1', 'e.is_banned = 0', 'e.kind = ?'];
  const params = [kind];
  const jsConds = [];

  for (const c of conds) {
    if (!c.field) continue;
    const col = FIELD_TO_COL[c.field];
    if (!col || (hasTag && kind === '魔法物品' && c.field === '稀有度')) {
      jsConds.push(c);
      continue;
    }
    if (c.field === 'CR') {
      const crVal = parseCrNum(c.value);
      if (crVal === null) return renderFilterHits([], { ...q, kind });
      where.push('e.cr = ?');
      params.push(crVal);
    } else if (EXACT_FILTER_FIELDS.has(c.field)) {
      where.push(`e.${col} = ?`);
      params.push(c.value);
    } else if (c.field === '体型') {
      where.push(`e.${col} LIKE ?`);
      params.push(`%${c.value}%`);
      jsConds.push(c);
    } else {
      where.push(`e.${col} LIKE ?`);
      params.push(`%${c.value}%`);
    }
  }

  if (q.crMin !== undefined && q.crMin !== null && q.crMin !== '') {
    const crMinVal = parseCrNum(q.crMin);
    if (crMinVal === null) return renderFilterHits([], { ...q, kind });
    where.push('e.cr IS NOT NULL AND e.cr >= ?');
    params.push(crMinVal);
  }
  if (q.crMax !== undefined && q.crMax !== null && q.crMax !== '') {
    const crMaxVal = parseCrNum(q.crMax);
    if (crMaxVal === null) return renderFilterHits([], { ...q, kind });
    where.push('e.cr IS NOT NULL AND e.cr <= ?');
    params.push(crMaxVal);
  }
  if (q.nameLike) {
    where.push('e.title_cn LIKE ?');
    params.push(`%${String(q.nameLike).trim()}%`);
  }

  let tagParent = '';
  let tagChild = '';
  if (hasTag) {
    tagParent = String(q.tag.parent).trim();
    tagChild = String(q.tag.child ?? '').trim();
    const childMatchSql = tagChild ? 't.parent = ? AND t.child = ?' : 't.parent = ?';
    const childSubMatchSql = tagChild ? 'tc.parent = ? AND tc.child = ?' : 'tc.parent = ?';
    const tagArgs = tagChild ? [tagParent, tagChild] : [tagParent];

    if (kind === '魔法物品') {
      // 魔法物品（如艾恩石/魔像皮甲）の効果 tag 可能打在子条目（kind=魔法物品规则）上，需同时纳归父条目
      where.push(`(
        EXISTS (SELECT 1 FROM entry_tags t WHERE t.entry_id = e.id AND ${childMatchSql})
        OR EXISTS (
          SELECT 1 FROM entries c
          JOIN entry_tags tc ON tc.entry_id = c.id
          WHERE c.parent_id = e.id AND c.searchable = 1 AND c.is_banned = 0
            AND (c.kind = '魔法物品' OR c.kind = '魔法物品规则')
            AND ${childSubMatchSql}
        )
      )`);
      params.push(...tagArgs, ...tagArgs);
    } else {
      where.push(`EXISTS (SELECT 1 FROM entry_tags t WHERE t.entry_id = e.id AND ${childMatchSql})`);
      params.push(...tagArgs);
    }
  }

  const orderBy = kind === '怪物'
    ? 'ORDER BY (e.cr IS NULL) ASC, e.cr ASC, e.is_core DESC, e.title_cn ASC'
    : 'ORDER BY e.is_core DESC, e.title_cn ASC';

  const sql = `SELECT e.* FROM entries e WHERE ${where.join(' AND ')} ${orderBy}`;
  const rawRows = state.db.prepare(sql).all(...params);

  const checkDirectTag = hasTag && kind === '魔法物品'
    ? state.db.prepare(
      tagChild
        ? 'SELECT 1 AS hit FROM entry_tags WHERE entry_id = ? AND parent = ? AND child = ? LIMIT 1'
        : 'SELECT 1 AS hit FROM entry_tags WHERE entry_id = ? AND parent = ? LIMIT 1',
    )
    : null;
  const queryTagChildren = hasTag && kind === '魔法物品'
    ? state.db.prepare(
      tagChild
        ? `SELECT c.* FROM entries c
           JOIN entry_tags tc ON tc.entry_id = c.id
           WHERE c.parent_id = ? AND c.searchable = 1 AND c.is_banned = 0
             AND (c.kind = '魔法物品' OR c.kind = '魔法物品规则')
             AND tc.parent = ? AND tc.child = ?
           ORDER BY c.rowid ASC`
        : `SELECT c.* FROM entries c
           JOIN entry_tags tc ON tc.entry_id = c.id
           WHERE c.parent_id = ? AND c.searchable = 1 AND c.is_banned = 0
             AND (c.kind = '魔法物品' OR c.kind = '魔法物品规则')
             AND tc.parent = ?
           ORDER BY c.rowid ASC`,
    )
    : null;

  // 同书同名真条目优先，内嵌生物去重
  const seenReal = new Set();
  for (const r of rawRows) {
    if (!r.embedded_in) seenReal.add(`${r.book}|${r.title_cn_norm}`);
  }

  const matched = [];
  for (const r of rawRows) {
    if (r.embedded_in && seenReal.has(`${r.book}|${r.title_cn_norm}`)) continue;
    const entry = hydrateEntry(r);

    let childTitles;
    if (hasTag && kind === '魔法物品') {
      const directHit = Boolean(tagChild
        ? checkDirectTag.get(entry.id, tagParent, tagChild)
        : checkDirectTag.get(entry.id, tagParent));
      const subRows = tagChild
        ? queryTagChildren.all(entry.id, tagParent, tagChild)
        : queryTagChildren.all(entry.id, tagParent);
      const titlesSet = new Set();
      let promotedToParent = false;
      const parentRarity = String(entry.fields?.['稀有度'] ?? '');
      const listedNames = new Set(
        (entry.children ?? []).map((ch) => (typeof ch === 'string' ? ch : ch?.titleCn)).filter(Boolean),
      );

      for (const sr of subRows) {
        const sub = hydrateEntry(sr);
        if (sub.book === '荒洲探险家指南' && sub.titleCn === '动作' &&
            sub.fields?.['属于'] === '野性守护者的毛皮' && sub.body.includes('守护狼发动两次攻击')) {
          continue;
        }
        const hasOwnItemFields = sub.fields?.['品类'] && sub.fields?.['稀有度'];
        if (hasOwnItemFields || !parentRarity || sub.book !== entry.book || sub.page !== entry.page) continue;
        const listed = listedNames.has(sub.titleCn);
        if (!listed && sub.fields?.['属于'] !== entry.titleCn) continue;

        if (listed && MULTIPLE_RARITIES.has(parentRarity)) {
          const variantRarity = String(sub.fields?.['稀有度'] ?? '') || sub.body.trimStart().match(VARIANT_RARITY)?.[1];
          if (variantRarity) {
            if (rarityConds.length && !rarityConds.every((c) => c.value === variantRarity)) continue;
            titlesSet.add(sub.titleCn);
            continue;
          }
        }
        promotedToParent = true;
      }
      if (!directHit && !promotedToParent && !titlesSet.size) continue;
      if (titlesSet.size) childTitles = [...titlesSet];
    }

    if (jsConds.length) {
      let ok = true;
      for (const c of jsConds) {
        if (hasTag && kind === '魔法物品' && c.field === '稀有度' && MULTIPLE_RARITIES.has(String(entry.fields?.['稀有度'] ?? ''))) {
          if (childTitles || String(entry.fields?.['稀有度'] ?? '') === c.value) continue;
          ok = false;
          break;
        }
        const val = entry.fields?.[c.field];
        if (c.field === '体型') {
          if (!matchSizeValue(String(val ?? ''), c.value)) { ok = false; break; }
        } else if (EXACT_FILTER_FIELDS.has(c.field)) {
          if (String(val ?? '').trim() !== c.value) { ok = false; break; }
        } else if (Array.isArray(val)) {
          if (!val.some((x) => String(x ?? '').includes(c.value))) { ok = false; break; }
        } else if (!String(val ?? '').includes(c.value)) {
          ok = false;
          break;
        }
      }
      if (!ok) continue;
    }
    matched.push({ entry, why: '', ...(childTitles ? { childTitles } : {}) });
  }

  if (!matched.length && !q.tag) {
    const facets = buildSqlFacets(state.db, kind);
    return [
      `📋 没有匹配的条目（${kind}${q.field ? ' · ' + q.field + '=' + q.value : ''}）。`,
      '',
      renderFacets(facets, kind),
    ].join('\n');
  }

  const sliced = matched.slice(0, max);
  Object.defineProperty(sliced, '__truncated', { value: matched.length > max, enumerable: false });
  Object.defineProperty(sliced, '__total', { value: matched.length, enumerable: false });
  return renderFilterHits(sliced, { ...q, kind });
}

/**
 * 统一批量检索与筛选入口（主会话 `setDndBatchRunner` 与子代理 `search_rules` 共用）。
 * SQLite 不存在或发生任何异常时返回 `null`，由调用方无缝降级到 `runV2Batch`。
 * @param {object} [o]
 * @returns {Promise<string | null>}
 */
export async function runV3Batch(o = {}) {
  try {
    const opts = o && typeof o === 'object' ? o : {};

    if (opts.filter && typeof opts.filter === 'object' && !Array.isArray(opts.filter)) {
      const fq = opts.filter;
      if (fq.tag !== undefined) {
        if (typeof fq.tag?.parent !== 'string' || !fq.tag.parent.trim() || typeof fq.tag?.child !== 'string' || !fq.tag.child.trim()) {
          return '[bad input] filter.tag 需要非空字符串 parent 和 child';
        }
      }
      return sqlFilterV3(fq, { dbPath: opts.dbPath });
    }

    if (!loadV3(opts.dbPath)) return null;

    const list = [];
    const seen = new Set();
    const pushTerm = (raw) => {
      const t = String(raw ?? '').trim();
      if (!t) return;
      const k = t.toLowerCase();
      if (seen.has(k)) return;
      seen.add(k);
      list.push(t);
    };
    if (typeof opts.query === 'string') pushTerm(opts.query);
    if (Array.isArray(opts.terms)) {
      for (const item of opts.terms) pushTerm(item);
    }
    const terms = list.slice(0, 8);
    if (!terms.length) return '';

    const rawBodies = Number(opts.bodies);
    const bodies = opts.bodies !== undefined && Number.isFinite(rawBodies)
      ? Math.max(0, Math.min(10, Math.floor(rawBodies)))
      : 5;
    const maxTotal = Math.max(2000, Number(opts.maxChars) || 12_000);
    const audience = opts.audience ?? 'agent';

    const results = await Promise.all(
      terms.map((term) => hybridSearchV3(term, {
        audience,
        dbPath: opts.dbPath,
        embedFn: opts.embedFn,
        disableEmbed: opts.disableEmbed,
        embedTimeoutMs: opts.embedTimeoutMs,
      })),
    );

    if (results.some((r) => !r?.available)) return null;

    const perBudget = Math.max(2000, Math.floor(maxTotal / terms.length));
    const seenIds = new Set();
    const sections = results.map((res, idx) => renderHybridSearchResult(res, {
      bodies,
      maxChars: perBudget,
      query: terms[idx],
      seenIds,
      memory: opts.memory,
      repeat: Boolean(opts.repeat),
    }));

    const joined = sections.filter(Boolean).join('\n\n');
    return joined.length > maxTotal ? `${joined.slice(0, maxTotal - 16)}\n…（总长已截断）` : joined;
  } catch {
    return null;
  }
}
