#!/usr/bin/env node
// 冒烟测试：用命令行跑五个脚本，对照手算过的结果和官方算例。
// 零依赖，需要 Node.js 18 及以上。
//
//   node test/smoke.mjs
//
// 测试样本在系统临时目录的一个固定文件夹里现写现删，不碰工作区。
// 分期年化利率的标准答案来自中国人民银行公告〔2021〕第3号的附件算例，
// 并用一个独立的割线法求解器再核一遍脚本的二分法。
// 最后一段检查文档：references 里的示例文件能跑通，文档里的 JSON 代码块能解析，文档里的命令能执行。

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");
const skill = join(root, "skills", "shopping-decision-analyst");
const scripts = join(skill, "scripts");
const examples = join(skill, "references", "examples");
// 每个进程一个文件夹：变异检查之类会同时跑几份，不会互相覆盖样本
const work = join(tmpdir(), `shopping-decision-analyst-smoke-${process.pid}`);
process.on("exit", () => {
  for (let i = 0; i < 5; i++) {
    try {
      rmSync(work, { recursive: true, force: true });
      break;
    } catch {
      // 文件还被占着就再试一次
    }
  }
});
mkdirSync(work, { recursive: true });

let passed = 0;
const failures = [];
function test(name, fn) {
  try {
    fn();
    passed++;
    console.log(`ok    ${name}`);
  } catch (error) {
    failures.push(`${name}：${error.message}`);
    console.log(`FAIL  ${name}\n      ${String(error.message).split("\n").join("\n      ")}`);
  }
}

let counter = 0;
function write(name, data) {
  const file = join(work, `${String(++counter).padStart(2, "0")}-${name}`);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, typeof data === "string" ? data : JSON.stringify(data));
  return file;
}
function run(script, args = [], input) {
  const r = spawnSync(process.execPath, [join(scripts, script), ...args], { encoding: "utf8", input, cwd: work });
  return { code: r.status, out: r.stdout, err: r.stderr };
}
function jsonRun(script, data, extraArgs = []) {
  const r = run(script, ["--json", write("in.json", data), ...extraArgs]);
  if (r.code !== 0) throw new Error(`退出码应是 0，实际 ${r.code}\n${r.err}${r.out}`);
  try {
    return JSON.parse(r.out);
  } catch (error) {
    throw new Error(`--json 的输出不是 JSON：${error.message}\n${r.out.slice(0, 300)}`);
  }
}
function codeIs(r, code) {
  if (r.code !== code) throw new Error(`退出码应是 ${code}，实际 ${r.code}\n${r.err}${r.out}`);
}
function includes(text, needle) {
  if (!text.includes(needle)) throw new Error(`输出里找不到「${needle}」\n${text.slice(0, 600)}`);
}
function excludes(text, needle) {
  if (text.includes(needle)) throw new Error(`输出里不该出现「${needle}」`);
}
function near(actual, expected, tolerance, label) {
  if (actual === null || actual === undefined || !Number.isFinite(actual)) throw new Error(`${label}：应是约 ${expected}，实际 ${actual}`);
  if (Math.abs(actual - expected) > tolerance) throw new Error(`${label}：应是约 ${expected}（容差 ${tolerance}），实际 ${actual}`);
}
function equal(actual, expected, label) {
  if (actual !== expected) throw new Error(`${label}：应是 ${JSON.stringify(expected)}，实际 ${JSON.stringify(actual)}`);
}
function notesOf(result) {
  return result.notes.join("\n");
}

