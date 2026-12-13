#!/usr/bin/env node
// 冒烟测试：用命令行跑六个脚本，对照手算过的结果；再直接测颜色库。
// 零依赖，需要 Node.js 18 及以上。
//
//   node test/smoke.mjs
//
// 测试样本在系统临时目录里现做现删，不碰工作区。改过脚本后先跑它。

import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, copyFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  contrastRatio,
  deltaE2000,
  deltaE76,
  harmonies,
  nearestName,
  normalizeHex,
  parseHex,
  rgbToHsl,
  rgbToLab,
  hslToRgb,
  temperature,
  toneOf,
} from "../skills/style-image-expert/scripts/lib/color.mjs";
import { COLOR_NAMES, lookupColorName } from "../skills/style-image-expert/scripts/lib/color-names.mjs";
import { SEASONS, PALETTES } from "../skills/style-image-expert/scripts/lib/palette.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const skill = join(here, "..", "skills", "style-image-expert");
const scripts = join(skill, "scripts");
const refs = join(skill, "references");

let passed = 0;
const failures = [];
function test(name, fn) {
  try {
    fn();
    passed++;
    console.log(`ok    ${name}`);
  } catch (error) {
    failures.push(`${name}：${error.message}`);
    console.log(`FAIL  ${name}\n      ${String(error.message).split("\n").join("\n      ")}`);
  }
}
function run(script, args, cwd) {
  const r = spawnSync(process.execPath, [join(scripts, script), ...args], { encoding: "utf8", cwd });
  return { code: r.status, out: r.stdout, err: r.stderr };
}
function includes(text, needle) {
  if (!text.includes(needle)) throw new Error(`输出里找不到「${needle}」\n${text.slice(0, 400)}`);
}
function excludes(text, needle) {
  if (text.includes(needle)) throw new Error(`输出里不该出现「${needle}」`);
}
function codeIs(r, code) {
  if (r.code !== code) throw new Error(`退出码应是 ${code}，实际 ${r.code}\n${r.err}${r.out}`);
}
function eq(got, want, tol, label) {
  if (typeof want === "string") {
    if (got !== want) throw new Error(`${label || "值"} 应是 ${want}，实际 ${got}`);
    return;
  }
  if (!(Math.abs(got - want) <= tol)) throw new Error(`${label || "值"} 应是 ${want}，实际 ${got}`);
}

// ---------- 样本：临时目录 ----------
const tmp = mkdtempSync(join(tmpdir(), "style-image-smoke-"));
const examplePlan = join(refs, "style-plan.example.json");
const exampleWardrobe = join(refs, "wardrobe.example.json");
function tmpFile(name, content) {
  const p = join(tmp, name);
  mkdirSync(dirname(p), { recursive: true });
  if (content !== undefined) writeFileSync(p, content, "utf8");
  return p;
}
const jsonOf = (r) => {
  try {
    return JSON.parse(r.out);
  } catch (e) {
    throw new Error(`输出不是合法的 JSON：${e.message}\n${r.out.slice(0, 300)}`);
  }
};

// ---------- 颜色库 ----------

test("parseHex：#RGB、无井号、大小写", () => {
  eq(parseHex("#f00").r, 255, 0);
  eq(parseHex("aAbBcC").g, 187, 0);
  eq(parseHex("#1F3050").b, 80, 0);
  if (parseHex("#12345") !== null || parseHex("zzzzzz") !== null) throw new Error("无效的写法应返回 null");
  eq(normalizeHex(" abc "), "#AABBCC", 0);
});

test("rgbToLab：红绿蓝白的已知值", () => {
  const red = rgbToLab({ r: 255, g: 0, b: 0 });
  eq(red.L, 53.24, 0.02, "红 L");
  eq(red.a, 80.09, 0.02, "红 a");
  eq(red.b, 67.2, 0.02, "红 b");
  const green = rgbToLab({ r: 0, g: 255, b: 0 });
  eq(green.L, 87.73, 0.02);
  eq(green.a, -86.18, 0.02);
  const blue = rgbToLab({ r: 0, g: 0, b: 255 });
  eq(blue.b, -107.86, 0.02);
  const white = rgbToLab({ r: 255, g: 255, b: 255 });
  eq(white.L, 100, 0.001);
  eq(white.a, 0, 0.001);
});

// Sharma、Wu、Dalal 2005 年的 34 对测试色对：[L1, a1, b1, L2, a2, b2, ΔE00]
const CIEDE = [
  [50, 2.6772, -79.7751, 50, 0, -82.7485, 2.0425], [50, 3.1571, -77.2803, 50, 0, -82.7485, 2.8615],
  [50, 2.8361, -74.02, 50, 0, -82.7485, 3.4412], [50, -1.3802, -84.2814, 50, 0, -82.7485, 1],
  [50, -1.1848, -84.8006, 50, 0, -82.7485, 1], [50, -0.9009, -85.5211, 50, 0, -82.7485, 1],
  [50, 0, 0, 50, -1, 2, 2.3669], [50, -1, 2, 50, 0, 0, 2.3669],
  [50, 2.49, -0.001, 50, -2.49, 0.0009, 7.1792], [50, 2.49, -0.001, 50, -2.49, 0.001, 7.1792],
  [50, 2.49, -0.001, 50, -2.49, 0.0011, 7.2195], [50, 2.49, -0.001, 50, -2.49, 0.0012, 7.2195],
  [50, -0.001, 2.49, 50, 0.0009, -2.49, 4.8045], [50, -0.001, 2.49, 50, 0.001, -2.49, 4.8045],
  [50, -0.001, 2.49, 50, 0.0011, -2.49, 4.7461], [50, 2.5, 0, 50, 0, -2.5, 4.3065],
  [50, 2.5, 0, 73, 25, -18, 27.1492], [50, 2.5, 0, 61, -5, 29, 22.8977],
  [50, 2.5, 0, 56, -27, -3, 31.903], [50, 2.5, 0, 58, 24, 15, 19.4535],
  [50, 2.5, 0, 50, 3.1736, 0.5854, 1], [50, 2.5, 0, 50, 3.2972, 0, 1],
  [50, 2.5, 0, 50, 1.8634, 0.5757, 1], [50, 2.5, 0, 50, 3.2592, 0.335, 1],
  [60.2574, -34.0099, 36.2677, 60.4626, -34.1751, 39.4387, 1.2644],
  [63.0109, -31.0961, -5.8663, 62.8187, -29.7946, -4.0864, 1.263],
  [61.2901, 3.7196, -5.3901, 61.4292, 2.248, -4.962, 1.8731],
  [35.0831, -44.1164, 3.7933, 35.0232, -40.0716, 1.5901, 1.8645],
  [22.7233, 20.0904, -46.694, 23.0331, 14.973, -42.5619, 2.0373],
  [36.4612, 47.858, 18.3852, 36.2715, 50.5065, 21.2231, 1.4146],
  [90.8027, -2.0831, 1.441, 91.1528, -1.6435, 0.0447, 1.4441],
  [90.9257, -0.5406, -0.9208, 88.6381, -0.8985, -0.7239, 1.5381],
  [6.7747, -0.2908, -2.4247, 5.8714, -0.0985, -2.2286, 0.6377],
  [2.0776, 0.0795, -1.135, 0.9033, -0.0636, -0.5514, 0.9082],
];

