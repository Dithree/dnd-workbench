/**
 * D&D 2024 构筑优化评估、PC 强度体检与机制图谱引擎（纯 Node 24，零外部依赖）。
 * 支持：
 * 1) evaluateBuild2024：多段攻击组合 + 2024武器精通（Vex 链式优势马尔可夫精确解 / Graze / Cleave / Topple / Nick）
 *    + 条件附伤（oncePerTurnDice 含 crit-fishing、onCritDice 暴击钓至圣斩、perHitDice）
 *    + 豁免/灵光持续伤害 + 2024 职业基线对照 + 行动经济/专注冲突扫描 + 私设高频滥用压测。
 * 2) queryBuildGuide2024：按职业/Combo引擎/生态位/等级基线检索 2024 构筑骨架与策略卡（13 职业 / 18 引擎 / 8 生态位）；
 *    若配置了可选 Gemini Embedding，自动对 combo/niche 开启自然语言语义匹配；未配置时 0ms 退化为本地关键词检索。
 * 3) auditPcBuild2024：端到端 PC 角色卡强度体检器——自动核查同调上限（含奇械师扩展）、兼职等级和、
 *    动作经济/专注/狂暴冲突、续航 vs 爆发 DPR、AC/HP/敏体感冒险豁免失败率、先攻/控场/辅助、
 *    物品稀有度越级与 Combo 引擎匹配（支持可选语义补全），输出四维评分与 T0–T3 客观分档。
 */
import {
  CLASS_SKELETONS_2024,
  COMBO_ENGINES_2024,
  LEVEL_BASELINE_2024,
  NICHE_INDEX_2024,
} from './build-data.mjs';
import {
  dotInt8,
  embedQueryCached,
  embedTexts,
  getEmbeddingConfig,
  quantizeInt8,
} from './embed-client.mjs';

const cardVecCache = new Map();

async function semanticMatchCards(queryText, cards, textOfCard, opts = {}) {
  const q = String(queryText ?? '').trim();
  if (!q || !cards.length || opts.disableEmbed) return [];
  const isMock = typeof opts.embedFn === 'function';
  const cfg = getEmbeddingConfig(opts);
  if (!isMock && !cfg.enabled) return [];

  const qVec = await embedQueryCached(q, opts);
  if (!qVec) return [];

  const minSim = Number.isFinite(Number(opts.minSim)) ? Number(opts.minSim) : 0.42;
  const maxHits = Number(opts.maxHits) > 0 ? Number(opts.maxHits) : 5;
  const vecById = new Map();

  if (isMock) {
    const vecs = await embedTexts(cards.map(textOfCard), opts);
    if (!vecs || vecs.length !== cards.length) return [];
    for (let i = 0; i < cards.length; i++) {
      vecById.set(cards[i].id, quantizeInt8(vecs[i]));
    }
  } else {
    const prefix = `${cfg.baseUrl}|${cfg.model}|${cfg.dim}|`;
    const missing = [];
    for (const c of cards) {
      const k = prefix + c.id;
      const hit = cardVecCache.get(k);
      if (hit) vecById.set(c.id, hit);
      else missing.push(c);
    }
    if (missing.length > 0) {
      const vecs = await embedTexts(missing.map(textOfCard), opts);
      if (vecs && vecs.length === missing.length) {
        for (let i = 0; i < missing.length; i++) {
          const qv = quantizeInt8(vecs[i]);
          cardVecCache.set(prefix + missing[i].id, qv);
          vecById.set(missing[i].id, qv);
        }
      }
    }
  }

  const scored = [];
  for (const c of cards) {
    const v = vecById.get(c.id);
    if (!v) continue;
    const sim = dotInt8(qVec, v);
    if (sim >= minSim) scored.push({ card: c, sim });
  }
  scored.sort((a, b) => b.sim - a.sim);
  return scored.slice(0, maxHits);
}

function round2(n) {
  return Math.round(n * 100) / 100;
}

function clamp(n, lo, hi) {
  return Math.max(lo, Math.min(hi, n));
}

function profBonus(level) {
  return 2 + Math.floor((clamp(level, 1, 20) - 1) / 4);
}

/** 轻量骰子期望解析（拆出骰池均值与固定值均值，重击时仅骰池翻倍） */
function parseDiceExpr(raw) {
  const s = String(raw ?? '').trim().replace(/\s+/g, '');
  if (!s) return { diceMean: 0, flatMean: 0, totalMean: 0 };
  if (!/^[0-9dD+\-.]+$/.test(s)) {
    throw new Error(`不支持的伤害表达式: ${raw}`);
  }
  let diceMean = 0;
  let flatMean = 0;
  const tokens = s.match(/[+-]?[^+-]+/g) || [];
  for (const tok of tokens) {
    const sign = tok.startsWith('-') ? -1 : 1;
    const body = tok.replace(/^[+-]/, '');
    const dm = /^(\d*)d(\d+)$/i.exec(body);
    if (dm) {
      const n = dm[1] ? Number(dm[1]) : 1;
      const sides = Number(dm[2]);
      diceMean += sign * n * (sides + 1) / 2;
    } else {
      const num = Number(body);
      if (!Number.isFinite(num)) throw new Error(`无法解析项: ${tok}`);
      flatMean += sign * num;
    }
  }
  return { diceMean, flatMean, totalMean: diceMean + flatMean };
}

function hitCritProbs(atkBonus, ac, advMode = 'normal', critStart = 20) {
  const need = ac - atkBonus;
  const cs = Math.max(15, Math.min(20, Number(critStart) || 20));
  const rawNonCritHit = Math.max(0, Math.min(cs - 1, 20) - Math.max(2, need) + 1);
  const singleCrit = (21 - cs) / 20;
  const singleHit = Math.min(0.95, Math.max(singleCrit, singleCrit + rawNonCritHit / 20));
  const singleMiss = 1 - singleHit;
  const singleNonCrit = 1 - singleCrit;

  const mode = String(advMode || 'normal').toLowerCase();
  if (mode === 'advantage') {
    return { pHit: 1 - singleMiss * singleMiss, pCrit: 1 - singleNonCrit * singleNonCrit };
  }
  if (mode === 'elven_accuracy') {
    return { pHit: 1 - Math.pow(singleMiss, 3), pCrit: 1 - Math.pow(singleNonCrit, 3) };
  }
  if (mode === 'disadvantage') {
    return { pHit: singleHit * singleHit, pCrit: singleCrit * singleCrit };
  }
  return { pHit: singleHit, pCrit: singleCrit };
}

/**
 * 计算单组攻击序列在指定 AC 下的精确 DPR、命中概率向量（供 oncePerTurn / onCrit 联动）。
 */
