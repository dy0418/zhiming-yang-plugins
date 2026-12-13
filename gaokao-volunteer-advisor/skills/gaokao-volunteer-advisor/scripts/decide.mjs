#!/usr/bin/env node
/**
 * 方案比选：给几个候选（院校专业、专业方向或城市）按考生家庭关心的维度打分，加权排名，并检验结论经不经得起权重和打分的扰动。
 * 输入格式与打分口径见 ../references/decision-model.md。
 *
 * 用法：node decide.mjs <input.json> [-o <output.json>] [--show-criteria]
 */
import { resolve } from "node:path";
import { fail, flushWarnings, listWarnings, num, parseArgs, printTable, readJsonFile, siblingOutput, warn, writeJson } from "./lib/cli.mjs";
import { createNormal } from "./lib/stats.mjs";

const USAGE = "node decide.mjs <input.json> [-o <output.json>] [--show-criteria]";
const args = parseArgs(process.argv.slice(2), { booleans: ["help", "showCriteria"], aliases: { o: "output" } });

const DEFAULT_CRITERIA = [
  { key: "platform", name: "院校平台", weight: 20, hint: "办学层次与社会声誉：985 / 强势 211 / 普通 211 / 省属重点 / 普通本科" },
  { key: "discipline", name: "学科实力", weight: 15, hint: "这个专业所在学科的评估结果、博士点、师资与科研平台" },
  { key: "program", name: "专业内涵", weight: 10, hint: "培养方案、课程设置、方向侧重、实验与实习条件是不是想学的东西" },
  { key: "career", name: "就业出口", weight: 20, hint: "毕业生去向落实率、就业行业与岗位、薪酬水平、行业前景" },
  { key: "further", name: "深造机会", weight: 15, hint: "保研率、考研上岸情况、出国深造去向；本研贯通、基地班等培养通道" },
  { key: "location", name: "城市与地域", weight: 10, hint: "城市层级、产业与实习机会、离家远近、气候与生活适应" },
  { key: "cost", name: "就读成本", weight: 5, hint: "学费、住宿与生活费用对家庭的压力；负担越轻分越高" },
  { key: "fit", name: "个人适配", weight: 5, hint: "与考生兴趣、学科能力、身体条件、性格及家庭意见的契合度" },
];
const LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";

if (args.showCriteria) {
  console.log("默认的八个维度（权重合计 100；可在输入的 criteria 里改权重、改名或增删）：");
  printTable(["key", "维度", "默认权重", "打什么分"], DEFAULT_CRITERIA.map((c) => [c.key, c.name, c.weight, c.hint]), { left: [0, 1, 3] });
  process.exit(0);
}

const input = args._[0];
if (!input || args.help) fail(["需要一份输入文件"], USAGE);
const inputPath = resolve(input);
const spec = readJsonFile(inputPath);

// ---------- 维度 ----------
const scale = Number.isInteger(num(spec.scale)) && num(spec.scale) >= 2 && num(spec.scale) <= 10 ? num(spec.scale) : 5;
const value = (score) => (score - 1) / (scale - 1);
const criteria = (Array.isArray(spec.criteria) && spec.criteria.length ? spec.criteria : DEFAULT_CRITERIA).map((item, index) => {
  const source = typeof item === "string" ? { key: item } : item;
  const fallback = DEFAULT_CRITERIA.find((c) => c.key === source.key) || {};
  return {
    key: String(source.key ?? fallback.key ?? `c${index + 1}`),
    name: String(source.name ?? fallback.name ?? `维度 ${index + 1}`),
    weight: Math.max(0, num(source.weight ?? fallback.weight ?? 1) || 0),
    hint: String(source.hint ?? fallback.hint ?? ""),
  };
});
if (new Set(criteria.map((c) => c.key)).size !== criteria.length) fail(["criteria 里的 key 有重复"]);
const totalWeight = criteria.reduce((sum, c) => sum + c.weight, 0);
if (!(totalWeight > 0)) fail(["criteria 的权重全为 0，至少要有一项大于 0"]);
const keys = new Set(criteria.map((c) => c.key));

