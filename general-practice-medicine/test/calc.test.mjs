// 计算核心的测试。期望值都按已核对的原始文献手算后写死在这里，不用脚本自己的结果反过来当期望值。
import test from "node:test";
import assert from "node:assert/strict";
import {
  BMI_BANDS,
  BP_DIA_LEVELS,
  BP_GRADES,
  BP_SYS_LEVELS,
  GESTATION_DAYS,
  SUBSTANCES,
  a1c,
  aStage,
  bmi,
  bloodPressure,
  bpGrade,
  convert,
  creatinineToMgdl,
  egfr,
  fib4,
  gStage,
  osta,
  pregnancy,
} from "../skills/general-practice-medicine/scripts/lib/calc-core.mjs";
import { parseDate } from "../skills/general-practice-medicine/scripts/lib/cli.mjs";

const throws = (fn, pattern) => assert.throws(fn, (e) => e instanceof RangeError && pattern.test(e.message));

// ---------- 体质指数 ----------

test("BMI：172 厘米 78 千克是 26.4，超重，正常体重范围 54.7 到 70.7 千克", () => {
  const r = bmi({ height: 172, weight: 78 });
  assert.equal(r.value, 26.4);
  assert.equal(r.band, "超重");
  assert.equal(r.healthy.from, 54.7);
  assert.equal(r.healthy.to, 70.7);
});

test("BMI 的分档界值是 18.5、24、28（中国成人），按显示的一位小数判断", () => {
  // 身高 100 厘米时体重的千克数就是 BMI
  const at = (weight) => bmi({ height: 100, weight }).band;
  assert.equal(at(18.4), "体重过低");
  assert.equal(at(18.5), "正常");
  assert.equal(at(23.9), "正常");
  assert.equal(at(24.0), "超重");
  assert.equal(at(27.9), "超重");
  assert.equal(at(28.0), "肥胖");
  // 23.96 显示成 24.0，按显示值判超重，不会出现“24.0 正常”
  assert.equal(bmi({ height: 170, weight: 69.3 }).band, "超重");
  assert.equal(bmi({ height: 170, weight: 69.2 }).band, "正常");
  assert.deepEqual(
    BMI_BANDS.map((b) => b.min ?? 0),
    [0, 18.5, 24, 28],
  );
});

test("腰围：男 90、女 85 起是中心性肥胖，男 85、女 80 起是前期", () => {
  const at = (sex, waist) => bmi({ height: 170, weight: 60, waist, sex }).waistBand;
  assert.equal(at("m", 90), "中心性肥胖");
  assert.equal(at("m", 89.9), "中心性肥胖前期");
  assert.equal(at("m", 85), "中心性肥胖前期");
  assert.equal(at("m", 84.9), "腰围未超标");
  assert.equal(at("f", 85), "中心性肥胖");
  assert.equal(at("f", 80), "中心性肥胖前期");
  assert.equal(at("f", 79.9), "腰围未超标");
  // 没给性别时腰围只报数值
  const r = bmi({ height: 170, weight: 60, waist: 100 });
  assert.equal(r.waistBand, null);
  assert.equal(r.waist, 100);
  assert.equal(r.waistToHeight, 0.59);
});

test("80 岁及以上不按成人的四档判定", () => {
  const r = bmi({ height: 170, weight: 80, age: 80 });
  assert.equal(r.value, 27.7);
  assert.match(r.band, /80 岁/);
  assert.ok(r.cautions.some((c) => /22\.0/.test(c)));
  assert.equal(bmi({ height: 170, weight: 80, age: 79 }).band, "超重");
});

test("BMI：身高、体重超出可行范围时直接报错", () => {
  throws(() => bmi({ height: 0, weight: 70 }), /身高/);
  throws(() => bmi({ height: 170, weight: -1 }), /体重/);
  throws(() => bmi({ height: 170, weight: 70, waist: 300 }), /腰围/);
});

// ---------- 肾功能 ----------

