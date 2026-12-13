// 排版：把 article.md 渲染成只有行内样式、可以直接粘贴进公众号编辑器的 HTML。
import { existsSync, readFileSync, statSync } from "node:fs";
import { extname, isAbsolute, resolve } from "node:path";
import { asset, fail, readJson } from "./cli.mjs";
import { escapeHtml, parseMarkdown, renderInline, walkBlocks } from "./markdown.mjs";
import { displayLength, stripMarkup } from "./text.mjs";

const MIME = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".bmp": "image/bmp",
};
const SOFT_IMAGE_LIMIT = 2 * 1024 * 1024;
const SOFT_TOTAL_LIMIT = 12 * 1024 * 1024;
/** 公众号正文在电脑上的阅读宽度，排版稿按这个宽度居中预览。 */
const DEFAULT_WIDTH = 677;

export function loadThemes() {
  return readJson(asset("themes.json"), "themes.json");
}

export function resolveTheme(themes, id) {
  const found = themes.themes.find((theme) => theme.id === id);
  if (!found) fail(`排版主题「${id}」不存在，内置主题：${themes.themes.map((theme) => `${theme.id}（${theme.name}）`).join("、")}`);
  return { ...themes.defaults, ...found, font: themes.fonts[found.fontKey || themes.defaults.fontKey] };
}

function safeDecode(path) {
  try {
    return decodeURIComponent(path);
  } catch (error) {
    return path;
  }
}

function isCaption(text) {
  return /^\s{0,3}\*[^*\n]+\*\s*$/u.test(text) || /^\s{0,3}(?:图|注)[：:][^\n]{1,40}\s*$/u.test(text);
}

/**
 * 渲染整篇文章。doc 是 parseMarkdown 的结果。
 * linkMode：plain 只留链接文字，show 文字后加网址，keep 保留可点击链接。
 */
