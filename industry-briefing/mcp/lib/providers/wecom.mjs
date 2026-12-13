// 企业微信。接口地址 2026-12-13 用假凭证实测存活，字段和限制按官方文档核对。
// - wecom_group：群里的「群机器人」。markdown 一条最长 4096 字节，每个机器人每分钟最多 20 条；
//   只认标题、加粗、链接、引用、行内代码和三种字体颜色，不认列表和表格，所以正文先经 toSafeMarkdown。
// - wecom_user：自建应用的「应用消息」，发给指定成员。成员关注「微信插件」后可以在个人微信里收到，
//   这是官方支持的把消息送到个人微信的方式。微信端不显示 markdown，只能发纯文本，一条最长 2048 字节。
//   调用接口的机器，其出口 IP 必须在应用的「企业可信IP」里。
import { SendError, ToolError } from "../errors.mjs";
import { measureBytes, toPlain, toSafeMarkdown } from "../markdown.mjs";
import { serverText, serverToken } from "../text.mjs";
import { JSON_HEADERS, parseWebhook, planParts, retryOnceOnExpired, unrecognized } from "./shared.mjs";

const API = "https://qyapi.weixin.qq.com";
const MARKDOWN = { maxTitle: 100, maxText: 4096, measure: measureBytes, maxParts: 6, heading: (label) => `**${label}**\n\n` };
const TEXT_MAX_BYTES = 2048;
const tokens = new Map();

/** 官方的 errmsg 后面带一长串排查提示，去掉。 */
const shortErrmsg = (errmsg) => serverText(String(errmsg ?? "").replace(/,\s*hint:.*$/i, ""), 120);

function describeAppError(errcode, errmsg) {
  const text = String(errmsg ?? "");
  if (errcode === 40014 || errcode === 42001) return "access_token 无效。";
  if (errcode === 60020 || /not allow to access from your ip/i.test(text)) {
    const ip = /from ip:\s*([\d.]+)/i.exec(text)?.[1];
    return `本机的出口 IP（${ip || "见括号里的提示"}）不在应用的可信 IP 里：到企业微信管理后台该应用的详情页，在「企业可信IP」里加上这个地址后重试。`;
  }
  if (/invalid userid|userid not found|invalid user/i.test(text)) {
    return "UserID 不对，或应用对这个成员不可见：填企业微信通讯录里该成员的账号（UserID），并确认应用的可见范围包含对方。";
  }
  if (/agentid|agent id/i.test(text)) return "AgentId 不对：填应用详情页里的 AgentId（一串数字）。";
  return `企业微信拒绝了这条消息：${shortErrmsg(errmsg) || "没有说明原因"}`;
}

async function accessToken({ config, http, signal, now }, apiBase, force) {
  const key = `${apiBase}|${config.corp_id}`;
  const hit = tokens.get(key);
  if (!force && hit && hit.expiresAt > now()) return hit.token;
  const query = `corpid=${encodeURIComponent(config.corp_id)}&corpsecret=${encodeURIComponent(config.corp_secret)}`;
  const response = await http.request(`${apiBase}/cgi-bin/gettoken?${query}`, { method: "GET", signal });
  const token = response.json?.access_token;
  if (!token) {
    const errcode = response.json?.errcode;
    if (typeof errcode !== "number") throw unrecognized(response);
    const reason =
      errcode === 40013 ? "CorpID 不对" : `企业微信返回：${shortErrmsg(response.json.errmsg) || "没有说明原因"}`;
    throw new SendError(`获取企业微信 access_token 失败：${reason}。核对企业 ID 和该应用的 Secret（errcode ${errcode}）。`);
  }
  // 有效期 7200 秒，提前 5 分钟换新。
  tokens.set(key, { token, expiresAt: now() + ((Number(response.json.expires_in) || 7200) - 300) * 1000 });
  return token;
}

