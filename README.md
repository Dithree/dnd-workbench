# dsh-dnd-workbench

> **dsh-dnd-workbench** —— 把「问 D&D 2024 规则」从凭模型印象，变成**先查经验笔记 → 再翻全书原文 → 再精确算账**。
>
> - **查书**：内置中文规则库（精确标题 + FTS5 BM25 + 可选向量三轨混合检索），另有玩家熟悉的 `.bqs` 交互式查书（搜索 → 编号 → 翻页 → 全文）。
> - **算账**：DMG 2024 遭遇 XP 预算与自动配怪、跨 AC 的 DPR 曲线、私设平衡度校验、内置精确概率引擎（纯 JS，不需要 Python / icepool）——全部确定性计算，不让大模型心算。
> - **构筑与体检**：13 职业 / 18 套 Combo 引擎构筑图谱，端到端 PC 角色卡强度体检（同调、兼职、动作经济、爆发 DPR、T0–T3 分档）。
> - **经验笔记库**：可增长的经验库（自带 507 篇起步，含 15 篇职业优化攻略），遇事先搜旧结论，解决完写回新经验，越用越聪明。
> - **三端共用一份库**：DeepSeek Harness 插件（17 工具）、海豹骰 SealDice JS 扩展（`.bqs` / `.dnd查` 等群指令）、任意 MCP 客户端（stdio server）。
> - 解压即用；Gemini Embedding 可选，留空自动退化本地检索。

---

## 1. 这是什么，有什么用

`@local/dsh-dnd-workbench` 把三件事装进 DSH：

1. **查书**：直连内置的 D&D 2024 中文全书库（SQLite）。不是让模型凭记忆回答 —— 规则条文、怪物数据、法术、专长、魔法物品，
   都走真检索、读完整原文。
2. **算账**：2024 遭遇经验预算 / 自动配怪、命中率与跨 AC 的 DPR 曲线、私设（Homebrew）平衡度校验、
   内置的精确骰池概率分布引擎（`dnd_prob_eval`，纯 JS 实现，不需要 Python / icepool）—— 全部是确定性计算，不让大模型心算。
3. **经验笔记库**：一个**可增长的经验库（自带 507 篇起步）**。以前总结出来的规则结论 / 容易错的数字 / 遇到过的坑都在这里；
   **遇到问题先查它，解决完新问题再写进去** —— 越用越聪明、不犯同一个错。

**意义**：把「问 D&D 规则」从“凭模型印象”变成“先翻自己的旧笔记 → 再翻书 → 再算账”。
知识会积累，答案有出处（书名 + 页码 + 条目 id）。

---

## 2. 目录结构（全部相对，无绝对路径）

```
dsh-dnd-workbench/
├─ package.json          DSH 插件声明（@local/dsh-dnd-workbench）
├─ cordis.patch.yml      DSH bundle 装配层
├─ lib/index.js          插件入口：注册 17 个工具
├─ core/
│  ├─ tool-specs.mjs     17 个工具的 schema + 分发
│  ├─ rules-engine.mjs   查书：dnd_search / dnd_filter / dnd_get_entry / dnd_facets
│  ├─ math-engine.mjs    算账：dnd_encounter_budget / dnd_dpr_and_dice / dnd_homebrew_balance
│  ├─ prob-engine.mjs    dnd_prob_eval（格式化输出）
│  ├─ dice-prob.mjs      内置精确骰池概率引擎（纯 JS + BigInt，无外部依赖）
│  ├─ notes-engine.mjs   经验笔记库：dnd_notes_*
│  ├─ v3-hybrid.mjs      D&D 三轨混合检索引擎
│  ├─ v2-command.mjs     内置 .bqs 状态机（runV2 用户通道 / runV2Batch agent 通道）
│  ├─ v2-fulltext.mjs    全文检索（只给位置）
│  ├─ dnd-tag-taxonomy.mjs 效果 tag 词表（v2 用）
│  ├─ v2-search.mjs / v2-filter.mjs / v2-render.mjs / v2-tags.mjs / v3-tokenize.mjs
├─ data/
│  ├─ rules.sqlite.gz           ★ 规则库主文件（GitHub 仓库里以 .gz 存放，约 76 MB；首次运行自动解压成 rules.sqlite，见下）
│  ├─ rules.sqlite              （zip 包内已解压好，168 MB；条目 + FTS5 + 向量 + tag）
│  ├─ entries-all.jsonl         条目渲染数据（v2 检索线用）
│  ├─ tags.jsonl                效果标签
│  └─ embedded-creatures.jsonl  内嵌生物索引
├─ notes/
│  ├─ library/            ★ 507 篇起步经验笔记（Markdown，文件名即篇名）
│  ├─ manifest.json       导出清单（files=375 / bytes / sha256）
│  └─ README.md           笔记库说明
├─ skill/SKILL.md         给模型的 D&D 工作流说明书（先查笔记 → 再查书 → 算账 → 创作）
├─ sealdice/              ★ 海豹骰（SealDice）接入：自动查书 JS 扩展 + 本机查书桥
│  ├─ dnd-workbench.js       海豹 JS 扩展（上传到海豹 WebUI 的 JS 扩展）
│  ├─ bridge/server.mjs      本机 HTTP 查书桥（127.0.0.1:8787，复用 core/ 与 data/）
│  ├─ selftest.mjs           海豹接入自检（node sealdice/selftest.mjs）
│  └─ README.md              海豹侧说明
├─ mcp_server/server.mjs  可选：给 Antigravity / 任意 MCP 客户端的 stdio server
├─ mcp_config.json        可选：MCP 配置示例（相对路径）
├─ rules/AGENTS.md        可选：Antigravity 的 dnd-workbench 规则
└─ selftest.mjs           自检：`node selftest.mjs`（不联网、不写文件）
```

