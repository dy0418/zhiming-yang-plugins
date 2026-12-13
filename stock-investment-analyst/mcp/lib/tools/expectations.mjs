// 卖方预期：A 股券商研报的一致预期、评级分布、评级调整与盈利预测的修正方向。
import { analystReports } from "../em.mjs";
import { addDays, daysBetween, mean, median, num, round, todayUtc } from "../format.mjs";
import { getQuote, requireMarket, resolveTarget } from "./shared.mjs";

// 数据源已经把各家的评级归并成五档，这里给它们排个序，用来判断是上调还是下调
const RANK = { 卖出: 1, 减持: 2, 中性: 3, 增持: 4, 买入: 5 };

export async function cnConsensus(ctx, target) {
  const end = todayUtc();
  const begin = addDays(end, -365);
  const first = await analystReports(ctx.http, target.code, begin, end, 1);
  const second = num(first.pages) > 1 ? await analystReports(ctx.http, target.code, begin, end, 2) : { rows: [] };
  const rows = [...first.rows, ...second.rows].filter((row) => row.publishDate);
  if (!rows.length) return { covered: false, hits: 0, note: `近一年没有取到 ${target.name} 的券商研报，可能没有卖方覆盖` };
  const publishDate = (row) => String(row.publishDate).slice(0, 10);
  const age = (row) => daysBetween(publishDate(row), end);
  const spread = (values) => {
    const list = values.filter((value) => value !== null);
    return list.length ? { mean: round(mean(list)), median: round(median(list)), min: round(Math.min(...list)), max: round(Math.max(...list)), reports: list.length } : null;
  };

  // 年份口径按发布年换算：预测今年、明年、后年，各家研报自己的「今年」是它的发布年份
  const year = num(first.currentYear) ?? Number(end.slice(0, 4));
  const forecastFor = (offset) =>
    rows
      .filter((row) => age(row) <= 180)
      .map((row) => {
        const gap = year + offset - Number(publishDate(row).slice(0, 4));
        return gap === 0 ? num(row.predictThisYearEps) : gap === 1 ? num(row.predictNextYearEps) : gap === 2 ? num(row.predictNextTwoYearEps) : null;
      });
  const thisYear = spread(forecastFor(0));
  const nextYear = spread(forecastFor(1));
  const yearAfter = spread(forecastFor(2));

  // 近 60 天与再往前的 90 天比，看一致预期是在上调还是下调
  const revise = (offset) => {
    const valueAt = (row) => {
      const gap = year + offset - Number(publishDate(row).slice(0, 4));
      return gap === 0 ? num(row.predictThisYearEps) : gap === 1 ? num(row.predictNextYearEps) : null;
    };
    const latest = rows.filter((row) => age(row) <= 60).map(valueAt).filter((value) => value !== null);
    const earlier = rows.filter((row) => age(row) > 90 && age(row) <= 180).map(valueAt).filter((value) => value !== null);
    return latest.length >= 2 && earlier.length >= 2 ? round(((mean(latest) / mean(earlier) - 1) * 100)) : null;
  };

  const recent90 = rows.filter((row) => age(row) <= 90);
  const ratingCount = {};
  for (const row of recent90) ratingCount[row.emRatingName] = (ratingCount[row.emRatingName] ?? 0) + 1;
  const bullish = (ratingCount["买入"] ?? 0) + (ratingCount["增持"] ?? 0);
  const changes = rows
    .filter((row) => age(row) <= 180 && row.emRatingName !== row.lastEmRatingName && RANK[row.emRatingName] && RANK[row.lastEmRatingName])
    .map((row) => ({ date: publishDate(row), org: String(row.orgSName ?? ""), from: row.lastEmRatingName, to: row.emRatingName, direction: RANK[row.emRatingName] > RANK[row.lastEmRatingName] ? "上调" : "下调" }));

  const current = await getQuote(ctx, target);
  const price = current.price;
  const forwardPe = (eps) => (eps && price > 0 ? round(price / eps.mean) : null);
  return {
    covered: true,
    hits: first.hits ?? rows.length,
    window: "近一年",
    eps: { year: { thisYear: year, nextYear: year + 1, yearAfter: year + 2 }, thisYear, nextYear, yearAfter, note: "只统计最近 180 天发布的研报；spread 是各家的分歧程度，reports 是家数" },
    forwardPe: { thisYear: forwardPe(thisYear), nextYear: forwardPe(nextYear), yearAfter: forwardPe(yearAfter) },
    impliedGrowthNextPct: thisYear && nextYear && thisYear.mean > 0 ? round(((nextYear.mean / thisYear.mean) - 1) * 100) : null,
    revision: { thisYearPct: revise(0), nextYearPct: revise(1), note: "近 60 天的平均预测相对 90 到 180 天前的变化，正数是上调" },
    ratings: { window: "近 90 天", counts: ratingCount, bullishSharePct: recent90.length ? round((bullish / recent90.length) * 100, 1) : null },
    ratingChanges: { upgrades: changes.filter((item) => item.direction === "上调").length, downgrades: changes.filter((item) => item.direction === "下调").length, recent: changes.slice(0, 6) },
    recent: rows.slice(0, 8).map((row) => ({
      date: publishDate(row),
      org: String(row.orgSName ?? ""),
      rating: row.emRatingName || null,
      title: String(row.title ?? ""),
      epsThisYear: num(row.predictThisYearEps),
      epsNextYear: num(row.predictNextYearEps),
      peNextYear: num(row.predictNextYearPe),
    })),
    note: "一致预期是卖方观点的汇总，普遍偏乐观；研报家数少于 5 家时参考价值有限",
  };
}

export default [
  {
    name: "stock_consensus",
    description: "A 股卖方预期：近一年券商研报汇总出的今年、明年、后年每股收益一致预期（均值、中位数、分歧程度、家数）、对应的远期市盈率、评级分布与上调下调次数、近 60 天盈利预测的修正方向，以及最近的研报标题。只支持 A 股。",
    inputSchema: { type: "object", properties: { symbol: { type: "string", description: "A 股代码或名称" } }, required: ["symbol"] },
    async run(ctx, { symbol }) {
      const target = await resolveTarget(ctx, symbol);
      requireMarket(target, ["CN"], "卖方预期");
      return cnConsensus(ctx, target);
    },
  },
];
