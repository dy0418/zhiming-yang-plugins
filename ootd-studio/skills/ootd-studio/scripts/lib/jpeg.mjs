// Baseline JPEG decoder, zero dependency.
// Decodes baseline and extended-sequential Huffman JPEG (SOF0 / SOF1): every sampling
// ratio (4:4:4, 4:2:2, 4:2:0, 4:4:0, grey), restart markers and non-interleaved scans.
// The result keeps the Y, Cb, Cr planes; colour conversion and resampling live in image.mjs.
// Progressive (SOF2), arithmetic-coded, lossless and 12-bit files are refused with a reason.

const ZIGZAG = new Uint8Array([
  0, 1, 8, 16, 9, 2, 3, 10, 17, 24, 32, 25, 18, 11, 4, 5,
  12, 19, 26, 33, 40, 48, 41, 34, 27, 20, 13, 6, 7, 14,
  21, 28, 35, 42, 49, 56, 57, 50, 43, 36, 29, 22, 15, 23,
  30, 37, 44, 51, 58, 59, 52, 45, 38, 31, 39, 46, 53, 60,
  61, 54, 47, 55, 62, 63,
]);

const SOF_NAMES = {
  0xc0: "baseline", 0xc1: "extended sequential", 0xc2: "progressive", 0xc3: "lossless",
  0xc5: "differential sequential", 0xc6: "differential progressive", 0xc7: "differential lossless",
  0xc9: "arithmetic sequential", 0xca: "arithmetic progressive", 0xcb: "arithmetic lossless",
  0xcd: "differential arithmetic sequential", 0xce: "differential arithmetic progressive",
  0xcf: "differential arithmetic lossless",
};

const isSof = (m) => m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc;
const isStandalone = (m) => m === 0 || m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7);

export class JpegError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "JpegError";
    this.code = code;
  }
}

export function isJpeg(buf) {
  return buf.length > 4 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
}

// Header-only look: size, coding process and per-component sampling factors.
export function jpegInfo(buf) {
  if (!isJpeg(buf)) throw new JpegError("not-jpeg", "不是 JPEG 文件");
  let pos = 2;
  while (pos + 4 <= buf.length) {
    if (buf[pos] !== 0xff) throw new JpegError("bad-marker", `JPEG 标记错位（偏移 ${pos}）`);
    const marker = buf[pos + 1];
    if (marker === 0xd9) break;
    if (isStandalone(marker)) { pos += 2; continue; }
    const len = buf.readUInt16BE(pos + 2);
    if (isSof(marker)) {
      const comps = [];
      for (let i = 0; i < buf[pos + 9]; i++) {
        const at = pos + 10 + i * 3;
        comps.push({ id: buf[at], h: buf[at + 1] >> 4, v: buf[at + 1] & 15 });
      }
      return {
        width: buf.readUInt16BE(pos + 7), height: buf.readUInt16BE(pos + 5),
        precision: buf[pos + 4], process: SOF_NAMES[marker] || `0x${marker.toString(16)}`,
        components: comps,
      };
    }
    pos += 2 + len;
  }
  throw new JpegError("no-frame", "JPEG 里没有找到帧头（SOF）");
}

class BitReader {
  constructor(buf, pos) {
    this.buf = buf;
    this.pos = pos;
    this.acc = 0;
    this.bits = 0;
    this.marker = 0;
    this.exhaustedMcu = null;
  }

  readBit() {
    if (this.bits === 0) {
      if (this.marker) return 0;
      // Reaching the end of the file before any marker means the data was cut short.
      if (this.pos >= this.buf.length) {
        this.marker = 0xffff;
        return 0;
      }
      const b = this.buf[this.pos++];
      if (b === 0xff) {
        const next = this.buf[this.pos++];
        if (next !== 0) {
          this.pos -= 2;
          this.marker = 0xff00 | next;
          return 0;
        }
      }
      this.acc = b;
      this.bits = 8;
    }
    this.bits--;
    return (this.acc >> this.bits) & 1;
  }

  receive(n) {
    let v = 0;
    for (let i = 0; i < n; i++) v = (v << 1) | this.readBit();
    return v;
  }

  // Byte-align and take the restart marker that closes the current interval.
  takeRestart() {
    this.bits = 0;
    if (this.buf[this.pos] !== 0xff || (this.buf[this.pos + 1] & 0xf0) !== 0xd0) {
      throw new JpegError("bad-restart", `重启标记错位（偏移 ${this.pos}）`);
    }
    this.pos += 2;
  }
}

function buildHuffman(counts, values) {
  const mincode = new Int32Array(17), maxcode = new Int32Array(17).fill(-1), valptr = new Int32Array(17);
  let code = 0, k = 0;
  for (let l = 1; l <= 16; l++) {
    valptr[l] = k;
    mincode[l] = code;
    k += counts[l - 1];
    code += counts[l - 1];
    maxcode[l] = counts[l - 1] ? code - 1 : -1;
    code <<= 1;
  }
  return { counts, values, mincode, maxcode, valptr };
}

