import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { parseSets, setE1rm, exerciseScore, buildCheckin, reviewWeek, suggest, weeklyTrend, exerciseProgress } from "../skills/fitness-nutrition-coach/scripts/checkin.mjs";
import { fmtDate, addDays } from "../skills/fitness-nutrition-coach/scripts/lib/cli.mjs";
import { estimateTdee } from "../skills/fitness-nutrition-coach/scripts/lib/exchange-data.mjs";
import { run, runJson, write, tmp, near } from "./helpers.mjs";

// 2026-11-30 是周一；k=0 是上一周周一，k=7 是本周周一，k=13 是本周周日
const day = (k) => fmtDate(addDays(new Date(2026, 10, 30), k));
const rows = (k0, weights, extra = {}) =>
  weights.map((w, i) => ({
    date: day(k0 + i),
    weight: w,
    kcal: 1850 + (i % 3) * 50,
    protein: 118 + i,
    sleep: 7.2,
    steps: 7500 + i * 120,
    ...extra,
  }));
const person = { sex: "male", age: 40, height: 172, weight: 82, activity: "low" };
const wk = (o = {}) => ({
  days: 7, weighIns: 7, weightMean: 81, waistLatest: null, sleepAvg: 7.5, stepsAvg: 8000, kcalDays: 7, kcalAvg: 1900,
  onTarget: 6, proteinDays: 7, proteinAvg: 120, proteinOk: 6, travelDays: 0, hungerAvg: 2, sorenessAvg: 2, ...o,
});
const tr = (o = {}) => ({ planned: 3, done: 3, adherence: 1, minutes: 120, sessions: [], progress: [], ...o });
// 默认场景：本周均值 81、上周 81.5，每周降 0.5 千克，正好在目标区间里
const advice = (o = {}) => suggest({ goal: "fatloss", thisWk: wk(), prevWk: wk({ weightMean: 81.5 }), training: tr(), person, currentKcal: 1926, ...o });
const of = (list, area) => list.filter((s) => s.area === area);

test("训练记录的写法：带重量、自重、RPE，中文标点也认", () => {
  const x = parseSets("深蹲=60x8@7,60x8@7.5,60x7@8;俯卧撑=12,10@8,8;平板=40@7");
  assert.deepEqual(x.map((e) => e.name), ["深蹲", "俯卧撑", "平板"]);
  assert.deepEqual(x[0].sets, [{ weight: 60, reps: 8, rpe: 7 }, { weight: 60, reps: 8, rpe: 7.5 }, { weight: 60, reps: 7, rpe: 8 }]);
  assert.deepEqual(x[1].sets, [{ reps: 12 }, { reps: 10, rpe: 8 }, { reps: 8 }]);
  assert.deepEqual(parseSets("深蹲=60×8，60×8；平板=40")[0].sets, [{ weight: 60, reps: 8 }, { weight: 60, reps: 8 }]);
  assert.deepEqual(parseSets("推举=40 X 10 RPE9")[0].sets, [{ weight: 40, reps: 10, rpe: 9 }]);
});

test("一组的成绩：有重量看估算 1RM，自重看最多做了几次", () => {
  assert.equal(setE1rm({ weight: 60, reps: 8 }), 76);
  assert.equal(setE1rm({ reps: 12 }), null);
  assert.deepEqual(exerciseScore({ sets: [{ weight: 14, reps: 12 }, { weight: 14, reps: 10 }] }), { kind: "e1rm", value: 14 * 1.4 });
  assert.deepEqual(exerciseScore({ sets: [{ reps: 12 }, { reps: 15 }, { reps: 10 }] }), { kind: "reps", value: 15 });
  assert.deepEqual(exerciseScore({ sets: [] }), { kind: "none", value: 0 });
});

