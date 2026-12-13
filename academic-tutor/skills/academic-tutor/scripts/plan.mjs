#!/usr/bin/env node
// 学习计划：校验一份周计划（plan JSON），把它排到具体日期，导出 Markdown 和可导入日历的 .ics 文件。零依赖，需要 Node.js 18 及以上。
//
//   node plan.mjs check --file plan.json
//   node plan.mjs build --file plan.json [--out 计划.md] [--ics 计划.ics] [--weeks 6] [--json]
//
// 计划内容（目标、各科时间、每个时间段做什么）由人定；脚本负责算总时长、查时间冲突、对照作息线、导出日历。
// 就寝时间出自教育部办公厅 2021 年的睡眠管理通知；每天的学习时长上限和连续专注上限是经验值，不是官方标准。
// 默认写到 工作区/study-tutor/<学生代号>/，--dir 可改。

import { join } from "node:path";
import {
  parseArgs, die, readJson, writeText, parseDate, fmtDate, addDays, diffDays, mondayIndex, WEEKDAY_CN, DAY_NAMES, parseHm,
  r1, mdTable, tutorDir,
} from "./lib/cli.mjs";
import { STAGES, stageCode, stageFromGrade, normalizeSubject } from "./lib/taxonomy.mjs";

const KINDS = { new: "学新知", practice: "专项练习", review: "复习与错题", homework: "作业", mock: "限时整卷", recite: "背诵与阅读" };
const KIND_LIST = Object.entries(KINDS)
  .map(([code, label]) => `${code} ${label}`)
  .join("、");
const KIND_ALIAS = (() => {
  const m = {};
  for (const [code, label] of Object.entries(KINDS)) {
    m[code] = code;
    m[label] = code;
  }
  Object.assign(m, {
    新课: "new", 新知: "new", 学新知识: "new",
    练习: "practice", 专项: "practice", 刷题: "practice", 题目: "practice",
    复习: "review", 错题: "review", 错题复习: "review", 重做: "review",
    整卷: "mock", 模考: "mock", 限时: "mock", 试卷: "mock",
    背诵: "recite", 阅读: "recite", 背单词: "recite", 默写: "recite", 听力: "recite",
    家庭作业: "homework", 写作业: "homework",
  });
  return m;
})();

function kindCode(s) {
  if (s === undefined || s === null || s === "") return "practice";
  const t = String(s).trim();
  return KIND_ALIAS[t] || KIND_ALIAS[t.toLowerCase()] || null;
}

const CN_NUM = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 日: 7, 天: 7 };
const EN_DAY = { mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6, sun: 7 };

/** 星期写法 → 1–7（周一为 1）。“工作日”“周末”“每天”展开成几天；认不出返回空数组。 */
function daysOf(s) {
  const t = String(s ?? "").trim().toLowerCase();
  const num = /^([1-7])$/.exec(t);
  if (num) return [+num[1]];
  const zh = /^(?:周|星期|礼拜)([一二三四五六日天])$/.exec(t);
  if (zh) return [CN_NUM[zh[1]]];
  const en = /^(mon|tue|wed|thu|fri|sat|sun)(day|sday|nesday|rsday|urday)?$/.exec(t);
  if (en) return [EN_DAY[en[1]]];
  if (/^(工作日|平日|上学日|weekday|workday)s?$/.test(t)) return [1, 2, 3, 4, 5];
  if (/^(周末|weekend)$/.test(t)) return [6, 7];
  if (/^(每天|每天都要|everyday|every day|all|daily)$/.test(t)) return [1, 2, 3, 4, 5, 6, 7];
  return [];
}

const pad2 = (n) => String(n).padStart(2, "0");
const fmtHm = (min) => `${pad2(Math.floor(min / 60))}:${pad2(min % 60)}`;
const nextMonday = () => {
  const now = new Date();
  return addDays(now, (8 - mondayIndex(now)) % 7);
};
const listText = (arr) => (Array.isArray(arr) ? arr : []).map((s) => String(s).trim()).filter(Boolean);
const textOf = (v) => (v === undefined || v === null ? "" : String(v).trim());
const WIND_DOWN = 30; // 结束学习到就寝之间建议留出的洗漱放松时间（分钟），经验值
const BREAK = 10; // 两个时间段之间隔够这么多分钟，才算中间休息过

// ---------- 校验与建模 ----------

