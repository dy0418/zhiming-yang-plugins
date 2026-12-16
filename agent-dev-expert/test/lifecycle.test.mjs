// 数据文件完整性：链路与阶段的定义、登记表、来源清单互相咬合，一处错位全家都要报出来。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const SKILL = join(dirname(fileURLToPath(import.meta.url)), "..", "skills", "agent-dev-expert");
const readJson = (p) => JSON.parse(readFileSync(p, "utf8"));
const CHAIN = readJson(join(SKILL, "data", "chain.json"));
const TAXONOMY = readJson(join(SKILL, "data", "taxonomy.json"));
const SOURCES = readJson(join(SKILL, "data", "sources.json"));
const SEED = readJson(join(SKILL, "data", "seed-products.json"));
const NODES = CHAIN.segments.flatMap((segment) => segment.nodes.map((node) => ({ ...node, segment: segment.id })));

test("链路是六段十八环", () => {
  assert.equal(CHAIN.segments.length, 6);
  assert.equal(NODES.length, 18);
});
test("环 id 与编号唯一且编号按段序 A–F 连写", () => {
  const ids = NODES.map((n) => n.id);
  assert.equal(new Set(ids).size, 18);
  const codes = NODES.map((n) => n.code);
  assert.equal(new Set(codes).size, 18);
  const LETTERS = ["A", "B", "C", "D", "E", "F"];
  CHAIN.segments.forEach((segment, index) => {
    for (const node of segment.nodes) assert.ok(node.code.startsWith(LETTERS[index]), `${node.code} 不在段 ${segment.id}（${LETTERS[index]}）的前缀里`);
  });
});
test("每环有 scope、问题、产出", () => {
  for (const node of NODES) {
    assert.ok(node.scope?.trim(), `${node.id} 缺 scope`);
    assert.ok(node.asks?.length >= 3, `${node.id} 的 asks 少于 3 条`);
    assert.ok(node.outputs?.length >= 1, `${node.id} 缺 outputs`);
  }
});
test("十个阶段：目录、文件、gate 齐全且唯一", () => {
  assert.equal(CHAIN.stages.length, 10);
  const dirs = CHAIN.stages.map((s) => s.dir);
  assert.equal(new Set(dirs).size, 10);
  for (const stage of CHAIN.stages) {
    assert.match(stage.dir, /^\d{2}-[a-z]+$/);
    assert.ok(stage.files?.length >= 1, `${stage.id} 缺 files`);
    assert.ok(stage.gate?.trim(), `${stage.id} 缺 gate`);
  }
});
test("路线五种、形态八种、品类十三种", () => {
  assert.equal(Object.keys(CHAIN.modes).length, 5);
  assert.equal(TAXONOMY.forms.length, 8);
  assert.equal(Object.keys(TAXONOMY.categories).length, 13);
});
test("登记表：id 合法、品类认识、状态认识、summary 不空", () => {
  const ids = SEED.products.map((p) => p.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const p of SEED.products) {
    assert.match(p.id, /^[a-z0-9][a-z0-9-]*$/, `${p.id} 的 id 不合法`);
    assert.ok(TAXONOMY.categories[p.category], `${p.id} 品类 ${p.category} 不认识`);
    if (p.status) assert.ok(p.status in TAXONOMY.statusNames, `${p.id} 状态 ${p.status} 不认识`);
    assert.ok(p.summary?.trim(), `${p.id} 缺 summary`);
  }
});
test("登记表覆盖全部 13 个品类，每类至少 2 条", () => {
  for (const category of Object.keys(TAXONOMY.categories)) {
    const n = SEED.products.filter((p) => p.category === category).length;
    assert.ok(n >= 2, `品类 ${category} 只有 ${n} 条`);
  }
});
test("标成核的条目：来源存在且不是 manual，核验日期不晚于今天", () => {
  const sourceById = Object.fromEntries(SOURCES.sources.map((s) => [s.id, s]));
  for (const p of SEED.products.filter((x) => x.evidence === "verified")) {
    assert.ok(p.sourceId, `${p.id} 缺 sourceId`);
    const source = sourceById[p.sourceId];
    assert.ok(source, `${p.id} 的来源 ${p.sourceId} 不在 sources.json`);
    assert.notEqual(source.type, "manual", `${p.id} 引用了人工核对项却标成核`);
    assert.ok(/^\d{4}-\d{2}-\d{2}$/.test(p.verified), `${p.id} 缺核验日期`);
    assert.ok(p.verified <= new Date().toISOString().slice(0, 10), `${p.id} 核验日期晚于今天`);
  }
});
test("转与线的条目不带核验日期，转的带 checkUrl 或来源", () => {
  for (const p of SEED.products.filter((x) => x.evidence !== "verified")) {
    assert.ok(!p.verified, `${p.id} 不是核却带了核验日期`);
    assert.ok(!p.sourceId, `${p.id} 不是核却带了 sourceId`);
    if (p.evidence === "secondary") assert.ok(p.checkUrl, `${p.id} 是转但没有 checkUrl`);
  }
});
test("来源清单：每条有类型与 expect 或 manual；expect 非空", () => {
  for (const s of SOURCES.sources) {
    assert.ok(["page", "github-release", "manual"].includes(s.type), `${s.id} 类型 ${s.type} 不认识`);
    if (s.type === "page") assert.ok(s.expect?.length >= 1, `${s.id} 缺 expect`);
    if (s.type === "github-release") assert.ok(s.repo, `${s.id} 缺 repo`);
    if (s.type === "manual") assert.ok(s.facts?.trim(), `${s.id} manual 缺 facts`);
    assert.ok(/^\d{4}-\d{2}-\d{2}$/.test(SOURCES.snapshotDate));
  }
});
test("快照日期是 2026-12-14（核验当天）", () => {
  assert.equal(SEED.snapshotDate, "2026-12-14");
  assert.equal(SOURCES.snapshotDate, "2026-12-14");
});
test("SKILL 里引用的参考文件都存在", () => {
  const skill = readFileSync(join(SKILL, "SKILL.md"), "utf8");
  const names = [...skill.matchAll(/([a-z0-9][a-z0-9-]*\.md)/g)].map((m) => m[1]).filter((name) => !name.startsWith("plan") && !name.startsWith("brief"));
  const known = new Set(readdirSync(join(SKILL, "references")));
  const cited = [...new Set(names)].filter((name) => known.has(name));
  assert.ok(cited.length >= 18, `SKILL 里实际引用的参考文件太少：${cited.length}（${cited.join("、")}）`);
  for (const name of cited) assert.ok(readFileSync(join(SKILL, "references", name)).length > 400, `references/${name} 太短`);
});
test("阶段手册 stage-01 到 stage-10 都存在且非空", () => {
  const dir = join(SKILL, "references");
  const files = readdirSync(dir);
  for (let i = 1; i <= 10; i += 1) {
    const name = `stage-${String(i).padStart(2, "0")}-`;
    const hit = files.find((f) => f.startsWith(name));
    assert.ok(hit, `缺 ${name}*`);
    assert.ok(readFileSync(join(dir, hit)).length > 1000, `${hit} 太短`);
  }
});
