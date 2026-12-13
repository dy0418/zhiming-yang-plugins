import assert from "node:assert/strict";
import test from "node:test";
import {
  cleanTitle,
  compactTitle,
  displayLength,
  median,
  percent,
  quantile,
  splitSentences,
  stripListMarker,
  stripMarkup,
} from "../skills/wechat-article-studio/scripts/lib/text.mjs";

test("displayLength：汉字计 1，ASCII 计 0.5，空白不计", () => {
  assert.equal(displayLength("真正拉开差距的，是下班后的2小时"), 16);
  assert.equal(displayLength("AI写作"), 3);
  assert.equal(displayLength("a b"), 1);
  assert.equal(displayLength(""), 0);
  assert.equal(displayLength(null), 0);
});

test("splitSentences 按句末标点分句，省略号算一个结尾", () => {
  assert.deepEqual(splitSentences("你来了。我走了！他呢？"), ["你来了。", "我走了！", "他呢？"]);
  assert.deepEqual(splitSentences("等等……再说"), ["等等……", "再说"]);
  assert.deepEqual(splitSentences(""), []);
});

test("stripMarkup 去掉加粗、斜体、链接地址，留下文字", () => {
  assert.equal(stripMarkup("**重点**和*强调*"), "重点和强调");
  assert.equal(stripMarkup("见[官网](https://a.b/c)"), "见官网");
  assert.equal(stripMarkup("图![说明](a.png)"), "图说明");
  assert.equal(stripMarkup("`代码`"), "代码");
});

test("stripListMarker 去掉编号和项目符号", () => {
  assert.equal(stripListMarker("1. 标题"), "标题");
  assert.equal(stripListMarker("2、标题"), "标题");
  assert.equal(stripListMarker("- 标题"), "标题");
  assert.equal(stripListMarker("• 标题"), "标题");
  assert.equal(stripListMarker("3）标题"), "标题");
  assert.equal(stripListMarker("2026年总结"), "2026年总结");
});

test("cleanTitle 去掉成对的外层引号", () => {
  assert.equal(cleanTitle("「标题」"), "标题");
  assert.equal(cleanTitle("“标题”"), "标题");
  assert.equal(cleanTitle("《书名》"), "书名");
  assert.equal(cleanTitle("“只有开头"), "“只有开头");
  assert.equal(cleanTitle("3. 《标题》"), "标题");
});

test("compactTitle 作为去重指纹", () => {
  assert.equal(compactTitle("标题，AB"), compactTitle("标题ab"));
  assert.notEqual(compactTitle("标题一"), compactTitle("标题二"));
});

test("分位数和百分比", () => {
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([4, 1, 3, 2]), 2.5);
  assert.equal(quantile([], 0.5), 0);
  assert.equal(percent(1, 4), 25);
  assert.equal(percent(1, 0), 0);
});
