#!/usr/bin/env node
// 现场清单卡：把逐镜头的构图方案（JSON）排成一张能在手机上勾选的网页。
// 输出是单个 HTML 文件：样式、脚本、示意图都写在里面，离线可用，可以直接打印。
// 每个镜头配一张取景框示意图；写了 plan 的镜头再配一张俯视机位示意图。示意图按数据画，不是照片。
// 零依赖，需要 Node.js 18 及以上。
//
//   node build-shot-card.mjs <清单数据.json> [-o <输出.html>] [--svg-dir <目录>]
//
// 不写 -o 时输出到清单数据旁边：<名字>.json → <名字>.html（名字以 -shot-plan 结尾时换成 -shot-card.html）。
// --svg-dir 把每张示意图另存成单独的 SVG 文件。
// 结尾会列出需要回头检查的事：镜头缺现场动作、缺六问、坐标越界、俯视图里主体不在视场内、认不出的字段。

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const LONG = 480; // 取景框示意图的长边（SVG 单位）
const FONT = "-apple-system,'PingFang SC','Microsoft YaHei','Noto Sans CJK SC','Segoe UI',sans-serif";
const C = {
  skyTop: "#5b6e88",
  skyBottom: "#394a61",
  ground: "#161f2c",
  accent: "#f6c453",
  ink: "#141414",
  lead: "#5fd4e6",
  edge: "rgba(255,255,255,0.72)",
  gaze: "#ffb020",
  space: "rgba(150,190,255,0.14)",
  spaceLine: "rgba(170,205,255,0.65)",
  foreground: "rgba(0,0,0,0.5)",
  water: "rgba(80,160,210,0.22)",
  light: "#ffd682",
  occluder: "rgba(4,8,13,0.8)",
  scenery: "#8fa3ba",
  tag: "rgba(8,13,20,0.84)",
  canvas: "#111a24",
  prop: "#3d4f63",
  propLine: "#8499ae",
};

// 快门前十查，和 references/method.md 第二部分一致
const TEN = [
  ["水平", "地平线、建筑边、树干、站姿的人正不正？开电子水平仪或网格线"],
  ["四角", "四个角有没有亮斑、杂物、半截的东西"],
  ["四边", "边上切到了什么？关节和头顶不要切在边线上"],
  ["主体", "眯起眼看：最亮、最饱和、对比最强的地方是不是主体？落点对不对"],
  ["线条", "有没有线从头上、脖子上长出来？引导线指向主体吗"],
  ["留白", "头顶留白够不够？视线和运动方向前方的空间，比后方大吗"],
  ["背景", "主体和背景分开了吗？有没有要命的重叠"],
  ["光", "光从哪来？光型对不对？要保留的高光过曝了吗"],
  ["焦点", "对焦点落在眼睛、标签、主体上了吗？景深够不够"],
  ["参数", "快门够快吗？光圈是不是想要的景深？ISO 尽量低？白平衡对吗"],
];

// 题材加查，和各题材文件的现场加查清单一致
const GENRE_CHECKS = {
  portrait: {
    name: "人像加查",
    items: [
      "对焦在离镜头近的那只眼睛上；要两只眼睛都实，光圈收到 f/2.8 到 f/4",
      "眼睛里有眼神光；没有就转向光源，或补反光板",
      "连拍三张以上，回放放大看：没闭眼，嘴形自然",
      "手腕、手肘、膝盖、脚踝、下巴、发梢没切在边线上，手指完整",
      "头顶留白合适，人没顶到上边框",
      "没有穿头线：地平线、树枝、电线、门框、灯柱",
      "背景里没有路人、共享单车、垃圾桶、指示牌、反光",
      "仪容：碎发、衣领、标签、拉链、鞋带、口红沾牙、镜片反光",
      "手臂和腰之间有缝；下巴收了",
      "脸上没有斑驳的树影；逆光时面部有补光",
      "引导只说动作和方向，不评价对方的相貌和身材",
    ],
  },
  landscape: {
    name: "风光加查",
    items: [
      "三脚架踩实，云台锁紧；上脚架后关防抖，用快门线或 2 秒延时",
      "电子水平仪校平",
      "前景清晰：对焦到超焦距，或对焦在最近前景距离的两倍处；不够就景深合成",
      "光圈 f/8 到 f/11；看直方图，过曝只允许出现在太阳本身，光比大时包围曝光",
      "滤镜：偏振镜转到反光最少的角度；渐变镜的过渡线压在地平线上",
      "前镜片和滤镜上没有灰尘、指印、水珠；逆光时挡光",
      "画面边缘没有脚架腿、背包、自己的影子、滤镜架",
      "四角干净；引导线指向主体；画面里有锚点",
      "崖边、涨潮、雷雨、夜路、禁入区、三脚架规定、无人机限飞，逐条确认",
    ],
  },
  product: {
    name: "产品加查",
    items: [
      "戴手套操作；产品上没有指纹、灰尘、水渍、毛絮；标签正，没有气泡",
      "水平仪显示水平和垂直：产品不歪，台面平",
      "对焦在 logo 或产品正面；光圈 f/8 到 f/11；要全清晰就景深合成",
      "高光没有过曝成一片白；暗部有细节",
      "白平衡校准过，颜色还原准确；拍一张带色卡的参考帧",
      "反光里没有摄影师、灯架、窗户、天花板",
      "画面里没有胶带、鱼线、支架、垫高的东西、桌面边缘、背景纸接缝",
      "产品完整，四边留白够，没有贴边",
      "画幅比例和平台一致；产品不在后期要裁掉的位置上",
    ],
  },
};

const DECISIONS = [
  ["what", "拍什么"],
  ["where", "站哪拍"],
  ["frame", "框多大"],
  ["place", "放哪里"],
  ["lead", "怎么引"],
  ["cut", "删什么"],
];

const KNOWN = {
  plan: ["title", "subtitle", "date", "time", "location", "gear", "genre", "intent", "notes", "prep", "ratio", "genre_checks", "shots"],
  shot: ["name", "intent", "watch", "tags", "ratio", "settings", "frame", "plan", "decisions", "checklist", "fallback"],
  frame: ["grid", "horizon", "horizonLabel", "areas", "frames", "lines", "subjects", "notes"],
  subject: ["type", "shape", "x", "y", "h", "w", "facing", "label", "labelAt", "focus"],
  line: ["points", "kind", "label"],
  area: ["points", "rect", "kind", "label", "dx", "dy"],
  occluder: ["kind", "sides", "thickness", "inset"],
  note: ["x", "y", "text", "dx", "dy"],
  planView: ["camera", "light", "subjects", "props"],
  camera: ["x", "y", "dir", "lens", "sensor", "ratio", "fov"],
  light: ["dir", "label", "kind"],
  planSubject: ["x", "y", "label", "kind", "facing", "distance"],
  prop: ["type", "x", "y", "w", "h", "r", "points", "label"],
  check: ["text", "note", "key"],
};

// 各类主体的默认大小和默认标签位置
const SUBJECT_DEFAULTS = {
  person: { h: 0.5, wOf: 0.3, labelAt: "bottom" },
  face: { h: 0.32, wOf: 1, labelAt: "right" },
  product: { h: 0.5, wOf: 0.42, labelAt: "bottom" },
  tree: { h: 0.2, wOf: 0.8, labelAt: "bottom" },
  mountain: { h: 0.12, w: 0.6, labelAt: "top" },
  hill: { h: 0.08, w: 0.7, labelAt: "top" },
  rock: { h: 0.08, w: 0.2, labelAt: "bottom" },
  building: { h: 0.3, w: 0.18, labelAt: "bottom" },
  sun: { h: 0.1, wOf: 1, labelAt: "right" },
  point: { h: 0.06, wOf: 1, labelAt: "right" },
};
const LINE_KINDS = {
  leading: { color: C.lead, width: 2.6, arrow: true },
  gaze: { color: C.gaze, width: 2, arrow: true, dash: "5 4" },
  motion: { color: C.edge, width: 2, arrow: true, dash: "3 5" },
  edge: { color: C.edge, width: 1.3, arrow: false },
};
const AREA_KINDS = ["space", "foreground", "water", "light"];

const out = (s = "") => process.stdout.write(s + "\n");
function fail(msg) {
  console.error(msg);
  process.exit(1);
}
const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const n = (v) => String(Math.round(v * 10) / 10);
const between = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

// 文字宽度（估算）：用来给标签画底
function textWidth(str, fs) {
  let w = 0;
  for (const ch of String(str)) {
    const c = ch.codePointAt(0);
    w += c > 0x2e7f ? 1 : c < 0x21 ? 0.3 : c < 0x3a ? 0.56 : c < 0x41 ? 0.36 : c < 0x5b ? 0.66 : c < 0x61 ? 0.36 : c < 0x7b ? 0.52 : c < 0xc0 ? 0.6 : 0.82;
  }
  return w * fs;
}

// FNV-1a：给勾选状态做钥匙，方案改了勾选自动清零
function hash(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}