test("deltaE2000：34 对测试色对全部吻合到 0.0001", () => {
  CIEDE.forEach((p, i) => {
    const got = deltaE2000({ L: p[0], a: p[1], b: p[2] }, { L: p[3], a: p[4], b: p[5] });
    eq(got, p[6], 0.0001, `第 ${i + 1} 对`);
  });
});

test("deltaE2000：同一个颜色是 0，换顺序不变", () => {
  const a = rgbToLab(parseHex("#7F9DBB"));
  const b = rgbToLab(parseHex("#5C7A99"));
  eq(deltaE2000(a, a), 0, 1e-9);
  eq(deltaE2000(a, b), deltaE2000(b, a), 1e-9);
});

test("deltaE76、亮度对比比", () => {
  eq(deltaE76({ L: 0, a: 0, b: 0 }, { L: 100, a: 0, b: 0 }), 100, 1e-9);
  eq(contrastRatio(parseHex("#FFFFFF"), parseHex("#000000")), 21, 0.001);
  eq(contrastRatio(parseHex("#777777"), parseHex("#777777")), 1, 1e-9);
});

test("HSL 和 RGB 来回换算", () => {
  eq(rgbToHsl({ r: 255, g: 0, b: 0 }).h, 0, 1e-9);
  eq(rgbToHsl({ r: 255, g: 0, b: 0 }).s, 1, 1e-9);
  eq(rgbToHsl({ r: 255, g: 0, b: 0 }).l, 0.5, 1e-9);
  eq(rgbToHsl(parseHex("#1F3050")).h, 219.1, 0.5, "藏青的色相");
  for (const hex of ["#1F3050", "#C19A5B", "#B23A64", "#F4F6F8"]) {
    const back = hslToRgb(...Object.values(rgbToHsl(parseHex(hex))));
    const want = parseHex(hex);
    if (Math.abs(back.r - want.r) > 1 || Math.abs(back.g - want.g) > 1 || Math.abs(back.b - want.b) > 1) throw new Error(`${hex} 换算回来变成了 ${JSON.stringify(back)}`);
  }
});

test("temperature：驼色暖、藏青冷、黑中性、桃粉偏暖、正红看红蓝底", () => {
  eq(temperature("#C19A5B") === "暖", true, 0);
  eq(temperature("#1F3050") === "冷", true, 0);
  eq(temperature("#000000") === "中性", true, 0);
  eq(temperature("#E8A3A0") === "偏暖", true, 0);
  eq(temperature("#C8102E") === "冷暖看红蓝底", true, 0);
  eq(temperature("#D81B8C") === "冷", true, 0);
  // 色相 65 度的黄绿还在暖的范围里
  if (!(rgbToHsl(parseHex("#C4D03C")).h >= 60 && rgbToHsl(parseHex("#C4D03C")).h < 70)) throw new Error("样本的色相应在 60 到 70 之间");
  eq(temperature("#C4D03C") === "暖", true, 0, "黄绿");
  // 色相 75 度的草绿是中性偏暖
  eq(temperature("#9ACD32") === "中性偏暖", true, 0, "黄绿偏绿");
});

test("toneOf：明度档和清浊档", () => {
  const white = toneOf("#FFFFFF");
  eq(white.value === "浅" && white.clarity === "—", true, 0, "纯白");
  const berry = toneOf("#B23A64");
  eq(berry.value === "中", true, 0, "覆盆子红");
  const soft = toneOf("#A9748A");
  eq(soft.clarity === "浊", true, 0, "豆沙色");
  eq(toneOf("#000000").value, "深", 0);
});

test("harmonies：互补色的色相差 180 度，邻近色在 30 度内", () => {
  const h = harmonies("#C8102E");
  const base = rgbToHsl(parseHex("#C8102E")).h;
  const comp = rgbToHsl(parseHex(h.complementary[2])).h;
  const d = Math.abs(comp - base);
  eq(Math.min(d, 360 - d), 180, 3, "互补色的色相差");
  for (const c of h.analogous) {
    const dd = Math.abs(rgbToHsl(parseHex(c)).h - base);
    if (!(Math.min(dd, 360 - dd) <= 30.5)) throw new Error(`邻近色 ${c} 离基准超过了 30 度`);
  }
  if (h.analogous[2] !== "#C8102E") throw new Error("邻近色的中间应是基准色本身");
});

test("色名表：别名、包含、认不出", () => {
  eq(lookupColorName("黑色"), "#000000", 0);
  eq(lookupColorName("藏蓝色"), "#1F3050", 0);
  eq(lookupColorName("白色"), "#FFFFFF", 0);
  eq(lookupColorName("雾霾蓝大衣"), "#7F9DBB", 0);
  eq(lookupColorName("驼色"), "#C19A5B", 0);
  if (lookupColorName("芥末蓝") !== null) throw new Error("芥末蓝不该有");
  if (lookupColorName("磨黑色") !== null) throw new Error("磨黑色不该有：单字的「黑」不该拿来包含匹配");
  const names = COLOR_NAMES.map((c) => c[1]);
  if (new Set(names).size !== names.length) throw new Error("色名表里有重名");
  eq(nearestName("#1F3A5F", COLOR_NAMES).name, "藏青", 0);
  eq(nearestName("#C8102E", COLOR_NAMES).d, 0, 0.001);
});

