/**
 * dnd-workbench 独立群聊 / AI-PL 托管运行时
 * 集成：3 层可移植人设模板（默认开）、脑口分离（默认开）、静默守卫 + 滚动消息合并（默认开，全项可自定义）、
 * 多群隔离（默认关），内置先查 507 篇笔记再查书的 17 个 dnd_* 工具，并可按需通过 FVTT_BRIDGE_URL 联动 fvtt-bridge。
 */
import { loadUnifiedConfig } from './env-config.mjs';
import { buildPortableSystemPrompt, splitBrainAndMouth, createScopedStore } from './persona-runtime.mjs';
import { evaluateSilentGate } from './silent-gate.mjs';

export function createDndAiplRuntime({ rootDir, dndTools, callDndTool, envOverride = null, fetchImpl = fetch } = {}) {
  const config = loadUnifiedConfig({ envMap: envOverride || process.env });
  const scopedStore = createScopedStore({ multiGroupIsolation: config.multiGroupIsolation.enabled });
  const fvttBridgeUrl = String((envOverride || process.env).FVTT_BRIDGE_URL || '').trim().replace(/\/+$/, '');

  async function fetchOptionalFvttTools() {
    if (!fvttBridgeUrl) return [];
    try {
      const r = await fetchImpl(`${fvttBridgeUrl}/tools`, { signal: AbortSignal.timeout(2500) });
      if (!r.ok) return [];
      const data = await r.json();
      return Array.isArray(data.tools) ? data.tools : [];
    } catch {
      return [];
    }
  }

  async function executeTool(name, args) {
    if (String(name).startsWith('fvtt_bot_') && fvttBridgeUrl) {
      const r = await fetchImpl(`${fvttBridgeUrl}/call`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, arguments: args || {} }),
        signal: AbortSignal.timeout(15000),
      });
      return await r.text();
    }
    const out = await callDndTool(name, args || {});
    return typeof out === 'string' ? out : JSON.stringify(out);
  }
  async function runChat({ message, groupId = '', userId = '', senderName = '', isDirectMention = false, bypassGate = false }) {
    const llmCfg = config.llm.dnd.apiKey ? config.llm.dnd : config.llm.shared;
    if (!llmCfg.apiBase || !llmCfg.apiKey) return { ok: false, error: '尚未在 .env 配置 LLM_API_BASE / LLM_API_KEY。' };
    if (config.silentGate.enabled && !bypassGate) {
      const gate = await evaluateSilentGate({ message, addressed: isDirectMention, enabled: config.silentGate.enabled, alwaysPassKeywords: config.silentGate.alwaysPassKeywords, prompt: config.silentGate.prompt, promptFile: config.silentGate.promptFile, llmConfig: config.silentGate.llm, fetchImpl });
      if (!gate.pass) return { ok: true, silenced: true, gate, scopeKey: scopedStore.scopeKeyOf({ groupId, userId }), mouth: '' };
    }
    const scopeKey = scopedStore.scopeKeyOf({ groupId, userId });
    const state = scopedStore.getScope({ groupId, userId });
    const systemPrompt = buildPortableSystemPrompt({ personaEnabled: config.persona.enabled, brainMouthSplitEnabled: config.brainMouthSplit.enabled, personaName: config.persona.name, personaStyle: config.persona.style, personaFile: config.persona.file,
      tacticsCards: state.tacticsCards,
      extraPrompt: '查规则优先调 dnd_notes_search 检索 507 篇笔记，未命中再查全书；算账用 dnd_math / dnd_prob。' + (fvttBridgeUrl ? '\n已联动 fvtt-bridge：可调用 fvtt_bot_* 工具。' : ''),
    });
    state.history.push({ role: 'user', content: senderName ? `[${senderName}] ${message}` : String(message) });
    if (state.history.length > 24) state.history = state.history.slice(-24);
    const tools = [...dndTools, ...(await fetchOptionalFvttTools())].map((t) => ({
      type: 'function',
      function: { name: t.name, description: t.description, parameters: t.inputSchema || { type: 'object', properties: {} } },
    }));
    const messages = [{ role: 'system', content: systemPrompt }, ...state.history];
    const executedTools = [];
    let finalRaw = '';
    for (let round = 0; round < 5; round++) {
      const resp = await fetchImpl(`${llmCfg.apiBase.replace(/\/+$/, '')}/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${llmCfg.apiKey}` },
        body: JSON.stringify({ model: llmCfg.model, messages, tools, tool_choice: 'auto', temperature: 0.6 }),
      });
      if (!resp.ok) return { ok: false, error: `LLM HTTP ${resp.status}` };
      const choice = (await resp.json())?.choices?.[0]?.message;
      if (!choice) return { ok: false, error: 'LLM 未返回有效消息' };
      const tcs = Array.isArray(choice.tool_calls) ? choice.tool_calls : [];
      if (!tcs.length) { finalRaw = String(choice.content || ''); break; }
      messages.push({ role: 'assistant', content: choice.content || '', tool_calls: tcs });
      for (const tc of tcs) {
        const fn = tc?.function?.name;
        let args = {}; try { args = tc?.function?.arguments ? JSON.parse(tc.function.arguments) : {}; } catch {}
        let out; try { out = await executeTool(fn, args); } catch (e) { out = JSON.stringify({ ok: false, error: e?.message || String(e) }); }
        executedTools.push({ name: fn, args });
        messages.push({ role: 'tool', tool_call_id: tc.id, content: String(out).slice(0, 6000) });
      }
    }
    const split = splitBrainAndMouth(finalRaw, { enabled: config.brainMouthSplit.enabled });
    state.history.push({ role: 'assistant', content: split.mouth || finalRaw });
    return { ok: true, silenced: false, scopeKey, mouth: split.mouth, thought: split.thought, executedTools };
  }
  return {
    config, scopedStore, fvttBridgeUrl, runChat,
    evaluateGate: (opts) => evaluateSilentGate({ ...opts, enabled: config.silentGate.enabled, alwaysPassKeywords: config.silentGate.alwaysPassKeywords, prompt: config.silentGate.prompt, promptFile: config.silentGate.promptFile, llmConfig: config.silentGate.llm, fetchImpl }),
    reset: ({ groupId = '', userId = '' } = {}) => { const key = scopedStore.scopeKeyOf({ groupId, userId }); scopedStore.clearScope({ groupId, userId }); return { ok: true, clearedScope: key }; },
    tactics: ({ groupId = '', userId = '', card = '' } = {}) => {
      const key = scopedStore.scopeKeyOf({ groupId, userId });
      const st = scopedStore.getScope({ groupId, userId });
      if (String(card || '').trim()) { st.tacticsCards.push(String(card).trim()); if (st.tacticsCards.length > 20) st.tacticsCards = st.tacticsCards.slice(-20); }
      return { ok: true, scopeKey: key, tacticsCards: st.tacticsCards };
    },
  };
}
