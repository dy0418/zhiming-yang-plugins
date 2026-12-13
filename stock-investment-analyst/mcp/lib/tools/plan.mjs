// 决策工具：评分卡定稿与仓位方案。
import { num } from "../format.mjs";
import { DIMENSIONS, finalizeScorecard } from "../quant/scorecard.mjs";
import { positionPlan } from "../quant/sizing.mjs";
import { closesOf, volatility } from "../quant/stats.mjs";
import { presentQuote } from "./quotes.mjs";
import { getQuote, priceHistory, resolveTarget } from "./shared.mjs";

const SYMBOL = { type: "string", description: "股票代码或名称；给了会用它的市场、板块规则和现价做默认值" };

export default [
  {
    name: "stock_scorecard",
    description: "投资评分卡定稿：十个维度各给 0 到 5 分与理由（不适用给 null），可附评估价值与三情景目标价概率。工具算出加权总分、等级、安全边际、情景期望回报与盈亏平衡胜率，并提示前后矛盾的地方，比如评分高但价格高于评估价值、与系统初评相差过大却没写依据、概率合计不是 100。结论段应当由这里的数字推出来。",
    inputSchema: {
      type: "object",
      properties: {
        scores: {
          type: "array",
          description: `十个维度各一项，key 取 ${DIMENSIONS.map((item) => item.key).join("、")}`,
          items: {
            type: "object",
            properties: {
              key: { type: "string", description: "维度键名" },
              score: { type: ["number", "null"], description: "0 到 5 分；不适用填 null" },
              reason: { type: "string", description: "打分理由，要带具体数字；不适用时以「不适用」开头写原因" },
              overrideReason: { type: "string", description: "与系统初评相差 3 分及以上时必须写明依据" },
            },
            required: ["key", "score", "reason"],
          },
        },
        price: { type: "number", description: "现价" },
        fairValue: { type: "number", description: "评估价值，通常是基准情景的每股价值" },
        scenarios: {
          type: "array",
          description: "悲观、基准、乐观三个情景",
          items: { type: "object", properties: { name: { type: "string" }, target: { type: "number", description: "目标价" }, prob: { type: "number", description: "概率，百分数" } }, required: ["name", "target", "prob"] },
        },
        systemScores: { type: "array", description: "stock_snapshot 返回的 systemScores，用来对照改分幅度", items: { type: "object" } },
      },
      required: ["scores"],
    },
    run(ctx, args) {
      const result = finalizeScorecard({ scores: args.scores, price: args.price, fairValue: args.fairValue, scenarios: args.scenarios, auto: Array.isArray(args.systemScores) ? args.systemScores : undefined });
      if (result.error) return result;
      return {
        ...result,
        decisionGuide: [
          "等级 A 且安全边际不低于 20%：可以进入建仓方案；等级 A 但安全边际为负：结论是等待，给出买入区间",
          "等级 B：列入观察，写清等什么价格或什么催化剂",
          "等级 C 或 D：默认回避，除非有具体理由并写明为什么不适用评分",
          "情景概率必须与基本面判断一致，不能为了得到正期望临时调数",
        ],
        dimensions: DIMENSIONS.map((item) => `${item.key}（${item.name}，权重 ${item.weight}）`).join("、"),
      };
    },
  },
  {
    name: "stock_position_plan",
    description: "仓位方案：先定买入价与证伪价位，再按单笔风险预算算出可买股数，用仓位上限和凯利比例封顶，按交易单位取整，并估算往返费用、盈亏平衡价与分批计划。参数不全时工具会说明缺什么。",
    inputSchema: {
      type: "object",
      properties: {
        symbol: SYMBOL,
        accountSize: { type: "number", description: "投资总资产，元" },
        price: { type: "number", description: "买入价；不给且给了 symbol 时用现价" },
        stop: { type: "number", description: "证伪价位：跌到这里说明买入逻辑失效" },
        stopPct: { type: "number", description: "证伪价位离买入价的百分比，与 stop 二选一" },
        maxRiskPct: { type: "number", description: "单笔最多亏总资产的百分之几，默认 1" },
        maxPositionPct: { type: "number", description: "单只股票市值占总资产的上限，默认 20" },
        winProb: { type: "number", description: "上涨概率，百分数；给了会再用凯利比例封顶" },
        winPct: { type: "number", description: "看对时的涨幅，百分数" },
        lossPct: { type: "number", description: "看错时的跌幅，百分数" },
        conviction: { type: "integer", enum: [1, 2, 3], description: "信心档：1 低、2 中、3 高，决定用几分之一个凯利，默认 2" },
        dailyVolPct: { type: "number", description: "日波动率，百分数；不给且给了 symbol 时用最近 20 日的历史波动" },
        target: { type: "number", description: "目标价，用来算盈亏比" },
        tranchePrices: { type: "array", items: { type: "number" }, description: "分批买入的三个价位，不给则只标第一批用买入价" },
        costs: { type: "object", description: "覆盖默认交易成本，可选 commissionPct、minCommission、stampBuyPct、stampSellPct、otherPct，单位都是百分数或元" },
      },
      required: ["accountSize"],
    },
    async run(ctx, args) {
      const merged = { ...args };
      // 给了标的就用它的市场、板块规则、现价和近期波动补默认值
      if (args.symbol) {
        const target = await resolveTarget(ctx, args.symbol);
        merged.market ??= target.market;
        merged.code ??= target.code;
        merged.name ??= target.name;
        if (num(merged.price) === null) merged.price = presentQuote(await getQuote(ctx, target), target.kind, target.market).price;
        if (num(merged.dailyVolPct) === null) {
          merged.dailyVolPct = null;
          try {
            const { adj } = await priceHistory(ctx, target.secid, { years: 1 });
            merged.dailyVolPct = volatility(closesOf(adj), 20)?.dailyPct ?? null;
          } catch {
            merged.dailyVolPct = null;
          }
        }
      }
      const result = positionPlan(merged);
      if (result.error) return result;
      return { ...result, note: "shares 是按交易单位取整后的可买股数，binding 是最终起约束作用的条件；positionValue、riskBudget、riskAmount 的单位是元" };
    },
  },
];
