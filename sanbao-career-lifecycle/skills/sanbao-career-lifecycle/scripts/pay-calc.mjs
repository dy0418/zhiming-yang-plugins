#!/usr/bin/env node
// 工资与补偿计算。零依赖，需要 Node.js 18 及以上。
// 最低工资、社保费率、高温津贴、当地平均工资这些会变、各地不同的数，一律由调用方查好后传入；脚本只负责算。
//
//   node pay-calc.mjs convert   --wage 5000 [--min-wage 2740]
//   node pay-calc.mjs overtime  --wage 5000 --weekday 20 --rest 8 --holiday 8 [--scheme standard|comprehensive]
//   node pay-calc.mjs payslip   --items "基本工资=3500,岗位津贴=800,绩效=700" [--weekday 20 --rest 8 --holiday 8]
//                               [--social 525 --fund 600 --extra 1000 --other 0] [--months 12]
//   node pay-calc.mjs leave     (--service-years 12 | --since 2010-06) [--wage 5000 --unspent 4]
//                               [--joined 2026-03-16] [--left 2026-12-31 --used 2] [--as-of 2026-12-13]
//   node pay-calc.mjs severance --start 2018-05-01 --end 2026-12-31 --wage 6000 --type N|N+1|2N|0 [--cap 36000] [--min-wage 2740]
//   node pay-calc.mjs cost      --wage 5000 [--headcount 20 --months 12] [--pension 16 --medical 8 --unemployment 0.5 --injury 0.4 --fund 5]
//                               [--pension-ee 8 --medical-ee 2 --unemployment-ee 0.5] [--commercial 300]
//   node pay-calc.mjs bands     --levels 5 --base 4000 [--step 15 --width 40 --start 1]
//
// convert    月工资折成日工资、小时工资；给了最低工资标准就顺手比一下
// overtime   加班费。standard 是标准工时制；comprehensive 是经批准实行综合计算工时制的岗位（保安常见）
// payslip    工资条：各项工资加加班费，扣个人社保、公积金、个税，算到手工资（个税按累计预扣法逐月算）
// leave      年休假天数；入职、离职当年的折算；应休未休的折算工资
// severance  经济补偿（N）、代通知金（+1）、违法解除赔偿金（2N）
// cost       用人单位为一个岗位每月实际花多少（工资加单位缴的社保、公积金、商业保险）
// bands      等级薪酬带宽：各等级工资的下限、中位、上限
//
// 选项：--json 输出 JSON；--round N 金额保留几位小数（默认 2）。
// 退出码：0 算完；1 用法或参数错误。

import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

// 月计薪天数 (365 − 104) ÷ 12；月工作日 (365 − 104 − 13) ÷ 12，2025 年起全年法定节假日 13 天。
const PAY_DAYS = 21.75;
const WORK_DAYS = 20.67;
const HOURS_PER_DAY = 8;
const OT_CAP_HOURS_MONTH = 36;
const BASIC_DEDUCTION = 5000; // 个税基本减除费用，每月
// 居民个人工资薪金所得预扣预缴税率表：应纳税所得额上限、预扣率、速算扣除数
const BRACKETS = [
  [36000, 0.03, 0],
  [144000, 0.1, 2520],
  [300000, 0.2, 16920],
  [420000, 0.25, 31920],
  [660000, 0.3, 52920],
  [960000, 0.35, 85920],
  [Infinity, 0.45, 181920],
];

