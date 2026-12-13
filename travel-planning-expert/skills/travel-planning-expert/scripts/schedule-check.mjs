#!/usr/bin/env node
/**
 * 行程落位检查：读 schedule.json，按同行人的节奏参数检查每一天的时长、转场、强度和费用。
 *
 * 用法：node schedule-check.mjs <schedule.json> [--with kids,elderly] [--daily-budget <人均日预算>] [--allow-overlap] [--json]
 * 依赖：无（Node.js 18 及以上）。
 */
import { readFileSync } from "node:fs";

// 同行人的节奏参数，与 references/companions.md 的参数表一致
const PROFILES = {
  default: { name: "成年人结伴", maxVisit: 9, earliest: "07:30", latest: "23:00", restMin: 0, maxIntensity: 5 },
  couple: { name: "情侣、蜜月", maxVisit: 9, earliest: "07:30", latest: "23:00", restMin: 0, maxIntensity: 4 },
  friends: { name: "朋友结伴", maxVisit: 9, earliest: "07:30", latest: "23:00", restMin: 0, maxIntensity: 5 },
  kids: { name: "带学龄儿童", maxVisit: 6, earliest: "08:30", latest: "21:00", restMin: 30, maxIntensity: 3 },
  teen: { name: "带青少年", maxVisit: 8, earliest: "08:00", latest: "22:30", restMin: 0, maxIntensity: 4 },
  toddler: { name: "带婴幼儿", maxVisit: 4, earliest: "08:30", latest: "20:30", restMin: 60, maxIntensity: 2 },
  elderly: { name: "带长辈", maxVisit: 6, earliest: "08:00", latest: "21:30", restMin: 45, maxIntensity: 3 },
  team: { name: "团队出行", maxVisit: 8, earliest: "08:00", latest: "22:30", restMin: 0, maxIntensity: 4 },
  mobility: { name: "行动不便者同行", maxVisit: 5, earliest: "08:30", latest: "21:00", restMin: 45, maxIntensity: 2 },
};
const KINDS = { visit: "游览", show: "演出", meal: "用餐", move: "转场", rest: "休息", free: "自由活动", hotel: "住处" };
const VISIT = new Set(["visit", "show"]);
const REST = new Set(["rest", "free"]);
const COSTED = new Set(["visit", "show", "meal", "move"]);

const FLAGS = new Set(["allow-overlap", "json"]);
const problems = [];
const notes = [];

function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const eq = a.indexOf("=");
      if (eq > 0) out[a.slice(2, eq)] = a.slice(eq + 1);
      else if (FLAGS.has(a.slice(2))) out[a.slice(2)] = true;
      else out[a.slice(2)] = argv[++i] ?? "";
    } else out._.push(a);
  }
  return out;
}

const fail = (messages) => {
  console.error("检查失败：");
  console.error(messages.map((m) => `  - ${m}`).join("\n"));
  process.exit(1);
};

const minutes = (text) => {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(text).trim());
  return m ? Number(m[1]) * 60 + Number(m[2]) : NaN;
};
const clock = (value) => `${String(Math.floor((value % 1440) / 60)).padStart(2, "0")}:${String(value % 60).padStart(2, "0")}`;
const hours = (value) => (value < 60 ? `${value} 分钟` : `${(value / 60).toFixed(value % 60 ? 1 : 0)} 小时`);
const money = (value) => (value ? Math.round(value).toLocaleString("en-US") + " 元" : "—");

function combine(codes) {
  const picked = codes.filter((code) => PROFILES[code]);
  if (!picked.length) return { ...PROFILES.default, codes: [] };
  // 几类人同行时每个参数取最严的
  return {
    codes: picked,
    name: picked.map((code) => PROFILES[code].name).join("、"),
    maxVisit: Math.min(...picked.map((code) => PROFILES[code].maxVisit)),
    earliest: Math.max(...picked.map((code) => minutes(PROFILES[code].earliest))),
    latest: Math.min(...picked.map((code) => minutes(PROFILES[code].latest))),
    restMin: Math.max(...picked.map((code) => PROFILES[code].restMin)),
    maxIntensity: Math.min(...picked.map((code) => PROFILES[code].maxIntensity)),
  };
}

const args = parseArgs(process.argv.slice(2));
const file = args._[0];
if (!file) fail(["用法：node schedule-check.mjs <schedule.json> [--with kids,elderly] [--daily-budget 680]"]);