function evalAttackGroup(group, ac, targetSaveBonus) {
  const count = Math.max(1, Math.min(12, Math.round(Number(group.count ?? 1))));
  const atkBonus = Number(group.attackBonus ?? 5);
  const critRange = Number(group.critRange ?? 20);
  const freq = Math.max(0, Math.min(1, Number(group.freq ?? 1)));
  const baseAdv = String(group.advantage || 'normal').toLowerCase();
  const mastery = String(group.mastery || 'none').toLowerCase();
  const abilityMod = Number(group.abilityMod ?? 3);

  const baseDmg = parseDiceExpr(group.damageDice || '1d8+3');
  const perHit = parseDiceExpr(group.perHitDice || '');
  const critExtra = parseDiceExpr(group.critExtraDice || '');
  const hitMean = baseDmg.totalMean + perHit.totalMean;
  const critDiceBonus = baseDmg.diceMean + perHit.diceMean + critExtra.totalMean;

  const pNorm = hitCritProbs(atkBonus, ac, baseAdv, critRange);
  const pAdv = hitCritProbs(atkBonus, ac, baseAdv === 'elven_accuracy' ? 'elven_accuracy' : 'advantage', critRange);

  let groupDpr = 0;
  const hitProbs = [];
  const critProbs = [];

  // Vex 状态机：记录当前攻击携带优势的概率 pHasAdv
  let pHasAdv = baseAdv === 'advantage' || baseAdv === 'elven_accuracy'
    ? 1
    : (mastery === 'vex' && group.vexCarryover !== false
        ? pNorm.pHit / (1 - pAdv.pHit + pNorm.pHit)
        : 0);

  // Topple 状态：命中后目标体质豁免（DC = 8 + PB + mod，简化用 group.toppleDc 或 8+atkBonus）
  const toppleDc = Number(group.toppleDc ?? (8 + atkBonus));
  const pToppleFail = Math.max(0, Math.min(1, (toppleDc - targetSaveBonus - 1) / 20));
  let pProne = 0;

  for (let i = 0; i < count; i++) {
    let effAdvProb = pHasAdv;
    if (mastery === 'topple' && i > 0) {
      effAdvProb = Math.max(effAdvProb, pProne);
    }
    const pHit = baseAdv === 'disadvantage'
      ? pNorm.pHit
      : effAdvProb * pAdv.pHit + (1 - effAdvProb) * pNorm.pHit;
    const pCrit = baseAdv === 'disadvantage'
      ? pNorm.pCrit
      : effAdvProb * pAdv.pCrit + (1 - effAdvProb) * pNorm.pCrit;

    let dmg = pHit * hitMean + pCrit * critDiceBonus;
    // Graze：失手保底造成属性调整值伤害
    if (mastery === 'graze') {
      dmg += (1 - pHit) * Math.max(0, abilityMod);
    }

    groupDpr += dmg * freq;
    hitProbs.push(pHit * freq);
    critProbs.push(pCrit * freq);

    if (mastery === 'vex' && baseAdv !== 'disadvantage') {
      pHasAdv = pHit;
    }
    if (mastery === 'topple') {
      pProne = 1 - (1 - pProne) * (1 - pHit * pToppleFail);
    }
  }

  // Cleave：命中且邻格有第二目标时追加 1 次无属性修正加伤的攻击（默认触发率 cleaveFreq=0.5）
  if (mastery === 'cleave') {
    const cleaveFreq = Math.max(0, Math.min(1, Number(group.cleaveFreq ?? 0.5)));
    const pAtLeastOneHit = 1 - hitProbs.reduce((acc, p) => acc * (1 - p), 1);
    const cleaveHitDmg = baseDmg.diceMean + perHit.totalMean; // Cleave 不加属性调整值
    const cleaveCritBonus = baseDmg.diceMean + perHit.diceMean;
    const cleaveDpr = pAtLeastOneHit * cleaveFreq * (pNorm.pHit * cleaveHitDmg + pNorm.pCrit * cleaveCritBonus);
    groupDpr += cleaveDpr;
    hitProbs.push(pAtLeastOneHit * cleaveFreq * pNorm.pHit);
    critProbs.push(pAtLeastOneHit * cleaveFreq * pNorm.pCrit);
  }

  return { dpr: groupDpr, hitProbs, critProbs };
}

/**
 * 计算整轮构筑在指定 AC 下的综合 DPR（多组攻击 + 每回合限1次附伤 + 暴击钓附伤 + 豁免/灵光伤害）。
 */
function evalRoundAtAc(args, ac, targetSaveBonus) {
  const hasAttacks = Array.isArray(args.attacks) && args.attacks.length > 0;
  const hasSaves = Array.isArray(args.saveEffects) && args.saveEffects.length > 0;
  const hasSingleFallback = args.attackBonus !== undefined || args.damageDice !== undefined;

  const attacks = hasAttacks
    ? args.attacks
    : (hasSingleFallback || !hasSaves
        ? [{
            name: '主力攻击',
            count: Number(args.count ?? 1),
            attackBonus: Number(args.attackBonus ?? 5),
            damageDice: String(args.damageDice || '1d8+3'),
            abilityMod: Number(args.abilityMod ?? 3),
            advantage: args.advantage || 'normal',
            critRange: Number(args.critRange ?? 20),
            mastery: args.mastery || 'none',
            perHitDice: args.perHitDice || '',
          }]
        : []);

  let attackDpr = 0;
  const allHitProbs = [];
  const allCritProbs = [];
  for (const g of attacks) {
    const r = evalAttackGroup(g, ac, targetSaveBonus);
    attackDpr += r.dpr;
    allHitProbs.push(...r.hitProbs);
    allCritProbs.push(...r.critProbs);
  }

  // 每回合限 1 次附伤（如偷袭/巨像杀手/神圣打击）
  let onceDpr = 0;
  if (args.oncePerTurnDice && allHitProbs.length > 0) {
    const once = parseDiceExpr(args.oncePerTurnDice);
    const pAnyHit = 1 - allHitProbs.reduce((acc, p) => acc * (1 - p), 1);
    const pAnyCrit = 1 - allCritProbs.reduce((acc, p) => acc * (1 - p), 1);
    if (args.delayForCrit) {
      onceDpr = pAnyHit * once.totalMean + pAnyCrit * once.diceMean;
    } else {
      const sumHit = allHitProbs.reduce((a, b) => a + b, 0);
      const sumCrit = allCritProbs.reduce((a, b) => a + b, 0);
      const pFirstCrit = sumHit > 0 ? (sumCrit / sumHit) * pAnyHit : 0;
      onceDpr = pAnyHit * once.totalMean + pFirstCrit * once.diceMean;
    }
  }

  // 仅暴击时触发的附伤（如：暴击钓至圣斩 Smite on Crit，骰子翻倍）
  let critRiderDpr = 0;
  if (args.onCritDice && allCritProbs.length > 0) {
    const onCrit = parseDiceExpr(args.onCritDice);
    const pAnyCrit = 1 - allCritProbs.reduce((acc, p) => acc * (1 - p), 1);
    critRiderDpr = pAnyCrit * (onCrit.diceMean * 2 + onCrit.flatMean);
  }

  // 豁免 / 灵光 / 持续地形伤害
  let saveDpr = 0;
  if (hasSaves) {
    for (const ef of args.saveEffects) {
      const dc = Number(ef.saveDc ?? 15);
      const sb = ef.targetSaveBonus !== undefined ? Number(ef.targetSaveBonus) : targetSaveBonus;
      const half = ef.halfOnSave !== false;
      const targets = Math.max(0.1, Number(ef.targets ?? 1));
      const freq = Math.max(0, Math.min(3, Number(ef.freq ?? 1)));
      const dmg = parseDiceExpr(ef.damageDice || '3d8');
      const pFail = Math.max(0, Math.min(1, (dc - sb - 1) / 20));
      const pSave = 1 - pFail;
      saveDpr += dmg.totalMean * (pFail + (half ? 0.5 * pSave : 0)) * targets * freq;
    }
  }

  return {
    ac,
    attackDpr,
    onceDpr,
    critRiderDpr,
    saveDpr,
    totalDpr: attackDpr + onceDpr + critRiderDpr + saveDpr,
  };
}

