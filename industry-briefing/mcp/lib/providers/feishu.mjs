// 飞书。接口地址 2026-12-13 用假凭证实测存活，字段和签名算法按官方文档核对。
// - feishu_group：群里的「自定义机器人」，Webhook 加可选的签名校验。每个机器人每秒 5 次、每分钟 100 次；消息体最大 30KB。
// - feishu_user：企业自建应用的机器人，私聊发给应用可见范围内的成员。只能发到企业成员。
// 两者都发「消息卡片」。卡片正文是 lark_md：只认换行、加粗、斜体、删除线、链接，
// 不认标题、列表、表格，所以正文先经 toCardText 压一遍。
import { createHmac } from "node:crypto";
import { SendError, ToolError } from "../errors.mjs";
import { measureBytes, toCardText } from "../markdown.mjs";
import { serverText } from "../text.mjs";
import { clipTitle, JSON_HEADERS, parseWebhook, planParts, retryOnceOnExpired, unrecognized } from "./shared.mjs";

const API = "https://open.feishu.cn";
const HOSTS = ["feishu.cn", "larksuite.com", "larkoffice.com"];
export const FEISHU_RECEIVE_TYPES = ["open_id", "user_id", "union_id", "email"];
// 卡片标题没有单独的长度限制，按 100 字截短；消息体上限 30KB，正文留 28KB。
const CARD = { maxTitle: 100, maxText: 28000, measure: measureBytes, maxParts: 3, heading: (label) => `**${label}**\n\n` };
const tokens = new Map();

function card(title, text) {
  return {
    config: { wide_text_mode: true },
    header: { template: "blue", title: { tag: "plain_text", content: title } },
    elements: [{ tag: "div", text: { tag: "lark_md", content: text } }],
  };
}

/** 签名：以「秒级时间戳 + 换行 + 密钥」为 key，对空消息体做 HmacSHA256，Base64。时间戳与当前时间相差不能超过 1 小时。 */
function signature(secret) {
  const timestamp = String(Math.floor(Date.now() / 1000));
  return { timestamp, sign: createHmac("sha256", `${timestamp}\n${secret}`).digest("base64") };
}

function describeWebhookError(body) {
  const text = String(body?.msg ?? "");
  if (body?.code === 19001 || /token invalid/i.test(text)) return "Webhook 地址不对，或这个机器人已经从群里移除：到群设置里重新复制 Webhook。";
  if (/sign match fail|timestamp/i.test(text)) return "签名校验没通过：检查签名密钥和本机时间，时间误差不能超过 1 小时。";
  if (/key ?words? not found/i.test(text)) return "机器人开启了「自定义关键词」，但消息里没有那个关键词：在标题里带上关键词，或改用签名校验。";
  if (/too many|frequen|rate/i.test(text)) return "发送太频繁被限流（每个机器人每秒 5 次、每分钟 100 次），稍后再试。";
  return `飞书拒绝了这条消息：${serverText(text, 120) || "没有说明原因"}`;
}

function describeApiError(response) {
  const body = response.json;
  if (typeof body?.code !== "number") return unrecognized(response);
  const text = String(body.msg ?? "");
  let hint;
  if (body.code === 99991668 || body.code === 230001) hint = "access_token 无效。";
  else if (/permission|权限/i.test(text)) {
    hint = "应用没有发送消息的权限：在开发者后台该应用的「权限管理」里开通 im:message:send_as_bot（或 im:message），再重新发布版本。";
  } else if (/receive_id|receive id|open_id/i.test(text)) hint = "接收人 ID 不对，或和 ID 类型对不上：检查接收人 ID 与「飞书接收人 ID 类型」的设置。";
  else hint = `飞书拒绝了这条消息：${serverText(text, 120) || "没有说明原因"}`;
  return new SendError(`${hint}（code ${body.code}）`);
}

