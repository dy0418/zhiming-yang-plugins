// 全科常用指标的计算。纯函数，不联网，所以可以单独测试。命令行入口在 ../clinical-calc.mjs。
//
// 每个阈值和公式都带出处和核对状态：
//   〔核〕 编写时（2026-12-13）用 lookup-evidence.mjs 在原始文献的摘要或全文里读到过；
//   〔转〕 只来自通行的指南或二手来源，编写时没有读到原文，使用前要核对。
// 没有处方药剂量计算：剂量以药品说明书和接诊医生的医嘱为准，本插件不做。

import { TAG, addDays, diffDays, fmtDate, r1, r2 } from "./cli.mjs";

const basis = (status, text) => `${TAG[status]}${text}`;

// 可行范围：超出这些范围的输入多半是单位填错了，直接报错比给出一个看似正常的数要安全。
export const LIMITS = {
  height: [50, 250],
  weight: [2, 400],
  waist: [40, 200],
  age: [18, 120],
  creatinineUmol: [20, 2000],
  ast: [1, 10000],
  alt: [1, 10000],
  platelets: [1, 1500],
  albumin: [1, 60],
  systolic: [40, 300],
  diastolic: [20, 200],
};

const range = (value, [min, max], label, unit) => {
  if (!(value >= min && value <= max)) throw new RangeError(`${label} 要在 ${min} 到 ${max} ${unit} 之间，收到的是：${value}`);
};

// ---------- 体重 ----------

// 体重分类的界值。中国成人标准与 WHO 不同（WHO 用 25 和 30），不要混用。
export const BMI_BANDS = [
  { max: 18.5, label: "体重过低" },
  { min: 18.5, max: 24, label: "正常" },
  { min: 24, max: 28, label: "超重" },
  { min: 28, label: "肥胖" },
];
export const WAIST_CUTOFFS = { m: { central: 90, pre: 85 }, f: { central: 85, pre: 80 } };

/**
 * 体质指数与腰围。
 * 成人用。儿童青少年看年龄别百分位曲线，孕期不用 BMI 判胖瘦，这里都不适用。
 */
export function bmi({ height, weight, waist = null, sex = null, age = null }) {
  range(height, LIMITS.height, "身高", "厘米");
  range(weight, LIMITS.weight, "体重", "千克");
  const m = height / 100;
  // 按显示出来的那一位小数分档：不然会出现“BMI 24.0，正常”这种显示值和结论对不上的结果
  const shown = r1(weight / (m * m));
  const band = BMI_BANDS.find((b) => (b.min === undefined || shown >= b.min) && (b.max === undefined || shown < b.max));
  const result = {
    value: shown,
    band: band.label,
    healthy: { from: r1(18.5 * m * m), to: r1(23.9 * m * m) },
    basis: [
      basis("verified", "中国成人 BMI 24 为超重、28 为肥胖：Zhou BF. Biomed Environ Sci. 2002;15(1):83-96 的摘要（PMID 12046553）。"),
      basis("relayed", "四档名称和 18.5 的下界：WS/T 428—2013《成人体重判定》，经《体重管理指导原则（2024年版）》附表 1 转引。"),
    ],
    cautions: ["只适用于成人。肌肉发达、水肿、孕妇不适用。"],
  };
  if (age !== null && age >= 80) {
    result.cautions.push(basis("relayed", "80 岁以上老人的 BMI 适宜范围是 22.0 到 26.9（《体重管理指导原则（2024年版）》），不按上面的四档判胖瘦。"));
    result.band = "80 岁以上，不按成人四档判定";
  }
  if (waist !== null) {
    range(waist, LIMITS.waist, "腰围", "厘米");
    result.waist = r1(waist);
    result.waistToHeight = r2(waist / height);
    result.waistBand = null;
    if (sex) {
      const cut = WAIST_CUTOFFS[sex];
      result.waistBand = waist >= cut.central ? "中心性肥胖" : waist >= cut.pre ? "中心性肥胖前期" : "腰围未超标";
      result.basis.push(basis("relayed", `腰围：男 ≥90、女 ≥85 厘米为中心性肥胖，男 85 到 90、女 80 到 85 为前期（《体重管理指导原则（2024年版）》附表 2）。`));
    } else {
      result.cautions.push("没有给性别（--sex），腰围只报数值，不判定。");
    }
    result.cautions.push("腰围身高比只报数值。卫健委文件把它列为可计算的指标，没有给判定界值。");
  }
  return result;
}

