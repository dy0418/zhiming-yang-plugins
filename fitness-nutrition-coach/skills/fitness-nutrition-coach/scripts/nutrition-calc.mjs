#!/usr/bin/env node
// 营养计算：热量与宏量营养素目标、食物交换份换算、菜单核算、用打卡数据校准消耗。零依赖，需要 Node.js 18 及以上。
//
//   targets    算每日热量、蛋白质、脂肪、碳水目标，加 --save 写进 targets.json
//   portions   把目标换算成食物交换份（每份 90 千卡）和折合克数
//   menu       按食物交换表核算一份菜单，和目标比
//   calibrate  用两三周的“吃多少、体重怎么走”反推真实消耗
//   exchange   打印官方食物交换表，查每份是多少克
//
// 热量和食物份数的官方依据见 references/sources.md；蛋白质、增肌热量的文献口径见 references/nutrition-principles.md。
// 公式给的是起点，真正算数的是 calibrate 反推出来的数。

import { pathToFileURL } from "node:url";
import { resolve, join } from "node:path";
import { existsSync } from "node:fs";
import {
  parseArgs, die, num, normSex, r1, r2, mean, clamp, pct, mdTable, slope, parseDate, addDays, diffDays, fmtDate,
  today, coachDir, readJson, readTargets, saveTargets, readJsonl,
} from "./lib/cli.mjs";
import { BMR_FORMULAS, ACTIVITY_PRESETS, EXCHANGE_GROUPS, EXCHANGE_BY_ID, findFood, estimateTdee, LIMITS } from "./lib/exchange-data.mjs";
import { GOALS, GOAL_IDS, KCAL_FLOOR, KCAL_PER_KG } from "./lib/goal-data.mjs";

const USAGE = `用法：
  node nutrition-calc.mjs targets --sex male|female --age 岁 --height 厘米 --weight 千克 [--activity low|moderate|high]
        [--goal fatloss|muscle|strength|maintain] [--kcal 千卡] [--protein 克] [--protein-rate 克/千克]
        [--deficit 千卡] [--surplus-pct 百分比] [--fat-pct 百分比] [--formula hb|msj] [--note "备注"]
        [--targets 旧targets.json] [--save --dir 档案目录] [--json]
  node nutrition-calc.mjs portions [--targets targets.json | --kcal 千卡 --protein 克 --goal 目标] [--milk skim|whole] [--json]
  node nutrition-calc.mjs menu --file 菜单.json [--targets targets.json | --kcal 千卡 --protein 克 --carb 克 --fat 克] [--json]
  node nutrition-calc.mjs calibrate [--days 21] [--end YYYY-MM-DD] [--dir 档案目录] [--json]
  node nutrition-calc.mjs exchange [--group grain|veg|fruit|protein|nut|soy_dairy]`;

const r0 = (x) => Math.round(x);
const r3 = (x) => Math.round(x * 1000) / 1000;

// ---------- targets ----------

