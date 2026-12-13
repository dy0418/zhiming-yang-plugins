// 训练记录、身体打卡、体能测试三类输入的校验与规范化。校验不通过时抛出中文说明。
import { fail, fmtDate, num, parseDate } from "./util.mjs";

export const LOG_STATUS = ["完成", "部分完成", "取消", "自行训练"];
export const INTENSITY = ["很低", "低", "中等", "高", "极高"];
const INTENSITY_ALIAS = {
  很轻: "很低",
  轻度: "低",
  轻松: "低",
  中: "中等",
  中等强度: "中等",
  中高强度: "高",
  高强度: "高",
  极高强度: "极高",
  最大: "极高",
};

const optionalNumber = (value, label, min, max) =>
  value === undefined || value === null || value === "" ? null : num(value, label, { min, max });

/** 疼痛可以写成一个数、一个对象或一个数组。统一成 [{ level, location, note? }]。 */
export function normalizePain(pain, where) {
  if (pain === undefined || pain === null || pain === "") return [];
  const list = Array.isArray(pain) ? pain : [pain];
  return list.map((item, i) => {
    const label = `${where}第 ${i + 1} 处疼痛`;
    if (typeof item === "number" || typeof item === "string") {
      return { level: num(item, label, { min: 0, max: 10 }), location: "未说明部位" };
    }
    if (!item || typeof item !== "object") fail(`${label}应写成 0 到 10 的数字，或带 level、location 的对象`);
    const level = num(item.level, `${label}的程度 level`, { min: 0, max: 10 });
    const location = String(item.location ?? "").trim() || "未说明部位";
    return item.note ? { level, location, note: String(item.note) } : { level, location };
  });
}

function normalizeSet(set, label) {
  if (!set || typeof set !== "object") fail(`${label}应是对象，例如 {"weight": 20, "reps": 10, "rpe": 7}`);
  const reps = num(set.reps ?? set.count, `${label}的次数 reps`, { min: 0, max: 5000 });
  const weight = optionalNumber(set.weight ?? set.load, `${label}的重量 weight（千克）`, 0, 3000) ?? 0;
  const rpe = optionalNumber(set.rpe, `${label}的自觉用力 rpe`, 1, 10);
  const out = { weight, reps };
  if (rpe !== null) out.rpe = rpe;
  if (set.warmup) out.warmup = true;
  return out;
}

function normalizeExercise(ex, i, where) {
  const label = `${where}第 ${i + 1} 个动作`;
  if (!ex || typeof ex !== "object") fail(`${label}应是对象`);
  const name = String(ex.exercise ?? "").trim();
  if (!name) fail(`${label}缺少动作名称 exercise`);
  const out = { exercise: name };
  for (const key of ["planExercise", "pattern", "note"]) if (ex[key]) out[key] = String(ex[key]);
  if (Array.isArray(ex.muscles) && ex.muscles.length) out.muscles = ex.muscles.map(String);
  if (ex.sets !== undefined && ex.sets !== null && !Array.isArray(ex.sets)) {
    // 只知道做了几组、没有重量和次数时，记成若干个空组：计入组数，不产生训练量。
    const count = num(ex.sets, `${label}的组数 sets`, { min: 0, max: 100, integer: true });
    out.sets = Array.from({ length: count }, () => ({ weight: 0, reps: 0 }));
  } else {
    out.sets = (Array.isArray(ex.sets) ? ex.sets : []).map((set, j) => normalizeSet(set, `${label}第 ${j + 1} 组`));
  }
  if (ex.skipped) out.skipped = true;
  return out;
}

function normalizeCardio(item, i, where) {
  const label = `${where}第 ${i + 1} 项有氧`;
  if (!item || typeof item !== "object") fail(`${label}应是对象，例如 {"modality": "快走", "minutes": 30, "avgHr": 128}`);
  const modality = String(item.modality ?? item.exercise ?? item.name ?? "").trim();
  if (!modality) fail(`${label}缺少项目名 modality`);
  const out = { modality, minutes: num(item.minutes ?? item.duration, `${label}的时长 minutes`, { min: 0.5, max: 1440 }) };
  for (const [key, name, min, max] of [
    ["distanceKm", "距离 distanceKm（千米）", 0, 1000],
    ["avgHr", "平均心率 avgHr", 30, 250],
    ["maxHr", "最高心率 maxHr", 30, 250],
    ["rpe", "自觉用力 rpe", 1, 20],
  ]) {
    const value = optionalNumber(item[key], `${label}的${name}`, min, max);
    if (value !== null) out[key] = value;
  }
  if (item.intensity !== undefined && item.intensity !== null && item.intensity !== "") {
    const text = String(item.intensity).trim();
    out.intensity = INTENSITY.includes(text) ? text : INTENSITY_ALIAS[text] ?? null;
    if (!out.intensity) fail(`${label}的强度 intensity 只能是「很低」「低」「中等」「高」「极高」之一，收到的是「${text}」`);
  }
  if (item.note) out.note = String(item.note);
  return out;
}

