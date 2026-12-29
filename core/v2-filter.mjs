/**
 * 结构化字段筛选（2026-11-11）
 *
 * ── 缺口的现场 ────────────────────────────────────────────────────────
 *
 * 今天 10:04 的 run（`r-20261111-030446-df11`）里，玩家问
 * 「2025 MM 里有哪些命中即生效的野兽」。
 *
 * 她的做法：**凭记忆猜名字，一批一批批量查**
 *
 * ```js
 * #4 terms: ["巨蜘蛛 Giant Spider","狼 Wolf","巨章鱼 Giant Octopus",…]   ← 一批 10 个
 * #5 terms: ["巨蝎 Giant Scorpion","巨毒蛇 Giant Poisonous Snake",…]      ← 又一批
 * #6 terms: ["巨蝎","巨毒蛇","猛犸",…]                                    ← 换纯中文重查
 * #7 terms: ["恐狼","巨蜈蚣","巨黄蜂",…]                                  ← 第三批
 * ```
 *
 * 结果：猜中 26 种，**库里实际有 95 种**。她自己也承认：
 * 「不是全表索引，漏网的肯定还有」。
 *
 * ── 方法来自不全书 CHM 的「万兽大全速查表」───────────────────────────
 *
 * CHM 那三个速查表（万兽/万器/万法）的做法只有一句话：
 * **把筛选维度压进表格行的 tags 属性，然后按分词做包含判断**。
 *
 * ```html
 * <TR tags="中型 元素 无 4 MM25" monster="鸟羽人风舞术师Aarakocra Aeromancer">
 *        └体型 └类型 └传奇 └CR └出处
 * ```
 *
 * JS 里就是 `tags.includes(选中的值)` —— **没有正则、没有搜索、没有 NLP**。
 * 全库 671 条，遍历一遍就知道该显示谁。
 *
 * ── 为什么直接搬字段而不是搬 CHM 的数据 ──────────────────────────────
 *
 * CHM 速查表的 `_结构说明` 自己写着：
 *   「页面不含阵营·AC·HP·速度·属性值，需跳详述页」
 *
 * 而我们库里这些字段**全都有**（AC 2000 条 / HP 2003 / 速度 1902 / 属性 1985）。
 * ⇒ 缺的只是**入口**，数据我们更全。
 *
 * ── 只对 agent 通道开放 ─────────────────────────────────────────────
 *
 * 用户侧不动：用户继续敲 `.bqs 野兽` 这种自然语言，由她翻译成筛选条件。
 * 让用户记 JSON 是退步。
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { loadTags } from './v2-tags.mjs';
import { isAgentBannedBook } from './v2-render.mjs';

/** 内嵌生物旁挂索引（由 scripts/build-embedded-creatures.mjs 生成） */
const EMBEDDED_PATH = join(dirname(fileURLToPath(import.meta.url)), '..', 'data', 'embedded-creatures.jsonl');
const MULTIPLE_RARITIES = new Set(['多种稀有度', '多种珍稀度']);
// 规格可接在变体标题末尾，也可独占下一行。
const VARIANT_RARITY = /^[^\r\n]*(?:\r?\n[ \t]*)?[（(](普通|非普通|珍稀|极珍稀|传说|神器)[）)][。.]?[ \t]*(?:\r?\n|$)/;

/**
 * 各 kind 支持筛选的字段（白名单，防止乱传字段名）
 * @type {Record<string, string[]>}
 */
export const FILTERABLE = {
  /*
   * ⚠️ 「类型阵营」不进白名单（2026-11-11）：它是**自由文本**，实测有 819 种取值
   * （「中型亡灵 ，中立邪恶」「1级施法者（治疗者）； 小型类人（坎德人）， 混乱善良」…），
   * 列出来毫无意义。要按类型筛请用「生物类型」，按阵营筛用「阵营」。
   */
  /*
   * ── 防御三字段（2026-11-19 补）────────────────────────────────────
   *
   * 操作员问「有哪些怪有力场抗性」，原来答不出来。两层原因：
   *   ① `fields.抗性/免疫/易伤` 补写率只有 26%（123/474），
   *      已由 `scripts/fill-monster-defense-fields.mjs` 补到 615/958/79
   *   ② **白名单里根本没有这三个字段** —— 就算有值也筛不到
   *
   * ⚠️ 三个字段的取值是**逗号/顿号列表**（「寒冷，暗蚀」），
   *    所以匹配必须用「包含」而不是相等，`matchField` 默认就是 includes。
   *    `免疫` 还有个约定：分号前是伤害免疫、分号后是状态免疫
   *    （例：`毒素；魅惑，力竭`）。筛「免疫火焰」只该命中分号前那段，
   *    筛「免疫恐慌」只该命中分号后那段 —— 见 matchField 里的专门处理。
   */
  /*
   * ── 感官（2026-12-08 补）──────────────────────────────────────────
   *
   * 操作员问「CR 5 的怪物里有哪些有盲视，只通过索引系统给清单」。
   * 她走 filter：
   *   {"kind":"怪物","field":"感官","value":"盲视","crMin":5,"crMax":5}
   *   → 📋 没有匹配的条目（怪物 · 感官=盲视）
   * 于是她答「索引当前仍没有感官/盲视筛选项」。
   *
   * **她说得对** —— 白名单里确实没有这个字段，所以：
   *   ① `facets` 不会列出它（她看到的清单里当然没有）
   *   ② `matchField` 压根不会被调用（白名单检查先把它判成 false）
   *
   * ⚠️ 上一轮我把兜底写在 `matchField` 里，**永远走不到这里**。
   *    加白名单是前提，兜底才有机会生效。
   */
  /*
   * ── 2026-12-08：按**实测缺失率**补全（操作员要求"通用化"）─────────
   *
   * 加「感官」之后操作员追问：「正文兜底只兜感官？其他类型会不会出问题？」
   * 量了 2384 只怪的覆盖率，发现缺的不止一个：
   *
   *   技能  100% 缺失（1538 只有正文、0 条有字段）
   *   装备  100% 缺失（346 / 0）
   *   语言   75%（2078 / 519）
   *   体型   66%（2109 / 716）
   *   感官   65%（2074 / 725）
   *   阵营   55%（1558 / 696）
   *   抗性   35%（941 / 615）
   *   易伤   27%（108 / 79）
   *   免疫   13%（1102 / 958）
   *
   * ⚠️ **字段不在白名单里 = 这个 filter 完全用不了**（matchField 根本不被调用，
   *    facets 也不会列出来）。所以光加正文兜底不够，白名单必须一起放宽。
   *
   * 现在这 7 个字段都能"字段优先、正文兜底"，缺失率不再等于不可用。
   *
   * 未加的两个，理由写在下面各自的注释里。
   */
  怪物: [
    '生物类型', '体型', 'CR', '阵营',
    '抗性', '免疫', '易伤',
    '感官', '技能', '语言', '装备',
  ],
  魔法物品: ['品类', '稀有度', '需同调'],
  /*
   * ── 法术字段（2026-11-11 下午补）───────────────────────────────────
   *
   * 操作员问：「我如果问『推荐一些无豁免的二环法师法术』，
   *            它能准确找出法师职业，再准确找出其中不需要豁免的法术吗？
   *            如果不能，就是我们的索引不够完善，代表类似的问题还有一大堆。」
   *
   * **判断成立。** 查下来两处缺口：
   *
   *   ① `职业` 字段**存在**（数组，如 `["术士","法师","奇械师"]`），
   *      707 条法术里 61 条是「二环 + 法师」，但**没进白名单**，筛不出来。
   *   ② 「无豁免」**根本没有字段** —— 只能从正文判。
   *
   * ⇒ ① 直接放行（`职业` 是数组，匹配时用 includes）。
   *    ② 加一个**派生字段** `有豁免`：扫正文里有没有豁免相关字样，
   *       不是就标「无」。见 `deriveSaveField()`。
   */
  法术: ['环阶', '学派', '施法时间', '持续时间', '职业', '专注', '仪式', '有豁免'],
  装备: ['类别'],
  武器: ['伤害类型', '精通'],
  护甲: ['AC'],
};

