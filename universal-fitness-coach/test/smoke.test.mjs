// 插件的冒烟测试：node --test "插件目录/test/*.test.mjs"
// 覆盖日期工具、评估计算、记录校验、计划校验、建议负荷、统计，以及命令行的完整流程和文件完整性。
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";

process.env.FITNESS_TODAY = "2026-12-13";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const NAME = "universal-fitness-coach";
const SKILL = join(ROOT, "skills", NAME);
const SCRIPTS = join(SKILL, "scripts");
const CLI = join(SCRIPTS, "fitness.mjs");
const REFS = join(SKILL, "references");
const LIB = join(SCRIPTS, "lib");

const { isoWeek, weekFromLabel, parseDate, mdTable, num, fmtDate } = await import(new URL(`file:///${join(LIB, "util.mjs").replace(/\\/g, "/")}`).href);
const { assessProfile, bodyMeasures, heartRateZones, classifyHr, energyNeeds, estimate1rm, loadTargets } = await import(new URL(`file:///${join(LIB, "assess.mjs").replace(/\\/g, "/")}`).href);
const { renderAssessment } = await import(new URL(`file:///${join(LIB, "render-assess.mjs").replace(/\\/g, "/")}`).href);
const { normalizeLog, normalizeCheckin, normalizeTest } = await import(new URL(`file:///${join(LIB, "records.mjs").replace(/\\/g, "/")}`).href);
const { validatePlan, parseReps, exerciseKey } = await import(new URL(`file:///${join(LIB, "coaching.mjs").replace(/\\/g, "/")}`).href);
const { nextSession, lastPerformance, suggest, hrRangeFor } = await import(new URL(`file:///${join(LIB, "progress.mjs").replace(/\\/g, "/")}`).href);
const { weekStats, weekTotals, adherence, tonnageOf, personalRecords, e1rmSeries, slope, latestTests, streak } = await import(new URL(`file:///${join(LIB, "analytics.mjs").replace(/\\/g, "/")}`).href);
const sample = await import(new URL(`file:///${join(dirname(fileURLToPath(import.meta.url)), "sample.mjs").replace(/\\/g, "/")}`).href);
const { writeSample } = sample;

const TMP = join(tmpdir(), `${NAME}-test-${process.pid}`);
const WORK = join(TMP, "work");
const OTHER = join(TMP, "elsewhere");
const INPUT = join(TMP, "input");
// 清理带重试：Windows 上刚被子进程写过的目录，递归删除偶发失败；测试结束后先清一次（失败会报出来），退出时再兜底。
const cleanup = () => rmSync(TMP, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 });
process.on("exit", cleanup);
before(() => {
  mkdirSync(OTHER, { recursive: true });
  mkdirSync(WORK, { recursive: true });
});
after(cleanup);

const ENV = { ...process.env, FITNESS_TODAY: "2026-12-13" };
delete ENV.CLAUDE_PROJECT_DIR;
const run = (args, { root = WORK, cwd = OTHER, env = ENV } = {}) => {
  const full = root === null ? args : [...args, "--root", root];
  return spawnSync(process.execPath, [CLI, ...full], { encoding: "utf8", cwd, env, timeout: 60000 });
};
const ok = (out) => {
  assert.equal(out.status, 0, out.stderr);
  return out;
};
const jsonOf = (out) => JSON.parse(ok(out).stdout);
const jrun = (args) => jsonOf(run(["--json", ...args]));
const dataOf = (id) => join(WORK, "fitness", "profiles", id);
const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));
const TODAY = new Date(2026, 11, 13);
const W50 = isoWeek(TODAY);
const W48 = weekFromLabel("2026-W48");
const ZONES = heartRateZones(36, 62);
const PROFILE = { id: "me", name: "张三", sex: "男", age: 36, heightCm: 175, weightKg: 82, waistCm: 94, restingHr: 62, goal: "减脂", experience: "新手", daysPerWeek: 3 };
const context = () => ({ profile: PROFILE, plan: sample.samplePlan(), logs: sample.sampleLogs(), checkins: sample.sampleCheckins(), tests: sample.sampleTests() });
const ITEM = { exercise: "哑铃卧推", pattern: "水平推", sets: 3, reps: "8-12", load: 16, rpe: 8 };
const SESSION = { progression: "double", increment: { upper: 2.5, lower: 5 } };
const set = (reps, rpe) => ({ weight: 17.5, reps, ...(rpe ? { rpe } : {}) });
const last = (sets) => ({ date: "2026-12-07", sets, name: "哑铃卧推" });

// ---------- 日期与数值工具 ----------

test("日期：ISO 周在跨年时也算对", () => {
  assert.equal(isoWeek(TODAY).label, "2026-W50");
  assert.equal(fmtDate(isoWeek(TODAY).monday), "2026-12-07");
  assert.equal(isoWeek(new Date(2026, 0, 1)).label, "2026-W01");
  assert.equal(isoWeek(new Date(2026, 11, 31)).label, "2026-W53");
  assert.equal(isoWeek(new Date(2027, 0, 1)).label, "2026-W53");
  assert.equal(isoWeek(new Date(2024, 11, 30)).label, "2025-W01");
  assert.equal(isoWeek(new Date(2021, 0, 1)).label, "2020-W53");
  assert.equal(fmtDate(weekFromLabel("2026-W50").monday), "2026-12-07");
  assert.equal(fmtDate(weekFromLabel("2026-W53").sunday), "2027-01-03");
  assert.throws(() => weekFromLabel("2026-W60"), /不是一个有效的周/);
  assert.throws(() => weekFromLabel("第50周"), /应写成 YYYY-Www/);
});

test("日期：不存在的日期和格式都会报错，报错是中文", () => {
  assert.throws(() => parseDate("2026-02-30"), /不是真实存在的日期/);
  assert.throws(() => parseDate("2026-13-01"), /不是真实存在的日期/);
  assert.throws(() => parseDate("12/13/2026"), /应写成 YYYY-MM-DD/);
  assert.equal(fmtDate(parseDate("2026-2-3")), "2026-02-03");
  assert.equal(num("70.5", "体重"), 70.5);
  assert.equal(num("", "体重", { optional: true }), null);
  assert.throws(() => num("abc", "体重"), /体重应是数字/);
  assert.throws(() => num(300, "体重", { min: 2, max: 200 }), /体重应在 2 到 200 之间/);
});

test("表格：单元格里的竖线被替换，每行列数一致", () => {
  const lines = mdTable(["甲", "乙"], [["深蹲|硬拉", "3 组"], ["", null]]).split("\n");
  assert.equal(lines.length, 4);
  for (const line of lines) assert.equal([...line].filter((ch) => ch === "|").length, 3);
  assert.match(lines[2], /深蹲\/硬拉/);
  assert.equal(lines[3], "| — | — |");
});

// ---------- 评估 ----------

