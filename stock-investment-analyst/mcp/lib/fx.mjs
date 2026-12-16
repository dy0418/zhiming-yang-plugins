// 汇率：报表币种和交易币种不同时（在美上市的中概股和外国公司、用人民币或美元记账的港股公司），
// 把盈利和净资产按当天的汇率折成交易币种再估值，否则市盈率、市净率会差出一个汇率的倍数。
import { kline, quote as emQuote } from "./em.mjs";
import { addDays, todayUtc } from "./format.mjs";

// 人民币用离岸价；其余币种都是「一美元换多少该货币」的报价
const USD_PAIR = { CNY: "133.USDCNH" };

/** 某币种对美元的行情代码。拿不到的币种返回 null。 */
export function usdPairSecid(code) {
  return USD_PAIR[code] ?? (/^[A-Z]{3}$/.test(String(code ?? "")) ? `119.USD${code}` : null);
}

/**
 * 某币种对美元的日线汇率：[{ date, rate }]，rate 是一美元换多少该币种，按日期升序，最后一条是当前报价。
 * 这个币种取不到报价时返回 null。
 */
export async function usdRateHistory(ctx, code, { years = 10 } = {}) {
  if (code === "USD") return [{ date: "0000-00-00", rate: 1 }];
  const secid = usdPairSecid(code);
  if (!secid) return null;
  let current = null;
  try {
    current = await emQuote(ctx.http, secid, 3_600_000);
  } catch {
    // 汇率取不到按没有汇率处理，由调用方给出明确的说明
    current = null;
  }
  if (!current || !(current.price > 0)) return null;
  const beg = addDays(todayUtc(), -Math.round(years * 365.25) - 15).replace(/-/g, "");
  let rows = [];
  try {
    rows = (await kline(ctx.http, secid, { beg, ttlMs: 3_600_000 })).rows;
  } catch {
    rows = [];
  }
  const rates = rows.filter((row) => row.close > 0).map((row) => ({ date: row.date, rate: row.close }));
  // 日线停在最后一个交易日，当前报价接在后面；取不到日线时全程用当前汇率
  rates.push({ date: todayUtc(), rate: current.price });
  return rates;
}

/** 按日期升序的时间线，取不晚于某一天的最新一条；早于第一条的日期用第一条。调用时日期必须递增。 */
function rateStepper(list) {
  let index = -1;
  return (date) => {
    while (index + 1 < list.length && list[index + 1].date <= date) index += 1;
    return list[index >= 0 ? index : 0].rate;
  };
}

/**
 * 报表币种换成交易币种（港元或美元）的逐日乘数：返回的函数给出某一天一单位报表币种等于多少交易币种。
 * 两个币种相同就恒等于一。报表币种或交易币种取不到汇率时返回 null。
 */
export async function fxConverter(ctx, { from, to, years = 10 }) {
  if (from === to) return () => 1;
  const [toRates, fromRates] = await Promise.all([usdRateHistory(ctx, to, { years }), usdRateHistory(ctx, from, { years })]);
  if (!toRates || !fromRates) return null;
  const rateTo = rateStepper(toRates);
  const rateFrom = rateStepper(fromRates);
  // 一单位报表币种值多少美元是一美元的报表币种价的倒数，再乘上一美元的交易币种价
  return (date) => rateTo(date) / rateFrom(date);
}
