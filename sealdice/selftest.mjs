/**
 * 海豹骰接入自检：启动桥（临时端口 18787）→ 在 vm 里 mock 海豹 JS 运行时 → 跑全部指令。
 *   node sealdice/selftest.mjs
 * 注：这是模拟海豹 Goja 运行时的 API 形状（seal.ext.* / fetch / replyToSender），
 *     不依赖真实海豹进程，不需要联网。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PORT = 18787;
const BASE = `http://127.0.0.1:${PORT}`;

const child = spawn(process.execPath, [path.join(HERE, 'bridge', 'server.mjs')], {
  cwd: path.join(HERE, '..'),
  env: { ...process.env, DND_BRIDGE_PORT: String(PORT) },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let log = '';
child.stdout.on('data', (d) => { log += d; });
child.stderr.on('data', (d) => { log += d; });

let ok = false;
try {
  // 等桥起来
  for (let i = 0; i < 100; i++) {
    try { const r = await fetch(BASE + '/health'); if (r.ok) { ok = true; break; } } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 100));
  }
  assert(ok, '查书桥没起来：\n' + log);
  console.log('1) ✓ 桥已启动：' + BASE);

  // ── mock 海豹 JS 运行时 ──
  let registered = null;
  const config = {};
  const replies = [];
  const seal = {
    ext: {
      find: (n) => (registered && registered.name === n ? registered : null),
      new: (name, author, version) => ({ name, author, version, cmdMap: {} }),
      register: (ext) => { registered = ext; },
      newCmdItemInfo: () => ({ name: '', help: '', solve: null }),
      newCmdExecuteResult: (ok) => ({ ok }),
      registerStringConfig: (ext, key, def, desc, group) => { config[key] = def; },
      getStringConfig: (ext, key) => config[key],
    },
    replyToSender: (ctx, msg, text) => { replies.push(String(text)); },
  };
  // mock aiplugin4（外部 LLM 插件）的对外 API：registerTool / registerPromptSection
  const aiTools = new Map();
  const aiSections = [];
  const aiplugin4 = {
    version: '4.31.0-mock',
    registerTool: (info, options) => {
      const n = info && info.function && info.function.name;
      if (!n || !options || typeof options.solve !== 'function') return false;
      aiTools.set(n, { info, options });
      return true;
    },
    registerPromptSection: (section) => { aiSections.push(section); return true; },
  };
  const ctxObj = { seal, fetch, console, setTimeout, clearTimeout, encodeURIComponent, Promise, aiplugin4 };
  vm.createContext(ctxObj);
  vm.runInContext(fs.readFileSync(path.join(HERE, 'dnd-workbench.js'), 'utf8'), ctxObj);
  // 让 mock 的 WebUI 配置指向本次自检的临时端口（默认 8787 可能被别人占用/没在跑）。
  config.bridgeUrl = BASE;

  assert.equal(registered && registered.name, 'dnd-workbench');
  const cmdNames = ['dndwb', 'dnd查', 'dnd查书', 'dnd搜', 'dnd读', 'dnd筛', 'dnd笔记', 'dnd状态', 'dndai', 'bqs', '不全书'];
  for (const n of cmdNames) assert(registered.cmdMap[n], '缺少指令 ' + n);
  console.log('2) ✓ 注册 ' + Object.keys(registered.cmdMap).length + ' 个指令名：' + Object.keys(registered.cmdMap).join(', '));

  function mkArgs(raw) {
    const parts = raw.trim().split(/\s+/).filter(Boolean);
    return { getRestArgsFrom: (n) => parts.slice(n - 1).join(' '), getArgN: (n) => parts[n - 1] ?? '', args: parts };
  }
  function mkCtx(gid) { return { isPrivate: false, group: { groupId: gid }, player: { userId: 'u1' } }; }
  async function call(name, raw, ctx) {
    replies.length = 0;
    registered.cmdMap[name].solve(ctx || mkCtx('sd-default'), { message: raw, sender: { userId: 'u1' } }, mkArgs(raw));
    const t0 = Date.now();
    while (!replies.length && Date.now() - t0 < 8000) await new Promise((r) => setTimeout(r, 25));
    assert(replies.length, `.${name} ${raw} 没有回复（超时）`);
    return replies[0];
  }
  // 裸数字走 onNotCommandReceived；没活列表时桥返回 handled:false → 不该有回复
  async function callBare(text, ctx) {
    replies.length = 0;
    registered.onNotCommandReceived(ctx, { message: text, sender: { userId: 'u1' } });
    const t0 = Date.now();
    while (!replies.length && Date.now() - t0 < 1500) await new Promise((r) => setTimeout(r, 25));
    return replies.length ? replies[0] : null;
  }

  const help = await call('dndwb', '');
  assert(help.includes('.dnd查'), '帮助里没列 .dnd查');
  const s = await call('dnd查', '火球术');
  assert(s.includes('火球术') && s.includes('模式='), 'dnd查 结果异常：' + s.slice(0, 120));
  console.log('3) ✓ .dnd查 火球术：' + s.split('\n')[0]);
  const s2 = await call('dnd查书', '巨武器战斗');
  assert(s2.includes('巨武器战斗'), 'dnd查书 没命中巨武器战斗');
  const s3 = await call('dnd搜', '火球术');
  assert(s3.includes('火球术'), 'dnd搜 没命中');
  console.log('4) ✓ .dnd查书 / .dnd搜 别名 OK');

  const e = await call('dnd读', '火球术');
  assert(e.includes('Fireball') && e.includes('3环'), 'dnd读 没读到条目');
  const e2 = await call('dnd读', 'id=01_核心规则2024/玩家手册2024/00180');
  assert(e2.includes('Fireball'), 'dnd读 id=... 没读到');
  console.log('5) ✓ .dnd读（标题 / id=）OK');

  const f = await call('dnd筛', 'kind=怪物 habitat=沼泽 crMin=1 crMax=6 max=3');
  assert(f.includes('半食人魔'), 'dnd筛 没命中沼泽怪物');
  console.log('6) ✓ .dnd筛 kind=怪物 habitat=沼泽 crMin=1 crMax=6 → 半食人魔…');

  const nt = await call('dnd笔记', '专注 召唤');
  assert(nt.includes('规则-异界誓缚'), 'dnd笔记 没命中笔记');
  console.log('7) ✓ .dnd笔记 专注 召唤 → 命中经验笔记');

  // 内置 .bqs 交互查书（状态按群隔离）
  const cP = mkCtx('sd-selftest-group');
  const cFire = await call('bqs', '火球术', cP);
  assert(cFire.includes('火球术'), '.bqs 火球术 没命中：' + cFire.slice(0, 100));
  const cList = await call('bqs', '动作', cP);
  assert(/^\s*1\./m.test(cList) && cList.includes('动作'), '.bqs 动作 没出编号列表：' + cList.slice(0, 120));
  const cBare = await callBare('1', cP);
  assert(cBare && cBare.includes('动作'), '.bqs 后裸数字 1 没打开动作：' + String(cBare).slice(0, 120));
  const cFull = await call('bqs', '全文', cP);
  assert(cFull.includes('整页正文'), '.bqs 全文 没出整页正文：' + cFull.slice(0, 80));
  const cCat = await call('bqs', '类别', cP);
  assert(cCat.includes('可搜的类别'), '.bqs 类别 没出类别');
  const cAlias = await call('不全书', '火球术', cP);
  assert(cAlias.includes('火球术'), '.不全书 别名没命中');
  console.log('8) ✓ .bqs 交互查书（搜→裸数字 1 打开→全文→类别）+ .不全书 别名 OK');

  // 无活列表的会话：裸数字不该被抢答
  const cNo = await callBare('1', mkCtx('sd-other-group'));
  assert(cNo === null, '没活列表的会话不该被裸数字抢答：' + String(cNo).slice(0, 80));
  console.log('9) ✓ 无活列表的会话，裸数字不抢答');

  const st = await call('dnd状态', '');
  assert(st.includes('"ok": true') && st.includes('"tools": 17'), 'dnd状态 异常');
  console.log('10) ✓ .dnd状态 → ' + st.split('\n').slice(0, 6).join(' ').replace(/\s+/g, ' ').slice(0, 130));

  // ── aiplugin4 接入：桥 /tools + /call，17 个 dnd_* 工具注册，solve 走桥 ──
  const toolsJson = await (await fetch(BASE + '/tools')).json();
  assert.equal(toolsJson.length, 17, '/tools 应返回 17 个工具');
  assert(toolsJson.every((t) => t.name && t.description && t.inputSchema), '/tools 缺字段');
  const callSearch = await (await fetch(BASE + '/call', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'dnd_search', args: { query: '火球术' } }),
  })).text();
  assert(callSearch.includes('火球术'), '/call dnd_search 异常：' + callSearch.slice(0, 80));
  const badToolResp = await fetch(BASE + '/call', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'no_such_tool', args: {} }) });
  assert.equal(badToolResp.status, 400, '未知工具应返回 400');
  assert((await badToolResp.text()).includes('未知工具'), '未知工具 400 文案异常');
  const badArgsResp = await fetch(BASE + '/call', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'dnd_search', args: 'oops' }) });
  assert.equal(badArgsResp.status, 400, 'args 非对象应返回 400');
  assert((await badArgsResp.text()).includes('args 必须是对象'), 'args 校验文案异常');
  console.log('11) ✓ 桥 /tools（17 个）+ POST /call（dnd_search 火球术）+ 未知工具/非法 args 400 OK');

  // 触发一次 ensure（bridgeUrl 是建好后才指向 BASE 的）
  const aiStat0 = await call('dndai', '');
  assert(aiStat0.includes('aiplugin4'), '.dndai 没显示 aiplugin4 状态：' + aiStat0.slice(0, 80));
  let tWait = Date.now();
  while (aiTools.size < 17 && Date.now() - tWait < 6000) await new Promise((r) => setTimeout(r, 50));
  assert.equal(aiTools.size, 17, '应注册 17 个工具，实际 ' + aiTools.size + '：' + [...aiTools.keys()].join(','));
  assert([...aiTools.keys()].every((n) => n.startsWith('dnd_')), '工具名应以 dnd_ 开头');
  for (const [n, item] of aiTools) {
    assert.equal(item.info.type, 'function');
    assert.equal(item.info.function.name, n);
    assert(item.info.function.description, n + ' 缺 description');
    assert(item.info.function.parameters && item.info.function.parameters.type === 'object', n + ' 缺 parameters');
  }
  assert.equal(aiSections.length, 1, '应注册 1 个提示词段');
  assert.equal(aiSections[0].name, 'ext:dnd-workbench:guide');
  assert.equal(aiSections[0].channel, 'system');
  assert(aiSections[0].order >= 10000 && aiSections[0].order <= 1e9, '提示词段 order 必须 >=10000');
  assert(aiSections[0].maxChars > 0 && aiSections[0].maxChars <= 2000, '提示词段 maxChars 必须 <=2000');
  assert(/^(core|tool|ext):[a-z0-9][a-z0-9:_-]*$/.test(aiSections[0].name), '提示词段名不符合 aiplugin4 正则');
  const guideText = aiSections[0].build();
  assert(typeof guideText === 'string' && guideText.includes('dnd_search'), '提示词段内容异常');
  assert(guideText.includes('call_tool') && guideText.includes('search_tools'), '提示词段必须教模型用 aiplugin4 元工具（search_tools/call_tool）调 dnd_*');
  assert(Array.from(guideText).length <= 1600, '提示词段超过 maxChars=1600');
  console.log('12) ✓ aiplugin4 注册 17 个 dnd_* 工具 + 提示词段 ext:dnd-workbench:guide（含元工具调用指引）');

  const solve = async (name, args, ctx) => await aiTools.get(name).options.solve(ctx || mkCtx('sd-ai-group'), { message: '', sender: { userId: 'u1' } }, {}, args);
  const ai1 = await solve('dnd_search', { query: '火球术', fullTop: 1 });
  assert(ai1.includes('火球术') && ai1.includes('模式='), 'LLM 调 dnd_search 异常：' + ai1.slice(0, 100));
  const ai2 = await solve('dnd_get_entry', { title: '火球术' });
  assert(ai2.includes('Fireball') && ai2.includes('3环'), 'LLM 调 dnd_get_entry 异常：' + ai2.slice(0, 100));
  const ai3 = await solve('dnd_notes_search', { query: '专注 召唤' });
  assert(ai3.includes('规则-异界誓缚'), 'LLM 调 dnd_notes_search 异常：' + ai3.slice(0, 100));
  const ai4 = await solve('dnd_build_guide', { mode: 'class', query: '奇械师' });
  assert(!ai4.startsWith('❌') && ai4.length > 10, 'LLM 调 dnd_build_guide 异常：' + ai4.slice(0, 100));
  const ai5 = await solve('dnd_dpr_and_dice', { mode: 'dpr', attackBonus: 5, targetAc: 15, damageDice: '1d8+3', attacks: 1 });
  assert(ai5.includes('55'), 'LLM 调 dnd_dpr_and_dice 未得到 55% 命中：' + ai5.slice(0, 120));
  const ai6 = await solve('dnd_bqs', { arg: '火球术' }, mkCtx('sd-ai-group'));
  assert(ai6.includes('火球术'), 'LLM 调 dnd_bqs 异常：' + ai6.slice(0, 100));
  // 模型自己塞 sessionKey 也必须被强制覆盖成当前群，不能读别的群的列表
  const ai6b = await solve('dnd_bqs', { arg: '火球术', sessionKey: 'ai:group:attacker' }, mkCtx('sd-ai-group'));
  assert(ai6b.includes('火球术'), 'dnd_bqs 带 sessionKey 调用异常：' + ai6b.slice(0, 100));
  const bareOpen = await (await fetch(BASE + '/bqs?arg=1&session=' + encodeURIComponent('ai:group:sd-ai-group'))).text();
  assert(bareOpen.includes('火球术') && !bareOpen.includes('没有可选的列表'), 'dnd_bqs 的 sessionKey 没有按群隔离注入：' + bareOpen.slice(0, 100));
  const hackedOpen = await (await fetch(BASE + '/bqs?arg=1&session=' + encodeURIComponent('ai:group:attacker'))).text();
  assert(!hackedOpen.includes('火球术'), '模型传入的 sessionKey 没有被覆盖，仍能跨群打开列表：' + hackedOpen.slice(0, 100));
  // 工具参数错误（400）应原样返回给模型，不能伪装成「查书桥不可用」
  const aiBad = await solve('dnd_search', {});
  assert(aiBad.includes('query') && !aiBad.includes('查书桥不可用') && !aiBad.includes('连不上'), '工具 400 被误报成桥不可用：' + aiBad.slice(0, 140));
  console.log('13) ✓ LLM 经 solve 调 dnd_search / dnd_get_entry / dnd_notes_search / dnd_build_guide / dnd_dpr_and_dice / dnd_bqs(群隔离+防伪造) + 400 原样透传 OK');

  // 桥不在 → 友好报错
  config.bridgeUrl = 'http://127.0.0.1:9';
  const bad = await call('dnd状态', '');
  assert(bad.includes('连不上') && bad.includes('server.mjs'), '断桥没有给出友好提示：' + bad.slice(0, 80));
  console.log('14) ✓ 桥不在时提示友好（连不上…请运行 server.mjs）');

  // ── aiplugin4 晚于本插件加载：靠重试自动补注册 ────────────────────────
  {
    let reg2 = null;
    const cfg2 = {};
    const seal2 = {
      ext: {
        find: (n) => (reg2 && reg2.name === n ? reg2 : null),
        new: (name, author, version) => ({ name, author, version, cmdMap: {} }),
        register: (ext) => { reg2 = ext; },
        newCmdItemInfo: () => ({ name: '', help: '', solve: null }),
        newCmdExecuteResult: (ok) => ({ ok }),
        registerStringConfig: (ext, key, def) => { cfg2[key] = def; },
        getStringConfig: (ext, key) => cfg2[key],
      },
      replyToSender: () => {},
    };
    const ctx2 = { seal: seal2, fetch, console, setTimeout, clearTimeout, encodeURIComponent, Promise };
    vm.createContext(ctx2);
    vm.runInContext(fs.readFileSync(path.join(HERE, 'dnd-workbench.js'), 'utf8'), ctx2);
    cfg2.bridgeUrl = BASE;
    assert.equal(typeof ctx2.aiplugin4, 'undefined');
    const late = new Map();
    ctx2.aiplugin4 = {
      version: '4.31.0-mock-late',
      registerTool: (info, options) => { late.set(info.function.name, { info, options }); return true; },
      registerPromptSection: () => true,
    };
    const tLate = Date.now();
    while (late.size < 17 && Date.now() - tLate < 8000) await new Promise((r) => setTimeout(r, 100));
    assert.equal(late.size, 17, 'aiplugin4 晚加载后应重试注册 17 个工具，实际 ' + late.size);
    console.log('15) ✓ aiplugin4 晚于本插件加载 → 2 秒轮询自动补注册 17 个工具');
  }

  console.log('\n✅ 海豹骰接入自检全通过（mock 海豹运行时 + 真实查书桥 + aiplugin4 mock）');
} finally {
  try { child.kill(); } catch { /* ignore */ }
}