test("十二季型的色盘：十二个、每个十六个色、色调自洽", () => {
  eq(SEASONS.length, 12, 0);
  const mean = (id, pick) => PALETTES[id].reduce((s, [, hex]) => s + pick(toneOf(hex)), 0) / PALETTES[id].length;
  for (const s of SEASONS) eq(PALETTES[s.id].length, 16, 0, s.name);
  for (const s of SEASONS.filter((x) => x.main === "浅")) {
    if (!(mean(s.id, (t) => t.L) >= 70)) throw new Error(`${s.name} 的平均明度不到 70`);
  }
  for (const s of SEASONS.filter((x) => x.main === "深")) {
    const dark = PALETTES[s.id].filter(([, hex]) => toneOf(hex).L < 42).length;
    if (!(dark >= 8)) throw new Error(`${s.name} 的深色不到一半`);
  }
  const midC = (id) => PALETTES[id].map(([, hex]) => toneOf(hex)).filter((t) => t.L >= 42 && t.L < 75).reduce((s, t) => s + t.C, 0) / PALETTES[id].filter(([, hex]) => {
    const t = toneOf(hex);
    return t.L >= 42 && t.L < 75;
  }).length;
  // 主特征是亮或冷的，中间明度颜色的平均彩度要高过同一家族里偏柔的那个
  for (const [vivid, muted] of [["bright-spring", "warm-spring"], ["bright-winter", "cool-winter"], ["cool-summer", "soft-summer"], ["warm-autumn", "soft-autumn"]]) {
    if (!(midC(vivid) > midC(muted))) throw new Error(`${vivid} 的平均彩度没有高过 ${muted}`);
  }
});

// ---------- color-tools ----------

test("color-tools info：色号、色名、季型", () => {
  const r = run("color-tools.mjs", ["info", "#22304A"]);
  codeIs(r, 0);
  includes(r.out, "#22304A");
  includes(r.out, "藏青");
  includes(r.out, "深冬型");
  const r2 = run("color-tools.mjs", ["info", "驼色"]);
  codeIs(r2, 0);
  includes(r2.out, "#C19A5B");
  includes(r2.out, "暖");
  includes(r2.out, "暖秋型");
});

test("color-tools info：认不出的颜色报错", () => {
  const r = run("color-tools.mjs", ["info", "芥末蓝"]);
  codeIs(r, 1);
  includes(r.err, "认不出");
});

test("color-tools outfit：中性色和季型对照", () => {
  const r = run("color-tools.mjs", ["outfit", "#C19A5B", "#FFFFFF", "#1F3050", "#000000", "--names", "大衣,内搭,裤子,鞋", "--season", "冷冬型"]);
  codeIs(r, 0);
  includes(r.out, "有彩色 0 种，中性色 4 块");
  includes(r.out, "大衣");
  includes(r.out, "不在色盘内");
  includes(r.out, "纯白 #FFFFFF 在色盘内");
});

test("color-tools outfit：有彩色超过三种、贴脸对比强、连成一块", () => {
  const four = run("color-tools.mjs", ["outfit", "#B23A64", "#7F9DBB", "#C9A227", "#9ACD32"]);
  codeIs(four, 0);
  includes(four.out, "有彩色 4 种");
  includes(four.out, "超过三种");
  const strong = run("color-tools.mjs", ["outfit", "#FFFFFF", "#000000"]);
  includes(strong.out, "对比很强");
  const flat = run("color-tools.mjs", ["outfit", "#333333", "#3A3A3A"]);
  includes(flat.out, "连成一块");
  includes(flat.out, "挤在一起");
  // 明度差 12 到 20 之间：不算挤在一起
  const mid = run("color-tools.mjs", ["outfit", "#808080", "#A9A9A9", "--json"]);
  const range = jsonOf(mid).range;
  if (!(range >= 12 && range < 20)) throw new Error(`样本的明度跨度应 in 12 到 20，实际 ${range}`);
  excludes(mid.out, "挤在一起");
  // 明度差 8 到 20 之间，也不算连成一块
  excludes(mid.out, "连成一块");
});

test("color-tools：参数可以写成 --名字=值", () => {
  const r = run("color-tools.mjs", ["outfit", "#C19A5B", "#FFFFFF", "--names=大衣,内搭"]);
  codeIs(r, 0);
  includes(r.out, "大衣");
  includes(r.out, "内搭");
});

test("color-tools outfit：--json 是合法的 JSON", () => {
  const r = run("color-tools.mjs", ["outfit", "#C19A5B", "#FFFFFF", "--json"]);
  codeIs(r, 0);
  const j = jsonOf(r);
  eq(j.items.length, 2, 0);
  eq(j.chromatic, 0, 0);
  excludes(r.out, "这一身的颜色");
});

test("color-tools outfit：名字数不对、颜色太多、只给一块", () => {
  codeIs(run("color-tools.mjs", ["outfit", "驼色", "纯白", "--names", "大衣"]), 1);
  codeIs(run("color-tools.mjs", ["outfit", "#111111", "#222222", "#333333", "#444444", "#555555", "#666666", "#777777"]), 1);
  const one = run("color-tools.mjs", ["outfit", "#C8102E"]);
  codeIs(one, 0);
  includes(one.out, "只给了一块颜色");
});

test("color-tools contrast：高、中、低、缺参数，分界在 45 和 30", () => {
  const skin = rgbToLab(parseHex("#E8C4A8")).L;
  const cases = [
    ["#1B1B1B", "高", 60, Infinity],
    ["#5C4033", "高", 45, 60],
    ["#7A5C44", "中", 30, 45],
    ["#C8A273", "低", -1, 30],
  ];
  for (const [hair, level, lo, hi] of cases) {
    const d = Math.abs(rgbToLab(parseHex(hair)).L - skin);
    if (!(d >= lo && d < hi)) throw new Error(`样本 ${hair} 的明度差 ${d.toFixed(1)} 不在 ${lo} 到 ${hi} 之间`);
    const r = run("color-tools.mjs", ["contrast", "--hair", hair, "--skin", "#E8C4A8"]);
    codeIs(r, 0);
    includes(r.out, `个人对比度：${level}`);
    if (level !== "高") excludes(r.out, "个人对比度：高");
  }
  const high = run("color-tools.mjs", ["contrast", "--hair", "#1B1B1B", "--skin", "#E8C4A8"]);
  includes(high.out, "71.8");
  codeIs(run("color-tools.mjs", ["contrast", "--hair", "#1B1B1B"]), 1);
});

