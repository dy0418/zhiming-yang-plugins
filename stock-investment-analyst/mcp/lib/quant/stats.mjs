// 价格序列的统计：区间收益、分年收益、回撤、波动率、均线、摆动高低点、相对强弱与贝塔。全部是纯函数。
// 收益一律用复权后的收盘价算；均线、高低点、支撑压力用不复权价，才是投资者看到的价位。
import { annualized, daysBetween, mean, median, round, stdev } from "../format.mjs";

const WINDOWS = [
  { key: "1w", bars: 5 },
  { key: "1m", bars: 21 },
  { key: "3m", bars: 63 },
  { key: "6m", bars: 126 },
  { key: "ytd", bars: 0 },
  { key: "1y", bars: 250 },
  { key: "3y", bars: 750 },
  { key: "5y", bars: 1250 },
  { key: "10y", bars: 2500 },
];
const TRADING_DAYS = { "1w": 5, "1m": 21, "3m": 63, "6m": 126, "1y": 250, "3y": 750, "5y": 1250, "10y": 2500 };

/** 去掉收盘价非正的行：前复权价在累计分红很大会变成负数，算收益没有意义。 */
export const closesOf = (rows) => rows.filter((row) => row.close > 0).map((row) => ({ date: row.date, close: row.close }));

/** 各区间收益：总收益与折年收益，数据不够一个区间时不出这一项。 */
export function windowReturns(rows) {
  const out = {};
  const last = rows[rows.length - 1];
  if (!last) return out;
  for (const { key, bars } of WINDOWS) {
    let base = null;
    if (key === "ytd") {
      const year = last.date.slice(0, 4);
      base = rows.filter((row) => row.date.slice(0, 4) !== year).pop() ?? null;
    } else base = rows.length > bars ? rows[rows.length - 1 - bars] : null;
    if (!base) continue;
    const days = daysBetween(base.date, last.date);
    out[key] = {
      totalPct: round((last.close / base.close - 1) * 100),
      annualPct: days >= 90 ? annualized(base.close, last.close, days) : null,
      from: base.date,
    };
  }
  return out;
}

/** 分年收益。数据里第一年没有上一年收盘做基数，用当年第一个收盘价，标 complete 为 false。 */
export function returnsByYear(rows) {
  const out = [];
  let current = null;
  for (const row of rows) {
    const year = row.date.slice(0, 4);
    if (!current || current.year !== year) {
      current = { year, base: out.length ? out[out.length - 1].lastClose : null, firstClose: row.close, lastClose: row.close, complete: out.length > 0 };
      out.push(current);
    }
    current.lastClose = row.close;
  }
  return out.map(({ year, base, firstClose, lastClose, complete }) => {
    const start = complete ? base : firstClose;
    return { year, returnPct: start > 0 ? round((lastClose / start - 1) * 100) : null, complete };
  });
}

/** 回撤：当前回撤（相对区间内高点）、最大回撤及其高点、低点与修复日期。 */
export function drawdown(rows) {
  if (rows.length < 2) return null;
  let peak = rows[0];
  let worst = null;
  for (const row of rows) {
    if (row.close > peak.close) peak = row;
    const value = row.close / peak.close - 1;
    if (!worst || value < worst.value) worst = { value, peak, trough: row, recoveredDate: null };
    else if (!worst.recoveredDate && row.close >= worst.peak.close) worst.recoveredDate = row.date;
  }
  const last = rows[rows.length - 1];
  return {
    currentPct: round((last.close / peak.close - 1) * 100),
    currentPeakDate: peak.date,
    maxPct: round(worst.value * 100),
    maxPeakDate: worst.peak.date,
    maxTroughDate: worst.trough.date,
    recoveredDate: worst.recoveredDate,
  };
}

/** 年化波动率：最近 bars 根的日对数收益标准差乘根号 252。 */
export function volatility(rows, bars = 250) {
  const closes = rows.slice(-bars - 1).map((row) => row.close);
  const returns = closes.slice(1).map((close, i) => Math.log(close / closes[i]));
  // 两三个样本算出的波动率没有意义，至少要十个交易日
  if (returns.length < 10) return null;
  const sd = stdev(returns);
  return sd === null ? null : { dailyPct: round(sd * 100), annualPct: round(sd * Math.sqrt(252) * 100) };
}

