#!/usr/bin/env node
// 到手价计算：把同一商品在各个渠道的报价，折成能放在一起比较的钱。
// 逐项列出标价、直降、优惠券、补贴、以旧换新、费用、会员费摊销、税、返现，算出实付现金和净支出；
// 分期的按现金流求真实年化利率，不只看页面上写的「每期手续费率」；以旧换新的对比旧机自己卖哪个划算。
// 零依赖，需要 Node.js 18 及以上。
//
//   node true-price.mjs <报价.json> [--json] [--out <结果.json>]
//
// 报价从文件读，路径写 - 时从标准输入读。--json 输出 JSON；--out 把结果另存一份。
// 不写 --out 时只打印，不写任何文件。字段说明见 references/scripts-guide.md。
// 补贴和税的数字（比例、上限、计算基数）不内置，每次现查后写进报价，并在 source 里写明依据。
// 结尾会列出需要回头检查的事：没到门槛的券、拿不到的补贴、没写来源的政策参数、认不出的字段。

import {
  checkKeys,
  fail,
  finish,
  int,
  isObject,
  listOf,
  money,
  num,
  parseArgs,
  parseJson,
  pct,
  rate,
  readInput,
  round,
  runMain,
  text,
  writeText,
} from "./lib/common.mjs";

const HELP = `到手价计算：把各渠道的报价折成可以互相比较的实付现金和净支出。

用法：
  node true-price.mjs <报价.json> [--json] [--out <结果.json>]

报价从文件读，路径写 - 时从标准输入读。--json 输出 JSON；--out 把结果另存一份。
不写 --out 时只打印，不写任何文件。字段说明见 references/scripts-guide.md。
补贴、税的比例和上限不内置：每次现查后写进报价，并在 source 里写明依据。`;

const TOP_KEYS = ["currency", "discountRateAnnual", "offers"];
const OFFER_KEYS = [
  "id",
  "candidate",
  "channel",
  "sellerType",
  "listPrice",
  "price",
  "coupons",
  "subsidy",
  "tradeIn",
  "rebate",
  "fees",
  "membership",
  "installment",
  "tax",
  "source",
];
const COUPON_KEYS = ["name", "value", "minSpend"];
const SUBSIDY_KEYS = ["name", "rate", "value", "cap", "maxPrice", "base", "source"];
const TRADEIN_KEYS = ["name", "quote", "extraSubsidy", "marketResale", "source"];
const REBATE_KEYS = ["name", "type", "value", "realization"];
const FEE_KEYS = ["name", "value"];
const MEMBERSHIP_KEYS = ["name", "annualFee", "share"];
const INSTALLMENT_KEYS = ["periods", "feeRate", "annualRate", "monthlyPayment", "downPayment", "principal", "upfrontFees"];
const TAX_KEYS = ["name", "rate", "base", "source"];
const SOURCE_KEYS = ["url", "at", "grade", "note"];
const REBATE_TYPES = ["cash", "points", "voucher"];

const r6 = (value) => round(value, 6);
const signed = (value) => (value > 0 ? "+" : "") + money(value);

// source 可以是一段文字，也可以是 { url, at, grade, note }。
function readSource(value, name, notes, where) {
  if (value === undefined || value === null) return undefined;
  if (typeof value === "string") return value.trim() === "" ? undefined : { text: value.trim() };
  if (!isObject(value)) fail(`${where}要么是一段文字，要么是对象 { url, at, grade, note }`);
  checkKeys(value, SOURCE_KEYS, where, notes);
  const parts = [];
  if (value.url !== undefined) parts.push(text(value.url, `${name}的 source.url`));
  if (value.at !== undefined) parts.push(`查于 ${text(value.at, `${name}的 source.at`)}`);
  if (value.note !== undefined) parts.push(text(value.note, `${name}的 source.note`));
  return { grade: value.grade === undefined ? null : text(value.grade, `${name}的 source.grade`), text: parts.join("，") || "（来源没写内容）" };
}

