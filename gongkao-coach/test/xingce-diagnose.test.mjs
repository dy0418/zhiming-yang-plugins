import test from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { existsSync } from "node:fs";
import { run, runJson, write, near, tmp } from "./helpers.mjs";

// 一套国考市地级卷的样例成绩：政治 14/20、常识 8/15、言语 22/30、数量 4/7、判断四个子模块、资料 16/20
const SUB = ["政治:14/20/9", "常识:8/15/7", "言语:22/30/30", "数量:4/7/14", "判断.图形:7/10/9", "判断.定义:7/10/10", "判断.类比:3/5/4", "判断.逻辑:5/10/14", "资料:16/20/33"];
const FLAT = ["政治:14/20/9", "常识:8/15/7", "言语:22/30/30", "数量:4/7/14", "判断:22/35/37", "资料:16/20/33"];
const S = "xingce-diagnose.mjs";
const diagnose = (args) => runJson(S, ["diagnose", "--json", ...args]);

test("diagnose：判断细到子模块时，估分、优先级、用时都算得对", () => {
  const d = diagnose(["--paper", "guokao-dishi", ...SUB]);
  assert.equal(d.paper.questions, 130);
  assert.equal(d.paper.minutes, 120);
  assert.equal(d.units.length, 9);
  assert.equal(d.totals.correct, 86);
  assert.equal(d.totals.attempted, 127);
  // 每题分值按整卷归一化：全对正好 100 分
  assert.ok(near(d.units.reduce((a, u) => a + u.total * u.w, 0), 100, 1e-9));
  assert.ok(near(d.totals.estWeighted, d.units.reduce((a, u) => a + u.correct * u.w, 0), 1e-9));
  assert.ok(near(d.totals.estEqual, (86 / 130) * 100, 1e-9));
  const by = Object.fromEntries(d.units.map((u) => [u.unit, u]));
  // 可挽回按“离目标还差的分”算：政治理论 14 题已超过 70 分档的 13 题，记 0
  assert.equal(by["政治"].recoverable, 0);
  assert.equal(by["判断.逻辑"].gap, 2);
  assert.equal(by["资料"].gap, 2);
  // 优先级按可挽回从大到小
  assert.deepEqual(d.priority, [...d.units].sort((a, b) => b.recoverable - a.recoverable).map((u) => u.unit));
  assert.equal(d.priority[0], "资料");
  assert.equal(d.priority[1], "判断.逻辑");
  // 用时：数量关系 14 分钟，建议 8.3 分钟，超时 5 分钟以上
  assert.ok(by["数量"].overMin > 5);
  assert.match(by["数量"].advice, /超时/);
  assert.equal(by["数量"].blank, 3);
});

test("diagnose：Markdown 报告有完整的几节，估分注明不是官方分数", () => {
  const r = run(S, ["diagnose", "--paper", "guokao-dishi", ...SUB]);
  assert.equal(r.code, 0, r.text);
  for (const part of ["# 行测诊断：国考行测·市地级以下综合管理类", "**估分**", "**最该先补的三处**", "## 分模块", "## 提分优先级", "## 配速检查点", "## 说明"]) {
    assert.ok(r.stdout.includes(part), `缺少：${part}`);
  }
  // 检查点按模块汇总，子模块计时也把判断推理合成一块
  assert.ok(r.stdout.includes("政治理论 → 常识判断 → 资料分析 → 言语理解 → 判断推理 → 数量关系"));
  assert.match(r.stdout, /\| 判断推理 \| 120 \| /);
  assert.ok(r.stdout.includes("不是官方分数"));
});

test("diagnose：判断给整体、没记用时时也能出结果", () => {
  const f = diagnose(["--paper", "guokao-dishi", ...FLAT]);
  assert.equal(f.units.length, 6);
  assert.equal(f.totals.correct, 86);
  assert.ok(near(f.units.find((u) => u.unit === "判断").acc, 22 / 35));
  assert.equal(f.totals.minutes, 130);
  const n = diagnose(["--paper", "guokao-dishi", "政治:14/20", "常识:8/15", "言语:22/30", "数量:4/7", "判断:22/35", "资料:16/20"]);
  assert.equal(n.totals.minutes, null);
  assert.ok(n.units.every((u) => u.minutes === null && u.secPerQ === null && u.overMin === null));
  const r = run(S, ["diagnose", "--paper", "guokao-dishi", "政治:14/20", "常识:8/15", "言语:22/30", "数量:4/7", "判断:22/35", "资料:16/20"]);
  assert.ok(r.stdout.includes("没有记录各模块用时"));
});

test("diagnose：模块名可以用全称，分隔符可以用中文冒号", () => {
  // 开关 --json 放在做题记录前面，不能把第一条记录吃掉
  const lead = runJson(S, ["diagnose", "--paper", "guokao-dishi", "--json", ...FLAT]);
  assert.equal(lead.totals.correct, 86);
  assert.ok(lead.units.every((u) => u.attempted > 0));
  const a = diagnose(["--paper", "guokao-dishi", "政治理论：14/20/9", "常识判断:8/15/7", "言语理解与表达:22/30/30", "数量关系:4/7/14", "图形推理:7/10/9", "定义判断:7/10/10", "类比推理:3/5/4", "逻辑判断:5/10/14", "资料分析:16/20/33"]);
  assert.equal(a.totals.correct, 86);
  assert.equal(a.units.length, 9);
});