export function computeTargets(input) {
  const sex = normSex(input.sex);
  const age = num(input.age, "年龄（--age）", { min: 18, max: 120 });
  const height = num(input.height, "身高厘米（--height）", { min: 100, max: 250 });
  const weight = num(input.weight, "体重千克（--weight）", { min: 25, max: 400 });
  const activity = input.activity === undefined ? "low" : String(input.activity);
  const formula = input.formula === undefined ? "hb" : String(input.formula);
  const goal = input.goal === undefined ? "fatloss" : String(input.goal);
  if (!ACTIVITY_PRESETS[activity]) die(`活动水平要填 low、moderate 或 high，收到的是：${activity}`);
  if (!BMR_FORMULAS[formula]) die(`公式要填 hb 或 msj，收到的是：${formula}`);
  if (!GOAL_IDS.includes(goal)) die(`目标要填 ${GOAL_IDS.join("、")}，收到的是：${goal}`);

  const h = height / 100;
  const bmi = weight / (h * h);
  const e = estimateTdee({ sex, age, height, weight, activity, formula });
  const g = GOALS[goal];
  const notes = [];
  const floors = [];
  let kcal;
  let deficit = null;
  let surplusPct = null;

  if (input.kcal !== undefined) {
    kcal = r0(num(input.kcal, "热量千卡（--kcal）", { min: 500, max: 10000 }));
    notes.push("热量按你给的数字设定，没有按公式重算。");
    if (kcal <= e.bmr) notes.push(`注意：${kcal} 千卡不高于估算的基础代谢率 ${r0(e.bmr)} 千卡。《成人肥胖食养指南（2024年版）》要求减重膳食能量摄入高于基础代谢率。`);
    if (goal === "fatloss" && kcal < KCAL_FLOOR[sex]) notes.push(`注意：低于无人指导时的下限（男 1500、女 1200 千卡），应请医生或营养指导人员评估。`);
  } else if (goal === "fatloss") {
    deficit = input.deficit === undefined ? g.deficit : num(input.deficit, "每日热量缺口千卡（--deficit）", { min: 0, max: 2000 });
    const cap = bmi >= 28 ? 0.2 : 0.15;
    const maxDeficit = e.tdee * cap;
    if (deficit > maxDeficit) {
      notes.push(`默认的每天少吃 ${deficit} 千卡，超出了“${bmi >= 28 ? "肥胖" : "超重"}人群摄入不低于估算消耗的 ${bmi >= 28 ? 80 : 85}%”这条口径，已改为少吃 ${r0(maxDeficit)} 千卡。之后按每周的数据再逐步加。`);
      deficit = maxDeficit;
    }
    kcal = e.tdee - deficit;
    // 两道下限：高于基础代谢率（这里留 5% 余量，是本插件规则）；男 1500、女 1200 千卡
    if (kcal < e.bmr * 1.05) {
      kcal = e.bmr * 1.05;
      floors.push("不低于基础代谢率的 105%");
    }
    if (kcal < KCAL_FLOOR[sex]) {
      kcal = KCAL_FLOOR[sex];
      floors.push(`${sex === "male" ? "男 1500" : "女 1200"} 千卡`);
    }
    kcal = r0(kcal);
  } else {
    surplusPct = goal === "maintain" ? 0 : input.surplusPct === undefined ? g.surplusPct : num(input.surplusPct, "热量盈余百分比（--surplus-pct）", { min: -50, max: 50 });
    kcal = r0(e.tdee * (1 + surplusPct / 100));
  }

  // 蛋白质按体重算。BMI ≥28 的人按 BMI 24 对应的体重算，避免蛋白质随体重虚高（本插件规则）。
  const proteinBase = bmi >= 28 ? Math.min(weight, 24 * h * h) : weight;
  let proteinRate = null;
  let protein;
  if (input.protein !== undefined) protein = num(input.protein, "蛋白质克数（--protein）", { min: 20, max: 600 });
  else {
    proteinRate =
      input.proteinRate === undefined
        ? goal === "fatloss"
          ? bmi >= 28
            ? g.proteinDefault.obese
            : bmi >= 24
              ? g.proteinDefault.over
              : g.proteinDefault.lean
          : g.proteinDefault
        : num(input.proteinRate, "蛋白质克/千克（--protein-rate）", { min: 0.5, max: 3 });
    protein = Math.round(proteinRate * proteinBase);
  }
  const capP = Math.floor((0.3 * kcal) / 4);
  if (protein > capP) {
    notes.push(`蛋白质 ${protein} 克会占能量的 ${pct((4 * protein) / kcal)}，超过 30% 的上限（卫健委：高蛋白饮食一般不超过 30%），已压到 ${capP} 克。`);
    protein = capP;
    proteinRate = null;
  }
  const floorP = Math.ceil((0.1 * kcal) / 4);
  if (protein < floorP) {
    notes.push(`蛋白质 ${protein} 克不到能量的 10%，已抬到 ${floorP} 克（世界卫生组织：成人蛋白质供能比 10%~15%）。`);
    protein = floorP;
    proteinRate = null;
  }

  const fatPct = input.fatPct === undefined ? 25 : num(input.fatPct, "脂肪供能比百分比（--fat-pct）", { min: 15, max: 35 });
  if (fatPct > 30) notes.push("脂肪供能比超过 30%，那是生酮一类特殊膳食的做法，需要在医学监督下进行。");
  const fat = Math.round(((kcal * fatPct) / 100) / 9);
  const carb = Math.max(0, r0((kcal - 4 * protein - 9 * fat) / 4));
  const shares = { protein: 4 * protein / kcal, fat: (9 * fat) / kcal, carb: (4 * carb) / kcal };

  if (shares.carb < 0.5) notes.push(`碳水供能比 ${pct(shares.carb, 1)}，低于《中国居民膳食指南（2022）》的 50%~65% 下限${goal === "fatloss" ? "，也低于减重膳食的 50%~60%" : ""}。想抬高碳水，就调低蛋白质或脂肪的比例。`);
  if ((goal === "muscle" || goal === "strength") && fat < 0.5 * weight) notes.push(`脂肪 ${fat} 克，低于 0.5 克/千克（Iraki 等，2019 给增肌期的下限）。`);
  if ((goal === "muscle" || goal === "strength") && carb < 3 * weight) notes.push(`碳水 ${carb} 克，低于 3 克/千克（Iraki 等，2019 建议增肌期每天不少于 3~5 克/千克）。`);

  const split = [0.3, 0.4, 0.3];
  const names = ["早餐", "午餐", "晚餐"];
  const meals = split.map((s, i) => ({ name: names[i], share: s, kcal: r0(kcal * s), protein: r0(protein * s), fat: r0(fat * s), carb: r0(carb * s) }));

  return {
    person: { sex, age, height, weight, activity, formula },
    bmi: r1(bmi),
    goal,
    goalLabel: g.label,
    energy: { bmr: r0(e.bmr), tdee: r0(e.tdee), deficit: deficit === null ? null : r0(deficit), surplusPct },
    kcal,
    protein,
    fat,
    carb,
    proteinRate,
    proteinBase: r1(proteinBase),
    proteinSource: g.proteinSource,
    shares: { protein: r3(shares.protein), fat: r3(shares.fat), carb: r3(shares.carb) },
    meals,
    limits: {
      salt: "不超过 5 克/天",
      oil: goal === "fatloss" ? "20~25 克/天（减重期）" : "25~30 克/天",
      addedSugar: "最好 25 克以下/天，不超过 50 克",
      alcohol: goal === "fatloss" ? "减重期间严格限制饮酒" : "每天酒精不超过 15 克",
      waterMl: LIMITS.waterMl[sex],
      fibreG: LIMITS.fibreG,
    },
    floors,
    notes,
  };
}