function tierBadge(dpr, base) {
  if (dpr >= base.strikerOpt * 1.25) return '🔥 滥强级（远超高优标杆，注意桌内平衡/DM反制）';
  if (dpr >= base.strikerOpt * 0.95) return '⭐ 高优输出级（达到 2024 顶尖输出标杆）';
  if (dpr >= base.martialStd * 0.95) return '✅ 优秀达标（处于 2024 合格主力区间）';
  if (dpr >= base.warlockBase * 0.95) return '🟡 基准及格（达到魔能爆基线；若主打控场/辅助则很强）';
  return '⚠️ 低于魔能爆基线（若定位是输出手则明显偏弱，需换引擎或补强）';
}

function runHomebrewStressLines(stress) {
  const rider = String(stress.perHitDice || '');
  const flat = Number(stress.flatBonus ?? 0);
  const riderExpr = [rider, flat ? `${flat > 0 ? '+' : ''}${flat}` : ''].filter(Boolean).join('');
  if (!riderExpr) return [];
  const extraPerHit = parseDiceExpr(riderExpr);

  const lv5Ac = LEVEL_BASELINE_2024[5].targetAc;
  const lv5P = hitCritProbs(7, lv5Ac, 'normal', 20);
  const lv5Gain4Hits = 4 * (lv5P.pHit * extraPerHit.totalMean + lv5P.pCrit * extraPerHit.diceMean);

  const lv11Ac = LEVEL_BASELINE_2024[11].targetAc;
  const lv11P = hitCritProbs(9, lv11Ac, 'advantage', 20);
  const lv11Gain6Hits = 6 * (lv11P.pHit * extraPerHit.totalMean + lv11P.pCrit * extraPerHit.diceMean);

  return [
    `**私设高频滥用压力测试**（每次命中附加 \`${riderExpr}\`）：`,
    `- 5级 4打底盘（Nick+双持客，命中+7 vs AC ${lv5Ac}）：每轮白赚 **+${round2(lv5Gain4Hits)} DPR**（占 5 级合格菜刀基线的 ${round2((lv5Gain4Hits / LEVEL_BASELINE_2024[5].martialStd) * 100)}%）`,
    `- 11级 6打爆发底盘（战士动作如潮+优势，命中+9 vs AC ${lv11Ac}）：单轮白赚 **+${round2(lv11Gain6Hits)} DPR**`,
    lv5Gain4Hits > 9 || lv11Gain6Hits > 25
      ? '- 🚨 **高危滥用警报**：未限制“每回合一次”的每次命中附伤在 2024 高频攻击体系下会剧烈膨胀！建议改为「每回合一次」或消耗附赠/充能触发。'
      : '- ✅ 膨胀幅度仍在可控区间内，但仍建议明确触发条件与同调要求。',
  ];
}

/**
 * 1) D&D 2024 构筑综合评估与私设滥用压测器（dnd_build_eval）。
 */
export function evaluateBuild2024(args = {}) {
  const level = clamp(Math.round(Number(args.level ?? 5)), 1, 20);
  const base = LEVEL_BASELINE_2024[level];
  const centerAc = Number(args.targetAc ?? base.targetAc);
  const targetSave = Number(args.targetSaveBonus ?? base.targetSave);
  const name = String(args.name || `${level}级构筑方案`).trim();

  const acs = [centerAc - 2, centerAc - 1, centerAc, centerAc + 1, centerAc + 2];
  const rows = acs.map((ac) => evalRoundAtAc(args, ac, targetSave));
  const mid = rows[2];

  const vsBasePct = round2(((mid.totalDpr - base.warlockBase) / base.warlockBase) * 100);
  const vsMartialPct = round2(((mid.totalDpr - base.martialStd) / base.martialStd) * 100);
  const vsOptPct = round2(((mid.totalDpr - base.strikerOpt) / base.strikerOpt) * 100);

  const lines = [
    `📐 **D&D 2024 构筑综合评估**：${name}（${level} 级｜标准目标 AC ${centerAc} / 豁免 +${targetSave}）`,
    '',
    '| 目标 AC | 攻击段 DPR | 每回合附加 | 暴击钓附伤 | 豁免/灵光 | **合计 DPR** |',
    '|---:|---:|---:|---:|---:|---:|',
    ...rows.map((r) =>
      `| ${r.ac}${r.ac === centerAc ? ' (基准)' : ''} | ${round2(r.attackDpr)} | ${round2(r.onceDpr)} | ${round2(r.critRiderDpr)} | ${round2(r.saveDpr)} | **${round2(r.totalDpr)}** |`
    ),
    '',
    '**对照 2024 同级标杆（AC ' + centerAc + '）**：',
    `- 本构筑：**${round2(mid.totalDpr)} DPR**`,
    `- 魔能爆基线 ${base.warlockBase}（${vsBasePct >= 0 ? `+${vsBasePct}%` : `${vsBasePct}%`}）｜ 合格菜刀 ${base.martialStd}（${vsMartialPct >= 0 ? `+${vsMartialPct}%` : `${vsMartialPct}%`}）｜ 高优输出 ${base.strikerOpt}（${vsOptPct >= 0 ? `+${vsOptPct}%` : `${vsOptPct}%`}）`,
    `- 评级：**${tierBadge(mid.totalDpr, base)}**`,
  ];

  // 行动经济与专注冲突扫描
  const warnings = [];
  const baUses = Array.isArray(args.usesBonusAction) ? args.usesBonusAction.filter(Boolean) : [];
  const reaUses = Array.isArray(args.usesReaction) ? args.usesReaction.filter(Boolean) : [];
  const concUses = Array.isArray(args.usesConcentration) ? args.usesConcentration.filter(Boolean) : [];

  if (baUses.length >= 2) {
    warnings.push(`附赠动作拥挤（${baUses.length} 项竞争：${baUses.join(' / ')}）→ 实战前 2 轮启动极慢，建议用 Nick 腾位或裁掉低效附赠项。`);
  }
  if (concUses.length >= 2) {
    warnings.push(`专注位冲突（${concUses.join(' vs ')}）→ 同一时间只能维持 1 个专注，不可叠加计算 DPR！`);
  }
  if (reaUses.length >= 3) {
    warnings.push(`反应位偏挤（${reaUses.join(' / ')}）→ 每轮只有 1 个反应，进攻反应（借机/哨兵）与保命反应（护盾/偏斜）互斥。`);
  }
  if (args.handsRequired && Number(args.handsRequired) > 2) {
    warnings.push(`手部栏位超限（需求 ${args.handsRequired} 只手）→ 检查双持/持盾时的施法姿势与材料成分（需战地施法者或武器拔收规则）。`);
  }
  if (warnings.length) {
    lines.push('', '**行动经济与规则冲突诊断**：', ...warnings.map((w) => `- ⚠️ ${w}`));
  }

  // 私设高频滥用压测
  if (args.homebrewStressTest && (args.homebrewStressTest.perHitDice || args.homebrewStressTest.flatBonus)) {
    lines.push('', ...runHomebrewStressLines(args.homebrewStressTest));
  }

  return lines.join('\n');
}

