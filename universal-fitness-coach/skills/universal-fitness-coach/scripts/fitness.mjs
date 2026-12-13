// 全能健身教练的训练跟踪脚本：建档评估、计划校验、记录、今日训练、统计、个人纪录、周报、进度看板。
// 零依赖，不联网。用法见 node fitness.mjs help。数据格式见 references/tracking-model.md。
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import {
  Fail,
  addDays,
  csv,
  fail,
  fmt,
  fmtDate,
  isoWeek,
  mdTable,
  num,
  parseDate,
  readInputJson,
  readJsonlFile,
  today,
  weekdayName,
  weekFromLabel,
  writeTextFile,
} from "./lib/util.mjs";
import {
  FILES,
  appendRecord,
  checkId,
  dataRoot,
  dirOf,
  hasProfile,
  listProfiles,
  needProfile,
  readCheckins,
  readLogs,
  readPlan,
  readProfile,
  readTests,
  removeRecord,
  writeJson,
} from "./lib/store.mjs";
import { assessProfile, estimate1rm, loadTargets } from "./lib/assess.mjs";
import { renderAssessment } from "./lib/render-assess.mjs";
import { exerciseKey, parseReps, validatePlan } from "./lib/coaching.mjs";
import { normalizeCheckin, normalizeLog, normalizeTest } from "./lib/records.mjs";
import { bestOfTheDay, historyOf, lastPerformance, nextSession, planPosition, suggest } from "./lib/progress.mjs";
import { e1rmSeries, hrContext, personalRecords, weekStats } from "./lib/analytics.mjs";
import { buildReport, renderStatus } from "./lib/report.mjs";
import { buildDashboard } from "./lib/dashboard.mjs";

const DEFAULT_ID = "me";
const KINDS = { log: FILES.log, checkin: FILES.checkin, test: FILES.test, 训练记录: FILES.log, 打卡: FILES.checkin, 测试: FILES.test };
const KIND_NAMES = { [FILES.log]: "训练记录", [FILES.checkin]: "打卡记录", [FILES.test]: "测试记录" };

const HELP = `全能健身教练 · 训练跟踪脚本

用法：node fitness.mjs <命令> [参数] [选项]
数据目录：<工作区>/fitness/profiles/<档案编号>/（工作区按 --root、CLAUDE_PROJECT_DIR、当前目录的顺序确定）

命令
  init <编号> [选项]            建档或更新档案，并给出评估（身体指标、心率区间、能量与蛋白质参考、开始前的提示）
  assess [选项]                 只算不存：快速评估，或推算 1RM（--rm-weight 60 --rm-reps 5）
  profile <编号> [选项]         更新已有档案并重新评估
  plan <编号> <计划.json>       校验并安装计划，旧版本自动归档到 plans/
  log <编号> <记录.json>        追加训练记录（文件可以是一个对象，或由对象组成的数组）
  checkin <编号> <打卡.json>    追加身体与恢复打卡
  test <编号> <测试.json>       追加体能测试成绩
  today <编号> [--date 日期]    该练什么：计划、上次成绩、这次的建议负荷
  status <编号> [--week 2026-W50]   本周统计
  pr <编号>                     个人纪录
  report <编号> [--week 周] [--out 文件] [--note-file 点评.md]   生成周报
  dashboard <编号> [--out 文件] 生成进度看板（单个 HTML 文件）
  entries <编号> [--kind log|checkin|test] [--last 10]   列出记录和序号
  delete <编号> <log|checkin|test> <序号>   删除一条记录
  check <编号>                  校验这个档案的全部数据文件
  list                          列出所有档案
  help                          显示这份说明

建档与更新用的选项
  --name 姓名   --age 年龄   --birth-date 1990-05-01   --sex 男|女   --height 175   --weight 70   --waist 82   --hip 98
  --rhr 安静心率   --bp 132/84   --sleep 7.5   --goal 减脂   --experience 新手|初级|中级|高级
  --days 每周几天   --minutes 每次几分钟   --activity 活动系数（不给则按天数估）
  --equipment 哑铃,弹力带   --venue 家里|健身房|户外   --populations 久坐办公族,老年人
  --conditions 高血压,糖尿病   --medications 氨氯地平   --injuries 右膝术后   --dislikes 跑步
  --target-weight 目标体重   --clearance yes|no（医生是否已许可）

通用选项
  --root 工作区目录   --json 输出 JSON   --force 允许写入重复的记录
环境变量 FITNESS_TODAY=2026-12-13 可以把「今天」指定成别的日期（测试和演示用）
`;

