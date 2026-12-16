// trace.mjs 测试：断链/无验证/不可达/层级统计/模板列数。
import { test } from "node:test";
import { run, ok, eq, FIXTURES, tempDir } from "./helpers.mjs";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

test("check：fixture 找出 3 类问题，退出 3", () => {
  const r = run("trace.mjs", ["check", join(FIXTURES, "req-sample.csv")]);
  eq(r.status, 3);
  ok(r.stdout.includes("3 条追溯问题"));
  ok(r.stdout.includes("SW-XXX"));
  ok(r.stdout.includes("SW-003"));
});

test("check：干净需求表退出 0", () => {
  const dir = tempDir();
  const file = join(dir, "ok.csv");
  writeFileSync(file, "id,level,upstream,verify,title\nSCN-1,scene,,,s\nSYS-1,sys,SCN-1,sim,x\n", "utf8");
  const r = run("trace.mjs", ["check", file]);
  eq(r.status, 0);
  ok(r.stdout.includes("未发现"));
});

test("check：重复 id 报错退出 2", () => {
  const dir = tempDir();
  const file = join(dir, "dup.csv");
  writeFileSync(file, "id,level,upstream,verify,title\nA,scene,,,s\nA,sys,,,x\n", "utf8");
  eq(run("trace.mjs", ["check", file]).status, 2);
});

test("check --md 报告含层级覆盖表", () => {
  const out = join(tempDir(), "trace.md");
  run("trace.mjs", ["check", join(FIXTURES, "req-sample.csv"), "--md", out]);
  const md = readFileSync(out, "utf8");
  ok(md.includes("层级覆盖"));
  ok(md.includes("孤儿"));
});

test("template：每行 5 列（verify 用分号分隔）", () => {
  const lines = run("trace.mjs", ["template"]).stdout.trim().split("\n");
  eq(lines[0], "id,level,upstream,verify,title");
  for (const l of lines.slice(1)) {
    const cols = l.split(",");
    eq(cols.length, 5, l);
  }
});

test("check：自定义 --levels", () => {
  const dir = tempDir();
  const file = join(dir, "lv.csv");
  writeFileSync(file, "id,level,upstream,verify,title\nF-1,fleet,,,s\nO-1,op,F-1,sim,x\n", "utf8");
  const r = run("trace.mjs", ["check", file, "--levels", "fleet,op"]);
  eq(r.status, 0);
});
