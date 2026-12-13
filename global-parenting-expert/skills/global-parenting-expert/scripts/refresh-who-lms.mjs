#!/usr/bin/env node
// 从世界卫生组织官网重新下载生长标准 LMS 表，生成本目录 data/who-lms.json。
// 零依赖，需要 Node.js 18 及以上。平时不用运行：growth-check.mjs 只读已经生成好的数据文件。
//
//   node refresh-who-lms.mjs                     下载并生成
//   node refresh-who-lms.mjs --from-dir <目录>   不联网，从已经下载好的 xlsx 生成（文件名见下表）
//   node refresh-who-lms.mjs --check             只检查现有数据文件，不联网也不写文件
//
// 数据来源（核对日期 2026-12-13）：
//   0–5 岁   WHO Child Growth Standards（2006）按日展开表，第 0–1856 天，每天一行 L、M、S
//   5–19 岁  WHO Growth Reference 2007，按月，61–228 月（体重只到 120 月）
//   身长/身高别体重  0.5 厘米一档
// 引用要求见 https://www.who.int/tools/child-growth-standards（数据公开，注明出处即可）。

import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { readSheets } from "./xlsx-mini.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const outFile = join(here, "data", "who-lms.json");

const args = process.argv.slice(2);
const flags = {};
for (let i = 0; i < args.length; i++) if (args[i].startsWith("--")) flags[args[i].slice(2)] = args[i + 1] && !args[i + 1].startsWith("--") ? args[++i] : true;
const die = (msg) => {
  console.error(msg);
  process.exit(1);
};

