// 仓位方案：先按单笔风险预算算股数，再用仓位上限和凯利比例封顶，最后按交易单位取整并估算往返成本。
import { num, round, roundPrice } from "../format.mjs";
import { aBoard } from "../identity.mjs";
import { kelly } from "./valuation.mjs";

// 各市场的默认交易成本，单位是百分数。这些是通行费率的近似值，各券商不同，调用方可以用 costs 覆盖。
export const DEFAULT_COSTS = {
  CN: { commissionPct: 0.025, minCommission: 5, stampBuyPct: 0, stampSellPct: 0.05, otherPct: 0.001, note: "A股默认按佣金万 2.5（单笔最低 5 元）、卖出印花税 0.05%、双向过户费 0.001% 估算，这是近似值，以你的券商为准" },
  HK: { commissionPct: 0.03, minCommission: 0, stampBuyPct: 0.1, stampSellPct: 0.1, otherPct: 0.00965, note: "港股默认按佣金万 3、双向印花税 0.1%、双向交易与结算杂费约 0.00965% 估算；每手股数各股不同，这里不取整" },
  US: { commissionPct: 0, minCommission: 0, stampBuyPct: 0, stampSellPct: 0, otherPct: 0, note: "美股默认按零佣金估算，未计监管费、汇兑成本与预扣税" },
};

// 信心三档对应的凯利系数：高信心用半个凯利，中信心四分之一，低信心八分之一。全凯利的波动大多数人都拿不住。
const KELLY_FRACTION = { 3: 0.5, 2: 0.25, 1: 0.125 };

/** 按交易单位向下取整：A 股按板块的每手股数与递增单位，港股美股不取整。 */
export function roundLot(shares, { market, code = "", name = "" }) {
  if (!(shares > 0)) return 0;
  if (market !== "CN") return Math.floor(shares);
  const board = aBoard(code, name);
  if (shares < board.lot) return 0;
  return board.lot + Math.floor((shares - board.lot) / board.step) * board.step;
}

/** 一次买卖的合计费用与盈亏平衡价。 */
export function tradeCosts(shares, price, cost) {
  const count = num(shares);
  const p = num(price);
  if (!(count > 0) || !(p > 0)) return null;
  const side = (amount, stampPct) => Math.max((amount * num(cost.commissionPct)) / 100, num(cost.minCommission) ?? 0) + (amount * (num(stampPct) + num(cost.otherPct))) / 100;
  const buyCost = side(count * p, cost.stampBuyPct);
  const buyTotal = count * p + buyCost;
  const passThroughSell = (num(cost.stampSellPct) + num(cost.otherPct)) / 100;
  const proportional = buyTotal / count / (1 - passThroughSell - num(cost.commissionPct) / 100);
  // 卖出佣金不到最低佣金时按最低佣金算，盈亏平衡价会略高一点
  const atMinimum = (count * proportional * num(cost.commissionPct)) / 100 < (num(cost.minCommission) ?? 0);
  const breakeven = atMinimum ? (buyTotal + (num(cost.minCommission) ?? 0)) / count / (1 - passThroughSell) : proportional;
  const sellCost = side(count * breakeven, cost.stampSellPct);
  const roundTrip = buyCost + sellCost;
  return { buyCost: round(buyCost), sellCost: round(sellCost), roundTrip: round(roundTrip), roundTripPct: round((roundTrip / (count * p)) * 100, 3), breakeven: roundPrice(breakeven) };
}

/**
 * 仓位方案。核心是一条：先定证伪价位，再定这笔交易最多亏多少钱，股数是两者相除的结果，而不是看好看程度。
 * accountSize 是投资总资产，price 是买入价，stop 是证伪价位（或用 stopPct 给百分比）。
 */