const HELP = `工资与补偿计算

用法：
  node pay-calc.mjs convert   --wage 5000 [--min-wage 2740]
  node pay-calc.mjs overtime  --wage 5000 --weekday 20 --rest 8 --holiday 8 [--scheme standard|comprehensive]
  node pay-calc.mjs payslip   --items "基本工资=3500,岗位津贴=800,绩效=700" [--weekday 20 --rest 8 --holiday 8]
                              [--social 525 --fund 600 --extra 1000] [--months 12]
  node pay-calc.mjs leave     (--service-years 12 | --since 2010-06) [--wage 5000 --unspent 4]
                              [--joined 2026-03-16] [--left 2026-12-31 --used 2] [--as-of 2026-12-13]
  node pay-calc.mjs severance --start 2018-05-01 --end 2026-12-31 --wage 6000 --type N|N+1|2N|0 [--cap 36000] [--min-wage 2740]
  node pay-calc.mjs cost      --wage 5000 [--headcount 20 --months 12] [--pension 16 --medical 8 --unemployment 0.5 --injury 0.4 --fund 5]
                              [--pension-ee 8 --medical-ee 2 --unemployment-ee 0.5] [--commercial 300]
  node pay-calc.mjs bands     --levels 5 --base 4000 [--step 15 --width 40 --start 1]

参数：
  convert    --wage 月工资；--min-wage 当地月最低工资标准
  overtime   --wage 加班费计算基数（月）；--weekday 平日延时小时；--rest 休息日小时；--holiday 法定节假日小时
             --scheme standard（默认）或 comprehensive（综合计算工时制：超过总法定标准工时的部分都按 150%，法定节假日按 300%）
  payslip    --items "项目=金额"，逗号分隔；加班小时同上；--social 个人社保合计；--fund 个人公积金；
             --extra 每月专项附加扣除（子女教育、赡养老人、房租等合计）；--other 其他扣除；--months 算几个月（默认 12）
  leave      --service-years 累计工作年限（含以前单位），或 --since 开始工作时间（YYYY-MM 或 YYYY-MM-DD）；
             --unspent 应休未休天数；--wage 用于折算的月工资；--joined 今年入职的日期；--left 离职日期；--used 已休天数
  severance  --start 入职日期；--end 离职日期；--wage 离职前 12 个月平均工资；--type N、N+1、2N 或 0；
             --cap 当地上年度职工月平均工资的 3 倍（没有就不封顶）；--min-wage 当地月最低工资标准
  cost       --wage 应发工资；--headcount 人数；--months 月数；--pension 等单位费率（%）；--*-ee 个人费率（%）；--commercial 商业保险（元/人/年）
  bands      --levels 等级数；--base 最低等级的中位工资；--step 级差（%）；--width 带宽（%）；--start 起始等级号

金额单位都是元。选项：--json 输出 JSON；--round N 金额保留几位小数（默认 2）。`;

// ---------- 基础 ----------

class Usage extends Error {}
const usage = (message) => {
  throw new Usage(message);
};
const pad = (n) => String(n).padStart(2, "0");
const round = (x, n = 2) => {
  const p = 10 ** n;
  const v = x * p;
  // 连乘留下的浮点误差（比如 6083.5 算成 6083.499999999999）不该影响四舍五入，按相对量补一个极小的余量。
  return Math.round(v + Math.abs(v) * 1e-12) / p;
};
const fmt = (x, n = 2) =>
  round(x, n).toLocaleString("en-US", { minimumFractionDigits: n, maximumFractionDigits: n });

function parseArgs(argv) {
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) usage(`不认识的参数「${a}」，选项都要写成 --名称 值。`);
    const eq = a.indexOf("=");
    if (eq > 0) {
      flags[a.slice(2, eq)] = a.slice(eq + 1);
      continue;
    }
    const next = argv[i + 1];
    flags[a.slice(2)] = next !== undefined && !next.startsWith("--") ? argv[++i] : true;
  }
  return flags;
}

const num = (v, name) => {
  if (v === undefined || v === true || v === "") usage(`缺少参数：--${name}`);
  const n = Number(String(v).replace(/[,\s元]/g, ""));
  if (!Number.isFinite(n)) usage(`「${v}」不是数字：--${name}`);
  return n;
};
const nonNegative = (n, name) => {
  if (n < 0) usage(`--${name} 不能是负数。`);
  return n;
};
const numOr = (v, fallback, name) => (v === undefined ? fallback : nonNegative(num(v, name), name));
const intOr = (v, fallback, name) => {
  if (v === undefined) return fallback;
  const n = num(v, name);
  if (!Number.isInteger(n) || n < 0) usage(`--${name} 要写 0 或正整数，收到「${v}」。`);
  return n;
};

const toDate = (s, name) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s));
  if (!m) usage(`--${name} 的日期请写成 YYYY-MM-DD，收到「${s}」。`);
  const d = new Date(+m[1], +m[2] - 1, +m[3]);
  if (d.getMonth() !== +m[2] - 1 || d.getDate() !== +m[3]) usage(`--${name} 不是有效的日期：${s}`);
  return d;
};
const ymdOf = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
// 首尾两天都算进去
const daysBetween = (a, b) => Math.round((b - a) / 86400000) + 1;
const addYears = (d, n) => {
  const x = new Date(d.getFullYear() + n, d.getMonth(), 1);
  x.setDate(Math.min(d.getDate(), new Date(x.getFullYear(), x.getMonth() + 1, 0).getDate()));
  return x;
};

