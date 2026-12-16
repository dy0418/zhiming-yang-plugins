// 财务数据：A 股取主要指标与三大报表，港股取财务指标表，美股取 SEC 的申报数据，整理成同一套字段。
// 金额统一折成亿（元、港元或报表币种），比率的单位是百分数。
import { ToolError } from "../errors.mjs";
import { businessOverview, companySurvey, datacenterF10, flt, statements } from "../em.mjs";
import { cnCode, cnSecucode, splitSecid } from "../identity.mjs";
import { daysBetween, growth, num, round, yi } from "../format.mjs";
import { cnQuality, seriesQuality, singleQuarters, ttmValue } from "../quant/quality.mjs";
import { buildFundamentals, shiftMonths } from "../quant/xbrl.mjs";
import { companyFacts, secHeaders, tickerMap } from "../sec.mjs";
import { resolveTarget } from "./shared.mjs";

const COMPANY_TYPE = { 通用: 4, 银行: 3, 证券: 1, 保险: 2 };
const DEBT_KEYS = ["SHORT_LOAN", "NONCURRENT_LIAB_1YEAR", "LONG_LOAN", "BOND_PAYABLE", "SHORT_BOND_PAYABLE", "LEASE_LIAB"];
const CASH_KEYS = ["MONETARYFUNDS", "TRADE_FINASSET"];
const dateOf = (row) => String(row.REPORT_DATE ?? "").slice(0, 10);
const percent = (value) => (num(value) === null ? null : round(value));

/** 几个科目相加，缺的科目当作没有；一个都没有时返回 null。 */
function partialSum(row, keys) {
  let total = 0;
  let seen = 0;
  for (const key of keys) {
    const value = num(row[key]);
    if (value !== null) {
      total += value;
      seen += 1;
    }
  }
  return seen ? total : null;
}

// [字段, 中文名, 换算]。比率类原样（百分数），标注 100 的小数换成百分数，标注 yi 的金额换成亿
const FINANCIAL_METRICS = [
  ["NET_INTEREST_MARGIN", "净息差"],
  ["NONPERLOAN", "不良贷款率"],
  ["BLDKBBL", "拨备覆盖率"],
  ["HXYJBCZL", "核心一级资本充足率"],
  ["FIRST_ADEQUACY_RATIO", "一级资本充足率"],
  ["NEWCAPITALADER", "资本充足率"],
  ["CAPITAL_LEVERAGE_RATIO", "资本杠杆率"],
  ["RISK_COVERAGE", "风险覆盖率"],
  ["LIQUIDITY_COVERAGE_RATIO", "流动性覆盖率"],
  ["NET_CAPITAL_LIABILITIES", "净资本与负债之比"],
  ["NET_ASSETS_LIABILITIES", "净资产与负债之比"],
  ["REVENUE_RATIO", "成本收入比"],
  ["LTDRR", "贷存比", 100],
  ["NET_ROI", "投资收益率"],
  ["NBV_RATE", "新业务价值率"],
  ["TOTALDEPOSITS", "存款总额", "yi"],
  ["GROSSLOANS", "贷款总额", "yi"],
  ["EARNED_PREMIUM", "已赚保费", "yi"],
];
const pickKeys = (source, keys) => Object.fromEntries(keys.filter((key) => source[key] !== undefined).map((key) => [key, source[key]]));
const ANNUAL_BRIEF = ["period", "revenue", "revenueYoY", "netProfit", "netProfitYoY", "deductProfitYoY", "roe", "grossMargin", "netMargin", "debtRatio", "ocfToProfit"];
const QUARTER_BRIEF = ["period", "revenueYoY", "netProfit", "netProfitYoY", "grossMargin"];

