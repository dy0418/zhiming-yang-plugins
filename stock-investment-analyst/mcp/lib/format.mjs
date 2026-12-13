// 数值与日期的整理：外部数据先过 num()，拿不到的统一成 null，不让 NaN 或 NaN 字符串混进结果。
export function num(value) {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  const text = String(value).replace(/,/g, "").trim();
  if (!text || text === "-" || text === "--") return null;
  const parsed = Number(text);
  return Number.isFinite(parsed) ? parsed : null;
}

export function round(value, digits = 2) {
  const n = num(value);
  return n === null ? null : Number(n.toFixed(digits));
}

/** 价格按分位四舍五入，用于涨跌停价这类交易所规则要求的取整。 */
export const roundPrice = (value) => Math.round(value * 100 + 1e-6) / 100;

/** 同比增速（%）。基期不大于 0 时增速没有意义，返回 null。 */
export function growth(current, base) {
  const a = num(current);
  const b = num(base);
  if (a === null || b === null || b <= 0) return null;
  return round(((a - b) / b) * 100);
}

/** 金额折成亿，返回带单位的数。 */
export function yi(value, digits = 2) {
  const n = num(value);
  return n === null ? null : round(n / 1e8, digits);
}

export function mean(values) {
  const list = values.filter((v) => num(v) !== null).map(Number);
  return list.length ? list.reduce((a, b) => a + b, 0) / list.length : null;
}

export function median(values) {
  const list = values.filter((v) => num(v) !== null).map(Number).sort((a, b) => a - b);
  if (!list.length) return null;
  const mid = Math.floor(list.length / 2);
  return list.length % 2 ? list[mid] : (list[mid - 1] + list[mid]) / 2;
}

/** 样本标准差。 */
export function stdev(values) {
  const list = values.filter((v) => num(v) !== null).map(Number);
  if (list.length < 2) return null;
  const avg = list.reduce((a, b) => a + b, 0) / list.length;
  return Math.sqrt(list.reduce((sum, v) => sum + (v - avg) ** 2, 0) / (list.length - 1));
}

export const clamp = (value, low, high) => Math.min(high, Math.max(low, value));

/** 百分位排名：序列里有多少比例的值低于 current（0 到 100）。 */
export function percentileRank(values, current) {
  const list = values.filter((v) => num(v) !== null).map(Number);
  const target = num(current);
  if (!list.length || target === null) return null;
  return round((list.filter((v) => v < target).length / list.length) * 100, 1);
}

export const DAY_MS = 86_400_000;
const dateOnly = (date) => (/^\d{4}-\d{2}-\d{2}/.exec(String(date)) ?? [""])[0];
const utc = (dateStr) => Date.parse(`${dateOnly(dateStr)}T00:00:00Z`);

export function addDays(dateStr, days) {
  return new Date(utc(dateStr) + days * DAY_MS).toISOString().slice(0, 10);
}

export function daysBetween(from, to) {
  const a = utc(from);
  const b = utc(to);
  return Number.isFinite(a) && Number.isFinite(b) ? Math.round((b - a) / DAY_MS) : null;
}

/** 年化收益（%），按日历天数折算。 */
export function annualized(startValue, endValue, days) {
  const a = num(startValue);
  const b = num(endValue);
  if (a === null || b === null || a <= 0 || b <= 0 || !(days > 0)) return null;
  return round(((b / a) ** (365.25 / days) - 1) * 100);
}

/** Unix 秒换成交易所当地时间的日期时间。 */
export function localTime(unixSeconds, timeZone) {
  if (!Number.isFinite(unixSeconds)) return null;
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(unixSeconds * 1000));
  const get = (type) => parts.find((part) => part.type === type)?.value;
  return `${get("year")}-${get("month")}-${get("day")} ${get("hour")}:${get("minute")}`;
}

export const todayUtc = () => new Date().toISOString().slice(0, 10);
