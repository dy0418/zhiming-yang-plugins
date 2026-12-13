#!/usr/bin/env node
// 法定期间与指定期限的计算。零依赖，需要 Node.js 18 及以上。
//
//   node deadline-calc.mjs <起始事件日> <数量+单位> [--count-from next|same] [--no-extend]
//                          [--holidays 2026-01-01,2026-01-02,…|A..B] [--workdays 2026-02-07,…] [--json] [--show]
//
//   起始事件日  触发期间开始计算的事实发生日，如判决书送达日、知道权利被侵害之日、合同约定的付款日。
//   数量+单位   15日、6个月、3年、20个工作日（也可写 15天、6个自然月）。
//
// 计算规则（与《民法典》第十编第十章、《民事诉讼法》关于期间的规定一致）：
//   1. 起始日不计入，从次日起算（--count-from same 改为当日计入，适用于当事人另有约定或法律另有规定的情形）。
//   2. 按日计算：起算日后数满 N 日，第 N 日为最后一日。
//   3. 按月、按年计算：以起始日在到期月的对应日为最后一日；到期月没有这一天的，以该月最后一日为最后一日。
//   4. 最后一日是休息日的，顺延到休息日结束后的第一个工作日（--no-extend 取消顺延）。
//   5. 工作日：跳过周六、周日，以及用 --holidays 传入的节假日；用 --workdays 传入的调休上班日照常计入。
//
// 脚本只知道周六、周日是休息日。法定节假日和调休安排每年由国务院办公厅另行通知，
// 期间落在节假日前后时，先查当年的安排，再用 --holidays、--workdays 传进来重算。

const DAY = 86400000;
const WEEK = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];

const out = (s = "") => process.stdout.write(s + "\n");
function fail(msg) {
  console.error(msg);
  process.exit(1);
}

function toDate(s) {
  const m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s);
  if (!m) fail(`无法识别日期「${s}」，请写成 YYYY-MM-DD`);
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  if (d.getUTCFullYear() !== Number(m[1]) || d.getUTCMonth() !== Number(m[2]) - 1 || d.getUTCDate() !== Number(m[3])) fail(`「${s}」不是有效的日期`);
  return d;
}
const ymd = (d) => d.toISOString().slice(0, 10);
const addDays = (d, n) => new Date(d.getTime() + n * DAY);
const daysInMonth = (y, m) => new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
const diffDays = (a, b) => Math.round((b.getTime() - a.getTime()) / DAY);

function addMonths(d, n) {
  const first = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + n, 1));
  return new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth(), Math.min(d.getUTCDate(), daysInMonth(first.getUTCFullYear(), first.getUTCMonth()))));
}

function parseArgs(argv) {
  const pos = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const next = argv[i + 1];
      flags[a.slice(2)] = next !== undefined && !next.startsWith("--") ? argv[++i] : true;
    } else pos.push(a);
  }
  return { pos, flags };
}

// 日期列表：逗号分隔，支持 A..B 表示一段
function parseDates(v) {
  if (v === undefined || v === true) return new Set();
  const set = new Set();
  for (const part of String(v).split(/[,，、\s]+/).filter(Boolean)) {
    const range = /^(\d{4}-\d{1,2}-\d{1,2})\.\.(\d{4}-\d{1,2}-\d{1,2})$/.exec(part);
    if (range) {
      for (let d = toDate(range[1]); d <= toDate(range[2]); d = addDays(d, 1)) set.add(ymd(d));
    } else set.add(ymd(toDate(part)));
  }
  return set;
}

function calc({ event, count, unit, countFrom, extend, holidays, workdays }) {
  const isOff = (d) => {
    const w = d.getUTCDay();
    if (workdays.has(ymd(d))) return false;
    if (holidays.has(ymd(d))) return true;
    return w === 0 || w === 6;
  };
  const from = countFrom === "same" ? event : addDays(event, 1);
  let last;
  const counted = [];
  if (unit === "日") {
    last = addDays(from, count - 1);
  } else if (unit === "月" || unit === "年") {
    last = addMonths(event, unit === "月" ? count : count * 12);
    if (countFrom === "same") last = addDays(last, -1);
  } else {
    let n = 0;
    for (let d = from; n < count; d = addDays(d, 1)) {
      if (!isOff(d)) {
        n++;
        counted.push(d);
      }
    }
    last = counted[counted.length - 1];
  }
  const nominal = last;
  if (extend) while (isOff(last)) last = addDays(last, 1);
  return { from, nominal, last, counted };
}

