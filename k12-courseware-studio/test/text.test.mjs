// 行内标记解析、公式转写、文字度量
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseInline, texToUnicode, plain, countLines, textHeight, fitSize, charEm } from "../skills/k12-courseware-studio/scripts/lib/text.mjs";

const show = (input, warns = []) => parseInline(input, warns).map((r) => (r.br ? "<BR>" : r.text + (r.sup ? "^" : r.sub ? "_" : "") + (r.bold ? "B" : "") + (r.mark ? "M" : ""))).join("|");

test("粗体和强调", () => {
  assert.equal(show("**重点**：==方程== 是等式"), "重点B|：|方程M| 是等式");
  assert.equal(show("没闭合的 **粗体"), "没闭合的 **粗体", "没闭合的标记按原样保留");
});

test("上下标：单字符可省花括号", () => {
  assert.equal(show("x^2 + 2x + 1"), "x|2^| + 2x + 1");
  assert.equal(show("H_2O 和 SO_{4}^{2-}"), "H|2_|O 和 SO|4_|2-^");
  assert.equal(show("面积是 6 cm^2"), "面积是 6 cm|2^");
});

test("连续下划线是填空线，不当成下标", () => {
  assert.equal(show("姓名：______ 得分：____"), "姓名：______ 得分：____");
});

test("行内公式转成 Unicode 文字", () => {
  assert.equal(plain("$a \\le b$"), "a ≤ b");
  assert.equal(plain("$30^\\circ$"), "30°");
  assert.equal(plain("$x \\in \\mathbb{R}$"), "x ∈ ℝ");
  assert.equal(plain("$\\frac{a+b}{2a}$"), "(a+b)/2a");
  assert.equal(plain("$\\sqrt[3]{8}$"), "∛8");
  assert.equal(show("$\\sqrt{x^2+1}$"), "√(x|2^|+1)", "根号里的上标保持上标格式");
});

test("不认识的公式命令会报警告并保留原名", () => {
  const warns = [];
  assert.equal(plain("$\\unknowncmd{x}$", warns), "unknowncmdx");
  assert.equal(warns.length, 1);
  assert.match(warns[0], /unknowncmd/);
});

test("换行", () => {
  assert.equal(show("第一行\\n第二行"), "第一行|<BR>|第二行");
  assert.equal(show("第一行\n第二行"), "第一行|<BR>|第二行");
});

test("行数估算：放得下是一行，放不下才换行，结尾换行不占行", () => {
  assert.equal(countLines(parseInline("测试"), 4, 24), 1);
  assert.equal(countLines(parseInline("测".repeat(30)), 4, 24), 3, "4 英寸宽 24 磅一行放 12 个汉字");
  assert.equal(countLines(parseInline("a\n\nb\n"), 4, 24), 3);
  assert.equal(countLines(parseInline(""), 4, 24), 1);
});

test("高度随字号和行数变化", () => {
  assert.ok(textHeight(parseInline("测试测试"), 4, 24) < textHeight(parseInline("测试测试"), 4, 36));
  assert.ok(charEm("中") > charEm("a"));
  assert.ok(charEm("²") < charEm("2"));
});

test("fitSize 从大到小选放得下的字号，都放不下就用最小字号并提示", () => {
  assert.equal(fitSize(parseInline("短标题"), 10, 1, [40, 36, 32], "标题", () => {}), 40);
  const warns = [];
  const size = fitSize(parseInline("很长的标题".repeat(8)), 3, 0.4, [40, 36, 32], "第 3 页标题", (m) => warns.push(m));
  assert.equal(size, 32);
  assert.equal(warns.length, 1);
  assert.match(warns[0], /第 3 页标题/);
});

test("texToUnicode：分式分子分母带加减号时加括号", () => {
  assert.equal(texToUnicode("\\frac{1}{x-1}").map((p) => p.text).join(""), "1/(x-1)");
  assert.equal(texToUnicode("\\frac{x}{2}").map((p) => p.text).join(""), "x/2");
});

test("行高是字号的 1.34 倍（与排版时写入的精确行距一致）", () => {
  assert.ok(Math.abs(textHeight(parseInline("一行"), 4, 24) - (24 * 1.34) / 72) < 1e-9);
});

test("一个汉字按一个字宽估算，另留 4% 余量：4 英寸宽 24 磅一行放 11 个汉字", () => {
  // 12 个汉字正好占满 4 英寸，估算器按保守原则算作两行，宁可早一点缩小字号，也不让文字溢出文本框
  assert.equal(countLines(parseInline("测".repeat(11)), 4, 24), 1);
  assert.equal(countLines(parseInline("测".repeat(12)), 4, 24), 2);
  assert.equal(countLines(parseInline("测".repeat(24)), 4, 24), 3);
  assert.equal(charEm("中"), 1);
});