> 所有默认路径都由 `core/*.mjs` 用「自身所在目录的相对路径」算出来：例如规则库 = `core/../data/rules.sqlite`，
> 笔记库 = `core/../notes/library`。**包里搜不到任何盘符绝对路径**（`selftest.mjs` 第 6 项会替你扫一遍）。
>
> **关于 `rules.sqlite.gz`**：GitHub 限制单文件 100 MB，168 MB 的 `rules.sqlite` 放不上去，所以**仓库里**以约 76 MB 的
> `.gz` 存放，第一次查询/自检时 `core/ensure-data.mjs` 会自动解压成 `rules.sqlite`（只做一次，约 1~2 秒）。
> **zip 发布包已经解压好**，不用等。从 GitHub 克隆源码后不用手工解压；直接跑自检或起桥时会自动完成。

---

## 3. 安装（DSH）

前置：DSH 自带的 Node 需要 ≥ 22.5（`node:sqlite`）。

1. 解压 zip —— 得到 `dsh-dnd-workbench/` 这个目录，放到你想要的位置（**任意目录都行**，比如 `~/.dsh/plugins/dsh-dnd-workbench`）。
   全包自带，不需要改任何代码里的路径。
2. 打开你的 DSH profile 的 `package.json`（Windows 默认在 `%USERPROFILE%\.dsh\profiles\<你的profile>\package.json`，桌面版常是 `desktop`）：

   ```jsonc
   {
     "dependencies": {
       "@local/dsh-dnd-workbench": "link:<解压后的 dsh-dnd-workbench 目录>"
     },
     "dsh": {
       "profile": {
         "bundles": [
           /* … 原来的 … */
           "@local/dsh-dnd-workbench"
         ]
       }
     }
   }
   ```
   `link:` 后面填你解压出来的那个目录路径；`bundles` 里加包名。
3. 重启 DSH（桌面版关掉重开），或让 DSH 重新加载该插件。
4. 自检（可选，推荐）：

   ```
   cd <解压后的 dsh-dnd-workbench 目录>
   node selftest.mjs
   ```

   看到 `✅ dsh-dnd-workbench 分发包自检全通过` 就成了。
5. 新开一段对话，向 DSH 说一句和 D&D 有关的话即可（比如「4 个 5 级玩家在沼泽里，按 2024 规则帮我算预算并配两组遭遇」）。
   模型会看到 `dnd-workbench` 技能与 17 个 `dnd_*` 工具。

> 若你的 DSH 支持从本地 bundle 的图形界面安装，也可以用它指向同一个 `dsh-dnd-workbench/` 目录。

---

## 4. 17 个工具一览

