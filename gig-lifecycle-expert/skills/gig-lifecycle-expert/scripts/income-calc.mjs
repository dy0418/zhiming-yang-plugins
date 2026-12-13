#!/usr/bin/env node
// 收入、成本与补偿测算。零依赖，需要 Node.js 18 及以上。
//
//   node income-calc.mjs model     [参数…]                        一个方案的月度收支、时薪和保本线
//   node income-calc.mjs compare   --file 方案.json               多个方案并排比较（例如外卖、快递、网约车各一个）
//   node income-calc.mjs sweep     [参数…] --sweep 参数=值,值,值    一个参数变动时，净收入和时薪怎么变
//   node income-calc.mjs vehicle   --file 车辆方案.json            租车、自有、以租代购在若干个月后的净成本
//   node income-calc.mjs severance --start YYYY-MM-DD --end YYYY-MM-DD --wage 月工资 [--avg-wage 当地上年度职工月平均工资]
//   node income-calc.mjs injury    --grade 1-10 --wage 本人工资 [--care-months 3] [--gig --base 计发基数 --living 当地低保标准]
//
// 通用选项：--json 输出 JSON；--name 方案名；--job rider|courier|driver，只用于标注。
//
// model、compare、sweep 的参数（没给的用默认值，结果里会列出哪些成本项按 0 计了）：
//   --days            每月出勤天数（默认 26）
//   --hours           每天在线或工作小时（默认 10）
//   --idle            空驶、等单时间占在线时长的比例，0.2 表示两成（默认 0）
//   --orders-per-hour 每个有效小时的单量，要和 --unit-price 一起给
//   --unit-price      单均收入（元/单）：配送费，派费加提成，或每单司机端流水
//   --hourly-rate     每个有效小时的收入（元），可与上面两项叠加
//   --base            每月固定收入（底薪），默认 0
//   --incentive       每月奖励、补贴合计，默认 0
//   --deduct          每月扣款、罚款合计，默认 0
//   --commission      平台抽成或信息服务费，占计件计时流水的百分比，默认 0
//   --rent            每月车辆租金，默认 0
//   --battery         每月电池租赁或换电月卡，默认 0
//   --km-per-day      每天行驶里程（千米），默认 0
//   --energy-per-km   每千米能源成本（元），默认 0
//   --energy-per-hour 每在线小时能源成本（元），默认 0
//   --energy-per-day  每天能源成本（元），默认 0
//   --insurance-year  每年保险费（元），按月摊，默认 0
//   --maintenance     每月保养维修，默认 0
//   --vehicle-price   自有车购车价（元），给了才算折旧
//   --residual        用完时的残值（元），默认 0
//   --life-months     打算用多少个月
//   --other           其他月成本（通信、餐损赔偿、住宿等），默认 0
//   --social          每月自己缴的灵活就业社保，默认 0；单列，不算营业成本
//   --setup           一次性投入（装备、押金、首付差价），用来算回本月数，默认 0
//
// 脚本只负责算。单价、抽成、奖励、社保费率这些数由你查清楚后传入，并在成稿里写明来源和日期。

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const DAY = 86400000;
const JOB_NAMES = { rider: "外卖 / 即时配送", courier: "快递", driver: "网约车" };
// 一次性伤残补助金的月数：《工伤保险条例》第三十五条至第三十七条；职业伤害保障的月数相同。
const INJURY_MONTHS = { 1: 27, 2: 25, 3: 23, 4: 21, 5: 18, 6: 16, 7: 13, 8: 11, 9: 9, 10: 7 };
const ALLOWANCE_1_4 = { 1: 0.9, 2: 0.85, 3: 0.8, 4: 0.75 };
const ALLOWANCE_5_6 = { 5: 0.7, 6: 0.6 };
const GIG_LUMP_5_6 = { 5: 30, 6: 25 };