test("color-tools harmony 和 palette", () => {
  const h = run("color-tools.mjs", ["harmony", "#2E5C7A"]);
  codeIs(h, 0);
  includes(h.out, "互补");
  includes(h.out, "分裂互补");
  const one = run("color-tools.mjs", ["palette", "浅春"]);
  codeIs(one, 0);
  includes(one.out, "浅春型");
  includes(one.out, "#F7C6A9");
  const all = run("color-tools.mjs", ["palette"]);
  eq((all.out.match(/型 [A-Z][a-z]+ [A-Z][a-z]+ —/g) || []).length, 12, 0, "季型的个数");
  codeIs(run("color-tools.mjs", ["palette", "不存在型"]), 1);
});

// ---------- body-metrics ----------

test("body-metrics：梨形，头身比、上下身比、腰位", () => {
  const r = run("body-metrics.mjs", ["--height", "162", "--bust", "86", "--waist", "68", "--hip", "93", "--head", "22.5", "--waist-height", "99", "--sit-height", "86.5"]);
  codeIs(r, 0);
  includes(r.out, "→ 下重");
  includes(r.out, "→ 中等");
  includes(r.out, "俗称：梨形");
  includes(r.out, "头身比 7.2");
  includes(r.out, "下身和上身的比 0.87");
  includes(r.out, "腰位指数 0.611");
  excludes(r.out, "苹果型");
  excludes(r.out, "BMI");
});

test("body-metrics：腰线明显是沙漏，差一厘米是柔沙漏", () => {
  const hour = run("body-metrics.mjs", ["--height", "160", "--bust", "88", "--waist", "64", "--hip", "88"]);
  includes(hour.out, "俗称：沙漏型");
  includes(hour.out, "→ 明显");
  const soft = run("body-metrics.mjs", ["--height", "160", "--bust", "88", "--waist", "66", "--hip", "88"]);
  includes(soft.out, "俗称：柔沙漏型");
});

test("body-metrics：苹果型不再给上下平衡的建议", () => {
  const r = run("body-metrics.mjs", ["--height", "165", "--bust", "92", "--waist", "104", "--hip", "100", "--belly", "108"]);
  includes(r.out, "俗称：苹果型");
  excludes(r.out, "量感偏下");
  includes(r.out, "腰腹是全身最宽处");
});

test("body-metrics：男士不套沙漏的说法，倒三角", () => {
  const male = run("body-metrics.mjs", ["--height", "170", "--bust", "96", "--waist", "82", "--hip", "96", "--sex", "m"]);
  includes(male.out, "上下均衡");
  excludes(male.out, "沙漏");
  const inv = run("body-metrics.mjs", ["--height", "168", "--bust", "94", "--waist", "78", "--hip", "88"]);
  includes(inv.out, "→ 上重");
  includes(inv.out, "俗称：倒三角型");
});

test("body-metrics：健康指标要加 --health，中国的界值和 WHO 的不同", () => {
  const r = run("body-metrics.mjs", ["--height", "170", "--weight", "70", "--sex", "m", "--health"]);
  codeIs(r, 0);
  includes(r.out, "BMI 24.2");
  includes(r.out, "中国标准：超重");
  includes(r.out, "WHO：正常");
  excludes(r.out, "undefined");
  // 过了界值的要说「达到」
  const over = run("body-metrics.mjs", ["--height", "175", "--waist", "92", "--hip", "100", "--sex", "m", "--health"]);
  codeIs(over, 0);
  includes(over.out, "达到中国中心性肥胖的界值");
  includes(over.out, "达到 WHO 腹型肥胖的界值");
  const under = run("body-metrics.mjs", ["--height", "175", "--waist", "82", "--hip", "100", "--sex", "m", "--health"]);
  includes(under.out, "没到中国中心性肥胖的界值");
  includes(under.out, "没到 WHO 腹型肥胖的界值");
});

test("body-metrics：可疑的测量会提示，什么都不给报错", () => {
  const w = run("body-metrics.mjs", ["--height", "160", "--bust", "88", "--waist", "100", "--hip", "90"]);
  includes(w.out, "腰围比胸围大");
  includes(w.out, "臀围比腰围小");
  const h = run("body-metrics.mjs", ["--height", "130", "--head", "24"]);
  includes(h.out, "不太可能");
  codeIs(run("body-metrics.mjs", []), 1);
  codeIs(run("body-metrics.mjs", ["--height", "162", "--health", "--sex", "x"]), 1);
});

test("body-metrics：--json", () => {
  const r = run("body-metrics.mjs", ["--height", "162", "--bust", "86", "--waist", "68", "--hip", "93", "--json"]);
  codeIs(r, 0);
  const j = jsonOf(r);
  eq(j.shape.u, -7, 1e-9);
  eq(j.shape.w, 18, 1e-9);
  eq(j.shape.balance, "下重", 0);
  eq(j.shape.name, "梨形", 0);
});

// ---------- face-metrics ----------

const FACE = ["--cheek", "420,300,620,302", "--jaw", "450,470,590,468", "--forehead", "440,150,600,152", "--length", "510,120,520,440"];

test("face-metrics：脸长宽比、下颌、额头", () => {
  const r = run("face-metrics.mjs", FACE);
  codeIs(r, 0);
  includes(r.out, "脸长宽比 1.6");
  includes(r.out, "→ 中等");
  includes(r.out, "下颌宽 ÷ 颧宽 0.7 → 收窄");
  includes(r.out, "额宽 ÷ 颧宽 0.8 → 窄");
  includes(r.out, "额头偏窄");
  includes(r.out, "不是脸型结论");
});

test("face-metrics：偏长和方下颌", () => {
  const r = run("face-metrics.mjs", ["--cheek", "420,300,620,300", "--jaw", "422,470,618,470", "--forehead", "418,150,622,150", "--length", "510,110,510,450"]);
  codeIs(r, 0);
  includes(r.out, "脸长宽比 1.7 → 偏长");
  includes(r.out, "下颌宽 ÷ 颧宽 0.98 → 方");
  includes(r.out, "额头偏宽");
});

