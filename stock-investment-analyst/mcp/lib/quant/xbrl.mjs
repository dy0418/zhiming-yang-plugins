// SEC XBRL 申报事实的整理。各家公司用的标签并不统一（有的不报负债合计，有的每股收益用合并标签），
// 同一家公司中途还会换标签，所以每个概念有一串候选标签：还在最近申报的那个是公司现在用的，
// 其余标签只在重叠期间数值一致时用来补更早的期间；年度值、时点值、滚动十二个月值按披露表单和期间长度筛选。
import { growth, round } from "../format.mjs";

const ANNUAL_FORM = /^(10-K|20-F|40-F)(\/A)?$/;
const QUARTER_FORM = /^10-Q(\/A)?$/;
const CORE_FORM = /^(10-K|10-Q|20-F|40-F)(\/A)?$/;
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

// [分类标准, 标签]，申报日相同时按先后取。us-gaap 是美国通用会计准则的分类标准，ifrs-full 是国际准则的。
export const CONCEPTS = {
  revenue: [["us-gaap", "RevenueFromContractWithCustomerExcludingAssessedTax"], ["us-gaap", "Revenues"], ["us-gaap", "SalesRevenueNet"], ["ifrs-full", "Revenue"], ["us-gaap", "RevenueFromContractWithCustomerIncludingAssessedTax"]],
  // 净利润要归母的：ProfitLoss 含少数股东，所以排在归母标签后面
  netIncome: [["us-gaap", "NetIncomeLoss"], ["us-gaap", "NetIncomeLossAvailableToCommonStockholdersBasic"], ["ifrs-full", "ProfitLossAttributableToOwnersOfParent"], ["ifrs-full", "ProfitLoss"]],
  dilutedEps: [["us-gaap", "EarningsPerShareDiluted"], ["us-gaap", "EarningsPerShareBasicAndDiluted"], ["ifrs-full", "EarningsPerShareDiluted"], ["us-gaap", "EarningsPerShareBasicDiluted"], ["us-gaap", "EarningsPerShareBasic"]],
  grossProfit: [["us-gaap", "GrossProfit"], ["ifrs-full", "GrossProfit"]],
  operatingIncome: [["us-gaap", "OperatingIncomeLoss"], ["ifrs-full", "ProfitLossFromOperatingActivities"]],
  ocf: [["us-gaap", "NetCashProvidedByUsedInOperatingActivities"], ["us-gaap", "NetCashProvidedByUsedInOperatingActivitiesContinuingOperations"], ["ifrs-full", "CashFlowsFromUsedInOperatingActivities"]],
  capex: [["us-gaap", "PaymentsToAcquirePropertyPlantAndEquipment"], ["us-gaap", "PaymentsToAcquireProductiveAssets"], ["us-gaap", "PaymentsToAcquireOtherPropertyPlantAndEquipment"], ["us-gaap", "CapitalExpenditures"], ["ifrs-full", "PurchaseOfPropertyPlantAndEquipmentClassifiedAsInvestingActivities"]],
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
  longTermDebtNoncurrent: [["us-gaap", "LongTermDebtNoncurrent"], ["ifrs-full", "NonCurrentBorrowings"], ["ifrs-full", "LongtermBorrowings"]],
  // 国际准则里「流动借款及一年内到期的非流动借款」已经包含了短期借款，所以排在短期借款前面，只取一个不重复加
  shortTermBorrowings: [["us-gaap", "ShortTermBorrowings"], ["ifrs-full", "CurrentBorrowingsAndCurrentPortionOfNoncurrentBorrowings"], ["ifrs-full", "ShorttermBorrowings"], ["ifrs-full", "CurrentBorrowings"]],
  commercialPaper: [["us-gaap", "CommercialPaper"]],
};
const FLOW_KEYS = ["revenue", "netIncome", "dilutedEps", "grossProfit", "operatingIncome", "ocf", "capex", "interestExpense", "rnd", "dps", "dilutedShares"];
const INSTANT_KEYS = ["assets", "liabilities", "equity", "equityTotal", "sharesOut", "cash", "shortTermInvestments", "longTermDebt", "longTermDebtNoncurrent", "shortTermBorrowings", "commercialPaper"];

function seriesOf(factsJson, [taxonomy, tag]) {
  const units = factsJson?.facts?.[taxonomy]?.[tag]?.units;
  if (!units) return null;
  const unit = Object.keys(units).sort((a, b) => units[b].length - units[a].length)[0];
  const facts = units[unit].filter((fact) => fact && typeof fact.val === "number" && fact.end);
  if (!facts.length) return null;
  // 看一个标签是不是还在用，只看年报季报里的事实
  const core = facts.filter((fact) => CORE_FORM.test(String(fact.form ?? "")));
  const pool = core.length ? core : facts;
  const latestFiled = pool.reduce((max, fact) => (String(fact.filed ?? "") > max ? String(fact.filed ?? "") : max), "");
  return { taxonomy, tag, unit, facts, latestFiled };
}

