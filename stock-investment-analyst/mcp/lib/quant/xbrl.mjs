// SEC XBRL 申报事实的整理。各家公司用的标签并不统一（有的不报负债合计，有的每股收益用合并标签），
// 所以每个概念按候选标签依次回退；年度值、时点值、滚动十二个月值按披露表单和期间长度筛选。
import { growth, round } from "../format.mjs";

const ANNUAL_FORM = /^(10-K|20-F|40-F)(\/A)?$/;
const QUARTER_FORM = /^10-Q(\/A)?$/;
const DAY_MS = 86_400_000;
const day = (date) => Date.parse(`${date}T00:00:00Z`);
export const daysApart = (from, to) => Math.round((day(to) - day(from)) / DAY_MS);

/** 日期前后挪几个月，落在 29、30、31 日而目标月没有这一天时取目标月月末。 */
export function shiftMonths(date, months) {
  const origin = new Date(day(date));
  const shifted = new Date(origin);
  shifted.setUTCMonth(shifted.getUTCMonth() + months);
  if (shifted.getUTCDate() !== origin.getUTCDate()) shifted.setUTCDate(0);
  return shifted.toISOString().slice(0, 10);
}

// [分类标准, 标签]，按先后回退。us-gaap 是美国通用会计准则的分类标准，ifrs-full 是国际准则的。
export const CONCEPTS = {
  revenue: [["us-gaap", "RevenueFromContractWithCustomerExcludingAssessedTax"], ["us-gaap", "Revenues"], ["us-gaap", "SalesRevenueNet"], ["ifrs-full", "Revenue"], ["us-gaap", "RevenueFromContractWithCustomerIncludingAssessedTax"]],
  netIncome: [["us-gaap", "NetIncomeLoss"], ["ifrs-full", "ProfitLoss"]],
  dilutedEps: [["us-gaap", "EarningsPerShareDiluted"], ["us-gaap", "EarningsPerShareBasicAndDiluted"], ["ifrs-full", "EarningsPerShareDiluted"], ["us-gaap", "EarningsPerShareBasicDiluted"], ["us-gaap", "EarningsPerShareBasic"]],
  grossProfit: [["us-gaap", "GrossProfit"], ["ifrs-full", "GrossProfit"]],
  operatingIncome: [["us-gaap", "OperatingIncomeLoss"], ["ifrs-full", "ProfitLossFromOperatingActivities"]],
  ocf: [["us-gaap", "NetCashProvidedByUsedInOperatingActivities"], ["us-gaap", "NetCashProvidedByUsedInOperatingActivitiesContinuingOperations"], ["ifrs-full", "CashFlowsFromUsedInOperatingActivities"]],
  capex: [["us-gaap", "PaymentsToAcquirePropertyPlantAndEquipment"], ["us-gaap", "PaymentsToAcquireProductiveAssets"], ["us-gaap", "CapitalExpenditures"], ["ifrs-full", "PaymentsToAcquirePropertyPlantAndEquipment"]],
  interestExpense: [["us-gaap", "InterestExpense"], ["us-gaap", "InterestExpenseNonoperating"], ["us-gaap", "InterestIncomeExpenseNonoperatingNet"]],
  rnd: [["us-gaap", "ResearchAndDevelopmentExpense"], ["ifrs-full", "ResearchAndDevelopmentExpense"]],
  dps: [["us-gaap", "CommonStockDividendsPerShareDeclared"], ["us-gaap", "CommonStockDividendsPerShareCashPaid"]],
  dilutedShares: [["us-gaap", "WeightedAverageNumberOfDilutedSharesOutstanding"], ["us-gaap", "WeightedAverageNumberOfSharesOutstandingDiluted"], ["us-gaap", "WeightedAverageNumberOfSharesOutstandingBasic"], ["ifrs-full", "WeightedAverageShares"]],
  assets: [["us-gaap", "Assets"], ["ifrs-full", "Assets"]],
  liabilities: [["us-gaap", "Liabilities"], ["ifrs-full", "Liabilities"]],
  // 归母权益与含少数股东权益的合计是两个口径，算市净率用归母。
  equity: [["us-gaap", "StockholdersEquity"], ["ifrs-full", "EquityAttributableToOwnersOfParent"], ["ifrs-full", "Equity"]],
  equityTotal: [["us-gaap", "StockholdersEquityIncludingPortionAttributableToNoncontrollingInterest"], ["ifrs-full", "Equity"]],
  sharesOut: [["dei", "EntityCommonStockSharesOutstanding"], ["us-gaap", "CommonStockSharesOutstanding"], ["us-gaap", "EntityCommonStockSharesOutstanding"]],
  cash: [["us-gaap", "CashAndCashEquivalentsAtCarryingValue"], ["ifrs-full", "CashAndCashEquivalents"]],
  shortTermInvestments: [["us-gaap", "ShortTermInvestments"], ["us-gaap", "MarketableSecuritiesCurrent"], ["ifrs-full", "ShortTermInvestments"]],
  // LongTermDebt 是含一年内到期部分的长期借款合计；没报合计的公司用 Noncurrent 那一项
  longTermDebt: [["us-gaap", "LongTermDebt"], ["ifrs-full", "LongTermDebt"]],
  longTermDebtNoncurrent: [["us-gaap", "LongTermDebtNoncurrent"], ["ifrs-full", "NonCurrentBorrowings"]],
  shortTermBorrowings: [["us-gaap", "ShortTermBorrowings"], ["ifrs-full", "CurrentBorrowings"]],
  commercialPaper: [["us-gaap", "CommercialPaper"]],
};
const FLOW_KEYS = ["revenue", "netIncome", "dilutedEps", "grossProfit", "operatingIncome", "ocf", "capex", "interestExpense", "rnd", "dps", "dilutedShares"];
const INSTANT_KEYS = ["assets", "liabilities", "equity", "equityTotal", "sharesOut", "cash", "shortTermInvestments", "longTermDebt", "longTermDebtNoncurrent", "shortTermBorrowings", "commercialPaper"];

