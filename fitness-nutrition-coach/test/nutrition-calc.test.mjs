import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  computeTargets, computePortions, itemNutrition, evaluateMenu, calibrate,
} from "../skills/fitness-nutrition-coach/scripts/nutrition-calc.mjs";
import { fmtDate, addDays } from "../skills/fitness-nutrition-coach/scripts/lib/cli.mjs";
import { KCAL_PER_KG } from "../skills/fitness-nutrition-coach/scripts/lib/goal-data.mjs";
import { run, runJson, write, tmp, near } from "./helpers.mjs";

const man = { sex: "male", age: 40, height: 172, weight: 82 };

test("减脂目标：缺口不超过估算消耗的 15%，蛋白质按体重，脂肪占 25%，碳水补齐", () => {
  const t = computeTargets({ ...man, activity: "low", goal: "fatloss" });
  assert.equal(t.energy.tdee, 2266);
  assert.equal(t.energy.deficit, 340);
  assert.equal(t.kcal, 1926);
  assert.equal(t.protein, 123);
  assert.equal(t.fat, 54);
  assert.equal(t.carb, 237);
  assert.deepEqual(t.floors, []);
  assert.ok(near(t.shares.protein + t.shares.fat + t.shares.carb, 1, 0.011));
  assert.ok(t.notes.some((n) => n.includes("85%")), "缺口被压到 15% 要说明");
  assert.ok(t.notes.some((n) => n.includes("碳水")), "碳水低于 50% 要提示");
  assert.equal(t.meals.length, 3);
  assert.ok(near(t.meals.reduce((a, m) => a + m.kcal, 0), t.kcal, 2));
  assert.ok(near(t.meals.reduce((a, m) => a + m.protein, 0), t.protein, 2));
  assert.deepEqual(t.meals.map((m) => m.share), [0.3, 0.4, 0.3]);
  assert.equal(t.limits.waterMl, 1700);
  assert.ok(t.limits.oil.includes("20~25"));
  assert.ok(t.limits.alcohol.includes("严格限制"));
});

test("肥胖：缺口最多到估算消耗的 20%，蛋白质按 BMI 24 的体重算，热量不低于基础代谢的 105%", () => {
  const base = { sex: "male", age: 35, height: 175, weight: 110, goal: "fatloss" };
  const d = computeTargets(base);
  assert.equal(d.energy.tdee, 2862);
  assert.equal(d.energy.deficit, 500, "默认的 500 千卡没到 20% 的上限，不会被截");
  assert.equal(d.kcal, 2362);
  assert.deepEqual(d.floors, []);
  const t = computeTargets({ ...base, deficit: 900 });
  assert.ok(near(t.energy.deficit, 572.4, 1), `缺口 ${t.energy.deficit}`);
  assert.equal(t.kcal, 2321);
  assert.deepEqual(t.floors, ["不低于基础代谢率的 105%"]);
  assert.equal(t.proteinBase, 73.5);
  assert.equal(t.protein, 96);
});

test("小体重的人减脂：不低于基础代谢的 105%，也不低于女 1200、男 1500 千卡", () => {
  const t = computeTargets({ sex: "female", age: 30, height: 155, weight: 45, goal: "fatloss" });
  assert.equal(t.kcal, 1282);
  assert.deepEqual(t.floors, ["不低于基础代谢率的 105%"]);
  const tiny = computeTargets({ sex: "female", age: 30, height: 145, weight: 36, goal: "fatloss" });
  assert.equal(tiny.kcal, 1200);
  assert.ok(tiny.floors.includes("女 1200 千卡"));
  const tinyMan = computeTargets({ sex: "male", age: 30, height: 150, weight: 40, goal: "fatloss" });
  assert.equal(tinyMan.kcal, 1500);
  assert.ok(tinyMan.floors.includes("男 1500 千卡"));
});

