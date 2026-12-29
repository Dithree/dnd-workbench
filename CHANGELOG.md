# Changelog

## v1.5.0 — 2026-12-19

- **`dnd_prob_eval` 改为内置纯 JS 精确概率引擎（零外部依赖）**：
  - 新增 `core/dice-prob.mjs`：BigInt 整数权重精确分布，不采样；支持 `d4/d6/d8/d10/d12/d20/d100/d(n)`、`keep_high/keep_low`、`adv/dis/elven_acc`、`N @ die`、`+ - * / // %`、比较、`and/or/not`、`a if c else b`、`.reroll(outcomes, depth=N|inf)`、`.explode(outcomes?, depth=N)`、`.count(rolls, outcomes)`、`.clip(min,max)`、`.if_else(a,b)`、`.highest(rolls, keep=)`/`.lowest(...)`、`Die([...])`、`coin()` 等常用 Icepool 风格表达式；不支持 `Pool()`/Deck/切片等冷门高级特性（明确报错）。
  - `core/prob-engine.mjs` 不再 spawn Python、不再导入 `prob_worker.py`；删除 `core/prob_worker.py`。**17 个工具全部开箱即用**，不再需要 `pip install icepool` 或设置 `DND_PYTHON_BIN`。
  - 与真实 Icepool 2.1.3 做差分对照：37 个受支持表达式（含 keep_high/keep_low、adv/dis/elven_acc、reroll/explode/count/clip/if_else、比较、对比模式、加权骰 keep）的均值/标准差/分位/分布/对比概率全部一致；并修正了原文档里 `d6.reroll({1,2}, 1)` 这个在 Icepool 2.1.3 中会报错的老示例（现为 `d6.reroll({1,2}, depth=1)`）。
  - 更新 `dnd_prob_eval` 工具描述/示例、README §1/§2/§4/§8/§10、`skill/SKILL.md`、HANDOFF；根自检新增 `dnd_prob_eval` 断言（本机未装 icepool 也能通过）。版本 1.4.1 → 1.5.0。

## v1.4.1 — 2026-12-19

- **补录「工具规范」到模型可见指令（来自多层人设/工具规范的查书与笔记纪律）**：
  - `skill/SKILL.md` 新增《查书与笔记铁律》一节：规则题四件套+出处、术语汇编优先、查不到至少换 2~3 种说法、2014 旧记忆不得充当 2024 明文、纯查数据查完就停且自己查到的原文要交给用户、笔记只记核对过的「结论+为什么+出处」、记错必须用 `append:false` 改原文而不是文末堆更正。
  - `rules/AGENTS.md` 同步追加第 5~8 条；`core/tool-specs.mjs` 的 `dnd_notes_search` 篇数 360→375、`dnd_notes_write` 说明补「改旧笔记先读全文再 append:false 覆盖」；海豹侧 aiplugin4 提示词段同步扩写到 1222 字（<1600 上限）。
  - 修复 DSH 实际加载的全局技能仍是 v1.2.0 旧版的问题（`~/.dsh/skills/dnd-workbench/SKILL.md`，12 工具/360 篇，缺 `.bqs`、构筑、PC 体检）；DSH 插件、DSH 全局 skill、反重力插件的 skill/rules/tool-specs 已统一同步。
- **审查发现的 bug 修复**：
  - aiplugin4 默认开启原生函数调用时只向模型暴露 `list_tools` / `search_tools` / `call_tool` 三个元工具：提示词段改为教模型「先 `search_tools({name:"dnd_search"})` 拿参数，再 `call_tool({name:"dnd_search", arguments:{query:"火球术"}})`」，同时兼容直接暴露 `dnd_*` 的模式。
  - 工具参数错误（HTTP 400）不再被误报成「查书桥不可用 / 连不上查书桥」；`.dnd筛` / `.dnd读` 的 400 文案也原样返回。
  - `dnd_bqs` / `dnd_bqs_batch` 的 `sessionKey` 改为由适配层**强制覆盖**（`ai:group:<gid>` / `ai:private:<uid>`），模型自己传的 key 不能跨群读列表；`trying` 增加 15 秒陈旧自愈；`.dndai 重试` 强制复位并重启轮询；提示词段只注册一次。
  - 桥：`/call` 的 `args` 非对象返回 400；请求体超过 2MB 返回 413 文案而不是直接断开（ECONNRESET）；帮助里的笔记篇数 360→375。
  - `dnd_filter` 达到无栖息地时 600 条扫描上限会如实输出「已扫描到 600 条（达到 600 条扫描上限，可能还有更多）」，不再报成精确命中数；`dnd_get_entry` 子条目超过 20 条时追加「其余 N 条子条目未列出」；两条工具描述同步修正。
  - 规范措辞：澄清「笔记有结论+明文/出处可直接采信；要引用原句/笔记没原文时用查书工具补核」；四件套标题改「四件套 + 出处」，出处按工具回执的《书名》p.路径 + id 原样带上；`dnd_filter` 不再承诺列全。
  - 文档计数：`README.md` 14→17 个工具、13→16 个工具（缺 icepool 时）；HANDOFF 清理 v1.2.0/1.3.3 残留；`notes/manifest.json` 重建为 375 篇 / 实际 bytes（sha256 算法写入 `sha256Method`）；`package.json.files` 补 `mcp_config.json`。