// ---------- 肾功能 ----------

// CKD-EPI 肌酐公式的常数，取自 Inker LA 等 2021 年发表于 N Engl J Med 的表 2（PMID 34554658）。
const EQUATIONS = {
  ckdepi2021: {
    name: "CKD-EPI 2021（不含种族系数）",
    scale: 142,
    alpha: { f: -0.241, m: -0.302 },
    slope: -1.2,
    ageBase: 0.9938,
    female: 1.012,
  },
  ckdepi2009: {
    name: "CKD-EPI 2009（不含种族系数）",
    scale: 141,
    alpha: { f: -0.329, m: -0.411 },
    slope: -1.209,
    ageBase: 0.9929,
    female: 1.018,
  },
};
const KAPPA = { f: 0.7, m: 0.9 }; // 肌酐的性别参照值（mg/dL）

/** 肌酐单位换算：1 mg/dL = 88.4 µmol/L。 */
export const creatinineToMgdl = (value, unit) => {
  if (unit === "mgdl") return value;
  if (unit === "umol") return value / 88.4;
  throw new RangeError(`肌酐单位不认识：${unit}`);
};

// KDIGO 的肾功能（G）与白蛋白尿（A）分期。A 分期的单位是 mg/g（尿白蛋白/肌酐）。
export const gStage = (v) => (v >= 90 ? "G1" : v >= 60 ? "G2" : v >= 45 ? "G3a" : v >= 30 ? "G3b" : v >= 15 ? "G4" : "G5");
export const aStage = (mgPerG) => (mgPerG < 30 ? "A1" : mgPerG <= 300 ? "A2" : "A3");

/**
 * 估算肾小球滤过率（eGFR），单位 mL/min/1.73m²；Cockcroft-Gault 公式给的是肌酐清除率（mL/min）。
 * Scr 用 mg/dL，age 用岁。只适用于成人。
 */
