#!/usr/bin/env node
// 成绩分析：记录各次考试各科得分，算得分率、走势、提分空间和薄弱模块。零依赖，需要 Node.js 18 及以上。
//
//   node scores.mjs add    --student xiaoming --file exam.json
//   node scores.mjs add    --student xiaoming --date 2026-11-20 --name 期中考试 --scores "语文:102/120,数学:88/120(有理数:8/10,方程:6/12)"
//   node scores.mjs list   --student xiaoming
//   node scores.mjs analyze --student xiaoming [--last 6] [--target-rate 0.85 | --target-total 650 | --targets "数学:105,英语:110"] [--json]
//
// 记录在 工作区/study-tutor/<学生代号>/scores.json，--dir 可改。
// 分数、满分、排名都来自用户给的数据；脚本不预设任何地区的满分和分数线。

import { existsSync } from "node:fs";
import { join } from "node:path";
import {
  parseArgs, die, readJson, writeText, parseDate, fmtDate, pct, r1, mdTable, studentDir, studentSlug,
} from "./lib/cli.mjs";
import { normalizeSubject } from "./lib/taxonomy.mjs";

// 得分率越低越靠前；最近一次没考的学科排在后面
const latestRate = (viewed, subject) => {
  const v = viewed[viewed.length - 1];
  return v.rates[subject] === undefined ? 1 : v.rates[subject];
};

const HELP = `成绩分析：记录各科得分，算得分率、走势、提分空间和薄弱模块

  node scores.mjs add    --student 代号 --file exam.json
  node scores.mjs add    --student 代号 --date 2026-11-20 --name 期中考试 --scores "语文:102/120,数学:88/120(有理数:8/10,方程:6/12)"
  node scores.mjs list   --student 代号
  node scores.mjs analyze --student 代号 [--last 6] [--target-rate 0.85 | --target-total 650 | --targets "数学:105,英语:110"] [--json]

--student       学生代号（ASCII 字母、数字、-、_），不要用真实姓名；不给时用 default。
--dir           档案目录，默认是工作区下的 study-tutor/。
--file          一次考试的 JSON：{ date, name, term, gradeRank, gradeSize, classRank, classSize, subjects: [...], note }。
               每科 { subject, score, full, modules }；modules 可写成 { "模块": [得分, 满分] } 或 [{ name, got, full }]。
--last          走势只看最近几次。
--target-rate   各科统一的目标得分率（如 0.85）；--target-total 按目标总分折算成统一得分率；--targets 指定某些科的目标分。
--replace       同一天、同名的考试已存在时覆盖。
得分率、名次百分比都只按录入的数字计算；薄弱模块的 60%、75% 两档是经验口径，不是官方标准。`;

// ---------- 读写 ----------

function loadBook(args) {
  const path = join(studentDir(args), "scores.json");
  if (!existsSync(path)) return { version: 1, student: studentSlug(args), exams: [] };
  const data = readJson(path);
  if (!data || typeof data !== "object" || !Array.isArray(data.exams)) die(`成绩文件格式不对（需要 exams 数组）：${path}`);
  return data;
}

function saveBook(args, book) {
  const path = join(studentDir(args), "scores.json");
  writeText(path, JSON.stringify(book, null, 2) + "\n");
  return path;
}

const isNum = (v) => typeof v === "number" && Number.isFinite(v);
const rateOf = (x) => (x.full > 0 ? x.score / x.full : null);
const sum = (list, f) => list.reduce((a, x) => a + f(x), 0);
const pp = (x) => `${x >= 0 ? "+" : "−"}${Math.abs(x * 100).toFixed(1)} 个百分点`;

// ---------- 录入 ----------

function checkScore(s, where) {
  if (!isNum(s.score) || !isNum(s.full) || s.full <= 0 || s.score < 0) die(`${where}的得分、满分要是非负数，满分要大于 0，收到的是：${s.score}/${s.full}`);
  if (s.score > s.full) die(`${where}的得分 ${s.score} 不能大于满分 ${s.full}`);
}

