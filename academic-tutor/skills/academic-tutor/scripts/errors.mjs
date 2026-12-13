#!/usr/bin/env node
// 错题账本：记错题、按间隔排复习、统计错因分布、导出错题本。零依赖，需要 Node.js 18 及以上。
//
//   node errors.mjs add    --student xiaoming --file items.json [--on 2026-12-13]
//   node errors.mjs list   --student xiaoming [--subject 数学] [--type C] [--topic 判别式] [--status active|mastered|all] [--limit 20] [--json]
//   node errors.mjs stats  --student xiaoming [--since 2026-09-01] [--until 2026-12-31] [--subject 数学] [--json]
//   node errors.mjs due    --student xiaoming [--on 2026-12-13] [--limit 10] [--json]
//   node errors.mjs review --student xiaoming --id 3,5 --result pass|fail [--on 2026-12-14]
//   node errors.mjs render --student xiaoming [--out 错题本.md] [--status active|all] [--subject 数学]
//
// 账本在 工作区/study-tutor/<学生代号>/errors.json，--dir 可改。
// 复习间隔默认 1、3、7、15、30 天：重做通过进下一档，失败退回第一档，全部通过记为已掌握。
// 间隔是经验值，不是官方标准。

import { existsSync } from "node:fs";
import { join } from "node:path";
import {
  parseArgs, die, readJson, writeText, today, parseDate, fmtDate, addDays, diffDays, pct, mdTable, trunc,
  studentDir, studentSlug,
} from "./lib/cli.mjs";
import { ERROR_TYPES, TYPE_CODES, typeCode, isCarelessLabel, normalizeSubject, EVIDENCE, evidenceCode } from "./lib/taxonomy.mjs";

const DEFAULT_INTERVALS = [1, 3, 7, 15, 30];
const KEEP = ["date", "subject", "topic", "question", "myAnswer", "answer", "type", "cause", "fix", "evidence", "confidence", "difficulty", "source", "tags", "hint"];
const STATUSES = ["active", "mastered", "all"];

const HELP = `错题账本：记错题、排复习、统计错因、导出错题本

  node errors.mjs add    --student 代号 --file items.json [--on YYYY-MM-DD]
  node errors.mjs list   --student 代号 [--subject 数学] [--type C] [--topic 关键词] [--status active|mastered|all] [--limit 20] [--json]
  node errors.mjs stats  --student 代号 [--since YYYY-MM-DD] [--until YYYY-MM-DD] [--subject 数学] [--on YYYY-MM-DD] [--json]
  node errors.mjs due    --student 代号 [--on YYYY-MM-DD] [--limit 10] [--json]
  node errors.mjs review --student 代号 --id 3,5 --result pass|fail [--on YYYY-MM-DD]
  node errors.mjs render --student 代号 [--out 错题本.md] [--status active|all] [--subject 数学] [--on YYYY-MM-DD]

--student  学生代号（ASCII 字母、数字、-、_），不要用真实姓名；不给时用 default。
--dir      档案目录，默认是工作区下的 study-tutor/。
--file     要入账的 JSON：一个对象、一个数组，或 { "intervals": [...], "entries": [...] }。
           每条要有 date、subject、topic、type、cause；建议再写 question、myAnswer、answer、fix、evidence。
--on       入账日或复习日，默认今天。
错因口径：K 概念不清、R 审题偏差、M 方法缺失、C 运算失误、T 迁移受阻、F 规范丢分、S 状态影响、U 待定。
复习间隔默认 1、3、7、15、30 天：重做通过进下一档，失败退回第一档，全部通过记为已掌握。间隔是经验值，不是官方标准。`;

// ---------- 读写 ----------

function loadLedger(args) {
  const path = join(studentDir(args), "errors.json");
  if (!existsSync(path)) {
    return { version: 1, student: studentSlug(args), intervals: DEFAULT_INTERVALS.slice(), entries: [] };
  }
  const data = readJson(path);
  if (!data || typeof data !== "object" || !Array.isArray(data.entries)) die(`账本格式不对（需要 entries 数组）：${path}`);
  if (!Array.isArray(data.intervals) || !data.intervals.length || data.intervals.some((n) => !(n >= 1))) data.intervals = DEFAULT_INTERVALS.slice();
  return data;
}

