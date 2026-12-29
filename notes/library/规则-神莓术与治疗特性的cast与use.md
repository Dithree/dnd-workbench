# 神莓术能不能点亮某个治疗特性：只看触发动词是 cast 还是 use

查于 2026-12-14（私聊 7DF63520 雪绒花开 问牧人结社独角兽精魂；群 39397A0C 镜 追加要求把外网调研一并写进来）。
**这份是「神莓术 × 任何治疗触发特性」的总表 + 调研底稿。** 具体某条特性的落地细节见各分篇（生命门徒 → `规则-生命门徒与神莓术.md`；牧人结社 → `规则-牧人结社与2024召唤物.md` 第 ④ 节）。

## 一句话尺子

**拿神莓术去套任何「治疗加成 / 治疗触发」特性，第一步不是看数值，是看那条特性的动词写的是 `cast`（施展）还是 `use`（使用）。**

神莓术的事实：施法当场只造出十颗莓，**没有任何生物回血**。回血发生在之后某个人花一个附赠动作去啃，那一刻既不是 casting，也不是「你用那个法术位施法」。

原文明文（玩家手册2024，一环）：「10 颗浆果出现在你手里……一名生物可以用一个附赠动作吃下一颗浆果。吃掉一颗浆果者恢复 1 生命值……法术结束时还没有被吃掉的浆果会消失。」

## 判法总表

| 触发动词 | 判定 | 例子 |
|---|---|---|
| `whenever you **use** a spell to restore hit points` | **能**。吃莓属于 use a spell | 2014 生命门徒 Disciple of Life。SAC 明判每颗 4 点（一环十颗共 40），社区叫「生命莓 Lifeberry」 |
| `When a spell you **cast with a spell slot** restores HP`（中译「消耗法术位施展法术的**回合中**」） | **不能** | 2024 生命门徒。时点被锁死在施法当回合，等于掐掉 Lifeberry |
| `When you **cast** a spell that restores hit points` | **不能** | 受祝治疗者 Blessed Healer。RPG.SE 采纳答案（38 票）判不会 |
| `if you **cast** a spell using a spell slot that restores hit points` | **倾向不能** | 牧人结社·独角兽精魂（XGE） |

## 官方层面：一片空白（2026-12-14 外网调研）

**① SAC（《贤者谏言汇编》v2.7，2021-12-13 版，23 页）里没有任何 Unicorn Spirit 条目。** 与神莓术相关的问答只有一条，判的是生命门徒，原话：

> "If I'm a cleric/druid with the Disciple of Life feature, does the goodberry spell benefit from the feature? Yes. The Disciple of Life feature would make each berry restore 4 hit points, instead of 1, assuming you cast goodberry with a 1st-level spell slot."

**这条能从三个方向误用，都得堵住：**
- 它授权的动词是 **use a spell**，不是 cast。精魂写的是 if you **cast** a spell using a spell slot。
- 原文一个字没提独角兽精魂，不能平移到别的特性上。
- 那 4 点是生命门徒给的加值，不是神莓术本身变强。

SAC 开篇还写明：团队成员的公开表态（含推文）**不是**官方裁定，只是建议。

**② XGtE 勘误 v1.0（2020-04，自第 4 印起）八条改动，一条也没碰牧人结社。** 全文改动只有：Path of the Ancestral Guardian 三处 d8→d6、Arcane Shot 删掉 magic、Research 100gp→50gp、Talking Doll 加 observable、Healing Spirit 追加回血次数上限、Holy Weapon 30 feet of you→30 feet of the weapon、Life Transference 伤害不可减免、Mind Spike 1d6→1d8。
→ **Unicorn Spirit 自 2017 年出版以来一字未改。**

**③ 没有任何一条 Crawford 推文谈「独角兽精魂 × 神莓术」。** 多组关键词都试过。唯一沾边的是 2018-01-12 那条，说的是「独角兽精魂的回血**不是法术效应**，所以生命门徒不加强它」，谈的是加强、不是触发。

