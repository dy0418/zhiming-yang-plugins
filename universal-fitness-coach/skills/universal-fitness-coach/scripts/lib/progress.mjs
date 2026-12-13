// 按日期取课，并根据上次成绩给出下一次的建议负荷。建议只是起点，训练者按自觉用力自行调整。
import { addDays, dayDiff, fmtDate, parseDate, round, weekdayIndex } from "./util.mjs";
import { estimate1rm } from "./assess.mjs";
import { PROGRESSIONS, exerciseKey, parseReps } from "./coaching.mjs";

const PROGRESSION_NAMES = { double: "双进阶", linear: "线性加重", percent: "按 1RM 百分比", manual: "手动" };
const LOWER_WORDS = /下肢|蹲|髋|臀|腿|硬拉|桥|箭步|保加利亚|提踵/;
const roundTo = (value, step) => round(Math.round(value / step) * step, 2);

/** 某个日期在计划里的位置：第几周、周几、是否在计划期内。 */
export function planPosition(plan, date) {
  const start = parseDate(plan.start, "计划的开始日期");
  const offset = dayDiff(start, date);
  const weekIndex = Math.floor(offset / 7) + 1;
  return { start, offset, weekIndex, weekday: weekdayIndex(date), inside: offset >= 0 && weekIndex <= Number(plan.weeks) };
}

/** 某一天安排了哪些课。 */
export function sessionsOn(plan, date) {
  const position = planPosition(plan, date);
  const keys = plan.schedule?.[String(position.weekday)] ?? [];
  return { ...position, sessions: keys.map((key) => ({ key, ...plan.sessions[key] })) };
}

/** 从 date 当天起 7 天内的下一节安排好的课。计划已到期或还没开始时返回 null。 */
export function nextSession(plan, date) {
  for (let i = 0; i <= 7; i++) {
    const day = addDays(date, i);
    const info = sessionsOn(plan, day);
    if (info.inside && info.sessions.length) return { ...info, date: day, daysAhead: i };
  }
  return null;
}

/** 某个动作的全部训练历史，按日期升序。每次一项：{ date, sets, name }。 */
export function historyOf(logs, name) {
  const key = exerciseKey(name);
  const out = [];
  for (const entry of [...logs].sort((a, b) => String(a.date).localeCompare(String(b.date)))) {
    if (entry.status === "取消") continue;
    for (const ex of entry.exercises ?? []) {
      if (exerciseKey(ex.planExercise) !== key && exerciseKey(ex.exercise) !== key) continue;
      const sets = (ex.sets ?? []).filter((set) => set && !set.warmup && Number(set.reps) > 0);
      if (sets.length) out.push({ date: entry.date, sets, name: ex.exercise, session: entry.planSession ?? entry.name ?? "" });
    }
  }
  return out;
}

/** 最近一次有效训练（至少有一组做了次数）。 */
export function lastPerformance(logs, name) {
  const history = historyOf(logs, name);
  return history.length ? history[history.length - 1] : null;
}

/** 那一天这个动作最好一组的推算 1RM（只算 12 次及以下的组）。 */
export function bestOfTheDay(sets) {
  let best = null;
  for (const set of sets) {
    const weight = Number(set.weight) || 0;
    const reps = Number(set.reps) || 0;
    if (weight > 0 && reps > 0 && reps <= 12) {
      const e1rm = estimate1rm(weight, reps).epley;
      if (!best || e1rm > best.e1rm) best = { e1rm, weight, reps };
    }
  }
  return best;
}

/** 有氧项目的强度换成心率范围。没有可用的心率区间时返回 null。 */
export function hrRangeFor(item, zones) {
  if (!zones || !item) return null;
  const text = String(item.intensity ?? item.zone ?? "").trim();
  const band = { 低: zones.light, 中等: zones.moderate, 高: zones.vigorous }[text] ?? null;
  const zone = /^z([1-5])$/i.exec(text);
  const picked = band ?? (zone ? zones.zones[Number(zone[1]) - 1].range : null);
  return picked ? `${picked[0]}–${picked[1]}` : null;
}

function incrementFor(item, session) {
  const setting = item.increment ?? session?.increment ?? { upper: 2.5, lower: 5 };
  if (typeof setting === "number") return setting;
  const lower = LOWER_WORDS.test(`${item.pattern ?? ""}${(item.muscles ?? []).join("")}${item.exercise}`);
  return lower ? (setting.lower ?? 5) : (setting.upper ?? 2.5);
}

/**
 * 给出下一次的建议。last 是上一次的成绩（lastPerformance 的结果），bestE1rm 是历史最好的推算 1RM。
 */
