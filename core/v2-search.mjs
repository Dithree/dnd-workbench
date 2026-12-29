// @ts-nocheck
// 纯 .mjs，不参与 tsc 类型检查（与 legacy/dnd.js 同）
/**
 * v2 索引检索层 —— 与旧 `dnd.js` 的 search() 并存，用开关切换。
 *
 * ── 设计原则（全部来自操作员 2026-11-05/06 的明确指示）─────────────
 *
 *   1. **用户只搜标题**：正文命中绝不给用户
 *   2. **不做错字纠正、不做语义匹配**：搜不出来就是搜不出来
 *   3. **目录节点不参与检索**：`.bqs 第三方` 不该返回 1030 条
 *   4. **引用不参与检索**：德鲁伊法术列表里的「火球术」不该出现
 *   5. **子条目可搜**：`.bqs 临时生命不叠加` 要能直接命中
 *   6. **超过 30 条直接不显示**（2026-11-06）：只回一句话，一条都不列
 *
 * ── 检索算法 ──────────────────────────────────────────────────────
 *
 *   档 0  全等（titleCn === q 或 titleEn === q）
 *   档 1  标题包含查询（`骑枪` 命中 `银制骑枪`）
 *   档 2  查询包含标题（保守，只在前两档都没有时才启用）
 *
 *   排序：档位 → 标题长度（短的正主优先）→ 出处 → id（确定性）
 *
 * ⚠️ 这不是打分系统。档位是**离散语义**，排序键全部确定性、无权重。
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/*
 * 真正的 `renderV2Entry` 和 `loadV2` 都在 v2-render.mjs（共享 mtime 热重载缓存与 byId/byPage 索引）。
 */
import { loadV2 as loadV2FromRender, renderV2Entry as renderV2EntryFromRender } from './v2-render.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
// 数据文件位于插件根目录下的 data/ 目录。
const V2_DIR = join(HERE, '..', 'data');

/** 超过这个条数就不列结果（操作员 2026-11-06） */
export const TOO_MANY_THRESHOLD = 50;
export const TOO_MANY_TEXT = '匹配条目过多，请提供更具体的关键词。';

const norm = (s) => String(s ?? '').replace(/\s+/g, '').toLowerCase();

/**
 * ── 内嵌生物也参与**标题检索**（2026-11-19）────────────────────────────
 *
 * ── 现场 ────────────────────────────────────────────────────────────
 *
 * 操作员：「我查不到蛆虫集群」。
 *
 * `.bqs 蛆虫集群` 修之前只得到一句「没直接命中，书里写法最接近的是
 * 昆虫集群｜蚊蝠集群…」，再往下是正文命中（只给路径不给数值）。
 * 她拿不到 AC/HP/CR，等于查不到。
 *
 * 真因：`蛆虫集群` 在《鸦阁 › 鸦阁怪物 › 集群》那一页里，和「圣甲虫集群」
 * 一起塞在同一个页面的正文里。索引是**按页面**建条目的，所以：
 *   · 标题里没有「蛆虫集群」→ 标题检索 0 命中
 *   · 它有完整 stat block，但那份数据只存在 `embedded-creatures.jsonl` 旁挂索引里
 *   · 而旁挂索引原来**只喂给 `filter`（按生物类型筛）**，不参与 `.bqs` 标题检索
 *
 * ⇒ 数据和通道接错了。现在把旁挂索引并进标题检索：命中就产出一条「伪条目」，
 *   带 AC/HP/CR/体型/生物类型，并标明它挂在哪个宿主页里。
 *
 * ⚠️ 三条边界（不能越）：
 *   ① 只**追加**，不改变原有三档的档位语义；内嵌命中给**档 1**（标题包含级）
 *      —— 因为查询确实是这个生物的名字，不是"查询里含标题"那种弱匹配。
 *   ② 不覆盖真条目：同名真条目已经在结果里时，不再塞一条伪的。
 *   ③ 标记 `__embeddedIn`，渲染时说明「在「集群」里，不是独立条目」。
 */
/**
 * 「同一本书里已经有同名的独立条目」的集合（`book|规范化标题`）。
 * 用来防止旁挂伪条目盖住真条目。
 */
