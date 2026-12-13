import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { inflateRawSync } from "node:zlib";

const here = dirname(fileURLToPath(import.meta.url));
const script = join(here, "..", "skills", "thinker-os", "scripts", "build-report-docx.mjs");

// 读出 docx（一个 zip）里的全部文件。
function readZip(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= 0; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  assert.ok(eocd >= 0, "找不到 zip 的目录结尾");
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const files = {};
  for (let i = 0; i < count; i++) {
    const method = buf.readUInt16LE(p + 10);
    const csize = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString("utf8");
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const data = buf.subarray(start, start + csize);
    files[name] = method === 8 ? inflateRawSync(data) : data;
    p += 46 + nameLen + extraLen + commentLen;
  }
  return files;
}

// 标签是否配对：遇到开始标签压栈，结束标签弹栈比对。
function unbalanced(xml) {
  const stack = [];
  for (const m of xml.matchAll(/<\/?(\w[\w:.-]*)(?:"[^"]*"|'[^']*'|[^'">])*\/?>/g)) {
    if (m[0].endsWith("/>")) continue;
    if (m[0].startsWith("</")) {
      if (stack.pop() !== m[1]) return m[1];
    } else stack.push(m[1]);
  }
  return stack.length ? stack.pop() : "";
}

test("Markdown 稿能排成 Word，每个部件的标签都配对", () => {
  const dir = mkdtempSync(join(tmpdir(), "thinker-os-docx-"));
  const out = join(dir, "报告.docx");
  try {
    const run = spawnSync(process.execPath, [script, join(here, "sample-report.md"), out], { encoding: "utf8" });
    assert.equal(run.status, 0, run.stderr || run.stdout);
    assert.ok(existsSync(out), "没有生成 docx");
    assert.ok(run.stdout.includes("已生成"));
    assert.ok(run.stdout.includes("表格 1 个"), run.stdout);
    assert.ok(!/粗体没有闭合|竖线/.test(run.stdout), run.stdout);

    const files = readZip(readFileSync(out));
    for (const name of ["[Content_Types].xml", "_rels/.rels", "docProps/core.xml", "word/document.xml", "word/styles.xml", "word/header1.xml", "word/footer1.xml", "word/_rels/document.xml.rels"]) {
      assert.ok(files[name], `缺少 ${name}`);
    }
    for (const [name, data] of Object.entries(files)) {
      assert.equal(unbalanced(data.toString("utf8")), "", `${name} 的标签不配对`);
    }
    const document = files["word/document.xml"].toString("utf8");
    assert.ok(document.includes("测试报告"));
    assert.ok(document.includes("Invert, always invert."));
    assert.ok(document.includes("<w:tbl>"));
    assert.ok(document.includes("不代表本人观点"));
    assert.ok(files["docProps/core.xml"].toString("utf8").includes("thinker-os"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("输出文件已存在时不覆盖", () => {
  const dir = mkdtempSync(join(tmpdir(), "thinker-os-docx-"));
  const out = join(dir, "报告.docx");
  try {
    spawnSync(process.execPath, [script, join(here, "sample-report.md"), out], { encoding: "utf8" });
    const before = readFileSync(out);
    const again = spawnSync(process.execPath, [script, join(here, "sample-report.md"), out], { encoding: "utf8" });
    assert.notEqual(again.status, 0);
    assert.ok(again.stderr.includes("已存在"));
    assert.deepEqual(readFileSync(out), before);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
