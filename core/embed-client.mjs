/**
 * 统一 Gemini Embedding 轻量客户端（零外部依赖，供 Cortico / Antigravity / DSH 共用）。
 *
 * 配置优先级（全部可选；未配置 API Key 时自动返回 null，由上层无缝退化到本地检索/模型自助处理）：
 *   1) 单次调用传入的 opts（apiKey / baseUrl / proxyUrl / model / dim）
 *   2) 运行时注入配置 setRuntimeEmbeddingConfig(...)（供 DSH 插件配置页动态写入）
 *   3) 环境变量 DND_GEMINI_API_KEY / DND_GEMINI_BASE_URL / DND_GEMINI_PROXY / DND_GEMINI_MODEL
 *   4) 插件目录下的 gemini-embedding.json / gemini-embedding.env
 *   5) Cortico 部署目录下的 deployments/providers/gemini/config.json & .env（若存在）
 */
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import tls from 'node:tls';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = path.join(HERE, '..');
const CORTICO_ROOT = path.join(HERE, '..', '..', '..', '..');

export const DEFAULT_EMBED_URL = 'https://generativelanguage.googleapis.com/v1beta/openai/embeddings';
export const DEFAULT_EMBED_MODEL = 'gemini-embedding-001';
export const DEFAULT_EMBED_DIM = 768;
const DEFAULT_TIMEOUT_MS = 5000;

let runtimeConfig = {
  apiKey: '',
  baseUrl: '',
  proxyUrl: '',
  model: '',
  dim: 0,
};

/** 供插件配置页（如 DSH Settings UI）动态注入/清空配置。 */
export function setRuntimeEmbeddingConfig(cfg = {}) {
  runtimeConfig = {
    apiKey: String(cfg?.apiKey ?? '').trim(),
    baseUrl: String(cfg?.baseUrl ?? '').trim(),
    proxyUrl: String(cfg?.proxyUrl ?? '').trim(),
    model: String(cfg?.model ?? '').trim(),
    dim: Number.isFinite(Number(cfg?.dim)) && Number(cfg?.dim) > 0 ? Math.floor(Number(cfg.dim)) : 0,
  };
  queryCache.clear();
}

export function normalizeEmbedUrl(raw) {
  const s = String(raw ?? '').trim().replace(/\/+$/, '');
  if (!s) return DEFAULT_EMBED_URL;
  if (/\/embeddings$/i.test(s)) return s;
  return `${s}/embeddings`;
}

function readJsonCfgFile() {
  const candidates = [
    process.env.DND_GEMINI_CFG || path.join(PLUGIN_ROOT, 'gemini-embedding.json'),
    path.join(CORTICO_ROOT, 'deployments', 'providers', 'gemini', 'config.json'),
  ];
  for (const p of candidates) {
    if (!p || !fs.existsSync(p)) continue;
    try {
      const raw = JSON.parse(fs.readFileSync(p, 'utf8'));
      if (raw && typeof raw === 'object') {
        const clean = (v) => {
          const s = String(v ?? '').trim();
          return /^env:/i.test(s) ? '' : s;
        };
        return {
          apiKey: clean(raw.apiKey),
          baseUrl: clean(raw.baseUrl ?? raw.embeddingBaseUrl),
          proxyUrl: clean(raw.proxyUrl ?? raw.proxy ?? raw?.options?.proxy),
          model: clean(raw.model),
          dim: Number(raw.dim) || 0,
        };
      }
    } catch { /* ignore */ }
  }
  return {};
}

