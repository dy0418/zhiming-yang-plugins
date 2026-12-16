// CLI 端到端：参数解析、退出码、门禁行为。全部产物落在临时目录（--root），不碰真实工作区。
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPTS = join(dirname(fileURLToPath(import.meta.url)), "..", "skills", "agent-dev-expert", "scripts");
const ROOT = mkdtempSync(join(tmpdir(), "agentdev-cli-"));
const NODE = process.execPath;
const runCli = (script, args, env = {}) => spawnSync(NODE, [join(SCRIPTS, script), ...args], { encoding: "utf8", env: { ...process.env, ...env } });
// 项目要建在 <root>/agent-dev/ 下，status 不带目录时才列得出它
const PROJ = join(ROOT, "agent-dev", "proj");

// ---------- chain.mjs ----------
test("chain init：建项目并写 project.json（十个阶段目录）", () => {
  const r = runCli("chain.mjs", ["init", PROJ, "--name", "CLI 冒烟", "--mode", "self-develop", "--root", ROOT]);
  assert.equal(r.status, 0, r.stderr || r.stdout);
  assert.match(r.stdout, /已建项目/);
  const project = JSON.parse(readFileSync(join(PROJ, "project.json"), "utf8"));
  assert.equal(Object.keys(project.stages).length, 10);
  assert.ok(existsSync(join(PROJ, "02-design")));
});
test("chain init：非法目录名与缺 --name 被拒绝", () => {
  assert.notEqual(runCli("chain.mjs", ["init", join(ROOT, "Bad_Name"), "--name", "x", "--root", ROOT]).status, 0);
  assert.notEqual(runCli("chain.mjs", ["init", join(ROOT, "no-name"), "--root", ROOT]).status, 0);
});
test("chain status：列表与详情", () => {
  const list = runCli("chain.mjs", ["status", "--root", ROOT]);
  assert.equal(list.status, 0);
  assert.match(list.stdout, /CLI 冒烟/);
  const detail = runCli("chain.mjs", ["status", PROJ, "--root", ROOT]);
  assert.match(detail.stdout, /缺：00-brief\/brief\.md/);
  assert.match(detail.stdout, /完成标准：/);
});
test("chain done：产物不齐被门拦下；写齐后通过", () => {
  const blocked = runCli("chain.mjs", ["done", PROJ, "brief", "--root", ROOT]);
  assert.notEqual(blocked.status, 0);
  assert.match(blocked.stderr, /还缺产物/);
  writeFileSync(join(PROJ, "00-brief", "brief.md"), "# 立项\n任务：客服工单分类。\n");
  const ok = runCli("chain.mjs", ["done", PROJ, "brief", "--root", ROOT]);
  assert.equal(ok.status, 0, ok.stderr || ok.stdout);
});
test("chain done：未知阶段 id 被拒绝", () => {
  assert.notEqual(runCli("chain.mjs", ["done", PROJ, "nope", "--root", ROOT]).status, 0);
});
test("chain cover：标「不涉及」必须写理由；空文件算缺产物", () => {
  const t = runCli("chain.mjs", ["init", join(ROOT, "agent-dev", "proj2"), "--name", "第二项目", "--root", ROOT]);
  assert.equal(t.status, 0, t.stderr || t.stdout);
  const p2 = join(ROOT, "agent-dev", "proj2");
  const tpl = runCli("chain.mjs", ["template", p2, "--root", ROOT]);
  assert.equal(tpl.status, 0);
  const cardPath = join(p2, "02-design", "chain.json");
  const card = JSON.parse(readFileSync(cardPath, "utf8"));
  card.nodes.scenario = { approach: "na", decision: "", open: "" };
  card.nodes.automation = { approach: "design", decision: "半自主" };
  writeFileSync(cardPath, JSON.stringify(card, null, 2));
  const r = runCli("chain.mjs", ["cover", cardPath, "--root", ROOT]);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /不涉及但没写理由/);
  // 空文件也算缺产物
  writeFileSync(join(p2, "00-brief", "brief.md"), "   \n");
  const blocked = runCli("chain.mjs", ["done", p2, "brief", "--root", ROOT]);
  assert.notEqual(blocked.status, 0);
  assert.match(blocked.stderr, /是空文件/);
});
test("chain template + cover：空卡被拦，填满后通过", () => {
  const t = runCli("chain.mjs", ["template", PROJ, "--root", ROOT]);
  assert.equal(t.status, 0, t.stderr || t.stdout);
  const cardPath = join(PROJ, "02-design", "chain.json");
  assert.ok(existsSync(cardPath));
  const blank = JSON.parse(readFileSync(cardPath, "utf8"));
  const again = runCli("chain.mjs", ["template", PROJ, "--root", ROOT]);
  assert.notEqual(again.status, 0, "骨架已存在时应拒绝再生成");
  const coverBlank = runCli("chain.mjs", ["cover", cardPath, "--root", ROOT]);
  assert.equal(coverBlank.status, 1);
  assert.match(coverBlank.stdout, /待定 18 环/);
  const NODE_IDS = ["scenario", "automation", "model", "context", "tools", "orchestration", "framework", "knowledge", "runtime-security", "evals", "redteam", "guardrails", "deployment", "observability", "cost-performance", "product-ux", "flywheel", "commercialization"];
  const filled = { ...blank, nodes: Object.fromEntries(NODE_IDS.map((id, i) => [id, i % 9 === 0 ? { approach: "na", open: "评估项目，此环不涉及" } : { approach: "design", decision: `结论 ${i}` }])) };
  writeFileSync(cardPath, `${JSON.stringify(filled, null, 2)}\n`);
  const coverOk = runCli("chain.mjs", ["cover", cardPath, "--root", ROOT]);
  assert.equal(coverOk.status, 0, coverOk.stdout);
  assert.match(coverOk.stdout, /已定 16 环、不涉及 2 环/);
});
test("chain done design：覆盖卡有未决环时被拦", () => {
  writeFileSync(join(PROJ, "02-design", "chain.md"), "# 全链路设计\n");
  writeFileSync(join(PROJ, "02-design", "architecture.md"), "# 架构\n");
  const cardPath = join(PROJ, "02-design", "chain.json");
  const card = JSON.parse(readFileSync(cardPath, "utf8"));
  card.nodes.scenario = { approach: "todo", decision: "" };
  writeFileSync(cardPath, JSON.stringify(card, null, 2));
  const blocked = runCli("chain.mjs", ["done", PROJ, "design", "--root", ROOT]);
  assert.notEqual(blocked.status, 0);
  assert.match(blocked.stderr, /覆盖卡还没过检查/);
  card.nodes.scenario = { approach: "design", decision: "客服工单分类" };
  writeFileSync(cardPath, JSON.stringify(card, null, 2));
  const ok = runCli("chain.mjs", ["done", PROJ, "design", "--root", ROOT]);
  assert.equal(ok.status, 0, ok.stderr || ok.stdout);
});
test("chain skip/reopen：跳过要理由；reopen 把后面标成需重做", () => {
  assert.notEqual(runCli("chain.mjs", ["skip", PROJ, "launch", "--root", ROOT]).status, 0, "无理由跳过应被拒");
  const skip = runCli("chain.mjs", ["skip", PROJ, "launch", "--note", "评估项目不部署", "--root", ROOT]);
  assert.equal(skip.status, 0, skip.stderr || skip.stdout);
  writeFileSync(join(PROJ, "01-decision", "decision.md"), "# 决策\n");
  assert.equal(runCli("chain.mjs", ["done", PROJ, "decision", "--root", ROOT]).status, 0);
  const reopen = runCli("chain.mjs", ["reopen", PROJ, "brief", "--root", ROOT]);
  assert.match(reopen.stdout, /需重做/);
  const project = JSON.parse(readFileSync(join(PROJ, "project.json"), "utf8"));
  assert.equal(project.stages.decision.state, "stale");
  assert.equal(project.stages.launch.state, "skipped");
});
test("chain decide/assume/mode/form 记录到 project.json", () => {
  runCli("chain.mjs", ["decide", PROJ, "--note", "中文优先", "--root", ROOT]);
  runCli("chain.mjs", ["assume", PROJ, "--note", "日请求 5000", "--root", ROOT]);
  runCli("chain.mjs", ["mode", PROJ, "evaluate", "--root", ROOT]);
  const form = runCli("chain.mjs", ["form", PROJ, "task-autonomous", "--root", ROOT]);
  assert.equal(form.status, 0, form.stderr || form.stdout);
  const project = JSON.parse(readFileSync(join(PROJ, "project.json"), "utf8"));
  assert.equal(project.mode, "evaluate");
  assert.equal(project.form, "task-autonomous");
  assert.equal(project.decisions[0].text, "中文优先");
  assert.equal(project.assumptions[0].text, "日请求 5000");
  assert.notEqual(runCli("chain.mjs", ["form", PROJ, "no-such-form", "--root", ROOT]).status, 0);
  assert.notEqual(runCli("chain.mjs", ["mode", PROJ, "no-such-mode", "--root", ROOT]).status, 0);
});
test("chain asks：列出每环问题；可按段过滤", () => {
  const all = runCli("chain.mjs", ["asks"]);
  assert.equal(all.status, 0);
  assert.match(all.stdout, /A1/);
  assert.match(all.stdout, /F3/);
  const one = runCli("chain.mjs", ["asks", "design"]);
  assert.match(one.stdout, /B1/);
  assert.ok(!one.stdout.includes("F3"));
});
test("chain：未知命令与未知参数被拒绝", () => {
  assert.notEqual(runCli("chain.mjs", ["frobnicate"]).status, 0);
  assert.notEqual(runCli("chain.mjs", ["status", PROJ, "--bogus", "x", "--root", ROOT]).status, 0);
});

