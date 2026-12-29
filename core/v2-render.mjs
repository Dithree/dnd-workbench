// @ts-nocheck
// 纯 .mjs，不参与 tsc 类型检查（与 legacy/dnd.js 同）
/**
 * v2 渲染层（阶段3b，2026-11-07）。
 *
 * ── 为什么要单独写这一层 ────────────────────────────────────────
 * 交接语 §六 的施工顺序把「新判据层」和「渲染适配」分成两步（阶段3），
 * 然后「新旧并存跑对照，金标准全过才切」（阶段4），
 * 最后「切生产 → 删旧代码，dnd.js 从 6602 行降到约 1500 行」（阶段5）。
 *
 * v2-search.mjs 现在只有检索 + 一个很薄的 renderV2Entry，
 * 缺 v1 经过实战打磨的全部后处理：
 *   · isAgentBannedBook  封禁书拦截（4 行）
 *   · sidebarFor         边栏补全（16 行）
 *   · labelWithBook      同名书名标注（34 行）
 *   · renderMonster      怪物数据卡渲染（92 行）
 *   · chunkText          全文分段（22 行）
 *   · sessionState       会话状态/翻页/超时（25 行）
 * 合计约 320 行 —— 与交接语估的「约 300 行」吻合。
 *
 * ── 本文件的做法 ──────────────────────────────────────────────
 * **从 v1 移植，不重新发明**。这些逻辑每一条背后都有真实事故记录
 * （见各自注释），重写只会重新踩一遍。
 *
 * 数据源换成 v2 条目（entries-all.jsonl），但行为与 v1 一致，
 * 这样阶段4「新旧并存对照」才有意义 —— 对照的是**同一套行为**。
 */

