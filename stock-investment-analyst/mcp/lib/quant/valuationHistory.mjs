// 估值序列的历史分位：现值处在历史什么位置，以及回到某个分位对应的价格。
import { addDays, mean, median, num, percentileRank, round, todayUtc } from "../format.mjs";

export const WINDOWS = [
  ["3y", 1096],
  ["5y", 1827],
  ["10y", 3653],
];

/** 分位数，p 是 0 到 100。 */
export function quantile(values, p) {
  const list = values.filter((value) => num(value) !== null).map(Number).sort((a, b) => a - b);
  if (!list.length) return null;
  return list[Math.min(list.length - 1, Math.floor((p / 100) * list.length))];
}

/**
 * rows 是按日期升序的 [{ date, value }]。
 * 只用正的观察值算分位：亏损期的市盈率为负，和盈利期不在同一个尺度上，亏损期的占比单独给出。
 */
export function historyStats(rows, { today = todayUtc(), minSamples = 60 } = {}) {
  const last = rows[rows.length - 1];
  const current = num(last?.value);
  const windows = {};
  for (const [name, days] of [...WINDOWS, ["all", 100000]]) {
    const slice = rows.filter((row) => row.date >= addDays(today, -days));
    const positive = slice.map((row) => row.value).filter((value) => value > 0);
    if (positive.length < minSamples) continue;
    windows[name] = {
      from: slice[0].date,
      days: slice.length,
      positiveSharePct: round((positive.length / slice.length) * 100, 1),
      median: round(median(positive)),
      mean: round(mean(positive)),
      min: round(Math.min(...positive)),
      max: round(Math.max(...positive)),
      p20: round(quantile(positive, 20)),
      p50: round(quantile(positive, 50)),
      p80: round(quantile(positive, 80)),
      percentile: current !== null && current > 0 ? percentileRank(positive, current) : null,
    };
  }
  return { current: current === null ? null : round(current), date: last?.date ?? null, windows };
}

/** 各窗口回到二成、五成、八成分位时的价格：现价乘以该分位值与当前值的比。当前值不是正数时算不了。 */
export function pricesAtPercentiles({ current, windows }, price) {
  if (!(num(current) > 0) || !(num(price) > 0)) return null;
  return Object.fromEntries(
    Object.entries(windows).map(([name, window]) => [name, Object.fromEntries([20, 50, 80].map((p) => [`p${p}`, round((price * window[`p${p}`]) / current)]))]),
  );
}
