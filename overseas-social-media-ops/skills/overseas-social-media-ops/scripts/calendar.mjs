// 内容日历：把排期 JSON 生成 Markdown 日历和 Excel 日历，并检查日期、时间冲突和每周频率。
// 用法：node calendar.mjs <calendar.json> [--dir 输出目录] [--tz Asia/Shanghai]
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fail, flags, loadJson, table, today, writeText } from "./lib/cli.mjs";
import { Workbook, colName, makeStyles } from "./lib/xlsx.mjs";

const USAGE = "用法：node calendar.mjs <calendar.json> [--dir 输出目录] [--md 路径] [--xlsx 路径] [--tz 运营团队所在时区]";

const PLATFORMS = {
  youtube: "YouTube",
  tiktok: "TikTok",
  instagram: "Instagram",
  facebook: "Facebook",
  threads: "Threads",
  x: "X",
  linkedin: "LinkedIn",
  pinterest: "Pinterest",
  snapchat: "Snapchat",
  reddit: "Reddit",
  twitch: "Twitch",
  substack: "Substack",
  newsletter: "邮件通讯",
  podcast: "播客",
  blog: "博客",
  discord: "Discord",
  whatsapp: "WhatsApp",
  telegram: "Telegram",
};
const FORMATS = { short: "短视频", long: "长视频", carousel: "图文", image: "图片", text: "文字", live: "直播", story: "故事" };
const STATUS = { idea: "选题", outline: "大纲", script: "脚本", filmed: "已拍摄", edited: "已剪辑", scheduled: "已排期", published: "已发布", repurposed: "已二次分发" };

const DAY_MS = 86400000;
const DAY_LABEL = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"];
const DAY_NAMES = {};
"一二三四五六日".split("").forEach((ch, i) => [ch, `周${ch}`, `星期${ch}`, `礼拜${ch}`, String(i + 1)].forEach((name) => (DAY_NAMES[name] = i + 1)));
["mon", "tue", "wed", "thu", "fri", "sat", "sun"].forEach((name, i) => [name, `${name}day`].forEach((n) => (DAY_NAMES[n] = i + 1)));

const parseDay = (value) => {
  const m = String(value ?? "").trim().match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  return m ? Date.UTC(+m[1], +m[2] - 1, +m[3]) : NaN;
};
const isoDay = (ms) => new Date(ms).toISOString().slice(0, 10);
const weekday = (ms) => ((new Date(ms).getUTCDay() + 6) % 7) + 1;
const pad = (n) => String(n).padStart(2, "0");
const shortDay = (ms) => isoDay(ms).slice(5);

function wallClock(ms, zone) {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date(ms));
  const get = (type) => Number(parts.find((p) => p.type === type).value);
  return { y: get("year"), m: get("month"), d: get("day"), h: get("hour"), min: get("minute") };
}
/** 某时区里 date（UTC 零点的 Date 值）当天 time 这个 wall-clock 对应的 UTC 时刻 */
function instantOf(dayMs, time, zone) {
  const [y, m, d] = isoDay(dayMs).split("-").map(Number);
  const [hh, mm] = (time || "00:00").split(":").map(Number);
  const wanted = Date.UTC(y, m - 1, d, hh, mm);
  let utc = wanted;
  for (let i = 0; i < 3; i += 1) {
    const asWall = wallClock(utc, zone);
    const diff = wanted - Date.UTC(asWall.y, asWall.m - 1, asWall.d, asWall.h, asWall.min);
    if (!diff) break;
    utc += diff;
  }
  return utc;
}
const validZone = (zone) => {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: zone }).format(new Date(0));
    return true;
  } catch {
    return false;
  }
};
/** 时区相对 UTC 的小时偏移，按某一天的当地正午算 */
const offsetHours = (dayMs, zone) => (dayMs + 12 * 3600000 - instantOf(dayMs, "12:00", zone)) / 3600000;

const normalizeFormat = (raw) => {
  const s = String(raw ?? "").trim().toLowerCase();
  if (/^(shorts?|reels?|短视频)$/.test(s)) return "short";
  if (/^(long|long-form|长视频)$/.test(s)) return "long";
  if (/^(carousel|album|图文|图集|轮播)$/.test(s)) return "carousel";
  if (/^(image|photo|图片)$/.test(s)) return "image";
  if (/^(text|文字)$/.test(s)) return "text";
  if (/^(live|直播)$/.test(s)) return "live";
  if (/^(stor(y|ies)|故事)$/.test(s)) return "story";
  return s;
};

const args = flags(process.argv.slice(2), { usage: USAGE, value: ["dir", "md", "xlsx", "tz"] });
if (args.help) {
  console.log(USAGE);
  process.exit(0);
}
const [file] = args.positionals;
if (!file) fail(["缺少日历 JSON 文件。", USAGE]);
const spec = loadJson(file);

