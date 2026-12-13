#!/usr/bin/env node
// 行测诊断、配速与错题本统计。零依赖，需要 Node.js 18 及以上。
//
//   node xingce-diagnose.mjs diagnose --paper guokao-dishi --set "政治:14/20/9" "常识:8/15/7" … [--target 70] [--buffer 5] [--json]
//   node xingce-diagnose.mjs pace --paper guokao-dishi [--order 政治,常识,资料,言语,判断,数量] [--buffer 5] [--json]
//   node xingce-diagnose.mjs errors [--log 文件] [--since 2026-12-01] [--json]
//   node xingce-diagnose.mjs errors --add "资料|增长率|计算失误|2024国考第116题|把基期当成了现期"
//
// --set 写法：模块:对题数/做题数/用时分钟，用时可以省略。模块可以写 政治、常识、言语、数量、判断、资料；
// 判断可以细写成 判断.图形、判断.定义、判断.类比、判断.逻辑（要细写就四个都给）。没给的模块按“没做”算。
// --paper 选一张内置卷；其他考试用 --custom "政治:20,常识:15,言语:30,数量:10,判断:35,资料:20" --minutes 120 --name 卷名。
// 估分用的每题分值是机构经验口径，不是官方标准；脚本同时给出“每题等分”的估分供对照。

import { join } from "node:path";
import { PAPERS, TIERS, buildPaper, analysisUnits, timeBudget, tierTarget, paperTotal, resolveModule, label } from "./lib/exam-data.mjs";
import { parseArgs, die, readJsonl, appendJsonl, pct, r1, r2, mdTable, studyDir, today, parseDate, num } from "./lib/cli.mjs";

const HELP = `行测诊断、配速与错题本

  diagnose  一套卷子的对题数、做题数、用时 → 正确率、估分、提分优先级、配速检查
            node xingce-diagnose.mjs diagnose --paper guokao-dishi --set "政治:14/20/9" "常识:8/15/7" … [--target 60|70|80]
  pace      一张卷子的时间分配表和检查点
            node xingce-diagnose.mjs pace --paper guokao-dishi [--order 政治,常识,资料,言语,判断,数量]
  errors    错题本统计（按模块、考点、错因），或用 --add 记一条
            node xingce-diagnose.mjs errors [--since 2026-12-01]
            node xingce-diagnose.mjs errors --add "资料|增长率|计算失误|2024国考第116题|备注"

--set 写法：模块:对题数/做题数/用时分钟（用时可省）。模块：政治、常识、言语、数量、判断、资料；
  判断可细写 判断.图形、判断.定义、判断.类比、判断.逻辑（细写就四个都给）。没给的模块按没做算。
--paper 选内置卷：${Object.keys(PAPERS).join("、")}
  其他考试用 --custom "政治:20,常识:15,言语:30,数量:10,判断:35,资料:20" --minutes 120 --name 卷名
--json 输出 JSON。--target 估分对照的分档（默认 70）。--buffer 涂卡缓冲分钟（默认 5）。--dir 学习档案目录。`;

const args = parseArgs();
const cmd = args._[0] || "diagnose";
if (args.help || cmd === "help") {
  console.log(HELP);
  process.exit(0);
}

// ---------- diagnose ----------

function parseSet(str) {
  const m = /^\s*([^\s:：/]+)\s*[:：,，\s]\s*(\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)(?:\s*[/,，\s]\s*(\d+(?:\.\d+)?))?\s*$/.exec(String(str));
  if (!m) {
    const err = new Error(`看不懂这条做题记录：${str}（写成 模块:对题数/做题数/用时分钟，例如 资料:16/20/30）`);
    err.code = "SET";
    throw err;
  }
  return { unit: resolveModule(m[1]), correct: Number(m[2]), attempted: Number(m[3]), minutes: m[4] === undefined ? null : Number(m[4]) };
}

const TIPS = {
  政治: "政治理论以记忆为主，提分最稳：按专题梳理党的创新理论和当年时政，以官方原文为准",
  常识: "常识不值得整块投入，靠每天碎片时间积累，不要为它挤占资料分析的时间",
  言语: "言语靠方法加语感：先练找重点、看语境，再按题型刷题，错题要回到原文找依据",
  数量: "数量关系靠挑题：把工程、行程、经济利润、排列组合这几类练熟，考场只做有把握的",
  判断: "判断推理先补规律体系：图形按数量、位置、样式、属性、空间的顺序排查，逻辑先过翻译推理",
  资料: "资料分析是性价比最高的一块：先保证公式和速算，再限时成套刷",
};