function targetsMarkdown(t) {
  const e = t.energy;
  const how =
    t.goal === "fatloss"
      ? `估算消耗 ${e.tdee} 千卡，每天少吃 ${e.deficit} 千卡`
      : `估算消耗 ${e.tdee} 千卡${e.surplusPct > 0 ? `，加 ${e.surplusPct}% 的热量盈余` : ""}`;
  const rows = [
    ["热量", `${t.kcal} 千卡`, `${how}${t.floors.length ? `；已按安全下限抬高（${t.floors.join("、")}）` : ""}`],
    ["蛋白质", `${t.protein} 克（占能量 ${pct(t.shares.protein)}）`, t.proteinRate === null ? "按给定的克数或上限设定" : `${t.proteinRate} 克/千克 × ${t.proteinBase} 千克`],
    ["脂肪", `${t.fat} 克（占能量 ${pct(t.shares.fat)}）`, "占能量 25%"],
    ["碳水", `${t.carb} 克（占能量 ${pct(t.shares.carb)}）`, "热量减去蛋白质和脂肪后剩下的"],
    ["膳食纤维", "至少 25 克/天", "世界卫生组织《健康饮食》实况报道"],
    ["食盐", t.limits.salt, "《中国居民膳食指南（2022）》"],
    ["烹调油", t.limits.oil, "《成人肥胖食养指南（2024年版）》、《中国居民膳食指南（2022）》"],
    ["添加糖", t.limits.addedSugar, "《中国居民膳食指南（2022）》"],
    ["饮酒", t.limits.alcohol, "《中国居民膳食指南（2022）》、《成人肥胖食养指南（2024年版）》"],
    ["饮水", `每天至少 ${t.limits.waterMl} 毫升`, "中国居民平衡膳食宝塔（2022），低身体活动水平"],
  ];
  const mealRows = t.meals.map((m) => [m.name, pct(m.share), `${m.kcal} 千卡`, `${m.protein} 克`, `${m.fat} 克`, `${m.carb} 克`]);
  return [
    `## 营养目标（${t.goalLabel}）`,
    "",
    mdTable(["项目", "目标", "口径"], rows),
    "",
    "### 三餐分配（早中晚 3:4:3）",
    "",
    mdTable(["餐次", "占比", "能量", "蛋白质", "脂肪", "碳水"], mealRows),
    "",
    ...(t.notes.length ? ["### 提示", "", ...t.notes.map((n) => `- ${n}`), ""] : []),
    `> 蛋白质的口径：${t.proteinSource}。`,
    "",
  ].join("\n");
}

// ---------- portions ----------

/**
 * 把热量和蛋白质、脂肪目标换算成食物交换份。固定的几类先摆好（大豆、蛋、奶、蔬菜、水果、坚果），
 * 蛋白类食物按每日建议量封顶，依次配鱼、禽肉、瘦肉。减脂按《成人肥胖食养指南（2024年版）》的建议量：
 * 水产 40~75 克、畜禽肉不超过 70 克、蛋 1 个。蛋白类到顶后还差的蛋白质，先把奶往每天 500 克补；
 * 烹调油按脂肪余量配（受每天的油量上限约束）；剩下的热量给主食。反复迭代到份数稳定。
 * 减脂热量低的时候主食会不够 150 克：先不排坚果，再把肉减到建议量的下沿，给主食让出热量。
 * 增肌这类高热量需求下，肉和油都到了上限，多出来的热量只能给主食，主食会超过膳食宝塔的范围，脚本把多出的份数报出来。
 */
