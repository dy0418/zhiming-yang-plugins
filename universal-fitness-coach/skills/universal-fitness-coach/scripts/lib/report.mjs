// 周报和本周统计：把 analytics 的结果写成 Markdown。数字全部由脚本计算，教练点评通过 note 传进来。
import { addDays, fmt, fmtDate, isoWeek, mdTable, parseDate, today, weekdayName } from "./util.mjs";
import { adherence, tonnageOf, weekStats, weekTotals } from "./analytics.mjs";

const STATUS_TEXT = { 完成: "已完成", 部分完成: "部分完成", 取消: "已取消", 自行训练: "加练" };
const RECOVERY_NAMES = { sleepHours: "睡眠（小时）", restingHr: "安静心率", soreness: "肌肉酸痛", stress: "压力", energy: "精力", steps: "步数" };
const percent = (value) => (value === null || value === undefined ? "—" : `${Math.round(value * 100)}%`);
const signed = (value, digits = 1) => (value === null || value === undefined ? "—" : `${value > 0 ? "+" : ""}${fmt(value, digits)}`);
const shortDate = (date) => String(date).slice(5);

function sessionCount(totals) {
  return `${totals.done} 次${totals.partial ? `，另有部分完成 ${totals.partial} 次` : ""}${totals.extra ? `，加练 ${totals.extra} 次` : ""}`;
}

function bestSetText(best) {
  if (!best) return "—";
  const body = `${fmt(best.weight, 1)} 千克 × ${best.reps} 次`;
  return best.rpe === null || best.rpe === undefined ? body : `${body}，自觉用力 ${best.rpe}`;
}

const describe = (entries) =>
  entries
    .map((entry) => {
      const bits = [STATUS_TEXT[entry.status] ?? entry.status ?? "已完成"];
      if (entry.minutes) bits.push(`${entry.minutes} 分钟`);
      if (entry.rpe !== undefined && entry.rpe !== null) bits.push(`自觉用力 ${entry.rpe}`);
      return bits.join("，");
    })
    .join("；");

