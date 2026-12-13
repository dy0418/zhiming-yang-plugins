// 本地假平台：按 2026-12-13 核对的各家接口契约实现（地址、鉴权方式、签名算法、应答形状、长度上限），
// 让自测走真实的 HTTP 链路。它只用来验证插件发出的请求形状和对响应的解析，不代表平台对内容的真实处理。
import { createHmac, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";

export const KEYS = {
  dingtalkToken: "dt-webhook-token-0001",
  dingtalkSecret: "SECtestsecret0001",
  dingtalkAppKey: "dingo_app_key_0001",
  dingtalkAppSecret: "dingo_app_secret_0001",
  feishuToken: "0123456789abcdef0123456789abcdef",
  feishuSecret: "fs-sign-secret-0001",
  feishuAppId: "cli_app_0001",
  feishuAppSecret: "fs_app_secret_0001",
  wecomKey: "wecom-webhook-key-0001",
  wecomCorpId: "ww_corp_0001",
  wecomSecret: "wecom_app_secret_0001",
  serverchanKey: "SCT0001TESTKEY",
  pushplusToken: "0123456789abcdef0123456789abcdef",
};

// 应用标识允许带编号变化（dingo_app_key_0002 …），让每个用例能用独立的标识，互不共用 token 缓存。
const numbered = (value, base) => same(value, base) || new RegExp(`^${base.slice(0, -4)}\\d{4}$`).test(String(value ?? ""));

const same = (a, b) => {
  const left = Buffer.from(String(a ?? ""));
  const right = Buffer.from(String(b ?? ""));
  return left.length === right.length && timingSafeEqual(left, right);
};

function parseBody(contentType, bytes) {
  const text = bytes.toString("utf8");
  if (contentType.startsWith("application/json")) return text ? JSON.parse(text) : null;
  if (contentType.startsWith("application/x-www-form-urlencoded")) return Object.fromEntries(new URLSearchParams(text));
  return text;
}

export async function startMockPlatforms() {
  // calls：收到的每个请求；
  // fail：按「方法 路径」排队的预置应答，每次请求消费一项（null 表示这一请求正常处理），hold 表示挂起不回；
  // switches：按需打开的行为（加签、关键词、IP 拦截、签发死 token 等）；
  // violations：平台侧本该拒绝的越界请求（超长等），测试据此判失败。
  const state = { calls: [], fail: new Map(), switches: {}, violations: [] };
  const issued = new Map();
  let serial = 0;
  const issue = (prefix, seconds) => {
    serial += 1;
    const token = `${prefix}-${serial}`;
    // 「死 token」：对外宣称有效期正常，服务端其实已经作废，用来验证插件会换新重试。
    if (state.switches.deadToken) {
      state.switches.deadToken = false;
      seconds = 0;
    }
    issued.set(token, Date.now() + seconds * 1000);
    return token;
  };
  const live = (token) => typeof token === "string" && issued.has(token) && issued.get(token) > Date.now();

  const server = createServer(async (req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    const route = `${req.method} ${url.pathname}`;
    const contentType = req.headers["content-type"] ?? "";
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const bytes = Buffer.concat(chunks);
    let body;
    try {
      body = parseBody(contentType, bytes);
    } catch {
      body = undefined;
    }
    const call = {
      route,
      query: Object.fromEntries(url.searchParams),
      auth: req.headers.authorization,
      tokenHeader: req.headers["x-acs-dingtalk-access-token"],
      contentType,
      body,
      bytes: bytes.length,
    };
    state.calls.push(call);
    const json = (status, value, headers = {}) => {
      if (res.destroyed || res.writableEnded) return;
      res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", ...headers });
      res.end(JSON.stringify(value));
    };
    const queue = state.fail.get(route);
    if (queue?.length) {
      const injected = queue.shift();
      if (injected?.hold) return;
      // raw：原样返回的非 JSON 正文（网关的错误页、重定向的空正文），可以带响应头。
      if (injected?.raw !== undefined) {
        res.writeHead(injected.status, { "Content-Type": injected.contentType ?? "text/html; charset=utf-8", ...injected.headers });
        return res.end(injected.raw);
      }
      if (injected) return json(injected.status, injected.body, injected.headers);
    }
    const refuse = (message) => {
      state.violations.push(message);
      json(400, { code: "mock-limit", message });
    };

    // ── 钉钉：错误也走 HTTP 200，靠 errcode 表达；新版接口的错误走 HTTP 400 ──
    if (route === "POST /robot/send") {
      if (!same(url.searchParams.get("access_token"), KEYS.dingtalkToken)) {
        return json(200, { errcode: 300005, errmsg: "token is not exist" });
      }
      if (state.switches.dingtalkSign) {
        const timestamp = url.searchParams.get("timestamp") ?? "";
        const expected = createHmac("sha256", KEYS.dingtalkSecret).update(`${timestamp}\n${KEYS.dingtalkSecret}`).digest("base64");
        if (Math.abs(Date.now() - Number(timestamp)) > 3600_000 || !same(url.searchParams.get("sign"), expected)) {
          return json(200, { errcode: 310000, errmsg: "sign not match or timestamp is not within one hour from current time" });
        }
      }
      if (state.switches.dingtalkKeyword && !JSON.stringify(body).includes(state.switches.dingtalkKeyword)) {
        return json(200, { errcode: 310000, errmsg: "keywords not in content" });
      }
      if (body?.msgtype !== "markdown" || typeof body.markdown?.text !== "string") return refuse("钉钉群机器人：消息体不是 markdown");
      return json(200, { errcode: 0, errmsg: "ok" });
    }
    if (route === "POST /v1.0/oauth2/accessToken") {
      if (!numbered(body?.appKey, KEYS.dingtalkAppKey) || !same(body.appSecret, KEYS.dingtalkAppSecret)) {
        return json(400, { code: "invalidClientIdOrSecret", message: "无效的clientId或者clientSecret" });
      }
      const expireIn = 7200;
      return json(200, { accessToken: issue("dt", expireIn), expireIn });
    }
    if (route === "POST /v1.0/robot/oToMessages/batchSend") {
      if (!live(call.tokenHeader)) return json(400, { code: "InvalidAuthentication", message: "不合法的access_token", requestid: "1" });
      if (state.switches.dingtalkPermission) {
        return json(403, { code: "Forbidden.AccessDenied.AccessTokenPermissionDenied", message: "access token permission denied" });
      }
      if (body?.msgKey !== "sampleMarkdown" || typeof body.msgParam !== "string") return refuse("钉钉单聊：msgKey 或 msgParam 不对");
      const userIds = Array.isArray(body.userIds) ? body.userIds : [];
      if (userIds.length > 20) return refuse("钉钉单聊：超过 20 个 UserId");
      const invalidStaffIds = userIds.filter((id) => id === "ghost");
      return json(200, { processQueryKey: "pq-1", ...(invalidStaffIds.length ? { invalidStaffIds } : {}) });
    }

    // ── 飞书：HTTP 200 包 code，0 为成功；接口类错误走 HTTP 400 ──
    if (url.pathname.startsWith("/open-apis/bot/v2/hook/")) {
      if (url.pathname !== `/open-apis/bot/v2/hook/${KEYS.feishuToken}`) {
        return json(200, { code: 19001, data: {}, msg: "param invalid: incoming webhook access token invalid" });
      }
      if (Buffer.byteLength(JSON.stringify(body), "utf8") > 30 * 1024) return refuse("飞书群机器人：消息体超过 30KB");
      if (state.switches.feishuSign) {
        const expected = createHmac("sha256", `${body.timestamp}\n${KEYS.feishuSecret}`).digest("base64");
        if (Math.abs(Date.now() - Number(body.timestamp) * 1000) > 3600_000 || !same(body.sign, expected)) {
          return json(200, { code: 19021, data: {}, msg: "sign match fail or timestamp is not within one hour from current time" });
        }
      }
      if (state.switches.feishuKeyword && !JSON.stringify(body).includes(state.switches.feishuKeyword)) {
        return json(200, { code: 19024, data: {}, msg: "key words not found" });
      }
      if (body?.msg_type !== "interactive" || !Array.isArray(body.card?.elements)) return refuse("飞书群机器人：消息体不是卡片");
      return json(200, { code: 0, data: {}, msg: "success" });
    }
    if (route === "POST /open-apis/auth/v3/tenant_access_token/internal") {
      if (!numbered(body?.app_id, KEYS.feishuAppId) || !same(body.app_secret, KEYS.feishuAppSecret)) {
        return json(200, { code: 10003, data: {}, msg: "invalid param" });
      }
      return json(200, { code: 0, msg: "ok", tenant_access_token: issue("fs", 7200), expire: 7200 });
    }
    if (route === "POST /open-apis/im/v1/messages") {
      if (!live((call.auth ?? "").replace(/^Bearer /, ""))) {
        return json(400, { code: 99991668, msg: "Invalid access token for authorization. Please make a request with token attached." });
      }
      if (state.switches.feishuDenied) return json(400, { code: 99991672, msg: "No permission to access the resource. Apply for permission first." });
      if (!["open_id", "user_id", "union_id", "email"].includes(url.searchParams.get("receive_id_type"))) return refuse("飞书私聊：receive_id_type 不对");
      if (typeof body?.content !== "string") return refuse("飞书私聊：content 应是 JSON 字符串");
      return json(200, { code: 0, msg: "success", data: { message_id: "om_1" } });
    }

    // ── 企业微信：HTTP 200 包 errcode ──
    if (route === "POST /cgi-bin/webhook/send") {
      if (!same(url.searchParams.get("key"), KEYS.wecomKey)) return json(200, { errcode: 93000, errmsg: "invalid webhook url" });
      const content = body?.markdown?.content;
      if (body?.msgtype !== "markdown" || typeof content !== "string") return refuse("企业微信群机器人：消息体不是 markdown");
      if (Buffer.byteLength(content, "utf8") > 4096) return refuse("企业微信群机器人：markdown 超过 4096 字节");
      return json(200, { errcode: 0, errmsg: "ok" });
    }
    if (route === "GET /cgi-bin/gettoken") {
      if (!numbered(url.searchParams.get("corpid"), KEYS.wecomCorpId)) return json(200, { errcode: 40013, errmsg: "invalid corpid" });
      if (!same(url.searchParams.get("corpsecret"), KEYS.wecomSecret)) return json(200, { errcode: 40001, errmsg: "invalid credential" });
      return json(200, { errcode: 0, errmsg: "ok", access_token: issue("wc", 7200), expires_in: 7200 });
    }
    if (route === "POST /cgi-bin/message/send") {
      if (!live(url.searchParams.get("access_token"))) return json(200, { errcode: 40014, errmsg: "invalid access_token" });
      if (state.switches.wecomIpBlocked) {
        return json(200, { errcode: 60020, errmsg: "not allow to access from your ip, hint: [1], from ip: 203.0.113.7, more info at https://x" });
      }
      const content = body?.text?.content;
      if (body?.msgtype !== "text" || typeof content !== "string" || !Number.isInteger(body.agentid)) return refuse("企业微信应用消息：消息体不对");
      if (Buffer.byteLength(content, "utf8") > 2048) return refuse("企业微信应用消息：文本超过 2048 字节");
      const invaliduser = String(body.touser ?? "").split("|").filter((user) => user === "ghost");
      return json(200, { errcode: 0, errmsg: "ok", ...(invaliduser.length ? { invaliduser: invaliduser.join("|") } : {}) });
    }

    // ── Server酱：失败走 HTTP 400；PushPlus：HTTP 200 包 code ──
    if (/^POST \/[^/]+\.send$/.test(route)) {
      if (url.pathname !== `/${KEYS.serverchanKey}.send`) return json(400, { message: "[AUTH]错误的Key", code: 40001, info: "错误的Key", args: [null], scode: 461 });
      if (typeof body?.title !== "string" || Array.from(body.title).length > 32 || typeof body.desp !== "string") return refuse("Server酱：title 超过 32 字或缺少 desp");
      return json(200, { code: 0, message: "", data: { pushid: "SC_push_1", readkey: "rk", error: "SUCCESS", errno: 0 } });
    }
    if (route === "POST /send") {
      if (!same(body?.token, KEYS.pushplusToken)) return json(200, { code: 903, data: "Invalid user token", msg: "Invalid user token" });
      if (state.switches.pushplusUnverified) return json(200, { code: 905, msg: "用户未实名" });
      if (state.switches.pushplusQuota) return json(200, { code: 900, msg: "今日推送次数已用完" });
      if (body?.template !== "markdown" || typeof body.content !== "string") return refuse("PushPlus：消息体不对");
      return json(200, { code: 200, msg: "请求成功", data: "3cbc5eab19fe512e80677540fbde332a" });
    }
    return json(404, { code: 404, message: `Nothing matches the given URI: ${route}` });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    origin: `http://127.0.0.1:${server.address().port}`,
    state,
    callsTo: (route) => state.calls.filter((call) => call.route === route),
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections?.();
        server.close(resolve);
      }),
  };
}