test("eGFR：CKD-EPI 2021，58 岁男性肌酐 96 µmol/L 是 79", () => {
  const r = egfr({ age: 58, sex: "m", creatinine: 96 });
  assert.equal(r.value, 79);
  assert.equal(r.unit, "mL/min/1.73m²");
  assert.equal(r.gStage, "G2");
  assert.equal(r.creatinineMgdl, 1.09);
  assert.equal(r.aStage, undefined);
});

test("eGFR：公式在肌酐参照值处连续，随年龄和肌酐下降，同肌酐时女性低于男性", () => {
  const at = (creatinine, extra = {}) => egfr({ age: 50, sex: "f", creatinine, ...extra }).value;
  assert.ok(Math.abs(at(0.69 * 88.4) - at(0.71 * 88.4)) <= 4, "0.7 mg/dL 两侧不应有跳变");
  assert.ok(at(60) > at(90) && at(90) > at(180), "肌酐越高 eGFR 越低");
  assert.ok(egfr({ age: 30, sex: "m", creatinine: 90 }).value > egfr({ age: 70, sex: "m", creatinine: 90 }).value);
  assert.ok(egfr({ age: 50, sex: "f", creatinine: 100 }).value < egfr({ age: 50, sex: "m", creatinine: 100 }).value);
});

// 下面三个精确值专门盯住四个分段系数： Scr/κ 两段各有自己的指数，只有让输入落在对应的那一段、
// 并把差异放大到能改变取整结果，变异才藏不住。
test("eGFR：2021 女性系数 1.012——肌酐恰在参照值上（0.7 mg/dL），40 岁女性是 112", () => {
  // 142 × 0.9938^40 × 1.012 = 112.05 → 112；若误用 2009 版的 1.018 则是 112.72 → 113
  const r = egfr({ age: 40, sex: "f", creatinine: 61.88 });
  assert.equal(r.value, 112);
  // 男性同条件不乘女性系数：142 × 0.9938^40 = 110.7 → 111（κ 处男性用 0.9，见下一条）
});

test("eGFR：2021 男性低肌酐段的 α=−0.302——肌酐低于参照值（0.8 mg/dL），40 岁男性是 115", () => {
  // 142 × 0.8/0.9^−0.302 × 0.9938^40 = 114.7 → 115；若误用女性的 −0.241 则是 113.8 → 114
  const r = egfr({ age: 40, sex: "m", creatinine: 70.72 });
  assert.equal(r.value, 115);
});

test("eGFR：2021 高肌酐段的斜率 −1.2——肌酐 200 µmol/L，40 岁男性是 37", () => {
  // 142 × (200/88.4/0.9)^−1.2 × 0.9938^40 = 36.68 → 37；斜率若误用 2009 版的 −1.209 则是 36.35 → 36
  const r = egfr({ age: 40, sex: "m", creatinine: 200 });
  assert.equal(r.value, 37);
});

test("eGFR：肌酐按 mg/dL 填和按 µmol/L 填，结果一样", () => {
  assert.equal(creatinineToMgdl(88.4, "umol"), 1);
  assert.equal(creatinineToMgdl(1, "mgdl"), 1);
  assert.equal(egfr({ age: 58, sex: "m", creatinine: 1.09, unit: "mgdl" }).value, 79);
  throws(() => creatinineToMgdl(90, "mmol"), /单位/);
});

test("eGFR：2009 版公式的常数与 2021 版不同，结果也不同", () => {
  const a = egfr({ age: 30, sex: "m", creatinine: 0.9, unit: "mgdl", formula: "ckdepi2021" });
  const b = egfr({ age: 30, sex: "m", creatinine: 0.9, unit: "mgdl", formula: "ckdepi2009" });
  assert.equal(a.value, 118); // 142 × 0.9938^30
  assert.equal(b.value, 114); // 141 × 0.9929^30
  assert.match(a.basis[0], /〔核〕.*2021/);
  assert.match(b.basis[0], /〔核〕.*2009/);
});

