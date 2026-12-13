#!/usr/bin/env node
// 打卡与周复盘：记每天的体重、饮食、睡眠、步数，记每次训练，按周汇总并给出下周怎么调。零依赖，需要 Node.js 18 及以上。
//
//   add      记一天：体重、腰围、睡眠、步数、摄入、蛋白质、出差
//   workout  记一次训练：每个动作每组做了多少重量多少次
//   week     周复盘：体重走势、饮食执行、训练执行、进步和停滞的动作，按规则给出下周的调整
//   trend    最近几周的走势表
//   adjust   把调整后的热量和营养素写回 targets.json
//
// 调整规则的依据和边界见 references/weekly-review.md：脚本只看数据给建议，定主意的是教练和本人；
// 建议里凡是减少热量的，都不会低于基础代谢率和男 1500、女 1200 千卡的下限。

import { pathToFileURL } from "node:url";
import { resolve, join } from "node:path";
import {
  parseArgs, die, num, r0, r1, r2, pct, mean, mdTable, parseDate, addDays, fmtDate, startOfWeek, today,
  coachDir, readTargets, saveTargets, readJsonl, upsertJsonl, appendJsonl,
} from "./lib/cli.mjs";
import { estimateTdee, LIMITS } from "./lib/exchange-data.mjs";
import { lossBand, GAIN_SLOW, GAIN_FAST, KCAL_FLOOR, ADJUST_STEP, SLEEP_MIN } from "./lib/goal-data.mjs";

const USAGE = `用法：
  node checkin.mjs add --date YYYY-MM-DD [--weight 千克] [--waist 厘米] [--sleep 小时] [--steps 步]
        [--kcal 千卡] [--protein 克] [--soreness 1~5] [--hunger 1~5] [--travel] [--note "备注"] [--dir 档案目录]
  node checkin.mjs workout --date YYYY-MM-DD --session "全身A" [--minutes 分钟] [--venue home|gym|travel]
        --sets "动作=重量x次数@RPE,重量x次数;动作=次数,次数" [--note "备注"] [--dir 档案目录]
  node checkin.mjs week [--end YYYY-MM-DD] [--planned 每周计划几次] [--dir 档案目录] [--json]
  node checkin.mjs trend [--weeks 8] [--dir 档案目录]
  node checkin.mjs adjust [--kcal 千卡] [--protein 克] [--carb 克] [--fat 克] [--note "原因"] [--dir 档案目录] [--force]`;

// ---------- 训练记录的写法 ----------

/**
 * 解析 --sets："动作=重量x次数@RPE,重量x次数;动作=次数,次数"。
 * 带重量的写成 60x8、60×8；自重动作只写次数。RPE 可省略，写成 @8 或 RPE8。
 */
export function parseSets(text) {
  const out = [];
  for (const block of String(text ?? "").split(/[;；]/)) {
    const t = block.trim();
    if (!t) continue;
    const eq = t.indexOf("=");
    if (eq < 0) die(`“${t}”里缺少等号。写成：动作=重量x次数,重量x次数@RPE；自重动作只写次数。`);
    const name = t.slice(0, eq).trim();
    const sets = t
      .slice(eq + 1)
      .split(/[,，]/)
      .map((s) => s.trim())
      .filter(Boolean)
      .map((spec) => {
        const w = /^(\d+(?:\.\d+)?)\s*[x×X]\s*(\d+)(?:\s*(?:@|[Rr][Pp][Ee])\s*(\d(?:\.\d)?))?$/.exec(spec);
        if (w) return { weight: Number(w[1]), reps: Number(w[2]), ...(w[3] !== undefined ? { rpe: Number(w[3]) } : {}) };
        const b = /^(\d+)(?:\s*(?:@|[Rr][Pp][Ee])\s*(\d(?:\.\d)?))?$/.exec(spec);
        if (!b) die(`“${spec}”看不懂。写成 60x8、60x8@8，或自重只写次数 12。`);
        return { reps: Number(b[1]), ...(b[2] !== undefined ? { rpe: Number(b[2]) } : {}) };
      });
    if (!sets.length) die(`“${name}”没有写组数。`);
    out.push({ name, sets });
  }
  if (!out.length) die("没有解析到任何动作。");
  return out;
}

/** 一组的估算一次最大重量（Epley 公式）；自重或静态动作没有重量，返回 null。 */
export const setE1rm = (s) => (Number(s.weight) > 0 && Number(s.reps) > 0 ? Number(s.weight) * (1 + Number(s.reps) / 30) : null);