function decodeHuff(reader, h) {
  let code = 0;
  for (let l = 1; l <= 16; l++) {
    code = (code << 1) | reader.readBit();
    if (h.counts[l - 1] && code <= h.maxcode[l]) return h.values[h.valptr[l] + code - h.mincode[l]];
  }
  throw new JpegError("bad-code", "哈夫曼码越界，图像数据损坏");
}

const extend = (v, s) => (v < 1 << (s - 1) ? v - (1 << s) + 1 : v);

// S[n][k] = C(n) * cos((2k+1) * n * pi / 16): the 1-D inverse DCT as a matrix,
// so a block is two matrix products. The accumulation is driven by the non-zero
// input coefficients, which keeps typical blocks cheap.
const IDCT_S = (() => {
  const t = new Float64Array(64);
  for (let n = 0; n < 8; n++) {
    const cn = n === 0 ? Math.SQRT1_2 : 1;
    for (let k = 0; k < 8; k++) t[n * 8 + k] = cn * Math.cos(((2 * k + 1) * n * Math.PI) / 16);
  }
  return t;
})();

const WORK = new Float64Array(64);

// Inverse DCT of one dequantised block (natural order) into 8x8 samples.
// `out` is reused between blocks when the caller passes one.
export function idctBlock(blk, out = new Float64Array(64)) {
  WORK.fill(0);
  for (let n = 0; n < 8; n++) {
    const row = n * 8, s = n * 8;
    let any = false;
    for (let c = 0; c < 8; c++) if (blk[row + c] !== 0) { any = true; break; }
    if (!any) continue;
    for (let c = 0; c < 8; c++) {
      const v = blk[row + c];
      if (v === 0) continue;
      for (let r = 0; r < 8; r++) WORK[r * 8 + c] += v * IDCT_S[s + r];
    }
  }
  const acc = new Float64Array(8);
  for (let r = 0; r < 8; r++) {
    acc.fill(0);
    const p = r * 8;
    for (let n = 0; n < 8; n++) {
      const v = WORK[p + n];
      if (v === 0) continue;
      const s = n * 8;
      for (let k = 0; k < 8; k++) acc[k] += v * IDCT_S[s + k];
    }
    for (let k = 0; k < 8; k++) out[p + k] = acc[k] / 4 + 128;
  }
  return out;
}

function decodeBlock(reader, pred, hdc, hac, qt, block) {
  const cat = decodeHuff(reader, hdc);
  pred.value += cat === 0 ? 0 : extend(reader.receive(cat), cat);
  block.fill(0);
  block[0] = pred.value * qt[0];
  let k = 1;
  while (k < 64) {
    const rs = decodeHuff(reader, hac);
    const run = rs >> 4, size = rs & 15;
    if (size === 0) {
      if (run !== 15) break;
      k += 16;
      continue;
    }
    k += run;
    if (k > 63) throw new JpegError("bad-coeff", "交流系数越界，图像数据损坏");
    const n = ZIGZAG[k];
    block[n] = extend(reader.receive(size), size) * qt[n];
    k++;
  }
}

// Decode one entropy-coded segment; returns the offset of the marker that ends it.
function runScan(buf, at, ctx) {
  const ns = buf[at++];
  const scan = [];
  for (let i = 0; i < ns; i++) {
    const c = ctx.comps.find((x) => x.id === buf[at]);
    if (!c) throw new JpegError("scan", "扫描引用了帧头里没有的分量");
    const hdc = ctx.huff.get(`0${buf[at + 1] >> 4}`), hac = ctx.huff.get(`1${buf[at + 1] & 15}`);
    if (!hdc || !hac) throw new JpegError("scan", "扫描缺少哈夫曼表");
    c.pred = { value: 0 };
    c.hdc = hdc;
    c.hac = hac;
    scan.push(c);
    at += 2;
  }
  const reader = new BitReader(buf, at + 3);
  const interleaved = ns > 1;
  const mcusX = interleaved ? Math.ceil(ctx.width / (8 * ctx.hmax)) : scan[0].blocksW;
  const mcusY = interleaved ? Math.ceil(ctx.height / (8 * ctx.vmax)) : scan[0].blocksH;
  const total = mcusX * mcusY;
  const block = new Float64Array(64);
  const samples = new Float64Array(64);
  for (let my = 0, mcu = 0; my < mcusY; my++) {
    for (let mx = 0; mx < mcusX; mx++, mcu++) {
      if (ctx.restart && mcu > 0 && mcu % ctx.restart === 0) {
        reader.takeRestart();
        for (const c of scan) c.pred.value = 0;
      }
      for (const c of scan) {
        const rows = interleaved ? c.sv : 1, cols = interleaved ? c.sh : 1;
        for (let v = 0; v < rows; v++) {
          for (let h = 0; h < cols; h++) {
            const bx = mx * cols + h, by = my * rows + v;
            decodeBlock(reader, c.pred, c.hdc, c.hac, ctx.qtables.get(c.tq), block);
            // Blocks that complete a partial MCU are in the bitstream but outside the picture.
            if (bx >= c.blocksW || by >= c.blocksH) continue;
            idctBlock(block, samples);
            const base = by * 8 * c.w + bx * 8;
            for (let r = 0; r < 8; r++) {
              const row = base + r * c.w;
              for (let col = 0; col < 8; col++) {
                const x = (samples[r * 8 + col] + 0.5) | 0;
                c.data[row + col] = x < 0 ? 0 : x > 255 ? 255 : x;
              }
            }
          }
        }
      }
      if (reader.marker && reader.exhaustedMcu === null) reader.exhaustedMcu = mcu;
    }
  }
  if (reader.marker === 0xffff) throw new JpegError("truncated", "熵编码数据读到文件末尾仍未结束，图像文件不完整");
  if (reader.exhaustedMcu !== null && reader.exhaustedMcu < total - 1) {
    throw new JpegError("truncated", "熵编码数据提前结束，图像文件不完整");
  }
  return reader.pos;
}