/** 取一个概念的事实序列：第一个有数据的标签，条目最多的计量单位。 */
export function pickSeries(factsJson, tags) {
  for (const [taxonomy, tag] of tags) {
    const units = factsJson?.facts?.[taxonomy]?.[tag]?.units;
    if (!units) continue;
    const unit = Object.keys(units).sort((a, b) => units[b].length - units[a].length)[0];
    const facts = units[unit].filter((fact) => fact && typeof fact.val === "number" && fact.end);
    if (facts.length) return { taxonomy, tag, unit, facts };
  }
  return null;
}

const byFiled = (a, b) => String(a.filed ?? "").localeCompare(String(b.filed ?? "")) || String(a.end).localeCompare(String(b.end));
const lengthOf = (fact) => daysApart(fact.start, fact.end);
const trim = (fact) => ({ end: fact.end, filed: String(fact.filed ?? ""), form: String(fact.form ?? ""), value: fact.val });

/** 年度值：年报里时长约一年的期间，按财年结束日归并，后申报的重述值覆盖原值。 */
export function annualSeries(series) {
  if (!series) return [];
  const keep = new Map();
  for (const fact of [...series.facts].sort(byFiled)) {
    if (!fact.start || !ANNUAL_FORM.test(fact.form ?? "")) continue;
    if (lengthOf(fact) < 330 || lengthOf(fact) > 400) continue;
    keep.set(fact.end, trim(fact));
  }
  return [...keep.values()].sort((a, b) => a.end.localeCompare(b.end));
}

/** 时点值：每个期末的最新披露值。 */
export function instantSeries(series) {
  if (!series) return [];
  const keep = new Map();
  for (const fact of [...series.facts].sort(byFiled)) {
    if (fact.start || !(ANNUAL_FORM.test(fact.form ?? "") || QUARTER_FORM.test(fact.form ?? ""))) continue;
    keep.set(fact.end, trim(fact));
  }
  return [...keep.values()].sort((a, b) => a.end.localeCompare(b.end));
}

/**
 * 季报事实按期末归并：期末 → 事实。preferYtd 为真取年初至今值，为假取单季值。
 * 同一期末同一时长有多条时取后申报的（重述后的值）。
 */
function quarterIndex(series, preferYtd) {
  const index = new Map();
  for (const fact of [...series.facts].sort(byFiled)) {
    if (!fact.start || !QUARTER_FORM.test(fact.form ?? "")) continue;
    const current = index.get(fact.end);
    if (current && Math.abs(lengthOf(current) - lengthOf(fact)) > 10 && (lengthOf(fact) > lengthOf(current)) !== preferYtd) continue;
    index.set(fact.end, fact);
  }
  return index;
}

/**
 * 滚动十二个月值的时间线：[{ end, filed, value, method }]，按期末升序。
 * 通常等于上一财年全年值加本财年年初至今值再减上年同期值；缺上年同期值时退回最近四个单季之和。
 * 只披露年初至今值的科目（多数公司的现金流）凑不出四个单季，这样的期末不出结果。
 * filed 是这份年初至今数据的申报日，估值回看时以它作为市场最早能看到该值的日期。
 */
