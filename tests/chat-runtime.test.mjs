import test from 'node:test';
import assert from 'node:assert/strict';
import { loadUnifiedConfig } from '../runtime/env-config.mjs';
import { buildPortableSystemPrompt, splitBrainAndMouth, createScopedStore } from '../runtime/persona-runtime.mjs';
import { evaluateSilentGate, createSilentWakeScheduler } from '../runtime/silent-gate.mjs';
import { createDndAiplRuntime } from '../runtime/aipl-chat.mjs';

test('env-config defaults: persona/brain-mouth/silent-gate ON, multi-group OFF', () => {
  const cfg = loadUnifiedConfig({ envMap: {} });
  assert.equal(cfg.persona.enabled, true);
  assert.equal(cfg.brainMouthSplit.enabled, true);
  assert.equal(cfg.silentGate.enabled, true);
  assert.equal(cfg.multiGroupIsolation.enabled, false);
});

test('persona-runtime: 3-layer prompt, brain-mouth split, multi-group isolation', () => {
  const cfg = loadUnifiedConfig({ envMap: { PERSONA_NAME: '测试角色', PERSONA_STYLE: '干脆' } });
  const prompt = buildPortableSystemPrompt({ personaEnabled: cfg.persona.enabled, brainMouthSplitEnabled: cfg.brainMouthSplit.enabled, personaName: cfg.persona.name, personaStyle: cfg.persona.style, tacticsCards: ['先查笔记再查书'] });
  assert.match(prompt, /测试角色/);
  const split = splitBrainAndMouth('<thought>查迅击</thought>迅击不占附赠动作。', { enabled: true });
  assert.equal(split.mouth, '迅击不占附赠动作。');
  assert.equal(createScopedStore({ multiGroupIsolation: false }).scopeKeyOf({ groupId: 'G1' }), 'global');
  assert.notEqual(
    createScopedStore({ multiGroupIsolation: true }).scopeKeyOf({ groupId: 'G1' }),
    createScopedStore({ multiGroupIsolation: true }).scopeKeyOf({ groupId: 'G2' }),
  );
});
test('silent-gate: keyword fast-pass, custom model/prompt, rolling coalescing', async () => {
  const cfg = loadUnifiedConfig({
    envMap: { LLM_API_BASE: 'http://mock/v1', LLM_API_KEY: 'sk-t', SILENT_GATE_MODEL: 'cheap-m', SILENT_GATE_PROMPT: '自定义守卫规则' },
  });
  let seenM = '', seenP = '';
  const mf = async (_u, o) => {
    const b = JSON.parse(o.body); seenM = b.model; seenP = b.messages[0].content;
    return new Response(JSON.stringify({ choices: [{ message: { content: '{"decision":"SILENT","reason":"闲聊"}' } }] }), { status: 200 });
  };
  const pass = await evaluateSilentGate({ message: '轮到你过豁免', enabled: true, alwaysPassKeywords: cfg.silentGate.alwaysPassKeywords, llmConfig: cfg.silentGate.llm, fetchImpl: mf });
  assert.equal(pass.pass, true);
  const block = await evaluateSilentGate({ message: '晚饭吃啥', enabled: true, alwaysPassKeywords: cfg.silentGate.alwaysPassKeywords, prompt: cfg.silentGate.prompt, llmConfig: cfg.silentGate.llm, fetchImpl: mf });
  assert.equal(block.pass, false);
  assert.equal(seenM, 'cheap-m');
  assert.match(seenP, /自定义守卫规则/);
  const batches = [];
  const sc = createSilentWakeScheduler({ delayMs: 20, maxWaitMs: 80, onFire: (arr) => batches.push(arr.length) });
  sc.push('a'); sc.push('b');
  await new Promise((r) => setTimeout(r, 95));
  assert.deepEqual(batches, [2]);
});

test('aipl-chat: notes-first tool loop + brain-mouth split', async () => {
  let n = 0;
  const mf = async () => (++n === 1
    ? new Response(JSON.stringify({ choices: [{ message: { content: '', tool_calls: [{ id: 't1', function: { name: 'dnd_notes_search', arguments: '{"query":"迅击"}' } }] } }] }), { status: 200 })
    : new Response(JSON.stringify({ choices: [{ message: { content: '<thought>命中</thought>迅击并入攻击动作。' } }] }), { status: 200 }));
  const rt = createDndAiplRuntime({
    rootDir: process.cwd(),
    dndTools: [{ name: 'dnd_notes_search', description: 'notes', inputSchema: { type: 'object', properties: {} } }],
    callDndTool: async () => '命中笔记',
    envOverride: { LLM_API_BASE: 'http://mock/v1', LLM_API_KEY: 'sk-t', LLM_MODEL: 'm' },
    fetchImpl: mf,
  });
  const res = await rt.runChat({ message: '查迅击', bypassGate: true });
  assert.equal(res.ok, true);
  assert.equal(res.executedTools[0].name, 'dnd_notes_search');
  assert.equal(res.mouth, '迅击并入攻击动作。');
});
