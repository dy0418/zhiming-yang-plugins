#!/usr/bin/env node
/**
 * 行程方案 PPT 生成器：把 deck JSON（字段见 ../references/deck-guide.md）转成 16:9 的 .pptx。
 *
 * 用法：node build-trip-deck.mjs <plan.deck.json> [-o <输出.pptx>] [--days-per-slide 1|2] [--font <字体>] [--no-font-patch]
 * 依赖：pptxgenjs（未安装时先运行 npm install -g pptxgenjs）。
 */
import { createRequire } from "node:module";
import { execSync } from "node:child_process";
import { homedir } from "node:os";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const args = parseArgs(process.argv.slice(2));
const problems = [];
const warnings = [];

function parseArgs(argv) {
  const out = { spec: "", output: "", perSlide: 1, font: "微软雅黑", fontPatch: true };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "-o" || a === "--output") out.output = argv[++i] ?? "";
    else if (a === "--font") out.font = argv[++i] ?? out.font;
    else if (a === "--days-per-slide") out.perSlide = Number(argv[++i]) === 2 ? 2 : 1;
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
  const globalDir = process.platform === "win32" ? join(homedir(), "AppData", "Roaming", "npm", "node_modules") : "";
  const bases = [here, process.cwd(), npmRoot, `${npmRoot}/pptxgenjs`, globalDir].filter(Boolean);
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
  bg: "FAF7F2", ink: "1F2A33", text: "3B4852", muted: "6B7A85", faint: "9AA6AE",
  line: "DCD4C8", tint: "F1EAE0", onDark: "F7F3EB", onDarkMuted: "B6B0A6", darkLine: "3B4852",
  accent: "0F766E", warm: "C2601E", sand: "E7D9C1", amber: "E8B04B",
};
const KIND_COLOR = { visit: C.accent, show: C.accent, meal: C.warm, move: C.muted, rest: C.faint, free: C.faint, hotel: C.faint };
const BUDGET_COLORS = ["0F766E", "C2601E", "D9A441", "5B7C99", "8C7A6B", "A8C5BF", "DCCFC0", "B5CAD6"];

// ---------- 文字度量：估行数、选字号 ----------
const str = (v) => (typeof v === "string" ? v.trim() : "");
const listOf = (v) => (Array.isArray(v) ? v : []);
const money = (n) => `${Math.round(Number(n) || 0).toLocaleString("en-US")}`;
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
// 标题类文字：优先选一个让每一行（按换行符切分）都不折行的字号
function fitSizeLines(text, boxW, boxH, sizes, where) {
  const lines = String(text).split("\n");
  for (const fontSize of sizes) {
    if (lines.every((line) => countLines(line, boxW, fontSize) === 1) && blockHeight(text, boxW, fontSize) <= boxH) return fontSize;
  }
  return fitSize(text, boxW, boxH, sizes, where);
}

// ---------- 读取并校验 deck ----------
if (!args.spec) fail(["用法：node build-trip-deck.mjs <plan.deck.json> [-o <输出.pptx>]"]);
let spec;
try {
  spec = JSON.parse(readFileSync(args.spec, "utf8").replace(/^\uFEFF/, ""));
} catch (error) {
  fail([`读取或解析 ${args.spec} 失败：${error.message}`]);
}