| 工具 | 什么时候用 |
|---|---|
| `dnd_notes_search` | **遇到 D&D 问题最先用**：先在 507 篇起步经验笔记里搜 |
| `dnd_notes_read` | 读命中笔记全文 |
| `dnd_notes_write` | 解决完问题后把结论写进经验库（结论+为什么+出处；一题一篇；同名默认追加） |
| `dnd_notes_list` | 列出笔记库篇名（可按 prefix 过滤） |
| `dnd_search` | 查规则条目（三轨混合检索，详见下节） |
| `dnd_filter` | 按 kind / CR / **栖息地（自动并图鉴附录B）** / 生物类型 / 环阶 / 稀有度 等结构化筛选 |
| `dnd_get_entry` | 按 id 或标题读**完整原文正文**（怪物数据块、职业表都在这；子条目索引最多列前 20 条，超出会注明） |
| `dnd_facets` | 看有哪些 kind、字段、书目 |
| `dnd_encounter_budget` | DMG 2024 的遭遇 XP 预算 + 自动配怪（可按栖息地） |
| `dnd_dpr_and_dice` | 命中率 / 暴击 / 跨 AC 的 DPR 曲线 / 骰期望 |
| `dnd_homebrew_balance` | 自创怪物 / 法术 / 魔法物品 / 专长的数值平衡校验 |
| `dnd_prob_eval` | 复杂骰池的内置精确概率分布 / `P(A>B)`（纯 JS，无 Python 依赖） |
| `dnd_bqs` | **内置 `.bqs` 交互查书**（用户通道）：关键词 → 编号列表 → 序号打开 → 翻页 → 整页全文 → 类别；状态按 `sessionKey` 隔离 |
| `dnd_bqs_batch` | **内置 `.bqs` 的 agent 通道**：`terms` 一次批量查多个条目正文（标题零命中自动转全文检索 + 效果 tag）；或 `filter` 做 v2 结构化筛选；`sessionKey` 跨调用记忆，`repeat` 强重查 |
| `dnd_build_eval` | 2024 构筑 DPR 与武器精通评估器（横跨多 AC 比较、优劣势、重击与典型循环） |
| `dnd_build_guide` | 2024 构筑优化图谱（13 职业含奇械师 EFA24、18 套 Combo 引擎、8 类生态位与 Lv 1–20 基线） |
| `dnd_pc_audit` | 端到端 PC 角色卡强度体检器（同调/兼职/动作经济/专注与狂暴冲突/续航与爆发 DPR/豁免失败率/T0–T3 分档） |

（包含查书 4 个、数值/构筑/角色卡体检 7 个、经验笔记库 4 个、内置 `.bqs` 查书 2 个，共 **17 个工具**；可选配置页支持填入 Gemini Embedding Key / 网关 / 代理，留空自动退化为本地检索与模型自助处理。）

---

## 5. 它是怎么查书的

**总流程（模型看 `skill/SKILL.md` 执行）：**

```
遇到 D&D 问题
  ↓
① dnd_notes_search（先查经验笔记库 —— 自带 507 篇起步，随用随长）
   ├─ 命中 → dnd_notes_read 看全文 → 直接复用结论
   └─ 没命中 ↓
② 查书：
   · dnd_search / dnd_filter / dnd_facets（v3 三轨混合 / 结构化）
   · 或 dnd_bqs / dnd_bqs_batch（内置 .bqs：标题 → 编号 → 序号 → 翻页 → 全文 → 类别）
   → 找到条目 → dnd_get_entry 读完整原文
  ↓
③ 需要数字 → dnd_encounter_budget / dnd_dpr_and_dice / dnd_homebrew_balance / dnd_prob_eval
  ↓
④ 得出新结论 → dnd_notes_write 写进经验库（下次先搜到）
```

**内置 `.bqs` 查书线**（`core/v2-command.mjs`）：

- 用户在海豹里敲 `.bqs 火球术` → 编号列表 → `.bqs 1`（或直接打 `1`）打开 → `.bqs 页 N` 翻页 → `.bqs 全文` 看整页正文 → `.bqs 类别` / `.bqs` 看菜单和当前位置；`.不全书` 同义。
- 模型 / LLM 在 DSH 里用 `dnd_bqs` 逐屏复刻，或用 `dnd_bqs_batch` 批量查（`terms` 最多 12 个，标题命中直接给正文；标题零命中自动转全文检索（只给位置）+ 效果 tag；`filter` 做 v2 结构化筛选；`sessionKey` 跨调用记忆、`repeat` 强重查）。

**`dnd_search` 的三轨混合检索（v3-hybrid，内置于 `core/v3-hybrid.mjs`）：**

1. **精确标题轨**：中英文标题全等 / 包含 / 中英混排拆分；
2. **FTS5 BM25 轨**：SQLite 全文索引（中文分词后的 FTS5 查询）；
3. **向量轨（语义）**：`entry_vectors` 里预存的 Int8 向量，与查询 embedding 做余弦；
   三轨用 **RRF（Reciprocal Rank Fusion）** 融合，再按核心书加权、去重、排序。

排序靠前（默认前 3 条）会给**完整正文**；后面给摘要。要看某条的完整原文，拿返回的 `id` 再 `dnd_get_entry`。

**结构化筛选 `dnd_filter`** 直接读 SQLite 的字段（kind、cr、creature_type、spell_level、school、稀有度…）；
`habitat` 会融合《怪物图鉴2025》附录 B 的栖息地总表（`data/rules.sqlite` 里有）。

