#!/usr/bin/env node
// 用世界卫生组织（WHO）生长标准评估 0–19 岁儿童青少年的体重、身长/身高、头围和 BMI，
// 给出 Z 评分、百分位和判断。零依赖，完全离线，需要 Node.js 18 及以上。
//
//   node growth-check.mjs --sex 男 --birth 2024-03-01 --date 2026-12-10 --weight 11.2 --height 86.5 [--hc 48.5]
//   node growth-check.mjs --sex 女 --age 18m --weight 10.5 --height 81 --range
//   node growth-check.mjs --sex 男 --birth 2024-03-01 --series 记录.json --gestation 32
//
//   --sex 男|女              必填
//   --birth YYYY-MM-DD       出生日期，和 --date 一起用
//   --age 时长               用年龄代替日期：18m、2y3m、200d、6w（也认“岁、个月、周、天”）
//   --date YYYY-MM-DD        测量日期，缺省为今天
//   --weight 千克            体重，精确到 0.01 千克
//   --height 厘米            身长或身高，精确到 0.1 厘米
//   --hc 厘米                头围（只评估到 5 岁）
//   --mode 仰卧|站立|auto    身高怎么量的。auto：不满 24 月按仰卧量身长，之后按站立量身高
//   --gestation 周           出生胎龄。不满 37 周的按矫正年龄评估，矫正到实足 24 月龄为止
//   --no-correction          早产儿也不做年龄矫正
//   --range                  附上该年龄 -3SD 到 +3SD 的参考值
//   --json                   输出 JSON
//
// --series 的文件是一个数组，每项 { date, weight?, height?, hc?, mode? }，按日期排序后逐条评估并比较变化。
//
// 数据是 WHO 官方 LMS 表（见 data/who-lms.json 的 _about）：0–5 岁用 2006 年生长标准的按日表，
// 5–19 岁用 2007 年生长参照的按月表。Z 评分只说明“和同龄人比处在什么位置”，是不是有问题要结合
// 曲线走势、测量条件和临床表现，由儿科或儿童保健医生判断。

import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const DATA = JSON.parse(readFileSync(join(here, "data", "who-lms.json"), "utf8"));

const DAY_MS = 86400000;
const DAYS_PER_MONTH = 30.4375; // WHO 换算月龄用的每月天数
const LAST_DAY = 1856; // 0–5 岁标准的最后一天
const SWITCH_DAY = 731; // WHO 在这一天由“身长”切到“身高”，两者相差 0.7 厘米
const LAST_MONTH = 228; // 5–19 岁参照的最后一个月
const REF_END = LAST_MONTH * DAYS_PER_MONTH;
const WFA_END = 120 * DAYS_PER_MONTH; // 年龄别体重的参照只到 120 月龄
const TERM_DAYS = 280;
const CORRECT_UNTIL = 731; // 早产儿矫正到实足 24 月龄

const INDICATOR = {
  wfa: { name: "年龄别体重", short: "体重", unit: "kg", decimals: 2 },
  lhfa: { name: "年龄别身高", short: "身高", unit: "cm", decimals: 1 },
  wfh: { name: "身高别体重", short: "身高别体重", unit: "kg", decimals: 2 },
  bfa: { name: "年龄别 BMI", short: "BMI", unit: "kg/m²", decimals: 2 },
  hcfa: { name: "年龄别头围", short: "头围", unit: "cm", decimals: 1 },
};

// ---------- 参数 ----------

const args = process.argv.slice(2);
const flags = {};
for (let i = 0; i < args.length; i++) {
  if (!args[i].startsWith("--")) continue;
  flags[args[i].slice(2)] = args[i + 1] !== undefined && !args[i + 1].startsWith("--") ? args[++i] : true;
}
const die = (msg) => {
  console.error(msg);
  process.exit(1);
};
if (flags.help === true || args.length === 0) {
  console.log(
    readFileSync(fileURLToPath(import.meta.url), "utf8")
      .split("\n")
      .filter((l) => l.startsWith("//"))
      .map((l) => l.replace(/^\/\/ ?/, ""))
      .join("\n")
  );
  process.exit(0);
}