test("自己指定热量时不重算，但低于下限要提醒", () => {
  const t = computeTargets({ ...man, goal: "fatloss", kcal: 1600 });
  assert.equal(t.kcal, 1600);
  assert.ok(t.notes[0].includes("按你给的数字"));
  assert.ok(t.notes.some((n) => n.includes("基础代谢率")), "1600 千卡低于估算的基础代谢率 1777，要提醒");
  assert.ok(!t.notes.some((n) => n.includes("男 1500")), "还没低到 1500 千卡的下限");
  const low = computeTargets({ ...man, goal: "fatloss", kcal: 1400 });
  assert.ok(low.notes.some((n) => n.includes("基础代谢率")));
  assert.ok(low.notes.some((n) => n.includes("男 1500")));
  assert.equal(computeTargets({ ...man, goal: "fatloss", kcal: 1600 }).protein, 120, "蛋白质照常按体重算");
});

test("蛋白质的供能比不超过 30%，也不低于 10%", () => {
  const high = computeTargets({ sex: "female", age: 30, height: 160, weight: 50, goal: "fatloss", kcal: 1000, protein: 150 });
  assert.equal(high.protein, 75);
  assert.ok(high.notes.some((n) => n.includes("30%")));
  const low = computeTargets({ ...man, goal: "maintain", protein: 20, kcal: 3000 });
  assert.equal(low.protein, 75);
  assert.ok(low.notes.some((n) => n.includes("10%")));
});

test("增肌、练力量、维持：热量盈余和蛋白质口径各不相同", () => {
  const m = computeTargets({ sex: "male", age: 28, height: 175, weight: 70, activity: "moderate", goal: "muscle" });
  assert.equal(m.kcal, 3096);
  assert.equal(m.energy.surplusPct, 15);
  assert.equal(m.protein, 126);
  assert.equal(m.proteinRate, 1.8);
  assert.equal(m.fat, 86);
  assert.equal(m.carb, Math.round((m.kcal - 4 * m.protein - 9 * m.fat) / 4));
  assert.equal(m.limits.waterMl, 1700);
  assert.ok(m.limits.oil.startsWith("25~30"));
  const s = computeTargets({ sex: "male", age: 28, height: 175, weight: 70, activity: "moderate", goal: "strength" });
  assert.equal(s.energy.surplusPct, 10);
  assert.equal(s.kcal, Math.round(s.energy.tdee * 1.1));
  const keep = computeTargets({ sex: "female", age: 35, height: 162, weight: 58, goal: "maintain" });
  assert.equal(keep.energy.surplusPct, 0);
  assert.equal(keep.kcal, keep.energy.tdee);
  assert.equal(keep.protein, Math.round(1.4 * 58));
  assert.equal(keep.limits.waterMl, 1500);
  const custom = computeTargets({ ...man, goal: "muscle", surplusPct: 20, proteinRate: 2 });
  assert.equal(custom.energy.surplusPct, 20);
  assert.equal(custom.protein, 164);
});

test("食物交换份：固定的几类摆好后，蛋白类按每日建议量封顶，油按脂肪余量，剩下给主食，合计回到目标", () => {
  const p = computePortions({ kcal: 1926, protein: 123, fat: 54, carb: 237, goal: "fatloss" });
  assert.ok(near(p.total.kcal, 1926, 3), `合计 ${p.total.kcal}`);
  assert.ok(near(p.total.fat, 54, 1.5), `脂肪 ${p.total.fat}`);
  assert.ok(p.total.protein <= 125);
  assert.ok(p.extraProtein > 10, "蛋白类到了每日上限还有缺口要报出来");
  assert.ok(p.notes.some((n) => n.includes("还差")));
  assert.ok(p.animalGrams <= 210, `减脂时鱼禽肉蛋按建议量封顶，现在是 ${p.animalGrams} 克`);
  assert.ok(!p.notes.some((n) => n.includes("鱼禽肉蛋合计")), "封顶之后不该再提示动物性食物超标");
  assert.deepEqual(p.rows.slice(0, 3).map((r) => r.id), ["soybean", "egg", "milk-skim"]);
  assert.equal(p.rows.find((r) => r.id === "milk-skim").grams, 490, "蛋白质不够先把脱脂奶往 500 克补");
  assert.ok(p.rows.some((r) => r.id === "oil"));
  assert.equal(p.rows.at(-1).id, "grain-raw");
  assert.ok(p.grainGrams >= 150 && p.grainGrams <= 300, `主食 ${p.grainGrams} 克`);
});