// 从 a 到 b 经过了几年几个月几天
function splitYears(a, b) {
  let years = b.getFullYear() - a.getFullYear();
  let months = b.getMonth() - a.getMonth();
  let days = b.getDate() - a.getDate();
  if (days < 0) {
    months -= 1;
    days += new Date(b.getFullYear(), b.getMonth(), 0).getDate();
  }
  if (months < 0) {
    years -= 1;
    months += 12;
  }
  return { years, months, days };
}
// 每满一年算一年；满六个月不满一年算一年（「六个月以上」含六个月本身）；不满六个月算半年
const monthsOfService = (a, b) => {
  const { years, months, days } = splitYears(a, b);
  return years + (months >= 6 ? 1 : months > 0 || days > 0 ? 0.5 : 0);
};
const describeTenure = (a, b) => {
  const { years, months, days } = splitYears(a, b);
  return [years && `${years} 年`, months && `${months} 个月`, days && `${days} 天`].filter(Boolean).join(" ") || "0 天";
};

// 累计工作年限（含以前单位）对应的全年年休假天数
const annualLeaveDays = (fullYears) => (fullYears < 1 ? 0 : fullYears < 10 ? 5 : fullYears < 20 ? 10 : 15);

function taxOn(taxable) {
  if (taxable <= 0) return 0;
  const [, rate, quick] = BRACKETS.find(([up]) => taxable <= up);
  return Math.max(0, round(taxable * rate - quick, 2));
}

// 累计预扣法：每月收入不变时，逐月算本月应预扣的个税
function withholding(months, monthlyTaxable) {
  let paid = 0;
  const rows = [];
  for (let k = 1; k <= months; k++) {
    const cumulativeTaxable = round(monthlyTaxable * k - BASIC_DEDUCTION * k, 2);
    const tax = round(Math.max(0, taxOn(cumulativeTaxable) - paid), 2);
    paid = round(paid + tax, 2);
    rows.push({ month: k, cumulativeTaxable, tax, cumulativeTax: paid });
  }
  return rows;
}

const overtimeAmount = (wage, { weekday, rest, holiday }, scheme) => {
  const hourly = wage / PAY_DAYS / HOURS_PER_DAY;
  const comprehensive = scheme === "comprehensive";
  const weekdayPay = round(hourly * 1.5 * weekday, 2);
  const restPay = round(hourly * (comprehensive ? 1.5 : 2) * rest, 2);
  const holidayPay = round(hourly * 3 * holiday, 2);
  return {
    hourly,
    weekday,
    rest,
    holiday,
    restRate: comprehensive ? 150 : 200,
    weekdayPay,
    restPay,
    holidayPay,
    total: round(weekdayPay + restPay + holidayPay, 2),
    hours: round(weekday + rest + holiday, 2),
  };
};

const OT_NOTES = (scheme) => [
  "折算：日工资＝月工资÷21.75，小时工资＝日工资÷8。",
  "平日延时 150%；休息日 200%（能安排补休的，补休后可以不付）；法定节假日 300%，不能用补休代替。",
  "依据：《劳动法》第四十四条。" +
    (scheme === "comprehensive" ? "综合计算工时制要经人社部门批准，周期内总工时超过法定标准工时的部分才算加班。" : ""),
];

// ---------- 各项计算 ----------

function calcConvert(f) {
  const wage = nonNegative(num(f.wage, "wage"), "wage");
  const daily = wage / PAY_DAYS;
  const hourly = daily / HOURS_PER_DAY;
  const result = { payDays: PAY_DAYS, workDays: WORK_DAYS, wage, daily: round(daily, 4), hourly: round(hourly, 4) };
  const lines = [
    `月工资：${fmt(wage)} 元`,
    `日工资：${fmt(daily)} 元（÷21.75）`,
    `小时工资：${fmt(hourly)} 元（÷21.75÷8）`,
    `月平均工作日 ${WORK_DAYS} 天，约 ${fmt(WORK_DAYS * HOURS_PER_DAY, 2)} 小时`,
  ];
  const notes = ["21.75 是月计薪天数，2025 年起法定节假日 13 天，月工作日为 20.67 天；加班费、日工资一律用 21.75 折算。"];
  if (f["min-wage"] !== undefined) {
    const min = nonNegative(num(f["min-wage"], "min-wage"), "min-wage");
    const ok = wage >= min;
    Object.assign(result, { minWage: min, meetsMinimum: ok, gap: ok ? 0 : round(min - wage, 2) });
    lines.push(ok ? `当地月最低工资 ${fmt(min)} 元：不低于 ✓` : `当地月最低工资 ${fmt(min)} 元：低了 ${fmt(min - wage)} 元 ✗`);
    notes.push("比最低工资时，加班费、中班夜班高温低温井下有毒有害等特殊环境津贴、法定福利不算在内；个人缴的社保和公积金算不算，各地口径不同（北京、上海不算在内），以当地规定为准。");
  }
  return { title: "工资折算", result, lines, notes };
}

