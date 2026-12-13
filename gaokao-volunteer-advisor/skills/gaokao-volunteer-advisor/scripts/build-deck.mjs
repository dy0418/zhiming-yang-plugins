#!/usr/bin/env node
/**
 * 汇报 PPT：把 assess.mjs、rank-convert.mjs、decide.mjs 的结果，连同 deck JSON 里的结论文字，排成 16:9 的 .pptx。
 * 字段见 ../references/deck-guide.md，完整示例见 ../examples/deck.json。
 *
 * 用法：node build-deck.mjs <deck.json> -o <输出.pptx> [--font <字体>] [--no-font-patch]
 * 依赖：pptxgenjs（未安装时先运行 npm install -g pptxgenjs）。
 */
import { createRequire } from "node:module";
import { execSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { fail, flushWarnings, parseArgs, readText } from "./lib/cli.mjs";

const USAGE = "node build-deck.mjs <deck.json> -o <输出.pptx> [--font <字体>] [--no-font-patch]";
const args = parseArgs(process.argv.slice(2), { booleans: ["help", "noFontPatch"], aliases: { o: "output" } });
if (!args._[0] || args.help) fail(["需要一份 deck JSON，并用 -o 指定输出文件"], USAGE);
const deckPath = resolve(args._[0]);
const outputPath = args.output ? resolve(args.output) : "";
if (!outputPath) fail(["请用 -o 指定输出的 .pptx 路径"], USAGE);

// ---------- 读入并校验 ----------
const str = (value) => (typeof value === "string" ? value.trim() : "");
const listOf = (value) => (Array.isArray(value) ? value : []);
const cellText = (cell) => (typeof cell === "string" ? cell : cell && typeof cell === "object" ? String(cell.text ?? "") : String(cell ?? ""));
const loadPart = (value, name) => {
  if (value === undefined) return null;
  if (typeof value === "string") return JSON.parse(readText(isAbsolute(value) ? value : resolve(dirname(deckPath), value)));
  if (value && typeof value === "object") return value;
  fail([`${name} 应该是文件路径或对象`]);
  return null;
};
let spec;
try {
  spec = JSON.parse(readText(deckPath));
} catch (error) {
  fail([`读取或解析 ${deckPath} 失败：${error.message}`]);
}
const meta = (spec && typeof spec.meta === "object" && spec.meta) || {};
let assess = null;
let locate = null;
let decide = null;
try {
  assess = loadPart(spec?.assess, "assess");
  locate = loadPart(spec?.locate, "locate");
  decide = loadPart(spec?.decide, "decide");
} catch (error) {
  fail([`读取 assess / locate / decide 的结果文件失败：${error.message}`]);
}
const problems = [];
if (!assess || !Array.isArray(assess.options) || !assess.summary) problems.push("assess 必填：assess.mjs 输出的文件路径（或直接贴它的内容）");
if (!str(meta.asOf)) problems.push("meta.asOf 必填：方案日期，如 2026-06-26");
if (listOf(spec?.summary?.items).length < 3) problems.push("summary.items 至少 3 条：每条一个 lead（导语）加一句 text");
if (!str(spec?.sources?.notCovered)) problems.push("sources.notCovered 必填：这次分析没覆盖到什么");
if (problems.length) fail(problems, USAGE);

const candidate = assess.candidate || {};
const summary = assess.summary;
const options = assess.options;
const checks = listOf(assess.checks);
const useGroup = assess.config?.mode === "group" || options.filter((item) => item.kind === "group").length > options.length / 2;
const live = (item) => item.ok && item.eligible;
const liveOptions = options.filter(live);
const indexOf = (id) => options.findIndex((item) => item.id === id);
const number = (value) => (value === undefined || value === null || value === "" ? NaN : Number(value));
const pct = (value, digits = 1) => (Number.isFinite(value) ? `${(value * 100).toFixed(digits)}%` : "—");
const int = (value) => (Number.isFinite(value) ? Math.round(value).toLocaleString("en-US") : "—");
const score = [number(meta.score), number(candidate.score)].find((value) => value > 0) ?? NaN;
const rank = [number(meta.rank), number(candidate.rank)].find((value) => value > 0) ?? NaN;
const metaLine = [meta.province || candidate.province, meta.batch || candidate.batch].filter(Boolean).join(" · ");

// ---------- 版式与配色 ----------
const W = 13.33, H = 7.5, M = 0.6, CW = W - 2 * M;
const TOP = 1.72, BOTTOM = 6.82;
const LINE = 1.36;
const C = {
  bg: "FFFFFF", ink: "16202E", text: "1E293B", muted: "64748B", faint: "94A3B8", line: "CBD5E1", tint: "F1F5F9",
  onDark: "F8FAFC", onDarkMuted: "B8C4D4", darkLine: "334155", pos: "2A9D8F", neg: "C44536", amber: "E8A33D",
};
const TIER = { 冲: "D97706", 稳: "1D6FB8", 保: "1F7A5C", 垫: "52606D" };
const tierColor = (tier) => TIER[tier] || C.muted;
const LEVEL = { error: { label: "必须处理", color: C.neg }, warn: { label: "建议处理", color: "B45309" }, info: { label: "提示", color: C.muted } };

// ---------- 依赖 ----------
function loadDeps() {
  let npmRoot = "";
  try {
    npmRoot = execSync("npm root -g", { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {}
  const bases = [dirname(fileURLToPath(import.meta.url)), process.cwd(), npmRoot, `${npmRoot}/pptxgenjs`].filter(Boolean);
  const find = (name) => {
    for (const base of bases) {
      try {
        return createRequire(import.meta.url).resolve(name, { paths: [base] });
      } catch {}
    }
    return "";
  };
  const pptxEntry = find("pptxgenjs");
  if (!pptxEntry) fail(["找不到 pptxgenjs。请先运行：npm install -g pptxgenjs"]);
  const jszipEntry = find("jszip");
  const requireFrom = createRequire(import.meta.url);
  return { pptxgen: requireFrom(pptxEntry), JSZip: jszipEntry ? requireFrom(jszipEntry) : null };
}
const warnings = [];
const { pptxgen, JSZip } = loadDeps();
const FONT = args.font || "微软雅黑";
const pres = new pptxgen();
pres.layout = "LAYOUT_WIDE";
pres.title = str(meta.headline).replace(/\n/g, " ") || "高考志愿填报方案";
pres.subject = "高考志愿填报方案";
pres.author = str(meta.preparedBy) || "高考志愿填报专家";

let seq = 0;
let pages = 0;
const text = (o) => ({ fontFace: FONT, margin: 0, ...o });
const hair = (s, y, x = M, w = CW, color = C.line) => s.addShape(pres.shapes.LINE, { x, y, w, h: 0, line: { color, width: 0.75 } });
const hairV = (s, x, y, h, color = C.line) => s.addShape(pres.shapes.LINE, { x, y, w: 0, h, line: { color, width: 0.75 } });
const box = (s, x, y, w, h, fill) => s.addShape(pres.shapes.RECTANGLE, { x, y, w, h, fill: { color: fill }, line: { type: "none" } });
const band = (s, y, h) => box(s, 0, y, W, h, C.tint);

// 文字度量：估行数、选字号（中文按 1 个字宽，其余按 0.56）
const emWidth = (value) => {
  let width = 0;
  for (const ch of String(value)) width += ch.codePointAt(0) >= 0x2E80 ? 1 : ch === " " ? 0.3 : 0.56;
  return width;
};
const countLines = (value, boxW, fontSize) => {
  const cap = Math.max(1, (boxW * 72) / fontSize);
  return String(value).split("\n").reduce((count, line) => count + Math.max(1, Math.ceil((emWidth(line) * 1.05) / cap)), 0);
};
const blockHeight = (value, boxW, fontSize) => (countLines(value, boxW, fontSize) * fontSize * LINE) / 72 + 0.06;
function fitSize(value, boxW, boxH, sizes, where) {
  for (const fontSize of sizes) if (blockHeight(value, boxW, fontSize) <= boxH) return fontSize;
  const min = sizes[sizes.length - 1];
  const room = Math.floor(((boxH - 0.06) * 72) / (min * LINE)) * Math.floor((boxW * 72) / min);
  warnings.push(`${where}：文字放不下，已用最小字号 ${min}pt，建议压到 ${room} 字以内`);
  return min;
}
function fitSizeLines(value, boxW, boxH, sizes, where) {
  const lines = String(value).split("\n");
  for (const fontSize of sizes) {
    if (lines.every((line) => countLines(line, boxW, fontSize) === 1) && blockHeight(value, boxW, fontSize) <= boxH) return fontSize;
  }
  return fitSize(value, boxW, boxH, sizes, where);
}
const put = (s, value, x, y, w, h, fontSize, color, extra = {}) => s.addText(value, text({ x, y, w, h, fontSize, color, valign: "top", ...extra }));

function contentSlide(kicker, title, dark = false) {
  const s = pres.addSlide();
  pages += 1;
  seq += 1;
  s.background = { color: dark ? C.ink : C.bg };
  s.addText(`${String(seq).padStart(2, "0")}　${kicker}`, text({ x: M, y: 0.4, w: CW, h: 0.3, fontSize: 13, color: dark ? C.onDarkMuted : C.muted, charSpacing: 1 }));
  const size = fitSize(title, CW, 0.95, [32, 30, 28, 26, 24, 22, 20], `第 ${pages} 页标题`);
  s.addText(title, text({ x: M, y: 0.74, w: CW, h: 0.95, fontSize: size, bold: true, color: dark ? C.onDark : C.ink, valign: "top" }));
  const footer = [metaLine, `截至 ${str(meta.asOf)}`].filter(Boolean).join("　｜　");
  s.addText(footer, text({ x: M, y: H - 0.48, w: 10.5, h: 0.28, fontSize: 12, color: dark ? C.onDarkMuted : C.muted }));
  s.addText(String(pages), text({ x: W - M - 0.6, y: H - 0.48, w: 0.6, h: 0.28, fontSize: 12, color: dark ? C.onDarkMuted : C.muted, align: "right" }));
  return s;
}
const label = (s, value, x, y, w, dark = false) => s.addText(value, text({ x, y, w, h: 0.26, fontSize: 12, color: dark ? C.onDarkMuted : C.muted, charSpacing: 1 }));

const rowHeight = (row, colW, size) => Math.max(...row.map((c, j) => countLines(cellText(c), colW[j] - 0.18, size))) * ((size * LINE) / 72) + 0.12;
/** 按最小字号估每行高度来分页，保证每一页都放得下 */
function paginate(rows, colW, maxH, size) {
  const out = [];
  let current = [];
  let used = 0.44;
  for (const row of rows) {
    const height = rowHeight(row, colW, size);
    if (current.length && used + height > maxH) {
      out.push(current);
      current = [];
      used = 0.44;
    }
    current.push(row);
    used += height;
  }
  if (current.length) out.push(current);
  return out;
}

// 通用表格：按可用高度选字号，有余量时把行高撑开
function addTable(s, { x, y, colW, head, rows, maxH, sizes = [14, 13, 12], align = [], colorOf, pad = 0 }) {
  let size = sizes[sizes.length - 1];
  let heights = [];
  let total = 0;
  for (const candidateSize of sizes) {
    heights = rows.map((row) => rowHeight(row, colW, candidateSize));
    total = heights.reduce((sum, h) => sum + h, 0) + 0.44;
    size = candidateSize;
    if (total <= maxH) break;
  }
  if (total > maxH) warnings.push(`第 ${pages} 页的表格超出可用高度（约 ${total.toFixed(1)} 英寸，可用 ${maxH.toFixed(1)} 英寸），请精简单元格文字`);
  else if (pad) {
    const extra = Math.min(pad, (maxH - total) / Math.max(1, rows.length));
    heights = heights.map((h) => h + extra);
    total += extra * rows.length;
  }
  const border = [{ type: "none" }, { type: "none" }, { type: "solid", pt: 0.75, color: "E2E8F0" }, { type: "none" }];
  const none = [{ type: "none" }, { type: "none" }, { type: "none" }, { type: "none" }];
  const width = colW.reduce((sum, w) => sum + w, 0);
  if (x + width > W - M + 0.01) warnings.push(`第 ${pages} 页的表格宽度 ${width.toFixed(2)} 英寸，超出了可用宽度 ${(W - M - x).toFixed(2)} 英寸`);
  const body = rows.map((row, i) => row.map((c, j) => ({ text: cellText(c), options: { color: colorOf ? colorOf(cellText(c), i, j) : C.text, fill: { color: i % 2 ? "F8FAFC" : "FFFFFF" }, align: align[j] || "left", border } })));
  const header = head.map((h) => ({ text: h, options: { bold: true, color: C.onDark, fill: { color: C.ink }, border: none } }));
  s.addTable([header, ...body], { x, y, w: width, colW, rowH: [0.44, ...heights], fontFace: FONT, fontSize: size, valign: "middle", margin: [3, 6, 3, 6], autoPage: false });
}

// 梯队堆叠条
function tierBar(s, x, y, w, h, counts) {
  const total = counts.reduce((sum, [, n]) => sum + n, 0);
  let cursor = x;
  for (const [tier, n] of counts) {
    if (!n) continue;
    const segW = (w * n) / total;
    box(s, cursor, y, segW, h, tierColor(tier));
    if (segW > 0.6) s.addText(`${tier} ${n}`, text({ x: cursor, y, w: segW, h, fontSize: 14, bold: true, color: "FFFFFF", align: "center", valign: "middle" }));
    cursor += segW;
  }
  if (!total) s.addText("还没有可估算的志愿", text({ x, y, w, h, fontSize: 13, color: C.onDarkMuted, align: "center", valign: "middle" }));
}
const tierCounts = ["冲", "稳", "保", "垫"].map((tier) => [tier, summary.byTier?.[tier] || 0]);
const slideRisk = summary.slide || {};
const worstSlide = Math.max(slideRisk.independent || 0, slideRisk.correlated || 0);
const riskColor = worstSlide > 0.1 ? C.neg : worstSlide > 0.02 ? "B45309" : C.pos;
const tiny = (value) => Number.isFinite(value) && value < 0.0005;
const riskText = tiny(slideRisk.independent) && tiny(slideRisk.correlated) ? "低于 0.1%" : `${pct(slideRisk.independent)}–${pct(slideRisk.correlated)}`;
const outcome = summary.outcome || {};
const medianIndex = indexOf(outcome.median);
const nameOf = (item) => (item.kind === "group" ? `${item.school} ${item.group}`.trim() : `${item.school} ${item.major}`.trim());
const clip = (value, max) => {
  const textValue = String(value || "");
  return textValue.length > max ? `${textValue.slice(0, max)}…` : textValue;
};

// 1 封面
{
  const s = pres.addSlide();
  pages += 1;
  s.background = { color: C.ink };
  s.addText(`高考志愿填报方案${meta.reportType ? ` · ${meta.reportType}` : ""}`, text({ x: M, y: 0.85, w: 7.8, h: 0.35, fontSize: 16, color: C.onDarkMuted, charSpacing: 3 }));
  const headline = str(meta.headline) || "志愿填报方案";
  const size = fitSizeLines(headline, 7.7, 2.9, [44, 40, 36, 32, 28, 24], "封面标题");
  s.addText(headline, text({ x: M, y: 1.7, w: 7.7, h: 2.9, fontSize: size, bold: true, color: C.onDark, valign: "top" }));
  const lines = [[meta.student, meta.subject || candidate.subject].filter(Boolean).join("　｜　"), metaLine, [Number.isFinite(score) ? `${int(score)} 分` : "", Number.isFinite(rank) ? `位次 ${int(rank)}` : ""].filter(Boolean).join("　｜　"), `截至 ${str(meta.asOf)}`].filter(Boolean);
  lines.forEach((line, i) => s.addText(line, text({ x: M, y: 4.85 + i * 0.42, w: 7.8, h: 0.36, fontSize: 15, color: C.onDarkMuted })));
  if (str(meta.preparedBy)) s.addText(meta.preparedBy, text({ x: M, y: 6.75, w: 7.8, h: 0.3, fontSize: 13, color: C.onDarkMuted }));
  const rx = 9.1, rw = W - M - rx;
  label(s, "志愿数", rx, 1.6, rw, true);
  s.addText([{ text: String(summary.count ?? 0), options: { fontSize: 56, bold: true, color: C.onDark } }, { text: summary.slots ? ` / ${summary.slots}` : "", options: { fontSize: 22, color: C.onDarkMuted } }], text({ x: rx, y: 1.9, w: rw, h: 1.05 }));
  hair(s, 3.1, rx, rw, C.darkLine);
  label(s, "梯队分布", rx, 3.3, rw, true);
  tierBar(s, rx, 3.62, rw, 0.5, tierCounts);
  hair(s, 4.35, rx, rw, C.darkLine);
  label(s, "整张表全部落空（滑档）的概率", rx, 4.55, rw, true);
  s.addText(riskText, text({ x: rx, y: 4.85, w: rw, h: 0.8, fontSize: fitSize(riskText, rw, 0.8, [34, 30, 26, 22], "封面的滑档概率"), bold: true, color: riskColor }));
  s.addText(`策略：${summary.appetite || "未标注"}　｜　退档 ${pct(summary.rejected)}`, text({ x: rx, y: 5.8, w: rw, h: 0.3, fontSize: 13, color: C.onDarkMuted }));
  s.addText(`被调剂 ${pct(summary.adjusted)}　｜　必须处理 ${checks.filter((check) => check.level === "error").length} 项`, text({ x: rx, y: 6.14, w: rw, h: 0.3, fontSize: 13, color: C.onDarkMuted }));
}

// 2 核心结论
{
  const section = spec.summary || {};
  const s = contentSlide("核心结论", str(section.title) || "一页看懂这份方案");
  const lx = M, lw = 3.3, top = TOP, ch = BOTTOM - top;
  label(s, "滑档概率（低值–高值）", lx, top, lw);
  s.addText(riskText, text({ x: lx, y: top + 0.3, w: lw, h: 0.9, fontSize: fitSize(riskText, lw, 0.9, [40, 34, 30, 26], "核心结论的滑档概率"), bold: true, color: riskColor }));
  s.addText("看高值：它假设各校投档线同涨同跌", text({ x: lx, y: top + 1.18, w: lw, h: 0.3, fontSize: 12, color: C.muted }));
  hair(s, top + 1.58, lx, lw);
  const range = (a, b) => (a >= 0 && b >= 0 ? `第 ${a + 1}–${b + 1} 志愿` : "—");
  const rows = [
    ["最可能的录取位置", medianIndex >= 0 ? `第 ${medianIndex + 1} 志愿（${outcome.medianTier}）` : "—"],
    ["八成会落在", range(indexOf(outcome.p10), indexOf(outcome.p90))],
    ["录到所报专业", pct(summary.wanted)],
    ["被调剂 / 退档", `${pct(summary.adjusted)} / ${pct(summary.rejected)}`],
  ];
  let y = top + 1.74;
  for (const [name, value] of rows) {
    label(s, name, lx, y, lw);
    const size = fitSize(value, lw, 0.5, [18, 17, 16, 15, 14], `核心结论左栏「${name}」`);
    put(s, value, lx, y + 0.26, lw, blockHeight(value, lw, size), size, C.text, { bold: true });
    y += 0.26 + blockHeight(value, lw, size) + 0.14;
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

// 3 定位
if ((locate?.years?.length ?? 0) > 0 || str(spec.positioning?.text)) {
  const section = spec.positioning || {};
  const s = contentSlide("定位", str(section.title) || "今年的位次，相当于往年的多少分");
  const lx = M, lw = 5.6, rx = 6.9, rw = W - M - rx;
  const verdict = str(section.text);
  let y = TOP;
  if (verdict) {
    const size = fitSize(verdict, lw, 2.6, [24, 22, 20, 18, 16], "定位判断");
    put(s, verdict, lx, y, lw, blockHeight(verdict, lw, size), size, C.ink, { bold: true });
    y += blockHeight(verdict, lw, size) + 0.3;
  }
  const current = locate?.current || {};
  if ((locate?.years?.length ?? 0) > 0) {
    const facts = [
      ["今年", `${int(current.score)} 分，位次 ${int(current.rank)}`],
      ["同分考生的位次区间", `${int(current.sameScoreBand?.[0])}–${int(current.sameScoreBand?.[1])}`],
      ["近年等效分", Object.values(locate.summary?.equivalents || {}).join(" / ")],
    ].filter(([, value]) => value && value !== "—");
    for (const [name, value] of facts) {
      label(s, name, lx, y, lw);
      const size = fitSize(value, lw, 0.55, [18, 17, 16, 15], `定位页「${name}」`);
      put(s, value, lx, y + 0.27, lw, blockHeight(value, lw, size), size, C.text);
      y += 0.27 + blockHeight(value, lw, size) + 0.14;
    }
    const rows = listOf(locate.years).map((row) => [
      String(row.year),
      row.beyond ? "超出表范围" : `${row.equivalentScore} 分`,
      row.bandRange ? (row.bandRange[0] === row.bandRange[1] ? String(row.bandRange[0]) : `${row.bandRange[0]}–${row.bandRange[1]}`) : "—",
      row.lineName && Number.isFinite(row.line) ? `${row.lineName.replace("特殊类型招生控制线", "特控线")} ${row.line}` : "",
      Number.isFinite(row.lineEquivalentScore) ? `${row.lineEquivalentScore} 分` : "",
    ]);
    label(s, "历年等效分", rx, TOP, rw);
    addTable(s, { x: rx, y: TOP + 0.32, colW: [0.7, 1.1, 1.25, 1.78, 1.0], head: ["年份", "等效分", "所在分数段", "对照控制线", "线差法"], rows, maxH: BOTTOM - TOP - 0.78, sizes: [14, 13, 12], align: ["center", "center", "center", "left", "center"], pad: 0.2 });
    s.addText("等效分取同位次在往年对应的最低分，偏保守；线差法只作交叉核对", text({ x: rx, y: BOTTOM - 0.34, w: rw, h: 0.3, fontSize: 12, color: C.muted }));
  } else {
    s.addText("这次没有做位次换算（缺少一分一段表）", text({ x: rx, y: TOP, w: rw, h: 0.6, fontSize: 14, color: C.neg }));
  }
}

// 4 志愿表（按高度分页）
{
  const years = liveOptions.map((item) => (item.years || [])[(item.years || []).length - 1]).filter(Boolean);
  const latestYear = years.length ? Math.max(...years) : null;
  const colW = [0.45, 0.6, 3.9, 1.5, 1.5, 1.15, 1.15, 1.88];
  const head = ["序", "梯队", useGroup ? "院校与专业组" : "院校与专业", latestYear ? `${latestYear} 年位次` : "历年位次", "预估位次", "录取概率", "表内概率", "备注"];
  const rows = options.map((item, i) => {
    const ranks = item.ranks || [];
    const note = [item.eligible === false ? "不可填报" : "", item.ok ? "" : "缺数据", item.obey === false ? "不服从调剂" : "", item.note].filter(Boolean).join("；");
    return [
      String(i + 1),
      item.ok ? (item.eligible ? item.tier : "✗") : "—",
      nameOf(item) || "（未命名）",
      item.ok && ranks.length ? int(ranks[ranks.length - 1]) : "—",
      item.ok ? int(item.level) : "—",
      live(item) ? pct(item.p) : "—",
      live(item) ? pct(item.pFinal) : "—",
      clip(note, 22),
    ];
  });
  const pagesOfRows = paginate(rows, colW, BOTTOM - TOP, 12);
  pagesOfRows.forEach((page, pageIndex) => {
    const s = contentSlide("志愿表", pagesOfRows.length > 1 ? `${options.length} 个志愿，按填报顺序（${pageIndex + 1} / ${pagesOfRows.length}）` : `${options.length} 个志愿，按填报顺序`);
    addTable(s, {
      x: M, y: TOP, colW, head, rows: page, maxH: BOTTOM - TOP, sizes: [13, 12], pad: 0.12,
      align: ["center", "center", "left", "right", "right", "center", "center", "left"],
      colorOf: (value, i, j) => (j === 1 ? tierColor(value) : j === 2 ? C.ink : /不可填报|缺数据|不服从/.test(value) ? C.neg : C.text),
    });
  });
}

// 5 梯队结构
if (liveOptions.length) {
  const section = spec.structure || {};
  const share = summary.structure || { reach: 0, match: 0, safety: 0 };
  const s = contentSlide("梯队结构", str(section.title) || `${summary.appetite || ""}策略：冲 ${(share.reach * 100).toFixed(0)}%、稳 ${(share.match * 100).toFixed(0)}%、保加垫 ${(share.safety * 100).toFixed(0)}%`);
  const appetite = { 保守: [[0, 15], [35, 50], [50, 65]], 均衡: [[15, 30], [40, 55], [25, 40]], 进取: [[30, 45], [35, 45], [15, 25]] }[summary.appetite] || null;
  band(s, TOP - 0.04, 0.86);
  s.addText(str(section.text) || "各档志愿的个数。表内概率会随顺序变化，梯队只看单独看的录取概率。", text({ x: M, y: TOP + 0.02, w: CW, h: 0.3, fontSize: 13, color: C.muted }));
  tierBar(s, M, TOP + 0.34, CW, 0.4, tierCounts);
  const columns = [
    ["冲", summary.byTier?.["冲"] || 0, share.reach, "位次比考生更靠前的志愿。冲的是有变化的可能：扩招、新增专业组、去年过热。"],
    ["稳", summary.byTier?.["稳"] || 0, share.match, "主力区间。历年位次都略宽于考生位次，是这份方案最可能落下的地方。"],
    ["保", (summary.byTier?.["保"] || 0) + (summary.byTier?.["垫"] || 0), share.safety, "托底的区间，垫是其中几乎必录的。至少 3 个 85% 以上、1 个 97% 以上，末尾才站得住。"],
  ];
  const top = TOP + 1.1, gap = 0.4, cw = (CW - gap * 2) / 3;
  columns.forEach(([name, n, value, note], i) => {
    const x = M + i * (cw + gap);
    if (i > 0) hairV(s, x - gap / 2, top, 2.1);
    s.addText([{ text: name, options: { fontSize: 26, bold: true, color: tierColor(name) } }, { text: `　${n} 个　${(value * 100).toFixed(0)}%`, options: { fontSize: 16, color: C.ink } }], text({ x, y: top, w: cw, h: 0.5 }));
    s.addText(appetite ? `${summary.appetite}策略的常见区间 ${appetite[i][0]}%–${appetite[i][1]}%` : "", text({ x, y: top + 0.5, w: cw, h: 0.3, fontSize: 13, color: C.muted }));
    const size = fitSize(note, cw, 1.0, [14, 13, 12], `梯队「${name}」的说明`);
    put(s, note, x, top + 0.88, cw, blockHeight(note, cw, size), size, C.text);
  });
  const stats = [["录到所报专业", pct(summary.wanted), C.ink], ["被调剂到组内其他专业", pct(summary.adjusted), C.amber], ["因不服从调剂退档", pct(summary.rejected), C.neg], ["滑档（看高值）", riskText, riskColor]];
  label(s, "整表模拟的结果", M, 5.62, 6);
  const sw = CW / stats.length;
  stats.forEach(([name, value, color], i) => {
    const sx = M + i * sw;
    s.addText(value, text({ x: sx, y: 5.92, w: sw - 0.2, h: 0.5, fontSize: 24, bold: true, color }));
    s.addText(name, text({ x: sx, y: 6.45, w: sw - 0.2, h: 0.28, fontSize: 12, color: C.muted }));
  });
}

// 6 录取分布：上图是每个志愿单独看的录取概率（满格 100%），下图是整表模拟后最终录到这里的概率，
//   拆成录到所报专业、被调剂、退档三段。两图共用横轴（志愿序号），纵轴各有各的刻度
if (liveOptions.length) {
  const section = spec.distribution || {};
  const s = contentSlide("录取分布", str(section.title) || "单独看的录取概率，和最终落在这里的概率");
  const step = CW / liveOptions.length, bw = Math.min(0.5, step * 0.62);
  const at = (i) => M + step * (i + 0.5) - bw / 2;
  s.addText(str(section.text) || "上图：单独看的录取概率。下图：整张表模拟后最终录到这里的概率，拆成录到所报专业、被调剂、退档。", text({ x: M, y: TOP - 0.04, w: CW, h: 0.3, fontSize: 13, color: C.muted }));
  const topBase = 4.05, topH = 2.0;
  [0.25, 0.5, 0.75, 1].forEach((tick) => {
    s.addShape(pres.shapes.LINE, { x: M, y: topBase - tick * topH, w: CW, h: 0, line: { color: "E8EDF3", width: 0.75 } });
    s.addText(`${tick * 100}%`, text({ x: W - M - 0.6, y: topBase - tick * topH - 0.24, w: 0.6, h: 0.22, fontSize: 12, color: C.faint, align: "right" }));
  });
  hair(s, topBase, M, CW, C.faint);
  liveOptions.forEach((item, i) => {
    const h = item.p * topH;
    box(s, at(i), topBase - h, bw, h, tierColor(item.tier));
    if (i % 5 === 0 || i === liveOptions.length - 1) s.addText(String(indexOf(item.id) + 1), text({ x: at(i) - 0.2, y: topBase + 0.06, w: bw + 0.4, h: 0.26, fontSize: 12, color: C.muted, align: "center" }));
  });
  const base = 5.95, maxFinal = Math.max(...liveOptions.map((item) => item.pFinal)), scale = maxFinal > 0 ? 1.3 / maxFinal : 0;
  hair(s, base, M, CW, C.faint);
  liveOptions.forEach((item, i) => {
    let y = base;
    for (const [value, color] of [[item.pWanted || 0, C.ink], [item.pAdjusted || 0, C.amber], [item.pRejected || 0, C.neg]]) {
      const h = value * scale;
      if (h > 0.004) {
        box(s, at(i), y - h, bw, h, color);
        y -= h;
      }
    }
  });
  s.addText(`下图最高 ${pct(maxFinal)}`, text({ x: W - M - 1.6, y: base - 1.3 - 0.26, w: 1.6, h: 0.22, fontSize: 12, color: C.faint, align: "right" }));
  const legend = [["录到所报专业", C.ink], ["被调剂", C.amber], ["退档", C.neg], ["柱子的颜色表示梯队", ""]];
  let lx = M;
  for (const [name, color] of legend) {
    if (color) box(s, lx, base + 0.15, 0.13, 0.13, color);
    else s.addShape(pres.shapes.OVAL, { x: lx, y: base + 0.15, w: 0.13, h: 0.13, fill: { color: tierColor("稳") }, line: { type: "none" } });
    s.addText(name, text({ x: lx + 0.2, y: base + 0.08, w: 3.2, h: 0.28, fontSize: 13, color: C.text }));
    lx += name.length > 8 ? 2.9 : 2.1;
  }
  if (options.length !== liveOptions.length) s.addText(`不含 ${options.length - liveOptions.length} 个不可填报或缺数据的志愿`, text({ x: M, y: base + 0.5, w: CW, h: 0.28, fontSize: 12, color: C.muted }));
}

// 7 风险清单（按高度分页，必须处理的排前面）
if (checks.length) {
  const order = { error: 0, warn: 1, info: 2 };
  const sorted = [...checks].sort((a, b) => (order[a.level] ?? 3) - (order[b.level] ?? 3));
  const colW = [1.5, 10.63];
  const pagesOfChecks = paginate(sorted.map((check) => [LEVEL[check.level]?.label || check.level, check.message]), colW, BOTTOM - TOP, 12);
  pagesOfChecks.forEach((page, pageIndex) => {
    const s = contentSlide("风险清单", pagesOfChecks.length > 1 ? `先清掉「必须处理」（${pageIndex + 1} / ${pagesOfChecks.length}）` : "先清掉「必须处理」");
    addTable(s, { x: M, y: TOP, colW, head: ["级别", "说明"], rows: page, maxH: BOTTOM - TOP, sizes: [14, 13, 12], pad: 0.3, colorOf: (value, i, j) => (j === 0 ? LEVEL[sorted.find((check) => (LEVEL[check.level]?.label || check.level) === value)?.level]?.color || C.text : C.text) });
  });
} else {
  const s = contentSlide("风险清单", "没有发现结构性问题");
  s.addText("志愿数量、梯队结构、重复志愿、选科与调剂都没有发现问题。填报前仍要逐条对照招生计划核对。", text({ x: M, y: TOP, w: CW, h: 1.2, fontSize: 18, color: C.text }));
}

// 8 方案比选
if (decide?.alternatives?.length) {
  const section = spec.decision || {};
  const ranked = [...decide.alternatives].sort((a, b) => (a.rank ?? 99) - (b.rank ?? 99));
  const flip = decide.flip || null;
  const nameOf2 = (id) => decide.alternatives.find((item) => item.id === id)?.name || id;
  const s = contentSlide("方案比选", str(section.title) || (flip ? `${nameOf2(flip.top)} 与 ${nameOf2(flip.runnerUp)} 相差 ${flip.gap} 分：结论${flip.verdict}` : "几个候选放在一起比"));
  const rows = ranked.map((item) => (item.veto?.length ? ["排除", item.name, "不可选", "—", item.veto.join("；"), ""] : [item.rank ? String(item.rank) : "—", item.name, Number.isFinite(item.total) ? item.total.toFixed(1) : "—", Number.isFinite(item.top1Share) ? pct(item.top1Share, 0) : "—", (item.strengths || []).join("、") || "—", (item.weaknesses || []).join("、") || "—"]));
  addTable(s, { x: M, y: TOP, colW: [0.7, 3.2, 0.9, 1.6, 2.7, 3.03], head: ["排名", "候选", "总分", "居第一的占比", "领先维度", "落后维度"], rows, maxH: BOTTOM - TOP - (str(section.text) ? 1.3 : 0), sizes: [14, 13, 12], align: ["center", "left", "center", "center", "left", "left"], pad: 0.2, colorOf: (value, i, j) => (j === 0 ? (value === "1" ? C.pos : value === "排除" ? C.neg : C.text) : j === 2 && value === "不可选" ? C.neg : j === 1 ? C.ink : C.text) });
  if (str(section.text)) {
    const note = str(section.text);
    box(s, M, BOTTOM - 1.12, CW, 1.05, C.tint);
    put(s, note, M + 0.18, BOTTOM - 1.02, CW - 0.36, 0.85, fitSize(note, CW - 0.36, 0.85, [15, 14, 13, 12], "方案比选的结论"), C.text, { valign: "middle" });
  }
}

// 9 关键取舍
if (listOf(spec.trades?.items).length) {
  const section = spec.trades;
  const s = contentSlide("关键取舍", str(section.title) || "几个绕不开的选择");
  const items = listOf(section.items).slice(0, 4);
  const gap = 0.3, cols = items.length === 1 ? 1 : 2, rows = Math.ceil(items.length / cols), ch = (BOTTOM - TOP - gap * (rows - 1)) / rows, cw = (CW - gap * (cols - 1)) / cols;
  items.forEach((item, i) => {
    const x = M + (i % cols) * (cw + gap), y = TOP + Math.floor(i / cols) * (ch + gap);
    box(s, x, y, cw, ch, C.tint);
    const name = str(item.name), body = str(item.text);
    s.addText(String(i + 1).padStart(2, "0"), text({ x: x + 0.28, y: y + 0.2, w: 0.6, h: 0.28, fontSize: 13, bold: true, color: C.faint }));
    const nameSize = fitSizeLines(name, cw - 0.56, 0.95, [22, 20, 18, 16], `取舍「${name}」的标题`);
    const nameHeight = blockHeight(name, cw - 0.56, nameSize);
    put(s, name, x + 0.28, y + 0.54, cw - 0.56, nameHeight, nameSize, C.ink, { bold: true });
    if (body) {
      const size = fitSize(body, cw - 0.56, ch - 0.8 - nameHeight, [15, 14, 13, 12], `取舍「${name}」的说明`);
      put(s, body, x + 0.28, y + 0.64 + nameHeight, cw - 0.56, ch - 0.84 - nameHeight, size, C.text);
    }
  });
}

// 10 下一步
if (listOf(spec.actions?.items).length) {
  const section = spec.actions;
  const s = contentSlide("下一步", str(section.title) || "接下来要做什么");
  const verdict = str(section.verdict);
  const redlines = listOf(section.redlines).map((r) => String(r).trim()).filter(Boolean);
  let top = TOP;
  if (verdict) {
    band(s, top - 0.04, 0.72);
    s.addText(verdict, text({ x: M, y: top - 0.04, w: CW, h: 0.72, fontSize: fitSize(verdict, CW, 0.62, [18, 17, 16, 15, 14], "下一步的总判断"), bold: true, color: C.ink, valign: "middle" }));
    top += 0.94;
  }
  const redH = redlines.length ? 1.0 : 0;
  const items = listOf(section.items).slice(0, 4);
  const rowH = (BOTTOM - top - (redH ? redH + 0.18 : 0)) / items.length;
  items.forEach((item, i) => {
    const y = top + i * rowH;
    if (i > 0) hair(s, y);
    const horizon = str(item.horizon);
    s.addText(horizon, text({ x: M, y, w: 2.5, h: rowH, fontSize: fitSize(horizon, 2.5, rowH - 0.2, [17, 16, 15, 14], "下一步的时间档"), bold: true, color: C.ink, valign: "middle" }));
    const bx = M + 2.7, bw = W - M - bx;
    const lines = listOf(item.items).map((t) => String(t).trim()).filter(Boolean);
    const size = fitSize(lines.join(""), bw - 0.22, rowH - 0.24 - (lines.length - 1) * 0.1, [15, 14, 13, 12], `「${horizon}」的动作`);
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
  const s = contentSlide("数据来源与局限", str(section.title) || "这份方案没看到什么", true);
  const lx = M, lw = 5.5, rx = 7.1, rw = W - M - rx;
  const join = (v) => listOf(v).map((t) => String(t).trim()).filter(Boolean).join("；");
  const put2 = (x, y, w, name, body, color) => {
    if (!body) return y;
    label(s, name, x, y, w, true);
    const size = fitSize(body, w, 1.5, [16, 15, 14, 13, 12], `数据来源页「${name}」`);
    const h = blockHeight(body, w, size);
    s.addText(body, text({ x, y: y + 0.28, w, h, fontSize: size, color }));
    hair(s, y + 0.28 + h + 0.14, x, w, C.darkLine);
    return y + 0.28 + h + 0.34;
  };
  let ly = put2(lx, TOP, lw, "用了什么数据", [str(section.method), str(section.covered)].filter(Boolean).join("\n"), C.onDark);
  ly = put2(lx, ly, lw, "口径", str(section.sample), C.onDark);
  put2(lx, ly, lw, "没采用的", join(section.excluded), C.onDarkMuted);
  let ry = put2(rx, TOP, rw, "没覆盖到（可能影响结论）", str(section.notCovered), C.amber);
  put2(rx, ry, rw, "待核实", join(section.pending), C.onDark);
}

// 12 附录：组内专业明细（按高度分页）
if (useGroup && options.some((item) => (item.majors || []).length)) {
  const slots = Math.max(1, ...options.map((item) => (item.majors || []).length));
  const majorWidth = (CW - 0.4 - 2.6 - 0.9 - 1.0) / slots;
  const colW = [0.4, 2.6, 0.9, ...Array.from({ length: slots }, () => majorWidth), 1.0];
  const head = ["序", "院校", "专业组", ...Array.from({ length: slots }, (_, i) => `专业 ${i + 1}`), "服从调剂"];
  const rows = options.map((item, i) => [String(i + 1), item.school, item.group || "", ...Array.from({ length: slots }, (_, k) => (item.majors || [])[k] || ""), item.ok ? (item.obey === false ? "不服从" : "服从") : ""]);
  const pagesOfRows = paginate(rows, colW, BOTTOM - TOP, 12);
  pagesOfRows.forEach((page, pageIndex) => {
    const s = contentSlide("附录", pagesOfRows.length > 1 ? `组内专业志愿明细（${pageIndex + 1} / ${pagesOfRows.length}）` : "组内专业志愿明细");
    addTable(s, { x: M, y: TOP, colW, head, rows: page, maxH: BOTTOM - TOP, sizes: [13, 12], pad: 0.2, align: ["center", "left", "center", ...Array.from({ length: slots }, () => "left"), "center"], colorOf: (value, i, j) => (j === 1 ? C.ink : value === "不服从" ? C.neg : C.text) });
  });
}

// ---------- 中文字体补丁 ----------
// 旧版 pptxgenjs 只写拉丁字体（a:latin），中文会回退成主题字体；这里给没有配套东亚字体的拉丁字体补上同名的东亚字体（a:ea）。
// 新版 pptxgenjs 自己会写 a:ea，这时补丁不会改动任何东西。
async function patchEastAsianFont(file) {
  if (!JSZip) {
    warnings.push("未找到 jszip，已跳过中文字体补丁：在 PowerPoint 里中文可能显示为默认字体");
    return;
  }
  const archive = await JSZip.loadAsync(readFileSync(file));
  const pattern = /<a:latin ([^/>]*)\/>(?!\s*<a:ea)/g;
  for (const name of Object.keys(archive.files)) {
    if (!/^ppt\/(slides|notesSlides)\/[^/]+\.xml$/.test(name)) continue;
    const before = await archive.file(name).async("string");
    const after = before.replace(pattern, (match, attributes) => `<a:latin ${attributes}/><a:ea ${attributes.replace(/charset="[^"]*"/, 'charset="-122"')}/>`);
    if (after !== before) archive.file(name, after);
  }
  writeFileSync(file, await archive.generateAsync({ type: "nodebuffer", compression: "DEFLATE" }));
}

mkdirSync(dirname(outputPath), { recursive: true });
await pres.writeFile({ fileName: outputPath });
if (!args.noFontPatch) await patchEastAsianFont(outputPath);

console.log(`已生成：${outputPath}（${pages} 页）`);
for (const message of warnings) console.log(`提示：${message}`);
flushWarnings();
