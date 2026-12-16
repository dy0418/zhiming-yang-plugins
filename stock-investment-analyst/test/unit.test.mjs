// 计算层的单元测试：数值整理、价格统计、估值模型、估值分位、评分卡、仓位、财务质量、SEC 数据整理。
// 全部离线，用手造的序列和报表，期望值是手算出来的。
import test from "node:test";
import assert from "node:assert/strict";
import { addDays, annualized, daysBetween, growth, localTime, median, num, percentileRank, round, roundPrice, stdev, yi } from "../mcp/lib/format.mjs";
import { aBoard, classify, limitPrices, parseDirect } from "../mcp/lib/identity.mjs";
import { closesOf, continuousShares, drawdown, movingAverages, priceStats, rangeHighLow, relativeStats, returnsByYear, rsi, sinceDate, splitEvents, swingLevels, volatility, windowReturns, yearSummary } from "../mcp/lib/quant/stats.mjs";
import { dcf, dcfSensitivity, ddm, impliedReturn, justifiedPb, kelly, marginOfSafety, multipleValuation, reverseDcf, scenarioExpectation, stagedFlows } from "../mcp/lib/quant/valuation.mjs";
import { historyStats, pricesAtPercentiles, quantile } from "../mcp/lib/quant/valuationHistory.mjs";
import { DIMENSIONS, autoScores, finalizeScorecard } from "../mcp/lib/quant/scorecard.mjs";
import { DEFAULT_COSTS, positionPlan, roundLot, tradeCosts } from "../mcp/lib/quant/sizing.mjs";
import { cnQuality, seriesQuality, singleQuarters, ttmValue } from "../mcp/lib/quant/quality.mjs";
import { CONCEPTS, annualSeries, buildFundamentals, daysApart, pickSeries, shiftMonths, ttmSeries } from "../mcp/lib/quant/xbrl.mjs";

const series = (count, step = 1, start = "2024-01-01", price = (i) => 100 * 1.001 ** i) =>
  Array.from({ length: count }, (_, i) => ({ date: addDays(start, i * step), close: round(price(i), 6), high: round(price(i) * 1.01, 6), low: round(price(i) * 0.99, 6) }));

test("num 把各种缺失形态统一成 null", () => {
  assert.equal(num("1,234.5"), 1234.5);
  assert.equal(num("-"), null);
  assert.equal(num("--"), null);
  assert.equal(num(""), null);
  assert.equal(num(null), null);
  assert.equal(num(undefined), null);
  assert.equal(num(NaN), null);
  assert.equal(num(Infinity), null);
  assert.equal(num("abc"), null);
});

test("增速的基期不大于 0 时没有意义", () => {
  assert.equal(growth(120, 100), 20);
  assert.equal(growth(80, 100), -20);
  assert.equal(growth(100, -5), null);
  assert.equal(growth(100, 0), null);
  assert.equal(growth(100, null), null);
  assert.equal(growth(100, undefined), null);
});

test("折年收益按日历天数算", () => {
  assert.equal(annualized(100, 200, 365.25), 100);
  assert.equal(annualized(100, 100, 365.25), 0);
  assert.equal(annualized(100, 200, 0), null);
  assert.equal(annualized(0, 200, 100), null);
  assert.equal(annualized(-1, 200, 100), null);
});

test("百分位、中位数、标准差", () => {
  assert.equal(percentileRank([1, 2, 3, 4], 3), 50);
  assert.equal(percentileRank([1, 2, 3, 4], 5), 100);
  assert.equal(percentileRank([], 3), null);
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([4, 1, 2, 3]), 2.5);
  assert.equal(median([]), null);
  assert.equal(stdev([5, 5, 5]), 0);
  assert.equal(round(stdev([2, 4, 4, 4, 5, 5, 7, 9]), 4), 2.1381);
  assert.equal(stdev([1]), null);
  assert.equal(yi(1.5e8), 1.5);
  assert.equal(yi(null), null);
});

test("价格取整与日期", () => {
  assert.equal(roundPrice(1525.52 * 1.1), 1678.07);
  assert.equal(roundPrice(1525.52 * 0.9), 1372.97);
  assert.equal(round(2.3456), 2.35);
  // 1.005 在二进制里略小于它本身，直接四舍五入会落到 1.00
  assert.equal(roundPrice(1.005), 1.01);
  assert.equal(roundPrice(8.93 * 1.1), 9.82);
  assert.equal(round(null), null);
  assert.equal(addDays("2024-03-01", -1), "2024-02-29");
  assert.equal(daysBetween("2026-01-01", "2026-12-31"), 364);
  assert.equal(localTime(1796976706, "Asia/Shanghai"), "2026-12-11 16:11");
  assert.equal(localTime(1796976706, "America/New_York"), "2026-12-11 03:11");
  assert.equal(localTime(null, "Asia/Shanghai"), null);
});

test("常见写法直接换成 secid，美股交给搜索", () => {
  assert.equal(parseDirect("600519"), "1.600519");
  assert.equal(parseDirect(" 000858 "), "0.000858");
  assert.equal(parseDirect("SH600519"), "1.600519");
  assert.equal(parseDirect("sz000858"), "0.000858");
  assert.equal(parseDirect("600519.SH"), "1.600519");
  assert.equal(parseDirect("000858.SZ"), "0.000858");
  assert.equal(parseDirect("00700"), "116.00700");
  assert.equal(parseDirect("700"), "116.00700");
  assert.equal(parseDirect("5"), "116.00005");
  assert.equal(parseDirect("700.HK"), "116.00700");
  assert.equal(parseDirect("hk00700"), "116.00700");
  assert.equal(parseDirect("1.600519"), "1.600519");
  assert.equal(parseDirect("116.00700"), "116.00700");
  assert.equal(parseDirect("920113"), "0.920113");
  assert.equal(parseDirect("688981"), "1.688981");
  assert.equal(parseDirect("AAPL"), null);
  assert.equal(parseDirect(""), null);
});

test("板块规则与涨跌停价", () => {
  assert.deepEqual(aBoard("688981"), { board: "科创板", limitPct: 20, lot: 200, step: 1, st: false });
  assert.deepEqual(aBoard("300750"), { board: "创业板", limitPct: 20, lot: 100, step: 100, st: false });
  assert.equal(aBoard("002594").limitPct, 10);
  assert.deepEqual(aBoard("688066", "*ST航图"), { board: "科创板", limitPct: 20, lot: 200, step: 1, st: true });
  assert.equal(aBoard("600180", "*ST瑞茂").limitPct, 5);
  assert.equal(aBoard("600180", "*ST瑞茂").board, "风险警示板");
  assert.deepEqual(aBoard("920113"), { board: "北交所", limitPct: 30, lot: 100, step: 1, st: false });
  assert.equal(aBoard("900901").board, "B股");
  assert.deepEqual(limitPrices(1525.52, aBoard("600519")), { limitUp: 1678.07, limitDown: 1372.97, limitPct: 10 });
  assert.equal(limitPrices(0, aBoard("600519")), null);
});

test("由搜索结果判断标的市场与类型；没有分类信息时不猜", () => {
  assert.deepEqual(classify("1.600519", { Classify: "AStock", SecurityTypeName: "沪A" }), { kind: "stock", market: "CN" });
  assert.deepEqual(classify("0.920113", { Classify: "NEEQ", SecurityTypeName: "京A" }), { kind: "stock", market: "CN" });
  assert.deepEqual(classify("116.00700", { Classify: "HK", SecurityTypeName: "港股" }), { kind: "stock", market: "HK" });
  assert.deepEqual(classify("106.BABA", { Classify: "UsStock", SecurityTypeName: "美股" }), { kind: "stock", market: "US" });
  assert.equal(classify("100.HSI", { Classify: "HK", SecurityTypeName: "指数", Name: "恒生指数" }).kind, "index");
  assert.equal(classify("100.HSI", { Classify: "HK", SecurityTypeName: "指数", Name: "恒生指数" }).market, "HK");
  assert.equal(classify("1.000300", { Classify: "Index", SecurityTypeName: "指数" }).market, "CN");
  assert.equal(classify("100.SPX", { Classify: "UniversalIndex", SecurityTypeName: "指数" }).market, "US");
  assert.equal(classify("100.SPX", { Classify: "UniversalIndex", SecurityTypeName: "指数" }).kind, "index");
  assert.equal(classify("150.009988", { Classify: "OTCFUND" }).kind, "other");
  assert.equal(classify("1.600519", {}).kind, "other");
});

test("区间收益：只看复权收盘价，数据不够的区间不出现", () => {
  const rows = closesOf(series(300));
  const returns = windowReturns(rows);
  assert.equal(round(returns["1y"].totalPct, 1), 28.4);
  // 三百根里往前数二百五十根是第 49 根
  assert.equal(returns["1y"].from, "2024-02-19");
  assert.equal(returns["3y"], undefined);
  assert.equal(returns["1w"].annualPct, null);
  assert.ok(returns["1y"].annualPct > 28.4);
  // 年初至今的基数是上一年的最后一个交易日
  const crossing = closesOf(series(400, 1, "2025-06-01"));
  assert.equal(windowReturns(crossing).ytd.from, "2025-12-31");
  assert.equal(windowReturns(crossing).ytd.totalPct, round(((1.001 ** 399) / (1.001 ** 213) - 1) * 100));
  assert.deepEqual(windowReturns([]), {});
});

test("分年收益：第一年没有上年收盘做基数，最后一年没走完不算完整年度", () => {
  const rows = closesOf([
    { date: "2024-12-30", close: 90 },
    { date: "2024-12-31", close: 100 },
    { date: "2025-12-31", close: 110 },
    { date: "2026-06-30", close: 121 },
  ]);
  const byYear = returnsByYear(rows);
  assert.deepEqual(
    byYear.map((row) => [row.year, row.returnPct, row.complete]),
    [
      ["2024", 11.11, false],
      ["2025", 10, true],
      ["2026", 10, true],
    ],
  );
  const summary = yearSummary([...byYear.slice(0, 2), { ...byYear[2], partial: true }]);
  assert.deepEqual(summary, { years: 1, medianPct: 10, negativeYears: 0, bestPct: 10, worstPct: 10 });
});

test("回撤：当前回撤、最大回撤与修复日期", () => {
  const rows = closesOf([
    { date: "2024-01-01", close: 100 },
    { date: "2024-01-02", close: 120 },
    { date: "2024-01-03", close: 90 },
    { date: "2024-01-04", close: 110 },
    { date: "2024-01-05", close: 125 },
    { date: "2024-01-06", close: 100 },
  ]);
  const result = drawdown(rows);
  assert.equal(result.currentPct, -20);
  assert.equal(result.currentPeakDate, "2024-01-05");
  assert.equal(result.maxPct, -25);
  assert.equal(result.maxPeakDate, "2024-01-02");
  assert.equal(result.maxTroughDate, "2024-01-03");
  assert.equal(result.recoveredDate, "2024-01-05");
  assert.equal(drawdown(closesOf([{ date: "2024-01-01", close: 100 }])), null);
});

