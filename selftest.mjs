/**
 * dsh-dnd-workbench 分发包自检。
 *   node selftest.mjs
 * 不联网、不写文件；只读包内 data/ 和 notes/。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));

const { DND_TOOLS, callDndTool } = await import('./core/tool-specs.mjs');
const { notesSearch, notesStats } = await import('./core/notes-engine.mjs');
const { auditPcBuild2024, queryBuildGuide2024 } = await import('./core/build-engine.mjs');
const { getEmbeddingConfig, setRuntimeEmbeddingConfig } = await import('./core/embed-client.mjs');
const { ensureDataFile } = await import('./core/ensure-data.mjs');
ensureDataFile(path.join(HERE, 'data', 'rules.sqlite'));
const { hybridSearchV3 } = await import('./core/v3-hybrid.mjs');

console.log('1) 工具注册与入口加载');
assert.equal(DND_TOOLS.length, 17, '应有 17 个工具');
for (const t of DND_TOOLS) {
  assert.equal(t.inputSchema.type, 'object');
  assert.equal(t.inputSchema.additionalProperties, false);
}
const pluginEntry = await import('./lib/index.js');
assert.equal(typeof pluginEntry.apply, 'function', 'lib/index.js 应导出 apply');
console.log('   ✓ 17 个工具，schema 正常，lib/index.js 可独立加载：' + DND_TOOLS.map((t) => t.name).join(', '));

console.log('2) 规则库 / 数据文件');
for (const f of ['rules.sqlite', 'entries-all.jsonl', 'tags.jsonl', 'embedded-creatures.jsonl']) {
  assert(fs.existsSync(path.join(HERE, 'data', f)), `缺 data/${f}`);
}
console.log('   ✓ data/ 四个数据文件都在');
for (const f of ['sealdice/dnd-workbench.js', 'sealdice/bridge/server.mjs', 'sealdice/selftest.mjs']) {
  assert(fs.existsSync(path.join(HERE, f)), `缺 ${f}`);
}
console.log('   ✓ sealdice/ 海豹接入文件都在（完整链路：node sealdice/selftest.mjs）');

console.log('3) 经验笔记库');
const st = notesStats();
assert(st.count >= 374, `笔记应不少于 374 篇，实际 ${st.count}`);
console.log(`   ✓ ${st.count} 篇 / ${st.bytes} 字节 — ${st.dir}`);

console.log('4) Gemini Embedding 配置注入、语义召回与无 Key 自动退化');
// 运行时配置注入与清空（对应 DSH 插件配置页）
setRuntimeEmbeddingConfig({ apiKey: 'test-key-only', baseUrl: 'https://example.invalid/v1', proxyUrl: '' });
const injectedCfg = getEmbeddingConfig();
assert.equal(injectedCfg.enabled, true, '注入 apiKey 后应启用');
assert.equal(injectedCfg.baseUrl, 'https://example.invalid/v1/embeddings', '自定义网关应自动补齐 /embeddings');
setRuntimeEmbeddingConfig({});
const clearedCfg = getEmbeddingConfig({ apiKey: '' });
assert.equal(clearedCfg.enabled, false, '清空 apiKey 后应退化为禁用');

// 规则库：有/无 Embedding 两种情况
const rSearch = await callDndTool('dnd_search', { query: '火球术', limit: 3 });
assert(rSearch.includes('火球术'), 'dnd_search 没命中火球术');
console.log('   ✓ 正常查书命中：' + String(rSearch).split('\n')[0]);
const rNoKey = await hybridSearchV3('火球术', { apiKey: '', limit: 3 });
assert.equal(rNoKey.mode, 'local-only', '无 embedding 时应是 local-only');
assert(rNoKey.hits.length > 0, '无 embedding 时也应有命中（FTS 两轨）');
console.log(`   ✓ 规则检索无 Key 退化：mode=${rNoKey.mode}，命中 ${rNoKey.hits.length} 条 → ${rNoKey.hits[0].titleCn}`);

// 笔记库：无 Key 自动 local-only + Mock Embedding 触发 hybrid 语义召回
const rNotesNoKey = await notesSearch({ query: '跳跃 距离', limit: 2 }, { apiKey: '' });
assert(rNotesNoKey.includes('local-only') && rNotesNoKey.includes('规则-2024跳跃.md'), '笔记无 Key 退化失败');
const mockNotesEmbed = async (texts) => texts.map((t) => {
  if (t.includes('模拟语义查询') || t.includes('跳跃')) return [1, 0, 0, 0];
  return [0, 1, 0, 0];
});
const rNotesHybrid = await notesSearch({ query: '模拟语义查询', limit: 3 }, { embedFn: mockNotesEmbed, maxEmbedPerCall: 30, minSim: 0.5 });
assert(rNotesHybrid.includes('hybrid'), '笔记 Mock 语义检索应命中 hybrid 模式');

// 构筑图谱与 PC 体检：Mock Embedding 语义召回 Combo / Niche + 无 Key 退化
const mockBuildEmbed = async (texts) => texts.map((t) => {
  if (t.includes('测试语义双持') || /Nick|迅击/.test(t)) return [1, 0, 0, 0];
  if (t.includes('测试语义专注') || /专注/.test(t)) return [0, 1, 0, 0];
  return [0, 0, 1, 0];
});
const rComboSem = await queryBuildGuide2024({ mode: 'combo', query: '测试语义双持' }, { embedFn: mockBuildEmbed, minSim: 0.5 });
assert(rComboSem.includes('含语义召回') && /Nick|迅击/.test(rComboSem), 'combo 语义召回失败');
const rNicheSem = await queryBuildGuide2024({ mode: 'niche', query: '测试语义专注' }, { embedFn: mockBuildEmbed, minSim: 0.5 });
assert(rNicheSem.includes('含语义召回') && rNicheSem.includes('专注'), 'niche 语义召回失败');
const rAuditSem = await auditPcBuild2024(
  { name: '测试语义双持游侠', level: 5, classes: [{ name: '游侠', level: 5 }] },
  { embedFn: mockBuildEmbed, minSim: 0.5 },
);
assert(rAuditSem.includes('命中的 2024 核心引擎'), 'PC 体检语义补全 Combo 失败');
console.log('   ✓ 笔记库 + Combo/Niche 图谱 + PC 体检：Mock 语义召回 & 无 Key 退化全部通过');

console.log('5) 其它工具 smoke');
const rGet = await callDndTool('dnd_get_entry', { title: '火球术' });
assert(rGet.includes('火球'), 'dnd_get_entry 没取到火球术');
const rNotes = await callDndTool('dnd_notes_search', { query: '跳跃 距离', limit: 2 });
assert(rNotes.includes('规则-2024跳跃.md'), 'dnd_notes_search 没命中跳跃笔记');
console.log('   ✓ dnd_get_entry、dnd_notes_search OK');

// 内置精确概率引擎（纯 JS，不依赖 Python / icepool）
const rProb = await callDndTool('dnd_prob_eval', { expr: 'keep_high(d6, 4, 3)', target: 15 });
assert(rProb.includes('内置引擎') && rProb.includes('12.2446') && rProb.includes('23.15%') && rProb.includes('P(X >= 15)'), 'dnd_prob_eval keep_high 结果异常：' + rProb.slice(0, 160));
const rProbReroll = await callDndTool('dnd_prob_eval', { expr: '2 @ d6.reroll({1, 2}, depth=1) + 4' });
assert(rProbReroll.includes('内置引擎') && rProbReroll.includes('期望均值'), 'dnd_prob_eval reroll 示例异常：' + rProbReroll.slice(0, 160));
const rProbCmp = await callDndTool('dnd_prob_eval', { exprA: 'adv(5)', exprB: 'd20' });
assert(rProbCmp.includes('84.5%') && rProbCmp.includes('2.81%') && rProbCmp.includes('12.69%'), 'dnd_prob_eval 对比模式异常：' + rProbCmp.slice(0, 160));
let probErrMsg = '';
try { await callDndTool('dnd_prob_eval', { expr: 'Pool(d6)' }); } catch (e) { probErrMsg = String(e && e.message ? e.message : e); }
assert(probErrMsg.includes('内置概率引擎') && probErrMsg.includes('不支持'), 'dnd_prob_eval 对不支持语法未给出明确报错：' + probErrMsg.slice(0, 160));
console.log('   ✓ dnd_prob_eval 内置引擎：keep_high(4d6取高3) / 重掷 / 对比 / 明确报错 OK（无需 icepool）');

// 内置 .bqs（用户通道状态机）：搜 → 编号打开 → 类别
const rBqs1 = await callDndTool('dnd_bqs', { arg: '动作', sessionKey: 'selftest-root' });
assert(rBqs1.includes('动作') && /^\s*1\./m.test(rBqs1), 'dnd_bqs 搜索没出编号列表：' + rBqs1.slice(0, 120));
const rBqs2 = await callDndTool('dnd_bqs', { arg: '1', sessionKey: 'selftest-root' });
assert(rBqs2.includes('动作'), 'dnd_bqs 1 没打开第 1 条');
const rBqs3 = await callDndTool('dnd_bqs', { arg: '类别', sessionKey: 'selftest-root' });
assert(rBqs3.includes('可搜的类别'), 'dnd_bqs 类别 没返回类别');
console.log('   ✓ dnd_bqs 交互：搜「动作」→ 1 打开 → 类别  OK');

// 内置 .bqs agent 通道（批量 + filter）
const rBqsBatch = await callDndTool('dnd_bqs_batch', { terms: ['火球术', '巨武器战斗'], bodies: 1 });
assert(rBqsBatch.includes('火球术') && rBqsBatch.includes('巨武器战斗'), 'dnd_bqs_batch 批量没命中');
const rBqsFilter = await callDndTool('dnd_bqs_batch', { filter: { kind: '怪物', crMin: 1, crMax: 1, max: 3 } });
assert(rBqsFilter.includes('半食人魔'), 'dnd_bqs_batch filter 没命中');

// 回归校验：DPR 命中率、分数 CR、fullTop=0、构筑评估、PC 体检
const rDpr = await callDndTool('dnd_dpr_and_dice', { mode: 'dpr', attackBonus: 5, targetAc: 15, damageDice: '1d8+3' });
assert(rDpr.includes('| 15 | 55% |'), 'DPR 命中率计算回归失败：' + rDpr);
const rCrFrac = await callDndTool('dnd_filter', { kind: '怪物', crMin: '1/2', crMax: '1/2', max: 3 });
assert(rCrFrac.includes('CR 1/2'), 'dnd_filter 分数 CR 回归失败：' + rCrFrac);
const rFull0 = await callDndTool('dnd_search', { query: '火球术', limit: 2, fullTop: 0 });
assert(rFull0.includes('摘要:'), 'dnd_search fullTop=0 回归失败');
const rGuide = await callDndTool('dnd_build_guide', { mode: 'class', query: '战士' });
assert(rGuide.includes('战士') && rGuide.includes('行动经济'), 'dnd_build_guide 职业骨架查询失败');
const rBuild = await callDndTool('dnd_build_eval', {
  name: '5级双持Nick测试',
  level: 5,
  attacks: [
    { name: '短剑Vex', count: 2, attackBonus: 7, damageDice: '1d6+4', mastery: 'vex' },
    { name: '弯刀Nick+双持客', count: 2, attackBonus: 7, damageDice: '1d6+4', mastery: 'nick' },
  ],
  homebrewStressTest: { perHitDice: '1d6' },
});
assert(rBuild.includes('构筑综合评估') && rBuild.includes('私设高频滥用压力测试'), 'dnd_build_eval 评估失败');
const rAudit = await callDndTool('dnd_pc_audit', {
  name: '8级奥法骑士双持体检',
  level: 8,
  classes: [{ name: '战士', subclass: '奥法骑士', level: 8 }],
  ac: 18,
  hp: 76,
  hasShieldSpell: true,
  saves: { dex: 3, con: 7, wis: 0 },
  conSaveAdv: true,
  initiativeBonus: 3,
  feats: ['双持客', '战地施法者'],
  masteries: ['Vex', 'Nick'],
  items: [
    { name: '霜灼短剑', rarity: '珍稀', attunement: true },
    { name: '私设雷鸣弯刀', rarity: '珍稀', attunement: true, homebrew: true, perHitDice: '1d6' },
  ],
  sustained: {
    attacks: [
      { name: '短剑Vex', count: 2, attackBonus: 8, damageDice: '1d6+5', mastery: 'vex' },
      { name: '弯刀Nick+双持客', count: 2, attackBonus: 8, damageDice: '1d6+5', mastery: 'nick' },
    ],
  },
  burst: {
    attacks: [
      { name: '动作如潮短剑Vex', count: 4, attackBonus: 8, damageDice: '1d6+5', mastery: 'vex' },
      { name: '弯刀Nick+双持客', count: 2, attackBonus: 8, damageDice: '1d6+5', mastery: 'nick' },
    ],
  },
  usesBonusAction: ['双持客追击'],
  usesConcentration: ['剑刃防护'],
});
assert(rAudit.includes('PC 强度体检报告') && rAudit.includes('感知豁免致命短板') && rAudit.includes('私设高频滥用压力测试') && /T[0-3]/.test(rAudit), 'dnd_pc_audit 体检失败：' + rAudit.slice(0, 240));
console.log('   ✓ dnd_bqs_batch + DPR 55% + 分数 CR + fullTop=0 + dnd_build_guide/eval + dnd_pc_audit  OK');

console.log('6) 绝对路径扫描');
const bad = [];
(function walk(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name === '.git') continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { walk(p); continue; }
    if (!/\.(mjs|js|json|jsonl|md|yml|py)$/i.test(e.name)) continue;
    if (e.name === 'rules.sqlite' || e.name === 'HANDOFF.md') continue;
    const t = fs.readFileSync(p, 'utf8');
    const re = /(?<![A-Za-z0-9])[A-Za-z]:[\\/]/g;
    if (re.test(t)) bad.push(path.relative(HERE, p));
  }
})(HERE);
assert.deepEqual(bad, [], '包内有绝对路径：' + bad.join(', '));
console.log('   ✓ 未发现盘符绝对路径');

console.log('\n✅ dsh-dnd-workbench 分发包自检全通过');