// "4:5" "3x2" 或数字 1.5 → { w, h, name }；认不出或离谱（比如把 4:5 写成 45）返回 null
function ratioOf(value) {
  const s = String(value).trim();
  const sane = (w, h) => w / h >= 0.2 && w / h <= 5;
  const m = /^(\d+(?:\.\d+)?)\s*[:x×/]\s*(\d+(?:\.\d+)?)$/.exec(s);
  if (m) {
    const w = Number(m[1]);
    const h = Number(m[2]);
    return w > 0 && h > 0 && sane(w, h) ? { w, h, name: `${m[1]}:${m[2]}`, vertical: h > w } : null;
  }
  const r = Number(s);
  if (s !== "" && Number.isFinite(r) && r > 0 && sane(r, 1)) {
    for (let h = 1; h <= 60; h++) {
      const w = Math.round(r * h);
      if (w > 0 && Math.abs(w / h - r) / r < 0.002) return { w, h, name: `${w}:${h}`, vertical: h > w };
    }
  }
  return null;
}

// 编辑距离：认不出的字段猜一下想写的是哪个
function near(a, b) {
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prev = row[0];
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = row[j];
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = tmp;
    }
  }
  return row[b.length];
}
function unknownKeys(obj, known, where, warn) {
  for (const key of Object.keys(obj)) {
    if (known.includes(key)) continue;
    const guess = known.map((k) => [k, near(key, k)]).sort((a, b) => a[1] - b[1])[0];
    warn(`${where}认不出的字段「${key}」${guess && guess[1] <= 2 && guess[1] < key.length ? `，是不是「${guess[0]}」` : ""}`);
  }
}

function list(v, name, where, warn) {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v)) {
    warn(`${where}的 ${name} 要写成数组`);
    return [];
  }
  return v;
}

// 取一个 0 到 1 的比例坐标；越界的提醒并夹回来
function coord(v, dflt, name, where, warn, lo = -0.1, hi = 1.1) {
  if (v === undefined || v === null) return dflt;
  const x = Number(v);
  if (!Number.isFinite(x)) {
    warn(`${where}的 ${name}「${v}」不是数字，按默认值画`);
    return dflt;
  }
  if (x < lo || x > hi) {
    warn(`${where}的 ${name}=${x} 超出了 0 到 1 的画面范围，示意图里已夹回画面附近`);
    return between(x, lo, hi);
  }
  return x;
}

// 标签排版：圆角底加一行白字。(x, y) 是参照点，align 说明标签贴在它的哪一侧。
// 记住已经放过的标签，新标签撞上时上下挪一挪，免得叠字。返回标签的图形和中心点。
function labeler(W, H) {
  const placed = [];
  return function tag(x, y, text, fs, { align = "center", fill = C.tag } = {}) {
    let size = fs;
    const pad = () => size * 0.5;
    for (let k = 0; k < 5 && textWidth(text, size) + 2 * pad() > W - 6; k++) size = Math.max(9, size * 0.86);
    const w = textWidth(text, size) + 2 * pad();
    const h = size * 1.7;
    const gap = size * 0.35;
    const want = align === "left" ? x + gap : align === "right" ? x - gap - w : x - w / 2;
    const left = between(want, 2, W - w - 2);
    const base = between(y - h / 2, 2, H - h - 2);
    const hit = (top) => placed.some((r) => left < r.x + r.w + 1 && left + w > r.x - 1 && top < r.y + r.h + 1 && top + h > r.y - 1);
    let top = base;
    if (hit(top)) {
      for (const k of [1, -1, 2, -2, 3, -3, 4, -4]) {
        top = between(base + k * (h + 3), 2, H - h - 2);
        if (!hit(top)) break;
      }
    }
    placed.push({ x: left, y: top, w, h });
    return {
      svg: `<rect x="${n(left)}" y="${n(top)}" width="${n(w)}" height="${n(h)}" rx="${n(h / 2)}" fill="${fill}"/><text x="${n(left + w / 2)}" y="${n(top + h / 2 + size * 0.36)}" text-anchor="middle" font-size="${n(size)}" font-weight="600" fill="#fff">${esc(text)}</text>`,
      cx: left + w / 2,
      cy: top + h / 2,
    };
  };
}

function arrowHead(points, size, color) {
  const [x1, y1] = points[points.length - 2];
  const [x2, y2] = points[points.length - 1];
  const a = Math.atan2(y2 - y1, x2 - x1);
  return `<path d="M${n(x2)} ${n(y2)} L${n(x2 - size * Math.cos(a - 0.42))} ${n(y2 - size * Math.sin(a - 0.42))} L${n(x2 - size * Math.cos(a + 0.42))} ${n(y2 - size * Math.sin(a + 0.42))} Z" fill="${color}"/>`;
}

const pathOf = (pts) => pts.map((p, i) => `${i ? "L" : "M"}${n(p[0])} ${n(p[1])}`).join(" ");

