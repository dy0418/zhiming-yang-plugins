// 概率计算与随机数：标准正态分布函数、对数正态阈值、可复现的随机数。

/** 标准正态分布函数 Φ(z)：Abramowitz–Stegun 26.2.17，绝对误差小于 7.5e-8。 */
export function normCdf(z) {
  if (!Number.isFinite(z)) return NaN;
  if (z === 0) return 0.5;
  if (z < -8.5) return 0;
  if (z > 8.5) return 1;
  const x = Math.abs(z);
  const t = 1 / (1 + 0.2316419 * x);
  const poly = t * (0.31938153 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
  const upper = (Math.exp((-x * x) / 2) / Math.sqrt(2 * Math.PI)) * poly;
  return z > 0 ? 1 - upper : upper;
}

/** mulberry32：小而快的可复现随机数发生器。 */
export function createRng(seed) {
  let state = (Number(seed) || 0) >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 标准正态随机数（Box–Muller），返回一个可以连续取样的函数。 */
export function createNormal(seed) {
  const rng = createRng(seed);
  let spare = null;
  return () => {
    if (spare !== null) {
      const value = spare;
      spare = null;
      return value;
    }
    let u = 0;
    while (u <= Number.EPSILON) u = rng();
    const v = rng();
    const radius = Math.sqrt(-2 * Math.log(u));
    spare = radius * Math.sin(2 * Math.PI * v);
    return radius * Math.cos(2 * Math.PI * v);
  };
}

export const weightedMean = (values, weights) => {
  const total = weights.reduce((sum, w) => sum + w, 0);
  return values.reduce((sum, value, i) => sum + value * weights[i], 0) / total;
};

/** 样本标准差（除以 n−1）；不足两个值时返回 0。 */
export function sampleSd(values) {
  if (values.length < 2) return 0;
  const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
  return Math.sqrt(values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / (values.length - 1));
};
