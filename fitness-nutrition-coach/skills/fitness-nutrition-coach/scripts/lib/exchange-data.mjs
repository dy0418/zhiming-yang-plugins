// 脚本用到的官方数据，都按原文照录，核对日期 2026-12-13（出处见 references/sources.md）：
//   · 体重判定：《体重管理指导原则（2024年版）》附表 1、2（引自 WS/T 428—2013）
//   · 基础代谢、MET、强度分级：《成人肥胖食养指南（2024年版）》附录 6（引自 T/CSSS 002—2023）
//   · 能量需要量：《成人肥胖食养指南（2024年版）》表 1（摘自《中国居民膳食营养素参考摄入量 2023 版》）
//   · 食物交换表：《成人肥胖食养指南（2024年版）》附录 2（引自 T/CNSS 020—2023），每份 90 千卡
// 标了 source: "exp" 的条目是经验取值，没有核到官方原文，输出时必须带上“估算”字样。

// ---------- 体重与腰围判定 ----------

export const BMI_CLASSES = [
  { max: 18.5, code: "under", label: "体重过低" },
  { max: 24.0, code: "normal", label: "体重正常" },
  { max: 28.0, code: "over", label: "超重" },
  { max: Infinity, code: "obese", label: "肥胖" },
];

export function bmiClass(bmi) {
  return BMI_CLASSES.find((c) => bmi < c.max);
}

export const WAIST_CUTS = {
  male: { pre: 85, cut: 90 },
  female: { pre: 80, cut: 85 },
};

export function waistClass(sex, waist) {
  const c = WAIST_CUTS[sex];
  if (waist >= c.cut) return { code: "central", label: "中心型肥胖" };
  if (waist >= c.pre) return { code: "pre", label: "中心型肥胖前期" };
  return { code: "normal", label: "腰围未超标" };
}

// ---------- 基础代谢与能量消耗 ----------

/** 基础代谢率预测公式（千卡/天）。hb 是《食养指南》附录 6 采用的那一个。 */
export const BMR_FORMULAS = {
  hb: {
    label: "Harris–Benedict 修订式（《成人肥胖食养指南（2024年版）》附录 6 采用）",
    male: (w, h, a) => 66 + 13.7 * w + 5.0 * h - 6.8 * a,
    female: (w, h, a) => 655 + 9.5 * w + 1.8 * h - 4.7 * a,
  },
  msj: {
    label: "Mifflin–St Jeor 式（Mifflin 等，1990）",
    male: (w, h, a) => 10 * w + 6.25 * h - 5 * a + 5,
    female: (w, h, a) => 10 * w + 6.25 * h - 5 * a - 161,
  },
};

/** 中国居民成人膳食能量需要量（千卡/天），按身体活动水平。 */
export const ENERGY_REQUIREMENT = {
  male: { low: [1950, 2150], moderate: [2400, 2550], high: [2800, 3000] },
  female: { low: [1600, 1700], moderate: [1950, 2100], high: [2300, 2450] },
};

export const MET_CLASSES = [
  { max: 1.5, code: "sed", label: "静态行为" },
  { max: 2.9, code: "low", label: "低强度" },
  { max: 5.9, code: "moderate", label: "中等强度" },
  { max: Infinity, code: "high", label: "高强度" },
];

export function metClass(met) {
  return MET_CLASSES.find((c) => met <= c.max);
}

/**
 * 三个身体活动水平各自的“典型日”：每天各强度活动的小时数。
 * 这是本插件构造的工作模型，不是官方表格：按《食养指南》附录 6 的算法，
 * 用 66 kg、172 cm、30 岁的男性和 56 kg、158 cm、30 岁的女性算出来，
 * 落在 DRIs 2023 对应能量需要量区间的 ±2% 以内（见测试 lib.test.mjs）。
 * 各档取代表值：低强度 2.5 MET、中等强度 5 MET、高强度 8 MET，都落在官方强度分级之内。
 */
export const MET_BUCKETS = { light: 2.5, moderate: 5.0, vigorous: 8.0 };

export const ACTIVITY_PRESETS = {
  low: { label: "低强度（久坐少动）", light: 2, moderate: 0, vigorous: 0 },
  moderate: { label: "中等强度", light: 1.5, moderate: 2, vigorous: 0 },
  high: { label: "高强度", light: 1, moderate: 1.5, vigorous: 1 },
};

