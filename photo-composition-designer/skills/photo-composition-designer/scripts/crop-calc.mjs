#!/usr/bin/env node
// 裁剪方案：在原图里找出目标比例的裁剪框，让主体落点落在想要的位置，给出像素坐标和裁后的分辨率。
// 零依赖，需要 Node.js 18 及以上。只读照片，不改照片。
//
//   node crop-calc.mjs --size 6000x4000 --ratio 4:5 [--subject x,y --at x,y] [--keep x,y …] [--margin 0.05]
//                     [--scale 0.8 | --width 2400] [--json]
//   node crop-calc.mjs --file <照片> --ratio 4:5 …        尺寸和旋转方向从照片里读
//
//   --subject  主体的关键点在原图里的位置。比例坐标，左上角 0,0，右下角 1,1，按看图时看到的方向
//   --at       这个点在裁好的图里要落到的位置，不写则居中
//   --keep     必须留在画面里的点，可以给多个
//   --margin   保留点离裁剪框边缘的最小距离，占裁剪框边长的比例，默认 0.05
//   --scale    裁剪框相对「这个比例下能取到的最大框」的大小，默认 1；或用 --width 直接给裁后的宽度（像素）
//
// 坐标也可以写成百分比（52%,31%）或像素（3120,1240）。裁剪框默认取这个比例下能取到的最大框。

import { basename } from "node:path";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { imageInfo } from "./image-info.mjs";

const RATIOS = [
  [3, 2],
  [4, 3],
  [1, 1],
  [4, 5],
  [16, 9],
  [21, 9],
  [5, 4],
];
const THIRD = 1 / 3;

const out = (s = "") => process.stdout.write(s + "\n");
function fail(msg) {
  console.error(msg);
  process.exit(1);
}

function width(s) {
  let w = 0;
  for (const ch of s) w += ch.codePointAt(0) > 0x2e7f ? 2 : 1;
  return w;
}
function row(label, value) {
  out(label + " ".repeat(Math.max(1, 16 - width(label))) + value);
}
const pct = (n) => `${(n * 100).toFixed(1).replace(/\.0$/, "")}%`;

// --keep 后面可以跟多个点
function parse(argv) {
  const flags = {};
  const rest = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--keep") {
      const list = [];
      while (argv[i + 1] !== undefined && !argv[i + 1].startsWith("--")) list.push(argv[++i]);
      flags.keep = [...(flags.keep ?? []), ...list];
    } else if (a.startsWith("--")) {
      const next = argv[i + 1];
      flags[a.slice(2)] = next !== undefined && !next.startsWith("--") ? argv[++i] : true;
    } else rest.push(a);
  }
  return { flags, rest };
}

// "4:5" "3x2" 或数字 1.5 → { w, h, name }
function ratioOf(v) {
  const s = String(v).trim();
  const pair = /^(\d+(?:\.\d+)?)\s*[:x×/]\s*(\d+(?:\.\d+)?)$/.exec(s);
  if (pair) {
    let w = Number(pair[1]);
    let h = Number(pair[2]);
    if (!(w > 0 && h > 0)) fail(`无法识别比例「${v}」，请写成 4:5 这样的形式`);
    for (let k = 0; k < 6 && !(Number.isInteger(w) && Number.isInteger(h)); k++) {
      w *= 10;
      h *= 10;
    }
    let a = Math.round(w);
    let b = Math.round(h);
    while (b) [a, b] = [b, a % b];
    const g = a || 1;
    return { w: Math.round(w / g), h: Math.round(h / g), name: `${Math.round(w / g)}:${Math.round(h / g)}` };
  }
  const r = Number(s);
  if (!Number.isFinite(r) || r <= 0) fail(`无法识别比例「${v}」，请写成 4:5 这样的形式`);
  for (let h = 1; h <= 60; h++) {
    const w = Math.round(r * h);
    if (w > 0 && Math.abs(w / h - r) / r < 0.002) return { w, h, name: `${w}:${h}` };
  }
  fail(`无法识别比例「${v}」，请写成 4:5 这样的形式`);
  return null;
}

// 一个点：比例（0.52,0.31）、百分比（52%,31%）或像素（3120,1240）
function point(s, W, H, name) {
  const m = /^(\d+(?:\.\d+)?)(%?),(\d+(?:\.\d+)?)(%?)$/.exec(String(s).trim().replace(/\s+/g, ""));
  if (!m) fail(`${name} 的坐标「${s}」看不懂，请写成 0.52,0.31 或 52%,31%`);
  const x = Number(m[1]) / (m[2] ? 100 : 1);
  const y = Number(m[3]) / (m[4] ? 100 : 1);
  const fx = x <= 1 ? x : x / W;
  const fy = y <= 1 ? y : y / H;
  if (fx < 0 || fx > 1 || fy < 0 || fy > 1) fail(`${name} 的坐标「${s}」超出了画面`);
  return { x: fx, y: fy };
}