const periodKey = (fact) => (fact.start ? `${fact.start}~${fact.end}` : `@${fact.end}`);

/** 两个标签在重叠期间的最后申报值是否完全一致。没有重叠期间，或者单位不同，都不算一致。 */
function agreesWith(other, preferred) {
  if (other.unit !== preferred.unit) return false;
  const latestOf = (series) => {
    const keep = new Map();
    for (const fact of series.facts) {
      const current = keep.get(periodKey(fact));
      if (!current || String(fact.filed ?? "") >= String(current.filed ?? "")) keep.set(periodKey(fact), fact);
    }
    return keep;
  };
  const mine = latestOf(other);
  const theirs = latestOf(preferred);
  let common = 0;
  for (const [key, fact] of mine) {
    const reference = theirs.get(key);
    if (!reference) continue;
    common += 1;
    if (Math.abs(fact.val - reference.val) > 1e-9 * Math.max(Math.abs(fact.val), Math.abs(reference.val))) return false;
  }
  return common > 0;
}

/**
 * 取一个概念的事实序列。候选标签里，年报季报中最近还在申报的那个是公司现在用的标签，取它条目最多的计量单位。
 * 其他标签只在两个标签重叠期间的数值完全一致时，用它补上现用标签没有的更早期间；口径对不上的旧标签不混进来。
 * 返回 { taxonomy, tag, unit, facts, merged }，merged 是补过早期数据的旧标签。
 */
export function pickSeries(factsJson, tags) {
  const found = [];
  for (const candidate of tags) {
    const series = seriesOf(factsJson, candidate);
    if (series) found.push(series);
  }
  if (!found.length) return null;
  const preferred = found.reduce((best, series) => (series.latestFiled > best.latestFiled ? series : best), found[0]);
  const covered = new Set(preferred.facts.map(periodKey));
  const merged = [];
  const filler = [];
  for (const series of found) {
    if (series === preferred || !agreesWith(series, preferred)) continue;
    merged.push(`${series.taxonomy}:${series.tag}`);
    filler.push(...series.facts.filter((fact) => !covered.has(periodKey(fact))));
  }
  return { taxonomy: preferred.taxonomy, tag: preferred.tag, unit: preferred.unit, merged, facts: filler.length ? [...filler, ...preferred.facts] : preferred.facts };
}

const byFiled = (a, b) => String(a.filed ?? "").localeCompare(String(b.filed ?? "")) || String(a.end).localeCompare(String(b.end));
const lengthOf = (fact) => daysApart(fact.start, fact.end);
const formOf = (fact) => String(fact.form ?? "");
const filedOf = (fact) => String(fact.filed ?? "");
const isAnnualFact = (fact) => Boolean(fact.start) && ANNUAL_FORM.test(formOf(fact)) && lengthOf(fact) >= 330 && lengthOf(fact) <= 400;
const isQuarterFact = (fact) => Boolean(fact.start) && QUARTER_FORM.test(formOf(fact));
const isInstantFact = (fact) => !fact.start && (ANNUAL_FORM.test(formOf(fact)) || QUARTER_FORM.test(formOf(fact)));

// 一期数字之后还会作为上年同期再次申报，每次申报留一个版本。事实按申报日排序后依次登记，
// 所以第一个版本就是市场最早能看到的那一份，最后一个版本是重述后的最新值。
// 日期要是用了最后一次申报的，历史估值就会一直拿过时的利润去算。
function versionTable(series, accept) {
  const table = new Map();
  if (!series) return table;
  for (const fact of [...series.facts].sort(byFiled)) {
    if (!accept(fact)) continue;
    const versions = table.get(fact.end) ?? [];
    versions.push({ filed: filedOf(fact), fact });
    table.set(fact.end, versions);
  }
  return table;
}

/** 某一天为止已经知道的最新版本；那天还一个版本都没有时返回 null。 */
const knownAt = (versions, filed) => (versions ?? []).filter((version) => version.filed <= filed).at(-1) ?? null;

const toRow = ([end, versions]) => ({ end, filed: versions[0].filed, form: formOf(versions[versions.length - 1].fact), value: versions[versions.length - 1].fact.val });
const rowsOf = (table) => [...table].map(toRow).sort((a, b) => a.end.localeCompare(b.end));

/** 年度值：年报里时长约一年的期间，按财年结束日归并。数值取重述后的最新值，披露日期取第一次申报的。 */
export function annualSeries(series) {
  return rowsOf(versionTable(series, isAnnualFact));
}