/** 筛选结果上限（列清单用，不是分页） */
export const FILTER_MAX = 200;

/* ══════════ 派生字段：有豁免 / 无豁免（2026-11-11 下午）═════════════════
 *
 * ── 为什么必须派生 ────────────────────────────────────────────────────
 *
 * 索引里**没有**「这个法术要不要豁免」这个字段。原文写在正文里：
 *
 *   火球术     「…必须进行一次敏捷豁免。豁免失败者将受到 8d6 点火焰伤害…」
 *   镜影术     「…直到攻击命中你为止…」           ← 没有豁免
 *   匕首之云   「…进入区域或在其内开始回合时受到 4d4 挥洒伤害」← 没有豁免
 *
 * 而玩家问的恰恰是「有哪些**无豁免**的法术」——
 * 这是 2024 版构筑里非常高频的一类筛选（无豁免 = 不能被闪避）。
 *
 * ── 判据 ──────────────────────────────────────────────────────────────
 *
 * 正文里出现「豁免」相关字样 → `有`，否则 `无`。
 *
 * ⚠️ 这是个**启发式**，不是规则引擎。已知的误判方向：
 *   · 「你进行一次感知豁免以维持」（施法者自己的豁免）→ 会误判成 `有`
 *   · 「豁免成功则伤害减半」（确实是允许豁免）→ 判 `有`，正确
 *   · 升环/专注段落里提到豁免，但主体效果无豁免 → 可能误判成 `有`
 *
 * 所以回执里会写明「按正文判，个别需要自己核」。
 * 宁可保守判「有」（多列几条让她自己筛），不要漏掉真·无豁免的。
 */

/** 正文里出现这些字样就认为「允许豁免」 */
const SAVE_RE = /豁免|豁|Saving Throw|saving throw/;
/** 明显的「没有豁免」表述 */
const NO_SAVE_RE = /无需豁免|不需要豁免|没有豁免|无豁免检定|不需豁免/;

/**
 * 派生「有豁免 / 无豁免」。
 * @param {any} entry
 * @returns {'有' | '无' | ''}
 */
export function deriveSaveField(entry) {
  const body = String(entry?.body || '');
  if (!body) return '';
  if (NO_SAVE_RE.test(body)) return '无';
  return SAVE_RE.test(body) ? '有' : '无';
}

/* ══════════ 内嵌生物旁挂索引（2026-11-11）══════════════════════════════
 *
 * ── 为什么需要 ────────────────────────────────────────────────────────
 *
 * 操作员问「CR0 的野兽有多少」，她答 25 只 —— 但没有**巨苍蝇**。
 * 操作员的判断：
 *   「巨苍蝇确实是魔法物品没错，只是它其中也有生物数据，
 *     所以也是一种生物，属于两个词条都能找到」
 *
 * 巨苍蝇在《城主指南2024》里是「乌木苍蝇雕像」变形后的生物，
 * 条目 kind 是 `魔法物品规则`，但正文带完整 stat block：
 *
 *   巨苍蝇Giant Fly
 *   大型野兽，无阵营
 *   AC 11   HP 19（3d10+3）
 *
 * ⇒ 不能改它的 kind（它确实是魔法物品），而是让它**同时**出现在生物这一侧。
 *
 * 同类还有 27 条：法术召唤出来的灵魄（野兽灵魄/元素灵魄…）、
 * 子职伙伴（大地野兽/天空野兽）、物品召唤物（守护狼/觅音师）。
 *
 * 由 `scripts/build-embedded-creatures.mjs` 生成。
 */
/** @type {any[] | null} */
let embeddedCache = null;
/**
 * 读旁挂索引（懒加载，文件不存在就当空）。
 * @returns {any[]}
 */
function loadEmbedded() {
  if (embeddedCache) return embeddedCache;
  try {
    embeddedCache = readFileSync(EMBEDDED_PATH, 'utf8')
      .trim()
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l));
  } catch {
    embeddedCache = [];
  }
  return embeddedCache;
}

/**
 * 取某个字段的所有可选值（让模型知道能筛什么）。
 *
 * @param {any[]} entries loadV2().entries
 * @returns {Record<string, Record<string, string[]>>}
 */
