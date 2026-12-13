#!/usr/bin/env node
// 备考规划：从考试日期倒排阶段，按诊断结果把每周的学习时长分到各模块。零依赖，需要 Node.js 18 及以上。
//
//   node study-plan.mjs --exam 2027-03-20 [--name 2027省考联考] [--start 2026-12-13]
//        [--daily 3 --rest 1 | --hours 18 | --weekday 2 --weekend 7]
//        [--shenlun 35] [--paper guokao-dishi | --custom "…" --minutes 120]
//        [--baseline 诊断结果.json | --focus "资料:3" "数量:1"] [--daily-mem 30] [--json] [--out 文件.md]
//
// 时间给法三选一：--hours 每周总时长；--daily 每个学习日的时长加 --rest 每周休息几天；--weekday / --weekend 工作日与周末各自的时长。
// 不给 --baseline 也不给 --focus 时，行测课时按题量和经验基数分；给了诊断结果就按“离目标还差多少”倾斜。
// 阶段划分和课时比例都是备考经验的归纳，不是官方标准，拿到后按自己的情况调。

import { resolveModule, buildPaper, analysisUnits, paperTotal, label, TIERS } from "./lib/exam-data.mjs";
import { parseArgs, die, readJson, writeText, pct, r1, mdTable, today, parseDate, fmtDate, addDays, diffDays, WEEKDAY_CN, num } from "./lib/cli.mjs";

const HELP = `备考规划：从考试日期倒排阶段，分配每周各模块的学习时长

  node study-plan.mjs --exam 2027-03-20 [--name 考试名] [--start 2026-12-13]
      [--daily 3 --rest 1 | --hours 18 | --weekday 2 --weekend 7]
      [--shenlun 35] [--paper guokao-dishi | --custom "政治:20,…"] [--minutes 120]
      [--baseline 诊断.json | --focus "资料:3" "数量:1"] [--daily-mem 30] [--json] [--out 文件.md]

--exam       考试日期 YYYY-MM-DD（必填）。日期没公布的，先用预计日期，定了再重跑。
--start      开始日期，默认今天。
--hours      每周学习总时长（小时）。
--daily      每个学习日的时长（小时），配合 --rest 每周休息几天（默认 1）。
--weekday    工作日每天学几小时，配合 --weekend 周末每天学几小时（适合在职考生）。
--shenlun    申论占（扣除政治常识后）时长的百分比，默认 35。
--daily-mem  政治理论、常识、时政每天固定投入的分钟数，默认 30。
--baseline   xingce-diagnose.mjs diagnose --json 的输出文件，用来给弱项多分时间（差距按 --target 分档算，默认 70）。
--focus      手动给行测各模块的课时比例，例如 --focus "资料:3" "数量:1"（没给到的模块为 0）。
--paper      按哪张卷子的题量算比例，默认 guokao-dishi；其他考试用 --custom 自定义。
--json       输出 JSON。--out 把 Markdown 写到文件。`;

const TRAIN = ["言语", "数量", "判断", "资料"];
const BASE_CYCLE = ["资料", "判断", "言语", "数量"];

/** 总周数对应的阶段与比例。调整阶段固定在最后（至少一周），其余阶段按比例分剩下的周。 */
function phasePlan(W) {
  if (W <= 1) return [{ phase: "冲刺", weeks: 1 }];
  const adjust = Math.max(1, Math.round(W * 0.08));
  let main;
  if (W >= 20) main = [["基础", 0.35], ["强化", 0.35], ["冲刺", 0.22]];
  else if (W >= 14) main = [["基础", 0.28], ["强化", 0.38], ["冲刺", 0.26]];
  else if (W >= 8) main = [["基础", 0.2], ["强化", 0.45], ["冲刺", 0.27]];
  else if (W >= 4) main = [["强化", 0.5], ["冲刺", 0.42]];
  else main = [["冲刺", 1]];
  const rest = Math.max(W - adjust, 1);
  const ratioSum = main.reduce((a, [, r]) => a + r, 0);
  const weeks = main.map(([, r]) => Math.floor((r / ratioSum) * rest));
  let left = rest - weeks.reduce((a, b) => a + b, 0);
  const order = main.map(([, r], i) => [((r / ratioSum) * rest) % 1, i]).sort((a, b) => b[0] - a[0]);
  for (let k = 0; left > 0; k = (k + 1) % order.length, left--) weeks[order[k][1]]++;
  const plan = main.map(([phase], i) => ({ phase, weeks: weeks[i] })).filter((p) => p.weeks > 0);
  plan.push({ phase: "调整", weeks: adjust });
  return plan;
}

