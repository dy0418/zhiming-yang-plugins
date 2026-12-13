import test from "node:test";
import assert from "node:assert/strict";
import { assess } from "../skills/fitness-nutrition-coach/scripts/body-assess.mjs";
import { lossBand } from "../skills/fitness-nutrition-coach/scripts/lib/goal-data.mjs";
import { run, runJson, near } from "./helpers.mjs";

const man = { sex: "male", age: 40, height: 172, weight: 82 };

test("BMI、理想体重、正常范围的体重", () => {
  const r = assess(man);
  assert.equal(r.bmi, 27.7);
  assert.equal(r.bmiLabel, "超重");
  assert.ok(near(r.bmiRange.lo, 54.7) && near(r.bmiRange.hi, 70.7));
  assert.equal(r.idealWeight, 67);
  assert.deepEqual(r.idealRange, { lo: 60.3, hi: 73.7 });
  assert.equal(assess({ ...man, weight: 54.74 }).bmiLabel, "体重正常"); // 18.5 × 1.72² = 54.7304，刚过界
  assert.equal(assess({ ...man, weight: 54.73 }).bmiLabel, "体重过低");
  assert.equal(assess({ ...man, weight: 70.7 }).bmiLabel, "体重正常");
  assert.equal(assess({ ...man, weight: 71 }).bmiLabel, "体重正常"); // 24.0 × 1.72² = 71.0016，差一点点
  assert.equal(assess({ ...man, weight: 71.01 }).bmiLabel, "超重");
  assert.equal(assess({ ...man, weight: 82.84 }).bmiLabel, "肥胖"); // 28.0 × 1.72² = 82.8352
});

test("腰围按男女各自的界值判定；腰高比只报数不判定", () => {
  assert.equal(assess({ ...man, waist: 89.9 }).waistLabel, "中心型肥胖前期");
  assert.equal(assess({ ...man, waist: 90 }).waistLabel, "中心型肥胖");
  assert.equal(assess({ ...man, waist: 84 }).waistLabel, "腰围未超标");
  const w = assess({ sex: "female", age: 30, height: 160, weight: 55, waist: 84 });
  assert.equal(w.waistLabel, "中心型肥胖前期");
  assert.equal(w.bmiLabel, "体重正常");
  assert.equal(assess({ sex: "female", age: 30, height: 160, weight: 55, waist: 85 }).waistLabel, "中心型肥胖");
  assert.equal(w.waistToHeight, 0.53);
  assert.equal(assess(man).waistLabel, null);
  assert.equal(assess(man).waistToHeight, null);
});

test("基础代谢和消耗估算；两个公式都给出来对照", () => {
  const r = assess(man);
  assert.equal(r.energy.bmr, 1777);
  assert.equal(r.energy.tdee, 2266);
  assert.deepEqual(r.energy.driRange, [1950, 2150]);
  assert.equal(r.energy.bmrOtherFormula, 1700);
  assert.equal(assess({ ...man, formula: "msj" }).energy.bmr, 1700);
  assert.ok(assess({ ...man, activity: "high" }).energy.tdee > r.energy.tdee);
});

test("到目标体重的周数按减重速度区间推算", () => {
  const r = assess({ ...man, waist: 94, bodyfat: 26, targetWeight: 70 });
  assert.ok(near(lossBand(82).lo, 0.41) && near(lossBand(82).hi, 0.82));
  assert.equal(r.target.deltaKg, -12);
  assert.equal(r.target.weeksFast, 15);
  assert.equal(r.target.weeksSlow, 30);
  assert.equal(r.target.bodyfatIfLeanKept, 13.3);
  assert.equal(r.fatKg, 21.3);
  assert.equal(r.leanKg, 60.7);
  // 体重轻的人按占体重的比例算，不吃 0.5~1 千克的固定数
  const light = assess({ sex: "female", age: 30, height: 160, weight: 55, targetWeight: 50 });
  assert.equal(light.target.weeklyLo, 0.28);
  assert.equal(light.target.weeklyHi, 0.55);
  // 增重按体重的 0.25%~0.5%
  const gain = assess({ ...man, weight: 60, targetWeight: 65 });
  assert.equal(gain.target.weeklyLo, 0.15);
  assert.equal(gain.target.weeklyHi, 0.3);
  assert.equal(assess(man).target, undefined);
});