function buildModel(input) {
  const errors = [];
  const warnings = [];
  const bad = (msg) => errors.push(msg);
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return { errors: ["plan JSON 要是一个对象"], warnings, model: null };
  }

  const title = textOf(input.title) || "学习计划";
  const student = textOf(input.student) || "default";
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$/.test(student)) bad("student 要用 ASCII 字母、数字、-、_ 组成的代号（不要用真实姓名）");
  const stage = stageCode(input.stage) || stageFromGrade(input.grade);
  if (!stage) bad("需要 stage（primary 小学、junior 初中、senior 高中），或者给 grade（年级）让脚本推断");

  const start = input.start !== undefined ? parseDate(String(input.start)) : nextMonday();
  if (input.start !== undefined && !start) bad(`start「${input.start}」不是有效日期`);
  const end = input.end !== undefined ? parseDate(String(input.end)) : null;
  if (end === null) {
    if (input.end === undefined) bad("需要 end（计划截止日，YYYY-MM-DD）");
    else bad(`end「${input.end}」不是有效日期`);
  } else if (start && diffDays(start, end) < 1) bad(`end（${fmtDate(end)}）要晚于 start（${fmtDate(start)}）`);

  // 各科
  const subjects = [];
  const subjectIndex = new Map();
  if (!Array.isArray(input.subjects) || !input.subjects.length) bad("需要 subjects（各科安排，数组）");
  else {
    input.subjects.forEach((s, i) => {
      if (!s || typeof s !== "object" || !s.subject) {
        bad(`subjects 第 ${i + 1} 项缺 subject`);
        return;
      }
      const name = normalizeSubject(s.subject);
      if (subjectIndex.has(name)) {
        bad(`subjects 里「${name}」出现了两次`);
        return;
      }
      const weeklyMin = s.weeklyMin === undefined || s.weeklyMin === null ? null : Number(s.weeklyMin);
      if (weeklyMin !== null && !(weeklyMin >= 0)) bad(`subjects「${name}」的 weeklyMin 要是非负数`);
      subjectIndex.set(name, subjects.length);
      subjects.push({ subject: name, weeklyMin, priority: textOf(s.priority), target: textOf(s.target), note: textOf(s.note) });
    });
  }

  // 一周的时间安排：数组 [{ day, slots }] 或对象 { "周一": [slots] }
  const daySlots = [[], [], [], [], [], [], []];
  const items = [];
  if (Array.isArray(input.week)) {
    input.week.forEach((d, i) => {
      if (!d || typeof d !== "object" || d.day === undefined) {
        bad(`week 第 ${i + 1} 项要是 { day, slots }`);
        return;
      }
      items.push({ day: d.day, slots: d.slots, where: `week 第 ${i + 1} 项` });
    });
  } else if (input.week && typeof input.week === "object") {
    for (const [day, slots] of Object.entries(input.week)) items.push({ day, slots, where: "week" });
  } else bad('需要 week（一周的安排：{ "周一": [ … ] } 或 [{ day, slots }]）');
  for (const it of items) {
    const days = daysOf(it.day);
    if (!days.length) {
      bad(`${it.where}里的星期「${it.day}」认不出。写成周一到周日、数字 1–7，或“工作日”“周末”“每天”`);
      continue;
    }
    if (!Array.isArray(it.slots)) {
      bad(`${it.where}里「${it.day}」的 slots 要是数组`);
      continue;
    }
    for (const idx of days) for (const raw of it.slots) daySlots[idx - 1].push({ raw, where: it.where });
  }

  const days = DAY_NAMES.map((name, i) => ({ idx: i + 1, name, slots: [], minutes: 0 }));
  daySlots.forEach((list, i) => {
    const day = days[i];
    for (const { raw, where } of list) {
      const w = `${day.name}（${where}）`;
      if (!raw || typeof raw !== "object") {
        bad(`${w}里有一个时间段不是对象`);
        continue;
      }
      const startMin = parseHm(raw.start);
      const endMin = parseHm(raw.end);
      if (startMin === null || endMin === null) {
        bad(`${w}的时间要写成 HH:MM，例如 "19:00" 到 "19:40"（收到的是 ${raw.start}–${raw.end}）`);
        continue;
      }
      const minutes = endMin - startMin;
      if (minutes < 5 || minutes > 300) {
        bad(`${w}的 ${raw.start}–${raw.end} 时长 ${minutes} 分钟，要在 5 到 300 分钟之间`);
        continue;
      }
      if (!raw.subject) {
        bad(`${w}的 ${fmtHm(startMin)}–${fmtHm(endMin)} 缺 subject（学科）`);
        continue;
      }
      const subject = normalizeSubject(raw.subject);
      if (subjects.length && !subjectIndex.has(subject)) {
        bad(`${w}的 ${fmtHm(startMin)}–${fmtHm(endMin)} 排了「${subject}」，但 subjects 里没有这一科`);
        continue;
      }
      const kind = kindCode(raw.kind);
      if (!kind) {
        bad(`${w}的 ${fmtHm(startMin)}–${fmtHm(endMin)} 的 kind「${raw.kind}」认不出。可用：${KIND_LIST}`);
        continue;
      }
      day.slots.push({ start: fmtHm(startMin), end: fmtHm(endMin), startMin, endMin, minutes, subject, task: textOf(raw.task), kind });
    }
    day.slots.sort((a, b) => a.startMin - b.startMin || a.endMin - b.endMin);
    for (let k = 1; k < day.slots.length; k++) {
      const prev = day.slots[k - 1];
      const cur = day.slots[k];
      if (cur.startMin < prev.endMin) bad(`${day.name}的 ${prev.start}–${prev.end} 和 ${cur.start}–${cur.end} 时间重叠`);
    }
    day.minutes = day.slots.reduce((a, s) => a + s.minutes, 0);
  });

  // 阶段
  const phases = [];
  if (input.phases !== undefined) {
    if (!Array.isArray(input.phases)) bad("phases 要是数组");
    else {
      let lastTo = null;
      input.phases.forEach((p, i) => {
        if (!p || typeof p !== "object" || !p.name) {
          bad(`phases 第 ${i + 1} 项缺 name`);
          return;
        }
        const from = p.from !== undefined ? parseDate(String(p.from)) : null;
        const to = p.to !== undefined ? parseDate(String(p.to)) : null;
        if (!from || !to) {
          bad(`phases「${p.name}」需要 from、to 两个日期`);
          return;
        }
        if (to < from) bad(`phases「${p.name}」的 to 早于 from`);
        if (start && from < start) bad(`phases「${p.name}」的 from 早于计划开始日 ${fmtDate(start)}`);
        if (end && to > end) bad(`phases「${p.name}」的 to 晚于计划截止日 ${fmtDate(end)}`);
        if (lastTo && from <= lastTo) bad(`phases「${p.name}」和上一个阶段日期重叠`);
        lastTo = to;
        phases.push({ name: textOf(p.name), from: fmtDate(from), to: fmtDate(to), goal: textOf(p.goal) });
      });
    }
  }

  // 里程碑
  const milestones = [];
  if (input.milestones !== undefined) {
    if (!Array.isArray(input.milestones)) bad("milestones 要是数组");
    else {
      input.milestones.forEach((m, i) => {
        if (!m || typeof m !== "object") {
          bad(`milestones 第 ${i + 1} 项不是对象`);
          return;
        }
        const d = m.date !== undefined ? parseDate(String(m.date)) : null;
        if (!d) {
          bad(`milestones 第 ${i + 1} 项缺 date，或日期不是 YYYY-MM-DD`);
          return;
        }
        if (!textOf(m.goal)) bad(`milestones 第 ${i + 1} 项（${fmtDate(d)}）缺 goal（检查什么）`);
        if ((start && d < start) || (end && d > end)) warnings.push({ code: "milestone", text: `里程碑「${textOf(m.goal)}」的日期 ${fmtDate(d)} 不在计划期内，日历里不会出现` });
        milestones.push({ date: fmtDate(d), goal: textOf(m.goal) });
      });
      milestones.sort((a, b) => a.date.localeCompare(b.date));
    }
  }

  // 休息日
  const offDays = new Set();
  for (const d of [].concat(input.offDays || [])) {
    const p = parseDate(String(d));
    if (!p) bad(`offDays 里的「${d}」不是有效日期`);
    else offDays.add(fmtDate(p));
  }

  // 作息线
  const st = STAGES[stage] || STAGES.junior;
  const user = input.rules && typeof input.rules === "object" ? input.rules : {};
  const bedtimeMin = user.bedtime !== undefined ? parseHm(String(user.bedtime)) : parseHm(st.bedtime);
  if (bedtimeMin === null) bad(`rules.bedtime「${user.bedtime}」要写成 HH:MM`);
  const capOf = (v, fallback, label) => {
    if (v === undefined) return fallback;
    const n = Number(v);
    if (!(n >= 0)) bad(`rules.${label} 要是非负数`);
    return n >= 0 ? n : fallback;
  };
  const weekdayCap = capOf(user.weekdayCap, st.weekdayCap, "weekdayCap");
  const weekendCap = capOf(user.weekendCap, st.weekendCap, "weekendCap");
  const maxFocus = capOf(user.maxFocus, st.maxFocus, "maxFocus");

  if (errors.length) return { errors, warnings, model: null };

  // ---------- 结构没问题，下面算派生数据并对照作息线 ----------

  for (const day of days) {
    const capMin = day.idx >= 6 ? weekendCap : weekdayCap;
    const kindName = day.idx >= 6 ? "周末" : "上学日";
    if (day.minutes > capMin) {
      warnings.push({ code: "daily-cap", text: `${day.name}共排了 ${day.minutes} 分钟，超过${st.name}生${kindName}的学习时长参考上限 ${capMin} 分钟（经验值）。作业占的时间已经很长时，先把附加的安排减掉` });
    }
    for (const s of day.slots) {
      if (s.endMin > bedtimeMin) {
        warnings.push({ code: "sleep", text: `${day.name}的「${s.subject}」${s.start}–${s.end} 晚于${st.name}生建议就寝时间 ${fmtHm(bedtimeMin)}（教育部通知：一般不晚于），会挤占每天 ${st.sleepHours} 小时的睡眠` });
      } else if (s.endMin > bedtimeMin - WIND_DOWN) {
        warnings.push({ code: "sleep", text: `${day.name}的「${s.subject}」到 ${s.end} 才结束，距离建议就寝时间 ${fmtHm(bedtimeMin)} 不足 ${WIND_DOWN} 分钟，留不出洗漱放松的时间` });
      }
    }
    // 连续专注：相邻两个时间段之间隔满 BREAK 分钟才算休息过。限时整卷（mock）本来就要一口气做完，单独算。
    const blocks = [];
    let cur = null;
    const flush = () => {
      if (cur) blocks.push(cur);
      cur = null;
    };
    for (const s of day.slots) {
      if (s.kind === "mock") {
        flush();
        if (s.minutes > 150) warnings.push({ code: "mock", text: `${day.name}的限时整卷 ${s.start}–${s.end} 长达 ${s.minutes} 分钟，初中生和小学生很难撑住，考虑拆成两部分` });
        continue;
      }
      if (cur && s.startMin - cur.endMin < BREAK) {
        cur.endMin = s.endMin;
        cur.minutes += s.minutes;
      } else {
        flush();
        cur = { startMin: s.startMin, endMin: s.endMin, minutes: s.minutes };
      }
    }
    flush();
    for (const b of blocks) {
      if (b.minutes > maxFocus) {
        warnings.push({ code: "focus", text: `${day.name} ${fmtHm(b.startMin)}–${fmtHm(b.endMin)} 连着学了 ${b.minutes} 分钟没有休息。建议每 ${maxFocus} 分钟左右起来活动 ${BREAK} 分钟（经验值）` });
      }
    }
  }

  const minutesOn = (day, subject) => day.slots.filter((x) => x.subject === subject).reduce((a, x) => a + x.minutes, 0);
  for (const s of subjects) {
    s.byDay = days.map((d) => minutesOn(d, s.subject));
    s.weekly = s.byDay.reduce((a, b) => a + b, 0);
    s.sessions = days.reduce((a, d) => a + d.slots.filter((x) => x.subject === s.subject).length, 0);
    if (s.weeklyMin && Math.abs(s.weekly - s.weeklyMin) / s.weeklyMin > 0.2) {
      warnings.push({ code: "target", text: `「${s.subject}」每周排了 ${s.weekly} 分钟，和目标 ${s.weeklyMin} 分钟差了 ${Math.abs(s.weekly - s.weeklyMin)} 分钟（超过 20%）` });
    }
  }
  if (days.every((d) => d.minutes > 0)) {
    warnings.push({ code: "rest", text: "一周里没有完全不排学习的一天。留一天（至少半天）彻底休息，计划才坚持得下去" });
  }
  if (!days.some((d) => d.slots.some((x) => x.kind === "review"))) {
    warnings.push({ code: "review", text: "一周里没有安排“复习与错题”（kind 写 review）。学过的内容靠间隔复习才留得住" });
  }

  const startMonday = addDays(start, -(mondayIndex(start) - 1));
  const totalDays = diffDays(start, end) + 1;
  const weeks = Math.floor(diffDays(startMonday, end) / 7) + 1;
  const sessions = [];
  for (let i = 0; i < totalDays; i++) {
    const d = addDays(start, i);
    const iso = fmtDate(d);
    if (offDays.has(iso)) continue;
    const day = days[mondayIndex(d) - 1];
    const week = Math.floor(diffDays(startMonday, d) / 7) + 1;
    const phase = phases.find((p) => iso >= p.from && iso <= p.to);
    for (const s of day.slots) sessions.push({ date: iso, weekday: `周${WEEKDAY_CN[d.getDay()]}`, week, phase: phase ? phase.name : "", ...s });
  }

  const weekdayMinutes = days.slice(0, 5).reduce((a, d) => a + d.minutes, 0);
  const weekendMinutes = days.slice(5).reduce((a, d) => a + d.minutes, 0);
  const notes = input.notes && typeof input.notes === "object" ? input.notes : {};
  const model = {
    title,
    student,
    stage,
    stageName: st.name,
    goal: textOf(input.goal),
    start: fmtDate(start),
    end: fmtDate(end),
    totalDays,
    weeks,
    offDays: [...offDays].sort(),
    rules: { bedtime: fmtHm(bedtimeMin), sleepHours: st.sleepHours, weekdayCap, weekendCap, maxFocus },
    weekdayMinutes,
    weekendMinutes,
    weeklyMinutes: weekdayMinutes + weekendMinutes,
    subjects,
    days,
    phases,
    milestones,
    notes: {
      profile: textOf(notes.profile),
      principles: listText(notes.principles),
      fallback: textOf(notes.fallback),
      parentTips: listText(notes.parentTips),
      review: listText(notes.review),
    },
    sessions,
  };
  return { errors, warnings, model };
}

