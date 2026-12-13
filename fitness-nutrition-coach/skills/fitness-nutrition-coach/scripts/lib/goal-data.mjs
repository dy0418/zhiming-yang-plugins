// 按目标设定的规则：减重、增重的速度区间，各目标的默认热量和蛋白质口径。核对日期 2026-12-13。
// 每条规则后面都写了出处；标“本插件规则”的是为了把几条官方说法拼成一个可执行的默认值，不是哪个文件的原话。

/** 各目标。protein 是每千克体重的蛋白质区间（克/千克/天）；proteinDefault 是脚本默认取值。 */
export const GOALS = {
  fatloss: {
    label: "减脂",
    deficit: 500,
    protein: [1.2, 1.6],
    proteinLean: [1.6, 2.2],
    // 默认值按体型分三档（本插件规则）：体重正常的取 1.3、超重取 1.5，都在 Leidy 区间内；肥胖取 1.3 且按 BMI 24 对应的体重算。
    // 热量低的时候肉蛋奶都有建议上限，官方食物构成能装下的蛋白质大约就是 1.2~1.4 克/千克，所以体重正常的人取 1.3。
    // 练力量、想多保肌肉的可以调到 1.6 以上，多出来的靠蛋清、蛋白粉补，portions 子命令会报出差多少。
    proteinDefault: { lean: 1.3, over: 1.5, obese: 1.3 },
    proteinSource: "Leidy 等，2015（1.2~1.6 克/千克/天，每餐 25~30 克）；偏瘦且做抗阻训练者见 Iraki 等，2019（1.6~2.2 克/千克/天）",
  },
  muscle: {
    label: "增肌",
    surplusPct: 15,
    protein: [1.6, 2.2],
    proteinDefault: 1.8,
    proteinSource: "Morton 等，2018（超过约 1.6 克/千克/天后去脂体重不再多涨）；Iraki 等，2019（1.6~2.2 克/千克/天，热量盈余 10%~20%）",
  },
  strength: {
    label: "力量",
    surplusPct: 10,
    protein: [1.6, 2.2],
    proteinDefault: 1.8,
    proteinSource: "同增肌（Iraki 等，2019）",
  },
  maintain: {
    label: "维持",
    protein: [1.2, 1.6],
    proteinDefault: 1.4,
    proteinSource: "Leidy 等，2015（1.2~1.6 克/千克/天）；世界卫生组织《健康饮食》实况报道（成人蛋白质供能比 10%~15% 即可）",
  },
};

export const GOAL_IDS = Object.keys(GOALS);

/** 减重速度的目标区间（千克/周）：卫健委的每周 0.5~1 千克，与占体重 0.5%~1% 取交集（后者出自 Helms 等，2014）。 */
export function lossBand(weight) {
  return { lo: Math.min(0.5, 0.005 * weight), hi: Math.min(1, 0.01 * weight) };
}

/** 增重（增肌）速度的目标区间（千克/周）：体重的 0.25%~0.5%（Iraki 等，2019）。 */
export function gainBand(weight) {
  return { lo: 0.0025 * weight, hi: 0.005 * weight };
}

/** 增肌速度的“太慢”“太快”判定线（千克/周）。 */
export const GAIN_SLOW = 0.001;
export const GAIN_FAST = 0.005;

/**
 * 减脂时热量摄入的下限（千卡/天）：男 1500、女 1200。
 * 依据是《成人肥胖食养指南（2024年版）》的限能量平衡膳食“男性 1200~1500 千卡、女性 1000~1200 千卡”；
 * 取区间上沿作为无人指导时的下限，是本插件规则——再低就应该在医生或营养指导人员指导下进行。
 */
export const KCAL_FLOOR = { male: 1500, female: 1200 };

/** 每减或增 1 千克体重对应的能量（千卡）。这是通行的约定系数，不是精确值，输出时标“估算”。 */
export const KCAL_PER_KG = 7700;

/** 每周复盘时调热量的步长（千卡/天）。 */
export const ADJUST_STEP = [100, 200];

/** 睡眠的下限（小时/天）：《成人肥胖食养指南（2024年版）》“保证每日 7 小时左右的睡眠时间”。 */
export const SLEEP_MIN = 7;