const PHASE = {
  基础: {
    goal: "各模块的方法和考点过一遍；资料分析专项正确率到 80%；建好错题本",
    xingce: "按模块学方法：看一节方法，立刻做一组同考点的题，错题当天进错题本；这个阶段不限时，先求做对",
    shenlun: "小题题型逐个过（归纳概括、综合分析、提出对策、贯彻执行各练 3–5 题），写完对照参考答案找漏点；每两周写一篇大作文",
    mock: "第 1 周先限时做一套整卷摸底",
  },
  强化: {
    goal: "整卷估分到目标档以下 5 分以内；资料分析稳定在 90%；固定作答顺序",
    xingce: "按模块限时刷题（按配速表的秒数），每周一个主攻模块；错题本每周重做一遍",
    shenlun: "每周一组小题限时写，加一篇大作文；写完必须批改，再把最差的一题改写一遍",
    mock: "每周 1 套行测整卷（上午 9:00–11:00，全真）",
  },
  冲刺: {
    goal: "最近 3 套模考平均分不低于目标档；申论每题都能在限时内写完",
    xingce: "整卷模考加逐套复盘：每套用同样长的时间分析错题、回炉考点；错题本二刷",
    shenlun: "每周 1–2 套申论整卷（下午，按考试时长），严格按格子和时间手写",
    mock: "每周 2 套行测整卷加 1–2 套申论整卷，用近年真题或高质量模拟卷",
  },
  调整: {
    goal: "作息调到考试时间，心态平稳，证件和考点安排妥当",
    xingce: "每天半天：一组题保手感，错题本过一遍；不再学新方法",
    shenlun: "重读自己写过的文章和批改，梳理能直接用的结构和素材",
    mock: "考前 3 天不做整卷",
  },
};

/**
 * 读取诊断结果，返回 {模块: {correct, attempted, partial}}。
 * 接受 diagnose --json 的输出（有实际做题数）、{模块: 正确率} 或 {units: {模块: 正确率}}（按该模块全部题都做了算）。
 */
function readBaseline(path) {
  const data = readJson(path);
  const agg = {};
  const put = (unit, correct, attempted, partial) => {
    let m;
    try {
      m = resolveModule(unit).split(".")[0];
    } catch {
      return; // 不认识的模块名跳过
    }
    agg[m] = agg[m] || { correct: 0, attempted: 0, partial };
    agg[m].correct += correct;
    agg[m].attempted += attempted;
    agg[m].partial = agg[m].partial && partial;
  };
  const isRate = (v) => Number.isFinite(v) && v >= 0 && v <= 1;
  if (Array.isArray(data.units)) {
    for (const u of data.units) {
      if (u && Number.isFinite(u.attempted) && Number.isFinite(u.correct) && u.attempted > 0) put(String(u.unit), u.correct, u.attempted, true);
    }
  } else {
    const map = data.units && typeof data.units === "object" ? data.units : data;
    for (const [k, v] of Object.entries(map)) if (isRate(v)) put(k, v, 1, false);
  }
  if (!Object.keys(agg).length) die(`诊断文件里没有可用的数据：${path}（需要 units 数组含 correct 和 attempted，或“模块: 正确率”）`);
  return agg;
}

function parseFocus(list) {
  const out = {};
  for (const item of [].concat(list)) {
    const m = /^([^:：]+)[:：]\s*([\d.]+)$/.exec(String(item).trim());
    if (!m) die(`--focus 写成 模块:比例，例如 "资料:3"，收到的是：${item}`);
    let unit;
    if (/申论|面试/.test(m[1])) die("--focus 只用于行测的训练模块；申论的占比用 --shenlun，政治常识用 --daily-mem。");
    try {
      unit = resolveModule(m[1]).split(".")[0];
    } catch (e) {
      die(e.message);
    }
    if (!TRAIN.includes(unit)) die(`--focus 只能给行测训练模块：${TRAIN.map(label).join("、")}；政治常识和申论的比例由 --daily-mem、--shenlun 控制。`);
    const v = Number(m[2]);
    if (!(v >= 0)) die(`--focus 的比例要大于等于 0，收到的是：${item}`);
    out[unit] = (out[unit] || 0) + v;
  }
  return out;
}