test("Cockcroft-Gault：70 岁男性 70 千克肌酐 1.0 mg/dL 是 68，女性乘 0.85 是 58", () => {
  const m = egfr({ age: 70, sex: "m", creatinine: 88.4, formula: "cg", weight: 70 });
  assert.equal(m.value, 68);
  assert.equal(m.unit, "mL/min");
  assert.equal(m.gStage, undefined);
  assert.equal(egfr({ age: 70, sex: "f", creatinine: 88.4, formula: "cg", weight: 70 }).value, 58);
  throws(() => egfr({ age: 70, sex: "m", creatinine: 88.4, formula: "cg" }), /体重/);
});

test("KDIGO 分期的分界：G1 ≥90、G2 60 到 89、G3a 45 到 59、G3b 30 到 44、G4 15 到 29、G5 <15", () => {
  const at = gStage;
  assert.equal(at(90), "G1");
  assert.equal(at(89), "G2");
  assert.equal(at(60), "G2");
  assert.equal(at(59), "G3a");
  assert.equal(at(45), "G3a");
  assert.equal(at(44), "G3b");
  assert.equal(at(30), "G3b");
  assert.equal(at(29), "G4");
  assert.equal(at(15), "G4");
  assert.equal(at(14), "G5");
});

test("白蛋白尿分期的分界：A1 <30、A2 30 到 300、A3 >300（mg/g）；mg/mmol 先换算", () => {
  assert.equal(aStage(29.9), "A1");
  assert.equal(aStage(30), "A2");
  assert.equal(aStage(300), "A2");
  assert.equal(aStage(300.1), "A3");
  assert.equal(egfr({ age: 50, sex: "m", creatinine: 90, acr: 29.9 }).aStage, "A1");
  assert.equal(egfr({ age: 50, sex: "m", creatinine: 90, acr: 30 }).aStage, "A2");
  assert.equal(egfr({ age: 50, sex: "m", creatinine: 90, acr: 3.4, acrUnit: "mg/mmol" }).aStage, "A2"); // 3.4 mg/mmol ≈ 30 mg/g
  assert.equal(egfr({ age: 50, sex: "m", creatinine: 90, acr: 3, acrUnit: "mg/mmol" }).aStage, "A1");
  throws(() => egfr({ age: 50, sex: "m", creatinine: 90, acr: 30, acrUnit: "g/mol" }), /单位/);
});

test("eGFR：年龄、肌酐、公式不合法时直接报错", () => {
  throws(() => egfr({ age: 17, sex: "m", creatinine: 90 }), /年龄/);
  throws(() => egfr({ age: 50, sex: "m", creatinine: 0 }), /肌酐/);
  throws(() => egfr({ age: 50, sex: "m", creatinine: 9000 }), /肌酐/);
  throws(() => egfr({ age: 50, sex: "m", creatinine: 90, formula: "mdrd" }), /公式/);
});

// ---------- 单位换算 ----------

test("检验值换算：质量浓度和摩尔浓度互算，手算的期望值", () => {
  assert.equal(convert(100, "glucose", "mmol/L").value, 5.55);
  assert.equal(convert(5.6, "glucose", "mg/dl").value, 100.8);
  assert.equal(convert(200, "cholesterol", "mmol/L").value, 5.17);
  assert.equal(convert(5.2, "cholesterol", "mg/dl").value, 201.08);
  assert.equal(convert(150, "triglyceride", "mmol/L").value, 1.69);
  assert.equal(convert(1.7, "triglyceride", "mg/dl").value, 150.57);
  assert.equal(convert(1, "creatinine", "umol/l").value, 88.4); // 1 mg/dL 的肌酐是 88.4 µmol/L
  assert.equal(convert(88.4, "creatinine", "mg/dl").value, 1);
  assert.equal(convert(6, "uric-acid", "umol/l").value, 356.88);
  assert.equal(convert(420, "uric-acid", "mg/dl").value, 7.06);
  assert.equal(convert(8, "calcium", "mmol/L").value, 2);
  assert.equal(convert(2.5, "calcium", "mg/dl").value, 10.02);
  assert.equal(convert(1, "bilirubin", "umol/L").value, 17.1);
  assert.equal(convert(17.1, "bilirubin", "mg/dl").value, 1);
  assert.equal(convert(13.5, "hemoglobin", "g/L").value, 135);
  assert.equal(convert(125, "hemoglobin", "g/dl").value, 12.5);
});

