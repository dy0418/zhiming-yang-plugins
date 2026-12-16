#!/usr/bin/env node
// 岗位比选：给几个候选职位按关心的维度打分、加权排名，并检验结论经不经得起扰动。
// 零依赖，需要 Node.js 18 及以上。
//
//   node score-positions.mjs criteria
//   node score-positions.mjs rank --input <candidates.json> [--out <result.json>]
//
// 输入文件格式见 references/decision-model.md。odds/level/location/security 四个维度
// 能从 filter-positions.mjs 输出的 shortlist JSON 自动补分（alternatives 里给 shortlist
// 的 position 对象即可），其余维度没打分的按中间分计并提示。

import { die, mdTable, parseArgs, readJson, r1, writeJson } from "./lib/cli.mjs";
import { createNormal } from "./lib/stats.mjs";

const USAGE = `node score-positions.mjs criteria
node score-positions.mjs rank --input <candidates.json> [--out <result.json>]`;

const args = parseArgs(process.argv.slice(2));
const cmd = args._[0];
if (!cmd || args.help) die(USAGE, cmd ? 0 : 1);

/** 可选数字：给 undefined/非数字返回 null，不报错（默认值由调用方决定）。 */
const optNum = (v) => (Number.isFinite(Number(v)) ? Number(v) : null);

const LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";

const DEFAULT_CRITERIA = [
  { key: "odds", name: "竞争与概率", weight: 25, hint: "报名人数、进面概率、你的自评百分位；可以从短名单的竞争比自动补分" },
  { key: "level", name: "层级与平台", weight: 20, hint: "中央部委 5 / 省直 4 / 市直 3 / 县区 2 / 乡镇街道 1；按机构层级自动补分" },
  { key: "location", name: "地域与生活", weight: 20, hint: "离家远近、城市层级、通勤与生活成本、落户难度；与档案里的家/偏好城市对照自动补分" },
  { key: "fit", name: "岗位内容匹配", weight: 15, hint: "工作内容和专业、兴趣、性格的契合；职位表看不到真实日常，参考 unit-research.md 深读后打分" },
  { key: "growth", name: "发展与通道", weight: 10, hint: "遴选/晋升空间、系统规模、技能可迁移性；横向比较同系统不同层级" },
  { key: "security", name: "约束与风险", weight: 10, hint: "最低服务年限、体能体检风险、出差夜班等备注门槛；分越高约束越少，按备注自动补分" },
];

if (cmd === "criteria") {
  console.log("默认的六个维度（权重合计 100；可在输入的 criteria 里改权重、改名或增删）：");
  console.log(mdTable(["key", "维度", "默认权重", "打什么分"], DEFAULT_CRITERIA.map((c) => [c.key, c.name, c.weight, c.hint])));
  process.exit(0);
}

if (cmd !== "rank") die(USAGE);
if (!args.input) die("需要 --input <candidates.json>");
const spec = readJson(String(args.input));

const scale = optNum(spec.scale) && spec.scale >= 2 && spec.scale <= 10 ? Math.round(Number(spec.scale)) : 5;
const value = (score) => (score - 1) / (scale - 1);
const criteria = (Array.isArray(spec.criteria) && spec.criteria.length ? spec.criteria : DEFAULT_CRITERIA).map((item, index) => {
  const source = typeof item === "string" ? { key: item } : item;
  const fallback = DEFAULT_CRITERIA.find((c) => c.key === source.key) || {};
  return {
    key: String(source.key ?? fallback.key ?? `c${index + 1}`),
    name: String(source.name ?? fallback.name ?? `维度 ${index + 1}`),
    weight: Math.max(0, optNum(source.weight ?? fallback.weight ?? 1) || 0),
    hint: String(source.hint ?? fallback.hint ?? ""),
  };
});
if (new Set(criteria.map((c) => c.key)).size !== criteria.length) die("criteria 里的 key 有重复");
const totalWeight = criteria.reduce((sum, c) => sum + c.weight, 0);
if (!(totalWeight > 0)) die("criteria 的权重全为 0，至少要有一项大于 0");
const keys = new Set(criteria.map((c) => c.key));

// ---------- 自动补分 ----------

function competitionToScore(k, scale) {
  // 锚点：3:1 → 满分；10:1 → 满分；25:1 → 4/5；50:1 → 3/5；100:1 → 2/5；200:1 → 1/5
  const anchors = [[3, 1], [10, 1], [25, 0.8], [50, 0.6], [100, 0.4], [200, 0.2], [10000, 0.05]];
  const frac = (x) => {
    for (let i = 0; i < anchors.length - 1; i++) {
      const [x1, v1] = anchors[i];
      const [x2, v2] = anchors[i + 1];
      if (x >= x1 && x <= x2) return v1 + ((v2 - v1) * (x - x1)) / (x2 - x1);
    }
    return 0.05;
  };
  return Math.max(1, Math.min(scale, Math.round(1 + (scale - 1) * frac(k))));
}

