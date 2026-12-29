#!/usr/bin/env node
/**
 * dnd-workbench -- 海豹骰（SealDice）查书桥 / local HTTP bridge
 * ---------------------------------------------------------------------------
 * 海豹骰的 JS 扩展跑在 goja 里，没有 Node 的 node:sqlite / fs，也读不了我们 168MB 的
 * rules.sqlite。所以这里起一个只监听 127.0.0.1 的小 HTTP 服务，直接复用插件自带的
 * core/（同一个 rules.sqlite、同一个 notes/library、同一套 v3-hybrid 检索）。
 * 海豹那边的 sealdice/dnd-workbench.js 用 fetch() 调这个桥。
 *
 * 启动（在插件根目录）：
 *     node sealdice/bridge/server.mjs
 * 环境变量：
 *     DND_BRIDGE_PORT（默认 8787）    DND_BRIDGE_HOST（默认 127.0.0.1，别改成 0.0.0.0）
 *
 * 所有响应都按 text/plain; charset=utf-8 返回现成的中文结果，海豹扩展直接 replyToSender。
 */
import http from 'node:http';
import { readFileSync } from 'node:fs';
import process from 'node:process';
import { callDndTool, DND_TOOLS } from '../../core/tool-specs.mjs';
import { parseCrValue } from '../../core/rules-engine.mjs';
import { notesStats } from '../../core/notes-engine.mjs';
import { runV2, runV2BareNumber, runV2Batch } from '../../core/v2-command.mjs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { createDndAiplRuntime } from '../../runtime/aipl-chat.mjs';
const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const aiplRuntime = createDndAiplRuntime({ rootDir: ROOT_DIR, dndTools: DND_TOOLS, callDndTool });

/** .bqs agent 通道的跨调用记忆（按 sessionKey 存；进程重启即清空，上限 200 个会话）。 */
const MAX_BQS_MEMORIES = 200;
const bqsMemories = new Map();
function bqsMemoryFor(key) {
  if (bqsMemories.has(key)) {
    const existing = bqsMemories.get(key);
    bqsMemories.delete(key);
    bqsMemories.set(key, existing);
    return existing;
  }
  const created = new Map();
  bqsMemories.set(key, created);
  if (bqsMemories.size > MAX_BQS_MEMORIES) {
    const oldest = bqsMemories.keys().next().value;
    if (oldest !== undefined) bqsMemories.delete(oldest);
  }
  return created;
}

const HOST = process.env.DND_BRIDGE_HOST || '127.0.0.1';
const PORT = Number(process.env.DND_BRIDGE_PORT || process.env.DND_WORKBENCH_BRIDGE_PORT || 8787);
const PKG = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
const VERSION = PKG.version || '0.0.0';
const MAX_BODY = 2 * 1024 * 1024;

function sendText(res, status, text, extra = {}) {
  const body = Buffer.from(String(text ?? ''), 'utf8');
  res.writeHead(status, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
    'X-Dnd-Workbench-Bridge': VERSION,
    ...extra,
  });
  res.end(body);
}
function sendJson(res, status, obj) {
  const body = Buffer.from(JSON.stringify(obj, null, 2), 'utf8');
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
    'X-Dnd-Workbench-Bridge': VERSION,
  });
  res.end(body);
}
function bad(res, msg) { sendText(res, 400, '⚠️ ' + msg); return; }

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []; let size = 0; let tooLarge = false;
    req.on('data', (c) => {
      if (tooLarge) return; // 继续把超限的 body 读掉（不再缓存），避免客户端只收到 ECONNRESET
      size += c.length;
      if (size > MAX_BODY) {
        tooLarge = true; chunks.length = 0;
        const err = new Error('请求体太大（上限 2MB）'); err.statusCode = 413; reject(err); return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      if (tooLarge) return;
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); }
      catch { reject(new Error('请求体不是合法 JSON')); }
    });
    req.on('error', (e) => { if (!tooLarge) reject(e); });
  });
}

