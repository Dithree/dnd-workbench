# 海豹骰（SealDice）接入 · dnd-workbench 自动查书扩展

这套东西让海豹骰也能用上本仓库的 **D&D 2024 规则库 + 经验笔记库**。它和 DSH 侧共用同一份
`core/`、同一份 `data/rules.sqlite`、同一个 `notes/library/` —— **不是两份数据**。

## 为什么不是一个纯 `.js` 就完了？

海豹骰的 JS 扩展运行在 [goja](https://github.com/dop251/goja) 里，没有 Node 的 `fs` / `node:sqlite`，
也读不了 168 MB 的 `rules.sqlite`（goja 里也没有原生 SQLite）。所以拆成两半：

```
海豹骰 (goja · fetch)
   │  .bqs 火球术 → .bqs 1 / .dnd查 火球术 / .dnd笔记
   ▼
sealdice/dnd-workbench.js          单文件 JS 扩展（上传到海豹）
   │  fetch('http://127.0.0.1:8787/search?q=...')
   ▼
sealdice/bridge/server.mjs          本机 HTTP 查书桥（Node ≥ 22.5，只监听 127.0.0.1）
   │  import ../../core/tool-specs.mjs
   ▼
core/  →  data/rules.sqlite（v3-hybrid 三轨检索）+  notes/library（375 篇）
```

桥是**只读/本机**的查询服务；它和 DSH 插件走的是同一套 `callDndTool`，结果一字不差。
没有 Gemini Embedding 时，桥内部同样会自动退回到 `mode=local-only`（精确标题 + FTS5 BM25 两轨）。

## 文件

| 文件 | 作用 |
|---|---|
| `dnd-workbench.js` | 海豹 JS 扩展；注册 `dnd-workbench` 扩展与 11 个指令名（含 `.bqs` / `.不全书` / `.dndai`）；检测到 aiplugin4 时自动注册 17 个工具 |
| `bridge/server.mjs` | 查书桥；`GET /search` `/entry` `/filter` `/facets` `/notes` `/note` `/tools` `/health`，`POST /notes`；`GET /bqs` `/bqs/bare`，`POST /bqs/agent`，`POST /call`（通用工具调用，覆盖 17 个工具） |
| `selftest.mjs` | 自检：临时端口起桥 → vm mock 海豹运行时 → 跑全部指令 → 收工 |

## 三步接入

前置：Node ≥ 22.5（`node:sqlite`），在**插件根目录**执行（即 `package.json` 所在目录）。

### 1. 启动查书桥（常驻）

```bash
node sealdice/bridge/server.mjs
# 看到：[dnd-workbench 海豹查书桥 v1.5.0] 已启动：http://127.0.0.1:8787
```

- 换端口：`DND_BRIDGE_PORT=8788 node sealdice/bridge/server.mjs`（也认 `DND_WORKBENCH_BRIDGE_PORT`）。
- 常驻：Windows 计划任务 / pm2 / systemd / 开机启动脚本都行（只是个普通 Node 进程）。
- ⚠️ 桥**没有口令**，默认只绑定 `127.0.0.1`（本机回环）。**别**把 `DND_BRIDGE_HOST` 改成 `0.0.0.0` 或把端口转发到公网。

### 2. 上传海豹 JS 扩展

海豹 WebUI → **扩展功能 → JS 扩展 → 上传插件** → 选 `sealdice/dnd-workbench.js` → 点 **重载 JS**。
如果扩展没自动启用：在群里发 `.ext dnd-workbench on`（用默认前缀 `.` 为例）。

> 海豹 v1.6.0+ 也可以走「扩展包与商店」，但本仓库目前直接提供单文件 `.js` 上传方式，
> 不用 `.sealpack` 也能用。

### 3. 在群里用

| 指令 | 作用 | 例子 |
|---|---|---|
| **`.bqs <关键词>`** | **内置交互查书**（只搜标题）：搜出编号列表 → `.bqs 1` 打开 → `.bqs 页 2` 翻页 → `.bqs 全文` 看整页 → `.bqs 类别` 看能搜什么；`.bqs` 看当前位置；`.不全书` 同义 | `.bqs 火球术` → `.bqs 1`（或直接打 `1`） |
| `.bqs 全文 <关键词>` / `.bqs 全文 <段号>` | 直接看某词命中的整页正文 / 接着看第 N 段 | `.bqs 全文 火球术` |
| `.dnd查 <关键词>` | 查书（v3 三轨；默认 top5、第 1 条带正文） | `.dnd查 火球术` |
| `.dnd查书` / `.dnd搜` | 同 `.dnd查` 的别名 | `.dnd查书 巨武器战斗` |
| `.dnd读 <标题或 id>` | 读**完整原文** | `.dnd读 火球术`、`.dnd读 id=01_核心规则2024/玩家手册2024/00180` |
| `.dnd筛 key=value…` | 结构化筛选（`kind` 必填） | `.dnd筛 kind=怪物 habitat=沼泽 crMin=1 crMax=6 max=10` |
| `.dnd笔记 <关键词>` | 搜 **375 篇经验笔记** | `.dnd笔记 专注 召唤` |
| `.dnd状态` | 桥状态（版本 / 17 工具 / 笔记篇数）+ LLM 接入状态 | `.dnd状态` |
| `.dndai` | 查看 LLM 工具注册状态并发起一次尝试；`重试` 强制复位退避重新排程 | `.dndai`、`.dndai 重试` |
| `.dndwb` | 指令帮助 | `.dndwb` |

`.dnd筛` 可用的键：`kind`、`habitat`、`cr`、`crMin`、`crMax`、`creatureType`、`size`、
`spellLevel`、`spellSchool`、`spellClass`、`spellSave`、`itemRarity`、`itemAttune`、`itemCategory`、
`book`、`bodyContains`、`tagParent`、`tagChild`、`field`、`value`、`max`。

可选配置：WebUI → 扩展功能 → JS 扩展 → **dnd-workbench → 设置** → `bridgeUrl`（默认 `http://127.0.0.1:8787`）。
如果桥换了端口，在这里同步改。

### `.bqs` 状态机

- 只搜**标题**；一次搜索出编号列表（每页 10 条）；`.bqs <序号>` 打开详情；`.bqs 页 N` 翻页；`.bqs 全文` 看当前条目的整页正文（分段，一次最多 4 段）。
- 列表出来后**直接打 `1`（1~99 的裸数字）也能打开**：扩展的 `onNotCommandReceived` 会问桥 `/bqs/bare`；
  桥只在这个会话有活列表时返回 `handled:true`，没活列表就不回复、不抢答。
- 状态按会话（群聊 = groupId，私聊 = userId）隔离，**30 秒无操作自动清空**（悄悄清，不提示“过期”）。
- 搜索支持同义/多候选、子条目、`类别` 目录，由 `core/v2-command.mjs` 提供统一状态机实现。

桥还给 LLM/agent 准备了同一套的批量入口：`POST /bqs/agent`，body 形如
`{"terms":["火球术","巨武器战斗"],"bodies":3,"maxChars":12000}`（或 `{"filter":{"kind":"怪物","crMin":1,"crMax":6}}`）。
DSH 侧对应新工具 `dnd_bqs` / `dnd_bqs_batch`。
## 让海豹骰接入 LLM（可选，基于开源 aiplugin4）

目标：**只要在 aiplugin4 里填好 OpenAI 兼容网关 + 密钥，海豹骰就能自己调用本插件内置的 17 个工具**（查笔记/查书/筛怪/算 DPR/构筑体检等）。LLM 的对话循环、网关、密钥、上下文记忆都交给社区成熟的开源项目 [aiplugin4](https://github.com/error2913/aiplugin4)（MIT），本插件只做工具适配，**不内嵌** aiplugin4。

### 四步

1. **下载 aiplugin4**：[Releases](https://github.com/error2913/aiplugin4/releases/latest) → `aiplugin4.js`（本文按 v4.31.0 验证；需 4.31.0+）。在海豹 WebUI → 扩展功能 → JS 扩展 → 上传插件 → 重载 JS。
2. **填网关 + 密钥**：WebUI → JS 扩展 → 插件设置 → `aiplugin4` →「模型」→ 模型配置（JSON），把 `baseURL` 改成你的网关、`apiKey` 改成密钥。最小示例：

   ```json
   {
     "version": 5,
     "providers": [
       { "api": "openai-completions", "baseURL": "https://api.deepseek.com/v1", "apiKey": "sk-xxxx",
         "models": [ { "id": "flash", "name": "deepseek-v4-flash", "kind": "text" } ] }
     ],
     "purposes": { "chat": ["flash"], "summarization": ["flash"], "judge": ["flash"] }
   }
   ```

   具体字段以 aiplugin4 当前版本的说明为准；也可以填任意 OpenAI 兼容网关（DeepSeek/OpenRouter/中转/自建 vLLM 等）。
3. **确认本扩展已更新**：上传本包的 `sealdice/dnd-workbench.js`（v1.5.0）→ 重载 JS；桥也要用本包的 `sealdice/bridge/server.mjs` 重新启动（新增 `/tools` 与 `/call`）。装好后无需再配置：扩展检测到 `globalThis.aiplugin4` 会自动：
   - `GET /tools` 取 17 个 `dnd_*` 工具的 JSON Schema → `aiplugin4.registerTool()`；
   - 注册提示词段 `ext:dnd-workbench:guide`（先查经验笔记 → 再查全书原文 → 数值以工具为准 → 给书名/页码/条目 id → 新结论写回笔记）；
   - 模型调用工具时 `solve` 走 `POST /call` → 本插件 `callDndTool`（同一套 core）。
4. **验证**：群里发 `.dnd状态`（或 `.dndai`），看到：

   ```
   LLM 接入（aiplugin4 v4.31.0）：已注册 17/17 个 dnd_* 工具（在 aiplugin4 模型配置里填好网关+密钥即可对话调用）
   ```

   就完成了。之后像平常一样和骰娘聊 D&D 问题，它需要时会自己去查笔记/翻书/筛怪/算账。

   > **网关和密钥填在 aiplugin4 的设置里**（插件设置 → `aiplugin4` →「模型」→ 模型配置 JSON 的 `baseURL` / `apiKey`），不是本扩展的设置（本扩展只有 `bridgeUrl`）。
   > aiplugin4 默认原生函数调用会让模型先看到 `list_tools` / `search_tools` / `call_tool` 三个元工具，模型先 `search_tools` 查 `dnd_*` 参数、再 `call_tool({name:"dnd_search", arguments:{query:"火球术"}})`；本扩展注册的 17 个工具都在可调用表里，提示词段已写明这条路径。

### 细节与排错

| 情况 | 行为 / 处理 |
|---|---|
| 没装 aiplugin4 | 扩展仍正常作为普通查书指令（`.bqs` / `.dnd查`…）使用；`.dnd状态` 会显示「LLM 接入（aiplugin4）：未检测到」 |
| aiplugin4 比本扩展晚加载 / 桥晚启动 | 启动后每 2 秒自动重试一次（约 10 分钟）；收到任意消息或 `.dnd状态` / `.dndai` 也会再试；`.dndai 重试` 强制清零退避、复位卡住的尝试并重新排程 |
| 显示「已检测到，但工具尚未注册（…）」 | 看括号里的错误：多半是桥没跑（`node sealdice/bridge/server.mjs`）或 `bridgeUrl` 端口不对 |
| 模型不调工具 | 确认 aiplugin4 模型支持 function calling；在 aiplugin4 里用 `.ai tool` 确认 `dnd_*` 工具是「开」状态；默认是开的，若其配置里把工具列进「默认关闭/禁止」名单则需移除 |
| 多个群共用列表？ | 不会：适配层自动给 `dnd_bqs` / `dnd_bqs_batch` 注入 `ai:group:<gid>` / `ai:private:<uid>` 的 `sessionKey` |
| 只想要纯查书不想让模型插嘴 | 不装 aiplugin4 即可；或者用 aiplugin4 的会话开关控制触发 |

> 人设、触发词、上下文/记忆、限额、多模型选择等全部归 aiplugin4 管理，本插件只提供「工具 + 一段工具使用提示」。

## 自检

```bash
node sealdice/selftest.mjs
```

会临时在 `127.0.0.1:18787` 起一个桥、用 mock 的海豹 JS 运行时（seal.ext.* / fetch / replyToSender）
逐条跑 `.dndwb` / `.dnd查` / `.dnd查书` / `.dnd搜` / `.dnd读`（标题+id）/ `.dnd筛` / `.dnd笔记` / `.dnd状态`，
以及 **`.bqs` 交互链**（`.bqs 火球术` → `.bqs 动作` → 裸数字 `1` 打开 → `.bqs 全文` → `.bqs 类别` → `.不全书` 别名）和「无活列表时裸数字不抢答」「桥不在时友好报错」；最后自动关掉桥。不需要联网、不需要真实海豹进程。

> 说明：这是 **mock 海豹运行时**，不是真海豹的 goja。API 形状按海豹手册（
> [常见用法示例](https://docs.sealdice.com/advanced/js_example.html)：`seal.ext.newCmdItemInfo`、`ext.cmdMap[...]`、
> `fetch`、`seal.replyToSender`）。真机上的小差异（如自定义前缀）按海豹日志为准。

## 和其它海豹 D&D 扩展的区别（不撞车）

- 海豹**内置**的 `.find` / `.查询` 已有 D&D 资料（来自 DicePP，D&D 5e 2014 内容），是通用词条全文检索；
  本扩展**不替换、不覆盖** `.find`，指令名也避开内置 `.dnd` / `.dnd5e` / `.find`。
- 本扩展的定位是：**D&D 2024（5.5e）专属中文全书库** + 结构化筛选（CR/栖息地/环阶…）+ **375 篇经验笔记**
  + 与 DSH 共用同一套数据。海豹内置 `.find` 的那套资料不在我们的库中，两者可以同时启用。
- 社区里此前偏向「法术/施法辅助」的扩展（如 5eSpells 用 Deno 后端做 5e 2014 法术查询并掷骰）与我们有少量
  功能重叠（都能查法术），但数据版本、覆盖范围（所有条目类型）、筛选器和笔记库不同。

## 排错

| 现象 | 处理 |
|---|---|
| 回复 `❌ 连不上 dnd-workbench 查书桥` | 桥没跑 / 端口不对：在插件根目录执行 `node sealdice/bridge/server.mjs`；在 WebUI 的设置里核对 `bridgeUrl` |
| `端口 8787 已被占用` | 桥已在跑；或换 `DND_BRIDGE_PORT` 并在 `bridgeUrl` 同步改 |
| 没看到新指令 | WebUI 里没「重载 JS」；或扩展没启用：`.ext dnd-workbench on` |
| 消息太长被截断/刷屏 | `.dnd查` 默认 5 条 + 第 1 条正文；用 `.dnd读` 取全文；`.dnd筛` 加 `max=5` |
| 海豹在 Docker / 另一台机器 | `127.0.0.1` 是海豹自己的容器不是你的桌面。把桥和 `bridgeUrl` 放同一可达网络；桥无口令，别暴露公网 |
