// 文本工具：字数、分位数、去标记、分句、标题清洗。只处理字符串，不碰文件。
export function clamp(value, lo, hi) {
  return Math.min(hi, Math.max(lo, value));
}

export function round(value, digits = 1) {
  const scale = 10 ** digits;
  return Math.round(value * scale) / scale;
}

/** 整数百分比；总数为 0 时返回 0。 */
export function percent(part, total) {
  return total ? Math.round((100 * part) / total) : 0;
}

/** 线性插值分位数；空数组返回 0。 */
export function quantile(values, q) {
  if (!Array.isArray(values) || values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const pos = (sorted.length - 1) * q;
  const base = Math.floor(pos);
  const next = sorted[base + 1];
  if (next === undefined) return sorted[base];
  return sorted[base] + (pos - base) * (next - sorted[base]);
}

export function median(values) {
  return quantile(values, 0.5);
}

/** 展示字数：汉字、全角标点计 1，ASCII 字母数字计 0.5，空白不计，四舍五入。 */
export function displayLength(text) {
  let total = 0;
  for (const ch of String(text ?? "")) {
    if (/\s/u.test(ch)) continue;
    total += ch.codePointAt(0) < 128 ? 0.5 : 1;
  }
  return Math.round(total);
}

/** 去掉 Markdown 行内标记和链接地址，只留可读文字。 */
export function stripMarkup(text) {
  return String(text ?? "")
    .replace(/!\[([^\]]*)\]\([^)]*\)/gu, "$1")
    .replace(/\[([^\]]*)\]\([^)]*\)/gu, "$1")
    .replace(/(\*\*|__)(.*?)\1/gu, "$2")
    .replace(/(?<![\w*])([*_])(?!\s)(.*?)(?<!\s)\1(?!\w)/gu, "$2")
    .replace(/`+([^`]*)`+/gu, "$1")
    .replace(/~~(.*?)~~/gu, "$1")
    .replace(/<br\s*\/?>/giu, " ")
    .replace(/\\([\\`*_{}[\]()#+\-.!|>~])/gu, "$1");
}

/** 按句末标点分句；换行也算句子边界。 */
export function splitSentences(text) {
  const out = [];
  const pattern = /[^。！？!?\n…]+(?:[。！？!?]+|…+)|[^。！？!?\n…]+$/gu;
  for (const match of String(text ?? "").matchAll(pattern)) {
    const sentence = match[0].trim();
    if (sentence) out.push(sentence);
  }
  return out;
}

/** 去掉行首的列表符号：1. 2、3）- * • » 等。 */
export function stripListMarker(text) {
  return String(text ?? "")
    .replace(/^\s*(?:\d{1,2}\s*[.、)）]|[A-Za-z][.、)）]|[-*•·▪◆■●»›—–])\s*/u, "")
    .trim();
}

const QUOTE_PAIRS = [
  ["「", "」"],
  ["『", "』"],
  ["“", "”"],
  ["《", "》"],
  ["〈", "〉"],
  ["【", "】"],
  ["(", ")"],
  ["（", "）"],
  ["[", "]"],
  ['"', '"'],
  ["'", "'"],
];

/** 候选标题清洗：去列表符号和成对的外层引号。 */
export function cleanTitle(text) {
  let title = stripListMarker(text);
  for (const [open, close] of QUOTE_PAIRS) {
    if (title.length >= 2 && title.startsWith(open) && title.endsWith(close)) {
      title = title.slice(open.length, title.length - close.length).trim();
      break;
    }
  }
  return title;
}

/** 判断重复用的标题指纹：去掉空白和标点，统一小写。 */
export function compactTitle(text) {
  return String(text ?? "").replace(/[\s\p{P}\p{S}]+/gu, "").toLowerCase();
}

/** 取命中位置前后各 pad 个字，方便在报告里定位。 */
export function contextAround(text, start, end, pad = 12) {
  const value = String(text ?? "");
  const from = Math.max(0, start - pad);
  const to = Math.min(value.length, end + pad);
  return `${from > 0 ? "…" : ""}${value.slice(from, to)}${to < value.length ? "…" : ""}`;
}

/** 数字落在哪一档：edges 是上界（含）数组，返回档位序号。 */
export function bucketIndex(value, edges) {
  for (let i = 0; i < edges.length; i += 1) {
    if (value <= edges[i]) return i;
  }
  return edges.length;
}
