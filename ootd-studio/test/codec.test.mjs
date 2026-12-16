// Codec and image utilities against Pillow-made fixtures and hand-built buffers.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { deflateSync, inflateSync } from "node:zlib";
import { LABEL_MASK_ASSET } from "../skills/ootd-studio/scripts/lib/assets.mjs";
import { crc32, decodeImage, encodePng, exposure, imageInfo, implicitLabel, loadLabelMask, renderRgb, resample, sniffFormat, visibleLabel } from "../skills/ootd-studio/scripts/lib/image.mjs";
import { idctBlock, jpegInfo } from "../skills/ootd-studio/scripts/lib/jpeg.mjs";
import { XMP, drawLabel, fixture, fixtureIndex, synthetic } from "./helpers.mjs";

const PNG_SIG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const difference = (mine, ref) => {
  let sum = 0, max = 0;
  for (let i = 0; i < mine.length; i++) {
    const d = Math.abs(mine[i] - ref[i]);
    sum += d;
    if (d > max) max = d;
  }
  return { mean: sum / mine.length, max };
};
const isPng = (name) => /^(rgba|palette|gray16)$/.test(name);

test("every Pillow fixture decodes to Pillow's own pixels", () => {
  for (const [name, [w, h]] of Object.entries(fixtureIndex())) {
    const img = decodeImage(fixture(isPng(name) ? `${name}.png` : `${name}.jpg`));
    assert.deepEqual([img.width, img.height], [w, h], `${name} size`);
    const { mean, max } = difference(renderRgb(img), fixture(`${name}.rgb`));
    assert.ok(mean <= 0.5, `${name} mean abs difference ${mean}`);
    assert.ok(max <= 4, `${name} max difference ${max}`);
  }
});

test("the decoder covers each sampling ratio and odd sizes", () => {
  const shape = (name) => jpegInfo(fixture(name)).components.map((c) => `${c.h}x${c.v}`).join(" ");
  assert.equal(shape("rgb444.jpg"), "1x1 1x1 1x1");
  assert.equal(shape("rgb422.jpg"), "2x1 1x1 1x1");
  assert.equal(shape("rgb420.jpg"), "2x2 1x1 1x1");
  assert.equal(shape("gray.jpg"), "1x1");
  assert.equal(jpegInfo(fixture("rgb420.jpg")).process, "baseline");
  const odd = renderRgb(decodeImage(fixture("odd420.jpg")));
  assert.ok(difference(odd, fixture("odd420.rgb")).mean < 0.5);
});

test("grey JPEG decodes to equal channels", () => {
  const rgb = renderRgb(decodeImage(fixture("gray.jpg")));
  for (let i = 0; i < rgb.length; i += 3) assert.ok(rgb[i] === rgb[i + 1] && rgb[i] === rgb[i + 2], `pixel ${i / 3}`);
});

test("files the decoder must refuse", () => {
  const refusal = (buf, code) => assert.throws(() => decodeImage(buf), (error) => error.code === code, code);
  refusal(fixture("progressive.jpg"), "progressive");
  refusal(fixture("truncated.jpg"), "truncated");
  refusal(fixture("tiny.jpg"), "no-frame");
  const interlaced = Buffer.from(fixture("rgba.png"));
  interlaced[28] = 1;
  refusal(interlaced, "interlaced");
  const cut = fixture("rgb444.jpg");
  const beforeScan = cut.indexOf(Buffer.from([0xff, 0xda]));
  refusal(cut.subarray(0, beforeScan), "no-scan");
  refusal(cut.subarray(0, beforeScan + 20), "truncated");
  // Data cut short but followed by an end marker: only the early-stop check can see it.
  refusal(Buffer.concat([cut.subarray(0, Math.floor(cut.length * 0.62)), Buffer.from([0xff, 0xd9])]), "truncated");
  assert.throws(() => decodeImage(cut.subarray(0, Math.floor(cut.length * 0.35))), (error) => error.name === "JpegError");
  assert.equal(decodeImage(Buffer.from("not an image at all")).undecodable, true);
});

test("inverse DCT agrees with the textbook formula", () => {
  let worst = 0;
  let seed = 7;
  const random = () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x7fffffff - 0.5;
  };
  for (let trial = 0; trial < 200; trial++) {
    const F = new Float64Array(64);
    for (let i = 0; i < 64; i++) F[i] = random() * (random() < 0.6 ? 0 : 700);
    const mine = idctBlock(F);
    for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) {
      let s = 0;
      for (let v = 0; v < 8; v++) for (let u = 0; u < 8; u++) {
        s += (u ? 1 : Math.SQRT1_2) * (v ? 1 : Math.SQRT1_2) * F[v * 8 + u] * Math.cos(((2 * x + 1) * u * Math.PI) / 16) * Math.cos(((2 * y + 1) * v * Math.PI) / 16);
      }
      worst = Math.max(worst, Math.abs(mine[y * 8 + x] - (s / 4 + 128)));
    }
  }
  assert.ok(worst < 1e-6, `worst difference ${worst}`);
  const dc = new Float64Array(64);
  dc[0] = 800;
  for (const value of idctBlock(dc)) assert.ok(Math.abs(value - 228) < 1e-9);
});