// 画取景框里的一个主体：返回图形、关键点、对焦圈大小、标签
function drawSubject(s, W, H, fs, where, warn, tag) {
  if (!s || typeof s !== "object") {
    warn(`${where}的主体要写成对象`);
    return null;
  }
  unknownKeys(s, KNOWN.subject, where, warn);
  const type = String(s.type ?? "point");
  const dv = SUBJECT_DEFAULTS[type] ?? SUBJECT_DEFAULTS.point;
  if (!SUBJECT_DEFAULTS[type]) warn(`${where}认不出的主体类型「${type}」，按圆点画`);
  const x = coord(s.x, 0.5, "x", where, warn) * W;
  const y = coord(s.y, 0.5, "y", where, warn) * H;
  const h = coord(s.h, dv.h, "h", where, warn, 0.01, 1.5) * H;
  const w = coord(s.w, dv.w !== undefined ? dv.w : (dv.wOf * h) / W, "w", where, warn, 0.01, 1.5) * W;
  const fill = `fill="${C.accent}" stroke="${C.ink}" stroke-width="0.8" stroke-linejoin="round"`;
  const scenery = `fill="${C.scenery}" stroke="${C.ink}" stroke-width="0.6" stroke-opacity="0.5" stroke-linejoin="round"`;
  let svg = "";
  let key = [x, y];
  let top = y - h;
  let bottom = y;
  let halfW = w / 2;
  let ring = Math.max(w, Math.min(h, 0.3 * H)) * 0.62;

  if (type === "person") {    const r = 0.068 * h;
    const cy = y - h + r;
    const sy = y - 0.815 * h;
    const hy = y - 0.5 * h;
    const side = s.facing === "left" ? -1 : s.facing === "right" ? 1 : 0;
    const legs = [-1, 1]
      .map((k) => {
        const cx = x + k * 0.047 * h;
        return `<path d="M${n(cx - 0.034 * h)} ${n(hy)} L${n(cx + 0.034 * h)} ${n(hy)} L${n(cx + 0.026 * h)} ${n(y)} L${n(cx - 0.026 * h)} ${n(y)} Z" ${fill}/>`;
      })
      .join("");
    svg =
      legs +
      `<path d="M${n(x - 0.115 * h)} ${n(sy)} Q${n(x)} ${n(sy - r * 0.6)} ${n(x + 0.115 * h)} ${n(sy)} L${n(x + 0.09 * h)} ${n(hy)} L${n(x - 0.09 * h)} ${n(hy)} Z" ${fill}/>` +
      `<circle cx="${n(x)}" cy="${n(cy)}" r="${n(r)}" ${fill}/>` +
      (side ? `<path d="M${n(x + side * r * 0.8)} ${n(cy - r * 0.3)} L${n(x + side * r * 1.4)} ${n(cy)} L${n(x + side * r * 0.8)} ${n(cy + r * 0.3)} Z" ${fill}/>` : "");
    key = [x, cy];
    halfW = 0.115 * h;
    ring = r * 1.9;
  } else if (type === "face") {
    // (x, y) 是眼睛的位置：头略大于头心，下面接脖子和肩膀
    const r = h / 2;
    const cy = y + 0.04 * h;
    const chin = cy + r;
    svg =
      `<path d="M${n(x - 1.15 * h)} ${n(cy + 2.6 * h)} L${n(x - 1.15 * h)} ${n(cy + 1.6 * h)} Q${n(x - 1.1 * h)} ${n(cy + 1.0 * h)} ${n(x - 0.42 * h)} ${n(cy + 0.96 * h)} L${n(x + 0.42 * h)} ${n(cy + 0.96 * h)} Q${n(x + 1.1 * h)} ${n(cy + 1.0 * h)} ${n(x + 1.15 * h)} ${n(cy + 1.6 * h)} L${n(x + 1.15 * h)} ${n(cy + 2.6 * h)} Z" ${fill}/>` +
      `<rect x="${n(x - 0.15 * h)}" y="${n(chin - 0.1 * h)}" width="${n(0.3 * h)}" height="${n(0.6 * h)}" ${fill}/>` +
      `<circle cx="${n(x)}" cy="${n(cy)}" r="${n(r)}" ${fill}/>` +
      `<line x1="${n(x - 0.3 * h)}" y1="${n(y)}" x2="${n(x + 0.3 * h)}" y2="${n(y)}" stroke="${C.ink}" stroke-width="${n(0.025 * h)}" stroke-linecap="round" opacity="0.8"/>`;
    top = cy - r;
    bottom = cy + 2.6 * h;
    halfW = r;
    ring = h * 0.72;
  } else if (type === "product") {
    const shape = String(s.shape ?? "bottle");
    if (shape === "round") {
      svg = `<ellipse cx="${n(x)}" cy="${n(y - 0.22 * w)}" rx="${n(w / 2)}" ry="${n(0.22 * w)}" ${fill}/><ellipse cx="${n(x)}" cy="${n(y - 0.24 * w)}" rx="${n(w * 0.33)}" ry="${n(0.13 * w)}" fill="#fff" opacity="0.35"/>`;
      top = y - 0.44 * w;
      key = [x, y - 0.22 * w];
    } else if (shape === "cup") {
      const dw = w * 0.4;
      svg =
        `<path d="M${n(x + w * 0.46)} ${n(y - h * 0.8)} A${n(dw)} ${n(dw)} 0 1 1 ${n(x + w * 0.45)} ${n(y - h * 0.22)}" fill="none" stroke="${C.accent}" stroke-width="${n(w * 0.11)}"/>` +
        `<path d="M${n(x - w / 2)} ${n(y - h)} L${n(x + w / 2)} ${n(y - h)} L${n(x + w * 0.4)} ${n(y)} L${n(x - w * 0.4)} ${n(y)} Z" ${fill}/>` +
        `<ellipse cx="${n(x)}" cy="${n(y - h)}" rx="${n(w / 2)}" ry="${n(h * 0.07)}" fill="#fff" opacity="0.3"/>`;
      key = [x, y - h / 2];
      halfW = w * 0.46 + dw;
    } else if (shape === "box") {
      svg = `<rect x="${n(x - w / 2)}" y="${n(y - h)}" width="${n(w)}" height="${n(h)}" rx="${n(Math.min(w, h) * 0.06)}" ${fill}/><rect x="${n(x + w * 0.22)}" y="${n(y - h)}" width="${n(w * 0.28)}" height="${n(h)}" fill="#000" opacity="0.12"/>`;
      key = [x, y - h / 2];
    } else {
      if (shape !== "bottle") warn(`${where}认不出的产品形状「${shape}」，按瓶子画`);
      const rr = Math.min(w, h) * 0.12;
      svg =
        `<rect x="${n(x - w / 2)}" y="${n(y - 0.62 * h)}" width="${n(w)}" height="${n(0.62 * h)}" rx="${n(rr)}" ${fill}/>` +
        `<rect x="${n(x - w * 0.2)}" y="${n(y - 0.86 * h)}" width="${n(w * 0.4)}" height="${n(0.26 * h)}" ${fill}/>` +
        `<rect x="${n(x - w * 0.23)}" y="${n(y - h)}" width="${n(w * 0.46)}" height="${n(0.15 * h)}" rx="${n(rr * 0.4)}" ${fill}/>` +
        `<rect x="${n(x - w / 2)}" y="${n(y - 0.46 * h)}" width="${n(w)}" height="${n(0.24 * h)}" fill="#fff" opacity="0.5"/>`;
      key = [x, y - h / 2];
    }
  } else if (type === "tree") {
    const tw = Math.max(0.03 * H, w * 0.09);
    const ox = x;
    const oy = y - 0.66 * h;
    const ry = 0.34 * h;
    svg =
      `<rect x="${n(x - tw / 2)}" y="${n(oy)}" width="${n(tw)}" height="${n(y - oy)}" ${scenery}/>` +
      `<circle cx="${n(ox - w * 0.24)}" cy="${n(oy + ry * 0.18)}" r="${n(w * 0.26)}" ${scenery}/>` +
      `<circle cx="${n(ox + w * 0.24)}" cy="${n(oy + ry * 0.18)}" r="${n(w * 0.26)}" ${scenery}/>` +
      `<circle cx="${n(ox)}" cy="${n(oy - ry * 0.16)}" r="${n(w * 0.3)}" ${scenery}/>`;
    key = [x, oy];
    ring = Math.max(w, h) * 0.6;
  } else if (type === "mountain") {
    svg = `<path d="M${n(x - w / 2)} ${n(y)} L${n(x)} ${n(y - h)} L${n(x + w / 2)} ${n(y)} Z" ${scenery}/><path d="M${n(x - w * 0.11)} ${n(y - h * 0.78)} L${n(x)} ${n(y - h)} L${n(x + w * 0.11)} ${n(y - h * 0.78)} Z" fill="#fff" opacity="0.5"/>`;
    key = [x, y - h / 2];
    ring = Math.max(w, h) * 0.6;
  } else if (type === "hill") {
    svg = `<path d="M${n(x - w / 2)} ${n(y)} Q${n(x)} ${n(y - 2 * h)} ${n(x + w / 2)} ${n(y)} Z" ${scenery}/>`;
    key = [x, y - h / 2];
    ring = Math.max(w, h) * 0.6;
  } else if (type === "rock") {
    svg = `<path d="M${n(x - w / 2)} ${n(y)} L${n(x - w * 0.22)} ${n(y - h)} L${n(x + w * 0.2)} ${n(y - h * 0.82)} L${n(x + w / 2)} ${n(y)} Z" ${scenery}/>`;
    key = [x, y - h / 2];
    ring = Math.max(w, h) * 0.6;
  } else if (type === "building") {
    svg = `<rect x="${n(x - w / 2)}" y="${n(y - h)}" width="${n(w)}" height="${n(h)}" ${scenery}/><line x1="${n(x - w / 2)}" y1="${n(y - h)}" x2="${n(x + w / 2)}" y2="${n(y - h)}" stroke="#fff" stroke-opacity="0.6" stroke-width="1"/>`;
    key = [x, y - h / 2];
    ring = Math.max(w, h) * 0.62;
  } else if (type === "sun") {
    const r = h / 2;
    svg = `<circle cx="${n(x)}" cy="${n(y)}" r="${n(r * 3.2)}" fill="${C.light}" opacity="0.16"/><circle cx="${n(x)}" cy="${n(y)}" r="${n(r * 2)}" fill="${C.light}" opacity="0.22"/><circle cx="${n(x)}" cy="${n(y)}" r="${n(r)}" fill="#ffe9a8"/>`;
    top = y - r;
    bottom = y + r;
    halfW = r;
    ring = r * 2.4;
  }
  if (!svg) {
    const r = Math.max(5, fs * 0.42);
    svg = `<circle cx="${n(x)}" cy="${n(y)}" r="${n(r)}" fill="none" stroke="${C.accent}" stroke-width="2.4"/><circle cx="${n(x)}" cy="${n(y)}" r="${n(r * 0.38)}" fill="${C.accent}"/>`;
    top = y - r;
    bottom = y + r;
    halfW = r;
    ring = r * 2.4;
  }
  const at = s.labelAt ?? dv.labelAt;
  const midY = type === "face" ? key[1] : (top + bottom) / 2; // 面部的侧边标签和眼睛齐平
  const label =
    at === "top" ? { x, y: top - fs * 1.1, align: "center" }
    : at === "left" ? { x: x - halfW, y: midY, align: "right" }
    : at === "right" ? { x: x + halfW, y: midY, align: "left" }
    : { x, y: bottom + fs * 1.5, align: "center" };
  return {
    svg,
    key,
    ring,
    focus: s.focus === true ? `<circle cx="${n(key[0])}" cy="${n(key[1])}" r="${n(ring)}" fill="none" stroke="#fff" stroke-width="1.3" stroke-dasharray="5 4" opacity="0.9"/>` : "",
    label: s.label ? tag(label.x, label.y, String(s.label), fs, { align: label.align }).svg : "",
  };
}