const HELP = [
  `dnd-workbench 海豹查书桥 v${VERSION} —— 只接受本机（${HOST}:${PORT}）请求`,
  '',
  'GET /health                  桥状态（插件版本 / 工具数 / 笔记篇数）',
  'GET /search?q=火球术&limit=5&fullTop=1',
  '                              三轨混合检索（v3；没有 Gemini 时自动 local-only 两轨）',
  '                              可选：kind=怪物 / book=玩家手册2024 / fullTop=0..5 / limit=1..20',
  'GET /entry?id=<id> | title=火球术 | q=<id或标题> [&book=...]  读完整条目原文',
  'GET /filter?kind=怪物&habitat=沼泽&crMin=1&crMax=6 结构化筛选（详见 README）',
  'GET /facets[?kind=法术]      分类 / 字段统计',
  'GET /notes?q=专注%20召唤&limit=5                  搜经验笔记库（375 篇）',
  'GET /note?path=规则-2024跳跃.md                  读一篇笔记全文',
  'POST /notes  { "path": "...", "content": "...", "append": true }  写经验笔记',
  '',
  '── 内置 .bqs 查书（带会话状态；海豹的 .bqs 指令走这里）──',
  'GET /bqs?arg=火球术&session=<会话key>&audience=user',
  '                              .bqs 状态机：关键词→编号列表→「1」打开→「页 2」翻页→「全文」看整页→「类别」',
  'GET /bqs?arg=1&session=<会话key>      打开上一屏列出的第 1 条',
  'GET /bqs?arg=页%202&session=...       翻到第 2 页',
  'GET /bqs?arg=全文&session=...         看当前条目的整页正文（分段）',
  'GET /bqs/bare?arg=1&session=...       裸数字入口：没活列表时返回 {handled:false}（海豹不抢答）',
  'POST /bqs/agent   { "terms": ["火球术","巨武器战斗"], "bodies": 3, "maxChars": 12000,',
  '                    "repeat": false, "sessionKey": "..." }       LLM / agent 通道批量查书',
  'POST /bqs/agent   { "filter": { "kind": "怪物", "crMin": 1, "crMax": 6 } }   v2 结构化筛选',
  '',
  '── 通用工具通道（给 LLM / aiplugin4 适配层用；覆盖全部 17 个内置工具）──',
  'GET  /tools                        列出全部内置工具及其 JSON Schema（给 aiplugin4.registerTool 用）',
  'POST /call  { "name": "dnd_search", "args": { "query": "火球术" } }   调用任意一个内置工具（返回文本）',
  '',
  '由 sealdice/dnd-workbench.js 自动调用；也可以你自己 curl 调试。',
].join('\n');

const FILTER_TEXT_KEYS = [
  'kind', 'creatureType', 'size', 'spellLevel', 'spellSchool', 'spellClass', 'spellSave',
  'itemRarity', 'itemAttune', 'itemCategory', 'book', 'bodyContains',
  'habitat', 'tagParent', 'tagChild', 'field', 'value', 'cr',
];
const FILTER_CR_KEYS = ['crMin', 'crMax'];

