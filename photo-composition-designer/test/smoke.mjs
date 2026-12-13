#!/usr/bin/env node
// 冒烟测试：用命令行跑四个脚本，对照手算过的结果。
// 零依赖，需要 Node.js 18 及以上。
//
//   node test/smoke.mjs
//
// 测试样本在系统临时目录里现做现删，不碰工作区。

import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const skill = join(here, "..", "skills", "photo-composition-designer");
const scripts = join(skill, "scripts");
const example = join(skill, "references", "shot-plan.example.json");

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
function run(script, args) {
  const r = spawnSync(process.execPath, [join(scripts, script), ...args], { encoding: "utf8" });
  return { code: r.status, out: r.stdout, err: r.stderr };
}
function includes(text, needle) {
  if (!text.includes(needle)) throw new Error(`输出里找不到「${needle}」`);
}
function matches(text, re) {
  if (!re.test(text)) throw new Error(`输出里匹配不到 ${re}`);
}
function excludes(text, needle) {
  if (text.includes(needle)) throw new Error(`输出里不该出现「${needle}」`);
}
function codeIs(r, code) {
  if (r.code !== code) throw new Error(`退出码应是 ${code}，实际 ${r.code}\n${r.err}${r.out}`);
}

// ---------- 样本：手工拼出来的图片头，不含真实图像数据 ----------

function jpeg({ w, h, orientation = 6 }) {
  const str = (s) => Buffer.from(`${s}\0`, "latin1");
  const rat = (n, d) => {
    const b = Buffer.alloc(8);
    b.writeUInt32LE(n, 0);
    b.writeUInt32LE(d, 4);
    return b;
  };
  const ifd0 = [
    [0x010f, 2, str("TestCam")],
    [0x0110, 2, str("X-100")],
    [0x0112, 3, orientation],
    [0x8769, 4, "PTR"],
  ];
  const exif = [
    [0x829a, 5, rat(1, 250)],
    [0x829d, 5, rat(18, 10)],
    [0x8827, 3, 100],
    [0x9003, 2, str("2026:12:13 16:52:03")],
    [0x920a, 5, rat(85, 1)],
    [0xa405, 3, 85],
    [0xa434, 2, str("Test 85mm f/1.8")],
  ];
  const sizeOf = (list) => 2 + list.length * 12 + 4;
  const exifAt = 8 + sizeOf(ifd0);
  let dataAt = exifAt + sizeOf(exif);
  const data = [];
  const alloc = (buf) => {
    const padded = buf.length % 2 ? Buffer.concat([buf, Buffer.from([0])]) : buf;
    data.push(padded);
    const at = dataAt;
    dataAt += padded.length;
    return at;
  };
  const ifd = (list) => {
    const b = Buffer.alloc(sizeOf(list));
    b.writeUInt16LE(list.length, 0);
    list.forEach(([tag, type, value], i) => {
      const e = 2 + i * 12;
      b.writeUInt16LE(tag, e);
      b.writeUInt16LE(type, e + 2);
      const buf = Buffer.isBuffer(value) ? value : null;
      b.writeUInt32LE(buf ? (type === 2 ? buf.length : 1) : 1, e + 4);
      if (buf && buf.length > 4) b.writeUInt32LE(alloc(buf), e + 8);
      else if (buf) buf.copy(b, e + 8);
      else if (value === "PTR") b.writeUInt32LE(exifAt, e + 8);
      else if (type === 3) b.writeUInt16LE(value, e + 8);
      else b.writeUInt32LE(value, e + 8);
    });
    return b;
  };
  const header = Buffer.alloc(8);
  header.write("II", 0, "latin1");
  header.writeUInt16LE(42, 2);
  header.writeUInt32LE(8, 4);
  const tiff = Buffer.concat([header, ifd(ifd0), ifd(exif), ...data]);
  const seg = (marker, payload) => {
    const b = Buffer.alloc(4 + payload.length);
    b[0] = 0xff;
    b[1] = marker;
    b.writeUInt16BE(payload.length + 2, 2);
    payload.copy(b, 4);
    return b;
  };
  const sof = Buffer.alloc(9);
  sof[0] = 8;
  sof.writeUInt16BE(h, 1);
  sof.writeUInt16BE(w, 3);
  sof[5] = 1;
  return Buffer.concat([Buffer.from([0xff, 0xd8]), seg(0xe1, Buffer.concat([Buffer.from("Exif\0\0", "latin1"), tiff])), seg(0xc0, sof), Buffer.from([0xff, 0xd9])]);
}
function png(w, h) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  const chunk = Buffer.alloc(12 + 13);
  chunk.writeUInt32BE(13, 0);
  chunk.write("IHDR", 4, "latin1");
  ihdr.copy(chunk, 8);
  return Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), chunk]);
}
function webp(w, h) {
  const vp8x = Buffer.alloc(10);
  vp8x.writeUIntLE(w - 1, 4, 3);
  vp8x.writeUIntLE(h - 1, 7, 3);
  const head = Buffer.alloc(20);
  head.write("RIFF", 0, "latin1");
  head.writeUInt32LE(12 + vp8x.length, 4);
  head.write("WEBP", 8, "latin1");
  head.write("VP8X", 12, "latin1");
  head.writeUInt32LE(vp8x.length, 16);
  return Buffer.concat([head, vp8x]);
}
function heic(w, h) {
  const box = (type, ...payload) => {
    const body = Buffer.concat(payload);
    const b = Buffer.alloc(8);
    b.writeUInt32BE(8 + body.length, 0);
    b.write(type, 4, "latin1");
    return Buffer.concat([b, body]);
  };
  const dims = Buffer.alloc(12);
  dims.writeUInt32BE(w, 4);
  dims.writeUInt32BE(h, 8);
  return Buffer.concat([box("ftyp", Buffer.from("heic", "latin1"), Buffer.from("mif1", "latin1")), box("meta", Buffer.alloc(4), box("hdlr", Buffer.alloc(8)), box("iprp", box("ipco", box("ispe", dims))))]);
}

