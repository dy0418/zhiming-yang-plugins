// 课件生成：slides.json → 16:9 的 .pptx，每页带讲稿。写法见 ../../references/slides-guide.md。
// 这里的职责是"排得下、看得清"：每页先按学段基准字号量一遍，放不下就整页等比缩小（不低于学段下限），
// 仍然放不下就提示拆页。内容的取舍不在这里做。
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve, isAbsolute } from "node:path";
import { parseInline, plain, textHeight, countLines, linesHeight, emWidth, fitSize, sizeLadder, LINE } from "./text.mjs";
import { imageSize, unzip, zip } from "./deps.mjs";
import { BASE_PT, DPI } from "./formula.mjs";

export const W = 13.333, H = 7.5, M = 0.7, CW = W - 2 * M;
const KICKER_Y = 0.42, TITLE_Y = 0.76, MIN_TOP = 1.82, BOTTOM = 6.58, BAR_Y = 6.84, FOOT_Y = 6.98, GAP = 0.3;
const SCALE_STEPS = 7; // 整页缩放最多缩到 70%

export const STAGES = {
  小学: { title: 40, body: 28, min: 22, maxChars: 110 },
  初中: { title: 36, body: 24, min: 18, maxChars: 170 },
  高中: { title: 36, body: 22, min: 16, maxChars: 210 },
};
const LOW_GRADE = { title: 44, body: 32, min: 24, maxChars: 90 }; // 小学 1—2 年级

const THEMES = {
  blue: { accent: "1F5FBF", soft: "E8F0FB", pale: "F3F6FB", ink: "1B2430", muted: "5F6B7A", line: "D3DBE6", bg: "FFFFFF", cover: "14264D" },
  warm: { accent: "D9772B", soft: "FDEFE1", pale: "FBF6EF", ink: "2B2118", muted: "6E5D52", line: "E8DACB", bg: "FFFFFF", cover: "4A2C17" },
  green: { accent: "2E8B57", soft: "E6F4EC", pale: "F3F9F5", ink: "1C2A22", muted: "5C6E63", line: "D0E2D7", bg: "FFFFFF", cover: "15372A" },
  violet: { accent: "6A4CC4", soft: "F0EBFB", pale: "F7F5FC", ink: "211D33", muted: "655D7D", line: "DDD6EE", bg: "FFFFFF", cover: "2B2158" },
  teal: { accent: "0F766E", soft: "E2F2F0", pale: "F2F8F7", ink: "15262B", muted: "5A6D72", line: "CDE0DD", bg: "FFFFFF", cover: "0E2A2E" },
  crimson: { accent: "B23A48", soft: "FBEAED", pale: "FCF7F7", ink: "2B1A1D", muted: "74595D", line: "ECD6D9", bg: "FFFFFF", cover: "5A1A23" },
};
const DEFAULT_THEME = { 小学: "warm", 初中: "blue", 高中: "teal" };

export const BLOCK_TYPES = ["bullets", "text", "table", "formula", "compare", "flow", "steps", "cards", "diagram", "image", "passage", "mindmap", "question", "example"];
export const DIAGRAM_KINDS = ["line", "arrow", "polyline", "rect", "box", "circle", "ellipse", "triangle", "text", "formula", "numberline", "axis", "pie", "arc"];

const str = (v) => (v == null ? "" : String(v).trim());
const listOf = (v) => (Array.isArray(v) ? v : v == null || v === "" ? [] : [v]);
const sum = (a) => a.reduce((x, y) => x + y, 0);
const cellText = (c) => (typeof c === "string" ? c : c && typeof c === "object" ? str(c.text ?? c.v ?? "") : c == null ? "" : String(c));
const mix = (a, b, t) => {
  const rgb = (hex) => [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16));
  const pa = rgb(a), pb = rgb(b);
  return pa.map((v, i) => Math.round(v + (pb[i] - v) * t).toString(16).padStart(2, "0")).join("").toUpperCase();
};

export function stageSizes(meta = {}) {
  const stage = ["小学", "初中", "高中"].find((s) => str(meta.stage).includes(s)) || "初中";
  const sizes = stage === "小学" && /^[一二12]\s*年级|^[低初]/.test(str(meta.grade)) ? LOW_GRADE : STAGES[stage];
  return { stage, ...sizes };
}

function themeOf(spec, stage) {
  const custom = spec && typeof spec === "object" ? spec : {};
  const name = typeof spec === "string" && THEMES[spec] ? spec : DEFAULT_THEME[stage];
  const overrides = Object.fromEntries(Object.entries(custom).filter(([, v]) => typeof v === "string" && /^[0-9a-f]{6}$/i.test(v)));
  const theme = { ...THEMES[name], ...overrides, name };
  theme.onCover = "F4F7FB";
  theme.onCoverMuted = mix(theme.cover, "FFFFFF", 0.72);
  theme.coverAccent = mix(theme.accent, "FFFFFF", 0.5);
  return theme;
}

// 一页拆成几个画面：提问块出"提问页 + 答案页"，带 reveal 的例题块出"题目页 + 解答页"
export function expandPages(spec) {
  const pages = [];
  listOf(spec?.slides).forEach((slide) => {
    const single = listOf(slide?.blocks).find((b) => b?.type === "question" || b?.type === "example");
    if (single?.type === "question") pages.push({ slide, block: single, part: "ask" }, { slide, block: single, part: "answer" });
    else if (single?.type === "example" && single.reveal) pages.push({ slide, block: single, part: "try" }, { slide, block: single, part: "solve" });
    else pages.push({ slide, block: single ?? null, part: single ? "full" : "flow" });
  });
  return pages;
}

const eachBlock = (spec, fn) => listOf(spec?.slides).forEach((slide) => listOf(slide?.blocks).forEach((b) => fn(b, slide)));
// 整份课件里需要渲染成图片的公式：formula 块的每一行，加上示意图里的公式标签
export const collectFormulas = (spec) => {
  const out = [];
  const take = (l) => out.push(typeof l === "string" ? l : str(l?.latex));
  eachBlock(spec, (b) => {
    if (b?.type === "formula") listOf(b.lines ?? b.latex).forEach(take);
    if (b?.type === "diagram") listOf(b.elements).forEach((el) => { if (el?.kind === "formula") take(str(el?.latex)); });
  });
  return out;
};

function makeContext(o) {
  const ctx = { ...o, shapes: o.pres.shapes, scale: 1, page: 0, avail: 4.6 };
  // 取一个字号：spec 是正文基准的倍数（1 = 正文，1.3 = 放大，0.86 = 略小），或 large / small / tiny。
  // 再乘以整页缩放比例，不低于学段下限。要指定绝对磅数的地方不要用这个函数。
  ctx.size = (spec = 1) => {
    const mult = typeof spec === "number" ? spec : { large: 1.15, small: 0.82, tiny: 0.68 }[spec] ?? 1;
    return Math.max(spec === "tiny" ? 12 : ctx.sizes.min, Math.round(ctx.sizes.body * mult * ctx.scale));
  };
  ctx.derive = (size, ratio) => Math.max(12, Math.round(size * ratio)); // 从已缩放的字号派生
  ctx.runs = (text) => parseInline(text, ctx.warn);
  return ctx;
}
const runsOf = (ctx, text) => ctx.runs(text);

// ---------- 基础绘图 ----------
// 画一段文字并返回占的高度。行距取精确值，和 text.mjs 的估算一致，所以这里算出的高度就是实际高度。
// wrap 为假时文字不折行（示意图上的短标签用），这时高度按调用方给的 h 算。
function drawText(s, ctx, runs, o) {
  if (!runs.length) return 0;
  const size = o.size;
  const h = o.h ?? textHeight(runs, o.w, size);
  const items = runs.map((r) => (r.br ? { text: "", options: { breakLine: true } } : { text: r.text, options: { bold: r.bold || undefined, color: r.mark ? ctx.theme.accent : undefined, baseline: r.sup ? 600 : r.sub ? -500 : undefined } }));
  s.addText(items, { x: o.x, y: o.y, w: o.w, h, fontFace: ctx.font, fontSize: size, color: o.color ?? ctx.theme.ink, bold: !!o.bold, align: o.align ?? "left", valign: o.valign ?? "top", margin: 0, lineSpacing: o.spacing ?? size * LINE, lang: "zh-CN", wrap: o.wrap ?? true, isTextBox: true });
  return h;
}
const box = (s, ctx, o) => s.addShape(o.radius ? ctx.shapes.ROUNDED_RECTANGLE : ctx.shapes.RECTANGLE, { x: o.x, y: o.y, w: o.w, h: o.h, rectRadius: o.radius, fill: o.fill ? { color: o.fill } : undefined, line: o.line ? { color: o.line, width: o.width ?? 1 } : { type: "none" } });
const rule = (s, ctx, x, y, w, color) => s.addShape(ctx.shapes.LINE, { x, y, w, h: 0, line: { color: color ?? ctx.theme.line, width: 0.75 } });
// 圆角小标签，里面居中放一句话
function chip(s, ctx, text, x, y, { fill, color, size = 18, h = 0.46, bold = true } = {}) {
  const w = (emWidth(parseInline(text)) * size) / 72 + 0.5;
  box(s, ctx, { x, y, w, h, radius: h / 2, fill: fill ?? ctx.theme.soft });
  s.addText(text, { x, y, w, h, fontFace: ctx.font, fontSize: size, bold, color: color ?? ctx.theme.accent, align: "center", valign: "middle", margin: 0, isTextBox: true });
  return w;
}
// 序号圆片
function badge(s, ctx, n, x, y, d, { fill, color, size } = {}) {
  s.addShape(ctx.shapes.OVAL, { x, y, w: d, h: d, fill: { color: fill ?? ctx.theme.accent }, line: { type: "none" } });
  s.addText(String(n), { x, y, w: d, h: d, fontFace: ctx.font, fontSize: size ?? Math.round(d * 40), bold: true, color: color ?? "FFFFFF", align: "center", valign: "middle", margin: 0, isTextBox: true });
}
function resolveImage(path, ctx) {
  const p = String(path);
  return /^(https?:|data:)/.test(p) ? p : isAbsolute(p) ? p : resolve(ctx.baseDir, p);
}
const imageSource = (block, ctx) => (block.path ? resolveImage(block.path, ctx) : block.image ? resolveImage(block.image, ctx) : "");

