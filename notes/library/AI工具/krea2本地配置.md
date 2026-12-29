# Krea 2 本地部署配置（2026-12-16 查）

官方：Krea.ai，2026-06-22 开放权重，12B DiT（flow matching）。只放了两个 checkpoint：**Krea-2-Turbo**（日常出图，蒸馏）和 **Krea-2-Raw**（训 LoRA/微调用基座）。网页端的 Medium/Large 没开源。HF 仓库 gated，需同意 Krea 2 Community License（年收入<$100万且席位<50 才免费商用，且强制内容过滤）。配套：文本编码器 Qwen3-VL-4B，VAE 用 Qwen-Image 的（0.25G）。

**官方没有公布最低显存**，下面都是社区按权重大小 + 实测推的：

| 精度 | 显存 | 例子 |
|---|---|---|
| BF16 | 权重 24–26G，要 32G+ | 5090 32G / A6000 / A100 |
| FP8 scaled（官方推荐） | 24G 舒适，16G 可行下限 | 4090/3090、5080 16G（要 offload） |
| GGUF Q4_K_M | ~7.9G 权重，10–12G 显存 | 3080 12G |
| GGUF Q3_K_M | ~6.3G | A2000 8G（有人跑通 1024²） |

- 量化不提速（扩散不受显存带宽限制，5090 上 3.91–8.93bpw 都 ~0.67 s/步），只省显存。
- 系统内存：FP8 配 32G；BF16 或 2K 配 64G。硬盘：FP8 Turbo 套装约 19G，BF16 ~35G，Q4 ~13.5G。
- 速度（1024² Turbo 8 步）：5090 端到端 5–6 秒；4090/3090 社区口径 ~15 秒；官方「2K 约 2 秒」是厂商话。
- ComfyUI 0.26+ 原生支持（UNETLoader + CLIPLoader type=krea2 + VAELoader），无需自定义节点；GGUF 要 ComfyUI-GGUF（某些 krea2 标籤的 GGUF 要修补版 fork）。采样：8 步、CFG 关、euler/simple、shift 1.15。
- 官方推荐分辨率 2048²（1K 偏软）。Raw 用 52 步 cfg 3.5。
