import test from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { readFileSync } from "node:fs";
import { run, runJson, write, near, tmp } from "./helpers.mjs";

const S = "study-plan.mjs";
const START = ["--start", "2026-12-13"];
const EXAM = ["--exam", "2027-03-20"]; // 97 天，约 14 周；开始那天是周日
const plan = (args) => runJson(S, [...START, ...EXAM, "--json", ...args]);
const ALLOC = ["言语", "数量", "判断", "资料", "shenlun", "mem"];

function allocSum(wk) {
  return ALLOC.reduce((a, k) => a + wk.alloc[k], 0);
}

test("plan：97 天、默认时间给法，阶段和每周课时都对", () => {
  const p = plan([]);
  assert.equal(p.days, 97);
  assert.equal(p.weeks, 14);
  assert.equal(p.exam, "2027-03-20");
  assert.equal(p.examWeekday, "周六");
  assert.deepEqual(
    p.phases.map((x) => [x.phase, x.weeks]),
    [
      ["基础", 4],
      ["强化", 5],
      ["冲刺", 4],
      ["调整", 1],
    ]
  );
  assert.equal(p.schedule.length, 14);
  assert.equal(p.schedule[0].from, "2026-12-13");
  assert.equal(p.schedule[13].to, "2027-03-19"); // 考试前一天
  assert.deepEqual(
    p.schedule.map((w) => w.phase),
    [...Array(4).fill("基础"), ...Array(5).fill("强化"), ...Array(4).fill("冲刺"), "调整"]
  );
  // 休息日落在周日：第一周从周日开始，那天休息，所以 6 个学习日 × 3 小时
  assert.equal(p.schedule[0].studyDays, 6);
  assert.equal(p.schedule[0].hours, 18);
  assert.equal(p.schedule[1].hours, 18);
  for (const wk of p.schedule) assert.ok(near(allocSum(wk), wk.hours, 0.4), `第 ${wk.week} 周课时合计 ${allocSum(wk)} ≠ ${wk.hours}`);
  // 没有诊断数据时每周课时比例一致（最后一周不满七天，课时按天折算，不比）
  assert.ok(p.schedule.slice(0, -1).every((wk) => wk.alloc["资料"] === p.schedule[0].alloc["资料"]));
  assert.ok(p.schedule[13].alloc["资料"] < p.schedule[0].alloc["资料"]);
  assert.equal(p.shareSource, "没有诊断数据，按题量和经验基数分");
  assert.ok(near(Object.values(p.shares).reduce((a, b) => a + b, 0), 1, 1e-9));
  assert.equal(p.baseline, null);
  // 第 1 周先摸底；调整阶段在最后一周
  assert.match(p.schedule[0].focus, /摸底/);
  assert.match(p.schedule[13].focus, /作息/);
  assert.equal(p.milestones.at(-1).date, "2027-03-19");
  assert.ok(p.totals.mem > 0 && p.totals.shenlun > 0 && p.totals.xingce > 0);
  // 政治理论加常识每天固定 30 分钟：第一周 6 个学习日共 3 小时
  assert.equal(p.schedule[0].alloc.mem, 3);
});

test("plan：在职（工作日和周末时长不同）和每周总时长两种给法", () => {
  const w = plan(["--weekday", "2", "--weekend", "7"]);
  assert.equal(w.schedule[0].hours, 24); // 周日 7 + 周一到周五 10 + 周六 7
  assert.equal(w.schedule[0].studyDays, 7);
  assert.match(w.timeModel, /工作日每天 2 小时，周末每天 7 小时/);
  assert.ok(near(w.totals.xingce + w.totals.shenlun + w.totals.mem, w.totalHours, 0.5));

  const h = plan(["--hours", "21"]);
  assert.ok(near(h.schedule[0].hours, 21, 0.1));
  assert.ok(near(h.schedule[13].hours, 18, 0.1)); // 最后一周只有 6 天

  const d = plan(["--daily", "4", "--rest", "2"]);
  assert.equal(d.schedule[0].studyDays, 5); // 周日、周六休息
  assert.equal(d.schedule[0].hours, 20);
});

test("plan：有诊断数据时给离目标远的模块多分课时", () => {
  const baseline = write(
    "diag.json",
    JSON.stringify({
      units: [
        { unit: "政治", correct: 12, attempted: 20 },
        { unit: "常识", correct: 7, attempted: 15 },
        { unit: "言语", correct: 22, attempted: 30 },
        { unit: "数量", correct: 4, attempted: 7 },
        { unit: "判断", correct: 22, attempted: 35 },
        { unit: "资料", correct: 16, attempted: 20 },
      ],
    })
  );
  const b = plan(["--baseline", baseline]);
  assert.match(b.shareSource, /按诊断结果对 70 分档的差距倾斜/);
  // 资料分析每题分值最高、最容易提分，判断推理离目标差的题最多；数量关系已达标，只留基础课时
  assert.ok(b.shares["资料"] > b.shares["判断"]);
  assert.ok(b.shares["判断"] > b.shares["言语"]);
  assert.ok(b.shares["数量"] < b.shares["言语"]);
  const base = plan([]);
  assert.ok(b.shares["资料"] > base.shares["资料"]);
  assert.ok(b.shares["言语"] < base.shares["言语"]);
  assert.equal(b.baseline["判断推理"], "63%（22/35）");
  assert.equal(b.baseline["资料分析"], "80%（16/20）");

  // 也接受“模块: 正确率”的简单写法
  const simple = write("simple.json", JSON.stringify({ 资料分析: 0.6, 言语理解: 0.9, 判断推理: 0.9, 数量关系: 0.9 }));
  const s = plan(["--baseline", simple]);
  assert.match(s.shareSource, /诊断/);
  assert.ok(s.shares["资料"] > 0.6);
  assert.equal(s.baseline["资料分析"], "60%");

  // 诊断数据里行测四个模块都已达标：退回按题量分
  const done = write("done.json", JSON.stringify({ 言语: 0.95, 数量: 0.95, 判断: 0.95, 资料: 0.98 }));
  const d = plan(["--baseline", done]);
  assert.equal(d.shareSource, "没有诊断数据，按题量和经验基数分");
});

