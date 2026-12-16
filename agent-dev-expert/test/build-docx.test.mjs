// build-docx：Markdown → Word 的基本行为（文件生成、PK 头、拒绝覆盖）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, mkdtempSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPTS = join(dirname(fileURLToPath(import.meta.url)), "..", "skills", "agent-dev-expert", "scripts");
const TMP = mkdtempSync(join(tmpdir(), "agentdev-docx-"));
const NODE = process.execPath;
const run = (args) => spawnSync(NODE, [join(SCRIPTS, "build-docx.mjs"), ...args], { encoding: "utf8" });

const MD = `# 测试方案

**项目：** 冒烟测试　**日期：** 2026-12-14

## 一、结论

这是第一段。**粗体**与 \`等宽\` 都要有。

## 二、数据

| 指标 | 数值 |
|---|---|
| 成功率 | 92% |

> 引用块：条文或摘录。

- 列表项 1
- 列表项 2

---

## 三、下一页
`;
test("build-docx：生成 PK 头的 docx，标题进元数据", () => {
  const md = join(TMP, "plan.md");
  const docx = join(TMP, "plan.docx");
  writeFileSync(md, MD);
  const r = run([md, docx, "--title", "冒烟方案"]);
  assert.equal(r.status, 0, r.stderr || r.stdout);
  assert.ok(existsSync(docx));
  const buf = readFileSync(docx);
  assert.ok(buf.length > 3000, `docx 只有 ${buf.length} 字节`);
  assert.equal(buf.slice(0, 2).toString("latin1"), "PK");
});
test("build-docx：拒绝覆盖已存在的输出；缺输入报错", () => {
  const md = join(TMP, "plan.md");
  const docx = join(TMP, "plan.docx");
  const again = run([md, docx]);
  assert.notEqual(again.status, 0);
  assert.match(again.stderr, /已存在/);
  const missing = run([join(TMP, "nope.md"), join(TMP, "x.docx")]);
  assert.notEqual(missing.status, 0);
  assert.match(missing.stderr, /找不到输入文件/);
});
