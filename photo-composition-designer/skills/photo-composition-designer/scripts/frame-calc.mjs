#!/usr/bin/env node
// 摄影构图用的计算：站距与取景范围、景深与超焦距、背景虚化、安全快门、曝光等效。
// 零依赖，需要 Node.js 18 及以上。
// 结果按薄透镜公式和常用经验值估算，是现场的起点，不是精密测量。
//
//   node frame-calc.mjs framing --lens 85 --subject 1.7 [--sensor ff] [--ratio 4:5] [--fill 0.8] [--cross 1.2]
//                          [--max-distance 4] [--table]
//   node frame-calc.mjs dof --lens 24 --aperture 8 [--distance 2.4] [--near 1] [--background 10] [--sensor ff] [--coc 0.03]
//   node frame-calc.mjs shutter --lens 85 [--sensor ff] [--stabilized 3] [--motion walking]
//   node frame-calc.mjs exposure --ev 15 [--iso 100] [--apertures 1.8,2.8,4,5.6,8,11,16]
//   node frame-calc.mjs --help
//
//   --sensor   ff（默认）| aps-c | aps-c-canon | m43 | 1-inch，或自定义 36x24（毫米）
//   --ratio    画幅比例，如 4:5、3:2、1:1、16:9、9:16；不写则按传感器原生比例
//   --motion   static | posing | walking | kids | pets | running | sports | splash | birds | silk | light-trails | stars

const DIAG_FF = Math.hypot(36, 24);

const SENSORS = {
  ff: { name: "全画幅", w: 36, h: 24, coc: 0.03 },
  "aps-c": { name: "APS-C（索尼、尼康、富士、适马）", w: 23.6, h: 15.6, coc: 0.02 },
  "aps-c-canon": { name: "APS-C（佳能）", w: 22.3, h: 14.9, coc: 0.02 },
  m43: { name: "M4/3", w: 17.3, h: 13, coc: 0.015 },
  "1-inch": { name: "1 英寸", w: 13.2, h: 8.8, coc: 0.011 },
};

const FOCALS = [12, 14, 16, 20, 24, 28, 35, 40, 50, 70, 85, 105, 135, 180, 200, 300, 400];
const APERTURES = [1, 1.2, 1.4, 1.8, 2, 2.8, 4, 5.6, 8, 11, 16, 22, 32];

// 快门档位（三分之一档）：[曝光秒数, 显示]
const SHUTTERS = [
  [30, "30 秒"], [25, "25 秒"], [20, "20 秒"], [15, "15 秒"], [13, "13 秒"], [10, "10 秒"], [8, "8 秒"], [6, "6 秒"], [5, "5 秒"], [4, "4 秒"],
  [3.2, "3.2 秒"], [2.5, "2.5 秒"], [2, "2 秒"], [1.6, "1.6 秒"], [1.3, "1.3 秒"], [1, "1 秒"], [0.8, "0.8 秒"], [0.6, "0.6 秒"], [0.5, "0.5 秒"], [0.4, "0.4 秒"], [0.3, "0.3 秒"],
  [0.25, "1/4"], [0.2, "1/5"], [0.1667, "1/6"], [0.125, "1/8"], [0.1, "1/10"], [0.08, "1/13"], [0.0667, "1/15"], [0.05, "1/20"], [0.04, "1/25"], [0.0333, "1/30"],
  [0.025, "1/40"], [0.02, "1/50"], [0.0167, "1/60"], [0.0125, "1/80"], [0.01, "1/100"], [0.008, "1/125"], [0.00625, "1/160"], [0.005, "1/200"], [0.004, "1/250"], [0.003125, "1/320"],
  [0.0025, "1/400"], [0.002, "1/500"], [0.0016, "1/640"], [0.00125, "1/800"], [0.001, "1/1000"], [0.0008, "1/1250"], [0.000625, "1/1600"], [0.0005, "1/2000"], [0.0004, "1/2500"], [0.0003125, "1/3200"],
  [0.00025, "1/4000"], [0.0002, "1/5000"], [0.00016, "1/6400"], [0.000125, "1/8000"], [0.0001, "1/10000"], [0.00008, "1/12800"], [0.0000625, "1/16000"], [0.00005, "1/20000"], [0.00004, "1/25600"], [0.00003125, "1/32000"],
];