let schedule;
try {
  schedule = JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
} catch (error) {
  fail([`读取或解析 ${file} 失败：${error.message}`]);
}

const list = (value) => (Array.isArray(value) ? value : []);
const text = (value) => (typeof value === "string" ? value.trim() : "");
const days = list(schedule?.days);
if (!days.length) fail(["schedule.json 里没有 days"]);

const codes = String(args.with ?? "")
  .split(/[,，\s]+/)
  .map((code) => code.trim())
  .filter(Boolean);
const unknown = codes.filter((code) => !PROFILES[code]);
if (unknown.length) fail([`--with 里的「${unknown.join("、")}」不认识，取 ${Object.keys(PROFILES).join("、")} 之一`]);
const limit = combine(codes.length ? codes : list(schedule.with).map((code) => text(code)));

const travelers = Number(schedule.travelers);
if (!Number.isInteger(travelers) || travelers < 1) problems.push("travelers 要是不小于 1 的整数");
const dailyBudget = args["daily-budget"] != null ? Number(args["daily-budget"]) : Number(schedule.dailyBudget);
if (args["daily-budget"] != null && !(dailyBudget > 0)) problems.push("--daily-budget 要是正数字");
if (problems.length) fail(problems);

const stat = days.map((day, index) => {
  const label = text(day.label) || `D${index + 1}`;
  const where = `第 ${index + 1} 天（${label}${text(day.date) ? `，${text(day.date)}` : ""}）`;
  const out = { label, date: text(day.date), title: text(day.title), blocks: [], visit: 0, move: 0, rest: 0, cost: 0, unpriced: 0, intensity: Number(day.intensity) };
  if (day.intensity != null && !(Number.isInteger(out.intensity) && out.intensity >= 1 && out.intensity <= 5)) problems.push(`${where}的 intensity 要是 1 到 5 的整数`);
  if (day.date != null && !/^\d{4}-\d{2}-\d{2}$/.test(String(day.date).trim())) problems.push(`${where}的 date 要写成 YYYY-MM-DD`);
  for (const [i, block] of list(day.blocks).entries()) {
    const whereBlock = `${where}第 ${i + 1} 块「${text(block?.title) || "未命名"}」`;
    const kind = text(block?.kind);
    const start = minutes(block?.start);
    const end = minutes(block?.end);
    if (!KINDS[kind]) problems.push(`${whereBlock}的 kind「${kind}」不认识，取 ${Object.keys(KINDS).join("、")} 之一`);
    if (!Number.isFinite(start) || !Number.isFinite(end)) problems.push(`${whereBlock}的起止时间要写成 HH:MM`);
    if (Number.isFinite(start) && Number.isFinite(end) && start === end) problems.push(`${whereBlock}的结束时间不能等于开始时间`);
    const item = { kind, start, end: end < start && Number.isFinite(end) ? end + 1440 : end, title: text(block?.title) || "未命名", cost: Number(block?.cost) || 0, group: text(block?.scope) === "group", priced: block?.cost != null };
    if (block?.cost != null && !(item.cost >= 0)) problems.push(`${whereBlock}的 cost 要是非负数字`);
    out.blocks.push(item);
  }
  return out;
});
if (problems.length) fail(problems);

// 逐日统计
for (const day of stat) {
  for (const block of day.blocks) {
    const span = block.end - block.start;
    if (VISIT.has(block.kind)) day.visit += span;
    else if (block.kind === "move") day.move += span;
    else if (REST.has(block.kind)) day.rest += span;
    if (COSTED.has(block.kind) && !block.priced) day.unpriced += 1;
    day.cost += block.cost * (block.group ? 1 : travelers);
  }
  const first = day.blocks[0];
  const last = day.blocks[day.blocks.length - 1];
  day.span = first ? last.end - first.start : 0;
}

// 逐条提示
const say = (tag, message) => notes.push(`[${tag}] ${message}`);