test("评估：体重指数、体重范围、腰围身高比", () => {
  const body = bodyMeasures({ sex: "男", heightCm: 175, weightKg: 82, waistCm: 94, hipCm: 100 }, 36);
  assert.equal(body.bmi, 26.8);
  assert.equal(body.classCn, "超重");
  assert.equal(body.classWho, "超重");
  assert.deepEqual(body.weightRangeCn, [56.7, 73.2]);
  assert.deepEqual(body.weightRangeWho, [56.7, 76.3]);
  assert.equal(body.whtr, 0.54);
  assert.equal(body.whr, 0.94);
  assert.equal(body.interpretable, true);
  const teen = bodyMeasures({ heightCm: 168, weightKg: 78 }, 14);
  assert.equal(teen.interpretable, false);
  assert.match(teen.note, /18 岁以下/);
  assert.equal(teen.classCn, "");
  const pregnant = bodyMeasures({ heightCm: 165, weightKg: 60, populations: ["孕期"] }, 30);
  assert.equal(pregnant.interpretable, false);
  assert.match(pregnant.note, /孕期/);
  const normal = bodyMeasures({ heightCm: 170, weightKg: 60 }, 30);
  assert.equal(normal.classCn, "正常");
  assert.equal(normal.classWho, "正常");
  const edge = bodyMeasures({ heightCm: 170, weightKg: 70.8 }, 30);
  assert.equal(edge.bmi, 24.5);
  assert.equal(edge.classCn, "超重");
  assert.equal(edge.classWho, "正常");
  const edge2 = bodyMeasures({ heightCm: 170, weightKg: 80.8 }, 30);
  assert.equal(edge2.bmi, 28);
  assert.equal(edge2.classCn, "肥胖");
  assert.equal(edge2.classWho, "超重");
  assert.equal(bodyMeasures({}, null).bmi, null);
  assert.throws(() => bodyMeasures({ heightCm: 300 }, 30), /身高（厘米）应在 40 到 250 之间/);
});

test("评估：心率区间按储备心率法，没给安静心率时标明是估算", () => {
  assert.equal(Math.round(ZONES.max), 183);
  assert.equal(ZONES.maxClassic, 184);
  assert.equal(ZONES.estimated, false);
  assert.deepEqual(ZONES.moderate, [110, 133]);
  assert.deepEqual(ZONES.vigorous, [134, 170]);
  assert.deepEqual(ZONES.light, [98, 109]);
  assert.deepEqual(ZONES.zones[1].range, [134, 147]);
  assert.equal(heartRateZones(36, null).estimated, true);
  assert.equal(classifyHr(128, ZONES), "中等");
  assert.equal(classifyHr(150, ZONES), "高");
  assert.equal(classifyHr(95, ZONES), "很低");
  assert.equal(classifyHr(180, ZONES), "极高");
  assert.equal(classifyHr(undefined, ZONES), null);
});

test("评估：能量与蛋白质；未成年人、孕产期、进食障碍史不给数值", () => {
  const base = { sex: "男", age: 36, height: 175, weight: 82, bmi: 26.8, daysPerWeek: 3, goal: "减脂", conditions: [] };
  const need = energyNeeds(base);
  assert.equal(need.bmr, 1739);
  assert.equal(need.factor, 1.375);
  assert.equal(need.tdee, 2390);
  assert.deepEqual(need.target, [1890, 2090]);
  assert.deepEqual(need.protein.grams, [115, 164]);
  assert.deepEqual(need.pace, [0.41, 0.82]);
  const small = energyNeeds({ ...base, sex: "女", weight: 50, height: 160, bmi: 19.5, goal: "减重", daysPerWeek: 0 });
  assert.equal(small.tdee, 1390);
  assert.deepEqual(small.target, [1200, 1200]);
  assert.equal(energyNeeds({ ...base, goal: "增肌" }).target[0], 2590);
  assert.deepEqual(energyNeeds({ ...base, goal: "体能" }).target, [2390, 2390]);
  assert.equal(energyNeeds({ ...base, age: 14 }).available, false);
  assert.equal(energyNeeds({ ...base, pregnant: true }).available, false);
  assert.equal(energyNeeds({ ...base, conditions: ["进食障碍史"] }).available, false);
  assert.equal(energyNeeds({ ...base, sex: null }).available, false);
  assert.deepEqual(energyNeeds({ ...base, age: 70 }).protein.perKg, [1.2, 1.5]);
  const big = energyNeeds({ ...base, weight: 120, bmi: 39 });
  assert.equal(big.protein.referenceWeight, 76.6);
  assert.ok(big.protein.basis.includes("体重指数 25"));
});

test("评估：推算 1RM 和百分比重量", () => {
  assert.deepEqual(estimate1rm(60, 5), { epley: 70, brzycki: 67.5 });
  assert.equal(loadTargets(70).find((item) => item.pct === 95).load, 67.5);
  assert.equal(loadTargets(70).find((item) => item.pct === 60).load, 42.5);
  assert.equal(loadTargets(70).length, 8);
});

test("评估：安全提示按轻重排序，覆盖孕期、慢病、血压、年龄", () => {
  const result = assessProfile({ ...PROFILE, age: 70, sex: "女", bp: "165/95", conditions: ["高血压"], injuries: ["右膝术后"] });
  const levels = result.flags.map((flag) => flag.level);
  assert.equal(levels[0], "先处理");
  assert.ok(levels.includes("注意"));
  const rank = { 先处理: 0, 注意: 1, 提示: 2 };
  assert.deepEqual(levels.map((level) => rank[level]), levels.map((level) => rank[level]).sort((a, b) => a - b));
  const texts = result.flags.map((flag) => flag.text).join("\n");
  assert.match(texts, /安静血压 165\/95 mmHg：达到 160\/90 及以上/);
  for (const part of ["安静血压 165/95", "高血压：全程正常呼吸", "65 岁及以上", "右膝术后"]) assert.ok(texts.includes(part), part);
  assert.deepEqual(result.tags, ["老年人", "初学者"]);
  const pregnant = assessProfile({ ...PROFILE, populations: ["孕期"] });
  assert.match(pregnant.flags[0].text, /孕期/);
  assert.ok(pregnant.flags[0].text.includes("阴道出血"));
  assert.match(assessProfile({ ...PROFILE, age: 14, experience: "" }).flags[0].text, /未成年人/);
  assert.ok(assessProfile({ ...PROFILE, age: 50 }).flags.some((flag) => /45 岁以上/.test(flag.text)));
  assert.equal(assessProfile({ ...PROFILE, age: 50, experience: "中级" }).flags.some((flag) => /45 岁以上/.test(flag.text)), false);
  assert.ok(assessProfile({ ...PROFILE, weightKg: 100 }).flags.some((flag) => /低冲击/.test(flag.text)));
  assert.ok(assessProfile({ ...PROFILE, weightKg: 50 }).flags.some((flag) => /不建议减脂/.test(flag.text)));
  assert.throws(() => assessProfile({ ...PROFILE, bp: "高血压" }), /血压应写成/);
  assert.throws(() => assessProfile({ ...PROFILE, sex: "中" }), /性别填/);
});

test("评估：渲染结果有各节，没有 NaN 或 undefined", () => {
  const text = renderAssessment(assessProfile(PROFILE), "评估");
  for (const part of ["## 评估", "身体指标", "心率区间", "能量与蛋白质参考", "开始前要处理的事", "1.4–2.0 克", "1. 【注意】"]) {
    assert.ok(text.includes(part), part);
  }
  assert.doesNotMatch(text, /NaN|undefined|null/);
  assert.doesNotMatch(renderAssessment(assessProfile({}), "评估"), /NaN|undefined/);
  assert.match(renderAssessment(assessProfile({ age: 14 }), "评估"), /未成年人/);
});

// ---------- 记录校验 ----------

