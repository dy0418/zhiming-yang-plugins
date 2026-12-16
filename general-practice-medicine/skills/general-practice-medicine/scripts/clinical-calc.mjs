#!/usr/bin/env node
// 全科常用指标的计算：体质指数、估算肾小球滤过率、检验单位换算、糖化血红蛋白、FIB-4、OSTA、孕周、血压分级。
// 零依赖，需要 Node.js 18 及以上。公式和阈值的出处写在 lib/calc-core.mjs 里，输出时也会带出来。
//
//   node clinical-calc.mjs bmi --height 172 --weight 78 [--waist 92 --sex m|f] [--age 60]
//   node clinical-calc.mjs egfr --age 58 --sex m --creatinine 96 [--unit umol|mgdl]
//                               [--formula ckdepi2021|ckdepi2009|cg --weight 78] [--acr 45 --acr-unit mg/g|mg/mmol]
//   node clinical-calc.mjs convert <数值> <项目> [--to 单位]
//   node clinical-calc.mjs a1c <百分数>
//   node clinical-calc.mjs fib4 --age 55 --ast 40 --alt 60 --platelets 220
//   node clinical-calc.mjs osta --age 66 --weight 50
//   node clinical-calc.mjs ega --lmp 2026-08-01 [--on 2026-12-13]
//   node clinical-calc.mjs bp --sbp 150 --dbp 95 [--setting clinic|home|day|night|24h] [--pregnant]
//
// 公共参数：--json 输出 JSON；--md 按 Markdown 输出，可以直接贴进稿子。
// 退出码：0 成功；1 输入有误（缺参数、超出可行范围、单位不认识）。
// 输入超出可行范围时脚本直接报错，不给结果：多半是单位填错了，硬算出来的数反而害人。
// 本脚本不做处方药剂量计算。剂量以药品说明书和接诊医生的医嘱为准。

import { Fail, fail, num, oneOf, parseArgs, parseSex, parseDate, today, fmtDate } from "./lib/cli.mjs";
import { a1c, bmi, bloodPressure, convert, creatinineToMgdl, egfr, fib4, osta, pregnancy, SUBSTANCES } from "./lib/calc-core.mjs";

const HELP = `全科常用指标的计算

用法：
  node clinical-calc.mjs bmi --height 172 --weight 78 [--waist 92 --sex m|f] [--age 60]
  node clinical-calc.mjs egfr --age 58 --sex m --creatinine 96 [--unit umol|mgdl]
                              [--formula ckdepi2021|ckdepi2009|cg --weight 78] [--acr 45 --acr-unit mg/g|mg/mmol]
  node clinical-calc.mjs convert <数值> <项目> [--to 单位]
  node clinical-calc.mjs a1c <百分数>
  node clinical-calc.mjs fib4 --age 55 --ast 40 --alt 60 --platelets 220
  node clinical-calc.mjs osta --age 66 --weight 50
  node clinical-calc.mjs ega --lmp 2026-08-01 [--on 2026-12-13]
  node clinical-calc.mjs bp --sbp 150 --dbp 95 [--setting clinic|home|day|night|24h] [--pregnant]

说明：
  bmi      体质指数和中国成人的体重分类。给了腰围和性别时一并判定中心性肥胖。只适用于成人。
  egfr     估算肾小球滤过率，默认 CKD-EPI 2021 肌酐公式。cg 是 Cockcroft-Gault 肌酐清除率，要加 --weight。
           肌酐默认按 µmol/L 填，按 mg/dL 填时加 --unit mgdl。
  convert  检验值在质量浓度和摩尔浓度之间换算。项目可写：
           glucose（血糖）、cholesterol（胆固醇、LDL-C、HDL-C）、triglyceride（甘油三酯）、creatinine（肌酐）、
           uric-acid（尿酸）、calcium（钙）、bilirubin（胆红素）、hemoglobin（血红蛋白）。
           不给 --to 会报错：必须指明要换算成的单位，输入值按另一种单位算。
  a1c      糖化血红蛋白（百分数）换算成 IFCC 单位和平均血糖。
  fib4     FIB-4，肝纤维化的无创初筛（非酒精性脂肪肝人群）。
  osta     亚洲人骨质疏松自我评估指数。
  ega      按末次月经第一天推算孕周和预产期。
  bp       血压读数的分级。诊室读数给出分级，家庭和动态血压判断是否达到诊断阈值。--pregnant 加孕期提示。
  --json   输出 JSON。    --md 按 Markdown 输出。

每个结果后面都带“依据”和“提醒”。依据里的〔核〕表示编写时在原始文献里读到过，〔转〕表示只来自二手来源，写进成稿前要核对。`;

// ---------- 输出 ----------

const out = (s = "") => process.stdout.write(s + "\n");

function print(result) {
  const { label, value, unit, lines = [], basis = [], cautions = [] } = result;
  out(`${label}　${value}${unit ? ` ${unit}` : ""}${result.grade ? `　${result.grade}` : ""}`);
  for (const l of lines) out(`  ${l}`);
  if (basis.length) {
    out("  依据");
    for (const b of basis) out(`    ${b}`);
  }
  if (cautions.length) {
    out("  提醒");
    for (const c of cautions) out(`    ${c}`);
  }
}

