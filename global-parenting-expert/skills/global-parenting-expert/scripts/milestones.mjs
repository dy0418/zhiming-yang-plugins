#!/usr/bin/env node
// 按美国 CDC 的发育里程碑清单逐条核对孩子的表现，并给出“下一步怎么办”。零依赖，离线，需要 Node.js 18 及以上。
//
//   node milestones.mjs 20                核对 20 月龄的孩子（用已经过了的最近一档：18 月龄清单）
//   node milestones.mjs 20 --missing 3,7  标出还没出现的项目编号（编号见输出）
//   node milestones.mjs 20 --lost 5       标出“曾经会、现在不会了”的项目，属于要立即评估的信号
//   node milestones.mjs --birth 2025-03-01 --date 2026-12-10 [--gestation 34]
//   node milestones.mjs --list            列出 12 档清单的月龄
//
//   --next      顺带列出下一档清单，看“接下来会出现什么”
//   --en        每条附英文原文
//   --json      输出 JSON
//
// 清单取自 CDC “Learn the Signs. Act Early.”（见 data/cdc-milestones.mjs）。里程碑是“多数（75% 以上）孩子到这个
// 月龄已经会做”的事，用来提醒何时该找医生，不能代替标准化的发育筛查，更不是诊断。

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ABOUT, AGES, RED_FLAGS, SECTIONS } from "./data/cdc-milestones.mjs";

const args = process.argv.slice(2);
const flags = {};
const pos = [];
for (let i = 0; i < args.length; i++) {
  if (args[i].startsWith("--")) flags[args[i].slice(2)] = args[i + 1] !== undefined && !args[i + 1].startsWith("--") ? args[++i] : true;
  else pos.push(args[i]);
}
const die = (msg) => {
  console.error(msg);
  process.exit(1);
};
if (flags.help === true || (args.length === 0)) {
  console.log(
    readFileSync(fileURLToPath(import.meta.url), "utf8")
      .split("\n")
      .filter((l) => l.startsWith("//"))
      .map((l) => l.replace(/^\/\/ ?/, ""))
      .join("\n")
  );
  process.exit(0);
}
if (flags.list === true) {
  for (const a of AGES) console.log(`${String(a.months).padStart(3)} 月龄（${a.months % 12 === 0 ? a.months / 12 + " 岁" : a.months + " 个月"}）  ${a.social.length + a.language.length + a.cognitive.length + a.movement.length} 项  https://www.cdc.gov/act-early/milestones/${a.slug}.html`);
  process.exit(0);
}

// ---------- 算月龄 ----------

const DAY_MS = 86400000;
const DAYS_PER_MONTH = 30.4375;
let months = null;
if (flags.birth !== undefined) {
  const d = (s, what) => {
    const m = /^(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})日?$/.exec(String(s).trim());
    if (!m) die(`${what} 请写成 YYYY-MM-DD，收到的是“${s}”`);
    return Date.UTC(+m[1], +m[2] - 1, +m[3]);
  };
  const date = flags.date === undefined ? Date.now() : d(flags.date, "--date");
  const days = (date - d(flags.birth, "--birth")) / DAY_MS;
  if (days < 0) die("测量日期早于出生日期");
  const gestation = flags.gestation === undefined ? 40 : Number(flags.gestation);
  if (!Number.isFinite(gestation) || gestation < 20 || gestation > 46) die("--gestation 应是 20 到 46 之间的周数");
  const corrected = gestation < 37 && days < 731 ? days - (280 - gestation * 7) : days;
  months = corrected / DAYS_PER_MONTH;
  if (corrected < 0) die("矫正胎龄还不到 40 周，暂时不用核对里程碑；请按矫正月龄在足月后再看。");
} else {
  if (pos.length !== 1 || !/^\d+(\.\d+)?$/.test(pos[0])) die("请给一个月龄数字，例如 node milestones.mjs 20；或者用 --birth 和 --date");
  months = Number(pos[0]);
  if (months > 84) die("CDC 这套清单到 5 岁为止。5 岁以上的孩子请参考技能里的分龄要点，用学校或医院的标准筛查工具。");
}

// 选已经过了的最近一档清单。
const index = Math.max(0, AGES.findLastIndex((a) => a.months <= months));
const sheet = AGES[index];
const next = AGES[index + 1] ?? null;
const below = months < sheet.months;