/** 安排与完成：一行一天。计划外的加练排在后面。 */
function scheduleRows(stats, logs) {
  const byDate = new Map();
  for (const entry of logs) {
    if (entry.date < stats.from || entry.date > stats.to) continue;
    byDate.set(entry.date, [...(byDate.get(entry.date) ?? []), entry]);
  }
  const rows = [];
  for (const day of stats.planDays) {
    const entries = byDate.get(day.date) ?? [];
    const record = entries.length ? describe(entries) : day.date <= stats.cutoff ? "未记录" : "还没到";
    rows.push([`${shortDate(day.date)} ${weekdayName(parseDate(day.date))}`, day.sessions.map((session) => session.name).join("、"), record]);
    byDate.delete(day.date);
  }
  for (const [date, entries] of [...byDate.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    rows.push([`${shortDate(date)} ${weekdayName(parseDate(date))}`, "没有安排", describe(entries)]);
  }
  return rows;
}

function strengthRows(stats, limit) {
  return stats.strength.slice(0, limit).map((rec) => [
    rec.exercise,
    `${rec.sets}`,
    `${rec.reps}`,
    Math.round(rec.tonnage).toLocaleString("zh-CN"),
    bestSetText(rec.best),
    rec.best?.e1rm ? `${fmt(rec.best.e1rm, 1)} 千克` : "—",
    rec.rpeCount ? fmt(rec.rpeSum / rec.rpeCount, 1) : "—",
  ]);
}

function bodyLines(stats) {
  const body = stats.body;
  const lines = [];
  if (body.latest) {
    lines.push(`- 体重：最近一次 ${fmt(body.latest.value, 1)} 千克（${shortDate(body.latest.date)}）。`);
    if (body.meanWeek !== null && body.meanBefore !== null) {
      lines.push(`- 本周平均 ${fmt(body.meanWeek, 1)} 千克，上周平均 ${fmt(body.meanBefore, 1)} 千克（${signed(body.meanWeek - body.meanBefore, 1)} 千克）。`);
    }
    if (body.slopePerWeek !== null) lines.push(`- 近四周趋势：每周 ${signed(body.slopePerWeek, 2)} 千克（${body.points4w} 次称重）。`);
    if (body.changeSinceFirst !== null) {
      lines.push(`- 自首次记录（${shortDate(body.first.date)}，${fmt(body.first.value, 1)} 千克）以来 ${signed(body.changeSinceFirst, 1)} 千克。`);
    }
  } else lines.push("- 体重：还没有记录。");
  if (body.waistLatest) {
    const first = body.waistFirst && body.waistFirst !== body.waistLatest ? `，首次记录 ${body.waistFirst.value} 厘米` : "";
    lines.push(`- 腰围：最近一次 ${body.waistLatest.value} 厘米（${shortDate(body.waistLatest.date)}）${first}。`);
  }
  return lines;
}

function recoveryRows(stats) {
  const reference = {
    sleepHours: "成人建议 7 小时以上",
    restingHr: stats.restingBaseline !== null && stats.restingBaseline !== undefined ? `之前四周平均 ${stats.restingBaseline}` : "和自己平时的水平比",
    soreness: "0 到 10",
    stress: "0 到 10",
    energy: "0 到 10",
    steps: "",
  };
  return Object.entries(stats.recovery)
    .filter(([, info]) => info.count)
    .map(([field, info]) => [RECOVERY_NAMES[field], field === "steps" ? String(Math.round(info.mean)) : fmt(info.mean, 1), `${info.count} 次`, reference[field]]);
}

function testRows(stats) {
  return stats.tests.map((test) => {
    const unit = test.unit ?? "";
    return [
      test.metric,
      test.latest ? `${test.latest.value} ${unit}（${shortDate(test.latest.date)}）` : "—",
      test.previous ? `${test.previous.value} ${unit}（${shortDate(test.previous.date)}）` : "—",
      test.previous && test.latest ? signed(test.latest.value - test.previous.value, Number.isInteger(test.latest.value - test.previous.value) ? 0 : 1) : "—",
    ];
  });
}

function painLines(stats) {
  return stats.pain.map((event) => `${shortDate(event.date)}「${event.location}」${event.level}/10${event.note ? `：${event.note}` : ""}`);
}

/** 完整周报。note 是教练写的点评与下周安排，可以为空。 */
export function buildReport({ profile, plan, logs, checkins, tests, week, asOf = today(), note = "" }) {
  const stats = weekStats({ profile, plan, logs, checkins, tests, week, asOf });
  const previous = weekTotals(plan, logs, isoWeek(addDays(week.monday, -7)), { asOf });
  const previousAdherence = adherence(previous);
  const id = profile?.id ?? "";
  const who = profile?.name ? `${profile.name}（${id}）` : id;
  const version = plan?.version ? `（第 ${plan.version} 版）` : "";
  const out = [
    `# 训练周报：${who} · ${week.label}`,
    "",
    `> 周期：${shortDate(stats.from)} 至 ${shortDate(stats.to)}${stats.finished ? "" : `（截至 ${shortDate(stats.cutoff)}，本周还没结束）`}。${
      plan ? `计划「${plan.title}」${version}。` : "目前没有计划。"
    }`,
    "",
    "## 一、概况",
    "",
    mdTable(
      ["指标", "本周", "上周"],
      [
        ["完成课次", sessionCount(stats), sessionCount(previous)],
        ["计划课次", `${stats.planned} 次${stats.upcoming ? `，另有 ${stats.upcoming} 次还没到` : ""}`, `${previous.planned} 次`],
        ["依从率", percent(stats.adherence), percent(previousAdherence)],
        ["训练时长", `${stats.minutes} 分钟`, `${Math.round(previous.minutes)} 分钟`],
        ["力量训练量（重量 × 次数）", stats.tonnage.toLocaleString("zh-CN"), tonnageOf(previous).toLocaleString("zh-CN")],
        ["有氧时长", `${stats.cardio.minutes} 分钟`, `${stats.cardio.previousMinutes} 分钟`],
        ["取消", `${stats.cancelled} 次`, `${previous.cancelled} 次`],
        ["连续达标", `${stats.streak} 周`, ""],
      ]
    ),
    "",
    "## 二、安排与完成",
    "",
  ];
  const schedule = scheduleRows(stats, logs);
  out.push(schedule.length ? mdTable(["日期", "安排", "记录"], schedule) : "这一周既没有安排，也没有记录。");

  out.push("", "## 三、力量训练明细", "");
  if (stats.strength.length) {
    out.push(mdTable(["动作", "组数", "总次数", "训练量", "最好一组", "推算 1RM", "平均自觉用力"], strengthRows(stats, 14)));
    if (stats.strength.length > 14) out.push("", `另有 ${stats.strength.length - 14} 个动作没有列出。`);
    const patterns = Object.entries(stats.patterns);
    if (patterns.length) out.push("", "各组有效组数：" + patterns.map(([pattern, sets]) => `${pattern} ${sets} 组`).join("，") + "。");
  } else out.push("本周没有力量训练的记录。");

  out.push("", "## 四、个人纪录", "");
  if (stats.newRecords.length) {
    out.push(
      "本周刷新了推算 1RM 的最好成绩：",
      "",
      mdTable(
        ["动作", "推算 1RM", "对应的一组", "日期"],
        stats.newRecords.map((rec) => [
          rec.exercise,
          `${fmt(rec.bestE1rm.e1rm, 1)} 千克`,
          `${fmt(rec.bestE1rm.weight, 1)} 千克 × ${rec.bestE1rm.reps} 次`,
          rec.bestE1rm.date,
        ])
      )
    );
  } else out.push("本周没有刷新个人纪录。");
  const notable = stats.records.filter((rec) => rec.bestE1rm).sort((a, b) => b.bestE1rm.e1rm - a.bestE1rm.e1rm).slice(0, 8);
  if (notable.length) {
    out.push(
      "",
      mdTable(
        ["动作", "历史最好推算 1RM", "最大重量", "训练次数"],
        notable.map((rec) => [
          rec.exercise,
          `${fmt(rec.bestE1rm.e1rm, 1)} 千克`,
          rec.bestWeight ? `${fmt(rec.bestWeight.weight, 1)} 千克 × ${rec.bestWeight.reps} 次` : "—",
          `${rec.sessions} 次`,
        ])
      )
    );
  }

  out.push("", "## 五、有氧", "");
  const intensity = Object.entries(stats.cardio.byIntensity);
  if (intensity.length) {
    out.push(mdTable(["强度", "时长"], intensity.map(([name, minutes]) => [name, `${Math.round(minutes)} 分钟`])));
    if (stats.cardio.distanceKm) out.push("", `距离合计 ${fmt(stats.cardio.distanceKm, 1)} 千米。`);
  } else out.push("本周没有有氧的记录。");

  out.push("", "## 六、身体指标", "", ...bodyLines(stats));
  out.push("", "## 七、恢复与疼痛", "");
  const recovery = recoveryRows(stats);
  out.push(recovery.length ? mdTable(["指标", "本周平均", "记录次数", "参考"], recovery) : "本周没有恢复类的打卡。");
  const pain = painLines(stats);
  if (pain.length) out.push("", "近两周的疼痛记录：", "", ...pain.map((line) => `- ${line}`));
  else out.push("", "近两周的训练记录里没有疼痛。");

  out.push("", "## 八、体能测试", "");
  const testTable = testRows(stats);
  out.push(testTable.length ? mdTable(["项目", "最近一次", "上一次", "变化"], testTable) : "还没有体能测试的成绩。");

  out.push("", "## 九、提示", "");
  if (stats.flags.length) out.push(...stats.flags.map((flag, i) => `${i + 1}. 【${flag.level}】${flag.text}`));
  else out.push("没有触发提示。");

  if (note.trim()) out.push("", "## 十、教练点评与下周安排", "", note.trim());
  out.push("", "---", "", `> 数据目录：fitness/profiles/${id}/。统计由脚本计算，提示是规则判断；教练点评由人撰写。生成于 ${fmtDate(today())}。`);
  return out.join("\n");
}

/** 精简版：status 命令的输出。 */
export function renderStatus(stats, id = "", logs = []) {
  const out = [
    `## 本周统计：${id} · ${stats.week}`,
    "",
    `> ${shortDate(stats.from)} 至 ${shortDate(stats.to)}${stats.finished ? "" : `（截至 ${shortDate(stats.cutoff)}，本周还没结束）`}。依从率：安排日完成的课记 1、部分完成记 0.5，除以到今天为止该练的课数。`,
    "",
    "**概况**",
    "",
    mdTable(
      ["指标", "本周"],
      [
        ["完成课次", sessionCount(stats)],
        ["计划课次", `${stats.planned} 次${stats.upcoming ? `，另有 ${stats.upcoming} 次还没到` : ""}`],
        ["依从率", percent(stats.adherence)],
        ["连续达标", `${stats.streak} 周`],
        ["训练时长", `${stats.minutes} 分钟`],
        ["力量训练量", stats.tonnage.toLocaleString("zh-CN")],
        ["有氧时长", `${stats.cardio.minutes} 分钟${stats.cardio.distanceKm ? `，${fmt(stats.cardio.distanceKm, 1)} 千米` : ""}`],
        ["取消", `${stats.cancelled} 次`],
      ]
    ),
    "",
    "**安排与完成**",
    "",
  ];
  const schedule = scheduleRows(stats, logs);
  out.push(schedule.length ? schedule.map((row) => `- ${row[0]}：${row[1]}，${row[2]}`).join("\n") : "这一周没有安排，也没有记录。");
  out.push("", "**力量训练（训练量最高的 5 个动作）**", "");
  out.push(stats.strength.length ? mdTable(["动作", "组数", "训练量", "最好一组", "推算 1RM"], strengthRows(stats, 5).map((row) => [row[0], row[1], row[3], row[4], row[5]])) : "本周没有力量训练的记录。");
  out.push("", "**身体与恢复**", "", ...bodyLines(stats));
  const recovery = recoveryRows(stats);
  if (recovery.length) out.push(...recovery.map((row) => `- ${row[0]}：本周平均 ${row[1]}（${row[2]}）。`));
  const pain = painLines(stats);
  if (pain.length) out.push(...pain.map((line) => `- 疼痛：${line}`));
  out.push("", "**提示**", "");
  if (stats.flags.length) out.push(...stats.flags.map((flag, i) => `${i + 1}. 【${flag.level}】${flag.text}`));
  else out.push("没有触发提示。");
  out.push("", "完整周报用 report 命令生成，图表用 dashboard 命令更新。");
  return out.join("\n");
}
