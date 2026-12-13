import test from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import {
  EXCHANGE_ITEMS, EXCHANGE_GROUPS, EXCHANGE_BY_ID, FOOD_ALIASES, findFood, estimateTdee, ENERGY_REQUIREMENT,
  ACTIVITY_PRESETS, MET_TABLE, MET_BY_ID, metClass, bmiClass, waistClass, BMR_FORMULAS, LIMITS,
} from "../skills/fitness-nutrition-coach/scripts/lib/exchange-data.mjs";
import { EXERCISES, EX_BY_ID, CANDIDATES, FALLBACK, TEMPLATES, scheduleCodes, WEEKDAYS, VOLUME_BANDS } from "../skills/fitness-nutrition-coach/scripts/lib/exercise-data.mjs";
import { GOALS, lossBand, gainBand } from "../skills/fitness-nutrition-coach/scripts/lib/goal-data.mjs";
import { parseArgs, mdTable, upsertJsonl, readJsonl, startOfWeek, slope, saveTargets, readTargets, parseDate } from "../skills/fitness-nutrition-coach/scripts/lib/cli.mjs";
import { write, tmp, near } from "./helpers.mjs";

test("交换表每份 90 千卡，三大营养素的能量对得上", () => {
  for (const it of EXCHANGE_ITEMS) {
    assert.equal(it.kcal, 90, it.name);
    const e = 4 * it.protein + 9 * it.fat + 4 * it.carb;
    // 官方表里每份标 90 千卡，按营养素折算会有出入（干蘑菇 30 克一份，折算 101.6），只要求大体对得上
    assert.ok(e >= 78 && e <= 105, `${it.name} 的营养素折算能量是 ${e}`);
  }
});

test("交换表照录了官方附录 2 的 47 个条目，外加 1 个烹调油", () => {
  const official = EXCHANGE_ITEMS.filter((it) => it.group !== "oil");
  assert.equal(official.length, 47);
  assert.equal(new Set(EXCHANGE_ITEMS.map((it) => it.id)).size, EXCHANGE_ITEMS.length);
  assert.deepEqual(EXCHANGE_GROUPS.map((g) => g.id), ["grain", "veg", "fruit", "protein", "nut", "soy_dairy", "oil"]);
  assert.equal(EXCHANGE_BY_ID["rice-cooked"].grams, 75);
  assert.equal(EXCHANGE_BY_ID["beef-lean"].protein, 16);
  assert.equal(EXCHANGE_BY_ID["milk-skim"].grams, 265);
  assert.equal(EXCHANGE_BY_ID.fish.protein, 13.7);
});

test("别名都指向存在的条目，常见叫法查得到", () => {
  for (const [name, id] of Object.entries(FOOD_ALIASES)) assert.ok(EXCHANGE_BY_ID[id], `${name} 指向不存在的 ${id}`);
  assert.equal(findFood("馒头").id, "noodle-bread");
  assert.equal(findFood("燕麦片").id, "whole-grain");
  assert.equal(findFood("植物油").id, "oil");
  assert.equal(findFood("玉米粒").id, "whole-grain"); // 官方举例里的写法
  assert.equal(findFood("鸡蛋").id, "egg");
  assert.equal(findFood("全脂牛奶").id, "milk");
  assert.equal(findFood("瘦肉"), null, "拿不准归哪一类的叫法故意不收");
  assert.equal(findFood("蛋清"), null);
  assert.equal(findFood("可乐"), null);
  assert.equal(findFood(""), null);
});

test("官方“食物举例”里三个字以上的食物都能按例子查到本条目", () => {
  for (const it of EXCHANGE_ITEMS) {
    for (const raw of it.examples.split("\u3001")) {
      const k = raw.replace(/\uff08.*$/, "").replace(/\u7b49$/, "").trim();
      if (k.length < 3 || /\u5e38\u89c1|\u6240\u6709|\uff09/.test(k) || FOOD_ALIASES[k]) continue;
      assert.equal((findFood(k) || {}).id, it.id, `${it.name} 的举例“${k}”`);
    }
  }
  assert.equal(findFood("罐头类制品"), null, "括号里的话不该被当成食物");
  assert.equal(findFood("糖渍"), null);
});

