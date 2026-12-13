// 自测：起一个按官方接口契约实现的本地假平台，再用真实的 stdio MCP 协议驱动 server.mjs，
// 覆盖「工具调用 → 正文适配 → HTTP 请求 → 平台应答解读 → 防重复记录」整条链路。运行：npm test
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { rmSync } from "node:fs";
import { access, mkdir, mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { KEYS, startMockPlatforms } from "./mock-platforms.mjs";
import { extractTitle, findIssues, measureBytes, measureChars, splitBlocks, toCardText, toPlain, toSafeMarkdown } from "../mcp/lib/markdown.mjs";
import { FEISHU_RECEIVE_TYPES } from "../mcp/lib/providers/feishu.mjs";
import { providers } from "../mcp/lib/providers/index.mjs";
import { createRuntime } from "../mcp/lib/runtime.mjs";
import { SENT_TTL_MS, UNCERTAIN_TTL_MS, createSendLog } from "../mcp/lib/sendlog.mjs";
import { cleanBody, cleanEnv, redactUrl, utf8Bytes } from "../mcp/lib/text.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const SERVER = join(here, "..", "mcp", "server.mjs");
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const FENCE = "\x60".repeat(3);

// 测试建的临时目录在进程退出时同步删除（node:test 每个测试文件一个进程）。
const created = [];
process.on("exit", () => {
  for (const dir of created) rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});
const temp = async (prefix) => {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  created.push(dir);
  return dir;
};

function createClient(env, cwd) {
  const child = spawn(process.execPath, [SERVER], { cwd, env, stdio: ["pipe", "pipe", "pipe"] });
  const waiters = new Map();
  const problems = [];
  const stray = [];
  let buffer = "";
  let nextId = 0;
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    buffer += chunk;
    let index;
    while ((index = buffer.indexOf("\n")) !== -1) {
      const line = buffer.slice(0, index);
      buffer = buffer.slice(index + 1);
      if (!line.trim()) continue;
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        problems.push(`stdout 出现了非协议内容：${line.slice(0, 80)}`);
        continue;
      }
      const waiter = waiters.get(message.id);
      if (waiter) {
        waiters.delete(message.id);
        waiter.resolve(message);
      } else if (message.id !== null) {
        stray.push(message);
      }
    }
  });
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk) => problems.push(chunk));
  const write = (message) => child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  const rpc = (method, params) =>
    new Promise((resolve, reject) => {
      const id = ++nextId;
      waiters.set(id, { resolve, reject });
      write({ id, method, params });
    });
  return {
    rpc,
    write,
    notify: (method, params) => write({ method, params }),
    call: async (name, args) => {
      const response = await rpc("tools/call", { name, arguments: args });
      if (response.error) throw new Error(`协议错误：${JSON.stringify(response.error)}`);
      return response.result;
    },
    stop: () =>
      new Promise((resolve) => {
        child.once("close", resolve);
        child.stdin.end();
      }),
    problems,
    stray,
  };
}

const textOf = (response) => response.content[0].text;
const ROBOT = "POST /robot/send";
const BATCH = "POST /v1.0/robot/oToMessages/batchSend";
const DT_TOKEN = "POST /v1.0/oauth2/accessToken";
const FS_HOOK = `POST /open-apis/bot/v2/hook/${KEYS.feishuToken}`;
const FS_TOKEN = "POST /open-apis/auth/v3/tenant_access_token/internal";
const FS_MESSAGE = "POST /open-apis/im/v1/messages";
const WC_HOOK = "POST /cgi-bin/webhook/send";
const WC_TOKEN = "GET /cgi-bin/gettoken";
const WC_SEND = "POST /cgi-bin/message/send";
const SC_SEND = `POST /${KEYS.serverchanKey}.send`;
const PP_SEND = "POST /send";

const TITLE = "新能源汽车行业日报（12月13日）";
const DAILY = [
  "# 新能源汽车行业日报（12月13日）",
  "",
  "> 信息截至 2026-12-13 08:00。",
  "",
  "## 一、今日要点",
  "",
  "- **补贴退坡**：财政部发文调整购置税减免口径，[原文](https://example.invalid/policy)。",
  "- 三家车企公布 11 月销量，两家同比增长。",
  "",
  "## 二、重点解读",
  "",
  "### 补贴退坡怎么看",
  "",
  "发生了什么、为什么重要、对我们意味着什么。",
  "",
  "## 三、数据来源与局限",
  "",
  "检索了公开新闻和部委官网，未覆盖到付费数据库。",
].join("\n");
/** n 段、每段约 294 字的长正文。 */
const longBody = (count) => Array.from({ length: count }, (_, index) => `第${index + 1}段：${"字".repeat(290)}`).join("\n\n");

let mock;
let workspace;
let dataDir;
let client;
let logSerial = 0;

/** 八个通道全部配好、都指向本地假平台的配置；overrides 用来制造各种错误配置。 */
function channels(base, overrides = {}) {
  return {
    BRIEF_DEFAULT_CHANNELS: "dingtalk_group|pushplus",
    BRIEF_DINGTALK_WEBHOOK: `${base}/robot/send?access_token=${KEYS.dingtalkToken}`,
    BRIEF_DINGTALK_APP_KEY: KEYS.dingtalkAppKey,
    BRIEF_DINGTALK_APP_SECRET: KEYS.dingtalkAppSecret,
    BRIEF_DINGTALK_ROBOT_CODE: "dingo_robot_0001",
    BRIEF_DINGTALK_USER_IDS: "boss|ceo",
    BRIEF_FEISHU_WEBHOOK: `${base}/open-apis/bot/v2/hook/${KEYS.feishuToken}`,
    BRIEF_FEISHU_APP_ID: KEYS.feishuAppId,
    BRIEF_FEISHU_APP_SECRET: KEYS.feishuAppSecret,
    BRIEF_FEISHU_RECEIVE_ID: "ou_boss",
    BRIEF_FEISHU_RECEIVE_TYPE: "open_id",
    BRIEF_WECOM_WEBHOOK: `${base}/cgi-bin/webhook/send?key=${KEYS.wecomKey}`,
    BRIEF_WECOM_CORP_ID: KEYS.wecomCorpId,
    BRIEF_WECOM_CORP_SECRET: KEYS.wecomSecret,
    BRIEF_WECOM_AGENT_ID: "1000002",
    BRIEF_WECOM_TO_USER: "boss",
    BRIEF_SERVERCHAN_KEY: KEYS.serverchanKey,
    BRIEF_PUSHPLUS_TOKEN: KEYS.pushplusToken,
    ...overrides,
  };
}

const bases = (base) => ({
  BRIEF_DINGTALK_API_BASE: base,
  BRIEF_FEISHU_API_BASE: base,
  BRIEF_WECOM_API_BASE: base,
  BRIEF_SERVERCHAN_API_BASE: base,
  BRIEF_PUSHPLUS_API_BASE: base,
});

/** 进程内的一个运行时：接口地址和去重记录目录都指到临时位置，每个运行时各用一份记录。 */
function runtimeOf(overrides = {}, { timeoutMs, clock, dataDir: logs } = {}) {
  logSerial += 1;
  return createRuntime({
    env: {
      ...channels(mock.origin, overrides),
      ...bases(mock.origin),
      BRIEF_DATA_DIR: logs ?? join(workspace, "logs", String(logSerial)),
    },
    workspace,
    timeoutMs,
    clock,
  });
}

/** 发一次，返回文本、是否出错和结构化结果。 */
async function sendIn(runtime, args) {
  const response = await runtime.tools.call("send_briefing", args);
  return { text: textOf(response), isError: Boolean(response.isError), ...response.structuredContent };
}

const lastCall = (route) => mock.callsTo(route).at(-1);

before(async () => {
  mock = await startMockPlatforms();
  workspace = await temp("industry-briefing-test-ws-");
  dataDir = await temp("industry-briefing-test-data-");
  await mkdir(join(workspace, "briefings"));
  await writeFile(join(workspace, "briefings", "2026-12-13-ev-daily.md"), DAILY, "utf8");
  await writeFile(join(workspace, "empty.md"), "  \n\n", "utf8");
  await writeFile(join(workspace, "no-title.md"), "只是一段没有标题的正文。", "utf8");
  // 本机环境里可能留有同名变量，自测的环境全部显式给出。
  const inherited = Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) => !/^(BRIEF_|CLAUDE_PLUGIN_)/.test(key) && !["ZCODE_PROJECT_DIR", "CLAUDE_PROJECT_DIR"].includes(key),
    ),
  );
  client = createClient(
    {
      ...inherited,
      ZCODE_PROJECT_DIR: workspace,
      BRIEF_DATA_DIR: dataDir,
      BRIEF_TIMEOUT_MS: "1500",
      ...bases(mock.origin),
      ...channels(mock.origin),
    },
    workspace,
  );
});

after(async () => {
  if (client) await client.stop();
  if (mock) await mock.close();
});

async function ok(name, args) {
  const response = await client.call(name, args);
  assert.notEqual(response.isError, true, textOf(response));
  return response;
}

async function fails(name, args, pattern) {
  const response = await client.call(name, args);
  assert.equal(response.isError, true, textOf(response));
  assert.match(textOf(response), pattern);
  return textOf(response);
}

test("协议：initialize、tools/list、ping、未知工具与未知方法", async () => {
  const init = await client.rpc("initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "test", version: "0" },
  });
  assert.equal(init.result.serverInfo.name, "industry-briefing");
  assert.equal(init.result.protocolVersion, "2025-06-18");
  assert.deepEqual(init.result.capabilities, { tools: {} });
  const list = await client.rpc("tools/list", {});
  assert.deepEqual(
    list.result.tools.map((tool) => tool.name).sort(),
    ["list_channels", "send_briefing"],
  );
  for (const tool of list.result.tools) {
    assert.equal(tool.inputSchema.additionalProperties, false, `${tool.name} 应拒绝未知参数`);
    assert.ok(tool.description.length > 40, `${tool.name} 要有说明`);
  }
  const send = list.result.tools.find((tool) => tool.name === "send_briefing");
  assert.equal(send.annotations.destructiveHint, true, "推送是对外发消息，标成有破坏性");
  assert.equal(list.result.tools.find((tool) => tool.name === "list_channels").annotations.readOnlyHint, true);
  assert.deepEqual((await client.rpc("ping", {})).result, {});
  assert.equal((await client.rpc("initialize", { protocolVersion: "1999-01-01" })).result.protocolVersion, "2025-06-18", "不认识的协议版本回落到最新");
  assert.equal((await client.rpc("tools/call", { name: "run_shell", arguments: {} })).error.code, -32602);
  assert.equal((await client.rpc("no/such_method", {})).error.code, -32601);
});

