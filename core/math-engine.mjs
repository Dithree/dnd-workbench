/**
 * D&D 2024 确定性数学运算与私设（Homebrew）平衡度校验引擎（纯 Node 24，零外部依赖）。
 * 所有官方基准表严格对齐《城主指南2024》与《怪物图鉴2025》。
 */
import { CR_XP_MAP, findMonstersForEncounter, formatCr, parseCrValue } from './rules-engine.mjs';

/** 《城主指南2024》人均经验值预算表 (1~20级) — 01_核心规则2024/城主指南2024/00844 */
export const XP_BUDGET_2024 = {
  1: { low: 50, moderate: 75, high: 100 },
  2: { low: 100, moderate: 150, high: 200 },
  3: { low: 150, moderate: 225, high: 400 },
  4: { low: 250, moderate: 375, high: 500 },
  5: { low: 500, moderate: 750, high: 1100 },
  6: { low: 600, moderate: 1000, high: 1400 },
  7: { low: 750, moderate: 1300, high: 1700 },
  8: { low: 1000, moderate: 1700, high: 2100 },
  9: { low: 1300, moderate: 2000, high: 2600 },
  10: { low: 1600, moderate: 2300, high: 3100 },
  11: { low: 1900, moderate: 2900, high: 4100 },
  12: { low: 2200, moderate: 3700, high: 4700 },
  13: { low: 2600, moderate: 4200, high: 5400 },
  14: { low: 2900, moderate: 4900, high: 6200 },
  15: { low: 3300, moderate: 5400, high: 7800 },
  16: { low: 3800, moderate: 6100, high: 9800 },
  17: { low: 4500, moderate: 7200, high: 11700 },
  18: { low: 5000, moderate: 8700, high: 14200 },
  19: { low: 5500, moderate: 10700, high: 17200 },
  20: { low: 6400, moderate: 13200, high: 22000 },
};

/** 《城主指南2024》创作法术伤害基准表 — 01_核心规则2024/城主指南2024/00365 */
export const SPELL_DAMAGE_BENCHMARK_2024 = {
  0: { singleDice: '1d10', singleAvg: 5.5, multiDice: '1d6', multiAvg: 3.5 },
  1: { singleDice: '2d10', singleAvg: 11, multiDice: '2d6', multiAvg: 7 },
  2: { singleDice: '3d10', singleAvg: 16.5, multiDice: '3d6', multiAvg: 10.5 },
  3: { singleDice: '5d10', singleAvg: 27.5, multiDice: '6d6', multiAvg: 21 },
  4: { singleDice: '6d10', singleAvg: 33, multiDice: '7d6', multiAvg: 24.5 },
  5: { singleDice: '7d10', singleAvg: 38.5, multiDice: '8d6', multiAvg: 28 },
  6: { singleDice: '10d10', singleAvg: 55, multiDice: '11d6', multiAvg: 38.5 },
  7: { singleDice: '11d10', singleAvg: 60.5, multiDice: '12d6', multiAvg: 42 },
  8: { singleDice: '12d10', singleAvg: 66, multiDice: '13d6', multiAvg: 45.5 },
  9: { singleDice: '15d10', singleAvg: 82.5, multiDice: '16d6', multiAvg: 56 },
};