// ---------- 候选 ----------
const rawList = Array.isArray(spec.alternatives) ? spec.alternatives : Array.isArray(spec.options) ? spec.options : [];
if (rawList.length < 2) fail([`至少要有两个候选才能比选（现在 ${rawList.length} 个）`], USAGE);
const alternatives = rawList.map((raw, index) => {
  const source = raw && typeof raw === "object" ? raw : { name: String(raw) };
  const id = String(source.id ?? LETTERS[index] ?? `A${index + 1}`).trim();
  const name = String(source.name ?? source.school ?? "").trim();
  if (!name) warn(`第 ${index + 1} 个候选没有名称`);
  const rawScores = source.scores && typeof source.scores === "object" ? source.scores : {};
  const scores = [];
  const estimated = [];
  criteria.forEach((criterion, k) => {
    let given = num(rawScores[criterion.key] ?? source[criterion.key]);
    if (!Number.isFinite(given)) {
      given = (scale + 1) / 2;
      estimated.push(criterion.key);
    } else if (given < 1 || given > scale) {
      warn(`${id} ${name}：「${criterion.name}」给了 ${given} 分，超出 1–${scale}，已截到边界`);
      given = Math.min(scale, Math.max(1, given));
    }
    scores[k] = given;
  });
  for (const key of Object.keys(rawScores)) if (!keys.has(key)) warn(`${id} ${name}：打分里的「${key}」不在维度列表里，已忽略`);
  const veto = (Array.isArray(source.veto) ? source.veto : typeof source.veto === "string" ? [source.veto] : []).map((item) => String(item).trim()).filter(Boolean);
  return { id, name, scores, estimated, veto, note: source.note === undefined ? "" : String(source.note), index };
});

const totalOf = (item) => (100 * criteria.reduce((sum, _c, k) => sum + criteria[k].weight * value(item.scores[k]), 0)) / totalWeight;
for (const item of alternatives) {
  item.total = totalOf(item);
  if (item.estimated.length) warn(`${item.id} ${item.name} 有 ${item.estimated.length} 个维度没打分，按中间分 ${(scale + 1) / 2} 计：${item.estimated.join("、")}`);
  if (item.veto.length) warn(`${item.id} ${item.name} 有硬性排除项（${item.veto.join("；")}），不参与排名`);
}
const eligible = alternatives.filter((item) => !item.veto.length);
if (!eligible.length) fail(["所有候选都有硬性排除项，没有可比的"]);
const ranked = [...eligible].sort((a, b) => b.total - a.total || a.index - b.index);
ranked.forEach((item, i) => {
  item.rank = i + 1;
});
alternatives.filter((item) => item.veto.length).forEach((item) => {
  item.rank = null;
});

// 领先与落后的维度：与其它可选候选比，相差满 1 分才算
for (const item of eligible) {
  const others = eligible.filter((other) => other !== item);
  const lead = [];
  const lag = [];
  criteria.forEach((criterion, k) => {
    if (!others.length) return;
    const rest = others.map((other) => other.scores[k]);
    if (item.scores[k] - Math.max(...rest) >= 1 - 1e-9) lead.push(criterion.name);
    else if (Math.min(...rest) - item.scores[k] >= 1 - 1e-9) lag.push(criterion.name);
  });
  item.strengths = lead;
  item.weaknesses = lag;
}

// ---------- 扰动检验 ----------
const noiseWeight = Number.isFinite(num(spec.weightNoise)) ? num(spec.weightNoise) : 0.3;
const noiseScore = Number.isFinite(num(spec.scoreNoise)) ? num(spec.scoreNoise) : 0.5;
const runs = Number.isFinite(num(spec.runs)) ? Math.max(1000, Math.round(num(spec.runs))) : 10000;
const seed = Number.isFinite(num(spec.seed)) ? Number(spec.seed) : 20260625;
const clamp = (x) => Math.min(scale, Math.max(1, x));
const wins = alternatives.map(() => 0);
const sums = alternatives.map(() => 0);
const noisy = noiseWeight > 0 || noiseScore > 0;
if (noisy) {
  const normal = createNormal(seed);
  const criteriaCount = criteria.length;
  for (let run = 0; run < runs; run += 1) {
    const weights = criteria.map((c) => c.weight * Math.exp(noiseWeight * normal()));
    const weightSum = weights.reduce((a, b) => a + b, 0);
    let best = null;
    let bestTotal = -Infinity;
    for (const item of eligible) {
      let sum = 0;
      for (let k = 0; k < criteriaCount; k += 1) sum += weights[k] * value(clamp(item.scores[k] + noiseScore * normal()));
      const total = (100 * sum) / weightSum;
      sums[item.index] += total;
      if (total > bestTotal) {
        bestTotal = total;
        best = item;
      }
    }
    wins[best.index] += 1;
  }
}
for (const item of alternatives) {
  item.top1Share = item.veto.length ? 0 : noisy ? wins[item.index] / runs : item.rank === 1 ? 1 : 0;
  item.meanTotal = noisy ? Number((sums[item.index] / runs).toFixed(1)) : Number(item.total.toFixed(1));
}

