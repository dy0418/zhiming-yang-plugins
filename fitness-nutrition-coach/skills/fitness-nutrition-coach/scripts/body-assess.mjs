#!/usr/bin/env node
// 身体评估：BMI、腰围、理想体重、基础代谢、能量消耗估算、到目标体重的周数。零依赖，需要 Node.js 18 及以上。
//
//   node body-assess.mjs assess --sex male --age 40 --height 172 --weight 76 [--waist 92] [--bodyfat 25]
//        [--activity low|moderate|high] [--formula hb|msj] [--target-weight 70] [--json] [--out <结果.json>]
//
// 判定标准用国家卫健委《体重管理指导原则（2024年版）》（成人，18 岁及以上）；基础代谢和能量消耗的算法
// 照《成人肥胖食养指南（2024年版）》附录 6。公式给的都是人群平均值，个人的真实消耗以两周以上的体重走势校准为准。

import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { parseArgs, die, num, normSex, r1, r2, mdTable, writeText } from "./lib/cli.mjs";
import { bmiClass, waistClass, BMR_FORMULAS, ACTIVITY_PRESETS, ENERGY_REQUIREMENT, estimateTdee } from "./lib/exchange-data.mjs";
import { lossBand, gainBand } from "./lib/goal-data.mjs";

const USAGE = `用法：node body-assess.mjs assess --sex male|female --age 岁 --height 厘米 --weight 千克
      [--waist 厘米] [--bodyfat 百分比] [--activity low|moderate|high] [--formula hb|msj]
      [--target-weight 千克] [--json] [--out 结果.json]`;

