#!/usr/bin/env node
/**
 * 单位利润测算：售价、成本、头程、关税、平台费用、广告、退货 → 每件利润、盈亏平衡点、敏感性表。
 *
 * 用法：node profit-calc.mjs <输入.json> [--xlsx <输出.xlsx>] [--json]
 * 只依赖 Node 自带的模块。输入字段见 ../references/scripts-guide.md，完整示例在 ../references/examples/profit-example.json。
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { Workbook, makeStyles, colName } from "./lib/xlsx.mjs";
import { parseArgs, loadInput, reader, fail, money, pct, fixed, str, listOf, table, today } from "./lib/cli.mjs";

const USAGE = "用法：node profit-calc.mjs <输入.json> [--xlsx <输出.xlsx>] [--json]";
const args = parseArgs(process.argv.slice(2), USAGE);
if (args.help) {
  console.log(`${USAGE}

把售价、成本、头程、关税、平台费用、广告、退货放在一起，算出每件利润、盈亏平衡售价、可承受的最高广告费率和敏感性表。
--xlsx 额外生成一份带公式的 Excel，改「参数」表里的浅黄色单元格会自动重算。`);
  process.exit(0);
}
const input = loadInput(args, USAGE);

const FX_DEFAULT = 7.1; // 只是兜底值；实际结算汇率因收款渠道和日期而异
const VAT_MODES = ["none", "exclusive", "inclusive"];
const DUTY_BASES = ["purchase", "cif", "price"];
const DUTY_BASIS_LABEL = { purchase: "采购价", cif: "采购价＋国内费用＋头程", price: "售价" };
const has = (obj, key) => obj?.[key] !== undefined && obj?.[key] !== null && obj?.[key] !== "";

function merge(base, over) {
  if (over === undefined) return base;
  if (!over || typeof over !== "object" || Array.isArray(over)) return over;
  const out = { ...(base && typeof base === "object" ? base : {}) };
  for (const [key, value] of Object.entries(over)) out[key] = value && typeof value === "object" && !Array.isArray(value) ? merge(out[key], value) : value;
  return out;
}

/** 把输入 JSON 取成一组带单位的数；没给的项用默认值顶上并记进 assumptions */
function readParams(spec) {
  const r = reader();
  const costs = spec.costs || {};
  const fl = spec.firstLeg || {};
  const duty = spec.duty || {};
  const platform = spec.platform || {};
  const vat = spec.vat || {};
  const ads = spec.ads || {};
  const returns = spec.returns || {};
  const payment = spec.payment || {};

  const saleCurrency = str(spec.saleCurrency) || "USD";
  const costCurrency = str(spec.costCurrency) || "CNY";
  const fx = r.get(spec, "fx", { name: "汇率", def: FX_DEFAULT, min: 0.0001, note: `未提供汇率，按 1 ${saleCurrency} = ${FX_DEFAULT} ${costCurrency} 计算，请换成实际结算汇率` });
  const price = r.need(spec, "price", { name: "售价", min: 0.01 });
  const promoDiscount = r.get(spec, "promoDiscount", { name: "促销折扣", def: 0, min: 0, max: 0.95, rate: true });
  const monthlyUnits = r.get(spec, "monthlyUnits", { name: "月销量", def: 300, min: 0 });
  if (!monthlyUnits) r.warn("月销量为 0，固定成本没有分摊到单件");

  const purchase = r.need(costs, "purchase", { name: "采购价", min: 0 });
  const packaging = r.get(costs, "packaging", { name: "包装费", def: 0, min: 0 });
  const domesticShipping = r.get(costs, "domesticShipping", { name: "国内物流", def: 0, min: 0 });

  const weightKg = r.get(fl, "weightKg", { name: "单件重量", def: 0, min: 0 });
  const dims = listOf(fl.dimsCm).map(Number);
  if (dims.length && (dims.length !== 3 || dims.some((n) => !(n > 0)))) r.warn("firstLeg.dimsCm 应为三个正数 [长, 宽, 高]（厘米），体积重没有计入");
  const divisor = r.get(fl, "divisor", { name: "抛比系数", def: 6000, min: 1 });
  const perKg = r.get(fl, "perKg", { name: "头程单价", def: 0, min: 0 });
  const firstLegFixed = r.get(fl, "fixed", { name: "头程固定费用", def: 0, min: 0 });
  if (!perKg && !firstLegFixed) r.warn("未提供头程运费（firstLeg），利润里没有扣头程成本；走平台仓或海外仓的产品必须补上");

  const dutyRate = r.get(duty, "rate", { name: "关税税率", def: 0, min: 0, max: 1, rate: true });
  const dutyBasis = DUTY_BASES.includes(duty.basis) ? duty.basis : "purchase";
  if (!DUTY_BASES.includes(duty.basis)) r.assume("关税完税价格未指定，按采购价计算（duty.basis = purchase）");
  if (!dutyRate) r.warn("关税按 0 计算。目标国对这类产品征收关税时利润会被高估；税率以目标国海关税则为准，见 references/policy-watch.md");

  const referralRate = r.get(platform, "referralRate", { name: "平台佣金率", def: 0, min: 0, max: 1, rate: true });
  if (!referralRate) r.warn("平台佣金按 0 计算；在平台上销售时必须补上佣金率（以平台当期费用页为准）");
  const fulfillmentFee = r.get(platform, "fulfillmentFee", { name: "履约费", def: 0, min: 0 });
  const storagePerUnit = r.get(platform, "storagePerUnit", { name: "仓储费", def: 0, min: 0 });
  const otherPerUnit = r.get(platform, "otherPerUnit", { name: "其他平台费用", def: 0, min: 0 });
  const monthlyFee = r.get(platform, "monthlyFee", { name: "平台月费", def: 0, min: 0 });

  const vatMode = VAT_MODES.includes(vat.mode) ? vat.mode : "none";
  if (!VAT_MODES.includes(vat.mode)) r.assume("VAT 模式未指定，按不含税处理（vat.mode = none）：售价全额计入收入");
  let vatRate = 0;
  if (vatMode === "none") {
    if (has(vat, "rate")) r.warn("给了 VAT 税率，但 vat.mode 是 none 或未指定，税率没有参与计算；售价含税时请把 vat.mode 设为 inclusive");
  } else vatRate = r.get(vat, "rate", { name: "VAT 税率", def: 0, min: 0, max: 1, rate: true });
  const feeOnGross = vat.feeOnGross !== false;
  if (vatMode === "inclusive" && !vatRate) r.warn("VAT 模式是含税价，但税率为 0：含税部分没有被扣除");

  let adRate;
  let acos;
  let adOrderShare;
  const tacos = r.get(ads, "tacos", { name: "广告费率（TACOS）", min: 0, max: 1, rate: true });
  const acosGiven = r.get(ads, "acos", { name: "ACOS", min: 0, max: 1, rate: true });
  if (tacos !== undefined) {
    adRate = tacos;
    if (acosGiven !== undefined) r.warn("同时给了 tacos 和 acos，以 tacos 为准");
  } else if (acosGiven !== undefined) {
    acos = acosGiven;
    adOrderShare = r.get(ads, "adOrderShare", { name: "广告订单占比", def: 0.5, min: 0, max: 1, rate: true, note: "未提供广告订单占比，按 50% 把 ACOS 折算成 TACOS" });
    adRate = acos * adOrderShare;
    r.assume(`广告费率 = ACOS ${pct(acos)} × 广告订单占比 ${pct(adOrderShare)} = TACOS ${pct(adRate)}`);
  } else {
    adRate = r.get(ads, "tacos", { name: "广告费率（TACOS）", def: 0.1, min: 0, max: 1, rate: true, note: "未提供广告费率，按 TACOS 10% 估算" });
  }

  const returnRate = r.get(returns, "rate", { name: "退货率", def: 0.03, min: 0, max: 1, rate: true });
  const lossRatio = r.get(returns, "lossRatio", { name: "退货损失率", def: 0.8, min: 0, max: 1, rate: true });
  const unsellableRatio = r.get(returns, "unsellableRatio", { name: "退货不可售比例", def: 0.3, min: 0, max: 1, rate: true });
  const paymentRate = r.get(payment, "feeRate", { name: "收款手续费率", def: 0.01, min: 0, max: 0.2, rate: true });
  const fixedMonthly = r.get(spec, "fixedMonthly", { name: "月固定成本", def: 0, min: 0 });
  const targetMargin = r.get(spec, "targetMargin", { name: "目标净利润率", def: 0.15, min: 0, max: 0.95, rate: true });

  return {
    r, saleCurrency, costCurrency, fx, price, promoDiscount, monthlyUnits,
    purchase, packaging, domesticShipping, weightKg, dims, divisor, perKg, firstLegFixed,
    dutyRate, dutyBasis, referralRate, fulfillmentFee, storagePerUnit, otherPerUnit, monthlyFee,
    vatMode, vatRate, feeOnGross, adRate, acos, adOrderShare,
    returnRate, lossRatio, unsellableRatio, paymentRate, fixedMonthly, targetMargin,
  };
}