function advice(r) {
  if (!r.attempted) {
    return r.unit === "数量"
      ? "几乎没做：数量关系靠挑题拿分，先练熟三类最有把握的题型，其余统一蒙同一个选项"
      : "整块没做：先保证考场上给这块留出时间";
  }
  const out = [];
  const slow = r.secPerQ !== null && r.secPerQ > r.budgetSecPerQ * 1.15;
  const fast = r.secPerQ !== null && r.secPerQ < r.budgetSecPerQ * 0.8;
  const over = r.overMin !== null && r.overMin > 1;
  const weak = r.acc < r.target;
  if (weak && slow) out.push("又慢又不准：先补方法和考点，再做限时训练");
  else if (weak && fast) out.push(`做得偏快、正确率不够：放慢到每题约 ${Math.round(r.budgetSecPerQ)} 秒，读题划关键词`);
  else if (weak) out.push(`正确率离 ${pct(r.target)} 还差约 ${r.gap} 题：专项刷题加错题复盘`);
  else if (over) out.push(`正确率已达标，但超时 ${r1(r.overMin)} 分钟：练速算和取舍`);
  else out.push("已达标：每周一组题保温");
  if (r.unit === "数量" && r.attempted < r.total * r.targetCoverage) out.push(`只做了 ${r.attempted}/${r.total} 题`);
  else if (r.blank) out.push(`有 ${r.blank} 题没做`);
  return out.join("；");
}

function diagnose(rawSets) {
  const paper = buildPaper(args);
  const sets = [...rawSets, ...(args.set ? [].concat(args.set) : [])].map(parseSet);
  if (!sets.length) die('没有做题记录。用 --set 给出每个模块的 对题数/做题数/用时分钟，例如 --set "资料:16/20/30" --set "言语:22/30/27"');
  const given = new Map();
  for (const s of sets) {
    if (given.has(s.unit)) die(`${label(s.unit)} 给了两次，只留一条。`);
    given.set(s.unit, s);
  }
  const subs = ["判断.图形", "判断.定义", "判断.类比", "判断.逻辑"];
  const hasSub = subs.some((s) => given.has(s));
  if (hasSub && given.has("判断")) die("“判断”要么给整体（判断:28/35/31），要么把四个子模块都给，不能混着给。");
  if (hasSub) for (const s of subs) if (!given.has(s)) given.set(s, { unit: s, correct: 0, attempted: 0, minutes: null });

  const units = analysisUnits(paper, { collapse: !hasSub });
  for (const s of given.values()) {
    const u = units.find((x) => x.unit === s.unit);
    if (!u) die(`这张卷子上没有${label(s.unit)}：可能选错了卷子（--paper），或者该用 --custom 自定义题量。`);
    if (s.correct > s.attempted) die(`${label(s.unit)} 的对题数大于做题数：${s.correct}/${s.attempted}`);
    if (s.attempted > u.total) die(`${label(s.unit)} 的做题数 ${s.attempted} 超过这张卷子的题量 ${u.total}，可能选错了卷子。`);
  }
  const tier = num(args.target, "--target（60、70 或 80）", { min: 0, max: 100, fallback: 70 });
  if (!TIERS[tier]) die(`--target 只支持 60、70、80，收到的是：${tier}`);
  const buffer = num(args.buffer, "--buffer（涂卡缓冲，分钟）", { min: 0, max: paper.minutes / 2, fallback: 5 });
  const budget = timeBudget(paper, units, buffer);

  const rows = units.map((u) => {
    const s = given.get(u.unit) || { correct: 0, attempted: 0, minutes: null };
    const cov = u.info.coverage || 1;
    const target = tierTarget(tier, u.unit, paper);
    return {
      unit: u.unit,
      name: u.info.label,
      w: u.w,
      total: u.total,
      attempted: s.attempted,
      correct: s.correct,
      wrong: s.attempted - s.correct,
      blank: u.total - s.attempted,
      minutes: s.minutes,
      acc: s.attempted ? s.correct / s.attempted : null,
      rate: s.correct / u.total,
      secPerQ: s.minutes !== null && s.attempted ? (s.minutes * 60) / s.attempted : null,
      points: s.correct * u.w,
      lost: (u.total - s.correct) * u.w,
      // 离目标的差距（题）折成的分数，再乘靠专项训练通常能拿回的比例；已经超出目标的记 0
      recoverable: Math.max(0, u.total * cov * target - s.correct) * u.w * u.info.tractability,
      target,
      targetCoverage: cov,
      gap: Math.ceil(u.total * cov * target) - s.correct,
      budgetMin: budget[u.unit] / 60,
      budgetSecPerQ: budget[u.unit] / (u.total * cov),
      overMin: s.minutes !== null ? s.minutes - budget[u.unit] / 60 : null,
    };
  });
  for (const r of rows) {
    r.advice = advice(r);
    r.tip = TIPS[r.unit] || TIPS[r.unit.split(".")[0]] || "";
  }
  const sum = (f) => rows.reduce((a, r) => a + f(r), 0);
  const totalQ = paperTotal(paper);
  const timed = rows.filter((r) => r.minutes !== null);
  const totals = {
    questions: totalQ,
    attempted: sum((r) => r.attempted),
    correct: sum((r) => r.correct),
    minutesGiven: timed.length,
    minutes: timed.length ? sum((r) => r.minutes) : null,
    estWeighted: sum((r) => r.points),
    estEqual: (sum((r) => r.correct) / totalQ) * 100,
    targetScore: sum((r) => r.total * r.targetCoverage * r.target * r.w),
    lost: sum((r) => r.lost),
    recoverable: sum((r) => r.recoverable),
  };
  const priority = rows.slice().sort((a, b) => b.recoverable - a.recoverable);
  const result = {
    generated: today(),
    paper: { id: paper.id, name: paper.name, note: paper.note, minutes: paper.minutes, questions: totalQ, verified: paper.verified },
    target: tier,
    bufferMin: buffer,
    totals,
    units: rows,
    priority: priority.map((r) => r.unit),
  };
  if (args.json) {
    console.log(JSON.stringify(result, null, 2));
    return;
  }
  console.log(render(result, priority));
}