/** 一个动作这次训练的成绩：有重量的看估算 1RM 的最好一组，自重动作看最多做了几次。 */
export function exerciseScore(ex) {
  const e1 = ex.sets.map(setE1rm).filter((v) => v !== null);
  if (e1.length) return { kind: "e1rm", value: Math.max(...e1) };
  const reps = ex.sets.map((s) => Number(s.reps) || 0);
  return reps.length ? { kind: "reps", value: Math.max(...reps) } : { kind: "none", value: 0 };
}

const showSet = (s) => (s.weight !== undefined && s.weight !== null ? `${s.weight}×${s.reps}` : `×${s.reps}`) + (s.rpe !== undefined ? `@${s.rpe}` : "");

// ---------- add ----------

export function buildCheckin(input, existing) {
  const date = input.date === undefined ? today() : String(input.date).trim();
  if (!parseDate(date)) die(`日期看不懂：${input.date}，要写成 YYYY-MM-DD。`);
  const has = (k) => input[k] !== undefined && input[k] !== true;
  const row = { date };
  if (has("weight")) row.weight = num(input.weight, "体重千克（--weight）", { min: 25, max: 400 });
  if (has("waist")) row.waist = num(input.waist, "腰围厘米（--waist）", { min: 30, max: 250 });
  if (has("sleep")) row.sleep = num(input.sleep, "睡眠小时（--sleep）", { min: 0, max: 20 });
  if (has("steps")) row.steps = num(input.steps, "步数（--steps）", { min: 0, max: 200000 });
  if (has("kcal")) row.kcal = num(input.kcal, "摄入千卡（--kcal）", { min: 0, max: 20000 });
  if (has("protein")) row.protein = num(input.protein, "蛋白质克数（--protein）", { min: 0, max: 600 });
  if (has("soreness")) row.soreness = num(input.soreness, "酸痛程度 1~5（--soreness）", { min: 1, max: 5 });
  if (has("hunger")) row.hunger = num(input.hunger, "饥饿程度 1~5（--hunger）", { min: 1, max: 5 });
  if (input.travel === true) row.travel = true;
  if (input.note) row.note = String(input.note);
  // 同一天第二次打卡：没填的字段保留上一次的。出差用 --travel 记，用 --travel false 取消。
  const merged = { ...(existing || {}), ...row, date };
  if (/^(false|0|no|off)$/i.test(String(input.travel ?? ""))) delete merged.travel;
  if (Object.keys(merged).length <= 1) die("这一天什么都没填。至少给体重、摄入、睡眠、步数里的一项。");
  return merged;
}

function addMarkdown(row, previous) {
  const parts = [`已记录 ${row.date}：`];
  const bits = [];
  if (row.weight !== undefined) bits.push(`体重 ${row.weight} 千克`);
  if (row.waist !== undefined) bits.push(`腰围 ${row.waist} 厘米`);
  if (row.kcal !== undefined) bits.push(`摄入 ${row.kcal} 千卡`);
  if (row.protein !== undefined) bits.push(`蛋白质 ${row.protein} 克`);
  if (row.sleep !== undefined) bits.push(`睡眠 ${row.sleep} 小时`);
  if (row.steps !== undefined) bits.push(`${row.steps} 步`);
  if (row.soreness !== undefined) bits.push(`酸痛 ${row.soreness}/5`);
  if (row.hunger !== undefined) bits.push(`饥饿 ${row.hunger}/5`);
  if (row.travel === true) bits.push("出差");
  parts.push(bits.join("，") + "。");
  if (row.weight !== undefined && previous) {
    const d = r1(previous.weight - row.weight);
    parts.push(d === 0 ? `和上次称重（${previous.date}）持平。` : `比上次称重（${previous.date}，${previous.weight} 千克）${d > 0 ? "轻" : "重"}了 ${Math.abs(d)} 千克。单日的起伏多半是水分，看周平均才算数。`);
  }
  if (row.note) parts.push(`备注：${row.note}`);
  return parts.join("\n") + "\n";
}

// ---------- week ----------

const val = (rows, k) => rows.map((r) => Number(r[k])).filter((x) => Number.isFinite(x) && x > 0);

function summarize(rows, target) {
  const weights = val(rows, "weight");
  const kcal = val(rows, "kcal");
  const protein = val(rows, "protein");
  const onTarget = target && target.kcal ? rows.filter((r) => Number(r.kcal) > 0 && Math.abs(Number(r.kcal) - target.kcal) <= 0.1 * target.kcal).length : null;
  const proteinOk = target && target.protein ? rows.filter((r) => Number(r.protein) > 0 && Number(r.protein) >= 0.9 * target.protein).length : null;
  const waists = rows.filter((r) => Number(r.waist) > 0);
  return {
    days: rows.length,
    weighIns: weights.length,
    weightMean: weights.length ? r2(mean(weights)) : null,
    waistLatest: waists.length ? Number(waists[waists.length - 1].waist) : null,
    sleepAvg: val(rows, "sleep").length ? r1(mean(val(rows, "sleep"))) : null,
    stepsAvg: val(rows, "steps").length ? r0(mean(val(rows, "steps"))) : null,
    kcalDays: kcal.length,
    kcalAvg: kcal.length ? r0(mean(kcal)) : null,
    onTarget,
    proteinDays: protein.length,
    proteinAvg: protein.length ? r0(mean(protein)) : null,
    proteinOk,
    travelDays: rows.filter((r) => r.travel === true).length,
    hungerAvg: val(rows, "hunger").length ? r1(mean(val(rows, "hunger"))) : null,
    sorenessAvg: val(rows, "soreness").length ? r1(mean(val(rows, "soreness"))) : null,
  };
}