/** 时点值：每个期末的最新披露值，披露日期取第一次申报的。 */
export function instantSeries(series) {
  return rowsOf(versionTable(series, isInstantFact));
}

/**
 * 季报事实的版本表：{ ytd, single }，各自是 期末 → [{ filed, fact }]，按申报日升序。
 * 同一个期末的事实按时长分两类：最长的一类是年初至今值，最短的一类是单季值。
 * 第一季度的年初至今值本身就只有三个月，两类都算，所以只披露年初至今值的科目（多数公司的现金流）在第一季报后也有滚动值。
 */
function quarterTables(series) {
  const ytd = new Map();
  const single = new Map();
  if (!series) return { ytd, single };
  const facts = [...series.facts].sort(byFiled).filter(isQuarterFact);
  const span = new Map();
  for (const fact of facts) {
    const length = lengthOf(fact);
    const current = span.get(fact.end);
    span.set(fact.end, { min: Math.min(current?.min ?? length, length), max: Math.max(current?.max ?? length, length) });
  }
  const add = (table, fact) => {
    const versions = table.get(fact.end) ?? [];
    versions.push({ filed: filedOf(fact), fact });
    table.set(fact.end, versions);
  };
  for (const fact of facts) {
    const { min, max } = span.get(fact.end);
    if (lengthOf(fact) >= max - 10) add(ytd, fact);
    if (lengthOf(fact) <= min + 10) add(single, fact);
  }
  return { ytd, single };
}

const isQuarterLength = (version) => Boolean(version) && lengthOf(version.fact) >= 70 && lengthOf(version.fact) <= 110;

/**
 * 滚动十二个月值的时间线：[{ end, filed, value, method }]，按期末升序，同一个期末可以有先后几个版本。
 * 通常等于上一财年全年值加本财年年初至今值再减上年同期值；缺上年同期值时退回最近四个单季之和。
 * 只披露年初至今值的科目（多数公司的现金流）凑不出四个单季，这样的期末不出结果。
 *
 * 每个版本按它的申报日那天市场已经知道的数字算，filed 就是那天，回看历史估值时不会偷看后来才申报的重述值。
 * 更晚的期末一旦披露，更早期末的滚动值就用不到了，它之后再怎么重述也不再记版本。
 * 年报期末直接用年报值。
 */
export function ttmSeries(series) {
  if (!series) return [];
  const { ytd, single } = quarterTables(series);
  const annual = versionTable(series, isAnnualFact);
  // 期末 → 第一次披露的日期，年初至今与单季两张表里最早的那个
  const published = new Map();
  for (const table of [ytd, single]) {
    for (const [end, versions] of table) if (!published.has(end) || versions[0].filed < published.get(end)) published.set(end, versions[0].filed);
  }
  // 季末日期逐年会漂几天，按最近的季末找
  const endsNear = (date, months, tolerance) => [...published.keys()].filter((key) => Math.abs(daysApart(key, shiftMonths(date, months))) <= tolerance).sort();
  // 这个期末用到的所有事实的申报日：每一次申报之后数字都可能变，都要重算一遍
  const filingDatesOf = (end) => {
    const dates = new Set();
    const add = (versions) => (versions ?? []).forEach((version) => dates.add(version.filed));
    add(annual.get(end));
    add(ytd.get(end));
    add(single.get(end));
    for (const key of endsNear(end, -12, 20)) add(ytd.get(key));
    for (let k = 0; k < 4; k += 1) for (const key of endsNear(end, -3 * k, 12)) add(single.get(key));
    // 本财年年初的前后几天内结束的那个年度就是上一财年
    const start = ytd.get(end)?.[0]?.fact.start;
    if (start) {
      for (const [key, versions] of annual) if (daysApart(key, start) >= -10 && daysApart(key, start) <= 25) add(versions);
    }
    return [...dates].sort();
  };
  // 某一天为止这个期末的滚动值；那天还没有这一期的季报数据时返回 null
  const valueOn = (end, filed) => {
    const current = knownAt(ytd.get(end), filed);
    if (!current && !knownAt(single.get(end), filed)) return null;
    if (current) {
      // 上年同期的期末取最近的那个；那天它还一个版本都没有时下面取不到值，走四个单季相加
      const priorEnd = endsNear(end, -12, 20).filter((key) => key < end).at(-1) ?? null;
      const prior = priorEnd ? knownAt(ytd.get(priorEnd), filed) : null;
      const baseEnd = [...annual.keys()].filter((key) => daysApart(key, current.fact.start) >= -10 && daysApart(key, current.fact.start) <= 25).sort().at(-1) ?? null;
      const base = baseEnd ? knownAt(annual.get(baseEnd), filed) : null;
      if (prior && base) return { value: base.fact.val + current.fact.val - prior.fact.val, method: "fy+ytd-prior" };
    }
    // 没有上一财年全年值或上年同期值时，用最近四个单季相加；四个单季必须一个比一个早，免得同一个季度被数两次
    const parts = [];
    let complete = true;
    for (let k = 0; k < 4 && complete; k += 1) {
      const key = endsNear(end, -3 * k, 12).filter((date) => published.get(date) <= filed)[0];
      const version = key ? knownAt(single.get(key), filed) : null;
      if (!isQuarterLength(version) || (parts.length && daysApart(key, parts[parts.length - 1].fact.end) <= 0)) complete = false;
      else parts.push(version);
    }
    return complete ? { value: parts.reduce((sum, part) => sum + part.fact.val, 0), method: "sum4q" } : null;
  };
  const out = [];
  // 这个期末到目前为止最新的版本；之后的申报要是没让数字或算法变化，就不记新版本
  const latestVersion = new Map();
  for (const end of [...new Set([...published.keys(), ...annual.keys()])].sort()) {
    for (const filed of filingDatesOf(end)) {
      // 同一期末既有季报值又有年报值时以年报为准
      const annualVersion = knownAt(annual.get(end), filed);
      const value = annualVersion ? { value: annualVersion.fact.val, method: "fy" } : valueOn(end, filed);
      if (!value) continue;
      const previous = latestVersion.get(end);
      if (previous && previous.value === value.value && previous.method === value.method) continue;
      latestVersion.set(end, value);
      out.push({ end, filed, ...value });
    }
  }
  // 按申报日排好后，晚于最新已披露期末之后才申报的更早期末版本用不到，去掉
  const effective = [];
  let latestEnd = "";
  for (const entry of out.sort((a, b) => a.filed.localeCompare(b.filed) || a.end.localeCompare(b.end))) {
    if (entry.end < latestEnd) continue;
    latestEnd = entry.end;
    effective.push(entry);
  }
  // 同一个期末的多个版本按申报日先后排，取值时用最后一个
  return effective.sort((a, b) => a.end.localeCompare(b.end) || a.filed.localeCompare(b.filed));
}

