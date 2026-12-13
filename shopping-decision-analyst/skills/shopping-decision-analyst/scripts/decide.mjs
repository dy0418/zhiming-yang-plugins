#!/usr/bin/env node
// 决策矩阵：硬约束先筛，再按权重打分排名，然后检验这个排名靠不靠得住。
// 输出：一票否决与待确认项、加权总分与差距、按价格排的档位边际分析（每多花一档买到多少分）、
// 蒙特卡洛扰动下的胜率（权重和评分都可以有误差）、单个权重拉到多大会翻盘、对手要便宜到多少才能反超。
// 零依赖，需要 Node.js 18 及以上。
//
//   node decide.mjs <决策数据.json> [--json] [--out <结果.json>]
//
// 数据从文件读，路径写 - 时从标准输入读。--json 输出 JSON；--out 把结果另存一份。
// 不写 --out 时只打印，不写任何文件。字段说明见 references/scripts-guide.md。
// 评分是判断，不是测量：脚本只负责把判断算一致、把脆弱的地方指出来，不替人打分。
// 结尾会列出需要回头检查的事：有待确认的硬约束、给的成本分和价格曲线对不上、认不出的字段。

import {
  checkKeys,
  fail,
  finish,
  isObject,
  listOf,
  money,
  num,
  parseArgs,
  parseJson,
  pct,
  rate,
  readInput,
  round,
  runMain,
  text,
  writeText,
} from "./lib/common.mjs";

const HELP = `决策矩阵：硬约束筛查、加权评分、档位边际、敏感度、反超价。

用法：
  node decide.mjs <决策数据.json> [--json] [--out <结果.json>]

数据从文件读，路径写 - 时从标准输入读。--json 输出 JSON；--out 把结果另存一份。
不写 --out 时只打印，不写任何文件。字段说明见 references/scripts-guide.md。
权重和评分都由人或智能体给出，脚本只做计算和稳健性检验；随机模拟用固定种子，结果可复现。`;

const TOP_KEYS = ["scaleMax", "budget", "weights", "names", "priceField", "costDimension", "costCurve", "candidates", "sensitivity"];
const CANDIDATE_KEYS = ["id", "name", "netCost", "price", "constraints", "scores", "evidence", "pros", "cons", "note"];
const CONSTRAINT_KEYS = ["name", "status", "note"];
const SCORE_NOISE_DEFAULT = 0.5;
const WEIGHT_NOISE_DEFAULT = 0.3;
const RUNS_DEFAULT = 20000;
const SWING_STEPS = 300;
const STATUS = ["pass", "fail", "unknown"];

// 固定种子的伪随机数（mulberry32），保证同样的输入每次结果一样。
function prng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// 价格 → 成本分 的折线：价格越高分越低。两端之外按最近一段的斜率延伸，并夹在 0 到满分之间。
function makeCurve(points, scaleMax, label) {
  const pts = [...points].sort((a, b) => a.price - b.price);
  const scoreAt = (price) => {
    if (pts.length === 1) return pts[0].score;
    let i = 0;
    while (i < pts.length - 2 && price > pts[i + 1].price) i++;
    const [p0, p1] = [pts[i], pts[i + 1]];
    const slope = (p1.score - p0.score) / (p1.price - p0.price);
    return Math.min(scaleMax, Math.max(0, p0.score + slope * (price - p0.price)));
  };
  const priceFor = (score) => {
    const target = Math.min(scaleMax, Math.max(0, score));
    if (pts.length === 1) return target <= pts[0].score ? pts[0].price : null;
    let i = 0;
    while (i < pts.length - 2 && target < pts[i + 1].score) i++;
    const [p0, p1] = [pts[i], pts[i + 1]];
    const slope = (p1.score - p0.score) / (p1.price - p0.price);
    if (slope === 0) return target === p0.score ? p0.price : null;
    return round(p0.price + (target - p0.score) / slope, 6);
  };
  return { points: pts, scoreAt, priceFor, label };
}

function readCurve(raw, scaleMax, notes) {
  const points = listOf(raw, "costCurve").map((p, i) => {
    const w = `costCurve 的第 ${i + 1} 个点`;
    if (!isObject(p)) fail(`${w}需要是对象 { price, score }`);
    return { price: num(p.price, `${w}的 price`, { min: 0 }), score: num(p.score, `${w}的 score`, { min: 0, max: scaleMax }) };
  });
  if (points.length === 0) fail("costCurve 需要至少一个点 { price, score }");
  const sorted = [...points].sort((a, b) => a.price - b.price);
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i].price === sorted[i - 1].price) fail(`costCurve 里价格 ${money(sorted[i].price)} 出现了两次`);
    if (sorted[i].score > sorted[i - 1].score) fail("costCurve 的分数要随价格升高而不升：越贵成本分越低");
  }
  return { points: sorted };
}

