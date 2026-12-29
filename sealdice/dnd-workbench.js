// ==UserScript==
// @name         dnd-workbench · D&D 2024 自动查书
// @author       dnd-workbench
// @version      1.5.0
// @description  D&D 2024 查书（v3 混合检索）+ 结构化筛选 + 经验笔记库。配合本包 sealdice/bridge/server.mjs 使用；另装 aiplugin4 后可自动注册 17 个工具给 LLM 调用。
// @timestamp    1765900000
// @license      MIT
// @sealVersion  1.4.1
// ==/UserScript==

/*
 * 海豹骰（SealDice）JS 扩展 —— dnd-workbench 查书
 * ============================================================================
 * 海豹的 JS 运行在 goja 里，读不了 SQLite / 文件（没有 Node 的 fs、node:sqlite），
 * 所以本扩展不自己带数据，而是用全局 fetch() 调同包的「海豹查书桥」：
 *     node sealdice/bridge/server.mjs        （默认 http://127.0.0.1:8787）
 * 桥那边直接复用 core/（同一份 rules.sqlite、同一套 v3-hybrid、同一份 notes/library）。
 *
 * 安装：海豹 WebUI → 扩展功能 → JS 扩展 → 上传插件 → 选这个 dnd-workbench.js → 重载 JS
 *       若没自动启用：.ext dnd-workbench on
 * 指令：
 *   .dnd查 火球术                       查书（v3 三轨，无 embedding 时自动 local-only）
 *   .dnd读 火球术    /  .dnd读 id=01_核心规则2024/玩家手册2024/00180   读完整原文
 *   .dnd筛 kind=怪物 habitat=沼泽 crMin=1 crMax=6 max=10   结构化筛选
 *   .dnd笔记 专注 召唤                   搜 375 篇经验笔记库
 *   .dnd状态                             查书桥状态
 *   .dndwb                               指令帮助
 *   别名：.dnd查书 / .dnd搜 → 同 .dnd查
 * 配置（WebUI → JS 扩展 → dnd-workbench → 设置）：bridgeUrl，默认 http://127.0.0.1:8787
 */

