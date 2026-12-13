#!/usr/bin/env node
/**
 * 考研报考决策 PPT 生成器：把 deck JSON（字段见 ../references/deck-guide.md）转成 16:9 的 .pptx。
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
  line: "CBD5E1", grid: "E2E8F0", tint: "F1F5F9", onDark: "F8FAFC", onDarkMuted: "B8C4D4", darkLine: "334155",
  pos: "2A9D8F", neg: "C44536", amber: "F2C572", lane: "DBE3EC",
};
const BANDS = { 稳妥: "2A9D8F", 均衡: "D4A017", 冲刺: "C44536" };
const bandColor = (band) => BANDS[String(band ?? "").trim()] || C.muted;
const bandOfP = (p) => (p < 35 ? "冲刺" : p < 65 ? "均衡" : "稳妥");
// 把握的百分数不说满：两端写成文字
const pctText = (p) => (p == null || !Number.isFinite(Number(p)) ? "未估计" : Number(p) < 1 ? "不到 1%" : Number(p) > 99 ? "超过 99%" : `${Math.round(Number(p))}%`);
const num = (v) => (v == null || !Number.isFinite(Number(v)) ? "未公布" : String(v));
const num1 = (v) => (v == null || !Number.isFinite(Number(v)) ? "—" : String(Math.round(Number(v) * 10) / 10));

// ---------- 文字度量：估行数、选字号 ----------
const str = (v) => (typeof v === "string" ? v.trim() : v == null ? "" : String(v));
const listOf = (v) => (Array.isArray(v) ? v : []);
const emWidth = (text) => {
  let w = 0;
  for (const ch of String(text)) w += ch.codePointAt(0) >= 0x2E80 ? 1 : ch === " " ? 0.3 : 0.62;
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
// 短段落（只应占一行的标题、名称）：留 12% 的宽度余量，在放得下的字号里挑最大的一个
function fitSizeLabel(text, boxW, boxH, sizes, where) {
  for (const fontSize of sizes) {
    if (blockHeight(text, boxW, fontSize) > boxH) continue;
    const cap = (boxW * 72) / fontSize;
    const fits = String(text)
      .split("\n")
      .every((line) => emWidth(line) * 1.12 <= cap);
    if (fits) return fontSize;
  }
  // 一行放不下时允许折行，但不要让最后一行只剩一个字
  for (const fontSize of sizes) {
    if (blockHeight(text, boxW, fontSize) > boxH) continue;
    const cap = (boxW * 72) / fontSize;
    const noOrphan = String(text)
      .split("\n")
      .every((line) => {
        const w = emWidth(line) * 1.12;
        const lines = Math.max(1, Math.ceil(w / cap));
        return lines === 1 || w - (lines - 1) * cap > 1.2;
      });
    if (noOrphan) return fontSize;
  }
  return fitSize(text, boxW, boxH, sizes, where);
}
// 标题：优先选一个让每一行都不折行的字号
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
const verdict = (spec && typeof spec.verdict === "object" && spec.verdict) || {};
const first = typeof verdict.first === "object" && verdict.first ? verdict.first : {};
const backup = typeof verdict.backup === "object" && verdict.backup ? verdict.backup : {};
const compare = listOf(spec?.compare?.items);
const positions = listOf(spec?.position?.items);
if (!str(meta.student)) problems.push("meta.student 必填：考生的称呼");
if (!str(meta.asOf)) problems.push("meta.asOf 必填：数据截至日期");
if (!str(first.name)) problems.push("verdict.first.name 必填：首选的招生单位、学院与专业");
if (!Number.isFinite(Number(first.p))) problems.push("verdict.first.p 必填：首选的把握，百分数，如 46");
if (!compare.length) problems.push("compare.items 必填：候选一览");
if (!positions.length) problems.push("position.items 必填：分数定位的条目");
if (!str(spec?.sources?.missing)) problems.push("sources.missing 必填：没有拿到的数据");
for (const it of positions) {
  if (!str(it.name)) problems.push("position.items 里有条目缺少 name");
  for (const key of ["line", "avg", "low", "exp", "high"]) if (it[key] == null || !Number.isFinite(Number(it[key]))) problems.push(`position.items 的「${str(it.name) || "未命名"}」缺少 ${key}`);
}
// 文案要跟着数字走：同一个候选在两处的把握必须一致，档位要和把握对得上
const checkBand = (where, band, p) => {
  if (str(band) && Number.isFinite(Number(p)) && bandOfP(Number(p)) !== str(band)) warnings.push(`${where}的档位写的是「${band}」，按把握 ${p}% 应为「${bandOfP(Number(p))}」`);
};
for (const item of compare) {
  if (str(first.id) && str(item.id) === str(first.id) && Number.isFinite(Number(item.p)) && Math.abs(Number(item.p) - Number(first.p)) > 1) {
    problems.push(`verdict.first.p（${first.p}）与 compare 里同一候选（${item.id}）的把握（${item.p}）不一致`);
  }
  checkBand(`候选一览「${str(item.name)}」`, item.band, item.p);
}
for (const it of positions) checkBand(`分数定位「${str(it.name)}」`, it.band, it.p);
checkBand("首选", first.band, first.p);
checkBand("备选", backup.band, backup.p);
if (problems.length) fail(problems);

const { pptxgen, JSZip } = loadDeps();
const FONT = args.font;
const pres = new pptxgen();
pres.layout = "LAYOUT_WIDE";
pres.title = `${meta.student} 的报考决策`;
pres.subject = "考研报考决策方案";
pres.author = str(meta.preparedBy) || "考研报考决策专家";

let seq = 0;
let pages = 0;
const text = (o) => ({ fontFace: FONT, margin: 0, ...o });
const hair = (s, y, x = M, w = CW, color = C.line) => s.addShape(pres.shapes.LINE, { x, y, w, h: 0, line: { color, width: 0.75 } });
const hairV = (s, x, y, h, color = C.line) => s.addShape(pres.shapes.LINE, { x, y, w: 0, h, line: { color, width: 0.75 } });
const box = (s, x, y, w, h, fill) => s.addShape(pres.shapes.RECTANGLE, { x, y, w, h, fill: { color: fill }, line: { type: "none" } });
const tintBand = (s, y, h) => box(s, 0, y, W, h, C.tint);

function contentSlide(kicker, title, dark = false) {
  const s = pres.addSlide();
  pages += 1;
  seq += 1;
  s.background = { color: dark ? C.ink : C.bg };
  s.addText(`${String(seq).padStart(2, "0")}　${kicker}`, text({ x: M, y: 0.4, w: CW, h: 0.3, fontSize: 13, color: dark ? C.onDarkMuted : C.muted, charSpacing: 1 }));
  const size = fitSize(title, CW, 0.95, [32, 30, 28, 26, 24, 22, 20], `第 ${pages} 页标题`);
  s.addText(title, text({ x: M, y: 0.74, w: CW, h: 0.95, fontSize: size, bold: true, color: dark ? C.onDark : C.ink, valign: "top" }));
  s.addText(`${meta.student} 的报考决策　｜　数据截至 ${meta.asOf}`, text({ x: M, y: H - 0.48, w: 9, h: 0.28, fontSize: 12, color: dark ? C.onDarkMuted : C.muted }));
  s.addText(String(pages), text({ x: W - M - 0.6, y: H - 0.48, w: 0.6, h: 0.28, fontSize: 12, color: dark ? C.onDarkMuted : C.muted, align: "right" }));
  return s;
}
const label = (s, value, x, y, w, dark = false, color) => s.addText(value, text({ x, y, w, h: 0.26, fontSize: 12, color: color || (dark ? C.onDarkMuted : C.muted), charSpacing: 1 }));
const bullets = (s, lines, o) =>
  s.addText(
    lines.map((t, k) => ({ text: t, options: { bullet: { code: "2022", indent: 12 }, breakLine: k < lines.length - 1 } })),
    text({ ...o, paraSpaceAfter: 6 })
  );
const linesOf = (v, max) => listOf(v).map((t) => str(t)).filter(Boolean).slice(0, max);
const short = (name, max = 14) => {
  const s = str(name);
  return s.length > max ? s.slice(0, max - 1) + "…" : s;
};

// 通用表格：按可用高度选字号，有余量时把行高撑开；center 让表格在可用区域内垂直居中
function addTable(s, { x, y, colW, head, rows, maxH, sizes = [14, 13, 12], align = [], colorOf, pad = 0, center = false, boldCol = [] }) {
  const cellText = (c) => (typeof c === "string" ? c : c && typeof c === "object" ? String(c.text ?? "") : String(c ?? ""));
  let size = sizes[sizes.length - 1];
  let heights = [];
  let total = 0;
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
  let top = y;
  if (center) top += Math.max(0, (maxH - total) / 2);
  const border = [{ type: "none" }, { type: "none" }, { type: "solid", pt: 0.75, color: "E2E8F0" }, { type: "none" }];
  const none = [{ type: "none" }, { type: "none" }, { type: "none" }, { type: "none" }];
  const make = (c, i, j) => {
    const options = { color: colorOf ? colorOf(cellText(c), i, j) : C.text, fill: { color: i % 2 ? "F8FAFC" : "FFFFFF" }, align: align[j] || "left", bold: boldCol.includes(j), border };
    if (c && typeof c === "object" && c.bold != null) options.bold = !!c.bold;
    return { text: cellText(c), options };
  };
  const body = rows.map((row, i) => row.map((c, j) => make(c, i, j)));
  const header = head.map((h) => ({ text: str(h), options: { bold: true, color: C.onDark, fill: { color: C.ink }, border: none } }));
  s.addTable([header, ...body], { x, y: top, w: colW.reduce((a, b) => a + b, 0), colW, rowH: [0.44, ...heights], fontFace: FONT, fontSize: size, valign: "middle", margin: [3, 6, 3, 6], autoPage: false });
  return top + total;
}

// 1 封面
{
  const s = pres.addSlide();
  pages += 1;
  s.background = { color: C.ink };
  s.addText(`${meta.student} 的报考决策　｜　${str(meta.cycle) || ""} 年度`, text({ x: M, y: 0.85, w: 7.8, h: 0.35, fontSize: 16, color: C.onDarkMuted, charSpacing: 2 }));
  const headline = str(meta.headline) || `首选 ${first.name}`;
  const size = fitSizeLines(headline, 7.7, 3.3, [44, 40, 36, 32, 28, 24], "封面标题");
  s.addText(headline, text({ x: M, y: 1.8, w: 7.7, h: 3.3, fontSize: size, bold: true, color: C.onDark, valign: "top" }));
  s.addText(`数据截至 ${meta.asOf}`, text({ x: M, y: 5.55, w: 7.8, h: 0.35, fontSize: 15, color: C.onDarkMuted }));
  if (str(meta.deadline)) s.addText(meta.deadline, text({ x: M, y: 5.95, w: 7.8, h: 0.35, fontSize: 15, color: C.onDarkMuted }));
  if (str(meta.preparedBy)) s.addText(meta.preparedBy, text({ x: M, y: 6.6, w: 7.8, h: 0.35, fontSize: 13, color: C.onDarkMuted }));
  const rx = 9.1, rw = W - M - rx;
  label(s, "首选的把握（模型估计）", rx, 1.95, rw, true);
  s.addText(pctText(first.p), text({ x: rx, y: 2.3, w: rw, h: 1.35, fontSize: 72, bold: true, color: bandColor(first.band) }));
  const range = `保守分对应 ${pctText(first.pLow)}　乐观分对应 ${pctText(first.pHigh)}`;
  s.addText(range, text({ x: rx, y: 3.72, w: rw, h: 0.8, fontSize: fitSizeLabel(range, rw, 0.8, [16, 15, 14, 13], "封面把握区间"), color: C.onDark, valign: "top" }));
  hair(s, 4.6, rx, rw, C.darkLine);
  label(s, "首选", rx, 4.78, rw, true);
  s.addText(first.name, text({ x: rx, y: 5.04, w: rw, h: 0.9, fontSize: fitSizeLabel(first.name, rw, 0.9, [18, 17, 16, 15, 14], "封面首选名称"), bold: true, color: C.onDark, valign: "top" }));
  if (str(backup.name)) {
    label(s, "备选", rx, 6.02, rw, true);
    s.addText(backup.name, text({ x: rx, y: 6.28, w: rw, h: 0.62, fontSize: fitSizeLabel(backup.name, rw, 0.62, [16, 15, 14, 13], "封面备选名称"), color: C.onDarkMuted, valign: "top" }));
  }
}

// 2 结论
if (str(verdict.title) || listOf(first.reasons).length || str(backup.name) || listOf(verdict.avoid).length || str(verdict.now)) {
  const s = contentSlide("结论", str(verdict.title) || "一页看懂该报哪里");
  const lx = M, lw = 6.7, rx = 7.7, rw = W - M - rx;
  const card = (y, h, color) => box(s, lx, y, 0.07, h, color);
  const textX = lx + 0.22, textW = lw - 0.22;
  const heights = [2.14, str(backup.name) ? 1.5 : 0, listOf(verdict.avoid).length ? 1.26 : 0].filter(Boolean);
  let y = TOP;
  // 首选（名称最多两行）
  const h1 = heights[0];
  card(y, h1, bandColor(first.band));
  label(s, "首选", textX, y, textW);
  s.addText(first.name, text({ x: textX, y: y + 0.26, w: textW, h: 0.86, fontSize: fitSizeLabel(first.name, textW, 0.86, [19, 18, 17, 16, 15], "首选名称"), bold: true, color: C.ink, valign: "top" }));
  const line1 = `把握约 ${pctText(first.p)}，档位${str(first.band) || "未定"}${str(first.confidence) ? `，数据置信度${first.confidence}` : ""}`;
  s.addText(line1, text({ x: textX, y: y + 1.16, w: textW, h: 0.3, fontSize: 15, color: bandColor(first.band), bold: true }));
  if (str(first.note)) s.addText(first.note, text({ x: textX, y: y + 1.5, w: textW, h: h1 - 1.54, fontSize: fitSize(str(first.note), textW, h1 - 1.54, [14, 13, 12], "首选的一句话说明"), color: C.text, valign: "top" }));
  y += h1 + 0.14;
  // 备选（名称最多两行）
  if (str(backup.name)) {
    const h2 = heights[1];
    card(y, h2, bandColor(backup.band));
    label(s, "备选与切换条件", textX, y, textW);
    const name2 = `${backup.name}${Number.isFinite(Number(backup.p)) ? `（把握约 ${pctText(backup.p)}）` : ""}`;
    s.addText(name2, text({ x: textX, y: y + 0.26, w: textW, h: 0.58, fontSize: fitSizeLabel(name2, textW, 0.58, [17, 16, 15, 14], "备选名称"), bold: true, color: C.ink, valign: "top" }));
    if (str(backup.switch)) s.addText(backup.switch, text({ x: textX, y: y + 0.88, w: textW, h: h2 - 0.9, fontSize: fitSize(str(backup.switch), textW, h2 - 0.9, [15, 14, 13, 12], "切换条件"), color: C.text, valign: "top" }));
    y += h2 + 0.14;
  }
  // 不建议
  const avoid = listOf(verdict.avoid);
  if (avoid.length) {
    const h3 = Math.min(heights[2], BOTTOM - y);
    card(y, h3, C.neg);
    label(s, "不建议", textX, y, textW, false, C.neg);
    const body = avoid.map((a) => (typeof a === "string" ? a : `${str(a.name)}：${str(a.why)}`)).join("\n");
    s.addText(body, text({ x: textX, y: y + 0.28, w: textW, h: h3 - 0.3, fontSize: fitSize(body, textW, h3 - 0.3, [15, 14, 13, 12], "不建议的理由"), color: C.text, valign: "top" }));
    y += h3 + 0.16;
  }
  // 右栏：现在做一件事，首选的理由
  if (str(verdict.now)) {
    box(s, rx, TOP, rw, 1.14, C.tint);
    s.addText("现在做一件事", text({ x: rx + 0.2, y: TOP + 0.12, w: rw - 0.4, h: 0.26, fontSize: 12, color: C.muted, charSpacing: 1 }));
    s.addText(verdict.now, text({ x: rx + 0.2, y: TOP + 0.4, w: rw - 0.4, h: 0.62, fontSize: fitSizeLabel(str(verdict.now), rw - 0.4, 0.62, [17, 16, 15, 14], "现在做一件事"), bold: true, color: C.ink, valign: "top" }));
  }
  const reasons = linesOf(first.reasons, 4);
  if (reasons.length) {
    const ry = TOP + (str(verdict.now) ? 1.44 : 0);
    label(s, "首选的理由", rx, ry, rw);
    const joined = reasons.join("");
    const size = fitSize(joined, rw - 0.3, BOTTOM - ry - 0.34, [16, 15, 14, 13, 12], "首选的理由");
    bullets(s, reasons, text({ x: rx, y: ry + 0.32, w: rw, h: BOTTOM - ry - 0.32, fontSize: size, color: C.text, valign: "top" }));
  }
}

// 3 考生定位
if (str(spec.profile?.summary) || listOf(spec.profile?.score).length) {
  const section = spec.profile;
  const s = contentSlide("考生定位", str(section.title) || "你是谁，估多少分");
  const lx = M, lw = 4.7, rx = 5.8;
  // 左栏自上而下：画像、硬约束与偏好、估分说明。三块的高度先分好，免得叠在一起
  const hasNote = !!str(section.note);
  const noteH = hasNote ? 0.84 : 0; // 估分说明最多三行
  const tags = linesOf(section.tags, 6);
  const tagsTop = TOP + 2.48;
  const tagsH = tags.length ? Math.min(1.7, BOTTOM - noteH - 0.14 - tagsTop) : 0;
  const summaryH = tags.length ? 2.1 : BOTTOM - TOP - noteH - 0.14;
  if (str(section.summary)) {
    const summary = str(section.summary);
    s.addText(summary, text({ x: lx, y: TOP, w: lw, h: summaryH, fontSize: fitSize(summary, lw, summaryH, [18, 17, 16, 15, 14, 13], "考生画像"), color: C.ink, valign: "top" }));
  }
  if (tags.length) {
    label(s, "硬约束与偏好", lx, TOP + 2.16, lw);
    const joined = tags.join("");
    s.addText(tags.map((t, k) => ({ text: t, options: { breakLine: k < tags.length - 1 } })), text({ x: lx, y: tagsTop, w: lw, h: tagsH, fontSize: fitSize(joined, lw, tagsH, [15, 14, 13, 12], "硬约束与偏好"), color: C.text, valign: "top", paraSpaceAfter: 4 }));
  }
  if (hasNote) s.addText(section.note, text({ x: lx, y: BOTTOM - noteH, w: lw, h: noteH, fontSize: fitSize(str(section.note), lw, noteH, [13, 12], "估分说明"), color: C.muted, valign: "top" }));
  const rows = listOf(section.score).map((r) => [str(r.name), num(r.full), num(r.low), num(r.exp), num(r.high)]);
  const total = section.total;
  if (total) rows.push([{ text: "合计", bold: true }, num(total.full), { text: num(total.low), bold: true }, { text: num(total.exp), bold: true }, { text: num(total.high), bold: true }]);
  if (rows.length) {
    const colW = [2.5, 0.95, 1.05, 1.05, 1.05];
    addTable(s, { x: rx, y: TOP, colW, head: ["科目", "满分", "保守", "正常", "乐观"], rows, maxH: BOTTOM - TOP, sizes: [16, 15, 14, 13], pad: 0.4, center: true, align: ["left", "center", "center", "center", "center"], colorOf: (t, i, j) => (j === 0 ? C.ink : C.text) });
  }
}

// 4 候选一览
if (compare.length) {
  const section = spec.compare;
  const s = contentSlide("候选一览", str(section.title) || "几个候选放在一起看");
  const rows = compare.map((it) => [str(it.name), str(it.code) || "—", num(it.seats), str(it.lines) || "—", num1(it.line), num1(it.avg), num(it.est), it.p == null ? "未估" : pctText(it.p), str(it.band) || "—", str(it.confidence) || "—"]);
  addTable(s, {
    x: M, y: TOP, colW: [2.45, 1.0, 0.9, 1.85, 0.95, 0.9, 0.9, 1.2, 0.8, 0.85], head: ["候选专业", "代码", "名额", "复试线", "预计线", "稳妥分", "估分", "把握", "档位", "置信度"], rows,
    maxH: BOTTOM - TOP - (str(section.note) ? 0.9 : 0), sizes: [15, 14, 13, 12], pad: 0.3, center: true,
    align: ["left", "left", "center", "center", "center", "center", "center", "center", "center", "center"],
    colorOf: (t, i, j) => (j === 0 ? C.ink : j === 7 || j === 8 ? bandColor(compare[i].band) : C.text),
    boldCol: [0, 7],
  });
  if (str(section.note)) s.addText(section.note, text({ x: M, y: BOTTOM - 0.8, w: CW, h: 0.8, fontSize: fitSize(str(section.note), CW, 0.8, [14, 13, 12], "候选一览的说明"), color: C.muted, valign: "top" }));
}

// 5 分数定位（形状画出来的区间图）
if (positions.length) {
  const section = spec.position;
  const items = positions.slice(0, 6);
  if (positions.length > 6) warnings.push(`分数定位有 ${positions.length} 个条目，只画了前 6 个`);
  const s = contentSlide("分数定位", str(section.title) || "三个锚点和你的估分");
  const lw = 2.7, x0 = 3.5, x1 = 11.15, labelX = 11.3, labelW = W - M - labelX;
  const vals = items.flatMap((it) => [Number(it.line), Number(it.avg), Number(it.low), Number(it.high)]);
  const lo = Math.floor((Math.min(...vals) - 5) / 10) * 10;
  const hi = Math.ceil((Math.max(...vals) + 5) / 10) * 10;
  const x = (v) => x0 + ((v - lo) / (hi - lo)) * (x1 - x0);
  const top = 2.3, axisY = 6.1, rowH = (axisY - top) / items.length;
  const step = hi - lo > 140 ? 20 : 10;
  for (let t = lo; t <= hi; t += step) {
    hairV(s, x(t), top - 0.12, axisY - top + 0.12, C.grid);
    s.addText(String(t), text({ x: x(t) - 0.4, y: axisY + 0.08, w: 0.8, h: 0.26, fontSize: 12, color: C.muted, align: "center" }));
  }
  // 横轴的单位放在图例一行的最左边（左栏上方），不挨着刻度，也不挤图例
  s.addText("横轴：初试总分", text({ x: M, y: 1.76, w: lw, h: 0.26, fontSize: 12, color: C.muted }));
  items.forEach((it, i) => {
    const cy = top + rowH * (i + 0.5);
    const rowTop = cy - rowH / 2;
    // 左栏两行：名称，以及两个锚点的数值（数值不放回图里，免得和上一行的估分条撞在一起）
    s.addText(str(it.name), text({ x: M, y: rowTop + 0.03, w: lw, h: rowH / 2 - 0.03, fontSize: fitSizeLabel(str(it.name), lw, rowH / 2 - 0.03, [15, 14, 13, 12], `分数定位「${str(it.name)}」`), bold: true, color: C.ink, valign: "middle" }));
    const anchorsText = `复试线 ${it.line}　稳妥分 ${it.avg}`;
    s.addText(anchorsText, text({ x: M, y: cy + 0.02, w: lw, h: rowH / 2 - 0.04, fontSize: fitSize(anchorsText, lw, rowH / 2 - 0.04, [12, 11], "锚点数值"), color: C.muted, valign: "middle" }));
    box(s, x(it.line), cy - 0.2, Math.max(0.04, x(it.avg) - x(it.line)), 0.16, C.lane);
    box(s, x(it.low), cy + 0.07, Math.max(0.04, x(it.high) - x(it.low)), 0.16, C.ink);
    box(s, x(it.line) - 0.035, cy - 0.32, 0.07, 0.6, bandColor(it.band));
    box(s, x(it.avg) - 0.025, cy - 0.32, 0.05, 0.6, C.muted);
    s.addShape(pres.shapes.OVAL, { x: x(it.exp) - 0.08, y: cy + 0.07, w: 0.16, h: 0.16, fill: { color: C.bg }, line: { color: C.ink, width: 1.5 } });
    s.addText(it.p == null ? "未估计" : `${pctText(it.p)}　${str(it.band) || ""}`, text({ x: labelX, y: cy - 0.25, w: labelW, h: 0.5, fontSize: 13, bold: true, color: bandColor(it.band), valign: "middle" }));
  });
  // 图例
  const ly = 1.78;
  const legend = [
    ["复试线（颜色是档位）", (lx) => box(s, lx, ly, 0.07, 0.2, C.neg)],
    ["稳妥分", (lx) => box(s, lx, ly, 0.05, 0.2, C.muted)],
    ["两者之间的录取区间", (lx) => box(s, lx, ly + 0.05, 0.36, 0.1, C.lane)],
    ["你的估分范围", (lx) => box(s, lx, ly + 0.04, 0.36, 0.12, C.ink)],
    ["正常估分", (lx) => s.addShape(pres.shapes.OVAL, { x: lx + 0.1, y: ly + 0.01, w: 0.18, h: 0.18, fill: { color: C.bg }, line: { color: C.ink, width: 1.5 } })],
  ];
  let lx = x0;
  for (const [name, draw] of legend) {
    draw(lx);
    s.addText(name, text({ x: lx + 0.46, y: ly - 0.02, w: 1.9, h: 0.26, fontSize: 12, color: C.muted }));
    lx += 0.46 + emWidth(name) * 0.17 + 0.16;
  }
  if (str(section.note)) s.addText(section.note, text({ x: M, y: axisY + 0.44, w: CW, h: 0.3, fontSize: 12, color: C.muted }));
}

// 6 为什么是它
if (listOf(spec.why?.items).length) {
  const section = spec.why;
  const s = contentSlide("比较", str(section.title) || "首选和最接近的备选，逐项比");
  const rows = listOf(section.items).map((it) => [str(it.point), str(it.first), str(it.backup)]);
  addTable(s, {
    x: M, y: TOP, colW: [2.3, 4.9, 4.9], head: ["比较的维度", short(section.first || first.name), short(section.backup || backup.name)], rows, maxH: BOTTOM - TOP,
    sizes: [16, 15, 14, 13, 12], pad: 0.25, center: true, colorOf: (t, i, j) => (j === 0 ? C.ink : C.text), boldCol: [0],
  });
}

// 7 目标分数
if (listOf(spec.targets?.rows).length) {
  const section = spec.targets;
  const s = contentSlide("目标分数", str(section.title) || `把目标拆到每一科：${short(section.for || first.name, 20)}`);
  const sum = (key) => listOf(section.rows).reduce((a, r) => a + (Number(r[key]) || 0), 0);
  const gapTotal = sum("safe") - sum("est");
  const signed = (n) => (n > 0 ? `+${n}` : String(n));
  const rows = listOf(section.rows).map((r) => [str(r.name), num(r.full), num(r.est), num(r.pass), num(r.safe), { text: signed(Number(r.gap) || 0) }]);
  rows.push([{ text: "合计", bold: true }, sum("full"), { text: String(sum("est")), bold: true }, { text: String(sum("pass")), bold: true }, { text: String(sum("safe")), bold: true }, { text: signed(gapTotal) }]);
  const end = addTable(s, {
    x: M, y: TOP, colW: [3.5, 1.2, 1.85, 1.85, 1.85, 1.85], head: ["科目", "满分", "现在估分", "过线目标", "稳妥目标", "还差"], rows, maxH: BOTTOM - TOP - (str(section.note) ? 1.0 : 0.2),
    sizes: [16, 15, 14, 13], pad: 0.3, center: true, align: ["left", "center", "center", "center", "center", "center"],
    colorOf: (t, i, j) => (j === 0 ? C.ink : j === 5 ? (t.startsWith("+") ? C.neg : C.pos) : C.text),
  });
  if (str(section.note)) s.addText(section.note, text({ x: M, y: Math.min(end + 0.2, BOTTOM - 0.9), w: CW, h: 0.8, fontSize: fitSize(str(section.note), CW, 0.8, [14, 13, 12], "目标分数的说明"), color: C.muted, valign: "top" }));
}

// 8 风险与预案
if (listOf(spec.risks?.items).length || listOf(spec.risks?.plan).length) {
  const section = spec.risks;
  const s = contentSlide("风险与预案", str(section.title) || "可能出问题的地方，和出问题以后怎么办");
  const plan = linesOf(section.plan, 4);
  const planH = plan.length ? 1.62 : 0;
  const rows = listOf(section.items).map((r) => [str(r.risk), str(r.response)]);
  if (rows.length) {
    addTable(s, { x: M, y: TOP, colW: [4.9, 7.2], head: ["风险", "应对"], rows, maxH: BOTTOM - TOP - planH - 0.2, sizes: [16, 15, 14, 13, 12], pad: 0.25, center: true, colorOf: (t, i, j) => (j === 0 ? C.ink : C.text), boldCol: [0] });
  }
  if (plan.length) {
    const py = BOTTOM - planH;
    box(s, M, py, CW, planH, C.tint);
    s.addText("预案", text({ x: M + 0.2, y: py + 0.14, w: 1.0, h: 0.3, fontSize: 15, bold: true, color: C.ink }));
    const joined = plan.join("");
    bullets(s, plan, text({ x: M + 1.25, y: py + 0.12, w: CW - 1.45, h: planH - 0.2, fontSize: fitSize(joined, CW - 1.75, planH - 0.24, [15, 14, 13, 12], "预案"), color: C.text, valign: "top" }));
  }
}

// 9 行动清单
if (listOf(spec.actions?.items).length) {
  const section = spec.actions;
  const s = contentSlide("行动清单", str(section.title) || "接下来按时间要做的事");
  const items = listOf(section.items).slice(0, 4);
  const rowH = (BOTTOM - TOP) / items.length;
  items.forEach((it, i) => {
    const y = TOP + i * rowH;
    if (i > 0) hair(s, y);
    const horizon = str(it.horizon);
    s.addText(horizon, text({ x: M, y, w: 2.6, h: rowH, fontSize: fitSize(horizon, 2.6, rowH - 0.2, [17, 16, 15, 14], "行动清单的时间档"), bold: true, color: C.ink, valign: "middle" }));
    const bx = M + 2.8, bw = W - M - bx;
    const lines = linesOf(it.items, 4);
    const size = fitSize(lines.join(""), bw - 0.25, rowH - 0.24 - (lines.length - 1) * 0.1, [15, 14, 13, 12], `「${horizon}」的行动`);
    bullets(s, lines, text({ x: bx, y, w: bw, h: rowH, fontSize: size, color: C.text, valign: "middle", paraSpaceAfter: 4 }));
  });
}

// 10 数据来源与局限（深色收尾页）
{
  const section = spec.sources || {};
  const s = contentSlide("数据来源与局限", str(section.title) || "这份方案没看到什么", true);
  const lx = M, lw = 5.6, rx = 7.2, rw = W - M - rx;
  const put = (x, y, w, name, body, color, { list = false, maxH = 1.5 } = {}) => {
    if (!body) return y;
    const room = Math.max(0.4, maxH);
    label(s, name, x, y, w, true, color === C.amber ? C.amber : undefined);
    const size = fitSize(body, w, room, [16, 15, 14, 13, 12], `数据来源页「${name}」`);
    const h = Math.min(room, blockHeight(body, w, size));
    const boxO = text({ x, y: y + 0.28, w, h, fontSize: size, color, valign: "top" });
    if (list) bullets(s, body.split("\n"), boxO);
    else s.addText(body, boxO);
    hair(s, y + 0.28 + h + 0.14, x, w, C.darkLine);
    return y + 0.28 + h + 0.34;
  };
  let ly = put(lx, TOP, lw, "用到的数据与渠道", [str(section.method), str(section.covered)].filter(Boolean).join("\n"), C.onDark);
  ly = put(lx, ly, lw, "模型假设", str(section.assumptions), C.onDark);
  let ry = put(rx, TOP, rw, "没有拿到的数据", str(section.missing), C.amber);
  const pending = linesOf(section.pending, 5);
  if (pending.length) put(rx, ry, rw, "待核实", pending.join("\n"), C.onDark, { list: true, maxH: BOTTOM - ry - 0.4 });
}

// 11 附录：每个候选一页历年数据
for (const item of listOf(spec.appendix?.items)) {
  const rows = listOf(item.rows).map((r) => [num(r.year), num(r.admitted), num(r.recommended), num(r.applicants), num(r.retest), num(r.line), num(r.national), num(r.admitMin), num(r.admitAvg), str(r.source)]);
  if (!rows.length) continue;
  const s = contentSlide("附录", `历年数据：${str(item.name)}`);
  addTable(s, {
    x: M, y: TOP, colW: [0.8, 1.05, 0.85, 0.95, 1.05, 0.9, 0.9, 1.05, 1.05, 3.5], head: ["年份", "统考录取", "推免", "报考", "进入复试", "复试线", "国家线", "录取最低", "录取均分", "来源"], rows,
    maxH: BOTTOM - TOP, sizes: [14, 13, 12], pad: 0.24, align: ["center", "center", "center", "center", "center", "center", "center", "center", "center", "left"],
    colorOf: (t, i, j) => (j === 9 ? C.muted : C.text),
  });
}

// ---------- 中文字体补丁 ----------
// pptxgenjs 写字体时如果只写了拉丁字体（a:latin），中文会回退成主题字体；这里给每处拉丁字体补上同名的东亚字体（a:ea）。已经带 a:ea 的不动。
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

// 不给 -o 时，输出到规格文件的旁边，名字去掉 .deck.json 或 .json，换成 .pptx
const defaultName = args.spec.replace(/(\.deck)?\.json$/i, "") + ".pptx";
const output = resolve(args.output || defaultName);
mkdirSync(dirname(output), { recursive: true });
await pres.writeFile({ fileName: output });
if (args.fontPatch) await patchEastAsianFont(output);

console.log(`已生成：${output}（${pages} 页）`);
for (const message of warnings) console.log(`提示：${message}`);
