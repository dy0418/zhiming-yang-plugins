// 估值：A 股取数据源的每日估值序列算历史分位；港股美股没有现成序列，用价格与已披露的盈利、净资产自己估一条。
import { ToolError } from "../errors.mjs";
import { datacenterWeb, flt } from "../em.mjs";
import { fxConverter } from "../fx.mjs";
import { addDays, num, round, todayUtc } from "../format.mjs";
import { historyStats, pricesAtPercentiles } from "../quant/valuationHistory.mjs";
import { continuousShares, splitEvents } from "../quant/stats.mjs";
import { hkFinancials, usFinancials } from "./financials.mjs";
import { getQuote, priceHistory, requireMarket, resolveTarget } from "./shared.mjs";

// A 股的估值行用 TRADE_DATE，港股美股的财报行用 REPORT_DATE
const dateOf = (row) => String(row.TRADE_DATE ?? row.REPORT_DATE ?? "").slice(0, 10);

/** A 股：数据源每个交易日都记了市盈率、市净率、市销率，直接拿来算分位。 */
export async function cnValuation(ctx, target) {
  const { rows } = await datacenterWeb(
    ctx.http,
    "RPT_VALUEANALYSIS_DET",
    { columns: "TRADE_DATE,CLOSE_PRICE,PE_TTM,PB_MRQ,PS_TTM,PCF_OCF_TTM", filter: flt(`(SECURITY_CODE="${target.code}")`), pageSize: 3000, sortColumns: "TRADE_DATE", ttlMs: 900_000 },
  );
  if (rows.length < 60) throw new ToolError(`${target.name} 的估值历史不足（只取到 ${rows.length} 个交易日），新股或长期停牌的股票算不出分位`);
  // 按日期从旧到新排好，不依赖接口的返回顺序
  const ascending = [...rows]
    .sort((a, b) => dateOf(a).localeCompare(dateOf(b)))
    .map((row) => ({ date: dateOf(row), close: num(row.CLOSE_PRICE), peTtm: num(row.PE_TTM), pb: num(row.PB_MRQ), ps: num(row.PS_TTM), pcfOcf: num(row.PCF_OCF_TTM) }));
  const current = await getQuote(ctx, target);
  const lastClose = ascending[ascending.length - 1].close;
  const price = current.price;
  const metrics = {};
  for (const key of ["peTtm", "pb", "ps", "pcfOcf"]) {
    const series = ascending.filter((row) => row[key] !== null).map((row) => ({ date: row.date, value: row[key] }));
    if (series.length < 60) continue;
    const stats = historyStats(series);
    // 序列停在最后一个交易日，行情是实时的，按价格比例把当前值换到现价口径
    stats.atPrice = stats.current !== null && lastClose > 0 && price > 0 ? round((stats.current * price) / lastClose) : null;
    stats.priceAt = pricesAtPercentiles({ current: stats.atPrice ?? stats.current, windows: stats.windows }, price);
    metrics[key] = stats;
  }
  return {
    secid: target.secid,
    code: target.code,
    name: target.name,
    market: "CN",
    method: "source",
    asOf: todayUtc(),
    price: round(price, current.decimals),
    ...metrics,
    notes: [
      "peTtm 是滚动市盈率，pb 是用最近一期净资产的市净率，ps 是滚动市销率，pcfOcf 是滚动经营现金流倍数；都取自数据源的每日估值",
      "percentile 是当前值在窗口内的分位，数字越小越便宜；positiveSharePct 是窗口内盈利交易日的占比；priceAt 是回到二成、五成、八成分位时的价格",
    ],
  };
}

// 港股的披露有滞后：期末到财报公布之间，市场看到的还是上一期的数字。
// 按期末月份给保守的可用日期：一季度末 46 天、半年末 63 天、三季度末 47 天、年末 91 天，其余月份按 60 天。
const HK_LAG = { "03-31": 46, "06-30": 63, "09-30": 47, "12-31": 91 };

/** 这一期港股财报最早能被市场看到的日期。 */
export function hkAvailableDate(periodEnd) {
  return addDays(periodEnd, HK_LAG[String(periodEnd).slice(5)] ?? 60);
}

/** 按可用日期升序的时间线，取不晚于某一天的最新一条。调用时日期必须递增。 */
function stepper(list) {
  let index = -1;
  return (date) => {
    while (index + 1 < list.length && list[index + 1].from <= date) index += 1;
    return index >= 0 ? list[index].value : null;
  };
}

