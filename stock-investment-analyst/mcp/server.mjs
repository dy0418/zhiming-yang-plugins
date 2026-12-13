// 股票投资分析 MCP 服务（stdio，零依赖）：工具定义在 lib/tools 里，这里只管协议层、每次调用的上下文和取消。
import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";
import { createHttp } from "./lib/http.mjs";
import { ToolError } from "./lib/errors.mjs";
import { TOOL_NAMES, toolNamed, toolsList } from "./lib/tools/index.mjs";
import { safeText, safeToken } from "./lib/text.mjs";

const SERVER_NAME = "stock-investment-analyst";
const SERVER_VERSION = "0.1.0";
const PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];
// 单次结果的上限，超过说明调用方要的范围太大，宁可报错也不把上下文撑爆
const MAX_RESULT_CHARS = 400_000;

/**
 * 每次调用一个上下文：宿主的取消信号挂到这次调用发出的所有请求上，
// 取消后不再发起新的请求，已经在途的也会中止。
 */
export function contextFor(base, signal) {
  return {
    ...base,
    signal,
    http: {
      json: (url, options) => base.http.json(url, { ...options, signal }),
      get: (url, options) => base.http.get(url, { ...options, signal }),
    },
  };
}

/** 建一个服务实例。base 是所有调用共享的上下文：HTTP 客户端、SEC 联系方式等。 */
export function createServer({ base = {}, write = (line) => process.stdout.write(line) } = {}) {
  base.http ??= createHttp();
  const running = new Map();

  const send = (message) => write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  const reply = (id, result) => send({ id, result });
  const fail = (id, error) => send({ id, error });

  async function call(request) {
    const { id, params } = request;
    const name = params?.name;
    const tool = toolNamed(name);
    if (!tool) return fail(id, { code: -32602, message: `Unknown tool: ${safeToken(name)}` });
    if (params.arguments !== undefined && (typeof params.arguments !== "object" || Array.isArray(params.arguments) || params.arguments === null)) {
      return fail(id, { code: -32602, message: "arguments must be an object" });
    }
    const controller = new AbortController();
    running.set(id, controller);
    try {
      const result = await tool.run(contextFor(base, controller.signal), params.arguments ?? {}, controller.signal);
      // 取消后不回结果；模型类工具用 error 字段报参数问题，同样按失败返回
      if (controller.signal.aborted) return;
      if (result && typeof result === "object" && typeof result.error === "string") {
        return reply(id, { isError: true, content: [{ type: "text", text: result.error }] });
      }
      const text = JSON.stringify(result ?? null);
      if (text.length > MAX_RESULT_CHARS) {
        return reply(id, { isError: true, content: [{ type: "text", text: `结果太大（约 ${text.length} 字符），请缩小范围，比如只取一个市场、少取几只或改用精简版` }] });
      }
      return reply(id, { content: [{ type: "text", text }] });
    } catch (error) {
      if (controller.signal.aborted) return;
      // 参数问题原样告诉模型，其余异常只留一句话，免得把内部细节当成指令
      const text = error instanceof ToolError ? safeText(error?.message, 300) : `工具执行出错：${safeText(error?.message, 200) || "未知错误"}`;
      return reply(id, { isError: true, content: [{ type: "text", text }] });
    } finally {
      running.delete(id);
    }
  }

  function handle(raw) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return fail(null, { code: -32600, message: "Invalid Request" });
    const { id, method, params } = raw;
    const isNotification = id === undefined || id === null;
    switch (method) {
      case "initialize":
        return reply(id, {
          protocolVersion: PROTOCOL_VERSIONS.includes(params?.protocolVersion) ? params.protocolVersion : PROTOCOL_VERSIONS[0],
          capabilities: { tools: {} },
          serverInfo: { name: SERVER_NAME, version: SERVER_VERSION },
        });
      case "ping":
        return reply(id, {});
      case "tools/list":
        return reply(id, { tools: toolsList() });
      case "tools/call":
        // 不带 id 的是通知，没法回结果：不执行，免得白白请求一轮数据
        if (isNotification) return undefined;
        return call(raw);
      case "notifications/cancelled":
        running.get(params?.requestId)?.abort(new Error("Cancelled"));
        return undefined;
      default:
        return isNotification ? undefined : fail(id, { code: -32601, message: `Method not found: ${safeToken(method)}` });
    }
  }

  return { handle, tools: TOOL_NAMES };
}

/** 从标准输入逐行读 JSON-RPC，结果写到标准输出。stdin 关闭后等在途调用写完再退出。 */
function main() {
  const server = createServer({ base: { secContact: process.env.STOCK_SEC_CONTACT ?? "" } });
  const lines = createInterface({ input: process.stdin });
  const inFlight = new Set();
  lines.on("line", (line) => {
    line = line.replace(/^\uFEFF/, "");
    if (!line.trim()) return;
    let request;
    try {
      request = JSON.parse(line);
    } catch {
      process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } })}\n`);
      return;
    }
    const task = Promise.resolve(server.handle(request))
      .catch(() => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id: request?.id ?? null, error: { code: -32603, message: "Internal error" } })}\n`))
      .finally(() => inFlight.delete(task));
    inFlight.add(task);
  });
  // 对端先关了输出流：没人收结果了，安静退出
  process.stdout.on("error", (error) => {
    if (error?.code === "EPIPE") process.exit(0);
    throw error;
  });
  lines.on("close", () =>
    void Promise.allSettled([...inFlight]).then(() => process.stdout.write("", () => process.exit(0))),
  );
}

// Node 按真实路径加载入口模块，argv[1] 却保留链接路径，两种形式都要比；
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
