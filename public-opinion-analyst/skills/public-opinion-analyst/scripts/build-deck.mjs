#!/usr/bin/env node
/**
 * 舆情报告 PPT 生成器：把 deck JSON（字段见 ../references/deck-guide.md）转成 16:9 的 .pptx。
 *
 * 用法：node build-deck.mjs <spec.json> [-o <输出.pptx>] [--font <字体>] [--no-font-patch]
 * 依赖：pptxgenjs（未安装时先运行 npm install -g pptxgenjs）。
 */
import { createRequire } from "node:module";
import { execSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const args = parseArgs(process.argv.slice(2));
const problems = [];
const warnings = [];

function parseArgs(argv) {
  const out = { spec: "", output: "", font: "微软雅黑", fontPatch: true };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "-o" || a === "--output") out.output = argv[++i] ?? "";
    else if (a === "--font") out.font = argv[++i] ?? out.font;
    else if (a === "--no-font-patch") out.fontPatch = false;
    else if (!a.startsWith("-") && !out.spec) out.spec = a;
  }
  return out;
}

function fail(messages) {
  console.error("生成失败：");
  console.error(messages.map((m) => `  - ${m}`).join("\n"));
  process.exit(1);
}

function loadDeps() {
  let npmRoot = "";
  try {
    npmRoot = execSync("npm root -g", { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {}
  const here = dirname(fileURLToPath(import.meta.url));
  const bases = [here, process.cwd(), npmRoot, `${npmRoot}/pptxgenjs`].filter(Boolean);
  const find = (name) => {
    for (const base of bases) {
      try {
        return require.resolve(name, { paths: [base] });
      } catch {}
    }
    return "";
  };
  const pptxEntry = find("pptxgenjs");
  if (!pptxEntry) fail(["找不到 pptxgenjs。请先运行：npm install -g pptxgenjs"]);
  const jszipEntry = find("jszip");
  return { pptxgen: require(pptxEntry), JSZip: jszipEntry ? require(jszipEntry) : null };
}

// ---------- 版式与配色 ----------
const W = 13.33, H = 7.5, M = 0.6, CW = W - 2 * M;
const TOP = 1.72, BOTTOM = 6.82;
const LINE = 1.36; // 微软雅黑的行高约为字号的 1.3 倍，这里再留一点余量
const C = {
  bg: "FFFFFF", ink: "16202E", text: "1E293B", muted: "64748B", faint: "94A3B8",
  line: "CBD5E1", tint: "F1F5F9", onDark: "F8FAFC", onDarkMuted: "B8C4D4", darkLine: "334155",
  pos: "2A9D8F", neg: "C44536", neu: "94A3B8", amber: "F2C572", link: "1D6FB8",
};
const LEVELS = {
  red: { label: "红色", grade: "Ⅰ级", color: "D64533" },
  orange: { label: "橙色", grade: "Ⅱ级", color: "E8802A" },
  yellow: { label: "黄色", grade: "Ⅲ级", color: "D4A017" },
  blue: { label: "蓝色", grade: "Ⅳ级", color: "3B82C4" },
};
const levelFromScore = (total) => (total >= 14 ? "red" : total >= 9 ? "orange" : total >= 5 ? "yellow" : "blue");
const DIMS = ["声量与增速", "媒体与平台层级", "负面情感烈度", "议题敏感度", "扩散与行动化", "持续与再生能力"];
const KIND_COLOR = { background: C.neu, first: C.ink, peak: "", response: C.pos, other: "475569" };

// ---------- 文字度量：估行数、选字号 ----------
const str = (v) => (typeof v === "string" ? v.trim() : "");
const listOf = (v) => (Array.isArray(v) ? v : []);
const emWidth = (text) => {
  let w = 0;
  for (const ch of String(text)) w += ch.codePointAt(0) >= 0x2E80 ? 1 : ch === " " ? 0.3 : 0.56;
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
  const room = Math.floor(((boxH - 0.06) * 72) / (min * LINE)) * Math.floor((boxW * 72) / min);
  warnings.push(`${where}：文字放不下，已用最小字号 ${min}pt，建议压到 ${room} 字以内`);
  return min;
}
const stanceColor = (t) => (/负面|抵制|批评|偏负/.test(t) ? C.neg : /正面|支持|偏正/.test(t) ? C.pos : C.muted);
// 标题类文字：优先选一个让每一行（按换行符切分）都不折行的字号
function fitSizeLines(text, boxW, boxH, sizes, where) {
  const lines = String(text).split("\n");
  for (const fontSize of sizes) {
    if (lines.every((line) => countLines(line, boxW, fontSize) === 1) && blockHeight(text, boxW, fontSize) <= boxH) return fontSize;
  }
  return fitSize(text, boxW, boxH, sizes, where);
}

// ---------- 读取并校验 spec ----------
if (!args.spec) fail(["用法：node build-deck.mjs <spec.json> [-o <输出.pptx>]"]);
let spec;
try {
  spec = JSON.parse(readFileSync(args.spec, "utf8").replace(/^\uFEFF/, ""));
} catch (error) {
  fail([`读取或解析 ${args.spec} 失败：${error.message}`]);
}

const meta = (spec && typeof spec.meta === "object" && spec.meta) || {};
const riskIn = (spec && typeof spec.risk === "object" && spec.risk) || {};
if (!str(meta.subject)) problems.push("meta.subject 必填：分析对象，如「小米」");
if (!str(meta.asOf)) problems.push("meta.asOf 必填：截止时间，如 2026-12-12");
if (!LEVELS[riskIn.level]) problems.push("risk.level 必填，取 red、orange、yellow、blue 之一");
if (!listOf(spec?.summary?.items).length) problems.push("summary.items 必填：3 到 5 条核心结论");
if (!str(spec?.sources?.notCovered)) problems.push("sources.notCovered 必填：没覆盖到哪些平台");
const scores = listOf(riskIn.scores).length
  ? listOf(riskIn.scores).map((item, i) => {
      const o = typeof item === "number" ? { score: item } : item && typeof item === "object" ? item : {};
      const value = Number(o.score);
      if (!Number.isInteger(value) || value < 0 || value > 3) problems.push(`risk.scores[${i}] 必须是 0 到 3 的整数`);
      return { dim: str(o.dim) || DIMS[i] || `维度 ${i + 1}`, score: Number.isInteger(value) ? Math.min(3, Math.max(0, value)) : 0, note: str(o.note), estimated: o.estimated === true };
    })
  : null;
if (scores && scores.length !== 6) problems.push("risk.scores 需要 6 个维度（见 methodology.md 的评分表）");
if (problems.length) fail(problems);

const sum = scores ? scores.reduce((n, d) => n + d.score, 0) : Number(riskIn.score) || 0;
const declared = Number(riskIn.score);
if (declared && scores && declared !== sum) fail([`risk.score（${declared}）与各维度得分之和（${sum}）不一致`]);
const risk = {
  level: riskIn.level,
  score: sum,
  max: Number(riskIn.max) || 18,
  trend: str(riskIn.trend),
  confidence: str(riskIn.confidence),
  confidenceNote: str(riskIn.confidenceNote),
  subject: str(riskIn.subject),
  upgradeNote: str(riskIn.upgradeNote),
};
const level = LEVELS[risk.level];
KIND_COLOR.peak = level.color;
const implied = levelFromScore(risk.score);
if (scores && implied !== risk.level && !risk.upgradeNote) {
  warnings.push(`按总分 ${risk.score} 应为${LEVELS[implied].label}，与 risk.level（${level.label}）不一致；如因升级条款调整，请在 risk.upgradeNote 里写明`);
}

const { pptxgen, JSZip } = loadDeps();
const FONT = args.font;
const pres = new pptxgen();
pres.layout = "LAYOUT_WIDE";
pres.title = `${meta.subject} 舆情${str(meta.reportType) || "报告"}`;
pres.subject = "舆情分析报告";
pres.author = str(meta.preparedBy) || "舆情分析专家";

let seq = 0;
let pages = 0;
const text = (o) => ({ fontFace: FONT, margin: 0, ...o });
const hair = (s, y, x = M, w = CW, color = C.line) => s.addShape(pres.shapes.LINE, { x, y, w, h: 0, line: { color, width: 0.75 } });
const hairV = (s, x, y, h, color = C.line) => s.addShape(pres.shapes.LINE, { x, y, w: 0, h, line: { color, width: 0.75 } });
const box = (s, x, y, w, h, fill) => s.addShape(pres.shapes.RECTANGLE, { x, y, w, h, fill: { color: fill }, line: { type: "none" } });
const band = (s, y, h) => box(s, 0, y, W, h, C.tint);

function contentSlide(kicker, title, dark = false) {
  const s = pres.addSlide();
  pages += 1;
  seq += 1;
  s.background = { color: dark ? C.ink : C.bg };
  s.addText(`${String(seq).padStart(2, "0")}　${kicker}`, text({ x: M, y: 0.4, w: CW, h: 0.3, fontSize: 13, color: dark ? C.onDarkMuted : C.muted, charSpacing: 1 }));
  const size = fitSize(title, CW, 0.95, [32, 30, 28, 26, 24, 22, 20], `第 ${pages} 页标题`);
  s.addText(title, text({ x: M, y: 0.74, w: CW, h: 0.95, fontSize: size, bold: true, color: dark ? C.onDark : C.ink, valign: "top" }));
  s.addText(`${meta.subject} · 舆情${str(meta.reportType) || "报告"}　｜　截至 ${meta.asOf}`, text({ x: M, y: H - 0.48, w: 9, h: 0.28, fontSize: 12, color: dark ? C.onDarkMuted : C.muted }));
  s.addText(String(pages), text({ x: W - M - 0.6, y: H - 0.48, w: 0.6, h: 0.28, fontSize: 12, color: dark ? C.onDarkMuted : C.muted, align: "right" }));
  return s;
}
const label = (s, value, x, y, w, dark = false) => s.addText(value, text({ x, y, w, h: 0.26, fontSize: 12, color: dark ? C.onDarkMuted : C.muted, charSpacing: 1 }));

// 1 封面
{
  const s = pres.addSlide();
  pages += 1;
  s.background = { color: C.ink };
  s.addText(`${meta.subject} · 舆情${str(meta.reportType) || "报告"}`, text({ x: M, y: 0.85, w: 7.8, h: 0.35, fontSize: 16, color: C.onDarkMuted, charSpacing: 3 }));
  const headline = meta.headline || "舆情研判";
  const size = fitSizeLines(headline, 7.7, 3.3, [44, 40, 36, 32, 28, 24], "封面标题");
  s.addText(headline, text({ x: M, y: 1.8, w: 7.7, h: 3.3, fontSize: size, bold: true, color: C.onDark, valign: "top" }));
  s.addText(`报告期间　${str(meta.period) || "近 7 天"}`, text({ x: M, y: 5.55, w: 7.8, h: 0.35, fontSize: 15, color: C.onDarkMuted }));
  s.addText(`截至 ${meta.asOf}　｜　研判置信度 ${risk.confidence || "未标注"}`, text({ x: M, y: 5.95, w: 7.8, h: 0.35, fontSize: 15, color: C.onDarkMuted }));
  if (str(meta.preparedBy)) s.addText(meta.preparedBy, text({ x: M, y: 6.6, w: 7.8, h: 0.35, fontSize: 13, color: C.onDarkMuted }));
  const rx = 9.1, rw = W - M - rx;
  label(s, "风险等级", rx, 1.95, rw, true);
  s.addText(level.label, text({ x: rx, y: 2.3, w: rw, h: 1.35, fontSize: 72, bold: true, color: level.color }));
  s.addText(`${level.grade}　${risk.score} / ${risk.max} 分`, text({ x: rx, y: 3.72, w: rw, h: 0.45, fontSize: 22, color: C.onDark }));
  hair(s, 4.42, rx, rw, C.darkLine);
  label(s, "趋势", rx, 4.6, rw, true);
  s.addText(risk.trend || "未标注", text({ x: rx, y: 4.9, w: rw, h: 0.85, fontSize: fitSize(risk.trend || "未标注", rw, 0.85, [20, 18, 16, 14], "封面趋势"), color: C.onDark }));
}

// 2 核心结论
{
  const section = spec.summary || {};
  const s = contentSlide("核心结论", str(section.title) || "一页看懂当前局面");
  const lx = M, lw = 3.3, top = TOP, ch = BOTTOM - top;
  label(s, "风险等级", lx, top, lw);
  s.addText(level.label, text({ x: lx, y: top + 0.3, w: lw, h: 1.1, fontSize: 56, bold: true, color: level.color }));
  s.addText(`${level.grade}　${risk.score} / ${risk.max} 分`, text({ x: lx, y: top + 1.42, w: lw, h: 0.4, fontSize: 19, color: C.ink }));
  hair(s, top + 1.98, lx, lw);
  const rows = [["趋势", risk.trend], ["研判置信度", risk.confidence], ["评级对象", risk.subject]].filter((r) => r[1]);
  let y = top + 2.12;
  for (const [name, value] of rows) {
    label(s, name, lx, y, lw);
    const size = fitSize(value, lw, 0.62, [17, 16, 15, 14], `核心结论左栏「${name}」`);
    s.addText(value, text({ x: lx, y: y + 0.26, w: lw, h: blockHeight(value, lw, size), fontSize: size, color: C.text }));
    y += 0.26 + blockHeight(value, lw, size) + 0.14;
  }
  if (risk.confidenceNote) {
    const note = `置信度说明：${risk.confidenceNote}`;
    if (blockHeight(note, lw, 12) <= BOTTOM - y) s.addText(note, text({ x: lx, y, w: lw, h: blockHeight(note, lw, 12), fontSize: 12, color: C.muted }));
    else warnings.push("核心结论左栏放不下「置信度说明」，请缩短 risk.subject 或 risk.confidenceNote");
  }
  const rx = 4.4, rw = W - M - rx, tw = rw - 0.75;
  const items = listOf(section.items).slice(0, 5);
  const rowH = ch / items.length;
  items.forEach((item, i) => {
    const ry = top + i * rowH;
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

// 3 关键时间线
if (listOf(spec.timeline?.items).length >= 2) {
  const section = spec.timeline;
  const items = listOf(section.items);
  const s = contentSlide("传播分析", str(section.title) || "关键时间线");
  if (items.length > 10) warnings.push(`时间线有 ${items.length} 个节点，超过 10 个会显得拥挤`);
  let lx = M;
  for (const [kind, name] of [["first", "首发"], ["peak", "引爆"], ["response", "主体方回应"], ["background", "背景"]]) {
    s.addShape(pres.shapes.OVAL, { x: lx, y: 1.78, w: 0.13, h: 0.13, fill: { color: KIND_COLOR[kind] }, line: { type: "none" } });
    s.addText(name, text({ x: lx + 0.2, y: 1.7, w: 1.3, h: 0.3, fontSize: 12, color: C.muted }));
    lx += 1.55;
  }
  const step = CW / items.length, axisY = 4.15;
  hair(s, axisY);
  items.forEach((item, i) => {
    const kind = item && KIND_COLOR[item.kind] ? item.kind : "other";
    const cx = M + step * (i + 0.5);
    const above = i % 2 === 0;
    const boxH = above ? axisY - 0.5 - 2.08 : BOTTOM - axisY - 0.5;
    const by = above ? axisY - 0.5 - boxH : axisY + 0.5;
    const bw = step - 0.12, bx = cx - bw / 2;
    s.addShape(pres.shapes.LINE, { x: cx, y: above ? axisY - 0.42 : axisY + 0.1, w: 0, h: 0.32, line: { color: C.line, width: 0.75 } });
    s.addShape(pres.shapes.OVAL, { x: cx - 0.09, y: axisY - 0.09, w: 0.18, h: 0.18, fill: { color: KIND_COLOR[kind] }, line: { type: "none" } });
    const date = str(item.date), name = str(item.label), source = str(item.source);
    const runs = [{ text: date, options: { bold: true, fontSize: 13, color: kind === "background" ? C.muted : C.ink, breakLine: true } }];
    const size = fitSize(name, bw, boxH - (source ? 0.3 : 0) - 0.34, items.length >= 7 ? [13, 12] : [14, 13, 12], `时间线节点「${date}」`);
    runs.push({ text: name, options: { fontSize: size, color: C.text, breakLine: !!source } });
    if (source) runs.push({ text: source, options: { fontSize: 12, color: C.muted } });
    s.addText(runs, text({ x: bx, y: by, w: bw, h: boxH, valign: above ? "bottom" : "top", paraSpaceAfter: 2 }));
  });
}

// 4 通用表格：按可用高度选字号，有余量时把行高撑开；pad 是每行最多加高，center 让表格在可用区域内垂直居中
function addTable(s, { x, y, colW, head, rows, maxH, sizes = [14, 13, 12], align = [], colorOf, pad = 0, center = false }) {
  const cellText = (c) => (typeof c === "string" ? c : c && typeof c === "object" ? String(c.text ?? "") : String(c ?? ""));
  let size = sizes[sizes.length - 1], heights = [], total = 0;
  for (const candidate of sizes) {
    heights = rows.map((row) => Math.max(...row.map((c, j) => countLines(cellText(c), colW[j] - 0.18, candidate))) * candidate * LINE / 72 + 0.12);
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
  const make = (c, extra) => {
    const cell = { text: cellText(c), options: { ...extra, border } };
    if (c && typeof c === "object" && c.url) {
      cell.options.hyperlink = { url: String(c.url) };
      cell.options.color = C.link;
    }
    return cell;
  };
  const body = rows.map((row, i) => row.map((c, j) => make(c, { color: colorOf ? colorOf(cellText(c), i, j) : C.text, fill: { color: i % 2 ? "F8FAFC" : "FFFFFF" }, align: align[j] || "left" })));
  const header = head.map((h) => ({ text: h, options: { bold: true, color: C.onDark, fill: { color: C.ink }, border: none } }));
  s.addTable([header, ...body], { x, y: top, w: colW.reduce((a, b) => a + b, 0), colW, rowH: [0.44, ...heights], fontFace: FONT, fontSize: size, valign: "middle", margin: [3, 6, 3, 6], autoPage: false });
  return top + total;
}

// 5 议题全景
if (listOf(spec.topics?.items).length) {
  const section = spec.topics;
  const s = contentSlide("议题分析", str(section.title) || "议题全景");
  const colW = [2.7, 1.1, 1.25, 1.3, 5.78];
  const rows = listOf(section.items).map((t) => [str(t.name), str(t.type), str(t.heat), str(t.stance), str(t.view)]);
  const note = str(section.note);
  const tableEnd = addTable(s, { x: M, y: TOP, colW, head: ["议题", "类型", "热度", "倾向", "代表观点"], rows, maxH: BOTTOM - TOP - (note ? 1.25 : 0), sizes: [16, 15, 14, 13, 12], pad: 0.5, align: ["left", "left", "center", "center", "left"], colorOf: (t, i, j) => (j === 3 ? stanceColor(t) : j === 0 ? C.ink : C.text) });
  if (note) {
    const ny = tableEnd + 0.28, nw = W - M - (M + 1.5);
    s.addText("演变与漂移", text({ x: M, y: ny, w: 1.4, h: 0.6, fontSize: 14, bold: true, color: C.ink }));
    const size = fitSize(note, nw, 0.9, [14, 13, 12], "议题演变说明");
    s.addText(note, text({ x: M + 1.5, y: ny, w: nw, h: blockHeight(note, nw, size), fontSize: size, color: C.text }));
  }
}

// 6 网民情感
if (spec.sentiment && typeof spec.sentiment === "object" && (str(spec.sentiment.verdict) || listOf(spec.sentiment.quotes).length || Number(spec.sentiment.n) >= 30)) {
  const section = spec.sentiment;
  const s = contentSlide("情感分析", str(section.title) || "网民情感");
  let top = TOP;
  const n = Number(section.n) || 0;
  const parts = [["positive", "正面", C.pos], ["neutral", "中性", C.neu], ["negative", "负面", C.neg]].map(([key, name, color]) => ({ name, color, count: Number(section[key]) || 0 }));
  if (n >= 30) {
    const bx = M, bw = CW, bh = 0.62;
    let x = bx;
    for (const part of parts) {
      const w = part.count ? (bw * part.count) / n : 0;
      if (!w) continue;
      box(s, x, top + 0.36, w, bh, part.color);
      if (w > 1.1) s.addText(`${part.name} ${part.count}`, text({ x, y: top + 0.36, w, h: bh, fontSize: 15, bold: true, color: "FFFFFF", align: "center", valign: "middle" }));
      x += w;
    }
    s.addText(`可判定倾向的原创内容 n = ${n} 条`, text({ x: bx, y: top, w: bw, h: 0.3, fontSize: 13, color: C.muted }));
    let legendX = bx;
    for (const part of parts) {
      box(s, legendX, top + 1.14, 0.13, 0.13, part.color);
      s.addText(`${part.name} ${part.count}`, text({ x: legendX + 0.22, y: top + 1.06, w: 1.7, h: 0.3, fontSize: 13, color: C.text }));
      legendX += 2.0;
    }
    top += 1.48;
  } else if (str(section.note)) {
    s.addText(section.note, text({ x: M, y: top, w: CW, h: 0.36, fontSize: 14, bold: true, color: C.neg }));
    top += 0.62;
  }
  const lx = M, lw = 6.5, rx = 7.5, rw = W - M - rx;
  const anomaly = str(section.anomaly);
  const listBottom = BOTTOM - (anomaly ? 1.06 : 0);
  const verdict = str(section.verdict);
  let y = top;
  if (verdict) {
    const size = fitSize(verdict, lw, 1.9, [26, 24, 22, 20, 18], "情感总判断");
    s.addText(verdict, text({ x: lx, y, w: lw, h: blockHeight(verdict, lw, size), fontSize: size, bold: true, color: C.ink }));
    y += blockHeight(verdict, lw, size) + 0.42;
  }
  const emotions = listOf(section.emotions);
  if (emotions.length) {
    label(s, "主要情绪", lx, y, lw);
    y += 0.34;
    const room = Math.max(0.36, (listBottom - y) / emotions.length);
    emotions.forEach((e) => {
      const name = str(e.name), note = str(e.note);
      const tone = stanceColor(str(e.tone) || name);
      const rowH = Math.min(room, 0.62);
      box(s, lx, y + 0.1, 0.13, 0.13, tone === C.muted ? C.text : tone);
      s.addText(name, text({ x: lx + 0.26, y, w: 1.7, h: rowH, fontSize: fitSize(name, 1.7, rowH, [15, 14, 13], `情绪「${name}」`), bold: true, color: C.ink, valign: "top" }));
      if (note) s.addText(note, text({ x: lx + 2.05, y, w: lw - 2.1, h: rowH, fontSize: fitSize(note, lw - 2.1, rowH, [14, 13, 12], `情绪「${name}」的说明`), color: C.text, valign: "top" }));
      y += room;
    });
  }
  if (anomaly) {
    box(s, M, BOTTOM - 0.98, lw, 0.9, C.tint);
    s.addText(`异常现象　${anomaly}`, text({ x: M + 0.14, y: BOTTOM - 0.98, w: lw - 0.28, h: 0.9, fontSize: fitSize(anomaly, lw - 0.42, 0.8, [13, 12], "异常现象说明"), color: C.text, valign: "middle" }));
  }
  const quotes = listOf(section.quotes).slice(0, 3);
  if (quotes.length) {
    label(s, "代表观点（原文摘录）", rx, top, rw);
    const room = (BOTTOM - top - 0.34) / quotes.length;
    quotes.forEach((q, i) => {
      const qy = top + 0.34 + i * room;
      if (i > 0) hair(s, qy, rx, rw);
      const body = str(q.text), where = str(q.where);
      const size = fitSize(body, rw, room - (where ? 0.34 : 0) - 0.12, [16, 15, 14, 13], `代表观点 ${i + 1}`);
      s.addText(body, text({ x: rx, y: qy + 0.12, w: rw, h: blockHeight(body, rw, size), fontSize: size, color: C.ink }));
      if (where) s.addText(where, text({ x: rx, y: qy + 0.12 + blockHeight(body, rw, size) + 0.02, w: rw, h: 0.28, fontSize: 12, color: C.muted }));
    });
  }
}

// 7 利益相关方
if (listOf(spec.stakeholders?.items).length) {
  const section = spec.stakeholders;
  const s = contentSlide("利益相关方", str(section.title) || "谁在参与，各自的立场是什么");
  const rows = listOf(section.items).map((t) => [str(t.name), str(t.stance), str(t.power)]);
  addTable(s, { x: M, y: TOP, colW: [3.0, 5.33, 3.8], head: ["群体", "立场与诉求", "影响力"], rows, maxH: BOTTOM - TOP, sizes: [18, 17, 16, 15, 14, 13, 12], pad: 0.3, center: true, colorOf: (t, i, j) => (j === 0 ? C.ink : C.text) });
}

// 8 风险评级
if (scores) {
  const section = spec.risk;
  const s = contentSlide("风险研判", str(section.title) || `风险评级：${level.label}（${level.grade}），${risk.score} / ${risk.max} 分`);
  const rx = 10.35, rw = W - M - rx, lw = rx - 0.35 - M;
  const rowH = (BOTTOM - TOP) / 6;
  scores.forEach((d, i) => {
    const y = TOP + i * rowH;
    if (i > 0) hair(s, y, M, lw);
    s.addText(d.estimated ? `${d.dim} ＊` : d.dim, text({ x: M, y: y + 0.12, w: 2.3, h: 0.4, fontSize: 15, bold: true, color: C.ink }));
    for (let k = 0; k < 3; k += 1) {
      box(s, M + 2.45 + k * 0.84, y + rowH / 2 - 0.15, 0.74, 0.3, k < d.score ? C.ink : C.tint);
    }
    s.addText(`${d.score} / 3`, text({ x: M + 5.0, y: y + 0.12, w: 0.8, h: 0.4, fontSize: 13, color: C.muted }));
    if (d.note) s.addText(d.note, text({ x: M + 5.85, y: y + 0.12, w: 3.0, h: rowH - 0.16, fontSize: fitSize(d.note, 3.0, rowH - 0.16, [13, 12], `维度「${d.dim}」的说明`), color: C.text, valign: "middle" }));
  });
  hairV(s, rx - 0.35, TOP, BOTTOM - TOP);
  label(s, "合计得分", rx, TOP, rw);
  s.addText(String(risk.score), text({ x: rx, y: TOP + 0.28, w: rw, h: 1.3, fontSize: 72, bold: true, color: level.color }));
  s.addText(`/ ${risk.max} 分`, text({ x: rx, y: TOP + 1.6, w: rw, h: 0.4, fontSize: 18, color: C.muted }));
  s.addText(level.label, text({ x: rx, y: TOP + 2.15, w: rw, h: 0.5, fontSize: 26, bold: true, color: C.ink }));
  s.addText(level.grade, text({ x: rx, y: TOP + 2.68, w: rw, h: 0.32, fontSize: 14, color: C.muted }));
  if (risk.upgradeNote) {
    const noteY = TOP + 3.15, noteH = BOTTOM - noteY;
    box(s, rx, noteY, rw, noteH, C.tint);
    s.addText(risk.upgradeNote, text({ x: rx + 0.14, y: noteY, w: rw - 0.28, h: noteH, fontSize: fitSize(risk.upgradeNote, rw - 0.28, noteH - 0.1, [13, 12], "升级条款说明"), color: C.text, valign: "middle" }));
  }
  if (scores.some((d) => d.estimated)) s.addText("＊ 信息不足的维度按 1 分估计，并下调整体置信度", text({ x: M, y: BOTTOM - 0.3, w: lw, h: 0.26, fontSize: 12, color: C.muted }));
}

// 9 走向推演
if (listOf(spec.scenarios?.items).length >= 2) {
  const section = spec.scenarios;
  const s = contentSlide("走向推演", str(section.title) || "三种走向与各自的触发信号");
  const items = listOf(section.items).slice(0, 3);
  const basis = str(section.basis);
  band(s, TOP - 0.04, basis ? 0.9 : 0.6);
  s.addText(`趋势　${risk.trend || "未标注"}`, text({ x: M, y: TOP + (basis ? 0.06 : 0.16), w: 4, h: 0.4, fontSize: 17, bold: true, color: C.ink }));
  if (basis) s.addText(basis, text({ x: M, y: TOP + 0.48, w: CW, h: 0.34, fontSize: 13, color: C.text }));
  const top = TOP + (basis ? 1.12 : 0.82), ch = BOTTOM - top, gap = 0.4, cw = (CW - gap * (items.length - 1)) / items.length;
  items.forEach((it, i) => {
    const x = M + i * (cw + gap);
    if (i > 0) hairV(s, x - gap / 2, top, ch);
    const name = str(it.name);
    s.addText(name, text({ x, y: top, w: cw, h: 0.45, fontSize: 20, bold: true, color: /乐观|最好/.test(name) ? C.pos : /悲观|最坏/.test(name) ? C.neg : C.ink }));
    const blocks = [["触发条件", str(it.condition), 0.55, 0.8], ["大致走向", str(it.outcome), 1.74, 0.95], ["盯住的信号", str(it.signals), 3.06, ch - 3.33]];
    blocks.forEach(([name2, body, offset, room]) => {
      const by = top + offset;
      label(s, name2, x, by, cw);
      if (!body) return;
      const size = fitSize(body, cw, room, [14, 13, 12], `情景「${name}」的${name2}`);
      s.addText(body, text({ x, y: by + 0.27, w: cw, h: blockHeight(body, cw, size), fontSize: size, color: C.text }));
    });
  });
}

// 10 建议动作
if (listOf(spec.actions?.items).length) {
  const section = spec.actions;
  const s = contentSlide("建议动作", str(section.title) || "现在该做什么");
  const verdict = str(section.verdict);
  const redlines = listOf(section.redlines).map((r) => String(r).trim()).filter(Boolean);
  let top = TOP;
  if (verdict) {
    band(s, top - 0.04, 0.72);
    s.addText(verdict, text({ x: M, y: top - 0.04, w: CW, h: 0.72, fontSize: fitSize(verdict, CW, 0.62, [18, 17, 16, 15, 14], "回应判断"), bold: true, color: C.ink, valign: "middle" }));
    top += 0.94;
  }
  const redH = redlines.length ? 1.0 : 0;
  const items = listOf(section.items).slice(0, 4);
  const rowH = (BOTTOM - top - (redH ? redH + 0.18 : 0)) / items.length;
  items.forEach((it, i) => {
    const y = top + i * rowH;
    if (i > 0) hair(s, y);
    const horizon = str(it.horizon);
    s.addText(horizon, text({ x: M, y, w: 2.5, h: rowH, fontSize: fitSize(horizon, 2.5, rowH - 0.2, [17, 16, 15, 14], "建议动作的时间档"), bold: true, color: C.ink, valign: "middle" }));
    const bx = M + 2.7, bw = W - M - bx;
    const lines = listOf(it.items).map((t) => String(t).trim()).filter(Boolean);
    const size = fitSize(lines.join(""), bw - 0.22, rowH - 0.24 - (lines.length - 1) * 0.1, [15, 14, 13, 12], `「${horizon.replace("\n", " ")}」的动作`);
    s.addText(lines.map((t, k) => ({ text: t, options: { bullet: { code: "2022", indent: 12 }, breakLine: k < lines.length - 1 } })), text({ x: bx, y, w: bw, h: rowH, fontSize: size, color: C.text, valign: "middle", paraSpaceAfter: 4 }));
  });
  if (redlines.length) {
    const ry = BOTTOM - redH;
    s.addShape(pres.shapes.RECTANGLE, { x: M, y: ry, w: CW, h: redH, fill: { color: "FFFFFF" }, line: { color: C.neg, width: 1 } });
    s.addText("红线", text({ x: M + 0.2, y: ry, w: 0.8, h: redH, fontSize: 15, bold: true, color: C.neg, valign: "middle" }));
    const body = redlines.join("；");
    s.addText(body, text({ x: M + 1.05, y: ry + 0.1, w: CW - 1.25, h: redH - 0.2, fontSize: fitSize(body, CW - 1.25, redH - 0.24, [14, 13, 12], "红线说明"), color: C.text, valign: "middle" }));
  }
}

// 11 数据来源与局限（深色收尾页）
{
  const section = spec.sources || {};
  const s = contentSlide("数据来源与局限", str(section.title) || "这份报告没看到什么", true);
  const lx = M, lw = 5.5, rx = 7.1, rw = W - M - rx;
  const join = (v) => listOf(v).map((t) => String(t).trim()).filter(Boolean).join("；");
  const put = (x, y, w, name, body, color) => {
    if (!body) return y;
    label(s, name, x, y, w, true);
    const size = fitSize(body, w, 1.5, [16, 15, 14, 13, 12], `数据来源页「${name}」`);
    const h = blockHeight(body, w, size);
    s.addText(body, text({ x, y: y + 0.28, w, h, fontSize: size, color }));
    hair(s, y + 0.28 + h + 0.14, x, w, C.darkLine);
    return y + 0.28 + h + 0.34;
  };
  let ly = put(lx, TOP, lw, "覆盖到的方法与渠道", [str(section.method), str(section.covered)].filter(Boolean).join("\n"), C.onDark);
  ly = put(lx, ly, lw, "样本口径", str(section.sample), C.onDark);
  put(lx, ly, lw, "已排除的旧闻", join(section.excluded), C.onDarkMuted);
  let ry = put(rx, TOP, rw, "未覆盖（声量可能被低估）", str(section.notCovered), C.amber);
  put(rx, ry, rw, "待核实", join(section.pending), C.onDark);
}

// 12 证据表（附录，超过 9 行自动分页）
if (listOf(spec.evidence?.items).length) {
  const section = spec.evidence;
  const all = listOf(section.items).map((e) => [String(e.index ?? ""), str(e.date), str(e.point), str(e.grade), e.url ? { text: str(e.source) || "链接", url: String(e.url) } : str(e.source)]);
  const count = Math.max(1, Math.ceil(all.length / 9));
  const per = Math.ceil(all.length / count);
  const base = str(section.title) || "证据表：每个结论都能回溯到来源";
  for (let i = 0; i < count; i += 1) {
    const rows = all.slice(i * per, (i + 1) * per);
    const s = contentSlide("附录", count > 1 ? `${base}（${i + 1} / ${count}）` : base);
    addTable(s, { x: M, y: TOP, colW: [0.5, 1.45, 4.78, 1.8, 3.6], head: ["#", "时间", "内容要点", "级别", "来源"], rows, maxH: BOTTOM - TOP, sizes: [14, 13, 12], pad: 0.24, align: ["center", "left", "left", "center", "left"], colorOf: (t, r, j) => (j === 3 ? C.muted : C.text) });
  }
}

// ---------- 中文字体补丁 ----------
// pptxgenjs 只写拉丁字体（a:latin），中文会回退成主题字体；这里给每处拉丁字体补上同名的东亚字体（a:ea）。
async function patchEastAsianFont(file) {
  if (!JSZip) {
    warnings.push("未找到 jszip，已跳过中文字体补丁：在 PowerPoint 里中文可能显示为默认字体");
    return;
  }
  const zip = await JSZip.loadAsync(readFileSync(file));
  const pattern = /<a:latin typeface="([^"]*)"\s*\/>(?!\s*<a:ea)/g;
  for (const name of Object.keys(zip.files)) {
    if (!/^ppt\/(slides|notesSlides)\/[^/]+\.xml$/.test(name)) continue;
    const before = await zip.file(name).async("string");
    const after = before.replace(pattern, (m, face) => `<a:latin typeface="${face}"/><a:ea typeface="${face}"/>`);
    if (after !== before) zip.file(name, after);
  }
  writeFileSync(file, await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" }));
}

const output = resolve(args.output || `${meta.subject}-${meta.asOf}.pptx`);
mkdirSync(dirname(output), { recursive: true });
await pres.writeFile({ fileName: output });
if (args.fontPatch) await patchEastAsianFont(output);

console.log(`已生成：${output}（${pages} 页）`);
for (const message of warnings) console.log(`提示：${message}`);
