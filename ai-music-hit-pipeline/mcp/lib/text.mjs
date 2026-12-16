// 来自外部的文本（服务端消息、任务编号）进入 Agent 上下文之前先折叠：
// 控制符、零宽/双向等格式符、换行和连续空白折成一个空格，各种弯引号换成直引号。
const BLANK_LIKE = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}\s]+/gu;
const STRAIGHT = { "\u2018": "'", "\u2019": "'", "\u201c": '"', "\u201d": '"' };

function foldText(value) {
  if (typeof value !== "string" && typeof value !== "number") return "";
  return String(value)
    .replace(BLANK_LIKE, " ")
    .replace(/[\p{Pi}\p{Pf}\u2032-\u2037]/gu, (char) => STRAIGHT[char] ?? '"')
    .trim();
}

/** 折叠后按码点截到 max 个字符（不切断 emoji），超出的部分换成省略号。 */
export function serverText(value, max = 300) {
  const chars = Array.from(foldText(value));
  return chars.length > max ? `${chars.slice(0, max).join("")}…` : chars.join("");
}

/** 只会当标识符用的值（任务编号、trace_id、错误码）：只留字母数字和 . _ : -。 */
export function serverToken(value, max = 128) {
  const token = foldText(value)
    .replace(/[^A-Za-z0-9._:-]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return token.length > max ? `${token.slice(0, max)}…` : token;
}

/** 落单的代理字符换成替换符：严格的 JSON 解析器不收它。 */
export function wellFormed(text) {
  return String(text).replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, "\uFFFD");
}

/** 环境变量取值：空白、空串，以及没被宿主替换的模板原文（${...}）都当作没有配置。 */
export function cleanEnv(value) {
  const text = typeof value === "string" ? value.trim() : "";
  return !text || /^\$\{[^}]*\}$/.test(text) ? undefined : text;
}