test("同一天第二次打卡：没填的字段保留上次的，出差可以取消", () => {
  const first = { date: "2026-12-01", kcal: 1800, travel: true, note: "路上" };
  const merged = buildCheckin({ weight: 80.5 }, first);
  assert.equal(merged.weight, 80.5);
  assert.equal(merged.kcal, 1800);
  assert.equal(merged.travel, true);
  assert.equal(merged.note, "路上");
  assert.equal("travel" in buildCheckin({ travel: "false" }, first), false);
  assert.equal(buildCheckin({ travel: true, sleep: 6.5 }, null).travel, true);
  assert.equal(buildCheckin({ date: "2026-2-3", steps: "6000" }, null).date, "2026-2-3");
});

test("减脂的体重判断：在区间里保持，太快加回来，太慢先看执行", () => {
  const keep = advice({ thisWk: wk({ weightMean: 80.6 }), prevWk: wk({ weightMean: 81.2 }) });
  assert.equal(of(keep, "体重")[0].level, "keep");
  // 边界：体重 81 千克的人每周降 0.45 千克算达标（下限是体重的 0.5%，即 0.405）；
  // 体重 120 千克的人降 0.45 算偏慢（下限是固定的 0.5 千克）
  assert.equal(of(advice({ thisWk: wk({ weightMean: 80.55 }), prevWk: wk({ weightMean: 81 }) }), "体重")[0].level, "keep");
  assert.equal(of(advice({ thisWk: wk({ weightMean: 119.55 }), prevWk: wk({ weightMean: 120 }) }), "体重")[0].level, "tune");
  const fast = advice({ thisWk: wk({ weightMean: 79.6 }), prevWk: wk({ weightMean: 81.2 }) });
  assert.ok(of(fast, "体重")[0].text === undefined && fast.find((s) => s.area === "体重").action.includes("加 100~200"));
  const slow = advice({ thisWk: wk({ weightMean: 81.0 }), prevWk: wk({ weightMean: 81.2 }), currentKcal: 2100 });
  assert.ok(slow.find((s) => s.area === "体重").action.includes("再少 100~200"));
  const room = Math.round(2100 - Math.max(estimateTdee({ ...person, weight: 81 }).bmr * 1.05, 1500));
  assert.ok(slow.find((s) => s.area === "体重").action.includes(`还能往下调 ${room} 千卡`), "还能往下调多少，按基础代谢的 105% 算");
  const floor = advice({ thisWk: wk({ weightMean: 81.0 }), prevWk: wk({ weightMean: 81.2 }), currentKcal: 1900 });
  assert.ok(floor.find((s) => s.area === "体重").action.includes("不再往下减饭量"), "热量贴近基础代谢时不再减饭量");
  const messy = advice({ thisWk: wk({ weightMean: 81.0, onTarget: 3 }), prevWk: wk({ weightMean: 81.2 }) });
  assert.ok(of(messy, "体重")[0].action.includes("先别动热量"));
  assert.ok(messy.find((s) => s.area === "饮食").finding.includes("3 天"));
});

test("减脂时体重反升：先排查水分，执行没跟上就先堵口子", () => {
  const up = advice({ thisWk: wk({ weightMean: 81.5 }), prevWk: wk({ weightMean: 81.2 }) });
  assert.equal(of(up, "体重")[0].level, "tune");
  assert.ok(of(up, "体重")[0].action.includes("排查"));
  const messy = advice({ thisWk: wk({ weightMean: 81.5, onTarget: 3 }), prevWk: wk({ weightMean: 81.2 }) });
  assert.equal(of(messy, "体重")[0].level, "fix");
  assert.ok(of(messy, "体重")[0].action.includes("超标"));
});

test("增肌：每周涨体重的 0.25%~0.5% 为宜", () => {
  const g = (thisMean, prevMean, extra = {}) =>
    suggest({ goal: "muscle", thisWk: wk({ weightMean: thisMean }), prevWk: wk({ weightMean: prevMean }), training: tr(), person, currentKcal: 3000, ...extra });
  assert.equal(of(g(69.8, 69.6), "体重")[0].level, "keep");
  assert.ok(of(g(70.2, 69.4), "体重")[0].action.includes("减 100~200"), "涨太快");
  assert.ok(of(g(69.65, 69.6), "体重")[0].action.includes("加 100~200"), "涨太慢");
  assert.ok(of(g(69.4, 69.6), "体重")[0].action.includes("加 200"), "不涨反降");
  const m = (drift) => suggest({ goal: "maintain", thisWk: wk({ weightMean: 70 + drift }), prevWk: wk({ weightMean: 70 }), training: tr(), person, currentKcal: 2400 });
  assert.equal(of(m(0.2), "体重")[0].level, "keep");
  assert.equal(of(m(1.2), "体重")[0].level, "tune");
});

