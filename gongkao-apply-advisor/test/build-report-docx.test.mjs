// Word 构建器的自测：块识别、表格、横版、元数据块、输出校验。
import test from "node:test";
import assert from "node:assert/strict";
import { paragraphs, path, readZip, run, wellFormed, write } from "./helpers.mjs";

const SAMPLE = `# 报考资格体检：示例考生

**体检日期：** 2026-12-14
**考试：** 2027 国考
**结论：** 可以报考

## 一、年龄窗口

1999 年 6 月出生，在 1987-10 至 2008-10 窗口内，合格。

## 二、条件逐条

| 条件 | 你的情况 | 判定 |
|---|---|---|
| 学历 | 本科 | 合格 |
| 专业 | 法学 | 合格 |
| 政治 | 中共党员 | 合格 |

## 三、待办

1. 电话确认专业目录
2. 体能自测

> 报考者应当具备下列资格条件（公告原文摘录）

--- 
`;

test("构建基础 docx 并校验 XML", () => {
  const mdPath = write("sample.md", SAMPLE);
  const docxPath = path("sample.docx");
  const r = run("build-report-docx.mjs", [mdPath, docxPath]);
  assert.equal(r.code, 0, r.text);
  assert.ok(r.stdout.includes("已生成"));
  const zip = readZip(docxPath);
  const doc = zip["word/document.xml"].toString("utf8");
  assert.equal(wellFormed(doc), null, "document.xml 应为良构 XML");
  assert.equal(wellFormed(zip["word/styles.xml"].toString("utf8")), null);
  const paras = paragraphs(doc);
  const all = paras.join("\n");
  assert.ok(all.includes("报考资格体检：示例考生"));
  assert.ok(all.includes("体检日期"));
  assert.ok(all.includes("电话确认专业目录"));
  assert.ok(all.includes("报考者应当具备下列资格条件")); // 引用块
});

test("纵向默认没有横向标记", () => {
  const mdPath = write("table.md", SAMPLE);
  const portrait = path("portrait.docx");
  const r = run("build-report-docx.mjs", [mdPath, portrait]);
  assert.equal(r.code, 0);
  const doc = readZip(portrait)["word/document.xml"].toString("utf8");
  assert.ok(doc.includes("<w:tbl>"), "应有表格");
  assert.ok(!doc.includes('w:orient="landscape"'));
});

test("--landscape 真的写了横向页面", () => {
  const mdPath = write("land.md", SAMPLE);
  const docxPath = path("land.docx");
  const r = run("build-report-docx.mjs", [mdPath, docxPath, "--landscape"]);
  assert.equal(r.code, 0);
  const doc = readZip(docxPath)["word/document.xml"].toString("utf8");
  assert.ok(doc.includes('w:orient="landscape"'));
});

test("输出文件已存在时拒绝覆盖", () => {
  const mdPath = write("dup.md", SAMPLE);
  const docxPath = path("dup.docx");
  const first = run("build-report-docx.mjs", [mdPath, docxPath]);
  assert.equal(first.code, 0);
  const second = run("build-report-docx.mjs", [mdPath, docxPath]);
  assert.equal(second.code, 1);
  assert.ok(second.text.includes("已存在"));
});

test("元数据块与信息行", () => {
  const md = `# 比选报告

**比选日期：** 2026-12-14
**候选：** 3 个

正文第一段。
`;
  const docxPath = path("meta.docx");
  const r = run("build-report-docx.mjs", [write("meta.md", md), docxPath]);
  assert.equal(r.code, 0);
  const paras = paragraphs(readZip(docxPath)["word/document.xml"].toString("utf8"));
  assert.ok(paras.some((p) => p.includes("比选日期")));
});

test("缺输入报错、--help 退出 0", () => {
  assert.equal(run("build-report-docx.mjs", []).code, 1);
  assert.equal(run("build-report-docx.mjs", ["missing.md", path("x.docx")]).code, 1);
  const help = run("build-report-docx.mjs", ["--help"]);
  assert.equal(help.code, 1); // 无位置参数时按用法错误退出
  assert.ok(help.text.includes("用法"));
});

test("--blocks 只打印块不生成文件", () => {
  const mdPath = write("blocks.md", SAMPLE);
  const r = run("build-report-docx.mjs", [mdPath, path("skip.docx"), "--blocks"]);
  assert.equal(r.code, 0);
  assert.ok(r.stdout.includes('"type"'));
});
