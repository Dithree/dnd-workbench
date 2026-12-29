/**
 * dnd-workbench 工具定义单一事实源（供 Antigravity MCP 与 DSH Cordis 插件共同使用）。
 * Schema 严格符合 JSON Schema Draft-07 子集与 DSH tool-schema-guard 规范。
 */
import { dndFacets, dndFilter, dndGetEntry, dndSearch } from './rules-engine.mjs';
import { calcDprAndDice, calcEncounterBudget, evaluateHomebrewBalance } from './math-engine.mjs';
import { auditPcBuild2024, evaluateBuild2024, queryBuildGuide2024 } from './build-engine.mjs';
import { evalIcepoolProbability } from './prob-engine.mjs';
import { notesList, notesRead, notesSearch, notesWrite } from './notes-engine.mjs';
import { runV2, runV2Batch } from './v2-command.mjs';

/** dnd_bqs_batch 跨调用记忆：sessionKey → Map（只在本进程存活期间有效，上限 200 个会话）。 */
const MAX_BQS_MEMORY_STORES = 200;
const bqsMemoryStores = new Map();
function bqsMemoryStoreFor(key) {
  if (bqsMemoryStores.has(key)) {
    const existing = bqsMemoryStores.get(key);
    bqsMemoryStores.delete(key);
    bqsMemoryStores.set(key, existing);
    return existing;
  }
  const created = new Map();
  bqsMemoryStores.set(key, created);
  if (bqsMemoryStores.size > MAX_BQS_MEMORY_STORES) {
    const oldest = bqsMemoryStores.keys().next().value;
    if (oldest !== undefined) bqsMemoryStores.delete(oldest);
  }
  return created;
}