test("检验值换算：单位的大小写、斜杠、µ μ u 的写法不分；方向由目标单位决定", () => {
  // 同一个数 5.6，目标单位不同，含义完全不同
  assert.equal(convert(5.6, "glucose", "MG/DL").value, 100.8);
  assert.equal(convert(5.6, "glucose", "mmol/l").value, 0.31);
  for (const u of ["umol/L", "µmol/L", "μmol/l", "UMOL/L"]) {
    assert.equal(convert(1, "creatinine", u).value, 88.4, u);
  }
  assert.equal(convert(1, "creatinine", "mg/dL").to, "mg/dL");
  assert.equal(convert(1, "creatinine", "mg/dL").from, "µmol/L");
  throws(() => convert(5.6, "glucose", "mmol"), /单位/);
  throws(() => convert(5.6, "glucose", "g/L"), /单位/);
  throws(() => convert(5.6, "sugar", "mg/dl"), /项目/);
});

test("每个换算项目来回换算，相对误差不超过 0.5%", () => {
  // 误差来自两次取整：甘油三酯、肌酐的系数接近 90，取整半步就能差 0.4
  for (const key of Object.keys(SUBSTANCES)) {
    const s = SUBSTANCES[key];
    const there = convert(100, key, s.molarUnit).value;
    const back = convert(there, key, s.massUnit).value;
    assert.ok(Math.abs(back - 100) <= 0.5, `${s.name}：来回换算得到 ${back}`);
  }
});

// ---------- 糖化血红蛋白 ----------

test("糖化血红蛋白：6.5% 是 48 mmol/mol、平均血糖 139.9 mg/dL；7.0% 是 53、154.2 mg/dL（8.54 mmol/L）", () => {
  const a = a1c(6.5);
  assert.equal(a.ifcc, 48);
  assert.equal(a.eagMgdl, 139.9);
  const b = a1c(7.0);
  assert.equal(b.ifcc, 53);
  assert.equal(b.eagMgdl, 154.2);
  assert.equal(b.eagMmol, 8.54);
  assert.match(a.basis[0], /〔核〕.*28\.7/);
  assert.match(a.basis[1], /〔转〕/);
  throws(() => a1c(1), /2 到 25/);
  throws(() => a1c(30), /2 到 25/);
});

// ---------- FIB-4 与 OSTA ----------

test("FIB-4：55 岁、AST 40、ALT 60、血小板 220 是 1.29，低危", () => {
  const r = fib4({ age: 55, ast: 40, alt: 60, platelets: 220 });
  assert.equal(r.value, 1.29);
  assert.equal(r.band, "低危");
  assert.equal(r.lowCutoff, 1.3);
  assert.equal(r.highCutoff, 2.67);
  assert.equal(r.basis.length, 1);
});