export const wecomGroup = {
  type: "wecom_group",
  label: "企业微信群机器人",
  where: "发到一个企业微信群",
  format: "markdown",
  fields: {
    webhook: { env: "BRIEF_WECOM_WEBHOOK", title: "企业微信群机器人 Webhook" },
  },
  prepare({ webhook }) {
    const url = parseWebhook(webhook, { label: "企业微信群机器人 Webhook", hosts: ["weixin.qq.com"], pathPrefix: "/cgi-bin/webhook/send" });
    if (!url.searchParams.get("key")) {
      throw new ToolError("企业微信群机器人 Webhook 里没有 key：请复制完整的地址，应形如 https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=…");
    }
    return { webhook: url.href };
  },
  plan: (input) => planParts({ ...input, content: toSafeMarkdown(input.content), limits: MARKDOWN, issues: { html: true, code: true } }),
  async send({ config, part, http, signal }) {
    const response = await http.request(config.webhook, {
      method: "POST",
      headers: JSON_HEADERS,
      signal,
      body: JSON.stringify({ msgtype: "markdown", markdown: { content: part.text } }),
    });
    const errcode = response.json?.errcode;
    if (errcode === 0) return {};
    if (typeof errcode !== "number") throw unrecognized(response);
    const text = String(response.json.errmsg ?? "");
    const hint = /invalid webhook url/i.test(text) ? "Webhook 地址不对，或这个机器人已经从群里移除：到群设置里重新复制 Webhook。" : `企业微信拒绝了这条消息：${shortErrmsg(text) || "没有说明原因"}`;
    throw new SendError(`${hint}（errcode ${errcode}）`);
  },
};

export const wecomUser = {
  type: "wecom_user",
  label: "企业微信应用消息",
  where: "发给企业微信成员；对方关注「微信插件」后可在个人微信里收到",
  format: "text",
  fields: {
    corp_id: { env: "BRIEF_WECOM_CORP_ID", title: "企业微信企业 ID（CorpID）" },
    corp_secret: { env: "BRIEF_WECOM_CORP_SECRET", title: "企业微信应用 Secret" },
    agent_id: { env: "BRIEF_WECOM_AGENT_ID", title: "企业微信应用 AgentId" },
    to_user: { env: "BRIEF_WECOM_TO_USER", title: "企业微信接收人 UserID" },
  },
  prepare({ corp_id, corp_secret, agent_id, to_user }) {
    const agent = agent_id.trim();
    if (!/^\d+$/.test(agent)) throw new ToolError("企业微信应用 AgentId 应是一串数字：在企业微信管理后台该应用的详情页里查看。");
    const users = to_user.split(/[|,，\s]+/).filter(Boolean);
    if (!users.length) throw new ToolError("企业微信接收人 UserID 不能为空。");
    return { corp_id: corp_id.trim(), corp_secret: corp_secret.trim(), agent_id: Number(agent), to_user: users.join("|") };
  },
  /** 这个通道只放得下一段纯文本：优先用 digest；没给就把正文转成纯文本，放不下就请 Agent 补一段精华版。 */
  plan({ content, digest, linkUrl }) {
    const text = `${toPlain(digest || content)}${linkUrl ? `\n\n全文：${linkUrl}` : ""}`;
    const bytes = measureBytes(text);
    if (bytes > TEXT_MAX_BYTES) {
      throw new ToolError(
        `「企业微信应用消息」在微信里只能显示纯文本，一条最多 ${TEXT_MAX_BYTES} 字节（约 680 个汉字）；这份内容转成纯文本后有 ${bytes} 字节，放不下。` +
          "请提供 digest：一段 300 到 600 字的精华版，来源链接写完整网址。",
      );
    }
    return { parts: [{ title: "", text }], warnings: [] };
  },
  async send(ctx) {
    const { config, part, http, signal } = ctx;
    const apiBase = ctx.baseUrl("wecom", API);
    const response = await retryOnceOnExpired({
      get: (force) => accessToken(ctx, apiBase, force),
      isExpired: (result) => result.json?.errcode === 40014 || result.json?.errcode === 42001,
      send: (token) =>
        http.request(`${apiBase}/cgi-bin/message/send?access_token=${encodeURIComponent(token)}`, {
          method: "POST",
          headers: JSON_HEADERS,
          signal,
          body: JSON.stringify({
            touser: config.to_user,
            msgtype: "text",
            agentid: config.agent_id,
            text: { content: part.text },
            safe: 0,
            enable_id_trans: 0,
            enable_duplicate_check: 0,
          }),
        }),
    });
    const errcode = response.json?.errcode;
    if (errcode === 0) {
      const invalid = String(response.json.invaliduser ?? "").split("|").filter(Boolean);
      return {
        warnings: invalid.length
          ? [`这些成员没有收到：${invalid.map((id) => serverToken(id, 32)).join("、")}。对方不在通讯录里，或不在应用的可见范围内。`]
          : [],
      };
    }
    if (typeof errcode !== "number") throw unrecognized(response);
    throw new SendError(`${describeAppError(errcode, response.json.errmsg)}（errcode ${errcode}）`);
  },
};
