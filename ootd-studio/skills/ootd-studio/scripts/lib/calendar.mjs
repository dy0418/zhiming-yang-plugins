// Dates, seasons and the festival / solar-term hooks used by the topic picker.
// All date arithmetic is done at UTC noon so a local timezone can never shift a day.
import { CALENDAR } from "./assets.mjs";
import { InputError } from "./store.mjs";

export { InputError };
export const DAY = 86400000;
const ISO = /^(\d{4})-(\d{2})-(\d{2})$/;

export function parseDate(text) {
  const m = ISO.exec(String(text ?? "").trim());
  if (!m) throw new InputError(`日期格式应为 YYYY-MM-DD，收到「${text}」`);
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12));
  if (d.toISOString().slice(0, 10) !== m[0]) throw new InputError(`不是有效的日期：${text}`);
  return d;
}

export const today = () => {
  const now = new Date();
  return new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate(), 12));
};

export const iso = (date) => date.toISOString().slice(0, 10);
export const addDays = (date, n) => new Date(date.getTime() + n * DAY);
export const daysBetween = (from, to) => Math.round((to - from) / DAY);

export function seasonOf(date) {
  const month = date.getUTCMonth() + 1;
  if (month === 12 || month <= 2) return "winter";
  if (month <= 5) return "spring";
  if (month <= 8) return "summer";
  return "autumn";
}

const fromMonthDay = (year, monthDay) => new Date(Date.UTC(year, Number(monthDay.slice(0, 2)) - 1, Number(monthDay.slice(3)), 12));

function nthWeekday(year, [month, weekday, n]) {
  const d = new Date(Date.UTC(year, Number(month) - 1, 1, 12));
  while (d.getUTCDay() !== weekday) d.setUTCDate(d.getUTCDate() + 1);
  d.setUTCDate(d.getUTCDate() + 7 * (n - 1));
  return d;
}

// Every festival and solar-term hook that falls in the given Gregorian year.
// Lunar festivals of a year can come from two lunar years (January's 腊八 belongs
// to the previous one), so both lunar years are consulted.
export function eventsInYear(year) {
  const out = [];
  const push = (def, date, kind) => {
    if (date.getUTCFullYear() === year) out.push({ ...def, kind, date: iso(date) });
  };
  for (const def of CALENDAR.festivals) {
    if (def.date.fixed) push(def, fromMonthDay(year, def.date.fixed), "festival");
    else if (def.date.nth) push(def, nthWeekday(year, def.date.nth), "festival");
    else if (def.date.lunar) {
      const [month, day] = def.date.lunar.split("-").map(Number);
      for (const lunarYear of [year - 1, year]) {
        const first = CALENDAR.lunar[lunarYear]?.["m" + month];
        if (first) push(def, addDays(parseDate(first), day - 1), "festival");
      }
    }
  }
  for (const def of CALENDAR.termHooks) {
    const monthDay = CALENDAR.terms[year]?.[def.term];
    if (monthDay) push(def, fromMonthDay(year, monthDay), "term");
  }
  return out.sort((a, b) => (a.date < b.date ? -1 : 1));
}

// The four season boundaries, used to time "换季" topics.
export function nearestSeasonChange(date) {
  const names = ["立春", "立夏", "立秋", "立冬"];
  let best = null;
  for (const year of CALENDAR.years) {
    for (const name of names) {
      const monthDay = CALENDAR.terms[year]?.[name];
      if (!monthDay) continue;
      const d = fromMonthDay(year, monthDay);
      const distance = Math.abs(daysBetween(date, d));
      if (!best || distance < best.distance) best = { name, date: iso(d), distance };
    }
  }
  return best;
}

// What is relevant on `date`: season, weekday, and the hooks inside their lead window.
export function calendarContext(date, { lookahead = 21 } = {}) {
  const year = date.getUTCFullYear();
  const weekday = date.getUTCDay();
  const ctx = {
    date: iso(date),
    weekday,
    weekdayName: ["周日", "周一", "周二", "周三", "周四", "周五", "周六"][weekday],
    isWeekend: weekday === 0 || weekday === 6,
    season: seasonOf(date),
    covered: CALENDAR.years.includes(year) && CALENDAR.years.includes(year + 1),
    today: [],
    upcoming: [],
    active: null,
    seasonChange: null,
  };
  if (!ctx.covered) return ctx;
  const all = [...eventsInYear(year - 1), ...eventsInYear(year), ...eventsInYear(year + 1)];
  for (const event of all) {
    const until = daysBetween(date, parseDate(event.date));
    if (until === 0) ctx.today.push({ ...event, daysUntil: 0, phase: "today" });
    if (until >= 0 && until <= Math.min(lookahead, event.lead)) {
      ctx.upcoming.push({ ...event, daysUntil: until, phase: until === 0 ? "today" : "pre" });
    }
  }
  ctx.upcoming.sort((a, b) => b.weight * (1 - a.daysUntil / (a.lead + 1)) - b.weight * (1 - b.daysUntil / (b.lead + 1)));
  // The festival a hook plays against: the one on the day itself first, otherwise the
  // nearest weighted one. (On 春节 2027 the plain order put 情人节, eight days off, first.)
  const festival = ctx.today.find((e) => e.kind === "festival") || ctx.upcoming.find((e) => e.kind === "festival");
  if (festival) ctx.active = festival;
  ctx.seasonChange = nearestSeasonChange(date);
  return ctx;
}

export function describeEvent(event) {
  if (!event) return "";
  return event.daysUntil === 0 ? `${event.name}（今天）` : `${event.name}（还有 ${event.daysUntil} 天）`;
}
