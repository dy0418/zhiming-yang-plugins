// 统计：按周汇总训练、有氧、力量训练量、身体指标、恢复与疼痛，并给出提示。只陈述事实和规则判断。
import { addDays, dayDiff, fmtDate, isoWeek, parseDate, round, today, weeksEnding } from "./util.mjs";
import { ageOf, classifyHr, estimate1rm, heartRateZones, isPregnant } from "./assess.mjs";
import { normalizeIntensity } from "./records.mjs";
import { exerciseKey } from "./coaching.mjs";
import { bestOfTheDay, historyOf, planPosition } from "./progress.mjs";

export const CANCELLED = "取消";
export const PARTIAL = "部分完成";
export const sortedLogs = (logs) => [...logs].sort((a, b) => String(a.date).localeCompare(String(b.date)));

export const mean = (values) => {
  const list = values.filter((value) => Number.isFinite(value));
  return list.length ? list.reduce((sum, value) => sum + value, 0) / list.length : null;
};

/** 最小二乘法求斜率（横轴每变化 1 个单位，纵轴的变化量）。少于 3 个点或横轴没有变化时返回 null。 */
export function slope(points) {
  const usable = points.filter((point) => Number.isFinite(point[0]) && Number.isFinite(point[1]));
  if (usable.length < 3) return null;
  const mx = mean(usable.map((point) => point[0]));
  const my = mean(usable.map((point) => point[1]));
  let numerator = 0;
  let denominator = 0;
  for (const [x, y] of usable) {
    numerator += (x - mx) * (y - my);
    denominator += (x - mx) ** 2;
  }
  return denominator > 0 ? numerator / denominator : null;
}

/** 档案里的年龄和心率区间。 */
export function hrContext(profile) {
  const age = ageOf(profile ?? {});
  if (age === null) return { age: null, zones: null };
  const raw = profile.restingHr;
  const resting = raw === undefined || raw === null || String(raw).trim() === "" ? null : Number(raw);
  return { age, zones: heartRateZones(age, Number.isFinite(resting) ? resting : null) };
}

function intensityOf(cardio, zones) {
  const explicit = normalizeIntensity(cardio.intensity);
  if (explicit) return explicit;
  const byHr = classifyHr(Number(cardio.avgHr), zones);
  if (byHr) return byHr;
  const rpe = Number(cardio.rpe);
  if (Number.isFinite(rpe) && rpe > 0) {
    if (rpe <= 10) return rpe < 3 ? "低" : rpe < 5 ? "中等" : "高";
    return rpe < 12 ? "低" : rpe < 14 ? "中等" : "高";
  }
  return "未标注";
}

/** 计划里的动作对应的分组和肌群。给记录里没有标注的动作归类用。 */
export function planIndex(plan) {
  const map = new Map();
  for (const session of Object.values(plan?.sessions ?? {})) {
    for (const item of session.items ?? []) {
      if (item.type === "有氧") continue;
      map.set(exerciseKey(item.exercise), { pattern: String(item.pattern ?? ""), muscles: item.muscles ?? [] });
    }
  }
  return map;
}

function addStrength(bag, name, info, set) {
  const key = exerciseKey(name) || name;
  const weight = Number(set.weight) || 0;
  const reps = Number(set.reps) || 0;
  const rec = bag.get(key) ?? {
    exercise: name,
    pattern: info.pattern || "未归类",
    sets: 0,
    reps: 0,
    tonnage: 0,
    rpeSum: 0,
    rpeCount: 0,
    best: null,
  };
  rec.sets += 1;
  rec.reps += reps;
  rec.tonnage += weight * reps;
  if (set.rpe !== undefined && set.rpe !== null) {
    rec.rpeSum += Number(set.rpe);
    rec.rpeCount += 1;
  }
  if (weight > 0 && reps > 0) {
    const e1rm = reps <= 12 ? estimate1rm(weight, reps).epley : null;
    const score = e1rm ?? weight * reps;
    if (!rec.best || score > rec.best.score) rec.best = { weight, reps, rpe: set.rpe ?? null, e1rm, score };
  }
  bag.set(key, rec);
}

