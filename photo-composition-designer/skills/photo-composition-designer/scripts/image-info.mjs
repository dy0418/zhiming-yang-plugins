#!/usr/bin/env node
// 读照片：像素尺寸、旋转方向、显示尺寸，以及常见的拍摄信息（EXIF）。
// 零依赖，需要 Node.js 18 及以上。只读文件，不改文件，不联网；不读取 GPS 位置。
//
//   node image-info.mjs <图片> [<图片> …] [--json]
//
// JPEG、PNG、WebP、GIF、BMP 读尺寸；拍摄信息和旋转方向只从 JPEG 的 EXIF 里读。
// HEIC、AVIF 只读尺寸，不读旋转方向。

import { readFile } from "node:fs/promises";
import { basename } from "node:path";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";

const out = (s = "") => process.stdout.write(s + "\n");

function width(s) {
  let w = 0;
  for (const ch of s) w += ch.codePointAt(0) > 0x2e7f ? 2 : 1;
  return w;
}
function row(label, value) {
  out(label + " ".repeat(Math.max(1, 12 - width(label))) + value);
}

// 解析 JPEG：找第一帧的尺寸和 EXIF 段
function jpeg(buf) {
  let o = 2;
  let size;
  let exif;
  while (o + 4 <= buf.length) {
    if (buf[o] !== 0xff) {
      o++;
      continue;
    }
    const marker = buf[o + 1];
    if (marker === 0xff) {
      o++;
      continue;
    }
    // 没有长度的独立标记（SOI、RSTn、TEM）：跳过
    if (marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
      o += 2;
      continue;
    }
    const len = buf.readUInt16BE(o + 2);
    const start = o + 4;
    const end = o + 2 + len;
    const sof = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (sof && !size && start + 7 <= buf.length) size = { h: buf.readUInt16BE(start + 1), w: buf.readUInt16BE(start + 3) };
    else if (marker === 0xe1 && !exif && start + 6 <= buf.length && buf.toString("latin1", start, start + 6) === "Exif\0\0") exif = buf.subarray(start + 6, Math.min(end, buf.length));
    if (marker === 0xda || len < 2) break; // 到了图像数据就停
    o = end;
  }
  return { size, exif };
}

// 解析 EXIF 里的 TIFF 结构，只取构图点片用得上的几项
function exifOf(buf) {
  if (!buf || buf.length < 8) return {};
  const le = buf[0] === 0x49 && buf[1] === 0x49;
  if (!le && !(buf[0] === 0x4d && buf[1] === 0x4d)) return {};
  const u16 = (p) => (p + 2 <= buf.length ? buf["readUInt16" + (le ? "LE" : "BE")](p) : NaN);
  const u32 = (p) => (p + 4 <= buf.length ? buf["readUInt32" + (le ? "LE" : "BE")](p) : NaN);
  const s32 = (p) => (p + 4 <= buf.length ? buf["readInt32" + (le ? "LE" : "BE")](p) : NaN);
  const SIZE = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 6: 1, 7: 1, 8: 2, 9: 4, 10: 8, 11: 4, 12: 8 };

  function value(e) {
    const size = (SIZE[e.type] ?? 0) * e.count;
    if (!size) return undefined;
    const p = size <= 4 ? e.at : u32(e.at);
    if (!(p + size <= buf.length)) return undefined;
    if (e.type === 2) return buf.toString("utf8", p, p + e.count).replace(/\0+$/, "").trim();
    const one = (i) => {
      switch (e.type) {
        case 1:
        case 7:
          return buf[p + i];
        case 3:
          return u16(p + i * 2);
        case 4:
          return u32(p + i * 4);
        case 9:
          return s32(p + i * 4);
        case 5: {
          const d = u32(p + i * 8 + 4);
          const n = u32(p + i * 8);
          return d ? n / d : undefined;
        }
        case 10: {
          const d = s32(p + i * 8 + 4);
          const n = s32(p + i * 8);
          return d ? n / d : undefined;
        }
        default:
          return undefined;
      }
    };
    const arr = [];
    for (let i = 0; i < Math.min(e.count, 64); i++) arr.push(one(i));
    return arr.length === 1 ? arr[0] : arr;
  }
  function ifd(off) {
    const n = u16(off);
    if (!(n > 0) || n > 500) return new Map();
    const tags = new Map();
    for (let i = 0; i < n; i++) {
      const e = off + 2 + i * 12;
      if (e + 12 > buf.length) break;
      tags.set(u16(e), { type: u16(e + 2), count: u32(e + 4), at: e + 8 });
    }
    return tags;
  }

  const ifd0 = ifd(u32(4));
  const get = (tags, id) => (tags.has(id) ? value(tags.get(id)) : undefined);
  // 数值项：只认有限数字；个别软件把分数写成「分子、分母」两个整数，也接住
  const num = (tags, id) => {
    const v = get(tags, id);
    if (typeof v === "number") return Number.isFinite(v) && v > 0 ? v : undefined;
    if (Array.isArray(v) && v.length === 2 && v.every((x) => typeof x === "number")) {
      const q = v[0] / v[1];
      return Number.isFinite(q) && q > 0 ? q : undefined;
    }
    return undefined;
  };
  const text = (tags, id) => {
    const v = get(tags, id);
    return typeof v === "string" ? v : undefined;
  };
  const r = {};
  r.orientation = get(ifd0, 0x0112);
  r.model = [text(ifd0, 0x010f), text(ifd0, 0x0110)].filter(Boolean).join(" ");
  const ptr = get(ifd0, 0x8769);
  const exif = ptr ? ifd(ptr) : new Map();
  const iso = get(exif, 0x8827);
  r.iso = Array.isArray(iso) ? iso.find((x) => typeof x === "number") : typeof iso === "number" ? iso : undefined;
  r.exposure = num(exif, 0x829a);
  r.fnumber = num(exif, 0x829d);
  r.focal = num(exif, 0x920a);
  r.focal35 = num(exif, 0xa405);
  r.lens = text(exif, 0xa434);
  r.dateTime = text(exif, 0x9003);
  for (const k of Object.keys(r)) if (r[k] === undefined || r[k] === "") delete r[k];
  return r;
}