// ---------- 日历 ----------

const localStamp = (iso, hm) => `${iso.replace(/-/g, "")}T${hm.replace(":", "")}00`;
const utcStamp = (d) => `${d.getUTCFullYear()}${pad2(d.getUTCMonth() + 1)}${pad2(d.getUTCDate())}T${pad2(d.getUTCHours())}${pad2(d.getUTCMinutes())}${pad2(d.getUTCSeconds())}Z`;
const icsEscape = (s) => String(s ?? "").replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");

/** 按 RFC 5545 折行：每行最多 75 个字节，续行以一个空格开头（还能放 74 个字节），不拆开一个汉字，也不在转义序列中间断开。 */
function fold(line) {
  const bytes = Buffer.from(line, "utf8");
  if (bytes.length <= 75) return line;
  const parts = [];
  let from = 0;
  while (from < bytes.length) {
    let to = Math.min(bytes.length, from + (from === 0 ? 75 : 74));
    while (to < bytes.length && (bytes[to] & 0xc0) === 0x80) to--;
    if (to < bytes.length && bytes[to - 1] === 0x5c) to--; // 断点前是反斜杠：挪前一个字节，免得把 \n、\, 这类转义序列拆开
    parts.push(bytes.subarray(from, to).toString("utf8"));
    from = to;
  }
  return parts.join("\r\n ");
}