const bump = (map, key) => map.set(key, (map.get(key) ?? 0) + 1);

/** 一周的训练汇总。截止日之后安排的课还没到，不计入计划数。 */
export function weekTotals(plan, logs, week, { asOf = today(), zones = null } = {}) {
  const from = fmtDate(week.monday);
  const to = fmtDate(week.sunday);
  const index = planIndex(plan);
  const out = {
    planDays: [],
    planned: 0,
    upcoming: 0,
    done: 0,
    partial: 0,
    donePlanned: 0,
    partialPlanned: 0,
    cancelled: 0,
    extra: 0,
    minutes: 0,
    strength: new Map(),
    patterns: new Map(),
    cardio: { minutes: 0, distanceKm: 0, byIntensity: new Map() },
    sessionRpeSum: 0,
    sessionRpeCount: 0,
    loggedDates: new Set(),
  };
  if (plan) {
    for (let i = 0; i < 7; i++) {
      const date = addDays(week.monday, i);
      const position = planPosition(plan, date);
      const keys = position.inside ? (plan.schedule[String(position.weekday)] ?? []) : [];
      if (!keys.length) continue;
      out.planDays.push({
        date: fmtDate(date),
        weekday: position.weekday,
        weekIndex: position.weekIndex,
        sessions: keys.map((key) => ({ key, name: plan.sessions[key]?.name ?? key, type: plan.sessions[key]?.type ?? "" })),
      });
      if (date <= asOf) out.planned += keys.length;
      else out.upcoming += keys.length;
    }
  }
  const plannedDates = new Set(out.planDays.map((day) => day.date));
  // 截止日之后才发生的记录不算：那一周还没过到那里。
  const cutoff = fmtDate(asOf < week.sunday ? asOf : week.sunday);
  for (const entry of sortedLogs(logs)) {
    if (entry.date < from || entry.date > cutoff) continue;
    out.loggedDates.add(entry.date);
    if (entry.status === CANCELLED) {
      out.cancelled += 1;
      continue;
    }
    const partial = entry.status === PARTIAL;
    if (partial) out.partial += 1;
    else out.done += 1;
    if (plannedDates.has(entry.date)) {
      if (partial) out.partialPlanned += 1;
      else out.donePlanned += 1;
    } else out.extra += 1;
    out.minutes += Number(entry.minutes) || 0;
    if (entry.rpe !== undefined && entry.rpe !== null) {
      out.sessionRpeSum += Number(entry.rpe);
      out.sessionRpeCount += 1;
    }
    for (const ex of entry.exercises ?? []) {
      const plannedName = ex.planExercise ?? ex.exercise;
      const found = index.get(exerciseKey(plannedName));
      const info = ex.pattern ? { pattern: String(ex.pattern), muscles: ex.muscles ?? [] } : found ?? { pattern: "未归类", muscles: [] };
      for (const set of ex.sets ?? []) {
        if (!set || set.warmup) continue;
        addStrength(out.strength, ex.exercise, info, set);
        bump(out.patterns, info.pattern || "未归类");
      }
    }
    for (const cardio of entry.cardio ?? []) {
      const minutes = Number(cardio.minutes) || 0;
      out.cardio.minutes += minutes;
      out.cardio.distanceKm += Number(cardio.distanceKm) || 0;
      const level = intensityOf(cardio, zones);
      out.cardio.byIntensity.set(level, (out.cardio.byIntensity.get(level) ?? 0) + minutes);
    }
  }
  return out;
}

/** 依从率：在安排日完成的课记 1、部分完成记 0.5，除以到截止日为止该练的课数。没有计划时返回 null。 */
export const adherence = (totals) =>
  totals.planned > 0 ? round(Math.min(1, (totals.donePlanned + 0.5 * totals.partialPlanned) / totals.planned), 3) : null;