/** 5e / 2024 MM 怪物 CR 基准表 (CR 0 ~ 30) */
export const CR_BASELINE_TABLE = [
  { cr: 0, pb: 2, ac: 13, hpMin: 1, hpMax: 6, atk: 3, dprMin: 0, dprMax: 1, dc: 13 },
  { cr: 0.125, pb: 2, ac: 13, hpMin: 7, hpMax: 35, atk: 3, dprMin: 2, dprMax: 3, dc: 13 },
  { cr: 0.25, pb: 2, ac: 13, hpMin: 36, hpMax: 49, atk: 3, dprMin: 4, dprMax: 5, dc: 13 },
  { cr: 0.5, pb: 2, ac: 13, hpMin: 50, hpMax: 70, atk: 3, dprMin: 6, dprMax: 8, dc: 13 },
  { cr: 1, pb: 2, ac: 13, hpMin: 71, hpMax: 85, atk: 3, dprMin: 9, dprMax: 14, dc: 13 },
  { cr: 2, pb: 2, ac: 13, hpMin: 86, hpMax: 100, atk: 3, dprMin: 15, dprMax: 20, dc: 13 },
  { cr: 3, pb: 2, ac: 13, hpMin: 101, hpMax: 115, atk: 4, dprMin: 21, dprMax: 26, dc: 13 },
  { cr: 4, pb: 2, ac: 14, hpMin: 116, hpMax: 130, atk: 5, dprMin: 27, dprMax: 32, dc: 14 },
  { cr: 5, pb: 3, ac: 15, hpMin: 131, hpMax: 145, atk: 6, dprMin: 33, dprMax: 38, dc: 15 },
  { cr: 6, pb: 3, ac: 15, hpMin: 146, hpMax: 160, atk: 6, dprMin: 39, dprMax: 44, dc: 15 },
  { cr: 7, pb: 3, ac: 15, hpMin: 161, hpMax: 175, atk: 6, dprMin: 45, dprMax: 50, dc: 15 },
  { cr: 8, pb: 3, ac: 16, hpMin: 176, hpMax: 190, atk: 7, dprMin: 51, dprMax: 56, dc: 16 },
  { cr: 9, pb: 4, ac: 16, hpMin: 191, hpMax: 205, atk: 7, dprMin: 57, dprMax: 62, dc: 16 },
  { cr: 10, pb: 4, ac: 17, hpMin: 206, hpMax: 220, atk: 7, dprMin: 63, dprMax: 68, dc: 16 },
  { cr: 11, pb: 4, ac: 17, hpMin: 221, hpMax: 235, atk: 8, dprMin: 69, dprMax: 74, dc: 17 },
  { cr: 12, pb: 4, ac: 17, hpMin: 236, hpMax: 250, atk: 8, dprMin: 75, dprMax: 80, dc: 17 },
  { cr: 13, pb: 5, ac: 18, hpMin: 251, hpMax: 265, atk: 8, dprMin: 81, dprMax: 86, dc: 18 },
  { cr: 14, pb: 5, ac: 18, hpMin: 266, hpMax: 280, atk: 8, dprMin: 87, dprMax: 92, dc: 18 },
  { cr: 15, pb: 5, ac: 18, hpMin: 281, hpMax: 295, atk: 8, dprMin: 93, dprMax: 98, dc: 18 },
  { cr: 16, pb: 5, ac: 18, hpMin: 296, hpMax: 310, atk: 9, dprMin: 99, dprMax: 104, dc: 18 },
  { cr: 17, pb: 6, ac: 19, hpMin: 311, hpMax: 325, atk: 10, dprMin: 105, dprMax: 110, dc: 19 },
  { cr: 18, pb: 6, ac: 19, hpMin: 326, hpMax: 340, atk: 10, dprMin: 111, dprMax: 116, dc: 19 },
  { cr: 19, pb: 6, ac: 19, hpMin: 341, hpMax: 355, atk: 10, dprMin: 117, dprMax: 122, dc: 19 },
  { cr: 20, pb: 6, ac: 19, hpMin: 356, hpMax: 400, atk: 10, dprMin: 123, dprMax: 140, dc: 19 },
  { cr: 21, pb: 7, ac: 19, hpMin: 401, hpMax: 445, atk: 11, dprMin: 141, dprMax: 158, dc: 20 },
  { cr: 22, pb: 7, ac: 19, hpMin: 446, hpMax: 490, atk: 11, dprMin: 159, dprMax: 176, dc: 20 },
  { cr: 23, pb: 7, ac: 19, hpMin: 491, hpMax: 535, atk: 11, dprMin: 177, dprMax: 194, dc: 20 },
  { cr: 24, pb: 7, ac: 19, hpMin: 536, hpMax: 580, atk: 12, dprMin: 195, dprMax: 212, dc: 21 },
  { cr: 25, pb: 8, ac: 19, hpMin: 581, hpMax: 625, atk: 12, dprMin: 213, dprMax: 230, dc: 21 },
  { cr: 26, pb: 8, ac: 19, hpMin: 626, hpMax: 670, atk: 12, dprMin: 231, dprMax: 248, dc: 21 },
  { cr: 27, pb: 8, ac: 19, hpMin: 671, hpMax: 715, atk: 13, dprMin: 249, dprMax: 266, dc: 22 },
  { cr: 28, pb: 8, ac: 19, hpMin: 716, hpMax: 760, atk: 13, dprMin: 267, dprMax: 284, dc: 22 },
  { cr: 29, pb: 9, ac: 19, hpMin: 761, hpMax: 805, atk: 13, dprMin: 285, dprMax: 302, dc: 22 },
  { cr: 30, pb: 9, ac: 19, hpMin: 806, hpMax: 850, atk: 14, dprMin: 303, dprMax: 320, dc: 23 },
];

const RARITY_BASELINES = {
  common: { cn: '普通', tier: '1~4级 (T1)', bonus: '+0', spellLevel: '戏法~1环', attune: '通常无需同调' },
  uncommon: { cn: '非普通', tier: '1~4级 (T1)', bonus: '+1（武器/防具通常不需同调，施法聚焦/强功能需同调）', spellLevel: '1~3环', attune: '看功能决定' },
  rare: { cn: '珍稀', tier: '5~10级 (T2)', bonus: '+2（防具+2常为珍稀或极珍稀，看抗性附加）', spellLevel: '3~5环', attune: '核心战斗/被动多需同调' },
  very_rare: { cn: '极珍稀', tier: '11~16级 (T3)', bonus: '+3（武器+3极珍稀，强特效另计）', spellLevel: '5~7环', attune: '绝大多数需同调' },
  legendary: { cn: '传说', tier: '17~20级 (T4)', bonus: '+3 附带强力每日法术/属性上限突破', spellLevel: '7~9环', attune: '必须同调，常附个性与故事代价' },
};

function round2(n) {
  return Math.round(n * 100) / 100;
}

/** 规范化小队成员数组，支持 {count, level}、[{count, level}] 或 [5, 5, 5, 5] */
function normalizeParty(party) {
  if (!party) throw new Error('party 不能为空');
  const parseLevel = (raw) => {
    const n = Number(raw);
    if (!Number.isFinite(n)) throw new Error(`party 中角色等级无效: ${raw}`);
    return Math.max(1, Math.min(20, Math.round(n)));
  };
  const parseCount = (raw, fallback) => {
    const n = raw === undefined || raw === null || raw === '' ? fallback : Number(raw);
    if (!Number.isFinite(n)) throw new Error(`party 中角色人数无效: ${raw}`);
    return Math.max(1, Math.min(20, Math.round(n)));
  };
  if (Array.isArray(party)) {
    const out = [];
    for (const item of party) {
      if (typeof item === 'number') {
        out.push({ level: parseLevel(item), count: 1 });
      } else if (item && typeof item === 'object') {
        out.push({ level: parseLevel(item.level), count: parseCount(item.count, 1) });
      }
    }
    if (!out.length) throw new Error('party 至少需 1 名角色');
    return out;
  }
  if (typeof party === 'object') {
    return [{ level: parseLevel(party.level), count: parseCount(party.count ?? party.players, 4) }];
  }
  throw new Error('party 格式无效');
}