// ---------- 内容块：每个块量一遍（plan）再画（draw），两遍用同一套算法 ----------
const BLOCKS = {
  bullets: {
    plan(block, w, ctx) {
      const size = ctx.size(block.size);
      const marker = block.numbered ? Math.max(0.5, size / 40) : 0.3;
      const tw = w - marker - 0.16;
      const gap = 0.22;
      const rows = listOf(block.items).map((item, i) => {
        const lead = typeof item === "string" ? "" : str(item.lead ?? item.title);
        const body = typeof item === "string" ? item : str(item.text);
        const leadRuns = runsOf(ctx, lead);
        const bodyRuns = runsOf(ctx, body);
        const bodySize = lead ? ctx.derive(size, 0.88) : size;
        const leadH = textHeight(leadRuns, tw, size);
        const bodyH = textHeight(bodyRuns, tw, bodySize);
        return { n: i + 1, leadRuns, bodyRuns, bodySize, h: (leadH + (leadH && bodyH ? 0.06 : 0) + bodyH) || 0.3 };
      });
      return { rows, size, marker, tw, gap, numbered: !!block.numbered, h: sum(rows.map((r) => r.h)) + gap * Math.max(0, rows.length - 1) };
    },
    draw(s, block, p, x, y, w, ctx) {
      let cy = y;
      for (const row of p.rows) {
        const mid = cy + (p.size * LINE) / 72 / 2; // 首行的中线
        if (p.numbered) badge(s, ctx, row.n, x, mid - p.marker / 2, p.marker);
        else box(s, ctx, { x: x + 0.03, y: mid - 0.065, w: 0.13, h: 0.13, fill: ctx.theme.accent });
        const tx = x + p.marker + 0.16;
        let ty = cy;
        if (row.leadRuns.length) ty += drawText(s, ctx, row.leadRuns, { x: tx, y: ty, w: p.tw, size: p.size, bold: true });
        if (row.bodyRuns.length) drawText(s, ctx, row.bodyRuns, { x: tx, y: ty + (row.leadRuns.length ? 0.06 : 0), w: p.tw, size: row.bodySize });
        cy += row.h + p.gap;
      }
    },
  },
  text: {
    plan(block, w, ctx) {
      const size = ctx.size(block.size);
      const indent = block.indent ? (size * 2) / 72 : 0;
      const gap = 0.16;
      const rows = listOf(block.paras ?? block.text).map((para) => {
        const runs = runsOf(ctx, typeof para === "string" ? para : str(para?.text));
        return { runs, h: runs.length ? textHeight(runs, w - indent, size) : size / 72 };
      });
      const color = ["muted", "accent"].includes(block.color) ? block.color : "ink";
      return { rows, size, gap, indent, color, align: block.align, h: sum(rows.map((r) => r.h)) + gap * Math.max(0, rows.length - 1) };
    },
    draw(s, block, p, x, y, w, ctx) {
      let cy = y;
      for (const row of p.rows) {
        if (row.runs.length) drawText(s, ctx, row.runs, { x: x + p.indent, y: cy, w: w - p.indent, size: p.size, color: ctx.theme[p.color], align: p.align });
        cy += row.h + p.gap;
      }
    },
  },
  table: {
    plan(block, w, ctx) {
      const head = listOf(block.head).map(cellText);
      const body = listOf(block.rows).map((r) => listOf(r).map(cellText));
      const cols = Math.max(head.length, ...body.map((r) => r.length), 1);
      const all = head.length ? [head, ...body] : body;
      const given = listOf(block.colW).map(Number);
      // 列宽：给了 colW 就按比例，没给就按各列最长的一个单元格估
      const longest = Array.from({ length: cols }, (_, c) => Math.ceil(Math.max(...all.map((r) => emWidth(parseInline(r[c] ?? ""))))));
      const weights = given.length === cols && given.every((x) => x > 0) ? given : longest.map((n) => Math.min(16, Math.max(3, n)));
      const colW = weights.map((x) => (w * x) / sum(weights));
      const size = ctx.size(block.size ?? 0.84); // 表格里的字比正文小一圈
      const pad = 0.24;
      const headRuns = head.map((t) => runsOf(ctx, t));
      const cellRuns = body.map((r) => Array.from({ length: cols }, (_, c) => runsOf(ctx, r[c] ?? "")));
      const rowH = (runs) => Math.max(...runs.map((r, c) => linesHeight(countLines(r, Math.max(0.6, colW[c] - pad), size), size))) + 0.18;
      const heights = [...(head.length ? [rowH(headRuns)] : []), ...cellRuns.map(rowH)];
      const aligns = listOf(block.align);
      return { headRuns, cellRuns, colW, size, heights, hasHead: !!head.length, aligns, h: sum(heights) };
    },
    draw(s, block, p, x, y, w, ctx) {
      const cell = (runs, extra) => ({ text: runs.length ? runs.map((r) => ({ text: r.text, options: { bold: r.bold || extra.bold || undefined, baseline: r.sup ? 600 : r.sub ? -500 : undefined } })) : " ", options: { ...extra } });
      const data = [];
      if (p.hasHead) data.push(p.headRuns.map((runs) => cell(runs, { bold: true, color: "FFFFFF", fill: ctx.theme.ink, align: "center" })));
      p.cellRuns.forEach((row, i) => data.push(row.map((runs, c) => cell(runs, { bold: !!(block.firstColBold && c === 0), fill: i % 2 ? ctx.theme.pale : "FFFFFF", align: p.aligns[c] || "left" }))));
      s.addTable(data, { x, y, w, colW: p.colW, rowH: p.heights, fontFace: ctx.font, fontSize: p.size, color: ctx.theme.ink, valign: "middle", margin: [4, 8, 4, 8], border: { type: "solid", pt: 0.75, color: ctx.theme.line }, autoPage: false });
    },
  },
  formula: {
    plan(block, w, ctx) {
      const size = ctx.size(block.size ?? "large");
      const gap = 0.24;
      const lines = listOf(block.lines ?? block.latex).map((l) => (typeof l === "string" ? l : str(l?.latex)));
      const rows = lines.map((latex) => {
        const img = ctx.formulas?.get(latex);
        if (!img) {
          const runs = parseInline(`$${latex}$`, ctx.warn);
          return { runs, size, w: 0, h: textHeight(runs, w, size) };
        }
        const k = size / BASE_PT / DPI;
        const fit = Math.min(1, w / (img.w * k));
        if (fit < 0.75) ctx.warn(`第 ${ctx.page} 页：公式太宽，已缩到原来的 ${Math.round(fit * 100)}%，请把公式拆成几行`);
        return { img, w: img.w * k * fit, h: img.h * k * fit };
      });
      const noteRuns = block.note ? runsOf(ctx, block.note) : [];
      const noteSize = ctx.size("small");
      const noteH = noteRuns.length ? textHeight(noteRuns, w, noteSize) + 0.2 : 0;
      return { rows, gap, align: block.align, noteRuns, noteSize, h: sum(rows.map((r) => r.h)) + gap * Math.max(0, rows.length - 1) + noteH };
    },
    draw(s, block, p, x, y, w, ctx) {
      let cy = y;
      for (const row of p.rows) {
        if (row.img) {
          const cx = p.align === "left" ? x : x + (w - row.w) / 2;
          s.addImage({ data: row.img.data, x: cx, y: cy, w: row.w, h: row.h });
          cy += row.h + p.gap;
        } else {
          cy += drawText(s, ctx, row.runs, { x, y: cy, w, size: row.size, align: p.align === "left" ? "left" : "center" }) + p.gap;
        }
      }
      if (p.noteRuns.length) drawText(s, ctx, p.noteRuns, { x, y: cy, w, size: p.noteSize, color: ctx.theme.muted, align: "center" });
    },
  },
  compare: {
    plan(block, w, ctx) {
      const cols = listOf(block.columns ?? block.items).slice(0, 3);
      const gap = 0.35, pad = 0.3;
      const cw = (w - gap * (cols.length - 1)) / Math.max(1, cols.length);
      const titleSize = ctx.size(1);
      const itemSize = ctx.derive(ctx.size(1), 0.9);
      const planned = cols.map((col) => {
        const title = typeof col === "string" ? col : str(col?.title);
        const items = typeof col === "string" ? [] : listOf(col?.items).map((it) => (typeof it === "string" ? it : [str(it?.lead ?? it?.title), str(it?.text)].filter(Boolean).join("：")));
        const titleRuns = runsOf(ctx, title);
        const rows = items.map((it) => runsOf(ctx, it));
        const rowH = rows.map((r) => Math.max((itemSize * LINE) / 72, textHeight(r, cw - pad * 2 - 0.3, itemSize)));
        const inner = (titleRuns.length ? textHeight(titleRuns, cw - pad * 2, titleSize) + 0.24 : 0) + sum(rowH) + 0.2 * Math.max(0, rows.length - 1);
        return { titleRuns, rows, rowH, inner };
      });
      const inner = Math.max(0.6, ...planned.map((p) => p.inner));
      return { planned, cw, gap, pad, titleSize, itemSize, inner, h: Math.max(1.6, inner + pad * 2) };
    },
    draw(s, block, p, x, y, w, ctx) {
      p.planned.forEach((col, i) => {
        const cx = x + i * (p.cw + p.gap);
        box(s, ctx, { x: cx, y, w: p.cw, h: p.h, radius: 0.14, fill: i === 0 ? ctx.theme.soft : ctx.theme.pale });
        let cy = y + p.pad + (p.inner - col.inner) / 2; // 两栏不等长时，短的一栏垂直居中
        if (col.titleRuns.length) cy += drawText(s, ctx, col.titleRuns, { x: cx + p.pad, y: cy, w: p.cw - p.pad * 2, size: p.titleSize, bold: true, color: ctx.theme.accent, align: "center" }) + 0.24;
        col.rows.forEach((runs, r) => {
          const ry = cy + sum(col.rowH.slice(0, r)) + 0.2 * r;
          box(s, ctx, { x: cx + p.pad, y: ry + (p.itemSize * LINE) / 72 / 2 - 0.06, w: 0.12, h: 0.12, fill: ctx.theme.accent });
          drawText(s, ctx, runs, { x: cx + p.pad + 0.3, y: ry, w: p.cw - p.pad * 2 - 0.3, size: p.itemSize });
        });
      });
    },
  },
  flow: {
    plan(block, w, ctx) {
      const items = listOf(block.items)
        .slice(0, 8)
        .map((it) => (typeof it === "string" ? { title: it, text: "" } : { title: str(it?.title ?? it?.text), text: str(it?.title) ? str(it?.text) : "" }));
      const perRow = items.length > 5 ? Math.ceil(items.length / 2) : items.length;
      const rows = Math.ceil(items.length / perRow);
      const gap = 0.44, pad = 0.24, badgeD = 0.46;
      const bw = (w - gap * (perRow - 1)) / perRow;
      const titleSize = ctx.size(1);
      const textSize = ctx.derive(ctx.size(1), 0.82);
      const planned = items.map((it) => {
        const titleRuns = runsOf(ctx, it.title);
        const textRuns = runsOf(ctx, it.text);
        return { titleRuns, textRuns, h: badgeD + 0.16 + textHeight(titleRuns, bw - pad * 2, titleSize) + (textRuns.length ? 0.1 + textHeight(textRuns, bw - pad * 2, textSize) : 0) };
      });
      const boxH = Math.max(1.5, ...planned.map((p) => p.h)) + pad * 2;
      return { planned, perRow, rows, bw, gap, pad, badgeD, boxH, titleSize, textSize, h: boxH * rows + 0.4 * (rows - 1) };
    },
    draw(s, block, p, x, y, w, ctx) {
      p.planned.forEach((it, i) => {
        const r = Math.floor(i / p.perRow);
        const c = i % p.perRow;
        const inRow = Math.min(p.perRow, p.planned.length - r * p.perRow);
        const offset = ((p.perRow - inRow) * (p.bw + p.gap)) / 2;
        const bx = x + offset + c * (p.bw + p.gap);
        const by = y + r * (p.boxH + 0.4);
        box(s, ctx, { x: bx, y: by, w: p.bw, h: p.boxH, radius: 0.12, fill: ctx.theme.pale, line: ctx.theme.line, width: 0.75 });
        badge(s, ctx, i + 1, bx + p.pad, by + p.pad, p.badgeD);
        let cy = by + p.pad + p.badgeD + 0.16;
        cy += drawText(s, ctx, it.titleRuns, { x: bx + p.pad, y: cy, w: p.bw - p.pad * 2, size: p.titleSize, bold: true });
        if (it.textRuns.length) drawText(s, ctx, it.textRuns, { x: bx + p.pad, y: cy + 0.1, w: p.bw - p.pad * 2, size: p.textSize, color: ctx.theme.muted });
        if (c < inRow - 1) s.addShape(ctx.shapes.LINE, { x: bx + p.bw + 0.1, y: by + p.boxH / 2, w: p.gap - 0.2, h: 0, line: { color: ctx.theme.accent, width: 2, endArrowType: "triangle" } });
      });
    },
  },
  steps: {
    plan(block, w, ctx) {
      const size = ctx.size(1);
      const d = Math.max(0.46, size / 48);
      const tw = w - d - 0.28;
      const gap = 0.24;
      const rows = listOf(block.items).map((item, i) => {
        const title = typeof item === "string" ? "" : str(item?.title ?? item?.label);
        const text = typeof item === "string" ? item : str(item?.text);
        const runs = [...runsOf(ctx, title).map((r) => ({ ...r, bold: true })), ...(title && text ? [{ text: "：" }] : []), ...runsOf(ctx, text)];
        return { n: i + 1, runs, h: Math.max(d, textHeight(runs, tw, size)) };
      });
      return { rows, size, d, tw, gap, h: sum(rows.map((r) => r.h)) + gap * Math.max(0, rows.length - 1) };
    },
    draw(s, block, p, x, y, w, ctx) {
      let cy = y;
      for (const row of p.rows) {
        badge(s, ctx, row.n, x, cy + 0.04, p.d);
        drawText(s, ctx, row.runs, { x: x + p.d + 0.28, y: cy + (row.h > p.d ? 0 : (p.d - (p.size * LINE) / 72) / 2), w: p.tw, size: p.size });
        cy += row.h + p.gap;
      }
    },
  },
  cards: {
    plan(block, w, ctx) {
      const items = listOf(block.items).slice(0, 4).map((it) => (typeof it === "string" ? { title: "", text: it } : { title: str(it?.title), text: str(it?.text) }));
      const gap = 0.3, pad = 0.28;
      const cw = (w - gap * (items.length - 1)) / Math.max(1, items.length);
      const titleSize = ctx.size(1);
      const textSize = ctx.derive(ctx.size(1), 0.9);
      const planned = items.map((it) => {
        const titleRuns = runsOf(ctx, it.title);
        const textRuns = runsOf(ctx, it.text);
        return { titleRuns, textRuns, h: (titleRuns.length ? textHeight(titleRuns, cw - pad * 2, titleSize) + 0.14 : 0) + textHeight(textRuns, cw - pad * 2, textSize) };
      });
      return { planned, cw, gap, pad, titleSize, textSize, h: Math.max(1.5, ...planned.map((p) => p.h)) + pad * 2 };
    },
    draw(s, block, p, x, y, w, ctx) {
      p.planned.forEach((it, i) => {
        const cx = x + i * (p.cw + p.gap);
        box(s, ctx, { x: cx, y, w: p.cw, h: p.h, radius: 0.12, fill: i % 2 ? ctx.theme.pale : ctx.theme.soft });
        let cy = y + p.pad;
        if (it.titleRuns.length) cy += drawText(s, ctx, it.titleRuns, { x: cx + p.pad, y: cy, w: p.cw - p.pad * 2, size: p.titleSize, bold: true, color: ctx.theme.accent }) + 0.14;
        drawText(s, ctx, it.textRuns, { x: cx + p.pad, y: cy, w: p.cw - p.pad * 2, size: p.textSize });
      });
    },
  },
  image: {
    plan(block, w, ctx) {
      const src = imageSource(block, ctx);
      let iw = Number(block.w), ih = Number(block.h);
      if (!(iw > 0 && ih > 0)) {
        let dims = null;
        try {
          dims = imageSize(readFileSync(src));
        } catch {}
        if (!dims) {
          ctx.warn(`第 ${ctx.page} 页：读不到图片 ${block.path ?? block.image}，这一块已跳过（图片要放在课件目录里，用相对路径）`);
          return { missing: true, h: 0 };
        }
        const capH = block.caption ? (ctx.size("small") * LINE) / 72 + 0.14 : 0;
        const k = Math.min(w / dims.w, Math.min(block.h > 0 ? Number(block.h) : ctx.avail, ctx.avail - capH) / dims.h);
        iw = dims.w * k;
        ih = dims.h * k;
      }
      const captionRuns = block.caption ? runsOf(ctx, block.caption) : [];
      const capSize = ctx.size("small");
      const capH = captionRuns.length ? textHeight(captionRuns, w, capSize) + 0.14 : 0;
      const p = { src, iw, ih, captionRuns, capSize, capH, h: ih + capH };
      p.shrink = function (ratio) { this.iw *= ratio; this.ih *= ratio; this.h = this.ih + this.capH; }; // 页面拥挤时按比例让位
      return p;
    },
    draw(s, block, p, x, y, w, ctx) {
      s.addImage({ path: p.src, x: x + (w - p.iw) / 2, y, w: p.iw, h: p.ih });
      if (p.captionRuns.length) drawText(s, ctx, p.captionRuns, { x, y: y + p.ih + 0.14, w, size: p.capSize, color: ctx.theme.muted, align: "center" });
    },
  },
  passage: {
    plan(block, w, ctx) {
      const size = ctx.size(block.size ?? "large");
      const pad = 0.45;
      const runs = runsOf(ctx, block.text ?? block.content);
      const spacing = size * LINE * 1.22; // 课文、语段的行距放宽一些，读起来不挤
      const lines = countLines(runs, w - pad * 2, size);
      const sourceRuns = block.source ? runsOf(ctx, `—— ${block.source}`) : [];
      const srcSize = ctx.size("small");
      const srcH = sourceRuns.length ? (srcSize * LINE) / 72 + 0.14 : 0;
      return { runs, size, spacing, lines, pad, sourceRuns, srcSize, align: block.align, h: pad * 2 + (lines * spacing) / 72 + srcH };
    },
    draw(s, block, p, x, y, w, ctx) {
      box(s, ctx, { x, y, w, h: p.h, radius: 0.1, fill: ctx.theme.pale, line: ctx.theme.line, width: 0.75 });
      drawText(s, ctx, p.runs, { x: x + p.pad, y: y + p.pad, w: w - p.pad * 2, size: p.size, spacing: p.spacing, align: p.align, h: (p.lines * p.spacing) / 72 });
      if (p.sourceRuns.length) drawText(s, ctx, p.sourceRuns, { x: x + p.pad, y: y + p.pad + (p.lines * p.spacing) / 72 + 0.14, w: w - p.pad * 2, size: p.srcSize, color: ctx.theme.muted, align: "right" });
    },
  },
  mindmap: {
    plan(block, w, ctx) {
      const size = ctx.size(1);
      const centerW = Math.min(2.8, Math.max(1.8, (emWidth(runsOf(ctx, block.center ?? block.title)) * size) / 72 + 0.7));
      const elbow = 0.8;
      const tw = w - centerW - elbow;
      const gap = 0.26;
      const rows = listOf(block.branches).map((b) => {
        const label = typeof b === "string" ? b : str(b?.label ?? b?.title);
        const items = typeof b === "string" ? [] : listOf(b?.items).map((it) => (typeof it === "string" ? it : [str(it?.lead ?? it?.title), str(it?.text)].filter(Boolean).join("：")));
        const runs = [...runsOf(ctx, label).map((r) => ({ ...r, bold: true })), ...(items.length ? [{ text: `：${items.join("、")}` }] : [])];
        return { runs, h: Math.max(0.56, textHeight(runs, tw, size)) };
      });
      const centerH = 1.1;
      return { rows, size, centerW, centerH, elbow, tw, gap, center: str(block.center ?? block.title), h: Math.max(centerH + 1.2, sum(rows.map((r) => r.h)) + gap * Math.max(0, rows.length - 1)) };
    },
    draw(s, block, p, x, y, w, ctx) {
      const midY = y + p.h / 2;
      let ry = y + (p.h - (sum(p.rows.map((r) => r.h)) + p.gap * (p.rows.length - 1))) / 2;
      const jointX = x + p.centerW + p.elbow / 2;
      p.rows.forEach((row) => {
        const cy = ry + row.h / 2;
        polyline(s, ctx, [[x + p.centerW, midY], [jointX, midY], [jointX, cy], [jointX + p.elbow / 2, cy]], ctx.theme.accent, 1.5);
        drawText(s, ctx, row.runs, { x: jointX + p.elbow / 2 + 0.12, y: ry, w: p.tw - 0.12, size: p.size });
        ry += row.h + p.gap;
      });
      box(s, ctx, { x, y: midY - p.centerH / 2, w: p.centerW, h: p.centerH, radius: 0.14, fill: ctx.theme.accent });
      drawText(s, ctx, runsOf(ctx, p.center), { x: x + 0.1, y: midY - p.centerH / 2, w: p.centerW - 0.2, size: ctx.derive(p.size, 1.1), bold: true, color: "FFFFFF", align: "center", valign: "middle", h: p.centerH });
    },
  },
  diagram: {
    plan(block, w, ctx) {
      const [cw, ch] = listOf(block.canvas).map(Number);
      if (!(cw > 0 && ch > 0)) {
        ctx.warn(`第 ${ctx.page} 页：diagram 块缺少 canvas（画布的宽和高），已跳过`);
        return { missing: true, h: 0 };
      }
      const bw = Math.min(w, Number(block.w) > 0 ? Number(block.w) : w) * (0.82 + 0.18 * ctx.scale);
      const p = { bw, k: bw / cw, elements: listOf(block.elements), ch, zoom: 1, h: (ch * bw) / cw + 0.08 };
      p.shrink = function (ratio) { this.zoom = Math.max(0.55, ratio); this.bw *= ratio; this.k *= ratio; this.h = (ch * this.bw) / cw + 0.08; };
      return p;
    },
    draw(s, block, p, x, y, w, ctx) {
      drawDiagram(s, ctx, p.elements, x + (w - p.bw) / 2, y, p.k, p.zoom);
    },
  },
};