export const tonnageOf = (totals) => round([...totals.strength.values()].reduce((sum, rec) => sum + rec.tonnage, 0));

export function personalRecords(logs) {
  const bag = new Map();
  for (const entry of sortedLogs(logs)) {
    if (entry.status === CANCELLED) continue;
    for (const ex of entry.exercises ?? []) {
      const name = String(ex.exercise ?? "").trim();
      if (!name) continue;
      const key = exerciseKey(name) || name;
      const rec =
        bag.get(key) ??
        { exercise: name, sessions: 0, firstDate: entry.date, lastDate: entry.date, bestE1rm: null, bestWeight: null, bestReps: null };
      rec.sessions += 1;
      rec.lastDate = entry.date;
      for (const set of ex.sets ?? []) {
        if (!set || set.warmup) continue;
        const weight = Number(set.weight) || 0;
        const reps = Number(set.reps) || 0;
        if (!(reps > 0)) continue;
        if (weight > 0 && reps <= 12) {
          const e1rm = estimate1rm(weight, reps).epley;
          if (!rec.bestE1rm || e1rm > rec.bestE1rm.e1rm) rec.bestE1rm = { e1rm, weight, reps, date: entry.date };
        }
        if (weight > 0 && (!rec.bestWeight || weight > rec.bestWeight.weight || (weight === rec.bestWeight.weight && reps > rec.bestWeight.reps))) {
          rec.bestWeight = { weight, reps, date: entry.date };
        }
        if (!rec.bestReps || reps > rec.bestReps.reps) rec.bestReps = { reps, weight, date: entry.date };
      }
      bag.set(key, rec);
    }
  }
  return [...bag.values()];
}

/** 每个动作按日期排列的最好推算 1RM，给趋势图用。至少有 3 个训练日的动作才返回。 */
export function e1rmSeries(logs) {
  const names = new Set();
  for (const entry of logs) for (const ex of entry.exercises ?? []) if (ex.exercise) names.add(String(ex.exercise));
  const out = [];
  for (const name of names) {
    const points = historyOf(logs, name)
      .map((day) => {
        const best = bestOfTheDay(day.sets);
        return best ? { date: day.date, ...best } : null;
      })
      .filter(Boolean);
    if (points.length >= 3) out.push({ exercise: name, points });
  }
  return out.sort((a, b) => b.points.length - a.points.length);
}

export const sortedCheckins = (checkins) =>
  [...checkins].filter((item) => item && typeof item.date === "string").sort((a, b) => a.date.localeCompare(b.date));

/** 打卡里某个指标的有效序列：[{ date, value }]，只取不晚于 to 的。 */
export function seriesOf(checkins, field, to) {
  const out = [];
  for (const checkin of sortedCheckins(checkins)) {
    const raw = checkin[field];
    if (raw === undefined || raw === null || raw === "") continue;
    const value = Number(raw);
    if (!Number.isFinite(value)) continue;
    if (to && checkin.date > to) continue;
    out.push({ date: checkin.date, value });
  }
  return out;
}

/** 每个测试项目最近一次和上一次的成绩。 */
export function latestTests(tests, to) {
  const map = new Map();
  const ordered = [...(tests ?? [])].sort((a, b) => String(a.date).localeCompare(String(b.date)));
  for (const test of ordered) {
    if (to && String(test.date) > to) continue;
    const metric = String(test.metric);
    let rec = map.get(metric);
    if (rec) rec.previous = rec.latest ? { ...rec.latest } : null;
    else {
      rec = { metric, unit: String(test.unit ?? ""), latest: null, previous: null, count: 0 };
      map.set(metric, rec);
    }
    rec.count += 1;
    rec.latest = { date: test.date, value: Number(test.value) };
  }
  return [...map.values()];
}

