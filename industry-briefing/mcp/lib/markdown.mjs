// 正文适配：同一份 Markdown，各通道认的语法不同（2026-12 按各家官方文档核对）。
// - 钉钉群机器人、钉钉机器人单聊、Server酱、PushPlus：认标题、加粗、链接、列表，正文原样发。
// - 企业微信群机器人：认标题、加粗、链接、引用、行内代码，不认列表和表格。toSafeMarkdown 把列表换成圆点、表格拆成行。
// - 飞书卡片（lark_md）：只认换行、加粗、斜体、删除线、链接，不认标题、列表、表格、代码块。toCardText 把标题压成加粗行。
// - 纯文本（企业微信应用消息，在微信里看）：去掉全部标记，toPlain。
// 另有按段落切块和两种长度计量：字符数、UTF-8 字节数。
import { utf8Bytes } from "./text.mjs";

const BULLETS = ["• ", "◦ ", "▪ "];
const FENCE = /^\s*(?:\x60{3}|~{3})/;
const HEADING = /^(#{1,6})\s+(.*)$/;
const BULLET = /^(\s*)[-*+]\s+(.*)$/;
const ORDERED = /^(\s*)(\d{1,3})[.)]\s+(.*)$/;
const QUOTE = /^\s*>\s?(.*)$/;
const RULE = /^\s*([-*_])(?:\s*\1){2,}\s*$/;
const TABLE_ROW = /^\s*\|(.+)\|\s*$/;
const SEPARATOR_CELL = /^:?-+:?$/;
const IMAGE = /!\[([^\]]*)\]\([^)]*\)/g;
const LINK = /\[([^\]]*)\]\(([^)\s]+)\)/g;
const HTML_TAG = /<\/?[a-zA-Z][^>]*>/g;
const INLINE_CODE = /\x60([^\x60\n]+)\x60/g;

export const measureChars = (text) => Array.from(text).length;
export const measureBytes = utf8Bytes;

/** 行内标记：图片只留说明文字；链接、强调、代码按模式取舍。 */
function inline(text, mode) {
  let out = text.replace(IMAGE, "$1");
  if (mode === "plain") {
    out = out
      .replace(LINK, (match, label, url) => (label && label !== url ? label : url))
      .replace(HTML_TAG, "")
      .replace(INLINE_CODE, "$1")
      .replace(/\*\*(?=\S)([^*\n]*?)(?<=\S)\*\*/g, "$1")
      .replace(/__(?=\S)([^_\n]*?)(?<=\S)__/g, "$1")
      .replace(/(?<![\w*])\*(?=\S)([^*\n]*?)(?<=\S)\*(?![\w*])/g, "$1")
      .replace(/~~(?=\S)([^~\n]*?)(?<=\S)~~/g, "$1");
    return out;
  }
  // 企业微信认 <font>；飞书认 <font> 和 <a>。其余标签两边都不解析，去掉。
  out = out.replace(HTML_TAG, (tag) => (/^<\/?font\b/i.test(tag) || (mode === "card" && /^<\/?a\b/i.test(tag)) ? tag : ""));
  out = out.replace(/__([^_\n]+)__/g, "**$1**");
  if (mode === "card") out = out.replace(INLINE_CODE, "$1");
  return out;
}

const cellsOf = (row) => row.split("|").map((cell) => cell.trim());
const isSeparator = (line) => {
  const row = TABLE_ROW.exec(line ?? "");
  return Boolean(row) && cellsOf(row[1]).every((cell) => SEPARATOR_CELL.test(cell));
};

/** 逐行转换。mode：card（飞书卡片）、safe（企业微信群机器人）、plain（纯文本）。 */
function convert(text, mode) {
  const lines = text.split("\n");
  const out = [];
  let fence = false;
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (FENCE.test(line)) {
      fence = !fence;
      continue;
    }
    if (fence) {
      out.push(line);
      continue;
    }
    if (RULE.test(line)) {
      out.push("");
      continue;
    }
    const row = TABLE_ROW.exec(line);
    if (row && !isSeparator(line)) {
      if (isSeparator(lines[index + 1])) {
        const cells = cellsOf(row[1]).map((cell) => (mode === "plain" ? inline(cell, mode) : `**${inline(cell, mode)}**`));
        out.push(cells.join(" ｜ "));
      } else {
        out.push(cellsOf(row[1]).map((cell) => inline(cell, mode)).join(" ｜ "));
      }
      continue;
    }
    if (isSeparator(line)) continue;
    const heading = HEADING.exec(line);
    if (heading) {
      const inner = inline(heading[2], mode);
      out.push(mode === "safe" ? `${heading[1]} ${inner}` : mode === "card" ? `**${inner}**` : inner);
      if ((lines[index + 1] ?? "") !== "") out.push("");
      continue;
    }
    const bullet = BULLET.exec(line);
    if (bullet) {
      const depth = Math.min(2, Math.floor(bullet[1].replace(/\t/g, "  ").length / 2));
      out.push(BULLETS[depth] + inline(bullet[2], mode));
      continue;
    }
    const ordered = ORDERED.exec(line);
    if (ordered) {
      out.push(`${ordered[2]}. ${inline(ordered[3], mode)}`);
      continue;
    }
    const quote = QUOTE.exec(line);
    if (quote) {
      out.push(mode === "safe" ? `> ${inline(quote[1], mode)}` : inline(quote[1], mode));
      continue;
    }
    out.push(inline(line, mode));
  }
  return out.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