const MOTION = {
  static: { label: "静态摆拍", sec: 1 / 125 },
  posing: { label: "摆姿中，有微动", sec: 1 / 200 },
  walking: { label: "行走", sec: 1 / 250 },
  kids: { label: "儿童", sec: 1 / 500 },
  pets: { label: "奔跑的宠物", sec: 1 / 1000 },
  running: { label: "跑步", sec: 1 / 1000 },
  sports: { label: "竞技体育", sec: 1 / 2000 },
  splash: { label: "水花、泼溅", sec: 1 / 2000 },
  birds: { label: "飞鸟（1/2000 到 1/4000）", sec: 1 / 3200 },
  silk: { label: "丝绢水流、瀑布", range: [0.5, 2], tripod: true },
  "light-trails": { label: "车流光轨", range: [8, 30], tripod: true },
  stars: { label: "星空定点", rule500: true, tripod: true },
};

const EV_GUIDE = [
  ["16", "雪地、沙滩上的直射阳光"],
  ["15", "晴天，阳光直射（阳光十六：f/16、1/100）"],
  ["14", "薄云遮日，阴影柔和"],
  ["13", "多云，没有直射光"],
  ["12", "阴天；日落时分的开阔阴影"],
  ["11", "日落前后；天空刚转深蓝"],
  ["9 到 10", "霓虹灯、广告牌、傍晚街景"],
  ["7 到 8", "室内体育馆、舞台演出"],
  ["5 到 6", "室内居家、夜间街道、商场"],
  ["2 到 3", "远处的城市灯火、泛光照明的建筑"],
  ["-2 到 -3", "月光下的风景"],
];

const out = (s = "") => process.stdout.write(s + "\n");
function fail(msg) {
  console.error(msg);
  process.exit(1);
}

function parseArgs(argv) {
  const pos = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const next = argv[i + 1];
      flags[a.slice(2)] = next !== undefined && !next.startsWith("--") ? argv[++i] : true;
    } else pos.push(a);
  }
  return { pos, flags };
}

function num(v, name, min, max) {
  const n = Number(v);
  if (v === undefined || v === true || !Number.isFinite(n) || n < min || n > max) fail(`参数 ${name} 需要 ${min} 到 ${max} 之间的数字`);
  return n;
}

// 终端里一个汉字占两格，按显示宽度对齐标签
function width(s) {
  let w = 0;
  for (const ch of s) w += ch.codePointAt(0) > 0x2e7f ? 2 : 1;
  return w;
}
function row(label, value) {
  out(label + " ".repeat(Math.max(1, 18 - width(label))) + value);
}

// 最多保留一位小数，去掉多余的 0
function round(n) {
  return String(Math.round(n * 10) / 10);
}

// 距离：一米以内用厘米，十米以内保留一位小数
function dist(m) {
  if (!Number.isFinite(m)) return "无限远";
  if (m < 1) return `${Math.round(m * 100)} 厘米`;
  if (m < 10) return `${m.toFixed(1).replace(/\.0$/, "")} 米`;
  return `${Math.round(m)} 米`;
}

// 快门表按曝光时间从长到短排列：下标越大，快门越快。
// 最接近的标准快门档位，返回档位的下标
function nearestIndex(sec) {
  return SHUTTERS.reduce((best, [t], i) => (Math.abs(Math.log(t) - Math.log(sec)) < Math.abs(Math.log(SHUTTERS[best][0]) - Math.log(sec)) ? i : best), 0);
}
// 不慢于给定快门的最慢一档
function atLeastAsFast(sec) {
  const i = SHUTTERS.findIndex(([t]) => t <= sec * 1.0001);
  return i === -1 ? SHUTTERS.length - 1 : i;
}
// 比某一档慢 n 档（防抖用）：不慢于「这一档 × 2^n」的最慢一档
function slowerBy(i, stops) {
  const limit = SHUTTERS[i][0] * 2 ** stops * 1.0001;
  const j = SHUTTERS.findIndex(([t]) => t <= limit);
  return j === -1 ? 0 : j;
}
const show = (i) => SHUTTERS[i][1];
// 两个要求里取更快的那个
const faster = (i, j) => Math.max(i, j);