function saveLedger(args, ledger) {
  const path = join(studentDir(args), "errors.json");
  writeText(path, JSON.stringify(ledger, null, 2) + "\n");
  return path;
}

/** 读一个可选的日期参数；不给返回 null，写错格式直接报错。 */
function dateArg(value, label) {
  if (value === undefined) return null;
  const d = parseDate(String(value));
  if (!d) die(`${label} 要写成 YYYY-MM-DD，收到的是：${value}`);
  return d;
}

const typeName = (code) => (ERROR_TYPES[code] ? `${code} ${ERROR_TYPES[code].name}` : String(code));
const isActive = (e) => (e.status || "active") === "active";

/** 知识点的第一级（“一元二次方程·判别式”取“一元二次方程”）。 */
const topicHead = (t) => {
  const head = String(t || "").split(/[·/／→]/).map((s) => s.trim()).filter(Boolean);
  return head[0] || String(t || "").trim();
};

function countBy(list, keyFn, weight = 1) {
  const m = new Map();
  for (const e of list) {
    const k = keyFn(e);
    if (k === null || k === undefined || k === "") continue;
    m.set(k, (m.get(k) || 0) + (typeof weight === "function" ? weight(e) : weight));
  }
  return [...m.entries()].map(([key, n]) => ({ key, n })).sort((a, b) => b.n - a.n || String(a.key).localeCompare(String(b.key), "zh"));
}

// ---------- add ----------

function normalizeEntry(raw, i, anchor) {
  const where = `第 ${i + 1} 条`;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) die(`${where}不是对象`);
  const e = {};
  for (const k of KEEP) if (raw[k] !== undefined && raw[k] !== null && raw[k] !== "") e[k] = raw[k];

  const d = e.date !== undefined ? parseDate(e.date) : null;
  if (e.date !== undefined && !d) die(`${where}的 date「${e.date}」不是有效日期`);
  if (d && diffDays(anchor, d) > 0) die(`${where}的 date「${e.date}」晚于入账日 ${fmtDate(anchor)}`);
  e.date = d ? fmtDate(d) : fmtDate(anchor);

  if (!e.subject) die(`${where}缺 subject（学科）`);
  e.subject = normalizeSubject(e.subject);
  if (!e.topic) die(`${where}缺 topic（知识点）`);
  e.topic = String(e.topic).trim();
  if (!e.type) die(`${where}缺 type（错因）`);
  if (isCarelessLabel(e.type)) {
    die(
      `${where}的错因写的是「${e.type}」。粗心不是归因结论：先找到第一处出错的位置，再判断是审题偏差（R）、运算失误（C）、规范丢分（F）还是状态影响（S）；证据不够就写 U 待定。`,
    );
  }
  const code = typeCode(e.type);
  if (!code) die(`${where}的错因「${e.type}」不在口径里。可用：${TYPE_CODES.map(typeName).join("、")}`);
  e.type = code;
  if (!e.cause) die(`${where}缺 cause（一句话说清为什么会错）`);
  e.cause = String(e.cause).trim();

  e.evidence = evidenceCode(e.evidence);
  if (code === "U") e.confidence = "low";
  if (!e.confidence) e.confidence = e.evidence === "self" || e.evidence === "draft" ? "medium" : "low";
  if (!["high", "medium", "low"].includes(e.confidence)) die(`${where}的 confidence 只能是 high、medium 或 low，收到的是：${e.confidence}`);
  if (e.difficulty !== undefined) {
    const n = Number(e.difficulty);
    if (!(n >= 1 && n <= 5)) die(`${where}的 difficulty 要在 1 到 5 之间，收到的是：${e.difficulty}`);
    e.difficulty = n;
  }
  if (e.tags !== undefined) e.tags = [].concat(e.tags).map((t) => String(t).trim());
  return e;
}