const OPTIONS = {
  root: { type: "string" },
  json: { type: "boolean" },
  help: { type: "boolean", short: "h" },
  force: { type: "boolean" },
  name: { type: "string" },
  age: { type: "string" },
  "birth-date": { type: "string" },
  sex: { type: "string" },
  height: { type: "string" },
  weight: { type: "string" },
  waist: { type: "string" },
  hip: { type: "string" },
  rhr: { type: "string" },
  bp: { type: "string" },
  sleep: { type: "string" },
  goal: { type: "string" },
  experience: { type: "string" },
  days: { type: "string" },
  minutes: { type: "string" },
  activity: { type: "string" },
  equipment: { type: "string" },
  venue: { type: "string" },
  populations: { type: "string" },
  conditions: { type: "string" },
  medications: { type: "string" },
  injuries: { type: "string" },
  dislikes: { type: "string" },
  clearance: { type: "string" },
  "target-weight": { type: "string" },
  date: { type: "string" },
  week: { type: "string" },
  out: { type: "string" },
  "note-file": { type: "string" },
  "rm-weight": { type: "string" },
  "rm-reps": { type: "string" },
  kind: { type: "string" },
  last: { type: "string" },
};

// 数字类的档案字段：[字段, 选项, 中文名, 下限, 上限]
const NUMERIC_FIELDS = [
  ["age", "age", "年龄", 0, 120],
  ["heightCm", "height", "身高", 40, 250],
  ["weightKg", "weight", "体重", 2, 500],
  ["waistCm", "waist", "腰围", 30, 250],
  ["hipCm", "hip", "臀围", 30, 250],
  ["restingHr", "rhr", "安静心率", 25, 160],
  ["sleepHours", "sleep", "睡眠时长", 0, 24],
  ["daysPerWeek", "days", "每周训练天数", 0, 7],
  ["sessionMinutes", "minutes", "每次训练分钟数", 5, 600],
  ["activityFactor", "activity", "活动系数", 1.1, 2],
  ["targetWeight", "target-weight", "目标体重", 2, 500],
];
// 文字类的档案字段：[字段, 选项]
const TEXT_FIELDS = [
  ["name", "name"],
  ["birthDate", "birth-date"],
  ["sex", "sex"],
  ["bp", "bp"],
  ["goal", "goal"],
  ["experience", "experience"],
  ["venue", "venue"],
];
// 列表类的档案字段：[字段, 选项]
const LIST_FIELDS = [
  ["equipment", "equipment"],
  ["populations", "populations"],
  ["conditions", "conditions"],
  ["medications", "medications"],
  ["injuries", "injuries"],
  ["dislikes", "dislikes"],
];

/** 把命令行选项写进档案，返回改了几项。 */
function applyFlags(profile, values) {
  let changed = 0;
  for (const [field, flag, label, min, max] of NUMERIC_FIELDS) {
    if (values[flag] !== undefined) {
      profile[field] = num(values[flag], label, { min, max });
      changed += 1;
    }
  }
  for (const [field, flag] of TEXT_FIELDS) {
    if (values[flag] !== undefined) {
      profile[field] = String(values[flag]).trim();
      changed += 1;
    }
  }
  for (const [field, flag] of LIST_FIELDS) {
    if (values[flag] !== undefined) {
      profile[field] = csv(values[flag]);
      changed += 1;
    }
  }
  if (values.clearance !== undefined) {
    if (!/^(yes|no|true|false|是|否|已许可|未许可)$/i.test(values.clearance)) fail("clearance 填 yes 或 no");
    profile.clearance = /^(yes|true|是|已许可)$/i.test(values.clearance);
    changed += 1;
  }
  return changed;
}