test("体重和腰围按卫健委 2024 年版的界值判定", () => {
  assert.equal(bmiClass(18.49).label, "体重过低");
  assert.equal(bmiClass(18.5).label, "体重正常");
  assert.equal(bmiClass(23.99).label, "体重正常");
  assert.equal(bmiClass(24).label, "超重");
  assert.equal(bmiClass(27.99).label, "超重");
  assert.equal(bmiClass(28).label, "肥胖");
  assert.equal(waistClass("male", 84.9).label, "腰围未超标");
  assert.equal(waistClass("male", 85).label, "中心型肥胖前期");
  assert.equal(waistClass("male", 90).label, "中心型肥胖");
  assert.equal(waistClass("female", 79.9).label, "腰围未超标");
  assert.equal(waistClass("female", 80).label, "中心型肥胖前期");
  assert.equal(waistClass("female", 85).label, "中心型肥胖");
});

test("基础代谢公式和附录 6 的原文一致", () => {
  const hb = BMR_FORMULAS.hb;
  assert.ok(Math.abs(hb.male(66, 172, 30) - (66 + 13.7 * 66 + 5.0 * 172 - 6.8 * 30)) < 1e-9);
  assert.ok(Math.abs(hb.female(56, 158, 30) - (655 + 9.5 * 56 + 1.8 * 158 - 4.7 * 30)) < 1e-9);
  const msj = BMR_FORMULAS.msj;
  assert.ok(Math.abs(msj.male(66, 172, 30) - (10 * 66 + 6.25 * 172 - 5 * 30 + 5)) < 1e-9);
  assert.ok(Math.abs(msj.female(56, 158, 30) - (10 * 56 + 6.25 * 158 - 5 * 30 - 161)) < 1e-9);
  const e = estimateTdee({ sex: "male", age: 40, height: 172, weight: 82, activity: "low" });
  assert.equal(e.bmr, 66 + 13.7 * 82 + 5 * 172 - 6.8 * 40);
  assert.equal(e.activityKcal, 2 * 2.5 * 82);
  assert.ok(Math.abs(e.tdee - (e.nonActivityKcal + e.activityKcal) / 0.9) < 1e-9);
  assert.equal(estimateTdee({ sex: "male", age: 40, height: 172, weight: 82, activity: "nope" }), null);
});

test("三个活动水平的典型日能复现 DRIs 2023 的能量需要量（误差 2% 以内）", () => {
  const refs = [
    ["male", 66, 172, 30],
    ["female", 56, 158, 30],
  ];
  for (const [sex, weight, height, age] of refs) {
    for (const level of ["low", "moderate", "high"]) {
      const [lo, hi] = ENERGY_REQUIREMENT[sex][level];
      const { tdee } = estimateTdee({ sex, age, height, weight, activity: level });
      assert.ok(tdee >= lo * 0.98 && tdee <= hi * 1.02, `${sex} ${level}：算出 ${tdee.toFixed(0)}，官方区间 ${lo}~${hi}`);
    }
  }
});

test("MET 强度分级和官方表的数值", () => {
  assert.equal(metClass(1.5).code, "sed");
  assert.equal(metClass(1.6).code, "low");
  assert.equal(metClass(2.9).code, "low");
  assert.equal(metClass(3.0).code, "moderate");
  assert.equal(metClass(5.9).code, "moderate");
  assert.equal(metClass(6.0).code, "high");
  for (const [id, met] of [["walk-5", 3.8], ["walk-6", 5.2], ["run-7", 7.8], ["run-9", 9.1], ["rope", 10.2], ["yoga", 3.1], ["plank", 2.8], ["baduanjin", 3.2]]) {
    assert.equal(MET_BY_ID[id].met, met, id);
    assert.equal(MET_BY_ID[id].source, "csss", id);
  }
  assert.ok(MET_TABLE.filter((m) => m.source === "exp").every((m) => m.name), "经验取值的条目要带着名字");
  assert.equal(new Set(MET_TABLE.map((m) => m.id)).size, MET_TABLE.length);
});