export function ttmSeries(series) {
  if (!series) return [];
  const ytd = quarterIndex(series, true);
  const single = quarterIndex(series, false);
  const annual = annualSeries(series);
  const isQuarterLength = (fact) => fact && lengthOf(fact) >= 70 && lengthOf(fact) <= 110;
  const out = new Map();
  for (const [end, fact] of ytd) {
    const priorEnd = [...ytd.keys()].find((date) => Math.abs(daysApart(date, shiftMonths(end, -12))) <= 20);
    // 本财年年初的前后几天内结束的那个财年就是上一财年
    const base = annual.find((item) => {
      const gap = daysApart(item.end, fact.start);
      return gap >= -10 && gap <= 25;
    });
    if (priorEnd && base) {
      out.set(end, { end, filed: String(fact.filed ?? ""), value: base.value + fact.val - ytd.get(priorEnd).val, method: "fy+ytd-prior" });
      continue;
    }
    // 季末日期逐年会漂几天，按最近的季末找；四个单季必须一个比一个早，免得同一个季度被数两次
    let parts = [];
    let complete = true;
    for (let k = 0; k < 4 && complete; k += 1) {
      const key = [...single.keys()].find((date) => Math.abs(daysApart(date, shiftMonths(end, -3 * k))) <= 12);
      const quarter = key ? single.get(key) : undefined;
      // 新找到的季末必须比上一个早，也就是上一个季末减它在零天以上
      if (!isQuarterLength(quarter) || (parts.length && daysApart(key, parts[parts.length - 1].end) <= 0)) complete = false;
      else parts.push(quarter);
    }
    if (complete) out.set(end, { end, filed: String(fact.filed ?? ""), value: parts.reduce((sum, part) => sum + part.val, 0), method: "sum4q" });
  }
  // 同一期末既有季报值又有年报值时以年报为准
  for (const item of annual) out.set(item.end, { end: item.end, filed: item.filed, value: item.value, method: "fy" });
  return [...out.values()].sort((a, b) => a.end.localeCompare(b.end));
}