test("diagnose：2024 年度及以前的旧题型卷和自定义卷", () => {
  const old = diagnose(["--paper", "guokao-2024-fusheng", "常识:10/20", "言语:28/40", "数量:5/8", "判断:28/40", "资料:17/20"]);
  assert.equal(old.paper.questions, 135);
  assert.ok(!old.units.some((u) => u.unit === "政治"));
  assert.equal(old.units.find((u) => u.unit === "数量").blank, 7);
  assert.equal(old.units.find((u) => u.unit === "数量").advice.includes("只做了 8/15 题"), true);

  const c = diagnose(["--custom", "政治:15,常识:15,言语:35,数量:15,判断:35,资料:20", "--minutes", "120", "--name", "某省卷", "政治:9/15", "常识:7/15", "言语:26/35", "数量:6/9", "判断:24/35", "资料:16/20"]);
  assert.equal(c.paper.id, "custom");
  assert.equal(c.paper.questions, 135);
  assert.equal(c.paper.name, "某省卷");
  assert.equal(c.paper.verified, null);

  // 换目标分档，目标分随之变化
  const f = diagnose(["--paper", "guokao-dishi", ...FLAT]);
  const hi = diagnose(["--paper", "guokao-dishi", "--target", "80", ...FLAT]);
  const lo = diagnose(["--paper", "guokao-dishi", "--target", "60", ...FLAT]);
  assert.ok(lo.totals.targetScore < f.totals.targetScore && f.totals.targetScore < hi.totals.targetScore);
  assert.equal(hi.target, 80);
  // 没做的模块（整块 0 题）排在最该先补的位置
  const none = diagnose(["--paper", "guokao-dishi", "常识:8/15", "言语:22/30", "数量:4/7", "判断:22/35", "资料:16/20"]);
  assert.equal(none.priority[0], "政治");
  assert.equal(none.units.find((u) => u.unit === "政治").attempted, 0);
});

test("diagnose：输入有问题时报错并说清原因", () => {
  const bad = (args, re) => {
    const r = run(S, ["diagnose", ...args]);
    assert.equal(r.code, 1, `应当报错：${args.join(" ")}`);
    assert.match(r.text, re);
  };
  bad(["--paper", "guokao-dishi"], /没有做题记录/);
  bad(["--paper", "nope", "政治:1/20"], /不认识的卷子：nope/);
  bad(["政治:1/20"], /没有指定卷子/);
  bad(["--paper", "guokao-dishi", "判断.图形:7/10", "判断:22/35"], /不能混着给/);
  bad(["--paper", "guokao-dishi", "资料:25/20"], /对题数大于做题数/);
  bad(["--paper", "guokao-dishi", "资料:16/25"], /做题数 25 超过这张卷子的题量 20/);
  bad(["--paper", "guokao-dishi", "资料:x/y"], /看不懂这条做题记录/);
  bad(["--paper", "guokao-dishi", "运气:1/20"], /不认识的模块名：运气/);
  bad(["--paper", "guokao-dishi", "资料:16/20", "资料分析:15/20"], /资料分析 给了两次/);
  bad(["--paper", "guokao-dishi", "--target", "75", "资料:16/20"], /--target 只支持 60、70、80/);
  bad(["--paper", "guokao-2024-dishi", "政治:1/20"], /这张卷子上没有政治理论/);
  bad(["--custom", "判断:35,判断.图形:10", "资料:16/20"], /不能都给/);
  bad(["--custom", "资料:abc", "资料:16/20"], /--custom 里看不懂/);
  bad(["--custom", "资料:0", "资料:16/20"], /题量必须是正整数/);
});

test("pace：各模块时间加起来等于总时长减涂卡", () => {
  const p = runJson(S, ["pace", "--paper", "guokao-fusheng", "--json"]);
  assert.equal(p.bufferMin, 5);
  assert.equal(p.paper.questions, 135);
  assert.deepEqual(p.order.map((o) => o.unit), ["政治", "常识", "资料", "言语", "判断", "数量"]);
  assert.equal(p.order[5].doCount, 10); // 15 题只做约 65%
  assert.ok(p.order.every((o, i) => i === 0 || o.cumulativeMin >= p.order[i - 1].cumulativeMin));
  assert.ok(near(p.finishMin, 115, 0.6));

  const q = runJson(S, ["pace", "--paper", "guokao-dishi", "--order", "资料分析,言语,判断,政治,常识,数量关系", "--json"]);
  assert.deepEqual(q.order.map((o) => o.unit), ["资料", "言语", "判断", "政治", "常识", "数量"]);
  assert.ok(near(q.order.reduce((a, o) => a + o.minutes, 0), 115, 0.6));
  assert.ok(near(q.order[q.order.length - 1].cumulativeMin, 115, 0.6));
  assert.equal(q.order[0].secPerQ, 87);

  const old = runJson(S, ["pace", "--paper", "guokao-2024-dishi", "--buffer", "0", "--order", "常识,资料,言语,判断,数量", "--json"]);
  assert.equal(old.order.length, 5);
  assert.ok(near(old.finishMin, 120, 0.6));
  // 默认顺序里带政治理论，旧题型卷没有这个模块：自动去掉
  const oldDefault = runJson(S, ["pace", "--paper", "guokao-2024-dishi", "--json"]);
  assert.deepEqual(oldDefault.order.map((o) => o.unit), ["常识", "资料", "言语", "判断", "数量"]);
});

