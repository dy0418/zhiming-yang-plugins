import test from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { existsSync, readFileSync, appendFileSync } from "node:fs";
import { run, runJson, tmp } from "./helpers.mjs";

const S = "interview-score.mjs";
const EIGHT = "综合分析:7,言语表达:7,应变:6,计划组织:6,人际交往:7,岗位匹配:7,情绪控制:7,举止仪表:8";
const ALL = "综合分析:9,言语表达:9,应变:9,计划组织:9,人际交往:9,岗位匹配:9,情绪控制:9,专业能力:9,举止仪表:9";
const allAt = (n) => ALL.replace(/:9/g, `:${n}`);
const score = (args) => runJson(S, ["score", "--no-log", "--json", ...args]);

test("score：九项要素按权重合成百分制总分，并记入档案", () => {
  const dir = join(tmp, "iv-a");
  const r = runJson(S, ["score", "--dir", dir, "--scores", EIGHT, "--form", "结构化", "--note", "第 2 套", "--tag", "社会现象", "--tag", "第2套", "--json"]);
  // (7×25 + 7×15 + 6×12 + 6×12 + 7×12 + 7×6 + 7×8 + 8×5) ÷ 95 × 10
  assert.equal(r.total, 68);
  assert.equal(r.level, "中等");
  assert.equal(r.form, "结构化");
  assert.equal(r.profileName, "结构化面试·通用测评要素");
  assert.deepEqual(r.weakest, ["综合分析", "应变", "计划组织"]);
  assert.deepEqual(r.tags, ["社会现象", "第2套"]);
  assert.equal(r.note, "第 2 套");
  assert.equal(r.sessionNo, 1);
  assert.equal(r.coverage, 95); // 专业能力没评
  assert.equal(r.dims.length, 9);
  const by = Object.fromEntries(r.dims.map((d) => [d.dim, d]));
  assert.equal(by["专业能力"].score, null);
  assert.equal(by["专业能力"].weight, null);
  assert.equal(by["专业能力"].band, "未评");
  assert.equal(by["综合分析"].weight, 26.3);
  assert.equal(by["举止仪表"].gapToTarget, 0);
  assert.equal(by["综合分析"].name, "综合分析能力");
  assert.ok(by["综合分析"].lost > by["言语表达"].lost);
  assert.match(by["综合分析"].drill, /复述/);

  const log = join(dir, "interview-log.jsonl");
  assert.ok(existsSync(log));
  const rec = JSON.parse(readFileSync(log, "utf8").trim().split("\n")[0]);
  assert.equal(rec.total, 68);
  assert.equal(rec.scores["综合分析"], 7);
  assert.match(rec.date, /^\d{4}-\d{2}-\d{2}$/);
  assert.match(rec.time, /^\d{2}:\d{2}$/);

  const md = run(S, ["score", "--dir", dir, "--scores", EIGHT]);
  assert.equal(md.code, 0, md.text);
  assert.ok(md.stdout.startsWith("# 面试评分：结构化（结构化面试·通用测评要素）"));
  for (const part of ["**总分**：68 / 100", "**等级**：中等", "**最拉分的要素**：综合分析能力", "## 分项", "## 最该练的三项", "## 记录", "（第 2 次）", "人发〔2001〕65号"]) {
    assert.ok(md.stdout.includes(part), `缺少：${part}`);
  }
});

test("score：--no-log 不写记录", () => {
  const r = run(S, ["score", "--dir", join(tmp, "iv-nolog"), "--no-log", "--scores", EIGHT, "--json"]);
  assert.equal(r.code, 0, r.text);
  assert.equal(JSON.parse(r.stdout).loggedTo, null);
  assert.ok(!existsSync(join(tmp, "iv-nolog", "interview-log.jsonl")));
});

test("score：等级线", () => {
  const level = (n) => score(["--scores", allAt(n)]).level;
  assert.equal(level(9), "优秀");
  assert.equal(level(8), "良好");
  assert.equal(level(7), "中等");
  assert.equal(level(6), "及格");
  assert.equal(level(5), "待提高");
  assert.equal(score(["--scores", allAt(9)]).total, 90);
});

test("score：无领导小组讨论的评分表不评岗位匹配和专业能力", () => {
  const r = score(["--scores", EIGHT, "--profile", "leaderless"]);
  assert.equal(r.form, "无领导小组讨论");
  assert.equal(r.coverage, 100);
  const by = Object.fromEntries(r.dims.map((d) => [d.dim, d]));
  assert.equal(by["岗位匹配"].weight, 0); // 打了分，但这套表里权重为 0
  assert.equal(by["专业能力"], undefined); // 没打分、权重也是 0 的要素不列
  assert.equal(by["言语表达"].weight, 20);
  assert.equal(by["人际交往"].weight, 20);
  assert.equal(r.total, 68); // (7×20+7×20+6×10+6×15+7×20+7×10+8×5) ÷ 100 × 10
  assert.equal(r.coverage, 100);
});