function printMd(result) {
  const { label, value, unit, grade, lines = [], basis = [], cautions = [] } = result;
  out(`**${label} ${value}${unit ? ` ${unit}` : ""}${grade ? `，${grade}` : ""}。**`);
  for (const l of lines) out(l);
  if (basis.length) out(`依据：${basis.join(" ")}`);
  if (cautions.length) out(`提醒：${cautions.join(" ")}`);
}

// ---------- 命令 ----------

const n = (value, label) => num(value, label);
// 报错时把参数名写成“中文（--英文）”：中文让人看懂是哪一项，英文是命令行上要写的名字
const NAMES = {
  height: "身高",
  weight: "体重",
  waist: "腰围",
  age: "年龄",
  unit: "肌酐单位",
  formula: "公式",
  creatinine: "血肌酐",
  acr: "尿白蛋白/肌酐",
  "acr-unit": "尿白蛋白/肌酐的单位",
  ast: "AST",
  alt: "ALT",
  platelets: "血小板",
  lmp: "末次月经第一天",
  on: "计算那一天的日期",
  sbp: "收缩压",
  dbp: "舒张压",
  setting: "测量场景",
};
const l = (key) => `${NAMES[key] ?? key}（--${key}）`;

const cmdBmi = (a) => {
  const r = bmi({
    height: n(a.height, `${l("height")}，厘米`),
    weight: n(a.weight, `${l("weight")}，千克`),
    waist: a.waist === undefined ? null : n(a.waist, `${l("waist")}，厘米`),
    sex: a.sex === undefined ? null : parseSex(a.sex),
    age: a.age === undefined ? null : n(a.age, l("age")),
  });
  return {
    label: "BMI",
    value: r.value,
    grade: r.band,
    lines: [
      `该身高的正常体重范围是 ${r.healthy.from} 到 ${r.healthy.to} 千克（按 BMI 18.5 到 23.9 算）。`,
      ...(r.waist !== undefined
        ? [`腰围 ${r.waist} 厘米${r.waistBand ? `，${r.waistBand}` : ""}；腰围身高比 ${r.waistToHeight}。`]
        : []),
    ],
    basis: r.basis,
    cautions: r.cautions,
    detail: r,
  };
};

const cmdEgfr = (a) => {
  const unit = oneOf(a.unit, l("unit"), ["umol", "mgdl"], "umol");
  const formula = oneOf(a.formula, l("formula"), ["ckdepi2021", "ckdepi2009", "cg"], "ckdepi2021");
  const r = egfr({
    age: n(a.age, l("age")),
    sex: parseSex(a.sex),
    creatinine: n(a.creatinine, `${l("creatinine")}，${unit === "umol" ? "µmol/L" : "mg/dL"}`),
    unit,
    formula,
    weight: a.weight === undefined ? null : n(a.weight, `${l("weight")}，千克`),
    acr: a.acr === undefined ? null : n(a.acr, l("acr")),
    acrUnit: a.acr === undefined ? null : oneOf(a["acr-unit"], l("acr-unit"), ["mg/g", "mg/mmol"], "mg/g"),
  });
  return {
    label: formula === "cg" ? "肌酐清除率" : "eGFR",
    value: r.value,
    unit: r.unit,
    grade: r.gStage ? `${r.gStage}${r.aStage ? ` ${r.aStage}` : ""}` : "",
    lines: [`按${r.formula}算；血肌酐 ${a.creatinine} ${unit === "umol" ? "µmol/L" : "mg/dL"}，合 ${r.creatinineMgdl} mg/dL。`],
    basis: r.basis,
    cautions: r.cautions,
    detail: r,
  };
};

const ALIASES = {
  glucose: "glucose", "血糖": "glucose", glu: "glucose",
  cholesterol: "cholesterol", "胆固醇": "cholesterol", tc: "cholesterol", ldl: "cholesterol", hdl: "cholesterol", "ldl-c": "cholesterol", "hdl-c": "cholesterol",
  triglyceride: "triglyceride", "甘油三酯": "triglyceride", tg: "triglyceride",
  creatinine: "creatinine", "肌酐": "creatinine", scr: "creatinine", cr: "creatinine",
  "uric-acid": "uric-acid", "尿酸": "uric-acid", ua: "uric-acid",
  calcium: "calcium", "钙": "calcium", ca: "calcium",
  bilirubin: "bilirubin", "胆红素": "bilirubin", tbil: "bilirubin",
  hemoglobin: "hemoglobin", "血红蛋白": "hemoglobin", hb: "hemoglobin",
};

