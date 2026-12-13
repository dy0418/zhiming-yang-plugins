// 钉钉。接口地址 2026-12-13 用假凭证实测存活，字段和签名算法按官方文档核对。
// - dingtalk_group：群里的「自定义机器人」，Webhook 加可选的加签。每个机器人每分钟最多 20 条，超过会被限流 10 分钟。
// - dingtalk_user：企业内部应用的机器人，单聊发给通讯录里的成员。只能发到企业成员，发不到企业外的个人账号。
import { createHmac } from "node:crypto";
import { SendError, ToolError } from "../errors.mjs";
import { measureChars } from "../markdown.mjs";
import { serverText, serverToken } from "../text.mjs";
import { clipTitle, JSON_HEADERS, parseWebhook, planParts, retryOnceOnExpired, unrecognized } from "./shared.mjs";

// 官方没有给出 markdown 消息的长度上限，社区说法从 2000 到 5000 字符不等。这里按最保守的
// 2000 字一条来拆：拆多了只是多一条消息，拆少了会被截断。
const MARKDOWN = { maxTitle: 100, maxText: 2000, measure: measureChars, maxParts: 6, heading: (label) => `**${label}**\n\n` };
const API = "https://api.dingtalk.com";
const tokens = new Map();

/** 加签：以密钥为 key 对「毫秒时间戳 + 换行 + 密钥」做 HmacSHA256，Base64 后放进网址。时间戳与当前时间相差不能超过 1 小时。 */
function signedWebhook(webhook, secret) {
  const url = new URL(webhook);
  const timestamp = Date.now();
  url.searchParams.set("timestamp", String(timestamp));
  url.searchParams.set("sign", createHmac("sha256", secret).update(`${timestamp}\n${secret}`).digest("base64"));
  return url.href;
}

function describeWebhookError(errmsg) {
  const text = String(errmsg ?? "");
  if (/token is not exist/i.test(text)) return "Webhook 地址不对，或这个机器人已经从群里移除：到群设置里重新复制 Webhook。";
  if (/keywords? not in content/i.test(text)) return "机器人开启了「自定义关键词」，但消息里没有那个关键词：在标题里带上关键词，或改用加签。";
  if (/sign not match|timestamp/i.test(text)) return "加签没通过：检查加签密钥（SEC 开头）和本机时间，时间误差不能超过 1 小时。";
  if (/send too fast/i.test(text)) return "发送太频繁被限流（每个机器人每分钟 20 条），大约 10 分钟后再试。";
  return `钉钉拒绝了这条消息：${serverText(text, 120) || "没有说明原因"}`;
}

function describeApiError(response) {
  const body = response.json;
  if (typeof body?.code !== "string") return unrecognized(response);
  const hint =
    body.code === "InvalidAuthentication"
      ? "access_token 无效。"
      : /AccessTokenPermissionDenied/i.test(body.code)
        ? "应用没有发送消息的权限：到钉钉开放平台该应用的「权限管理」里开通机器人发送消息的权限，再重新发布版本。"
        : `钉钉拒绝了这条消息：${serverText(body.message, 120) || "没有说明原因"}`;
  return new SendError(`${hint}（code ${serverToken(body.code, 64)}）`);
}

async function accessToken({ config, http, signal, now }, apiBase, force) {
  const key = `${apiBase}|${config.app_key}`;
  const hit = tokens.get(key);
  if (!force && hit && hit.expiresAt > now()) return hit.token;
  const response = await http.request(`${apiBase}/v1.0/oauth2/accessToken`, {
    method: "POST",
    headers: JSON_HEADERS,
    signal,
    body: JSON.stringify({ appKey: config.app_key, appSecret: config.app_secret }),
  });
  const token = response.json?.accessToken;
  if (!token) {
    if (response.json?.code === "invalidClientIdOrSecret") {
      throw new SendError("获取钉钉 access_token 失败：AppKey 或 AppSecret 不对。到钉钉开放平台该应用的「凭证与基础信息」里核对。");
    }
    throw unrecognized(response);
  }
  // 有效期 7200 秒，提前 5 分钟换新。
  tokens.set(key, { token, expiresAt: now() + ((Number(response.json.expireIn) || 7200) - 300) * 1000 });
  return token;
}