const PARAMS = {
  days: { label: "每月出勤天数", def: 26, min: 1, max: 31 },
  hours: { label: "每天在线小时", def: 10, min: 0, max: 24 },
  idle: { label: "空驶等单占比", def: 0, min: 0, max: 0.9 },
  ordersPerHour: { label: "每有效小时单量", def: 0, min: 0, max: 100 },
  unitPrice: { label: "单均收入", def: 0, min: 0, max: 100000 },
  hourlyRate: { label: "每有效小时收入", def: 0, min: 0, max: 10000 },
  base: { label: "底薪", def: 0, min: 0, max: 1000000 },
  incentive: { label: "每月奖励补贴", def: 0, min: 0, max: 1000000 },
  deduct: { label: "每月扣款罚款", def: 0, min: 0, max: 1000000 },
  commission: { label: "平台抽成比例", def: 0, min: 0, max: 100 },
  rent: { label: "车辆租金", def: 0, min: 0, max: 1000000 },
  battery: { label: "电池租赁或换电", def: 0, min: 0, max: 1000000 },
  kmPerDay: { label: "每天行驶里程", def: 0, min: 0, max: 2000 },
  energyPerKm: { label: "每千米能源成本", def: 0, min: 0, max: 1000 },
  energyPerHour: { label: "每在线小时能源成本", def: 0, min: 0, max: 1000 },
  energyPerDay: { label: "每天能源成本", def: 0, min: 0, max: 10000 },
  insuranceYear: { label: "每年保险费", def: 0, min: 0, max: 1000000 },
  maintenance: { label: "每月保养维修", def: 0, min: 0, max: 1000000 },
  vehiclePrice: { label: "购车价", def: 0, min: 0, max: 100000000 },
  residual: { label: "残值", def: 0, min: 0, max: 100000000 },
  lifeMonths: { label: "使用月数", def: 0, min: 0, max: 600 },
  other: { label: "其他月成本", def: 0, min: 0, max: 1000000 },
  social: { label: "每月自缴社保", def: 0, min: 0, max: 1000000 },
  setup: { label: "一次性投入", def: 0, min: 0, max: 100000000 },
};

// ---------- 工具 ----------

// 用法错误：命令行里打印后退出；被测试引用时作为异常抛出。
class UsageError extends Error {}

function die(msg) {
  throw new UsageError(msg);
}

const camel = (key) => key.replace(/-([a-z])/g, (_, c) => c.toUpperCase());

function toNumber(value, name) {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) die(`「${name}」不是有限的数值`);
    return value;
  }
  const n = Number(String(value).replace(/[,\s，元%％]/g, ""));
  if (!Number.isFinite(n)) die(`「${name}」无法识别为数值：${value}`);
  return n;
}

// 把命令行选项或 JSON 对象统一成完整的参数表，并记下哪些用的是默认值。
function normalize(input = {}) {
  const p = {};
  const given = new Set();
  for (const [rawKey, rawValue] of Object.entries(input)) {
    const key = camel(rawKey);
    if (!PARAMS[key]) continue;
    const n = toNumber(rawValue, PARAMS[key].label);
    if (n === undefined) continue;
    const { min, max } = PARAMS[key];
    if (n < min || n > max) die(`「${PARAMS[key].label}」应在 ${min} 到 ${max} 之间，收到的是 ${n}`);
    p[key] = n;
    given.add(key);
  }
  for (const [key, spec] of Object.entries(PARAMS)) if (!(key in p)) p[key] = spec.def;
  if (p.residual > p.vehiclePrice) die("残值不能高于购车价");
  if (p.ordersPerHour > 0 && p.unitPrice <= 0) die("给了每有效小时单量，就要同时给 --unit-price（单均收入）");
  if (p.unitPrice > 0 && p.ordersPerHour <= 0) die("给了单均收入，就要同时给 --orders-per-hour（每有效小时单量）");
  return { p, defaultsUsed: Object.keys(PARAMS).filter((k) => !given.has(k)) };
}

const divide = (a, b) => (b > 0 ? a / b : null);

// ---------- 月度收支 ----------

