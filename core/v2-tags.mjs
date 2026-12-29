/**
 * tag 检索（功能性查询）—— 2026-11-11
 *
 * ── 解决什么问题 ──────────────────────────────────────────────────────
 *
 * 用户问的是**效果**不是名字：
 *   「有哪些可以增加法术攻击的魔法物品？」
 *   「有哪些让玩家或召唤物获得虚体移动的方法？」
 *
 * 标题检索一定搜不到（标题里没这些词）；
 * 全文检索能捞到，但分不清「授予 vs 引用」「谁拥有 vs 谁能获得」。
 * 实测「法术攻击」全文命中 534 条，加 tag 判据后 14 条（97% 噪音）。
 *
 * ── 数据来源 ──────────────────────────────────────────────────────────
 *
 * `build/ph2024/tags.jsonl` 由 `scripts/build-tags.mjs` 生成，
 * 词表在 `data/dnd-tag-taxonomy.mjs`（封闭词表，父 tag × 子 tag × 主体）。
 *
 * ── 与全文检索的分工 ──────────────────────────────────────────────────
 *
 *   tag      → 精确（按效果语义过滤）
 *   全文检索  → 召回（把相关条目都捞出来）
 *
 * 两者互补：tag 查不到时退回全文检索，全文检索捞到后再用 tag 收窄。
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
// ⚠️ 往上四层才是仓库根（与 v2-search 一致，写三层会静默找不到文件）
const DIR = join(HERE, '..', 'data');
const FILE = join(DIR, 'tags.jsonl');

/** 单次最多列多少条（再多就是噪音） */
export const TAG_MAX = 20;

/** @type {TagRow[] | null} */
let cache = null;

/**
 * @typedef {{id:string,titleCn:string,kind:string,book:string,
 *   tags:Array<{parent:string,child:string,axis?:string}>,subjects:string[],
 *   cr?:number, senses?:string, owns?:boolean}} TagRow
 *
 * `cr` / `senses` 只有**怪物**行才有（2026-12-08 加）：
 *   · `cr`     —— 挑战等级（分数已算成小数），支撑「CR 5 里有多少只带盲视」
 *   · `senses` —— 解析出的感官行原文，排查命中时能直接看
 *
 * `owns`（2026-12-09 加）：这个条目是不是**主体拥有**这些效果。
 *   幽灵「**免疫**毒素」= true；沉默术「区域内生物**免疫**雷鸣」= false。
 *   `searchByTag(..., { ownsOnly: true })` 只拿前者。
 */