/** 推算 1RM 的附加段落。给了 --rm-weight 和 --rm-reps 才有。 */
function rmSection(values) {
  if (values["rm-weight"] === undefined && values["rm-reps"] === undefined) return { text: "", data: null };
  const weight = num(values["rm-weight"], "推算 1RM 用的重量 --rm-weight", { min: 0.5, max: 3000 });
  const reps = num(values["rm-reps"], "推算 1RM 用的次数 --rm-reps", { min: 1, max: 30 });
  const estimate = estimate1rm(weight, reps);
  const note = reps > 10 ? "。次数超过 10，误差偏大，只作参考" : "";
  const rows = loadTargets(estimate.epley).map((target) => [`${target.pct}%`, `${fmt(target.load, 1)} 千克`]);
  return {
    text:
      `\n\n**推算 1RM**\n\n${weight} 千克 × ${reps} 次：Epley 公式 ${estimate.epley} 千克，Brzycki 公式 ${estimate.brzycki} 千克${note}。\n\n` +
      "按 Epley 的结果取整到 2.5 千克：\n\n" +
      mdTable(["强度", "重量"], rows),
    data: { weight, reps, ...estimate, targets: loadTargets(estimate.epley) },
  };
}

function loadContext(root, id) {
  needProfile(root, id);
  return { profile: readProfile(root, id), plan: readPlan(root, id), logs: readLogs(root, id), checkins: readCheckins(root, id), tests: readTests(root, id) };
}