function compute(input) {
  const { p, defaultsUsed } = normalize(input);
  const totalHours = p.days * p.hours;
  const effHours = totalHours * (1 - p.idle);
  const orders = effHours * p.ordersPerHour;
  const pieceIncome = orders * p.unitPrice;
  const hourIncome = effHours * p.hourlyRate;
  const variableIncome = pieceIncome + hourIncome;
  const gross = p.base + variableIncome + p.incentive;
  const commission = (variableIncome * p.commission) / 100;
  const energy = p.days * p.kmPerDay * p.energyPerKm + totalHours * p.energyPerHour + p.days * p.energyPerDay;
  const insurance = p.insuranceYear / 12;
  const depreciation = p.vehiclePrice > 0 && p.lifeMonths > 0 ? Math.max(0, p.vehiclePrice - p.residual) / p.lifeMonths : 0;
  const costs = {
    "平台抽成或信息服务费": commission,
    扣款与罚款: p.deduct,
    车辆租金: p.rent,
    电池租赁或换电: p.battery,
    能源: energy,
    "保险（按月摊）": insurance,
    保养维修: p.maintenance,
    车辆折旧: depreciation,
    其他: p.other,
  };
  const costTotal = Object.values(costs).reduce((a, b) => a + b, 0);
  const net = gross - costTotal;
  const takeHome = net - p.social;
  const hourlyNet = divide(net, totalHours);
  const hourlyTakeHome = divide(takeHome, totalHours);
  const dailyNet = divide(net, p.days);
  const paybackMonths = p.setup > 0 && net > 0 ? p.setup / net : null;

  // 保本线：收入按在线小时摊成“每小时毛贡献”，缺口除以它就是还要补的在线时长。
  const keepRatio = 1 - p.commission / 100;
  const perHour = divide(variableIncome - commission - energy, totalHours) ?? 0;
  let breakeven = null;
  if (net < 0) {
    const gap = -net;
    const out = {};
    // 保本需要的在线总时长 = 现在的时长 + 还要补的时长。
    if (perHour > 0) out.hoursPerDay = p.hours + divide(gap, perHour) / p.days;
    if (orders > 0 && p.unitPrice > 0 && keepRatio > 0) out.unitPrice = p.unitPrice + gap / (orders * keepRatio);
    if (effHours > 0 && p.hourlyRate > 0 && keepRatio > 0) out.hourlyRate = p.hourlyRate + gap / (effHours * keepRatio);
    if (Object.keys(out).length) breakeven = out;
  }
  return {
    p,
    defaultsUsed,
    totalHours,
    effHours,
    orders,
    pieceIncome,
    hourIncome,
    variableIncome,
    gross,
    costs,
    costTotal,
    net,
    takeHome,
    hourlyNet,
    hourlyTakeHome,
    dailyNet,
    paybackMonths,
    breakeven,
  };
}

// ---------- 车辆方案 ----------

// 一个方案在 m 个月后的净成本：付出的现金，减去手里那台车还值多少钱。
function vehicleCost(o, m) {
  const price = o.price || 0;
  const residual = o.residual !== undefined ? o.residual : price * (o.residualRate !== undefined ? o.residualRate : 0.35);
  const lifeMonths = o.lifeMonths || 120;
  const valueAt = (mm) => Math.max(residual, price * (1 - (1 - (residual / (price || 1))) * Math.min(1, mm / lifeMonths)));
  const upkeep = (o.maintenance || 0) * m;
  if (o.type === "rent") return o.monthly * m + upkeep;
  if (o.type === "own") return price - valueAt(m) + upkeep;
  const paid = o.down + o.monthly * Math.min(m, o.term);
  if (m >= o.term) return paid + (o.transferFee || 0) - valueAt(m) + upkeep;
  // 期数没供完就退出：车退回去，已付的不退，再赔违约金，手里没有资产。
  return paid + (o.penaltyRate || 0) * o.monthly * (o.term - m) + upkeep;
}

function runVehicle(spec) {
  const months = spec.months || [6, 12, 24, 36];
  if (!Array.isArray(spec.options) || !spec.options.length) die("车辆方案文件里要有 options 数组");
  return months.map((m) => ({
    months: m,
    rows: spec.options.map((o) => {
      if (!o.name || !["rent", "own", "hire"].includes(o.type)) die("每个车辆方案要有 name，type 只能是 rent、own、hire");
      if (o.type === "rent" && !(o.monthly > 0)) die(`「${o.name}」缺少 monthly（每月租金）`);
      if (o.type !== "rent" && !(o.price > 0)) die(`「${o.name}」缺少 price（车辆现价）`);
      if (o.type === "hire" && (!(o.monthly > 0) || !(o.term > 0))) die(`「${o.name}」缺少 monthly 或 term`);
      return { name: o.name, type: o.type, cost: vehicleCost(o, m), monthly: vehicleCost(o, m) / m, deposit: o.deposit || 0 };
    }),
  }));
}