function calcOvertime(f) {
  const wage = nonNegative(num(f.wage, "wage"), "wage");
  const scheme = f.scheme === undefined ? "standard" : String(f.scheme);
  if (!["standard", "comprehensive"].includes(scheme)) usage(`--scheme 只能是 standard 或 comprehensive，收到「${f.scheme}」。`);
  const hours = {
    weekday: numOr(f.weekday, 0, "weekday"),
    rest: numOr(f.rest, 0, "rest"),
    holiday: numOr(f.holiday, 0, "holiday"),
  };
  const ot = overtimeAmount(wage, hours, scheme);
  const result = { scheme, ...ot, grossWithOvertime: round(wage + ot.total, 2), withinCap: ot.hours <= OT_CAP_HOURS_MONTH };
  const lines = [
    `计算基数：${fmt(wage)} 元／月，小时工资 ${fmt(ot.hourly)} 元`,
    `平日延时 ${fmt(hours.weekday)} 小时 × 150%：${fmt(ot.weekdayPay)} 元`,
    `休息日 ${fmt(hours.rest)} 小时 × ${ot.restRate}%：${fmt(ot.restPay)} 元`,
    `法定节假日 ${fmt(hours.holiday)} 小时 × 300%：${fmt(ot.holidayPay)} 元`,
    `加班费合计：${fmt(ot.total)} 元`,
    `当月应发（工资＋加班费）：${fmt(result.grossWithOvertime)} 元`,
  ];
  const notes = OT_NOTES(scheme);
  if (!result.withinCap) {
    lines.push(`注意：当月加班 ${fmt(ot.hours)} 小时，超过每月 ${OT_CAP_HOURS_MONTH} 小时的上限（《劳动法》第四十一条）。`);
  }
  notes.push("加班费基数不得低于当地最低工资标准；按合同约定的哪一部分工资算基数，各地口径不同，以当地规定为准。");
  return { title: scheme === "comprehensive" ? "加班费（综合计算工时制）" : "加班费（标准工时制）", result, lines, notes };
}

function parseItems(raw) {
  if (raw === undefined || raw === true || raw === "") usage('缺少参数：--items，写成 "基本工资=3500,岗位津贴=800"');
  const items = String(raw)
    .split(/[,，;；]/)
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => {
      const m = /^(.+?)[:=＝](.+)$/.exec(s);
      if (!m) usage(`--items 里每一项要写成 名称=金额，收到「${s}」。`);
      const amount = nonNegative(num(m[2], "items"), "items");
      return { name: m[1].trim(), amount };
    });
  if (!items.length) usage("--items 至少要有一项。");
  return items;
}

function calcPayslip(f) {
  const items = parseItems(f.items);
  const base = round(items.reduce((s, x) => s + x.amount, 0), 2);
  const scheme = f.scheme === undefined ? "standard" : String(f.scheme);
  if (!["standard", "comprehensive"].includes(scheme)) usage(`--scheme 只能是 standard 或 comprehensive，收到「${f.scheme}」。`);
  const hours = {
    weekday: numOr(f.weekday, 0, "weekday"),
    rest: numOr(f.rest, 0, "rest"),
    holiday: numOr(f.holiday, 0, "holiday"),
  };
  const ot = overtimeAmount(f["ot-base"] !== undefined ? num(f["ot-base"], "ot-base") : base, hours, scheme);
  const social = numOr(f.social, 0, "social");
  const fund = numOr(f.fund, 0, "fund");
  const extra = numOr(f.extra, 0, "extra");
  const other = numOr(f.other, 0, "other");
  const months = intOr(f.months, 12, "months") || 12;
  const gross = round(base + ot.total, 2);
  const rows = withholding(months, gross - social - fund - other - extra).map((r) => ({
    ...r,
    takeHome: round(gross - social - fund - r.tax, 2),
    cumulativeTakeHome: round((gross - social - fund) * r.month - r.cumulativeTax, 2),
  }));
  const last = rows[rows.length - 1];
  const result = {
    items,
    base,
    overtime: ot,
    gross,
    social,
    fund,
    other,
    extraDeduction: extra,
    months,
    annualGross: round(gross * months, 2),
    annualTax: last.cumulativeTax,
    annualTakeHome: last.cumulativeTakeHome,
    firstMonth: rows[0],
    lastMonth: last,
    rows,
  };
  const lines = [
    `应发项目：${items.map((x) => `${x.name} ${fmt(x.amount)}`).join("；")}；合计 ${fmt(base)} 元`,
    `加班费：${fmt(ot.total)} 元`,
    `应发合计（每月）：${fmt(gross)} 元`,
    `个人扣缴：社保 ${fmt(social)}，公积金 ${fmt(fund)}${other ? `，其他 ${fmt(other)}` : ""}`,
  ];
  if (months <= 12) {
    lines.push("月份 | 累计应纳税所得额 | 本月个税 | 本月到手 | 累计个税 | 累计到手");
    for (const r of rows) {
      lines.push(`${r.month} | ${fmt(Math.max(0, r.cumulativeTaxable))} | ${fmt(r.tax)} | ${fmt(r.takeHome)} | ${fmt(r.cumulativeTax)} | ${fmt(r.cumulativeTakeHome)}`);
    }
  } else {
    lines.push(`第 1 个月：个税 ${fmt(rows[0].tax)} 元，到手 ${fmt(rows[0].takeHome)} 元`);
    lines.push(`第 ${months} 个月：个税 ${fmt(last.tax)} 元，到手 ${fmt(last.takeHome)} 元`);
  }
  lines.push(`${months} 个月合计：应发 ${fmt(result.annualGross)} 元，个税 ${fmt(result.annualTax)} 元，到手 ${fmt(result.annualTakeHome)} 元`);
  const notes = [
    "个税按居民个人工资薪金的累计预扣法估算：累计应纳税所得额＝累计收入−累计减除费用（每月 5000）−累计专项扣除（个人社保、公积金）−累计专项附加扣除−其他扣除；月度之间收入不变才会出现上表的结果。",
    "没有考虑年终奖、全年一次性奖金、劳务报酬等其他收入，实际扣税以单位申报为准。",
    "到手工资＝应发工资−个人社保−个人公积金−个税；单位缴的那部分社保不从工资里扣。",
  ];
  return { title: "工资条", result, lines, notes };
}

