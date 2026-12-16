// Image utilities, zero dependency: format sniffing, PNG read/write, resampling,
// exposure statistics and the two AI-label checks (metadata and visible watermark).
import { deflateSync, inflateSync } from "node:zlib";
import { JpegError, decodeJpeg, isJpeg, jpegInfo } from "./jpeg.mjs";

const PNG_SIG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const PNG_TYPE = { 0: "grey", 2: "rgb", 3: "palette", 4: "grey+alpha", 6: "rgba" };
const PNG_CHANNELS = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };

export class ImageError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "ImageError";
    this.code = code;
  }
}

export function sniffFormat(buf) {
  if (isJpeg(buf)) return "jpeg";
  if (buf.length > 8 && buf.subarray(0, 8).equals(PNG_SIG)) return "png";
  if (buf.length > 12 && buf.toString("latin1", 0, 4) === "RIFF" && buf.toString("latin1", 8, 12) === "WEBP") return "webp";
  if (buf.length > 6 && /^GIF8[79]a$/.test(buf.toString("latin1", 0, 6))) return "gif";
  return "unknown";
}

const hex = (buf) => Buffer.from(buf).toString("hex");

// Header-only: format, size and the APP1 / text metadata that may carry an AI label.
export function imageInfo(buf) {
  const format = sniffFormat(buf);
  const info = { format, bytes: buf.length, app1: [], texts: [] };
  if (format === "jpeg") {
    const j = jpegInfo(buf);
    Object.assign(info, { width: j.width, height: j.height, process: j.process, components: j.components });
    let pos = 2;
    while (pos + 4 <= buf.length) {
      const marker = buf[pos + 1];
      if (marker === 0xda || marker === 0xd9 || marker === undefined) break;
      if (marker === 0 || marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) { pos += 2; continue; }
      const len = buf.readUInt16BE(pos + 2);
      if (marker === 0xe1) info.app1.push(buf.subarray(pos + 4, pos + 2 + len).toString("latin1"));
      pos += 2 + len;
    }
  } else if (format === "png") {
    info.width = buf.readUInt32BE(16);
    info.height = buf.readUInt32BE(20);
    info.bitDepth = buf[24];
    info.colorType = PNG_TYPE[buf[25]] || `type ${buf[25]}`;
    info.interlace = buf[28];
    for (const text of pngTextChunks(buf)) info.texts.push(text);
  } else if (format === "webp") {
    // VP8 (lossy), VP8L (lossless) and VP8X (extended) headers.
    const tag = buf.toString("latin1", 12, 16);
    if (tag === "VP8 ") { info.width = buf.readUInt16LE(26) & 0x3fff; info.height = buf.readUInt16LE(28) & 0x3fff; }
    else if (tag === "VP8L") {
      const b = buf.readUInt32LE(21);
      info.width = (b & 0x3fff) + 1;
      info.height = ((b >> 14) & 0x3fff) + 1;
    } else if (tag === "VP8X") {
      info.width = 1 + (buf[24] | (buf[25] << 8) | (buf[26] << 16));
      info.height = 1 + (buf[27] | (buf[28] << 8) | (buf[29] << 16));
    }
  }
  return info;
}

function pngTextChunks(buf) {
  const out = [];
  let pos = 8;
  while (pos + 8 <= buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.toString("latin1", pos + 4, pos + 8);
    if (type === "IDAT") break;
    const data = buf.subarray(pos + 8, pos + 8 + len);
    if (type === "tEXt" || type === "zTXt" || type === "iTXt") {
      const nul = data.indexOf(0);
      const keyword = data.subarray(0, nul).toString("latin1");
      let text = null;
      try {
        if (type === "tEXt") text = data.subarray(nul + 1).toString("latin1");
        else if (type === "zTXt" && data[nul + 1] === 0) text = inflateSync(data.subarray(nul + 2)).toString("utf8");
        else if (type === "iTXt") {
          // iTXt: keyword NUL compressionFlag compressionMethod languageTag NUL translatedKeyword NUL text
          const body = data.subarray(nul + 1);
          let p = 2;
          while (p < body.length && body[p] !== 0) p++;
          p++;
          while (p < body.length && body[p] !== 0) p++;
          p++;
          const payload = body.subarray(p);
          text = (body[0] === 0 ? payload : inflateSync(payload)).toString("utf8");
        }
      } catch { /* unreadable text chunk: reported as raw bytes below */ }
      out.push({ keyword, text: text === null ? "" : text });
    } else if (type === "eXIf") out.push({ keyword: "eXIf", text: data.toString("latin1") });
    pos += 12 + len;
  }
  return out;
}