(function () {
  if (seal.ext.find('dnd-workbench')) return;

  var ext = seal.ext.new('dnd-workbench', 'dnd-workbench', '1.5.0');
  var DEFAULT_BRIDGE = 'http://127.0.0.1:8787';

  // 读取 WebUI 里配置的桥地址；旧版海豹没有配置 API 时静默回退默认。
  function baseUrl() {
    var raw = DEFAULT_BRIDGE;
    try {
      if (seal.ext.getStringConfig) {
        var v = seal.ext.getStringConfig(ext, 'bridgeUrl');
        if (v) raw = String(v);
      }
    } catch (e) { /* ignore */ }
    return String(raw).replace(/\/+$/, '');
  }

  function errMsg(err) {
    if (!err) return '未知错误';
    if (err.message) return String(err.message);
    return String(err);
  }

  // GET 桥上的文本接口（fetch + Promise；goja 支持 fetch，见海豹手册「网络请求」）。
  function fetchGet(path) {
    var url = baseUrl() + path;
    return fetch(url).then(function (resp) {
      return resp.text().then(function (text) {
        if (!resp.ok) {
          var e = new Error(text || ('HTTP ' + resp.status));
          e.httpStatus = resp.status;
          throw e;
        }
        return text;
      });
    });
  }

  // 海豹指令的 solve 是同步返回的；fetch 是异步的 —— 收到结果后再 replyToSender（官方例子同款）。
  function replyAsync(ctx, msg, path) {
    fetchGet(path).then(function (text) {
      seal.replyToSender(ctx, msg, text);
    }).catch(function (err) {
      if (err && err.httpStatus) { seal.replyToSender(ctx, msg, errMsg(err)); return; }
      seal.replyToSender(ctx, msg,
        '❌ 连不上 dnd-workbench 查书桥：' + errMsg(err) + '\n' +
        '请确认桥在运行：node sealdice/bridge/server.mjs（默认 ' + DEFAULT_BRIDGE + '）。\n' +
        '如果改了端口，请在 WebUI → 扩展功能 → JS 扩展 → dnd-workbench 的设置里改 bridgeUrl。');
    });
    return seal.ext.newCmdExecuteResult(true);
  }

  function helpResult() {
    var ret = seal.ext.newCmdExecuteResult(true);
    ret.showHelp = true;
    return ret;
  }

  var HELP_TEXT = [
    '📖 dnd-workbench · D&D 2024 自动查书',
    '',
    '★ 内置 .bqs 交互查书（推荐，只搜标题）',
    '  .bqs <关键词>              搜条目 → 编号列表',
    '  .bqs <序号>                打开这一条（.bqs 1）',
    '  .bqs 页 <N>                翻到第 N 页',
    '  .bqs 全文 [关键词|段号]    看整页正文（再 .bqs 全文 2 看第 2 段）',
    '  .bqs 类别                  看能搜什么',
    '  .bqs                       看当前位置',
    '  （.不全书 同 .bqs；列表出来后直接打 1 也能打开）',
    '',
    '★ v3 三轨混合检索',
    '  .dnd查 <关键词>  /  .dnd查书 / .dnd搜',
    '  .dnd读 <标题或 id>         读完整原文',
    '  .dnd筛 key=value …         结构化筛选（例：.dnd筛 kind=怪物 habitat=沼泽 crMin=1 crMax=6 max=10）',
    '  .dnd笔记 <关键词>          搜 375 篇经验笔记',
    '  .dnd状态 / .dndwb          桥状态（含 LLM 接入状态）/ 本帮助',
    '',
    '★ LLM 查书专家（可选，需另装开源插件 aiplugin4）',
    '  在 aiplugin4 的「模型配置」里填好 OpenAI 兼容网关 + 密钥后，本插件会自动把 17 个 dnd_* 工具注册给它；',
    '  骰娘就能自己查笔记 / 查书 / 筛怪 / 算 DPR / 做角色卡体检。',
    '  .dndai                     查看或重试 LLM 工具接入状态',
    '',
    '查书桥先在本机跑起来：node sealdice/bridge/server.mjs（Node ≥ 22.5）',
    '桥地址可在「扩展功能 → JS 扩展 → dnd-workbench 设置」里改 bridgeUrl。',
  ].join('\n');

  // 会话 key：群聊用 groupId，私聊用 player.userId —— 每个群/私聊各自一套 .bqs 状态。
  function sessionKey(ctx, msg) {
    if (ctx && ctx.isPrivate) {
      var puid = (ctx.player && ctx.player.userId) || (msg && msg.sender && msg.sender.userId) || 'unknown';
      return 'private:' + puid;
    }
    var gid = (ctx && ctx.group && ctx.group.groupId) || (msg && msg.groupId) || 'unknown';
    return 'group:' + gid;
  }

  // ── aiplugin4 接入：把 17 个内置工具暴露给海豹骰里的 LLM ───────────────
  // aiplugin4（github.com/error2913/aiplugin4）负责接 OpenAI 兼容网关/密钥与对话循环；
  // 这里只做适配：检测到 globalThis.aiplugin4 后，从查书桥 /tools 拉 schema，
  // 用 api.registerTool 注册；模型调用时 solve 经 POST /call 走本插件的 17 个工具。
  var AI_GUIDE_TEXT = [
    '【D&D 2024 查书专家 · 工具使用规则（dnd-workbench）】',
    '用户问 D&D 规则/怪物/法术/专长/物品/构筑时，不要凭记忆回答，必须先调用本插件的 dnd_* 工具。',
    '★ 怎么调：aiplugin4 默认原生函数调用只直接暴露 list_tools / search_tools / call_tool 三个元工具。先 search_tools({name:"dnd_search"}) 看参数说明（或 search_tools({query:"dnd_"}) 列出全部 17 个），再用 call_tool({name:"dnd_search", arguments:{query:"火球术"}}) 执行。若界面能直接列出 dnd_* 函数，则直接调用。',
    '1) 先 dnd_notes_search 搜经验笔记（2~3 个关键词，命中就 dnd_notes_read 读全文；笔记有结论+明文/出处可采信，要引用原句或笔记没有原文时再查书补核）。没有命中再查书：准确名称用 dnd_bqs_batch 批量拿正文，自然语言/不确定用 dnd_search，读全文用 dnd_get_entry，不知道字段用 dnd_facets。',
    '2) 列清单（有哪些/所有/有几只）用 dnd_filter 缩小候选集（它最多展示 max≤100 条、默认 30；无栖息地时最多扫描 600 条，返回的命中数可能只是截断后的数量——超过时要明说只列了前 N 条，并按类别/CR/书名继续收窄，不要声称已列全，更不要靠猜名字）。',
    '3) 只信 2024 书库与工具回执，绝不用 2014 旧记忆或第三方内容补答案；查不到先换 2~3 种说法（中文近义词/英文原名/核心短词），仍没有就直说「书库没有这条」，不许编造书名、页码、数值。规则题先查术语汇编（dnd_search 结果里来源含《玩家手册2024》…术语汇编的那条）；回答按四件套 + 出处：结论 / 明文原句（专有名词用书里译名）/ 推算（拼出来的要标明「书里没直接写，我拿 X 推测」）/ 上桌后果；出处直接抄工具回执里的《书名》p.路径 与 id，别自己改写。',
    '4) 自己查到的原文用户看不见：纯查数据时把原文/数据完整写进回复，然后停；不要用「我去查一下」当回答，说了要查就同一轮真的查。',
    '5) 查明白了用 dnd_notes_write 写回 notes/library/ 的 Markdown 笔记（按主题分文件，一题一篇；只记自己核对过的「结论 + 为什么 + 出处」，不要整段抄查询结果）。',
    '6) 记错了就改原文：先用 dnd_notes_read 读全文，再用 dnd_notes_write（append:false）覆盖整篇修正（整文件替换，需带上要保留的全部内容）；不要在文末追加「更正」。公开认过错后必须同轮或下一轮改笔记；拿不准的不要写进共享库当定论。',
  ].join('\n');

  var AI_STATE = { trying: false, registered: false, promptRegistered: false, tools: 0, total: 0, lastError: '', timer: null, retries: 0, tryStartedAt: 0 };

  function aiApi() {
    try {
      return (typeof globalThis !== 'undefined' && globalThis.aiplugin4) ? globalThis.aiplugin4 : null;
    } catch (e) { return null; }
  }

  function makeAiSolver(toolName) {
    return async function (ctx, msg, session, args) {
      var a = (args && typeof args === 'object') ? args : {};
      // 对话状态类工具：按群/私聊隔离——强制覆盖，模型自己传的 sessionKey 不算数
      if (toolName === 'dnd_bqs' || toolName === 'dnd_bqs_batch') {
        a.sessionKey = 'ai:' + sessionKey(ctx, msg);
      }
      try {
        var resp = await fetch(baseUrl() + '/call', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: toolName, args: a }),
        });
        var text = await resp.text();
        if (!resp.ok) {
          // 桥收到了请求，是工具参数/执行错误：原样交给模型，别误导成桥没启动
          return text || ('❌ 工具调用失败：HTTP ' + resp.status);
        }
        return text;
      } catch (err) {
        return '❌ 连不上 dnd-workbench 查书桥（' + errMsg(err) + '）。请确认本机已运行 node sealdice/bridge/server.mjs，或检查 bridgeUrl 设置。';
      }
    };
  }

  function aiRegisterFromBridge(api, defs) {
    var okCount = 0;
    for (var i = 0; i < defs.length; i++) {
      var d = defs[i];
      if (!d || !d.name || !d.inputSchema) continue;
      try {
        var ok = api.registerTool({
          type: 'function',
          function: { name: d.name, description: d.description || d.name, parameters: d.inputSchema },
        }, { solve: makeAiSolver(d.name) });
        if (ok) okCount++;
      } catch (e) { /* 单个工具失败不影响其它 */ }
    }
    if (api.registerPromptSection && !AI_STATE.promptRegistered) {
      try {
        var pOk = api.registerPromptSection({
          name: 'ext:dnd-workbench:guide',
          order: 10001,
          channel: 'system',
          maxChars: 1600,
          build: function () { return AI_GUIDE_TEXT; },
        });
        if (pOk) AI_STATE.promptRegistered = true;
      } catch (e2) { /* 提示词段注册失败不致命 */ }
    }
    return okCount;
  }

  function ensureAiTools() {
    if (AI_STATE.registered) return;
    if (AI_STATE.trying) {
      // 海豹 goja 没有 AbortController；若一次 fetch 永不 settle，trying 会卡死。
      // 超过 15 秒没结果就视为陈旧，允许重新发一次。
      if (Date.now() - AI_STATE.tryStartedAt < 15000) return;
      AI_STATE.trying = false;
    }
    var api = aiApi();
    if (!api || typeof api.registerTool !== 'function') return;
    AI_STATE.trying = true;
    AI_STATE.tryStartedAt = Date.now();
    fetchGet('/tools').then(function (text) {
      var defs = JSON.parse(text);
      if (!Array.isArray(defs)) throw new Error('/tools 返回的不是数组');
      var n = aiRegisterFromBridge(api, defs);
      AI_STATE.trying = false;
      AI_STATE.tryStartedAt = 0;
      AI_STATE.tools = n;
      AI_STATE.total = defs.length;
      if (n > 0) {
        AI_STATE.registered = true;
        AI_STATE.lastError = '';
      } else {
        AI_STATE.lastError = 'registerTool 全部返回 false（aiplugin4 版本过旧？）';
      }
    }).catch(function (err) {
      AI_STATE.trying = false;
      AI_STATE.tryStartedAt = 0;
      AI_STATE.lastError = errMsg(err);
    });
  }

  function aiScheduleRetry() {
    if (AI_STATE.registered || AI_STATE.timer) return;
    if (typeof setTimeout !== 'function') return;
    if (AI_STATE.retries >= 300) return; // 约 10 分钟；之后靠 .dnd状态 / 任意消息 / .dndai 重试
    AI_STATE.timer = setTimeout(function () {
      AI_STATE.timer = null;
      AI_STATE.retries++;
      ensureAiTools();
      aiScheduleRetry();
    }, 2000);
  }

  function aiStatusText() {
    var api = aiApi();
    if (!api) return 'LLM 接入（aiplugin4）：未检测到。装了 aiplugin4.js 后本插件会自动把 17 个 dnd_* 工具注册给它';
    if (AI_STATE.registered) return 'LLM 接入（aiplugin4 v' + (api.version || '?') + '）：已注册 ' + AI_STATE.tools + '/' + AI_STATE.total + ' 个 dnd_* 工具（在 aiplugin4 模型配置里填好网关+密钥即可对话调用）';
    return 'LLM 接入（aiplugin4）：已检测到，但工具尚未注册（' + (AI_STATE.lastError || '正在尝试…') + '；可用 .dndai 重试）';
  }

  // ── .dndwb  帮助 ────────────────────────────────────────────────────────
  var cmdHelp = seal.ext.newCmdItemInfo();
  cmdHelp.name = 'dndwb';
  cmdHelp.help = 'dnd-workbench 帮助：D&D 2024 查书 + 经验笔记库';
  cmdHelp.solve = function (ctx, msg) {
    seal.replyToSender(ctx, msg, HELP_TEXT);
    return seal.ext.newCmdExecuteResult(true);
  };

  // ── .dnd查 / .dnd查书 / .dnd搜  查书 ────────────────────────────────────
  var cmdSearch = seal.ext.newCmdItemInfo();
  cmdSearch.name = 'dnd查';
  cmdSearch.help = '查 D&D 2024 规则书：.dnd查 <关键词>（例：.dnd查 火球术、.dnd查 巨武器战斗）';
  cmdSearch.solve = function (ctx, msg, cmdArgs) {
    var raw = String(cmdArgs.getRestArgsFrom(1) || '').trim();
    if (!raw || raw === 'help') return helpResult();
    return replyAsync(ctx, msg, '/search?q=' + encodeURIComponent(raw) + '&limit=5&fullTop=1');
  };

  // ── .dnd读  读完整条目 ──────────────────────────────────────────────────
  var cmdRead = seal.ext.newCmdItemInfo();
  cmdRead.name = 'dnd读';
  cmdRead.help = '读完整原文：.dnd读 <标题> 或 .dnd读 id=<条目id>';
  cmdRead.solve = function (ctx, msg, cmdArgs) {
    var raw = String(cmdArgs.getRestArgsFrom(1) || '').trim();
    if (!raw || raw === 'help') return helpResult();
    var path;
    if (raw.indexOf('id=') === 0) path = '/entry?id=' + encodeURIComponent(raw.slice(3).trim());
    else if (raw.indexOf('title=') === 0) path = '/entry?title=' + encodeURIComponent(raw.slice(6).trim());
    else path = '/entry?q=' + encodeURIComponent(raw);
    return replyAsync(ctx, msg, path);
  };

  // ── .dnd筛  结构化筛选（key=value 形式） ───────────────────────────────
  var cmdFilter = seal.ext.newCmdItemInfo();
  cmdFilter.name = 'dnd筛';
  cmdFilter.help = '结构化筛选：.dnd筛 kind=怪物 habitat=沼泽 crMin=1 crMax=6 max=10（key=value，kind 必填；可用键见 .dndwb）';
  cmdFilter.solve = function (ctx, msg, cmdArgs) {
    var raw = String(cmdArgs.getRestArgsFrom(1) || '').trim();
    if (!raw || raw === 'help') return helpResult();
    var parts = raw.split(/\s+/);
    var pairs = [];
    var bad = [];
    var hasMax = false;
    for (var i = 0; i < parts.length; i++) {
      var t = parts[i];
      var eq = t.indexOf('=');
      if (eq <= 0) { bad.push(t); continue; }
      var k = t.slice(0, eq);
      var v = t.slice(eq + 1);
      if (v !== '') {
        if (k === 'max') hasMax = true;
        pairs.push(encodeURIComponent(k) + '=' + encodeURIComponent(v));
      }
    }
    if (bad.length) {
      seal.replyToSender(ctx, msg, '⚠️ 这些参数不是 key=value 形式：' + bad.join(' ') + '\n例：.dnd筛 kind=怪物 habitat=沼泽 crMin=1 crMax=6');
      return seal.ext.newCmdExecuteResult(true);
    }
    var path = '/filter?' + pairs.join('&');
    if (!hasMax) path += '&max=10';
    return replyAsync(ctx, msg, path);
  };

  // ── .dnd笔记  搜经验笔记库 ─────────────────────────────────────────────
  var cmdNotes = seal.ext.newCmdItemInfo();
  cmdNotes.name = 'dnd笔记';
  cmdNotes.help = '搜经验笔记库（375 篇）：.dnd笔记 <关键词>（例：.dnd笔记 专注 召唤）';
  cmdNotes.solve = function (ctx, msg, cmdArgs) {
    var raw = String(cmdArgs.getRestArgsFrom(1) || '').trim();
    if (!raw || raw === 'help') return helpResult();
    return replyAsync(ctx, msg, '/notes?q=' + encodeURIComponent(raw) + '&limit=5');
  };

  // ── .bqs / .不全书  内置交互查书（带会话状态） ─────────────────────────
  var cmdBqs = seal.ext.newCmdItemInfo();
  cmdBqs.name = 'bqs';
  cmdBqs.help = '内置交互查书：.bqs <关键词> → .bqs <序号> 打开 → .bqs 页 N 翻页 / .bqs 全文 看整页正文 / .bqs 类别 / .bqs 看当前位置';
  cmdBqs.solve = function (ctx, msg, cmdArgs) {
    var raw = String(cmdArgs.getRestArgsFrom(1) || '').trim();
    var sk = sessionKey(ctx, msg);
    return replyAsync(ctx, msg, '/bqs?arg=' + encodeURIComponent(raw) + '&session=' + encodeURIComponent(sk) + '&audience=user');
  };

  // ── .dnd状态  桥健康 + LLM 接入状态 ─────────────────────────────────────
  var cmdStatus = seal.ext.newCmdItemInfo();
  cmdStatus.name = 'dnd状态';
  cmdStatus.help = '查看查书桥状态（版本 / 17 个工具 / 笔记篇数 / LLM 接入状态）';
  cmdStatus.solve = function (ctx, msg) {
    ensureAiTools();
    fetchGet('/health').then(function (text) {
      seal.replyToSender(ctx, msg, text + '\n\n' + aiStatusText());
    }).catch(function (err) {
      seal.replyToSender(ctx, msg,
        '❌ 连不上 dnd-workbench 查书桥：' + errMsg(err) + '\n' +
        '请确认桥在运行：node sealdice/bridge/server.mjs（默认 ' + DEFAULT_BRIDGE + '）。\n' +
        '如果改了端口，请在 WebUI → 扩展功能 → JS 扩展 → dnd-workbench 的设置里改 bridgeUrl。\n\n' + aiStatusText());
    });
    return seal.ext.newCmdExecuteResult(true);
  };

  // ── .dndai  LLM 工具注册状态 / 手动重试 ────────────────────────────────
  var cmdAi = seal.ext.newCmdItemInfo();
  cmdAi.name = 'dndai';
  cmdAi.help = '查看或重试 aiplugin4 LLM 工具接入：.dndai（装了 aiplugin4.js 后本插件会自动注册 17 个 dnd_* 工具）';
  cmdAi.solve = function (ctx, msg, cmdArgs) {
    var sub = String(cmdArgs.getArgN(1) || '').trim();
    AI_STATE.retries = 0;
    if (sub === '重试' || sub === 'retry') {
      // 强制复位：即使上一次 fetch 悬着，也重新发起注册并重启轮询
      AI_STATE.trying = false;
      AI_STATE.tryStartedAt = 0;
      AI_STATE.registered = false;
      AI_STATE.promptRegistered = false;
      if (AI_STATE.timer) { try { clearTimeout(AI_STATE.timer); } catch (e) {} AI_STATE.timer = null; }
    }
    ensureAiTools();
    aiScheduleRetry();
    setTimeout(function () { seal.replyToSender(ctx, msg, aiStatusText()); }, 800);
    return seal.ext.newCmdExecuteResult(true);
  };

  // ── .aipl  独立群聊 / AI-PL 入口（3层人设 + 脑口分离 + 静默守卫 + 多群隔离）──
  var cmdAipl = seal.ext.newCmdItemInfo();
  cmdAipl.name = 'aipl';
  cmdAipl.help = '独立群聊 / AI-PL 入口：.aipl <消息> | .aipl 重置 | .aipl 战术 <内容>';
  cmdAipl.solve = function (ctx, msg, cmdArgs) {
    var raw = String(cmdArgs.getRestArgsFrom(1) || '').trim();
    if (!raw) { seal.replyToSender(ctx, msg, '用法：.aipl <消息> | .aipl 重置 | .aipl 战术 <战术卡>'); return seal.ext.newCmdExecuteResult(true); }
    var gid = ctx.isPrivate ? '' : String((ctx.group && ctx.group.groupId) || '');
    var uid = String((ctx.player && ctx.player.userId) || '');
    var sname = String((ctx.player && ctx.player.name) || '');
    var postAipl = function (ep, payload) {
      return fetch(baseUrl() + ep, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) }).then(function (r) { return r.json(); });
    };
    if (raw === '重置') {
      postAipl('/aipl/reset', { groupId: gid, userId: uid }).then(function (r) { seal.replyToSender(ctx, msg, '🧹 已清空 AI-PL 记忆（作用域：' + (r.clearedScope || 'global') + '）'); }).catch(function (e) { seal.replyToSender(ctx, msg, '❌ ' + errMsg(e)); });
      return seal.ext.newCmdExecuteResult(true);
    }
    if (raw.indexOf('战术') === 0) {
      var card = raw.slice(2).trim();
      postAipl('/aipl/tactics', { groupId: gid, userId: uid, card: card }).then(function (r) {
        var list = r.tacticsCards || [];
        seal.replyToSender(ctx, msg, card ? ('📋 已记录战术卡（共 ' + list.length + ' 条）') : ('📋 当前战术卡：\n' + (list.join('\n') || '（空）')));
      }).catch(function (e) { seal.replyToSender(ctx, msg, '❌ ' + errMsg(e)); });
      return seal.ext.newCmdExecuteResult(true);
    }
    postAipl('/aipl/chat', { message: raw, groupId: gid, userId: uid, senderName: sname }).then(function (r) {
      if (r && r.silenced) return;
      seal.replyToSender(ctx, msg, (r && (r.mouth || r.error)) || '（无回复）');
    }).catch(function (e) { seal.replyToSender(ctx, msg, '❌ AI-PL 失败：' + errMsg(e)); });
    return seal.ext.newCmdExecuteResult(true);
  };

  // 注册指令到扩展
  ext.cmdMap['aipl'] = cmdAipl;
  ext.cmdMap['dndwb'] = cmdHelp;
  ext.cmdMap['dnd查'] = cmdSearch;
  ext.cmdMap['dnd查书'] = cmdSearch;
  ext.cmdMap['dnd搜'] = cmdSearch;
  ext.cmdMap['dnd读'] = cmdRead;
  ext.cmdMap['dnd筛'] = cmdFilter;
  ext.cmdMap['dnd笔记'] = cmdNotes;
  ext.cmdMap['dnd状态'] = cmdStatus;
  ext.cmdMap['dndai'] = cmdAi;
  ext.cmdMap['bqs'] = cmdBqs;
  ext.cmdMap['不全书'] = cmdBqs;

  // 注册扩展（必须在注册配置项之前）
  seal.ext.register(ext);

  // 可选的桥地址配置（WebUI → 扩展功能 → JS 扩展 → dnd-workbench 设置）
  try {
    if (seal.ext.registerStringConfig) {
      seal.ext.registerStringConfig(ext, 'bridgeUrl', DEFAULT_BRIDGE,
        'dnd-workbench 海豹查书桥地址（先在插件根目录运行 node sealdice/bridge/server.mjs）', 'dnd-workbench');
    }
  } catch (e2) { /* 旧版海豹不支持配置项时忽略 */ }

  // 「.bqs 火球术 → 直接打 1」的裸数字体验：只有这个会话有活列表时桥才
  // 返回 handled:true（否则不抢答）。不是数字的消息一律不发起请求。
  ext.onNotCommandReceived = function (ctx, msg) {
    ensureAiTools();
    var t = String((msg && msg.message) || '').trim();
    if (!/^[1-9][0-9]?$/.test(t)) return;
    var sk = sessionKey(ctx, msg);
    var url = baseUrl() + '/bqs/bare?arg=' + encodeURIComponent(t) + '&session=' + encodeURIComponent(sk);
    fetch(url).then(function (resp) { return resp.json(); }).then(function (res) {
      if (res && res.handled && res.text) seal.replyToSender(ctx, msg, String(res.text));
    }).catch(function () { /* 桥不在时不抢答裸数字 */ });
  };

  // 启动时若 aiplugin4 已经加载就立即注册工具；否则每 2 秒重试一次（桥/aiplugin4 晚就绪都能接上）
  ensureAiTools();
  aiScheduleRetry();
})();