function buildIcs(model, events) {
  const lines = ["BEGIN:VCALENDAR", "PRODID:-//academic-tutor//study-plan//ZH", "VERSION:2.0", "CALSCALE:GREGORIAN", "METHOD:PUBLISH", `X-WR-CALNAME:${icsEscape(model.title)}`];
  const stamp = utcStamp(new Date());
  const uidBase = `${model.student}-${model.start.replace(/-/g, "")}`;
  events.forEach((e, i) => {
    lines.push("BEGIN:VEVENT");
    lines.push(`UID:${uidBase}-${i + 1}@academic-tutor`);
    lines.push(`DTSTAMP:${stamp}`);
    lines.push(`DTSTART:${localStamp(e.date, e.start)}`);
    lines.push(`DTEND:${localStamp(e.date, e.end)}`);
    lines.push(`SUMMARY:${icsEscape(`${e.subject}·${KINDS[e.kind]}`)}`);
    lines.push(`CATEGORIES:${icsEscape(e.subject)}`);
    lines.push(`DESCRIPTION:${icsEscape([e.task, e.phase ? `阶段：${e.phase}` : "", `第 ${e.week} 周`].filter(Boolean).join("\n"))}`);
    lines.push("END:VEVENT");
  });
  lines.push("END:VCALENDAR");
  return lines.map(fold).join("\r\n") + "\r\n";
}