export function filterFacets(entries) {
  /** @type {Record<string, Record<string, Set<string>>>} */
  const out = {};
  for (const e of entries) {
    if (e.searchable === false) continue;
    const spec = FILTERABLE[/** @type {string} */ (e.kind)];
    if (!spec) continue;
    for (const field of spec) {
      /*
       * ── facets 也走统一取值器（2026-12-08）──────────────────────────
       *
       * 原来只读 `f[field]`。字段缺失的条目就**不进清单** ——
       * 于是操作员看到的「可筛选的字段」里连「感官」都没有，
       * 而她说「索引当前仍没有感官/盲视筛选项」时，**这句话是对的**。
       *
       * 白名单已补上「感官」，但如果这里仍只读字段，
       * 725/2384 的覆盖率会让它看起来像个几乎筛不到东西的废字段。
       */
      const s = fieldValue(e, field);
      if (!s) continue;
      if (!out[e.kind]) out[e.kind] = {};
      if (!out[e.kind][field]) out[e.kind][field] = new Set();
      out[e.kind][field].add(s);
    }
  }
  /** @type {Record<string, Record<string, string[]>>} */
  const final = {};
  for (const [kind, fields] of Object.entries(out)) {
    final[kind] = {};
    for (const [field, set] of Object.entries(fields)) {
      final[kind][field] = [...set].sort();
    }
  }
  return final;
}

/**
 * 单个字段是否匹配（抽出来给多条件复用）。
 *
 * ── 三类字段，判法不同 ────────────────────────────────────────────────
 *
 * ① **派生字段**（`有豁免`）：索引里没有，从正文算
 * ② **数组字段**（`职业`）：`["术士","法师","奇械师"]`，任一元素包含即通过。
 *    不能直接 String(array) —— 会变成 "术士,法师,奇械师"，
 *    虽然 includes 也能中，但 `"士,法"` 这种子串会误命中。
 * ③ **普通字段**：子串包含；`CR` 例外，用精确比较（否则 "1" 会命中 "1/4"）
 *
 * @param {any} e 条目
 * @param {any} f e.fields
 * @param {string} field
 * @param {string} want
 * @param {(s:any) => number|null} crOf
 */
/**
 * ── 统一的「字段优先、正文兜底」取值器（2026-12-08）─────────────────
 *
 * ── 为什么需要它（操作员的追问）─────────────────────────────────────
 *
 * 操作员：「正文兜底只兜"感官"？其他类型会不会出问题？
 *         毕竟我们要的是 tag 系统的通用化」
 *
 * 量了一次全字段覆盖率（2384 只怪）：
 *
 *   字段    有fields  正文里有   缺失率
 *   技能        0      1538     **100%**
 *   装备        0       346     **100%**
 *   语言      519      2078      75%
 *   体型      716      2109      66%
 *   感官      725      2074      65%
 *   阵营      696      1558      55%
 *   抗性      615       941      35%
 *   易伤       79       108      27%
 *   免疫      958      1102      13%
 *   速度     1893      2109      10%
 *   CR       2000      2055       3%
 *   生物类型  2060      2192       6%
 *   AC/HP    2075      1931       0%
 *
 * ⇒ 只有**感官**一个特例是不够的 —— 技能和装备**完全是空的**。
 *
 * ── 为什么在读取层兜底、而不是回去修解析 ────────────────────────────
 *
 * `fields` 来自 100+ 个 `scripts/build-*-scaffold.mjs`，每个书一个脚本、
 * 各自写自己的 grab 正则。要修覆盖率就得逐本改、再全库重建 ——
 * 而索引是 FROZEN 的（`entries-all.FROZEN.jsonl`），重建代价极大。
 *
 * 所以在**读取层**统一补：`fieldValue(e, field)` —— 有字段用字段，
 * 没有就从正文按该字段的行首标签抓一次。这条兜底对所有字段一视同仁，
 * 不再是"感官专用"。
 *
 * ⚠️ 兜底只在**字段为空**时启用：字段有值说明解析正确（含缩写、特殊写法），
 *    别拿正文的粗糙结果去覆盖它。
 */

/** 每个字段在正文里的行首标签（与数据卡排版一致）。 */
/**
 * ⚠️ **必须锚定行首或行内字段边界**（2026-12-08 血泪）。
 *
 * 第一版写成 `/抗性\s*[：:]?\s*([^\n]{0,120})/` —— 正文里**任何**
 * 出现「抗性」二字的地方都会命中。实测把这三条误判成"力场抗性"：
 *
 *   珊娜萨             「戒指（力场）ring of resistance (force)。」  ← 物品名
 *   奥西巴斯祭司       「…其在生物或物件内部结束回合时受5（1d10）力场伤害。」← 伤害不是抗性
 *
 * 12 条里 3 条是假的（真值 9）。力场抗性的既有测试当场红。
 *
 * ⇒ 兜底只在**字段行**上生效：
 *    · `^` 行首（数据卡每个字段独占一行）
 *    · 或前面是空白/全角空格（有的卡片把整张挤成一行，字段之间用空格分隔）
 *    · 或前面是**上一个字段值的结尾**（粘连情况，见下）
 * 并且在 `[：:]` 之后**必须**真的跟着内容 —— 不能是「抗性」出现在句子中间。
 *
 * ⚠️ **粘连情况必须留口子**（2026-12-08，庞巨蟹）：
 *
 *   实测某张卡把两个字段粘成一行，中间**没有任何分隔**：
 *
 *     技能：隐匿+2感官：盲视30尺，被动察觉10语言：—挑战等级：
 *
 *   严格锚定「行首/空白前」会把 `感官` 漏掉（前一个字符是 `2`）。
 *   ⇒ 允许「前一个字符是数字或中文」这种**紧贴**，但**必须带冒号**
 *     （`感官：` / `感官:`）—— 正文叙述里不会出现「感官：」这种形态，
 *     所以加冒号这个约束不会把误判放回来。
 */
/** @type {Record<string, RegExp>} */
/*
 * ── 两种数据卡排版，必须都认（2026-12-08 二修）──────────────────────
 *
 *   ① 空格分隔（2024/2025 主流，且**没有冒号**）：
 *        `装备 材料包`      `感官 黑暗视觉60尺；被动察觉13`
 *   ② 冒号分隔（2014 系）：
 *        `感官：盲视30尺`   `技能：隐匿+2`
 *
 * 第一版要求「必须有冒号」→ ① 那种全部落空（装备从 8 掉到 0）。
 * 第二版允许无冒号 → 正文叙述里的「获得抗性」「装备」又全命中。
 *
 * ⇒ 最终判据：
 *    · **有冒号** = 明确是字段行，前面可以是任何东西（含粘连 `隐匿+2感官：`）
 *    · **无冒号** = 必须是**行首**或**全角/半角空格之后**，且后面紧跟值
 *
 * ⇒ 两条铁律：① **不能匹配正文中间的词**（否则「受到力场伤害」被当成抗性）；
 *             ② 粘连必须带冒号（正文叙述里不会出现「感官：」这种形态）。
 *
 * 两者合起来才能既认 `装备 材料包` 又不误伤 `穿戴着其生前的装备`。
 */