test("没有配置通道时：list_channels 给出指引，send_briefing 说明缺什么，且不发起任何请求", async () => {
  const runtime = createRuntime({ env: { ZCODE_PROJECT_DIR: workspace }, workspace });
  const before = mock.state.calls.length;
  const listed = await runtime.tools.call("list_channels", {});
  assert.match(textOf(listed), /^还没有配置任何可用的通道。\n还不能用的通道：\n- dingtalk_group：钉钉群机器人，发到一个钉钉群。缺：钉钉群机器人 Webhook。\n/);
  assert.match(textOf(listed), /- wecom_user：企业微信应用消息，[^。]+。缺：企业微信企业 ID（CorpID）、企业微信应用 Secret、企业微信应用 AgentId、企业微信接收人 UserID。/);
  assert.match(textOf(listed), /\n到「设置 → 插件 → 行业内参」的配置区填写要用的通道/);
  assert.equal(listed.structuredContent.channels.length, 8);
  assert.deepEqual(listed.structuredContent.defaults, []);
  await assert.rejects(runtime.tools.call("send_briefing", { title: "T", content: DAILY }), /到「设置 → 插件 → 行业内参」的配置区填写/);
  await assert.rejects(runtime.tools.call("send_briefing", { title: "T", content: DAILY, channels: ["dingtalk_group"] }), /通道「钉钉群机器人」还没配置：缺 钉钉群机器人 Webhook。/);
  assert.equal(mock.state.calls.length, before, "没有产生任何请求");
});

test("宿主没有替换 .mcp.json 里的模板变量时安全降级；去重记录退到工作区的 .zcode/ 下", async () => {
  const seen = [];
  const fetchImpl = async (url) => {
    seen.push(String(url));
    return new Response(JSON.stringify({ errcode: 0 }), { status: 200, headers: { "content-type": "application/json" } });
  };
  const templates = {
    BRIEF_DATA_DIR: "${CLAUDE_PLUGIN_DATA}",
    BRIEF_DEFAULT_CHANNELS: "${user_config.default_channels}",
    BRIEF_DINGTALK_WEBHOOK: "${user_config.dingtalk_webhook}",
    BRIEF_DINGTALK_SECRET: "   ",
  };
  // 模板原样留在环境变量里：不能被当成凭证或目录，更不能建出一个名字叫 ${...} 的目录。
  const runtime = createRuntime({ env: templates, workspace, fetchImpl });
  assert.equal(runtime.dataDir, join(workspace, ".zcode", "industry-briefing"));
  assert.ok(runtime.channels.list.every((channel) => !channel.ready));
  assert.match(textOf(await runtime.tools.call("list_channels", {})), /还没有配置任何可用的通道/);
  assert.deepEqual(await readdir(workspace), (await readdir(workspace)).filter((entry) => !entry.includes("$")));

  const working = createRuntime({ env: { ...templates, BRIEF_DINGTALK_WEBHOOK: "https://oapi.dingtalk.com/robot/send?access_token=t" }, workspace, fetchImpl });
  const sent = await working.tools.call("send_briefing", { title: "T", content: DAILY, dedupe_key: "k" });
  assert.notEqual(sent.isError, true, textOf(sent));
  assert.equal(seen.length, 1);
  assert.ok(seen[0].startsWith("https://oapi.dingtalk.com/robot/send?access_token=t"), "不加签时网址原样使用");
  const log = JSON.parse(await readFile(join(workspace, ".zcode", "industry-briefing", "sent-log.json"), "utf8"));
  assert.equal(log.entries.length, 1);
  assert.equal(log.entries[0].key, "k#1");
  assert.equal(log.entries[0].channel, "dingtalk_group");
  assert.equal(log.entries[0].state, "sent");
  assert.ok(Number.isFinite(log.entries[0].at));
  assert.ok(!(await readFile(join(workspace, ".zcode", "industry-briefing", "sent-log.json"), "utf8")).includes("access_token"), "记录里不带凭证和正文");
});

test("list_channels：可用、未配置、配置有问题的通道都如实列出，不带凭证", async () => {
  const response = await ok("list_channels", {});
  const text = textOf(response);
  assert.match(text, /^可用的通道（8 个）：\n- dingtalk_group：钉钉群机器人，发到一个钉钉群；支持 Markdown 的标题、加粗、链接、列表\n/);
  assert.match(text, /\n- feishu_group：飞书群机器人，发到一个飞书群；以卡片显示，标题会转成加粗行\n- feishu_user：飞书机器人私聊，私聊发给飞书企业通讯录里的成员；以卡片显示，标题会转成加粗行\n/);
  assert.match(text, /\n- wecom_user：企业微信应用消息，发给企业微信成员；对方关注「微信插件」后可在个人微信里收到；只能发纯文本，长内容需要另给精华版（digest）\n/);
  assert.match(text, /\n- serverchan：Server酱，[^；]+；支持 Markdown 的标题、加粗、链接、列表\n- pushplus：PushPlus，经 PushPlus 发到个人微信；支持 Markdown 的标题、加粗、链接、列表\n/);
  assert.match(text, /\n不指定通道时发到：dingtalk_group、pushplus。$/);
  for (const secret of Object.values(KEYS)) assert.ok(!text.includes(secret), "结果里不能出现凭证");
  assert.ok(response.structuredContent.channels.every((channel) => channel.ready && !("config" in channel)));

  const mixed = createRuntime({
    env: {
      // 把飞书的地址填进了钉钉配置；Server酱³ 的 SendKey；AgentId 不是数字；token 里有空格。
      BRIEF_DINGTALK_WEBHOOK: "https://open.feishu.cn/open-apis/bot/v2/hook/0123456789abcdef0123456789abcdef",
      BRIEF_SERVERCHAN_KEY: "sctp1234abc",
      BRIEF_WECOM_WEBHOOK: "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=secret-key-value",
      BRIEF_WECOM_CORP_ID: "ww_x",
      BRIEF_WECOM_CORP_SECRET: "corp-secret-value",
      BRIEF_WECOM_AGENT_ID: "abc",
      BRIEF_WECOM_TO_USER: "boss",
      BRIEF_PUSHPLUS_TOKEN: "t o k e n",
      BRIEF_DEFAULT_CHANNELS: "wecom_group",
    },
    workspace,
  }).tools;
  const text2 = textOf(await mixed.call("list_channels", {}));
  assert.match(text2, /^可用的通道（1 个）：\n- wecom_group：企业微信群机器人，[^；]+；[^\n]+\n还不能用的通道：\n/);
  assert.match(text2, /\n- dingtalk_group：钉钉群机器人，[^。]+。配置有问题：钉钉群机器人 Webhook 看起来不是这个平台的地址：域名应当是 dingtalk.com，收到的是 open\.feishu\.cn。可能填到了别的通道。/);
  assert.match(text2, /\n- serverchan：Server酱，[^。]+。配置有问题：Server酱³（sctp 开头的 SendKey）走的是另一套接口/);
  assert.match(text2, /\n- wecom_user：[^。]+。配置有问题：企业微信应用 AgentId 应是一串数字/);
  assert.match(text2, /\n- pushplus：[^。]+。配置有问题：PushPlus token 的格式不对/);
  assert.match(text2, /\n- dingtalk_user：钉钉机器人单聊，[^。]+。缺：钉钉应用 AppKey、钉钉应用 AppSecret、钉钉机器人 RobotCode、钉钉接收人 UserId。/);
  assert.match(text2, /\n不指定通道时发到：wecom_group。$/);
  for (const secret of ["secret-key-value", "corp-secret-value"]) assert.ok(!text2.includes(secret));
  // 指定一个配置有问题的通道：在发请求之前就拒绝。不指定通道时会用默认的 wecom_group，所以这里必须指名。
  await assert.rejects(mixed.call("send_briefing", { title: "T", content: DAILY, channels: ["dingtalk_group"] }), /通道「钉钉群机器人」的配置有问题：钉钉群机器人 Webhook 看起来不是这个平台的地址/);
  assert.throws(() => createRuntime({ env: channels("http://127.0.0.1:1", { BRIEF_DEFAULT_CHANNELS: "nope|dingtalk_group" }), workspace }), /「默认推送通道」里的 nope 不是已登记的通道名。可用：dingtalk_group、dingtalk_user、feishu_group、feishu_user、wecom_group、wecom_user、serverchan、pushplus。/);
});

test("钉钉群机器人：markdown 消息体；开启加签时网址带 timestamp 和 sign", async () => {
  const result = await sendIn(runtimeOf(), { title: TITLE, content: DAILY, channels: ["dingtalk_group"] });
  assert.equal(result.isError, false, result.text);
  assert.equal(result.text, `已推送到 1 个通道：\n- dingtalk_group（钉钉群机器人）：共 1 条，发出 1 条`);
  assert.deepEqual(result.channels, [
    { id: "dingtalk_group", label: "钉钉群机器人", ok: true, status: "sent", total: 1, sent: 1, repeated: 0, warnings: [], error: null },
  ]);
  const request = lastCall(ROBOT);
  assert.equal(request.query.access_token, KEYS.dingtalkToken);
  assert.equal(request.contentType, "application/json");
  assert.deepEqual(request.body, { msgtype: "markdown", markdown: { title: TITLE, text: DAILY } });

  mock.state.switches.dingtalkSign = true;
  try {
    const unsigned = await sendIn(runtimeOf(), { title: "T", content: DAILY, channels: ["dingtalk_group"] });
    assert.equal(unsigned.isError, true);
    assert.match(unsigned.text, /加签没通过：检查加签密钥（SEC 开头）和本机时间，时间误差不能超过 1 小时。（errcode 310000）/);
    assert.equal(unsigned.channels[0].error.delivered, "no");
    const signed = await sendIn(runtimeOf({ BRIEF_DINGTALK_SECRET: KEYS.dingtalkSecret }), { title: "T", content: DAILY, channels: ["dingtalk_group"] });
    assert.equal(signed.isError, false, signed.text);
    const query = lastCall(ROBOT).query;
    assert.ok(Math.abs(Number(query.timestamp) - Date.now()) < 10_000, "毫秒时间戳");
    assert.ok(!/[^A-Za-z0-9+\x2F=]/.test(query.sign), "签名是 Base64：+ / = 经网址编码后传输，到服务端解码回原样");
  } finally {
    delete mock.state.switches.dingtalkSign;
  }
});