test("face-metrics：眉心估算是 1.5 倍", () => {
  const r = run("face-metrics.mjs", ["--cheek", "420,300,620,300", "--length", "510,200,510,415", "--top", "brow"]);
  codeIs(r, 0);
  includes(r.out, "脸长 322.5（估算");
  includes(r.out, "脸长宽比 1.61 → 中等");
});

test("face-metrics：点不在一条水平线上、缺参数", () => {
  const r = run("face-metrics.mjs", ["--cheek", "420,300,620,340", "--length", "510,120,520,440"]);
  includes(r.out, "不在同一条水平线上");
  codeIs(run("face-metrics.mjs", ["--cheek", "420,300,620,302"]), 1);
  codeIs(run("face-metrics.mjs", ["--cheek", "420,300,620", "--length", "510,120,520,440"]), 1);
});

test("face-metrics：--json", () => {
  const r = run("face-metrics.mjs", [...FACE, "--json"]);
  const j = jsonOf(r);
  eq(j.lenRatio, 1.6, 0.01);
  eq(j.jawRatio, 0.7, 0.01);
  eq(j.lenBand, "中等", 0);
});

// ---------- size-fit ----------

const TOP_CHART = "S:92,66,94;M:96,70,98;L:100,74,102";

test("size-fit pick：小一码会紧时选大码再改", () => {
  const r = run("size-fit.mjs", ["pick", "--type", "top", "--chart", TOP_CHART, "--bust", "86", "--waist", "68", "--hip", "93"]);
  codeIs(r, 0);
  includes(r.out, "推荐 L");
  includes(r.out, "小一码（M）会在腰围、臀围紧");
  includes(r.out, "把胸围改小");
});

test("size-fit pick：最大码也紧、两块数、弹性面料、净体范围", () => {
  const tight = run("size-fit.mjs", ["pick", "--type", "bottom", "--chart", "27:66,90;28:68,92;29:70,94", "--waist", "71", "--hip", "94", "--belly", "79"]);
  includes(tight.out, "没有更大的码了");
  includes(tight.out, "按 79 选");
  const stretch = run("size-fit.mjs", ["pick", "--type", "top", "--chart", "S:84;M:88;L:92", "--bust", "88", "--stretch"]);
  codeIs(stretch, 0);
  includes(stretch.out, "推荐 L");
  includes(stretch.out, "胸围 1 到 7");
  const body = run("size-fit.mjs", ["pick", "--type", "top", "--chart", "S:82-86;M:86-90;L:90-94", "--bust", "89", "--chart-type", "body"]);
  includes(body.out, "推荐 M");
  const fields = run("size-fit.mjs", ["pick", "--type", "top", "--chart", "S:92,66;M:96,70", "--bust", "86", "--waist", "68", "--fields", "bust,waist"]);
  includes(fields.out, "推荐 M");
  const mixed = run("size-fit.mjs", ["pick", "--type", "skirt", "--chart", "S:64,90;M:68,94;L:72,98;XL:76,102", "--waist", "64", "--hip", "95"]);
  includes(mixed.out, "推荐 L");
  includes(mixed.out, "按紧的部位选大一码（XL）");
  const noBigger = run("size-fit.mjs", ["pick", "--type", "skirt", "--chart", "S:64,90;M:68,94;L:72,98", "--waist", "64", "--hip", "95"]);
  includes(noBigger.out, "上面没有更大的码");
});

test("size-fit pick：尺码表写错时的报错", () => {
  codeIs(run("size-fit.mjs", ["pick", "--type", "top", "--bust", "86"]), 1);
  includes(run("size-fit.mjs", ["pick", "--type", "top", "--chart", "S:92,66", "--bust", "86"]).err, "--fields");
  includes(run("size-fit.mjs", ["pick", "--type", "top", "--chart", "S:92", "--bust", "abc"]).err, "数字");
  includes(run("size-fit.mjs", ["pick", "--type", "top", "--chart", "S:92", "--bust", "88", "--fields", "bust,length"]).err, "--fields 只支持");
  includes(run("size-fit.mjs", ["pick", "--type", "cap", "--chart", "S:92", "--bust", "88"]).err, "--type 写");
});

test("size-fit pick：--chart-file 和 --json", () => {
  const file = tmpFile("sizes.json", JSON.stringify([{ size: "S", bust: 92, waist: 66, hip: 94 }, { size: "M", bust: 96, waist: 70, hip: 98 }]));
  const r = run("size-fit.mjs", ["pick", "--type", "top", "--chart-file", file, "--bust", "90", "--json"]);
  codeIs(r, 0);
  const j = jsonOf(r);
  eq(j.best, "M", 0);
  eq(j.rows[1].detail.bust.ease, 6, 1e-9);
  codeIs(run("size-fit.mjs", ["pick", "--chart-file", tmpFile("nope.json", "not json"), "--bust", "90"]), 1);
  codeIs(run("size-fit.mjs", ["pick", "--chart-file", join(tmp, "missing.json"), "--bust", "90"]), 1);
});

test("size-fit tag：号型、体型代号、腰围的差", () => {
  const same = run("size-fit.mjs", ["tag", "160/84A", "--bust", "88", "--waist", "70", "--height", "162", "--sex", "f"]);
  codeIs(same, 0);
  includes(same.out, "号 160 是身高，型 84 是净胸围");
  includes(same.out, "属于 A 体型");
  includes(same.out, "和这件的代号一致");
  const y = run("size-fit.mjs", ["tag", "165/88A", "--bust", "92", "--waist", "72", "--sex", "f"]);
  includes(y.out, "属于 Y 体型");
  const loose = run("size-fit.mjs", ["tag", "165/88A", "--bust", "92", "--waist", "64", "--sex", "f"]);
  includes(loose.out, "会松");
  const pants = run("size-fit.mjs", ["tag", "175/84A", "--bust", "104", "--waist", "86", "--height", "176", "--sex", "m", "--type", "bottom"]);
  includes(pants.out, "紧 2 厘米");
});