test("记录：训练记录的规范化、简写和报错", () => {
  const entry = normalizeLog({
    date: "2026-12-7",
    exercises: [
      { exercise: " 高脚杯深蹲 ", sets: [{ weight: "14", reps: "10", rpe: "8" }, { weight: 14, reps: 9 }] },
      { exercise: "平板支撑", sets: 3 },
    ],
    cardio: [{ modality: "快走", minutes: "30", intensity: "中高强度" }],
    pain: 2,
  });
  assert.equal(entry.date, "2026-12-07");
  assert.equal(entry.status, "完成");
  assert.deepEqual(entry.exercises[0].sets[0], { weight: 14, reps: 10, rpe: 8 });
  assert.deepEqual(entry.exercises[0].sets[1], { weight: 14, reps: 9 });
  assert.equal(entry.exercises[0].exercise, "高脚杯深蹲");
  assert.equal(entry.exercises[1].sets.length, 3);
  assert.equal(entry.cardio[0].intensity, "高");
  assert.deepEqual(entry.pain, [{ level: 2, location: "未说明部位" }]);
  assert.throws(() => normalizeLog({ date: "2026-12-07", status: "缺席" }), /状态 status 只能是/);
  assert.throws(() => normalizeLog({ date: "2026-12-07" }), /至少写一项/);
  assert.throws(() => normalizeLog({ date: "2026-12-07", exercises: [{ sets: [10] }] }), /缺少动作名称/);
  assert.throws(() => normalizeLog({ date: "2026-12-07", exercises: [{ exercise: "深蹲", sets: [{ weight: 10, reps: "很多" }] }] }), /次数 reps应是数字/);
  assert.throws(() => normalizeLog({ date: "2026-12-07", cardio: [{ modality: "快走", minutes: 30, intensity: "猛" }] }), /强度 intensity 只能是/);
  assert.throws(() => normalizeLog({ date: "2026-12-07", exercises: [{ exercise: "深蹲", sets: [{ weight: -5, reps: 5 }] }] }), /重量 weight（千克）应在 0 到 3000 之间/);
  const cancelled = normalizeLog({ date: "2026-12-07", status: "取消" });
  assert.deepEqual(cancelled.exercises, []);
  assert.deepEqual(cancelled.cardio, []);
});

test("记录：打卡和体能测试", () => {
  const checkin = normalizeCheckin({ date: "2026-12-12", weight: "80.2", sleepHours: 6, mood: "好" });
  assert.equal(checkin.weight, 80.2);
  assert.equal(checkin.sleepHours, 6);
  assert.equal(checkin.mood, "好");
  assert.throws(() => normalizeCheckin({ date: "2026-12-12" }), /没有任何指标/);
  assert.throws(() => normalizeCheckin({ date: "2026-12-12", sleepHours: 30 }), /睡眠时长 sleepHours（小时）应在 0 到 24 之间/);
  assert.equal(normalizeTest({ date: "2026-12-12", metric: "30 秒坐站", value: "17", unit: "次" }).value, 17);
  assert.throws(() => normalizeTest({ date: "2026-12-12", value: 17 }), /缺少测试项目/);
  assert.throws(() => normalizeTest({ date: "2026-12-12", metric: "坐站", value: "很多" }), /成绩 value应是数字/);
});

// ---------- 计划与建议 ----------

test("计划：次数写法和动作名归一", () => {
  assert.deepEqual(parseReps("8-12"), { low: 8, high: 12, timed: false, perSide: false });
  assert.deepEqual(parseReps("10/侧"), { low: 10, high: 10, timed: false, perSide: true });
  assert.deepEqual(parseReps("30秒"), { low: 30, high: 30, timed: true, perSide: false });
  assert.equal(parseReps(10).low, 10);
  assert.equal(parseReps("8至12").high, 12);
  assert.equal(parseReps("12-8"), null);
  assert.equal(parseReps("abc"), null);
  assert.equal(parseReps(""), null);
  assert.equal(exerciseKey("高脚杯 深蹲"), exerciseKey("高脚杯深蹲"));
  assert.notEqual(exerciseKey("深蹲"), exerciseKey("箱式深蹲"));
});

test("计划：校验通过时没有错误；缺课、日期不是周一、周几写错都会指出", () => {
  const good = validatePlan(sample.samplePlan(), { trainee: "me" });
  assert.deepEqual(good.errors, []);
  assert.deepEqual(good.warnings, []);
  assert.equal(good.plan.trainee, "me");
  const withError = (mutate, pattern) => {
    const plan = sample.samplePlan();
    mutate(plan);
    assert.ok(validatePlan(plan, { trainee: "me" }).errors.some((text) => pattern.test(text)), pattern.source);
  };
  withError((plan) => (plan.schedule[5] = ["Z"]), /课「Z」/);
  withError((plan) => (plan.start = "2026-12-15"), /应是周一/);
  withError((plan) => (plan.schedule = { 八: ["A"] }), /不是周几/);
  withError((plan) => (plan.cautions = "注意膝盖"), /cautions 应是字符串数组/);
  withError((plan) => (plan.sessions.A.items[0].reps = "若干"), /次数 reps/);
  withError((plan) => (plan.sessions.A.items[0].sets = 0), /组数 sets/);
  withError((plan) => (plan.sessions.A.items[5].duration = 0), /时长 duration/);
  withError((plan) => (plan.sessions.A.items[0].progression = "magic"), /progression 只能是/);
  withError((plan) => (plan.sessions.A.items[0].rpe = 12), /自觉用力 rpe 应在 1 到 10 之间/);
  withError((plan) => (plan.sessions.B.name = ""), /缺少名称 name/);
  assert.deepEqual(validatePlan([], {}).errors, ["计划应是一个 JSON 对象"]);
  assert.ok(validatePlan({}, { trainee: "me" }).errors.length >= 4);
  assert.ok(validatePlan({ title: "t" }, {}).errors.some((text) => /缺少 trainee/.test(text)));
  const idle = sample.samplePlan();
  idle.schedule = { 1: ["A"], 三: ["B"] };
  const result = validatePlan(idle, { trainee: "me" });
  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.plan.schedule[3], ["B"]);
  assert.deepEqual(result.plan.schedule, { 1: ["A"], 3: ["B"] });
  assert.ok(result.warnings.some((text) => text.includes("课「C」")));
});

test("计划：按日期取课，跨过休息日，计划期外有说明", () => {
  const plan = sample.samplePlan();
  assert.equal(fmtDate(nextSession(plan, TODAY).date), "2026-12-14");
  assert.equal(nextSession(plan, TODAY).weekIndex, 5);
  assert.equal(fmtDate(nextSession(plan, new Date(2026, 10, 15)).date), "2026-11-16");
  assert.equal(nextSession(plan, new Date(2026, 11, 14)).daysAhead, 0);
  assert.equal(fmtDate(nextSession(plan, new Date(2026, 11, 15)).date), "2026-12-16");
  assert.equal(nextSession(plan, new Date(2027, 0, 11)), null);
  const plank = lastPerformance(sample.sampleLogs(), "平板支撑");
  assert.equal(plank.date, "2026-12-07");
  assert.deepEqual(plank.sets.map((item) => item.reps), [45, 40, 40]);
  assert.equal(lastPerformance(sample.sampleLogs(), "哑铃卧推").date, "2026-12-07");
  assert.equal(lastPerformance([{ date: "2026-12-01", status: "取消", exercises: [{ exercise: "深蹲", sets: [{ reps: 5 }] }] }], "深蹲"), null);
  assert.equal(lastPerformance([{ date: "2026-12-01", exercises: [{ exercise: "深蹲", sets: [{ weight: 0, reps: 0 }] }] }], "深蹲"), null);
  const swapped = [{ date: "2026-12-10", exercises: [{ exercise: "哑铃地板卧推", planExercise: "哑铃卧推", sets: [{ weight: 20, reps: 8 }] }] }];
  assert.equal(lastPerformance(swapped, "哑铃卧推").name, "哑铃地板卧推");
  assert.equal(lastPerformance(swapped, "哑铃卧推").sets[0].weight, 20);
});

