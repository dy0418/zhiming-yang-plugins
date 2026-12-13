import assert from "node:assert/strict";
import test from "node:test";
import { parseMarkdown, renderInline, walkBlocks } from "../skills/wechat-article-studio/scripts/lib/markdown.mjs";

test("解析标题、段落、分隔线", () => {
  const doc = parseMarkdown("# 标题\n\n第一段。\n\n第二段第一行\n第二行\n\n---\n\n## 小标题");
  assert.deepEqual(
    doc.blocks.map((block) => block.type),
    ["heading", "para", "para", "hr", "heading"],
  );
  assert.equal(doc.blocks[0].level, 1);
  assert.equal(doc.blocks[0].text, "标题");
  assert.equal(doc.blocks[2].text, "第二段第一行第二行");
});

test("英文之间的软换行补空格", () => {
  assert.equal(parseMarkdown("hello\nworld").blocks[0].text, "hello world");
});

test("无序列表和有序列表，支持中文顿号编号", () => {
  const doc = parseMarkdown("- 一\n- 二\n\n1. 甲\n2、乙\n");
  assert.equal(doc.blocks[0].type, "list");
  assert.equal(doc.blocks[0].ordered, false);
  assert.equal(doc.blocks[0].items.length, 2);
  assert.equal(doc.blocks[1].ordered, true);
  assert.equal(doc.blocks[1].start, 1);
  assert.equal(doc.blocks[1].items.length, 2);
});

test("列表项的续行和嵌套列表", () => {
  const doc = parseMarkdown("- 第一项\n  的续行\n  - 嵌套项\n- 第二项");
  const list = doc.blocks[0];
  assert.equal(list.items.length, 2);
  assert.equal(list.items[0].blocks[0].text, "第一项的续行");
  assert.equal(list.items[0].blocks[1].type, "list");
  assert.equal(list.items[1].blocks[0].text, "第二项");
});

test("松散列表：项之间有空行仍是同一个列表", () => {
  const doc = parseMarkdown("- 一\n\n- 二\n\n- 三");
  assert.equal(doc.blocks.length, 1);
  assert.equal(doc.blocks[0].items.length, 3);
});

test("引用块内部再解析成段落", () => {
  const doc = parseMarkdown("> 第一行\n> 第二行\n\n正文");
  assert.equal(doc.blocks[0].type, "quote");
  assert.equal(doc.blocks[0].blocks[0].text, "第一行第二行");
  assert.equal(doc.blocks[1].type, "para");
});

test("代码块里的 # 和 - 不会被当成标题或列表", () => {
  const doc = parseMarkdown("```\n# 不是标题\n- 不是列表\n```\n\n后文");
  assert.equal(doc.blocks[0].type, "code");
  assert.equal(doc.blocks[0].code, "# 不是标题\n- 不是列表");
  assert.equal(doc.blocks[1].type, "para");
});

test("单独成行的图片和表格", () => {
  const doc = parseMarkdown("![夜景](city.png)\n\n| 标题 | 阅读 |\n|---|---|\n| 甲 | 10w+ |\n\n后文");
  assert.deepEqual(
    doc.blocks.map((block) => block.type),
    ["image", "table", "para"],
  );
  assert.equal(doc.blocks[0].src, "city.png");
  assert.deepEqual(doc.blocks[1].header, ["标题", "阅读"]);
  assert.deepEqual(doc.blocks[1].rows, [["甲", "10w+"]]);
  assert.ok(doc.warnings.some((warning) => warning.includes("表格")));
});

test("“· · ·”这样的分隔行不当成列表", () => {
  const doc = parseMarkdown("上文\n\n· · ·\n\n下文");
  assert.deepEqual(
    doc.blocks.map((block) => block.type),
    ["para", "hr", "para"],
  );
});

test("Front Matter 和 CRLF 换行", () => {
  const doc = parseMarkdown("---\ntitle: 我的文章\ntags: [a, b]\n---\r\n\r\n正文");
  assert.equal(doc.meta.title, "我的文章");
  assert.equal(doc.blocks[0].text, "正文");
});

test("HTML 标签按纯文本处理并提示", () => {
  const doc = parseMarkdown("<div>正文</div>");
  assert.equal(doc.blocks[0].text, "<div>正文</div>");
  assert.ok(doc.warnings.some((warning) => warning.includes("HTML")));
});

test("walkBlocks 深度优先遍历嵌套块", () => {
  const doc = parseMarkdown("> 引用\n\n- 项\n  - 子项");
  const texts = [];
  walkBlocks(doc.blocks, (block) => {
    if (block.type === "para") texts.push(block.text);
  });
  assert.deepEqual(texts, ["引用", "项", "子项"]);
});

test("行内渲染：加粗、斜体、代码、链接、转义", () => {
  assert.equal(renderInline("**加粗**"), "<strong>加粗</strong>");
  assert.equal(renderInline("*斜体*"), "<em>斜体</em>");
  assert.equal(renderInline("`a<b`"), "<code>a&lt;b</code>");
  assert.equal(renderInline("见[官网](https://a.b)"), "见官网");
  assert.equal(renderInline("a & b < c > d"), "a &amp; b &lt; c &gt; d");
  assert.equal(renderInline("3*4*5"), "3*4*5");
  assert.equal(renderInline("snake_case_name"), "snake_case_name");
  assert.equal(renderInline("\\*不是斜体\\*"), "*不是斜体*");
});

test("行内渲染的回调能改写链接和图片", () => {
  const urls = [];
  const html = renderInline("[文字](u) ![图](a.png)", {
    link: (inner, url) => {
      urls.push(url);
      return `[${inner}]`;
    },
    image: (src) => `<img src="${src}">`,
  });
  assert.equal(html, '[文字] <img src="a.png">');
  assert.deepEqual(urls, ["u"]);
});
