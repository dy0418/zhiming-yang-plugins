// 成稿脚本（Markdown → Word）的测试。生成的文件用测试辅助读回来，检查 zip 结构、XML 是否配对、文字是否都在。
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { paragraphs, readZip, wellFormed } from "./lib/docx.mjs";

const script = join(dirname(fileURLToPath(import.meta.url)), "..", "skills", "general-practice-medicine", "scripts", "build-health-docx.mjs");
const dir = mkdtempSync(join(tmpdir(), "gp-docx-test-"));
test.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));

let n = 0;
/** 写一份 Markdown 稿，排成 Word，把文件内容读回来。 */
function build(md, ...flags) {
  const name = `sample-${++n}`;
  const src = join(dir, `${name}.md`);
  const dst = join(dir, `${name}.docx`);
  writeFileSync(src, md, "utf8");
  const r = spawnSync(process.execPath, [script, src, dst, ...flags], { encoding: "utf8" });
  const entries = r.status === 0 ? readZip(readFileSync(dst)) : null;
  return { code: r.status, out: r.stdout, err: r.stderr, entries, dst };
}

const SAMPLE = `# 关于体检报告的解读

**咨询对象：** 张先生
**日期：** 2026-12-13

（健康知识答复 · 供参考）

## 一、结论

1. **低密度脂蛋白偏高。** 依据见第二节。
2. 血压 135/95 mmHg，https://example.invalid/a-long-link-that-must-not-be-stretched

- 第一条
- 第二条

> 指南原句放在引用块里。

| 项目 | 结果 | 参考 | 判断 |
| --- | --- | --- | --- |
| 血压 | 135/95 mmHg | <120/80 | 偏高 |

---

## 二、来源与核对状态

每次 500 mg

<script>alert(1)</script> & 特殊字符

## 三、声明

本答复供参考，不能替代医生面诊。
`;

test("成稿：文件结构齐全，每个 XML 部件标签都配对", () => {
  const { code, entries } = build(SAMPLE);
  assert.equal(code, 0);
  for (const name of ["[Content_Types].xml", "_rels/.rels", "docProps/core.xml", "word/document.xml", "word/_rels/document.xml.rels", "word/styles.xml", "word/header1.xml", "word/footer1.xml"]) {
    assert.ok(entries.has(name), `缺少 ${name}`);
  }
  for (const [name, data] of entries) {
    assert.equal(wellFormed(data.toString("utf8")), "", `${name} 标签不配对`);
  }
  assert.match(entries.get("docProps/core.xml").toString("utf8"), /<dc:creator>general-practice-medicine<\/dc:creator>/);
  assert.match(entries.get("word/footer1.xml").toString("utf8"), /PAGE/);
});

test("成稿：文字都在，特殊字符被转义，标题和副标题分开排", () => {
  const { entries } = build(SAMPLE);
  const doc = entries.get("word/document.xml").toString("utf8");
  const paras = paragraphs(doc);
  assert.equal(paras[0], "关于体检报告的解读");
  assert.ok(paras.includes("（健康知识答复 · 供参考）"));
  assert.ok(paras.includes("一、结论"));
  assert.ok(paras.some((p) => p.includes("低密度脂蛋白偏高。")), "编号列表项");
  assert.ok(paras.some((p) => p.includes("https://example.invalid/a-long-link")), "带网址的段落");
  assert.ok(paras.some((p) => p.includes("第一条")) && paras.some((p) => p.includes("第二条")), "项目符号列表项");
  assert.ok(paras.includes("指南原句放在引用块里。"));
  for (const cell of ["项目", "结果", "135/95 mmHg", "<120/80", "偏高"]) assert.ok(paras.includes(cell), `表格单元格 ${cell}`);
  assert.ok(paras.includes("每次 500 mg"));
  assert.ok(paras.includes("<script>alert(1)</script> & 特殊字符"));
  assert.ok(!doc.includes("<script>"), "原文里的尖括号不能当成标签");
  assert.ok(doc.includes("&lt;script&gt;"));
  assert.ok(paras.includes("本答复供参考，不能替代医生面诊。"));
  // 表头在跨页时重复
  assert.match(doc, /<w:tblHeader\/>/);
  assert.match(doc, /<w:br w:type="page"\/>/);
});

test("成稿：页眉是文档标题；列表和带网址的段落左对齐", () => {
  const { entries } = build(SAMPLE);
  const header = entries.get("word/header1.xml").toString("utf8");
  assert.ok(paragraphs(header).includes("关于体检报告的解读"));
  const doc = entries.get("word/document.xml").toString("utf8");
  const fullParas = doc.match(/<w:p>[\s\S]*?<\/w:p>/g) || [];
  const listPara = fullParas.find((p) => p.includes("第一条"));
  assert.match(listPara, /<w:jc w:val="left"\/>/);
  const urlPara = fullParas.find((p) => p.includes("example.invalid"));
  assert.match(urlPara, /<w:jc w:val="left"\/>/);
  const bodyPara = fullParas.find((p) => p.includes("不能替代医生面诊"));
  assert.match(bodyPara, /<w:jc w:val="both"\/>/);
});