/** 连续达标周数：有计划的周依从率不低于 80%，没计划的周至少练了一次。还没结束的这一周没达标不打断，但不计入。 */
export function streak({ profile, plan, logs, week, asOf = today() }) {
  const { zones } = hrContext(profile);
  let count = 0;
  let cursor = week;
  for (let i = 0; i < 104; i++) {
    const cutoff = cursor.sunday < asOf ? cursor.sunday : asOf;
    const totals = weekTotals(plan, logs, cursor, { asOf: cutoff, zones });
    const rate = adherence(totals);
    const ok = totals.planned > 0 ? rate >= 0.8 : totals.done + totals.partial > 0;
    if (ok) {
      count += 1;
    } else if (!(i === 0 && cursor.sunday >= asOf)) {
      break;
    }
    cursor = isoWeek(addDays(cursor.monday, -7));
  }
  return count;
}

/** 给图表用的逐周序列，旧在前。 */
export function weekSeries({ profile, plan, logs, endSunday, count, asOf = today() }) {
  const { zones } = hrContext(profile);
  return weeksEnding(endSunday, count).map((week) => {
    const totals = weekTotals(plan, logs, week, { asOf, zones });
    return {
      label: week.label,
      planned: totals.planned,
      done: totals.done,
      partial: totals.partial,
      hit: round(totals.donePlanned + 0.5 * totals.partialPlanned, 1),
      minutes: round(totals.minutes),
      tonnage: tonnageOf(totals),
      cardio: Object.fromEntries(totals.cardio.byIntensity),
      patterns: Object.fromEntries(totals.patterns),
    };
  });
}

function painEvents(logs, from, to) {
  const events = [];
  for (const entry of sortedLogs(logs)) {
    if (entry.date < from || entry.date > to) continue;
    for (const pain of entry.pain ?? []) {
      if (Number(pain.level) > 0) events.push({ date: entry.date, level: Number(pain.level), location: pain.location, note: pain.note ?? "" });
    }
  }
  return events;
}

