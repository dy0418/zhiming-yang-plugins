#!/usr/bin/env node
// 报考日历：考试节点倒排、多场考试冲突检查、通用时间线。零依赖，需要 Node.js 18 及以上。
//
//   node exam-calendar.mjs preset guokao2027            看内置的 2027 国考节点
//   node exam-calendar.mjs plan --exam guokao2027 [--out <markdown>] [--today YYYY-MM-DD]
//                                       [--extra "面试,2027-03-15" --extra "体检,2027-02-20"]
//   node exam-calendar.mjs conflicts --events <events.json>   多场考试同日/间隔检查
//   node exam-calendar.mjs timeline --events <events.json> [--out <markdown>]
//
// 内置节点只覆盖 2027 国考（出处见 references/process-timeline.md）；省考、事业单位的
// 日期必须由当年公告提供，放进 events.json 使用。今天的日期默认取系统时间。

import { die, fmtDate, mdTable, parseDate, parseArgs, readJson, addDays, diffDays, today, WEEKDAY_CN, writeText } from "./lib/cli.mjs";
import { GUOKAO_2027 } from "./lib/presets.mjs";

const USAGE = `node exam-calendar.mjs preset guokao2027
node exam-calendar.mjs plan --exam guokao2027 [--out <markdown>] [--today YYYY-MM-DD] [--extra "名称,日期" ...]
node exam-calendar.mjs conflicts --events <events.json>
node exam-calendar.mjs timeline --events <events.json> [--out <markdown>]`;

const args = parseArgs(process.argv.slice(2));
const cmd = args._[0];
if (!cmd || args.help) die(USAGE, cmd ? 0 : 1);

const nowDate = args.today ? parseDate(String(args.today)) || die(`--today 格式应是 YYYY-MM-DD，收到：${args.today}`) : parseDate(today());

/** "2026-10-24 18:00" / "2026-11-01" / "2027-01"（月份级预计） → { date, time, partial } */
function splitDateTime(s) {
  let m = /^(\d{4}-\d{1,2}-\d{1,2})(?:\s+(\d{1,2}:\d{2}))?$/.exec(String(s).trim());
  if (m) {
    const date = parseDate(m[1]);
    return date ? { date, time: m[2] || "", partial: false } : null;
  }
  m = /^(\d{4}-\d{1,2})$/.exec(String(s).trim());
  if (m) {
    const date = parseDate(`${m[1]}-01`);
    return date ? { date, time: "", partial: true } : null;
  }
  return null;
}

function milestonesFromPreset(preset, extra) {
  const items = [
    ["注册认证开始", preset.registerStartClerk, "8:00 起可注册；通过电子社保卡实名实人认证，认证未完成无法提交报考申请"],
    ["报名与提交申请开始", preset.registerStart, "每次只能选报 1 个职位"],
    ["注册认证截止", preset.registerAuthEnd, "认证截止后无法注册，也无法提交申请"],
    ["报名与提交申请截止", preset.registerEnd, "此后未通过审查的不能改报；截止前未通过审查的可改报（不可再报原职位）；通过审查后不能再改报"],
    ["资格审查截止", preset.reviewEnd, "招录机关对报名进行集中审查，一般报名次日起 2 日内提出意见"],
    ["查报名序号", preset.seqNoFrom, "报名确认和打印准考证要用"],
    ["报名确认与缴费开始", preset.confirmStart, ""],
    ["报名确认与缴费截止", preset.confirmEnd, "逾期未确认缴费视为自动放弃报考资格"],
    ["打印准考证开始", preset.ticketStart, "0:00 起可打印"],
    ["专业科目/外语笔试", preset.writtenSpecial, "8个非通用语、金融监管、证监会、公安人民警察职位；14:00—16:00"],
    ["公共科目笔试", preset.written, "行测 9:00—11:00；申论 14:00—17:00"],
    ["笔试成绩公布（预计）", preset.scoreTime, "2027年1月，具体时间另行通知；合格分数线同日公布"],
    ["面试截止（预计）", preset.interviewBy, "面试一般在 2027 年 3 月底前，由各招录机关组织，看面试公告"],
  ];
  return [...items, ...extra].map(([name, date, note]) => ({ name, date: String(date), note: note || "" }));
}

const examLabel = { guokao2027: GUOKAO_2027.label };

function renderPlan(list, now) {
  const rows = [];
  const sorted = [...list].sort((a, b) => a.date.localeCompare(b.date));
  for (const item of sorted) {
    const d = splitDateTime(item.date);
    if (!d) die(`日期格式不对：${item.name} → ${item.date}`);
    const days = diffDays(now, d.date);
    const wd = `周${WEEKDAY_CN[d.date.getDay()]}`;
    const when = `${item.date} ${wd}${d.time ? " " + d.time : ""}`;
    const countdown = d.partial ? "预计" : days >= 0 ? `还有 ${days} 天` : `已过 ${-days} 天`;
    rows.push([countdown, item.name, when, item.note]);
  }
  return rows;
}

if (cmd === "preset") {
  const key = args._[1];
  if (key !== "guokao2027") die(`内置预设只有 guokao2027；省考、事业单位日期从当年公告取，放进 events.json 用 timeline 输出`);
  console.log(`${GUOKAO_2027.label}　专题网站 ${GUOKAO_2027.topicSite}`);
  console.log(mdTable(["节点", "时间"], milestonesFromPreset(GUOKAO_2027, []).map((m) => [m.name, `${m.date}${m.note ? "（" + m.note + "）" : ""}`])));
  process.exit(0);
}

