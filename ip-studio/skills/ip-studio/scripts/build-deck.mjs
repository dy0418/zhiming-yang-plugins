#!/usr/bin/env node
/**
 * IP 打造方案 PPT 生成器：把 deck JSON（字段见 ../references/deck-guide.md）转成 16:9 的 .pptx。
 *
 * 用法：node build-deck.mjs <ip-plan.deck.json> [-o <输出.pptx>] [--font <字体>] [--no-font-patch]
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
  accent: "E4572E", accentSoft: "FCE7DF", teal: "1F8A70", amber: "B7791F", neg: "B42318",
};

// ---------- 文字度量：估行数、选字号 ----------
const str = (v) => (typeof v === "string" ? v.trim() : "");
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
// 单个短段落：在放得下的字号里，优先选不会让某一行只剩一个字的。中文到哪都能断行，大字号容易掉孤字。
function fitSizeLabel(text, boxW, boxH, sizes, where) {
  let fallback = 0;
  for (const fontSize of sizes) {
    if (blockHeight(text, boxW, fontSize) > boxH) continue;
    if (!fallback) fallback = fontSize;
    const cap = (boxW * 72) / fontSize;
    const orphan = String(text).split("\n").some((line) => {
      const w = emWidth(line) * 1.05;
      const lines = Math.ceil(w / cap);
      return lines > 1 && w - (lines - 1) * cap < 1.6;
    });
    if (!orphan) return fontSize;
  }
  return fallback || fitSize(text, boxW, boxH, sizes, where);
}
// 一组条目共用一个字号：取放得下的最大字号，返回字号和总高度
function listSize(items, boxW, boxH, sizes, where, minGap = 0.26) {
  const totalAt = (fontSize) => items.reduce((n, t) => n + blockHeight(t, boxW, fontSize), 0);
  for (const fontSize of sizes) {
    const total = totalAt(fontSize);
    if (total + minGap * (items.length - 1) <= boxH) return { size: fontSize, total };
  }
  const min = sizes[sizes.length - 1];
  warnings.push(`${where}：条目太多，已用最小字号 ${min}pt，建议精简或删减条目`);
  return { size: min, total: totalAt(min) };
}

// ---------- 读取并校验 spec ----------
if (!args.spec) fail(["用法：node build-deck.mjs <ip-plan.deck.json> [-o <输出.pptx>]"]);
let spec;
try {
  spec = JSON.parse(readFileSync(args.spec, "utf8").replace(/^\uFEFF/, ""));
} catch (error) {
  fail([`读取或解析 ${args.spec} 失败：${error.message}`]);
}
const meta = sec(spec && spec.meta);
if (!str(meta.name)) problems.push("meta.name 必填：IP 名");
if (!str(meta.date)) problems.push("meta.date 必填：方案日期，如 2026-12-13");
const overview = listOf(sec(spec?.overview).items).map((item) => (typeof item === "string" ? { text: item } : sec(item)));
if (overview.length < 3) problems.push("overview.items 必填：定位、人设、内容、流量、变现，至少三条");
if (problems.length) fail(problems);

const S = {};
for (const key of ["profile", "research", "positioning", "persona", "accounts", "pillars", "calendar", "launch", "distribution", "monetization", "metrics", "roadmap", "risks", "actions", "assumptions"]) {
  S[key] = sec(spec[key]);
}

const { pptxgen, JSZip } = loadDeps();
const FONT = args.font;
const pres = new pptxgen();
pres.layout = "LAYOUT_WIDE";
pres.title = `${str(meta.name)} IP 打造方案`;
pres.subject = "个人 IP 打造方案";
pres.author = str(meta.author) || "IP 打造流水线";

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
  s.addText(`${str(meta.name)} · IP 打造方案　｜　${str(meta.date)}`, text({ x: M, y: H - 0.48, w: 9, h: 0.28, fontSize: 12, color: dark ? C.onDarkMuted : C.muted }));
  s.addText(String(pages), text({ x: W - M - 0.6, y: H - 0.48, w: 0.6, h: 0.28, fontSize: 12, color: dark ? C.onDarkMuted : C.muted, align: "right" }));
  return s;
}
const label = (s, value, x, y, w, dark = false) => s.addText(value, text({ x, y, w, h: 0.26, fontSize: 12, color: dark ? C.onDarkMuted : C.muted, charSpacing: 1 }));

// 一排小标签，超出宽度自动换行；返回占用的高度
function chips(s, items, x, y, maxW, { fill = C.tint, color = C.ink, fontSize = 14, h = 0.4, gap = 0.14 } = {}) {
  let cx = x, cy = y;
  for (const item of items) {
    const t = str(item);
    if (!t) continue;
    const w = (emWidth(t) * fontSize) / 72 + 0.44;
    if (cx > x && cx + w > x + maxW) {
      cx = x;
      cy += h + 0.14;
    }
    s.addText(t, text({ shape: pres.shapes.ROUNDED_RECTANGLE, rectRadius: 0.08, x: cx, y: cy, w, h, fill: { color: fill }, line: { type: "none" }, fontSize, color, align: "center", valign: "middle" }));
    cx += w + gap;
  }
  return cy + h - y;
}

// 带小方块标记的条目列表，顶部有栏目名
function listBlock(s, items, x, y, w, h, name, marker, where) {
  label(s, name, x, y, w);
  const tw = w - 0.3;
  const { size, total } = listSize(items, tw, h - 0.34, [16, 15, 14, 13, 12], where);
  const gap = items.length > 1 ? Math.max(0.14, Math.min(1.1, (h - 0.34 - total) / (items.length - 1))) : 0;
  let cy = y + 0.34;
  for (const t of items) {
    s.addShape(pres.shapes.RECTANGLE, { x, y: cy + 0.13, w: 0.11, h: 0.11, fill: { color: marker }, line: { type: "none" } });
    s.addText(t, text({ x: x + 0.3, y: cy, w: tw, h: blockHeight(t, tw, size), fontSize: size, color: C.text }));
    cy += blockHeight(t, tw, size) + gap;
  }
}

// 左边是分组名、右边是几条要点的一组行，行与行之间用细线分隔
function groupRows(s, items, { x, y, w, h, labelW, where, sizes = [15, 14, 13, 12] }) {
  const rows = items.filter((it) => str(it.horizon || it.stage));
  if (!rows.length) return;
  const rowH = h / rows.length, bx = x + labelW + 0.2, bw = w - labelW - 0.2;
  rows.forEach((it, i) => {
    const ry = y + i * rowH;
    if (i > 0) hair(s, ry, x, w);
    const name = str(it.horizon || it.stage);
    s.addText(name, text({ x, y: ry, w: labelW, h: rowH, fontSize: fitSize(name, labelW, rowH - 0.2, [17, 16, 15, 14], `${where}「${name.replace(/\n/g, " ")}」`), bold: true, color: C.ink, valign: "middle" }));
    const lines = listOf(it.items || it.actions).map((t) => String(t).trim()).filter(Boolean);
    if (!lines.length) return;
    const size = fitSize(lines.join(""), bw - 0.22, rowH - 0.24 - (lines.length - 1) * 0.1, sizes, `${where}「${name.replace(/\n/g, " ")}」的要点`);
    s.addText(lines.map((t, k) => ({ text: t, options: { bullet: { code: "2022", indent: 12 }, breakLine: k < lines.length - 1 } })), text({ x: bx, y: ry, w: bw, h: rowH, fontSize: size, color: C.text, valign: "middle", paraSpaceAfter: 4 }));
  });
}

// 红框说明条
function redlineBox(s, items, y, h) {
  s.addShape(pres.shapes.RECTANGLE, { x: M, y, w: CW, h, fill: { color: C.bg }, line: { color: C.neg, width: 1 } });
  s.addText("红线", text({ x: M + 0.2, y, w: 0.8, h, fontSize: 15, bold: true, color: C.neg, valign: "middle" }));
  const body = items.join("；");
  s.addText(body, text({ x: M + 1.05, y: y + 0.1, w: CW - 1.25, h: h - 0.2, fontSize: fitSize(body, CW - 1.25, h - 0.24, [14, 13, 12], "红线说明"), color: C.text, valign: "middle" }));
}

// 通用表格：按可用高度选字号，有余量时把行高撑开；pad 是每行最多加高，center 让表格在可用区域内垂直居中
function addTable(s, { x, y, colW, head, rows, maxH, sizes = [14, 13, 12], align = [], colorOf, pad = 0, center = false }) {
  const cellText = (c) => (typeof c === "string" ? c : c && typeof c === "object" ? String(c.text ?? "") : String(c ?? ""));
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
  let top = y;
  if (center) top += Math.max(0, (maxH - total) / 2);
  const border = [{ type: "none" }, { type: "none" }, { type: "solid", pt: 0.75, color: "E4E7EE" }, { type: "none" }];
  const none = [{ type: "none" }, { type: "none" }, { type: "none" }, { type: "none" }];
  const body = rows.map((row, i) => row.map((c, j) => ({ text: cellText(c), options: { color: colorOf ? colorOf(cellText(c), i, j) : C.text, fill: { color: i % 2 ? "F8F9FB" : C.bg }, align: align[j] || "left", border } })));
  const header = head.map((h) => ({ text: h, options: { bold: true, color: C.onDark, fill: { color: C.ink }, border: none } }));
  s.addTable([header, ...body], { x, y: top, w: colW.reduce((a, b) => a + b, 0), colW, rowH: [0.44, ...heights], fontFace: FONT, fontSize: size, valign: "middle", margin: [3, 6, 3, 6], autoPage: false });
  return top + total;
}

// 1 封面
{
  const s = pres.addSlide();
  pages += 1;
  s.background = { color: C.ink };
  const lw = 7.3;
  s.addText("个人 IP 打造方案", text({ x: M, y: 0.8, w: lw, h: 0.35, fontSize: 16, color: C.onDarkMuted, charSpacing: 3 }));
  s.addText(str(meta.name), text({ x: M, y: 1.3, w: lw, h: 1.4, fontSize: fitSizeLines(str(meta.name), lw, 1.4, [54, 48, 44, 40, 36, 32, 28], "封面 IP 名"), bold: true, color: C.onDark, valign: "middle" }));
  const lines = [str(meta.period) && `方案周期　${str(meta.period)}`, str(meta.platforms) && `主攻平台　${str(meta.platforms)}`, `方案日期　${str(meta.date)}`, str(meta.author) && `制作　${str(meta.author)}`].filter(Boolean);
  s.addText(lines.join("\n"), text({ x: M, y: 4.7, w: lw, h: 1.6, fontSize: 16, color: C.onDark, paraSpaceAfter: 8 }));
  if (str(meta.note)) s.addText(str(meta.note), text({ x: M, y: 6.55, w: lw, h: 0.3, fontSize: 12, color: C.onDarkMuted }));
  if (str(meta.tagline)) {
    const px = 8.5, pw = W - M - px, py = 1.2, ph = 5.1;
    box(s, px, py, pw, ph, C.accent);
    s.addText("一句话定位", text({ x: px + 0.4, y: py + 0.45, w: pw - 0.8, h: 0.3, fontSize: 14, color: C.accentSoft, charSpacing: 2 }));
    s.addText(str(meta.tagline), text({ x: px + 0.4, y: py + 0.95, w: pw - 0.8, h: ph - 1.35, fontSize: fitSize(str(meta.tagline), pw - 0.8, ph - 1.35, [24, 22, 20, 18, 16, 14], "封面一句话定位"), bold: true, color: C.bg, valign: "middle" }));
  }
}

// 2 方案速览
{
  const section = sec(spec.overview);
  const items = overview.slice(0, 5);
  if (overview.length > 5) warnings.push(`方案速览有 ${overview.length} 条，只取了前 5 条`);
  const s = contentSlide("方案速览", str(section.title) || "一页看懂这个 IP 怎么做");
  const rowH = (BOTTOM - TOP) / items.length, tx = M + 1.85, tw = W - M - tx;
  items.forEach((item, i) => {
    const y = TOP + i * rowH;
    if (i > 0) hair(s, y);
    s.addText(str(item.key) || String(i + 1).padStart(2, "0"), text({ shape: pres.shapes.ROUNDED_RECTANGLE, rectRadius: 0.08, x: M, y: y + 0.3, w: 1.35, h: 0.42, fill: { color: C.accentSoft }, line: { type: "none" }, fontSize: 15, bold: true, color: C.accent, align: "center", valign: "middle" }));
    const lead = str(item.lead), body = str(item.text);
    s.addText(lead, text({ x: tx, y: y + 0.14, w: tw, h: 0.45, fontSize: fitSizeLabel(lead, tw, 0.45, [21, 20, 19, 18, 17, 16], `方案速览 ${i + 1} 的导语`), bold: true, color: C.ink, valign: "middle" }));
    if (body) s.addText(body, text({ x: tx, y: y + 0.6, w: tw, h: rowH - 0.66, fontSize: fitSize(body, tw, rowH - 0.66, [16, 15, 14, 13, 12], `方案速览 ${i + 1} 的说明`), color: C.text, valign: "top" }));
  });
}

// 3 自身盘点
{
  const strengths = listOf(S.profile.strengths).map(str).filter(Boolean);
  const gaps = listOf(S.profile.gaps).map(str).filter(Boolean);
  const resources = listOf(S.profile.resources).map((r) => (typeof r === "string" ? { value: r } : sec(r))).slice(0, 4);
  if (strengths.length + gaps.length + resources.length) {
    const s = contentSlide("自身盘点", str(S.profile.title) || "自身盘点：手里的牌");
    const colW = 3.7, gap = 0.6, x2 = M + colW + gap, x3 = x2 + colW + gap, w3 = W - M - x3;
    const top = TOP - 0.04, h = BOTTOM - top;
    if (strengths.length) listBlock(s, strengths, M, top, colW, h, "优势", C.teal, "优势");
    if (gaps.length) listBlock(s, gaps, x2, top, colW, h, "短板与风险", C.amber, "短板与风险");
    if (strengths.length && (gaps.length || resources.length)) hairV(s, x2 - gap / 2, top, h);
    if (resources.length && (strengths.length || gaps.length)) hairV(s, x3 - gap / 2, top, h);
    if (resources.length) {
      label(s, "可投入", x3, top, w3);
      const room = (h - 0.34) / resources.length;
      resources.forEach((r, i) => {
        const y = top + 0.34 + i * room;
        if (i > 0) hair(s, y, x3, w3);
        const value = str(r.value), name = str(r.label);
        const size = fitSize(value, w3, room - (name ? 0.28 : 0) - 0.14, [20, 18, 16, 14], `可投入「${name}」`);
        s.addText(value, text({ x: x3, y: y + 0.1, w: w3, h: blockHeight(value, w3, size), fontSize: size, bold: true, color: C.ink }));
        if (name) s.addText(name, text({ x: x3, y: y + 0.1 + blockHeight(value, w3, size), w: w3, h: 0.26, fontSize: 12, color: C.muted }));
      });
    }
  }
}

// 4 赛道与对标
{
  const verdict = str(S.research.verdict);
  const rows = listOf(S.research.benchmarks).map((b) => { const o = sec(b); return [str(o.name), str(o.platform), str(o.scale), str(o.format), str(o.takeaway)]; });
  if (verdict || rows.length) {
    const s = contentSlide("调研", str(S.research.title) || "赛道与对标账号");
    let top = TOP - 0.04;
    if (verdict) {
      band(s, top, 0.82);
      s.addText(verdict, text({ x: M, y: top, w: CW, h: 0.82, fontSize: fitSize(verdict, CW, 0.72, [18, 17, 16, 15, 14], "赛道判断"), bold: true, color: C.ink, valign: "middle" }));
      top += 1.12;
    }
    const note = str(S.research.note);
    if (rows.length) addTable(s, { x: M, y: top, colW: [2.5, 1.2, 1.7, 2.3, 4.23], head: ["账号", "平台", "量级", "内容形式", "可借鉴的手法"], rows, maxH: BOTTOM - top - (note ? 0.6 : 0), pad: 0.3, colorOf: (t, i, j) => (j === 0 ? C.ink : j === 2 && /未核实/.test(t) ? C.amber : C.text) });
    if (note) s.addText(note, text({ x: M, y: BOTTOM - 0.5, w: CW, h: 0.42, fontSize: fitSize(note, CW, 0.42, [12], "调研说明"), color: C.muted, valign: "middle" }));
  }
}

// 5 定位
{
  const oneLiner = str(S.positioning.oneLiner);
  const cols = [["为谁", str(S.positioning.audience)], ["解决什么问题", str(S.positioning.problem)], ["凭什么是我", str(S.positioning.edge)]].filter((c) => c[1]);
  const names = listOf(S.positioning.names).map(str).filter(Boolean);
  if (oneLiner || cols.length) {
    const s = contentSlide("定位", str(S.positioning.title) || "定位：替谁解决什么，凭什么是你");
    let top = TOP - 0.04;
    if (oneLiner) {
      const size = fitSize(oneLiner, CW - 0.7, 1.1, [28, 26, 24, 22, 20, 18], "一句话定位");
      const hL = blockHeight(oneLiner, CW - 0.7, size) + 0.5;
      box(s, M, top, CW, hL, C.ink);
      s.addText(oneLiner, text({ x: M + 0.35, y: top, w: CW - 0.7, h: hL, fontSize: size, bold: true, color: C.onDark, valign: "middle" }));
      top += hL + 0.45;
    }
    const bottom = BOTTOM - (names.length ? 0.8 : 0);
    const gap = 0.5, cw = (CW - gap * Math.max(0, cols.length - 1)) / Math.max(1, cols.length);
    cols.forEach(([name, body], i) => {
      const x = M + i * (cw + gap);
      if (i > 0) hairV(s, x - gap / 2, top, bottom - top);
      label(s, name, x, top, cw);
      const size = fitSizeLabel(body, cw, bottom - top - 0.36, [18, 17, 16, 15, 14, 13, 12], `定位「${name}」`);
      s.addText(body, text({ x, y: top + 0.36, w: cw, h: blockHeight(body, cw, size), fontSize: size, color: C.text }));
    });
    if (names.length) {
      label(s, "账号名候选（待核验能否注册）", M, BOTTOM - 0.42, 3.2);
      chips(s, names, M + 3.3, BOTTOM - 0.5, CW - 3.3, { fill: C.tint, color: C.ink, fontSize: 14, h: 0.36 });
    }
  }
}

// 6 人设
{
  const identity = str(S.persona.identity);
  const traits = listOf(S.persona.traits).map(str).filter(Boolean);
  const style = str(S.persona.style);
  const memory = listOf(S.persona.memory).map(str).filter(Boolean).slice(0, 5);
  const redlines = listOf(S.persona.redlines).map(str).filter(Boolean);
  if (identity || style || traits.length || memory.length) {
    const s = contentSlide("人设", str(S.persona.title) || "人设：观众记得住的几个点");
    const redH = redlines.length ? 0.9 : 0;
    const bottom = BOTTOM - redH - (redH ? 0.2 : 0);
    const lx = M, lw = 5.4, rx = M + lw + 0.7, rw = W - M - rx;
    if (memory.length) hairV(s, rx - 0.35, TOP - 0.04, bottom - TOP + 0.04);
    let y = TOP - 0.04;
    if (identity) {
      label(s, "身份", lx, y, lw);
      const size = fitSizeLabel(identity, lw, 1.1, [22, 20, 18, 16], "人设身份");
      s.addText(identity, text({ x: lx, y: y + 0.32, w: lw, h: blockHeight(identity, lw, size), fontSize: size, bold: true, color: C.ink }));
      y += 0.32 + blockHeight(identity, lw, size) + 0.36;
    }
    if (traits.length) {
      label(s, "性格", lx, y, lw);
      y += 0.32 + chips(s, traits, lx, y + 0.32, lw, { fill: C.tint, color: C.ink, fontSize: 14, h: 0.38 }) + 0.36;
    }
    if (style) {
      label(s, "说话方式", lx, y, lw);
      const size = fitSize(style, lw, bottom - y - 0.32, [15, 14, 13, 12], "说话方式");
      s.addText(style, text({ x: lx, y: y + 0.32, w: lw, h: blockHeight(style, lw, size), fontSize: size, color: C.text }));
    }
    if (memory.length) {
      label(s, "记忆点：每条内容至少出现两个", rx, TOP - 0.04, rw);
      const listTop = TOP + 0.34, room = (bottom - listTop) / memory.length;
      memory.forEach((t, i) => {
        const ry = listTop + i * room;
        if (i > 0) hair(s, ry, rx, rw);
        s.addText(String(i + 1).padStart(2, "0"), text({ x: rx, y: ry + 0.08, w: 0.5, h: 0.4, fontSize: 15, bold: true, color: C.accent }));
        s.addText(t, text({ x: rx + 0.6, y: ry + 0.08, w: rw - 0.6, h: room - 0.16, fontSize: fitSizeLabel(t, rw - 0.6, room - 0.16, [16, 15, 14, 13], `记忆点 ${i + 1}`), color: C.text, valign: "middle" }));
      });
    }
    if (redlines.length) redlineBox(s, redlines, BOTTOM - redH, redH);
  }
}

// 7 账号搭建
{
  const rows = listOf(S.accounts.rows).map((r) => { const o = sec(r); return [str(o.platform), str(o.name), str(o.bio), str(o.visual)]; });
  if (rows.length) {
    const s = contentSlide("账号搭建", str(S.accounts.title) || "三个平台的账号搭建");
    addTable(s, { x: M, y: TOP, colW: [1.3, 2.3, 6.0, 2.33], head: ["平台", "昵称", "简介", "头像与背景"], rows, maxH: BOTTOM - TOP, pad: 0.5, center: true, colorOf: (t, i, j) => (j <= 1 ? C.ink : C.text) });
  }
}

// 8 内容支柱
{
  const items = listOf(S.pillars.items).map((p) => (typeof p === "string" ? { name: p, share: 0 } : sec(p)));
  if (items.length) {
    const s = contentSlide("内容体系", str(S.pillars.title) || "内容支柱：讲哪几类，各占多少");
    const note = str(S.pillars.note);
    const top = TOP - 0.04, bottom = BOTTOM - (note ? 0.62 : 0);
    const rowH = Math.min(1.35, (bottom - top) / items.length);
    const startY = top + Math.max(0, (bottom - top - rowH * items.length) / 2);
    const sum = items.reduce((n, p) => n + (Number(p.share) || 0), 0);
    if (sum !== 100) warnings.push(`内容支柱的占比合计是 ${sum}，不是 100；如果是有意的，请在 pillars.note 里写明`);
    const maxShare = Math.max(1, ...items.map((p) => Number(p.share) || 0));
    // 三段的横向范围互不重叠：名称 M 到 3.0，条形与占比 3.3 到 7.8，说明文字从 8.05 起
    const trackX = 3.3, trackW = 3.5, shareX = trackX + trackW + 0.15, tx = 8.05, tw = W - M - tx;
    items.forEach((p, i) => {
      const y = startY + i * rowH;
      if (i > 0) hair(s, y);
      const name = str(p.name);
      s.addText(name, text({ x: M, y, w: 2.45, h: rowH, fontSize: fitSize(name, 2.45, rowH - 0.2, [18, 17, 16, 15], `支柱「${name}」`), bold: true, color: C.ink, valign: "middle" }));
      const barY = y + rowH / 2 - 0.18, share = Number(p.share) || 0;
      box(s, trackX, barY, trackW, 0.36, C.tint);
      box(s, trackX, barY, Math.max(0.12, (trackW * share) / maxShare), 0.36, i === 0 ? C.accent : C.ink);
      const shareText = share ? `${share}%` : "未设占比";
      s.addText(shareText, text({ x: shareX, y: barY - 0.04, w: tx - 0.25 - shareX, h: 0.44, fontSize: fitSize(shareText, tx - 0.25 - shareX, 0.44, [17, 15, 13], `支柱「${name}」的占比`), bold: true, color: i === 0 ? C.accent : C.ink, valign: "middle" }));
      const purpose = str(p.purpose), sample = str(p.sample);
      let ty = y + 0.18;
      if (purpose) {
        const size = fitSizeLabel(purpose, tw, rowH - 0.3 - (sample ? 0.34 : 0), [15, 14, 13, 12], `支柱「${name}」的说明`);
        s.addText(purpose, text({ x: tx, y: ty, w: tw, h: blockHeight(purpose, tw, size), fontSize: size, color: C.text }));
        ty += blockHeight(purpose, tw, size) + 0.04;
      }
      if (sample) {
        const line = `例：${sample}`;
        s.addText(line, text({ x: tx, y: ty, w: tw, h: 0.3, fontSize: fitSize(line, tw, 0.3, [12], `支柱「${name}」的代表选题`), color: C.muted }));
      }
    });
    if (note) s.addText(note, text({ x: M, y: BOTTOM - 0.5, w: CW, h: 0.4, fontSize: fitSize(note, CW, 0.4, [12], "支柱说明"), color: C.muted, valign: "middle" }));
  }
}

// 9 三十天内容日历
{
  const rows = listOf(S.calendar.rows).map((r) => { const o = sec(r); return [str(o.week), str(o.douyin), str(o.xhs), str(o.channels)]; });
  if (rows.length) {
    const s = contentSlide("内容体系", str(S.calendar.title) || "三十天内容日历");
    addTable(s, { x: M, y: TOP, colW: [1.6, 3.44, 3.44, 3.45], head: ["周次", "抖音", "小红书", "视频号"], rows, maxH: BOTTOM - TOP, pad: 0.4, colorOf: (t, i, j) => (j === 0 ? C.ink : C.text) });
  }
}

// 10 首发内容
{
  const list = listOf(S.launch.items);
  const rows = list.slice(0, 6).map((it, i) => { const o = sec(it); return [String(i + 1), str(o.title), str(o.platform), str(o.hook)]; });
  if (list.length > 6) warnings.push(`首发内容有 ${list.length} 条，只取了前 6 条`);
  if (rows.length) {
    const s = contentSlide("内容生产", str(S.launch.title) || "首发内容");
    addTable(s, { x: M, y: TOP, colW: [0.5, 4.1, 1.9, 5.43], head: ["#", "标题", "平台", "开头怎么说"], rows, maxH: BOTTOM - TOP, pad: 0.5, center: true, align: ["center", "left", "left", "left"], colorOf: (t, i, j) => (j === 1 ? C.ink : j === 3 ? C.accent : C.text) });
  }
}

// 11 分发与冷启动
{
  const cadence = str(S.distribution.cadence);
  const groups = listOf(S.distribution.items).map((it) => (typeof it === "string" ? { stage: it } : sec(it))).slice(0, 4);
  if (cadence || groups.length) {
    const s = contentSlide("分发运营", str(S.distribution.title) || "分发与冷启动：前三十天");
    let top = TOP - 0.04;
    if (cadence) {
      band(s, top, 0.86);
      s.addText("发布节奏", text({ x: M, y: top, w: 1.3, h: 0.86, fontSize: 15, bold: true, color: C.ink, valign: "middle" }));
      s.addText(cadence, text({ x: M + 1.4, y: top, w: CW - 1.4, h: 0.86, fontSize: fitSize(cadence, CW - 1.4, 0.76, [15, 14, 13, 12], "发布节奏"), color: C.text, valign: "middle" }));
      top += 1.16;
    }
    const note = str(S.distribution.note);
    if (note) s.addText(note, text({ x: M, y: BOTTOM - 0.46, w: CW, h: 0.36, fontSize: fitSize(note, CW, 0.36, [12], "分发说明"), color: C.muted, valign: "middle" }));
    groupRows(s, groups, { x: M, y: top, w: CW, h: BOTTOM - top - (note ? 0.56 : 0), labelW: 2.5, where: "分发运营" });
  }
}

// 12 变现设计
{
  const tiers = listOf(S.monetization.tiers).map((t) => (typeof t === "string" ? { product: t } : sec(t))).slice(0, 3);
  const path = listOf(S.monetization.path).map(str).filter(Boolean);
  if (tiers.length) {
    const s = contentSlide("变现设计", str(S.monetization.title) || "变现设计：先有信任，再变现");
    const note = str(S.monetization.note);
    const lw = 6.2, rx = M + lw + 0.9, rw = W - M - rx;
    const top = TOP - 0.04, bottom = BOTTOM - (note ? 0.62 : 0);
    const gap = 0.2, cardH = (bottom - top - gap * (tiers.length - 1)) / tiers.length;
    const fills = [C.tint, C.accentSoft, C.ink];
    const nameColors = [C.muted, C.accent, C.accent];
    const strong = [C.ink, C.ink, C.onDark];
    const soft = [C.muted, C.text, C.onDarkMuted];
    tiers.forEach((t, i) => {
      const x = M + i * 0.4, w = lw - i * 0.4, y = top + i * (cardH + gap);
      s.addShape(pres.shapes.RECTANGLE, { x, y, w, h: cardH, fill: { color: fills[i] }, line: { type: "none" } });
      const price = str(t.price), name = str(t.name), product = str(t.product), goal = str(t.goal);
      s.addText(price || "价格待定", text({ x: x + w - 2.1, y, w: 1.8, h: cardH, fontSize: fitSize(price || "价格待定", 1.8, cardH - 0.3, [18, 16, 14, 12], `「${name}」的价格`), bold: true, color: i === 0 ? C.ink : i === 1 ? C.accent : C.onDark, align: "right", valign: "middle" }));
      if (name) s.addText(name, text({ x: x + 0.3, y: y + 0.12, w: 2.2, h: 0.3, fontSize: 14, bold: true, color: nameColors[i] }));
      let cy = y + 0.46;
      if (product) {
        const ps = fitSize(product, w - 2.6, 0.5, [20, 18, 16], `「${name}」的产品名`);
        s.addText(product, text({ x: x + 0.3, y: cy, w: w - 2.6, h: blockHeight(product, w - 2.6, ps), fontSize: ps, bold: true, color: strong[i] }));
        cy += blockHeight(product, w - 2.6, ps) + 0.04;
      }
      if (goal) {
        const gs = fitSize(goal, w - 0.6, Math.max(0.3, y + cardH - cy - 0.1), [13, 12], `「${name}」的目标`);
        s.addText(goal, text({ x: x + 0.3, y: cy, w: w - 0.6, h: blockHeight(goal, w - 0.6, gs), fontSize: gs, color: soft[i] }));
      }
    });
    if (path.length) {
      hairV(s, rx - 0.45, top, bottom - top);
      label(s, "转化路径", rx, top, rw);
      const listTop = top + 0.42, room = (bottom - listTop) / path.length;
      path.forEach((step, i) => {
        const cy = listTop + i * room;
        if (i < path.length - 1) s.addShape(pres.shapes.LINE, { x: rx + 0.18, y: cy + 0.44, w: 0, h: room - 0.16, line: { color: C.line, width: 0.75 } });
        s.addShape(pres.shapes.OVAL, { x: rx, y: cy + 0.08, w: 0.36, h: 0.36, fill: { color: i === path.length - 1 ? C.accent : C.ink }, line: { type: "none" } });
        s.addText(String(i + 1), text({ x: rx, y: cy + 0.08, w: 0.36, h: 0.36, fontSize: 12, bold: true, color: C.bg, align: "center", valign: "middle" }));
        s.addText(step, text({ x: rx + 0.55, y: cy + 0.06, w: rw - 0.55, h: 0.4, fontSize: fitSize(step, rw - 0.55, 0.4, [16, 15, 14], `转化路径第 ${i + 1} 步`), color: C.text, valign: "middle" }));
      });
    }
    if (note) s.addText(note, text({ x: M, y: BOTTOM - 0.5, w: CW, h: 0.4, fontSize: fitSize(note, CW, 0.4, [12], "变现说明"), color: C.muted, valign: "middle" }));
  }
}

// 13 指标与目标
{
  const north = str(S.metrics.northStar);
  const rows = listOf(S.metrics.items).map((m) => { const o = sec(m); return [str(o.metric), str(o.target30), str(o.target90)]; });
  if (north || rows.length) {
    const s = contentSlide("数据复盘", str(S.metrics.title) || "指标与目标");
    let top = TOP - 0.04;
    if (north) {
      band(s, top, 0.9);
      s.addText("北极星指标", text({ x: M, y: top, w: 1.8, h: 0.9, fontSize: 15, bold: true, color: C.ink, valign: "middle" }));
      s.addText(north, text({ x: M + 1.9, y: top, w: CW - 1.9, h: 0.9, fontSize: fitSize(north, CW - 1.9, 0.8, [26, 24, 22, 20, 18], "北极星指标"), bold: true, color: C.accent, valign: "middle" }));
      top += 1.2;
    }
    const milestones = str(S.metrics.milestones);
    if (rows.length) addTable(s, { x: M, y: top, colW: [5.93, 3, 3], head: ["指标", "30 天目标", "90 天目标"], rows, maxH: BOTTOM - top - (milestones ? 0.95 : 0.4), pad: 0.3, colorOf: (t, i, j) => (j === 0 ? C.ink : C.text) });
    if (milestones) {
      const line = `里程碑　${milestones}`;
      s.addText(line, text({ x: M, y: BOTTOM - 0.78, w: CW, h: 0.42, fontSize: fitSize(line, CW, 0.42, [14, 13, 12], "里程碑"), color: C.text, valign: "middle" }));
    }
    s.addText("目标是设定值，不是预测", text({ x: M, y: BOTTOM - 0.3, w: CW, h: 0.24, fontSize: 12, color: C.muted }));
  }
}

// 14 九十天路线图
{
  const list = listOf(S.roadmap.items);
  const items = list.map((it) => (typeof it === "string" ? { label: it } : sec(it))).slice(0, 8);
  if (list.length > 8) warnings.push(`路线图有 ${list.length} 个节点，只取了前 8 个`);
  if (items.length >= 2) {
    const s = contentSlide("路线图", str(S.roadmap.title) || "九十天路线图");
    const colors = { start: C.accent, milestone: C.ink, check: C.teal, other: C.faint };
    let lx = M;
    for (const [kind, name] of [["start", "起点"], ["milestone", "里程碑"], ["check", "检查点"]]) {
      s.addShape(pres.shapes.OVAL, { x: lx, y: 1.76, w: 0.13, h: 0.13, fill: { color: colors[kind] }, line: { type: "none" } });
      s.addText(name, text({ x: lx + 0.2, y: 1.68, w: 1.3, h: 0.3, fontSize: 12, color: C.muted }));
      lx += 1.55;
    }
    const step = CW / items.length, axisY = 4.25;
    const sizes = items.length <= 4 ? [22, 20, 18, 16, 15, 14, 13, 12] : items.length <= 6 ? [18, 17, 16, 15, 14, 13, 12] : [16, 15, 14, 13, 12];
    hair(s, axisY);
    items.forEach((item, i) => {
      const color = colors[str(item.kind)] || colors.other;
      const cx = M + step * (i + 0.5);
      const above = i % 2 === 0;
      const boxH = above ? axisY - 0.5 - 2.08 : BOTTOM - axisY - 0.5;
      const by = above ? axisY - 0.5 - boxH : axisY + 0.5;
      const bw = step - 0.12, bx = cx - bw / 2;
      s.addShape(pres.shapes.LINE, { x: cx, y: above ? axisY - 0.42 : axisY + 0.1, w: 0, h: 0.32, line: { color: C.line, width: 0.75 } });
      s.addShape(pres.shapes.OVAL, { x: cx - 0.09, y: axisY - 0.09, w: 0.18, h: 0.18, fill: { color }, line: { type: "none" } });
      const date = str(item.date), name = str(item.label);
      const size = fitSizeLabel(name, bw, boxH - 0.36, sizes, `路线图节点「${date}」`);
      s.addText([{ text: date, options: { bold: true, fontSize: 14, color: C.ink, breakLine: true } }, { text: name, options: { fontSize: size, color: C.text } }], text({ x: bx, y: by, w: bw, h: boxH, valign: above ? "bottom" : "top" }));
    });
  }
}

// 15 风险与应对
{
  const rows = listOf(S.risks.items).map((r) => { const o = sec(r); return [str(o.risk), str(o.response)]; });
  if (rows.length) {
    const s = contentSlide("风险", str(S.risks.title) || "风险与应对");
    addTable(s, { x: M, y: TOP, colW: [4.33, 7.6], head: ["风险", "应对"], rows, maxH: BOTTOM - TOP, pad: 0.4, center: true, colorOf: (t, i, j) => (j === 0 ? C.ink : C.text) });
  }
}

// 16 下一步行动
{
  const groups = listOf(S.actions.items).map((it) => sec(it)).slice(0, 4);
  const redlines = listOf(S.actions.redlines).map((r) => String(r).trim()).filter(Boolean);
  if (groups.length) {
    const s = contentSlide("下一步", str(S.actions.title) || "下一步行动");
    const redH = redlines.length ? 1.0 : 0;
    groupRows(s, groups, { x: M, y: TOP - 0.04, w: CW, h: BOTTOM - (TOP - 0.04) - (redH ? redH + 0.2 : 0), labelW: 2.5, where: "下一步行动" });
    if (redlines.length) redlineBox(s, redlines, BOTTOM - redH, redH);
  }
}

// 17 待本人确认的假设（深色收尾页）
{
  const items = listOf(S.assumptions.items).map((t) => String(t).trim()).filter(Boolean);
  const sources = str(S.assumptions.sources);
  if (items.length || sources) {
    const s = contentSlide("假设与来源", str(S.assumptions.title) || "这份方案里哪些是代为设定的", true);
    const lw = 6.6, rx = M + lw + 0.8, rw = W - M - rx;
    label(s, "待本人确认的假设", M, TOP, lw, true);
    if (items.length) {
      const tw = lw - 0.5, boxH = BOTTOM - TOP - 0.34;
      const { size, total } = listSize(items, tw, boxH, [16, 15, 14, 13, 12], "待确认的假设");
      const gap = items.length > 1 ? Math.max(0.14, Math.min(0.4, (boxH - total) / (items.length - 1))) : 0;
      let cy = TOP + 0.34;
      items.forEach((t, i) => {
        s.addText(String(i + 1).padStart(2, "0"), text({ x: M, y: cy + 0.02, w: 0.45, h: 0.35, fontSize: 14, bold: true, color: C.accent }));
        s.addText(t, text({ x: M + 0.5, y: cy, w: tw, h: blockHeight(t, tw, size), fontSize: size, color: C.onDark }));
        cy += blockHeight(t, tw, size) + gap;
      });
    } else {
      s.addText("没有代为设定的内容。", text({ x: M, y: TOP + 0.34, w: lw, h: 0.4, fontSize: 16, color: C.onDark }));
    }
    if (sources) {
      if (items.length) hairV(s, rx - 0.4, TOP, BOTTOM - TOP, C.darkLine);
      label(s, "信息来源与局限", rx, TOP, rw, true);
      const boxH = BOTTOM - TOP - 0.34;
      s.addText(sources, text({ x: rx, y: TOP + 0.34, w: rw, h: boxH, fontSize: fitSize(sources, rw, boxH, [16, 15, 14, 13, 12], "信息来源与局限"), color: C.onDark, valign: "top" }));
    }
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

const output = resolve(args.output || `${dirname(resolve(args.spec))}/ip-plan.pptx`);
mkdirSync(dirname(output), { recursive: true });
await pres.writeFile({ fileName: output });
if (args.fontPatch) await patchEastAsianFont(output);

console.log(`已生成：${output}（${pages} 页）`);
for (const message of warnings) console.log(`提示：${message}`);