/**
 * 最新一个披露了季报的期间的年初至今同比：{ end, start, value, filed, priorValue, yoy }。
 * 和滚动值一样，按这一期第一次披露那天已经知道的数字算，上年同期用的是那天知道的最新版本。
 */
export function ytdGrowth(series) {
  if (!series) return null;
  const { ytd } = quarterTables(series);
  const end = [...ytd.keys()].sort().at(-1);
  const versions = ytd.get(end);
  if (!versions) return null;
  const filed = versions[0].filed;
  const fact = knownAt(versions, filed).fact;
  const priorEnd = [...ytd.keys()].filter((date) => date < end && Math.abs(daysApart(date, shiftMonths(end, -12))) <= 20 && ytd.get(date)[0].filed <= filed).sort().at(-1);
  const prior = priorEnd ? knownAt(ytd.get(priorEnd), filed) : null;
  return { end, start: fact.start, value: fact.val, filed, priorValue: prior ? prior.fact.val : null, yoy: growth(fact.val, prior?.fact.val) };
}

// 滚动值的时间线里同一个期末可以有多个版本，取最后一个
const valueAt = (series, end) => (end ? series.filter((item) => item.end === end).at(-1)?.value ?? null : null);
const lastOf = (series) => (series.length ? series[series.length - 1] : null);
const roundOr = (value, digits) => (value === null ? null : round(value, digits));

/** 一家公司的完整整理结果：年度表、滚动十二个月、年初至今同比、最新资产负债、缺口说明。 */
export function buildFundamentals(factsJson) {
  const picked = Object.fromEntries(Object.entries(CONCEPTS).map(([key, tags]) => [key, pickSeries(factsJson, tags)]));
  const missing = Object.entries(picked).filter(([, series]) => !series).map(([key]) => key);
  const merged = Object.entries(picked).filter(([, series]) => series?.merged?.length).map(([key, series]) => ({ key, from: series.merged }));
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
    merged,
    derived,
    annual: rows,
    ttm: {
      end: ttmEnd,
      filed: lastOf(ttm.netIncome)?.filed ?? lastOf(ttm.revenue)?.filed ?? "",
      method: lastOf(ttm.netIncome)?.method ?? lastOf(ttm.revenue)?.method ?? "",
      revenue: valueAt(ttm.revenue, ttmEnd),
      netIncome,
      // 四个单季的每股收益相加会带出浮点尾数，所以取整
      dilutedEps: roundOr(valueAt(ttm.dilutedEps, ttmEnd) ?? epsFromShares(netIncome, lastOf(ttm.dilutedShares)?.value), 4),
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