const meta = (spec && typeof spec.meta === "object" && spec.meta) || {};
const budgetIn = (spec && typeof spec.budget === "object" && spec.budget) || {};
const sources = (spec && typeof spec.sources === "object" && spec.sources) || {};
if (!str(meta.destination)) problems.push("meta.destination 必填：目的地，如「成都」");
if (!(str(meta.headline) || str(meta.title))) problems.push("meta.headline 或 meta.title 至少给一个");
if (!str(meta.dates)) problems.push("meta.dates 必填：出行日期");
if (!str(meta.preparedOn)) problems.push("meta.preparedOn 必填：编制日期，如 2026-12-13");
if (!listOf(spec?.overview?.items).length) problems.push("overview.items 必填：3 到 5 条核心结论");
const routeDays = listOf(spec?.route?.days).map((d) => d && typeof d === "object" ? d : {});
if (routeDays.length < 2) problems.push("route.days 至少要两天：label、date、title、stay、intensity");
const daySlides = listOf(spec?.days).map((d) => d && typeof d === "object" ? d : {});
if (!daySlides.length) problems.push("days 必填：逐日安排，每天一个对象");
const budgetRows = listOf(budgetIn.rows).map((row) => {
  const [name, amount, note] = Array.isArray(row) ? row : [row?.name, row?.amount, row?.note];
  return { name: str(name), amount: Number(amount), note: str(note) };
});
if (!budgetRows.length) problems.push("budget.rows 必填：每行写成 [类目, 人均金额, 说明]");
else if (budgetRows.some((r) => !r.name || !Number.isFinite(r.amount) || r.amount < 0)) problems.push("budget.rows 每行写成 [类目, 人均金额, 说明]，金额要是非负数字");
const perPerson = Number(budgetIn.perPerson);
const travelers = Number(budgetIn.travelers) || Number(meta.travelersCount) || 1;
if (!Number.isFinite(perPerson) || perPerson <= 0) problems.push("budget.perPerson 必填：人均预算，与 rows 同一口径");
else if (budgetRows.length && Math.abs(budgetRows.reduce((n, r) => n + r.amount, 0) - perPerson) > 1) {
  problems.push(`budget.rows 的人均合计（${money(budgetRows.reduce((n, r) => n + r.amount, 0))}）与 budget.perPerson（${money(perPerson)}）对不上；差额放进「余量」或「备用金」一行`);
}
if (![sources.verified, sources.pending, sources.assumptions].some((v) => listOf(v).length)) {
  problems.push("sources 至少写一项：verified（已核实）、pending（待核）、assumptions（假设）");
}
if (problems.length) fail(problems);

const { pptxgen, JSZip } = loadDeps();
const FONT = args.font;
const pres = new pptxgen();
pres.layout = "LAYOUT_WIDE";
pres.title = `${meta.destination} 行程方案`;
pres.subject = "行程方案";
pres.author = "全域旅游规划专家";

let pages = 0;
const text = (o) => ({ fontFace: FONT, margin: 0, ...o });
const hair = (s, y, x = M, w = CW, color = C.line) => s.addShape(pres.shapes.LINE, { x, y, w, h: 0, line: { color, width: 0.75 } });
const hairV = (s, x, y, h, color = C.line) => s.addShape(pres.shapes.LINE, { x, y, w: 0, h, line: { color, width: 0.75 } });
const box = (s, x, y, w, h, fill) => s.addShape(pres.shapes.RECTANGLE, { x, y, w, h, fill: { color: fill }, line: { type: "none" } });
const dot = (s, x, y, color, d = 0.13) => s.addShape(pres.shapes.OVAL, { x, y, w: d, h: d, fill: { color }, line: { type: "none" } });
const bullets = (items) => items.map((t, k) => ({ text: t, options: { bullet: { code: "2022", indent: 12 }, breakLine: k < items.length - 1 } }));
const lines = (v) => listOf(v).map((t) => (typeof t === "string" ? t.trim() : "")).filter(Boolean);

function contentSlide(kicker, title, dark = false) {
  const s = pres.addSlide();
  pages += 1;
  s.background = { color: dark ? C.ink : C.bg };
  s.addText(kicker, text({ x: M, y: 0.4, w: CW, h: 0.3, fontSize: 13, color: dark ? C.onDarkMuted : C.muted, charSpacing: 2 }));
  const size = fitSize(title, CW, 0.95, [32, 30, 28, 26, 24, 22, 20], `第 ${pages} 页标题`);
  s.addText(title, text({ x: M, y: 0.74, w: CW, h: 0.95, fontSize: size, bold: true, color: dark ? C.onDark : C.ink, valign: "top" }));
  s.addText(`${meta.destination} 行程方案　｜　编制 ${meta.preparedOn}`, text({ x: M, y: H - 0.48, w: 9, h: 0.28, fontSize: 12, color: dark ? C.onDarkMuted : C.muted }));
  s.addText(String(pages), text({ x: W - M - 0.6, y: H - 0.48, w: 0.6, h: 0.28, fontSize: 12, color: dark ? C.onDarkMuted : C.muted, align: "right" }));
  return s;
}
const label = (s, value, x, y, w, dark = false, color) => s.addText(value, text({ x, y, w, h: 0.28, fontSize: 12, color: color || (dark ? C.onDarkMuted : C.muted), charSpacing: 1 }));

// 一列项目符号：按可用高度选字号
function bulletBlock(s, x, y, w, h, items, sizes, where, color = C.text) {
  if (!items.length) return;
  const room = h - (items.length - 1) * 0.09;
  const size = fitSize(items.join(""), w - 0.22, room, sizes, where);
  s.addText(bullets(items), text({ x, y, w, h, fontSize: size, color, valign: "top", paraSpaceAfter: 5 }));
}