/**
 * 行测四个训练模块的课时比例。
 * 有诊断数据时：三成按题量，七成按“离目标档还能提的分”（和 diagnose 的“可挽回”同一个算法）。
 * 有 --focus 时按手动比例；都没有时按题量乘经验基数。
 */
function moduleShares(units, baseline, focus, tier) {
  const train = units.filter((u) => TRAIN.includes(u.unit));
  const totalQ = train.reduce((a, u) => a + u.total, 0);
  const q = Object.fromEntries(train.map((u) => [u.unit, u.total / totalQ]));
  let raw;
  let source = "base";
  if (focus && Object.keys(focus).length) {
    raw = Object.fromEntries(train.map((u) => [u.unit, focus[u.unit] || 0]));
    source = "focus";
  } else {
    const p = {};
    for (const u of train) {
      const b = baseline && baseline[u.unit];
      if (!b || !b.attempted) continue;
      const cov = u.info.coverage || 1;
      const targetCorrect = u.total * cov * (TIERS[tier][u.unit] ?? 0.7);
      const correct = b.partial ? b.correct : (b.correct / b.attempted) * u.total * cov;
      p[u.unit] = Math.max(0, targetCorrect - correct) * u.w * u.info.tractability;
    }
    const sum = Object.values(p).reduce((a, b) => a + b, 0);
    if (sum > 0) {
      raw = Object.fromEntries(train.map((u) => [u.unit, 0.3 * q[u.unit] + (0.7 * (p[u.unit] || 0)) / sum]));
      source = "baseline";
    } else raw = Object.fromEntries(train.map((u) => [u.unit, q[u.unit] * u.info.base]));
  }
  const sum = Object.values(raw).reduce((a, b) => a + b, 0) || 1;
  return { shares: Object.fromEntries(train.map((u) => [u.unit, raw[u.unit] / sum])), source };
}

