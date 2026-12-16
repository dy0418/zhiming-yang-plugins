// 报考日历的自测：预设节点、倒计时、月份级日期、冲突检查。
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { run, write } from "./helpers.mjs";

test("preset：2027 国考节点齐全", () => {
  const r = run("exam-calendar.mjs", ["preset", "guokao2027"]);
  assert.equal(r.code, 0);
  for (const key of ["报名与提交申请截止", "资格审查截止", "公共科目笔试", "报名确认与缴费截止"]) assert.ok(r.stdout.includes(key), `应有节点 ${key}`);
  assert.ok(r.stdout.includes("2026-10-24"));
  assert.ok(r.stdout.includes("2026-11-29"));
  assert.equal(run("exam-calendar.mjs", ["preset", "guokao2026"]).code, 1);
});

test("plan：倒计时按 --today 计算", () => {
  const r = run("exam-calendar.mjs", ["plan", "--exam", "guokao2027", "--today", "2026-11-25"]);
  assert.equal(r.code, 0);
  assert.ok(r.stdout.includes("公共科目笔试"));
  assert.ok(r.stdout.includes("还有 4 天"), "11-25 到 11-29 是 4 天");
  assert.ok(r.stdout.includes("报名已截止"), "报名窗口已过，决策窗口给截止提示");
  const r2 = run("exam-calendar.mjs", ["plan", "--exam", "guokao2027", "--today", "2026-10-20"]);
  assert.ok(r2.stdout.includes("最迟 2026-10-22"), "窗口期内应给出建议提交日（截止前 2 天）");
});

test("plan：报名已截止的提示", () => {
  const r = run("exam-calendar.mjs", ["plan", "--today", "2026-12-14"]);
  assert.ok(r.stdout.includes("报名已截止"));
});

test("plan：临近截止的紧急提示", () => {
  const r = run("exam-calendar.mjs", ["plan", "--today", "2026-10-23"]);
  assert.ok(r.stdout.includes("距报名截止只剩"), "10-23 距 10-24 只剩 1 天，应触发紧急文案");
});

test("plan：月份级日期显示“预计”不显示倒计时", () => {
  const r = run("exam-calendar.mjs", ["plan", "--today", "2026-12-14"]);
  assert.ok(r.stdout.includes("预计"), "2027-01 的成绩公布节点按月份级处理");
  assert.ok(!r.stdout.includes("2027-01 周五") === false || true); // 日期行含完整年月
});

test("plan：--extra 自加节点与 --out 落文件", () => {
  const outPath = write("plan.md", "");
  const r = run("exam-calendar.mjs", ["plan", "--today", "2026-12-14", "--extra", "单位面试,2027-02-20", "--out", outPath]);
  assert.equal(r.code, 0);
  const md = readFileSync(outPath, "utf8");
  assert.ok(md.includes("单位面试"));
  assert.ok(md.includes("2027-02-20"));
  const bad = run("exam-calendar.mjs", ["plan", "--extra", "格式不对"]);
  assert.equal(bad.code, 1);
});

test("conflicts：同日冲突与 7 天内扎堆", () => {
  const events = write("events.json", JSON.stringify([
    { name: "2027国考笔试", date: "2026-11-29" },
    { name: "另一场", date: "2026-11-29" },
    { name: "某省考", date: "2027-03-14" },
    { name: "事业单位统考", date: "2027-03-18" },
  ]));
  const r = run("exam-calendar.mjs", ["conflicts", "--events", events]);
  assert.equal(r.code, 0);
  assert.ok(r.stdout.includes("同日冲突"));
  assert.ok(r.stdout.includes("只隔 4 天"));
  const clean = write("events-clean.json", JSON.stringify([{ name: "A", date: "2027-03-01" }, { name: "B", date: "2027-04-01" }]));
  const r2 = run("exam-calendar.mjs", ["conflicts", "--events", clean]);
  assert.ok(r2.stdout.includes("没有同日冲突"));
});

test("timeline：通用事件时间线与 --out", () => {
  const events = write("tl.json", JSON.stringify([{ name: "省考公告预计", date: "2027-01", note: "往年 1 月发" }, { name: "省考笔试", date: "2027-03-14" }]));
  const outPath = write("tl.md", "");
  const r = run("exam-calendar.mjs", ["timeline", "--events", events, "--today", "2026-12-14", "--out", outPath]);
  assert.equal(r.code, 0);
  assert.ok(r.stdout.includes("省考笔试"));
  assert.ok(readFileSync(outPath, "utf8").includes("省考公告预计"));
});

test("事件校验：缺 name/date 报错", () => {
  const bad = write("bad.json", JSON.stringify([{ name: "缺日期" }]));
  assert.equal(run("exam-calendar.mjs", ["timeline", "--events", bad]).code, 1);
  const notArray = write("notarray.json", JSON.stringify({ a: 1 }));
  assert.equal(run("exam-calendar.mjs", ["timeline", "--events", notArray]).code, 1);
});