/** 最近一年的单日最大跌幅与幅度最大的五日跌幅。 */
export function worstMoves(rows, bars = 250) {
  const slice = rows.slice(-bars);
  let worstDay = null;
  let worstWeek = null;
  for (let i = 1; i < slice.length; i += 1) {
    const daily = slice[i].close / slice[i - 1].close - 1;
    if (!worstDay || daily < worstDay.pct) worstDay = { date: slice[i].date, pct: daily };
    if (i >= 5) {
      const weekly = slice[i].close / slice[i - 5].close - 1;
      if (!worstWeek || weekly < worstWeek.pct) worstWeek = { date: slice[i].date, pct: weekly };
    }
  }
  return {
    worstDay: worstDay ? { date: worstDay.date, pct: round(worstDay.pct * 100) } : null,
    worst5Day: worstWeek ? { date: worstWeek.date, pct: round(worstWeek.pct * 100) } : null,
  };
}

/** 简单移动均线与现价偏离幅度。digits 是价格的小数位。 */
export function movingAverages(rows, periods = [5, 10, 20, 60, 120, 250], digits = 2) {
  const last = rows[rows.length - 1];
  const out = {};
  for (const period of periods) {
    if (rows.length < period) continue;
    const value = mean(rows.slice(-period).map((row) => row.close));
    out[`ma${period}`] = { value: round(value, digits), diffPct: round((last.close / value - 1) * 100) };
  }
  return out;
}

/** 相对强弱指标，用简单平均法。 */
export function rsi(rows, period = 14) {
  const closes = rows.slice(-(period + 1)).map((row) => row.close);
  if (closes.length < period + 1) return null;
  let gain = 0;
  let loss = 0;
  for (let i = 1; i < closes.length; i += 1) {
    const change = closes[i] - closes[i - 1];
    if (change > 0) gain += change;
    else loss -= change;
  }
  return loss === 0 ? 100 : round(100 - 100 / (1 + gain / loss));
}

/** 区间最高价、最低价及出现日期，用不复权价。 */
export function rangeHighLow(rows, bars = 250) {
  const slice = rows.slice(-bars);
  if (!slice.length) return null;  const high = slice.reduce((best, row) => (row.high >= best.high ? row : best));
  const low = slice.reduce((best, row) => (row.low <= best.low ? row : best));
  return { high: high.high, highDate: high.date, low: low.low, lowDate: low.date };
}

/**
 * 摆动高低点：左右各 k 根 K 线都没有更高价的是摆动高点，没有更低价的是摆动低点。
 * 现价上方最近的三个摆动高点是阻力，下方最近的三个摆动低点是支撑。
 */
export function swingLevels(rows, { lookback = 120, k = 5 } = {}) {
  const slice = rows.slice(-lookback);
  const last = slice[slice.length - 1];
  if (!last || slice.length < 2 * k + 1) return null;
  const highs = [];
  const lows = [];
  for (let i = k; i < slice.length - k; i += 1) {
    const row = slice[i];
    let isHigh = true;
    let isLow = true;
    for (let j = 1; j <= k; j += 1) {
      if (slice[i - j].high >= row.high || slice[i + j].high > row.high) isHigh = false;
      if (slice[i - j].low <= row.low || slice[i + j].low < row.low) isLow = false;
    }
    if (isHigh) highs.push(row);
    if (isLow) lows.push(row);
  }
  return {
    price: last.close,
    resistance: highs.filter((row) => row.high >= last.close).sort((a, b) => a.high - b.high).slice(0, 3).map((row) => ({ price: row.high, date: row.date })),
    support: lows.filter((row) => row.low <= last.close).sort((a, b) => b.low - a.low).slice(0, 3).map((row) => ({ price: row.low, date: row.date })),
  };
}

/** 两条序列按日期对齐后算区间收益，单位是百分数。 */
function pairedReturn(pairs, bars) {
  if (pairs.length <= bars) return null;
  const [first] = pairs[pairs.length - 1 - bars];
  const [last] = pairs[pairs.length - 1];
  return round((last.close / first.close - 1) * 100);
}

/**
 * 相对基准：各区间个股与基准的收益、超额收益，以及最近 250 个交易日的贝塔与相关系数。两条序列都要复权。
 */