function sensorOf(v) {
  if (v === undefined) return SENSORS.ff;
  if (SENSORS[v]) return SENSORS[v];
  const m = /^(\d+(?:\.\d+)?)\s*[x×*]\s*(\d+(?:\.\d+)?)$/.exec(String(v));
  if (!m) fail(`无法识别传感器「${v}」，可选 ${Object.keys(SENSORS).join(" | ")}，或写成 36x24`);
  const w = Number(m[1]);
  const h = Number(m[2]);
  return { name: `自定义 ${round(w)}×${round(h)} 毫米`, w, h, coc: (0.03 * DIAG_FF) / Math.hypot(w, h) };
}

// 常见画幅，用来给比例起名字
const RATIOS = [
  [3, 2],
  [4, 3],
  [1, 1],
  [4, 5],
  [16, 9],
  [21, 9],
  [5, 4],
];

function reduceRatio(w, h) {
  let a = Math.round(w);
  let b = Math.round(h);
  while (b) [a, b] = [b, a % b];
  const g = a || 1;
  return { w: Math.round(w / g), h: Math.round(h / g) };
}

// 比例接近哪个常见画幅就叫它什么，否则约分成整数比
function ratioName(w, h) {
  const known = RATIOS.find(([a, b]) => Math.abs(a / b - w / h) / (w / h) < 0.015);
  if (known) return `${known[0]}:${known[1]}`;
  const r = reduceRatio(w, h);
  return `${r.w}:${r.h}`;
}

// "4:5" "3x2" 或数字 1.5 → { w, h, name }
function ratioOf(v) {
  const s = String(v).trim();
  const pair = /^(\d+(?:\.\d+)?)\s*[:x×/]\s*(\d+(?:\.\d+)?)$/.exec(s);
  if (pair) {
    let w = Number(pair[1]);
    let h = Number(pair[2]);
    if (!(w > 0 && h > 0)) fail(`无法识别画幅比例「${v}」，请写成 4:5 这样的形式`);
    for (let k = 0; k < 6 && !(Number.isInteger(w) && Number.isInteger(h)); k++) {
      w *= 10;
      h *= 10;
    }
    return { w, h, name: ratioName(w, h) };
  }
  const r = Number(s);
  if (!Number.isFinite(r) || r <= 0) fail(`无法识别画幅比例「${v}」，请写成 4:5 这样的形式`);
  for (let h = 1; h <= 60; h++) {
    const w = Math.round(r * h);
    if (w > 0 && Math.abs(w / h - r) / r < 0.002) return { w, h, name: ratioName(w, h) };
  }
  const r2 = reduceRatio(r * 1000, 1000);
  return { w: r2.w, h: r2.h, name: `${r2.w}:${r2.h}` };
}

function deg(dim, lens) {
  return (2 * Math.atan(dim / (2 * lens)) * 180) / Math.PI;
}