async function handle(req, res) {
  let u;
  try { u = new URL(req.url, 'http://127.0.0.1'); }
  catch { return bad(res, 'URL 解析失败'); }
  const p = u.searchParams;
  const pathname = u.pathname.replace(/\/+$/, '') || '/';

  if (req.method === 'OPTIONS') { res.writeHead(204, { 'Access-Control-Allow-Origin': '*' }); return res.end(); }

  if (req.method === 'GET' && (pathname === '/' || pathname === '/help')) return sendText(res, 200, HELP);

  if (req.method === 'GET' && pathname === '/health') {
    return sendJson(res, 200, {
      ok: true,
      name: 'dnd-workbench',
      version: VERSION,
      tools: DND_TOOLS.length,
      notes: notesStats().count,
      mode: 'local-only / hybrid（取决于有没有 Gemini Embedding 配置）',
      endpoints: ['/search', '/entry', '/filter', '/facets', '/notes', '/note', 'POST /notes', '/bqs', '/bqs/bare', 'POST /bqs/agent', '/tools', 'POST /call', '/health'],
    });
  }

  // ── 通用工具通道：给 LLM（aiplugin4 适配层）用，覆盖全部 17 个内置工具 ──
  if (req.method === 'GET' && pathname === '/tools') {
    return sendJson(res, 200, DND_TOOLS.map((t) => ({
      name: t.name,
      description: t.description,
      inputSchema: t.inputSchema,
    })));
  }

  if (req.method === 'POST' && (pathname === '/call' || pathname === '/tool')) {
    let body;
    try { body = await readJsonBody(req); } catch (e) { return sendText(res, e.statusCode || 400, '⚠️ ' + e.message); }
    if (!body || typeof body !== 'object' || Array.isArray(body)) return bad(res, 'JSON 请求体必须是对象');
    const name = String(body.name || '').trim();
    let args = {};
    if (body.args !== undefined && body.args !== null) {
      if (typeof body.args !== 'object' || Array.isArray(body.args)) return bad(res, 'args 必须是对象（参数名→值），例如 {"name":"dnd_search","args":{"query":"火球术"}}');
      args = body.args;
    }
    if (!name) return bad(res, '需要 name（工具名）与 args（参数对象）。先 GET /tools 看可用的工具名');
    if (!DND_TOOLS.some((t) => t.name === name)) return bad(res, '未知工具：' + name + '。可用 GET /tools 查看');
    try {
      const out = await callDndTool(name, args);
      return sendText(res, 200, String(out ?? ''));
    } catch (e) {
      return sendText(res, 400, '❌ 工具 ' + name + ' 调用失败：' + (e && e.message ? e.message : e));
    }
  }

  if (req.method === 'GET' && pathname === '/search') {
    const q = String(p.get('q') || '').trim();
    if (!q) return bad(res, '缺少参数 q。用法：/search?q=火球术');
    const args = { query: q };
    if (p.has('limit')) args.limit = Number(p.get('limit'));
    if (p.has('fullTop')) args.fullTop = Number(p.get('fullTop'));
    if (p.get('kind')) args.kind = p.get('kind');
    if (p.get('book')) args.book = p.get('book');
    if (p.get('snippets') === '0') args.includeSnippets = false;
    return sendText(res, 200, await callDndTool('dnd_search', args));
  }

  if (req.method === 'GET' && pathname === '/entry') {
    const args = {};
    if (p.get('id')) args.id = p.get('id');
    if (p.get('title')) args.title = p.get('title');
    if (p.get('book')) args.book = p.get('book');
    if (!args.id && !args.title && p.get('q')) {
      // 海豹扩展只传一个 q：先按 id 试，找不到再按标题试（方便直接粘贴搜索结果里的 id）。
      const raw = String(p.get('q')).trim();
      const byId = await callDndTool('dnd_get_entry', { id: raw });
      if (!byId.startsWith('未找到条目')) return sendText(res, 200, byId);
      return sendText(res, 200, await callDndTool('dnd_get_entry', { title: raw }));
    }
    if (!args.id && !args.title) return bad(res, '需要 id 或 title 或 q。用法：/entry?title=火球术 或 /entry?id=<条目id>');
    return sendText(res, 200, await callDndTool('dnd_get_entry', args));
  }

  if (req.method === 'GET' && pathname === '/filter') {
    const args = {};
    for (const k of FILTER_TEXT_KEYS) if (p.get(k) !== null && p.get(k) !== '') args[k] = p.get(k);
    if (args.spellLevel === '戏法') args.spellLevel = '0';
    for (const k of FILTER_CR_KEYS) {
      const raw = p.get(k);
      if (raw !== null && raw !== '') {
        const parsed = parseCrValue(raw);
        if (parsed === null) return bad(res, `${k} 不是有效的 CR 数值（支持小数或 1/8、1/4、1/2）：${raw}`);
        args[k] = parsed;
      }
    }
    if (p.get('max')) {
      const m = Number(p.get('max'));
      if (!Number.isFinite(m) || m < 1) return bad(res, `max 不是有效的正整数：${p.get('max')}`);
      args.max = m;
    }
    if (!args.kind) return bad(res, '缺少 kind。用法：/filter?kind=怪物&habitat=沼泽&crMin=1&crMax=6');
    return sendText(res, 200, await callDndTool('dnd_filter', args));
  }

  if (req.method === 'GET' && pathname === '/facets') {
    const args = {};
    if (p.get('kind')) args.kind = p.get('kind');
    return sendText(res, 200, await callDndTool('dnd_facets', args));
  }

  if (req.method === 'GET' && pathname === '/notes') {
    const q = String(p.get('q') || '').trim();
    if (!q) return bad(res, '缺少参数 q。用法：/notes?q=专注 召唤');
    const args = { query: q };
    if (p.has('limit')) args.limit = Number(p.get('limit'));
    return sendText(res, 200, await callDndTool('dnd_notes_search', args));
  }

  if (req.method === 'GET' && pathname === '/note') {
    const path = String(p.get('path') || p.get('name') || '').trim();
    if (!path) return bad(res, '缺少参数 path。用法：/note?path=规则-2024跳跃.md');
    return sendText(res, 200, await callDndTool('dnd_notes_read', { path }));
  }

  if (req.method === 'POST' && (pathname === '/notes' || pathname === '/note')) {
    let body;
    try { body = await readJsonBody(req); } catch (e) { return bad(res, e.message); }
    if (!body || !body.path || typeof body.content !== 'string') return bad(res, 'JSON 需要 path 与 content 两个字段');
    const args = { path: String(body.path), content: String(body.content) };
    if (body.append !== undefined) args.append = Boolean(body.append);
    return sendText(res, 200, await callDndTool('dnd_notes_write', args));
  }

  // ── 内置 .bqs 状态机（用户通道；session 隔离） ──────────────────────────
  if (req.method === 'GET' && pathname === '/bqs') {
    const arg = String(p.get('arg') ?? '');
    const sessionKey = String(p.get('session') || p.get('sessionKey') || 'sealdice').trim();
    const audience = p.get('audience') === 'agent' ? 'agent' : 'user';
    return sendText(res, 200, String(runV2({ arg, sessionKey, audience }) ?? ''));
  }

  // 裸数字入口：只有这个会话有活列表时才 handled:true；否则让海豹当普通消息放过去。
  if (req.method === 'GET' && pathname === '/bqs/bare') {
    const arg = String(p.get('arg') ?? '').trim();
    const sessionKey = String(p.get('session') || p.get('sessionKey') || 'sealdice').trim();
    const out = runV2BareNumber(arg, { sessionKey });
    if (out === null) return sendJson(res, 200, { handled: false });
    return sendJson(res, 200, { handled: true, text: String(out) });
  }

  // ── .bqs agent 通道：给 LLM 批量查书 / 筛选（runV2Batch） ───────────────
  if (req.method === 'POST' && (pathname === '/bqs/agent' || pathname === '/bqs/batch')) {
    let body;
    try { body = await readJsonBody(req); } catch (e) { return bad(res, e.message); }
    if (!body || typeof body !== 'object') return bad(res, 'JSON 请求体不能为空');
    if (body.filter && typeof body.filter === 'object' && !Array.isArray(body.filter)) {
      return sendText(res, 200, String(runV2Batch({ filter: body.filter }) ?? ''));
    }
    const terms = Array.isArray(body.terms) ? body.terms.map(String) : [];
    if (typeof body.query === 'string' && body.query.trim()) terms.unshift(body.query);
    if (!terms.length) return bad(res, '需要 terms 数组（条目名），或 filter 对象');
    let memory = null;
    const memKey = String(body.sessionKey || body.memoryKey || '').trim();
    if (memKey) memory = bqsMemoryFor(memKey);
    const out = runV2Batch({
      terms,
      bodies: body.bodies,
      maxChars: body.maxChars,
      repeat: body.repeat === true,
      memory,
    });
    return sendText(res, 200, String(out ?? ''));
  }

  // ── 独立群聊 / AI-PL 托管入口（3 层人设 + 脑口分离 + 静默守卫 + 多群隔离）──
  if (req.method === 'POST' && pathname === '/aipl/gate') {
    let body; try { body = await readJsonBody(req); } catch (e) { return bad(res, e.message); }
    const gate = await aiplRuntime.evaluateGate({ message: String(body?.message || ''), isDirectMention: Boolean(body?.isDirectMention) });
    return sendJson(res, 200, { ok: true, ...gate });
  }
  if (req.method === 'POST' && pathname === '/aipl/chat') {
    let body; try { body = await readJsonBody(req); } catch (e) { return bad(res, e.message); }
    const r = await aiplRuntime.runChat({
      message: String(body?.message || ''), groupId: String(body?.groupId || ''),
      userId: String(body?.userId || ''), senderName: String(body?.senderName || ''),
      isDirectMention: Boolean(body?.isDirectMention), bypassGate: Boolean(body?.bypassGate),
    });
    return sendJson(res, r.ok ? 200 : 400, r);
  }
  if (req.method === 'POST' && pathname === '/aipl/reset') {
    let body; try { body = await readJsonBody(req); } catch { body = {}; }
    return sendJson(res, 200, aiplRuntime.reset({ groupId: String(body?.groupId || ''), userId: String(body?.userId || '') }));
  }
  if (req.method === 'POST' && pathname === '/aipl/tactics') {
    let body; try { body = await readJsonBody(req); } catch { body = {}; }
    return sendJson(res, 200, aiplRuntime.tactics({ groupId: String(body?.groupId || ''), userId: String(body?.userId || ''), card: String(body?.card || '') }));
  }

  return sendText(res, 404, `未知路径 ${pathname}。看 GET /help。`);
}

