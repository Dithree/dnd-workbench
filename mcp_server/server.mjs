/**
 * dnd-workbench 本地 stdio MCP Server（纯 Node 24，零外部依赖）。
 * 同时兼容 Antigravity 的换行分隔 NDJSON 与 LSP 风格 Content-Length 帧格式。
 */
import { readFileSync } from 'node:fs';
import { DND_TOOLS, callDndTool } from '../core/tool-specs.mjs';

let pkgVersion = '1.2.0';
try {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  if (pkg?.version) pkgVersion = String(pkg.version);
} catch { /* fallback */ }

const SERVER_INFO = {
  name: 'dnd-workbench',
  version: pkgVersion,
};
const PROTOCOL_VERSION = '2024-11-05';

let useContentLength = false;
let recvBuffer = Buffer.alloc(0);
let pendingCount = 0;
let stdinEnded = false;

function maybeExit() {
  if (stdinEnded && pendingCount === 0) process.exit(0);
}

function dispatchMessage(msg) {
  pendingCount += 1;
  Promise.resolve(handleMessage(msg))
    .catch((err) => {
      process.stderr.write(`[dnd-workbench-mcp] unhandled error: ${err?.stack || err}\n`);
    })
    .finally(() => {
      pendingCount -= 1;
      maybeExit();
    });
}

function writeMessage(msg) {
  const json = JSON.stringify(msg);
  if (useContentLength) {
    const len = Buffer.byteLength(json, 'utf8');
    process.stdout.write(`Content-Length: ${len}\r\n\r\n${json}`);
  } else {
    process.stdout.write(`${json}\n`);
  }
}

function sendResult(id, result) {
  writeMessage({ jsonrpc: '2.0', id, result });
}

function sendError(id, code, message, data) {
  const error = { code, message };
  if (data !== undefined) error.data = data;
  writeMessage({ jsonrpc: '2.0', id, error });
}

async function handleMessage(msg) {
  if (!msg || typeof msg !== 'object') return;
  const { id, method, params } = msg;
  // 通知消息（无 id）不回响应
  const hasId = id !== undefined && id !== null;

  try {
    if (method === 'initialize') {
      if (hasId) {
        sendResult(id, {
          protocolVersion: params?.protocolVersion || PROTOCOL_VERSION,
          capabilities: {
            tools: { listChanged: false },
          },
          serverInfo: SERVER_INFO,
        });
      }
      return;
    }

    if (method === 'notifications/initialized' || method === 'initialized') {
      return;
    }

    if (method === 'ping') {
      if (hasId) sendResult(id, {});
      return;
    }

    if (method === 'tools/list') {
      if (hasId) {
        sendResult(id, {
          tools: DND_TOOLS.map((t) => ({
            name: t.name,
            description: t.description,
            inputSchema: t.inputSchema,
          })),
        });
      }
      return;
    }

    if (method === 'tools/call') {
      const name = String(params?.name || '');
      const args = params?.arguments && typeof params.arguments === 'object' ? params.arguments : {};
      try {
        const text = await callDndTool(name, args);
        if (hasId) {
          sendResult(id, {
            content: [{ type: 'text', text: String(text ?? '') }],
            isError: false,
          });
        }
      } catch (err) {
        if (hasId) {
          sendResult(id, {
            content: [{ type: 'text', text: `❌ ${err?.message || String(err)}` }],
            isError: true,
          });
        }
      }
      return;
    }

    if (hasId) {
      sendError(id, -32601, `Method not found: ${method}`);
    }
  } catch (err) {
    if (hasId) {
      sendError(id, -32603, err?.message || String(err));
    }
  }
}

function drainBuffer() {
  while (recvBuffer.length > 0) {
    // 跳过前导空白行
    let start = 0;
    while (start < recvBuffer.length && (recvBuffer[start] === 0x0d || recvBuffer[start] === 0x0a)) {
      start++;
    }
    if (start > 0) recvBuffer = recvBuffer.subarray(start);
    if (recvBuffer.length === 0) break;

    const headPreview = recvBuffer.subarray(0, Math.min(32, recvBuffer.length)).toString('ascii');
    const isContentLengthPrefix = !useContentLength
      && recvBuffer.length < 15
      && recvBuffer.indexOf('\n') === -1
      && 'content-length:'.startsWith(headPreview.toLowerCase());
    if (isContentLengthPrefix) break;

    if (useContentLength || /^Content-Length:/i.test(headPreview)) {
      useContentLength = true;
      let headerEnd = recvBuffer.indexOf('\r\n\r\n');
      let sepLen = 4;
      if (headerEnd === -1) {
        headerEnd = recvBuffer.indexOf('\n\n');
        sepLen = 2;
      }
      if (headerEnd === -1) break;
      const headerStr = recvBuffer.subarray(0, headerEnd).toString('ascii');
      const m = /Content-Length:\s*(\d+)/i.exec(headerStr);
      if (!m) {
        recvBuffer = recvBuffer.subarray(headerEnd + sepLen);
        continue;
      }
      const bodyLen = Number(m[1]);
      const bodyStart = headerEnd + sepLen;
      if (recvBuffer.length < bodyStart + bodyLen) break;
      const bodyStr = recvBuffer.subarray(bodyStart, bodyStart + bodyLen).toString('utf8');
      recvBuffer = recvBuffer.subarray(bodyStart + bodyLen);
      try {
        dispatchMessage(JSON.parse(bodyStr));
      } catch (e) {
        sendError(null, -32700, `Parse error: ${e.message}`);
      }
    } else {
      // NDJSON 按行读取
      const nl = recvBuffer.indexOf('\n');
      if (nl === -1) break;
      const line = recvBuffer.subarray(0, nl).toString('utf8').trim();
      recvBuffer = recvBuffer.subarray(nl + 1);
      if (!line) continue;
      try {
        dispatchMessage(JSON.parse(line));
      } catch (e) {
        sendError(null, -32700, `Parse error: ${e.message}`);
      }
    }
  }
}

process.stdin.on('data', (chunk) => {
  recvBuffer = Buffer.concat([recvBuffer, chunk]);
  drainBuffer();
});

process.stdin.on('end', () => {
  stdinEnded = true;
  maybeExit();
});