test("建议负荷：双进阶在次数到顶且自觉用力达标时才加重", () => {
  const first = suggest(ITEM, SESSION, null, 0);
  assert.equal(first.load, 16);
  assert.match(first.reason, /还没有这个动作的记录/);
  const up = suggest(ITEM, SESSION, last([set(12, 8), set(12, 8), set(12, 8)]), 0);
  assert.equal(up.load, 20);
  assert.equal(up.reps, 8);
  assert.match(up.reason, /这次加 2\.5 公斤/);
  const tired = suggest(ITEM, SESSION, last([set(12, 9), set(12, 9), set(12, 9)]), 0);
  assert.equal(tired.load, 17.5);
  assert.match(tired.reason, /超过了目标 8/);
  const fewer = suggest(ITEM, SESSION, last([set(10, 8), set(10, 8), set(9, 8)]), 0);
  assert.equal(fewer.load, 17.5);
  assert.match(fewer.reason, /多做 1 次/);
  const short = suggest(ITEM, SESSION, last([set(12, 8), set(12, 8)]), 0);
  assert.equal(short.load, 17.5);
  assert.match(short.reason, /先把组数做齐/);
  const overload = suggest(ITEM, SESSION, last([set(10, 10), set(10, 10), set(10, 10)]), 0);
  assert.equal(overload.load, 15);
  assert.match(overload.reason, /退一档/);
  const lower = suggest({ ...ITEM, exercise: "罗马尼亚硬拉", pattern: "下肢拉" }, SESSION, last([set(12, 7), set(12, 7), set(12, 7)]), 0);
  assert.equal(lower.load, 22.5);
  assert.equal(suggest(ITEM, { ...SESSION, increment: 1 }, last([set(12, 8), set(12, 8), set(12, 8)]), 0).load, 18.5);
  assert.equal(suggest(ITEM, { ...SESSION, increment: 1 }, null, 0).modeName, "双进阶");
});

test("建议负荷：线性、按百分比、自重、手动", () => {
  const done = last([set(8, 7), set(8, 7), set(8, 7)]);
  assert.equal(suggest({ ...ITEM, progression: "linear" }, SESSION, done, 0).load, 20);
  assert.equal(suggest({ ...ITEM, progression: "linear" }, SESSION, last([set(7, 7), set(7, 7), set(7, 7)]), 0).load, 17.5);
  const percent = { ...ITEM, progression: "percent", percent: 80, reps: 5, load: null };
  assert.equal(suggest(percent, SESSION, done, 70).load, 55);
  assert.match(suggest(percent, SESSION, done, 0).reason, /还没有这个动作的推算 1RM/);
  const pull = { exercise: "引体向上", sets: 3, reps: "8-12", load: null, next: "负重引体向上" };
  assert.match(suggest(pull, SESSION, last([{ reps: 12 }, { reps: 12 }, { reps: 12 }]), 0).reason, /进阶到「负重引体向上」/);
  assert.match(suggest(pull, SESSION, last([{ reps: 10 }, { reps: 10 }]), 0).reason, /多做 1 次/);
  assert.match(suggest({ ...ITEM, progression: "manual" }, SESSION, done, 0).reason, /没有设自动进阶规则/);
  assert.match(suggest({ ...ITEM, progression: "unknown" }, SESSION, done, 0).reason, /没有设自动进阶规则/);
  assert.match(suggest({ ...ITEM, reps: "40秒", load: null }, SESSION, last([{ reps: 45 }, { reps: 40 }]), 0).reason, /每组至少 40 秒，已到计划时长的上限/);
});

test("建议负荷：有氧强度换成心率范围", () => {
  assert.equal(hrRangeFor({ intensity: "中等" }, ZONES), "110–133");
  assert.equal(hrRangeFor({ zone: "Z2" }, ZONES), "134–147");
  assert.equal(hrRangeFor({ intensity: "高" }, ZONES), "134–170");
  assert.equal(hrRangeFor({ intensity: "随意" }, ZONES), null);
  assert.equal(hrRangeFor({ intensity: "中等" }, null), null);
});

// ---------- 统计 ----------

test("统计：本周的课次、依从率、训练量和有氧时长", () => {
  const ctx = context();
  const totals = weekTotals(ctx.plan, ctx.logs, W50, { asOf: TODAY, zones: ZONES });
  assert.equal(totals.planned, 3);
  assert.equal(totals.done, 2);
  assert.equal(totals.partial, 1);
  assert.equal(totals.extra, 1);
  assert.equal(totals.cancelled, 0);
  assert.equal(totals.minutes, 118);
  assert.equal(adherence(totals), 0.5);
  assert.equal(tonnageOf(totals), 2086);
  assert.equal(totals.cardio.minutes, 75);
  assert.deepEqual(Object.fromEntries(totals.cardio.byIntensity), { 中等: 35, 低: 40 });
  assert.deepEqual(Object.fromEntries(totals.patterns), { 下肢推: 3, 水平推: 3, 水平拉: 3, 下肢拉: 3, 核心: 3 });
});

test("统计：还没到的安排日不算进计划数", () => {
  const ctx = context();
  const midWeek = weekTotals(ctx.plan, ctx.logs, W50, { asOf: new Date(2026, 11, 9), zones: null });
  assert.equal(midWeek.planned, 2);
  assert.equal(midWeek.upcoming, 1);
  assert.equal(adherence(midWeek), 0.75);
  assert.equal(adherence({ planned: 0, done: 3, donePlanned: 0, partialPlanned: 0 }), null);
  assert.equal(adherence({ planned: 2, done: 9, donePlanned: 9, partialPlanned: 0 }), 1);
  assert.equal(weekTotals(null, [], W50, { asOf: TODAY }).planned, 0);
});

test("统计：个人纪录只用 12 次及以下的组，趋势只给练满 3 次的动作", () => {
  const byName = Object.fromEntries(personalRecords(sample.sampleLogs()).map((rec) => [rec.exercise, rec]));
  assert.equal(byName["高位下拉"].bestE1rm.e1rm, 43.3);
  assert.equal(byName["臀桥"].bestE1rm.e1rm, 28);
  assert.equal(byName["臀桥"].bestReps.reps, 15);
  assert.equal(byName["哑铃卧推"].bestWeight.reps, 12);
  assert.equal(byName["哑铃卧推"].sessions, 4);
  assert.equal(byName["平板支撑"].bestE1rm, null);
  const series = e1rmSeries(sample.sampleLogs());
  assert.ok(series.every((item) => item.points.length >= 3));
  assert.equal(series.find((item) => item.exercise === "高脚杯深蹲").points.length, 4);
  assert.equal(e1rmSeries([]).length, 0);
  assert.equal(personalRecords([]).length, 0);
});

test("统计：体重趋势、体能测试、连续达标", () => {
  assert.equal(Math.round(slope([[0, 82], [1, 81.4], [2, 81], [3, 80.6]]) * 100), -46);
  assert.equal(slope([[0, 80], [1, 80], [2, 80]]), 0);
  assert.equal(Math.round(slope([[0, 1], [1, 3], [2, 5]]) * 100), 200);
  assert.equal(slope([[0, 82], [1, 81]]), null);
  assert.equal(slope([[0, 82], [0, 81], [0, 80]]), null);
  const tests = latestTests(sample.sampleTests(), "2026-12-13");
  assert.equal(tests.find((item) => item.metric === "30 秒坐站").latest.value, 17);
  assert.equal(tests.find((item) => item.metric === "30 秒坐站").previous.value, 14);
  assert.equal(latestTests(sample.sampleTests(), "2026-12-01").length, 2);
  assert.equal(latestTests([], null).length, 0);
  const ctx = context();
  assert.equal(streak({ ...ctx, week: W50, asOf: TODAY }), 1);
  assert.equal(streak({ ...ctx, week: W50, asOf: new Date(2026, 11, 6) }), 1);
  assert.equal(streak({ ...ctx, week: W48, asOf: TODAY }), 0);
  assert.equal(streak({ ...ctx, plan: null, week: W50, asOf: TODAY }), 4);
  assert.equal(streak({ ...ctx, plan: null, logs: [], week: W50, asOf: TODAY }), 0);
});