test("FIB-4 的界值：65 岁以下 1.30 算低危、2.67 算高危；65 岁起低危界值是 2.0", () => {
  // 52×40 ÷ (160×√100) = 1.30；53 岁是 1.325
  const base = { ast: 40, alt: 100, platelets: 160 };
  assert.equal(fib4({ age: 52, ...base }).band, "低危");
  assert.equal(fib4({ age: 53, ...base }).band, "不确定区");
  // 80×40 ÷ (120×√100) = 2.6667，显示 2.67，按显示值算高危
  const high = fib4({ age: 80, ast: 40, alt: 100, platelets: 120 });
  assert.equal(high.value, 2.67);
  assert.equal(high.band, "高危");
  assert.equal(fib4({ age: 79, ast: 40, alt: 100, platelets: 121 }).band, "不确定区");
  // 65 岁起低危界值是 2.0：72×40 ÷ (160×√100) = 1.8，65 岁起算低危，65 岁以下算不确定
  const older = { age: 72, ast: 40, alt: 100, platelets: 160 };
  assert.equal(fib4(older).value, 1.8);
  assert.equal(fib4(older).band, "低危");
  assert.equal(fib4({ age: 64, ast: 45, alt: 100, platelets: 160 }).band, "不确定区"); // 同样是 1.8
  assert.equal(fib4({ age: 80, ast: 40, alt: 100, platelets: 160 }).band, "低危"); // 2.0
  assert.equal(fib4({ age: 64, ast: 50, alt: 100, platelets: 160 }).band, "不确定区"); // 同样是 2.0
  assert.equal(fib4({ age: 69, ast: 54, alt: 100, platelets: 160 }).band, "不确定区"); // 2.33
  assert.equal(fib4(older).basis.length, 2);
  assert.match(fib4(older).basis[1], /〔转〕65 岁/);
  assert.equal(fib4({ age: 64, ast: 45, alt: 100, platelets: 160 }).basis.length, 1);
  throws(() => fib4({ age: 55, ast: 40, alt: 0, platelets: 220 }), /ALT/);
  throws(() => fib4({ age: 55, ast: 40, alt: 60, platelets: 0 }), /血小板/);
});

test("OSTA：（体重 − 年龄）× 0.2 去掉小数；原文例子 66 岁 50 千克是 −3", () => {
  const r = osta({ age: 66, weight: 50 });
  assert.equal(r.index, -3);
  assert.equal(r.band, "中等风险");
  assert.equal(osta({ age: 40, weight: 80 }).index, 8);
  assert.equal(osta({ age: 40, weight: 80 }).band, "低风险");
  assert.equal(osta({ age: 80, weight: 40 }).index, -8);
  assert.equal(osta({ age: 80, weight: 40 }).band, "高风险");
});

test("OSTA 的界值：大于 −1 低风险，−1 到 −4 中等，小于 −4 高风险；取整不能被浮点误差带偏", () => {
  const at = (age, weight) => [osta({ age, weight }).index, osta({ age, weight }).band];
  assert.deepEqual(at(50, 50), [0, "低风险"]);
  assert.deepEqual(at(50, 44.95), [-1, "中等风险"]); // −5.05×0.2 = −1.01
  assert.deepEqual(at(50, 45), [-1, "中等风险"]); // −5×0.2 = −1
  assert.deepEqual(at(50, 46), [0, "低风险"]); // −0.8 取整得 0，不能留下负零
  assert.deepEqual(at(60, 45), [-3, "中等风险"]); // −15×0.2 = −3，不能被截成 −4
  assert.deepEqual(at(50, 30), [-4, "中等风险"]); // −20×0.2 = −4
  assert.deepEqual(at(50, 25), [-5, "高风险"]);
});

// ---------- 孕周 ----------

test("孕周：末次月经 2026-08-01，预产期 2027-05-08（280 天）", () => {
  const r = pregnancy(parseDate("2026-08-01"), parseDate("2026-12-13"));
  assert.equal(r.days, 134);
  assert.equal(r.gestationalAge, "19 周 1 天");
  assert.equal(r.trimester, "孕中期");
  assert.equal(r.edd, "2027-05-08");
  assert.equal(r.toEdd, 146);
  assert.equal(r.term, null);
  assert.equal(GESTATION_DAYS, 280);
  assert.equal(pregnancy(parseDate("2026-08-01"), parseDate("2026-08-01")).gestationalAge, "0 周 0 天");
});

