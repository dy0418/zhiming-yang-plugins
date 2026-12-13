// 评分卡：十个维度各有固定的打分规则和权重，先用取到的数据做系统初评，再让分析师逐维复核。
// 规则写死在这里，报告里引用的分数都能回溯到某条规则和某个数字。
import { clamp, mean, num, round } from "../format.mjs";
import { marginOfSafety, scenarioExpectation } from "./valuation.mjs";

export const DIMENSIONS = [
  { key: "profitability", name: "盈利能力", weight: 15, ask: "生意的回报率高不高，靠什么维持" },
  { key: "growth", name: "成长性", weight: 15, ask: "收入和利润还在不在长，增速是加快还是放慢" },
  { key: "cashQuality", name: "现金流质量", weight: 15, ask: "账面利润有没有变成经营现金流" },
  { key: "solvency", name: "财务健康", weight: 10, ask: "负债重不重，有没有偿债和流动性压力" },
  { key: "accounting", name: "会计质量", weight: 10, ask: "报表里有没有需要解释的异常" },
  { key: "valuation", name: "估值", weight: 15, ask: "价格处在历史什么位置，隐含了什么预期" },
  { key: "trend", name: "价格趋势", weight: 8, ask: "趋势是顺着还是逆着，相对大盘强不强" },
  { key: "ownership", name: "股东与筹码", weight: 4, ask: "谁在买谁在卖，有没有解禁和质押的抛压" },
  { key: "catalyst", name: "预期与催化", weight: 4, ask: "市场预期是高是低，接下来有什么会改变预期" },
  { key: "eventRisk", name: "事件风险", weight: 4, ask: "有没有已经公告或可预见的风险事件" },
];
const DIM_KEYS = DIMENSIONS.map((dimension) => dimension.key);

const GRADES = [
  { min: 75, grade: "A", label: "质量与价格都说得过去，值得进入估值与建仓方案" },
  { min: 60, grade: "B", label: "有亮点也有短板，列入观察，等价格或催化剂" },
  { min: 45, grade: "C", label: "短板明显，默认不参与，除非有非常具体的理由" },
  { min: -1, grade: "D", label: "回避或高风险，只在有明确反转证据时重新评估" },
];

/** 阈值从高到低五档，落在最高一档得 5 分，依次往下，低于最后一档得 0 分。数值越大越好时用。 */
function rate(value, thresholds) {
  const n = num(value);
  if (n === null) return null;
  const index = thresholds.findIndex((threshold) => n >= threshold);
  return index === -1 ? 0 : 5 - index;
}

/** 数值越小越好时用：每超过一个阈值扣一分，全部不超过得 5 分。 */
function rateLow(value, thresholds) {
  const n = num(value);
  return n === null ? null : 5 - thresholds.filter((threshold) => n > threshold).length;
}

const entry = (key, score, reason) => ({ key, name: DIMENSIONS.find((dimension) => dimension.key === key).name, weight: DIMENSIONS.find((dimension) => dimension.key === key).weight, score: score === null ? null : clamp(score, 0, 5), reason });

/**
 * 系统初评。facts 是数据工具取回的指标，缺哪项就跳过依赖它的维度，返回的每一维都带分数和理由。
 * isFinancial 为真表示银行、证券、保险这类公司，盈利与负债的判断标准不同。
 */