---

## 6. Gemini Embedding 不可用时会自动退回 v2 本地检索（不用管，这是正常路径）

v3 的三轨里，**向量轨需要 Gemini Embedding API**（`gemini-embedding-001`）。
本分发包**故意不带任何 Gemini 密钥** —— 所以开箱即用时：

- `embedQueryNorm()` 拿不到 key → 返回 null；
- `hybridSearchV3()` **自动跳过向量轨**，只用「精确标题 + FTS5 BM25」两条真·本地轨（就是原来 v2 的本地检索线）；
- 返回的 `mode` 会是 **`local-only`**（而不是 `hybrid`），**查书照常命中、不会报错**，只是少了语义相似那一轨。

**已实测**（打包时的自检）：

```
无 key / 离线验证的 hybridSearchV3('火球术') → mode=local-only，命中 3 条 → 火球术
dnd_search('火球术')   → 模式=local-only   ← 正常，不是错误
dnd_search('遭遇构建 经验值预算') → 也正常命中
```

除了「没有 key」，**额度锁 / 超时 / 网络错误**同样会让它自动退化到 local-only（同一个代码路径），不会把问题抛给你。

### 如果想用自己的 Gemini Embedding（可选）

在插件根目录（`core/` 的旁边）新建 `gemini-embedding.env`（**别提交给别人**）：

```
GEMINI_API_KEY=你自己的key
```

（也可以设置环境变量 `DND_GEMINI_API_KEY`；用代理就再加个 `gemini-embedding.json`：
`{ "options": { "proxy": "http://127.0.0.1:7897" } }`。）
有了它，模式变 `hybrid`（三轨全开），返回更好；没有它就用上面的 local-only，完全够用。

---

## 7. 经验笔记库（可增长，自带 507 篇起步）

- 位置：`notes/library/`，一共 **507 篇** Markdown，约 1.07 MB（`notes/manifest.json` 记着 sha256）。
- 来源：从古宫花的云端共享资料库 `note/library` 全量导出（2026-12-16）。内容是人设「古宫花」在 QQ 群里
  日积月累的 D&D 2024 结论：规则判定、易错数字、法术/怪物/职业/专长……200 多篇是问答里总结出来的经验。
- **它有什么用**：这些问题以前都有人问过、也答过；有了笔记库，下次遇到先搜笔记（`dnd_notes_search`），
  命中就能直接复用结论 —— 更快、更一致、**不会犯同一个错**。
- **怎么用**：模型按 `skill/SKILL.md` 的流程走：**先 `dnd_notes_search` → 命中就 `dnd_notes_read` →
  没有才查书 → 解决完了用 `dnd_notes_write` 写回一篇**（结论 + 为什么 + 出处；一题一篇；不要抄整篇书）。
- 你也可以手动增删：就是 `notes/library/` 下的 .md 文件（文件名即篇名）。同名文件 `dnd_notes_write` 默认**追加**，
  传 `append:false` 才覆盖。

---

## 8. 依赖说明（可选部分）

- **17 个工具全部开箱即用，没有任何外部依赖**（SQLite 用 Node 内置 `node:sqlite`；概率引擎是纯 JS）。
- **`dnd_prob_eval` 是内置引擎**（`core/dice-prob.mjs`，纯 JS + BigInt 精确权重）：不需要 Python，也不需要 `pip install icepool`。支持常用 Icepool 风格语法：`dN`、`keep_high/keep_low`、`adv/dis/elven_acc`、`N @ die`、算术/比较/`and or not`/`a if c else b`、`.reroll(outcomes, depth=N|inf)`、`.explode(outcomes?, depth=N)`、`.count(rolls, outcomes)`、`.clip(min,max)`、`.if_else(a,b)`、`.highest(rolls, keep=)`/`.lowest(...)`、`Die([...])` 等；不支持 `Pool()`/Deck/切片索引等冷门高级特性（会给出明确错误提示）。
- 仍兼容的旧环境变量只有：`DND_V3_SQLITE`（换规则库）、`DND_V3_MODULE`、`DND_WORKBENCH_NOTES_DIR`（换笔记库）、`DND_GEMINI_API_KEY`、`DND_GEMINI_ENV`、`DND_GEMINI_CFG`（不再需要 `DND_PYTHON_BIN`）。

---

## 9. Antigravity（可选）