test("plan：手动比例、申论占比、政治常识时长", () => {
  const f = plan(["--focus", "资料:3", "--focus", "数量:1"]);
  assert.equal(f.shareSource, "按手动给的比例");
  assert.ok(near(f.shares["资料"], 0.75, 1e-9));
  assert.ok(near(f.shares["数量"], 0.25, 1e-9));
  assert.equal(f.shares["言语"], 0);

  const base = plan([]);
  const s = plan(["--shenlun", "50"]);
  assert.ok(s.totals.shenlun / s.totals.xingce > base.totals.shenlun / base.totals.xingce);
  const m = plan(["--daily-mem", "60"]);
  assert.ok(m.totals.mem > base.totals.mem);
});

test("plan：长周期和短周期", () => {
  const long = runJson(S, [...START, "--exam", "2028-11-26", "--json"]);
  assert.equal(long.weeks, 102);
  assert.deepEqual(
    long.phases.map((x) => [x.phase, x.weeks]),
    [
      ["基础", 36],
      ["强化", 36],
      ["冲刺", 22],
      ["调整", 8],
    ]
  );
  assert.equal(long.schedule.length, 102); // JSON 里始终是完整的周表
  const longMd = run(S, [...START, "--exam", "2028-11-26"]);
  assert.ok(longMd.stdout.includes("之后各周的课时分配与上面相同"));
  assert.equal((longMd.stdout.match(/\| \d+ \| \d\d\/\d\d–/g) || []).length, 12); // 周表只列前 12 周

  const ten = runJson(S, [...START, "--exam", "2026-12-23", "--json"]);
  assert.deepEqual(
    ten.phases.map((x) => [x.phase, x.weeks]),
    [
      ["冲刺", 1],
      ["调整", 1],
    ]
  );
  const one = runJson(S, [...START, "--exam", "2026-12-20", "--json"]);
  assert.deepEqual(one.phases.map((x) => x.phase), ["冲刺"]);
  assert.equal(one.schedule.length, 1);
});

test("plan：Markdown 和 --out", () => {
  const out = join(tmp, "out", "plan.md");
  const r = run(S, [...START, ...EXAM, "--name", "2027省考联考", "--out", out]);
  assert.equal(r.code, 0, r.text);
  assert.ok(r.stdout.includes("已写入"));
  const md = readFileSync(out, "utf8");
  assert.ok(md.startsWith("# 备考规划：2027省考联考\n"));
  for (const part of ["**考试日期**：2027-03-20（周六）", "## 一、阶段划分", "## 二、每周安排（单位：小时）", "## 三、每日模板", "## 四、里程碑", "## 说明", "**冲刺**"]) {
    assert.ok(md.includes(part), `缺少：${part}`);
  }
  // 阶段小标签前面留了空行
  assert.ok(md.includes("\n\n**冲刺**\n"));
  // 没给名字时标题用考试日期
  const noname = run(S, [...START, ...EXAM]);
  assert.ok(noname.stdout.startsWith("# 备考规划：2027-03-20 的考试备考"));
});

test("plan：输入有问题时报错并说清原因", () => {
  const r = (args, re) => {
    const x = run(S, [...START, ...args]);
    assert.equal(x.code, 1, `应当报错：${args.join(" ")}`);
    assert.match(x.text, re);
  };
  r(["--exam", "2026-12-01"], /不晚于开始日期/);
  r(["--exam", "2026-12-13"], /不晚于开始日期/);
  r(["--exam", "2027-02-30"], /必须给考试日期/);
  r([], /必须给考试日期/);
  r(["--exam", "2027-03-20", "--start", "昨天"], /--start 要写成 YYYY-MM-DD/);
  r(["--exam", "2027-03-20", "--weekday", "2"], /--weekday 和 --weekend 要一起给/);
  r(["--exam", "2027-03-20", "--weekday", "2", "--weekend", "7", "--hours", "20"], /不能和 --daily、--hours、--rest 混用/);
  r(["--exam", "2027-03-20", "--daily", "0"], /--daily/);
  r(["--exam", "2027-03-20", "--focus", "申论:3"], /--focus 只用于行测的训练模块/);
  r(["--exam", "2027-03-20", "--focus", "资料:abc"], /--focus 写成 模块:比例/);
  r(["--exam", "2027-03-20", "--focus", "资料:-1"], /--focus 写成 模块:比例/);
  r(["--exam", "2027-03-20", "--focus", "面试:2"], /--focus 只用于行测的训练模块/);
  r(["--exam", "2027-03-20", "--shenlun", "95"], /--shenlun/);
  r(["--exam", "2027-03-20", "--target", "75"], /--target 只支持 60、70、80/);
  r(["--exam", "2027-03-20", "--baseline", join(tmp, "nope.json")], /找不到文件/);
  const junk = write("junk.json", JSON.stringify({ hello: "world" }));
  r(["--exam", "2027-03-20", "--baseline", junk], /没有可用的数据/);
  const broken = write("broken.json", "{ 不是 JSON");
  r(["--exam", "2027-03-20", "--baseline", broken], /不是合法的 JSON/);
});