function calcLeave(f) {
  const asOf = f.asof !== undefined ? toDate(f.asof, "as-of") : new Date();
  const ymdAsOf = ymdOf(asOf);
  let fullYears;
  let how;
  if (f.since !== undefined) {
    const m = /^(\d{4})-(\d{2})(?:-(\d{2}))?$/.exec(String(f.since));
    if (!m) usage(`--since 请写成 YYYY-MM 或 YYYY-MM-DD，收到「${f.since}」。`);
    const since = new Date(+m[1], +m[2] - 1, m[3] ? +m[3] : 1);
    if (since > asOf) usage(`--since（${f.since}）晚于计算日期（${ymdAsOf}）。`);
    const { years } = splitYears(since, asOf);
    fullYears = addYears(since, years + 1) <= asOf ? years + 1 : years;
    how = `从 ${f.since} 到 ${ymdAsOf}，整 ${fullYears} 年`;
  } else {
    fullYears = Math.floor(numOr(f["service-years"], 0, "service-years"));
    how = `按累计工作 ${f["service-years"]} 年`;
  }
  const annual = annualLeaveDays(fullYears);
  const result = { asOf: ymdAsOf, fullYears, annualDays: annual };
  const lines = [`累计工作年限：${how}`, `全年年休假：${annual} 天`];
  const notes = ["累计工作年限包括在以前单位的工作时间，不只算本单位。", "依据：《职工带薪年休假条例》第三条；折算办法见《企业职工带薪年休假实施办法》。"];

  if (f.joined !== undefined) {
    const joined = toDate(f.joined, "joined");
    const yearEnd = new Date(asOf.getFullYear(), 11, 31);
    const remaining = daysBetween(joined, yearEnd);
    const prorated = annual ? Math.floor((remaining / 365) * annual + 1e-9) : 0;
    Object.assign(result, { joined: ymdOf(joined), remainingCalendarDays: remaining, proratedDays: prorated });
    lines.push(
      `${ymdOf(joined)} 入职：当年在本单位剩余日历天数 ${remaining} 天，${remaining}÷365×${annual}＝${prorated} 天（折算后不足 1 整天的部分不享受）`
    );
    notes.push("入职当年的折算按入职日到 12 月 31 日（首尾都算）估算；入职当天算不算，各地口径略有出入。");
  }
  if (f.left !== undefined) {
    const left = toDate(f.left, "left");
    const start = f.joined !== undefined ? toDate(f.joined, "joined") : new Date(left.getFullYear(), 0, 1);
    if (start > left) usage(`入职日期（${ymdOf(start)}）晚于离职日期（${ymdOf(left)}）。`);
    const elapsed = daysBetween(start, left);
    const used = numOr(f.used, 0, "used");
    const unsettled = annual ? Math.max(0, Math.floor((elapsed / 365) * annual - used + 1e-9)) : 0;
    Object.assign(result, { left: ymdOf(left), elapsedCalendarDays: elapsed, usedDays: used, unsettledDays: unsettled });
    lines.push(`${ymdOf(left)} 离职：当年在本单位已过日历天数 ${elapsed} 天，${elapsed}÷365×${annual}−${used}＝${unsettled} 天应休未休（不足 1 整天的部分不支付）`);
    if (f.unspent !== undefined) usage("--left 和 --unspent 只给一个：离职折算用 --left，自己知道天数就用 --unspent。");
  }
  const unspent = f.left !== undefined ? result.unsettledDays : numOr(f.unspent, 0, "unspent");
  if (unspent) {
    const daily = numOr(f.wage, 0, "wage") / PAY_DAYS;
    const extra200 = round(daily * 2 * unspent, 2);
    const total300 = round(daily * 3 * unspent, 2);
    Object.assign(result, { unspentDays: unspent, dailyWage: round(daily, 4), payAt300: total300, additionalAt200: extra200 });
    lines.push(
      f.wage !== undefined
        ? `应休未休 ${unspent} 天：按日工资的 300% 共 ${fmt(total300)} 元；其中 100% 是已经发过的正常工资，单位另需支付 200% 即 ${fmt(extra200)} 元`
        : `应休未休 ${unspent} 天（要算金额再加 --wage 月工资）`
    );
    notes.push("依据：《职工带薪年休假条例》第五条。折算用的月工资是支付前 12 个月剔除加班工资后的月平均工资，在本单位不满 12 个月的按实际月份平均。");
  }
  return { title: "年休假", result, lines, notes };
}

