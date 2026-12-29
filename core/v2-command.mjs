// @ts-nocheck
// v2 命令层：纯 .mjs，不参与 tsc 类型检查（与 legacy/dnd.js 同）
/**
 * v2 命令层（阶段5，2026-11-07）。
 *
 * ── 这一层补的是什么 ─────────────────────────────────────────────
 * `v2-search.mjs`（检索）+ `v2-render.mjs`（渲染）之后，还缺**命令语义**：
 *   · `runV2Batch`  ← v1 的 `runDndBatch`（531 行）
 *   · `runV2`       ← v1 的 `runDndInner` + `runDnd`（580 行 + 40 行）
 * 也就是「一次查多个词」「搜索 → 列表 → 序号 → 打开 → 翻页 → 全文」这整套交互。
 *
 * ── 为什么能只有 v1 的三分之一 ───────────────────────────────────
 * v1 那一千一百行里，**大半不是交互逻辑，是在补数据的形状缺口**：
 *   · hidx / cards / tree 三套索引要分别解析（`relOfHit`、`hi`/`fi`/`inlineLabel`）
 *   · 正文要按标题位置从 text.bin 里现场切（`openHead` / `openEmbed` / `pushEntryBody`）
 *   · 小标题的正文还藏在页面里，要 `hsExtra` 兜底、要 `titlesOfRel` 反查
 *   · 每次都先「搜一次拿编号 → 再打开一次拿正文」两步
 * v2 条目自带 `body` / `fields` / `parentId` / `children` / `page`，
 * 上面那些**全都不需要了**。剩下的只有交互状态机本身 —— 这才是真正要写的东西。
 *
 * ── 行为对齐的底线（这些规矩都是实测踩出来的，一条都不能丢）──────
 *   ① 批量只服务 agent 通道 → 要过滤封禁书（`isAgentBannedBook`）
 *   ② 同一个词换写法查多遍 → 归一化后只查一次
 *   ③ `memory` 跨调用记忆：查过的词不再重查，但要带上「上次查到的是什么」
 *   ④ 正文闸：空壳不给、`标题必须是查询词` 才给、同一条正文只给一次
 *   ⑤ 会话状态 30 秒过期 → **悄悄清掉**，回复里一个「过期」的字都不许有
 *   ⑥ `audience === 'agent'` 才给判读提示；`user` 只给人话
 */
import { searchV2, TOO_MANY_THRESHOLD, TOO_MANY_TEXT } from './v2-search.mjs';
/*
 * 全文检索（正文命中，只给位置）—— CHM 式。
 *
 * ⚠️ **只在 `audience === 'agent'` 且标题零命中时**调用。
 *    用户 `.bqs` 永远只搜标题，一个字都不能变（操作员 2026-11-06 要求）。
 *    设计依据见 `docs/索引重建-子代理任务书-v1.md` §6.3~6.4。
 */
import { searchBody, renderBodyHits } from './v2-fulltext.mjs';
/*
 * 效果 tag（功能性查询）—— 与全文检索互补：
 *   tag 精确（按效果语义过滤） / 全文检索召回（把相关条目捞出来）
 * 实测 Q1「增加法术攻击」全文 534 条 → tag 14 条（97% 噪音）。
 */
import { searchByTag, renderTagHits, loadTags } from './v2-tags.mjs';
/*
 * 结构化字段筛选（2026-11-11）—— 方法来自不全书 CHM 的万兽/万器/万法速查表：
 * 把筛选维度压进行属性，按分词包含判断。**只对 agent 通道开放**。
 */
import { filterEntries, filterFacets, renderFilterHits, renderFacets } from './v2-filter.mjs';
import { TAXONOMY } from './dnd-tag-taxonomy.mjs';
import {
  // ⚠️ `loadV2` 必须从 **v2-render** 取，不是 v2-search：
  //    两个模块各有一份同名缓存，v2-search 那份只有 `{entries, searchable, file}`，
  //    **没有 `byPage` / `byId`** —— 「全文」要按页取正文，拿错那份就是
  //    `Cannot read properties of undefined (reading 'get')`（原样踩过一次）。
  loadV2,
  isAgentBannedBook,
  labelWithBook,
  chunkText,
  renderV2Entry,
  childOf,
  // 出处折叠（列表与详情页**共用**；别在本地再写一份，见 v2-render 里的说明）
  tidyTrail,
} from './v2-render.mjs';

// ═══════════════════ 常量（与 v1 对齐，测试/外部要靠它们）═══════════════════
export const PAGE_SIZE = 10; // 每页条数
export const LIST_MAX = 30; // 一层/一屏最多列多少条
export const ARG_MAX = 32; // 关键词长度上限（超了基本是误把一句话丢进来）
export const STATE_TTL = 30_000; // 会话状态有效期（用户指定 30 秒）
export const MAX_SESSIONS = 200;
export const FULL_CHUNK = 1000; // 单段正文上限（平台单条上限）
export const FULL_PART_MAX = 4; // 一次「全文」最多给几段
export const MAX_BATCH_TERMS = 12; // 一次批量最多几个词
export const BODIES_DEFAULT = 3;
export const BODIES_MAX = 5;
export const MAX_CHARS_DEFAULT = 12_000;
/*
 * 正文短于这个字数 = 空壳，不占正文配额。
 *
 * ── 为什么从 30 降到 3（2026-11-10，实测事故）───────────────────────
 *
 * 操作员问「玩家手册有哪些护甲隐匿有劣势」，她回「重甲那几件取不到正文」。
 *
 * 查证：`环甲` 的正文是「环甲Ring Mail　14　—　劣势　40磅　30GP」——
 * **28 字**，是货真价实的表格行，却因为 `28 < 30` 被当成空壳**丢弃**，
 * 一条正文都不给。目测重甲四件里 `环甲`(28)/`链甲`(32)/`板条甲`(?)/`板甲`(35)，
 * 最缺信息的 `环甲` 恰好被卡掉。
 *
 * 全库实测：正文 <30 字的有 **354 条**，最短的 5 字（「金龙走水！」）；
 * **这些全是真实内容**，不是占位 —— 真正由程序生成的占位在构建期
 * 已被 `scripts/remove-placeholders.mjs` 清掉了，运行时这道闸是多余的。
 *
 * 现在只留 3：挡住正文为空的畸形条目，不再按长度猜真假。
 */
export const THIN_BODY = 3;

/** 超过这个命中数就判定「查询太宽泛」并给判读提示（v1 同一个数） */
const VAGUE_HIT_THRESHOLD = 50;

const HOWTO = '输入序号数字查看内容';

/** 给模型的一句话：这两本书为什么不能查（玩家问起时她要能照这个口径说）。 */
const AGENT_BANNED_BOOK_NOTE =
  '《吸血鬼：避世潜藏-血之缚》与《拳斗士》质量太差，载入只会污染知识库 —— '
  + '这两个不允许你查。玩家要的话让他自己敲 .bqs。';