/** 一周的完整统计：训练、有氧、力量、身体、恢复、疼痛、测试，以及提示。 */
export function weekStats({ profile, plan, logs, checkins, tests, week, asOf = today() }) {
  const { age, zones } = hrContext(profile);
  const cutoff = asOf < week.sunday ? asOf : week.sunday;
  const cutoffText = fmtDate(cutoff);
  const totals = weekTotals(plan, logs, week, { asOf: cutoff, zones });
  const previous = weekTotals(plan, logs, isoWeek(addDays(week.monday, -7)), { asOf: cutoff, zones });
  const from = fmtDate(week.monday);
  const to = fmtDate(week.sunday);
  const monthAgo = fmtDate(addDays(week.monday, -21));
  const unlogged = totals.planDays.filter((day) => day.date <= cutoffText && !totals.loggedDates.has(day.date));
  const strength = [...totals.strength.values()].sort((a, b) => b.tonnage - a.tonnage);
  const records = personalRecords(logs);

  const weights = seriesOf(checkins, "weight");
  const weights4w = weights.filter((point) => point.date >= monthAgo);
  const latestWeight = weights.at(-1) ?? null;
  const waists = seriesOf(checkins, "waist");
  const recovery = {};
  for (const field of ["sleepHours", "soreness", "restingHr", "steps", "stress", "energy"]) {
    recovery[field] = seriesOf(checkins, field, to).filter((point) => point.date >= from);
  }
  const restingBefore = seriesOf(checkins, "restingHr").filter((point) => point.date < from && point.date >= fmtDate(addDays(week.monday, -35)));
  const restingWeek = mean(recovery.restingHr.map((point) => point.value));
  const restingBase = mean(restingBefore.map((point) => point.value));
  const pain = painEvents(logs, fmtDate(addDays(week.monday, -7)), to);
  const painByLocation = {};
  for (const event of pain) painByLocation[event.location] = (painByLocation[event.location] ?? 0) + 1;

  const sessionRpe = totals.sessionRpeCount ? round(totals.sessionRpeSum / totals.sessionRpeCount, 1) : null;
  const weightSlope = slope(weights4w.map((point) => [dayDiff(week.monday, parseDate(point.date)) / 7, point.value]));
  const weightMeanWeek = mean(recoveryWeek(weights, from).map((point) => point.value));
  const weightMeanBefore = mean(weights.filter((point) => point.date < from && point.date >= fmtDate(addDays(week.monday, -7))).map((point) => point.value));
  const result = {
    week: week.label,
    from,
    to,
    cutoff: cutoffText,
    finished: cutoff.getTime() === week.sunday.getTime(),
    planned: totals.planned,
    upcoming: totals.upcoming,
    planDays: totals.planDays,
    done: totals.done,
    partial: totals.partial,
    cancelled: totals.cancelled,
    extra: totals.extra,
    unlogged,
    adherence: adherence(totals),
    minutes: round(totals.minutes),
    strength,
    tonnage: tonnageOf(totals),
    previousTonnage: tonnageOf(previous),
    patterns: Object.fromEntries([...totals.patterns.entries()].sort((a, b) => b[1] - a[1])),
    cardio: {
      minutes: round(totals.cardio.minutes),
      previousMinutes: round(previous.cardio.minutes),
      distanceKm: round(totals.cardio.distanceKm, 2),
      byIntensity: Object.fromEntries(totals.cardio.byIntensity),
    },
    sessionRpe,
    records,
    newRecords: records.filter((rec) => rec.bestE1rm && rec.bestE1rm.date >= from && rec.bestE1rm.date <= cutoffText),
    body: {
      latest: latestWeight,
      meanWeek: round(weightMeanWeek, 2),
      meanBefore: round(weightMeanBefore, 2),
      slopePerWeek: round(weightSlope, 2),
      points4w: weights4w.length,
      first: weights[0] ?? null,
      changeSinceFirst: latestWeight && weights.length > 1 ? round(latestWeight.value - weights[0].value, 2) : null,
      waistLatest: waists.at(-1) ?? null,
      waistFirst: waists[0] ?? null,
    },
    recovery: Object.fromEntries(Object.entries(recovery).map(([field, points]) => [field, { mean: round(mean(points.map((point) => point.value)), 1), count: points.length }])),
    restingBaseline: round(restingBase),
    pain,
    painByLocation,
    tests: latestTests(tests, cutoffText),
  };
  result.flags = buildFlags({ profile, plan, age, stats: result, week });
  result.streak = streak({ profile, plan, logs, week, asOf });
  return result;
}

function recoveryWeek(weights, from) {
  return weights.filter((point) => point.date >= from);
}