function render(result, priority) {
  const { paper, totals: t, units, target } = result;
  const q = (n) => (Number.isInteger(n) ? String(n) : n.toFixed(1));
  const head = [`# 行测诊断：${paper.name}（${paper.questions} 题，${paper.minutes} 分钟）`, ""];
  head.push(`**估分**：${q(t.estWeighted)} / 100（经验权重）；${q(t.estEqual)} / 100（每题等分）。${target} 分档目标约 ${q(t.targetScore)} 分。`);
  const top = priority.slice(0, 3).filter((r) => r.recoverable > 0.5);
  head.push(
    top.length
      ? "**最该先补的三处**：" + top.map((r) => `${r.name}（可挽回约 ${q(r.recoverable)} 分）`).join("、")
      : "**最该先补的三处**：各块都已达标，保持节奏即可",
  );
  if (t.minutes !== null) {
    const budgeted = r1(units.filter((r) => r.minutes !== null).reduce((a, r) => a + r.budgetMin, 0));
    head.push(`**用时**：记了用时的部分合计 ${q(t.minutes)} 分钟，同样的部分按配速应为 ${budgeted} 分钟。`);
  } else head.push("**用时**：没有记录各模块用时，时间部分无法诊断；下次练习记一下每块用了几分钟。");
  head.push("");

  head.push("## 分模块");
  // 没给记录的模块按 0 题计，表里要写明白，免得被看成“做了全错”
  const accCell = (r) => (r.acc === null ? "未记录（按 0 题计）" : `${pct(r.acc)}（${r.correct}/${r.attempted}）`);
  head.push(
    mdTable(
      ["模块", "正确率（对/做）", "估分／丢分", "距目标", "用时", "建议用时"],
      units.map((r) => [
        r.name,
        accCell(r),
        `${q(r.points)}／${q(r.lost)}`,
        r.gap > 0 ? `还差约 ${r.gap} 题` : "达标",
        r.minutes === null ? "未记录" : `${q(r.minutes)} 分钟（${Math.round(r.secPerQ)} 秒/题）`,
        `${q(r.budgetMin)} 分钟`,
      ]),
    ),
  );
  head.push("", `目标按 ${target} 分档：` + units.map((r) => `${r.name} ${pct(r.target)}${r.targetCoverage < 1 ? `（做 ${pct(r.targetCoverage)}）` : ""}`).join("，") + "。", "");
  head.push("## 提分优先级");
  head.push(
    mdTable(
      ["排序", "模块", "丢分", "可挽回", "现状", "建议"],
      priority.map((r, i) => [i + 1, r.name, q(r.lost), q(r.recoverable), r.advice, r.tip]),
    ),
  );
  head.push("");
  head.push("## 配速检查点");
  // 检查点按模块汇总（子模块分别计时的时候，判断推理合成一块看）
  const seq = [];
  for (const m of DEFAULT_ORDER.split(",")) {
    const members = units.filter((r) => r.unit.split(".")[0] === m);
    if (!members.length) continue;
    const prev = seq.length ? seq[seq.length - 1] : { questions: 0, budget: 0 };
    seq.push({
      name: label(m),
      questions: prev.questions + members.reduce((a, r) => a + Math.round(r.total * r.targetCoverage), 0),
      budget: prev.budget + members.reduce((a, r) => a + r.budgetMin, 0),
    });
  }
  head.push(`按“${seq.map((r) => r.name).join(" → ")}”的顺序，做完每一块时应该开考第：`);
  head.push(mdTable(["做完", "累计题量", "累计用时"], seq.map((r) => [r.name, r.questions, `${q(r.budget)} 分钟`])));
  const buffer = result.bufferMin;
  head.push(`最后留 ${buffer} 分钟涂卡和收尾。换作答顺序用 pace 子命令重新生成：--order 模块1,模块2,…`, "");
  head.push("## 说明");
  head.push(`- 估分不是官方分数：官方从不公布行测每题分值，这里的权重是机构经验口径（资料分析最高、常识最低），仅供参考；每题等分的估分列在旁边作对照。`);
  if (paper.verified) head.push(`- 题型题量核对日期 ${paper.verified}；以当年的考试公告和大纲为准。`);
  else head.push("- 这是自定义卷，题量按你给的数字计算。");
  head.push("- “可挽回”= 离目标还差的分 × 该模块靠专项训练通常能拿回的比例，用来排先后，不是分数预测；已达标或超出目标的模块记 0。");
  return head.join("\n");
}

