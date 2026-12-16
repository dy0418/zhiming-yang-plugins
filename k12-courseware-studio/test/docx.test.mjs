// Word 生成器：特殊字符转义、条目里的换行、列宽分配、答题横线、属性顺序
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Docx, markdownToDocx } from "../skills/k12-courseware-studio/scripts/lib/docx.mjs";
import { tmp, parts, xmlProblem } from "./helpers.mjs";

const make = (fn) => {
  const file = join(tmp(), "d.docx");
  const d = new Docx({ title: "测试文档" });
  fn(d);
  d.save(file);
  return { file, doc: parts(file)["word/document.xml"], all: parts(file) };
};
// 去掉标签并还原转义后的可见文字
const plain = (xml) => xml.replace(/<[^>]+>/g, "").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");

test("特殊字符（& < >）被转义，文字内容不丢", () => {
  const { doc } = make((d) => d.p("A & B < C > D，还有控制符\u0001\u0002"));
  assert.equal(xmlProblem(doc), "");
  assert.ok(plain(doc).includes("A & B < C > D，还有控制符"));
  assert.ok(!/[\u0001\u0002]/.test(doc), "控制符不能进入 XML");
});

test("文字里的标记不会造成转义混乱", () => {
  const { doc } = make((d) => d.p("a<b 且 **c & d**"));
  assert.equal(xmlProblem(doc), "");
  assert.ok(plain(doc).includes("a<b 且 c & d"));
});

test("条目里的换行另起一段并保持缩进，不用行内换行", () => {
  const { doc } = make((d) => d.item("2.", "第一行\n第二行"));
  assert.ok(!doc.includes("<w:br/>"), "条目里不应出现行内换行");
  const paras = doc.match(/<w:p>[\s\S]*?<\/w:p>/g);
  assert.equal(paras.length, 2);
  found(paras[0], /w:left="440" w:hanging="440"/, "首行悬挂缩进");
  found(paras[1], /w:left="440" w:firstLineChars="0" w:firstLine="0"/, "后续段落保持缩进");
  assert.ok(!/w:hanging/.test(paras[1]));
});
const found = (text, re, what) => assert.ok(re.test(text), `缺少：${what}`);

test("普通段落里的换行用行内换行", () => {
  const { doc } = make((d) => d.p("第一行\n第二行"));
  assert.ok(doc.includes("<w:br/>"));
});

test("表格：总宽超过版心时只压缩宽列，窄列保持原宽；不超过时原样使用", () => {
  const { doc } = make((d) => d.table({ widths: [400, 400, 9000], rows: [["1", "a", "很长的内容".repeat(20)]] }));
  const cols = [...doc.matchAll(/<w:gridCol w:w="(\d+)"/g)].map((m) => Number(m[1]));
  assert.equal(cols[0], 400, "窄列保持原宽");
  assert.equal(cols[1], 400);
  const total = Number(/<w:tblW w:w="(\d+)"/.exec(doc)[1]);
  assert.ok(total <= 9072 && total >= 9060, `总宽应正好是版心宽度，现在是 ${total}`);
  const { doc: small } = make((d) => d.table({ widths: [1000, 2000], rows: [["a", "b"]] }));
  assert.deepEqual([...small.matchAll(/<w:gridCol w:w="(\d+)"/g)].map((m) => Number(m[1])), [1000, 2000]);
});

test("表格：跨列、表头底色、不跨页", () => {
  const { doc } = make((d) => d.table({ widths: [2000, 2000, 2000], header: ["a", "b", "c"], rows: [[{ text: "跨两列", span: 2 }, "x"]], noSplit: true }));
  found(doc, /<w:gridSpan w:val="2"\/>/, "跨列");
  found(doc, /w:fill="E6EBF2"/, "表头底色");
  found(doc, /<w:tblHeader\/><w:cantSplit\/>/, "表头重复且不跨页");
});