function cmdAdd(ledger, args) {
  if (!args.file) die("add 需要 --file <JSON 文件>");
  const input = readJson(String(args.file));
  const anchor = dateArg(args.on, "--on") || new Date();
  const anchorIso = fmtDate(anchor);

  let list;
  let intervals = null;
  if (Array.isArray(input)) list = input;
  else if (input && Array.isArray(input.entries)) {
    list = input.entries;
    intervals = input.intervals;
  } else if (input && typeof input === "object") list = [input];
  else die("--file 的内容要是一个对象、一个数组，或 { \"intervals\": [...], \"entries\": [...] }");
  if (!list.length) die("--file 里没有错题条目");
  if (intervals !== undefined && intervals !== null) {
    if (!Array.isArray(intervals) || !intervals.length || intervals.some((n) => !(Number(n) >= 1))) {
      die("intervals 要是正整数数组，例如 [1, 3, 7, 15, 30]");
    }
    ledger.intervals = intervals.map(Number);
  }

  let nextId = ledger.entries.reduce((m, e) => Math.max(m, e.id || 0), 0) + 1;
  const added = [];
  list.forEach((raw, i) => {
    const e = normalizeEntry(raw, i, anchor);
    e.id = nextId++;
    e.addedOn = anchorIso;
    e.stage = 0;
    e.fails = 0;
    e.reviews = [];
    e.status = "active";
    e.due = fmtDate(addDays(anchor, ledger.intervals[0]));
    ledger.entries.push(e);
    added.push(e);
  });
  const path = saveLedger(args, ledger);

  const first = added[0];
  const last = added[added.length - 1];
  const range = first.id === last.id ? `第 ${first.id} 号` : `第 ${first.id}–${last.id} 号`;
  console.log(`已入账 ${added.length} 条（${range}），账本：${path}`);
  const noQuestion = added.filter((e) => !e.question).length;
  if (noQuestion) console.log(`注意：有 ${noQuestion} 条没写题目原文（question），导出错题本时没法重做，建议补上。`);
  console.log("");
  console.log(
    mdTable(
      ["编号", "下次复习", "学科", "知识点", "错因", "归因依据"],
      added.map((e) => [e.id, e.due, e.subject, trunc(e.topic, 24), typeName(e.type), EVIDENCE[e.evidence]]),
    ),
  );
}

// ---------- 筛选 ----------

function pick(ledger, args, statusDefault = "active") {
  const since = dateArg(args.since, "--since");
  const until = dateArg(args.until, "--until");
  if (since && until && fmtDate(since) > fmtDate(until)) die("--since 不能晚于 --until");
  const subject = args.subject ? normalizeSubject(String(args.subject)) : null;
  let type = null;
  if (args.type !== undefined) {
    type = typeCode(String(args.type));
    if (!type) die(`--type 认不出「${args.type}」。可用：${TYPE_CODES.map(typeName).join("、")}`);
  }
  const topic = args.topic ? String(args.topic).trim().toLowerCase() : null;
  const status = args.status ? String(args.status) : statusDefault;
  if (!STATUSES.includes(status)) die("--status 只能是 active、mastered 或 all");
  return ledger.entries.filter(
    (e) =>
      (!since || e.date >= fmtDate(since)) &&
      (!until || e.date <= fmtDate(until)) &&
      (!subject || normalizeSubject(e.subject) === subject) &&
      (!type || e.type === type) &&
      (!topic || String(e.topic || "").toLowerCase().includes(topic)) &&
      (status === "all" || (e.status || "active") === status),
  );
}

function limitOf(args) {
  if (args.limit === undefined) return Infinity;
  const n = Number(args.limit);
  if (!(n >= 1)) die("--limit 要是正整数");
  return n;
}

// ---------- list ----------

function cmdList(ledger, args) {
  const rows = pick(ledger, args).slice().sort((a, b) => a.date.localeCompare(b.date) || a.id - b.id).slice(0, limitOf(args));
  if (args.json) return console.log(JSON.stringify(rows, null, 2));
  console.log(`共 ${rows.length} 道`);
  console.log(
    mdTable(
      ["编号", "日期", "学科", "知识点", "错因", "下次复习", "状态"],
      rows.map((e) => [e.id, e.date, e.subject, trunc(e.topic, 24), typeName(e.type), e.status === "mastered" ? "—" : e.due, e.status === "mastered" ? "已掌握" : "复习中"]),
    ),
  );
}