// ---------- pace ----------

const DEFAULT_ORDER = "政治,常识,资料,言语,判断,数量";

function pace() {
  const paper = buildPaper(args);
  const buffer = num(args.buffer, "--buffer（涂卡缓冲，分钟）", { min: 0, max: paper.minutes / 2, fallback: 5 });
  const units = analysisUnits(paper, { collapse: true });
  const names = units.map((u) => u.unit);
  let order;
  if (args.order) {
    // 用户给了顺序：必须正好是卷子上的模块
    order = String(args.order)
      .split(/[,，\s]+/)
      .filter(Boolean)
      .map((m) => {
        try {
          return resolveModule(m).split(".")[0];
        } catch (e) {
          die(e.message);
        }
      });
    for (const n of names) if (!order.includes(n)) die(`作答顺序里少了 ${label(n)}。--order 要把卷子上的模块都写上，例如 --order ${names.join(",")}`);
    if (new Set(order).size !== order.length) die(`作答顺序里有模块重复：${order.join("、")}`);
    const extra = order.filter((n) => !names.includes(n));
    if (extra.length) die(`作答顺序里有这张卷子上没有的模块：${extra.map(label).join("、")}。这张卷子的模块是：${names.map(label).join("、")}`);
  } else {
    // 默认顺序：去掉卷子上没有的模块（旧题型卷没有政治理论）
    order = DEFAULT_ORDER.split(",").filter((m) => names.includes(m));
  }
  const budget = timeBudget(paper, units, buffer);
  const byUnit = Object.fromEntries(units.map((u) => [u.unit, u]));
  let cumSec = 0;
  const rows = order.map((unit, i) => {
    const u = byUnit[unit];
    const sec = budget[unit];
    const doCount = Math.round(u.total * (u.info.coverage || 1));
    cumSec += sec;
    return {
      order: i + 1,
      unit,
      name: u.info.label,
      total: u.total,
      doCount,
      minutes: r1(sec / 60),
      secPerQ: Math.round(sec / doCount),
      cumulativeMin: r1(cumSec / 60),
    };
  });
  const result = {
    paper: { id: paper.id, name: paper.name, note: paper.note, minutes: paper.minutes, questions: paperTotal(paper), verified: paper.verified },
    bufferMin: buffer,
    order: rows,
    finishMin: r1(cumSec / 60),
  };
  if (args.json) {
    console.log(JSON.stringify(result, null, 2));
    return;
  }
  const out = [`# 配速表：${paper.name}（${paperTotal(paper)} 题，${paper.minutes} 分钟）`, ""];
  out.push(`留 ${buffer} 分钟涂卡和收尾，其余 ${r1(cumSec / 60)} 分钟这样分：`, "");
  out.push(
    mdTable(
      ["顺序", "模块", "题量", "建议做", "建议用时", "每题", "做完时（开考第）"],
      rows.map((r) => [r.order, r.name, r.total, r.doCount === r.total ? `全做` : `约 ${r.doCount} 题`, `${r.minutes} 分钟`, `${r.secPerQ} 秒`, `${r.cumulativeMin} 分钟`]),
    ),
  );
  out.push("");
  out.push("用法：");
  out.push("- 把“做完时”那一列抄在草稿纸角上，每做完一块对一次表；慢了就从后面的数量关系里减题，不要挤占资料分析。");
  if (byUnit["数量"]) out.push("- 数量关系只做约 " + pct(byUnit["数量"].info.coverage) + "，单题超过 1 分半就跳过，剩下的统一蒙同一个选项。");
  out.push("- 这是按各题型经验秒数算出来的起点，不是定论；连做三套整卷后，用自己的实际用时重新配速。");
  if (!paper.verified) out.push("- 这是自定义卷，题量按你给的数字计算。");
  return console.log(out.join("\n"));
}