const server = http.createServer((req, res) => {
  handle(req, res).catch((e) => {
    process.stderr.write(`[bridge] ${req.method} ${req.url} -> ${e && e.stack ? e.stack : e}\n`);
    try { sendText(res, 500, `❌ 查书桥出错：${e && e.message ? e.message : e}`); } catch { /* ignore */ }
  });
});
server.on('error', (e) => {
  if (e.code === 'EADDRINUSE') process.stderr.write(`[bridge] 端口 ${PORT} 已被占用（可能桥已经在运行）。可用 DND_BRIDGE_PORT 换端口。\n`);
  else process.stderr.write(`[bridge] 启动失败：${e && e.stack ? e.stack : e}\n`);
  process.exit(1);
});
server.listen(PORT, HOST, () => {
  process.stdout.write(`[dnd-workbench 海豹查书桥 v${VERSION}] 已启动：http://${HOST}:${PORT}\n`);
  process.stdout.write(`  规则库=${DND_TOOLS.length} 个工具已就绪，笔记=${notesStats().count} 篇；Ctrl+C 退出。\n`);
  if (HOST !== '127.0.0.1' && HOST !== 'localhost' && HOST !== '::1') {
    process.stderr.write(`  ⚠️ 当前监听 ${HOST}（非本机回环）——桥没有口令，别把端口暴露到公网！\n`);
  }
});