/** 每卖出一件的利润 */
function compute(p) {
  const d = 1 - p.promoDiscount;
  const paid = p.price * d;
  const netFactor = p.vatMode === "inclusive" ? 1 / (1 + p.vatRate) : 1;
  const netRevenue = paid * netFactor;
  const referral = p.referralRate * (p.feeOnGross ? paid : netRevenue);
  const volumetric = p.dims.length === 3 ? (p.dims[0] * p.dims[1] * p.dims[2]) / p.divisor : 0;
  const chargeWeight = Math.max(p.weightKg, volumetric);
  const firstLeg = chargeWeight * p.perKg + p.firstLegFixed;
  const preDuty = p.purchase + p.packaging + p.domesticShipping + firstLeg;
  // 完税价格统一用成本币种表示；按售价计税时，售价要乘汇率换回成本币种
  const dutyBase = p.dutyBasis === "price" ? paid * p.fx : p.dutyBasis === "cif" ? preDuty : p.purchase;
  const duty = p.dutyRate * dutyBase;
  const landedCny = preDuty + duty;
  const landed = landedCny / p.fx;
  const ads = p.adRate * paid;
  const returns = p.returnRate * (p.lossRatio * paid + p.unsellableRatio * landed);
  const payment = p.paymentRate * paid;
  const fixedAlloc = p.monthlyUnits > 0 ? (p.fixedMonthly / p.fx + p.monthlyFee) / p.monthlyUnits : 0;
  const spending = landed + referral + p.fulfillmentFee + p.storagePerUnit + p.otherPerUnit + ads + returns + payment + fixedAlloc;
  const profit = netRevenue - spending;
  return {
    d, paid, netFactor, netRevenue, referral, volumetric, chargeWeight, firstLeg, preDuty, dutyBase, duty, landedCny, landed, ads, returns, payment, fixedAlloc, spending, profit,
    marginNet: netRevenue ? profit / netRevenue : NaN,
    marginPaid: paid ? profit / paid : NaN,
    roi: landed + ads + returns ? profit / (landed + ads + returns) : NaN,
  };
}