test("统计：一周的完整结果与提示", () => {
  const stats = weekStats({ ...context(), week: W50, asOf: TODAY });
  assert.equal(stats.planned, 3);
  assert.equal(stats.adherence, 0.5);
  assert.equal(stats.streak, 1);
  assert.equal(stats.finished, true);
  assert.equal(stats.unlogged.length, 1);
  assert.equal(stats.unlogged[0].date, "2026-12-12");
  assert.equal(stats.strength[0].exercise, "哑铃罗马尼亚硬拉");
  assert.equal(stats.strength[0].best.e1rm, 30);
  assert.equal(stats.strength[0].rpeCount, 3);
  assert.equal(stats.body.latest.value, 80.2);
  assert.equal(stats.body.meanWeek, 80.2);
  assert.equal(stats.body.meanBefore, 80.6);
  assert.equal(stats.body.slopePerWeek, -0.42);
  assert.equal(stats.body.points4w, 4);
  assert.equal(stats.body.changeSinceFirst, -1.8);
  assert.equal(stats.body.waistFirst.value, 94);
  assert.equal(stats.recovery.sleepHours.mean, 6.4);
  assert.equal(stats.recovery.restingHr.mean, 67.5);
  assert.equal(stats.restingBaseline, 62);
  assert.equal(stats.pain.length, 2);
  assert.equal(stats.newRecords.length, 2);
  assert.equal(stats.tests.find((item) => item.metric === "平板支撑").latest.value, 70);
  const texts = stats.flags.map((flag) => flag.text).join("\n");
  assert.match(texts, /还没有记录/);
  assert.match(texts, /「右膝」在近两周出现了 2 次疼痛/);
  assert.match(texts, /安静心率平均 67\.5/);
  assert.match(texts, /平均睡眠 6\.4 小时/);
  assert.ok(stats.flags.every((flag) => flag.level !== "先处理"));
});

test("统计：没有计划、计划到期、完成不到一半、加量过快", () => {
  const ctx = context();
  assert.match(weekStats({ ...ctx, plan: null, week: W50 }).flags[0].text, /还没有安装计划/);
  const late = weekStats({ ...ctx, week: weekFromLabel("2027-W08") });
  assert.equal(late.planned, 0);
  assert.ok(late.flags.some((flag) => /到期/.test(flag.text)));
  const lazy = weekStats({ ...ctx, logs: ctx.logs.filter((entry) => entry.date !== "2026-12-09"), week: W50 });
  assert.ok(lazy.flags.some((flag) => /完成不到一半/.test(flag.text)));
  const extra = { date: "2026-12-12", status: "完成", minutes: 60, exercises: [{ exercise: "腿举", sets: [{ weight: 150, reps: 10 }, { weight: 150, reps: 10 }, { weight: 150, reps: 10 }, { weight: 150, reps: 10 }] }] };
  const spike = weekStats({ ...ctx, logs: [...ctx.logs, extra], week: W50 });
  assert.ok(spike.flags.some((flag) => /力量训练量[\s\S]*加量偏快/.test(flag.text)));
  assert.equal(spike.unlogged.length, 0);
  assert.equal(spike.patterns["未归类"], 4);
  const cardioSpike = { date: "2026-12-12", status: "完成", minutes: 200, cardio: [{ modality: "骑行", minutes: 200, intensity: "中等" }] };
  assert.ok(weekStats({ ...ctx, logs: [...ctx.logs, cardioSpike], week: W50 }).flags.some((flag) => /有氧时长[\s\S]*加量偏快/.test(flag.text)));
  const hurt = { date: "2026-12-12", status: "完成", minutes: 30, pain: [{ level: 6, location: "左肩" }], cardio: [{ modality: "快走", minutes: 30 }] };
  const flags = weekStats({ ...ctx, logs: [...ctx.logs, hurt], week: W50 }).flags.map((flag) => flag.text).join("\n");
  assert.match(flags, /「左肩」疼痛达到 6\/10/);
});

test("统计：体重趋势与目标相反、下降过快、酸痛偏高时给出提示", () => {
  const ctx = context();
  const rising = sample.sampleCheckins().map((item, index, all) => (item.weight ? { ...item, weight: 80 + index } : item));
  const up = weekStats({ ...ctx, checkins: rising, week: W50 }).flags.map((flag) => flag.text).join("\n");
  assert.match(up, /和减脂目标相反/);
  const gaining = weekStats({ ...ctx, profile: { ...PROFILE, goal: "增肌" }, week: W50 }).flags.map((flag) => flag.text).join("\n");
  assert.match(gaining, /体重基本没有上升/);
  const fast = weekStats({ ...ctx, checkins: ctx.checkins.map((item) => (item.weight ? { ...item, weight: item.weight - 2 } : item)), week: W50 }).flags.map((flag) => flag.text).join("\n");
  assert.doesNotMatch(fast, /偏快/);
  const crash = [{ date: "2026-11-22", weight: 82 }, { date: "2026-11-29", weight: 80.8 }, { date: "2026-12-06", weight: 79.6 }, { date: "2026-12-12", weight: 78.4 }];
  const dropping = weekStats({ ...ctx, checkins: crash, week: W50 }).flags.map((flag) => flag.text).join("\n");
  assert.match(dropping, /偏快/);
  assert.doesNotMatch(dropping, /和减脂目标相反/);
  const sore = sample.sampleCheckins().map((item) => ({ ...item, soreness: 7 }));
  assert.match(weekStats({ ...ctx, checkins: sore, week: W50 }).flags.map((flag) => flag.text).join("\n"), /肌肉酸痛平均 7\/10/);
  const teen = weekStats({ ...ctx, profile: { ...PROFILE, age: 14 }, checkins: sore, week: W50 }).flags.map((flag) => flag.text).join("\n");
  assert.doesNotMatch(teen, /成人建议的 7 小时/);
});

// ---------- 命令行 ----------