// 1 封面
{
  const s = pres.addSlide();
  pages += 1;
  s.background = { color: C.ink };
  s.addText(`${meta.destination}　行程方案`, text({ x: M, y: 0.85, w: 7.8, h: 0.35, fontSize: 16, color: C.onDarkMuted, charSpacing: 3 }));
  const headline = str(meta.headline) || str(meta.title);
  const size = fitSizeLines(headline, 7.7, 3.2, [44, 40, 36, 32, 28, 24], "封面标题");
  s.addText(headline, text({ x: M, y: 1.8, w: 7.7, h: 3.2, fontSize: size, bold: true, color: C.onDark, valign: "top" }));
  let y = 5.15;
  const facts = [meta.dates, [meta.from && `${meta.from} 出发`, meta.travelers].filter(Boolean).join("　｜　"), [meta.style, meta.pace].filter(Boolean).join("　｜　")].filter(Boolean);
  for (const line of facts) {
    const fs = fitSize(line, 7.7, 0.42, [15, 14, 13], "封面信息");
    const h = blockHeight(line, 7.7, fs) + 0.06;
    s.addText(line, text({ x: M, y, w: 7.7, h, fontSize: fs, color: C.onDarkMuted, valign: "top" }));
    y += h + 0.14;
  }
  s.addText(`编制 ${meta.preparedOn}${str(meta.verifiedOn) ? `　｜　核验 ${meta.verifiedOn}` : ""}`, text({ x: M, y: H - 0.56, w: 7.7, h: 0.3, fontSize: 12, color: C.faint }));
  const rx = 9.05, rw = W - M - rx;
  box(s, rx, 1.8, rw, 4.85, C.darkLine);
  let ry = 2.15;
  if (Number(meta.budgetPerPerson) > 0) {
    label(s, "人均预算", rx + 0.3, ry, rw - 0.6, true);
    const amount = `${money(meta.budgetPerPerson)} 元`;
    const as = fitSizeLines(amount, rw - 0.6, 1.1, [48, 44, 40, 36, 32], "封面人均预算");
    s.addText(amount, text({ x: rx + 0.3, y: ry + 0.34, w: rw - 0.6, h: 1.1, fontSize: as, bold: true, color: C.sand, valign: "top" }));
    ry += 1.62;
  }
  for (const [name, value] of [["住宿基地", meta.stay], ["同行人", meta.travelers], ["档位", meta.style]].filter(([, v]) => str(v))) {
    const vs = fitSize(value, rw - 0.6, 0.75, [16, 15, 14, 13], `封面右栏「${name}」`);
    const h = blockHeight(value, rw - 0.6, vs);
    if (ry + 0.3 + h > 6.5) {
      warnings.push(`封面右栏放不下「${name}」，已省略，不影响内容；想放上去就缩短 meta.pace 或 meta.stay`);
      break;
    }
    label(s, name, rx + 0.3, ry, rw - 0.6, true);
    s.addText(value, text({ x: rx + 0.3, y: ry + 0.3, w: rw - 0.6, h, fontSize: vs, color: C.onDark, valign: "top" }));
    ry += 0.3 + h + 0.22;
  }
}