// ---------- stats ----------

function cmdStats(ledger, args) {
  const rows = pick(ledger, args, "all");
  const n = rows.length;
  const asOf = args.on ? fmtDate(dateArg(args.on, "--on")) : today();
  const dates = rows.map((e) => e.date).sort();
  const from = dates[0] || null;
  const to = dates[dates.length - 1] || null;
  const mastered = rows.filter((e) => e.status === "mastered").length;
  const overdue = rows.filter((e) => isActive(e) && e.due && e.due < asOf).length;

  const bySubject = countBy(rows, (e) => e.subject);
  const byType = countBy(rows, (e) => e.type);
  const failsBySubject = countBy(rows, (e) => e.subject, (e) => e.fails || 0);
  const masteredBySubject = countBy(rows, (e) => e.subject, (e) => (e.status === "mastered" ? 1 : 0));
  const byEvidence = countBy(rows, (e) => e.evidence || "unknown");

  const matrix = bySubject.map(({ key }) => {
    const cells = TYPE_CODES.map((c) => rows.filter((e) => e.subject === key && e.type === c).length);
    return { subject: key, cells, total: cells.reduce((a, b) => a + b, 0) };
  });
  const typeUsed = TYPE_CODES.map((c, i) => ({ code: c, n: matrix.reduce((a, r) => a + r.cells[i], 0) })).filter((t) => t.n > 0);

  const groups = new Map();
  for (const e of rows) {
    const head = topicHead(e.topic);
    if (!groups.has(head)) groups.set(head, { head, subject: e.subject, n: 0, fails: 0, subs: new Map(), types: new Map() });
    const g = groups.get(head);
    g.n += 1;
    g.fails += e.fails || 0;
    g.subs.set(e.topic, (g.subs.get(e.topic) || 0) + 1);
    g.types.set(e.type, (g.types.get(e.type) || 0) + 1);
  }
  const topics = [...groups.values()]
    .map((g) => ({
      topic: g.head,
      subject: g.subject,
      n: g.n,
      fails: g.fails,
      mainType: [...g.types.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0][0],
      sub: [...g.subs.entries()].sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0]), "zh"))[0][0],
    }))
    .sort((a, b) => b.n + b.fails - (a.n + a.fails) || String(a.topic).localeCompare(String(b.topic), "zh"));

  const months = new Map();
  const bucket = (k) => {
    if (!months.has(k)) months.set(k, { month: k, added: 0, pass: 0, fail: 0 });
    return months.get(k);
  };
  for (const e of rows) {
    bucket(e.date.slice(0, 7)).added += 1;
    for (const r of e.reviews || []) {
      const k = String(r.date || "").slice(0, 7);
      if (!/^\d{4}-\d{2}$/.test(k)) continue;
      bucket(k)[r.result === "pass" ? "pass" : "fail"] += 1;
    }
  }
  const trend = [...months.values()].sort((a, b) => a.month.localeCompare(b.month)).map((t) => ({ ...t, rate: t.pass + t.fail ? t.pass / (t.pass + t.fail) : null }));

  const notes = [];
  for (const { key, n: k } of byType) {
    if (k / Math.max(n, 1) >= 0.3 && key !== "U") notes.push(`「${ERROR_TYPES[key].name}」占 ${pct(k / n)}（${k} 道）：${ERROR_TYPES[key].fix}。`);
  }
  const weakEvidence = byEvidence.filter((x) => x.key === "compare" || x.key === "unknown").reduce((a, x) => a + x.n, 0);
  if (n && weakEvidence / n >= 0.5) notes.push(`有 ${weakEvidence} 道（${pct(weakEvidence / n)}）的归因只凭答案对照或依据不明，是推断。让学生保留解题过程，或讲一下当时怎么想的，归因才靠得住。`);
  const pending = byType.find((x) => x.key === "U");
  if (pending) notes.push(`有 ${pending.n} 道还是「待定」，要问过学生当时的思路再归因。`);
  if (overdue) notes.push(`有 ${overdue} 道到了复习时间还没重做，见 errors.mjs due。`);
  if (n > 0 && n < 10) notes.push(`样本只有 ${n} 道，占比只能当参考，先逐题看，不要急着下结论。`);
  if (!n) notes.push("这个范围内没有错题记录。");

  const result = {
    student: ledger.student,
    range: { from, to, count: n },
    active: n - mastered,
    mastered,
    overdue,
    bySubject,
    byType,
    matrix,
    types: typeUsed.map((t) => t.code),
    topics,
    byEvidence,
    trend,
    notes,
  };
  if (args.json) return console.log(JSON.stringify(result, null, 2));

  const out = [];
  out.push(`# 错题统计：${ledger.student}`);
  out.push("");
  out.push(
    `范围：${from ? `${from} 至 ${to}` : "（空）"}（按错题日期），共 ${n} 道；复习中 ${n - mastered} 道，已掌握 ${mastered} 道，逾期未复习 ${overdue} 道（截至 ${asOf}）。`,
  );
  out.push("");
  out.push("## 按学科");
  out.push(
    mdTable(
      ["学科", "错题", "占比", "重做失败", "已掌握"],
      bySubject.map((s) => [
        s.key,
        s.n,
        pct(s.n / Math.max(n, 1)),
        (failsBySubject.find((x) => x.key === s.key) || {}).n || 0,
        (masteredBySubject.find((x) => x.key === s.key) || {}).n || 0,
      ]),
    ),
  );
  out.push("");
  out.push("## 按错因");
  out.push(
    mdTable(
      ["错因", "错题", "占比", "指什么", "怎么纠正"],
      byType.map((t) => [typeName(t.key), t.n, pct(t.n / Math.max(n, 1)), ERROR_TYPES[t.key].meaning, ERROR_TYPES[t.key].fix]),
    ),
  );
  out.push("");
  out.push("## 学科 × 错因");
  out.push(
    mdTable(
      ["学科", ...typeUsed.map((t) => t.code), "合计"],
      matrix.filter((r) => r.total).map((r) => {
        const picked = TYPE_CODES.map((c, i) => (typeUsed.some((t) => t.code === c) ? r.cells[i] : null)).filter((v) => v !== null);
        return [r.subject, ...picked, r.total];
      }),
    ),
  );
  out.push("");
  out.push("## 知识点排行（错题数加重做失败次数，多的在前）");
  out.push(
    mdTable(
      ["知识点", "学科", "错题", "重做失败", "主要错因", "细分举例"],
      topics.slice(0, 15).map((t) => [t.topic, t.subject, t.n, t.fails, t.mainType ? typeName(t.mainType) : "—", t.sub === t.topic ? "—" : t.sub]),
    ),
  );
  if (topics.length > 15) out.push("", `共 ${topics.length} 个知识点，表中只列前 15 个；完整排行用 --json 取。`);
  out.push("");
  out.push("## 归因依据");
  out.push(mdTable(["依据", "道数", "占比"], byEvidence.map((x) => [EVIDENCE[x.key] || x.key, x.n, pct(x.n / Math.max(n, 1))])));
  out.push("");
  out.push("## 按月趋势");
  out.push(
    mdTable(
      ["月份", "新增错题", "重做通过", "重做失败", "通过率"],
      trend.map((t) => [t.month, t.added, t.pass, t.fail, t.rate === null ? "—" : pct(t.rate)]),
    ),
  );
  out.push("");
  out.push("## 提示");
  for (const note of notes) out.push(`- ${note}`);
  console.log(out.join("\n"));
}