/** @returns {TagRow[] | null} */
export function loadTags() {
  if (cache !== null) return cache || null;
  if (!existsSync(FILE)) { cache = null; return null; }
  try {
    const rows = readFileSync(FILE, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
    cache = rows;
    return rows;
  } catch {
    cache = null;
    return null;
  }
}

export function resetTagCache() {
  cache = null;
}

/**
 * 按 tag 查条目。
 *
 * @param {string} parent 父 tag（如 '加值'）；空字符串表示不限
 * @param {string} [child] 子 tag（如 '法术攻击加值'）；省略表示父 tag 下全部
 * @param {{ kind?: string, excludeMonster?: boolean, max?: number, needPlayer?: boolean,
 *   crMin?: number, crMax?: number, ownsOnly?: boolean }} [opts]
 *   `crMin`/`crMax` 是**左闭右开**区间：传 crMin=5, crMax=6 就是"CR 恰好 5"。
 *   `ownsOnly` 只要「主体拥有该效果」的条目（排除"描述他人效果"的法术/规则）。
 * @returns {Array<{id:string,titleCn:string,kind:string,book:string,subjects:string[],cr?:number}>}
 */
export function searchByTag(parent, child, opts = {}) {
  const rows = loadTags();
  if (!rows) return [];
  const { kind, excludeMonster, max = TAG_MAX, needPlayer, crMin, crMax, ownsOnly } = opts;

  const out = rows.filter((r) => {
    if (!r.tags.some((t) => t.parent === parent && (!child || t.child === child))) return false;
    if (kind && r.kind !== kind) return false;
    if (excludeMonster && r.subjects.includes('monster')) return false;
    if (needPlayer && !r.subjects.includes('player')) return false;
    /*
     * ── ownsOnly（2026-12-09 加）────────────────────────────────────
     *
     * 只拿「**主体拥有**这个效果」的条目。
     *
     * 现场：`免疫›伤害免疫` 668 条里，582 条是「幽灵**免疫**毒素」（拥有），
     *       86 条是「沉默术让区域内生物**免疫**雷鸣」（描述）。
     * 用户问「哪些怪免疫火焰」时要的是前者。
     *
     * `owns` 字段由 `build-tags.mjs` 写入（怪物/物品/专长/种族特质 = true）。
     */
    if (ownsOnly && r.owns === false) return false;
    /*
     * ── CR 区间过滤（2026-12-08 加）────────────────────────────────
     *
     * 操作员：「我要询问 cr5 的怪物中有多少只真实视觉或者多少只盲视」
     *
     * 光有 tag 数不出来 —— tag 只知道"它有盲视"，不知道"它几级"。
     * 所以 `build-tags.mjs` 给怪物行写了 `cr` 字段，这里按区间筛。
     *
     * 区间取 **[crMin, crMax)**，左闭右开，与「CR 5」的直觉一致：
     * 传 crMin=5, crMax=6 就是"CR 恰好 5"。
     */
    if (crMin !== undefined) {
      if (typeof r.cr !== 'number' || r.cr < crMin) return false;
    }
    if (crMax !== undefined) {
      if (typeof r.cr !== 'number' || r.cr >= crMax) return false;
    }
    return true;
  });

  /* 排序：玩家可获得的优先，其次 2024 核心书优先，其次书名、标题 */
  const CORE_BOOK = /玩家手册2024|城主指南2024|怪物图鉴2025/;
  const isCoreBook = (/** @type {TagRow} */ r) => (CORE_BOOK.test(String(r?.book ?? '')) ? 0 : 1);
  out.sort(
    (a, b) =>
      Number(b.subjects.includes('player')) - Number(a.subjects.includes('player'))
      || isCoreBook(a) - isCoreBook(b)
      || String(a.book).localeCompare(String(b.book))
      || String(a.titleCn).localeCompare(String(b.titleCn)),
  );
  return out.slice(0, max);
}

/** 列出词表，供模型知道「有哪些 tag 可用」 */
/** @param {any} taxonomy */
export function listTagVocabulary(taxonomy) {
  const lines = [];
  for (const [parent, children] of Object.entries(taxonomy)) {
    lines.push(`${parent}：${Object.keys(children).join(' / ')}`);
  }
  return lines.join('\n');
}

/**
 * 把结果渲染成给模型看的一屏。
 *
 * ⚠️ **必须带上「这是按 tag 筛出来的子集」**：
 * 不带的话模型会以为这就是全部，自信地给出漏了的答案。
 */
/**
 * @param {Array<{titleCn:string, kind:string, book:string, subjects:string[], cr?:number}>} hits
 * @param {{ parent: string, child?: string }} opts
 * @returns {string}
 */
export function renderTagHits(hits, { parent, child }) {
  if (!hits.length) return '';
  const label = child ? `${parent} · ${child}` : parent;
  const lines = [`🏷 「${label}」共 ${hits.length} 条：`];
  const byKind = /** @type {Record<string, number>} */ ({});
  for (const h of hits) byKind[h.kind] = (byKind[h.kind] ?? 0) + 1;
  lines.push(`（${Object.entries(byKind).map(([k, n]) => `${k} ${n}`).join('，')}）`);

  /*
   * ── 怪物要显示 CR，并且**不要**标"非玩家直接获得"（2026-12-08 修）──
   *
   * 现场：用户问「CR 5 的怪物里有多少只盲视」，她答：
   *
   *   「索引目前列出的怪物字段里没有『感官/盲视』…
   *     CR 5 索引有 168 条，我正在确认更新后的索引能不能按特质搜」
   *
   * 然后自己去翻《怪物图鉴2025》附录 B 逐张核数据卡。
   *
   * 而当时库里**已经有**答案（CR5 有 13 只带盲视）。
   * 两个原因，都在这个函数和它的上游：
   *
   *   ① 她根本没看到 tag 块 —— 查询词「盲视」只有两个字，
   *      被 `buildTagBlock` 的 `q.length < 3` 挡掉了（见那里的注释）
   *   ② 就算看到了，这里**不显示 CR**、还把怪物统一标成
   *      「（非玩家直接获得）」—— 对一个"找怪"的问题，这两个信息
   *      一个缺失（CR）一个误导（那标签是给"玩家能不能用"设计的）
   */
  const monsters = hits.filter((h) => h.kind === '怪物');
  const isMonsterQuery = monsters.length > hits.length / 2;

  for (const h of hits) {
    /*
     * 怪物查询时：标 CR，不标"非玩家直接获得"。
     * 非怪物查询时：保持原样（那个标签对"我能用吗"是有用的）。
     */
    if (h.kind === '怪物' && isMonsterQuery) {
      const cr = typeof h.cr === 'number' ? (Number.isInteger(h.cr) ? String(h.cr) : String(h.cr)) : '?';
      lines.push(`  · ${h.titleCn}　CR ${cr}　${h.book}`);
    } else {
      const who = h.subjects.includes('player') ? '' : '（非玩家直接获得）';
      lines.push(`  · ${h.titleCn}　${h.book}${who}`);
    }
  }

  /*
   * ── 怪物查询：按 CR 分桶统计（2026-12-08 加）────────────────────────
   *
   * 光列 20 个名字回答不了「CR 5 的怪物里有多少只盲视」：
   * 名单被 `TAG_MAX` 截断，而且排序按书名 —— CR 5 的可能一个都没进前 20
   *（实测第一版就是这样，CR5 的 13 只全不在列表里）。
   *
   * ⚠️ `hits` 是**已被 max 截断**的数组，所以这里的分桶只能说明"截断后"的构成。
   *    真要按 CR 数，调用方得传更大的 max（`buildTagBlock` 会传 max: 400）。
   */
  if (isMonsterQuery) {
    const bucket = new Map();
    let unknown = 0;
    for (const h of hits) {
      if (typeof h.cr === 'number') {
        bucket.set(h.cr, (bucket.get(h.cr) ?? 0) + 1);
      } else unknown += 1;
    }
    if (bucket.size) {
      const byCr = [...bucket.entries()].sort((a, b) => a[0] - b[0])
        .map(([cr, n]) => `CR ${cr}：${n}`).join('　｜　');
      lines.push(`📊 按挑战等级：${byCr}${unknown ? `　｜　CR 不明：${unknown}` : ''}`);
    }
  } else {
    lines.push('（这些是按效果 tag 筛出的条目；要看内容用 .bqs 查名字）');
  }
  return lines.join('\n');
}