/**
 * 行首或空白之后的裸字段名（无冒号写法）。
 * @param {string} name
 * @returns {RegExp}
 */
function bareAfterSpace(name) {
  return new RegExp(`(?:^|[\\s\\u3000])${name}\\s+([^\\n]{0,160})`);
}

/**
 * 带冒号的字段名，前面允许粘连（`隐匿+2感官：` 这种）。
 * @param {string} name
 * @param {number} [len]
 * @returns {RegExp}
 */
function withColon(name, len = 160) {
  return new RegExp(`(?:^|[\\s\\u3000]|[\\d\\u4e00-\\u9fa5])${name}\\s*[：:]\\s*([^\\n]{0,${len}})`);
}

/** @type {Record<string, RegExp>} */
const FIELD_LABEL = {
  感官: new RegExp(`(?:${withColon('感官').source}|${bareAfterSpace('感官').source})`),
  语言: new RegExp(`(?:${withColon('语言').source}|${bareAfterSpace('语言').source})`),
  /*
   * 技能要小心：「技能」在正文里几乎总出现在叙述中（"获得该技能"）。
   * 字段行的形态是 `技能 察觉+14，隐匿+6` / `技能：隐匿+2` —— 后面紧跟"技能名+数值"。
   */
  技能: new RegExp(`(?:^|[\\s\\u3000]|[\\d\\u4e00-\\u9fa5])技能\\s*[：:]?\\s*([\\u4e00-\\u9fa5]{2,4}[+-]\\d[^\\n]{0,120})`),
  装备: new RegExp(`(?:${withColon('装备').source}|${bareAfterSpace('装备').source})`),
  抗性: new RegExp(`(?:${withColon('抗性', 120).source}|${bareAfterSpace('抗性').source})`),
  免疫: new RegExp(`(?:${withColon('免疫').source}|${bareAfterSpace('免疫').source})`),
  易伤: new RegExp(`(?:${withColon('易伤', 120).source}|${bareAfterSpace('易伤').source})`),
  速度: new RegExp(`(?:${withColon('速度', 120).source}|${bareAfterSpace('速度').source})`),
  阵营: new RegExp(`(?:${withColon('阵营', 80).source}|${bareAfterSpace('阵营').source})`),
  体型: /^(?:微型|小型|中型|大型|巨型|超巨型)/,
};

/**
 * 正文里这些字段的后面可能紧跟下一个字段，必须截断。
 * 不截会把后续整段特质/动作吞进来（实测感官因此把"特质里提到盲视"误判成"有盲视"）。
 */
/*
 * 尾部截断：下一个字段名的出现处就是本字段的结尾。
 *
 * ⚠️ 第一版要求字段名**后面跟字母或中文**，于是 `语言：—挑战等级：`
 *    这种（冒号后是破折号）漏掉了 —— 庞巨蟹的感官值把「语言：—」也吞了进来。
 *    现在允许后面是冒号、破折号、空白、或者直接结束。
 */
const FIELD_TAIL = /(?:感官|语言|技能|装备|抗性|免疫|易伤|速度|挑战等级|CR\b|熟练加值|特质|动作|反应|传奇|巢穴|豁免)\s*[：:]?\s*(?=[A-Za-z\u4e00-\u9fa5—－-]|$)/;

/**
 * 取一个条目的某字段值：**字段优先，正文兜底**。
 *
 * @param {{ body?: string, fields?: Record<string, unknown> }} e
 * @param {string} field
 * @returns {string} 取不到返回空串
 */
export function fieldValue(e, field) {
  const own = String(e?.fields?.[field] ?? '').trim();
  if (own) return own;
  const re = FIELD_LABEL[field];
  if (!re) return '';
  const body = String(e?.body ?? '');
  const m = re.exec(body);
  if (!m) return '';
  /* 体型那种兜底：匹配的是行首类型词本身，不需要截断 */
  if (field === '体型') return m[0] ?? '';
  /*
   * ⚠️ 取值要取**第一个非空捕获组**（2026-12-08）。
   *
   * `FIELD_LABEL` 里有些字段是两条正则拼起来的（冒号写法 | 空格写法），
   * 每条各带一个捕获组。合并后组号是：
   *   m[1] = 冒号分支的值（**没命中时是 undefined**）
   *   m[2] = 空格分支的值
   *
   * 第一版固定取 `m[1]` —— 空格写法的 `装备 材料包` 全部拿到空串，
   * 于是「装备=材料包」命中 0 条（真值 8）。
   */
  const raw = String(m.slice(1).find((x) => typeof x === 'string' && x) ?? '');
  /*
   * 从**内容开头**找 tail。注意 m[1] 已经跳过了标签本身，
   * 所以要在 raw 里找"下一个字段名"。
   */
  const cut = FIELD_TAIL.exec(raw);
  return (cut && cut.index > 0 ? raw.slice(0, cut.index) : raw).trim();
}

/**
 * 感官取值 —— 现在只是 `fieldValue` 的薄包装（2026-12-08 通用化）。
 *
 * 原来这里是"感官专用"的解析函数，操作员追问「正文兜底只兜感官？
 * 其他类型会不会出问题」之后统一到 `fieldValue(e, field)`：
 * 那条兜底对**所有** filter 字段一视同仁。
 *
 * 保留这个名字只是为了少改调用点，逻辑不在这里了。
 *
 * @param {{ body?: string, fields?: Record<string, unknown> }} e
 * @param {Record<string, unknown>} f
 * @returns {string}
 */
function sensesOfEntry(e, f) {
  return fieldValue(e, '感官');
}

const EXACT_FILTER_FIELDS = new Set(['稀有度', '需同调', '环阶', '有豁免']);

/**
 * @param {{ body?: string }} e
 * @param {Record<string, unknown>} f
 * @param {string} field
 * @param {string} want
 * @param {(v: unknown) => number | null} crOf
 * @returns {boolean}
 */