// 折线：按点算出包围盒，再以包围盒为形状、以相对坐标画路径（pptxgenjs 的自定义几何）
function polyline(s, ctx, points, color, width = 1.5, closed = false) {
  const xs = points.map((p) => p[0]);
  const ys = points.map((p) => p[1]);
  const [x0, y0] = [Math.min(...xs), Math.min(...ys)];
  const [x1, y1] = [Math.max(...xs), Math.max(...ys)];
  const pts = points.map(([px, py], i) => ({ x: px - x0, y: py - y0, ...(i ? {} : { moveTo: true }) }));
  if (closed) pts.push({ close: true });
  s.addShape(ctx.shapes.CUSTOM_GEOMETRY, { x: x0, y: y0, w: Math.max(0.01, x1 - x0), h: Math.max(0.01, y1 - y0), points: pts, line: { color, width } });
}
function segment(s, ctx, [ax, ay], [bx, by], { color, width = 2, dash, arrow } = {}) {
  const x = Math.min(ax, bx), y = Math.min(ay, by), w = Math.abs(bx - ax), h = Math.abs(by - ay);
  const line = { color, width, dashType: dash };
  // 水平、竖直的线不靠翻转来定方向（零长度的一边加上翻转，有些渲染器画不出线），终点在左上方时把箭头改挂在起点一端
  const reversed = w === 0 ? by < ay : h === 0 ? bx < ax : bx < ax || by < ay;
  if (arrow) line[reversed && (w === 0 || h === 0) ? "beginArrowType" : "endArrowType"] = "triangle";
  if (w === 0 || h === 0) s.addShape(ctx.shapes.LINE, { x, y, w, h, line });
  else s.addShape(ctx.shapes.LINE, { x, y, w, h, flipH: bx < ax, flipV: by < ay, line });
}