test("孕周的分期界值：14 周起孕中期，28 周起孕晚期，37 周起足月，42 周起过期", () => {
  const on = (date) => pregnancy(parseDate("2026-08-01"), parseDate(date));
  assert.equal(on("2026-11-06").gestationalAge, "13 周 6 天");
  assert.equal(on("2026-11-06").trimester, "孕早期");
  assert.equal(on("2026-11-07").gestationalAge, "14 周 0 天");
  assert.equal(on("2026-11-07").trimester, "孕中期");
  assert.equal(on("2027-02-12").gestationalAge, "27 周 6 天");
  assert.equal(on("2027-02-12").trimester, "孕中期");
  assert.equal(on("2027-02-13").gestationalAge, "28 周 0 天");
  assert.equal(on("2027-02-13").trimester, "孕晚期");
  assert.equal(on("2027-04-16").gestationalAge, "36 周 6 天");
  assert.equal(on("2027-04-16").term, null);
  assert.equal(on("2027-04-17").gestationalAge, "37 周 0 天");
  assert.match(on("2027-04-17").term, /足月/);
  assert.match(on("2027-05-08").term, /足月/); // 40 周
  assert.match(on("2027-05-15").term, /足月/); // 41 周 0 天
  assert.match(on("2027-05-21").term, /足月/); // 41 周 6 天
  assert.match(on("2027-05-22").term, /42 周/);
  assert.equal(on("2027-05-22").toEdd, -14);
  throws(() => pregnancy(parseDate("2026-08-01"), parseDate("2026-07-31")), /早于/);
});

// ---------- 血压 ----------

test("诊室血压的分级界值：收缩压 180、160、140、120，舒张压 110、100、90、80", () => {
  assert.deepEqual(BP_SYS_LEVELS, [180, 160, 140, 120]);
  assert.deepEqual(BP_DIA_LEVELS, [110, 100, 90, 80]);
  assert.deepEqual(BP_GRADES, ["3 级高血压", "2 级高血压", "1 级高血压", "正常高值", "正常"]);
  for (const [v, g] of [
    [180, 0],
    [179, 1],
    [160, 1],
    [159, 2],
    [140, 2],
    [139, 3],
    [120, 3],
    [119, 4],
  ]) {
    assert.equal(bpGrade(v, BP_SYS_LEVELS), g, `收缩压 ${v}`);
  }
  for (const [v, g] of [
    [110, 0],
    [109, 1],
    [100, 1],
    [99, 2],
    [90, 2],
    [89, 3],
    [80, 3],
    [79, 4],
  ]) {
    assert.equal(bpGrade(v, BP_DIA_LEVELS), g, `舒张压 ${v}`);
  }
});

test("诊室血压：收缩压和舒张压落在不同级别时按较高的那一级", () => {
  const level = (sbp, dbp) => bloodPressure({ systolic: sbp, diastolic: dbp }).level;
  assert.equal(level(119, 79), "正常");
  assert.equal(level(120, 80), "正常高值");
  assert.equal(level(120, 79), "正常高值");
  assert.equal(level(119, 80), "正常高值");
  assert.equal(level(139, 89), "正常高值");
  assert.equal(level(140, 90), "1 级高血压");
  assert.equal(level(135, 95), "1 级高血压"); // 靠舒张压定的级
  assert.equal(level(150, 85), "单纯收缩期高血压");
  assert.equal(level(159, 99), "1 级高血压");
  assert.equal(level(160, 100), "2 级高血压");
  assert.equal(level(150, 105), "2 级高血压"); // 靠舒张压定的级
  assert.equal(level(179, 109), "2 级高血压");
  assert.equal(level(180, 110), "3 级高血压");
  assert.equal(level(185, 95), "3 级高血压");
  assert.equal(level(168, 92), "2 级高血压"); // 不是单纯收缩期，舒张压也高
});

test("诊室血压：低于 90/60 标为偏低；收缩压高而舒张压低的不能算偏低", () => {
  const low = bloodPressure({ systolic: 85, diastolic: 55 });
  assert.equal(low.level, "偏低（低于 90/60）");
  assert.ok(low.cautions.some((c) => /头晕/.test(c)));
  assert.equal(bloodPressure({ systolic: 89, diastolic: 70 }).level, "偏低（低于 90/60）");
  assert.equal(bloodPressure({ systolic: 110, diastolic: 58 }).level, "偏低（低于 90/60）");
  assert.equal(bloodPressure({ systolic: 150, diastolic: 55 }).level, "单纯收缩期高血压");
});