同一套 `core/` 也能当 MCP server 用：`mcp_server/server.mjs`（stdio，支持 NDJSON / Content-Length 两种帧）。
`mcp_config.json` 给了相对路径示例；如果你的客户端不认相对 cwd，就按它的格式把 `command` / `args` / `cwd`
换成你本机的写法（这是配置的事，包本身不含任何本机路径）。Antigravity 侧的规则在 `rules/AGENTS.md`，
skill 在 `skill/SKILL.md`。
**只要两个客户端指向同一个 `notes/library/`（同一个包目录），就是同一个笔记库。**

---

## 10. 常见问题

- **`dnd_search` 显示 `模式=local-only`** → 正常。说明没配 Gemini Embedding（见第 6 节），走的是本地两轨。
- **`找不到规则库 SQLite` / JSONL 找不到** → 确认 `data/` 下 4 个文件（或 `rules.sqlite.gz`）在，且是整包一起解压（别只拿 `lib/`）。
  从 GitHub 拿的源码只有 `rules.sqlite.gz`：第一次运行会自动解压（看 stderr 的 `[dnd-workbench] 首次运行：解压 …`）。
- **解压失败 / 磁盘空间不够** → `rules.sqlite` 解压后 168 MB，留够空间；也可以手动 `gzip -d data/rules.sqlite.gz`。
- **`dnd_prob_eval` 报「内置概率引擎计算失败：…」** → 看错误信息：多半是表达式超出支持子集（如 `Pool()`/Deck）或语法/参数不对；换成文首/第 4 节列出的原语即可，不再需要安装 Python 或 icepool。
- **看不到 17 个工具 / 看不到 dnd_notes_* 或 dnd_bqs*** → 插件没加载上：检查 profile `package.json` 的 `dependencies`
  与 `bundles`，重启 DSH，再跑 `node selftest.mjs`。
- **想更新规则库** → 换掉 `data/rules.sqlite`（同结构）即可；引擎按 mtime 热重载。
- **想把笔记库换位置** → 设 `DND_WORKBENCH_NOTES_DIR`，或者直接搬 `notes/`（默认就跟着插件走）。


---

## 11. 海豹骰（SealDice）接入：自动查书扩展

同一套 `core/`、`data/rules.sqlite`、`notes/library` 也给海豹骰用 —— 包内附带了一个海豹 JS 扩展和一个小小本机查书桥。

### 11.1 为什么需要桥

海豹骰的 JS 扩展跑在 goja 里，没有 Node 的 `fs` / `node:sqlite`，读不了 168 MB 的 `rules.sqlite`。所以：

```
海豹骰 JS 扩展 (sealdice/dnd-workbench.js · 用 fetch)
   │  GET http://127.0.0.1:8787/search?q=火球术
   ▼
本机查书桥 (sealdice/bridge/server.mjs · Node ≥ 22.5)
   │  import ../../core/tool-specs.mjs
   ▼
core/  →  data/rules.sqlite (v3-hybrid 三轨检索)  +  notes/library (507 篇)
```

- 桥默认只监听 **127.0.0.1:8787**，**没有口令** → 不要改成 `0.0.0.0`，也不要转发到公网。
- 桥调用的就是 DSH 那 17 个工具背后的同一套引擎：`dnd_search` / `dnd_get_entry` / `dnd_filter` / `dnd_facets` / `dnd_notes_*` / `dnd_bqs*`，所以查到的结果完全一致。
- 没有 Gemini Embedding 时，桥内部同样自动退回 **local-only**（精确标题 + FTS5 BM25 两轨，见第 6 节），照常能查。
- **`.bqs` 交互查书状态机**（`core/v2-command.mjs`）：只搜标题 → 编号列表 → 序号打开 → 翻页 → 整页全文 → 类别，会话状态按群/私聊隔离、30 秒无操作自动清空。DSH 侧也新增了 `dnd_bqs`（交互）与 `dnd_bqs_batch`（agent 批量/筛选），模型可复刻同一套查书方法。

### 11.2 三步接入

1. **启动桥（常驻）**——在插件根目录（`package.json` 所在目录）：

   ```
   node sealdice/bridge/server.mjs
   ```

   看到 `[dnd-workbench 海豹查书桥 v1.5.0] 已启动：http://127.0.0.1:8787` 即可。
   换端口：`DND_BRIDGE_PORT=8788 node sealdice/bridge/server.mjs`（也认 `DND_WORKBENCH_BRIDGE_PORT`）。
   要常驻就挂到计划任务 / pm2 / systemd / 开机脚本。

2. **上传海豹 JS 扩展**：海豹 WebUI → **扩展功能 → JS 扩展 → 上传插件** → 选 `sealdice/dnd-workbench.js` → 点 **重载 JS**。
   若扩展没有被自动启用：在群里发 `.ext dnd-workbench on`（以你的海豹指令前缀为准，默认 `.`）。