// 示意图：元素坐标写在 canvas[宽, 高] 的画布上，单位任意，k 是每个单位折合多少英寸。
// 形状的 at、size、from、to 都用画布单位；文字以 (x, y) 为中心，文字框宽度 width 按英寸给。
// 形状里的文字用 fontSize 写字号；text 元素的 at 是文字的中心。zoom 是整张图被压缩的比例，文字跟着缩小。
function drawDiagram(s, ctx, elements, ox, oy, k, zoom = 1) {
  const X = (ux) => ox + (Number(ux) || 0) * k;
  const Y = (uy) => oy + (Number(uy) || 0) * k;
  const ink = ctx.theme.ink;
  const num = (v, fallback) => (Number.isFinite(Number(v)) ? Number(v) : fallback);
  // 画布上的文字标签。默认不折行（短标签被意外折行会挤成一团）；形状内部的文字传 wrap: true
  const label = (text, cx, cy, { size, color = ink, bold, align = "center", width = 1.8, wrap = false } = {}) => {
    if (!str(text)) return;
    const base = Number(size) > 0 ? Number(size) : ctx.derive(ctx.size(1), 0.85);
    const fs = Math.max(12, Math.round(base * zoom));
    const bh = (fs * LINE * 1.5) / 72;
    drawText(s, ctx, runsOf(ctx, text), { x: X(cx) - width / 2, y: Y(cy) - bh / 2, w: width, h: bh, size: fs, color, bold, align, valign: "middle", wrap });
  };
  const dot = (x, y, color) => s.addShape(ctx.shapes.OVAL, { x: x - 0.075, y: y - 0.075, w: 0.15, h: 0.15, fill: { color }, line: { color: "FFFFFF", width: 1 } });
  const fillOf = (el) => (el.fill ? { color: el.fill } : undefined);
  const lineOf = (el, color, width) => (el.line === "none" ? { type: "none" } : { color: el.line && el.line !== "none" ? el.line : color, width });
  const small = ctx.derive(ctx.size(1), 0.75);
  for (const el of elements) {
    const kind = str(el?.kind);
    const color = el.color ?? ink;
    const width = el.width ?? 2;
    const from = listOf(el.from), to = listOf(el.to), at = listOf(el.at);
    const inText = { size: el.fontSize, color: el.color ?? ink, bold: el.bold };
    if (kind === "line") segment(s, ctx, [X(from[0]), Y(from[1])], [X(to[0]), Y(to[1])], { color, width, dash: el.dash });
    else if (kind === "arrow") segment(s, ctx, [X(from[0]), Y(from[1])], [X(to[0]), Y(to[1])], { color, width, dash: el.dash, arrow: true });
    else if (kind === "polyline") polyline(s, ctx, listOf(el.points).map((p) => [X(p[0]), Y(p[1])]), color, width, !!el.closed);
    else if (kind === "rect" || kind === "box") {
      const [w, h] = [num(el.size?.[0], 2) * k, num(el.size?.[1], 1) * k];
      box(s, ctx, { x: X(at[0]), y: Y(at[1]), w, h, radius: el.radius ? el.radius * k : 0, fill: el.fill, line: el.line === "none" ? undefined : (el.line ?? color), width });
      label(el.text, at[0] + w / k / 2, at[1] + h / k / 2, { ...inText, width: w - 0.1, wrap: true }); // 形状里的文字放不下可以折行
    } else if (kind === "circle" || kind === "ellipse") {
      const [w, h] = kind === "circle" ? [2 * num(el.r, 0.5), 2 * num(el.r, 0.5)] : [num(el.size?.[0], 2), num(el.size?.[1], 1)];
      s.addShape(ctx.shapes.OVAL, { x: X(at[0]) - (w * k) / 2, y: Y(at[1]) - (h * k) / 2, w: w * k, h: h * k, fill: fillOf(el), line: lineOf(el, color, width) });
      label(el.text, at[0], at[1], { ...inText, width: w * k - 0.05, wrap: true });
    } else if (kind === "triangle") {
      const [w, h] = [num(el.size?.[0], 2) * k, num(el.size?.[1], 1.6) * k];
      s.addShape(ctx.shapes.ISOSCELES_TRIANGLE, { x: X(at[0]), y: Y(at[1]), w, h, fill: fillOf(el), line: lineOf(el, color, width), rotate: el.rotate });
    } else if (kind === "text") label(el.text, at[0], at[1], { size: el.size, color: el.color ?? ink, bold: el.bold, align: el.align, width: num(el.width, 1.8) });
    else if (kind === "formula") {
      // 公式标签：latex 渲染成图片放在 at 处，size 是字号（磅）；带汉字或渲染不了的公式退回文字写法
      const latex = str(el.latex);
      const fs = Math.max(12, Math.round((Number(el.size) > 0 ? Number(el.size) : ctx.size(1)) * zoom));
      const img = ctx.formulas?.get(latex);
      if (img) {
        const k = fs / BASE_PT / DPI;
        s.addImage({ data: img.data, x: X(at[0]) - (img.w * k) / 2, y: Y(at[1]) - (img.h * k) / 2, w: img.w * k, h: img.h * k });
      } else label(plain(`$${latex}$`, ctx.warn), at[0], at[1], { size: fs, color });
    }
    else if (kind === "numberline") {
      // 数轴：at 是左端点，length 是总长，刻度从 min 到 max 每隔 step 一个
      const [x0, y0] = at;
      const length = num(el.length, 8), min = num(el.min, 0), max = num(el.max, 4), step = num(el.step, 1) || 1;
      const unit = length / (max - min);
      segment(s, ctx, [X(x0), Y(y0)], [X(x0 + length), Y(y0)], { color, width, arrow: true });
      for (let v = min, n = 0; v <= max + 1e-9 && n < 200; v += step, n += 1) {
        const tx = x0 + (v - min) * unit;
        segment(s, ctx, [X(tx), Y(y0) - 0.05], [X(tx), Y(y0) + 0.05], { color, width });
        if (el.labels !== false) label(fmt(v), tx, y0 + 0.36 / k, { size: el.size ?? small, width: 0.9 });
      }
      for (const p of listOf(el.points)) {
        const px = x0 + (num(p.value, min) - min) * unit;
        dot(X(px), Y(y0), p.color ?? ctx.theme.accent);
        if (str(p.label)) label(p.label, px + num(p.dx, 0.35) / k, y0 + num(p.dy, -0.36) / k, { color: p.color ?? ctx.theme.accent, bold: true, width: 1.4 });
      }
    } else if (kind === "axis") {
      // 平面直角坐标系：at 是坐标轴区域的左上角，w、h 是区域的长和高（画布单位）
      const [x0, y0] = at;
      const [xmin, xmax, ymin, ymax] = [num(el.xmin, -3), num(el.xmax, 3), num(el.ymin, -2), num(el.ymax, 2)];
      const [aw, ah] = [num(el.w, 6), num(el.h, 4)];
      const px = (v) => x0 + ((v - xmin) * aw) / (xmax - xmin);
      const py = (v) => y0 + ((ymax - v) * ah) / (ymax - ymin);
      segment(s, ctx, [X(px(xmin)), Y(py(0))], [X(px(xmax)), Y(py(0))], { color, width, arrow: true });
      segment(s, ctx, [X(px(0)), Y(py(ymin))], [X(px(0)), Y(py(ymax))], { color, width, arrow: true });
      // 刻度步长：没给就自动选一个整齐的步长，让每条轴大约 5 个刻度；给了但太密（超过 12 个刻度）也改用自动步长
      const pick = (lo, hi, given) => {
        if (given > 0 && (hi - lo) / given <= 12) return given;
        const auto = niceStep((hi - lo) / 5);
        if (given > 0) ctx.warn(`示意图的坐标轴刻度太密（步长 ${given}），已自动改用步长 ${fmt(auto)}`);
        return auto;
      };
      const [sx, sy] = [pick(xmin, xmax, num(el.step?.[0] ?? el.step, 0)), pick(ymin, ymax, num(el.step?.[1] ?? el.step, 0))];
      const fs = el.size ?? small;
      for (let v = Math.ceil(xmin / sx - 1e-9) * sx, n = 0; v <= xmax + 1e-9 && n < 200; v += sx, n += 1) {
        segment(s, ctx, [X(px(v)), Y(py(0)) - 0.05], [X(px(v)), Y(py(0)) + 0.05], { color, width });
        if (el.labels !== false && Math.abs(v) > 1e-9) label(fmt(round(v)), px(v), py(0) + 0.36 / k, { size: fs, width: 0.9 });
      }
      // 纵轴名占最上面那个刻度数字的位置，不和刻度数字挤在一起；纵轴顶端不在刻度上时放到箭头上方
      const hasY = !!str(el.ylabel);
      for (let v = Math.ceil(ymin / sy - 1e-9) * sy, n = 0; v <= ymax + 1e-9 && n < 200; v += sy, n += 1) {
        segment(s, ctx, [X(px(0)) - 0.05, Y(py(v))], [X(px(0)) + 0.05, Y(py(v))], { color, width });
        if (el.labels !== false && Math.abs(v) > 1e-9 && !(hasY && Math.abs(v - ymax) < 1e-9)) label(fmt(round(v)), px(0) - 0.42 / k, py(v), { size: fs, width: 0.9 });
      }
      if (str(el.xlabel)) label(el.xlabel, px(xmax) + 0.4 / k, py(0) + 0.02 / k, { size: fs, width: 0.9 });
      if (hasY) label(el.ylabel, px(0) - 0.42 / k, Math.abs(ymax / sy - Math.round(ymax / sy)) < 1e-6 ? py(ymax) + 0.36 / k : py(ymax) - 0.2 / k, { size: fs, width: 1.1 });
      for (const p of listOf(el.points)) {
        const [vx, vy] = [num(p.x, 0), num(p.y, 0)];
        dot(X(px(vx)), Y(py(vy)), p.color ?? ctx.theme.accent);
        if (str(p.label)) label(p.label, px(vx) + num(p.dx, 0.3) / k, py(vy) + num(p.dy, -0.32) / k, { color: p.color ?? ctx.theme.accent, bold: true, width: 1.6 });
      }
    } else if (kind === "pie") {
      // 分数圆：平均分成 parts 份，涂色 shaded 份，从 12 点方向开始
      const r = num(el.r, 1) * k;
      const parts = Math.max(1, Math.round(num(el.parts, 1)));
      const shaded = Math.min(parts, Math.max(0, Math.round(num(el.shaded, 0))));
      const [cx, cy] = [X(at[0]), Y(at[1])];
      // 预设图形的角度必须是 0—360 度：先归一化，涂色部分跨过 0 度时整体转一下，避免起止角绕回去
      let start = ((num(el.start, -90) % 360) + 360) % 360;
      const sweep = 360 / parts;
      if (shaded > 0) {
        if (start + sweep * shaded > 360) start = 360 - sweep * shaded;
        s.addShape(ctx.shapes.PIE, { x: cx - r, y: cy - r, w: 2 * r, h: 2 * r, angleRange: [start, Math.min(359.99, start + sweep * shaded)], fill: { color: el.color ?? ctx.theme.accent }, line: { type: "none" } });
      }
      for (let i = 0; i < parts; i += 1) {
        const a = ((start + sweep * i) * Math.PI) / 180;
        segment(s, ctx, [cx, cy], [cx + r * Math.cos(a), cy + r * Math.sin(a)], { color, width });
      }
      s.addShape(ctx.shapes.OVAL, { x: cx - r, y: cy - r, w: 2 * r, h: 2 * r, line: { color, width } });
    } else if (kind === "arc") {
      // 角弧：at 是角的顶点，角度从 x 轴正方向起、顺时针为正
      const r = num(el.r, 1) * k;
      const [cx, cy] = [X(at[0]), Y(at[1])];
      const fromDeg = num(el.from, 0), toDeg = num(el.to, 60);
      s.addShape(ctx.shapes.ARC, { x: cx - r, y: cy - r, w: 2 * r, h: 2 * r, angleRange: [fromDeg, toDeg], line: { color, width } });
      if (str(el.label)) {
        const mid = (((fromDeg + toDeg) / 2) * Math.PI) / 180;
        label(el.label, at[0] + num(el.r, 1) * 0.7 * Math.cos(mid), at[1] + num(el.r, 1) * 0.7 * Math.sin(mid), { size: el.size, color });
      }
    }
  }
}
const fmt = (v) => (Math.abs(v) < 1e-9 ? "0" : String(round(v)).replace("-", "−")); // 负号用减号，不用连字符
// 选一个整齐的刻度步长（1、2、2.5、5 乘以 10 的整数次幂），不小于 raw
const niceStep = (raw) => {
  if (!(raw > 0)) return 1;
  const pow = 10 ** Math.floor(Math.log10(raw));
  return [1, 2, 2.5, 5, 10].map((m) => m * pow).find((step) => step >= raw - 1e-12) || 10 * pow;
};
const round = (v) => Math.round(v * 1000) / 1000;

