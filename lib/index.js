/**
 * dsh-dnd-workbench — DeepSeek Harness 插件入口
 * 静态导入插件包内 `core/tool-specs.mjs`（单一事实源）。
 * 配置页支持可选填写 Gemini / OpenAI 兼容 Embedding API Key 与自定义网关；留空自动退化到本地检索与模型自助处理。
 */
import { writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { DND_TOOLS } from '../core/tool-specs.mjs';
import { setRuntimeEmbeddingConfig } from '../core/embed-client.mjs';

export const name = '@local/dsh-dnd-workbench';
export const inject = ['tools'];

let z = null;
try {
  const mod = await import('schemastery');
  z = mod?.default ?? mod;
} catch {
  /* 非 DSH 宿主环境（如独立 Node 自检）时静默跳过 */
}

export const Config = z
  ? z.object({
      embeddingApiKey: z.string().role('secret').default('')
        .description('可选：Gemini / OpenAI 兼容 Embedding API Key。留空则自动退化为本地关键词检索与模型自助处理。'),
      embeddingBaseUrl: z.string().default('')
        .description('可选：自定义 Embedding 网关地址（留空默认 Google 官方 generativelanguage.googleapis.com/v1beta/openai/embeddings；支持兼容 OpenAI /embeddings 的反代或中转站 URL）。'),
      embeddingProxy: z.string().default('')
        .description('可选：HTTP 代理地址（如 http://127.0.0.1:7890），留空直连。'),
    }).description('D&D 2024 工作台可选语义检索配置（全部留空即可完整离线使用）')
  : undefined;

function textOutput() {
  return {
    schema: { type: 'string' },
    render: (_args, value) => [{ type: 'text', text: String(value ?? '') }],
  };
}

function cloneSchema(src) {
  return JSON.parse(JSON.stringify(src));
}

export function apply(ctx, config = {}) {
  const dshHome = process.env.DSH_HOME || join(homedir(), '.dsh');
  try {
    applyInner(ctx, config);
  } catch (err) {
    try {
      const file = join(dshHome, 'dnd-workbench-apply.log');
      writeFileSync(
        file,
        `[${new Date().toISOString()}] apply 失败:\n${err && err.stack ? err.stack : String(err)}\n\n`,
        { encoding: 'utf8', flag: 'a' },
      );
    } catch {
      /* ignore */
    }
    throw err;
  }
}

function applyInner(ctx, config = {}) {
  const apiKey = String(config?.embeddingApiKey ?? '').trim();
  const baseUrl = String(config?.embeddingBaseUrl ?? '').trim();
  const proxyUrl = String(config?.embeddingProxy ?? '').trim();

  setRuntimeEmbeddingConfig({ apiKey, baseUrl, proxyUrl });
  ctx.effect(() => () => setRuntimeEmbeddingConfig({}), 'dnd-workbench: embed-config-cleanup');

  const safeRegister = (tool) => {
    try {
      return ctx.tools.register(tool);
    } catch (err) {
      const msg = String((err && err.message) || err);
      if (!/already registered/i.test(msg)) throw err;
      try {
        ctx.logger?.warn?.(`[dsh-dnd-workbench] 工具 ${tool?.name} 已被占用，本代跳过注册`);
      } catch {
        /* ignore */
      }
      return () => {};
    }
  };

  for (const spec of DND_TOOLS) {
    ctx.effect(() => safeRegister({
      name: spec.name,
      description: spec.description,
      parameters: cloneSchema(spec.inputSchema),
      output: textOutput(),
      async execute(args) {
        try {
          return await spec.execute(args || {});
        } catch (err) {
          return `❌ ${spec.name} 执行失败：${err?.message || String(err)}`;
        }
      },
    }), `dnd-workbench: ${spec.name}`);
  }

  const embedMode = apiKey ? `语义增强已启用${baseUrl ? `（自定义网关）` : ''}` : '未填 Key，自动退化本地检索/模型自助处理';
  ctx.logger?.info?.(`[dsh-dnd-workbench] 已加载：${DND_TOOLS.length} 个 D&D 2024 工具（${embedMode}）`);
}