function matchField(e, f, field, want, crOf) {
  if (field === '有豁免') return deriveSaveField(e) === want;
  /*
   * 感官：字段没有就从**正文**解析（2026-12-08）。见 `sensesOfEntry` 的现场。
   */
  if (field === '感官') {
    const v = sensesOfEntry(e, f);
    if (!v) return false;
    return v.includes(want);
  }
  /*
   * ── 免疫要分「伤害段 / 状态段」────────────────────────────────────
   *
   * `fields.免疫` 的约定是 `伤害；状态`：
   *   半巫妖 = `暗蚀，毒素，心灵；魅惑，耳聋，力竭，恐慌…`
   *   眼魔巢穴 = `；倒地`（只有状态，伤害段空）
   *
   * 如果不分段落直接 includes：
   *   · 筛「免疫毒素」会同时命中「毒素；…」和「；…，毒素」两种位置 —— 这在
   *     语义上**都对**，所以不做过度限制；
   *   · 但筛「免疫火焰」如果命中了「；火焰」那种状态段是不可能出现的，
   *     真正的风险是把**状态名**当伤害类型问。
   *
   * 所以只做一件最小的事：**值里出现该词就算命中**（沿用库里的包含约定），
   * 但把「伤害类型词」和「状态词」都能查 —— 用户问「免疫什么」时两者都要。
   * 这条注释存在的意义是：别以为 `；` 前的空段是个 bug。
   */
  if (field === '免疫' || field === '抗性' || field === '易伤') {
    /* 也走统一取值器：这三个字段实测缺失率 35%/13%/27% */
    const v = fieldValue(e, field);
    if (!v) return false;
    return v.includes(want);
  }
  /*
   * ── 其余字段全部走统一取值器（2026-12-08 通用化）──────────────────
   *
   * 原来这里只有 `const v = String(f[field] ?? '')` —— **纯字段**。
   * 现在一律 `fieldValue(e, field)`：字段有值用字段，没有就从正文兜底。
   *
   * 覆盖到的缺口（2384 只怪实测）：
   *   技能 100% 缺失、装备 100% 缺失、语言 75%、体型 66%、阵营 55%
   * ⇒ 这些字段原来在 filter 里**基本等于不存在**。
   */
  const raw = f[field];
  if (Array.isArray(raw)) return raw.some((x) => String(x ?? '').includes(want));
  const v = fieldValue(e, field);
  if (!v) return false;
  if (field === 'CR') return crOf(v) === crOf(want);
  if (EXACT_FILTER_FIELDS.has(field)) return String(v).trim() === want;
  if (field === '体型') {
    const esc = want.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`(?:^|或)${esc}(?:$|或|（|\\()`).test(String(v).trim());
  }
  return v.includes(want);
}

/**
 * 按结构化字段筛条目。
 *
 * ── 判据 ──────────────────────────────────────────────────────────────
 *
 * ① `kind`   必须是 FILTERABLE 里的 key（防乱传）
 * ② `field`  必须在该 kind 的白名单里
 * ③ 值匹配用**包含**（照抄 CHM 的 tags 分词包含）：
 *      `生物类型: "野兽"` 命中 `"野兽"`，也命中 `"野兽/邪魔"`
 *      `CR: "1/4"` 精确；`CR: "1"` 不命中 `"1/4"`（否则 1 会把 1/4 1/8 全捞进来）
 * ④ `crMax` 单独支持：CR 是数值，范围查询才符合真实需求
 *
 * ── ⚠️ 这里是**闭区间**，和 `searchByTag` 的 `[crMin, crMax)` 不一样 ──
 *
 *   filter：      cr >= crMin && cr <= crMax   ⇒ crMin=5, crMax=5 = CR 恰好 5
 *   searchByTag： cr >= crMin && cr <  crMax   ⇒ crMin=5, crMax=6 = CR 恰好 5
 *
 * 两套 API 本来就不一致（一个是"筛选区间"，一个是"分桶"）。
 * 现场证据：操作员让 bot「只通过索引系统给清单」，她选的正是 filter：
 *   {"field":"感官","value":"盲视","crMin":5,"crMax":5}
 * —— 在 filter 的语义下**写法是对的**，返回空是别的原因（白名单+字段缺失）。
 *
 * 别为了"统一"去改其中一套：那会让已经写对的调用突然错位。
 *    （玩家问的往往是「CR≤1 的野兽」）
 *
 * @param {any[]} entries
 * @param {{ kind: string, field?: string, value?: string, crMin?: number, crMax?: number, nameLike?: string, max?: number, all?: Array<{field:string, value:string}>, tag?: {parent:string, child:string} }} q
 * @param {Map<string, any>} [byId] 当前条目的 ID 索引
 * @returns {Array<{ entry: any, why: string, childTitles?: string[] }>}
 */
