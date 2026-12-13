// 决策里该动手算的四笔账：连锁条件、期望值、加权打分、贝叶斯更新。纯函数，不读写文件。

export function toProb(value, what = "概率") {
  const s = String(value).trim();
  const isPercent = s.endsWith("%");
  const n = Number(isPercent ? s.slice(0, -1) : s);
  if (!Number.isFinite(n)) throw new Error(`「${value}」不是数字`);
  const p = isPercent ? n / 100 : n;
  if (p < 0 || p > 1) throw new Error(`${what}要在 0 到 1 之间（或写成百分数），现在是 ${value}`);
  return p;
}

export function toNumber(value, what) {
  const n = Number(String(value).trim());
  if (!Number.isFinite(n)) throw new Error(`${what}「${value}」不是数字`);
  return n;
}

const round = (n, digits = 4) => Math.round(n * 10 ** digits) / 10 ** digits;
const percent = (p) => `${(p * 100).toFixed(1)}%`;

/** 几个条件必须同时成立时，全部成立的概率，以及哪一环最值得先补。 */
export function chain(probabilities, labels = []) {
  if (probabilities.length < 2) throw new Error("至少给两个条件");
  const probs = probabilities.map((p, i) => toProb(p, `第 ${i + 1} 个概率`));
  const joint = probs.reduce((a, b) => a * b, 1);
  let weakest = 0;
  probs.forEach((p, i) => {
    if (p < probs[weakest]) weakest = i;
  });
  const others = probs.map((_, i) => probs.reduce((a, b, j) => a * (j === i ? 1 : b), 1));
  return {
    joint,
    fail: 1 - joint,
    weakest,
    links: probs.map((p, i) => ({
      label: labels[i] || `条件 ${i + 1}`,
      prob: p,
      gain: others[i] * 0.1,
      atNine: others[i] * 0.9,
    })),
  };
}

/** 几种结局的期望值、盈亏平衡点，以及按最坏情况倒推的投入上限。items: [{ name, prob, payoff }] */
export function expectedValue(items, { capital, maxLossPct } = {}) {
  if (items.length < 2) throw new Error("至少给两种结局");
  const scenarios = items.map((it) => ({
    name: it.name,
    prob: toProb(it.prob, `「${it.name}」的概率`),
    payoff: toNumber(it.payoff, `「${it.name}」的盈亏`),
  }));
  const sum = scenarios.reduce((a, s) => a + s.prob, 0);
  const normalized = Math.abs(sum - 1) > 0.005;
  if (normalized) for (const s of scenarios) s.prob /= sum;
  const expected = scenarios.reduce((a, s) => a + s.prob * s.payoff, 0);
  const mean = (list) => list.reduce((a, s) => a + s.prob * s.payoff, 0) / list.reduce((a, s) => a + s.prob, 0);
  const breakeven = [];
  for (const s of scenarios) {
    const rest = scenarios.filter((x) => x !== s);
    if (!rest.length) continue;
    const m = mean(rest);
    // 其余结局按原比例分掉剩下的概率时，这一个结局的概率到多少，期望值正好是零。
    if (s.payoff < 0 && m > 0) breakeven.push({ name: s.name, kind: "down", limit: m / (m - s.payoff) });
    if (s.payoff > 0 && m < 0) breakeven.push({ name: s.name, kind: "up", limit: -m / (s.payoff - m) });
  }
  const best = Math.max(...scenarios.map((s) => s.payoff));
  const worst = Math.min(...scenarios.map((s) => s.payoff));
  let cap;
  if (capital !== undefined && maxLossPct !== undefined && worst < 0) {
    const room = (toNumber(capital, "总资金") * toNumber(maxLossPct, "可承受的亏损比例")) / 100;
    cap = { room, loss: -worst, share: Math.min(1, room / -worst) };
  }
  return { scenarios, normalized, expected, best, worst, breakeven, cap };
}

/** 按一套标准给选项加权打分，并看名次经不经得起标准的变动。 */
export function weigh(criteria, options, { min = 0, max = 5 } = {}) {
  if (criteria.length < 2) throw new Error("至少给两项标准");
  if (options.length < 2) throw new Error("至少给两个选项");
  const totalWeight = criteria.reduce((a, c) => a + c.weight, 0);
  if (totalWeight <= 0) throw new Error("标准的权重加起来要大于零");
  const weights = criteria.map((c) => c.weight / totalWeight);
  for (const o of options) {
    if (o.scores.length !== criteria.length) throw new Error(`选项「${o.name}」给了 ${o.scores.length} 个分，标准有 ${criteria.length} 项`);
    o.scores.forEach((s, i) => {
      if (s < min || s > max) throw new Error(`选项「${o.name}」在「${criteria[i].name}」上的分 ${s} 超出了 ${min} 到 ${max}`);
    });
  }
  const score = (o) => o.scores.reduce((a, s, i) => a + s * weights[i], 0);
  const rank = (ws) =>
    options
      .map((o) => ({ name: o.name, total: o.scores.reduce((a, s, i) => a + s * ws[i], 0) }))
      .sort((x, y) => y.total - x.total);
  const ranked = rank(weights);
  const dominated = [];
  for (const a of options) {
    for (const b of options) {
      if (a === b) continue;
      if (a.scores.every((s, i) => s >= b.scores[i]) && a.scores.some((s, i) => s > b.scores[i])) dominated.push({ better: a.name, worse: b.name });
    }
  }
  const top = ranked[0].name;
  const flipWhenDropped = [];
  const fragile = [];
  if (ranked.length > 1) {
    const margin = ranked[0].total - ranked[1].total;
    const first = options.find((o) => o.name === top);
    const second = options.find((o) => o.name === ranked[1].name);
    criteria.forEach((c, k) => {
      const rest = weights.map((w, i) => (i === k ? 0 : w));
      const sum = rest.reduce((a, b) => a + b, 0);
      if (sum > 0 && rank(rest.map((w) => w / sum))[0].name !== top) flipWhenDropped.push(c.name);
      if (margin < weights[k]) fragile.push(c.name);
    });
  }
  return { weights, ranked, margin: ranked.length > 1 ? ranked[0].total - ranked[1].total : null, dominated, flipWhenDropped, fragile };
}

/** 一条新证据出现之后，原来的把握该调整到多少。 */
export function bayes({ prior, ifTrue, ifFalse }) {
  const p = toProb(prior, "原来的把握");
  const s = toProb(ifTrue, "成立时出现这个证据的概率");
  const f = toProb(ifFalse, "不成立时出现这个证据的概率");
  if (p * s + (1 - p) * f === 0 || p * (1 - s) + (1 - p) * (1 - f) === 0) throw new Error("这组概率算不出结果：证据在任何情况下都不可能出现，或一定出现。检查一下三个数。");
  return {
    prior: p,
    ifTrue: s,
    ifFalse: f,
    seen: (p * s) / (p * s + (1 - p) * f),
    unseen: (p * (1 - s)) / (p * (1 - s) + (1 - p) * (1 - f)),
  };
}

/** 打印用的数字：整数照写，其余留两位小数。 */
export const show = (n) => (Number.isInteger(round(n, 2)) ? String(round(n, 2)) : round(n, 2).toFixed(2));
export const showPercent = (p) => percent(round(p, 4));