const CDN = "https://cdn.who.int/media/docs/default-source/child-growth/";
const STD = CDN + "child-growth-standards/indicators/";
const REF = CDN + "growth-reference-5-19-years/";
// 每张表：本地文件名、类别、指标、性别、行数、首末自变量、官方地址、一个已知的中位数（防止拿错文件）。
const SOURCES = [
  { file: "wfa-boys.xlsx", kind: "day", key: "wfa", sex: "boys", rows: 1857, x: [0, 1856], median: [0, 3.3464], url: STD + "weight-for-age/expanded-tables/wfa-boys-zscore-expanded-tables.xlsx" },
  { file: "wfa-girls.xlsx", kind: "day", key: "wfa", sex: "girls", rows: 1857, x: [0, 1856], median: [0, 3.2322], url: STD + "weight-for-age/expanded-tables/wfa-girls-zscore-expanded-tables.xlsx" },
  { file: "lhfa-boys.xlsx", kind: "day", key: "lhfa", sex: "boys", rows: 1857, x: [0, 1856], median: [0, 49.8842], url: STD + "length-height-for-age/expandable-tables/lhfa-boys-zscore-expanded-tables.xlsx" },
  { file: "lhfa-girls.xlsx", kind: "day", key: "lhfa", sex: "girls", rows: 1857, x: [0, 1856], median: [0, 49.1477], url: STD + "length-height-for-age/expandable-tables/lhfa-girls-zscore-expanded-tables.xlsx" },
  { file: "hcfa-boys.xlsx", kind: "day", key: "hcfa", sex: "boys", rows: 1857, x: [0, 1856], median: [0, 34.4618], url: STD + "head-circumference-for-age/expanded-tables/hcfa-boys-zscore-expanded-tables.xlsx" },
  { file: "hcfa-girls.xlsx", kind: "day", key: "hcfa", sex: "girls", rows: 1857, x: [0, 1856], median: [0, 33.8787], url: STD + "head-circumference-for-age/expanded-tables/hcfa-girls-zscore-expanded-tables.xlsx" },
  { file: "bfa-boys.xlsx", kind: "day", key: "bfa", sex: "boys", rows: 1857, x: [0, 1856], median: [0, 13.4069], url: STD + "body-mass-index-for-age/expanded-tables/bfa-boys-zscore-expanded-tables.xlsx" },
  { file: "bfa-girls.xlsx", kind: "day", key: "bfa", sex: "girls", rows: 1857, x: [0, 1856], median: [0, 13.3363], url: STD + "body-mass-index-for-age/expanded-tables/bfa-girls-zscore-expanded-tables.xlsx" },
  { file: "bfa07-boys.xlsx", kind: "month", key: "bfa", sex: "boys", rows: 168, x: [61, 228], median: [61, 15.2641], url: REF + "bmi-for-age-(5-19-years)/bmi-boys-z-who-2007-exp.xlsx" },
  { file: "bfa07-girls.xlsx", kind: "month", key: "bfa", sex: "girls", rows: 168, x: [61, 228], median: [61, 15.2441], url: REF + "bmi-for-age-(5-19-years)/bmi-girls-z-who-2007-exp.xlsx" },
  { file: "hfa07-boys.xlsx", kind: "month", key: "hfa", sex: "boys", rows: 168, x: [61, 228], median: [61, 110.2647], url: REF + "height-for-age-(5-19-years)/hfa-boys-z-who-2007-exp.xlsx" },
  { file: "hfa07-girls.xlsx", kind: "month", key: "hfa", sex: "girls", rows: 168, x: [61, 228], median: [61, 109.6016], url: REF + "height-for-age-(5-19-years)/hfa-girls-z-who-2007-exp.xlsx" },
  { file: "wfa07-boys.xlsx", kind: "month", key: "wfa", sex: "boys", rows: 60, x: [61, 120], median: [61, 18.5057], url: REF + "weight-for-age-(5-10-years)/hfa-boys-z-who-2007-exp_0ff9c43c-8cc0-4c23-9fc6-81290675e08b.xlsx" },
  { file: "wfa07-girls.xlsx", kind: "month", key: "wfa", sex: "girls", rows: 60, x: [61, 120], median: [61, 18.2579], url: REF + "weight-for-age-(5-10-years)/hfa-girls-z-who-2007-exp_7ea58763-36a2-436d-bef0-7fcfbadd2820.xlsx" },
  { file: "wfl-boys.xlsx", kind: "length", key: "wfl", sex: "boys", rows: 131, x: [45, 110], median: [45, 2.441], url: STD + "weight-for-length-height/wfl_boys_0-to-2-years_zscores.xlsx" },
  { file: "wfl-girls.xlsx", kind: "length", key: "wfl", sex: "girls", rows: 131, x: [45, 110], median: [45, 2.4607], url: STD + "weight-for-length-height/wfl_girls_0-to-2-years_zscores.xlsx" },
  { file: "wfh-boys.xlsx", kind: "height", key: "wfh", sex: "boys", rows: 111, x: [65, 120], median: [65, 7.4327], url: STD + "weight-for-length-height/wfh_boys_2-to-5-years_zscores.xlsx" },
  { file: "wfh-girls.xlsx", kind: "height", key: "wfh", sex: "girls", rows: 111, x: [65, 120], median: [65, 7.2402], url: STD + "weight-for-length-height/wfh_girls_2-to-5-years_zscores.xlsx" },
];

// 表里的小数带浮点噪声（如 0.14602000000000001）。按官方公布的位数取整，并确认取整没改掉有效数字。
function tidy(values, decimals, label) {
  const out = values.map((v) => {
    const r = Number(v.toFixed(decimals));
    return Object.is(r, -0) ? 0 : r;
  });
  const drift = values.reduce((m, v, i) => Math.max(m, Math.abs(v - out[i])), 0);
  if (drift > 1e-9) die(`${label}：有数值取 ${decimals} 位小数后与原值相差 ${drift}，请检查官方表格是否改了精度。`);
  return out;
}

