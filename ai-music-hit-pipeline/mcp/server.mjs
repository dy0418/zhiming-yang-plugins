// AI 音乐生成 MCP 服务（stdio，零依赖）：Mureka、Google Lyria、ElevenLabs 的歌曲生成 + 音频检测。
// 每次工具调用：本地校验 → 服务商 HTTP 接口 → 音频登记进项目的 takes/。密钥只从环境变量读，不落盘、不进日志。
import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";
import { Cancelled, ToolError } from "./lib/errors.mjs";
import { createRuntime } from "./lib/runtime.mjs";
import { serverText, serverToken } from "./lib/text.mjs";

const SERVER_NAME = "ai-music-hit-pipeline";
const SERVER_VERSION = "0.1.0";
const PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];
// 在途的 tools/call：请求 id → AbortController，收到 notifications/cancelled 时中止。
const running = new Map();

function send(message) {
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
}

function handle(runtime, request) {
  if (!request || typeof request !== "object" || Array.isArray(request)) {
    return send({ id: null, error: { code: -32600, message: "Invalid Request" } });
  }
  const { id, method, params } = request;
  const isNotification = id === undefined || id === null;
  switch (method) {
    case "initialize":
      return send({
        id,
        result: {
          // 客户端要的版本我们支持就用它，否则回落到我们支持的最新版，由客户端决定是否继续。
          protocolVersion: PROTOCOL_VERSIONS.includes(params?.protocolVersion) ? params.protocolVersion : PROTOCOL_VERSIONS[0],
          capabilities: { tools: {} },
          serverInfo: { name: SERVER_NAME, version: SERVER_VERSION },
        },
      });
    case "ping":
      return send({ id, result: {} });
    case "tools/list":
      return send({ id, result: { tools: runtime.tools.list } });
    case "tools/call": {
      // 不带 id 的是通知，没法回结果：不执行，免得白白生成一首没人收、却要计费的歌。
      if (isNotification) return;
      if (!runtime.tools.get(params?.name)) {
        return send({ id, error: { code: -32602, message: `Unknown tool: ${serverToken(params?.name, 64)}` } });
      }
      const controller = new AbortController();
      running.set(id, controller);
      const task = (async () => {
        try {
          const result = await runtime.tools.call(params.name, params.arguments ?? {}, controller.signal);
          // 取消后不回结果（MCP 约定）；已经在路上的生成请求服务端可能照常完成并计费。
          if (!controller.signal.aborted) send({ id, result });
        } catch (error) {
          if (error instanceof Cancelled || controller.signal.aborted) return;
          const text = error instanceof ToolError ? error.message : `音乐工具执行出错：${serverText(error?.message, 200) || "未知错误"}`;
          send({ id, result: { isError: true, content: [{ type: "text", text }] } });
        } finally {
          if (running.get(id) === controller) running.delete(id);
        }
      })();
      return task;
    }
    case "notifications/cancelled":
      running.get(params?.requestId)?.abort(new Cancelled());
      return;
    default:
      if (!isNotification) send({ id, error: { code: -32601, message: `Method not found: ${serverToken(method, 64)}` } });
  }
  return undefined;
}

function main() {
  const runtime = createRuntime();
  const inFlight = new Set();
  const lines = createInterface({ input: process.stdin });
  lines.on("line", (line) => {
    line = line.replace(/^\uFEFF/, "");
    if (!line.trim()) return;
    let request;
    try {
      request = JSON.parse(line);
    } catch {
      send({ id: null, error: { code: -32700, message: "Parse error" } });
      return;
    }
    // handle 自己抛错（协议层的意外）也不能变成未处理的 rejection 把进程带崩。
    const task = Promise.resolve(handle(runtime, request))
      .catch(() => send({ id: request?.id ?? null, error: { code: -32603, message: "Internal error" } }))
      .finally(() => inFlight.delete(task));
    inFlight.add(task);
  });
  // 对端先关了 stdout（EPIPE）：没人收结果了，安静退出。别的写错误照常抛出，留下现场。
  process.stdout.on("error", (error) => {
    if (error?.code === "EPIPE") process.exit(0);
    throw error;
  });
  // stdin 关闭时先把在途调用的响应写完、等 stdout 排空再退出（直接 exit 会截断还在管道里的大响应）。
  lines.on("close", () =>
    void Promise.allSettled([...inFlight]).then(() => process.stdout.write("", () => process.exit(0))),
  );
}

// Node 默认按真实路径加载入口模块，argv[1] 却保留符号链接，所以两种形式都要比；
// argv[1] 不是本文件时说明是被 import（自测），由调用方决定是否启动。
function startedDirectly() {
  const entry = process.argv[1];
  if (!entry) return false;
  if (import.meta.url === pathToFileURL(resolve(entry)).href) return true;
  try {
    return import.meta.url === pathToFileURL(realpathSync(entry)).href;
  } catch {
    return false;
  }
}

if (startedDirectly()) main();