// ---------- 经济补偿 ----------

const parseDate = (s, name) => {
  const m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(String(s).trim());
  if (!m) die(`「${name}」要写成 YYYY-MM-DD`);
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  if (d.getUTCMonth() !== Number(m[2]) - 1) die(`「${name}」不是有效的日期：${s}`);
  return d;
};
const daysIn = (y, mo) => new Date(Date.UTC(y, mo + 1, 0)).getUTCDate();
const addMonths = (d, n) => {
  const first = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + n, 1));
  return new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth(), Math.min(d.getUTCDate(), daysIn(first.getUTCFullYear(), first.getUTCMonth()))));
};
const addYears = (d, n) => addMonths(d, n * 12);

// 本单位工作年限折算成经济补偿的月数：每满一年一个月，六个月以上不满一年按一年，不满六个月半个月。
function serviceYears(start, end) {
  let years = 0;
  while (end >= addYears(start, years + 1)) years++;
  const anchor = addYears(start, years);
  let months = 0;
  while (end >= addMonths(anchor, months + 1)) months++;
  const days = Math.round((end - addMonths(anchor, months)) / DAY);
  return { years, months, days, n: years + (months >= 6 ? 1 : months > 0 || days > 0 ? 0.5 : 0) };
}

function severance({ start, end, wage, avgWage, type = "N" }) {
  const s = parseDate(start, "start");
  const e = parseDate(end, "end");
  if (e < s) die("结束日期早于开始日期");
  if (!(toNumber(wage, "月工资") > 0)) die("要给大于 0 的 --wage（解除前十二个月的平均月工资）");
  const service = serviceYears(s, e);
  let base = toNumber(wage, "月工资");
  let n = service.n;
  let capped = false;
  const cap = toNumber(avgWage, "当地上年度职工月平均工资");
  if (cap !== undefined && base > 3 * cap) {
    base = 3 * cap;
    capped = true;
    n = Math.min(n, 12);
  }
  const multiple = String(type).toUpperCase() === "2N" ? 2 : 1;
  return { ...service, base, capped, n, multiple, amount: n * base * multiple };
}

// ---------- 工伤与职业伤害待遇 ----------

function injury({ grade, wage, careMonths = 0, gig = false, base, living = 0 }) {
  const g = Math.round(toNumber(grade, "伤残等级"));
  if (!INJURY_MONTHS[g]) die("伤残等级应是 1 到 10 的整数");
  const months = toNumber(careMonths, "治疗期月数");
  if (!(months >= 0)) die("治疗期月数不能为负数");
  const lumpMonths = INJURY_MONTHS[g];
  const result = { grade: g, careMonths: months, lumpMonths };
  if (gig) {
    const b = toNumber(base, "计发基数");
    if (!(b > 0)) die("职业伤害保障口径要给 --base 计发基数：当地上年度城镇私营单位就业人员月平均工资的 60%，以当地办法为准");
    result.scheme = "职业伤害保障";
    result.base = b;
    result.lump = lumpMonths * b;
    result.livingAllowance = (toNumber(living, "当地低保标准") || 0) * months;
    if (g <= 4) result.monthlyAllowance = ALLOWANCE_1_4[g] * b;
    if (g <= 6) result.oneTimeAllowance5to6 = GIG_LUMP_5_6[g] * b;
    return result;
  }
  const w = toNumber(wage, "本人工资");
  if (!(w > 0)) die("要给大于 0 的 --wage 本人工资（工伤前十二个月平均月缴费工资）");
  result.scheme = "工伤保险";
  result.base = w;
  result.lump = lumpMonths * w;
  result.carePay = w * months;
  if (g <= 4 || g <= 6) result.monthlyAllowance = (g <= 4 ? ALLOWANCE_1_4[g] : ALLOWANCE_5_6[g]) * w;
  return result;
}

// ---------- 输出 ----------

const fmt = (n, digits = 0) =>
  n === null || n === undefined || !Number.isFinite(n) ? "—" : n.toLocaleString("zh-CN", { minimumFractionDigits: digits, maximumFractionDigits: digits });
const yuan = (n, digits = 0) => `${fmt(n, digits)} 元`;
const out = (s = "") => process.stdout.write(s + "\n");

