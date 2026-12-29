// @ts-nocheck
/**
 * D&D v3 共享分词与 Int8 量化模块（零第三方依赖）。
 */

const TOKEN_SEGMENT_RE = /[a-z0-9]+|[\u4e00-\u9fa5]+/gi;

/**
 * 文本归一化：NFKC + 去空白 + 小写。
 * @param {unknown} s
 * @returns {string}
 */
export function normText(s) {
  return String(s ?? '').normalize('NFKC').replace(/\s+/g, '').toLowerCase();
}

/**
 * 将文本切分为空格分隔的 token 串供 SQLite FTS5 `unicode61` 索引：
 * - 英文/数字按词小写保留
 * - 中文连续串同时产出 2-gram 与单字
 * - 去除纯标点，长文本截取前 4000 字符
 * @param {unknown} text
 * @returns {string}
 */
export function tokenizeForFts(text) {
  const s = String(text ?? '').normalize('NFKC').slice(0, 4000);
  if (!s) return '';
  const tokens = [];
  let m;
  TOKEN_SEGMENT_RE.lastIndex = 0;
  while ((m = TOKEN_SEGMENT_RE.exec(s)) !== null) {
    const seg = m[0];
    if (/^[a-z0-9]+$/i.test(seg)) {
      tokens.push(seg.toLowerCase());
    } else {
      for (let i = 0; i < seg.length; i += 1) {
        tokens.push(seg[i]);
        if (i + 1 < seg.length) {
          tokens.push(seg.slice(i, i + 2));
        }
      }
    }
  }
  return tokens.join(' ');
}

/**
 * 安全构造 SQLite FTS5 `MATCH` 查询串（以 `OR` 连接，`bm25()` 自动按命中多寡打分）。
 * 无有效 token 时返回 `null`。
 * @param {unknown} query
 * @returns {string | null}
 */
export function buildFtsQuery(query) {
  const s = String(query ?? '').normalize('NFKC').slice(0, 500);
  if (!s) return null;
  const seen = new Set();
  const tokens = [];
  const push = (t) => {
    if (!t || seen.has(t) || tokens.length >= 24) return;
    seen.add(t);
    tokens.push(t);
  };

  let m;
  TOKEN_SEGMENT_RE.lastIndex = 0;
  while ((m = TOKEN_SEGMENT_RE.exec(s)) !== null) {
    const seg = m[0];
    if (/^[a-z0-9]+$/i.test(seg)) {
      push(seg.toLowerCase());
    } else if (seg.length === 1) {
      push(seg);
    } else {
      for (let i = 0; i + 1 < seg.length; i += 1) {
        push(seg.slice(i, i + 2));
      }
      if (seg.length <= 4) {
        for (let i = 0; i < seg.length; i += 1) {
          push(seg[i]);
        }
      }
    }
  }

  if (!tokens.length) return null;
  return tokens.map((t) => `"${t.replace(/"/g, '""')}"`).join(' OR ');
}

/**
 * 将浮点向量 L2 归一化后按 `maxAbs / 127` 量化为 Int8。
 * @param {ArrayLike<number>} floatVec
 * @returns {{ vec: Int8Array, scale: number, normVec: Float32Array }}
 */
export function quantizeInt8(floatVec) {
  const dim = floatVec?.length ?? 0;
  const normVec = new Float32Array(dim);
  let sumSq = 0;
  for (let i = 0; i < dim; i += 1) {
    const v = Number(floatVec[i]) || 0;
    sumSq += v * v;
  }
  const norm = Math.sqrt(sumSq);
  let maxAbs = 0;
  if (norm > 0) {
    for (let i = 0; i < dim; i += 1) {
      const nv = (Number(floatVec[i]) || 0) / norm;
      normVec[i] = nv;
      const a = Math.abs(nv);
      if (a > maxAbs) maxAbs = a;
    }
  }
  const scale = maxAbs > 0 ? maxAbs / 127 : 1;
  const vec = new Int8Array(dim);
  if (maxAbs > 0) {
    for (let i = 0; i < dim; i += 1) {
      const q = Math.round(normVec[i] / scale);
      vec[i] = q > 127 ? 127 : q < -127 ? -127 : q;
    }
  }
  return { vec, scale, normVec };
}

/**
 * 计算归一化查询向量与 Int8 量化向量的近似余弦点积。
 * @param {Float32Array | ArrayLike<number>} queryFloatNorm
 * @param {Int8Array} int8View
 * @param {number} offset
 * @param {number} dim
 * @param {number} scale
 * @returns {number}
 */
export function dotInt8(queryFloatNorm, int8View, offset, dim, scale) {
  let sum = 0;
  for (let i = 0; i < dim; i += 1) {
    sum += queryFloatNorm[i] * int8View[offset + i];
  }
  return sum * scale;
}