export const DND_TOOLS = [
  {
    name: 'dnd_search',
    description: '三轨混合检索 D&D 2024 中文全书库（精确标题 + FTS5 BM25 + Gemini Int8 向量 RRF）。用于查规则条文、专长、职业特性、法术或怪物线索。',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '检索关键词或自然语言问题（如 "遭遇构建 经验值预算" 或 "虔诚护盾"）' },
        limit: { type: 'number', description: '返回条目数（1~20，默认 8）' },
        fullTop: { type: 'number', description: '前 N 条展示完整正文（0~5，默认 3）' },
        kind: { type: 'string', description: '可选过滤分类（如 怪物/法术/魔法物品/职业/子职/专长/规则）' },
        book: { type: 'string', description: '可选按书名过滤（如 城主指南2024 / 玩家手册2024 / 怪物图鉴2025）' },
        includeSnippets: { type: 'boolean', description: '后排条目是否附带摘要（默认 true）' },
      },
      required: ['query'],
      additionalProperties: false,
    },
    async execute(args) {
      return dndSearch(args);
    },
  },
  {
    name: 'dnd_filter',
    description: '按结构化字段精确筛选规则库条目，支持按栖息地（自动融合《怪物图鉴2025》附录B全表，如 沼泽/森林/幽暗地域/城市）、CR范围、生物类型、法术环阶/职业/豁免、物品稀有度等筛选。最多展示 max 条（1~100，默认30）；不传 habitat 时最多扫描 600 条，达到上限会注明「可能还有更多」，此时应继续按 CR/类别/书名收窄，不能视为全量清单，也不要靠猜名字凑列表。',
    inputSchema: {
      type: 'object',
      properties: {
        kind: { type: 'string', description: '条目类型，如 怪物 / 法术 / 魔法物品 / 职业 / 子职 / 专长 / 规则' },
        habitat: { type: 'string', description: '怪物栖息地（如 沼泽、森林、山地、荒漠、寒带、海岸、草原、丘陵、幽暗地域、水下、城市、任意栖息地）' },
        cr: { type: 'string', description: '精确挑战等级（如 "1/4", "3", "5"）' },
        crMin: { type: 'number', description: '最小挑战等级 CR（如 0.25）' },
        crMax: { type: 'number', description: '最大挑战等级 CR（如 6）' },
        creatureType: { type: 'string', description: '生物类型（如 亡灵、怪兽、妖精、类人、植物、龙类、异怪）' },
        size: { type: 'string', description: '体型（如 微型、小型、中型、大型、巨型）' },
        spellLevel: { type: 'string', description: '法术环阶（"0"~"9"）' },
        spellSchool: { type: 'string', description: '法术学派（如 塑能、死灵、变化、幻术、防护）' },
        spellClass: { type: 'string', description: '法术职业列表关键词（如 法师、牧师、德鲁伊、术士）' },
        spellSave: { type: 'string', description: '豁免属性（如 敏捷、感知、体质）或 "无"' },
        itemRarity: { type: 'string', description: '物品稀有度（普通、非普通、珍稀、极珍稀、传说、神器）' },
        itemAttune: { type: 'string', description: '是否需要同调（如 需要、无需）' },
        itemCategory: { type: 'string', description: '物品类型（如 武器、护甲、奇物、药水、法杖、戒指）' },
        book: { type: 'string', description: '出处书名包含关键词' },
        bodyContains: { type: 'string', description: '正文关键词包含' },
        tagParent: { type: 'string', description: '高级标签父键（走 v3 tag 表）' },
        tagChild: { type: 'string', description: '高级标签子键' },
        max: { type: 'number', description: '最多展示条数（1~100，默认 30）' },
      },
      required: ['kind'],
      additionalProperties: false,
    },
    async execute(args) {
      return dndFilter(args);
    },
  },
  {
    name: 'dnd_get_entry',
    description: '按条目 id 或精确标题读取完整原文正文与全部字段属性；子条目索引最多列前 20 条（超出会注明）。核对具体规则、职业表或怪物完整资料板必用。',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: '条目 id（从 dnd_search 或 dnd_filter 返回中获得）' },
        title: { type: 'string', description: '中英文精确或近似标题（如 "绿鬼婆" 或 "遭遇构建指南"）' },
        book: { type: 'string', description: '可选书名过滤，优先匹配指定书籍' },
      },
      additionalProperties: false,
    },
    async execute(args) {
      return dndGetEntry(args);
    },
  },
  {
    name: 'dnd_facets',
    description: '查看规则库全局统计分类（kind 列表）、指定 kind 下的可用筛选字段取值与主要书目分布。',
    inputSchema: {
      type: 'object',
      properties: {
        kind: { type: 'string', description: '可选条目类型，如 怪物 / 法术 / 魔法物品' },
      },
      additionalProperties: false,
    },
    async execute(args) {
      return dndFacets(args);
    },
  },
  {
    name: 'dnd_encounter_budget',
    description: 'D&D 2024（《城主指南2024》新规，已取消怪物数量乘数）遭遇 XP 预算与自动配怪计算器。支持混级队伍、核算已选怪物实际难度与 DMG 诊断警告，并可按栖息地从规则库自动生成配怪方案。',
    inputSchema: {
      type: 'object',
      properties: {
        party: {
          description: '小队构成数组，例如 [{"level":5,"count":4}]',
          type: 'array',
          items: {
            type: 'object',
            properties: {
              level: { type: 'number', description: '角色等级 (1~20)' },
              count: { type: 'number', description: '该等级人数' },
            },
            required: ['level'],
            additionalProperties: false,
          },
        },
        monsters: {
          type: 'array',
          description: '可选：待核算的怪物列表',
          items: {
            type: 'object',
            properties: {
              name: { type: 'string', description: '怪物名' },
              cr: { type: 'string', description: 'CR（如 "3"、"1/4"）' },
              xp: { type: 'number', description: '单只 XP（可选，缺省时按 CR 换算）' },
              count: { type: 'number', description: '数量（默认 1）' },
            },
            additionalProperties: false,
          },
        },
        targetDifficulty: {
          type: 'string',
          enum: ['low', 'moderate', 'high'],
          description: '目标难度（low / moderate / high，默认 moderate）',
        },
        suggestFromDb: { type: 'boolean', description: '是否从规则库自动拼装建议遭遇组合' },
        habitat: { type: 'string', description: '可选：限定怪物栖息地（如 沼泽、森林、幽暗地域）并自动开启库内配怪' },
        crMin: { type: 'number', description: '自动配怪最低 CR' },
        crMax: { type: 'number', description: '自动配怪最高 CR' },
        creatureType: { type: 'string', description: '可选：限定生物类型' },
        book: { type: 'string', description: '可选：限定出处书名' },
      },
      required: ['party'],
      additionalProperties: false,
    },
    async execute(args) {
      return calcEncounterBudget(args);
    },
  },
  {
    name: 'dnd_dpr_and_dice',
    description: '确定性数学引擎：1) mode="dpr" 精确计算攻击或豁免在单AC/AC范围下的命中率、暴击率与每轮DPR（支持多攻、优势/劣势/精灵精准、扩暴击范围、每回合限1次额外骰）；2) mode="dice" 解析 NdS(kh/kl) 精准期望。',
    inputSchema: {
      type: 'object',
      properties: {
        mode: { type: 'string', enum: ['dpr', 'dice'], description: '计算模式：dpr（默认）或 dice' },
        expression: { type: 'string', description: 'mode="dice" 时的表达式（如 "4d6kh3" 或 "2d8+1d6+5"）' },
        attackBonus: { type: 'number', description: '攻击命中加值（与 saveDc 二选一）' },
        targetAc: { type: 'number', description: '单一目标 AC（默认 15）' },
        acRange: {
          type: 'array',
          items: { type: 'number' },
          description: 'AC 范围 [minAc, maxAc]，如 [13, 19]',
        },
        saveDc: { type: 'number', description: '法术/能力豁免 DC（不传 attackBonus 时进入豁免模式）' },
        targetSaveBonus: { type: 'number', description: '单一目标豁免加值（默认 2）' },
        targetSaveRange: {
          type: 'array',
          items: { type: 'number' },
          description: '目标豁免加值范围 [min, max]',
        },
        halfOnSave: { type: 'boolean', description: '豁免成功是否减半伤害（默认 true）' },
        attacks: { type: 'number', description: '每轮攻击/触发次数（默认 1）' },
        advantage: { type: 'string', enum: ['normal', 'advantage', 'disadvantage', 'elven_accuracy'], description: '优势状态（默认 normal）' },
        critRange: { type: 'number', description: '最小暴击骰面（默认 20；19 表示 19~20 重击）' },
        damageDice: { type: 'string', description: '每次命中伤害骰与加值（如 "1d8+4" 或 "2d6+5"）' },
        critExtraDice: { type: 'string', description: '重击额外附加骰（不含基础骰翻倍部分，如野蛮人凶蛮重击 "1d12"）' },
        oncePerTurnDice: { type: 'string', description: '每回合限触发一次的命中加伤（如偷袭 "3d6" 或至圣斩）' },
        flatBonus: { type: 'number', description: '额外固定伤害修正（不随暴击翻倍）' },
      },
      additionalProperties: false,
    },
    async execute(args) {
      return calcDprAndDice(args);
    },
  },
  {
    name: 'dnd_homebrew_balance',
    description: '私设（Homebrew）数值平衡度校验器：支持怪物攻防 CR 与目标 CR 偏移诊断、法术对照 DMG 2024 伤害基线评估、魔法物品/专长稀有度基线对照。',
    inputSchema: {
      type: 'object',
      properties: {
        type: { type: 'string', enum: ['monster', 'spell', 'item', 'feature'], description: '评估对象类型' },
        targetCr: { type: 'string', description: 'monster：目标 CR（如 "5" 或 "1/2"）' },
        hp: { type: 'number', description: 'monster：面板 HP' },
        ac: { type: 'number', description: 'monster：面板 AC' },
        dpr: { type: 'number', description: 'monster：前3回合平均每轮期望伤害 DPR' },
        attackBonus: { type: 'number', description: 'monster：主力攻击命中加值' },
        saveDc: { type: 'number', description: 'monster：主力能力豁免 DC（若主打豁免可传此项）' },
        resistancesCount: { type: 'number', description: 'monster：常见伤害抗性数量（用于估算有效 HP）' },
        immunitiesCount: { type: 'number', description: 'monster：常见伤害免疫数量' },
        traits: { type: 'array', items: { type: 'string' }, description: 'monster：特殊防卫特性，如 ["传奇抗性", "魔法抗性"]' },
        level: { type: 'number', description: 'spell：法术环阶 (0~9)' },
        damageDice: { type: 'string', description: 'spell：伤害骰表达式（如 "8d6"）' },
        avgDamage: { type: 'number', description: 'spell：直接传入期望伤害均值（与 damageDice 二选一）' },
        targeting: { type: 'string', enum: ['single', 'multi'], description: 'spell：单一目标 single 或 群体目标 multi' },
        halfOnSave: { type: 'boolean', description: 'spell：豁免成功是否半伤（默认 true）' },
        hasControlEffect: { type: 'boolean', description: 'spell：是否附带强力控制或持续地形减益' },
        concentration: { type: 'boolean', description: 'spell：是否需要专注' },
        rarity: { type: 'string', enum: ['common', 'uncommon', 'rare', 'very_rare', 'legendary'], description: 'item/feature：参考稀有度' },
        attunement: { type: 'boolean', description: 'item：是否需要同调' },
        bonus: { type: 'number', description: 'item/feature：固定加值（如 +1/+2/+3）' },
        extraDpr: { type: 'number', description: 'item/feature：附加每轮 DPR 估算值' },
      },
      required: ['type'],
      additionalProperties: false,
    },
    async execute(args) {
      return evaluateHomebrewBalance(args);
    },
  },
  {
    name: 'dnd_prob_eval',
    description: '内置纯 JS 精确概率分布与对比计算器（无采样误差、零外部依赖，不需要 Python 或 icepool）：支持单表达式分布/分位数/达标概率，或对比两个机制 P(A>B)。可用原语：d4/d6/d8/d10/d12/d20/d100/d(n)、keep_high(d6,4,3)/keep_low、adv(bonus)/dis(bonus)/elven_acc(bonus)、N @ die；方法：.reroll({1,2}, depth=1 或 depth=inf)/.explode({6}, depth=2)/.count(rolls,{5,6})/.clip(min,max)/.if_else(a,b)/.highest(rolls,keep=)/.lowest(...)；支持 + - * / // %、比较、and/or/not、a if c else b。',
    inputSchema: {
      type: 'object',
      properties: {
        expr: { type: 'string', description: '内置引擎表达式（Icepool 常用语法子集），如 "keep_high(d6, 4, 3)"、"2 @ d6.reroll({1, 2}, depth=1) + 4"、"adv(7) >= 16"、"d6.explode(depth=2)"、"d6.count(4, {5, 6})"' },
        target: { type: 'number', description: '可选阈值：同时计算 P(X >= target)' },
        exprA: { type: 'string', description: '对比模式方案 A 表达式（与 exprB 配合使用）' },
        exprB: { type: 'string', description: '对比模式方案 B 表达式' },
      },
      additionalProperties: false,
    },
    async execute(args) {
      return evalIcepoolProbability(args);
    },
  },
  {
    name: 'dnd_notes_search',
    description: '【遇到 D&D 问题先查这里】搜自己的 D&D 经验笔记库（与 Antigravity 客户端共用同一个库，375 篇）：以前总结过的规则结论、数值、易错点、配怪/私设经验都在这。先搜 2~3 个关键词；命中就用 dnd_notes_read 看全文——已有结论优先于重查书。',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '关键词，空格分隔多个词（如 "专注 召唤" 或 "跳跃 距离"）' },
        limit: { type: 'number', description: '最多返回几篇（1~20，默认 8）' },
      },
      required: ['query'],
      additionalProperties: false,
    },
    async execute(args) {
      return notesSearch(args);
    },
  },
  {
    name: 'dnd_notes_read',
    description: '读一篇 D&D 经验笔记的全文。path 来自 dnd_notes_search / dnd_notes_list 的返回（可省略 .md 后缀）。',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: '笔记文件名（如 "规则-2024跳跃.md"）' },
      },
      required: ['path'],
      additionalProperties: false,
    },
    async execute(args) {
      return notesRead(args);
    },
  },
  {
    name: 'dnd_notes_write',
    description: '把这次对话里总结的经验写进 D&D 经验笔记库（DSH 与 Antigravity 客户端共用同一个库，以后所有会话都看得到）：结论 + 为什么 + 出处，用自己的话写，不要整篇抄书。一题一篇；同名文件默认追加（append:false 才覆盖）。改旧笔记的错：先 dnd_notes_read 读全文，再用 append:false 覆盖改原文，不要在文末追加「更正」。下次遇到同类问题会先查到它。',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: '笔记文件名，如 "规则-跳跃术.md"（库内相对路径，可带子目录）' },
        content: { type: 'string', description: 'Markdown 正文：结论、推理、出处' },
        append: { type: 'boolean', description: '同名文件已存在时是否追加（默认 true；false = 覆盖）' },
      },
      required: ['path', 'content'],
      additionalProperties: false,
    },
    async execute(args) {
      return notesWrite(args);
    },
  },
  {
    name: 'dnd_notes_list',
    description: '列出 D&D 经验笔记库的全部篇名（可按 prefix 过滤）。',
    inputSchema: {
      type: 'object',
      properties: {
        prefix: { type: 'string', description: '可选：只看文件名里含这个词的（如 "规则-"）' },
        limit: { type: 'number', description: '最多列几篇（1~500，默认 200）' },
      },
      additionalProperties: false,
    },
    async execute(args) {
      return notesList(args);
    },
  },

  {
    name: 'dnd_bqs',
    description: '内置 .bqs 交互式查书（用户通道；按 sessionKey 保存会话状态，30 秒无操作自动清空）：arg 就是 .bqs 后面的文本。arg="火球术" 搜标题并列出编号；arg="1" 打开第 1 条；arg="页 2" 翻页；arg="全文" 看当前条目的整页正文；arg="全文 火球术" 搜词并看整页；arg="类别" 看可搜类别；arg="" 看当前位置。LLM 批量要正文请优先用 dnd_bqs_batch。',
    inputSchema: {
      type: 'object',
      properties: {
        arg: { type: 'string', description: '.bqs 后面的文本：关键词 / 序号 / 页 N / 全文 [关键词|段号] / 类别 / 空字符串' },
        sessionKey: { type: 'string', description: '会话标识（群/私聊），默认 "dsh"；同一 key 连续调用才能翻页/打开序号' },
        audience: { type: 'string', enum: ['user', 'agent'], description: '渲染视角：user（给玩家看，默认）/ agent（给模型看，带判读提示）' },
      },
      required: ['arg'],
      additionalProperties: false,
    },
    async execute(args) {
      return String(runV2({ arg: String(args.arg ?? ''), sessionKey: String(args.sessionKey || 'dsh'), audience: args.audience === 'agent' ? 'agent' : 'user' }) ?? '');
    },
  },
  {
    name: 'dnd_bqs_batch',
    description: '内置 .bqs 的 agent 通道（runV2Batch），给 LLM 批量查书：① 传 terms（最多 12 个条目名）→ 一次给出每条标题命中的正文（bodies 默认 3）；标题零命中时自动转「全文检索（只给位置）」与效果 tag。② 传 filter → 走 v2 结构化筛选（kind / field / value / all / crMin / crMax / nameLike / tag / facets）。适合一次读多条规则正文；dnd_search 是 v3 三轨混合检索，两者互补。',
    inputSchema: {
      type: 'object',
      properties: {
        terms: { type: 'array', items: { type: 'string' }, maxItems: 12, description: '要查的条目名列表（中/英文），最多 12 个' },
        query: { type: 'string', description: '可选：单个查询词（等价于在 terms 最前面加一个）' },
        filter: {
          type: 'object',
          additionalProperties: false,
          description: 'v2 结构化筛选；kind 必填。传了 filter 就走 filterEntries/filterFacets，无视 terms。',
          properties: {
            kind: { type: 'string', description: '条目类型：怪物 / 法术 / 魔法物品 / 装备 / 武器 / 护甲 …' },
            field: { type: 'string', description: '单字段名（v2 可筛字段），如 "环阶"、"有豁免"、"稀有度"' },
            value: { type: 'string', description: '字段值（包含匹配）' },
            all: {
              type: 'array', maxItems: 8,
              items: {
                type: 'object',
                properties: { field: { type: 'string' }, value: { type: 'string' } },
                required: ['field', 'value'],
                additionalProperties: false,
              },
              description: '多字段 AND 条件',
            },
            crMin: { type: 'number', description: '最小 CR' },
            crMax: { type: 'number', description: '最大 CR' },
            nameLike: { type: 'string', description: '标题包含关键词' },
            tag: {
              type: 'object',
              properties: { parent: { type: 'string' }, child: { type: 'string' } },
              required: ['parent', 'child'],
              additionalProperties: false,
              description: '效果 tag，如 { parent: "加值", child: "AC加值" }',
            },
            facets: { type: 'boolean', description: 'true = 只列该 kind 可用的筛选字段/取值' },
            max: { type: 'number', description: '最多列出条数' },
          },
        },
        bodies: { type: 'number', description: '每个词前几条命中带完整正文（0~5，默认 3）' },
        maxChars: { type: 'number', description: '总字数预算（默认 12000，最小 2000）' },
        repeat: { type: 'boolean', description: '无视跨调用记忆，强制重新返回正文（默认 false）' },
        sessionKey: { type: 'string', description: '可选：跨调用记忆的会话键；给了就记住查过的词，下次不重复给正文（repeat:true 可强制重查）' },
      },
      additionalProperties: false,
    },
    async execute(args) {
      if (args.filter && typeof args.filter === 'object' && !Array.isArray(args.filter)) {
        return String(runV2Batch({ filter: args.filter }) ?? '');
      }
      const terms = Array.isArray(args.terms) ? args.terms.map((x) => String(x)) : [];
      if (typeof args.query === 'string' && args.query.trim()) terms.unshift(args.query);
      if (!terms.length) return '要查什么？给 terms（条目名数组），或 filter。';
      const key = String(args.sessionKey || '').trim();
      const memory = key ? bqsMemoryStoreFor(key) : null;
      return String(runV2Batch({ terms, bodies: args.bodies, maxChars: args.maxChars, repeat: args.repeat === true, memory }) ?? '');
    },
  },
  {
    name: 'dnd_build_eval',
    description: 'D&D 2024 构筑综合评估与私设高频滥用压测器：支持多段攻击组合、2024武器精通（Vex链式优势/Graze擦伤保底/Cleave劈砍/Topple绊倒/Nick）、暴击钓至圣斩(onCritDice)、每回合限1次附伤(含crit-fishing)、豁免/灵光持续伤害，自动对照 2024 同级职业基线评级，扫描附赠/反应/专注/手部冲突，并可对私设每击附伤跑 5级4打 / 11级6打 高频滥用压测。',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: '构筑或方案名称（用于报告标题）' },
        level: { type: 'number', description: '角色等级 (1~20，默认 5)' },
        targetAc: { type: 'number', description: '可选：覆盖基准中心 AC（缺省自动取 2024 MM 同级中位 AC）' },
        targetSaveBonus: { type: 'number', description: '可选：覆盖目标豁免加值（缺省按等级取中位）' },
        attacks: {
          type: 'array',
          description: '多段攻击组（如主手2打 + Nick副手1打 + 双持客附赠1打）',
          items: {
            type: 'object',
            properties: {
              name: { type: 'string', description: '攻击组名' },
              count: { type: 'number', description: '该组攻击次数（默认 1）' },
              attackBonus: { type: 'number', description: '命中加值' },
              damageDice: { type: 'string', description: '基础命中伤害（如 "1d6+4"）' },
              perHitDice: { type: 'string', description: '每次命中额外附伤（如猎人印记 "1d6" 或 GWM "+3"）' },
              critExtraDice: { type: 'string', description: '暴击额外附加骰（不含基础翻倍）' },
              abilityMod: { type: 'number', description: '属性调整值（Graze 擦伤保底用）' },
              advantage: { type: 'string', enum: ['normal', 'advantage', 'disadvantage', 'elven_accuracy'], description: '基础优势形态' },
              critRange: { type: 'number', description: '暴击下限（默认 20）' },
              mastery: { type: 'string', enum: ['none', 'vex', 'graze', 'cleave', 'topple', 'nick', 'push', 'sap', 'slow'], description: '2024 武器精通' },
              freq: { type: 'number', description: '触发频率 0~1（默认 1；如借机攻击可填 0.35）' },
              cleaveFreq: { type: 'number', description: 'Cleave 邻格双目标触发频率（默认 0.5）' },
            },
            additionalProperties: false,
          },
        },
        oncePerTurnDice: { type: 'string', description: '每回合限 1 次命中附伤（如偷袭 "3d6"、神圣打击 "1d8"）' },
        delayForCrit: { type: 'boolean', description: '是否延迟到暴击再交 oncePerTurnDice（暴击钓鱼）' },
        onCritDice: { type: 'string', description: '仅暴击时触发的附伤（如暴击钓至圣斩 "3d8"，自动翻倍计算）' },
        saveEffects: {
          type: 'array',
          description: '豁免 / 持续灵光 / 地形伤害（如灵体卫士、火球术、钉刺成长）',
          items: {
            type: 'object',
            properties: {
              name: { type: 'string', description: '效果名' },
              saveDc: { type: 'number', description: '豁免 DC' },
              targetSaveBonus: { type: 'number', description: '目标豁免加值' },
              damageDice: { type: 'string', description: '全额伤害骰（如 "3d8"）' },
              targets: { type: 'number', description: '预计覆盖目标数（默认 1）' },
              freq: { type: 'number', description: '每轮触发次数（如灵光接力可填 1.5~2）' },
              halfOnSave: { type: 'boolean', description: '豁免成功是否半伤（默认 true）' },
            },
            additionalProperties: false,
          },
        },
        usesBonusAction: { type: 'array', items: { type: 'string' }, description: '占附赠动作的机制列表（≥2项报拥挤警告）' },
        usesReaction: { type: 'array', items: { type: 'string' }, description: '占反应的机制列表（≥3项报拥挤警告）' },
        usesConcentration: { type: 'array', items: { type: 'string' }, description: '占专注的法术/物品列表（≥2项报冲突警告）' },
        handsRequired: { type: 'number', description: '手部栏位需求（>2 报持握/施法成分冲突）' },
        homebrewStressTest: {
          type: 'object',
          description: '可选：对私设“每次命中附伤”做 5级4打 / 11级6打 高频滥用压力测试',
          properties: {
            perHitDice: { type: 'string', description: '每次命中附伤骰（如 "1d6"）' },
            flatBonus: { type: 'number', description: '每次命中固定加伤' },
          },
          additionalProperties: false,
        },
      },
      additionalProperties: false,
    },
    async execute(args) {
      return evaluateBuild2024(args);
    },
  },
  {
    name: 'dnd_build_guide',
    description: '查询 D&D 2024 构筑优化图谱（非2014旧攻略）：1) mode="class" 查 13 职业 2024 骨架卡（PHB24 12 职业 + EFA24 奇械师：发力/断层、动作/附赠/反应/专注空位、推荐生态位与适配引擎）；2) mode="combo" 查 18 套核心高优/滥强 Combo 引擎（触发器→放大器→终结器，含来源书标签）；3) mode="niche" 按 8 类瓶颈查专长与魔法物品生态位及避坑；4) mode="baseline" 查 1~20 级 2024 DPR 与目标 AC 基线表。',
    inputSchema: {
      type: 'object',
      properties: {
        mode: { type: 'string', enum: ['class', 'combo', 'niche', 'baseline'], description: '查询模式（默认 class）' },
        query: { type: 'string', description: '关键词：职业名（如 游侠/战士/奇械师）、引擎定位（输出/控制/坦克/滥强）或瓶颈（附赠/优势/专注/附伤/豁免/DC）' },
        level: { type: 'number', description: 'mode="baseline" 时可指定中心等级 (1~20)' },
      },
      additionalProperties: false,
    },
    async execute(args) {
      return queryBuildGuide2024(args);
    },
  },
  {
    name: 'dnd_pc_audit',
    description: 'D&D 2024 端到端 PC 角色卡强度体检器：输入玩家描述的职业/兼职、AC/HP/敏体感豁免、专长、魔法物品（含同调与私设标记）、续航与爆发攻击/法术循环，确定性核查兼职等级和、同调上限（含奇械师 10/14/18 级扩展）、动作经济/专注/狂暴冲突、续航与爆发 DPR 对标、关键豁免失败率、越级/私设物品高频压测与 Combo 引擎匹配，输出四维评分与 T0–T3 客观分档。',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: '角色或构筑名称' },
        level: { type: 'number', description: '角色总等级 (1~20)' },
        classes: {
          type: 'array',
          description: '职业与兼职拆分，例如 [{"name":"战士","subclass":"奥法骑士","level":6}]',
          items: {
            type: 'object',
            properties: {
              name: { type: 'string', description: '职业名（中/英文）' },
              subclass: { type: 'string', description: '子职名（可选）' },
              level: { type: 'number', description: '该职业等级' },
            },
            required: ['name'],
            additionalProperties: false,
          },
        },
        role: { type: 'string', enum: ['auto', 'striker', 'control', 'support', 'tank', 'hybrid'], description: '评估权重定位（默认 auto 自动推断）' },
        ac: { type: 'number', description: '面板基础 AC' },
        hp: { type: 'number', description: '最大生命值 HP' },
        hasShieldSpell: { type: 'boolean', description: '是否拥有护盾术/偏斜攻击等稳定反应防御' },
        saves: {
          type: 'object',
          description: '豁免加值（重点核查 dex/con/wis，其余可选）',
          properties: {
            str: { type: 'number' },
            dex: { type: 'number' },
            con: { type: 'number' },
            int: { type: 'number' },
            wis: { type: 'number' },
            cha: { type: 'number' },
          },
          additionalProperties: false,
        },
        conSaveAdv: { type: 'boolean', description: '专注/体质豁免是否有优势（如战地施法者/异能心智）' },
        auraBonus: { type: 'number', description: '被动豁免灵光加值（如圣武士保护灵光）' },
        initiativeBonus: { type: 'number', description: '先攻加值' },
        spellSaveDc: { type: 'number', description: '法术或主力能力豁免 DC' },
        controlTools: { type: 'array', items: { type: 'string' }, description: '硬控/软控手段列表' },
        supportTools: { type: 'array', items: { type: 'string' }, description: '团队增益/治疗/反制/灵光/位移辅助列表' },
        feats: { type: 'array', items: { type: 'string' }, description: '起源与通用专长列表' },
        masteries: { type: 'array', items: { type: 'string' }, description: '2024 武器精通列表' },
        combos: { type: 'array', items: { type: 'string' }, description: '显式声明的联动或引擎关键词' },
        damageTypes: { type: 'array', items: { type: 'string' }, description: '主要伤害类型列表' },
        items: {
          type: 'array',
          description: '携带的魔法物品或私设物品列表',
          items: {
            type: 'object',
            properties: {
              name: { type: 'string', description: '物品名' },
              rarity: { type: 'string', description: '稀有度（普通/非普通/珍稀/极珍稀/传说/神器）' },
              attunement: { type: 'boolean', description: '是否需要同调' },
              homebrew: { type: 'boolean', description: '是否为私设物品' },
              effect: { type: 'string', description: '核心效果简述' },
              note: { type: 'string', description: '补充备注' },
              perHitDice: { type: 'string', description: '私设每次命中附伤骰（自动触发高频滥用压测）' },
              flatBonus: { type: 'number', description: '私设每次命中固定加伤（自动触发高频滥用压测）' },
            },
            required: ['name'],
            additionalProperties: false,
          },
        },
        attunedCount: { type: 'number', description: '可选：直接声明已占用同调位数' },
        sustained: {
          type: 'object',
          description: '续航/常规轮 DPR 配置',
          properties: {
            attacks: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  name: { type: 'string' },
                  count: { type: 'number' },
                  attackBonus: { type: 'number' },
                  damageDice: { type: 'string' },
                  perHitDice: { type: 'string' },
                  critExtraDice: { type: 'string' },
                  abilityMod: { type: 'number' },
                  advantage: { type: 'string', enum: ['normal', 'advantage', 'disadvantage', 'elven_accuracy'] },
                  critRange: { type: 'number' },
                  mastery: { type: 'string', enum: ['none', 'vex', 'graze', 'cleave', 'topple', 'nick', 'push', 'sap', 'slow'] },
                  freq: { type: 'number' },
                  cleaveFreq: { type: 'number' },
                },
                additionalProperties: false,
              },
            },
            oncePerTurnDice: { type: 'string' },
            delayForCrit: { type: 'boolean' },
            onCritDice: { type: 'string' },
            saveEffects: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  name: { type: 'string' },
                  saveDc: { type: 'number' },
                  targetSaveBonus: { type: 'number' },
                  damageDice: { type: 'string' },
                  targets: { type: 'number' },
                  freq: { type: 'number' },
                  halfOnSave: { type: 'boolean' },
                },
                additionalProperties: false,
              },
            },
          },
          additionalProperties: false,
        },
        burst: {
          type: 'object',
          description: '可选：1~2 轮爆发 DPR 配置（动作如潮/至圣斩/高环法术）',
          properties: {
            attacks: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  name: { type: 'string' },
                  count: { type: 'number' },
                  attackBonus: { type: 'number' },
                  damageDice: { type: 'string' },
                  perHitDice: { type: 'string' },
                  critExtraDice: { type: 'string' },
                  abilityMod: { type: 'number' },
                  advantage: { type: 'string', enum: ['normal', 'advantage', 'disadvantage', 'elven_accuracy'] },
                  critRange: { type: 'number' },
                  mastery: { type: 'string', enum: ['none', 'vex', 'graze', 'cleave', 'topple', 'nick', 'push', 'sap', 'slow'] },
                  freq: { type: 'number' },
                  cleaveFreq: { type: 'number' },
                },
                additionalProperties: false,
              },
            },
            oncePerTurnDice: { type: 'string' },
            delayForCrit: { type: 'boolean' },
            onCritDice: { type: 'string' },
            saveEffects: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  name: { type: 'string' },
                  saveDc: { type: 'number' },
                  targetSaveBonus: { type: 'number' },
                  damageDice: { type: 'string' },
                  targets: { type: 'number' },
                  freq: { type: 'number' },
                  halfOnSave: { type: 'boolean' },
                },
                additionalProperties: false,
              },
            },
          },
          additionalProperties: false,
        },
        usesBonusAction: { type: 'array', items: { type: 'string' }, description: '竞争附赠动作的特性列表' },
        usesReaction: { type: 'array', items: { type: 'string' }, description: '竞争反应的特性列表' },
        usesConcentration: { type: 'array', items: { type: 'string' }, description: '占用专注的法术/物品列表' },
        handsRequired: { type: 'number', description: '手部栏位需求（>2 报冲突）' },
        ruleIssues: { type: 'array', items: { type: 'string' }, description: '已核实的规则前置/合法性问题' },
        assumptions: { type: 'array', items: { type: 'string' }, description: '对角色描述缺失字段所做的显式估算假设' },
      },
      additionalProperties: false,
    },
    async execute(args) {
      return auditPcBuild2024(args);
    },
  },

];

const TOOL_MAP = new Map(DND_TOOLS.map((t) => [t.name, t]));

export async function callDndTool(name, args) {
  const tool = TOOL_MAP.get(name);
  if (!tool) throw new Error(`未知工具: ${name}`);
  return tool.execute(args || {});
}
