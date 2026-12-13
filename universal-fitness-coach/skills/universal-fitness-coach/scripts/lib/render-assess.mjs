// 把评估结果排成可以直接贴进对话或计划文档的 Markdown。
import { fmt, mdTable } from "./util.mjs";

const pair = (value) => (Array.isArray(value) ? `${value[0]}–${value[1]}` : "—");
/** 上下限相同时只写一个数。 */
const span = (value) => (value[0] === value[1] ? `${value[0]}` : pair(value));

export function renderAssessment(result, title = "建档评估") {
  const { body, hr, energy, flags } = result;
  const out = [`## ${title}`];
  const rows = [];
  if (body.bmi !== null) {
    const reference = body.interpretable
      ? `中国标准：${body.classCn}（24 超重、28 肥胖）；世界卫生组织：${body.classWho}（25 超重、30 肥胖）`
      : body.note;
    rows.push(["体重指数", fmt(body.bmi, 1), reference]);
  }
  if (body.weightRangeCn) rows.push(["身高对应的体重范围（中国标准）", `${pair(body.weightRangeCn)} 千克`, "体重指数 18.5–23.9"]);
  if (body.weightRangeWho) {
    rows.push(["身高对应的体重范围（世界卫生组织）", `${pair(body.weightRangeWho)} 千克`, "体重指数 18.5–24.9"]);
  }
  if (body.waist !== null) rows.push(["腰围", `${body.waist} 厘米`, "中国中心性肥胖：男 90、女 85 厘米及以上"]);
  if (body.whtr !== null) rows.push(["腰围身高比", fmt(body.whtr, 2), "0.5 及以上提示腹部脂肪偏多"]);
  if (body.whr !== null) rows.push(["腰臀比", fmt(body.whr, 2), "世界卫生组织：男大于 0.90、女大于 0.85 为风险升高"]);
  if (rows.length) out.push("", "**身体指标**", "", mdTable(["项目", "数值", "参考"], rows));
  if (hr) {
    out.push(
      "",
      `**心率区间**（储备心率法；最大心率按 208 − 0.7 × 年龄估算为 ${Math.round(hr.max)} 次/分，传统公式 220 − 年龄为 ${hr.maxClassic} 次/分${
        hr.estimated ? "；没有提供安静心率，按 65 次/分估算" : ""
      }）`,
      "",
      mdTable(
        ["强度", "储备心率", "心率（次/分）", "怎么自测"],
        [
          ["低", "30–39%", pair(hr.light), "能轻松唱歌"],
          ["中等", "40–59%", pair(hr.moderate), "能说话，不能唱歌；自觉用力 12–13（6 到 20 量表）"],
          ["高", "60–89%", pair(hr.vigorous), "说几个字就要喘；自觉用力 14–17"],
        ]
      ),
      "",
      "手表常用的五区心率（按储备心率划分）：" + hr.zones.map((zone) => `${zone.name} ${zone.range[0]}–${zone.range[1]}`).join("，")
    );
  }
  if (energy.available) {
    const { protein } = energy;
    out.push(
      "",
      "**能量与蛋白质参考**",
      "",
      `- 基础代谢约 ${energy.bmr} 千卡/天（Mifflin-St Jeor 公式），活动系数 ${energy.factor}，日常总消耗约 ${energy.tdee} 千卡/天。`,
      `- 按「${energy.kind}」的目标，每天摄入约 ${span(energy.target)} 千卡${
        energy.kind === "减脂" ? `，不低于 ${energy.floor} 千卡（无人监督时的常见下限）` : ""
      }。`,
      `- 蛋白质每天每千克体重 ${protein.perKg[0].toFixed(1)}–${protein.perKg[1].toFixed(1)} 克，约 ${pair(protein.grams)} 克；按${protein.basis}计算。`,
      `- 依据：${protein.source}。`
    );
    if (energy.pace) out.push(`- 减脂速度参考：每周 ${pair(energy.pace)} 千克（体重的 0.5% 到 1%）。`);
    out.push("", "公式估算有正负几百千卡的误差。用连续两周的晨起体重变化来校准：没按预期变化，就每天调整 100–200 千卡。");
  } else if (energy.reason) {
    out.push("", "**能量与蛋白质参考**", "", energy.reason + "。");
  }
  if (flags.length) {
    out.push("", "**开始前要处理的事**", "", ...flags.map((flag, i) => `${i + 1}. 【${flag.level}】${flag.text}`));
  }
  return out.join("\n");
}
