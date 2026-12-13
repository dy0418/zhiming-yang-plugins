// 开发用：把若干样例跑一遍 protect，把骨架和识别结果写进一个文本文件供人工检查。
import { writeFileSync } from "node:fs";
import { protect, describeItem } from "../skills/precision-translator/scripts/lib/detect.mjs";

const out = process.argv[2];
if (!out) {
  console.error("usage: node probe.mjs <out.txt>");
  process.exit(2);
}

const samples = {
  doc: [
    "doc",
    `---
title: Hello World
draft: false
tags: [a, b]
---

# Welcome

Hello {{name}}, you have %d new messages and %.2f credits. Run \`npm install\` first.

\`\`\`js
const x = \`template \${a}\`; // 50% done
console.log("Hello {name}", \`%s\`);
\`\`\`

See [docs](https://example.com/a_(b)?x=1 "My title") and <https://example.com/x> for more.
Visit https://example.com/page, then read [the guide][guide] and cite[^1].

[guide]: https://example.com/guide "Guide title"

[^1]: A footnote.

> quote with \`code\`

- item with {{x}} in a list

| Name | Value |
|---|---|
| a {0} | b %1$s |

A discount of 50% sounds good: 100% guaranteed, 30% discount, and 5% extra.
Set %(count)s items, %{total} in total, and pay $5 or $HOME.
`,
  ],
  hr: ["doc", `---

Intro paragraph.

---

Second section.
`],
  html: [
    "html",
    `<!DOCTYPE html>
<html lang="en">
<head>
  <meta name="description" content="Great apps for you">
  <title>My App &amp; Co</title>
  <style>body { color: red; } /* 中文注释不译 */</style>
  <script>const t = "Not translatable"; if (a < b) { run(); }</script>
</head>
<body>
  <!-- a comment with 中文 -->
  <img src="a.png" alt="Select all items" width="10">
  <p>Hello <b>world</b>, you have <code>items.length</code> items.</p>
  <input type="submit" value="Save changes">
  <input type="text" placeholder="Type here" value="data">
  <pre>
  keep   this
  </pre>
</body>
</html>
`,
  ],
  subtitles: [
    "subtitles",
    `1
00:00:01,000 --> 00:00:04,000
Hello <i>world</i>, {\an8}you have 3 messages

2
00:00:04,200 --> 00:00:06,500
Goodbye
`,
  ],
  plain: [
    "plain",
    `Dear customer, your order {{order_id}} ships in 2-3 days.
Total: 100% guaranteed. Contact a@b.com or see www.example.com/info.
The variable x<y and z>w is fine. <b>bold</b> and <notatag> stay.
Japanese: 詳細はhttps://example.com/jaを参照。
`,
  ],
  braces: [
    "plain",
    `ICU: {count, plural, one {# item for {name}} other {# items for {name}}} and {gender, select, male {He} female {She} other {They}}.
Number: {n, number} {amount, number, 0.00} {d, date, yMMMd}.
Python: {0} {name!r} {x:>10} {} {a.b}
Not placeholders: { a + b } {1, 2, 3} {"a": 1} {x++}
`,
  ],
};

const lines = [];
for (const [name, [preset, text]] of Object.entries(samples)) {
  const { skeleton, items } = protect(text, { preset });
  lines.push(`===== ${name} (${preset}) : ${items.length} items =====`);
  for (const item of items) {
    lines.push(`${describeItem(item, 200)}   | kind=${item.kind} family=${item.family ?? "-"} ordered=${item.ordered ?? "-"}`);
  }
  lines.push("--- skeleton ---");
  lines.push(skeleton);
  lines.push("");
}
writeFileSync(out, lines.join("\n"), "utf8");
console.log("written", out);