for (const [index, day] of stat.entries()) {
  const where = `${day.label}${day.date ? `（${day.date}）` : ""}`;
  for (let i = 0; i < day.blocks.length; i += 1) {
    const block = day.blocks[i];
    if (i > 0) {
      const prev = day.blocks[i - 1];
      if (block.start < prev.start) say("时序", `${where}：时间块没有按开始时间排，「${prev.title}」在「${block.title}」之前才开始。`);
      else if (block.start < prev.end && !args["allow-overlap"]) say("时序", `${where}：「${prev.title}」（${clock(prev.start)}–${clock(prev.end)}）和「${block.title}」（${clock(block.start)}–${clock(block.end)}）重叠。是并行选项就加 --allow-overlap。`);
    }
    if (block.kind === "move" && block.end - block.start > 240) say("转场", `${where}：「${block.title}」单段转场 ${hours(block.end - block.start)}，中间拆出一次休息。`);
  }
  if (!day.blocks.length) continue;

  if (day.visit > (limit.maxVisit + 0.25) * 60) say("节奏", `${where}：游览 ${hours(day.visit)}，超过${limit.name}建议的 ${limit.maxVisit} 小时。`);
  const firstVisit = day.blocks.find((block) => VISIT.has(block.kind));
  if (firstVisit && firstVisit.start < limit.earliest) say("节奏", `${where}：${clock(firstVisit.start)} 就开始游览，${limit.name}建议 ${clock(limit.earliest)} 之后。`);
  else if (limit.codes.length && day.blocks[0].start < limit.earliest - 60) say("节奏", `${where}：${clock(day.blocks[0].start)} 就出门，${limit.name}通常 ${clock(limit.earliest)} 之后出发。早班车早班机可以保留，前一晚要早睡。`);
  const lastOut = [...day.blocks].reverse().find((block) => !REST.has(block.kind) && block.kind !== "hotel");
  if (lastOut && lastOut.end > limit.latest + 30) say("节奏", `${where}：「${lastOut.title}」到 ${clock(lastOut.end)} 才结束，${limit.name}建议 ${clock(limit.latest)} 前回到住处。`);
  if (limit.restMin && day.span >= 8 * 60 && day.visit > 2 * 60 && day.rest < limit.restMin)
    say("节奏", `${where}：一天跨 ${hours(day.span)}，休息只有${day.rest ? hours(day.rest) : "零"}；${limit.name}每天要留出至少 ${limit.restMin} 分钟的休息。`);

  const moving = day.visit + day.move;
  if (day.visit >= 2 * 60 && moving > 0 && day.move / moving > 0.4) say("转场", `${where}：转场 ${hours(day.move)}，占了转场加游览时间的 ${Math.round((day.move / moving) * 100)}%，这天大半在路上。要么换基地，要么砍掉一个点。`);
  if (day.move > 4 * 60) say("转场", `${where}：全天转场 ${hours(day.move)}，这天以赶路为主，只留得下一件轻事，不排需要准时的活动。`);
  const spots = day.blocks.filter((block) => VISIT.has(block.kind)).length;
  if (spots > (limit.codes.length ? 3 : 4)) say("节奏", `${where}：排了 ${spots} 个游览和体验，一天消化不了，留两三个，其余挪到别的日子。`);

  if (Number.isInteger(day.intensity) && day.intensity > limit.maxIntensity) say("强度", `${where}：强度 ${day.intensity}，超过${limit.name}的上限 ${limit.maxIntensity}。`);
  if (Number.isInteger(day.intensity) && day.intensity > 2 && (index === 0 || index === stat.length - 1) && day.move >= 2 * 60)
    say("强度", `${where}：这是抵达日或返程日，转场已有 ${hours(day.move)}，强度还标到 ${day.intensity}，当天只留一件轻事。`);

  const perPerson = day.cost / travelers;
  if (dailyBudget > 0 && perPerson > dailyBudget * 1.2) say("费用", `${where}：已列费用人均 ${money(perPerson)}，比日预算 ${money(dailyBudget)}高出 ${Math.round(((perPerson - dailyBudget) / dailyBudget) * 100)}%。`);
}

// 连续高强度：每一段连续三天以上强度在 4 以上的日子提示一次
const intense = stat.map((day) => (Number.isInteger(day.intensity) ? day.intensity : 0));
let runStart = -1;
intense.forEach((value, index) => {
  if (value >= 4) {
    if (runStart < 0) runStart = index;
  } else if (runStart >= 0) {
    if (index - runStart >= 3) say("强度", `${stat[runStart].label} 到 ${stat[index - 1].label} 连续 ${index - runStart} 天强度在 4 以上，中间要插一个强度不超过 2 的慢日。`);
    runStart = -1;
  }
});
if (runStart >= 0 && intense.length - runStart >= 3) say("强度", `${stat[runStart].label} 到 ${stat[stat.length - 1].label} 连续 ${intense.length - runStart} 天强度在 4 以上，中间要插一个强度不超过 2 的慢日。`);
if (stat.length >= 4 && intense.every(Boolean) && !intense.some((value) => value <= 2))
  say("强度", `${stat.length} 天里没有一个强度不超过 2 的慢日，行程会在后半段散掉。`);