// ---------- errors ----------

const CAUSES = [
  ["方法不会", ["方法", "思路", "没思路", "不会", "不懂", "技巧"]],
  ["知识遗忘", ["知识", "忘", "遗忘", "公式", "概念", "记不", "不知道"]],
  ["审题失误", ["审题", "看错", "读题", "理解错", "看漏", "漏看", "单位", "问法", "条件"]],
  ["计算失误", ["计算", "算错", "口算", "估算", "速算"]],
  ["时间不足", ["时间", "来不及", "没做完", "超时", "不够", "太慢", "紧张"]],
  ["粗心大意", ["粗心", "马虎", "笔误", "涂错", "抄错", "手误", "眼"]],
];
const CAUSE_NAMES = CAUSES.map(([name]) => name);
const OTHER = "其他";
const REMEDY = {
  方法不会: "回到该考点的速解方法，学完立刻做 10 道同类题",
  知识遗忘: "重读笔记、默写公式或知识点，间隔 1、3、7 天各回顾一次",
  审题失误: "读题时圈出时间、单位、问法（正确/错误）和限制条件，看完再动笔",
  计算失误: "每天 10 分钟速算（截位直除、特殊分数），做完用尾数或量级复查",
  时间不足: "按配速表限时刷题；单题超过上限就标记跳过",
  粗心大意: "固定检查动作：选完回看题号和选项，涂卡做完一块涂一块",
  其他: "写清错因再归类",
};

export function classifyCause(text) {
  const t = String(text || "").trim();
  if (!t) return OTHER;
  if (CAUSE_NAMES.includes(t)) return t;
  const hit = CAUSES.find(([, kws]) => kws.some((k) => t.includes(k)));
  return hit ? hit[0] : OTHER;
}

function parseAdd(str) {
  const parts = String(str).split("|").map((s) => s.trim());
  if (parts.length < 2 || !parts[0] || !parts[1]) die('--add 写成 "模块|考点|错因|题目来源|备注"，例如 "资料|增长率|计算失误|2024国考第116题|把基期当成了现期"');
  return { date: today(), module: parts[0], topic: parts[1], cause: parts[2] || "其他", source: parts[3] || "", note: parts.slice(4).join("|") };
}

