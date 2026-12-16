// odd.mjs 测试：完备性、速度校验、L3/L2 提示。
import { test } from "node:test";
import { run, ok, eq, FIXTURES, tempDir } from "./helpers.mjs";
import { writeFileSync, readFileSync } from "node:fs";
import { join } from "node:path";

test("check：字段齐全时通过，退出 0", () => {
  const r = run("odd.mjs", ["check", join(FIXTURES, "odd-sample.json")]);
  eq(r.status, 0);
  ok(r.stdout.includes("ODD 字段完备"));
});

test("check：缺字段时列出缺项，退出 3", () => {
  const dir = tempDir();
  const file = join(dir, "odd.json");
  writeFileSync(file, JSON.stringify({ level: "L2" }), "utf8");
  const r = run("odd.mjs", ["check", file]);
  eq(r.status, 3);
  ok(r.stdout.includes("road"));
  ok(r.stdout.includes("exclusions"));
});

test("check：speed 区间非法提示", () => {
  const dir = tempDir();
  const file = join(dir, "odd.json");
  writeFileSync(file, JSON.stringify({ level: "L2", road: ["a"], area: "b", speed: [100, 50], weather: ["x"], lighting: ["y"], infrastructure: ["z"], traffic: "t", takeover: "k", exclusions: ["e"] }), "utf8");
  const r = run("odd.mjs", ["check", file]);
  ok(r.stdout.includes("speed 区间不合法"));
});

test("check：L3 没有 takeover 数值时提示", () => {
  const dir = tempDir();
  const file = join(dir, "odd.json");
  writeFileSync(file, JSON.stringify({ level: "L3", road: ["a"], area: "b", speed: [0, 60], weather: ["x"], lighting: ["y"], infrastructure: ["z"], traffic: "t", takeover: {}, exclusions: ["e"] }), "utf8");
  const r = run("odd.mjs", ["check", file]);
  ok(r.stdout.includes("接管时间与 MRC"));
});

test("check：L3 声称全国范围时提示复核准入", () => {
  const dir = tempDir();
  const file = join(dir, "odd.json");
  writeFileSync(file, JSON.stringify({ level: "L3", road: ["a"], area: "全国", speed: [0, 60], weather: ["x"], lighting: ["y"], infrastructure: ["z"], traffic: "t", takeover: "3s", exclusions: ["e"] }), "utf8");
  const r = run("odd.mjs", ["check", file]);
  ok(r.stdout.includes("试点限区域"));
});

test("check：L2 文案带「自动驾驶」时提示营销规范", () => {
  const dir = tempDir();
  const file = join(dir, "odd.json");
  writeFileSync(file, JSON.stringify({ level: "L2", road: ["a"], area: "b", speed: [0, 60], weather: ["x"], lighting: ["y"], infrastructure: ["z"], traffic: "自动驾驶体验", takeover: "k", exclusions: ["e"] }), "utf8");
  const r = run("odd.mjs", ["check", file]);
  ok(r.stdout.includes("营销规范"));
});

test("check --md 写出报告", () => {
  const out = join(tempDir(), "odd.md");
  const r = run("odd.mjs", ["check", join(FIXTURES, "odd-sample.json"), "--md", out]);
  eq(r.status, 0);
  ok(readFileSync(out, "utf8").includes("ODD 声明"));
});

test("template：输出 10 个字段", () => {
  const j = JSON.parse(run("odd.mjs", ["template"]).stdout);
  ok(j.level && j.road && j.area && j.speed && j.weather && j.lighting && j.infrastructure && j.traffic && j.takeover && j.exclusions);
});
