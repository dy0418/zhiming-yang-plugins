#!/usr/bin/env node
/**
 * 个股投资决策报告 PPT 生成器：把 deck JSON（字段见 ../references/deck-guide.md）转成 16:9 的 .pptx。
 *
 * 用法：node build-deck.mjs <report.deck.json> [-o <输出.pptx>] [--font <字体>] [--no-font-patch]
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
const W = 13.33, H = 7.5, M = 0.7, CW = W - 2 * M;
const TOP = 1.72, BOTTOM = 6.8;
const LINE = 1.36; // 微软雅黑的行高约为字号的 1.3 倍，这里再留一点余量
const C = {
  bg: "FFFFFF", ink: "1C2434", text: "2E3748", muted: "6B7485", faint: "A0A8B8",
  line: "DCE0E8", tint: "F4F5F8", onDark: "F7F8FA", onDarkMuted: "AAB2C2", darkLine: "36405A",
  accent: "1F6FB2", accentSoft: "E3EEF8", teal: "1F8A70", amber: "B7791F", amberSoft: "FBEFD9", neg: "B42318", warn: "F2C572",
};
const ACTIONS = {
  买入: { color: C.teal },
  逢低买入: { color: C.teal },
  持有: { color: C.accent },
  观察: { color: C.amber },
  减持: { color: C.neg },
  回避: { color: C.neg },
};

// ---------- 文字度量：估行数、选字号 ----------
const str = (v) => (typeof v === "string" || typeof v === "number" ? String(v).trim() : "");
const listOf = (v) => (Array.isArray(v) ? v : []);
const sec = (v) => (v && typeof v === "object" && !Array.isArray(v) ? v : {});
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
  // 最小字号下能排几行、每行几个字；估出来不足一行时按一行报，免得出现「压到 0 字以内」
  const lines = Math.max(1, Math.floor(((boxH - 0.06) * 72) / (min * LINE)));
  const room = lines * Math.floor(((boxW * 72) / min) * (1 / 1.05));
  warnings.push(`${where}：文字放不下，已用最小字号 ${min}pt，建议压到 ${room} 字以内`);
  return min;
}
// 标题类文字：优先选一个让每一行都不折行的字号
function fitSizeLines(text, boxW, boxH, sizes, where) {
  const lines = String(text).split("\n");
  for (const fontSize of sizes) {
    if (lines.every((line) => countLines(line, boxW, fontSize) === 1) && blockHeight(text, boxW, fontSize) <= boxH) return fontSize;
  }
  return fitSize(text, boxW, boxH, sizes, where);
}
// 单个短段落：在放得下的字号里，优先选不会让某一行只剩一个字的
function fitSizeLabel(text, boxW, boxH, sizes, where) {
  let fallback = 0;
  for (const fontSize of sizes) {
    if (blockHeight(text, boxW, fontSize) > boxH) continue;
    if (!fallback) fallback = fontSize;
    // 每行能放的字数按实际字宽估，不留余量，否则会以为最后一个字放得下
    const usable = ((boxW * 72) / fontSize) * 0.96;
    const orphan = String(text).split("\n").some((line) => {
      const w = emWidth(line);
      const lines = Math.ceil(w / usable);
      return lines > 1 && w - (lines - 1) * usable < 2.4;
    });
    if (!orphan) return fontSize;
  }
  return fallback || fitSize(text, boxW, boxH, sizes, where);
}
const signed = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? `${n > 0 ? "+" : ""}${n}%` : str(v);
};
const isDown = (text) => String(text).startsWith("-");

// ---------- 读取并校验 spec ----------
if (!args.spec) fail(["用法：node build-deck.mjs <report.deck.json> [-o <输出.pptx>]"]);
let spec;
try {
  spec = JSON.parse(readFileSync(args.spec, "utf8").replace(/^\uFEFF/, ""));
} catch (error) {
  fail([`读取或解析 ${args.spec} 失败：${error.message}`]);
}

const meta = sec(spec && spec.meta);
const S = {};
for (const key of ["verdict", "scorecard", "growth", "quality", "valuation", "scenarios", "plan", "risks", "sources"]) S[key] = sec(spec[key]);
if (!str(meta.name)) problems.push("meta.name 必填：公司简称");
if (!str(meta.code)) problems.push("meta.code 必填：证券代码");
if (!(Number(meta.price) > 0)) problems.push("meta.price 必填：现价，数字");
if (!str(meta.priceTime)) problems.push("meta.priceTime 必填：行情时间，如 2026-12-11 15:00");
if (!str(meta.reportDate)) problems.push("meta.reportDate 必填：报告日期，如 2026-12-13");
if (!ACTIONS[str(S.verdict.action)]) problems.push(`verdict.action 必填，取 ${Object.keys(ACTIONS).join("、")} 之一`);
if (listOf(S.verdict.items).length < 2) problems.push("verdict.items 至少两条：结论的要点");
if (!str(S.sources.notCovered)) problems.push("sources.notCovered 必填：没有覆盖到什么");
const ladder = sec(S.valuation.ladder);
if (ladder.min !== undefined && !(Number(ladder.max) > Number(ladder.min))) problems.push("valuation.ladder 的 max 必须大于 min");
if (problems.length) fail(problems);

const scores = listOf(S.scorecard.items).map((item) => (typeof item === "string" ? { name: item } : sec(item))).slice(0, 10);
if (scores.length && scores.length !== 10) warnings.push(`评分卡有 ${scores.length} 个维度，通常应当是 10 个`);
const annual = listOf(S.growth.annual).map(sec).slice(0, 6);
// 季度表放在柱状图下面，最多四行才放得下
const quarters = listOf(S.growth.quarters).map(sec).slice(0, 4);

const { pptxgen, JSZip } = loadDeps();
const FONT = args.font;
const pres = new pptxgen();
pres.layout = "LAYOUT_WIDE";
pres.title = `${str(meta.name)}（${str(meta.code)}）投资决策报告`;
pres.subject = "个股投资决策报告";
pres.author = str(meta.author) || "股票投资分析专家";

let seq = 0;
let pages = 0;
const text = (o) => ({ fontFace: FONT, margin: 0, ...o });
const hair = (s, y, x = M, w = CW, color = C.line) => s.addShape(pres.shapes.LINE, { x, y, w, h: 0, line: { color, width: 0.75 } });
const hairV = (s, x, y, h, color = C.line) => s.addShape(pres.shapes.LINE, { x, y, w: 0, h, line: { color, width: 0.75 } });
const box = (s, x, y, w, h, fill) => s.addShape(pres.shapes.RECTANGLE, { x, y, w, h, fill: { color: fill }, line: { type: "none" } });
const band = (s, y, h) => box(s, 0, y, W, h, C.tint);
const scoreColor = (score) => (score === null ? C.faint : score >= 4 ? C.teal : score >= 3 ? C.ink : C.neg);
const tone = (name) => ACTIONS[str(name)].color;

function contentSlide(kicker, title, dark = false) {
  const s = pres.addSlide();
  pages += 1;
  seq += 1;
  s.background = { color: dark ? C.ink : C.bg };
  s.addText(`${String(seq).padStart(2, "0")}　${kicker}`, text({ x: M, y: 0.4, w: CW, h: 0.3, fontSize: 13, color: dark ? C.onDarkMuted : C.muted, charSpacing: 1 }));
  const size = fitSize(title, CW, 0.95, [32, 30, 28, 26, 24, 22, 20], `第 ${pages} 页标题`);
  s.addText(title, text({ x: M, y: 0.74, w: CW, h: 0.95, fontSize: size, bold: true, color: dark ? C.onDark : C.ink, valign: "top" }));
  s.addText(`${str(meta.name)}（${str(meta.code)}）· ${str(meta.reportType) || "投资决策报告"}　｜　${str(meta.reportDate)}`, text({ x: M, y: H - 0.48, w: 9.5, h: 0.28, fontSize: 12, color: dark ? C.onDarkMuted : C.muted }));
  s.addText(String(pages), text({ x: W - M - 0.6, y: H - 0.48, w: 0.6, h: 0.28, fontSize: 12, color: dark ? C.onDarkMuted : C.muted, align: "right" }));
  return s;
}
const label = (s, value, x, y, w, dark = false) => s.addText(value, text({ x, y, w, h: 0.26, fontSize: 12, color: dark ? C.onDarkMuted : C.muted, charSpacing: 1 }));

// 带小方块标记的条目列表，顶部有栏目名；所有条目共用一个字号，放不下时提示
function listBlock(s, items, x, y, w, h, name, marker, where, dark = false) {
  const list = items.map(str).filter(Boolean);
  if (!list.length) return;
  label(s, name, x, y, w, dark);
  const tw = w - 0.3;
  const room = h - 0.34;
  if (room < 0.3) {
    warnings.push(`${where}「${name}」：区域太矮，放不下条目`);
    return;
  }
  const totalAt = (fontSize) => list.reduce((n, t) => n + blockHeight(t, tw, fontSize) + 0.12, 0) - 0.12;
  const size = [16, 15, 14, 13, 12].find((candidate) => totalAt(candidate) <= room) ?? 12;
  if (totalAt(12) > room) warnings.push(`${where}「${name}」：条目放不下，已用最小字号，建议精简`);
  const total = totalAt(size);
  const gap = list.length > 1 ? Math.min(0.4, (room - total) / (list.length - 1)) : 0;
  let cy = y + 0.34;
  for (const t of list) {
    const bh = blockHeight(t, tw, size);
    s.addShape(pres.shapes.RECTANGLE, { x, y: cy + (size * LINE) / 144 - 0.055, w: 0.11, h: 0.11, fill: { color: marker }, line: { type: "none" } });
    s.addText(t, text({ x: x + 0.3, y: cy, w: tw, h: bh, fontSize: size, color: dark ? C.onDark : C.text }));
    cy += bh + gap;
  }
}

// 通用表格：按可用高度选字号，有余量时把行高撑开
function addTable(s, { x, y, colW, head, rows, maxH, sizes = [14, 13, 12], align = [], colorOf, pad = 0 }) {
  if (!rows.length) return y;
  const cellText = (c) => (typeof c === "string" || typeof c === "number" ? String(c) : c && typeof c === "object" ? String(c.text ?? "") : String(c ?? ""));
  let size = sizes[sizes.length - 1], heights = [], total = 0;
  for (const candidate of sizes) {
    heights = rows.map((row) => Math.max(...row.map((c, j) => countLines(cellText(c), colW[j] - 0.18, candidate))) * (candidate * LINE) / 72 + 0.12);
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
  const border = [{ type: "none" }, { type: "none" }, { type: "solid", pt: 0.75, color: "E4E7EE" }, { type: "none" }];
  const none = [{ type: "none" }, { type: "none" }, { type: "none" }, { type: "none" }];
  const body = rows.map((row, i) => row.map((c, j) => ({ text: cellText(c), options: { color: colorOf ? colorOf(cellText(c), i, j) : C.text, fill: { color: i % 2 ? "F8F9FB" : C.bg }, align: align[j] || "left", border } })));
  const header = head.map((h) => ({ text: h, options: { bold: true, color: C.onDark, fill: { color: C.ink }, border: none } }));
  s.addTable([header, ...body], { x, y, w: colW.reduce((a, b) => a + b, 0), colW, rowH: [0.44, ...heights], fontFace: FONT, fontSize: size, valign: "middle", margin: [3, 6, 3, 6], autoPage: false });
  return y + total;
}

// 左边是栏目名、右边是一段文字的若干行；note 是每行下面的补充小字
function groupRows(s, items, { x, y, w, h, labelW, where, sizes = [16, 15, 14, 13, 12] }) {
  const rows = items.map(sec).filter((it) => str(it.label) && str(it.value));
  if (!rows.length) return;
  const rowH = h / rows.length, bx = x + labelW + 0.2, bw = w - labelW - 0.2;
  rows.forEach((it, i) => {
    const ry = y + i * rowH;
    if (i > 0) hair(s, ry, x, w);
    const name = str(it.label);
    s.addText(name, text({ x, y: ry, w: labelW, h: rowH, fontSize: fitSizeLabel(name, labelW, rowH - 0.2, [17, 16, 15, 14], `${where}「${name}」`), bold: true, color: C.ink, valign: "middle" }));
    const value = str(it.value), extra = str(it.note);
    // 有补充小字时，内容占行的上部，小字贴在行底，两者不重叠
    const valueH = extra ? rowH - 0.3 : rowH - 0.1;
    const size = fitSizeLabel(value, bw, valueH, sizes, `${where}「${name}」的内容`);
    const vh = blockHeight(value, bw, size);
    const vy = ry + (valueH - vh) / 2;
    s.addText(value, text({ x: bx, y: vy, w: bw, h: vh, fontSize: size, color: C.text }));
    if (extra) s.addText(extra, text({ x: bx, y: ry + rowH - 0.28, w: bw, h: 0.24, fontSize: 12, color: C.muted }));
  });
}

// 1 封面
{
  const s = pres.addSlide();
  pages += 1;
  s.background = { color: C.ink };
  const lw = 7.4;
  s.addText("个股投资决策报告", text({ x: M, y: 0.8, w: lw, h: 0.35, fontSize: 16, color: C.onDarkMuted, charSpacing: 3 }));
  const headline = str(meta.headline) || str(S.verdict.thesis) || "投资决策报告";
  const size = fitSizeLabel(headline, lw, 2.5, [38, 36, 32, 30, 28, 26, 24, 22], "封面标题");
  const wrapped = headline.split("\n").findIndex((line) => countLines(line, lw, size) > 1);
  // 兜底到最小字号仍要折行时 fitSizeLabel 已经提示过，这里只管「字号没问题但某一行太长」
  if (wrapped !== -1 && countLines(headline.split("\n")[wrapped], lw, size) > 1 && size > 22) warnings.push(`封面标题第 ${wrapped + 1} 行会自动折行：建议用换行在合适的位置断开，或把这一行压到 ${Math.floor(((lw * 72) / size) * (1 / 1.05))} 字以内`);
  s.addText(headline, text({ x: M, y: 1.4, w: lw, h: blockHeight(headline, lw, size), fontSize: size, bold: true, color: C.onDark, valign: "top" }));
  const title = `${str(meta.name)}（${str(meta.code)}）`;
  s.addText(title, text({ x: M, y: 4.25, w: lw, h: 0.7, fontSize: fitSizeLines(title, lw, 0.7, [36, 32, 28, 24], "封面公司名"), bold: true, color: C.onDark }));
  const facts = [`现价 ${meta.price}　行情截至 ${str(meta.priceTime)}`, `报告日期 ${str(meta.reportDate)}${str(meta.horizon) ? `　投资期限 ${str(meta.horizon)}` : ""}`, str(meta.author) ? `制作 ${str(meta.author)}` : ""].filter(Boolean);
  s.addText(facts.join("\n"), text({ x: M, y: 5.15, w: lw, h: 1.2, fontSize: 16, color: C.onDarkMuted, paraSpaceAfter: 6 }));

  const px = 8.6, pw = W - M - px, py = 1.2, ph = 5.1, ix = px + 0.45, iw = pw - 0.9;
  box(s, px, py, pw, ph, tone(S.verdict.action));
  s.addText("结论", text({ x: ix, y: py + 0.36, w: iw, h: 0.3, fontSize: 15, color: C.onDarkMuted, charSpacing: 3 }));
  s.addText(str(S.verdict.action), text({ x: ix, y: py + 0.72, w: iw, h: 1.2, fontSize: fitSizeLines(str(S.verdict.action), iw, 1.2, [64, 56, 48, 40], "封面结论"), bold: true, color: C.bg, valign: "middle" }));
  hair(s, py + 2.12, ix, iw, C.darkLine);
  // 三个指标上下排：小字是名称，大字是数值
  [["综合评分", `${str(S.verdict.score) || "--"} 分　${str(S.verdict.grade) || "--"} 档`], ["评估价值", str(S.verdict.fairValue) || "未给出"], ["买入区间", str(S.verdict.buyZone) || "未给出"]].forEach(([name, value], i) => {
    const y = py + 2.28 + i * 0.68;
    s.addText(name, text({ x: ix, y, w: iw, h: 0.24, fontSize: 13, color: C.onDarkMuted }));
    s.addText(value, text({ x: ix, y: y + 0.22, w: iw, h: 0.44, fontSize: fitSize(value, iw, 0.44, [22, 20, 18, 16, 14], `封面「${name}」`), bold: true, color: C.bg, valign: "middle" }));
  });
  s.addText(`安全边际 ${str(S.verdict.marginOfSafety) || "--"}`, text({ x: ix, y: py + 4.45, w: iw, h: 0.3, fontSize: 14, bold: true, color: C.bg, valign: "middle" }));
  // 免责声明放在封面左下角，不挤在结论色块里
  s.addText("基于公开数据的研究分析，不构成投资建议，不保证收益", text({ x: M, y: 6.75, w: lw + 0.4, h: 0.3, fontSize: 12, color: C.onDarkMuted }));
}

// 2 结论
{
  const s = contentSlide("结论", str(S.verdict.title) || "一页看懂这次判断");
  const items = listOf(S.verdict.items).map((item) => (typeof item === "string" ? { text: item } : sec(item))).slice(0, 5);
  const lx = M, lw = 3.9, rx = M + lw + 0.7, rw = W - M - rx, top = TOP - 0.04;
  const rows = [
    ["动作", str(S.verdict.action)],
    ["综合评分", `${str(S.verdict.score) || "--"} 分，${str(S.verdict.grade) || "--"} 档`],
    ["评估价值", str(S.verdict.fairValue)],
    ["买入区间", str(S.verdict.buyZone)],
    ["安全边际", str(S.verdict.marginOfSafety)],
  ].filter((r) => r[1]);
  const invalidation = str(S.verdict.invalidation);
  // 行高一点好看，但要给下面的证伪条件留出位置
  const step = Math.min(0.98, (BOTTOM - top - (invalidation ? 1.0 : 0)) / Math.max(1, rows.length));
  let y = top;
  for (const [name, value] of rows) {
    label(s, name, lx, y, lw);
    const size = fitSizeLabel(value, lw, step - 0.3, [20, 18, 17, 16, 15, 14], `结论左栏「${name}」`);
    s.addText(value, text({ x: lx, y: y + 0.26, w: lw, h: step - 0.3, fontSize: size, bold: true, color: name === "动作" ? tone(S.verdict.action) : C.ink, valign: "middle" }));
    y += step;
    hair(s, y - 0.06, lx, lw);
  }
  if (invalidation) listBlock(s, [invalidation], lx, y + 0.02, lw, BOTTOM - y - 0.02, "证伪条件", C.neg, "结论左栏");
  // 每条要点先按平均行高选一组字号（导语加正文放得下的最大的一组），行高再按各自的实际高度分配：
  // 正文需要两行时整条变高，不会压到下一条上；多出来的空白平均分给各行
  const pad = 0.08, gap = 0.03, tw = rw - 0.75;
  const POINT_SIZES = [[22, 17], [20, 16], [19, 15], [18, 14], [17, 14], [17, 13], [16, 13], [16, 12], [15, 12], [15, 11], [14, 10]];
  const fitted = items.map((item, i) => {
    const lead = str(item.lead), body = str(item.text);
    const fair = (BOTTOM - top) / items.length - 2 * pad;
    let choice = null;
    for (const [leadSize, bodySize] of POINT_SIZES) {
      const lines = body ? countLines(body, tw, bodySize) : 0;
      const height = ((lead ? leadSize : 0) * LINE + lines * bodySize * LINE) / 72 + (lead && body ? gap : 0);
      choice = { lead, body, leadSize, bodySize, height, lines };
      if (height <= fair) break;
    }
    if (choice.height > fair) warnings.push(`结论 ${i + 1} 的正文：文字放不下，已用最小字号，建议压到 ${2 * Math.floor(((tw * 72) / 12) * (1 / 1.05))} 字以内`);
    return choice;
  });
  const spare = Math.max(0, BOTTOM - top - fitted.reduce((sum, item) => sum + item.height + 2 * pad, 0)) / items.length;
  let ry = top;
  fitted.forEach((item, i) => {
    if (i > 0) hair(s, ry, rx, rw);
    s.addText(String(i + 1).padStart(2, "0"), text({ x: rx, y: ry + pad, w: 0.6, h: 0.5, fontSize: 22, bold: true, color: C.faint }));
    let cy = ry + pad;
    if (item.lead) {
      s.addText(item.lead, text({ x: rx + 0.75, y: cy, w: tw, h: (item.leadSize * LINE) / 72, fontSize: item.leadSize, bold: true, color: C.ink }));
      cy += (item.leadSize * LINE) / 72 + gap;
    }
    if (item.body) s.addText(item.body, text({ x: rx + 0.75, y: cy, w: tw, h: (item.lines * item.bodySize * LINE) / 72, fontSize: item.bodySize, color: C.text }));
    ry += item.height + 2 * pad + spare;
  });
}

// 3 评分卡
if (scores.length) {
  const s = contentSlide("评分卡", str(S.scorecard.title) || "十个维度：强在哪，弱在哪");
  const note = str(S.scorecard.note);
  const top = TOP - 0.04, rowH = Math.min(0.52, (BOTTOM - (note ? 0.36 : 0) - top) / scores.length);
  // 每行四段的横向范围互不重叠：名称 M 到 2.25，权重 2.3 到 3.0，条形 3.3 到 6.5，得分 6.7 到 7.5，理由 7.75 起
  const nx = M, nw = 1.55, wx = M + 1.6, ww = 0.7, tx = M + 2.6, tw = 3.2, sx = tx + tw + 0.2, sw = 0.8, rx = sx + sw + 0.25, rw = W - M - rx;
  scores.forEach((item, i) => {
    const y = top + i * rowH;
    if (i > 0) hair(s, y);
    const score = item.score === null || item.score === undefined ? null : Number(item.score);
    const name = str(item.name);
    s.addText(name, text({ x: nx, y, w: nw, h: rowH, fontSize: fitSizeLabel(name, nw, rowH - 0.16, [17, 16, 15, 14, 13], `评分卡「${name}」`), bold: true, color: C.ink, valign: "middle" }));
    if (str(item.weight)) s.addText(`权重 ${str(item.weight)}`, text({ x: wx, y, w: ww, h: rowH, fontSize: 12, color: C.muted, valign: "middle" }));
    const barY = y + rowH / 2 - 0.13;
    box(s, tx, barY, tw, 0.26, C.tint);
    if (score !== null && Number.isFinite(score)) box(s, tx, barY, (tw * Math.max(0, Math.min(5, score))) / 5, 0.26, scoreColor(score));
    s.addText(score === null || !Number.isFinite(score) ? "没有数据" : `${score} / 5`, text({ x: sx, y, w: sw, h: rowH, fontSize: 14, bold: true, color: scoreColor(score), valign: "middle" }));
    const reason = str(item.note);
    if (reason) s.addText(reason, text({ x: rx, y, w: rw, h: rowH, fontSize: fitSize(reason, rw, rowH - 0.1, [14, 13, 12], `评分卡「${name}」的理由`), color: C.text, valign: "middle" }));
  });
  if (note) s.addText(note, text({ x: M, y: BOTTOM - 0.32, w: CW, h: 0.3, fontSize: fitSize(note, CW, 0.3, [12], "评分卡说明"), color: C.muted }));
}

// 4 成长与盈利
if (annual.length || quarters.length) {
  const s = contentSlide("财务与经营", str(S.growth.title) || "收入与利润：还在长吗，长得多快");
  const top = TOP - 0.04, lw = 5.3, rx = M + lw + 0.7, rw = W - M - rx;
  const CHART_H = 1.8;
  // 柱状图下面依次是年份标签和「单季同比」的栏目名，再往下才是季度表
  const chartBottom = top + 0.62 + CHART_H + 0.75;
  if (annual.length) {
    label(s, "营业收入与归母净利润（亿）", M, top, 2.5);
    // 图例放在标题行的右端
    box(s, M + lw - 2.75, top + 0.07, 0.13, 0.13, C.accent);
    s.addText("营业收入", text({ x: M + lw - 2.55, y: top, w: 1.0, h: 0.28, fontSize: 12, color: C.muted }));
    box(s, M + lw - 1.45, top + 0.07, 0.13, 0.13, C.ink);
    s.addText("归母净利润", text({ x: M + lw - 1.25, y: top, w: 1.25, h: 0.28, fontSize: 12, color: C.muted }));
    const chartTop = top + 0.62;
    const numbers = annual.flatMap((row) => [Number(row.revenue), Number(row.netProfit)]).filter((v) => Number.isFinite(v) && v > 0);
    const max = Math.max(0.001, ...numbers) * 1.22;
    const step = lw / annual.length;
    const barW = Math.min(0.46, step * 0.3);
    hair(s, chartTop + CHART_H, M, lw);
    annual.forEach((row, i) => {
      const cx = M + step * (i + 0.5);
      const rev = Number(row.revenue), profit = Number(row.netProfit);
      if (Number.isFinite(rev) && rev > 0) {
        const bh = (CHART_H * rev) / max;
        box(s, cx - barW - 0.03, chartTop + CHART_H - bh, barW, bh, C.accent);
        s.addText(str(row.revenue), text({ x: cx - step / 2, y: chartTop + CHART_H - bh - 0.28, w: step, h: 0.26, fontSize: 12, color: C.ink, align: "center" }));
      }
      if (Number.isFinite(profit) && profit > 0) box(s, cx + 0.03, chartTop + CHART_H - (CHART_H * profit) / max, barW, (CHART_H * profit) / max, C.ink);
      s.addText(str(row.period), text({ x: cx - step / 2, y: chartTop + CHART_H + 0.06, w: step, h: 0.26, fontSize: 13, color: C.muted, align: "center" }));
    });
    const tableEnd = addTable(s, { x: rx, y: top, colW: [0.85, 1.3, 1.25, 1.3, 1.23], head: ["年度", "收入", "同比", "归母净利", "同比"], rows: annual.map((row) => [str(row.period), str(row.revenue), signed(row.revenueYoY), str(row.netProfit), signed(row.netProfitYoY)]), maxH: 0.44 + annual.length * 0.44, align: ["left", "right", "right", "right", "right"], colorOf: (t, i, j) => (j === 0 ? C.ink : j === 2 || j === 4 ? (isDown(t) ? C.neg : C.teal) : C.text) });
    const points = listOf(S.growth.points).map(str).filter(Boolean).slice(0, 3);
    if (points.length) listBlock(s, points, rx, tableEnd + 0.2, rw, BOTTOM - tableEnd - 0.2, "怎么看这张表", C.ink, "成长要点");
  }
  if (quarters.length) {
    const qy = annual.length ? chartBottom : top;
    label(s, "单季同比", M, qy - 0.34, lw);
    addTable(s, { x: M, y: qy, colW: [lw / 3, lw / 3, lw / 3], head: ["季度", "收入同比", "归母净利同比"], rows: quarters.map((row) => [str(row.period), signed(row.revenueYoY), signed(row.netProfitYoY)]), maxH: BOTTOM - qy, pad: 0.12, align: ["left", "right", "right"], colorOf: (t, i, j) => (j === 0 ? C.ink : isDown(t) ? C.neg : C.teal) });
  }
}

// 5 财务质量
{
  const metrics = listOf(S.quality.metrics).map(sec).filter((item) => str(item.label)).slice(0, 6);
  const flags = listOf(S.quality.flags).map(sec).filter((item) => str(item.name)).slice(0, 6);
  const notes = listOf(S.quality.notes).map(str).filter(Boolean).slice(0, 2);
  const note = str(S.quality.note);
  if (metrics.length || flags.length || notes.length) {
    const s = contentSlide("财务与经营", str(S.quality.title) || "利润的质量：现金、负债与红旗");
    const top = TOP - 0.04, lw = 4.6, rx = M + lw + 0.7, rw = W - M - rx;
    if (metrics.length) {
      label(s, "关键指标", M, top, lw);
      const notesH = notes.length ? 0.78 + notes.length * 0.44 : 0;
      let y = top + 0.38;
      const room = Math.min(0.8, (BOTTOM - y - notesH) / metrics.length);
      const nameW = 1.9, remarkH = 0.21, valueW = lw - 1.9;
      const VALUE_SIZES = [24, 22, 20, 18, 16, 15, 14];
      const lineH = (fontSize) => (fontSize * LINE) / 72;
      // 所有数值用同一个字号：取每个数值在自己的格子里都放得下的最大字号。带说明小字的数值上方还要给小字留一行，
      // 所以它的高度比别的小，字号按它来定，整列才整齐
      const cells = metrics.map((item) => ({ ...item, remark: str(item.note), valueH: room - (str(item.note) ? remarkH : 0) }));
      let valueSize = VALUE_SIZES[0];
      for (const cell of cells) {
        const fit = VALUE_SIZES.find((fontSize) => lineH(fontSize) <= cell.valueH && countLines(str(cell.value), valueW, fontSize) === 1);
        if (!fit) warnings.push(`指标「${str(cell.label)}」的数值：文字放不下，已用最小字号 ${VALUE_SIZES[VALUE_SIZES.length - 1]}pt，建议压到 ${Math.floor(((valueW * 72) / 14) * (1 / 1.05))} 字以内`);
        valueSize = Math.min(valueSize, fit ?? VALUE_SIZES[VALUE_SIZES.length - 1]);
      }
      cells.forEach((cell, i) => {
        if (i > 0) hair(s, y, M, lw);
        const name = str(cell.label), value = str(cell.value), remark = cell.remark;
        const color = /命中|超过|为负|不足/.test(remark) && !/正常|没有/.test(remark) ? C.amber : C.ink;
        s.addText(name, text({ x: M, y, w: nameW, h: room, fontSize: fitSizeLabel(name, nameW, room - 0.1, [16, 15, 14, 13], `指标「${name}」`), color: C.text, valign: "middle" }));
        // 数值占行的上部（没有小字时占满一行并垂直居中），小字贴在行底，两者不重叠
        s.addText(value, text({ x: M + nameW, y, w: valueW, h: cell.valueH, fontSize: valueSize, bold: true, color, align: "right", valign: "middle" }));
        if (remark) s.addText(remark, text({ x: M + nameW, y: y + room - remarkH, w: valueW, h: remarkH, fontSize: 12, color: C.muted, align: "right" }));
        y += room;
      });
      if (notes.length) listBlock(s, notes, M, y + 0.1, lw, BOTTOM - y - 0.1, "提示", C.amber, "财务提示");
    }
    if (flags.length) {
      label(s, "红旗核实", rx, top, rw);
      addTable(s, { x: rx, y: top + 0.34, colW: [rw * 0.55, rw * 0.45], head: ["检查项", "结论"], rows: flags.map((item) => [str(item.name), str(item.verdict)]), maxH: BOTTOM - top - 0.34 - (note ? 0.36 : 0), pad: 0.2, colorOf: (t, i, j) => (j === 0 ? C.ink : /未核实|解释不通/.test(t) ? C.amber : /正常|已解释/.test(t) ? C.teal : C.text) });
      if (note) s.addText(note, text({ x: rx, y: BOTTOM - 0.32, w: rw, h: 0.3, fontSize: fitSize(note, rw, 0.3, [12], "财务质量说明"), color: C.muted }));
    }
  }
}

// 价格阶梯：一条竖轴，现价、买入区间和各情景的价值各标一处；标签靠得太近时上下错开
function drawLadder(s, axisX, top, w, h, ladder) {
  const min = Number(ladder.min), max = Number(ladder.max);
  const axisH = h - 0.3;
  const yOf = (v) => top + (axisH * (max - Math.min(max, Math.max(min, v)))) / (max - min);
  box(s, axisX - 0.03, top, 0.06, axisH, C.faint);
  // 刻度值和买入区间的名字放在轴的左边，和轴上的标记错开
  const tick = (name, y, color) => s.addText(name, text({ x: axisX - 1.0, y: y - 0.12, w: 0.7, h: 0.24, fontSize: 11, color, align: "right" }));
  tick(String(max), top, C.muted);
  tick(String(min), top + axisH, C.muted);
  const zone = listOf(ladder.buyZone).map(Number).filter((v) => Number.isFinite(v));
  if (zone.length === 2) {
    box(s, axisX - 0.26, yOf(zone[1]), 0.52, Math.max(0.06, yOf(zone[0]) - yOf(zone[1])), C.accentSoft);
    const mid = (yOf(zone[0]) + yOf(zone[1])) / 2;
    if (mid > top + 0.4 && mid < top + axisH - 0.4) tick("买入区间", mid, C.accent);
  }
  const labels = listOf(ladder.points).map(sec).filter((item) => Number.isFinite(Number(item.value)) && str(item.label)).map((item) => ({ y: yOf(Number(item.value)), text: `${str(item.label)} ${item.value}`, color: C.ink, mark: true }));
  const price = Number(meta.price);
  if (Number.isFinite(price) && min <= price && max) labels.push({ y: yOf(price), text: `现价 ${meta.price}`, color: C.neg, wide: true });
  labels.sort((a, b) => a.y - b.y);
  for (let i = 1; i < labels.length; i += 1) if (labels[i].y - labels[i - 1].y < 0.4) labels[i].y = labels[i - 1].y + 0.4;
  for (const item of labels) {
    // 现价是一条横跨轴的短线，标签在它的右边，不压在线上
    if (item.wide) hair(s, item.y, axisX - 0.45, 0.75, item.color);
    else s.addShape(pres.shapes.OVAL, { x: axisX - 0.14, y: item.y - 0.14, w: 0.28, h: 0.28, fill: { color: C.ink }, line: { type: "none" } });
    s.addText(item.text, text({ x: axisX + 0.45, y: item.y - 0.17, w: w - 0.45, h: 0.34, fontSize: 15, bold: true, color: item.color, valign: "middle" }));
  }
}

// 6 估值
{
  const models = listOf(S.valuation.models).map(sec).filter((item) => str(item.method)).slice(0, 4);
  const current = listOf(S.valuation.current).map(sec).filter((item) => str(item.label)).slice(0, 4);
  if (models.length || current.length) {
    const s = contentSlide("估值", str(S.valuation.title) || "值多少钱，现价需要多好的未来");
    const top = TOP - 0.04;
    const lens = str(S.valuation.lens), implied = str(S.valuation.implied);
    if (current.length) {
      band(s, top, 0.92);
      const cw = CW / current.length;
      current.forEach((item, i) => {
        const x = M + i * cw;
        s.addText(str(item.label), text({ x, y: top + 0.1, w: cw, h: 0.26, fontSize: 12, color: C.muted }));
        s.addText(str(item.value), text({ x, y: top + 0.36, w: cw, h: 0.5, fontSize: fitSizeLabel(str(item.value), cw, 0.5, [28, 26, 24, 22, 20, 18], `估值指标「${str(item.label)}」`), bold: true, color: C.ink, valign: "middle" }));
      });
    }
    let y = top + (current.length ? 1.2 : 0);
    if (lens) {
      s.addText(lens, text({ x: M, y, w: CW, h: 0.36, fontSize: fitSize(lens, CW, 0.36, [15, 14, 13], "估值口径"), color: C.text, valign: "middle" }));
      y += 0.5;
    }
    const bottom = BOTTOM - (implied ? 0.92 : 0);
    const lw = 6.2, rx = M + lw + 0.8, rw = W - M - rx;
    if (ladder.min !== undefined) {
      // 左边是三档价值表，右边是价格阶梯
      if (models.length) addTable(s, { x: M, y, colW: [lw - 3.6, 1.2, 1.2, 1.2], head: ["口径", "悲观", "基准", "乐观"], rows: models.map((item) => [str(item.method), str(item.bear), str(item.base), str(item.bull)]), maxH: bottom - y, pad: 0.25, align: ["left", "right", "right", "right"], colorOf: (t, i, j) => (j === 0 ? C.ink : j === 2 ? C.accent : C.text) });
      label(s, "每股价值与现价", rx, y, rw);
      drawLadder(s, rx + 1.35, y + 0.4, rw - 1.35, Math.max(1.6, bottom - y - 0.4), ladder);
    } else if (models.length) {
      addTable(s, { x: M, y, colW: [2.6, 1.3, 1.3, 1.3, 5.43], head: ["口径", "悲观", "基准", "乐观", "关键假设"], rows: models.map((item) => [str(item.method), str(item.bear), str(item.base), str(item.bull), str(item.note)]), maxH: bottom - y, pad: 0.4, align: ["left", "right", "right", "right", "left"], colorOf: (t, i, j) => (j === 0 ? C.ink : j === 2 ? C.accent : C.text) });
    }
    if (implied) {
      box(s, M, BOTTOM - 0.82, CW, 0.72, C.tint);
      s.addText("反推", text({ x: M + 0.2, y: BOTTOM - 0.82, w: 0.9, h: 0.72, fontSize: 14, bold: true, color: C.ink, valign: "middle" }));
      s.addText(implied, text({ x: M + 1.15, y: BOTTOM - 0.82, w: CW - 1.35, h: 0.72, fontSize: fitSize(implied, CW - 1.35, 0.6, [15, 14, 13, 12], "反推说明"), color: C.text, valign: "middle" }));
    }
  }
}

// 7 情景推演
{
  const items = listOf(S.scenarios.items).map((item) => (typeof item === "string" ? { name: item } : sec(item))).slice(0, 3);
  if (items.length >= 2) {
    const s = contentSlide("情景推演", str(S.scenarios.title) || "三种走向与各自的目标价");
    const basis = str(S.scenarios.note), expected = str(S.scenarios.expected);
    const top = TOP - 0.04;
    if (basis) {
      band(s, top, 0.8);
      // 情景说明尽量排成一行，免得第二行只剩一两个字
      s.addText(basis, text({ x: M, y: top, w: CW, h: 0.8, fontSize: fitSizeLines(basis, CW, 0.68, [16, 15, 14, 13, 12], "情景说明"), color: C.text, valign: "middle" }));
    }
    const y = top + (basis ? 1.02 : 0), ch = BOTTOM - y - (expected ? 0.36 : 0), gap = 0.5, cw = (CW - gap * (items.length - 1)) / items.length;
    items.forEach((it, i) => {
      const x = M + i * (cw + gap);
      if (i > 0) hairV(s, x - gap / 2, y, ch);
      const color = /悲观/.test(str(it.name)) ? C.neg : /乐观/.test(str(it.name)) ? C.teal : C.accent;
      s.addText(str(it.name), text({ x, y, w: cw, h: 0.5, fontSize: fitSizeLabel(str(it.name), cw, 0.5, [24, 22, 20, 18], `情景「${str(it.name)}」`), bold: true, color }));
      // 第一行是概率和目标价，第二行是回报，用情景的颜色
      const stats = [str(it.prob) !== "" ? `概率 ${it.prob}%` : "", str(it.target) !== "" ? `目标价 ${it.target}` : ""].filter(Boolean).join("　");
      s.addText(stats, text({ x, y: y + 0.56, w: cw, h: 0.36, fontSize: fitSize(stats, cw, 0.36, [17, 16, 15, 14], `情景「${str(it.name)}」的概率与目标价`), bold: true, color: C.ink, valign: "middle" }));
      const back = str(it.returnPct) === "" ? "" : `对应回报 ${signed(it.returnPct)}`;
      s.addText(back, text({ x, y: y + 0.94, w: cw, h: 0.42, fontSize: fitSize(back, cw, 0.42, [22, 20, 18], `情景「${str(it.name)}」的回报`), bold: true, color, valign: "middle" }));
      listBlock(s, listOf(it.assumptions).map(str).filter(Boolean), x, y + 1.52, cw, ch - 1.58, "关键假设", color, `情景「${str(it.name)}」`);
    });
    if (expected) s.addText(expected, text({ x: M, y: BOTTOM - 0.32, w: CW, h: 0.3, fontSize: fitSize(expected, CW, 0.3, [12], "情景期望"), color: C.muted }));
  }
}

// 8 投资计划
{
  const rows = listOf(S.plan.rows);
  const tranches = listOf(S.plan.tranches).map(sec).filter((it) => str(it.label) && str(it.value)).slice(0, 3);
  const invalidation = listOf(S.plan.invalidation).map(str).filter(Boolean).slice(0, 5);
  const review = listOf(S.plan.review).map(str).filter(Boolean).slice(0, 4);
  if (rows.length || invalidation.length) {
    const s = contentSlide("投资计划", str(S.plan.title) || "怎么买，买多少，什么情况说明看错了");
    const top = TOP - 0.04, lw = 6.3, rx = M + lw + 0.7, rw = W - M - rx;
    const note = str(S.plan.note);
    const bottom = BOTTOM - (note ? 0.56 : 0);
    const reviewH = review.length ? 0.46 + review.length * 0.38 : 0;
    if (rows.length) groupRows(s, rows, { x: M, y: top, w: lw, h: Math.max(0.6, bottom - top - reviewH), labelW: 1.9, where: "投资计划" });
    if (review.length) {
      hair(s, bottom - reviewH, M, lw);
      listBlock(s, review, M, bottom - reviewH + 0.12, lw, reviewH - 0.12, "重新评估的时点", C.ink, "投资计划");
    }
    const listTop = tranches.length ? addTable(s, { x: rx, y: top, colW: [1.2, rw - 1.2], head: ["分批", "价位与比例"], rows: tranches.map((it) => [str(it.label), str(it.value)]), maxH: 0.44 + tranches.length * 0.44, colorOf: (t, i, j) => (j === 0 ? C.ink : C.text) }) + 0.2 : top;
    listBlock(s, invalidation, rx, listTop, rw, BOTTOM - listTop, "证伪条件", C.neg, "投资计划");
    if (note) s.addText(note, text({ x: M, y: BOTTOM - 0.46, w: CW, h: 0.36, fontSize: fitSize(note, CW, 0.36, [12], "计划说明"), color: C.muted, valign: "middle" }));
  }
}

// 9 风险与催化剂
{
  const rows = listOf(S.risks.items).map(sec).filter((item) => str(item.risk));
  if (rows.length) {
    const s = contentSlide("风险", str(S.risks.title) || "什么会出错，出错时会看到什么");
    addTable(s, { x: M, y: TOP, colW: [4.6, 6.13, 1.9], head: ["风险", "发生时会看到什么", "程度"], rows: rows.map((item) => [str(item.risk), str(item.signal), str(item.level)]), maxH: BOTTOM - TOP, pad: 0.4, colorOf: (t, i, j) => (j === 0 ? C.ink : j === 2 && /高/.test(t) ? C.neg : C.text) });
  }
}

// 10 数据来源与局限（深色收尾页）
{
  const s = contentSlide("数据来源与局限", str(S.sources.title) || "这份报告没看到什么", true);
  const lx = M, lw = 5.6, rx = M + lw + 0.9, rw = W - M - rx;
  const pending = listOf(S.sources.pending).map((t) => String(t).trim()).filter(Boolean);
  const put = (x, y, w, name, body, color) => {
    if (!body) return y;
    label(s, name, x, y, w, true);
    const size = fitSize(body, w, 1.9, [16, 15, 14, 13, 12], `数据来源页「${name}」`);
    const h = blockHeight(body, w, size);
    s.addText(body, text({ x, y: y + 0.28, w, h, fontSize: size, color }));
    hair(s, y + 0.28 + h + 0.14, x, w, C.darkLine);
    return y + 0.28 + h + 0.34;
  };
  const ly = put(lx, TOP, lw, "取数与口径", str(S.sources.method), C.onDark);
  put(lx, ly, lw, "待核实", pending.join("；"), C.onDark);
  const ry = put(rx, TOP, rw, "没有覆盖到（结论可能因此不完整）", str(S.sources.notCovered), C.warn);
  put(rx, ry, rw, "本报告的性质", "基于公开数据的研究分析，不构成投资建议，不保证收益。估值对假设敏感，依据比数字重要。", C.onDarkMuted);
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

const output = resolve(args.output || `${dirname(resolve(args.spec))}/report.pptx`);
mkdirSync(dirname(output), { recursive: true });
await pres.writeFile({ fileName: output });
if (args.fontPatch) await patchEastAsianFont(output);

console.log(`已生成：${output}（${pages} 页）`);
for (const message of warnings) console.log(`提示：${message}`);