function levelToScore(text, scale) {
  const t = String(text ?? "");
  if (/中央|部委|部级/.test(t)) return scale;
  if (/省/.test(t) && !/省以下|省以下直属/.test(t)) return Math.max(1, Math.round(scale * 0.8));
  if (/市|地级|自治州/.test(t)) return Math.max(1, Math.round(scale * 0.6));
  if (/乡镇|街道|村/.test(t)) return 1;
  if (/县|区|旗/.test(t)) return Math.max(1, Math.round(scale * 0.4));
  return null;
}

function locationToScore(pos, profile, scale) {
  const loc = String(pos?.location ?? "");
  if (!loc) return null;
  const home = String(profile?.homeCity ?? "");
  const prefs = Array.isArray(profile?.preferredProvinces) ? profile.preferredProvinces.map(String) : [];
  if (home && loc.includes(home)) return scale;
  if (prefs.some((p) => loc.includes(p))) return Math.max(1, Math.round(scale * 0.8));
  if (/艰苦边远/.test(String(pos?.note ?? "") + loc)) return 1;
  return Math.max(1, Math.round(scale * 0.4));
}

function securityToScore(pos, scale) {
  const note = String(pos?.note ?? "") + String(pos?.hidden ?? "") ;
  if (/最低服务年限\s*5\s*年|最低服务5年|服务满5年/.test(note)) return 1;
  if (/最低服务年限|服务满\d+年/.test(note)) return Math.max(1, Math.round(scale * 0.4));
  if (/体能测评|心理测评|夜班|野外/.test(note)) return Math.max(1, Math.round(scale * 0.6));
  if (/经常出差|驻外/.test(note)) return Math.max(1, Math.round(scale * 0.5));
  return Math.max(1, Math.round(scale * 0.8));
}

const profile = spec.profile && typeof spec.profile === "object" ? spec.profile : null;

const rawList = Array.isArray(spec.alternatives) ? spec.alternatives : Array.isArray(spec.options) ? spec.options : [];
if (rawList.length < 2) die(`至少要有两个候选才能比选（现在 ${rawList.length} 个）`);
const alternatives = rawList.map((raw, index) => {
  const source = raw && typeof raw === "object" ? raw : { name: String(raw) };
  const id = String(source.id ?? source.code ?? LETTERS[index] ?? `A${index + 1}`).trim();
  const name = String(source.name ?? source.post ?? "").trim();
  if (!name) die(`第 ${index + 1} 个候选没有名称`);
  const rawScores = source.scores && typeof source.scores === "object" ? { ...source.scores } : {};
  const estimated = [];
  const autofilled = [];
  criteria.forEach((criterion) => {
    if (rawScores[criterion.key] === undefined || rawScores[criterion.key] === null || rawScores[criterion.key] === "") {
      let auto = null;
      let how = "";
      if (criterion.key === "odds" && Number.isFinite(Number(source.competition)) && Number(source.competition) > 0) {
        auto = competitionToScore(Number(source.competition), scale);
        how = `按竞争比 ${source.competition}:1`;
      } else if (criterion.key === "level") {
        auto = levelToScore(source.level, scale);
        how = auto ? `按机构层级「${source.level}」` : "";
      } else if (criterion.key === "location" && profile) {
        auto = locationToScore(source, profile, scale);
        how = auto ? "按档案里的家乡与偏好省份" : "";
      } else if (criterion.key === "security") {
        auto = securityToScore(source, scale);
        how = "按备注里的约束条件";
      }
      if (auto !== null && auto !== undefined) {
        rawScores[criterion.key] = auto;
        autofilled.push(`${criterion.name}=${auto}（${how}）`);
      } else {
        rawScores[criterion.key] = (scale + 1) / 2;
        estimated.push(criterion.key);
      }
    } else if (Number(rawScores[criterion.key]) < 1 || Number(rawScores[criterion.key]) > scale) {
      console.error(`警告：${id} ${name} 的「${criterion.name}」给了 ${rawScores[criterion.key]} 分，超出 1–${scale}，已截到边界`);
      rawScores[criterion.key] = Math.min(scale, Math.max(1, Number(rawScores[criterion.key])));
    }
  });
  const scores = criteria.map((c) => Number(rawScores[c.key]));
  for (const key of Object.keys(rawScores)) if (!keys.has(key)) console.error(`警告：${id} ${name} 打分里的「${key}」不在维度列表里，已忽略`);
  const veto = (Array.isArray(source.veto) ? source.veto : typeof source.veto === "string" ? [source.veto] : []).map((item) => String(item).trim()).filter(Boolean);
  return { id, name, scores, estimated, autofilled, veto, note: source.note === undefined ? "" : String(source.note), index };
});