test("pace：Markdown 和报错", () => {
  const r = run(S, ["pace", "--paper", "guokao-dishi"]);
  assert.equal(r.code, 0, r.text);
  assert.ok(r.stdout.includes("# 配速表：国考行测·市地级以下综合管理类（130 题，120 分钟）"));
  assert.ok(r.stdout.includes("| 顺序 | 模块 | 题量 |"));
  assert.ok(r.stdout.includes("做完时（开考第）"));
  const e = run(S, ["pace", "--paper", "guokao-dishi", "--order", "资料,言语"]);
  assert.equal(e.code, 1);
  assert.match(e.text, /作答顺序里少了 政治理论/);
  const d = run(S, ["pace", "--paper", "guokao-dishi", "--order", "资料,资料,言语,判断,政治,常识,数量"]);
  assert.equal(d.code, 1);
  assert.match(d.text, /有模块重复/);
  const x = run(S, ["pace", "--paper", "guokao-dishi", "--order", "资料,言语,判断,政治,常识,数量,面试"]);
  assert.equal(x.code, 1);
  assert.match(x.text, /不认识的模块名：面试/);
});

test("errors：记录、按模块和错因统计、按日期筛选", () => {
  const dir = join(tmp, "errors-a");
  const add = (...parts) => run(S, ["errors", "--dir", dir, "--add", parts.join("|")]);
  assert.equal(add("资料", "增长率", "计算失误", "2024国考第116题", "把基期当成了现期").code, 0);
  add("资料", "比重", "时间不够，没做完");
  add("判断.逻辑", "翻译推理", "不会，没有思路");
  add("言语", "逻辑填空", "看错了关联词");
  add("资料", "增长率", "公式忘了");
  add("资料分析", "混合增速", "");

  const e = runJson(S, ["errors", "--dir", dir, "--json"]);
  assert.equal(e.total, 6);
  const m = Object.fromEntries(e.modules.map((x) => [x.module, x]));
  assert.equal(m["资料分析"].n, 4);
  assert.equal(m["逻辑判断"].n, 1);
  assert.equal(m["言语理解"].n, 1);
  assert.deepEqual(e.causes, { 计算失误: 1, 时间不足: 1, 方法不会: 1, 审题失误: 1, 知识遗忘: 1, 其他: 1 });
  assert.equal(e.topTopics[0].topic, "增长率");
  assert.equal(e.topTopics[0].n, 2);

  const text = run(S, ["errors", "--dir", dir]);
  assert.equal(text.code, 0, text.text);
  for (const part of ["# 错题本统计（6 条）", "## 按模块", "## 高频考点", "## 错因与对策", "每天 10 分钟速算"]) assert.ok(text.stdout.includes(part), part);

  // 手写的记录文件：带日期，混入一行坏数据
  const dirB = join(tmp, "errors-b");
  write(
    "errors-b/error-log.jsonl",
    [
      JSON.stringify({ date: "2026-12-01", module: "资料", topic: "增长率", cause: "计算失误" }),
      "这不是 JSON",
      JSON.stringify({ date: "2026-12-12", module: "资料", topic: "增长率", cause: "审题失误" }),
      JSON.stringify({ topic: "没有模块字段" }),
      JSON.stringify({ date: "2026-12-13", module: "自己起的模块名", topic: "x", cause: "粗心" }),
      "",
    ].join("\n")
  );
  const s = runJson(S, ["errors", "--dir", dirB, "--since", "2026-12-10", "--json"]);
  assert.equal(s.total, 2);
  assert.equal(s.skipped, 1);
  assert.equal(s.causes["审题失误"], 1);
  assert.equal(s.causes["粗心大意"], 1);
  assert.ok(existsSync(join(dirB, "error-log.jsonl")));

  const bad = run(S, ["errors", "--dir", dirB, "--since", "2026-13-40"]);
  assert.equal(bad.code, 1);
  assert.match(bad.text, /--since 要写成 YYYY-MM-DD/);
  const short = run(S, ["errors", "--dir", dir, "--add", "只有一段"]);
  assert.equal(short.code, 1);
});

test("errors：错题本为空时给提示", () => {
  const r = run(S, ["errors", "--dir", join(tmp, "errors-empty")]);
  assert.equal(r.code, 0, r.text);
  assert.ok(r.stdout.includes("错题本还是空的"));
});
