// 颜色的基础换算：hex ↔ RGB ↔ HSL / HSV ↔ CIELAB，色差，明度、彩度、冷暖，配色。
// 零依赖。sRGB 按 D65 白点换算，和常见软件的 Lab 数值一致。
// 这里算的是颜色在数值空间里的属性；一个人穿上去气色好不好，还要看肤色、光线和布料，脚本不替人下这个结论。

export function parseHex(value) {
  const s = String(value ?? "").trim().replace(/^#/, "");
  const m = /^[0-9a-f]{3}$/i.exec(s) ? [s[0] + s[0], s[1] + s[1], s[2] + s[2]] : /^[0-9a-f]{6}$/i.exec(s) ? [s.slice(0, 2), s.slice(2, 4), s.slice(4, 6)] : null;
  return m ? { r: parseInt(m[0], 16), g: parseInt(m[1], 16), b: parseInt(m[2], 16) } : null;
}

export function normalizeHex(value) {
  const rgb = parseHex(value);
  return rgb ? toHex(rgb) : null;
}

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

export function toHex({ r, g, b }) {
  return "#" + [r, g, b].map((v) => clamp(Math.round(v), 0, 255).toString(16).padStart(2, "0")).join("").toUpperCase();
}

export function rgbToHsl({ r, g, b }) {
  const R = r / 255;
  const G = g / 255;
  const B = b / 255;
  const max = Math.max(R, G, B);
  const min = Math.min(R, G, B);
  const d = max - min;
  const l = (max + min) / 2;
  let h = 0;
  let s = 0;
  if (d > 0) {
    s = d / (1 - Math.abs(2 * l - 1));
    if (max === R) h = ((G - B) / d) % 6;
    else if (max === G) h = (B - R) / d + 2;
    else h = (R - G) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  return { h, s, l };
}

export function hslToRgb(h, s, l) {
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const hp = ((((h % 360) + 360) % 360) / 60);
  const x = c * (1 - Math.abs((hp % 2) - 1));
  const rgb = hp < 1 ? [c, x, 0] : hp < 2 ? [x, c, 0] : hp < 3 ? [0, c, x] : hp < 4 ? [0, x, c] : hp < 5 ? [x, 0, c] : [c, 0, x];
  const m = l - c / 2;
  return { r: Math.round((rgb[0] + m) * 255), g: Math.round((rgb[1] + m) * 255), b: Math.round((rgb[2] + m) * 255) };
}

export function rgbToHsv({ r, g, b }) {
  const max = Math.max(r, g, b) / 255;
  const min = Math.min(r, g, b) / 255;
  return { h: rgbToHsl({ r, g, b }).h, s: max === 0 ? 0 : (max - min) / max, v: max };
}

// ---------- CIELAB ----------

const EPS = 216 / 24389;
const KAPPA = 24389 / 27;
const WHITE_D65 = [0.95047, 1, 1.08883];

function linear(c) {
  c /= 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}
function labF(t) {
  return t > EPS ? Math.cbrt(t) : (KAPPA * t + 16) / 116;
}

export function rgbToLab({ r, g, b }) {
  const R = linear(r);
  const G = linear(g);
  const B = linear(b);
  const x = (0.4124564 * R + 0.3575761 * G + 0.1804375 * B) / WHITE_D65[0];
  const y = (0.2126729 * R + 0.7151522 * G + 0.072175 * B) / WHITE_D65[1];
  const z = (0.0193339 * R + 0.119192 * G + 0.9503041 * B) / WHITE_D65[2];
  const fx = labF(x);
  const fy = labF(y);
  const fz = labF(z);
  return { L: 116 * fy - 16, a: 500 * (fx - fy), b: 200 * (fy - fz) };
}

export const chroma = (lab) => Math.hypot(lab.a, lab.b);

// 色相角 0 到 360 度：0 是红，90 是黄，180 是绿，270 是蓝
export function hueAngle(lab) {
  if (lab.a === 0 && lab.b === 0) return null;
  return (Math.atan2(lab.b, lab.a) * 180) / Math.PI + (((Math.atan2(lab.b, lab.a) * 180) / Math.PI) < 0 ? 360 : 0);
}

// CIE76 色差：Lab 空间里的直线距离。简单透明，对高彩度的颜色偏严。
export const deltaE76 = (p, q) => Math.hypot(p.L - q.L, p.a - q.a, p.b - q.b);

// CIEDE2000 色差（Sharma、Wu、Dalal 2005 年给出的实现写法）。和人对小色差的判断更接近。
export function deltaE2000(p, q) {
  const rad = Math.PI / 180;
  const c1 = Math.hypot(p.a, p.b);
  const c2 = Math.hypot(q.a, q.b);
  const cBar = (c1 + c2) / 2;
  const cBar7 = cBar ** 7;
  const g = 0.5 * (1 - Math.sqrt(cBar7 / (cBar7 + 25 ** 7)));
  const a1 = p.a * (1 + g);
  const a2 = q.a * (1 + g);
  const c1p = Math.hypot(a1, p.b);
  const c2p = Math.hypot(a2, q.b);
  const hOf = (a, b) => (a === 0 && b === 0 ? 0 : (((Math.atan2(b, a) * 180) / Math.PI) + 360) % 360);
  const h1p = hOf(a1, p.b);
  const h2p = hOf(a2, q.b);
  const dLp = q.L - p.L;
  const dCp = c2p - c1p;
  let dhp = 0;
  if (c1p * c2p !== 0) {
    dhp = h2p - h1p;
    if (dhp > 180) dhp -= 360;
    else if (dhp < -180) dhp += 360;
  }
  const dHp = 2 * Math.sqrt(c1p * c2p) * Math.sin((dhp / 2) * rad);
  const lBar = (p.L + q.L) / 2;
  const cBarP = (c1p + c2p) / 2;
  let hBar = h1p + h2p;
  if (c1p * c2p !== 0) {
    const sum = h1p + h2p;
    if (Math.abs(h1p - h2p) <= 180) hBar = sum / 2;
    else if (sum < 360) hBar = (sum + 360) / 2;
    else hBar = (sum - 360) / 2;
  }
  const t = 1 - 0.17 * Math.cos((hBar - 30) * rad) + 0.24 * Math.cos(2 * hBar * rad) + 0.32 * Math.cos((3 * hBar + 6) * rad) - 0.2 * Math.cos((4 * hBar - 63) * rad);
  const dTheta = 30 * Math.exp(-(((hBar - 275) / 25) ** 2));
  const cBarP7 = cBarP ** 7;
  const rc = 2 * Math.sqrt(cBarP7 / (cBarP7 + 25 ** 7));
  const sl = 1 + (0.015 * (lBar - 50) ** 2) / Math.sqrt(20 + (lBar - 50) ** 2);
  const sc = 1 + 0.045 * cBarP;
  const sh = 1 + 0.015 * cBarP * t;
  const rt = -Math.sin(2 * dTheta * rad) * rc;
  const lTerm = dLp / sl;
  const cTerm = dCp / sc;
  const hTerm = dHp / sh;
  return Math.sqrt(lTerm * lTerm + cTerm * cTerm + hTerm * hTerm + rt * cTerm * hTerm);
}

// ---------- 明度与对比 ----------

// WCAG 用的相对亮度
export function luminance({ r, g, b }) {
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
}
export function contrastRatio(x, y) {
  const a = luminance(x);
  const b = luminance(y);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

// ---------- 冷暖、色调 ----------

// 按色相粗分冷暖。是数值上的粗分，不等于一个人的肤色冷暖。
// 红:橘红偏暖,玫红到樱桃红偏冷,正红本身要看蓝底还是橘底;浅的、淡的红粉多半偏暖(桃粉、珊瑚粉)。
export function temperature(hex) {
  const { h, s, l } = rgbToHsl(parseHex(hex));
  if (s < 0.1) return "中性";
  if (h >= 10 && h < 70) return "暖";
  if (h >= 70 && h < 150) return "中性偏暖";
  if (h >= 150 && h < 195) return "中性偏冷";
  if (h >= 195 && h < 350) return "冷";
  return l >= 0.7 || s < 0.35 ? "偏暖" : "冷暖看红蓝底";
}

const TONE_VALUE = [
  [75, "浅"],
  [42, "中"],
  [0, "深"],
];
const TONE_CLARITY = {
  浅: [[22, "清"], [12, "中"], [0, "浊"]],
  中: [[45, "清"], [25, "中"], [0, "浊"]],
  深: [[35, "清"], [20, "中"], [0, "浊"]],
};

// 明度档（浅、中、深）和清浊档（清、中、浊）。分界是本插件的经验值，写出来是为了让判断可复核。
// 黑、灰、白没有清浊可言，记作「—」。
export function toneOf(hex) {
  const lab = rgbToLab(parseHex(hex));
  const c = chroma(lab);
  const value = TONE_VALUE.find(([min]) => lab.L >= min)[1];
  const clarity = rgbToHsl(parseHex(hex)).s < 0.1 ? "—" : TONE_CLARITY[value].find(([min]) => c >= min)[1];
  return { L: lab.L, C: c, value, clarity };
}

// ---------- 配色 ----------

export function harmonies(hex) {
  const base = parseHex(hex);
  const { h, s, l } = rgbToHsl(base);
  const at = (dh, ds, dl) => toHex(hslToRgb(h + dh, clamp(s * ds, 0, 1), clamp(l + dl, 0.06, 0.94)));
  const self = toHex(base);
  return {
    monochromatic: [at(0, 1, -0.22), at(0, 1, -0.11), self, at(0, 1, 0.11), at(0, 1, 0.22)],
    analogous: [at(-30, 1, 0), at(-15, 1, 0), self, at(15, 1, 0), at(30, 1, 0)],
    complementary: [self, at(0, 1, 0.15), at(180, 0.7, 0.05), at(180, 0.45, 0.25)],
    "split-complementary": [self, at(0, 1, 0.2), at(150, 0.8, 0.05), at(210, 0.8, 0.05)],
    triadic: [self, at(120, 0.8, 0.05), at(240, 0.8, 0.05)],
  };
}

// 一组命名颜色里离它最近的一个
export function nearestName(hex, names) {
  const lab = rgbToLab(parseHex(hex));
  let best = null;
  for (const [nHex, name, en, group] of names) {
    const d = deltaE2000(lab, rgbToLab(parseHex(nHex)));
    if (!best || d < best.d) best = { d, name, en, group, hex: nHex };
  }
  return best;
}
