# DeepSeek Harness（dsh / DSHA）在安卓上怎么跑

2026-10-31 查明白的，给「没有电脑、想装手机版」的小白用。

## 结论先摆

- **官方没有安卓版。** 官方只有 Windows / macOS 桌面版，加 `npx @deepseek-ai/dsh web` 这条 Web UI 路线。手机上跑全靠社区打包。
- **全部路线都不需要 root。** 涉及特权的只有「让 AI 操作手机」那一步，用 Shizuku（ADB 授权）或无障碍，跟 root 不是一回事。
- 它**不做本地推理**，模型还是走 API，得填 API Key。手机只是执行环境。新人最容易在这儿误解。

## 路线与难度

| 路线 | 例子 | 门槛 | 难度 |
|---|---|---|---|
| 一体化 APK（内置 Ubuntu + Node） | DSHA（Android 11+/arm64，约 280MB，内置 Ubuntu 24.04 / Node 24 / pnpm，proot，带插件市场和设备桥） | 装完等它解压 | ★ |
| 一体化 APK（Flutter 壳 + 内置环境） | DSH Go（Android 8+，本机 PRoot，或 SSH 连电脑） | 预留约 1GB | ★ |
| 其他社区 APK | 原生壳 + Shizuku/无障碍的那些 | 生态散、更新不齐 | ★★ |
| Termux 补丁层 | 给上游打 patch 让 node-pty/koffi 跑在 Bionic 上，自带预编译包 `dsh-termux-full.tgz` | 要会敲命令，且 Termux 必须是 F-Droid 版 | ★★★ |
| 远程/云端（最稳） | 电脑或 VPS 上跑 `npx @deepseek-ai/dsh web`，手机浏览器访问；或 SSH 连过去 | 要有另一台机器 | ★★ |

## 小白推荐路径（DSH Go）

1. 确认机型：看 Android 版本，选 **arm64** 包（近年手机基本都是；没有 32 位 ARM 构建）。
2. 去 **GitHub Releases** 下 `dsh-go-<版本>-arm64.apk`。**别下 "Source code (zip)"**，那是源码不是安装包。别去聚合下载站，有改包风险。
3. 允许「安装未知来源应用」，装上打开。
4. 首次启动选「在本机安装运行环境」，等它解压 Ubuntu + Node + dsh（约 1GB，第一次很慢）。
5. 填 DeepSeek API Key（第三方中转也行）。
6. 加进电池白名单，否则国产 ROM 省电策略会杀后台。

想要完整 Linux 环境和插件生态就换 DSHA：装 APK → 首次启动自动跑「解压 → 基础工具 → Node → pnpm → dsh → 补丁」→ 主页点启动 → 进 Web UI 配模型。

## 为什么必须第三方移植

dsh 是为 glibc 的 Linux 编译的（Node 24.9+）。安卓是 Bionic libc，直接跑会栽在三处：原生模块 node-pty / koffi 编不过；`link(2)` 被 SELinux 拦；前端按桌面宽屏排版。

## 必须提醒的限制

`bubblewrap` 沙箱在 Android 上被 sepolicy 挡死，所以手机端 agent 执行 bash 时**没有额外沙箱隔离**，这也是官方不建议长期在手机上跑 agent 的原因。

## 易混点

`dsh` 和 Linux 自带的 `dsh`（distributed shell）完全不是一个东西。

## 附：「黑猫」是啥（有人问过要不要用）

安卓圈里单独说「黑猫」有两个常见所指，都跟 dsh 无关：

- **黑猫盒子**（玩机/多开圈）：安卓里的虚拟安卓系统，主打游戏多开、息屏挂机、一键新机、文件互传。包名 `com.meiduochen.pro`，约 300MB，Android 7.0+，官网 heimao.top。标称免 root，但白拿权限那条路要装「黑猫盒子助手」走 开发者选项 → 无线调试 + 配对码（本质是 ADB 授权）。是整机级虚拟化，**不是 Linux、没有终端形态**。
- **黑猫投诉**（大众语境）：新浪的消费者维权平台，跟技术栈零关系。

**所以：安卓跑 dsh 不需要「黑猫」这样的中间容器。** proot 那一层已经内置在 DSHA / DSH Go 里，或者由 Termux 自己提供。硬要在黑猫盒子里跑，等于真机 → 虚拟安卓 → 里面再装 Termux → 再 proot，三层损耗，而且黑猫自己就有虚拟机进程冻结策略，dsh 要常驻 node 进程和 pty，被外层掐掉就是断线，还多一层黑箱排查。收益为零。

（注：检索服务那轮不稳定，准确说法是「没找到任何证据」，不是「确证不存在」。）