test("波动率、均线、强弱指标、区间高低", () => {
  assert.equal(volatility(series(60), 20).annualPct, 0);
  // 样本不到十个交易日时波动率没有意义
  assert.equal(volatility(series(3), 20), null);
  assert.equal(volatility(series(9), 20), null);
  assert.deepEqual(volatility(series(12), 20), { dailyPct: 0, annualPct: 0 });
  const flat = closesOf(series(300, 1, "2024-01-01", () => 50));
  assert.deepEqual(movingAverages(flat, [5, 20]), { ma5: { value: 50, diffPct: 0 }, ma20: { value: 50, diffPct: 0 } });
  assert.deepEqual(movingAverages(flat, [400]), {});
  assert.equal(rsi(series(40)), 100);
  assert.equal(rsi(series(40, 1, "2024-01-01", (i) => 100 * 0.999 ** i)), 0);
  assert.equal(rsi(closesOf(series(5))), null);
  const ranged = series(300);
  const high52 = rangeHighLow(ranged, 250);
  assert.equal(high52.highDate, ranged[299].date);
  assert.equal(high52.lowDate, ranged[50].date);
  assert.equal(high52.high, ranged[299].high);
});

test("摆动高低点给出现价上方的阻力与下方的支撑", () => {
  const closes = [100, 101, 102, 103, 104, 105, 106, 107, 130, 107, 106, 105, 104, 103, 102, 101, 100, 99, 98, 97, 96, 95, 94, 93, 70, 93, 94, 95, 96, 97, 98];
  const rows = closes.map((close, i) => ({ date: addDays("2024-01-01", i), close, high: close + 1, low: close - 1 }));
  const levels = swingLevels(rows, { lookback: 120, k: 5 });
  assert.equal(levels.price, 98);
  // 130 的高点是 131，70 的低点是 69；现价 98 上方最近的摆动高点是 131，下方最近的摆动低点是 69
  assert.deepEqual(levels.resistance, [{ price: 131, date: "2024-01-09" }]);
  assert.deepEqual(levels.support, [{ price: 69, date: "2024-01-25" }]);
  assert.equal(swingLevels(rows.slice(0, 8)), null);
});

test("从复权与不复权的偏离里识别拆股，现金分红不算", () => {
  const rows = (closes) => closes.map((close, i) => ({ date: addDays("2024-01-01", i), close }));
  const raw = rows([100, 100, 25, 26]);
  const adj = rows([400, 400, 400, 416]);
  assert.deepEqual(splitEvents(raw, adj), [{ date: "2024-01-03", ratio: 4 }]);
  // 现金分红日复权因子只动百分之一二，不当作拆股
  assert.deepEqual(splitEvents(rows([100, 99, 99]), rows([100, 101, 101])), []);
  // 一成的送股也在偏离里留下痕迹
  const stock = splitEvents(rows([100, 90.9]), rows([100, 100]));
  assert.equal(stock.length, 1);
  assert.equal(round(stock[0].ratio, 3), 1.1);
  assert.deepEqual(splitEvents(rows([100, 101]), rows([100, 101])), []);
  assert.deepEqual(splitEvents(rows([100, 25]), rows([100, 50])), [{ date: "2024-01-02", ratio: 2 }]);
});

test("申报股数：口径中途变了按比例拉齐，真拆股照常，凭证代表的股数变了跟着价格走", () => {
  const filed = (pairs) => pairs.map(([from, value]) => ({ from, value }));
  const values = (result) => result.rows.map((row) => Number(row.value.toFixed(3)));
  // 没有拆并股时，股数的小幅变动是增发或回购，原样保留
  const plain = continuousShares(filed([["2023-01-01", 100], ["2024-01-01", 180], ["2025-01-01", 98]]));
  assert.deepEqual(values(plain), [100, 180, 98]);
  assert.equal(plain.basisChanges, 0);
  // 相邻两次差了八倍而股价没动：口径变了，更早的股数乘上这个比例，边界上股数不跳变
  const basis = continuousShares(filed([["2019-06-05", 2.5], ["2020-07-09", 20.8], ["2025-06-26", 19], ["2026-05-20", 1.9]]));
  assert.deepEqual(values(basis), [2.08, 2.08, 1.9, 1.9]);
  assert.equal(basis.basisChanges, 2);
  // 真拆股：期间股数乘了四倍，价格也除了四，照常接受，不算口径变化
  const split = [{ date: "2024-06-10", ratio: 4 }];
  const real = continuousShares(filed([["2024-01-01", 100], ["2024-08-01", 402]]), split);
  assert.deepEqual(values(real), [100, 402]);
  assert.equal(real.basisChanges, 0);
  // 价格涨了五倍（每份凭证代表的股数变了）而申报股数没变：这一份等于上一份乘上五分之一
  const receipt = continuousShares(filed([["2024-01-01", 100], ["2024-08-01", 101]]), [{ date: "2024-06-10", ratio: 0.2 }]);
  assert.deepEqual(values(receipt), [100, 20.2]);
  assert.equal(receipt.basisChanges, 0);
  // 拆股和口径变化撞在同一个期间：股数是该乘的四倍的两倍，按口径变化把更早的翻倍
  const both = continuousShares(filed([["2024-01-01", 100], ["2024-08-01", 800]]), split);
  assert.deepEqual(values(both), [200, 800]);
  assert.equal(both.basisChanges, 1);
  // 拆股发生在这次申报之后，不算在这个期间里：股数差四倍多而没有价格跳变可对照，按口径变化处理
  const later = continuousShares(filed([["2024-01-01", 100], ["2024-06-10", 402]]), [{ date: "2024-06-11", ratio: 4 }]);
  assert.deepEqual(values(later), [402, 402]);
  assert.equal(later.basisChanges, 1);
  // 拆股当天正好申报：算在这个期间里，是真拆股
  assert.equal(continuousShares(filed([["2024-01-01", 100], ["2024-06-10", 402]]), split).basisChanges, 0);
  assert.deepEqual(continuousShares([], split), { rows: [], basisChanges: 0 });
});

test("相对基准：同步涨跌的序列贝塔是 1，放大一倍是 2，反向是负的", () => {
  const benchValue = (i) => 1000 * Math.exp(0.0005 * i + 0.01 * Math.sin(i * 2.4));
  const bench = closesOf(series(320, 1, "2024-01-01", benchValue));
  const same = closesOf(series(320, 1, "2024-01-01", (i) => 0.1 * benchValue(i)));
  const double = closesOf(series(320, 1, "2024-01-01", (i) => 100 * (benchValue(i) / benchValue(0)) ** 2));
  const inverse = closesOf(series(320, 1, "2024-01-01", (i) => 100 / (benchValue(i) / benchValue(0))));
  const relative = relativeStats(same, bench);
  assert.equal(relative.beta, 1);
  assert.equal(relative.correlation, 1);
  assert.equal(relative.beta3y.beta, 1);
  assert.equal(relative.pairs, 320);
  assert.equal(relative.benchReturns["1y"], round((benchValue(319) / benchValue(69) - 1) * 100));
  assert.ok(Object.values(relative.excessReturns).every((value) => Math.abs(value) < 0.05));
  assert.equal(relativeStats(double, bench).beta, 2);
  assert.equal(relativeStats(inverse, bench).beta, -1);
  assert.equal(relativeStats(same.slice(0, 20), bench), null);
});

test("现金流折现：不增长、折现率一成时，价值正好是现金流的十倍", () => {
  const flat = dcf({ baseCashFlow: 100, stages: [{ years: 10, growth: 0 }], discountRate: 10, terminalGrowth: 0, netCash: 0, shares: 10 });
  assert.equal(round(flat.enterpriseValue, 6), 1000);
  assert.equal(flat.perShare, 100);
  assert.equal(flat.terminalSharePct, 38.6);
  const withCash = dcf({ baseCashFlow: 100, stages: [{ years: 10, growth: 0 }], discountRate: 10, terminalGrowth: 0, netCash: 200, shares: 10 });
  assert.equal(withCash.perShare, 120);
  // 增长与折现都是一成时每年现值正好 100，五年 500；永续期的现值是 1000
  const grown = dcf({ baseCashFlow: 100, stages: [{ years: 5, growth: 10 }], discountRate: 10, terminalGrowth: 0, netCash: 0, shares: 1 });
  assert.equal(grown.pvExplicit, 500);
  assert.equal(grown.pvTerminal, 1000);
  assert.equal(grown.perShare, 1500);
  assert.deepEqual(
    stagedFlows(100, [{ years: 2, growth: 10 }, { years: 1, growth: -50 }]).map((value) => round(value, 6)),
    [110, 121, 60.5]
  );
});

test("现金流折现的参数校验", () => {
  const base = { baseCashFlow: 100, stages: [{ years: 10, growth: 0 }], discountRate: 10, terminalGrowth: 0, shares: 10 };
  assert.match(dcf({ ...base, baseCashFlow: -5 }).error, /必须大于 0/);
  assert.match(dcf({ ...base, baseCashFlow: 0 }).error, /必须大于 0/);
  assert.match(dcf({ ...base, terminalGrowth: 10 }).error, /永续增长率必须小于折现率/);
  assert.match(dcf({ ...base, discountRate: 0 }).error, /折现率必须大于 0/);
  assert.match(dcf({ ...base, shares: 0 }).error, /总股本/);
  assert.match(dcf({ ...base, stages: [] }).error, /至少需要一个增长阶段/);
  assert.match(dcf({ ...base, stages: [{ years: 0, growth: 1 }] }).error, /正整数/);
  assert.match(dcf({ ...base, stages: [{ years: 1 }] }).error, /增长率/);
  assert.match(dcf({ ...base, stages: [{ years: 11, growth: 1 }, { years: 11, growth: 1 }, { years: 11, growth: 1 }] }).error, /不能超过 30 年/);
});

test("敏感性表是三乘三，中心就是基准价值，折现率越高价值越低", () => {
  const params = { baseCashFlow: 100, stages: [{ years: 10, growth: 3 }], discountRate: 9, terminalGrowth: 2, netCash: 0, shares: 10 };
  const table = dcfSensitivity(params, 1);
  assert.deepEqual(table.discountRates, [8, 9, 10]);
  assert.deepEqual(table.terminalGrowths, [1, 2, 3]);
  assert.equal(table.values.length, 3);
  assert.equal(table.values[1][1], dcf(params).perShare);
  assert.ok(table.values[0][2] > table.values[1][1] && table.values[1][1] > table.values[2][0]);
});

test("股利折现与隐含回报率互为反函数", () => {
  assert.equal(ddm({ dps: 5, stages: [{ years: 10, growth: 0 }], discountRate: 10, terminalGrowth: 0 }).perShare, 50);
  assert.equal(impliedReturn({ price: 50, dps: 5, stages: [{ years: 10, growth: 0 }], terminalGrowth: 0 }).annualReturnPct, 10);
  assert.equal(impliedReturn({ price: 100, dps: 5, stages: [{ years: 10, growth: 0 }], terminalGrowth: 0 }).annualReturnPct, 5);
  assert.match(ddm({ dps: 0, stages: [{ years: 10, growth: 0 }], discountRate: 10, terminalGrowth: 0 }).error, /必须大于 0/);
  assert.match(ddm({ dps: 5, stages: [{ years: 10, growth: 0 }], discountRate: 10, terminalGrowth: 10 }).error, /必须小于要求回报率/);
  assert.match(impliedReturn({ price: 0, dps: 5, stages: [{ years: 10, growth: 0 }], terminalGrowth: 0 }).error, /必须大于 0/);
});