function buildEncounterSuggestions(candidates, targetBudget, playerCount, maxLevel) {
  if (!candidates.length || targetBudget <= 0) return [];
  const safePool = candidates.filter((m) => m.xp > 0 && m.xp <= targetBudget && m.cr > 0);
  if (!safePool.length) return [];

  const plans = [];
  const usedSignatures = new Set();

  const tryAddPlan = (label, picks) => {
    if (!picks.length) return;
    const totalXp = picks.reduce((s, p) => s + p.xp * p.count, 0);
    const totalCount = picks.reduce((s, p) => s + p.count, 0);
    if (totalXp <= 0 || totalXp > targetBudget * 1.08) return;
    if (picks.length > 3) return;
    const sig = picks.map((p) => `${p.id}:${p.count}`).sort().join('|');
    if (usedSignatures.has(sig)) return;
    usedSignatures.add(sig);
    plans.push({
      label,
      totalXp,
      remainingXp: targetBudget - totalXp,
      totalCount,
      picks,
    });
  };

  // 方案 A：领主 + 护卫（选 1 只接近预算 45%~70% 且 CR <= maxLevel + 1 的核心怪 + 若干护卫）
  const bosses = safePool.filter((m) => m.cr <= maxLevel + 1 && m.xp >= targetBudget * 0.35 && m.xp <= targetBudget * 0.75);
  const minions = safePool.filter((m) => m.xp <= targetBudget * 0.35 && m.cr >= 0.25);
  if (bosses.length && minions.length) {
    const boss = bosses[0];
    const rem = targetBudget - boss.xp;
    for (const min of minions) {
      if (min.id === boss.id) continue;
      const cnt = Math.min(Math.max(1, playerCount * 2 - 1), Math.floor(rem / min.xp));
      if (cnt >= 1 && boss.xp + cnt * min.xp >= targetBudget * 0.72) {
        tryAddPlan('首领 + 护卫（立体战术）', [{ ...boss, count: 1 }, { ...min, count: cnt }]);
        break;
      }
    }
  }

  // 方案 B：双核协作（2 种不同机制的怪各 1~2 只）
  for (let i = 0; i < Math.min(safePool.length, 10); i++) {
    const m1 = safePool[i];
    if (m1.cr > maxLevel + 1) continue;
    const maxC1 = Math.min(2, Math.floor(targetBudget / m1.xp));
    for (let c1 = maxC1; c1 >= 1; c1--) {
      const rem = targetBudget - c1 * m1.xp;
      const m2 = safePool.find((x) => x.id !== m1.id && x.xp <= rem && x.cr >= Math.max(0.5, maxLevel - 4));
      if (!m2) continue;
      const c2 = Math.min(playerCount, Math.floor(rem / m2.xp));
      if (c2 >= 1 && c1 * m1.xp + c2 * m2.xp >= targetBudget * 0.78) {
        tryAddPlan('双核协作（不同资料板配合）', [{ ...m1, count: c1 }, { ...m2, count: c2 }]);
        break;
      }
    }
    if (plans.some((p) => p.label.startsWith('双核'))) break;
  }

  // 方案 C：同群/伏击小队（数量 3 ~ 2*playerCount）
  for (const m of safePool) {
    const cnt = Math.floor(targetBudget / m.xp);
    if (cnt >= 3 && cnt <= playerCount * 2 && cnt * m.xp >= targetBudget * 0.75) {
      tryAddPlan('伏击小队（单资料板易带团）', [{ ...m, count: cnt }]);
      break;
    }
  }

  return plans;
}

/**
 * 1) DMG 2024 遭遇 XP 预算与自动配怪计算器（无 2014 数量乘数）。
 */