test("膳食限量的官方数字", () => {
  assert.deepEqual([LIMITS.saltG, LIMITS.oilGeneral[0], LIMITS.oilGeneral[1], LIMITS.oilWeightLoss[0], LIMITS.oilWeightLoss[1]], [5, 25, 30, 20, 25]);
  assert.deepEqual([LIMITS.addedSugarMaxG, LIMITS.addedSugarBestG, LIMITS.alcoholG, LIMITS.alcoholKcalPerG], [50, 25, 15, 7]);
  assert.deepEqual(LIMITS.waterMl, { male: 1700, female: 1500 });
  assert.equal(LIMITS.fibreG, 25);
});

test("减重、增重的速度区间", () => {
  assert.deepEqual(lossBand(120), { lo: 0.5, hi: 1 });
  assert.ok(near(lossBand(55).lo, 0.275) && near(lossBand(55).hi, 0.55));
  assert.ok(near(gainBand(70).lo, 0.175) && near(gainBand(70).hi, 0.35));
  for (const g of Object.values(GOALS)) {
    assert.ok(g.protein[0] < g.protein[1], g.label);
    assert.ok(g.label);
  }
});

test("动作库：编号不重复，候选表和课表引用的动作都存在", () => {
  assert.ok(EXERCISES.length >= 70);
  assert.equal(new Set(EXERCISES.map((e) => e.id)).size, EXERCISES.length);
  for (const [pattern, ids] of Object.entries(CANDIDATES)) {
    assert.ok(ids.length, pattern);
    for (const id of ids) assert.ok(EX_BY_ID[id], `${pattern} 的候选 ${id} 不存在`);
    // 候选表的顺序是“偏好顺序”，不是严格的难度顺序：有负重的排在同类自重动作后面，所以不检查单调
    assert.ok(ids.some((id) => EX_BY_ID[id].lvl === 1), `${pattern} 至少要有一个新手能做的`);
  }
  for (const e of EXERCISES) {
    assert.ok(Array.isArray(e.primary) && e.primary.length, e.id);
    assert.ok(e.name && e.lvl >= 1 && e.lvl <= 3, e.id);
    assert.ok(["compound", "isolation", "core", "hold"].includes(e.kind), e.id);
    if (e.needsAny.length) assert.equal(e.needs.length, 0, e.id);
  }
  for (const [code, tpl] of Object.entries(TEMPLATES)) {
    for (const slot of tpl.slots) {
      assert.ok(CANDIDATES[slot.p] || CANDIDATES[FALLBACK[slot.p]], `${code} 的 ${slot.p} 没有候选动作`);
      assert.ok(["main", "assist", "accessory", "core"].includes(slot.role), `${code} 的角色 ${slot.role}`);
    }
    assert.ok(tpl.slots.some((s) => s.role === "main"), `${code} 没有主项`);
  }
  for (const [p, f] of Object.entries(FALLBACK)) assert.ok(CANDIDATES[f], `回退模式 ${f} 不存在`);
});

test("每周几次就排几节课，排出来的课都在模板里", () => {
  for (const goal of Object.keys(GOALS)) {
    for (const level of ["novice", "intermediate", "advanced"]) {
      for (const days of [1, 2, 3, 4, 5, 6]) {
        const codes = scheduleCodes(goal, level, days);
        assert.equal(codes.length, days, `${goal} ${level} ${days}`);
        assert.equal(WEEKDAYS[days].length, days);
        for (const c of codes) assert.ok(TEMPLATES[c], c);
      }
    }
    for (const level of ["novice", "intermediate", "advanced"]) assert.ok(VOLUME_BANDS[goal][level][0] < VOLUME_BANDS[goal][level][1]);
  }
  assert.deepEqual(scheduleCodes("fatloss", "novice", 3), ["full-A", "full-B", "full-A"]);
  assert.deepEqual(scheduleCodes("muscle", "intermediate", 3), ["full-A", "full-B", "full-C"]);
  assert.deepEqual(scheduleCodes("strength", "advanced", 4), ["upper-A", "lower-A", "upper-B", "lower-B"]);
  // 新手不管什么目标都用全身课 A、B；维持目标不管什么水平也是
  assert.deepEqual(scheduleCodes("muscle", "novice", 3), ["full-A", "full-B", "full-A"]);
  assert.deepEqual(scheduleCodes("strength", "novice", 3), ["full-A", "full-B", "full-A"]);
  assert.deepEqual(scheduleCodes("maintain", "advanced", 3), ["full-A", "full-B", "full-A"]);
  assert.deepEqual(scheduleCodes("strength", "intermediate", 3), ["full-A", "full-B", "full-C"]);
});