test("反推增长率：市值正好等于不增长的价值时，隐含增速是零；翻倍时能反解回同一个市值", () => {
  const flat = reverseDcf({ marketCap: 1000, baseCashFlow: 100, netCash: 0, years: 10, discountRate: 10, terminalGrowth: 0 });
  assert.equal(flat.impliedGrowthPct, 0);
  assert.equal(flat.gordonImpliedPct, 0);
  const doubled = reverseDcf({ marketCap: 2000, baseCashFlow: 100, netCash: 0, years: 10, discountRate: 10, terminalGrowth: 0 });
  assert.ok(doubled.impliedGrowthPct > 0);
  const solved = dcf({ baseCashFlow: 100, stages: [{ years: 10, growth: doubled.impliedGrowthPct }], discountRate: 10, terminalGrowth: 0, netCash: 0, shares: 1 });
  assert.equal(round(solved.equityValue), 2000);
  const viaPrice = reverseDcf({ price: 100, shares: 10, baseCashFlow: 100, netCash: 0, years: 10, discountRate: 10, terminalGrowth: 0 });
  assert.equal(viaPrice.impliedGrowthPct, 0);
  assert.match(reverseDcf({ marketCap: 1000, baseCashFlow: -1, years: 10, discountRate: 10, terminalGrowth: 0 }).error, /必须大于 0/);
  assert.match(reverseDcf({ marketCap: 1000, baseCashFlow: 100, years: 2, discountRate: 10, terminalGrowth: 0 }).error, /3 到 30/);
  assert.match(reverseDcf({ baseCashFlow: 100, years: 10, discountRate: 10, terminalGrowth: 0 }).error, /市值必须大于 0/);
});

test("倍数估值、合理市净率、安全边际、情景期望、凯利", () => {
  assert.deepEqual(multipleValuation({ eps: 10, pe: { bear: 8, base: 10, bull: 12 } }), { pe: { eps: 10, values: { bear: 80, base: 100, bull: 120 } } });
  assert.deepEqual(multipleValuation({ bps: 20, pb: { bear: 0.8, base: 1, bull: 1.2 } }).pb.values, { bear: 16, base: 20, bull: 24 });
  assert.match(multipleValuation({ eps: -3, pe: { base: 10 } }).error, /至少给一组/);
  assert.equal(justifiedPb({ roe: 20, requiredReturn: 10, growth: 5 }).justifiedPb, 3);
  assert.match(justifiedPb({ roe: 4, requiredReturn: 10, growth: 5 }).error, /不高于增长率/);
  assert.match(justifiedPb({ roe: 20, requiredReturn: 5, growth: 5 }).error, /必须高于增长率/);
  assert.match(justifiedPb({ roe: null }).error, /三个百分数/);
  assert.equal(marginOfSafety(80, 100), 20);
  assert.equal(marginOfSafety(120, 100), -20);
  assert.equal(marginOfSafety(0, 100), null);
  const scenario = scenarioExpectation({ price: 100, scenarios: [{ name: "悲观", target: 70, prob: 30 }, { name: "基准", target: 110, prob: 40 }, { name: "乐观", target: 150, prob: 30 }] });
  assert.equal(scenario.expectedTarget, 110);
  assert.equal(scenario.expectedReturnPct, 10);
  assert.equal(scenario.payoffRatio, 1.67);
  assert.equal(scenario.breakEvenProbPct, 37.5);
  assert.equal(scenario.probabilitySum, 100);
  assert.equal(scenario.scenarios[0].returnPct, -30);
  assert.match(scenarioExpectation({ price: 100, scenarios: [{ target: 1, prob: 100 }] }).error, /至少需要两个情景/);
  assert.match(scenarioExpectation({ price: 100, scenarios: [{ target: 0, prob: 100 }, { target: 1, prob: 0 }] }).error, /大于 0 的目标价/);
  assert.match(scenarioExpectation({ price: 0, scenarios: [{ target: 1, prob: 100 }, { target: 2, prob: 0 }] }).error, /现价必须大于 0/);
  assert.deepEqual(kelly({ winProb: 60, winPct: 20, lossPct: 10 }), { fullPct: 40, halfPct: 20, quarterPct: 10 });
  assert.equal(kelly({ winProb: 50, winPct: 10, lossPct: 10 }).fullPct, 0);
  assert.ok(kelly({ winProb: 40, winPct: 10, lossPct: 10 }).fullPct < 0);
  assert.equal(kelly({ winProb: 50, winPct: 0, lossPct: 10 }), null);
  assert.equal(kelly({ winProb: null }), null);
});

test("估值分位：只用正的观察值，亏损期计入占比，分位价格按现价折算", () => {
  const values = Array.from({ length: 300 }, (_, i) => (i < 150 ? -5 : i - 149));
  const rows = values.map((value, i) => ({ date: addDays("2020-01-01", i), value }));
  const stats = historyStats(rows, { today: "2021-10-27", minSamples: 60 });
  assert.equal(stats.current, 150);
  assert.equal(stats.windows["3y"].positiveSharePct, 50);
  assert.equal(stats.windows["3y"].median, 75.5);
  assert.equal(stats.windows["3y"].min, 1);
  assert.equal(stats.windows["3y"].max, 150);
  // 分位是严格低于当前值的占比，最大值自己不算
  assert.equal(stats.windows["3y"].percentile, 99.3);
  assert.equal(stats.windows.all.percentile, 99.3);
  // 一半观察值低于当前值时是五成分位
  const middle = historyStats(
    [...Array.from({ length: 299 }, (_, i) => ({ date: addDays("2020-01-01", i), value: i + 1 })), { date: "2020-10-26", value: 150 }],
    { today: "2021-10-27", minSamples: 60 },
  );
  assert.equal(middle.windows["3y"].percentile, 49.7);
  // 当前值不是正数时不算分位
  assert.equal(historyStats(rows.map((row) => ({ ...row, value: -row.value })), { today: "2021-10-27", minSamples: 60 }).windows["3y"].percentile, null);
  // 窗口内样本不足六十个时不给这个窗口
  assert.deepEqual(historyStats(rows.slice(0, 30), { today: "2021-10-27", minSamples: 60 }).windows, {});
  assert.equal(historyStats([], {}).current, null);
  assert.equal(quantile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 20), 3);
  assert.equal(quantile([], 50), null);
  const prices = pricesAtPercentiles({ current: 100, windows: { "5y": { p20: 80, p50: 120, p80: 160 } } }, 50);
  assert.deepEqual(prices, { "5y": { p20: 40, p50: 60, p80: 80 } });
  assert.equal(pricesAtPercentiles({ current: 0, windows: {} }, 50), null);
});

const healthy = {
  roe: 25,
  revenueGrowthTtm: 30,
  profitGrowthTtm: 30,
  ocfToProfit: 1.1,
  ttmOcf: 120,
  ttmProfit: 100,
  debtRatio: 20,
  netCash: 50,
  accountingFlags: [],
  accountingChecks: 8,
  pe: 15,
  pePercentile: 5,
  priceVsMa250: 5,
  priceVsMa60: 3,
  priceVsMa20: 1,
  ma60VsMa250: 2,
  excess1y: 8,
  excess20d: 2,
  holderCountChangePct: -6,
  insiderNetBuying: true,
  pledgeRatio: 0,
  unlockRatio6m: 0,
  consensusGrowthNext: 30,
  riskScanned: true,
  riskEvents: [],
};
const scoreOf = (facts, key, options) => autoScores({ ...healthy, ...facts }, options).find((item) => item.key === key);
// 筹码四项都没有信号时的基准分是 3
const neutralChip = { holderCountChangePct: 0, insiderNetBuying: null, pledgeRatio: null, unlockRatio6m: null };

test("评分卡的十个维度、权重与满分：没检索到风险事件时事件风险最多四分", () => {
  const scores = autoScores(healthy);
  assert.equal(scores.length, 10);
  assert.equal(DIMENSIONS.reduce((sum, item) => sum + item.weight, 0), 100);
  assert.deepEqual(scores.map((item) => item.score), [5, 5, 5, 5, 5, 5, 5, 5, 5, 4]);
  assert.ok(scores.every((item) => typeof item.reason === "string" && item.reason.length > 4));
  assert.deepEqual(scores.map((item) => item.key), DIMENSIONS.map((item) => item.key));
  assert.deepEqual(autoScores({}).map((item) => item.score), [null, null, null, null, null, null, null, null, null, null]);
});

test("盈利能力按阈值打分，金融类公司用另一套标准", () => {
  assert.equal(scoreOf({ roe: 20 }, "profitability").score, 5);
  assert.equal(scoreOf({ roe: 19.99 }, "profitability").score, 4);
  assert.equal(scoreOf({ roe: 5 }, "profitability").score, 2);
  assert.equal(scoreOf({ roe: 0.5 }, "profitability").score, 1);
  assert.equal(scoreOf({ roe: -3 }, "profitability").score, 0);
  assert.equal(scoreOf({ roe: 15 }, "profitability").score, 4);
  assert.equal(scoreOf({ roe: 14.99 }, "profitability").score, 3);
  assert.equal(scoreOf({ roe: 12 }, "profitability").score, 3);
  assert.equal(scoreOf({ roe: 9.99 }, "profitability").score, 2);
  assert.equal(scoreOf({ roe: 11 }, "profitability", { isFinancial: true }).score, 4);
  assert.equal(scoreOf({ roe: 10.99 }, "profitability", { isFinancial: true }).score, 3);
  assert.equal(scoreOf({ roe: 14 }, "profitability", { isFinancial: true }).score, 5);
  assert.equal(scoreOf({ roe: 12 }, "profitability", { isFinancial: true }).score, 4);
  assert.equal(scoreOf({ roe: null }, "profitability").score, null);
});

test("成长性：两项取平均，单季明显放慢要扣分，缺一项用另一项", () => {
  assert.equal(scoreOf({ revenueGrowthTtm: 30, profitGrowthTtm: 30 }, "growth").score, 5);
  assert.equal(scoreOf({ revenueGrowthTtm: 30, profitGrowthTtm: 20 }, "growth").score, 4);
  assert.equal(scoreOf({ revenueGrowthTtm: 10, profitGrowthTtm: 10 }, "growth").score, 3);
  assert.equal(scoreOf({ revenueGrowthTtm: 2, profitGrowthTtm: 2 }, "growth").score, 2);
  assert.equal(scoreOf({ revenueGrowthTtm: -15, profitGrowthTtm: -5 }, "growth").score, 1);
  assert.equal(scoreOf({ revenueGrowthTtm: -20, profitGrowthTtm: -15 }, "growth").score, 0);
  const slowing = scoreOf({ latestQuarterProfitGrowth: -10 }, "growth");
  assert.equal(slowing.score, 4);
  assert.match(slowing.reason, /扣 1 分/);
  assert.equal(scoreOf({ latestQuarterProfitGrowth: 10 }, "growth").score, 5);
  assert.equal(scoreOf({ latestQuarterProfitGrowth: null }, "growth").score, 5);
  assert.equal(scoreOf({ profitGrowthTtm: null }, "growth").score, 5);
  assert.equal(scoreOf({ revenueGrowthTtm: null, profitGrowthTtm: null }, "growth").score, null);
});