const planBlock = (block, w, ctx) => {
  const impl = BLOCKS[block?.type];
  if (!impl) return { missing: true, h: 0 };
  const p = impl.plan(block, w, ctx);
  return { ...p, impl };
};
const drawBlock = (s, block, p, x, y, w, ctx) => p.impl?.draw(s, block, p, x, y, w, ctx);

// ---------- 整页排版 ----------
// 把一列的块排进可用高度：只有一个块时整体垂直居中；多个块时内容少就拉开间距并略向下居中，内容多用基础间距
function layout(items, avail) {
  const total = sum(items.map((it) => it.p.h));
  const n = items.length;
  const extra = avail - total;
  const gap = n > 1 ? Math.min(0.6, GAP + (Math.max(0, extra) / (n + 1)) * 0.5) : 0;
  const start = n === 1 ? Math.min(1.6, Math.max(0, extra) / 2) : Math.min(0.4, Math.max(0, extra - gap * (n - 1)) / 2);
  return { gap, start, total: total + gap * Math.max(0, n - 1) };
}

// 从 100% 起每档缩 5%，直到放得下；返回最后一次的结果。缩得多说明内容多，由调用方提示拆页。
function shrinkToFit(ctx, avail, once) {
  let scale = 1, out;
  do {
    ctx.scale = scale;
    out = once();
    scale = Math.round((scale - 0.05) * 100) / 100;
  } while (out.total > avail && scale >= 0.7 - 1e-9);
  return out;
}