test("score：--skip、--weights 和要素别名", () => {
  const skipped = score(["--scores", EIGHT + ",专业能力:7", "--skip", "专业能力,岗位匹配"]);
  const by = Object.fromEntries(skipped.dims.map((d) => [d.dim, d]));
  assert.equal(by["岗位匹配"].weight, 0); // 打了分，但被 --skip 掉
  assert.equal(by["专业能力"].weight, 0);
  // (7×25+7×15+6×12+6×12+7×12+7×6+8×5) ÷ 87 × 10
  assert.equal(skipped.total, 67.8);

  const custom = score(["--scores", "综合分析:6,言语表达:8", "--weights", "综合分析:30,言语表达:10"]);
  assert.equal(custom.total, 65);
  assert.equal(custom.dims.find((d) => d.dim === "综合分析").weight, 75);

  const alias = score(["--scores", "分析:6,表达:7,应急:6,沟通:6,仪表:8"]);
  assert.deepEqual(Object.keys(alias.scores), ["综合分析", "言语表达", "应变", "人际交往", "举止仪表"]);
  assert.ok(alias.coverage < 70);
  const md = run(S, ["score", "--no-log", "--scores", "分析:6,表达:7,应急:6"]);
  assert.ok(md.stdout.includes("只评到评分表"));
});

test("trend：两次以上给走势，分要素说进步和停滞", () => {
  const dir = join(tmp, "iv-trend");
  const sessions = [
    ["综合分析:5,言语表达:6,应变:5,计划组织:6,人际交往:6,岗位匹配:6,情绪控制:6,举止仪表:7"],
    ["综合分析:6,言语表达:6,应变:6,计划组织:6,人际交往:6,岗位匹配:6,情绪控制:6,举止仪表:7"],
    ["综合分析:7,言语表达:6,应变:6,计划组织:6,人际交往:7,岗位匹配:7,情绪控制:6,举止仪表:7"],
    ["综合分析:8,言语表达:6,应变:7,计划组织:6,人际交往:7,岗位匹配:7,情绪控制:6,举止仪表:7"],
  ];
  for (const [i, s] of sessions.entries()) {
    run(S, ["score", "--dir", dir, "--scores", s, "--form", i < 2 ? "结构化" : "结构化小组"]);
  }
  const j = runJson(S, ["trend", "--dir", dir, "--last", "2", "--json"]);
  assert.equal(j.count, 4);
  assert.equal(j.sessions[0].total, 56.6); // 538 ÷ 95 × 10
  const t = run(S, ["trend", "--dir", dir, "--last", "2"]);
  assert.equal(t.code, 0, t.text);
  assert.ok(t.stdout.startsWith("# 面试走势（共 4 次）"));
  for (const part of ["| 1 |", "| 4 |", "最近 2 次平均", "有起色：综合分析能力 +2", "没有起色：", "混了 2 种面试形式"]) {
    assert.ok(t.stdout.includes(part), `缺少：${part}`);
  }
  assert.ok(t.stdout.includes("言语表达能力（最近平均 6 分）"));

  const early = run(S, ["trend", "--dir", join(tmp, "iv-one"), "--json"]);
  assert.equal(JSON.parse(early.stdout).count, 0);
  const empty = run(S, ["trend", "--dir", join(tmp, "iv-one")]);
  assert.ok(empty.stdout.includes("记录文件里还没有成绩"));

  // 坏行跳过，缺 total 的行不计
  const dirB = join(tmp, "iv-bad");
  run(S, ["score", "--dir", dirB, "--scores", EIGHT]);
  const log = join(dirB, "interview-log.jsonl");
  appendFileSync(log, "坏行\n" + JSON.stringify({ total: "x" }) + "\n");
  const b = run(S, ["trend", "--dir", dirB, "--json"]);
  assert.equal(JSON.parse(b.stdout).count, 1);
  assert.match(b.stderr, /不是合法的 JSON/);
});

test("score：输入有问题时报错并说清原因", () => {
  const bad = (args, re) => {
    const r = run(S, ["score", "--no-log", ...args]);
    assert.equal(r.code, 1, `应当报错：${args.join(" ")}`);
    assert.match(r.text, re);
  };
  bad([], /没有给分数/);
  bad(["--scores", "综合分析:12"], /要在 1 到 10 之间/);
  bad(["--scores", "综合分析:0"], /要在 1 到 10 之间/);
  bad(["--scores", "运气:8"], /不认识的测评要素：运气/);
  bad(["--scores", "综合分析:好"], /写成 名称:数字/);
  bad(["--scores", EIGHT, "--profile", "panel"], /--profile 只支持 structural/);
  bad(["--scores", EIGHT, "--skip", "综合分析,言语表达,应变,计划组织,人际交往,情绪控制,岗位匹配,专业能力,举止仪表"], /权重都是 0/);
  const help = run(S, ["--help"]);
  assert.equal(help.code, 0);
  assert.ok(help.stdout.includes("面试模拟评分与走势"));
});