const num = (v, name, min, max) => {
  const n = Number(v);
  if (v === undefined || v === true || v === "" || !Number.isFinite(n)) die(`--${name} 要填数字，收到的是“${v === true ? "" : v}”`);
  if (n < min || n > max) die(`--${name} 应在 ${min} 到 ${max} 之间，收到的是 ${n}`);
  return n;
};

const SEX = { 男: "boys", boy: "boys", m: "boys", male: "boys", 女: "girls", girl: "girls", f: "girls", female: "girls" }[String(flags.sex ?? "").trim().toLowerCase()];
if (!SEX) die("请用 --sex 男 或 --sex 填写性别");

function parseDate(s, name) {
  const m = /^(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})日?$/.exec(String(s).trim());
  if (!m) die(`${name} 请写成 YYYY-MM-DD，收到的是“${s}”`);
  const t = Date.UTC(+m[1], +m[2] - 1, +m[3]);
  if (new Date(t).getUTCMonth() !== +m[2] - 1) die(`${name} 不是有效的日期：“${s}”`);
  return t;
}

// 把“2y3m”“18m”“200d”“6周”“1岁6个月”这样的时长换算成天数。
function parseAge(s) {
  const unit = { y: 365.25, 岁: 365.25, m: DAYS_PER_MONTH, 月: DAYS_PER_MONTH, w: 7, 周: 7, 天: 1, 日: 1, d: 1 };
  let days = 0;
  for (const m of String(s).trim().toLowerCase().matchAll(/(\d+(?:\.\d+)?)(年|y|yrs?|个?月|m|o|mos?|个?星期|周|w|天|日|d)?/g)) {
    if (!m[2]) die(`--age 请带上单位，例如 18m、2y3m、200d，收到的是“${s}”`);
    const u = m[2].replace("个", "").replace("年", "y").replace("o", "m")[0];
    days += Number(m[1]) * unit[u];
  }
  if (Number.isFinite(days) && days >= 0) return days;
  die(`--age 看不懂：“${s}”`);
}

// 把天数说成“X 岁 Y 个月 Z 天”。
function sayAge(days) {
  if (days < 0) return `还差 ${Math.round(-days)} 天`;
  if (days < 28) return `${Math.round(days)} 天`;
  if (days < 92) return `${Math.floor(days / 7)} 周${Math.round(days % 7) ? ` ${Math.round(days % 7)} 天` : ""}`;
  let y = Math.floor(days / 365.2425);
  let mo = Math.floor((days - y * 365.2425) / DAYS_PER_MONTH);
  if (mo === 12) {
    y += 1;
    mo = 0;
  }
  const d = Math.round(days - y * 365.2425 - mo * DAYS_PER_MONTH);
  if (y === 0) return `${mo} 个月${d ? ` ${d} 天` : ""}`;
  return `${y} 岁${mo ? ` ${mo} 个月` : ""}${d ? ` ${d} 天` : ""}`;
}

const MODE = { auto: "auto", 仰卧: "仰卧", 躺着: "仰卧", 身长: "仰卧", lying: "仰卧", length: "仰卧", 站立: "站立", 站着: "站立", 身高: "站立", standing: "站立", height: "站立" };
const gestation = flags.gestation === undefined ? 40 : num(flags.gestation, "gestation", 20, 46);
const preterm = gestation < 37;
const correct = flags["no-correction"] !== true && preterm;
const shiftDays = preterm ? TERM_DAYS - gestation * 7 : 0;

// ---------- LMS 计算 ----------

const lerp = (a, b, t) => a + t * (b - a);
const zOf = (X, p) => (Math.abs(p.L) < 1e-9 ? Math.log(X / p.M) / p.S : (Math.pow(X / p.M, p.L) - 1) / (p.L * p.S));
const xOf = (z, p) => (Math.abs(p.L) < 1e-9 ? p.M * Math.exp(p.S * z) : p.M * Math.pow(1 + p.L * p.S * z, 1 / p.L));

