// PushPlus：把消息经「推送加」公众号推到个人微信。接口地址 2026-12-13 用假凭证实测存活。
// 账号需要已实名；微信渠道每天 200 次。接口是异步的：返回 code 200 只表示平台已受理，
// 最终是否送达以 PushPlus 的结果为准。内容会经过第三方（PushPlus）的服务器，敏感内容请改用企业微信应用消息。
import { SendError, ToolError } from "../errors.mjs";
import { measureChars } from "../markdown.mjs";
import { serverText } from "../text.mjs";
import { JSON_HEADERS, planParts, unrecognized } from "./shared.mjs";

const API = "https://www.pushplus.plus";
// 已实名用户：title 最长 100 个字符，content 最长 2 万字。
const MARKDOWN = { maxTitle: 100, maxText: 20000, measure: measureChars, maxParts: 2, heading: (label) => `**${label}**\n\n` };

export const pushplus = {
  type: "pushplus",
  label: "PushPlus",
  where: "经 PushPlus 发到个人微信",
  format: "markdown",
  fields: {
    token: { env: "BRIEF_PUSHPLUS_TOKEN", title: "PushPlus token" },
  },
  prepare({ token }) {
    const value = token.trim();
    if (!/^[A-Za-z0-9]{16,}$/.test(value)) {
      throw new ToolError("PushPlus token 的格式不对：应是 PushPlus 官网「一对一推送」页上那串字母和数字，不含空格。");
    }
    return { token: value };
  },
  plan: (input) => planParts({ ...input, limits: MARKDOWN, issues: { tables: true, images: true } }),
  async send({ config, part, http, signal, baseUrl }) {
    const response = await http.request(`${baseUrl("pushplus", API)}/send`, {
      method: "POST",
      headers: JSON_HEADERS,
      signal,
      body: JSON.stringify({ token: config.token, title: part.title, content: part.text, template: "markdown" }),
    });
    const code = response.json?.code;
    if (code === 200) return { note: "平台已受理，异步发送", receipt: serverText(response.json.data, 64) };
    if (typeof code !== "number") throw unrecognized(response);
    const hint =
      code === 903
        ? "token 不对：到 PushPlus 官网的「一对一推送」页重新复制 token。"
        : code === 905
          ? "PushPlus 账号还没有实名认证，不能调用发送接口。"
          : code === 900
            ? "今天的推送次数已用完，平台暂停了发送。"
            : `PushPlus 拒绝了这条消息：${serverText(response.json.msg, 120) || "没有说明原因"}`;
    throw new SendError(`${hint}（code ${code}）`);
  },
};