export function egfr({ age, sex, creatinine, unit = "umol", formula = "ckdepi2021", weight = null, acr = null, acrUnit = "mg/g" }) {
  range(age, LIMITS.age, "年龄", "岁");
  const eq = EQUATIONS[formula] || (formula === "cg" ? "cg" : null);
  if (!eq) throw new RangeError(`公式不认识：${formula}`);
  const scr = creatinineToMgdl(creatinine, unit);
  range(creatinine, unit === "mgdl" ? [LIMITS.creatinineUmol[0] / 88.4, LIMITS.creatinineUmol[1] / 88.4] : LIMITS.creatinineUmol, "血肌酐", unit === "mgdl" ? "mg/dL" : "µmol/L");
  let value;
  let name;
  let outUnit;
  let basisText;
  if (eq === "cg") {
    if (weight === null || weight === undefined) throw new RangeError("Cockcroft-Gault 公式需要体重（--weight）");
    range(weight, LIMITS.weight, "体重", "千克");
    value = (((140 - age) * weight) / (72 * scr)) * (sex === "f" ? 0.85 : 1);
    name = "Cockcroft-Gault 肌酐清除率";
    outUnit = "mL/min";
    basisText = basis("relayed", "Cockcroft-Gault 公式（Cockcroft & Gault. Nephron. 1976）：(140 − 年龄) × 体重 ÷ (72 × 血肌酐 mg/dL)，女性再乘 0.85。编写时只在一篇综述的表格里读到分子和分母。");
  } else {
    const ratio = scr / KAPPA[sex];
    const lo = Math.min(ratio, 1);
    const hi = Math.max(ratio, 1);
    value = eq.scale * lo ** eq.alpha[sex] * hi ** eq.slope * eq.ageBase ** age * (sex === "f" ? eq.female : 1);
    name = eq.name;
    outUnit = "mL/min/1.73m²";
    basisText = basis("verified", `${eq.name}：Inker LA 等. N Engl J Med. 2021;385(19):1737-1749 表 2（PMID 34554658），肌酐参照值女 0.7、男 0.9 mg/dL。`);
  }
  const result = {
    value: Math.round(value),
    unit: outUnit,
    formula: name,
    creatinineMgdl: r2(scr),
    basis: [basisText],
    cautions: [
      "这是估算值，不是实测值。妊娠、急性肾损伤、截肢、严重消瘦或肌肉特别发达、极端年龄时不准。",
      "单次 eGFR 偏低不能诊断慢性肾脏病：异常要持续 3 个月以上，或者同时有白蛋白尿等肾损害的标志。",
      "各医院检验报告用的公式可能不同，数值会有出入，以报告上写的公式为准。",
    ],
  };
  if (formula === "cg") result.cautions.push("Cockcroft-Gault 给的是肌酐清除率，没有按体表面积标准化，肥胖和水肿者误差大。");
  else {
    result.gStage = gStage(value);
    result.basis.push(basis("relayed", "G、A 分期：KDIGO 2024 慢性肾脏病评价与管理指南（Kidney Int. 2024;105(4S):S117-S314）。"));
    result.cautions.push("调整药物剂量要看说明书要求用哪种公式，不少说明书写的是 Cockcroft-Gault。");
  }
  // 尿白蛋白/肌酐：mg/mmol 换成 mg/g（1 mg/mmol ≈ 8.84 mg/g）
  const acrMgG = acr === null || acr === undefined ? null : acrUnit === "mg/g" ? acr : acrUnit === "mg/mmol" ? acr * 8.84 : null;
  if (acrMgG === null && acr !== null && acr !== undefined) throw new RangeError(`尿白蛋白/肌酐的单位不认识：${acrUnit}`);
  if (acrMgG !== null) result.aStage = aStage(acrMgG);
  return result;
}

// ---------- 单位换算 ----------

// 血清里常见物质的浓度换算。质量浓度换摩尔浓度，系数按相对分子质量算：mg/dL → mmol/L 是 ×10 ÷ 相对分子质量。
//   glucose 葡萄糖 180.16；cholesterol 胆固醇 386.65（总胆固醇、LDL-C、HDL-C 同）；triglyceride 甘油三酯 885.4（按三油酸甘油酯计）；
//   creatinine 肌酐 113.12 → µmol/L；uric-acid 尿酸 168.11 → µmol/L；calcium 钙 40.08；bilirubin 胆红素 584.66 → µmol/L。
export const SUBSTANCES = {
  glucose: { name: "葡萄糖", molarUnit: "mmol/L", massUnit: "mg/dL", toMolar: 0.0555, toMass: 18.0 },
  cholesterol: { name: "胆固醇（总胆固醇、LDL-C、HDL-C）", molarUnit: "mmol/L", massUnit: "mg/dL", toMolar: 0.02586, toMass: 38.67 },
  triglyceride: { name: "甘油三酯", molarUnit: "mmol/L", massUnit: "mg/dL", toMolar: 0.01129, toMass: 88.57 },
  creatinine: { name: "肌酐", molarUnit: "µmol/L", massUnit: "mg/dL", toMolar: 88.4, toMass: 0.0113 },
  "uric-acid": { name: "尿酸", molarUnit: "µmol/L", massUnit: "mg/dL", toMolar: 59.48, toMass: 0.01681 },
  calcium: { name: "钙", molarUnit: "mmol/L", massUnit: "mg/dL", toMolar: 0.2495, toMass: 4.008 },
  bilirubin: { name: "胆红素", molarUnit: "µmol/L", massUnit: "mg/dL", toMolar: 17.1, toMass: 0.05848 },
  hemoglobin: { name: "血红蛋白", molarUnit: "g/L", massUnit: "g/dL", toMolar: 10, toMass: 0.1 },
};