export function calcEncounterBudget(args = {}) {
  const groups = normalizeParty(args.party);
  let totalPlayers = 0;
  let maxLevel = 1;
  let low = 0;
  let moderate = 0;
  let high = 0;

  for (const g of groups) {
    const row = XP_BUDGET_2024[g.level];
    totalPlayers += g.count;
    if (g.level > maxLevel) maxLevel = g.level;
    low += row.low * g.count;
    moderate += row.moderate * g.count;
    high += row.high * g.count;
  }

  const targetDiff = String(args.targetDifficulty || 'moderate').toLowerCase();
  const targetBudget = targetDiff === 'low' ? low : targetDiff === 'high' ? high : moderate;

  const lines = [
    `⚔️ **D&D 2024 遭遇 XP 预算报告**（《城主指南2024》第4章：直接求和，已取消 2014 数量乘数）`,
    `- 队伍构成：${groups.map((g) => `${g.count} 名 ${g.level} 级`).join(' + ')}（共 ${totalPlayers} 人，最高 ${maxLevel} 级）`,
    `- 难度预算：**低难度 ${low} XP** ｜ **中等难度 ${moderate} XP** ｜ **高难度 ${high} XP**`,
  ];

  const monsters = Array.isArray(args.monsters) ? args.monsters : [];
  if (monsters.length > 0) {
    let spent = 0;
    let totalCount = 0;
    let cr0Count = 0;
    let highestCr = 0;
    const itemLines = [];
    for (const m of monsters) {
      const cnt = Math.max(1, Math.round(Number(m.count ?? 1)));
      const cr = parseCrValue(m.cr);
      const unitXp = m.xp !== undefined && m.xp !== null
        ? Number(m.xp)
        : (cr !== null && CR_XP_MAP.has(cr) ? CR_XP_MAP.get(cr) : 0);
      spent += unitXp * cnt;
      totalCount += cnt;
      if (cr === 0) cr0Count += cnt;
      if (cr !== null && cr > highestCr) highestCr = cr;
      itemLines.push(`  - ${m.name || '未知生物'} ×${cnt}（CR ${cr !== null ? formatCr(cr) : '?'}，单只 ${unitXp} XP，小计 ${unitXp * cnt} XP）`);
    }
    let rating = '低于低难度';
    if (spent >= high) rating = spent > high * 1.15 ? '⚠️ 远超 high（极高灭团风险）' : '高难度 (High)';
    else if (spent >= moderate) rating = '中等难度 (Moderate)';
    else if (spent >= low) rating = '低难度 (Low)';

    lines.push('', '**当前遭遇核算**：', ...itemLines);
    lines.push(`- 合计怪物：${totalCount} 只（${monsters.length} 种资料板）｜ 消耗总计：**${spent} XP** → 实际难度：**${rating}**`);
    lines.push(`- 距各档余量：低 ${low - spent} XP ｜ 中 ${moderate - spent} XP ｜ 高 ${high - spent} XP`);

    const warnings = [];
    if (totalCount > totalPlayers * 2) warnings.push(`怪物总数(${totalCount}) > 小队人数两倍(${totalPlayers * 2})：2024 DMG 建议改用更弱单位或合并为集群，防行动经济滚雪球。`);
    if (highestCr > maxLevel) warnings.push(`存在 CR(${highestCr}) > 队伍最高等级(${maxLevel}) 的单怪：2024 DMG 提醒注意单动作秒杀脆皮风险。`);
    if (monsters.length > 3) warnings.push(`资料板种类(${monsters.length}) > 3：实战查卡较繁琐，2024 DMG 建议控制在 2~3 种以内。`);
    if (cr0Count > 0) warnings.push(`包含 ${cr0Count} 只 CR 0 生物：2024 DMG 建议少用 CR 0 或改用集群。`);
    if (warnings.length) lines.push('- **2024 DMG 诊断提醒**：', ...warnings.map((w) => `  - ⚠️ ${w}`));
  }

  if (args.suggestFromDb || args.habitat) {
    const crMin = args.crMin !== undefined ? Number(args.crMin) : Math.max(0.125, maxLevel - 5);
    const crMax = args.crMax !== undefined ? Number(args.crMax) : Math.min(30, maxLevel + 2);
    const candidates = findMonstersForEncounter({
      habitat: args.habitat,
      crMin,
      crMax,
      creatureType: args.creatureType,
      book: args.book,
      max: 80,
      dbPath: args.dbPath,
    });
    lines.push('', `**自动配怪参考（目标=${targetDiff} · 预算=${targetBudget} XP${args.habitat ? ` · 栖息地=${args.habitat}` : ''} · 候选池=${candidates.length} 种）**：`);
    const plans = buildEncounterSuggestions(candidates, targetBudget, totalPlayers, maxLevel);
    if (!plans.length) {
      lines.push('- 候选池中未拼出贴合预算的组合，可放宽 `crMin`/`crMax` 或调用 `dnd_filter` 选定怪物后再代入核算。');
    } else {
      for (const p of plans) {
        lines.push(`- **${p.label}**（总 ${p.totalXp}/${targetBudget} XP，共 ${p.totalCount} 只）：`);
        for (const k of p.picks) {
          lines.push(`  - ${k.titleCn} ×${k.count}｜CR ${k.crLabel} (${k.xp} XP)｜AC ${k.ac || '?'} HP ${k.hp || '?'}｜《${k.book}》 id=\`${k.id}\``);
        }
      }
    }
  }
  return lines.join('\n');
}