/** 每个动作最近的成绩：有没有进步、是不是连续几次没进步。只看最近 8 周。 */
export function exerciseProgress(workouts, endDate) {
  const since = fmtDate(addDays(endDate, -56));
  const byName = {};
  for (const w of [...workouts].sort((a, b) => a.date.localeCompare(b.date))) {
    if (typeof w.date !== "string" || w.date < since || w.date > fmtDate(endDate)) continue;
    for (const ex of w.exercises || []) {
      const sc = exerciseScore(ex);
      if (sc.kind === "none") continue;
      (byName[ex.name] = byName[ex.name] || []).push({ date: w.date, ...sc });
    }
  }
  const out = [];
  for (const [name, list] of Object.entries(byName)) {
    let best = -Infinity;
    let lastPrIndex = -1;
    list.forEach((p, i) => {
      if (p.value > best + 1e-9) {
        best = p.value;
        lastPrIndex = i;
      }
    });
    out.push({
      name,
      kind: list[0].kind,
      sessions: list.length,
      latest: list[list.length - 1],
      best,
      sincePr: list.length - 1 - lastPrIndex,
      stalled: list.length >= 4 && list.length - 1 - lastPrIndex >= 3,
    });
  }
  return out.sort((a, b) => b.latest.date.localeCompare(a.latest.date));
}