// ---------- 校验 ----------
const errors = [];
const warnings = [];
const startMs = parseDay(spec.start);
if (!Number.isFinite(startMs)) errors.push("start 要写成 YYYY-MM-DD，它是第 1 周的第一天");
const weeks = spec.weeks === undefined ? 4 : Number(spec.weeks);
if (!(Number.isInteger(weeks) && weeks >= 1 && weeks <= 26)) errors.push("weeks 应该是 1 到 26 的整数");
const timezone = String(spec.timezone || "UTC").trim();
if (!validZone(timezone)) errors.push(`timezone「${timezone}」不是有效的时区名，例如 America/New_York、Europe/London、Asia/Tokyo`);
const operatorTz = args.value.tz || spec.operatorTimezone || "";
if (operatorTz && !validZone(operatorTz)) errors.push(`运营团队时区「${operatorTz}」不是有效的时区名，例如 Asia/Shanghai`);

// 每周频率：键是平台，或「平台:形式」
const cadence = new Map();
for (const [key, value] of Object.entries(spec.cadence ?? {})) {
  const [platform, format] = key.toLowerCase().split(":");
  const planned = Number(value);
  if (!Number.isInteger(planned) || planned < 0) errors.push(`cadence 里的「${key}」应该是每周条数（不小于 0 的整数）`);
  else cadence.set(key, { platform, format: format ? normalizeFormat(format) : "", planned });
}
for (const key of cadence.keys()) {
  if (!key.includes(":") && [...cadence.keys()].some((k) => k.startsWith(`${key}:`)))
    errors.push(`cadence 里「${key}」既按整个平台又按形式给了频率，只能选一种写法`);
}

const haveStart = Number.isFinite(startMs);
const items = [];
const seen = new Map();
(spec.items ?? []).forEach((raw, index) => {
  const where = `第 ${index + 1} 条`;
  const item = {
    platform: String(raw.platform ?? "").trim().toLowerCase(),
    format: normalizeFormat(raw.format),
    pillar: String(raw.pillar ?? "").trim(),
    title: String(raw.title ?? "").trim(),
    hook: String(raw.hook ?? "").trim(),
    status: String(raw.status ?? "idea").trim().toLowerCase(),
    owner: String(raw.owner ?? "").trim(),
    notes: String(raw.notes ?? "").trim(),
    time: String(raw.time ?? "").trim(),
    date: "",
    week: 0,
    day: 0,
  };
  if (!item.title) errors.push(`${where}缺 title`);
  if (!item.platform) errors.push(`${where}缺 platform`);
  else if (!(item.platform in PLATFORMS)) warnings.push(`${where}的平台「${item.platform}」不在常用列表里，照原样保留`);
  if (!item.format) errors.push(`${where}缺 format（short / long / carousel / image / text / live / story）`);
  else if (!(item.format in FORMATS)) warnings.push(`${where}的形式「${item.format}」不在常用列表里，照原样保留`);
  if (item.time && !/^([01]\d|2[0-3]):[0-5]\d$/.test(item.time)) errors.push(`${where}的 time「${item.time}」要写成 24 小时制的 HH:MM`);
  if (!(item.status in STATUS)) warnings.push(`${where}的状态「${item.status}」不在常用列表里，照原样保留`);

  let ms = raw.date === undefined ? NaN : parseDay(raw.date);
  if (raw.date !== undefined && !Number.isFinite(ms)) errors.push(`${where}的 date「${raw.date}」要写成 YYYY-MM-DD`);
  const hasWeekDay = raw.week !== undefined || raw.day !== undefined;
  if (hasWeekDay) {
    const week = Number(raw.week);
    const day = DAY_NAMES[String(raw.day ?? "").trim().toLowerCase()];
    if (!(week >= 1 && week <= weeks)) errors.push(`${where}的 week「${raw.week}」超出 1 到 ${weeks}`);
    if (!day) errors.push(`${where}的 day「${raw.day}」认不出来，用 Mon 到 Sun 或 周一 到 周日`);
    if (haveStart && week >= 1 && week <= weeks && day) {
      const resolved = startMs + (week - 1) * 7 * DAY_MS + ((day - weekday(startMs) + 7) % 7) * DAY_MS;
      if (Number.isFinite(ms) && ms !== resolved) errors.push(`${where}的 date 和 week、day 对不上`);
      ms = resolved;
    }
  } else if (raw.date === undefined) errors.push(`${where}没有日期：写 date，或者写 week 加 day`);
  if (!Number.isFinite(ms)) return;
  const week = Math.floor((ms - startMs) / (7 * DAY_MS)) + 1;
  if (week < 1 || week > weeks) {
    errors.push(`${where}（${isoDay(ms)}）落在排期范围之外`);
    return;
  }
  Object.assign(item, { date: isoDay(ms), week, day: weekday(ms) });
  const slot = `${item.date}|${item.time}|${item.platform}`;
  if (seen.has(slot)) errors.push(`${where}和第 ${seen.get(slot)} 条都在 ${item.date} ${item.time || "（没写时间）"} 发 ${PLATFORMS[item.platform] ?? item.platform}，时间冲突`);
  else seen.set(slot, index + 1);
  items.push(item);
});
if (errors.length) fail(errors, "日历有问题，改好后重跑：");