export function computePortions({ kcal, protein, fat, carb, goal = "fatloss", milk = "skim" }) {
  const slim = goal === "fatloss";
  if (!GOAL_IDS.includes(goal)) die(`目标要填 ${GOAL_IDS.join("、")}，收到的是：${goal}`);
  if (!["skim", "whole"].includes(milk)) die("奶要填 skim（脱脂）或 whole（全脂）");
  const milkId = milk === "whole" ? "milk" : "milk-skim";
  let milkPortions = milk === "whole" ? 2 : 1.5;
  // 蛋白类食物的每日上限（份）。减脂时主食不够，就退到建议量的下沿
  const bulkMix = [
    ["fish", 1],
    ["poultry", 1.5],
    ["beef-lean", 0.875],
  ];
  const slimMix = [
    ["fish", 1],
    ["poultry", 1],
    ["beef-lean", 0.25],
  ];
  const slimMixLow = [
    ["fish", 0.6],
    ["poultry", 0.8],
    ["beef-lean", 0.25],
  ];
  let mix = slim ? slimMix : bulkMix;
  let nutPortions = slim ? 2 / 3 : 1;
  let fruitPortions = slim ? 4 / 3 : 5 / 3;
  let soyPortions = slim ? 1.25 : 1;
  let vegPortions = slim ? 2 : 1.5;
  let oilMax = slim ? 2.5 : 3;
  const grainFloor = 150; // 减重期谷薯类每天的下限（克）
  const grain = EXCHANGE_BY_ID["grain-raw"];
  const sum = (rows, k) => rows.reduce((a, [id, n]) => a + EXCHANGE_BY_ID[id][k] * n, 0);
  const totalN = (rows) => rows.reduce((a, [, n]) => a + n, 0);
  const fixedNow = () => [
    ["soybean", soyPortions],
    ["egg", 1],
    [milkId, milkPortions],
    ["veg-mixed", vegPortions],
    ["fruit-mixed", fruitPortions],
    ["nut-high-fat", nutPortions],
  ];

  const iterate = () => {
    const fixed = fixedNow();
    let g = 0;
    let x = [];
    let o = 0;
    let left = 0;
    for (let i = 0; i < 30; i++) {
      left = Math.max(0, protein - sum(fixed, "protein") - grain.protein * g);
      x = [];
      for (const [id, cap] of mix) {
        const n = Math.min(cap, left / EXCHANGE_BY_ID[id].protein);
        if (n > 0.01) {
          x.push([id, n]);
          left -= n * EXCHANGE_BY_ID[id].protein;
        }
      }
      const fatLeft = fat - sum(fixed, "fat") - sum(x, "fat") - grain.fat * g;
      o = clamp(fatLeft / 10, 0, oilMax);
      g = Math.max(0, kcal / 90 - totalN(fixed) - totalN(x) - o);
    }
    return { g, x, o, left, fatLeft: fat - sum(fixed, "fat") - sum(x, "fat") - grain.fat * g };
  };

  let r = iterate();
  let nutDropped = false;
  let meatLowered = false;
  let toMinimum = false;
  let oilCapped = false;
  if (slim) {
    if (r.g * 25 < grainFloor && nutPortions > 0) {
      nutPortions = 0;
      nutDropped = true;
      r = iterate();
    }
    if (r.g * 25 < grainFloor) {
      mix = slimMixLow;
      meatLowered = true;
      r = iterate();
    }
    if (r.g * 25 < grainFloor && oilMax > 1.5) {
      // 还是主食不够：烹调油压到 15 克（官方 1200 千卡示例食谱的用油量）
      oilMax = 1.5;
      oilCapped = true;
      r = iterate();
    }
    if (r.g * 25 < grainFloor) {
      // 热量很低：豆制品、奶、蔬菜退到建议量的下限（大豆 15 克、奶 300 毫升、蔬菜 300 克）
      soyPortions = 0.75;
      milkPortions = Math.min(milkPortions, 1.13);
      vegPortions = 1.2;
      toMinimum = true;
      r = iterate();
    }
    // 蛋白类到了建议量的上限还差蛋白质：先把奶往每天 500 克补，前提是补了之后主食还够
    if (r.left > 0.5 && milkPortions < 1.85) {
      const add = Math.min(r.left / EXCHANGE_BY_ID[milkId].protein, 1.85 - milkPortions);
      if (add > 0.05) {
        const before = milkPortions;
        milkPortions = before + add;
        const trial = iterate();
        if (trial.g * 25 >= grainFloor) r = trial;
        else milkPortions = before;
      }
    }
  } else if (milkPortions < 3 && r.g * 25 > 300) {
    // 不减脂：主食明显超过宝塔范围时，先把全脂奶从 300 克补到 450 克（宝塔上限 500 克）
    milkPortions = 3;
    r = iterate();
  }

  const fixed = fixedNow();
  const { g, x, o, left } = r;
  const fatLeft = r.fatLeft;

  const row = (id, n) => {
    const it = EXCHANGE_BY_ID[id];
    return { id, name: it.name, group: it.group, portions: r2(n), gramsPer: it.grams, grams: r0(it.grams * n), kcal: 90 * n, protein: it.protein * n, fat: it.fat * n, carb: it.carb * n };
  };
  const rows = [...fixed.map(([id, n]) => row(id, n)), ...x.map(([id, n]) => row(id, n)), row("oil", o), row("grain-raw", g)];
  const total = {
    kcal: r0(rows.reduce((a, r) => a + r.kcal, 0)),
    protein: r1(rows.reduce((a, r) => a + r.protein, 0)),
    fat: r1(rows.reduce((a, r) => a + r.fat, 0)),
    carb: r1(rows.reduce((a, r) => a + r.carb, 0)),
  };

  const notes = [];
  const grainGrams = r0(25 * g);
  const grainRange = slim ? [grainFloor, 300] : [200, 300];
  if (grainGrams < grainRange[0]) notes.push(`主食折合生重 ${grainGrams} 克，低于建议的 ${grainRange[0]}~${grainRange[1]} 克：这份热量里蛋白质目标偏高。可以把蛋白质降到 1.2~1.3 克/千克，或接受较少的主食。`);
  else if (grainGrams > grainRange[1]) {
    const extra = r0((grainGrams - grainRange[1]) / 25);
    notes.push(`主食折合生重 ${grainGrams} 克，高于膳食宝塔的 200~300 克（宝塔是按 1600~2400 千卡设计的）。热量需求高时肉和油都到了上限，多出来的只能给主食：可以把其中约 ${extra} 份（${extra * 90} 千卡）换成能量密度高的食物，比如再加一份酸奶或全脂奶、坚果、芝士、牛油果，或练后加一勺蛋白粉，按包装上的营养成分表核算。`);
  }
  if (left > 0.5) notes.push(`蛋白类食物已到建议的每日上限，还差约 ${r0(left)} 克蛋白质：用脱脂奶、蛋清、豆干或蛋白粉补，按包装上的营养成分表核算（见 menu 子命令的 per100g 写法）。`);
  if (nutDropped) notes.push("为了给主食留出热量，这一天没排坚果。坚果不是必须的，想吃就从烹调油里扣掉等量的脂肪。");
  if (meatLowered) notes.push("鱼和肉按建议量的下沿配的（水产约 45 克、畜禽肉约 45 克），为的是让主食够 150 克。");
  if (oilCapped) notes.push("烹调油压到了 15 克（官方 1200 千卡示例食谱的用油量），多出来的热量给了主食。");
  if (fatLeft < -1) notes.push("食物自带的脂肪已经超过脂肪目标，烹调油尽量少放，肉类一律选瘦肉。");
  else if (o >= oilMax && fatLeft > 1 && !oilCapped) notes.push(`烹调油已到每天 ${r0(10 * oilMax)} 克的上限，多出来的约 ${r0(fatLeft - 10 * oilMax)} 克脂肪换成了主食。`);
  if (toMinimum) {
    // 奶后来可能又补回去了，所以这里按最终的量说
    const milkGrams = r0(EXCHANGE_BY_ID[milkId].grams * milkPortions);
    notes.push(`热量很低：豆制品和蔬菜按建议量的下限配的（大豆 15 克、蔬菜 300 克${milkGrams <= 320 ? "、奶 300 毫升" : ""}）。这样的热量已经贴着下限，别再往下压。`);
  }
  const animalGrams = r0(60 + x.reduce((a, [id, n]) => a + EXCHANGE_BY_ID[id].grams * n, 0));
  if (!slim && animalGrams > 200) notes.push(`鱼禽肉蛋合计 ${animalGrams} 克，高于膳食宝塔的 120~200 克（宝塔按 1600~2400 千卡设计，热量需求高时各类食物都会上去）。畜禽肉每周不要超过 500 克，蛋白质多交给奶、蛋、豆制品。`);
  const diff = {
    kcal: total.kcal - kcal,
    protein: r1(total.protein - protein),
    fat: r1(total.fat - fat),
    carb: r1(total.carb - carb),
  };
  return { goal, milk, rows, total, targets: { kcal, protein, fat, carb }, diff, extraProtein: r1(left), grainGrams, animalGrams, nutDropped, meatLowered, oilCapped, toMinimum, notes };
}