test("食物交换份：增肌这类高热量需求下主食会偏多，脚本报出该换掉多少", () => {
  const bulk = computePortions({ kcal: 3096, protein: 126, fat: 86, carb: 455, goal: "muscle", milk: "whole" });
  assert.ok(near(bulk.total.kcal, 3096, 3));
  assert.equal(bulk.rows.find((r) => r.id === "milk").grams, 450, "全脂奶从 300 克补到 450 克");
  assert.ok(bulk.rows.find((r) => r.id === "oil").grams <= 30);
  assert.ok(bulk.grainGrams > 300);
  const swap = bulk.notes.find((n) => n.includes("能量密度高"));
  assert.ok(swap && swap.includes("7 份") && swap.includes("630 千卡"), swap);
  assert.ok(bulk.notes.some((n) => n.includes("鱼禽肉蛋合计")), "增肌的动物性食物超出宝塔范围要提示");
  assert.equal(bulk.nutDropped, false);
  const keep = computePortions({ kcal: 2231, protein: 115, fat: 62, carb: 303, goal: "maintain", milk: "whole" });
  assert.ok(near(keep.total.kcal, 2231, 3));
  assert.ok(keep.grainGrams >= 200 && keep.grainGrams <= 300, `维持热量的主食 ${keep.grainGrams} 克`);
  assert.ok(!keep.notes.some((n) => n.includes("主食折合")));
});

test("食物交换份：热量很低时先舍坚果、肉退到下沿，保主食", () => {
  const small = computePortions({ kcal: 1282, protein: 72, fat: 36, carb: 150, goal: "fatloss" });
  assert.equal(small.nutDropped, true);
  assert.equal(small.meatLowered, true);
  assert.equal(small.rows.find((r) => r.id === "nut-high-fat").grams, 0);
  assert.ok(small.animalGrams <= 170, `肉退到下沿后 ${small.animalGrams} 克（蛋 60 + 鱼 45 + 禽 40 + 瘦肉 20）`);
  assert.ok(small.grainGrams >= 130, `主食 ${small.grainGrams} 克`);
  assert.ok(small.notes.some((n) => n.includes("没排坚果")) && small.notes.some((n) => n.includes("下沿")));
  assert.ok(small.rows.find((r) => r.id === "milk-skim").grams <= 500);
  assert.ok(near(small.total.kcal, 1282, 3));
  assert.equal(small.toMinimum, true, "热量很低时豆制品、奶、蔬菜退到建议量的下限");
  assert.equal(small.oilCapped, true, "烹调油压到 15 克");
  assert.ok(small.notes.some((n) => n.includes("热量很低")) && small.notes.some((n) => n.includes("15 克")));
  assert.equal(run("nutrition-calc.mjs", ["portions", "--kcal", "1800", "--protein", "110", "--fat", "50", "--carb", "200", "--goal", "nope"]).code, 1);
  assert.equal(run("nutrition-calc.mjs", ["portions", "--kcal", "1800", "--protein", "110", "--fat", "50", "--carb", "200", "--milk", "oat"]).code, 1);
});

test("体重正常的人减脂：默认蛋白质 1.3 克/千克，官方食物构成基本装得下", () => {
  const t = computeTargets({ sex: "female", age: 32, height: 162, weight: 58, goal: "fatloss" });
  assert.equal(t.proteinRate, 1.3);
  assert.equal(t.protein, 75);
  assert.equal(t.kcal, 1440);
  const p = computePortions({ kcal: t.kcal, protein: t.protein, fat: t.fat, carb: t.carb, goal: "fatloss" });
  assert.ok(p.grainGrams >= 150, `主食 ${p.grainGrams} 克`);
  assert.ok(p.extraProtein < 12, `还差 ${p.extraProtein} 克蛋白质`);
  assert.ok(p.toMinimum, "1440 千卡这个量级，豆制品、奶、蔬菜要按建议量的下限配");
  assert.ok(near(p.total.kcal, t.kcal, 3));
});