function main() {
  const { pos, flags } = parseArgs(process.argv.slice(2));
  if (pos.length < 2 || flags.help === true) {
    out("用法：node deadline-calc.mjs <起始事件日 YYYY-MM-DD> <数量+单位，如 15日、6个月、3年、20个工作日>");
    out("      [--count-from next|same] [--no-extend] [--holidays 日期,日期或A..B] [--workdays 日期,日期] [--show] [--json]");
    process.exit(pos.length ? 0 : 1);
  }
  const event = toDate(pos[0]);
  const m = /^(\d{1,5})(日|天|个月|月|年|个工作日|工作日)$/.exec(pos[1].replace(/\s+/g, ""));
  if (!m || Number(m[1]) === 0) fail(`无法识别期间「${pos[1]}」，请写成 15日、6个月、3年、20个工作日`);
  const count = Number(m[1]);
  const rawUnit = m[2];
  const unit = /日|天/.test(rawUnit) ? (rawUnit.includes("工作") ? "工作日" : "日") : rawUnit === "年" ? "年" : "月";
  if (flags["count-from"] !== undefined && !["next", "same"].includes(flags["count-from"])) fail("--count-from 只能是 next（默认，起始日不计入）或 same（起始日计入）");
  const holidays = parseDates(flags.holidays);
  const workdays = parseDates(flags.workdays);
  const today = new Date(Date.UTC(new Date().getFullYear(), new Date().getMonth(), new Date().getDate()));
  const r = calc({
    event,
    count,
    unit,
    countFrom: flags["count-from"] === "same" ? "same" : "next",
    extend: flags.extend !== true && flags["no-extend"] !== true,
    holidays,
    workdays,
  });
  const period = `${count} ${unit}`;
  const result = {
    起始事件日: ymd(event),
    星期: WEEK[event.getUTCDay()],
    期间: period,
    起算日: ymd(r.from),
    起始日计入: flags["count-from"] === "same",
    期间的最后一日: ymd(r.nominal),
    最后一日星期: WEEK[r.nominal.getUTCDay()],
    是否顺延: ymd(r.last) !== ymd(r.nominal),
    届满日: ymd(r.last),
    届满日星期: WEEK[r.last.getUTCDay()],
    距今天数: diffDays(today, r.last),
    已计入节假日: [...holidays].filter((d) => !workdays.has(d)).length,
    已计入调休上班日: workdays.size,
  };
  if (flags.json === true) return out(JSON.stringify(result, null, 2));

  out(`起始事件日：${result.起始事件日}（${result.星期}）　期间：${period}　起算：${result.起始日计入 ? "当日" : "次日"}（${result.起始日计入 ? "起始日计入" : "起始日不计入"}）`);
  out(`期间的最后一日：${result.期间的最后一日}（${result.最后一日星期}）`);
  if (result.是否顺延) out(`最后一日是休息日，顺延至：${result.届满日}（${result.届满日星期}）`);
  else out(`届满日：${result.届满日}（${result.届满日星期}）`);
  const left = result.距今天数;
  out(`距今天（${ymd(today)}）：${left > 0 ? `还有 ${left} 天` : left === 0 ? "就是今天" : `已过去 ${-left} 天`}`);
  if (unit === "工作日" && flags.show === true) out(`计入的工作日：${r.counted.map(ymd).join("、")}`);

  const notes = [];
  notes.push("期间的最后一日的截止时间为二十四时（《民法典》第二百零三条第一款）。");
  if (unit !== "工作日") notes.push("诉讼期间不包括在途时间，诉讼文书在期满前交邮的，不算过期（《民事诉讼法》第八十五条）。这条规则只适用于诉讼期间；仲裁、行政复议等期间是否同样处理，看各自的程序规定。");
  if (holidays.size || workdays.size) {
    notes.push(`已按传入的安排计算：节假日 ${result.已计入节假日} 天，调休上班日 ${result.已计入调休上班日} 天。`);
  } else {
    notes.push("只按周六、周日计算休息日，没有扣除法定节假日，也没有计入调休上班日。届满日落在春节、清明、劳动节、端午、中秋、国庆等假期前后时，先查国务院办公厅当年的节假日安排，再用 --holidays、--workdays 传入后重算。");
  }
  if (!result.是否顺延 && flags["no-extend"] === true) notes.push("按 --no-extend 没有顺延。");
  out("\n提示：");
  for (const n of notes) out("- " + n);
}

main();