// ---- Implicit (metadata) label ------------------------------------------------
// The generator writes an XMP packet with TC260:AIGC="{"Label":"1",...}" into APP1.
// The IPTC digital source type is accepted as the alternative form.
export function implicitLabel(buf) {
  const info = imageInfo(buf);
  const haystack = [...info.app1, ...info.texts.map((t) => t.text)].map((s) => s.replace(/&quot;/g, '"').replace(/&#34;/g, '"')).join("\n");
  const tc260 = /TC260:AIGC="?\{[^}]*"Label"\s*:\s*"1"/.test(haystack) || /"Label"\s*:\s*"1"[^}]*"ContentProducer"/.test(haystack);
  const iptc = /trainedAlgorithmicMedia/.test(haystack);
  const producer = haystack.match(/"ContentProducer"\s*:\s*"([^"]+)"/);
  return { present: tc260 || iptc, scheme: tc260 ? "TC260:AIGC" : iptc ? "IPTC:trainedAlgorithmicMedia" : null, producer: producer ? producer[1] : null };
}

// ---- Decoding --------------------------------------------------------------------
// Full decode into RGB. JPEG needs the built-in decoder; WebP and GIF cannot be
// decoded here, so the caller treats those as "pixels unavailable".
export function decodeImage(buf) {
  const format = sniffFormat(buf);
  if (format === "jpeg") return { format, ...decodeJpeg(buf) };
  if (format === "png") return decodePng(buf);
  const info = imageInfo(buf);
  return { format, width: info.width, height: info.height, planes: null, meta: { app1: [], texts: info.texts }, undecodable: true };
}

export function decodePng(buf) {
  const width = buf.readUInt32BE(16), height = buf.readUInt32BE(20);
  const depth = buf[24], type = buf[25];
  if (buf[28] !== 0) throw new ImageError("interlaced", "不支持隔行扫描的 PNG（Adam7）");
  if (depth !== 8 && depth !== 16) throw new ImageError("depth", `不支持 ${depth} 位色深的 PNG`);
  if (!(type in PNG_CHANNELS)) throw new ImageError("colortype", `不支持的 PNG 颜色类型 ${type}`);
  const channels = PNG_CHANNELS[type];
  const bpp = depth === 16 ? channels * 2 : channels;
  const stride = width * bpp;
  const idat = [];
  let palette = null;
  let pos = 8;
  while (pos + 8 <= buf.length) {
    const len = buf.readUInt32BE(pos);
    const kind = buf.toString("latin1", pos + 4, pos + 8);
    const data = buf.subarray(pos + 8, pos + 8 + len);
    if (kind === "IDAT") idat.push(data);
    else if (kind === "PLTE") palette = data;
    else if (kind === "IEND") break;
    pos += 12 + len;
  }
  const raw = inflateSync(Buffer.concat(idat));
  const prev = Buffer.alloc(stride);
  const line = Buffer.alloc(stride);
  const rgb = new Uint8ClampedArray(width * height * 3);
  const step = depth === 16 ? 2 : 1;
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    raw.copy(line, 0, y * (stride + 1) + 1, (y + 1) * (stride + 1));
    unfilterRow(filter, line, prev, bpp);
    for (let x = 0; x < width; x++) {
      const s = x * bpp, d = (y * width + x) * 3;
      if (type === 2 || type === 6) {
        rgb[d] = line[s]; rgb[d + 1] = line[s + step]; rgb[d + 2] = line[s + 2 * step];
      } else if (type === 0 || type === 4) {
        rgb[d] = rgb[d + 1] = rgb[d + 2] = line[s];
      } else if (palette && line[x] * 3 + 2 < palette.length) {
        const p = line[x] * 3;
        rgb[d] = palette[p]; rgb[d + 1] = palette[p + 1]; rgb[d + 2] = palette[p + 2];
      } else throw new ImageError("palette", "索引色 PNG 缺少调色板");
    }
    line.copy(prev);
  }
  return { format: "png", width, height, rgb, planes: null, meta: { app1: [], texts: pngTextChunks(buf) } };
}

function unfilterRow(filter, line, prev, bpp) {
  const n = line.length;
  for (let i = 0; i < n; i++) {
    const a = i >= bpp ? line[i - bpp] : 0, b = prev[i], c = i >= bpp ? prev[i - bpp] : 0;
    let v = line[i];
    if (filter === 1) v += a;
    else if (filter === 2) v += b;
    else if (filter === 3) v += (a + b) >> 1;
    else if (filter === 4) {
      const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
      v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
    } else if (filter !== 0) throw new ImageError("filter", `未知的 PNG 行滤波器 ${filter}`);
    line[i] = v & 255;
  }
}