export function autoScores(facts = {}, { isFinancial = false } = {}) {
  const out = [];

  const roe = num(facts.roe);
  out.push(entry("profitability", roe === null ? null : rate(roe, isFinancial ? [14, 11, 8, 4, 0] : [20, 15, 10, 5, 0]), roe === null ? "没有取到净资产收益率" : `滚动十二个月或最近年度净资产收益率 ${round(roe, 1)}%${isFinancial ? "，按金融类公司的标准" : ""}`));

  const growths = [facts.revenueGrowthTtm, facts.profitGrowthTtm].map(num);
  const known = growths.filter((value) => value !== null);
  if (!known.length) out.push(entry("growth", null, "没有取到收入或利润增速"));
  else {
    const average = round(mean(known), 1);
    let score = rate(average, [30, 15, 5, 0, -10]);
    let note = "";
    const latest = num(facts.latestQuarterProfitGrowth);
    if (latest !== null && latest < average - 20 && score > 0) {
      score -= 1;
      note = `；最近一个季度利润同比 ${round(latest, 1)}%，明显低于滚动增速，增长在放慢，扣 1 分`;
    }
    out.push(entry("growth", score, `滚动十二个月收入同比 ${growths[0] === null ? "未取到" : `${round(growths[0], 1)}%`}，归母净利润同比 ${growths[1] === null ? "未取到" : `${round(growths[1], 1)}%`}，取平均 ${average}%${note}`));
  }

  const conversion = num(facts.ocfToProfit);
  const ttmOcf = num(facts.ttmOcf);
  const ttmProfit = num(facts.ttmProfit);
  if (isFinancial) out.push(entry("cashQuality", null, "金融类公司的经营现金流不反映利润质量，这一维不适用"));
  else if (conversion === null) out.push(entry("cashQuality", null, "没有取到经营现金流与净利润的对照"));
  else {
    let score = rate(conversion, [1, 0.8, 0.6, 0.4, 0]);
    let note = "";
    if (conversion < 0) score = 0;
    if (ttmOcf !== null && ttmProfit !== null && ttmOcf < 0 && ttmProfit > 0) {
      score = Math.min(score, 1);
      note = "；滚动十二个月经营现金流为负而账面盈利，最多给 1 分";
    }
    out.push(entry("cashQuality", score, `近三年经营现金流合计是归母净利润合计的 ${round(conversion, 2)} 倍${note}`));
  }

  const debtRatio = num(facts.debtRatio);
  const netCash = num(facts.netCash);
  if (isFinancial) {
    const npl = num(facts.nplRatio);
    const coverage = num(facts.coverageRatio);
    out.push(entry("solvency", npl === null ? null : npl < 1 && coverage !== null && coverage >= 200 ? 5 : npl < 2 && (coverage === null || coverage >= 150) ? 4 : npl < 3 ? 3 : 2, npl === null ? "金融类公司需要不良率与拨备覆盖率，这次没有取到" : `不良率 ${round(npl, 2)}%，拨备覆盖率${coverage === null ? "未取到" : ` ${round(coverage)}%`}`));
  } else if (debtRatio === null) out.push(entry("solvency", null, "没有取到资产负债率"));
  else {
    const netCashPositive = netCash !== null && netCash > 0;
    const debtToOcf = num(facts.debtToOcf);
    // 有净现金的公司，负债多半是应付账款这类经营性负债；没有净现金的，看有息负债相对经营现金流的负担，比单看资产负债率更接近偿债能力
    const score = netCashPositive
      ? debtRatio < 40
        ? 5
        : 4
      : debtToOcf !== null
        ? Math.min(rateLow(debtToOcf, [1, 2, 3.5]), debtRatio > 80 ? 2 : 5)
        : debtRatio < 60
          ? 3
          : debtRatio < 70
            ? 2
            : debtRatio < 80
              ? 1
              : 0;
    const note = netCashPositive ? "货币资金类资产多于有息负债，是净现金" : netCash === null ? "净现金未取到" : "有息负债多于货币资金类资产";
    out.push(entry("solvency", score, `资产负债率 ${round(debtRatio, 1)}%，${note}${debtToOcf !== null && !netCashPositive ? `；有息负债是最近十二个月经营现金流的 ${round(debtToOcf, 1)} 倍` : ""}`));
  }

  const hard = (facts.accountingFlags ?? []).filter((flag) => flag && flag.level === "hard");
  const checked = num(facts.accountingChecks);
  if (!checked) out.push(entry("accounting", null, "没有可用的报表科目做会计质量检查"));
  else out.push(entry("accounting", 5 - hard.length, checked && hard.length ? `检查了 ${checked} 项，命中 ${hard.length} 项：${hard.map((flag) => flag.name).join("、")}` : `检查了 ${checked} 项，没有命中硬性红旗`));

  const percentile = num(facts.pePercentile) ?? num(facts.pbPercentile);
  const pe = num(facts.pe);
  if (percentile === null) out.push(entry("valuation", null, "没有取到估值分位数据"));
  else {
    let score = rateLow(percentile, [10, 30, 50, 75]);
    let note = "";
    if (pe !== null && pe <= 0) {
      score = 1;
      note = "；市盈率为负说明亏损，市盈率分位没有意义，只给 1 分";
    } else if (pe !== null && pe > 100) {
      score = Math.min(score, 2);
      note = "；市盈率超过 100 倍，最多给 2 分";
    }
    const label = num(facts.pePercentile) !== null && pe !== null && pe > 0 ? "市盈率" : "市净率";
    out.push(entry("valuation", score, `${label}处在近五年 ${round(percentile)}% 分位（数字越小越便宜）${note}`));
  }

  const conditions = [
    [facts.priceVsMa250, (v) => v > 0, "现价在年线上方"],
    [facts.ma60VsMa250, (v) => v > 0, "季线在年线上方"],
    [facts.priceVsMa20, (v) => v > 0, "现价在月线上方"],
    [facts.excess1y, (v) => v > 0, "近一年跑赢基准"],
    [facts.excess20d, (v) => v > 0, "近一月跑赢基准"],
  ];
  if (conditions.every(([value]) => num(value) === null)) out.push(entry("trend", null, "没有取到价格趋势数据"));
  else {
    const met = conditions.filter(([value, test]) => num(value) !== null && test(num(value)));
    out.push(entry("trend", met.length, `五项条件满足 ${met.length} 项：${met.map(([, , text]) => text).join("、") || "一项都不满足"}`));
  }

  if (num(facts.holderCountChangePct) === null && typeof facts.insiderNetBuying !== "boolean" && num(facts.pledgeRatio) === null && num(facts.unlockRatio6m) === null) out.push(entry("ownership", null, "这个市场没有取到股东与筹码数据"));
  else {
    let score = 3;
    const notes = [];
    const holderChange = num(facts.holderCountChangePct);
    if (holderChange !== null && holderChange <= -5) {
      score += 1;
      notes.push("股东户数减少超过 5%，筹码在集中");
    } else if (holderChange !== null && holderChange >= 5) {
      score -= 1;
      notes.push("股东户数增加超过 5%，筹码在分散");
    }
    if (facts.insiderNetBuying === true) {
      score += 1;
      notes.push("近一年重要股东净增持");
    } else if (facts.insiderNetBuying === false) {
      score -= 1;
      notes.push("近一年重要股东净减持");
    }
    const pledge = num(facts.pledgeRatio);
    if (pledge !== null && pledge > 30) {
      score -= 2;
      notes.push(`控股股东质押比例 ${round(pledge)}%，超过 30%`);
    } else if (pledge !== null && pledge > 10) {
      score -= 1;
      notes.push(`控股股东质押比例 ${round(pledge)}%`);
    }
    const unlock = num(facts.unlockRatio6m);
    if (unlock !== null && unlock > 10) {
      score -= 2;
      notes.push(`未来半年解禁占流通盘 ${round(unlock)}%，超过 10%`);
    } else if (unlock !== null && unlock > 3) {
      score -= 1;
      notes.push(`未来半年解禁占流通盘 ${round(unlock)}%`);
    }
    out.push(entry("ownership", score, notes.length ? notes.join("；") : "取到的筹码数据里没有明显信号，给中性分"));
  }

  const consensus = num(facts.consensusGrowthNext);
  if (consensus === null) out.push(entry("catalyst", null, "没有取到卖方盈利预测，预期这一维留空，由研报与新闻补充"));
  else out.push(entry("catalyst", rate(consensus, [25, 15, 8, 0, -10]), `卖方一致预期的下一年度每股收益同比 ${round(consensus, 1)}%`));

  const isSt = facts.isSt === true;
  const risks = (facts.riskEvents ?? []).filter(Boolean);
  if (isSt) out.push(entry("eventRisk", 0, "名称带 ST，属于风险警示股票"));
  else if (facts.riskScanned !== true) out.push(entry("eventRisk", null, "还没有做事件风险检索，取快照时把 withNews 设为 true 可以补上"));
  else {
    const high = risks.filter((event) => event.severity === "high").length;
    const medium = risks.filter((event) => event.severity !== "high").length;
    out.push(entry("eventRisk", Math.max(0, 4 - high - (medium >= 2 ? 1 : 0)), risks.length ? `检索到 ${risks.length} 个风险事件：${risks.map((event) => event.name).join("、")}` : "在公告、业绩预告和新闻标题里没有检索到风险事件"));
  }
  return out;
}