test("单个食物的营养：按成分表、按整份、按交换表", () => {
  const label = itemNutrition({ food: "即食鸡胸", grams: 100, per100g: { kcal: 197, protein: 15.4, fat: 10, carb: 5 } });
  assert.deepEqual([label.kcal, label.protein, label.fat, label.carb], [197, 15.4, 10, 5]);
  assert.equal(itemNutrition({ food: "燕麦", grams: 50, per100g: { protein: 15, fat: 7, carb: 60 } }).kcal, 181.5, "没有给热量就按营养素折算");
  const whole = itemNutrition({ food: "拿铁", kcal: 150, protein: 8 });
  assert.equal(whole.kcal, 150);
  assert.equal(whole.fat, 0);
  const rice = itemNutrition({ food: "米饭", grams: 150 });
  assert.deepEqual([rice.kcal, rice.protein, rice.carb], [180, 4, 38.8]);
  assert.equal(itemNutrition({ food: "菠菜", grams: 300 }).veg, 300);
  assert.equal(itemNutrition({ food: "可乐", grams: 330 }), null);
});

test("菜单核算：合计、供能比、各餐占比、结论和提示", () => {
  const menu = {
    meals: [
      { name: "早餐", items: ["馒头 70", "鸡蛋 60", "脱脂牛奶 265", { food: "菠菜", grams: 300 }] },
      { name: "午餐", items: ["米饭 150", "牛里脊 80", "植物油 10", "西兰花 300"] },
      { name: "晚餐", items: ["红薯 100", "虾 115", "北豆腐 90", "大白菜 250"] },
    ],
  };
  const r = evaluateMenu(menu, { kcal: r_kcal(menu), protein: 80, fat: 30, carb: 150 });
  assert.equal(r.meals.length, 3);
  assert.equal(r.meals[0].items[0].name, "馒头");
  assert.equal(r.meals[0].items[0].basis, "面制品", "按哪个条目换算的另记一笔");
  assert.ok(r.verdict.startsWith("能量达标"));
  assert.deepEqual(r.warnings, [], "一份蔬菜、奶、蛋白质都够的菜单不该有提示");
  assert.equal(Math.round(r.total.veg), 850);
  assert.equal(r.meals[2].kcal > 0, true);
  const off = evaluateMenu(menu, { kcal: 4000, protein: 80, fat: 30, carb: 200 });
  assert.ok(off.verdict.includes("偏离目标"));
  assert.ok(off.warnings.some((w) => w.includes("碳水比目标少")));
  const short = evaluateMenu(menu, { kcal: r_kcal(menu), protein: 150, fat: 30, carb: 150 });
  assert.ok(short.warnings.some((w) => w.includes("蛋白质比目标少")));
  const none = evaluateMenu({ meals: [{ name: "早餐", items: ["馒头 70"] }] }, null);
  assert.ok(none.verdict.includes("没有给目标"));
  assert.ok(none.warnings.some((w) => w.includes("没有蔬菜")) && none.warnings.some((w) => w.includes("奶类")));
  const big = evaluateMenu({ meals: [{ name: "午餐", items: ["米饭 400", "植物油 30"] }] }, null);
  assert.ok(big.warnings.some((w) => w.includes("25 克")) && big.warnings.some((w) => w.includes("超过 30%")));
  const per100 = evaluateMenu({ meals: [{ name: "加餐", items: [{ food: "蛋白棒", grams: 60, per100g: { kcal: 380, protein: 30, fat: 12, carb: 40 } }] }] }, null);
  assert.equal(per100.total.kcal, 228);
});