export function assess(input) {
  const sex = normSex(input.sex);
  const age = num(input.age, "年龄（--age）", { min: 2, max: 120 });
  const height = num(input.height, "身高厘米（--height）", { min: 50, max: 250 });
  const weight = num(input.weight, "体重千克（--weight）", { min: 10, max: 400 });
  const waist = input.waist === undefined ? null : num(input.waist, "腰围厘米（--waist）", { min: 30, max: 250 });
  const bodyfat = input.bodyfat === undefined ? null : num(input.bodyfat, "体脂率百分比（--bodyfat）", { min: 2, max: 70 });
  const target = input.targetWeight === undefined ? null : num(input.targetWeight, "目标体重千克（--target-weight）", { min: 10, max: 400 });
  const activity = input.activity === undefined ? "low" : String(input.activity);
  const formula = input.formula === undefined ? "hb" : String(input.formula);
  if (!ACTIVITY_PRESETS[activity]) die(`活动水平要填 low、moderate 或 high，收到的是：${activity}`);
  if (!BMR_FORMULAS[formula]) die(`公式要填 hb 或 msj，收到的是：${formula}`);

  const h = height / 100;
  const bmi = weight / (h * h);
  const cls = bmiClass(bmi);
  const adult = age >= 18;
  const out = {
    sex,
    age,
    height,
    weight,
    bmi: r1(bmi),
    bmiLabel: adult ? cls.label : "成人标准不适用（未满 18 岁）",
    bmiRange: { lo: r1(18.5 * h * h), hi: r1(23.9 * h * h) },
    idealWeight: r1(height - 105),
    idealRange: { lo: r1((height - 105) * 0.9), hi: r1((height - 105) * 1.1) },
    waist,
    waistLabel: waist === null ? null : waistClass(sex, waist).label,
    waistToHeight: waist === null ? null : r2(waist / height),
    bodyfat,
    fatKg: bodyfat === null ? null : r1((weight * bodyfat) / 100),
    leanKg: bodyfat === null ? null : r1(weight * (1 - bodyfat / 100)),
  };

  const energy = estimateTdee({ sex, age, height, weight, activity, formula });
  const other = formula === "hb" ? "msj" : "hb";
  out.energy = {
    activity,
    activityLabel: ACTIVITY_PRESETS[activity].label,
    formula,
    bmr: r0(energy.bmr),
    bmrOtherFormula: r0(estimateTdee({ sex, age, height, weight, activity, formula: other }).bmr),
    tdee: r0(energy.tdee),
    driRange: ENERGY_REQUIREMENT[sex][activity],
  };

  if (target !== null) {
    const delta = target - weight;
    const band = delta < 0 ? lossBand(weight) : gainBand(weight);
    out.target = {
      weight: target,
      deltaKg: r1(delta),
      weeklyLo: r2(band.lo),
      weeklyHi: r2(band.hi),
      weeksFast: Math.ceil(Math.abs(delta) / band.hi),
      weeksSlow: Math.ceil(Math.abs(delta) / band.lo),
      bodyfatIfLeanKept: out.leanKg === null ? null : r1(((target - out.leanKg) / target) * 100),
    };
  }

  out.flags = [];
  const flag = (level, text) => out.flags.push({ level, text });
  if (!adult) flag("stop", "未满 18 岁：儿童青少年按性别年龄别 BMI 判定（WS/T 586—2018），本脚本的成人标准不适用；需要减重的儿童不建议节食和快速减重，请找儿科或营养专业人员。");
  if (age >= 80) flag("warn", "80 岁以上：BMI 适宜范围为 22.0~26.9，不要按成人的 18.5~24 去要求。");
  else if (age >= 65) flag("warn", "65 岁及以上：属于老年人群，先评估骨骼肌肉状况和慢性病，减重在医生或专业人员指导下进行。");
  if (adult) {
    if (bmi < 18.5) flag("info", "体重过低：目标是增加瘦体重而不是减脂肪。保证三餐能量充足，多吃坚果、肉类、全脂奶制品等高营养密度食物，以抗阻运动为主。");
    else if (bmi < 24) {
      if (waist !== null && waistClass(sex, waist).code === "central") flag("info", "体重正常但腰围超标：脂肪主要堆在腹部，重点是通过抗阻训练增加肌肉、减少腰围，而不是继续称体重。");
      else if (target !== null && target < weight) flag("info", "体重在正常范围：可以把目标改成力量、围度和体脂，不建议单纯追求更低的体重。");
    } else if (bmi < 28) flag("info", "超重：以生活方式干预为主，初始目标每周减轻 0.5~1 千克、每月 2~4 千克，6 个月内减轻当前体重的 5%~15% 并维持。");
    else if (bmi < 32.5) {
      flag("info", "肥胖：初始目标每周减轻 0.5~1 千克，6 个月内减轻当前体重的 5%~15% 并维持。");
      flag("refer", "BMI ≥28：若 3~6 个月生活方式干预仍减不到 5%，或 BMI ≥24 且合并高血压、血脂异常、脂肪肝、睡眠呼吸暂停等，可以就医评估是否加用药物（见《肥胖症诊疗指南（2024年版）》）。");
    } else if (bmi < 37.5) {
      flag("info", "中、重度肥胖：按现体重的 5%、10%、15% 设阶段性目标，周期 3~6 个月，定期评估。");
      flag("refer", "BMI ≥32.5：经生活方式和内科治疗无效时，可在充分评估后考虑手术，这类决定由医院做出。");
    } else {
      flag("warn", "重度肥胖（BMI ≥37.5）：以有氧运动为主，从低强度开始，单次从 30 分钟逐渐加到 60~120 分钟；有关节活动障碍先做功能康复。");
      flag("refer", "重度肥胖开始高强度运动前应做全面的医学评估，建议在医生或专业人员指导下开始。");
    }
    if (waist !== null && waistClass(sex, waist).code === "central") flag("info", "中心型肥胖：腰围单独超标就算。减重期间腰围和体重一起量，腰围缩小说明减掉的是腹部脂肪。");
    if (bmi < 18.5 && target !== null && target < weight) flag("stop", "体重已经过低，不应再减重。先确认减重的原因；如果停不下来，建议就医。");
  }
  return out;
}

const r0 = (x) => Math.round(x);

