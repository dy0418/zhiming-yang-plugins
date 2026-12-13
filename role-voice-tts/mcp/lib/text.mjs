// 来自外部的文本（服务端消息、音色名、文件名、文稿）进入 Agent 上下文之前都要先折叠：
// 控制符、零宽/双向等格式符、落单的代理字符折成空格，各种弯引号换成直引号。
// 否则一段「服务端消息」就能伪造出新的段落，或者让后面的文字倒序显示。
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

/** 只会当标识符用的值（音色 ID、trace_id、错误码）：只留字母数字和 . _ : -，其余并成下划线，闭不拢括号也带不进一句话。 */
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

/** 角色名、别名、音色 ID 的归一化：全半角统一、忽略大小写、去掉空白和标点符号，「孙悟空！」和「孙悟空」是同一个。 */
export function normalizeKey(value) {
  return String(value ?? "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]+/gu, "");
}

/** 文件名用的短标签：只留文字和数字，其余并成连字符；按码点截断，不切半个字，截断后不留结尾的连字符。 */
export function slug(value, max = 16, fallback = "audio") {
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