export function filterEntries(entries, q, byId) {
  const kind = String(q.kind || '').trim();
  /*
   * ⚠️ 第 585 行原来是 `if (!kind || !FILTERABLE[kind]) return []`（2026-12-09 修）。
   *
   * `FILTERABLE` 只登记了**有结构化字段**的 6 种 kind（怪物/魔法物品/法术/装备/武器/护甲）。
   * 设定轴 kind（世界观/种族/规则/DM工具箱…）**没有 fields，但有 tag** ——
   * 它们被这一行直接挡在门外，于是
   *     filter{kind:'世界观', tag:{parent:'位面', child:'位面名'}}  → 0 条
   * 而 searchByTag('位面','位面名') 明明有 67 条。
   *
   * ⇒ 放行「没有 FILTERABLE 但走纯 tag 查询」的情况。
   */
  const TAG_ONLY_KINDS = new Set(['世界观', '种族', '规则', 'DM工具箱', '宇宙学', '战役创作',
    '冒险创作', '背景', '据点', '运作规则', '冒险', '角色创建', '术语', '问答', '巨龙',
    '基础规则', '技能', '状态', '动作', '效应区域', '危害', '载具', '种族特质']);
  const tagOnlyKind = TAG_ONLY_KINDS.has(kind);
  if (!kind) return [];
  if (!FILTERABLE[/** @type {string} */ (kind)] && !tagOnlyKind) return [];
  const max = Math.min(Number(q.max ?? FILTER_MAX) || FILTER_MAX, 500);

  const field = q.field ? String(q.field).trim() : '';
  const want = q.value === undefined || q.value === null ? '' : String(q.value).trim();
  /* 设定轴 kind 的字段条件一律不支持（它们没有 fields），只看 tag */
  if (field && !tagOnlyKind && !(FILTERABLE[/** @type {string} */ (kind)] || []).includes(field)) return [];
  const conds = Array.isArray(q.all) && q.all.length
    ? q.all.map((c) => ({ field: String(c.field ?? '').trim(), value: String(c.value ?? '').trim() }))
    : (field ? [{ field, value: want }] : []);
  const rarities = conds.filter((c) => c.field === '稀有度');

  /** CR 解析：`1/4` → 0.25，`5` → 5 */
  /** @param {any} s */
  const crOf = (s) => {
    const t = String(s ?? '').trim();
    const m = /^(\d+)\s*\/\s*(\d+)$/.exec(t);
    if (m) return Number(m[1]) / Number(m[2]);
    const n = Number(t);
    return Number.isFinite(n) ? n : null;
  };

  const hasCR = q.crMin !== undefined || q.crMax !== undefined;
  const nameLike = String(q.nameLike || '').trim();
  const taggedIds = new Set();
  const taggedChildren = new Map();
  const wantedTag = q.tag;
  if (wantedTag !== undefined) {
    if (!wantedTag?.parent || !wantedTag.child) return [];
    byId ??= new Map(entries.map((entry) => [entry.id, entry]));
    for (const row of loadTags() ?? []) {
      if (!row.tags.some((tag) => tag.parent === wantedTag.parent && tag.child === wantedTag.child)) continue;
      const entry = byId.get(row.id);
      if (!entry || entry.searchable === false || isAgentBannedBook(entry) || isAgentBannedBook(row)) continue;
      // 《荒洲探险家指南》把守护狼数据卡的动作拆成了单独的物品索引行。
      if (kind === '魔法物品' && entry.book === '荒洲探险家指南' && entry.titleCn === '动作' &&
          entry.fields?.['属于'] === '野性守护者的毛皮' && entry.body?.includes('守护狼发动两次攻击')) continue;
      /*
       * ⚠️ 变体归父这条分支原本只挑了 `kind === '魔法物品'` 的条目，
       *    但**变体自己的 kind 常常是 `魔法物品规则`**（2026-12-08 现场）。
       *
       * 实测《城主指南2024》艾恩石的 14 个变体（吸收/机敏/…/防护/再生…）：
       *   · parentId 正确指向父条目 01610
       *   · 父条目 children 里也确实列着它们
       *   · 父条目稀有度 = 多种珍稀度（MULTIPLE_RARITIES 认这个值）
       *   ⇒ 三个条件都满足，**唯独 `entry.kind === '魔法物品'` 不成立**
       *     （变体是 `魔法物品规则`），于是整条被跳过。
       *
       * 后果：`nameLike=艾恩石 + tag=加值/AC加值` 返回 0 条，
       * 而正确答案是 1 条（艾恩石·防护，正文写着「你的AC获得+1加值」）。
       *
       * 同一行下面本来就已经有一处 `|| entry.kind === '魔法物品规则'`，
       * 说明作者知道这个 kind 差异 —— 只是这个判断没延伸到外层条件。
       */
      if (kind === '魔法物品' && (entry.kind === kind || entry.kind === '魔法物品规则') &&
          entry.parentId && entry.parentId !== entry.id && entry.titleCn) {
        // 误挂关系也可能同时写进 parentId、父条目的 children 和「属于」。
        const hasOwnItemFields = entry.fields?.['品类'] && entry.fields?.['稀有度'];
        const parent = byId.get(entry.parentId);
        const rarity = parent?.fields?.['稀有度'];
        if (!hasOwnItemFields && parent?.kind === kind && rarity && parent.book === entry.book && parent.page === entry.page) {
          const listed = parent.children?.some(
            (/** @type {string | { titleCn?: string }} */ child) =>
              (typeof child === 'string' ? child : child?.titleCn) === entry.titleCn,
          );
          if (listed || entry.fields?.['属于'] === parent.titleCn) {
            if (parent.searchable === false || isAgentBannedBook(parent)) continue;
            if (listed && MULTIPLE_RARITIES.has(rarity)) {
              const variantRarity = entry.fields?.['稀有度'] || entry.body?.trimStart().match(VARIANT_RARITY)?.[1];
              if (variantRarity) {
                if (!rarities.every((c) => c.value === variantRarity)) continue;
                if (!taggedChildren.has(parent.id)) taggedChildren.set(parent.id, new Set());
                taggedChildren.get(parent.id).add(entry.titleCn);
                continue;
              }
            }
            taggedIds.add(parent.id);
            continue;
          }
        }
      }
      if (entry.kind === kind) taggedIds.add(entry.id);
    }
  }

  const out = [];
  for (const e of entries) {
    if (e.searchable === false) continue;
    if (e.kind !== kind) continue;
    const children = taggedChildren.get(e.id);
    if (q.tag && !taggedIds.has(e.id) && !children) continue;
    const f = e.fields || {};

    /*
     * ── 设定轴 kind 没有结构化字段，只按 tag 筛（2026-12-09 补）─────
     *
     * 实测缺口：`filter{kind:'世界观', tag:{parent:'位面', child:'位面名'}}` 返回 **0 条**，
     * 而 `searchByTag('位面','位面名')` 返回 67 条。
     *
     * 根因在下面这行的守卫：
     *     if (!(FILTERABLE[kind] || []).includes(c.field)) { matched = false; break; }
     * `FILTERABLE` 只有 6 种 kind（怪物/魔法物品/法术/装备/武器/护甲），
     * **世界观 / 种族 / 规则 / DM工具箱 全都不在里面** —— 它们没有结构化字段，
     * 但**有 tag**（设定轴就是为它们设计的）。
     *
     * ⇒ 允许这些 kind 走「纯 tag 筛」：没有 field 条件时直接放行。
     *    它们本来就没有 fields，加字段条件反而无意义。
     */
    const TAG_ONLY_KINDS = ['世界观', '种族', '规则', 'DM工具箱', '宇宙学', '战役创作',
      '冒险创作', '背景', '据点', '运作规则', '冒险', '角色创建', '术语', '问答', '巨龙',
      '基础规则', '技能', '状态', '动作', '效应区域', '危害', '载具', '种族特质'];
    const tagOnly = TAG_ONLY_KINDS.includes(String(kind));

    let matched = true;
    for (const c of conds) {
      if (!c.field) continue;
      /* 设定轴 kind 没有结构化字段，只允许纯 tag 查询 */
      if (tagOnly) { matched = false; break; }
      if (!(FILTERABLE[/** @type {string} */ (kind)] || []).includes(c.field)) { matched = false; break; }
      if (c.field === '稀有度' && wantedTag && MULTIPLE_RARITIES.has(f.稀有度)) {
        if (children || f.稀有度 === c.value) continue;
        matched = false;
        break;
      }
      if (!matchField(e, f, c.field, c.value, crOf)) { matched = false; break; }
    }
    if (!matched) continue;

    /* CR 范围 */
    if (hasCR) {
      const cr = crOf(f.CR);
      if (cr === null) continue;
      if (q.crMin !== undefined && cr < Number(q.crMin)) continue;
      if (q.crMax !== undefined && cr > Number(q.crMax)) continue;
    }

    /* 名字模糊（可选，用来「野兽里找名字带狼的」） */
    if (nameLike && !String(e.titleCn ?? '').includes(nameLike)) continue;

    const why = field
      ? `${field}=${field === '稀有度' && children ? want : String(f[field] ?? '')}`
      : (hasCR ? `CR ${String(f.CR ?? '?')}` : '');
    out.push({ entry: e, why, ...(children ? { childTitles: [...children] } : {}) });
  }

  /*
   * ── 并入「内嵌生物」（2026-11-11）──────────────────────────────────
   *
   * 巨苍蝇这类：条目本身是魔法物品（kind=魔法物品规则），但正文里有完整
   * stat block（「大型野兽，无阵营 / AC 11 / HP 19」）。
   * 操作员的判断：「属于两个词条都能找到」。
   *
   * 所以筛「生物类型=野兽」时把它也带出来，**但标注它挂在哪个宿主下**，
   * 免得她以为书里真有一个独立的「巨苍蝇」怪物条目。
   */
  if (kind === '怪物' && !q.tag) {
    /*
     * ⚠️ 已经作为**真条目**出现在结果里的生物，不再从旁挂索引重复计入（2026-11-19）。
     *
     * 这一条是 2026-11-19 改 kind 之后才暴露出来的：
     * 《鸦阁》那 20 个怪物页原本 kind=世界观，所以它们**进不了** `out`，
     * 只能靠旁挂索引出现一次 —— 那时不会重复。
     * 改成 kind=怪物 之后，它们既在 `out` 里、又在旁挂索引里，
     * 于是 `filter{生物类型=亡灵}` 会把「杜拉罕」列两遍、三遍。
     *
     * 去重键用 `书名|简化标题` —— 不能只按标题，因为不同书的同名怪物
     * （鸦阁指南的杜拉罕 vs 魔障深藏的杜拉罕）是**两个都要保留**的。
     */
    const seenReal = new Set(
      out.map((r) => `${String(r.entry.book || '').trim()}|${String(r.entry.titleCn || '').replace(/\s+/g, '').toLowerCase()}`),
    );

    /*
     * ⚠️ 旁挂索引**只有** 生物类型/体型/阵营/CR/AC/HP 这几列（见
     * `scripts/build-embedded-creatures.mjs` 的 out.push 结构）。
     *
     * 所以按 `抗性` / `免疫` / `易伤` 筛的时候，内嵌生物**一条都不该出现** ——
     * 它们没有这个字段。2026-11-19 加这三个字段时忘了这一条，
     * 结果是每个内嵌生物都被无条件放进结果（下面那些 if 只认 4 个已知字段，
     * 未知字段一律「不 continue」= 通过）。
     * 实测：筛「抗性=力场」返回 129 条，前几条全是「大地野兽」「钢铁守卫」
     * 这种根本没有抗性数据的召唤物。
     *
     * ⇒ 白名单放行：只有这几列能参与内嵌生物的筛选。
     */
    const EMB_FIELDS = new Set(['生物类型', '体型', '阵营', 'CR']);
    const fieldIsEmb = !field || EMB_FIELDS.has(field);
    /* 多条件（all）里只要有一个字段旁挂不认，整体就不参与 */
    const allIsEmb = !(Array.isArray(q.all) && q.all.length)
      || q.all.every((c) => EMB_FIELDS.has(String(c.field ?? '').trim()));
    const embEligible = fieldIsEmb && allIsEmb;

    for (const c of (embEligible ? loadEmbedded() : [])) {
      const embKey = `${String(c.hostBook || '').trim()}|${String(c.name || '').replace(/\s+/g, '').toLowerCase()}`;
      if (seenReal.has(embKey)) continue;
      let embMatched = true;
      for (const cond of conds) {
        if (!cond.field) continue;
        if (cond.field === '生物类型' && cond.value && !String(c.生物类型 || '').includes(cond.value)) { embMatched = false; break; }
        if (cond.field === '体型' && cond.value && !String(c.体型 || '').includes(cond.value)) { embMatched = false; break; }
        if (cond.field === '阵营' && cond.value && !String(c.阵营 || '').includes(cond.value)) { embMatched = false; break; }
        if (cond.field === 'CR' && cond.value) {
          const a = crOf(c.CR);
          if (a === null || a !== crOf(cond.value)) { embMatched = false; break; }
        }
      }
      if (!embMatched) continue;
      if (hasCR) {
        const cr = crOf(c.CR);
        /* 内嵌生物常常没写 CR（灵魄按环阶算），没 CR 时 CR 条件不通过 */
        if (cr === null) continue;
        if (q.crMin !== undefined && cr < Number(q.crMin)) continue;
        if (q.crMax !== undefined && cr > Number(q.crMax)) continue;
      }
      if (nameLike && !String(c.name || '').includes(nameLike)) continue;
      out.push({
        entry: {
          titleCn: c.name,
          titleEn: c.nameEn,
          kind: c.hostKind,
          book: c.hostBook,
          fields: { 生物类型: c.生物类型, 体型: c.体型, 阵营: c.阵营, CR: c.CR, AC: c.AC, HP: c.HP },
          /* 标记：这不是独立条目，是宿主正文里的一段 */
          __embeddedIn: c.hostTitle,
          __embeddedId: c.hostId,
        },
        why: `${field || 'type'}=${c.生物类型}`,
      });
    }
  }

  /* 排序：CR 升序（查怪物时这是最有用的顺序），其次名字 */
  out.sort((a, b) => {
    const ca = crOf(a.entry.fields?.CR);
    const cb = crOf(b.entry.fields?.CR);
    if (ca !== null && cb !== null && ca !== cb) return ca - cb;
    return String(a.entry.titleCn).localeCompare(String(b.entry.titleCn));
  });

  /*
   * ⚠️ 截断必须让调用方知道（2026-11-11）。
   *
   * 原来直接 `return out.slice(0, max)` —— 354 条法师法术被切成 200 条，
   * 但回执里一个字都没提。她会把 200 条当成全部，**而且完全看不出来**。
   * 这跟「猜名字漏掉 69 只野兽」是同一类错误：答案看着完整，其实缺了。
   *
   * 挂一个 `__truncated` 属性（数组本身不变，向后兼容）。
   */
  const sliced = out.slice(0, max);
  Object.defineProperty(sliced, '__truncated', {
    value: out.length > max,
    enumerable: false,
  });
  Object.defineProperty(sliced, '__total', {
    value: out.length,
    enumerable: false,
  });
  return sliced;
}