// 按月现金流求内部收益率：期初放出 principal，之后 periods 期每期收回 payment。
// 总还款等于本金时利率为 0；用二分法，区间从负利率到很高的利率都覆盖。
function monthlyIrr(principal, payment, periods) {
  if (!(principal > 0) || !(payment > 0) || periods <= 0) return null;
  const npv = (r) => {
    let sum = 0;
    for (let k = 1; k <= periods; k++) sum += payment / Math.pow(1 + r, k);
    return sum - principal;
  };
  if (Math.abs(payment * periods - principal) < 1e-9 * Math.max(1, principal)) return 0;
  let lo;
  let hi;
  if (payment * periods > principal) {
    lo = 0;
    hi = 1;
    while (npv(hi) > 0 && hi < 1e9) hi *= 2;
  } else {
    hi = 0;
    lo = -0.99;
    while (npv(lo) < 0 && 1 + lo > 1e-9) lo = (lo - 1) / 2;
  }
  for (let i = 0; i < 200; i++) {
    const mid = (lo + hi) / 2;
    if (npv(mid) > 0) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

// 每期 payment、共 periods 期，按每期利率 i 折现到期初。
function pvOfAnnuity(payment, periods, i) {
  let sum = 0;
  for (let k = 1; k <= periods; k++) sum += payment / Math.pow(1 + i, k);
  return sum;
}

function computeOffer(raw, index, discountRateAnnual, notes) {
  const where = `第 ${index + 1} 个报价`;
  if (!isObject(raw)) fail(`${where}需要是对象`);
  checkKeys(raw, OFFER_KEYS, where, notes);
  const id = text(raw.id, `${where}的 id`);
  const label = `${where}（${id}）`;
  const candidate = text(raw.candidate, `${label}的 candidate`);
  const channel = text(raw.channel, `${label}的 channel`, { optional: true }) || "未写渠道";
  const sellerType = text(raw.sellerType, `${label}的 sellerType`, { optional: true }) || "";

  // 标价与直降
  const listPrice = num(raw.listPrice, `${label}的 listPrice`, { min: 0 });
  const price = num(raw.price, `${label}的 price`, { min: 0, optional: true });
  const sellingPrice = price === undefined ? listPrice : price;
  const lines = [{ name: "标价", amount: listPrice }];
  if (sellingPrice !== listPrice) {
    lines.push({ name: "直降", amount: r6(sellingPrice - listPrice) });
    if (sellingPrice > listPrice) {
      notes.push(`${label}的成交价 ${money(sellingPrice)} 高于标价 ${money(listPrice)}，确认是不是写反了`);
    }
  }

  // 优惠券：门槛按直降后的售价判断
  const coupons = listOf(raw.coupons, `${label}的 coupons`).map((c, i) => {
    const w = `${label}的第 ${i + 1} 张券`;
    if (!isObject(c)) fail(`${w}需要是对象`);
    checkKeys(c, COUPON_KEYS, w, notes);
    return {
      name: text(c.name, `${w}的 name`, { optional: true }) || `优惠券 ${i + 1}`,
      value: num(c.value, `${w}的 value`, { min: 0 }),
      minSpend: num(c.minSpend, `${w}的 minSpend`, { min: 0, optional: true }) || 0,
    };
  });
  let couponTotal = 0;
  for (const c of coupons) {
    c.applied = sellingPrice >= c.minSpend;
    if (c.applied) {
      couponTotal += c.value;
      lines.push({ name: c.name, amount: r6(-c.value) });
    } else {
      c.gap = r6(c.minSpend - sellingPrice);
      c.netBenefitIfReached = r6(c.value - c.gap);
      notes.push(
        `${label}的「${c.name}」满 ${money(c.minSpend)} 才能用，当前售价 ${money(sellingPrice)}，差 ${money(c.gap)} 元；` +
          `凑到门槛这张券净省 ${money(c.netBenefitIfReached)} 元，前提是凑单的东西本来就要买`,
      );
    }
  }
  const afterCoupons = r6(sellingPrice - couponTotal);
  if (coupons.length > 0) lines.push({ name: "优惠后小计", amount: afterCoupons, total: true });

  // 补贴：比例或固定金额，可封顶，可设单价上限，计算基数可选
  let subsidy = null;
  if (raw.subsidy !== undefined && raw.subsidy !== null) {
    const s = raw.subsidy;
    if (!isObject(s)) fail(`${label}的 subsidy 需要是对象`);
    checkKeys(s, SUBSIDY_KEYS, `${label}的 subsidy`, notes);
    const name = text(s.name, `${label} subsidy 的 name`, { optional: true }) || "补贴";
    const subRate = rate(s.rate, `${label}补贴「${name}」的 rate`, { optional: true });
    const fixed = num(s.value, `${label}补贴「${name}」的 value`, { min: 0, optional: true });
    if ((subRate !== undefined) === (fixed !== undefined)) {
      fail(`${label}的补贴「${name}」要在 rate（按比例）和 value（固定金额）里写一个，只写一个`);
    }
    const cap = num(s.cap, `${label}补贴「${name}」的 cap`, { min: 0, optional: true });
    const maxPrice = num(s.maxPrice, `${label}补贴「${name}」的 maxPrice`, { min: 0, optional: true });
    const base = s.base === undefined ? "afterCoupons" : text(s.base, `${label}补贴「${name}」的 base`);
    if (!["afterCoupons", "selling"].includes(base)) {
      fail(`${label}补贴「${name}」的 base 只能是 afterCoupons（优惠后小计，默认）或 selling（直降后的售价）`);
    }
    const source = readSource(s.source, `${label}补贴「${name}」`, notes, `${label}补贴「${name}」的 source`);
    if (source === undefined) {
      notes.push(
        `${label}的补贴「${name}」没有写 source（政策依据和查到的日期）；比例和上限每年每地都可能变，报告里必须补上核实依据`,
      );
    }
    const baseAmount = base === "selling" ? sellingPrice : afterCoupons;
    const eligible = maxPrice === undefined || baseAmount <= maxPrice;
    const uncapped = subRate !== undefined ? baseAmount * subRate : fixed;
    const amount = eligible ? (cap === undefined ? uncapped : Math.min(uncapped, cap)) : 0;
    subsidy = {
      name,
      base,
      baseAmount: r6(baseAmount),
      rate: subRate ?? null,
      value: fixed ?? null,
      cap: cap ?? null,
      maxPrice: maxPrice ?? null,
      eligible,
      capped: eligible && cap !== undefined && uncapped > cap,
      amount: r6(amount),
      source: source ?? null,
    };
    if (!eligible) {
      notes.push(
        `${label}的补贴「${name}」拿不到：计算基数 ${money(baseAmount)} 元超过了可补的单价上限 ${money(maxPrice)} 元。` +
          `叠券或换一个档位降到上限以内，到手价可能反而更低`,
      );
    } else {
      const how = subRate !== undefined ? `按${base === "selling" ? "售价" : "优惠后"} ${money(baseAmount)} 的 ${pct(subRate)}` : "固定金额";
      lines.push({ name: `${name}（${how}${subsidy.capped ? `，封顶 ${money(cap)}` : ""}）`, amount: r6(-amount) });
    }
  }
  const subsidyAmount = subsidy ? subsidy.amount : 0;
  const afterSubsidy = r6(afterCoupons - subsidyAmount);

  // 以旧换新：旧机抵扣 + 换新补贴
  let tradeIn = null;
  if (raw.tradeIn !== undefined && raw.tradeIn !== null) {
    const t = raw.tradeIn;
    if (!isObject(t)) fail(`${label}的 tradeIn 需要是对象`);
    checkKeys(t, TRADEIN_KEYS, `${label}的 tradeIn`, notes);
    const extraSubsidy = num(t.extraSubsidy, `${label} tradeIn 的 extraSubsidy`, { min: 0, optional: true }) || 0;
    tradeIn = {
      name: text(t.name, `${label} tradeIn 的 name`, { optional: true }) || "旧机",
      quote: num(t.quote, `${label} tradeIn 的 quote`, { min: 0, optional: true }) || 0,
      extraSubsidy,
      marketResale: num(t.marketResale, `${label} tradeIn 的 marketResale`, { min: 0, optional: true }),
      source: readSource(t.source, `${label}换新补贴`, notes, `${label} tradeIn 的 source`) ?? null,
    };
    if (tradeIn.quote === 0 && tradeIn.extraSubsidy === 0) notes.push(`${label}的以旧换新既没有旧机抵扣也没有换新补贴，等于没有优惠`);
    if (tradeIn.quote > 0) lines.push({ name: `旧机抵扣（${tradeIn.name}）`, amount: r6(-tradeIn.quote) });
    if (tradeIn.extraSubsidy > 0) {
      lines.push({ name: "换新补贴", amount: r6(-tradeIn.extraSubsidy) });
      if (tradeIn.source === null) notes.push(`${label}的换新补贴 ${money(tradeIn.extraSubsidy)} 元没有写 source，报告里要补上核实依据`);
    }
  }
  const credit = tradeIn ? r6(tradeIn.quote + tradeIn.extraSubsidy) : 0;

  // 费用、会员费摊销、税
  const fees = listOf(raw.fees, `${label}的 fees`).map((f, i) => {
    const w = `${label}的第 ${i + 1} 项费用`;
    if (!isObject(f)) fail(`${w}需要是对象`);
    checkKeys(f, FEE_KEYS, w, notes);
    return { name: text(f.name, `${w}的 name`, { optional: true }) || `费用 ${i + 1}`, value: num(f.value, `${w}的 value`, { min: 0 }) };
  });
  let feeTotal = 0;
  for (const f of fees) {
    feeTotal += f.value;
    lines.push({ name: f.name, amount: f.value, plus: true });
  }
  let membership = null;
  if (raw.membership !== undefined && raw.membership !== null) {
    const m = raw.membership;
    if (!isObject(m)) fail(`${label}的 membership 需要是对象`);
    checkKeys(m, MEMBERSHIP_KEYS, `${label}的 membership`, notes);
    const name = text(m.name, `${label} membership 的 name`, { optional: true }) || "会员";
    const annualFee = num(m.annualFee, `${label} membership 的 annualFee`, { min: 0 });
    const share = rate(m.share, `${label} membership 的 share`);
    if (share === undefined) fail(`${label}的会员费摊销需要写 share：这次的购买分摊年费的多少（0 到 1）`);
    membership = { name, annualFee, share, amount: r6(annualFee * share) };
    lines.push({ name: `会员费摊销（${name}）`, amount: membership.amount, plus: true });
  }
  let tax = null;
  if (raw.tax !== undefined && raw.tax !== null) {
    const t = raw.tax;
    if (!isObject(t)) fail(`${label}的 tax 需要是对象`);
    checkKeys(t, TAX_KEYS, `${label}的 tax`, notes);
    const name = text(t.name, `${label} tax 的 name`, { optional: true }) || "税";
    const taxRate = rate(t.rate, `${label}税「${name}」的 rate`);
    if (taxRate === undefined) fail(`${label}的税「${name}」需要写 rate`);
    const base = num(t.base, `${label}税「${name}」的 base`, { min: 0 });
    const source = readSource(t.source, `${label}税「${name}」`, notes, `${label}税「${name}」的 source`);
    if (source === undefined) notes.push(`${label}的税「${name}」没有写 source（税率和计税基数的依据）`);
    tax = { name, rate: taxRate, base, amount: r6(base * taxRate), source: source ?? null };
    lines.push({ name: `${name}（${money(base)} 的 ${pct(taxRate)}）`, amount: tax.amount, plus: true });
  }

  // 实付现金：这一单实际掏的钱（分期时是各期之和）
  const cashPaid = r6(afterSubsidy - credit + feeTotal + (membership ? membership.amount : 0) + (tax ? tax.amount : 0));
  lines.push({ name: "实付现金", amount: cashPaid, total: true });
  if (cashPaid < 0) notes.push(`${label}的实付现金是负数：旧机抵扣超过了货款，多出的部分能不能提现要问清楚`);

  // 返现：现金按面值，积分和购物券按实际能兑现的比例打折
  let rebate = null;
  if (raw.rebate !== undefined && raw.rebate !== null) {
    const r = raw.rebate;
    if (!isObject(r)) fail(`${label}的 rebate 需要是对象`);
    checkKeys(r, REBATE_KEYS, `${label}的 rebate`, notes);
    const type = r.type === undefined ? "cash" : text(r.type, `${label} rebate 的 type`);
    if (!REBATE_TYPES.includes(type)) fail(`${label}返现的 type 只能是 cash、points 或 voucher`);
    const value = num(r.value, `${label}返现的 value`, { min: 0 });
    let realization = rate(r.realization, `${label}返现的 realization`, { optional: true });
    if (realization === undefined) {
      if (type !== "cash") fail(`${label}的返现是积分或购物券，请写 realization：实际能兑现的比例（0 到 1）`);
      realization = 1;
    }
    rebate = { name: text(r.name, `${label} rebate 的 name`, { optional: true }) || "返现", type, value, realization, amount: r6(value * realization) };
    lines.push({ name: `返现（${rebate.name}，${type === "cash" ? "现金" : type === "points" ? "积分" : "购物券"}，按 ${pct(realization, 0)} 计）`, amount: r6(-rebate.amount) });
  }
  const rebateAmount = rebate ? rebate.amount : 0;
  const afterRebate = r6(cashPaid - rebateAmount);
  if (rebate && tradeIn && tradeIn.marketResale !== undefined) lines.push({ name: "返现后实付", amount: afterRebate, total: true });

  // 净支出：有旧机时，比较「换新」和「全款买、旧机自己卖」两条路
  let netCost = afterRebate;
  let betterPath = null;
  let tradeInAdvantage = null;
  if (tradeIn && tradeIn.marketResale !== undefined) {
    const sellPath = r6(afterRebate + credit - tradeIn.marketResale);
    tradeInAdvantage = r6(credit - tradeIn.marketResale);
    if (sellPath < afterRebate) {
      betterPath = "sellSeparately";
      netCost = sellPath;
    } else if (sellPath > afterRebate) {
      betterPath = "tradeIn";
    } else {
      betterPath = "tie";
    }
  } else if (tradeIn) {
    notes.push(`${label}用了以旧换新但没写 marketResale（旧机自己卖能卖多少），判断不了换新是否划算，净支出按换新计算`);
  }
  lines.push({ name: betterPath === "sellSeparately" ? "净支出（旧机自己卖）" : "净支出", amount: netCost, total: true });

  // 分期
  let installment = null;
  if (raw.installment !== undefined && raw.installment !== null) {
    const inst = raw.installment;
    if (!isObject(inst)) fail(`${label}的 installment 需要是对象`);
    checkKeys(inst, INSTALLMENT_KEYS, `${label}的 installment`, notes);
    const periods = int(inst.periods, `${label} installment 的 periods`, { min: 1, max: 600 });
    const downPayment = num(inst.downPayment, `${label} installment 的 downPayment`, { min: 0, optional: true }) || 0;
    const feeRate = rate(inst.feeRate, `${label} installment 的 feeRate`, { optional: true });
    const annualRate = rate(inst.annualRate, `${label} installment 的 annualRate`, { optional: true });
    const givenPayment = num(inst.monthlyPayment, `${label} installment 的 monthlyPayment`, { min: 0, optional: true });
    const ways = [feeRate, annualRate, givenPayment].filter((v) => v !== undefined).length;
    if (ways > 1) {
      fail(`${label}的分期只写一种：annualRate（真实年利率）、feeRate（每期手续费率，按原本金收）或 monthlyPayment（每期还款额）`);
    }
    const upfrontFees = num(inst.upfrontFees, `${label} installment 的 upfrontFees`, { min: 0, optional: true }) || 0;
    if (upfrontFees > 0) {
      notes.push(`${label}的 upfrontFees 只用于算年化利率，这笔钱要同时写进 fees 才会进实付现金`);
    }
    const principal = num(inst.principal, `${label} installment 的 principal`, { min: 0, optional: true });
    const total = principal === undefined ? cashPaid : principal;
    const financed = r6(total - downPayment);
    if (!(financed > 0)) {
      notes.push(`${label}的分期没有可算的钱（实付或本金减去首付后不大于 0），已跳过`);
    } else {
      let monthly;
      let kind;
      if (givenPayment !== undefined) {
        monthly = givenPayment;
        kind = "given";
      } else if (annualRate !== undefined) {
        const i = annualRate / 12;
        monthly = i === 0 ? financed / periods : (financed * i * Math.pow(1 + i, periods)) / (Math.pow(1 + i, periods) - 1);
        kind = "interest";
      } else if (feeRate !== undefined && feeRate > 0) {
        monthly = financed / periods + financed * feeRate;
        kind = "flatFee";
      } else {
        monthly = financed / periods;
        kind = "interestFree";
      }
      const repayTotal = r6(monthly * periods);
      // 实际到手的钱是融资本金减去期初一次性费用，年化利率按它算：
      // 央行公告〔2021〕第3号要求贷款成本包括利息及与贷款直接相关的各类费用。
      const netProceeds = r6(financed - upfrontFees);
      const irr = monthlyIrr(netProceeds, monthly, periods);
      const pvAdjust =
        discountRateAnnual === undefined ? null : r6(pvOfAnnuity(monthly, periods, Math.pow(1 + discountRateAnnual, 1 / 12) - 1) - netProceeds);
      installment = {
        periods,
        kind,
        principal: r6(total),
        downPayment,
        financed,
        upfrontFees,
        netProceeds,
        monthlyPayment: r6(monthly),
        repayTotal,
        totalPaid: r6(repayTotal + downPayment + upfrontFees),
        financeCost: r6(repayTotal - netProceeds),
        feeRate: feeRate ?? null,
        annualRate: annualRate ?? null,
        irrMonthly: irr,
        aprNominal: irr === null ? null : round(irr * 12, 6),
        aprEffective: irr === null ? null : round(Math.pow(1 + irr, 12) - 1, 6),
        pvAdjust,
      };
      if (kind === "flatFee") {
        notes.push(
          `${label}的分期写的是每期手续费 ${pct(feeRate)}，按现金流算是真实年化约 ${pct(installment.aprNominal)}（单利），不是 ${pct(feeRate * 12)}`,
        );
      }
    }
  }
  const netCostPv = installment && installment.pvAdjust !== null ? r6(netCost + installment.pvAdjust) : null;

  return {
    id,
    candidate,
    channel,
    sellerType,
    listPrice,
    sellingPrice,
    couponTotal: r6(couponTotal),
    coupons,
    afterCoupons,
    subsidy,
    afterSubsidy,
    tradeIn,
    credit,
    fees,
    feeTotal: r6(feeTotal),
    membership,
    tax,
    cashPaid,
    rebate,
    afterRebate,
    netCost,
    betterPath,
    tradeInAdvantage,
    installment,
    netCostPv,
    source: readSource(raw.source, label, notes, `${label}的 source`) ?? null,
    lines,
  };
}

function analyze(input) {
  const notes = [];
  if (!isObject(input)) fail("报价数据需要是对象 { currency, discountRateAnnual, offers }");
  checkKeys(input, TOP_KEYS, "报价数据", notes);
  const currency = text(input.currency, "currency", { optional: true }) || "元";
  const discountRateAnnual = rate(input.discountRateAnnual, "discountRateAnnual", { optional: true });
  const rawOffers = listOf(input.offers, "offers", { optional: false });
  if (rawOffers.length === 0) fail("offers 里一个报价都没有");
  const offers = rawOffers.map((raw, index) => computeOffer(raw, index, discountRateAnnual, notes));
  const seen = new Set();
  for (const o of offers) {
    if (seen.has(o.id)) fail(`报价 id「${o.id}」重复，每个报价的 id 要唯一`);
    seen.add(o.id);
  }
  const candidates = [];
  const byCandidate = new Map();
  for (const o of offers) {
    if (!byCandidate.has(o.candidate)) {
      const c = { candidate: o.candidate, offers: [] };
      byCandidate.set(o.candidate, c);
      candidates.push(c);
    }
    byCandidate.get(o.candidate).offers.push(o);
  }
  for (const c of candidates) {
    c.offers.sort((a, b) => a.netCost - b.netCost);
    c.best = c.offers[0].id;
    c.spread = c.offers.length > 1 ? r6(c.offers[c.offers.length - 1].netCost - c.offers[0].netCost) : 0;
  }
  const ranked = [...candidates].sort((a, b) => a.offers[0].netCost - b.offers[0].netCost);
  const lowest = ranked[0].offers[0].netCost;
  for (const c of candidates) c.extraVsLowest = r6(c.offers[0].netCost - lowest);
  return {
    currency,
    discountRateAnnual: discountRateAnnual ?? null,
    offers,
    candidates,
    ranked: ranked.map((c) => c.candidate),
    lowest,
    lowestOffer: { candidate: ranked[0].candidate, id: ranked[0].offers[0].id, channel: ranked[0].offers[0].channel },
    notes,
  };
}

function installmentLine(o) {
  const inst = o.installment;
  const kind =
    inst.kind === "given"
      ? "按页面月供"
      : inst.kind === "interest"
        ? `按年利率 ${pct(inst.annualRate, 2)}`
        : inst.kind === "flatFee"
          ? "每期手续费制"
          : "免息";
  let line = `${inst.periods} 期 × ${money(inst.monthlyPayment)}（${kind}），共还 ${money(inst.repayTotal)}`;
  if (inst.financeCost > 0) line += `，资金成本 ${money(inst.financeCost)}`;
  if (inst.aprNominal !== null) line += `，真实年化 ${pct(inst.aprNominal, 2)}（单利）/ ${pct(inst.aprEffective, 2)}（复利）`;
  if (inst.pvAdjust !== null) line += `，折现后${inst.pvAdjust < 0 ? "省" : "多花"} ${money(Math.abs(inst.pvAdjust))}`;
  return line;
}

function sourceText(source) {
  if (!source) return "";
  return `（${source.grade ? `可信度 ${source.grade}，` : ""}${source.text}）`;
}

function render(result) {
  const cur = result.currency;
  const out = [];
  out.push(`到手价：${result.candidates.length} 个候选，${result.offers.length} 个报价`);
  if (result.discountRateAnnual !== null) out.push(`资金按年机会成本 ${pct(result.discountRateAnnual)} 折现分期`);
  out.push("");
  for (const c of result.candidates) {
    out.push(`【${c.candidate}】`);
    for (const o of c.offers) {
      out.push(`  ■ ${o.channel}${o.sellerType ? `（${o.sellerType}）` : ""} · ${o.id}`);
      for (const line of o.lines) {
        out.push(`    ${line.total ? "≈ " : "  "}${line.name}：${line.plus ? signed(line.amount) : money(line.amount)}`);
      }
      if (o.installment) out.push(`    分期：${installmentLine(o)}`);
      if (o.installment && o.netCostPv !== null) out.push(`    折现后净支出：${money(o.netCostPv)} ${cur}`);
      if (o.betterPath === "tradeIn") {
        out.push(`    换新对比：以旧换新比旧机自己卖多换回 ${money(o.tradeInAdvantage)} 元`);
      } else if (o.betterPath === "sellSeparately") {
        out.push(
          `    换新对比：旧机自己卖更划算，多 ${money(-o.tradeInAdvantage)} 元（前提是不换新也能拿到同样的价格和补贴）；净支出按自己卖计算`,
        );
      } else if (o.betterPath === "tie") {
        out.push("    换新对比：以旧换新和旧机自己卖一样");
      }
      const src = sourceText(o.source);
      if (src) out.push(`    来源${src}`);
      out.push("");
    }
  }
  out.push("各候选最便宜的报价（按净支出）");
  for (const name of result.ranked) {
    const c = result.candidates.find((x) => x.candidate === name);
    const b = c.offers[0];
    const extra = c.extraVsLowest > 0 ? `，比最低的候选贵 ${money(c.extraVsLowest)} 元` : "，全场最低";
    const others = c.offers.length > 1 ? `；同一候选另外 ${c.offers.length - 1} 个报价最多贵 ${money(c.spread)} 元` : "";
    out.push(`- ${name}：${b.channel}（${b.id}），净支出 ${money(b.netCost)} ${cur}${extra}${others}`);
  }
  out.push("");
  out.push("Markdown 表（可直接贴进报告）");
  out.push("");
  const header = ["候选", "渠道", "报价", "标价", "优惠后", "补贴", "旧机抵扣", "费用与税", "实付现金", "净支出", "比最低贵", "分期", "来源"];
  out.push("| " + header.join(" | ") + " |");
  out.push("|" + header.map(() => "---").join("|") + "|");
  for (const o of result.offers) {
    const cell = (v) => money(v);
    const feesTax = r6(o.feeTotal + (o.membership ? o.membership.amount : 0) + (o.tax ? o.tax.amount : 0));
    const row = [
      o.candidate,
      o.channel,
      o.id,
      cell(o.listPrice),
      cell(o.afterCoupons),
      o.subsidy ? cell(o.subsidy.amount) : "0",
      cell(o.credit),
      cell(feesTax),
      cell(o.cashPaid),
      cell(o.netCost),
      cell(r6(o.netCost - result.lowest)),
      o.installment ? `${o.installment.periods} 期 × ${cell(o.installment.monthlyPayment)}` : "不分期",
      (o.source ? o.source.text : "").replace(/\|/gu, "／"),
    ];
    out.push("| " + row.join(" | ") + " |");
  }
  return out.join("\n");
}

async function main() {
  const { pos, flags } = parseArgs(process.argv.slice(2));
  if (flags.help === true) {
    console.log(HELP);
    return;
  }
  if (pos.length !== 1 || typeof flags.out === "boolean") {
    console.error(HELP);
    process.exitCode = 1;
    return;
  }
  const input = parseJson(await readInput(pos[0]), "报价数据");
  const result = analyze(input);
  if (flags.json === true) {
    console.log(JSON.stringify(result, null, 2));
    finish(result.notes, (line) => console.error(line));
  } else {
    console.log(render(result));
    finish(result.notes);
  }
  if (typeof flags.out === "string") {
    await writeText(flags.out, JSON.stringify(result, null, 2) + "\n");
    console.error(`已写入 ${flags.out}`);
  }
}

runMain(main);