// 取景框示意图：按画幅比例画的方框，里面是三分线、主体、引导线、留白
function frameSvg(shot, ratio, ctx) {
  const f = shot.frame;
  const wide = ratio.w / ratio.h;
  const W = wide >= 1 ? LONG : Math.round((LONG * ratio.w) / ratio.h);
  const H = wide >= 1 ? Math.round((LONG * ratio.h) / ratio.w) : LONG;
  const fs = Math.round(between(W * 0.036, 13, 18));
  const uid = `f${ctx.idx}`;
  const where = `${ctx.where}的取景框示意`;
  unknownKeys(f, KNOWN.frame, where, ctx.warn);
  const X = (v, d) => coord(v, d, "x", where, ctx.warn, -0.5, 1.5) * W;
  const Y = (v, d) => coord(v, d, "y", where, ctx.warn, -0.5, 1.5) * H;
  const g = []; // 画面里的东西
  const t = []; // 盖在最上面的标签
  const tag = labeler(W, H);
  g.push(
    `<defs><linearGradient id="${uid}s" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${C.skyTop}"/><stop offset="1" stop-color="${C.skyBottom}"/></linearGradient></defs>`,
    `<rect width="${W}" height="${H}" fill="url(#${uid}s)"/>`,
  );

  // 区域：留白、前景、水面、亮区
  let lightId = 0;
  for (const a of list(f.areas, "areas", where, ctx.warn)) {
    if (!a || typeof a !== "object") {
      ctx.warn(`${where}的区域要写成对象`);
      continue;
    }
    unknownKeys(a, KNOWN.area, `${where}的区域`, ctx.warn);
    const kind = AREA_KINDS.includes(a.kind) ? a.kind : (a.kind && ctx.warn(`${where}的区域类型「${a.kind}」认不出，按「留白」画`), "space");
    const raw = Array.isArray(a.rect)
      ? [
          [a.rect[0], a.rect[1]],
          [a.rect[0] + a.rect[2], a.rect[1]],
          [a.rect[0] + a.rect[2], a.rect[1] + a.rect[3]],
          [a.rect[0], a.rect[1] + a.rect[3]],
        ]
      : list(a.points, "points", `${where}的区域`, ctx.warn);
    if (raw.length < 3) {
      ctx.warn(`${where}的区域要给 points（至少三个点的多边形）或 rect（[x, y, 宽, 高]）`);
      continue;
    }
    const pts = raw.map((p) => [X(p[0], 0), Y(p[1], 0)]);
    if (kind === "light") {
      lightId++;
      const [cx, cy] = centroid(pts);
      const rx = Math.max(...pts.map((p) => p[0])) - Math.min(...pts.map((p) => p[0]));
      const ry = Math.max(...pts.map((p) => p[1])) - Math.min(...pts.map((p) => p[1]));
      g.push(
        `<defs><radialGradient id="${uid}l${lightId}"><stop offset="0" stop-color="${C.light}" stop-opacity="0.5"/><stop offset="1" stop-color="${C.light}" stop-opacity="0"/></radialGradient></defs>`,
        `<ellipse cx="${n(cx)}" cy="${n(cy)}" rx="${n(rx / 2)}" ry="${n(ry / 2)}" fill="url(#${uid}l${lightId})"/>`,
      );
    } else {
      const style = kind === "space" ? `fill="${C.space}" stroke="${C.spaceLine}" stroke-width="1" stroke-dasharray="5 4"` : kind === "foreground" ? `fill="${C.foreground}"` : `fill="${C.water}"`;
      g.push(`<path d="${pathOf(pts)} Z" ${style}/>`);
    }
    if (a.label) {
      // dx、dy 是标签相对区域中心的挪动量，单位是字高
      const [cx, cy] = centroid(pts);
      const dx = Number.isFinite(Number(a.dx)) ? Number(a.dx) * fs : 0;
      const dy = Number.isFinite(Number(a.dy)) ? Number(a.dy) * fs : 0;
      t.push(tag(cx + dx, cy + dy, String(a.label), fs * 0.92, { fill: kind === "foreground" ? "rgba(8,13,20,0.9)" : C.tag }).svg);
    }
  }

  // 地平线或台面线；horizonLabel 写成空字符串就不标名字
  if (f.horizon !== undefined) {
    const hy = Y(f.horizon, 0.5);
    g.push(`<rect x="0" y="${n(hy)}" width="${W}" height="${n(Math.max(0, H - hy))}" fill="${C.ground}" opacity="0.55"/>`);
    g.push(`<line x1="0" y1="${n(hy)}" x2="${W}" y2="${n(hy)}" stroke="#fff" stroke-width="1.2" stroke-dasharray="6 4" opacity="0.8"/>`);
    if (f.horizonLabel !== "") t.push(tag(W - 4, hy, String(f.horizonLabel ?? "地平线"), fs * 0.85, { align: "right" }).svg);
  }

  // 主体：按数组顺序画，写在前面的在后面
  for (const s of list(f.subjects, "subjects", where, ctx.warn)) {
    const d = drawSubject(s, W, H, fs, where, ctx.warn, tag);
    if (!d) continue;
    g.push(d.svg);
    t.push(d.label);
    if (d.focus) g.push(d.focus);
  }

  // 框中框：压在四周或角上的遮挡物
  for (const o of list(f.frames, "frames", where, ctx.warn)) {
    if (!o || typeof o !== "object") {
      ctx.warn(`${where}的框中框要写成对象`);
      continue;
    }
    unknownKeys(o, KNOWN.occluder, `${where}的框中框`, ctx.warn);
    const tpx = (Number(o.thickness) > 0 ? Number(o.thickness) : 0.07) * Math.min(W, H);
    if (o.kind === "arch") {
      const i = (Number(o.inset) > 0 ? Number(o.inset) : 0.08) * Math.min(W, H);
      const rad = (W - 2 * i) / 2;
      g.push(`<path d="M0 0 H${W} V${H} H0 Z M${n(i)} ${H} V${n(i + rad)} A${n(rad)} ${n(rad)} 0 0 1 ${n(W - i)} ${n(i + rad)} V${H} Z" fill="${C.occluder}" fill-rule="evenodd"/>`);
    } else if (o.kind === "corners") {
      const rx = tpx * 1.5;
      const ry = tpx * 1.5;
      g.push(
        `<path d="M0 0 L${n(rx)} 0 Q${n(rx * 0.3)} ${n(ry * 0.75)} 0 ${n(ry)} Z M${W} 0 L${n(W - rx)} 0 Q${n(W - rx * 0.3)} ${n(ry * 0.75)} ${W} ${n(ry)} Z M0 ${H} L${n(rx)} ${H} Q${n(rx * 0.3)} ${n(H - ry * 0.75)} 0 ${n(H - ry)} Z M${W} ${H} L${n(W - rx)} ${H} Q${n(W - rx * 0.3)} ${n(H - ry * 0.75)} ${W} ${n(H - ry)} Z" fill="${C.occluder}"/>`,
      );
    } else {
      if (o.kind && o.kind !== "band") ctx.warn(`${where}的框中框类型「${o.kind}」认不出，按贴边压条画`);
      const sides = list(o.sides, "sides", `${where}的框中框`, ctx.warn).map(String);
      if (!sides.length) sides.push("top", "bottom", "left", "right");
      for (const side of sides) {
        if (side === "top") g.push(`<rect x="0" y="0" width="${W}" height="${n(tpx)}" fill="${C.occluder}"/>`);
        else if (side === "bottom") g.push(`<rect x="0" y="${n(H - tpx)}" width="${W}" height="${n(tpx)}" fill="${C.occluder}"/>`);
        else if (side === "left") g.push(`<rect x="0" y="0" width="${n(tpx)}" height="${H}" fill="${C.occluder}"/>`);
        else if (side === "right") g.push(`<rect x="${n(W - tpx)}" y="0" width="${n(tpx)}" height="${H}" fill="${C.occluder}"/>`);
        else ctx.warn(`${where}的框中框，边「${side}」认不出，只能写 top、bottom、left、right`);
      }
    }
  }

  // 线：引导线、视线、运动方向、轮廓线
  for (const l of list(f.lines, "lines", where, ctx.warn)) {
    if (!l || typeof l !== "object") {
      ctx.warn(`${where}的线要写成对象`);
      continue;
    }
    unknownKeys(l, KNOWN.line, `${where}的线`, ctx.warn);
    const kind = l.kind ?? "leading";
    if (!LINE_KINDS[kind]) {
      ctx.warn(`${where}的线类型「${l.kind}」认不出，按引导线画（可选 leading、gaze、motion、edge）`);
    }
    const style = LINE_KINDS[kind] ?? LINE_KINDS.leading;
    const raw = list(l.points, "points", `${where}的线`, ctx.warn);
    const pts = raw.filter((p) => Array.isArray(p)).map((p) => [X(p[0], 0), Y(p[1], 0)]);
    if (pts.length < 2) {
      ctx.warn(`${where}的线至少要两个点，每个点写成 [x, y]`);
      continue;
    }
    g.push(`<path d="${pathOf(pts)}" fill="none" stroke="${style.color}" stroke-width="${style.width}"${style.dash ? ` stroke-dasharray="${style.dash}"` : ""} stroke-linecap="round" stroke-linejoin="round"/>`);
    if (style.arrow) g.push(arrowHead(pts, fs * 0.7, style.color));
    if (l.label) {
      // 标签放在最后一段靠箭头的位置，通常那是空的地方
      const a = pts[pts.length - 2];
      const b = pts[pts.length - 1];
      const mx = a[0] + (b[0] - a[0]) * 0.68;
      const my = a[1] + (b[1] - a[1]) * 0.68 - fs * 1.3;
      t.push(tag(between(mx, 0, W), between(my, 0, H), String(l.label), fs * 0.92).svg);
    }
  }

  // 网格
  const grid = f.grid ?? "thirds";
  if (grid === "none") {
    // 不画网格
  } else if (grid === "center") {
    g.push(`<line x1="${n(W / 2)}" y1="0" x2="${n(W / 2)}" y2="${H}" stroke="#fff" opacity="0.35"/><line x1="0" y1="${n(H / 2)}" x2="${W}" y2="${n(H / 2)}" stroke="#fff" opacity="0.35"/><line x1="0" y1="0" x2="${W}" y2="${H}" stroke="#fff" opacity="0.14"/><line x1="${W}" y1="0" x2="0" y2="${H}" stroke="#fff" opacity="0.14"/>`);
  } else {
    if (!["thirds", "phi"].includes(grid)) ctx.warn(`${where}的网格「${grid}」认不出，按三分线画（可选 thirds、phi、center、none）`);
    const pos = grid === "phi" ? [0.382, 0.618] : [1 / 3, 2 / 3];
    for (const p of pos) g.push(`<line x1="${n(p * W)}" y1="0" x2="${n(p * W)}" y2="${H}" stroke="#fff" opacity="0.28"/><line x1="0" y1="${n(p * H)}" x2="${W}" y2="${n(p * H)}" stroke="#fff" opacity="0.28"/>`);
    for (const px of pos) for (const py of pos) g.push(`<circle cx="${n(px * W)}" cy="${n(py * H)}" r="2.4" fill="#fff" opacity="0.6"/>`);
  }
  g.push(`<rect x="0.5" y="0.5" width="${W - 1}" height="${H - 1}" fill="none" stroke="rgba(255,255,255,0.55)"/>`);

  // 标注：一个点配一句话
  for (const note of list(f.notes, "notes", where, ctx.warn)) {
    if (!note || typeof note !== "object" || !note.text) {
      ctx.warn(`${where}的标注要写成 { x, y, text }`);
      continue;
    }
    unknownKeys(note, KNOWN.note, `${where}的标注`, ctx.warn);
    const px = X(note.x, 0.5);
    const py = Y(note.y, 0.5);
    const dx = Number.isFinite(Number(note.dx)) ? Number(note.dx) * fs : fs * 0.8;
    const dy = Number.isFinite(Number(note.dy)) ? Number(note.dy) * fs : -fs * 1.1;
    const box = tag(px + dx, py + dy, String(note.text), fs * 0.92);
    g.push(`<line x1="${n(px)}" y1="${n(py)}" x2="${n(box.cx)}" y2="${n(box.cy)}" stroke="#fff" stroke-width="0.9" opacity="0.7"/><circle cx="${n(px)}" cy="${n(py)}" r="2.8" fill="#fff"/>`);
    t.push(box.svg);
  }

  const shape = ratio.vertical ? "竖" : ratio.w === ratio.h ? "方" : "横";
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" font-family="${FONT}" role="img" aria-label="${esc(`镜头「${shot.name}」的取景框示意`)}">${g.join("")}${t.join("")}</svg>`;
  return { svg, caption: `取景框示意 · ${ratio.name} ${shape} · 按数据画的示意，不是照片` };
}