/**
 * 盈亏平衡与目标利润对应的售价、可承受的最高广告费率。
 * 把每件成本拆成「不随售价变」的 F 和「与售价成比例」的两部分，利润 = 售价 × (k − 折算系数 × 广告费率) − F。
 */
function thresholds(p, u) {
  const cRef = p.referralRate * (p.feeOnGross ? 1 : u.netFactor);
  const unsell = p.returnRate * p.unsellableRatio;
  const landedProp = p.dutyBasis === "price" ? u.duty / p.fx : 0; // 换算成售价币种，和到岸成本同单位
  const landedFixed = u.landed - landedProp;
  const F = landedFixed * (1 + unsell) + p.fulfillmentFee + p.storagePerUnit + p.otherPerUnit + u.fixedAlloc;
  const k = u.d * (u.netFactor - cRef - (u.paid > 0 ? (landedProp / u.paid) * (1 + unsell) : 0) - p.returnRate * p.lossRatio - p.paymentRate);
  const adPerPrice = u.d * p.adRate;
  const denom = k - adPerPrice;
  const denomTarget = denom - p.targetMargin * u.d * u.netFactor;
  return {
    k, F, landedProp, landedFixed,
    breakEvenPrice: denom > 0 ? F / denom : NaN,
    targetPrice: denomTarget > 0 ? F / denomTarget : NaN,
    maxAdRate: u.paid > 0 ? (u.profit + u.ads) / u.paid : NaN,
    profitAt: (price) => price * (k - adPerPrice) - F,
    // 净利率随售价和广告费率变化，供敏感性表使用
    marginAt: (price, adRate) => {
      const base = price * u.d * u.netFactor;
      return base > 0 ? (price * (k - u.d * adRate) - F) / base : NaN;
    },
  };
}

function main() {
  const p = readParams(input);
  const u = compute(p);
  const t = thresholds(p, u);
  const r = p.r;
  const scale = Math.max(1, Math.abs(u.profit));
  if (Math.abs(t.profitAt(p.price) - u.profit) > scale * 1e-9 || Math.abs(t.marginAt(p.price, p.adRate) - u.marginNet) > 1e-9) {
    fail(["内部校验未通过：盈亏平衡公式与逐项利润不一致，请勿使用本次结果"]);
  }
  // 在当前售价上，两种算法怎么拆成本都对得上；所以要换一个售价再比一次，才能发现「随售价变的成本」被拆错
  const probe = compute({ ...p, price: p.price * 1.1 });
  if (Math.abs(t.profitAt(probe.price) - probe.profit) > Math.max(1, Math.abs(probe.profit)) * 1e-9) {
    fail(["内部校验未通过：用盈亏平衡公式推算另一个售价下的利润，与逐项计算不一致，请勿使用本次结果"]);
  }

  // 方案对比：每条方案在基础参数上覆盖一部分字段再算一遍
  const channels = listOf(input.channels).map((item, i) => {
    const cp = readParams(merge(input, item.overrides || item.params || {}));
    const cu = compute(cp);
    return { name: str(item.name) || `方案 ${i + 1}`, p: cp, u: cu, t: thresholds(cp, cu) };
  });
  for (const c of channels) {
    for (const note of c.p.r.assumptions) if (!r.assumptions.includes(note)) r.assume(`「${c.name}」${note}`);
    for (const note of c.p.r.warnings) if (!r.warnings.includes(note)) r.warn(`「${c.name}」${note}`);
  }

  // 敏感性表：默认售价 ±20%，广告费率 ±6 个百分点
  const sens = input.sensitivity || {};
  const givenPrices = listOf(sens.prices).map(Number).filter((n) => n > 0);
  const priceList = givenPrices.length ? givenPrices : [0.8, 0.9, 1, 1.1, 1.2].map((f) => Number((p.price * f).toFixed(2)));
  const givenRates = listOf(sens.adRates).map(Number).filter((n) => n >= 0);
  const adList = givenRates.length ? givenRates : [p.adRate - 0.06, p.adRate - 0.03, p.adRate, p.adRate + 0.03, p.adRate + 0.06].map((n) => Math.max(0, Number(n.toFixed(4))));
  const matrix = priceList.map((price) => adList.map((adRate) => t.marginAt(price, adRate)));

  const monthly = { units: p.monthlyUnits, revenue: p.monthlyUnits * u.paid, profit: p.monthlyUnits * u.profit };
  const verdict = !Number.isFinite(u.profit) ? "无法判断"
    : u.profit < 0 ? "亏损"
    : u.marginNet < p.targetMargin ? "盈利，但低于目标净利率"
    : "达到目标净利率";
  const result = {
    name: str(input.name), date: today(), verdict,
    currencies: { sale: p.saleCurrency, cost: p.costCurrency, fx: p.fx },
    unit: {
      paid: u.paid, netRevenue: u.netRevenue, purchase: p.purchase / p.fx, packaging: p.packaging / p.fx, domesticShipping: p.domesticShipping / p.fx,
      firstLeg: u.firstLeg / p.fx, duty: u.duty / p.fx, landed: u.landed, referral: u.referral, fulfillment: p.fulfillmentFee, storage: p.storagePerUnit,
      other: p.otherPerUnit, ads: u.ads, returns: u.returns, payment: u.payment, fixedAlloc: u.fixedAlloc, profit: u.profit,
      marginNet: u.marginNet, marginPaid: u.marginPaid, roi: u.roi,
    },
    thresholds: {
      breakEvenPrice: t.breakEvenPrice, targetPrice: t.targetPrice, maxAdRate: t.maxAdRate,
      maxAcos: p.adOrderShare ? t.maxAdRate / p.adOrderShare : undefined,
    },
    monthly,
    channels: channels.map((c) => ({
      name: c.name, paid: c.u.paid, landed: c.u.landed, fees: c.u.referral + c.p.fulfillmentFee + c.p.storagePerUnit + c.p.otherPerUnit,
      ads: c.u.ads, returns: c.u.returns, profit: c.u.profit, marginNet: c.u.marginNet, breakEvenPrice: c.t.breakEvenPrice,
    })),
    sensitivity: { prices: priceList, adRates: adList, margins: matrix },
    assumptions: r.assumptions, warnings: r.warnings,
  };

  if (args.json) console.log(JSON.stringify(result, null, 2));
  else {
    console.log(renderMarkdown(p, u, t, result, priceList, adList, matrix));
    for (const note of r.assumptions) console.log(`假设：${note}`);
  }
  // --json 时标准输出只能有 JSON，所以提示一律走标准错误输出
  for (const note of r.warnings) (args.json ? console.error : console.log)(`注意：${note}`);
  if (args.xlsx) {
    const file = resolve(args.xlsx);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, buildWorkbook(p, u, t, input, channels, priceList, adList, matrix));
    (args.json ? console.error : console.log)(`${args.json ? "已生成" : "Excel 已生成"}：${file}`);
  }
}

