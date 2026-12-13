// Server酱·Turbo：把消息经 Server酱 的服务号推到个人微信，正文是 Markdown，在消息的详情页里看。
// 接口地址 2026-12-13 用假凭证实测存活。内容会经过第三方（Server酱）的服务器，
// 敏感内容请改用企业微信应用消息。
import { SendError, ToolError } from "../errors.mjs";
import { measureChars } from "../markdown.mjs";
import { serverText } from "../text.mjs";
import { FORM_HEADERS, planParts, unrecognized } from "./shared.mjs";

const API = "https://sctapi.ftqq.com";
// title 最长 32 个字符，超出会被截断；desp 的上限官方没有给出明确数字，这里按 20000 字一条保守处理。
const MARKDOWN = { maxTitle: 32, maxText: 20000, measure: measureChars, maxParts: 2, heading: (label) => `**${label}**\n\n` };

export const serverchan = {
  type: "serverchan",
  label: "Server酱",
  where: "经 Server酱 发到个人微信，全文在消息的详情页里看",
  format: "markdown",
  fields: {
    key: { env: "BRIEF_SERVERCHAN_KEY", title: "Server酱 SendKey" },
  },
  prepare({ key }) {
    const value = key.trim();
    if (/^sctp/i.test(value)) {
      throw new ToolError("Server酱³（sctp 开头的 SendKey）走的是另一套接口，也不以微信为主要通道，这里只支持 Server酱·Turbo（sct 开头的 SendKey）。");
    }
    if (!/^sct[A-Za-z0-9]+$/i.test(value)) throw new ToolError("Server酱 SendKey 的格式不对：应以 sct 开头（大小写都行），后面是字母或数字。");
    return { key: value };
  },
  plan: (input) => planParts({ ...input, limits: MARKDOWN, issues: { tables: true, images: true } }),
  async send({ config, part, http, signal, baseUrl }) {
    const response = await http.request(`${baseUrl("serverchan", API)}/${encodeURIComponent(config.key)}.send`, {
      method: "POST",
      headers: FORM_HEADERS,
      signal,
      body: new URLSearchParams({ title: part.title, desp: part.text }).toString(),
    });
    const code = response.json?.code;
    if (code === 0) return {};
    if (typeof code !== "number") throw unrecognized(response);
    const hint =
      code === 40001
        ? "SendKey 不对：到 Server酱 的 SendKey 页面重新复制。"
        : `Server酱 拒绝了这条消息：${serverText(response.json.info ?? response.json.message, 120) || "没有说明原因"}`;
    throw new SendError(`${hint}（code ${code}）`);
  },
};
