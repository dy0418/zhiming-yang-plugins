#!/usr/bin/env node
// 智驾指标统计：接管/退出、事故、里程。零依赖，Node.js ≥ 18。
//
//   node metrics.mjs analyze <events.csv> [--md <输出.md>] [--baseline <每亿公里基准数>]
//   node metrics.mjs estimate --mpi <目标MPI> --speed <平均时速> [--hours <日运营小时>] [--fleet <车队规模>]
//
// events.csv 列：date,mileage_km,event_type,severity,note
//   mileage_km：该记录对应的行驶里程（可为 0，如接管行只计事件）
//   event_type：takeover（人工接管）/ disengage（系统退出）/ mrc（最小风险动作）/ collision（碰撞）等
//   severity：对 collision 行填写 S1-S4（轻到致命），其他行可留空
// 口径写进报告：只统计你给的 CSV，样本不足时明确说不足。
// 退出码：0 成功；1 用法错误；2 输入错误。

import { parseArgs, fail, usage, saveMd, mdTable } from "./lib/cli.mjs";
import { readCsv } from "./lib/csv.mjs";

// Wilson 分数区间（95%）。n 太小时返回 null 上限提示。
function wilson(k, n, z = 1.96) {
  if (n <= 0) return { lo: null, hi: null };
  const p = k / n;
  const denom = 1 + (z * z) / n;
  const center = p + (z * z) / (2 * n);
  const spread = z * Math.sqrt((p * (1 - p) + (z * z) / (4 * n)) / n);
  return { lo: Math.max(0, (center - spread) / denom), hi: Math.min(1, (center + spread) / denom) };
}

function per100(k, n) {
  if (!n) return { point: null, lo: null, hi: null };
  const point = (k / n) * 100;
  const w = wilson(k, n);
  return { point, lo: w.lo === null ? null : w.lo * 100, hi: w.hi === null ? null : w.hi * 100 };
}

function fmt(v, digits = 2) {
  return v === null || v === undefined ? "样本不足" : v.toFixed(digits);
}

const HELP = `智驾指标统计（metrics.mjs）

用法：
  node metrics.mjs analyze <events.csv> [--md <输出.md>] [--baseline <每亿公里碰撞基准数>]
  node metrics.mjs estimate --mpi <目标MPI> --speed <平均时速> [--hours <日运营小时>] [--fleet <车队规模>]

events.csv 列：date,mileage_km,event_type,severity,note
口径：MPI=每千公里接管数；接管间隔=平均每接管之间里程；碰撞率=每百万公里。`;

const { pos, flags } = parseArgs(process.argv.slice(2));
const cmd = pos[0];

if (!cmd || flags.help) {
  usage(HELP);
  process.exit(0);
}