function flowPage(s, ctx, slide, top) {
  const avail = BOTTOM - top;
  ctx.avail = avail;
  const two = slide.layout === "two-col";
  const colW = two ? (CW - 0.7) / 2 : CW;
  const cols = [{ x: M, w: colW, blocks: [] }];
  if (two) cols.push({ x: M + colW + 0.7, w: colW, blocks: [] });
  for (const b of listOf(slide.blocks)) (two && b?.col === "right" ? cols[1] : cols[0]).blocks.push(b);
  const out = shrinkToFit(ctx, avail, () => {
    const plans = cols.map((c) => c.blocks.map((b) => ({ b, p: planBlock(b, c.w, ctx) })));
    const lays = plans.map((list) => layout(list, avail));
    return { plans, lays, total: Math.max(...plans.map((list, i) => squeeze(list, avail, lays[i]))) };
  });
  cols.forEach((c, i) => {
    let y = top + out.lays[i].start;
    out.plans[i].forEach(({ b, p }) => {
      if (!p.missing) drawBlock(s, b, p, c.x, y, c.w, ctx);
      y += p.h + out.lays[i].gap;
    });
  });
  const over = Math.max(...out.plans.map((list, i) => sum(list.map((it) => it.p.h)) + out.lays[i].gap * (list.length - 1))) - avail;
  // 图和示意图能按比例让位，所以页面挤往往是它们占了太多高度：提示里给出对图的改法，别让人只知道拆页
  const hasPicture = out.plans.some((list) => list.some((it) => it.p.shrink));
  const pictureAdvice = hasPicture ? "。这一页有图片或示意图：可以把示意图的画布改扁（减小 canvas 的第二个数），或把文字挪到别的页" : "";
  if (over > 0.05) ctx.warn(`第 ${ctx.page} 页内容放不下（约超出 ${over.toFixed(1)} 英寸）：请拆成两页，或删减文字${pictureAdvice}`);
  else if (ctx.scale < 0.9) ctx.warn(`第 ${ctx.page} 页内容偏多，整页字号已缩到 ${Math.round(ctx.scale * 100)}%：建议拆成两页${pictureAdvice}`);
  else if (out.plans.some((list) => list.some((it) => it.p.natural > 0 && it.p.h < it.p.natural * 0.6))) ctx.warn(`第 ${ctx.page} 页的图被压得很小：建议把图单独放一页`);
}

// 图片和示意图能按比例缩小：一列放不下时先让它们让位，最小缩到原来的一半。返回让位后这一列的总高度。
function squeeze(list, avail, lay) {
  const flex = list.filter((it) => it.p.shrink && it.p.h > 0);
  if (!flex.length) return lay.total;
  const fixed = sum(list.filter((it) => !it.p.shrink).map((it) => it.p.h)) + lay.gap * (list.length - 1);
  const total = sum(flex.map((it) => it.p.h));
  if (total <= avail - fixed) return lay.total;
  flex.forEach((it) => { it.p.natural = it.p.h; it.p.shrink(Math.max(0.5, (avail - fixed) / total)); });
  return fixed + sum(flex.map((it) => it.p.h));
}

// 提问页和例题页的公共部分：左上角的标签与题干第一行并排，题干从标签右侧开始
// 提问页和例题页的公共部分：左上角的标签与题干第一行并排，题干从标签右侧开始
function stemLayout(ctx, block, label, stemRuns) {
  const chipW = (emWidth(parseInline(label)) * 18) / 72 + 0.5;
  return { chipW, stemX: M + chipW + 0.3, stemW: CW - chipW - 0.3 };
}
// 这两类页面画完后检查一遍：放不下或缩得多都要提示（普通页面在 flowPage 里有同样的检查）
function warnTight(ctx, page, total, avail, advice) {
  if (total > avail) ctx.warn(`第 ${page} 页内容放不下（约超出 ${(total - avail).toFixed(1)} 英寸）：${advice}`);
  else if (ctx.scale < 0.9) ctx.warn(`第 ${page} 页内容偏多，整页字号已缩到 ${Math.round(ctx.scale * 100)}%：${advice}`);
}

// 答案框：左边"答案"两个字与答案的第一行对齐，右边是答案内容（可能不止一行）。返回答案文字下沿的位置。
const ANSWER_PAD = 0.17; // 框内上留白
const ANSWER_BOTTOM = 0.24; // 框内下留白
function answerBox(s, ctx, { x, y, w, h, label, runs, size }) {
  box(s, ctx, { x, y, w, h, radius: 0.12, fill: ctx.theme.soft });
  s.addText(label, { x: x + 0.3, y: y + ANSWER_PAD, w: 0.8, h: (size * LINE) / 72, fontFace: ctx.font, fontSize: Math.round(size * 0.78), bold: true, color: ctx.theme.accent, valign: "middle", margin: 0, isTextBox: true });
  const textH = drawText(s, ctx, runs, { x: x + 1.2, y: y + ANSWER_PAD, w: w - 1.5, size, color: ctx.theme.accent, bold: true });
  return y + ANSWER_PAD + textH;
}

