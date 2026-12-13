// 建档评估：身体指标、心率区间、能量与蛋白质参考、推算 1RM，以及开始训练前要处理的安全提示。
// 只做算术和规则判断，不诊断。公式与出处见 references/evidence-and-verification.md。
import { fail, fmt, mdTable, num, parseDate, round, today } from "./util.mjs";

const MALE = /^(男|m|male|男子|男生|男性)$/i;
const FEMALE = /^(女|f|female|女子|女生|女性)$/i;
const DEFICIT_WORDS = /减脂|减重|减肥|瘦身|降体重|减掉|fat\s*loss|weight\s*loss|cut/i;
const SURPLUS_WORDS = /增肌|增重|长肌肉|长肉|增肥|变壮|muscle\s*gain|hypertrophy|bulk/i;
const NOVICE_WORDS = /新手|初学|零基础|没练过/;
const EATING_DISORDER_WORDS = /进食障碍|厌食|贪食/;

export function normalizeSex(value) {
  if (value === undefined || value === null || String(value).trim() === "") return null;
  const text = String(value).trim();
  if (MALE.test(text)) return "男";
  if (FEMALE.test(text)) return "女";
  fail(`性别填「男」或「女」，收到的是「${value}」`);
}

/** 优先用档案里的年龄；没有年龄但有出生日期时，按出生日期算周岁。都没有返回 null。 */
export function ageOf(profile, ref = today()) {
  const box = profile ?? {};
  if (box.age !== undefined && box.age !== null && String(box.age).trim() !== "") {
    return round(num(box.age, "年龄", { min: 0, max: 120 }), 1);
  }
  if (box.birthDate) {
    const birth = parseDate(box.birthDate, "出生日期");
    if (birth > ref) fail("出生日期晚于今天");
    const beforeBirthday =
      ref.getMonth() < birth.getMonth() || (ref.getMonth() === birth.getMonth() && ref.getDate() < birth.getDate());
    return ref.getFullYear() - birth.getFullYear() - (beforeBirthday ? 1 : 0);
  }
  return null;
}

export const hasTag = (profile, word) => (profile?.populations ?? []).some((tag) => String(tag).includes(word));
export const isPregnant = (profile) => hasTag(profile, "孕期") || hasTag(profile, "怀孕");
export const isPostpartum = (profile) => hasTag(profile, "产后");
export const isNovice = (profile) => NOVICE_WORDS.test(String(profile?.experience ?? ""));

/** 按年龄自动给出的人生阶段标签。 */
export function ageTag(age) {
  if (age === null) return [];
  if (age < 6) return ["学龄前儿童"];
  if (age < 13) return ["儿童"];
  if (age < 18) return ["青少年"];
  if (age < 40) return ["青年"];
  if (age < 65) return ["中年"];
  if (age < 80) return ["老年人"];
  return ["高龄老人"];
}

const classCn = (bmi) => (bmi < 18.5 ? "偏瘦" : bmi < 24 ? "正常" : bmi < 28 ? "超重" : "肥胖");
const classWho = (bmi) => (bmi < 18.5 ? "偏瘦" : bmi < 25 ? "正常" : bmi < 30 ? "超重" : "肥胖");

/** 身体指标。18 岁以下和孕期不按成人标准解读体重指数。 */
export function bodyMeasures(profile, age) {
  const box = profile ?? {};
  const height = num(box.heightCm, "身高（厘米）", { optional: true, min: 40, max: 250 });
  const weight = num(box.weightKg, "体重（千克）", { optional: true, min: 2, max: 500 });
  const waist = num(box.waistCm, "腰围（厘米）", { optional: true, min: 30, max: 250 });
  const hip = num(box.hipCm, "臀围（厘米）", { optional: true, min: 30, max: 250 });
  const sex = normalizeSex(box.sex);
  const pregnant = isPregnant(box);
  const adult = age === null || age >= 18;
  const hasBmi = height !== null && weight !== null;
  const square = (height / 100) ** 2;
  const range = (low, high) => (hasBmi ? [round(low * square, 1), round(high * square, 1)] : null);
  let note = "";
  if (pregnant) note = "孕期不按体重指数评估体重";
  else if (!adult) note = "18 岁以下不按成人标准判定，需要对照同龄人的生长标准";
  // 分级用取整到 0.1 之后的数值，和显示出来的数保持一致。
  const bmi = hasBmi ? round(weight / square, 1) : null;
  const graded = hasBmi && adult && !pregnant;
  return {
    height,
    weight,
    waist,
    hip,
    sex,
    bmi,
    interpretable: graded,
    note,
    classCn: graded ? classCn(bmi) : "",
    classWho: graded ? classWho(bmi) : "",
    weightRangeCn: adult && !pregnant ? range(18.5, 23.9) : null,
    weightRangeWho: adult && !pregnant ? range(18.5, 24.9) : null,
    whtr: waist !== null && height !== null ? round(waist / height, 2) : null,
    whr: waist !== null && hip !== null ? round(waist / hip, 2) : null,
  };
}