function totalScore(scores) {
  const available = scores.filter((item) => item.score !== null);
  const weight = available.reduce((sum, item) => sum + item.weight, 0);
  return {
    total: weight ? round((available.reduce((sum, item) => sum + item.weight * item.score, 0) * 100) / (weight * 5)) : null,
    coverage: `${available.length}/${scores.length}`,
    coveredWeight: weight,
  };
}

export const gradeOf = (total) => (total === null ? null : GRADES.find((level) => total >= level.min));

function validateScores(scores) {
  if (!Array.isArray(scores) || !scores.length) return "需要给出各维度的评分 scores";
  const seen = new Set();
  for (const item of scores) {
    if (!DIM_KEYS.includes(item?.key)) return `未知的维度 ${String(item?.key)}，可用维度：${DIM_KEYS.join("、")}`;
    if (seen.has(item.key)) return `维度 ${item.key} 重复`;
    seen.add(item.key);
    if (item.score === null) {
      // 不适用的维度要写明原因，方便读者判断结论的覆盖面
      if (!String(item.reason ?? "").trim().startsWith("不适用")) return `维度 ${item.key} 判为不适用时，reason 请以「不适用」开头并写明原因`;
      continue;
    }
    if (typeof item.score !== "number" || item.score < 0 || item.score > 5) return `维度 ${item.key} 的分数要在 0 到 5 之间，不适用填 null`;
    if (!String(item.reason ?? "").trim()) return `维度 ${item.key} 需要写明打分理由`;
  }
  return null;
}