// ---------- due ----------

function cmdDue(ledger, args) {
  const on = dateArg(args.on, "--on") || new Date();
  const onIso = fmtDate(on);
  const rows = ledger.entries
    .filter((e) => isActive(e) && e.due && e.due <= onIso)
    .sort((a, b) => a.due.localeCompare(b.due) || a.id - b.id);
  const overdue = rows.filter((e) => e.due < onIso).length;
  const shown = rows.slice(0, limitOf(args));
  if (args.json) return console.log(JSON.stringify({ on: onIso, total: rows.length, overdue, items: shown }, null, 2));
  console.log(`${onIso} 的复习清单：共 ${rows.length} 道，其中逾期 ${overdue} 道。`);
  console.log("");
  console.log(
    mdTable(
      ["编号", "应复习", "逾期天数", "第几次", "学科", "知识点", "错因", "题目"],
      shown.map((e) => [e.id, e.due, diffDays(parseDate(e.due), on), (e.stage || 0) + 1, e.subject, trunc(e.topic, 18), typeName(e.type), trunc(e.question || "（未记录题目）", 28)]),
    ),
  );
  if (shown.length < rows.length) console.log("", `表中只列了前 ${shown.length} 道，其余用 --limit 调整。`);
  const bySubject = countBy(rows, (e) => e.subject);
  if (bySubject.length) console.log("", `按学科：${bySubject.map((s) => `${s.key} ${s.n} 道`).join("，")}`);
  if (shown.length) {
    console.log("", "重做后记结果（通过进下一档，失败退回第一档）：");
    console.log(`  node errors.mjs review --student ${ledger.student} --id ${shown.slice(0, 3).map((e) => e.id).join(",")} --result pass`);
  }
}