export function relativeStats(stockRows, benchRows) {
  const benchByDate = new Map(benchRows.map((row) => [row.date, row]));
  const pairs = stockRows.map((row) => [row, benchByDate.get(row.date)]).filter(([, bench]) => bench);
  if (pairs.length < 30) return null;
  const excess = {};
  const bench = {};
  for (const key of ["1m", "3m", "6m", "1y"]) {
    const bars = TRADING_DAYS[key];
    const stockReturn = pairedReturn(pairs, bars);
    const benchReturn = pairedReturn(pairs.map(([, row]) => [row]), bars);
    if (stockReturn === null || benchReturn === null) continue;
    bench[key] = benchReturn;
    excess[key] = round(stockReturn - benchReturn);
  }
  // 单看最近一年的贝塔容易被轮动行情带偏，同时给一个约三年的窗口
  const fit = (bars) => {
    const length = Math.min(bars, pairs.length - 1);
    if (length < 60) return null;
    const stock = [];
    const index = [];
    for (let i = pairs.length - length; i < pairs.length; i += 1) {
      stock.push(Math.log(pairs[i][0].close / pairs[i - 1][0].close));
      index.push(Math.log(pairs[i][1].close / pairs[i - 1][1].close));
    }
    const meanStock = mean(stock);
    const meanIndex = mean(index);
    let cov = 0;
    let variance = 0;
    for (let i = 0; i < stock.length; i += 1) {
      cov += (stock[i] - meanStock) * (index[i] - meanIndex);
      variance += (index[i] - meanIndex) ** 2;
    }
    const varianceStock = stock.reduce((sum, value) => sum + (value - meanStock) ** 2, 0);
    return { days: length, beta: variance > 0 ? round(cov / variance) : null, correlation: variance > 0 && varianceStock > 0 ? round(cov / Math.sqrt(variance * varianceStock)) : null };
  };
  const short = fit(250);
  return {
    pairs: pairs.length,
    benchReturns: bench,
    excessReturns: excess,
    beta: short?.beta ?? null,
    correlation: short?.correlation ?? null,
    beta3y: fit(750),
  };
}

/**
 * 找出拆股并股的日子：不复权价与后复权价的比值在除权日会跳变，现金分红的跳变很小，拆股并股的跳变很大。
 * 返回按日期升序的 [{ date, ratio }]，ratio 大于 1 是拆股，小于 1 是并股。
 */
export function splitEvents(raw, adj) {
  const adjustedOf = new Map(adj.map((row) => [row.date, row.close]));
  const events = [];
  let previous = null;
  for (const row of raw) {
    const adjusted = adjustedOf.get(row.date);
    if (previous && adjusted > 0 && row.close > 0) {
      const factor = adjusted / previous.adjusted / (row.close / previous.close);
      if (Math.abs(factor - 1) > 0.04) events.push({ date: row.date, ratio: factor });
    }
    previous = adjusted > 0 && row.close > 0 ? { close: row.close, adjusted } : null;
  }
  return events;
}

/** 把 K 线整理成统一的统计结果。raw 是不复权日线，adj 是复权日线，benchAdj 是基准的复权日线。 */
export function priceStats({ raw, adj, benchAdj, lookbackDays = 3650, minBars = 60 }) {
  const closes = closesOf(adj);
  // 不复权的完整 K 线：均线只用收盘价，高低点与摆动点位要用最高价最低价
  const rawRows = raw.filter((row) => row.close > 0);
  const rawCloses = closesOf(raw);
  const last = rawCloses[rawCloses.length - 1];
  if (!last) return null;
  const digits = last.close < 10 ? 3 : 2;
  const draw = {};
  for (const [key, days] of [["1y", 365], ["3y", 1095], ["5y", 1825], ["10y", 3650]]) {
    const slice = closes.filter((row) => row.date >= sinceDate(last.date, days));
    if (slice.length >= minBars) draw[key] = drawdown(slice);
  }
  draw.all = drawdown(closes.filter((row) => row.date >= sinceDate(last.date, lookbackDays)));
  return {
    last: { date: last.date, close: round(last.close, digits) },
    firstDate: closes[0]?.date ?? null,
    bars: closes.length,
    returns: windowReturns(closes),
    // 数据不是停在年末时，最后一个年份只是年初至今
    byYear: returnsByYear(closes).map((row, index, all) => (index === all.length - 1 && !last.date.endsWith("12-31") ? { ...row, partial: true } : row)),
    drawdowns: draw,
    volatility: { d20: volatility(closes, 20), d60: volatility(closes, 60), d250: volatility(closes, 250) },
    worstMoves: worstMoves(closes),
    movingAverages: movingAverages(rawCloses, undefined, digits),
    rsi14: rsi(closes),
    high52w: rangeHighLow(rawRows, 250),
    swings: swingLevels(rawRows, { lookback: 120 }),
    relative: benchAdj?.length ? relativeStats(closes, closesOf(benchAdj)) : null,
  };
}

export function sinceDate(date, days) {
  return new Date(Date.parse(`${date}T00:00:00Z`) - days * 86_400_000).toISOString().slice(0, 10);
}

/** 完整年度收益的中位数与为负的年数，给长周期稳定性一个直观数字。只统计走完的年份。 */
export function yearSummary(byYear) {
  const complete = byYear.filter((row) => row.complete && !row.partial && row.returnPct !== null).map((row) => row.returnPct);
  return {
    years: complete.length,
    medianPct: median(complete),
    negativeYears: complete.filter((value) => value < 0).length,
    bestPct: complete.length ? Math.max(...complete) : null,
    worstPct: complete.length ? Math.min(...complete) : null,
  };
}