function calcSeverance(f) {
  const start = toDate(f.start, "start");
  const end = f.end !== undefined ? toDate(f.end, "end") : new Date();
  if (start > end) usage(`入职日期（${ymdOf(start)}）晚于离职日期（${ymdOf(end)}）。`);
  const type = String(f.type === undefined ? "N" : f.type)
    .toUpperCase()
    .replace(/＋/g, "+")
    .replace(/\s+/g, "");
  if (!["N", "N+1", "2N", "0"].includes(type)) usage(`--type 只能是 N、N+1、2N 或 0，收到「${f.type}」。`);
  let wage = nonNegative(num(f.wage, "wage"), "wage");
  const notes = [];
  if (f["min-wage"] !== undefined) {
    const min = nonNegative(num(f["min-wage"], "min-wage"), "min-wage");
    if (wage < min) {
      notes.push(`月工资低于当地最低工资标准，按最低工资 ${fmt(min)} 元计算（《劳动合同法实施条例》第二十七条）。`);
      wage = min;
    }
  }
  // 2008 年 1 月 1 日《劳动合同法》施行前后分段计算（第九十七条）
  const cut = new Date(2007, 11, 31);
  const hasPre = start <= cut;
  const pre = hasPre ? { start, end: cut < end ? cut : end } : null;
  const post = { start: hasPre ? new Date(2008, 0, 1) : start, end };
  const preMonths = pre ? monthsOfService(pre.start, pre.end) : 0;
  let postMonths = monthsOfService(post.start, post.end);
  const cap = f.cap !== undefined ? nonNegative(num(f.cap, "cap"), "cap") : null;
  // 3 倍封顶和 12 年上限只管 2008 年以后的年限；以前的年限按实际工资算，不封顶。
  let base = wage;
  let capped = false;
  if (cap !== null && wage > cap) {
    base = cap;
    if (postMonths > 12) postMonths = 12;
    capped = true;
    notes.push(`月工资高于当地上年度职工月平均工资的 3 倍，2008 年以后的年限按 3 倍（${fmt(cap)} 元）计，最多 12 年（《劳动合同法》第四十七条）。2008 年以前的年限不封顶。`);
  }
  const multiplier = type === "2N" ? 2 : 1;
  const main = type === "0" ? 0 : round((preMonths * wage + postMonths * base) * multiplier, 2);
  const noticePay = type === "N+1" ? nonNegative(num(f["last-wage"] ?? f.wage, "last-wage"), "last-wage") : 0;
  const total = round(main + noticePay, 2);
  const result = {
    type,
    start: ymdOf(start),
    end: ymdOf(end),
    tenure: describeTenure(start, end),
    wage,
    base,
    capped,
    pre2008Months: preMonths,
    post2008Months: postMonths,
    totalMonths: round(preMonths + postMonths, 2),
    multiplier,
    main,
    noticePay,
    total,
  };
  const lines = [`本单位工作时间：${ymdOf(start)} 至 ${ymdOf(end)}，${result.tenure}`];
  if (hasPre) lines.push(`2008 年以前（${ymdOf(pre.start)} 至 ${ymdOf(pre.end)}）：折合 ${preMonths} 个月`);
  lines.push(`2008 年${hasPre ? "以后" : "起"}（${ymdOf(post.start)} 至 ${ymdOf(post.end)}）：折合 ${postMonths} 个月`);
  lines.push(
    capped
      ? `计发基数：2008 年以后 ${fmt(base)} 元／月（已按 3 倍封顶）${preMonths ? `；2008 年以前 ${fmt(wage)} 元／月` : ""}`
      : `计发基数：${fmt(base)} 元／月`
  );
  lines.push(`补偿月数：${result.totalMonths} × ${multiplier}`);
  if (type === "0") lines.push("这种离职情形没有经济补偿。");
  else {
    lines.push(`${type === "2N" ? "赔偿金" : "经济补偿"}：${fmt(main)} 元`);
    if (type === "N+1") lines.push(`代通知金（额外支付一个月工资）：${fmt(noticePay)} 元`);
    if (type === "N+1") lines.push(`合计：${fmt(total)} 元`);
  }
  if (hasPre) notes.push("2008 年以前的年限按当时的有关规定计算，这里按同样的“每满一年一个月”估算；协商解除、不能胜任解除等情形当时最长不超过 12 个月，以当地口径为准（《劳动合同法》第九十七条）。");
  const typeNotes = {
    N: "N：协商一致由单位提出解除、劳动者因单位欠薪或未缴社保等解除、无过失性辞退（已提前 30 日书面通知）、经济性裁员、合同期满单位不续签或降低条件续签。",
    "N+1": "N+1：无过失性辞退的三种情形，单位没有提前 30 日书面通知，额外支付一个月工资；代通知金按劳动者上一个月的工资标准确定（《劳动合同法实施条例》第二十条）。",
    "2N": "2N：单位违法解除或终止劳动合同，按经济补偿标准的二倍支付赔偿金（《劳动合同法》第八十七条）；赔偿金的年限自用工之日起计算。",
    0: "0：劳动者主动辞职、试用期内提前 3 日通知辞职、因严重违纪等被辞退、单位维持或提高条件续签而劳动者不同意、非全日制用工终止。",
  };
  notes.unshift("每满一年算一个月工资；六个月以上不满一年算一年；不满六个月算半个月（《劳动合同法》第四十七条）。月工资是离职前 12 个月的平均应得工资。", typeNotes[type]);
  return { title: type === "2N" ? "违法解除赔偿金" : type === "0" ? "经济补偿" : "经济补偿", result, lines, notes };
}

