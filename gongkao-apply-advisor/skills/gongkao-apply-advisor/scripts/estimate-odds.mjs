#!/usr/bin/env node
// 竞争与概率估算：进面概率、过线概率、面试追分表。零依赖，需要 Node.js 18 及以上。
//
//   node estimate-odds.mjs odds --hires 2 --applicants 200 [--ratio 3 | --slots 6]
//                              --percentile 90 [--uncertainty 8] [--runs 20000] [--seed 2027] [--json]
//   node estimate-odds.mjs chase --gap 2.5 [--weights "50,50"] [--json]
//   node estimate-odds.mjs line --estimate 68 --sigma 3 --line 62.4
//                              [--weights "40,30,30" --scores "行测:70,申论:65,专业:72"] [--json]
//
// 全部是模型估算：输入是报名/过审人数、面试比例和你的自评百分位，输出不是官方数据。
// 模型：你的名次以上人数近似二项分布（人数多时用正态近似），百分位自评带不确定性时用
// 蒙特卡洛（可复现的随机数）对结果取平均。假设与边界写在 references/competition-analysis.md。

import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { die, mdTable, num, parseArgs, pct, r1, r2 } from "./lib/cli.mjs";
import { createNormal, normCdf } from "./lib/stats.mjs";

const USAGE = `node estimate-odds.mjs odds --hires 2 --applicants 200 [--ratio 3 | --slots 6] --percentile 90 [--uncertainty 8] [--json]
node estimate-odds.mjs chase --gap 2.5 [--weights "50,50"] [--json]
node estimate-odds.mjs line --estimate 68 --sigma 3 --line 62.4 [--weights "40,30,30" --scores "行测:70,申论:65,专业:72"] [--json]`;

// 只有直接运行本文件时才走命令行流程；被测试 import 时只提供模型函数。
const isMain = (() => {
  try {
    return process.argv[1] ? resolve(process.argv[1]) === fileURLToPath(import.meta.url) : false;
  } catch {
    return false;
  }
})();
void isMain;

const CAVEAT = "口径：模型估算，不是官方数据；输入的报名人数来自报名期间的官方统计或你的估计，百分位是自评，两者都可能有偏差。";

// ---------- 进面概率模型 ----------

/**
 * 以下列口径近似：总人数 applicants 里比你强的人的比例 q = (100 - percentile) / 100。
 * 名次以上的人数 A ~ Binomial(applicants - 1, q)；进面条件 A <= slots - 1（正态近似 + 0.5 连续性修正）。
 * 百分位不确定（不确定度 uncertainty 个百分点）时，对抽样平均。
 * 无不确定度时不抽样；runs/seed 只在有不确定度时使用。
 */
