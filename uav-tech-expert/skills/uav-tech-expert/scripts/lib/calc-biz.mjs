// 商业测算：总拥有成本、回本与敏感性、机队规模。输入一律用你自己的真实数字；
// 没有的项先标假设、用保守值，结论里写明「估算」。

const fixed = (v, digits = 1) => (Number.isFinite(v) ? v.toFixed(digits) : "—");
const money = (v) => (Number.isFinite(v) ? Math.round(v).toLocaleString("en-US") : "—");

export const bizCalcs = {
  tco: {
    title: "总拥有成本（TCO）",
    brief: "把购置、保险、维保、电池更换、人工和残值摊到每年、每架次。是报价和回本测算的地基。",
    schema: {
      priceCny: { type: "number", label: "整机购置价", unit: "元", required: true, min: 100, max: 100000000 },
      accessoriesCny: { type: "number", label: "配套投入", unit: "元", required: false, default: 0, min: 0, max: 100000000, defaultNote: "遥控器、载荷、备用电池、运输箱等一次性投入" },
      years: { type: "number", label: "使用年限", unit: "年", required: false, default: 3, min: 0.5, max: 15 },
      insuranceCnyYear: { type: "number", label: "保险", unit: "元/年", required: false, default: 0, min: 0, max: 1000000 },
      maintenanceCnyYear: { type: "number", label: "维保与易损件", unit: "元/年", required: false, default: 0, min: 0, max: 1000000 },
      batteryCnyYear: { type: "number", label: "电池更换与损耗", unit: "元/年", required: false, default: 0, min: 0, max: 1000000, defaultNote: "电池是消耗品，循环寿命到了就要换；按你的循环数和单价折年" },
      laborCnyYear: { type: "number", label: "人工", unit: "元/年", required: false, default: 0, min: 0, max: 10000000 },
      otherCnyYear: { type: "number", label: "其他年度成本", unit: "元/年", required: false, default: 0, min: 0, max: 10000000, defaultNote: "空域服务、软件订阅、仓储、年检等" },
      sortiesPerYear: { type: "number", label: "年作业架次", unit: "架次/年", required: true, min: 1, max: 100000 },
      resaleCny: { type: "number", label: "期末残值", unit: "元", required: false, default: 0, min: 0, max: 100000000 },
    },
    run(input) {
      const { priceCny, accessoriesCny, years, insuranceCnyYear, maintenanceCnyYear, batteryCnyYear, laborCnyYear, otherCnyYear, sortiesPerYear, resaleCny } = input;
      const capex = priceCny + accessoriesCny - resaleCny;
      const annualOpex = insuranceCnyYear + maintenanceCnyYear + batteryCnyYear + laborCnyYear + otherCnyYear;
      const annualTotal = capex / years + annualOpex;
      const perSortie = annualTotal / sortiesPerYear;
      return {
        rows: [
          ["一次性投入", `${money(capex)} 元`, `购置 ${money(priceCny)} + 配套 ${money(accessoriesCny)} − 残值 ${money(resaleCny)}`],
          ["年运营成本", `${money(annualOpex)} 元`, "保险+维保+电池+人工+其他"],
          ["年总成本", `${money(annualTotal)} 元`, `按 ${years} 年摊销`],
          ["每架次成本", `${fixed(perSortie, 2)} 元`, `年 ${sortiesPerYear} 架次`],
        ],
        verdicts: [
          `年总成本约 ${money(annualTotal)} 元，每架次 ${fixed(perSortie, 2)} 元。作业量越少，购置摊销的占比越高——「用得少就贵」在无人机行业特别明显。`,
          "保险不是可选项：经营性飞行和小型以上非经营性飞行必须投保责任险（条例第12条）。把罚款、停飞和事故的期望损失也算进去，才是真实成本。",
        ],
      };
    },
  },
  roi: {
    title: "回本周期与敏感性",
    brief: "给定一次性投入、年净利和乐观/悲观情景，算回本月数，并看单量和单价的敏感性。数字是情景，不是承诺。",
    schema: {
      capexCny: { type: "number", label: "一次性投入", unit: "元", required: true, min: 100, max: 100000000 },
      annualRevenue: { type: "number", label: "年收入", unit: "元/年", required: true, min: 0, max: 100000000 },
      annualCost: { type: "number", label: "年运营成本", unit: "元/年", required: true, min: 0, max: 100000000 },
      priceCut: { type: "percent", label: "悲观情景：单价下降", required: false, default: 0.2, min: 0, max: 0.9 },
      volumeCut: { type: "percent", label: "悲观情景：单量下降", required: false, default: 0.2, min: 0, max: 0.9 },
    },
    run(input) {
      const { capexCny, annualRevenue, annualCost, priceCut, volumeCut } = input;
      const profit = annualRevenue - annualCost;
      const months = profit > 0 ? capexCny / (profit / 12) : null;
      const pessimistic = annualRevenue * (1 - priceCut) * (1 - volumeCut) - annualCost;
      const monthsBad = pessimistic > 0 ? capexCny / (pessimistic / 12) : null;
      const rows = [
        ["年净利", `${money(profit)} 元`, profit <= 0 ? "收入盖不住运营成本，先解决单量或单价" : ""],
        ["基准回本", months !== null ? `${fixed(months, 1)} 个月` : "不回本", ""],
        ["悲观回本", monthsBad !== null ? `${fixed(monthsBad, 1)} 个月` : "不回本", `单价 −${fixed(priceCut * 100, 0)}% 且单量 −${fixed(volumeCut * 100, 0)}%`],
      ];
      return {
        rows,
        verdicts: [
          months !== null ? `基准回本约 ${fixed(months, 1)} 个月；悲观情景${monthsBad !== null ? `约 ${fixed(monthsBad, 1)} 个月` : "不回本"}。写方案时给区间并写明情景假设，不写保证。` : "当前口径收入盖不住成本：先调单价、单量或成本结构，再谈购置。",
          "植保等季节性业务的年单量集中在几个月内，回本月数要按实际作业窗口摊，不能按 12 个月平均。",
        ],
      };
    },
  },
  fleet: {
    title: "机队规模测算",
    brief: "按每日任务量、单架次时长、周转和充电节奏，算需要几台机、几组电池和几个作业单元。",
    schema: {
      sortiesPerDay: { type: "number", label: "每日任务架次", unit: "架次/天", required: true, min: 1, max: 2000 },
      sortieMin: { type: "number", label: "单架次空中时长", unit: "min", required: true, min: 1, max: 300 },
      turnaroundMin: { type: "number", label: "落地周转（换电、检查、加药）", unit: "min", required: false, default: 6, min: 0.5, max: 120 },
      workHoursDay: { type: "number", label: "每天可飞时长", unit: "h", required: false, default: 8, min: 0.5, max: 16 },
      utilization: { type: "percent", label: "有效利用率", required: false, default: 0.7, min: 0.2, max: 1, defaultNote: "天气、转场、故障后的有效作业占比" },
      chargeMin: { type: "number", label: "电池充满时长", unit: "min", required: false, default: 12, min: 1, max: 240 },
      batteriesPerCraft: { type: "number", label: "每机配电池组数", unit: "组", required: false, default: 3, min: 1, max: 12 },
      operatorsPerCraft: { type: "number", label: "每机作业人数", unit: "人", required: false, default: 1, min: 0.5, max: 5 },
    },
    run(input) {
      const { sortiesPerDay, sortieMin, turnaroundMin, workHoursDay, utilization, chargeMin, batteriesPerCraft, operatorsPerCraft } = input;
      const minutesAvailable = workHoursDay * 60 * utilization;
      const cycleMin = sortieMin + turnaroundMin;
      const perCraftSorties = minutesAvailable / cycleMin;
      const crafts = Math.max(1, Math.ceil(sortiesPerDay / perCraftSorties));
      // 电池池：一块电池的循环周期 = 充电时长；每机在空中+周转的电池占用按 (sortie+turnaround)/charge 上浮
      const batteriesInUse = crafts * Math.max(1, Math.ceil(cycleMin / chargeMin));
      const batteryPool = crafts * batteriesPerCraft;
      const enough = batteryPool >= batteriesInUse;
      return {
        rows: [
          ["单机日架次能力", `${fixed(perCraftSorties, 1)} 架次`, `${workHoursDay} h × ${fixed(utilization * 100, 0)}% ÷ ${fixed(cycleMin)} min 循环`],
          ["建议机队", `${crafts} 台`, `日任务 ${sortiesPerDay} 架次`],
          ["同时占用的电池", `约 ${batteriesInUse} 组`, "在飞与周转中的电池占用"],
          ["建议电池池", `${batteryPool} 组`, `每机 ${batteriesPerCraft} 组；${enough ? "够用" : "不够，建议加到 " + batteriesInUse + " 组以上"}`],
          ["作业人员", `${fixed(crafts * operatorsPerCraft, 1)} 人`, `每机 ${operatorsPerCraft} 人（飞手/地勤合计）`],
        ],
        verdicts: [
          `${sortiesPerDay} 架次/天的任务量建议配 ${crafts} 台、电池 ${batteryPool} 组、作业人员 ${fixed(crafts * operatorsPerCraft, 1)} 人。多机并行的瓶颈通常在加药/充电位和空域协调，不在飞机数量。`,
          "机队扩张前先看合规容量：单位作业要运营合格证，人员要执照或操作证书（条例第11、16条）；机库无人值守另算场地与网络条件。",
        ],
      };
    },
  },
};