/** A 股：主要指标表给出年度与累计季度，三大报表补出现金流、资本开支与资产负债明细。 */
export async function cnFinancials(ctx, target, { brief = false } = {}) {
  const secu = cnSecucode(target.secid);
  const main = (await datacenterF10(ctx.http, "RPT_F10_FINANCE_MAINFINADATA", { columns: "ALL", filter: flt(`(SECUCODE="${secu}")`), pageSize: 32, sortColumns: "REPORT_DATE", ttlMs: 3_600_000 })).rows;
  if (!main.length) throw new ToolError(`没有取到 ${target.name} 的财务指标，可能是 B 股、退市股或代码有误`);
  const orgType = String(main[0].ORG_TYPE ?? "通用");
  const isFinancial = orgType in COMPANY_TYPE && orgType !== "通用";
  const annualRows = main.filter((row) => dateOf(row).endsWith("12-31")).slice(0, 8);
  const latestDate = dateOf(main[0]);
  const interim = latestDate.endsWith("12-31") ? [] : [latestDate, `${Number(latestDate.slice(0, 4)) - 1}${latestDate.slice(4)}`];
  // 报表接口一次最多返回最近五期：最近三个年报加最新一期与它的上年同期算一批，再往前的三个年报另一批
  const recent = [...new Set([...annualRows.slice(0, 3).map(dateOf), ...interim])];
  const older = annualRows.slice(3, 6).map(dateOf);
  const code = cnCode(target.secid);

  // 报表的 companyType 选错时接口不报错，只返回空壳：先按公司类型取，一点数据都没有就换一种再试
  const preferred = COMPANY_TYPE[orgType] ?? 4;
  const fetchAll = (type, list) => Promise.all(["zcfzb", "lrb", "xjllb"].map((kind) => statements(ctx.http, kind, type, list, code)));
  let bs = [];
  let is = [];
  let cf = [];
  let usedType = preferred;
  for (const type of [preferred, ...Object.values(COMPANY_TYPE).filter((value) => value !== preferred)]) {
    [bs, is, cf] = await fetchAll(type, recent);
    usedType = type;
    if (bs.length || is.length || cf.length) break;
  }
  if (older.length && (bs.length || is.length || cf.length)) {
    const [olderBs, olderIs, olderCf] = await fetchAll(usedType, older);
    bs = [...bs, ...olderBs];
    is = [...is, ...olderIs];
    cf = [...cf, ...olderCf];
  }
  // 后面的逻辑默认第一行是最近一期：报表行按报告期从新到旧排好，不依赖接口的返回顺序
  const newestFirst = (rows) => [...rows].sort((a, b) => dateOf(b).localeCompare(dateOf(a)));
  bs = newestFirst(bs);
  is = newestFirst(is);
  cf = newestFirst(cf);
  const at = (rows, date) => rows.find((row) => dateOf(row) === date) ?? {};
  const yoY = (reported, current, prior) => (num(reported) !== null ? round(reported) : growth(current, prior));

  const annual = annualRows.map((row, index) => {
    const date = dateOf(row);
    const cashFlow = at(cf, date);
    const prior = annualRows[index + 1] ?? {};
    const profit = num(row.PARENTNETPROFIT);
    const ocf = num(cashFlow.NETCASH_OPERATE);
    const capex = num(cashFlow.CONSTRUCT_LONG_ASSET);
    return {
      period: date.slice(0, 4),
      noticeDate: String(row.NOTICE_DATE ?? "").slice(0, 10),
      revenue: yi(row.TOTALOPERATEREVE),
      revenueYoY: yoY(row.TOTALOPERATEREVETZ, row.TOTALOPERATEREVE, prior.TOTALOPERATEREVE),
      netProfit: yi(profit),
      netProfitYoY: yoY(row.PARENTNETPROFITTZ, profit, num(prior.PARENTNETPROFIT)),
      deductProfit: yi(row.KCFJCXSYJLR),
      deductProfitYoY: percent(row.KCFJCXSYJLRTZ),
      eps: num(row.EPSJB),
      bps: round(row.BPS),
      roe: num(row.ROEJQ),
      roic: round(row.ROIC),
      grossMargin: percent(row.XSMLL),
      netMargin: percent(row.XSJLL),
      debtRatio: percent(row.ZCFZL),
      // 金融类公司的经营现金流与资本开支不是通常的含义，不给
      ...(isFinancial
        ? {}
        : {
            ocf: yi(ocf),
            capex: yi(capex),
            fcf: ocf !== null && capex !== null ? round(yi(ocf - capex)) : null,
            ocfToProfit: profit > 0 && ocf !== null ? round(ocf / profit) : null,
            dividendPaid: yi(cashFlow.ASSIGN_DIVIDEND_PORFIT),
          }),
    };
  });

  // 累计值拆成单季，同比是和去年同一个季度比
  const singles = singleQuarters(main, ["TOTALOPERATEREVE", "MLR", "PARENTNETPROFIT", "KCFJCXSYJLR"]);
  const byPeriod = new Map(singles.map((item) => [item.period, item]));
  const yearAgo = (period) => byPeriod.get(period.replace(/^\d{4}/, (year) => String(Number(year) - 1)));
  const quarters = singles.slice(0, 12).map((item) => {
    const prior = yearAgo(item.period);
    return {
      period: item.period,
      end: item.end,
      revenue: yi(item.TOTALOPERATEREVE),
      revenueYoY: growth(item.TOTALOPERATEREVE, prior?.TOTALOPERATEREVE),
      netProfit: yi(item.PARENTNETPROFIT),
      netProfitYoY: growth(item.PARENTNETPROFIT, prior?.PARENTNETPROFIT),
      deductProfit: yi(item.KCFJCXSYJLR),
      deductProfitYoY: growth(item.KCFJCXSYJLR, prior?.KCFJCXSYJLR),
      grossMargin: item.MLR !== null && item.TOTALOPERATEREVE > 0 ? round((item.MLR / item.TOTALOPERATEREVE) * 100) : null,
    };
  });

  const sumQuarter = (list, key) => (list.length === 4 && list.every((item) => item[key] !== null) ? list.reduce((sum, item) => sum + item[key], 0) : null);
  const ttmRevenue = sumQuarter(singles.slice(0, 4), "TOTALOPERATEREVE");
  const priorTtmRevenue = sumQuarter(singles.slice(4, 8), "TOTALOPERATEREVE");
  const ttmProfit = sumQuarter(singles.slice(0, 4), "PARENTNETPROFIT");
  const priorTtmProfit = sumQuarter(singles.slice(4, 8), "PARENTNETPROFIT");
  const ttmOcf = ttmValue(cf, "NETCASH_OPERATE");
  const ttmCapex = ttmValue(cf, "CONSTRUCT_LONG_ASSET");
  const ttm = {
    end: singles[0]?.end ?? latestDate,
    revenue: yi(ttmRevenue),
    revenueYoY: growth(ttmRevenue, priorTtmRevenue),
    netProfit: yi(ttmProfit),
    netProfitYoY: growth(ttmProfit, priorTtmProfit),
    deductProfit: yi(sumQuarter(singles.slice(0, 4), "KCFJCXSYJLR")),
    eps: round(sumQuarter(singleQuarters(main, ["EPSJB"]).slice(0, 4), "EPSJB"), 4),
    ...(isFinancial
      ? {}
      : {
          ocf: yi(ttmOcf),
          capex: yi(ttmCapex),
          fcf: ttmOcf !== null && ttmCapex !== null ? round(yi(ttmOcf - Math.abs(ttmCapex))) : null,
          ocfToProfit: ttmProfit > 0 && ttmOcf !== null ? round(ttmOcf / ttmProfit) : null,
        }),
  };

  const latest = bs[0] ?? {};
  const assets = num(latest.TOTAL_ASSETS);
  const currentLiabilities = num(latest.TOTAL_CURRENT_LIAB);
  const receivables = [num(latest.NOTE_ACCOUNTS_RECE), num(latest.ACCOUNTS_RECE)].filter((value) => value !== null);
  const liquid = partialSum(latest, CASH_KEYS);
  const debt = partialSum(latest, DEBT_KEYS);
  const balance = dateOf(latest)
    ? {
        date: dateOf(latest),
        totalAssets: yi(assets),
        totalLiabilities: yi(latest.TOTAL_LIABILITIES),
        parentEquity: yi(latest.TOTAL_PARENT_EQUITY),
        debtRatio: assets > 0 ? round((num(latest.TOTAL_LIABILITIES) / assets) * 100, 1) : null,
        goodwill: yi(latest.GOODWILL),
        ...(isFinancial
          ? {}
          : {
              liquidAssets: yi(liquid),
              interestBearingDebt: yi(debt),
              netCash: liquid !== null && debt !== null ? round(yi(liquid - debt)) : null,
              receivables: yi(receivables.length ? Math.max(...receivables) : null),
              inventory: yi(latest.INVENTORY),
              contractLiabilities: yi(latest.CONTRACT_LIAB),
              currentRatio: currentLiabilities > 0 ? round(num(latest.TOTAL_CURRENT_ASSETS) / currentLiabilities) : null,
              quickRatio: currentLiabilities > 0 ? round((num(latest.TOTAL_CURRENT_ASSETS) - (num(latest.INVENTORY) ?? 0)) / currentLiabilities) : null,
            }),
      }
    : null;

  const quality = isFinancial
    ? { flags: [], notes: ["银行、证券、保险的报表结构不同，现金流与负债类的检查不适用，请看资本充足、不良与拨备"], checks: 0, metrics: {} }
    : cnQuality({ isRows: is, bsRows: bs, cfRows: cf });

  // 金融类公司才有的监管指标。字段名必须逐个列出来：同义的字段里有的存比率、有的存余额，
  // 比如 NON_PERFORMING_LOAN 是不良贷款余额（元），NONPERLOAN 才是不良率（%）。
  const financialMetrics = {};
  if (isFinancial) {
    for (const [key, name, scale] of FINANCIAL_METRICS) {
      const value = num(main[0][key]);
      if (value === null) continue;
      financialMetrics[name] = scale === "yi" ? yi(value) : scale === 100 ? round(value * scale) : round(value, 2);
    }
  }

  const [survey, business] = await Promise.all([companySurvey(ctx.http, code), businessOverview(ctx.http, code)]);
  // 占比与毛利率在数据源里是小数，换成百分数
  const share = (value) => (num(value) === null ? null : round(value * 100));
  const segments = business.mix
    .filter((row) => num(row.MAIN_BUSINESS_INCOME) !== null)
    .sort((a, b) => b.MAIN_BUSINESS_INCOME - a.MAIN_BUSINESS_INCOME)
    .slice(0, 10)
    .map((row) => ({ name: String(row.ITEM_NAME ?? ""), type: row.MAINOP_TYPE === "2" ? "按产品" : row.MAINOP_TYPE === "3" ? "按地区" : `分类${String(row.MAINOP_TYPE ?? "")}`, income: yi(row.MAIN_BUSINESS_INCOME), sharePct: share(row.MBI_RATIO), grossMargin: share(row.GROSS_RPOFIT_RATIO), reportDate: dateOf(row) }));
  const review = business.review;

  const notes = [];
  if (!bs.length) notes.push("三大报表没有取到，资产负债明细与滚动现金流缺失");
  if (latestDate.endsWith("12-31")) notes.push(`最新一期是 ${latestDate.slice(0, 4)} 年报；年报到下一期季报披露之间的变化不在这里`);
  if (brief) notes.push("这是精简版，完整的八年年度、十二个季度与主营构成请调用 stock_financials");
  return {
    secid: target.secid,
    code: target.code,
    name: target.name,
    market: "CN",
    unit: "亿元",
    orgType,
    isFinancial,
    latestReportDate: latestDate,
    annual: brief ? annual.slice(0, 5).map((row) => pickKeys(row, ANNUAL_BRIEF)) : annual,
    quarters: brief ? quarters.slice(0, 6).map((row) => pickKeys(row, QUARTER_BRIEF)) : quarters,
    ttm,
    balance,
    quality,
    financialMetrics: isFinancial ? financialMetrics : null,
    company: {
      industry: survey.industry || null,
      listingDate: survey.listingDate || null,
      employees: survey.employees,
      profile: brief ? survey.profile.slice(0, 200) : survey.profile,
      // 经营评述是公司自己对报告期的说明，是了解生意的第一手材料，篇幅长，只留开头
      reviewExcerpt: review ? `${review.slice(0, brief ? 300 : 1200)}${review.length > (brief ? 300 : 1200) ? "..." : ""}` : null,
      reviewDate: business.reviewDate || null,
      ...(brief ? {} : { fullName: survey.orgName, chairman: survey.chairman, registeredScope: survey.mainBusiness, segments }),
    },
    notes,
  };
}

