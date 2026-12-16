// lib 单元测试：cli/csv/net 是纯模块，直接 import 测。
import { test } from "node:test";
import assert from "node:assert/strict";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";

const SCRIPTS = join(dirname(fileURLToPath(import.meta.url)), "..", "skills", "intelligent-driving-expert", "scripts");
const cli = await import(pathToFileURL(join(SCRIPTS, "lib", "cli.mjs")));
const csv = await import(pathToFileURL(join(SCRIPTS, "lib", "csv.mjs")));
const net = await import(pathToFileURL(join(SCRIPTS, "lib", "net.mjs")));

const dirs = [];
function tempDir() {
  const d = mkdtempSync(join(tmpdir(), "zhidrive-lib-"));
  dirs.push(d);
  return d;
}
process.on("exit", () => {
  for (const d of dirs.splice(0)) {
    try {
      rmSync(d, { recursive: true, force: true, maxRetries: 3 });
    } catch {}
  }
});

test("mdTable：竖线与换行转义", () => {
  const t = cli.mdTable(["a", "b"], [["x|y", "l1\nl2"]]);
  assert.ok(t.includes("x\\|y"));
  assert.ok(t.includes("l1 l2"));
});

test("mdTable：表头分隔行", () => {
  const t = cli.mdTable(["h1", "h2"], []);
  assert.ok(t.includes("| h1 | h2 |"));
  assert.ok(t.includes("|---|---|"));
});

test("parseCsv：引号字段含逗号与成对引号、CRLF", () => {
  const rows = csv.parseCsv('a,b\r\n"1,2","he said ""hi"""\r\n');
  assert.equal(rows.length, 2);
  assert.deepEqual(rows[1], ["1,2", 'he said "hi"']);
});

test("parseCsv：自动分隔符（分号/制表符）", () => {
  assert.deepEqual(csv.parseCsv("a;b\n1;2")[1], ["1", "2"]);
  assert.deepEqual(csv.parseCsv("a\tb\n1\t2")[1], ["1", "2"]);
});

test("writeCsv→readCsv 往返保留引号值", () => {
  const file = join(tempDir(), "rt.csv");
  csv.writeCsv(file, [{ n: "甲,乙", v: 'say "ok"' }, { n: "plain", v: "3" }]);
  const back = csv.readCsv(file);
  assert.equal(back[0].n, "甲,乙");
  assert.equal(back[1].v, "3");
});

test("readCsv 跳过 # 注释行", () => {
  const file = join(tempDir(), "c.csv");
  writeFileSync(file, "# 注释\nid,q\nA,1\n", "utf8");
  const rows = csv.readCsv(file);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].id, "A");
});

test("saveMd 带生成头与元信息", () => {
  const file = join(tempDir(), "r.md");
  cli.saveMd(file, "标题", "正文", { 输入: "x.csv" });
  const t = readFileSync(file, "utf8");
  assert.ok(t.startsWith("# 标题"));
  assert.ok(t.includes("由智驾全链路技术专家脚本生成于"));
  assert.ok(t.includes("输入：x.csv"));
  assert.ok(t.includes("正文"));
});

test("stripHtml 去脚本与标签、还原实体", () => {
  const s = net.stripHtml("<script>bad()</script><p>A&amp;B</p><div>C&nbsp;D</div>");
  assert.ok(!s.includes("bad()"));
  assert.ok(s.includes("A&B"));
  assert.ok(s.includes("C D"));
});

test("todayStr 偏移", () => {
  const a = cli.todayStr();
  const b = cli.todayStr(1);
  assert.notEqual(a, b);
  assert.match(a, /^\d{4}-\d{2}-\d{2}$/);
});

test("parseArgs 布尔与带值 flag", () => {
  const { pos, flags } = cli.parseArgs(["init", "dir", "--name", "x", "--force"]);
  assert.deepEqual(pos, ["init", "dir"]);
  assert.equal(flags.name, "x");
  assert.equal(flags.force, true);
});