// 2 一页看懂
{
  const section = spec.overview || {};
  const s = contentSlide("一页看懂", str(section.title) || "这趟行程长什么样");
  const lx = M, lw = 4.2, rx = 5.35, rw = W - M - rx;
  const pairs = [
    ["时间", meta.dates],
    ["路线", meta.from && `${meta.from} → ${meta.destination}`],
    ["同行人", meta.travelers],
    ["节奏", meta.pace],
    ["住宿基地", meta.stay],
    ["人均预算", Number(meta.budgetPerPerson) > 0 ? `${money(meta.budgetPerPerson)} 元，含大交通，不含购物` : ""],
  ].filter(([, v]) => str(v));
  let y = TOP;
  let over = false;
  for (const [name, value] of pairs) {
    const vs = fitSize(value, lw, 0.8, [15, 14, 13, 12], `一页看懂左栏「${name}」`);
    const h = 0.24 + blockHeight(value, lw, vs) + 0.14;
    if (y + h > BOTTOM) over = true;
    else {
      label(s, name, lx, y, lw);
      s.addText(value, text({ x: lx, y: y + 0.26, w: lw, h: blockHeight(value, lw, vs), fontSize: vs, color: C.ink, valign: "top" }));
    }
    y += h;
  }
  if (over) warnings.push("一页看懂的左栏放不下，请缩短 meta.pace 或 meta.dates");
  const items = listOf(section.items).slice(0, 5);
  const rowH = (BOTTOM - TOP) / items.length;
  items.forEach((item, i) => {
    const ry = TOP + i * rowH;
    if (i > 0) hair(s, ry, rx, rw);
    s.addText(String(i + 1).padStart(2, "0"), text({ x: rx, y: ry + 0.12, w: 0.6, h: 0.5, fontSize: 22, bold: true, color: C.faint }));
    const lead = typeof item === "string" ? "" : str(item.lead);
    const body = typeof item === "string" ? String(item).trim() : str(item.text);
    const tw = rw - 0.75;
    let cy = ry + 0.14;
    if (lead) {
      const ls = fitSize(lead, tw, rowH - 0.34, [22, 20, 19, 18, 17, 16, 15], `核心结论 ${i + 1} 的导语`);
      s.addText(lead, text({ x: rx + 0.75, y: cy, w: tw, h: blockHeight(lead, tw, ls), fontSize: ls, bold: true, color: C.ink }));
      cy += blockHeight(lead, tw, ls) + 0.03;
    }
    if (body) {
      const avail = Math.max(0.3, ry + rowH - 0.1 - cy);
      const bs = fitSize(body, tw, avail, [17, 16, 15, 14, 13, 12], `核心结论 ${i + 1} 的正文`);
      s.addText(body, text({ x: rx + 0.75, y: cy, w: tw, h: blockHeight(body, tw, bs), fontSize: bs, color: C.text }));
    }
  });
}

// 3 推演：预算、同行人、取舍
if (spec.deduction && typeof spec.deduction === "object") {
  const section = spec.deduction;
  const s = contentSlide("推演", str(section.title) || "预算和同行人，推出了这趟行程的样子");
  const gap = 0.4, cw = (CW - gap * 2) / 3, top = TOP + 0.1, ch = BOTTOM - top;
  const cols = [["预算推出了", lines(section.budget)], ["同行人推出了", lines(section.companions)], ["因此的取舍", lines(section.tradeoffs)]];
  cols.forEach(([heading, items], i) => {
    const x = M + i * (cw + gap);
    if (i > 0) hairV(s, x - gap / 2, top, ch);
    s.addText(heading, text({ x, y: top, w: cw, h: 0.4, fontSize: 20, bold: true, color: i === 2 ? C.warm : C.ink }));
    if (!items.length) s.addText("（没写）", text({ x, y: top + 0.5, w: cw, h: 0.3, fontSize: 13, color: C.faint }));
    else bulletBlock(s, x, top + 0.56, cw, ch - 0.56, items, [20, 19, 18, 17, 16, 15, 14, 13, 12], `推演页「${heading}」`);
  });
}

// 4 路线总览
{
  const section = spec.route || {};
  const s = contentSlide("路线总览", str(section.title) || `${routeDays.length} 天的走法`);
  const n = routeDays.length;
  const rows = n > 8 ? 2 : 1;
  const perRow = Math.ceil(n / rows);
  const gap = 0.18;
  const cw = (CW - gap * (perRow - 1)) / perRow;
  const note = str(section.note);
  const ch = rows === 1 ? 3.0 : 1.72;
  const top = rows === 1 ? TOP + 0.3 : TOP + 0.12;
  const big = rows === 1;
  routeDays.forEach((d, i) => {
    const x = M + (i % perRow) * (cw + gap);
    const y = top + Math.floor(i / perRow) * (ch + gap);
    box(s, x, y, cw, ch, C.tint);
    const pad = 0.16, tw = cw - pad * 2;
    const name = str(d.label) || `D${i + 1}`;
    s.addText(name, text({ x: x + pad, y: y + 0.2, w: tw, h: big ? 0.56 : 0.38, fontSize: big ? 28 : 18, bold: true, color: C.accent }));
    s.addText(str(d.date), text({ x: x + pad, y: y + (big ? 0.86 : 0.52), w: tw, h: 0.24, fontSize: big ? 13 : 11, color: C.muted }));
    const intensity = Math.max(0, Math.min(5, Math.round(Number(d.intensity))));
    for (let k = 0; k < 5; k += 1) dot(s, x + pad + k * 0.2, y + (big ? 1.26 : 0.86), k < intensity ? C.warm : C.sand, big ? 0.13 : 0.11);
    const title = str(d.title);
    const stay = str(d.stay);
    const titleTop = big ? 1.6 : 1.12;
    if (title) {
      const ts = fitSize(title, tw, ch - titleTop - (stay ? 0.36 : 0.1), big ? [19, 18, 17, 16, 15, 14, 13] : [14, 13, 12], `路线总览「${name}」`);
      s.addText(title, text({ x: x + pad, y: y + titleTop, w: tw, h: blockHeight(title, tw, ts), fontSize: ts, bold: true, color: C.ink, valign: "top" }));
    }
    if (stay) s.addText(`住 ${stay}`, text({ x: x + pad, y: y + ch - 0.36, w: tw, h: 0.26, fontSize: big ? 13 : 11, color: C.muted }));
  });
  if (note) s.addText(note, text({ x: M, y: top + rows * (ch + gap) + 0.12, w: CW, h: 0.9, fontSize: fitSize(note, CW, 0.9, [16, 15, 14, 13], "路线总览的说明"), color: C.text, valign: "top" }));
}