const HKN = (row) => yi(row);
const startOf = (row) => String(row.START_DATE ?? "").slice(0, 10);

/** 港股：财务指标表的每行是一个报告期的累计值，财年不一定到 12 月 31 日。 */
export async function hkFinancials(ctx, target, { brief = false } = {}) {
  const code = splitSecid(target.secid).code;
  const rows = (await datacenterF10(ctx.http, "RPT_HKF10_FN_MAININDICATOR", { columns: "ALL", filter: flt(`(SECUCODE="${code}.HK")`), pageSize: 24, sortColumns: "REPORT_DATE", ttlMs: 3_600_000 })).rows;
  if (!rows.length) throw new ToolError(`没有取到 ${target.name} 的财务指标，可能是新上市、债券或代码有误`);
  const isAnnual = (row) => (startOf(row) ? daysBetween(startOf(row), dateOf(row)) >= 340 : dateOf(row).endsWith("12-31"));
  // 滚动十二个月：年报期直接取值，其余用上一个财年全年加本期累计减上年同期累计
  const ttmAt = (row, index, key, samePeriodKey) => {
    if (isAnnual(row)) return num(row[key]);
    const fiscal = rows.slice(index).find(isAnnual);
    const same = num(row[samePeriodKey]);
    return fiscal && same !== null && num(row[key]) !== null && num(fiscal[key]) !== null ? num(fiscal[key]) + num(row[key]) - same : null;
  };
  const annualRows = rows.filter(isAnnual).slice(0, 8);
  const annual = annualRows.map((row, index) => {
    const prior = annualRows[index + 1] ?? {};
    const profit = num(row.HOLDER_PROFIT);
    const ocf = num(row.NETCASH_OPERATE);
    return {
      period: `FY${dateOf(row).slice(0, 4)}`,
      end: dateOf(row),
      fiscalYearEnd: String(row.FISCAL_YEAR ?? ""),
      revenue: HKN(row.OPERATE_INCOME),
      revenueYoY: num(row.OPERATE_INCOME_YOY) !== null ? round(row.OPERATE_INCOME_YOY) : growth(row.OPERATE_INCOME, prior.OPERATE_INCOME),
      netProfit: HKN(profit),
      netProfitYoY: num(row.HOLDER_PROFIT_YOY) !== null ? round(row.HOLDER_PROFIT_YOY) : growth(profit, num(prior.HOLDER_PROFIT)),
      grossMargin: percent(row.GROSS_PROFIT_RATIO),
      netMargin: percent(row.NET_PROFIT_RATIO),
      roe: percent(row.ROE_YEARLY),
      roic: percent(row.ROIC_YEARLY),
      debtRatio: percent(row.DEBT_ASSET_RATIO),
      ocf: HKN(ocf),
      investingCash: HKN(row.NETCASH_INVEST),
      dps: num(row.DPS_HKD),
      payoutPct: num(row.DIVI_RATIO) !== null ? round(row.DIVI_RATIO * 100) : null,
      bps: round(row.BPS),
    };
  });

  const latest = rows[0];
  const months = startOf(latest) ? Math.round(daysBetween(startOf(latest), dateOf(latest)) / 30.44) : 0;
  const interim = isAnnual(latest)
    ? null
    : {
        period: `FY${startOf(latest).slice(0, 4)} ${months <= 3 ? "Q1" : months <= 7 ? "H1" : "9M"}`,
        start: startOf(latest),
        end: dateOf(latest),
        revenue: HKN(latest.OPERATE_INCOME),
        revenueYoY: percent(latest.OPERATE_INCOME_YOY),
        netProfit: HKN(latest.HOLDER_PROFIT),
        netProfitYoY: percent(latest.HOLDER_PROFIT_YOY),
        grossMargin: percent(latest.GROSS_PROFIT_RATIO),
        ocf: HKN(latest.NETCASH_OPERATE),
      };
  const yearAgoIndex = rows.findIndex((row, index) => index > 0 && Math.abs(daysBetween(dateOf(row), shiftMonths(dateOf(latest), -12))) <= 20 && isAnnual(row) === isAnnual(latest));
  const ttmProfit = ttmAt(latest, 0, "HOLDER_PROFIT", "HOLDER_PROFIT_SQ");
  const ttmRevenue = ttmAt(latest, 0, "OPERATE_INCOME", "OPERATE_INCOME_SQ");
  const priorProfit = yearAgoIndex > 0 ? ttmAt(rows[yearAgoIndex], yearAgoIndex, "HOLDER_PROFIT", "HOLDER_PROFIT_SQ") : null;
  const priorRevenue = yearAgoIndex > 0 ? ttmAt(rows[yearAgoIndex], yearAgoIndex, "OPERATE_INCOME", "OPERATE_INCOME_SQ") : null;
  const ttm = {
    end: dateOf(latest),
    method: isAnnual(latest) ? "latest-fy" : "fy+ytd-prior",
    revenue: yi(ttmRevenue),
    revenueYoY: growth(ttmRevenue, priorRevenue),
    netProfit: yi(ttmProfit),
    netProfitYoY: growth(ttmProfit, priorProfit),
    // 经营现金流没有上年同期字段，只在最新一期是年报时才有滚动值
    ocf: isAnnual(latest) ? HKN(latest.NETCASH_OPERATE) : null,
    sourcePeTtm: num(latest.PE_TTM),
  };
  const quality = seriesQuality(
    annualRows.map((row) => ({ ocf: num(row.NETCASH_OPERATE), netProfit: num(row.HOLDER_PROFIT) })),
    { ocf: isAnnual(latest) ? num(latest.NETCASH_OPERATE) : null, netProfit: ttmProfit },
  );
  // 数据源按公司的报表币种给出金额，港元以外的币种在算估值分位时才按当日汇率折算
  const currency = String(latest.CURRENCY ?? "");
  const notes = [currency && currency !== "HKD" ? `财务数据的币种是 ${currency}，这家公司的报表币种不是港元，金额按报表币种给出，估值分位按当日汇率折成港元估算` : `财务数据的币种是 ${currency}`];
  if (!isAnnual(latest) && ttmProfit === null) notes.push("缺上年同期数据，滚动十二个月的净利润没有算出来");
  if (isAnnual(latest)) notes.push("最新一期是年报，滚动十二个月值就是最新财年");
  if (brief) notes.push("这是精简版，完整的年度表请调用 stock_financials");
  return {
    secid: target.secid,
    code: target.code,
    name: target.name,
    market: "HK",
    unit: `亿${String(latest.CURRENCY ?? "")}`,
    currency,
    latestReportDate: dateOf(latest),
    annual: brief ? annual.slice(0, 5).map((row) => pickKeys(row, ANNUAL_BRIEF)) : annual,
    interim,
    ttm,
    balance: {
      date: dateOf(latest),
      totalAssets: HKN(latest.TOTAL_ASSETS),
      totalLiabilities: HKN(latest.TOTAL_LIABILITIES),
      parentEquity: HKN(latest.TOTAL_PARENT_EQUITY),
      debtRatio: percent(latest.DEBT_ASSET_RATIO),
      currentRatio: round(latest.CURRENT_RATIO),
    },
    quality,
    notes,
    _raw: { rows, ttmAt },
  };
}