- `sealdice/selftest.mjs` 补强：提示词段契约（名正则 / order≥10000 / maxChars≤2000 / ≤1600 字）、指南含 `search_tools`/`call_tool`、未知工具与非法 args 返回 400、400 不被误报成桥不可用、模型自带 `sessionKey` 被强制覆盖不可跨群。

## v1.4.0 — 2026-12-19

- **海豹骰侧接入 LLM 查书专家（复用开源 aiplugin4，不自己造对话循环）**：
  - 新增 aiplugin4 适配层（`sealdice/dnd-workbench.js`）：检测到 `globalThis.aiplugin4` 后，从查书桥 `GET /tools` 拉取 17 个内置工具的 JSON Schema，经 `aiplugin4.registerTool()` 注册为 function tools；模型调用时 `solve` 走 `POST /call` → `callDndTool()`，与 DSH 侧同一套引擎/数据。
  - 同时注册系统提示词段 `ext:dnd-workbench:guide`（≤1600 字）：要求模型「先查经验笔记 → 再查全书原文 → 数值以工具为准 → 回答给出来源 → 新结论写回笔记」。
  - aiplugin4 / 桥晚于扩展加载时，每 2 秒自动重试（约 10 分钟）；`.dndai [重试]` 手动重试；`.dnd状态` 附带显示 LLM 接入状态（例如「已注册 17/17 个 dnd_* 工具」）。
  - `dnd_bqs` / `dnd_bqs_batch` 的 `sessionKey` 自动按群/私聊注入（`ai:group:*` / `ai:private:*`），避免多群共用默认 key。
  - 不装 aiplugin4 时完全无副作用：原有 `.bqs` / `.dnd查` 等指令保持不变。
- **查书桥新增通用工具通道**：
  - `GET /tools`：返回 17 个 `dnd_*` 工具的 name / description / inputSchema；
  - `POST /call`（body `{"name":"dnd_search","args":{"query":"火球术"}}`）：按工具名调用任意内置工具（含 DPR/遭遇预算/私设平衡/概率/构筑/PC 体检），返回文本。
  - `GET /health` 的 endpoints 同步列出新端点。