test("成稿后的自检提示：剂量、声明、核验字样", () => {
  const withDose = build(SAMPLE);
  assert.match(withDose.out, /提示：稿子里出现了具体剂量（每次 500 mg）/);
  assert.doesNotMatch(withDose.out, /不能替代医生面诊”一类的声明/); // 稿子里有声明
  assert.doesNotMatch(withDose.out, /没有出现核验字样/); // 稿子里有“核对状态”
  const bare = build("# 笔记\n\n## 一节\n\n血糖 5.6 mmol/L，LDL 3.8 mmol/L。\n");
  assert.match(bare.out, /提示：全文没看到“不能替代医生面诊”一类的声明/);
  assert.match(bare.out, /提示：全文没有出现核验字样/);
  assert.doesNotMatch(bare.out, /具体剂量/);
  const units = build("# 笔记\n\n血糖 100 mg/dL，也就是 5.6 mmol/L。不能替代医生面诊。核验：无。\n");
  assert.match(units.out, /血糖同时出现了 mg\/dL 和 mmol\/L/);
});

test("成稿：--no-header 不生成页眉；--landscape 用横向纸张", () => {
  const plain = build(SAMPLE);
  assert.match(plain.entries.get("word/document.xml").toString("utf8"), /<w:headerReference w:type="default" r:id="rId2"\/>/);
  assert.match(plain.entries.get("word/document.xml").toString("utf8"), /<w:pgSz w:w="11906" w:h="16838"\/>/);
  const noHeader = build(SAMPLE, "--no-header");
  assert.equal(noHeader.code, 0);
  assert.equal(noHeader.entries.has("word/header1.xml"), false);
  assert.doesNotMatch(noHeader.entries.get("word/document.xml").toString("utf8"), /headerReference/);
  assert.doesNotMatch(noHeader.entries.get("[Content_Types].xml").toString("utf8"), /header1\.xml/);
  const wide = build(SAMPLE, "--landscape");
  assert.match(wide.entries.get("word/document.xml").toString("utf8"), /<w:pgSz w:w="16838" w:h="11906" w:orient="landscape"\/>/);
});

test("成稿：--title 改页眉和标题；--blocks 只看块、不写文件；输出已存在时拒绝覆盖", () => {
  const titled = build("# 稿子里的标题\n\n正文。\n", "--title", "自定义标题");
  assert.ok(paragraphs(titled.entries.get("word/header1.xml").toString("utf8")).includes("自定义标题"));
  assert.equal(paragraphs(titled.entries.get("word/document.xml").toString("utf8"))[0], "自定义标题");
  const name = `blocks-${++n}`;
  const src = join(dir, `${name}.md`);
  writeFileSync(src, "# 标题\n\n段落。\n", "utf8");
  const dst = join(dir, `${name}.docx`);
  const blocks = spawnSync(process.execPath, [script, src, dst, "--blocks"], { encoding: "utf8" });
  assert.equal(blocks.status, 0);
  assert.equal(blocks.stdout.split("\n")[0], '{"type":"h","level":1,"text":"标题"}');
  assert.equal(existsSync(dst), false, "--blocks 不应写出文件");
  const first = build("# 标题\n\n正文。\n");
  assert.equal(first.code, 0);
  const again = spawnSync(process.execPath, [script, join(dir, "sample-1.md"), first.dst], { encoding: "utf8" });
  assert.equal(again.status, 1);
  assert.match(again.stderr, /输出文件已存在/);
});

test("成稿：长标题不会把单独的左括号甩到一行", () => {
  const title = "关于某位长期高血压合并2型糖尿病及慢性肾脏病患者的健康管理计划（供参考，不替代医生面诊）";
  const { entries } = build(`# ${title}\n\n正文。\n`);
  const paras = paragraphs(entries.get("word/document.xml").toString("utf8"));
  const titleLines = paras.slice(0, 3).filter((p) => p !== "正文。");
  for (const p of titleLines) assert.ok(!/^[（）()]+$/.test(p), `单独的括号被甩成一行：${JSON.stringify(p)}`);
  assert.equal(titleLines.join(""), title, "断行不能丢字");
});

test("成稿：列数多的表格在纵向时提示改用横向", () => {
  const head = Array.from({ length: 9 }, (_, i) => `列${i + 1}`).join(" | ");
  const row = Array.from({ length: 9 }, () => "x").join(" | ");
  const r = build(`# 标题\n\n| ${head} |\n|${Array.from({ length: 9 }, () => " --- ").join("|")}|\n| ${row} |\n`);
  assert.match(r.out, /最宽的表格有 9 列.*--landscape/);
});

test("成稿：用法和找不到输入文件时的退出码", () => {
  const none = spawnSync(process.execPath, [script], { encoding: "utf8" });
  assert.equal(none.status, 1);
  assert.match(none.stdout, /用法：node build-health-docx\.mjs/);
  assert.equal(spawnSync(process.execPath, [script, "--help"], { encoding: "utf8" }).status, 0);
  const missing = spawnSync(process.execPath, [script, join(dir, "no-such.md"), join(dir, "x.docx")], { encoding: "utf8" });
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /找不到输入文件/);
});