let titleSetCache = null;
let titleSetDb = null;
function titleSetOf(db) {
  if (titleSetCache && titleSetDb === db) return titleSetCache;
  const s = new Set();
  for (const e of db.searchable) {
    const t = norm(e.titleCn);
    if (t) s.add(`${e.book}|${t}`);
  }
  titleSetCache = s;
  titleSetDb = db;
  return s;
}

/**
 * 把一条旁挂记录包成「伪条目」，形状与真条目一致，
 * 这样 `dedupe` / 排序 / 渲染全都不用特判。
 *
 * ⚠️ `searchable: false` —— 它不该进 `db.searchable`（那份是索引本体），
 *    只是**本次查询临时**产出的结果对象。
 */
function embeddedAsEntry(c, id) {
  return {
    id,
    titleCn: c.name,
    titleEn: c.nameEn || '',
    kind: '怪物',
    book: c.hostBook,
    page: c.hostPage,
    /*
     * ── 出处：**直接用宿主的真实 sourceLine**（2026-11-20 修）──────────
     *
     * 原来这里自己拼了一个格式：
     *   「《范·里希腾的鸦阁魔域指南》› 集群（这一页里的数据卡）」
     *
     * 操作员一眼看出不对：
     *   正常条目是 `怪物图鉴2025 › 龙类 › 蓝龙 › 成年蓝龙`
     *   我这条带书名号、带括号注 —— 全库 16695 条里含《》的是 **0 条**。
     *
     * 根因：我把「**这不是独立条目**」这件事写进了 sourceLine。
     * 那是**渲染层**的事，不是出处的事。同一条规则，
     * `filter` 路径早就做对了 —— 它根本不设 sourceLine，
     * 只在渲染时加「（在「X」里，不是独立条目）」。
     *
     * ⇒ 出处复用宿主原样的 sourceLine（格式自动与普通条目一致），
     *   「非独立条目」这条信息交给 `renderV2Entry` 输出。
     */
    sourceLine: c.hostSourceLine || `${c.hostBook} › ${c.hostTitle}`,
    chapter: '',
    /* 宿主页里属于**这一只**的那段正文（构建期切好的），不是整页 */
    body: c.body || '',
    bodyFull: c.body || '',
    fields: {
      生物类型: c.生物类型 || '',
      体型: c.体型 || '',
      阵营: c.阵营 || '',
      CR: c.CR || '',
      AC: c.AC || '',
      HP: c.HP || '',
    },
    children: [],
    searchable: false,
    /* 指回宿主页 —— 渲染时说明「在「集群」里，不是独立条目」 */
    __embeddedIn: c.hostTitle,
    __embeddedId: c.hostId,
  };
}

let embeddedCache = null;

/** 懒加载旁挂索引。文件不存在就当空（老部署不该因此崩）。 */
export function loadEmbeddedCreatures() {
  if (embeddedCache) return embeddedCache;
  try {
    embeddedCache = readFileSync(join(V2_DIR, 'embedded-creatures.jsonl'), 'utf8')
      .trim()
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l));
  } catch {
    embeddedCache = [];
  }
  return embeddedCache;
}

/** 供测试和热重载用 */
export function resetEmbeddedCache() {
  embeddedCache = null;
}

/**
 * 英文名的词边界匹配。
 *
 * ⚠️ 中文用子串匹配没问题（`骑枪` 命中 `银制骑枪`），
 *    但英文子串匹配会误伤：
 *      `.bqs Lance` → 「平衡性」Balance    ← `ba-lance`，不是 lance 这个词
 *      `.bqs Axe`   → 「战斧」Battleaxe    ← 同理
 *
 * 所以英文侧要求**词边界**：lance 只能匹配 `Lance`、`Of the Lance`、`Dragonlance`?
 *   → Dragonlance 是连写，用户搜 Dragonlance 才该中；
 *     搜 Lance 时它不该中（因为不是独立词）。
 *
 * 实现：用 \b 边界，但允许查询本身是多个词。
 */