const between = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

// 这个比例下能取到的最大裁剪框
function maxCrop(W, H, r) {
  const cw = W / H > r ? Math.floor(H * r) : W;
  return { cw, ch: Math.round(cw / r) };
}

// 保留点加上边距后，这个比例装不装得下
function fitsAll(W, H, ratio, keep, margin) {
  const { cw, ch } = maxCrop(W, H, ratio.w / ratio.h);
  const xs = keep.map((p) => p.x * W);
  const ys = keep.map((p) => p.y * H);
  return Math.max(...xs) - Math.min(...xs) <= (1 - 2 * margin) * cw && Math.max(...ys) - Math.min(...ys) <= (1 - 2 * margin) * ch;
}

// 把落点说成三分线：上三分线与右侧三分线的交点
function describe(x, y) {
  const near = (v) => {
    const cands = [
      [THIRD, 0.012],
      [1 - THIRD, 0.012],
      [0.5, 0.012],
    ].find(([c, tol]) => Math.abs(v - c) <= tol);
    return cands ? cands[0] : null;
  };
  if (x === null || y === null) return "";
  const nx = near(x);
  const ny = near(y);
  if (nx === null || ny === null) return "";
  const nameX = (v) => (v === 0.5 ? "中线" : v < 0.5 ? "左侧三分线" : "右侧三分线");
  const nameY = (v) => (v === 0.5 ? "中线" : v < 0.5 ? "上三分线" : "下三分线");
  return `${nameY(ny)}与${nameX(nx)}的交点`;
}

// 看图方向下的一个点，换算成文件里存储的方向。入参是边界的坐标（裁剪框的边），所以用「总长减它」而不是「总长减一再减它」
function toStored(x, y, o, Ws, Hs) {
  const map = {
    1: [x, y],
    2: [Ws - x, y],
    3: [Ws - x, Hs - y],
    4: [x, Hs - y],
    5: [y, x],
    6: [y, Hs - x],
    7: [Ws - y, Hs - x],
    8: [Ws - y, x],
  };
  return map[o] ?? map[1];
}

function calc({ W, H, ratio, subject, at, keep, margin, scale, cropWidth }) {
  const r = ratio.w / ratio.h;
  const max = maxCrop(W, H, r);
  let cw = max.cw;
  let clamped = false;
  if (cropWidth !== undefined) {
    if (cropWidth > max.cw) clamped = true;
    cw = Math.min(max.cw, Math.floor(cropWidth));
  } else if (scale !== undefined) cw = Math.max(1, Math.floor(max.cw * scale));
  const ch = Math.round(cw / r);

  // 想要的位置：主体落点优先；没有主体就把保留点放在正中；都没有则居中
  let left;
  let top;
  if (subject) {
    left = subject.x * W - (at?.x ?? 0.5) * cw;
    top = subject.y * H - (at?.y ?? 0.5) * ch;
  } else if (keep.length) {
    const xs = keep.map((p) => p.x * W);
    const ys = keep.map((p) => p.y * H);
    left = (Math.min(...xs) + Math.max(...xs)) / 2 - cw / 2;
    top = (Math.min(...ys) + Math.max(...ys)) / 2 - ch / 2;
  } else {
    left = (W - cw) / 2;
    top = (H - ch) / 2;
  }

  // 保留点的约束：裁剪框的左边界、上边界各自允许落在什么范围
  let loX = 0;
  let hiX = W - cw;
  let loY = 0;
  let hiY = H - ch;
  for (const p of keep) {
    loX = Math.max(loX, p.x * W - (1 - margin) * cw);
    hiX = Math.min(hiX, p.x * W - margin * cw);
    loY = Math.max(loY, p.y * H - (1 - margin) * ch);
    hiY = Math.min(hiY, p.y * H - margin * ch);
  }
  const fitsX = loX <= hiX + 1e-9;
  const fitsY = loY <= hiY + 1e-9;
  left = Math.round(fitsX ? between(left, loX, hiX) : between(left, 0, W - cw));
  top = Math.round(fitsY ? between(top, loY, hiY) : between(top, 0, H - ch));

  const inside = (p) => {
    const dx = p.x * W - left;
    const dy = p.y * H - top;
    return { x: dx / cw, y: dy / ch, ok: dx >= margin * cw - 0.51 && dx <= (1 - margin) * cw + 0.51 && dy >= margin * ch - 0.51 && dy <= (1 - margin) * ch + 0.51 };
  };
  const keepResult = keep.map((p) => ({ ...p, ...inside(p) }));
  const landed = subject ? { x: (subject.x * W - left) / cw, y: (subject.y * H - top) / ch } : null;
  const target = subject ? { x: at?.x ?? 0.5, y: at?.y ?? 0.5 } : null;
  const deviates = landed && target && (Math.abs(landed.x - target.x) > 0.01 || Math.abs(landed.y - target.y) > 0.01);
  const fits = keepResult.every((p) => p.ok);

  // 落点被画面边缘挡住时，算一算裁剪框缩到多宽，主体就能落到想要的位置
  let alt = null;
  if (subject && at && deviates) {
    const limits = [max.cw];
    if (at.x > 0) limits.push((subject.x * W) / at.x);
    if (at.x < 1) limits.push((W * (1 - subject.x)) / (1 - at.x));
    if (at.y > 0) limits.push((r * subject.y * H) / at.y);
    if (at.y < 1) limits.push((r * H * (1 - subject.y)) / (1 - at.y));
    const fitW = Math.floor(Math.min(...limits));
    if (fitW >= 1 && fitW < cw) {
      const fitH = Math.round(fitW / r);
      const box = { left: Math.round(subject.x * W - at.x * fitW), top: Math.round(subject.y * H - at.y * fitH), width: fitW, height: fitH };
      const keepOk = keep.every((p) => p.x * W >= box.left && p.x * W <= box.left + fitW && p.y * H >= box.top && p.y * H <= box.top + fitH);
      alt = { ...box, megapixels: (fitW * fitH) / 1e6, keepOk };
    }
  }

  return {
    box: { left, top, width: cw, height: ch },
    range: { x1: left / W, x2: (left + cw) / W, y1: top / H, y2: (top + ch) / H },
    megapixels: (cw * ch) / 1e6,
    kept: (cw * ch) / (W * H),
    clamped,
    margin,
    landed,
    target,
    deviates,
    keep: keepResult,
    fits,
    alt,
    alternatives: !fits ? RATIOS.map(([w, h]) => ({ w, h })).filter((x) => fitsAll(W, H, x, keep, margin)).map((x) => `${x.w}:${x.h}`) : [],
  };
}