// 单位的各种写法归一：忽略大小写、斜杠和空格，µ、μ、u 视为同一个字母。
const normalizeUnit = (u) => String(u ?? "").toLowerCase().replace(/[µμ]/g, "u").replace(/[^a-z]/g, "");

/** 把一个检验值在质量浓度和摩尔浓度之间换算。目标单位用 --to 给出，没给时换成另一种。 */
export function convert(value, substance, to = null) {
  const s = SUBSTANCES[substance];
  if (!s) throw new RangeError(`不认识的项目：${substance}`);
  const target = normalizeUnit(to);
  const known = [s.massUnit, s.molarUnit].map(normalizeUnit);
  if (to && !known.includes(target)) throw new RangeError(`「${s.name}」只支持 ${s.massUnit} 和 ${s.molarUnit} 两种单位`);
  const toMolar = !to || normalizeUnit(s.molarUnit) === target;
  return {
    input: value,
    from: toMolar ? s.massUnit : s.molarUnit,
    value: r2(value * (toMolar ? s.toMolar : s.toMass)),
    to: toMolar ? s.molarUnit : s.massUnit,
    substance: s.name,
  };
}

/** 糖化血红蛋白换算：NGSP 的百分数、IFCC 的 mmol/mol、平均血糖。糖化血红蛋白按 0.1% 取整后再算。 */
export function a1c(percent) {
  if (!(percent >= 2 && percent <= 25)) throw new RangeError(`糖化血红蛋白要在 2 到 25 之间（按百分数填），收到的是：${percent}`);
  // 用整数算，免得 28.7 × 6.5 − 46.7 在浮点数里差一点点，把 139.85 舍成 139.8
  const tenth = Math.round(percent * 10); // 糖化血红蛋白的十分之一
  const mgdl100 = 287 * tenth - 4670; // 平均血糖 mg/dL 的百分之一
  const mmol1000 = 159 * tenth - 2590; // 平均血糖 mmol/L 的千分之一
  return {
    percent: tenth / 10,
    ifcc: Math.round((10929 * tenth - 235000) / 10000),
    eagMgdl: Math.round(mgdl100 / 10) / 10,
    eagMmol: mmol1000 / 1000,
    basis: [
      basis("verified", "平均血糖：AG (mg/dL) = 28.7 × A1C − 46.7，AG (mmol/L) = 1.59 × A1C − 2.59（Nathan DM 等. Diabetes Care. 2008;31(8):1473-8，PMID 18540046）。"),
      basis("relayed", "IFCC 换算：IFCC (mmol/mol) = 10.929 × NGSP (%) − 23.50（国际糖化血红蛋白标准化共识的母方程）。"),
    ],
    cautions: ["平均血糖是回归估计，预测的标准误约 15.7 mg/dL（0.87 mmol/L）；贫血、血红蛋白病、妊娠、近期输血会让糖化血红蛋白不可靠。"],
  };
}

// ---------- 肝纤维化与骨质疏松的风险评估 ----------

/** FIB-4：年龄（岁）× AST（U/L）÷（血小板（×10⁹/L）× √ALT（U/L））。 */
export function fib4({ age, ast, alt, platelets }) {
  range(age, LIMITS.age, "年龄", "岁");
  range(ast, LIMITS.ast, "AST", "U/L");
  range(alt, LIMITS.alt, "ALT", "U/L");
  range(platelets, LIMITS.platelets, "血小板", "×10⁹/L");
  // 按显示出来的两位小数分档，理由同 bmi
  const shown = r2((age * ast) / (platelets * Math.sqrt(alt)));
  const older = age >= 65;
  const low = older ? 2.0 : 1.3;
  const band = shown <= low ? "低危" : shown >= 2.67 ? "高危" : "不确定区";
  return {
    value: shown,
    band,
    lowCutoff: low,
    highCutoff: 2.67,
    basis: [
      basis("verified", "公式和界值：Shah AG 等. Clin Gastroenterol Hepatol. 2009;7(10):1104-12（非酒精性脂肪肝人群）。摘要原文：FIB4 ≥ 2.67 的阳性预测值为 80%，FIB4 ≤ 1.30 的阴性预测值为 90%。"),
      ...(older ? [basis("relayed", "65 岁及以上把低危界值提高到 2.0，是后来文献的常用做法，编写时没有读到原文。")] : []),
    ],
    cautions: ["只在成人、没有已知肝硬化的情况下作初筛；35 岁以下和其他肝病人群没有验证过。", "“不确定区”需要进一步检查（弹性成像或专科评估），不是“没问题”。"],
  };
}