const commands = {
  help: () => ({ text: HELP }),

  list: ({ root }) => {
    const rows = listProfiles(root);
    if (!rows.length) return { text: `还没有档案。数据目录 ${root} 下没有 profile.json。用 init 建第一个档案。`, data: [] };
    return {
      text: `数据目录：${root}\n\n` + mdTable(["编号", "姓名", "目标", "更新日期"], rows.map((row) => [row.id, row.name, row.goal, row.updatedAt])),
      data: rows,
    };
  },

  assess: ({ root, values }, args) => {
    const id = args[0] ? checkId(args[0]) : null;
    const saved = id && hasProfile(root, id) ? readProfile(root, id) : {};
    const profile = { ...saved };
    applyFlags(profile, values);
    const result = assessProfile(profile);
    const rm = rmSection(values);
    const title = profile.name ? `${profile.name} 的评估` : "评估";
    return { text: renderAssessment(result, title) + rm.text, data: { profile, assessment: result, rm: rm.data } };
  },

  init: ({ root, values }, args) => {
    const id = checkId(args[0] ?? DEFAULT_ID);
    const dir = dirOf(root, id);
    const existed = hasProfile(root, id);
    const profile = existed ? readProfile(root, id) : { id, createdAt: fmtDate(today()) };
    const changed = applyFlags(profile, values);
    if (!existed && !changed) fail(`建档至少给几项信息，例如：init ${id} --name 姓名 --age 30 --sex 男 --height 175 --weight 70 --goal 减脂 --days 3`);
    const result = assessProfile(profile);
    profile.updatedAt = fmtDate(today());
    writeJson(dir, FILES.profile, profile);
    const rm = rmSection(values);
    const dirText = `档案目录：${dir}`;
    const next = existsSync(join(dir, FILES.plan)) ? "" : "\n\n下一步：把计划写成 JSON，用 plan 命令安装。";
    return {
      text: `${existed ? "已更新档案" : "已建档"}\n${dirText}\n\n${renderAssessment(result, `${profile.name ?? id}（${id}）的建档评估`)}${rm.text}${next}`,
      data: { created: !existed, dir, profile, assessment: result, rm: rm.data },
    };
  },

  profile: ({ root, values }, args) => {
    const id = checkId(args[0] ?? DEFAULT_ID);
    needProfile(root, id);
    const profile = readProfile(root, id);
    const changed = applyFlags(profile, values);
    if (!changed) fail("没有给要更新的内容，例如 --weight 79.5 或 --days 4");
    const result = assessProfile(profile);
    profile.updatedAt = fmtDate(today());
    writeJson(dirOf(root, id), FILES.profile, profile);
    const rm = rmSection(values);
    return {
      text: `已更新档案「${id}」\n\n${renderAssessment(result, `${profile.name ?? id}（${id}）的建档评估`)}${rm.text}`,
      data: { profile, assessment: result, rm: rm.data },
    };
  },

  plan: ({ root, values }, args) => {
    const id = checkId(args[0] ?? DEFAULT_ID);
    needProfile(root, id);
    const dir = dirOf(root, id);
    const entries = readInputJson(args[1], "计划文件");
    if (entries.length !== 1) fail("计划文件应是一个 JSON 对象");
    const existing = readPlan(root, id);
    const { errors, warnings, plan } = validatePlan(entries[0], { trainee: id });
    if (errors.length) fail(`计划有 ${errors.length} 处问题，改好后再安装：\n` + errors.map((text) => `  - ${text}`).join("\n"));
    plan.version = existing ? Number(existing.version ?? 1) + 1 : Math.max(1, Number(plan.version) || 1);
    plan.installedAt = fmtDate(today());
    if (existing) {
      writeJson(join(dir, "plans"), `plan-v${existing.version ?? 1}-${String(existing.installedAt ?? "unknown").replace(/[^0-9-]/g, "")}.json`, existing);
    }
    writeJson(dir, FILES.plan, plan);
    const days = ["一", "二", "三", "四", "五", "六", "日"];
    const schedule = days.map((day, i) => [`${day}`, (plan.schedule[String(i + 1)] ?? []).map((key) => plan.sessions[key]?.name ?? key).join("、") || "休息"]);
    const text = [
      `已安装计划：${plan.title}（第 ${plan.version} 版${existing ? `，上一版已归档到 plans/` : ""}）`,
      "",
      `- 周期：${plan.start} 起，共 ${plan.weeks} 周，到 ${fmtDate(addDays(parseDate(plan.start, "开始日期"), 7 * plan.weeks - 1))}。`,
      "",
      mdTable(["课", "名称", "类型", "时长", "动作数"], Object.entries(plan.sessions).map(([key, session]) => [key, session.name, session.type ?? "", `${session.minutes ?? "—"} 分钟`, `${(session.items ?? []).length}`])),
      "",
      mdTable(["周几", "安排"], schedule),
      ...(warnings.length ? ["", "提醒：", ...warnings.map((item) => `- ${item}`)] : []),
      "",
      "用 today 看今天练什么，用 dashboard 更新看板。",
    ].join("\n");
    return { text, data: { version: plan.version, plan } };
  },

  log: ({ root, values }, args) => addRecords({ root, values }, args, FILES.log, normalizeLog, "训练记录"),
  checkin: ({ root, values }, args) => addRecords({ root, values }, args, FILES.checkin, normalizeCheckin, "身体打卡"),
  test: ({ root, values }, args) => addRecords({ root, values }, args, FILES.test, normalizeTest, "体能测试"),

  today: ({ root, values }, args) => {
    const id = checkId(args[0] ?? DEFAULT_ID);
    const { profile, plan, logs } = loadContext(root, id);
    if (!plan) fail(`「${id}」还没有安装计划。先把计划写成 JSON，再用 plan 命令安装`);
    const date = values.date ? parseDate(values.date, "日期 --date") : today();
    const next = nextSession(plan, date);
    if (!next) {
      const position = planPosition(plan, date);
      const message =
        position.offset < 0
          ? `计划从 ${fmtDate(position.start)}（周一）开始，${fmtDate(date)} 还没开始。`
          : `计划已在 ${fmtDate(addDays(position.start, 7 * Number(plan.weeks) - 1))} 结束，需要出新的计划。`;
      return { text: `## ${fmtDate(date)}（${weekdayName(date)}）\n\n${message}`, data: { date: fmtDate(date), session: null, message } };
    }
    const { zones } = hrContext(profile);
    const header =
      next.date.getTime() === date.getTime()
        ? `## ${fmtDate(date)}（${weekdayName(date)}）· 第 ${next.weekIndex} 周练什么`
        : `## ${fmtDate(date)}（${weekdayName(date)}）这天没有安排\n\n下一节课在 ${fmtDate(next.date)}（${weekdayName(next.date)}，${next.daysAhead} 天后），第 ${next.weekIndex} 周`;
    const blocks = [header];
    const data = { date: fmtDate(next.date), weekIndex: next.weekIndex, sessions: [] };
    for (const session of next.sessions) {
      const rows = [];
      const items = [];
      for (const item of session.items ?? []) {
        const type = item.type ?? "力量";
        const last = lastPerformance(logs, item.exercise);
        const timed = Boolean(parseReps(item.reps)?.timed);
        let lastText = describeLast(last, timed);
        let advice;
        if (type === "有氧") {
          const previous = lastCardio(logs, item.modality ?? item.exercise);
          const range = hrRangeText(item, zones);
          if (previous) lastText = `${previous.date}：${previous.minutes} 分钟${previous.avgHr ? `，平均心率 ${previous.avgHr}` : ""}`;
          const base = `按计划做 ${item.duration} 分钟 ${item.intensity ?? item.zone ?? ""}${range ? `（心率 ${range}）` : ""}`.trim();
          advice = { load: null, reps: null, reason: item.note ? `${base}。${item.note}` : base };
        } else {
          const best = Math.max(0, ...historyOf(logs, item.exercise).map((day) => bestOfTheDay(day.sets)?.e1rm ?? 0));
          advice = suggest(item, session, last, best);
        }
        const planned = describePlanned(item, zones);
        rows.push([item.exercise, planned, lastText, advice.reason]);
        items.push({ exercise: item.exercise, type, planned, last: lastText, load: advice.load, reps: advice.reps, mode: advice.mode, reason: advice.reason });
      }
      blocks.push(
        "",
        `**${session.name}**（${session.type ?? "综合"}，${session.minutes ?? "—"} 分钟）`,
        session.warmup ? `\n热身：${session.warmup}` : null,
        "",
        mdTable(["动作", "计划", "上次", "这次建议"], rows),
        session.cooldown ? `\n放松：${session.cooldown}` : null
      );
      data.sessions.push({ key: session.key, name: session.name, minutes: session.minutes ?? null, items });
    }
    if (plan.cautions?.length) blocks.push("", "**训练时注意**", "", ...plan.cautions.map((text) => `- ${text}`));
    blocks.push("", "建议只是起点：按自觉用力调整。练完用 log 命令记录。");
    return { text: blocks.filter((line) => line !== null && line !== undefined).join("\n"), data };
  },

  status: ({ root, values }, args) => {
    const id = checkId(args[0] ?? DEFAULT_ID);
    const context = loadContext(root, id);
    const week = values.week ? weekFromLabel(values.week) : isoWeek(today());
    const stats = weekStats({ ...context, week });
    return { text: renderStatus(stats, id, context.logs), data: stats };
  },

  pr: ({ root }, args) => {
    const id = checkId(args[0] ?? DEFAULT_ID);
    const logs = readLogs(root, id);
    const records = personalRecords(logs)
      .filter((record) => record.bestE1rm || record.bestWeight)
      .sort((a, b) => (b.bestE1rm?.e1rm ?? b.bestWeight?.weight ?? 0) - (a.bestE1rm?.e1rm ?? a.bestWeight?.weight ?? 0));
    if (!records.length) {
      return { text: `「${id}」还没有带重量的训练记录，算不出个人纪录。`, data: [] };
    }
    const text =
      `个人纪录：${id}\n\n` +
      "推算 1RM 只采用 12 次及以下的组（Epley 公式），用来纵向比较，不是让你去试举的重量。\n\n" +
      mdTable(
        ["动作", "推算 1RM", "对应的一组", "日期", "最大重量", "最多次数", "训练次数"],
        records.map((record) => [
          record.exercise,
          record.bestE1rm ? `${fmt(record.bestE1rm.e1rm, 1)} 千克` : "—",
          record.bestE1rm ? `${record.bestE1rm.weight} × ${record.bestE1rm.reps}` : "—",
          record.bestE1rm?.date ?? "—",
          record.bestWeight ? `${record.bestWeight.weight} 千克 × ${record.bestWeight.reps} 次` : "—",
          record.bestReps ? `${record.bestReps.reps} 次${record.bestReps.weight ? `（${record.bestReps.weight} 千克）` : ""}` : "—",
          `${record.sessions} 次`,
        ])
      );
    return { text, data: records };
  },

  report: ({ root, values }, args) => {
    const id = checkId(args[0] ?? DEFAULT_ID);
    const context = loadContext(root, id);
    const week = values.week ? weekFromLabel(values.week) : isoWeek(today());
    let note = "";
    if (values["note-file"]) {
      if (!existsSync(values["note-file"])) fail(`找不到点评文件：${values["note-file"]}`);
      note = readFileSync(values["note-file"], "utf8");
    }
    const markdown = buildReport({ ...context, week, note });
    const out = values.out ?? join(dirOf(root, id), "reports", `${week.label}-weekly.md`);
    const overwritten = writeTextFile(out, markdown);
    return {
      text: `${overwritten ? "已更新" : "已生成"}周报：${out}`,
      data: { out, week: week.label },
    };
  },

  dashboard: ({ root, values }, args) => {
    const id = checkId(args[0] ?? DEFAULT_ID);
    const context = loadContext(root, id);
    const week = values.week ? weekFromLabel(values.week) : isoWeek(today());
    const html = buildDashboard({ ...context, week });
    const out = values.out ?? join(dirOf(root, id), "dashboard.html");
    const overwritten = writeTextFile(out, html);
    return { text: `${overwritten ? "已更新" : "已生成"}进度看板：${out}`, data: { out, week: week.label } };
  },

  entries: ({ root, values }, args) => {
    const id = checkId(args[0] ?? DEFAULT_ID);
    needProfile(root, id);
    const file = KINDS[values.kind ?? "log"];
    if (!file) fail("--kind 只能是 log、checkin 或 test");
    const name = KIND_NAMES[file];
    const records = readJsonlFile(join(dirOf(root, id), file));
    if (!records.length) return { text: `「${id}」还没有${name}。`, data: [] };
    const last = values.last ? num(values.last, "--last", { min: 1, max: 100000, integer: true }) : 10;
    const shown = records.slice(-last);
    const text =
      `${name}（共 ${records.length} 条，显示最后 ${shown.length} 条）\n\n` +
      mdTable(
        ["序号", "日期", "内容"],
        shown.map((record, i) => [String(records.length - shown.length + i + 1), String(record.data.date ?? "—"), summarize(record.data, file)])
      );
    return { text, data: shown.map((record, i) => ({ number: records.length - shown.length + i + 1, ...record.data })) };
  },

  delete: ({ root }, args) => {
    const id = checkId(args[0] ?? DEFAULT_ID);
    needProfile(root, id);
    const file = KINDS[args[1]];
    if (!file) fail("第二个参数写 log、checkin 或 test");
    if (!/^\d+$/.test(String(args[2] ?? ""))) fail("第三个参数是要删除的序号（见 entries 命令），例如 delete me log 3");
    const removed = removeRecord(root, id, file, Number(args[2]));
    return { text: `已删除「${id}」的第 ${args[2]} 条${KIND_NAMES[file]}（${removed.date ?? "无日期"}）。`, data: { removed } };
  },

  check: ({ root }, args) => {
    const id = checkId(args[0] ?? DEFAULT_ID);
    needProfile(root, id);
    const problems = [];
    const profile = readProfile(root, id);
    try {
      assessProfile(profile);
    } catch (error) {
      problems.push(`档案：${error.message}`);
    }
    const plan = readPlan(root, id);
    if (plan) validatePlan(plan, { trainee: id }).errors.forEach((text) => problems.push(`计划：${text}`));
    const counts = {};
    for (const [file, normalize, name] of [
      [FILES.log, normalizeLog, "训练记录"],
      [FILES.checkin, normalizeCheckin, "打卡"],
      [FILES.test, normalizeTest, "测试"],
    ]) {
      const records = readJsonlFile(join(dirOf(root, id), file));
      counts[name] = records.length;
      records.forEach((record, i) => {
        try {
          normalize(record.data, `${name}第 ${i + 1} 条`);
        } catch (error) {
          problems.push(`${name}第 ${i + 1} 条：${error.message}`);
        }
      });
    }
    const summary = `档案 1 份、计划 ${plan ? "1" : "0"} 份、训练记录 ${counts["训练记录"]} 条、打卡 ${counts["打卡"]} 条、测试 ${counts["测试"]} 条。`;
    if (problems.length) return { text: `发现 ${problems.length} 个问题（${summary}）：\n` + problems.map((text) => `  - ${text}`).join("\n"), data: { ok: false, problems } };
    return { text: `全部通过：${summary}`, data: { ok: true, problems: [] } };
  },
};

