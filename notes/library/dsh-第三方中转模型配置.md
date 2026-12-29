# dsh（DeepSeekRuntime）怎么接第三方中转站模型

2026-10-31 查明白的，群里有人要「精确到每个按钮」的流程。

## 资料来源与可信度

- 官方仓库：`github.com/deepseek-ai/deepseek-harness`（不是 deepseek-ai/dsh，那个不是）
- 官方文档站：`https://deepseek-harness.github.io/deepseek-harness/`（这站抓下来是空的 JS 站，抓不到正文）
- 咱实际读的：菜鸟教程「DeepSeekRuntime 模型配置」页 + 搜索引擎摘要。
  **所以下面的界面字段名是从教程页来的，不是咱从官方源码里核过的。** 报给用户时要说明来源。

## 界面路径

- 桌面版：左下角**账号菜单 → 设置 → 模型**
- Web UI（`npx @deepseek-ai/dsh web`，默认 127.0.0.1:3080）：浏览器打开终端打印的地址 → **设置 → 模型**
- 改完**下一次请求就生效**，不用重启。

## 三种提供方

| 类型 | 说明 | 凭据 |
|---|---|---|
| DeepSeek | 官方端点 | DeepSeek API Key |
| 目录提供方 | 已装目录里收录的厂商（Anthropic / OpenAI / Kimi / 智谱…），端点协议模型自动带 | 各家 Key；Bedrock 要 AWS 凭据+区域，Vertex 要 ADC 项目，Azure 要 api-version |
| 自定义提供方 | 自建端点 / 公司网关 / 中转站 | 手填 |

目录提供方的路由 id 约定：Anthropic=`anthropic`、OpenAI=`openai`、Kimi=`moonshotai`、智谱 GLM=`zai`。

## 自定义提供方：点「添加模型提供商」→「自定义模型 API」

表单字段：

- **Provider ID**：小写，永久标识。必填。请求、旧会话、模型默认值、凭据引用都认它，**不能改名**（要换名只能新建一个再删旧的）。
- **显示名称**：可选。
- **基础 URL**：端点 baseURL，必填。
- **API 协议**：三选一，一家只能选一种
  - `openai-completions`（OpenAI Chat Completions）← 中转站基本都选这个
  - `openai-responses`
  - `anthropic-messages`
- **凭据**：API Key。**只写**，保存后页面只收到脱敏描述符，真钥匙存在 `$DSH_HOME/.credentials.yaml`，配置文件里只留凭据引用。
  同名时**已存凭据优先于环境变量**。
- **模型**：至少一个。手打模型 ID；表单有「获取可用模型」，用当前填的 URL 和钥匙去问端点。端点不支持发现或 401 就手输。

拉出来的候选项只是草稿，**点保存才算存下**。存好后到新会话模型选择器里选它 → 成为新会话默认；已发过请求的老会话保留自己日志里的模型。

## 配置文件路径（重要，别写错地方）

`$DSH_HOME/profiles/<profile>/cordis.patch.yml`，Web 默认 profile 是 `web`。
桌面版用设置页的「打开配置文件」来定位。
**不要再往老的 `settings.yaml` 里写模型插件配置。**

```yaml
- id: llm-pi-ai
  config:
    providers:
      my-gateway:
        apiKeyEnv: GATEWAY_API_KEY
        api: openai-completions
        baseURL: https://gateway.example/v1
        models:
          - id: legacy-chat
          - id: vision-preview
            input: [text, image]
```

- 按 id 覆盖会**替换整条 config**，改已有文件时要保留同一插件下别的 provider 和字段。
- `input` 是模型级，省略则先继承目录声明，再回退路由的 `defaultInput`（默认只有 text）。
- DeepSeek 直连路由用的是 `inputModalities` 这个字段名（语义同 input），**不能把 pi-ai 的字段直接搬过去**。DeepSeek 把省略的模态当纯文本，且拒绝空列表。
- 内置提供方的单模型覆盖写在 `modelOverrides` 下，以模型 ID 为键。

## 中转站最常踩的兼容开关（都是 `compat.*`）

| 症状 | 配置 |
|---|---|
| 网关后的 DeepSeek 默认开思考 | `compat.thinkingFormat: deepseek`（off 档发 `thinking:{type:disabled}`，其他档发 enabled） |
| 网关拒绝 `role:"developer"` | `compat.supportsDeveloperRole: false` |
| 网关不认 `max_completion_tokens` | `compat.maxTokensField: max_tokens` |
| 想隐藏内置模型的推理档位 | `reasoningEfforts: false`（之后再选会报 UNSUPPORTED_REASONING_EFFORT） |

- 路由级 `compat` 是默认值，**模型级逐字段胜出**。
- **空值键（只写 `supportsDeveloperRole:`）会被拒绝，不是忽略。**
- 图片能力是「先声明后使用」：手打的模型默认纯文本，加图会在发送前被拒并点名该模型。要在模型选项里勾图片，或写 `input: [text, image]`。

## 报错对号

- `MISSING_CREDENTIAL` → 没存钥匙，或引用的环境变量不存在
- `UNKNOWN_MODEL` → 请求的模型没配置
- 获取可用模型返回 401 → 钥匙无效或端点不支持模型发现；检查钥匙+协议，手输模型 ID
- `UNSUPPORTED_REASONING_EFFORT` → 换档位，或用 `reasoningEfforts: false`
- `CLIENT_UPGRADE_REQUIRED` → 账号模型要更新客户端
- 带图的请求被提供方拒 → 模型声明了端点其实没有的能力，把 image 去掉并开新会话

## 一条记忆锚

**dsh 自己不做本地推理**，模型都得走 API 填 Key。它只是个执行壳。新人最爱在这儿误解。