// ---------- Markdown ----------

const DEFAULT_REVIEW = [
  "对照日历，这周每个时间段完成了几成？没完成的，是因为时间被占了，还是任务定得太重？",
  "到期的错题都重做了吗？重做还错的有几道，归因要不要改？",
  "哪一科有进展，哪一科一直没动？",
  "下周只改一件事，改什么？",
];

function renderMarkdown(model, warnings, generatedOn) {
  const mmdd = (iso) => iso.slice(5).replace("-", "/");
  const minutes = (m) => (m ? `${m} 分钟` : "—");
  const hours = (m) => `${r1(m / 60)} 小时`;
  const out = [];
  out.push(`# ${model.title}`);
  out.push("");
  out.push(`- **学生代号**：${model.student}（${model.stageName}）　**周期**：${model.start} 至 ${model.end}，共 ${model.weeks} 周`);
  if (model.goal) out.push(`- **目标**：${model.goal}`);
  out.push(`- **每周学习时间**：约 ${hours(model.weeklyMinutes)}（周一至周五 ${hours(model.weekdayMinutes)}，周末 ${hours(model.weekendMinutes)}）`);
  out.push("");

  if (model.notes.profile || model.notes.principles.length) {
    out.push("## 学情与思路");
    out.push("");
    if (model.notes.profile) out.push(model.notes.profile, "");
    if (model.notes.principles.length) {
      for (const p of model.notes.principles) out.push(`- ${p}`);
      out.push("");
    }
  }

  out.push("## 每周作息表");
  out.push("");
  out.push(
    mdTable(
      ["星期", "合计", "安排"],
      model.days.map((d) => [d.name, d.minutes ? minutes(d.minutes) : "休息", d.slots.map((s) => `${s.start}–${s.end} ${s.subject}·${KINDS[s.kind]}${s.task ? `：${s.task}` : ""}`).join("\n") || "不安排，彻底休息"]),
    ),
  );
  out.push("");
  out.push("## 各科每周时间");
  out.push("");
  out.push(
    mdTable(
      ["学科", ...DAY_NAMES, "每周合计", "目标", "次数"].map((h, i) => (i >= 1 && i <= 7 ? h.replace("周", "") : h)),
      model.subjects.map((s) => [s.subject, ...s.byDay.map((m) => m || "—"), minutes(s.weekly), s.weeklyMin ? minutes(s.weeklyMin) : "—", s.sessions]),
    ),
  );
  out.push("");

  if (model.phases.length) {
    out.push("## 阶段");
    out.push("");
    out.push(
      mdTable(
        ["阶段", "日期", "目标"],
        model.phases.map((p) => [p.name, `${mmdd(p.from)}–${mmdd(p.to)}`, p.goal || "—"]),
      ),
    );
    out.push("");
  }
  if (model.milestones.length) {
    out.push("## 里程碑");
    out.push("");
    out.push(mdTable(["日期", "检查什么"], model.milestones.map((m) => [m.date, m.goal])));
    out.push("");
  }

  out.push("## 每周复盘");
  out.push("");
  out.push("每周固定找 15 分钟，对照下面几条过一遍，再决定下周怎么调。计划是活的，连着两周做不到就往下调，做到了再往上加。");
  out.push("");
  const review = model.notes.review.length ? model.notes.review : DEFAULT_REVIEW;
  review.forEach((r, i) => out.push(`${i + 1}. ${r}`));
  out.push("");

  out.push("## 执行要点");
  out.push("");
  if (model.notes.fallback) out.push(`**最忙的一天也至少做到**：${model.notes.fallback}`, "");
  if (model.notes.parentTips.length) {
    out.push("**家长可以做的**：", "");
    for (const t of model.notes.parentTips) out.push(`- ${t}`);
    out.push("");
  }
  out.push("**怎么用日历**：同名的 .ics 文件可以导入手机或电脑的日历，每个时间段是一个日程。把文件发到手机上用日历打开，或在电脑日历的“导入”里选它。");
  out.push("");

  if (warnings.length) {
    out.push("## 需要留意");
    out.push("");
    for (const w of warnings) out.push(`- ${w.text}`);
    out.push("");
  }

  out.push("## 说明");
  out.push("");
  out.push(`- 生成日期 ${generatedOn}。按 plan JSON 排出，开始那一周如果不是整周，第一周只排到开始日之后。`);
  out.push(`- 就寝时间按教育部办公厅 2021 年睡眠管理通知：${model.stageName}生一般不晚于 ${model.rules.bedtime}，每天睡眠应达到 ${model.rules.sleepHours} 小时。`);
  out.push(`- 每天学习时长的参考上限（上学日 ${model.rules.weekdayCap} 分钟、周末 ${model.rules.weekendCap} 分钟）和连续专注时长（${model.rules.maxFocus} 分钟）是经验值，不是官方标准。`);
  if (model.offDays.length) out.push(`- 这些日期没有排任务：${model.offDays.join("、")}。`);
  return out.join("\n") + "\n";
}