// 误差函数的近似式（Abramowitz & Stegun 7.1.26），用来把 Z 评分换成百分位。
function percentile(z) {
  const x = Math.abs(z) / Math.SQRT2;
  const t = 1 / (1 + 0.3275911 * x);
  const erf = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
  return Math.max(0, Math.min(1, 0.5 * (1 + Math.sign(z) * erf)));
}
const sayPct = (p) => (p < 0.005 ? "<1%" : p > 0.995 ? ">99%" : `${Math.round(p * 100)}%`);

// 取某一天龄的 L、M、S。0–5 岁查 2006 年标准的按日表，相邻两天线性插值；5 岁以上查 2007 年参照的按月表。
function lmsByAge(key, days) {
  if (days <= LAST_DAY) {
    const s = DATA.day[key][SEX];
    const i = Math.max(0, Math.min(LAST_DAY, Math.floor(days)));
    // 第 730/731 天之间是 WHO 的身长→身高切换点，不跨过去插值。
    const j = i === SWITCH_DAY - 1 || i === LAST_DAY ? i : i + 1;
    const t = j === i ? 0 : days - i;
    return { L: lerp(s.L[i], s.L[j], t), M: lerp(s.M[i], s.M[j], t), S: lerp(s.S[i], s.S[j], t), standard: "2006" };
  }
  // 5–19 岁参照里身高指标的名字是 hfa，和 0–5 岁的 lhfa 不同。
  const s = DATA.month[key === "lhfa" ? "hfa" : key][SEX];
  const x = days / DAYS_PER_MONTH;
  const last = s.x[s.x.length - 1];
  if (x > last + 0.5) return null; // 超出参照范围
  const xc = Math.max(s.x[0], Math.min(last, x));
  const i = Math.min(s.x.length - 2, Math.floor(xc) - s.x[0]);
  const t = xc - s.x[i];
  return { L: lerp(s.L[i], s.L[i + 1], t), M: lerp(s.M[i], s.M[i + 1], t), S: lerp(s.S[i], s.S[i + 1], t), standard: "2007" };
}

// 取某个身长（“length”）或身高（“height”，厘米）的 L、M、S：每 0.5 厘米一档，档间线性插值。超出范围返回 null。
function lmsBySize(kind, cm) {
  const s = DATA[kind][kind === "length" ? "wfl" : "wfh"][SEX];
  if (cm < s.x[0] || cm > s.x[s.x.length - 1]) return null;
  const pos = (cm - s.x[0]) / 0.5;
  const i = Math.min(s.x.length - 2, Math.floor(pos));
  const t = pos - i;
  return { L: lerp(s.L[i], s.L[i + 1], t), M: lerp(s.M[i], s.M[i + 1], t), S: lerp(s.S[i], s.S[i + 1], t) };
}

// ---------- 判断 ----------

// level：-3 明显偏低，-2 偏低，0 正常，1 需留意，2 偏高，3 明显偏高。
function classify(key, z, standard) {
  if (key === "hcfa") return z < -2 ? ["偏小", -2] : z > 2 ? ["偏大", 2] : ["正常范围", 0];
  if (key === "wfa") return z < -3 ? ["明显不足", -3] : z < -2 ? ["不足", -2] : z > 3 ? ["明显高于同龄", 3] : z > 2 ? ["高于同龄", 2] : ["正常范围", 0];
  if (key === "lhfa") return z < -3 ? ["明显矮小", -3] : z < -2 ? ["矮小", -2] : z > 2 ? ["高于同龄", 2] : ["正常范围", 0];
  if (key === "wfh") return z < -3 ? ["严重消瘦", -3] : z < -2 ? ["消瘦", -2] : z > 3 ? ["肥胖", 3] : z > 2 ? ["超重", 2] : ["正常范围", 0];
  // BMI：0–5 岁标准把 >+1SD 叫“可能超重”、>+2SD 超重、>+3SD 肥胖；5–19 岁参照把 >+1SD 叫超重、>+2SD 肥胖。
  if (standard === "2006") return z < -3 ? ["严重消瘦", -3] : z < -2 ? ["消瘦", -2] : z > 3 ? ["肥胖", 3] : z > 2 ? ["超重", 2] : z > 1 ? ["可能超重", 1] : ["正常范围", 0];
  return z < -3 ? ["严重消瘦", -3] : z < -2 ? ["消瘦", -2] : z > 2 ? ["肥胖", 3] : z > 1 ? ["超重", 2] : ["正常范围", 0];
}