// 5 逐日安排
function dayTimeline(s, day, x, y, w, h, where, withNotes, showHeader = true) {
  const blocks = listOf(day.blocks);
  const header = [str(day.label), [str(day.date), str(day.title)].filter(Boolean).join("　")].filter(Boolean).join("　");
  let cy = y;
  if (showHeader && header) {
    const hs = fitSize(header, w, 0.5, [18, 17, 16, 15, 14], `${where}的标题`);
    const hh = blockHeight(header, w, hs);
    s.addText(header, text({ x, y: cy, w, h: hh, fontSize: hs, bold: true, color: C.ink, valign: "top" }));
    cy += hh + 0.12;
  }
  const avail = y + h - cy;
  const sizes = withNotes ? [[15, 13], [14, 12], [13, 11], [12, 11]] : [[14, 0], [13, 0], [12, 0]];
  const lineH = (body, width, size) => countLines(body, width, size) * size * LINE / 72;
  const measure = (pair) => {
    const tw = w - 1.75;
    return blocks.map((b) => {
      const title = str(b?.title) || "未命名";
      const note = pair[1] ? str(b?.note) : "";
      return 0.07 + lineH(title, tw, pair[0]) + (note ? 0.02 + lineH(note, tw, pair[1]) : 0) + 0.07;
    });
  };
  let picked = sizes[sizes.length - 1], heights = measure(picked);
  for (const pair of sizes) {
    heights = measure(pair);
    if (heights.reduce((a, b) => a + b, 0) <= avail) {
      picked = pair;
      break;
    }
  }
  const used = heights.reduce((a, b) => a + b, 0);
  const fit = used <= avail;
  // 放得下时把余量匀给每一行，让时间线撑满这一栏
  if (fit && blocks.length) heights = heights.map((row) => row + Math.min(0.3, (avail - used) / blocks.length));
  let by = cy;
  blocks.forEach((b, i) => {
    const title = str(b?.title) || "未命名";
    const note = picked[1] ? str(b?.note) : "";
    const tw = w - 1.75;
    s.addText(str(b?.time), text({ x, y: by + 0.07, w: 1.35, h: 0.28, fontSize: 12, color: C.muted, valign: "top" }));
    dot(s, x + 1.5, by + 0.13, KIND_COLOR[str(b?.kind)] || C.muted, 0.12);
    s.addText(title, text({ x: x + 1.75, y: by + 0.07, w: tw, h: lineH(title, tw, picked[0]) + 0.04, fontSize: picked[0], bold: true, color: C.ink, valign: "top" }));
    if (note) s.addText(note, text({ x: x + 1.75, y: by + 0.09 + lineH(title, tw, picked[0]), w: tw, h: lineH(note, tw, picked[1]) + 0.04, fontSize: picked[1], color: C.muted, valign: "top" }));
    if (i < blocks.length - 1) hair(s, by + heights[i] - 0.035, x + 1.5, w - 1.5, C.line);
    by += heights[i];
  });
  return { pair: picked, fit };
}

function rightNotes(s, day, x, y, w, h, where) {
  const sections = [["今天吃什么", lines(day.eat)], ["到了看什么", lines(day.know)], ["提醒与预案", lines(day.tips)]].filter(([, items]) => items.length);
  if (!sections.length) return;
  const measure = (size) => sections.reduce((n, [, items]) => n + 0.34 + blockHeight(items.join(""), w - 0.22, size) + (items.length - 1) * 0.09 + 0.24, 0);
  let size = 11;
  for (const candidate of [14, 13, 12, 11]) {
    size = candidate;
    if (measure(candidate) <= h) break;
  }
  if (measure(size) > h) warnings.push(`${where}：右栏的吃、看、提醒放不下，已用最小字号，建议精简`);
  let cy = y;
  for (const [name, items] of sections) {
    label(s, name, x, cy, w, false, name === "提醒与预案" ? C.warm : C.muted);
    const bh = blockHeight(items.join(""), w - 0.22, size) + (items.length - 1) * 0.09;
    s.addText(bullets(items), text({ x, y: cy + 0.32, w, h: bh + 0.1, fontSize: size, color: C.text, valign: "top", paraSpaceAfter: 4 }));
    cy += 0.34 + bh + 0.24;
  }
}

