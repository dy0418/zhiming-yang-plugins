/**
 * 守卫核心第一步：识别文本里必须原样保留的内容（代码、占位符、标签、链接……），
 * 生成带标记的骨架；回填时核对标记并还原。
 *
 * 标记：⟦n⟧ 代表第 n 个受保护片段，必须原样保留、恰好出现一次，位置可以随目标语语序移动。
 * HTML 属性值这类"外框固定、内部要译"的内容写成一对 ⟦n⟧…⟦/n⟧，只译两个标记之间的文字。
 *
 * 识别按固定顺序逐轮进行：每轮只在还没被占用的文字上匹配，已占用的位置抹成空格，
 * 所以后面的规则不会碰到前面已经保护好的内容（比如链接地址里的 %20 不会被当成占位符）。
 */
import { parseArg, parseArgs } from "./icu.mjs";

export const OPEN = "⟦";
export const CLOSE = "⟧";
export const LEGEND_START = "<!-- precision-translator:skeleton-start";
export const LEGEND_END = "precision-translator:skeleton-end -->";

export const KIND_LABEL = {
  code: "代码块",
  inline: "行内代码",
  ph: "占位符",
  tag: "标签",
  attr: "属性值",
  url: "链接",
  footnote: "脚注／引用标记",
  comment: "注释",
  verbatim: "声明",
  frontmatter: "文件头",
  timecode: "时间轴",
  index: "字幕序号",
};
export const FAMILY_LABEL = {
  mustache: "{{ }} 占位符",
  template: "{% %} 模板语句",
  dollar: "${ } 占位符",
  brace: "花括号占位符",
  printf: "printf 风格占位符",
  pctbrace: "%{ } 占位符",
  rails: "Rails 风格占位符",
  django: "Django 风格占位符",
  symfony: "Symfony 风格占位符",
  vars: "变量",
  assa: "字幕特效标记",
};

/** 预设决定哪些规则启用。按扩展名自动选择，也可以用 --preset 指定。 */
export const PRESETS = {
  doc: { label: "文档（Markdown）", markdown: true, inline: true, html: "basic", attrs: false, subs: false, delimited: false },
  plain: { label: "纯文本", markdown: false, inline: false, html: "basic", attrs: false, subs: true, delimited: false },
  html: { label: "HTML / XML / SVG", markdown: false, inline: false, html: "full", attrs: true, subs: false, delimited: false },
  subtitles: { label: "字幕", markdown: false, inline: false, html: "inline", attrs: false, subs: true, delimited: false },
  csv: { label: "表格（CSV / TSV）", markdown: false, inline: false, html: "none", attrs: false, subs: false, delimited: true },
};
const EXT_PRESET = {
  md: "doc", markdown: "doc", mdx: "doc", mdown: "doc", rmd: "doc", qmd: "doc",
  txt: "plain", text: "plain", eml: "plain", po: "plain", pot: "plain", yaml: "plain", yml: "plain", properties: "plain", ini: "plain",
  html: "html", htm: "html", xhtml: "html", xml: "html", svg: "html", vue: "html",
  srt: "subtitles", vtt: "subtitles",
  csv: "csv", tsv: "csv",
};
const EXTRA_FAMILIES = ["rails", "django", "symfony", "vars"];

export function presetForFile(file) {
  const ext = String(file ?? "").split(".").pop().toLowerCase();
  return EXT_PRESET[ext] ?? "plain";
}

export function normalizeOptions(options = {}) {
  const name = options.preset && options.preset !== "auto" ? options.preset : "doc";
  const preset = PRESETS[name];
  if (!preset) throw new Error(`未知的预设：${options.preset}（可选 ${Object.keys(PRESETS).join(" / ")}）`);
  // 既接受逗号分隔的字符串，也接受已经规范化过的数组或 Set（analyze 会被再次调用）
  const list = (value) =>
    (value == null ? [] : Array.isArray(value) || value instanceof Set ? [...value] : String(value).split(","))
      .map((s) => String(s).trim())
      .filter(Boolean);
  const skip = new Set(list(options.skip));
  const extra = new Set(list(options.extra));
  for (const family of extra) {
    if (!EXTRA_FAMILIES.includes(family)) throw new Error(`未知的扩展占位符：${family}（可选 ${EXTRA_FAMILIES.join(" / ")}）`);
  }
  return { preset: name, ...preset, skip, extra };
}