test("诊室血压 ≥180/110 时给出急症提醒，排在提醒的最前面", () => {
  const r = bloodPressure({ systolic: 180, diastolic: 110 });
  assert.equal(r.urgent, true);
  assert.match(r.cautions[0], /120/);
  assert.match(r.cautions[0], /高血压急症/);
  assert.equal(bloodPressure({ systolic: 179, diastolic: 109 }).urgent, undefined);
  assert.equal(bloodPressure({ systolic: 190, diastolic: 100 }).urgent, true);
  assert.equal(bloodPressure({ systolic: 170, diastolic: 115 }).urgent, true);
});

test("家庭和动态血压按各场景的阈值判断，不做分级", () => {
  const at = (setting, sbp, dbp) => bloodPressure({ systolic: sbp, diastolic: dbp, setting });
  assert.equal(at("home", 135, 85).level, "达到家庭血压的诊断阈值");
  assert.equal(at("home", 134, 84).level, "家庭血压未达到诊断阈值");
  assert.equal(at("home", 120, 86).level, "达到家庭血压的诊断阈值"); // 舒张压单独达标
  assert.equal(at("day", 135, 80).level, "达到动态血压（白天）的诊断阈值");
  assert.equal(at("night", 120, 65).level, "达到动态血压（夜间）的诊断阈值");
  // 夜间的舒张压阈值 70 要单独起作用：收缩压不高、只有舒张压达标时也要判“达到”
  assert.equal(at("night", 115, 70).level, "达到动态血压（夜间）的诊断阈值");
  assert.equal(at("night", 115, 69).level, "动态血压（夜间）未达到诊断阈值");
  assert.equal(at("night", 119, 69).level, "动态血压（夜间）未达到诊断阈值");
  assert.equal(at("24h", 129, 85).level, "达到动态血压（24 小时平均）的诊断阈值");
  assert.equal(at("24h", 129, 79).level, "动态血压（24 小时平均）未达到诊断阈值");
  assert.equal(at("home", 135, 85).basis[0], "〔转〕《中国高血压防治指南（2024年修订版）》的血压分级和各场景诊断阈值。编写时只核对到检索摘要，写进成稿前要打开指南原文核对。");
});

test("孕期血压的提示：≥160/110 立即就医，≥140/90 尽快产科评估", () => {
  const at = (sbp, dbp) => bloodPressure({ systolic: sbp, diastolic: dbp, pregnant: true }).cautions[0];
  assert.match(at(118, 75), /没有内置孕期分级/);
  assert.match(at(140, 90), /140\/90/);
  assert.match(at(139, 95), /140\/90/);
  assert.match(at(160, 110), /160\/110.*立即就医/);
  assert.match(at(165, 100), /160\/110.*立即就医/);
});

test("血压：平均动脉压和脉压", () => {
  const r = bloodPressure({ systolic: 150, diastolic: 95 });
  assert.equal(r.reading, "150/95");
  assert.equal(r.map, 113.3); // 95 + 55/3
  assert.equal(r.pulsePressure, 55);
  assert.equal(r.setting, "诊室血压");
});

test("血压：舒张压不低于收缩压、超出可行范围、场景不认识时直接报错", () => {
  throws(() => bloodPressure({ systolic: 90, diastolic: 95 }), /填反/);
  throws(() => bloodPressure({ systolic: 90, diastolic: 90 }), /填反/);
  throws(() => bloodPressure({ systolic: 350, diastolic: 90 }), /收缩压/);
  throws(() => bloodPressure({ systolic: 120, diastolic: 0 }), /舒张压/);
  throws(() => bloodPressure({ systolic: 120, diastolic: 80, setting: "office" }), /场景/);
});
