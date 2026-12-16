// 一次取全一只股票的研究底稿：行情、价格统计、财务、估值，A 股再加卖方预期、筹码与分红，最后给出系统初评。
// 这是分析单只股票的入口，后面再按需用单项工具钻取细节。
import { ToolError } from "../errors.mjs";
import { clamp, num, round, todayUtc } from "../format.mjs";
import { priceStats } from "../quant/stats.mjs";
import { DIMENSIONS, autoScores, gradeOf } from "../quant/scorecard.mjs";
import { cnFinancials, hkFinancials, usFinancials } from "./financials.mjs";
import { cnConsensus } from "./expectations.mjs";
import { cnDividends, cnOwnership } from "./ownership.mjs";
import { stockNews } from "./news.mjs";
import { hkValuation, cnValuation, usValuation } from "./valuation.mjs";
import { benchmarkHistory, getQuote, priceHistory, resolveTarget } from "./shared.mjs";
import { BENCHMARK_NAME } from "../identity.mjs";
import { presentQuote } from "./quotes.mjs";

// 只去掉根本不存在的键，null 要留着：评分里的 null 表示没有数据，是一个有效结论
const pick = (source, keys) => Object.fromEntries(keys.filter((key) => source?.[key] !== undefined).map((key) => [key, source[key]]));
const RETURN_KEYS = ["1m", "3m", "ytd", "1y", "3y", "5y"];
const HIGH_RISK = ["立案", "退市", "处罚", "违约", "首亏", "续亏", "无法表示意见", "保留意见", "风险警示", "暂停", "终止"];

const soft = async (ctx, work) => {
  try {
    return await work();
  } catch (error) {
    // 宿主取消在途请求时要原样抛出，不能当成取数失败吞掉
    if (ctx.signal?.aborted) throw ctx.signal.reason;
    return { unavailable: error?.message ?? "取数失败" };
  }
};

const briefReturns = (returns) => pick(returns, RETURN_KEYS);
const briefDrawdowns = (drawdowns) =>
  drawdowns
    ? Object.fromEntries(
        Object.entries(drawdowns).map(([key, value]) => [key, { currentPct: value.currentPct, currentPeakDate: value.currentPeakDate, maxPct: value.maxPct, maxTroughDate: value.maxTroughDate }]),
      )
    : null;
const briefMetric = (metric) =>
  metric?.windows
    ? {
        current: metric.atPrice ?? metric.current,
        sourceDate: metric.date,
        windows: Object.fromEntries(Object.entries(metric.windows).map(([name, window]) => [name, pick(window, ["from", "days", "positiveSharePct", "median", "mean", "min", "max", "percentile"])])),
        // A 股的分位价格挂在指标上，港股美股的挂在各窗口上
        priceAt5y: metric.priceAt?.["5y"] ?? metric.windows["5y"]?.priceAt ?? null,
        priceAtAll: metric.priceAt?.all ?? metric.windows.all?.priceAt ?? null,
      }
    : metric;

const totalOf = (scores) => {
  const available = scores.filter((item) => item.score !== null);
  const weight = available.reduce((sum, item) => sum + item.weight, 0);
  return weight ? Math.round(((available.reduce((sum, item) => sum + item.weight * item.score, 0) * 100) / (weight * 5)) * 10) / 10 : null;
};