test("参考文件 meal-templates.md 里的三份示例餐单，经脚本核对都在目标 5% 以内且没有提示", () => {
  // 这三份菜单原样写在 references/meal-templates.md 里。分配规则或交换表改了，这里会先报警
  const cases = [
    ["减脂", "fatloss", { kcal: 1440, protein: 75, fat: 40, carb: 195 },
      [
        ["早餐", ["燕麦 40", "脱脂牛奶 250", "鸡蛋 60", "西红柿 100"]],
        ["加餐", ["苹果 200", "脱脂牛奶 240"]],
        ["午餐", ["糙米 60", "鸡胸肉 40", "北豆腐 67", "西兰花 100", "植物油 7"]],
        ["晚餐", ["米饭 150", "红薯 100", "鲈鱼 45", "瘦牛肉 20", "西兰花 200", "植物油 8"]],
      ],
      [1453.8, 77.4, 38.8, 200.6]],
    ["增肌", "muscle", { kcal: 3109, protein: 130, fat: 86, carb: 454 },
      [
        ["早餐", ["燕麦 100", "全脂牛奶 300", "鸡蛋 60", "香蕉 150"]],
        ["加餐", ["酸奶 100", "核桃 15", "全麦面包 70"]],
        ["午餐", ["米饭 375", "鸡胸肉 75", "西兰花 200", "胡萝卜 175", "植物油 10"]],
        ["练后", ["香蕉 100", { food: "蛋白粉", grams: 25, per100g: { kcal: 400, protein: 80, fat: 5, carb: 5 } }]],
        ["晚餐", ["米饭 300", "三文鱼 75", "瘦牛肉 68", "北豆腐 90", "全脂牛奶 150", "奶酪 25", "苹果 150", "植物油 16"]],
      ],
      [3195.1, 149.8, 96.1, 428.8]],
    ["维持", "maintain", { kcal: 2231, protein: 115, fat: 62, carb: 303 },
      [
        ["早餐", ["馒头 105", "鸡蛋 60", "全脂牛奶 300", "黄瓜 150"]],
        ["加餐", ["苹果 200", "核桃 15"]],
        ["午餐", ["米饭 225", "去皮鸡腿 75", "北豆腐 90", "油菜 200", "植物油 3"]],
        ["晚餐", ["糙米 40", "大米 60", "红薯 100", "鲈鱼 75", "瘦牛肉 70", "全脂牛奶 150", "西红柿 175", "植物油 3"]],
      ],
      [2128.6, 112.2, 61, 287.2]],
  ];
  for (const [name, goal, target, meals, expected] of cases) {
    const r = evaluateMenu({ meals: meals.map(([n, items]) => ({ name: n, items })) }, target, { goal });
    assert.ok(r.verdict.startsWith("能量达标"), `${name}：${r.verdict}`);
    assert.deepEqual(r.warnings, [], `${name}：${r.warnings.join("；")}`);
    const [kcal, protein, fat, carb] = expected;
    assert.ok(near(r.total.kcal, kcal, 0.6) && near(r.total.protein, protein, 0.6) && near(r.total.fat, fat, 0.6) && near(r.total.carb, carb, 0.6), `${name} 的合计变了：${r.total.kcal} / ${r.total.protein} / ${r.total.fat} / ${r.total.carb}`);
  }
});

function r_kcal(menu) {
  return Math.round(evaluateMenu(menu, null).total.kcal);
}

test("消耗校准：至少 14 天、5 次称重、一半天数有摄入才给数", () => {
  const start = new Date(2026, 10, 23);
  const rows = Array.from({ length: 21 }, (_, i) => ({ date: fmtDate(addDays(start, i)), weight: +(80 - 0.05 * i).toFixed(2), kcal: 1900 }));
  const r = calibrate(rows, { days: 21, end: "2026-12-13" });
  assert.equal(r.ok, true);
  assert.equal(r.weighIns, 21);
  assert.ok(near(r.tdeeEst, 1900 + 0.05 * KCAL_PER_KG, 1), `反推 ${r.tdeeEst}`);
  assert.equal(r.avgIntake, 1900);
  assert.ok(r.perWeek < 0);
  const few = calibrate(rows.slice(0, 10), { days: 21, end: "2026-12-13" });
  assert.equal(few.ok, false);
  assert.ok(few.reason.includes("称重记录不够"));
  const noFood = calibrate(rows.map((x) => ({ date: x.date, weight: x.weight })), { days: 21, end: "2026-12-13" });
  assert.equal(noFood.ok, false);
  assert.ok(noFood.reason.includes("摄入"));
  const fast = calibrate(rows.map((x) => ({ ...x, weight: +(80 - 0.3 * rows.indexOf(x)).toFixed(2) })), { days: 21, end: "2026-12-13" });
  assert.ok(fast.notes.some((n) => n.includes("不可靠")), "体重变化太快要提醒反推不可靠");
});