// 取景：站在多远，主体刚好占画面长边的 fill
function framing(f) {
  const sensor = sensorOf(f.sensor);
  const lens = num(f.lens, "--lens（焦距，毫米）", 1, 10000);
  const ratio = f.ratio === undefined ? { w: sensor.w, h: sensor.h, name: ratioName(sensor.w, sensor.h) } : ratioOf(f.ratio);
  const r = ratio.w / ratio.h;
  const native = sensor.w / sensor.h;
  // 画幅按横放计算长短边；竖拍只是转了个方向，长短边不变
  const wide = r >= 1 ? r : 1 / r;
  // 相机内裁切的惯例：比原生更宽的保留长边，更窄的保留短边
  const L = wide >= native ? sensor.w : sensor.h * wide;
  const S = wide >= native ? sensor.w / wide : sensor.h;
  const subject = num(f.subject, "--subject（主体沿画面长边的大小，米）", 0.001, 1000000);
  const fill = f.fill === undefined ? 0.8 : num(f.fill, "--fill（主体占画面长边的比例）", 0.01, 1);
  const fillPct = Math.round(fill * 100);
  const span = subject / fill; // 画面长边要装下的范围（米）
  const reach = (span * lens) / L; // 站距（米）
  const orient = r > 1 ? "横" : r < 1 ? "竖" : "";

  out(`取景计算    ${sensor.name} · ${lens} mm · 画幅 ${ratio.name}${orient ? ` ${orient}` : ""}`);
  out("");
  row("画幅尺寸", `${round(L)} × ${round(S)} 毫米（长边 × 短边，这个比例下传感器实际用到的面积）`);
  row("视角", `长边 ${deg(L, lens).toFixed(1)}° · 短边 ${deg(S, lens).toFixed(1)}° · 对角线 ${deg(Math.hypot(L, S), lens).toFixed(1)}°`);
  row("等效焦距", `约 ${Math.round((lens * DIAG_FF) / Math.hypot(L, S))} mm（按全画幅 3:2 的对角线视角折算）`);
  out("");
  row("站距", `约 ${dist(reach)}（${subject} 米的主体占画面长边 ${fillPct}%）`);
  row("取景范围", `长边 ${dist(span)} × 短边 ${dist((span * S) / L)}（站在这个距离时画面装下的范围）`);

  if (f.cross !== undefined) {
    const cross = num(f.cross, "--cross（主体沿画面短边的大小，米）", 0.001, 1000000);
    const need = (cross * lens) / S;
    out("");
    if (need <= reach) row("短边方向", `站在 ${dist(reach)} 时短边装得下 ${dist((reach * S) / lens)}，放得下 ${cross} 米`);
    else {
      row("短边放不下", `要退到约 ${dist(need)} 才装得下 ${cross} 米，那时主体只占长边 ${Math.round((subject / (need * (L / lens))) * 100)}%`);
      row("换个做法", `或改用 ${round((reach * S) / cross)} mm 及更短的焦距，站在 ${dist(reach)} 不动`);
    }
  }

  if (f["max-distance"] !== undefined) {
    const d = num(f["max-distance"], "--max-distance（最多能退到的距离，米）", 0.05, 1000000);
    const maxLens = (d * L) / span;
    const pick = FOCALS.filter((x) => x <= maxLens + 0.01).pop();
    out("");
    if (reach <= d) row("退距够用", `需要约 ${dist(reach)}，现场能退 ${dist(d)}`);
    else if (pick) row(`退不到 ${dist(reach)}`, `最多退 ${dist(d)} 时焦距不要超过 ${round(maxLens)} mm，取 ${pick} mm，主体仍占长边 ${Math.round((subject / ((d * L) / pick)) * 100)}%`);
    else row(`退不到 ${dist(reach)}`, `最多退 ${dist(d)} 时没有常见焦段能装下整个主体，改拍更紧的景别，或接受主体变小`);
  }

  if (f.table) {
    out("");
    out(`站距表      主体 ${subject} 米，占长边 ${fillPct}%，画幅 ${ratio.name} ${orient}`);
    for (const fl of FOCALS) out(`  ${String(fl).padStart(4)} mm    站距 ${dist((span * fl) / L)}`);
  }
}