/** log、checkin、test 三个命令共用：读文件、校验、查重、追加。 */
function addRecords({ root, values }, args, file, normalize, label) {
  const id = checkId(args[0] ?? DEFAULT_ID);
  needProfile(root, id);
  const entries = readInputJson(args[1], `${label}文件`);
  const existing = readJsonlFile(join(dirOf(root, id), file)).map((record) => record.data);
  const normalized = entries.map((entry, i) => normalize(entry, `第 ${i + 1} 条${label}`));
  for (const entry of normalized) {
    if (values.force) continue;
    const same = existing.find((old) => sameRecord(old, entry, file));
    if (same) fail(`${entry.date} 已经有一条相同的${label}。确实要再记一次，就加 --force；要改原来那条，先用 entries 查序号，再用 delete 删除。`);
  }
  for (const entry of normalized) appendRecord(root, id, file, entry);
  const lines = normalized.map((entry) => `已记录 ${entry.date}：${summarize(entry, file)}`);
  const extra = afterAppend({ root, id, file, values, entries: normalized });
  return { text: [...lines, ...extra].join("\n"), data: { written: normalized.length, records: normalized } };
}

function sameRecord(a, b, file) {
  if (a?.date !== b?.date) return false;
  if (file === FILES.test) return a.metric === b.metric && Number(a.value) === Number(b.value);
  if (file === FILES.checkin) return ["weight", "sleepHours", "restingHr", "waist"].every((field) => (a[field] ?? null) === (b[field] ?? null));
  return (a.status ?? "完成") === (b.status ?? "完成") && String(a.planSession ?? a.name ?? "") === String(b.planSession ?? b.name ?? "") && Number(a.minutes ?? 0) === Number(b.minutes ?? 0);
}