/**
 * 分析师定稿：十维评分、评估价值、三情景目标价与概率，汇总成总分、等级、安全边际与期望回报，并提示前后矛盾之处。
 * auto 是系统初评，用来在分析师大幅改分时要求写明理由。
 */
export function finalizeScorecard({ scores, price, fairValue, scenarios, auto } = {}) {
  const error = validateScores(scores);
  if (error) return { error };
  const merged = DIMENSIONS.map((dimension) => {
    const mine = scores.find((item) => item.key === dimension.key);
    const system = auto?.find((item) => item.key === dimension.key);
    const item = { ...dimension, score: mine?.score ?? null, reason: mine?.reason ?? "本次没有评分" };
    if (mine?.overrideReason) item.overrideReason = String(mine.overrideReason);
    if (system) {
      item.systemScore = system.score;
      if (mine && mine.score !== null && system.score !== null && Math.abs(mine.score - system.score) >= 3 && !mine.overrideReason) {
        item.warning = `与系统初评相差 ${Math.abs(mine.score - system.score)} 分，请在 overrideReason 里写明依据`;
      }
    }
    return item;
  });
  const missing = merged.filter((item) => item.score === null && item.reason === "本次没有评分");
  if (missing.length) return { error: `这些维度还没有评分：${missing.map((item) => item.name).join("、")}；确实不适用的把 score 设为 null、reason 写成「不适用」并在 overrideReason 里说明原因` };
  const summary = totalScore(merged);
  const warnings = merged.map((item) => item.warning).filter(Boolean);
  const scenario = scenarios ? scenarioExpectation({ price, scenarios }) : null;
  if (scenario?.error) return { error: scenario.error };
  const mos = num(fairValue) !== null ? marginOfSafety(price, fairValue) : null;
  const total = summary.total;
  if (total !== null && mos !== null) {
    if (total >= 75 && mos < 0) warnings.push("评分在 A 档，但现价高于评估价值：好公司不等于好价格，结论应落在等待而不是买入");
    if (total < 45 && mos > 30) warnings.push("评分在 D 档而现价大幅低于评估价值：便宜可能来自基本面恶化，先排除价值陷阱");
  }
  if (scenario && Math.abs(scenario.probabilitySum - 100) > 1) warnings.push(`情景概率合计 ${scenario.probabilitySum}%，不是 100%`);
  if (scenario && scenario.expectedReturnPct !== null && mos !== null && Math.sign(scenario.expectedReturnPct) !== Math.sign(mos) && Math.abs(mos) > 5) warnings.push("情景期望回报与安全边际方向相反，请核对目标价或评估价值的依据");
  if (scenario && Number(summary.coveredWeight) < 70) warnings.push(`只评了权重 ${summary.coveredWeight}% 的维度，结论的可信度有限`);
  return {
    dimensions: merged,
    total,
    coverage: summary.coverage,
    grade: gradeOf(total),
    marginOfSafetyPct: mos,
    scenarios: scenario,
    warnings,
  };
}