function matchClassSkeleton(rawName) {
  const q = String(rawName || '').trim().toLowerCase();
  if (!q) return null;
  const exact = CLASS_SKELETONS_2024.find((c) =>
    c.name.toLowerCase() === q ||
    c.en.toLowerCase() === q ||
    c.id === q ||
    c.aliases.some((a) => a.toLowerCase() === q)
  );
  if (exact) return exact;
  return CLASS_SKELETONS_2024.find((c) =>
    c.aliases.some((a) => a.length >= 2 && q.includes(a.toLowerCase()))
  ) || null;
}

/**
 * 2) D&D 2024 构筑知识图谱查询（dnd_build_guide）。
 * mode: 'class' | 'combo' | 'niche' | 'baseline'
 */
export async function queryBuildGuide2024(args = {}, opts = {}) {
  const mode = String(args.mode || 'class').toLowerCase();
  const query = String(args.query || '').trim().toLowerCase();

  if (mode === 'baseline') {
    const lv = args.level ? clamp(Math.round(Number(args.level)), 1, 20) : null;
    const levels = lv
      ? [Math.max(1, lv - 2), Math.max(1, lv - 1), lv, Math.min(20, lv + 1), Math.min(20, lv + 2)].filter((v, i, a) => a.indexOf(v) === i)
      : [1, 3, 5, 8, 11, 14, 17, 20];
    const lines = [
      '📏 **D&D 2024 职业 DPR 与目标防御基线表**（65% 命中基准 / MM25 中位 AC）',
      '',
      '| 等级 | 目标 AC | 目标豁免 | 魔能爆基线 | 合格菜刀 | 高优输出 |',
      '|---:|---:|---:|---:|---:|---:|',
      ...levels.map((l) => {
        const b = LEVEL_BASELINE_2024[l];
        return `| ${l} | ${b.targetAc} | +${b.targetSave} | ${b.warlockBase} | ${b.martialStd} | ${b.strikerOpt} |`;
      }),
    ];
    return lines.join('\n');
  }

  if (mode === 'combo') {
    let hits = query
      ? COMBO_ENGINES_2024.filter((c) =>
          c.name.toLowerCase().includes(query) ||
          c.id.includes(query) ||
          c.roles.some((r) => r.includes(query)) ||
          c.classes.some((cl) => cl.toLowerCase().includes(query)) ||
          c.trigger.toLowerCase().includes(query) ||
          c.amplifier.toLowerCase().includes(query)
        )
      : COMBO_ENGINES_2024;
    let usedSemantic = false;
    if (query) {
      const semHits = await semanticMatchCards(
        query,
        COMBO_ENGINES_2024,
        (c) => `${c.name} ${c.roles.join(' ')} ${c.classes.join(' ')} ${c.trigger} ${c.amplifier} ${c.finisher}`,
        { ...opts, minSim: opts.minSim ?? 0.42, maxHits: 5 },
      );
      if (semHits.length > 0) {
        const seen = new Set(hits.map((h) => h.id));
        const merged = [...hits];
        for (const s of semHits) {
          if (!seen.has(s.card.id)) {
            seen.add(s.card.id);
            merged.push(s.card);
            usedSemantic = true;
          }
        }
        hits = merged;
      }
    }
    if (!hits.length) {
      return `未找到匹配「${args.query}」的 2024 Combo 引擎。可用角色/定位关键词：输出、控制、坦克、辅助、滥强、或 13 个职业名。`;
    }
    return [
      `⚙️ **D&D 2024 核心构筑 / Combo 引擎**（命中 ${hits.length} 条${usedSemantic ? '，含语义召回' : ''}）：`,
      ...hits.map((c) => [
        '',
        `### ${c.name}（${c.roles.join('/')}｜${c.tier}）`,
        `- 适配职业：${c.classes.join('、')}`,
        `- **触发器**：${c.trigger}`,
        `- **放大器**：${c.amplifier}`,
        `- **终结/成型收益**：${c.finisher}`,
        `- **弱点与注意**：${c.caveats}`,
      ].join('\n')),
    ].join('\n');
  }

  if (mode === 'niche') {
    let hits = query
      ? NICHE_INDEX_2024.filter((n) =>
          n.bottleneck.toLowerCase().includes(query) ||
          n.id.includes(query) ||
          n.generalFeats.some((f) => f.toLowerCase().includes(query)) ||
          n.originFeats.some((f) => f.toLowerCase().includes(query)) ||
          n.itemArchetypes.some((i) => i.toLowerCase().includes(query))
        )
      : NICHE_INDEX_2024;
    let usedSemantic = false;
    if (query) {
      const semHits = await semanticMatchCards(
        query,
        NICHE_INDEX_2024,
        (n) => `${n.bottleneck} ${n.originFeats.join(' ')} ${n.generalFeats.join(' ')} ${n.itemArchetypes.join(' ')}`,
        { ...opts, minSim: opts.minSim ?? 0.42, maxHits: 4 },
      );
      if (semHits.length > 0) {
        const seen = new Set(hits.map((h) => h.id));
        const merged = [...hits];
        for (const s of semHits) {
          if (!seen.has(s.card.id)) {
            seen.add(s.card.id);
            merged.push(s.card);
            usedSemantic = true;
          }
        }
        hits = merged;
      }
    }
    if (!hits.length) {
      return `未找到匹配「${args.query}」的生态位。可选瓶颈：附赠、优势、专注、多打/附伤、豁免/防御、DC/续航。`;
    }
    return [
      `🧩 **D&D 2024 专长与魔法物品生态位索引**（按瓶颈匹配${usedSemantic ? '，含语义召回' : ''}，而非死背职业清单）：`,
      ...hits.map((n) => [
        '',
        `### ${n.bottleneck}`,
        `- 起源专长：${n.originFeats.join('；')}`,
        `- 通用专长：${n.generalFeats.join('；')}`,
        `- 魔法物品原型：${n.itemArchetypes.join('；')}`,
        `- ⚠️ 避坑（别选给谁）：${n.avoidWhen}`,
      ].join('\n')),
    ].join('\n');
  }

  // 默认：class 职业骨架卡
  const cls = query ? matchClassSkeleton(query) : null;

  if (!cls) {
    return [
      '📚 **D&D 2024 13 职业构筑骨架总览**（PHB24 12 职业 + EFA24 奇械师；传 `mode="class", query="<职业名>"` 看完整空位与推荐引擎）：',
      ...CLASS_SKELETONS_2024.map((c) => `- **${c.name} (${c.en})**：${c.role}｜附赠：${c.economy.bonusAction.slice(0, 18)}｜专注：${c.economy.concentration.slice(0, 18)}`),
    ].join('\n');
  }

  const relatedCombos = COMBO_ENGINES_2024.filter((e) => e.classes.includes(cls.name));
  return [
    `🛡️ **2024 职业构筑骨架：${cls.name} (${cls.en})**`,
    `- 定位：${cls.role}`,
    `- 强势发力点：${cls.powerSpikes}`,
    `- 疲软/断层期：${cls.cliffs}`,
    '- **行动经济与专注诊断**：',
    `  - 主动作：${cls.economy.action}`,
    `  - 附赠动作：${cls.economy.bonusAction}`,
    `  - 反应：${cls.economy.reaction}`,
    `  - 专注位：${cls.economy.concentration}`,
    `- 核心短板：${cls.weaknesses}`,
    `- 选专长/魔法物品的生态位优先级：${cls.nichePriorities.join(' ＞ ')}`,
    relatedCombos.length
      ? `- **适配的 2024 核心引擎**：${relatedCombos.map((c) => `「${c.name}」`).join('、')}（可用 \`mode="combo"\` 查详情）`
      : '',
  ].filter(Boolean).join('\n');
}