/** OSTA（亚洲人骨质疏松自我评估）：指数 =（体重 kg − 年龄）× 0.2，去掉小数取整。 */
export function osta({ age, weight }) {
  range(age, LIMITS.age, "年龄", "岁");
  range(weight, LIMITS.weight, "体重", "千克");
  // 先按 9 位小数取整再去掉小数：免得 (−16) × 0.2 这种在浮点数里差一点点，被截成 −4 而不是 −3。
  // 加 0 是为了不留下“负零”（−0.8 取整得到的是 −0，它不等于 0）。
  const index = Math.trunc(Number(((weight - age) * 0.2).toFixed(9))) + 0;
  const band = index > -1 ? "低风险" : index >= -4 ? "中等风险" : "高风险";
  return {
    index,
    band,
    basis: [
      basis("verified", "工具的构成和性能：Koh LK 等. Osteoporos Int. 2001;12(8):699-705（PMID 11580084）。只含年龄和体重两项，在绝经后亚洲女性中敏感度 91%、特异度 45%。"),
      basis("relayed", "公式里的 0.2、取整规则和 −1、−4 两个界值：编写时只在一篇应用文献里读到“去掉小数取整”和例子（66 岁、50 kg 的女性指数为 −3），没有读到原始论文的全文。"),
    ],
    cautions: ["在绝经后女性里开发。用在男性、年轻女性时要谨慎。", "高风险只说明值得做骨密度检查，不是骨质疏松的诊断。"],
  };
}

// ---------- 孕周 ----------

export const GESTATION_DAYS = 280; // 预产期 = 末次月经第一天 + 280 天
const TRIMESTERS = [
  { max: 98, label: "孕早期" },
  { max: 196, label: "孕中期" },
  { max: Infinity, label: "孕晚期" },
];

/** 按末次月经第一天推算预产期和某一天的孕周。 */
export function pregnancy(lmp, on) {
  const days = diffDays(lmp, on);
  if (days < 0) throw new RangeError("计算那一天的日期早于末次月经第一天，请检查日期");
  const weeks = Math.floor(days / 7);
  const rest = days % 7;
  const trimester = TRIMESTERS.find((t) => days < t.max).label;
  let term = null;
  if (days >= 294) term = "已到或超过 42 周（过期妊娠）";
  else if (days >= 259) term = "足月（37 周到 41 周 6 天）";
  return {
    gestationalAge: `${weeks} 周 ${rest} 天`,
    weeks: weeks + rest / 7,
    days,
    trimester,
    term,
    edd: fmtDate(addDays(lmp, GESTATION_DAYS)),
    toEdd: GESTATION_DAYS - days,
    basis: [basis("relayed", "预产期取末次月经第一天后 280 天（40 周）；孕早、中、晚期的分界是 14 周和 28 周。编写时没有核对指南原文。")],
    cautions: ["只在月经规律（约 28 天）、记得末次月经日期时可靠。以孕早期超声核对的孕周为准。"],
  };
}

// ---------- 血压 ----------