test("size-fit tag 和 ease-table 的报错与输出", () => {
  codeIs(run("size-fit.mjs", ["tag", "160/84A", "--bust", "88"]), 1);
  includes(run("size-fit.mjs", ["tag", "16084A", "--bust", "88", "--waist", "70", "--sex", "f"]).err, "号型要写成");
  const e = run("size-fit.mjs", ["ease-table"]);
  codeIs(e, 0);
  includes(e.out, "胸围 4 到 10（主尺寸）");
  includes(e.out, "腰围 0.5 到 2.5");
});

// ---------- capsule-plan ----------

test("capsule-plan audit：件数、孤儿、缺口、成本每次穿着", () => {
  const r = run("capsule-plan.mjs", ["audit", exampleWardrobe]);
  codeIs(r, 0);
  includes(r.out, "共 16 件");
  includes(r.out, "白色帆布鞋：只搭得上 1 件");
  includes(r.out, "夏季凑不出一身：缺上装");
  includes(r.out, "酒红真丝连衣裙");
  includes(r.out, "300 元一次");
  includes(r.out, "74.9 元一次");
  excludes(r.out, "undefined");
});

test("capsule-plan audit：--json", () => {
  const j = jsonOf(run("capsule-plan.mjs", ["audit", exampleWardrobe, "--json"]));
  eq(j.total, 16, 0);
  eq(j.orphans.map((o) => o.id).join(","), "s2", 0);
  eq(j.gaps.length, 1, 0);
  eq(j.rows.find((x) => x.id === "t1").partners, 5, 0);
  if (!(j.combos >= 30)) throw new Error(`能搭出的穿法应有几十身，实际 ${j.combos}`);
});

test("capsule-plan plan：五天、某天要正式度 4、隔两天再穿", () => {
  const j = jsonOf(run("capsule-plan.mjs", ["plan", exampleWardrobe, "--days", "5", "--needs", "3:4,5:2", "--json"]));
  eq(j.plan.length, 5, 0);
  eq(j.plan[2].need, 4, 0);
  eq(j.plan[2].formality, 4, 0);
  eq(j.plan[4].formality, 2, 0);
  // 同一件没隔够两天的，必须有提示
  const last = {};
  for (const day of j.plan) {
    if (!day.pieces) continue;
    for (const p of day.pieces) {
      if (last[p.id] !== undefined && day.day - last[p.id] <= j.gap) {
        if (!j.flags.some((f) => f.includes(`第 ${day.day} 天`) && f.includes("隔"))) throw new Error(`第 ${day.day} 天 ${p.name} 没隔够，却没有提示`);
      }
      last[p.id] = day.day;
    }
  }
  if (j.plan.some((d) => d.pieces && (d.pieces.length < 2 || !d.pieces.some((p) => p.cat === "shoe")))) throw new Error("每一身至少要有下装或连体加一双鞋");
  if (new Set(j.plan.filter((d) => d.pieces).map((d) => d.pieces.map((p) => p.id).join("+"))).size !== j.plan.filter((d) => d.pieces).length) throw new Error("五天里出现了完全相同的一身");
});

test("capsule-plan plan：衣橱很小、天数很多时，没隔够的每一次都有提示", () => {
  // 冬季只有三件上装、两条裤子、一双鞋、两件外套，七天必然重复
  const j = jsonOf(run("capsule-plan.mjs", ["plan", exampleWardrobe, "--days", "7", "--season", "winter", "--outer", "--json"]));
  eq(j.plan.length, 7, 0);
  const last = {};
  let violations = 0;
  for (const day of j.plan) {
    if (!day.pieces) continue;
    if (!day.pieces.some((p) => p.cat === "outer")) throw new Error(`第 ${day.day} 天没有外套`);
    for (const p of day.pieces) {
      if (last[p.id] !== undefined && day.day - last[p.id] <= j.gap) {
        violations++;
        if (!j.flags.some((f) => f.includes(`第 ${day.day} 天`) && f.includes("隔"))) throw new Error(`第 ${day.day} 天 ${p.name} 没隔够，却没有提示`);
      }
      last[p.id] = day.day;
    }
  }
  if (violations === 0) throw new Error("七天的样本应该出现没隔够的情况，否则这条检查是空的");
});

test("capsule-plan plan：同一件至少隔两天，隔不够的那天必须提示", () => {
  // 两件上装、两条裤子、三双鞋：鞋不缺，只有上装和裤子会重复，所以提示只可能来自重复间隔
  const small = tmpFile(
    "small.json",
    JSON.stringify([
      { id: "A", name: "针织甲", cat: "top", formality: 3 },
      { id: "B", name: "衬衫乙", cat: "top", formality: 3 },
      { id: "X", name: "裤子X", cat: "bottom", formality: 3 },
      { id: "Y", name: "裤子Y", cat: "bottom", formality: 3 },
      { id: "S1", name: "鞋一", cat: "shoe", formality: 3 },
      { id: "S2", name: "鞋二", cat: "shoe", formality: 3 },
      { id: "S3", name: "鞋三", cat: "shoe", formality: 3 },
    ])
  );
  const j = jsonOf(run("capsule-plan.mjs", ["plan", small, "--days", "5", "--json"]));
  eq(j.gap, 2, 0);
  const last = {};
  const flaggedDays = new Set(j.flags.map((f) => Number((/第 (\d+) 天/.exec(f) || [])[1])));
  let violations = 0;
  for (const day of j.plan) {
    for (const p of day.pieces) {
      if (last[p.id] !== undefined && day.day - last[p.id] <= 2) {
        violations++;
        if (!flaggedDays.has(day.day)) throw new Error(`第 ${day.day} 天 ${p.name} 和上一次只隔了 ${day.day - last[p.id]} 天，却没有提示`);
      }
      last[p.id] = day.day;
    }
  }
  if (violations === 0) throw new Error("两件上装穿五天，必然有隔不够的，否则这条检查是空的");
  // 没有违规的那些天，不该被提示
  for (const day of j.plan) {
    const reused = day.pieces.filter((p) => {
      const earlier = j.plan.slice(0, day.day - 1).filter((d) => d.pieces && d.pieces.some((q) => q.id === p.id));
      return earlier.some((d) => day.day - d.day <= 2);
    });
    if (reused.length === 0 && flaggedDays.has(day.day)) throw new Error(`第 ${day.day} 天没有重复穿，却被提示了`);
  }
  const text = run("capsule-plan.mjs", ["plan", small, "--days", "5"]);
  includes(text.out, "同一件至少隔 2 天再穿");
});