// 景深：超焦距、清晰范围、从多近到无限远、背景光斑
function dof(f) {
  const sensor = sensorOf(f.sensor);
  const lens = num(f.lens, "--lens（焦距，毫米）", 1, 10000);
  const N = num(f.aperture, "--aperture（光圈值）", 0.5, 128);
  const coc = f.coc === undefined ? sensor.coc : num(f.coc, "--coc（弥散圆直径，毫米）", 0.001, 1);
  const H = (lens * lens) / (N * coc) + lens; // 超焦距（毫米）
  const S = Math.min(sensor.w, sensor.h);

  out(`景深计算    ${sensor.name} · ${lens} mm · f/${N} · 弥散圆 ${coc.toFixed(3)} 毫米`);
  out("");
  row("超焦距", `${dist(H / 1000)}（对焦在这里，从 ${dist(H / 2000)} 到无限远都清晰）`);

  let s; // 对焦距离（毫米）
  if (f.distance !== undefined) {
    s = num(f.distance, "--distance（对焦距离，米）", lens / 1000 + 0.000001, 10000000) * 1000;
    const near = (H * s) / (H + s - lens);
    const far = s >= H ? Infinity : (H * s) / (H - (s - lens));
    row("对焦距离", dist(s / 1000));
    row("清晰范围", far === Infinity ? `${dist(near / 1000)} 到无限远` : `${dist(near / 1000)} 到 ${dist(far / 1000)}（景深 ${dist((far - near) / 1000)}）`);
  }

  if (f.near !== undefined) {
    const nearM = num(f.near, "--near（最近的要清晰的点，米）", 0.01, 100000);
    const needH = 2 * nearM * 1000;
    if (needH <= lens) fail("--near（最近的清晰点）比镜头的最近对焦距离还近，近处前景要用景深合成");
    const needN = (lens * lens) / ((needH - lens) * coc);
    const pick = APERTURES.find((a) => a >= needN);
    out("");
    row(`从 ${round(nearM)} 米 到无限远`, `对焦到 ${dist(needH / 1000)}，光圈不小于 f/${round(needN)}${pick ? `，取 f/${pick}` : ""}${needN > 16 ? "；这么小的光圈衍射已经明显，近处前景改用景深合成" : ""}`);
  }

  if (f.background !== undefined) {
    if (s === undefined) fail("算背景虚化要同时给 --distance（对焦距离）和 --background（背景距离）");
    const bgM = num(f.background, "--background（背景离镜头的距离，米）", 0.01, 10000000);
    const db = bgM * 1000;
    if (db <= s) fail("--background（背景距离）要大于对焦距离");
    const vs = (lens * s) / (s - lens);
    const vb = (lens * db) / (db - lens);
    const blur = (lens / N) * (Math.abs(vs - vb) / vb); // 背景点在传感器上的光斑直径（毫米）
    const pct = (blur / S) * 100;
    const level = pct < 0.15 ? "仍在清晰范围内" : pct < 0.5 ? "轻微柔化，细节还在" : pct < 1.5 ? "明显虚化，轮廓认得出" : pct < 4 ? "重度虚化，只剩色块和光斑" : "完全化开";
    out("");
    row("背景虚化", `背景在 ${round(bgM)} 米处（主体身后 ${round(bgM - s / 1000)} 米）：光斑直径约 ${blur.toFixed(2)} 毫米，占画面短边 ${pct.toFixed(2)}%，${level}`);
    row("想更虚", "加大光圈；换更长的焦段并同比例退远；或让主体离背景更远");
  }
}

// 快门：手持不糊的下限，加上凝固动作需要的速度
function shutter(f) {
  const sensor = sensorOf(f.sensor);
  const lens = num(f.lens, "--lens（焦距，毫米）", 1, 10000);
  const crop = DIAG_FF / Math.hypot(sensor.w, sensor.h);
  const handheld = atLeastAsFast(1 / (lens * crop));

  out(`快门计算    ${sensor.name} · ${lens} mm · 等效 ${Math.round(lens * crop)} mm`);
  out("");
  row("手持不糊", `${show(handheld)} 或更快（焦距法则，已按画幅折算）`);

  if (f.stabilized !== undefined) {
    const stops = num(f.stabilized, "--stabilized（防抖档数）", 0.5, 8);
    row("开了防抖", `防抖 ${round(stops)} 档、主体完全静止时可放宽到 ${show(slowerBy(handheld, stops))}（只管手抖，管不了动作）`);
  }

  let advice = `${show(handheld)} 或更快`;

  if (f.motion !== undefined) {
    const motion = MOTION[f.motion];
    if (!motion) fail(`无法识别 --motion「${f.motion}」，可选 ${Object.keys(MOTION).join(" | ")}`);
    out("");
    if (motion.rule500) {
      const max = round(500 / (lens * crop));
      row(motion.label, `曝光不超过 ${max} 秒（500 法则，已按画幅折算），上三脚架`);
      advice = `按长曝光拍，不超过 ${max} 秒，上三脚架`;
    } else if (motion.range) {
      row(motion.label, `${motion.range[0]} 到 ${motion.range[1]} 秒，上三脚架，必要时加减光镜`);
      advice = `按长曝光拍，${motion.range[0]} 到 ${motion.range[1]} 秒，上三脚架`;
    } else {
      const i = atLeastAsFast(motion.sec);
      row(motion.label, `${show(i)} 或更快`);
      advice = `${show(faster(handheld, i))} 或更快`;
    }
  }

  out("");
  row("建议", advice);
}