const centroid = (pts) => [pts.reduce((s, p) => s + p[0], 0) / pts.length, pts.reduce((s, p) => s + p[1], 0) / pts.length];

// 这个画幅下，镜头能看到多宽（度）：俯视图里画视场用
function fovOf(lens, ratio, sensor) {
  const f = Number(lens);
  if (!(f > 0)) return null;
  const sw = sensor === "m43" ? 17.3 : sensor === "aps-c" ? 23.6 : 36;
  const sh = sensor === "m43" ? 13 : sensor === "aps-c" ? 15.6 : 24;
  const wide = Math.max(ratio.w / ratio.h, ratio.h / ratio.w);
  const L = wide >= sw / sh ? sw : sh * wide;
  return ((2 * Math.atan(L / (2 * f)) * 180) / Math.PI);
}

// 俯视机位示意图：站在哪、朝哪拍、光从哪来
function planSvg(shot, ratio, ctx) {
  const p = shot.plan;
  const S = 480;
  const fs = 14;
  const uid = `p${ctx.idx}`;
  const where = `${ctx.where}的俯视机位示意`;
  unknownKeys(p, KNOWN.planView, where, ctx.warn);
  const cam = p.camera && typeof p.camera === "object" ? p.camera : {};
  unknownKeys(cam, KNOWN.camera, `${where}的 camera`, ctx.warn);
  const cx = coord(cam.x, 0.5, "x", where, ctx.warn) * S;
  const cy = coord(cam.y, 0.86, "y", where, ctx.warn) * S;
  const dir = Number.isFinite(Number(cam.dir)) ? Number(cam.dir) : 0;
  const wantFov = Number(cam.fov);
  const fov = wantFov > 0 && wantFov < 170 ? wantFov : (fovOf(cam.lens, ratioOf(cam.ratio) ?? ratio, cam.sensor) ?? 60);
  const vec = (deg, len = 1) => [Math.sin((deg * Math.PI) / 180) * len, -Math.cos((deg * Math.PI) / 180) * len];
  const X = (v, d) => coord(v, d, "x", where, ctx.warn) * S;
  const Y = (v, d) => coord(v, d, "y", where, ctx.warn) * S;
  const g = [];
  const t = [];
  const tag = labeler(S, S);
  g.push(`<defs><radialGradient id="${uid}bg"><stop offset="0" stop-color="#182534"/><stop offset="1" stop-color="${C.canvas}"/></radialGradient></defs>`, `<rect width="${S}" height="${S}" fill="url(#${uid}bg)"/>`);

  // 道具和背景
  for (const pr of list(p.props, "props", where, ctx.warn)) {
    if (!pr || typeof pr !== "object") {
      ctx.warn(`${where}的道具要写成对象`);
      continue;
    }
    unknownKeys(pr, KNOWN.prop, `${where}的道具`, ctx.warn);
    const type = pr.type ?? (pr.points ? "poly" : "rect");
    const style = `fill="${C.prop}" stroke="${C.propLine}" stroke-width="1" stroke-linejoin="round"`;
    let shape = "";
    let at = [0, 0];
    if (type === "line") {
      const pts = list(pr.points, "points", `${where}的道具`, ctx.warn).filter((q) => Array.isArray(q)).map((q) => [X(q[0], 0), Y(q[1], 0)]);
      if (pts.length < 2) {
        ctx.warn(`${where}的道具（线）至少要两个点`);
        continue;
      }
      shape = `<path d="${pathOf(pts)}" fill="none" stroke="${C.propLine}" stroke-width="4" stroke-linecap="round"/>`;
      at = middleOf(pts[0], pts[pts.length - 1]);
      at[1] -= fs * 1.6;
    } else if (type === "circle") {
      const r = ((Number(pr.r) > 0 ? Number(pr.r) : Number(pr.w) > 0 ? Number(pr.w) / 2 : 0.06) * S);
      at = [X(pr.x, 0.3), Y(pr.y, 0.3)];
      shape = `<circle cx="${n(at[0])}" cy="${n(at[1])}" r="${n(r)}" ${style}/>`;
    } else if (type === "poly") {
      const pts = list(pr.points, "points", `${where}的道具`, ctx.warn).filter((q) => Array.isArray(q)).map((q) => [X(q[0], 0), Y(q[1], 0)]);
      if (pts.length < 3) {
        ctx.warn(`${where}的道具（多边形）至少要三个点`);
        continue;
      }
      shape = `<path d="${pathOf(pts)} Z" ${style}/>`;
      at = centroid(pts);
    } else {
      const w = (Number(pr.w) > 0 ? Number(pr.w) : 0.3) * S;
      const h = (Number(pr.h) > 0 ? Number(pr.h) : 0.1) * S;
      const x0 = X(pr.x, 0.35);
      const y0 = Y(pr.y, 0.2);
      at = [x0 + w / 2, y0 + h / 2];
      shape = `<rect x="${n(x0)}" y="${n(y0)}" width="${n(w)}" height="${n(h)}" rx="4" ${style}/>`;
    }
    g.push(shape);
    if (pr.label) t.push(tag(at[0], at[1], String(pr.label), fs, { fill: "rgba(40,56,72,0.92)" }).svg);
  }

  // 视场
  const subjects = list(p.subjects, "subjects", where, ctx.warn).filter((s) => s && typeof s === "object");
  const reach = Math.max(S * 0.45, ...subjects.map((s) => Math.hypot(coord(s.x, 0.5, "x", where, ctx.warn) * S - cx, coord(s.y, 0.4, "y", where, ctx.warn) * S - cy)));
  const L = between(reach * 1.4, S * 0.4, S * 0.98);
  const p1 = [cx + vec(dir - fov / 2)[0] * L, cy + vec(dir - fov / 2)[1] * L];
  const p2 = [cx + vec(dir + fov / 2)[0] * L, cy + vec(dir + fov / 2)[1] * L];
  g.push(
    `<defs><linearGradient id="${uid}c" gradientUnits="userSpaceOnUse" x1="${n(cx)}" y1="${n(cy)}" x2="${n(cx + vec(dir)[0] * L)}" y2="${n(cy + vec(dir)[1] * L)}"><stop offset="0" stop-color="${C.lead}" stop-opacity="0.34"/><stop offset="1" stop-color="${C.lead}" stop-opacity="0.05"/></linearGradient></defs>`,
    `<path d="M${n(cx)} ${n(cy)} L${n(p1[0])} ${n(p1[1])} A${n(L)} ${n(L)} 0 0 1 ${n(p2[0])} ${n(p2[1])} Z" fill="url(#${uid}c)"/>`,
    `<line x1="${n(cx)}" y1="${n(cy)}" x2="${n(p1[0])}" y2="${n(p1[1])}" stroke="${C.lead}" stroke-opacity="0.5"/><line x1="${n(cx)}" y1="${n(cy)}" x2="${n(p2[0])}" y2="${n(p2[1])}" stroke="${C.lead}" stroke-opacity="0.5"/>`,
  );
  // 视角标在机位前方、视场锥的顶角处
  const ahead = fs * 2.6 + 16;
  t.push(tag(cx + vec(dir)[0] * ahead, cy + vec(dir)[1] * ahead, `视角约 ${Math.round(fov)}°`, fs * 0.9, { fill: "rgba(20,70,84,0.9)" }).svg);

  // 主体
  for (const s of subjects) {
    unknownKeys(s, KNOWN.planSubject, `${where}的主体`, ctx.warn);
    const sx = X(s.x, 0.5);
    const sy = Y(s.y, 0.4);
    const label = String(s.label ?? "主体");
    const angle = (Math.atan2(sx - cx, -(sy - cy)) * 180) / Math.PI;
    const off = Math.abs((((angle - dir + 180) % 360) + 360) % 360 - 180);
    if (off > fov / 2 + 0.5) ctx.warn(`${where}里，主体「${label}」不在视场内（偏离镜头朝向 ${Math.round(off)}°，视角约 ${Math.round(fov)}°）：检查 camera.dir 或主体坐标`);
    if (s.distance) {
      g.push(`<line x1="${n(cx)}" y1="${n(cy)}" x2="${n(sx)}" y2="${n(sy)}" stroke="#fff" stroke-opacity="0.35" stroke-dasharray="3 5" stroke-width="1"/>`);
      // 距离标在这条虚线的旁边，不压着线
      const len = Math.hypot(sx - cx, sy - cy) || 1;
      const side = (sx - cx) / len > 0.2 ? -1 : 1;
      t.push(tag((cx + sx) / 2 + (-(sy - cy) / len) * fs * 1.7 * side, (cy + sy) / 2 + ((sx - cx) / len) * fs * 1.7 * side, String(s.distance), fs * 0.88).svg);
    }
    const kind = s.kind ?? "subject";
    if (kind === "person") {
      const f = Number(s.facing);
      const tick = Number.isFinite(f) ? `<line x1="${n(sx)}" y1="${n(sy)}" x2="${n(sx + vec(f)[0] * 17)}" y2="${n(sy + vec(f)[1] * 17)}" stroke="${C.accent}" stroke-width="2.5" stroke-linecap="round"/>` : "";
      g.push(`<circle cx="${n(sx)}" cy="${n(sy)}" r="9" fill="${C.accent}" stroke="${C.ink}" stroke-width="1"/>${tick}`);
    } else if (kind === "product") {
      g.push(`<rect x="${n(sx - 9)}" y="${n(sy - 9)}" width="18" height="18" rx="4" fill="${C.accent}" stroke="${C.ink}" stroke-width="1"/>`);
    } else {
      g.push(`<path d="M${n(sx)} ${n(sy - 11)} L${n(sx + 11)} ${n(sy)} L${n(sx)} ${n(sy + 11)} L${n(sx - 11)} ${n(sy)} Z" fill="${C.accent}" stroke="${C.ink}" stroke-width="1"/>`);
    }
    t.push(tag(sx + 15, sy, label, fs, { align: "left" }).svg);
  }

  // 相机：镜头朝向 dir（0 是向上，顺时针为正）
  g.push(
    `<g transform="translate(${n(cx)} ${n(cy)}) rotate(${n(dir)})"><path d="M-10 -22 L10 -22 L7 -12 L-7 -12 Z" fill="${C.lead}"/><rect x="-17" y="-13" width="34" height="25" rx="5" fill="#e9eef3" stroke="${C.canvas}" stroke-width="1.5"/><circle cx="0" cy="0" r="4.5" fill="${C.canvas}"/></g>`,
  );
  t.push(tag(cx - vec(dir)[0] * 30, cy - vec(dir)[1] * 30, "机位", fs * 0.9).svg);

  // 光：dir 是光传播的方向，光源画在它来的那一侧
  let lightName = "";
  if (p.light && typeof p.light === "object") {
    unknownKeys(p.light, KNOWN.light, `${where}的 light`, ctx.warn);
    const ld = Number(p.light.dir);
    if (!Number.isFinite(ld)) ctx.warn(`${where}的光要给 dir（光传播的方向，0 是向上，顺时针为正）`);
    else {
      const [ux, uy] = vec(ld + 180);
      const sx = S / 2 + ux * S * 0.42;
      const sy = S / 2 + uy * S * 0.42;
      const icon =
        p.light.kind === "soft"
          ? `<rect x="${n(sx - 8)}" y="${n(sy - 8)}" width="16" height="16" rx="3" fill="#cfe8ff"/>`
          : `<circle cx="${n(sx)}" cy="${n(sy)}" r="7" fill="#ffe9a8"/>${[0, 45, 90, 135, 180, 225, 270, 315].map((a) => `<line x1="${n(sx + vec(a)[0] * 10)}" y1="${n(sy + vec(a)[1] * 10)}" x2="${n(sx + vec(a)[0] * 13)}" y2="${n(sy + vec(a)[1] * 13)}" stroke="#ffe9a8" stroke-width="1.6" stroke-linecap="round"/>`).join("")}`;
      const start = [sx + vec(ld)[0] * 15, sy + vec(ld)[1] * 15];
      const end = [sx + vec(ld)[0] * 62, sy + vec(ld)[1] * 62];
      g.push(`<line x1="${n(start[0])}" y1="${n(start[1])}" x2="${n(end[0])}" y2="${n(end[1])}" stroke="#ffe9a8" stroke-width="2.4" stroke-linecap="round"/>${arrowHead([start, end], 11, "#ffe9a8")}`, icon);
      t.push(tag(sx - ux * 24, sy - uy * 24, String(p.light.label ?? "光"), fs * 0.92, { fill: "rgba(90,62,8,0.92)" }).svg);
      // 光位：光传播方向和镜头朝向的夹角。顺光是光从摄影师背后打向主体
      const r = ((((ld - dir + 180) % 360) + 360) % 360) - 180;
      const a = Math.abs(r);
      const name = a < 30 ? "顺光" : a < 60 ? "侧顺光" : a < 120 ? "侧光" : a < 150 ? "侧逆光" : "逆光";
      lightName = `${name}${a < 5 || a > 175 ? "" : r > 0 ? "，从画面左侧来" : "，从画面右侧来"}`;
    }
  }

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${S} ${S}" font-family="${FONT}" role="img" aria-label="${esc(`镜头「${shot.name}」的俯视机位示意`)}">${g.join("")}${t.join("")}</svg>`;
  return {
    svg,
    caption: `俯视机位示意（非等比，距离以标注为准）${lightName ? ` · 光位：${lightName}` : ""}`,
  };
}