test("数据不够时先要数据，不下结论", () => {
  const r = advice({ thisWk: wk({ weighIns: 2, kcalDays: 2 }) });
  assert.ok(of(r, "体重")[0].finding.includes("2 次") && of(r, "体重")[0].level === "fix");
  assert.ok(of(r, "饮食")[0].finding.includes("摄入量"));
  assert.equal(of(r, "体重").some((s) => s.level === "tune" || s.level === "keep"), false);
});

test("训练执行率：高了保持，中间找原因，太低就缩计划", () => {
  assert.ok(of(advice({ training: tr({ done: 3 }) }), "训练").some((s) => s.level === "keep" && s.finding.includes("完成 3 次")));
  const mid = advice({ training: tr({ done: 2, adherence: 2 / 3 }) });
  assert.ok(of(mid, "训练").some((s) => s.level === "tune" && s.finding.includes("完成 2 次")));
  const low = advice({ training: tr({ done: 1, adherence: 1 / 3 }) });
  assert.ok(of(low, "训练")[0].action.includes("别硬补课"));
  const none = advice({ training: tr({ done: 0, adherence: 0 }) });
  assert.ok(of(none, "训练")[0].action.includes("别硬补课"));
});

test("动作进步和停滞：连续 3 次没进步要处理，有进步要肯定", () => {
  const p = (name, stalled, improved) => ({ name, stalled, improved, kind: "e1rm", best: 20, latest: { value: 20, date: "2026-12-11" } });
  const s = advice({ training: tr({ progress: [p("平板支撑", true, false), p("哑铃卧推", false, true)] }) });
  assert.ok(s.some((x) => x.area === "训练" && x.finding.includes("平板支撑") && x.finding.includes("连续 3 次")));
  assert.ok(s.some((x) => x.area === "训练" && x.finding.includes("有进步的动作") && x.finding.includes("哑铃卧推")));
  // 执行率不到七成时，停滞不怪计划
  const lazy = advice({ training: tr({ done: 1, adherence: 1 / 3, progress: [p("平板支撑", true, false)] }) });
  assert.equal(lazy.some((x) => x.area === "训练" && x.finding.includes("连续 3 次")), false);
});

test("恢复：睡眠、步数、饥饿、酸痛、出差", () => {
  const s = advice({ thisWk: wk({ sleepAvg: 6.2, stepsAvg: 5000, hungerAvg: 4.5, sorenessAvg: 4, travelDays: 2 }), goal: "fatloss" });
  for (const key of ["睡 6.2", "5000 步", "饥饿感偏强", "酸痛偏重", "出差 2 天"]) assert.ok(s.some((x) => x.area === "恢复" || x.area === "训练" ? x.finding.includes(key) : false), key);
  const quiet = advice({ thisWk: wk({ stepsAvg: 5000 }), goal: "muscle", prevWk: wk({ weightMean: 81 }), training: tr() });
  assert.equal(quiet.some((x) => x.area === "恢复"), false, "增肌期不拿步数说事");
  assert.deepEqual(advice().map((x) => x.level), ["keep", "keep"], "一切正常时只有两条保持");
});

test("建议的排序：先处理的排最前，保持的排最后", () => {
  const s = advice({ thisWk: wk({ weightMean: 81, onTarget: 3, sleepAvg: 6 }), training: tr({ done: 1, adherence: 1 / 3 }) });
  const levels = s.map((x) => x.level);
  const firstKeep = levels.indexOf("keep");
  assert.ok(levels.slice(0, firstKeep).every((l) => l === "fix" || l === "tune"));
  assert.ok(levels.includes("fix") && levels.includes("tune"));
});

