# 资料 · GPT-Ada（2026-12-21）

OpenAI 2026-12-21 官宣的「Voyager」计划首款模型，名字取自 Ada Lovelace。系统卡是《Addendum to GPT-6.3 Astra System Card: GPT-Ada》——与 GPT-6.3 Astra（6.3a）同一条线。

- 定位：**只给受邀企业/研究机构的有限预览**，不向公众或 Plus/Pro 开放；价格未公布；经 Codex、OpenAI API 与合作平台接入。
- 模态：输入 text / images / audio，输出 text。
- 安全分级（Preparedness Framework）：网络安全 Critical、生物化学 High、AI 自我改进 High；OpenAI 称防护最强。
- 强项：芯片/RTL 设计、GPU kernel、机器人、科研、超大规模软件工程。

几个已公布的数字（均出自官方材载，二手转述需核原页）：
- 从文字规格从零设计乱序执行 64 位 RISC-V（RV64GC）CPU，最高推理强度下 90% 设计通过全部标准；通过设计的平均估算吞吐为参考核心 5.0×（6.3a 2.1×、6.2 Astra 1.6×）。
- SemiAnalysis 的 GDPx 芯片设计基准 37.1（Claude Fable 5.2 为 15.6，用 Max 推理）。
- 智能体团队用它把 Codex 里 6.3a 的吞吐提高 30%+。
- 约 70 个智能体两天写出 37.5 万+ 行 Rust 的 JavaScript 引擎（最终成果也用了别的模型）。
- ForecastBench 824 题回测，预测误差比市场共识低 14.5%。

与 6.3a 的关系：不是替代，是同一代安全上限下更专精、分发渠道限邀的版本。6.3a 是 2026-12-11 发布的公开旗舰（API 每百万 token 输入 $8、缓存输入 $0.40、输出 $40）。OpenAI 说计划把 Voyager 部分能力下沉到公开模型，未给时间。

来源：https://openai.com/index/voyager/ ｜ 系统卡 https://deploymentsafety.openai.com/gpt-ada ｜ 6.3a https://openai.com/index/introducing-gpt-6-3-astra/

**未读到、别补的**：6.3a 在 GDPx 的具体分数、GPT-Ada 的 token 单价、云伙伴名单、公开发布时间表。

（2026-12-21 群 5AB06741 多多良小橙 问起，咱联网查回来的。）