3. **在群里用**：

   | 指令 | 作用 | 例子 |
   |---|---|---|
   | `.bqs <关键词>` | **内置交互查书**：搜标题 → 编号列表 → 序号打开 → 翻页 → 全文 → 类别；`.不全书` 同义 | `.bqs 火球术` → `.bqs 1`（或直接打 `1`） |
   | `.bqs 页 <N>` / `.bqs 全文 [关键词或段号]` / `.bqs 类别` / `.bqs` | 翻页 / 整页正文 / 可搜类别 / 当前位置 | `.bqs 全文 火球术` |
   | `.dnd查 <关键词>` | 查书（v3 三轨混合检索，top 5，第 1 条带正文） | `.dnd查 火球术` |
   | `.dnd查书` / `.dnd搜` | 同 `.dnd查` 的别名 | `.dnd查书 巨武器战斗` |
   | `.dnd读 <标题或 id>` | 读完整原文 | `.dnd读 火球术`、`.dnd读 id=01_核心规则2024/玩家手册2024/00180` |
   | `.dnd筛 key=value …` | 结构化筛选（`kind` 必填） | `.dnd筛 kind=怪物 habitat=沼泽 crMin=1 crMax=6 max=10` |
   | `.dnd笔记 <关键词>` | 搜 507 篇起步经验笔记 | `.dnd笔记 专注 召唤` |
   | `.dnd状态` | 查书桥状态（版本 / 17 工具 / 笔记篇数） | `.dnd状态` |
   | `.dndwb` | 指令帮助 | `.dndwb` |

   `.dnd筛` 可用键：`kind` `habitat` `cr` `crMin` `crMax` `creatureType` `size` `spellLevel` `spellSchool` `spellClass`
   `spellSave` `itemRarity` `itemAttune` `itemCategory` `book` `bodyContains` `tagParent` `tagChild` `field` `value` `max`。

**改桥地址**：WebUI → 扩展功能 → JS 扩展 → dnd-workbench → 设置 → `bridgeUrl`（默认 `http://127.0.0.1:8787`）。

**自检**：`node sealdice/selftest.mjs` —— 临时在 18787 端口起桥 + mock 海豹运行时，逐条跑全部指令（不需要联网 / 不需要真实海豹）。
更详细的架构、排错和海豹侧文件说明见 `sealdice/README.md`。

### 11.3 让海豹骰接入 LLM（可选，基于开源 aiplugin4）