const unpriced = stat.reduce((n, day) => n + day.unpriced, 0);
if (unpriced) say("费用", `有 ${unpriced} 个游览、用餐、转场的时间块没有写 cost，费用的合计偏低。`);

// 不落在某一天的费用（住宿、跨天的包车）
const fixedCost = list(schedule.costs).reduce((n, item) => n + (Number(item?.cost) || 0) * (item?.scope === "group" ? 1 : travelers), 0);
const totalCost = stat.reduce((n, day) => n + day.cost, 0) + fixedCost;

if (args.json) {
  console.log(
    JSON.stringify(
      {
        title: text(schedule.title),
        travelers,
        standard: limit.codes,
        dailyBudget: dailyBudget > 0 ? dailyBudget : null,
        days: stat.map((day) => ({
          label: day.label,
          date: day.date,
          start: day.blocks.length ? clock(day.blocks[0].start) : "",
          end: day.blocks.length ? clock(day.blocks[day.blocks.length - 1].end) : "",
          visitHours: Math.round((day.visit / 60) * 10) / 10,
          moveHours: Math.round((day.move / 60) * 10) / 10,
          restHours: Math.round((day.rest / 60) * 10) / 10,
          spots: day.blocks.filter((block) => VISIT.has(block.kind)).length,
          costGroup: Math.round(day.cost),
          intensity: Number.isInteger(day.intensity) ? day.intensity : null,
        })),
        totalCostGroup: Math.round(totalCost),
        notes,
      },
      null,
      2,
    ),
  );
} else {
  const out = [];
  out.push(`## 落位检查：${text(schedule.title) || file}`, "");
  out.push(`${stat.length} 天，${stat.reduce((n, day) => n + day.blocks.length, 0)} 个时间块；按「${limit.name}」的标准：游览不超过 ${limit.maxVisit} 小时，${clock(limit.earliest)} 后出门，${clock(limit.latest)} 前回来，强度不超过 ${limit.maxIntensity}${limit.restMin ? `，每天留 ${limit.restMin} 分钟休息` : ""}。`, "");
  out.push("| 天 | 日期 | 主题 | 时间跨度 | 游览 | 转场 | 休息 | 点 | 费用（全队） | 强度 |", "|---|---|---|---|---:|---:|---:|---:|---:|---:|");
  for (const day of stat) {
    const span = day.blocks.length ? `${clock(day.blocks[0].start)}–${clock(day.blocks[day.blocks.length - 1].end)}` : "—";
    out.push(
      `| ${day.label} | ${day.date || "—"} | ${day.title || "—"} | ${span} | ${(day.visit / 60).toFixed(1)}h | ${(day.move / 60).toFixed(1)}h | ${(day.rest / 60).toFixed(1)}h | ${day.blocks.filter((block) => VISIT.has(block.kind)).length} | ${money(day.cost)} | ${Number.isInteger(day.intensity) ? day.intensity : "—"} |`,
    );
  }
  out.push(`| 合计 | | | | ${(stat.reduce((n, day) => n + day.visit, 0) / 60).toFixed(1)}h | ${(stat.reduce((n, day) => n + day.move, 0) / 60).toFixed(1)}h | ${(stat.reduce((n, day) => n + day.rest, 0) / 60).toFixed(1)}h | | ${money(totalCost)} | |`, "");
  if (dailyBudget > 0) out.push(`人均日落地预算按 ${money(dailyBudget)}对照；已列费用全队合计 ${money(totalCost)}，人均 ${money(totalCost / travelers)}，占全程日预算的 ${Math.round((totalCost / travelers / (dailyBudget * stat.length)) * 100)}%。`, "");
  out.push(notes.length ? `提示（${notes.length} 条）：` : "提示：没有发现问题。");
  for (const note of notes) out.push(`- ${note}`);
  out.push("");
  out.push("提示是按经验参数给的，不是硬性规定；每一条都处理，改行程，或者在行程单里写明不采纳的理由。");
  console.log(out.join("\n"));
}