function totalOf(scores, weights, keys) {
  let sum = 0;
  for (const k of keys) sum += weights[k] * scores[k];
  return sum;
}

function analyze(input) {
  const notes = [];
  if (!isObject(input)) fail("决策数据需要是对象 { scaleMax, weights, candidates, … }");
  checkKeys(input, TOP_KEYS, "决策数据", notes);
  const scaleMax = num(input.scaleMax, "scaleMax", { min: 1, optional: true }) ?? 10;
  const budget = num(input.budget, "budget", { min: 0, optional: true });
  const priceField = text(input.priceField, "priceField", { optional: true }) || "netCost";
  if (!["netCost", "price"].includes(priceField)) fail("priceField 只能是 netCost（到手净价，默认）或 price");

  // 权重：正数或零，自动归一
  if (!isObject(input.weights) || Object.keys(input.weights).length < 1) fail("weights 需要至少一个维度的权重，例如 { fit: 35, cost: 30 }");
  const keys = Object.keys(input.weights);
  const weights = {};
  for (const k of keys) {
    const w = num(input.weights[k], `weights 的 ${k}`, { min: 0 });
    if (w === 0) notes.push(`维度「${k}」的权重是 0，这个维度不参与排名`);
    weights[k] = w;
  }
  const weightSum = keys.reduce((sum, k) => sum + weights[k], 0);
  if (weightSum <= 0) fail("weights 全是 0，没法排名");
  const norm = {};
  for (const k of keys) norm[k] = weights[k] / weightSum;
  const names = {};
  if (input.names !== undefined) {
    if (!isObject(input.names)) fail("names 需要是对象，把维度名写成给人看的名字");
    for (const [k, v] of Object.entries(input.names)) {
      if (!keys.includes(k)) notes.push(`names 里的「${k}」不是评分维度，已忽略`);
      else names[k] = text(v, `names 的 ${k}`);
    }
  }
  for (const k of keys) if (names[k] === undefined) names[k] = k;
  const costKey = text(input.costDimension, "costDimension", { optional: true }) || "cost";
  const hasCost = keys.includes(costKey);
  if (input.costDimension !== undefined && !hasCost) fail(`costDimension「${costKey}」不在 weights 里`);
  const curve = input.costCurve === undefined ? null : readCurve(input.costCurve, scaleMax, notes);
  if (curve && !hasCost) {
    notes.push(`给了 costCurve，但 weights 里没有「${costKey}」维度：成本分不会被使用`);
  }

  const rawCandidates = listOf(input.candidates, "candidates", { optional: false });
  if (rawCandidates.length === 0) fail("candidates 里一个候选都没有");
  const candidates = rawCandidates.map((raw, index) => {
    const where = `第 ${index + 1} 个候选`;
    if (!isObject(raw)) fail(`${where}需要是对象`);
    checkKeys(raw, CANDIDATE_KEYS, where, notes);
    const id = text(raw.id, `${where}的 id`);
    const label = `${where}（${id}）`;
    const name = text(raw.name, `${label}的 name`, { optional: true }) || id;
    const price = num(raw[priceField], `${label}的 ${priceField}`, { min: 0, optional: !curve });
    if (price === undefined) notes.push(`${label}没有 ${priceField}：排不进档位分析，也没法算反超价`);

    const constraints = listOf(raw.constraints, `${label}的 constraints`).map((c, i) => {
      const w = `${label}的第 ${i + 1} 条硬约束`;
      if (!isObject(c)) fail(`${w}需要是对象 { name, status, note }`);
      checkKeys(c, CONSTRAINT_KEYS, w, notes);
      const status = text(c.status, `${w}的 status`);
      if (!STATUS.includes(status)) fail(`${w}的 status 只能是 pass、fail 或 unknown`);
      return {
        name: text(c.name, `${w}的 name`),
        status,
        note: text(c.note, `${w}的 note`, { optional: true }) ?? null,
      };
    });

    if (raw.scores === undefined) fail(`${label}缺少 scores`);
    if (!isObject(raw.scores)) fail(`${label}的 scores 需要是对象`);
    checkKeys(raw.scores, keys, `${label}的 scores`, notes);
    const scores = {};
    for (const k of keys) {
      if (k === costKey && curve) continue;
      scores[k] = num(raw.scores[k], `${label}的 scores.${k}`, { min: 0, max: scaleMax });
    }
    if (curve && hasCost) {
      scores[costKey] = round(curve.points.length === 1 ? curve.points[0].score : makeCurve(curve.points, scaleMax).scoreAt(price), 6);
      if (raw.scores[costKey] !== undefined && Math.abs(raw.scores[costKey] - scores[costKey]) > 0.5) {
        notes.push(`${label}给的 cost 分 ${raw.scores[costKey]} 和价格曲线算出来的 ${round(scores[costKey], 2)} 差得多，排名用曲线算的`);
      }
    }
    const evidence = {};
    if (raw.evidence !== undefined) {
      if (!isObject(raw.evidence)) fail(`${label}的 evidence 需要是对象`);
      for (const [k, v] of Object.entries(raw.evidence)) {
        if (!keys.includes(k)) notes.push(`${label}的 evidence 里的「${k}」不是评分维度，已忽略`);
        else evidence[k] = typeof v === "string" ? v : JSON.stringify(v);
      }
    }
    return {
      id,
      name,
      price,
      constraints,
      failed: constraints.filter((c) => c.status === "fail"),
      unknown: constraints.filter((c) => c.status === "unknown"),
      scores,
      evidence,
      pros: listOf(raw.pros, `${label}的 pros`).map((s) => String(s)),
      cons: listOf(raw.cons, `${label}的 cons`).map((s) => String(s)),
      note: text(raw.note, `${label}的 note`, { optional: true }) ?? null,
    };
  });
  const seen = new Set();
  for (const c of candidates) {
    if (seen.has(c.id)) fail(`候选 id「${c.id}」重复，每个候选的 id 要唯一`);
    seen.add(c.id);
  }

  const eligible = candidates.filter((c) => c.failed.length === 0);
  const excluded = candidates.filter((c) => c.failed.length > 0);
  if (eligible.length === 0) fail("所有候选都被硬约束否决了：放宽约束，或再找候选");
  for (const c of eligible) {
    c.total = round(totalOf(c.scores, norm, keys), 6);
    if (budget !== undefined && c.price !== undefined && c.price > budget) c.overBudget = round(c.price - budget, 6);
  }
  eligible.sort((a, b) => b.total - a.total);
  eligible.forEach((c, i) => {
    c.rank = i + 1;
  });
  const winner = eligible[0];
  const runnerUp = eligible[1] ?? null;
  const margin = runnerUp ? round(winner.total - runnerUp.total, 6) : null;
  const marginLabel = margin === null ? "只有一个候选" : margin >= 1 ? "差距明显" : margin >= 0.3 ? "比较接近" : "几乎并列";
  for (const c of eligible) {
    c.winRate = null;
    c.meanRank = null;
  }
  for (const c of excluded) {
    c.total = round(totalOf(c.scores, norm, keys), 6);
    c.rank = null;
    c.winRate = null;
    c.meanRank = null;
  }

  // 档位边际：按价格从低到高，每升一档多花多少钱、多得几分
  const tiers = eligible
    .filter((c) => c.price !== undefined)
    .sort((a, b) => a.price - b.price)
    .map((c, i, arr) => {
      const prev = arr[i - 1];
      const dPrice = prev ? round(c.price - prev.price, 6) : null;
      const dScore = prev ? round(c.total - prev.total, 6) : null;
      return {
        id: c.id,
        name: c.name,
        price: c.price,
        total: c.total,
        dPrice,
        dScore,
        yuanPerPoint: prev && dScore > 0 && dPrice > 0 ? round(dPrice / dScore, 2) : null,
        downgraded: prev ? dScore < 0 : false,
      };
    });
  for (let i = 1; i < tiers.length; i++) {
    if (tiers[i].downgraded) notes.push(`「${tiers[i].name}」比「${tiers[i - 1].name}」贵 ${money(tiers[i].dPrice)} 元，总分反而低 ${Math.abs(tiers[i].dScore).toFixed(2)} 分`);
  }

  // 蒙特卡洛：权重按比例扰动，评分按正态扰动
  const sens = isObject(input.sensitivity) ? input.sensitivity : {};
  if (input.sensitivity !== undefined && !isObject(input.sensitivity)) fail("sensitivity 需要是对象 { runs, weightNoise, scoreNoise, seed }");
  checkKeys(sens, ["runs", "weightNoise", "scoreNoise", "seed"], "sensitivity", notes);
  const runs = num(sens.runs, "sensitivity 的 runs", { min: 100, max: 1000000, optional: true }) ?? RUNS_DEFAULT;
  const weightNoise = rate(sens.weightNoise, "sensitivity 的 weightNoise", { optional: true }) ?? WEIGHT_NOISE_DEFAULT;
  const scoreNoise = num(sens.scoreNoise, "sensitivity 的 scoreNoise", { min: 0, optional: true }) ?? SCORE_NOISE_DEFAULT;
  const seed = num(sens.seed, "sensitivity 的 seed", { min: 0, max: 4294967295, optional: true }) ?? 20261213;
  const rand = prng(seed);
  const gauss = () => {
    const u = Math.max(rand(), 1e-12);
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rand());
  };
  const wins = new Map(eligible.map((c) => [c.id, 0]));
  const rankSums = new Map(eligible.map((c) => [c.id, 0]));
  if (eligible.length > 1) {
    for (let r = 0; r < runs; r++) {
      const w = {};
      let sum = 0;
      for (const k of keys) {
        w[k] = Math.max(0, weights[k] * (1 + (rand() * 2 - 1) * weightNoise));
        sum += w[k];
      }
      if (sum <= 0) continue;
      const scored = eligible.map((c) => {
        let t = 0;
        for (const k of keys) t += (w[k] / sum) * Math.min(scaleMax, Math.max(0, c.scores[k] + gauss() * scoreNoise));
        return { id: c.id, t };
      });
      scored.sort((a, b) => b.t - a.t);
      wins.set(scored[0].id, wins.get(scored[0].id) + 1);
      scored.forEach((s, i) => rankSums.set(s.id, rankSums.get(s.id) + i + 1));
    }
    for (const c of eligible) {
      c.winRate = round(wins.get(c.id) / runs, 6);
      c.meanRank = round(rankSums.get(c.id) / runs, 4);
    }
  }
  const winnerRate = eligible.length > 1 ? winner.winRate : null;
  const robustness = eligible.length === 1 ? "没有对手" : winnerRate >= 0.8 ? "稳健" : winnerRate >= 0.6 ? "基本稳健" : "不稳健";

  // 单维摆动：把某一个维度的权重从 0 拉到很高，其余不动，看第一名在哪个占比区间不变
  const swings = [];
  if (eligible.length > 1) {
    for (const k of keys) {
      const others = keys.filter((x) => x !== k);
      const othersSum = others.reduce((sum, x) => sum + weights[x], 0);
      if (othersSum <= 0) {
        swings.push({ key: k, name: names[k], currentShare: norm[k], stable: true, segments: [], note: "其他维度权重全是 0，无法摆动" });
        continue;
      }
      const segments = [];
      for (let i = 0; i <= SWING_STEPS; i++) {
        const wk = (othersSum * 3 * i) / SWING_STEPS;
        const sum = wk + othersSum;
        let best = null;
        for (const c of eligible) {
          const t = (wk / sum) * c.scores[k] + (1 / sum) * others.reduce((s, x) => s + weights[x] * c.scores[x], 0);
          if (!best || t > best.t + 1e-12) best = { id: c.id, t };
        }
        const share = wk / sum;
        const last = segments[segments.length - 1];
        if (last && last.id === best.id) last.to = share;
        else segments.push({ id: best.id, from: share, to: share });
      }
      const inside = segments.filter((s) => s.id === winner.id);
      const top = (othersSum * 3) / (othersSum * 3 + othersSum);
      const stable = inside.length === 1 && inside[0].from === 0 && Math.abs(inside[0].to - top) < 1e-9;
      const lo = inside.length > 0 ? round(Math.min(...inside.map((s) => s.from)), 4) : null;
      const hi = inside.length > 0 ? round(Math.max(...inside.map((s) => s.to)), 4) : null;
      swings.push({
        key: k,
        name: names[k],
        currentShare: round(norm[k], 4),
        stable,
        winnerRange: lo === null ? null : [lo, hi],
        segments: segments.map((s) => ({ id: s.id, name: candidates.find((c) => c.id === s.id).name, from: round(s.from, 4), to: round(s.to, 4) })),
      });
    }
  }

  // 反超价：成本分按价格曲线折算时，算对手要便宜到多少、第一名能贵到多少
  let indifference = null;
  if (curve && hasCost && norm[costKey] > 0 && eligible.every((c) => c.price !== undefined)) {
    const curveFn = makeCurve(curve.points, scaleMax);
    const bestPossible = curveFn.scoreAt(0);
    const othersPart = (c) => keys.filter((k) => k !== costKey).reduce((s, k) => s + norm[k] * c.scores[k], 0);
    const neededScore = (c, target) => (target - othersPart(c)) / norm[costKey];
    const rows = [];
    for (const c of eligible) {
      if (c === winner) continue;
      const need = neededScore(c, winner.total);
      const row = { id: c.id, name: c.name, price: c.price, currentCostScore: c.scores[costKey], neededCostScore: round(need, 4) };
      if (need > bestPossible + 1e-9) {
        row.priceNeeded = null;
        row.note = "就算降到 0 元也反超不了";
      } else {
        row.priceNeeded = curveFn.priceFor(need);
        row.drop = round(c.price - row.priceNeeded, 6);
        row.dropPct = c.price > 0 ? round(row.drop / c.price, 4) : null;
        row.note = row.drop <= 0 ? "按这个价格已经该反超了，检查评分和权重" : null;
      }
      rows.push(row);
    }
    let winnerRow = null;
    if (runnerUp) {
      const need = neededScore(winner, runnerUp.total);
      if (need > bestPossible + 1e-9) winnerRow = null;
      else {
        const priceNeeded = curveFn.priceFor(need);
        winnerRow = { id: winner.id, name: winner.name, price: winner.price, priceNeeded, rise: round(priceNeeded - winner.price, 6), runnerUp: runnerUp.name };
      }
    }
    indifference = { costKey, curve: curve.points, rows, winner: winnerRow };
  }

  return {
    scaleMax,
    budget: budget ?? null,
    priceField,
    weights,
    normalizedWeights: norm,
    names,
    costKey,
    costCurve: curve ? curve.points : null,
    winner: { id: winner.id, name: winner.name, total: winner.total, winRate: winnerRate },
    runnerUp: runnerUp ? { id: runnerUp.id, name: runnerUp.name, total: runnerUp.total } : null,
    margin,
    marginLabel,
    robustness,
    ranked: eligible.map((c) => c.id),
    excluded: excluded.map((c) => ({ id: c.id, name: c.name, reasons: c.failed.map((f) => f.name + (f.note ? `：${f.note}` : "")) })),
    pending: eligible.filter((c) => c.unknown.length > 0).map((c) => ({ id: c.id, name: c.name, items: c.unknown.map((u) => u.name) })),
    candidates,
    tiers,
    sensitivity: { runs, weightNoise, scoreNoise, seed, effectiveRuns: eligible.length > 1 ? runs : 0 },
    swings,
    indifference,
    notes,
  };
}