const splitIds = (value) => value.split(/[|,，\s]+/).filter(Boolean);

export const dingtalkGroup = {
  type: "dingtalk_group",
  label: "钉钉群机器人",
  where: "发到一个钉钉群",
  format: "markdown",
  fields: {
    webhook: { env: "BRIEF_DINGTALK_WEBHOOK", title: "钉钉群机器人 Webhook" },
    secret: { env: "BRIEF_DINGTALK_SECRET", title: "钉钉群机器人加签密钥", optional: true },
  },
  prepare({ webhook, secret }) {
    const url = parseWebhook(webhook, { label: "钉钉群机器人 Webhook", hosts: ["dingtalk.com"], pathPrefix: "/robot/send" });
    if (!url.searchParams.get("access_token")) {
      throw new ToolError("钉钉群机器人 Webhook 里没有 access_token：请复制完整的地址，应形如 https://oapi.dingtalk.com/robot/send?access_token=…");
    }
    return { webhook: url.href, secret: secret?.trim() || "" };
  },
  plan: (input) => planParts({ ...input, limits: MARKDOWN, issues: { html: true, code: true } }),
  async send({ config, part, http, signal }) {
    const response = await http.request(config.secret ? signedWebhook(config.webhook, config.secret) : config.webhook, {
      method: "POST",
      headers: JSON_HEADERS,
      signal,
      body: JSON.stringify({ msgtype: "markdown", markdown: { title: part.title, text: part.text } }),
    });
    const errcode = response.json?.errcode;
    if (errcode === 0) return {};
    if (typeof errcode !== "number") throw unrecognized(response);
    throw new SendError(`${describeWebhookError(response.json.errmsg)}（errcode ${errcode}）`);
  },
};

export const dingtalkUser = {
  type: "dingtalk_user",
  label: "钉钉机器人单聊",
  where: "单聊发给钉钉企业通讯录里的成员",
  format: "markdown",
  fields: {
    app_key: { env: "BRIEF_DINGTALK_APP_KEY", title: "钉钉应用 AppKey" },
    app_secret: { env: "BRIEF_DINGTALK_APP_SECRET", title: "钉钉应用 AppSecret" },
    robot_code: { env: "BRIEF_DINGTALK_ROBOT_CODE", title: "钉钉机器人 RobotCode" },
    user_ids: { env: "BRIEF_DINGTALK_USER_IDS", title: "钉钉接收人 UserId" },
  },
  prepare({ app_key, app_secret, robot_code, user_ids }) {
    const ids = splitIds(user_ids);
    if (!ids.length) throw new ToolError("钉钉接收人 UserId 不能为空。");
    if (ids.length > 20) throw new ToolError(`钉钉机器人单聊一次最多发给 20 个人，收到 ${ids.length} 个。`);
    return { app_key: app_key.trim(), app_secret: app_secret.trim(), robot_code: robot_code.trim(), user_ids: ids };
  },
  plan: (input) => planParts({ ...input, limits: MARKDOWN, issues: { html: true, code: true } }),
  async send(ctx) {
    const { config, part, http, signal } = ctx;
    const apiBase = ctx.baseUrl("dingtalk", API);
    const response = await retryOnceOnExpired({
      get: (force) => accessToken(ctx, apiBase, force),
      isExpired: (result) => result.json?.code === "InvalidAuthentication" || result.status === 401,
      send: (token) =>
        http.request(`${apiBase}/v1.0/robot/oToMessages/batchSend`, {
          method: "POST",
          headers: { ...JSON_HEADERS, "x-acs-dingtalk-access-token": token },
          signal,
          body: JSON.stringify({
            robotCode: config.robot_code,
            userIds: config.user_ids,
            msgKey: "sampleMarkdown",
            msgParam: JSON.stringify({ title: part.title, text: part.text }),
          }),
        }),
    });
    const body = response.json;
    if (response.ok && body && !body.code) {
      const invalid = Array.isArray(body.invalidStaffIds) ? body.invalidStaffIds : [];
      return {
        warnings: invalid.length
          ? [`这些 UserId 没有收到：${invalid.map((id) => serverToken(id, 32)).join("、")}。对方不在通讯录里，或不在应用的可见范围内。`]
          : [],
      };
    }
    throw describeApiError(response);
  },
};