function summarize(entry, file) {
  if (file === FILES.test) return `${entry.metric ?? ""} ${entry.value ?? ""} ${entry.unit ?? ""}`.trim();
  if (file === FILES.checkin) {
    const bits = [];
    for (const [field, label] of [["weight", "体重"], ["waist", "腰围"], ["bodyFat", "体脂"], ["sleepHours", "睡眠"], ["restingHr", "安静心率"], ["soreness", "酸痛"]]) {
      if (entry[field] !== undefined && entry[field] !== null) bits.push(`${label} ${entry[field]}`);
    }
    return bits.join("，");
  }
  const status = { 完成: "完成", 部分完成: "部分完成", 取消: "取消", 自行训练: "加练" }[entry.status ?? "完成"] ?? entry.status;
  const exercises = (entry.exercises ?? []).length;
  const sets = (entry.exercises ?? []).reduce((sum, ex) => sum + (ex.sets ?? []).length, 0);
  const cardio = (entry.cardio ?? []).reduce((sum, item) => sum + (Number(item.minutes) || 0), 0);
  const parts = [status, entry.name ?? entry.planSession ?? ""];
  if (entry.minutes) parts.push(`${entry.minutes} 分钟`);
  if (exercises) parts.push(`${exercises} 个动作 ${sets} 组`);
  if (cardio) parts.push(`有氧 ${Math.round(cardio)} 分钟`);
  if (entry.pain?.length) parts.push(`疼痛 ${entry.pain.map((pain) => `${pain.location} ${pain.level}/10`).join("、")}`);
  return parts.filter(Boolean).join("，");
}