/** 训练记录：一行一次训练课。 */
export function normalizeLog(entry, where = "训练记录") {
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) fail(`${where}应是一个对象`);
  const out = { ...entry };
  out.date = fmtDate(parseDate(entry.date, `${where}的日期`));
  const status = entry.status ?? "完成";
  if (!LOG_STATUS.includes(status)) {
    fail(`${where}的状态 status 只能是「完成」「部分完成」「取消」「自行训练」之一，收到的是「${status}」`);
  }
  out.status = status;
  const minutes = optionalNumber(entry.minutes, `${where}的时长 minutes`, 0, 1440);
  if (minutes !== null) out.minutes = minutes;
  if (status === "取消") {
    out.exercises = [];
    out.cardio = [];
  } else {
    const exercises = Array.isArray(entry.exercises) ? entry.exercises : [];
    const cardio = Array.isArray(entry.cardio) ? entry.cardio : [];
    if (!exercises.length && !cardio.length && !(minutes > 0)) {
      fail(`${where}（${out.date}）没有动作、没有有氧，也没有时长 minutes。至少写一项；如果是没练，把 status 设为「取消」。`);
    }
    out.exercises = exercises.map((ex, i) => normalizeExercise(ex, i, where));
    out.cardio = cardio.map((item, i) => normalizeCardio(item, i, where));
  }
  out.pain = normalizePain(entry.pain, where);
  const rpe = optionalNumber(entry.rpe, `${where}的整课自觉用力 rpe（0 到 10）`, 0, 10);
  if (rpe !== null) out.rpe = rpe;
  return out;
}

const CHECKIN_FIELDS = [
  ["weight", "体重 weight（千克）", 2, 500],
  ["bodyFat", "体脂率 bodyFat（%）", 1, 75],
  ["waist", "腰围 waist（厘米）", 30, 250],
  ["hip", "臀围 hip（厘米）", 30, 250],
  ["chest", "胸围 chest（厘米）", 30, 250],
  ["arm", "臂围 arm（厘米）", 10, 100],
  ["thigh", "大腿围 thigh（厘米）", 20, 200],
  ["calf", "小腿围 calf（厘米）", 10, 100],
  ["sleepHours", "睡眠时长 sleepHours（小时）", 0, 24],
  ["restingHr", "安静心率 restingHr", 25, 160],
  ["soreness", "肌肉酸痛 soreness（0 到 10）", 0, 10],
  ["stress", "压力 stress（0 到 10）", 0, 10],
  ["energy", "精力 energy（0 到 10）", 0, 10],
  ["steps", "步数 steps", 0, 1000000],
];

/** 身体与恢复打卡：每个字段都可以不填，但至少要有一项。 */
export function normalizeCheckin(entry, where = "身体打卡") {
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) fail(`${where}应是一个对象`);
  const out = { ...entry };
  out.date = fmtDate(parseDate(entry.date, `${where}的日期`));
  let filled = 0;
  for (const [key, label, min, max] of CHECKIN_FIELDS) {
    const value = optionalNumber(entry[key], `${where}的${label}`, min, max);
    if (value !== null) {
      out[key] = value;
      filled += 1;
    } else delete out[key];
  }
  if (!filled) fail(`${where}（${out.date}）没有任何指标。至少写一项，例如 weight、sleepHours、restingHr。`);
  return out;
}

/** 体能测试：一行一项，例如 {"date": "2026-12-13", "metric": "30 秒坐站", "value": 14, "unit": "次"}。 */
export function normalizeTest(entry, where = "体能测试") {
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) fail(`${where}应是一个对象`);
  const metric = String(entry.metric ?? entry.name ?? "").trim();
  if (!metric) fail(`${where}缺少测试项目 metric`);
  return {
    ...entry,
    date: fmtDate(parseDate(entry.date, `${where}的日期`)),
    metric,
    value: num(entry.value, `${where}「${metric}」的成绩 value`, { min: 0, max: 1000000 }),
    ...(entry.unit ? { unit: String(entry.unit) } : {}),
  };
}

/** 按强度文字归一；不认识的写法返回 null。 */
export function normalizeIntensity(text) {
  if (text === undefined || text === null || String(text).trim() === "") return null;
  const value = String(text).trim();
  return INTENSITY.includes(value) ? value : INTENSITY_ALIAS[value] ?? null;
}