// 把清单摊平成带编号的条目，编号和打印出来的一致。
const items = [];
for (const [key, title] of SECTIONS) for (const [zh, en] of sheet[key]) items.push({ n: items.length + 1, key, title, zh, en });
const parseNums = (v, what) =>
  String(v)
    .split(/[，,\s]+/)
    .filter(Boolean)
    .map((s) => {
      const n = Number(s);
      if (!Number.isInteger(n) || n < 1 || n > items.length) die(`${what} 里的编号“${s}”不在 1 到 ${items.length} 之间`);
      return n;
    });
const missing = flags.missing === undefined || flags.missing === true ? [] : parseNums(flags.missing, "--missing");
const lost = flags.lost === undefined || flags.lost === true ? [] : parseNums(flags.lost, "--lost");

if (flags.json === true) {
  console.log(JSON.stringify({ ...ABOUT, ageMonths: Number(months.toFixed(2)), checklistMonths: sheet.months, items, missing, lost, redFlagsPassed: RED_FLAGS }, null, 2));
  process.exit(0);
}

// ---------- 输出 ----------

const title = `${sheet.months % 12 === 0 ? sheet.months / 12 + " 岁" : sheet.months + " 个月"}（${sheet.months} 月龄）`;
const lines = [`## 里程碑核对：${title}清单`, ""];
lines.push(`孩子月龄：${months < 24 ? months.toFixed(1) + " 个月" : Math.floor(months / 12) + " 岁 " + Math.round(months % 12) + " 个月"}；用的是${below ? ` ${title}清单，孩子还没到这个月龄，可以先了解` : `孩子已经过了的最近一档清单：${title}`}。`);
lines.push(`依据：${ABOUT.source}（页面更新于 ${ABOUT.pageUpdated}）。清单上的事是“多数（75% 以上）孩子到这个月龄已经会做”的，用来提醒何时找医生，不是筛查或诊断工具。`, "");
if (flags.en === true) for (const [key, title2] of SECTIONS) {
  lines.push(`### ${title2}`);
  for (const it of items.filter((i) => i.key === key)) lines.push(`${it.n}. ${it.zh}（${it.en}）`);
  lines.push("");
} else for (const [key, title2] of SECTIONS) {
  lines.push(`### ${title2}`);
  for (const it of items.filter((i) => i.key === key)) lines.push(`${it.n}. ${it.zh}`);
  lines.push("");
}

if (flags.next === true && next) {
  const nTitle = `${next.months % 12 === 0 ? next.months / 12 + " 岁" : next.months + " 个月"}（${next.months} 月龄）`;
  lines.push(`### 接下来的一档：${nTitle}清单`);
  for (const [key, title2] of SECTIONS) lines.push(`- **${title2}**：${next[key].map((i) => i[0]).join("；")}。`);
  lines.push("");
}

// 按孩子已经到的月龄，列出需要留意的信号。
const passed = RED_FLAGS.filter((r) => {
  const m = /^(\d+) 月龄/.exec(r);
  return !m || +m[1] <= months;
});
if (passed.length) {
  lines.push("### 到这个月龄为止要留意的信号");
  for (const r of passed) lines.push(`- ${r}`);
  lines.push("");
}

lines.push("### 怎么读这份清单");
if (lost.length) {
  lines.push("**曾经会、现在不会了**：");
  for (const n of lost) lines.push(`- 第 ${n} 项（${items[n - 1].title}）：${items[n - 1].zh}`);
  lines.push("", "任何年龄出现技能丢失都要尽快让医生评估，不要等。");
} else if (missing.length) {
  lines.push("**还没出现的项目**：");
  for (const n of missing) lines.push(`- 第 ${n} 项（${items[n - 1].title}）：${items[n - 1].zh}`);
  lines.push("", "没全部通过不等于孩子有问题，但这些都是多数孩子到这个月龄已经会做的事。CDC 的建议是不要等：把你的观察告诉医生，请医生做一次正式的发育筛查；医生也担心的话，请其转诊专科，并联系当地的早期干预或康复服务。");
} else {
  lines.push("逐条对照：已经会的跳过，把还不会的编号记下来，再用 --missing 传进来得到结论。孩子的情况只有天天带他的人最清楚，有担心就可以找医生，不用等到“过了某个百分比”。");
}
lines.push("", "来源：" + ABOUT.url + `（各月龄清单页，取用日期 ${ABOUT.retrieved}）。`);

console.log(lines.join("\n"));