if (cmd === "plan") {
  const key = args.exam ? String(args.exam) : "guokao2027";
  if (key !== "guokao2027") die("plan 目前只支持内置的 guokao2027；其他考试用 timeline/events.json");
  const extra = [];
  for (const raw of [].concat(args.extra || [])) {
    const m = /^(.+?)[,,]\s*(\d{4}-\d{1,2}-\d{1,2})$/.exec(String(raw));
    if (!m) die(`--extra 格式是 "名称,YYYY-MM-DD"，收到：${raw}`);
    if (!parseDate(m[2])) die(`--extra 日期无效：${raw}`);
    extra.push([m[1].trim(), m[2], "自加节点"]);
  }
  const list = milestonesFromPreset(GUOKAO_2027, extra);
  console.log(`报考日历　${examLabel[key]}　今天是 ${fmtDate(nowDate)}`);
  console.log(mdTable(["倒计时", "节点", "时间", "说明"], renderPlan(list, nowDate)));
  // 报名决策窗口（经验建议，官方无此要求）
  const regEnd = splitDateTime(GUOKAO_2027.registerEnd).date;
  const daysToRegEnd = diffDays(nowDate, regEnd);
  console.log("");
  console.log("报名决策窗口（建议，非官方要求）：");
  if (daysToRegEnd < 0) console.log("- 报名已截止。");
  else if (daysToRegEnd <= 2) console.log(`- 距报名截止只剩 ${daysToRegEnd} 天：立即提交，别再等报名人数更新；此时改报窗口随时会关。`);
  else {
    const suggest = addDays(regEnd, -2);
    console.log(`- 最迟 ${fmtDate(suggest)} 前提交报考申请（截止前留出 1-2 天，万一退回补充资料或要改报还有余地）。`);
    console.log("- 提交后盯审查结果：一般报名次日起 2 日内出意见；「退回补充资料」要在报名截止前补齐并重新提交职位，否则招录机关看不到你的信息（报考指南）。");
    console.log("- 报名人数统计可在专题网站看；人数只是参考，最后两天常会集中涌入。");
  }
  if (args.out) console.log(`已写出：${writeText(String(args.out), `# 报考日历（${examLabel[key]}）\n\n` + mdTable(["倒计时", "节点", "时间", "说明"], renderPlan(list, nowDate)) + "\n")}`);
  process.exit(0);
}

function readEvents(path) {
  const data = readJson(path);
  if (!Array.isArray(data)) die("events.json 应是数组：[{ name, date, kind?, note? }]");
  return data.map((e, i) => {
    if (!e.name || !splitDateTime(e.date)) die(`第 ${i + 1} 个事件缺 name 或 date 格式不对：${JSON.stringify(e)}`);
    return { name: String(e.name), date: String(e.date), kind: String(e.kind || "考试"), note: String(e.note || "") };
  });
}

if (cmd === "conflicts") {
  if (!args.events) die("需要 --events <events.json>");
  const events = readEvents(String(args.events)).sort((a, b) => a.date.localeCompare(b.date));
  const problems = [];
  for (let i = 0; i < events.length; i++) {
    for (let j = i + 1; j < events.length; j++) {
      const a = splitDateTime(events[i].date).date;
      const b = splitDateTime(events[j].date).date;
      const gap = diffDays(a, b);
      if (gap === 0) problems.push(`同日冲突：${events[i].name} 和 ${events[j].name} 都在 ${events[i].date}——只能选一场（除非其中一场是当天的不同时段且你确定来得及，公告明说考试开始 15 分钟后禁止入场）`);
      else if (gap > 0 && gap < 7 && events[i].kind === "考试" && events[j].kind === "考试") problems.push(`间隔过近：${events[i].name}（${events[i].date}）和 ${events[j].name}（${events[j].date}）只隔 ${gap} 天，两场笔试的备考互挤，报之前想清楚主次`);
    }
  }
  console.log(`冲突检查　${events.length} 个事件`);
  console.log(mdTable(["日期", "星期", "类型", "名称", "说明"], events.map((e) => {
    const d = splitDateTime(e.date).date;
    return [e.date, `周${WEEKDAY_CN[d.getDay()]}`, e.kind, e.name, e.note];
  })));
  if (problems.length) {
    console.log("\n发现的问题：");
    for (const p of problems) console.log(`- ${p}`);
  } else console.log("\n没有同日冲突和 7 天内的笔试扎堆。");
  process.exit(0);
}

if (cmd === "timeline") {
  if (!args.events) die("需要 --events <events.json>");
  const events = readEvents(String(args.events));
  console.log(`时间线　今天是 ${fmtDate(nowDate)}`);
  console.log(mdTable(["倒计时", "日期", "星期", "类型", "名称", "说明"], renderPlan(events.map((e) => ({ name: e.name, date: e.date, note: e.note })), nowDate)));
  if (args.out) console.log(`已写出：${writeText(String(args.out), `# 报考时间线\n\n` + mdTable(["倒计时", "日期", "星期", "类型", "名称", "说明"], renderPlan(events, nowDate)) + "\n")}`);
  process.exit(0);
}

die(USAGE);