test("PNG round trip is exact and the chunks are well formed", () => {
  const w = 13, h = 7;
  const rgb = new Uint8ClampedArray(w * h * 3).map((_, i) => (i * 37 + 11) & 255);
  const png = encodePng(rgb, w, h);
  assert.ok(png.subarray(0, 8).equals(PNG_SIG));
  assert.equal(png.readUInt32BE(16), w);
  assert.equal(png.readUInt32BE(20), h);
  let pos = 8, idat = [];
  while (pos < png.length) {
    const len = png.readUInt32BE(pos);
    const type = png.toString("latin1", pos + 4, pos + 8);
    const body = png.subarray(pos + 4, pos + 8 + len);
    assert.equal(png.readUInt32BE(pos + 8 + len), crc32(body), `${type} crc`);
    if (type === "IDAT") idat.push(png.subarray(pos + 8, pos + 8 + len));
    pos += 12 + len;
    if (type === "IEND") break;
  }
  assert.equal(pos, png.length);
  const raw = inflateSync(Buffer.concat(idat));
  assert.equal(raw.length, (w * 3 + 1) * h);
  const back = decodeImage(png);
  assert.deepEqual([back.width, back.height, back.format], [w, h, "png"]);
  assert.deepEqual(Array.from(back.rgb), Array.from(rgb));
});

test("PNG text chunks are read whether uncompressed, compressed or with a language tag", () => {
  const base = encodePng(new Uint8ClampedArray(3 * 2 * 2), 2, 2, { xmp: XMP });
  assert.deepEqual(imageInfo(base).texts.map((t) => t.keyword), ["XML:com.adobe.xmp"]);
  assert.match(imageInfo(base).texts[0].text, /TC260:AIGC/);
  // Rebuild the iTXt chunk with a language tag, and add a compressed zTXt chunk.
  const chunks = [];
  let pos = 8;
  while (pos < base.length) {
    const len = base.readUInt32BE(pos);
    chunks.push({ type: base.toString("latin1", pos + 4, pos + 8), data: Buffer.from(base.subarray(pos + 8, pos + 8 + len)) });
    pos += 12 + len;
  }
  const emit = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([len, body, crc]);
  };
  const out = [PNG_SIG];
  for (const chunk of chunks) {
    if (chunk.type === "iTXt") {
      out.push(emit("iTXt", Buffer.concat([Buffer.from("XML:com.adobe.xmp", "latin1"), Buffer.from([0, 0, 0]), Buffer.from("en", "latin1"), Buffer.from([0]), Buffer.from("title", "latin1"), Buffer.from([0]), Buffer.from("<xmp>trainedAlgorithmicMedia</xmp>", "utf8")])));
      out.push(emit("zTXt", Buffer.concat([Buffer.from("Comment", "latin1"), Buffer.from([0, 0]), deflateSync(Buffer.from("second fabric note", "utf8"))])));
    } else out.push(emit(chunk.type, chunk.data));
  }
  const rebuilt = Buffer.concat(out);
  const texts = imageInfo(rebuilt).texts;
  assert.deepEqual(texts.map((t) => [t.keyword, t.text]), [["XML:com.adobe.xmp", "<xmp>trainedAlgorithmicMedia</xmp>"], ["Comment", "second fabric note"]]);
  assert.equal(implicitLabel(rebuilt).scheme, "IPTC:trainedAlgorithmicMedia");
});

test("format sniffing and header-only sizes", () => {
  assert.equal(sniffFormat(fixture("rgb444.jpg")), "jpeg");
  assert.equal(sniffFormat(fixture("rgba.png")), "png");
  assert.equal(sniffFormat(Buffer.from("GIF89a....")), "gif");
  assert.equal(sniffFormat(Buffer.from("hello world, this is text")), "unknown");
  const vp8 = Buffer.alloc(40);
  vp8.write("RIFF", 0);
  vp8.writeUInt32LE(32, 4);
  vp8.write("WEBPVP8 ", 8);
  vp8.writeUInt32LE(20, 16);
  vp8.write("9d012a", 23, "latin1");
  vp8.writeUInt16LE(640, 26);
  vp8.writeUInt16LE(480, 28);
  const info = imageInfo(vp8);
  assert.deepEqual([info.format, info.width, info.height], ["webp", 640, 480]);
  assert.equal(sniffFormat(Buffer.from("RIFF1234WAVE")), "unknown");
});