function calcCost(f) {
  const wage = nonNegative(num(f.wage, "wage"), "wage");
  const heads = intOr(f.headcount, 1, "headcount") || 1;
  const months = intOr(f.months, 12, "months") || 12;
  const fund = numOr(f.fund, 5, "fund");
  const er = {
    pension: numOr(f.pension, 16, "pension"),
    medical: numOr(f.medical, 8, "medical"),
    unemployment: numOr(f.unemployment, 0.5, "unemployment"),
    injury: numOr(f.injury, 0.4, "injury"),
    fund,
  };
  const ee = {
    pension: numOr(f["pension-ee"], 8, "pension-ee"),
    medical: numOr(f["medical-ee"], 2, "medical-ee"),
    unemployment: numOr(f["unemployment-ee"], 0.5, "unemployment-ee"),
    fund,
  };
  const commercial = numOr(f.commercial, 0, "commercial") / 12;
  const pct = (r) => Object.values(r).reduce((s, x) => s + x, 0);
  const erMonthly = round((wage * pct(er)) / 100 + commercial, 2);
  const eeMonthly = round((wage * pct(ee)) / 100, 2);
  const result = {
    wage,
    headcount: heads,
    months,
    employerRates: er,
    employeeRates: ee,
    employerTotalRate: pct(er),
    employeeTotalRate: pct(ee),
    commercialPerMonth: round(commercial, 2),
    employerPerHeadMonth: round(wage + erMonthly, 2),
    employerSocialPerHeadMonth: erMonthly,
    employeePerHeadMonth: eeMonthly,
    employerTotal: round((wage + erMonthly) * heads * months, 2),
  };
  const rate = (r) => Object.entries(r)
    .filter(([, v]) => v)
    .map(([k, v]) => `${RATES[k]} ${v}%`)
    .join("、");
  const lines = [
    `应发工资：${fmt(wage)} 元／人／月`,
    `单位缴：${rate(er)}${commercial ? `，商业保险 ${fmt(commercial)} 元／月` : ""}；合计 ${fmt(erMonthly)} 元／人／月`,
    `个人扣：${rate(ee)}；合计 ${fmt(eeMonthly)} 元／人／月`,
    `单位实际成本：${fmt(result.employerPerHeadMonth)} 元／人／月（工资的 ${fmt((result.employerPerHeadMonth / wage) * 100 - 100, 1)}% 另加）`,
    `${heads} 人 ${months} 个月合计：${fmt(result.employerTotal)} 元`,
  ];
  const notes = [
    "没传费率时用的是常见值，只供估算：单位养老 16%、医疗 8%、失业 0.5%、工伤 0.4%、公积金 5%；个人养老 8%、医疗 2%、失业 0.5%、公积金同单位比例。各地各行业的费率不同，工伤费率按行业浮动，务必按当地现行费率重新传入。",
    "生育保险已并入职工基本医疗保险，不单列。",
    "商业意外险是给员工的福利，不能代替工伤保险；单位没缴工伤保险，出了工伤要自己按工伤保险待遇项目和标准支付（《工伤保险条例》第六十二条）。",
  ];
  return { title: "用工成本", result, lines, notes };
}
const RATES = { pension: "养老", medical: "医疗", unemployment: "失业", injury: "工伤", fund: "公积金" };