/** 研究底稿。withNews 为真时再取新闻与公告，用标题里的风险词给事件风险维度打分。 */
export async function buildSnapshot(ctx, target, { withNews = false, historyYears = 10 } = {}) {
  const market = target.market;
  if (!["CN", "HK", "US"].includes(market)) throw new ToolError(`暂不支持 ${target.name} 所在市场`);
  const financialRunner = { CN: cnFinancials, HK: hkFinancials, US: usFinancials }[market];
  const financials = await soft(ctx, () => financialRunner(ctx, target, { brief: true }));
  const valuationRun = { CN: cnValuation, HK: hkValuation, US: usValuation }[market];
  const [history, valuation, extras, newsOut, current] = await Promise.all([
    soft(ctx, async () => {
      const { raw, adj } = await priceHistory(ctx, target.secid, { years: historyYears });
      const benchAdj = await benchmarkHistory(ctx, market, historyYears);
      return priceStats({ raw, adj, benchAdj, lookbackDays: historyYears * 365 });
    }),
    soft(ctx, () => valuationRun(ctx, target, financials.unavailable ? undefined : financials)),
    market === "CN" ? Promise.all([soft(ctx, () => cnConsensus(ctx, target)), soft(ctx, () => cnOwnership(ctx, target)), soft(ctx, () => cnDividends(ctx, target))]) : null,
    withNews ? soft(ctx, () => stockNews(ctx, target, { limit: 12 })) : null,
    getQuote(ctx, target),
  ]);
  const fin = financials.unavailable ? null : financials;
  const val = valuation.unavailable ? null : valuation;
  const stats = history.unavailable ? null : history;
  const [consensus, ownership, dividends] = extras ?? [];
  const ttm = fin?.ttm ?? {};
  const latestAnnual = fin?.annual?.[0] ?? {};
  const isFinancial = market === "CN" ? fin?.isFinancial === true : false;

  // 评分用到的事实：每项都来自上面的工具，缺的就是 null，对应维度会标成没有数据
  const window = (metric, keys) => {
    for (const key of keys) if (metric?.windows?.[key]?.percentile !== undefined && metric.windows[key].percentile !== null) return metric.windows[key].percentile;
    return null;
  };
  const averages = stats?.movingAverages ?? {};
  const facts = {
    roe: latestAnnual.roe ?? null,
    revenueGrowthTtm: ttm.revenueYoY ?? null,
    profitGrowthTtm: ttm.netProfitYoY ?? null,
    latestQuarterProfitGrowth: market === "CN" ? fin?.quarters?.[0]?.netProfitYoY ?? null : market === "US" ? fin?.ytd?.netProfit?.yoy ?? null : fin?.interim?.netProfitYoY ?? null,
    ocfToProfit: fin?.quality?.metrics?.ocfToProfit ?? null,
    ttmOcf: ttm.ocf ?? null,
    ttmProfit: ttm.netProfit ?? null,
    debtRatio: fin?.balance?.debtRatio ?? null,
    netCash: fin?.balance?.netCash ?? null,
    debtToOcf: (fin?.quality?.metrics?.interestBearingDebt ?? fin?.balance?.interestBearingDebt) > 0 && ttm.ocf > 0 ? round((fin?.quality?.metrics?.interestBearingDebt ?? fin?.balance?.interestBearingDebt) / ttm.ocf) : null,
    accountingFlags: fin?.quality?.flags ?? [],
    accountingChecks: fin?.quality?.checks ?? 0,
    nplRatio: fin?.financialMetrics?.["不良贷款率"] ?? null,
    coverageRatio: fin?.financialMetrics?.["拨备覆盖率"] ?? null,
    pe: val?.peTtm?.atPrice ?? val?.peTtm?.current ?? null,
    pePercentile: window(val?.peTtm, ["5y", "3y", "all"]),
    pbPercentile: window(val?.pb, ["5y", "3y", "all"]),
    priceVsMa250: averages.ma250?.diffPct ?? null,
    priceVsMa60: averages.ma60?.diffPct ?? null,
    priceVsMa20: averages.ma20?.diffPct ?? null,
    ma60VsMa250: averages.ma60?.value > 0 && averages.ma250?.value > 0 ? ((averages.ma60.value / averages.ma250.value) - 1) * 100 : null,
    excess1y: stats?.relative?.excessReturns?.["1y"] ?? null,
    excess20d: stats?.relative?.excessReturns?.["1m"] ?? null,
    holderCountChangePct: ownership && !ownership.unavailable ? ownership.holderCount?.changePct ?? null : null,
    insiderNetBuying: ownership && !ownership.unavailable ? ownership.insider?.netBuying ?? null : null,
    pledgeRatio: ownership && !ownership.unavailable ? ownership.pledgeRatioPct ?? null : null,
    unlockRatio6m: ownership && !ownership.unavailable ? ownership.unlocks?.ratio6mPct ?? null : null,
    consensusGrowthNext: consensus && !consensus.unavailable && consensus.covered ? consensus.impliedGrowthNextPct ?? null : null,
    isSt: /ST/i.test(current.name),
    riskScanned: withNews,
    riskEvents: newsOut && !newsOut.unavailable ? [...new Set(newsOut.riskHits.map((hit) => hit.keyword))].map((keyword) => ({ name: keyword, severity: HIGH_RISK.includes(keyword) ? "high" : "medium" })) : [],
  };
  const systemScores = autoScores(facts, { isFinancial });
  const total = totalOf(systemScores);

  return {
    asOf: todayUtc(),
    stock: {
      secid: target.secid,
      code: target.code,
      name: current.name,
      market,
      kind: target.kind,
      industry: current.industry || null,
      orgType: fin?.orgType ?? null,
      isFinancial,
      ...pick(presentQuote(current, target.kind, market), ["price", "changePct", "turnoverPct", "amount", "marketCap", "floatMarketCap", "totalShares", "peTtm", "pb", "limit", "quoteTime", "daysSinceQuote"]),
    },
    performance: stats
      ? {
          last: stats.last,
          firstDate: stats.firstDate,
          returns: briefReturns(stats.returns),
          drawdowns: briefDrawdowns(stats.drawdowns),
          volatility: { d20: stats.volatility?.d20, d250: stats.volatility?.d250 },
          worstMoves: stats.worstMoves,
          movingAverages: pick(stats.movingAverages, ["ma20", "ma60", "ma250"]),
          rsi14: stats.rsi14,
          high52w: stats.high52w,
          swings: stats.swings,
          relative: stats.relative ? { benchmark: BENCHMARK_NAME[market], excessReturns: stats.relative.excessReturns, beta: stats.relative.beta, beta3y: stats.relative.beta3y } : null,
        }
      : { unavailable: history.unavailable },
    // _raw 是给估值工具复用的原始数据，不进结果
    financials: fin ? (({ _raw, ...rest }) => rest)(fin) : financials,
    valuation: val
      ? {
          method: val.method,
          peTtm: briefMetric(val.peTtm),
          pb: briefMetric(val.pb),
          ...(val.ps ? { ps: briefMetric(val.ps) } : {}),
          ...(val.source ? { source: val.source } : {}),
          notes: val.notes,
        }
      : valuation,
    ...(market === "CN"
      ? {
          consensus:
            consensus && !consensus.unavailable
              ? consensus.covered
                ? pick(consensus, ["covered", "hits", "eps", "forwardPe", "impliedGrowthNextPct", "revision", "ratings", "ratingChanges"]) 
                : consensus
              : consensus,
          ownership:
            ownership && !ownership.unavailable
              ? {
                  holderCount: { latest: ownership.holderCount.latest, changePct: ownership.holderCount.changePct },
                  topHolders: ownership.topHolders.slice(0, 5),
                  controller: ownership.controller,
                  institutions: ownership.institutions.slice(0, 2),
                  pledgeRatioPct: ownership.pledgeRatioPct,
                  insider: { buys: ownership.insider.buys, sells: ownership.insider.sells, netChangeWanShares: ownership.insider.netChangeWanShares, netBuying: ownership.insider.netBuying, recent: ownership.insider.recent.slice(0, 3) },
                  unlocks: { next: ownership.unlocks.next.slice(0, 3), ratio6mPct: ownership.unlocks.ratio6mPct },
                  margin: ownership.margin,
                }
              : ownership,
          dividends:
            dividends && !dividends.unavailable
              ? { price: dividends.price, dpsPerShare: dividends.dpsPerShare, yieldPct: dividends.yieldPct, history: dividends.history.slice(0, 5) }
              : dividends,
        }
      : {}),
    news: withNews && newsOut && !newsOut.unavailable
      ? { news: newsOut.news.items.slice(0, 8), announcements: (newsOut.announcements ?? []).slice(0, 6), forecasts: newsOut.forecasts, express: newsOut.express, riskHits: newsOut.riskHits.slice(0, 8) }
      : undefined,
    systemScores: systemScores.map((item) => pick(item, ["key", "name", "weight", "score", "reason"])),
    systemTotal: total,
    systemGrade: gradeOf(total),
    note: `systemScores 是按固定规则算的初评，共 ${DIMENSIONS.length} 个维度；score 为 null 表示没有数据，已从总分里剔除。它是起点不是结论，分析师要逐维复核并在 stock_scorecard 里给出定稿评分`,
  };
}

export default [
  {
    name: "stock_snapshot",
    description: "分析单只股票的入口：一次取全研究底稿并做系统初评。包含行情快照、各区间收益与回撤、波动率、均线位置、相对基准强弱、财务精简版（年度、单季、滚动值、会计红旗）、市盈率与市净率的历史分位及分位对应价格；A 股另有卖方一致预期、股东筹码、分红，withNews 为真时还有新闻公告与风险词命中。十个维度各有分数与理由，供逐维复核。",
    inputSchema: {
      type: "object",
      properties: { symbol: { type: "string", description: "股票代码或名称" }, withNews: { type: "boolean", description: "是否同时取新闻与公告来给事件风险维度打分，默认 false" } },
      required: ["symbol"],
    },
    async run(ctx, { symbol, withNews }) {
      const target = await resolveTarget(ctx, symbol);
      const years = clamp(num(ctx.historyYears) ?? 10, 3, 15);
      return buildSnapshot(ctx, target, { withNews: withNews === true, historyYears: years });
    },
  },
];
