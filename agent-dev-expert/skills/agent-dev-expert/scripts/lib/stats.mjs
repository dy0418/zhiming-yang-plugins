// 统计用到的分布函数与区间估计。都是近似算法，精度写在各自的注释里。
// 评测的样本量动辄上百，近似误差远小于抽样误差，够用。

/** 标准正态分布的分位数（Acklam 有理逼近，绝对误差约 1.15e-9） */
export function normalQuantile(p) {
  if (Number.isNaN(p)) return NaN;
  if (p <= 0) return -Infinity;
  if (p >= 1) return Infinity;
  const a = [-3.969683028665376e1, 2.209460984245205e2, -2.759285104469687e2, 1.38357751867269e2, -3.066479806614716e1, 2.506628277459239];
  const b = [-5.447609879822406e1, 1.615858368580409e2, -1.556989798598866e2, 6.680131188771972e1, -1.328068155288572e1];
  const c = [-7.784894002430293e-3, -3.223964580411365e-1, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783];
  const d = [7.784695709041462e-3, 3.224671290700398e-1, 2.445134137142996, 3.754408661907416];
  const tail = 0.02425;
  if (p < tail) {
    const q = Math.sqrt(-2 * Math.log(p));
    return (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
  }
  if (p <= 1 - tail) {
    const q = p - 0.5;
    const r = q * q;
    return (((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q / (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1);
  }
  const q = Math.sqrt(-2 * Math.log(1 - p));
  return -(((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
}

/** 误差函数 erf（Abramowitz–Stegun 7.1.26，绝对误差不超过 1.5e-7） */
export function erf(x) {
  const sign = x < 0 ? -1 : 1;
  const ax = Math.abs(x);
  const t = 1 / (1 + 0.3275911 * ax);
  const y = 1 - (((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t) * Math.exp(-ax * ax);
  return sign * y;
}

/** 标准正态分布的累积分布函数 Φ(x) */
export function normalCdf(x) {
  return 0.5 * (1 + erf(x / Math.SQRT2));
}

/**
 * Wilson 得分区间： successes 次成功 / trials 次试验，置信度 conf（0 到 1）。
 * 小样本和成功率接近 0 或 1 时比「正态近似」稳，所以成功率一律用它。
 */
export function wilson(successes, trials, conf) {
  const z = normalQuantile(1 - (1 - conf) / 2);
  const n = trials;
  const p = successes / n;
  const z2 = z * z;
  const shrink = 1 + z2 / n;
  const center = (p + z2 / (2 * n)) / shrink;
  const half = (z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / shrink;
  return { p, z, low: Math.max(0, center - half), high: Math.min(1, center + half), half };
}

/** 卡方分布分位数（Wilson–Hilferty 近似），用于平均无故障时间的置信下限 */
export function chiSqQuantile(p, k) {
  const z = normalQuantile(p);
  const c = 2 / (9 * k);
  return k * (1 - c + z * Math.sqrt(c)) ** 3;
}

const factorial = (n) => {
  let f = 1;
  for (let i = 2; i <= n; i += 1) f *= i;
  return f;
};

/**
 * Erlang C：泊松到达 λ、指数服务 μ、c 个并行服务窗时「来了要排队」的概率。
 * a = λ/μ 是负载；ρ = a/c 是利用率，必须小于 1。等待时间 Wq = pw / (c·μ − λ)。
 * 返回 { rho, pw }；ρ ≥ 1 时 pw 返回 NaN（队列发散），调用方自己处理。
 */
export function erlangC(lambda, mu, c) {
  const a = lambda / mu;
  const rho = a / c;
  if (!(c >= 1) || a >= c) return { rho, pw: NaN };
  let sum = 0;
  for (let k = 0; k < c; k += 1) sum += (a ** k) / factorial(k);
  const top = (a ** c) / (factorial(c) * (1 - a / c));
  const pw = top / (sum + top);
  return { rho, pw };
}