function renderMarkdown(p, u, t, result, priceList, adList, matrix) {
  const cur = p.saleCurrency;
  const cny = (v) => `${money(v)} ${p.costCurrency}`;
  const rows = [];
  const line = (label, value, note) => rows.push([label, money(value), pct(value / u.paid), note]);
  line("实收价（售价 − 促销）", u.paid, `售价 ${money(p.price)} ${cur}，促销 ${pct(p.promoDiscount)}`);
  line("净销售额（扣除含税部分）", u.netRevenue, `VAT 模式 ${p.vatMode}${p.vatMode === "inclusive" ? `，税率 ${pct(p.vatRate)}` : ""}`);
  line("采购成本", p.purchase / p.fx, cny(p.purchase));
  line("包装费", p.packaging / p.fx, p.packaging ? cny(p.packaging) : "未计入");
  line("国内物流", p.domesticShipping / p.fx, p.domesticShipping ? cny(p.domesticShipping) : "未计入");
  line(
    "头程运费", u.firstLeg / p.fx,
    p.perKg || p.firstLegFixed
      ? `计费重 ${fixed(u.chargeWeight, 3)} kg（实重 ${fixed(p.weightKg, 3)}，体积重 ${fixed(u.volumetric, 3)}），${money(u.firstLeg)} ${p.costCurrency}`
      : "未计入"
  );
  line("关税", u.duty / p.fx, p.dutyRate ? `税率 ${pct(p.dutyRate)}，完税价按${DUTY_BASIS_LABEL[p.dutyBasis]}` : "未计入");
  rows.push(["**到岸成本小计**", `**${money(u.landed)}**`, `**${pct(u.landed / u.paid)}**`, `**${cny(u.landedCny)}**`]);
  line("平台佣金", u.referral, p.referralRate ? `费率 ${pct(p.referralRate)}，按${p.feeOnGross ? "实收价" : "净销售额"}计` : "未计入");
  line("履约费", p.fulfillmentFee, p.fulfillmentFee ? "" : "未计入");
  line("仓储费", p.storagePerUnit, p.storagePerUnit ? "" : "未计入");
  line("其他平台费用", p.otherPerUnit, p.otherPerUnit ? "" : "未计入");
  line("广告费", u.ads, p.adRate ? `广告费率（TACOS）${pct(p.adRate)}${p.acos !== undefined ? `，由 ACOS ${pct(p.acos)} × 广告订单占比 ${pct(p.adOrderShare)} 折算` : ""}` : "未计入");
  line("退货损失", u.returns, `退货率 ${pct(p.returnRate)} ×（损失率 ${pct(p.lossRatio)} × 实收价 ＋ 不可售比例 ${pct(p.unsellableRatio)} × 到岸成本）`);
  line("收款手续费", u.payment, `费率 ${pct(p.paymentRate)}`);
  line(
    "固定成本分摊", u.fixedAlloc,
    p.fixedMonthly || p.monthlyFee ? `月固定成本 ${money(p.fixedMonthly)} ${p.costCurrency}＋平台月费 ${money(p.monthlyFee)} ${cur}，按月销 ${money(p.monthlyUnits, 0)} 件分摊` : "未计入"
  );
  rows.push(["**净利润**", `**${money(u.profit)}**`, `**${pct(u.profit / u.paid)}**`, `**${result.verdict}**`]);

  const out = [];
  out.push(`## 单位利润测算：${result.name || "未命名产品"}`);
  out.push("");
  out.push(`口径：售价 ${cur}，成本 ${p.costCurrency}，汇率 1 ${cur} = ${p.fx} ${p.costCurrency}；计算日期 ${result.date}。金额都按「每卖出一件」计，占比以实收价为分母。`);
  out.push("");
  out.push(`### 每件利润（${cur}）`);
  out.push("");
  out.push(table(["项目", "金额", "占实收价", "说明"], rows));
  out.push("");
  out.push("### 关键结论");
  out.push("");
  out.push(`- 每件净利润 **${money(u.profit)} ${cur}**，净利率 ${pct(u.marginNet)}（占净销售额）：${result.verdict}。`);
  out.push(`- 投入回报率 ${pct(u.roi)}（净利润 ÷ 到岸成本、广告费、退货损失之和）。`);
  out.push(`- 盈亏平衡售价 ${Number.isFinite(t.breakEvenPrice) ? `**${money(t.breakEvenPrice)} ${cur}**` : "不存在：按现在的费用结构，定价多高都亏损"}。`);
  out.push(`- 目标净利率 ${pct(p.targetMargin)} 对应售价 ${Number.isFinite(t.targetPrice) ? `**${money(t.targetPrice)} ${cur}**` : "不存在：当前成本下达不到，需要先降成本或提高转化"}。`);
  out.push(`- 现在的售价与成本下，可承受的最高广告费率（TACOS）${pct(t.maxAdRate)}${p.adOrderShare ? `，对应 ACOS 上限 ${pct(t.maxAdRate / p.adOrderShare)}` : ""}。`);
  out.push(`- 月销 ${money(p.monthlyUnits, 0)} 件时：月销售额 ${money(result.monthly.revenue)} ${cur}，月净利润 ${money(result.monthly.profit)} ${cur}。`);
  if (result.channels.length) {
    out.push("");
    out.push("### 方案对比");
    out.push("");
    out.push(
      table(
        ["方案", "实收价", "到岸成本", "平台费用", "广告费", "退货损失", "净利润/件", "净利率", "盈亏平衡售价"],
        result.channels.map((c) => [
          c.name, money(c.paid), money(c.landed), money(c.fees), money(c.ads), money(c.returns),
          `**${money(c.profit)}**`, pct(c.marginNet), Number.isFinite(c.breakEvenPrice) ? money(c.breakEvenPrice) : "—",
        ])
      )
    );
    out.push("");
    out.push(`金额单位 ${cur}。各方案在基础参数上只改动了自己给出的字段。`);
  }
  out.push("");
  out.push("### 敏感性：净利率随售价与广告费率变化");
  out.push("");
  out.push(table(["售价 ＼ 广告费率", ...adList.map((a) => pct(a))], priceList.map((price, i) => [`${money(price)} ${cur}`, ...matrix[i].map((m) => pct(m, 0))])));
  out.push("");
  out.push("净利率 = 净利润 ÷ 净销售额，负值表示亏损。价格变了，销量和转化率通常也会变；这张表只回答单位经济上是否成立，不预测销量。");
  return out.join("\n");
}