// ---------- products.mjs ----------
test("products categories：13 个品类", () => {
  const r = runCli("products.mjs", ["categories", "--root", ROOT]);
  assert.equal(r.status, 0);
  assert.match(r.stdout, /coding-agent/);
  assert.match(r.stdout, /83 条/);
});
test("products list：品类与证据过滤", () => {
  const fw = runCli("products.mjs", ["list", "--category", "framework", "--root", ROOT]);
  assert.equal(fw.status, 0);
  assert.match(fw.stdout, /langgraph/);
  const verified = runCli("products.mjs", ["list", "--evidence", "verified", "--json", "--root", ROOT]);
  const rows = JSON.parse(verified.stdout);
  assert.ok(rows.length >= 30, `已核条目 ${rows.length} 条，偏少`);
  assert.ok(rows.every((p) => p.evidence === "verified" && p.verified));
});
test("products show：核验条目带来源与日期", () => {
  const r = runCli("products.mjs", ["show", "langgraph", "--root", ROOT]);
  assert.equal(r.status, 0);
  assert.match(r.stdout, /〔核〕/);
  assert.match(r.stdout, /2026-12-14/);
  assert.match(r.stdout, /1\.3\.3/);
  assert.match(runCli("products.mjs", ["show", "no-such-id", "--root", ROOT]).stderr, /没有/);
});
test("products compare：两个已核条目 strict 通过；混入未核条目 strict 失败", () => {
  const ok = runCli("products.mjs", ["compare", "langgraph", "autogen", "--strict", "--root", ROOT]);
  assert.equal(ok.status, 0, ok.stderr || ok.stdout);
  assert.match(ok.stdout, /核验清单/);
  const bad = runCli("products.mjs", ["compare", "langgraph", "cursor", "--strict", "--root", ROOT]);
  assert.notEqual(bad.status, 0);
});
test("products compare --out：写文件并拒绝覆盖", () => {
  const out = join(PROJ, "01-decision", "selection-table.md");
  mkdirSync(join(PROJ, "01-decision"), { recursive: true });
  const w = runCli("products.mjs", ["compare", "langgraph", "openai-agents-sdk", "--out", out, "--root", ROOT]);
  assert.equal(w.status, 0, w.stderr || w.stdout);
  assert.ok(existsSync(out));
  assert.match(readFileSync(out, "utf8"), /读表提示/);
  const again = runCli("products.mjs", ["compare", "langgraph", "openai-agents-sdk", "--out", out, "--root", ROOT]);
  assert.notEqual(again.status, 0);
});
test("products add：登记、查重、校验、覆盖", () => {
  const file = join(ROOT, "incoming.json");
  const base = { name: "测试产品", vendor: "测试厂商", country: "CN", category: "framework", summary: "一个用于测试的假框架，仅存在于本测试。", specs: {}, status: "beta" };
  writeFileSync(file, JSON.stringify({ products: [{ id: "test-product", ...base, evidence: "secondary", checkUrl: "https://example.com/test" }] }));
  const add = runCli("products.mjs", ["add", file, "--root", ROOT]);
  assert.equal(add.status, 0, add.stderr || add.stdout);
  assert.ok(existsSync(join(ROOT, "agent-dev", "registry", "products.json")));
  assert.match(runCli("products.mjs", ["add", file, "--root", ROOT]).stderr, /已经在登记表里/);
  assert.equal(runCli("products.mjs", ["add", file, "--replace", "--root", ROOT]).status, 0);
  const bad = { products: [{ id: "Bad_ID!", ...base, evidence: "verified" }] };
  writeFileSync(file, JSON.stringify(bad));
  const rejected = runCli("products.mjs", ["add", file, "--root", ROOT]);
  assert.notEqual(rejected.status, 0);
  assert.match(rejected.stderr, /id 只能用/);
  const noSource = { products: [{ id: "test-verified", ...base, evidence: "verified" }] };
  writeFileSync(file, JSON.stringify(noSource));
  assert.match(runCli("products.mjs", ["add", file, "--root", ROOT]).stderr, /来源/);
  const badDate = { products: [{ id: "test-verified", ...base, evidence: "verified", sourceId: "agents-md", verified: "20250101" }] };
  writeFileSync(file, JSON.stringify(badDate));
  assert.match(runCli("products.mjs", ["add", file, "--root", ROOT]).stderr, /必须写核验日期/);
  const badCategory = { products: [{ id: "test-cat", ...base, category: "no-such-cat", evidence: "secondary", checkUrl: "https://example.com/x" }] };
  writeFileSync(file, JSON.stringify(badCategory));
  assert.match(runCli("products.mjs", ["add", file, "--root", ROOT]).stderr, /品类/);
});
test("products check：登记表体检退出码 0", () => {
  const r = runCli("products.mjs", ["check", "--root", ROOT]);
  assert.equal(r.status, 0, r.stdout);
  assert.match(r.stdout, /快照日期/);
});