function main() {
  const start = args.start ? parseDate(args.start) : new Date();
  if (args.start && !start) die(`--start 要写成 YYYY-MM-DD，收到的是：${args.start}`);
  const exam = args.exam ? parseDate(args.exam) : null;
  if (!exam) die("必须给考试日期：--exam YYYY-MM-DD（日期还没公布的，先用预计日期，定了再重跑）");
  const days = diffDays(start, exam);
  if (days <= 0) die(`考试日期 ${fmtDate(exam)} 不晚于开始日期 ${fmtDate(start)}，没有可规划的时间。`);

  // 每天学几小时
  const hasWW = args.weekday !== undefined || args.weekend !== undefined;
  if (hasWW && (!args.weekday || !args.weekend)) die("--weekday 和 --weekend 要一起给，例如 --weekday 2 --weekend 7");
  if (hasWW && (args.daily !== undefined || args.hours !== undefined || args.rest !== undefined)) die("--weekday/--weekend 不能和 --daily、--hours、--rest 混用。");
  const rest = num(args.rest, "--rest（每周休息几天）", { min: 0, max: 6, fallback: 1 });
  let hoursOn;
  let timeDesc;
  if (hasWW) {
    const wd = num(args.weekday, "--weekday", { min: 0, max: 16 });
    const we = num(args.weekend, "--weekend", { min: 0, max: 16 });
    hoursOn = (d) => (d.getDay() === 0 || d.getDay() === 6 ? we : wd);
    timeDesc = `工作日每天 ${wd} 小时，周末每天 ${we} 小时`;
  } else if (args.hours !== undefined) {
    const h = num(args.hours, "--hours（每周总时长）", { min: 1, max: 112 });
    hoursOn = () => h / 7;
    timeDesc = `每周 ${h} 小时`;
  } else {
    const per = num(args.daily, "--daily（每个学习日的小时数）", { min: 0.5, max: 16, fallback: 3 });
    // 休息日落在周末：先休周日，再休周六，还不够就接着休周五、周四……
    const restWeekday = (wd) => (rest >= 1 && wd === 0) || (rest >= 2 && wd === 6) || (rest >= 3 && wd >= 8 - rest && wd <= 5);
    hoursOn = (date) => (restWeekday(date.getDay()) ? 0 : per);
    timeDesc = `每个学习日 ${per} 小时，每周休息 ${rest} 天`;
  }

  const shenlunShare = num(args.shenlun, "--shenlun（申论占比，百分比）", { min: 5, max: 80, fallback: 35 }) / 100;
  const dailyMem = num(args["daily-mem"], "--daily-mem（每天政治常识的分钟数）", { min: 0, max: 120, fallback: 30 });
  const tier = num(args.target, "--target（60、70 或 80）", { min: 0, max: 100, fallback: 70 });
  if (!TIERS[tier]) die(`--target 只支持 60、70、80，收到的是：${tier}`);
  const paper = buildPaper({ paper: args.paper || "guokao-dishi", custom: args.custom, minutes: args.minutes, name: args.name });
  const units = analysisUnits(paper, { collapse: true });
  const hasPolitics = units.some((u) => u.unit === "政治");
  const memName = hasPolitics ? "政治理论＋常识时政" : "常识时政";
  const baseline = args.baseline ? readBaseline(String(args.baseline)) : null;
  const focus = args.focus ? parseFocus(args.focus) : null;
  const { shares, source } = moduleShares(units, baseline, focus, tier);
  const byUnit = Object.fromEntries(units.map((u) => [u.unit, u]));

  // 按天排，再按 7 天一周分组
  const dayHours = [];
  for (let i = 0; i < days; i++) dayHours.push(hoursOn(addDays(start, i), i));
  const weeks = [];
  for (let w = 0; w * 7 < days; w++) {
    const from = addDays(start, w * 7);
    const to = addDays(start, Math.min(w * 7 + 6, days - 1));
    const hs = dayHours.slice(w * 7, w * 7 + 7);
    weeks.push({ index: w + 1, from, to, hours: hs.reduce((a, b) => a + b, 0), studyDays: hs.filter((h) => h > 0).length });
  }
  const plan = phasePlan(weeks.length);
  let w = 0;
  for (const p of plan) {
    for (let k = 0; k < p.weeks; k++) if (weeks[w]) weeks[w++].phase = p.phase;
  }
  for (const wk of weeks.slice(w)) wk.phase = "调整";

  // 每周的课时分配
  const rank = Object.entries(shares).sort((a, b) => b[1] - a[1]).map(([m]) => m);
  for (const wk of weeks) {
    const perDay = wk.studyDays ? wk.hours / wk.studyDays : 0;
    const mem = Math.min(perDay, dailyMem / 60) * wk.studyDays;
    const restH = wk.hours - mem;
    const shenlun = restH * shenlunShare;
    const xingce = restH - shenlun;
    wk.alloc = { mem, shenlun, xingce, ...Object.fromEntries(TRAIN.map((m) => [m, xingce * shares[m]])) };
    wk.focus = weekFocus(wk, rank);
  }

  const totalH = weeks.reduce((a, wk) => a + wk.hours, 0);
  const sumAlloc = (k) => weeks.reduce((a, wk) => a + wk.alloc[k], 0);
  const milestone = [];
  let acc = 0;
  for (const p of plan) {
    acc += p.weeks;
    const last = weeks[Math.min(acc, weeks.length) - 1];
    milestone.push({ phase: p.phase, date: last ? last.to : null, goal: PHASE[p.phase].goal });
  }

  // 每日模板：取一个标准学习日
  const stdPerDay = dayHours.filter((h) => h > 0).sort((a, b) => a - b)[Math.floor((dayHours.filter((h) => h > 0).length - 1) / 2)] || 0; // 中位数
  const stdMem = Math.min(stdPerDay, dailyMem / 60);
  const stdRest = stdPerDay - stdMem;
  const stdShenlun = Math.max(stdRest * shenlunShare, 0);
  const stdXingce = Math.max(stdRest - stdShenlun, 0);
  const daily = [
    { block: memName, hours: stdMem, how: "碎片时间也行：背一个专题，配 10–20 道题；时政看官方来源的当日要点" },
    { block: "行测·当天主攻模块", hours: stdXingce * 0.6, how: "按本周主攻模块学方法或限时刷一组题" },
    { block: "行测·错题复盘", hours: stdXingce * 0.25, how: "重做错题本里到期的题（1、3、7 天），说清当时错在哪" },
    { block: "行测·其他模块保温", hours: stdXingce * 0.15, how: "轮换做一组题，保持手感" },
    { block: "申论", hours: stdShenlun, how: "按阶段任务：小题、大作文或整卷；写完必须对照批改" },
  ];

  const result = {
    generated: today(),
    name: String(args.name || `${fmtDate(exam)} 的考试备考`),
    start: fmtDate(start),
    exam: fmtDate(exam),
    examWeekday: `周${WEEKDAY_CN[exam.getDay()]}`,
    days,
    weeks: weeks.length,
    studyDays: dayHours.filter((h) => h > 0).length,
    totalHours: r1(totalH),
    timeModel: timeDesc,
    paper: { id: paper.id, name: paper.name, questions: paperTotal(paper), minutes: paper.minutes, verified: paper.verified },
    shenlunShare,
    dailyMemMin: dailyMem,
    shares,
    shareSource: { base: "没有诊断数据，按题量和经验基数分", baseline: `按诊断结果对 ${tier} 分档的差距倾斜`, focus: "按手动给的比例" }[source],
    target: tier,
    baseline: baseline
      ? Object.fromEntries(
          Object.entries(baseline).map(([k, v]) => [label(k), v.partial ? `${pct(v.correct / v.attempted)}（${v.correct}/${v.attempted}）` : pct(v.correct / v.attempted)]),
        )
      : null,
    totals: { mem: r1(sumAlloc("mem")), shenlun: r1(sumAlloc("shenlun")), xingce: r1(sumAlloc("xingce")), ...Object.fromEntries(TRAIN.map((m) => [m, r1(sumAlloc(m))])) },
    phases: plan.map((p) => ({ phase: p.phase, weeks: p.weeks, goal: PHASE[p.phase].goal, xingce: PHASE[p.phase].xingce, shenlun: PHASE[p.phase].shenlun, mock: PHASE[p.phase].mock })),
    schedule: weeks.map((wk) => ({
      week: wk.index,
      from: fmtDate(wk.from),
      to: fmtDate(wk.to),
      phase: wk.phase,
      hours: r1(wk.hours),
      studyDays: wk.studyDays,
      alloc: Object.fromEntries(Object.entries(wk.alloc).map(([k, v]) => [k, r1(v)])),
      focus: wk.focus,
    })),
    milestones: milestone.map((m) => ({ ...m, date: m.date ? fmtDate(m.date) : null })),
    daily: daily.map((d) => ({ ...d, hours: r1(d.hours) })),
    dailyTotal: r1(stdPerDay),
  };
  const md = render(result);
  if (args.out) writeText(String(args.out), md + "\n");
  if (args.json) console.log(JSON.stringify(result, null, 2));
  else if (!args.out) console.log(md);
  if (args.out) console.log(`已写入：${args.out}`);
}

