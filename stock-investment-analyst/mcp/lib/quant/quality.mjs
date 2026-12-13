// 财务质量：由报表科目算出现金含量、应计、应收存货与收入的错配等指标，并按固定阈值给出红旗。
// 红旗不是结论，是必须被解释的异常；解释得通就可以在评分卡里改分并写明理由。
import { num, round, yi } from "../format.mjs";

const dateOf = (row) => String(row?.REPORT_DATE ?? row?.end ?? row?.period ?? "").slice(0, 10);
const val = (row, key) => num(row?.[key]);

/** 多行同一科目求和，任何一行缺值就返回 null。 */
const sumOf = (rows, keys) => {
  let total = 0;
  for (const row of rows) {
    for (const key of [keys].flat()) {
      const value = val(row, key);
      if (value === null) return null;
      total += value;
    }
  }
  return total;
};

/**
 * 滚动十二个月值：年报期直接取值，其余用上一财年全年加本期累计减上年同期累计。rows 按报告期倒序。
 * 取不到上年同期或上一财年时返回 null，不硬凑。
 */
export function ttmValue(rows, key) {
  const latest = rows?.[0];
  if (!latest) return null;
  const date = dateOf(latest);
  const value = val(latest, key);
  if (value === null) return null;
  if (date.endsWith("12-31")) return value;
  const lastYear = Number(date.slice(0, 4)) - 1;
  const prior = rows.find((row) => dateOf(row).slice(5) === date.slice(5) && dateOf(row).slice(0, 4) === String(lastYear));
  const fiscal = rows.find((row) => dateOf(row) === `${lastYear}-12-31`);
  if (!prior || !fiscal) return null;
  const priorValue = val(prior, key);
  const fiscalValue = val(fiscal, key);
  return priorValue === null || fiscalValue === null ? null : value - priorValue + fiscalValue;
}

/**
 * 由年初至今的累计值拆出单季值。mainRows 每行是一个报告期的累计数，fields 是要拆的科目。
 * 第二季度减第一季度累计，第三季度减上半年累计，第四季度减前三季度累计；缺基数时该科目为 null。
 */
export function singleQuarters(mainRows, fields) {
  const sorted = [...mainRows].sort((a, b) => dateOf(a).localeCompare(dateOf(b)));
  const byDate = new Map(sorted.map((row) => [dateOf(row), row]));
  const quarter = { "03-31": 1, "06-30": 2, "09-30": 3, "12-31": 4 };
  return sorted
    .map((row) => {
      const date = dateOf(row);
      const year = date.slice(0, 4);
      const md = date.slice(5);
      const base = md === "06-30" ? byDate.get(`${year}-03-31`) : md === "09-30" ? byDate.get(`${year}-06-30`) : md === "12-31" ? byDate.get(`${year}-09-30`) : null;
      const item = { period: `${year}Q${quarter[md] ?? ""}`, end: date };
      for (const field of fields) {
        const value = val(row, field);
        const baseValue = base ? val(base, field) : null;
        // 第一季度没有基数，累计值就是单季值；其余季度缺上一期累计值时算不出单季值，不能把累计值当成单季值
        const first = md === "03-31";
        item[field] = value === null || (!first && baseValue === null) ? null : first ? value : value - baseValue;
      }
      return item;
    })
    .reverse();
}

/**
 * 年度与滚动值都通用的现金质量检查，适用于港股、美股这类只取到汇总科目的公司。
 * annual 是按年度倒序的 [{ ocf, netProfit }]，最多看三年。
 */
export function seriesQuality(annual = [], ttm = {}) {
  const flags = [];
  const metrics = {};
  let checks = 0;
  const years = annual.filter((row) => num(row?.netProfit) !== null && num(row?.ocf) !== null).slice(0, 3);
  if (years.length >= 2) {
    const profit = years.reduce((sum, row) => sum + row.netProfit, 0);
    const cash = years.reduce((sum, row) => sum + row.ocf, 0);
    if (profit > 0) {
      checks += 1;
      metrics.ocfToProfit = round(cash / profit, 2);
      metrics.ocfToProfitYears = years.length;
      if (cash / profit < 0.6) flags.push({ name: `近${years.length}年经营现金流不到净利润的六成`, level: "hard", value: metrics.ocfToProfit });
    }
  }
  if (num(ttm.ocf) !== null && num(ttm.netProfit) !== null) {
    checks += 1;
    if (ttm.ocf < 0 && ttm.netProfit > 0) flags.push({ name: "滚动十二个月经营现金流为负而净利润为正", level: "hard" });
  }
  return { flags, metrics, checks };
}