/** 轻量安全数学 + 掷骰均值解析（支持 NdS、kh/kl、+ - * /、括号），严禁 eval */
export function evalDiceStats(rawExpr) {
  const expr = String(rawExpr || '').trim();
  if (!expr) return { mean: 0, min: 0, max: 0 };
  // 简化只读解析：拆分顶层 + / -，再解析乘法 * 与骰池 NdS(khK|klK)
  const cleaned = expr.replace(/\s+/g, '');
  if (!/^[0-9dDkhlKHL+\-*/().]+$/.test(cleaned)) {
    throw new Error(`不支持的骰子表达式字符: ${expr}`);
  }

  let pos = 0;
  function parseExpr() {
    let val = parseTerm();
    while (pos < cleaned.length && (cleaned[pos] === '+' || cleaned[pos] === '-')) {
      const op = cleaned[pos++];
      const rhs = parseTerm();
      if (op === '+') val = { mean: val.mean + rhs.mean, min: val.min + rhs.min, max: val.max + rhs.max };
      else val = { mean: val.mean - rhs.mean, min: val.min - rhs.max, max: val.max - rhs.min };
    }
    return val;
  }
  function parseTerm() {
    let val = parseFactor();
    while (pos < cleaned.length && (cleaned[pos] === '*' || cleaned[pos] === '/')) {
      const op = cleaned[pos++];
      const rhs = parseFactor();
      if (op === '*') {
        const corners = [val.min * rhs.min, val.min * rhs.max, val.max * rhs.min, val.max * rhs.max];
        val = { mean: val.mean * rhs.mean, min: Math.min(...corners), max: Math.max(...corners) };
      } else {
        if (rhs.mean === 0 || (rhs.min <= 0 && rhs.max >= 0)) throw new Error('除数不能为 0 或跨越 0');
        const corners = [val.min / rhs.min, val.min / rhs.max, val.max / rhs.min, val.max / rhs.max];
        val = { mean: val.mean / rhs.mean, min: Math.min(...corners), max: Math.max(...corners) };
      }
    }
    return val;
  }
  function parseFactor() {
    if (cleaned[pos] === '(') {
      pos++;
      const inner = parseExpr();
      if (cleaned[pos] !== ')') throw new Error(`括号未闭合: ${expr}`);
      pos++;
      return inner;
    }
    if (cleaned[pos] === '+') {
      pos++;
      return parseFactor();
    }
    if (cleaned[pos] === '-') {
      pos++;
      const inner = parseFactor();
      return { mean: -inner.mean, min: -inner.max, max: -inner.min };
    }
    const rest = cleaned.slice(pos);
    const diceM = /^(\d*)d(\d+)(?:(kh|kl)(\d+))?/i.exec(rest);
    if (diceM) {
      pos += diceM[0].length;
      const n = Math.min(200, Math.max(1, diceM[1] ? Number(diceM[1]) : 1));
      const s = Math.min(1000, Math.max(1, Number(diceM[2])));
      if (!diceM[3]) {
        return { mean: n * (s + 1) / 2, min: n, max: n * s };
      }
      const keepOp = diceM[3].toLowerCase();
      const k = Math.min(n, Math.max(1, Number(diceM[4])));
      const mean = exactKeepMean(n, s, k, keepOp === 'kh');
      return { mean, min: k, max: k * s };
    }
    const numM = /^\d+(?:\.\d+)?/.exec(rest);
    if (numM) {
      pos += numM[0].length;
      const v = Number(numM[0]);
      return { mean: v, min: v, max: v };
    }
    throw new Error(`无法解析位置 ${pos}: ${expr}`);
  }
  const out = parseExpr();
  if (pos !== cleaned.length) throw new Error(`末尾多余字符: ${cleaned.slice(pos)}`);
  return out;
}

/** 计算 NdS 取最高/最低 k 枚的精确期望（DP 分布法，n<=200, s<=1000 毫秒级完成） */
function exactKeepMean(n, s, k, high) {
  if (k >= n) return n * (s + 1) / 2;
  // 对单个阈值 x in 1..s：计算 <= x 的概率，进而得 order statistic 分布，对于一般 kh/kl 用离散和 DP：
  // 简化 O(n * s) 对 k=1 极快，通用用精确组合式：E[sum of top k] = sum_{v=1..s} P(at least 1? wait: E = sum_{j=n-k+1..n} E[X_(j)])
  // 其中 E[X_(j)] = sum_{x=0..s-1} P(X_(j) > x) = sum_{x=0..s-1} P(至少 n-j+1 个骰子 > x)
  let total = 0;
  // 预计算二项分布组合数 C(n, m)
  const comb = Array.from({ length: n + 1 }, () => new Float64Array(n + 1));
  for (let i = 0; i <= n; i++) {
    comb[i][0] = 1;
    for (let j = 1; j <= i; j++) comb[i][j] = comb[i - 1][j - 1] + comb[i - 1][j];
  }
  const startRank = high ? (n - k + 1) : 1;
  const endRank = high ? n : k;
  for (let r = startRank; r <= endRank; r++) {
    const needGt = n - r + 1;
    let rankMean = 0;
    for (let x = 0; x < s; x++) {
      const pGt = (s - x) / s;
      const pLe = 1 - pGt;
      let pAtLeast = 0;
      for (let m = needGt; m <= n; m++) {
        pAtLeast += comb[n][m] * Math.pow(pGt, m) * Math.pow(pLe, n - m);
      }
      rankMean += pAtLeast;
    }
    total += rankMean;
  }
  return total;
}

/** 从骰子表达式提取骰池总期望与重击可翻倍部分的期望（假定所有 *d* 项在重击时翻倍，常量不变） */
function splitDamageStats(expr) {
  if (!expr) return { diceMean: 0, flatMean: 0, totalMean: 0, min: 0, max: 0 };
  const cleaned = String(expr).replace(/\s+/g, '');
  const full = evalDiceStats(cleaned);
  // 将其中的 NdS 项置零以剥离纯常量偏移
  const onlyFlatExpr = cleaned.replace(/\d*d\d+(?:(?:kh|kl)\d+)?/gi, '0');
  const flat = evalDiceStats(onlyFlatExpr);
  return {
    diceMean: full.mean - flat.mean,
    flatMean: flat.mean,
    totalMean: full.mean,
    min: full.min,
    max: full.max,
  };
}

/**
 * 2) 精确 DPR 期望曲线与基础掷骰计算器。
 */
