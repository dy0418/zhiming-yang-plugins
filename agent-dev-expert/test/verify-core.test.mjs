// verify-core 纯函数：比对逻辑不联网，直接喂保存下来的片段。
import { test } from "node:test";
import assert from "node:assert/strict";
import { checkPage, checkRelease, decodeBody, htmlToText } from "../skills/agent-dev-expert/scripts/lib/verify-core.mjs";

test("htmlToText：去标签、还原实体、压空白", () => {
  const text = htmlToText("<div><script>evil()</script><p>A&nbsp;&amp;　B</p><style>.x{}</style></div>");
  assert.equal(text, "A & B");
});
test("checkPage：期望全在 → ok；缺一个 → missing 并指名", () => {
  const page = htmlToText("<html><body>Model Context Protocol spec 2026-07-28 stable</body></html>");
  assert.equal(checkPage(page, ["Model Context Protocol", "2026-07-28"]).state, "ok");
  const miss = checkPage(page, ["2026-07-28", "2027-99-99"]);
  assert.equal(miss.state, "missing");
  assert.match(miss.detail[0], /2027-99-99/);
});
test("checkPage：大小写不敏感", () => {
  assert.equal(checkPage(htmlToText("<body>PROJECT ARCHIVED</body>"), ["project archived"]).state, "ok");
});
test("checkPage：脚本渲染的空正文报 missing", () => {
  const r = checkPage("<html><body>   </body></html>", ["anything"]);
  assert.equal(r.state, "missing");
  assert.match(r.detail[0], /空的/);
});
test("checkRelease：钉住规范标签，变了报 changed", () => {
  const now = { tag_name: "2026-07-28", published_at: "2026-07-28T10:00:00Z" };
  assert.equal(checkRelease(now, "2026-07-28").state, "ok");
  const changed = checkRelease({ tag_name: "2027-01-15", published_at: "2027-01-15T00:00:00Z" }, "2026-07-28");
  assert.equal(changed.state, "changed");
  assert.match(changed.detail[0], /登记时是 2026-07-28/);
});
test("checkRelease：不钉标签时只报告当前值", () => {
  const r = checkRelease({ tag_name: "v9.9.9", published_at: "2026-12-13T00:00:00Z" });
  assert.equal(r.state, "ok");
  assert.match(r.detail[0], /v9\.9\.9/);
});
test("decodeBody：按 charset 解码，坏 charset 回退 utf8", () => {
  const gbk = Buffer.from([0xc4, 0xe3, 0xba, 0xc3]); // GBK 的「你好」
  assert.equal(decodeBody(gbk, "text/html; charset=gb18030"), "你好");
  assert.equal(decodeBody(Buffer.from("hello"), "text/html; charset=bogus-9"), "hello");
  assert.equal(decodeBody(Buffer.from("ok"), undefined), "ok");
});