// ---------- 频率与产能 ----------
const cadenceMatrix = [];
for (const [key, rule] of cadence) {
  const perWeek = [];
  for (let w = 1; w <= weeks; w += 1) {
    perWeek.push(items.filter((it) => it.week === w && it.platform === rule.platform && (!rule.format || it.format === rule.format)).length);
  }
  cadenceMatrix.push({ key, ...rule, perWeek });
}
const perDay = new Map();
for (const item of items) perDay.set(item.date, (perDay.get(item.date) ?? 0) + 1);
const busyDays = [...perDay].filter(([, count]) => count > 4).sort(([a], [b]) => (a < b ? -1 : 1));
if (busyDays.length) warnings.push(`${busyDays.length} 天排了 5 条以上（${busyDays.slice(0, 3).map(([d, c]) => `${d} ${c} 条`).join("、")}${busyDays.length > 3 ? " 等" : ""}），确认产能跟得上`);

// ---------- 整理 ----------
const endMs = startMs + weeks * 7 * DAY_MS - DAY_MS;
const byTime = (a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : (a.time || "99:99") < (b.time || "99:99") ? -1 : 1);
const itemsSorted = [...items].sort(byTime);
const platformName = (code) => PLATFORMS[code] ?? code;
const formatName = (code) => FORMATS[code] ?? code;
const statusName = (code) => STATUS[code] ?? code;
const operatorTime = (item) => {
  if (!operatorTz || !item.time) return "";
  const wall = wallClock(instantOf(parseDay(item.date), item.time, timezone), operatorTz);
  return `${pad(wall.m)}-${pad(wall.d)} ${pad(wall.h)}:${pad(wall.min)}`;
};
const timeCell = (item) => (item.time ? `${item.time}${operatorTime(item) ? `（${operatorTime(item)}）` : ""}` : "待定");

// ---------- Markdown ----------
const lines = [];
lines.push(`# ${String(spec.title || "内容日历").trim()}`, "");
lines.push(`- 周期：${isoDay(startMs)} 至 ${isoDay(endMs)}，共 ${weeks} 周，${items.length} 条内容`);
lines.push(`- 时间均为 ${timezone} 当地时间${operatorTz ? `，括号里是 ${operatorTz} 的时间` : ""}`);
if (operatorTz) {
  const signed = (hours) => `${hours >= 0 ? "+" : "−"} ${Math.abs(Number.isInteger(hours) ? hours : hours.toFixed(1))}`;
  const first = offsetHours(startMs, operatorTz) - offsetHours(startMs, timezone);
  const last = offsetHours(endMs, operatorTz) - offsetHours(endMs, timezone);
  lines.push(`- 换算：${operatorTz} 的时间 = 当地时间 ${signed(first)} 小时${first !== last ? `（期间因夏令时变为 ${signed(last)} 小时）` : ""}`);
}
lines.push(`- 生成日期：${today()}`, "");
for (let w = 1; w <= weeks; w += 1) {
  const weekStart = startMs + (w - 1) * 7 * DAY_MS;
  lines.push(`## 第 ${w} 周（${shortDay(weekStart)} 至 ${shortDay(weekStart + 6 * DAY_MS)}）`, "");
  const weekItems = itemsSorted.filter((item) => item.week === w);
  if (!weekItems.length) lines.push("这一周还没有排内容。", "");
  else
    lines.push(
      table(
        ["日期", "星期", "时间", "平台", "形式", "支柱", "标题", "钩子", "状态", "负责人"],
        weekItems.map((item) => [
          shortDay(parseDay(item.date)),
          DAY_LABEL[item.day - 1],
          timeCell(item),
          platformName(item.platform),
          formatName(item.format),
          item.pillar || "—",
          item.title,
          item.hook || "—",
          statusName(item.status),
          item.owner || "—",
        ]),
      ),
      "",
    );
}
lines.push("## 频率检查", "");
if (!cadenceMatrix.length) lines.push("日历里没有写 cadence，这次没有检查每周频率。", "");
else {
  const cell = (scheduled, planned) => (scheduled === planned ? String(scheduled) : `**${scheduled}**（${scheduled > planned ? "多" : "少"} ${Math.abs(scheduled - planned)}）`);
  lines.push(
    table(
      ["平台", "形式", "每周计划", ...Array.from({ length: weeks }, (_, i) => `第 ${i + 1} 周`)],
      cadenceMatrix.map((rule) => [platformName(rule.platform), rule.format ? formatName(rule.format) : "全部", rule.planned, ...rule.perWeek.map((n) => cell(n, rule.planned))]),
    ),
    "",
  );
  const gaps = cadenceMatrix.flatMap((rule) =>
    rule.perWeek.map((n, i) => (n === rule.planned ? "" : `第 ${i + 1} 周 ${platformName(rule.platform)}${rule.format ? ` ${formatName(rule.format)}` : ""}：计划 ${rule.planned} 条，排了 ${n} 条`)).filter(Boolean),
  );
  if (gaps.length) lines.push("和计划不一致的地方：", "", ...gaps.map((g) => `- ${g}`), "");
}
if (warnings.length) lines.push("## 提示", "", ...warnings.map((w) => `- ${w}`), "");