function portionsMarkdown(p) {
  const f1 = (x) => r1(x).toString();
  const rows = p.rows.map((r) => [
    r.group === "oil" ? "烹调油" : EXCHANGE_GROUPS.find((g) => g.id === r.group).name,
    r.name,
    r.portions,
    `${r.grams} 克`,
    f1(r.kcal),
    f1(r.protein),
    f1(r.fat),
    f1(r.carb),
  ]);
  rows.push(["合计", "", "", "", f1(p.total.kcal), f1(p.total.protein), f1(p.total.fat), f1(p.total.carb)]);
  rows.push(["目标", "", "", "", p.targets.kcal, p.targets.protein, p.targets.fat, p.targets.carb]);
  const conv = [
    "换算：主食 1 份 = 生米面 25 克 = 米饭 75 克 = 馒头 35 克；脱脂奶 1 份 = 265 克，全脂奶 1 份 = 150 克；",
    "鱼类 1 份 = 75 克，禽肉 1 份 = 50 克，瘦肉（脂肪 ≤5%）1 份 = 80 克，蛋 1 份 = 60 克，大豆 1 份 = 黄豆 20 克 = 北豆腐 90 克 = 豆浆 330 克，坚果 1 份 = 15 克。",
  ];
  return [
    "## 食物交换份（每份 90 千卡）",
    "",
    mdTable(["类别", "食物", "份数/天", "折合", "能量", "蛋白质", "脂肪", "碳水"], rows),
    "",
    ...conv,
    "",
    ...(p.notes.length ? ["提示：", "", ...p.notes.map((n) => `- ${n}`), ""] : []),
    "",
  ].join("\n");
}

// ---------- menu ----------

const ITEM_RE = /^(.+?)\s*(\d+(?:\.\d+)?)\s*(?:g|G|克|毫升|ml|mL)?$/;

/** 一项食物的营养：带 per100g 的按每 100 克折算；带 kcal 的按整份；否则查食物交换表。 */
export function itemNutrition(it) {
  if (it.per100g) {
    const grams = num(it.grams, `“${it.food}”的克数`);
    const p = Number(it.per100g.protein ?? 0);
    const f = Number(it.per100g.fat ?? 0);
    const c = Number(it.per100g.carb ?? 0);
    const kcal = it.per100g.kcal === undefined ? 4 * p + 9 * f + 4 * c : Number(it.per100g.kcal);
    const k = grams / 100;
    return { name: String(it.food), grams, note: "按营养成分表", kcal: kcal * k, protein: p * k, fat: f * k, carb: c * k, veg: 0, oil: 0, group: "custom" };
  }
  if (it.kcal !== undefined) {
    return {
      name: String(it.food),
      grams: it.grams === undefined ? null : Number(it.grams),
      note: "按整份计",
      kcal: Number(it.kcal),
      protein: Number(it.protein ?? 0),
      fat: Number(it.fat ?? 0),
      carb: Number(it.carb ?? 0),
      veg: 0,
      oil: 0,
      group: "custom",
    };
  }
  const food = findFood(it.food);
  if (!food) return null;
  const grams = num(it.grams, `“${it.food}”的克数`, { min: 0.1 });
  const k = grams / food.grams;
  // 表里显示的是菜单里写的叫法，换算时按哪个条目算另记一笔
  return { name: String(it.food), basis: food.name, grams, note: food.examples ? `${food.examples.split("、")[0]}等同类` : "", kcal: 90 * k, protein: food.protein * k, fat: food.fat * k, carb: food.carb * k, veg: food.group === "veg" ? grams : 0, oil: food.group === "oil" ? grams : 0, group: food.group };
}

function parseItem(raw, where) {
  if (typeof raw === "string") {
    const m = ITEM_RE.exec(raw.trim());
    if (!m) die(`“${where}”这一项“${raw}”看不懂。写成 {"food":"馒头","grams":70}，或“馒头 70”。`);
    return { food: m[1].trim(), grams: Number(m[2]) };
  }
  if (!raw || typeof raw !== "object" || raw.food === undefined) die(`“${where}”缺少 food 字段。`);
  return raw;
}

