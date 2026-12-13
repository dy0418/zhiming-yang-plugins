#!/usr/bin/env node
// 决策里该动手算的四笔账。零依赖，需要 Node.js 18 及以上。
//
//   node decision-math.mjs chain 0.8 0.7 0.9 [--label 批文,客源,回本]
//       几个条件必须同时成立：全部成立的概率，以及哪一环最值得先补
//   node decision-math.mjs ev 成功:0.3:300 持平:0.4:0 失败:0.3:-120 [--capital 500] [--max-loss-pct 10]
//       几种结局的期望值、盈亏平衡点，以及按「最坏情况亏多少」倒推的投入上限
//   node decision-math.mjs weigh --criteria 护城河:30 能力圈:25 价格:25 管理层:20
//                                --option 自建:4,3,2,4 --option 加盟:2,4,5,2 [--min 0 --max 5]
//       按一套标准给选项加权打分，并看名次经不经得起标准的变动（--criteria 后可以跟多项，--option 每个选项写一次）
//   node decision-math.mjs bayes --prior 0.2 --if-true 0.8 --if-false 0.3
//       一条新证据之后，原来的把握该调整到多少
//
//   四个命令都支持 --json，输出结构化结果。
//
// 概率写成小数（0.3）或百分数（30%）。金额单位随便，前后一致就行。名字里不要有冒号、逗号、竖线和尖括号。
//
// 这只是算术，替不了判断：输进来的概率和分数来自人物画像里的框架和用户的事实，报告里要写明是怎么来的。
// 连锁条件按各条件互相独立计算；条件之间有牵连时，结果只能当参考，并说明牵连在哪。

import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { chain, expectedValue, weigh, bayes, show, showPercent } from "./lib/decision-math.mjs";

const USAGE = `用法：
  node decision-math.mjs chain <概率> <概率> [概率…] [--label 名字,名字,…] [--json]
  node decision-math.mjs ev <结局:概率:盈亏> <结局:概率:盈亏> [ …] [--capital 总金额] [--max-loss-pct 最多亏百分之几] [--json]
  node decision-math.mjs weigh --criteria 标准:权重 [标准:权重 …] --option 选项:分,分,… [ --option … ] [--min 0 --max 5] [--json]
  node decision-math.mjs bayes --prior <原把握> --if-true <成立时出现证据的概率> --if-false <不成立时出现证据的概率> [--json]`;

const die = (message) => {
  console.error(message);
  process.exit(1);
};

// --criteria 后面可以跟好几项，直到下一个 -- 开头的参数为止。
const MULTI = new Set(["criteria"]);

function parseArgs(argv) {
  const pos = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const key = a.slice(2);
      const next = argv[i + 1];
      const value = next !== undefined && !next.startsWith("--") ? argv[++i] : true;
      flags[key] = flags[key] === undefined ? value : [].concat(flags[key], value);
      if (MULTI.has(key)) {
        while (argv[i + 1] !== undefined && !argv[i + 1].startsWith("--")) {
          flags[key] = [].concat(flags[key], argv[++i]);
        }
      }
    } else pos.push(a);
  }
  return { pos, flags };
}

const list = (value) => (value === undefined ? [] : [].concat(value));

// 把「名字:概率:盈亏」这样的参数按最后几段拆开，名字里即使有冒号也不受影响。
function splitPart(text, parts) {
  const pieces = String(text).split(":");
  if (pieces.length < parts) die(`「${text}」应当有 ${parts} 段，用冒号隔开。\n${USAGE}`);
  const cut = pieces.length - parts + 1;
  return [pieces.slice(0, cut).join(":"), ...pieces.slice(cut)];
}

const printChain = (probabilities, flags) => {
  const names = list(flags.label)[0] ? String(list(flags.label)[0]).split(/[,，]/).map((s) => s.trim()) : [];
  const result = chain(probabilities, names);
  console.log(`几个条件要同时成立。按互相独立计算：`);
  for (const link of result.links) console.log(`  ${link.label}  把握 ${showPercent(link.prob)}`);
  console.log(`全部成立的概率：${showPercent(result.joint)}（至少一环出问题：${showPercent(result.fail)}）`);
  const weak = result.links[result.weakest];
  console.log(`最弱的一环是「${weak.label}」：把它提到 90%，整体从 ${showPercent(result.joint)} 升到 ${showPercent(weak.atNine)}。`);
  const bestGain = result.links.reduce((a, b) => (b.gain > a.gain ? b : a));
  console.log(`每提高 10 个百分点，对整体帮助最大的是「${bestGain.label}」（提高 ${showPercent(bestGain.gain)}）。`);
  return result;
};