function table(header, rows) {
  const line = (cells) => `| ${cells.join(" | ")} |`;
  return [line(header), line(header.map(() => "---")), ...rows.map(line)].join("\n");
}

function printModel(r, { name = "", job = "" } = {}) {
  const p = r.p;
  const heading = name ? `${name}${JOB_NAMES[job] ? `（${JOB_NAMES[job]}）` : ""}` : "未命名方案";
  out(`## 收支测算：${heading}`);
  out();
  const rows = [
    ["出勤", `${fmt(p.days)} 天 × ${fmt(p.hours, 1)} 小时，共 ${fmt(r.totalHours, 1)} 小时（有效 ${fmt(r.effHours, 1)} 小时）`],
    ["月单量", r.orders > 0 ? `${fmt(r.orders)} 单` : "—"],
    ["底薪", yuan(p.base)],
    ["奖励、补贴", yuan(p.incentive)],
    ["计件、计时收入", yuan(r.variableIncome)],
    ["**月流水**", `**${yuan(r.gross)}**`],
  ];
  for (const [label, v] of Object.entries(r.costs)) rows.push([label, yuan(v)]);
  rows.push(
    ["月成本合计", yuan(r.costTotal)],
    ["**营业净收入**", `**${yuan(r.net)}**`],
    ["自缴社保", yuan(p.social)],
    ["**到手**", `**${yuan(r.takeHome)}**`],
    ["折合时薪（按在线总时长）", r.hourlyNet === null ? "—" : `${fmt(r.hourlyNet, 1)} 元（到手口径 ${fmt(r.hourlyTakeHome, 1)} 元）`],
    ["折合每天净收入", r.dailyNet === null ? "—" : yuan(r.dailyNet)],
    ["一次性投入回本", r.paybackMonths === null ? "—" : `${fmt(r.paybackMonths, 1)} 个月`],
  );
  out(table(["项目", "数值"], rows));
  out();
  if (r.net >= 0) out("保本线：当前参数下已在保本线之上。");
  else if (r.breakeven) {
    const parts = [];
    if (r.breakeven.hoursPerDay !== null && r.breakeven.hoursPerDay !== undefined) parts.push(`每天至少在线 ${fmt(r.breakeven.hoursPerDay, 1)} 小时`);
    if (r.breakeven.unitPrice !== undefined) parts.push(`单均收入不低于 ${fmt(r.breakeven.unitPrice, 2)} 元`);
    if (r.breakeven.hourlyRate !== undefined) parts.push(`每小时收入不低于 ${fmt(r.breakeven.hourlyRate, 2)} 元`);
    out(`**保本线**：其他条件不变时，要${parts.join("，或者")}才能不亏。`);
    if (r.breakeven.hoursPerDay > 12) out("每天在线超过 12 小时的方案，实际上走不通，也走不得：靠加时长保本不如降成本或者换单价。");
  } else {
    out("**保本线**：按现在的单价和成本，在线越久亏得越多。先降固定成本或者换单价，不要靠加时长。");
  }
  if (r.setup > 0 && r.net <= 0) out(`一次性投入 ${yuan(r.setup)} 在当前参数下收不回来。`);
  // 只有成本类的默认值值得提醒：收入项没传，读者自己知道。
  const COST_KEYS = new Set(["commission", "deduct", "rent", "battery", "kmPerDay", "energyPerKm", "energyPerHour", "energyPerDay", "insuranceYear", "maintenance", "vehiclePrice", "other"]);
  const zeroDefaults = r.defaultsUsed.filter((k) => COST_KEYS.has(k) && p[k] === 0);
  const defaultHours = r.defaultsUsed.includes("days") || r.defaultsUsed.includes("hours");
  if (zeroDefaults.length || defaultHours) out();
  if (zeroDefaults.length) out(`注意：以下成本项没有传，按 0 计算，实际未必是 0：${zeroDefaults.map((k) => PARAMS[k].label).join("、")}。`);
  if (defaultHours) out(`注意：出勤用的是默认值（${p.days} 天 × ${p.hours} 小时）。`);
}