const cmdConvert = (a) => {
  const key = String(a._[1] ?? "").trim().toLowerCase();
  const substance = ALIASES[key];
  if (!substance) {
    const known = [...new Set(Object.keys(ALIASES).filter((k) => SUBSTANCES[k]))].join("、");
    fail(`不认识的项目「${a._[1] ?? ""}」。可以写：${known}，或它们的中文名`, 1);
  }
  // 必须指明目标单位。同一种检验两国习惯的单位不同（血糖国内报 mmol/L，美国报 mg/dL），
  // 不指明就得猜输入是哪种单位，猜错时照样能算出一个看似正常的数。
  if (a.to === undefined) fail(`请用 --to 指明要换算成的单位（输入值按另一种单位算）。例如：convert 5.6 血糖 --to mg/dl`, 1);
  const r = convert(n(a._[0], "要换算的数值"), substance, String(a.to));
  return {
    label: `${r.substance}`,
    value: r.value,
    unit: r.to,
    grade: "",
    lines: [`${r.input} ${r.from} 合 ${r.value} ${r.to}。`],
    basis: ["〔转〕换算系数按相对分子质量计算（葡萄糖 180.16、胆固醇 386.65、甘油三酯 885.4、肌酐 113.12、尿酸 168.11、钙 40.08、胆红素 584.66）。编写时没有逐个核对文件。"],
    cautions: [],
    detail: r,
  };
};

const cmdA1c = (a) => {
  const r = a1c(n(a._[0], "糖化血红蛋白（百分数的数值，例如 7.0）"));
  return {
    label: "糖化血红蛋白",
    value: `${r.percent}%`,
    grade: `合 ${r.ifcc} mmol/mol`,
    lines: [`对应的平均血糖约 ${r.eagMgdl} mg/dL（${r.eagMmol} mmol/L）。`],
    basis: r.basis,
    cautions: r.cautions,
    detail: r,
  };
};

const cmdFib4 = (a) => {
  const r = fib4({
    age: n(a.age, l("age")),
    ast: n(a.ast, `${l("ast")}，U/L`),
    alt: n(a.alt, `${l("alt")}，U/L`),
    platelets: n(a.platelets, `${l("platelets")}，×10⁹/L`),
  });
  return {
    label: "FIB-4",
    value: r.value,
    grade: r.band,
    lines: [`低危界值 ${r.lowCutoff}，高危界值 ${r.highCutoff}。`],
    basis: r.basis,
    cautions: r.cautions,
    detail: r,
  };
};

const cmdOsta = (a) => {
  const r = osta({ age: n(a.age, l("age")), weight: n(a.weight, `${l("weight")}，千克`) });
  return {
    label: "OSTA 指数",
    value: String(r.index).replace("-", "−"),
    grade: r.band,
    lines: ["低风险大于 −1，中等风险 −1 到 −4，高风险小于 −4。"],
    basis: r.basis,
    cautions: r.cautions,
    detail: r,
  };
};

const cmdEga = (a) => {
  const lmp = parseDate(a.lmp);
  if (!lmp) fail(`${l("lmp")} 要写成 YYYY-MM-DD`, 1);
  const on = a.on === undefined ? new Date() : parseDate(a.on);
  if (!on) fail(`${l("on")} 要写成 YYYY-MM-DD`, 1);
  const r = pregnancy(lmp, on);
  return {
    label: "孕周",
    value: r.gestationalAge,
    grade: r.trimester,
    lines: [`预产期 ${r.edd}（末次月经第一天后 280 天），距今 ${r.toEdd} 天。`, ...(r.term ? [r.term + "。"] : [])],
    basis: r.basis,
    cautions: r.cautions,
    detail: { ...r, on: fmtDate(on) },
  };
};

const cmdBp = (a) => {
  const r = bloodPressure({
    systolic: n(a.sbp, `${l("sbp")}，收缩压，mmHg`),
    diastolic: n(a.dbp, `${l("dbp")}，舒张压，mmHg`),
    setting: oneOf(a.setting, l("setting"), ["clinic", "home", "day", "night", "24h"], "clinic"),
    pregnant: a.pregnant === true,
  });
  return {
    label: "血压",
    value: r.reading,
    unit: "mmHg",
    grade: r.level,
    lines: [`${r.setting}读数。平均动脉压 ${r.map} mmHg，脉压 ${r.pulsePressure} mmHg。`],
    basis: r.basis,
    cautions: r.cautions,
    detail: r,
  };
};

const COMMANDS = { bmi: cmdBmi, egfr: cmdEgfr, convert: cmdConvert, a1c: cmdA1c, fib4: cmdFib4, osta: cmdOsta, ega: cmdEga, bp: cmdBp };

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  if (!cmd || cmd === "--help" || cmd === "-h" || cmd === "help") {
    out(HELP);
    return cmd ? 0 : 1;
  }
  const run = COMMANDS[cmd];
  if (!run) {
    out(`不认识的命令「${cmd}」。\n\n${HELP}`);
    return 1;
  }
  const args = parseArgs(rest);
  if (args.help === true) return out(HELP), 0;
  try {
    const { detail, ...result } = run(args);
    if (args.json === true) out(JSON.stringify(detail ?? result, null, 2));
    else if (args.md === true) printMd(result);
    else print(result);
    return 0;
  } catch (e) {
    out(`输入有误：${e.message}`);
    return 1;
  }
}

process.exitCode = await main();