test("钉钉机器人单聊：换 token、batchSend 消息体、无效 UserId 的提醒、token 复用", async () => {
  const tokensBefore = mock.callsTo(DT_TOKEN).length;
  const result = await sendIn(runtimeOf(), { title: "T", content: DAILY, channels: ["dingtalk_user"] });
  assert.equal(result.isError, false, result.text);
  const token = mock.callsTo(DT_TOKEN).at(-1);
  assert.equal(token.contentType, "application/json");
  assert.deepEqual(token.body, { appKey: KEYS.dingtalkAppKey, appSecret: KEYS.dingtalkAppSecret });
  const request = lastCall(BATCH);
  assert.match(request.tokenHeader, /^dt-\d+$/);
  assert.equal(request.auth, undefined, "token 只走钉钉要求的那个请求头");
  assert.deepEqual(Object.keys(request.body).sort(), ["msgKey", "msgParam", "robotCode", "userIds"]);
  assert.equal(request.body.robotCode, "dingo_robot_0001");
  assert.deepEqual(request.body.userIds, ["boss", "ceo"]);
  assert.equal(request.body.msgKey, "sampleMarkdown");
  assert.deepEqual(JSON.parse(request.body.msgParam), { title: "T", text: DAILY });

  await sendIn(runtimeOf(), { title: "T", content: DAILY, channels: ["dingtalk_user"] });
  assert.equal(mock.callsTo(DT_TOKEN).length, tokensBefore + 1, "第二次发送复用缓存里的 token");
  assert.equal(lastCall(BATCH).tokenHeader, request.tokenHeader);

  const ghost = await sendIn(runtimeOf({ BRIEF_DINGTALK_USER_IDS: "boss | ghost, ceo" }), { title: "T", content: DAILY, channels: ["dingtalk_user"] });
  assert.equal(ghost.isError, false, ghost.text);
  assert.deepEqual(lastCall(BATCH).body.userIds, ["boss", "ghost", "ceo"], "分隔符可以是竖线、逗顿号或空格");
  assert.deepEqual(ghost.channels[0].warnings, ["这些 UserId 没有收到：ghost。对方不在通讯录里，或不在应用的可见范围内。"]);
  assert.match(ghost.text, /\n提醒：\n- 钉钉机器人单聊：这些 UserId 没有收到：ghost。/);
});

test("应用接口的 token：服务端作废后换新重试一次；缓存过期后重新获取", async () => {
  const cases = [
    { overrides: { BRIEF_DINGTALK_APP_KEY: "dingo_app_key_0002" }, channel: "dingtalk_user", tokenRoute: DT_TOKEN, sendRoute: BATCH, tokenOf: (call) => call.tokenHeader, prefix: "dt-" },
    { overrides: { BRIEF_FEISHU_APP_ID: "cli_app_0002" }, channel: "feishu_user", tokenRoute: FS_TOKEN, sendRoute: FS_MESSAGE, tokenOf: (call) => call.auth.replace("Bearer ", ""), prefix: "fs-" },
    { overrides: { BRIEF_WECOM_CORP_ID: "ww_corp_0002" }, channel: "wecom_user", tokenRoute: WC_TOKEN, sendRoute: WC_SEND, tokenOf: (call) => call.query.access_token, prefix: "wc-" },
  ];
  for (const item of cases) {
    const tokensBefore = mock.callsTo(item.tokenRoute).length;
    const sendsBefore = mock.callsTo(item.sendRoute).length;
    mock.state.switches.deadToken = true;
    const runtime = runtimeOf(item.overrides);
    const first = await sendIn(runtime, { title: "T", content: DAILY, channels: [item.channel] });
    assert.equal(first.isError, false, `${item.channel}：${first.text}`);
    const tokens = mock.callsTo(item.tokenRoute).slice(tokensBefore);
    const sends = mock.callsTo(item.sendRoute).slice(sendsBefore);
    assert.equal(tokens.length, 2, `${item.channel}：死 token 被拒后换新`);
    assert.equal(sends.length, 2);
    assert.match(item.tokenOf(sends[0]), new RegExp(`^${item.prefix}\\d+$`));
    assert.notEqual(item.tokenOf(sends[0]), item.tokenOf(sends[1]), "第二次带的是新 token");
    assert.deepEqual(sends[0].body, sends[1].body, "重试的是同一条消息");
    assert.equal(first.channels[0].sent, 1);

    // 第二次发送用缓存里的好 token。
    await sendIn(runtime, { title: "T", content: DAILY, channels: [item.channel] });
    assert.equal(mock.callsTo(item.tokenRoute).length, tokensBefore + 2);

    // 缓存按注入的时钟判断：过了有效期就重新获取。
    let now = Date.now();
    const timed = runtimeOf(item.overrides, { clock: () => now });
    await sendIn(timed, { title: "T", content: DAILY, channels: [item.channel] });
    const fresh = mock.callsTo(item.tokenRoute).length;
    await sendIn(timed, { title: "T", content: DAILY, channels: [item.channel] });
    assert.equal(mock.callsTo(item.tokenRoute).length, fresh, "有效期内复用");
    now += 7200 * 1000;
    await sendIn(timed, { title: "T", content: DAILY, channels: [item.channel] });
    assert.equal(mock.callsTo(item.tokenRoute).length, fresh + 1, "缓存过期后重新获取");
  }
  // 死 token 接连两次：只重试一次，如实报失败。
  const tokensBefore = mock.callsTo(DT_TOKEN).length;
  const sendsBefore = mock.callsTo(BATCH).length;
  mock.state.fail.set(BATCH, [{ status: 400, body: { code: "InvalidAuthentication", message: "不合法的access_token" } }, { status: 400, body: { code: "InvalidAuthentication", message: "不合法的access_token" } }]);
  const twice = await sendIn(runtimeOf({ BRIEF_DINGTALK_APP_KEY: "dingo_app_key_0003" }), { title: "T", content: DAILY, channels: ["dingtalk_user"] });
  assert.equal(twice.isError, true);
  assert.match(twice.text, /access_token 无效。（code InvalidAuthentication）/);
  assert.equal(mock.callsTo(DT_TOKEN).length, tokensBefore + 2, "只换新一次");
  assert.equal(mock.callsTo(BATCH).length, sendsBefore + 2, "只重试一次");
});