test("the metadata label is found in JPEG APP1 and PNG text", () => {
  const jpeg = fixture("rgb444.jpg");
  const xmp = Buffer.from(XMP, "utf8");
  const len = Buffer.alloc(2);
  len.writeUInt16BE(31 + xmp.length);
  const header = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe1]), len, Buffer.from("http://ns.adobe.com/xap/1.0/", "latin1"), Buffer.from([0])]);
  const labelled = Buffer.concat([header, xmp, jpeg.subarray(2)]);
  assert.deepEqual(implicitLabel(labelled), { present: true, scheme: "TC260:AIGC", producer: "TESTPRODUCER00000" });
  assert.equal(imageInfo(labelled).app1.length, 1);
  assert.equal(implicitLabel(jpeg).present, false);
  assert.equal(implicitLabel(synthetic(16, 16)).present, true);
  assert.equal(implicitLabel(synthetic(16, 16, { xmp: false })).present, false);
});

test("exposure statistics", () => {
  const flat = exposure(decodeImage(synthetic(40, 30, { flat: 120, label: false })));
  assert.equal(flat.mean, 111.4);
  assert.equal(flat.std, 0);
  const gradient = exposure(decodeImage(synthetic(200, 150, { label: false })));
  assert.ok(gradient.mean > 90 && gradient.mean < 140, `mean ${gradient.mean}`);
  assert.ok(gradient.std > 20, `std ${gradient.std}`);
});

test("the visible label is detected where it is drawn and not elsewhere", () => {
  const mask = loadLabelMask(LABEL_MASK_ASSET);
  assert.equal(visibleLabel(decodeImage(synthetic(960, 1280)), mask).found, true);
  assert.ok(visibleLabel(decodeImage(synthetic(960, 1280)), mask).contrast >= 25);
  assert.equal(visibleLabel(decodeImage(synthetic(960, 1280, { label: false })), mask).found, false);
  // The same mark drawn in the top-left corner is not the corner watermark.
  const rgb = new Uint8ClampedArray(960 * 1280 * 3).fill(110);
  const w = 960;
  for (let y = 40; y < 140; y++) for (let x = 40; x < 300; x++) {
    const i = (y * w + x) * 3;
    if ((x + y) % 7 < 3) { rgb[i] = 250; rgb[i + 1] = 250; rgb[i + 2] = 250; }
  }
  assert.equal(visibleLabel(decodeImage(encodePng(rgb, w, 1280)), mask).found, false);
  assert.ok(drawLabel(rgb, w, 1280).x > w - 400);
});

test("a glyph outline that is too faint is not trusted as the label", () => {
  const mask = loadLabelMask(LABEL_MASK_ASSET);
  const w = 960, h = 1280;
  const ground = () => {
    const rgb = new Uint8ClampedArray(w * h * 3);
    for (let i = 0; i < rgb.length; i += 3) { rgb[i] = 100; rgb[i + 1] = 96; rgb[i + 2] = 88; }
    return rgb;
  };
  const see = (rgb) => visibleLabel(decodeImage(encodePng(rgb, w, h)), mask);
  // Contrast compares each stroke with its own three-pixel surroundings, so a bright
  // patch without glyph-shaped edges cannot score on brightness. What can happen is a
  // faint outline: edges in the right place, too little contrast to be the white label.
  const faint = ground();
  drawLabel(faint, w, h, { ink: 118, halo: false });
  const dim = see(faint);
  assert.ok(dim.score >= 1, `the outline is there (${dim.score})`);
  assert.ok(dim.contrast < 25, `but too faint (${dim.contrast})`);
  assert.equal(dim.found, false);
  // A little brighter, the same outline is accepted: the line sits between the two.
  const clear = ground();
  drawLabel(clear, w, h, { ink: 128, halo: false });
  const legible = see(clear);
  assert.ok(legible.contrast >= 25 && legible.score >= 1, `${legible.contrast} / ${legible.score}`);
  assert.equal(legible.found, true);
});

test("resampling: box average, bilinear enlargement and padded planes", () => {
  const src = Uint8ClampedArray.from([0, 100, 100, 100, 200, 200, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  assert.deepEqual(Array.from(resample(src, 4, 4, 2, 2)), [125, 50, 0, 0]);
  const up = resample(Uint8ClampedArray.from([0, 90, 180, 255]), 2, 2, 4, 4);
  assert.equal(up[0], 0);
  assert.equal(up[15], 255);
  assert.ok(Math.abs(up[1] - 22.5) < 1e-6 && Math.abs(up[2] - 67.5) < 1e-6, `bilinear ${up[1]} ${up[2]}`);
  // A plane padded to 8 blocks of which only 5 columns are meaningful: the padded part is edge, not content.
  const padded = new Uint8ClampedArray(16);
  for (let i = 0; i < 8; i++) padded[i] = i < 5 ? 10 * i : 250;
  const cropped = resample(padded, 8, 1, 5, 1, 5, 1);
  assert.deepEqual(Array.from(cropped), [0, 10, 20, 30, 40]);
  const stretched = resample(padded, 8, 1, 10, 1, 5, 1, 0.5);
  assert.equal(stretched[9], 40);
  assert.equal(stretched[8], 37.5);
});

test("crc32 known answer", () => {
  assert.equal(crc32(Buffer.from("123456789", "latin1")), 0xcbf43926);
});