/** 写入后补一句本周进度；训练记录里有疼痛 4 及以上时单独提醒。 */
function afterAppend({ root, id, file, values, entries }) {
  const lines = [];
  if (file === FILES.log) {
    const hurt = entries.filter((entry) => (entry.pain ?? []).some((pain) => pain.level >= 4));
    for (const entry of hurt) {
      const worst = entry.pain.filter((pain) => pain.level >= 4).map((pain) => `${pain.location} ${pain.level}/10`).join("、");
      lines.push(`注意：${entry.date} 的疼痛达到 ${worst}。先停掉引发疼痛的动作；有刺痛、肿胀、夜间痛或麻木无力，直接就医。`);
    }
  }
  if (!values.json && values.week === undefined) {
    const context = loadContext(root, id);
    const stats = weekStats({ ...context, week: isoWeek(today()) });
    const done = stats.done + stats.partial;
    lines.push(`本周（${stats.week}）：${done} 次${stats.planned ? `，计划 ${stats.planned} 次，依从率 ${stats.adherence === null ? "—" : Math.round(stats.adherence * 100) + "%"}` : ""}，连续达标 ${stats.streak} 周。用 status 看统计，用 dashboard 更新看板。`);
  }
  return lines;
}

function describePlanned(item, zones) {
  const type = item.type ?? "力量";
  if (type === "有氧") {
    const range = hrRangeText(item, zones);
    return `${item.duration} 分钟 ${item.intensity ?? item.zone ?? ""}${range ? `（心率 ${range}）` : ""}`.trim();
  }
  const reps = parseReps(item.reps);
  const parts = [];
  if (item.sets) parts.push(`${item.sets} 组`);
  if (item.reps !== undefined && item.reps !== null) {
    const label = reps?.perSide ? `每侧 ${String(item.reps).replace(/每侧|单侧|每边|\/侧|\/边/g, "").trim()}` : String(item.reps);
    parts.push(`× ${label}${reps && !reps.timed ? " 次" : ""}`);
  }
  if (item.load) parts.push(`@ ${item.load} 千克`);
  let text = parts.join(" ") || item.note || "—";
  if (item.rest) text += `，组间 ${item.rest} 秒`;
  if (item.rpe) text += `，自觉用力 ${item.rpe}`;
  return text;
}

