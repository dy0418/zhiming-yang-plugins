// 录取把握的估计模型。算出来的是模型估计，不是官方数据，也不是承诺。
// 思路：把考生的初试估分看成一个分布，把“今年的复试线、录取最低分、录取均分”看成三个带不确定性的锚点，
//       逐个分数算“过线且复试胜出”的概率，再按估分分布加权。每个参数都有名字和默认值，报告里要连同假设一起写。
// 这个模块不读数据文件，不依赖命令行，方便单独测试。
import { clamp } from "./cli.mjs";

export const DEFAULTS = {
  weights: [0.5, 0.3, 0.2], // 近几年指标的加权权重（最近的在最前）；不足三年时按现有年数归一
  sigmaFloor: 6, // 复试线波动的标准差下限（分）
  sigmaData: { 1: 4, 2: 2, 3: 0 }, // 历史年份不足三年时追加的波动（分），键是年数
  sigmaSmall5: 4, // 上一年统考录取不超过 5 人时追加的波动
  sigmaSmall10: 2, // 上一年统考录取不超过 10 人时追加的波动
  sigmaPlanChange: 3, // 今年招生计划比上一年录取人数变动超过 planChange 时追加的波动
  planChange: 0.2,
  cushionDefault: 6, // 没有录取最低分时，按“复试线上浮这么多分”估计边缘分
  spreadDefault: 20, // 没有录取均分时，按“录取最低分上浮这么多分”估计稳妥分
  retestWeight: 0.4, // 复试成绩占综合成绩的比例；规定是初试一般不低于 50%
  retestRatio: 1.2, // 复试差额比例；规定是进入复试人数不少于招生计划的 120%
  edgeSpread: 2, // 贴线进复试的胜出率模型里，复试考生之间初试分差的宽度（以标准差为单位）
  p0Min: 0.02, // 贴线进复试的胜出率的下限（公式最大是 0.5，不需要上限）
  pAtMin: 0.5, // 初试正好等于预测的录取最低分时，复试胜出的概率
  pAtAvg: 0.9, // 初试达到预测的录取均分时，复试胜出的概率
  climb: 0.35, // 把握估计低于这个值算“冲刺”
  safe: 0.65, // 把握估计达到这个值算“稳妥”，介于两者之间是“均衡”
};

export const CLIMB = "冲刺";
export const BALANCED = "均衡";
export const SAFE = "稳妥";

const MAX_TOTAL = 500;

/** 输入数据不合法。只有这一类错误会被转成「无法测算」的提示；程序错误照常抛出，不混在用户输入的问题里。 */
export class InputError extends Error {}

/** 三角分布：low ≤ exp ≤ high，整数格点上的概率质量，总和为 1。max 是满分。 */
export function triangular(low, exp, high, max = MAX_TOTAL) {
  const lo = clamp(Math.round(Number(low)), 0, max);
  const hi = clamp(Math.round(Number(high)), lo, max);
  const e = clamp(Math.round(Number(exp)), lo, hi);
  const out = new Float64Array(max + 1);
  if (lo === hi) {
    out[lo] = 1; // 三点相同：全部质量集中在一个分数上
    return out;
  }
  const w = [];
  let sum = 0;
  for (let s = lo; s <= hi; s += 1) {
    // 峰在 e。e 落在左端或右端时就是半个三角，峰高取整个底边
    const value = s <= e ? (e > lo ? s - lo : hi - lo) : e < hi ? hi - s : 0;
    w.push(value);
    sum += value;
  }
  for (let k = 0; k < w.length; k += 1) out[lo + k] = w[k] / sum;
  return out;
}

/** 两个分布的卷积（各科分数相加）。 */
export function convolve(a, b) {
  const out = new Float64Array(a.length + b.length - 1);
  for (let i = 0; i < a.length; i += 1) {
    if (!a[i]) continue;
    for (let j = 0; j < b.length; j += 1) if (b[j]) out[i + j] += a[i] * b[j];
  }
  return out;
}