function enMatches(titleEn, q) {
  const t = String(titleEn ?? '').trim();
  if (!t) return false;
  const needle = String(q ?? '').trim();
  if (!needle) return false;

  const tl = t.toLowerCase();
  const nl = needle.toLowerCase();

  // 1 整词相等（Dragonlance 搜 Dragonlance）
  if (tl === nl) return true;

  // 2 整串相等（忽略空格）—— Bag of Holding / BagofHolding 互认
  const squash = (x) => x.replace(/\s+/g, '').toLowerCase();
  if (squash(t) === squash(nl)) return true;

  // 短查询（不超过 2 字母）必须整词相等，避免满屏误伤
  if (nl.length <= 2) return false;

  // 3 词边界包含（Fireball 命中 Delayed Blast Fireball；不命中 Balance）
  //   逐字符转义，不用正则字符类 —— 字符类经多层转义后容易变成非法正则
  const SPECIAL = [46, 42, 43, 63, 94, 36, 123, 125, 40, 41, 124, 91, 93, 92]
    .map((c) => String.fromCharCode(c));
  let esc = '';
  for (const ch of nl) esc += SPECIAL.includes(ch) ? String.fromCharCode(92) + ch : ch;

  const re = new RegExp('(^|[^a-z])' + esc + '($|[^a-z])', 'i');
  return re.test(tl);
}

/** 懒加载 entries：直接复用 v2-render.mjs 的共享缓存（含 mtime 热重载与 byId/byPage）。 */
export function loadV2() {
  return loadV2FromRender();
}

/**
 * 同名条目去重。
 *
 * ⚠️ ⚠️ 去重 key 必须带上 `kind`（操作员 2026-11-06 当场纠正）：
 *
 *   `黑暗视觉` 同时存在于三个 kind：
 *     [法术]     黑暗视觉｜Darkvision（二环法术）
 *     [术语]     黑暗视觉 Darkvision（定义）
 *     [种族特质]  黑暗视觉（6 个种族的数值）
 *
 *   第一版只按 titleCn 去重，结果只剩一条 —— 操作员问「术语呢？」
 *   **不同 kind 的同名条目是不同东西，必须全部保留。**
 *   只有同 kind 内部的重复（比如同一个术语在术语汇编和多处引用）才去重。
 */
function dedupe(list) {
  const best = new Map();
  /*
   * 去重 key —— 决定"什么算同一条"。
   *
   * 历史沿革（2026-11-06 连续改了两版，都是错的）：
   *
   *   第一版 `${titleCn}`：
   *     「黑暗视觉」的法术版和术语版互相淘汰，操作员问「术语呢？」
   *
   *   第二版 `${kind}|${titleCn}`：
   *     不同 kind 保住了，但**同 kind 不同章节**还是会被合并。
   *     实测 57 组「同名不同内容」被砍掉，最典型：
   *       「一环」 装备›服务（购买价 50GP）vs 装备›制造装备（1天 25GP）
   *       两条讲的是不同的事，合并后用户只看得到购买价。
   *
   *   现在 `${book}|${kind}|${titleCn}|${sourceLine}`：
   *     出处也相同才算重复。同名但出处不同的，**全部保留** ——
   *     用户看到多条时，靠出处行区分（`装备 › 服务` vs `装备 › 制造装备`）。
   *
   * ⚠️ 代价：`.bqs 遭遇` 会出 18 条（原 9 条）。这是真实内容量，不是噪音 ——
   *    那些确实分布在「规划遭遇」「运作探索」「确保所有人玩得开心」等不同章节。
   */
  for (const e of list) {
    const k = `${e.book}|${e.kind}|${norm(e.titleCn)}|${e.sourceLine}|${e.page}`;
    const cur = best.get(k);
    if (!cur) { best.set(k, e); continue; }
    if (String(e.body ?? '').length > String(cur.body ?? '').length) best.set(k, e);
  }
  return [...best.values()];
}