test("命令行：建档、评估、推算 1RM", () => {
  const init = ok(run(["init", "me", "--name", "张三", "--age", "36", "--sex", "男", "--height", "175", "--weight", "82", "--waist", "94", "--rhr", "62", "--goal", "减脂", "--experience", "新手", "--days", "3", "--minutes", "60", "--equipment", "哑铃，弹力带", "--venue", "家里", "--populations", "久坐办公族", "--injuries", "右膝曾有不适", "--target-weight", "78", "--clearance", "yes", "--rm-weight", "60", "--rm-reps", "5"]));
  assert.match(init.stdout, /已建档/);
  assert.match(init.stdout, /Epley 公式 70 千克，Brzycki 公式 67\.5 千克/);
  assert.match(init.stdout, /下一步：把计划写成 JSON/);
  const saved = readJson(join(dataOf("me"), "profile.json"));
  assert.equal(saved.age, 36);
  assert.equal(saved.heightCm, 175);
  assert.deepEqual(saved.equipment, ["哑铃", "弹力带"]);
  assert.equal(saved.clearance, true);
  assert.equal(saved.targetWeight, 78);
  assert.equal(saved.sessionMinutes, 60);
  assert.match(ok(run(["init", "me", "--weight", "81.5"])).stdout, /已更新档案/);
  assert.equal(readJson(join(dataOf("me"), "profile.json")).weightKg, 81.5);
  const assessed = jsonOf(run(["--json", "assess", "--age", "36", "--sex", "男", "--height", "175", "--weight", "82", "--rhr", "62"]));
  assert.equal(assessed.assessment.body.bmi, 26.8);
  assert.deepEqual(assessed.assessment.hr.moderate, [110, 133]);
  assert.equal(assessed.rm, null);
  assert.equal(jsonOf(run(["assess", "--json", "--rm-weight", "60", "--rm-reps", "5"])).rm.epley, 70);
  assert.match(run(["init", "张三"]).stderr, /档案编号/);
  assert.match(run(["init", "brandnew"]).stderr, /至少给几项信息/);
  assert.match(run(["profile", "nobody"]).stderr, /没有找到档案/);
  assert.match(run(["profile", "me"]).stderr, /没有给要更新的内容/);
  assert.match(run(["init", "me", "--age", "abc"]).stderr, /年龄应是数字/);
  assert.match(run(["init", "me", "--clearance", "也许"]).stderr, /clearance 填 yes 或 no/);
  assert.equal(existsSync(join(dataOf("me"), "profile.json.tmp-1")), false);
});

test("命令行：安装计划，再装一次时版本加一并归档", () => {
  const paths = writeSample(INPUT);
  const first = ok(run(["plan", "me", paths.plan]));
  assert.match(first.stdout, /第 1 版/);
  assert.match(first.stdout, /到 2027-01-10/);
  const installed = readJson(join(dataOf("me"), "plan.json"));
  assert.equal(installed.version, 1);
  assert.equal(installed.trainee, "me");
  assert.match(ok(run(["plan", "me", paths.plan])).stdout, /第 2 版/);
  assert.deepEqual(readdirSync(join(dataOf("me"), "plans")), ["plan-v1-2026-12-13.json"]);
  const bad = join(INPUT, "bad-plan.json");
  writeFileSync(bad, JSON.stringify({ ...sample.samplePlan(), start: "2026-12-15", schedule: { 1: ["Q"] } }));
  const failed = run(["plan", "me", bad]);
  assert.notEqual(failed.status, 0);
  assert.match(failed.stderr, /2 处问题/);
  assert.match(failed.stderr, /应是周一/);
  assert.match(failed.stderr, /课「Q」/);
  assert.equal(readJson(join(dataOf("me"), "plan.json")).version, 2);
  assert.match(run(["plan", "me", join(INPUT, "nope.json")]).stderr, /计划文件不存在/);
  assert.match(run(["plan", "nobody", paths.plan]).stderr, /没有找到档案/);
});

test("命令行：记录训练、打卡、测试；重复记录被拒绝，--force 可以放行", () => {
  const paths = writeSample(INPUT);
  const logged = ok(run(["log", "me", paths.logs]));
  assert.equal(logged.stdout.split("\n").filter((line) => line.startsWith("已记录")).length, 12);
  assert.match(logged.stdout, /依从率 50%/);
  assert.match(logged.stdout, /连续达标 1 周/);
  ok(run(["checkin", "me", paths.checkins]));
  ok(run(["test", "me", paths.tests]));
  const dup = run(["log", "me", paths.logs]);
  assert.notEqual(dup.status, 0);
  assert.match(dup.stderr, /已经有一条相同的训练记录/);
  const one = join(INPUT, "one.json");
  writeFileSync(one, JSON.stringify({ date: "2026-12-13", exercises: [{ exercise: "靠墙静蹲", sets: [{ reps: 60 }] }], minutes: 5, status: "完成" }));
  assert.equal(ok(run(["log", "me", one, "--force"])).status, 0);
  assert.match(run(["log", "me", one]).stderr, /已经有一条相同的训练记录/);
  const check = join(INPUT, "check.json");
  writeFileSync(check, JSON.stringify({ date: "2026-12-13", weight: 80.2 }));
  ok(run(["checkin", "me", check]));
  assert.match(run(["checkin", "me", check]).stderr, /相同的身体打卡/);
  const bad = join(INPUT, "bad.json");
  writeFileSync(bad, JSON.stringify({ date: "2026-02-30" }));
  assert.match(run(["log", "me", bad]).stderr, /不是真实存在的日期/);
  assert.match(run(["log", "me"]).stderr, /缺少训练记录文件的路径/);
  const noName = join(INPUT, "no-name.json");
  writeFileSync(noName, JSON.stringify({ date: "2026-12-13", exercises: [{ sets: [10] }] }));
  assert.match(run(["log", "me", noName]).stderr, /缺少动作名称/);
  assert.match(run(["log", "me", INPUT]).stderr, /JSON/);
  const hurt = join(INPUT, "hurt.json");
  writeFileSync(hurt, JSON.stringify({ date: "2026-12-13", minutes: 10, pain: [{ level: 5, location: "右膝" }] }));
  assert.match(ok(run(["log", "me", hurt, "--force"])).stdout, /注意：2026-12-13 的疼痛达到 右膝 5\/10/);
});

test("命令行：今天练什么，含上次的和建议的负荷", () => {
  const data = jrun(["today", "me", "--date", "2026-12-14"]);
  assert.equal(data.weekIndex, 5);
  assert.equal(data.sessions.length, 1);
  const items = Object.fromEntries(data.sessions[0].items.map((item) => [item.exercise, item]));
  assert.equal(items["高脚杯深蹲"].load, 14);
  assert.equal(items["哑铃卧推"].load, 20);
  assert.equal(items["哑铃罗马尼亚硬拉"].load, 22.5);
  assert.match(items["平板支撑"].reason, /长杠杆平板支撑/);
  assert.match(items["快走"].reason, /心率 110–133/);
  assert.equal(items["快走"].last, "2026-12-13：40 分钟");
  const text = ok(run(["today", "me", "--date", "2026-12-14"])).stdout;
  assert.match(text, /这次加 2\.5 公斤/);
  assert.match(text, /右膝曾有不适/);
  assert.match(text, /45 秒，40 秒，40 秒/);
  assert.match(text, /3 组 × 每侧 10-12 次/);
  assert.match(text, /热身：5 分钟快走/);
  assert.match(ok(run(["today", "me"])).stdout, /这天没有安排\s+下一节课在 2026-12-14/);
  assert.match(ok(run(["today", "me", "--date", "2026-12-18"])).stdout, /下一节课在 2026-12-19/);
  assert.match(ok(run(["today", "me", "--date", "2026-11-01"])).stdout, /还没开始/);
  assert.match(ok(run(["today", "me", "--date", "2027-02-01"])).stdout, /计划已在 2027-01-10 结束/);
  assert.match(run(["today", "me", "--date", "昨天"]).stderr, /日期 --date应写成/);
  const wednesday = jsonOf(run(["--json", "today", "me", "--date", "2026-12-16"]));
  assert.equal(wednesday.sessions[0].name, "有氧与核心");
  assert.match(wednesday.sessions[0].items[0].planned, /心率 110–133/);
});