/** 按规则给出下周的调整建议。每条：哪个方面、发现了什么、建议怎么做。 */
export function suggest({ goal, thisWk, prevWk, training, person, currentKcal }) {
  const s = [];
  const add = (area, level, finding, action) => s.push({ area, level, finding, action });
  const [stepLo, stepHi] = ADJUST_STEP;

  if (thisWk.weighIns < 4) add("体重", "fix", `本周只称了 ${thisWk.weighIns} 次体重`, "每天早上起床、上完厕所、吃饭前称一次，数据够了走势才有意义。");
  if (thisWk.kcalDays < 4 && (goal === "fatloss" || goal === "muscle")) add("饮食", "fix", `本周只有 ${thisWk.kcalDays} 天记了摄入量`, "先把记录补齐。不记吃不进，就没法判断是计划的问题还是执行的问题。");

  const canJudgeWeight = thisWk.weighIns >= 3 && prevWk.weighIns >= 3;
  let rate = null;
  if (canJudgeWeight) rate = r2(prevWk.weightMean - thisWk.weightMean); // 正数是减重，负数是增重

  // 热量的下限按本人的基础代谢算；还没建档时算不出基础代谢，只留男女各自的硬下限
  const profiled = person.sex && person.height && person.weight && person.age !== undefined;
  const floor = (() => {
    const e = profiled ? estimateTdee({ sex: person.sex, age: person.age, height: person.height, weight: thisWk.weightMean || person.weight, activity: person.activity || "low" }) : null;
    return { bmr: e ? e.bmr : 0, hard: KCAL_FLOOR[person.sex] || 1200 };
  })();
  const roomDown = currentKcal ? r0(currentKcal - Math.max(floor.bmr * 1.05, floor.hard)) : null;

  if (goal === "fatloss" && rate !== null) {
    const band = lossBand(thisWk.weightMean);
    const adherent = (thisWk.onTarget === null || thisWk.onTarget >= 5) && (training.adherence === null || training.adherence >= 0.7);
    if (rate >= band.lo && rate <= band.hi) add("体重", "keep", `本周平均体重降了 ${rate} 千克，在每周 ${r2(band.lo)}~${r2(band.hi)} 千克的目标区间里`, "保持现在的热量和训练，不动。");
    else if (rate > band.hi) add("体重", "tune", `本周降了 ${rate} 千克，超过每周 ${r2(band.hi)} 千克的上限`, `降太快容易连肌肉一起掉。下周先把每天热量加 ${stepLo}~${stepHi} 千卡，有氧先别加；同时确认不是脱水、生病或称量时间变了。`);
    else if (rate >= 0) {
      if (adherent) {
        if (roomDown !== null && roomDown >= stepLo) add("体重", "tune", `按计划吃了，但本周只降了 ${rate} 千克，低于每周 ${r2(band.lo)} 千克的下限`, `每天再少 ${stepLo}~${stepHi} 千卡（现在还能往下调 ${roomDown} 千卡），或者加 60~90 分钟中等强度有氧。二选一，别同时加码。`);
        else add("体重", "tune", `按计划吃了，但本周只降了 ${rate} 千克；热量已经到了下限`, "不再往下减饭量。改从运动找空间：每天多走 2000~3000 步，或每周加 60~90 分钟中等强度有氧。");
      } else {
        const onT = thisWk.onTarget === null ? "未记录" : thisWk.onTarget + " 天";
        const adh = training.adherence === null ? "未知" : pct(training.adherence);
        add("体重", "fix", `本周只降了 ${rate} 千克，而且执行没跟上（按目标吃 ${onT}，训练完成率 ${adh}）`, "先别动热量。下周先把执行率提上来：饭按计划吃、课按时练，两周后再看要不要调。");
      }
    } else if (adherent) add("体重", "tune", `按计划吃了，体重却涨了 ${-rate} 千克`, `先排查：盐吃多了、月经前期、刚开始力量训练的储水，都会让体重短期上浮。这些都不是就再把每天热量减 ${stepLo}~${stepHi} 千卡。`);
    else add("体重", "fix", `体重涨了 ${-rate} 千克，本周有吃的日子偏离了目标`, "把超标的那几餐找出来，看是应酬、外卖还是零食。先堵这个口子，再谈调计划。");
  }

  if (goal === "muscle" && rate !== null) {
    const w = thisWk.weightMean;
    const gain = r2(-rate);
    if (gain >= GAIN_SLOW * w && gain <= GAIN_FAST * w) add("体重", "keep", `本周平均体重涨了 ${gain} 千克，在体重的 0.25%~0.5% 这个区间里`, "保持。");
    else if (gain > GAIN_FAST * w) add("体重", "tune", `本周涨了 ${gain} 千克，超过体重的 0.5%`, `涨太快多半是脂肪。每天热量减 ${stepLo}~${stepHi} 千卡，蛋白质不变。`);
    else if (gain > 0) add("体重", "tune", `本周只涨了 ${gain} 千克，不到体重的 0.1%~0.25%`, `连续两周都这样，就把每天热量加 ${stepLo}~${stepHi} 千卡，先加在训练日。`);
    else {
      const how = gain < 0 ? "降了 " + -gain + " 千克" : "持平";
      add("体重", "tune", `增肌期体重没涨，反而${how}`, `每天热量加 ${stepHi} 千卡，从睡前或练后加一餐开始。`);
    }
  }

  if (goal === "maintain" && rate !== null) {
    const drift = r2(-rate);
    if (Math.abs(drift) <= Math.max(0.3, 0.005 * thisWk.weightMean)) add("体重", "keep", `体重基本持平（${drift >= 0 ? "+" : ""}${drift} 千克）`, "保持。");
    else add("体重", "tune", `体重${drift > 0 ? "涨" : "降"}了 ${Math.abs(drift)} 千克`, `想稳住的话，每天热量${drift > 0 ? "减" : "加"} ${stepLo}~${stepHi} 千卡。`);
  }

  if (thisWk.onTarget !== null && thisWk.onTarget < 5) add("饮食", "fix", `本周 ${thisWk.days} 天里只有 ${thisWk.onTarget} 天吃在目标 ±10% 以内`, "找出超标最多的那两天，看是哪一餐。出差和应酬按出差场景的办法处理。");
  if (thisWk.proteinOk !== null && thisWk.proteinDays > 0 && thisWk.proteinOk < Math.ceil(thisWk.proteinDays / 2)) add("饮食", "tune", `记了蛋白质的 ${thisWk.proteinDays} 天里只有 ${thisWk.proteinOk} 天够量（平均 ${thisWk.proteinAvg} 克）`, "每餐先吃蛋白质，蛋白质不够时加一份奶、蛋、豆制品或一勺蛋白粉。");

  if (training.planned) {
    if (training.adherence === null) add("训练", "fix", "本周没有训练记录", "练完用 workout 记一下，哪怕只记了课名和时长。");
    else if (training.adherence >= 0.85) add("训练", "keep", `计划 ${training.planned} 次，完成 ${training.done} 次`, "保持。");
    else if (training.adherence >= 0.6) add("训练", "tune", `计划 ${training.planned} 次，完成 ${training.done} 次（${pct(training.adherence)}）`, "看漏掉的是哪几次、为什么漏：是排不开时间，还是太累。下周把最稳的那两天排在最前面。");
    else add("训练", "fix", `计划 ${training.planned} 次，只完成 ${training.done} 次（${pct(training.adherence)}）`, "别硬补课。下周先缩到每周 2 次全身课、每次 20~30 分钟，稳住两三周再加回去。");
  }
  const stalled = training.progress.filter((p) => p.stalled);
  if (stalled.length && (training.adherence === null || training.adherence >= 0.7)) add("训练", "tune", `${stalled.map((p) => p.name).join("、")} 连续 3 次训练没有进步`, "先看睡眠和蛋白质够不够。都没问题，就安排一周减载（组数减半），或者换成同类的另一个角度。");
  const improved = training.progress.filter((p) => p.improved).map((p) => p.name + "（" + (p.kind === "e1rm" ? "估算 1RM " + r1(p.latest.value) + " 千克" : "最多 " + p.latest.value + " 次") + "）");
  if (improved.length) add("训练", "keep", `有进步的动作：${improved.join("、")}`, "继续按“先加次数、再加重量”的规则走。");
  if (thisWk.travelDays >= 2) add("训练", "tune", `本周出差 ${thisWk.travelDays} 天`, "下周还出差的话，课表换成出差版（training-plan.mjs plan --venue travel），热量按维持走，回家再接着推进。");

  if (thisWk.sleepAvg !== null && thisWk.sleepAvg < SLEEP_MIN) add("恢复", "tune", `本周平均睡 ${thisWk.sleepAvg} 小时，不到 ${SLEEP_MIN} 小时`, "先把睡眠补到 7 小时以上。睡不够时更容易饿、恢复也慢，调热量之前先调睡眠。");
  if (goal === "fatloss" && thisWk.stepsAvg !== null && thisWk.stepsAvg < LIMITS.steps) add("恢复", "tune", `本周日均 ${thisWk.stepsAvg} 步，不到 ${LIMITS.steps} 步`, "从饭后走 10 分钟开始，每周多加 1000 步。");
  if (thisWk.hungerAvg !== null && thisWk.hungerAvg >= 4) add("恢复", "tune", `饥饿感偏强（平均 ${thisWk.hungerAvg}/5）`, "先查蛋白质和蔬菜够不够、三餐是否规律。别硬扛，饿过头容易下一餐吃多。");
  if (thisWk.sorenessAvg !== null && thisWk.sorenessAvg >= 4) add("恢复", "tune", `酸痛偏重（平均 ${thisWk.sorenessAvg}/5）`, "同一部位隔 48 小时再练；下周减一组，或换成低冲击的动作。");

  const order = { fix: 0, tune: 1, keep: 2, refer: 3 };
  return s.sort((a, b) => order[a.level] - order[b.level]);
}