function weekFocus(wk, rank) {
  const first = wk.index === 1;
  const [a, b] = rank;
  if (wk.phase === "基础") {
    const m = label(BASE_CYCLE[(wk.index - 1) % BASE_CYCLE.length]);
    return first ? `先限时做一套整卷摸底，记下各模块的对题数和用时，跑一次诊断；然后从${m}开始过方法` : `主攻${m}：方法加同考点专项，不限时，求做对；错题当天进错题本`;
  }
  if (wk.phase === "强化") return wk.index % 2 ? `主攻${label(a)}：限时专项加错题重做；1 套行测整卷，1 组申论小题加 1 篇大作文` : `主攻${label(b)}：限时专项加错题重做；1 套行测整卷，1 组申论小题加 1 篇大作文`;
  if (wk.phase === "冲刺") return "2 套行测整卷加 1 套申论整卷，逐套复盘；错题本二刷";
  return "半天保手感加错题回顾；作息调到考试时间；证件、考点、住宿安排好";
}

function render(r) {
  const mmdd = (iso) => iso.slice(5).replace("-", "/");
  const out = [`# 备考规划：${r.name}`, ""];
  out.push(`**考试日期**：${r.exam}（${r.examWeekday}）　**开始**：${r.start}　**剩余**：${r.days} 天，约 ${r.weeks} 周，其中可学 ${r.studyDays} 天`);
  out.push(`**时间投入**：${r.timeModel}，合计约 ${r.totalHours} 小时　**卷型**：${r.paper.name}（${r.paper.questions} 题）`);
  out.push(`**课时去向**：行测 ${r.totals.xingce} 小时（${TRAIN.map((m) => `${label(m)} ${r.totals[m]}`).join("，")}），申论 ${r.totals.shenlun} 小时，政治常识时政 ${r.totals.mem} 小时`);
  out.push(`**行测课时比例**：${Object.entries(r.shares).map(([m, s]) => `${label(m)} ${pct(s)}`).join("，")}（${r.shareSource}）`);
  if (r.baseline) out.push(`**诊断依据**：${Object.entries(r.baseline).map(([m, a]) => `${m} ${a}`).join("，")}`, "");
  else out.push("", "");

  out.push("## 一、阶段划分");
  let fromWeek = 1;
  out.push(
    mdTable(
      ["阶段", "周次", "阶段目标"],
      r.phases.map((p) => {
        const toWeek = fromWeek + p.weeks - 1;
        const row = [p.phase, p.weeks ? (toWeek > fromWeek ? `第 ${fromWeek}–${toWeek} 周` : `第 ${fromWeek} 周`) : "—", p.goal];
        fromWeek += p.weeks;
        return row;
      }),
    ),
  );
  out.push("");
  for (const p of r.phases) {
    if (!p.weeks) continue;
    out.push(""); // 小标签前面留空行，免得被当成上一条列表的续行
    out.push(`**${p.phase}**`);
    out.push(`- 行测：${p.xingce}`);
    out.push(`- 申论：${p.shenlun}`);
    out.push(`- 模考：${p.mock}`);
  }
  out.push("");
  out.push("## 二、每周安排（单位：小时）");
  // 周期很长时周表只列前 12 周，免得一份文件几十页；完整的逐周安排用 --json 取。
  const shown = r.schedule.length > 26 ? r.schedule.slice(0, 12) : r.schedule;
  out.push(
    mdTable(
      ["周次", "日期", "阶段", "可学", ...TRAIN.map(label), "申论", "政治常识", "本周重点"],
      shown.map((wk) => [wk.week, `${mmdd(wk.from)}–${mmdd(wk.to)}`, wk.phase, wk.hours, ...TRAIN.map((m) => wk.alloc[m]), wk.alloc.shenlun, wk.alloc.mem, wk.focus]),
    ),
  );
  if (shown.length < r.schedule.length) {
    out.push("");
    out.push(`之后各周的课时分配与上面相同，“本周重点”随阶段变化（见第一节的阶段任务）；共 ${r.schedule.length} 周，完整周表用 --json 取。`);
  }
  out.push("");
  out.push("## 三、每日模板");
  out.push(`以一个 ${r.dailyTotal} 小时的学习日为例（时间不够时先保行测主攻和错题复盘，申论改隔天写）：`, "");
  out.push(mdTable(["内容", "时长", "怎么做"], r.daily.map((d) => [d.block, `${d.hours} 小时`, d.how])));
  out.push("");
  out.push("## 四、里程碑");
  out.push(mdTable(["到这一天", "阶段", "检查什么"], r.milestones.map((m) => [m.date ? `${mmdd(m.date)}` : "考前", `${m.phase}结束`, m.goal])));
  out.push("");
  out.push("## 说明");
  out.push(`- 生成日期 ${r.generated}。考试日期没公布的，按预计日期排，定了以后用实际日期重跑。`);
  out.push("- 阶段比例、课时去向都是备考经验的归纳，不是官方标准；每周重点只是骨架，具体做什么题、看哪一节方法，在执行时按错题本调整。");
  out.push("- 每周行测整卷、申论写作要落到具体的时间段；连续两周没完成的，把总时长下调到能坚持的水平。");
  if (r.weeks > 40) out.push(`- 离考试还有 ${r.weeks} 周，周期很长：前期不必按表上的强度学，先定一个能长期坚持的每周时长，考前 5 个月再按本表的强度执行。`);
  if (!r.paper.verified) out.push("- 卷型是自定义的，课时比例按你给的题量计算。");
  return out.join("\n");
}

// ---------- 入口（放在文件末尾，上面的常量都已初始化） ----------

const args = parseArgs();
if (args.help) {
  console.log(HELP);
  process.exit(0);
}
try {
  main();
} catch (e) {
  die(e.code ? e.message : `脚本出错：${e.message}`);
}