// 把一张工作表读成 { x, L, M, S }，并核对表头、行数、自变量连续性和基准中位数。
function readTable(buf, src) {
  const sheet = readSheets(buf)[0];
  if (!sheet || sheet.length < 3) die(`${src.file}：没有读到数据表`);
  const head = sheet[0];
  const step = src.kind === "day" ? 1 : src.kind === "month" ? 1 : 0.5;
  const label = src.kind === "day" ? "Day" : src.kind === "month" ? "Month" : src.kind === "length" ? "Length" : "Height";
  if (head[0] !== label || head[1] !== "L" || head[2] !== "M" || head[3] !== "S") die(`${src.file}：表头是 [${head.slice(0, 4).join(", ")}]，和预期（${label}, L, M, S）不符`);
  const rows = sheet.slice(1).filter((r) => r[0] !== "");
  if (rows.length !== src.rows) die(`${src.file}：有 ${rows.length} 行数据，预期 ${src.rows} 行`);
  const num = (s, what, i) => {
    const v = Number(s);
    if (s === "" || !Number.isFinite(v)) die(`${src.file}：第 ${i + 2} 行的 ${what} 不是数值（“${s}”）`);
    return v;
  };
  const table = { x: [], L: [], M: [], S: [] };
  rows.forEach((r, i) => {
    table.x.push(num(r[0], "自变量", i));
    table.L.push(num(r[1], "L", i));
    table.M.push(num(r[2], "M", i));
    table.S.push(num(r[3], "S", i));
  });
  for (let i = 0; i < table.x.length; i++) {
    const want = src.x[0] + i * step;
    if (Math.abs(table.x[i] - want) > 1e-9) die(`${src.file}：第 ${i + 2} 行自变量是 ${table.x[i]}，预期 ${want}`);
  }
  const at = table.x.indexOf(src.median[0]);
  if (at < 0 || Math.abs(table.M[at] - src.median[1]) > 5e-5) die(`${src.file}：x=${src.median[0]} 处的中位数是 ${table.M[at]}，基准值应为 ${src.median[1]}，可能拿错了文件`);
  table.L = tidy(table.L, 4, `${src.file} 的 L`);
  table.M = tidy(table.M, 4, `${src.file} 的 M`);
  table.S = tidy(table.S, 5, `${src.file} 的 S`);
  return table;
}

// 检查已经生成的数据文件：结构、行数、基准点。返回问题列表。
function checkExisting() {
  const problems = [];
  if (!existsSync(outFile)) return ["找不到数据文件 data/who-lms.json，请运行 node refresh-who-lms.mjs 生成"];
  let data;
  try {
    data = JSON.parse(readFileSync(outFile, "utf8"));
  } catch (e) {
    return [`数据文件不是合法 JSON：${e.message}`];
  }
  for (const src of SOURCES) {
    const t = src.kind === "day" ? data.day?.[src.key]?.[src.sex] : src.kind === "month" ? data.month?.[src.key]?.[src.sex] : data[src.kind]?.[src.key]?.[src.sex];
    if (!t) {
      problems.push(`缺 ${src.file} 对应的数据（${src.kind}/${src.key}/${src.sex}）`);
      continue;
    }
    const n = src.kind === "day" ? t.M.length : t.x?.length;
    if (n !== src.rows) problems.push(`${src.file} 对应的数据有 ${n} 行，预期 ${src.rows} 行`);
    const i = src.kind === "day" ? src.median[0] : t.x.indexOf(src.median[0]);
    if (i < 0 || Math.abs(t.M[i] - src.median[1]) > 5e-5) problems.push(`${src.file} 的基准中位数不符`);
  }
  return problems;
}

if (flags.check === true) {
  const problems = checkExisting();
  if (problems.length) {
    for (const p of problems) console.error("问题：" + p);
    process.exit(1);
  }
  console.log(`数据文件正常：${outFile}（${SOURCES.length} 张表，行数和基准中位数都与源表一致）`);
  process.exit(0);
}

const fromDir = typeof flags["from-dir"] === "string" ? flags["from-dir"] : null;
const out = { _about: {}, day: {}, month: {}, length: {}, height: {} };
const retrieved = new Date().toISOString().slice(0, 10);

for (const src of SOURCES) {
  let buf;
  if (fromDir) {
    const p = join(fromDir, src.file);
    if (!existsSync(p)) die(`--from-dir 里找不到 ${p}`);
    buf = readFileSync(p);
  } else {
    process.stdout.write(`下载 ${src.file} … `);
    try {
      const res = await fetch(src.url, { signal: AbortSignal.timeout(120000), headers: { "user-agent": "Mozilla/5.0" } });
      if (!res.ok) die(`HTTP ${res.status}`);
      buf = Buffer.from(await res.arrayBuffer());
    } catch (e) {
      die(`失败：${String(e.cause || e.message).slice(0, 120)}\n可以稍后重试，或把官方 xlsx 按脚本开头的文件名放进一个目录后用 --from-dir 生成。`);
    }
    console.log(`${buf.length} 字节`);
  }
  const table = readTable(buf, src);
  if (src.kind === "day") {
    out.day[src.key] ??= {};
    out.day[src.key][src.sex] = { L: table.L, M: table.M, S: table.S };
  } else if (src.kind === "month") {
    out.month[src.key] ??= {};
    out.month[src.key][src.sex] = table;
  } else {
    out[src.kind][src.key] ??= {};
    out[src.kind][src.key][src.sex] = table;
  }
}