// ---------- 评估一条测量记录 ----------

function assess(rec) {
  const out = { date: rec.date ?? null, chronoDays: rec.days, usedDays: rec.usedDays, measuredAs: rec.lying ? "仰卧量的身长" : "站立量的身高", results: {}, notes: [] };
  const d = rec.usedDays;
  if (d < 0) {
    out.notes.push("矫正胎龄还不到 40 周：这个阶段请用早产儿生长曲线（Fenton 2013 或 INTERGROWTH-21st 新生儿标准），本工具不适用。");
    return out;
  }
  const put = (key, value, lms, extra = {}) => {
    if (!lms) {
      out.results[key] = { value, outOfRange: true, ...extra };
      return;
    }
    const z = zOf(value, lms);
    const [label, level] = classify(key, z, lms.standard);
    out.results[key] = { value, z, percentile: percentile(z), label, level, standard: lms.standard, lms, ...extra };
  };
  if (d > REF_END + 15) {
    // 超出 5–19 岁参照：不再算 Z 评分，改用成人的 BMI 分类口径。
    const bmi = rec.weight !== undefined && rec.height !== undefined ? rec.weight / (rec.height / 100) ** 2 : null;
    out.notes.push(
      `年龄已超出 WHO 5–19 岁生长参照（到 228 月龄）。` +
        (bmi === null
          ? "成年后的体重是否合适请看 BMI。"
          : `BMI ${bmi.toFixed(1)}：按 WHO 成人标准属于${adultBmi(bmi, "who")}；按中国《成人体重判定》（WS/T 428—2013）属于${adultBmi(bmi, "china")}。`)
    );
    return out;
  }
  if (rec.weight !== undefined) {
    if (d <= WFA_END + 15) put("wfa", rec.weight, lmsByAge("wfa", d));
    else out.notes.push("WHO 的年龄别体重参照只到 10 岁，这个年龄请看年龄别 BMI。");
  }
  if (rec.height !== undefined) {
    // 不满 24 月龄的标准用的是仰卧身长，之后是站立身高；量法和标准不一致时按 WHO 的做法加减 0.7 厘米。
    const needLength = d < SWITCH_DAY;
    const h = needLength === rec.lying ? rec.height : rec.height + (needLength ? 0.7 : -0.7);
    put("lhfa", h, lmsByAge("lhfa", d), { converted: Math.abs(h - rec.height) > 1e-9, measured: rec.height });
    if (rec.weight !== undefined) {
      // 身高别体重的参照表只到 5 岁（65–120 厘米），更大的孩子看 BMI。
      if (d <= LAST_DAY) put("wfh", rec.weight, lmsBySize(needLength ? "length" : "height", h), { by: needLength ? "身长" : "身高", converted: Math.abs(h - rec.height) > 1e-9 });
      put("bfa", rec.weight / (rec.height / 100) ** 2, lmsByAge("bfa", d));
    }
  }
  if (rec.hc !== undefined) {
    if (d <= LAST_DAY) put("hcfa", rec.hc, lmsByAge("hcfa", d));
    else out.notes.push("WHO 的年龄别头围标准只到 5 岁。");
  }
  return out;
}

// 成年人的 BMI 分类：WHO 的口径和中国卫生行业标准《成人体重判定》（WS/T 428—2013）的口径。
function adultBmi(bmi, standard) {
  if (bmi < 18.5) return "体重过低";
  if (standard === "china") return bmi < 24 ? "体重正常" : bmi < 28 ? "超重" : "肥胖";
  return bmi < 25 ? "体重正常" : bmi < 30 ? "超重" : "肥胖";
}

