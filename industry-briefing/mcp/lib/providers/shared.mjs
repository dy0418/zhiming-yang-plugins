// 各通道适配器共用的部分：标题截短、分段、Webhook 校验、token 过期重试、平台应答的归类。
import { SendError, ToolError } from "../errors.mjs";
import { findIssues, splitBlocks } from "../markdown.mjs";
import { serverText } from "../text.mjs";

export const JSON_HEADERS = { "content-type": "application/json" };
export const FORM_HEADERS = { "content-type": "application/x-www-form-urlencoded" };
const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);

/** 标题超过上限时按码点截短，末尾加省略号。 */
export function clipTitle(title, max) {
  const chars = Array.from(title);
  return chars.length > max ? `${chars.slice(0, Math.max(1, max - 1)).join("")}…` : title;
}

/**
 * 把正文拆成这个通道放得下的几条。续条的标题行、最后一条末尾的全文链接都要占位置，
 * 所以先按它们的上限留出余量再切块，这样拼好后每条都不超限。
 * limits：{ maxTitle, maxText, measure, maxParts, heading }，heading 给续条生成标题行。
 */
export function planParts({ title, content, linkUrl, limits, issues = {} }) {
  const { maxTitle, maxText, measure, maxParts } = limits;
  const footer = linkUrl ? `\n\n全文：${linkUrl}` : "";
  // 续条标题行按位数最多时的样子估（「（6/6）」），实际只有「（2/3）」这样，所以余量只会多不会少。
  const reserve = measure(limits.heading(`${title}（${maxParts}/${maxParts}）`)) + measure(footer);
  const budget = maxText - reserve;
  if (budget < Math.min(200, maxText / 2)) {
    throw new ToolError("标题或全文链接太长，这个通道的一条消息里放不下正文。请缩短标题后再发。");
  }
  const blocks = splitBlocks(content, budget, measure);
  if (blocks.length > maxParts) {
    throw new ToolError(`正文太长：在这个通道要拆成 ${blocks.length} 条消息，最多 ${maxParts} 条。请精简正文，或只推送精华版（digest）。`);
  }
  const parts = blocks.map((block, index) => {
    const last = index === blocks.length - 1;
    const label = index === 0 ? title : `${title}（${index + 1}/${blocks.length}）`;
    const heading = index === 0 ? "" : limits.heading(label);
    return { title: clipTitle(label, maxTitle), text: `${heading}${block}${last ? footer : ""}` };
  });
  return { parts, warnings: findIssues(content, issues) };
}

/** 平台的应答里没有认得出的结果码：4xx 和空应答算没送达，5xx 算结果不明。 */
export function unrecognized(response) {
  const body = serverText(String(response.text ?? "").replace(/<[^>]+>/g, " "), 120) || "空应答";
  const detail = `HTTP ${response.status || "无"}，${body}`;
  return response.status >= 500
    ? new SendError(`平台返回了认不出的应答（${detail}），这条消息可能送达也可能没有。`, "unknown")
    : new SendError(`平台返回了认不出的应答（${detail}），没有送达。`, "no");
}

/**
 * 校验用户填的 Webhook：必须是 https（本机回环地址允许 http，给自测用），不能带账号密码，
 * 域名和路径要对得上这个平台——把飞书的地址填进钉钉配置是最常见的错。本机回环地址不查域名。
 */
export function parseWebhook(value, { label, hosts, pathPrefix }) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new ToolError(`${label} 不是一个完整的网址：请把平台给出的 Webhook 地址完整复制过来，以 https:// 开头。`);
  }
  if (url.protocol !== "https:" && !(url.protocol === "http:" && LOOPBACK.has(url.hostname))) {
    throw new ToolError(`${label} 必须以 https:// 开头。`);
  }
  if (url.username || url.password) throw new ToolError(`${label} 里不能带账号或密码。`);
  if (hosts && !LOOPBACK.has(url.hostname) && !hosts.some((host) => url.hostname === host || url.hostname.endsWith(host))) {
    throw new ToolError(`${label} 看起来不是这个平台的地址：域名应当是 ${hosts.join(" 或 ")}，收到的是 ${url.host}。可能填到了别的通道。`);
  }
  if (pathPrefix && !url.pathname.startsWith(pathPrefix)) {
    throw new ToolError(`${label} 的路径应当以 ${pathPrefix} 开头，收到的是 ${url.pathname || "/"}。请重新复制完整的 Webhook 地址。`);
  }
  return url;
}

/**
 * 取 token → 发请求。只有「token 过期」这一种情况会换新 token 重试一次，其余结果原样返回；
 * get(force) 返回 token，取不到时自己抛错。
 */
export async function retryOnceOnExpired({ get, send, isExpired }) {
  let response;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const token = await get(attempt > 0);
    response = await send(token);
    if (attempt === 0 && isExpired(response)) continue;
    break;
  }
  return response;
}