function compareRows(list) {
  return list.map(({ r, name }) => [
    name,
    yuan(r.gross),
    yuan(r.costTotal),
    `**${yuan(r.net)}**`,
    yuan(r.takeHome),
    r.hourlyNet === null ? "—" : fmt(r.hourlyNet, 1),
    r.paybackMonths === null ? (r.p.setup > 0 ? "收不回" : "—") : fmt(r.paybackMonths, 1),
    r.net >= 0 ? "已保本" : r.breakeven && r.breakeven.hoursPerDay != null ? `${fmt(r.breakeven.hoursPerDay, 1)} 小时/天` : "无解",
  ]);
}

function loadJson(file, what) {
  if (!file || file === true) die(`要先给 --file（${what}的 JSON 文件）`);
  let spec;
  try {
    spec = JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
  } catch (e) {
    die(`读不了方案文件 ${file}：${e.message}`);
  }
  return spec;
}

function printVehicle(plan, options) {
  out("## 车辆方案净成本");
  out();
  const months = plan.map((x) => x.months);
  const TYPE_NAMES = { rent: "租车", own: "自有车", hire: "以租代购" };
  const rows = plan[0].rows.map((row, i) => {
    const type = TYPE_NAMES[row.type] || row.type;
    const detail = [row.name === type ? "" : type, row.deposit ? `押金 ${fmt(row.deposit)} 元` : ""].filter(Boolean).join("，");
    return [detail ? `${row.name}（${detail}）` : row.name, ...plan.map((x) => `${yuan(x.rows[i].cost)}（月均 ${yuan(x.rows[i].monthly)}）`)];
  });
  out(table(["方案", ...months.map((m) => `${m} 个月后`)], rows));
  out();
  out("净成本 = 掏出去的钱 − 那时手里车辆还值多少。押金不计入成本，只占用资金。自有车按线性折旧；以租代购没有供完就退出的，已付的钱不退，还要赔违约金，手里没有车。没有计入利息和保险差价，比较时另外算。");
}

function printSeverance(r) {
  out("## 经济补偿测算");
  out();
  out(
    table(
      ["项目", "数值"],
      [
        ["本单位工作年限", `${r.years} 年 ${r.months} 个月 ${r.days} 天`],
        ["折算补偿月数", `${fmt(r.n, 1)} 个月`],
        ["计算基数", `${yuan(r.base)}${r.capped ? "（月工资高于当地上年度职工月平均工资三倍，按三倍计，年限最多十二年）" : ""}`],
        ["补偿倍数", r.multiple === 2 ? "2N（违法解除的赔偿金）" : "N"],
        ["**金额**", `**${yuan(r.amount)}**`],
      ],
    ),
  );
  out();
  out("依据：《劳动合同法》第四十七条。月工资指解除或终止前十二个月的平均工资。2008 年 1 月 1 日前入职的，这段年限按当时的规定另行计算，本脚本没有拆分。");
}

function printInjury(r) {
  const rows = [["保障口径", r.scheme], ["计发基数", yuan(r.base)], [`一次性伤残补助金`, `${r.lumpMonths} 个月 × 基数 = ${yuan(r.lump)}`]];
  if (r.carePay !== undefined) rows.push(["治疗期（停工留薪期）工资", `${fmt(r.careMonths, 1)} 个月 × 原工资 = ${yuan(r.carePay)}`]);
  if (r.livingAllowance !== undefined) rows.push(["治疗期生活保障费", `${fmt(r.careMonths, 1)} 个月 × 当地低保标准 = ${yuan(r.livingAllowance)}（由平台企业承担）`]);
  if (r.monthlyAllowance !== undefined) rows.push(["按月伤残津贴", `${yuan(r.monthlyAllowance)}/月${r.scheme === "工伤保险" && r.grade <= 6 ? "（一至四级由基金支付；五至六级限于难以安排工作）" : ""}`]);
  if (r.oneTimeAllowance5to6 !== undefined) rows.push(["五、六级一次性津贴", `${GIG_LUMP_5_6[r.grade]} 个月 × 基数 = ${yuan(r.oneTimeAllowance5to6)}`]);
  out(`## ${r.grade} 级伤残待遇估算`);
  out();
  out(table(["项目", "数值"], rows));
  out();
  if (r.scheme === "工伤保险") {
    out("依据：《工伤保险条例》第三十三条、第三十五条至第三十七条。本人工资有上下限：低于统筹地区职工平均工资 60% 的按 60% 计，高于 300% 的按 300% 计（第六十四条）。五级至十级在离职时另有一次性和省级标准的补助，具体数额查当地规定后另算。");
  } else {
    out("依据：职业伤害保障按各地的实施办法执行，这里的月数和比例对照上海的办法（沪人社规〔2025〕17 号）。待遇项目比工伤保险少：治疗期拿的是生活保障费而不是原工资，也没有离职时的一次性工伤医疗补助金和伤残就业补助金。其他省市以当地办法为准。");
  }
}