export function interviewProbability(slots, applicants, percentile, uncertainty = 0, runs = 20000, seed = 2027) {
  const point = (p) => {
    const q = (100 - p) / 100;
    const n = Math.max(1, applicants - 1);
    const mean = n * q;
    const sd = Math.sqrt(n * q * (1 - q));
    if (sd === 0) return q <= slots / applicants ? 1 : 0;
    return normCdf((slots - 0.5 - mean) / sd);
  };
  if (!uncertainty || uncertainty <= 0) return { point: point(percentile), mean: point(percentile) };
  const normal = createNormal(seed);
  let sum = 0;
  for (let i = 0; i < runs; i++) {
    let p = percentile + uncertainty * normal();
    p = Math.min(99.9, Math.max(0.1, p));
    sum += point(p);
  }
  return { point: point(percentile), mean: sum / runs };
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const cmd = args._[0];
  if (!cmd || args.help) die(USAGE, cmd ? 0 : 1);

  // ---------- odds：进面概率 ----------
  if (cmd === "odds") {
    const hires = num(args.hires, "--hires（招考人数）", { min: 1, max: 500 });
    const applicants = num(args.applicants, "--applicants（报名/过审人数）", { min: 1, max: 100000 });
    const ratio = args.slots === undefined ? num(args.ratio, "--ratio（面试比例，如 3 表示 3:1）", { min: 1, max: 20, fallback: 3 }) : null;
    const slots = ratio ? hires * ratio : num(args.slots, "--slots", { min: 1, max: 5000 });
    const percentile = num(args.percentile, "--percentile（自评百分位 0-100）", { min: 0, max: 100 });
    const uncertainty = num(args.uncertainty, "--uncertainty", { min: 0, max: 40, fallback: 8 });
    const runs = Math.round(num(args.runs, "--runs", { min: 1000, max: 200000, fallback: 20000 }));
    const seed = Math.round(num(args.seed, "--seed", { min: 0, max: 1e9, fallback: 2027 }));
    if (slots > applicants) die(`面试人数（${slots}）比报名人数（${applicants}）还多：检查 --hires、--ratio、--applicants`);
    const { point, mean } = interviewProbability(slots, applicants, percentile, uncertainty, runs, seed);
    const sens = [];
    for (const dp of [-uncertainty, 0, uncertainty]) {
      for (const f of [0.8, 1, 1.2]) {
        const a = Math.max(1, Math.round(applicants * f));
        const { point: p } = interviewProbability(slots, a, Math.min(99.9, Math.max(0.1, percentile + dp)), 0, runs, seed);
        sens.push({ label: `百分位${r1(percentile + dp)}、人数${a}`, value: p });
      }
    }
    console.log(`进面概率估算　招 ${hires} 人 × 面试比例 ${ratio ?? "自定"} = 进面 ${slots} 人　报名/过审 ${applicants} 人　你的自评百分位 ${percentile}（±${uncertainty}）`);
    console.log(mdTable(["口径", "数值"], [
      ["按自评百分位的点估计", pct(point, 1)],
      ["计入百分位不确定度后的平均", pct(mean, 1)],
      ["进面名额占总人数", pct(slots / applicants, 1)],
      ["平均多少人竞争 1 个名额", `${r1(applicants / hires)} : 1`],
    ]));
    console.log("\n敏感性（自评百分位 ±" + uncertainty + "、报名人数 ±20% 时进面概率的变化）：");
    console.log(mdTable(["情形", "进面概率"], sens.map((s) => [s.label, pct(s.value, 1)])));
    console.log("\n" + CAVEAT);
    console.log("模型假设：其余报考者的水平分布对你自评的百分位是稳定的；不建模弃考（弃考多则真实概率更高）、不建模调剂与递补。");
    if (args.json) console.log(JSON.stringify({ hires, applicants, slots, percentile, uncertainty, point: r2(point), mean: r2(mean), sensitivity: sens.map((s) => ({ ...s, value: r2(s.value) })) }, null, 2));
    return;
  }

  // ---------- chase：面试追分表 ----------
  if (cmd === "chase") {
    const gap = num(args.gap, "--gap（笔试落后分数）", { min: 0, max: 100 });
    const w = String(args.weights || "50,50").split(/[,,]/).map(Number).filter((x) => Number.isFinite(x) && x > 0);
    if (w.length !== 2) die('--weights 要给两个权重，如 "50,50" 或 "40,30"（专业科目再除见 line 子命令）');
    const wWritten = w[0] / (w[0] + w[1]);
    const wInterview = w[1] / (w[0] + w[1]);
    const rows = [];
    for (const g of [0.5, 1, 1.5, 2, 2.5, 3, gap]) {
      if (rows.some((r) => Number(r[0]) === g)) continue;
      rows.push([g, r2(g * (wWritten / wInterview))]);
    }
    rows.sort((a, b) => a[0] - b[0]);
    console.log(`面试追分表　综合成绩 = 笔试 ${Math.round(wWritten * 100)}% + 面试 ${Math.round(wInterview * 100)}%（未组织专业能力测试的国考口径；有专业科目时另算）`);
    console.log(mdTable(["笔试落后（分）", "面试要多考（分）"], rows));
    console.log("说明：综合成绩同权重（各占一半）时，笔试每落后 1 分，面试就要多考 1 分才能追平；差距超过 5 分时翻盘主要靠对手失误，不建议按追分做决策。");
    console.log("出处：2027 国考公告——未组织专业能力测试的，综合成绩按照笔试、面试成绩各占 50% 的比例合成；组织专业能力测试的，笔试占 50%，面试和专业能力测试共占 50%。");
    if (args.json) console.log(JSON.stringify({ gap, weights: w, catchUpPerPoint: r2(wWritten / wInterview), table: rows.map((r) => ({ gap: r[0], need: r[1] })) }, null, 2));
    return;
  }

  // ---------- line：过线概率与合成成绩 ----------
  if (cmd === "line") {
    const line = num(args.line, "--line（合格线或预估进面线）", { min: 0, max: 200 });
    const sigma = num(args.sigma, "--sigma（你估分的标准差）", { min: 0.5, max: 30 });
    let estimate;
    let composed = null;
    if (args.scores) {
      const w = String(args.weights || "40,30,30").split(/[,,]/).map(Number).filter((x) => Number.isFinite(x) && x > 0);
      const parts = String(args.scores).split(/[,,]/).map((s) => /^([^:：]+)[:：]\s*(\d+(?:\.\d+)?)$/.exec(s.trim())).filter(Boolean);
      if (!parts.length || parts.length !== w.length) die('--scores 要和 --weights 一一对应，如 --scores "行测:70,申论:65,专业:72" --weights "40,30,30"');
      composed = parts.map((p, i) => ({ name: p[1], score: Number(p[2]), weight: w[i] }));
      const wSum = w.reduce((a, b) => a + b, 0);
      estimate = composed.reduce((a, c) => a + (c.weight / wSum) * c.score, 0);
    } else {
      estimate = num(args.estimate, "--estimate（估分）", { min: 0, max: 200 });
    }
    const z = (estimate - line) / sigma;
    const prob = normCdf(z);
    console.log(`过线概率估算　估分 ${r1(estimate)} ± ${sigma}　线 ${line}`);
    if (composed) {
      const wSum = composed.reduce((a, c) => a + c.weight, 0);
      console.log("合成成绩：");
      console.log(mdTable(["科目", "得分", "权重"], composed.map((c) => [c.name, c.score, `${Math.round((c.weight / wSum) * 100)}%`])));
      console.log(`合成估分 = ${r1(estimate)}`);
    }
    console.log(mdTable(["口径", "数值"], [
      ["P(估分 ≥ 线)", pct(prob, 1)],
      ["线离估分的距离", `${r1(Math.abs(estimate - line))} 分（约 ${r1(Math.abs(z))} 个标准差）`],
    ]));
    console.log("\n" + CAVEAT);
    console.log("模型假设：估分误差近似正态。估分的 sigma 取 2-4 比较现实（行测客观题估得准些，申论主观误差大，整卷合成的 sigma 建议 3-5）。");
    console.log("注意：合格分数线只在笔试后由主管部门划定（2027 公告），任何事前数字都是预估；用往年进面线时要记住不同年份难度不同、进面线也不是录取分。");
    if (args.json) console.log(JSON.stringify({ estimate: r1(estimate), sigma, line, z: r2(z), prob: r2(prob), composed }, null, 2));
    return;
  }

  die(USAGE);
}

if (isMain) main();
