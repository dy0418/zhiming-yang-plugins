// 三家服务商共用的小件：地址解析（默认地址不可改，环境变量只允许换成 https 站点根）、
// 把 HTTP 失败翻译成「原因 + 下一步」、hex 音频解码。
import { HttpError } from "../http.mjs";
import { Cancelled, ToolError } from "../errors.mjs";
import { cleanEnv, serverText, serverToken } from "../text.mjs";

/**
 * 服务商站点地址：默认用官方地址；环境变量可以换成自建网关或国际站，但必须是不带路径的 https 站点根
 * （密钥只会发往这个地址），本机回环地址允许 http，仅供自测。
 */
export function resolveOrigin(label, raw, fallback) {
  const value = cleanEnv(raw);
  if (!value) return fallback;
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new ToolError(`${label} 无法解析：${serverText(value, 120)}`);
  }
  const loopback = ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
  const schemeOk = url.protocol === "https:" || (url.protocol === "http:" && loopback);
  if (url.username || url.password || !schemeOk || url.pathname !== "/" || url.search || url.hash) {
    throw new ToolError(`${label} 必须是不带路径和参数的 https 站点地址（本机回环地址可用 http）。`);
  }
  return url.origin;
}

/** http.json 的结果不够成功时，包成 HttpError 交给 failure 翻译。 */
export function httpFailure({ status, ok, json, text }) {
  if (ok && json !== undefined) return undefined;
  return new HttpError(status, json ?? text);
}

/**
 * 服务商错误 → ToolError。固定文案只说大类，服务端原文（msg/message）才说清具体原因，加引号一并带上，
 * 标明出处，和插件自己的说明分开。
 */
export function failure(action, error, codeText = {}) {
  // 宿主取消不是失败：原样往上抛，由协议层决定不回结果。
  if (error instanceof Cancelled) return error;
  // 传输层的错误（超时、断线、重定向、响应过大）只说了现象，补上是哪一步出的错。
  if (error instanceof ToolError) return new ToolError(`${action}失败：${error.message}`);
  if (error instanceof HttpError) {
    const body = error.body;
    const detail =
      body && typeof body === "object" && !Array.isArray(body)
        ? body.error && typeof body.error === "object"
          ? body.error
          : body.base_resp && typeof body.base_resp === "object"
            ? body.base_resp
            : body
        : {};
    const code = serverToken(detail.code ?? detail.status_code, 32);
    const message = serverText(detail.message ?? detail.msg ?? detail.status_msg ?? (typeof body === "string" ? body : ""), 300);
    const known = code ? codeText[code] : undefined;
    const quoted = message ? `服务端消息：“${message}”` : "";
    const reason = known ? (quoted ? `${known}；${quoted}` : known) : quoted || "服务端没有说明原因";
    return new ToolError(`${action}失败：${reason}（HTTP ${error.status}${code ? `，code ${code}` : ""}）`);
  }
  return new ToolError(`${action}失败：${serverText(error?.message, 200) || "未知错误"}`);
}

/** 服务商返回的 hex 字符串 → 字节。非法内容（奇数长度、非 hex 字符）直接报错，不让 Buffer 静默丢字符。 */
export function decodeHex(hex, label) {
  const text = String(hex ?? "").trim();
  if (!text || text.length % 2 || !/^(?:[0-9a-fA-F]{2})+$/.test(text)) {
    throw new ToolError(`${label} 返回的音频数据不是有效的 hex 编码，没有保存。`);
  }
  return Buffer.from(text, "hex");
}

/** ASCII 短标签（服务商的音色名只认字母数字）：中文等非 ASCII 字符并成连字符，全空时用 fallback。 */
export function asciiLabel(value, max, fallback) {
  const label = String(value ?? "")
    .normalize("NFKC")
    .replace(/[^A-Za-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, max)
    .replace(/-+$/g, "");
  return label || fallback;
}