export function reviewWeek({ checkin, workouts, targets, end = null, planned = null }) {
  const endDay = end ? parseDate(end) : new Date();
  if (!endDay) die(`日期看不懂：${end}，要写成 YYYY-MM-DD。`);
  const start = startOfWeek(endDay);
  const weekEnd = addDays(start, 6);
  const inRange = (rows, a, b) => rows.filter((r) => typeof r.date === "string" && r.date >= fmtDate(a) && r.date <= fmtDate(b));
  const thisRows = inRange(checkin, start, weekEnd);
  const prevRows = inRange(checkin, addDays(start, -7), addDays(start, -1));
  const thisWo = inRange(workouts, start, weekEnd);
  const prevWo = inRange(workouts, addDays(start, -7), addDays(start, -1));
  const person = (targets && targets.person) || {};
  const nutrition = (targets && targets.nutrition) || {};
  const goal = (targets && targets.goal) || "fatloss";

  const thisWk = summarize(thisRows, nutrition);
  const prevWk = summarize(prevRows, nutrition);
  const sessionDates = [...new Set(thisWo.map((w) => w.date))];
  const plan = planned !== null ? planned : targets && targets.training ? targets.training.daysPerWeek : null;
  const adherence = plan ? sessionDates.length / plan : null;

  // 每个动作记的是“次”还是“秒”，从训练计划里查
  const unitOf = {};
  for (const s of (targets && targets.training && targets.training.sessions) || []) for (const e of s.exercises || []) unitOf[e.name] = e.unit || "次";
  const progress = exerciseProgress(workouts, weekEnd).map((p) => {
    const prevList = prevWo.flatMap((w) => (w.exercises || []).filter((e) => e.name === p.name).map(exerciseScore));
    const prevBest = prevList.length ? Math.max(...prevList.map((x) => x.value)) : null;
    return { ...p, unit: unitOf[p.name] || "次", improved: prevBest !== null && prevBest > 0 && p.latest.value > prevBest + 1e-9 };
  });
  const training = { planned: plan, done: sessionDates.length, adherence, minutes: thisWo.reduce((a, w) => a + (Number(w.minutes) || 0), 0), sessions: thisWo, progress };

  const suggestions = suggest({ goal, thisWk, prevWk, training, person, currentKcal: nutrition.kcal || null });
  return {
    from: fmtDate(start),
    to: fmtDate(weekEnd),
    partial: fmtDate(weekEnd) > today(),
    goal,
    thisWeek: thisWk,
    prevWeek: prevWk,
    weightChange: canChange(thisWk, prevWk) ? r2(prevWk.weightMean - thisWk.weightMean) : null,
    waistChange: thisWk.waistLatest !== null && prevWk.waistLatest !== null ? r1(thisWk.waistLatest - prevWk.waistLatest) : null,
    training,
    planSessions: (targets && targets.training && targets.training.sessions) || [],
    suggestions,
  };
}