export function calcDprAndDice(args = {}) {
  const mode = String(args.mode || (args.expression ? 'dice' : 'dpr')).toLowerCase();
  if (mode === 'dice') {
    const expr = String(args.expression || '').trim();
    const st = evalDiceStats(expr);
    return [
      `🎲 **掷骰数学统计**：\`${expr}\``,
      `- 期望均值：**${round2(st.mean)}**`,
      `- 最小 / 最大：**${round2(st.min)}** ~ **${round2(st.max)}**`,
    ].join('\n');
  }

  const attacks = Math.max(1, Math.min(20, Number(args.attacks ?? 1)));
  const dmgStats = splitDamageStats(args.damageDice || '1d8+3');
  const flatBonus = Number(args.flatBonus ?? 0);
  const normalHitDmg = dmgStats.totalMean + flatBonus;
  const critExtraFromRoll = dmgStats.diceMean + (args.critExtraDice ? evalDiceStats(args.critExtraDice).mean : 0);
  const onceStats = args.oncePerTurnDice ? splitDamageStats(args.oncePerTurnDice) : null;

  // 豁免模式
  if (args.saveDc !== undefined && args.saveDc !== null && args.attackBonus === undefined) {
    const dc = Number(args.saveDc);
    const halfOnSave = args.halfOnSave !== false;
    let bonuses;
    if (Array.isArray(args.targetSaveRange) && args.targetSaveRange.length === 2) {
      const rawLo = Number(args.targetSaveRange[0]);
      const rawHi = Number(args.targetSaveRange[1]);
      if (!Number.isFinite(rawLo) || !Number.isFinite(rawHi)) {
        throw new Error('targetSaveRange 必须为两个有效数字');
      }
      const lo = Math.min(30, Math.max(-20, Math.round(rawLo)));
      const hi = Math.min(30, Math.max(lo, Math.round(rawHi)));
      bonuses = Array.from({ length: hi - lo + 1 }, (_, i) => lo + i);
    } else {
      bonuses = [Number(args.targetSaveBonus ?? 2)];
    }
    const lines = [
      `📊 **豁免期望 DPR 报告**（DC ${dc}｜${halfOnSave ? '豁免半伤' : '豁免无伤'}｜单次全额期望 ${round2(normalHitDmg)} × ${attacks} 次）`,
      '',
      '| 目标豁免加值 | 失败概率 | 期望单次伤害 | 合计 DPR |',
      '|---:|---:|---:|---:|',
    ];
    for (const b of bonuses) {
      const needRoll = dc - b;
      const pFail = Math.max(0, Math.min(1, (needRoll - 1) / 20));
      const pSave = 1 - pFail;
      const unitDpr = normalHitDmg * (pFail + (halfOnSave ? 0.5 * pSave : 0));
      const totalDpr = unitDpr * attacks + (onceStats ? onceStats.totalMean * (1 - Math.pow(pSave, attacks)) : 0);
      lines.push(`| ${b >= 0 ? `+${b}` : b} | ${round2(pFail * 100)}% | ${round2(unitDpr)} | **${round2(totalDpr)}** |`);
    }
    return lines.join('\n');
  }

  // 攻击检定模式
  const atkBonus = Number(args.attackBonus ?? 5);
  const adv = String(args.advantage || 'normal').toLowerCase();
  const critStart = Math.max(15, Math.min(20, Number(args.critRange ?? 20)));
  let acList;
  if (Array.isArray(args.acRange) && args.acRange.length === 2) {
    const lo = Math.min(30, Math.max(5, Math.round(Number(args.acRange[0]))));
    const hi = Math.min(30, Math.max(lo, Math.round(Number(args.acRange[1]))));
    acList = Array.from({ length: hi - lo + 1 }, (_, i) => lo + i);
  } else {
    acList = [Number(args.targetAc ?? 15)];
  }

  const lines = [
    `📊 **攻击检定精确 DPR 报告**（命中 +${atkBonus}｜形态=${adv}｜重击≥${critStart}｜攻击次数=${attacks}｜命中均伤=${round2(normalHitDmg)}｜重击额外均伤=${round2(critExtraFromRoll)}${onceStats ? `｜每回合限1次额外=${round2(onceStats.totalMean)}` : ''}）`,
    '',
    '| 目标 AC | 命中率(含暴) | 暴击率 | 基础 DPR | 每回合附加 | **总 DPR** |',
    '|---:|---:|---:|---:|---:|---:|',
  ];

  for (const ac of acList) {
    // 单骰：1必失手，>=critStart 必中且暴击；闭区间 [max(2, need), min(critStart - 1, 20)]
    const need = ac - atkBonus;
    const rawNonCritHit = Math.max(0, Math.min(critStart - 1, 20) - Math.max(2, need) + 1);
    const singleCrit = (21 - critStart) / 20;
    const singleHit = Math.min(0.95, Math.max(singleCrit, singleCrit + rawNonCritHit / 20));
    const singleMiss = 1 - singleHit;
    const singleNonCrit = 1 - singleCrit;

    let pHit = singleHit;
    let pCrit = singleCrit;
    if (adv === 'advantage') {
      pHit = 1 - Math.pow(singleMiss, 2);
      pCrit = 1 - Math.pow(singleNonCrit, 2);
    } else if (adv === 'elven_accuracy') {
      pHit = 1 - Math.pow(singleMiss, 3);
      pCrit = 1 - Math.pow(singleNonCrit, 3);
    } else if (adv === 'disadvantage') {
      pHit = Math.pow(singleHit, 2);
      pCrit = Math.pow(singleCrit, 2);
    }

    const basePerAtk = pHit * normalHitDmg + pCrit * critExtraFromRoll;
    const baseDpr = basePerAtk * attacks;
    let onceDpr = 0;
    if (onceStats) {
      // 首次命中即触发；若暴击则翻倍 dice 部分（含首击即暴或至少1击暴击近似精确：sum 首次击中轮次的暴击条件概率）
      const pHitAny = 1 - Math.pow(1 - pHit, attacks);
      // 每次击中为暴击的条件概率 pCrit/pHit；仅首击判定：P(首次命中为暴) = (pCrit / pHit) * pHitAny
      const pFirstHitCrit = pHit > 0 ? (pCrit / pHit) * pHitAny : 0;
      onceDpr = pHitAny * onceStats.totalMean + pFirstHitCrit * onceStats.diceMean;
    }
    const totalDpr = baseDpr + onceDpr;
    lines.push(`| ${ac} | ${round2(pHit * 100)}% | ${round2(pCrit * 100)}% | ${round2(baseDpr)} | ${round2(onceDpr)} | **${round2(totalDpr)}** |`);
  }
  return lines.join('\n');
}

