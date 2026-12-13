// 估值模型工具：参数由分析师给，工具只负责算对，并给出敏感性表和口径提醒。
import { num } from "../format.mjs";
import { dcf, dcfSensitivity, ddm, impliedReturn, justifiedPb, marginOfSafety, multipleValuation, reverseDcf, scenarioExpectation } from "../quant/valuation.mjs";

const UNIT_NOTE = "金额单位要一致：baseCashFlow、netCash、marketCap 都用亿，shares 用亿股，算出的每股价值与股价同单位；比率都用百分数，8 表示 8%";

const MODELS = {  dcf: (args) => {
    const result = dcf(args);
    if (result.error) return result;
    const step = num(args.step) > 0 && num(args.step) <= 5 ? num(args.step) : 1;
    return {
      model: "dcf",
      ...result,
      sensitivity: dcfSensitivity(args, step),
      marginOfSafetyPct: marginOfSafety(args.price, result.perShare),
      note: [
        "perShare 是每股内在价值；terminalSharePct 是永续期现值占企业价值的比例，超过七成说明结论几乎全靠永续假设",
        "sensitivity 是折现率与永续增长率各加减一步的每股价值表",
        UNIT_NOTE,
      ],
    };
  },
  ddm: (args) => {
    const result = ddm(args);
    if (result.error) return result;
    return { model: "ddm", ...result, marginOfSafetyPct: marginOfSafety(args.price, result.perShare), note: ["适合分红稳定、派息政策清晰的公司；stage 里前几年的股息增速应与利润增速和派息率对得上", UNIT_NOTE] };
  },
  implied_return: (args) => impliedReturn(args),
  reverse_dcf: (args) => reverseDcf(args),
  multiple: (args) => {
    const result = multipleValuation(args);
    if (result.error || !(num(args.price) > 0)) return result;
    const upside = (values) => (values ? Object.fromEntries(Object.entries(values).map(([level, value]) => [level, { value, upsidePct: Math.round(((value / num(args.price)) - 1) * 1000) / 10 }])) : null);
    return { model: "multiple", pe: result.pe ? { eps: result.pe.eps, values: upside(result.pe.values) } : undefined, pb: result.pb ? { bps: result.pb.bps, values: upside(result.pb.values) } : undefined, note: "倍数法适合做交叉验证：三档倍数应参照自身历史分位与同业中位数来定，并在报告里写明依据" };
  },
  pb_roe: (args) => {
    const result = justifiedPb(args);
    if (result.error) return result;
    const current = num(args.currentPb);
    return { model: "pb_roe", ...result, currentPb: current, marginOfSafetyPct: current > 0 && result.justifiedPb > 0 ? marginOfSafety(current, result.justifiedPb) : null };
  },
  scenarios: (args) => scenarioExpectation(args),
};

const STAGE_SCHEMA = {
  type: "array",
  description: "增长阶段，按先后顺序，例如 [{\"years\":5,\"growth\":12},{\"years\":5,\"growth\":6}]",
  items: { type: "object", properties: { years: { type: "integer", minimum: 1, description: "这一段持续几年" }, growth: { type: "number", description: "这一段每年的增速，百分数" } }, required: ["years", "growth"] },
};

export default [
  {
    name: "stock_valuation_model",
    description: "估值计算：dcf 自由现金流折现（含敏感性表）、ddm 多阶段股利折现、implied_return 按现价买入的隐含股息回报率、reverse_dcf 反推现价隐含的增速、multiple 市盈率与市净率三档估值、pb_roe 由净资产收益率推合理市净率、scenarios 三情景期望回报与盈亏平衡胜率。参数由你根据研究给出，工具算准数并提示口径。",
    inputSchema: {
      type: "object",
      properties: {
        model: { type: "string", enum: ["dcf", "ddm", "implied_return", "reverse_dcf", "multiple", "pb_roe", "scenarios"], description: "用哪个模型" },
        price: { type: "number", description: "现价，用来算安全边际或上涨空间" },
        baseCashFlow: { type: "number", description: "基期企业自由现金流，单位亿，必须大于 0" },
        stages: STAGE_SCHEMA,
        discountRate: { type: "number", description: "折现率或要求回报率，百分数，如 9 表示 9%" },
        terminalGrowth: { type: "number", description: "永续增长率，百分数，通常不高于长期名义 GDP 增速" },
        netCash: { type: "number", description: "净现金，货币资金类资产减有息负债，单位亿，可为负" },
        shares: { type: "number", description: "总股本，单位亿股" },
        step: { type: "number", description: "敏感性表的步长，默认 1 个百分点" },
        dps: { type: "number", description: "基期每股股息" },
        marketCap: { type: "number", description: "当前市值，单位亿；不给的话用 price 乘 shares" },
        years: { type: "integer", description: "反推增速用的年数，默认 10" },
        eps: { type: "number", description: "每股收益，倍数法用" },
        bps: { type: "number", description: "每股净资产，倍数法用" },
        pe: { type: "object", description: "三档市盈率", properties: { bear: { type: "number" }, base: { type: "number" }, bull: { type: "number" } } },
        pb: { type: "object", description: "三档市净率", properties: { bear: { type: "number" }, base: { type: "number" }, bull: { type: "number" } } },
        roe: { type: "number", description: "净资产收益率，百分数，pb_roe 用" },
        requiredReturn: { type: "number", description: "要求回报率，百分数，pb_roe 用" },
        growth: { type: "number", description: "长期增长率，百分数，pb_roe 用" },
        currentPb: { type: "number", description: "当前市净率，pb_roe 用来算安全边际" },
        scenarios: {
          type: "array",
          description: "情景，至少两个，概率合计 100",
          items: { type: "object", properties: { name: { type: "string", description: "情景名，如 悲观、基准、乐观" }, target: { type: "number", description: "目标价，必须大于 0" }, prob: { type: "number", description: "概率，百分数" } }, required: ["name", "target", "prob"] },
        },
      },
      required: ["model"],
    },
    run(ctx, args) {
      const run = MODELS[args.model];
      if (!run) return { error: `没有名为 ${String(args.model)} 的模型` };
      return run(args);
    },
  },
];
