// 文本处理：外部文本（平台返回的消息、文件名、通道名）进入 Agent 上下文之前先折叠，
// 免得一段「服务端消息」就能伪造出新的段落；另有一些正文用的长度计量工具。
const BLANK_LIKE = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]+/gu;
const QUOTE_LIKE = /[\p{Pi}\p{Pf}\p{Quotation_Mark}\u2032-\u2037]/gu;

export function foldText(value) {
  if (typeof value !== "string" && typeof value !== "number") return "";
  return String(value)
    .replace(BLANK_LIKE, " ")
    .replace(QUOTE_LIKE, (c) => (c === "'" || c === "\u2018" || c === "\u2019" ? "'" : '"'))
    .trim();
}

/** 折叠后按码点截到 max 个字符（不切断 emoji），超出的部分换成省略号。 */
export function serverText(value, max = 300) {
  const chars = Array.from(foldText(value));
  return chars.length > max ? `${chars.slice(0, max).join("")}…` : chars.join("");
}

/** 只会当标识符用的值（通道名、请求 id、错误码）：只留字母数字和 . _ : -，其余并成下划线。 */
export function serverToken(value, max = 128) {
  const token = foldText(value)
    .replace(/[^A-Za-z0-9._:-]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return token.length > max ? `${token.slice(0, max)}…` : token;
}

/** 落单的代理字符换成替换符：严格的 JSON 解析器不收它。 */
export function wellFormed(text) {
  return String(text).replace(
    /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g,
    "\uFFFD",
  );
}

/** 文件名用的短标签：只留文字和数字，其余并成连字符；按码点截断，不切半个字，截断后不留结尾的连字符。 */
export function slug(value, max = 16, fallback = "briefing") {
  const chars = Array.from(
    String(value ?? "")
      .normalize("NFKC")
      .replace(/[^\p{L}\p{N}]+/gu, "-"),
  );
  return chars.slice(0, max).join("").replace(/^-+|-+$/g, "") || fallback;
}

/** 环境变量取值：空白、空串，以及没被宿主替换的模板原文（${...}）都当作没有配置。 */
export function cleanEnv(value) {
  const text = typeof value === "string" ? value.trim() : "";
  return !text || /^\$\{[^}]*\}$/.test(text) ? undefined : text;
}

/** UTF-8 字节数：企业微信等平台的上限按字节计，一个汉字算 3。 */
export function utf8Bytes(text) {
  return Buffer.byteLength(text, "utf8");
}

/**
 * 正文清洗：保留换行，去掉控制符、零宽字符和双向控制符（网页里带进来的这类字符会让消息乱序或显示成方块），
 * 制表符和行尾空白去掉，Windows 换行统一成 \n，三行以上的空行压成两行。
 */
export function cleanBody(value) {
  return String(value ?? "")
    .replace(/^\uFEFF/, "")
    .replace(/\r\n?/g, "\n")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u00A0\u1680\u180E\u200B-\u200F\u202A-\u202E\u2060-\u2064\uFEFF]/g, "")
    .replace(/[\t ]+$/gm, "")
    .replace(/^[\t ]+/gm, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** 网址脱敏：只留「协议 + 主机 + 路径」，查询串（里面通常就是凭证）不进任何输出。 */
export function redactUrl(value) {
  try {
    const url = new URL(value);
    return `${url.protocol}//${url.host}${url.pathname}`;
  } catch {
    return "(无法解析的地址)";
  }
}