test("现金流质量：倍数分档，滚动现金流为负而账面盈利时最多一分，金融类不适用", () => {
  assert.equal(scoreOf({ ocfToProfit: 1 }, "cashQuality").score, 5);
  assert.equal(scoreOf({ ocfToProfit: 0.79 }, "cashQuality").score, 3);
  assert.equal(scoreOf({ ocfToProfit: 0.5 }, "cashQuality").score, 2);
  assert.equal(scoreOf({ ocfToProfit: 0.2 }, "cashQuality").score, 1);
  assert.equal(scoreOf({ ocfToProfit: -0.1 }, "cashQuality").score, 0);
  assert.equal(scoreOf({ ttmOcf: -5 }, "cashQuality").score, 1);
  assert.equal(scoreOf({ ocfToProfit: null }, "cashQuality").score, null);
  assert.equal(scoreOf({}, "cashQuality", { isFinancial: true }).score, null);
});

test("财务健康：净现金、有息负债对经营现金流、资产负债率三步判断", () => {
  assert.equal(scoreOf({ debtRatio: 12, netCash: 500 }, "solvency").score, 5);
  assert.equal(scoreOf({ debtRatio: 50, netCash: 10 }, "solvency").score, 4);
  assert.equal(scoreOf({ netCash: -200, debtToOcf: 0.6 }, "solvency").score, 5);
  assert.equal(scoreOf({ netCash: -200, debtToOcf: 1.8 }, "solvency").score, 4);
  assert.equal(scoreOf({ netCash: -200, debtToOcf: 3 }, "solvency").score, 3);
  assert.equal(scoreOf({ netCash: -200, debtToOcf: 5 }, "solvency").score, 2);
  assert.equal(scoreOf({ debtRatio: 85, netCash: -200, debtToOcf: 0.5 }, "solvency").score, 2);
  assert.equal(scoreOf({ netCash: -200 }, "solvency").score, 3);
  assert.equal(scoreOf({ debtRatio: 65, netCash: -200 }, "solvency").score, 2);
  assert.equal(scoreOf({ debtRatio: 75, netCash: -200 }, "solvency").score, 1);
  assert.equal(scoreOf({ debtRatio: 90, netCash: -200 }, "solvency").score, 0);
  assert.equal(scoreOf({ debtRatio: null }, "solvency").score, null);
  const bank = scoreOf({ nplRatio: 0.8, coverageRatio: 250 }, "solvency", { isFinancial: true });
  assert.equal(bank.score, 5);
  assert.equal(scoreOf({ nplRatio: 1.5, coverageRatio: 160 }, "solvency", { isFinancial: true }).score, 4);
  assert.equal(scoreOf({ nplRatio: 2.5, coverageRatio: 160 }, "solvency", { isFinancial: true }).score, 3);
  assert.equal(scoreOf({ nplRatio: 4, coverageRatio: 160 }, "solvency", { isFinancial: true }).score, 2);
  assert.equal(scoreOf({}, "solvency", { isFinancial: true }).score, null);
});

test("会计质量：每个硬性红旗扣一分；估值：分位越低越好，亏损或超高市盈率要封顶", () => {
  const flag = (name) => ({ name, level: "hard" });
  assert.equal(scoreOf({ accountingFlags: [flag("a")] }, "accounting").score, 4);
  assert.equal(scoreOf({ accountingFlags: [flag("a"), flag("b"), flag("c")] }, "accounting").score, 2);
  assert.equal(scoreOf({ accountingFlags: [flag("a"), { name: "soft", level: "note" }] }, "accounting").score, 4);
  assert.equal(scoreOf({ accountingChecks: 0 }, "accounting").score, null);
  assert.equal(scoreOf({ pePercentile: 5 }, "valuation").score, 5);
  assert.equal(scoreOf({ pePercentile: 10 }, "valuation").score, 5);
  assert.equal(scoreOf({ pePercentile: 10.1 }, "valuation").score, 4);
  assert.equal(scoreOf({ pePercentile: 50 }, "valuation").score, 3);
  assert.equal(scoreOf({ pePercentile: 75 }, "valuation").score, 2);
  assert.equal(scoreOf({ pePercentile: 95 }, "valuation").score, 1);
  assert.equal(scoreOf({ pePercentile: 5, pe: -12 }, "valuation").score, 1);
  assert.equal(scoreOf({ pePercentile: 5, pe: 150 }, "valuation").score, 2);
  assert.equal(scoreOf({ pePercentile: null, pbPercentile: 40 }, "valuation").score, 3);
  assert.match(scoreOf({ pePercentile: null, pbPercentile: 40 }, "valuation").reason, /市净率/);
  assert.equal(scoreOf({ pePercentile: null, pbPercentile: null }, "valuation").score, null);
});

test("趋势、股东筹码、预期与事件风险", () => {
  assert.equal(scoreOf({ priceVsMa20: -2 }, "trend").score, 4);
  assert.equal(scoreOf({ priceVsMa250: -2, priceVsMa60: -2, priceVsMa20: -2, ma60VsMa250: -2, excess1y: -2, excess20d: -2 }, "trend").score, 0);
  assert.equal(scoreOf({ priceVsMa250: null, priceVsMa60: null, priceVsMa20: null, ma60VsMa250: null, excess1y: null, excess20d: null }, "trend").score, null);
  assert.equal(scoreOf({ ...neutralChip }, "ownership").score, 3);
  assert.equal(scoreOf({ ...neutralChip, holderCountChangePct: -6, insiderNetBuying: true }, "ownership").score, 5);
  assert.equal(scoreOf({ ...neutralChip, holderCountChangePct: 8, insiderNetBuying: false }, "ownership").score, 1);
  assert.equal(scoreOf({ ...neutralChip, pledgeRatio: 35 }, "ownership").score, 1);
  assert.equal(scoreOf({ ...neutralChip, pledgeRatio: 15 }, "ownership").score, 2);
  assert.equal(scoreOf({ ...neutralChip, unlockRatio6m: 12 }, "ownership").score, 1);
  assert.equal(scoreOf({ ...neutralChip, unlockRatio6m: 5 }, "ownership").score, 2);
  assert.equal(scoreOf({ ...neutralChip, pledgeRatio: 40, unlockRatio6m: 15, insiderNetBuying: false, holderCountChangePct: 8 }, "ownership").score, 0);
  assert.equal(scoreOf({ holderCountChangePct: null, insiderNetBuying: null, pledgeRatio: null, unlockRatio6m: null }, "ownership").score, null);
  assert.equal(scoreOf({ consensusGrowthNext: 26 }, "catalyst").score, 5);
  assert.equal(scoreOf({ consensusGrowthNext: 16 }, "catalyst").score, 4);
  assert.equal(scoreOf({ consensusGrowthNext: 6 }, "catalyst").score, 2);
  assert.equal(scoreOf({ consensusGrowthNext: -15 }, "catalyst").score, 0);
  assert.equal(scoreOf({ consensusGrowthNext: null }, "catalyst").score, null);
  assert.equal(scoreOf({ isSt: true }, "eventRisk").score, 0);
  assert.equal(scoreOf({ riskScanned: false }, "eventRisk").score, null);
  assert.equal(scoreOf({ riskScanned: undefined }, "eventRisk").score, null);
  assert.equal(scoreOf({ riskEvents: [{ name: "问询", severity: "medium" }] }, "eventRisk").score, 4);
  assert.equal(scoreOf({ riskEvents: [{ name: "问询", severity: "medium" }, { name: "减持", severity: "medium" }] }, "eventRisk").score, 3);
  assert.equal(scoreOf({ riskEvents: [{ name: "立案", severity: "high" }] }, "eventRisk").score, 3);
  assert.equal(scoreOf({ riskEvents: [{ name: "立案", severity: "high" }, { name: "处罚", severity: "high" }, { name: "违约", severity: "high" }, { name: "退市", severity: "high" }] }, "eventRisk").score, 0);
});

const allScores = (value) => DIMENSIONS.map((item) => ({ key: item.key, score: value, reason: "测试用理由" }));

test("评分卡定稿：总分、等级、安全边际与情景期望", () => {
  const result = finalizeScorecard({ scores: allScores(4), price: 100, fairValue: 125, scenarios: [{ name: "悲观", target: 80, prob: 30 }, { name: "基准", target: 125, prob: 50 }, { name: "乐观", target: 160, prob: 20 }] });
  assert.equal(result.total, 80);
  assert.equal(result.grade.grade, "A");
  assert.equal(result.marginOfSafetyPct, 20);
  assert.equal(result.scenarios.expectedTarget, 118.5);
  assert.equal(result.scenarios.expectedReturnPct, 18.5);
  assert.equal(result.scenarios.probabilitySum, 100);
  assert.deepEqual(result.warnings, []);
  assert.equal(result.dimensions.length, 10);
  assert.equal(result.dimensions[0].reason, "测试用理由");
  assert.equal(finalizeScorecard({ scores: allScores(3.2) }).grade.grade, "B");
  assert.equal(finalizeScorecard({ scores: allScores(3) }).grade.grade, "B");
  assert.equal(finalizeScorecard({ scores: allScores(2.5) }).grade.grade, "C");
  assert.equal(finalizeScorecard({ scores: allScores(2) }).grade.grade, "D");
  assert.equal(finalizeScorecard({ scores: allScores(5) }).total, 100);
  assert.equal(finalizeScorecard({ scores: allScores(0) }).total, 0);
});

test("评分卡定稿会拦下的情况", () => {
  const scores = allScores(4);
  assert.match(finalizeScorecard({}).error, /需要给出/);
  assert.match(finalizeScorecard({ scores: [] }).error, /需要给出/);
  assert.match(finalizeScorecard({ scores: [{ key: "nope", score: 3, reason: "x" }] }).error, /未知的维度/);
  assert.match(finalizeScorecard({ scores: [...scores, { key: "growth", score: 3, reason: "x" }] }).error, /重复/);
  assert.match(finalizeScorecard({ scores: [{ key: "growth", score: 6, reason: "x" }] }).error, /0 到 5/);
  assert.match(finalizeScorecard({ scores: [{ key: "growth", score: 3, reason: "" }] }).error, /写明打分理由/);
  assert.match(finalizeScorecard({ scores: [{ key: "growth", score: null, reason: "随便写的" }] }).error, /不适用/);
  assert.match(finalizeScorecard({ scores: scores.slice(0, 9) }).error, /还没有评分：事件风险/);
  // 不适用的维度从总分里剔除，不影响定稿
  const notApplicable = finalizeScorecard({ scores: scores.map((item) => (item.key === "cashQuality" ? { ...item, score: null, reason: "不适用：没有现金流数据" } : item)) });
  assert.equal(notApplicable.total, 80);
  assert.equal(notApplicable.coverage, "9/10");
});