/**
 * 心率区间（储备心率法，即 Karvonen 公式）。最大心率用 208 − 0.7 × 年龄估算，另有传统的 220 − 年龄。
 * 没给安静心率时按 65 次/分估算，并在结果里标明。
 */
export function heartRateZones(age, restingHr) {
  const max = 208 - 0.7 * age;
  const resting = restingHr ?? 65;
  const at = (share) => Math.round(resting + share * (max - resting));
  const band = (low, high) => [at(low), at(high)];
  const zones = [
    { name: "Z1", share: "50–60%", range: band(0.5, 0.6) },
    { name: "Z2", share: "60–70%", range: band(0.6, 0.7) },
    { name: "Z3", share: "70–80%", range: band(0.7, 0.8) },
    { name: "Z4", share: "80–90%", range: band(0.8, 0.9) },
    { name: "Z5", share: "90–100%", range: band(0.9, 1) },
  ];
  return {
    max,
    maxClassic: 220 - age,
    resting,
    estimated: restingHr === null || restingHr === undefined,
    light: band(0.3, 0.39),
    moderate: band(0.4, 0.59),
    vigorous: band(0.6, 0.89),
    zones,
  };
}

/** 把一次平均心率归到强度档：很低、低、中等、高、极高。没有心率数据时返回 null。 */
export function classifyHr(hr, zones) {
  if (!(hr > 0) || !zones) return null;
  const share = (hr - zones.resting) / (zones.max - zones.resting);
  if (share < 0.3) return "很低";
  if (share < 0.4) return "低";
  if (share < 0.6) return "中等";
  if (share < 0.9) return "高";
  return "极高";
}

const ACTIVITY_BY_DAYS = (days) => (days === null ? 1.2 : days <= 1 ? 1.2 : days <= 3 ? 1.375 : days <= 5 ? 1.55 : 1.725);

/** 解析 132/84 这样的血压读数。格式不对时抛出中文说明。 */
export function parseBp(text) {
  const m = /^\s*(\d{2,3})\s*\/\s*(\d{2,3})\s*$/.exec(String(text ?? ""));
  if (!m) fail(`血压应写成 收缩压/舒张压，例如 132/84，收到的是「${text}」`);
  return { sbp: Number(m[1]), dbp: Number(m[2]) };
}

/** 能量与蛋白质参考。未成年人、孕产期、有进食障碍史的人不给数值，只说明原因。 */
export function energyNeeds({ sex, age, height, weight, bmi, daysPerWeek, activityFactor, goal, pregnant, conditions }) {
  if (age === null || height === null || weight === null || sex === null) {
    return { available: false, reason: "填了年龄、性别、身高、体重后才能估算" };
  }
  if (age < 18) return { available: false, reason: "未成年人不按公式给减脂或增重的热量目标，需要时请医生或注册营养师参与" };
  if (pregnant) return { available: false, reason: "孕产期的热量和蛋白质目标由产科医生或注册营养师确定" };
  if ((conditions ?? []).some((item) => EATING_DISORDER_WORDS.test(String(item)))) {
    return { available: false, reason: "有进食障碍史的人不适用公式算出的热量目标，请转交专业人员" };
  }
  const bmr = sex === "男" ? 10 * weight + 6.25 * height - 5 * age + 5 : 10 * weight + 6.25 * height - 5 * age - 161;
  const factor = activityFactor ?? ACTIVITY_BY_DAYS(daysPerWeek);
  const tdee = Math.round((bmr * factor) / 10) * 10;
  const text = String(goal ?? "");
  let kind = "维持或体能";
  if (DEFICIT_WORDS.test(text)) kind = "减脂";
  else if (SURPLUS_WORDS.test(text)) kind = "增肌增重";
  const floor = sex === "男" ? 1500 : 1200;
  let low = tdee;
  let high = tdee;
  if (kind === "减脂") {
    low = Math.max(floor, tdee - 500);
    high = Math.max(floor, tdee - 300);
  }
  if (kind === "增肌增重") {
    low = tdee + 200;
    high = tdee + 300;
  }
  const referenceWeight = bmi !== null && bmi >= 30 ? round(25 * (height / 100) ** 2, 1) : weight;
  const perKg = age >= 65 ? [1.2, 1.5] : [1.4, 2.0];
  const pace = kind === "减脂" ? [round(weight * 0.005, 2), round(weight * 0.01, 2)] : null;
  return {
    available: true,
    kind,
    bmr: round(bmr),
    factor: round(factor, 3),
    tdee,
    target: [low, high],
    floor,
    protein: {
      perKg,
      grams: [round(referenceWeight * perKg[0]), round(referenceWeight * perKg[1])],
      referenceWeight,
      basis: referenceWeight === weight ? "现体重" : "体重指数 25 对应的体重（体重指数 30 及以上时按它估算）",
      source: age >= 65 ? "常用的老年人蛋白质建议，编写时未核对原文" : "国际运动营养学会 2017 年立场声明：运动人群每天每千克体重 1.4–2.0 克",
    },
    pace,
  };
}