export function evaluateMenu(menu, target = null, { goal = "fatloss" } = {}) {
  if (!menu || !Array.isArray(menu.meals)) die("菜单要有 meals 数组，每餐 { name, items: [...] }。");
  const meals = [];
  const unknown = [];
  (menu.meals).forEach((meal, mi) => {
    const items = [];
    (meal.items || []).forEach((raw, ii) => {
      const it = parseItem(raw, `${meal.name || `第 ${mi + 1}餐`}第 ${ii + 1}`);
      const n = itemNutrition(it);
      if (!n) unknown.push(String(it.food));
      else items.push(n);
    });
    const sum = (k) => items.reduce((a, n) => a + n[k], 0);
    meals.push({ name: String(meal.name || `第 ${mi + 1}餐`), items, kcal: sum("kcal"), protein: sum("protein"), fat: sum("fat"), carb: sum("carb"), veg: sum("veg"), oil: sum("oil") });
  });
  if (unknown.length) die(`这些食物不在内置的食物交换表里：${[...new Set(unknown)].join("、")}。内置的只有《成人肥胖食养指南（2024年版）》附录 2 的 6 类食物（用 exchange 子命令查看）；包装食品请带上营养成分表的数值：{"food":"即食鸡胸","grams":100,"per100g":{"kcal":197,"protein":15.4,"fat":10,"carb":5}}；拿不准归哪一类的，换成表内的同类食物。`);
  const sum = (k) => meals.reduce((a, m) => a + m[k], 0);
  const total = { kcal: sum("kcal"), protein: sum("protein"), fat: sum("fat"), carb: sum("carb"), veg: sum("veg"), oil: sum("oil") };
  const shares = total.kcal > 0 ? { protein: (4 * total.protein) / total.kcal, fat: (9 * total.fat) / total.kcal, carb: (4 * total.carb) / total.kcal } : { protein: 0, fat: 0, carb: 0 };
  const warnings = [];
  let diff = null;
  let verdict = "没有给目标，只核算不计好坏。";
  if (target && target.kcal) {
    const ad = Math.abs(total.kcal - target.kcal) / target.kcal;
    diff = { kcal: total.kcal - target.kcal, pct: (total.kcal - target.kcal) / target.kcal, protein: total.protein - target.protein, fat: total.fat - target.fat, carb: total.carb - target.carb };
    verdict = ad <= 0.05 ? "能量达标（与目标相差不到 5%）" : ad <= 0.1 ? "接近目标（相差 5%~10%）" : `偏离目标（相差 ${pct(ad)}）`;
    if (total.protein < 0.9 * target.protein) warnings.push(`蛋白质比目标少 ${r0(target.protein - total.protein)} 克。`);
    else if (total.protein > 1.25 * target.protein) warnings.push(`蛋白质比目标多 ${r0(total.protein - target.protein)} 克。`);
    if (diff.carb < -0.2 * target.carb) warnings.push(`碳水比目标少 ${r0(-diff.carb)} 克，主食可能给少了。`);
    if (diff.fat > 0.25 * target.fat) warnings.push(`脂肪比目标多 ${r0(diff.fat)} 克，多半是烹调油或高脂肉类。`);
  }
  if (shares.fat > 0.3) warnings.push(`脂肪供能比 ${pct(shares.fat)}，超过 30%。`);
  if (shares.carb < 0.45) warnings.push(`碳水供能比 ${pct(shares.carb)}，偏低。`);
  if (total.veg > 0 && total.veg < 300) warnings.push(`蔬菜约 ${r0(total.veg)} 克，不到每天 300 克。`);
  if (total.veg === 0) warnings.push("菜单里没有蔬菜。");
  if (!meals.some((m) => m.items.some((n) => n.group === "soy_dairy"))) warnings.push("没有奶类或豆制品。");
  // 烹调油的上限：减重期 20~25 克，其他目标 25~30 克（《成人肥胖食养指南（2024年版）》、《中国居民膳食指南（2022）》）
  if (total.oil > (goal === "fatloss" ? 25 : 30)) warnings.push(`烹调油约 ${r0(total.oil)} 克，超过每天 ${goal === "fatloss" ? "20~25" : "25~30"} 克的上限。`);
  // 一餐的蛋白质下限：给了目标就按三餐分配算（晚餐占三成，再留两成余量，封顶 25 克）；没给目标按 Leidy 等的每餐 25~30 克。
  // 只看正餐：名字里带早、午、晚餐的，或者没起名字但能量占到全天四分之一以上的；加餐不按这个要求
  const mealMin = target && target.protein ? Math.min(25, r1(0.24 * target.protein)) : 25;
  for (const m of meals) {
    const main = /早|午|晚/.test(m.name) || (total.kcal > 0 && m.kcal >= 0.25 * total.kcal);
    if (main && m.items.length && m.protein < mealMin) {
      warnings.push(
        target && target.protein
          ? `“${m.name}”蛋白质 ${r0(m.protein)} 克，偏少（按三餐分配，一餐宜有 ${r0(mealMin)} 克以上）。`
          : `“${m.name}”蛋白质 ${r0(m.protein)} 克，不到 25 克（Leidy 等，2015 建议每餐 25~30 克）。`
      );
    }
  }
  return { date: menu.date ?? null, meals, total, shares, target, diff, verdict, warnings };
}