function markdown(r) {
  const rows = [
    ["BMI", `${r.bmi} 千克/平方米`, r.bmiLabel],
    ["正常范围的体重", `${r.bmiRange.lo} ~ ${r.bmiRange.hi} 千克`, "BMI 18.5~23.9 对应的体重"],
    ["理想体重", `${r.idealWeight} 千克（${r.idealRange.lo} ~ ${r.idealRange.hi}）`, "身高（厘米）− 105；±10% 是临床常用的范围，属经验口径"],
  ];
  if (r.waist !== null) rows.push(["腰围", `${r.waist} 厘米`, `${r.waistLabel}（男 ≥90、女 ≥85 为中心型肥胖）`]);
  if (r.waist !== null) rows.push(["腰高比", `${r.waistToHeight}`, "只报数值：本插件没有核到可靠的判定界值，不据此下结论"]);
  if (r.bodyfat !== null) rows.push(["体脂", `${r.bodyfat}%，脂肪约 ${r.fatKg} 千克，去脂体重约 ${r.leanKg} 千克`, "体脂率来自体脂秤时误差较大，用来看趋势"]);
  const e = r.energy;
  const energyRows = [
    ["活动水平", e.activityLabel],
    ["基础代谢率", `${e.bmr} 千卡/天`, `${BMR_FORMULAS[e.formula].label}`],
    ["基础代谢率（另一公式对照）", `${e.bmrOtherFormula} 千卡/天`, "两个公式差出一两成很常见"],
    ["总能量消耗（估算）", `${e.tdee} 千卡/天`, "《成人肥胖食养指南（2024年版）》附录 6 的算法"],
    ["同龄人群能量需要量", `${e.driRange[0]} ~ ${e.driRange[1]} 千卡/天`, "《中国居民膳食营养素参考摄入量 2023 版》，人群参考值"],
  ];
  const t = r.target;
  // 没给目标体重时 out 里根本没有 target 这个字段，所以两种“没有”都要挡住
  const targetRows =
    t == null
      ? []
      : [
          ["与目标的差距", `${t.deltaKg > 0 ? "+" : ""}${t.deltaKg} 千克`],
          [t.deltaKg < 0 ? "每周减重目标" : "每周增重目标", `${t.weeklyLo} ~ ${t.weeklyHi} 千克`],
          ["预计需要", `${t.weeksFast} ~ ${t.weeksSlow} 周`, "按匀速算的理论值；前两周掉得快多半是水分，之后会慢下来"],
          ...(t.bodyfatIfLeanKept === null ? [] : [["到目标时的体脂（假设肌肉不减）", `${t.bodyfatIfLeanKept}%`]]),
        ];
  const flags = r.flags.map((f) => `- ${f.level === "stop" ? "【先处理】" : f.level === "refer" ? "【建议就医】" : f.level === "warn" ? "【注意】" : "【提示】"}${f.text}`);
  return [
    "## 身体评估",
    "",
    mdTable(["指标", "数值", "说明"], rows),
    "",
    "## 能量估算",
    "",
    mdTable(["项目", "数值", "口径"], energyRows),
    "",
    ...(targetRows.length ? ["## 目标推算", "", mdTable(["项目", "数值", "说明"], targetRows), ""] : []),
    ...(flags.length ? ["## 提示", "", ...flags, ""] : []),
    "> 公式算出来的是起点。真正的消耗以之后两三周“吃多少、体重怎么走”反推出来的数为准（见 `nutrition-calc.mjs calibrate`）。",
    "",
  ].join("\n");
}

function main() {
  const args = parseArgs();
  if (args.help === true) {
    console.log(USAGE);
    return;
  }
  if (args._[0] === "assess" || args._.length === 0) {
    const r = assess({
      sex: args.sex,
      age: args.age,
      height: args.height,
      weight: args.weight,
      waist: args.waist,
      bodyfat: args.bodyfat,
      activity: args.activity,
      formula: args.formula,
      targetWeight: args["target-weight"],
    });
    if (args.json === true) console.log(JSON.stringify(r, null, 2));
    else process.stdout.write(markdown(r));
    if (args.out) console.log(`\n已保存：${writeText(String(args.out), JSON.stringify(r, null, 2) + "\n")}`);
    return;
  }
  die(`不认识的用法。${USAGE}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) main();