/** Epley 与 Brzycki 两种推算。次数越多误差越大，超过 12 次的结果只作参考。 */
export function estimate1rm(weight, reps) {
  const epley = weight * (1 + reps / 30);
  const brzycki = reps < 37 ? (weight * 36) / (37 - reps) : null;
  return { epley: round(epley, 1), brzycki: brzycki === null ? null : round(brzycki, 1) };
}

/** 按推算 1RM 的百分比给出训练重量，取整到 2.5 千克。 */
export function loadTargets(e1rm) {
  return [95, 90, 85, 80, 75, 70, 65, 60].map((pct) => ({
    pct,
    load: round((e1rm * pct) / 100 / 2.5) * 2.5,
  }));
}

export function assessProfile(profile) {
  const box = profile ?? {};
  const age = ageOf(box);
  const body = bodyMeasures(box, age);
  const pregnant = isPregnant(box);
  const conditions = (box.conditions ?? []).map(String);
  const tags = [...ageTag(age)];
  if (body.interpretable && body.bmi >= 28) tags.push("超重肥胖");
  if (isPostpartum(box)) tags.push("产后");
  if (isNovice(box)) tags.push("初学者");
  const rawRhr = box.restingHr;
  const restingHr =
    rawRhr === undefined || rawRhr === null || String(rawRhr).trim() === "" ? null : num(rawRhr, "安静心率", { min: 25, max: 160 });
  const daysPerWeek = box.daysPerWeek === undefined || box.daysPerWeek === "" ? null : num(box.daysPerWeek, "每周训练天数", { min: 0, max: 7 });
  const activityFactor = box.activityFactor ? num(box.activityFactor, "活动系数", { min: 1.1, max: 2 }) : null;
  const hr = age === null ? null : heartRateZones(age, restingHr);
  const energy = energyNeeds({
    sex: body.sex,
    age,
    height: body.height,
    weight: body.weight,
    bmi: body.interpretable ? body.bmi : null,
    daysPerWeek,
    activityFactor,
    goal: box.goal,
    pregnant,
    conditions,
  });
  const bp = box.bp ? parseBp(box.bp) : null;
  return { age, tags, body, hr, energy, bp, flags: safetyFlags({ box, age, body, conditions, bp, pregnant, daysPerWeek }) };
}