const totalOf = (item) => (100 * criteria.reduce((sum, _c, k) => sum + criteria[k].weight * value(item.scores[k]), 0)) / totalWeight;
for (const item of alternatives) {
  item.total = totalOf(item);
  if (item.estimated.length) console.error(`提示：${item.id} ${item.name} 有 ${item.estimated.length} 个维度没打分也没法自动补，按中间分 ${(scale + 1) / 2} 计：${item.estimated.join("、")}`);
  for (const filled of item.autofilled) console.error(`提示：${item.id} ${item.name} 自动补分——${filled}`);
  if (item.veto.length) console.error(`提示：${item.id} ${item.name} 有硬性排除项（${item.veto.join("；")}），不参与排名`);
}
const eligible = alternatives.filter((item) => !item.veto.length);
if (!eligible.length) die("所有候选都有硬性排除项，没有可比的");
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

const noiseWeight = optNum(spec.weightNoise) ?? 0.3;
const noiseScore = optNum(spec.scoreNoise) ?? 0.5;
const runs = Math.max(1000, Math.round(optNum(spec.runs) ?? 10000));
const seed = optNum(spec.seed) ?? 20271214;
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
      scoreGain: Number(((gap * (scale - 1)) / criterion.weight).toFixed(1)),
    };
  });
  const minGain = Math.min(...byCriterion.filter((item) => item.scoreGain > 0).map((item) => item.scoreGain));
  const robust = top.top1Share;
  flip = {
    top: top.id,
    runnerUp: runner.id,
    gap: Number(gap.toFixed(1)),
    robustness: Number(robust.toFixed(3)),
    verdict: robust >= 0.8 ? "稳健" : robust >= 0.5 ? "基本成立" : "不分伯仲",
    noise: { weightNoise: noiseWeight, scoreNoise: noiseScore, runs },
    minScoreGain: Number.isFinite(minGain) ? minGain : null,
    byCriterion,
  };
}

// ---------- 打印 ----------

console.log(`岗位比选　${spec.title || ""}　${criteria.length} 个维度，${alternatives.length} 个候选（可参与排名 ${eligible.length} 个）`);
console.log(mdTable(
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
));
console.log("");
console.log(mdTable(
  ["编号", "候选", ...criteria.map((c) => `${c.name} ${c.weight}`)],
  alternatives.map((item) => [item.id, item.name || "（未命名）", ...item.scores.map((score, k) => (item.estimated.includes(criteria[k].key) ? `${score}*` : score))]),
));
console.log(`第二张表里，每个维度名后面的数字是它的权重（相对值，合计 ${totalWeight}）。带 * 的维度没打分，按中间分 ${(scale + 1) / 2} 计。`);
if (flip) {
  console.log(`领先的是 ${flip.top}，领先 ${flip.gap} 分。扰动检验（权重 ±${Math.round(noiseWeight * 100)}%、每项打分 ±${noiseScore} 分，${runs} 次）：${flip.top} 仍居第一的占比 ${(flip.robustness * 100).toFixed(0)}%，结论「${flip.verdict}」。`);
  const levers = flip.byCriterion.filter((item) => item.reachable).sort((a, b) => Math.abs(a.needed - a.current) - Math.abs(b.needed - b.current));
  for (const lever of levers.slice(0, 3)) {
    console.log(`  把「${lever.name}」的权重从 ${lever.current} ${lever.topBetter ? "降到" : "提到"} ${lever.needed}，两者打平。`);
  }
  if (!levers.length) console.log("  单独调整任何一个维度的权重都改变不了排名。");
  if (flip.minScoreGain !== null) console.log(`  ${flip.runnerUp} 在它最占优的维度上再多拿 ${flip.minScoreGain} 分即可追平（打分扰动为 ±${noiseScore} 分）。`);
}
console.log("比选结论供参考：权重和打分是你的价值判断的编码，不是客观事实；决定留在你手里（报考规则第八条纪律）。");

const outputPath = args.out || args.output;
if (outputPath) {
  writeJson(String(outputPath), {
    title: spec.title || "",
    scale,
    criteria: criteria.map((c) => ({ ...c, share: Number((c.weight / totalWeight).toFixed(4)) })),
    alternatives: alternatives.map((item) => ({ id: item.id, name: item.name, rank: item.rank, total: Number(item.total.toFixed(1)), top1Share: Number(item.top1Share.toFixed(4)), meanTotal: item.meanTotal, strengths: item.strengths ?? [], weaknesses: item.weaknesses ?? [], veto: item.veto, estimated: item.estimated, autofilled: item.autofilled, scores: Object.fromEntries(criteria.map((c, k) => [c.key, item.scores[k]])), note: item.note })),
    flip,
  });
  console.log(`已写入：${outputPath}`);
}