// ---- Colour and resampling --------------------------------------------------------
// Index and weight lists for one axis: a box of width `scale` when shrinking,
// the two nearest centres when enlarging.
function axis(srcLen, dstLen, forced) {
  const scale = forced || srcLen / dstLen;
  const index = [], weight = [];
  if (scale >= 1) {
    for (let d = 0; d < dstLen; d++) {
      const lo = d * scale, hi = lo + scale;
      const first = Math.floor(lo), last = Math.min(srcLen, Math.ceil(hi));
      const idx = [], w = [];
      let sum = 0;
      for (let i = first; i < last; i++) {
        const ov = Math.min(hi, i + 1) - Math.max(lo, i);
        if (ov > 0) { idx.push(i); w.push(ov); sum += ov; }
      }
      index.push(idx);
      weight.push(w.map((x) => x / sum));
    }
  } else {
    for (let d = 0; d < dstLen; d++) {
      const c = (d + 0.5) * scale - 0.5;
      const i0 = Math.max(0, Math.min(srcLen - 1, Math.floor(c)));
      const i1 = Math.min(srcLen - 1, i0 + 1);
      const f = Math.max(0, Math.min(1, c - i0));
      index.push([i0, i1]);
      weight.push([1 - f, f]);
    }
  }
  return { index, weight };
}

// Box filter when shrinking, bilinear when enlarging; separable, fractional edges.
// `realW` / `realH` are the meaningful size of the source when its buffer is padded
// to a whole number of 8x8 blocks (JPEG planes): samples beyond them replicate the edge.
// `stepX` / `stepY` fix the source step per output pixel. JPEG planes use the sampling
// ratio (1/2 for 4:2:0), because their samples sit at fixed positions whatever the width;
// deriving the step from the widths drifts on odd-sized pictures.
export function resample(src, srcW, srcH, dstW, dstH, realW = srcW, realH = srcH, stepX = null, stepY = null) {
  const ax = axis(realW, dstW, stepX), ay = axis(realH, dstH, stepY);
  const at = (x, y) => src[Math.min(realH - 1, y) * srcW + Math.min(realW - 1, x)];
  const tmp = new Float32Array(realH * dstW);
  for (let y = 0; y < realH; y++) {
    const out = y * dstW;
    for (let x = 0; x < dstW; x++) {
      const idx = ax.index[x], w = ax.weight[x];
      let s = 0;
      for (let k = 0; k < idx.length; k++) s += at(idx[k], y) * w[k];
      tmp[out + x] = s;
    }
  }
  const out = new Float32Array(dstW * dstH);
  for (let y = 0; y < dstH; y++) {
    const idx = ay.index[y], w = ay.weight[y];
    for (let x = 0; x < dstW; x++) {
      let s = 0;
      for (let k = 0; k < idx.length; k++) s += tmp[idx[k] * dstW + x] * w[k];
      out[y * dstW + x] = s;
    }
  }
  return out;
}

const clamp255 = (v) => (v < 0 ? 0 : v > 255 ? 255 : v + 0.5 | 0);

// RGB of a decoded image at any size. YCbCr planes are resampled separately, so
// chroma subsampling never shows as blockiness in small previews.
export function renderRgb(img, dstW = img.width, dstH = img.height) {
  if (img.rgb && dstW === img.width && dstH === img.height) return img.rgb;
  if (img.rgb) {
    const r = resample(img.rgb, img.width * 3, img.height, dstW * 3, dstH);
    return Uint8ClampedArray.from(r);
  }
  if (!img.planes) throw new ImageError("undecodable", `${img.format} 格式没有可用的像素数据`);
  // Each plane is mapped by its meaningful size, not by its block-padded buffer size.
  // At full size the JPEG sampling ratio gives the step; when rendering a reduced copy
  // the step follows from the sizes.
  const full = dstW === img.width && dstH === img.height;
  const scale = (plane) => {
    const hmax = img.hmax || plane.hFactor, vmax = img.vmax || plane.vFactor;
    const lw = Math.min(plane.w, Math.ceil((img.width * plane.hFactor) / hmax));
    const lh = Math.min(plane.h, Math.ceil((img.height * plane.vFactor) / vmax));
    return full
      ? resample(plane.data, plane.w, plane.h, dstW, dstH, lw, lh, plane.hFactor / hmax, plane.vFactor / vmax)
      : resample(plane.data, plane.w, plane.h, dstW, dstH, lw, lh);
  };
  const [y, cb, cr] = img.planes;
  const Y = scale(y);
  const out = new Uint8ClampedArray(dstW * dstH * 3);
  const grey = img.planes.length === 1;
  const Cb = grey ? null : scale(cb);
  const Cr = grey ? null : scale(cr);
  for (let i = 0; i < out.length; i += 3) {
    const l = Y[i / 3], b = grey ? 0 : Cb[i / 3] - 128, r = grey ? 0 : Cr[i / 3] - 128;
    out[i] = clamp255(l + 1.402 * r);
    out[i + 1] = clamp255(l - 0.344136 * b - 0.714136 * r);
    out[i + 2] = clamp255(l + 1.772 * b);
  }
  return out;
}