/** 开始训练前要处理的事。level 从重到轻：先处理、注意、提示。 */
export function safetyFlags({ box, age, body, conditions, bp, pregnant, daysPerWeek }) {
  const flags = [];
  const add = (level, text) => flags.push({ level, text });
  const has = (word) => conditions.some((item) => new RegExp(word).test(item));
  const injuries = (box.injuries ?? []).map(String).filter(Boolean);
  if (pregnant) {
    add(
      "先处理",
      "孕期：先向产科医生确认可以运动。运动中出现阴道出血、头晕或快要晕倒、还没开始运动就气短、胸痛、头痛、肌肉无力、小腿疼痛或肿胀、规律而疼痛的宫缩、阴道流液，要停止运动并联系医生（美国妇产科医师学会）。"
    );
  }
  if (age !== null && age < 18) {
    add("先处理", "未成年人：需要监护人同意。以学习动作、多样化活动为主，不安排减脂节食，不做极限重量（世界卫生组织 2020 年指南）。");
  }
  if (conditions.length) {
    add("先处理", `有慢性病或特殊情况（${conditions.join("、")}）：开始前先取得医生的许可，并把医生给出的限制写进计划。`);
  }
  if (injuries.length) {
    add(
      "先处理",
      `有伤病或疼痛（${injuries.join("、")}）：引发疼痛的动作先换成不痛的替代动作。出现刺痛、肿胀、夜间痛、麻木无力，或两周不缓解，去看医生或物理治疗师。`
    );
  }
  if (has("高血压|血压高|血压")) {
    add("注意", "高血压：全程正常呼吸，不憋气，不突然发力；训练前测一次血压，安静血压达到 160/90 mmHg 及以上时先就医评估（PAR-Q+ 2025）。");
  }
  if (has("糖尿|血糖")) {
    add("注意", "糖尿病：用胰岛素或促泌剂的人训练时随身带快速吸收的糖；不宜连续两天以上不运动；每天检查双脚有无破损。");
  }
  if (has("骨质疏松|骨量|骨质")) {
    add("注意", "骨量偏低：以负重、抗阻和平衡训练为主；避免脊柱负重的弯腰前屈和大幅转体，避免容易摔倒的活动，开始前请医生确认。");
  }
  if (has("心脏|冠心|心衰|心律")) {
    add("注意", "有心脏方面的情况：以医生或心脏康复人员的方案为准；运动中出现胸痛、异常气短、心慌或晕厥感，立即停下并就医。");
  }
  if (bp && (bp.sbp >= 160 || bp.dbp >= 90)) {
    add("先处理", `安静血压 ${bp.sbp}/${bp.dbp} mmHg：达到 160/90 及以上，开始或继续训练前先就医评估（PAR-Q+ 2025）。`);
  } else if (bp && (bp.sbp >= 140 || bp.dbp >= 90)) {
    add("注意", `安静血压 ${bp.sbp}/${bp.dbp} mmHg：偏高。训练中避免憋气，以中等强度为主，并请医生确认。`);
  }
  if (age !== null && age > 45 && isNovice(box)) {
    add("注意", "45 岁以上且不习惯高强度到极量运动：上这个强度前先咨询合格的专业教练（PAR-Q+ 2025）。");
  }
  if (age !== null && age >= 65) {
    add("注意", "65 岁及以上：每周至少 3 天做强调平衡与力量的多组分训练，预防跌倒（世界卫生组织 2020 年指南，强推荐）。");
  }
  if (age !== null && age < 5) {
    add("提示", "5 岁以下不安排结构化的训练课，以全天的自由活动为主。");
  }
  if (body.interpretable) {
    if (body.bmi >= 28) {
      add("提示", "体重指数达到肥胖：有氧优先选快走、骑行、椭圆机、水中运动等低冲击项目，保护膝和踝。");
    }
    if (body.bmi < 18.5) {
      add("提示", "体重指数偏低：不建议减脂或限制热量；目标是增重时，按小步增加热量来安排。");
    }
    if (body.sex && body.waist !== null && (body.sex === "男" ? body.waist >= 90 : body.waist >= 85)) {
      add("注意", `腰围 ${body.waist} 厘米，达到中国成人中心性肥胖的腰围标准（男 90、女 85 厘米及以上）。`);
    }
    if (body.whtr !== null && body.whtr >= 0.5) {
      add("注意", `腰围身高比 ${fmt(body.whtr, 2)}：达到或超过 0.5，提示腹部脂肪偏多。`);
    }
  }
  const missing = [];
  if (age === null) missing.push("年龄");
  if (body.sex === null) missing.push("性别");
  if (body.height === null) missing.push("身高");
  if (body.weight === null) missing.push("体重");
  if (box.goal === undefined || box.goal === "") missing.push("目标");
  if (daysPerWeek === null) missing.push("每周训练天数");
  if (missing.length) {
    add("提示", `还没有这些信息：${missing.join("、")}。补上后估算更准，用 profile 命令更新。`);
  }
  const rank = { 先处理: 0, 注意: 1, 提示: 2 };
  return flags.sort((a, b) => rank[a.level] - rank[b.level]);
}
