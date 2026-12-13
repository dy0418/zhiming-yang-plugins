// 来自外部的文本（文件名、类别名、OCR 结果、日志）进入 Agent 上下文之前先折叠：
// 控制符、零宽/双向等格式符、落单的代理字符折成空格，各种弯引号换成直引号。
// 否则图片文件名或一段日志就能伪造出新的指令，或者让后面的文字倒序显示。
import { isAbsolute, relative, sep } from "node:path";

const BLANK_LIKE = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]+/gu;
const QUOTE_LIKE = /[\p{Pi}\p{Pf}\p{Quotation_Mark}\u2032-\u2037]/gu;
const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;

export function foldText(value) {
  if (typeof value !== "string" && typeof value !== "number") return "";
  return String(value)
    .replace(ANSI, "")
    .replace(BLANK_LIKE, " ")
    .replace(/ {2,}/g, " ")
    .replace(QUOTE_LIKE, (c) => (c === "'" || c === "\u2018" || c === "\u2019" ? "'" : '"'))
    .trim();
}

/** 折叠后按码点截到 max 个字符（不切断 emoji），超出的部分换成省略号。 */
export function serverText(value, max = 300) {
  const chars = Array.from(foldText(value));
  return chars.length > max ? `${chars.slice(0, max).join("")}…` : chars.join("");
}

/** 只会当标识符用的值（命令名、任务 ID、格式名）：只留字母数字和 . _ : -，其余并成下划线。 */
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
export function slug(value, max = 24, fallback = "item") {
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

export function formatBytes(bytes) {
  const value = Number(bytes);
  if (!Number.isFinite(value) || value < 0) return "?";
  if (value < 1024) return `${value} B`;
  if (value < 1048576) return `${(value / 1024).toFixed(value < 10240 ? 1 : 0)} KB`;
  if (value < 1073741824) return `${(value / 1048576).toFixed(value < 104857600 ? 1 : 0)} MB`;
  return `${(value / 1073741824).toFixed(2)} GB`;
}

/** 本地时间戳标签：20261213-073012。 */
export function stamp(date = new Date()) {
  const pad = (n, w = 2) => String(n).padStart(w, "0");
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
}

/** 相对路径（POSX 分隔符）；本来就在工作区外时给绝对路径。 */
export function relativePath(path, base) {
  const rel = relative(base, path);
  if (!rel || rel.startsWith(`..${sep}`) || rel === ".." || isAbsolute(rel)) return null;
  return rel.split(sep).join("/");
}

export function round(value, digits = 3) {
  return typeof value === "number" && Number.isFinite(value) ? Number(value.toFixed(digits)) : null;
}