// A 股报表里算有息负债的科目：短期借款、一年内到期的非流动负债、长期借款、应付债券、短期应付债券、租赁负债。
const DEBT_KEYS = ["SHORT_LOAN", "NONCURRENT_LIAB_1YEAR", "LONG_LOAN", "BOND_PAYABLE", "SHORT_BOND_PAYABLE", "LEASE_LIAB"];
const CASH_KEYS = ["MONETARYFUNDS", "TRADE_FINASSET"];

/** 有息负债与货币资金类资产：缺的科目当作 0，因为报表里为空通常就是没有这一项。 */
function partialSum(row, keys) {
  let total = 0;
  let seen = 0;
  for (const key of keys) {
    const value = val(row, key);
    if (value !== null) {
      total += value;
      seen += 1;
    }
  }
  return seen ? total : null;
}

/**
 * A 股非金融公司的财务质量。isRows、bsRows、cfRows 是三大报表按报告期倒序的行，第一行是最近一期。
 * 返回红旗、提示、指标和实际检查的项数。
 */
export function cnQuality({ isRows = [], bsRows = [], cfRows = [] } = {}) {
  const flags = [];
  const notes = [];
  const metrics = {};
  let checks = 0;
  const annualIs = isRows.filter((row) => dateOf(row).endsWith("12-31"));
  const annualCf = cfRows.filter((row) => dateOf(row).endsWith("12-31"));
  const [latestIs, latestBs] = [isRows[0], bsRows[0]];
  const hard = (name, value) => flags.push({ name, level: "hard", value });

  const years = Math.min(3, annualIs.length, annualCf.length);
  const profit = sumOf(annualIs.slice(0, years), "PARENT_NETPROFIT");
  const cash = sumOf(annualCf.slice(0, years), "NETCASH_OPERATE");
  if (years >= 2 && profit > 0 && cash !== null) {
    checks += 1;
    metrics.ocfToProfit = round(cash / profit, 2);
    metrics.ocfToProfitYears = years;
    if (cash / profit < 0.6) hard(`近${years}年经营现金流不到净利润的六成`, metrics.ocfToProfit);
  }
  const capex = sumOf(annualCf.slice(0, years), "CONSTRUCT_LONG_ASSET");
  if (capex !== null && cash > 0) {
    metrics.capexToOcf = round(capex / cash, 2);
    if (capex / cash > 1) notes.push(`近${years}年购建长期资产的支出超过经营现金流，处在扩张投入期，自由现金流为负`);
  }

  const assets = val(latestBs, "TOTAL_ASSETS");
  const equity = val(latestBs, "TOTAL_PARENT_EQUITY");
  const annualProfit = val(annualIs[0], "PARENT_NETPROFIT");
  const annualCash = val(annualCf[0], "NETCASH_OPERATE");
  const annualAssets = val(bsRows.find((row) => dateOf(row) === dateOf(annualIs[0])), "TOTAL_ASSETS");
  if (annualProfit !== null && annualCash !== null && annualAssets > 0 && annualProfit > 0) {
    checks += 1;
    metrics.accrualRatio = round((annualProfit - annualCash) / annualAssets, 3);
    if (metrics.accrualRatio > 0.15) hard("最近一个年度的净利润中超过总资产 15% 的部分没有对应经营现金流", metrics.accrualRatio);
  }

  const revenueGrowth = val(latestIs, "TOTAL_OPERATE_INCOME_YOY");
  const growth = (value) => (value === null ? null : round(value, 1));
  const receivableGrowth = [val(latestBs, "ACCOUNTS_RECE_YOY"), val(latestBs, "NOTE_ACCOUNTS_RECE_YOY")].filter((value) => value !== null);
  // 两个应收科目多数公司报的是同一个合计数，取大值而不是相加，免得重复计算
  const receivableAmounts = [val(latestBs, "NOTE_ACCOUNTS_RECE"), val(latestBs, "ACCOUNTS_RECE")].filter((value) => value !== null);
  const receivable = receivableAmounts.length ? Math.max(...receivableAmounts) : null;
  const revenue = val(latestIs, "TOTAL_OPERATE_INCOME");
  if (receivableGrowth.length && revenueGrowth !== null && receivable !== null && revenue > 0) {
    checks += 1;
    const fastest = Math.max(...receivableGrowth);
    metrics.receivableGrowth = growth(fastest);
    metrics.revenueGrowthYtd = growth(revenueGrowth);
    if (fastest - revenueGrowth > 20 && receivable / revenue > 0.1) hard("应收账款增速比同期收入增速高 20 个百分点以上", `${round(fastest)}% 对 ${round(revenueGrowth)}%`);
  }
  const inventoryGrowth = val(latestBs, "INVENTORY_YOY");
  const inventory = val(latestBs, "INVENTORY");
  if (inventoryGrowth !== null && revenueGrowth !== null && inventory !== null && assets > 0) {
    checks += 1;
    if (inventoryGrowth - revenueGrowth > 20 && inventory / assets > 0.1) hard("存货增速比同期收入增速高 20 个百分点以上", `${round(inventoryGrowth)}% 对 ${round(revenueGrowth)}%`);
  }

  const deduct = val(latestIs, "DEDUCT_PARENT_NETPROFIT");
  const profitLatest = val(latestIs, "PARENT_NETPROFIT");
  if (deduct !== null && profitLatest > 0) {
    checks += 1;
    metrics.nonRecurringShare = round(1 - deduct / profitLatest, 3);
    if (metrics.nonRecurringShare > 0.3) hard("最近一期净利润中三成以上来自非经常性损益", metrics.nonRecurringShare);
    else if (metrics.nonRecurringShare > 0.15) notes.push("最近一期净利润有一成五以上来自非经常性损益，要看扣非增速");
  }

  const goodwill = val(latestBs, "GOODWILL");
  if (goodwill !== null && equity > 0) {
    checks += 1;
    metrics.goodwillToEquity = round(goodwill / equity, 3);
    if (metrics.goodwillToEquity > 0.3) hard("商誉超过归母净资产的三成", metrics.goodwillToEquity);
    else if (metrics.goodwillToEquity > 0.1) notes.push(`商誉占归母净资产 ${round(metrics.goodwillToEquity * 100)}%，关注业绩承诺到期后的减值`);
  }

  const interest = val(annualIs[0], "FE_INTEREST_EXPENSE");
  const operatingProfit = val(annualIs[0], "OPERATE_PROFIT");
  if (interest > 0 && operatingProfit !== null) {
    checks += 1;
    metrics.interestCover = round((operatingProfit + interest) / interest, 1);
    if (metrics.interestCover < 3) hard("最近一个年度的利息保障倍数低于 3", metrics.interestCover);
  }

  const debt = partialSum(latestBs, DEBT_KEYS);
  const liquid = partialSum(latestBs, CASH_KEYS);
  const liabilities = val(latestBs, "TOTAL_LIABILITIES");
  const currentAssets = val(latestBs, "TOTAL_CURRENT_ASSETS");
  const currentLiabilities = val(latestBs, "TOTAL_CURRENT_LIAB");
  if (assets > 0) {
    metrics.debtRatio = round((liabilities / assets) * 100, 1);
    if (debt !== null) metrics.interestBearingDebt = yi(debt);
    if (liquid !== null) metrics.liquidAssets = yi(liquid);
    if (debt !== null && liquid !== null) {
      checks += 1;
      metrics.netCash = round((liquid - debt) / 1e8);
      if (liquid / assets > 0.2 && debt / assets > 0.2) notes.push("货币资金类资产和有息负债都超过总资产的两成，要问为什么拿着钱还借钱");
    }
    if (currentLiabilities > 0) metrics.currentRatio = round(currentAssets / currentLiabilities, 2);
  }

  const ttmOcf = ttmValue(cfRows, "NETCASH_OPERATE");
  const ttmProfit = ttmValue(isRows, "PARENT_NETPROFIT");
  const ttmCapex = ttmValue(cfRows, "CONSTRUCT_LONG_ASSET");
  if (ttmOcf !== null && ttmProfit !== null) {
    checks += 1;
    if (ttmOcf < 0 && ttmProfit > 0) hard("滚动十二个月经营现金流为负而归母净利润为正");
  }
  // 金额类的指标统一成亿，和财务表其他数字一个口径
  Object.assign(metrics, { ttmOcf: yi(ttmOcf), ttmProfit: yi(ttmProfit), ttmCapex: yi(ttmCapex), ttmFcf: ttmOcf !== null && ttmCapex !== null ? round(yi(ttmOcf) - yi(ttmCapex)) : null });

  const contractGrowth = val(latestBs, "CONTRACT_LIAB_YOY");
  if (contractGrowth !== null && contractGrowth < -30) notes.push(`合同负债（预收款）同比下降 ${round(Math.abs(contractGrowth))}%，可能是订单或动能在走弱`);
  return { flags, notes, metrics, checks };
}