// SEC 科目代码的中文名，用在说明里
const CONCEPT_LABELS = {
  revenue: "收入",
  netIncome: "净利润",
  dilutedEps: "每股收益",
  grossProfit: "毛利",
  operatingIncome: "营业利润",
  ocf: "经营现金流",
  capex: "资本开支",
  interestExpense: "利息费用",
  rnd: "研发费用",
  dps: "每股股息",
  dilutedShares: "稀释股数",
  assets: "总资产",
  liabilities: "总负债",
  equity: "归母净资产",
  equityTotal: "股东权益合计",
  sharesOut: "股本",
  cash: "货币资金",
  shortTermInvestments: "短期投资",
  longTermDebt: "长期借款",
  longTermDebtNoncurrent: "非流动借款",
  shortTermBorrowings: "短期借款",
  commercialPaper: "商业票据",
};
// 推算得出的科目是怎么算出来的
const DERIVED_LABELS = {
  liabilities: "负债合计（总资产减股东权益合计）",
  dilutedEps: "稀释每股收益（归母净利润除以稀释股数）",
};

/** 美股：SEC 的申报数据。各家公司用的标签不同，缺的科目在 notes 里如实说明。 */
export async function usFinancials(ctx, target, { brief = false } = {}) {
  const headers = secHeaders(ctx.secContact);
  const cik = (await tickerMap(ctx.http, headers)).get(String(target.code).toUpperCase());
  if (!cik) throw new ToolError(`SEC 的代码表里没有 ${target.code}，可能是在场外交易或代码写法不同，请在 stock_search 里确认`);
  const built = buildFundamentals(await companyFacts(ctx.http, headers, cik));
  if (!built.annual.length) throw new ToolError(`SEC 没有可用的年报数据（${built.entityName || target.code}），这家公司可能不用 10-K 或 20-F 披露财务数据，请改用公司财报或其他来源`);
  const money = (value) => yi(value);
  const annual = built.annual.map((row, index) => {
    const prior = built.annual[index + 1] ?? {};
    return {
      period: row.period,
      filed: row.filed,
      revenue: money(row.revenue),
      revenueYoY: growth(row.revenue, prior.revenue),
      netProfit: money(row.netIncome),
      netProfitYoY: growth(row.netIncome, prior.netIncome),
      // 上年亏损、今年盈利时同比增速算不出来，用这个标记说明是扭亏
      ...(num(prior.netIncome) !== null && prior.netIncome < 0 && row.netIncome > 0 ? { turnedPositive: true } : {}),
      dilutedEps: row.dilutedEps,
      dilutedEpsYoY: growth(row.dilutedEps, prior.dilutedEps),
      grossMargin: row.grossProfit !== null && row.revenue > 0 ? round((row.grossProfit / row.revenue) * 100) : null,
      netMargin: row.netIncome !== null && row.revenue > 0 ? round((row.netIncome / row.revenue) * 100) : null,
      roe: row.netIncome !== null && row.equity > 0 ? round((row.netIncome / row.equity) * 100) : null,
      ocf: money(row.ocf),
      capex: money(row.capex),
      fcf: money(row.fcf),
      dps: row.dps === null ? null : round(row.dps, 2),
      rnd: money(row.rnd),
      interestExpense: money(row.interestExpense),
      assets: money(row.assets),
      liabilities: money(row.liabilities),
      equity: money(row.equity),
    };
  });
  const timeline = built.timelines.netIncomeTtm;
  const isYearAgo = (item) => item.end < built.ttm.end && Math.abs(daysBetween(item.end, shiftMonths(built.ttm.end, -12))) <= 25;
  const yearAgo = timeline.find(isYearAgo);
  const revenueYearAgo = built.timelines.revenueTtm.find(isYearAgo);
  const ttm = {
    end: built.ttm.end,
    filed: built.ttm.filed,
    method: built.ttm.method,
    revenue: money(built.ttm.revenue),
    revenueYoY: growth(built.ttm.revenue, revenueYearAgo?.value),
    netProfit: money(built.ttm.netIncome),
    netProfitYoY: growth(built.ttm.netIncome, yearAgo?.value),
    dilutedEps: built.ttm.dilutedEps,
    ocf: money(built.ttm.ocf),
    capex: money(built.ttm.capex),
    fcf: money(built.ttm.fcf),
  };
  const ytd = {
    revenue: built.ytd.revenue ? { end: built.ytd.revenue.end, yoy: built.ytd.revenue.yoy, filed: built.ytd.revenue.filed } : null,
    netProfit: built.ytd.netIncome ? { end: built.ytd.netIncome.end, yoy: built.ytd.netIncome.yoy, filed: built.ytd.netIncome.filed } : null,
  };
  const quality = seriesQuality(
    built.annual.map((row) => ({ ocf: row.ocf, netProfit: row.netIncome })),
    { ocf: built.ttm.ocf, netProfit: built.ttm.netIncome },
  );
  const balance = built.balance
    ? { end: built.balance.end, totalAssets: money(built.balance.assets), totalLiabilities: money(built.balance.liabilities), parentEquity: money(built.balance.equity), liquidAssets: money(built.balance.liquidAssets), interestBearingDebt: money(built.balance.interestBearingDebt), netCash: money(built.balance.netCash), debtRatio: built.balance.assets > 0 && built.balance.liabilities !== null ? round((built.balance.liabilities / built.balance.assets) * 100, 1) : null }
    : null;
  const notes = [`数据来自 SEC 的 XBRL 申报，币种 ${built.currency}，金额单位是亿${built.currency}`];
  if (built.ttm.method === "fy") notes.push("最新一期是年报，滚动十二个月值就是最新财年");
  else notes.push(`滚动十二个月值截至 ${built.ttm.end}，由上一财年全年加本财年年初至今减上年同期得到`);
  if (!timeline.some((item) => item.method !== "fy")) notes.push("SEC 数据里没有可用的季度数据，只有年度数据，常见于按 20-F 披露的外国公司");
  const CORE = ["revenue", "netIncome", "dilutedEps", "ocf", "capex", "assets", "liabilities", "equity"];
  const absent = built.missing.filter((key) => CORE.includes(key) && !built.derived.includes(key));
  if (absent.length) notes.push(`这家公司没有披露这些科目：${absent.map((key) => CONCEPT_LABELS[key]).join("、")}`);
  // 有这个科目，但最新一期年报里没有取到（公司中途换了标签，新标签没有覆盖早期，或者近年不再单独披露）
  const blank = built.annual[0] ? ["revenue", "netIncome", "ocf", "capex"].filter((key) => built.annual[0][key] === null && !absent.includes(key)) : [];
  if (blank.length) notes.push(`最新年报里没有取到这些科目：${blank.map((key) => CONCEPT_LABELS[key]).join("、")}`);
  if (num(built.balance?.interestBearingDebt) === null) notes.push("没有取到有息负债的科目，净现金与偿债指标缺失");
  // 年度表里推算出来了、最新一期却缺推算所需科目的，说明一声
  const derived = built.derived.map((key) => `${DERIVED_LABELS[key] ?? key}${(key === "liabilities" && built.balance && built.balance.liabilities === null) || (key === "dilutedEps" && built.ttm.dilutedEps === null) ? "（最新一期缺推算所需的科目，仍为空）" : ""}`);
  if (derived.length) notes.push(`这些科目没有单独披露，是推算的：${derived.join("；")}`);
  if (built.merged.length) notes.push(`这些科目的早期数据取自已停用的旧标签，新旧标签重叠期间数值一致：${built.merged.map((item) => `${CONCEPT_LABELS[item.key] ?? item.key}（${item.from.join("、")}）`).join("、")}`);
  if (brief) notes.push("这是精简版，完整的八年年度表请调用 stock_financials");
  return {
    secid: target.secid,
    code: target.code,
    name: built.entityName || target.name,
    market: "US",
    unit: `亿${built.currency}`,
    currency: built.currency,
    latestReportDate: built.ttm.end,
    annual: brief ? annual.slice(0, 5).map((row) => pickKeys(row, [...ANNUAL_BRIEF, "dilutedEps", "dilutedEpsYoY", "fcf"])) : annual,
    ttm,
    ytd,
    balance,
    quality,
    notes,
    _raw: built,
  };
}

export default [
  {
    name: "stock_financials",
    description: "取个股财务数据并整理好：近八年年度表（收入、归母净利润及同比、扣非、ROE、ROIC、毛利率、净利率、负债率、经营现金流、资本开支、自由现金流）、最近十二个单季、滚动十二个月值与同比、资产负债明细，以及按固定规则查出的会计质量红旗。A 股还给出主营构成和金融类公司的监管指标；美股数据来自 SEC 申报并说明缺失科目。",
    inputSchema: { type: "object", properties: { symbol: { type: "string", description: "股票代码或名称，例如 600519、00700、AAPL" }, brief: { type: "boolean", description: "只取精简版（最近五年年度、六个季度），默认 false" } }, required: ["symbol"] },
    async run(ctx, { symbol, brief }) {
      const target = await resolveTarget(ctx, symbol);
      const run = { CN: cnFinancials, HK: hkFinancials, US: usFinancials }[target.market];
      if (!run) throw new ToolError(`暂不支持 ${target.name} 所在市场的财务数据`);
      const result = await run(ctx, target, { brief: brief === true });
      const { _raw, ...rest } = result;
      return rest;
    },
  },
];