function render(result) {
  const out = [];
  const names = result.names;
  const keys = Object.keys(result.weights);
  out.push(`决策矩阵：${result.candidates.length} 个候选，${keys.length} 个维度`);
  out.push(`权重：${keys.map((k) => `${names[k]} ${pct(result.normalizedWeights[k], 0)}`).join("，")}`);
  out.push("");
  if (result.excluded.length > 0) {
    out.push("被硬约束否决（不参与排名）");
    for (const e of result.excluded) out.push(`- ${e.name}：${e.reasons.join("；")}`);
    out.push("");
  }
  if (result.pending.length > 0) {
    out.push("有硬约束还没确认（先参与排名，结论前必须核实）");
    for (const p of result.pending) out.push(`- ${p.name}：${p.items.join("、")}`);
    out.push("");
  }
  out.push("排名");
  for (const id of result.ranked) {
    const c = result.candidates.find((x) => x.id === id);
    const parts = keys.map((k) => `${names[k]} ${round(c.scores[k], 2)}`);
    out.push(`${c.rank}. ${c.name}：总分 ${round(c.total, 2)}${c.price !== undefined ? `，${result.priceField === "netCost" ? "净支出" : "价格"} ${money(c.price)}` : ""}${c.winRate !== null ? `，胜率 ${pct(c.winRate)}` : ""}${c.overBudget !== undefined ? `，超预算 ${money(c.overBudget)}` : ""}`);
    out.push(`   ${parts.join("，")}`);
  }
  out.push("");
  out.push(
    result.margin === null
      ? "只有一个通过硬约束的候选"
      : `第一名和第二名差 ${round(result.margin, 2)} 分（${result.marginLabel}）；扰动模拟下第一名胜率 ${pct(result.winner.winRate)}，结论${result.robustness}`,
  );
  out.push("");
  if (result.tiers.length > 1) {
    out.push("档位边际（按价格从低到高）");
    result.tiers.forEach((t, i) => {
      if (i === 0) {
        out.push(`- ${t.name}：${money(t.price)}，总分 ${round(t.total, 2)}（基准档）`);
        return;
      }
      const rate = t.yuanPerPoint !== null ? `每多 1 分花 ${money(t.yuanPerPoint)} 元` : t.dScore === 0 ? "多花钱，分数没变" : "多花钱，分数反而降";
      out.push(`- ${t.name}：比上一档多 ${money(t.dPrice)} 元，总分${t.dScore >= 0 ? "多" : "少"} ${Math.abs(t.dScore).toFixed(2)} 分，${rate}`);
    });
    out.push("");
  }
  if (result.swings.length > 0) {
    out.push("单个权重拉到多大才会翻盘（其余权重不变）");
    for (const s of result.swings) {
      if (s.stable) {
        out.push(`- ${s.name}：占比从 0 到 75% 都是 ${result.winner.name}，对这个维度不敏感`);
        continue;
      }
      if (!s.winnerRange) {
        out.push(`- ${s.name}：怎么调都轮不到 ${result.winner.name}`);
        continue;
      }
      const [a, b] = s.winnerRange;
      const flips = s.segments
        .filter((x) => x.id !== result.winner.id)
        .map((x) => `${x.name}在 ${pct(x.from, 0)}${x.to >= 0.749 ? " 以上" : ` 到 ${pct(x.to, 0)}`}领先`);
      out.push(`- ${s.name}：当前占 ${pct(s.currentShare, 0)}；${result.winner.name}只在 ${pct(a, 0)} 到 ${pct(b, 0)} 之间领先；${flips.join("，")}`);
    }
    out.push("");
  }
  if (result.indifference) {
    out.push("反超价（成本分按价格曲线折算，其余分数不变）");
    for (const row of result.indifference.rows) {
      if (row.priceNeeded === null) out.push(`- ${row.name}：${row.note}`);
      else if (row.note) out.push(`- ${row.name}：${row.note}`);
      else out.push(`- ${row.name}：净支出要降到 ${money(row.priceNeeded)} 元以下才能反超 ${result.winner.name}，即比现在再低 ${money(row.drop)} 元（${pct(row.dropPct)}）`);
    }
    if (result.indifference.winner) {
      const w = result.indifference.winner;
      out.push(`- ${w.name}：净支出涨到 ${money(w.priceNeeded)} 元以内仍是第一，即还能比现在贵 ${money(w.rise)} 元`);
    }
    out.push("");
  }
  out.push("Markdown 表（可直接贴进报告）");
  out.push("");
  const header = ["排名", "候选", "净支出", ...keys.map((k) => names[k]), "总分", "胜率", "状态"];
  out.push("| " + header.join(" | ") + " |");
  out.push("|" + header.map(() => "---").join("|") + "|");
  for (const c of [...result.candidates].sort((a, b) => (a.rank ?? 99) - (b.rank ?? 99))) {
    const status = c.rank === null ? "硬约束否决" : c.unknown.length > 0 ? "待确认硬约束" : c.id === result.winner.id ? "推荐" : "备选";
    const row = [c.rank === null ? "-" : String(c.rank), c.name, c.price === undefined ? "-" : money(c.price), ...keys.map((k) => String(round(c.scores[k], 2))), round(c.total, 2), c.winRate === null ? "-" : pct(c.winRate), status];
    out.push("| " + row.join(" | ") + " |");
  }
  return out.join("\n");
}

async function main() {
  const { pos, flags } = parseArgs(process.argv.slice(2));
  if (flags.help === true) {
    console.log(HELP);
    return;
  }
  if (pos.length !== 1 || typeof flags.out === "boolean") {
    console.error(HELP);
    process.exitCode = 1;
    return;
  }
  const input = parseJson(await readInput(pos[0]), "决策数据");
  const result = analyze(input);
  if (flags.json === true) {
    console.log(JSON.stringify(result, null, 2));
    finish(result.notes, (line) => console.error(line));
  } else {
    console.log(render(result));
    finish(result.notes);
  }
  if (typeof flags.out === "string") {
    await writeText(flags.out, JSON.stringify(result, null, 2) + "\n");
    console.error(`已写入 ${flags.out}`);
  }
}

runMain(main);