function readEnvKeyFile() {
  const candidates = [
    process.env.DND_GEMINI_ENV || path.join(PLUGIN_ROOT, 'gemini-embedding.env'),
    path.join(CORTICO_ROOT, 'deployments', 'providers', 'gemini', '.env'),
  ];
  const out = {};
  for (const p of candidates) {
    if (!p || !fs.existsSync(p)) continue;
    try {
      let fallbackKey = '';
      const lines = fs.readFileSync(p, 'utf8').split(/\r?\n/);
      for (const line of lines) {
        const t = line.trim();
        if (!t || t.startsWith('#')) continue;
        const m = /^([A-Za-z0-9_]+)\s*=\s*(.+?)\s*$/.exec(t);
        if (!m) continue;
        const k = m[1];
        const v = m[2].replace(/^['"]|['"]$/g, '').trim();
        if (!v) continue;
        if ((k === 'GEMINI_API_KEY' || k === 'DND_GEMINI_API_KEY') && !out.apiKey) out.apiKey = v;
        else if (k === 'LUNA_API_KEY' && !fallbackKey) fallbackKey = v;
        else if ((k === 'DND_GEMINI_BASE_URL' || k === 'GEMINI_BASE_URL') && !out.baseUrl) out.baseUrl = v;
        else if ((k === 'DND_GEMINI_PROXY' || k === 'HTTPS_PROXY') && !out.proxyUrl) out.proxyUrl = v;
      }
      if (!out.apiKey && fallbackKey) out.apiKey = fallbackKey;
      if (out.apiKey || out.baseUrl || out.proxyUrl) break;
    } catch { /* ignore */ }
  }
  return out;
}

/** 解析当前生效的 Embedding 配置。 */
export function getEmbeddingConfig(opts = {}) {
  if (opts.disableEmbed) {
    return { enabled: false, apiKey: '', baseUrl: DEFAULT_EMBED_URL, proxyUrl: '', model: DEFAULT_EMBED_MODEL, dim: DEFAULT_EMBED_DIM };
  }
  const fileJson = readJsonCfgFile();
  const fileEnv = readEnvKeyFile();

  const apiKey = String(
    opts.apiKey !== undefined
      ? opts.apiKey
      : (runtimeConfig.apiKey || process.env.DND_GEMINI_API_KEY || fileJson.apiKey || fileEnv.apiKey || '')
  ).trim();

  const rawBase = String(
    opts.baseUrl !== undefined
      ? opts.baseUrl
      : (runtimeConfig.baseUrl || process.env.DND_GEMINI_BASE_URL || fileJson.baseUrl || fileEnv.baseUrl || '')
  ).trim();

  const proxyUrl = String(
    opts.proxyUrl !== undefined
      ? opts.proxyUrl
      : (runtimeConfig.proxyUrl || process.env.DND_GEMINI_PROXY || fileJson.proxyUrl || fileEnv.proxyUrl || '')
  ).trim();

  const model = String(
    opts.model || runtimeConfig.model || process.env.DND_GEMINI_MODEL || fileJson.model || DEFAULT_EMBED_MODEL
  ).trim();

  const dim = Number(opts.dim) || runtimeConfig.dim || Number(fileJson.dim) || DEFAULT_EMBED_DIM;

  return {
    enabled: Boolean(apiKey),
    apiKey,
    baseUrl: normalizeEmbedUrl(rawBase),
    proxyUrl,
    model,
    dim,
  };
}

function postJsonDirect(urlStr, bodyObj, headers, timeoutMs) {
  return new Promise((resolve, reject) => {
    const u = new URL(urlStr);
    const body = JSON.stringify(bodyObj);
    const mod = u.protocol === 'http:' ? http : https;
    const req = mod.request(
      {
        hostname: u.hostname,
        port: u.port || (u.protocol === 'http:' ? 80 : 443),
        path: `${u.pathname}${u.search}`,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(body),
          ...headers,
        },
        timeout: timeoutMs,
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          if ((res.statusCode || 0) >= 400) {
            reject(new Error(`HTTP ${res.statusCode}: ${text.slice(0, 160)}`));
            return;
          }
          try { resolve(JSON.parse(text)); } catch (e) { reject(e); }
        });
      },
    );
    req.on('timeout', () => req.destroy(new Error('Embed timeout')));
    req.on('error', reject);
    req.write(body);
    req.end();
  });
}

function postJsonViaProxy(urlStr, proxyUrl, bodyObj, headers, timeoutMs) {
  return new Promise((resolve, reject) => {
    const target = new URL(urlStr);
    const proxy = new URL(proxyUrl);
    const targetPort = Number(target.port || (target.protocol === 'http:' ? 80 : 443));
    let settled = false;
    const done = (fn, v) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn(v);
    };
    const timer = setTimeout(() => done(reject, new Error('Embed proxy timeout')), timeoutMs);

    const connReq = http.request({
      hostname: proxy.hostname,
      port: Number(proxy.port || 80),
      method: 'CONNECT',
      path: `${target.hostname}:${targetPort}`,
    });
    connReq.on('connect', (res, socket) => {
      if (res.statusCode !== 200) {
        socket.destroy();
        done(reject, new Error(`Proxy CONNECT ${res.statusCode}`));
        return;
      }
      const body = JSON.stringify(bodyObj);
      const transport = target.protocol === 'http:' ? socket : tls.connect({ socket, servername: target.hostname });
      const req = (target.protocol === 'http:' ? http : https).request(
        {
          hostname: target.hostname,
          port: targetPort,
          path: `${target.pathname}${target.search}`,
          method: 'POST',
          createConnection: () => transport,
          headers: {
            'Content-Type': 'application/json',
            'Content-Length': Buffer.byteLength(body),
            ...headers,
          },
        },
        (httpRes) => {
          const chunks = [];
          httpRes.on('data', (c) => chunks.push(c));
          httpRes.on('end', () => {
            const text = Buffer.concat(chunks).toString('utf8');
            if ((httpRes.statusCode || 0) >= 400) {
              done(reject, new Error(`HTTP ${httpRes.statusCode}: ${text.slice(0, 160)}`));
              return;
            }
            try { done(resolve, JSON.parse(text)); } catch (e) { done(reject, e); }
          });
        },
      );
      req.on('error', (e) => done(reject, e));
      req.write(body);
      req.end();
    });
    connReq.on('error', (e) => done(reject, e));
    connReq.end();
  });
}