/** fx 给出某一天一单位报表币种等于多少交易币种，报表币种就是交易币种时不传。 */
function estimate(prices, { profit, book, shares, splits = [], fx = () => 1 }) {
  const nextProfit = stepper(profit);
  const nextBook = stepper(book);
  const pe = [];
  const pb = [];
  let shareIndex = -1;
  let splitIndex = 0;
  let pendingSplit = 1;
  for (const row of prices) {
    // 拆股之后价格立刻按新股数计，股本却要等下一份申报才更新：这段时间把上一份股数乘上拆股比例
    while (splitIndex < splits.length && splits[splitIndex].date <= row.date) {
      pendingSplit *= splits[splitIndex].ratio;
      splitIndex += 1;
    }
    while (shareIndex + 1 < shares.length && shares[shareIndex + 1].from <= row.date) {
      shareIndex += 1;
      pendingSplit = 1;
    }
    const count = shareIndex >= 0 ? shares[shareIndex].value * pendingSplit : null;
    if (!(count > 0)) continue;
    const rate = fx(row.date);
    const profitValue = nextProfit(row.date);
    // 亏损期记成负的市盈率，分位计算时会被排除，但计入亏损交易日占比
    pe.push({ date: row.date, value: profitValue === null ? null : (row.close * count) / (profitValue * rate) });
    const bookValue = nextBook(row.date);
    pb.push({ date: row.date, value: bookValue !== null && bookValue > 0 ? (row.close * count) / (bookValue * rate) : null });
  }
  return { pe, pb };
}

/** 港股：用价格乘总股本，除以当时已披露的滚动净利润与归母净资产。 */
export async function hkValuation(ctx, target, financials) {
  const fin = financials ?? (await hkFinancials(ctx, target, { brief: true }));
  const { rows, ttmAt } = fin._raw;
  const fx = await fxConverter(ctx, { from: fin.currency, to: "HKD", years: 10 });
  if (fx === null) throw new ToolError(`${target.name} 的报表币种是 ${fin.currency}，取不到对港元的汇率，无法估算估值分位`);
  const profit = rows
    .map((row, index) => ({ from: hkAvailableDate(dateOf(row)), value: ttmAt(row, index, "HOLDER_PROFIT", "HOLDER_PROFIT_SQ") }))
    .filter((item) => item.value !== null)
    .sort((a, b) => a.from.localeCompare(b.from));
  const book = rows
    .map((row) => ({ from: hkAvailableDate(dateOf(row)), value: num(row.TOTAL_PARENT_EQUITY) }))
    .filter((item) => item.value !== null)
    .sort((a, b) => a.from.localeCompare(b.from));
  const shares = num(rows[0].ISSUED_COMMON_SHARES);
  if (!profit.length || !book.length || !(shares > 0)) throw new ToolError(`${target.name} 的盈利或净资产数据不足，无法估算估值分位`);
  const { raw } = await priceHistory(ctx, target.secid, { years: 10 });
  const series = estimate(raw.filter((row) => row.close > 0), { profit, book, shares: [{ from: "1900-01-01", value: shares }], fx });
  const current = await getQuote(ctx, target);
  const price = current.price;
  const lastClose = raw[raw.length - 1]?.close;
  // 序列停在最后一个交易日，行情可能是盘中的实时价，按比例换到现价口径
  const build = (list) => {
    const stats = historyStats(list.filter((item) => item.value !== null));
    stats.atPrice = stats.current !== null && lastClose > 0 && price > 0 ? round((stats.current * price) / lastClose) : stats.current;
    stats.priceAt = pricesAtPercentiles({ current: stats.atPrice, windows: stats.windows }, price);
    return stats;
  };
  return {
    secid: target.secid,
    code: target.code,
    name: target.name,
    market: "HK",
    method: "estimated",
    asOf: todayUtc(),
    price: round(price, current.decimals),
    peTtm: build(series.pe),
    pb: build(series.pb),
    notes: [
      "这是估算序列：每日价格乘最新总股本，除以当时已经披露的滚动十二个月归母净利润与归母净资产",
      `财报按期末月份统一延后 46 到 91 天才视为可用，实际披露日可能更早或更晚${fin.currency === "HKD" ? "" : `；报表币种是 ${fin.currency}，按当日汇率折成港元`}`,
      "percentile 是当前值在窗口内的分位，数字越小越便宜；priceAt 是回到二成、五成、八成分位时的价格",
    ],
  };
}

/**
 * 美股：SEC 的申报数据带申报日，可以按市场真正看到的日期逐日回算。
 * 报表币种不是美元的（按 20-F 披露的中概股和外国公司）按当日汇率折成美元；取不到汇率的币种不给分位。
 */
