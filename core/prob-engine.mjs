/**
 * dnd_prob_eval —— 内置精确概率分布引擎（纯 JS，零外部依赖）
 * ---------------------------------------------------------------------------
 * 以前这里会 spawn Python 调 Icepool（pip install icepool）。
 * 自 v1.5.0 起改为内置纯 JS 引擎（core/dice-prob.mjs）：
 *   - 不依赖 Python / Icepool / 子进程，随 Node 主程序直接运行；
 *   - 概率用 BigInt 整数权重精确表示，不做蒙特卡洛采样；
 *   - 支持常用 Icepool 风格表达式（dN、keep_high/low、adv/dis/elven_acc、@、
 *     .reroll(depth=)、.explode()、.count()、.clip()、.if_else()、比较/条件）。
 * 不支持的冷门 Icepool 特性（Pool、Deck、切片等）会给出明确错误。
 */
import { evaluateProbability } from './dice-prob.mjs';

function pct(v) {
  return `${Math.round(v * 10000) / 100}%`;
}

/**
 * 传入 {expr, target} 或 {exprA, exprB}，返回格式化好的中文文本（供 dnd_prob_eval 工具使用）。
 */
export async function evalIcepoolProbability(args = {}) {
  let res;
  try {
    res = evaluateProbability(args);
  } catch (e) {
    throw new Error('内置概率引擎计算失败：' + (e && e.message ? e.message : String(e)));
  }
  if (res.mode === 'compare') {
    return [
      `🎲 **精确概率对比（内置引擎）**：\`${args.exprA}\` vs \`${args.exprB}\``,
      `- **P(A > B) = ${pct(res.pAgtB)}** ｜ **P(A == B) = ${pct(res.pAeqB)}** ｜ **P(A < B) = ${pct(res.pAltB)}**`,
      `- 方案 A：均值 **${res.a.mean}**（标准差 ${res.a.std}，区间 ${res.a.min}~${res.a.max}，中位数 P50=${res.a.quantiles.p50}）`,
      `- 方案 B：均值 **${res.b.mean}**（标准差 ${res.b.std}，区间 ${res.b.min}~${res.b.max}，中位数 P50=${res.b.quantiles.p50}）`,
    ].join('\n');
  }
  const s = res.summary;
  const lines = [
    `🎲 **精确概率分布（内置引擎）**：\`${args.expr}\``,
    `- 期望均值：**${s.mean}** ｜ 标准差：${s.std} ｜ 范围：**${s.min} ~ ${s.max}**`,
    `- 分位数：P10=${s.quantiles.p10} · P25=${s.quantiles.p25} · **P50(中位)=${s.quantiles.p50}** · P75=${s.quantiles.p75} · P90=${s.quantiles.p90}`,
  ];
  if (s.probAtLeastTarget !== undefined) {
    lines.push(`- 达标概率 **P(X >= ${args.target}) = ${pct(s.probAtLeastTarget)}**`);
  }
  lines.push(
    '',
    `分布详情（共 ${s.outcomeCount} 种结果${s.truncated ? '，按概率降序展示 Top 25' : ''}）：`,
    ...s.distribution.map((d) => `  - ${d.value}: ${pct(d.prob)}`),
  );
  return lines.join('\n');
}