test("评分卡定稿的矛盾提示", () => {
  const scores = allScores(4);
  const skewed = allScores(5).map((item) => (item.key === "growth" ? { ...item, score: 1 } : item));
  assert.match(finalizeScorecard({ scores: skewed, auto: autoScores(healthy), price: 100 }).warnings[0], /相差 4 分/);
  assert.equal(finalizeScorecard({ scores: skewed.map((item) => (item.key === "growth" ? { ...item, overrideReason: "订单已经见顶" } : item)), auto: autoScores(healthy), price: 100 }).warnings.length, 0);
  assert.match(finalizeScorecard({ scores: allScores(5), price: 100, fairValue: 80 }).warnings[0], /好公司不等于好价格/);
  assert.match(finalizeScorecard({ scores: allScores(2), price: 50, fairValue: 100 }).warnings[0], /价值陷阱/);
  assert.match(finalizeScorecard({ scores, price: 100, scenarios: [{ name: "a", target: 120, prob: 60 }, { name: "b", target: 90, prob: 20 }] }).warnings[0], /概率合计 80%/);
  assert.match(finalizeScorecard({ scores: allScores(5), price: 100, fairValue: 150, scenarios: [{ name: "a", target: 80, prob: 90 }, { name: "b", target: 160, prob: 10 }] }).warnings[0], /方向相反/);
  const thin = finalizeScorecard({ scores: scores.map((item, index) => (index < 6 ? item : { ...item, score: null, reason: "不适用：没有数据" })), price: 100 });
  assert.equal(thin.coverage, "6/10");
  assert.equal(thin.total, 80);
  assert.match(finalizeScorecard({ scores, price: 100, scenarios: [{ target: 0, prob: 100 }, { target: 1, prob: 0 }] }).error, /大于 0 的目标价/);
  assert.match(finalizeScorecard({ scores, price: 100, scenarios: [{ target: 1, prob: 100 }] }).error, /至少需要两个情景/);
});

test("仓位：先按风险预算算股数，再受仓位上限、凯利比例与交易单位约束", () => {
  const base = { accountSize: 1_000_000, price: 100, stop: 90, market: "CN", code: "600519" };
  const byRisk = positionPlan(base);
  assert.equal(byRisk.shares, 1000);
  assert.equal(byRisk.binding, "风险预算");
  assert.equal(byRisk.limitByRisk, 1000);
  assert.equal(byRisk.limitByCap, 2000);
  assert.equal(byRisk.limitByKelly, null);
  assert.equal(byRisk.weightPct, 10);
  assert.equal(byRisk.positionValue, 100000);
  // 一千股每股亏十元，加上往返费用
  assert.equal(byRisk.riskBudget, 10000);
  assert.equal(byRisk.riskAmount, 10102.08);
  assert.equal(byRisk.riskPctOfAccount, 1.01);
  assert.equal(byRisk.stopDistancePct, 10);
  assert.equal(byRisk.rewardRiskRatio, null);
  assert.deepEqual(byRisk.warnings, []);
  const byCap = positionPlan({ ...base, stop: 99 });
  assert.equal(byCap.shares, 2000);
  assert.equal(byCap.binding, "仓位上限");
  assert.equal(byCap.limitByRisk, 10000);
  assert.equal(positionPlan({ ...base, stopPct: 10 }).shares, 1000);
  assert.equal(positionPlan({ ...base, stopPct: 10 }).stopPrice, 90);
  assert.equal(positionPlan({ ...base, target: 130 }).rewardRiskRatio, 3);
  const noStop = positionPlan({ accountSize: 1_000_000, price: 100, market: "CN", code: "600519" });
  assert.equal(noStop.shares, 2000);
  assert.equal(noStop.riskAmount, null);
  assert.equal(noStop.riskPctOfAccount, null);
  assert.equal(noStop.stopDistancePct, null);
  assert.match(noStop.warnings[0], /没有给证伪价位/);
  const customRisk = positionPlan({ ...base, maxRiskPct: 2, maxPositionPct: 50 });
  assert.equal(customRisk.shares, 2000);
  assert.equal(customRisk.binding, "风险预算");
});

test("仓位的凯利封顶：信心档决定用几分之一个凯利，没有统计优势就是零股", () => {
  const base = { accountSize: 1_000_000, price: 100, stop: 97.5, winProb: 60, winPct: 20, lossPct: 10, market: "US" };
  // 满凯利是四成仓位，按总资产一百万、股价一百算是四千股，正好与风险预算打平
  const high = positionPlan({ ...base, conviction: 3 });
  assert.equal(high.limitByRisk, 4000);
  assert.equal(high.limitByCap, 2000);
  assert.equal(high.limitByKelly, 2000);
  assert.equal(high.shares, 2000);
  assert.equal(high.kelly.stakePct, 20);
  const medium = positionPlan({ ...base, conviction: 2 });
  assert.equal(medium.limitByKelly, 1000);
  assert.equal(medium.shares, 1000);
  assert.equal(medium.binding, "凯利比例");
  assert.equal(positionPlan({ ...base, conviction: 1 }).shares, 500);
  assert.equal(positionPlan({ ...base, conviction: 1 }).kelly.stakePct, 5);
  const noEdge = positionPlan({ ...base, winProb: 50, winPct: 10, lossPct: 10, market: "US" });
  assert.equal(noEdge.shares, 0);
  assert.equal(noEdge.kelly.fullKellyPct, 0);
  assert.match(noEdge.warnings[0], /没有统计上的优势/);
  const negative = positionPlan({ ...base, winProb: 40, winPct: 10, lossPct: 10, market: "US" });
  assert.equal(negative.shares, 0);
  assert.equal(negative.limitByKelly, 0);
  assert.equal(negative.kelly.stakePct, 0);
  // 三个条件都给时取最小的那个
  assert.equal(positionPlan({ ...base, conviction: 1 }).limitByRisk, 4000);
});

test("仓位取整与交易单位：不足一手时给零股并提示，不要硬凑", () => {
  assert.equal(roundLot(1000, { market: "CN", code: "600519" }), 1000);
  assert.equal(roundLot(350, { market: "CN", code: "688981" }), 350);
  assert.equal(roundLot(150, { market: "CN", code: "600519" }), 100);
  assert.equal(roundLot(450, { market: "CN", code: "920113" }), 450);
  assert.equal(roundLot(80, { market: "CN", code: "600519" }), 0);
  assert.equal(roundLot(199, { market: "CN", code: "688981" }), 0);
  assert.equal(roundLot(432, { market: "US" }), 432);
  assert.equal(roundLot(432, { market: "HK" }), 432);
  assert.equal(roundLot(0, { market: "US" }), 0);
  const tooSmall = positionPlan({ accountSize: 8000, price: 100, stop: 90, market: "CN", code: "600519" });
  assert.equal(tooSmall.limitByRisk, 8);
  assert.equal(tooSmall.shares, 0);
  assert.match(tooSmall.warnings[0], /只能买 8 股/);
  const star = positionPlan({ accountSize: 19_000, price: 100, stop: 90, market: "CN", code: "688981" });
  assert.equal(star.limitByRisk, 19);
  assert.equal(star.shares, 0);
  assert.match(star.warnings[0], /科创板每手 200 股/);
  assert.equal(star.board, "科创板");
});

test("仓位会拦下的参数与过窄过宽的证伪价位", () => {
  const base = { accountSize: 1_000_000, price: 100, stop: 90 };
  assert.match(positionPlan({ ...base, accountSize: 0 }).error, /总资产/);
  assert.match(positionPlan({}).error, /总资产/);
  assert.match(positionPlan({ ...base, price: 0 }).error, /买入价/);
  assert.match(positionPlan({ ...base, stop: 100 }).error, /必须低于买入价/);
  assert.match(positionPlan({ ...base, stop: 110 }).error, /必须低于买入价/);
  assert.match(positionPlan({ ...base, maxRiskPct: 0 }).error, /单笔风险预算/);
  assert.match(positionPlan({ ...base, maxRiskPct: 150 }).error, /单笔风险预算/);
  assert.match(positionPlan({ ...base, maxPositionPct: 150 }).error, /仓位上限/);
  assert.match(positionPlan({ ...base, conviction: 4 }).error, /信心档/);
  const tight = positionPlan({ ...base, stop: 98.5, dailyVolPct: 2 });
  assert.equal(tight.stopDistancePct, 1.5);
  assert.match(tight.warnings[0], /不到日波动率 2% 的 1.5 倍/);
  const wide = positionPlan({ ...base, stop: 60 });
  assert.equal(wide.stopDistancePct, 40);
  assert.match(wide.warnings[0], /证伪价位距离买入价 40%/);
  const quiet = positionPlan({ ...base, stop: 98.5, dailyVolPct: 0.5 });
  assert.deepEqual(quiet.warnings, []);
});

test("往返费用、盈亏平衡价与分批计划", () => {
  const costs = tradeCosts(1000, 100, DEFAULT_COSTS.CN);
  assert.equal(costs.buyCost, 26);
  // 卖出费用按盈亏平衡价算
  assert.equal(costs.sellCost, 76.08);
  assert.equal(costs.roundTrip, 102.08);
  assert.equal(costs.breakeven, 100.1);
  assert.equal(costs.roundTripPct, 0.102);
  const zero = tradeCosts(1000, 100, DEFAULT_COSTS.US);
  assert.equal(zero.roundTrip, 0);
  assert.equal(zero.breakeven, 100);
  assert.equal(tradeCosts(0, 100, DEFAULT_COSTS.CN), null);
  assert.equal(tradeCosts(10, 0, DEFAULT_COSTS.CN), null);
  // 佣金不到最低五元时按五元算
  assert.equal(tradeCosts(10, 10, DEFAULT_COSTS.CN).buyCost, 5);
  // 自定义费率可以覆盖默认值
  assert.equal(tradeCosts(1000, 100, { commissionPct: 0, minCommission: 0, stampBuyPct: 0, stampSellPct: 1, otherPct: 0 }).roundTrip, 1010.1);
  const plan = positionPlan({ accountSize: 1_000_000, price: 100, stop: 90, market: "CN", code: "600519" });
  assert.deepEqual(
    plan.tranches.map((row) => row.shares),
    [500, 300, 200],
  );
  assert.deepEqual(positionPlan({ accountSize: 1_000_000, price: 100, stop: 90, market: "US" }).tranches.map((row) => [row.shares, row.price]), [
    [500, 100],
    [300, null],
    [200, null],
  ]);
  assert.deepEqual(positionPlan({ accountSize: 1_000_000, price: 100, stop: 90, market: "US", tranchePrices: [100, 95, 90] }).tranches.map((row) => row.price), [100, 95, 90]);
  assert.deepEqual(positionPlan({ accountSize: 8000, price: 100, stop: 90, market: "CN", code: "600519" }).tranches, []);
});