// ---------- 读取测量记录 ----------

function makeRecord(o) {
  const r = {};
  if (o.date !== undefined) r.date = String(o.date);
  if (o.weight !== undefined) r.weight = num(o.weight, "weight", 0.3, 250);
  if (o.height !== undefined) r.height = num(o.height, "height", 30, 230);
  if (o.hc !== undefined) r.hc = num(o.hc, "hc", 25, 70);
  const mode = String(o.mode ?? "auto").trim().toLowerCase();
  if (!MODE[mode]) die(`测量方式只能是 仰卧、站立 或 auto，收到的是“${o.mode}”`);
  r.mode = MODE[mode];
  if (r.weight === undefined && r.height === undefined && r.hc === undefined) die("至少给一个测量值：--weight、--height 或 --hc");
  return r;
}

let records = [];
if (typeof flags.series === "string") {
  if (!existsSync(flags.series)) die(`找不到 --series 文件：${flags.series}`);
  if (flags.birth === undefined) die("用 --series 时请同时给 --birth 出生日期");
  let arr;
  try {
    arr = JSON.parse(readFileSync(flags.series, "utf8"));
  } catch (e) {
    die(`--series 文件不是合法 JSON：${e.message}`);
  }
  if (!Array.isArray(arr) || !arr.length) die("--series 文件应是一个非空数组");
  const birth = parseDate(flags.birth, "--birth");
  records = arr
    .map((o, i) => {
      if (!o || typeof o !== "object" || o.date === undefined) die(`--series 第 ${i + 1} 项缺少 date`);
      const rec = makeRecord(o);
      rec.days = (parseDate(o.date, `--series 第 ${i + 1} 项的 date`) - birth) / DAY_MS;
      if (rec.days < 0) die(`--series 第 ${i + 1} 项的测量日期早于出生日期`);
      return rec;
    })
    .sort((a, b) => a.days - b.days);
} else {
  const rec = makeRecord({ date: flags.date, weight: flags.weight, height: flags.height, hc: flags.hc, mode: flags.mode });
  if (flags.age !== undefined && flags.birth !== undefined) die("--age 和 --birth 只用其中一个");
  if (flags.age !== undefined) rec.days = parseAge(flags.age);
  else if (flags.birth !== undefined) {
    const date = flags.date === undefined ? Date.now() : parseDate(flags.date, "--date");
    rec.days = (date - parseDate(flags.birth, "--birth")) / DAY_MS;
    rec.date = new Date(date).toISOString().slice(0, 10);
    if (rec.days < 0) die("测量日期早于出生日期");
  } else die("请给 --birth 出生日期，或用 --age 直接给年龄");
  records = [rec];
}
for (const r of records) {
  r.lying = r.mode === "auto" ? r.days < SWITCH_DAY : r.mode === "仰卧";
  r.usedDays = correct && r.days < CORRECT_UNTIL ? r.days - shiftDays : r.days;
}

const runs = records.map(assess);

if (flags.json === true) {
  console.log(JSON.stringify({ sex: SEX === "boys" ? "男" : "女", gestationWeeks: gestation, ageCorrected: correct, runs }, null, 2));
  process.exit(0);
}

// ---------- 输出 ----------

const f = (v, d) => v.toFixed(d);
const signed = (z) => `${z >= 0 ? "+" : ""}${f(z, 2)}`;
const ok = (run, key) => run.results[key] && !run.results[key].outOfRange;
const cell = (run, key) => {
  const r = run.results[key];
  if (!r) return "—";
  if (r.outOfRange) return "超出参照范围";
  return `${f(r.value, INDICATOR[key].decimals)}（${signed(r.z)}）`;
};

const lines = ["## 生长评估（WHO 标准）", ""];
lines.push(`性别：${SEX === "boys" ? "男" : "女"}　早产矫正：${preterm ? (correct ? `按矫正年龄评估（出生胎龄 ${gestation} 周，矫正到实足 24 月龄）` : "已用 --no-correction 关闭") : "无"}`);
const notes = [];