export function formatArticle(doc, { theme, linkMode = "plain", baseDir = ".", keepTitle = false, width = DEFAULT_WIDTH } = {}) {
  if (!["plain", "show", "keep"].includes(linkMode)) fail(`linkMode 只能是 plain、show、keep，收到「${linkMode}」`);
  const warnings = [...(doc.warnings || [])];
  const images = [];
  const links = [];
  let totalBytes = 0;

  const imgStyle = `display:block;max-width:100%;height:auto;margin:0 auto;border-radius:${theme.radius}px;`;
  const loadImage = (src) => {
    if (/^(?:https?:)?\/\//iu.test(src) || /^data:/iu.test(src)) return { ok: true, external: true };
    const clean = safeDecode(src.split(/[?#]/u)[0]);
    const mime = MIME[extname(clean).toLowerCase()];
    if (!mime) return { ok: false, reason: "公众号编辑器不认这种格式，请先转成 PNG 或 JPG" };
    const path = isAbsolute(clean) ? clean : resolve(baseDir, clean);
    if (!existsSync(path) || !statSync(path).isFile()) return { ok: false, reason: "找不到文件" };
    const bytes = readFileSync(path);
    if (bytes.length > SOFT_IMAGE_LIMIT) warnings.push(`图片超过 2 MB，粘贴会变慢：${src}（${(bytes.length / 1048576).toFixed(1)} MB）`);
    return { ok: true, mime, data: bytes.toString("base64"), bytes: bytes.length };
  };
  const imageHtml = (src, alt) => {
    const loaded = loadImage(src);
    images.push({ src, ok: loaded.ok, external: Boolean(loaded.external), bytes: loaded.bytes || 0, reason: loaded.reason || "" });
    if (!loaded.ok) {
      warnings.push(`图片读不到，正文里留了占位文字：${src}（${loaded.reason}）`);
      return `<span style="font-size:14px;color:${theme.muted};">［图片缺失：${escapeHtml(src)}］</span>`;
    }
    if (loaded.external) {
      warnings.push(`网络图片不会嵌进文件，粘贴后请在编辑器里重新插入：${src}`);
      return `<img src="${escapeHtml(src)}" alt="${escapeHtml(alt)}" style="${imgStyle}">`;
    }
    totalBytes += loaded.bytes;
    return `<img src="data:${loaded.mime};base64,${loaded.data}" alt="${escapeHtml(alt)}" style="${imgStyle}">`;
  };

  const handlers = {
    link: (inner, url) => {
      links.push({ text: stripMarkup(inner), url });
      if (linkMode === "keep") return `<a href="${escapeHtml(url)}" style="color:${theme.accent};text-decoration:underline;">${inner}</a>`;
      if (linkMode === "show") return `${inner}<span style="color:${theme.muted};">（${escapeHtml(url)}）</span>`;
      return inner;
    },
    image: imageHtml,
    strong: (inner) => `<strong style="color:${theme.strong};font-weight:bold;">${inner}</strong>`,
    em: (inner) => `<em style="font-style:normal;color:${theme.accent};">${inner}</em>`,
    code: (text) =>
      `<code style="padding:2px 4px;border-radius:3px;background:#F2F3F5;color:#C7254E;font-size:14px;font-family:Consolas,Menlo,'Courier New',monospace;">${escapeHtml(text)}</code>`,
  };
  const inline = (text) => renderInline(text, handlers);
  const spacing = `${theme.paraSpacing}em`;

  const renderPara = (text) => {
    if (isCaption(text)) {
      return `<p style="margin:-0.6em 0 ${spacing};text-align:center;font-size:13px;line-height:1.6;color:${theme.muted};">${escapeHtml(stripMarkup(text).trim())}</p>`;
    }
    return `<p style="margin:0 0 ${spacing};text-align:${theme.align};">${inline(text)}</p>`;
  };

  const renderHeading = (block) => {
    const heading = theme.heading;
    const sub = block.level >= 3;
    const size = sub ? Math.max(16, heading.size - 2) : heading.size;
    const textStyle = `margin:0;font-size:${size}px;font-weight:bold;line-height:1.5;color:${sub ? theme.color : heading.color};`;
    const margin = sub ? "1.6em 0 0.8em" : "2em 0 1em";
    if (sub || heading.style === "plain") return `<section style="margin:${margin};"><p style="${textStyle}">${inline(block.text)}</p></section>`;
    if (heading.style === "left-bar") {
      return `<section style="margin:${margin};padding-left:12px;border-left:4px solid ${theme.accent};"><p style="${textStyle}">${inline(block.text)}</p></section>`;
    }
    if (heading.style === "underline") {
      return `<section style="margin:${margin};"><p style="${textStyle}text-align:left;">${inline(block.text)}</p><p style="margin:6px 0 0;"><span style="display:inline-block;width:32px;height:3px;background:${theme.accent};"></span></p></section>`;
    }
    if (heading.style === "bg") {
      return `<section style="margin:${margin};padding:8px 12px;background:${heading.bg};border-radius:${theme.radius}px;"><p style="${textStyle}">${inline(block.text)}</p></section>`;
    }
    return `<section style="margin:${margin};"><p style="${textStyle}text-align:center;">${inline(block.text)}</p></section>`;
  };

  const renderQuote = (block) => {
    const quote = theme.quote;
    const inner = block.blocks
      .map((child, index, all) => {
        if (child.type !== "para") return renderBlocks([child], 1);
        return `<p style="margin:0 0 ${index < all.length - 1 ? "0.6" : "0"}em;">${renderInline(child.text, { ...handlers, em: (text) => text })}</p>`;
      })
      .join("");
    return `<blockquote style="margin:${spacing} 0;padding:12px 16px;background:${quote.bg};border-left:3px solid ${quote.border};border-radius:0 ${theme.radius}px ${theme.radius}px 0;color:${quote.color};font-size:15px;">${inner}</blockquote>`;
  };

  const renderList = (block, depth) => {
    const rows = block.items.map((item, index) => {
      const marker = block.ordered ? `${block.start + index}.` : depth === 0 ? "•" : "–";
      const [first, ...rest] = item.blocks;
      const lead = first && first.type === "para" ? `<p style="margin:0 0 0.5em;padding-left:1.5em;text-indent:-1.5em;"><span style="color:${theme.accent};font-weight:bold;">${escapeHtml(marker)} </span>${inline(first.text)}</p>` : "";
      const tail = [...(first && first.type !== "para" ? [first] : []), ...rest];
      const nested = tail.length ? `<section style="margin:0 0 0.6em 1.5em;">${renderBlocks(tail, depth + 1)}</section>` : "";
      return lead + nested;
    });
    return `<section style="margin:0 0 ${spacing};">${rows.join("")}</section>`;
  };

  const renderCode = (block) =>
    `<section style="margin:${spacing} 0;padding:12px 14px;background:#F6F7F9;border-radius:${theme.radius}px;font-size:14px;line-height:1.6;color:#333333;"><pre style="margin:0;white-space:pre-wrap;word-break:break-all;font-family:Consolas,Menlo,'Courier New',monospace;"><code>${escapeHtml(block.code)}</code></pre></section>`;

  const renderTable = (block) => {
    const row = (cells, head) =>
      `<p style="margin:0 0 0.5em;font-size:15px;${head ? `font-weight:bold;color:${theme.heading.color};` : ""}">${cells
        .map((item) => inline(item))
        .join(`<span style="color:${theme.muted};"> ｜ </span>`)}</p>`;
    return `<section style="margin:0 0 ${spacing};">${row(block.header, true)}${block.rows.map((cells) => row(cells, false)).join("")}</section>`;
  };

  function renderBlocks(blocks, depth) {
    return blocks
      .map((block) => {
        switch (block.type) {
          case "para":
            return renderPara(block.text);
          case "heading":
            return renderHeading(block);
          case "quote":
            return renderQuote(block);
          case "list":
            return renderList(block, depth);
          case "code":
            return renderCode(block);
          case "hr":
            return `<p style="margin:${Math.round(theme.paraSpacing * 1.2)}em 0;text-align:center;color:#C8C8C8;letter-spacing:8px;">· · · · ·</p>`;
          case "image":
            return `<section style="margin:${spacing} 0;text-align:center;font-size:0;">${imageHtml(block.src, block.alt)}</section>`;
          case "table":
            return renderTable(block);
          default:
            return "";
        }
      })
      .join("\n");
  }

  const first = doc.blocks[0];
  const hasTitleHeading = Boolean(first && first.type === "heading" && first.level === 1);
  const title = stripMarkup(hasTitleHeading ? first.text : doc.meta.title || "").trim();
  const body = hasTitleHeading && !keepTitle ? doc.blocks.slice(1) : doc.blocks;
  const content = renderBlocks(body, 0);
  if (totalBytes > SOFT_TOTAL_LIMIT) warnings.push(`图片总量 ${(totalBytes / 1048576).toFixed(1)} MB，超过 12 MB，建议压缩后再粘贴`);

  let words = 0;
  walkBlocks(body, (block) => {
    if (block.type === "para" || block.type === "heading") words += displayLength(stripMarkup(block.text));
  });
  const base = `font-size:${theme.size}px;color:${theme.color};line-height:${theme.lineHeight};letter-spacing:${theme.letterSpacing}px;font-family:${theme.font};`;
  const html = [
    "<!doctype html>",
    '<html lang="zh-CN"><head><meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>${escapeHtml(title || "未命名文章")}</title>`,
    "</head>",
    '<body style="margin:0;padding:24px 0 40px;background:#FFFFFF;">',
    `<section style="max-width:${width}px;margin:0 auto;padding:0 8px;${base}">`,
    content,
    "</section>",
    "</body></html>",
    "",
  ].join("\n");
  return {
    html,
    title,
    warnings,
    images,
    links,
    stats: { words, images: images.length, embedded: images.filter((image) => image.ok && !image.external).length, links: links.length, bytes: totalBytes },
  };
}