test("滚动值与单季拆分", () => {
  const rows = [
    { REPORT_DATE: "2026-09-30", v: 330 },
    { REPORT_DATE: "2026-06-30", v: 205 },
    { REPORT_DATE: "2025-12-31", v: 460 },
    { REPORT_DATE: "2025-09-30", v: 330 },
    { REPORT_DATE: "2025-06-30", v: 210 },
  ];
  assert.equal(ttmValue(rows, "v"), 460);
  assert.equal(ttmValue(rows.slice(1), "v"), 455);
  assert.equal(ttmValue(rows.slice(0, 1), "v"), null);
  assert.equal(ttmValue([], "v"), null);
  assert.equal(ttmValue([{ REPORT_DATE: "2025-12-31", v: null }], "v"), null);
  assert.equal(ttmValue([{ REPORT_DATE: "2025-12-31", v: 12 }], "v"), 12);
  const main = [
    ["2026-09-30", 330, 33],
    ["2026-06-30", 205, 20.5],
    ["2026-03-31", 105, 10.5],
    ["2025-12-31", 460, 46],
    ["2025-09-30", 330, 33],
    ["2025-06-30", 210, 21],
    ["2025-03-31", 100, 10],
  ].map(([REPORT_DATE, revenue, profit]) => ({ REPORT_DATE, revenue, profit }));
  const quarters = singleQuarters(main, ["revenue", "profit"]);
  assert.deepEqual(
    quarters.map((item) => [item.period, item.revenue, item.profit]),
    [
      ["2026Q3", 125, 12.5],
      ["2026Q2", 100, 10],
      ["2026Q1", 105, 10.5],
      ["2025Q4", 130, 13],
      ["2025Q3", 120, 12],
      ["2025Q2", 110, 11],
      ["2025Q1", 100, 10],
    ],
  );
  // 缺上一期的累计值时单季值算不出来，不能把累计值当成单季值
  assert.equal(singleQuarters([{ REPORT_DATE: "2026-06-30", revenue: 205 }], ["revenue"])[0].revenue, null);
  assert.equal(singleQuarters([{ REPORT_DATE: "2025-12-31", revenue: 460 }], ["revenue"])[0].revenue, null);
  assert.equal(singleQuarters([{ REPORT_DATE: "2026-03-31", revenue: 105 }], ["revenue"])[0].revenue, 105);
  assert.equal(singleQuarters([{ REPORT_DATE: "2026-06-30", revenue: null }], ["revenue"])[0].revenue, null);
});

const E8 = 1e8;

test("A 股财务质量：现金含量、应计、应收存货错配、扣非、商誉、利息保障", () => {
  const annual = (year, ocf, profit) => ({ REPORT_DATE: `${year}-12-31`, NETCASH_OPERATE: ocf * E8, PARENT_NETPROFIT: profit * E8 });
  const cfRows = [annual(2026, 150, 0), annual(2025, 150, 300), annual(2024, 120, 300), annual(2023, 150, 300)];
  const isRows = [{ ...annual(2026, 0, 280), DEDUCT_PARENT_NETPROFIT: 180 * E8, TOTAL_OPERATE_INCOME: 3000 * E8, TOTAL_OPERATE_INCOME_YOY: 10 }, annual(2025, 0, 300), annual(2024, 0, 300), annual(2023, 0, 300)];
  const bsRows = [
    {
      REPORT_DATE: "2026-12-31",
      TOTAL_ASSETS: 5000 * E8,
      TOTAL_PARENT_EQUITY: 2000 * E8,
      TOTAL_LIABILITIES: 2000 * E8,
      TOTAL_CURRENT_ASSETS: 1500 * E8,
      TOTAL_CURRENT_LIAB: 1000 * E8,
      MONETARYFUNDS: 400 * E8,
      SHORT_LOAN: 900 * E8,
      GOODWILL: 800 * E8,
      INVENTORY: 800 * E8,
      INVENTORY_YOY: 60,
      ACCOUNTS_RECE: 600 * E8,
      ACCOUNTS_RECE_YOY: 80,
      CONTRACT_LIAB: 50 * E8,
      CONTRACT_LIAB_YOY: -50,
    },
  ];
  const result = cnQuality({ isRows, bsRows, cfRows });
  // 三年经营现金流四百二，三年净利润八百八
  assert.equal(result.metrics.ocfToProfit, 0.48);
  assert.equal(result.metrics.accrualRatio, 0.026);
  assert.equal(result.metrics.nonRecurringShare, 0.357);
  assert.equal(result.metrics.goodwillToEquity, 0.4);
  assert.equal(result.metrics.netCash, -500);
  assert.equal(result.metrics.interestBearingDebt, 900);
  assert.equal(result.metrics.currentRatio, 1.5);
  assert.deepEqual(result.flags.map((flag) => flag.name), ["近3年经营现金流不到净利润的六成", "应收账款增速比同期收入增速高 20 个百分点以上", "存货增速比同期收入增速高 20 个百分点以上", "最近一期净利润中三成以上来自非经常性损益", "商誉超过归母净资产的三成"]);
  assert.ok(result.flags.every((flag) => flag.level === "hard"));
  assert.match(result.notes[0], /合同负债/);
  assert.equal(result.checks, 8);
  // 现金流不到净利润六成是硬红旗，但现金流跟得上的年份就不报
  const clean = cnQuality({ cfRows: cfRows.map((row) => ({ ...row, NETCASH_OPERATE: 300 * E8 })), isRows: isRows.slice(1), bsRows: [] });
  assert.equal(clean.metrics.ocfToProfit, 1);
  assert.equal(clean.flags.length, 0);
  // 利息保障倍数低于 3 才是红旗
  const levered = cnQuality({ isRows: [{ REPORT_DATE: "2025-12-31", PARENT_NETPROFIT: 100, OPERATE_PROFIT: 20, FE_INTEREST_EXPENSE: 10 }], bsRows: [], cfRows: [] });
  assert.equal(levered.metrics.interestCover, 3);
  assert.equal(levered.flags.length, 0);
  const worse = cnQuality({ isRows: [{ REPORT_DATE: "2025-12-31", PARENT_NETPROFIT: 100, OPERATE_PROFIT: 15, FE_INTEREST_EXPENSE: 10 }], bsRows: [], cfRows: [] });
  assert.equal(worse.metrics.interestCover, 2.5);
  assert.equal(worse.flags[0].name, "最近一个年度的利息保障倍数低于 3");
  assert.equal(cnQuality({}).checks, 0);
  assert.deepEqual(cnQuality({}).flags, []);
});

test("滚动十二个月经营现金流为负而账面盈利是硬红旗；通用现金质量检查", () => {
  const cfRows = [{ REPORT_DATE: "2026-06-30", NETCASH_OPERATE: -5 * E8 }, { REPORT_DATE: "2025-12-31", NETCASH_OPERATE: 20 * E8 }, { REPORT_DATE: "2025-06-30", NETCASH_OPERATE: 10 * E8 }];
  const isRows = [{ REPORT_DATE: "2026-06-30", PARENT_NETPROFIT: 150 * E8 }, { REPORT_DATE: "2025-12-31", PARENT_NETPROFIT: 300 * E8 }, { REPORT_DATE: "2025-06-30", PARENT_NETPROFIT: 120 * E8 }];
  const result = cnQuality({ isRows, cfRows, bsRows: [] });
  // 二十亿加负五亿减十亿
  assert.equal(result.metrics.ttmOcf, 5);
  assert.equal(result.metrics.ttmProfit, 330);
  assert.equal(result.flags.length, 0);
  const negative = cnQuality({ isRows, cfRows: cfRows.map((row) => ({ ...row, NETCASH_OPERATE: row.NETCASH_OPERATE - 9 * E8 })) });
  assert.equal(negative.flags[0].name, "滚动十二个月经营现金流为负而归母净利润为正");
  const generic = seriesQuality([{ ocf: 120, netProfit: 100 }, { ocf: 110, netProfit: 100 }, { ocf: 30, netProfit: 100 }], { ocf: 40, netProfit: 50 });
  assert.equal(generic.metrics.ocfToProfit, 0.87);
  assert.equal(generic.metrics.ocfToProfitYears, 3);
  assert.equal(generic.checks, 2);
  assert.deepEqual(generic.flags, []);
  assert.equal(seriesQuality([{ ocf: 50, netProfit: 100 }, { ocf: 40, netProfit: 100 }], {}).flags[0].level, "hard");
  assert.equal(seriesQuality([{ ocf: 50, netProfit: null }], { ocf: -1, netProfit: 10 }).flags[0].name, "滚动十二个月经营现金流为负而净利润为正");
  assert.equal(seriesQuality([{ ocf: 50, netProfit: -10 }], {}).metrics.ocfToProfit, undefined);
  assert.equal(seriesQuality([], {}).checks, 0);
});

// 手造一份 SEC 的事实结构
function factsOf({ quarters, annuals, instants = {} }) {
  const facts = { entityName: "Test Inc", facts: {} };
  const put = (taxonomy, tag, unit, list) => {
    if (!list?.length) return;
    facts.facts[taxonomy] ??= {};
    facts.facts[taxonomy][tag] = { units: { [unit]: list } };
  };
  const annualLabel = (end) => ({ fy: Number(end.slice(0, 4)), fp: "FY" });
  for (const [tag, rows] of Object.entries({ RevenueFromContractWithCustomerExcludingAssessedTax: quarters.revenue, NetIncomeLoss: quarters.profit, NetCashProvidedByUsedInOperatingActivities: quarters.ocf, EarningsPerShareDiluted: quarters.eps })) {
    if (!rows?.length) continue;
    put("us-gaap", tag, "USD", rows.map(([start, end, val, filed, form]) => ({ start, end, val, filed, form, fy: Number(end.slice(0, 4)), fp: form === "10-K" ? "FY" : "Q" })));
  }
  for (const [tag, rows] of Object.entries({ Assets: annuals.assets, Liabilities: annuals.liabilities, StockholdersEquity: annuals.equity })) {
    if (!rows?.length) continue;
    put("us-gaap", tag, "USD", rows.map(([end, val, filed, form]) => ({ end, val, filed, form, ...annualLabel(end) })));
  }
  for (const [key, rows] of Object.entries(instants)) {
    if (!rows?.length) continue;
    put("dei", key, "shares", rows.map(([end, val, filed, form]) => ({ end, val, filed, form, ...annualLabel(end) })));
  }
  return facts;
}

// 取出某个概念的事实序列，供单独测试时间线函数
function pickFor(facts, key) {
  const tags = { profit: "NetIncomeLoss", ocf: "NetCashProvidedByUsedInOperatingActivities" };
  const entry = facts.facts["us-gaap"][tags[key]];
  return { taxonomy: "us-gaap", tag: tags[key], unit: "USD", facts: Object.values(entry.units)[0] };
}