目标：**在 aiplugin4 的模型配置里填好 OpenAI 兼容网关 + 密钥，海豹骰就能自己调用本插件内置的 17 个工具**。
本插件不再自己造 LLM 循环，直接复用社区成熟的开源项目 [aiplugin4](https://github.com/error2913/aiplugin4)（MIT；单文件海豹 JS 扩展；天然支持 OpenAI 兼容网关、密钥、函数调用、MCP、Skills 等）。本包**不内嵌** aiplugin4，请到其仓库下载。

1. **安装 aiplugin4**：到 [aiplugin4 Releases](https://github.com/error2913/aiplugin4/releases/latest) 下载 `aiplugin4.js`（本文按 v4.31.0 验证；更高版本接口向后兼容），在海豹 WebUI → 扩展功能 → JS 扩展 → 上传插件 → 重载 JS。
2. **填网关 + 密钥**：WebUI → JS 扩展 → 插件设置 → `aiplugin4` →「模型」→ 模型配置（一份 JSON），填 `baseURL` 和 `apiKey`。最小示例（字段以 aiplugin4 当前版本说明为准；网关可换成任意 OpenAI 兼容端点）：

   ```json
   {
     "version": 5,
     "providers": [
       {
         "api": "openai-completions",
         "baseURL": "https://api.deepseek.com/v1",
         "apiKey": "sk-xxxx",
         "models": [
           { "id": "flash", "name": "deepseek-v4-flash", "kind": "text" }
         ]
       }
     ],
     "purposes": { "chat": ["flash"], "summarization": ["flash"], "judge": ["flash"] }
   }
   ```

3. **本扩展自动注册工具（不用配置）**：本包新版 `sealdice/dnd-workbench.js`（上传并「重载 JS」）检测到 `globalThis.aiplugin4` 后会：
   - 从查书桥 `GET /tools` 拉 17 个内置工具的 JSON Schema，用 `aiplugin4.registerTool()` 注册为 `dnd_search` / `dnd_filter` / `dnd_get_entry` / `dnd_facets` / `dnd_notes_search` / `dnd_bqs_batch` / `dnd_dpr_and_dice` / `dnd_build_guide` / `dnd_pc_audit` 等 17 个函数；
   - 注册系统提示词段 `ext:dnd-workbench:guide`：先查经验笔记 → 再查全书原文 → 数值以工具为准 → 回答带书名/页码/条目 id → 新结论写回笔记；
   - 模型触发 function calling 时，走桥 `POST /call` → `callDndTool()`，和 DSH 侧同一套引擎、同一份数据（含全部数值/构筑工具）。
4. **确认接入成功**：群里发 `.dnd状态` 或 `.dndai`，看到「LLM 接入（aiplugin4 v4.31.0）：已注册 17/17 个 dnd_* 工具」即可。之后直接和骰娘聊 D&D 问题，它需要时会自己查笔记/翻书/筛怪/算账。

说明：
- **不装 aiplugin4 不影响**：扩展照样作为普通查书指令（`.bqs` / `.dnd查` …）工作；装了之后自动升级为 LLM 查书专家。
- **加载顺序不限**：本扩展启动后每 2 秒重试一次（约 10 分钟）；桥或 aiplugin4 晚起来也能自动补注册。`.dndai` 查看状态并发起一次尝试；`.dndai 重试` 强制清零退避并重新排程。
- `dnd_bqs` / `dnd_bqs_batch` 的会话 key 由扩展自动按群聊/私聊注入（`ai:group:<id>` / `ai:private:<id>`），不同群不串列表。
- aiplugin4 默认把外部工具加入会话工具列表（不在其「默认关闭/禁止」名单中）；若误关过，用 aiplugin4 自己的 `.ai tool` 命令打开。
- **网关 / 密钥填在哪里**：填在 aiplugin4 自己的「插件设置 → 模型 → 模型配置」JSON 里（`baseURL` + `apiKey`），**不是**本插件的设置页（本扩展设置只有 `bridgeUrl`）。本包不内嵌 aiplugin4，也不代管它的 Key。
- **调用方式（重要）**：aiplugin4 v4.31.0 默认开启原生函数调用（「切换为提示词工程」= 关）时，模型直接看到的只有 `list_tools` / `search_tools` / `call_tool` 三个元工具；模型会先 `search_tools({name:"dnd_search"})` 拿参数，再 `call_tool({name:"dnd_search", arguments:{query:"火球术"}})` 执行——本扩展注册的 17 个 `dnd_*` 工具都在可调用表里。扩展的提示词段已明确这条调用路径；若你在 aiplugin4 改为提示词工程模式，则按它的提示词格式调用。
- 人设、触发词、上下文记忆、限额等全部归 aiplugin4 管；本插件只提供工具与那段工具使用提示。
- 新增桥端点：`GET /tools`（17 个工具的 name / description / inputSchema）、`POST /call`（`{"name":"dnd_search","args":{"query":"火球术"}}` → 文本）。只有本机 `127.0.0.1` 可访问，和原有接口同级（无口令，别暴露公网）。

### 11.4 不冲突说明

- 海豹**内置**的 `.find` / `.查询` 已有 D&D 资料（DicePP 整理，5e 2014 内容）—— 本扩展**不替换、不覆盖**，指令名避开
  `.dnd` / `.dnd5e` / `.find`（内置 `.dnd` 是掷属性，`.dnd查` 是我们的）。
- 本扩展的差异化：**D&D 2024（5.5e）专属中文全书** + 结构化筛选（CR/栖息地/环阶…）+ **507 篇起步经验笔记** + 与 DSH 共用同一份库。
- 社区中已有一些偏「法术/施法辅助」的海豹 D&D 扩展（如 5eSpells，Deno 后端；sealdice-Enhanced-DnD 偏物品/金币管理），
  少数功能有重叠（都能查法术），但数据版本、覆盖范围、筛选、笔记库和数值工具都不同。

---

## 12. 许可

- 代码：MIT（见 `LICENSE`）。
- 规则数据：D&D 2024 中文规则书整理（玩家手册 2024 / 城主指南 2024 / 怪物图鉴 2025 等），仅供个人跑团查阅；
- 507 篇笔记：古宫花在 QQ 群日积月累的共享资料库导出（2026-12-16）；
- 分发时请连同 `data/` 与 `notes/` 原样带上（它们才是最有价值的部分）。


## 群聊 / AI-PL 托管与省钱模块（内置，全部集中在 `.env`）

除 17 个 `dnd_*` 工具（可自动注册到 `aiplugin4`）外，本仓库还在 `runtime/` 与海豹桥（`.aipl`）中内置了完整的群聊 AI 托管生态，开箱复刻日常跑团与查书工作流：

| 配置项 | 默认值 | 说明 |
|---|---|---|
| `PERSONA_ENABLED` | `true` | **3 层可移植人设模板**（身份与风格 / 工具铁律 / 场景记忆），支持 `PERSONA_NAME`、`PERSONA_STYLE` 或 `PERSONA_FILE` 自定义 |
| `BRAIN_MOUTH_SPLIT_ENABLED` | `true` | **脑口分离**：自动隐藏 `<thought>...</thought>` 内心推演，只把自然台词和规则结论发到群聊 |
| `SILENT_GATE_ENABLED` | `true` | **静默守卫 + 滚动消息合并**（省钱模块，详见下方完整自定义说明） |
| `MULTI_GROUP_ISOLATION_ENABLED` | `false` | **多群隔离**：按群号隔离对话记忆与战术卡（默认关闭，多团并行时可按需开启） |
| `FVTT_BRIDGE_URL` | 空 | 可选：填入 `fvtt-bridge` 海豹桥地址（如 `http://127.0.0.1:8788`）后，`.aipl` 会自动联动 20 个 `fvtt_bot_*` 战斗工具 |

### 静默守卫（Silent Gate）完整可自定义说明

静默守卫用于过滤群内无关闲聊，避免每条消息都唤醒昂贵主模型，且**所有环节均可按群风自由定制**：

- **自定义判定模型（`SILENT_GATE_MODEL`）**：可指定任意廉价小模型（如 `deepseek-chat`、Flash/Mini 系列）专职守门，主模型只负责真正需要查书或 RP 的回复；留空则继承共享 `LLM_MODEL`。
- **自定义判定提示词（`SILENT_GATE_PROMPT` / `SILENT_GATE_PROMPT_FILE`）**：既可在 `.env` 直接写单行规则，也可指向外部 Markdown/TXT 提示词文件（如定义“只放行规则提问与点名”、“禁止打断玩家私下对戏”等），优先级高于内置默认模板。
- **自定义零开销直通关键词（`SILENT_GATE_ALWAYS_PASS_KEYWORDS`）**：逗号分隔（默认 `@,aipl,轮到你,先攻,豁免,检定,回合,查书,规则`），命中后直接放行唤醒主模型，**0 Token 守卫开销**。
- **自定义滚动消息合并窗口（`SILENT_WAKE_DELAY_SEC` / `SILENT_WAKE_MAX_WAIT_SEC`）**：群友连续刷屏发多条消息时自动合并成 1 次唤醒（默认停顿 15 秒触发、最长不超过 120 秒），进一步省钱防打断。

## 统一配置与向量检索说明

- 复制 .env.example 为 .env 即可统一管理查书桥端口与可选 LLM 网关（与 vtt-bridge 的 .env 字段完全兼容，支持共用或按插件分用）。
- **先查笔记，没有再查书**：内置资料库已打包 **507 篇** 实战积累的规则/构筑/裁定经验笔记，默认优先检索笔记，未命中再翻全书原文。
- **关于向量模型（选开，默认关闭）**：根据创作者实测，在中文 D&D 规则书检索中开启向量模型反而会降低查书准确度与效率，因此 .env.example 中已默认注释关闭；普通用户直接用本地精确标题 + FTS5 BM25 即可，如确实想尝试可自行取消注释测试。

## 致谢（Acknowledgements）

本仓库的数据整理、工具协议与多端生态离不开以下优秀的团队与开源项目，特此致谢：

- **D&D 5e / 2024 不全书制作团队（5e 不全书）**：感谢不全书制作与翻译团队长期整理和维护高质量的中文 D&D 规则书、法术、专长、职业、怪物与魔法物品资料。
- **怕辣精灵** 等中文 D&D 社区攻略与规则整理者：内置经验笔记库收录并整理了来自社区的优质规则辨析与实战构筑经验。
- **[aiplugin4](https://github.com/baiyu-yu/plug-in)**：海豹骰生态通用 LLM 宿主插件，提供了 globalThis.aiplugin4.registerTool 工具注册接口与统一 OpenAI 兼容模型配置规范。
- **[SealDice（海豹骰）](https://github.com/sealdice/sealdice-core)**：提供 TRPG 骰娘核心与 goja JS 扩展运行时。
- **DeepSeek Harness (DSH) & Model Context Protocol (MCP)**：提供插件运行与跨客户端工具调用标准。

- **AI 编程助手**：本项目的设计、代码实现与文档整理过程借助了 Gemini 与 DeepSeek 等 AI 助手协同完成。

> **免责与版权声明**：本仓库及附带规则数据仅供个人桌面跑团与学习交流使用，D&D 规则与设定版权归原版权方（Wizards of the Coast）及各中文译者/整理团队所有；请支持正版规则书。