test("答题横线：每行一条下边框，行高固定；0 行不产生表格", () => {
  const { doc } = make((d) => d.ruled(3));
  assert.equal((doc.match(/<w:trHeight w:val="440" w:hRule="exact"\/>/g) || []).length, 3);
  assert.equal((doc.match(/<w:tcBorders><w:bottom w:val="single"/g) || []).length, 3);
  assert.equal((doc.match(/<w:tbl>/g) || []).length, 1);
  const { doc: none } = make((d) => d.ruled(0));
  assert.ok(!none.includes("<w:tbl>"));
});

test("文字属性的元素顺序符合规范：字体、加粗、颜色、字号、上下标", () => {
  const { doc } = make((d) => d.p([{ text: "x", bold: true, color: "FF0000", size: 28, sup: true }]));
  const rpr = /<w:rPr>([\s\S]*?)<\/w:rPr>/.exec(doc)[1];
  const order = ["<w:rFonts", "<w:b/>", '<w:color w:val="FF0000"', '<w:sz w:val="28"/>', '<w:vertAlign w:val="superscript"'].map((tag) => rpr.indexOf(tag));
  assert.ok(order.every((i) => i >= 0), rpr);
  assert.deepEqual([...order].sort((a, b) => a - b), order);
});

test("页脚有页码域，文件里有样式和文档部件", () => {
  const { all } = make((d) => d.p("x"));
  found(all["word/footer1.xml"], /PAGE[\s\S]*NUMPAGES/, "页码和总页数");
  for (const name of ["[Content_Types].xml", "_rels/.rels", "word/document.xml", "word/styles.xml", "word/footer1.xml", "word/_rels/document.xml.rels", "docProps/core.xml"]) assert.ok(all[name], `缺部件 ${name}`);
});

test("Markdown：表格列宽按字数换算成缇，标题和条目照常", () => {
  const dir = tmp();
  const out = join(dir, "m.docx");
  markdownToDocx("# 标题\n\n| 课时 | 很长很长的说明文字 |\n|---|---|\n| 1 | 内容 |\n", { title: "t", outPath: out });
  const doc = parts(out)["word/document.xml"];
  const cols = [...doc.matchAll(/<w:gridCol w:w="(\d+)"/g)].map((m) => Number(m[1]));
  assert.equal(cols.length, 2);
  assert.ok(cols[1] > cols[0] && cols[0] >= 800, `列宽 ${cols.join(", ")}`);
});

test("Word 里的上下标用 vertAlign", () => {
  const { doc } = make((d) => d.p("H_2O 与 x^2"));
  found(doc, /<w:vertAlign w:val="subscript"\/>[\s\S]{0,80}2</, "下标");
  found(doc, /<w:vertAlign w:val="superscript"\/>[\s\S]{0,80}2</, "上标");
});
void readFileSync;

test("字符串数组分段落：每个元素一段，中间不用行内换行", () => {
  const { doc } = make((d) => d.p(["第一段", "第二段", "第三段"]));
  assert.equal((doc.match(/<w:p>/g) || []).length, 3);
  assert.ok(!doc.includes("<w:br/>"));
  const paras = doc.split("</w:p>").slice(0, -1).map(plain);
  assert.equal(paras.length, 3);
  assert.ok(paras[0].includes("第一段") && !paras[0].includes("第二段"), "第一段里只有第一段");
});

test("下划线属性排在字号之后（符合 WordprocessingML 的元素顺序）", () => {
  const { doc } = make((d) => d.p([{ text: "x", size: 28, underline: true, italic: true }]));
  const rpr = /<w:rPr>([\s\S]*?)<\/w:rPr>/.exec(doc)[1];
  const order = ["<w:i/>", '<w:sz w:val="28"/>', '<w:u w:val="single"/>'].map((tag) => rpr.indexOf(tag));
  assert.ok(order.every((i) => i >= 0), rpr);
  assert.deepEqual([...order].sort((a, b) => a - b), order);
});