test("周复盘：按周一生日到周日的窗口汇总，和上一周比", () => {
  const checkin = [...rows(0, [81.8, 81.7, 81.6, 81.6, 81.5, 81.4, 81.4], { waist: 95 }), ...rows(7, [81.2, 81.1, 81.0, 81.0, 80.9, 80.9, 80.8], { waist: 93 })];
  const W = (date, k) => ({ date, session: k % 2 ? "全身B" : "全身A", minutes: 44, exercises: [{ name: "高脚杯深蹲", sets: [{ weight: 14 + (k > 4 ? 2 : 0), reps: 10 }] }, { name: "平板支撑", sets: [{ reps: 40 }] }] });
  const workouts = [W(day(1), 0), W(day(3), 1), W(day(5), 2), W(day(8), 3), W(day(10), 4), W(day(12), 5)];
  const targets = {
    person,
    goal: "fatloss",
    nutrition: { kcal: 1900, protein: 120 },
    training: {
      daysPerWeek: 3,
      sessions: [{ code: "full-A", name: "全身 A", exercises: [{ name: "高脚杯深蹲", unit: "次" }, { name: "平板支撑", unit: "秒" }] }],
    },
  };
  const r = reviewWeek({ checkin, workouts, targets, end: "2026-12-13" });
  assert.equal(r.from, "2026-12-07");
  assert.equal(r.to, "2026-12-13");
  assert.equal(r.partial, false);
  assert.equal(r.thisWeek.weighIns, 7);
  assert.ok(r.weightChange > 0.5 && r.weightChange < 0.65, `降了 ${r.weightChange}`);
  assert.equal(r.waistChange, -2);
  assert.equal(r.training.done, 3);
  assert.equal(r.training.adherence, 1);
  assert.equal(r.training.minutes, 132);
  assert.ok(r.suggestions.some((s) => s.area === "体重" && (s.level === "keep" || s.level === "tune")));
  assert.ok(r.suggestions.some((s) => s.area === "训练" && s.level === "keep"), "三次都练了，训练这条是保持");
  const squat = r.training.progress.find((p) => p.name === "高脚杯深蹲");
  assert.equal(squat.kind, "e1rm");
  assert.equal(squat.improved, true);
  assert.equal(squat.stalled, false);
  assert.equal(r.training.progress.find((p) => p.name === "平板支撑").unit, "秒");
  assert.equal(r.training.progress.find((p) => p.name === "平板支撑").stalled, true, "平板支撑六次都是 40 秒");

  const last = reviewWeek({ checkin, workouts, targets, end: "2026-12-06" });
  assert.equal(last.from, "2026-11-30");
  assert.equal(last.training.done, 3);
  assert.equal(last.waistChange, null, "上一周没有更早的腰围可比");
  const bare = reviewWeek({ checkin: [], workouts: [], targets: {}, end: "2026-12-13", planned: 3 });
  assert.equal(bare.training.adherence, 0);
  assert.equal(bare.weightChange, null);
  assert.ok(bare.suggestions.some((s) => s.area === "体重" && s.level === "fix"));
  const mid = reviewWeek({ checkin, workouts, targets, end: "2026-12-15" });
  assert.equal(mid.from, "2026-12-14");
  assert.equal(mid.partial, true, "还没过完的那一周要标出来");
});

