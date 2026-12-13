import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs, parseDate, fmtDate, addDays, diffDays, mdTable, num, readJsonl, appendJsonl } from "../skills/gongkao-coach/scripts/lib/cli.mjs";
import { resolveModule, buildPaper, analysisUnits, timeBudget, tierTarget, PAPERS, paperTotal, label } from "../skills/gongkao-coach/scripts/lib/exam-data.mjs";
import { tmp, write, run } from "./helpers.mjs";

test("parseArgs：--key value、--key=value、开关、重复、位置参数", () => {
  const a = parseArgs(["diagnose", "--paper", "guokao-dishi", "--target=80", "--json", "--set", "政治:1/20", "--set", "常识:1/15", "资料:2/20"]);
  assert.deepEqual(a._, ["diagnose", "资料:2/20"]);
  assert.equal(a.paper, "guokao-dishi");
  assert.equal(a.target, "80");
  assert.equal(a.json, true);
  assert.deepEqual(a.set, ["政治:1/20", "常识:1/15"]);
  assert.deepEqual(parseArgs(["--order", "资料,言语", "--json"]).order, "资料,言语");
  assert.equal(parseArgs(["-h"]).help, true);
  assert.deepEqual(parseArgs(["--", "--not-a-flag"])._, ["--not-a-flag"]);
  // 负数和看起来像值的字符串不会被当成开关
  assert.equal(parseArgs(["--shenlun", "--json"]).shenlun, true);
  // 开关后面不取值：紧跟的内容是位置参数，不能被开关吃掉
  const b = parseArgs(["diagnose", "--paper", "guokao-dishi", "--json", "政治:14/20/9", "常识:8/15/7"]);
  assert.equal(b.json, true);
  assert.deepEqual(b._, ["diagnose", "政治:14/20/9", "常识:8/15/7"]);
  assert.equal(parseArgs(["score", "--no-log", "综合分析:7"]).json, undefined);
  assert.deepEqual(parseArgs(["score", "--no-log", "综合分析:7"])._, ["score", "综合分析:7"]);
  assert.equal(parseArgs(["grade", "--no-format", "甲", "乙"])["no-format"], true);
  assert.deepEqual(parseArgs(["grade", "--no-format", "甲", "乙"])._, ["grade", "甲", "乙"]);
  assert.equal(parseArgs(["x", "--blocks", "--landscape"]).landscape, true);
  // 取值的参数照旧吃掉紧跟的值
  assert.equal(parseArgs(["--target", "80", "--json"]).target, "80");
});

test("日期：只认合法的 YYYY-MM-DD，按本地时间算天数", () => {
  assert.equal(fmtDate(parseDate("2026-12-13")), "2026-12-13");
  assert.equal(fmtDate(parseDate("2026-2-3")), "2026-02-03");
  assert.equal(parseDate("2026-02-30"), null);
  assert.equal(parseDate("2026-13-01"), null);
  assert.equal(parseDate("昨天"), null);
  assert.equal(parseDate(undefined), null);
  assert.equal(diffDays(parseDate("2026-12-13"), parseDate("2027-03-20")), 97);
  assert.equal(diffDays(parseDate("2026-12-31"), parseDate("2027-01-01")), 1);
  assert.equal(diffDays(parseDate("2028-02-28"), parseDate("2028-03-01")), 2); // 闰年
  assert.equal(fmtDate(addDays(parseDate("2026-12-31"), 1)), "2027-01-01");
});

test("mdTable：表头、分隔行、竖线转义；没有数据行时给提示", () => {
  const t = mdTable(["甲", "乙"], [["1", "x|y"], ["2", null]]);
  assert.equal(t, "| 甲 | 乙 |\n| --- | --- |\n| 1 | x\\|y |\n| 2 |  |");
  assert.equal(mdTable(["甲"], [], "（暂无）"), "（暂无）");
});