function questionPage(s, ctx, block, part, top) {
  const avail = BOTTOM - top;
  const ask = part === "ask";
  const label = str(block.label) || (ask ? "练一练" : "答案");
  const stemRuns = runsOf(ctx, block.stem ?? block.text ?? block.q);
  const options = listOf(block.options).map((o) => runsOf(ctx, str(typeof o === "string" ? o : o?.text).replace(/^[A-Ha-h][.．、:：]\s*/, "")));
  const answer = str(block.answer);
  const letters = (answer.match(/[A-Ha-h]/g) || []).map((l) => l.toUpperCase());
  // 答案只有字母（如 B、AC）且对应得上选项时，按选择题处理：答案页高亮正确选项
  const isChoice = options.length > 0 && letters.length > 0 && answer.replace(/[A-Ha-h\s、,，.。;；]/g, "") === "" && letters.every((l) => l.charCodeAt(0) - 65 < options.length);
  const correct = new Set(isChoice ? letters : []);
  const hintRuns = runsOf(ctx, block.hint);
  const explainRuns = runsOf(ctx, block.explain ?? block.analysis);
  const ansRuns = runsOf(ctx, isChoice ? letters.join("、") : answer);
  const { chipW, stemX, stemW } = stemLayout(ctx, block, label, stemRuns);
  const out = shrinkToFit(ctx, avail, () => {
    const stemSize = ctx.size(ask ? 1.25 : 0.86);
    const stemH = textHeight(stemRuns, stemW, stemSize);
    const optSize = ctx.size(ask ? 1 : 0.92);
    const twoCol = options.length === 4 && options.every((r) => emWidth(r) <= 15);
    const colW = twoCol ? (CW - 0.6) / 2 : CW;
    const hs = options.map((r) => Math.max(0.62, textHeight(r, colW - 1, optSize)));
    const rowHs = twoCol ? [Math.max(hs[0], hs[1]), Math.max(hs[2], hs[3])] : hs;
    const optGap = ask ? 0.28 : 0.16;
    const optH = sum(rowHs) + optGap * (rowHs.length - 1);
    const small = ctx.size("small");
    const hintH = ask && hintRuns.length ? textHeight(hintRuns, CW - 1.6, small) + 0.4 : 0;
    const ansSize = ctx.size(1.1);
    const expSize = ctx.size(0.95);
    // 答案框：上留白 + 答案（可能多行）+ 间距 + 解析 + 下留白
    const ansTextH = textHeight(ansRuns, CW - 1.6, ansSize);
    const expH = explainRuns.length ? textHeight(explainRuns, CW - 1.6, expSize) : 0;
    const ansH = ask ? 0 : ANSWER_PAD + ansTextH + (expH ? 0.14 + expH : 0) + ANSWER_BOTTOM;
    return { stemSize, stemH, optSize, twoCol, colW, rowHs, optGap, optH, small, hintH, ansSize, expSize, ansH, total: stemH + (options.length ? 0.3 + optH : 0) + hintH + (ansH ? 0.3 + ansH : 0) };
  });
  const y0 = top + Math.min(0.9, Math.max(0, (avail - out.total) / 2)); // 题目在正文区里垂直居中，最多下移 0.9 英寸
  chip(s, ctx, label, M, y0 + (out.stemSize * LINE) / 72 / 2 - 0.23);
  let y = y0;
  y += drawText(s, ctx, stemRuns, { x: stemX, y, w: stemW, size: out.stemSize, color: ask ? ctx.theme.ink : ctx.theme.muted, bold: ask });
  if (options.length) {
    y += 0.3;
    options.forEach((runs, i) => {
      const row = out.twoCol ? Math.floor(i / 2) : i;
      const col = out.twoCol ? i % 2 : 0;
      const ox = M + col * (out.colW + 0.6);
      const oy = y + sum(out.rowHs.slice(0, row)) + out.optGap * row;
      // 提问页上所有选项一个样；只有答案页才把正确选项填成强调色
      const hit = !ask && correct.has(String.fromCharCode(65 + i));
      const d = 0.56;
      const cx = ox, cy = oy + out.rowHs[row] / 2 - d / 2;
      box(s, ctx, { x: cx, y: cy, w: d, h: d, radius: 0.1, fill: hit ? ctx.theme.accent : undefined, line: hit ? undefined : ctx.theme.line, width: 1.25 });
      s.addText(String.fromCharCode(65 + i), { x: cx, y: cy, w: d, h: d, fontFace: ctx.font, fontSize: 22, bold: true, color: hit ? "FFFFFF" : ask ? ctx.theme.accent : ctx.theme.muted, align: "center", valign: "middle", margin: 0, isTextBox: true });
      drawText(s, ctx, runs, { x: cx + 0.86, y: oy + (out.rowHs[row] - textHeight(runs, out.colW - 1, out.optSize)) / 2, w: out.colW - 1, size: out.optSize, color: !ask && !hit ? ctx.theme.muted : ctx.theme.ink, bold: hit && !ask });
    });
    y += out.optH;
  }
  if (ask && hintRuns.length) {
    y += 0.3;
    box(s, ctx, { x: M, y, w: CW, h: out.hintH, radius: 0.1, fill: ctx.theme.pale });
    drawText(s, ctx, runsOf(ctx, `提示：${block.hint}`), { x: M + 0.3, y: y + 0.2, w: CW - 1.6, size: out.small, color: ctx.theme.muted });
  }
  if (!ask) {
    y += 0.3;
    const after = answerBox(s, ctx, { x: M, y, w: CW, h: out.ansH, label: "答案", runs: ansRuns, size: out.ansSize });
    if (explainRuns.length) drawText(s, ctx, explainRuns, { x: M + 1.2, y: after + 0.14, w: CW - 1.5, size: out.expSize });
  }
  warnTight(ctx, ctx.page, out.total, avail, "请精简题干、选项或解析");
}

function examplePage(s, ctx, block, part, top) {
  const avail = BOTTOM - top;
  const showSolve = part !== "try";
  const label = str(block.label) || (part === "solve" ? "解答" : "例题");
  const stemRuns = runsOf(ctx, block.stem ?? block.text ?? block.q);
  const steps = listOf(block.steps).map((st) => (typeof st === "string" ? { label: "", text: st } : { label: str(st?.label), text: str(st?.text) }));
  const tipRuns = runsOf(ctx, block.tip ?? block.hint);
  const ansRuns = runsOf(ctx, str(block.answer));
  const { chipW, stemX, stemW } = stemLayout(ctx, block, label, stemRuns);
  const out = shrinkToFit(ctx, avail, () => {
    const stemSize = ctx.size(part === "try" ? 1.25 : part === "full" ? 1.1 : 0.86);
    const stemH = textHeight(stemRuns, stemW, stemSize);
    const size = ctx.size(1);
    const labelW = steps.some((x) => emWidth(runsOf(ctx, x.label)) > 6) ? 2.2 : 1.4;
    const stepRows = steps.map((x) => {
      const labelRuns = runsOf(ctx, x.label);
      const textRuns = runsOf(ctx, x.text);
      return { labelRuns, textRuns, h: Math.max(textHeight(labelRuns, labelW, ctx.derive(size, 0.9)), textHeight(textRuns, CW - labelW - 0.2, size)) };
    });
    const stepH = sum(stepRows.map((r) => r.h)) + 0.14 * Math.max(0, stepRows.length - 1);
    const ansSize = ctx.size(1.1);
    const ansTextH = ansRuns.length ? textHeight(ansRuns, CW - 1.6, ansSize) : 0;
    const ansH = ansRuns.length && showSolve ? ANSWER_PAD + ansTextH + ANSWER_BOTTOM : 0;
    const tipSize = ctx.size("small");
    const tipH = tipRuns.length && !showSolve ? textHeight(tipRuns, CW - 1.6, tipSize) + 0.4 : 0;
    return { stemSize, stemH, size, labelW, stepRows, stepH, ansSize, ansH, tipSize, tipH, total: stemH + (showSolve && steps.length ? 0.3 + stepH : 0) + (ansH ? 0.3 + ansH : 0) + tipH };
  });
  const y0 = top + Math.min(0.9, Math.max(0, (avail - out.total) / 2));
  chip(s, ctx, label, M, y0 + (out.stemSize * LINE) / 72 / 2 - 0.23);
  let y = y0;
  y += drawText(s, ctx, stemRuns, { x: stemX, y, w: stemW, size: out.stemSize, bold: part !== "solve", color: part === "solve" ? ctx.theme.muted : ctx.theme.ink });
  if (showSolve && out.stepRows.length) {
    y += 0.3;
    out.stepRows.forEach((row, i) => {
      if (row.labelRuns.length) drawText(s, ctx, row.labelRuns, { x: M, y: y + (row.h - textHeight(row.labelRuns, out.labelW, ctx.derive(out.size, 0.9))) / 2, w: out.labelW, size: ctx.derive(out.size, 0.9), bold: true, color: ctx.theme.accent, align: "right" });
      drawText(s, ctx, row.textRuns, { x: M + out.labelW + 0.2, y, w: CW - out.labelW - 0.2, size: out.size });
      y += row.h + (i < out.stepRows.length - 1 ? 0.14 : 0);
    });
  }
  if (out.ansH) {
    y += 0.3;
    answerBox(s, ctx, { x: M, y, w: CW, h: out.ansH, label: str(block.answerLabel) || "答案", runs: ansRuns, size: out.ansSize });
  }
  if (out.tipH) {
    y += 0.3;
    box(s, ctx, { x: M, y, w: CW, h: out.tipH, radius: 0.1, fill: ctx.theme.pale });
    drawText(s, ctx, runsOf(ctx, `提示：${block.tip ?? block.hint}`), { x: M + 0.3, y: y + 0.2, w: CW - 1.6, size: out.tipSize, color: ctx.theme.muted });
  }
  warnTight(ctx, ctx.page, out.total, avail, "请精简题目，或把解答步骤压缩到三步以内");
}

// ---------- 页面骨架 ----------
function drawHeader(s, ctx, slide) {
  const phase = Number(slide.phase);
  const info = Number.isInteger(phase) && phase >= 1 ? ctx.phases[phase - 1] : null;
  // 环节名去掉自带的序号："二、探究新知" → "探究新知"
  const name = info ? str(info.phase).replace(/^[（(]?[一二三四五六七八九十\d]+[）)、.．\s]+/, "") : "";
  const kicker = str(slide.kicker) || (name ? `环节${phase}　${name}` : "");
  if (kicker) s.addText(kicker, { x: M, y: KICKER_Y, w: CW - 3.2, h: 0.34, fontFace: ctx.font, fontSize: 16, bold: true, color: ctx.theme.accent, margin: 0, valign: "middle", charSpacing: 1, isTextBox: true });
  if (str(slide.tag)) s.addText(str(slide.tag), { x: W - M - 3, y: KICKER_Y, w: 3, h: 0.34, fontFace: ctx.font, fontSize: 16, color: ctx.theme.muted, align: "right", valign: "middle", margin: 0, isTextBox: true });
  let top = 1.34;
  if (str(slide.title)) {
    const runs = runsOf(ctx, slide.title);
    const base = ctx.sizes.title;
    top = Math.max(MIN_TOP, TITLE_Y + drawText(s, ctx, runs, { x: M, y: TITLE_Y, w: CW, size: fitTitle(runs, CW, 1.55, sizeLadder(base, Math.round(base * 0.62), 2), `第 ${ctx.page} 页标题`, ctx.warn), bold: true }) + 0.3);
  }
  if (str(slide.subtitle)) {
    const size = ctx.size("small");
    top += drawText(s, ctx, runsOf(ctx, slide.subtitle), { x: M, y: top, w: CW, size, color: ctx.theme.muted }) + 0.24;
  }
  return top;
}