export async function usValuation(ctx, target, financials) {
  const fin = financials ?? (await usFinancials(ctx, target, { brief: true }));
  const built = fin._raw;
  const fx = await fxConverter(ctx, { from: built.currency, to: "USD", years: 10 });
  if (fx === null) throw new ToolError(`${target.name} 的 SEC 报表币种是 ${built.currency}，取不到对美元的汇率，无法估算估值分位，请用 stock_valuation_model 手动估算`);
  const current = await getQuote(ctx, target);
  const { raw, adj } = await priceHistory(ctx, target.secid, { years: 10 });
  const byFiled = (list, pick) => [...list].sort((a, b) => String(a.filed).localeCompare(String(b.filed))).map((item) => ({ from: item.filed, value: pick(item) }));
  const filed = built.timelines.sharesOut.length ? byFiled(built.timelines.sharesOut, (item) => item.value) : [];
  const splits = splitEvents(raw, adj);
  const { rows: shareRows, basisChanges } = continuousShares(filed, splits);
  const latestFiled = shareRows.at(-1)?.value;
  // 一份存托凭证可以对应几股普通股：行情价是每份凭证的美元价，申报的股数是普通股数，直接相乘市值会放大。
  // 所以用数据源的总市值除以现价得到现在有多少个「价格单位」，再按申报股数的相对变化往前推。
  const unitsNow = current.marketCap > 0 && current.price > 0 && latestFiled > 0 ? current.marketCap / current.price : null;
  const shares = shareRows.length
    ? shareRows.map((item) => ({ from: item.from, value: unitsNow > 0 ? (item.value * unitsNow) / latestFiled : item.value }))
    : current.shares > 0
      ? [{ from: "1900-01-01", value: current.shares }]
      : [];
  const series = estimate(raw.filter((row) => row.close > 0), {
    profit: byFiled(built.timelines.netIncomeTtm, (item) => item.value),
    book: byFiled(built.timelines.equity, (item) => item.value),
    shares,
    splits,
    fx,
  });
  const price = current.price;
  const lastClose = raw[raw.length - 1]?.close;
  const build = (list) => {
    const stats = historyStats(list.filter((item) => item.value !== null));
    stats.atPrice = stats.current !== null && lastClose > 0 && price > 0 ? round((stats.current * price) / lastClose) : stats.current;
    stats.priceAt = pricesAtPercentiles({ current: stats.atPrice, windows: stats.windows }, price);
    return stats;
  };
  const pe = build(series.pe);
  const notes = [
    "这是估算序列：每日价格乘当时已披露的股本，除以按第一次披露日生效的滚动十二个月归母净利润与归母净资产",
    splits.length ? `期间识别到 ${splits.length} 次拆股或并股，已按比例修正到下一份股本披露之前` : "期间没有拆股并股",
    "percentile 是当前值在窗口内的分位，数字越小越便宜；priceAt 是回到二成、五成、八成分位时的价格",
  ];
  if (basisChanges) notes.push(`申报股数的口径变过 ${basisChanges} 次，历史股数已按比例拉齐`);
  if (built.currency !== "USD") notes.push(`报表币种是 ${built.currency}，按当日汇率折成美元`);
  // 只有年度数据的公司（按 20-F 披露）滚动值最长可以旧将近一年
  if (!built.timelines.netIncomeTtm.some((item) => item.method !== "fy")) notes.push(`SEC 里只有年报数据（常见于按 20-F 披露的公司），滚动值截至 ${built.ttm.end}，可能比数据源采用的季报旧`);
  // 数据源自己也算滚动市盈率，两边差得多时提示对不上，让人去核对财报
  const sourcePe = current.peTtm > 0 ? current.peTtm : null;
  if (sourcePe !== null && pe.current > 0 && Math.abs(pe.current / sourcePe - 1) > 0.1) notes.push(`数据源给出的滚动市盈率是 ${sourcePe}，这里估算是 ${pe.current}，差了一成以上，多半是财报期次或口径不同，请对照公司财报`);
  return {
    secid: target.secid,
    code: target.code,
    name: target.name,
    market: "US",
    method: "estimated",
    asOf: todayUtc(),
    price: round(price, current.decimals),
    peTtm: pe,
    pb: build(series.pb),
    source: { peTtm: sourcePe, pb: current.pb > 0 ? current.pb : null },
    notes,
  };
}

export default [
  {
    name: "stock_valuation",
    description: "取个股的估值与历史分位：滚动市盈率、市净率（A 股另有市销率与经营现金流倍数）的当前值，近三年、五年、十年的中位数、区间与当前分位，以及回到二成、五成、八成分位对应的价格。A 股用数据源的每日估值；港股美股按已披露的盈利和净资产逐日估算，结果里会注明。",
    inputSchema: { type: "object", properties: { symbol: { type: "string", description: "股票代码或名称" } }, required: ["symbol"] },
    async run(ctx, { symbol }) {
      const target = await resolveTarget(ctx, symbol);
      requireMarket(target, ["CN", "HK", "US"], "估值分位");
      return { CN: cnValuation, HK: hkValuation, US: usValuation }[target.market](ctx, target);
    },
  },
];