function normalizeModules(mod, where) {
  if (mod === undefined || mod === null) return undefined;
  const out = {};
  const put = (name, got, full) => {
    const key = String(name ?? "").trim();
    if (!key) die(`${where}的模块名不能为空`);
    const s = { score: Number(got), full: Number(full) };
    checkScore(s, `${where}的模块「${key}」`);
    out[key] = [s.score, s.full];
  };
  if (Array.isArray(mod)) {
    for (const x of mod) {
      if (!x || typeof x !== "object") die(`${where}的 modules 数组里有一项不是对象`);
      put(x.name ?? x.module ?? x.topic, x.got ?? x.score, x.full);
    }
  } else if (typeof mod === "object") {
    for (const [name, v] of Object.entries(mod)) {
      if (Array.isArray(v)) put(name, v[0], v[1]);
      else if (v && typeof v === "object") put(name, v.got ?? v.score, v.full);
      else die(`${where}的模块「${name}」要写成 [得分, 满分] 或 { got, full }`);
    }
  } else die(`${where}的 modules 要写成对象或数组`);
  return Object.keys(out).length ? out : undefined;
}

function normalizeSubjectRecord(raw, where) {
  if (!raw || typeof raw !== "object") die(`${where}不是对象`);
  if (!raw.subject) die(`${where}缺 subject（学科）`);
  const s = { subject: normalizeSubject(raw.subject), score: Number(raw.score), full: Number(raw.full) };
  checkScore(s, `${where}「${s.subject}」`);
  const modules = normalizeModules(raw.modules, `${where}「${s.subject}」`);
  if (modules) s.modules = modules;
  return s;
}

function rankOf(value, label, sizeValue, sizeLabel) {
  if (value === undefined || value === null || value === "") return [undefined, undefined];
  const rank = Number(value);
  if (!(rank >= 1)) die(`${label} 要是大于 0 的整数，收到的是：${value}`);
  if (sizeValue === undefined || sizeValue === null || sizeValue === "") return [rank, undefined];
  const size = Number(sizeValue);
  if (!(size >= rank)) die(`${sizeLabel} 不能小于 ${label}（${size} < ${rank}）`);
  return [rank, size];
}

function normalizeExam(raw, where) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) die(`${where}不是对象`);
  const d = raw.date !== undefined ? parseDate(raw.date) : null;
  if (!d) die(`${where}缺 date，或日期不是 YYYY-MM-DD：${raw.date}`);
  if (!raw.name || !String(raw.name).trim()) die(`${where}缺 name（考试名称）`);
  if (!Array.isArray(raw.subjects) || !raw.subjects.length) die(`${where}缺 subjects（各科成绩数组）`);
  const e = {
    date: fmtDate(d),
    name: String(raw.name).trim(),
    subjects: raw.subjects.map((s, i) => normalizeSubjectRecord(s, `${where}第 ${i + 1} 科`)),
  };
  const seen = new Set();
  for (const s of e.subjects) {
    if (seen.has(s.subject)) die(`${where}里「${s.subject}」出现了两次`);
    seen.add(s.subject);
  }
  if (raw.term) e.term = String(raw.term).trim();
  if (raw.note) e.note = String(raw.note).trim();
  const [gradeRank, gradeSize] = rankOf(raw.gradeRank, `${where}gradeRank（年级排名）`, raw.gradeSize, "gradeSize（年级人数）");
  const [classRank, classSize] = rankOf(raw.classRank, `${where}classRank（班级排名）`, raw.classSize, "classSize（班级人数）");
  if (gradeRank !== undefined) e.gradeRank = gradeRank;
  if (gradeSize !== undefined) e.gradeSize = gradeSize;
  if (classRank !== undefined) e.classRank = classRank;
  if (classSize !== undefined) e.classSize = classSize;
  return e;
}

