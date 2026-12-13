// 估值模型：现金流折现、股利折现、反推增长率、倍数、PB-ROE 与情景期望。全部是纯函数，比率的单位都是百分数。
import { num, round } from "../format.mjs";

/** 在区间内求单调函数的根，两端同号说明根不在区间里。 */
function solveRoot(fn, low, high) {
  const atLow = fn(low);
  const atHigh = fn(high);
  if (!Number.isFinite(atLow) || !Number.isFinite(atHigh) || atLow * atHigh > 0) return null;
  let lo = low;
  let hi = high;
  for (let i = 0; i < 200; i += 1) {
    const mid = (lo + hi) / 2;
    if ((fn(mid) > 0) === (atLow > 0)) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

/** 分阶段增长：stages 是 [{ years, growth }]，返回从第 1 年到最后一年的各年金额。 */
export function stagedFlows(base, stages) {
  const flows = [];
  let value = base;
  for (const stage of stages) {
    for (let i = 0; i < stage.years; i += 1) {
      value *= 1 + num(stage.growth) / 100;
      flows.push(value);
    }
  }
  return flows;
}

function validateStages(stages) {
  if (!Array.isArray(stages) || !stages.length) return "至少需要一个增长阶段";
  if (stages.length > 5) return "增长阶段最多 5 段";
  for (const stage of stages) {
    if (!stage || !Number.isInteger(stage.years) || stage.years < 1) return "每个阶段的年数 years 必须是正整数";
    if (num(stage.growth) === null) return "每个阶段都需要增长率 growth";
  }
  if (stages.reduce((sum, stage) => sum + stage.years, 0) > 30) return "预测年限合计不能超过 30 年";
  return null;
}

/** 折现的中间结果，不取整：反推增长率要在这些值上求解，取整会让函数出现平台。 */
function dcfEquity({ baseCashFlow, stages, discountRate, terminalGrowth, netCash }) {
  const rate = discountRate / 100;
  const growth = terminalGrowth / 100;
  const flows = stagedFlows(baseCashFlow, stages);
  const pvExplicit = flows.reduce((sum, flow, i) => sum + flow / (1 + rate) ** (i + 1), 0);
  const pvTerminal = ((flows[flows.length - 1] * (1 + growth)) / (rate - growth)) / (1 + rate) ** flows.length;
  const enterpriseValue = pvExplicit + pvTerminal;
  return { flows, pvExplicit, pvTerminal, enterpriseValue, equityValue: enterpriseValue + netCash };
}

/**
 * 现金流折现的每股价值。baseCashFlow 是基期企业自由现金流，netCash 是要加到股权价值上的净现金，
 * shares 是总股本。三个金额的单位要一致（都用亿或都用元），算出来的每股价值与股价同单位。
 */
export function dcf({ baseCashFlow, stages, discountRate, terminalGrowth, netCash = 0, shares }) {
  const base = num(baseCashFlow);
  const count = num(shares);
  if (!(base > 0)) return { error: "基期自由现金流必须大于 0；为负时先判断是投入期还是经营恶化，DCF 不适用" };
  if (!(count > 0)) return { error: "总股本必须大于 0" };
  if (!(num(discountRate) > 0)) return { error: "折现率必须大于 0" };
  if (!(num(terminalGrowth) > -100 && num(terminalGrowth) < num(discountRate))) return { error: "永续增长率必须小于折现率" };
  const stageError = validateStages(stages);
  if (stageError) return { error: stageError };
  const { flows, pvExplicit, pvTerminal, enterpriseValue, equityValue } = dcfEquity({ baseCashFlow: base, stages, discountRate: num(discountRate), terminalGrowth: num(terminalGrowth), netCash: num(netCash) ?? 0 });
  return {
    perShare: round(equityValue / count, 2),
    enterpriseValue: round(enterpriseValue),
    equityValue: round(equityValue),
    pvExplicit: round(pvExplicit),
    pvTerminal: round(pvTerminal),
    terminalSharePct: enterpriseValue > 0 ? round((pvTerminal / enterpriseValue) * 100, 1) : null,
    forecastYears: flows.length,
  };
}

/** 折现率与永续增长率各加减一步的每股价值表，一步默认 1 个百分点。 */
export function dcfSensitivity(params, step = 1) {
  const rows = [-step, 0, step].map((offset) => num(params.discountRate) + offset);
  const columns = [-step, 0, step].map((offset) => num(params.terminalGrowth) + offset);
  return {
    discountRates: rows,
    terminalGrowths: columns,
    values: rows.map((rate) => columns.map((growth) => dcf({ ...params, discountRate: rate, terminalGrowth: growth }).perShare ?? null)),
  };
}

/** 多阶段股利折现的每股价值。dps 是基期每股股息。 */
export function ddm({ dps, stages, discountRate, terminalGrowth }) {
  const base = num(dps);
  const rate = num(discountRate) / 100;
  const growth = num(terminalGrowth) / 100;
  if (!(base > 0)) return { error: "基期每股股息必须大于 0；不分红或分红不稳定的公司不适合股利折现" };
  if (!(rate > 0)) return { error: "要求回报率必须大于 0" };
  if (!(growth > -1 && growth < rate)) return { error: "永续股息增长率必须小于要求回报率" };
  const stageError = validateStages(stages);
  if (stageError) return { error: stageError };
  const flows = stagedFlows(base, stages);
  const pvExplicit = flows.reduce((sum, flow, i) => sum + flow / (1 + rate) ** (i + 1), 0);
  const pvTerminal = ((flows[flows.length - 1] * (1 + growth)) / (rate - growth)) / (1 + rate) ** flows.length;
  return { perShare: round(pvExplicit + pvTerminal, 2), pvExplicit: round(pvExplicit, 2), pvTerminal: round(pvTerminal, 2), terminalSharePct: round((pvTerminal / (pvExplicit + pvTerminal)) * 100, 1) };
}

/** 按现价买入、股息按给定路径增长时的隐含年化回报率，也就是让股利折现值等于现价的折现率。 */
export function impliedReturn({ price, dps, stages, terminalGrowth }) {
  const base = num(dps);
  const growth = num(terminalGrowth) / 100;
  if (!(base > 0) || !(num(price) > 0)) return { error: "现价与基期每股股息都必须大于 0" };
  const stageError = validateStages(stages);
  if (stageError) return { error: stageError };
  const flows = stagedFlows(base, stages);
  const present = (rate) => flows.reduce((sum, flow, i) => sum + flow / (1 + rate) ** (i + 1), 0) + ((flows[flows.length - 1] * (1 + growth)) / (rate - growth)) / (1 + rate) ** flows.length;
  // 折现率越高现值越小，在折现率轴上函数单调递减，解在折现率高于永续增长率的一侧
  const rate = solveRoot((value) => present(value) - num(price), growth + 1e-6, 5);
  return rate === null ? { error: "在 0 到 500 的回报率范围内无解，请检查股息路径与永续增长率" } : { annualReturnPct: round(rate * 100, 2) };
}

/**
 * 反推增长率：未来若干年自由现金流按同一个速度增长，多高的增速才能让折现值等于当前市值。
 * 市值用 price 乘 shares，或者直接给 marketCap，单位与 baseCashFlow 一致。
 */
export function reverseDcf({ marketCap, price, shares, baseCashFlow, netCash = 0, years = 10, discountRate, terminalGrowth }) {
  const cap = num(marketCap) ?? (num(price) !== null && num(shares) !== null ? num(price) * num(shares) : null);
  const base = num(baseCashFlow);
  const rate = num(discountRate) / 100;
  const growth = num(terminalGrowth) / 100;
  if (!(cap > 0)) return { error: "市值必须大于 0，给 marketCap 或 price 与 shares" };
  if (!(base > 0)) return { error: "基期自由现金流必须大于 0，亏损或自由现金流为负的公司无法用反推法" };
  if (!(rate > 0) || !(growth > -1 && growth < rate)) return { error: "折现率必须大于永续增长率，且都要在合理范围" };
  if (!(Number.isInteger(years) && years >= 3 && years <= 30)) return { error: "预测年限取 3 到 30 的整数" };
  const cash = num(netCash) ?? 0;
  const equityAt = (g) => dcfEquity({ baseCashFlow: base, stages: [{ years, growth: g }], discountRate: num(discountRate), terminalGrowth: num(terminalGrowth), netCash: cash }).equityValue;
  const implied = solveRoot((g) => equityAt(g) - cap, -60, 150);
  if (implied === null) return { error: "在每年 -60% 到 150% 之间找不到让折现值等于市值的增长率" };
  // 只看永续期的对照值：企业价值等于下一年自由现金流除以折现率减增长率
  const enterpriseCap = cap - cash;
  const gordon = enterpriseCap > 0 ? rate - base / enterpriseCap : NaN;
  return {
    impliedGrowthPct: round(implied, 2),
    forecastYears: years,
    gordonImpliedPct: Number.isFinite(gordon) ? round(gordon * 100, 2) : null,
    note: "impliedGrowthPct 是市场现价隐含的未来若干年复合增速；gordonImpliedPct 只按永续期粗算，仅作对照，不是同一个口径",
  };
}

/** 倍数估值：每股收益或每股净资产乘以三档倍数。 */
export function multipleValuation({ eps, bps, pe, pb }) {
  const out = {};
  const levels = (value) => (value && typeof value === "object" ? value : null);
  if (levels(pe) && num(eps) > 0) {
    const table = levels(pe);
    out.pe = { eps: num(eps), values: Object.fromEntries(["bear", "base", "bull"].filter((key) => num(table[key]) > 0).map((key) => [key, round(num(eps) * num(table[key]), 2)])) };
  }
  if (levels(pb) && num(bps) > 0) {
    const table = levels(pb);
    out.pb = { bps: num(bps), values: Object.fromEntries(["bear", "base", "bull"].filter((key) => num(table[key]) > 0).map((key) => [key, round(num(bps) * num(table[key]), 2)])) };
  }
  return Object.keys(out).length ? out : { error: "至少给一组：eps 加 pe 三档，或 bps 加 pb 三档；亏损公司的市盈率为负，倍数没有意义" };
}

/** 合理市净率：净资产收益率高出增长率的部分，与要求回报高出增长率的部分之比。要求两者都高于增长率。 */
export function justifiedPb({ roe, requiredReturn, growth }) {
  const r = num(roe);
  const k = num(requiredReturn);
  const g = num(growth);
  if (r === null || k === null || g === null) return { error: "需要 roe、requiredReturn、growth 三个百分数" };
  if (!(k > g)) return { error: "要求回报率必须高于增长率" };
  if (r <= g) return { error: "净资产收益率不高于增长率，这个口径下算不出正的合理市净率" };
  return { justifiedPb: round((r - g) / (k - g), 2), note: "由 P/B 等于 (ROE 减 g) 除以 (r 减 g) 推出，适用于净资产能代表盈利能力的金融类与重资产公司" };
}

/** 安全边际：评估价值高于现价的幅度，占评估价值的比例。 */
export function marginOfSafety(price, fairValue) {
  const p = num(price);
  const f = num(fairValue);
  if (!(p > 0) || !(f > 0)) return null;
  return round(((f - p) / f) * 100, 1);
}

/**
 * 情景期望：各情景的目标价与概率，算期望目标价、期望回报、盈亏比与两情形近似下的盈亏平衡胜率。
 */
export function scenarioExpectation({ price, scenarios }) {
  const p = num(price);
  if (!(p > 0)) return { error: "现价必须大于 0" };
  if (!Array.isArray(scenarios) || scenarios.length < 2) return { error: "至少需要两个情景" };
  let total = 0;
  let expected = 0;
  const rows = [];
  for (const scenario of scenarios) {
    const prob = num(scenario.prob);
    const target = num(scenario.target);
    if (prob === null || target === null || !(prob >= 0) || !(target > 0)) return { error: "每个情景都需要概率 prob 与大于 0 的目标价 target" };
    total += prob;
    expected += (prob / 100) * target;
    rows.push({ name: String(scenario.name ?? ""), prob, target, returnPct: round((target / p - 1) * 100, 1) });
  }
  const upsides = rows.filter((row) => row.returnPct > 0).map((row) => row.returnPct);
  const downsides = rows.filter((row) => row.returnPct < 0).map((row) => Math.abs(row.returnPct));
  const best = upsides.length ? Math.max(...upsides) : 0;
  const worst = downsides.length ? Math.max(...downsides) : 0;
  return {
    scenarios: rows,
    probabilitySum: round(total, 1),
    expectedTarget: round(expected, 2),
    expectedReturnPct: round((expected / p - 1) * 100, 1),
    payoffRatio: best > 0 && worst > 0 ? round(best / worst, 2) : null,
    breakEvenProbPct: best > 0 && worst > 0 ? round((worst / (best + worst)) * 100, 1) : null,
    note: "breakEvenProbPct 是只看最大上涨与最大下跌两个幅度时，让期望为零的上涨概率；概率合计不为 100 时结果无效",
  };
}

/** 凯利公式：胜率与盈亏幅度换成满仓比例，再乘信心系数。 */
export function kelly({ winProb, winPct, lossPct }) {
  const p = num(winProb) / 100;
  const win = num(winPct);
  const loss = num(lossPct);
  if (p === null || win === null || loss === null || !(win > 0) || !(loss > 0) || p < 0 || p > 1) return null;
  const odds = win / loss;
  const full = p - (1 - p) / odds;
  return { fullPct: round(full * 100, 2), halfPct: round(full * 50, 2), quarterPct: round(full * 25, 2) };
}