// ---------- review ----------

function cmdReview(ledger, args) {
  if (args.id === undefined) die("review 需要 --id，例如 --id 3 或 --id 3,5,7");
  const result = args.result === undefined ? undefined : String(args.result).toLowerCase();
  if (!["pass", "fail"].includes(result)) die("--result 只能是 pass 或 fail");
  const on = dateArg(args.on, "--on") || new Date();
  const onIso = fmtDate(on);
  const ids = String(args.id)
    .split(/[,，\s]+/)
    .map((s) => Number(s.trim()))
    .filter((s) => s !== "");
  if (!ids.length || ids.some((id) => !Number.isInteger(id))) die(`--id 要是编号，例如 --id 3 或 --id 3,5,7，收到的是：${args.id}`);
  const lines = [];
  for (const id of ids) {
    const e = ledger.entries.find((x) => x.id === id);
    if (!e) {
      lines.push(`第 ${id} 号：账本里没有这一条`);
      continue;
    }
    if (!isActive(e)) {
      lines.push(`第 ${id} 号：已经是「已掌握」，不用再复习`);
      continue;
    }
    e.reviews = e.reviews || [];
    e.reviews.push({ date: onIso, result });
    if (result === "pass") {
      e.stage = (e.stage || 0) + 1;
      if (e.stage >= ledger.intervals.length) {
        e.status = "mastered";
        e.due = null;
        lines.push(`第 ${id} 号（${e.subject} ${trunc(e.topic, 16)}）：通过，${ledger.intervals.length} 档都过了，记为已掌握`);
      } else {
        e.due = fmtDate(addDays(on, ledger.intervals[e.stage]));
        lines.push(`第 ${id} 号（${e.subject} ${trunc(e.topic, 16)}）：通过，第 ${e.stage + 1} 次复习在 ${e.due}`);
      }
    } else {
      e.stage = 0;
      e.fails = (e.fails || 0) + 1;
      e.due = fmtDate(addDays(on, ledger.intervals[0]));
      lines.push(`第 ${id} 号（${e.subject} ${trunc(e.topic, 16)}）：没做出来，退回第一档，下次复习 ${e.due}。过两天还错，说明归因没找准，重新分析这一题`);
    }
  }
  const path = saveLedger(args, ledger);
  console.log(lines.join("\n"));
  console.log(`账本已更新：${path}`);
}

// ---------- render ----------

const reviewLog = (e) => (e.reviews || []).map((r) => `${r.date} ${r.result === "pass" ? "通过" : "失败"}`).join("；");