const RARITY_RANK = {
  common: 1, 普通: 1,
  uncommon: 2, 非普通: 2,
  rare: 3, 珍稀: 3,
  very_rare: 4, 极珍稀: 4,
  legendary: 5, 传说: 5,
  artifact: 6, 神器: 6,
};

const RARITY_LABEL = {
  1: '普通', 2: '非普通', 3: '珍稀', 4: '极珍稀', 5: '传说', 6: '神器',
};

function tierMaxRarity(level) {
  if (level <= 4) return 2; // T1: 非普通
  if (level <= 10) return 3; // T2: 珍稀
  if (level <= 16) return 4; // T3: 极珍稀
  return 5; // T4: 传说
}

function tierTag(level) {
  if (level <= 4) return 'T1 (1–4级)';
  if (level <= 10) return 'T2 (5–10级)';
  if (level <= 16) return 'T3 (11–16级)';
  return 'T4 (17–20级)';
}

function saveFailProb(saveBonus, dc, hasAdv = false) {
  // 豁免需 roll + bonus >= dc → 失败条件 roll <= dc - bonus - 1
  const singleFail = clamp((dc - saveBonus - 1) / 20, 0, 1);
  return hasAdv ? singleFail * singleFail : singleFail;
}

const ROLE_WEIGHTS = {
  striker: { offense: 0.40, defense: 0.25, utility: 0.15, synergy: 0.20, label: '主力输出 (Striker)' },
  control: { offense: 0.15, defense: 0.25, utility: 0.40, synergy: 0.20, label: '控场核心 (Controller)' },
  support: { offense: 0.15, defense: 0.25, utility: 0.40, synergy: 0.20, label: '团队辅助 (Support)' },
  tank:    { offense: 0.20, defense: 0.40, utility: 0.20, synergy: 0.20, label: '前排承伤 (Tank)' },
  hybrid:  { offense: 0.30, defense: 0.25, utility: 0.25, synergy: 0.20, label: '全能/复合 (Hybrid)' },
};

/**
 * 3) D&D 2024 端到端 PC 角色卡强度体检器（dnd_pc_audit / audit_pc）。
 */