// ---------- 命令 ----------

const HELP = `收入、成本与补偿测算

用法：
  node income-calc.mjs model     [参数…]                        一个方案的月度收支、时薪和保本线
  node income-calc.mjs compare   --file 方案.json               多个方案并排比较
  node income-calc.mjs sweep     [参数…] --sweep 参数=值,值,值    一个参数变动时，净收入和时薪怎么变
  node income-calc.mjs vehicle   --file 车辆方案.json            租车、自有、以租代购在若干个月后的净成本
  node income-calc.mjs severance --start YYYY-MM-DD --end YYYY-MM-DD --wage 月工资 [--avg-wage 当地上年度职工月平均工资] [--type N|2N]
  node income-calc.mjs injury    --grade 1-10 --wage 本人工资 [--care-months 3]
                                 职业伤害保障口径：--gig --base 计发基数 [--care-months 3 --living 当地低保标准]

model 的常用参数：
  --days 26 --hours 10 --idle 0.2            出勤 26 天，每天在线 10 小时，其中两成时间在空驶或等单
  --orders-per-hour 2.5 --unit-price 5.5     每个有效小时 2.5 单，单均 5.5 元
  --hourly-rate 30                           每个有效小时 30 元（可与上面叠加）
  --base 0 --incentive 300 --deduct 200      底薪、每月奖励补贴、每月扣款罚款
  --commission 20                            平台抽成占计件计时流水的 20%
  --rent 4500 --battery 300 --insurance-year 12000 --maintenance 300 --other 200
  --km-per-day 250 --energy-per-km 0.15      能源成本（也可以用 --energy-per-hour、--energy-per-day）
  --vehicle-price 120000 --residual 40000 --life-months 48   自有车折旧
  --social 1500                              每月自己缴的社保，单列，不算营业成本
  --setup 3000                               一次性投入，用来算回本月数
  --json 输出 JSON；--name 方案名；--job rider|courier|driver

方案文件（compare）的写法：{"scenarios":[{"name":"美团众包","job":"rider","days":26,"hours":10,"ordersPerHour":2.5,"unitPrice":5.5}]}
车辆方案文件（vehicle）的写法：{"months":[6,12,24,36],"options":[{"name":"租车","type":"rent","monthly":4500,"deposit":5000},
  {"name":"自有","type":"own","price":120000,"residualRate":0.35,"lifeMonths":96,"maintenance":200},
  {"name":"以租代购","type":"hire","price":120000,"residualRate":0.35,"lifeMonths":96,"down":20000,"monthly":3800,"term":36,"transferFee":5000,"penaltyRate":0.1}]}

脚本只负责算。单价、抽成、奖励、社保费率这些数由你查清楚后传入，并在成稿里写明来源和日期。`;

function parseArgs(argv) {
  const pos = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) {
      pos.push(a);
      continue;
    }
    const next = argv[i + 1];
    const value = next !== undefined && !next.startsWith("--") ? argv[++i] : true;
    const key = a.slice(2);
    flags[key] = flags[key] === undefined ? value : [].concat(flags[key], value);
  }
  return { pos, flags };
}

const readFlag = (flags, key) => (flags[key] === true ? undefined : flags[key]);

function loadScenarios(spec) {
  const list = Array.isArray(spec) ? spec : spec.scenarios;
  if (!Array.isArray(list) || !list.length) die('方案文件里要有 scenarios 数组，或者直接是一个数组，每项形如 {"name":"…","days":26}');
  return list.map((s, i) => ({ name: s.name || `方案 ${i + 1}`, input: { ...s } }));
}