export function suggest(item, session, last, bestE1rm) {
  const reps = parseReps(item.reps);
  const requested = item.progression ?? session?.progression;
  const mode = PROGRESSIONS.includes(requested) ? requested : "manual";
  const target = Number(item.rpe ?? session?.rpe ?? 8);
  const inc = incrementFor(item, session);
  const base = { mode, modeName: PROGRESSION_NAMES[mode], target };
  const bodyweight = item.load === undefined || item.load === null || Number(item.load) === 0;

  if (mode === "percent") {
    const pct = Number(item.percent);
    if (!(bestE1rm > 0) || !(pct > 0)) {
      return { ...base, load: null, reps: item.reps ?? null, reason: "按 1RM 的百分比安排，但还没有这个动作的推算 1RM。先完成一组 3 到 5 次的较重训练，再按百分比定重量。" };
    }
    return { ...base, load: roundTo((bestE1rm * pct) / 100, 2.5), reps: item.reps ?? null, reason: `历史最好的推算 1RM 是 ${bestE1rm} 千克，取 ${pct}%，重量取整到 2.5 千克。` };
  }

  if (!last) {
    return {
      ...base,
      load: bodyweight ? null : (item.load ?? null),
      reps: item.reps ?? null,
      reason: "还没有这个动作的记录。第一次用计划重量的七八成试做，找到自觉用力 7 左右的重量，再按组数做。",
    };
  }

  const sets = last.sets;
  const timed = Boolean(reps?.timed);
  const unit = timed ? "秒" : "次";
  const leastReps = Math.min(...sets.map((set) => Number(set.reps)));
  const rpes = sets.map((set) => (set.rpe === undefined || set.rpe === null ? NaN : Number(set.rpe))).filter((value) => Number.isFinite(value));
  const maxRpe = rpes.length ? Math.max(...rpes) : null;
  const rpeOk = maxRpe === null || maxRpe <= target;
  const rpeText = maxRpe !== null ? `，自觉用力最高 ${maxRpe}` : "";
  const lastText = `上次（${last.date}）每组至少 ${leastReps} ${unit}${rpeText}`;

  if (bodyweight) {
    const ready = reps ? leastReps >= reps.high : false;
    return {
      ...base,
      load: null,
      reps: item.reps ?? null,
      reason: ready
        ? `${lastText}，已到计划${timed ? "时长" : "次数"}的上限${item.next ? `，可以进阶到「${item.next}」` : "，下次换一个更难的变式"}。`
        : `${lastText}。这次同动作每组比上次多做${timed ? " 5 秒" : " 1 次"}。`,
    };
  }

  const top = Math.max(...sets.map((set) => Number(set.weight) || 0));
  const topSets = sets.filter((set) => (Number(set.weight) || 0) === top);
  const minReps = Math.min(...topSets.map((set) => Number(set.reps)));
  const topText = `上次（${last.date}）${top} 公斤每组至少 ${minReps} ${unit}${rpeText}`;

  if (maxRpe !== null && maxRpe >= target + 2) {
    return { ...base, load: roundTo(Math.max(0, top - inc), inc / 2), reps: reps?.low ?? null, reason: `${topText}，比目标 ${target} 高 2 以上。这次退一档（减 ${inc} 公斤），先恢复。` };
  }

  if (mode === "double") {
    const enoughSets = sets.length >= Number(item.sets ?? sets.length);
    const reached = reps ? minReps >= reps.high : true;
    if (reached && enoughSets && rpeOk) {
      const within = maxRpe !== null ? `，不超过目标 ${target}` : "";
      return { ...base, load: roundTo(top + inc, inc / 2), reps: reps?.low ?? null, reason: `${topText}${within}。这次加 ${inc} 公斤，次数回到 ${reps?.low ?? minReps} 次。` };
    }
    if (!enoughSets) return { ...base, load: top, reps: item.reps ?? null, reason: `${topText}，但上次只做了 ${sets.length} 组（计划 ${item.sets} 组）。这次不加重，先把组数做齐。` };
    return {
      ...base,
      load: top,
      reps: item.reps ?? null,
      reason: rpeOk
        ? `${topText}。这次重量不变，每组比上次多做 1 次。`
        : `${topText}，超过了目标 ${target}。这次重量不变，先保证次数，把自觉用力压到 ${target} 以内。`,
    };
  }

  if (mode === "linear") {
    const ok = (!reps || minReps >= reps.low) && rpeOk;
    return ok
      ? { ...base, load: roundTo(top + inc, inc / 2), reps: item.reps ?? null, reason: `${topText}${rpeText ? `，不超过目标 ${target}` : ""}。这次加 ${inc} 公斤。` }
      : { ...base, load: top, reps: item.reps ?? null, reason: `${topText}。这次不加重，用同一重量把次数做到计划下限、自觉用力压到 ${target} 以内。` };
  }

  return { ...base, load: item.load ?? top, reps: item.reps ?? null, reason: `${topText}。这个动作没有设自动进阶规则，按计划安排，并结合上次成绩调整。` };
}
