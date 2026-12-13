// 协议层测试：一是直接调用服务实例的处理函数，二是起真实的子进程按 JSON-RPC 逐行通信。不联网。
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "../mcp/server.mjs";
import { createHttp } from "../mcp/lib/http.mjs";
import { ToolError } from "../mcp/lib/errors.mjs";

const SERVER = join(dirname(fileURLToPath(import.meta.url)), "..", "mcp", "server.mjs");
const TOOL_NAMES = ["stock_snapshot", "stock_search", "stock_quote", "stock_history", "stock_market", "stock_peers", "stock_financials", "stock_valuation", "stock_consensus", "stock_ownership", "stock_dividends", "stock_news", "stock_valuation_model", "stock_scorecard", "stock_position_plan"];

/** 记录写出的每一行；数据源按地址片段给响应，找不到就报错，保证不联网。 */
function harness(routes = [], realHttp = null) {
  const lines = [];
  const calls = [];
  const http = {
    async json(url, options = {}) {
      calls.push(url);
      const hit = routes.find(([match]) => url.includes(match));
      if (!hit) throw new ToolError(`没有为这个地址准备响应：${url.slice(0, 100)}`);
      return typeof hit[1] === "function" ? hit[1](options) : { json: hit[1], status: 200 };
    },
  };
  const server = createServer({ base: { http: realHttp ?? http }, write: (line) => lines.push(line) });
  return { server, calls, lines, last: () => JSON.parse(lines.at(-1)), count: () => lines.length };
}

test("握手与工具清单：协议版本、服务信息、十五个工具", async () => {
  const { server, last, count } = harness();
  server.handle({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "x", version: "1" } } });
  assert.deepEqual(last(), { jsonrpc: "2.0", id: 1, result: { protocolVersion: "2025-03-26", capabilities: { tools: {} }, serverInfo: { name: "stock-investment-analyst", version: "0.1.0" } } });
  // 不认识的协议版本回落到服务端支持的最新版
  server.handle({ jsonrpc: "2.0", id: 2, method: "initialize", params: { protocolVersion: "1999-01-01" } });
  assert.equal(last().result.protocolVersion, "2025-06-18");
  server.handle({ jsonrpc: "2.0", id: 3, method: "ping" });
  assert.deepEqual(last(), { jsonrpc: "2.0", id: 3, result: {} });
  server.handle({ jsonrpc: "2.0", id: 4, method: "tools/list" });
  const list = last().result.tools;
  assert.deepEqual(
    list.map((tool) => tool.name),
    TOOL_NAMES,
  );
  for (const tool of list) {
    assert.equal(tool.inputSchema.type, "object");
    assert.ok(tool.description.length > 40);
  }
  server.handle({ jsonrpc: "2.0", id: 5, method: "resources/list", params: {} });
  assert.equal(last().error.code, -32601);
  server.handle({ jsonrpc: "2.0", id: 6, method: "tools/call", params: { name: "stock_nope", arguments: {} } });
  assert.equal(last().error.code, -32602);
  assert.match(last().error.message, /Unknown tool: stock_nope/);
  server.handle({ jsonrpc: "2.0", id: 7, method: "tools/call", params: { name: "stock_quote", arguments: "600519" } });
  assert.equal(last().error.code, -32602);
  server.handle("not an object");
  assert.deepEqual(last(), { jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid Request" } });
  server.handle([1, 2]);
  assert.equal(last().error.code, -32600);
  assert.equal(count(), 9);
});

test("工具调用：结果以 JSON 文本返回；参数错误按失败返回；通知不会触发执行", async () => {
  const { server, last, calls } = harness([
    ["stock/get?secid=1.600519", { rc: 0, data: { f43: 154200, f57: "600519", f58: "贵州茅台", f59: 2, f60: 152552, f164: 2346, f163: 2342, f167: 806, f173: 24.47, f84: 1250081601, f116: 1927625828742, f86: 1796976706, f198: "BK1277" } }],
  ]);
  await server.handle({ jsonrpc: "2.0", id: 11, method: "tools/call", params: { name: "stock_quote", arguments: { symbols: ["600519"] } } });
  assert.equal(last().id, 11);
  assert.equal(last().isError, undefined);
  assert.equal(last().result.content.length, 1);
  assert.equal(last().result.content[0].type, "text");
  assert.equal(JSON.parse(last().result.content[0].text).quotes[0].peTtm, 23.46);
  // 不带 id 的调用是通知：没有回应，也没有请求数据源
  const before = calls.length;
  assert.equal(await server.handle({ jsonrpc: "2.0", method: "tools/call", params: { name: "stock_quote", arguments: { symbols: ["600519"] } } }), undefined);
  assert.equal(calls.length, before);
  await server.handle({ jsonrpc: "2.0", id: 12, method: "tools/call", params: { name: "stock_valuation_model", arguments: { model: "dcf", baseCashFlow: -1 } } });
  assert.equal(last().result.isError, true);
  assert.match(last().result.content[0].text, /必须大于 0/);
  // 参数不是一个对象时在协议层就拦下，不会进到工具里
  await server.handle({ jsonrpc: "2.0", id: 13, method: "tools/call", params: { name: "stock_quote", arguments: "600519" } });
  assert.equal(last().error.code, -32602);
  await server.handle({ jsonrpc: "2.0", id: 14, method: "tools/call", params: { name: "stock_quote", arguments: ["600519"] } });
  assert.equal(last().error.code, -32602);
  await server.handle({ jsonrpc: "2.0", id: 15, method: "tools/call", params: { name: "stock_quote", arguments: null } });
  assert.equal(last().error.code, -32602);
  await server.handle({ jsonrpc: "2.0", id: 17, method: "tools/call", params: { name: "stock_scorecard", arguments: {} } });
  assert.equal(last().id, 17);
  assert.equal(last().result.isError, true);
  assert.match(last().result.content[0].text, /需要给出各维度的评分/);
  // 数据源连不上时是一句人话，不是堆栈：这里用真实的请求客户端，让它遇到一个拒绝连接的底层实现
  const failing = createHttp({
    fetchImpl: async () => {
      throw new TypeError("connect ECONNREFUSED 1.2.3.4");
    },
    retryDelayMs: 1,
    gapMs: 0,
  });
  const broken = harness([], failing);
  await broken.server.handle({ jsonrpc: "2.0", id: 16, method: "tools/call", params: { name: "stock_quote", arguments: { symbols: ["600519"] } } });
  assert.equal(broken.last().result.isError, true);
  assert.match(broken.last().result.content[0].text, /连接数据源失败/);
  assert.doesNotMatch(broken.last().result.content[0].text, /at |\\/);
});

