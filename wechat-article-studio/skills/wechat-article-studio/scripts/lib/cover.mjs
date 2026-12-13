// 封面：把 cover.json 渲染成头条封面（900×383）或方图（900×900）的 PNG，并报告溢出、安全区和字号缩放。
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { dirname, extname, isAbsolute, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { asset, fail, readJson, readText, writeText } from "./cli.mjs";
import { findBrowser, pngSize, screenshot } from "./browser.mjs";
import { escapeHtml } from "./markdown.mjs";
import { round } from "./text.mjs";

const MIME = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".bmp": "image/bmp",
};
const IDS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
/** 安全区内文字离边界的留白。 */
const SAFE_PAD = 24;
/** 字号缩到设计字号的这个比例以下就提示删字。 */
const SHRINK_LIMIT = 0.85;
const FOCUS = { center: "50% 50%", top: "50% 20%", bottom: "50% 80%", left: "25% 50%", right: "75% 50%" };

export function loadCoverLib() {
  return readJson(asset("covers.json"), "covers.json");
}

// ---------------------------------------------------------------- 颜色

export function hexToRgb(hex) {
  const value = String(hex || "").trim().replace(/^#/u, "");
  if (!/^(?:[0-9a-f]{3}|[0-9a-f]{6})$/iu.test(value)) return null;
  const full = value.length === 3
    ? value
        .split("")
        .map((ch) => ch + ch)
        .join("")
    : value;
  const num = parseInt(full, 16);
  return [(num >> 16) & 255, (num >> 8) & 255, num & 255];
}

function needRgb(hex, where) {
  const rgb = hexToRgb(hex);
  if (!rgb) fail(`${where}的颜色「${hex}」不是 #RRGGBB 的写法`);
  return rgb;
}

export function withAlpha(hex, alpha, where = "") {
  const [r, g, b] = needRgb(hex, where);
  return `rgba(${r},${g},${b},${alpha})`;
}

function luminance(hex, where) {
  const channel = (value) => {
    const scaled = value / 255;
    return scaled <= 0.03928 ? scaled / 12.92 : ((scaled + 0.055) / 1.055) ** 2.4;
  };
  const [r, g, b] = needRgb(hex, where);
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

/** WCAG 对比度：正文要 4.5 以上，大字要 3 以上。 */
export function contrastRatio(a, b, where = "") {
  const la = luminance(a, where);
  const lb = luminance(b, where);
  return round((Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05), 2);
}

// ---------------------------------------------------------------- 风格

function mergeStyle(base, override) {
  const out = { ...base };
  for (const [key, value] of Object.entries(override || {})) {
    if (value && typeof value === "object" && !Array.isArray(value) && out[key] && typeof out[key] === "object") {
      out[key] = { ...out[key], ...value };
    } else {
      out[key] = value;
    }
  }
  return out;
}

/** 风格：写内置 id，或 { base: "warm", bg: "#…" } 这样的覆盖写法。 */
export function resolveStyle(lib, spec) {
  const byId = new Map(lib.styles.map((style) => [style.id, style]));
  let baseId = "ink";
  let override = {};
  if (typeof spec === "string" && spec.trim()) baseId = spec.trim();
  else if (spec && typeof spec === "object") {
    baseId = spec.base || baseId;
    override = Object.fromEntries(Object.entries(spec).filter(([key]) => key !== "base"));
  }
  const base = byId.get(baseId);
  if (!base) fail(`封面风格「${baseId}」不存在，内置风格：${lib.styles.map((style) => `${style.id}（${style.name}）`).join("、")}`);
  const merged = mergeStyle({ ...lib.defaults, ...base }, override);
  if (!lib.fonts[merged.font]) fail(`字体「${merged.font}」不存在，可选：${Object.keys(lib.fonts).join("、")}`);
  if (merged.deco && !lib.decos.includes(merged.deco)) fail(`装饰「${merged.deco}」不存在，可选：${lib.decos.join("、")}`);
  return { ...merged, id: base.id, name: base.name, fontFamily: lib.fonts[merged.font] };
}

// ---------------------------------------------------------------- 版式

function textOf(value) {
  return value === undefined || value === null ? "" : String(value);
}

function normalizeRatio(value) {
  const text = String(value === undefined || value === null ? "2.35" : value).trim().toLowerCase();
  if (["1", "1.0", "1:1", "square"].includes(text)) return "1";
  if (["2.35", "2.35:1", "wide"].includes(text)) return "2.35";
  return text;
}

function viewFor(canvas, ratioKey, safe) {
  const { width, height } = canvas;
  return { width, height, square: height >= width, safe: Boolean(safe), safeSize: Math.min(width, height), pad: SAFE_PAD, ratioKey };
}

/** 每种版式的设计字号（画布宽 900）。安全区里一行放 5—6 个字最合适，所以基数比通栏小。 */
function titleSize(layout, view) {
  if (layout === "photo-bar") return view.square ? 84 : 64;
  if (layout === "split") return view.square ? 84 : 60;
  if (layout === "quote") return view.square ? 64 : 44;
  if (layout === "note") return view.square ? 72 : 56;
  if (view.square) return 100;
  return view.safe ? 56 : 84;
}

/** 标题文字：**词** 高亮，或用 mark 指定要高亮的词；\n 换行。 */
export function renderTitle(text, mark) {
  const parts = textOf(text).split("**");
  const html = parts
    .map((part, index) => {
      const body = escapeHtml(part);
      if (index % 2) return `<span class="mark">${body}</span>`;
      if (!mark) return body;
      const target = escapeHtml(mark);
      const at = body.indexOf(target);
      return at < 0 ? body : `${body.slice(0, at)}<span class="mark">${target}</span>${body.slice(at + target.length)}`;
    })
    .join("");
  return html.replace(/\n/gu, "<br>");
}

function lines(text) {
  return escapeHtml(textOf(text)).replace(/\n/gu, "<br>");
}

function kickerHtml(text, style) {
  return textOf(text).trim() ? `<div class="kicker" data-check${style ? ` style="${style}"` : ""}>${escapeHtml(textOf(text).trim())}</div>` : "";
}

function brandHtml(text, { align = "left", color = "" } = {}) {
  const parts = [];
  if (align === "right") parts.push("text-align:right;");
  if (color) parts.push(`color:${color};`);
  return textOf(text).trim() ? `<div class="brand"${parts.length ? ` style="${parts.join("")}"` : ""}>${escapeHtml(textOf(text).trim())}</div>` : "";
}

function decoHtml(deco) {
  return deco && deco !== "none" ? `<div class="deco deco-${deco}"></div>` : "";
}

/** 需要自适应字号的文字块。显式换行数写进 data-lines：带手动换行时每一行都不许再折行。 */
function fitBlock({ cls, name, text, size, maxLines, min, safe, style = "", source = "" }) {
  const explicit = textOf(source).split("\n").length;
  const attrs = ` data-fit data-name="${name}" data-size="${size}" data-max-lines="${maxLines}" data-min="${min}"${explicit > 1 ? ` data-lines="${explicit}"` : ""}${safe ? ' data-safe="1"' : ""}`;
  return `<div class="${cls}"${attrs} style="font-size:${size}px;${style}">${text}</div>`;
}

/** 照片层。照片用不了时留一块浅色底并叠一层装饰，免得文字直接压在底色上。 */
function photoHtml(photo, focus, boxStyle, deco) {
  if (photo && photo.ok) {
    return `<div class="photo-box" style="${boxStyle}"><img class="photo" src="${photo.url}" style="object-position:${FOCUS[focus] || FOCUS.center};"></div>`;
  }
  return `<div class="photo-box" style="${boxStyle}"></div>` + decoHtml(deco && deco !== "none" ? deco : "glow");
}

function subBlock(cover, { maxLines = 2, style = "" } = {}) {
  if (!textOf(cover.sub).trim()) return "";
  return fitBlock({ cls: "sub", name: "sub", text: lines(cover.sub), source: cover.sub, size: 24, maxLines, min: 0.7, safe: false, style });
}

function titleBlock(cover, view, layout, { maxLines = 3, style = "", safe } = {}) {
  return fitBlock({
    cls: "title",
    name: "title",
    text: renderTitle(cover.title, cover.mark),
    source: cover.title,
    size: titleSize(layout, view),
    maxLines,
    min: 0.6,
    safe: safe === undefined ? view.safe : safe,
    style,
  });
}

function layoutBigText(cover, ctx) {
  const { view, deco } = ctx;
  const width = view.safe ? view.safeSize : view.width - 112;
  const align = cover.align || ctx.style.align || "left";
  const stack = align === "center" ? "align-items:center;text-align:center;" : "align-items:flex-start;text-align:left;";
  return [
    decoHtml(deco),
    `<div class="col" data-col style="width:${width}px;margin:0 auto;padding-left:${view.pad}px;padding-right:${view.pad}px;${stack}">`,
    kickerHtml(cover.kicker),
    titleBlock(cover, view, "big-text", { maxLines: 3 }),
    subBlock(cover),
    "</div>",
    brandHtml(ctx.brand, { align: cover.brandAlign }),
  ].join("");
}

function layoutPhotoBar(cover, ctx) {
  const { style, view, deco, photo } = ctx;
  if (cover.mode === "overlay") {
    const photoLayer = `${photoHtml(photo, cover.focus, "height:100%;", deco)}<div class="shade"></div>`;
    return [
      photoLayer,
      '<div class="col overlay" data-col style="padding-left:36px;padding-right:36px;">',
      kickerHtml(cover.kicker),
      titleBlock(cover, view, "photo-bar", { maxLines: 2, safe: false, style: "color:#FFFFFF;" }),
      subBlock(cover, { style: "color:#FFFFFF;" }),
      "</div>",
      brandHtml(ctx.brand, { align: cover.brandAlign, color: "#FFFFFF" }),
    ].join("");
  }
  // 宽图的色条高一些：放得下引导语加一行标题，或两行标题；再想加副标题就得靠缩字号。
  // 色条的底色和文字色来自 #shot 上的 --bar / --bar-text，见 buildCoverHtml。
  const barHeight = cover.barHeight || (view.square ? 0.42 : 0.5);
  const photoLayer = photoHtml(photo, cover.focus, `height:${Math.round((1 - barHeight) * 100)}%;`, deco);
  const bar = [
    `<div class="bar" data-col style="height:${Math.round(barHeight * 100)}%;">`,
    kickerHtml(cover.kicker),
    titleBlock(cover, view, "photo-bar", { maxLines: 2, safe: false }),
    subBlock(cover, { maxLines: 1 }),
    "</div>",
  ].join("");
  return [photoLayer, bar, brandHtml(ctx.brand, { align: cover.brandAlign })].join("");
}

function layoutSplit(cover, ctx) {
  const { style, view, deco, photo } = ctx;
  const content = [
    kickerHtml(cover.kicker),
    titleBlock(cover, view, "split", { maxLines: 3, safe: false }),
    subBlock(cover, { maxLines: view.square ? 2 : 1 }),
  ].join("");
  if (view.square) {
    return [
      photoHtml(photo, cover.focus, "height:46%;", deco),
      `<div class="bar" data-col style="top:46%;bottom:auto;height:54%;padding:18px 60px 46px;--bar:${style.bg};--bar-text:${style.fg};">${content}</div>`,
      brandHtml(ctx.brand, { align: cover.brandAlign }),
    ].join("");
  }
  return [
    photoHtml(photo, cover.focus, "top:0;bottom:0;right:auto;width:42%;height:100%;", deco),
    `<div class="col" data-col style="position:absolute;left:42%;top:0;right:0;width:auto;height:100%;margin:0;padding:24px 30px 46px;">${content}</div>`,
    brandHtml(ctx.brand, { align: "right" }),
  ].join("");
}

function layoutDialogue(cover, ctx) {
  const { view } = ctx;
  const width = view.square ? view.width - 160 : view.safe ? view.safeSize : Math.min(view.width - 120, 640);
  const bubbles = (Array.isArray(cover.bubbles) ? cover.bubbles : [])
    .slice(0, 4)
    .map((bubble, index) => {
      const side = (bubble && bubble.side) || (index % 2 ? "right" : "left");
      const name = (bubble && bubble.name) || (side === "right" ? cover.me || "我" : cover.you || "TA");
      return `<div class="msg ${side === "right" ? "right" : "left"}" data-check><div class="avatar">${escapeHtml(name.slice(0, 1))}</div><div class="bubble">${lines(bubble && bubble.text)}</div></div>`;
    })
    .join("");
  return [`<div class="chat" style="width:${width}px;font-size:${view.square ? 32 : 24}px;">${bubbles}</div>`, brandHtml(ctx.brand, { align: "right" })].join("");
}

function layoutQuote(cover, ctx) {
  const { view } = ctx;
  const width = view.safe ? view.safeSize : view.width - 180;
  return [
    decoHtml("glow"),
    `<div class="qmark" style="left:${view.safe ? "6%" : "1%"};" aria-hidden="true">“</div>`,
    `<div class="col" data-col style="width:${width}px;margin:0 auto;padding-left:${view.pad}px;padding-right:${view.pad}px;align-items:center;text-align:center;">`,
    fitBlock({ cls: "title", name: "title", text: renderTitle(cover.text, cover.mark), source: cover.text, size: titleSize("quote", view), maxLines: 4, min: 0.6, safe: true }),
    textOf(cover.by).trim() ? `<div class="by" data-check>${escapeHtml(textOf(cover.by).trim())}</div>` : "",
    "</div>",
    brandHtml(ctx.brand, { align: "right" }),
  ].join("");
}

function layoutNote(cover, ctx) {
  const { view } = ctx;
  const width = view.square ? 620 : view.safe ? view.safeSize : 560;
  return [
    decoHtml("dots"),
    `<div class="paper" data-col data-check style="width:${width}px;">`,
    kickerHtml(cover.kicker),
    titleBlock(cover, view, "note", { maxLines: 3, safe: false }),
    subBlock(cover, { style: "color:#6B6257;" }),
    "</div>",
    brandHtml(ctx.brand, { align: "right" }),
  ].join("");
}

function layoutBlank(cover) {
  return `<div data-check style="position:absolute;inset:0;z-index:2;">${textOf(cover.html)}</div>`;
}

const LAYOUT_BUILDERS = {
  "big-text": layoutBigText,
  "photo-bar": layoutPhotoBar,
  split: layoutSplit,
  dialogue: layoutDialogue,
  quote: layoutQuote,
  note: layoutNote,
  blank: layoutBlank,
};

function requireFields(cover, layout, where) {
  const missing = [];
  if (["big-text", "photo-bar", "split", "note"].includes(layout) && !textOf(cover.title).trim()) missing.push("title");
  if (layout === "quote" && !textOf(cover.text).trim()) missing.push("text");
  if (layout === "dialogue" && !(Array.isArray(cover.bubbles) && cover.bubbles.length)) missing.push("bubbles");
  if (layout === "blank" && !textOf(cover.html).trim()) missing.push("html");
  if (missing.length) fail(`${where}（${layout}）缺少必填字段：${missing.join("、")}`);
}

function loadPhoto(src, baseDir) {
  if (!src) return null;
  if (/^data:/iu.test(src)) return { ok: true, url: src };
  if (/^https?:/iu.test(src)) return { ok: false, reason: "网络图片请先下载到本地再用" };
  const path = isAbsolute(src) ? src : resolve(baseDir, src);
  if (!existsSync(path)) return { ok: false, reason: "找不到文件" };
  if (!MIME[extname(path).toLowerCase()]) return { ok: false, reason: "只支持 PNG、JPG、WEBP、GIF" };
  return { ok: true, url: pathToFileURL(path).href };
}

/** 整理一个封面的配置：校验字段、解析风格和画布、准备照片。 */
export function prepareCover(cover, index, { spec, lib, baseDir, ratioOverride }) {
  const where = `第 ${index + 1} 个封面`;
  if (!cover || typeof cover !== "object") return fail(`${where}不是对象`);
  const defaults = (!Array.isArray(spec) && spec.defaults) || {};
  const layout = cover.layout || defaults.layout || "big-text";
  const layoutInfo = lib.layouts.find((item) => item.id === layout);
  if (!layoutInfo) {
    return fail(`${where}的版式「${layout}」不存在，可用版式：${lib.layouts.map((item) => `${item.id}（${item.name}）`).join("、")}`);
  }
  const id = String(cover.id || defaults.id || IDS[index] || `C${index + 1}`).trim();
  if (!/^[A-Za-z0-9_-]{1,12}$/u.test(id)) return fail(`${where}的 id 只能用字母、数字、连字符和下划线，收到「${id}」`);
  requireFields(cover, layout, where);
  const ratioKey = normalizeRatio(cover.ratio ?? ratioOverride ?? defaults.ratio);
  const canvas = lib.canvas[ratioKey];
  if (!canvas) return fail(`${where}的画幅「${ratioKey}」不存在，可用画幅：${Object.keys(lib.canvas).join("、")}（2.35 头条封面，1 方图）`);
  const safe = Boolean(cover.safe ?? defaults.safe ?? layoutInfo.safe);
  const style = resolveStyle(lib, cover.style ?? defaults.style);
  const deco = cover.deco ?? defaults.deco ?? style.deco;
  const photo = loadPhoto(cover.photo, baseDir);
  const meta = (!Array.isArray(spec) && spec.meta) || {};
  const brand = cover.brand ?? defaults.brand ?? meta.brand ?? spec.brand;
  const notes = [];
  if (photo && !photo.ok) notes.push(`照片用不了（${photo.reason}），已用风格底色加装饰顶替：${cover.photo}`);
  return {
    id,
    layout,
    layoutName: layoutInfo.name,
    ratioKey,
    style,
    view: viewFor(canvas, ratioKey, safe),
    deco,
    photo,
    brand: textOf(brand).trim(),
    brandAlign: cover.brandAlign || "left",
    cover,
    notes,
  };
}

/** 生成一个封面的完整 HTML。 */
export function buildCoverHtml(prepared, assets) {
  const { style, view, cover } = prepared;
  const vars = [
    `--font:${style.fontFamily}`,
    `--bg:${style.bg}`,
    `--fg:${style.fg}`,
    `--accent:${style.accent}`,
    `--muted:${style.muted}`,
    `--fg-a:${withAlpha(style.fg, 0.45)}`,
    `--accent-a:${withAlpha(style.accent, 0.4)}`,
    `--paper:#FFFFFF`,
    `--bar:${cover.bar || style.accent}`,
    `--bar-text:${cover.barText || style.bg}`,
  ].join(";");
  const shotStyle = `width:${view.width}px;height:${view.height}px;background:${style.bg};${vars}`;
  const inner = LAYOUT_BUILDERS[prepared.layout](cover, prepared);
  return [
    "<!doctype html>",
    '<html lang="zh-CN"><head><meta charset="utf-8">',
    `<title>cover-${prepared.id}</title>`,
    `<style>${assets.css}</style>`,
    "</head><body>",
    `<div id="shot" style="${shotStyle}">`,
    inner,
    "</div>",
    `<script>${assets.js}</script>`,
    "</body></html>",
    "",
  ].join("\n");
}

function previewHtml(entries, title) {
  const figures = entries
    .filter((entry) => !entry.error)
    .map((entry) => {
      const square = entry.ratio === "1";
      return `<figure class="${square ? "square" : ""}"><div class="wrap"><img src="${escapeHtml(entry.file)}" alt=""><div class="safe"></div></div><figcaption>${escapeHtml(`${entry.id} · ${entry.layoutName} · ${entry.styleName} · ${entry.width}×${entry.height}`)}</figcaption></figure>`;
    })
    .join("");
  return [
    "<!doctype html>",
    '<html lang="zh-CN"><head><meta charset="utf-8"><title>封面预览</title><style>',
    "body{margin:0;padding:28px;background:#F2F3F5;color:#222;font:14px/1.6 system-ui,'PingFang SC','Microsoft YaHei',sans-serif}",
    "h1{font-size:18px;margin:0 0 14px}label{display:inline-block;margin:0 0 18px;cursor:pointer}",
    ".grid{display:flex;flex-wrap:wrap;gap:26px}figure{margin:0;width:430px}",
    ".wrap{position:relative;box-shadow:0 6px 18px rgba(0,0,0,.14);border-radius:4px;overflow:hidden}img{display:block;width:100%}",
    ".safe{display:none;position:absolute;top:0;height:100%;left:50%;transform:translateX(-50%);aspect-ratio:1/1;border:2px dashed #FF3B30;background:repeating-linear-gradient(45deg,rgba(255,59,48,.08) 0 8px,transparent 8px 16px)}",
    "body.show .safe{display:block}figure.square .safe{display:none!important}",
    "figcaption{margin-top:8px;color:#555}",
    "</style></head><body class=\"show\">",
    `<h1>${escapeHtml(title)}</h1>`,
    '<label><input type="checkbox" id="safe" checked> 显示 1:1 安全区（虚线框；文字落在框里，裁成方图时才不会被切掉）</label>',
    `<div class="grid">${figures}</div>`,
    "<script>document.getElementById('safe').addEventListener('change',function(e){document.body.classList.toggle('show',e.target.checked);});</script>",
    "</body></html>",
    "",
  ].join("\n");
}

/** 渲染 cover.json 里的全部或部分封面。 */
export function buildCovers({ specPath, outDir, only, ratio, scale, browserPath, keepBuild }) {
  const lib = loadCoverLib();
  const assets = { css: readText(asset("cover.css")), js: readText(asset("fit.js")) };
  const spec = readJson(specPath, "封面配置");
  const list = Array.isArray(spec) ? spec : spec.covers;
  if (!Array.isArray(list) || !list.length) return fail("封面配置里要有 covers 数组，每项一个封面");
  const base = dirname(resolve(specPath));
  const out = resolve(outDir || base);
  const buildDir = join(out, "_build");
  const browser = findBrowser(browserPath);
  const wanted = only ? new Set(only.split(/[,，\s]+/u).filter(Boolean).map((item) => item.toUpperCase())) : null;
  mkdirSync(buildDir, { recursive: true });

  const entries = [];
  const warnings = [];
  const failed = [];
  const contrastChecked = new Set();
  list.forEach((cover, index) => {
    const prepared = prepareCover(cover, index, { spec, lib, baseDir: base, ratioOverride: ratio });
    if (wanted && !wanted.has(prepared.id.toUpperCase())) return;
    const { view, style } = prepared;
    const file = `${prepared.id}-${prepared.layout}${view.ratioKey === "1" ? "-square" : ""}.png`;
    const entry = {
      id: prepared.id,
      layout: prepared.layout,
      layoutName: prepared.layoutName,
      style: style.id,
      styleName: style.name,
      safeZone: view.safe,
      file,
      ratio: view.ratioKey,
      width: view.width * scale,
      height: view.height * scale,
      k: null,
      lines: null,
      overflow: null,
      safe: view.safe ? null : "n/a",
      broken: [],
      notes: prepared.notes,
    };
    if (!contrastChecked.has(style.id + style.bg)) {
      contrastChecked.add(style.id + style.bg);
      const text = contrastRatio(style.fg, style.bg, "封面风格");
      const accent = contrastRatio(style.accent, style.bg, "封面风格");
      if (text < 4.5) warnings.push(`风格「${style.name}」的文字和底色对比度只有 ${text}，正文要 4.5 以上`);
      if (accent < 3) warnings.push(`风格「${style.name}」的强调色和底色对比度只有 ${accent}，高亮词要 3 以上`);
    }
    const htmlPath = join(buildDir, `${prepared.id}.html`);
    const pngPath = join(out, file);
    if (existsSync(pngPath)) rmSync(pngPath);
    writeText(htmlPath, buildCoverHtml(prepared, assets));
    const shot = screenshot({ browser, htmlPath, pngPath, width: view.width, height: view.height, scale });
    if (shot.error || !existsSync(pngPath)) {
      failed.push(prepared.id);
      entry.error = shot.error || "没有生成图片";
    } else {
      const size = pngSize(pngPath);
      if (!size || size.width !== entry.width || size.height !== entry.height) {
        warnings.push(`封面 ${prepared.id} 的成图尺寸是 ${size ? `${size.width}×${size.height}` : "读不出来"}，预期 ${entry.width}×${entry.height}`);
      }
      Object.assign(entry, {
        k: shot.fit.k,
        lines: shot.fit.lines,
        overflow: shot.fit.overflow,
        safe: view.safe ? shot.fit.safe : null,
        broken: shot.fit.broken,
      });
      if (shot.fit.overflow) warnings.push(`封面 ${prepared.id} 有内容超出画面（${shot.fit.outside.join("、") || "见成图"}），删减文字或换版式`);
      if (view.safe && shot.fit.safe === false) warnings.push(`封面 ${prepared.id} 的主标题超出了中心安全区，裁成方图时会被切掉：缩短标题或去掉副标题`);
      if (shot.fit.k < SHRINK_LIMIT) {
        const hint =
          prepared.layout === "photo-bar"
            ? "色条里同时放引导语、副标题会把标题压小：去掉引导语或副标题，或把标题压到一行"
            : view.safe
              ? "安全区里每行放 4—6 个字最合适：把标题拆成更短的行，或删到 15 字以内"
              : "标题太长：删到 15 字以内，或手动换行";
        warnings.push(`封面 ${prepared.id} 的字号缩到了设计字号的 ${Math.round(shot.fit.k * 100)}%。${hint}`);
      }
      if (shot.fit.broken.length) warnings.push(`封面 ${prepared.id} 有图片加载失败：${shot.fit.broken.join("、")}`);
    }
    entries.push(entry);
  });
  if (!entries.length) return fail(only ? `--only ${only} 没有对应任何封面，可用 id：${list.map((cover, index) => (cover && cover.id) || IDS[index]).join("、")}` : "没有可渲染的封面");
  if (!keepBuild && !failed.length) rmSync(buildDir, { recursive: true, force: true });

  const title = (!Array.isArray(spec) && spec.meta && spec.meta.title) || (!Array.isArray(spec) && spec.title) || "封面预览";
  writeText(join(out, "preview.html"), previewHtml(entries, title));
  return {
    ok: !failed.length,
    out,
    browser,
    preview: "preview.html",
    covers: entries,
    warnings,
    failed,
  };
}

/** 列出内置的画幅、版式、风格和装饰。 */
export function listCovers() {
  const lib = loadCoverLib();
  return {
    canvas: Object.entries(lib.canvas).map(([ratio, item]) => ({ ratio, ...item })),
    safeZone: lib.safeZone.note,
    layouts: lib.layouts.map(({ id, name, safe, note, fields }) => ({ id, name, safe, note, fields })),
    styles: lib.styles.map(({ id, name, bg, fg, accent, note }) => ({ id, name, bg, fg, accent, contrast: contrastRatio(fg, bg), note })),
    decos: lib.decos,
    defaults: lib.defaults,
  };
}