// ---- PNG writer -------------------------------------------------------------------
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

export function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(kind, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(kind, "latin1"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

// 8-bit RGB PNG, "Up" filter on every row. `xmp`, when given, is stored as an
// uncompressed iTXt chunk the way an XMP packet is carried in PNG.
export function encodePng(rgb, width, height, { xmp = null } = {}) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const stride = width * 3;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 2;
    for (let x = 0; x < stride; x++) {
      const v = rgb[y * stride + x], up = y > 0 ? rgb[(y - 1) * stride + x] : 0;
      raw[y * (stride + 1) + 1 + x] = (v - up) & 255;
    }
  }
  const itxt = xmp ? chunk("iTXt", Buffer.concat([Buffer.from("XML:com.adobe.xmp", "latin1"), Buffer.alloc(5), Buffer.from(xmp, "utf8")])) : null;
  return Buffer.concat([PNG_SIG, chunk("IHDR", ihdr), ...(itxt ? [itxt] : []), chunk("IDAT", deflateSync(raw, { level: 6 })), chunk("IEND", Buffer.alloc(0))]);
}

// ---- Exposure ----------------------------------------------------------------------
// Luma mean / deviation / percentiles on a working copy at most `maxWidth` wide.
export function exposure(img, maxWidth = 640) {
  const w = Math.max(1, Math.min(img.width, maxWidth));
  const h = Math.max(1, Math.round((img.height * w) / img.width));
  const rgb = renderRgb(img, w, h);
  const n = rgb.length / 3;
  const luma = new Float32Array(n);
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const l = 0.299 * rgb[i * 3] + 0.587 * rgb[i * 3 + 1] + 0.114 * rgb[i * 3 + 2];
    luma[i] = l;
    sum += l;
  }
  const mean = sum / n;
  let varSum = 0;
  for (let i = 0; i < n; i++) varSum += (luma[i] - mean) ** 2;
  const sorted = Float32Array.from(luma).sort();
  const at = (q) => sorted[Math.min(n - 1, Math.floor(q * n))];
  return { mean: +mean.toFixed(1), std: +Math.sqrt(varSum / n).toFixed(1), p01: +at(0.01).toFixed(0), p99: +at(0.99).toFixed(0), sampled: [w, h] };
}

// ---- Visible label --------------------------------------------------------------------
// The generator burns "Z.AI生成" into the bottom-right corner. `mask` is the glyph
// outline (packed bits), the corner offsets measured on a real sample, and the two
// calibration limits. The glyph is scaled in a few steps because its pixel size follows
// the image size.
export function loadLabelMask(asset) {
  const { width, height, stride, bits, right, bottom, contrastMin = 25, scoreMin = 1, scales = [0.65, 0.7, 0.75, 0.8, 0.85, 0.9, 0.95, 1, 1.05, 1.1, 1.2, 1.3, 1.4, 1.5] } = asset;
  const buf = Buffer.from(bits, "hex");
  const on = (x, y) => x >= 0 && y >= 0 && x < width && y < height && ((buf[y * stride + (x >> 3)] >> (7 - (x & 7))) & 1) === 1;
  return { width, height, on, right, bottom, contrastMin, scoreMin, scales };
}

function outline(mask) {
  const out = [];
  for (let y = 0; y < mask.height; y++) {
    for (let x = 0; x < mask.width; x++) {
      if (mask.on(x, y) && (!mask.on(x - 1, y) || !mask.on(x + 1, y) || !mask.on(x, y - 1) || !mask.on(x, y + 1))) out.push([x, y]);
    }
  }
  return out;
}

// Luma plane of a decoded image, as a plain accessor.
function lumaPlane(img) {
  if (img.planes) return img.planes[0];
  const w = img.width, h = img.height;
  const data = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) data[i] = 0.299 * img.rgb[i * 3] + 0.587 * img.rgb[i * 3 + 1] + 0.114 * img.rgb[i * 3 + 2];
  return { data, w, h };
}