test("取消：宿主取消在途调用后不再回应，取消信号一路传到数据源请求", async () => {
  let aborted = null;
  const { server, lines } = harness([
    [
      "stock/get?secid=1.600519",
      ({ signal }) =>
        new Promise((resolve, reject) => {
          signal.addEventListener("abort", () => {
            aborted = signal.aborted;
            reject(signal.reason);
          });
        }),
    ],
  ]);
  const pending = server.handle({ jsonrpc: "2.0", id: 21, method: "tools/call", params: { name: "stock_quote", arguments: { symbols: ["600519"] } } });
  server.handle({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 21 } });
  await pending;
  assert.equal(aborted, true);
  assert.deepEqual(lines, []);
  // 取消之后服务照常工作
  server.handle({ jsonrpc: "2.0", id: 22, method: "ping" });
  assert.equal(JSON.parse(lines.at(-1)).id, 22);
  // 数据源不理会取消信号、三十毫秒后照样返回了结果：取消过的调用同样不回应
  const stubborn = harness([
    [
      "stock/get?secid=1.600519",
      () =>
        new Promise((resolve) =>
          setTimeout(() => resolve({ json: { rc: 0, data: { f43: 154200, f57: "600519", f58: "贵州茅台", f59: 2, f84: 1250081601, f116: 1927625828742 } }, status: 200 }), 30),
        ),
    ],
  ]);
  const late = stubborn.server.handle({ jsonrpc: "2.0", id: 31, method: "tools/call", params: { name: "stock_quote", arguments: { symbols: ["600519"] } } });
  stubborn.server.handle({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 31 } });
  await late;
  assert.deepEqual(stubborn.lines, []);
  // 取消一个不存在的请求不会出错
  server.handle({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 999 } });
  assert.equal(lines.length, 1);
});

/** 起真实的子进程，按行读它的标准输出。 */
function launch() {
  const child = spawn(process.execPath, [SERVER], { stdio: ["pipe", "pipe", "pipe"] });
  const state = { lines: [], pending: [], buffer: "", stderr: "", other: [], exit: null };
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    state.buffer += chunk;
    let index;
    while ((index = state.buffer.indexOf("\n")) >= 0) {
      const line = state.buffer.slice(0, index);
      state.buffer = state.buffer.slice(index + 1);
      if (line.trim()) {
        let message;
        try {
          message = JSON.parse(line);
        } catch {
          state.other.push(line);
          continue;
        }
        const waiter = state.pending.shift();
        if (waiter) waiter.resolve(message);
        else state.lines.push(message);
      }
    }
  });
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk) => {
    state.stderr += chunk;
  });
  child.on("exit", (code) => {
    state.exit = code;
    for (const waiter of state.pending) waiter.reject(new Error(`服务已退出，退出码 ${code}`));
  });
  const send = (message) => new Promise((resolve, reject) => child.stdin.write(`${JSON.stringify(message)}\n`, (error) => (error ? reject(error) : resolve())));
  const next = () => (state.lines.length ? Promise.resolve(state.lines.shift()) : new Promise((resolve, reject) => state.pending.push({ resolve, reject })));
  const call = async (id, name, args) => {
    await send({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } });
    return next();
  };
  const finish = () => new Promise((resolve) => child.stdin.end(() => resolve()));
  return { state, send, next, call, finish };
}

test("子进程：握手、列工具、调用、报错，然后在标准输入关闭后正常退出", async () => {
  const session = launch();
  try {
    await session.send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } } });
    const hello = await session.next();
    assert.equal(hello.result.serverInfo.name, "stock-investment-analyst");
    assert.equal(hello.result.protocolVersion, "2025-06-18");
    await session.send({ jsonrpc: "2.0", method: "notifications/initialized" });
    await session.send({ jsonrpc: "2.0", id: 2, method: "tools/list" });
    assert.equal((await session.next()).result.tools.length, 15);
    const model = await session.call(3, "stock_valuation_model", { model: "scenarios", price: 100, scenarios: [{ name: "a", target: 110, prob: 100 }, { name: "b", target: 90, prob: 0 }] });
    assert.equal(model.id, 3);
    assert.equal(JSON.parse(model.result.content[0].text).expectedReturnPct, 10);
    const failed = await session.call(4, "stock_scorecard", { scores: [] });
    assert.equal(failed.result.isError, true);
    const unknown = await session.call(5, "stock_nope", {});
    assert.equal(unknown.error.code, -32602);
    // 空行与无法解析的行不会让服务崩溃
    await session.send({ jsonrpc: "2.0", id: 6, method: "ping" });
    assert.deepEqual((await session.next()).result, {});
    await session.finish();
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.equal(session.state.exit, 0);
    assert.deepEqual(session.state.other, []);
    assert.equal(session.state.stderr, "");
  } finally {
    session.finish();
  }
});
