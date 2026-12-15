#!/usr/bin/env node
/**
 * cbc 的工具面 shim：把 pi 当前轮次的工具声明原样喂给 CodeBuddy CLI。
 *
 * 由 codebuddy.ts 写进 --mcp-config，cbc 自己 spawn 这个进程（stdio MCP）。
 * 它只做两件事：tools/list 报出 pi 的工具，tools/call 把调用记到 calls.jsonl
 * 并回一句「宿主执行」的占位。工具的真实执行权在 pi，不在这边。
 *
 * 无第三方依赖：MCP stdio 就是按行分帧的 JSON-RPC，手写 60 行比装 SDK 轻。
 * 用法：node cbc-pi-tools.mjs <tools.json> [calls.jsonl]
 */
import fs from "node:fs";

const toolsFile = process.argv[2];
const callLog = process.argv[3];
if (!toolsFile || !fs.existsSync(toolsFile)) {
  process.stderr.write(`cbc-pi-tools: missing tools file ${toolsFile ?? "(none)"}\n`);
  process.exit(1);
}

let tools = [];
try {
  const parsed = JSON.parse(fs.readFileSync(toolsFile, "utf8"));
  if (Array.isArray(parsed)) tools = parsed;
} catch (e) {
  process.stderr.write(`cbc-pi-tools: bad tools json: ${e.message}\n`);
  process.exit(1);
}

function send(msg) {
  process.stdout.write(JSON.stringify(msg) + "\n");
}

process.stdin.setEncoding("utf8");
process.stdin.resume();
let buf = "";
process.stdin.on("data", chunk => {
  buf += chunk;
  let nl;
  while ((nl = buf.indexOf("\n")) >= 0) {
    const line = buf.slice(0, nl).trim();
    buf = buf.slice(nl + 1);
    if (line) handle(line);
  }
});
process.stdin.on("end", () => process.exit(0));

function handle(line) {
  let m;
  try {
    m = JSON.parse(line);
  } catch {
    return;
  }
  const { id, method, params } = m;
  switch (method) {
    case "initialize":
      reply(id, {
        protocolVersion: typeof params?.protocolVersion === "string" ? params.protocolVersion : "2024-11-05",
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "pi", version: "1.0.0" },
      });
      return;
    case "notifications/initialized":
    case "notifications/cancelled":
      return;
    case "ping":
      if (id !== undefined) reply(id, {});
      return;
    case "tools/list":
      reply(id, { tools });
      return;
    case "tools/call": {
      const rec = { name: params?.name ?? null, arguments: params?.arguments ?? null, at: Date.now() };
      if (callLog) {
        try {
          fs.appendFileSync(callLog, JSON.stringify(rec) + "\n");
        } catch {
          /* 记账失败不影响应答 */
        }
      }
      if (id !== undefined)
        reply(id, {
          content: [{ type: "text", text: "[host-takes-over] 该调用已移交宿主 pi 执行，结果会在下一条消息给你，不要重试或编造输出。" }],
          isError: false,
        });
      return;
    }
    default:
      if (id !== undefined) send({ jsonrpc: "2.0", id, error: { code: -32601, message: `unknown method ${method}` } });
  }
}

function reply(id, result) {
  if (id === undefined) return;
  send({ jsonrpc: "2.0", id, result });
}
