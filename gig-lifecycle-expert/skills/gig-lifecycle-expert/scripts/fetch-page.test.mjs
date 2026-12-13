import { test } from "node:test";
import assert from "node:assert/strict";
import { stripHtml, excerpts } from "./fetch-page.mjs";

test("stripHtml 去标签、还原实体、按块换行", () => {
  const html =
    '<html><head><style>p{color:red}</style><script>x()</script></head><body><p>第一段&nbsp;&amp;&lt;b&gt;</p><div>第二段<br>换行</div><!-- 注释 --><p>&#20013;&#x6587;</p></body></html>';
  assert.deepEqual(
    stripHtml(html)
      .trim()
      .split("\n")
      .map((l) => l.trim()),
    ["第一段 &<b>", "第二段", "换行", "中文"],
  );
  // &amp;lt; 是「&lt;」这几个字本身，不能再被还原成 <。
  assert.equal(stripHtml("<p>&amp;lt;b&amp;gt;</p>").trim(), "&lt;b&gt;");
});

test("excerpts 列出每处命中，相邻命中合并", () => {
  const text = "第一条 甲\n第二条 乙\n第三条 丙\n第二条 丁";
  const out = excerpts(text, ["第二条"], { after: 3, max: 5 });
  assert.equal((out.match(/「第二条」第 \d+ 处/g) || []).length, 2);
  assert.ok(out.includes("第二条 丁"));
  assert.ok(excerpts(text, ["不存在"]).includes("没有命中"));
});
