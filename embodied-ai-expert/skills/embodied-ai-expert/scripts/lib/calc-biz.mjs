// 商业化的三个计算：物料成本、总拥有成本、与人力相比的回本测算。
// 结果是给定假设下的静态测算；人力替代比例、故障率、维护费这些输入必须来自试点实测或厂商承诺，不能用行业口号。
import { fixed, int, money, pct } from "./cli.mjs";

export const bizCalcs = {
  bom: {
    title: "物料成本估算",
    brief: "把物料清单按数量汇总，按良率折成单台有效成本，看成本大头和售价空间。",
    schema: {
      items: { type: "array", label: "物料清单", unit: "", fields: ["name", "cost", "qty"], requiredFields: ["name", "cost"], fieldTypes: { name: "string", cost: "number", qty: "number" } },
      yield: { type: "percent", label: "整机直通良率", min: 0.01, max: 1, default: 1, defaultNote: "未提供时按 100% 计算（不考虑报废与返工）" },
      multipleMin: { type: "number", label: "售价是物料成本的倍数（下限）", unit: "倍", min: 0.1, default: 2 },
      multipleMax: { type: "number", label: "售价是物料成本的倍数（上限）", unit: "倍", min: 0.1, default: 4 },
      targetPrice: { type: "number", label: "目标售价", unit: "元", min: 0 },
    },
    run(i) {
      if (!i.items) return { rows: [], verdicts: ["缺物料清单。"], notes: [], json: {} };
      if (i.multipleMax < i.multipleMin) return { rows: [], verdicts: ["售价倍数的上限不能小于下限。"], notes: [], json: {} };
      const lines = i.items.map((item) => {
        const qty = item.qty ?? 1;
        const amount = item.cost * qty;
        return { name: item.name, qty, unit: item.cost, amount };
      });
      const unit = lines.reduce((sum, line) => sum + line.amount, 0);
      const effective = unit / i.yield;
      const sorted = [...lines].sort((a, b) => b.amount - a.amount);
      const table = {
        head: ["物料", "单价（元）", "数量", "小计（元）", "占比"],
        rows: sorted.map((line) => [line.name, money(line.unit, 2), fixed(line.qty, 2), money(line.amount), pct(line.amount / unit, 1)]),
      };
      const rows = [
        ["单台物料成本", `¥${money(unit)}`, `${lines.length} 项合计`],
        ["按良率折算后的有效成本", `¥${money(effective)}`, `良率 ${pct(i.yield, 1)}`],
        ["成本最大的三项", sorted.slice(0, 3).map((line) => `${line.name}（${pct(line.amount / unit, 0)}）`).join("、"), "降本先看这里"],
        ["售价参考区间", `¥${money(effective * i.multipleMin)} – ¥${money(effective * i.multipleMax)}`, `物料成本的 ${fixed(i.multipleMin, 1)} 到 ${fixed(i.multipleMax, 1)} 倍；倍数是硬件行业的经验区间，覆盖研发摊销、销售、售后和利润`],
        ...(i.targetPrice ? [["目标售价对应的倍数", `${fixed(i.targetPrice / effective, 2)} 倍`, `目标售价 ¥${money(i.targetPrice)}`]] : []),
      ];
      const verdicts = [`单台物料成本 ¥${money(unit)}，${sorted[0].name} 占 ${pct(sorted[0].amount / unit, 0)}，是降本的第一目标。`];
      if (i.targetPrice && i.targetPrice / effective < i.multipleMin) verdicts.push(`目标售价只有有效物料成本的 ${fixed(i.targetPrice / effective, 2)} 倍，低于 ${fixed(i.multipleMin, 1)} 倍的经验下限：这个价格大概率盖不住研发摊销和售后，要么降物料成本，要么靠软件和服务收入补。`);
      const notes = [
        "这里只算物料。研发、模具与测试设备、认证、包装物流、售后备件都没有计入，倍数就是为它们留的空间。",
        "小批量阶段的物料价格远高于量产价格；这份清单要按采购量分别算。",
      ];
      return { rows, verdicts, notes, table, json: { unitBom: unit, effectiveBom: effective, top: sorted.slice(0, 3).map((l) => ({ name: l.name, share: l.amount / unit })), priceRange: [effective * i.multipleMin, effective * i.multipleMax] } };
    },
  },

  tco: {
    title: "总拥有成本与每小时成本",
    brief: "把购置、折旧、维护、能耗、保险和看护人力加在一起，算出每台机器人每个有效工作小时的成本，再换算成按小时收费时的保本价。",
    schema: {
      price: { type: "number", label: "购置价", unit: "元", required: true, min: 1 },
      lifeYears: { type: "number", label: "使用年限", unit: "年", min: 0.5, max: 20, default: 3 },
      residual: { type: "percent", label: "残值率", min: 0, max: 0.9, default: 0 },
      maintenancePerYear: { type: "percent", label: "年维护费（占购置价）", min: 0, max: 2, default: 0.08 },
      insurancePerYear: { type: "percent", label: "年保险费（占购置价）", min: 0, max: 2, default: 0 },
      avgPowerKw: { type: "number", label: "平均功率", unit: "kW", min: 0, default: 0.3 },
      hoursPerDay: { type: "number", label: "每天工作时长", unit: "h", min: 0.1, max: 24, default: 8 },
      daysPerYear: { type: "number", label: "每年工作天数", unit: "天", min: 1, max: 366, default: 250 },
      tariff: { type: "number", label: "电价", unit: "元/kWh", min: 0, default: 0.8 },
      robotsPerOperator: { type: "number", label: "一名看护人员照看的台数（0 表示不需要专人）", unit: "台", min: 0, default: 0 },
      operatorSalaryPerMonth: { type: "number", label: "看护人员月薪（含社保等综合成本）", unit: "元", min: 0, default: 0 },
      downtime: { type: "percent", label: "停机与空等时间占比", min: 0, max: 0.95, default: 0.1 },
      margin: { type: "percent", label: "按小时报价时的毛利率", min: 0, max: 0.95, default: 0 },
    },
    run(i) {
      const yearlyHours = i.hoursPerDay * i.daysPerYear;
      const productiveYears = yearlyHours * (1 - i.downtime);
      const totalProductive = productiveYears * i.lifeYears;
      const depreciation = (i.price * (1 - i.residual)) / i.lifeYears;
      const maintenance = i.price * i.maintenancePerYear;
      const insurance = i.price * i.insurancePerYear;
      const energy = i.avgPowerKw * yearlyHours * i.tariff;
      const operator = i.robotsPerOperator > 0 ? (i.operatorSalaryPerMonth * 12) / i.robotsPerOperator : 0;
      const annual = depreciation + maintenance + insurance + energy + operator;
      const total = i.price * (1 - i.residual) + annual * i.lifeYears;
      const perHour = totalProductive > 0 ? total / totalProductive : Infinity;
      const table = {
        head: ["项目", "每年的金额（元）", "说明"],
        rows: [
          ["折旧", money(depreciation), `（购置价 − 残值）÷ ${fixed(i.lifeYears, 1)} 年`],
          ["维护", money(maintenance), `购置价 × ${pct(i.maintenancePerYear, 0)}`],
          ["保险", money(insurance), i.insurancePerYear ? `购置价 × ${pct(i.insurancePerYear, 0)}` : "未计"],
          ["能耗", money(energy), `${fixed(i.avgPowerKw, 2)} kW × ${int(yearlyHours)} h × ¥${fixed(i.tariff, 2)}`],
          ["看护人力", money(operator), i.robotsPerOperator > 0 ? `¥${money(i.operatorSalaryPerMonth)} × 12 ÷ ${fixed(i.robotsPerOperator, 1)} 台` : "未计"],
          ["合计", money(annual), ""],
        ],
      };
      const rows = [
        ["每年有效工作时长", `${int(productiveYears)} h`, `${fixed(i.hoursPerDay, 1)} h/天 × ${int(i.daysPerYear)} 天 ×（1 − 停机 ${pct(i.downtime, 0)}）`],
        ["全生命周期有效工作时长", `${int(totalProductive)} h`, `${fixed(i.lifeYears, 1)} 年`],
        ["总拥有成本", `¥${money(total)}`, `购置 ${money(i.price * (1 - i.residual))} + 每年 ${money(annual)} × ${fixed(i.lifeYears, 1)} 年`],
        ["每个有效工作小时的成本", `¥${money(perHour, 2)}`, "总拥有成本 ÷ 有效工作时长"],
        ...(i.margin ? [["保本的每小时报价", `¥${money(perHour / (1 - i.margin), 2)}`, `成本 ÷（1 − 毛利率 ${pct(i.margin, 0)}）`]] : []),
      ];
      const verdicts = [`每个有效工作小时的成本约 ¥${money(perHour, 2)}。${i.robotsPerOperator > 0 && operator / annual > 0.25 ? `看护人力占年度成本的 ${pct(operator / annual, 0)}：自动化程度决定这笔钱是降还是涨。` : ""}`];
      if (perHour > 0 && i.robotsPerOperator === 0) verdicts.push("没有计入看护人力。除非现场完全无人值守，否则把远程接管和现场巡检的人力加进来再比。");
      const notes = [
        "维护费率、停机比例、使用年限都要来自厂商承诺或试点实测；这里的默认值只是算术起点。",
        "没有计入场地改造、网络、充电设施和备件库存，一次性投入要摊进去。",
        "和人力比较用 roi 子命令；本结果适合比较不同机型或不同部署密度之间的成本。",
      ];
      return { rows, verdicts, notes, table, json: { annualCost: annual, totalCost: total, productiveHours: totalProductive, costPerHour: perHour, breakEvenHourlyPrice: i.margin ? perHour / (1 - i.margin) : null } };
    },
  },

  roi: {
    title: "回本周期测算",
    brief: "机器人替代人力时，按每月省下的人力成本减去运行成本，算回本周期、净现值和投资回报率。",
    schema: {
      capex: { type: "number", label: "一次性投入（设备加部署）", unit: "元", required: true, min: 1 },
      laborCostPerMonth: { type: "number", label: "被替代岗位每人的月综合人力成本", unit: "元", required: true, min: 1 },
      laborEquivalent: { type: "number", label: "替代的人数（按实测工时折算）", unit: "人", required: true, min: 0.01 },
      productiveDaysPerMonth: { type: "number", label: "机器人每月有效工作天数", unit: "天", min: 1, max: 31, default: 26 },
      hoursPerDay: { type: "number", label: "机器人每天有效工作时长", unit: "h", min: 0.1, max: 24, default: 8 },
      maintenancePerYear: { type: "percent", label: "年维护费（占一次性投入）", min: 0, max: 2, default: 0.08 },
      avgPowerKw: { type: "number", label: "平均功率", unit: "kW", min: 0, default: 0.3 },
      tariff: { type: "number", label: "电价", unit: "元/kWh", min: 0, default: 0.8 },
      robotsPerOperator: { type: "number", label: "一名看护人员照看的台数（0 表示不需要专人）", unit: "台", min: 0, default: 0 },
      operatorSalaryPerMonth: { type: "number", label: "看护人员月薪", unit: "元", min: 0, default: 0 },
      otherMonthlyCost: { type: "number", label: "其他月度成本（场地改造摊销、网络、耗材）", unit: "元", min: 0, default: 0 },
      discount: { type: "percent", label: "折现率（年化）", min: 0, max: 1, default: 0.1 },
      lifeYears: { type: "number", label: "测算年限", unit: "年", min: 0.5, max: 20, default: 3 },
    },
    run(i) {
      // 人力成本按每人每月 26 天、每天 8 小时的标准工时折算到机器人的有效工时
      const workRatio = (i.productiveDaysPerMonth / 26) * (i.hoursPerDay / 8);
      const saving = i.laborCostPerMonth * i.laborEquivalent * workRatio;
      const energy = i.avgPowerKw * i.hoursPerDay * i.productiveDaysPerMonth * i.tariff;
      const operator = i.robotsPerOperator > 0 ? i.operatorSalaryPerMonth / i.robotsPerOperator : 0;
      const monthlyCost = (i.capex * i.maintenancePerYear) / 12 + energy + operator + i.otherMonthlyCost;
      const net = saving - monthlyCost;
      const months = Math.round(i.lifeYears * 12);
      const monthlyRate = i.discount / 12;
      let npv = -i.capex;
      for (let m = 1; m <= months; m += 1) npv += net / (1 + monthlyRate) ** m;
      const totalNet = net * months;
      const roi = (totalNet - i.capex) / i.capex;
      const payback = net > 0 ? i.capex / net : Infinity;
      const table = {
        head: ["项目", "每月金额（元）", "说明"],
        rows: [
          ["省下的人力成本", money(saving), `¥${money(i.laborCostPerMonth)} × ${fixed(i.laborEquivalent, 2)} 人 × 工时折算 ${fixed(workRatio, 3)}`],
          ["维护", money((i.capex * i.maintenancePerYear) / 12), `一次性投入 × ${pct(i.maintenancePerYear, 0)} ÷ 12`],
          ["能耗", money(energy), `${fixed(i.avgPowerKw, 2)} kW × ${fixed(i.hoursPerDay, 1)} h × ${fixed(i.productiveDaysPerMonth, 1)} 天`],
          ["看护人力", money(operator), i.robotsPerOperator > 0 ? `¥${money(i.operatorSalaryPerMonth)} ÷ ${fixed(i.robotsPerOperator, 1)} 台` : "未计"],
          ["其他", money(i.otherMonthlyCost), ""],
          ["每月净收益", money(net), "省下的人力成本 − 运行成本"],
        ],
      };
      const rows = [
        ["每月净收益", `¥${money(net)}`, ""],
        ["回本周期", net > 0 ? `${fixed(payback, 1)} 个月` : "无法回本", net > 0 ? `一次性投入 ÷ 每月净收益；${payback > months ? `超过 ${fixed(i.lifeYears, 1)} 年的测算年限` : ""}` : "运行成本高于省下的人力成本"],
        [`${fixed(i.lifeYears, 1)} 年净现值`, `¥${money(npv)}`, `年化折现率 ${pct(i.discount, 0)}`],
        [`${fixed(i.lifeYears, 1)} 年投资回报率`, pct(roi, 1), `（累计净收益 − 投入）÷ 投入`],
      ];
      const verdicts = [];
      if (net <= 0) verdicts.push("每月运行成本不低于省下的人力成本，这台机器人按现有假设赚不回投入。先核对替代人数和有效工时，再看能不能提高利用率。");
      else if (payback > months) verdicts.push(`回本要 ${fixed(payback, 1)} 个月，超过 ${fixed(i.lifeYears, 1)} 年的测算年限：按现有假设，设备在回本之前就该退役了。`);
      else verdicts.push(`按现有假设 ${fixed(payback, 1)} 个月回本，${fixed(i.lifeYears, 1)} 年净现值 ¥${money(npv)}。`);
      if (i.robotsPerOperator === 0) verdicts.push("没有计入看护人力。需要人值守或远程接管的场景，加上这笔成本后回本周期会明显拉长。");
      const notes = [
        "替代人数必须按实测节拍折算：机器人的有效工时、成功率、干预停机都会让「一台顶几个人」大打折扣。",
        "省下的人力成本里没有扣除转岗、培训和管理成本；也没有计入良率、一致性、安全性等非人力收益。",
        "建议对替代人数、有效工时、维护费各取低、中、高三档分别算一遍，用低档做决策。",
      ];
      return { rows, verdicts, notes, table, json: { monthlySaving: saving, monthlyCost, monthlyNet: net, paybackMonths: net > 0 ? payback : null, npv, roi } };
    },
  },
};