// ---------- calc.mjs ----------
test("calc --list 与 --help", () => {
  const list = runCli("calc.mjs", ["--list"]);
  assert.equal(list.status, 0);
  assert.match(list.stdout, /cost/);
  assert.match(list.stdout, /roi/);
  const help = runCli("calc.mjs", ["cost", "--help"]);
  assert.equal(help.status, 0);
  assert.match(help.stdout, /--cached-share/);
});
test("calc cost --json：数值与输入表", () => {
  const r = runCli("calc.mjs", ["cost", "--in-tokens", "3000", "--out-tokens", "800", "--in-price", "3", "--out-price", "15", "--cached-share", "0.5", "--rpd", "1000", "--days", "30", "--json"]);
  assert.equal(r.status, 0);
  const j = JSON.parse(r.stdout);
  assert.ok(Math.abs(j.perRequest - 0.01695) < 1e-9);
});
test("calc reliability --out：写底稿并拒绝覆盖", () => {
  const out = join(PROJ, "04-eval", "reliability.md");
  mkdirSync(join(PROJ, "04-eval"), { recursive: true });
  const w = runCli("calc.mjs", ["reliability", "--steps", "5", "--success", "0.95", "--target", "0.9", "--out", out]);
  assert.equal(w.status, 0, w.stderr || w.stdout);
  assert.match(readFileSync(out, "utf8"), /口径与假设/);
  assert.notEqual(runCli("calc.mjs", ["reliability", "--steps", "5", "--out", out]).status, 0);
});
test("calc：未知子命令、未知参数、位置参数都被拒绝", () => {
  assert.notEqual(runCli("calc.mjs", ["nope"]).status, 0);
  assert.notEqual(runCli("calc.mjs", ["cost", "--bogus", "1"]).status, 0);
  assert.notEqual(runCli("calc.mjs", ["cost", "extra-positional"]).status, 0);
});
test("calc：比例可以写成 0.6 或 60", () => {
  const a = JSON.parse(runCli("calc.mjs", ["cache", "--hit-rate", "0.6", "--json"]).stdout);
  const b = JSON.parse(runCli("calc.mjs", ["cache", "--hit-rate", "60", "--json"]).stdout);
  assert.ok(Math.abs(a.monthly - b.monthly) < 1e-9);
});

// ---------- verify.mjs ----------
test("verify --offline：不联网列出清单并统计 manual", () => {
  const r = runCli("verify.mjs", ["--offline", "--root", ROOT]);
  assert.equal(r.status, 0);
  assert.match(r.stdout, /mcp-spec-releases/);
  assert.match(r.stdout, /需人工核对/);
});
test("verify --list 与 --only 校验", () => {
  const list = runCli("verify.mjs", ["--list"]);
  assert.equal(list.status, 0);
  assert.match(list.stdout, /共 \d+ 条来源/);
  assert.notEqual(runCli("verify.mjs", ["--only", "no-such-id", "--root", ROOT]).status, 0);
});
test("verify --gap 过小被拒绝", () => {
  assert.notEqual(runCli("verify.mjs", ["--offline", "--gap", "10", "--root", ROOT]).status, 0);
});