function print(result, W, H, ratio, info) {
  const { box } = result;
  const shape = ratio.w / ratio.h > 1 ? "横" : ratio.w / ratio.h < 1 ? "竖" : "方";
  const orient = info && info.orientation !== 1 ? `，照片带旋转标记（方向 ${info.orientation}）` : "";
  out(`裁剪计算    ${info ? `${basename(info.file)}，` : ""}看图时 ${W} × ${H} 像素${orient} · 目标比例 ${ratio.name} ${shape}`);
  out("");
  row("裁剪框", `x ${box.left} · y ${box.top} · 宽 ${box.width} · 高 ${box.height}（像素，从左上角起）`);
  row("在原图里的范围", `横向 ${pct(result.range.x1)} 到 ${pct(result.range.x2)} · 纵向 ${pct(result.range.y1)} 到 ${pct(result.range.y2)}`);
  row("裁后尺寸", `${box.width} × ${box.height} 像素，${(result.megapixels).toFixed(1).replace(/\.0$/, "")} 百万像素，是原图的 ${pct(result.kept)}`);
  row("按 300 dpi 印", `约 ${((box.width / 300) * 2.54).toFixed(0)} × ${((box.height / 300) * 2.54).toFixed(0)} 厘米（A4 是 21 × 30 厘米）`);
  if (result.clamped) row("注意", "--width 比这个比例下能取到的最大框还大，已按最大框算");

  if (result.landed) {
    const d = describe(result.landed.x, result.landed.y);
    const pos = `(${result.landed.x.toFixed(3)}, ${result.landed.y.toFixed(3)})${d ? `，${d}` : ""}`;
    if (result.deviates) {
      const want = `(${result.target.x.toFixed(3)}, ${result.target.y.toFixed(3)})`;
      row("主体落点", `落在 ${pos}；想要 ${want}，受画面边缘限制没能到位，横向差 ${pct(Math.abs(result.landed.x - result.target.x))}，纵向差 ${pct(Math.abs(result.landed.y - result.target.y))}`);
      const a = result.alt;
      if (a) {
        const share = a.width / maxCrop(W, H, ratio.w / ratio.h).cw;
        row("想让它到位", `裁剪框缩到宽 ${a.width} 以内（最大框的 ${pct(share)}）就可以：x ${a.left} · y ${a.top} · 宽 ${a.width} · 高 ${a.height}，裁后 ${a.megapixels.toFixed(1).replace(/\.0$/, "")} 百万像素${a.keepOk ? "" : "；但这个框装不下全部保留点"}${a.megapixels < 2 ? "；只剩这么点像素多半不够用，换个落点或重拍" : ""}`);
      } else row("想让它到位", "主体已经在画面边上，这个比例下再怎么裁都到不了想要的位置；换个落点，或者重拍");
    } else row("主体落点", `${pos}，到位`);
  }

  if (result.keep.length) {
    const outside = result.keep.filter((p) => !p.ok);
    if (!outside.length) {
      const nearest = Math.min(...result.keep.map((p) => Math.min(p.x, 1 - p.x, p.y, 1 - p.y)));
      row("保留点", `${result.keep.length} 个都在画面里，离边缘最近 ${pct(nearest)}`);
    } else {
      const which = outside.map((p) => `第 ${result.keep.indexOf(p) + 1} 个`).join("、");
      row("保留点", `${which}在这个比例下放不下（要留边距 ${pct(result.margin)}）${result.alternatives.length ? `。换成这些比例能全部装下：${result.alternatives.join("、")}` : "。这些点分得太开，任何常见比例都装不下，只能重拍或拼接"}`);
    }
  }

  if (info && info.orientation !== 1) {
    const corners = [
      [box.left, box.top],
      [box.left + box.width, box.top],
      [box.left, box.top + box.height],
      [box.left + box.width, box.top + box.height],
    ].map(([x, y]) => toStored(x, y, info.orientation, info.width, info.height));
    const sx = Math.min(...corners.map((c) => c[0]));
    const sy = Math.min(...corners.map((c) => c[1]));
    const sw = Math.max(...corners.map((c) => c[0])) - sx;
    const sh = Math.max(...corners.map((c) => c[1])) - sy;
    out("");
    row("按文件方向换算", `上面的坐标按看图时的方向。按文件里存储的方向（${info.width} × ${info.height}）：x ${sx} · y ${sy} · 宽 ${sw} · 高 ${sh}`);
  }
}