async function accessToken({ config, http, signal, now }, apiBase, force) {
  const key = `${apiBase}|${config.app_id}`;
  const hit = tokens.get(key);
  if (!force && hit && hit.expiresAt > now()) return hit.token;
  const response = await http.request(`${apiBase}/open-apis/auth/v3/tenant_access_token/internal`, {
    method: "POST",
    headers: JSON_HEADERS,
    signal,
    body: JSON.stringify({ app_id: config.app_id, app_secret: config.app_secret }),
  });
  const token = response.json?.tenant_access_token;
  if (!token) {
    if (response.json?.code === 10003) {
      throw new SendError("获取飞书 tenant_access_token 失败：App ID 或 App Secret 不对。在开发者后台该应用的「凭证与基础信息」里核对。");
    }
    throw unrecognized(response);
  }
  // 有效期 7200 秒，提前 5 分钟换新。
  tokens.set(key, { token, expiresAt: now() + ((Number(response.json.expire) || 7200) - 300) * 1000 });
  return token;
}

export const feishuGroup = {
  type: "feishu_group",
  label: "飞书群机器人",
  where: "发到一个飞书群",
  format: "card",
  fields: {
    webhook: { env: "BRIEF_FEISHU_WEBHOOK", title: "飞书群机器人 Webhook" },
    secret: { env: "BRIEF_FEISHU_SECRET", title: "飞书群机器人签名密钥", optional: true },
  },
  prepare({ webhook, secret }) {
    const value = webhook.trim();
    // 用户有时只复制了地址末尾的那串令牌，补成完整地址。
    const url = /^[0-9a-f-]{16,}$/i.test(value)
      ? new URL(`${API}/open-apis/bot/v2/hook/${value}`)
      : parseWebhook(value, { label: "飞书群机器人 Webhook", hosts: HOSTS, pathPrefix: "/open-apis/bot/v2/hook/" });
    return { webhook: url.href, secret: secret?.trim() || "" };
  },
  plan: (input) => planParts({ ...input, content: toCardText(input.content), limits: CARD, issues: { html: true, code: true } }),
  async send({ config, part, http, signal }) {
    const body = { msg_type: "interactive", card: card(part.title, part.text) };
    if (config.secret) Object.assign(body, signature(config.secret));
    const response = await http.request(config.webhook, { method: "POST", headers: JSON_HEADERS, signal, body: JSON.stringify(body) });
    const code = response.json?.code;
    if (code === 0) return {};
    if (typeof code !== "number") throw unrecognized(response);
    throw new SendError(`${describeWebhookError(response.json)}（code ${code}）`);
  },
};

export const feishuUser = {
  type: "feishu_user",
  label: "飞书机器人私聊",
  where: "私聊发给飞书企业通讯录里的成员",
  format: "card",
  fields: {
    app_id: { env: "BRIEF_FEISHU_APP_ID", title: "飞书应用 App ID" },
    app_secret: { env: "BRIEF_FEISHU_APP_SECRET", title: "飞书应用 App Secret" },
    receive_id: { env: "BRIEF_FEISHU_RECEIVE_ID", title: "飞书接收人 ID" },
    receive_type: { env: "BRIEF_FEISHU_RECEIVE_TYPE", title: "飞书接收人 ID 类型", optional: true },
  },
  prepare({ app_id, app_secret, receive_id, receive_type }) {
    const type = (receive_type?.trim() || "open_id").toLowerCase();
    if (!FEISHU_RECEIVE_TYPES.includes(type)) {
      throw new ToolError(`飞书接收人 ID 类型只能填 ${FEISHU_RECEIVE_TYPES.join("、")}，收到的是「${serverText(type, 20)}」。`);
    }
    return { app_id: app_id.trim(), app_secret: app_secret.trim(), receive_id: receive_id.trim(), receive_type: type };
  },
  plan: (input) => planParts({ ...input, content: toCardText(input.content), limits: CARD, issues: { html: true, code: true } }),
  async send(ctx) {
    const { config, part, http, signal } = ctx;
    const apiBase = ctx.baseUrl("feishu", API);
    const response = await retryOnceOnExpired({
      get: (force) => accessToken(ctx, apiBase, force),
      isExpired: (result) => result.json?.code === 99991668 || result.status === 401,
      send: (token) =>
        http.request(`${apiBase}/open-apis/im/v1/messages?receive_id_type=${encodeURIComponent(config.receive_type)}`, {
          method: "POST",
          headers: { ...JSON_HEADERS, authorization: `Bearer ${token}` },
          signal,
          body: JSON.stringify({
            receive_id: config.receive_id,
            msg_type: "interactive",
            content: JSON.stringify(card(part.title, part.text)),
          }),
        }),
    });
    if (response.json?.code === 0) return {};
    throw describeApiError(response);
  },
};