function middleOf(a, b) {
  return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
}

function textOf(v) {
  if (v === undefined || v === null || v === "") return "";
  if (typeof v === "string" || typeof v === "number") return String(v);
  if (typeof v === "object" && !Array.isArray(v)) return Object.values(v)
    .map((x) => (x && typeof x === "object" ? "" : String(x)))
    .filter(Boolean)
    .join(" · ");
  return "";
}

function checkItems(v, where, warn) {
  return list(v, "checklist", where, warn).map((it) => {
    if (typeof it === "string") return { text: it };
    if (it && typeof it === "object") {
      unknownKeys(it, KNOWN.check, where, warn);
      return { text: String(it.text ?? ""), note: it.note ? String(it.note) : "", key: it.key === true };
    }
    return { text: String(it) };
  });
}

function decisionsOf(d, where, warn) {
  if (Array.isArray(d)) return Object.fromEntries(DECISIONS.map(([k], i) => [k, textOf(d[i])]));
  if (d && typeof d === "object") {
    unknownKeys(d, DECISIONS.map(([k]) => k), `${where}的 decisions`, warn);
    return Object.fromEntries(DECISIONS.map(([k]) => [k, textOf(d[k])]));
  }
  warn(`${where}的 decisions 要写成对象，键是 what、where、frame、place、lead、cut`);
  return null;
}