export const toCardText = (text) => convert(text, "card");
export const toSafeMarkdown = (text) => convert(text, "safe");
export const toPlain = (text) => convert(text, "plain");

/** 标题：优先正文里第一个一级标题，其次是第一行有字的段落。正文里什么都没有时返回 undefined。 */
export function extractTitle(text) {
  let fromHeading;
  let fromText;
  for (const line of text.split("\n")) {
    const heading = HEADING.exec(line);
    const words = inline(heading ? heading[2] : line, "plain").replace(/\s+/g, " ").trim();
    if (!words) continue;
    if (heading && heading[1].length === 1) fromHeading ??= words;
    fromText ??= words;
  }
  const title = fromHeading ?? fromText;
  return title ? Array.from(title).slice(0, 80).join("") : undefined;
}

/** 把一段放不下的文字按行拆，表格的各行不拆开；单行仍放不下就硬切（不切半个字）。 */
function splitLines(text, limit, measure) {
  const units = [];
  for (const line of text.split("\n")) {
    const previous = units.at(-1);
    if (TABLE_ROW.test(line) && previous?.table) previous.lines.push(line);
    else units.push({ table: TABLE_ROW.test(line), lines: [line] });
  }
  const parts = [];
  let current = "";
  for (const unit of units) {
    const block = unit.lines.join("\n");
    const joined = current ? `${current}\n${block}` : block;
    if (measure(joined) <= limit) {
      current = joined;
      continue;
    }
    if (current) parts.push(current);
    current = "";
    if (measure(block) <= limit) current = block;
    else parts.push(...hardCut(block, limit, measure));
  }
  if (current) parts.push(current);
  return parts;
}

function hardCut(text, limit, measure) {
  const chars = Array.from(text);
  const parts = [];
  let start = 0;
  while (start < chars.length) {
    let end = start;
    let size = 0;
    while (end < chars.length) {
      const next = measure(chars[end]);
      if (size + next > limit) break;
      size += next;
      end += 1;
    }
    // 能断在换行处就断在换行处（只看后半段，免得切出太短的碎片）。
    let cut = end;
    if (end < chars.length) {
      for (let index = end - 1; index > start + (end - start) / 2; index -= 1) {
        if (chars[index] === "\n") {
          cut = index;
          break;
        }
      }
    }
    if (cut === start) cut = end;
    parts.push(chars.slice(start, cut).join(""));
    // 断在换行处时，那个换行归到前一块，下一块不以空行开头。
    if (chars[cut] === "\n") cut += 1;
    start = cut;
  }
  return parts;
}

/**
 * 按空行分段，再把段并成不超过 limit 的几块；单独一段就超限时按行拆。measure 是长度口径。
 * 只在空行和换行处断开，所以不会把一条列表或一段话从中间切开，除非它单段就超过 limit。
 */
export function splitBlocks(text, limit, measure) {
  const parts = [];
  let current = "";
  const flush = () => {
    if (current) parts.push(current);
    current = "";
  };
  for (const raw of text.split(/\n{2,}/)) {
    const paragraph = raw.replace(/^\n+|\n+$/g, "");
    if (!paragraph.trim()) continue;
    const joined = current ? `${current}\n\n${paragraph}` : paragraph;
    if (measure(joined) <= limit) {
      current = joined;
      continue;
    }
    flush();
    if (measure(paragraph) <= limit) current = paragraph;
    else parts.push(...splitLines(paragraph, limit, measure));
  }
  flush();
  return parts;
}

/**
 * 找出目标通道显示不了的写法。unsupported 里为 true 的项是这个通道不支持的：tables、images、html、code。
 * 只提醒、不拦截：返回给 Agent，由它决定下次怎么改。
 */
export function findIssues(text, unsupported) {
  const issues = [];
  if (unsupported.tables && /^\s*\|.+\|\s*$/m.test(text)) issues.push("正文含表格，这个通道不渲染表格，会显示成带竖线的文字。");
  if (unsupported.images && IMAGE.test(text)) issues.push("正文含图片，这个通道不显示图片，已只保留图片说明。");
  if (unsupported.html && /<\/?(?!br\b)[a-zA-Z][^>]*>/.test(text)) issues.push("正文含 HTML 标签，这个通道不解析。");
  if (unsupported.code && /(^|\n)\s*(?:\x60{3}|~{3})/.test(text)) issues.push("正文含代码块，这个通道不渲染代码块。");
  return issues;
}