export const meanOf = (dist) => dist.reduce((acc, p, s) => acc + p * s, 0);

/** 累计概率第一次达到 q 的分数。 */
export function quantile(dist, q) {
  let acc = 0;
  for (let s = 0; s < dist.length; s += 1) {
    acc += dist[s];
    if (acc >= q) return s;
  }
  return dist.length - 1;
}

/** 标准正态分布的累积分布函数（Abramowitz-Stegun 近似，误差约 1e-7）。 */
export function normCdf(z) {
  const t = 1 / (1 + 0.2316419 * Math.abs(z));
  const d = 0.3989422804014327 * Math.exp((-z * z) / 2);
  const p = d * t * (0.31938153 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
  return z > 0 ? 1 - p : p;
}

/** 加权平均：values 按年份从旧到新；weights[0] 对应最近的一年。不足时只用最近的几个，权重重新归一。 */
export function weighted(values, weights = DEFAULTS.weights) {
  const recent = values.slice(-weights.length); // 从旧到新
  // weights 是“最近的在最前”，把它翻过来和 recent 对齐
  const w = weights.slice(weights.length - recent.length).reverse();
  const sum = w.reduce((a, b) => a + b, 0);
  return recent.reduce((acc, v, i) => acc + v * w[i], 0) / sum;
}

export function stdev(values) {
  if (values.length < 2) return 0;
  const m = values.reduce((a, b) => a + b, 0) / values.length;
  return Math.sqrt(values.reduce((a, b) => a + (b - m) ** 2, 0) / values.length);
}

export const bandOf = (p, P = DEFAULTS) => (p < P.climb ? CLIMB : p < P.safe ? BALANCED : SAFE);

const triple = (v) => (Array.isArray(v) && v.length === 3 && v.every((x) => Number.isFinite(Number(x))));
const ordered = (v, max) => Number(v[0]) <= Number(v[1]) && Number(v[1]) <= Number(v[2]) && Number(v[0]) >= 0 && Number(v[2]) <= max;

/**
 * 考生的总分分布：候选专业给了分科估分（subjects[].est）就把各科卷积；否则用总分三点估计（candidate.est，再退到 profile.est）。
 * 返回 null 表示没有估分，做不了定位。数据不合法时抛错，错误信息里说明是哪个候选专业。
 */
export function scoreDistribution(candidate, profile = {}) {
  const subjects = (candidate.subjects || []).filter((s) => s && triple(s.est));
  // 报错时用学校和专业指代候选，比内部编号好认
  const who = [candidate.school, candidate.major].filter(Boolean).join(" ") || candidate.id || "候选专业";
  for (const s of subjects) {
    const full = Number(s.full) || MAX_TOTAL;
    if (!ordered(s.est, full)) throw new InputError(`${who} 的科目「${s.name || ""}」估分应满足 保守 ≤ 正常 ≤ 乐观，且不超过满分 ${full}，收到的是 ${s.est.join("/")}`);
  }
  if (subjects.length >= 2) {
    let dist = null;
    for (const s of subjects) {
      const tri = triangular(s.est[0], s.est[1], s.est[2], Number(s.full) || MAX_TOTAL);
      dist = dist ? convolve(dist, tri) : tri;
    }
    // 保守和乐观取总分分布的 10%、90% 分位（各科同时发挥到极端的情况很少见，所以比各科三点直接相加更窄）；
    // 正常估分取各科正常估分之和，和目标分数拆解表里的合计对得上
    const low = quantile(dist, 0.1);
    const high = quantile(dist, 0.9);
    const exp = clamp(subjects.reduce((acc, s) => acc + Number(s.est[1]), 0), low, high);
    return { dist, bySubject: true, low, exp, high, maxScore: dist.length - 1 };
  }
  const total = triple(candidate.est) ? candidate.est : profile.est;
  if (!triple(total)) return null;
  if (!ordered(total, MAX_TOTAL)) throw new InputError(`${who} 的总分估分应满足 保守 ≤ 正常 ≤ 乐观，且不超过 500，收到的是 ${total.join("/")}`);
  return { dist: triangular(total[0], total[1], total[2], MAX_TOTAL), bySubject: false, low: Number(total[0]), exp: Number(total[1]), high: Number(total[2]), maxScore: MAX_TOTAL };
}

/**
 * 给一个候选专业做定位。c.years 是历年数据（从旧到新或乱序都可以），profile 是考生画像。
 * overrides 可以改 DEFAULTS 里的任何参数，也可以给 lineOf(year)，用它补国家线。
 */
export function assessCandidate(c, profile = {}, overrides = {}) {
  const P = { ...DEFAULTS, ...overrides };
  const years = (c.years || [])
    .filter((y) => y && y.line != null && Number.isFinite(Number(y.line)))
    .sort((a, b) => Number(a.year) - Number(b.year));
  if (!years.length) return { id: c.id, status: "no-data", reason: "没有带复试线（line）的历史年份，做不了分数定位" };
  const quality = [];
  const last = years[years.length - 1];
  const lines = years.map((y) => Number(y.line));
  const muLine = weighted(lines);
  let sigma = Math.max(P.sigmaFloor, stdev(lines)) + (P.sigmaData[Math.min(lines.length, 3)] || 0);

  const admittedLast = last.admitted != null && Number.isFinite(Number(last.admitted)) ? Number(last.admitted) : null;
  let cohort = "normal";
  if (admittedLast != null && admittedLast <= 5) {
    sigma += P.sigmaSmall5;
    cohort = "tiny";
    quality.push(`上一年统考只录取 ${admittedLast} 人，名额很少，年际波动大，估计的把握要打折扣`);
  } else if (admittedLast != null && admittedLast <= 10) {
    sigma += P.sigmaSmall10;
    cohort = "small";
    quality.push(`上一年统考录取 ${admittedLast} 人，名额偏少，年际波动较大`);
  }
  const planNow = c.thisYear && c.thisYear.plan != null ? Number(c.thisYear.plan) : null;
  let planChange = null;
  if (planNow != null && admittedLast) {
    planChange = planNow / admittedLast - 1;
    if (Math.abs(planChange) > P.planChange) {
      sigma += P.sigmaPlanChange;
      quality.push(`今年公布的招生计划 ${planNow} 人，比上一年统考录取 ${admittedLast} 人${planChange < 0 ? "减少" : "增加"} ${Math.round(Math.abs(planChange) * 100)}%，分数线的不确定性更大`);
    }
  }

  // 边缘分和稳妥分用“与复试线的差”来估：差比绝对水平稳定
  const gapsMin = years.filter((y) => y.admitMin != null && Number.isFinite(Number(y.admitMin))).map((y) => Number(y.admitMin) - Number(y.line));
  if (gapsMin.some((g) => g < 0)) quality.push("有年份的录取最低分低于复试线：名单里可能混有专项计划或调剂考生，口径要核对");
  const cushion = gapsMin.length ? Math.max(0, weighted(gapsMin)) : P.cushionDefault;
  if (!gapsMin.length) quality.push(`没有录取最低分，边缘分按复试线上浮 ${P.cushionDefault} 分估计（假设）`);
  const gapsAvg = years.filter((y) => y.admitAvg != null && y.admitMin != null).map((y) => Number(y.admitAvg) - Number(y.admitMin));
  const spread = gapsAvg.length ? Math.max(5, weighted(gapsAvg)) : P.spreadDefault;
  if (!gapsAvg.length) quality.push(`没有录取均分，稳妥分按边缘分上浮 ${P.spreadDefault} 分估计（假设）`);
  const muMin = muLine + Math.max(cushion, 1);
  const muAvg = muMin + spread;
  if (lines.length < 3) quality.push(`只有 ${lines.length} 年复试线，波动大小主要按经验下限估计`);

  // 贴线进复试的人，靠复试翻盘的概率：由复试占比和复录比决定，算法见下
  const wRetest = last.retestWeight != null ? clamp(Number(last.retestWeight), 0, 1) : P.retestWeight;
  const ratio = last.retest != null && admittedLast ? Number(last.retest) / admittedLast : last.retestRatio != null ? Number(last.retestRatio) : P.retestRatio;
  if (last.retest == null && last.retestRatio == null) quality.push(`没有复试人数，差额比例按 ${P.retestRatio} 估计（规定的下限）`);
  // 贴线进复试的人（初试在复试考生里排最后）的胜出率，用一个简化的模型估：
  // 综合成绩 = 初试权重 × 初试 + 复试权重 × 复试，复试成绩和初试无关；
  // 他要靠复试把初试的劣势拉回到“被刷线”之上，差额比例越大，要拉回的距离越大。
  // 结果是：复试占比越高胜出率越高，差额比例越大胜出率越低。这是假设，不是统计数据。
  const wFirst = 1 - wRetest;
  const p0 = Math.max(P.p0Min, 1 - normCdf((P.edgeSpread * wFirst * (1 - 1 / Math.max(ratio, 1))) / Math.max(wRetest, 1e-6)));

  const passLine = (s) => 1 - normCdf((muLine - s) / sigma);
  const win = (s) => {
    if (s <= muLine) return p0;
    if (s <= muMin) return p0 + (P.pAtMin - p0) * ((s - muLine) / (muMin - muLine));
    if (s <= muAvg) return P.pAtMin + (P.pAtAvg - P.pAtMin) * ((s - muMin) / (muAvg - muMin));
    return Math.min(1, P.pAtAvg + (1 - P.pAtAvg) * ((s - muAvg) / 15));
  };
  const point = (s) => passLine(s) * win(s);
  const scoreFor = (target) => {
    for (let s = 0; s <= MAX_TOTAL; s += 1) if (point(s) >= target) return s;
    return null;
  };

  let score = null;
  let p = null;
  try {
    score = scoreDistribution(c, profile);
  } catch (error) {
    if (!(error instanceof InputError)) throw error; // 程序错误不是考生的输入问题，照常抛出
    return { id: c.id, status: "bad-score", reason: error.message };
  }
  if (!score) quality.push("考生没有给估分，只出锚点，不出把握估计");
  else {
    p = 0;
    for (let s = 0; s < score.dist.length; s += 1) p += score.dist[s] * point(s);
  }

  // 数据置信度：年份数、有没有录取分数、名额规模。低置信度的候选，把握估计只能当参考
  const yearsWithAdmit = years.filter((y) => y.admitMin != null || y.admitAvg != null).length;
  let confidence = "中";
  if (lines.length >= 3 && yearsWithAdmit >= 2 && admittedLast != null && admittedLast > 10) confidence = "高";
  if (lines.length === 1 || (yearsWithAdmit === 0 && last.retest == null) || cohort === "tiny") confidence = "低";

  const rows = years.map((y) => {
    const admitted = y.admitted != null ? Number(y.admitted) : null;
    const applicants = y.applicants != null ? Number(y.applicants) : null;
    const retest = y.retest != null ? Number(y.retest) : null;
    const recommended = y.recommended != null ? Number(y.recommended) : null;
    const national = y.national != null ? Number(y.national) : overrides.lineOf ? overrides.lineOf(y) : null;
    return {
      year: Number(y.year),
      admitted,
      recommended,
      applicants,
      retest,
      line: Number(y.line),
      national: national != null ? national : null,
      lineGap: national != null ? Number(y.line) - national : null,
      admitMin: y.admitMin != null ? Number(y.admitMin) : null,
      admitAvg: y.admitAvg != null ? Number(y.admitAvg) : null,
      cushion: y.admitMin != null ? Number(y.admitMin) - Number(y.line) : null,
      ratio: applicants && admitted ? applicants / admitted : null,
      retestRatio: retest && admitted ? retest / admitted : null,
      recommendedShare: recommended != null && admitted ? recommended / (recommended + admitted) : null,
      source: y.source || "",
    };
  });
  if (!rows.some((r) => r.applicants)) quality.push("没有报考人数，算不出报录比（多数招生单位不公布，属正常现象）");

  return {
    id: c.id,
    status: "ok",
    anchors: {
      line: muLine,
      sigma,
      min: muMin,
      avg: muAvg,
      cushion,
      spread,
      lineLast: lines[lines.length - 1],
      lineMax: Math.max(...lines),
      lineMin: Math.min(...lines),
    },
    score: score ? { low: score.low, exp: score.exp, high: score.high, bySubject: score.bySubject } : null,
    p: p == null ? null : { total: p, low: point(score.low), exp: point(score.exp), high: point(score.high) },
    band: p == null ? null : bandOf(p, P),
    need: score ? { half: scoreFor(0.5), safe: scoreFor(P.safe) } : null,
    params: { p0, wFirst, ratio, wRetest },
    cohort,
    confidence,
    planChange,
    quality,
    years: rows,
  };
}

// ---------- 价值分与排序 ----------

export const VALUE_DIMS = [
  ["discipline", "学科实力"],
  ["platform", "学校平台"],
  ["location", "地域与就业"],
  ["funding", "培养条件"],
  ["fit", "个人匹配"],
];

// 不同读研目的下，五个维度的权重（评分锚点见 references/methodology.md）
export const GOAL_WEIGHTS = {
  读博: { discipline: 2, platform: 1.5, location: 1, funding: 1, fit: 1.5 },
  就业: { discipline: 1, platform: 1.5, location: 2, funding: 1, fit: 1 },
  资格: { discipline: 1, platform: 2, location: 1, funding: 1.5, fit: 1 },
  转行: { discipline: 1, platform: 1, location: 1.5, funding: 1, fit: 2 },
};

/** 五维价值分（每维 1 到 5）折成 0 到 100。缺的维度不计入，并在 missing 里列出。 */
export function valueScore(value, goal) {
  if (!value || typeof value !== "object") return null;
  const w = GOAL_WEIGHTS[goal] || {};
  let num = 0;
  let den = 0;
  const missing = [];
  for (const [key] of VALUE_DIMS) {
    const v = Number(value[key]);
    if (!Number.isFinite(v) || v < 1 || v > 5) {
      missing.push(key);
      continue;
    }
    const weight = w[key] ?? 1;
    num += weight * v;
    den += weight;
  }
  if (!den) return null;
  return { score: Math.round((num / den) * 20), missing, partial: missing.length > 0 };
}

// 风险偏好决定把握的权重：稳健的人更看重“考得上的概率”，进取的人更看重“考上了值不值”
export const GAMMA = { 稳健: 1.5, 均衡: 1.2, 进取: 0.8 };

/** 决策参考分：价值分乘以把握的伽马次方。只用于排序参考，不是结论。 */
export function decisionScore(value, p, risk) {
  if (value == null || p == null) return null;
  return Math.round(value * p ** (GAMMA[risk] ?? GAMMA[BALANCED]));
}

// ---------- 目标分数拆解 ----------

/**
 * 把“过线目标分”和“稳妥目标分”拆到各科：按考生各科正常估分的比例分配，
 * 再抬到单科线以上、压到满分以内。national 是国家线那一行（total、sub100、subOver100）。
 */
export function scoreTargets(candidate, anchors, national) {
  const subjects = (candidate.subjects || []).filter((s) => s && triple(s.est) && s.full != null);
  if (subjects.length < 2) return null;
  const fulls = subjects.map((s) => Number(s.full));
  const exps = subjects.map((s) => Number(s.est[1]));
  const needs = subjects.map((s) => (national && national.total != null ? (Number(s.full) > 100 ? national.subOver100 : national.sub100) : 0));
  const floorTotal = Math.max(anchors.line, national && national.total != null ? national.total : 0);

  const allocate = (target) => {
    const total = Math.min(target, fulls.reduce((a, b) => a + b, 0));
    const expSum = exps.reduce((a, b) => a + b, 0);
    let t = exps.map((e) => (total * e) / expSum);
    for (let round = 0; round < 8; round += 1) {
      const fixed = t.map((v, i) => v < needs[i] || v > fulls[i]);
      if (!fixed.some(Boolean)) break;
      t = t.map((v, i) => clamp(v, needs[i], fulls[i]));
      const free = exps.map((e, i) => (fixed[i] ? 0 : e));
      const freeSum = free.reduce((a, b) => a + b, 0);
      const delta = total - t.reduce((a, b) => a + b, 0);
      if (!freeSum || Math.abs(delta) < 0.5) break;
      t = t.map((v, i) => (fixed[i] ? v : v + (delta * free[i]) / freeSum));
    }
    const rounded = t.map((v) => Math.round(v));
    // 取整后总数可能差一两分，补到分数最高的那科
    const diff = Math.round(total) - rounded.reduce((a, b) => a + b, 0);
    if (diff) {
      const k = rounded.indexOf(Math.max(...rounded));
      rounded[k] = clamp(rounded[k] + diff, needs[k], fulls[k]);
    }
    return rounded;
  };

  const pass = allocate(Math.ceil(floorTotal));
  const safe = allocate(Math.ceil(anchors.avg));
  return {
    passTotal: pass.reduce((a, b) => a + b, 0),
    safeTotal: safe.reduce((a, b) => a + b, 0),
    floorTotal: Math.ceil(floorTotal),
    rows: subjects.map((s, i) => ({ name: s.name || `${fulls[i]}分科目`, full: fulls[i], est: exps[i], pass: pass[i], safe: safe[i], need: needs[i], gap: safe[i] - exps[i] })),
  };
}

// ---------- 分段录取率 ----------

const TRUE_TOKENS = new Set(["1", "true", "yes", "y", "是", "录取", "拟录取", "已录取", "admitted", "t"]);
const FALSE_TOKENS = new Set(["0", "false", "no", "n", "否", "未录取", "淘汰", "f", ""]);

/**
 * 用复试名单和录取名单整理出的逐人数据，算各分数段的录取率。
 * rows：[{ score: 初试总分, admitted: 是否录取 }]。step 是分数段宽度。
 * 这是经验数据，比模型估计可靠；但样本少时每一格只有几个人，不要过度解读。
 */
export function admitBands(rows, step = 10) {
  const clean = [];
  let unknown = 0;
  for (const r of rows || []) {
    const score = Number(r && r.score);
    if (!Number.isFinite(score) || score <= 0) continue;
    const token = String(r.admitted ?? "").trim().toLowerCase();
    if (!TRUE_TOKENS.has(token) && !FALSE_TOKENS.has(token)) unknown += 1;
    clean.push({ score, admitted: TRUE_TOKENS.has(token) });
  }
  if (!clean.length) return null;
  const groups = new Map();
  for (const r of clean) {
    const from = Math.floor(r.score / step) * step;
    if (!groups.has(from)) groups.set(from, { from, to: from + step - 1, n: 0, admitted: 0 });
    const g = groups.get(from);
    g.n += 1;
    if (r.admitted) g.admitted += 1;
  }
  const bands = [...groups.values()].sort((a, b) => b.from - a.from);
  let aboveN = 0;
  let aboveAdmitted = 0;
  for (const b of bands) {
    aboveN += b.n;
    aboveAdmitted += b.admitted;
    b.aboveN = aboveN;
    b.aboveAdmitted = aboveAdmitted;
  }
  return {
    step,
    total: clean.length,
    admittedTotal: clean.filter((r) => r.admitted).length,
    unknown,
    min: Math.min(...clean.map((r) => r.score)),
    max: Math.max(...clean.map((r) => r.score)),
    bands,
  };
}