function menuMarkdown(r) {
  const f1 = (x) => r1(x).toString();
  const rows = [];
  for (const m of r.meals) {
    m.items.forEach((n, i) => rows.push([i === 0 ? m.name : "", n.basis && n.basis !== n.name ? `${n.name}（按${n.basis}）` : n.name, n.grams === null ? "—" : `${r1(n.grams)} 克`, f1(n.kcal), f1(n.protein), f1(n.fat), f1(n.carb)]));
    rows.push([`**${m.name}小计**`, "", "", `**${f1(m.kcal)}**`, `**${f1(m.protein)}**`, `**${f1(m.fat)}**`, `**${f1(m.carb)}**`]);
  }
  const t = r.total;
  rows.push(["**全天合计**", "", "", `**${f1(t.kcal)}**`, `**${f1(t.protein)}**`, `**${f1(t.fat)}**`, `**${f1(t.carb)}**`]);
  if (r.target && r.target.kcal) rows.push(["目标", "", "", r.target.kcal, r.target.protein, r.target.fat, r.target.carb]);
  const mealRows = r.meals.map((m) => [m.name, f1(m.kcal), t.kcal > 0 ? pct(m.kcal / t.kcal) : "—", f1(m.protein)]);
  const cmp = [];
  if (r.diff) {
    const d = r.diff;
    cmp.push(`能量 ${t.kcal >= r.target.kcal ? "+" : ""}${r0(d.kcal)} 千卡（${d.pct >= 0 ? "+" : ""}${pct(d.pct, 1)}）；蛋白质 ${r1(d.protein)} 克，脂肪 ${r1(d.fat)} 克，碳水 ${r1(d.carb)} 克。`);
  }
  return [
    "## 菜单核算",
    "",
    mdTable(["餐次", "食物", "用量", "能量", "蛋白质", "脂肪", "碳水"], rows),
    "",
    `供能比：蛋白质 ${pct(r.shares.protein)}，脂肪 ${pct(r.shares.fat)}，碳水 ${pct(r.shares.carb)}。`,
    "",
    "### 各餐占比（参考早中晚 3:4:3）",
    "",
    mdTable(["餐次", "能量", "占比", "蛋白质"], mealRows),
    "",
    `**结论：${r.verdict}**`,
    ...(cmp.length ? ["", ...cmp] : []),
    ...(r.warnings.length ? ["", "提示：", "", ...r.warnings.map((w) => `- ${w}`)] : []),
    "",
  ].join("\n");
}

// ---------- calibrate ----------

/**
 * 用打卡记录反推真实消耗：估算消耗 = 平均摄入 − 体重每天变化 × 7700。
 * 至少要 14 天、5 次称重、并且大部分天数记了摄入；达不到就不给数，免得拿噪声当结论。
 */
export function calibrate(rows, { days = 21, end = null } = {}) {
  const endDate = end ? parseDate(end) : new Date();
  if (!endDate) die(`日期看不懂：${end}，要写成 YYYY-MM-DD`);
  const startDate = addDays(endDate, -(days - 1));
  const lo = fmtDate(startDate);
  const hi = fmtDate(endDate);
  const sorted = rows.filter((r) => typeof r.date === "string" && r.date >= lo && r.date <= hi).sort((a, b) => a.date.localeCompare(b.date));
  const weigh = sorted.filter((r) => Number(r.weight) > 0);
  const eaten = sorted.filter((r) => Number(r.kcal) > 0);
  const span = weigh.length >= 2 ? diffDays(parseDate(weigh[0].date), parseDate(weigh[weigh.length - 1].date)) + 1 : 0;
  if (weigh.length < 5 || span < 14) {
    return { ok: false, from: lo, to: hi, weighIns: weigh.length, span, reason: `称重记录不够（${weigh.length} 次、跨 ${span} 天）。至少要 14 天里称 5 次以上，才能把水分波动平均掉。` };
  }
  if (eaten.length < Math.ceil(days * 0.5)) {
    return { ok: false, from: lo, to: hi, weighIns: weigh.length, span, reason: `只有 ${eaten.length} 天记了摄入量。至少一半的天数有记录，才能反推消耗。` };
  }
  const base = startDate;
  const k = slope(weigh.map((r) => [diffDays(base, parseDate(r.date)), Number(r.weight)]));
  const first3 = mean(weigh.slice(0, 3).map((r) => Number(r.weight)));
  const last3 = mean(weigh.slice(-3).map((r) => Number(r.weight)));
  const avgIntake = mean(eaten.map((r) => Number(r.kcal)));
  const notes = [];
  if (Math.abs(k * 7) > lossLimit(Number(weigh[0].weight))) notes.push("每周体重变化超过 1%（或 1 千克），多半是水分、称量条件不一致或记录漏记，反推出来的数不可靠。");
  if (eaten.length < days * 0.8) notes.push(`只有 ${eaten.length}/${days} 天记了摄入，没记的天数如果吃得不一样，反推会有偏差。`);
  return {
    ok: true,
    from: weigh[0].date,
    to: weigh[weigh.length - 1].date,
    weighIns: weigh.length,
    intakeDays: eaten.length,
    span,
    slopePerDay: r3(k),
    perWeek: r2(k * 7),
    first3: r2(first3),
    last3: r2(last3),
    avgIntake: r0(avgIntake),
    tdeeEst: r0(avgIntake - k * KCAL_PER_KG),
    kcalPerKg: KCAL_PER_KG,
    notes,
  };
}

const lossLimit = (w) => Math.min(1, 0.01 * w);

