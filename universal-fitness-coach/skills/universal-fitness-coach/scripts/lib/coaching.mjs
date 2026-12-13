// 计划的校验、按日期取课、根据上次成绩给出下一次的建议负荷。
import { fmtDate, parseDate, weekdayIndex } from "./util.mjs";

export const PROGRESSIONS = ["double", "linear", "percent", "manual"];
const WEEKDAY_ALIASES = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 日: 7, 天: 7 };
const DRILL_TYPES = ["柔韧", "平衡", "技术", "恢复", "热身", "放松"];
const REP_RANGE = /^(\d+)\s*[-~–—至到]\s*(\d+)$/;

/** 动作名归一：去掉大小写、空格和标点，用来匹配计划和记录里同一个动作的不同写法。 */
export const exerciseKey = (name) =>
  String(name ?? "")
    .toLowerCase()
    .replace(/[\s·•.,，。:：;；()（）\-_/]/g, "");

/** 次数的写法：8-12、8~12、8至12、10、30秒、10/侧。认不出返回 null。 */
export function parseReps(reps) {
  if (reps === undefined || reps === null || reps === "") return null;
  if (typeof reps === "number") {
    return Number.isInteger(reps) && reps > 0 ? { low: reps, high: reps, timed: false, perSide: false } : null;
  }
  let text = String(reps).trim();
  const perSide = /每侧|单侧|每边|\/侧|\/边/.test(text);
  text = text.replace(/每侧|单侧|每边|\/侧|\/边/g, "").trim();
  const timed = /秒|s$/i.test(text);
  text = text.replace(/秒(钟)?|s$/i, "").trim();
  const range = REP_RANGE.exec(text);
  if (range) {
    const low = Number(range[1]);
    const high = Number(range[2]);
    return low >= 1 && high >= low ? { low, high, timed, perSide } : null;
  }
  const single = /^(\d+)$/.exec(text);
  return single && Number(single[1]) > 0 ? { low: Number(single[1]), high: Number(single[1]), timed, perSide } : null;
}

const roundTo = (value, step) => round(Math.round(value / step) * step, 2);

function checkItem(item, where, errors, warnings) {
  if (!item || typeof item !== "object") {
    errors.push(`${where}不是对象`);
    return;
  }
  const name = String(item.exercise ?? "").trim();
  if (!name) errors.push(`${where}缺少动作名称 exercise`);
  const type = item.type ?? "力量";
  if (type === "有氧") {
    if (!(Number(item.duration) > 0)) errors.push(`${where}：有氧项目要有时长 duration（分钟）`);
    return;
  }
  if (DRILL_TYPES.includes(type)) return;
  if (!(Number(item.sets) > 0)) errors.push(`${where}：力量项目要有组数 sets`);
  if (!parseReps(item.reps)) errors.push(`${where}：次数 reps 要写成 8-12、10、30秒、10/侧 这样的形式`);
  if (item.load !== undefined && item.load !== null && !(Number(item.load) >= 0)) errors.push(`${where}：负荷 load 应是不小于 0 的数字，自重写 null`);
  if (item.rpe !== undefined && item.rpe !== null && !(Number(item.rpe) >= 1 && Number(item.rpe) <= 10)) {
    errors.push(`${where}：自觉用力 rpe 应在 1 到 10 之间`);
  }
  const mode = item.progression;
  if (mode !== undefined && !PROGRESSIONS.includes(mode)) errors.push(`${where}：progression 只能是 ${PROGRESSIONS.join("、")}`);
  if ((mode ?? "manual") === "percent" && !(Number(item.percent) > 0 && Number(item.percent) < 100)) {
    errors.push(`${where}：按 1RM 百分比进阶时要给 percent（1 到 99）`);
  }
}

/** 周几的写法：1 到 7，或 周一、星期三、礼拜五、日。返回 1（周一）到 7（周日）。 */
function weekdayNumber(key) {
  if (/^[1-7]$/.test(key)) return Number(key);
  const alias = WEEKDAY_ALIASES[key.replace(/^周|^星期|^礼拜/, "")];
  return alias ?? null;
}

/**
 * 校验计划并做规范化。返回 { errors, warnings, plan }；errors 为空时 plan 才可用。
 */
export function validatePlan(input, { trainee } = {}) {
  const errors = [];
  const warnings = [];
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return { errors: ["计划应是一个 JSON 对象"], warnings, plan: null };
  }
  const plan = { ...input };
  if (trainee) plan.trainee = trainee;
  else if (!plan.trainee) errors.push("计划缺少 trainee（档案编号）");
  if (!String(plan.title ?? "").trim()) errors.push("计划缺少标题 title");
  try {
    const start = parseDate(plan.start, "计划的开始日期 start");
    if (weekdayIndex(start) !== 1) errors.push(`计划的开始日期 start 应是周一，${fmtDate(start)} 不是`);
  } catch (error) {
    errors.push(error.message);
  }
  if (!(Number(plan.weeks) >= 1 && Number.isInteger(Number(plan.weeks)))) errors.push("计划的周数 weeks 应是不小于 1 的整数");
  const sessions = plan.sessions;
  if (!sessions || typeof sessions !== "object" || Array.isArray(sessions) || !Object.keys(sessions).length) {
    errors.push("计划缺少课模板 sessions（至少一节课）");
  } else {
    const normalized = {};
    for (const [key, session] of Object.entries(sessions)) {
      const where = `课「${key}」`;
      if (!session || typeof session !== "object" || Array.isArray(session)) {
        errors.push(`${where}不是对象`);
        continue;
      }
      if (!String(session.name ?? "").trim()) errors.push(`${where}缺少名称 name`);
      if (!Array.isArray(session.items) || !session.items.length) errors.push(`${where}至少要有一个动作 items`);
      else session.items.forEach((item, i) => checkItem(item, `${where}第 ${i + 1} 个动作`, errors, warnings));
      if (session.progression !== undefined && !PROGRESSIONS.includes(session.progression)) {
        errors.push(`${where}：progression 只能是 ${PROGRESSIONS.join("、")}`);
      }
      normalized[key] = session;
    }
    plan.sessions = normalized;
    const schedule = {};
    for (const [key, value] of Object.entries(plan.schedule ?? {})) {
      const day = weekdayNumber(String(key));
      if (!day) {
        errors.push(`schedule 里的「${key}」不是周几：请写 1 到 7，或 周一、周三、日`);
        continue;
      }
      const list = Array.isArray(value) ? value : [value];
      for (const name of list) {
        if (!sessions[name]) errors.push(`schedule 安排了课「${name}」，但 sessions 里没有这一课`);
      }
      if (schedule[day]) warnings.push(`周${day}写了两次，已合并`);
      schedule[day] = [...(schedule[day] ?? []), ...list];
    }
    plan.schedule = schedule;
    const scheduled = new Set(Object.values(schedule).flat());
    for (const key of Object.keys(sessions)) if (!scheduled.has(key)) warnings.push(`课「${key}」没有排进 schedule`);
  }
  if (plan.kpis !== undefined && !Array.isArray(plan.kpis)) errors.push("kpis 应是数组");
  for (const [field, message] of [
    ["cautions", "cautions 应是字符串数组（训练时要注意的事，一条一句）"],
    ["notes", "notes 应是一段文字"],
  ]) {
    const value = plan[field];
    const bad = field === "cautions" ? !(Array.isArray(value) && value.every((item) => typeof item === "string")) : typeof value !== "string";
    if (value !== undefined && bad) errors.push(message);
  }
  return { errors, warnings, plan };
}