// ---------- 开始 ----------

const tmp = mkdtempSync(join(tmpdir(), "photo-composition-test-"));
const shotTmp = join(tmp, "shots");
mkdirSync(shotTmp);
try {
  const rot6 = join(tmp, "rot6.jpg");
  writeFileSync(rot6, jpeg({ w: 6000, h: 4000, orientation: 6 }));
  const square = join(tmp, "square.png");
  writeFileSync(square, png(1080, 1080));
  const wide = join(tmp, "wide.webp");
  writeFileSync(wide, webp(1920, 1080));
  const phone = join(tmp, "phone.heic");
  writeFileSync(phone, heic(4032, 3024));
  const broken = join(tmp, "broken.jpg");
  writeFileSync(broken, Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]));

  // ----- frame-calc.mjs -----
  test("站距：85mm、竖拍 4:5、1.7 米的人占八成，约 6 米", () => {
    const r = run("frame-calc.mjs", ["framing", "--lens", "85", "--subject", "1.7", "--ratio", "4:5"]);
    codeIs(r, 0);
    includes(r.out, "画幅 4:5 竖");
    includes(r.out, "30 × 24 毫米");
    matches(r.out, /站距\s+约 6 米/);
    includes(r.out, "长边 2.1 米 × 短边 1.7 米");
  });
  test("站距：退不到时给出能用的焦段", () => {
    const r = run("frame-calc.mjs", ["framing", "--lens", "85", "--subject", "1.7", "--ratio", "4:5", "--max-distance", "4"]);
    includes(r.out, "取 50 mm，主体仍占长边 71%");
  });
  test("站距：横拍 3:2、24mm，约 1.4 米；非全画幅要带 --sensor", () => {
    const a = run("frame-calc.mjs", ["framing", "--lens", "24", "--subject", "1.7"]);
    matches(a.out, /站距\s+约 1\.4 米/);
    const b = run("frame-calc.mjs", ["framing", "--lens", "35", "--subject", "1.7", "--ratio", "9:16", "--sensor", "aps-c"]);
    includes(b.out, "23.6 × 13.3 毫米");
    matches(b.out, /站距\s+约 3\.2 米/);
  });
  test("景深：24mm f/8 的超焦距约 2.4 米；从 1 米到无限远要对焦 2 米、f/11", () => {
    const a = run("frame-calc.mjs", ["dof", "--lens", "24", "--aperture", "8"]);
    includes(a.out, "2.4 米（对焦在这里，从 1.2 米 到无限远都清晰）");
    const b = run("frame-calc.mjs", ["dof", "--lens", "24", "--aperture", "8", "--near", "1"]);
    includes(b.out, "对焦到 2 米，光圈不小于 f/9.7，取 f/11");
  });
  test("背景虚化：85mm f/1.8、对焦 3 米、背景 10 米，光斑约 0.96 毫米", () => {
    const r = run("frame-calc.mjs", ["dof", "--lens", "85", "--aperture", "1.8", "--distance", "3", "--background", "10"]);
    includes(r.out, "光斑直径约 0.96 毫米，占画面短边 4.02%，完全化开");
  });
  test("快门：200mm 在 APS-C 上手持 1/320，防抖 3 档放宽到 1/40", () => {
    const r = run("frame-calc.mjs", ["shutter", "--lens", "200", "--sensor", "aps-c", "--stabilized", "3", "--motion", "walking"]);
    matches(r.out, /手持不糊\s+1\/320 或更快/);
    includes(r.out, "可放宽到 1/40");
    matches(r.out, /建议\s+1\/320 或更快/);
  });
  test("快门：凝固儿童 1/500；APS-C 上 14mm 拍星空不超过 23.4 秒", () => {
    matches(run("frame-calc.mjs", ["shutter", "--lens", "50", "--motion", "kids"]).out, /建议\s+1\/500 或更快/);
    includes(run("frame-calc.mjs", ["shutter", "--lens", "14", "--sensor", "aps-c", "--motion", "stars"]).out, "曝光不超过 23.4 秒");
  });
  test("曝光：EV15 时 f/16 配 1/125、f/8 配 1/500；EV-2 时 f/2.8 是 30 秒", () => {
    const a = run("frame-calc.mjs", ["exposure", "--ev", "15"]);
    matches(a.out, /f\/16\s+1\/125/);
    matches(a.out, /f\/8\s+1\/500/);
    matches(run("frame-calc.mjs", ["exposure", "--ev", "-2", "--apertures", "2.8"]).out, /f\/2\.8\s+30 秒/);
  });
  test("构图计算：不认识的命令和参数会报错", () => {
    codeIs(run("frame-calc.mjs", ["bogus"]), 1);
    codeIs(run("frame-calc.mjs", ["framing", "--lens", "85", "--nope"]), 1);
  });

  // ----- image-info.mjs -----
  test("读图：带旋转方向 6 的 JPEG，看图时是 4000 × 6000 的竖图，拍摄信息读对", () => {
    const r = run("image-info.mjs", [rot6]);
    codeIs(r, 0);
    includes(r.out, "6000 × 4000 像素 · 方向 6");
    includes(r.out, "4000 × 6000 像素（竖，画幅 2:3）");
    includes(r.out, "TestCam X-100 · Test 85mm f/1.8");
    includes(r.out, "85 mm");
    includes(r.out, "f/1.8 · 1/250 · ISO 100");
    excludes(r.out, "NaN");
  });
  test("读图：PNG、WebP、HEIC 的尺寸和画幅", () => {
    includes(run("image-info.mjs", [square]).out, "1080 × 1080 像素（方，画幅 1:1）");
    includes(run("image-info.mjs", [wide]).out, "1920 × 1080 像素（横，画幅 16:9）");
    const h = run("image-info.mjs", [phone]);
    includes(h.out, "4032 × 3024 像素（横，画幅 4:3）");
    includes(h.out, "只读了尺寸");
  });
  test("读图：坏文件报错退出，不输出 NaN", () => {
    const r = run("image-info.mjs", [broken]);
    codeIs(r, 1);
    includes(r.out, "读不了");
    excludes(r.out, "NaN");
  });

  // ----- crop-calc.mjs -----
  test("裁剪：6000 × 4000 裁 4:5、主体放上三分线，最大框占满高度时落点差 11.7%，并给出缩框方案", () => {
    const r = run("crop-calc.mjs", ["--size", "6000x4000", "--ratio", "4:5", "--subject", "0.5,0.45", "--at", "0.5,0.333"]);
    codeIs(r, 0);
    includes(r.out, "x 1400 · y 0 · 宽 3200 · 高 4000");
    includes(r.out, "纵向差 11.7%");
    matches(r.out, /裁剪框缩到宽 26\d\d 以内/);
    excludes(r.out, "NaN");
  });
  test("裁剪：按缩框方案的宽度重算，主体落点到位", () => {
    const r = run("crop-calc.mjs", ["--size", "6000x4000", "--ratio", "4:5", "--subject", "0.5,0.45", "--at", "0.5,0.333", "--width", "2640"]);
    includes(r.out, "x 1680 · y 700 · 宽 2640 · 高 3300");
    includes(r.out, "到位");
    excludes(r.out, "没能到位");
  });
  test("裁剪：主体贴右边缘，裁 1:1 时落点只能到 0.85", () => {
    const r = run("crop-calc.mjs", ["--size", "6000x4000", "--ratio", "1:1", "--subject", "0.9,0.5", "--at", "0.667,0.5"]);
    includes(r.out, "x 2000 · y 0 · 宽 4000 · 高 4000");
    includes(r.out, "落在 (0.850, 0.500)");
  });
  test("裁剪：保留点约束、放不下时的替代比例、指定宽度、数字写法的比例", () => {
    includes(run("crop-calc.mjs", ["--size", "6000x4000", "--ratio", "1:1", "--keep", "0.2,0.3", "0.8,0.9"]).out, "x 1000 · y 0 · 宽 4000 · 高 4000");
    const d = run("crop-calc.mjs", ["--size", "6000x4000", "--ratio", "9:16", "--keep", "0.1,0.5", "0.9,0.5"]);
    codeIs(d, 2);
    includes(d.out, "换成这些比例能全部装下：3:2、16:9、21:9");
    includes(run("crop-calc.mjs", ["--size", "6000x4000", "--ratio", "16:9", "--width", "3000"]).out, "x 1500 · y 1156 · 宽 3000 · 高 1688");
    includes(run("crop-calc.mjs", ["--size", "6000x4000", "--ratio", "1.5"]).out, "目标比例 3:2 横");
  });
  test("裁剪：旋转过的照片按看图方向算，并换算出文件方向的框", () => {
    const r = run("crop-calc.mjs", ["--file", rot6, "--ratio", "4:5", "--subject", "50%,40%"]);
    includes(r.out, "看图时 4000 × 6000 像素");
    includes(r.out, "x 0 · y 0 · 宽 4000 · 高 5000");
    includes(r.out, "按文件里存储的方向（6000 × 4000）：x 0 · y 0 · 宽 5000 · 高 4000");
  });

  // ----- build-shot-card.mjs -----
  const card = join(shotTmp, "example-shot-card.html");
  test("清单卡：示例数据生成成功，没有要回头检查的事", () => {
    const r = run("build-shot-card.mjs", [example, "-o", card]);
    codeIs(r, 0);
    includes(r.out, "5 个镜头 · 画幅 4:5、1:1、3:2 · 取景框示意 5 张 · 俯视机位示意 4 张");
    includes(r.out, "没有需要回头检查的事");
  });
  test("清单卡：网页里有 5 个镜头、9 张示意图，没有 NaN 和 undefined", () => {
    const html = readFileSync(card, "utf8");
    if ((html.match(/class="shot"/g) ?? []).length !== 5) throw new Error("镜头卡片的数量不是 5");
    if ((html.match(/<svg /g) ?? []).length !== 9) throw new Error("示意图的数量不是 9");
    excludes(html, "NaN");
    excludes(html, "undefined");
    includes(html, "银杏公园的秋日下午");
    includes(html, "快门前十查");
    includes(html, "人像加查");
    includes(html, "光位：侧逆光，从画面左侧来");
    includes(html, 'data-key="');
  });
  test("清单卡：不写 -o 时输出到清单数据旁边，名字换成 -shot-card.html", () => {
    const json = join(shotTmp, "2026-12-14-demo-shot-plan.json");
    writeFileSync(json, readFileSync(example));
    const r = run("build-shot-card.mjs", [json]);
    codeIs(r, 0);
    includes(r.out, join(shotTmp, "2026-12-14-demo-shot-card.html"));
  });
  test("清单卡：写错的地方逐条点名，还能猜出想写的字段", () => {
    const json = join(shotTmp, "bad.json");
    writeFileSync(
      json,
      JSON.stringify({
        title: "写错的",
        ratio: "45",
        shots: [{ cheklist: ["x"], ratio: "4x", decisions: "拍什么就拍人", frame: { grid: "diagonal", subjects: [{ type: "car", x: 1.4 }] }, plan: { camera: { lens: 200 }, light: {}, subjects: [{ x: 0.05, y: 0.5, label: "跑出视场的人" }] } }, {}],
      }),
    );
    const r = run("build-shot-card.mjs", [json, "-o", join(shotTmp, "bad.html")]);
    codeIs(r, 0);
    for (const needle of ["「cheklist」，是不是「checklist」", "画幅比例「45」认不出", "画幅比例「4x」认不出", "decisions 要写成对象", "主体类型「car」，按圆点画", "x=1.4 超出", "网格「diagonal」认不出", "不在视场内", "光要给 dir", "镜头 2 没有名字", "镜头 2 没有写六问", "没有现场动作清单", "没有「现场不对时怎么办」"]) includes(r.out, needle);
    excludes(run("build-shot-card.mjs", [json, "-o", join(shotTmp, "bad.html")]).out, "没有需要回头检查的事");
  });
  test("清单卡：镜头不是对象、文件不是 JSON 时报错退出", () => {
    const a = join(shotTmp, "bad2.json");
    writeFileSync(a, JSON.stringify({ title: "x", shots: ["不是对象"] }));
    const ra = run("build-shot-card.mjs", [a, "-o", join(shotTmp, "bad2.html")]);
    codeIs(ra, 1);
    includes(ra.err, "要写成对象");
    const rb = run("build-shot-card.mjs", [broken, "-o", join(shotTmp, "x.html")]);
    codeIs(rb, 1);
    includes(rb.err, "读不了清单数据");
  });
} finally {
  rmSync(tmp, { recursive: true, force: true });
}

console.log(`\n${passed} 项通过，${failures.length} 项失败`);
if (failures.length) {
  for (const f of failures) console.log(`  - ${f}`);
  process.exitCode = 1;
}