function hrRangeText(item, zones) {
  if (!zones) return "";
  const text = String(item.intensity ?? item.zone ?? "").trim();
  const band = { 低: zones.light, 中等: zones.moderate, 高: zones.vigorous }[text];
  const zone = /^z([1-5])$/i.exec(text);
  const picked = band ?? (zone ? zones.zones[Number(zone[1]) - 1].range : null);
  return picked ? `${picked[0]}–${picked[1]}` : "";
}

function describeLast(last, timed) {
  if (!last) return "没有记录";
  const sets = last.sets
    .map((set) => {
      const weight = Number(set.weight) || 0;
      const count = Number(set.reps);
      const body = weight > 0 ? `${weight}×${count}` : `${count}${timed ? " 秒" : " 次"}`;
      return set.rpe ? `${body}@${set.rpe}` : body;
    })
    .join("，");
  return `${last.date}：${sets}`;
}

function lastCardio(logs, modality) {
  const key = exerciseKey(modality);
  let found = null;
  for (const entry of logs) {
    for (const item of entry.cardio ?? []) {
      if (key && exerciseKey(item.modality) !== key) continue;
      found = { date: entry.date, minutes: item.minutes, avgHr: item.avgHr ?? null };
    }
  }
  return found;
}

function main() {
  let parsed;
  try {
    parsed = parseArgs({ args: process.argv.slice(2), options: OPTIONS, allowPositionals: true });
  } catch (error) {
    fail(`选项不对：${error.message.split("\n")[0]}。运行 node fitness.mjs help 看用法`);
  }
  const { values, positionals } = parsed;
  const [name, ...rest] = positionals;
  if (!name || name === "help" || values.help) {
    console.log(HELP);
    return;
  }
  const command = commands[name];
  if (!command) fail(`没有「${name}」这个命令。运行 node fitness.mjs help 看用法`);
  const result = command({ root: dataRoot(values), values }, rest);
  if (result === undefined) return;
  if (values.json) console.log(JSON.stringify(result.data ?? null, null, 2));
  else if (result.text) console.log(result.text);
  if (result.data?.ok === false) process.exitCode = 1;
}

try {
  main();
} catch (error) {
  if (error instanceof Fail) {
    console.error(`错误：${error.message}`);
    process.exitCode = 1;
  } else {
    throw error;
  }
}