// 《中国高血压防治指南（2024年修订版）》的分级和各测量场景的诊断阈值。编写时只核对到检索摘要，没有打开指南原文。
// 收缩压和舒张压的界值不同，各查各的表，取较高的那一级。
export const BP_SYS_LEVELS = [180, 160, 140, 120];
export const BP_DIA_LEVELS = [110, 100, 90, 80];
export const BP_GRADES = ["3 级高血压", "2 级高血压", "1 级高血压", "正常高值", "正常"];
/** 一个读数落在哪一级：0 是 3 级，4 是正常。 */
export const bpGrade = (value, levels) => {
  const i = levels.findIndex((min) => value >= min);
  return i === -1 ? 4 : i;
};
export const BP_THRESHOLDS = {
  clinic: { name: "诊室血压", sys: 140, dia: 90 },
  home: { name: "家庭血压", sys: 135, dia: 85 },
  day: { name: "动态血压（白天）", sys: 135, dia: 85 },
  night: { name: "动态血压（夜间）", sys: 120, dia: 70 },
  "24h": { name: "动态血压（24 小时平均）", sys: 130, dia: 80 },
};

/** 血压读数的分级（诊室）或是否达到诊断阈值（其他场景）。单位 mmHg。 */
export function bloodPressure({ systolic, diastolic, setting = "clinic", pregnant = false }) {
  range(systolic, LIMITS.systolic, "收缩压", "mmHg");
  range(diastolic, LIMITS.diastolic, "舒张压", "mmHg");
  if (diastolic >= systolic) throw new RangeError("舒张压不应高于或等于收缩压，请检查是不是填反了");
  const scene = BP_THRESHOLDS[setting];
  if (!scene) throw new RangeError(`测量场景不认识：${setting}`);
  const result = {
    reading: `${Math.round(systolic)}/${Math.round(diastolic)}`,
    setting: scene.name,
    map: r1(diastolic + (systolic - diastolic) / 3),
    pulsePressure: r1(systolic - diastolic),
    basis: [basis("relayed", "《中国高血压防治指南（2024年修订版）》的血压分级和各场景诊断阈值。编写时只核对到检索摘要，写进成稿前要打开指南原文核对。")],
    cautions: [],
  };
  if (setting === "clinic") {
    const grade = Math.min(bpGrade(systolic, BP_SYS_LEVELS), bpGrade(diastolic, BP_DIA_LEVELS));
    result.level = BP_GRADES[grade];
    if (grade <= 2 && systolic >= 140 && diastolic < 90) result.level = "单纯收缩期高血压";
    // 不属于高血压的读数里，低于 90/60 的标出来；收缩压高而舒张压低的不能算“偏低”
    if (grade >= 3 && (systolic < 90 || diastolic < 60)) {
      result.level = "偏低（低于 90/60）";
      result.cautions.push("没有头晕、乏力、眼前发黑、晕厥等症状时，偏低的血压不一定有问题；有这些症状要就医。");
    }
    result.cautions.push("单次读数不能诊断高血压。确诊要靠非同日的多次规范测量，或家庭、动态血压监测。");
  } else {
    result.level = systolic >= scene.sys || diastolic >= scene.dia ? `达到${scene.name}的诊断阈值` : `${scene.name}未达到诊断阈值`;
    result.cautions.push("家庭和动态血压按多次读数的平均值判断，不按单次读数。");
  }
  if (systolic >= 180 || diastolic >= 110) {
    result.urgent = true;
    result.cautions.unshift("血压 ≥180/110 mmHg。如果同时有胸痛、呼吸困难、剧烈头痛、视物模糊、说话不清、一侧无力、意识改变、抽搐，属于高血压急症，立即拨打 120；没有这些症状也要尽快就医。");
  }
  if (pregnant) {
    result.cautions.unshift(
      systolic >= 160 || diastolic >= 110
        ? "孕期血压 ≥160/110 mmHg 属于重度升高，立即就医。"
        : systolic >= 140 || diastolic >= 90
          ? "孕期血压 ≥140/90 mmHg 已达到妊娠期高血压的血压标准，尽快做产科评估。"
          : "孕期按妊娠期高血压疾病的标准判断，本脚本没有内置孕期分级。",
    );
  }
  return result;
}