import { readFileSync, existsSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const V2_DIR = join(HERE, '..', 'data');
const V2_FILE = join(V2_DIR, 'entries-all.jsonl');

/** 超过这个条数就不列结果（操作员 2026-11-06） */
/*
 * ⚠️ 这个常量**在 v2-render 里是死代码**（2026-11-10 查清）：
 *
 * 实际生效的是 `v2-search.mjs` 的同名常量（= 50），`v2-command.mjs` 从那里 import。
 * `v2-command` 从本文件只取 loadV2 / isAgentBannedBook / labelWithBook / chunkText /
 * renderV2Entry / childOf / tidyTrail —— **不含** TOO_MANY_THRESHOLD 与 renderV2List。
 *
 * 这里原来写 30，是 2026-11-07 操作员把阈值 30→50 时**漏改的一份副本**。
 * 排查时照着它读，会误以为阈值是 30（我自己就误读过一次）。
 * 现在对齐成 50，避免再误导。
 */
export const TOO_MANY_THRESHOLD = 50;
export const TOO_MANY_TEXT = '匹配条目过多，请提供更具体的关键词。';

let cache = null;

/*
 * 缓存对应的索引文件 mtime。
 *
 * ── 为什么需要它（2026-11-09，线上事故）────────────────────────────
 *
 * 现象：往云端推了新索引、也跑了 dnd 热重载（日志显示 v2/v3 成功），
 * 但玩家搜新增条目**仍然搜不到**；重启进程后才正常。
 *
 * 根因：`loadV2()` 原本是 `if (cache) return cache;` —— **永不失效**。
 * 而 `dnd-hot.ts` 的热重载只重新 import `dnd/legacy/dnd.js`（v1 那条线），
 * 完全没碰这个模块的 cache。于是：
 *   · 日志说「已热重载」—— 真的重载了，只是重载的不是这份数据
 *   · 实际搜索还在用进程启动时读的旧索引
 *
 * 修法：按**文件 mtime** 判失效。索引一更新，下一次搜索自动用新的。
 * 这样既不用重启进程，也不用依赖热重载那条路。
 *
 * 代价：每次搜索多一次 `statSync`（微秒级）。
 */
let cacheMtime = 0;

const norm = (s) => String(s ?? '').replace(/\s+/g, '').toLowerCase();

/** 显式丢弃缓存，下次调用重新读盘。热重载想清干净时可以用。 */
export function reloadV2() {
  cache = null;
  cacheMtime = 0;
}

export function loadV2() {
  if (!existsSync(V2_FILE)) {
    cache = null;
    cacheMtime = 0;
    return null;
  }
  /* 文件变过就重读。mtime 没变说明内容没动，白拿缓存。 */
  let mtime = 0;
  try { mtime = statSync(V2_FILE).mtimeMs; } catch { mtime = 0; }
  if (cache && cacheMtime === mtime && mtime !== 0) return cache;

  const all = readFileSync(V2_FILE, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
  cache = {
    entries: all,
    byId: new Map(all.map((e) => [e.id, e])),
    byPage: new Map(),
    searchable: all.filter((e) => e.searchable !== false),
  };
  for (const e of all) {
    if (!cache.byPage.has(e.page)) cache.byPage.set(e.page, []);
    cache.byPage.get(e.page).push(e);
  }
  cacheMtime = mtime;
  return cache;
}

// ═══════════════ ① 封禁书拦截（从 v1 isAgentBannedBook 移植）═══════════════
//
// 「只禁模型、不禁玩家」：她（agent 通道）查这两本拿不到正文，
// 玩家自己敲 .bqs 照旧能查 —— 这是操作员 2026-11-03 的明确要求。
//
// 第三方书已于 2026-11-07 全部不进库，所以现在只剩这两本「进了库但不给她看」。
const BANNED_AGENT_BOOK_PATHS = [
  '吸血鬼：避世潜藏-血之缚',
  '拳斗士',
];

export function isAgentBannedBook(entry) {
  const blob = [entry?.book, entry?.page, entry?.sourceLine]
    .map((x) => String(x ?? '')).join('|').replace(/\\/g, '/');
  return BANNED_AGENT_BOOK_PATHS.some((b) => blob.includes(b));
}

// ═══════════════ ② 书名标注（从 v1 labelWithBook 移植）═══════════════
//
// 为什么需要：同名条目散在不同书里，用户看到两个「护甲」不知道哪个是哪个。
//
// v1 的规则（见原注释）：**第一次出现保持干净，第二次起才补书名**。
// 这样既区分了同名，又不会让每一条都拖着书名。
/**
 * 同名的**第 2 条起**补书名 —— 但只有书名不够（2026-12-04 修）。
 *
 * ── 现场（群 <群>，2026-12-04 21:05）────────────────────────────
 *
 * 用户问「制造法术卷轴」，她批量查「异种龙纹」，拿到的候选行是：
 *
 *     候选：1. 异种龙纹 ｜ 2. 异种龙纹（艾伯伦：奇械锻炉）
 *            ｜ 3. 异种龙纹（艾伯伦：奇械锻炉） ｜ 4. 异种龙纹缺陷 …
 *
 * **第 2、3 条标签一模一样**，可它们是两条完全不同的条目：
 *   2 →「龙纹」介绍段（189 字符，正文到"…选择异种龙纹专长。"就完了）
 *   3 →「龙纹专长」（480 字符，含异种坚韧 / 异种魔法 / 异种浪涌三条增益）
 *
 * 她选了 2 号，读到「你持有异种龙纹…并在4级或更高等级选择异种龙纹专长。」
 * 就以为正文被截断了 —— **其实是取错了条目**，而候选行没给她分辨的依据。
 *
 * ── 修法 ────────────────────────────────────────────────────────────
 *
 * 判据从「标题是否重复」换成「**同名的这不只一条**」：
 *   · 只在出现 ≥2 次的标题上做区分（唯一命中的保持干净，不加噪音）
 *   · 但这些同名的**全部**都要标注，不能只标第 2 条起 ——
 *     只标后几条的话，第 1 条仍然没有标识，读者没法在两两之间选
 *   · 标识用「书名 + 章节末段」，因为同名同书太常见（本例第 2、3 条同属
 *     「艾伯伦：奇械锻炉」），只写书名等于没区分
 */
export function labelWithBook(entries) {
  const count = new Map();
  for (const e of entries) {
    const k = norm(e.titleCn);
    count.set(k, (count.get(k) ?? 0) + 1);
  }
  return entries.map((e) => {
    const k = norm(e.titleCn);
    if ((count.get(k) ?? 0) <= 1) return { entry: e, label: e.titleCn };
    /*
     * 章节末段：`sourceLine` 形如
     *   `艾伯伦:奇械锻炉 › 第二章 › 龙纹专长`
     * 取最后一段（`龙纹专长`），它才是把「介绍段」和「专长」分开的那一层。
     * 取不到就退回书名 —— 至少比什么都不加强。
     */
    const tail = String(e.sourceLine ?? '').split('›').pop()?.trim() ?? '';
    const where = tail && tail !== e.titleCn ? `${e.book} › ${tail}` : e.book;
    return { entry: e, label: `${e.titleCn}（${where}）` };
  });
}

// ═══════════════ ③ 边栏补全（从 v1 sidebarFor 移植）═══════════════
//
// 事故背景：`.bqs 飞行战车` 只出主条，紧跟在它后面的「边栏：战车」
// （战车与拉车生物的四条规则）没出现，用户以为书里没写。
//
// v1 的判据（关键）：**边栏主题词必须包含在条目标题里**才挂。
//   「边栏：战车」主题词「战车」∈「飞行战车」→ 挂
//   「边栏：中场休息」主题词不在「时间流逝」里 → 不挂
// 全库有 134 处「某节 → 紧跟边栏」，绝大多数跟上面那条没关系，所以不能无条件挂。
export function sidebarFor(entry, db) {
  if (!entry?.page) return null;
  const siblings = db.byPage.get(entry.page) ?? [];
  const idx = siblings.findIndex((x) => x.id === entry.id);
  if (idx < 0) return null;
  const next = siblings[idx + 1];
  if (!next) return null;
  if (!/^边栏[：:]/.test(String(next.titleCn ?? ''))) return null;
  const subject = String(next.titleCn).replace(/^边栏[：:]\s*/, '').trim();
  if (!subject) return null;
  const k = norm(entry.titleCn);
  if (!k || !k.includes(norm(subject))) return null;
  return { title: next.titleCn, body: next.body };
}

// ═══════════════ ④ 全文分段（从 v1 chunkText 移植）═══════════════
//
// QQ 单条消息有长度上限，长条目必须切开发，且要尽量在段落处切。
export const FULL_CHUNK = 1800;

export function chunkText(text, maxLen = FULL_CHUNK) {
  const s = String(text ?? '');
  if (s.length <= maxLen) return [s];
  const out = [];
  let rest = s;
  while (rest.length > maxLen) {
    let cut = rest.lastIndexOf('\n', maxLen);
    if (cut < maxLen * 0.6) cut = rest.lastIndexOf('。', maxLen);
    if (cut < maxLen * 0.6) cut = maxLen;
    out.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) out.push(rest);
  return out;
}

// ═══════════════ ⑤ 列表渲染 ═══════════════
export function renderV2List(hits, query, opts = {}) {
  const { max = 10, showBook = true } = opts;

  if (!hits.length) {
    return (
      `🔎 没搜到「${query}」。\n` +
      `⚠️ 中文译名在书里对不上时，**直接用英文名再查**（书里中英并列，英文最准）。\n` +
      `⚠️ 第三方内容（血族 / 拳斗士 / 克苏鲁等）**库里一条都没有**，不用再换词试。`
    );
  }

  if (hits.length > TOO_MANY_THRESHOLD) {
    return [`🔎 搜「${query}」：`, '', TOO_MANY_TEXT, '', `（命中 ${hits.length} 条）`].join('\n');
  }

  const labeled = labelWithBook(hits);
  const shown = labeled.slice(0, max);
  const lines = [`🔎 搜「${query}」：`, ''];
  shown.forEach((h, i) => {
    lines.push(`${i + 1}. ${h.label}`);
    if (showBook) lines.push(`   ${h.entry.sourceLine}`);
  });
  lines.push('');
  lines.push('输入序号数字查看内容');
  lines.push(labeled.length > max ? `—— 共 ${labeled.length} 条，只显示前 ${max} 条 ——` : `—— 共 ${labeled.length} 条 ——`);
  return lines.join('\n');
}

// ═══════════════ ⑥ 单条渲染 ═══════════════
//
// 保持 v1 的行为：
//   · 先出「字段卡」（法术环阶/学派、怪物 AC/HP/CR、物品稀有度…）
//   · 再出正文
//   · 有边栏就补在正文后面
//   · 父条目的子条目**只列菜单，不倒正文**（操作员 2026-11-06 纠正）

/** 各类条目在卡里要显示的字段（顺序即显示顺序） */
const CARD_FIELDS = {
  怪物: ['类型阵营', 'AC', 'HP', 'CR', '速度', '豁免', '技能', '感官', '语言'],
  法术: ['环阶', '学派', '施法时间', '施法距离', '成分', '持续时间', '职业'],
  魔法物品: ['稀有度', '类别', '需同调', '价格'],
  专长: ['先决条件', '重复选取'],
  子职: ['职业', '等级'],
  种族: ['体型', '速度', '属性'],
  背景: ['属性', '专长', '技能', '工具', '装备'],
  职业: ['生命骰', '主属性', '豁免熟练', '护甲熟练', '武器熟练', '工具熟练'],
};

/** 图标按 kind 分（沿用 v1 的视觉习惯） */
const KIND_ICON = {
  怪物: '🐉',
  法术: '🔮',
  魔法物品: '💎',
  专长: '🎯',
  子职: '🏅',
  种族: '🧬',
  背景: '📜',
  职业: '⚔️',
  规则: '📕',
  世界观: '🗺️',
  术语: '📖',
  载具: '🚢',
  超自然赠礼: '🌟',
};

/**
 * 折叠出处路径里的**尾部重复段**（2026-11-07 操作员要求）。
 *
 * ── 现场 ──────────────────────────────────────────────────────────────
 *   「7. 德鲁伊（玩家手册2024）」
 *   「   玩家手册2024 › 角色职业 › 德鲁伊 › 德鲁伊」   ← 末尾两个「德鲁伊」
 *
 * 操作员原话：「同名出处有子出处重名时能不能归结到一起？」
 *
 * ── 规则 ──────────────────────────────────────────────────────────────
 * 末段与它前一段**完全相同**时只留一个（`A › B › C › C` → `A › B › C`）。
 * 不做更激进的处理（比如把末段与书名重复的也去掉）—— 那是"猜"，
 * 会误伤 `… › 龙纹 › 龙纹专长` 这种**真的不同**的段。
 *
 * ⚠️ 这个函数必须**所有**出处渲染点都用上。2026-11-07 第一版只改了列表，
 *    条目详情页（`renderV2Entry`）漏了，操作员立刻在 `.bqs 掘地之爪` 抓到
 *    「珍稀 › 珍稀」还在 —— 见本次教训。
 */
export function tidyTrail(trail) {
  const raw = String(trail ?? '');
  if (!raw) return raw;
  const segs = raw.split(' › ');
  const out = [];
  for (const seg of segs) {
    const t = seg.trim();
    if (!t) continue;
    if (out.length && out[out.length - 1] === t) continue; // 相邻重复 → 折叠
    out.push(t);
  }
  return out.join(' › ');
}

/**
 * 卡里要显示的字段 → 每行一段。
 *
 * @param {object} e 条目
 * @param {'user'|'agent'} [audience] 给玩家看时收掉"导航性字段"
 *
 * 导航性字段（如 `属于`）：它只是"这条挂在哪个分类下"的提示，
 * 玩家看正文就够，写了反而像噪音。操作员 2026-11-07：
 * 「你看这里的『属于：珍稀』能不能对玩家去掉，玩家看不见这个也无所谓」
 * ⇒ 对玩家隐藏；**对她（agent）保留** —— 她要靠它判断这条归哪一类。
 */
/*
 * 导航性字段：只说明「这条挂在哪个分类下」，不是条目内容本身。
 *
 * 2026-11-07 操作员在 `.bqs 巫妖` → 1 → 3 看到「类型：数据卡」，问
 *   「这些是什么，对玩家来说是不是没必要出现」
 * —— 对，「类型：数据卡」对玩家完全是噪音。
 *
 * 类型 的实际取值：子职特性 241 / 职业特性 172 / 子职 50 / 话题 16 / 数据卡 15。
 * 全库 4316 条带这类字段。
 */
/*
 * 导航性字段：只说明「这条挂在哪个分类下」，不是条目内容本身。
 *
 * 2026-11-08 补 `职业` / `子职`：
 *   实测「3级：战斗激励」（子职）那行渲染成 `职业：吟游诗人　子职：剑咏者　类型：职业特性`，
 *   而标题已经写着「3级：战斗激励」、出处行也写着 `玩家手册2024 › 角色职业 › 吟游诗人`。
 *   全库这类 314 条（子职 221 / 职业 93），都是同一个病：
 *   `cardOf()` 末尾那段「其它没列进 order 的字段也带上」把它们全兜出来了。
 */
const NAV_FIELDS = new Set(['属于', '所属', '父条目', '上级', '类型', '职业', '子职', '类别', '主题']);

/**
 * 导航性字段**对所有视角都隐藏**（2026-11-07 第二次收紧）。
 *
 * 一开始我只对玩家隐藏、给 agent 留着，理由是"她可能靠它判断归类"。
 * 但实测她压根不需要 —— 出处行已经写明 `怪物图鉴2025 › 亡灵 › 巫妖`，
 * 而 `属于：巫妖` 只是把父条目名重复一遍；`类型：数据卡` 更是同义反复。
 *
 * 留着只会：① 占正文篇幅 ② 让她误以为这是条目内容的一部分。
 */

function cardOf(e, audience) {
  const f = e.fields && typeof e.fields === 'object' ? e.fields : {};
  const order = CARD_FIELDS[e.kind] ?? [];
  // 导航性字段一律不显示（见 NAV_FIELDS 上方的说明）
  const hideNav = true;
  const parts = [];
  for (const k of order) {
    /*
     * ⚠️ 主循环也要过 NAV_FIELDS（2026-11-08 修）。
     *
     * 原来只有下面「其它没列进 order 的字段」那段检查 NAV_FIELDS，
     * 而 `职业` / `子职` 恰好在 CARD_FIELDS 的 order 里 ——
     * 于是 `职业：吟游诗人` 从主循环漏了出来（实测 314 条子职/职业全中）。
     */
    if (NAV_FIELDS.has(k)) continue;
    const v = f[k];
    if (v === undefined || v === null || v === '') continue;
    parts.push(`${k}：${v}`);
  }
  // 六属性单独一行（v1 也这么排）
  if (f.属性 && typeof f.属性 === 'object') {
    const ab = Object.entries(f.属性).map(([k, v]) => `${k}${v}`).join(' ');
    if (ab) parts.push(ab);
  }
  // 其它没列进 order 的字段也带上（保底，不漏）
  for (const [k, v] of Object.entries(f)) {
    if (k === '属性' || order.includes(k)) continue;
    // 导航性字段对玩家隐藏（见 NAV_FIELDS 的说明）
    if (hideNav && NAV_FIELDS.has(k)) continue;
    if (v === undefined || v === null || v === '') continue;
    if (typeof v === 'object') continue;
    parts.push(`${k}：${v}`);
  }
  return parts;
}

export function renderV2Entry(e, opts = {}) {
  const db = loadV2();
  const icon = KIND_ICON[e.kind] ?? '📄';
  const lines = [];

  // 标题行：v1 的写法是「📇 【法术】火球术　Fireball」
  const en = e.titleEn ? `　${e.titleEn}` : '';
  lines.push(`${icon} 【${e.kind ?? '条目'}】${e.titleCn || '(无标题)'}${en}`);
  /*
   * 出处必须走 tidyTrail 折叠相邻重复段。
   *
   * ⚠️ 2026-11-07 教训：第一版只给**列表**加了 tidyTrail，漏了这里，
   *    操作员立刻在 `.bqs 掘地之爪` 看到「珍稀 › 珍稀」还在。
   *    **所有出处渲染点都要用**，不能只改一处。
   */
  lines.push(`　出处：${tidyTrail(e.sourceLine) || e.book || ''}`);
  /*
   * ⚠️ 这里**不写「这不是独立条目」这类说明**（2026-11-20 操作员裁定）。
   *
   * 我一度加过一行
   *   「（这不是独立条目：它的数据卡在「集群」那一页的正文里）」
   * 理由是"免得模型以为存在一只叫「集群」的怪"。
   *
   * 那是想多了，而且违反库里已有的教训：
   *   · 出处已经写着 `范·里希腾的鸦阁魔域指南 › 鸦阁怪物 › 集群`，
   *     正文就是那只怪的数据卡 —— 信息本来就够
   *   · 回执里加解释性的话，模型会**原样念给用户**
   *     （2026-11-11 已有先例：`renderFilterHits` 里那句
   *      「按结构化字段筛的完整清册」被原样复述，用户看不懂）
   *
   * ⇒ 只给数据。`__embeddedIn` 仍留在数据里供去重/判断用，不输出。
   */

  /*
   * 字段卡。
   *
   * ⚠️ 2026-11-07 修：**正文已经是数据卡原文时，对玩家不再印紧凑字段行**。
   *
   * 现场（操作员实测）：`.bqs 巫妖` → 1 → 3 打开「巫妖数据卡」，先出这一行：
   *   类型阵营：中型亡灵（法师），中立邪恶　AC：20　HP：315（42d8+126）　CR：21 …
   * 而紧接着的正文里本来就写着 AC 20 / HP 315 / CR 21 —— **同一信息印两遍**。
   *
   * 全库扫描：**965 条**属于这个情况（960 条是怪物，其余法术/世界观零星）。
   *
   * 判据要小心，不能一刀切：
   *   · 「丧尸」「妖鬼」这类**本体就是完整数据卡**（body 含 AC/HP）→ 字段行冗余，玩家不用看
   *   · 「巫妖」「巫妖命匣」这类**本体只有描述**（body 不含 AC/HP）→
   *     字段行是**唯一**给出 AC/HP 的地方，必须留着
   *
   * 对她（agent）仍然保留紧凑行 —— 她扫一眼就知道数值，不必读完整段正文。
   */
  /*
   * ── 紧凑字段行的显示判据（2026-11-08 重写）───────────────────────────
   *
   * 11-07 那版只看 `AC + HP` 两个键，于是只治了怪物。操作员随后报了两条反例：
   *   魔法物品「魂灵提灯」→「稀有度：珍稀　需同调：是　品类：奇物」
   *   法术    「魂灵提灯」→「环阶：五环　学派：死灵　施法时间：动作…法术成分：V、S」
   * 而这两条下面的 📖正文里，每个值都写着。
   *
   * 全库扫描（按「字段值能否在正文里找到」判）：
   *   怪物 1981/2031 (98%) · 魔法物品 616/650 (95%) · 法术 550/555 (99%)
   *   武器 35/35 · 护甲 10/10 · 技能 18/18 · 状态 15/15 · 动作 12/12 —— 全是同一类冗余
   *
   * 所以判据改成机械的：**逐个字段看它的值是否已在正文出现**。
   *   · 大部分都在 → 玩家不需要这一行（正文里都有）
   *   · 有相当一部分不在 → 那是有信息量的补充，留着
   *
   * 对她（agent）依旧保留整行 —— 她扫一眼就知道数值，不必读完整段正文。
   */
  const card = cardOf(e, opts.audience);
  const body = String(e.body ?? '');
  /** 字段值是否已出现在正文里（取前 12 字做探针，正文常有排版差异） */
  const valInBody = (v) => {
    const t = String(v ?? '').trim();
    if (!t) return true;              // 空值不算"有信息量"
    const probe = t.slice(0, Math.min(12, t.length));
    return body.includes(probe);
  };
  /*
   * 判定「这一行对玩家是冗余的」：
   *   收集字段值（对象值如 属性{} 跳过，它本来就不会进紧凑行），
   *   若 **≥ 一半的值已在正文出现** ⇒ 整行隐藏。
   * 用一半而不是全部，是因为正文常有格式差异（「需同调」正文写「需要调谐」之类），
   * 逐字命中率不会是 100%，但过半就足以说明这一行没有新信息。
   */
  /*
   * ⚠️ 2026-11-08 补一条「自我重复」判据：
   *
   * `类别：危害` 这种，值等于条目自己的 kind（标题已经写着【危害】），
   * 而正文是描述性散文、不含「危害」二字 ⇒ 原来按"值在不在正文"判会算作"有信息量"。
   * 实测危害类 5 条全部因此保留了那行纯冗余。
   *
   * 所以：值等于 kind / titleCn / titleEn 的，直接算已重复。
   */
  const selfStrings = [String(e.kind ?? ''), String(e.titleCn ?? ''), String(e.titleEn ?? '')]
    .filter((x) => x && x.length > 1);
  const valInBodyOrSelf = (v) => {
    const t = String(v ?? '').trim();
    if (!t) return true;
    if (selfStrings.some((x) => x === t)) return true;   // 就是在重复标题/类别
    /*
     * 宽松匹配（2026-11-08 补）：
     *
     * 实测「美杜莎之刃」正文写 `武器(任意剑)，极珍稀(需同调)`，
     * 字段是 `品类：武器（任意剑）` / `稀有度：极珍稀` —— 全角半角括号不一致，
     * 逐字探针命不中，于是整行被误判成"有信息量"留了下来。
     *
     * 所以再做一次**归一化**比较：去掉所有标点/空白/全角半角差异后看子串。
     */
    if (valInBody(v)) return true;
    const norm = (x) => String(x ?? '')
      .replace(/[（(]/g, '(').replace(/[）)]/g, ')')
      .replace(/[，,、]/g, ',')
      .replace(/[：:]/g, ':')
      .replace(/\s+/g, '');
    const nt = norm(t);
    if (nt.length < 2) return true;
    return norm(body).includes(nt);
  };
  const fieldVals = Object.entries(e.fields && typeof e.fields === 'object' ? e.fields : {})
    .filter(([k, v]) => !['属于', '类型', '父条目', '上级'].includes(k) && v !== null && typeof v !== 'object')
    .map(([, v]) => v);
  const dupRatio = fieldVals.length === 0
    ? 0
    : fieldVals.filter(valInBodyOrSelf).length / fieldVals.length;
  const cardRedundant = dupRatio >= 0.5;
  const showCard = card.length > 0 && !(opts.audience !== 'agent' && cardRedundant);
  if (showCard) lines.push(card.join('　'));

  lines.push('');
  lines.push('📖 【正文】');
  lines.push(e.body || '（这一条没有独立正文）');

  // 边栏
  if (db && opts.withSidebar !== false) {
    const sb = sidebarFor(e, db);
    if (sb) {
      lines.push('');
      lines.push(`📎 【${sb.title}】`);
      lines.push(sb.body);
    }
  }

  // 子条目菜单（只列名字）
  const kids = (e.children ?? []).filter(Boolean);
  if (kids.length && db) {
    const names = kids.map((c) => (typeof c === 'string' ? c : c.titleCn));
    lines.push('');
    lines.push(`↳ 这一条下面还有 ${names.length} 个小节：`);
    names.forEach((n, i) => lines.push(`${i + 1}. ${n}`));
    lines.push('');
    lines.push('输入序号继续查看，或输入 .bqs 重新搜索');
  }

  return lines.join('\n');
}

/**
 * 通过父条目 + 序号取子条目（1-based）。
 *
 * ── ⚠️ 位置兜底是个 bug（2026-12-09 用户实测报上来）──────────────
 *
 * 原文是：
 *
 *     const exact = db.entries.filter(e => e.parentId === 父id && e.titleCn === name);
 *     if (exact.length) return exact[0];
 *     const byParent = db.entries.filter(e => e.parentId === 父id);
 *     const pos = kids.indexOf(name);
 *     if (pos >= 0 && byParent[pos]) return byParent[pos];   // ← 这里
 *     return db.entries.find(e => e.titleCn === name) ?? null;
 *
 * **第 3 行按「序号位置」兜底，把名字和条目错配了。**
 *
 * 现场（用户报的，群聊 `.bqs 短棒`）：`武器.htm` 有 45 个武器条目，
 * `短棒.children` 是全部 44 个兄弟的名字（平级兄弟，见 doc·一百三十八）。
 * 而 `短棒` 真正的 `parentId` 子条目只有 5 个（武器表/简易近战武器/…）。
 *
 *     菜单第 2 项「武器熟练」 → byParent[1] = 简易近战武器   ← 名字和内容对不上
 *     菜单第 4 项「简易近战武器」→ 精确命中 = 简易近战武器
 *     ⇒ 第 2 项和第 4 项**输出完全一致**，用户「压根不知道为什么会这样写」
 *
 * 现场（私聊 `.bqs 吟游诗人` → 3 → 13）：
 *
 *     菜单第 13 项「生命值骰」→ byParent[12] 越界 → 落到全局同名
 *     ⇒ 打开了 `术语汇编 › 其他术语` 的通用「生命值骰」，
 *       而吟游诗人页自己的说法是「每吟游诗人等级 D8」——**父条目的原文说辞丢了**
 *
 * ── 现在的规则（2026-12-09 修）────────────────────────────────────
 *
 *   · 精确命中 `parentId + titleCn` ⇒ 返回
 *   · **找不到就返回 null**，让调用方明确告诉用户「该子条目不在本条目下」
 *
 * **宁可显示"找不到"，也不拿一个名字对不上的条目冒充。**
 * 用户看到的每一行都必须能追溯到它自己的名字。
 */
export function childOf(parentEntry, n) {
  const db = loadV2();
  if (!db) return null;
  const kids = (parentEntry.children ?? []).map((c) => (typeof c === 'string' ? c : c.titleCn));
  const name = kids[n - 1];
  if (!name) return null;

  /* ① 精确：父条目自己的子条目，且名字完全一致 */
  const exact = db.entries.filter((e) => e.parentId === parentEntry.id && e.titleCn === name);
  if (exact.length) return exact[0];

  /*
   * ② 同页同名兜底（2026-12-09 加，比"按位置"可靠得多）
   *
   * `children` 里的名字可能是**同页的兄弟条目**（平级兄弟那 407 项）。
   * 它们在索引里存在，只是 `parentId` 不指向本条目。这时按 **同 page + 同名** 取，
   * 拿到的确实是那个名字对应的条目 —— 至少**名字和内容是对的**。
   *
   * ⚠️ 只在同页里找。绝不跨页、绝不按位置。
   */
  const samePage = db.entries.filter(
    (e) => e.titleCn === name && String(e.page) === String(parentEntry.page) && String(e.id) !== String(parentEntry.id),
  );
  if (samePage.length) return samePage[0];

  /* ③ 找不到 ⇒ null（调用方会给出明确提示） */
  return null;
}