/** 拆“语文:102/120,数学:88/120(有理数:8/10,方程:6/12)”：括号外的逗号分学科，括号内的逗号分模块。 */
function splitInline(text) {
  const parts = [];
  let depth = 0;
  let cur = "";
  for (const ch of String(text)) {
    if (ch === "(" || ch === "（") {
      depth++;
      cur += "(";
    } else if (ch === ")" || ch === "）") {
      depth--;
      cur += ")";
    } else if (depth === 0 && /[,，;；]/.test(ch)) {
      parts.push(cur);
      cur = "";
    } else cur += ch;
  }
  if (cur.trim()) parts.push(cur);
  return parts.map((s) => s.trim()).filter(Boolean);
}

function parseSubjectItem(item, where) {
  const clean = item.replace(/\s+/g, "").replace(/（/g, "(").replace(/）/g, ")");
  const m = /^([^:：(（]+)[:：]([\d.]+)\/([\d.]+)(?:\((.*)\))?$/.exec(clean);
  if (!m) die(`${where}要写成「学科:得分/满分」，模块写在括号里，例如 数学:88/120(方程:6/12)。收到的是：${item}`);
  const s = { subject: normalizeSubject(m[1]), score: Number(m[2]), full: Number(m[3]) };
  checkScore(s, where);
  if (m[4]) {
    s.modules = {};
    for (const part of m[4].split(/[,，]/)) {
      const mm = /^([^:：]+)[:：]([\d.]+)\/([\d.]+)$/.exec(part.trim());
      if (!mm) die(`${where}括号里的模块要写成「模块:得分/满分」，收到的是：${part}`);
      const ms = { score: Number(mm[2]), full: Number(mm[3]) };
      checkScore(ms, `${where}的模块「${mm[1]}」`);
      s.modules[mm[1]] = [ms.score, ms.full];
    }
  }
  return s;
}

function cmdAdd(book, args) {
  let exam;
  if (args.file) {
    exam = normalizeExam(readJson(String(args.file)), "考试记录");
  } else {
    if (!args.scores) die("add 需要 --file <JSON 文件>，或者 --date、--name 加 --scores");
    const d = parseDate(String(args.date));
    if (!d) die(`--date 要写成 YYYY-MM-DD，收到的是：${args.date}`);
    if (!args.name) die("add 需要 --name（考试名称）");
    const [gradeRank, gradeSize] = rankOf(args["grade-rank"], "--grade-rank（年级排名）", args["grade-size"], "--grade-size（年级人数）");
    const [classRank, classSize] = rankOf(args["class-rank"], "--class-rank（班级排名）", args["class-size"], "--class-size（班级人数）");
    exam = {
      date: fmtDate(d),
      name: String(args.name).trim(),
      subjects: splitInline(String(args.scores)).map((item, i) => parseSubjectItem(item, `--scores 第 ${i + 1} 项`)),
    };
    if (args.term) exam.term = String(args.term).trim();
    if (args.note) exam.note = String(args.note).trim();
    if (gradeRank !== undefined) exam.gradeRank = gradeRank;
    if (gradeSize !== undefined) exam.gradeSize = gradeSize;
    if (classRank !== undefined) exam.classRank = classRank;
    if (classSize !== undefined) exam.classSize = classSize;
  }
  const dup = book.exams.find((x) => x.date === exam.date && x.name === exam.name);
  if (dup) {
    if (args.replace) book.exams[book.exams.indexOf(dup)] = exam;
    else die(`已经有 ${exam.date} 的「${exam.name}」。要覆盖加 --replace。`);
  } else book.exams.push(exam);
  book.exams.sort((a, b) => a.date.localeCompare(b.date) || a.name.localeCompare(b.name, "zh"));
  const path = saveBook(args, book);
  const totalScore = sum(exam.subjects, (s) => s.score);
  const totalFull = sum(exam.subjects, (s) => s.full);
  console.log(`已${dup ? "覆盖" : "录入"} ${exam.date}「${exam.name}」，记录文件：${path}`);
  console.log(`总分 ${r1(totalScore)}/${r1(totalFull)}，得分率 ${pct(totalScore / totalFull, 1)}（${exam.subjects.length} 科）`);
  console.log(exam.subjects.map((s) => `${s.subject} ${r1(s.score)}/${r1(s.full)}（${pct(s.score / s.full)}）`).join("　"));
}

// ---------- list ----------

function cmdList(book, args) {
  const exams = book.exams.slice().sort((a, b) => a.date.localeCompare(b.date));
  if (!exams.length) return console.log("还没有成绩记录。");
  if (args.json) return console.log(JSON.stringify(exams, null, 2));
  console.log(`共 ${exams.length} 次考试`);
  console.log(
    mdTable(
      ["日期", "考试", "总分/满分", "得分率", "年级排名", "班级排名", "各科得分率"],
      exams.map((x) => {
        const ts = sum(x.subjects, (s) => s.score);
        const tf = sum(x.subjects, (s) => s.full);
        return [
          x.date,
          x.name,
          `${r1(ts)}/${r1(tf)}`,
          pct(ts / tf, 1),
          x.gradeRank ? `${x.gradeRank}/${x.gradeSize ?? "?"}` : "—",
          x.classRank ? `${x.classRank}/${x.classSize ?? "?"}` : "—",
          x.subjects.map((s) => `${s.subject} ${pct(s.score / s.full)}`).join("　"),
        ];
      }),
    ),
  );
}

// ---------- analyze ----------

function resolveTargets(book, args, latest) {
  const text = args.targets !== undefined ? String(args.targets) : null;
  if (text) {
    const map = {};
    for (const item of text.split(/[,，;；]/).map((s) => s.trim()).filter(Boolean)) {
      const m = /^([^:：]+)[:：]\s*([\d.]+)$/.exec(item);
      if (!m) die(`--targets 要写成「学科:目标分」，用逗号分开，收到的是：${item}`);
      map[normalizeSubject(m[1])] = Number(m[2]);
    }
    return { map, how: "按指定的各科目标分" };
  }
  if (args["target-rate"] !== undefined) {
    const r = Number(args["target-rate"]);
    if (!(r > 0 && r <= 1)) die("--target-rate 要写成 0 到 1 之间的小数，例如 0.85");
    return { rate: r, how: `各科统一按目标得分率 ${pct(r)}` };
  }
  if (args["target-total"] !== undefined) {
    const t = Number(args["target-total"]);
    const full = sum(latest.subjects, (s) => s.full);
    if (!(t > 0)) die("--target-total 要是正数");
    return { rate: t / full, how: `目标总分 ${r1(t)}，按各科同一得分率 ${pct(t / full, 1)} 折算（合计满分 ${r1(full)}）` };
  }
  if (book.targets && typeof book.targets === "object" && Object.keys(book.targets).length) {
    const map = {};
    for (const [k, v] of Object.entries(book.targets)) map[normalizeSubject(k)] = Number(v);
    return { map, how: "按成绩文件里保存的各科目标分" };
  }
  return null;
}

function targetFor(subject, full, targets) {
  if (!targets) return null;
  if (targets.map) return targets.map[subject] ?? null;
  return targets.rate * full;
}

const WEAK = [
  [0.6, "先补"],
  [0.75, "需巩固"],
  [Infinity, "基本掌握"],
];
const weakFlag = (rate) => WEAK.find(([limit]) => rate < limit)[1];

function cmdAnalyze(book, args) {
  if (!book.exams.length) die("还没有成绩记录，先用 add 录入一次考试。");
  const last = args.last ? Number(args.last) : 0;
  if (!(last >= 0)) die("--last 要是正整数");
  const all = book.exams.slice().sort((a, b) => a.date.localeCompare(b.date) || a.name.localeCompare(b.name, "zh"));
  const exams = last && all.length > last ? all.slice(-last) : all;
  const latest = exams[exams.length - 1];
  const targets = resolveTargets(book, args, latest);

  const viewed = exams.map((x) => {
    const ts = sum(x.subjects, (s) => s.score);
    const tf = sum(x.subjects, (s) => s.full);
    return { date: x.date, name: x.name, totalScore: r1(ts), totalFull: r1(tf), totalRate: ts / tf, x, rates: Object.fromEntries(x.subjects.map((s) => [s.subject, rateOf(s)])) };
  });
  const label = (v) => `${v.name} ${v.date.slice(5)}`;

  // 所有出现过的学科；最近一次没有的排最后
  const latestSubjects = latest.subjects.map((s) => s.subject);
  const others = [...new Set(exams.flatMap((x) => x.subjects.map((s) => s.subject)))].filter((s) => !latestSubjects.includes(s));
  const trendRows = latestSubjects
    .map((s) => ({ subject: s, cells: viewed.map((v) => (v.rates[s] === undefined ? null : v.rates[s])), latest: latestRate(viewed, s) }))
    .sort((a, b) => a.latest - b.latest)
    .concat(others.map((s) => ({ subject: s, cells: viewed.map((v) => v.rates[s] ?? null), latest: null })));

  const detail = latest.subjects
    .map((s) => {
      const target = targetFor(s.subject, s.full, targets);
      return {
        subject: s.subject,
        score: s.score,
        full: s.full,
        rate: s.score / s.full,
        headroom: s.full - s.score,
        target: target === null ? null : r1(target),
        gap: target === null ? null : r1(Math.max(0, target - s.score)),
      };
    })
    .sort((a, b) => a.rate - b.rate);

  const prev = exams.length > 1 ? exams[exams.length - 2] : null;
  const modules = [];
  for (const s of latest.subjects) {
    for (const [name, [got, full]] of Object.entries(s.modules || {})) {
      const before = prev === null ? null : (prev.subjects.find((x) => x.subject === s.subject) || {}).modules?.[name];
      modules.push({ subject: s.subject, module: name, got, full, rate: got / full, prevRate: before ? before[0] / before[1] : null });
    }
  }
  modules.sort((a, b) => a.rate - b.rate || String(a.module).localeCompare(String(b.module), "zh"));

  const ranks = viewed
    .filter((v) => v.x.gradeRank !== undefined || v.x.classRank !== undefined)
    .map((v) => ({
      exam: label(v),
      grade: v.x.gradeRank !== undefined ? `${v.x.gradeRank}/${v.x.gradeSize ?? "?"}` : "—",
      gradePct: v.x.gradeRank && v.x.gradeSize ? v.x.gradeRank / v.x.gradeSize : null,
      class: v.x.classRank !== undefined ? `${v.x.classRank}/${v.x.classSize ?? "?"}` : "—",
    }));

  const notes = [];
  if (exams.length === 1) notes.push("只有一次成绩，看不出走势；再录一次之后才能比较。");
  const changedFull = latestSubjects.filter((s) => new Set(viewed.map((v) => (v.x.subjects.find((y) => y.subject === s) || {}).full)).size > 1);
  if (changedFull.length) notes.push(`${changedFull.join("、")} 各次的满分不一样，走势表里用的是得分率，不是原始分。`);
  const weak = modules.filter((m) => m.rate < 0.6);
  if (weak.length) notes.push(`最近一次里有 ${weak.length} 个模块得分率低于 60%：${weak.slice(0, 8).map((m) => `${m.subject}·${m.module} ${pct(m.rate, 1)}`).join("，")}${weak.length > 8 ? " 等" : ""}。`);
  const fell = trendRows.filter((r) => r.latest !== null && r.cells.length > 1 && r.cells[0] !== null && r.latest - r.cells[0] < -0.05);
  if (fell.length) notes.push(`和表里第一次相比，${fell.map((r) => `${r.subject}（${pp(r.latest - r.cells[0])}）`).join("、")}下滑超过 5 个百分点。`);
  notes.push("先补哪一科不能只看得分率：还要看这科的根基在不在、满分和考试权重、孩子自己的意愿，见 study-plan-method.md 第三节（排优先级）。");
  if (targets) notes.push(`目标口径：${targets.how}。`);

  const result = {
    student: book.student,
    exams: viewed.map((v) => ({ date: v.date, name: v.name, totalScore: v.totalScore, totalFull: v.totalFull, totalRate: r1(v.totalRate * 100) / 100, rates: v.rates })),
    shownExams: exams.length,
    hiddenExams: all.length - exams.length,
    targets: targets ? { how: targets.how, map: targets.map || null, rate: targets.rate ?? null } : null,
    trend: trendRows,
    latest: detail,
    modules,
    ranks,
    notes,
  };
  if (args.json) return console.log(JSON.stringify(result, null, 2));

  const out = [];
  out.push(`# 成绩分析：${book.student}`);
  out.push("");
  out.push(`共 ${all.length} 次考试，${all.length > exams.length ? `表中取最近 ${exams.length} 次，` : ""}最近一次是 ${latest.date}「${latest.name}」。`);
  out.push("");
  out.push("## 成绩一览");
  out.push(
    mdTable(
      ["考试", "总分/满分", "总得分率", "年级排名", "班级排名"],
      viewed.map((v) => [
        label(v),
        `${v.totalScore}/${v.totalFull}`,
        pct(v.totalRate, 1),
        v.x.gradeRank !== undefined ? `${v.x.gradeRank}/${v.x.gradeSize ?? "?"}${v.x.gradeSize ? `（前 ${pct(v.x.gradeRank / v.x.gradeSize)}）` : ""}` : "—",
        v.x.classRank !== undefined ? `${v.x.classRank}/${v.x.classSize ?? "?"}` : "—",
      ]),
    ),
  );
  out.push("");
  out.push("## 各科得分率走势（最近一次最低的在最上面）");
  out.push("");
  out.push(
    mdTable(
      ["学科", ...viewed.map(label), "首尾变化"],
      trendRows.map((r) => {
        const first = r.cells.find((c) => c !== null);
        return [r.subject, ...r.cells.map((c) => (c === null ? "—" : pct(c, 1))), r.latest !== null && r.cells.length > 1 && r.cells[0] !== null ? pp(r.latest - r.cells[0]) : "—"];
      }),
    ),
  );
  out.push("");
  out.push("## 最近一次各科明细");
  out.push("");
  if (targets) out.push(`目标口径：${targets.how}。`);
  out.push(
    mdTable(
      ["学科", "得分/满分", "得分率", "离满分还差", "目标分", "距目标还差"],
      detail.map((d) => [
        d.subject,
        `${r1(d.score)}/${r1(d.full)}`,
        pct(d.rate, 1),
        r1(d.headroom),
        d.target === null ? "—" : d.target,
        d.gap === null ? "—" : d.gap > 0 ? r1(d.gap) : "已达到",
      ]),
    ),
  );
  out.push("");
  out.push("## 薄弱模块（最近一次，按得分率从低到高）");
  out.push("");
  out.push(
    modules.length
      ? mdTable(
          ["学科", "模块", "得分/满分", "得分率", "上一次", "判断"],
          modules.map((m) => [m.subject, m.module, `${r1(m.got)}/${r1(m.full)}`, pct(m.rate, 1), m.prevRate === null ? "—" : pct(m.prevRate, 1), weakFlag(m.rate)]),
        )
      : "最近一次没有录各模块的得分。能把卷子按题型或知识点拆开时，把每块的得分录进去，才能看出具体弱在哪。",
  );
  out.push("");
  if (ranks.length) {
    out.push("## 排名走势");
    out.push("");
    out.push(mdTable(["考试", "年级排名", "班级排名"], ranks.map((r) => [r.exam, r.grade, r.class])));
    out.push("");
  }
  out.push("## 提示");
  for (const note of notes) out.push(`- ${note}`);
  console.log(out.join("\n"));
}

// ---------- 入口 ----------

const args = parseArgs();
const [cmd] = args._;
if (args.help) {
  console.log(HELP);
  process.exit(0);
}
if (!cmd) {
  console.log(HELP);
  process.exit(1);
}
const book = loadBook(args);
const table = { add: cmdAdd, list: cmdList, analyze: cmdAnalyze };
if (!table[cmd]) die(`不认识的子命令「${cmd}」。可用：add、list、analyze`);
table[cmd](book, args);