test("capsule-plan audit：正式度差两级搭不上，差一级搭得上", () => {
  const j = jsonOf(run("capsule-plan.mjs", ["audit", exampleWardrobe, "--json"]));
  // 黑色高领针织（3）：和正式度 4 的裤子、外套，和正式度 2 的牛仔裤都搭得上，共 5 件
  eq(j.rows.find((r) => r.id === "t3").partners, 5, 0, "黑色高领针织");
  // 灰色连帽卫衣（2）：和正式度 4 的差两级，搭不上；只和牛仔裤（2）、驼色大衣（3）搭
  eq(j.rows.find((r) => r.id === "t7").partners, 2, 0, "灰色连帽卫衣");
  const far = tmpFile("far.json", JSON.stringify([{ id: "T", name: "卫衣", cat: "top", formality: 2 }, { id: "B", name: "礼服裤", cat: "bottom", formality: 5 }, { id: "S", name: "礼服鞋", cat: "shoe", formality: 5 }]));
  const k = jsonOf(run("capsule-plan.mjs", ["audit", far, "--json"]));
  eq(k.rows.find((r) => r.id === "T").partners, 0, 0, "正式度差三级的上装");
  eq(k.combos, 0, 0);
});

test("capsule-plan plan：冬季加外套、文本输出", () => {
  const j = jsonOf(run("capsule-plan.mjs", ["plan", exampleWardrobe, "--days", "4", "--season", "winter", "--outer", "--json"]));
  eq(j.plan.length, 4, 0);
  for (const d of j.plan) {
    if (!d.pieces.some((p) => p.cat === "outer")) throw new Error(`第 ${d.day} 天没有外套`);
    if (!d.pieces.every((p) => j.used.find((u) => u.id === p.id))) throw new Error("用到的单品没有记进 used");
  }
  const t = run("capsule-plan.mjs", ["plan", exampleWardrobe, "--days", "3"]);
  codeIs(t, 0);
  includes(t.out, "3 天的穿法");
  includes(t.out, "每件用几次");
});

test("capsule-plan plan：参数写错、凑不出、衣橱文件有问题", () => {
  includes(run("capsule-plan.mjs", ["plan", exampleWardrobe, "--days", "2", "--needs", "9:3"]).err, "--needs 写成");
  includes(run("capsule-plan.mjs", ["plan", exampleWardrobe, "--days", "2", "--season", "autamn"]).err, "--season 写");
  includes(run("capsule-plan.mjs", ["plan", exampleWardrobe, "--days", "2", "--reuse-gap", "-1"]).err, "--reuse-gap");
  const topsOnly = tmpFile("tops.json", JSON.stringify([{ id: "a", name: "衬衫", cat: "top" }, { id: "b", name: "针织", cat: "top" }]));
  includes(run("capsule-plan.mjs", ["plan", topsOnly, "--days", "2"]).err, "凑不出");
  codeIs(run("capsule-plan.mjs", ["audit", join(tmp, "missing.json")]), 1);
  codeIs(run("capsule-plan.mjs", ["audit", tmpFile("bad.json", "{oops")]), 1);
  const badColor = tmpFile("color.json", JSON.stringify([{ id: "a", name: "衬衫", cat: "top", "colors": ["芥末蓝"] }]));
  includes(run("capsule-plan.mjs", ["audit", badColor]).err, "「衬衫」的颜色");
});

test("capsule-plan audit：认不出的类别和搭配对象会提示", () => {
  const f = tmpFile("warn.json", JSON.stringify([{ id: "a", name: "衬衫", cat: "shirt", "pairs": ["ghost"] }, { id: "b", name: "裤子", cat: "bottom", "formality": "9" }]));
  const j = jsonOf(run("capsule-plan.mjs", ["audit", f, "--json"]));
  eq(j.warns.length, 3, 0);
  const text = j.warns.join("\n");
  includes(text, "「衬衫」的类别「shirt」认不出");
  includes(text, "「ghost」不在衣橱里");
  includes(text, "「裤子」的正式度要 1 到 5");
  const r = run("capsule-plan.mjs", ["audit", f]);
  codeIs(r, 0);
  includes(r.out, "需要回头检查的");
});

test("capsule-plan cpw", () => {
  const r = run("capsule-plan.mjs", ["cpw", "--price", "899", "--wears", "20", "--target", "30"]);
  codeIs(r, 0);
  includes(r.out, "= 15 元一次");
  includes(r.out, "每年至少穿 10 次");
  includes(run("capsule-plan.mjs", ["cpw", "--price", "899"]).err, "--wears");
  eq(jsonOf(run("capsule-plan.mjs", ["cpw", "--price", "300", "--wears", "10", "--json"])).cpw, 10, 1e-9);
});

// ---------- build-style-card ----------

const planText = readFileSync(examplePlan, "utf8");
const count = (s, re) => (s.match(re) || []).length;
const balanced = (html, tag) => {
  const open = count(html, new RegExp(`<${tag}(\\s|>)`, "g"));
  const close = count(html, new RegExp(`</${tag}>`, "g"));
  if (open !== close) throw new Error(`<${tag}> 开 ${open} 个，闭 ${close} 个`);
};

test("build-style-card：默认的文件名和 -o", () => {
  const p1 = tmpFile("2026-12-13-demo-style-plan.json", planText);
  const r1 = run("build-style-card.mjs", [p1]);
  codeIs(r1, 0);
  includes(r1.out, "没有需要回头检查的事");
  if (!readFileSync(tmpFile("2026-12-13-demo-style-card.html"), "utf8").includes("冬季通勤形象方案")) throw new Error("默认的输出名应该是 -style-card.html");
  const p2 = tmpFile("foo.json", planText);
  run("build-style-card.mjs", [p2]);
  includes(readFileSync(tmpFile("foo-style-card.html"), "utf8"), "冬季通勤形象方案");
  const out = join(tmp, "sub", "card.html");
  const r3 = run("build-style-card.mjs", [examplePlan, "-o", out]);
  codeIs(r3, 0);
  includes(r3.out, "card.html");
  if (!readFileSync(out, "utf8").includes("<!doctype html>")) throw new Error("-o 没有生效");
});