test("动作成绩的走势：什么时候算停滞", () => {
  const w = (date, weight) => ({ date, session: "A", exercises: [{ name: "卧推", sets: [{ weight, reps: 10 }] }, { name: "俯卧撑", sets: [{ reps: 12 }] }] });
  const list = [w("2026-11-23", 40), w("2026-11-27", 42.5), w("2026-12-01", 42.5), w("2026-12-05", 42.5), w("2026-12-09", 42.5)];
  const p = Object.fromEntries(exerciseProgress(list, new Date(2026, 11, 13)).map((x) => [x.name, x]));
  assert.equal(p["卧推"].stalled, true);
  assert.equal(p["卧推"].sincePr, 3);
  assert.equal(p["卧推"].best, 42.5 * (1 + 10 / 30));
  assert.equal(p["俯卧撑"].stalled, true, "五次都是 12 次，也算停滞");
  assert.equal(p["俯卧撑"].kind, "reps");
  assert.equal(p["俯卧撑"].best, 12);
  assert.deepEqual(exerciseProgress(list.slice(0, 2), new Date(2026, 11, 13)).find((x) => x.name === "卧推").stalled, false, "记录太少不下结论");
  assert.deepEqual(exerciseProgress(list, new Date(2026, 0, 1)), [], "只看最近 8 周");
});

test("走势表：每周的均值、变化、训练量", () => {
  const checkin = [...rows(0, [82, 81.9, 81.8, 81.8, 81.7, 81.6, 81.6]), ...rows(7, [81.2, 81.1, 81.0, 81.0, 80.9, 80.9, 80.8])];
  const workouts = [{ date: day(1), session: "A", minutes: 40 }, { date: day(3), session: "B", minutes: 40 }, { date: day(9), session: "A", minutes: 30 }];
  const t = weeklyTrend(checkin, workouts, 3, "2026-12-13");
  assert.deepEqual(t.map((x) => x.from), ["2026-11-23", "2026-11-30", "2026-12-07"], "三周是含结束日在内的最近三个自然周");
  assert.equal(t[0].change, null, "最早一周没有上一周可比，不给变化");
  assert.ok(near(t[2].change, 0.78, 0.01), `第三周比第二周降了 ${t[2].change}`);
  assert.equal(t[0].sessions, 0, "12-01、12-03 的两次训练记在 11-30 那一周");
  assert.equal(t[1].sessions, 2);
  assert.equal(t[1].minutes, 80);
  assert.equal(t[2].sessions, 1);
});