test("提示按情况分级：该就医的、该注意的、普通提示的", () => {
  const levels = (r) => r.flags.map((f) => f.level);
  const over = assess({ ...man, waist: 94 });
  assert.deepEqual(levels(over), ["info", "info"]);
  assert.ok(over.flags[1].text.includes("中心型肥胖"));
  assert.ok(levels(assess({ sex: "male", age: 35, height: 170, weight: 87 })).includes("refer"), "BMI ≥28 提示就医评估");
  assert.ok(levels(assess({ sex: "male", age: 35, height: 175, weight: 116.4 })).includes("warn"), "重度肥胖提示从低强度开始");
  assert.ok(levels(assess({ sex: "male", age: 70, height: 170, weight: 65 })).includes("warn"), "老年人");
  assert.ok(assess({ sex: "male", age: 85, height: 170, weight: 65 }).flags.some((f) => f.text.includes("22.0~26.9")));
  // 体重过低还要再减：直接叫停
  const uw = assess({ sex: "female", age: 30, height: 165, weight: 48, targetWeight: 45 });
  assert.ok(levels(uw).includes("stop"));
  assert.ok(uw.flags.some((f) => f.text.includes("增加瘦体重")));
  // 体重正常、腰围没超标，却想再减：劝一句，不叫停
  const normal = assess({ sex: "female", age: 30, height: 165, weight: 54, targetWeight: 50 });
  assert.ok(!levels(normal).includes("stop"));
  // 体重正常但腰围超标
  const waistOnly = assess({ sex: "male", age: 30, height: 180, weight: 75, waist: 92 });
  assert.ok(waistOnly.flags.some((f) => f.text.includes("腰围超标")));
});

test("未满 18 岁不用成人标准", () => {
  const teen = assess({ sex: "male", age: 16, height: 175, weight: 70 });
  assert.equal(teen.bmiLabel, "成人标准不适用（未满 18 岁）");
  assert.equal(teen.flags[0].level, "stop");
});

test("命令行：--json 可解析，Markdown 带口径说明，参数不对就报错", () => {
  const j = runJson("body-assess.mjs", ["assess", "--sex", "male", "--age", "40", "--height", "172", "--weight", "82", "--waist", "94", "--target-weight", "70"]);
  assert.equal(j.target.weeksFast, 15);
  assert.equal(j.waistLabel, "中心型肥胖");
  const md = run("body-assess.mjs", ["assess", "--sex", "女", "--age", "30", "--height", "160", "--weight", "55", "--waist", "84"]);
  assert.equal(md.code, 0);
  for (const s of ["## 身体评估", "腰围", "能量估算", "Harris–Benedict", "《中国居民膳食营养素参考摄入量 2023 版》", "腰高比", "不据此下结论"]) assert.ok(md.stdout.includes(s), s);
  assert.equal(run("body-assess.mjs", ["assess", "--age", "40", "--height", "172", "--weight", "82"]).code, 1, "缺性别");
  assert.equal(run("body-assess.mjs", ["assess", "--sex", "x", "--age", "40", "--height", "172", "--weight", "82"]).code, 1, "性别乱填");
  assert.equal(run("body-assess.mjs", ["assess", "--sex", "male", "--age", "40", "--height", "172", "--weight", "82", "--activity", "nope"]).code, 1);
  assert.equal(run("body-assess.mjs", ["assess", "--sex", "male", "--age", "40", "--height", "172", "--weight", "0"]).code, 1, "体重越界");
  assert.equal(run("body-assess.mjs", ["frobnicate"]).code, 1);
  assert.equal(run("body-assess.mjs", ["--help"]).code, 0);
});