test("build-style-card：手册的结构、色块、勾选项、不引用外部资源", () => {
  const html = readFileSync(join(tmp, "sub", "card.html"), "utf8");
  for (const tag of ["html", "head", "body", "div", "section", "table", "tr", "label", "span", "small", "ul", "li", "h2", "h3"]) balanced(html, tag);
  eq(count(html, /<!doctype html>/g), 1, 0);
  eq(count(html, /class="swatch"/g), 10, 0, "色块");
  eq(count(html, /class="card"/g), 5, 0, "公式卡");
  eq(count(html, /data-k="s4"/g), 1, 0, "购买清单的最后一项");
  eq(count(html, /data-k="c9"/g), 1, 0, "出门十查的第十项");
  eq(count(html, /data-k="c10"/g), 0, 0);
  eq(count(html, /data-k="w3-1"/g), 1, 0, "第四段的第二个任务");
  excludes(html, "http://");
  excludes(html, "https://");
  includes(html, "#1F3050");
  includes(html, "先说亮点");
  includes(html, "出门十查");
  includes(html, "style-card:");
  includes(html, "localStorage");
  // 深色块上的字是白的，浅色块上的字是黑的
  includes(html, 'style="background:#1F3050;color:#ffffff"');
  includes(html, 'style="background:#F4F6F8;color:#1c1c1e"');
  // 勾选状态的钥匙是方案内容的 FNV-1a，在测试里独立算一遍
  const wantKey = (() => {
    const s = JSON.stringify(JSON.parse(planText));
    let h = 0x811c9dc5;
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    return h.toString(16).padStart(8, "0");
  })();
  includes(html, `"style-card:${wantKey}"`);
  // 页面里的脚本能被解析
  const m = /<script>([\s\S]*?)<\/script>/.exec(html);
  if (!m) throw new Error("找不到页面脚本");
  new Function(m[1]);
});

test("build-style-card：方案里的毛病会逐条列出", () => {
  const plan = JSON.parse(planText);
  delete plan.color.neutrals;
  plan.color.avoid.push({ name: "亮橙", hex: "#FF7F00" });
  plan.formulas.push({ name: "只有一层" });
  plan.formulas[0].layers = plan.formulas[0].layers.slice(0, 1);
  plan.shopping.push({ item: "随便" });
  plan.formuals = 1;
  plan.color.accents.push({ name: "坏色值", hex: "not-a-color" });
  const r = run("build-style-card.mjs", [tmpFile("bad-plan.json", JSON.stringify(plan)), "-o", join(tmp, "bad-card.html")]);
  codeIs(r, 0);
  includes(r.out, "没有写核心中性色");
  includes(r.out, "「亮橙」没写替代色");
  includes(r.out, "「只有一层」没有层次");
  includes(r.out, "只有一层，不成一套");
  includes(r.out, "priority 要写 高、中、低");
  includes(r.out, "「随便」没写试穿时查什么");
  includes(r.out, "formuals 不认识，想写的是 formulas 吗");
  includes(r.out, "「坏色值」 的色值「not-a-color」认不出，画成了灰色");
  const html = readFileSync(join(tmp, "bad-card.html"), "utf8");
  includes(html, "#d9d4ca");
});

test("build-style-card：出门十查能关、能换；标题里的尖括号会被转义", () => {
  const plan = JSON.parse(planText);
  plan.title = "<script>alert(1)</script>";
  plan.ten_checks = false;
  const a = join(tmp, "a.html");
  run("build-style-card.mjs", [tmpFile("a.json", JSON.stringify(plan)), "-o", a]);
  const ha = readFileSync(a, "utf8");
  includes(ha, "&lt;script&gt;alert(1)&lt;/script&gt;");
  excludes(ha, "<script>alert(1)");
  excludes(ha, "<h2>出门十查</h2>");
  excludes(ha, 'data-k="c0"');
  plan.ten_checks = [["自定", "看一下天气"]];
  const b = join(tmp, "b.html");
  run("build-style-card.mjs", [tmpFile("b.json", JSON.stringify(plan)), "-o", b]);
  includes(readFileSync(b, "utf8"), "自定");
  eq(count(readFileSync(b, "utf8"), /data-k="c/g), 1, 0);
});

test("build-style-card：坏掉的输入", () => {
  codeIs(run("build-style-card.mjs", [tmpFile("nope.json", "{oops"), "-o", join(tmp, "x.html")]), 1);
  codeIs(run("build-style-card.mjs", [tmpFile("arr.json", "[1,2]"), "-o", join(tmp, "x.html")]), 1);
  codeIs(run("build-style-card.mjs", [join(tmp, "missing.json")]), 1);
  const h = run("build-style-card.mjs", ["--help"]);
  codeIs(h, 0);
  includes(h.out, "build-style-card.mjs");
});

// ---------- 手册里的颜色在色盘里、公式的层次对得上 ----------

test("示例方案：颜色都能解析，五条公式都有场合和调整", () => {
  const plan = JSON.parse(planText);
  for (const c of [...plan.color.neutrals, ...plan.color.mains, ...plan.color.accents, ...plan.color.avoid.map((a) => a.instead)]) {
    if (!normalizeHex(c.hex)) throw new Error(`色值认不出：${JSON.stringify(c)}`);
  }
  for (const f of plan.formulas) {
    if (f.layers.length < 3 || !f.occasion || !f.adjust) throw new Error(`公式「${f.name}」不全`);
    for (const l of f.layers) if (!normalizeHex(l.hex)) throw new Error(`公式「${f.name}」的色值认不出`);
  }
  if (plan.actions.length < 4 || plan.actions.some((a) => !a.tasks.length)) throw new Error("行动不全");
  if (plan.shopping.some((s) => !["高", "中", "低"].includes(s.priority) || !s.check)) throw new Error("购买清单不全");
});

// ---------- 收尾 ----------
rmSync(tmp, { recursive: true, force: true });
console.log(`\n${passed} 项通过，${failures.length} 项失败`);
if (failures.length) {
  for (const f of failures) console.log(`  - ${f}`);
  process.exit(1);
}