test("命令行：打卡、记训练、周复盘、走势、调整", () => {
  const dir = join(tmp, "coach");
  write(join("coach", "targets.json"), {
    version: 1,
    person,
    goal: "fatloss",
    nutrition: { kcal: 1926, protein: 123, fat: 54, carb: 237 },
    training: { daysPerWeek: 3, sessions: [{ code: "full-A", name: "全身 A", exercises: [{ id: "goblet-squat", name: "高脚杯深蹲", order: "1a", sets: 3, reps: "8~12 次", repsRange: [8, 12], unit: "次", pattern: "squat", needs: [], needsAny: ["dumbbell"] }, { id: "plank", name: "平板支撑", order: "2", sets: 2, reps: "30~45 秒", repsRange: [30, 45], unit: "秒", pattern: "core", needs: [], needsAny: [] }] }] },
    history: [],
  });
  assert.equal(run("checkin.mjs", ["add", "--date", "2026-12-11", "--weight", "81.5", "--dir", dir]).code, 0);
  assert.equal(run("checkin.mjs", ["add", "--date", "2026-12-13", "--weight", "80.4", "--dir", dir]).code, 0);
  const again = run("checkin.mjs", ["add", "--date", "2026-12-13", "--kcal", "1900", "--protein", "126", "--sleep", "6.2", "--steps", "6060", "--travel", "--note", "周末", "--dir", dir]);
  assert.equal(again.code, 0);
  assert.ok(again.stdout.includes("比上次称重（2026-12-11，81.5 千克）轻了 1.1 千克"));
  assert.ok(again.stdout.includes("出差"));
  const lines = readFileSync(join(dir, "checkin.jsonl"), "utf8").trim().split("\n");
  assert.equal(lines.length, 2);
  const last = JSON.parse(lines[1]);
  assert.equal(last.weight, 80.4);
  assert.equal(last.kcal, 1900);
  assert.equal(last.travel, true);
  run("checkin.mjs", ["add", "--date", "2026-12-13", "--travel=false", "--dir", dir]);
  assert.equal("travel" in JSON.parse(readFileSync(join(dir, "checkin.jsonl"), "utf8").trim().split("\n")[1]), false, "出差用 --travel 记，用 --travel=false 取消");

  const wo = run("checkin.mjs", ["workout", "--date", "2026-12-10", "--session", "全身A", "--minutes", "45", "--sets", "高脚杯深蹲=14x10@7,14x9@8;平板支撑=40,35,30", "--note", "状态不错", "--dir", dir]);
  assert.equal(wo.code, 0);
  assert.ok(wo.stdout.includes("已记录 2026-12-10 的训练：全身A，45 分钟") && wo.stdout.includes("RPE 平均 7.5") && wo.stdout.includes("18.7"), wo.stdout);
  assert.ok(existsSync(join(dir, "training-log.jsonl")));

  const w = run("checkin.mjs", ["week", "--dir", dir]);
  assert.equal(w.code, 0);
  for (const s of ["## 周复盘（2026-12-07 至 2026-12-13）", "### 体重", "### 饮食与恢复", "### 训练", "### 下周怎么调", "最长 40 秒"]) assert.ok(w.stdout.includes(s), s);
  const wj = runJson("checkin.mjs", ["week", "--end", "2026-12-06", "--dir", dir]);
  assert.equal(wj.from, "2026-11-30");
  assert.ok(wj.suggestions.some((s) => s.finding.includes("称")));
  const trend = run("checkin.mjs", ["trend", "--weeks", "3", "--dir", dir]);
  assert.ok(trend.stdout.includes("## 走势") && trend.stdout.includes("12-07"));

  const adj = run("checkin.mjs", ["adjust", "--kcal", "1800", "--note", "降得偏慢", "--dir", dir]);
  assert.equal(adj.code, 0);
  assert.ok(adj.stdout.includes("碳水 206 克"), adj.stdout);
  const saved = JSON.parse(readFileSync(join(dir, "targets.json"), "utf8"));
  assert.deepEqual([saved.nutrition.kcal, saved.nutrition.protein, saved.nutrition.carb], [1800, 123, 206]);
  assert.equal(saved.history.at(-1).note, "降得偏慢");
  assert.equal(saved.history.at(-1).kcal, 1800);

  const blocked = run("checkin.mjs", ["adjust", "--kcal", "1500", "--dir", dir]);
  assert.equal(blocked.code, 1);
  assert.ok(blocked.stderr.includes("基础代谢率") && blocked.stderr.includes("--force"));
  const forced = run("checkin.mjs", ["adjust", "--kcal", "1500", "--force", "--dir", dir]);
  assert.equal(forced.code, 0);
  assert.ok(forced.stdout.includes("提醒"));
  assert.equal(JSON.parse(readFileSync(join(dir, "targets.json"), "utf8")).nutrition.kcal, 1500);

  assert.equal(run("checkin.mjs", ["add", "--date", "2026-12-13", "--weight", "0", "--dir", dir]).code, 1);
  assert.equal(run("checkin.mjs", ["add", "--date", "昨天", "--weight", "80", "--dir", dir]).code, 1);
  assert.equal(run("checkin.mjs", ["add", "--date", "2026-12-14", "--dir", dir]).code, 1, "什么都没填");
  assert.equal(run("checkin.mjs", ["workout", "--session", "A", "--sets", "深蹲", "--dir", dir]).code, 1);
  assert.equal(run("checkin.mjs", ["workout", "--session", "A", "--sets", "深蹲=也许", "--dir", dir]).code, 1);
  assert.equal(run("checkin.mjs", ["workout", "--session", "A", "--dir", dir]).code, 1);
  assert.equal(run("checkin.mjs", ["workout", "--sets", "深蹲=60x8", "--dir", dir]).code, 1, "没给课名");
  assert.equal(run("checkin.mjs", ["adjust", "--dir", join(tmp, "empty")]).code, 1, "没有营养目标");
  assert.equal(run("checkin.mjs", ["--help"]).code, 0);
  assert.equal(run("checkin.mjs", ["dance"]).code, 1);
});