**所以：凡是有人说「官方判过可以」，那是编的，可以让他拿出处。**

## 社区实况（都查过原帖）

**主流判「不触发」，宽松派最多「施法瞬间触发一次」，没有人支持「每颗触发一次」。**

- **RPG StackExchange 149358**（本题原题，2019-06-05，5k 浏览，采纳答案 13 赞）标题直译是「**大概不能，但灰区够大，可以放**」。原话：「精魂要两个条件：德鲁伊必须施展非戏法法术；该法术必须给某个生物回血。神莓术是一环，满足第一条，**但它不给任何生物回血，它只是造出莓子**。」同一答案里的平衡理由：「让第一颗莓触发就已经和别的一环治疗法术持平；**让每颗莓的消耗都触发，肯定不行**。」
  - 另一个答案（Fie）：「不。是那个**法术**不给生物回血。」——神莓术的效果是产莓，跟治疗之灵那种「治疗本身就是法术效果」不同。
  - 第三个答案（2 赞，反方立场）：把句子读成「若你用法术位施展的某个法术回血……」，主张触发的是治疗这个**事件**而不是施法动作。他自己承认无法确定哪种读法更对。
- **D&D Beyond 论坛长帖（2022-04，四页）** 五五开。反对派最清楚的一句：「触发精魂必须**施法**，而施放神莓术不产生任何治疗，吃莓又不是施法。」放行派（Aethelwolf）的算法也是「施法瞬间立刻给光环内人回你德鲁伊等级的血，然后每颗莓各 1 点，**跟生命门徒的 whenever you heal 不是同一个触发点**」。
- **EN World（2020-09-15）**：提问者的框架是「既然 SAC 判生命门徒配神莓成立，那精魂照同样逻辑是不是也该成立」。帖里算出放行「每颗触发」有多离谱：2 级每人一颗 9 点、四人合计 90 点；5 级一颗 21 点、合计 210 点，只要一个一环位加一次短休恢复的图腾。
- **Giant in the Playground**「Goodberry Shenanigans」同一套三问（每颗 / 只施法一次 / 都不）。原文页被反爬拦下，只能引检索摘要，别拿它当证据用。
- **Reddit r/dndnext 与 r/3d6** 同样 403，只能引摘要：一派认为「施法时就该全队回德鲁伊等级」，另一派 DM 放行治疗之灵后续回合也放神莓。**这两条只有摘要，没读到正文，引用时要说清。**

## 给 DM 的口径

- 按书读：**cast 型不触发，use 型触发。**
- 想放行，上限是「**一次施法触发一次**」，回血另算、不并入法术本身。
- **绝不要放成「每颗莓触发一次」**：4 人队 2 级德鲁伊一环就是 10×4×2 = 80 点，还能拆在 24 小时里分次引爆，5 级变 200 点。两个社区都指出这不可能是设计意图。
- 生命门徒 × 神莓那个 2014 的旧口径（每颗 4 点、十颗 40）**只对 2014 文本有效**；2024 把「施法当回合」写进明文，等于堵上了，见 `规则-生命门徒与神莓术.md`。

## 运维意见与本条的效力（重要）

2026-12-14 回执号 21，运维倾向「独角兽精魂**可以**被神莓术触发」，理由是「同时」指施展法术的同时，且原文没要求当场回血；但他本人说不能完全确定，让咱去查外网。

查下来的结果就是上面这些：**没有官裁，RAW 与社区主流都倾向反方。** 所以这条**不能当定论**，笔记里两边都摆着，上桌以 DM 为准。

## 出处

- SAC v2.7 全文 PDF：https://media.wizards.com/2020/dnd/downloads/SA-Compendium.pdf
- XGtE 勘误 v1.0 PDF：https://media.wizards.com/2020/dnd/downloads/XGtE-Errata.pdf
- RPG.SE 149358（本题原帖，「大概不能，但灰区够大」）：https://rpg.stackexchange.com/questions/149358/
- RPG.SE 84800（受祝治疗者 + 神莓，cast vs use 关键类比）：https://rpg.stackexchange.com/questions/84800/
- RPG.SE 84784（Lifeberry 官裁引用）：https://rpg.stackexchange.com/questions/84784/
- D&D Beyond 论坛：https://www.dndbeyond.com/forums/class-forums/druid/138643-whats-the-interaction-between-goodberry-and-the
- EN World：https://www.enworld.org/threads/goodberry-unicorn-spirit-circle-of-shepherd-feature.674797/

