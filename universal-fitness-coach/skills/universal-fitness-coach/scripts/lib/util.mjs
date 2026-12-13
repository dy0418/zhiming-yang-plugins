// 日期、数值、表格和文件读写的公共工具。所有函数都不联网。
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

const DAY = 86400000;

/** 面向使用者的报错：入口脚本会把它原样打印成一行中文。 */
export class Fail extends Error {}

export function fail(message) {
  throw new Fail(message);
}

export const startOfDay = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate());

/** 今天。环境变量 FITNESS_TODAY 可以把「今天」指定成别的日期（YYYY-MM-DD），供测试和演示用。 */
export const today = () => {
  const forced = process.env.FITNESS_TODAY;
  return forced ? parseDate(forced, "环境变量 FITNESS_TODAY") : startOfDay(new Date());
};

export function addDays(date, count) {
  const d = startOfDay(date);
  d.setDate(d.getDate() + count);
  return d;
}

export const dayDiff = (from, to) => Math.round((startOfDay(to) - startOfDay(from)) / DAY);

export const fmtDate = (d) =>
  [d.getFullYear(), String(d.getMonth() + 1).padStart(2, "0"), String(d.getDate()).padStart(2, "0")].join("-");

/** 解析 YYYY-MM-DD（本地时区）。格式不对或日期不存在时抛出中文说明。 */
export function parseDate(text, label = "日期") {
  const raw = String(text ?? "").trim();
  const m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(raw);
  if (!m) fail(`${label}应写成 YYYY-MM-DD，收到的是「${raw}」`);
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  if (d.getMonth() !== Number(m[2]) - 1 || d.getDate() !== Number(m[3])) fail(`${label}不是真实存在的日期：${raw}`);
  return d;
}

/** 周几：周一记 1，周日记 7。 */
export const weekdayIndex = (date) => ((date.getDay() + 6) % 7) + 1;

const WEEKDAY_NAMES = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"];
export const weekdayName = (date) => WEEKDAY_NAMES[weekdayIndex(date) - 1];

/** ISO 周：从周一开始，含当年第一个周四的那一周是第 1 周。 */
export function isoWeek(date) {
  const monday = addDays(date, -((date.getDay() + 6) % 7));
  const thursday = addDays(monday, 3);
  const year = thursday.getFullYear();
  const jan4 = new Date(year, 0, 4);
  const week1Monday = addDays(jan4, -((jan4.getDay() + 6) % 7));
  const week = 1 + Math.round(dayDiff(week1Monday, thursday) / 7);
  return {
    year,
    week,
    label: `${year}-W${String(week).padStart(2, "0")}`,
    monday,
    sunday: addDays(monday, 6),
  };
}

/** 把 2026-W50 这样的周标签换算成那一周的起止日期。 */
export function weekFromLabel(label) {
  const m = /^(\d{4})-W(\d{1,2})$/i.exec(String(label ?? "").trim());
  if (!m) fail(`周应写成 YYYY-Www（例如 2026-W50），收到的是「${label}」`);
  const jan4 = new Date(Number(m[1]), 0, 4);
  const monday = addDays(addDays(jan4, -((jan4.getDay() + 6) % 7)), (Number(m[2]) - 1) * 7);
  const info = isoWeek(monday);
  if (info.year !== Number(m[1]) || info.week !== Number(m[2])) fail(`「${label}」不是一个有效的周`);
  return info;
}

/** 以 endDay 所在的那一周为最后一周，往前取 count 周，旧在前。 */
export function weeksEnding(endDay, count) {
  const out = [];
  const anchor = isoWeek(endDay).monday;
  for (let i = count - 1; i >= 0; i--) out.push(isoWeek(addDays(anchor, -7 * i)));
  return out;
}

export function num(value, label, { min = -Infinity, max = Infinity, optional = false, integer = false } = {}) {
  if (value === undefined || value === null || String(value).trim() === "") {
    if (optional) return null;
    fail(`缺少${label}`);
  }
  const n = typeof value === "number" ? value : Number(String(value).trim());
  if (!Number.isFinite(n)) fail(`${label}应是数字，收到的是「${value}」`);
  if (integer && !Number.isInteger(n)) fail(`${label}应是整数，收到的是 ${n}`);
  if (n < min || n > max) fail(`${label}应在 ${min} 到 ${max} 之间，收到的是 ${n}`);
  return n;
}

export const round = (n, digits = 0) => (Number.isFinite(n) ? Number(n.toFixed(digits)) : n);
export const fmt = (n, digits = 0) => (Number.isFinite(n) ? n.toFixed(digits) : "—");

/** 逗号分隔的选项值转成数组，去掉空项。 */
export function csv(value) {
  if (value === undefined || value === null) return undefined;
  return String(value)
    .split(/[,，、;；]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

const cell = (value) => String(value ?? "").replace(/\|/g, "/").replace(/\r?\n/g, " ").trim() || "—";

/** 生成 Markdown 表格。单元格里的竖线会被替换掉，保证列数不变。 */
export function mdTable(headers, rows) {
  const divider = headers.map(() => "---");
  return [headers, divider, ...rows].map((cells) => "| " + cells.map(cell).join(" | ") + " |").join("\n");
}

export function readJsonFile(path, label = "文件") {
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    fail(`${label}不是合法的 JSON（${path}）：${error.message}`);
  }
}

/** 读 JSON Lines。返回 [{ line: 物理行号, data }]，跳过空行。 */
export function readJsonlFile(path) {
  if (!existsSync(path)) return [];
  const out = [];
  readFileSync(path, "utf8")
    .split(/\r?\n/)
    .forEach((text, i) => {
      if (!text.trim()) return;
      try {
        out.push({ line: i, data: JSON.parse(text) });
      } catch (error) {
        fail(`${path} 第 ${i + 1} 行不是合法的 JSON：${error.message}`);
      }
    });
  return out;
}

/** 读命令行给出的 JSON 文件；只接受 JSON 对象或由对象组成的数组。 */
export function readInputJson(path, label = "输入文件") {
  if (!path) fail(`缺少${label}的路径`);
  const data = readJsonFile(path, label);
  if (data === null) fail(`${label}不存在：${path}`);
  const list = Array.isArray(data) ? data : [data];
  if (list.some((item) => !item || typeof item !== "object" || Array.isArray(item))) {
    fail(`${label}应是一个 JSON 对象，或由 JSON 对象组成的数组：${path}`);
  }
  return list;
}

/** 先写临时文件再改名，避免写一半留下坏文件。 */
export function writeTextAtomic(path, text) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.tmp-${process.pid}`;
  writeFileSync(tmp, text, "utf8");
  renameSync(tmp, path);
}

/** 写文本文件，返回是否覆盖了已有文件。 */
export function writeTextFile(path, text) {
  const existed = existsSync(path);
  writeTextAtomic(path, text);
  return existed;
}