/**
 * 估算总能量消耗（千卡/天），算法照《食养指南》附录 6：
 *   总能量消耗 = 基础代谢率 × 非身体活动时间占比 + 身体活动能量消耗（MET × 体重 × 时长，已含基础代谢）+ 食物热效应
 *   食物热效应约占每日总能量消耗的 10%，所以 (非活动 + 活动) ÷ 0.9。
 * extraBouts 是在典型日之外另加的活动 [{ met, hours }]，按占去静态时间计。
 * 公式给的是人群平均值，个体会差；以两周以上的体重走势校准为准。
 */
export function estimateTdee({ sex, age, height, weight, activity = "low", formula = "hb" }, extraBouts = []) {
  const preset = ACTIVITY_PRESETS[activity];
  if (!preset) return null;
  const f = BMR_FORMULAS[formula] || BMR_FORMULAS.hb;
  const bmr = f[sex](weight, height, age);
  const bouts = Object.entries(preset)
    .filter(([k]) => k in MET_BUCKETS)
    .map(([k, hours]) => ({ met: MET_BUCKETS[k], hours }))
    .concat(extraBouts);
  const activityHours = bouts.reduce((a, b) => a + b.hours, 0);
  const activityKcal = bouts.reduce((a, b) => a + b.met * weight * b.hours, 0);
  const nonActivityHours = Math.max(0, 24 - activityHours);
  const nonActivityKcal = (bmr * nonActivityHours) / 24;
  const tdee = (nonActivityKcal + activityKcal) / 0.9;
  return { bmr, activityHours, activityKcal, nonActivityHours, nonActivityKcal, tdee };
}

/** 常见身体活动的 MET。source 为 "csss" 的出自《食养指南》附录 6；"exp" 是经验取值，未核原文。 */
export const MET_TABLE = [
  { id: "walk-4", name: "步行 4 km/h", met: 3.3, source: "csss" },
  { id: "walk-5", name: "步行 5 km/h", met: 3.8, source: "csss" },
  { id: "walk-6", name: "步行 6 km/h", met: 5.2, source: "csss" },
  { id: "cycle-12", name: "户外骑行 12 km/h", met: 3.9, source: "csss" },
  { id: "cycle-15", name: "户外骑行 15 km/h", met: 5.5, source: "csss" },
  { id: "run-6", name: "跑步 6 km/h", met: 6.5, source: "csss" },
  { id: "run-7", name: "跑步 7 km/h", met: 7.8, source: "csss" },
  { id: "run-8", name: "跑步 8 km/h", met: 8.2, source: "csss" },
  { id: "run-9", name: "跑步 9 km/h", met: 9.1, source: "csss" },
  { id: "hike-slow", name: "登山（慢速）", met: 6.1, source: "csss" },
  { id: "plank", name: "平板支撑", met: 2.8, source: "csss" },
  { id: "yoga", name: "瑜伽", met: 3.1, source: "csss" },
  { id: "radio", name: "广播体操（第九套）", met: 5.1, source: "csss" },
  { id: "square-dance", name: "广场舞（民族舞风格）", met: 5.5, source: "csss" },
  { id: "aerobics", name: "有氧健身操", met: 7.3, source: "csss" },
  { id: "pingpong", name: "乒乓球", met: 5.7, source: "csss" },
  { id: "badminton", name: "羽毛球", met: 9.8, source: "csss" },
  { id: "basketball", name: "篮球", met: 6.1, source: "csss" },
  { id: "rope", name: "跳绳（单摇并步 100–130 次/分）", met: 10.2, source: "csss" },
  { id: "baduanjin", name: "八段锦", met: 3.2, source: "csss" },
  { id: "taiji", name: "太极拳（24 式简化）", met: 3.7, source: "csss" },
  { id: "mop", name: "拖地", met: 2.6, source: "csss" },
  { id: "strength", name: "力量训练（中等，组间有休息）", met: 3.5, source: "exp" },
  { id: "circuit", name: "力量训练（循环式，高强度）", met: 6.0, source: "exp" },
  { id: "swim", name: "游泳（休闲，一般强度）", met: 6.0, source: "exp" },
  { id: "elliptical", name: "椭圆机（中等）", met: 5.0, source: "exp" },
  { id: "spin", name: "动感单车（中等）", met: 6.8, source: "exp" },
  { id: "stairs", name: "爬楼梯（一般）", met: 8.0, source: "exp" },
];

export const MET_BY_ID = Object.fromEntries(MET_TABLE.map((m) => [m.id, m]));

// ---------- 食物交换表（每份 90 千卡；质量均为可食部，生重） ----------