function png(buf) {
  if (buf.length < 24 || buf.readUInt32BE(0) !== 0x89504e47) return null;
  if (buf.toString("latin1", 12, 16) !== "IHDR") return null;
  const size = { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
  // PNG 可以带一个 eXIf 块，内容和 JPEG 里的 EXIF 一样
  let o = 8;
  while (o + 12 <= buf.length) {
    const len = buf.readUInt32BE(o);
    const type = buf.toString("latin1", o + 4, o + 8);
    if (type === "eXIf") return { ...size, exif: buf.subarray(o + 8, Math.min(o + 8 + len, buf.length)) };
    if (type === "IDAT" || type === "IEND") break;
    o += 12 + len;
  }
  return size;
}

function gif(buf) {
  if (buf.length < 10 || buf.toString("latin1", 0, 3) !== "GIF") return null;
  return { w: buf.readUInt16LE(6), h: buf.readUInt16LE(8) };
}

function bmp(buf) {
  if (buf.length < 26 || buf.toString("latin1", 0, 2) !== "BM") return null;
  return { w: Math.abs(buf.readInt32LE(18)), h: Math.abs(buf.readInt32LE(22)) };
}

function webp(buf) {
  if (buf.length < 16 || buf.toString("latin1", 0, 4) !== "RIFF" || buf.toString("latin1", 8, 12) !== "WEBP") return null;
  let o = 12;
  while (o + 8 <= buf.length) {
    const type = buf.toString("latin1", o, o + 4);
    const len = buf.readUInt32LE(o + 4);
    const d = o + 8;
    if (type === "VP8X") return { w: 1 + buf.readUIntLE(d + 4, 3), h: 1 + buf.readUIntLE(d + 7, 3) };
    if (type === "VP8 ") return { w: buf.readUInt16LE(d + 6) & 0x3fff, h: buf.readUInt16LE(d + 8) & 0x3fff };
    if (type === "VP8L") {
      const b = buf.readUInt32LE(d + 1);
      return { w: (b & 0x3fff) + 1, h: ((b >> 14) & 0x3fff) + 1 };
    }
    o = d + len + (len & 1);
  }
  return null;
}

// HEIC、AVIF：按 ISO 基础媒体格式逐层找 ispe（图像尺寸）
function isobmff(buf) {
  if (buf.length < 16 || buf.toString("latin1", 4, 8) !== "ftyp") return null;
  let size;
  const walk = (start, end, depth) => {
    if (depth > 6) return;
    let o = start;
    while (o + 8 <= end) {
      let s = buf.readUInt32BE(o);
      const type = buf.toString("latin1", o + 4, o + 8);
      let head = 8;
      if (s === 1) {
        if (o + 16 > end) break;
        s = Number(buf.readBigUInt64BE(o + 8));
        head = 16;
      } else if (s === 0) s = end - o;
      if (s < head) break;
      const boxEnd = Math.min(o + s, end);
      const inner = o + head;
      if (type === "meta") walk(inner + 4, boxEnd, depth + 1);
      else if (type === "iprp" || type === "ipco") walk(inner, boxEnd, depth + 1);
      else if (type === "ispe" && !size && inner + 12 <= boxEnd) size = { w: buf.readUInt32BE(inner + 4), h: buf.readUInt32BE(inner + 8) };
      o += s;
    }
  };
  walk(0, buf.length, 0);
  return size;
}

const RATIOS = [
  [3, 2],
  [4, 3],
  [1, 1],
  [4, 5],
  [16, 9],
  [21, 9],
  [5, 4],
];
function ratioName(w, h) {
  const r = Math.max(w / h, h / w);
  const known = RATIOS.find(([a, b]) => Math.abs(a / b - r) / r < 0.015);
  if (known) return w >= h ? `${known[0]}:${known[1]}` : `${known[1]}:${known[0]}`;
  return w >= h ? `${(w / h).toFixed(2)}:1` : `1:${(h / w).toFixed(2)}`;
}

const ORIENT = {
  1: "正常",
  2: "水平翻转",
  3: "旋转 180°",
  4: "垂直翻转",
  5: "顺时针转 90° 后水平翻转",
  6: "顺时针转 90°",
  7: "逆时针转 90° 后水平翻转",
  8: "逆时针转 90°",
};

const round1 = (n) => String(Math.round(n * 10) / 10);
const is = (buf, at, text) => buf.length >= at + text.length && buf.toString("latin1", at, at + text.length) === text;

/** 读一张照片：尺寸、方向、显示尺寸和拍摄信息。失败时抛错。 */
export async function imageInfo(file) {
  const buf = await readFile(file);
  let size;
  let format;
  let exif = {};
  let note = "";
  if (buf.length > 2 && buf[0] === 0xff && buf[1] === 0xd8) {
    const parsed = jpeg(buf);
    size = parsed.size;
    exif = exifOf(parsed.exif);
    format = "JPEG";
  } else if (is(buf, 0, "\x89PNG")) {
    size = png(buf);
    format = "PNG";
    exif = exifOf(size?.exif);
  } else if (is(buf, 0, "RIFF") && is(buf, 8, "WEBP")) {
    size = webp(buf);
    format = "WebP";
  } else if (is(buf, 0, "GIF")) {
    size = gif(buf);
    format = "GIF";
  } else if (is(buf, 0, "BM")) {
    size = bmp(buf);
    format = "BMP";
  } else if (is(buf, 4, "ftyp")) {
    size = isobmff(buf);
    const brand = buf.toString("latin1", 8, 12);
    format = /^avi/.test(brand) ? "AVIF" : /^he|mif/.test(brand) ? "HEIC" : "HEIF";
    note = `${format} 只读了尺寸，没有读旋转方向；看图软件显示的宽高如果和这里相反，以看图软件为准`;
  }
  if (!size || !(size.w > 0 && size.h > 0)) throw new Error("认不出这张图的尺寸（可能不是照片，或者是不支持的格式）");

  const orientation = [2, 3, 4, 5, 6, 7, 8].includes(exif.orientation) ? exif.orientation : 1;
  const turned = orientation >= 5;
  const displayWidth = turned ? size.h : size.w;
  const displayHeight = turned ? size.w : size.h;
  return {
    file,
    format,
    width: size.w,
    height: size.h,
    orientation,
    displayWidth,
    displayHeight,
    ratio: ratioName(displayWidth, displayHeight),
    exif,
    note,
  };
}

function showExif(exif) {
  const parts = [];
  if (exif.model) parts.push(exif.model);
  if (exif.lens) parts.push(exif.lens);
  return parts.join(" · ");
}

async function main() {
  const argv = process.argv.slice(2);
  const json = argv.includes("--json");
  const files = argv.filter((a) => !a.startsWith("--"));
  if (!files.length) {
    out("用法：node image-info.mjs <图片> [<图片> …] [--json]");
    process.exit(1);
  }
  const results = [];
  let failed = 0;
  for (const [i, file] of files.entries()) {
    if (!json && i) out("");
    try {
      const info = await imageInfo(file);
      results.push(info);
      if (json) continue;
      const { exif } = info;
      const orient = info.orientation === 1 ? "" : ` · 方向 ${info.orientation}（${ORIENT[info.orientation]}）`;
      const shape = info.displayWidth > info.displayHeight ? "横" : info.displayWidth < info.displayHeight ? "竖" : "方";
      out(`${basename(file)}    ${info.format}`);
      row("文件里的尺寸", `${info.width} × ${info.height} 像素${orient}`);
      row("看图时的尺寸", `${info.displayWidth} × ${info.displayHeight} 像素（${shape}，画幅 ${info.ratio}）`);
      const gear = showExif(exif);
      if (gear) row("器材", gear);
      if (typeof exif.focal === "number") {
        const eq = exif.focal35 && Math.round(exif.focal35) !== Math.round(exif.focal) ? `（35mm 等效约 ${Math.round(exif.focal35)} mm）` : "";
        row("焦距", `${round1(exif.focal)} mm${eq}`);
      }
      const exposure = [typeof exif.fnumber === "number" ? `f/${round1(exif.fnumber)}` : "", typeof exif.exposure === "number" ? (exif.exposure >= 1 ? `${round1(exif.exposure)} 秒` : `1/${Math.round(1 / exif.exposure)}`) : "", typeof exif.iso === "number" ? `ISO ${exif.iso}` : ""].filter(Boolean).join(" · ");
      if (exposure) row("曝光", exposure);
      if (exif.dateTime) row("拍摄时间", exif.dateTime.replace(/^(\d{4}):(\d{2}):(\d{2})/, "$1-$2-$3"));
      if (Object.keys(exif).length === 0) row("拍摄信息", "没有记录（可能是导出图、截图或经网络传输的图）");
      if (info.note) out(`  注意：${info.note}`);
    } catch (error) {
      failed++;
      results.push({ file, error: error.message });
      if (json) continue;
      out(`${basename(file)}    读不了：${error.message}`);
    }
  }
  if (json) out(JSON.stringify(results, null, 2));
  if (failed) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) main();