if (cmd === "analyze") {
  const file = pos[1];
  if (!file) fail("用法：metrics.mjs analyze <events.csv>", 1);
  let rows;
  try {
    rows = readCsv(file);
  } catch (e) {
    fail("读不到 " + file + "：" + e.message, 2);
  }
  if (!rows.length) fail("CSV 没有数据行。列：date,mileage_km,event_type,severity,note", 1);

  let totalKm = 0;
  const counts = {};
  const sevCounts = {};
  const days = new Set();
  for (const r of rows) {
    const km = Number(r.mileage_km || 0);
    if (!(km >= 0)) fail("mileage_km 必须是非负数：" + JSON.stringify(r), 2);
    totalKm += km;
    const t = (r.event_type || "").trim();
    if (t) counts[t] = (counts[t] || 0) + 1;
    else if (!(km > 0)) fail("第 " + (rows.indexOf(r) + 1) + " 行 event_type 和 mileage_km 都为空，无法处理", 2);
    if ((r.severity || "").trim()) sevCounts[r.severity.trim()] = (sevCounts[r.severity.trim()] || 0) + 1;
    if ((r.date || "").trim()) days.add(r.date.trim());
  }

  const nTakeover = counts.takeover || 0;
  const nDisengage = counts.disengage || 0;
  const nMrc = counts.mrc || 0;
  const nColl = counts.collision || 0;

  const mpi = per100(nTakeover, totalKm) ; // 每 100 公里
  const mpi1000 = mpi.point === null ? { point: null, lo: null, hi: null } : { point: mpi.point * 10, lo: mpi.lo === null ? null : mpi.lo * 10, hi: mpi.hi === null ? null : mpi.hi * 10 };
  const gap = nTakeover > 0 ? totalKm / nTakeover : null;
  const coll = per100(nColl, totalKm); // 每 100 公里
  const collM = coll.point === null ? { point: null, lo: null, hi: null } : { point: coll.point * 10000, lo: coll.lo === null ? null : coll.lo * 10000, hi: coll.hi === null ? null : coll.hi * 10000 };

  const summary = [
    "## 口径",
    "",
    "- 里程合计 " + totalKm.toFixed(1) + " km（" + days.size + " 个有日期的记录日）；事件按 event_type 原样计数。",
    "- MPI = 每 1000 公里接管数；接管间隔 = 里程 / 接管次数；碰撞率 = 每百万公里碰撞次数。",
    "- 置信区间用 Wilson 95%；样本小的时候区间很宽，不要当点估计用。",
  ].join("\n");

  const table = mdTable(
    ["指标", "点估计", "95% 区间下限", "95% 区间上限"],
    [
      ["MPI（每千公里接管）", fmt(mpi1000.point, 3), fmt(mpi1000.lo, 3), fmt(mpi1000.hi, 3)],
      ["接管间隔（公里/次）", gap === null ? "无接管" : gap.toFixed(1), "-", "-"],
      ["系统退出（次/千公里）", mpi1000.point === null ? "样本不足" : fmt(((nDisengage || 0) / totalKm) * 1000, 3), "-", "-"],
      ["最小风险动作 MRC（次/千公里）", totalKm > 0 ? ((nMrc || 0) / totalKm * 1000).toFixed(3) : "样本不足", "-", "-"],
      ["碰撞率（每百万公里）", fmt(collM.point, 2), fmt(collM.lo, 2), fmt(collM.hi, 2)],
    ]
  );

  const bodyParts = [summary, "", "## 指标", "", table, "", "## 事件计数", ""];
  bodyParts.push(mdTable(["event_type", "次数"], Object.entries(counts).map(([k, v]) => [k, String(v)]).sort((a, b) => b[1] - a[1])));
  if (Object.keys(sevCounts).length) {
    bodyParts.push("", "碰撞严重度分布：" + Object.entries(sevCounts).map(([k, v]) => k + "×" + v).join("，"));
  }
  const advice = [];
  if (totalKm < 1000) advice.push("里程低于 1000 km，任何率值都不具备统计意义，只能作为过程记录。");
  if (nColl === 0 && totalKm < 100000) advice.push("零碰撞 + 里程不足 10 万公里：不能得出「比人开得安全」，需按上限看（" + fmt(collM.hi, 1) + " 每百万公里 95% 上限）。");
  if (nTakeover < 30) advice.push("接管样本少于 30 次，MPI 的区间会非常宽，扩区/发布决策建议继续积累。");
  if (flags.baseline) {
    const base = Number(flags.baseline);
    if (!(base > 0)) fail("--baseline 要写每亿公里碰撞数的正数（人类驾驶基线，如 3.1〔转〕）", 1);
    const ratePer100M = collM.point === null ? null : collM.point * 100;
    bodyParts.push("", "## 与基线对比（基线为外部输入，需自行核数）", "");
    bodyParts.push("- 基线 " + base + " 次每亿公里 = " + (base / 100).toFixed(2) + " 次每百万公里；本车队点估计 " + (ratePer100M === null ? "样本不足" : ratePer100M.toFixed(2)) + " 每百万公里" + (ratePer100M !== null ? (ratePer100M < base / 100 ? "，低于基线（样本足够时才可下结论）" : "，不低于基线") : "") + "。");
  }
  bodyParts.push("", "## 判断提示", "", ...(advice.length ? advice.map((a) => "- " + a) : ["- 样本量充足，可结合分区/分场景拆分后重跑（把 CSV 按场景切片再 analyze）。"]));

  if (flags.md) {
    saveMd(flags.md, "智驾车队指标报告", bodyParts.join("\n"), { 输入: file, 里程: totalKm.toFixed(1) + " km" });
    console.log("已写出 " + flags.md);
  }
  console.log(table);
  console.log("");
  console.log(advice.join(" "));
  process.exit(0);
}

if (cmd === "estimate") {
  const mpi = Number(flags.mpi);
  const speed = Number(flags.speed);
  const hours = Number(flags.hours || 8);
  const fleet = Number(flags.fleet || 1);
  if (!(mpi > 0) || !(speed > 0)) fail("用法：metrics.mjs estimate --mpi <目标MPI(次/千公里)> --speed <平均时速> [--hours 8] [--fleet 1]", 1);
  const kmPerDay = speed * hours * fleet;
  const takeoversPerDay = (kmPerDay / 1000) * mpi;
  const kmPer1kInterventions = 1000 / mpi;
  console.log("口径：MPI " + mpi + " 次/千公里，平均时速 " + speed + " km/h，日运营 " + hours + " h，车队 " + fleet + " 台。");
  console.log("单台日里程：" + (speed * hours).toFixed(0) + " km；车队日里程：" + kmPerDay.toFixed(0) + " km。");
  console.log("预期日接管次数（车队）：" + takeoversPerDay.toFixed(1) + " 次。");
  console.log("每 " + kmPer1kInterventions.toFixed(0) + " 公里发生 1 次接管；单台跑 " + kmPer1kInterventions.toFixed(0) + " km 才有一次，验证期注意样本积累速度。");
  const daysFor100 = Math.ceil((100 * kmPer1kInterventions) / kmPerDay);
  console.log("要积累 100 次接管样本，需要约 " + daysFor100 + " 个运营日（当前车队与时长）。");
  process.exit(0);
}

usage(HELP);
process.exit(1);