const printEv = (items, flags) => {
  const result = expectedValue(items, list(flags.capital).length && list(flags["max-loss-pct"]).length ? { capital: list(flags.capital)[0], maxLossPct: list(flags["max-loss-pct"])[0] } : {});
  if (result.normalized) console.log("提醒：各结局的概率加起来不是 1，已按比例折算。");
  for (const s of result.scenarios) console.log(`  ${s.name}  概率 ${showPercent(s.prob)}  盈亏 ${show(s.payoff)}`);
  console.log(`期望值：${show(result.expected)}；最好 ${show(result.best)}，最坏 ${show(result.worst)}。`);
  for (const b of result.breakeven) {
    console.log(b.kind === "down" ? `「${b.name}」的概率一旦超过 ${showPercent(b.limit)}，期望值转负。` : `「${b.name}」的概率至少要 ${showPercent(b.limit)}，期望值才不为负。`);
  }
  if (result.cap) {
    const c = result.cap;
    console.log(`最坏情况亏 ${show(c.loss)}。按最多可亏 ${show(c.room)} 算，这笔投入最多是计划规模的 ${showPercent(c.share)}。`);
  }
  return result;
};

const printWeigh = (criteria, options, flags) => {
  const min = list(flags.min).length ? Number(list(flags.min)[0]) : 0;
  const max = list(flags.max).length ? Number(list(flags.max)[0]) : 5;
  const result = weigh(criteria, options, { min, max });
  console.log(`标准和权重：${criteria.map((c, i) => `${c.name} ${showPercent(result.weights[i])}`).join(" · ")}`);
  for (const o of result.ranked) console.log(`  ${o.name}  加权得分 ${show(o.total)}`);
  if (result.margin === null) return result;
  console.log(`第一名领先 ${show(result.margin)}。`);
  const notes = [];
  for (const d of result.dominated) notes.push(`「${d.better}」在每一项上都不低于「${d.worse}」，「${d.worse}」可以不考虑。`);
  for (const name of result.flipWhenDropped) notes.push(`去掉「${name}」这一项，第一名就会易主。`);
  if (result.fragile.length) notes.push(`在「${result.fragile.join("」「")}」上，第一名少得 1 分或第二名多得 1 分，名次就会反过来。`);
  console.log(notes.length ? `名次不稳，下面几处要留意：\n  ${notes.join("\n  ")}` : "名次稳健：去掉任何一项标准，或在任何一项上变动 1 分，第一名都不变。");
  return result;
};

const printBayes = (flags) => {
  const result = bayes({
    prior: list(flags.prior)[0],
    ifTrue: list(flags["if-true"])[0],
    ifFalse: list(flags["if-false"])[0],
  });
  console.log(`原来的把握：${showPercent(result.prior)}`);
  console.log(`成立时会出现这个证据的概率 ${showPercent(result.ifTrue)}；不成立时也会出现的概率 ${showPercent(result.ifFalse)}。`);
  console.log(`证据出现了，把握调整到 ${showPercent(result.seen)}；证据没出现，把握调整到 ${showPercent(result.unseen)}。`);
  return result;
};

function main() {
  const { pos, flags } = parseArgs(process.argv.slice(2));
  const [cmd] = pos;
  if (flags.help || !cmd) {
    console.log(USAGE);
    return;
  }
  let result;
  try {
    if (cmd === "chain") {
      if (pos.length < 3) die(`chain 至少要两个概率。\n${USAGE}`);
      result = printChain(pos.slice(1), flags);
    } else if (cmd === "ev") {
      if (pos.length < 3) die(`ev 至少要两种结局。\n${USAGE}`);
      result = printEv(
        pos.slice(1).map((text) => {
          const [name, prob, payoff] = splitPart(text, 3);
          return { name, prob, payoff };
        }),
        flags,
      );
    } else if (cmd === "weigh") {
      const criteria = list(flags.criteria).map((text) => {
        const [name, weight] = splitPart(text, 2);
        return { name, weight: Number(weight) };
      });
      const options = list(flags.option).map((text) => {
        const [name, scores] = splitPart(text, 2);
        return { name, scores: scores.split(/[,，]/).map((s) => Number(s.trim())) };
      });
      result = printWeigh(criteria, options, flags);
    } else if (cmd === "bayes") {
      for (const key of ["prior", "if-true", "if-false"]) if (!list(flags[key]).length) die(`bayes 缺 --${key}。\n${USAGE}`);
      result = printBayes(flags);
    } else die(`不认识的命令「${cmd}」。\n${USAGE}`);
  } catch (error) {
    die(`输入有问题：${error.message}\n\n${USAGE}`);
  }
  if (flags.json) console.log(JSON.stringify(result, null, 2));
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main();
}
