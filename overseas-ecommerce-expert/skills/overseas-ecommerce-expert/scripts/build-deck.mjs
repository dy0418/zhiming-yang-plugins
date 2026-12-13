#!/usr/bin/env node
/**
 * 汇报 PPT 生成器：把 deck JSON（字段见 ../references/deck-guide.md）转成 16:9 的 .pptx。
 *
 * 用法：node build-deck.mjs <spec.json> -o <输出.pptx> [--font <字体>]
 * 依赖：pptxgenjs（未安装时先运行 npm install -g pptxgenjs）。完整示例在 ../references/deck-example.json。
 */
import { createRequire } from "node:module";
import { execSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { inflateRawSync } from "node:zlib";
import { zip } from "./lib/zip.mjs";

const USAGE = "用法：node build-deck.mjs <spec.json> -o <输出.pptx> [--font <字体>]";

// ---------- 命令行 ----------
// 不认识的参数和多余的参数一律报错：悄悄忽略会让调用方以为生效了
const args = (() => {
  const out = { spec: "", output: "", font: "微软雅黑" };
  const argv = process.argv.slice(2);
  let i = 0;
  const value = (flag) => {
    const next = argv[++i];
    if (next === undefined || next.startsWith("-")) {
      console.error(`生成失败：\n  - ${flag} 后面要跟一个值\n${USAGE}`);
      process.exit(1);
    }
    return next;
  };
  for (; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "-o" || a === "--output") out.output = value(a);
    else if (a === "--font") out.font = value(a);
    else if (a === "-h" || a === "--help") out.help = true;
    else if (a.startsWith("-")) {
      console.error(`生成失败：\n  - 不认识的参数 ${a}\n${USAGE}`);
      process.exit(1);
    } else if (!out.spec) out.spec = a;
    else {
      console.error(`生成失败：\n  - 多了一个参数 ${a}：只需要一个 deck JSON 文件\n${USAGE}`);
      process.exit(1);
    }
  }
  return out;
})();
const problems = [];
const warnings = [];
const fail = (messages, lead = "生成失败：") => {
  console.error(lead);
  console.error(messages.map((m) => `  - ${m}`).join("\n"));
  process.exit(1);
};
if (args.help) {
  console.log(`${USAGE}

把报告提炼成 deck JSON 后生成 16:9 的 PPT。页面按 slides 数组的顺序排列，每页一个类型：
封面自动生成；summary 核心结论、kpi 指标卡、table 表格、funnel 漏斗、waterfall 利润瀑布图、
heatmap 敏感性热力图、trend 走势图、roadmap 路线图、actions 行动清单、risks 风险表、sources 数据来源与假设。`);
  process.exit(0);
}
if (!args.spec) fail([USAGE]);
if (!args.output) fail(["请用 -o 指定输出文件（工作区内的绝对路径，文件名用 ASCII）", USAGE]);

// ---------- 文字度量 ----------
const str = (v) => (typeof v === "string" ? v.trim() : v === undefined || v === null ? "" : String(v));
const listOf = (v) => (Array.isArray(v) ? v : []);
const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v)) ? Number(v) : NaN);
const emWidth = (text) => {
  let w = 0;
  for (const ch of String(text)) w += ch.codePointAt(0) >= 0x2e80 ? 1 : ch === " " ? 0.3 : 0.56;
  return w;
};
const countLines = (text, boxW, fontSize) => {
  const cap = Math.max(1, (boxW * 72) / fontSize);
  return String(text).split("\n").reduce((n, line) => n + Math.max(1, Math.ceil((emWidth(line) * 1.05) / cap)), 0);
};
const blockHeight = (text, boxW, fontSize) => (countLines(text, boxW, fontSize) * fontSize * LINE) / 72 + 0.06;
function fitSize(text, boxW, boxH, sizes, where) {
  for (const fontSize of sizes) if (blockHeight(text, boxW, fontSize) <= boxH) return fontSize;
  const min = sizes[sizes.length - 1];
  const room = Math.floor((((boxH - 0.06) * 72) / (min * LINE)) * ((boxW * 72) / min));
  warnings.push(`${where}：文字放不下，已用最小字号 ${min}pt，建议压到 ${room} 字以内`);
  return min;
}
// 标题类文字：优先选一个让每一行（按换行符切分）都不折行的字号
function fitSizeLines(text, boxW, boxH, sizes, where) {
  const lines = String(text).split("\n");
  for (const fontSize of sizes) {
    if (lines.every((line) => countLines(line, boxW, fontSize) === 1) && blockHeight(text, boxW, fontSize) <= boxH) return fontSize;
  }
  return fitSize(text, boxW, boxH, sizes, where);
}
const pctText = (value) => `${(value * 100).toFixed(Math.abs(value) < 0.01 ? 2 : 1)}%`;

