// 全链冒烟：脚本与数据文件齐全、清单 JSON 可解析且字段完整、离线命令可用、SKILL/plugin 元数据一致。
import { test } from "node:test";
import { run, ok, eq, SCRIPTS } from "./helpers.mjs";
import { readFileSync, existsSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const SKILL = join(SCRIPTS, "..");
const PLUGIN = join(SKILL, "..", "..");

test("技能目录：SKILL.md 与 references 存在", () => {
  ok(existsSync(join(SKILL, "SKILL.md")));
  const refs = join(SKILL, "references");
  ok(existsSync(refs));
  const files = readdirSync(refs).filter((f) => f.endsWith(".md"));
  ok(files.length >= 15, "references 至少 15 个 md，实际 " + files.length);
  for (const need of ["lifecycle-map.md", "product-matrix.md", "standards-facts.md", "scripts-guide.md", "templates.md", "01-definition.md", "02-architecture.md", "08-validation-approval.md"]) {
    ok(files.includes(need), "缺手册 " + need);
  }
});

test("脚本目录：8 个主脚本 + 3 个 lib", () => {
  for (const f of ["chain.mjs", "chain-stages.json", "asil.mjs", "odd.mjs", "metrics.mjs", "trace.mjs", "cost.mjs", "check-std.mjs", "check-policy.mjs", "standards-watchlist.json", "policy-watchlist.json", "local-regulations.json"]) {
    ok(existsSync(join(SCRIPTS, f)), "缺 " + f);
  }
  for (const f of ["cli.mjs", "csv.mjs", "net.mjs"]) {
    ok(existsSync(join(SCRIPTS, "lib", f)), "缺 lib/" + f);
  }
});

test("清单 JSON：字段完整、核验日期与现状一致", () => {
  const std = JSON.parse(readFileSync(join(SCRIPTS, "standards-watchlist.json"), "utf8"));
  ok(std.standards.length >= 40, "国标清单 " + std.standards.length + " 条");
  for (const s of std.standards) {
    ok(s.code && s.name && s.nature && s.issue && s.act && s.state, "字段缺失：" + s.code);
  }
  ok(std.standards.some((s) => s.code === "GB 47955-2026" && s.act === "2027-01-01"));
  ok(std.standards.some((s) => s.code === "GB 44721-2026" && s.act === "2027-07-01"));

  const pol = JSON.parse(readFileSync(join(SCRIPTS, "policy-watchlist.json"), "utf8"));
  ok(pol.policies.length >= 9);
  for (const p of pol.policies) ok(p.url.startsWith("https://www.gov.cn/") && p.expect, "政策字段缺失：" + p.code);
  ok((pol.unverified || []).every((u) => u.tag === "转" || u.tag === "待核"), "未核条目必须有标签");

  const local = JSON.parse(readFileSync(join(SCRIPTS, "local-regulations.json"), "utf8"));
  ok(local.regulations.length >= 11);
  for (const r of local.regulations) ok(r.bbbs && r.sxrq, "条例字段缺失：" + r.title);
  ok(local.shenzhenRevised.facts.some((f) => f.includes("第五十三条")));
});

test("chain-stages 与 SKILL.md 环节表一致", () => {
  const stages = JSON.parse(readFileSync(join(SCRIPTS, "chain-stages.json"), "utf8")).stages;
  const skill = readFileSync(join(SKILL, "SKILL.md"), "utf8");
  for (const s of stages) ok(skill.includes("`" + s.id + "`"), "SKILL.md 缺环节 id " + s.id);
  // 依赖的环节必须存在于 depends
  const ids = new Set(stages.map((s) => s.id));
  for (const s of stages) for (const d of s.depends || []) ok(ids.has(d), s.id + " 依赖不存在的 " + d);
});

test("plugin.json 与 SKILL name 一致", () => {
  const manifest = JSON.parse(readFileSync(join(PLUGIN, ".zcode-plugin", "plugin.json"), "utf8"));
  eq(manifest.name, "intelligent-driving-expert");
  const skill = readFileSync(join(SKILL, "SKILL.md"), "utf8");
  ok(skill.includes("name: intelligent-driving-expert"));
  ok(manifest.skills === "./skills");
});

test("离线命令：check-std list / show", () => {
  const r = run("check-std.mjs", ["list", "47955"]);
  eq(r.status, 0);
  ok(r.stdout.includes("GB 47955-2026"));
  ok(r.stdout.includes("2027-01-01"));
  const s = run("check-std.mjs", ["show", "GB44495-2024"]);
  eq(s.status, 0);
  ok(s.stdout.includes("2026-01-01"));
});

test("离线命令：check-policy list / local", () => {
  const r = run("check-policy.mjs", ["list"]);
  eq(r.status, 0);
  ok(r.stdout.includes("217号"));
  ok(r.stdout.includes("2025〕45号"));
  const l = run("check-policy.mjs", ["local"]);
  eq(l.status, 0);
  ok(l.stdout.includes("深圳经济特区"));
  ok(l.stdout.includes("2026-07-01"));
});

test("离线命令：--help / 无参数", () => {
  ok(run("chain.mjs", []).stdout.includes("用法"));
  ok(run("asil.mjs", []).stdout.includes("用法"));
  ok(run("odd.mjs", ["--help"]).stdout.includes("用法"));
  eq(run("cost.mjs", ["nope"]).status, 1);
});