// 整理方案：逐镜头画图，收集要回头检查的事
function prepare(plan) {
  const warnings = [];
  const warn = (text) => warnings.push(text);
  if (!plan || typeof plan !== "object" || Array.isArray(plan)) fail("清单数据要是一个 JSON 对象");
  unknownKeys(plan, KNOWN.plan, "清单数据", warn);
  if (!Array.isArray(plan.shots) || !plan.shots.length) fail("清单数据里要有 shots，至少一个镜头");
  const baseRatio = ratioOf(plan.ratio ?? "3:2");
  if (!baseRatio) warn(`清单数据的画幅比例「${plan.ratio}」认不出，按 3:2 画（写成 4:5 或 0.8 这样的形式）`);
  const base = baseRatio ?? ratioOf("3:2");

  const genre = plan.genre ?? "general";
  let genreChecks = null;
  if (plan.genre_checks !== undefined) {
    genreChecks = { name: `${plan.genre === "portrait" ? "人像" : plan.genre === "landscape" ? "风光" : plan.genre === "product" ? "产品" : "本题材"}加查`, items: list(plan.genre_checks, "genre_checks", "清单数据", warn).map(String) };
  } else if (GENRE_CHECKS[genre]) genreChecks = GENRE_CHECKS[genre];
  else if (genre !== "general") warn(`清单数据的题材「${genre}」认不出，没有加查清单（可选 portrait、landscape、product、general）`);

  const shots = plan.shots.map((shot, i) => {
    const named = shot && typeof shot === "object" ? textOf(shot.name) : "";
    const where = `镜头 ${i + 1}${named ? `「${named}」` : " "}`; // 没名字时补一个空格，提示读起来才通顺
    if (!shot || typeof shot !== "object") fail(`镜头 ${i + 1} 要写成对象`);
    if (!named) warn(`${where}没有名字（name）`);
    unknownKeys(shot, KNOWN.shot, where, warn);
    const r = shot.ratio === undefined ? base : ratioOf(shot.ratio);
    if (!r) warn(`${where}的画幅比例「${shot.ratio}」认不出，按 ${base.name} 画（写成 4:5 或 0.8 这样的形式）`);
    const ratio = r ?? base;
    let decisions = null;
    if (shot.decisions === undefined) warn(`${where}没有写六问（decisions）`);
    else {
      decisions = decisionsOf(shot.decisions, where, warn);
      if (decisions) {
        const missing = DECISIONS.filter(([k]) => !decisions[k]).map(([, name]) => name);
        if (missing.length === DECISIONS.length) warn(`${where}的六问一个都没答（decisions）`);
        else if (missing.length) warn(`${where}的六问没答完：缺 ${missing.join("、")}`);
      }
    }
    const checklist = checkItems(shot.checklist, `${where}的现场动作`, warn);
    if (!checklist.length) warn(`${where}没有现场动作清单（checklist）`);
    if (!textOf(shot.fallback)) warn(`${where}没有「现场不对时怎么办」（fallback）`);
    const item = {
      i,
      name: textOf(shot.name) || `镜头 ${i + 1}`,
      intent: textOf(shot.intent),
      watch: textOf(shot.watch),
      tags: list(shot.tags, "tags", where, warn).map(String),
      ratio,
      settings: textOf(shot.settings),
      decisions,
      checklist,
      fallback: textOf(shot.fallback),
      frame: null,
      plan: null,
    };
    if (shot.frame !== undefined) {
      if (typeof shot.frame === "object") item.frame = frameSvg({ name: item.name, frame: shot.frame }, ratio, { idx: i + 1, where, warn });
      else warn(`${where}的取景框示意（frame）要写成对象`);
    }
    if (shot.plan !== undefined) {
      if (typeof shot.plan === "object") item.plan = planSvg({ name: item.name, plan: shot.plan }, ratio, { idx: i + 1, where, warn });
      else warn(`${where}的俯视机位示意（plan）要写成对象`);
    }
    return item;
  });
  return { shots, genre, genreChecks, warnings };
}

const CSS = `
:root{--ink:#1f2933;--muted:#616e7c;--line:#e1e6eb;--bg:#f4f5f7;--card:#fff;--accent:#d98a0b;--accent-soft:#fff5df;--ok:#2f9e63}
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{margin:0;font-family:-apple-system,"PingFang SC","Microsoft YaHei","Noto Sans CJK SC","Segoe UI",sans-serif;color:var(--ink);background:var(--bg);line-height:1.65;font-size:15px}
.wrap{max-width:1080px;margin:0 auto;padding:14px 12px 48px}
.top{background:#1f2a37;color:#fff;border-radius:16px;padding:18px 18px 16px;margin-bottom:12px}
.eyebrow{font-size:12px;letter-spacing:.08em;color:#f6c453}
h1{font-size:20px;line-height:1.35;margin:4px 0 6px}
.subtitle{margin:0;font-size:13px;color:#cbd5e1}
.meta{margin:8px 0 0;font-size:13px;color:#cbd5e1;display:flex;flex-wrap:wrap;gap:2px 14px}
.intent{margin:10px 0 0;font-size:14px;color:#e5ebf0}
.bar{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;margin-top:14px}
.progress{font-size:13px;color:#f6c453}
.tools{display:flex;gap:8px;flex-wrap:wrap}
button{font:inherit;font-size:13px;padding:6px 14px;border-radius:999px;border:1px solid rgba(255,255,255,.4);background:rgba(255,255,255,.08);color:#fff;cursor:pointer}
.panel,.shot{background:var(--card);border:1px solid var(--line);border-radius:16px;padding:16px;margin-bottom:12px}
.panel h2,.shot h3{font-size:15px;margin:0 0 8px}
.toc{display:flex;flex-wrap:wrap;gap:6px;margin:0 0 12px}
.toc a{font-size:13px;color:var(--ink);text-decoration:none;padding:2px 11px;border-radius:999px;background:#fff;border:1px solid var(--line)}
ol.ten{display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:4px 18px;margin:0;padding:0;list-style:none;counter-reset:ten}
ol.ten li{counter-increment:ten;display:flex;gap:9px;font-size:13.5px;padding:5px 0;align-items:flex-start}
ol.ten li::before{content:counter(ten);flex:none;width:22px;height:22px;border-radius:50%;background:#1f2a37;color:#fff;font-size:12px;display:flex;align-items:center;justify-content:center;margin-top:2px}
ol.ten b{margin-right:4px}
ol.ten span{color:var(--muted)}
ul.plain{margin:0;padding:0;list-style:none;display:grid;grid-template-columns:minmax(0,1fr);gap:0 28px}
ul.plain li{display:flex;gap:9px;font-size:13.5px;padding:3px 0;color:var(--muted);align-items:flex-start}
ul.plain li::before{content:"";flex:none;width:6px;height:6px;border-radius:50%;background:#9aa7b4;margin-top:9px}
.sub{margin-top:14px;padding-top:12px;border-top:1px solid var(--line)}
.sub h3{margin-bottom:4px}
.shot{transition:opacity .2s}
.shot.is-done{border-color:var(--ok)}
.shot.is-done .body{opacity:.55}
.head{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
.num{font-variant-numeric:tabular-nums;font-weight:700;color:var(--accent)}
.shot h2{font-size:17px;line-height:1.4;margin:0;flex:1 1 160px}
.chips{display:flex;gap:6px;flex-wrap:wrap}
.chip{font-size:12px;padding:1px 9px;border-radius:999px;background:#eef1f4;color:var(--muted);white-space:nowrap}
.done{display:flex;align-items:center;gap:6px;font-size:13px;color:var(--muted);cursor:pointer;white-space:nowrap}
.done input,.checks input{width:20px;height:20px;margin:0;accent-color:var(--ok);flex:none;cursor:pointer}
.watch{margin:12px 0 0;padding:8px 12px;background:var(--accent-soft);border-left:3px solid var(--accent);border-radius:0 8px 8px 0;font-size:14px}
.lead-line{margin:8px 0 0;color:var(--muted);font-size:14px}
.grid{display:grid;grid-template-columns:minmax(0,1fr);gap:14px;margin-top:12px}
figure{margin:0}
.view{background:#0b1219;border-radius:12px;padding:8px}
.view svg{display:block;width:100%;height:auto;border-radius:7px}
figcaption{font-size:12px;color:var(--muted);margin-top:6px;text-align:center}
.settings{margin:12px 0 0;padding:8px 12px;background:#eef3f7;border-radius:8px;font-size:14px;font-variant-numeric:tabular-nums}
.checks{list-style:none;margin:10px 0 0;padding:0}
.checks li{display:flex;gap:10px;align-items:flex-start;padding:7px 0;border-bottom:1px dashed var(--line);font-size:14.5px;cursor:pointer}
.checks li:last-child{border-bottom:0}
.checks li.key span{font-weight:700;color:var(--accent)}
.checks li:has(input:checked) .txt{color:var(--muted);text-decoration:line-through}
.checks small{display:block;color:var(--muted);text-decoration:none;font-size:12.5px}
.fallback{margin:12px 0 0;padding:8px 12px;background:#f1f6f3;border-left:3px solid var(--ok);border-radius:0 8px 8px 0;font-size:14px}
details{margin-top:12px;border-top:1px solid var(--line);padding-top:10px}
summary{cursor:pointer;font-size:14px;color:var(--muted)}
table.dec{width:100%;border-collapse:collapse;font-size:13.5px;margin-top:8px}
.dec th,.dec td{text-align:left;vertical-align:top;padding:6px 8px;border-bottom:1px solid var(--line)}
.dec th{width:4.6em;color:var(--muted);font-weight:600;white-space:nowrap}
.dec tr:last-child th,.dec tr:last-child td{border-bottom:0}
footer{text-align:center;font-size:12px;color:var(--muted);margin-top:20px}
@media (min-width:900px){.grid{grid-template-columns:minmax(0,430px)minmax(0,1fr);align-items:start}.wrap{padding:20px 16px 56px}ul.plain{grid-template-columns:repeat(2,minmax(0,1fr))}}
@media print{body{background:#fff;font-size:10.5pt}.wrap{padding:0;max-width:none}.tools,.toc{display:none}.top{background:#fff;color:#000;border-bottom:2px solid #000;border-radius:0}.eyebrow,.progress,.meta,.subtitle{color:#333}.intent{color:#000}.panel,.shot{border:1px solid #999;break-inside:avoid}.checks li{cursor:default}}
`;