function drawFooter(s, ctx, slide) {
  const cur = Number(slide.phase);
  if (ctx.phases.length > 1) {
    const total = sum(ctx.phases.map((p) => Number(p.minutes) || 0)) || ctx.phases.length;
    let x = M;
    // 底部的环节进度条：已讲完的淡色，当前环节强调色，按各环节的分钟数分长短
    ctx.phases.forEach((p, i) => {
      const w = (CW * (Number(p.minutes) || 1)) / total - 0.06;
      if (w > 0) box(s, ctx, { x, y: BAR_Y, w, h: 0.07, fill: i + 1 === cur ? ctx.theme.accent : Number.isInteger(cur) && i < cur ? mix(ctx.theme.accent, "FFFFFF", 0.6) : ctx.theme.line });
      x += w + 0.06;
    });
  }
  const meta = ctx.meta;
  const foot = [str(meta.subject), [ctx.sizes.stage, str(meta.grade)].filter(Boolean).join(""), str(meta.title)].filter(Boolean).join("　·　");
  if (foot) s.addText(foot, { x: M, y: FOOT_Y, w: CW - 1, h: 0.28, fontFace: ctx.font, fontSize: 12, color: ctx.theme.muted, margin: 0, valign: "middle", isTextBox: true });
  s.addText(String(ctx.page), { x: W - M - 0.8, y: FOOT_Y, w: 0.8, h: 0.28, fontFace: ctx.font, fontSize: 12, color: ctx.theme.muted, align: "right", valign: "middle", margin: 0, isTextBox: true });
}

function drawCover(s, ctx, slide) {
  const meta = ctx.meta;
  let textW = CW;
  const src = imageSource(slide, ctx);
  if (src && (/^(https?:|data:)/.test(src) || existsSync(src))) {
    // 封面图放在右侧，按区域裁切铺满，文字留在左边
    const rx = 8.0;
    s.addImage({ path: src, x: rx, y: 0.85, sizing: { type: "cover", w: W - M - rx, h: H - 1.7 } });
    textW = rx - M - 0.6;
  } else if (src) ctx.warn(`封面图片 ${slide.image ?? slide.path} 读不到，已改为纯文字封面`);
  const head = [ctx.sizes.stage, str(meta.subject)].filter(Boolean).join(" · ");
  if (head) s.addText(head, { x: M, y: 1.55, w: textW, h: 0.42, fontFace: ctx.font, fontSize: 22, bold: true, color: ctx.theme.coverAccent, charSpacing: 3, margin: 0, valign: "middle", isTextBox: true });
  const title = str(slide.title) || str(meta.title);
  const runs = runsOf(ctx, title);
  drawText(s, ctx, runs, { x: M, y: 2.25, w: textW, size: fitTitle(runs, textW, 2.4, [72, 64, 60, 56, 52, 48, 44, 40], "封面标题", ctx.warn), bold: true, color: ctx.theme.onCover });
  const subtitle = str(slide.subtitle) || [str(meta.unit), str(meta.title) !== title ? str(meta.title) : ""].filter(Boolean).join("　｜　");
  if (subtitle) {
    const subRuns = runsOf(ctx, subtitle);
    drawText(s, ctx, subRuns, { x: M, y: 4.85, w: textW, size: fitSize(subRuns, textW, 1.2, [28, 26, 24, 22, 20], "封面副标题", ctx.warn), color: ctx.theme.onCoverMuted });
  }
  const tail = [str(meta.textbook), [str(meta.grade), str(meta.volume)].join(""), meta.periodNo ? `第 ${meta.periodNo} 课时${Number(meta.periods) > 1 ? `（共 ${meta.periods} 课时）` : ""}` : "", str(meta.teacher) ? `执教：${str(meta.teacher)}` : ""].filter(Boolean).join("　｜　");
  if (tail) s.addText(tail, { x: M, y: H - 1.25, w: textW, h: 0.8, fontFace: ctx.font, fontSize: 18, color: ctx.theme.onCoverMuted, margin: 0, valign: "top", isTextBox: true });
}

function drawSection(s, ctx, slide, no) {
  const accent = mix(ctx.theme.accent, ctx.theme.cover, 0.25);
  s.addText(str(slide.number) || String(no).padStart(2, "0"), { x: M, y: 1.25, w: CW, h: 2.0, fontFace: ctx.font, fontSize: 130, bold: true, color: accent, margin: 0, valign: "middle", isTextBox: true });
  const runs = runsOf(ctx, slide.title);
  drawText(s, ctx, runs, { x: M, y: 3.55, w: CW, size: fitTitle(runs, CW, 1.5, [60, 54, 48, 42, 36], `第 ${ctx.page} 页过渡页标题`, ctx.warn), bold: true, color: ctx.theme.onCover });
  if (str(slide.subtitle)) drawText(s, ctx, runsOf(ctx, slide.subtitle), { x: M, y: 5.35, w: CW, size: 26, color: ctx.theme.onCoverMuted });
}

// 标题优先排成一行（断在词语中间的标题最难看），字号缩到基准的七成左右还放不下，才允许换行
function fitTitle(runs, w, maxH, sizes, where, warn) {
  const single = sizes.find((size) => countLines(runs, w, size) === 1);
  if (single && single >= sizes[0] * 0.68) return single;
  return fitSize(runs, w, maxH, sizes, where, warn);
}

// ---------- 入口 ----------
export async function buildSlides({ pptxgen, design, spec, baseDir, outPath, font, warn, formulas }) {
  const meta = design.meta || {};
  const sizes = stageSizes(meta);
  const theme = themeOf(spec.theme, sizes.stage);
  const pres = new pptxgen();
  pres.layout = "LAYOUT_WIDE";
  pres.title = str(meta.title) || str(meta.lesson);
  pres.subject = "教学课件";
  pres.author = str(meta.teacher) || "K12 课件工坊";
  const ctx = makeContext({ pres, theme, sizes, font: str(spec.font) || font, warn, formulas, baseDir, meta, phases: listOf(design.procedures) });
  const pages = expandPages(spec);
  formulas.prepare(collectFormulas(spec));
  const pageMap = ctx.phases.map(() => [0, 0]);
  let sectionNo = 0;
  pages.forEach((page, i) => {
    const { slide, block, part } = page;
    ctx.page = i + 1;
    ctx.scale = 1;
    const s = pres.addSlide();
    const dark = slide.layout === "cover" || slide.layout === "section";
    s.background = { color: dark ? theme.cover : theme.bg };
    if (slide.layout === "cover") drawCover(s, ctx, slide);
    else if (slide.layout === "section") drawSection(s, ctx, slide, ++sectionNo);
    else {
      const top = drawHeader(s, ctx, slide);
      if (block?.type === "question") questionPage(s, ctx, block, part, top);
      else if (block?.type === "example") examplePage(s, ctx, block, part, top);
      else flowPage(s, ctx, slide, top);
      drawFooter(s, ctx, slide);
    }
    const phase = Number(slide.phase);
    if (Number.isInteger(phase) && pageMap[phase - 1]) {
      const range = pageMap[phase - 1];
      if (!range[0]) range[0] = ctx.page;
      range[1] = ctx.page;
    }
    let notes = str(slide.notes);
    if (block?.type === "question") notes += `\n${part === "ask" ? "【提问页】先让学生独立思考或讨论，再翻到下一页揭晓答案。" : "【答案页】讲评时先请学生说理由，再出示答案和解析。"}`;
    if (block?.type === "example" && slide !== null && part !== "full") notes += `\n${part === "try" ? "【题目页】先让学生读题、尝试，再翻页看解答。" : "【解答页】逐步讲解，每一步说清依据。"}`;
    if (!str(slide.notes) && slide.layout !== "cover") warn(`第 ${ctx.page} 页没有讲稿（notes）：讲稿写教师怎么说、怎么问、预期学生怎么答`);
    s.addNotes(notes || "　");
  });
  await pres.writeFile({ fileName: outPath });
  fixSlideXml(outPath);
  return { pages: pages.length, pageMap: pageMap.map(([a, b]) => (a ? `${a}–${b}` : "")) };
}

// 生成后修两处 XML：段内混排时 pptxgenjs 给每个 run 都写一个 <a:pPr>，PowerPoint 只认第一个，多余的会让整段排版错乱；
// 旧版 pptxgenjs 只写拉丁字体，补上同名的东亚字体，否则中文会回退成主题字体。
function fixSlideXml(file) {
  const files = unzip(readFileSync(file));
  for (const entry of files) {
    if (!/^ppt\/slides\/[^/]+\.xml$/.test(entry.name)) continue;
    let xml = entry.data.toString("utf8");
    xml = xml.replace(/<a:p>([\s\S]*?)<\/a:p>/g, (m, inner) => {
      let first = true;
      return `<a:p>${inner.replace(/<a:pPr\b[^>]*\/>|<a:pPr\b[^>]*>[\s\S]*?<\/a:pPr>/g, (tag) => {
        if (first) { first = false; return tag; }
        return "";
      })}</a:p>`;
    });
    xml = xml.replace(/<a:latin typeface="([^"]*)"[^>]*\/>(?!\s*<a:ea)/g, '<a:latin typeface="$1"/><a:ea typeface="$1"/>');
    // 箭头默认是最小号，投影出来看不清，统一放大一档
    xml = xml.replace(/<(a:(?:tail|head)End type="triangle")\/>/g, '<$1 w="med" len="med"/>');
    entry.data = Buffer.from(xml, "utf8");
  }
  writeFileSync(file, zip(files));
}
