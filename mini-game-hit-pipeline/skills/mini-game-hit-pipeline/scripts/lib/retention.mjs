// 留存曲线：用给定的几个留存点拟合幂函数 r(t) = d1 · t^(-b)，补上没给的天，并外推到需要的天数。
// 约定：第 0 天是新增当天，留存记为 1；第 t 天（t ≥ 1）的留存 r(t) 表示新增 t 天后仍活跃的比例。
// 所有数字都来自输入，这里只负责拟合和求和。

const DAY_KEYS = ["d1", "d2", "d3", "d4", "d5", "d6", "d7", "d14", "d21", "d30", "d60", "d90"];

/**
 * 拟合留存曲线。
 * points 形如 { d1: 0.42, d3: 0.22, d7: 0.12, d30: 0.05 }，d1 必填，另外至少要有一个大于 0 的后续点。
 * 返回 { r(day), lt(horizon), b, days }；b 是衰减指数，days 是实际用到的点。
 */
export function fitRetention(points, { warn = () => {} } = {}) {
  const source = points && typeof points === "object" ? points : {};
  const picked = [];
  for (const key of DAY_KEYS) {
    const raw = source[key];
    if (raw === undefined || raw === null || raw === "") continue;
    let value = typeof raw === "string" ? Number(raw.replace(/[%,\s]/g, "")) : Number(raw);
    if (!Number.isFinite(value)) {
      warn(`留存「${key}」不是数字（${JSON.stringify(raw)}），已忽略`);
      continue;
    }
    if (value > 1) {
      value /= 100;
      warn(`留存「${key}」填的是 ${JSON.stringify(raw)}，按 ${Math.round(value * 100)}% 理解`);
    }
    if (value < 0 || value > 1) {
      warn(`留存「${key}」为 ${value}，不在 0 到 1 之间，已忽略`);
      continue;
    }
    picked.push({ day: Number(key.slice(1)), value });
  }
  const first = picked.find((p) => p.day === 1);
  if (!first || first.value <= 0) return { error: "留存曲线需要 d1（次日留存率，且大于 0）" };
  const later = picked.filter((p) => p.day > 1 && p.value > 0);
  if (!later.length) return { error: "留存曲线除 d1 外至少还需要一个大于 0 的后续留存点（如 d7 或 d30）" };
  // 最小二乘：ln(r / d1) = -b · ln(t)，只对大于 0 的点拟合
  let numerator = 0;
  let denominator = 0;
  for (const point of later) {
    const lnT = Math.log(point.day);
    numerator += Math.log(point.value / first.value) * lnT;
    denominator += lnT * lnT;
  }
  let b = -numerator / denominator;
  if (b < 0) {
    warn("后续留存高于次日留存，曲线按「不衰减」处理（b = 0）");
    b = 0;
  }
  if (b >= 1) warn(`衰减指数 b = ${b.toFixed(2)} 偏大（接近 1 或以上），外推的后期留存会非常低，请检查留存点是否合理`);
  const given = new Map(picked.map((p) => [p.day, p.value]));

  const r = (day) => {
    if (day <= 0) return 1;
    if (given.has(day)) return given.get(day);
    return first.value * Math.pow(day, -b);
  };
  const lt = (horizon) => {
    let sum = 1;
    for (let day = 1; day <= horizon; day += 1) sum += r(day);
    return sum;
  };
  return { r, lt, b, d1: first.value, days: picked.map((p) => p.day) };
}

/** 逐日的留存数组，下标是天数（0 表示新增当天） */
export function retentionSeries(curve, horizon) {
  const series = new Array(horizon + 1);
  for (let day = 0; day <= horizon; day += 1) series[day] = curve.r(day);
  return series;
}