test("SEC 数据整理：年度值取后申报的重述值，时点值取每个期末的最新披露", () => {
  const facts = factsOf({
    quarters: {
      revenue: [
        ["2024-10-01", "2024-12-28", 400, "2025-01-30", "10-Q"],
        ["2023-10-01", "2023-12-30", 350, "2024-01-25", "10-Q"],
        ["2023-10-01", "2023-12-30", 360, "2025-01-30", "10-Q"],
      ],
      profit: [
        ["2022-10-01", "2023-09-30", 900, "2024-11-01", "10-K"],
        ["2023-10-01", "2024-09-28", 1000, "2025-10-31", "10-K"],
        ["2023-10-01", "2024-09-28", 1010, "2026-10-30", "10-K"],
        ["2024-09-29", "2025-09-27", 1200, "2026-10-30", "10-K"],
        // 年报里重述的上年单季：表单是年报，期间只有三个月，不算年度值
        ["2025-06-29", "2025-09-27", 350, "2026-10-30", "10-K"],
      ],
    },
    annuals: {
      assets: [
        ["2024-09-28", 5000, "2025-10-31", "10-K"],
        ["2025-09-27", 5600, "2026-10-30", "10-K"],
      ],
      liabilities: [["2025-09-27", 4000, "2026-10-30", "10-K"]],
      equity: [
        ["2024-09-28", 900, "2025-10-31", "10-K"],
        ["2025-09-27", 1000, "2026-10-30", "10-K"],
      ],
    },
    instants: { EntityCommonStockSharesOutstanding: [["2025-07-18", 900, "2025-07-31", "10-Q"], ["2025-10-17", 890, "2025-10-31", "10-K"], ["2026-10-16", 850, "2026-10-30", "10-K"]] },
  });
  const built = buildFundamentals(facts);
  // 只有年报里的年度期间算年度值，季报里的三个月期间不算
  assert.deepEqual(built.annual.map((row) => [row.period, row.netIncome]), [
    ["2025-09-27", 1200],
    ["2024-09-28", 1010],
    ["2023-09-30", 900],
  ]);
  assert.equal(built.annual[0].revenue, null);
  assert.equal(built.currency, "USD");
  assert.equal(built.entityName, "Test Inc");
  assert.equal(built.ttm.netIncome, 1200);
  assert.equal(built.ttm.method, "fy");
  assert.equal(built.ttm.end, "2025-09-27");
  assert.equal(built.ttm.filed, "2026-10-30");
  // 股数取资产负债表日之前最近一次披露的
  assert.deepEqual(built.balance, { end: "2025-09-27", assets: 5600, liabilities: 4000, equity: 1000, sharesOut: 900, interestBearingDebt: null, liquidAssets: null, netCash: null });
  assert.ok(built.missing.includes("capex"));
  assert.ok(built.missing.includes("dilutedEps"));
  assert.ok(built.missing.includes("revenue") === false);
  assert.equal(built.timelines.netIncomeTtm.at(-1).filed, "2026-10-30");
  assert.deepEqual(built.timelines.sharesOut.map((item) => [item.end, item.value]), [
    ["2025-07-18", 900],
    ["2025-10-17", 890],
    ["2026-10-16", 850],
  ]);
});

test("SEC 数据整理：滚动值等于上一财年全年加本财年年初至今减上年同期，每个版本只用了申报那天已经知道的数字", () => {
  const profit = [
    ["2023-10-01", "2024-09-28", 1000, "2024-11-15", "10-K"],
    ["2024-09-29", "2025-09-27", 1200, "2025-11-14", "10-K"],
    // 上半年的季报：年初至今 500，上年同期 450
    ["2024-09-29", "2025-06-28", 500, "2025-07-31", "10-Q"],
    ["2023-10-01", "2024-06-29", 450, "2025-07-31", "10-Q"],
    // 前三季度的季报：年初至今 560，上年同期被重述成 510 和 455
    ["2025-09-28", "2026-06-27", 560, "2026-07-31", "10-Q"],
    ["2024-09-29", "2025-06-28", 510, "2026-07-31", "10-Q"],
    ["2023-10-01", "2024-06-29", 455, "2026-07-31", "10-Q"],
  ];
  const built = buildFundamentals(factsOf({ quarters: { profit }, annuals: {} }));
  const timeline = (fundamentals) => fundamentals.timelines.netIncomeTtm.map((item) => [item.end, item.value, item.method, item.filed]);
  assert.deepEqual(timeline(built), [
    ["2024-09-28", 1000, "fy", "2024-11-15"],
    // 上半年那一期用的是当时知道的原值：1000 加 500 减 450
    ["2025-06-28", 1050, "fy+ytd-prior", "2025-07-31"],
    ["2025-09-27", 1200, "fy", "2025-11-14"],
    // 前三季度那一期申报时上年同期已经重述：1200 加 560 减 510。更早那一期按重述值会变成 1255，
    // 但那时它已经不是最新的期末，这个版本用不到，不记
    ["2026-06-27", 1250, "fy+ytd-prior", "2026-07-31"],
  ]);
  // 最新一期年初至今同比：560 对 510
  assert.equal(built.ytd.netIncome.yoy, 9.8);
  assert.equal(built.ytd.netIncome.end, "2026-06-27");
  assert.equal(built.ytd.revenue, null);
  assert.deepEqual([built.ttm.netIncome, built.ttm.end, built.ttm.method, built.ttm.filed], [1250, "2026-06-27", "fy+ytd-prior", "2026-07-31"]);

  // 年报之后又交了更正后的年报：它还是最新的期末，滚动值换成更正后的，申报日换成更正那天
  const amended = buildFundamentals(factsOf({ quarters: { profit: [...profit.slice(0, 2), ["2024-09-29", "2025-09-27", 1210, "2026-01-20", "10-K/A"]] }, annuals: {} }));
  assert.deepEqual(timeline(amended), [
    ["2024-09-28", 1000, "fy", "2024-11-15"],
    ["2025-09-27", 1200, "fy", "2025-11-14"],
    ["2025-09-27", 1210, "fy", "2026-01-20"],
  ]);
  // 当前值取最后一个版本，和年度表里的最新值一致；年度表的披露日期仍是第一次申报的那天
  assert.deepEqual([amended.ttm.netIncome, amended.ttm.filed, amended.annual[0].netIncome, amended.annual[0].filed], [1210, "2026-01-20", 1210, "2025-11-14"]);
});

test("SEC 数据整理：只披露年初至今值的科目凑不出四个单季，就不出滚动值", () => {
  const facts = factsOf({
    quarters: {
      ocf: [
        ["2024-09-29", "2025-06-28", 450, "2025-07-31", "10-Q"],
        ["2025-09-28", "2025-12-27", 120, "2026-01-30", "10-Q"],
        ["2025-09-28", "2026-03-28", 280, "2026-05-01", "10-Q"],
        ["2025-09-28", "2026-06-27", 430, "2026-07-31", "10-Q"],
      ],
    },
    annuals: {},
  });
  // 半年与九个月的累计值不是单季值，不能相加
  assert.deepEqual(ttmSeries(pickFor(facts, "ocf")), []);
  assert.equal(buildFundamentals(facts).ttm.ocf, null);
});

test("SEC 数据整理：只披露年初至今值的科目，第一季报之后的滚动值也算得出来", () => {
  const facts = factsOf({
    quarters: {
      ocf: [
        ["2024-09-29", "2025-09-27", 1000, "2025-11-14", "10-K"],
        ["2024-09-29", "2024-12-28", 100, "2025-01-30", "10-Q"],
        ["2025-09-28", "2025-12-27", 120, "2026-01-30", "10-Q"],
      ],
    },
    annuals: {},
  });
  // 第一季度的年初至今值本身就只有三个月，仍然算年初至今值：上一财年 1000 加 120 减上年同期 100
  assert.deepEqual(
    ttmSeries(pickFor(facts, "ocf")).map((item) => [item.end, item.value, item.method, item.filed]),
    [
      ["2025-09-27", 1000, "fy", "2025-11-14"],
      ["2025-12-27", 1020, "fy+ytd-prior", "2026-01-30"],
    ],
  );
});

test("SEC 数据整理：没有上一财年全年值时用最近四个单季相加，季末日期漂几天也能对上", () => {
  const facts = factsOf({
    quarters: {
      profit: [
        ["2025-09-28", "2025-12-27", 100, "2026-01-30", "10-Q"],
        ["2025-12-28", "2026-03-28", 110, "2026-05-01", "10-Q"],
        ["2026-03-29", "2026-06-27", 120, "2026-07-31", "10-Q"],
        ["2025-06-29", "2025-09-27", 90, "2025-10-30", "10-Q"],
        ["2025-03-30", "2025-06-28", 80, "2025-07-31", "10-Q"],
      ],
    },
    annuals: {},
  });
  assert.deepEqual(
    ttmSeries(pickFor(facts, "profit")).map((item) => [item.end, item.value, item.method]),
    [
      ["2026-03-28", 380, "sum4q"],
      ["2026-06-27", 420, "sum4q"],
    ],
  );
  assert.equal(buildFundamentals(facts).ttm.netIncome, 420);
  assert.equal(buildFundamentals(facts).ttm.method, "sum4q");
  // 只有两个单季时凑不出四个
  const short = factsOf({ quarters: { profit: [["2026-03-29", "2026-06-27", 120, "2026-07-31", "10-Q"], ["2025-12-28", "2026-03-28", 110, "2026-05-01", "10-Q"]] }, annuals: {} });
  assert.deepEqual(ttmSeries(pickFor(short, "profit")), []);
  assert.deepEqual(ttmSeries(null), []);
});