test("num：范围外的值报错退出，缺失时用默认值", () => {
  // num 报错时会退出进程，所以放到子进程里跑
  const cliUrl = new URL("../skills/gongkao-coach/scripts/lib/cli.mjs", import.meta.url).href;
  const spawn = (args) => {
    const r = spawnSync(process.execPath, ["-e", `import(${JSON.stringify(cliUrl)}).then((m) => console.log(m.num(...${JSON.stringify(args)})))`], { encoding: "utf8" });
    return { code: r.status, text: r.stdout + r.stderr };
  };
  assert.equal(num("70", "--target", { min: 0, max: 100, fallback: 65 }), 70);
  assert.equal(num(undefined, "--target", { min: 0, max: 100, fallback: 65 }), 65);
  assert.equal(num(true, "--target", { min: 0, max: 100, fallback: 65 }), 65);
  assert.equal(spawn(["999", "--target", { min: 0, max: 100 }]).code, 1);
  assert.match(spawn(["999", "--target", { min: 0, max: 100 }]).text, /--target 要在 0 到 100 之间/);
  assert.match(spawn(["abc", "--hours", { min: 1, max: 50 }]).text, /--hours 要在 1 到 50 之间/);
});

test("JSONL：追加、逐行读、坏行单独报告", () => {
  const p = join(tmp, "sub", "log.jsonl");
  appendJsonl(p, { a: 1 });
  appendJsonl(p, { a: 2 });
  appendFileSync(p, "坏行\n\n");
  const { rows, bad } = readJsonl(p);
  assert.deepEqual(rows, [{ a: 1 }, { a: 2 }]);
  assert.deepEqual(bad, [3]);
  assert.deepEqual(readJsonl(join(tmp, "nope.jsonl")), { rows: [], bad: [] });
});

test("resolveModule：各种写法都认，不认识的报错", () => {
  assert.equal(resolveModule("政治理论"), "政治");
  assert.equal(resolveModule("常识"), "常识");
  assert.equal(resolveModule("言语理解与表达"), "言语");
  assert.equal(resolveModule("判断.图形"), "判断.图形");
  assert.equal(resolveModule("判断图形"), "判断.图形");
  assert.equal(resolveModule("图形推理"), "判断.图形");
  assert.equal(resolveModule("判断/逻辑"), "判断.逻辑");
  assert.equal(resolveModule(" 资料分析 "), "资料");
  assert.throws(() => resolveModule("面试"), /不认识的模块名：面试/);
  assert.equal(label("判断.逻辑"), "逻辑判断");
  assert.equal(label("资料"), "资料分析");
});

test("内置卷：题量和国考公告一致", () => {
  assert.equal(paperTotal(PAPERS["guokao-fusheng"]), 135);
  assert.equal(paperTotal(PAPERS["guokao-dishi"]), 130);
  assert.equal(paperTotal(PAPERS["guokao-zhifa"]), 130);
  assert.equal(paperTotal(PAPERS["guokao-2024-fusheng"]), 135);
  assert.equal(paperTotal(PAPERS["guokao-2024-dishi"]), 130);
  assert.equal(PAPERS["guokao-fusheng"].counts["政治"], 20);
  assert.equal(PAPERS["guokao-fusheng"].counts["判断.类比"], 5);
  assert.equal(PAPERS["guokao-dishi"].counts["数量"], 10);
  assert.equal(PAPERS["guokao-2024-fusheng"].counts["言语"], 40);
  for (const p of Object.values(PAPERS)) {
    assert.equal(p.minutes, 120);
    assert.ok(p.verified);
  }
});

test("buildPaper：--paper 和 --custom，以及各种报错", () => {
  const p = buildPaper({ paper: "guokao-dishi" });
  assert.equal(p.id, "guokao-dishi");
  assert.equal(p.counts["数量"], 10);
  p.counts["数量"] = 99; // 改返回值不能影响内置数据
  assert.equal(PAPERS["guokao-dishi"].counts["数量"], 10);
  const c = buildPaper({ custom: "政治:20,常识：15,言语:30,数量:10,判断.图形:10,判断.定义:10,判断.类比:5,判断.逻辑:10,资料:20", minutes: "120", name: "自建卷" });
  assert.equal(c.id, "custom");
  assert.equal(c.minutes, 120);
  assert.equal(c.name, "自建卷");
  assert.equal(c.verified, null);
  assert.equal(paperTotal(c), 130);
  const err = (args, re) => assert.throws(() => buildPaper(args), re);
  err({}, /没有指定卷子/);
  err({ paper: "nope" }, /不认识的卷子：nope/);
  err({ custom: "判断:35,判断.图形:10" }, /不能都给/);
  err({ custom: "资料:0" }, /题量必须是正整数/);
  err({ custom: "资料:1.5" }, /--custom 里看不懂/);
  err({ custom: "面试:10" }, /不认识的模块名/);
  err({ custom: "资料:20", minutes: "0" }, /考试时长要大于 0/);
  err({ custom: "资料:20", minutes: "abc" }, /考试时长要大于 0/);
  err({ custom: "  " }, /卷子上一道题都没有/);
});