for (const run of runs) {
  if (runs.length > 4 && run.usedDays >= 0) break; // 记录很多时只留下面的对比表，不逐条展开
  lines.push("", `### ${run.date ?? "本次测量"}｜实足 ${sayAge(run.chronoDays)}${preterm && correct ? `｜评估用年龄 ${sayAge(run.usedDays)}（矫正后）` : ""}`);
  if (run.results.lhfa?.converted) lines.push(`身高量法：${run.measuredAs}；标准在这一档用的是${run.usedDays < SWITCH_DAY ? "仰卧身长" : "站立身高"}，已按 WHO 的做法${run.usedDays < SWITCH_DAY ? "加" : "减"} 0.7 厘米后比对。`);
  else if (run.results.lhfa) lines.push(`身高量法：${run.measuredAs}`);
  lines.push("");
  if (run.usedDays < 0 || !Object.keys(run.results).length) {
    // 矫正胎龄不满 40 周，或已超出参照年龄：不列表，只给出说明。
    for (const n of run.notes) notes.push(n);
    continue;
  }
  lines.push("| 指标 | 测量值（Z 评分） | 百分位 | 判断 |", "|---|---|---|---|");
  for (const key of Object.keys(INDICATOR)) {
    const r = run.results[key];
    if (!r) continue;
    const name = key === "wfh" ? `${INDICATOR[key].name}（按${r.by}）` : INDICATOR[key].name;
    if (r.outOfRange) {
      lines.push(`| ${name} | ${f(r.value, INDICATOR[key].decimals)} ${INDICATOR[key].unit} | — | 测量值不在 WHO 参照表内 |`);
      continue;
    }
    lines.push(`| ${name} | ${f(r.measured ?? r.value, INDICATOR[key].decimals)} ${INDICATOR[key].unit}（${signed(r.z)}） | ${sayPct(r.percentile)} | ${r.label} |`);
  }
  lines.push("");
  const keys = Object.keys(run.results).filter((k) => ok(run, k));
  if (keys.length) {
    const parts = keys.map((k) => {
      const r = run.results[k];
      const label = k === "wfh" ? `按${r.by}的体重` : INDICATOR[k].short;
      return `${label} ${f(xOf(-2, r.lms), INDICATOR[k].decimals)}～${f(xOf(0, r.lms), INDICATOR[k].decimals)}～${f(xOf(2, r.lms), INDICATOR[k].decimals)} ${INDICATOR[k].unit}`;
    });
    lines.push(`同龄参考值（-2SD～中位数～+2SD）：${parts.join("；")}。`, "");
  }
  for (const n of run.notes) notes.push(n);

  const outside = keys.filter((k) => k !== "hcfa" && Math.abs(run.results[k].z) > 2);
  const watch = keys.filter((k) => run.results[k].level === 1);
  if (outside.length) notes.push(`${run.date ?? "本次测量"} ${outside.map((k) => INDICATOR[k].name).join("、")} 超出 ±2SD。单次结果不能下结论，建议带上生长记录到儿童保健科或儿科，由医生结合曲线走势判断。`);
  if (watch.length) notes.push(`${run.date ?? "本次测量"} ${watch.map((k) => INDICATOR[k].name).join("、")} 在 +1SD 到 +2SD 之间，是需要留意的区间：关注体重增速、饮食结构和运动，按儿保计划复测。`);
  if (ok(run, "hcfa") && Math.abs(run.results.hcfa.z) > 2) notes.push(`${run.date ?? "本次测量"} 头围偏大或偏小，要结合父母头围和孩子的发育情况看；头围增长明显加快或减慢，或伴有发育落后，应由医生评估。`);
  if (keys.some((k) => Math.abs(run.results[k].z) > 5)) notes.push("有指标的 Z 评分超过 ±5，多半是测量值或出生日期录入有误，请核对后重算。");
  for (const k of Object.keys(run.results)) if (run.results[k].outOfRange) notes.push(`${run.date ?? "本次测量"} ${INDICATOR[k].name}：测量值不在 WHO 参照表范围内，这一项没有结果。`);
}