export function positionPlan({ accountSize, price, stop, stopPct, maxRiskPct = 1, maxPositionPct = 20, market = "CN", code = "", name = "", winProb, winPct, lossPct, conviction = 2, dailyVolPct, target, costs = {}, tranchePrices }) {
  const size = num(accountSize);
  const p = num(price);
  if (!(size > 0)) return { error: "accountSize 投资总资产必须大于 0" };
  if (!(p > 0)) return { error: "price 买入价必须大于 0" };
  const riskPct = num(maxRiskPct);
  const capPct = num(maxPositionPct);
  if (!(riskPct > 0 && riskPct <= 100)) return { error: "maxRiskPct 单笔风险预算要在 0 到 100 之间，常用 0.5 到 2" };
  if (!(capPct > 0 && capPct <= 100)) return { error: "maxPositionPct 单只股票仓位上限要在 0 到 100 之间" };
  if (!KELLY_FRACTION[num(conviction)]) return { error: "conviction 信心档取 1、2、3" };
  const cost = { ...DEFAULT_COSTS[market], ...costs };
  const warnings = [];

  let stopPrice = num(stop);
  if (stopPrice === null && num(stopPct) !== null) stopPrice = roundPrice(p * (1 - num(stopPct) / 100));
  if (stopPrice !== null && stopPrice >= p) return { error: "证伪价位必须低于买入价，这里只算做多方向" };
  const perShareRisk = stopPrice === null ? null : p - stopPrice;
  if (perShareRisk === null) warnings.push("没有给证伪价位：下面的股数只受仓位上限约束，是上限而不是按风险算出的仓位，建议先写清什么情况说明判断错了、对应什么价位");

  const riskBudget = (size * riskPct) / 100;
  const byRisk = perShareRisk === null ? null : Math.floor(riskBudget / perShareRisk);
  const byCap = Math.floor(((size * capPct) / 100) / p);
  let shares = byRisk === null ? byCap : Math.min(byRisk, byCap);
  let binding = byRisk === null || byCap <= byRisk ? "仓位上限" : "风险预算";

  // 凯利比例：有胜率和盈亏幅度时再封一次顶，没有统计优势就是 0 股
  const odds = kelly({ winProb, winPct, lossPct });
  let kellyPlan = null;
  if (odds) {
    const fraction = KELLY_FRACTION[num(conviction)];
    const stakePct = Math.max(odds.fullPct, 0) * fraction;
    const byKelly = Math.floor(((size * stakePct) / 100) / p);
    kellyPlan = { fullKellyPct: odds.fullPct, fraction, stakePct: round(stakePct), shares: byKelly };
    if (odds.fullPct <= 0) warnings.push("按给出的胜率与盈亏幅度，凯利比例不为正：这笔交易没有统计上的优势，建议不做");
    if (byKelly < shares) {
      shares = byKelly;
      binding = "凯利比例";
    }
  }

  const lot = roundLot(shares, { market, code, name });
  if (shares > 0 && lot === 0) {
    const unit = market === "CN" ? `${aBoard(code, name).board}每手 ${aBoard(code, name).lot} 股` : "一个交易单位";
    warnings.push(`按${binding}只能买 ${shares} 股，不足${unit}：放弃这次机会或等更有利的买点，不要为了凑整放大风险`);
  }

  const board = market === "CN" ? aBoard(code, name) : null;
  const positionValue = lot * p;
  const riskAmount = perShareRisk === null ? null : lot * perShareRisk;
  const costsOut = tradeCosts(lot || Math.max(shares, 1), p, cost);
  const stopDistancePct = perShareRisk === null ? null : round((perShareRisk / p) * 100, 1);
  if (stopDistancePct !== null && num(dailyVolPct) !== null && stopDistancePct < 1.5 * num(dailyVolPct)) warnings.push(`证伪价位离买入价只有 ${stopDistancePct}%，不到日波动率 ${num(dailyVolPct)}% 的 1.5 倍，很容易被日常波动触发：要么把价位放到逻辑真正失效的地方，要么相应减小仓位`);
  if (stopDistancePct !== null && stopDistancePct > 30) warnings.push(`证伪价位距离买入价 ${stopDistancePct}%，单笔风险预算下仓位会很小，确认这个价位对应的是基本面判断失效而不是随手设的`);

  // 分批：默认三批，第一批一半，后面两批依次三成、两成；也可以给每批的价位
  const weights = [0.5, 0.3, 0.2];
  const prices = Array.isArray(tranchePrices) && tranchePrices.length ? tranchePrices : [p, null, null];
  const tranches = [];
  if (lot > 0) {
    let used = 0;
    weights.slice(0, -1).forEach((weight, i) => {
      const count = roundLot(lot * weight, { market, code, name });
      tranches.push({ tranche: i + 1, shares: count, price: num(prices[i]) ?? null });
      used += count;
    });
    tranches.push({ tranche: weights.length, shares: lot - used, price: num(prices[weights.length - 1]) ?? null });
  }

  return {
    market,
    board: board?.board ?? null,
    shares: lot,
    positionValue: round(positionValue),
    weightPct: round((positionValue / size) * 100, 2),
    binding,
    limitByRisk: byRisk,
    limitByCap: byCap,
    limitByKelly: kellyPlan?.shares ?? null,
    stopPrice,
    stopDistancePct,
    riskBudget: round(riskBudget),
    riskAmount: riskAmount === null ? null : round(riskAmount + (costsOut?.roundTrip ?? 0)),
    riskPctOfAccount: riskAmount === null ? null : round(((riskAmount + (costsOut?.roundTrip ?? 0)) / size) * 100, 3),
    rewardRiskRatio: perShareRisk > 0 && num(target) > 0 ? round((num(target) - p) / perShareRisk, 2) : null,
    kelly: kellyPlan,
    costs: costsOut ? { ...costsOut, note: cost.note } : null,
    tranches,
    warnings,
  };
}