test("analysisUnits：每题分值归一化到整卷 100 分；判断推理可拆可合", () => {
  const paper = buildPaper({ paper: "guokao-fusheng" });
  const split = analysisUnits(paper, { collapse: false });
  assert.equal(split.length, 9);
  assert.ok(Math.abs(split.reduce((a, u) => a + u.total * u.w, 0) - 100) < 1e-9);
  assert.ok(split.find((u) => u.unit === "资料").w > split.find((u) => u.unit === "常识").w);
  const merged = analysisUnits(paper, { collapse: true });
  assert.equal(merged.length, 6);
  assert.ok(Math.abs(merged.reduce((a, u) => a + u.total * u.w, 0) - 100) < 1e-9);
  const pd = merged.find((u) => u.unit === "判断");
  // 合并后的每题分值是四个子模块按题量加权的平均
  const expected = (10 * 0.7 + 10 * 0.7 + 5 * 0.6 + 10 * 0.8) / 35;
  assert.ok(Math.abs(pd.rel - expected) < 1e-12);
  assert.equal(pd.info.targetSec, (10 * 45 + 10 * 55 + 5 * 30 + 10 * 70) / 35);
  assert.equal(pd.info.base, 1);
});

test("timeBudget：加起来等于总时长减缓冲；数量关系只按 65% 的题分配", () => {
  const paper = buildPaper({ paper: "guokao-dishi" });
  const units = analysisUnits(paper, { collapse: true });
  const b = timeBudget(paper, units, 5);
  assert.ok(Math.abs(Object.values(b).reduce((a, x) => a + x, 0) - 115 * 60) < 1e-6);
  assert.ok(Math.abs(timeBudget(paper, units, 0)["资料"] - timeBudget(paper, units, 30)["资料"] * (120 / 90)) < 1e-6);
  const num = units.find((u) => u.unit === "数量");
  assert.equal(num.info.coverage, 0.65);
  assert.ok(b["数量"] < b["言语"]);
});

test("tierTarget：三档目标和合并后的判断推理", () => {
  const paper = buildPaper({ paper: "guokao-dishi" });
  assert.equal(tierTarget(70, "资料", paper), 0.9);
  assert.equal(tierTarget(60, "资料", paper), 0.8);
  assert.ok(tierTarget(80, "资料", paper) > tierTarget(70, "资料", paper));
  assert.equal(tierTarget(70, "判断", paper), (10 * 0.75 + 10 * 0.8 + 5 * 0.85 + 10 * 0.7) / 35);
  assert.throws(() => tierTarget(65, "资料", paper), /没有这个分档/);
  // 自定义卷上判断推理只有一个总数时取 0.7
  assert.equal(tierTarget(70, "判断", buildPaper({ custom: "判断:30,资料:20" })), 0.7);
});

test("脚本的帮助信息都能正常输出", () => {
  for (const s of ["xingce-diagnose.mjs", "study-plan.mjs", "shenlun-grade.mjs", "interview-score.mjs"]) {
    const r = run(s, ["--help"]);
    assert.equal(r.code, 0, `${s} --help 退出码 ${r.code}`);
    assert.ok(r.stdout.trim().length > 100, `${s} 的帮助太短`);
  }
  // 不带参数直接运行时给出用法而不是崩溃
  const d = run("xingce-diagnose.mjs", []);
  assert.equal(d.code, 1);
  assert.match(d.text, /没有指定卷子/);
  const p = run("study-plan.mjs", []);
  assert.equal(p.code, 1);
  assert.match(p.text, /必须给考试日期/);
});