const HTML_TAGS = new Set(
  "a abbr address area article aside audio b base bdi bdo blockquote body br button canvas caption center cite code col colgroup data datalist dd del details dfn dialog div dl dt em embed fieldset figcaption figure font footer form h1 h2 h3 h4 h5 h6 head header hgroup hr html i iframe img input ins kbd label legend li link main map mark menu meta nav noscript object ol optgroup option output p param picture pre progress q rb rp rt rtc ruby s samp script section select slot small source span strong style sub summary sup table tbody td template textarea tfoot th thead time title tr track u ul var video wbr".split(
    " ",
  ),
);
const INLINE_TAGS = new Set("a b big br em font i nobr rb rt ruby s small span strong sub sup tt u".split(" "));
const TRANS_ATTRS = new Set(["alt", "title", "placeholder", "aria-label", "aria-description", "aria-placeholder", "aria-roledescription", "aria-valuetext", "label"]);
const META_NAMES = new Set(["description", "application-name"]);
const META_PROPS = new Set(["og:title", "og:description", "og:site_name", "og:image:alt", "twitter:title", "twitter:description", "twitter:image:alt"]);

/** 行号查询：先建一张行首位置表，之后每次查询二分。 */
export function lineFinder(text) {
  const starts = [0];
  for (let i = 0; i < text.length; i += 1) if (text.charCodeAt(i) === 10) starts.push(i + 1);
  return (offset) => {
    let lo = 0;
    let hi = starts.length - 1;
    const at = Math.max(0, Math.min(offset, text.length));
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid] <= at) lo = mid;
      else hi = mid - 1;
    }
    return lo + 1;
  };
}

export const clip = (text, max = 70) => {
  const one = String(text).replace(/\s+/gu, " ").trim();
  return one.length > max ? `${one.slice(0, max - 1)}…` : one;
};

/** 把 [start, end) 抹成空格，但保留换行，行号和行结构都不变。 */
function blank(chars, start, end) {
  for (let k = start; k < end; k += 1) {
    const code = chars[k].charCodeAt(0);
    if (code === 10 || code === 13) continue;
    if (code >= 0xdc00 && code <= 0xdfff && k > start) continue;
    chars[k] = " ";
  }
}

/** 按行切分，返回每行的起止位置（end 不含换行符）。 */
function lineSpans(text) {
  const out = [];
  let start = 0;
  for (;;) {
    const nl = text.indexOf("\n", start);
    if (nl < 0) {
      if (start < text.length) out.push({ start, end: text.length });
      return out;
    }
    out.push({ start, end: nl - (text[nl - 1] === "\r" ? 1 : 0) });
    start = nl + 1;
  }
}

/** YAML 文件头：以 --- 单独一行开头，到下一行 --- 或 ... 为止，中间内容得像键值对（避免把分隔线当成文件头）。 */
function frontMatterSpan(text) {
  const head = /^---[ \t]*\r?\n/u.exec(text);
  if (!head) return null;
  const body = text.slice(head[0].length);
  const close = /(?:^|\r?\n)(?:---|\.\.\.)[ \t]*(?=\r?\n|$)/u.exec(body);
  if (!close) return null;
  const lines = body.slice(0, close.index).split(/\r?\n/u).filter((line) => line.trim() && !line.trim().startsWith("#"));
  if (!lines.length) return null;
  const keyed = lines.filter((line) => /^[\w.-]+[ \t]*:(\s|$)|^-[ \t]|^\s+/u.test(line)).length;
  if (keyed < lines.length * 0.8) return null;
  return [0, head[0].length + close.index + close[0].length];
}

/** 围栏代码块。围栏前面允许有缩进和引用符（> ），这样列表和引用里的代码也能识别。 */
function fencedBlocks(text) {
  const openRe = /^([ \t]*(?:>[ \t]?)*[ \t]*)(`{3,}|~{3,})(.*)$/u;
  const closeRe = /^([ \t]*(?:>[ \t]?)*[ \t]*)(`+|~+)[ \t]*$/u;
  const blocks = [];
  let open = null;
  for (const line of lineSpans(text)) {
    const content = text.slice(line.start, line.end);
    if (open) {
      const close = closeRe.exec(content);
      if (close && close[2][0] === open.char && close[2].length >= open.len) {
        blocks.push([open.start, line.end, open.info]);
        open = null;
      }
      continue;
    }
    const match = openRe.exec(content);
    if (!match) continue;
    const fence = match[2];
    if (fence[0] === "`" && match[3].includes("`")) continue;
    open = { start: line.start, char: fence[0], len: fence.length, info: match[3].trim().split(/\s+/u)[0] };
  }
  if (open) blocks.push([open.start, text.length, open.info]);
  return blocks;
}