test("命令行：目标能存盘，之后按目录读出来换算份数、核算菜单", () => {
  const dir = join(tmp, "coach");
  const j = runJson("nutrition-calc.mjs", ["targets", "--sex", "male", "--age", "40", "--height", "172", "--weight", "82", "--goal", "fatloss", "--save", "--note", "建档", "--dir", dir]);
  assert.equal(j.kcal, 1926);
  assert.ok(existsSync(join(dir, "targets.json")));
  const saved = JSON.parse(readFileSync(join(dir, "targets.json"), "utf8"));
  assert.equal(saved.nutrition.kcal, 1926);
  assert.equal(saved.history[0].note, "建档");
  assert.equal(saved.person.sex, "male");
  const again = runJson("nutrition-calc.mjs", ["targets", "--kcal", "1800", "--save", "--dir", dir]);
  assert.equal(again.kcal, 1800);
  assert.equal(again.protein, 123, "不给身高体重时沿用档案里的");
  const history = JSON.parse(readFileSync(join(dir, "targets.json"), "utf8")).history;
  assert.equal(history.length, 2);

  const portions = run("nutrition-calc.mjs", ["portions", "--dir", dir]);
  assert.equal(portions.code, 0);
  for (const s of ["食物交换份", "谷薯杂豆类", "合计", "换算：主食 1 份"]) assert.ok(portions.stdout.includes(s), s);

  const file = write("menu.json", { meals: [{ name: "早餐", items: ["馒头 70", "鸡蛋 60", "脱脂牛奶 265"] }] });
  const menu = run("nutrition-calc.mjs", ["menu", "--file", file, "--dir", dir]);
  assert.equal(menu.code, 0);
  for (const s of ["菜单核算", "全天合计", "**结论：", "供能比"]) assert.ok(menu.stdout.includes(s), s);

  const exchange = run("nutrition-calc.mjs", ["exchange", "--group", "grain"]);
  assert.ok(exchange.stdout.includes("馒头") && exchange.stdout.includes("75 克"));

  const unknown = run("nutrition-calc.mjs", ["menu", "--file", write("bad-menu.json", { meals: [{ name: "早餐", items: ["可乐 330", "神秘果 50"] }] }), "--dir", dir]);
  assert.equal(unknown.code, 1);
  assert.ok(unknown.stderr.includes("可乐、神秘果") && unknown.stderr.includes("per100g"), unknown.stderr);

  const bad = run("nutrition-calc.mjs", ["menu", "--file", write("bad2.json", { meals: [{ name: "早餐", items: ["馒头"] }] }), "--dir", dir]);
  assert.equal(bad.code, 1);
  assert.ok(bad.stderr.includes("看不懂"));

  assert.equal(run("nutrition-calc.mjs", ["targets", "--sex", "male", "--age", "40", "--height", "172", "--weight", "82", "--goal", "thin"]).code, 1);
  assert.equal(run("nutrition-calc.mjs", ["targets", "--sex", "male", "--age", "17", "--height", "172", "--weight", "82"]).code, 1, "未成年不在这套公式的适用范围");
  assert.equal(run("nutrition-calc.mjs", ["targets", "--sex", "male", "--age", "40", "--height", "172", "--weight", "82", "--save", "--dir", join(tmp, "fresh")]).code, 0, "新目录也能直接存");
  assert.equal(run("nutrition-calc.mjs", ["--help"]).code, 0);
});
