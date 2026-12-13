import { test } from "node:test";
import assert from "node:assert/strict";
import { deflateSync } from "node:zlib";
import { pdfToText } from "../skills/thinker-os/scripts/lib/pdf-text.mjs";

// 拼一份没有交叉引用表的最小 PDF：解析器用不到交叉引用表，只按对象读。
const obj = (num, dict, stream) =>
  stream === undefined ? `${num} 0 obj\n${dict}\nendobj\n` : `${num} 0 obj\n<< ${dict} /Length ${stream.length} >>\nstream\n${stream}\nendstream\nendobj\n`;
const page = (contents, fonts) =>
  `%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n` +
  `3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << ${fonts} >> >> /Contents ${contents} >>\nendobj\n`;
const helvetica = obj(5, "/Type /Font /Subtype /Type1 /BaseFont /Helvetica");
const toPdf = (text) => Buffer.from(text, "latin1");

test("PDF：没压缩的内容流，单字节字体", () => {
  const pdf = page("4 0 R", "/F1 5 0 R") + obj(4, "", "BT /F1 12 Tf (Hello world) Tj (, again) Tj ET") + helvetica;
  const r = pdfToText(toPdf(pdf));
  assert.equal(r.pages, 1);
  assert.equal(r.text.trim(), "Hello world, again");
});

test("PDF：压缩的内容流，TJ 数组里的字距调整", () => {
  // 字距调整小于 -150（千分之一字宽）当空格；-6 这种细调不当空格。
  const content = "BT /F1 12 Tf 72 700 Td [(Warr)-6(en)-250(Buffett)] TJ T* [(wrote)-250(this)] TJ ET";
  const pdf = page("4 0 R", "/F1 5 0 R") + obj(4, "/Filter /FlateDecode", deflateSync(Buffer.from(content)).toString("latin1")) + helvetica;
  const text = pdfToText(toPdf(pdf)).text.replace(/\s+/g, " ").trim();
  assert.equal(text, "Warren Buffett wrote this");
});

test("PDF：两字节字体靠 ToUnicode 映射表还原", () => {
  const cmap = "begincmap 2 beginbfchar <0024> <4E2D> <0025> <56FD> endbfchar 1 beginbfrange <0030> <0032> [<0041> <0042> <0043>] endbfrange 1 beginbfrange <0040> <0042> <0061> endbfrange endcmap";
  const font = obj(6, "/Type /Font /Subtype /Type0 /BaseFont /ABC+Font /Encoding /Identity-H /ToUnicode 8 0 R") + obj(8, "/Filter /FlateDecode", deflateSync(Buffer.from(cmap)).toString("latin1"));
  const pdf =
    page("4 0 R", "/TT0 6 0 R") +
    obj(4, "/Filter /FlateDecode", deflateSync(Buffer.from("BT /TT0 12 Tf <0024002500310041> Tj ET")).toString("latin1")) +
    font;
  assert.equal(pdfToText(toPdf(pdf)).text.trim(), "中国Bb");
});

test("PDF：字体用 Differences 改了字形，括号字符串里是八进制转义", () => {
  const font = obj(5, "/Type /Font /Subtype /Type1 /BaseFont /Times-Roman /Encoding <</Differences [133 /ellipsis 146 /quoteright]>>");
  const pdf = page("4 0 R", "/F1 5 0 R") + obj(4, "", "BT /F1 12 Tf (It\\222s ours\\205) Tj ET") + font;
  assert.equal(pdfToText(toPdf(pdf)).text.trim(), "It’s ours…");
});

test("PDF：逐词定位的版面，同一行的小幅横移算空格，纵向移动算换行", () => {
  const content = "BT /F1 12 Tf 72 700 Td (What) Tj 20 0 Td (I) Tj 27 0 Td (assessed) Tj 0 -14 Td (next) Tj 30 0 Td (line) Tj ET";
  const pdf = page("4 0 R", "/F1 5 0 R") + obj(4, "", content) + helvetica;
  assert.equal(pdfToText(toPdf(pdf)).text.replace(/\s+/g, " ").trim(), "What I assessed next line");
});

test("PDF：读不出文字时返回空，不乱编", () => {
  assert.equal(pdfToText(toPdf("not a pdf at all, just text")).text, "");
  const scanned = page("4 0 R", "") + obj(4, "", "q 612 0 0 792 0 0 cm /Im0 Do Q");
  assert.equal(pdfToText(toPdf(scanned)).text.trim(), "");
});