function calcBands(f) {
  const levels = intOr(f.levels, 0, "levels");
  if (!levels) usage("缺少参数：--levels 等级数。");
  const base = nonNegative(num(f.base, "base"), "base");
  const step = nonNegative(numOr(f.step, 15, "step"), "step");
  const width = nonNegative(numOr(f.width, 40, "width"), "width");
  const start = intOr(f.start, 1, "start");
  const rows = Array.from({ length: levels }, (_, i) => {
    const mid = base * (1 + step / 100) ** i;
    const half = (mid * width) / 200;
    return { level: start + i, min: round(mid - half, 0), mid: round(mid, 0), max: round(mid + half, 0) };
  });
  const lines = ["等级 | 下限 | 中位 | 上限", ...rows.map((r) => `${r.level} | ${fmt(r.min, 0)} | ${fmt(r.mid, 0)} | ${fmt(r.max, 0)}`)];
  const notes = [
    `算法：最低等级中位 ${fmt(base, 0)} 元，每升一级中位工资增加 ${step}%；每一级的带宽为中位工资的 ${width}%，上下各一半。`,
    "这是几何级差的宽带薪酬骨架，实际定薪还要用当地工资价位、最低工资和招人留人的情况校准：任何一级的工资都不能低于当地最低工资标准。",
  ];
  return { title: "等级薪酬带宽", result: { levels, base, step, width, start, rows }, lines, notes };
}

// ---------- 输出 ----------

const COMMANDS = { convert: calcConvert, overtime: calcOvertime, payslip: calcPayslip, leave: calcLeave, severance: calcSeverance, cost: calcCost, bands: calcBands };

function printResult({ title, result, lines, notes }) {
  console.log(`${title}（元）`);
  for (const l of lines) console.log(`  ${l}`);
  if (notes && notes.length) {
    console.log("依据与提醒：");
    for (const n of notes) console.log(`  · ${n}`);
  }
}

function main(argv) {
  const [cmd, ...rest] = argv;
  if (!cmd || cmd === "--help" || cmd === "-h" || cmd === "help") {
    console.log(HELP);
    return cmd ? 0 : 1;
  }
  const run = COMMANDS[cmd];
  if (!run) {
    console.log(`不认识的命令「${cmd}」。\n\n${HELP}`);
    return 1;
  }
  const flags = parseArgs(rest);
  const known = new Set([
    "json", "round", "wage", "min-wage", "weekday", "rest", "holiday", "scheme", "items", "ot-base", "social", "fund", "extra", "other", "months",
    "service-years", "since", "unspent", "joined", "left", "used", "as-of", "start", "end", "type", "cap", "last-wage", "headcount", "pension",
    "medical", "unemployment", "injury", "pension-ee", "medical-ee", "unemployment-ee", "commercial", "levels", "base", "step", "width", "start",
  ]);
  for (const k of Object.keys(flags)) if (!known.has(k)) usage(`不认识的选项 --${k}。`);
  const calc = run(flags);
  if (flags.json === true) {
    console.log(JSON.stringify({ command: cmd, ...calc.result, notes: calc.notes }, null, 2));
  } else {
    printResult(calc);
  }
  return 0;
}

const isMain = process.argv[1] && resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase();
if (isMain) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (e) {
    console.error(e instanceof Usage ? `参数错误：${e.message}\n\n运行 node pay-calc.mjs --help 查看用法。` : e.stack || String(e));
    process.exitCode = 1;
  }
}

export { annualLeaveDays, monthsOfService, splitYears, withholding, taxOn, overtimeAmount, calcConvert, calcOvertime, calcPayslip, calcLeave, calcSeverance, calcCost, calcBands };