const canChange = (a, b) => a.weighIns > 0 && b.weighIns > 0;

function weekMarkdown(r) {
  const t = r.thisWeek;
  const p = r.prevWeek;
  const na = "—";
  const weightRows = [
    ["称重次数", `${t.weighIns} 次`, `${p.weighIns} 次`, ""],
    ["平均体重", t.weightMean === null ? na : `${t.weightMean} 千克`, p.weightMean === null ? na : `${p.weightMean} 千克`, r.weightChange === null ? "上周或本周没有称重，算不出变化" : `${r.weightChange > 0 ? "降" : r.weightChange < 0 ? "涨" : "持平"} ${r2(Math.abs(r.weightChange))} 千克`],
    ["腰围", t.waistLatest === null ? na : `${t.waistLatest} 厘米`, p.waistLatest === null ? na : `${p.waistLatest} 厘米`, r.waistChange === null || r.waistChange === 0 ? "" : `${r.waistChange < 0 ? "缩小" : "增加"} ${r1(Math.abs(r.waistChange))} 厘米`],
  ];
  const foodRows = [
    ["记了摄入的天数", `${t.kcalDays} 天${t.days ? `（打卡 ${t.days} 天）` : ""}`, "越多越好，至少一半的天数"],
    ["平均摄入", t.kcalAvg === null ? na : `${t.kcalAvg} 千卡`, "和热量目标比"],
    ["吃在目标 ±10% 以内的天数", t.onTarget === null ? na : `${t.onTarget} 天`, "减脂、增肌每周至少 5 天"],
    ["平均蛋白质", t.proteinAvg === null ? na : `${t.proteinAvg} 克`, `够量（达到目标 90%）的 ${t.proteinOk === null ? na : `${t.proteinOk} 天`}`],
    ["睡眠", t.sleepAvg === null ? na : `${t.sleepAvg} 小时/天`, "7 小时左右"],
    ["步数", t.stepsAvg === null ? na : `${t.stepsAvg} 步/天`, `每天 ${LIMITS.steps} 步以上`],
    ["饥饿、酸痛", t.hungerAvg === null && t.sorenessAvg === null ? na : `${t.hungerAvg === null ? "—" : t.hungerAvg} / ${t.sorenessAvg === null ? "—" : t.sorenessAvg}（满分 5）`, "长期 4 分以上要处理"],
    ["出差", `${t.travelDays} 天`, "出差期间按维持来练和吃"],
  ];
  const tr = r.training;
  const unitOf = {};
  for (const s of (r.planSessions || [])) for (const e of s.exercises || []) unitOf[e.name] = e.unit || "次";
  const sessionRows = tr.sessions.map((w) => {
    const best = (w.exercises || []).map((ex) => {
      const sc = exerciseScore(ex);
      if (sc.kind === "e1rm") return `${ex.name} 估 1RM ${r1(sc.value)}`;
      if (sc.kind === "reps") return unitOf[ex.name] === "秒" ? `${ex.name} 最长 ${sc.value} 秒` : `${ex.name} 最多 ${sc.value} 次`;
      return ex.name;
    });
    return [w.date, w.session || "训练", w.minutes ? `${w.minutes} 分钟` : "", best.join("；") || "没记动作", w.note || ""];
  });
  const prRows = tr.progress.map((q) => [
    q.name,
    q.kind === "e1rm" ? "估算 1RM" : q.unit === "秒" ? "最长撑了几秒" : "最多做几次",
    q.kind === "e1rm" ? r1(q.best) : q.unit === "秒" ? `${q.best} 秒` : q.best,
    q.kind === "e1rm" ? `${q.latest.date}：${r1(q.latest.value)}` : `${q.latest.date}：${q.latest.value}${q.unit === "秒" ? " 秒" : " 次"}`,
    q.stalled ? "连续 3 次没进步" : q.improved ? "本周有进步" : "",
  ]);
  const levelName = { fix: "先处理", tune: "下周调整", keep: "保持", refer: "建议就医" };
  const groups = ["fix", "tune", "keep"];
  return [
    `## 周复盘（${r.from} 至 ${r.to}）`,
    "",
    r.partial ? "> 这一周还没过完，数字是到今天为止的。" : "",
    "",
    "### 体重",
    "",
    mdTable(["指标", "本周", "上周", "变化"], weightRows),
    "",
    "### 饮食与恢复",
    "",
    mdTable(["指标", "本周", "参考"], foodRows),
    "",
    "### 训练",
    "",
    tr.planned ? `计划 ${tr.planned} 次，完成 ${tr.done} 次${tr.adherence === null ? "" : `（${pct(tr.adherence)}）`}，共 ${tr.minutes} 分钟。` : "没有设每周计划次数，用 --planned 给一个，或先存一份训练计划。",
    "",
    sessionRows.length ? mdTable(["日期", "课", "时长", "动作成绩", "备注"], sessionRows) : "本周没有训练记录。",
    "",
    prRows.length ? mdTable(["动作", "看什么", "最好成绩", "最近一次", "状态"], prRows) : "",
    "",
    "### 下周怎么调",
    "",
    ...groups.flatMap((g) => r.suggestions.filter((x) => x.level === g).map((x) => `- **${levelName[g]} · ${x.area}**：${x.finding}。${x.action}`)),
    "",
    "> 调整方向定下来后，用 adjust 子命令把新的热量写回 targets.json，再更新计划文件。",
    "",
  ].filter((x, i, a) => !(x === "" && a[i - 1] === "")).join("\n");
}