test("命令行：本周统计与过去某一周", () => {
  const stats = jrun(["status", "me"]);
  assert.equal(stats.week, "2026-W50");
  assert.equal(stats.planned, 3);
  assert.equal(stats.adherence, 0.5);
  assert.equal(stats.streak, 1);
  assert.equal(stats.done, 4);
  assert.equal(stats.extra, 3);
  assert.deepEqual(stats.cardio.byIntensity, { 中等: 35, 低: 40 });
  assert.deepEqual(stats.flags.map((flag) => flag.level), ["提示", "注意", "注意", "注意", "注意"]);
  const text = ok(run(["status", "me"])).stdout;
  assert.match(text, /12-12 周六：全身力量 C，未记录/);
  assert.match(text, /步数：本周平均 7200（6 次）。/);
  assert.match(text, /本周平均 80\.2 千克，上周平均 80\.6 千克/);
  const past = jsonOf(run(["--json", "status", "me", "--week", "2026-W48"]));
  assert.equal(past.planned, 3);
  assert.equal(past.done, 2);
  assert.equal(past.cancelled, 1);
  assert.equal(past.adherence, 0.667);
  assert.equal(past.tonnage, 4436);
  assert.deepEqual(past.flags, []);
  assert.match(run(["status", "me", "--week", "2026-W99"]).stderr, /不是一个有效的周/);
});

test("命令行：个人纪录、周报、看板", () => {
  const prs = jrun(["pr", "me"]);
  assert.equal(prs.find((rec) => rec.exercise === "高位下拉").bestE1rm.e1rm, 43.3);
  assert.match(ok(run(["pr", "me"])).stdout, /不是让你去试举的重量/);
  ok(run(["report", "me", "--note-file", join(INPUT, "note.md")]));
  const reportPath = join(dataOf("me"), "reports", "2026-W50-weekly.md");
  assert.ok(existsSync(reportPath));
  const markdown = readFileSync(reportPath, "utf8");
  for (const part of ["# 训练周报：张三（me） · 2026-W50", "| 依从率 | 50% | 100% |", "| 中等 | 35 分钟 |", "| 30 秒坐站 | 17 次（12-12） | 14 次（11-15） | +3 |", "## 九、提示", "## 十、教练点评与下周安排", "周三的课把核心部分补齐", "| 取消 | 0 次 | 0 次 |", "| 12-13 周日 | 没有安排 |"]) {
    assert.ok(markdown.includes(part), part);
  }
  assert.doesNotMatch(markdown, /NaN|undefined/);
  assert.match(ok(run(["report", "me", "--out", join(OTHER, "plain.md")])).stdout, /已生成/);
  assert.doesNotMatch(readFileSync(join(OTHER, "plain.md"), "utf8"), /## 十、教练点评与下周安排/);
  assert.match(ok(run(["report", "me", "--out", join(OTHER, "plain.md")])).stdout, /已更新/);
  assert.match(run(["report", "me", "--note-file", join(INPUT, "missing.md")]).stderr, /找不到点评文件/);
  ok(run(["dashboard", "me"]));
  const html = readFileSync(join(dataOf("me"), "dashboard.html"), "utf8");
  assert.match(html, /<html lang="zh-CN">/);
  assert.ok((html.match(/<svg /g) || []).length >= 5);
  assert.match(html, /张三的训练进度看板/);
  assert.match(html, /每周课次（近 4 周）/);
  assert.match(html, /近 4 周依从率/);
  assert.doesNotMatch(html, /NaN|undefined|\[object Object\]/);
  assert.doesNotMatch(html, /<script/i);
  assert.doesNotMatch(html, /https?:\/\//);
});

test("命令行：空档案也能生成周报和看板", () => {
  ok(run(["init", "empty", "--name", "新同学", "--age", "28"]));
  const stats = jrun(["status", "empty"]);
  assert.equal(stats.done, 0);
  assert.equal(stats.adherence, null);
  assert.match(stats.flags[0].text, /还没有安装计划/);
  ok(run(["report", "empty"]));
  ok(run(["dashboard", "empty"]));
  const html = readFileSync(join(dataOf("empty"), "dashboard.html"), "utf8");
  assert.match(html, /还没有安装计划/);
  assert.match(html, /还没有训练记录/);
  assert.match(ok(run(["pr", "empty"])).stdout, /算不出个人纪录/);
  assert.match(run(["today", "empty"]).stderr, /还没有安装计划/);
  assert.match(ok(run(["entries", "empty"])).stdout, /还没有训练记录/);
});

test("命令行：姓名里的 HTML 被转义", () => {
  ok(run(["init", "xss", "--name", "<b>张三</b>"]));
  ok(run(["dashboard", "xss"]));
  const html = readFileSync(join(dataOf("xss"), "dashboard.html"), "utf8");
  assert.ok(html.includes("&lt;b&gt;张三&lt;/b&gt;"));
  assert.equal(html.includes("<b>张三</b>"), false);
});

test("命令行：列出记录、删除记录、校验", () => {
  const entries = ok(run(["entries", "me", "--last", "3"])).stdout;
  assert.match(entries, /训练记录（共 14 条，显示最后 3 条）/);
  assert.match(entries, /\| 12 \| 2026-12-13 \| 加练，自行加练：快走，40 分钟，有氧 40 分钟/);
  assert.match(entries, /\| 13 \| 2026-12-13 \| 完成，5 分钟，1 个动作 1 组/);
  assert.match(entries, /\| 14 \| 2026-12-13 \| 完成，10 分钟，疼痛 右膝 5\/10/);
  assert.match(ok(run(["entries", "me", "--kind", "test"])).stdout, /平板支撑 70 秒/);
  assert.match(ok(run(["entries", "me", "--kind", "checkin", "--last", "1"])).stdout, /\| 11 \| 2026-12-13 \| 体重 80\.2/);
  assert.match(run(["entries", "me", "--kind", "diary"]).stderr, /--kind 只能是/);
  assert.match(ok(run(["delete", "me", "log", "5"])).stdout, /第 5 条训练记录（2026-11-25）/);
  assert.equal(readFileSync(join(dataOf("me"), "log.jsonl"), "utf8").trim().split("\n").length, 13);
  assert.notEqual(run(["delete", "me", "log", "99"]).status, 0);
  assert.match(run(["delete", "me", "diary", "1"]).stderr, /第二个参数写 log、checkin 或 test/);
  assert.match(run(["delete", "me", "log", "x"]).stderr, /第三个参数是要删除的序号/);
  ok(run(["delete", "me", "checkin", "1"]));
  assert.match(ok(run(["check", "me"])).stdout, /全部通过：档案 1 份、计划 1 份、训练记录 13 条、打卡 10 条、测试 4 条。/);
  appendFileSync(join(dataOf("me"), "log.jsonl"), "{not json}\n", "utf8");
  const broken = run(["check", "me"]);
  assert.notEqual(broken.status, 0);
  assert.match(broken.stderr, /第 14 行不是合法的 JSON/);
  // 语法坏掉的行修掉，再放一条格式合法、内容不合规的记录：check 要列出问题并以非零状态退出。
  const logPath = join(dataOf("me"), "log.jsonl");
  writeFileSync(logPath, readFileSync(logPath, "utf8").replace("{not json}\n", ""), "utf8");
  appendFileSync(join(dataOf("me"), "tests.jsonl"), JSON.stringify({ date: "2026-11-20", metric: "坐站", value: "很多" }) + "\n", "utf8");
  const invalid = run(["check", "me"]);
  assert.notEqual(invalid.status, 0);
  assert.match(invalid.stdout, /发现 1 个问题/);
  assert.match(invalid.stdout, /测试第 5 条：.*成绩 value应是数字/);
  assert.equal(JSON.parse(run(["--json", "check", "me"]).stdout).ok, false);
  assert.equal(JSON.parse(run(["--json", "check", "empty"]).stdout).ok, true);
});

test("命令行：数据默认写到 CLAUDE_PROJECT_DIR，而不是当前目录", () => {
  const project = join(TMP, "project");
  mkdirSync(project, { recursive: true });
  ok(run(["init", "there", "--name", "甲", "--age", "30"], { root: null, env: { ...process.env, FITNESS_TODAY: "2026-12-13", CLAUDE_PROJECT_DIR: project } }));
  assert.ok(existsSync(join(project, "fitness", "profiles", "there", "profile.json")));
  assert.equal(existsSync(join(OTHER, "fitness")), false);
});

test("命令行：帮助、档案列表、不认识的命令和选项", () => {
  const help = ok(run(["help"])).stdout;
  for (const word of ["init", "assess", "profile", "plan", "log", "checkin", "test", "today", "status", "pr", "report", "dashboard", "entries", "delete", "check", "list"]) {
    assert.ok(help.includes(`\n  ${word} `), word);
  }
  assert.match(ok(run([])).stdout, /用法：node fitness\.mjs/);
  const listed = ok(run(["list"])).stdout;
  assert.match(listed, /\| me \| 张三 \| 减脂 \| 2026-12-13 \|/);
  assert.match(listed, /\| xss \| <b>张三<\/b> \|/);
  assert.deepEqual(jsonOf(run(["--json", "list"])).map((row) => row.id), ["empty", "me", "xss"]);
  const unknown = run(["frobnicate"]);
  assert.notEqual(unknown.status, 0);
  assert.match(unknown.stderr, /没有「frobnicate」这个命令/);
  const option = run(["init", "me", "--nope", "1"]);
  assert.notEqual(option.status, 0);
  assert.match(option.stderr, /选项不对/);
});

// ---------- 文件完整性 ----------

test("清单：名称与目录一致，技能目录里只有这一套文件", () => {
  const manifest = readJson(join(ROOT, ".zcode-plugin", "plugin.json"));
  assert.equal(manifest.name, NAME);
  assert.equal(manifest.name, ROOT.split(/[\\/]/).at(-1));
  assert.equal(manifest.description, manifest.description_i18n["zh-CN"]);
  assert.ok(manifest.description_i18n.en.length > 80);
  assert.match(manifest.version, /^\d+\.\d+\.\d+$/);
  assert.deepEqual(readdirSync(join(ROOT, "skills")), [NAME]);
  assert.deepEqual(readdirSync(ROOT).sort(), [".zcode-plugin", "README.md", "skills", "test"]);
  const skillText = readFileSync(join(SKILL, "SKILL.md"), "utf8");
  assert.match(skillText, new RegExp("^name: " + NAME + "$", "m"));
  for (const file of readdirSync(REFS)) assert.ok(skillText.includes("`" + file + "`"), "SKILL.md 的索引里没有列出 " + file);
  const junk = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (/\.tmp-|^~|^\.DS_Store$/.test(entry.name)) junk.push(path);
      if (entry.isDirectory()) walk(path);
    }
  };
  walk(ROOT);
  assert.deepEqual(junk, []);
});