// ---------- 入口 ----------

const HELP = `学习计划：校验周计划，排到具体日期，导出 Markdown 和日历文件

  node plan.mjs check --file plan.json
  node plan.mjs build --file plan.json [--out 计划.md] [--ics 计划.ics] [--weeks 6] [--json]

--file    计划 JSON（格式见 scripts-guide.md 和 plan-example.json）。
--out     Markdown 计划的保存位置。不给时写到 工作区/study-tutor/<学生代号>/<开始日>-study-plan.md。
--ics     日历文件的保存位置。不给时和 Markdown 同名，后缀 .ics。
--weeks   日历只导出前几周。计划很长时用，免得一次导入太多日程。
--json    只输出排好的数据（含提示），不写文件。
--dir     档案目录，默认是工作区下的 study-tutor/。

有问题（时间重叠、日期不对、排了 subjects 里没有的科）时不生成文件，退出码 1。
超过作息线和经验上限只提示，不拦。`;

const args = parseArgs();
const [cmd] = args._;
if (args.help || !cmd || !["check", "build"].includes(cmd)) {
  console.log(HELP);
  process.exit(args.help ? 0 : 1);
}
if (!args.file) die("需要 --file <plan.json>");
const input = readJson(String(args.file));
const { errors, warnings, model } = buildModel(input);
if (errors.length) {
  console.log(`计划有 ${errors.length} 处问题，先改 plan.json：`);
  for (const e of errors) console.log(`- ${e}`);
  process.exit(1);
}

