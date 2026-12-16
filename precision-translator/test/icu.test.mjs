import test from "node:test";
import assert from "node:assert/strict";
import { collectVariables, parseArg, parseArgs, riskyApostrophes } from "../skills/precision-translator/scripts/lib/icu.mjs";

test("简单参数：{name}、带类型、带样式", () => {
  assert.equal(parseArg("{name}", 0).kind, "simple");
  assert.equal(parseArg("{ count }", 0).name, "count");
  assert.equal(parseArg("{0}", 0).name, "0");
  assert.deepEqual([parseArg("{n, number}", 0).type, parseArg("{n, number}", 0).end], ["number", 11]);
  // 整串刚好是一个参数时，结束位置等于长度
  for (const text of ["{amount, number, 0.00}", "{d, date, yMMMd}", "{1, date, {mm} {'at'} {hh}}", "{n, number, ::E0}", "{ x , date , y }"]) {
    assert.equal(parseArg(text, 0)?.end, text.length, text);
  }
  assert.equal(parseArg("{x, unit, duration-hour}", 0), null, "不在白名单里的类型不当成 ICU 参数");
});

test("不是参数的花括号一律返回 null", () => {
  for (const text of ["{ a + b }", "{1, 2, 3}", '{"a": 1}', "{x++}", "{0:N2}", "{}", "{x:{y}}", "a{b", ""]) {
    assert.equal(parseArg(text, text.indexOf("{")), null, text);
  }
  assert.equal(parseArg("{}", 0), null, "空花括号不是 ICU 参数（Python 的 {} 写法由格式化规则负责）");
});

test("分支参数：plural / select / selectordinal 的结构", () => {
  const text = "{count, plural, =0 {no items} one {# item} other {# items}}";
  const node = parseArg(text, 0);
  assert.equal(node.kind, "choice");
  assert.equal(node.type, "plural");
  assert.equal(node.end, text.length);
  assert.deepEqual(node.cases.map((c) => c.key), ["=0", "one", "other"]);
  assert.equal(text.slice(node.cases[1].contentStart, node.cases[1].contentEnd), "# item");

  const select = "{gender, select, male {He} female {She} other {They}}";
  assert.deepEqual(parseArg(select, 0).cases.map((c) => c.key), ["male", "female", "other"]);
  assert.equal(parseArg("{pos, selectordinal, one {st} other {th}}", 0).type, "selectordinal");
  assert.equal(parseArg("{count, plural one {x}}", 0), null, "类型名后缺逗号");
  assert.equal(parseArg("{count, plural, one {x}", 0), null, "没有闭合");
  assert.equal(parseArg("{count, plural, one x} other {y}}", 0), null, "分支缺左花括号");
});

test("分支里可以嵌套分支，撇号规则与 ICU 一致", () => {
  const text = "{g, select, male {He has {n, plural, one {# cat} other {# cats}}} other {They have {n, plural, one {# cat} other {# cats}}}}";
  const node = parseArg(text, 0);
  assert.equal(node.end, text.length);
  const whole = (text, note) => assert.equal(parseArg(text, 0)?.end, text.length, note);
  whole("{n, plural, other {it'{s}'}}", "撇号后的 { 开始一段引号文字，到下一个撇号为止");
  assert.equal(parseArg("{n, plural, other {it'{s}}}", 0), null, "引号没有闭合，分支的右花括号被吞进引号里，整条消息非法");
  whole("{n, plural, other {John's {n}}}", "普通撇号就是字面撇号");
  assert.equal(parseArg("{name}'s", 0).end, 6);
  whole("{n, plural, other {a''{n}}}", "两个撇号是字面撇号");
  assert.equal(parseArg("{ folder }", 0).name, "folder", "参数名两边的空格在 ICU 里是允许的");
});

test("parseArgs 只收顶层参数，解析不了的花括号跳过", () => {
  const text = "Hello {name}, you have {count, plural, one {# item} other {# items}} in { folder + x } ({a}).";
  const nodes = parseArgs(text);
  assert.deepEqual(nodes.map((n) => n.name), ["name", "count", "a"]);
  assert.deepEqual(collectVariables(nodes[1], text), ["plural:count"], "分支里没有嵌套参数时只有它自己");
  assert.deepEqual(collectVariables(parseArgs("{a, plural, other {{b} {c}}}")[0], "{a, plural, other {{b} {c}}}"), ["arg:b", "arg:c", "plural:a"]);
});

test("危险撇号：紧挨在 { } | 前面的单撇号", () => {
  assert.deepEqual(riskyApostrophes("l'{name}"), [1]);
  assert.deepEqual(riskyApostrophes("l''{name}"), [], "已转义的不算");
  assert.deepEqual(riskyApostrophes("it's fine"), []);
  assert.deepEqual(riskyApostrophes("'{"), [0]);
  assert.deepEqual(riskyApostrophes("a'}b 'x'|"), [1, 7], "} 和 | 前面的撇号同样危险，普通撇号不算");
  assert.deepEqual(riskyApostrophes("'#"), [], "# 只在复数分支里有特殊含义，这里不报");
});
