// 评测与可靠性的七个计算：成功率的置信区间、样本量、无失败验证、两系统差异检验、可靠性、远程接管人力。
// 样本量公式基于正态近似，成功率用 Wilson 区间；它们决定「做多少次试验」，试验本身仍然要在真实场景里做。
import { fixed, int, pct } from "./cli.mjs";
import { chiSqQuantile, normalCdf, normalQuantile, wilson } from "./stats.mjs";

const CI_LABEL = "置信水平";

export const evalCalcs = {
  ci: {
    title: "成功率置信区间",
    brief: "做了若干次试验、成功若干次，估计真实成功率所在的区间（Wilson 得分区间）。",
    schema: {
      n: { type: "number", label: "试验次数", unit: "次", required: true, min: 1 },
      k: { type: "number", label: "成功次数", unit: "次", required: true, min: 0 },
      conf: { type: "percent", label: CI_LABEL, min: 0.5, max: 0.9999, default: 0.95 },
    },
    run(i) {
      if (i.k > i.n) return { rows: [], verdicts: [`成功次数（${i.k}）不能多于试验次数（${i.n}）。`], notes: [], json: {} };
      const w = wilson(i.k, i.n, i.conf);
      const rows = [
        ["观测成功率", pct(w.p, 1), `${int(i.k)} ÷ ${int(i.n)}`],
        [`${pct(i.conf, 0)} 置信区间`, `${pct(w.low, 1)} – ${pct(w.high, 1)}`, "Wilson 得分区间"],
        ["区间半宽", pct(w.half, 1), "观测值到区间两端的距离，越小越确定"],
      ];
      const verdicts = [`真实成功率有 ${pct(i.conf, 0)} 的把握落在 ${pct(w.low, 1)} 到 ${pct(w.high, 1)} 之间。`];
      if (w.half > 0.05) verdicts.push(`区间半宽有 ${pct(w.half, 1)}：${int(i.n)} 次试验还不足以支撑精细结论，用 sample 子命令算需要多少次。`);
      const notes = ["区间只反映抽样误差。试验条件（初始状态、光照、物体位置）如果没有随机化，系统误差不在区间里。"];
      return { rows, verdicts, notes, json: { p: w.p, low: w.low, high: w.high, half: w.half } };
    },
  },

  sample: {
    title: "成功率评测的试验次数",
    brief: "要把成功率的置信区间半宽压到目标值以内，每个任务至少要做多少次试验。",
    schema: {
      halfWidth: { type: "percent", label: "目标区间半宽", unit: "", required: true, min: 0.001, max: 0.3 },
      planP: { type: "percent", label: "预估的成功率", min: 0.01, max: 0.99, default: 0.5, defaultNote: "未提供时按 50% 计算（区间最宽、样本量最大的保守取值）" },
      conf: { type: "percent", label: CI_LABEL, min: 0.5, max: 0.9999, default: 0.95 },
      tasks: { type: "number", label: "要评测的任务数", unit: "个", min: 1, default: 1 },
    },
    run(i) {
      const z = normalQuantile(1 - (1 - i.conf) / 2);
      const halfOf = (n) => (z * Math.sqrt((i.planP * (1 - i.planP)) / n + (z * z) / (4 * n * n))) / (1 + (z * z) / n);
      let n = 2;
      while (halfOf(n) > i.halfWidth) n += 1;
      const rows = [
        ["每个任务的试验次数", `${int(n)} 次`, `区间半宽不超过 ${pct(i.halfWidth, 1)}`],
        ["全部任务的试验次数", `${int(n * i.tasks)} 次`, `${fixed(i.tasks, 0)} 个任务`],
        ["对照的保守值", `${int(Math.ceil((z * z * 0.25) / i.halfWidth ** 2))} 次`, "成功率按 50% 估时的正态近似值，供对照"],
      ];
      const verdicts = [`每个任务至少做 ${int(n)} 次试验。${i.tasks > 1 ? `${fixed(i.tasks, 0)} 个任务合计 ${int(n * i.tasks)} 次，排期时按每次试验的时长折算人时。` : ""}`];
      const notes = [
        "试验次数按每个任务单独算；任务之间不能互相借用次数。",
        "这是估计单个成功率所需的次数。要判断两个系统谁更好，用 detect 子命令，所需的次数更多。",
        "试验必须独立，并且覆盖初始位置、光照、物体姿态等扰动，否则次数再多也只说明一种条件下的表现。",
      ];
      return { rows, verdicts, notes, json: { nPerTask: n, total: n * i.tasks } };
    },
  },

  "zero-failure": {
    title: "无失败验证的试验次数",
    brief: "要证明成功率不低于某个值（或可靠性不低于某个值），一次都不失败，至少要连续做多少次。",
    schema: {
      reliability: { type: "percent", label: "要证明的成功率或可靠性下限", unit: "", required: true, min: 0.01, max: 0.999999 },
      conf: { type: "percent", label: CI_LABEL, min: 0.5, max: 0.9999, default: 0.95 },
    },
    run(i) {
      const n = Math.ceil(Math.log(1 - i.conf) / Math.log(i.reliability));
      const rows = [
        ["连续无失败的试验次数", `${int(n)} 次`, `以 ${pct(i.conf, 0)} 的把握证明不低于 ${pct(i.reliability, 1)}`],
        ["速算", `${fixed(-Math.log(1 - i.conf), 2)} ÷ ${fixed(1 - i.reliability, 4)}`, "次数约等于 ln(1 ÷ (1 − 置信度)) ÷ (1 − 目标值)；置信度 95% 时分子约为 3"],
      ];
      const verdicts = [`至少连续做 ${int(n)} 次、一次不失败，才能说「有 ${pct(i.conf, 0)} 把握成功率不低于 ${pct(i.reliability, 1)}」。中途失败一次，就要重新计数。`];
      const notes = [
        "要求越高次数增长越快：证明 99% 只要几百次，证明 99.9% 要几千次，证明 99.99% 要几万次。高可靠性的验证要靠加速试验、故障注入和设计保证，不能只靠演示。",
        "这个公式假设每次试验独立同分布。",
      ];
      return { rows, verdicts, notes, json: { n } };
    },
  },

  detect: {
    title: "两系统对比的试验次数",
    brief: "要检测出两个系统成功率的差异，每组至少要做多少次试验。",
    schema: {
      p1: { type: "percent", label: "基线成功率", unit: "", required: true, min: 0.001, max: 0.999 },
      p2: { type: "percent", label: "对照成功率", unit: "", required: true, min: 0.001, max: 0.999 },
      alpha: { type: "percent", label: "显著性水平", min: 0.001, max: 0.2, default: 0.05 },
      power: { type: "percent", label: "统计功效（差异真实存在时能检出的概率）", min: 0.5, max: 0.999, default: 0.8 },
    },
    run(i) {
      if (i.p1 === i.p2) return { rows: [], verdicts: ["两个成功率相同，没有差异可检出。"], notes: [], json: {} };
      const zA = normalQuantile(1 - i.alpha / 2);
      const zB = normalQuantile(i.power);
      const pBar = (i.p1 + i.p2) / 2;
      const numerator = zA * Math.sqrt(2 * pBar * (1 - pBar)) + zB * Math.sqrt(i.p1 * (1 - i.p1) + i.p2 * (1 - i.p2));
      const n = Math.ceil((numerator ** 2) / (i.p1 - i.p2) ** 2);
      const rows = [
        ["每组试验次数", `${int(n)} 次`, `检出 ${pct(i.p1, 1)} 与 ${pct(i.p2, 1)} 的差异`],
        ["合计试验次数", `${int(2 * n)} 次`, "两组相加"],
        ["要检出的差异", pct(Math.abs(i.p1 - i.p2), 1), `显著性水平 ${pct(i.alpha, 0)}，功效 ${pct(i.power, 0)}`],
      ];
      const verdicts = [`要在 ${pct(i.power, 0)} 的功效下检出 ${pct(Math.abs(i.p1 - i.p2), 1)} 的差异，每组至少 ${int(n)} 次试验。`];
      const notes = [
        "差异越小，需要的次数按平方增长：把差异减半，次数大约变成四倍。",
        "统计上显著不等于业务上有意义；试验设计上还要保证两组在同一批物体、同一批初始条件下配对进行，能进一步减少所需次数。",
      ];
      return { rows, verdicts, notes, json: { nPerArm: n, total: 2 * n } };
    },
  },

  compare: {
    title: "两组成功率对比",
    brief: "两组各做了若干次试验，比较成功率差异是否在统计上显著，并给出差异的置信区间。",
    schema: {
      n1: { type: "number", label: "第一组试验次数", unit: "次", required: true, min: 1 },
      k1: { type: "number", label: "第一组成功次数", unit: "次", required: true, min: 0 },
      n2: { type: "number", label: "第二组试验次数", unit: "次", required: true, min: 1 },
      k2: { type: "number", label: "第二组成功次数", unit: "次", required: true, min: 0 },
      conf: { type: "percent", label: CI_LABEL, min: 0.5, max: 0.9999, default: 0.95 },
    },
    run(i) {
      if (i.k1 > i.n1 || i.k2 > i.n2) return { rows: [], verdicts: ["成功次数不能多于试验次数。"], notes: [], json: {} };
      const p1 = i.k1 / i.n1;
      const p2 = i.k2 / i.n2;
      const diff = p1 - p2;
      const z = normalQuantile(1 - (1 - i.conf) / 2);
      const se = Math.sqrt((p1 * (1 - p1)) / i.n1 + (p2 * (1 - p2)) / i.n2);
      const low = diff - z * se;
      const high = diff + z * se;
      const pooled = (i.k1 + i.k2) / (i.n1 + i.n2);
      const zStat = se === 0 ? 0 : diff / Math.sqrt(pooled * (1 - pooled) * (1 / i.n1 + 1 / i.n2));
      const pValue = 2 * (1 - normalCdf(Math.abs(zStat)));
      const significant = low > 0 || high < 0;
      const rows = [
        ["第一组成功率", pct(p1, 1), `${int(i.k1)} ÷ ${int(i.n1)}`],
        ["第二组成功率", pct(p2, 1), `${int(i.k2)} ÷ ${int(i.n2)}`],
        ["差值（第一组减第二组）", pct(diff, 1), ""],
        [`差值的 ${pct(i.conf, 0)} 置信区间`, `${pct(low, 1)} – ${pct(high, 1)}`, "区间不含 0 即为统计显著"],
        ["双侧检验 p 值", pValue < 0.0001 ? "< 0.0001" : fixed(pValue, 4), "正态近似的双比例 z 检验"],
        ["结论", significant ? "差异统计显著" : "差异不显著", significant ? "" : "现有数据分不出高低，不能据此选型"],
      ];
      const verdicts = [
        significant
          ? `两组差异 ${pct(diff, 1)}，${pct(i.conf, 0)} 置信区间（${pct(low, 1)} 到 ${pct(high, 1)}）不含 0，差异统计显著。${Math.abs(diff) < 0.03 ? "但差值很小，要问它在业务上是否重要。" : ""}`
          : `两组相差 ${pct(diff, 1)}，但置信区间含 0：${int(i.n1)} 次和 ${int(i.n2)} 次试验分辨不出这个差异。用 detect 子命令算需要多少次。`,
      ];
      const notes = ["差值较小时用正态近似即可；任一组的成功或失败次数少于 5 时应改用精确检验，这里的 p 值仅供参考。"];
      return { rows, verdicts, notes, json: { p1, p2, diff, low, high, pValue, significant } };
    },
  },

  reliability: {
    title: "可靠性与连续运行估算",
    brief: "由累计运行时长和故障或干预次数估计平均无故障时间、连续运行不出问题的概率，以及远程干预的频率。",
    schema: {
      hours: { type: "number", label: "累计运行时长", unit: "h", min: 0.01 },
      failures: { type: "number", label: "故障次数", unit: "次", min: 0, default: 0 },
      interventions: { type: "number", label: "人工干预次数（远程接管、复位、解困等）", unit: "次", min: 0 },
      mtbfH: { type: "number", label: "平均无故障时间（直接给出时不填运行时长）", unit: "h", min: 0.01 },
      runHours: { type: "number", label: "要求连续运行的时长", unit: "h", min: 0.01, default: 4 },
      conf: { type: "percent", label: CI_LABEL, min: 0.5, max: 0.9999, default: 0.95 },
    },
    run(i) {
      if (!i.mtbfH && !i.hours) return { rows: [], verdicts: ["至少给出累计运行时长或平均无故障时间之一。"], notes: [], json: {} };
      const alpha = 1 - i.conf;
      let mtbf = i.mtbfH ?? null;
      let lower = null;
      let zeroFailure = false;
      if (!mtbf) {
        if (i.failures > 0) {
          mtbf = i.hours / i.failures;
          lower = (2 * i.hours) / chiSqQuantile(1 - alpha / 2, 2 * i.failures);
        } else {
          zeroFailure = true;
          lower = i.hours / -Math.log(alpha);
        }
      }
      const rows = [];
      if (mtbf) {
        rows.push(["平均无故障时间", `${fixed(mtbf, 1)} h`, `${fixed(i.hours, 0)} h ÷ ${int(i.failures)} 次`]);
        if (lower) rows.push(["置信下限", `${fixed(lower, 1)} h`, `${pct(i.conf, 0)} 置信，卡方分布`]);
      }
      if (zeroFailure) {
        rows.push(["平均无故障时间的下限", `不低于 ${fixed(lower, 1)} h`, `${fixed(i.hours, 0)} h 内没有发生故障，按无失败验证换算，${pct(i.conf, 0)} 置信`]);
      }
      const reliability = mtbf ? Math.exp(-i.runHours / mtbf) : null;
      const reliabilityLow = lower ? Math.exp(-i.runHours / lower) : null;
      if (reliability !== null) rows.push([`连续 ${fixed(i.runHours, 1)} h 不出故障的概率`, pct(reliability, 2), `按指数分布 e^(−${fixed(i.runHours, 1)} / ${fixed(mtbf, 1)})`]);
      if (reliabilityLow !== null) rows.push(["按保守估计的概率", pct(reliabilityLow, 2), `平均无故障时间取 ${fixed(lower, 1)} h`]);
      let lambda = null;
      if (i.interventions !== undefined && i.hours) {
        if (i.interventions > 0) {
          lambda = i.interventions / i.hours;
          rows.push(["干预频率", `${fixed(lambda, 3)} 次/h`, `${int(i.interventions)} 次 ÷ ${fixed(i.hours, 0)} h；平均 ${fixed(1 / lambda, 1)} h 一次，每 100 小时 ${fixed(lambda * 100, 1)} 次`]);
          rows.push([`连续 ${fixed(i.runHours, 1)} h 不需要干预的概率`, pct(Math.exp(-lambda * i.runHours), 2), "按泊松过程"]);
        } else {
          rows.push(["干预频率", `不超过 ${fixed(-Math.log(alpha) / i.hours, 3)} 次/h`, `${fixed(i.hours, 0)} h 内没有干预，${pct(i.conf, 0)} 置信的上限`]);
        }
      }
      const verdicts = [];
      if (zeroFailure) verdicts.push(`只观察到运行、没观察到故障，点估计做不出来；只能说有 ${pct(i.conf, 0)} 的把握平均无故障时间不低于 ${fixed(lower, 1)} h。`);
      if (reliability !== null) verdicts.push(`要求连续运行 ${fixed(i.runHours, 1)} 小时：按点估计有 ${pct(reliability, 1)} 的概率不出故障${reliabilityLow !== null ? `，按保守估计是 ${pct(reliabilityLow, 1)}` : ""}。`);
      if (lambda !== null) verdicts.push(`每 ${fixed(1 / lambda, 1)} 小时就要一次人工干预：规模化部署时接管人力是硬成本，用 fleet 子命令估算。`);
      const notes = [
        "故障率按恒定处理（指数分布）；磨合期的早期故障和磨损期的故障会让实际曲线偏离，要用多批次数据核对。",
        "故障和干预是两回事：干预包括远程解困这类不影响设备完好、但消耗人力的停机。",
      ];
      return { rows, verdicts, notes, json: { mtbfH: mtbf, mtbfLowerH: lower, zeroFailure, reliability, interventionPerHour: lambda } };
    },
  },

  fleet: {
    title: "规模化部署的远程接管人力",
    brief: "按机器人数量和每台的干预频率，估算需要多少名远程操作员，以及一个班次里的干预工作量。",
    schema: {
      robots: { type: "number", label: "机器人数量", unit: "台", required: true, min: 1 },
      interventionsPerHour: { type: "number", label: "每台每小时需要人工干预的次数", unit: "次", required: true, min: 0.0001 },
      minutesPerIntervention: { type: "number", label: "每次干预平均占用时间", unit: "min", required: true, min: 0.1 },
      targetUtilization: { type: "percent", label: "操作员的目标繁忙度", min: 0.1, max: 1, default: 0.6 },
      shiftH: { type: "number", label: "班次时长", unit: "h", min: 0.1, default: 8 },
    },
    run(i) {
      const load = (i.robots * i.interventionsPerHour * i.minutesPerIntervention) / 60;
      const operators = Math.max(1, Math.ceil(load / i.targetUtilization));
      const perRobot = i.robots / operators;
      const interventionsPerShift = i.robots * i.interventionsPerHour * i.shiftH;
      const operatorHoursPerShift = (interventionsPerShift * i.minutesPerIntervention) / 60;
      const rows = [
        ["每小时的干预次数", `${fixed(i.robots * i.interventionsPerHour, 2)} 次`, `${int(i.robots)} 台 × ${fixed(i.interventionsPerHour, 2)} 次/h`],
        ["每小时的干预工作量", `${fixed(load, 2)} 人·h`, "干预次数 × 每次占用时间"],
        ["需要的操作员", `${operators} 人`, `按繁忙度不超过 ${pct(i.targetUtilization, 0)}，并给突发留余量`],
        ["人均照看台数", `${fixed(perRobot, 1)} 台/人`, ""],
        ["每个班次的干预次数", `${int(interventionsPerShift)} 次`, `${fixed(i.shiftH, 1)} 小时内全部机器人合计`],
        ["每个班次的干预工时", `${fixed(operatorHoursPerShift, 1)} 人·h`, "不含巡检、培训和管理"],
      ];
      const verdicts = [
        `${int(i.robots)} 台机器人需要 ${operators} 名操作员，人均照看 ${fixed(perRobot, 1)} 台。${perRobot < 5 ? "接管比例低，人力成本会吃掉规模化的收益，先把干预频率降下来。" : ""}`,
      ];
      const notes = [
        "按平均工作量除以目标繁忙度估算，没有解排队模型：干预在时间上不会均匀到达，繁忙度留得越低，突发排队越短。",
        "三班倒或全天候运行时，操作员总数按班次数加倍。",
        "这里只算远程接管；现场维护、故障维修另计。",
      ];
      return { rows, verdicts, notes, json: { interventionsPerHour: i.robots * i.interventionsPerHour, load, operators, robotsPerOperator: perRobot, interventionsPerShift, operatorHoursPerShift } };
    },
  },
};