// ---------- 读取并校验 spec ----------
let spec;
try {
  spec = JSON.parse(readFileSync(args.spec, "utf8").replace(/^\uFEFF/, ""));
} catch (error) {
  fail([`读取或解析 ${args.spec} 失败：${error.message}`]);
}
const meta = spec && typeof spec.meta === "object" && spec.meta ? spec.meta : {};
const TYPES = ["summary", "kpi", "table", "funnel", "waterfall", "heatmap", "trend", "roadmap", "actions", "risks", "sources"];
if (!str(meta.subject)) problems.push("meta.subject 必填：产品、店铺或项目名称");
if (!str(meta.asOf)) problems.push("meta.asOf 必填：数据截止日期，如 2026-12-13");
if (!str(meta.verdict)) problems.push("meta.verdict 必填：一句话结论，如「有条件可做」「不建议」");
const slidesIn = listOf(spec?.slides);
if (!slidesIn.length) problems.push("slides 至少要有一页");
const slides = [];
slidesIn.forEach((slide, i) => {
  const where = `slides[${i}]`;
  if (!slide || typeof slide !== "object") return problems.push(`${where} 应是对象`);
  if (!TYPES.includes(slide.type)) return problems.push(`${where}.type「${slide.type}」不认识，可用：${TYPES.join("、")}`);
  const need = (condition, message) => {
    if (!condition) problems.push(`${where}（${slide.type}）：${message}`);
  };
  switch (slide.type) {
    case "summary":
      need(listOf(slide.items).length >= 1, "items 至少一条，每条 { lead, text }");
      break;
    case "kpi":
      need(listOf(slide.cards).length >= 1, "cards 至少一张，每张 { label, value }");
      break;
    case "table":
      need(listOf(slide.head).length >= 1, "head 必填：表头数组");
      need(listOf(slide.rows).length >= 1, "rows 至少一行");
      break;
    case "funnel":
      need(listOf(slide.stages).length >= 2, "stages 至少两级，每级 { label, value }");
      listOf(slide.stages).forEach((stage, j) => need(num(stage?.value) > 0, `stages[${j}].value 必须是正数`));
      break;
    case "waterfall":
      need(Number.isFinite(num(slide.start?.value)), "start.value 必须是数字（通常是售价）");
      need(listOf(slide.steps).length >= 1, "steps 至少一项，每项 { label, value }，扣减项 value 为负数");
      listOf(slide.steps).forEach((step, j) => need(Number.isFinite(num(step?.value)), `steps[${j}].value 必须是数字`));
      break;
    case "heatmap": {
      const xs = listOf(slide.x).length, ys = listOf(slide.y).length;
      need(xs >= 2 && ys >= 2, "x、y 至少各两个刻度");
      need(listOf(slide.values).length === ys, `values 应有 ${ys} 行，与 y 的个数一致`);
      listOf(slide.values).forEach((row, j) => need(listOf(row).length === xs, `values[${j}] 应有 ${xs} 个数，与 x 的个数一致`));
      break;
    }
    case "trend":
      need(listOf(slide.categories).length >= 2, "categories 至少两个");
      need(listOf(slide.series).length >= 1, "series 至少一条，每条 { name, values }");
      listOf(slide.series).forEach((series, j) => need(listOf(series?.values).length === listOf(slide.categories).length, `series[${j}].values 的个数应与 categories 一致`));
      break;
    case "roadmap":
      need(listOf(slide.phases).length >= 1, "phases 至少一个，每个 { name, goal, items }");
      break;
    case "actions":
      need(listOf(slide.items).length >= 1, "items 至少一组，每组 { horizon, items }");
      break;
    case "risks":
      need(listOf(slide.items).length >= 1, "items 至少一条，每条 { risk, level, mitigation }");
      break;
    default:
      break;
  }
  slides.push(slide);
});
if (!slides.some((slide) => slide.type === "sources")) warnings.push("没有「数据来源与假设」页（type: sources）：这页说明结论建立在什么之上，汇报前请补上");
if (problems.length) fail(problems);
for (const slide of slides) {
  if (slide.type === "waterfall") {
    const total = num(slide.start.value) + listOf(slide.steps).reduce((sum, step) => sum + num(step.value), 0);
    const declared = num(slide.end?.value);
    if (Number.isFinite(declared) && Math.abs(declared - total) > 1e-6) fail([`waterfall：start 加各项 steps 得 ${total}，与 end.value（${declared}）不一致`]);
  }
}