export async function auditPcBuild2024(args = {}, opts = {}) {
  const rawClasses = Array.isArray(args.classes) ? args.classes : [];
  const classes = rawClasses.map((c) => {
    if (typeof c === 'string') {
      const m = /^(.+?)\s*(\d+)$/.exec(c.trim());
      return { name: m ? m[1].trim() : c.trim(), subclass: '', level: m ? Number(m[2]) : 0 };
    }
    return {
      name: String(c?.name || '').trim(),
      subclass: String(c?.subclass || '').trim(),
      level: Number(c?.level ?? 0),
    };
  }).filter((c) => c.name);

  const classLevelSum = classes.reduce((s, c) => s + (Number.isFinite(c.level) && c.level > 0 ? c.level : 0), 0);
  const level = clamp(Math.round(Number(args.level ?? (classLevelSum || 5))), 1, 20);
  const pb = profBonus(level);
  const base = LEVEL_BASELINE_2024[level];
  const centerAc = Number(args.targetAc ?? base.targetAc);
  const targetSave = Number(args.targetSaveBonus ?? base.targetSave);
  const monsterDc = 12 + Math.floor((level + 1) / 3);
  const expectedPcDc = 8 + pb + (level >= 8 ? 5 : level >= 4 ? 4 : 3);
  const name = String(args.name || `${level}级角色构筑`).trim();

  const matchedSkeletons = [];
  let artificerLevel = 0;
  let hasBarbarian = false;
  let hasPaladin = false;
  for (const c of classes) {
    const sk = matchClassSkeleton(c.name);
    if (sk) {
      if (!matchedSkeletons.some((x) => x.id === sk.id)) matchedSkeletons.push(sk);
      if (sk.id === 'artificer') artificerLevel += c.level || level;
      if (sk.id === 'barbarian') hasBarbarian = true;
      if (sk.id === 'paladin') hasPaladin = true;
    }
  }

  const maxAttunement = artificerLevel >= 18 ? 6 : artificerLevel >= 14 ? 5 : artificerLevel >= 10 ? 4 : 3;

  // 物品与私设解析
  const items = Array.isArray(args.items) ? args.items : [];
  let attunedCount = 0;
  const homebrewItems = [];
  const overTierItems = [];
  const maxAllowedRarity = tierMaxRarity(level);

  for (const it of items) {
    if (typeof it === 'string') continue;
    if (!it || typeof it !== 'object') continue;
    if (it.attunement === true) attunedCount += 1;
    if (it.homebrew === true) homebrewItems.push(it);
    const rKey = String(it.rarity || '').trim().toLowerCase();
    const rRank = RARITY_RANK[rKey] || 0;
    if (rRank > maxAllowedRarity) {
      overTierItems.push(`${it.name || '未命名物品'}（${RARITY_LABEL[rRank]} > ${tierTag(level)}常见上限 ${RARITY_LABEL[maxAllowedRarity]}）`);
    }
  }
  if (typeof args.attunedCount === 'number' && Number.isFinite(args.attunedCount)) {
    attunedCount = Math.max(attunedCount, Math.round(args.attunedCount));
  }

  // 自动推断定位
  let roleKey = String(args.role || 'auto').toLowerCase();
  const controlTools = Array.isArray(args.controlTools) ? args.controlTools.filter(Boolean) : [];
  const supportTools = Array.isArray(args.supportTools) ? args.supportTools.filter(Boolean) : [];
  const hasSustained = Boolean(args.sustained && (Array.isArray(args.sustained.attacks) && args.sustained.attacks.length > 0 || Array.isArray(args.sustained.saveEffects) && args.sustained.saveEffects.length > 0 || args.sustained.damageDice));
  const hasBurst = Boolean(args.burst && (Array.isArray(args.burst.attacks) && args.burst.attacks.length > 0 || Array.isArray(args.burst.saveEffects) && args.burst.saveEffects.length > 0 || args.burst.damageDice));

  if (!ROLE_WEIGHTS[roleKey]) {
    if (controlTools.length >= 2 && !hasSustained) roleKey = 'control';
    else if (supportTools.length >= 2 && !hasSustained) roleKey = 'support';
    else if (hasSustained && controlTools.length <= 1 && supportTools.length <= 1) roleKey = 'striker';
    else roleKey = 'hybrid';
  }
  const rw = ROLE_WEIGHTS[roleKey];

  // ── 1. 规则与动作经济体检 ──
  const hardBlockers = [];
  const softWarnings = [];
  const baUses = Array.isArray(args.usesBonusAction) ? args.usesBonusAction.filter(Boolean) : [];
  const reaUses = Array.isArray(args.usesReaction) ? args.usesReaction.filter(Boolean) : [];
  const concUses = Array.isArray(args.usesConcentration) ? args.usesConcentration.filter(Boolean) : [];
  const ruleIssues = Array.isArray(args.ruleIssues) ? args.ruleIssues.filter(Boolean) : [];

  if (classLevelSum > 0 && classLevelSum !== level) {
    hardBlockers.push(`职业等级之和（${classLevelSum}）与声明总等级（${level}）不一致，请核对兼职分配。`);
  }
  if (attunedCount > maxAttunement) {
    hardBlockers.push(`同调位超上限（${attunedCount}/${maxAttunement}${artificerLevel >= 10 ? '，已计入奇械师扩展' : ''}）→ 必须卸下 ${attunedCount - maxAttunement} 件同调物品。`);
  } else if (level >= 5 && items.length > 0 && attunedCount === 0) {
    softWarnings.push(`同调位完全空置（0/${maxAttunement}），浪费了中高级最廉价的数值/功能槽。`);
  }
  if (concUses.length >= 2) {
    hardBlockers.push(`专注位冲突（${concUses.join(' vs ')}）→ 同一时间只能维持 1 个专注，不可叠加计算。`);
  }
  if (hasBarbarian && concUses.length >= 1) {
    hardBlockers.push(`狂暴与专注冲突（野蛮人狂暴期间无法维持法术专注：${concUses.join(' / ')}；除非明确借由奇械师储法物品等非自身专注绕过）。`);
  }
  if (baUses.length >= 3) {
    hardBlockers.push(`附赠动作严重拥堵（${baUses.length} 项竞争：${baUses.join(' / ')}）→ 前 2~3 轮启动极慢，实战大幅掉价。`);
  } else if (baUses.length === 2) {
    softWarnings.push(`附赠动作偏挤（2 项竞争：${baUses.join(' / ')}）→ 注意首轮启动顺序与资源错峰。`);
  }
  if (reaUses.length >= 3) {
    softWarnings.push(`反应位偏挤（${reaUses.join(' / ')}）→ 每轮仅 1 个反应，进攻反应与保命反应互斥。`);
  }
  if (args.handsRequired && Number(args.handsRequired) > 2) {
    hardBlockers.push(`手部栏位超限（需求 ${args.handsRequired} 只手）→ 需核实姿势/材料成分、战地施法者或 2024 武器拔收规则。`);
  }
  for (const issue of ruleIssues) {
    hardBlockers.push(String(issue));
  }

  // ── 2. 输出能力评估（续航 vs 爆发）──
  let sustainedDpr = null;
  let burstDpr = null;
  let offenseScore = 62;
  const offenseNotes = [];

  if (hasSustained) {
    const r = evalRoundAtAc(args.sustained, centerAc, targetSave);
    sustainedDpr = r.totalDpr;
    const ratioOpt = sustainedDpr / base.strikerOpt;
    const ratioStd = sustainedDpr / base.martialStd;
    const ratioBase = sustainedDpr / base.warlockBase;
    if (ratioOpt >= 1.25) offenseScore = 98;
    else if (ratioOpt >= 1.0) offenseScore = round2(86 + clamp((ratioOpt - 1.0) / 0.25, 0, 1) * 10);
    else if (ratioStd >= 1.0) offenseScore = round2(72 + clamp((sustainedDpr - base.martialStd) / Math.max(1, base.strikerOpt - base.martialStd), 0, 1) * 14);
    else if (ratioBase >= 1.0) offenseScore = round2(56 + clamp((sustainedDpr - base.warlockBase) / Math.max(1, base.martialStd - base.warlockBase), 0, 1) * 16);
    else offenseScore = round2(clamp(ratioBase * 54, 15, 55));

    offenseNotes.push(`续航轮 DPR（vs AC ${centerAc}）：**${round2(sustainedDpr)}**（对比魔能爆 ${base.warlockBase} / 合格菜刀 ${base.martialStd} / 高优输出 ${base.strikerOpt} → ${tierBadge(sustainedDpr, base)}）`);
  } else {
    offenseNotes.push('未提供攻击/伤害循环面板，输出分暂按中性基准（62）估算。');
  }

  if (hasBurst) {
    const rb = evalRoundAtAc(args.burst, centerAc, targetSave);
    burstDpr = rb.totalDpr;
    const burstRatio = sustainedDpr && sustainedDpr > 0 ? round2(burstDpr / sustainedDpr) : null;
    offenseNotes.push(`爆发轮 DPR（vs AC ${centerAc}）：**${round2(burstDpr)}**${burstRatio ? `（爆发/续航倍率 ${burstRatio}×）` : ''}`);
    if (burstDpr >= base.strikerOpt * 1.4) {
      offenseScore = Math.min(100, round2(offenseScore + 6));
    }
    if (sustainedDpr !== null && burstRatio && burstRatio >= 2.2 && sustainedDpr < base.warlockBase) {
      softWarnings.push(`续航/爆发断层明显（爆发 ${round2(burstDpr)} vs 续航 ${round2(sustainedDpr)}），长遭遇或多场战斗后易疲软。`);
    }
  }

  const dmgTypes = Array.isArray(args.damageTypes) ? args.damageTypes.map((x) => String(x).toLowerCase()) : [];
  if (dmgTypes.length > 0 && dmgTypes.every((t) => /毒|火|poison|fire/.test(t))) {
    softWarnings.push(`伤害类型单一且抗性/免疫常见（${args.damageTypes.join('/')}），建议准备备选伤害类型或破抗手段。`);
  }

  // ── 3. 防御与容错评估（AC / HP / 三项关键豁免）──
  const ac = Number.isFinite(Number(args.ac)) ? Number(args.ac) : null;
  const hp = Number.isFinite(Number(args.hp)) ? Number(args.hp) : null;
  const saves = args.saves && typeof args.saves === 'object' ? args.saves : {};
  const hasShieldReaction = args.hasShieldSpell === true || reaUses.some((r) => /护盾|shield|偏斜|deflect|闪避/i.test(r));
  const conSaveAdv = args.conSaveAdv === true;
  const auraBonus = Number.isFinite(Number(args.auraBonus)) ? Number(args.auraBonus) : 0;

  let defenseScore = 62;
  let defParts = 0;
  let defSum = 0;
  const defenseNotes = [];
  const fatalWeaknesses = [];

  if (ac !== null) {
    const effAc = ac + (hasShieldReaction ? 2.5 : 0);
    const stdAc = 15 + Math.floor(level / 4);
    const acScore = clamp(70 + (effAc - stdAc) * 6, 25, 100);
    defSum += acScore;
    defParts += 1;
    defenseNotes.push(`AC：**${ac}**${hasShieldReaction ? `（含反应护盾/减伤等效约 ${round2(effAc)}）` : ''}｜同级参考 ${stdAc}`);
    if (effAc <= stdAc - 3) {
      fatalWeaknesses.push(`AC 明显偏低（${ac} vs 同级参考 ${stdAc}），易被多打怪物集火秒杀。`);
    }
  }

  if (hp !== null) {
    const stdHp = Math.round(level * 7.5 + 4);
    const hpRatio = hp / stdHp;
    const hpScore = clamp(70 + (hpRatio - 1) * 55, 25, 100);
    defSum += hpScore;
    defParts += 1;
    defenseNotes.push(`HP：**${hp}**｜同级参考 ${stdHp}（${round2(hpRatio * 100)}%）`);
    if (hpRatio < 0.75) {
      fatalWeaknesses.push(`HP 池偏薄（${hp} vs 参考 ${stdHp}），扛不住同级高伤范围技或暴击。`);
    }
  }

  const keySaveLabels = [
    { key: 'dex', label: '敏捷', critMsg: '易吃满范围直伤/地形控制' },
    { key: 'con', label: '体质', critMsg: concUses.length > 0 ? '专注极易被打断，且怕毒素/死灵失能' : '怕体质失能/毒素/即死效果' },
    { key: 'wis', label: '感知', critMsg: '极易被魅惑/恐惧/麻痹等硬控一键退场' },
  ];
  const saveSummaries = [];
  let saveScoreAcc = 0;
  let saveCount = 0;
  for (const ks of keySaveLabels) {
    const rawVal = saves[ks.key];
    if (rawVal === undefined || rawVal === null || !Number.isFinite(Number(rawVal))) continue;
    const val = Number(rawVal) + auraBonus;
    const adv = ks.key === 'con' && conSaveAdv;
    const pFail = saveFailProb(val, monsterDc, adv);
    const sScore = clamp(round2((1 - pFail) * 105), 15, 100);
    saveScoreAcc += sScore;
    saveCount += 1;
    saveSummaries.push(`${ks.label} ${val >= 0 ? `+${val}` : val}${adv ? '(优势)' : ''}（对 DC ${monsterDc} 失败率 ${Math.round(pFail * 100)}%）`);
    if (ks.key === 'wis' && level >= 5 && pFail >= 0.65) {
      fatalWeaknesses.push(`感知豁免致命短板（+${val} 对 DC ${monsterDc} 失败率 ${Math.round(pFail * 100)}%）→ ${ks.critMsg}。`);
    }
    if (ks.key === 'con' && concUses.length > 0 && pFail >= 0.45) {
      fatalWeaknesses.push(`核心专注保护不足（体质豁免 +${val}${adv ? '含优势' : '无优势'}，对 DC ${monsterDc} 失败率 ${Math.round(pFail * 100)}%）→ ${ks.critMsg}。`);
    }
  }
  if (saveCount > 0) {
    defSum += saveScoreAcc / saveCount;
    defParts += 1;
    defenseNotes.push(`关键豁免（参考怪物 DC ${monsterDc}${auraBonus ? `，已含灵光 +${auraBonus}` : ''}）：${saveSummaries.join('｜')}`);
  }
  if (defParts > 0) {
    defenseScore = round2(defSum / defParts);
  } else {
    defenseNotes.push('未提供 AC / HP / 豁免面板，防御分暂按中性基准（62）估算。');
  }

  // ── 4. 控场、辅助与先攻评估 ──
  const initBonus = Number.isFinite(Number(args.initiativeBonus)) ? Number(args.initiativeBonus) : null;
  const spellSaveDc = Number.isFinite(Number(args.spellSaveDc)) ? Number(args.spellSaveDc) : null;
  let utilityScore = 50;
  const utilityNotes = [];

  if (initBonus !== null) {
    utilityScore += clamp((initBonus - 2) * 3.5, -10, 22);
    utilityNotes.push(`先攻加值：**${initBonus >= 0 ? `+${initBonus}` : initBonus}**${initBonus >= 6 ? '（抢先手优势显著）' : initBonus <= 0 ? '（先攻偏慢，容易先挨打）' : ''}`);
  }
  if (spellSaveDc !== null) {
    const dcDelta = spellSaveDc - expectedPcDc;
    utilityScore += clamp(dcDelta * 8, -12, 20);
    utilityNotes.push(`法术/能力 DC：**${spellSaveDc}**（同级常规基准 ${expectedPcDc}，${dcDelta >= 0 ? `+${dcDelta}` : dcDelta}）`);
  }
  if (controlTools.length > 0) {
    utilityScore += Math.min(24, controlTools.length * 8);
    utilityNotes.push(`控场手段（${controlTools.length} 项）：${controlTools.join('、')}`);
  }
  if (supportTools.length > 0) {
    utilityScore += Math.min(24, supportTools.length * 8);
    utilityNotes.push(`辅助/团队增益（${supportTools.length} 项）：${supportTools.join('、')}`);
  }
  if (hasPaladin && level >= 6 && auraBonus > 0) {
    utilityScore += Math.min(12, auraBonus * 2);
  }
  utilityScore = clamp(round2(utilityScore), 20, 100);
  if (!utilityNotes.length) {
    utilityNotes.push('未列明先攻、法术 DC 或控场/辅助手段，按默认 50 分估算。');
  }

  // ── 5. 引擎匹配、物品效率与成长协同 ──
  const corpus = [
    name,
    ...classes.map((c) => `${c.name} ${c.subclass}`),
    ...(Array.isArray(args.feats) ? args.feats : []),
    ...(Array.isArray(args.masteries) ? args.masteries : []),
    ...(Array.isArray(args.combos) ? args.combos : []),
    ...items.map((it) => (typeof it === 'string' ? it : `${it?.name || ''} ${it?.effect || ''}`)),
    ...controlTools,
    ...supportTools,
    ...baUses,
    ...concUses,
    ...reaUses,
  ].join(' ').toLowerCase();

  const matchedCombos = COMBO_ENGINES_2024.filter((e) => {
    const tokens = [
      e.id.replace(/_/g, ' '),
      ...e.name.toLowerCase().split(/[（()）\s/+·、-]+/).filter((t) => t.length >= 2),
    ];
    const hitCount = tokens.filter((t) => corpus.includes(t)).length;
    return hitCount >= 2 || (e.id === 'nick_dw_four_hits' && /nick|迅击/.test(corpus) && /双持|dual/.test(corpus))
      || (e.id === 'vex_chain_crit' && /vex|侵扰/.test(corpus))
      || (e.id === 'cme_multihit_cheese' && /次级元素|cme|conjure minor/.test(corpus))
      || (e.id === 'emanation_forced_move' && /灵体卫士|spirit guardians|灵光接力/.test(corpus))
      || (e.id === 'true_strike_gish' && /克敌机先|true strike/.test(corpus));
  });

  // 可选：Gemini Embedding 语义补全 Combo 匹配（未配 Key 时 0ms 跳过）
  if (corpus.trim()) {
    const semCombos = await semanticMatchCards(
      corpus,
      COMBO_ENGINES_2024,
      (c) => `${c.name} ${c.roles.join(' ')} ${c.classes.join(' ')} ${c.trigger} ${c.amplifier} ${c.finisher}`,
      { ...opts, minSim: opts.minSim ?? 0.48, maxHits: 3 },
    );
    const seenIds = new Set(matchedCombos.map((c) => c.id));
    for (const s of semCombos) {
      if (!seenIds.has(s.card.id)) {
        seenIds.add(s.card.id);
        matchedCombos.push(s.card);
      }
    }
  }

  let synergyScore = 66;
  if (matchedCombos.length > 0) synergyScore += Math.min(20, matchedCombos.length * 10);
  if (attunedCount > 0 && attunedCount <= maxAttunement) synergyScore += 6;
  if (overTierItems.length > 0) synergyScore += 6;
  synergyScore -= hardBlockers.length * 10 + softWarnings.length * 3;
  synergyScore = clamp(round2(synergyScore), 20, 100);

  // ── 6. 综合评分与 T0–T3 定档 ──
  let totalScore = round2(
    offenseScore * rw.offense
    + defenseScore * rw.defense
    + utilityScore * rw.utility
    + synergyScore * rw.synergy
  );
  const blockerPenalty = Math.min(20, hardBlockers.length * 7);
  totalScore = clamp(round2(totalScore - blockerPenalty), 10, 100);

  let tier = 'T2（健康可用）';
  let tierReason = '各项指标达标，能稳定胜任同级冒险，存在可优化空间。';
  if ((totalScore >= 88 || (sustainedDpr !== null && sustainedDpr >= base.strikerOpt * 1.25 && totalScore >= 80)) && hardBlockers.length === 0) {
    tier = 'T0（畸形 / 破模级）';
    tierReason = '核心机制或数值显著突破 2024 同级标杆，DM 往往需要针对性调整遭遇。';
  } else if (totalScore >= 74) {
    tier = 'T1（一线优化）';
    tierReason = '核心循环闭环、无致命动作冲突，在主要生态位达到社区一线优化水准。';
  } else if (totalScore < 56) {
    tier = 'T3（偏弱 / 卡手）';
    tierReason = hardBlockers.length > 0
      ? '存在硬性规则/动作经济/同调冲突，实际强度被严重拖累。'
      : '关键维度（输出、防御或控场）明显落后于 2024 同级基准，建议调整引擎或补短板。';
  }

  // ── 组装结构化报告 ──
  const classDesc = classes.length
    ? classes.map((c) => `${c.name}${c.subclass ? `(${c.subclass})` : ''}${c.level ? ` ${c.level}` : ''}`).join(' / ')
    : '未指定职业';

  const lines = [
    `🔍 **D&D 2024 PC 强度体检报告**：${name}`,
    `- **基础画像**：${level} 级（${tierTag(level)}）｜${classDesc}｜评估定位：${rw.label}`,
    `- **同调与装备**：同调 ${attunedCount}/${maxAttunement}${overTierItems.length ? `｜⚠️ **[超配物品]**：${overTierItems.join('；')}` : ''}`,
  ];

  if (homebrewItems.length > 0) {
    lines.push(`- **私设标记 [私设]**：${homebrewItems.map((h) => `${h.name || '未命名私设'}${h.note ? `（${h.note}）` : ''}`).join('；')}`);
  }
  const assumptions = Array.isArray(args.assumptions) ? args.assumptions.filter(Boolean) : [];
  if (assumptions.length > 0) {
    lines.push(`- **补全假设**：${assumptions.join('；')}`);
  }

  lines.push('', '### 1. 规则与动作经济体检');
  if (!hardBlockers.length && !softWarnings.length) {
    lines.push('- ✅ **通过**：同调上限、专注位、附赠动作、反应位与持握均未发现冲突。');
  } else {
    for (const b of hardBlockers) lines.push(`- ❌ **[硬冲突]** ${b}`);
    for (const w of softWarnings) lines.push(`- ⚠️ **[提醒]** ${w}`);
  }

  lines.push(
    '',
    '### 2. 四维评分与数值画像',
    `| 维度 | 权重 | 得分 | 核心结论 |`,
    `|---|---:|---:|---|`,
    `| 输出与爆发 | ${Math.round(rw.offense * 100)}% | **${offenseScore}** | ${sustainedDpr !== null ? `续航 ${round2(sustainedDpr)} DPR` : '未提供面板'}${burstDpr !== null ? ` / 爆发 ${round2(burstDpr)} DPR` : ''} |`,
    `| 生存与容错 | ${Math.round(rw.defense * 100)}% | **${defenseScore}** | ${ac !== null ? `AC ${ac}` : 'AC未知'} / ${hp !== null ? `HP ${hp}` : 'HP未知'} / ${saveCount ? `已核 ${saveCount} 项关键豁免` : '豁免未知'} |`,
    `| 控场与辅助 | ${Math.round(rw.utility * 100)}% | **${utilityScore}** | 控场 ${controlTools.length} 项 / 辅助 ${supportTools.length} 项${initBonus !== null ? ` / 先攻 ${initBonus >= 0 ? `+${initBonus}` : initBonus}` : ''} |`,
    `| 引擎与物品协同 | ${Math.round(rw.synergy * 100)}% | **${synergyScore}** | 命中 ${matchedCombos.length} 个 2024 引擎 / 硬冲突 ${hardBlockers.length} 项 |`,
    '',
    ...offenseNotes.map((s) => `- ${s}`),
    ...defenseNotes.map((s) => `- ${s}`),
    ...utilityNotes.map((s) => `- ${s}`),
  );

  if (matchedCombos.length > 0) {
    lines.push(`- **命中的 2024 核心引擎**：${matchedCombos.map((c) => `「${c.name}」(${c.tier})`).join('、')}`);
  }

  for (const hb of homebrewItems) {
    if (hb.perHitDice || hb.flatBonus) {
      lines.push('', `> **[私设] ${hb.name || '未命名物品'} 高频压测**：`, ...runHomebrewStressLines(hb));
    }
  }

  lines.push('', '### 3. 致命短板与反制场景');
  if (fatalWeaknesses.length > 0) {
    for (const fw of fatalWeaknesses) lines.push(`- 🎯 ${fw}`);
  } else {
    lines.push('- 未检测到明显数值短板（如缺少豁免/AC/HP 数据，建议补全后再复测）。');
  }
  if (matchedSkeletons.length > 0) {
    lines.push(`- **职业固有短板提醒**：${matchedSkeletons.map((s) => `${s.name}：${s.weaknesses}`).join('；')}`);
  }

  lines.push(
    '',
    '### 4. 综合评级结论',
    `- **综合分：${totalScore} / 100**${blockerPenalty ? `（含硬冲突扣分 -${blockerPenalty}）` : ''} → **${tier}**`,
    `- **定档原因**：${tierReason}`,
  );

  if (matchedSkeletons.length > 0) {
    lines.push(
      '',
      '### 5. 定向补强优先级（2024 生态位参考）',
      ...matchedSkeletons.map((s) => `- **${s.name}**：${s.nichePriorities.join(' ＞ ')}`),
    );
  }

  return lines.join('\n');
}