function calibrateMarkdown(r) {
  if (!r.ok) return ["## 消耗校准", "", `数据还不够：${r.reason}`, ""].join("\n");
  const dir = r.perWeek < -0.05 ? "在降" : r.perWeek > 0.05 ? "在升" : "基本持平";
  return [
    "## 消耗校准",
    "",
    mdTable(
      ["项目", "数值", "说明"],
      [
        ["统计区间", `${r.from} 至 ${r.to}`, `${r.weighIns} 次称重，${r.intakeDays} 天有摄入记录`],
        ["体重走势", `每周 ${r.perWeek > 0 ? "+" : ""}${r.perWeek} 千克`, `前三次均值 ${r.first3} 千克，后三次均值 ${r.last3} 千克，${dir}`],
        ["平均摄入", `${r.avgIntake} 千卡/天`, "按你记录的天数算"],
        ["反推的每日消耗", `约 ${r.tdeeEst} 千卡`, "估算：平均摄入 − 每天体重变化 × 7700 千卡（每千克体重的能量，通行约定系数）"],
      ],
    ),
    "",
    "这才是你自己的消耗。公式算的数和它差多少，热量目标就该挪多少：减脂就在它下面留 300~500 千卡，增肌就在它上面加 10%~20%。",
    "",
    ...(r.notes.length ? r.notes.map((n) => `- ${n}`) : []),
    "",
  ].join("\n");
}

// ---------- exchange ----------

function exchangeMarkdown(groupId) {
  const groups = groupId ? EXCHANGE_GROUPS.filter((g) => g.id === groupId) : EXCHANGE_GROUPS;
  if (!groups.length) die(`类别要填 grain、veg、fruit、protein、nut、soy_dairy，收到的是：${groupId}`);
  return groups
    .map((g) => [
      `### ${g.name}`,
      "",
      mdTable(["食物", "每份", "能量", "蛋白质", "脂肪", "碳水", "举例"], g.items.map((it) => [it.name, `${it.grams} 克`, it.kcal, it.protein, it.fat, it.carb, it.examples])),
      "",
    ].join("\n"))
    .join("\n");
}

// ---------- 命令行 ----------

function loadTargets(args) {
  if (args.targets) return readJson(String(args.targets));
  if (args.dir) {
    const p = join(coachDir(args), "targets.json");
    return existsSync(p) ? readJson(p) : null;
  }
  return null;
}

function main() {
  const args = parseArgs();
  const cmd = args._[0];
  if (args.help === true || !cmd) {
    console.log(USAGE);
    return;
  }
  const emit = (md, data) => {
    if (args.json === true) console.log(JSON.stringify(data, null, 2));
    else process.stdout.write(md);
  };

  if (cmd === "targets") {
    const saved = loadTargets(args);
    const person = (saved && saved.person) || {};
    const t = computeTargets({
      sex: args.sex ?? person.sex,
      age: args.age ?? person.age,
      height: args.height ?? person.height,
      weight: args.weight ?? person.weight,
      activity: args.activity ?? person.activity,
      formula: args.formula ?? person.formula,
      goal: args.goal ?? (saved && saved.goal) ?? undefined,
      kcal: args.kcal,
      protein: args.protein,
      proteinRate: args["protein-rate"],
      deficit: args.deficit,
      surplusPct: args["surplus-pct"],
      fatPct: args["fat-pct"],
    });
    if (args.save === true) {
      const dir = coachDir(args);
      const data = saved || readTargets(dir);
      data.person = t.person;
      data.goal = t.goal;
      data.nutrition = {
        kcal: t.kcal, protein: t.protein, fat: t.fat, carb: t.carb, fibre: t.limits.fibreG,
        bmr: t.energy.bmr, tdee: t.energy.tdee, deficit: t.energy.deficit, surplusPct: t.energy.surplusPct, shares: t.shares,
      };
      const p = saveTargets(dir, data, { what: "nutrition", kcal: t.kcal, protein: t.protein, fat: t.fat, carb: t.carb, note: args.note ? String(args.note) : "设定营养目标" });
      console.error(`已保存：${p}`);
    }
    emit(targetsMarkdown(t), t);
    return;
  }

  if (cmd === "portions") {
    const saved = loadTargets(args);
    const n = (saved && saved.nutrition) || {};
    const p = computePortions({
      kcal: args.kcal ?? n.kcal,
      protein: args.protein ?? n.protein,
      fat: args.fat ?? n.fat,
      carb: args.carb ?? n.carb,
      goal: args.goal ?? (saved && saved.goal) ?? undefined,
      milk: args.milk ?? undefined,
    });
    emit(portionsMarkdown(p), p);
    return;
  }

  if (cmd === "menu") {
    if (!args.file) die("菜单核算要给 --file <菜单.json>。");
    const saved = loadTargets(args);
    const n = (saved && saved.nutrition) || {};
    const hasTarget = args.kcal !== undefined || (saved && n.kcal);
    const target = hasTarget ? { kcal: Number(args.kcal ?? n.kcal), protein: Number(args.protein ?? n.protein ?? 0), fat: Number(args.fat ?? n.fat ?? 0), carb: Number(args.carb ?? n.carb ?? 0) } : null;
    const r = evaluateMenu(readJson(String(args.file)), target, { goal: args.goal ?? (saved && saved.goal) ?? "fatloss" });
    emit(menuMarkdown(r), r);
    return;
  }

  if (cmd === "calibrate") {
    const dir = coachDir(args);
    const { rows, bad } = readJsonl(join(dir, "checkin.jsonl"));
    if (bad.length) console.error(`提示：checkin.jsonl 里有 ${bad.length} 行坏了（第 ${bad.join("、")} 行），已跳过。`);
    const r = calibrate(rows, { days: args.days === undefined ? 21 : num(args.days, "统计天数（--days）", { min: 14, max: 120 }), end: args.end });
    emit(calibrateMarkdown(r), r);
    return;
  }

  if (cmd === "exchange") {
    process.stdout.write(exchangeMarkdown(args.group ? String(args.group) : null) + "\n");
    return;
  }
  die(`不认识的子命令：${cmd}\n${USAGE}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) main();