daySlides.forEach((day, i) => {
  const where = `${str(day.label) || `第 ${i + 1} 天`}（${str(day.title)}）`;
  if (args.perSlide === 1) {
    const s = contentSlide("逐日安排", [str(day.label), [str(day.date), str(day.title)].filter(Boolean).join("　")].filter(Boolean).join("　"));
    const lw = 8.0, rx = M + lw + 0.55, rw = W - M - rx;
    const result = dayTimeline(s, day, M, TOP, lw, BOTTOM - TOP, where, true, false);
    if (!result.fit) warnings.push(`${where}：时间块太多，逐日页放不下，建议精简时间块或用 --days-per-slide 2`);
    rightNotes(s, day, rx, TOP, rw, BOTTOM - TOP, where);
  } else if (i % 2 === 0) {
    const pair = daySlides.slice(i, i + 2);
    const s = contentSlide("逐日安排", pair.map((d) => [str(d.label), str(d.title)].filter(Boolean).join("　")).join("　·　"));
    const gap = 0.5, cw = (CW - gap * (pair.length - 1)) / pair.length;
    pair.forEach((d, k) => {
      const x = M + k * (cw + gap);
      if (k > 0) hairV(s, x - gap / 2, TOP, BOTTOM - TOP);
      // 标题已经写在页标题里，栏头只留天序和日期
      const result = dayTimeline(s, { ...d, title: "" }, x, TOP, cw, BOTTOM - TOP, `${str(d.label) || `第 ${i + k + 1} 天`}（${str(d.title)}）`, false);
      if (!result.fit) warnings.push(`${str(d.label)}：时间块太多，一页放不下，建议精简`);
    });
  }
});
if (args.perSlide === 2) console.log("提示：每页两天时，逐日页只显示时间和事项，备注、吃什么、看什么留在行程单里");

// 6 预算
{
  const total = budgetRows.reduce((n, r) => n + r.amount, 0);
  const note = str(budgetIn.note);
  const s = contentSlide("预算", str(budgetIn.title) || `人均约 ${money(perPerson)} 元`);
  const by = TOP + 0.1, bh = 0.62;
  let bx = M;
  budgetRows.forEach((r, i) => {
    const w = total ? (CW * r.amount) / total : 0;
    if (!w) return;
    box(s, bx, by, w, bh, BUDGET_COLORS[i % BUDGET_COLORS.length]);
    const tag = `${r.name} ${Math.round((r.amount / total) * 100)}%`;
    if (w > emWidth(tag) * 14 / 72 + 0.2) s.addText(tag, text({ x: bx, y: by, w, h: bh, fontSize: 14, bold: true, color: "FFFFFF", align: "center", valign: "middle" }));
    bx += w;
  });
  if (note) s.addText(note, text({ x: M, y: BOTTOM - 0.42, w: CW, h: 0.3, fontSize: 12, color: C.muted }));
  const colW = [0.42, 1.9, 1.5, 1.6, 1.1, 5.61];
  const tableY = by + bh + 0.4;
  addTable(s, {
    x: M, y: tableY, colW,
    head: ["", "类目", "人均", "全队", "占比", "说明"],
    body: budgetRows.map((r, i) => [{ text: "■", color: BUDGET_COLORS[i % BUDGET_COLORS.length] }, r.name, money(r.amount), money(r.amount * travelers), `${Math.round((r.amount / total) * 100)}%`, r.note]),
    maxH: BOTTOM - (note ? 0.56 : 0) - tableY,
    sizes: [15, 14, 13, 12],
    align: ["center", "left", "right", "right", "right", "left"],
    colorOf: (t, i, j) => (j === 1 ? C.ink : j < 5 ? C.muted : C.text),
  });
}