function buildFlags({ profile, plan, age, stats, week }) {
  const flags = [];
  const add = (level, text) => flags.push({ level, text });
  if (!plan) {
    add("注意", "还没有安装计划。先用 plan 命令安装一份计划，再开始跟踪。");
  } else if (stats.planned === 0 && stats.upcoming === 0) {
    const position = planPosition(plan, week.monday);
    const end = fmtDate(addDays(position.start, 7 * Number(plan.weeks) - 1));
    add("注意", position.weekIndex > Number(plan.weeks) ? `计划已在 ${end} 到期，需要出新的计划或延长。` : "这一周不在计划的周期内。");
  }
  if (stats.unlogged.length) {
    const detail = stats.unlogged.map((day) => `${day.date.slice(5)} ${day.sessions.map((session) => session.name).join("、")}`).join("；");
    add("提示", `有 ${stats.unlogged.length} 次安排的课还没有记录（${detail}）。先确认是没练还是没记。`);
  }
  if (stats.adherence !== null && stats.planned >= 2 && stats.adherence < 0.5) {
    add("提示", "这一周安排的课完成不到一半。看看是时间、精力还是动力的问题，必要时把计划缩小到做得到的程度。");
  }
  if (stats.previousTonnage > 0 && stats.tonnage > stats.previousTonnage * 1.3) {
    add("提示", `力量训练量（重量 × 次数）从上周的 ${stats.previousTonnage} 升到 ${stats.tonnage}，增幅超过 30%，加量偏快。`);
  }
  if (stats.cardio.previousMinutes >= 60 && stats.cardio.minutes > stats.cardio.previousMinutes * 1.3) {
    add("提示", `有氧时长从上周的 ${stats.cardio.previousMinutes} 分钟升到 ${stats.cardio.minutes} 分钟，增幅超过 30%，加量偏快。`);
  }
  for (const [location, count] of Object.entries(stats.painByLocation)) {
    if (count >= 2) add("注意", `「${location}」在近两周出现了 ${count} 次疼痛。同一个部位反复疼痛，先换动作或减量；持续两周不缓解，去看医生或物理治疗师。`);
  }
  for (const event of stats.pain) {
    if (event.level >= 4) {
      add("注意", `${event.date}「${event.location}」疼痛达到 ${event.level}/10。疼痛达到 4 及以上时停止引发疼痛的动作；有刺痛、肿胀、夜间痛或麻木无力，直接就医。`);
    } else if (!Object.entries(stats.painByLocation).some(([location, count]) => location === event.location && count >= 2)) {
      add("提示", `${event.date}「${event.location}」有轻度疼痛（${event.level}/10）。训练后 24 小时内恢复就问题不大；没恢复就调整动作。`);
    }
  }
  const goal = String(profile?.goal ?? "");
  const losing = /减脂|减重|减肥|瘦身/.test(goal);
  const gaining = /增肌|增重/.test(goal);
  const weightWatch = age !== null && age >= 18 && !isPregnant(profile);
  if (weightWatch && stats.body.points4w >= 3 && stats.body.slopePerWeek !== null) {
    if (losing && stats.body.slopePerWeek > 0.15) {
      add("注意", `近四周体重每周平均上升 ${stats.body.slopePerWeek} 千克，和减脂目标相反。先核对饮食记录和称重条件，再决定是否调整热量。`);
    } else if (losing && stats.body.latest && stats.body.slopePerWeek < -(0.012 * stats.body.latest.value)) {
      add("提示", `近四周体重每周下降约 ${Math.abs(stats.body.slopePerWeek)} 千克，超过体重的 1%，偏快，容易连肌肉一起掉。`);
    } else if (gaining && stats.body.slopePerWeek < 0.05) {
      add("提示", `近四周体重基本没有上升（每周 ${stats.body.slopePerWeek} 千克）。目标是增重时，每天加 200 到 300 千卡再看两周。`);
    }
  }
  const resting = stats.recovery.restingHr;
  if (resting.count >= 3 && stats.restingBaseline !== null && resting.mean >= stats.restingBaseline + 5) {
    add("注意", `本周安静心率平均 ${resting.mean} 次/分，比之前四周的平均 ${stats.restingBaseline} 高出 5 次以上，留意恢复。`);
  }
  const sleep = stats.recovery.sleepHours;
  if (age !== null && age >= 18 && sleep.count >= 3 && sleep.mean < 7) {
    add("注意", `本周平均睡眠 ${sleep.mean} 小时，低于成人建议的 7 小时以上。恢复不够时，进步会变慢、受伤风险上升。`);
  }
  const soreness = stats.recovery.soreness;
  if (soreness.count >= 2 && soreness.mean >= 5) add("提示", `本周肌肉酸痛平均 ${soreness.mean}/10，偏高。安排一次轻松训练或减量周。`);
  if (stats.sessionRpe !== null && stats.done + stats.partial >= 3 && stats.sessionRpe >= 8.5) {
    add("提示", `整课自觉用力平均 ${stats.sessionRpe}/10，连续高强度课偏多。按「难、易交替」的原则，把一半以上的课降到自觉用力 4 到 6。`);
  }
  return flags;
}