// ---------- 依赖 ----------
const require = createRequire(import.meta.url);
/** 依次到脚本目录、当前目录、全局 npm 目录里找 pptxgenjs；找不到返回空字符串 */
function loadPptxgen() {
  let npmRoot = "";
  try {
    npmRoot = execSync("npm root -g", { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {}
  const bases = [dirname(fileURLToPath(import.meta.url)), process.cwd(), npmRoot, `${npmRoot}/pptxgenjs`].filter(Boolean);
  for (const base of bases) {
    try {
      return require(require.resolve("pptxgenjs", { paths: [base] }));
    } catch {}
  }
  return "";
}
const pptxgen = loadPptxgen();
if (!pptxgen) fail(["找不到 pptxgenjs。请先运行：npm install -g pptxgenjs"]);

// ---------- 版式与配色 ----------
const LINE = 1.36; // 微软雅黑的行高约为字号的 1.3 倍，这里再留一点余量
const W = 13.33, H = 7.5, M = 0.6, CW = W - 2 * M;
const TOP = 1.72, BOTTOM = 6.82;
const C = {
  bg: "FFFFFF", ink: "16202E", text: "1E293B", muted: "64748B", faint: "94A3B8", line: "CBD5E1", tint: "F1F5F9",
  onDark: "F8FAFC", onDarkMuted: "B8C4D4", darkLine: "334155",
  good: "2A9D8F", bad: "C44536", warn: "C98A14", accent: "1D6FB8", amber: "F2C572",
};
const FONT = args.font;
const reportType = str(meta.reportType) || "报告";
const footerText = `${meta.subject} · ${reportType}　｜　截至 ${meta.asOf}`;
const verdictColor = (value, fallback) => (/不建议|不能做|不可做|放弃|否决|亏损|做不了/.test(value) ? C.bad : /^可做|建议做|值得做|通过/.test(value) ? C.good : fallback);
const levelColor = (level) => (/高/.test(level) ? C.bad : /中/.test(level) ? C.warn : C.muted);

const pres = new pptxgen();
pres.layout = "LAYOUT_WIDE";
pres.title = `${meta.subject} ${reportType}`;
pres.subject = "海外电商全链路专家";
pres.author = str(meta.preparedBy) || "海外电商全链路专家";

let seq = 0;
let pages = 0;
// 行距写成固定磅值（字号 × LINE）：不依赖渲染器找到的字体，中英文混排时 PowerPoint 和 LibreOffice 排出来一致，也和上面估高度的口径一致
const text = (o) => ({ fontFace: FONT, margin: 0, lineSpacing: Math.round((o.fontSize ?? 14) * LINE * 100) / 100, ...o });
const hair = (s, y, x = M, w = CW, color = C.line) => s.addShape(pres.shapes.LINE, { x, y, w, h: 0, line: { color, width: 0.75 } });
const hairV = (s, x, y, h, color = C.line) => s.addShape(pres.shapes.LINE, { x, y, w: 0, h, line: { color, width: 0.75 } });
const box = (s, x, y, w, h, fill) => s.addShape(pres.shapes.RECTANGLE, { x, y, w, h, fill: { color: fill }, line: { type: "none" } });
const label = (s, value, x, y, w, dark = false, align = "left") => s.addText(value, text({ x, y, w, h: 0.26, fontSize: 12, color: dark ? C.onDarkMuted : C.muted, charSpacing: 1, align }));
const put = (s, value, x, y, w, h, sizes, where, extra = {}) => {
  const fontSize = fitSize(value, w, h, sizes, where);
  s.addText(value, text({ x, y, w, h: blockHeight(value, w, fontSize), fontSize, color: C.text, valign: "top", ...extra }));
  return blockHeight(value, w, fontSize);
};
const bullets = (s, lines, x, y, w, h, sizes, where, color = C.text) => {
  const size = fitSize(lines.join(""), w - 0.22, h - (lines.length - 1) * 0.06, sizes, where);
  s.addText(
    lines.map((line, k) => ({ text: line, options: { bullet: { code: "2022", indent: 12 }, breakLine: k < lines.length - 1 } })),
    text({ x, y, w, h, fontSize: size, color, valign: "top", paraSpaceAfter: 3 })
  );
};

function contentSlide(kicker, title, dark = false) {
  const s = pres.addSlide();
  pages += 1;
  seq += 1;
  s.background = { color: dark ? C.ink : C.bg };
  s.addText(`${String(seq).padStart(2, "0")}　${kicker}`, text({ x: M, y: 0.4, w: CW, h: 0.3, fontSize: 13, color: dark ? C.onDarkMuted : C.muted, charSpacing: 1 }));
  const size = fitSize(title, CW, 0.95, [30, 28, 26, 24, 22, 20], `第 ${pages} 页标题`);
  s.addText(title, text({ x: M, y: 0.74, w: CW, h: 0.95, fontSize: size, bold: true, color: dark ? C.onDark : C.ink, valign: "top" }));
  s.addText(footerText, text({ x: M, y: H - 0.48, w: 10.5, h: 0.28, fontSize: 12, color: dark ? C.onDarkMuted : C.muted }));
  s.addText(String(pages), text({ x: W - M - 0.6, y: H - 0.48, w: 0.6, h: 0.28, fontSize: 12, color: dark ? C.onDarkMuted : C.muted, align: "right" }));
  return s;
}

// 通用表格：按可用高度选字号，有余量时把行高撑开；pad 是每行最多加高
function addTable(s, { x, y, colW, head, rows, maxH, sizes = [14, 13, 12], align = [], colorOf, pad = 0, center = false, boldFirst = false }) {
  const cellText = (c) => (typeof c === "string" ? c : c && typeof c === "object" ? String(c.text ?? "") : String(c ?? ""));
  const cellColor = (c, i, j) => {
    if (c && typeof c === "object" && c.color) return c.color;
    if (colorOf) return colorOf(cellText(c), i, j) || (boldFirst && j === 0 ? C.ink : C.text);
    return boldFirst && j === 0 ? C.ink : C.text;
  };
  let size = sizes[sizes.length - 1], heights = [], total = 0;
  for (const candidate of sizes) {
    heights = rows.map((row) => Math.max(...row.map((c, j) => countLines(cellText(c), colW[j] - 0.18, candidate))) * ((candidate * LINE) / 72) + 0.12);
    total = heights.reduce((a, b) => a + b, 0) + 0.44;
    size = candidate;
    if (total <= maxH) break;
  }
  if (total > maxH) warnings.push(`第 ${pages} 页的表格超出可用高度（约 ${total.toFixed(1)} 英寸，可用 ${maxH.toFixed(1)} 英寸），请精简单元格文字`);
  else if (pad) {
    const extra = Math.min(pad, (maxH - total) / Math.max(1, rows.length));
    heights = heights.map((h) => h + extra);
    total += extra * rows.length;
  }
  let top = y;
  if (center) top += Math.max(0, (maxH - total) / 2);
  const border = [{ type: "none" }, { type: "none" }, { type: "solid", pt: 0.75, color: "E2E8F0" }, { type: "none" }];
  const none = [{ type: "none" }, { type: "none" }, { type: "none" }, { type: "none" }];
  const body = rows.map((row, i) =>
    row.map((c, j) => {
      const cell = { text: cellText(c), options: { color: cellColor(c, i, j), bold: (boldFirst && j === 0) || !!(c && typeof c === "object" && c.bold), fill: { color: i % 2 ? "F8FAFC" : "FFFFFF" }, align: align[j] || "left", border } };
      if (c && typeof c === "object" && c.url) {
        cell.options.hyperlink = { url: String(c.url) };
        cell.options.color = C.accent;
      }
      return cell;
    })
  );
  const header = head.map((h) => ({ text: String(h), options: { bold: true, color: C.onDark, fill: { color: C.ink }, border: none } }));
  s.addTable([header, ...body], { x, y: top, w: colW.reduce((a, b) => a + b, 0), colW, rowH: [0.44, ...heights], fontFace: FONT, fontSize: size, valign: "middle", margin: [3, 6, 3, 6], autoPage: false });
  return top + total;
}
const noteLine = (s, note, y) => {
  if (!str(note)) return;
  s.addText(str(note), text({ x: M, y, w: CW, h: 0.5, fontSize: fitSize(str(note), CW, 0.5, [13, 12], "页面底部的说明"), color: C.muted, valign: "top" }));
};

// ---------- 封面 ----------
{
  const s = pres.addSlide();
  pages += 1;
  s.background = { color: C.ink };
  s.addText(`${meta.subject} · ${reportType}`, text({ x: M, y: 0.85, w: 7.8, h: 0.35, fontSize: 16, color: C.onDarkMuted, charSpacing: 2 }));
  const headline = str(meta.headline) || meta.verdict;
  const size = fitSizeLines(headline, 7.7, 3.3, [44, 40, 36, 32, 28, 24], "封面标题");
  s.addText(headline, text({ x: M, y: 1.8, w: 7.7, h: 3.3, fontSize: size, bold: true, color: C.onDark, valign: "top" }));
  const facts = [str(meta.period) ? `数据期间　${str(meta.period)}` : "", `截至 ${meta.asOf}`, str(meta.preparedBy)].filter(Boolean);
  facts.forEach((fact, i) => s.addText(fact, text({ x: M, y: 5.5 + i * 0.4, w: 7.8, h: 0.35, fontSize: 14, color: C.onDarkMuted })));
  s.addText(String(pages), text({ x: W - M - 0.6, y: H - 0.48, w: 0.6, h: 0.28, fontSize: 12, color: C.onDarkMuted, align: "right" }));
  const rx = 9.0, rw = W - M - rx;
  label(s, "结论", rx, 2.0, rw, true);
  const vsize = fitSizeLines(meta.verdict, rw, 2.4, [40, 36, 32, 28, 24, 22, 20], "封面结论");
  s.addText(meta.verdict, text({ x: rx, y: 2.36, w: rw, h: blockHeight(meta.verdict, rw, vsize), fontSize: vsize, bold: true, color: verdictColor(meta.verdict, C.onDark), valign: "top" }));
}

// ---------- 各类页面 ----------
function slideSummary(slide) {
  const s = contentSlide(str(slide.kicker) || "核心结论", str(slide.title) || "一页看懂");
  const lx = M, lw = 3.3, rx = 4.4, rw = W - M - rx, tw = rw - 0.75;
  label(s, "结论", lx, TOP, lw);
  const vsize = fitSizeLines(meta.verdict, lw, 1.8, [34, 30, 28, 26, 24, 22, 20], "核心结论左栏的结论");
  let y = TOP + 0.34 + put(s, meta.verdict, lx, TOP + 0.34, lw, 1.8, [vsize], "核心结论左栏的结论", { bold: true, color: verdictColor(meta.verdict, C.ink) });
  y += 0.22;
  hair(s, y, lx, lw);
  y += 0.22;
  for (const [name, value] of [["数据期间", str(slide.period ?? meta.period)], ["数据截止", `截至 ${meta.asOf}`], ["一句话说明", str(slide.note)]]) {
    if (!value) continue;
    label(s, name, lx, y, lw);
    y += 0.3 + put(s, value, lx, y + 0.3, lw, 1.4, [15, 14, 13, 12], `核心结论左栏「${name}」`);
    y += 0.16;
  }
  const items = listOf(slide.items).slice(0, 5);
  if (listOf(slide.items).length > 5) warnings.push(`核心结论有 ${listOf(slide.items).length} 条，只显示了前 5 条`);
  const rowH = (BOTTOM - TOP) / items.length;
  items.forEach((item, i) => {
    const ry = TOP + i * rowH;
    if (i > 0) hair(s, ry, rx, rw);
    s.addText(String(i + 1).padStart(2, "0"), text({ x: rx, y: ry + 0.12, w: 0.6, h: 0.5, fontSize: 22, bold: true, color: C.faint }));
    const lead = typeof item === "string" ? "" : str(item.lead);
    const body = typeof item === "string" ? String(item).trim() : str(item.text);
    let cy = ry + 0.14;
    if (lead) {
      const size = fitSize(lead, tw, rowH - 0.34, [22, 20, 19, 18, 17, 16, 15], `核心结论 ${i + 1} 的导语`);
      s.addText(lead, text({ x: rx + 0.75, y: cy, w: tw, h: blockHeight(lead, tw, size), fontSize: size, bold: true, color: C.ink }));
      cy += blockHeight(lead, tw, size) + 0.03;
    }
    if (body) {
      const avail = Math.max(0.3, ry + rowH - 0.1 - cy);
      const size = fitSize(body, tw, avail, [18, 17, 16, 15, 14, 13, 12], `核心结论 ${i + 1} 的正文`);
      s.addText(body, text({ x: rx + 0.75, y: cy, w: tw, h: blockHeight(body, tw, size), fontSize: size, color: C.text }));
    }
  });
}

function slideKpi(slide) {
  const s = contentSlide(str(slide.kicker) || "关键指标", str(slide.title) || "关键指标");
  const cards = listOf(slide.cards).slice(0, 6);
  if (listOf(slide.cards).length > 6) warnings.push(`指标卡有 ${listOf(slide.cards).length} 张，只显示了前 6 张`);
  const noteH = str(slide.note) ? 0.75 : 0;
  const cols = cards.length <= 3 ? cards.length : 3;
  const rowsN = Math.ceil(cards.length / cols);
  const gap = 0.25;
  const cw = (CW - gap * (cols - 1)) / cols;
  const ch = Math.min(2.35, (BOTTOM - noteH - TOP - gap * (rowsN - 1)) / rowsN);
  cards.forEach((card, i) => {
    const x = M + (i % cols) * (cw + gap);
    const y = TOP + Math.floor(i / cols) * (ch + gap);
    const tone = card.tone === "good" ? C.good : card.tone === "bad" ? C.bad : card.tone === "warn" ? C.warn : C.ink;
    box(s, x, y, cw, ch, C.tint);
    const padX = 0.24, iw = cw - padX * 2;
    if (str(card.label)) s.addText(str(card.label), text({ x: x + padX, y: y + 0.18, w: iw, h: 0.3, fontSize: fitSize(str(card.label), iw, 0.3, [14, 13, 12], `指标卡「${str(card.label)}」的名称`), color: C.muted }));
    const value = str(card.value);
    const vsize = fitSize(value, iw, 0.95, [42, 38, 34, 30, 26, 22, 20], `指标卡「${str(card.label)}」的数值`);
    s.addText(value, text({ x: x + padX, y: y + 0.52, w: iw, h: blockHeight(value, iw, vsize), fontSize: vsize, bold: true, color: tone, valign: "top" }));
    let cy = y + 0.52 + 0.95;
    if (str(card.delta)) {
      const delta = str(card.delta);
      const dcolor = card.deltaTone === "good" ? C.good : card.deltaTone === "bad" ? C.bad : C.muted;
      s.addText(delta, text({ x: x + padX, y: cy, w: iw, h: 0.28, fontSize: fitSize(delta, iw, 0.28, [14, 13, 12], `指标卡「${str(card.label)}」的变化`), color: dcolor }));
      cy += 0.32;
    }
    if (str(card.note)) put(s, str(card.note), x + padX, cy + 0.04, iw, Math.max(0.3, y + ch - cy - 0.16), [13, 12, 11], `指标卡「${str(card.label)}」的说明`, { color: C.muted });
  });
  noteLine(s, slide.note, BOTTOM - noteH + 0.12);
}

function slideTable(slide) {
  const s = contentSlide(str(slide.kicker) || "明细", str(slide.title) || "明细");
  const head = listOf(slide.head);
  const rows = listOf(slide.rows).map((row) => listOf(row));
  const cellText = (c) => (typeof c === "string" ? c : c && typeof c === "object" ? String(c.text ?? "") : String(c ?? ""));
  // 列宽：给了 colW 就按比例分；没给就按每列最长内容的宽度分（过窄的列保底加宽）
  const weights = listOf(slide.colW).length === head.length
    ? listOf(slide.colW).map(Number)
    : head.map((h, j) => Math.min(40, Math.max(emWidth(h), ...rows.map((row) => emWidth(cellText(row[j] ?? ""))))));
  const floored = weights.map((w) => Math.max(Number.isFinite(w) && w > 0 ? w : 4, 4));
  const colW = floored.map((w) => (CW * w) / floored.reduce((a, b) => a + b, 0));
  const align = listOf(slide.align);
  addTable(s, { x: M, y: TOP, colW, head, rows, maxH: BOTTOM - TOP - (str(slide.note) ? 0.75 : 0), sizes: [15, 14, 13, 12], align, pad: 0.3, center: true, boldFirst: slide.boldFirst !== false });
  noteLine(s, slide.note, BOTTOM - 0.62);
}

function slideFunnel(slide) {
  const s = contentSlide(str(slide.kicker) || "流量漏斗", str(slide.title) || "流量漏斗");
  const stages = listOf(slide.stages).slice(0, 6);
  const noteH = 0.85;
  const avail = BOTTOM - noteH - TOP;
  let barH = 0.46, gapRow = 0.5;
  const need = stages.length * barH + (stages.length - 1) * gapRow;
  if (need > avail) {
    barH *= avail / need;
    gapRow *= avail / need;
  }
  const labelW = 2.5;
  const bx = M + labelW, bw = CW - labelW;
  // 条宽按对数比例：数值往往跨越几个数量级，按真实比例画后面几级会看不见。最大的一级占满，最小的一级占两成。
  const logs = stages.map((stage) => Math.log(num(stage.value)));
  const hi = Math.max(...logs), lo = Math.min(...logs);
  const frac = (value) => (hi === lo ? 1 : 1 - ((hi - Math.log(value)) / (hi - lo)) * 0.8);
  const scaleNote = "条宽按对数比例绘制，每一级之间标的是下一级 ÷ 上一级。";
  stages.forEach((stage, i) => {
    const y = TOP + i * (barH + gapRow);
    const value = num(stage.value);
    const w = Math.max(0.5, bw * frac(value));
    const name = str(stage.label);
    s.addText(name, text({ x: M, y, w: labelW - 0.2, h: barH, fontSize: fitSize(name, labelW - 0.2, barH, [15, 14, 13], `漏斗「${name}」`), bold: true, color: C.ink, align: "right", valign: "middle" }));
    box(s, bx, y, w, barH, i === 0 ? C.ink : C.accent);
    const shown = str(stage.display) || value.toLocaleString("en-US");
    const inside = w > shown.length * 0.14 + 0.5 && Number.isFinite(value);
    s.addText(inside ? ` ${shown}` : shown, text({ x: inside ? bx : bx + w + 0.14, y, w: inside ? w : bw - w, h: barH, fontSize: 14, bold: true, color: inside ? "FFFFFF" : C.ink, align: inside ? "right" : "left", valign: "middle" }));
    if (i < stages.length - 1) {
      const next = stages[i + 1];
      const rate = str(next.rate) || (Number.isFinite(value) && Number.isFinite(num(next.value)) ? pctText(num(next.value) / value) : "");
      const tag = str(next.rateLabel);
      if (rate) s.addText(`↓ ${tag ? `${tag} ` : ""}${rate}`, text({ x: bx, y: y + barH, w: bw, h: gapRow, fontSize: 13, color: C.muted, align: "center", valign: "middle" }));
    }
  });
  const footnote = `${scaleNote}${str(slide.note)}`;
  s.addText(footnote, text({ x: M, y: BOTTOM - noteH + 0.2, w: CW, h: 0.55, fontSize: fitSize(footnote, CW, 0.55, [13, 12], "漏斗页说明"), color: C.muted, valign: "top" }));
}

function slideWaterfall(slide) {
  const s = contentSlide(str(slide.kicker) || "单位利润拆解", str(slide.title) || "每卖出一件，钱花在了哪里");
  const start = { label: str(slide.start?.label) || "售价", value: num(slide.start.value) };
  const bars = [{ label: start.label, from: 0, to: start.value, kind: "total" }];
  let run = start.value;
  for (const step of listOf(slide.steps)) {
    const value = num(step.value);
    bars.push({ label: str(step.label), from: run, to: run + value, kind: value < 0 ? "down" : "up", value });
    run += value;
  }
  bars.push({ label: str(slide.end?.label) || "净利润", from: 0, to: run, kind: "total" });
  const lo = Math.min(0, ...bars.map((b) => Math.min(b.from, b.to)));
  const hi = Math.max(0, ...bars.map((b) => Math.max(b.from, b.to)));
  const noteH = str(slide.note) ? 0.8 : 0;
  const top = TOP + 0.5, bottom = BOTTOM - 1.05 - noteH;
  const yOf = (v) => bottom - ((v - lo) / (hi - lo || 1)) * (bottom - top);
  const slot = CW / bars.length;
  const barW = Math.min(1.3, slot * 0.62);
  const unit = str(slide.unit);
  const shown = (v) => `${v < 0 ? "-" : ""}${Math.abs(v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  if (unit) s.addText(`单位：${unit}`, text({ x: W - M - 4, y: TOP + 0.02, w: 4, h: 0.26, fontSize: 12, color: C.muted, align: "right" }));
  const zeroY = yOf(0);
  hair(s, zeroY, M, CW, C.faint);
  bars.forEach((bar, i) => {
    const x = M + i * slot + (slot - barW) / 2;
    const yTop = yOf(Math.max(bar.from, bar.to));
    const yBottom = yOf(Math.min(bar.from, bar.to));
    const h = Math.max(0.04, yBottom - yTop);
    if (i > 0) hair(s, yOf(bars[i - 1].to), M + (i - 1) * slot + (slot + barW) / 2, slot - barW, C.line);
    box(s, x, yTop, barW, h, bar.kind === "total" ? C.ink : bar.kind === "down" ? "D9705F" : C.good);
    const valueText = shown(bar.kind === "total" ? bar.to : bar.value);
    // 数值标在柱子上方；柱顶贴到绘图区顶端时才标在下面
    const above = yTop - 0.3 >= TOP + 0.02;
    s.addText(valueText, text({ x: x - 0.25, y: above ? yTop - 0.3 : yBottom + 0.04, w: barW + 0.5, h: 0.28, fontSize: 13, bold: true, color: bar.kind === "down" ? C.bad : C.ink, align: "center" }));
    s.addText(bar.label, text({ x: x - 0.3, y: BOTTOM - 0.95 - noteH, w: barW + 0.6, h: 0.8, fontSize: fitSize(bar.label, barW + 0.5, 0.78, [13, 12], `瀑布图「${bar.label}」的标签`), color: C.text, align: "center", valign: "top" }));
  });
  noteLine(s, slide.note, BOTTOM - noteH + 0.12);
}

// 色带：前面的档位是 [上限（不含）, 颜色]，最后一档只写颜色，用于超过前面所有上限的值
const HEAT_BANDS = [[0, "F2B8B5"], [0.1, "FBE0A8"], [0.2, "CFEACF"], "9FD6AE"];
function slideHeatmap(slide) {
  const s = contentSlide(str(slide.kicker) || "敏感性", str(slide.title) || "两个变量一起变，利润还站得住吗");
  const xs = listOf(slide.x), ys = listOf(slide.y);
  const values = listOf(slide.values).map((row) => listOf(row).map(Number));
  const percent = slide.format !== "num";
  const bands = listOf(slide.bands).length >= 2 ? listOf(slide.bands) : HEAT_BANDS;
  const colorOfBand = (band) => String(typeof band === "string" ? band : band[1]);
  const colorOf = (v) => {
    for (const band of bands.slice(0, -1)) if (v < Number(band[0])) return colorOfBand(band);
    return colorOfBand(bands[bands.length - 1]);
  };
  const show = (v) => (percent ? `${(v * 100).toFixed(slide.decimals ? 1 : 0)}%` : String(v));
  const noteH = 0.95;
  const labelW = 2.1, xHeadH = 0.5;
  const x0 = M + labelW, y0 = TOP + xHeadH;
  const legendH = 0.5;
  const cw = (CW - labelW) / xs.length;
  const ch = Math.min(0.8, (BOTTOM - noteH - legendH - y0) / ys.length);
  const gridH = ch * ys.length;
  if (str(slide.yLabel)) s.addText(str(slide.yLabel), text({ x: M, y: y0 - 0.28, w: labelW - 0.2, h: 0.26, fontSize: 12, color: C.muted, align: "right" }));
  if (str(slide.xLabel)) s.addText(str(slide.xLabel), text({ x: x0, y: TOP - 0.28, w: cw * xs.length, h: 0.26, fontSize: 12, color: C.muted }));
  xs.forEach((x, j) => s.addText(str(x), text({ x: x0 + j * cw, y: TOP, w: cw, h: xHeadH - 0.1, fontSize: fitSize(str(x), cw - 0.1, 0.36, [14, 13, 12], `热力图表头「${str(x)}」`), bold: true, color: C.ink, align: "center", valign: "bottom" })));
  ys.forEach((y, i) => {
    s.addText(str(y), text({ x: M, y: y0 + i * ch, w: labelW - 0.2, h: ch, fontSize: fitSize(str(y), labelW - 0.25, ch - 0.04, [14, 13, 12], `热力图行标题「${str(y)}」`), bold: true, color: C.ink, align: "right", valign: "middle" }));
    values[i].forEach((v, j) => {
      box(s, x0 + j * cw + 0.02, y0 + i * ch + 0.02, cw - 0.04, ch - 0.04, colorOf(v));
      s.addText(show(v), text({ x: x0 + j * cw, y: y0 + i * ch, w: cw, h: ch, fontSize: fitSize(show(v), cw - 0.1, ch - 0.06, [15, 14, 13], "热力图单元格"), bold: true, color: C.ink, align: "center", valign: "middle" }));
    });
  });
  const names = listOf(slide.bandLabels).map(str);
  let lx = x0;
  const legendY = y0 + gridH + 0.14;
  bands.forEach((band, k) => {
    const color = colorOfBand(band);
    box(s, lx, legendY + 0.07, 0.14, 0.14, color);
    const name = names[k] || (percent ? (k === 0 ? "亏损" : `${pctText(Number(bands[k - 1][0]))} 以上`) : `档位 ${k + 1}`);
    s.addText(name, text({ x: lx + 0.22, y: legendY, w: 1.9, h: 0.28, fontSize: 12, color: C.muted }));
    lx += 0.42 + Math.min(1.9, emWidth(name) * 0.18 + 0.2);
  });
  s.addText(str(slide.note) || (percent ? "单元格是净利率，红色为亏损。只反映单位经济，不预测销量。" : ""), text({ x: M, y: BOTTOM - 0.62, w: CW, h: 0.5, fontSize: fitSize(str(slide.note) || (percent ? "单元格是净利率，红色为亏损。只反映单位经济，不预测销量。" : ""), CW, 0.5, [13, 12], "热力图说明"), color: C.muted, valign: "top" }));
}

function slideTrend(slide) {
  const s = contentSlide(str(slide.kicker) || "走势", str(slide.title) || "走势");
  const cats = listOf(slide.categories).map(str);
  const series = listOf(slide.series).map((se) => ({ name: str(se.name) || "系列", labels: cats, values: listOf(se.values).map(Number) }));
  const noteH = str(slide.note) ? 0.8 : 0;
  s.addChart(slide.kind === "bar" ? pres.charts.BAR : pres.charts.LINE, series, {
    x: M, y: TOP - 0.15, w: CW, h: BOTTOM - TOP + 0.15 - noteH,
    showLegend: series.length > 1, legendPos: "b", legendFontFace: FONT, legendFontSize: 12,
    chartColors: [C.ink, C.good, C.warn, C.bad, C.accent],
    chartArea: { fill: { color: C.bg } }, plotArea: { fill: { color: C.bg } },
    catAxisLabelFontFace: FONT, catAxisLabelFontSize: 12, valAxisLabelFontFace: FONT, valAxisLabelFontSize: 12,
    valAxisLabelFormatCode: str(slide.axisFormat) || "#,##0",
    valGridLine: { style: "solid", color: "E2E8F0", size: 0.75 }, catGridLine: { style: "none" },
    lineSize: 2.5, lineDataSymbol: "circle", lineDataSymbolSize: 7, barGapWidthPct: 70,
    showValue: false, showTitle: false,
  });
  noteLine(s, slide.note, BOTTOM - noteH + 0.12);
}

function slideRoadmap(slide) {
  const s = contentSlide(str(slide.kicker) || "路线图", str(slide.title) || "接下来分几步走");
  const phases = listOf(slide.phases).slice(0, 4);
  if (listOf(slide.phases).length > 4) warnings.push(`路线图有 ${listOf(slide.phases).length} 个阶段，只显示了前 4 个`);
  const noteH = str(slide.note) ? 0.75 : 0;
  const top = TOP, gap = 0.32, cw = (CW - gap * (phases.length - 1)) / phases.length, ch = BOTTOM - noteH - top;
  phases.forEach((phase, i) => {
    const x = M + i * (cw + gap);
    box(s, x, top, cw, 0.52, i === 0 ? C.ink : "334155");
    const name = str(phase.name) || `阶段 ${i + 1}`;
    s.addText(name, text({ x: x + 0.18, y: top, w: cw - 0.36, h: 0.52, fontSize: fitSize(name, cw - 0.36, 0.5, [17, 16, 15, 14, 13], `路线图阶段「${name}」`), bold: true, color: C.onDark, valign: "middle" }));
    let y = top + 0.72;
    const goal = str(phase.goal);
    if (goal) {
      const size = fitSize(goal, cw, 0.95, [15, 14, 13], `阶段「${name}」的目标`);
      s.addText(goal, text({ x, y, w: cw, h: blockHeight(goal, cw, size), fontSize: size, bold: true, color: C.ink, valign: "top" }));
      y += blockHeight(goal, cw, size) + 0.2;
    }
    const lines = listOf(phase.items).map((item) => str(item)).filter(Boolean);
    if (lines.length) bullets(s, lines, x, y, cw, top + ch - y, [14, 13, 12], `阶段「${name}」的事项`);
  });
  noteLine(s, slide.note, BOTTOM - noteH + 0.12);
}

function slideActions(slide) {
  const s = contentSlide(str(slide.kicker) || "行动清单", str(slide.title) || "现在该做什么");
  const verdict = str(slide.verdict);
  const redlines = listOf(slide.redlines).map((r) => str(r)).filter(Boolean);
  let top = TOP;
  if (verdict) {
    box(s, 0, top - 0.04, W, 0.72, C.tint);
    s.addText(verdict, text({ x: M, y: top - 0.04, w: CW, h: 0.72, fontSize: fitSize(verdict, CW, 0.62, [18, 17, 16, 15, 14], "行动页的判断"), bold: true, color: C.ink, valign: "middle" }));
    top += 0.94;
  }
  const redH = redlines.length ? 1.0 : 0;
  const items = listOf(slide.items).slice(0, 5);
  if (listOf(slide.items).length > 5) warnings.push(`行动清单有 ${listOf(slide.items).length} 组，只显示了前 5 组`);
  const rowH = (BOTTOM - top - (redH ? redH + 0.18 : 0)) / items.length;
  items.forEach((item, i) => {
    const y = top + i * rowH;
    if (i > 0) hair(s, y);
    const horizon = str(item.horizon) || `第 ${i + 1} 步`;
    s.addText(horizon, text({ x: M, y, w: 2.5, h: rowH, fontSize: fitSize(horizon, 2.5, rowH - 0.2, [17, 16, 15, 14], "行动的时间档"), bold: true, color: C.ink, valign: "middle" }));
    bullets(s, listOf(item.items).map((t) => str(t)).filter(Boolean), M + 2.7, y, W - M - (M + 2.7), rowH, [15, 14, 13, 12], `「${horizon}」的行动`, );
  });
  if (redlines.length) {
    const ry = BOTTOM - redH;
    s.addShape(pres.shapes.RECTANGLE, { x: M, y: ry, w: CW, h: redH, fill: { color: "FFFFFF" }, line: { color: C.bad, width: 1 } });
    s.addText("红线", text({ x: M + 0.2, y: ry, w: 0.8, h: redH, fontSize: 15, bold: true, color: C.bad, valign: "middle" }));
    const body = redlines.join("；");
    s.addText(body, text({ x: M + 1.05, y: ry + 0.1, w: CW - 1.25, h: redH - 0.2, fontSize: fitSize(body, CW - 1.25, redH - 0.24, [14, 13, 12], "红线说明"), color: C.text, valign: "middle" }));
  }
}

function slideRisks(slide) {
  const s = contentSlide(str(slide.kicker) || "风险", str(slide.title) || "最大的几个风险和应对");
  const items = listOf(slide.items).slice(0, 8);
  if (listOf(slide.items).length > 8) warnings.push(`风险表有 ${listOf(slide.items).length} 行，只显示了前 8 行`);
  const rows = items.map((item) => [str(item.risk), str(item.level), str(item.mitigation)]);
  addTable(s, {
    x: M, y: TOP, colW: [4.4, 1.2, 6.53], head: ["风险", "等级", "应对措施"], rows,
    maxH: BOTTOM - TOP - (str(slide.note) ? 0.7 : 0), sizes: [15, 14, 13], align: ["left", "center", "left"], pad: 0.3, boldFirst: true,
    colorOf: (t, i, j) => (j === 1 ? levelColor(t) : undefined),
  });
  noteLine(s, slide.note, BOTTOM - 0.58);
}

function slideSources(slide) {
  const s = contentSlide(str(slide.kicker) || "数据来源与假设", str(slide.title) || "这份结论建立在什么之上", true);
  const lx = M, lw = 5.5, rx = 7.1, rw = W - M - rx;
  const join = (v) => listOf(v).map((t) => str(t)).filter(Boolean).join("\n");
  const block = (x, y, w, name, body, color, sizes = [15, 14, 13, 12]) => {
    if (!body) return y;
    label(s, name, x, y, w, true);
    const size = fitSize(body, w, 1.6, sizes, `数据来源页「${name}」`);
    const h = blockHeight(body, w, size);
    s.addText(body, text({ x, y: y + 0.3, w, h, fontSize: size, color, valign: "top" }));
    hair(s, y + 0.3 + h + 0.16, x, w, C.darkLine);
    return y + 0.3 + h + 0.4;
  };
  let ly = block(lx, TOP, lw, "依据了什么", [str(slide.method), ...listOf(slide.verified).map((t) => str(t)).filter(Boolean).map((t) => `· ${t}`)].filter(Boolean).join("\n"), C.onDark);
  block(lx, ly, lw, "计算与口径", join(slide.basis), C.onDarkMuted);
  let ry = block(rx, TOP, rw, "待核实（引用前请复核）", join(slide.pending), C.amber);
  block(rx, ry, rw, "假设与估算", join(slide.assumptions), C.onDarkMuted);
}

for (const slide of slides) {
  const builders = { summary: slideSummary, kpi: slideKpi, table: slideTable, funnel: slideFunnel, waterfall: slideWaterfall, heatmap: slideHeatmap, trend: slideTrend, roadmap: slideRoadmap, actions: slideActions, risks: slideRisks, sources: slideSources };
  builders[slide.type](slide);
}

// ---------- 中文字体补丁 ----------
// pptxgenjs 只写拉丁字体（a:latin），中文会回退成主题字体；这里给每处拉丁字体补上同名的东亚字体（a:ea）。
function readZip(file) {
  const buf = readFileSync(file);
  let end = -1;
  for (let i = buf.length - 22; i >= 0; i -= 1) if (buf.readUInt32LE(i) === 0x06054b50) {
    end = i;
    break;
  }
  if (end < 0) throw new Error("找不到 ZIP 的中央目录");
  const count = buf.readUInt16LE(end + 10);
  let at = buf.readUInt32LE(end + 16);
  const entries = [];
  for (let i = 0; i < count; i += 1) {
    const method = buf.readUInt16LE(at + 10);
    const packed = buf.readUInt32LE(at + 20);
    const nameLength = buf.readUInt16LE(at + 28);
    const extraLength = buf.readUInt16LE(at + 30);
    const commentLength = buf.readUInt16LE(at + 32);
    const local = buf.readUInt32LE(at + 42);
    const name = buf.subarray(at + 46, at + 46 + nameLength).toString("utf8");
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const data = buf.subarray(start, start + packed);
    entries.push({ name, data: method === 8 ? inflateRawSync(data) : data });
    at += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}
function patchEastAsianFont(file) {
  const entries = readZip(file);
  const pattern = /<a:latin typeface="([^"]*)"\s*\/>(?!\s*<a:ea)/g;
  let patched = 0;
  for (const entry of entries) {
    if (!/^ppt\/(slides|notesSlides|charts)\/[^/]+\.xml$/.test(entry.name)) continue;
    const before = entry.data.toString("utf8");
    const after = before.replace(pattern, (m, face) => `<a:latin typeface="${face}"/><a:ea typeface="${face}"/>`);
    if (after !== before) {
      entry.data = Buffer.from(after, "utf8");
      patched += 1;
    }
  }
  writeFileSync(file, zip(entries));
  return patched;
}

const output = resolve(args.output);
mkdirSync(dirname(output), { recursive: true });
await pres.writeFile({ fileName: output });
const patched = patchEastAsianFont(output);
console.log(`已生成：${output}（${pages} 页，中文字体已补到 ${patched} 个部件）`);
for (const message of warnings) console.log(`提示：${message}`);