const item = (id, name, grams, protein, fat, carb, examples = "", note = "") => ({ id, name, grams, kcal: 90, protein, fat, carb, examples, note });

export const EXCHANGE_GROUPS = [
  {
    id: "grain",
    name: "谷薯杂豆类",
    items: [
      item("grain-raw", "谷物（干、生）", 25, 2.5, 0.5, 19.0, "大米、面粉、玉米面、杂粮等（非加工类制品）"),
      item("noodle-bread", "面制品", 35, 2.5, 0.4, 18.0, "馒头、花卷、大饼、烧饼、面条（湿）、面包等"),
      item("rice-cooked", "米饭", 75, 2.0, 0.2, 19.4, "粳米饭、籼米饭等"),
      item("whole-grain", "全谷物", 25, 2.5, 0.7, 18.0, "糙米、全麦、玉米粒（干）、高粱、小米、荞麦、黄米、燕麦、青稞等"),
      item("beans", "杂豆类", 25, 5.5, 0.5, 15.0, "绿豆、赤小豆、芸豆、蚕豆、豌豆、眉豆等"),
      item("starch-noodle", "粉条、粉丝、淀粉类", 25, 0.3, 0.0, 21.2, "粉条、粉丝、团粉、玉米淀粉等"),
      item("pastry", "糕点和油炸类", 20, 1.4, 2.6, 13.0, "蛋糕、江米条、油条、油饼等"),
      item("tuber", "薯芋类", 100, 1.9, 0.2, 20.0, "马铃薯、甘薯、木薯、山药、芋头、大薯、豆薯等"),
    ],
  },
  {
    id: "veg",
    name: "蔬菜类",
    items: [
      item("veg-mixed", "蔬菜类（综合）", 250, 4.5, 0.7, 16.0, "所有常见蔬菜（不包含干、腌制、罐头类制品）", "分不清种类时按这个换算"),
      item("veg-dark-leaf", "嫩茎叶花菜类（深色）", 300, 7.3, 1.2, 14.0, "油菜、芹菜、乌菜、菠菜、鸡毛菜、香菜、萝卜缨、茴香、苋菜等", "特指胡萝卜素含量 ≥300 微克/100 克的蔬菜"),
      item("veg-light-leaf", "嫩茎叶花菜类（浅色）", 330, 7.2, 0.5, 14.2, "大白菜、奶白菜、圆白菜、娃娃菜、菜花、白笋、竹笋等"),
      item("veg-fruit", "茄果类", 375, 3.8, 0.7, 18.0, "茄子、西红柿、柿子椒、辣椒、西葫芦、黄瓜、丝瓜、南瓜等"),
      item("veg-root", "根茎类", 300, 3.2, 0.5, 19.2, "红萝卜、白萝卜、胡萝卜、水萝卜等", "不包括马铃薯、芋头"),
      item("veg-mushroom", "蘑菇类（鲜）", 275, 7.6, 0.6, 14.0, "香菇、草菇、平菇、白蘑、金针菇、牛肝菌等"),
      item("veg-mushroom-dry", "蘑菇类（干）", 30, 6.6, 0.8, 17.0, "香菇、木耳、茶树菇、榛蘑等干制品"),
      item("veg-legume", "鲜豆类", 250, 6.3, 0.7, 15.4, "豇豆、扁豆、四季豆、刀豆等"),
    ],
  },
  {
    id: "fruit",
    name: "水果类",
    items: [
      item("fruit-mixed", "水果类（综合）", 150, 1.0, 0.6, 20.0, "常见新鲜水果（不包含干制、糖渍、罐头类制品）"),
      item("fruit-citrus", "柑橘类", 200, 1.7, 0.6, 20.0, "橘子、橙子、柚子、柠檬"),
      item("fruit-pome", "仁果、核果、瓜果类", 175, 0.8, 0.4, 21.0, "苹果、梨、桃、李子、杏、樱桃、甜瓜、西瓜、黄金瓜、哈密瓜等"),
      item("fruit-berry", "浆果类", 150, 1.4, 0.5, 20.0, "葡萄、石榴、柿子、桑椹、草莓、无花果、猕猴桃等"),
      item("fruit-tropical", "枣和热带水果类", 75, 1.1, 1.1, 18.0, "各类鲜枣、芒果、荔枝、桂圆、菠萝、香蕉、榴莲、火龙果等"),
      item("fruit-dry", "果干类", 25, 0.7, 0.3, 19.0, "葡萄干、杏干、苹果干等"),
    ],
  },
  {
    id: "protein",
    name: "肉蛋水产品类",
    items: [
      item("meat-mixed", "畜禽肉类（综合）", 50, 8.0, 6.7, 0.7, "常见畜禽肉类", "分不清种类时按这个换算"),
      item("beef-lean", "畜肉类（脂肪含量 ≤5%）", 80, 16.0, 2.1, 1.3, "纯瘦肉、牛里脊、羊里脊等"),
      item("pork-loin", "畜肉类（脂肪含量 6%～15%）", 60, 11.5, 5.3, 0.3, "猪里脊、羊胸脯肉等"),
      item("meat-medium", "畜肉类（脂肪含量 16%～35%）", 30, 4.5, 7.7, 0.7, "前臀尖、猪大排、猪肉（硬五花）等"),
      item("meat-fat", "畜肉类（脂肪含量 ≥85%）", 10, 0.2, 8.9, 0.0, "肥肉、板油等"),
      item("poultry", "禽肉类", 50, 8.8, 6.0, 0.7, "鸡、鸭、鹅、火鸡等"),
      item("egg", "蛋类", 60, 7.6, 6.6, 1.6, "鸡蛋、鸭蛋、鹅蛋、鹌鹑蛋等"),
      item("seafood-mixed", "水产类（综合）", 90, 14.8, 2.9, 1.7, "常见淡水鱼、海水鱼，虾、蟹、贝类、海参等"),
      item("fish", "鱼类", 75, 13.7, 3.2, 1.0, "鲤鱼、草鱼、鲢鱼、鳙鱼、黄花鱼、带鱼、鲳鱼、鲈鱼等"),
      item("shellfish", "虾蟹贝类", 115, 15.8, 1.5, 3.1, "河虾、海虾、河蟹、海蟹、河蚌、蛤蜊、蛏子等"),
    ],
  },
  {
    id: "nut",
    name: "坚果类",
    items: [
      item("nut-mixed", "坚果（综合）", 20, 3.2, 5.8, 6.5, "常见的坚果、种子类"),
      item("nut-starch", "淀粉类坚果（碳水化合物 ≥40%）", 25, 2.5, 0.4, 16.8, "板栗、白果、芡实、莲子"),
      item("nut-high-fat", "高脂类坚果（脂肪 ≥40%）", 15, 3.2, 7.7, 2.9, "花生仁、西瓜子、松子、核桃、葵花子、南瓜子、杏仁、榛子、开心果、芝麻等"),
      item("nut-mid-fat", "中脂类坚果（脂肪 20%～40%）", 20, 3.2, 6.5, 5.3, "腰果、胡麻子、核桃（鲜）、白芝麻等"),
    ],
  },
  {
    id: "soy_dairy",
    name: "大豆、乳及其制品",
    items: [
      item("soybean", "大豆类", 20, 6.9, 3.3, 7.0, "黄豆、黑豆、青豆"),
      item("soy-flour", "豆粉", 20, 6.5, 3.7, 7.5, "黄豆粉"),
      item("tofu-firm", "北豆腐", 90, 11.0, 4.3, 1.8),
      item("tofu-soft", "南豆腐", 150, 9.3, 3.8, 3.9),
      item("tofu-dried", "豆皮、豆干", 50, 8.5, 4.6, 3.8, "豆腐干、豆腐丝、素鸡、素什锦等"),
      item("soymilk", "豆浆", 330, 8.0, 3.1, 8.0),
      item("milk", "液态乳（全脂）", 150, 5.0, 5.4, 7.4, "全脂牛奶等"),
      item("milk-skim", "液态乳（脱脂）", 265, 9.3, 0.8, 12.2, "脱脂牛奶等"),
      item("yogurt", "发酵乳（全脂）", 100, 2.8, 2.6, 12.9),
      item("cheese", "乳酪", 25, 5.6, 7.0, 1.9, "奶酪、干酪"),
      item("milk-powder", "乳粉", 20, 4.0, 4.5, 10.1, "全脂奶粉"),
    ],
  },
  {
    // 附录 2 的 6 类里没有烹调油。按 1 克脂肪 9 千卡折算，每份 10 克，好和其他各类一样按 90 千卡换算。
    id: "oil",
    name: "烹调油",
    items: [item("oil", "烹调油", 10, 0, 10, 0, "植物油、橄榄油、花生油、大豆油、菜籽油等")],
  },
];