const JS = `
(function () {
  var KEY = "shot-card:" + document.body.getAttribute("data-key");
  var boxes = Array.prototype.slice.call(document.querySelectorAll("input[type=checkbox][data-id]"));
  var state = {};
  try { state = JSON.parse(localStorage.getItem(KEY) || "{}") || {}; } catch (e) { state = {}; }
  function save() { try { localStorage.setItem(KEY, JSON.stringify(state)); } catch (e) {} }
  boxes.forEach(function (b) { b.checked = !!state[b.getAttribute("data-id")]; });
  function paint() {
    var done = 0;
    var cards = document.querySelectorAll(".shot");
    for (var i = 0; i < cards.length; i++) if (state["done-" + cards[i].getAttribute("data-i")]) done++;
    for (var j = 0; j < cards.length; j++) cards[j].classList.toggle("is-done", !!state["done-" + cards[j].getAttribute("data-i")]);
    var p = document.getElementById("progress");
    if (p) p.textContent = cards.length ? "已拍 " + done + " / " + cards.length : "";
  }
  document.addEventListener("change", function (e) {
    var t = e.target;
    if (!t || !t.getAttribute || !t.getAttribute("data-id")) return;
    state[t.getAttribute("data-id")] = t.checked;
    save();
    paint();
  });
  var reset = document.getElementById("reset");
  if (reset) reset.addEventListener("click", function () {
    if (!window.confirm("清空所有勾选？")) return;
    state = {};
    save();
    boxes.forEach(function (b) { b.checked = false; });
    paint();
  });
  var print = document.getElementById("print");
  if (print) print.addEventListener("click", function () { window.print(); });
  if (window.innerWidth < 900) {
    var open = document.querySelectorAll("details.dec");
    for (var k = 0; k < open.length; k++) open[k].open = false;
  }
  var opened = [];
  window.addEventListener("beforeprint", function () {
    opened = [];
    var all = document.querySelectorAll("details");
    for (var m = 0; m < all.length; m++) { opened.push(all[m].open); all[m].open = true; }
  });
  window.addEventListener("afterprint", function () {
    var all = document.querySelectorAll("details");
    for (var q = 0; q < all.length; q++) all[q].open = opened[q];
  });
  paint();
})();
`;

function render(plan, model) {
  const e = esc;
  const { shots } = model;
  const meta = [plan.date, plan.time, plan.location, plan.gear].filter(textOf).map((x) => `<span>${e(textOf(x))}</span>`).join("");
  const notes = list(plan.notes, "notes", "清单数据", () => {}).map(String);
  const prep = list(plan.prep, "prep", "清单数据", () => {}).map(String);
  const toc = shots.map((s) => `<a href="#shot-${s.i}">${String(s.i + 1).padStart(2, "0")} ${e(s.name)}</a>`).join("");

  const cards = shots
    .map((s) => {
      const shape = s.ratio.vertical ? "竖" : s.ratio.w === s.ratio.h ? "方" : "横";
      const chips = [`${s.ratio.name} ${shape}`, ...s.tags].map((c) => `<span class="chip">${e(c)}</span>`).join("");
      const views = [];
      if (s.frame) views.push(`<figure><div class="view">${s.frame.svg}</div><figcaption>${e(s.frame.caption)}</figcaption></figure>`);
      if (s.plan) views.push(`<figure><div class="view">${s.plan.svg}</div><figcaption>${e(s.plan.caption)}</figcaption></figure>`);
      const checks = s.checklist
        .map((c, j) => `<li class="${c.key ? "key" : ""}"><input type="checkbox" id="s${s.i}-${j}" data-id="s${s.i}-${j}"><label class="txt" for="s${s.i}-${j}"><span>${e(c.text)}</span>${c.note ? `<small>${e(c.note)}</small>` : ""}</label></li>`)
        .join("");
      const dec = s.decisions
        ? `<details class="dec" open><summary>这个镜头是怎么想清楚的（六问）</summary><table class="dec">${DECISIONS.map(([k, name]) => `<tr><th>${name}</th><td>${e(s.decisions[k])}</td></tr>`).join("")}</table></details>`
        : "";
      return `<section class="shot" id="shot-${s.i}" data-i="${s.i}">
  <div class="head"><span class="num">${String(s.i + 1).padStart(2, "0")}</span><h2>${e(s.name)}</h2><span class="chips">${chips}</span><label class="done"><input type="checkbox" data-id="done-${s.i}"> 拍完</label></div>
  <div class="body">
  ${s.watch ? `<p class="watch"><b>最容易出错：</b>${e(s.watch)}</p>` : ""}
  ${s.intent ? `<p class="lead-line">${e(s.intent)}</p>` : ""}
  <div class="grid">
    <div>${views.join("")}${s.settings ? `<p class="settings"><b>参数起点</b>　${e(s.settings)}</p>` : ""}</div>
    <div>${s.checklist.length ? `<h3>现场动作</h3><ol class="checks">${checks}</ol>` : ""}${s.fallback ? `<p class="fallback"><b>现场不对时</b>　${e(s.fallback)}</p>` : ""}${dec}</div>
  </div>
  </div>
</section>`;
    })
    .join("");

  const genreBlock = model.genreChecks
    ? `<div class="sub"><h3>${e(model.genreChecks.name)}</h3><ul class="plain">${model.genreChecks.items.map((x) => `<li>${e(x)}</li>`).join("")}</ul></div>`
    : "";
  const prepBlock = prep.length
    ? `<div class="sub"><h3>出发前</h3><ol class="checks">${prep.map((x, j) => `<li><input type="checkbox" id="prep-${j}" data-id="prep-${j}"><label class="txt" for="prep-${j}"><span>${e(x)}</span></label></li>`).join("")}</ol></div>`
    : "";
  const notesBlock = notes.length ? `<div class="sub"><h3>备注</h3><ul class="plain">${notes.map((x) => `<li>${e(x)}</li>`).join("")}</ul></div>` : "";

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${e(textOf(plan.title) || "现场清单卡")}</title>
<style>${CSS}</style>
</head>
<body data-key="${hash(JSON.stringify(plan))}">
<div class="wrap">
<header class="top">
  <div class="eyebrow">现场清单卡 · 按快门前先把画面想清楚</div>
  <h1>${e(textOf(plan.title) || "现场清单卡")}</h1>
  ${textOf(plan.subtitle) ? `<p class="subtitle">${e(textOf(plan.subtitle))}</p>` : ""}
  ${meta ? `<p class="meta">${meta}</p>` : ""}
  ${textOf(plan.intent) ? `<p class="intent">${e(textOf(plan.intent))}</p>` : ""}
  <div class="bar"><span class="progress" id="progress"></span><span class="tools"><button type="button" id="print">打印 / 存成 PDF</button><button type="button" id="reset">清空勾选</button></span></div>
</header>
<nav class="toc">${toc}</nav>
<section class="panel">
  <h2>快门前十查</h2>
  <ol class="ten">${TEN.map(([t, d]) => `<li><div><b>${t}</b><span>${d}</span></div></li>`).join("")}</ol>
  ${genreBlock}${prepBlock}${notesBlock}
</section>
${cards}
<footer>示意图按方案数据绘制，不是照片；现场以实际光线和场地为准。<br>由摄影构图设计插件生成 · 勾选状态只保存在本机浏览器里</footer>
</div>
<script>${JS}</script>
</body>
</html>
`;
}

async function main() {
  const argv = process.argv.slice(2);
  const opts = { "-o": null, "--svg-dir": null };
  const rest = [];
  for (let i = 0; i < argv.length; i++) {
    if (opts[argv[i]] !== undefined && argv[i + 1] && !argv[i + 1].startsWith("-")) opts[argv[i]] = argv[++i];
    else if (argv[i] === "-o" || argv[i] === "--svg-dir") fail(`${argv[i]} 后面要写路径`);
    else rest.push(argv[i]);
  }
  if (rest.length !== 1 || argv.includes("--help")) {
    out("用法：node build-shot-card.mjs <清单数据.json> [-o <输出.html>] [--svg-dir <目录>]");
    process.exit(rest.length ? 1 : 0);
  }
  const source = resolve(rest[0]);
  let plan;
  try {
    plan = JSON.parse(await readFile(source, "utf8"));
  } catch (error) {
    fail(`读不了清单数据「${source}」：${error.message}`);
  }
  const model = prepare(plan);
  const html = render(plan, model);

  const target = opts["-o"] ? resolve(opts["-o"]) : join(dirname(source), basename(source, ".json").replace(/-shot-plan$/, "") + (/-shot-plan\.json$/.test(source) ? "-shot-card.html" : ".html"));
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, html, "utf8");

  let svgDir = null;
  if (opts["--svg-dir"]) {
    svgDir = resolve(opts["--svg-dir"]);
    await mkdir(svgDir, { recursive: true });
    for (const s of model.shots) {
      const no = String(s.i + 1).padStart(2, "0");
      if (s.frame) await writeFile(join(svgDir, `${no}-frame.svg`), s.frame.svg, "utf8");
      if (s.plan) await writeFile(join(svgDir, `${no}-plan.svg`), s.plan.svg, "utf8");
    }
  }

  const ratios = [...new Set(model.shots.map((s) => s.ratio.name))];
  const frames = model.shots.filter((s) => s.frame).length;
  const plans = model.shots.filter((s) => s.plan).length;
  out(`清单卡已生成：${target}`);
  out(`  ${model.shots.length} 个镜头 · 画幅 ${ratios.join("、")} · 取景框示意 ${frames} 张 · 俯视机位示意 ${plans} 张${svgDir ? ` · 示意图另存到 ${svgDir}` : ""}`);
  if (model.warnings.length) {
    out("需要回头检查：");
    for (const w of model.warnings) out(`  - ${w}`);
  } else out("没有需要回头检查的事。");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