function errors() {
  const dir = studyDir(args);
  const log = args.log ? String(args.log) : join(dir, "error-log.jsonl");
  if (args.add) {
    const added = [].concat(args.add).map(parseAdd);
    for (const rec of added) appendJsonl(log, rec);
    console.log(args.json ? JSON.stringify(added, null, 2) : `已记录 ${added.length} 条到 ${log}：` + added.map((rec) => `${rec.module}｜${rec.topic}｜${rec.cause}`).join("；"));
    return;
  }
  const { rows, bad } = readJsonl(log);
  if (bad.length) console.error(`提醒：${log} 里有 ${bad.length} 行不是合法的 JSON（第 ${bad.join("、")} 行），已跳过。`);
  if (!rows.length) {
    console.log(`错题本还是空的：${log}\n用 --add "模块|考点|错因|题目来源|备注" 记录第一条。`);
    return;
  }
  const since = args.since ? parseDate(args.since) : null;
  if (args.since && !since) die(`--since 要写成 YYYY-MM-DD，收到的是：${args.since}`);
  const recs = [];
  let skipped = 0;
  for (const r of rows) {
    if (!r || typeof r !== "object" || !r.module) {
      skipped++;
      continue;
    }
    let module = String(r.module).trim();
    try {
      module = label(resolveModule(module));
    } catch {
      /* 用户自己起的模块名照原样保留 */
    }
    const date = r.date && /^\d{4}-\d{2}-\d{2}$/.test(String(r.date)) ? String(r.date) : null;
    if (since && date && parseDate(date) < since) continue;
    recs.push({ date, module, topic: String(r.topic || "未分类").trim() || "未分类", cause: classifyCause(r.cause), source: r.source || "", note: r.note || "" });
  }
  const count = (list, f) => list.reduce((m, x) => ((m[f(x)] = (m[f(x)] || 0) + 1), m), {});
  const byModule = {};
  for (const x of recs) {
    byModule[x.module] = byModule[x.module] || { n: 0, causes: {} };
    byModule[x.module].n++;
    byModule[x.module].causes[x.cause] = (byModule[x.module].causes[x.cause] || 0) + 1;
  }
  const byCause = count(recs, (x) => x.cause);
  const topicMap = {};
  for (const x of recs) {
    const k = `${x.module}|${x.topic}`;
    topicMap[k] = topicMap[k] || { module: x.module, topic: x.topic, n: 0, causes: {} };
    topicMap[k].n++;
    topicMap[k].causes[x.cause] = (topicMap[k].causes[x.cause] || 0) + 1;
  }
  const topTopics = Object.values(topicMap).sort((a, b) => b.n - a.n || a.module.localeCompare(b.module, "zh")).slice(0, Number(args.top) || 12);
  const modules = Object.entries(byModule).sort((a, b) => b[1].n - a[1].n);
  const result = {
    log,
    generated: today(),
    since: args.since ? String(args.since) : null,
    total: recs.length,
    skipped,
    modules: modules.map(([module, v]) => ({ module, n: v.n, causes: v.causes })),
    causes: byCause,
    topTopics,
  };
  if (args.json) {
    console.log(JSON.stringify(result, null, 2));
    return;
  }
  const out = [`# 错题本统计（${recs.length} 条${result.since ? "，" + result.since + " 以来" : ""}）`, ""];
  if (skipped) out.push(`有 ${skipped} 条没有“模块”字段，已跳过。`, "");
  out.push("## 按模块");
  out.push(mdTable(["模块", "错题数", ...CAUSE_NAMES, OTHER], modules.map(([module, v]) => [module, v.n, ...[...CAUSE_NAMES, OTHER].map((c) => v.causes[c] || 0)])));
  out.push("", "## 高频考点");
  out.push(mdTable(["模块", "考点", "错题数", "主要错因"], topTopics.map((t) => [t.module, t.topic, t.n, Object.entries(t.causes).sort((a, b) => b[1] - a[1]).map(([c, n]) => `${c} ${n}`).join("、")])));
  out.push("", "## 错因与对策");
  out.push(mdTable(["错因", "题数", "对策"], Object.entries(byCause).sort((a, b) => b[1] - a[1]).map(([c, n]) => [c, n, REMEDY[c]])));
  out.push("", `错题本：${log}`);
  console.log(out.join("\n"));
}

// ---------- 分发（放在文件末尾，上面的常量都已初始化） ----------

try {
  if (cmd === "diagnose") diagnose(args._.slice(1));
  else if (cmd === "pace") pace();
  else if (cmd === "errors") errors();
  else die(`不认识的子命令：${cmd}\n\n${HELP}`);
} catch (e) {
  die(e.code ? e.message : `脚本出错：${e.message}`);
}