/** 行内代码：一段反引号必须由同样长度的另一段收尾，且不能跨空行。 */
function inlineCodeSpans(s) {
  const runs = [...s.matchAll(/`+/g)].map((m) => ({ start: m.index, len: m[0].length }));
  if (runs.length < 2) return [];
  const blanks = [...s.matchAll(/\r?\n[ \t]*\r?\n/gu)].map((m) => m.index);
  const blankLimit = (from) => blanks.find((at) => at >= from) ?? s.length;
  const spans = [];
  for (let i = 0; i < runs.length; i += 1) {
    const first = runs[i];
    const limit = blankLimit(first.start + first.len);
    for (let j = i + 1; j < runs.length && runs[j].start <= limit; j += 1) {
      if (runs[j].len === first.len) {
        spans.push([first.start, runs[j].start + runs[j].len]);
        i = j;
        break;
      }
    }
  }
  return spans;
}

/** ${…}：花括号配平，不跨行，最长 400 字符。 */
function dollarSpans(s) {
  const out = [];
  let i = 0;
  while ((i = s.indexOf("${", i)) >= 0) {
    let depth = 1;
    let j = i + 2;
    for (; j < s.length && j - i < 400 && s[j] !== "\n"; j += 1) {
      if (s[j] === "{") depth += 1;
      else if (s[j] === "}" && --depth === 0) {
        j += 1;
        break;
      }
    }
    if (depth === 0) {
      out.push([i, j]);
      i = j;
    } else i += 2;
  }
  return out;
}

/**
 * 花括号占位符。先按 ICU 参数解析（{name}、{n, number}），不成再按格式化写法匹配（{0}、{name!r}、{0:N2}、{}）。
 * ICU 的分支参数（plural / select / selectordinal）整体留在骨架里，由比对校验单独检查其结构；
 * 它各分支里嵌套的变量在前面那一步已经保护过，这里跳过整个参数。
 */
const FORMAT_BRACE = /^\{[ \t]*(?:[A-Za-z_][\w.]*|0|[1-9]\d*)?(?:![rsa])?(?::[^{}\n]*)?[ \t]*\}/u;
function braceSpans(s) {
  const out = [];
  let i = 0;
  while ((i = s.indexOf("{", i)) >= 0) {
    const arg = parseArg(s, i);
    if (arg) {
      if (arg.kind === "simple") out.push([i, arg.end]);
      i = arg.end;
      continue;
    }
    const simple = FORMAT_BRACE.exec(s.slice(i, i + 200));
    if (simple) {
      out.push([i, i + simple[0].length]);
      i += simple[0].length;
      continue;
    }
    i += 1;
  }
  return out;
}

/** printf 风格：%s %d %1$s %.2f %05d %(name)s，以及 iOS、macOS 的 %@ %1$@。纯 %s、%d 后面紧跟英文字母的不算（避免把 "50% salt" 当成占位符）。 */
const PRINTF = /%(?:(\d+)\$|\((\w+)\))?([#0\-+']*)(\d+|\*)?(?:\.(\d+|\*))?(?:hh|h|ll|l|L|q|j|z|t)?([diouxXeEfFgGcsabr%@])/g;
function printfSpecs(s) {
  const out = [];
  for (const m of s.matchAll(PRINTF)) {
    if (m[0] === "%%") continue;
    const bare = !m[1] && !m[2] && !m[3] && !m[4] && m[5] === undefined;
    if (bare && /[A-Za-z]/u.test(s[m.index + m[0].length] ?? "")) continue;
    out.push({ start: m.index, end: m.index + m[0].length, ordered: !m[1] && !m[2] });
  }
  return out;
}

const URL_ASCII = /[A-Za-z0-9\-._~:/?#\[\]@!$&'*+,;=%()]/u;
const NOT_URL = /[\p{P}\p{S}\p{Z}\p{C}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Bopomofo}]/u;
const isUrlChar = (c) => (c.codePointAt(0) < 128 ? URL_ASCII.test(c) : !NOT_URL.test(c));

/** 裸链接。结尾的标点和不成对的右括号不算链接的一部分。中日韩文字不并入链接。 */
function bareUrls(s) {
  const out = [];
  const count = (from, to, ch) => {
    let n = 0;
    for (let k = from; k < to; k += 1) if (s[k] === ch) n += 1;
    return n;
  };
  for (const m of s.matchAll(/(?:https?|ftp):\/\/|(?<![\w.@/\\-])www\./gi)) {
    const start = m.index;
    if (!m[0].toLowerCase().startsWith("www") && /[\w@]/u.test(s[start - 1] ?? "")) continue;
    let end = start;
    while (end < s.length && isUrlChar(s[end])) end += 1;
    for (;;) {
      if (end <= start) break;
      const tail = s[end - 1];
      const unbalanced =
        (tail === ")" && count(start, end, "(") < count(start, end, ")")) || (tail === "]" && count(start, end, "[") < count(start, end, "]"));
      if (".,;:!?'\"".includes(tail) || unbalanced) end -= 1;
      else break;
    }
    if (end > start) out.push([start, end]);
  }
  return out;
}

/** 找出所有标签。basic 只认常见 HTML 标签，inline 只认行内标签，full 认任何标签名（含自定义组件、SVG）。 */
function tagSpans(s, level) {
  const out = [];
  let i = 0;
  while ((i = s.indexOf("<", i)) >= 0) {
    const m = /^<\/?([A-Za-z][A-Za-z0-9_.:-]*)/u.exec(s.slice(i, i + 120));
    if (!m) {
      i += 1;
      continue;
    }
    let j = i + m[0].length;
    let quote = "";
    for (; j < s.length && j - i < 4000; j += 1) {
      const c = s[j];
      if (quote) {
        if (c === quote) quote = "";
      } else if (c === '"' || c === "'") quote = c;
      else if (c === ">" || c === "<") break;
    }
    if (s[j] !== ">") {
      i += 1;
      continue;
    }
    const name = m[1].toLowerCase();
    if ((level === "basic" && !HTML_TAGS.has(name)) || (level === "inline" && !INLINE_TAGS.has(name))) {
      i += 1;
      continue;
    }
    out.push({ start: i, end: j + 1, name, closing: m[0][1] === "/", text: s.slice(i, j + 1) });
    i = j + 1;
  }
  return out;
}

/** 起始标签里需要翻译的属性值（alt、title、placeholder 等），返回其在原文中的绝对位置（含引号）。 */
function translatableAttrs(tag) {
  const attrs = [];
  const re = /([:\w-]+)[ \t]*=[ \t]*("([^"]*)"|'([^']*)')/gu;
  let m;
  while ((m = re.exec(tag.text))) attrs.push({ name: m[1].toLowerCase(), valueStart: m.index + m[0].indexOf(m[2][0]), valueEnd: m.index + m[0].length, value: m[3] ?? m[4] ?? "" });
  const get = (name) => attrs.find((a) => a.name === name)?.value.toLowerCase() ?? "";
  const wanted = (a) =>
    TRANS_ATTRS.has(a.name) ||
    (a.name === "content" && tag.name === "meta" && (META_NAMES.has(get("name")) || META_PROPS.has(get("property")))) ||
    (a.name === "value" && tag.name === "input" && ["button", "submit", "reset"].includes(get("type")));
  return attrs
    .filter(wanted)
    .map((a) => ({ ...a, valueStart: tag.start + a.valueStart, valueEnd: tag.start + a.valueEnd }));
}

/** 识别 text 里所有受保护片段，按出现顺序返回（未编号）。 */
export function analyze(text, options = {}) {
  const opt = normalizeOptions(options);
  const chars = [...text];
  const found = [];
  let s = text;
  const take = () => (s = chars.join(""));
  const push = (start, end, kind, extra = {}) => {
    found.push({ start, end, kind, text: text.slice(start, end), ...extra });
    blank(chars, start, end);
  };
  const skipped = (name) => opt.skip.has(name);
  const all = (re, kind, extra) => {
    for (const m of s.matchAll(re)) push(m.index, m.index + m[0].length, kind, typeof extra === "function" ? extra(m) : extra);
  };

  // 1. YAML 文件头（整块保留）
  if (opt.markdown && !skipped("frontmatter")) {
    const span = frontMatterSpan(text);
    if (span) push(span[0], span[1], "frontmatter", { family: "frontmatter" });
  }

  // 2. 围栏代码块
  if (opt.markdown && !skipped("code")) for (const [start, end, info] of fencedBlocks(text)) push(start, end, "code", { family: "code", info });

  // 3. 注释与声明
  if (opt.html !== "none" && !skipped("comment")) {
    take();
    all(/<!--[\s\S]*?(?:-->|$)/g, "comment", { family: "comment" });
    take();
    all(/<!\[CDATA\[[\s\S]*?(?:\]\]>|$)|<!DOCTYPE[^>]*>?|<\?[a-zA-Z][^>]*>?/gi, "verbatim", { family: "comment" });
  }

  // 4. 原样保留的整块元素（script / style / pre）与行内代码元素
  if (opt.html === "full" && !skipped("code")) {
    take();
    all(/<(script|style|pre)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi, "code", (m) => ({ family: "code", info: m[1].toLowerCase() }));
  }
  if (opt.html === "full" && !skipped("inline")) {
    take();
    all(/<(code|kbd|samp|var|tt)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, "inline", { family: "inline" });
  }

  // 5. 尖括号自动链接 <https://…>
  if (opt.markdown && !skipped("url")) {
    take();
    all(/<((?:https?|ftp):\/\/[^\s<>]+|mailto:[^\s<>]+)>/gi, "url", { family: "url" });
  }

  // 6. 行内代码
  if (opt.inline && !skipped("inline")) {
    take();
    for (const [a, b] of inlineCodeSpans(s)) push(a, b, "inline", { family: "inline" });
  }

  // 6b. ICU 分支参数里嵌套的变量要先保护掉：分支的花括号紧挨着参数的花括号（other {{k}}），
  //     不然会被下一步当成模板占位符 {{k}}
  if (!skipped("brace")) {
    take();
    const nested = [];
    // base 是 scope 在整篇文本里的起始位置，嵌套的分支要一层层把偏移累加回去
    const walk = (node, scope, base) => {
      if (node.kind !== "choice") return;
      for (const c of node.cases) {
        const inner = scope.slice(c.contentStart, c.contentEnd);
        const innerBase = base + c.contentStart;
        for (const child of parseArgs(inner)) {
          if (child.kind === "simple") nested.push([innerBase + child.start, innerBase + child.end]);
          else walk(child, inner, innerBase);
        }
      }
    };
    for (const node of parseArgs(s)) walk(node, s, 0);
    for (const [a, b] of nested) push(a, b, "ph", { family: "brace" });
  }

  // 7. 模板与插值占位符
  if (!skipped("mustache")) {
    take();
    all(/\{\{\{?[^{}]*\}\}\}?/g, "ph", { family: "mustache" });
  }
  if (!skipped("template")) {
    take();
    all(/\{%-?[^%\n]*(?:%(?!})[^%\n]*)*-?%\}/g, "ph", { family: "template" });
  }

  // 8. Markdown 的脚注、引用标签、链接
  if (opt.markdown) {
    if (!skipped("footnote")) {
      take();
      all(/\[\^[^\]\s]+\]/g, "footnote", { family: "footnote" });
      take();
      for (const m of s.matchAll(/\]\[([^\]\n]+)\]/g)) push(m.index + 1, m.index + m[0].length, "footnote", { family: "footnote" });
    }
    if (!skipped("url")) {
      take();
      for (const m of s.matchAll(/^([ \t]{0,3})(\[[^\]\n]+\]:[ \t]*(?:<[^>\s]*>|(?:[^()\s]|\([^()\s]*\))+))/gm)) {
        push(m.index + m[1].length, m.index + m[1].length + m[2].length, "url", { family: "refdef" });
      }
      take();
      const linkRe = /(!?\[[^\]\n]*\])\(([ \t]*)(<[^>\s]*>|(?:[^()\s]|\([^()\s]*\))+)(?:[ \t]+(?:"[^"\n]*"|'[^'\n]*'|\([^()\n]*\)))?[ \t]*\)/g;
      for (const m of s.matchAll(linkRe)) {
        const destStart = m.index + m[1].length + 1 + m[2].length;
        push(destStart, destStart + m[3].length, "url", { family: "link" });
      }
    }
  }

  // 9. 裸链接
  if (!skipped("url")) {
    take();
    for (const [a, b] of bareUrls(s)) push(a, b, "url", { family: "url" });
  }

  // 10. 标签；HTML 预设下把可译属性值单独拆出来
  if (opt.html !== "none" && !skipped("tag")) {
    take();
    for (const tag of tagSpans(s, opt.html)) {
      const attrs = opt.attrs && !tag.closing && !skipped("attr") ? translatableAttrs(tag) : [];
      let cursor = tag.start;
      for (const attr of attrs) {
        if (attr.valueStart > cursor) push(cursor, attr.valueStart, "tag", { family: "tag", piece: true });
        push(attr.valueStart, attr.valueEnd, "attr", { family: "attr", attr: attr.name });
        cursor = attr.valueEnd;
      }
      if (tag.end > cursor) push(cursor, tag.end, "tag", { family: "tag", piece: attrs.length > 0 });
    }
  }

  // 11. ${…} 与变量
  if (!skipped("dollar")) {
    take();
    for (const [a, b] of dollarSpans(s)) push(a, b, "ph", { family: "dollar" });
  }
  if (opt.extra.has("vars")) {
    take();
    all(/\$\([^()\n]*\)|\$[A-Za-z_]\w*/g, "ph", { family: "vars" });
  }

  // 12. 带前缀的花括号写法要先于通用花括号匹配，否则 %{name} 会被拆成 % 和 {name}
  if (opt.subs) {
    take();
    all(/\{\\[^{}\n]*\}/g, "ph", { family: "assa" });
  }
  if (!skipped("pctbrace")) {
    take();
    all(/%\{[^{}\n]*\}/g, "ph", { family: "pctbrace" });
  }

  // 13. 花括号占位符
  if (!skipped("brace")) {
    take();
    for (const [a, b] of braceSpans(s)) push(a, b, "ph", { family: "brace" });
  }

  // 14. printf 风格与其他占位符
  if (!skipped("printf")) {
    take();
    for (const spec of printfSpecs(s)) push(spec.start, spec.end, "ph", { family: "printf", ordered: spec.ordered });
  }
  const extras = { rails: /(?<![\w:])(:[A-Za-z_][\w.]*)/g, django: /@[A-Za-z_][\w.]*@/g, symfony: /%([A-Za-z_][\w.]*)%/g };
  for (const [family, re] of Object.entries(extras)) {
    if (!opt.extra.has(family)) continue;
    take();
    all(re, "ph", { family });
  }

  // 15. 字幕：序号行（先判断，此时时间轴还没被抹掉）、时间轴
  if (opt.subs) {
    take();
    const ls = lineSpans(s);
    for (let k = 0; k + 1 < ls.length; k += 1) {
      const body = s.slice(ls[k].start, ls[k].end);
      if (!/^[ \t]*\d{1,6}[ \t]*$/u.test(body) || !s.slice(ls[k + 1].start, ls[k + 1].end).includes("-->")) continue;
      push(ls[k].start + (body.length - body.trimStart().length), ls[k].start + body.trimEnd().length, "index", { family: "index" });
    }
    take();
    all(/\b\d{1,2}:\d{2}(?::\d{2})?[,.]\d{3}[ \t]*-->[ \t]*\d{1,2}:\d{2}(?::\d{2})?[,.]\d{3}/g, "timecode", { family: "timecode" });
  }

  found.sort((x, y) => x.start - y.start);
  const line = lineFinder(text);
  for (const item of found) {
    item.line = line(item.start);
    item.endLine = line(Math.max(item.start, item.end - 1));
  }
  return found;
}

/** 给片段编号并生成骨架。firstId 让多段内容（比如 JSON 的多条字符串）共用一套连续编号。 */
export function protect(text, options = {}, firstId = 1) {
  const items = analyze(text, options);
  let skeleton = "";
  let cursor = 0;
  items.forEach((item, k) => {
    item.id = firstId + k;
    skeleton += text.slice(cursor, item.start);
    skeleton += item.kind === "attr" ? `${OPEN}${item.id}${CLOSE}${item.text.slice(1, -1)}${OPEN}/${item.id}${CLOSE}` : `${OPEN}${item.id}${CLOSE}`;
    cursor = item.end;
  });
  return { skeleton: skeleton + text.slice(cursor), items };
}

/** 说明清单里的一行：这个标记是什么。 */
export function describeItem(item, max = 70) {
  const id = item.id === undefined ? "" : `${OPEN}${item.id}${CLOSE}`;
  const lines = item.line ? `原文第 ${item.line}${item.endLine && item.endLine !== item.line ? `-${item.endLine}` : ""} 行` : "";
  switch (item.kind) {
    case "code":
      return `${id} 代码块 ${lines}${item.info ? `，语言 ${item.info}` : ""}`;
    case "inline":
      return `${id} 行内代码 ${clip(item.text, max)}`;
    case "ph":
      return `${id} 占位符 ${clip(item.text, max)}`;
    case "tag":
      return `${id} 标签${item.piece ? "（固定部分，不要拆开或改写）" : ""} ${clip(item.text, max)}`;
    case "attr":
      return `${id}…${OPEN}/${item.id}${CLOSE} 属性 ${item.attr} 的值：只译两个标记之间的文字，不要加引号`;
    case "url":
      return `${id} 链接 ${clip(item.text, max)}`;
    case "footnote":
      return `${id} 脚注／引用标记 ${clip(item.text, max)}`;
    case "comment":
    case "verbatim":
      return `${id} ${KIND_LABEL[item.kind]}，不译 ${clip(item.text, 40)}`;
    case "frontmatter":
      return `${id} 文件头（YAML front matter），整块原样保留`;
    case "timecode":
      return `${id} 时间轴 ${clip(item.text, max)}`;
    case "index":
      return `${id} 字幕序号`;
    default:
      return `${id} ${item.kind} ${lines}`;
  }
}

/** 骨架说明块。放在骨架文件最前面，回填时整块去掉。 */
export function buildLegend(header, items) {
  return [LEGEND_START, ...header, "标记清单：", ...items.map((item) => describeItem(item)), LEGEND_END].join("\n") + "\n";
}

/** 去掉骨架说明块。说明块必须完整且在最前面，否则把问题记在 problems 里。 */
export function stripLegend(text) {
  const start = text.indexOf(LEGEND_START);
  if (start < 0) return { text, problems: [] };
  const problems = [];
  const end = text.indexOf(LEGEND_END, start);
  if (end < 0) problems.push("骨架说明块不完整：缺少结尾标记，请把整个说明块删掉，或恢复完整");
  if (text.slice(0, start).trim()) problems.push("骨架说明块前面多了内容：说明块必须放在文件最开头，前面只能有空行");
  const cut = end < 0 ? text.length : end + LEGEND_END.length;
  return { text: text.slice(cut).replace(/^[ \t]*\r?\n/u, ""), problems };
}

function cleanAttr(inner, attr, errors) {
  const value = inner.replace(/\r?\n/gu, " ").trim();
  if (/[⟦⟧]/u.test(value)) errors.push(`属性 ${attr} 的值里残留了标记符号：${clip(value, 50)}`);
  if (/[<>]/u.test(value)) errors.push(`属性 ${attr} 的值里不能有尖括号 < >：${clip(value, 50)}`);
  if (/["']/u.test(value)) errors.push(`属性 ${attr} 的值里不能有引号，请删掉或改成其他标点：${clip(value, 50)}`);
  // 裸的 & 转义成实体，避免破坏 HTML；已经是实体的保持不变
  return value.replace(/&(?!(?:[a-zA-Z][a-zA-Z0-9]*|#\d+|#x[0-9a-fA-F]+);)/gu, "&amp;");
}

/** 把译文骨架里的标记还原成受保护内容。发现问题时带着 errors 返回，由调用方决定是否写出。 */
export function restoreTokens(text, items) {
  const errors = [];
  const warnings = [];
  const byId = new Map(items.map((item) => [item.id, item]));
  const line = lineFinder(text);
  const repaired = new Set();
  // 括号被写坏的标记：只要编号对得上就修回来
  let s = text.replace(/⟦[ \t]*(\d+)[ \t]*[》】］\]｝}〉›»]/gu, (m, id) => {
    if (!byId.has(Number(id))) return m;
    repaired.add(Number(id));
    return `${OPEN}${Number(id)}${CLOSE}`;
  });
  s = s.replace(/[[【［‹«⟪⦃][ \t]*(\d+)[ \t]*⟧/gu, (m, id) => {
    if (!byId.has(Number(id))) return m;
    repaired.add(Number(id));
    return `${OPEN}${Number(id)}${CLOSE}`;
  });
  for (const id of repaired) warnings.push(`标记 ⟦${id}⟧ 的括号被写坏了，已按原样修正`);

  const re = /⟦[ \t]*(\/?)[ \t]*(\d+)[ \t]*⟧/g;
  const seen = new Map();
  const orderedIds = [];
  let out = "";
  let last = 0;
  let m;
  while ((m = re.exec(s))) {
    const id = Number(m[2]);
    const item = byId.get(id);
    const at = `译文第 ${line(m.index)} 行`;
    if (!item) {
      errors.push(`出现清单里没有的标记 ⟦${id}⟧（${at}）`);
      continue;
    }
    if (m[1]) {
      errors.push(`⟦/${id}⟧ 前面没有对应的 ⟦${id}⟧（${at}）`);
      continue;
    }
    out += s.slice(last, m.index);
    if (item.kind === "attr") {
      const closeRe = new RegExp(`⟦[ \\t]*/[ \\t]*${id}[ \\t]*⟧`, "g");
      closeRe.lastIndex = re.lastIndex;
      const close = closeRe.exec(s);
      if (!close) {
        errors.push(`属性值标记 ⟦${id}⟧（属性 ${item.attr}）没有用 ⟦/${id}⟧ 闭合（${at}）`);
        last = re.lastIndex;
        continue;
      }
      out += `"${cleanAttr(s.slice(re.lastIndex, close.index), item.attr, errors)}"`;
      re.lastIndex = close.index + close[0].length;
    } else {
      out += item.text;
      orderedIds.push(id);
    }
    last = re.lastIndex;
    seen.set(id, (seen.get(id) ?? 0) + 1);
  }
  out += s.slice(last);

  for (const item of items) {
    const count = seen.get(item.id) ?? 0;
    if (count === 0) errors.push(`标记 ⟦${item.id}⟧ 丢失：${describeItem(item, 60)}`);
    else if (count > 1) errors.push(`标记 ⟦${item.id}⟧ 出现了 ${count} 次，应恰好 1 次：${describeItem(item, 60)}`);
  }

  for (const stray of s.matchAll(/⟦[ \t]*\/?[ \t]*\d+[ \t]*⟧|[⟦⟧]/g)) {
    if (/\d/u.test(stray[0])) continue;
    errors.push(`译文第 ${line(stray.index)} 行有无法识别的标记符号「${stray[0]}」：…${clip(s.slice(Math.max(0, stray.index - 16), stray.index + 17), 40)}…`);
  }

  const ordered = new Set(items.filter((item) => item.ordered).map((item) => item.id));
  if (ordered.size > 1) {
    const seq = orderedIds.filter((id) => ordered.has(id));
    if (seq.some((id, k) => k > 0 && id < seq[k - 1])) {
      errors.push("不带序号的占位符（%s、%d 这类）前后顺序被调换了，运行时实参会错位。请恢复原文顺序；确需调序时请开发方改用带序号的写法（%1$s）。");
    }
  }
  return { text: out, errors, warnings };
}

/** 把骨架按空行切成 parts 份。切口只落在空行之后，不切断任何一段文字。 */
export function splitSkeleton(skeleton, parts) {
  if (!Number.isInteger(parts) || parts <= 1) return [skeleton];
  const lines = skeleton.split("\n");
  const isBlank = (line) => /^\s*$/u.test(line);
  const cuts = [0];
  for (let k = 1; k < parts; k += 1) {
    const want = Math.round((lines.length * k) / parts);
    let best = -1;
    let bestDistance = Infinity;
    for (let i = cuts[k - 1] + 1; i < lines.length; i += 1) {
      if (!isBlank(lines[i - 1])) continue;
      const distance = Math.abs(i - want);
      if (distance < bestDistance) {
        bestDistance = distance;
        best = i;
      }
    }
    if (best <= cuts[k - 1]) best = Math.min(lines.length, Math.max(cuts[k - 1] + 1, want));
    cuts.push(best);
  }
  cuts.push(lines.length);
  // 每一行都以换行结尾（原文最后一行除外），这样各部分首尾相接能拼回原样
  return cuts
    .slice(1)
    .map((end, k) => {
      const body = lines.slice(cuts[k], end).join("\n");
      return end < lines.length ? `${body}\n` : body;
    })
    .filter((part) => part !== "");
}