test("SEC 数据整理：缺负债合计、每股收益、有息负债时按已有科目推算", () => {
  const facts = factsOf({
    quarters: { revenue: [["2023-10-01", "2024-09-28", 1000, "2025-10-31", "10-K"]], profit: [["2023-10-01", "2024-09-28", 100, "2025-10-31", "10-K"]], eps: [["2023-10-01", "2024-09-28", 2.5, "2025-10-31", "10-K"]] },
    annuals: { assets: [["2024-09-28", 1000, "2025-10-31", "10-K"]], liabilities: [], equity: [["2024-09-28", 300, "2025-10-31", "10-K"]] },
  });
  const built = buildFundamentals(facts);
  assert.equal(built.annual[0].revenue, 1000);
  assert.equal(built.annual[0].netIncome, 100);
  assert.equal(built.annual[0].dilutedEps, 2.5);
  assert.equal(built.annual[0].grossProfit, null);
  assert.equal(built.annual[0].fcf, null);
  // 负债合计与含少数股东的权益都没有披露时，负债就是算不出来，不能拿归母权益去减
  assert.equal(built.annual[0].liabilities, null);
  assert.equal(built.balance.liabilities, null);
  assert.equal(built.balance.netCash, null);
  assert.equal(built.derived.length, 0);

  const extra = {
    ...facts,
    facts: {
      ...facts.facts,
      "us-gaap": {
        ...facts.facts["us-gaap"],
        WeightedAverageNumberOfDilutedSharesOutstanding: { units: { shares: [{ start: "2023-10-01", end: "2024-09-28", val: 40, filed: "2025-10-31", form: "10-K", fy: 2024, fp: "FY" }] } },
        CashAndCashEquivalentsAtCarryingValue: { units: { USD: [{ end: "2024-09-28", val: 150, filed: "2025-10-31", form: "10-K", fy: 2024, fp: "FY" }] } },
        ShortTermInvestments: { units: { USD: [{ end: "2024-09-28", val: 50, filed: "2025-10-31", form: "10-K", fy: 2024, fp: "FY" }] } },
        StockholdersEquityIncludingPortionAttributableToNoncontrollingInterest: { units: { USD: [{ end: "2024-09-28", val: 350, filed: "2025-10-31", form: "10-K", fy: 2024, fp: "FY" }] } },
        LongTermDebt: { units: { USD: [{ end: "2024-09-28", val: 250, filed: "2025-10-31", form: "10-K", fy: 2024, fp: "FY" }] } },
        CommercialPaper: { units: { USD: [{ end: "2024-09-28", val: 50, filed: "2025-10-31", form: "10-K", fy: 2024, fp: "FY" }] } },
      },
    },
  };
  delete extra.facts["us-gaap"].EarningsPerShareDiluted;
  const derived = buildFundamentals(extra);
  // 没报负债合计时用资产一千减含少数股东的权益三百五
  assert.equal(derived.annual[0].liabilities, 650);
  assert.equal(derived.balance.liabilities, 650);
  // 净利润一百除以稀释股数四十
  assert.equal(derived.annual[0].dilutedEps, 2.5);
  assert.deepEqual(derived.derived.sort(), ["dilutedEps", "liabilities"]);
  assert.equal(derived.balance.interestBearingDebt, 300);
  assert.equal(derived.balance.liquidAssets, 200);
  assert.equal(derived.balance.netCash, -100);
  assert.equal(derived.balance.sharesOut, null);
  assert.equal(derived.ttm.dilutedEps, 2.5);
  assert.deepEqual(buildFundamentals({}).annual, []);
  assert.equal(buildFundamentals({}).balance, null);
  // 只有孤零零一条没有期间的净利润事实时，年度表是空的，不会凭空造数
  assert.equal(buildFundamentals({ facts: { "us-gaap": { NetIncomeLoss: { units: { USD: [{ end: "2024-09-28", val: 1, filed: "2025-10-31", form: "10-K" }] } } } } }).annual.length, 0);
  assert.equal(buildFundamentals({ facts: { "us-gaap": { NetIncomeLoss: { units: { USD: [{ end: "2024-09-28", val: 1, filed: "2025-10-31", form: "10-K" }] } } } } }).ttm.netIncome, null);
});

test("SEC 标签选择：还在申报的标签优先，停用的旧标签只在重叠期间数值一致时补早期数据", () => {
  const fact = (start, end, val, filed, form = "10-K") => ({ start, end, val, filed, form });
  const entry = (facts, unit = "USD") => ({ units: { [unit]: facts } });
  const OLD = "RevenueFromContractWithCustomerExcludingAssessedTax";
  const build = (old, live) => ({ entityName: "T", facts: { "us-gaap": { [OLD]: old, Revenues: live } } });
  const stale = entry([fact("2020-01-27", "2021-01-31", 16675, "2022-03-18"), fact("2021-02-01", "2022-01-30", 26914, "2022-03-18")]);
  const live = entry([fact("2024-01-29", "2025-01-26", 108060, "2026-02-25"), fact("2025-01-27", "2026-01-25", 130497, "2026-02-25"), fact("2021-02-01", "2022-01-30", 26914, "2026-02-25")]);
  const series = pickSeries(build(stale, live), CONCEPTS.revenue);
  // 不能按候选顺序取第一个有数据的标签：它早已停用
  assert.equal(series.tag, "Revenues");
  assert.deepEqual(series.merged, [`us-gaap:${OLD}`]);
  // 旧标签补上了现用标签没有的二〇二一财年；重叠的二〇二二财年两边数值一致，用现用标签的
  assert.deepEqual(annualSeries(series).map((row) => [row.end, row.value, row.filed]), [
    ["2021-01-31", 16675, "2022-03-18"],
    ["2022-01-30", 26914, "2026-02-25"],
    ["2025-01-26", 108060, "2026-02-25"],
    ["2026-01-25", 130497, "2026-02-25"],
  ]);
  // 重叠期间数值对不上，说明口径变了：不混入旧标签
  const restated = entry([fact("2020-01-27", "2021-01-31", 16675, "2022-03-18"), fact("2021-02-01", "2022-01-30", 26000, "2022-03-18")]);
  const apart = pickSeries(build(restated, live), CONCEPTS.revenue);
  assert.deepEqual(apart.merged, []);
  assert.equal(annualSeries(apart).some((row) => row.end === "2021-01-31"), false);
  // 没有重叠期间，无从核对口径：也不混入
  assert.deepEqual(pickSeries(build(entry([fact("2020-01-27", "2021-01-31", 16675, "2022-03-18")]), live), CONCEPTS.revenue).merged, []);
  // 计量单位不同（人民币与美元的折算值）也不混入
  assert.deepEqual(pickSeries(build(entry([fact("2021-02-01", "2022-01-30", 26914, "2026-02-25")], "CNY"), live), CONCEPTS.revenue).merged, []);
  assert.equal(pickSeries({}, CONCEPTS.revenue), null);
  assert.equal(pickSeries({ facts: { "us-gaap": { Revenues: { units: { USD: [{ end: "2025-12-31", val: "x", filed: "2026-02-25", form: "10-K" }] } } } } }, CONCEPTS.revenue), null);

  const profitOf = (tags) => ({ entityName: "T", facts: tags });
  const common = { "us-gaap": { NetIncomeLossAvailableToCommonStockholdersBasic: entry([fact("2025-01-01", "2025-12-31", 80, "2026-04-29", "20-F")]) } };
  const total = { "ifrs-full": { ProfitLoss: entry([fact("2025-01-01", "2025-12-31", 100, "2026-04-29", "20-F")]) } };
  // 申报日相同时按候选顺序：归母净利润排在含少数股东的利润前面
  assert.equal(pickSeries(profitOf(total), CONCEPTS.netIncome).tag, "ProfitLoss");
  const parent = { "ifrs-full": { ...total["ifrs-full"], ProfitLossAttributableToOwnersOfParent: entry([fact("2025-01-01", "2025-12-31", 80, "2026-04-29", "20-F")]) } };
  assert.equal(pickSeries(profitOf(parent), CONCEPTS.netIncome).tag, "ProfitLossAttributableToOwnersOfParent");
  // 旧标签只在年报季报之外（比如 8-K）还有一条更晚的事实，不算它还在用
  const stray = { "us-gaap": { NetIncomeLoss: entry([fact("2025-01-01", "2025-12-31", 80, "2017-05-01", "20-F"), fact("2025-01-01", "2025-12-31", 80, "2026-08-01", "8-K")]), ...common["us-gaap"] } };
  const picked = pickSeries(profitOf(stray), CONCEPTS.netIncome);
  assert.equal(picked.tag, "NetIncomeLossAvailableToCommonStockholdersBasic");
  // 只有 8-K 里的数据也比没有强
  assert.equal(pickSeries(profitOf({ "us-gaap": { NetIncomeLoss: entry([fact("2025-01-01", "2025-12-31", 80, "2026-08-01", "8-K")]) } }), CONCEPTS.netIncome).tag, "NetIncomeLoss");
});

test("SEC 数据整理：四个单季的每股收益相加后取整", () => {
  const quarters = [
    ["2025-06-29", "2025-09-27"],
    ["2025-09-28", "2025-12-27"],
    ["2025-12-28", "2026-03-28"],
    ["2026-03-29", "2026-06-27"],
  ];
  const facts = factsOf({
    quarters: {
      // 从早到晚是 1.44、2.68、2.67、2.01
      eps: quarters.map(([start, end], index) => [start, end, [1.44, 2.68, 2.67, 2.01][index], "2026-07-31", "10-Q"]),
      profit: quarters.map(([start, end]) => [start, end, 100, "2026-07-31", "10-Q"]),
    },
    annuals: {},
  });
  const built = buildFundamentals(facts);
  // 工具按最新季度在前的顺序相加，这个顺序下直接相加是 8.799999999999999，带着浮点尾数（换一组数字相加可能恰好等于两位小数，那种数字测不出有没有取整）
  assert.notEqual([2.01, 2.67, 2.68, 1.44].reduce((sum, value) => sum + value, 0), 8.8);
  assert.equal(built.ttm.dilutedEps, 8.8);
  assert.equal(built.ttm.method, "sum4q");
});

test("日期挪动跨闰日与月末", () => {
  assert.equal(shiftMonths("2024-02-29", 12), "2025-02-28");
  assert.equal(shiftMonths("2024-01-31", 1), "2024-02-29");
  assert.equal(shiftMonths("2026-03-31", -3), "2025-12-31");
  assert.equal(shiftMonths("2026-12-31", -12), "2025-12-31");
  assert.equal(daysApart("2026-03-01", "2026-02-28"), -1);
  assert.equal(sinceDate("2024-03-15", 10), "2024-03-05");
});

test("复权价为负或零的行在算收益时被剔除", () => {
  const rows = closesOf([
    { date: "2024-01-01", close: -3 },
    { date: "2024-01-02", close: 0 },
    { date: "2024-01-03", close: 100 },
  ]);
  assert.equal(rows.length, 1);
  assert.equal(closesOf([]).length, 0);
});

test("年化波动率按二百五十二个交易日折年", () => {
  // 一涨一跌各百分之一：日对数收益的标准差，乘根号 252 得到年化
  const zigzag = closesOf(series(80, 1, "2024-01-01", (i) => 100 * 1.01 ** (i % 2)));
  const daily = stdev(Array.from({ length: 60 }, (_, i) => Math.log(1.01) * (i % 2 ? -1 : 1)));
  assert.equal(volatility(zigzag, 60).dailyPct, round(daily * 100));
  assert.equal(volatility(zigzag, 60).annualPct, round(daily * Math.sqrt(252) * 100));
  // 按二百五十天折年会得到 15.87，两个因子在这组数据上差得开
  assert.equal(volatility(zigzag, 60).annualPct, 15.93);
});

test("价格统计：数据不在年末停住时，最后一个年份只是年初至今", () => {
  const rows = [
    { date: "2024-12-30", close: 90, high: 91, low: 89 },
    { date: "2024-12-31", close: 100, high: 101, low: 99 },
    { date: "2025-12-31", close: 110, high: 111, low: 109 },
    { date: "2026-06-30", close: 121, high: 122, low: 120 },
  ];
  const mid = priceStats({ raw: rows, adj: rows });
  assert.deepEqual(
    mid.byYear.map((row) => [row.year, row.returnPct, row.partial]),
    [
      ["2024", 11.11, undefined],
      ["2025", 10, undefined],
      ["2026", 10, true],
    ],
  );
  // 没走完的年份不算进完整年度的统计
  assert.deepEqual(yearSummary(mid.byYear), { years: 1, medianPct: 10, negativeYears: 0, bestPct: 10, worstPct: 10 });
  assert.equal(mid.high52w.high, 122);
  assert.equal(mid.swings, null);
  const yearEnd = priceStats({ raw: rows.slice(0, 3), adj: rows.slice(0, 3) });
  assert.equal(yearEnd.byYear.at(-1).partial, undefined);
  assert.equal(yearEnd.byYear.at(-1).returnPct, 10);
  assert.equal(priceStats({ raw: [], adj: [] }), null);
});