function cmdRender(ledger, args) {
  const onIso = args.on ? fmtDate(dateArg(args.on, "--on") || new Date()) : today();
  const status = args.status ? String(args.status) : "active";
  if (!STATUSES.includes(status)) die("--status 只能是 active 或 all");
  const rows = ledger.entries
    .filter((e) => normalizeSubject(e.subject) !== "" && (status === "all" || (e.status || "active") === status))
    .filter((e) => !args.subject || normalizeSubject(e.subject) === normalizeSubject(String(args.subject)))
    .sort((a, b) => a.subject.localeCompare(b.subject, "zh") || topicHead(a.topic).localeCompare(topicHead(b.topic), "zh") || (a.due || "9999").localeCompare(b.due || "9999") || a.id - b.id);
  const dueNow = rows.filter((e) => isActive(e) && e.due && e.due <= onIso);
  const upcoming = rows.filter((e) => isActive(e) && e.due && e.due > onIso).sort((a, b) => a.due.localeCompare(b.due));

  const out = [];
  out.push(`# 错题本：${ledger.student}`);
  out.push("");
  out.push(`生成日期 ${onIso}。共 ${rows.length} 道，其中复习中 ${rows.filter(isActive).length} 道，已掌握 ${rows.filter((e) => e.status === "mastered").length} 道。`);
  out.push("");
  out.push("怎么用：先看第二部分，把答案遮住重做一遍；做完再翻第三部分对答案、看归因。重做通过或失败的，都要记回账本，复习间隔才会跟着调整。");
  out.push("");
  out.push("## 一、复习清单");
  out.push("");
  out.push(`到 ${onIso} 为止该重做的有 ${dueNow.length} 道：`);
  out.push("");
  out.push(
    mdTable(
      ["编号", "应复习", "逾期天数", "第几次", "学科", "知识点"],
      dueNow.map((e) => [e.id, e.due, diffDays(parseDate(e.due), parseDate(onIso)), (e.stage || 0) + 1, e.subject, e.topic]),
    ),
  );
  out.push("");
  if (upcoming.length) {
    out.push("之后的安排：");
    out.push("");
    out.push(mdTable(["应复习", "道数", "编号"], countBy(upcoming, (e) => e.due).sort((a, b) => a.key.localeCompare(b.key)).map((x) => [x.key, x.n, upcoming.filter((e) => e.due === x.key).map((e) => e.id).join("、")])));
    out.push("");
  }

  out.push("## 二、题目（先自己做）");
  if (!rows.length) out.push("", "（没有符合条件的错题）");
  // 标题前只留一个空行
  const gap = () => {
    if (out.length && out[out.length - 1] !== "") out.push("");
  };
  let lastSubject = null;
  let lastHead = null;
  for (const e of rows) {
    const head = topicHead(e.topic);
    if (e.subject !== lastSubject || head !== lastHead) {
      gap();
      out.push(`### ${e.subject} · ${head}`);
      out.push("");
      lastSubject = e.subject;
      lastHead = head;
    }
    out.push(`**[${e.id}] ${e.date}　${typeName(e.type)}${e.difficulty ? `　难度 ${e.difficulty}/5` : ""}${e.source ? `　${e.source}` : ""}`);
    out.push("");
    out.push(`题目：${e.question || "（未记录题目原文）"}`);
    if (e.myAnswer) out.push("", `你的答案：${e.myAnswer}`);
    if (e.hint) out.push("", `提示：${e.hint}`);
    out.push("");
  }

  out.push("## 三、答案与归因");
  out.push("");
  for (const e of rows) {
    out.push(`**[${e.id}] ${e.subject} · ${e.topic}**`);
    out.push("");
    out.push(`- 正确答案：${e.answer || "（未记录）"}`);
    out.push(`- 错因：${typeName(e.type)}——${e.cause}`);
    out.push(`- 怎么纠正：${e.fix || "（未记录）"}`);
    out.push(`- 归因依据：${EVIDENCE[e.evidence] || EVIDENCE.unknown}${e.confidence === "low" ? "（把握不大，是推断）" : ""}`);
    out.push(`- 复习记录：${(e.reviews || []).length ? reviewLog(e) : "还没复习过"}${isActive(e) ? `；下一次复习应在 ${e.due} 前` : "；已掌握"}`);
    out.push("");
  }
  const md = out.join("\n") + "\n";
  if (args.out) {
    const path = writeText(String(args.out), md);
    console.log(`已写入：${path}（${rows.length} 道，到期待复习 ${dueNow.length} 道）`);
  } else console.log(md);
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
const ledger = loadLedger(args);
const table = { add: cmdAdd, list: cmdList, stats: cmdStats, due: cmdDue, review: cmdReview, render: cmdRender };
if (!table[cmd]) die(`不认识的子命令「${cmd}」。可用：add、list、stats、due、review、render`);
table[cmd](ledger, args);