// 表格：按可用高度选字号，有余量时把行高撑开；单元格可以写成 { text, color } 指定颜色
function addTable(s, { x, y, colW, head, body, maxH, sizes, align, colorOf }) {
  const cellText = (c) => (c && typeof c === "object" ? String(c.text ?? "") : String(c ?? ""));
  let size = sizes[sizes.length - 1], heights = [], total = 0;
  for (const candidate of sizes) {
    heights = body.map((row) => Math.max(...row.map((c, j) => countLines(cellText(c), colW[j] - 0.18, candidate))) * (candidate * LINE) / 72 + 0.14);
    total = heights.reduce((a, b) => a + b, 0) + 0.42;
    size = candidate;
    if (total <= maxH) break;
  }
  if (total > maxH) warnings.push(`第 ${pages} 页的表格超出可用高度，请精简单元格文字`);
  else if (body.length) {
    const extra = Math.min(0.16, (maxH - total) / body.length);
    heights = heights.map((h) => h + extra);
  }
  const border = [{ type: "none" }, { type: "none" }, { type: "solid", pt: 0.75, color: C.line }, { type: "none" }];
  const none = [{ type: "none" }, { type: "none" }, { type: "none" }, { type: "none" }];
  const header = head.map((h) => ({ text: h, options: { bold: true, color: C.onDark, fill: { color: C.ink }, border: none } }));
  const rows = body.map((row, i) => row.map((c, j) => ({
    text: cellText(c),
    options: { color: c && typeof c === "object" && c.color ? c.color : colorOf(cellText(c), i, j), fill: { color: i % 2 ? "FFFFFF" : C.tint }, border, align: align[j] || "left" },
  })));
  s.addTable([header, ...rows], { x, y, w: colW.reduce((a, b) => a + b, 0), colW, rowH: [0.42, ...heights], fontFace: FONT, fontSize: size, valign: "middle", margin: [3, 6, 3, 6], autoPage: false });
}

// 7 卡片页：吃什么、到了看什么；字号从大到小试，取放得下的最大一个
function cardSlide(kicker, section, { cols, perSlide, nameSizes, textSizes, whereKey }) {
  const items = listOf(section.items).filter((item) => item && typeof item === "object");
  const pagesNeeded = Math.max(1, Math.ceil(items.length / perSlide));
  for (let p = 0; p < pagesNeeded; p += 1) {
    const slice = items.slice(p * perSlide, (p + 1) * perSlide);
    const base = str(section.title) || kicker;
    const s = contentSlide(kicker, pagesNeeded > 1 ? `${base}（${p + 1} / ${pagesNeeded}）` : base);
    const rows = Math.ceil(slice.length / cols);
    const gap = 0.24;
    const cw = (CW - gap * (cols - 1)) / cols;
    const ch = (BOTTOM - TOP - gap * (rows - 1)) / rows;
    slice.forEach((item, i) => {
      const x = M + (i % cols) * (cw + gap);
      const y = TOP + Math.floor(i / cols) * (ch + gap);
      box(s, x, y, cw, ch, C.tint);
      const pad = 0.22, tw = cw - pad * 2;
      const name = str(item.name) || "（未命名）";
      const ns = fitSize(name, tw, 0.5, nameSizes, `${kicker}「${name}」`);
      const nh = blockHeight(name, tw, ns);
      s.addText(name, text({ x: x + pad, y: y + pad, w: tw, h: nh, fontSize: ns, bold: true, color: C.ink, valign: "top" }));
      const where = str(item[whereKey]);
      const body = str(item.text);
      const room = y + ch - pad - (y + pad + nh) - (where ? 0.36 : 0);
      const bs = fitSize(body, tw, room, textSizes, `${kicker}「${name}」的说明`);
      s.addText(body, text({ x: x + pad, y: y + pad + nh + 0.06, w: tw, h: blockHeight(body, tw, bs), fontSize: bs, color: C.text, valign: "top" }));
      if (where) s.addText(where, text({ x: x + pad, y: y + ch - pad - 0.28, w: tw, h: 0.28, fontSize: 13, color: C.muted }));
    });
  }
}
if (spec.food && listOf(spec.food.items).length) cardSlide("吃什么", spec.food, { cols: 3, perSlide: 6, nameSizes: [20, 19, 18, 17, 16], textSizes: [18, 17, 16, 15, 14, 13, 12], whereKey: "where" });
if (spec.know && listOf(spec.know.items).length) cardSlide("到了看什么", spec.know, { cols: 2, perSlide: 4, nameSizes: [22, 21, 20, 19, 18], textSizes: [20, 19, 18, 17, 16, 15, 14, 13], whereKey: "" });