- `sealdice/selftest.mjs` 扩展：mock aiplugin4 验证 17 个工具注册、提示词段、`solve` 经桥调用 dnd_search / dnd_get_entry / dnd_notes_search / dnd_build_guide / dnd_dpr_and_dice / dnd_bqs（群隔离）、以及 aiplugin4 晚加载的自动补注册（共 15 项）。
- 文档：`README.md` 新增 §11.3「让海豹骰接入 LLM（可选，基于开源 aiplugin4）」；`sealdice/README.md` 新增对应说明；版本号 1.3.3 → 1.4.0。
- 依赖说明：aiplugin4（MIT）由用户自行下载安装（[error2913/aiplugin4](https://github.com/error2913/aiplugin4)，v4.31.0 起有 `globalThis.aiplugin4.registerTool` / `registerPromptSection` API）；本包不内嵌其代码。


## v1.3.3 — 2026-12-17

- **全链路接入可选 Gemini Embedding 语义检索与无缝退化（共享 `core/embed-client.mjs`）**：
  - 新增零依赖共享客户端 `core/embed-client.mjs`：支持 `setRuntimeEmbeddingConfig`、环境变量（`DND_GEMINI_API_KEY` / `DND_GEMINI_BASE_URL` / `DND_GEMINI_PROXY`）与配置文件；未填 Key 或网络异常时自动返回 `null`，0ms 退化为本地关键词检索与模型自助处理。
  - **经验笔记库（`core/notes-engine.mjs`）**：`dnd_notes_search` 升级为异步「关键词 + Int8 向量 RRF 混合检索」，按文件 SHA-256 增量写入 `.notes-embed-cache.json`，单次上限 32 篇不卡顿。
  - **构筑图谱与 PC 体检（`core/build-engine.mjs`）**：`dnd_build_guide`（`combo`/`niche`）与 `dnd_pc_audit`（Combo 引擎自动识别）支持可选语义向量召回，自然语言描述也能命中对应引擎与生态位。
  - **规则库混合检索（`core/v3-hybrid.mjs`）**：统一改走 `embed-client.mjs`，在插件配置页填写 Key/自定义网关/代理后同时升级查书、查笔记与查构筑三条链路。
- **双端本地插件新增可选 Key 与网关配置项**：
  - DSH 插件 `lib/index.js` 导出 `schemastery` 配置项 `embeddingApiKey`（密码框）、`embeddingBaseUrl`（自定义网关）、`embeddingProxy`（可选代理），留空自动退化；并内置无 `schemastery` 时的安全降级，独立 Node 自检不报错。
  - Antigravity 插件 `mcp_config.json` 预置 `env`（`DND_GEMINI_API_KEY` / `DND_GEMINI_BASE_URL` / `DND_GEMINI_PROXY`），`plugin.json` 同步补充 `configSchema`。
- `selftest.mjs` 新增运行时配置注入/清空、Mock Embedding 语义召回与无 Key 自动退化回归测试。

## v1.3.2 — 2026-12-17

- **新增端到端 PC 角色卡强度体检器 `dnd_pc_audit`（工具总数升至 17 个）**：
  - `core/build-engine.mjs` 新增 `auditPcBuild2024()`：支持自由文本拆解后确定性核查兼职等级和、同调上限（含奇械师 10/14/18 级扩展）、附赠/反应/专注/狂暴/持握冲突、续航 vs 爆发 DPR（对标 2024 同级基线）、AC/HP/敏体感豁免失败率（对标 2024 怪物典型 DC）、先攻/法术 DC/控场辅助、越级物品 `[超配物品]` 与 `[私设]` 高频滥用压测，自动匹配 18 套 2024 Combo 引擎并输出四维加权评分与 **T0–T3 客观分档**。
  - `core/tool-specs.mjs` 注册 `dnd_pc_audit` 并更新 `dnd_build_guide` 说明至 13 职业 / 18 引擎 / 8 生态位；`SKILL.md` 新增「场景 5：PC 角色卡 / 构筑强度评估」标准 6 块交付流程。
  - `selftest.mjs` 升级至 17 工具与 ≥375 篇笔记校验，新增 `dnd_pc_audit` 回归测试用例；同步至 Antigravity、DSH、源码仓与 Cortico。
## v1.3.1 — 2026-12-17

- **融入纯美苹果园 `board=1550`（5版优化心得）40 篇 2024/5R 实战精华**：
  - `core/build-data.mjs`：职业骨架扩展至 **13 职业**（新增 **奇械师 EFA24**，补全常用别名），新增 **8 套高优/黑科技 Combo 引擎**（共 18 套，显式标注 `[PHB24]` / `[FR24]` / `[奥术书/魔兽书]` 来源标签）与 **2 个生态位索引**（共 8 类：备卷破单法术位自肃、削传抗与魔宠/坐骑协同）。
  - `notes/library/`：新增 **15 篇 `优化2024-*.md` 精炼攻略**（13 个职业篇 + 环境总览与双持切武器循环 + 备卷隐性准备与造物规则），总计 **375 篇**，同步更新 `notes/manifest.json` 与 `notes/README.md`。
  - 双端说明同步：反重力 `dnd-workbench` 与 DSH `dsh-dnd-workbench` 的 `plugin.json`、`package.json`、`SKILL.md`、`CHANGELOG.md` 均升至 `v1.3.1`。

## v1.3.0 — 2026-12-16

- 新增 `dnd_build_eval` 与 `dnd_build_guide`（工具总数升至 **16 个**），提供 2024 1~20 级 DPR 基线、行动经济冲突诊断、私设高频附伤滥用压测与构筑机制图谱。

## v1.2.0 — 2026-12-16

- **内置 `.bqs` 交互查书系统**：集成 `core/v2-command.mjs`（用户通道状态机）与 `core/v2-fulltext.mjs`、`core/dnd-tag-taxonomy.mjs`。
  - 海豹骰扩展新增 `.bqs` / `.不全书` 指令：`.bqs <关键词>` → 编号列表 → `.bqs <序号>` 打开 → `.bqs 页 N` 翻页 → `.bqs 全文 [关键词|段号]` → `.bqs 类别`；`.bqs` 看当前位置。
  - 列表出来后可直接打 `1`（1~99 裸数字）：`onNotCommandReceived` → 桥 `/bqs/bare`，只有该会话有活列表才回复，否则不抢答。
  - 状态按群聊 groupId / 私聊 userId 隔离，30 秒无操作自动清空。
  - 查书桥新增 `GET /bqs`（用户通道状态机）、`GET /bqs/bare`（裸数字）、`POST /bqs/agent`（agent 批量 terms / filter）。
- **DSH / LLM 侧复刻同款能力**：`core/tool-specs.mjs` 新增 2 个工具（共 14 个）：
  - `dnd_bqs`：交互式 `.bqs`（`arg` + `sessionKey`）。
  - `dnd_bqs_batch`：agent 通道 `terms` 批量查正文（标题零命中自动转全文检索 + 效果 tag）、`filter` v2 结构化筛选、跨调用记忆 `sessionKey` / `repeat`。
  - `skill/SKILL.md` 的工具矩阵与「内置 `.bqs` 查书」小节已更新。
- **发布前缺陷排查与修复（2026-12-16）**：
  - **数值与概率引擎**（`core/math-engine.mjs`、`core/prob_worker.py`）：修复攻击命中率 `rawNonCritHit` 漏 `+1`（少算 5%，AC 15 / +5 现为 `55%` / DPR `4.35`）；补充 `targetSaveRange` 范围/顺序/有限值校验（`[-20, 30]`）与 `normalizeParty` 的 `Number.isFinite` 校验；修复 `evalDiceStats` 跨零/负数除法与一元 `+`；`prob_worker.py` AST 白名单补全 `ast.keyword`。
  - **规则检索与 `.bqs` 速查**（`core/rules-engine.mjs`、`core/v2-filter.mjs`、`core/v2-command.mjs`、`core/v3-hybrid.mjs`）：修复 `fullTop=0` 被兜底成 3；移除 `res.total` 缺失时误显“库总计”；`crMin`/`crMax` 支持分数 CR（如 `"1/2"`、`"1/4"`）；修复 `tagParent`/`tagChild` 组合筛选丢失扩展条件；移除 `habitat` 筛选前过早的 `LIMIT 600`；修复 `v2-filter.mjs` 体型正则捕获（`m[0]`）与内嵌生物多条件漏检；修复 `v2-command.mjs` 单字宽泛查询在拦截前污染会话状态与 `bodies=0`；替换遗留路径提示。
  - **MCP、海豹桥与会话内存**（`mcp_server/server.mjs`、`core/tool-specs.mjs`、`sealdice/bridge/server.mjs`、`sealdice/dnd-workbench.js`）：`mcp_server/server.mjs` 改为从 `../package.json` 动态读取版本号（`1.2.0`），等待管道 `stdin` 结束前的在途异步请求完成，并修复分包 `Content-Length` 请求头误判为 NDJSON；`tool-specs.mjs` 与海豹桥增加会话内存 LRU 上限（200 条）；海豹桥支持 `spellLevel="戏法"` 归一化为 `'0'`、分数 CR 解析与参数校验；`dnd-workbench.js` 修复 `max=` 识别与状态帮助中的工具数描述（14 个工具）。
  - **独立项目去品牌化**：全面移除代码、配置、测试与文档中的旧外部项目名称与硬编码路径残留（仅保留 `notes/library` 个人笔记正文不动），同步全部工具数（14）与版本号（`v1.2.0`）。
  - **双端同步升级**：本地 DSH 与反重力（Antigravity）插件均已从 v1.0.0 升级至 v1.2.0（详见 `HANDOFF.md`）。
- `selftest.mjs`（14 个工具 + `.bqs` + DPR 55% + 分数 CR + `fullTop=0` 回归）与 `sealdice/selftest.mjs`（`.bqs` / 裸数字 / 别名 / 10 指令）通过。

## v1.1.0 — 2026-12-16

- **新增海豹骰（SealDice）自动查书扩展**
  - `sealdice/dnd-workbench.js`：海豹 JS 扩展（goja，`fetch` + `seal.ext.*`）。指令：`.dnd查`、`.dnd读`、`.dnd筛`、`.dnd笔记`、`.dnd状态`、`.dndwb`。
  - `sealdice/bridge/server.mjs`：只监听 `127.0.0.1:8787` 的本地 HTTP 查书桥，直接复用 `core/`、`data/rules.sqlite` 与 `notes/library`。
  - `sealdice/selftest.mjs`：mock 海豹运行时 + 真实桥的端到端自检。
- 新增 `LICENSE`（MIT）与 `.gitignore`；`README.md` 增加海豹骰接入章节与目录说明。
- 清理了发布包中不应携带的 `rules.sqlite-shm` / `rules.sqlite-wal`（SQLite 打开时自动重建）。
- **GitHub 发布友好**：仓库里以 `data/rules.sqlite.gz`（约 76 MB，低于 GitHub 100 MB 单文件上限）存放规则库，新增 `core/ensure-data.mjs` 在首次查询/自检时自动解压成 `rules.sqlite`；zip 发布包仍直接带已解压的 `rules.sqlite`。

## v1.0.0 — 2026-12-16

- 首个公开版：DSH 插件 `@local/dsh-dnd-workbench` + 360 篇经验笔记库 + D&D 2024 规则库（SQLite + JSONL）。
- 12 个工具：查书 4、数值 4、笔记 4。
- 全部相对路径；不含任何 API 密钥。