// 曝光：EV100 下各档光圈对应的快门
function exposure(f) {
  const ev = num(f.ev, "--ev（EV100）", -10, 20);
  const iso = f.iso === undefined ? 100 : num(f.iso, "--iso", 25, 409600);
  const list = String(f.apertures ?? "1.4,2,2.8,4,5.6,8,11,16,22").split(/[,，\s]+/).filter(Boolean);
  if (!list.length) fail("--apertures 至少要给一档光圈");

  out(`曝光等效    EV${ev} · ISO ${iso}`);
  out("");
  for (const a of list) {
    const N = Number(a);
    if (!(N > 0)) fail(`无法识别光圈「${a}」`);
    const sec = ((N * N) / 2 ** ev) * (iso / 100);
    const limit = sec < 0.000125 * 0.97 ? "，超出多数机身的 1/8000，要加减光镜" : sec > 0.04 ? "，手持偏慢，上三脚架" : "";
    row(`f/${a}`, `${show(nearestIndex(sec))}${limit}`);
  }
  out("");
  out("EV 参考（ISO 100）");
  for (const [evText, scene] of EV_GUIDE) out(`  EV ${evText}    ${scene}`);
}

const FLAGS = {
  framing: ["lens", "subject", "sensor", "ratio", "fill", "cross", "max-distance", "table"],
  dof: ["lens", "aperture", "distance", "near", "background", "sensor", "coc"],
  shutter: ["lens", "sensor", "stabilized", "motion"],
  exposure: ["ev", "iso", "apertures"],
};

function help() {
  out("用法：node frame-calc.mjs <framing|dof|shutter|exposure> [参数]");
  out("");
  out("  framing   站距与取景范围：要站多远，主体才占到画面的大小");
  out("            --lens 焦距（毫米）   --subject 主体沿画面长边的大小（米）   [--fill 主体占长边的比例，默认 0.8]");
  out("            [--sensor ff|aps-c|aps-c-canon|m43|1-inch|36x24]   [--ratio 4:5]   [--cross 主体沿短边的大小（米）]");
  out("            [--max-distance 最多能退到的距离（米）]   [--table 列出各焦段的站距]");
  out("");
  out("  dof       景深、超焦距、背景虚化");
  out("            --lens 焦距   --aperture 光圈值   [--distance 对焦距离（米）]   [--near 最近的要清晰的点（米）]");
  out("            [--background 背景离镜头的距离（米），要和 --distance 一起用]   [--sensor …]   [--coc 弥散圆，毫米]");
  out("");
  out("  shutter   安全快门");
  out("            --lens 焦距   [--sensor …]   [--stabilized 防抖档数]   [--motion 见下]");
  out("            motion: " + Object.keys(MOTION).join(" | "));
  out("");
  out("  exposure  曝光等效：EV100 下各档光圈对应的快门");
  out("            --ev EV100   [--iso 100]   [--apertures 1.8,2.8,4,5.6,8,11,16]");
  out("");
  out("EV 参考（ISO 100）");
  for (const [evText, scene] of EV_GUIDE) out(`  EV ${evText}    ${scene}`);
}

function main() {
  const { pos, flags } = parseArgs(process.argv.slice(2));
  if (!pos.length || flags.help === true) {
    help();
    process.exit(pos.length ? 0 : 1);
  }
  const command = pos[0];
  if (!FLAGS[command]) fail(`无法识别的命令「${command}」，可选 framing | dof | shutter | exposure`);
  const unknown = Object.keys(flags).filter((k) => !FLAGS[command].includes(k) && k !== "help");
  if (unknown.length) fail(`命令 ${command} 不认识参数 ${unknown.map((k) => "--" + k).join("、")}，写法见 node frame-calc.mjs --help`);
  ({ framing, dof, shutter, exposure })[command](flags);
}

main();