export const EXCHANGE_ITEMS = EXCHANGE_GROUPS.flatMap((g) => g.items.map((it) => ({ ...it, group: g.id, groupName: g.name })));
export const EXCHANGE_BY_ID = Object.fromEntries(EXCHANGE_ITEMS.map((it) => [it.id, it]));

/**
 * 菜单里常见的叫法 → 交换表条目。查不到的食物，要么按营养成分表自带数值，要么换成表内同类食物。
 * 表里“食物举例”之外的同类别名（比如把藜麦归到全谷物）是本插件按同类食物补的对应，取的是该类的平均值。
 * 拿不准归哪一类的叫法（“瘦肉”“蛋清”“玉米”）故意不收：归错一类，能量和脂肪会差出一大截。
 */
export const FOOD_ALIASES = {
  大米: "grain-raw", 米: "grain-raw", 面粉: "grain-raw", 玉米面: "grain-raw", 杂粮: "grain-raw", 小米: "grain-raw", 荞麦面: "grain-raw",
  馒头: "noodle-bread", 花卷: "noodle-bread", 面条: "noodle-bread", 面包: "noodle-bread", 全麦面包: "noodle-bread", 烧饼: "noodle-bread", 大饼: "noodle-bread",
  米饭: "rice-cooked", 粳米饭: "rice-cooked", 籼米饭: "rice-cooked",
  糙米: "whole-grain", 燕麦: "whole-grain", 燕麦片: "whole-grain", 全麦: "whole-grain", 藜麦: "whole-grain", 青稞: "whole-grain", 高粱米: "whole-grain",
  绿豆: "beans", 红豆: "beans", 赤小豆: "beans", 红小豆: "beans", 芸豆: "beans", 鹰嘴豆: "beans", 蚕豆: "beans",
  粉丝: "starch-noodle", 粉条: "starch-noodle",
  油条: "pastry", 蛋糕: "pastry",
  红薯: "tuber", 紫薯: "tuber", 甘薯: "tuber", 土豆: "tuber", 马铃薯: "tuber", 山药: "tuber", 芋头: "tuber",
  菠菜: "veg-dark-leaf", 油菜: "veg-dark-leaf", 芹菜: "veg-dark-leaf", 苋菜: "veg-dark-leaf", 茼蒿: "veg-dark-leaf", 生菜: "veg-dark-leaf", 油麦菜: "veg-dark-leaf", 空心菜: "veg-dark-leaf", 西兰花: "veg-dark-leaf",
  大白菜: "veg-light-leaf", 圆白菜: "veg-light-leaf", 卷心菜: "veg-light-leaf", 娃娃菜: "veg-light-leaf", 菜花: "veg-light-leaf", 竹笋: "veg-light-leaf",
  西红柿: "veg-fruit", 番茄: "veg-fruit", 黄瓜: "veg-fruit", 茄子: "veg-fruit", 西葫芦: "veg-fruit", 柿子椒: "veg-fruit", 彩椒: "veg-fruit", 丝瓜: "veg-fruit", 南瓜: "veg-fruit",
  胡萝卜: "veg-root", 白萝卜: "veg-root", 萝卜: "veg-root",
  香菇: "veg-mushroom", 金针菇: "veg-mushroom", 平菇: "veg-mushroom", 杏鲍菇: "veg-mushroom", 蘑菇: "veg-mushroom", 海鲜菇: "veg-mushroom",
  木耳: "veg-mushroom-dry", 干香菇: "veg-mushroom-dry",
  四季豆: "veg-legume", 豆角: "veg-legume", 豇豆: "veg-legume", 扁豆: "veg-legume",
  橘子: "fruit-citrus", 橙子: "fruit-citrus", 柚子: "fruit-citrus", 柠檬: "fruit-citrus", 橙: "fruit-citrus",
  苹果: "fruit-pome", 梨: "fruit-pome", 桃: "fruit-pome", 李子: "fruit-pome", 樱桃: "fruit-pome", 西瓜: "fruit-pome", 甜瓜: "fruit-pome", 哈密瓜: "fruit-pome", 黄金瓜: "fruit-pome",
  葡萄: "fruit-berry", 草莓: "fruit-berry", 猕猴桃: "fruit-berry", 桑椹: "fruit-berry", 柿子: "fruit-berry", 石榴: "fruit-berry", 无花果: "fruit-berry", 蓝莓: "fruit-berry",
  香蕉: "fruit-tropical", 芒果: "fruit-tropical", 荔枝: "fruit-tropical", 桂圆: "fruit-tropical", 菠萝: "fruit-tropical", 火龙果: "fruit-tropical", 鲜枣: "fruit-tropical",
  葡萄干: "fruit-dry", 红枣干: "fruit-dry",
  纯瘦肉: "beef-lean", 牛里脊: "beef-lean", 羊里脊: "beef-lean", 牛瘦肉: "beef-lean", 瘦牛肉: "beef-lean", 瘦羊肉: "beef-lean", 鸡胸肉: "poultry",
  猪里脊: "pork-loin", 猪瘦肉: "pork-loin", 瘦猪肉: "pork-loin", 里脊: "pork-loin", 羊胸脯肉: "pork-loin",
  五花肉: "meat-medium", 排骨: "meat-medium", 猪大排: "meat-medium", 牛腩: "meat-medium", 肥肉: "meat-fat",
  去皮鸡腿: "poultry", 鸭肉: "poultry", 鸡肉: "poultry", 鸡胸: "poultry",
  鸡蛋: "egg", 蛋: "egg", 鹌鹑蛋: "egg", 鸭蛋: "egg",
  鱼: "fish", 草鱼: "fish", 鲈鱼: "fish", 带鱼: "fish", 黄花鱼: "fish", 鲳鱼: "fish", 鲑鱼: "fish", 三文鱼: "fish", 鳕鱼: "fish",
  虾: "shellfish", 虾仁: "shellfish", 蛤蜊: "shellfish", 扇贝: "shellfish", 蟹: "shellfish",
  核桃: "nut-high-fat", 花生: "nut-high-fat", 花生仁: "nut-high-fat", 杏仁: "nut-high-fat", 榛子: "nut-high-fat", 开心果: "nut-high-fat", 芝麻: "nut-high-fat", 瓜子: "nut-high-fat", 松子: "nut-high-fat", 坚果: "nut-high-fat",
  板栗: "nut-starch", 莲子: "nut-starch", 腰果: "nut-mid-fat",
  黄豆: "soybean", 黑豆: "soybean", 青豆: "soybean", 豆浆: "soymilk", 无糖豆浆: "soymilk",
  北豆腐: "tofu-firm", 老豆腐: "tofu-firm", 南豆腐: "tofu-soft", 嫩豆腐: "tofu-soft", 内酯豆腐: "tofu-soft", 豆腐: "tofu-firm", 豆干: "tofu-dried", 豆腐干: "tofu-dried", 豆皮: "tofu-dried",
  牛奶: "milk", 全脂牛奶: "milk", 纯牛奶: "milk", 脱脂牛奶: "milk-skim", 脱脂奶: "milk-skim", 酸奶: "yogurt", 无糖酸奶: "yogurt", 奶酪: "cheese",
  烹调油: "oil", 植物油: "oil", 橄榄油: "oil", 花生油: "oil", 大豆油: "oil", 菜籽油: "oil", 食用油: "oil", 油: "oil",
};