test("参考文件：互相引用的文件名都存在，没有草稿标记，表格列数一致", () => {
  const draft = new RegExp("TO" + "DO|FIX" + "ME|```js\\r?\\n|Hmm|Wait,|Let me |I need to|待补充|XXX|YOUR_API_KEY|<your[-_ ]", "i");
  const files = [join(SKILL, "SKILL.md"), join(ROOT, "README.md"), ...readdirSync(REFS).map((file) => join(REFS, file))];
  for (const file of files) {
    const text = readFileSync(file, "utf8");
    assert.doesNotMatch(text, draft, file + " 里有残留的草稿标记");
    assert.equal(text.includes("\uFFFD"), false, file + " 里有乱码替换字符");
    assert.equal((text.match(/\u201c|\u201d/g) || []).length > 400, false, file + " 里出现了成片的弯引号");
    let pipes = null;
    for (const line of text.split("\n")) {
      if (!line.startsWith("|")) {
        pipes = null;
        continue;
      }
      const count = [...line].filter((ch) => ch === "|").length;
      if (pipes === null) pipes = count;
      assert.equal(count, pipes, file + " 的表格里有一行的列数不同：" + line);
    }
    for (const match of text.matchAll(/`([a-z-]+\.md)`/g)) {
      assert.ok(existsSync(join(REFS, match[1])), file + " 引用了不存在的 " + match[1]);
    }
  }
});

test("参考文件：JSON 示例都能解析，计划示例能通过校验并装进档案", () => {
  let total = 0;
  for (const file of readdirSync(REFS)) {
    const text = readFileSync(join(REFS, file), "utf8");
    for (const match of text.matchAll(/```json\r?\n([\s\S]*?)```/g)) {
      total += 1;
      assert.ok(typeof JSON.parse(match[1]) === "object", file + " 的 JSON 示例应是对象或数组");
    }
  }
  assert.ok(total >= 6, "参考文件里的 JSON 示例太少：" + total);
  const model = readFileSync(join(REFS, "tracking-model.md"), "utf8");
  const start = model.indexOf("```json", model.indexOf("完整示例"));
  const plan = JSON.parse(model.slice(start + 7, model.indexOf("```", start + 7)).trim());
  const { errors, warnings } = validatePlan(plan, { trainee: "me" });
  assert.deepEqual(errors, []);
  assert.deepEqual(warnings, []);
  ok(run(["init", "docexample", "--age", "40"]));
  const file = join(INPUT, "doc-plan.json");
  writeFileSync(file, JSON.stringify(plan));
  assert.match(ok(run(["plan", "docexample", file])).stdout, /第 1 版/);
});

test("参考文件：脚本说明里的命令名和选项名都真实存在", () => {
  const guide = readFileSync(join(REFS, "scripts-guide.md"), "utf8");
  const cli = readFileSync(CLI, "utf8");
  for (const match of guide.matchAll(/fitness\.mjs ([a-z][a-z-]*)/g)) {
    assert.ok(cli.includes(`\n  ${match[1]}: `), "命令 " + match[1] + " 不存在");
  }
  // 「node --test」是 Node 自己的参数，不是脚本的选项。
  for (const match of guide.replace(/node --test /g, "node ").matchAll(/(--[a-z][a-z-]*)/g)) {
    const key = match[1].slice(2);
    const plain = ["\n  ", key, ": { type"].join("");
    const quoted = ["\n  ", String.fromCharCode(34), key, String.fromCharCode(34), ": { type"].join("");
    assert.ok(cli.includes(plain) || cli.includes(quoted), "选项 " + match[1] + " 不存在");
  }
  const evidence = readFileSync(join(REFS, "evidence-and-verification.md"), "utf8");
  assert.match(evidence, /编写时核对过/);
  assert.match(evidence, /未能核对|未核对/);
});

test("清单：登记在本地市场里，描述与清单一致", () => {
  const market = join(ROOT, "..", "marketplace.json");
  if (!existsSync(market)) return;
  const entry = JSON.parse(readFileSync(market, "utf8")).plugins.find((item) => item.name === NAME);
  if (!entry) return;
  const manifest = readJson(join(ROOT, ".zcode-plugin", "plugin.json"));
  assert.equal(entry.version, manifest.version);
  assert.equal(entry.description, manifest.description);
  assert.equal(entry.description_i18n["zh-CN"], manifest.description_i18n["zh-CN"]);
  assert.equal(entry.description_i18n.en, manifest.description_i18n.en);
  assert.equal(entry.source, "./" + NAME);
});