// 多次测量：列出每一次的 Z 评分，并比较相邻两次的变化。
const valid = runs.filter((r) => r.usedDays >= 0 && Object.keys(r.results).some((k) => ok(r, k)));
if (valid.length > 1) {
  const cols = ["wfa", "lhfa", "bfa", "hcfa"].filter((k) => valid.some((r) => ok(r, k)));
  const sep = "|---|---|" + cols.map(() => "---").join("|") + "|";
  lines.push("### 多次测量对比（测量值与 Z 评分）", "", "| 测量日期 | 年龄 | " + cols.map((k) => INDICATOR[k].short).join(" | ") + " |", sep);
  for (const run of valid) lines.push(`| ${run.date} | ${sayAge(run.usedDays)} | ${cols.map((k) => cell(run, k)).join(" | ")} |`);
  lines.push("");
  for (let i = 1; i < valid.length; i++) {
    const gap = valid[i].usedDays - valid[i - 1].usedDays;
    for (const k of cols) {
      if (!ok(valid[i - 1], k) || !ok(valid[i], k)) continue;
      const delta = valid[i].results[k].z - valid[i - 1].results[k].z;
      if (Math.abs(delta) > 0.67) notes.push(`${valid[i - 1].date} 到 ${valid[i].date}（间隔 ${sayAge(gap)}）${INDICATOR[k].name} 的 Z 评分${delta > 0 ? "上升" : "下降"} ${f(Math.abs(delta), 2)}，跨越了主要百分位线，建议请医生结合整条生长曲线判断。`);
    }
  }
}

// 参考值表：-3SD 到 +3SD 各档对应的测量值。
if (flags.range === true && valid.length) {
  const d = valid[0].usedDays;
  const keys = ["wfa", "lhfa", "bfa", "hcfa"].filter((k) => (k === "hcfa" ? d <= LAST_DAY : d <= (k === "wfa" ? WFA_END : REF_END) + 15));
  if (keys.length) {
    const sep = "|---|---|" + keys.map(() => "---").join("|") + "|";
    lines.push(`### ${sayAge(d)}的参考值（各档 Z 评分对应的测量值）`, "", "| Z 评分 | 百分位 | " + keys.map((k) => INDICATOR[k].short).join(" | ") + " |", sep);
    for (const z of [-3, -2, -1, 0, 1, 2, 3]) lines.push(`| ${signed(z)} | ${sayPct(percentile(z))} | ${keys.map((k) => f(xOf(z, lmsByAge(k, d)), INDICATOR[k].decimals)).join(" | ")} |`);
    lines.push(``, `单位：${keys.map((k) => `${INDICATOR[k].short} ${INDICATOR[k].unit}`).join("，")}${d < SWITCH_DAY ? "；不满 24 月龄的“身高”指仰卧量的身长" : ""}。`, "");
  }
}

if (preterm && correct && valid.length) notes.unshift("早产儿按矫正年龄评估：直接用实足年龄会把孩子算得偏小。满 24 月龄（实足）以后不再矫正。");
if (gestation >= 37 && gestation < 40) notes.unshift("出生胎龄已满 37 周，属于足月，不做年龄矫正。");
if (valid.length === 1) notes.push("这是单次测量：最好和出生以来的记录连成曲线看走势，一次结果说明不了趋势。");
notes.push("判断口径：WHO 把 Z 评分低于 -2SD 或高于 +2SD 视为需要关注，但这只是“和同龄人比”的位置，受测量误差、遗传身高、青春期启动时间等影响，不是诊断。");

console.log(lines.join("\n"));
console.log("提示：");
for (const n of [...new Set(notes)]) console.log(`- ${n}`);
console.log("\n依据：WHO 儿童生长标准（2006）和 5–19 岁生长参照（2007）的 LMS 参数，取自 who.int 官方表格；数据可用 node refresh-who-lms.mjs --check 复核。");
