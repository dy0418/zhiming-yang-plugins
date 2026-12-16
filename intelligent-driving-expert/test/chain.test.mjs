// chain.mjs 测试：init/status/done/reopen/role/stage/decide/assume。
import { test } from "node:test";
import { run, ok, eq, tempDir } from "./helpers.mjs";
import { mkdirSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";

function initProject() {
  const dir = join(tempDir(), "proj");
  const r = run("chain.mjs", ["init", dir, "--name", "测试项目", "--role", "pm"]);
  eq(r.status, 0);
  return dir;
}

function touch(dir, rel) {
  const f = join(dir, rel);
  mkdirSync(join(f, ".."), { recursive: true });
  writeFileSync(f, "x", "utf8");
}

test("init：建项目并写 project.json", () => {
  const dir = initProject();
  ok(existsSync(join(dir, "project.json")));
  const p = JSON.parse(readFileSync(join(dir, "project.json"), "utf8"));
  eq(p.name, "测试项目");
  eq(p.role, "pm");
  eq(Object.keys(p.stages).length, 13, "13 个环节");
});

test("init：重复建项目退出 2", () => {
  const dir = initProject();
  eq(run("chain.mjs", ["init", dir]).status, 2);
});

test("done：缺产物拒绝，--allow-missing 放行并留痕", () => {
  const dir = initProject();
  const r = run("chain.mjs", ["done", dir, "definition"]);
  eq(r.status, 2);
  ok(r.stderr.includes("缺少必需产物"));
  const r2 = run("chain.mjs", ["done", dir, "definition", "--allow-missing", "--note", "等用户"]);
  eq(r2.status, 0);
  const p = JSON.parse(readFileSync(join(dir, "project.json"), "utf8"));
  eq(p.stages.definition.state, "done");
  eq(p.stages.definition.note, "等用户");
});

test("done：齐产物通过；reopen 把下游标需重做", () => {
  const dir = initProject();
  touch(dir, "01-definition/brief.md");
  touch(dir, "01-definition/definition.md");
  touch(dir, "02-architecture/architecture.md");
  eq(run("chain.mjs", ["done", dir, "definition"]).status, 0);
  eq(run("chain.mjs", ["done", dir, "architecture"]).status, 0);
  const r = run("chain.mjs", ["reopen", dir, "definition"]);
  eq(r.status, 0);
  const p = JSON.parse(readFileSync(join(dir, "project.json"), "utf8"));
  eq(p.stages.definition.state, "todo");
  eq(p.stages.architecture.state, "redo");
});

test("status：无目录列出项目，有目录给进度", () => {
  const dir = initProject();
  const r = run("chain.mjs", ["status", dir]);
  ok(r.stdout.includes("测试项目"));
  ok(r.stdout.includes("definition"));
});

test("role/stage：合法与非法取值", () => {
  const dir = initProject();
  eq(run("chain.mjs", ["role", dir, "safety"]).status, 0);
  eq(run("chain.mjs", ["role", dir, "nope"]).status, 1);
  eq(run("chain.mjs", ["stage", dir, "sop"]).status, 0);
  eq(run("chain.mjs", ["stage", dir, "nope"]).status, 1);
  const p = JSON.parse(readFileSync(join(dir, "project.json"), "utf8"));
  eq(p.role, "safety");
  eq(p.phase, "sop");
});

test("decide/assume 记录", () => {
  const dir = initProject();
  eq(run("chain.mjs", ["decide", dir, "走无图方案", "--note", "成本优先"]).status, 0);
  eq(run("chain.mjs", ["assume", dir, "2027 年 SOP"]).status, 0);
  const p = JSON.parse(readFileSync(join(dir, "project.json"), "utf8"));
  eq(p.decisions[0].text, "走无图方案");
  eq(p.assumptions[0].text, "2027 年 SOP");
});

test("未知命令退出 1", () => {
  eq(run("chain.mjs", ["frobnicate"]).status, 1);
});