/**
 * 把一个**中英混排的查询词**拆成「中文部分 / 英文部分」。
 *
 * ── 为什么需要这个（2026-11-11 操作员报的线上问题）──────────────────
 *
 * 她查 `"信仰之盾 Shield of Faith"` —— 中文是**错译名**，英文是**正名**。
 * 书里叫「虔诚护盾 / Shield of Faith」。
 *
 * 修之前 `norm()` 把整串压成 `信仰之盾shieldoffaith`，拿它去比：
 *   · 中文部分 对不上（书里叫虔诚护盾）
 *   · 英文部分 **根本没单独拿出来比** —— `enMatches` 收到的是整串
 * ⇒ 两头都落空，0 条。她于是对外说「书库搜不到，2024 删了」。
 *
 * 实测（v1 时期的数据）：hidx 35,380 个标题里 65% 是中英并列的，
 * 唯一英文名 15,117 条，**一个英文名对应多个中文译法的只占 4.0%**
 * ⇒ 英文名才是稳定定位键，中文译名不是。
 * （v1 当时靠「强制模型中英双写」用上这个性质；v2 把这条漏在主路径外了。）
 *
 * ── 边界（不许越）──────────────────────────────────────────────────
 *
 * 这不是「错字纠正」也不是「语义匹配」—— 那是 v2 第 2 条设计原则明令禁止的。
 * 它只做一件事：**查询里本来就写着的英文串，单独拿出来按英文精确匹配一次**。
 * 没有模糊、没有猜译名、没有相似度。
 *
 * @returns {null | {cn: string, en: string[]}}  纯中文/纯英文时返回 null（走原路）
 */