const printWarnings = () => {
  if (!warnings.length) return console.log("提示：没有发现问题。");
  console.log(`提示（${warnings.length} 条，不拦着生成，但要处理或写明）：`);
  for (const w of warnings) console.log(`- ${w.text}`);
};

if (cmd === "check") {
  console.log(
    `「${model.title}」${model.start} 至 ${model.end}，共 ${model.weeks} 周；每周 ${r1(model.weeklyMinutes / 60)} 小时，共 ${model.sessions.length} 个时间段。`,
  );
  console.log(model.subjects.map((s) => `${s.subject} ${s.weekly} 分钟`).join("，"));
  printWarnings();
  process.exit(0);
}

let weeks = Infinity;
if (args.weeks !== undefined) {
  weeks = Number(args.weeks);
  if (!(weeks >= 1)) die("--weeks 要是正整数");
}
const events = model.sessions.filter((s) => s.week <= weeks);
if (args.json) {
  console.log(JSON.stringify({ ...model, sessions: events, exportedEvents: events.length, warnings }, null, 2));
  process.exit(0);
}
const generatedOn = fmtDate(new Date());
const base = args.out ? String(args.out) : join(tutorDir(args), model.student, `${model.start}-study-plan.md`);
const mdPath = writeText(base, renderMarkdown(model, warnings, generatedOn));
const icsPath = writeText(args.ics ? String(args.ics) : base.replace(/\.md$/i, "") + ".ics", buildIcs(model, events));
console.log(`已写入：${mdPath}`);
console.log(`已写入：${icsPath}（${events.length} 个日程${events.length < model.sessions.length ? `，全计划共 ${model.sessions.length} 个，其余用 --weeks 调整` : ""}）`);
console.log(`${model.title}：${model.start} 至 ${model.end}，共 ${model.weeks} 周，每周 ${r1(model.weeklyMinutes / 60)} 小时`);
printWarnings();