// ---------- 反超条件 ----------
const top = ranked[0];
const runner = ranked[1] || null;
let flip = null;
if (runner) {
  const gap = top.total - runner.total;
  const byCriterion = criteria.map((criterion, k) => {
    const diff = value(top.scores[k]) - value(runner.scores[k]);
    const rest = criteria.reduce((sum, _c, j) => (j === k ? sum : sum + criteria[j].weight * (value(top.scores[j]) - value(runner.scores[j]))), 0);
    const needed = Math.abs(diff) < 1e-12 ? null : -rest / diff;
    return {
      key: criterion.key,
      name: criterion.name,
      current: criterion.weight,
      topBetter: diff > 0,
      needed: needed === null ? null : Number(needed.toFixed(1)),
      reachable: needed !== null && needed >= 0,
      // 落后者在这一维再多拿多少分可以追平；超过量表上限的不计入
      gain: Number(((gap * (scale - 1) * totalWeight) / (100 * criterion.weight)).toFixed(1)),
      withinScale: runner.scores[k] + (gap * (scale - 1) * totalWeight) / (100 * criterion.weight) <= scale,
    };
  });
  const withinScale = byCriterion.filter((item) => item.withinScale).map((item) => item.gain);
  const robust = top.top1Share;
  flip = {
    top: top.id,
    runnerUp: runner.id,
    gap: Number(gap.toFixed(1)),
    robustness: Number(robust.toFixed(3)),
    verdict: robust >= 0.8 ? "稳健" : robust >= 0.6 ? "基本成立" : "不分伯仲",
    noise: { weightNoise: noiseWeight, scoreNoise: noiseScore, runs },
    minScoreGain: withinScale.length ? Math.min(...withinScale) : null,
    byCriterion,
  };
}

// ---------- 打印 ----------
console.log(`方案比选　${spec.title || ""}　${criteria.length} 个维度，${alternatives.length} 个候选（可参与排名 ${eligible.length} 个）`);
printTable(
  ["排名", "编号", "候选", "总分", "排名第一的占比", "领先维度", "落后维度"],
  alternatives.map((item) => [
    item.veto.length ? "排除" : item.rank,
    item.id,
    item.name || "（未命名）",
    item.total.toFixed(1),
    item.veto.length ? "—" : noisy ? `${(item.top1Share * 100).toFixed(0)}%` : "未做扰动",
    item.veto.length ? item.veto.join("；") : item.strengths.join("、") || "—",
    item.veto.length ? "—" : item.weaknesses.join("、") || "—",
  ]),
  { left: [1, 2, 5, 6] }
);
printTable(
  ["编号", "候选", ...criteria.map((c) => `${c.name} ${c.weight}`)],
  alternatives.map((item) => [item.id, item.name || "（未命名）", ...item.scores.map((score, k) => (item.estimated.includes(criteria[k].key) ? `${score}*` : score))]),
  { left: [0, 1] }
);
console.log(`第二张表里，每个维度名后面的数字是它的权重（相对值，合计 ${totalWeight}）。带 * 的维度没有打分，按中间分 ${(scale + 1) / 2} 计。`);
if (flip) {
  console.log(`领先的是 ${flip.top}，领先 ${flip.gap} 分。扰动检验（权重 ±${Math.round(noiseWeight * 100)}%、每项打分 ±${noiseScore} 分，${runs} 次）：${flip.top} 仍居第一的占比 ${(flip.robustness * 100).toFixed(0)}%，结论「${flip.verdict}」。`);
  const levers = flip.byCriterion.filter((item) => item.reachable).sort((a, b) => Math.abs(a.needed - a.current) - Math.abs(b.needed - b.current));
  for (const lever of levers.slice(0, 3)) {
    console.log(`  把「${lever.name}」的权重从 ${lever.current} ${lever.topBetter ? "降到" : "提到"} ${lever.needed}，两者打平。`);
  }
  if (!levers.length) console.log("  单独调整任何一个维度的权重都改变不了排名。");
  if (flip.minScoreGain !== null) console.log(`  ${flip.runnerUp} 在它最占优的维度上再多拿 ${flip.minScoreGain} 分即可追平（打分扰动为 ±${noiseScore} 分）。`);
  else console.log(`  ${flip.runnerUp} 靠任何单一维度的打分都追不平：差距来自多个维度，不是打分误差。`);
}
flushWarnings();

const outputPath = args.output ? resolve(args.output) : siblingOutput(inputPath, ".decide.json");
writeJson(outputPath, {
    title: spec.title || "",
    scale,
    criteria: criteria.map((c) => ({ ...c, share: Number((c.weight / totalWeight).toFixed(4)) })),
    alternatives: alternatives.map((item) => ({ id: item.id, name: item.name, rank: item.rank, total: Number(item.total.toFixed(1)), top1Share: Number(item.top1Share.toFixed(4)), meanTotal: item.meanTotal, strengths: item.strengths ?? [], weaknesses: item.weaknesses ?? [], veto: item.veto, estimated: item.estimated, scores: Object.fromEntries(criteria.map((c, k) => [c.key, item.scores[k]])), note: item.note })),
    flip,
    warnings: listWarnings(),
  });
console.log(`已写入：${outputPath}`);
