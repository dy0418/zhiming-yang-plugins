// 文本处理：编码识别、书稿清洗、HTML 转文本、字数与语速估算、字幕折行、ASS 和 SRT 的时间码与颜色。
import { createHash } from "node:crypto";
import { CliError } from "./errors.mjs";

export const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
/** 口播语速的经验值（每秒口语单位），约合每分钟 260 字。只用来估算，成片时长以实际配音为准。 */
export const UNITS_PER_SECOND = 4.4;

const HAN = /[\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF]/;
// 占一个汉字宽度的字符：CJK、假名、谚文、全角标点
const WIDE = /[\u1100-\u115F\u2E80-\uA4CF\uAC00-\uD7A3\uF900-\uFAFF\uFE10-\uFE19\uFE30-\uFE4F\uFF00-\uFF60\uFFE0-\uFFE6]/;
const CLOSING_PUNCT = new Set([..."，。、；：！？）》」』”’…,.;:!?)"]);
const OPENING = new Set([..."（《「『“‘(["]);

export function shortHash(value) {
  return createHash("sha1").update(String(value ?? "")).digest("hex").slice(0, 8);
}

/** 目录名：小写字母、数字、连字符。中文会被去掉，去掉后为空时用内容哈希顶上，保证不重名。 */
export function slug(value, fallback = "item") {
  const ascii = String(value ?? "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/['’]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return ascii ? ascii.slice(0, 64).replace(/-+$/, "") : `${fallback}-${shortHash(value)}`;
}

function pad(number) {
  return String(number).padStart(2, "0");
}

export function today(now = new Date()) {
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/** 本地时间，精确到分：写进状态文件，给人看的。 */
export function nowStamp(now = new Date()) {
  return `${today(now)} ${pad(now.getHours())}:${pad(now.getMinutes())}`;
}

/** 按 BOM 和字节特征认编码：UTF-8 严格解码失败时按 GB18030 处理（中文 txt 常见）。 */
export function decodeBuffer(bytes) {
  if (bytes.length >= 2) {
    if (bytes[0] === 0xff && bytes[1] === 0xfe) return { text: new TextDecoder("utf-16le").decode(bytes.subarray(2)), encoding: "utf-16le" };
    if (bytes[0] === 0xfe && bytes[1] === 0xff) return { text: new TextDecoder("utf-16be").decode(bytes.subarray(2)), encoding: "utf-16be" };
  }
  const body = bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? bytes.subarray(3) : bytes;
  try {
    return { text: new TextDecoder("utf-8", { fatal: true }).decode(body), encoding: "utf-8" };
  } catch {
    // 不是合法 UTF-8，往下试 GB18030
  }
  try {
    return { text: new TextDecoder("gb18030").decode(body), encoding: "gb18030" };
  } catch {
    return { text: body.toString("latin1"), encoding: "latin1" };
  }
}

export function normalizeText(raw) {
  return String(raw ?? "")
    .replace(/^\uFEFF/, "")
    .replace(/\r\n?/g, "\n")
    // 去掉控制字符、零宽字符，保留换行
    .replace(/[\u0000-\u0009\u000B\u000C\u000E-\u001F\u007F]/g, "")
    .replace(/[\u200B-\u200D\u2060\uFEFF]/g, "")
    .replace(/\u00A0/g, " ")
    .replace(/[\t ]+/g, " ")
    .replace(/ +\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

const NAMED_ENTITIES = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", hellip: "…", mdash: "—", ndash: "–",
  lsquo: "‘", rsquo: "’", ldquo: "“", rdquo: "”", laquo: "«", raquo: "»", copy: "©", reg: "®", trade: "™",
  middot: "·", bull: "•", ensp: " ", emsp: " ", thinsp: " ", times: "×", deg: "°", shy: "", iexcl: "¡",
  euro: "€", pound: "£", sect: "§", para: "¶", dagger: "†", permil: "‰", prime: "′", Prime: "″",
  larr: "←", rarr: "→", ne: "≠", le: "≤", ge: "≥", infin: "∞",
};

export function decodeEntities(text) {
  if (!text.includes("&")) return text;
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]*);/gi, (whole, body) => {
    if (body[0] === "#") {
      const point = body[1].toLowerCase() === "x" ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      return Number.isFinite(point) && point > 0 && point <= 0x10ffff ? String.fromCodePoint(point) : whole;
    }
    const named = NAMED_ENTITIES[body.toLowerCase()];
    return named !== undefined ? named : whole;
  });
}

/** HTML / XHTML 转纯文本。h1–h6 保留成 Markdown 的「#」标题行，章节识别靠它。 */
export function htmlToText(html) {
  let text = String(html ?? "");
  text = text.replace(/<\?[\s\S]*?\?>/g, "").replace(/<!--[\s\S]*?-->/g, "");
  text = text.replace(/<(script|style|noscript|svg|head)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, "");
  text = text.replace(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1\s*>/gi, (_, level, inner) => `\n\n${"#".repeat(Number(level))} ${inner.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim()}\n\n`);
  text = text.replace(/<(br|hr)\b[^>]*>/gi, "\n");
  text = text.replace(/<\/(?:p|div|section|article|li|ul|ol|tr|td|th|table|blockquote|pre|figcaption|dd|dt|dl|header|footer|aside|nav|figure|main|body|title)\b[^>]*>/gi, "\n\n");
  text = text.replace(/<[^>]+>/g, "");
  return normalizeText(decodeEntities(text));
}