out._about = {
  title: "WHO 生长标准 LMS 参数",
  standards: [
    "WHO Child Growth Standards (2006)：0–5 岁，day 下每个数组的下标就是日龄（0–1856）",
    "WHO Growth Reference 2007：5–19 岁，month 下的 x 是月龄（61–228，体重只到 120）",
    "length / height：身长别体重（45–110 cm）和身高别体重（65–120 cm），每 0.5 cm 一档",
  ],
  notes: [
    "年龄别身高和年龄别 BMI 在第 730/731 天处由 WHO 自己做了身长到身高的切换，不要跨过这一点插值",
    "L≈0 时 Z 评分用 ln(X/M)/S，否则用 ((X/M)^L-1)/(L*S)",
  ],
  sources: SOURCES.map((s) => `${s.file}  ${s.url}`),
  retrieved: fromDir ? "由本地 xlsx 生成" : retrieved,
};

// 每个数组单独成行，方便以后比对版本。
const lines = ["{"];
const section = (name, body, comma) => {
  lines.push(`  ${JSON.stringify(name)}: {`);
  body();
  lines.push("  }" + (comma ? "," : ""));
};
section("_about", () => {
  for (const [k, v] of Object.entries(out._about)) lines.push(`    ${JSON.stringify(k)}: ${JSON.stringify(v)},`);
  lines[lines.length - 1] = lines[lines.length - 1].replace(/,$/, "");
}, true);
const series = (obj) => {
  for (const [k, v] of Object.entries(obj)) {
    lines.push(`      ${JSON.stringify(k)}: {`);
    for (const [k2, arr] of Object.entries(v)) lines.push(`        ${JSON.stringify(k2)}: [${arr.join(",")}],`);
    lines[lines.length - 1] = lines[lines.length - 1].replace(/,$/, "");
    lines.push(`      }${Object.keys(obj).at(-1) === k ? "" : ","}`);
  }
};
section("day", () => {
  for (const [key, bySex] of Object.entries(out.day)) {
    lines.push(`    ${JSON.stringify(key)}: {`);
    series(bySex);
    lines.push(`    }${Object.keys(out.day).at(-1) === key ? "" : ","}`);
  }
}, true);
section("month", () => {
  for (const [key, bySex] of Object.entries(out.month)) {
    lines.push(`    ${JSON.stringify(key)}: {`);
    series(bySex);
    lines.push(`    }${Object.keys(out.month).at(-1) === key ? "" : ","}`);
  }
}, true);
for (const kind of ["length", "height"]) {
  section(kind, () => {
    for (const [key, bySex] of Object.entries(out[kind])) {
      lines.push(`    ${JSON.stringify(key)}: {`);
      series(bySex);
      lines.push(`    }${Object.keys(out[kind]).at(-1) === key ? "" : ","}`);
    }
  }, kind !== "height");
}
lines.push("}");

mkdirSync(dirname(outFile), { recursive: true });
writeFileSync(outFile, lines.join("\n") + "\n");

const problems = checkExisting();
console.log(`已生成：${outFile}`);
console.log(`表格 ${SOURCES.length} 张，文件大小 ${(readFileSync(outFile).length / 1024).toFixed(0)} KB。`);
if (problems.length) {
  for (const p of problems) console.error("问题：" + p);
  process.exit(1);
}
console.log("自检通过：行数、自变量连续性、基准中位数都和源表一致。");
if (!fromDir) console.log(`如果 data 目录里还有旧文件需要保留，请自行备份；来源清单已写进数据文件的 _about.sources。`);