// 8 行前准备
if (spec.prep && listOf(spec.prep.groups).length) {
  const groups = listOf(spec.prep.groups).filter((g) => g && typeof g === "object");
  const pagesNeeded = Math.ceil(groups.length / 3);
  for (let p = 0; p < pagesNeeded; p += 1) {
    const slice = groups.slice(p * 3, p * 3 + 3);
    const base = str(spec.prep.title) || "出发前要做的事";
    const s = contentSlide("行前准备", pagesNeeded > 1 ? `${base}（${p + 1} / ${pagesNeeded}）` : base);
    const gap = 0.45, cw = (CW - gap * (slice.length - 1)) / slice.length;
    slice.forEach((g, i) => {
      const x = M + i * (cw + gap);
      box(s, x, TOP, cw, 0.06, i === 0 ? C.warm : C.accent);
      s.addText(str(g.name) || "要做的事", text({ x, y: TOP + 0.2, w: cw, h: 0.42, fontSize: 20, bold: true, color: C.ink }));
      bulletBlock(s, x, TOP + 0.76, cw, BOTTOM - TOP - 0.76, lines(g.items), [20, 19, 18, 17, 16, 15, 14, 13, 12], `行前准备「${str(g.name)}」`);
    });
  }
}

// 9 预案（每页 6 条，多了分页）
if (spec.backup && listOf(spec.backup.items).length) {
  const items = listOf(spec.backup.items).filter((item) => item && typeof item === "object").map((item) => ({ risk: str(item.risk), plan: str(item.plan) }));
  const per = 6;
  const pagesNeeded = Math.ceil(items.length / per);
  for (let p = 0; p < pagesNeeded; p += 1) {
    const slice = items.slice(p * per, (p + 1) * per);
    const base = str(spec.backup.title) || "出了状况，下一步是什么";
    const s = contentSlide("预案", pagesNeeded > 1 ? `${base}（${p + 1} / ${pagesNeeded}）` : base);
    const rowH = (BOTTOM - TOP) / slice.length;
    slice.forEach((item, i) => {
      const y = TOP + i * rowH;
      if (i > 0) hair(s, y);
      s.addText(item.risk, text({ x: M, y: y + 0.1, w: 3.5, h: rowH - 0.2, fontSize: fitSize(item.risk, 3.5, rowH - 0.24, [18, 17, 16, 15], `预案「${item.risk}」`), bold: true, color: C.warm, valign: "middle" }));
      s.addText("→", text({ x: M + 3.6, y: y + 0.1, w: 0.5, h: rowH - 0.2, fontSize: 20, color: C.faint, align: "center", valign: "middle" }));
      const px = M + 4.25, pw = W - M - px;
      s.addText(item.plan, text({ x: px, y: y + 0.1, w: pw, h: rowH - 0.2, fontSize: fitSize(item.plan, pw, rowH - 0.24, [17, 16, 15, 14, 13], `预案「${item.risk}」的应对`), color: C.text, valign: "middle" }));
    });
  }
}

// 10 核验说明（深色收尾页）
{
  const section = spec.sources || {};
  const s = contentSlide("核验说明", str(section.title) || "这份行程核实了什么，还有什么没核实", true);
  const lx = M, lw = 5.5, rx = 7.1, rw = W - M - rx;
  const put = (x, y, w, name, body, color) => {
    label(s, name, x, y, w, true);
    if (!body) {
      s.addText("无", text({ x, y: y + 0.3, w, h: 0.3, fontSize: 14, color: C.onDarkMuted }));
      return y + 0.78;
    }
    const size = fitSize(body, w, 1.6, [15, 14, 13, 12], `核验说明页「${name}」`);
    const h = blockHeight(body, w, size) + 0.1;
    s.addText(body, text({ x, y: y + 0.3, w, h, fontSize: size, color, valign: "top" }));
    return y + 0.3 + h + 0.3;
  };
  let ly = put(lx, TOP, lw, "已核实（来源与日期）", lines(section.verified).join("\n"), C.onDark);
  put(lx, ly, lw, "编制与核验日期", [`编制 ${meta.preparedOn}`, meta.verifiedOn && `核验 ${meta.verifiedOn}`].filter(Boolean).join("\n"), C.onDark);
  let ry = put(rx, TOP, rw, "待核实", lines(section.pending).join("\n"), C.amber);
  put(rx, ry, rw, "假设与待确认", lines(section.assumptions).join("\n"), C.onDark);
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

const output = resolve(args.output || join(dirname(resolve(args.spec)), "plan.pptx"));
mkdirSync(dirname(output), { recursive: true });
await pres.writeFile({ fileName: output });
if (args.fontPatch) await patchEastAsianFont(output);

console.log(`已生成：${output}（${pages} 页）`);
for (const message of warnings) console.log(`提示：${message}`);