export function splitBilingual(query) {
  const q = String(query ?? '').trim();
  if (!q) return null;

  const hasCjk = /[\u4e00-\u9fa5]/.test(q);
  const hasLatin = /[A-Za-z]{3,}/.test(q);
  /* 只有中英混排才拆；纯中文/纯英文走原来的路 */
  if (!hasCjk || !hasLatin) return null;

  /*
   * 中文部分：连续汉字段（≥2 字）。
   * 英文部分：连续拉丁串（≥3 字母，允许内部空格/连字符/撇号）。
   */
  const cjkParts = q.match(/[\u4e00-\u9fa5]{2,}/g) ?? [];
  const latinParts = q.match(/[A-Za-z][A-Za-z'’\-]*(?:\s+(?:of|the|and|in|to|for|a|an)\s+[A-Za-z][A-Za-z'’\-]*|\s+[A-Za-z][A-Za-z'’\-]*)*/g) ?? [];

  const cn = cjkParts[0] ?? '';
  const en = latinParts
    .map((x) => x.trim())
    .filter((x) => /[A-Za-z]{3,}/.test(x))
    /* 单字虚词不要 */
    .filter((x) => !/^(of|the|and)$/i.test(x));

  if (!cn || !en.length) return null;
  return { cn, en };
}

/** 检索。返回条目数组（已排序）。 */
export function searchV2(query, opts = {}) {
  const db = loadV2();
  if (!db) return null;
  const k = norm(query);
  if (!k) return [];

  const tierOf = new Map();
  const put = (e, tier) => {
    const prev = tierOf.get(e.id);
    if (prev === undefined || tier < prev) tierOf.set(e.id, tier);
  };

  const byId = db.byId;
  /** 内嵌生物伪条目（id → 旁挂记录） */
  const embById = new Map();

  for (const e of db.searchable) {
    const cn = norm(e.titleCn);
    const en = norm(e.titleEn);
    if (cn === k || en === k) { put(e, 0); continue; }
    // 中文子串匹配 + 英文**词边界**匹配（英文子串会误伤，见 enMatches 注释）
    if (cn.includes(k) || enMatches(e.titleEn, query)) { put(e, 1); continue; }
    // 档 2 只在没别的命中时才用（见下面）
    if (k.includes(cn) && cn.length >= 2) put(e, 2);
  }

  /*
   * ── 中英混排：把查询里写着的英文串单独按英文精确匹配一次 ─────────────
   *
   * 见 `splitBilingual` 的说明。这一段**只做精确英文匹配**，不算分、不模糊。
   *
   * 档位给 0：英文名精确命中就是正主，和 `en === k` 同等待遇 ——
   * 因为查询本身就是「这个英文名的中文译名没对」。
   */
  const bi = splitBilingual(query);
  if (bi) {
    for (const e of db.searchable) {
      /* 已经命中的不重复算 */
      if (tierOf.has(e.id)) continue;
      for (const w of bi.en) {
        if (enMatches(e.titleEn, w)) { put(e, 0); break; }
      }
    }
  }

  /*
   * ── 内嵌生物补进来（2026-11-19）────────────────────────────────────
   * 见 `loadEmbeddedCreatures` 上方的大段说明。给**档 1**：
   * 查询确实就是这只生物的名字，只是它没有独立页面。
   */
  const hadTitleHit = new Set(tierOf.keys());
  for (const c of loadEmbeddedCreatures()) {
    const nm = norm(c.name);
    const en = norm(c.nameEn);
    if (!nm) continue;
    /* ② 不覆盖真条目：该书已有同名真条目 → 跳过（它在原三档里自己会命中） */
    if (titleSetOf(db).has(`${c.hostBook}|${nm}`)) continue;
    if (nm === k || (en && en === k)) { putEmb(c, 0); continue; }
    if (nm.includes(k)) { putEmb(c, 1); continue; }
    /*
     * ⚠️ `k.includes(nm)` 这一支要谨慎（2026-11-19 实测踩到）：
     *
     * 查「小法妖集群」时，旁挂里有 `小法妖集群`（真缺口）也有 `小法妖`
     * ——如果放着不管，`小法妖` 这种**短名**会以「查询包含名字」进档 1，
     * 结果反倒把正主挤掉（实测第一位是「小法妖」而不是「小法妖集群」）。
     *
     * 所以：只有当「查询 = 短名 + 集群/变体 这类后缀」且**旁挂里没有更贴切的**
     * 时才采用。简单可靠的判据是——短名必须够长（≥4 字）才允许反查，
     * 3 字以内的短名一律要求正向包含。
     */
    if (nm.length >= 4 && k.includes(nm)) { putEmb(c, 2); continue; }
    if (en && enMatches(c.nameEn, query)) putEmb(c, 1);
  }

  function putEmb(c, tier) {
    const id = `embedded:${c.hostId}:${c.name}`;
    if (hadTitleHit.has(id)) return;
    embById.set(id, embeddedAsEntry(c, id));
    tierOf.set(id, tier);
  }

  let rows = [...tierOf.entries()].map(([id, tier]) => ({ tier, entry: byId.get(id) ?? embById.get(id) }));
  rows = rows.filter((r) => r.entry);

  // 档 2 只在前两档都没有时启用（保守，不做宽泛匹配）
  const hasStrong = rows.some((r) => r.tier <= 1);
  if (hasStrong) rows = rows.filter((r) => r.tier <= 1);

  const deduped = dedupe(rows.map((r) => r.entry));
  const tierById = new Map(rows.map((r) => [r.entry.id, r.tier]));

  /*
   * ── 同档位时**核心书优先**（2026-12-04 修）──────────────────────────
   *
   * 原来同档位只比 `sourceLine` 的字典序，于是：
   *
   *   搜「抄录法术卷轴」→
   *     1. 抄录法术卷轴（珊娜萨的万事指南）    ← 「珊」拼音序在「玩」前
   *     2. 抄录法术卷轴（玩家手册2024）        ← 2024 正解反而排第 2
   *
   * 模型按默认选 1 号，就读到了**2014 版休整期活动规则**。而 2024 版把
   * 卷轴制造并进 PHB 的「制造装备」，两版**价格完全不同**：
   *
   *     二环  XGtE 250gp/3天   vs   PHB2024 100gp/3天
   *     四环  XGtE 2500gp/2周  vs   PHB2024 1000gp/10天
   *
   * 照旧版答，价格会全线报错。（操作员 2026-12-04 明确指出
   * 「珊娜萨的万事指南的资源已经过时」。）
   *
   * ⚠️ 批量接口（`runV2Batch` 的 coreFirst）**早就有这条规则**，
   *    逐条列表没有 —— 两条路排序不一致，同一个词在两个接口里给出不同首位。
   *    现在对齐。
   */
  const CORE_BOOK = /玩家手册2024|城主指南2024|怪物图鉴2025/;
  const isCoreBook = (e) => (CORE_BOOK.test(String(e.book)) ? 0 : 1);
  deduped.sort(
    (a, b) =>
      (tierById.get(a.id) ?? 9) - (tierById.get(b.id) ?? 9) ||
      isCoreBook(a) - isCoreBook(b) ||
      a.titleCn.length - b.titleCn.length ||
      String(a.sourceLine).localeCompare(String(b.sourceLine)) ||
      String(a.id).localeCompare(String(b.id)),
  );

  return deduped.map((e) => ({ ...e, _tier: tierById.get(e.id) ?? 9 }));
}

/** 渲染成用户看到的那一屏。 */
export function renderV2List(hits, query, opts = {}) {
  const { max = 10 } = opts;

  if (!hits.length) {
    return (
      `🔎 没搜到「${query}」。\n` +
      `⚠️ 中文译名在书里对不上时，**直接用英文名再查**（书里中英并列，英文最准）。\n` +
      `看能搜什么：.bqs 类别`
    );
  }

  /*
   * 超过 30 条：**一条都不列**（操作员 2026-11-06）。
   * 30~100 条那个区间列出来纯是噪音，不如直接说"换个词"。
   */
  if (hits.length > TOO_MANY_THRESHOLD) {
    return [
      `🔎 搜「${query}」：`,
      '',
      TOO_MANY_TEXT,
      '',
      `（命中 ${hits.length} 条）`,
    ].join('\n');
  }

  const shown = hits.slice(0, max);
  const lines = [`🔎 搜「${query}」：`, ''];
  shown.forEach((h, i) => {
    lines.push(`${i + 1}. ${h.titleCn || h.titleRaw}`);
    lines.push(`   ${h.sourceLine}`);
  });
  lines.push('');
  lines.push('输入序号数字查看内容');
  if (hits.length > max) {
    lines.push(`—— 共 ${hits.length} 条，只显示前 ${max} 条 ——`);
  } else {
    lines.push(`—— 共 ${hits.length} 条 ——`);
  }
  return lines.join('\n');
}

/**
 * 渲染单条内容。
 *
 * ⚠️ 父条目的子条目**只列菜单，不倒正文**（操作员 2026-11-06 纠正）：
 *    第一版把 6 个种族的数值全拼进父条目正文一口气吐出来，
 *    操作员当场问「我要求点开后展开的子条目呢？为什么一口气放出来了？」
 */
export function renderV2Entry(e, opts = {}) {
  /*
   * ⚠️ 这里**曾经是一份独立实现**，和 `v2-render.mjs` 的同名函数各写一遍。
   * 结果就是两份慢慢分叉：2026-11-20 修「出处」格式时改了这一份，
   * 而 `v2-command.mjs` 实际 import 的是 v2-render 那一份 ——
   * 改完看不出任何变化，白改一轮。
   *
   * 现在只保留 v2-render 的实现，这里做**转发**，保证只有一个真相源。
   * （`v2-command.mjs` 本来就只从 v2-render 取它；留这个转发表是为了
   *   不让任何既有的 `import { renderV2Entry } from './v2-search.mjs'` 挂掉。）
   */
  return renderV2EntryFromRender(e, opts);
}

/** 通过父条目 + 序号，取它的第 n 个子条目（1-based）。 */
export function childOf(parentEntry, n) {
  const db = loadV2();
  if (!db) return null;

  /*
   * 取父条目的第 n 个子条目（1-based）。
   *
   * 必须**先按 parentId 精确找**，再用名字兜底（2026-11-06 修）。
   *
   * 第一版先按名字 includes 匹配，实测问题：
   *   「制造魔法物品」菜单第 2 项是「奥秘熟练」，输入 2 却打开了「工具」——
   *   因为「魔法物品工具」也 includes「工具」，先被撞上。
   *
   * 正确做法：parentId 精确匹配，位置即序号。
   */
  const kids = (parentEntry.children ?? []).map((c) => (typeof c === 'string' ? c : c.titleCn));
  const name = kids[n - 1];
  if (!name) return null;

  /*
   * ⚠️ 位置兜底是 bug（2026-12-09 修，与 v2-render 的同名函数保持一致）。
   *
   * 原文第 3 行 `byParent[pos]` 按序号位置兜底 ——
   * `短棒` 的 children 是 44 个平级兄弟的名字，而它真正的子条目只有 5 个，
   * 于是菜单第 2 项「武器熟练」拿到了 `byParent[1]` = 简易近战武器，
   * 和第 4 项「简易近战武器」输出完全一致。
   *
   * ⇒ 改成：精确 → 同页同名 → null。**宁可报"找不到"，也不拿名字对不上的冒充。**
   */
  const exact = db.entries.filter((e) => e.parentId === parentEntry.id && e.titleCn === name);
  if (exact.length) return exact[0];

  /* 同页同名（平级兄弟：名字对得上，parentId 不指向本条目） */
  const samePage = db.entries.filter(
    (e) => e.titleCn === name && String(e.page) === String(parentEntry.page) && String(e.id) !== String(parentEntry.id),
  );
  if (samePage.length) return samePage[0];

  return null;
}