async function main() {
  const { flags, rest } = parse(process.argv.slice(2));
  const json = flags.json === true;
  if (rest.length || flags.help === true || !flags.ratio || flags.ratio === true || !(flags.size || flags.file)) {
    out("用法：node crop-calc.mjs (--size 宽x高 | --file 照片) --ratio 4:5 [--subject x,y --at x,y] [--keep x,y …]");
    out("      [--margin 0.05] [--scale 0.8 | --width 2400] [--json]");
    out("坐标按看图时看到的方向：比例（0.52,0.31）、百分比（52%,31%）或像素（3120,1240）。");
    process.exit(rest.length || flags.ratio ? 1 : 0);
  }
  const allowed = ["size", "file", "ratio", "subject", "at", "keep", "margin", "scale", "width", "json"];
  const unknown = Object.keys(flags).filter((k) => !allowed.includes(k));
  if (unknown.length) fail(`不认识参数 ${unknown.map((k) => "--" + k).join("、")}，写法见 node crop-calc.mjs --help`);

  let W;
  let H;
  let info = null;
  if (flags.file) {
    if (flags.file === true) fail("--file 后面要写照片的路径");
    if (flags.size) fail("--size 和 --file 只用给一个");
    try {
      info = await imageInfo(flags.file);
    } catch (error) {
      fail(`读不了「${flags.file}」：${error.message}`);
    }
    W = info.displayWidth;
    H = info.displayHeight;
  } else {
    const m = /^(\d+)\s*[x×*]\s*(\d+)$/.exec(String(flags.size));
    if (!m) fail("--size 要写成 6000x4000 这样的形式");
    W = Number(m[1]);
    H = Number(m[2]);
  }
  const ratio = ratioOf(flags.ratio);
  const subject = flags.subject === undefined ? null : point(flags.subject, W, H, "--subject");
  const at = flags.at === undefined || flags.at === true ? null : point(flags.at, W, H, "--at");
  const keep = (flags.keep ?? []).map((s) => point(s, W, H, "--keep"));
  const margin = flags.margin === undefined ? 0.05 : Number(flags.margin);
  if (!(margin >= 0 && margin < 0.5)) fail("--margin 要在 0 到 0.5 之间，比如 0.05");
  const scale = flags.scale === undefined ? undefined : Number(flags.scale);
  if (scale !== undefined && !(scale > 0 && scale <= 1)) fail("--scale 要在 0 到 1 之间，1 表示这个比例下能取到的最大框");
  const cropWidth = flags.width === undefined ? undefined : Number(flags.width);
  if (cropWidth !== undefined && !(cropWidth > 0)) fail("--width 要是裁后的宽度（像素）");
  if (at && !subject) fail("--at 要和 --subject 一起用：先说主体在哪，再说要把它放到哪");

  const result = calc({ W, H, ratio, subject, at, keep, margin, scale, cropWidth });
  if (json) out(JSON.stringify({ image: { width: W, height: H }, ratio: ratio.name, ...result }, null, 2));
  else print(result, W, H, ratio, info);
  if (!result.fits) process.exitCode = 2;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) main();
