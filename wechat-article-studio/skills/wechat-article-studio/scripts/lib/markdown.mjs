// 公众号文章用的 Markdown 子集解析器（零依赖）。
// 支持：Front Matter、标题、段落、引用、有序/无序列表（可嵌套）、单独成行的图片、分隔线、代码块、表格（转成逐行文字）。
// 不支持 HTML 标签（按纯文本转义）、脚注、引用式链接、Setext 标题。

const FENCE = /^ {0,3}(`{3,}|~{3,})[ \t]*([\w+#.-]*)[ \t]*$/u;
const HEADING = /^ {0,3}(#{1,6})\s+(.*?)\s*#*\s*$/u;
const HR = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/u;
const DIVIDER = /^[ \t]*(?:[-*=·•—–][ \t]*){3,}$/u;
const LIST = /^(\s*)([-*+•·▪]|[0-9]{1,9}[.)）])[ \t]+(.*)$/u;
const LIST_DUN = /^(\s*)([0-9]{1,9}、)(.*)$/u;
const QUOTE = /^\s{0,3}>[ \t]?(.*)$/u;
const IMAGE = /^ {0,3}!\[([^\]]*)\]\((\S+?)(?:\s+"[^"]*")?\)[ \t]*$/u;
const TABLE_ROW = /^\s*\|.*\|\s*$/u;
const TABLE_SEP = /^\s*\|?[ \t]*:?-{1,}:?[ \t]*(?:\|[ \t]*:?-{1,}:?[ \t]*)*\|?\s*$/u;
const HTML_TAG = /<\/?[a-zA-Z][^>]*>/u;

/** 列表项。“- 项”“1. 项”“1) 项”的符号后必须有空白；“1、项”是中文习惯写法，顿号后可以没有空白。 */
function listMatch(line) {
  return LIST.exec(line) || LIST_DUN.exec(line);
}

function leadingSpaces(line) {
  return /^ */u.exec(line)[0].length;
}

function startsBlock(line) {
  return FENCE.test(line) || HEADING.test(line) || HR.test(line) || DIVIDER.test(line) || QUOTE.test(line) || listMatch(line) || IMAGE.test(line) || TABLE_ROW.test(line);
}

function isCjk(ch) {
  return !!ch && /\p{Script=Han}|[\u3000-\u303f\uff00-\uffef]/u.test(ch);
}

/** 段落内的软换行：两侧有汉字或全角符号就直接拼接，否则补一个空格。 */
function joinSoftLines(parts) {
  let out = parts[0] || "";
  for (let k = 1; k < parts.length; k += 1) {
    out += isCjk(out[out.length - 1]) || isCjk(parts[k][0]) ? "" : " ";
    out += parts[k];
  }
  return out;
}

function splitRow(line) {
  return line
    .trim()
    .replace(/^\|/u, "")
    .replace(/\|$/u, "")
    .split("|")
    .map((cell) => cell.trim());
}

/** 递归解析一段行。depth 只用来防止无限嵌套。 */
function parseBlocks(lines, start, end, depth) {
  const blocks = [];
  const warnings = [];
  let i = start;
  while (i < end) {
    const line = lines[i];
    if (!line.trim() || /^(?:<br\s*\/?>[ \t]*)+$/iu.test(line.trim())) {
      i += 1;
      continue;
    }
    if (depth > 6) {
      blocks.push({ type: "para", text: line.trim() });
      i += 1;
      continue;
    }

    const fence = FENCE.exec(line);
    if (fence) {
      const escaped = fence[1][0];
      const closing = new RegExp(`^ {0,3}${escaped}{${fence[1].length},}[ \\t]*$`, "u");
      const code = [];
      i += 1;
      for (; i < end; i += 1) {
        if (closing.test(lines[i])) {
          i += 1;
          break;
        }
        code.push(lines[i]);
      }
      blocks.push({ type: "code", lang: fence[2], code: code.join("\n") });
      continue;
    }

    const heading = HEADING.exec(line);
    if (heading) {
      blocks.push({ type: "heading", level: heading[1].length, text: heading[2] });
      i += 1;
      continue;
    }

    if (HR.test(line) || DIVIDER.test(line)) {
      blocks.push({ type: "hr" });
      i += 1;
      continue;
    }

    if (QUOTE.test(line)) {
      const inner = [];
      while (i < end && QUOTE.test(lines[i])) {
        inner.push(QUOTE.exec(lines[i])[1]);
        i += 1;
      }
      const parsed = parseBlocks(inner, 0, inner.length, depth + 1);
      blocks.push({ type: "quote", blocks: parsed.blocks });
      warnings.push(...parsed.warnings);
      continue;
    }

    const first = listMatch(line);
    if (first) {
      const ordered = /[0-9]/u.test(first[2][0]);
      const items = [];
      while (i < end) {
        let j = i;
        while (j < end && !lines[j].trim()) j += 1;
        const current = j < end ? listMatch(lines[j]) : null;
        if (!current || /[0-9]/u.test(current[2][0]) !== ordered) break;
        i = j;
        const contentIndent = leadingSpaces(lines[i]) + current[2].length + 1;
        const body = [current[3]];
        i += 1;
        // 续行：缩进的行和紧跟着的非空行都属于本项；空行之后只有仍然缩进的行才算。
        for (; i < end; i += 1) {
          const next = lines[i];
          if (!next.trim()) {
            let k = i;
            while (k < end && !lines[k].trim()) k += 1;
            if (k < end && leadingSpaces(lines[k]) >= contentIndent) {
              body.push("");
              i = k - 1;
              continue;
            }
            break;
          }
          if (leadingSpaces(next) >= contentIndent) {
            body.push(next.slice(contentIndent));
            continue;
          }
          if (startsBlock(next)) break;
          body.push(next.trim());
        }
        const parsed = parseBlocks(body, 0, body.length, depth + 1);
        items.push({ blocks: parsed.blocks });
        warnings.push(...parsed.warnings);
      }
      blocks.push({ type: "list", ordered, start: ordered ? parseInt(first[2], 10) : 1, items });
      continue;
    }

    const picture = IMAGE.exec(line);
    if (picture) {
      blocks.push({ type: "image", alt: picture[1], src: picture[2] });
      i += 1;
      continue;
    }

    if (TABLE_ROW.test(line) && i + 1 < end && TABLE_SEP.test(lines[i + 1])) {
      const rows = [splitRow(line)];
      i += 2;
      while (i < end && TABLE_ROW.test(lines[i])) {
        rows.push(splitRow(lines[i]));
        i += 1;
      }
      blocks.push({ type: "table", header: rows[0] || [], rows: rows.slice(1) });
      warnings.push("表格在手机上不好读，已转成逐行文字；需要真正的表格请在公众号编辑器里插入");
      continue;
    }

    const body = [line.trim()];
    i += 1;
    for (; i < end; i += 1) {
      const next = lines[i];
      if (!next.trim() || startsBlock(next)) break;
      body.push(next.trim());
    }
    const text = joinSoftLines(body);
    if (HTML_TAG.test(text)) warnings.push(`正文里有 HTML 标签，已按纯文本处理：${text.slice(0, 30)}`);
    blocks.push({ type: "para", text });
  }
  return { blocks, warnings };
}

/** 解析整篇文章。返回 { meta, blocks, warnings }；标题在 blocks 里，第一个一级标题就是文章标题。 */
export function parseMarkdown(source) {
  const raw = String(source ?? "").replace(/^\uFEFF/u, "").replace(/\r\n?/gu, "\n");
  const lines = raw.split("\n").map((line) => line.replace(/\t/gu, "    "));
  const meta = {};
  let index = 0;
  if (lines[0] === "---") {
    let close = -1;
    for (let i = 1; i < lines.length; i += 1) {
      if (lines[i] === "---") {
        close = i;
        break;
      }
      const match = /^([A-Za-z_][\w-]*)\s*:\s*(.*)$/u.exec(lines[i]);
      if (match) meta[match[1]] = match[2].replace(/^["']|["']$/gu, "").trim();
    }
    index = close > 0 ? close + 1 : 1;
  }
  const { blocks, warnings } = parseBlocks(lines, index, lines.length, 0);
  return { meta, blocks, warnings };
}

export function escapeHtml(text) {
  return String(text ?? "")
    .replace(/&/gu, "&amp;")
    .replace(/</gu, "&lt;")
    .replace(/>/gu, "&gt;")
    .replace(/"/gu, "&quot;");
}

/**
 * 行内渲染。handlers 都是函数：
 * link(innerHtml, url)、image(src, alt)、strong(innerHtml)、em(innerHtml)、code(text)。
 */
export function renderInline(source, handlers = {}) {
  const link = handlers.link || ((inner) => inner);
  const strong = handlers.strong || ((inner) => `<strong>${inner}</strong>`);
  const em = handlers.em || ((inner) => `<em>${inner}</em>`);
  const code = handlers.code || ((text) => `<code>${escapeHtml(text)}</code>`);
  const image = handlers.image || null;
  const s = String(source ?? "");
  let out = "";
  let i = 0;
  let match;
  while (i < s.length) {
    const rest = s.slice(i);
    const ch = s[i];
    if (ch === "`") {
      match = /^(`+)([\s\S]+?)\1(?!`)/u.exec(rest);
      if (match) {
        out += code(match[2]);
        i += match[0].length;
        continue;
      }
    }
    if (ch === "\\" && i + 1 < s.length && /[\\`*_{}[\]()#+\-.!|>~]/u.test(s[i + 1])) {
      out += s[i + 1];
      i += 2;
      continue;
    }
    if (ch === "!" && s[i + 1] === "[") {
      match = /^!\[([^\]]*)\]\((\S+?)(?:\s+"[^"]*")?\)/u.exec(rest);
      if (match) {
        out += image ? image(match[2], match[1]) : escapeHtml(match[1]);
        i += match[0].length;
        continue;
      }
    }
    if (ch === "[") {
      match = /^\[([^\]]*)\]\((\S+?)(?:\s+"[^"]*")?\)/u.exec(rest);
      if (match) {
        out += link(renderInline(match[1], handlers), match[2]);
        i += match[0].length;
        continue;
      }
    }
    if (ch === "<") {
      match = /^<(https?:\/\/[^>\s]+)>/u.exec(rest);
      if (match) {
        out += link(escapeHtml(match[1]), match[1]);
        i += match[0].length;
        continue;
      }
      out += "&lt;";
      i += 1;
      continue;
    }
    if (ch === "*" || ch === "_") {
      match = /^(\*\*|__)(?=\S)([\s\S]*?\S)\1/u.exec(rest);
      if (match) {
        out += strong(renderInline(match[2], handlers));
        i += match[0].length;
        continue;
      }
      match = /^(\*|_)(?=[^\s_])([\s\S]*?[^\s_])\1(?!\w)/u.exec(rest);
      if (match && (ch === "*" || !/[\w]/u.test(s[i - 1] || ""))) {
        out += em(renderInline(match[2], handlers));
        i += match[0].length;
        continue;
      }
    }
    if (ch === "~") {
      match = /^~~(?=\S)([\s\S]*?\S)~~/u.exec(rest);
      if (match) {
        out += `<del>${renderInline(match[1], handlers)}</del>`;
        i += match[0].length;
        continue;
      }
    }
    if (ch === "&") {
      out += "&amp;";
      i += 1;
      continue;
    }
    if (ch === ">") {
      out += "&gt;";
      i += 1;
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

/** 深度优先遍历所有块，含引用和列表项里的子块。 */
export function walkBlocks(blocks, visit, ctx = { listDepth: 0 }) {
  for (const block of blocks) {
    visit(block, ctx);
    if (block.type === "quote") walkBlocks(block.blocks, visit, ctx);
    if (block.type === "list") {
      for (const item of block.items) walkBlocks(item.blocks, visit, { listDepth: ctx.listDepth + 1 });
    }
  }
}