function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  const { flags } = parseArgs(rest);
  const json = flags.json === true;
  const meta = { name: typeof flags.name === "string" ? flags.name : "", job: typeof flags.job === "string" ? flags.job : "" };
  if (!cmd || cmd === "--help" || cmd === "-h" || cmd === "help") {
    out(HELP);
    return cmd ? 0 : 1;
  }
  if (cmd === "model") {
    const r = compute(flags);
    if (json) return out(JSON.stringify(r, null, 2)), 0;
    printModel(r, meta);
    return 0;
  }
  if (cmd === "compare") {
    const list = loadScenarios(loadJson(readFlag(flags, "file"), "方案")).map((s) => ({ name: s.name, r: compute(s.input) }));
    if (json) return out(JSON.stringify(list, null, 2)), 0;
    out("## 方案比较");
    out();
    out(table(["方案", "月流水", "月成本", "营业净收入", "到手", "时薪（元）", "一次性投入回本（月）", "保本在线时长"], compareRows(list)));
    out();
    out("时薪按在线总时长算，包含等单和空驶。各方案没传的成本项按 0 计，比较前先确认各方案传了同样口径的成本。");
    return 0;
  }
  if (cmd === "sweep") {
    const sweeps = [].concat(readFlag(flags, "sweep") || []).filter(Boolean);
    if (!sweeps.length) die("要先给 --sweep 参数=值,值,值，例如 --sweep hours=8,10,12");
    const results = sweeps.map((spec) => {
      const eq = spec.indexOf("=");
      if (eq < 0) die(`--sweep 要写成 参数=值,值,值，收到的是 ${spec}`);
      const key = camel(spec.slice(0, eq));
      if (!PARAMS[key]) die(`不认识的参数「${spec.slice(0, eq)}」`);
      const values = spec
        .slice(eq + 1)
        .split(/[,，]/)
        .map((v) => toNumber(v, PARAMS[key].label));
      return { key, values, rows: values.map((v) => compute({ ...flags, [key]: v })) };
    });
    if (json) return out(JSON.stringify(results, null, 2)), 0;
    out("## 单参数变动测算");
    out();
    for (const s of results) {
      out(`### ${PARAMS[s.key].label}`);
      out();
      out(
        table(
          ["取值", "月单量", "月流水", "月成本", "营业净收入", "到手", "时薪（元）"],
          s.rows.map((r, i) => [
            fmt(s.values[i], 2),
            r.orders > 0 ? fmt(r.orders) : "—",
            yuan(r.gross),
            yuan(r.costTotal),
            `**${yuan(r.net)}**`,
            yuan(r.takeHome),
            r.hourlyNet === null ? "—" : fmt(r.hourlyNet, 1),
          ]),
        ),
      );
      out();
    }
    return 0;
  }
  if (cmd === "vehicle") {
    const spec = loadJson(readFlag(flags, "file"), "车辆方案");
    const plan = runVehicle(spec);
    if (json) return out(JSON.stringify(plan, null, 2)), 0;
    printVehicle(plan);
    return 0;
  }
  if (cmd === "severance") {
    const r = severance({
      start: readFlag(flags, "start"),
      end: readFlag(flags, "end"),
      wage: readFlag(flags, "wage"),
      avgWage: readFlag(flags, "avg-wage"),
      type: readFlag(flags, "type") || "N",
    });
    if (json) return out(JSON.stringify(r, null, 2)), 0;
    printSeverance(r);
    return 0;
  }
  if (cmd === "injury") {
    const r = injury({
      grade: readFlag(flags, "grade"),
      wage: readFlag(flags, "wage"),
      careMonths: readFlag(flags, "care-months") ?? 0,
      gig: flags.gig === true,
      base: readFlag(flags, "base"),
      living: readFlag(flags, "living") ?? 0,
    });
    if (json) return out(JSON.stringify(r, null, 2)), 0;
    printInjury(r);
    return 0;
  }
  out(`不认识的命令「${cmd}」。`);
  out();
  out(HELP);
  return 1;
}

const invokedPath = process.argv[1] ? resolve(process.argv[1]) : "";
const selfPath = fileURLToPath(import.meta.url);
const isMain = Boolean(invokedPath) && invokedPath.toLowerCase() === selfPath.toLowerCase();
if (isMain) {
  try {
    process.exitCode = main();
  } catch (e) {
    if (!(e instanceof UsageError)) throw e;
    console.error(e.message);
    process.exitCode = 1;
  }
}

export { PARAMS, normalize, compute, vehicleCost, runVehicle, serviceYears, severance, injury };