test("参数解析：开关不吃掉后面的内容，等号写法和重复参数都认", () => {
  assert.deepEqual(parseArgs(["week", "--json", "全身A"]), { _: ["week", "全身A"], json: true });
  assert.deepEqual(parseArgs(["add", "--date=2026-12-13", "--weight", "76.5"]), { _: ["add"], date: "2026-12-13", weight: "76.5" });
  assert.deepEqual(parseArgs(["workout", "--sets", "a=10x8", "--sets", "b=12"]), { _: ["workout"], sets: ["a=10x8", "b=12"] });
  assert.equal(parseArgs(["-h"]).help, true);
});

test("Markdown 表格：竖线转义、空数据给提示", () => {
  const md = mdTable(["a", "b"], [["x|y", "1"], ["z", "2"]]);
  assert.equal(md, "| a | b |\n| --- | --- |\n| x\\|y | 1 |\n| z | 2 |");
  assert.equal(mdTable(["a"], []), "（无数据）");
});

test("日期：周一是一周的开始，只认 YYYY-MM-DD", () => {
  assert.equal(startOfWeek(new Date(2026, 11, 13)).getDate(), 7); // 2026-12-13 是周日
  assert.equal(startOfWeek(new Date(2026, 11, 7)).getDate(), 7);
  assert.equal(parseDate("2026-12-13").getMonth(), 11);
  assert.equal(parseDate("2026-02-30"), null);
  assert.equal(parseDate("12/13"), null);
});

test("最小二乘斜率", () => {
  assert.ok(Math.abs(slope([[0, 80], [1, 79.9], [2, 79.8], [3, 79.7]]) + 0.1) < 1e-9);
  assert.equal(slope([[0, 80]]), null);
  assert.equal(slope([[0, 80], [0, 79]]), null);
});

test("JSONL 按日期去重写入，坏行不拖垮整次读取", () => {
  const p = join(tmp, "log.jsonl");
  upsertJsonl(p, { date: "2026-12-02", weight: 80 });
  upsertJsonl(p, { date: "2026-12-01", weight: 81 });
  upsertJsonl(p, { date: "2026-12-02", weight: 79.5 });
  const { rows } = readJsonl(p);
  assert.deepEqual(rows.map((r) => r.weight), [81, 79.5]);
  write("bad.jsonl", '{"date":"2026-12-01"}\nnot json\n{"date":"2026-12-02"}\n');
  const r = readJsonl(join(tmp, "bad.jsonl"));
  assert.equal(r.rows.length, 2);
  assert.deepEqual(r.bad, [2]);
  assert.deepEqual(readJsonl(join(tmp, "missing.jsonl")), { rows: [], bad: [] });
});

test("targets.json 的读写：没有就给空壳，写的时候盖日期和记一条历史", () => {
  const dir = join(tmp, "coach");
  assert.deepEqual(readTargets(dir), { version: 1, history: [] });
  const data = readTargets(dir);
  data.person = { sex: "male" };
  const p = saveTargets(dir, data, { what: "nutrition", kcal: 1800 });
  assert.ok(p.endsWith("targets.json"));
  const back = readTargets(dir);
  assert.equal(back.person.sex, "male");
  assert.equal(back.history.length, 1);
  assert.equal(back.history[0].kcal, 1800);
  assert.ok(back.updated);
});