/** 最新一个披露了季报的期间的年初至今同比：{ end, value, priorValue, yoy }。 */
export function ytdGrowth(series) {
  if (!series) return null;
  const ytd = quarterIndex(series, true);
  const entries = [...ytd.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  const latest = entries[entries.length - 1];
  if (!latest) return null;
  const [end, fact] = latest;
  const prior = entries.find(([date]) => Math.abs(daysApart(date, shiftMonths(end, -12))) <= 20);
  return { end, start: fact.start, value: fact.val, filed: String(fact.filed ?? ""), priorValue: prior ? prior[1].val : null, yoy: growth(fact.val, prior?.[1].val) };
}

const valueAt = (series, end) => (end ? series.find((item) => item.end === end)?.value ?? null : null);
const lastOf = (series) => (series.length ? series[series.length - 1] : null);

/** 一家公司的完整整理结果：年度表、滚动十二个月、年初至今同比、最新资产负债、缺口说明。 */
export function buildFundamentals(factsJson) {
  const picked = Object.fromEntries(Object.entries(CONCEPTS).map(([key, tags]) => [key, pickSeries(factsJson, tags)]));
  const missing = Object.entries(picked).filter(([, series]) => !series).map(([key]) => key);
  const annual = Object.fromEntries(FLOW_KEYS.map((key) => [key, annualSeries(picked[key])]));
  const instant = Object.fromEntries(INSTANT_KEYS.map((key) => [key, instantSeries(picked[key])]));
  const ttm = Object.fromEntries(["revenue", "netIncome", "dilutedEps", "ocf", "capex", "dilutedShares"].map((key) => [key, ttmSeries(picked[key])]));
  const derived = [];

  // 负债合计缺失时用资产减含少数股东的权益合计推算
  const liabilitiesAt = (end) => {
    const reported = valueAt(instant.liabilities, end);
    if (reported !== null) return reported;
    const total = valueAt(instant.equityTotal, end);
    const assets = valueAt(instant.assets, end);
    if (end && total !== null && assets !== null) {
      if (!derived.includes("liabilities")) derived.push("liabilities");
      return assets - total;
    }
    return null;
  };
  const epsFromShares = (profit, shares) => {
    if (profit === null || !shares) return null;
    if (!derived.includes("dilutedEps")) derived.push("dilutedEps");
    return round(profit / shares, 2);
  };
  const freeCashFlow = (ocf, capex) => (ocf !== null && capex !== null ? ocf - Math.abs(capex) : null);

  const periods = [...new Set([...annual.revenue, ...annual.netIncome].map((item) => item.end))].sort().reverse().slice(0, 8);
  const rows = periods.map((end) => {
    const ocf = valueAt(annual.ocf, end);
    const capex = valueAt(annual.capex, end);
    const profit = valueAt(annual.netIncome, end);
    return {
      period: end,
      filed: annual.revenue.find((item) => item.end === end)?.filed ?? annual.netIncome.find((item) => item.end === end)?.filed ?? "",
      revenue: valueAt(annual.revenue, end),
      netIncome: profit,
      dilutedEps: valueAt(annual.dilutedEps, end) ?? epsFromShares(profit, valueAt(annual.dilutedShares, end)),
      grossProfit: valueAt(annual.grossProfit, end),
      operatingIncome: valueAt(annual.operatingIncome, end),
      ocf,
      capex: capex === null ? null : Math.abs(capex),
      fcf: freeCashFlow(ocf, capex),
      dps: valueAt(annual.dps, end),
      rnd: valueAt(annual.rnd, end),
      interestExpense: valueAt(annual.interestExpense, end),
      assets: valueAt(instant.assets, end),
      liabilities: liabilitiesAt(end),
      equity: valueAt(instant.equity, end),
      sharesOut: valueAt(instant.sharesOut, end),
    };
  });

  const ttmEnd = lastOf(ttm.netIncome)?.end ?? lastOf(ttm.revenue)?.end ?? null;
  const netIncome = valueAt(ttm.netIncome, ttmEnd);
  const capexTtm = valueAt(ttm.capex, ttmEnd);
  const balanceEnd = lastOf(instant.assets)?.end ?? lastOf(instant.equity)?.end ?? null;
  const revenueYtd = ytdGrowth(picked.revenue);
  const netIncomeYtd = ytdGrowth(picked.netIncome);

  // 货币资金类资产：现金加短期投资
  const liquidAt = (end) => {
    const parts = [valueAt(instant.cash, end), valueAt(instant.shortTermInvestments, end)].filter((value) => value !== null);
    return parts.length ? parts.reduce((sum, value) => sum + value, 0) : null;
  };
  // 有息负债：长期借款（含一年内到期的部分，没报合计的用非流动部分）加短期借款与商业票据，不含租赁负债
  const debtAt = (end) => {
    if (!end) return null;
    const term = [valueAt(instant.longTermDebt, end), valueAt(instant.longTermDebtNoncurrent, end)].find((value) => value !== null) ?? null;
    const parts = [term, valueAt(instant.shortTermBorrowings, end), valueAt(instant.commercialPaper, end)].filter((value) => value !== null);
    return parts.length ? parts.reduce((sum, value) => sum + value, 0) : null;
  };

  return {
    entityName: String(factsJson?.entityName ?? ""),
    currency: picked.revenue?.unit ?? picked.netIncome?.unit ?? "",
    missing,
    derived,
    annual: rows,
    ttm: {
      end: ttmEnd,
      filed: lastOf(ttm.netIncome)?.filed ?? lastOf(ttm.revenue)?.filed ?? "",
      method: lastOf(ttm.netIncome)?.method ?? lastOf(ttm.revenue)?.method ?? "",
      revenue: valueAt(ttm.revenue, ttmEnd),
      netIncome,
      dilutedEps: valueAt(ttm.dilutedEps, ttmEnd) ?? epsFromShares(netIncome, lastOf(ttm.dilutedShares)?.value),
      ocf: valueAt(ttm.ocf, ttmEnd),
      capex: capexTtm === null ? null : Math.abs(capexTtm),
      fcf: freeCashFlow(valueAt(ttm.ocf, ttmEnd), capexTtm),
      dilutedShares: lastOf(ttm.dilutedShares)?.value ?? null,
    },
    ytd: { revenue: revenueYtd, netIncome: netIncomeYtd },
    balance: balanceEnd
      ? {
          end: balanceEnd,
          assets: valueAt(instant.assets, balanceEnd),
          liabilities: liabilitiesAt(balanceEnd),
          equity: valueAt(instant.equity, balanceEnd),
          // 股数取资产负债表日之前最近一次披露的：年报封面上的股数日期通常晚于资产负债表日
          sharesOut: instant.sharesOut.filter((item) => item.end <= balanceEnd).at(-1)?.value ?? null,
          interestBearingDebt: debtAt(balanceEnd),
          liquidAssets: liquidAt(balanceEnd),
          netCash: debtAt(balanceEnd) !== null && liquidAt(balanceEnd) !== null ? liquidAt(balanceEnd) - debtAt(balanceEnd) : null,
        }
      : null,
    timelines: { netIncomeTtm: ttm.netIncome, revenueTtm: ttm.revenue, equity: instant.equity, sharesOut: instant.sharesOut },
    tags: Object.fromEntries(Object.entries(picked).map(([key, series]) => [key, series ? `${series.taxonomy}:${series.tag}` : null])),
  };
}