export function visibleLabel(img, mask) {
  const plane = lumaPlane(img);
  // The watermark's pixel size does not follow the image size linearly (226 px wide on a
  // 3136x1344 file, 345 px on a 2048x2048 one), so several sizes are tried and the corner
  // zone must hold the largest of them.
  const maxScale = Math.max(...mask.scales);
  const zoneW = Math.min(plane.w, Math.round(mask.width * maxScale + 130));
  const zoneH = Math.min(plane.h, Math.round(mask.height * maxScale + 120));
  const zx = plane.w - zoneW, zy = plane.h - zoneH;
  const grad = new Float32Array(zoneW * zoneH);
  let zoneSum = 0;
  for (let y = 0; y < zoneH; y++) {
    for (let x = 0; x < zoneW; x++) {
      const at = (y + zy) * plane.w + x + zx;
      const l = x > 0 ? plane.data[at - 1] : plane.data[at], r = x < zoneW - 1 ? plane.data[at + 1] : plane.data[at];
      const u = y > 0 ? plane.data[at - plane.w] : plane.data[at], d = y < zoneH - 1 ? plane.data[at + plane.w] : plane.data[at];
      const g = Math.abs(r - l) + Math.abs(d - u);
      grad[y * zoneW + x] = g;
      zoneSum += g;
    }
  }
  const zoneMean = zoneSum / grad.length + 0.5;
  const edges = outline(mask);
  // Start from where the label is expected at its measured size, so that a picture
  // without any matching edge still reports the brightness at the right place.
  let best = { score: 0, scale: 1, x: plane.w - mask.right - mask.width, y: plane.h - mask.bottom - mask.height };
  for (const s of mask.scales) {
    const tw = Math.round(mask.width * s), th = Math.round(mask.height * s);
    const ax = zoneW - Math.round(mask.right * s) - tw, ay = zoneH - Math.round(mask.bottom * s) - th;
    for (let dy = -6; dy <= 6; dy += 3) {
      for (let dx = -6; dx <= 6; dx += 3) {
        const hits = [];
        for (const [ex, ey] of edges) {
          const px = ax + dx + Math.round(ex * s), py = ay + dy + Math.round(ey * s);
          if (px < 0 || py < 0 || px >= zoneW || py >= zoneH) continue;
          let g = grad[py * zoneW + px];
          for (let oy = -1; oy <= 1; oy++) for (let ox = -1; ox <= 1; ox++) {
            const qx = px + ox, qy = py + oy;
            if (qx >= 0 && qy >= 0 && qx < zoneW && qy < zoneH) g = Math.max(g, grad[qy * zoneW + qx]);
          }
          hits.push(g);
        }
        // The lower quartile is used: a present label puts a strong edge under most of
        // its outline, while a label-less corner only hits the outline here and there.
        const q = hits.length ? hits.sort((a, b) => a - b)[Math.floor(hits.length / 4)] : 0;
        const score = hits.length ? q / zoneMean : 0;
        if (score > best.score) best = { score: +score.toFixed(2), scale: s, x: ax + dx + zx, y: ay + dy + zy };
      }
    }
  }
  // The watermark is white with a dark halo, so a present label also makes the glyph
  // area brighter than the ring just outside it. That second signal rescues pictures
  // whose busy background lowers the edge score.
  const { scale: s, x, y } = best;
  let inside = 0, insideN = 0, ring = 0, ringN = 0;
  for (let gy = -3; gy < Math.round(mask.height * s) + 3; gy++) {
    for (let gx = -3; gx < Math.round(mask.width * s) + 3; gx++) {
      const px = x + gx, py = y + gy;
      if (px < 0 || py < 0 || px >= plane.w || py >= plane.h) continue;
      const on = mask.on(Math.round(gx / s), Math.round(gy / s));
      const near = mask.on(Math.round((gx - 3) / s), Math.round(gy / s)) || mask.on(Math.round((gx + 3) / s), Math.round(gy / s)) || mask.on(Math.round(gx / s), Math.round((gy - 3) / s)) || mask.on(Math.round(gx / s), Math.round((gy + 3) / s));
      if (on) { inside += plane.data[py * plane.w + px]; insideN++; }
      else if (near) { ring += plane.data[py * plane.w + px]; ringN++; }
    }
  }
  const contrast = insideN && ringN ? +((inside / insideN - ring / ringN)).toFixed(1) : 0;
  // Calibrated 2026-12-15 on ten generator outputs: with the label the glyph area is
  // 44 to 198 levels brighter than its surround, without it between -7 and +4.
  const found = contrast >= (mask.contrastMin ?? 25) && best.score >= (mask.scoreMin ?? 1);
  return { found, contrast, ...best };
}