## 谁都能吃，但没人能代喂（2026-12-16 群 7DEBBEB9 补记）

原文：「一名生物可以用一个附赠动作吃下一颗浆果。吃掉一颗浆果者恢复1生命值，且一枚浆果就可以满足该生物一整天的营养需求。」

- **不限施法者**：任何生物都能吃掉它，别人吃同样回血。
- **没有代喂条文**：对比治疗药水（玩家手册2024 › 装备）明写「以一个附赠动作，你可以喝掉它或将它喂给位于你5尺内的其他生物」；神莓术没这句。
- 所以群里那句「不能别人喂」实际卡在**附赠动作**：0 血昏迷的队友拿不出附赠动作，喂不进去。

## 月镰 Moon Sickle × 神莓术（2026-12-17 群 65EFF78C Dai 问）

月镰（塔莎的万事坩埚 › 魔法物品 › 魔法物品详述 › 非普通，需德鲁伊或游侠同调）原文：「当你持握这把镰刀，施展一道恢复生命值的法术时，你可以骰一枚d4并将所得结果加入回复的生命值中。」

- 动词是「施展……时」= cast 型，跟 2024 生命门徒、独角兽精魂同一类，**不是** 2014 生命门徒的「use a spell」。按书读：不触发（触发点锁在施法当刻，神莓术施法那一刻没有任何生物回血）。
- 就算 DM 放行，原文只说「骰一枚 d4」一次，不是每颗各骰一颗；说成每颗 +d4 比 2014 生命莓（每颗 4）还离谱。
- 对照：2014 生命门徒 use a spell → SAC 判每颗 4（1+2+1）；月镰 ≠ 那条。

## 英文原文四条（2026-12-17 群 65EFF78C Dai 要）

**SAC（贤者谏言汇编）Goodberry × Disciple of Life：**
> If I'm a cleric/druid with the Disciple of Life feature, does the goodberry spell benefit from the feature? Yes. The Disciple of Life feature would make each berry restore 4 hit points, instead of 1, assuming you cast goodberry with a 1st-level spell slot.

**PHB 2014 生命门徒（Cleric › Life Domain, p.60）：**
> Disciple of Life. Also starting at 1st level, your healing spells are more effective. Whenever you use a spell of 1st level or higher to restore hit points to a creature, the creature regains additional hit points equal to 2 + the spell's level.

**月镰 Moon Sickle（塔莎的万事坩埚 › 魔法物品）：**
> When you cast a spell that restores hit points, you can roll a d4 and add the number rolled to the amount of hit points restored, provided you are holding the sickle.

**神莓术 Goodberry，PHB 2014（p.246，1st-level transmutation，1 action，Touch，V/S/M 槲寄生，Instantaneous）：**
> Up to ten berries appear in your hand and are infused with magic for the duration. A creature can use its action to eat one berry. Eating a berry restores 1 hit point, and the berry provides enough nourishment to sustain a creature for one day.
> The berries lose their potency if they have not been consumed within 24 hours of the casting of this spell.

**神莓术 2024 版（本地中译全文，英文整段未核到权威页）：** 10 颗浆果出现在你手里……一名生物可以用一个附赠动作吃下一颗浆果。吃掉一颗浆果者恢复 1 生命值……法术结束时还没有被吃掉的浆果会消失。
已核到的英文片段："Ten berries appear in your hand and are infused with magic for the duration. A creature can take a Bonus Action to eat one berry."

版本差异：2014 吃莓是 use its action、距离 Touch、瞬发；2024 改成附赠动作、距离自身、持续 24 小时、学派由变化改咒法。