// ---------- 写文件 ----------
const inputBase = resolve(file).replace(/\.[^.\\/:]+$/, "");
const mdPath = args.value.md || (args.value.dir ? resolve(args.value.dir, "calendar.md") : `${inputBase}.md`);
const xlsxPath = args.value.xlsx || (args.value.dir ? resolve(args.value.dir, "calendar.xlsx") : `${inputBase}.xlsx`);
writeText(mdPath, `${lines.join("\n")}\n`);

const wb = new Workbook({ title: String(spec.title || "内容日历").trim(), creator: "overseas-social-media-ops" });
const st = makeStyles(wb);
st.mismatch = wb.style({ fmt: "#,##0", border: true, fill: "FBE3E1", color: "A12B22", align: "right", valign: "center" });
const head = (names) => names.map((h) => ({ v: h, s: st.head }));
const cell = (v, style = st.text) => (v === "" || v === undefined || v === null ? "" : { v: String(v), s: style });
const number = (v, style = st.num0) => (Number.isFinite(v) ? { v, s: style } : "");
const HEAD = ["周次", "日期", "星期", "时间", "平台", "形式", "内容支柱", "标题", "钩子", "状态", "负责人", "备注"];
wb.addSheet("日历", {
  cols: [6, 12, 7, operatorTz ? 18 : 9, 12, 9, 14, 48, 40, 11, 12, 28].map((width) => ({ width })),
  freeze: { rows: 1, cols: 3 },
  autofilter: `A1:${colName(HEAD.length - 1)}${itemsSorted.length + 1}`,
  rows: [
    head(HEAD),
    ...itemsSorted.map((item) => [
      number(item.week),
      cell(item.date, st.center),
      cell(DAY_LABEL[item.day - 1], st.center),
      cell(timeCell(item), st.center),
      cell(platformName(item.platform), st.center),
      cell(formatName(item.format), st.center),
      cell(item.pillar, st.center),
      cell(item.title),
      cell(item.hook),
      cell(statusName(item.status), st.center),
      cell(item.owner, st.center),
      cell(item.notes),
    ]),
  ],
});
wb.addSheet("周排期", {
  cols: [16, 10, 10, ...Array.from({ length: weeks }, () => 9)].map((width) => ({ width })),
  freeze: { rows: 1, cols: 2 },
  rows: [
    head(["平台", "形式", "每周计划", ...Array.from({ length: weeks }, (_, i) => `第 ${i + 1} 周`)]),
    ...(cadenceMatrix.length
      ? cadenceMatrix.map((rule) => [
          cell(platformName(rule.platform)),
          cell(rule.format ? formatName(rule.format) : "全部", st.center),
          number(rule.planned),
          ...rule.perWeek.map((n) => number(n, n === rule.planned ? st.num0 : st.mismatch)),
        ])
      : [["日历里没有写 cadence，这次没有检查每周频率。"]]),
  ],
});
mkdirSync(dirname(xlsxPath), { recursive: true });
writeFileSync(xlsxPath, wb.toBuffer());

const byPlatform = new Map();
for (const item of items) byPlatform.set(item.platform, (byPlatform.get(item.platform) ?? 0) + 1);
console.log(`日历生成：${isoDay(startMs)} 至 ${isoDay(endMs)}，共 ${weeks} 周 ${items.length} 条`);
console.log([...byPlatform].map(([code, n]) => `${platformName(code)} ${n} 条`).join("；"));
for (const w of warnings) console.log(`提示：${w}`);
console.log(`已写入：${mdPath}、${xlsxPath}`);