/**
 * 官方“食物举例”里的食物 → 条目。括号里的话（“（干）”“（不包含干、腌制、罐头类制品）”）去掉，
 * 只收三个字以上的（“猪肉”“牛肉”这种两个字的说法太笼统，归错一类脂肪会差很多）。
 */
const EXAMPLE_INDEX = {};
for (const it of EXCHANGE_ITEMS) {
  for (const raw of it.examples.split("、")) {
    const k = raw.replace(/（.*$/, "").replace(/等$/, "").trim();
    if (k.length >= 3 && !/常见|所有|）/.test(k) && !FOOD_ALIASES[k] && !EXCHANGE_BY_ID[k] && !EXAMPLE_INDEX[k]) EXAMPLE_INDEX[k] = it.id;
  }
}

/** 按名字、别名或官方举例找交换表条目；找不到返回 null。 */
export function findFood(name) {
  const key = String(name ?? "").trim();
  if (!key) return null;
  if (EXCHANGE_BY_ID[key]) return EXCHANGE_BY_ID[key];
  const id = FOOD_ALIASES[key] || EXAMPLE_INDEX[key];
  return (id && EXCHANGE_BY_ID[id]) || null;
}

// ---------- 膳食限量（官方数字，写进计划时带上出处） ----------

export const LIMITS = {
  saltG: 5,
  oilGeneral: [25, 30],
  oilWeightLoss: [20, 25],
  addedSugarMaxG: 50,
  addedSugarBestG: 25,
  alcoholG: 15,
  alcoholKcalPerG: 7,
  waterMl: { male: 1700, female: 1500 },
  fibreG: 25,
  fruitVegG: 400,
  steps: 6000,
  minutesPerWeek: 150,
};