export function l2Normalize(arr) {
  const out = new Float32Array(arr.length);
  let sumSq = 0;
  for (let i = 0; i < arr.length; i++) {
    const v = Number(arr[i]) || 0;
    out[i] = v;
    sumSq += v * v;
  }
  const norm = Math.sqrt(sumSq);
  if (norm > 0) {
    for (let i = 0; i < out.length; i++) out[i] /= norm;
  }
  return out;
}

export function quantizeInt8(normVec) {
  const buf = new Int8Array(normVec.length);
  for (let i = 0; i < normVec.length; i++) {
    buf[i] = Math.max(-127, Math.min(127, Math.round(normVec[i] * 127)));
  }
  return buf;
}

export function int8ToBase64(int8) {
  return Buffer.from(int8.buffer, int8.byteOffset, int8.byteLength).toString('base64');
}

export function base64ToInt8(b64) {
  const b = Buffer.from(b64, 'base64');
  return new Int8Array(b.buffer, b.byteOffset, b.byteLength);
}

export function dotInt8(normQuery, int8Doc) {
  const len = Math.min(normQuery.length, int8Doc.length);
  let sum = 0;
  for (let i = 0; i < len; i++) sum += normQuery[i] * int8Doc[i];
  return sum / 127;
}

/** 批量计算 L2 归一化向量；未配 Key 或请求异常时返回 null（不抛错）。 */
export async function embedTexts(texts, opts = {}) {
  const list = Array.isArray(texts) ? texts.map((t) => String(t ?? '').trim()).filter(Boolean) : [];
  if (!list.length) return null;

  if (typeof opts.embedFn === 'function') {
    try {
      const res = await opts.embedFn(list);
      if (!Array.isArray(res) || res.length !== list.length) return null;
      return res.map((v) => l2Normalize(v));
    } catch {
      return null;
    }
  }

  const cfg = getEmbeddingConfig(opts);
  if (!cfg.enabled) return null;

  const timeoutMs = Number(opts.timeoutMs) > 0 ? Number(opts.timeoutMs) : DEFAULT_TIMEOUT_MS;
  const payload = { model: cfg.model, input: list, dimensions: cfg.dim };
  const headers = { Authorization: `Bearer ${cfg.apiKey}` };

  try {
    const parsed = cfg.proxyUrl
      ? await postJsonViaProxy(cfg.baseUrl, cfg.proxyUrl, payload, headers, timeoutMs)
      : await postJsonDirect(cfg.baseUrl, payload, headers, timeoutMs);
    const data = Array.isArray(parsed?.data) ? parsed.data : [];
    if (data.length !== list.length) return null;
    data.sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
    return data.map((row) => l2Normalize(row.embedding || []));
  } catch {
    return null;
  }
}

const QUERY_CACHE_MAX = 128;
const queryCache = new Map();

/** 单条查询向量（带内存 LRU 缓存）；未配 Key 或异常返回 null。 */
export async function embedQueryCached(query, opts = {}) {
  const q = String(query ?? '').trim();
  if (!q) return null;
  const cfg = getEmbeddingConfig(opts);
  if (!cfg.enabled && typeof opts.embedFn !== 'function') return null;

  const key = `${cfg.baseUrl}|${cfg.model}|${cfg.dim}|${q}`;
  if (!opts.skipCache && typeof opts.embedFn !== 'function' && queryCache.has(key)) {
    const hit = queryCache.get(key);
    queryCache.delete(key);
    queryCache.set(key, hit);
    return hit;
  }

  const vecs = await embedTexts([q], opts);
  const vec = vecs && vecs[0] ? vecs[0] : null;
  if (vec && !opts.skipCache && typeof opts.embedFn !== 'function') {
    queryCache.set(key, vec);
    if (queryCache.size > QUERY_CACHE_MAX) {
      const oldest = queryCache.keys().next().value;
      if (oldest !== undefined) queryCache.delete(oldest);
    }
  }
  return vec;
}