// 独立的月内部收益率求解器（割线法），用来核对脚本里的二分法。
function irrRef(proceeds, payment, periods) {
  const f = (r) => {
    let s = 0;
    for (let k = 1; k <= periods; k++) s += payment / (1 + r) ** k;
    return s - proceeds;
  };
  let r0 = 0.005;
  let r1 = 0.02;
  for (let i = 0; i < 400; i++) {
    const f0 = f(r0);
    const f1 = f(r1);
    if (Math.abs(f1) < 1e-10 * proceeds || f1 === f0) break;
    const r2 = r1 - (f1 * (r1 - r0)) / (f1 - f0);
    r0 = r1;
    r1 = r2;
  }
  return r1;
}
function localToday() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
function localDaysAgo(days) {
  const d = new Date();
  d.setDate(d.getDate() - days);
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

// ---------- 到手价 ----------

test("到手价：示例文件逐项折算，补贴封顶，实付现金和净支出", () => {
  const r = run("true-price.mjs", ["--json", join(examples, "true-price.json")]);
  codeIs(r, 0);
  const j = JSON.parse(r.out);
  equal(j.offers[0].afterCoupons, 5099, "优惠后小计");
  equal(j.offers[0].subsidy.amount, 500, "补贴金额（15% 是 764.85，封顶 500）");
  equal(j.offers[0].subsidy.capped, true, "是否触顶");
  equal(j.offers[0].cashPaid, 4599, "实付现金");
  equal(j.offers[0].netCost, 4599, "净支出");
  equal(j.offers[1].rebate.amount, 120, "购物券 200 按 60% 计");
  equal(j.offers[1].netCost, 4679, "返现后净支出");
  equal(j.lowest, 4599, "全场最低");
  equal(j.ranked.join(","), "甲机,乙机", "候选排序");
  equal(j.candidates[0].spread, 80, "同一候选两个渠道的差价");
});

test("到手价：售价超过补贴的单价上限时拿不到补贴", () => {
  const j = jsonRun("true-price.mjs", {
    offers: [
      { id: "b", candidate: "乙", listPrice: 6299, price: 6199, subsidy: { name: "购新补贴", rate: 0.15, cap: 500, maxPrice: 6000, source: "示例" } },
    ],
  });
  equal(j.offers[0].subsidy.eligible, false, "是否有资格");
  equal(j.offers[0].subsidy.amount, 0, "补贴金额");
  equal(j.offers[0].cashPaid, 6199, "实付现金");
  includes(notesOf(j), "超过了可补的单价上限");
});

test("到手价：券没到门槛时不能用，并算出凑单的净收益", () => {
  const j = jsonRun("true-price.mjs", {
    offers: [{ id: "x", candidate: "甲", listPrice: 5999, price: 4699, coupons: [{ name: "平台券", value: 400, minSpend: 5000 }] }],
  });
  equal(j.offers[0].coupons[0].applied, false, "券是否可用");
  equal(j.offers[0].coupons[0].gap, 301, "离门槛的差");
  equal(j.offers[0].coupons[0].netBenefitIfReached, 99, "凑到门槛的净收益");
  equal(j.offers[0].cashPaid, 4699, "实付现金");
  const t = run("true-price.mjs", [write("in.json", { offers: [{ id: "x", candidate: "甲", listPrice: 5999, price: 4699, coupons: [{ name: "平台券", value: 400, minSpend: 5000 }] }] })]);
  includes(t.out, "差 301 元");
  includes(t.out, "净省 99 元");
});

test("到手价：售价正好等于补贴的单价上限时还能补", () => {
  const offer = (price) => ({ id: "x", candidate: "甲", listPrice: price, subsidy: { rate: 0.15, cap: 500, maxPrice: 6000, source: "示例" } });
  const at = jsonRun("true-price.mjs", { offers: [offer(6000)] });
  equal(at.offers[0].subsidy.eligible, true, "正好 6000 元有资格");
  equal(at.offers[0].subsidy.amount, 500, "按 15% 是 900，封顶 500");
  equal(at.offers[0].netCost, 5500, "净支出");
  const over = jsonRun("true-price.mjs", { offers: [offer(6000.01)] });
  equal(over.offers[0].subsidy.eligible, false, "多一分钱就没资格");
  equal(over.offers[0].subsidy.amount, 0, "补贴是 0");
  const justUnderCap = jsonRun("true-price.mjs", { offers: [offer(3000)] });
  equal(justUnderCap.offers[0].subsidy.amount, 450, "没到封顶线时按比例给");
  equal(justUnderCap.offers[0].subsidy.capped, false, "不算触顶");
});

test("到手价：券的门槛按直降后的售价判断，到了门槛就减", () => {
  const j = jsonRun("true-price.mjs", {
    offers: [{ id: "x", candidate: "甲", listPrice: 5999, price: 5000, coupons: [{ name: "平台券", value: 400, minSpend: 5000 }] }],
  });
  equal(j.offers[0].coupons[0].applied, true, "券是否可用");
  equal(j.offers[0].afterCoupons, 4600, "优惠后小计");
});

test("到手价：以旧换新和旧机自己卖，哪条路划算", () => {
  const offer = (marketResale) => ({ id: "x", candidate: "甲", listPrice: 5000, tradeIn: { quote: 900, extraSubsidy: 300, marketResale } });
  const tie = jsonRun("true-price.mjs", { offers: [offer(1200)] });
  equal(tie.offers[0].betterPath, "tie", "两条路一样");
  equal(tie.offers[0].netCost, 3800, "净支出");
  equal(tie.offers[0].tradeInAdvantage, 0, "换新的额外收益");
  const trade = jsonRun("true-price.mjs", { offers: [offer(1000)] });
  equal(trade.offers[0].betterPath, "tradeIn", "换新更划算");
  equal(trade.offers[0].netCost, 3800, "净支出");
  equal(trade.offers[0].tradeInAdvantage, 200, "换新的额外收益");
  const sell = jsonRun("true-price.mjs", { offers: [offer(1500)] });
  equal(sell.offers[0].betterPath, "sellSeparately", "自己卖更划算");
  equal(sell.offers[0].netCost, 3500, "净支出按自己卖算");
  equal(sell.offers[0].tradeInAdvantage, -300, "换新的额外收益");
  equal(sell.offers[0].cashPaid, 3800, "实付现金仍是换新这一单的钱");
  const noResale = jsonRun("true-price.mjs", { offers: [offer(undefined)] });
  equal(noResale.offers[0].netCost, 3800, "没写旧机卖价时按换新算");
  includes(notesOf(noResale), "没写 marketResale");
});

test("到手价：费用、会员费摊销、税都进实付", () => {
  const j = jsonRun("true-price.mjs", {
    offers: [
      {
        id: "x",
        candidate: "甲",
        listPrice: 1000,
        fees: [{ name: "安装费", value: 150 }],
        membership: { name: "会员", annualFee: 99, share: 0.2 },
        tax: { name: "跨境综合税", rate: 0.091, base: 1000, source: "示例" },
      },
    ],
  });
  equal(j.offers[0].feeTotal, 150, "费用");
  equal(j.offers[0].membership.amount, 19.8, "会员费摊销 99 × 20%");
  equal(j.offers[0].tax.amount, 91, "税 1000 × 9.1%");
  near(j.offers[0].cashPaid, 1260.8, 1e-6, "实付现金 1000 + 150 + 19.8 + 91");
});

test("到手价：返现里的积分和购物券必须写兑现比例", () => {
  const r = run("true-price.mjs", ["--json", write("in.json", { offers: [{ id: "x", candidate: "甲", listPrice: 100, rebate: { type: "points", value: 5000 } }] })]);
  codeIs(r, 1);
  includes(r.err, "realization");
});

test("到手价：成交价高于标价时提醒", () => {
  const j = jsonRun("true-price.mjs", { offers: [{ id: "x", candidate: "甲", listPrice: 1000, price: 1200 }] });
  equal(j.offers[0].sellingPrice, 1200, "成交价");
  includes(notesOf(j), "高于标价");
});

test("到手价：每期手续费制的真实年化（独立求解器核对）", () => {
  const j = jsonRun("true-price.mjs", {
    offers: [{ id: "x", candidate: "甲", listPrice: 4599, installment: { periods: 12, feeRate: 0.006 } }],
  });
  const inst = j.offers[0].installment;
  equal(inst.kind, "flatFee", "分期类型");
  near(inst.monthlyPayment, 410.844, 1e-6, "每期还款 4599/12 + 4599 × 0.6%");
  near(inst.repayTotal, 4930.128, 1e-6, "共还");
  near(inst.financeCost, 331.128, 1e-6, "资金成本");
  near(inst.irrMonthly, irrRef(4599, 410.844, 12), 1e-9, "月内部收益率");
  near(inst.aprNominal, irrRef(4599, 410.844, 12) * 12, 1e-6, "单利年化");
  near(inst.aprEffective, (1 + irrRef(4599, 410.844, 12)) ** 12 - 1, 1e-6, "复利年化");
  if (!(inst.aprNominal > 0.11 && inst.aprNominal < 0.15)) throw new Error(`每期 0.6% 的真实年化应在 11% 到 15% 之间，实际 ${inst.aprNominal}`);
  if (inst.aprNominal <= 0.072) throw new Error("真实年化应当明显高于名义上的 0.6% × 12 = 7.2%");
  const t = run("true-price.mjs", [write("in.json", { offers: [{ id: "x", candidate: "甲", listPrice: 4599, installment: { periods: 12, feeRate: 0.006 } }] })]);
  includes(t.out, "真实年化");
  includes(t.out, "不是 7.2%");
});

test("到手价：央行公告〔2021〕第3号算例——含期初服务费，单利约 12.80%，内部收益率约 13.58%", () => {
  const payment = 100000 / 12 + 500;
  const j = jsonRun("true-price.mjs", {
    offers: [{ id: "pbc", candidate: "甲", listPrice: 1000, installment: { periods: 12, principal: 100000, monthlyPayment: payment, upfrontFees: 1000 } }],
  });
  const inst = j.offers[0].installment;
  equal(inst.kind, "given", "分期类型");
  near(inst.netProceeds, 99000, 1e-6, "实际到手的钱");
  near(inst.irrMonthly, irrRef(99000, payment, 12), 1e-9, "月内部收益率");
  near(inst.aprNominal * 100, 12.8, 0.005, "单利年化 %");
  near(inst.aprEffective * 100, 13.58, 0.005, "内部收益率年化 %");
  near(inst.financeCost, payment * 12 - 99000, 1e-6, "资金成本含服务费");
  includes(notesOf(j), "upfrontFees 只用于算年化利率");
});

test("到手价：央行公告算例——20 年等额本息，单利约 5%，内部收益率约 5.12%", () => {
  const given = jsonRun("true-price.mjs", {
    offers: [{ id: "pbc", candidate: "甲", listPrice: 1000, installment: { periods: 240, principal: 1000000, monthlyPayment: 6599.6 } }],
  }).offers[0].installment;
  near(given.aprNominal * 100, 5.0, 0.01, "按页面月供算的单利年化 %");
  near(given.aprEffective * 100, 5.12, 0.01, "按页面月供算的内部收益率年化 %");
  const rate = jsonRun("true-price.mjs", {
    offers: [{ id: "pbc", candidate: "甲", listPrice: 1000, installment: { periods: 240, principal: 1000000, annualRate: 0.05 } }],
  }).offers[0].installment;
  near(rate.monthlyPayment, 6599.6, 0.06, "按年利率 5% 算出的月供");
  near(rate.irrMonthly, 0.05 / 12, 1e-9, "月内部收益率");
});

test("到手价：免息分期的折现价值", () => {
  const j = jsonRun("true-price.mjs", {
    discountRateAnnual: 0.02,
    offers: [{ id: "x", candidate: "甲", listPrice: 1200, installment: { periods: 12 } }],
  });
  const inst = j.offers[0].installment;
  equal(inst.kind, "interestFree", "分期类型");
  equal(inst.aprNominal, 0, "免息的年化是 0");
  equal(inst.financeCost, 0, "资金成本是 0");
  const i = 1.02 ** (1 / 12) - 1;
  let pv = 0;
  for (let k = 1; k <= 12; k++) pv += 100 / (1 + i) ** k;
  near(inst.pvAdjust, pv - 1200, 1e-5, "折现后的差额（负数是省下的）");
  if (!(inst.pvAdjust < 0)) throw new Error("免息分期折现后应当是省钱的");
  near(j.offers[0].netCostPv, 1200 + (pv - 1200), 1e-5, "折现后净支出");
});

test("到手价：比例写成百分数直接报错", () => {
  const r = run("true-price.mjs", ["--json", write("in.json", { offers: [{ id: "x", candidate: "甲", listPrice: 5000, subsidy: { rate: 15 } }] })]);
  codeIs(r, 1);
  includes(r.err, "请写小数");
  excludes(r.out, "750");
});

test("到手价：认不出的字段给出最接近的字段名", () => {
  const j = jsonRun("true-price.mjs", { offers: [{ id: "x", candidate: "甲", listPrice: 1000, coupns: [] }] });
  includes(notesOf(j), "coupns");
  includes(notesOf(j), "是想写「coupons」吗");
});

test("到手价：文字输出里减项带负号、加项带正号", () => {
  const t = run("true-price.mjs", [join(examples, "true-price.json")]);
  codeIs(t, 0);
  includes(t.out, "直降：-500");
  includes(t.out, "平台券：-400");
  includes(t.out, "封顶 500）：-500");
  includes(t.out, "旧机抵扣（旧手机）：-900");
  includes(t.out, "碎保服务：+199");
  includes(t.out, "返现（平台购物券，购物券，按 60% 计）：-120");
  includes(t.out, "| 5,999 | 5,099 | 500 |");
});

test("到手价：报价 id 重复时报错", () => {
  const r = run("true-price.mjs", [write("in.json", { offers: [{ id: "x", candidate: "甲", listPrice: 1 }, { id: "x", candidate: "乙", listPrice: 2 }] })]);
  codeIs(r, 1);
  includes(r.err, "重复");
});

test("到手价：补贴和换新补贴没写来源时提醒", () => {
  const j = jsonRun("true-price.mjs", {
    offers: [
      { id: "x", candidate: "甲", listPrice: 5000, subsidy: { rate: 0.15 }, tradeIn: { quote: 500, extraSubsidy: 200 } },
    ],
  });
  includes(notesOf(j), "补贴「补贴」没有写 source");
  includes(notesOf(j), "换新补贴 200 元没有写 source");
});

test("到手价：分期的三种写法只能写一种", () => {
  const r = run("true-price.mjs", [write("in.json", { offers: [{ id: "x", candidate: "甲", listPrice: 5000, installment: { periods: 12, feeRate: 0.006, annualRate: 0.05 } }] })]);
  codeIs(r, 1);
  includes(r.err, "只写一种");
});

test("到手价：--out 另存结果，--json 放在文件后面也行，标准输入也能读", () => {
  const input = write("in.json", { offers: [{ id: "x", candidate: "甲", listPrice: 1000 }] });
  const out = join(work, "out", "true-price.json");
  const a = run("true-price.mjs", [input, "--out", out]);
  codeIs(a, 0);
  if (!existsSync(out)) throw new Error("--out 没有写出文件");
  equal(JSON.parse(readFileSync(out, "utf8")).offers[0].cashPaid, 1000, "另存结果里的实付");
  excludes(a.out, "已写入");
  includes(a.err, "已写入");
  const b = run("true-price.mjs", [input, "--json"]);
  codeIs(b, 0);
  equal(JSON.parse(b.out).lowestOffer.id, "x", "放在后面的 --json");
  const c = run("true-price.mjs", ["--json", "-"], readFileSync(input, "utf8"));
  codeIs(c, 0);
  equal(JSON.parse(c.out).lowest, 1000, "从标准输入读");
  const d = run("true-price.mjs", []);
  codeIs(d, 1);
  const e = run("true-price.mjs", ["--help"]);
  codeIs(e, 0);
  includes(e.out, "用法");
});

// ---------- 持有成本 ----------

test("持有成本：一级能效贵 700 元、每年省 78 元运行费，8.97 年回本", () => {
  const j = jsonRun("own-cost.mjs", JSON.parse(readFileSync(join(examples, "own-cost.json"), "utf8")));
  const [a, b] = j.items;
  equal(a.energyTotal, 1760, "甲每年 320 度 × 0.55 × 10 年");
  equal(a.recurring[0].times, 4, "滤芯每 2 年一次、10 年 5 次减去随机的第一次");
  equal(a.recurringTotal, 320, "耗材合计");
  equal(a.residualValue, 675, "残值 4500 × 15%");
  equal(a.total, 5905, "持有期总成本");
  equal(a.annualized, 590.5, "年均");
  equal(b.total, 6090, "乙的持有期总成本");
  equal(b.annualized, 609, "乙的年均");
  equal(j.ranked.join(","), "fridge-a,fridge-b", "年均从低到高");
  equal(a.payback.years, 8.97, "回本年数 700 ÷ 78");
  equal(a.payback.withinHorizon, true, "在持有期内回本");
  equal(b.payback, null, "乙买价最低，不做回本测算");
  equal(b.extraPerYear, 18.5, "乙每年多花");
});

test("持有成本：电器的功率 × 每天用时 × 天数", () => {
  const j = jsonRun("own-cost.mjs", { years: 1, items: [{ id: "a", purchase: 0, energy: { watts: 1200, hoursPerDay: 1.5, pricePerKwh: 0.55 } }] });
  near(j.items[0].energy.perYear, 657, 1e-6, "每年 657 度");
  near(j.items[0].energy.costPerYear, 361.35, 1e-6, "每年电费");
});

test("持有成本：电车按百公里电耗、油车按百公里油耗", () => {
  const j = jsonRun("own-cost.mjs", {
    years: 1,
    items: [
      { id: "ev", purchase: 0, energy: { distancePerYear: 15000, kwhPer100km: 14, pricePerKwh: 0.6 } },
      { id: "ice", purchase: 0, energy: { distancePerYear: 15000, litersPer100km: 7.2, pricePerLiter: 7.8 } },
    ],
  });
  equal(j.items[0].energy.costPerYear, 1260, "电车每年电费");
  equal(j.items[1].energy.costPerYear, 8424, "油车每年油费");
  equal(j.items[1].energy.kwhPerYear, null, "油车没有电量");
});

test("持有成本：周期性支出的次数", () => {
  const j = jsonRun("own-cost.mjs", {
    years: 8,
    items: [
      {
        id: "a",
        purchase: 100,
        recurring: [
          { name: "每两年", price: 10, everyYears: 2 },
          { name: "每两年含第一次", price: 10, everyYears: 2, skipFirst: true },
          { name: "只到第三年", price: 10, everyYears: 1, lastYear: 3 },
          { name: "显式不跳过", price: 10, skipFirst: false },
        ],
      },
    ],
  });
  equal(j.items[0].recurring.map((r) => r.times).join(","), "4,3,3,8", "各项次数");
  equal(j.items[0].recurringTotal, 180, "合计");
});

test("持有成本：三种残值写法", () => {
  const j = jsonRun("own-cost.mjs", {
    years: 5,
    items: [
      { id: "rate", purchase: 4500, residual: { rate: 0.15 } },
      { id: "loss", purchase: 4500, residual: { annualLossRate: 0.2 } },
      { id: "value", purchase: 4500, residual: { value: 123 } },
      { id: "none", purchase: 4500 },
    ],
  });
  equal(j.items[0].residualValue, 675, "买价的 15%");
  near(j.items[1].residualValue, 4500 * 0.8 ** 5, 1e-6, "每年贬值两成，五年后");
  equal(j.items[2].residualValue, 123, "直接给期末残值");
  equal(j.items[3].residualValue, 0, "没写残值按 0");
});

test("持有成本：寿命短于持有期要再买几次，残值按剩余寿命折算", () => {
  const j = jsonRun("own-cost.mjs", { years: 8, items: [{ id: "a", purchase: 300, life: 3, residual: { rate: 0.1 } }] });
  equal(j.items[0].units, 3, "一共买 3 台");
  equal(j.items[0].replacements, 2, "再买 2 次");
  equal(j.items[0].ageAtEnd, 2, "期末那台用了 2 年");
  near(j.items[0].residualValue, 20, 1e-6, "300 × 10% × 2/3");
  equal(j.items[0].total, 880, "持有期总成本");
  includes(notesOf(j), "再买 2 次");
});

test("持有成本：单位成本和不是整年的持有期", () => {
  const j = jsonRun("own-cost.mjs", {
    years: 1.5,
    usagePerYear: 15000,
    usageUnit: "公里",
    items: [{ id: "a", purchase: 600, energy: { kwhPerYear: 200, pricePerKwh: 0.5 } }],
  });
  equal(j.items[0].energyTotal, 150, "一年半的电费");
  near(j.items[0].costPerUse, 750 / 22500, 1e-6, "每公里成本");
  equal(j.items[0].usage.unit, "公里", "单位");
  const t = run("own-cost.mjs", [write("in.json", { years: 2, usagePerYear: 100, usageUnit: "次", items: [{ id: "a", purchase: 500 }] })]);
  includes(t.out, "每次成本：2.5");
});

test("持有成本：折现后摊成等额年金", () => {
  const j = jsonRun("own-cost.mjs", {
    years: 2,
    discountRateAnnual: 0.05,
    items: [{ id: "a", purchase: 1000, energy: { kwhPerYear: 200, pricePerKwh: 0.5 } }],
  });
  const pv = 1000 + 100 / 1.05 + 100 / 1.05 ** 2;
  const annuity = (1 - 1.05 ** -2) / 0.05;
  near(j.items[0].pvTotal, pv, 1e-5, "折现后总成本");
  near(j.items[0].pvAnnualized, pv / annuity, 1e-5, "折现后年均");
  equal(j.items[0].total, 1200, "不折现的总成本");
});

test("持有成本：持有期太短回不了本时算出差多少", () => {
  const base = JSON.parse(readFileSync(join(examples, "own-cost.json"), "utf8"));
  base.years = 5;
  const j = jsonRun("own-cost.mjs", base);
  const p = j.items[0].payback;
  equal(p.savedPerYear, 94, "每年省 286 − 176 − 16");
  near(p.years, 700 / 94, 0.006, "回本年数");
  equal(p.withinHorizon, false, "五年内回不了本");
  equal(p.shortfall, 230, "期内还差 700 − 94 × 5");
  const t = run("own-cost.mjs", [write("in.json", base)]);
  includes(t.out, "回不了本");
});

test("持有成本：买价和运行费都不占优的候选被指出全面压制", () => {
  const j = jsonRun("own-cost.mjs", {
    years: 5,
    items: [
      { id: "a", name: "甲", purchase: 5000, energy: { kwhPerYear: 200, pricePerKwh: 0.5 } },
      { id: "b", name: "乙", purchase: 4000, energy: { kwhPerYear: 100, pricePerKwh: 0.5 } },
    ],
  });
  equal(j.items[0].dominatedBy.join(","), "b", "甲被谁压制");
  equal(j.items[1].dominatedBy.length, 0, "乙没有被压制");
  includes(notesOf(j), "全面压制");
});

test("持有成本：输入有误时报错", () => {
  codeIs(run("own-cost.mjs", [write("in.json", { years: 1, items: [{ id: "a", purchase: 1, energy: { watts: 100, hoursPerDay: 1, pricePerKwh: 0.5, kwhPerYear: 100 } }] })]), 1);
  codeIs(run("own-cost.mjs", [write("in.json", { years: 1, items: [{ id: "a", purchase: 1, residual: { rate: 0.1, value: 5 } }] })]), 1);
  const r = run("own-cost.mjs", [write("in.json", { years: 1, items: [{ id: "a", purchase: 1, recurring: [{ price: 1, skipFirst: "yes" }] }] })]);
  codeIs(r, 1);
  includes(r.err, "true 或 false");
  const p = run("own-cost.mjs", [write("in.json", { years: 1, discountRateAnnual: 5, items: [{ id: "a", purchase: 1 }] })]);
  codeIs(p, 1);
  includes(p.err, "请写小数");
  codeIs(run("own-cost.mjs", []), 1);
});

// ---------- 价格史 ----------

function history(dates) {
  return dates.map(([date, price]) => ({ date, price }));
}

test("价格史：分位、位置、比多少记录便宜", () => {
  const j = jsonRun("price-history.mjs", JSON.parse(readFileSync(join(examples, "price-history.json"), "utf8")));
  equal(j.window.n, 10, "窗口内价格点数（含当前）");
  equal(j.window.min, 4699, "最低");
  equal(j.window.p25, 4999, "P25");
  equal(j.window.median, 4999, "中位");
  equal(j.window.p75, 5374, "P75（4999 + 500 × 0.75）");
  equal(j.window.max, 5499, "最高");
  equal(j.level, "低位", "位置");
  equal(j.cheaperShare, 0.9, "比 90% 的记录便宜");
  equal(j.costlierShare, 0, "没有记录更便宜");
  equal(j.series.length, 10, "历史记录条数");
});

test("价格史：先涨后降能识别出来，促销价确实比促前基准低", () => {
  const j = jsonRun("price-history.mjs", JSON.parse(readFileSync(join(examples, "price-history.json"), "utf8")));
  const p = j.promo;
  equal(p.baseline.n, 7, "促前基准的价格点数");
  equal(p.baseline.median, 4999, "促前基准价");
  equal(p.pre.max, 5499, "促前 30 天内最高价");
  equal(p.raisedBeforePromo, true, "是否先涨后降");
  near(p.preMaxVsBaseline, 5499 / 4999 - 1, 1e-6, "促前涨幅");
  near(p.currentVsBaseline, 4699 / 4999 - 1, 1e-6, "当前价比促前基准");
  equal(p.realDiscount, true, "是真便宜");
});

test("价格史：涨了价但促销价不比平时便宜", () => {
  const j = jsonRun("price-history.mjs", {
    current: { price: 4699, date: "2026-11-11" },
    promo: { start: "2026-11-01" },
    history: history([
      ["2026-08-10", 4699],
      ["2026-08-20", 4699],
      ["2026-09-10", 4699],
      ["2026-09-20", 4699],
      ["2026-10-01", 4699],
      ["2026-10-02", 4699],
      ["2026-10-20", 4999],
      ["2026-10-25", 4999],
      ["2026-10-30", 4999],
    ]),
  });
  equal(j.promo.raisedBeforePromo, true, "先涨了价");
  equal(j.promo.realDiscount, false, "不算真便宜");
  const t = run("price-history.mjs", [write("in.json", { current: { price: 4699, date: "2026-11-11" }, promo: { start: "2026-11-01" }, history: history([["2026-08-10", 4699], ["2026-09-10", 4699], ["2026-09-20", 4699], ["2026-10-20", 4999]]) })]);
  includes(t.out, "算不上比平时便宜");
});

test("价格史：促前没有涨价", () => {
  const j = jsonRun("price-history.mjs", {
    current: { price: 4499, date: "2026-11-11" },
    promo: { start: "2026-11-01" },
    history: history([
      ["2026-08-10", 4999],
      ["2026-08-20", 4999],
      ["2026-09-10", 4999],
      ["2026-10-02", 4999],
      ["2026-10-20", 4999],
      ["2026-10-30", 4999],
    ]),
  });
  equal(j.promo.raisedBeforePromo, false, "没有先涨");
  const t = run("price-history.mjs", [write("in.json", { current: { price: 4499, date: "2026-11-11" }, promo: { start: "2026-11-01" }, history: history([["2026-08-10", 4999], ["2026-08-20", 4999], ["2026-09-10", 4999], ["2026-09-20", 4999], ["2026-10-02", 4999], ["2026-10-20", 4999]]) })]);
  includes(t.out, "没有迹象");
});

test("价格史：被比较价（划线价）的核对", () => {
  const input = JSON.parse(readFileSync(join(examples, "price-history.json"), "utf8"));
  const j = jsonRun("price-history.mjs", input);
  near(j.claimed.claimedDiscount, 1 - 4699 / 5999, 1e-6, "页面上的折扣");
  near(j.claimed.realDiscount, 1 - 4699 / 4999, 1e-6, "相对促前基准的实际折扣");
  equal(j.claimed.aboveWindowMax, true, "比窗口内最高价还高");
  equal(j.claimed.aboveBaseline30, false, "没有高出促前基准三成");
  equal(j.claimed.lowestBefore7Days, 5499, "促销前七天的最低成交价");
  equal(j.claimed.aboveLowest7Days, true, "被比较价高于前七天最低成交价");
  equal(j.claimed.compareDate, "2026-11-01", "对比的是促销开始日");
  const t = run("price-history.mjs", [write("in.json", input)]);
  includes(t.out, "第十六条");
  includes(t.out, "实际只便宜 6%");
});

test("价格史：没有促销时按当前日期之前的七天核对被比较价", () => {
  const j = jsonRun("price-history.mjs", {
    current: { price: 4899, date: "2026-12-13" },
    claimed: { listPrice: 5499 },
    history: history([
      ["2026-12-10", 4999],
      ["2026-12-12", 4999],
      ["2026-12-14", 3000],
    ]),
  });
  equal(j.claimed.compareDate, "2026-12-13", "对比的是当前日期");
  equal(j.claimed.lowestBefore7Days, 4999, "前七天的最低成交价");
  equal(j.claimed.aboveLowest7Days, true, "被比较价高于它");
  equal(j.series.length, 2, "晚于当前日期的记录不算");
  includes(notesOf(j), "晚于当前日期");
});

test("价格史：数据不足时如实说，不编结论", () => {
  const none = jsonRun("price-history.mjs", { current: { price: 4899, date: "2026-12-13" } });
  equal(none.level, "数据不足", "位置");
  equal(none.window.n, 1, "只有当前一个点");
  equal(none.window.median, 4899, "中位");
  includes(notesOf(none), "没有可用的历史价格记录");
  const few = jsonRun("price-history.mjs", {
    current: { price: 4899, date: "2026-12-13" },
    history: history([
      ["2026-12-01", 4999],
      ["2026-12-05", 4999],
      ["2026-12-08", 4999],
    ]),
  });
  equal(few.level, "数据不足", "少于五个点不下结论");
  includes(notesOf(few), "不下「高低位」的结论");
});

test("价格史：重复日期、乱序、窗口", () => {
  const j = jsonRun("price-history.mjs", {
    current: { price: 4699, date: "2026-12-13" },
    windowDays: 30,
    history: history([
      ["2026-12-10", 4999],
      ["2026-12-01", 5099],
      ["2026-12-05", 5199],
      ["2026-12-05", 5299],
      ["2026-09-01", 3999],
      ["2026-12-08", 4999],
      ["2026-12-12", 4999],
    ]),
  });
  const onFifth = j.series.find((p) => p.date === "2026-12-05");
  equal(onFifth.price, 5299, "同一天按最后一条算");
  equal(j.series[j.series.length - 1].date, "2026-12-12", "已按日期排序");
  includes(notesOf(j), "1 个日期出现多次");
  equal(j.window.n, 6, "窗口内的点数：30 天内的 5 条加当前，9 月的不算");
  equal(j.window.min, 4699, "窗口最低");
  equal(j.full.min, 3999, "全部历史的最低");
});

test("价格史：被比较价只和前七天的最低成交价比，第七天当天算在内", () => {
  const history7 = history([
    ["2026-12-05", 3999],
    ["2026-12-06", 4999],
    ["2026-12-07", 5299],
    ["2026-12-10", 5299],
    ["2026-12-12", 5299],
  ]);
  const run7 = (listPrice) =>
    jsonRun("price-history.mjs", { current: { price: 4899, date: "2026-12-13" }, claimed: { listPrice }, history: history7 });
  const same = run7(4999);
  equal(same.claimed.lowestBefore7Days, 4999, "12-06 是第七天，当天算在内；12-05 的 3999 不算");
  equal(same.claimed.aboveLowest7Days, false, "被比较价等于最低成交价，不算高于");
  equal(run7(5000).claimed.aboveLowest7Days, true, "高一块钱也算高于");
  equal(run7(5299).claimed.aboveLowest7Days, true, "只看近七天，不看近三十天的 3999");
});

test("价格史：低位和高位的临界值", () => {
  const run2 = (price) =>
    jsonRun("price-history.mjs", {
      current: { price, date: "2026-12-13" },
      history: history([
        ["2026-12-01", 4999],
        ["2026-12-03", 5000],
        ["2026-12-05", 5001],
        ["2026-12-07", 5002],
      ]),
    });
  equal(run2(5000).level, "低位", "正好等于 P25");
  equal(run2(5001).level, "高位", "正好等于 P75");
  equal(run2(5000.5).level, "中位", "两者之间");
});

test("价格史：等一等能省多少（纯算术）", () => {
  const j = jsonRun("price-history.mjs", { current: { price: 4899, date: "2026-12-13" }, expectedDiscount: 0.08 });
  near(j.expected.price, 4899 * 0.92, 1e-9, "预计到手价");
  near(j.expected.saving, 4899 * 0.08, 1e-9, "能省多少");
  const r = run("price-history.mjs", [write("in.json", { current: { price: 4899 }, expectedDiscount: 8 })]);
  codeIs(r, 1);
  includes(r.err, "请写小数");
});

test("价格史：当前价高于中位时是高位，日期不写按今天", () => {
  const j = jsonRun("price-history.mjs", {
    history: history([
      [localDaysAgo(80), 3999],
      [localDaysAgo(60), 3999],
      [localDaysAgo(45), 3999],
      [localDaysAgo(30), 4099],
      [localDaysAgo(15), 3999],
    ]),
    current: { price: 4299 },
  });
  equal(j.current.date, localToday(), "日期默认今天");
  includes(notesOf(j), "按今天处理");
  equal(j.level, "高位", "位置");
  equal(j.cheaperShare, 0, "没有记录更贵");
  const badDate = write("in.json", { current: { price: 1000, date: "2026-02-30" } });
  codeIs(run("price-history.mjs", [badDate]), 1);
  const badWindow = write("in.json", { current: { price: 1000 }, promo: { start: "2026-11-01" }, prePromoDays: 30, baselineDays: 20 });
  codeIs(run("price-history.mjs", [badWindow]), 1);
  codeIs(run("price-history.mjs", []), 1);
});

// ---------- 决策矩阵 ----------

function decideInput() {
  return JSON.parse(readFileSync(join(examples, "decide.json"), "utf8"));
}

test("决策矩阵：成本分按价格曲线折算，加权总分和差距", () => {
  const j = jsonRun("decide.mjs", decideInput());
  const by = Object.fromEntries(j.candidates.map((c) => [c.id, c]));
  near(by.a.scores.cost, 10 - (4599 - 3000) / 600, 1e-6, "甲机的成本分");
  near(by.a.total, 0.35 * 8.5 + 0.3 * (10 - 1599 / 600) + 0.15 * 9 + 0.2 * 8, 1e-6, "甲机总分");
  near(by.b.total, 7.726, 1e-6, "乙机总分");
  near(by.d.total, 7.2505, 1e-6, "丁机总分");
  equal(j.winner.id, "a", "第一名");
  equal(j.ranked.join(","), "a,b,d", "排名");
  near(j.margin, by.a.total - by.b.total, 1e-9, "分差");
  equal(j.marginLabel, "比较接近", "差距的说法");
  near(by.a.winRate + by.b.winRate + by.d.winRate, 1, 1e-5, "胜率之和是 1");
  equal(j.robustness, "稳健", "稳健度");
  equal(by.a.overBudget, undefined, "甲机没超预算");
});

test("决策矩阵：硬约束一票否决，没确认的先排名但标出来", () => {
  const j = jsonRun("decide.mjs", decideInput());
  equal(j.excluded.length, 1, "被否决的个数");
  equal(j.excluded[0].id, "c", "被否决的是谁");
  includes(j.excluded[0].reasons[0], "内存 12GB 及以上：这个价位只有 8GB 版本", "否决理由");
  equal(j.candidates.find((c) => c.id === "c").rank, null, "被否决的不参与排名");
  equal(j.pending.length, 1, "待确认的个数");
  equal(j.pending[0].id, "d", "待确认的是谁");
  const t = run("decide.mjs", [join(examples, "decide.json")]);
  includes(t.out, "被硬约束否决");
  includes(t.out, "有硬约束还没确认");
});

test("决策矩阵：同样的输入结果可复现", () => {
  const a = run("decide.mjs", ["--json", join(examples, "decide.json")]).out;
  const b = run("decide.mjs", ["--json", join(examples, "decide.json")]).out;
  if (a !== b) throw new Error("两次运行的输出不一致");
});

test("决策矩阵：反超价——对手要便宜多少，第一名还能贵多少", () => {
  const j = jsonRun("decide.mjs", decideInput());
  const b = j.indifference.rows.find((r) => r.id === "b");
  equal(b.priceNeeded, 4249, "乙机要降到 4,249 元以下");
  equal(b.drop, 799, "比现在再低 799 元");
  near(b.dropPct, 799 / 5048, 1e-4, "降幅");
  const d = j.indifference.rows.find((r) => r.id === "d");
  equal(d.priceNeeded, null, "丁机降到 0 元也反超不了");
  includes(d.note, "降到 0 元也反超不了");
  equal(j.indifference.winner.rise, 799, "甲机还能贵 799 元");
  equal(j.indifference.winner.priceNeeded, 5398, "甲机的临界价");
  const t = run("decide.mjs", [join(examples, "decide.json")]);
  includes(t.out, "净支出要降到 4,249 元以下才能反超");
});

test("决策矩阵：单个权重拉到多大会翻盘", () => {
  const j = jsonRun("decide.mjs", decideInput());
  const fit = j.swings.find((s) => s.key === "fit");
  equal(fit.stable, false, "需求契合会翻盘");
  near(fit.winnerRange[0], 0, 1e-9, "甲机领先区间的下限");
  near(fit.winnerRange[1], 0.64, 0.01, "甲机领先区间的上限");
  equal(fit.currentShare, 0.35, "当前占比");
  const flipsToB = fit.segments.find((s) => s.id === "b");
  near(flipsToB.from, 0.64, 0.01, "乙机开始领先的占比");
  const channel = j.swings.find((s) => s.key === "channel");
  equal(channel.stable, true, "渠道与售后不敏感");
  const cost = j.swings.find((s) => s.key === "cost");
  equal(cost.stable, false, "价格会翻盘");
  const t = run("decide.mjs", [join(examples, "decide.json")]);
  includes(t.out, "渠道与售后：占比从 0 到 75% 都是 甲机");
});

test("决策矩阵：档位边际——每多花一档买到多少分", () => {
  const j = jsonRun("decide.mjs", decideInput());
  equal(j.tiers.map((t) => t.id).join(","), "d,a,b", "按价格从低到高");
  equal(j.tiers[1].dPrice, 300, "甲机比丁机多花");
  near(j.tiers[1].yuanPerPoint, 300 / (8.1255 - 7.2505), 0.01, "每多 1 分花多少");
  equal(j.tiers[2].downgraded, true, "乙机更贵分数反而降");
  includes(notesOf(j), "总分反而低");
  const t = run("decide.mjs", [join(examples, "decide.json")]);
  includes(t.out, "基准档");
});

test("决策矩阵：没有价格曲线时用手写的成本分，超预算会标出", () => {
  const input = {
    budget: 4000,
    weights: { fit: 35, cost: 30, channel: 15, risk: 20 },
    candidates: [
      { id: "a", name: "甲", netCost: 4599, scores: { fit: 9, cost: 6, channel: 9, risk: 8 } },
      { id: "b", name: "乙", netCost: 3000, scores: { fit: 5, cost: 9, channel: 5, risk: 5 } },
    ],
  };
  const j = jsonRun("decide.mjs", input);
  near(j.candidates[0].total, 7.9, 1e-9, "甲的总分 3.15 + 1.8 + 1.35 + 1.6");
  near(j.candidates[1].total, 6.2, 1e-9, "乙的总分 1.75 + 2.7 + 0.75 + 1");
  equal(j.winner.id, "a", "第一名");
  equal(j.candidates[0].overBudget, 599, "超预算");
  equal(j.indifference, null, "没有曲线不算反超价");
  const t = run("decide.mjs", [write("in.json", input)]);
  includes(t.out, "超预算 599");
});

test("决策矩阵：只有一个候选通过硬约束", () => {
  const input = {
    weights: { fit: 1 },
    candidates: [
      { id: "a", name: "甲", netCost: 100, scores: { fit: 8 } },
      { id: "b", name: "乙", netCost: 90, scores: { fit: 9 }, constraints: [{ name: "尺寸", status: "fail" }] },
    ],
  };
  const j = jsonRun("decide.mjs", input);
  equal(j.margin, null, "没有分差");
  equal(j.robustness, "没有对手", "没有对手");
  equal(j.candidates[0].winRate, null, "不做扰动模拟");
  const t = run("decide.mjs", [write("in.json", input)]);
  includes(t.out, "只有一个通过硬约束的候选");
});

test("决策矩阵：分差和稳健度的临界值", () => {
  const run2 = (a, b) => {
    const j = jsonRun("decide.mjs", {
      weights: { fit: 1 },
      sensitivity: { runs: 2000, seed: 3 },
      candidates: [
        { id: "a", netCost: 100, scores: { fit: a } },
        { id: "b", netCost: 100, scores: { fit: b } },
      ],
    });
    return [j.margin, j.marginLabel, j.robustness];
  };
  const [margin1, label1, robust1] = run2(6, 5);
  equal(margin1, 1, "分差正好 1");
  equal(label1, "差距明显", "分差 1 的说法");
  equal(robust1, "稳健", "分数差 1 分是稳健的");
  const [, label2] = run2(6.3, 6);
  equal(label2, "比较接近", "分差正好 0.3");
  const [, label3] = run2(6.29, 6);
  equal(label3, "几乎并列", "分差 0.29");
});

test("决策矩阵：输入有误时报错", () => {
  const base = { weights: { fit: 1, cost: 1 }, candidates: [{ id: "a", netCost: 1, scores: { fit: 1, cost: 1 } }] };
  const bad = (mutate) => {
    const input = JSON.parse(JSON.stringify(base));
    mutate(input);
    return run("decide.mjs", ["--json", write("in.json", input)]);
  };
  codeIs(bad((x) => (x.candidates[0].scores.fit = 11)), 1);
  codeIs(bad((x) => (x.weights.fit = -1)), 1);
  codeIs(bad((x) => delete x.candidates[0].scores.cost), 1);
  codeIs(bad((x) => (x.candidates[0].constraints = [{ name: "尺寸", status: "maybe" }])), 1);
  codeIs(bad((x) => (x.costCurve = [{ price: 3000, score: 5 }, { price: 6000, score: 9 }])), 1);
  codeIs(bad((x) => (x.sensitivity = { weightNoise: 30 })), 1);
  codeIs(bad((x) => (x.candidates[0].id = undefined)), 1);
  const all = bad((x) => {
    x.candidates[0].constraints = [{ name: "尺寸", status: "fail" }];
  });
  codeIs(all, 1);
  includes(all.err, "都被硬约束否决");
  codeIs(run("decide.mjs", []), 1);
});

test("决策矩阵：两个候选几乎并列时胜率接近", () => {
  const j = jsonRun("decide.mjs", {
    weights: { fit: 1 },
    sensitivity: { runs: 4000, seed: 7 },
    candidates: [
      { id: "a", netCost: 100, scores: { fit: 6 } },
      { id: "b", netCost: 101, scores: { fit: 6 } },
    ],
  });
  equal(j.marginLabel, "几乎并列", "差距的说法");
  equal(j.robustness, "不稳健", "稳健度");
  near(j.candidates[0].winRate, 0.5, 0.05, "胜率接近一半");
});

// ---------- 决策卡片 ----------

function minimalCard() {
  return {
    title: "测试卡片",
    verdict: { pick: "甲", amount: 100 },
    candidates: [{ id: "a", name: "甲", status: "推荐", price: 100 }],
  };
}

test("决策卡片：默认输出到决策数据旁边，两次生成内容一样", () => {
  const input = write("phone-decision.json", minimalCard());
  const r = run("build-decision-card.mjs", [input]);
  codeIs(r, 0);
  // 决策数据以 -decision 结尾时，卡片和它同名，只差扩展名
  const out = join(work, `${basename(input, ".json")}.html`);
  if (!existsSync(out)) throw new Error(`没有生成 ${out}`);
  const html = readFileSync(out, "utf8");
  includes(html, '<meta charset="utf-8">');
  includes(html, "测试卡片");
  if (!html.trimEnd().endsWith("</html>")) throw new Error("文件没有以 </html> 结尾");
  run("build-decision-card.mjs", [input]);
  equal(readFileSync(out, "utf8"), html, "两次生成的内容");
  const other = write("card-demo.json", minimalCard());
  codeIs(run("build-decision-card.mjs", [other]), 0);
  if (!existsSync(join(work, `${basename(other, ".json")}-card.html`))) throw new Error("名字不以 -decision 结尾时应该生成 card-demo-card.html");
});

test("决策卡片：文字全部转义，不会被当成网页代码", () => {
  const input = minimalCard();
  input.title = '<script>alert(1)</script>';
  input.candidates[0].pros = ["<img src=x onerror=alert(2)>"];
  const r = run("build-decision-card.mjs", [write("in.json", input), "--out", join(work, "escape.html")]);
  codeIs(r, 0);
  const html = readFileSync(join(work, "escape.html"), "utf8");
  excludes(html, "<script>alert(1)");
  includes(html, "&lt;script&gt;alert(1)&lt;/script&gt;");
  excludes(html, "<img src=x");
  includes(html, "&lt;img src=x onerror=alert(2)&gt;");
  equal((html.match(/<script>/gu) || []).length, 1, "只有卡片自己的那一段脚本");
});

test("决策卡片：不是 http 的链接只显示文字", () => {
  const input = minimalCard();
  input.sources = [{ label: "坏链接", url: "javascript:alert(1)" }];
  const r = run("build-decision-card.mjs", [write("in.json", input), "--out", join(work, "link.html")]);
  codeIs(r, 0);
  const html = readFileSync(join(work, "link.html"), "utf8");
  excludes(html, 'href="javascript:');
  includes(r.out, "不是 http 或 https 链接");
});

test("决策卡片：清单可以勾选，不同清单的保存键不同", () => {
  const input = minimalCard();
  input.checklist = ["核对型号", "核对补贴资格"];
  const a = join(work, "k1.html");
  const b = join(work, "k2.html");
  codeIs(run("build-decision-card.mjs", [write("in.json", input), "--out", a]), 0);
  input.checklist.push("再买");
  codeIs(run("build-decision-card.mjs", [write("in.json", input), "--out", b]), 0);
  const ha = readFileSync(a, "utf8");
  const hb = readFileSync(b, "utf8");
  equal((ha.match(/data-i="/gu) || []).length, 2, "两个勾选框");
  equal((hb.match(/data-i="/gu) || []).length, 3, "三个勾选框");
  includes(ha, "已勾 <b id=\"tick-count\">0</b> / 2");
  const key = /var KEY=("[^"]+")/u.exec(ha)?.[1];
  const keyB = /var KEY=("[^"]+")/u.exec(hb)?.[1];
  if (!key || !keyB) throw new Error("没有找到清单的保存键");
  if (key === keyB) throw new Error("清单变了保存键也该变");
});

test("决策卡片：到手价表缺来源、没写改选理由时会提醒", () => {
  const input = minimalCard();
  input.priceTable = [{ candidate: "甲", channel: "自营", paid: 100, net: 100 }];
  const r = run("build-decision-card.mjs", [write("in.json", input), "--out", join(work, "n.html")]);
  codeIs(r, 0);
  includes(r.out, "需要回头检查");
  includes(r.out, "priceTable 的第 1 行没有 source：到手价必须能回溯到来源");
  includes(r.out, "有到手价表但没有 sources");
  includes(r.out, "verdict 没写 why");
  // 有来源列表、但某一行没写来源：只提醒这一行，不提醒「没有 sources」
  const withSources = minimalCard();
  withSources.verdict.why = ["理由"];
  withSources.sources = [{ label: "商品页", url: "https://example.com/a" }];
  withSources.priceTable = [
    { candidate: "甲", channel: "自营", paid: 100, net: 100, source: "https://example.com/a" },
    { candidate: "甲", channel: "旗舰店", paid: 101, net: 101 },
  ];
  const s = run("build-decision-card.mjs", [write("in.json", withSources), "--out", join(work, "n2.html")]);
  codeIs(s, 0);
  includes(s.out, "priceTable 的第 2 行没有 source");
  excludes(s.out, "第 1 行没有 source");
  excludes(s.out, "有到手价表但没有 sources");
  excludes(s.out, "verdict 没写 why");
  const ok = run("build-decision-card.mjs", [join(examples, "decision.json"), "--out", join(work, "deep", "dir", "card.html")]);
  codeIs(ok, 0);
  excludes(ok.out, "需要回头检查");
  if (!existsSync(join(work, "deep", "dir", "card.html"))) throw new Error("没有自动创建输出目录");
});

test("决策卡片：状态标签、权重条、持有成本表、链接", () => {
  const r = run("build-decision-card.mjs", [join(examples, "decision.json"), "--out", join(work, "full.html")]);
  codeIs(r, 0);
  const html = readFileSync(join(work, "full.html"), "utf8");
  includes(html, '<article class="card cand pick">');
  includes(html, '<span class="tag">备选</span>');
  includes(html, '<span class="tag">否决</span>');
  includes(html, '<span class="tag">待确认</span>');
  includes(html, "怎么比：各维度的权重");
  includes(html, "持有 3 年一共花多少");
  includes(html, 'href="https://example.com/item/001" target="_blank" rel="noopener noreferrer"');
  includes(html, "照着下单（3 个链接）");
  includes(html, '<span class="tag">首选</span>');
  includes(html, '<span class="tag">稳妥</span>');
  includes(html, 'href="https://example.com/item/002"');
  includes(html, 'href="https://example.com/official/001"');
  includes(html, "平台覆盖");
  includes(html, '<span class="cov quoted">已报价</span>');
  includes(html, '<span class="cov missed">未拿到</span>');
  includes(html, '<span class="cov na">不适用</span>');
  includes(html, "1,199.67");
  includes(html, "下单前核对");
  excludes(html, "undefined");
  excludes(html, "NaN");
  // 条的宽度按数值走：胜率 85.2% 的条宽 85.2%，14.2% 的条宽 14.2%；权重条同理
  includes(html, '<span style="width:85.2%"></span></div>');
  includes(html, '<span style="width:14.2%"></span></div>');
  includes(html, '<span style="width:72.5%"></span></div>');
  includes(html, 'title="需求契合 35%"');
  excludes(html, '<span style="width:100%"></span></div>');
  // 打印时表格按纸的宽度排，不再用屏幕上的固定列宽
  includes(html, "@page{size:A4");
  includes(html, "table.fixed col{width:auto !important}");
  includes(html, 'class="card table-card"');
  includes(html, ".table-card{break-inside:auto}");
});

test("决策卡片：buyLinks 必须恰好 3 条 https，缺了会提醒", () => {
  const none = run("build-decision-card.mjs", [write("in.json", minimalCard()), "--out", join(work, "nobuy.html")]);
  codeIs(none, 0);
  includes(none.out, "没写 buyLinks：结论必须给出 3 条可点击的下单链接");
  includes(none.out, "没写 platformCoverage");
  const two = minimalCard();
  two.buyLinks = [
    { role: "首选", channel: "京东", amount: 100, url: "https://example.com/a" },
    { role: "备选", channel: "天猫", amount: 110, url: "https://example.com/b" },
  ];
  const r = run("build-decision-card.mjs", [write("in.json", two), "--out", join(work, "twobuy.html")]);
  codeIs(r, 0);
  includes(r.out, "buyLinks 应恰好 3 条");
  const bad = minimalCard();
  bad.buyLinks = [
    { role: "首选", channel: "京东", amount: 100, url: "https://example.com/a" },
    { role: "备选", channel: "天猫", amount: 110, url: "javascript:alert(1)" },
    { role: "稳妥", channel: "官网", amount: 120, url: "https://example.com/c" },
  ];
  const b = run("build-decision-card.mjs", [write("in.json", bad), "--out", join(work, "badbuy.html")]);
  codeIs(b, 0);
  includes(b.out, "不是 http 或 https 链接");
  const html = readFileSync(join(work, "badbuy.html"), "utf8");
  excludes(html, 'href="javascript:');
  includes(html, "没有可用的 http(s) 链接");
});

test("决策卡片：必采平台有商品页却标 missed、或更低价没进 buyLinks 会提醒", () => {
  const missed = minimalCard();
  missed.buyLinks = [
    { role: "首选", channel: "京东", amount: 16999, url: "https://item.jd.com/1.html" },
    { role: "备选", channel: "天猫", amount: 17499, url: "https://example.com/tmall" },
    { role: "稳妥", channel: "官网", amount: 18999, url: "https://www.apple.com.cn/a" },
  ];
  missed.platformCoverage = [
    { platform: "京东", status: "quoted", net: 16999, url: "https://item.jd.com/1.html" },
    { platform: "天猫", status: "quoted", net: 17499, url: "https://example.com/tmall" },
    { platform: "淘宝", status: "n/a", reason: "与天猫同一页" },
    { platform: "拼多多", status: "missed", reason: "价格被遮挡", url: "https://mobile.yangkeduo.com/goods.html?goods_id=1027499885809" },
    { platform: "品牌官网", status: "quoted", net: 18999, url: "https://www.apple.com.cn/a" },
    { platform: "苏宁", status: "n/a", reason: "无同规格" },
    { platform: "抖音电商", status: "n/a", reason: "无商品页" },
    { platform: "快手电商", status: "n/a", reason: "不常驻" },
    { platform: "唯品会", status: "n/a", reason: "不常驻" },
  ];
  const m = run("build-decision-card.mjs", [write("in.json", missed), "--out", join(work, "pdd-missed.html")]);
  codeIs(m, 0);
  includes(m.out, "拼多多 已经有商品页却标 missed");
  const cheaper = JSON.parse(JSON.stringify(missed));
  cheaper.platformCoverage[3] = { platform: "拼多多", status: "quoted", net: 16499, url: "https://mobile.yangkeduo.com/goods.html?goods_id=1027499885809" };
  const c = run("build-decision-card.mjs", [write("in.json", cheaper), "--out", join(work, "pdd-cheaper.html")]);
  codeIs(c, 0);
  includes(c.out, "「拼多多」净支出比首选便宜超过阈值，却没有进入 buyLinks");
  cheaper.buyLinks[1] = { role: "备选", channel: "拼多多百亿补贴", amount: 16499, url: "https://yangkeduo.com/goods.html?goods_id=1027499885809" };
  cheaper.platformCoverage[3].url = "https://yangkeduo.com/goods.html?goods_id=1027499885809";
  const ok = run("build-decision-card.mjs", [write("in.json", cheaper), "--out", join(work, "pdd-ok.html")]);
  codeIs(ok, 0);
  excludes(ok.out, "已经有商品页却标 missed");
  excludes(ok.out, "却没有进入 buyLinks");
  excludes(ok.out, "手机站域名");
});

test("决策卡片：首选/备选用搜索 URL 但覆盖表已有商品页会提醒", () => {
  const input = minimalCard();
  input.buyLinks = [
    { role: "首选", channel: "京东", amount: 16999, url: "https://search.jd.com/Search?keyword=macbook" },
    { role: "备选", channel: "拼多多", amount: 16499, url: "https://mobile.yangkeduo.com/goods.html?goods_id=1" },
    { role: "稳妥", channel: "官网", amount: 18999, url: "https://www.apple.com.cn/shop/product/x" },
  ];
  input.platformCoverage = [
    { platform: "京东", status: "quoted", net: 16999, url: "https://item.jd.com/100440682248.html" },
    { platform: "天猫", status: "n/a", reason: "同旗舰" },
    { platform: "淘宝", status: "n/a", reason: "同旗舰" },
    { platform: "拼多多", status: "quoted", net: 16499, url: "https://mobile.yangkeduo.com/goods.html?goods_id=1" },
    { platform: "品牌官网", status: "quoted", net: 18999, url: "https://www.apple.com.cn/shop/product/x" },
    { platform: "苏宁", status: "n/a", reason: "无规格" },
    { platform: "抖音电商", status: "n/a", reason: "无页" },
    { platform: "快手电商", status: "n/a", reason: "无页" },
    { platform: "唯品会", status: "n/a", reason: "无页" },
  ];
  const r = run("build-decision-card.mjs", [write("in.json", input), "--out", join(work, "search-link.html")]);
  codeIs(r, 0);
  includes(r.out, "首选 使用了搜索入口 URL");
  includes(r.out, "已有商品页");
});

test("决策卡片：拼多多手机站链接会提醒并改成电脑网页版", () => {
  const input = minimalCard();
  input.buyLinks = [
    { role: "首选", channel: "京东", amount: 16999, url: "https://item.jd.com/100440682248.html" },
    { role: "备选", channel: "拼多多", amount: 16499, url: "https://mobile.yangkeduo.com/goods.html?goods_id=1026303295635" },
    { role: "稳妥", channel: "官网", amount: 18999, url: "https://www.apple.com.cn/shop/buy-mac/macbook-pro" },
  ];
  input.platformCoverage = [
    { platform: "京东", status: "quoted", net: 16999, url: "https://item.jd.com/100440682248.html" },
    { platform: "天猫", status: "n/a", reason: "同旗舰" },
    { platform: "淘宝", status: "n/a", reason: "同旗舰" },
    { platform: "拼多多", status: "quoted", net: 16499, url: "https://m.pinduoduo.com/m_goods-detail?goods_id=1026303295635" },
    { platform: "品牌官网", status: "quoted", net: 18999, url: "https://www.apple.com.cn/shop/buy-mac/macbook-pro" },
    { platform: "苏宁", status: "n/a", reason: "无规格" },
    { platform: "抖音电商", status: "n/a", reason: "无页" },
    { platform: "快手电商", status: "n/a", reason: "无页" },
    { platform: "唯品会", status: "n/a", reason: "无页" },
  ];
  const r = run("build-decision-card.mjs", [write("in.json", input), "--out", join(work, "pdd-pc.html")]);
  codeIs(r, 0);
  includes(r.out, "手机站域名");
  includes(r.out, "yangkeduo.com/goods.html?goods_id=");
  const html = readFileSync(join(work, "pdd-pc.html"), "utf8");
  includes(html, "https://yangkeduo.com/goods.html?goods_id=1026303295635");
  excludes(html, 'href="https://mobile.yangkeduo.com');
  excludes(html, 'href="https://m.pinduoduo.com');
});

test("决策卡片：已下架/无货不能进 buyLinks，搜索页也不能当推荐", () => {
  const dead = minimalCard();
  dead.buyLinks = [
    { role: "首选", channel: "京东", amount: 16999, url: "https://item.jd.com/100440682248.html" },
    {
      role: "备选",
      channel: "拼多多",
      amount: 16499,
      url: "https://yangkeduo.com/goods.html?goods_id=1026303295635",
      note: "goods_id=1026303295635 已下架",
    },
    { role: "稳妥", channel: "官网", amount: 18999, url: "https://www.apple.com.cn/shop/buy-mac/macbook-pro" },
  ];
  dead.platformCoverage = [
    { platform: "京东", status: "quoted", net: 16999, url: "https://item.jd.com/100440682248.html" },
    { platform: "天猫", status: "n/a", reason: "同旗舰" },
    { platform: "淘宝", status: "n/a", reason: "同旗舰" },
    { platform: "拼多多", status: "quoted", net: 16499, reason: "指定商品已下架", url: "https://yangkeduo.com/goods.html?goods_id=1026303295635" },
    { platform: "品牌官网", status: "quoted", net: 18999, url: "https://www.apple.com.cn/shop/buy-mac/macbook-pro" },
    { platform: "苏宁", status: "n/a", reason: "无规格" },
    { platform: "抖音电商", status: "n/a", reason: "无页" },
    { platform: "快手电商", status: "n/a", reason: "无页" },
    { platform: "唯品会", status: "n/a", reason: "无页" },
  ];
  const d = run("build-decision-card.mjs", [write("in.json", dead), "--out", join(work, "pdd-dead.html")]);
  codeIs(d, 0);
  includes(d.out, "标注了下架/售罄/无货，却仍用商品详情链接");
  includes(d.out, "已下架却仍用商品详情 URL 标 quoted");
  const search = JSON.parse(JSON.stringify(dead));
  search.buyLinks[1] = {
    role: "备选",
    channel: "拼多多",
    amount: 16499,
    url: "https://yangkeduo.com/search_result.html?search_key=MacBook%20Pro",
    note: "此前商品已下架，这是搜索入口",
  };
  search.platformCoverage[3] = {
    platform: "拼多多",
    status: "quoted",
    net: 16499,
    reason: "指定商品已下架",
    url: "https://yangkeduo.com/search_result.html?search_key=MacBook%20Pro",
  };
  const s = run("build-decision-card.mjs", [write("in.json", search), "--out", join(work, "pdd-search.html")]);
  codeIs(s, 0);
  includes(s.out, "有货才推荐");
  includes(s.out, "不能用搜索页凑数");
  excludes(s.out, "却没有进入 buyLinks");
  const ok = JSON.parse(JSON.stringify(search));
  ok.buyLinks[0].note = "登录后确认有货；无货改官网";
  ok.buyLinks[1] = {
    role: "备选",
    channel: "苹果教育商店",
    amount: 18199,
    url: "https://www.apple.com.cn/cn-edu/shop/buy-mac/macbook-pro",
    note: "有现货，须学生或教师身份",
  };
  const r = run("build-decision-card.mjs", [write("in.json", ok), "--out", join(work, "pdd-instock.html")]);
  codeIs(r, 0);
  excludes(r.out, "标注了下架/售罄/无货，却仍用商品详情链接");
  excludes(r.out, "已下架却仍用商品详情 URL 标 quoted");
  excludes(r.out, "却没有进入 buyLinks");
  excludes(r.out, "不能用搜索页凑数");
});

test("决策卡片：platformCoverage 缺主流平台、状态不对会提醒", () => {
  const input = minimalCard();
  input.buyLinks = [
    { role: "pick", channel: "京东", amount: 100, url: "https://example.com/a", spec: "甲 12GB" },
    { role: "backup", channel: "天猫", amount: 110, url: "https://example.com/b" },
    { role: "safe", channel: "官网", amount: 120, url: "https://example.com/c" },
  ];
  input.platformCoverage = [
    { platform: "京东", status: "quoted" },
    { platform: "天猫", status: "maybe" },
  ];
  const r = run("build-decision-card.mjs", [write("in.json", input), "--out", join(work, "cover.html")]);
  codeIs(r, 0);
  includes(r.out, "status「maybe」只能是 quoted、missed 或 n/a");
  includes(r.out, "platformCoverage 缺少这些主流平台：淘宝、拼多多、品牌官网、苏宁、抖音电商、快手电商、唯品会");
  includes(r.out, "已报价但没有 net 或 reason");
  const html = readFileSync(join(work, "cover.html"), "utf8");
  includes(html, "照着下单（3 个链接）");
  includes(html, '<span class="tag">首选</span>');
  includes(html, '<span class="tag">备选</span>');
  includes(html, '<span class="tag">稳妥</span>');
});

test("决策卡片：输入有误时报错", () => {
  const r = run("build-decision-card.mjs", ["--json", "-"], JSON.stringify(minimalCard()));
  codeIs(r, 1);
  includes(r.err, "--out");
  const w = minimalCard();
  w.candidates[0].winRate = 85;
  const p = run("build-decision-card.mjs", [write("in.json", w), "--out", join(work, "w.html")]);
  codeIs(p, 1);
  includes(p.err, "请写小数");
  codeIs(run("build-decision-card.mjs", [write("in.json", { title: "x" }), "--out", join(work, "v.html")]), 1);
  codeIs(run("build-decision-card.mjs", []), 1);
  codeIs(run("build-decision-card.mjs", ["--help"]), 0);
});

// ---------- 文档同步 ----------

test("文档：references 里的示例文件都能跑通", () => {
  const pairs = [
    ["true-price.json", "true-price.mjs"],
    ["own-cost.json", "own-cost.mjs"],
    ["price-history.json", "price-history.mjs"],
    ["decide.json", "decide.mjs"],
  ];
  for (const [example, script] of pairs) {
    const r = run(script, [join(examples, example)]);
    if (r.code !== 0) throw new Error(`${script} 跑 ${example} 失败：${r.code}\n${r.err}`);
  }
  const card = run("build-decision-card.mjs", [join(examples, "decision.json"), "--out", join(work, "doc-card.html")]);
  if (card.code !== 0) throw new Error(`卡片生成失败：${card.code}\n${card.err}`);
});

function markdownFiles() {
  const files = [join(skill, "SKILL.md")];
  // references 目录只收 .md，不进 examples
  for (const name of readdirSync(join(skill, "references"))) {
    if (name.endsWith(".md")) files.push(join(skill, "references", name));
  }
  return files;
}

test("文档：文档里的 JSON 代码块都能解析", () => {
  let count = 0;
  for (const file of markdownFiles()) {
    const text = readFileSync(file, "utf8");
    const re = /```json\r?\n([\s\S]*?)```/gu;
    let m;
    while ((m = re.exec(text)) !== null) {
      count++;
      try {
        JSON.parse(m[1]);
      } catch (error) {
        throw new Error(`${file} 里有一个 JSON 代码块解析不了：${error.message}\n${m[1].slice(0, 200)}`);
      }
    }
  }
  if (count === 0) throw new Error("文档里一个 JSON 代码块都没找到，检查器本身可能坏了");
  console.log(`      解析了 ${count} 个 JSON 代码块`);
});

test("文档：文档里写的命令都能执行", () => {
  let count = 0;
  for (const file of markdownFiles()) {
    const lines = readFileSync(file, "utf8").split(/\r?\n/u);
    lines.forEach((line, index) => {
      if (!/node "<[^>]+>\/scripts\/[a-z-]+\.mjs"/u.test(line)) return;
      if (/<[^>]+>/u.test(line.replace(/<技能目录>/gu, ""))) return; // 还有别的占位符就跳过
      count++;
      const cmd = /node ("<技能目录>\/scripts\/[a-z-]+\.mjs"[^\n]*)/u.exec(line)[1].replaceAll("<技能目录>", skill);
      const argv = [...cmd.matchAll(/"([^"]*)"|(\S+)/gu)].map((x) => x[1] ?? x[2]);
      const r = spawnSync(process.execPath, argv, { encoding: "utf8", cwd: work });
      if (r.status !== 0) throw new Error(`${file} 第 ${index + 1} 行的命令失败了：${r.status}\n${r.stderr}`);
    });
  }
  console.log(`      执行了 ${count} 条文档里的命令`);
});

test("文档：scripts-guide.md 里的字段和脚本认的字段对得上", () => {
  const guide = readFileSync(join(skill, "references", "scripts-guide.md"), "utf8");
  // 脚本里各个 *_KEYS 列出的字段
  const known = new Set();
  for (const script of ["true-price.mjs", "own-cost.mjs", "price-history.mjs", "decide.mjs", "build-decision-card.mjs"]) {
    const src = readFileSync(join(scripts, script), "utf8");
    for (const list of src.matchAll(/const [A-Z_]+_KEYS = \[([\s\S]*?)\];/gu)) {
      for (const key of list[1].matchAll(/"([a-zA-Z]+)"/gu)) known.add(key[1]);
    }
  }
  if (known.size < 60) throw new Error(`只从脚本里读到 ${known.size} 个字段，检查器本身可能坏了`);
  // 指南里行内代码中出现过的词
  const documented = new Set();
  for (const span of guide.matchAll(/`([^`\n]+)`/gu)) {
    for (const word of span[1].matchAll(/[a-zA-Z]+/gu)) documented.add(word[0]);
  }
  const missing = [...known].filter((key) => !documented.has(key));
  if (missing.length > 0) throw new Error(`脚本认这些字段，但 scripts-guide.md 里没有写：${missing.join("、")}`);
  console.log(`      脚本共认 ${known.size} 个字段，指南里都写到了`);
});

test("文档：SKILL.md 里提到的参考文件都存在，文档没有占位残片", () => {
  const skillText = readFileSync(join(skill, "SKILL.md"), "utf8");
  const re = /`([a-z-]+\.md)`/gu;
  let m;
  let count = 0;
  while ((m = re.exec(skillText)) !== null) {
    count++;
    if (!existsSync(join(skill, "references", m[1]))) throw new Error(`SKILL.md 提到了 ${m[1]}，但 references 里没有`);
  }
  if (count === 0) throw new Error("SKILL.md 里没有提到任何参考文件，检查器本身可能坏了");
  for (const file of markdownFiles()) {
    const text = readFileSync(file, "utf8");
    for (const marker of ["Hmm,", "Wait,", "Let me ", "```javascript"]) {
      if (text.includes(marker)) throw new Error(`${file} 里有不该出现的文字「${marker}」`);
    }
    if (text.split(/\r?\n/u).some((line) => line.trim() === "```js")) {
      throw new Error(`${file} 里有一段 js 代码块，文档里只放 bash 和 json`);
    }
  }
});

console.log(`\n通过 ${passed} 项，失败 ${failures.length} 项`);
if (failures.length > 0) {
  console.log("\n失败的项：");
  for (const f of failures) console.log(`- ${f}`);
  process.exitCode = 1;
}