/**
 * 渲染筛选结果。
 *
 * ⚠️ 必须说明「这是筛选子集」并给出总数 ——
 * 否则模型会以为这就是全部，自信地给出漏了的答案。
 *
 * @param {Array<{entry:any, why:string, childTitles?:string[]}>} rows
 * @param {{kind:string, field?:string, value?:string, crMin?:number, crMax?:number, capped?:boolean, all?: Array<{field:string, value:string}>, tag?: {parent:string, child:string}}} q
 */
export function renderFilterHits(rows, q) {
  const cond = [];
  /*
   * 多条件（`all`）时把每个条件都写进标题 ——
   * 否则回执只写「法术 · 共 33 条」，她看不出这 33 条是按什么筛的。
   */
  if (Array.isArray(q.all) && q.all.length) {
    for (const c of q.all) cond.push(`${c.field}=${c.value}`);
  } else if (q.field) {
    cond.push(`${q.field}=${q.value}`);
  }
  if (q.tag) cond.push(`tag=${q.tag.parent}/${q.tag.child}`);
  if (q.crMin !== undefined || q.crMax !== undefined) {
    cond.push(`CR ${q.crMin !== undefined ? '≥' + q.crMin : ''}${q.crMin !== undefined && q.crMax !== undefined ? ' 且 ' : ''}${q.crMax !== undefined ? '≤' + q.crMax : ''}`);
  }
  const label = `${q.kind}${cond.length ? ' · ' + cond.join(' · ') : ''}`;

  /*
   * 截断提示（2026-11-11）：`filterEntries` 在结果被切片时会挂 `__truncated`。
   * 不说的话她会把切出来的当成全部。
   */
  const truncated = Boolean(/** @type {any} */ (rows).__truncated);
  const totalAll = Number(/** @type {any} */ (rows).__total ?? rows.length);
  const headSuffix = truncated ? `（只列前 ${rows.length} 条，实际共 ${totalAll} 条）` : '';

  const lines = [`📋 「${label}」共 ${rows.length} 条${headSuffix}：`];
  for (const r of rows) {
    const e = r.entry;
    const cr = e.fields?.CR ? ` CR${e.fields.CR}` : '';
    /*
     * 只列数据本身，**不写「这不是独立条目」这类说明**（2026-11-20 操作员裁定）。
     *
     * 原来这里内嵌生物会印一句「（在「巨虫术」里，不是独立条目）」。
     * 那是**实现细节泄漏** —— 用户问「有哪些 CR0 的野兽」，
     * 他要的是名单，不需要知道我们内部怎么存的。
     *
     * 而且这跟下面那段注释（2026-11-11）是同一个错误：
     * 回执里写解释性的话，模型会**原样复述给用户**。
     * 用户已经因为这类话术骂过一次，别再犯。
     *
     * `__embeddedIn` 仍然保留在数据里（去重、`renderV2Entry` 判断用），
     * 只是**不再输出到回执**。
     */
    const children = r.childTitles ? `（${r.childTitles.join('、')}）` : '';
    lines.push(`  · ${e.titleCn}${children}${cr}　${e.book}`);
  }
  /*
   * ⚠️ 这里**不要写解释性的话**（2026-11-11 线上实测）。
   *
   * 原来这里有一行 `（这是按**结构化字段**筛出的完整清单；要看某条内容用 .bqs 查它的名字）`，
   * 本意是提示她"这是完整清单，别再猜了"。结果她**原样复述给用户**：
   *
   *   「CR0 的野兽 25 只，CR1 的亡灵 3 只（恶灵、食尸鬼、食尸水鬼）。
   *     **按结构化字段筛的完整清册，不是猜名字。要哪只的数据说一声。**」
   *
   * 用户根本不需要知道底层是怎么筛的 —— 那是实现细节泄漏。
   * 回执里只留数据本身；要她别猜，写在 persona 里教她就够了。
   */
  return lines.join('\n');
}

/**
 * 渲染可选值清单（让模型知道能筛什么）
 * @param {any} facets
 * @param {any} kind
 */
export function renderFacets(facets, kind) {
  const k = kind ? facets[kind] : null;
  if (kind && !k) {
    return `「${kind}」不支持字段筛选。可用的：${Object.keys(facets).join(' / ')}`;
  }
  if (k) {
    const lines = [`🏷 「${kind}」可筛选的字段：`];
    for (const [field, vals] of Object.entries(k)) {
      lines.push(`  · ${field}：${vals.slice(0, 20).join(' / ')}${vals.length > 20 ? ` …（共 ${vals.length} 种）` : ''}`);
    }
    return lines.join('\n');
  }
  const lines = ['🏷 支持字段筛选的条目类型：'];
  for (const [kind2, fields] of Object.entries(facets)) {
    lines.push(`  · ${kind2}：${Object.keys(fields).join(' / ')}`);
  }
  lines.push('（用 .bqs 类别 看更细；要筛某一类就问具体的字段）');
  return lines.join('\n');
}
