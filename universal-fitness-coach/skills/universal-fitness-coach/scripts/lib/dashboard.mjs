// 进度看板：一个不依赖任何外部资源的单文件网页，图表用内联 SVG 画，不执行脚本。
import { addDays, dayDiff, fmt, fmtDate, isoWeek, parseDate, today } from "./util.mjs";
import { e1rmSeries, seriesOf, weekStats, weekSeries } from "./analytics.mjs";

const esc = (text) =>
  String(text ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

const r1 = (value) => Math.round(value * 10) / 10;
const shortDate = (date) => String(date).slice(5);
const percent = (value) => (value === null || value === undefined ? "—" : `${Math.round(value * 100)}%`);
const thousands = (value) => Math.round(value).toLocaleString("zh-CN");

const COLOR = { done: "#0f766e", partial: "#5eead4", line: "#2563eb", average: "#f59e0b", planned: "#111827" };
const INTENSITY_COLORS = { 很低: "#d1fae5", 低: "#6ee7b7", 中等: "#0ea5e9", 高: "#f97316", 极高: "#dc2626", 未标注: "#cbd5e1" };
const PALETTE = ["#0f766e", "#2563eb", "#d97706", "#7c3aed", "#db2777", "#65a30d", "#0891b2", "#b45309", "#4b5563"];
const TICKS = 4;
const SIZE = { width: 640, height: 250 };
const PAD = { top: 14, right: 14, bottom: 30, left: 48 };

/** 取一个「好看的」步长（1、2、2.5、5 乘以 10 的整数次幂），不小于 value。 */
function niceStep(value) {
  const power = 10 ** Math.floor(Math.log10(Math.max(value, 1e-9)));
  const scaled = value / power;
  const step = scaled <= 1 ? 1 : scaled <= 2 ? 2 : scaled <= 2.5 ? 2.5 : scaled <= 5 ? 5 : 10;
  return step * power;
}

/** 纵轴：从 0 到 top，每 step 一格。y 是数值到纵坐标的换算。 */
function grid(top, step, y, format, width) {
  const parts = [];
  for (let tick = 0; tick * step <= top + 1e-9; tick++) {
    const value = tick * step;
    const at = r1(y(value));
    parts.push(`<line x1="${PAD.left}" x2="${width - PAD.right}" y1="${at}" y2="${at}" stroke="#e5e7eb"/>`);
    parts.push(`<text class="tick" x="${PAD.left - 8}" y="${at + 4}" text-anchor="end">${format(value)}</text>`);
  }
  return parts;
}

function stackedBars({ labels, series, markers, format, short, title }) {
  const { width, height } = SIZE;
  const plotH = height - PAD.top - PAD.bottom;
  const plotW = width - PAD.left - PAD.right;
  const totals = labels.map((_, i) => series.reduce((sum, item) => sum + (item.values[i] || 0), 0));
  const peak = Math.max(1, ...totals, ...(markers ?? [])) * 1.05;
  const step = niceStep(peak / TICKS);
  const top = step * Math.max(1, Math.ceil(peak / step));
  const y = (value) => PAD.top + plotH - (value / top) * plotH;
  const parts = grid(top, step, y, format, width);
  const slot = plotW / Math.max(1, labels.length);
  const barW = Math.min(48, slot * 0.55);
  parts.push(`<line x1="${PAD.left}" x2="${width - PAD.right}" y1="${r1(y(0))}" y2="${r1(y(0))}" stroke="#9ca3af"/>`);
  labels.forEach((label, i) => {
    const x = PAD.left + slot * i + (slot - barW) / 2;
    let base = y(0);
    for (const item of series) {
      const value = item.values[i] || 0;
      if (!(value > 0)) continue;
      const barHeight = (value / top) * plotH;
      base -= barHeight;
      parts.push(
        `<rect x="${r1(x)}" y="${r1(base)}" width="${r1(barW)}" height="${r1(barHeight)}" fill="${item.color}"><title>${esc(label)}：${esc(item.name)} ${esc(format(value))}</title></rect>`
      );
    }
    if (markers && markers[i] > 0) {
      const at = r1(y(markers[i]));
      parts.push(
        `<line x1="${r1(x - 4)}" x2="${r1(x + barW + 4)}" y1="${at}" y2="${at}" stroke="${COLOR.planned}" stroke-width="2"><title>${esc(label)}：计划 ${markers[i]} 次</title></line>`
      );
    }
    parts.push(
      `<text class="tick" x="${r1(PAD.left + slot * i + slot / 2)}" y="${height - 9}" text-anchor="middle">${esc(short(label))}</text>`
    );
  });
  return `<svg viewBox="0 0 ${width} ${height}" role="img" aria-label="${esc(title)}">${parts.join("")}</svg>`;
}

function lineChart({ series, formatY, title, origin }) {
  const { width, height } = SIZE;
  const plotH = height - PAD.top - PAD.bottom;
  const plotW = width - PAD.left - PAD.right;
  const points = series.flatMap((item) => item.points);
  if (!points.length) return "";
  const labelOf = (day) => shortDate(fmtDate(addDays(parseDate(origin), day)));
  const values = points.map((point) => point.value);
  const low = Math.min(...values);
  const high = Math.max(...values);
  const margin = Math.max(high - low, Math.abs(high) * 0.04, 0.5) * 0.2;
  const yMin = low - margin;
  const yMax = high + margin;
  const dayMin = Math.min(...points.map((point) => point.day));
  const dayMax = Math.max(...points.map((point) => point.day));
  const x = (day) => PAD.left + ((day - dayMin) / Math.max(1, dayMax - dayMin)) * (plotW - 40);
  const y = (value) => PAD.top + plotH - ((value - yMin) / (yMax - yMin)) * plotH;
  const parts = [];
  const step = niceStep((yMax - yMin) / TICKS);
  for (let value = Math.ceil(yMin / step) * step; value <= yMax + 1e-9; value += step) {
    const at = r1(y(value));
    parts.push(`<line x1="${PAD.left}" x2="${width - PAD.right}" y1="${at}" y2="${at}" stroke="#e5e7eb"/>`);
    parts.push(`<text class="tick" x="${PAD.left - 8}" y="${at + 4}" text-anchor="end">${formatY(value)}</text>`);
  }
  for (const day of [dayMin, Math.round((dayMin + dayMax) / 2), dayMax]) {
    parts.push(`<text class="tick" x="${r1(x(day))}" y="${height - 9}" text-anchor="middle">${esc(labelOf(day))}</text>`);
  }
  for (const item of series) {
    if (item.points.length > 1) {
      const path = item.points.map((point) => `${r1(x(point.day))},${r1(y(point.value))}`).join(" ");
      parts.push(`<polyline points="${path}" fill="none" stroke="${item.color}" stroke-width="2.5" stroke-linejoin="round"/>`);
    }
    for (const point of item.points) {
      parts.push(
        `<circle cx="${r1(x(point.day))}" cy="${r1(y(point.value))}" r="3.5" fill="${item.color}" stroke="#fff" stroke-width="1.5"><title>${esc(point.date)}：${esc(item.name)} ${esc(fmt(point.value, item.digits ?? 1))}</title></circle>`
      );
    }
  }
  return `<svg viewBox="0 0 ${width} ${height}" role="img" aria-label="${esc(title)}">${parts.join("")}</svg>`;
}

function legend(items) {
  return `<div class="legend">${items.map((item) => `<span><i style="background:${item.color}"></i>${esc(item.name)}</span>`).join("")}</div>`;
}

const empty = (text) => `<div class="empty">${esc(text)}</div>`;

const tile = (label, value, sub) =>
  `<div class="kpi"><div class="label">${esc(label)}</div><div class="value">${esc(value)}</div><div class="sub">${sub ?? ""}</div></div>`;

const table = (headers, rows) =>
  `<div class="table-wrap"><table><thead><tr>${headers.map((header) => `<th>${esc(header)}</th>`).join("")}</tr></thead><tbody>${rows
    .map((row) => `<tr>${row.map((cellText) => `<td>${cellText}</td>`).join("")}</tr>`)
    .join("")}</tbody></table></div>`;

const bestText = (best) => (best ? `${fmt(best.weight, 1)} 千克 × ${best.reps} 次` : "—");

export function buildDashboard({ profile, plan, logs, checkins, tests, week, asOf = today() }) {
  const stats = weekStats({ profile, plan, logs, checkins, tests, week, asOf });
  // 图从计划开始或第一条记录的那一周画起，至少 4 周、至多 12 周，避免大片空白。
  const anchors = [];
  if (plan) anchors.push(isoWeek(parseDate(plan.start)));
  const firstLog = logs.map((entry) => String(entry.date ?? "")).filter(Boolean).sort()[0];
  if (firstLog) anchors.push(isoWeek(parseDate(firstLog)));
  const firstWeek = anchors.sort((a, b) => a.monday - b.monday)[0] ?? isoWeek(addDays(week.sunday, -27));
  const count = Math.min(12, Math.max(4, Math.round(dayDiff(firstWeek.monday, week.monday) / 7) + 1));
  const weeks = weekSeries({ profile, plan, logs, endSunday: week.sunday, count, asOf });
  const planned4 = weeks.slice(-4).reduce((sum, item) => sum + item.planned, 0);
  const hit4 = weeks.slice(-4).reduce((sum, item) => sum + item.hit, 0);
  const weights = seriesOf(checkins, "weight").slice(-40);
  const anchorDate = weights[0]?.date;
  const toPoint = (item, value, digits) => ({ date: item.date, day: dayDiff(parseDate(anchorDate), parseDate(item.date)), value, digits });
  const averages = weights.map((_, i) => {
    const window = weights.slice(Math.max(0, i - 2), i + 1);
    return toPoint(weights[i], window.reduce((sum, point) => sum + point.value, 0) / window.length, 1);
  });
  const lifts = e1rmSeries(logs).slice(0, 4);
  const liftSeries = lifts.map((lift, i) => ({
    name: lift.exercise,
    color: PALETTE[i],
    digits: 1,
    points: lift.points.map((point) => ({
      date: point.date,
      day: dayDiff(parseDate(lifts[0].points[0].date), parseDate(point.date)),
      value: point.e1rm,
      digits: 1,
    })),
  }));
  const intensityNames = ["很低", "低", "中等", "高", "极高", "未标注"].filter((name) =>
    weeks.some((item) => item.cardio[name] > 0)
  );
  const patternNames = [...new Set(weeks.flatMap((item) => Object.keys(item.patterns)))].slice(0, 9);
  const records = stats.records.filter((record) => record.bestE1rm).sort((a, b) => b.bestE1rm.e1rm - a.bestE1rm.e1rm).slice(0, 10);
  const recentCheckins = [...checkins]
    .filter((item) => item && typeof item.date === "string")
    .sort((a, b) => a.date.localeCompare(b.date))
    .slice(-8)
    .reverse();
  const trend = stats.body.slopePerWeek;
  const id = profile?.id ?? "";
  const weekIndex = stats.planDays[0]?.weekIndex ?? null;

  const charts = [];
  const weekSpan = weeks.length >= 12 ? "近 12 周" : `近 ${weeks.length} 周`;
  charts.push(
    `<section class="card wide"><h2>每周课次（${weekSpan}）</h2><div class="chart">${stackedBars({
      labels: weeks.map((item) => item.label),
      short: (label) => label.replace(/^\d{4}-/, ""),
      series: [
        { name: "完成", color: COLOR.done, values: weeks.map((item) => item.done) },
        { name: "部分完成", color: COLOR.partial, values: weeks.map((item) => item.partial) },
      ],
      markers: weeks.map((item) => item.planned),
      format: (value) => `${Math.round(value)} 次`,
      title: "每周课次",
    })}</div>${legend([
      { name: "完成", color: COLOR.done },
      { name: "部分完成", color: COLOR.partial },
      { name: "计划课次（短横线）", color: COLOR.planned },
    ])}</section>`
  );
  charts.push(
    `<section class="card"><h2>有氧时长（按强度）</h2><div class="chart">${intensityNames.length ? stackedBars({
      labels: weeks.map((item) => item.label),
      short: (label) => label.replace(/^\d{4}-/, ""),
      series: intensityNames.map((name) => ({ name, color: INTENSITY_COLORS[name], values: weeks.map((item) => item.cardio[name] || 0) })),
      format: (value) => `${Math.round(value)} 分钟`,
      title: "每周有氧时长",
    }) : ""}</div>${intensityNames.length ? legend(intensityNames.map((name) => ({ name, color: INTENSITY_COLORS[name] }))) : empty("还没有有氧记录")}</section>`
  );
  charts.push(
    `<section class="card"><h2>力量有效组数（按动作分组）</h2><div class="chart">${patternNames.length ? stackedBars({
      labels: weeks.map((item) => item.label),
      short: (label) => label.replace(/^\d{4}-/, ""),
      series: patternNames.map((name, i) => ({ name, color: PALETTE[i], values: weeks.map((item) => item.patterns[name] || 0) })),
      format: (value) => `${Math.round(value)} 组`,
      title: "每周力量有效组数",
    }) : ""}</div>${patternNames.length ? legend(patternNames.map((name, i) => ({ name, color: PALETTE[i] }))) : empty("还没有力量训练记录")}</section>`
  );
  const weightChart = weights.length
    ? lineChart({
        series: [
          { name: "体重", color: COLOR.line, digits: 1, points: weights.map((item) => toPoint(item, item.value, 1)) },
          { name: "近 3 次平均", color: COLOR.average, digits: 1, points: averages },
        ],
        formatY: (value) => fmt(value, 1),
        origin: anchorDate,
        title: "体重变化",
      })
    : "";
  charts.push(
    `<section class="card"><h2>体重（千克）</h2><div class="chart">${weightChart}</div>${
      weights.length
        ? legend([
            { name: "每次称重", color: COLOR.line },
            { name: "近 3 次平均", color: COLOR.average },
          ])
        : empty("还没有体重记录")
    }</section>`
  );
  const liftChart = liftSeries.length ? lineChart({ series: liftSeries, formatY: (value) => fmt(value, 0), origin: lifts[0].points[0].date, title: "关键动作推算 1RM" }) : "";
  charts.push(
    `<section class="card"><h2>关键动作推算 1RM（千克）</h2><div class="chart">${liftChart}</div>${
      liftSeries.length ? legend(liftSeries) : empty("同一个动作至少练满 3 次后显示趋势")
    }</section>`
  );

  const banners = [];
  if (!plan) banners.push(`<div class="banner">还没有安装计划。先出计划，再开始跟踪。</div>`);
  if (!logs.length) banners.push(`<div class="banner">还没有训练记录。练完后用 log 命令记录，这里才会有内容。</div>`);

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(profile?.name ? `${profile.name}的训练进度看板` : "训练进度看板")}</title>
<style>
* { box-sizing: border-box; }
body { margin: 0; background: #f6f7f9; color: #111827; font: 15px/1.6 -apple-system, "PingFang SC", "Microsoft YaHei", "Segoe UI", system-ui, sans-serif; }
.wrap { max-width: 1120px; margin: 0 auto; padding: 28px 20px 48px; }
h1 { font-size: 26px; margin: 0 0 4px; }
h2 { font-size: 16px; margin: 0 0 12px; }
.meta { color: #6b7280; font-size: 14px; }
.chips { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 12px; }
.chip { background: #eef2f7; border-radius: 999px; padding: 3px 12px; font-size: 13px; }
.kpis { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 12px; margin: 20px 0; }
.kpi, .card { background: #fff; border: 1px solid #e5e7eb; border-radius: 16px; }
.kpi { padding: 14px 16px; }
.kpi .label { font-size: 13px; color: #6b7280; }
.kpi .value { font-size: 26px; font-weight: 700; font-variant-numeric: tabular-nums; }
.kpi .sub { font-size: 13px; color: #6b7280; min-height: 1.4em; }
.grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(460px, 100%), 1fr)); gap: 16px; }
.card { padding: 18px; min-width: 0; }
.card.wide { grid-column: 1 / -1; }
.chart { overflow-x: auto; }
.chart svg { display: block; width: 100%; min-width: 420px; height: auto; }
.tick { font-size: 12px; fill: #6b7280; }
.legend { display: flex; flex-wrap: wrap; gap: 6px 14px; font-size: 13px; color: #6b7280; margin-top: 10px; }
.legend i { display: inline-block; width: 10px; height: 10px; border-radius: 3px; margin-right: 6px; vertical-align: -1px; }
.table-wrap { overflow-x: auto; }
table { width: 100%; border-collapse: collapse; font-size: 14px; }
th, td { padding: 8px; border-bottom: 1px solid #eef0f3; text-align: left; white-space: nowrap; }
th { color: #6b7280; font-weight: 600; font-size: 13px; }
td:first-child { white-space: normal; overflow-wrap: anywhere; min-width: 6.5em; }
.num { text-align: right; font-variant-numeric: tabular-nums; }
.banner { background: #fffbeb; border: 1px solid #fde68a; border-radius: 12px; padding: 12px 16px; margin: 16px 0; }
.flags { margin: 0; padding-left: 20px; }
.flags li { margin: 6px 0; }
.tag { display: inline-block; font-size: 12px; border-radius: 6px; padding: 0 8px; margin-right: 8px; background: #e5e7eb; color: #374151; }
.tag.warn { background: #fee2e2; color: #991b1b; }
.empty { color: #9ca3af; font-size: 14px; padding: 48px 0; text-align: center; }
footer { color: #9ca3af; font-size: 13px; margin-top: 28px; }
section { margin-bottom: 0; }
@media (max-width: 480px) { .wrap { padding: 18px 12px 32px; } h1 { font-size: 22px; } .kpi { padding: 12px 14px; } .kpi .value { font-size: 22px; } }
@media print { body { background: #fff; } .card, .kpi, .banner { break-inside: avoid; } .wrap { padding: 0; } }
</style>
</head>
<body>
<div class="wrap">
<header>
<h1>${esc(profile?.name ? `${profile.name}的训练进度看板` : "训练进度看板")}</h1>
<div class="meta">${esc(profile?.goal ? `目标：${profile.goal}` : "还没有写目标")}${stats.finished ? "" : ` · 本周截至 ${shortDate(stats.cutoff)}`}</div>
<div class="chips">
${plan ? `<span class="chip">计划：${esc(plan.title)}（第 ${plan.version ?? 1} 版）</span>` : ""}
${weekIndex !== null ? `<span class="chip">周期第 ${weekIndex} 周 / 共 ${plan.weeks} 周</span>` : ""}
<span class="chip">${esc(week.label)}</span>
<span class="chip">连续达标 ${stats.streak} 周</span>
<span class="chip">生成于 ${fmtDate(asOf)}</span>
</div>
</header>
${banners.join("")}
<div class="kpis">
${tile(stats.finished ? "本周完成课次" : "本周已完成", `${stats.done} / ${stats.planned}`, `计划 ${stats.planned} 次${stats.partial ? `；另有部分完成 ${stats.partial} 次` : ""}${stats.extra ? `；加练 ${stats.extra} 次` : ""}${stats.upcoming ? `；${stats.upcoming} 次还没到` : ""}`)}
${tile("本周有氧", `${stats.cardio.minutes} 分钟`, stats.cardio.distanceKm ? `距离 ${fmt(stats.cardio.distanceKm, 1)} 千米` : "")}
${tile("本周力量训练量", thousands(stats.tonnage), `上周 ${thousands(stats.previousTonnage)}`)}
${tile("近 4 周依从率", planned4 ? percent(hit4 / planned4) : "—", planned4 ? `计划 ${planned4} 次` : "这 4 周没有计划")}
${tile("体重", stats.body.latest ? `${fmt(stats.body.latest.value, 1)} 千克` : "—", trend !== null && trend !== undefined ? `近 4 周每周 ${trend > 0 ? "+" : ""}${fmt(trend, 2)} 千克` : "还没有体重记录")}
${tile("个人纪录", `${records.length} 项`, `本周刷新 ${stats.newRecords.length} 项`)}
</div>
<div class="grid">
${charts.join("")}
<section class="card wide"><h2>本周力量明细</h2>${stats.strength.length ? table(
  ["动作", "组数", "总次数", "训练量", "最好一组", "推算 1RM"],
  stats.strength.slice(0, 12).map((rec) => [
    esc(rec.exercise),
    `<span class="num">${rec.sets}</span>`,
    `<span class="num">${rec.reps}</span>`,
    `<span class="num">${thousands(rec.tonnage)}</span>`,
    esc(bestText(rec.best)),
    esc(rec.best?.e1rm ? `${fmt(rec.best.e1rm, 1)} 千克` : "—"),
  ])
) : empty("本周还没有力量训练记录")}</section>
<section class="card"><h2>个人纪录（按推算 1RM）</h2>${records.length ? table(
  ["动作", "推算 1RM", "最大重量", "最近一次"],
  records.map((rec) => [esc(rec.exercise), esc(`${fmt(rec.bestE1rm.e1rm, 1)} 千克`), esc(bestText(rec.bestWeight)), esc(rec.lastDate)])
) : empty("还没有推算 1RM 的记录")}</section>
<section class="card"><h2>近期打卡</h2>${recentCheckins.length ? table(
  ["日期", "体重", "腰围", "体脂", "睡眠", "安静心率", "酸痛"],
  recentCheckins.map((item) => [
    esc(item.date),
    esc(item.weight ?? "—"),
    esc(item.waist ?? "—"),
    esc(item.bodyFat ?? "—"),
    esc(item.sleepHours ?? "—"),
    esc(item.restingHr ?? "—"),
    esc(item.soreness ?? "—"),
  ])
) : empty("还没有身体打卡")}</section>
<section class="card"><h2>体能测试</h2>${stats.tests.length ? table(
  ["项目", "最近一次", "上一次", "变化"],
  stats.tests.map((test) => {
    const delta = test.previous && test.latest ? test.latest.value - test.previous.value : null;
    return [
      esc(test.metric),
      esc(test.latest ? `${test.latest.value} ${test.unit}（${shortDate(test.latest.date)}）` : "—"),
      esc(test.previous ? `${test.previous.value} ${test.unit}` : "—"),
      esc(delta === null ? "—" : `${delta > 0 ? "+" : ""}${fmt(delta, Number.isInteger(delta) ? 0 : 1)}`),
    ];
  })
) : empty("还没有体能测试成绩")}</section>
<section class="card wide"><h2>提示</h2>${
    stats.flags.length
      ? `<ul class="flags">${stats.flags.map((flag) => `<li><span class="tag${flag.level === "注意" ? " warn" : ""}">${esc(flag.level)}</span>${esc(flag.text)}</li>`).join("")}</ul>`
      : empty("没有触发提示")
  }</section>
</div>
<footer>数据目录：fitness/profiles/${esc(id)}/ · 统计由脚本计算，提示是规则判断，不构成医疗建议。推算 1RM 只采用 12 次及以下的组。</footer>
</div>
</body>
</html>
`;
}