// Decode a JPEG into { width, height, planes: [{ data, w, h, hFactor, vFactor }], meta }.
// `meta` is an empty placeholder so JPEG and PNG results have the same shape.
export function decodeJpeg(buf) {
  const info = jpegInfo(buf);
  if (info.precision !== 8) throw new JpegError("precision", `不支持 ${info.precision} 位精度的 JPEG`);
  if (info.process === "progressive") throw new JpegError("progressive", "不支持渐进式 JPEG（progressive）");
  if (info.process !== "baseline" && info.process !== "extended sequential") {
    throw new JpegError("process", `不支持的 JPEG 编码方式：${info.process}`);
  }
  const ctx = { width: info.width, height: info.height, comps: null, hmax: 1, vmax: 1, restart: 0, qtables: new Map(), huff: new Map() };
  let pos = 2;
  while (pos + 2 <= buf.length) {
    while (pos + 2 <= buf.length && buf[pos] !== 0xff) pos++;
    const marker = buf[pos + 1];
    if (marker === undefined || marker === 0xd9) break;
    if (isStandalone(marker)) { pos += 2; continue; }
    if (pos + 4 > buf.length) break;
    const len = buf.readUInt16BE(pos + 2);
    const body = pos + 4, next = pos + 2 + len;
    if (marker === 0xdb) {
      for (let at = body; at < next;) {
        const wide = buf[at] >> 4, id = buf[at] & 15;
        const table = new Float32Array(64);
        at++;
        for (let i = 0; i < 64; i++, at += wide ? 2 : 1) table[ZIGZAG[i]] = wide ? buf.readUInt16BE(at) : buf[at];
        ctx.qtables.set(id, table);
      }
    } else if (marker === 0xc4) {
      for (let at = body; at < next;) {
        const slot = `${buf[at] >> 4}${buf[at] & 15}`;
        let total = 0;
        for (let i = 0; i < 16; i++) total += buf[at + 1 + i];
        ctx.huff.set(slot, buildHuffman(buf.subarray(at + 1, at + 17), buf.subarray(at + 17, at + 17 + total)));
        at += 17 + total;
      }
    } else if (marker === 0xdd) {
      ctx.restart = buf.readUInt16BE(body);
    } else if (marker === 0xda) {
      if (!ctx.comps) throw new JpegError("no-frame", "扫描数据出现在帧头之前");
      pos = runScan(buf, body, ctx);
      ctx.scanned = true;
      continue;
    } else if (isSof(marker)) {
      const n = buf[body + 5];
      ctx.comps = [];
      for (let i = 0; i < n; i++) {
        const at = body + 6 + i * 3;
        const sh = buf[at + 1] >> 4, sv = buf[at + 1] & 15;
        if (sh < 1 || sh > 4 || sv < 1 || sv > 4) throw new JpegError("sampling", `非法采样因子 ${sh}x${sv}`);
        ctx.hmax = Math.max(ctx.hmax, sh);
        ctx.vmax = Math.max(ctx.vmax, sv);
        ctx.comps.push({ id: buf[at], sh, sv, tq: buf[at + 2], pred: { value: 0 }, hdc: null, hac: null, blocksW: 0, blocksH: 0, w: 0, h: 0, data: null });
      }
      for (const c of ctx.comps) {
        c.blocksW = Math.ceil(Math.ceil((ctx.width * c.sh) / ctx.hmax) / 8);
        c.blocksH = Math.ceil(Math.ceil((ctx.height * c.sv) / ctx.vmax) / 8);
        c.w = c.blocksW * 8;
        c.h = c.blocksH * 8;
        c.data = new Uint8Array(c.w * c.h);
      }
    }
    pos = next;
  }
  if (!ctx.comps) throw new JpegError("no-frame", "JPEG 里没有找到帧头（SOF）");
  if (!ctx.scanned) throw new JpegError("no-scan", "JPEG 在图像数据开始之前就结束了，文件不完整");
  // Metadata is read from the headers by imageInfo; the decoder only produces pixels.
  return {
    width: ctx.width, height: ctx.height, hmax: ctx.hmax, vmax: ctx.vmax,
    planes: ctx.comps.map((c) => ({ data: c.data, w: c.w, h: c.h, hFactor: c.sh, vFactor: c.sv })),
    meta: { app1: [], texts: [] },
  };
}