test("飞书群机器人：卡片消息体、lark_md 转换、签名字段", async () => {
  const result = await sendIn(runtimeOf(), { title: "T", content: DAILY, channels: ["feishu_group"] });
  assert.equal(result.isError, false, result.text);
  const request = lastCall(FS_HOOK);
  assert.deepEqual(request.body, {
    msg_type: "interactive",
    card: {
      config: { wide_text_mode: true },
      header: { template: "blue", title: { tag: "plain_text", content: "T" } },
      elements: [{ tag: "div", text: { tag: "lark_md", content: toCardText(DAILY) } }],
    },
  });
  const md = request.body.card.elements[0].text.content;
  assert.match(md, /^\*\*新能源汽车行业日报（12月13日）\*\*\n\n信息截至 2026-12-13 08:00。\n\n\*\*一、今日要点\*\*\n\n• \*\*补贴退坡\*\*/);
  assert.ok(!/\n#|\n- |^\|/m.test(md), "标题、列表、表格都已转成 lark_md 认的写法");

  mock.state.switches.feishuSign = true;
  try {
    const unsigned = await sendIn(runtimeOf(), { title: "T", content: DAILY, channels: ["feishu_group"] });
    assert.equal(unsigned.isError, true);
    assert.match(unsigned.text, /签名校验没通过：检查签名密钥和本机时间，时间误差不能超过 1 小时。（code 19021）/);
    const signed = await sendIn(runtimeOf({ BRIEF_FEISHU_SECRET: KEYS.feishuSecret }), { title: "T", content: DAILY, channels: ["feishu_group"] });
    assert.equal(signed.isError, false, signed.text);
    const body = lastCall(FS_HOOK).body;
    assert.ok(Math.abs(Number(body.timestamp) * 1000 - Date.now()) < 10_000, "秒级时间戳");
    assert.match(body.timestamp, /^\d+$/);
    assert.equal(typeof body.sign, "string");
    assert.ok(!/[^A-Za-z0-9+\x2F=]/.test(body.sign), "签名是 Base64，放在请求体里");
    assert.equal("timestamp" in request.body, false, "没配签名密钥时不带这两个字段");
  } finally {
    delete mock.state.switches.feishuSign;
  }
  // 只粘贴末尾那串令牌也能用。
  const bare = createRuntime({ env: { BRIEF_FEISHU_WEBHOOK: KEYS.feishuToken }, workspace, fetchImpl: () => Promise.reject(new Error("no network")) });
  assert.equal(bare.channels.get("feishu_group").config.webhook, `https://open.feishu.cn/open-apis/bot/v2/hook/${KEYS.feishuToken}`);
});

test("飞书机器人私聊：tenant_access_token、receive_id_type、content 是 JSON 字符串", async () => {
  const result = await sendIn(runtimeOf(), { title: "T", content: DAILY, channels: ["feishu_user"] });
  assert.equal(result.isError, false, result.text);
  assert.deepEqual(mock.callsTo(FS_TOKEN).at(-1).body, { app_id: KEYS.feishuAppId, app_secret: KEYS.feishuAppSecret });
  const request = lastCall(FS_MESSAGE);
  assert.equal(request.query.receive_id_type, "open_id");
  assert.match(request.auth, /^Bearer fs-\d+$/);
  assert.deepEqual(Object.keys(request.body).sort(), ["content", "msg_type", "receive_id"]);
  assert.equal(request.body.receive_id, "ou_boss");
  assert.equal(request.body.msg_type, "interactive");
  assert.equal(typeof request.body.content, "string");
  assert.deepEqual(JSON.parse(request.body.content), {
    config: { wide_text_mode: true },
    header: { template: "blue", title: { tag: "plain_text", content: "T" } },
    elements: [{ tag: "div", text: { tag: "lark_md", content: toCardText(DAILY) } }],
  });

  await sendIn(runtimeOf({ BRIEF_FEISHU_RECEIVE_ID: "boss@example.invalid", BRIEF_FEISHU_RECEIVE_TYPE: "Email" }), { title: "T", content: DAILY, channels: ["feishu_user"] });
  assert.equal(lastCall(FS_MESSAGE).query.receive_id_type, "email", "类型不分大小写");
  assert.equal(lastCall(FS_MESSAGE).body.receive_id, "boss@example.invalid");
  const badType = createRuntime({ env: channels("http://127.0.0.1:1", { BRIEF_FEISHU_RECEIVE_TYPE: "phone" }), workspace });
  assert.match(badType.channels.list.find((channel) => channel.id === "feishu_user").problem, /^飞书接收人 ID 类型只能填 open_id、user_id、union_id、email，收到的是「phone」。$/);
  await assert.rejects(badType.tools.call("send_briefing", { title: "T", content: DAILY, channels: ["feishu_user"] }), /通道「飞书机器人私聊」的配置有问题：飞书接收人 ID 类型只能填/);
});

test("企业微信群机器人：4096 字节上限内分段、列表转圆点、引用保留", async () => {
  const before = mock.callsTo(WC_HOOK).length;
  const result = await sendIn(runtimeOf(), { title: "T", content: longBody(6), channels: ["wecom_group"] });
  assert.equal(result.isError, false, result.text);
  const sends = mock.callsTo(WC_HOOK).slice(before);
  assert.equal(sends.length, 2, "每段 882 字节，一条放 4 段");
  assert.deepEqual(
    sends.map((call) => call.body),
    [
      { msgtype: "markdown", markdown: { content: longBody(4) } },
      { msgtype: "markdown", markdown: { content: `**T（2/2）**\n\n${longBody(6).split("\n\n").slice(4).join("\n\n")}` } },
    ],
  );
  for (const call of sends) assert.ok(Buffer.byteLength(call.body.markdown.content, "utf8") <= 4096);
  assert.match(result.text, /共 2 条，发出 2 条/);

  await sendIn(runtimeOf(), { title: "T", content: DAILY, channels: ["wecom_group"] });
  const md = lastCall(WC_HOOK).body.markdown.content;
  assert.match(md, /^# 新能源汽车行业日报（12月13日）\n\n> 信息截至 2026-12-13 08:00。\n\n## 一、今日要点\n\n• \*\*补贴退坡\*\*/);
  assert.ok(!/\n- /.test(md), "企业微信的 markdown 不认列表，已转成圆点");
});

test("企业微信应用消息：纯文本、2048 字节上限、digest 优先、无效成员的提醒", async () => {
  const before = mock.callsTo(WC_SEND).length;
  const result = await sendIn(runtimeOf(), { title: TITLE, content: DAILY, channels: ["wecom_user"], link_url: "https://example.invalid/full" });
  assert.equal(result.isError, false, result.text);
  assert.deepEqual(mock.callsTo(WC_TOKEN).slice(-1)[0].query, { corpid: KEYS.wecomCorpId, corpsecret: KEYS.wecomSecret });
  const request = mock.callsTo(WC_SEND).slice(before).at(-1);
  assert.match(request.query.access_token, /^wc-\d+$/);
  assert.deepEqual(request.body, {
    touser: "boss",
    msgtype: "text",
    agentid: 1000002,
    text: { content: `${toPlain(DAILY)}\n\n全文：https://example.invalid/full` },
    safe: 0,
    enable_id_trans: 0,
    enable_duplicate_check: 0,
  });

  // 没给 digest 又放不下：唯一的通道没准备好，工具直接报错，一条都不发。
  await assert.rejects(
    runtimeOf().tools.call("send_briefing", { title: "T", content: longBody(6), channels: ["wecom_user"] }),
    /企业微信应用消息：「企业微信应用消息」在微信里只能显示纯文本，一条最多 2048 字节（约 680 个汉字）；这份内容转成纯文本后有 \d+ 字节，放不下。请提供 digest：一段 300 到 600 字的精华版，来源链接写完整网址。/,
  );
  assert.equal(mock.callsTo(WC_SEND).length, before + 1, "放不下就不发");

  const digest = "今日三点：\n\n1. 补贴口径调整\n2. 两家车企销量同比增长\n3. 明细见全文";
  await sendIn(runtimeOf(), { title: "T", content: longBody(6), channels: ["wecom_user"], digest });
  assert.equal(lastCall(WC_SEND).body.text.content, toPlain(digest));
  await assert.rejects(
    runtimeOf().tools.call("send_briefing", { title: "T", content: DAILY, channels: ["wecom_user"], digest: longBody(5) }),
    /转成纯文本后有 \d+ 字节，放不下。请提供 digest/,
    "digest 本身太长同样发不出去",
  );

  const ghost = await sendIn(runtimeOf({ BRIEF_WECOM_TO_USER: "boss|ghost" }), { title: "T", content: DAILY, channels: ["wecom_user"] });
  assert.deepEqual(ghost.channels[0].warnings, ["这些成员没有收到：ghost。对方不在通讯录里，或不在应用的可见范围内。"]);
});

test("Server酱 与 PushPlus：表单 / JSON 消息体、标题截短、已受理的说明", async () => {
  const longTitle = "标".repeat(40);
  const sc = await sendIn(runtimeOf(), { title: longTitle, content: DAILY, channels: ["serverchan"] });
  assert.equal(sc.isError, false, sc.text);
  const request = lastCall(SC_SEND);
  assert.match(request.contentType, /^application\/x-www-form-urlencoded/);
  assert.deepEqual(request.body, { title: `${"标".repeat(31)}…`, desp: DAILY });

  const pp = await sendIn(runtimeOf(), { title: "T", content: DAILY, channels: ["pushplus"] });
  assert.equal(pp.isError, false, pp.text);
  assert.equal(pp.text, `已推送到 1 个通道：\n- pushplus（PushPlus）：共 1 条，发出 1 条；平台已受理，异步发送`);
  assert.deepEqual(lastCall(PP_SEND).body, { token: KEYS.pushplusToken, title: "T", content: DAILY, template: "markdown" });
});

test("长正文分段：续条带（i/n）、末条带全文链接、超出条数上限时不发", async () => {
  const before = mock.callsTo(ROBOT).length;
  const result = await sendIn(runtimeOf(), { content: `# 长文内参\n\n${longBody(16)}`, channels: ["dingtalk_group"], link_url: "https://example.invalid/full", dedupe_key: "long 1" });
  assert.equal(result.isError, false, result.text);
  assert.equal(result.dedupe_key, "long-1", "去重键里的空白并成连字符");
  assert.equal(result.title, "长文内参");
  const sends = mock.callsTo(ROBOT).slice(before);
  assert.equal(sends.length, 3);
  assert.deepEqual(
    sends.map((call) => call.body.markdown.title),
    ["长文内参", "长文内参（2/3）", "长文内参（3/3）"],
  );
  const texts = sends.map((call) => call.body.markdown.text);
  assert.ok(texts.every((text) => measureChars(text) <= 2000), "每条不超过 2000 字");
  const footer = "\n\n全文：https://example.invalid/full";
  assert.ok(texts[0].startsWith("# 长文内参\n\n第1段：") && texts[0].endsWith(`第6段：${"字".repeat(290)}`), "第一条不带链接");
  assert.ok(texts[1].startsWith("**长文内参（2/3）**\n\n第7段：") && texts[1].endsWith(`第12段：${"字".repeat(290)}`));
  assert.ok(texts[2].startsWith("**长文内参（3/3）**\n\n第13段：") && texts[2].endsWith(`第16段：${"字".repeat(290)}${footer}`), "全文链接只附在最后一条");
  assert.equal(
    [
      texts[0].replace("# 长文内参\n\n", ""),
      texts[1].replace(/^\*\*长文内参（2\/3）\*\*\n\n/, ""),
      texts[2].replace(/^\*\*长文内参（3\/3）\*\*\n\n/, "").slice(0, -footer.length),
    ].join("\n\n"),
    longBody(16),
    "几条拼起来就是原文，不丢不重",
  );

  const blocked = mock.callsTo(ROBOT).length;
  // 飞书卡片：整条消息体上限 30KB，正文按 28KB 一张来拆，最多 3 张。
  const cardsBefore = mock.callsTo(FS_HOOK).length;
  const cards = await sendIn(runtimeOf(), { title: "T", content: longBody(90), channels: ["feishu_group"] });
  assert.equal(cards.isError, false, cards.text);
  assert.equal(cards.channels[0].total, 3);
  const sizes = mock.callsTo(FS_HOOK).slice(cardsBefore).map((call) => call.bytes);
  assert.equal(sizes.length, 3);
  assert.ok(sizes.every((size) => size <= 30 * 1024), `每张卡片不超过 30KB：${sizes}`);
  assert.ok(Math.min(...sizes) > 20 * 1024, `拆得足够满，不是每张只放一点：${sizes}`);
  await assert.rejects(
    runtimeOf().tools.call("send_briefing", { title: "T", content: longBody(100), channels: ["feishu_group"] }),
    /正文太长：在这个通道要拆成 4 条消息，最多 3 条。/,
  );

  // 超出条数：唯一的通道没准备好，工具直接报错，一条都不发。
  await assert.rejects(runtimeOf().tools.call("send_briefing", { title: "T", content: longBody(40), channels: ["dingtalk_group"] }), /正文太长：在这个通道要拆成 7 条消息，最多 6 条。请精简正文，或只推送精华版（digest）。/);
  assert.equal(mock.callsTo(ROBOT).length, blocked, "超出条数时一条都不发");
});

test("分段贴着上限：续条的标题行和末条的全文链接都算在单条上限里", async () => {
  const link = "https://example.invalid/full";
  const sendDingtalk = (content) => sendIn(runtimeOf(), { title: "T", content, channels: ["dingtalk_group"], link_url: link });
  const lastTexts = (route, count, pick) => mock.callsTo(route).slice(-count).map(pick);

  // 钉钉按字符数，一条 2000。续条标题行「**T（6/6）**」加两个换行是 12 个字，全文链接那一段是 33 个字，
  // 所以正文每条最多放 1955 个字。两段 990 字不加这些正好放得下，算上就超了：必须分成两条。
  const nineHundred = (count) => Array.from({ length: count }, () => "字".repeat(990)).join("\n\n");
  const two = await sendDingtalk(nineHundred(2));
  assert.equal(two.isError, false, two.text);
  assert.equal(two.channels[0].total, 2);
  const texts = lastTexts(ROBOT, 2, (call) => call.body.markdown.text);
  assert.deepEqual(texts, [nineHundred(1), `**T（2/2）**\n\n${nineHundred(1)}\n\n全文：${link}`]);
  assert.ok(texts.every((text) => measureChars(text) <= 2000), "每条都不超过 2000 字");
  assert.equal((await sendDingtalk("字".repeat(1955))).channels[0].total, 1, "留出余量后，正好放得下的最长正文");
  assert.equal((await sendDingtalk("字".repeat(1956))).channels[0].total, 2, "多一个字就要分两条");

  // 企业微信群机器人按字节，一条 4096 字节。两段各 2040 字节，同样必须分成两条；假平台会拒绝超长的消息。
  const bytes = (count) => Array.from({ length: count }, () => "字".repeat(680)).join("\n\n");
  const wecom = await sendIn(runtimeOf(), { title: "T", content: bytes(2), channels: ["wecom_group"], link_url: link });
  assert.equal(wecom.isError, false, wecom.text);
  assert.equal(wecom.channels[0].total, 2);
  const markdowns = lastTexts(WC_HOOK, 2, (call) => call.body.markdown.content);
  assert.deepEqual(markdowns, ["字".repeat(680), `**T（2/2）**\n\n${"字".repeat(680)}\n\n全文：${link}`]);
  assert.ok(markdowns.every((text) => measureBytes(text) <= 4096));
});

test("dry_run：只预览，不发请求", async () => {
  const before = mock.state.calls.length;
  const result = await sendIn(runtimeOf(), { title: "T", content: DAILY, channels: ["dingtalk_group", "wecom_user"], dry_run: true });
  assert.equal(result.isError, false, result.text);
  assert.equal(mock.state.calls.length, before);
  assert.equal(result.dry_run, true);
  assert.deepEqual(
    result.channels.map((channel) => [channel.id, channel.status, channel.total]),
    [["dingtalk_group", "dry-run", 1], ["wecom_user", "dry-run", 1]],
  );
  assert.match(result.text, /^预演完成，没有发送。标题：T\n- dingtalk_group（钉钉群机器人）：将发送 1 条\n- wecom_user（企业微信应用消息）：将发送 1 条\n第一个通道第 1 条消息的标题：「T」，\d+ 字（\d+ 字节）。开头：\n# 新能源汽车行业日报（12月13日）\n\n> 信息截至 2026-12-13 08:00。\n\n## 一、今日要点\n\n- \*\*补贴退坡\*\*/);
});

test("先做本地准备、全部通过才发：有一个通道放不下时一条都不发", async () => {
  const before = mock.state.calls.length;
  await assert.rejects(
    runtimeOf().tools.call("send_briefing", { title: "T", content: longBody(6), channels: ["dingtalk_group", "wecom_user"] }),
    /没有发送任何消息。先解决这些问题再发：\n- 企业微信应用消息：「企业微信应用消息」在微信里只能显示纯文本，一条最多 2048 字节/,
  );
  assert.equal(mock.state.calls.length, before, "钉钉那条也没有发");
});

test("去重：同一个键不重发；只发一半后重跑只补发剩下的；结果不明有冷静期", async () => {
  let now = Date.now();
  const logs = join(workspace, "logs", "dedupe");
  const runtime = runtimeOf({}, { clock: () => now, dataDir: logs });
  const key = "2026-12-13-ev-daily";
  const args = { title: TITLE, content: DAILY, channels: ["dingtalk_group"], dedupe_key: key };
  assert.equal((await sendIn(runtime, args)).channels[0].status, "sent");
  const sent = mock.callsTo(ROBOT).length;
  const again = await sendIn(runtime, args);
  assert.equal(again.isError, false, again.text);
  assert.equal(again.text, `已推送到 1 个通道：\n- dingtalk_group（钉钉群机器人）：共 1 条，1 条此前已发出、这次跳过`);
  assert.deepEqual([again.channels[0].status, again.channels[0].repeated, again.channels[0].sent], ["skipped", 1, 0]);
  assert.equal(mock.callsTo(ROBOT).length, sent, "没有重发");
  // 不带去重键不受影响；换一个键（比如当天另一期）照常发。
  await sendIn(runtime, { ...args, dedupe_key: undefined });
  await sendIn(runtime, { ...args, dedupe_key: `${key}-evening` });
  assert.equal(mock.callsTo(ROBOT).length, sent + 2);
  // 20 小时后同一个键可以再发（对应第二天的同一期）。
  now += SENT_TTL_MS;
  assert.equal((await sendIn(runtime, args)).channels[0].sent, 1);

  // 三条消息：第 2 条被平台拒绝，第 3 条没有尝试。重跑同一个键，只补发第 2、3 条。
  const partialKey = "2026-12-13-long";
  const partialArgs = { title: "长文", content: longBody(16), channels: ["dingtalk_group"], dedupe_key: partialKey };
  mock.state.fail.set(ROBOT, [null, { status: 200, body: { errcode: 300005, errmsg: "token is not exist" } }]);
  const half = await sendIn(runtime, partialArgs);
  assert.equal(half.isError, true);
  assert.equal(
    half.text,
    "0 个通道已推送，1 个没有发完：\n- dingtalk_group（钉钉群机器人）：共 3 条，已发出 1 条；这一条没有送达。Webhook 地址不对，或这个机器人已经从群里移除：到群设置里重新复制 Webhook。（errcode 300005）\n" +
      "带同一个 dedupe_key 再发一次，只会补发没有送达的那几条。标着「可能已送达」的，先确认对方收到没有，不要直接重发。",
  );
  assert.deepEqual([half.channels[0].status, half.channels[0].sent, half.channels[0].error.delivered], ["partial", 1, "no"]);
  const resumed = await sendIn(runtime, partialArgs);
  assert.equal(resumed.isError, false, resumed.text);
  assert.equal(resumed.text, `已推送到 1 个通道：\n- dingtalk_group（钉钉群机器人）：共 3 条，发出 2 条，1 条此前已发出、这次跳过`);
  assert.deepEqual(
    mock.callsTo(ROBOT).slice(-2).map((call) => call.body.markdown.title),
    ["长文（2/3）", "长文（3/3）"],
    "只补发了没发出去的两条",
  );
  const log = JSON.parse(await readFile(join(logs, "sent-log.json"), "utf8"));
  assert.deepEqual(
    log.entries.map((entry) => [entry.key, entry.state]),
    [
      [`${key}#1`, "sent"],
      [`${key}-evening#1`, "sent"],
      [`${key}#1`, "sent"],
      [`${partialKey}#1`, "sent"],
      [`${partialKey}#2`, "sent"],
      [`${partialKey}#3`, "sent"],
    ],
  );

  // 超时：结果不明，进入 10 分钟冷静期；过了冷静期才能再发。
  now += 60_000;
  const unsureArgs = { title: "T", content: DAILY, channels: ["dingtalk_group"], dedupe_key: "unsure" };
  mock.state.fail.set(ROBOT, [{ hold: true }]);
  const timed = runtimeOf({}, { timeoutMs: 400, clock: () => now, dataDir: logs });
  const unsure = await sendIn(timed, unsureArgs);
  assert.equal(unsure.channels[0].error.delivered, "unknown");
  assert.match(unsure.text, /请求超时，这一条可能已经送达，也可能没有。先确认对方有没有收到，再决定要不要重发。/);
  const held = mock.callsTo(ROBOT).length;
  now += 5 * 60_000;
  const blocked = await sendIn(timed, unsureArgs);
  assert.equal(blocked.isError, true);
  assert.equal(blocked.channels[0].status, "failed");
  assert.match(
    blocked.text,
    /第 1 条上一次发送的结果不明，5 分钟内不会重发，免得对方收到两条。先在「钉钉群机器人」里确认这一条到了没有：到了就结束；没到就过了这段时间再发。/,
  );
  assert.equal(mock.callsTo(ROBOT).length, held, "冷静期内没有发");
  now += UNCERTAIN_TTL_MS;
  assert.equal((await sendIn(timed, unsureArgs)).channels[0].sent, 1, "过了冷静期可以再发");
});

test("平台拒绝时翻译成原因和下一步；不自动重试", async () => {
  const run = async (overrides, args, pattern, { switches, requests = 1, delivered = "no" } = {}) => {
    Object.assign(mock.state.switches, switches ?? {});
    const before = mock.state.calls.length;
    try {
      const result = await sendIn(runtimeOf(overrides), { title: "T", content: DAILY, ...args });
      assert.equal(result.isError, true, result.text);
      assert.match(result.text, pattern);
      assert.equal(result.channels[0].error.delivered, delivered);
      return result;
    } finally {
      // requests 可以是一个数，或 [最少, 最多]：应用类接口如果缓存里已有 token，就少一次取 token 的请求。
      const range = Array.isArray(requests) ? requests : [requests, requests];
      const made = mock.state.calls.length - before;
      assert.ok(made >= range[0] && made <= range[1], `没有自动重试（发出 ${made} 个请求，应在 ${range[0]} 到 ${range[1]} 之间）：${pattern}`);
      for (const name of Object.keys(switches ?? {})) delete mock.state.switches[name];
    }
  };
  const base = mock.origin;
  const group = (channel) => ({ channels: [channel] });

  await run({ BRIEF_DINGTALK_WEBHOOK: `${base}/robot/send?access_token=bad` }, group("dingtalk_group"), /Webhook 地址不对，或这个机器人已经从群里移除：到群设置里重新复制 Webhook。（errcode 300005）/);
  mock.state.fail.set(ROBOT, [{ status: 200, body: { errcode: 90018, errmsg: "send too fast" } }]);
  await run({}, group("dingtalk_group"), /发送太频繁被限流（每个机器人每分钟 20 条），大约 10 分钟后再试。（errcode 90018）/);
  await run({}, group("dingtalk_group"), /机器人开启了「自定义关键词」，但消息里没有那个关键词：在标题里带上关键词，或改用加签。（errcode 310000）/, { switches: { dingtalkKeyword: "内参" } });
  // 密钥填错要用没出现过的应用标识来测：之前用过的标识在插件里还缓存着有效 token。
  await run({ BRIEF_DINGTALK_APP_KEY: "dingo_app_key_0011", BRIEF_DINGTALK_APP_SECRET: "bad" }, group("dingtalk_user"), /获取钉钉 access_token 失败：AppKey 或 AppSecret 不对。到钉钉开放平台该应用的「凭证与基础信息」里核对。/);
  await run({}, group("dingtalk_user"), /应用没有发送消息的权限：到钉钉开放平台该应用的「权限管理」里开通机器人发送消息的权限，再重新发布版本。（code Forbidden\.AccessDenied\.AccessTokenPermissionDenied）/, {
    switches: { dingtalkPermission: true },
    requests: [1, 2],
  });

  await run({ BRIEF_FEISHU_WEBHOOK: `${base}/open-apis/bot/v2/hook/bad` }, group("feishu_group"), /Webhook 地址不对，或这个机器人已经从群里移除：到群设置里重新复制 Webhook。（code 19001）/);
  await run({}, group("feishu_group"), /机器人开启了「自定义关键词」，但消息里没有那个关键词：在标题里带上关键词，或改用签名校验。（code 19024）/, { switches: { feishuKeyword: "内参" } });
  await run({ BRIEF_FEISHU_APP_ID: "cli_app_0012", BRIEF_FEISHU_APP_SECRET: "bad" }, group("feishu_user"), /获取飞书 tenant_access_token 失败：App ID 或 App Secret 不对。在开发者后台该应用的「凭证与基础信息」里核对。/);
  await run({}, group("feishu_user"), /应用没有发送消息的权限：在开发者后台该应用的「权限管理」里开通 im:message:send_as_bot（或 im:message），再重新发布版本。（code 99991672）/, {
    switches: { feishuDenied: true },
    requests: [1, 2],
  });

  await run({ BRIEF_WECOM_WEBHOOK: `${base}/cgi-bin/webhook/send?key=bad` }, group("wecom_group"), /Webhook 地址不对，或这个机器人已经从群里移除：到群设置里重新复制 Webhook。（errcode 93000）/);
  await run({ BRIEF_WECOM_CORP_ID: "ww_bad" }, group("wecom_user"), /获取企业微信 access_token 失败：CorpID 不对。核对企业 ID 和该应用的 Secret（errcode 40013）。/);
  await run({ BRIEF_WECOM_CORP_ID: "ww_corp_0013", BRIEF_WECOM_CORP_SECRET: "bad" }, group("wecom_user"), /获取企业微信 access_token 失败：企业微信返回：invalid credential。核对企业 ID 和该应用的 Secret（errcode 40001）。/);
  await run({}, group("wecom_user"), /本机的出口 IP（203\.0\.113\.7）不在应用的可信 IP 里：到企业微信管理后台该应用的详情页，在「企业可信IP」里加上这个地址后重试。（errcode 60020）/, {
    switches: { wecomIpBlocked: true },
    requests: [1, 2],
  });

  await run({ BRIEF_SERVERCHAN_KEY: "SCTBADKEY000001" }, group("serverchan"), /SendKey 不对：到 Server酱 的 SendKey 页面重新复制。（code 40001）/);
  await run({ BRIEF_PUSHPLUS_TOKEN: "00000000000000000000000000000000" }, group("pushplus"), /token 不对：到 PushPlus 官网的「一对一推送」页重新复制 token。（code 903）/);
  await run({}, group("pushplus"), /PushPlus 账号还没有实名认证，不能调用发送接口。（code 905）/, { switches: { pushplusUnverified: true } });
  await run({}, group("pushplus"), /今天的推送次数已用完，平台暂停了发送。（code 900）/, { switches: { pushplusQuota: true } });

  // 应答里没有认得出的结果码（比如网关的错误页）：5xx 算结果不明，4xx 算没送达。
  mock.state.fail.set(ROBOT, [{ status: 502, raw: "<html><body>bad gateway</body></html>" }]);
  const gateway = await run({}, group("dingtalk_group"), /平台返回了认不出的应答（HTTP 502，bad gateway），这条消息可能送达也可能没有。/, { delivered: "unknown" });
  assert.equal(gateway.channels[0].status, "failed");
  mock.state.fail.set(ROBOT, [{ status: 404, raw: "nope" }]);
  await run({}, group("dingtalk_group"), /平台返回了认不出的应答（HTTP 404，nope），没有送达。/);
  // 认不出但带了说明的 JSON：把原文带上，方便排查。
  mock.state.fail.set(ROBOT, [{ status: 200, body: { message: "something odd" } }]);
  await run({}, group("dingtalk_group"), /平台返回了认不出的应答（HTTP 200，{"message":"something odd"}），没有送达。/);
});

test("网络层失败：连不上算没送达；重定向不跟随；接口地址只认本机", async () => {
  // 一个刚关掉的端口：连上去就被拒。
  const probe = createServer();
  await new Promise((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const closedPort = probe.address().port;
  await new Promise((resolve) => probe.close(resolve));
  const refused = await sendIn(runtimeOf({ BRIEF_DINGTALK_WEBHOOK: `http://127.0.0.1:${closedPort}/robot/send?access_token=x` }), { title: "T", content: DAILY, channels: ["dingtalk_group"] });
  assert.match(refused.text, /连不上平台接口：检查本机网络后重试。/);
  assert.equal(refused.channels[0].error.delivered, "no");

  // 平台回了个带跳转地址的 302：不跟过去——凭证在网址里，跟着跳就把凭证带到了别的地址。
  mock.state.fail.set(ROBOT, [{ status: 302, raw: "", headers: { location: `${mock.origin}/elsewhere` } }]);
  const redirected = await sendIn(runtimeOf(), { title: "T", content: DAILY, channels: ["dingtalk_group"] });
  assert.match(redirected.text, /平台返回了重定向（HTTP 302），这一条没有发送。/);
  assert.equal(redirected.channels[0].error.delivered, "no");
  assert.equal(mock.state.calls.filter((call) => call.path === "/elsewhere").length, 0, "没有跟着跳转走");

  // BRIEF_*_API_BASE 只给自测用：指向别的机器的值一律忽略。
  const env = (value) => ({ BRIEF_DINGTALK_API_BASE: value, ZCODE_PROJECT_DIR: workspace });
  assert.equal(createRuntime({ env: env(mock.origin), workspace }).baseUrl("dingtalk", "fallback"), mock.origin);
  assert.equal(createRuntime({ env: env("https://evil.invalid"), workspace }).baseUrl("dingtalk", "fallback"), "fallback");
  assert.equal(createRuntime({ env: env("not a url"), workspace }).baseUrl("dingtalk", "fallback"), "fallback");
  assert.equal(createRuntime({ env: env("${CLAUDE_PLUGIN_DATA}"), workspace }).baseUrl("dingtalk", "fallback"), "fallback");
});

test("file_path：标题取自一级标题，正文与文件一致；越界、缺失、空文件都在发请求前拦下", async () => {
  const result = await sendIn(runtimeOf(), { file_path: "briefings/2026-12-13-ev-daily.md", channels: ["dingtalk_group"] });
  assert.equal(result.isError, false, result.text);
  assert.equal(result.title, TITLE);
  assert.deepEqual(lastCall(ROBOT).body, { msgtype: "markdown", markdown: { title: TITLE, text: DAILY } });
  // 显式的 title 优先；绝对路径也行。
  await sendIn(runtimeOf(), { file_path: join(workspace, "briefings", "2026-12-13-ev-daily.md"), title: "今天的内参", channels: ["dingtalk_group"] });
  assert.equal(lastCall(ROBOT).body.markdown.title, "今天的内参");
  // 没有标题行的文件：取第一行有字的段落当标题。
  await sendIn(runtimeOf(), { file_path: "no-title.md", channels: ["dingtalk_group"] });
  assert.equal(lastCall(ROBOT).body.markdown.title, "只是一段没有标题的正文。");

  const before = mock.state.calls.length;
  const reject = (args, pattern) => assert.rejects(runtimeOf().tools.call("send_briefing", args), pattern);
  const to = { channels: ["dingtalk_group"] };
  await reject({ ...to, file_path: "..\\outside.md" }, /file_path 必须在工作区内/);
  await reject({ ...to, file_path: "briefings/missing.md" }, /file_path 读不到：briefings\/missing\.md/);
  await reject({ ...to, file_path: "briefings" }, /file_path 不是普通文件：briefings/);
  await reject({ ...to, file_path: "empty.md" }, /正文是空的。/);
  await reject({ ...to, content: "  \n " }, /正文是空的。/);
  await reject({ ...to, file_path: "empty.md", content: "x" }, /content 和 file_path 必须给其中一个/);
  await reject({ ...to }, /content 和 file_path 必须给其中一个/);
  await reject({ ...to, content: "![](https://example.invalid/a.png)" }, /缺少标题：给 title 参数，或让正文的第一行是「# 标题」。/);
  assert.equal(mock.state.calls.length, before, "这些都没有产生请求");
});

test("通道与参数校验", async () => {
  const before = mock.state.calls.length;
  const reject = (args, pattern) => assert.rejects(runtimeOf().tools.call("send_briefing", args), pattern);
  const to = { title: "T", content: DAILY };
  await reject({ ...to, channels: ["nope"] }, /没有叫「nope」的通道。可用：dingtalk_group、dingtalk_user、feishu_group、feishu_user、wecom_group、wecom_user、serverchan、pushplus。/);
  await reject({ ...to, style: "warm" }, /不支持的参数：style。只支持 title、content、file_path、digest、channels、link_url、dedupe_key、dry_run。/);
  await reject({ title: "T", content: 42 }, /content 必须是字符串。/);
  await reject({ ...to, channels: "dingtalk_group" }, /channels 必须是字符串数组。/);
  await reject({ ...to, channels: ["dingtalk_group", ""] }, /channels 的第 2 项必须是非空字符串。/);
  await reject({ ...to, dry_run: "yes" }, /dry_run 必须是布尔值。/);
  await reject({ ...to, link_url: "javascript:alert(1)" }, /link_url 必须是完整的 http 或 https 网址。/);
  await reject({ ...to, link_url: "example.invalid/a" }, /link_url 必须是完整的 http 或 https 网址。/);
  await reject({ title: "标".repeat(201), content: DAILY }, /title 超过 200 字的上限（现在 201 字）。/);
  await reject({ title: "T", content: "字".repeat(100_001) }, /content 超过 100000 字的上限（现在 100001 字）。/);
  await reject([], /参数必须是对象。/);
  await assert.rejects(runtimeOf().tools.call("list_channels", { extra: 1 }), /不支持的参数：extra。这个工具不接受参数。/);
  assert.equal(mock.state.calls.length, before, "这些都没有产生请求");
  // 通道名重复只算一个。
  assert.deepEqual((await sendIn(runtimeOf(), { ...to, channels: ["dingtalk_group", "dingtalk_group"] })).channels.map((channel) => channel.id), ["dingtalk_group"]);

  // 配置里的 Webhook：必须是 https（本机地址除外），不能带账号密码，要带凭证参数。
  const problemOf = (overrides) =>
    createRuntime({ env: channels("https://127.0.0.1:1", overrides), workspace }).channels.list.map((channel) => channel.problem).find(Boolean);
  assert.equal(problemOf({ BRIEF_DINGTALK_WEBHOOK: "http://oapi.dingtalk.com/robot/send?access_token=x" }), "钉钉群机器人 Webhook 必须以 https:// 开头。");
  assert.equal(problemOf({ BRIEF_DINGTALK_WEBHOOK: "https://user:pw@oapi.dingtalk.com/robot/send?access_token=x" }), "钉钉群机器人 Webhook 里不能带账号或密码。");
  assert.equal(problemOf({ BRIEF_DINGTALK_WEBHOOK: "https://oapi.dingtalk.com/robot/send" }), "钉钉群机器人 Webhook 里没有 access_token：请复制完整的地址，应形如 https://oapi.dingtalk.com/robot/send?access_token=…");
  assert.equal(problemOf({ BRIEF_DINGTALK_WEBHOOK: "dingtalk" }), "钉钉群机器人 Webhook 不是一个完整的网址：请把平台给出的 Webhook 地址完整复制过来，以 https:// 开头。");
  assert.equal(problemOf({ BRIEF_WECOM_WEBHOOK: "https://qyapi.weixin.qq.com/cgi-bin/webhook/send" }), "企业微信群机器人 Webhook 里没有 key：请复制完整的地址，应形如 https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=…");
  assert.match(problemOf({ BRIEF_DINGTALK_USER_IDS: Array.from({ length: 21 }, (_, index) => `u${index}`).join("|") }), /钉钉机器人单聊一次最多发给 20 个人，收到 21 个。/);
  assert.match(problemOf({ BRIEF_DINGTALK_USER_IDS: " , " }), /钉钉接收人 UserId 不能为空。/);
  assert.match(problemOf({ BRIEF_WECOM_TO_USER: " , " }), /企业微信接收人 UserID 不能为空。/);
  assert.equal(
    createRuntime({ env: channels("https://127.0.0.1:1"), workspace }).channels.list.every((channel) => !channel.problem),
    true,
  );

  // 不指定通道时发到配置里写的那几个。
  assert.deepEqual((await sendIn(runtimeOf(), to)).channels.map((channel) => channel.id), ["dingtalk_group", "pushplus"]);
  // 只配了一个通道、没配默认通道：发到那一个。
  const single = createRuntime({
    env: { BRIEF_SERVERCHAN_KEY: KEYS.serverchanKey, BRIEF_SERVERCHAN_API_BASE: mock.origin, BRIEF_DATA_DIR: join(workspace, "logs", "single") },
    workspace,
  });
  assert.deepEqual((await sendIn(single, to)).channels.map((channel) => channel.id), ["serverchan"]);
  assert.match(textOf(await single.tools.call("list_channels", {})), /\n不指定通道时发到第一个可用的通道；要固定几个，在插件配置的「默认推送通道」里填。$/);
});

test("额外通道：再加一个群；写错时说清楚哪里错", async () => {
  const runtime = runtimeOf({
    BRIEF_EXTRA_CHANNELS: JSON.stringify([{ id: "team-group", type: "dingtalk_group", webhook: `${mock.origin}/robot/send?access_token=${KEYS.dingtalkToken}` }]),
  });
  assert.equal(runtime.channels.list.length, 9);
  const result = await sendIn(runtime, { title: "T", content: DAILY, channels: ["team-group"] });
  assert.equal(result.isError, false, result.text);
  assert.match(result.text, /- team-group（钉钉群机器人）：共 1 条，发出 1 条/);

  const bad = (value, pattern) => assert.throws(() => runtimeOf({ BRIEF_EXTRA_CHANNELS: value }), pattern);
  bad("not json", /「额外通道」不是合法的 JSON/);
  bad(JSON.stringify({ id: "x" }), /「额外通道」应是一个数组，每项一个通道对象。/);
  bad(JSON.stringify(["x"]), /「额外通道」第 1 项不是对象。/);
  bad(JSON.stringify([{ id: "Bad Id", type: "dingtalk_group" }]), /「额外通道」第 1 项的 id 只能用小写字母、数字、连字符和下划线，且以字母或数字开头。/);
  bad(JSON.stringify([{ id: "dingtalk_group", type: "dingtalk_group" }]), /「额外通道」的 id「dingtalk_group」和内置通道重名，换一个名字。/);
  bad(JSON.stringify([{ id: "a", type: "sms" }]), /「额外通道」第 1 项的 type 不认识：只能是 dingtalk_group、dingtalk_user、feishu_group、feishu_user、wecom_group、wecom_user、serverchan、pushplus。/);
  bad(JSON.stringify([{ id: "a", type: "dingtalk_group" }, { id: "a", type: "pushplus" }]), /「额外通道」的 id「a」重复了。/);
  // 额外通道缺配置项时，报告缺的是哪一项。
  const missing = runtimeOf({ BRIEF_EXTRA_CHANNELS: JSON.stringify([{ id: "spare", type: "feishu_user", app_id: "cli_a", app_secret: "s" }]) });
  assert.match(textOf(await missing.tools.call("list_channels", {})), /\n- spare：飞书机器人私聊，[^。]+。缺：飞书接收人 ID。/);
  await assert.rejects(missing.tools.call("send_briefing", { title: "T", content: DAILY, channels: ["spare"] }), /通道「飞书机器人私聊」还没配置：缺 飞书接收人 ID。/);
});

test("经 stdio 协议推送已落盘的内参文件，并带上去重键", async () => {
  const response = await ok("send_briefing", { file_path: "briefings/2026-12-13-ev-daily.md", channels: ["dingtalk_group", "feishu_user"], dedupe_key: "stdio-1" });
  assert.match(textOf(response), /^已推送到 2 个通道：\n- dingtalk_group（钉钉群机器人）：共 1 条，发出 1 条\n- feishu_user（飞书机器人私聊）：共 1 条，发出 1 条$/);
  assert.equal(response.structuredContent.dedupe_key, "stdio-1");
  // 再发一次、这次不指定通道：走默认的两个通道，发过的那个跳过，另一个照常发。
  const again = await ok("send_briefing", { file_path: "briefings/2026-12-13-ev-daily.md", dedupe_key: "stdio-1" });
  assert.equal(
    textOf(again),
    "已推送到 2 个通道：\n- dingtalk_group（钉钉群机器人）：共 1 条，1 条此前已发出、这次跳过\n- pushplus（PushPlus）：共 1 条，发出 1 条；平台已受理，异步发送",
  );
  assert.deepEqual(
    again.structuredContent.channels.map((channel) => [channel.id, channel.status]),
    [["dingtalk_group", "skipped"], ["pushplus", "sent"]],
  );
});

test("宿主取消：被取消的调用不回结果，之后的调用照常", async () => {
  // 用一个会卡在网络上的调用：本地就能算完的调用在取消通知到达之前已经返回了，谈不上取消。
  // 等的时间要超过这个客户端的请求超时（1.5 秒）：取消没生效的话，超时后它会回一条结果。
  mock.state.fail.set(ROBOT, [{ hold: true }]);
  client.write({ id: 424242, method: "tools/call", params: { name: "send_briefing", arguments: { title: "T", content: DAILY, channels: ["dingtalk_group"] } } });
  client.notify("notifications/cancelled", { requestId: 424242 });
  await sleep(2600);
  assert.equal(client.stray.some((message) => message.id === 424242), false, "被取消的调用不应再回结果");
  assert.match(textOf(await ok("list_channels", {})), /可用的通道（8 个）/);
  assert.deepEqual(client.stray, []);
});

test("stdout 只有协议消息；平台侧没有收到越界请求", async () => {
  assert.deepEqual(client.problems, []);
  assert.deepEqual(mock.state.violations, []);
});

test("正文适配与分段", () => {
  assert.equal(extractTitle("# 标题一\n\n正文"), "标题一");
  assert.equal(extractTitle("开头一段\n\n## 只有二级标题"), "开头一段", "没有一级标题时取第一行有字的段落");
  assert.equal(extractTitle("前言一句\n\n# 真标题\n\n正文"), "真标题", "一级标题不在第一行时，也以它为准");
  assert.equal(extractTitle(""), undefined);
  assert.equal(extractTitle("![](https://a.invalid/i.png)"), undefined);

  assert.equal(toCardText("# 一\n## 二\n正文"), "**一**\n\n**二**\n\n正文");
  assert.equal(toSafeMarkdown("# 一\n> 引用"), "# 一\n\n> 引用");
  assert.equal(toPlain("# 一\n## 二\n正文"), "一\n\n二\n\n正文");
  assert.equal(toCardText("- a\n  - b\n    - c\n- 更深的还是三级\n1. x\n2) y"), "• a\n◦ b\n▪ c\n• 更深的还是三级\n1. x\n2. y");
  assert.equal(toCardText("| 甲 | 乙 |\n| :-- | --: |\n| 1 | 2 |"), "**甲** ｜ **乙**\n1 ｜ 2");
  assert.equal(toPlain("| 甲 | 乙 |\n| --- | --- |\n| 1 | 2 |"), "甲 ｜ 乙\n1 ｜ 2");
  assert.equal(toSafeMarkdown("| 甲 |\n| --- |\n| 1 |"), "**甲**\n1");
  assert.equal(toCardText(`${FENCE}\na *b*\n${FENCE}\n\n上\n\n---\n\n下`), "a *b*\n\n上\n\n下");
  assert.equal(
    toPlain("**粗**、__粗2__、*斜*、~~删~~、\x60代码\x60、[文字](https://a.invalid/x)、[https://a.invalid/y](https://a.invalid/y)、![图](https://a.invalid/i.png)、5 * 3 = 15 * 2、snake_case_name、<b>标签</b>"),
    "粗、粗2、斜、删、代码、文字、https://a.invalid/y、图、5 * 3 = 15 * 2、snake_case_name、标签",
  );
  assert.equal(
    toCardText("__粗__、\x60代码\x60、<b>x</b>、<font color=\x27red\x27>红</font>、<a href=\x27https://a.invalid\x27>文字</a>"),
    "**粗**、代码、x、<font color=\x27red\x27>红</font>、<a href=\x27https://a.invalid\x27>文字</a>",
  );
  assert.equal(toSafeMarkdown("<b>x</b>、<font color=\x22info\x22>绿</font>、\x60代码\x60"), "x、<font color=\x22info\x22>绿</font>、\x60代码\x60");
  assert.equal(measureChars("中a😀"), 3);
  assert.equal(measureBytes("中a"), 4);

  assert.deepEqual(findIssues("| a |\n![x](y)\n<b>\n" + FENCE, {}), []);
  assert.deepEqual(findIssues(DAILY, { html: true, code: true }), []);
  assert.equal(findIssues("| a | b |\n![x](y)", { tables: true, images: true }).length, 2);

  assert.deepEqual(splitBlocks("a\n\nb\n\nc", 4, measureChars), ["a\n\nb", "c"]);
  assert.deepEqual(splitBlocks("aaaa\nbbbb\ncccc", 10, measureChars), ["aaaa\nbbbb", "cccc"]);
  assert.deepEqual(splitBlocks("甲".repeat(6), 4, measureChars), ["甲甲甲甲", "甲甲"], "单段超限按字硬切");
  assert.deepEqual(splitBlocks("😀".repeat(5), 7, measureBytes), ["😀", "😀", "😀", "😀", "😀"], "硬切不切半个字");
  // 表格的各行不拆开：能把整张表放进一条就放，不会和前面的段落挤在一起把表拆开。
  assert.deepEqual(splitBlocks("前言\n| 甲甲甲甲 |\n| 甲甲甲甲 |", 17, measureChars), ["前言", "| 甲甲甲甲 |\n| 甲甲甲甲 |"]);
  assert.deepEqual(splitBlocks("| 甲甲甲甲 |\n| 甲甲甲甲 |\n| 甲甲甲甲 |", 18, measureChars), ["| 甲甲甲甲 |\n| 甲甲甲甲 |", "| 甲甲甲甲 |"], "放不下整张表时断在行与行之间");
  assert.deepEqual(splitBlocks("\n\n  \n\n一段\n\n", 10, measureChars), ["一段"]);
  assert.equal(cleanBody("a\r\nb\t\r\n\r\n\r\n\r\nc\u200B"), "a\nb\n\nc");
});

test("防重复记录：成功 20 小时、结果不明 10 分钟；损坏的文件当作空；并发写入不丢", async () => {
  const dir = await temp("industry-briefing-test-log-");
  const file = join(dir, "nested", "sent-log.json");
  let now = 1_000_000_000;
  const log = createSendLog(file);
  assert.equal(SENT_TTL_MS, 20 * 3600_000, "发成功后 20 小时内同一个键不重发");
  assert.equal(UNCERTAIN_TTL_MS, 10 * 60_000, "结果不明后 10 分钟内不重发");
  assert.equal(await log.recent("k#1", "dingtalk_group", now), undefined);
  await log.add("k#1", "dingtalk_group", "sent", now);
  assert.deepEqual(await log.recent("k#1", "dingtalk_group", now + SENT_TTL_MS - 1), { state: "sent", at: now });
  assert.equal(await log.recent("k#1", "dingtalk_group", now + SENT_TTL_MS), undefined, "满 20 小时就不再拦");
  assert.equal(await log.recent("k#1", "feishu_group", now + 1000), undefined, "按通道区分");
  assert.equal(await log.recent("k#2", "dingtalk_group", now + 1000), undefined, "按去重键区分");
  await log.add("u#1", "dingtalk_group", "uncertain", now);
  assert.deepEqual(await log.recent("u#1", "dingtalk_group", now + UNCERTAIN_TTL_MS - 1), { state: "uncertain", at: now });
  assert.equal(await log.recent("u#1", "dingtalk_group", now + UNCERTAIN_TTL_MS), undefined);
  // 并发写入不互相覆盖。
  await Promise.all(Array.from({ length: 20 }, (_, index) => log.add(`c${index}#1`, "pushplus", "sent", now)));
  assert.equal(JSON.parse(await readFile(file, "utf8")).entries.length, 22);
  // 30 天前的记录在下次写入时清掉。
  await log.add("new#1", "pushplus", "sent", now + 31 * 24 * 3600_000);
  assert.deepEqual(JSON.parse(await readFile(file, "utf8")).entries.map((entry) => entry.key), ["new#1"]);
  // 损坏的文件当作没有记录：宁可可能重复，也不因为一个日志文件挡住发送。
  await writeFile(file, "{not json");
  assert.equal(await log.recent("new#1", "pushplus", now), undefined);
  await log.add("x#1", "pushplus", "sent", now);
  assert.equal(JSON.parse(await readFile(file, "utf8")).entries.length, 1);
});

test("文本工具", () => {
  assert.equal(cleanEnv("${user_config.dingtalk_webhook}"), undefined, "没被替换的模板原文当作没有配置");
  assert.equal(cleanEnv("  "), undefined);
  assert.equal(cleanEnv(" abc "), "abc");
  assert.equal(utf8Bytes("中a"), 4);
  assert.equal(redactUrl("https://oapi.dingtalk.com/robot/send?access_token=SECRET&timestamp=1"), "https://oapi.dingtalk.com/robot/send", "查询串里的凭证不进输出");
  assert.equal(redactUrl("not a url"), "(无法解析的地址)");
});

test("文档与代码同步：通道名、工具名、参数名、示例、参考文件都对得上", async () => {
  const root = join(here, "..");
  const skillDir = join(root, "skills", "industry-briefing");
  const docs = { "README.md": await readFile(join(root, "README.md"), "utf8") };
  for (const name of ["SKILL.md", "research-method.md", "briefing-templates.md", "delivery-and-schedule.md"]) {
    docs[name] = await readFile(join(skillDir, name === "SKILL.md" ? name : join("references", name)), "utf8");
  }
  const all = Object.values(docs).join("\n");

  // 技能的 frontmatter：名字与目录一致，有触发说明。
  const front = /^---\n([\s\S]*?)\n---\n/.exec(docs["SKILL.md"]);
  assert.ok(front, "SKILL.md 有 frontmatter");
  assert.match(front[1], /^name: industry-briefing\n/);
  assert.match(front[1], /\ndescription: "[^"]{80,}/);

  // SKILL.md 里提到的参考文件都在。
  for (const [, name] of docs["SKILL.md"].matchAll(/\x60(research-method\.md|briefing-templates\.md|delivery-and-schedule\.md)\x60/g)) {
    await access(join(skillDir, "references", name));
  }

  // 文档里用反引号标出的下划线写法的名字，必须是通道名、工具名、参数名或配置项名：拼错了照样不报错，但照着做会失败。
  const tools = createRuntime({ env: { ZCODE_PROJECT_DIR: workspace }, workspace }).tools;
  const ids = providers.map((provider) => provider.type);
  const fieldNames = providers.flatMap((provider) => Object.keys(provider.fields));
  const known = new Set([
    ...ids,
    ...tools.list.map((tool) => tool.name),
    ...tools.list.flatMap((tool) => Object.keys(tool.inputSchema.properties)),
    ...fieldNames,
    ...FEISHU_RECEIVE_TYPES,
    "industry_briefing",
  ]);
  for (const [, token] of all.matchAll(/\x60([a-z]+(?:_[a-z_]+)+)\x60/g)) {
    assert.ok(known.has(token), `文档里的「${token}」不是通道名、工具名、参数名或配置项名`);
  }
  // 每个通道在 README 和通道说明里都有一行；两个工具在 README 里都有说明。
  for (const id of ids) {
    assert.ok(docs["README.md"].includes(`\x60${id}\x60`), `README 没有提到通道 ${id}`);
    assert.ok(docs["delivery-and-schedule.md"].includes(`\x60${id}\x60`), `通道说明没有提到通道 ${id}`);
  }
  for (const tool of tools.list) assert.ok(docs["README.md"].includes(`\x60${tool.name}\x60`), `README 没有提到工具 ${tool.name}`);

  // 通道说明里的 JSON 示例：能解析，字段名对，并且能被真实代码登记成通道。
  const examples = [...docs["delivery-and-schedule.md"].matchAll(/\x60{3}json\n([\s\S]*?)\n\x60{3}/g)].map((match) => match[1]);
  assert.equal(examples.length, 1, "通道说明里有一段 JSON 示例");
  const extra = JSON.parse(examples[0]);
  for (const item of extra) {
    assert.ok(ids.includes(item.type), `示例里的 type「${item.type}」不存在`);
    for (const key of Object.keys(item)) assert.ok(["id", "type", ...fieldNames].includes(key), `示例里出现了不认识的配置项「${key}」`);
  }
  const withExtra = createRuntime({ env: { BRIEF_EXTRA_CHANNELS: examples[0], ZCODE_PROJECT_DIR: workspace }, workspace });
  assert.deepEqual(withExtra.channels.list.map((channel) => channel.id), [...ids, ...extra.map((item) => item.id)]);

  // 文字卫生：没有零宽字符；中文之间没有误夹英文单词。
  for (const [name, text] of Object.entries(docs)) {
    assert.ok(!/[\u200B-\u200F\u202A-\u202E\u2060-\u2064\uFEFF]/.test(text), `${name} 含零宽或双向控制符`);
    const stray = [...text.matchAll(/[\u4e00-\u9fff]([A-Za-z]{2,})[\u4e00-\u9fff]/g)].map((match) => match[1]);
    assert.deepEqual(stray, [], `${name} 的中文之间夹着英文单词`);
  }
  assert.equal(withExtra.channels.list.filter((channel) => channel.ready).length, 2, "示例里的两个额外通道照着填就能用");
});