// ═══════════════════ 文本工具（从 v1 移植，语义不变）═══════════════════
const PUNCT_RE =
  /[\s\u3000·・.,，。、;；:：!！?？"'“”‘’()（）\[\]【】{}｛｝<>《》〈〉「」『』/\\|~～\-—–_+*&#@$%^`]/g;

/** 比对用的归一化：折全半角 + 小写 + 去所有标点空白 */
export function normKey(s) {
  return String(s ?? '').normalize('NFKC').toLowerCase().replace(PUNCT_RE, '');
}

/** 显示用：只折全半角 + 收空白 */
export function tidy(s) {
  return String(s ?? '').normalize('NFKC').replace(/\s+/g, ' ').trim();
}

// ═══ 指令解析（2026-11-11 从 v1 搬入）═══════════════════════════════
//
// ── 为什么搬到这里 ────────────────────────────────────────────────
//
// 操作员问：「parseDndCommand 这三个函数还留在 bot 里 —— 重写，
//             或者说如果它的运行和 v1 没什么关系，那直接搬到 v2 可以吗？」
//
// 核查结论：**跟 v1 的数据零关系**，就是两个正则 + 字符串处理：
//   · parseDndCommand  只认前缀（`.bqs` / `.不全书` / `!` `／` `/ ` `。`）
//   · parseBareNumber  只认「整条消息就是一个 1~3 位数字」
// 所以直接搬过来，**一行逻辑都没改**。
//
// 第三个 `hasLiveList` 与 v1 的会话状态绑定，已有等价物 `hasLiveListV2`（上面），
// 不搬。
//
// ⚠️ 正则里的前缀集合是**契约**（和 help/dice 等指令同一口径），
//    改它等于改用户习惯，别顺手动。

/** `.bqs xxx`（带前缀）。`。` 全角句号、`！`、`／`、`/` 都认。 */
const RE_DND = /^[.。!／/]\s*(?:bqs|不全书)(?:[\s\u3000]+([\s\S]*))?$/i;
/** 裸写法（无前缀的 `bqs xxx`）—— 只在被 @ / 单聊时才认，与裸 help 同口径 */
const RE_BARE = /^(?:bqs|不全书)(?:[\s\u3000]+([\s\S]*))?$/i;

/**
 * 这条消息是不是 `.bqs` 指令。
 * @param {string} rawText
 * @param {{allowBare?: boolean}} [opts]
 * @returns {{arg: string} | null}
 */
export function parseDndCommand(rawText, { allowBare = false } = {}) {
  const t = tidy(rawText);
  let m = RE_DND.exec(t);
  if (!m && allowBare) m = RE_BARE.exec(t);
  if (!m) return null;
  return { arg: tidy(m[1] ?? '') };
}

/**
 * 这条消息是不是一个**裸数字**（整条就是一个 1~3 位十进制数）。
 *
 * ⚠️ 判据刻意收得极窄（这是本功能最容易出事的地方）：
 *   只认 `1` / `12` —— 以下**一律不认**：
 *     `1个`、`我要1`、`1+2`、`+1`、`-1`、`1.5`、`一`、全角 `１`、`.1`、`!1`
 *   用**原始文本**判、不走 tidy()：tidy 会折全半角、剥标点，
 *   `1.5` 会被揉成 `15` —— 那正好是我们要拒绝的东西。
 *
 * @returns {number | null}
 */
const RE_BARE_NUMBER = /^[0-9]{1,3}$/;
export function parseBareNumber(rawText) {
  const t = String(rawText ?? '').trim();
  return RE_BARE_NUMBER.test(t) ? Number(t) : null;
}

/** 砍到 n 个字，超了加省略号 */
function clip(s, n = 60) {
  const t = tidy(s);
  return t.length <= n ? t : `${t.slice(0, n - 1)}…`;
}

// ═══════════════════ 会话状态（只存内存，按会话隔开）═══════════════════
const sessions = new Map();

function clearState(s) {
  s.hits = [];
  s.current = null;
  s.query = '';
  s.page = 1;
  s.total = 0;
  s.listKind = '';
  s.shownMax = 0;
  s.pendingFull = null;
}

/** 取（或建）某个会话的状态。⚠️ 进门就把 `at` 刷成现在，所以 `idleMs` 必须先问。 */
export function sessionState(key) {
  const k = String(key ?? '');
  let s = sessions.get(k);
  if (!s) {
    s = {
      key: k,
      hits: [],
      page: 1,
      total: 0,
      query: '',
      current: null,
      listKind: '',
      shownMax: 0,
      pendingFull: null,
      audience: 'user',
      at: Date.now(),
    };
    sessions.set(k, s);
    if (sessions.size > MAX_SESSIONS) {
      const oldest = sessions.keys().next().value;
      if (oldest !== k) sessions.delete(oldest);
    }
  }
  s.at = Date.now();
  return s;
}

/** 只给测试用：清空所有会话状态 */
export function resetV2Sessions() {
  sessions.clear();
}

/** 这次进来之前这个会话闲了多久（毫秒）。⚠️ 必须在 sessionState() 之前问。 */
export function idleMs(key, now = Date.now()) {
  const s = sessions.get(String(key ?? ''));
  return s?.at ? Math.max(0, now - s.at) : 0;
}

/**
 * 会话里是否有一张活着的编号表（裸数字拦截用，等价 v1 的 `hasLiveList`）。
 *
 * ⚠️ **这是 v2 上线时真实漏掉的功能**（操作员 2026-11-07 实测报的）：
 *    他敲 `.bqs 异种龙纹` 出了列表，再敲数字 → **没有任何响应**。
 *
 *    根因：`dnd/bare.ts` 的 `matchBareNumber` 用的是 **v1 的 hasLiveList**，
 *    而 v2 的列表状态存在 v2-command 自己的 `sessions` 里 —— v1 那边是空的，
 *    于是判定"没有活列表" → 数字不被接管 → 当普通聊天消息发出去 → 无人响应。
 *
 * 判据必须与 runV2Inner 的数字分支**同源**，否则会出现"说有列表、打过去却说没有"。
 */
export function hasLiveListV2(sessionKey, now = Date.now()) {
  const st = sessions.get(String(sessionKey ?? ''));
  if (!st) return false;
  if (now - (st.at ?? 0) > STATE_TTL) return false;
  return Array.isArray(st.hits) && st.hits.length > 0;
}

/**
 * 裸数字入口（等价 v1 的 `runDndBareNumber`）。
 *
 * 转成 `.bqs <n>` 走同一条 `runV2` —— 行为与显式指令完全一致
 * （含"超范围"那句提示：用户打 25 而表里只有 19 条时要说清楚）。
 */
export function runV2BareNumber(rawText, o = {}) {
  const t = String(rawText ?? '').trim();
  if (!/^[1-9][0-9]?$/.test(t)) return null;
  if (!hasLiveListV2(o.sessionKey)) return null;
  return runV2({ ...o, arg: t });
}

/**
 * 超时闸：**悄悄清掉状态**，然后照常往下走。
 *
 * ⚠️ v1 的历史教训（用户原话）：「其实这话根本没必要…直接下次 .dnd 又是个全新搜索
 *    就好了，不要有任何提示。玩家们能理解这个超时自动返回的机制。」
 *    ⇒ 这里只做「把这一屏清掉」这一个副作用，**绝不 return 一句"已过期"**。
 *    用户打了 `.bqs 1` 而又刚好过期 → 落到数字分支那句**通用**的
 *    「现在没有可选的列表」，那句话本身不提时间。
 */
function expireIfIdle(key) {
  const idle = idleMs(key);
  const s = sessionState(key);
  if (idle > STATE_TTL) clearState(s);
  return s;
}

// ═══════════════════ 小工具：正文抽取 ═══════════════════

/**
 * 抽出正文里的**内嵌子选项**（从 v1 `subOptionsOf` 移植）。
 *
 * 为什么需要：PHB2024 的「2级：引导神力」只有一条条目，它的子选项
 * （神圣火花 / 驱散亡灵）**没有独立条目**，而是藏在正文里，
 * 格式是 `神圣火花Divine Spark。以一个魔法动作…`。
 * 不把这段抽出来单列一行，她会以为"库里没有这些选项"，换个词再查，循环 6 次。
 *
 * 判据刻意保守：只认「2~10 个汉字 + 英文开头大写 + … + 句号」这种**段首定义**。
 */
export function subOptionsOf(body, limit = 10) {
  const text = String(body ?? '');
  if (!text) return [];
  const out = [];
  const seen = new Set();
  const re = /^([\u4e00-\u9fa5·]{2,10})([A-Z][A-Za-z'’\-\s]{2,40})。/gm;
  let m;
  while ((m = re.exec(text)) !== null) {
    const cn = m[1].trim();
    const en = m[2].trim().replace(/\s+/g, ' ');
    if (!cn || seen.has(cn)) continue;
    if (en.length < 3 || /[\u4e00-\u9fa5]/.test(en)) continue;
    if (/^(该|其|此|这|那|当|如|若|则|并|且|而|也|都|还|就|但)$/.test(cn.slice(0, 1))) continue;
    seen.add(cn);
    out.push(`${cn} ${en}`);
    if (out.length >= limit) break;
  }
  return out;
}

/**
 * 从正文里抽**可跟的交叉引用**（方案 C，从 v1 `crossRefsOf` 移植）。
 *
 * ⚠️ 先记住结论：收益比预期小得多。v1 抽样 346 条正文，**只有 2%** 含显式交叉引用，
 *    且多数还是「参照下方表格」这种页内指引。所以这里**只抽提示、绝不自动多跳** ——
 *    为了 2% 的情况付出 98% 的复杂度是错的。
 *
 * 判据：只认「见「X」/参见《X》/详见「X」」且 X 在 v2 库里**真能搜到**才算数。
 */
export function crossRefsOf(body, search = searchV2) {
  const text = String(body ?? '');
  if (!text) return [];
  const re = /(?:参见|参阅|参照|详见|另见|见)\s*[「『《]([^」』》\n]{2,24})[」』》]/g;
  const out = [];
  let m;
  while ((m = re.exec(text)) !== null) {
    const t = m[1].trim();
    if (!t) continue;
    if (!(search(t) ?? []).length) continue;
    if (!out.includes(t)) out.push(t);
    if (out.length >= 4) break;
  }
  return out;
}

/**
 * 「全文」后面跟的像不像**句子**（从 v1 `looksLikeSentence` 移植）。
 *
 * 事故：实测第 7 题模型为了找「预备动作」，连发三次
 *   `全文 一个被预备的动作可以在敌` → 3256 字 ≈ 2035 token
 * 每次都把一整页倒进上下文，而且拿到的多半是无关内容 —— 比"查不到"更糟，
 * 它把有用的上下文挤掉了。只在 agent 通道拦（用户自己敲是他的自由）。
 *
 * ⚠️ **不拿冒号当判据**：真实条目名大量带冒号（`2级：动作如潮`、`壁垒：火`）。
 */
export function looksLikeSentence(arg) {
  const a = tidy(arg);
  if (!a) return false;
  if (a.length > 12) return true;
  if (/(的|了|在|可以|能不能|怎么|如何|如果|当|被|把)/.test(a) && a.length > 6) return true;
  return false;
}

/**
 * 把"一整句话"拆成若干个像**条目名**的候选（从 v1 `keywordCandidates` 移植）。
 *
 * 为什么需要：查书的是**模型**，它会写「陷入昏迷 Falling Unconscious」
 * 「5e2024 的睡眠状态是什么」。硬拒没意义 —— 拆成候选一个个试才可能命中。
 */
export function keywordCandidates(raw) {
  const STOP =
    /^(请问|查一下|查查|查|帮我|告诉我|我问一下|我问问|问一下)|(是什么|是啥|什么意思|什么效果|怎么算|怎么样|多少|吗|呢|啊|吧|的效果|效果|的规则|规则)$/g;
  const out = [];
  const push = (v) => {
    const x = String(v ?? '')
      .replace(/[「」【】〔〕（）()[\]<>《》"'“”‘’，,。.!！?？:：;；、|｜/\\]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (!x) return;
    for (const part of x.split(' ')) {
      const t = part.trim().replace(/^(的|了|是|在|和|与|关于)/, '').trim();
      if (t.length >= 1 && t.length <= ARG_MAX && !out.includes(t)) out.push(t);
    }
  };
  const s = String(raw ?? '').trim();
  let noStop = s;
  for (let i = 0; i < 4; i += 1) noStop = noStop.replace(STOP, ' ').replace(/\s+/g, ' ').trim();
  push(noStop);
  const cjk = (noStop.match(/[\u4e00-\u9fa5·]+/g) ?? []).join(' ');
  const ascii = (noStop.match(/[A-Za-z][A-Za-z'’\- ]*/g) ?? []).join(' ');
  push(cjk);
  push(ascii);
  push(s);
  for (const base of [cjk, noStop]) {
    const t = String(base ?? '').trim();
    for (const n of [12, 8, 6, 4, 2]) if (t.length > n) push(t.slice(0, n));
  }
  return out.slice(0, 14);
}

// ═══════════════════ 检索包一层：变体回退 ═══════════════════

/**
 * 一次检索 + **逐级放松**的变体回退。
 *
 * v1 的判据是「首条命中 score > 2 才算真命中」，v2 的对应物是 `_tier`：
 *   档 0 全等 / 档 1 标题包含 / 档 2 查询包含标题（v1 的"近似命中"）
 * ⇒ **档 0、1 算真命中，档 2 只当兜底。**
 *
 * 变体顺序与 v1 完全一致，尤其是这两条踩出来的规矩：
 *   · **括号必须先去再按分隔符切** —— 先切的话「战士-附灵（胧忆岛）」会被 '-'
 *     切成「战士」+「附灵（胧忆岛）」，「战士-附灵」这个正确形态就丢了。
 *   · 采纳了弱命中**继续找**，直到出现档 0 才收工；弱的那个先留着当兜底。
 */
function searchWithVariants(arg) {
  const variants = [arg];
  const firstBracket = arg.search(/[（(]/);
  if (firstBracket > 0) variants.push(arg.slice(0, firstBracket).trim());
  const noParen = arg.replace(/[（(][^（）()]*[)）]/g, ' ').trim();
  if (noParen) variants.push(noParen);
  for (const piece of noParen.split(/[·・\-—–_/／>.]+/).map((x) => x.trim()).filter(Boolean)) {
    variants.push(piece);
  }
  /*
   * ── 中文复合词（v1 2026-11-02 加）──────────────────────────────
   * `敏捷豁免` / `力量检定` / `火焰伤害` 这类词在书里**不是条目标题**，
   * 而是"属性/伤害类型 + 通用规则"拼起来的说法。
   * 判据：以「属性六项 / 常见伤害类型」开头、后面还跟着 2 个字以上 →
   * 把前缀剥掉，用剩下的部分再试一次。
   */
  const COMPOUND_PREFIX =
    /^(力量|敏捷|体质|智力|感知|魅力|火焰|冰冻|闪电|雷鸣|毒素|强酸|光耀|黯蚀|心灵|力场|钝击|穿刺|挥砍)/;
  const mCompound = COMPOUND_PREFIX.exec(noParen);
  if (mCompound && noParen.length > mCompound[1].length + 1) {
    variants.push(noParen.slice(mCompound[1].length));
  }

  const seenV = new Set();
  const tried = [];
  let picked = null;
  for (const v of variants) {
    if (!v || seenV.has(v)) continue;
    seenV.add(v);
    tried.push(v);
    const hits = realHits(searchV2(v) ?? [], v);
    if (!hits.length) continue;
    const best = Math.min(...hits.map((h) => h._tier ?? 9));
    if (best <= 1) {
      if (!picked || picked.weak) picked = { v, hits, weak: false };
      if (best === 0) break; // 档 0 = 强命中，收工
    } else if (!picked) {
      picked = { v, hits, weak: true }; // 档 2 兜底：总比"没搜到"强
    }
  }
  return { picked, tried };
}

/**
 * 把 v2 的「档 2」（查询包含标题）里**明显是误伤**的挡掉。
 *
 * ── 为什么需要这一道（v1 的同款规则叫「近似命中」）──────────────────
 * v2 检索的档 2 判据是 `查询.includes(标题)`。它在两种截然不同的情况下都会触发：
 *
 *   ① **同一个东西换写法**（这是档 2 存在的意义）
 *        倒地Prone → 标题「倒地」，残差 `prone`
 *        火球术（2024） → 标题「火球术」，残差 `2024`
 *        Fireball 火球术 → 标题「火球术」，残差 `fireball`
 *      ⇒ 残差是**洋文/数字**，说明用户在条目名后面加了个"副名/年份"标注。
 *
 *   ② **两个概念拼起来**（这是误伤，必须挡）
 *        魅惑人类 → 标题「人类」，残差「魅惑」   ← 用户问的是魅惑术，不是人类
 *        治疗真言 → 标题「治疗」，残差「真言」
 *        守护闪光 → 标题「守护」，残差「闪光」
 *      ⇒ 残差是**中文**，说明查询是"词A + 词B"，**组成词不等于答案**。
 *        这类该走**变体回退**（`COMPOUND_PREFIX` 剥前缀 / 按分隔符切），
 *        那正是 v1 的做法：`敏捷豁免` 在 v1 里也是 0 命中 → 剥掉「敏捷」再查「豁免」。
 *
 * ── 判据 ────────────────────────────────────────────────────────────
 * **档 2 只在"残差里没有中文"时才算命中。**
 *
 * 实测分辨力（11 个好例子 / 11 个坏例子）：
 *   该保留的修饰写法 5/5 全留（倒地Prone / 倒地 Prone / 火球术（2024）/ Fireball 火球术 / Sleep 睡眠术）
 *   该挡的复合词   11/11 全挡（魅惑人类 / 治疗真言 / 守护闪光 / 敏捷豁免 / 力量检定 …）
 *
 * ⚠️ 被挡掉的会被丢回 v1 的同一套路径（拆词 / COMPOUND_PREFIX / 英文名提示），
 *    不会变成"没搜到"。
 */
function realHits(hits, query) {
  if (!hits.length) return hits;
  const qk = normKey(query);
  return hits.filter((h) => {
    if ((h._tier ?? 9) <= 1) return true;
    const tk = normKey(h.titleCn);
    if (!tk) return false;
    const at = qk.indexOf(tk);
    // titleCn 不是查询的子串（理论上档 2 不会这样，兜底当可选）
    if (at < 0) return true;
    const residual = qk.slice(0, at) + qk.slice(at + tk.length);
    return !/[\u4e00-\u9fa5]/.test(residual);
  });
}

/**
 * 库里跟这个词**写法最接近**的条目名（查不到时把正确写法摆给她看）。
 *
 * v1 用二元组（bigram）重合度而不是编辑距离 —— 中文短词上 bigram 更稳：
 *   「保全生命」vs「维持生命」共享「生命」、「引导打击」vs「导引打击」共享「导打击」。
 * 只在 agent 通道给（用户那一屏保持原样，别塞噪音）。
 */
export function nearTitles(term, limit = 6) {
  const db = loadV2();
  if (!db) return [];
  const q = String(term ?? '').replace(/\s+/g, '');
  if (q.length < 2) return [];

  /*
   * ── 英文名命中优先（2026-11-11 加的，修一个真 bug）────────────────────
   *
   * 现场：她查「信仰之盾 Shield of Faith」，书里叫「**虔诚护盾**」。
   * 中文二元组完全不重合（信仰之盾 vs 虔诚护盾 只共享「护盾」两字），
   * 所以只按中文算分，`虔诚护盾` 排不到前面 —— 她只看到
   * 「Shield → 34 条 盾牌/护盾术」和「Faith → 9 条 信仰根基」，
   * 于是得出结论「书库搜不到，2024 大概率没这法术」，**发到群里**。
   *
   * 但那个词条的英文名就是 `Shield of Faith` —— 一字不差。
   * ⇒ 先把查询里的**英文部分**拿去比 `titleEn`，命中就直接排最前。
   *
   * 这一步比中文模糊匹配可靠得多：译名可以变（信仰之盾/虔诚护盾），
   * 但英文原名不会。
   */
  const latin = (s) => {
    const m = String(s ?? '').match(/[A-Za-z][A-Za-z0-9'’\-\s:]{2,}/g);
    return m ? m.map((x) => x.trim().toLowerCase()).filter((x) => x.length >= 3) : [];
  };
  const qLatin = latin(term);
  const enHits = [];
  if (qLatin.length) {
    for (const e of db.searchable) {
      const te = String(e.titleEn ?? '').toLowerCase();
      if (!te) continue;
      /* 查询里的英文串整个出现在英文标题里（或反过来）就算命中 */
      for (const w of qLatin) {
        if (te.includes(w) || w.includes(te)) {
          enHits.push({ t: String(e.titleCn ?? '').replace(/\s+/g, ''), en: String(e.titleEn ?? '') });
          break;
        }
      }
    }
  }
  if (enHits.length) {
    /* 英文命中直接返回，不再算中文分 —— 那一定是本人 */
    const uniq = [];
    const seenEn = new Set();
    for (const h of enHits) {
      if (!h.t || seenEn.has(h.t)) continue;
      seenEn.add(h.t);
      uniq.push(h);
      if (uniq.length >= limit) break;
    }
    if (uniq.length) return uniq.map((h) => h.t);
  }

  const grams = (t) => {
    const x = String(t ?? '').replace(/\s+/g, '');
    if (x.length < 2) return new Set([x]);
    const out = new Set();
    for (let i = 0; i + 1 <= x.length - 1; i += 1) out.add(x.slice(i, i + 2));
    return out;
  };
  const qg = grams(q);
  if (!qg.size) return [];

  const scored = [];
  const seen = new Set();
  for (const e of db.searchable) {
    const t = String(e.titleCn ?? '').replace(/\s+/g, '');
    // ⚠️ 跳过带「N级：」前缀的长标题之外，还要跳过重名（同名只算一次）
    if (!t || t.length > 24 || seen.has(t)) continue;
    seen.add(t);
    const tg = grams(t);
    if (!tg.size) continue;
    let inter = 0;
    for (const g of qg) if (tg.has(g)) inter += 1;
    const cover = inter / qg.size;
    /*
     * ⚠️ 阈值 0.2，不是 0.34。
     *
     * 中文四字词只有 3 个二元组，共享 1 个就是 33%；但「保全生命」vs「维持生命」
     * **只共享 1 个（生命）** —— 那正是要的答案。太严会把正确答案一起筛掉
     * （v1 实测 0.34 时一条都不给）。
     */
    if (cover < 0.2) continue;
    /*
     * 权重（v1 2026-11-03 调过一版，原样照抄）：
     *   · cover   —— 查询词有多少二元组被标题覆盖（主判据）
     *   · tail    —— **结尾那个二元组**是否命中。中文译名差异常在**前半**
     *                （保全生命/维持生命 共享「生命」，引导打击/导引打击 共享「打击」），
     *                所以结尾对上了通常就是同一个东西。
     *   · lenPen  —— 长度差，权重放小（0.15），否则短词会被长标题压掉。
     */
    const tail = q.slice(-2);
    const tailHit = tg.has(tail) ? 1 : 0;
    const lenPen = Math.abs(t.length - q.length) / Math.max(q.length, t.length);
    scored.push({ t, score: cover * 1.0 + tailHit * 0.5 - lenPen * 0.15 });
  }
  scored.sort((a, b) => b.score - a.score || a.t.length - b.t.length);
  // 去掉互相包含的重复
  const out = [];
  for (const { t } of scored) {
    if (out.some((o) => o.includes(t) || t.includes(o))) continue;
    out.push(t);
    if (out.length >= limit) break;
  }
  return out;
}

// ═══════════════════ 列表 / 单条 / 状态屏 ═══════════════════

/**
 * 一屏列表（搜索结果）。
 *
 * ⚠️ 这里**没有直接调 `renderV2List`**，因为命令层有三件事它不知道：
 *   ① 翻页（一次 10 条，页码要跟着 `s.page` 走）
 *   ② audience 分叉（超 30 条：**用户**一条都不列；**她**要保留判读提示）
 *   ③ 封禁书过滤后的编号对齐
 * `renderV2List` 仍然是给外部/简单场景用的公开渲染器，两者共用 `labelWithBook`。
 */
function renderHitList(s, lines) {
  s.listKind = 'hits';
  s.shownMax = 0;
  s.pendingFull = null;

  // ① 封禁书：只对 agent 通道摘掉（「只禁模型、不禁玩家」）
  if (s.audience === 'agent') {
    const kept = s.hits.filter((h) => !isAgentBannedBook(h));
    if (kept.length !== s.hits.length) {
      s.hits = kept;
      s.total = kept.length;
      if (!kept.length) {
        /*
         * ⚠️ 全被过滤光时**必须明说原因**，不能落进「没搜到」那条通用文案 ——
         * 否则模型会以为"库里根本没有"，换个词继续找，白烧几轮。
         */
        lines.push(`🔎 「${s.query}」只在已封禁的书里出现过，跳过。`);
        lines.push('');
        lines.push(AGENT_BANNED_BOOK_NOTE);
        s.listKind = '';
        return lines;
      }
      lines.push('（有命中的条目属于已封禁的书，已跳过。）');
    }
  }

  /*
   * ② 结果过多时**只列最相关的一页**，不再「一条都不列」（2026-11-10 改）。
   *
   * ── 为什么改 ──────────────────────────────────────────────────
   * 操作员问「列出所有简易近战和军用近战武器表」。
   * 他敲 `.bqs 武器`，命中 75 条 → 原来**一条都不列**，只回「匹配条目过多」，
   * 于是**连那个带整张武器表的父条目都选不到**（精确匹配的「武器」其实排在
   * 第 3 位，装备页那条）。用户被卡在「太多」这一步，连缩小范围的机会都没有。
   *
   * ── 现在怎么做 ────────────────────────────────────────────────
   * 仍然不列 75 条（那确实太吵、也浪费 token），但**列最相关的前 PAGE_SIZE 条**：
   * 精确匹配天然排在前面，所以想要的那个条目依然点得到；
   * 不够再靠「换更具体的词」缩小。
   *
   * 这保留了「不要倒一堆」的初衷，同时修掉了「够不着」的问题。
   */
  if (s.audience !== 'agent' && (s.total ?? 0) > TOO_MANY_THRESHOLD) {
    const totalAll = s.total;
    s.hits = s.hits.slice(0, PAGE_SIZE);
    s.total = s.hits.length;
    lines.push(`（命中 ${totalAll} 条，太多，只列最相关的 ${s.hits.length} 条）`);
    lines.push(TOO_MANY_TEXT.replace('。', ' —— 换更具体的词可以缩小范围。'));
    lines.push('');
  }

  const start = (s.page - 1) * PAGE_SIZE;
  const page = s.hits.slice(start, start + PAGE_SIZE);
  /*
   * ⚠️ **逐条列表不补书名括号**（2026-11-07 操作员最终定案）。
   *
   * ── 括号是给谁用的（查清了来历，交接语没记，但测试头写了）──────────
   * `dnd-book-label.test.ts` 开头原文：
   *   「现场（`.bqs 护甲`）：**候选清单**里 `护甲 Armor` 出现两次，一模一样…
   *     这些不能去重（出处不同，删掉就少一个选项），所以改成「第 2 次起补注书名」」
   *
   * 注意「**候选清单**」四个字 —— 它指的是批量接口那一行：
   *   `候选：1. 护甲 … ｜ 4. 护甲Armor ｜ 5. 护甲 Armor（城主指南2024） ｜ …`
   * 整行挤在**一行里、没有出处行**，不补书名真的分不清 → **那里要括号**。
   *
   * ── 为什么这里不要 ────────────────────────────────────────────────
   * 逐条列表每条**下面本来就有出处行**：
   *   `2. 异种龙纹（艾伯伦：奇械锻炉）`
   *   `   艾伯伦:奇械锻炉 › 第二章 › 龙纹`      ← 出处已经把话说完了
   * 括号里再写一遍书名 = 同一信息印两遍，还给标题添噪音。
   *
   * 操作员原话：「如果完全去掉括号呢？反正下面有出处行，是不是也一样？」
   * —— 一样，而且更干净。v1 的逐条列表本来就是这个形态（只有出处行、无括号）。
   *
   * ⇒ 结论：**v2 移植时把"批量候选"的规则误用到了逐条列表上，这里改回 v1 的形态。**
   *    批量接口（下方 `runV2Batch`）继续用 `labelWithBook`，那里的括号是对的。
   */
  page.forEach((h, i) => {
    const n = start + i + 1;
    lines.push(`${n}. ${h.titleCn}`);
    if (h.sourceLine) lines.push(`   ${clip(tidyTrail(h.sourceLine), 80)}`);
  });
  lines.push('');
  lines.push(HOWTO);
  pager(s, lines);
  s.shownMax = start + page.length;
  return lines;
}

function pager(s, lines) {
  const pages = Math.max(1, Math.ceil(s.hits.length / PAGE_SIZE));
  const total = s.total ?? s.hits.length;
  lines.push(`—— 共 ${total} 条，第 ${s.page}/${pages} 页 ——`);
  if (s.page < pages) lines.push(`翻页：.bqs 页 ${s.page + 1}`);
  /*
   * 命中数过百 → 明确判「查询太宽泛」，别让调用方误以为拿到了清单。
   *
   * 事故（v1 2026-10-28）：用户问「6 级战士有哪些适合的魔法物品」，
   * 命中 402 条，前 10 条全是模组附录，一个具体物品都没有。
   * 她拿着这份清单硬凑答案，用户当场发现数值不对。
   * ⇒ 这一屏要能把「太宽泛」这个事实说出来，让她能**如实说答不了**。
   */
  if ((s.total ?? 0) > VAGUE_HIT_THRESHOLD) {
    if (s.audience === 'agent') {
      lines.push(
        `⚠ 命中 ${s.total} 条 —— 这个查询太宽泛了，列出来的多半是大类目录名（比如某个模组的`
        + `「魔法物品」章节），不是具体条目。**不要拿这份清单硬凑答案**：`
        + `换成具体的物品名/专长名/法术名再查，或者直接跟用户说这个范围太大、`
        + `请他把范围缩小（要哪个稀有度？哪一类效果？）。`,
      );
    } else {
      /* 给用户看的：只说人话，一句就够 —— 不提"不要硬凑答案"这种作业指导。 */
      lines.push(`（命中 ${s.total} 条，太多了。说具体一点会更好找，比如加个来源或类别。）`);
    }
  }
  return lines;
}

/**
 * 打开一条：渲染 + 挂好会话状态。
 *
 * ⚠️ 关键规矩：**打开永远不消费编号表**。
 *   · 这一条有 children → 屏幕上是子条目菜单，数字指这几条（listKind='entries'）
 *   · 没有 children     → 什么都没列出，数字回落到**搜索结果那张表**（listKind=''）
 * 这样 `.bqs 骑枪` → `1` → `2` 可以一条条按顺序调出来（用户明确要的行为）。
 */
function openEntry(s, e) {
  const kids = (e.children ?? []).filter(Boolean);
  s.current = e;
  s.pendingFull = null;
  s.listKind = kids.length ? 'entries' : '';
  s.shownMax = kids.length ? Math.min(kids.length, LIST_MAX) : 0;
  // 把 audience 传下去：给玩家看时收掉「属于：X」这类导航性字段（2026-11-07）
  return renderV2Entry(e, { audience: s.audience });
}

/** 整页正文 = 同一 `page` 上所有条目的正文按构建顺序拼起来（v1 的 text.bin 就是这个）。 */
function pageText(db, page) {
  const rows = (db.byPage.get(page) ?? []).slice().sort((a, b) => String(a.id).localeCompare(String(b.id)));
  return rows.map((e) => String(e.body ?? '')).filter(Boolean).join('\n');
}

/**
 * 整页在标题里怎么称呼。
 *
 * ⚠️ 不能拿 `entry.page`（`01_核心规则2024/玩家手册2024/法术详述/3环.htm`）当标题 ——
 *    那是**文件路径**，用户明说过「这种话也给删了」。用条目自带的 `sourceLine`
 *    （`玩家手册2024 › 法术详述 › 3环`）才是"人能读的定位"。
 */
// ⚠️ `tidyTrail`（出处折叠相邻重复段）已**移到 `v2-render.mjs`**（2026-11-07）。
//    原因：条目详情页在 v2-render 渲染，它也要折叠 —— 一份实现两处用，
//    免得又出现"改了列表忘了详情页"（那次操作员在 `.bqs 掘地之爪` 抓到「珍稀 › 珍稀」）。

function pageLabel(db, entry) {
  if (entry?.sourceLine) return entry.sourceLine;
  const first = (db.byPage.get(entry?.page) ?? [])[0];
  return first?.sourceLine || entry?.page || '';
}

/** 整页正文，**超长自动分段**（从 v1 `renderFullText` 移植）。 */
function renderFullText(db, s, target, part = 1) {
  const page = target.page;
  const title = pageLabel(db, target);
  if (!page) {
    return [`📄 【${target.titleCn || '（没有打开条目）'}】`, '', '这一条没有对应的正文页。'].join('\n');
  }
  const raw = pageText(db, page);
  if (!raw) {
    return [`📄 【${title}】`, '', '这一页的正文读不出来（索引里没有正文）。'].join('\n');
  }

  const chunks = chunkText(raw, FULL_CHUNK);
  const total = chunks.length;
  const start = Math.max(1, Math.min(part, total));
  const end = Math.min(total, start + FULL_PART_MAX - 1);
  const lines = [`📄 【${title}】整页正文`, ''];
  for (let p = start; p <= end; p += 1) {
    if (total > 1) lines.push(`━━━ [${p}/${total}] ━━━`);
    lines.push(chunks[p - 1]);
  }
  lines.push('');
  if (end < total) {
    lines.push(`… 后面还有 ${total - end} 段没发（一次最多 ${FULL_PART_MAX} 段，平台单条上限 ${FULL_CHUNK} 字）。`);
    lines.push(`看下一批：.bqs 全文 ${end + 1}　（或 .bqs 页 ${end + 1}）`);
  } else if (total > 1) {
    lines.push(`（全文完，共 ${total} 段）`);
  }
  s.pendingFull = { page, title, part: end + 1, total };
  return lines.join('\n');
}

/** 裸 `.bqs`：报**当前位置** + 下一步能打什么（v1 `renderStatus` 移植）。 */
export function renderStatus(s) {
  if (!s.current && !s.hits.length && !s.pendingFull) {
    return [
      '📖 【D&D 规则速查】还没有进行中的查询',
      '',
      '说明：.bqs <关键词> 搜 ｜ .bqs <序号> 打开 ｜ .bqs 全文 看整页正文',
    ].join('\n');
  }
  const lines = ['🧭 【当前位置】'];
  if (s.pendingFull) {
    lines.push(`📄 正在看整页正文：${clip(s.pendingFull.title, 60)}`);
    lines.push(`接着看下一段：.bqs 全文 ${s.pendingFull.part}　（或 .bqs 页 ${s.pendingFull.part}）`);
  } else if (s.current) {
    lines.push(`📄 打开着：${clip(s.current.titleCn, 60)}（${s.current.kind ?? '条目'}）`);
    lines.push('📖 看整页正文：.bqs 全文');
    const kids = s.current.children?.length ?? 0;
    if (kids) lines.push(`📂 这一条下面还有 ${kids} 个小节：.bqs <序号> 打开`);
  } else if (s.hits.length) {
    const pages = Math.max(1, Math.ceil(s.hits.length / PAGE_SIZE));
    lines.push(`🔎 上一屏是搜索结果：「${clip(s.query, 40)}」共 ${s.total ?? s.hits.length} 条，第 ${s.page}/${pages} 页`);
    lines.push(`打开第 N 条：.bqs <序号>　翻页：.bqs 页 ${Math.min(pages, s.page + 1)}`);
  }
  lines.push('');
  lines.push('看菜单：.bqs 类别');
  return lines.join('\n');
}

/**
 * `.bqs 类别`：能搜什么。
 *
 * 与 v1 的差别只在数据侧：v1 分「目录树 / 章节小标题 / 速查卡」三种入口，
 * v2 只有一种（条目自带 kind），所以按 kind 报规模。**标题与搜法那两行原样保留**
 * ——它们是这一屏唯一教用户怎么搜的地方。
 */
export function renderCats() {
  const db = loadV2();
  if (!db) return '速查数据没装：data/entries-all.jsonl 不存在。';
  const kinds = new Map();
  const books = new Set();
  for (const e of db.entries) {
    if (e.searchable === false) continue;
    books.add(e.book);
    kinds.set(e.kind ?? '其他', (kinds.get(e.kind ?? '其他') ?? 0) + 1);
  }
  const sorted = [...kinds].sort((a, b) => b[1] - a[1]);
  const lines = ['📚 【可搜的类别】', ''];
  lines.push(`书库　${books.size} 本书 / ${db.searchable.length} 个条目`);
  for (const [k, n] of sorted.slice(0, 12)) lines.push(`${k}　${n} 条`);
  if (sorted.length > 12) lines.push(`… 另有 ${sorted.length - 12} 类`);
  lines.push('');
  lines.push('搜法都一样：.bqs <关键词>　例：.bqs 火球术 ｜ .bqs Fireball ｜ .bqs 战士');
  return lines.join('\n');
}

// ═══════════════════ 单条交互：runV2 ═══════════════════

/**
 * 指令实现体（对应 v1 `runDndInner`）。调用方已处理"数据在不在"和"过期没过期"。
 */
function runV2Inner(db, s, a) {
  // ── 参数归一化：不硬拒超长输入，自己拆出像条目名的片段再查 ──
  //
  // v1 的现场教训：这台机器人是**模型在查书**，它天然会写
  // 「陷入昏迷 Falling Unconscious」「5e2024 的睡眠状态是什么」这种整句。
  // 硬拒的下场实测过：三轮工具全撞在这道闸上，最后只回了一个字「睡」。
  if (a.length > ARG_MAX) {
    for (const cand of keywordCandidates(a)) {
      const r = runV2Inner(db, s, cand);
      const txt = String(r ?? '');
      if (txt && !txt.includes('没搜到')) {
        return `${txt}\n\n（你给的是「${a.length > 40 ? `${a.slice(0, 40)}…` : a}」，我按「${cand}」查的。）`;
      }
    }
    return [
      `「${a.length > 30 ? `${a.slice(0, 30)}…` : a}」在书库里没查到。`,
      '',
      '书库是按**条目名**查的（一次一个名字），把问句压成一个名字再试，例如：',
      '· 睡眠术 ｜ 昏迷 ｜ 动作如潮 ｜ 野蛮人',
      '（想做自然语言或模糊检索请用 .dnd查 或 dnd_search。）',
    ].join('\n');
  }

  // ── 无参数：报当前位置（无副作用，比"回到顶层"好：不会悄悄丢掉刚搜的那一屏）──
  if (!a) return renderStatus(s);
  if (a === '类别') return renderCats();

  // ── 翻页 ──
  const mPage = /^页(?:码)?[\s\u3000]*(\d+)?$/.exec(a);
  if (mPage) {
    const want = mPage[1] ? Number(mPage[1]) : 0;
    // 正在看整页正文 → 「页 N」就是"接着看第 N 段"
    if (s.pendingFull) {
      return renderFullText(db, s, s.pendingFull, want || s.pendingFull.part);
    }
    if (!s.hits.length) return '还没有搜索结果呢。先 .bqs <关键词> 搜一次。';
    const pages = Math.max(1, Math.ceil(s.hits.length / PAGE_SIZE));
    const target = mPage[1] ? Number(mPage[1]) : s.page + 1;
    if (!Number.isFinite(target) || target < 1) return `页码要从 1 开始。现在是第 ${s.page}/${pages} 页。`;
    if (target > pages) return `这次搜索只有 ${pages} 页（共 ${s.total ?? s.hits.length} 条），没有第 ${target} 页。`;
    s.page = target;
    return renderHitList(s, [`🔎 「${s.query}」 第 ${target} 页：`, '']).join('\n');
  }

  // ── 全文 ──
  //
  // 三种写法：`全文`（当前条目那一页）/ `全文 战士`（先找到那一页）/ `全文 2`（接着看第 2 段）
  if (a === '全文' || a.startsWith('全文')) {
    const rest = tidy(a.slice(2));
    const cur = s.current;
    const mPart = /^(?:第)?\s*(\d+)\s*(?:段|页)?$/.exec(rest);

    if (mPart && s.pendingFull) return renderFullText(db, s, s.pendingFull, Number(mPart[1]));

    /*
     * ⚠️⚠️ `.bqs 全文 <数字>` 而屏幕上**还没有**给过正文 → 那个数字只能是段号，
     * 绝不许掉进下面"全文 + 关键词"的回退里当关键词用。
     * 踩过的真实症状：用户刚搜完「火球术」，打 `.bqs 全文 1`（想的是"看第 1 条的正文"），
     * 于是真的去搜了关键词「1」，命中「一环」那一页，**倒出整页 1 环法术正文**。
     */
    if (mPart && !s.pendingFull) {
      if (cur) {
        return [
          `「${cur.titleCn}」还没看过正文呢 —— 想从头看就打 .bqs 全文（不给段号）。`,
          '',
          `要接着看第 ${Number(mPart[1])} 段的话，先 .bqs 全文 拿到第一批（一次最多 ${FULL_PART_MAX} 段）。`,
          `（那个「${mPart[1]}」不会被当成搜索关键词。）`,
        ].join('\n');
      }
      return [
        `现在还没有可翻段的正文 —— 「${rest}」不会被当成搜索关键词。`,
        '',
        '先搜一个关键词、打开一条，再 .bqs 全文 看正文：.bqs 火球术 → .bqs 1 → .bqs 全文',
      ].join('\n');
    }

    if (!rest && cur) return renderFullText(db, s, cur);

    if (rest) {
      // 拦「拿一整句当关键词去倒整页」——只在 agent 通道
      if (s.audience === 'agent' && looksLikeSentence(rest)) {
        return [
          `「${rest}」不像条目名，按它给整页会把一整页（几千字）倒进来 —— 不划算。`,
          '',
          '换成**条目名**查，一次可以给好几个：',
          '· 批量：`terms: ["预备","准备动作","反应"]`',
          '· 单个：`.bqs 预备`',
        ].join('\n');
      }
      const { picked } = searchWithVariants(rest);
      if (!picked) return `🔎 没搜到「${rest}」，所以没有可看的正文。`;
      const first = picked.hits[0];
      if (!first.page) return `「${rest}」命中的是「${first.titleCn}」，它没有对应的正文页。`;
      const full = renderFullText(db, s, first);
      // 整页往往远大于这一条本身（实测「全文 借机攻击」4122 字 vs 这一条 202 字）
      if (s.audience === 'agent' && full.length > 2000) {
        return `${full}\n\n（⚠️ 上面是整页，${full.length} 字。只要这一条的话，用 terms: ["${first.titleCn}"] 更省。）`;
      }
      return full;
    }
    return '还没打开任何条目。先 .bqs <关键词>，再用 .bqs <序号> 打开一条；或直接 .bqs 全文 <关键词>。';
  }

  // ── 纯数字：打开屏幕最后列出的那张编号表里的第 N 条 ──
  //
  // ⚠️ 两张表可能同时存在（搜索结果 / 当前条目的子条目）。
  //    判据是 `s.listKind`：**屏幕上最后列出来的是哪张表，数字就指哪张**。
  //    优先级刻意是「子条目 > 搜索结果」：`.bqs 动作` 之后屏幕上是那 12 个动作项，
  //    这时 `.bqs 1` 当然该指「攻击」，而不是回头去指搜索结果的第 1 条。
  if (/^\d+$/.test(a)) {
    const n = Number(a);
    if (n < 1) return '序号要从 1 开始。';

    // ① 屏幕上是一张子条目列表 → 数字指它
    const kids = (s.current?.children ?? []).filter(Boolean);
    if (s.listKind === 'entries' && kids.length) {
      const shown = Math.min(s.shownMax > 0 ? s.shownMax : kids.length, kids.length, LIST_MAX);
      if (n > shown) {
        return [
          `序号要在 1~${shown} 之间（这一屏只列了前 ${shown} 条）。`,
          '',
          '要看整页正文：.bqs 全文',
        ].join('\n');
      }
      const child = childOf(s.current, n);
      if (!child) return `这一条下面第 ${n} 个（「${kids[n - 1]}」）在索引里找不到对应条目。`;
      return openEntry(s, child);
    }

    // ② 屏幕上没有列表时**绝不**拿这个数字去搜关键词（那正是用户报上来的症状）——
    //    ⚠️ 这条提示是**通用**的，所以它同时也是"30 秒后状态被悄悄清掉、
    //    用户又打了一个数字"时的兜底回复：一个"过期"的字都不提。
    if (!s.hits.length) {
      return [
        '现在没有可选的列表 —— 序号是给"屏幕上那张编号表"用的。',
        '',
        '先 .bqs <关键词> 搜一次。',
      ].join('\n');
    }
    if (n > s.hits.length) {
      const pages = Math.max(1, Math.ceil(s.hits.length / PAGE_SIZE));
      const more = s.page < pages ? `　（要翻页：.bqs 页 ${s.page + 1}）` : '';
      return `序号要在 1~${s.hits.length} 之间${more}。`;
    }
    return openEntry(s, s.hits[n - 1]);
  }

  // ── 其它：先看是不是当前条目的子条目，不是才全局搜 ──
  const k = normKey(a);
  const curKids = (s.current?.children ?? []).filter(Boolean);
  if (curKids.length && k) {
    const idx = curKids.findIndex((c) => normKey(typeof c === 'string' ? c : c.titleCn) === k);
    if (idx >= 0) {
      const child = childOf(s.current, idx + 1);
      if (child) return openEntry(s, child);
    }
  }

  // ── 全局搜索（带变体回退）──
  const { picked, tried } = searchWithVariants(a);

  if (!picked) {
    /*
     * ── 近似提示（v1 里最重要的可用性改进，原样保留）────────────────
     * 现场：#108「牧师引导神力有哪些选项」→ 31 轮 / 76 万 token / 25 次查书，
     * 她一半的查词是**同一个东西的另一种译名**：
     *   保全生命 ✗ → 维持生命 ✓ ｜ 引导打击 ✗ → 导引打击 ✓
     * 中文规则书译名不统一是**固有难点**，对策不是让她猜得更准，
     * 而是**在查不到的那一刻，把书里真正存在的写法摆给它**。
     *
     * ⚠️「直接用英文名再查」这一行必须单独、说得直白：实测模型收到提示后
     *    仍会用**中文**换词猜（它的先验是"中文书应该能中文查"），
     *    必须把「英文」这个动作点名出来 —— 正确的英文名实测 10/10 都能命中。
     */
    const near = s.audience === 'agent' ? nearTitles(a, 6) : [];
    const hasCjk = /[\u4e00-\u9fa5]/.test(a);
    return [
      `🔎 没搜到「${a}」。`,
      tried.length > 1 ? `（也试过：${tried.slice(1, 4).join(' ｜ ')}）` : '',
      '',
      hasCjk ? '⚠️ 中文译名在书里对不上时，**直接用英文名再查**（书里中英并列，英文最准）。' : '',
      hasCjk ? `例：${a} → 用它的英文名查一次，一次就到位，别连续换中文词猜。` : '',
      near.length ? `书里有这些相近的写法：${near.map((t) => `「${t}」`).join(' ')}` : '',
      '看能搜什么：.bqs 类别',
    ]
      .filter(Boolean)
      .join('\n');
  }

  const bare = String(a ?? '').replace(/\s+/g, '');
  if (bare.length <= 1 && picked.hits.length > 1000) {
    clearState(s);
    return [
      `🔎 「${a}」太短了 —— 一个字几乎能命中全库（${picked.hits.length} 条），列出来没有用。`,
      '',
      '换更具体的词试试：',
      '· 物品名：`.bqs 长剑`',
      '· 专长名：`.bqs 神射手`',
      '· 法术名：`.bqs 火球术`',
      '· 规则词：`.bqs 优势`',
    ].join('\n');
  }

  s.hits = picked.hits;
  s.total = picked.hits.length;
  s.page = 1;
  s.query = picked.v;
  s.listKind = 'hits';
  // ⚠️ 一次新搜索 = 新的一屏，旧的"当前条目"就作废了 ——
  //    不清的话，屏幕上明明是新列表，`s.current.children` 却还留着上一层那 12 条，
  //    数字就会指到屏幕上不存在的东西。
  s.current = null;
  s.pendingFull = null;

  /*
   * ── 唯一结果直接打开（操作员 2026-11-03 拍板）───────────────────────
   * 操作员原话：「为啥有许多条目明明只有一个答案还需要我输入数字，
   *              比如：`.bqs 先祖授慧`」
   * v1 当时只对 card 放开；v2 没有 card/head 之分（条目就是条目），
   * 所以判据简化成一句：**只有 1 条就直接给** —— 没有第二个可挑，
   * 还要求"输入 1"纯粹多一步。
   */
  if (s.hits.length === 1) {
    return [`🔎 「${a}」：`, openEntry(s, s.hits[0])].join('\n');
  }

  const head = picked.v === a ? `🔎 搜「${a}」：` : `🔎 没搜到「${a}」，按「${picked.v}」找到这些：`;
  return renderHitList(s, [head, '']).join('\n');
}

/**
 * `.bqs` 指令入口（对应 v1 `runDnd`）。**签名与 v1 完全一致**。
 *
 * @param {object} o
 * @param {string} [o.arg]          `.bqs` 后面的那部分（已由调用方剥掉前缀）
 * @param {string} [o.sessionKey]   会话标识（群/单聊），状态按它隔开
 * @param {{key:string,kind:string}|null} [o.spot] 来路（群/单聊），只记录不使用
 * @param {'user'|'agent'} [o.audience] 这一屏最后给谁看
 * @returns {string}
 */
export function runV2(o = {}) {
  const { arg = '', sessionKey = '', spot = null, audience = 'user' } = o;
  const db = loadV2();
  if (!db) {
    return [
      '速查数据没装：data/entries-all.jsonl 不存在。',
      '请确认完整解压了 data/ 目录下的全部数据文件。',
    ].join('\n');
  }

  /*
   * 这一屏最后给谁看（2026-11-01 操作员报的 bug）。
   * `.bqs` 有两个出口：用户自己敲（文本发到群里），和她通过 run_command 调。
   * 「给模型的判读提示」绝不能混进用户那一屏 —— 实测事故：用户 `.bqs 巢穴` 命中 105 条，
   * 屏幕上直接出现了「⚠ 命中 105 条 …**不要拿这份清单硬凑答案**…」，用户看得莫名其妙。
   */
  const s = expireIfIdle(sessionKey);
  s.audience = audience === 'agent' ? 'agent' : 'user';
  if (spot?.key) s.lastSpot = { key: String(spot.key), kind: String(spot.kind ?? 'group') };

  const out = runV2Inner(db, s, tidy(arg));
  // 每个成功处理完的 `.bqs` 都刷新计时（否则连续翻页到第 3 页会被中途打断）
  s.at = Date.now();
  return out;
}

/**
 * 把查询词映射到效果 tag，命中就渲染成一块给模型看。
 *
 * 映射规则（保守，只认词面）：
 *   · 查询词**包含**某个子 tag 名 → 命中（「法术攻击」⊂「法术攻击加值」）
 *   · 子 tag 名**包含**查询词，且查询词 ≥3 字 → 命中（「虚体移动」）
 *
 * ⚠️ 要求 ≥3 字：中文 2 字词太容易撞（「加值」「抗性」会把整棵词表拉出来）。
 *
 * @param {string} term
 * @returns {string} 空串表示没命中
 */
function buildTagBlock(term) {
  /*
   * A/B 开关：`DND_TAGS=off` 关闭效果 tag 块（2026-11-11）。
   * 用于「标题检索 vs 标题+tag」的对照实测，不改任何其它逻辑。
   */
  if (String(process.env.DND_TAGS ?? '').toLowerCase() === 'off') return '';
  const q = String(term ?? '').replace(/\s+/g, '').trim();
  /*
   * ── 长度判据从「<3 字」放宽到「<2 字」（2026-12-08 修）──────────────
   *
   * 现场（群 <群>，用户问「CR 5 的怪物里有多少只盲视」）：
   *
   *   她答：「索引目前列出的怪物字段里没有『感官/盲视』，直接加这个字段筛
   *         会返回空结果… CR 5 索引有 168 条，我正在确认更新后的索引
   *         能不能按特质搜并核出名单。」
   *
   *   然后她去翻《怪物图鉴2025》附录 B 逐张核对数据卡，核出 5 只。
   *
   * 而库里**当时就有答案**（CR 5 带盲视 13 只，含她核出的那 5 只）。
   * 根因：tag 块的触发判据是 `q.length < 3`，而 **「盲视」恰好两个字**
   * ⇒ 直接被挡回去，她连"有按效果筛的索引"这件事都看不到。
   *
   * ⚠️ 为什么原来要 ≥3 字：怕「火焰」这种太短的词乱触发。
   *    但真正的护栏是下面 `matched.length > 3` 那道（命中太多 = 太泛），
   *    以及 `q.includes(child) || child.includes(q)` 这层匹配 ——
   *    短词本来就只在**完全等于**某个子 tag 名时才命中。
   *
   *    「盲视」→ 只命中「盲视」这一个子 tag ✅
   *    「火焰」→ 命中「火焰抗性」「火焰免疫」等好几个 → 被 >3 挡掉 ✅
   *
   * ⇒ 把长度下限降到 2，让「盲视」这种**两个字但语义明确**的子 tag 能工作。
   *    单字仍然挡着（「暗」这种会命中几十个）。
   */
  if (q.length < 2) return '';
  if (!loadTags()) return '';   // tag 索引没生成（旧部署）→ 静默跳过

  /** @type {Array<{parent:string, child:string}>} */
  const matched = [];
  for (const [parent, children] of Object.entries(TAXONOMY)) {
    for (const child of Object.keys(children)) {
      if (q.includes(child) || child.includes(q)) matched.push({ parent, child });
    }
  }
  if (!matched.length) return '';
  /* 命中太多说明查询词太泛，不如不退 */
  if (matched.length > 3) return '';

  const chunks = [];
  for (const { parent, child } of matched) {
    /* 「虚体移动」这类既是效果又是怪物特质的，默认排掉怪物自身 */
    const monsterTrait = child === '虚体移动' || child === '多重攻击';
    /*
     * ── 感官类查询要**全量**，不能只取前 20（2026-12-08）──────────────
     *
     * 感官 tag 主要命中怪物，而 `TAG_MAX=20` 按书名排序截断后，
     * 「CR 5 的 13 只」可能一个都不在列表里（实测确实如此）。
     *
     * 既然渲染出来的是**按 CR 分桶的统计**，就必须给它全量数据，
     * 否则统计的是"前 20 条的构成"，那没有意义。
     *
     * 上限 400：单部书里最多的怪物类别也就这个量级，再多就不是"查询"
     * 而是"全库扫描"了，那时应该提示用户把问题问窄一点。
     */
    const sensesLike = parent === '特殊感官';
    const hits = searchByTag(parent, child, {
      excludeMonster: monsterTrait,
      ...(sensesLike ? { max: 400 } : {}),
    });
    const text = renderTagHits(hits, { parent, child });
    if (text) chunks.push(text);
  }
  return chunks.join('\n');
}

// ═══════════════════ 批量查书：runV2Batch ═══════════════════
/**
 * 批量查书（对应 v1 `runDndBatch`）。**签名与 v1 完全一致**。
 *
 * ── 为什么批量接口**故意多给正文**────────────────────────────────────
 * v1 的实测结论（别搞错优化对象）：单次 `.bqs` 返回的正文平均 216 字 ≈ 68 token，
 * 便宜到可以忽略；钱全花在「每查一次就多跑一轮，而每轮都要把完整历史重发一遍」
 * （实测每轮 ≈4 万 token）。⇒ 唯一有效的杠杆是**减少往返次数**。
 *
 * ── 准确率为什么不降（反而升）────────────────────────────────────────
 * 不猜「哪条是对的」，而是**把前几条的正文全部给出来 + 完整候选清单**。
 * 依据（v1 实测打分数据）：`护甲` 第一名 11.79 / 第二名 11.74（只差 0.05），
 * 自动挑主角必然出错。既然正文只要 60~200 token，就让她自己看着办。
 *
 * @param {object} o
 * @param {string[]} [o.terms]        要查的词（自动去重、保序）
 * @param {number} [o.bodies=3]       每个词最多给前几条的正文（上限 5）
 * @param {number} [o.maxChars=12000] 整个回执的字符上限（防止一次撑爆上下文）
 * @param {boolean} [o.repeat=false] 无视跨调用记忆强制重查（要列全表格时用）。
 * @param {Map<string,string>} [o.memory] 跨调用查询记忆，**传了才启用**。
 * @param {object} [o.filter] 结构化字段筛选（2026-11-11）。
 *   { kind, field?, value?, all?, tag?: {parent, child}, crMin?, crMax?, nameLike?, max?, facets? }
 *   传了就**不走 terms**——这是「列全一张表」的路，见 v2-filter.mjs。
 *   实测：同一批 4 个词第二次查，2026 字符 → 217 字符（省 89%）。
 *   不传时行为完全不变（向后兼容）。
 * @returns {string} 给模型看的文本
 */
export function runV2Batch(o = {}) {
  /*
   * ── 结构化字段筛选（2026-11-11）───────────────────────────────────
   *
   * 缺口现场：今天 10:04 玩家问「2025 MM 里有哪些命中即生效的野兽」，
   * 她凭记忆猜名字、分 3 批查，猜中 26 种 —— 而库里实际有 95 种。
   * 她自己也承认「不是全表索引，漏网的肯定还有」。
   *
   * 方法来自不全书 CHM 的「万兽大全速查表」：
   * 把筛选维度压进表格行的 tags 属性，按分词包含判断（没有正则、没有搜索）。
   * CHM 那张表反而没有 AC/HP/速度/属性值（它自己写着「需跳详述页」），
   * 而我们这些字段全有 ⇒ **数据我们更全，缺的只是入口**。
   *
   * ⚠️ **只对 agent 通道开放**：`runV2Batch` 只服务 agent。
   *    用户侧继续敲 `.bqs 野兽` 这种自然语言，由她翻译成筛选条件——
   *    让用户记 JSON 是退步。
   */
  const fq = o.filter;
  if (fq && typeof fq === 'object' && !Array.isArray(fq)) {
    const dbF = loadV2();
    if (!dbF) return '（索引没加载，筛不了）';
    const spec = /** @type {any} */ (fq);
    /* facets：只列可选值，不筛 */
    if (spec.facets === true) {
      const facets = filterFacets(dbF.entries);
      return renderFacets(facets, spec.kind ? String(spec.kind) : '');
    }
    const tag = spec.tag;
    if (tag !== undefined) {
      if (typeof tag?.parent !== 'string' || !tag.parent.trim() || typeof tag.child !== 'string' || !tag.child.trim()) {
        return '[bad input] filter.tag 需要非空字符串 parent 和 child';
      }
      if (!loadTags()) return '（tag 索引没加载，筛不了）';
    }
    const query = {
      kind: String(spec.kind ?? ''),
      ...(tag ? { tag: { parent: tag.parent.trim(), child: tag.child.trim() } } : {}),
      ...(spec.field !== undefined ? { field: String(spec.field) } : {}),
      ...(spec.value !== undefined ? { value: String(spec.value) } : {}),
      ...(spec.crMin !== undefined ? { crMin: Number(spec.crMin) } : {}),
      ...(spec.crMax !== undefined ? { crMax: Number(spec.crMax) } : {}),
      ...(spec.nameLike !== undefined ? { nameLike: String(spec.nameLike) } : {}),
      ...(spec.max !== undefined ? { max: Number(spec.max) } : {}),
      /* 多条件（2026-11-11）：「二环 + 法师 + 无豁免」一次表达 */
      ...(Array.isArray(spec.all) ? { all: spec.all } : {}),
    };
    const rows = filterEntries(dbF.entries, query, dbF.byId);
    if (!rows.length && !tag) {
      const facets = filterFacets(dbF.entries);
      return [
        `📋 没有匹配的条目（${String(spec.kind ?? '')}${spec.field ? ' · ' + spec.field + '=' + spec.value : ''}）。`,
        '',
        renderFacets(facets, String(spec.kind ?? '')),
      ].join('\n');
    }
    return renderFilterHits(rows, query);
  }

  const termsIn = Array.isArray(o.terms) ? o.terms : [];
  const rawBodies = o.bodies === undefined || o.bodies === null || o.bodies === '' ? BODIES_DEFAULT : Number(o.bodies);
  const bodies = Math.max(0, Math.min(BODIES_MAX, Number.isFinite(rawBodies) ? rawBodies : BODIES_DEFAULT));
  const maxChars = Math.max(2000, Number(o.maxChars) || MAX_CHARS_DEFAULT);
  const memory = o.memory instanceof Map ? o.memory : null;
  /*
   * `repeat: true` = **无视跨调用记忆，强制重查**。
   *
   * 为什么必须有这个逃生口（2026-11-10）：
   * 记忆机制的本意是省 token（同批词重查能省 89%），但它是"一旦查过就再也
   * 拿不到正文"。模型在**要列全一张表**时必须逐行取正文，一旦某行前面查过，
   * 就被挡住，于是只能回用户一句「取不到正文」。
   *
   * 光加参数还不够 —— 模型不知道有这个参数。所以重复提示里会**直接教它**
   * 怎么解锁（见下面的 repeatNotes 输出）。
   */
  const repeat = o.repeat === true;
  const repeatNotes = [];

  const db = loadV2();
  if (!db) return '速查数据没装：data/entries-all.jsonl 不存在。请确认完整解压了 data/ 目录。';

  /*
   * 去重（保序）：她经常把同一个词换着写法查好几遍（倒地 / 倒地 / 倒地Prone）。
   * 归一化后相同的只查一次 —— 这是 v1 实测里最扎眼的一处浪费。
   */
  const seen = new Map();
  for (const raw of termsIn) {
    const t = tidy(raw);
    if (!t) continue;
    const k = normKey(t);
    if (!k || seen.has(k)) continue;
    seen.set(k, t);
  }
  const terms = [...seen.values()].slice(0, MAX_BATCH_TERMS);
  if (!terms.length) return '要查什么？给一个或多个条目名（例如 ["倒地","借机攻击"]）。';

  const lines = [];
  lines.push(`🔎 批量查书：${terms.length} 个词`);
  lines.push('');
  let used = 0;
  let truncated = false;
  /** 方案 C 抽出来的、指向别的条目的引用（只在抽得到时附一句，**绝不自动多跳**）*/
  const refsToFollow = new Map();

  for (const term of terms) {
    if (used >= maxChars) {
      truncated = true;
      break;
    }

    /*
     * 跨调用记忆：这个词**前面已经查过**了，不再重新检索，
     * 只把上次的短摘要附回去 —— 不能只说"查过了"，她会焦虑地继续查。
     */
    if (memory && !repeat) {
      const mk = normKey(term);
      const prev = mk ? memory.get(mk) : undefined;
      if (prev) {
        repeatNotes.push(`「${term}」=${prev}`);
        continue;
      }
    }

    const block = [];
    const { picked } = searchWithVariants(term);
    const allHits = picked?.hits ?? [];
    /*
     * 「只禁模型、不禁玩家」的两本书在这里过滤掉（2026-11-03 用户要求）。
     * runV2Batch 只服务她（agent 通道），玩家走 runV2，不受影响。
     */
    const hits = allHits.filter((h) => !isAgentBannedBook(h));
    const bannedCount = allHits.length - hits.length;
    const total = hits.length;

    /*
     * ⚠️ 判据顺序（v1 踩过）：只有**一条都不剩**时才说"全在封禁书里"。
     *    原来是 `hits.length !== r.hits.length`（恒为真），于是**凡有任何一条命中
     *    落在封禁书里，整个词就被判成"跳过"** —— 实测搜「引导神力」24 条命中里
     *    只有 1 条在拳斗士，却整块被丢弃，输出只剩一句封禁提示。
     */
    if (!hits.length && bannedCount > 0) {
      block.push(`── 「${term}」：命中都落在已封禁的书里，跳过 ──`);
      block.push(`（${AGENT_BANNED_BOOK_NOTE}）`);
      const text = block.join('\n');
      lines.push(text);
      lines.push('');
      used += text.length;
      continue;
    }
    if (bannedCount > 0) block.push(`（另有 ${bannedCount} 条在已封禁的书里，已略过）`);

    /*
     * ── 效果 tag 命中（功能性查询，2026-11-11）─────────────────────────
     *
     * 用户常问「有哪些**可以增加法术攻击**的魔法物品」这类**功能性**问题。
     * 标题里没有这些词，全文检索能捞到但分不清：
     *   · 授予 vs 引用（「获得+2加值」vs「加值等于你的法术攻击加值」）
     *   · 谁拥有 vs 谁能获得（「虚体移动」40 条里 33 条是怪物自己有）
     *
     * 实测：Q1 全文 534 条 → tag 14 条（97% 噪音）；Q2 40 → 12 条。
     *
     * 这里用**词面命中**做映射：查询词包含某个子 tag 名（或反过来），
     * 就认为用户在问那个效果，直接把 tag 清单给他。
     * ⚠️ 只是**追加一块**，不替代原有的标题/正文检索结果。
     */
    const tagBlock = buildTagBlock(term);
    if (tagBlock) block.push(tagBlock);

    if (!hits.length) {
      /*
       * ── 最接近的写法 / 译名（2026-11-11 加）──────────────────────────
       *
       * 现场：她查「信仰之盾 Shield of Faith」，书里叫「虔诚护盾」。
       * 中文二元组不重合，原来的拆词回退给出的是
       *   「Shield」→ 盾牌/护盾术 ；「Faith」→ 信仰根基
       * —— 全是无关条目，她因此断定「书库搜不到，2024 删了」，发到群里。
       *
       * 但那词条的 `titleEn` 就是 `Shield of Faith`，一字不差。
       * `nearTitles` 现在会先比英文名，能直接命中。
       *
       * ⇒ 查不到时**先摆出最接近的几条**，再说拆词。
       *   这比「拆开是有的」有用得多：它给的是「你找的是不是这个」。
       */
      const near = nearTitles(term, 5);
      if (near.length) {
        block.push(`── 「${term}」没直接命中，书里写法最接近的是 ──`);
        block.push(`   ${near.join('　｜　')}`);
        block.push('   （可能是译名不同。要查哪条就用它的名字再查一次，别直接下结论说书里没有）');
      }

      /*
       * ── 自动拆词重试（v1 2026-11-03）────────────────────────────────
       * 实测第 4 批真实调用：132 个唯一查询词里 **32 个（24%）字面 0 命中**，
       * 其中 **19 个（59%）是「多词组合」**，拆开后大多能查到：
       *   「侦测与解除」0 条 → 拆「侦测」「解除」 ｜ 「陷阱的各部分」0 条 → 拆「陷阱」
       * ⇒ 只在 0 命中时触发，不影响正常查询。
       * ⚠️ 英文虚词必须排除：`Detect and Disarm` 拆出的 `and` 会命中一堆无关条目。
       */
      const STOP = new Set(['and', 'or', 'of', 'the', 'a', 'an', 'to', 'in', 'on', 'for', 'with', 'by']);
      const parts = String(term)
        .split(/与|和|的|、|,|\/|｜|\s+/)
        .map((x) => x.trim())
        .filter((x) => x.length >= 2 && !STOP.has(x.toLowerCase()));
      const subHits = [];
      if (parts.length >= 2) {
        for (const pt of parts.slice(0, 4)) {
          const ph = (searchV2(pt) ?? []).filter((h) => !isAgentBannedBook(h));
          if (ph.length) subHits.push({ part: pt, hits: ph });
        }
      }
      if (subHits.length) {
        block.push(`── 「${term}」书里没有，但拆开是有的 ──`);
        for (const { part, hits: ph } of subHits) {
          block.push(`   · 「${part}」→ ${ph.length} 条：${ph.slice(0, 3).map((h) => h.titleCn).join('　｜　')}`);
        }
        block.push('   （书里没有整个说法，但有这些组成条目 —— 按需要查它们）');
        const text = block.join('\n');
        lines.push(text);
        lines.push('');
        used += text.length;
        if (memory) {
          const mk = normKey(term);
          if (mk && !memory.has(mk)) memory.set(mk, `拆词：${subHits.map((x) => x.part).join('/')}`);
        }
        continue;
      }
      /*
       * ── 全文检索兜底（CHM 式，2026-11-10）──────────────────────────────
       *
       * 标题、拆词都没命中时，最后再试一次**正文**。
       *
       * 为什么值得加：模型经常拿着「原文里的一句话」来查
       * （实测「无论使用哪种哪些选项」在书里逐字存在，但标题里当然没有）。
       * 这种情况原来只会得到「书里没有这个条目」，然后模型换个词再试，白烧几轮。
       *
       * ⚠️ **只给位置，不给正文**（照抄 CHM 的 $FIftiMain 行为）。
       *    倒正文会立刻变成噪音：一个常用词命中几百条，全倒进上下文等于什么都没给。
       *    给路径 = 指路，让模型自己决定要不要打开。
       *
       * ⚠️ 整串字面匹配，不做 ngram、不做错字纠正（操作员明确不允许容错）。
       */
      /* A/B 开关：DND_FULLTEXT=off 关闭正文检索（「过去」基线用） */
      const ftOff = String(process.env.DND_FULLTEXT ?? "").toLowerCase() === "off";
      const ftHits = ftOff ? [] : searchBody(db.entries, term, { exclude: (h) => isAgentBannedBook(h) });
      if (ftHits.length) {
        block.push(renderBodyHits(ftHits, term));
        const text = block.join('\n');
        lines.push(text);
        lines.push('');
        used += text.length;
        continue;
      }

      block.push(`── 「${term}」：书里没有这个条目 ──`);
      block.push('（换个说法，或者用 .bqs 类别 看能搜什么）');
      const text = block.join('\n');
      lines.push(text);
      lines.push('');
      used += text.length;
      continue;
    }

    block.push(`── 「${term}」：命中 ${total} 条 ──`);

    /*
     * 正文配额优先给**核心书**（v1 2026-11-03 的配套修正）。
     * 起因：跨书保留后「游荡者」有 54 条、bodies=2 只给 2 份正文，
     * 结果给了模组里的条目，**核心页被挤掉** —— 而核心页本来会展开子条目。
     * v2 的排序键是「确定性」的档位+标题长度，没有分数；这里按
     *   ① 档位 ② 核心书（PHB/DMG/MM）③ 书名 ④ id 稳定排序（不删任何条目）。
     */
    const CORE = /玩家手册2024|城主指南2024|怪物图鉴2025/;
    const isCore = (e) => (CORE.test(String(e.book)) ? 0 : 1);
    const coreFirst = [...hits].sort(
      (x, y) =>
        (x._tier ?? 9) - (y._tier ?? 9)
        || isCore(x) - isCore(y)
        || String(x.book).localeCompare(String(y.book))
        || String(x.id).localeCompare(String(y.id)),
    );

    let shown = 0;
    const qk = normKey(term);
    const bodySeen = new Set();

    for (let i = 0; i < coreFirst.length && shown < bodies; i += 1) {
      const hit = coreFirst[i];

      /*
       * ── 标题相关闸（v2 用 includes，不是 startsWith）────────────────
       * v1 第一版写成 `startsWith`，把**带等级前缀的职业特性**全误杀了：
       * `动作如潮` 的唯一命中标签是「2级：动作如潮 Action Surge」，前面多了「2级：」，
       * 判失败 → 一条正文都不给 → 模型只好反复重查（实测第 4 题从 6 轮涨到 21 轮）。
       * 现在还加了**双向**兜底：label 含 qk，或 qk 含 label 的中文主干
       * （全角/半角冒号差异让单向判定失败过，见 v1 #108 查 6 次）。
       */
      let titleOk = true;
      if (qk && !hit.__embeddedIn) {
        const labelKey = normKey(String(hit.titleCn ?? ''));
        const labelCn = labelKey.replace(/[a-z].*$/, '').trim();
        titleOk = labelKey.includes(qk) || (labelCn.length >= 3 && qk.includes(labelCn));
      }
      if (!titleOk) continue;

      const bodyOnly = String(hit.body ?? '').trim();
      /*
       * 空壳闸：正文剩不到 30 字 = 这一条没有实质内容，不占正文位置。
       * （`弯刀Scimitar` 那种只有一行属性的条目是 35 字 —— 那是**真实内容**，要留；
       *   真正该挡的是接近 0 的空壳。）
       */
      if (bodyOnly.length < THIN_BODY) continue;
      /*
       * 正文相关性闸：正文开头必须就是这个条目（查 `倒地` → 正文以「倒地」开头）。
       * 挡住「标题也叫这个、但讲的是别的东西」那种命中 ——
       * v1 实测 `倒地` 的第 2 条标题也叫「倒地」，正文却是盾牌爆破。
       * ⚠️ head 也必须 normKey（v1 修过：head 是原文全角、qk 是半角，恒 false）
       */
      /*
       * ⚠️ 内嵌生物（`__embeddedIn`）跳过这道闸（2026-11-19）。
       *
       * 它的正文是从宿主页里切出来的 stat block，**第一行是类型行**
       * （「微型野兽的中型集群」），不是名字 —— 名字在片段之外的那一行。
       * 拿 bodyHead 去比必然失败，于是明明命中了却一条正文都不给，
       * 模型看到「最相关：蛆虫集群（要看正文…）」，只能再查一次。
       *
       * 这类伪条目的相关性由**构建期切段**保证（切到下一个 statLine 为止），
       * 不需要运行时再闸一次。
       */
      const isEmbedded = Boolean(hit.__embeddedIn);
      const bodyHead = normKey(bodyOnly).slice(0, Math.max(16, qk.length + 10));
      if (!isEmbedded && qk && !bodyHead.includes(qk)) continue;
      /*
       * 同一条正文只给一次：`束缚` 的第 1、2 条正文完全相同，
       * 前两条就把 bodies 配额吃光，真正的「束缚 Restraint」反而挤不进来 ——
       * 模型看到两份一样的条文，自然以为"没查到别的"。
       */
      const bodyKey = normKey(bodyOnly).slice(0, 60);
      if (bodySeen.has(bodyKey)) continue;
      bodySeen.add(bodyKey);

      // 正文里若真的引用了别的条目，顺手记下来（方案 C，只在抽得到时用）
      for (const ref of crossRefsOf(bodyOnly)) {
        if (!/^[\u4e00-\u9fa5\w·]{1,24}$/.test(ref)) continue;
        if (!refsToFollow.has(normKey(ref))) refsToFollow.set(normKey(ref), ref);
      }

      block.push(forBatch(hit));

      /*
       * ── 把正文里**内嵌的子选项**列出来（v1 本轮关键修复）─────────────
       * 第三方书里每个子选项都是独立条目，而核心书的子选项**没有独立条目**，
       * 藏在正文里 —— 只给正文她会以为"库里没有选项"，换词再查，循环 6 次。
       */
      /*
       * ⚠️ 内嵌生物（stat block）**不列「子选项」**（2026-11-19）。
       *
       * `subOptionsOf` 抓的是「中文名 + 英文名 + 句号」这种形态，本意是
       * 核心书里那些没有独立条目的子选项（战斗风格、龙族先祖…）。
       * 但 stat block 里到处都是同样形态的**特性名**：
       *   集群Swarm。集群可以进驻…
       *   感染Infestation。近战武器攻击…
       * ⇒ 实测把「集群 Swarm」「感染 Infestation」当成子选项列了出来，
       *   还配上「这些在书里是同一段正文，不用再单独查」——
       *   等于告诉模型「蛆虫集群下面有两个子条目」，纯属误导。
       */
      const subs = hit.__embeddedIn ? [] : subOptionsOf(bodyOnly, 10);
      /*
       * ── 引子条目：正文只有一句，真内容在子小节里（2026-12-04 加）──────
       *
       * 这一支**必须独立于 `subs`**：`subOptionsOf` 是从**正文里**抓子选项，
       * 而引子条目的正文里根本没有选项名，`subs` 必然是空 ⇒ 原来整块被跳过，
       * 模型只看到一句「角色可以使用以下规则来制造…」，"以下"什么都没有。
       *
       * 现场（PHB2024 `制造装备`）正文就一句：
       *   「角色可以使用以下规则来制造非魔法物品、治疗药水和法术卷轴。」
       * 而 `法术卷轴价格`（完整的环阶/时间/GP 表）是它的**子条目**，
       * 不被点出来就永远查不到 —— 用户问"卷轴怎么造、多少钱"，模型手上只有那句引子。
       *
       * 数据层已经存了 `children`（见 v2-render 的 `childOf`），直接用它。
       */
      const looksIntro = bodyOnly.length < 200
        && /(如下|以下|下列|下述|遵循以下|规则：|遵循以下规则)/.test(bodyOnly.replace(/\s+/g, ' '));
      if (looksIntro && subs.length < 2) {
        /*
         * 子小节有两种存法，必须都试：
         *   ① `children` 字段 —— DMG2024 的「制造魔法物品」有 8 个
         *   ② **同页兄弟条目** —— PHB2024 的「制造装备」children=0，
         *      但整份规则都在同一页上，拆成了 21 个独立条目：
         *        制造非魔法物品 / 工具 / 原料 / 时间 / 酿造治疗药水 /
         *        抄录法术卷轴 / 时间与价格 / 抄录卷轴的先决条件 / 法术卷轴价格 / 各环阶…
         *      这正是用户问「卷轴怎么造、多少钱、魔法学徒能不能造」的**全部答案**。
         *
         * ⚠️ 只拿 `children` 会漏掉 ② —— 而 ② 才是这次现场的主角。
         */
        const kids = Array.isArray(hit.children) && hit.children.length
          ? hit.children.filter(Boolean).map((c) => (typeof c === 'string' ? c : c.titleCn))
          : (() => {
              const db = loadV2();
              if (!db || !hit.page) return [];
              return db.entries
                .filter((e) => e.page === hit.page && e.id !== hit.id)
                .map((e) => e.titleCn)
                .filter((t) => t && t !== hit.titleCn);
            })();
        if (kids.length) {
          const shownKids = kids.slice(0, 12);
          block.push(`   ⚠️ **上面只是引子，正文不在这里。**同一页上还有 ${kids.length} 个条目，`);
          block.push(`   必须按名字再查（例如 \`${shownKids[0]}\`）：${shownKids.map((x) => `「${x}」`).join(' ')}`);
          if (kids.length > shownKids.length) block.push(`   …（还有 ${kids.length - shownKids.length} 个）`);
        } else {
          block.push('   ⚠️ **上面只是引子，正文不在这一条里** —— 用上面提到的小节名再查一次，别当全文用。');
        }
        block.push('');
        shown += 1;
        continue;
      }
      if (subs.length >= 2) {
        block.push(`   ↳ 这一条里面还包含 ${subs.length} 个**具体选项**：${subs.map((x) => `「${x}」`).join(' ')}`);
        /*
         * ── 这两句必须分开说（2026-12-04 修）────────────────────────────
         *
         * 原来**无条件**印「这些在书里是同一段正文，不用再单独查 —— 上面已经全给了」。
         * 对核心书的"藏在正文里的子选项"（战斗风格、龙族先祖…）这句是对的；
         * 但对**正文只有一句引子、内容其实在子小节里**的条目，它就是**错的**，
         * 而且会主动阻止模型去查。
         *
         * 现场（2026-12-04，群 <群>，问法术卷轴）：
         *   用户问「制造法术卷轴有什么规则」。
         *   `制造装备`（PHB2024）正文只有一句：
         *     「角色可以使用以下规则来制造非魔法物品、治疗药水和法术卷轴。」
         *   `制造魔法物品`（DMG2024）正文也只有一句，并列出 8 个小节。
         *   而批量输出告诉模型"上面已经全给了" ⇒ 它以为规则就这一句。
         *
         * 真正的数据是分开存的，而且能单独查到：
         *   `法术卷轴价格`（PHB2024 › 装备 › 制造装备）→ 完整的环阶/时间/GP 表
         *   `魔法物品制造时间与成本`（DMG2024）→ 稀有度/时间/成本表
         *
         * ⇒ 判据：正文短、且以「如下」「以下」「下列」「以下规则」这类引导词收尾的，
         *   视为**引子**，必须告诉模型"正文不在这里，要按小节名再查"。
         */
        /* 引子都很短（实测两句分别 40/60 字符）；用 200 字当闸，别拿 THIN_BODY(3) 去乘 */
        const introLike = bodyOnly.length < 200
          && /(如下|以下|下列|下述|遵循以下|规则：)\s*$/.test(bodyOnly.replace(/\s+/g, ' ').trim());
        if (introLike) {
          block.push('   ⚠️ **上面只是这一条的引子，具体规则在它的子小节里** —— 这些小节在书里是'
            + '**独立条目**，必须按名字再查一次（例如 `' + subs[0] + '`），别把上面那句引子当全文。');
        } else {
          block.push('   （这些在书里是同一段正文，**不用再单独查** —— 上面已经全给了）');
        }
      }
      block.push('');
      shown += 1;
    }

    if (!shown) {
      // 一条正文都没给：至少把最强的那条标题说清楚，并给出打开方式
      block.push(`   最相关：${hits[0].titleCn}`);
      block.push(`   （要看正文：.bqs ${hits[0].titleCn} 然后按序号）`);
    }

    // 候选清单始终给全（正文只是"顺便多给"，不是替代品）
    if (hits.length > 1) {
      const labeled = labelWithBook(hits);
      const rest = labeled.slice(0, 12).map((x, i) => `${i + 1}. ${x.label}`).join(' ｜ ');
      block.push(`   候选：${rest}${total > 12 ? ` …（共 ${total} 条）` : ''}`);
      /*
       * ── 子条目的展开 ─────────────────────────────────────────────
       * v1 的现场：`战斗风格专长.htm` 有 11 个条目，每个都能单独搜到，
       * 但搜父概念只返回一个目录节点、一条都不展开 —— 她只能一个个猜名字，
       * 实测 #202 因此跑了 22 轮、50 万 token。
       * ⚠️ 必须在**候选清单**这里展开，不能放在正文循环里 —— 那个循环有
       *    bodies 配额（默认 3），父条目常常排在后面，根本轮不到。
       */
      for (const h of hits.slice(0, 12)) {
        const inner = (h.children ?? []).filter(Boolean).map((c) => (typeof c === 'string' ? c : c.titleCn));
        const nodeKey = normKey(h.titleCn);
        const cand = inner.filter((t) => normKey(String(t)) !== nodeKey);
        if (cand.length < 2) continue;
        block.push(`   ↳ 「${h.titleCn}」这一份下面有 ${cand.length} 个条目：${cand.map((t) => `「${t}」`).join(' ')}`);
        block.push('     （想看哪条直接把名字发过来，**不用一个个试**）');
        break; // 展开一个就够，别把所有父条目都摊开
      }
    }

    const text = block.join('\n');
    lines.push(text);
    lines.push('');
    used += text.length;

    /*
     * 记进跨调用 memory：短摘要（首条标题 + 正文首句），约 40~60 字符。
     * 够她判断"是不是这条"，又不占地方。
     * ⚠️ 必须是**正确写法**（上次查到什么），否则她不知道查过的是不是想要的那条。
     */
    if (memory) {
      const mk = normKey(term);
      if (mk && !memory.has(mk)) {
        const firstHit = String(hits[0].titleCn ?? '');
        const firstLine =
          String(hits[0].body ?? '').split('\n').map((x) => x.trim()).filter(Boolean)[0] ?? '';
        const gist = firstLine.slice(0, 50);
        /*
         * ⚠️ 2026-11-10 修了两个 bug：
         *
         * ① **摘要根本没存进去**。原来写的是
         *      `${firstHit}${gist ? '…' : ''}`
         *    —— `gist` 只用来判断真假，正文摘要被丢掉了。存下来的是「环甲…」
         *    这种零信息量的一行；重复查询时模型看到的就是它，等于什么都没给。
         *    现在直接存 gist（它本身就以标题开头）。
         *
         * ② **没给过正文也记进记忆**。上一轮 `shown === 0`（正文被闸门挡掉）时
         *    仍然记忆了，于是下次查询被判定「查过了」直接跳过 —— 一次都没看到，
         *    却永远看不到了。现在只有**真给过正文**才记。
         */
        if (shown > 0) {
          memory.set(mk, gist || firstHit || '（无条目）');
        }
      }
    }
  }

  if (repeatNotes.length) {
    lines.push(
      `（这些你前面已经查过了，内容没变，不再重复给：${repeatNotes.join('；')}）`
      + '\n'
      + '**要是确实需要再看正文（比如要把一张表逐行列全），'
      + '把这些词原样再查一次、并加 `repeat: true`，就会把正文重新给你。**',
    );
    lines.push('');
  }
  if (truncated) lines.push(`（回执到 ${maxChars} 字上限了，后面的词没查。分两次问。）`);
  /*
   * 方案 C 的收尾提示：只在**确实抽到了**可跟的引用时才出现，
   * 并且明确告诉她"要的话一起查"，免得她又开始一个一个查。
   */
  const followUps = [...refsToFollow.values()].filter((t) => !terms.some((q) => normKey(q) === normKey(t)));
  if (followUps.length) {
    lines.push(`（正文里还提到了：${followUps.join('、')}。需要的话，把它们一起放进 terms 再查一次。）`);
  }
  lines.push('—— 以上是书里原文。用自己的话说，别整段贴。 ——');
  return lines.join('\n');
}

/**
 * 把一条条目渲染成**批量回执里的那一块**。
 *
 * 与 `renderV2Entry` 的差别只有一处：去掉末尾那句「输入序号继续查看，或输入 .bqs 重新搜索」
 * —— 那是给**交互屏**的下一步入口，批量回执是给她（模型）看的，这行纯占字数。
 * （v1 对应的是逐行过滤 `看整页：…` 那种入口行，理由相同。）
 */
function forBatch(entry) {
  return renderV2Entry(entry)
    .split('\n')
    .filter((line) => !/^\s*输入序号继续查看/.test(line))
    .join('\n')
    .trim();
}