// ---------- trend ----------

export function weeklyTrend(checkin, workouts, weeks = 8, end = null) {
  const endDay = end ? parseDate(end) : new Date();
  const out = [];
  for (let i = weeks - 1; i >= 0; i--) {
    const start = addDays(startOfWeek(endDay), -7 * i);
    const endD = addDays(start, 6);
    const inRange = (rows) => rows.filter((r) => typeof r.date === "string" && r.date >= fmtDate(start) && r.date <= fmtDate(endD));
    const s = summarize(inRange(checkin), null);
    const wo = inRange(workouts);
    out.push({
      from: fmtDate(start),
      to: fmtDate(endD),
      weighIns: s.weighIns,
      weight: s.weightMean,
      kcal: s.kcalAvg,
      protein: s.proteinAvg,
      sessions: new Set(wo.map((w) => w.date)).size,
      minutes: wo.reduce((a, w) => a + (Number(w.minutes) || 0), 0),
      sleep: s.sleepAvg,
      steps: s.stepsAvg,
      travel: s.travelDays,
    });
  }
  return out.map((w, i) => ({ ...w, change: i > 0 && w.weight !== null && out[i - 1].weight !== null ? r2(out[i - 1].weight - w.weight) : null }));
}

// ---------- 命令行 ----------

function main() {
  const args = parseArgs();
  const cmd = args._[0];
  if (args.help === true || !cmd) {
    console.log(USAGE);
    return;
  }
  const dir = coachDir(args);
  const checkinPath = join(dir, "checkin.jsonl");
  const logPath = join(dir, "training-log.jsonl");
  const emit = (md, data) => {
    if (args.json === true) console.log(JSON.stringify(data, null, 2));
    else process.stdout.write(md);
  };

  if (cmd === "add") {
    const { rows } = readJsonl(checkinPath);
    const date = args.date === undefined ? today() : String(args.date).trim();
    const same = rows.filter((r) => r.date === date);
    const row = buildCheckin(args, same.length ? same[same.length - 1] : null);
    upsertJsonl(checkinPath, row);
    const earlier = rows.filter((r) => r.date < date && Number(r.weight) > 0).sort((a, b) => a.date.localeCompare(b.date));
    emit(addMarkdown(row, earlier.length ? earlier[earlier.length - 1] : null), row);
    return;
  }

  if (cmd === "workout") {
    if (!args.session) die("记训练要给 --session（课名，比如“全身A”）。");
    const date = args.date === undefined ? today() : String(args.date).trim();
    if (!parseDate(date)) die(`日期看不懂：${args.date}，要写成 YYYY-MM-DD。`);
    const exercises = parseSets(args.sets);
    const row = {
      date,
      session: String(args.session),
      ...(args.minutes !== undefined ? { minutes: num(args.minutes, "训练分钟（--minutes）", { min: 1, max: 300 }) } : {}),
      ...(args.venue ? { venue: String(args.venue) } : {}),
      ...(args.note ? { note: String(args.note) } : {}),
      exercises,
    };
    appendJsonl(logPath, row);
    const rows = exercises.map((ex) => {
      const sc = exerciseScore(ex);
      const load = ex.sets.reduce((a, s) => a + (Number(s.weight) || 0) * (Number(s.reps) || 0), 0);
      return [ex.name, ex.sets.map(showSet).join("，"), sc.kind === "e1rm" ? `${r1(sc.value)} 千克` : "—", load ? `${r0(load)}` : "—"];
    });
    const rpes = exercises.flatMap((ex) => ex.sets.map((s) => Number(s.rpe) || 0)).filter(Boolean);
    emit(
      [`已记录 ${date} 的训练：${row.session}${row.minutes ? `，${row.minutes} 分钟` : ""}。`, "", mdTable(["动作", "各组", "估算 1RM", "训练量（重量×次数）"], rows), "", rpes.length ? `本次 RPE 平均 ${r1(mean(rpes))}。` : "", ""].join("\n"),
      row
    );
    return;
  }

  if (cmd === "week") {
    const data = readTargets(dir);
    const checkin = readJsonl(checkinPath).rows;
    const workouts = readJsonl(logPath).rows;
    const planned = args.planned === undefined ? null : num(args.planned, "每周计划几次（--planned）", { min: 1, max: 7 });
    const r = reviewWeek({ checkin, workouts, targets: data, end: args.end, planned });
    emit(weekMarkdown(r), r);
    return;
  }

  if (cmd === "trend") {
    const weeks = num(args.weeks === undefined ? 8 : args.weeks, "看几周（--weeks）", { min: 2, max: 52 });
    const rows = weeklyTrend(readJsonl(checkinPath).rows, readJsonl(logPath).rows, weeks, args.end);
    const table = mdTable(
      ["周", "称重", "平均体重", "比上一周", "日均摄入", "日均蛋白质", "训练次数", "训练分钟", "睡眠", "步数", "出差"],
      rows.filter((w) => w.weighIns || w.sessions).map((w) => [
        w.from.slice(5),
        w.weighIns || "—",
        w.weight === null ? "—" : w.weight,
        w.change === null ? "—" : w.change > 0 ? `-${w.change}` : `+${-w.change}`,
        w.kcal === null ? "—" : w.kcal,
        w.protein === null ? "—" : w.protein,
        w.sessions,
        w.minutes,
        w.sleep === null ? "—" : w.sleep,
        w.steps === null ? "—" : w.steps,
        w.travel || "",
      ])
    );
    emit(["## 走势", "", table, ""].join("\n"), rows);
    return;
  }

  if (cmd === "adjust") {
    const data = readTargets(dir);
    const n = data.nutrition || {};
    if (n.kcal === undefined && args.kcal === undefined) die("targets.json 里没有营养目标，先跑 nutrition-calc.mjs targets --save。");
    const next = {
      kcal: args.kcal === undefined ? n.kcal : num(args.kcal, "热量千卡（--kcal）", { min: 500, max: 10000 }),
      protein: args.protein === undefined ? n.protein : num(args.protein, "蛋白质克数（--protein）", { min: 20, max: 600 }),
      fat: args.fat === undefined ? n.fat : num(args.fat, "脂肪克数（--fat）", { min: 0, max: 300 }),
    };
    // 没单独给碳水，就按新的热量把碳水重算出来（蛋白质和脂肪不动）；给了就按给的
    next.carb = args.carb === undefined ? Math.max(0, r0((next.kcal - 4 * next.protein - 9 * next.fat) / 4)) : num(args.carb, "碳水克数（--carb）", { min: 0, max: 800 });
    const person = data.person || {};
    const warnings = [];
    if (person.sex && person.height && person.weight) {
      const e = estimateTdee({ sex: person.sex, age: person.age || 30, height: person.height, weight: person.weight, activity: person.activity || "low" });
      if (e && next.kcal <= e.bmr) warnings.push(`${next.kcal} 千卡不高于估算的基础代谢率 ${r0(e.bmr)} 千卡`);
      if (next.kcal < KCAL_FLOOR[person.sex]) warnings.push(`${next.kcal} 千卡低于无人指导时的下限（${KCAL_FLOOR[person.sex]} 千卡）`);
    }
    if (warnings.length && args.force !== true) die(`先停一下：${warnings.join("；")}。低于这两条线应在医生或营养指导人员指导下进行；确认过要这样吃，加 --force 再写。`);
    data.nutrition = { ...n, ...next };
    const p = saveTargets(dir, data, { what: "nutrition", ...next, note: args.note ? String(args.note) : "周复盘后调整" });
    emit([`已更新营养目标：热量 ${next.kcal} 千卡，蛋白质 ${next.protein} 克，脂肪 ${next.fat} 克，碳水 ${next.carb} 克。`, `文件：${p}`, warnings.length ? `提醒：${warnings.join("；")}。` : "", ""].join("\n"), { ...next, path: p });
    return;
  }
  die(`不认识的子命令：${cmd}\n${USAGE}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) main();
