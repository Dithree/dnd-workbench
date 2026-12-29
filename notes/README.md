# dnd-workbench 经验笔记库（shared notes library）

本目录是 **dsh-dnd-workbench** 自带的经验笔记库：`library/` 里是 **375 篇 Markdown 笔记**（文件名就是篇名）。
它的核心用法是：**把对话里总结出来的结论/踩过的坑，存成一篇篇经验；下次遇到同类问题，
先查经验，再查书**。

- 体积：375 篇 / 约 1.12 MB（含 2026-12-17 新增 15 篇 `优化2024-*.md` 果园 `board=1550` 2024 职业与专题攻略）。
- 来源：2026-12-16 全量导出整理的共享规则笔记库（360 个 `.md`）。
  内容是人设「古宫花」在 QQ 群里日积月累的 D&D 2024 规则笔记（规则判定、数值、法术、怪物等）。
- 路径：`<插件根目录>/notes/library`（`core/notes-engine.mjs` 里的 `NOTES_LIBRARY_DIR`，可用环境变量
  `DND_WORKBENCH_NOTES_DIR` 覆盖；默认随插件走，不用任何绝对路径）。
- 读取 / 搜索 / 写入都走 `core/notes-engine.mjs`，DSH 与 Antigravity 用的是同一个目录、同一份代码 ——
  谁写进来的笔记，另一边的下一次 `dnd_notes_search` 就能搜到。

## 怎么用（也写在 `skill/SKILL.md` 里，模型会自动看到）

1. **先查经验**：遇到 D&D 问题，先用 `dnd_notes_search` 搜 2~3 个关键词（比如「专注 召唤」「跳跃 距离」）。
   命中就用 `dnd_notes_read` 读全文 —— **已有结论优先于重查书 / 重算**。
2. **再查书**：笔记里没有命中，才 `dnd_search` / `dnd_filter` / `dnd_get_entry`。
3. **解决后记一笔**：把这次总结的结论写回经验库 —— `dnd_notes_write`（**结论 + 为什么 + 出处**，一题一篇，
   用自己的话，不要整篇抄书；同名文件默认追加，`append:false` 才覆盖）。下次任何人再问，就会先搜到它。

笔记工具：`dnd_notes_search` / `dnd_notes_read` / `dnd_notes_write` / `dnd_notes_list`。