function lookupCrByHp(effHp) {
  for (const row of CR_BASELINE_TABLE) {
    if (effHp <= row.hpMax) return row;
  }
  return CR_BASELINE_TABLE[CR_BASELINE_TABLE.length - 1];
}

function lookupCrByDpr(dpr) {
  for (const row of CR_BASELINE_TABLE) {
    if (dpr <= row.dprMax) return row;
  }
  return CR_BASELINE_TABLE[CR_BASELINE_TABLE.length - 1];
}

function crToStepIndex(cr) {
  return CR_BASELINE_TABLE.findIndex((r) => r.cr === cr);
}

/**
 * 3) 私设（Homebrew）怪物 CR / 法术 / 魔法物品平衡度校验器。
 */
export function evaluateHomebrewBalance(args = {}) {
  const type = String(args.type || 'monster').toLowerCase();

  if (type === 'spell') {
    const level = Math.max(0, Math.min(9, Math.round(Number(args.level ?? 1))));
    const targeting = String(args.targeting || 'single').toLowerCase() === 'multi' ? 'multi' : 'single';
    const bench = SPELL_DAMAGE_BENCHMARK_2024[level];
    const targetAvg = targeting === 'multi' ? bench.multiAvg : bench.singleAvg;
    const targetDice = targeting === 'multi' ? bench.multiDice : bench.singleDice;
    const actualAvg = args.damageDice ? evalDiceStats(args.damageDice).mean : Number(args.avgDamage ?? targetAvg);
    const halfOnSave = args.halfOnSave !== false;
    const effectiveAvg = halfOnSave ? actualAvg : actualAvg * 0.85; // 豁免无伤模型允许略高面板
    const ratio = targetAvg > 0 ? ((effectiveAvg - targetAvg) / targetAvg) * 100 : 0;

    let verdict = '✅ 符合 2024 DMG 基准';
    if (ratio > 20) verdict = '⚠️ 数值明显超模（建议下调骰数或改为专注/受限目标）';
    else if (ratio > 10) verdict = '⚠️ 略微偏强（若兼带硬控/位移特效，建议收紧）';
    else if (ratio < -25 && !args.hasControlEffect) verdict = 'ℹ️ 纯伤明显偏弱（若无强控制或实用特效，可补齐伤害骰）';

    return [
      `✨ **私设法术平衡度核查**（对照《城主指南2024》创作法术基准）`,
      `- 设定：${level === 0 ? '戏法' : `${level}环`}｜目标=${targeting === 'multi' ? '群体目标' : '单一目标'}｜${halfOnSave ? '豁免半伤' : '豁免无伤/攻击命中'}${args.hasControlEffect ? '｜附带控制/减益' : ''}${args.concentration ? '｜需专注' : ''}`,
      `- 官方基准期望：**${targetAvg}**（标准推荐骰 \`${targetDice}\`）`,
      `- 你的私设期望：**${round2(actualAvg)}**（折合等效基准比：${ratio >= 0 ? `+${round2(ratio)}%` : `${round2(ratio)}%`}）`,
      `- 诊断结论：**${verdict}**`,
      args.hasControlEffect && ratio >= -5 ? '- ⚠️ 提醒：同时带强控制（如震慑/麻痹/束缚）且伤害持平纯伤表时，实战往往强于同环官方直伤法术，建议下调 1~2 枚伤害骰。' : '',
    ].filter(Boolean).join('\n');
  }

  if (type === 'item' || type === 'feature') {
    const rarity = String(args.rarity || 'rare').toLowerCase();
    const base = RARITY_BASELINES[rarity] || RARITY_BASELINES.rare;
    const lines = [
      `💍 **私设${type === 'item' ? '魔法物品' : '职业/专长特性'}基线对照**（2024 稀有度与层级标准）`,
      `- 参考稀有度：**${base.cn} (${rarity})**｜对应角色层级：**${base.tier}**`,
      `- 常见加值尺度：${base.bonus}｜参考法术环阶：${base.spellLevel}`,
      `- 同调设计准则：${base.attune}`,
    ];
    if (args.bonus !== undefined) lines.push(`- 你的固定加值：+${args.bonus}（请核对是否超出该稀有度常见上限）`);
    if (args.extraDpr !== undefined) lines.push(`- 每轮附加 DPR：+${args.extraDpr}（T1 建议 ≤ +3.5，T2 ≤ +7，T3 ≤ +11，T4 ≤ +16）`);
    if (args.attunement === false && Number(args.bonus ?? 0) >= 2) {
      lines.push('- ⚠️ 注意：+2 及以上强效被动若**免同调**，在角色中后期极易产生装备栏位叠加超模，建议改为需同调或改用有限充能。');
    }
    return lines.join('\n');
  }

  // 默认：怪物 CR 校验
  const hp = Number(args.hp ?? 100);
  const ac = Number(args.ac ?? 14);
  const dpr = Number(args.dpr ?? 20);
  const atkOrDc = args.saveDc !== undefined && args.saveDc !== null
    ? { mode: 'dc', val: Number(args.saveDc) }
    : { mode: 'atk', val: Number(args.attackBonus ?? 5) };
  const targetCr = parseCrValue(args.targetCr);

  // 抗性/免疫/传奇抗性有效 HP 系数估算
  const targetExpectedCr = targetCr ?? lookupCrByHp(hp).cr;
  let hpMult = 1;
  if (Number(args.resistancesCount ?? 0) >= 2) {
    hpMult += targetExpectedCr <= 4 ? 0.5 : targetExpectedCr <= 10 ? 0.35 : 0.2;
  }
  if (Number(args.immunitiesCount ?? 0) >= 1) {
    hpMult += targetExpectedCr <= 4 ? 0.5 : targetExpectedCr <= 10 ? 0.35 : 0.25;
  }
  const traits = Array.isArray(args.traits) ? args.traits.map((t) => String(t).toLowerCase()) : [];
  let effHpBonus = 0;
  let effAcBonus = 0;
  if (traits.some((t) => t.includes('legendary') || t.includes('传奇抗性'))) effHpBonus += targetExpectedCr >= 11 ? 30 : 15;
  if (traits.some((t) => t.includes('magic resistance') || t.includes('魔法抗性'))) effAcBonus += 2;

  const effectiveHp = Math.round(hp * hpMult + effHpBonus);
  const defBaseRow = lookupCrByHp(effectiveHp);
  const defIdxBase = crToStepIndex(defBaseRow.cr);
  const acDiffSteps = Math.trunc((ac + effAcBonus - defBaseRow.ac) / 2);
  const defIdx = Math.max(0, Math.min(CR_BASELINE_TABLE.length - 1, defIdxBase + acDiffSteps));
  const defCr = CR_BASELINE_TABLE[defIdx].cr;

  const offBaseRow = lookupCrByDpr(dpr);
  const offIdxBase = crToStepIndex(offBaseRow.cr);
  const refOffVal = atkOrDc.mode === 'dc' ? offBaseRow.dc : offBaseRow.atk;
  const offDiffSteps = Math.trunc((atkOrDc.val - refOffVal) / 2);
  const offIdx = Math.max(0, Math.min(CR_BASELINE_TABLE.length - 1, offIdxBase + offDiffSteps));
  const offCr = CR_BASELINE_TABLE[offIdx].cr;

  const avgCrRaw = (defCr + offCr) / 2;
  // 贴合最近的标准 CR 阶梯
  let finalRow = CR_BASELINE_TABLE[0];
  let bestDist = Infinity;
  for (const r of CR_BASELINE_TABLE) {
    const dist = Math.abs(r.cr - avgCrRaw);
    if (dist < bestDist) { bestDist = dist; finalRow = r; }
  }

  const lines = [
    `👹 **私设怪物 CR 与平衡度评估报告**（DMG / 2024 MM 基准线）`,
    `- 面板输入：HP ${hp}${hpMult > 1 || effHpBonus > 0 ? `（有效 HP≈${effectiveHp}）` : ''}｜AC ${ac}${effAcBonus ? `（有效 AC=${ac + effAcBonus}）` : ''}｜3轮均伤 DPR ${dpr}｜${atkOrDc.mode === 'dc' ? `DC ${atkOrDc.val}` : `命中 +${atkOrDc.val}`}`,
    `- 防御 CR：**${formatCr(defCr)}**（HP 档=${formatCr(defBaseRow.cr)}，AC 修正=${acDiffSteps >= 0 ? `+${acDiffSteps}` : acDiffSteps} 阶）`,
    `- 进攻 CR：**${formatCr(offCr)}**（DPR 档=${formatCr(offBaseRow.cr)}，命中/DC 修正=${offDiffSteps >= 0 ? `+${offDiffSteps}` : offDiffSteps} 阶）`,
    `- **综合估算 CR：${formatCr(finalRow.cr)}**（对应 ${CR_XP_MAP.get(finalRow.cr) ?? '?'} XP，熟练加值 +${finalRow.pb}）`,
  ];

  if (Math.abs(defIdx - offIdx) >= 3) {
    lines.push(`- ⚠️ 攻防失衡提醒：进攻 CR (${formatCr(offCr)}) 与防御 CR (${formatCr(defCr)}) 相差 ${Math.abs(defIdx - offIdx)} 档（${offIdx > defIdx ? '玻璃大炮/秒杀高危' : '刮痧肉盾/拖慢战斗'}）。`);
  }
  if (targetCr !== null) {
    const targetRow = CR_BASELINE_TABLE.find((r) => r.cr === targetCr);
    if (targetRow) {
      lines.push(`- 对照你的目标 **CR ${formatCr(targetCr)}**（同档标准：AC ${targetRow.ac}｜HP ${targetRow.hpMin}~${targetRow.hpMax}｜DPR ${targetRow.dprMin}~${targetRow.dprMax}｜命中 +${targetRow.atk} / DC ${targetRow.dc}）：`);
      if (finalRow.cr > targetCr) lines.push('  - 结论：当前**整体偏强**（建议按上面对应偏差下调 HP 或 DPR）。');
      else if (finalRow.cr < targetCr) lines.push('  - 结论：当前**整体偏弱**（若保留独特机制，可补足 HP 或命中/DPR）。');
      else lines.push('  - 结论：**✅ 综合强度吻合目标 CR**。');
    }
  }
  return lines.join('\n');
}