/** 生成带公式的 Excel：参数、单位利润、敏感性、方案对比、月度预测 */
function buildWorkbook(p, u, t, spec, channels, priceList, adList, matrix) {
  const wb = new Workbook({ title: `单位利润测算：${str(spec.name) || "未命名产品"}`, creator: "海外电商全链路专家" });
  const S = makeStyles(wb);
  const cur = p.saleCurrency;
  const costs = spec.costs || {};
  const fl = spec.firstLeg || {};
  const duty = spec.duty || {};
  const platform = spec.platform || {};
  const vat = spec.vat || {};
  const ads = spec.ads || {};
  const returns = spec.returns || {};
  const payment = spec.payment || {};

  // ---- 参数 ----
  const A = {};
  const paramRows = [];
  let n = 0;
  const put = (cells) => {
    paramRows.push(cells);
    return n++;
  };
  put([{ v: "利润测算参数", s: S.title }]);
  put([{ v: "浅黄色单元格可以修改，「单位利润」「敏感性」「月度预测」会自动重算。「来源」为默认值的，请换成实际数据。", s: S.note }]);
  put([]);
  put(["参数", "值", "单位", "来源", "说明"].map((v) => ({ v, s: S.head })));
  const section = (title) => put([{ v: title, s: S.section }, "", "", "", ""]);
  const param = (key, src, field, label, value, { unit = "", note = "", kind = "num" } = {}) => {
    const style = kind === "pct" ? S.inputPct : kind === "int" ? S.inputInt : kind === "text" ? S.input : S.inputNum;
    const row = put([{ v: label, s: S.text }, { v: value, s: style }, { v: unit, s: S.center }, { v: has(src, field) ? "用户提供" : "默认值", s: S.center }, { v: note, s: S.muted }]);
    A[key] = `'参数'!$B$${row + 1}`;
  };

  section("基本信息");
  param("fx", spec, "fx", "汇率", p.fx, { unit: `${p.costCurrency}/${cur}`, note: "1 售价币种兑换多少成本币种" });
  param("monthlyUnits", spec, "monthlyUnits", "月销量", p.monthlyUnits, { unit: "件/月", kind: "int", note: "用于分摊固定成本和月度预测" });
  section("售价");
  param("price", spec, "price", "售价", p.price, { unit: `${cur}/件`, note: "买家看到的标价" });
  param("promoDiscount", spec, "promoDiscount", "促销折扣", p.promoDiscount, { unit: "%", kind: "pct", note: "Coupon、折扣的合计比例" });
  section("产品成本");
  param("purchase", costs, "purchase", "采购价", p.purchase, { unit: `${p.costCurrency}/件`, note: "填可退税后的净成本" });
  param("packaging", costs, "packaging", "包装费", p.packaging, { unit: `${p.costCurrency}/件` });
  param("domesticShipping", costs, "domesticShipping", "国内物流", p.domesticShipping, { unit: `${p.costCurrency}/件`, note: "工厂到仓库或货代的运费、贴标费" });
  section("头程");
  param("weightKg", fl, "weightKg", "单件实重", p.weightKg, { unit: "kg" });
  param("dimX", fl, "dimsCm", "包装尺寸 长", p.dims[0] ?? 0, { unit: "cm", note: p.dims.length === 3 ? "用于算体积重" : "未提供尺寸，体积重按 0 计" });
  param("dimY", fl, "dimsCm", "包装尺寸 宽", p.dims[1] ?? 0, { unit: "cm" });
  param("dimZ", fl, "dimsCm", "包装尺寸 高", p.dims[2] ?? 0, { unit: "cm" });
  param("divisor", fl, "divisor", "抛比系数", p.divisor, { note: "体积重 = 长×宽×高 ÷ 抛比系数，以货代报价为准" });
  param("perKg", fl, "perKg", "头程单价", p.perKg, { unit: `${p.costCurrency}/kg` });
  param("firstLegFixed", fl, "fixed", "头程固定费用", p.firstLegFixed, { unit: `${p.costCurrency}/件`, note: "报关、操作费等不随重量变的费用" });
  section("关税");
  param("dutyRate", duty, "rate", "关税税率", p.dutyRate, { unit: "%", kind: "pct", note: "以目标国海关税则为准，见 references/policy-watch.md" });
  param("dutyBasis", duty, "basis", "完税价格口径", p.dutyBasis, { kind: "text", note: "purchase 采购价；cif 采购价＋国内费用＋头程；price 售价" });
  section("平台费用");
  param("referralRate", platform, "referralRate", "平台佣金率", p.referralRate, { unit: "%", kind: "pct", note: "以平台当期费用页为准" });
  param("fulfillmentFee", platform, "fulfillmentFee", "履约费", p.fulfillmentFee, { unit: `${cur}/件`, note: "如平台配送费、订单处理费" });
  param("storagePerUnit", platform, "storagePerUnit", "仓储费", p.storagePerUnit, { unit: `${cur}/件`, note: "按每件分摊" });
  param("otherPerUnit", platform, "otherPerUnit", "其他平台费用", p.otherPerUnit, { unit: `${cur}/件` });
  param("monthlyFee", platform, "monthlyFee", "平台月费", p.monthlyFee, { unit: `${cur}/月` });
  section("VAT");
  param("vatMode", vat, "mode", "VAT 模式", p.vatMode, { kind: "text", note: "inclusive 售价含税；exclusive 售价不含税；none 不涉及" });
  param("vatRate", vat, "rate", "VAT 税率", p.vatRate, { unit: "%", kind: "pct" });
  param("feeOnGross", vat, "feeOnGross", "佣金按实收价计", p.feeOnGross ? "是" : "否", { kind: "text", note: "多数平台的佣金按含税的实收价计" });
  section("广告、退货、收款");
  param("tacos", ads, "tacos", "广告费率（TACOS）", p.adRate, { unit: "%", kind: "pct", note: "广告费 ÷ 全部销售额" });
  param("returnRate", returns, "rate", "退货率", p.returnRate, { unit: "%", kind: "pct" });
  param("lossRatio", returns, "lossRatio", "退货损失率", p.lossRatio, { unit: "%", kind: "pct", note: "每退一件，实收价里收不回的比例" });
  param("unsellableRatio", returns, "unsellableRatio", "退货不可售比例", p.unsellableRatio, { unit: "%", kind: "pct", note: "退回后无法再卖、损失到岸成本的比例" });
  param("paymentRate", payment, "feeRate", "收款手续费率", p.paymentRate, { unit: "%", kind: "pct" });
  section("固定成本与目标");
  param("fixedMonthly", spec, "fixedMonthly", "月固定成本", p.fixedMonthly, { unit: `${p.costCurrency}/月`, note: "人员、办公、软件等" });
  param("targetMargin", spec, "targetMargin", "目标净利润率", p.targetMargin, { unit: "%", kind: "pct", note: "净利润 ÷ 净销售额" });
  wb.addSheet("参数", { cols: [{ width: 24 }, { width: 16 }, { width: 14 }, { width: 11 }, { width: 62 }], rows: paramRows, freeze: { rows: 4 } });

  // ---- 单位利润 ----
  const P = (key) => A[key];
  const X = {};
  const unitRows = [];
  let m = 0;
  const add = (cells) => {
    unitRows.push(cells);
    return m++;
  };
  add([{ v: "每件利润", s: S.title }]);
  add([{ v: "金额按每卖出一件计。本表由公式驱动，改动「参数」表后自动重算。", s: S.note }]);
  add([]);
  add(["项目", `金额（${cur}/件）`, "占实收价", "计算说明"].map((v) => ({ v, s: S.head })));
  const group = (title) => add([{ v: title, s: S.boldText }, "", "", ""]);
  const line = (key, label, formula, value, note, { style = S.num, bold = false, noShare = false } = {}) => {
    const row = add([
      { v: label, s: bold ? S.totalText : S.text },
      { f: formula, v: value, s: bold ? S.totalNum : style },
      noShare ? "" : X.paid ? { f: `=B${m + 1}/${X.paid}`, v: u.paid ? value / u.paid : NaN, s: bold ? S.totalPct : S.pct } : { v: 1, s: S.pct },
      { v: note, s: S.muted },
    ]);
    X[key] = `'单位利润'!$B$${row + 1}`;
    return row + 1;
  };
  line("paid", "实收价（售价 − 促销）", `=${P("price")}*(1-${P("promoDiscount")})`, u.paid, "售价 ×（1 − 促销折扣）");
  line("net", "净销售额（扣除含税部分）", `=IF(${P("vatMode")}="inclusive",${X.paid}/(1+${P("vatRate")}),${X.paid})`, u.netRevenue, "VAT 模式为 inclusive 时除以（1 ＋ 税率）");
  group("产品到岸成本");
  const first = line("purchase", "采购成本", `=${P("purchase")}/${P("fx")}`, p.purchase / p.fx, "");
  line("packaging", "包装费", `=${P("packaging")}/${P("fx")}`, p.packaging / p.fx, "");
  line("domestic", "国内物流", `=${P("domesticShipping")}/${P("fx")}`, p.domesticShipping / p.fx, "");
  line(
    "firstLeg", "头程运费",
    `=(MAX(${P("weightKg")},${P("dimX")}*${P("dimY")}*${P("dimZ")}/${P("divisor")})*${P("perKg")}+${P("firstLegFixed")})/${P("fx")}`,
    u.firstLeg / p.fx, "实重与体积重取大者计费"
  );
  line(
    "duty", "关税",
    `=${P("dutyRate")}*IF(${P("dutyBasis")}="price",${X.paid}*${P("fx")},IF(${P("dutyBasis")}="cif",${P("purchase")}+${P("packaging")}+${P("domesticShipping")}+${X.firstLeg}*${P("fx")},${P("purchase")}))/${P("fx")}`,
    u.duty / p.fx, "税率 × 完税价格"
  );
  const last = line("landed", "到岸成本小计", `=SUM(B${first}:B${m})`, u.landed, "采购＋包装＋国内物流＋头程＋关税", { bold: true });
  group("平台与销售费用");
  line("referral", "平台佣金", `=${P("referralRate")}*IF(${P("feeOnGross")}="是",${X.paid},${X.net})`, u.referral, "");
  line("fulfillment", "履约费", `=${P("fulfillmentFee")}`, p.fulfillmentFee, "");
  line("storage", "仓储费", `=${P("storagePerUnit")}`, p.storagePerUnit, "");
  line("other", "其他平台费用", `=${P("otherPerUnit")}`, p.otherPerUnit, "");
  line("ads", "广告费", `=${P("tacos")}*${X.paid}`, u.ads, "广告费率（TACOS）× 实收价");
  line("returns", "退货损失", `=${P("returnRate")}*(${P("lossRatio")}*${X.paid}+${P("unsellableRatio")}*${X.landed})`, u.returns, "");
  line("payment", "收款手续费", `=${P("paymentRate")}*${X.paid}`, u.payment, "");
  const fixedRow = line(
    "fixed", "固定成本分摊",
    `=IF(${P("monthlyUnits")}>0,(${P("fixedMonthly")}/${P("fx")}+${P("monthlyFee")})/${P("monthlyUnits")},0)`,
    u.fixedAlloc, "（月固定成本 ÷ 汇率 ＋ 平台月费）÷ 月销量"
  );
  line("profit", "净利润", `=${X.net}-SUM(B${last}:B${fixedRow})`, u.profit, "净销售额 − 到岸成本 − 各项费用", { bold: true });
  group("利润指标");
  line("marginNet", "净利率（占净销售额）", `=IF(${X.net}=0,"",${X.profit}/${X.net})`, u.marginNet, "", { style: S.pct, noShare: true });
  line("marginPaid", "净利率（占实收价）", `=IF(${X.paid}=0,"",${X.profit}/${X.paid})`, u.marginPaid, "", { style: S.pct, noShare: true });
  line("roi", "投入回报率", `=IF(${X.landed}+${X.ads}+${X.returns}=0,"",${X.profit}/(${X.landed}+${X.ads}+${X.returns}))`, u.roi, "净利润 ÷（到岸成本＋广告费＋退货损失）", { style: S.pct, noShare: true });
  group("中间量（盈亏平衡与敏感性表引用）");
  line("d", "售价折算系数", `=1-${P("promoDiscount")}`, u.d, "1 − 促销折扣", { noShare: true });
  line("netFactor", "净收入系数", `=IF(${P("vatMode")}="inclusive",1/(1+${P("vatRate")}),1)`, u.netFactor, "", { noShare: true });
  line("landedProp", "到岸成本中随售价变的部分", `=IF(${P("dutyBasis")}="price",${X.duty},0)`, t.landedProp, "关税按售价计时有值", { noShare: true });
  line("landedFixed", "到岸成本中不随售价变的部分", `=${X.landed}-${X.landedProp}`, t.landedFixed, "", { noShare: true });
  line(
    "k", "比例费用后的系数",
    `=${X.d}*(${X.netFactor}-${P("referralRate")}*IF(${P("feeOnGross")}="是",1,${X.netFactor})-IF(${X.paid}>0,${X.landedProp}/${X.paid}*(1+${P("returnRate")}*${P("unsellableRatio")}),0)-${P("returnRate")}*${P("lossRatio")}-${P("paymentRate")})`,
    t.k, "每 1 单位售价扣掉佣金、关税（按售价计的部分）、退货、收款费后剩下的", { noShare: true }
  );
  line(
    "F", "每件固定成本",
    `=${X.landedFixed}*(1+${P("returnRate")}*${P("unsellableRatio")})+${X.fulfillment}+${X.storage}+${X.other}+${X.fixed}`,
    t.F, "", { noShare: true }
  );
  group("盈亏平衡");
  line("breakEven", "盈亏平衡售价", `=IF(${X.k}-${X.d}*${P("tacos")}>0,${X.F}/(${X.k}-${X.d}*${P("tacos")}),"定价多高都亏损")`, t.breakEvenPrice, "净利润为 0 时的售价", { noShare: true });
  line(
    "targetPrice", "目标净利率对应售价",
    `=IF(${X.k}-${X.d}*${P("tacos")}-${P("targetMargin")}*${X.d}*${X.netFactor}>0,${X.F}/(${X.k}-${X.d}*${P("tacos")}-${P("targetMargin")}*${X.d}*${X.netFactor}),"当前成本下达不到")`,
    t.targetPrice, "", { noShare: true }
  );
  line("maxAd", "可承受最高广告费率", `=IF(${X.paid}>0,(${X.profit}+${X.ads})/${X.paid},"")`, t.maxAdRate, "净利润为 0 时的 TACOS", { style: S.pct, noShare: true });
  wb.addSheet("单位利润", { cols: [{ width: 30 }, { width: 16 }, { width: 12 }, { width: 56 }], rows: unitRows, freeze: { rows: 4 } });

  // ---- 敏感性：行是售价，列是广告费率 ----
  const sensRows = [];
  let sm = 0;
  const putS = (cells) => {
    sensRows.push(cells);
    return sm++;
  };
  putS([{ v: "敏感性：净利率随售价与广告费率变化", s: S.title }]);
  putS([{ v: "行是售价，列是广告费率（TACOS），浅黄色可以改。单元格是净利率，负值表示亏损；只反映单位经济，不预测销量。", s: S.note }]);
  putS([]);
  // 中间量放在矩阵右侧的空白处，矩阵里每个单元格的公式引用它们
  const helpers = [
    ["售价折算系数", X.d, u.d],
    ["净收入系数", X.netFactor, u.netFactor],
    ["比例费用后的系数", X.k, t.k],
    ["每件固定成本", X.F, t.F],
  ];
  const H = {};
  for (const [label, ref, value] of helpers) {
    // 列：售价 1 列 + 广告费率 N 列 + 1 列间隔，然后是标签和数值
    const row = putS([...Array(adList.length + 2).fill(""), { v: label, s: S.muted }, { f: `=${ref}`, v: value, s: S.num }]);
    H[label] = `$I$${row + 1}`;
  }
  putS([]);
  const headRow = putS([{ v: "售价 ＼ 广告费率", s: S.head }, ...adList.map((a) => ({ v: a, s: S.inputPct }))]);
  priceList.forEach((price, i) => {
    const row = putS([
      { v: price, s: S.inputNum },
      ...adList.map((a, j) => {
        const margin = matrix[i][j];
        const style = !(margin >= 0) ? S.bad : margin >= p.targetMargin ? S.good : S.mid;
        const r = sm + 1;
        const adCell = `${colName(j + 1)}${headRow + 1}`;
        return { f: `=($A${r}*(${H["比例费用后的系数"]}-${H["售价折算系数"]}*${adCell})-${H["每件固定成本"]})/($A${r}*${H["售价折算系数"]}*${H["净收入系数"]})`, v: margin, s: style };
      }),
    ]);
  });
  wb.addSheet("敏感性", { cols: [{ width: 18 }, ...adList.map(() => ({ width: 13 })), { width: 4 }, { width: 22 }, { width: 16 }], rows: sensRows });

  // ---- 方案对比（数值，由脚本算出） ----
  if (channels.length) {
    const rows = [[{ v: "方案对比", s: S.title }], [{ v: "各方案在基础参数上覆盖部分字段后由脚本算出，改「参数」表不会联动本表；需要联动时把该方案的参数填进「参数」表。", s: S.note }], []];
    rows.push(["方案", "实收价", "到岸成本", "平台费用", "广告费", "退货损失", "净利润/件", "净利率", "盈亏平衡售价"].map((v) => ({ v, s: S.head })));
    for (const c of channels) {
      rows.push([
        { v: c.name, s: S.text },
        { v: c.u.paid, s: S.num }, { v: c.u.landed, s: S.num }, { v: c.u.referral + c.p.fulfillmentFee + c.p.storagePerUnit + c.p.otherPerUnit, s: S.num },
        { v: c.u.ads, s: S.num }, { v: c.u.returns, s: S.num }, { v: c.u.profit, s: c.u.profit < 0 ? S.bad : S.totalNum }, { v: c.u.marginNet, s: S.pct },
        { v: Number.isFinite(c.t.breakEvenPrice) ? c.t.breakEvenPrice : "不存在", s: S.num },
      ]);
    }
    wb.addSheet("方案对比", { cols: [{ width: 18 }, { width: 12 }, { width: 12 }, { width: 12 }, { width: 12 }, { width: 12 }, { width: 14 }, { width: 12 }, { width: 16 }], rows });
  }

  // ---- 月度预测 ----
  const monthRows = [
    [{ v: "月度预测", s: S.title }],
    [{ v: `件数可以改；销售额与净利润按「单位利润」表里每件的数计算。每件净利润已含固定成本分摊，固定成本不随销量变化时，销量越高实际净利润越高。`, s: S.note }],
    [],
    ["月份", "件数", `销售额（${cur}）`, `净利润（${cur}）`].map((v) => ({ v, s: S.head })),
  ];
  let start = 0;
  for (let i = 0; i < 12; i += 1) {
    const r = 4 + i + 1;
    monthRows.push([{ v: `第 ${i + 1} 月`, s: S.text }, { v: p.monthlyUnits, s: S.inputInt }, { f: `=B${r}*${X.paid}`, v: p.monthlyUnits * u.paid, s: S.num }, { f: `=B${r}*${X.profit}`, v: p.monthlyUnits * u.profit, s: S.num }]);
    if (!start) start = r;
  }
  const end = 4 + 12;
  monthRows.push([{ v: "合计", s: S.totalText }, { f: `=SUM(B${start}:B${end})`, v: p.monthlyUnits * 12, s: S.totalNum }, { f: `=SUM(C${start}:C${end})`, v: p.monthlyUnits * 12 * u.paid, s: S.totalNum }, { f: `=SUM(D${start}:D${end})`, v: p.monthlyUnits * 12 * u.profit, s: S.totalNum }]);
  wb.addSheet("月度预测", { cols: [{ width: 14 }, { width: 14 }, { width: 20 }, { width: 20 }], rows: monthRows });

  return wb.toBuffer();
}

main();