export function countChars(text) {
  return [...String(text ?? "")].filter((ch) => !/\s/.test(ch)).length;
}

export function countHan(text) {
  let count = 0;
  for (const ch of String(text ?? "")) if (HAN.test(ch)) count += 1;
  return count;
}

/**
 * 口语单位：汉字计 1，数字、字母、标点停顿按读音折算。除以 UNITS_PER_SECOND 得到估算秒数。
 * 经验模型，用来在配音生成前估时长、发现过长的句子；成片时长一律以实际音频为准。
 */
export function speakUnits(text) {
  let units = 0;
  for (const ch of String(text ?? "")) {
    if (HAN.test(ch)) units += 1;
    else if (/[0-9]/.test(ch)) units += 0.75;
    else if (/[A-Za-z]/.test(ch)) units += 0.4;
    else if (/[，、,.]/.test(ch)) units += 0.5;
    else if (/[。！？；：!?;:]/.test(ch)) units += 0.9;
  }
  return Math.round(units * 10) / 10;
}

export function estimateSeconds(text) {
  return Math.round((speakUnits(text) / UNITS_PER_SECOND) * 10) / 10;
}

export function widthUnits(text) {
  let units = 0;
  for (const ch of String(text ?? "")) units += WIDE.test(ch) ? 1 : 0.5;
  return units;
}

/** 按显示宽度折行：全角字符算 1，半角算 0.5。标点跟随前一行，行尾不留开引号，英文单词和数字不从中间断开。 */
export function wrapText(text, maxUnits) {
  const chars = [...String(text ?? "").trim()];
  const lines = [];
  let line = "";
  let width = 0;
  let i = 0;
  while (i < chars.length) {
    const ch = chars[i];
    const weight = WIDE.test(ch) ? 1 : 0.5;
    if (line && width + weight > maxUnits && !CLOSING_PUNCT.has(ch)) {
      let carry = "";
      while (line && OPENING.has(line.at(-1))) {
        carry = line.at(-1) + carry;
        line = line.slice(0, -1);
      }
      if (/[A-Za-z0-9]/.test(ch) && /[A-Za-z0-9]/.test(line.at(-1) ?? "")) {
        const word = /[A-Za-z0-9]+$/.exec(line)[0];
        // 整行只有这一个词、它自己就超宽时只能硬切，否则把整个词挪到下一行
        if (widthUnits(line) > widthUnits(word)) {
          carry = word + carry;
          line = line.slice(0, line.length - word.length);
        }
      }
      if (line) lines.push(line.trimEnd());
      line = carry;
      width = widthUnits(carry);
      continue;
    }
    line += ch;
    width += weight;
    i += 1;
  }
  if (line.trim()) lines.push(line.trim());
  return lines;
}

export function assTime(seconds) {
  const centis = Math.max(0, Math.round(seconds * 100));
  const h = Math.floor(centis / 360000);
  const m = Math.floor(centis / 6000) % 60;
  const s = Math.floor(centis / 100) % 60;
  return `${h}:${pad(m)}:${pad(s)}.${pad(centis % 100)}`;
}

export function srtTime(seconds) {
  const ms = Math.max(0, Math.round(seconds * 1000));
  const h = Math.floor(ms / 3600000);
  const m = Math.floor(ms / 60000) % 60;
  const s = Math.floor(ms / 1000) % 60;
  return `${pad(h)}:${pad(m)}:${pad(s)},${String(ms % 1000).padStart(3, "0")}`;
}

/** #RRGGBB → ASS 的 &HAABBGGRR；alpha 是两位十六进制的透明度，00 不透明。 */
export function assColor(hex, alpha = "00") {
  const match = /^#?([0-9a-f]{6})$/i.exec(String(hex ?? "").trim());
  if (!match) throw new CliError(`不是合法的颜色值（要写成 #RRGGBB）：${hex}`);
  const [r, g, b] = [0, 2, 4].map((at) => match[1].slice(at, at + 2).toUpperCase());
  return `&H${alpha}${b}${g}${r}`;
}

/** ASS 文本里花括号是样式指令、反斜杠是换行指令，正文里出现时换成全角，避免被当成指令。 */
export function assText(text) {
  return String(text ?? "").replace(/\\/g, "＼").replace(/\{/g, "（").replace(/\}/g, "）").trim();
}

const FOLDED_PUNCT = new Map([
  ["，", ","], ["：", ":"], ["；", ";"], ["！", "!"], ["？", "?"], ["（", "("], ["）", ")"],
  ["《", "<"], ["》", ">"], ["．", "."], ["。", "."], ["—", "-"], ["–", "-"],
  ["“", '"'], ["”", '"'], ["‘", "'"], ["’", "'"], ["「", '"'], ["」", '"'],
]);

/** 去掉空白并统一常见的中西文标点，用来判断一段引文是否出现在原文里。 */
export function canonical(text) {
  let out = "";
  for (const ch of String(text ?? "")) {
    if (/\s/.test(ch) || /[\u200B-\u200D\uFEFF]/.test(ch)) continue;
    out += FOLDED_PUNCT.get(ch) ?? ch;
  }
  return out;
}
