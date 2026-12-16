import test from "node:test";
import assert from "node:assert/strict";
import {
  LEGEND_END,
  LEGEND_START,
  OPEN,
  CLOSE,
  analyze,
  buildLegend,
  normalizeOptions,
  presetForFile,
  protect,
  restoreTokens,
  splitSkeleton,
  stripLegend,
} from "../skills/precision-translator/scripts/lib/detect.mjs";

const F = "```";
const items = (text, options) => analyze(text, options).map((x) => `${x.kind}/${x.family ?? "-"} ${x.text}`);
const ph = (text, options) => analyze(text, options).filter((x) => x.kind === "ph").map((x) => x.text);

test("预设按扩展名选择；选项可校验、可重复规范化", () => {
  assert.equal(presetForFile("a/b/README.MD"), "doc");
  assert.equal(presetForFile("index.html"), "html");
  assert.equal(presetForFile("film.srt"), "subtitles");
  assert.equal(presetForFile("data.tsv"), "csv");
  assert.equal(presetForFile("notes.weird"), "plain");
  assert.throws(() => normalizeOptions({ preset: "nope" }), /未知的预设/u);
  assert.throws(() => normalizeOptions({ extra: "rails,bogus" }), /未知的扩展占位符/u);
  const once = normalizeOptions({ skip: "printf,tag", extra: "rails" });
  assert.deepEqual([...normalizeOptions(once).skip], ["printf", "tag"], "已规范化的选项再规范化一次结果不变");
  assert.deepEqual([...normalizeOptions({ skip: ["tag"], extra: new Set(["vars"]) }).extra], ["vars"]);
});

test("Markdown：围栏代码块（列表里、引用里、波浪线、未闭合）", () => {
  const text = ["Intro", "", "1. Step", "", "   " + F + "bash", "   echo {{x}} %d", "   " + F, "", "> quote", "> " + F + "python", "> print(1)", "> " + F, "", "~~~text", "tilde `code` [x](https://e.com)", "~~~", "", F + "js", "unclosed to the end"].join("\n");
  assert.deepEqual(
    analyze(text, { preset: "doc" }).filter((x) => x.kind === "code").map((x) => [x.line, x.endLine, x.info]),
    [[5, 7, "bash"], [10, 12, "python"], [14, 16, "text"], [18, 19, "js"]],
  );
  assert.deepEqual(ph(text, { preset: "doc" }), [], "代码块里面的占位符不单独处理");
  // 行首的反引号串后面还有反引号，不是围栏
  assert.deepEqual(analyze(F + " not a fence `x`", { preset: "doc" }).map((x) => x.kind), ["inline"]);
});

test("行内代码：等长配对、不跨空行、多个反引号", () => {
  const text = "Use `npm i` and ``a ` b`` now.\n\nOr press ` alone.";
  assert.deepEqual(analyze(text, { preset: "doc" }).map((x) => x.text), ["`npm i`", "``a ` b``"]);
  assert.deepEqual(analyze("`a`\r\n\r\n`b`", { preset: "doc" }).map((x) => x.text), ["`a`", "`b`"], "CRLF 空行同样隔断");
  assert.deepEqual(ph("`{{x}}` then {{y}}", { preset: "doc" }), ["{{y}}"], "行内代码里的占位符不单独处理");
});

test("占位符：各种写法", () => {
  assert.deepEqual(ph("Hello {{name}} and {{{raw}}} {% if x % 2 == 0 %} {%- endif -%}", { preset: "plain" }), ["{{name}}", "{{{raw}}}", "{% if x % 2 == 0 %}", "{%- endif -%}"]);
  assert.deepEqual(ph("${a.b[0]} ${x ?? 'y'} $5 $HOME", { preset: "plain" }), ["${a.b[0]}", "${x ?? 'y'}"]);
  assert.deepEqual(ph("{name} { count } {0} {x!r} {0:N2} {x:>10} {}", { preset: "plain" }), ["{name}", "{ count }", "{0}", "{x!r}", "{0:N2}", "{x:>10}", "{}"]);
  assert.deepEqual(ph("{n, number} {amount, number, 0.00} {d, date, yMMMd}", { preset: "plain" }), ["{n, number}", "{amount, number, 0.00}", "{d, date, yMMMd}"]);
  assert.deepEqual(ph("Set %(count)s and %{total}", { preset: "plain" }), ["%(count)s", "%{total}"], "%{ } 先于通用花括号匹配");
  assert.deepEqual(analyze("A %1$s then %s and %d", { preset: "plain" }).filter((x) => x.family === "printf").map((x) => x.ordered), [false, true, true]);
  assert.deepEqual(ph("Hello %@, %@ and %2$@ (iOS and macOS)", { preset: "plain" }), ["%@", "%@", "%2$@"], "iOS、macOS 的对象占位符");
  assert.deepEqual(ph("50%@off", { preset: "plain" }), [], "后面紧跟英文字母的不算");
});

test("printf：行文里的百分数不会被当成占位符", () => {
  assert.deepEqual(ph("50% salt, 100% increase, 30% discount, 5% extra, 99% sure, 40% off, 20% more, 75% less", { preset: "plain" }), []);
  assert.deepEqual(ph("%USERPROFILE% %temp% %appdata%", { preset: "plain" }), []);
  assert.deepEqual(ph("Discount: %d%% at %.2f, padding %05d and width %10s", { preset: "plain" }), ["%d", "%.2f", "%05d", "%10s"], "%% 是字面百分号");
  assert.deepEqual(ph("增长50%的", { preset: "plain" }), [], "后面不是英文字母");
  assert.deepEqual(ph("你有%s条消息", { preset: "plain" }), ["%s"], "后面是中文就算");
});

test("ICU 分支参数留在骨架里，只保护其中嵌套的变量", () => {
  const text = "{count, plural, one {# item for {name}} other {# items for {name}}} and {gender, select, male {He} female {She} other {They}} and {n, plural, other {{g, select, other {{k}}}}}";
  assert.deepEqual(ph(text, { preset: "plain" }), ["{name}", "{name}", "{k}"]);
  assert.deepEqual(analyze("{ a + b } {1, 2, 3} {x++}", { preset: "plain" }), []);
  assert.deepEqual(ph("La date du {when, date, yMMMd}", { preset: "plain" }), ["{when, date, yMMMd}"]);
});

test("链接、脚注、引用标签、文件头", () => {
  const text = ["---", "title: Hello", "draft: false", "---", "", "See [docs](https://e.com/a_(b)?x=1 \"My title\") and <https://e.com/x>.", "Visit https://e.com/page, then https://e.com/a(b)) and [the guide][guide].", "Email a@b.com, cite[^1].", "", "[guide]: https://e.com/guide \"Guide\"", "", "[^1]: Note text.", "Details at https://e.com/jaを参照。"].join("\n");
  const found = analyze(text, { preset: "doc" });
  assert.equal(found[0].kind, "frontmatter");
  assert.equal(found[0].endLine, 4);
  assert.deepEqual(
    found.filter((x) => x.kind === "url").map((x) => x.text),
    ["https://e.com/a_(b)?x=1", "<https://e.com/x>", "https://e.com/page", "https://e.com/a(b)", "[guide]: https://e.com/guide", "https://e.com/ja"],
  );
  assert.deepEqual(
    found.filter((x) => x.kind === "footnote").map((x) => x.text),
    ["[guide]", "[^1]", "[^1]"],
  );
  assert.deepEqual(analyze("---\n\nIntro.\n\n---\n\nMore.", { preset: "doc" }), [], "开头的分隔线不是文件头");
  // 受保护的多行内容被抹掉时换行要留着，否则紧跟其后的那一行不再被当成行首
  const tight = ["---", "title: Hi", "---", "[ref]: https://e.com/a", "", F, "code", F, "[ref2]: https://e.com/b"].join("\n");
  assert.deepEqual(analyze(tight, { preset: "doc" }).filter((x) => x.kind === "url").map((x) => x.text), ["[ref]: https://e.com/a", "[ref2]: https://e.com/b"]);
  assert.deepEqual(analyze("xhttps://e.com 1https://e.com a@https://e.com", { preset: "doc" }), [], "前面紧贴字母、数字、@ 的不算独立链接");
  assert.deepEqual(analyze("(https://e.com)", { preset: "doc" }).map((x) => x.text), ["https://e.com"], "括号里的算");
});

test("HTML：标签、属性值、脚本样式、注释", () => {
  const text = ['<!DOCTYPE html>', '<html lang="en">', '<meta name="description" content="Great apps">', '<style>.a { color: red; }</style>', '<script>if (a < b) { run("%d"); }</script>', '<img src="a.png" alt="Select all" width="10">', '<p>Hello <b>world</b> <code>x.y</code></p>', '<input type="text" value="data" placeholder="Type here">', '<input type="submit" value="Save">', '<my-widget label="Custom">x</my-widget>', '<!-- 中文注释 -->', "</html>"].join("\n");
  const found = analyze(text, { preset: "html" });
  assert.deepEqual(
    found.map((x) => `${x.kind}:${x.attr ?? x.text}`),
    [
      "verbatim:<!DOCTYPE html>",
      "tag:<html lang=\"en\">",
      "tag:<meta name=\"description\" content=",
      "attr:content",
      "tag:>",
      "code:<style>.a { color: red; }</style>",
      "code:<script>if (a < b) { run(\"%d\"); }</script>",
      "tag:<img src=\"a.png\" alt=",
      "attr:alt",
      "tag: width=\"10\">",
      "tag:<p>",
      "tag:<b>",
      "tag:</b>",
      "inline:<code>x.y</code>",
      "tag:</p>",
      "tag:<input type=\"text\" value=\"data\" placeholder=",
      "attr:placeholder",
      "tag:>",
      "tag:<input type=\"submit\" value=",
      "attr:value",
      "tag:>",
      "tag:<my-widget label=",
      "attr:label",
      "tag:>",
      "tag:</my-widget>",
      "comment:<!-- 中文注释 -->",
      "tag:</html>",
    ],
  );
  assert.equal(found.find((x) => x.kind === "attr" && x.attr === "alt").text, '"Select all"');
  assert.deepEqual(analyze("x <y and z> w <b>bold</b>", { preset: "plain" }).map((x) => x.text), ["<b>", "</b>"], "纯文本只认常见 HTML 标签");
  assert.deepEqual(analyze("<b>bold</b> <br/> <div>block</div>", { preset: "subtitles" }).map((x) => x.text), ["<b>", "</b>", "<br/>"], "字幕只认行内标签");
});

test("字幕：序号、时间轴、特效标记", () => {
  const text = ["1", "00:00:01,000 --> 00:00:04,000", "Hello <i>world</i>, {\\an8}hi", "", "12", "00:00:04,200 --> 00:00:06,500", "Bye", "", "WEBVTT", "", "00:01.000 --> 00:03.000", "VTT cue"].join("\n");
  assert.deepEqual(
    analyze(text, { preset: "subtitles" }).map((x) => `${x.kind} ${x.text}`),
    ["index 1", "timecode 00:00:01,000 --> 00:00:04,000", "tag <i>", "tag </i>", "ph {\\an8}", "index 12", "timecode 00:00:04,200 --> 00:00:06,500", "timecode 00:01.000 --> 00:03.000"],
  );
});

test("扩展占位符需要显式开启", () => {
  const text = "Hello :name at 12:30, dear @user@, balance %balance%, home $HOME and $(pwd).";
  assert.deepEqual(ph(text, { preset: "plain" }), []);
  assert.deepEqual(ph(text, { preset: "plain", extra: "rails,django,symfony,vars" }), [":name", "@user@", "%balance%", "$HOME", "$(pwd)"]);
});

test("protect 生成骨架，restoreTokens 原样还原", () => {
  const text = "---\ntitle: Hi\n---\n\n# Title\n\nHello {{name}}, %d msgs, `npm i`.\n\n" + F + "js\nconst a = 1;\n" + F + "\n\n[a](https://e.com/x)\n";
  const { skeleton, items } = protect(text, { preset: "doc" });
  assert.equal(skeleton, "⟦1⟧\n\n# Title\n\nHello ⟦2⟧, ⟦3⟧ msgs, ⟦4⟧.\n\n⟦5⟧\n\n[a](⟦6⟧)\n");
  assert.deepEqual(items.map((x) => x.id), [1, 2, 3, 4, 5, 6]);
  assert.equal(items[2].line, 7);
  assert.equal(items[4].line, 9);
  assert.equal(items[4].endLine, 11);
  const back = restoreTokens(skeleton, items);
  assert.deepEqual(back, { text, errors: [], warnings: [] });
  assert.deepEqual(restoreTokens("⟦2⟧ — ⟦3⟧ ⟦4⟧ ⟦6⟧ ⟦5⟧ ⟦1⟧", items).errors, [], "标记可以随语序移动");
  assert.equal(restoreTokens("X ⟦1⟧ ⟦2⟧", [{ id: 1, kind: "ph", text: "{a}" }, { id: 2, kind: "ph", text: "{b}" }]).text, "X {a} {b}");
});

test("restoreTokens 报出丢失、重复、未知、写坏、残留的标记", () => {
  const list = [
    { id: 1, kind: "ph", text: "%s", line: 3, family: "printf", ordered: true },
    { id: 2, kind: "inline", text: "`x`", line: 3, family: "inline" },
    { id: 3, kind: "ph", text: "%d", line: 3, family: "printf", ordered: true },
  ];
  const lost = restoreTokens("a ⟦2⟧ c ⟦3⟧", list);
  assert.equal(lost.text, "a `x` c %d");
  assert.match(lost.errors.join("\n"), /标记 ⟦1⟧ 丢失/u);
  const twice = restoreTokens("a ⟦1⟧ ⟦2⟧ ⟦3⟧ ⟦1⟧", list);
  assert.match(twice.errors.join("\n"), /⟦1⟧ 出现了 2 次/u);
  assert.match(restoreTokens("a ⟦1⟧ ⟦2⟧ ⟦3⟧ ⟦9⟧", list).errors.join("\n"), /清单里没有的标记 ⟦9⟧/u);
  const stray = restoreTokens("a ⟦1⟧ ⟦2⟧ ⟦3⟧ ⟦ oops", list);
  assert.match(stray.errors.join("\n"), /无法识别的标记符号「⟦」/u);
  assert.match(restoreTokens("a ⟦1⟧ ⟦2⟧ ⟦3⟧ ⟦/1⟧", list).errors.join("\n"), /⟦\/1⟧ 前面没有对应的 ⟦1⟧/u);
  const fixed = restoreTokens("a ⟦ 1 ⟧ ⟦2】 ⟦3⟧", list);
  assert.equal(fixed.text, "a %s `x` %d");
  assert.equal(fixed.errors.length, 0);
  assert.equal(fixed.warnings.length, 1, "括号写坏但编号对得上：修回来并提醒");
  assert.deepEqual(restoreTokens("a ⟦1⟧ ⟦3⟧ ⟦2⟧", list).errors, [], "带序号的占位符调序不算错");
  assert.match(restoreTokens("⟦3⟧ ⟦2⟧ ⟦1⟧", list).errors.join("\n"), /前后顺序被调换/u, "不带序号的 printf 占位符调序会报错");
});

test("HTML 属性值用一对标记包住可译文字", () => {
  const html = '<img src="a.png" alt="Select all" width="10">';
  const { skeleton, items } = protect(html, { preset: "html" });
  assert.equal(skeleton, '⟦1⟧⟦2⟧Select all⟦/2⟧⟦3⟧');
  assert.equal(restoreTokens(skeleton, items).text, html);
  const ja = restoreTokens("⟦1⟧⟦2⟧ すべて選択  ⟦/2⟧⟦3⟧", items);
  assert.equal(ja.text, '<img src="a.png" alt="すべて選択" width="10">', "首尾空白被去掉");
  assert.equal(restoreTokens("⟦1⟧⟦2⟧Tom & Jerry⟦/2⟧⟦3⟧", items).text, '<img src="a.png" alt="Tom &amp; Jerry" width="10">', "裸的 & 转成实体");
  assert.equal(restoreTokens("⟦1⟧⟦2⟧Tom &amp; Jerry &lt;b&gt;⟦/2⟧⟦3⟧", items).text, '<img src="a.png" alt="Tom &amp; Jerry &lt;b&gt;" width="10">');
  assert.match(restoreTokens("⟦1⟧⟦2⟧say \"hi\"⟦/2⟧⟦3⟧", items).errors.join("\n"), /不能有引号/u);
  assert.match(restoreTokens("⟦1⟧⟦2⟧<b>⟦/2⟧⟦3⟧", items).errors.join("\n"), /不能有尖括号/u);
  assert.match(restoreTokens("⟦1⟧⟦2⟧no close⟦3⟧", items).errors.join("\n"), /没有用 ⟦\/2⟧ 闭合/u);
});

test("骨架说明块：生成、剥离、残缺时报错", () => {
  const legend = buildLegend(["源文件：x.md"], [{ id: 1, kind: "ph", text: "{a}" }, { id: 2, kind: "code", text: "```js\nx\n```", line: 4, endLine: 6, info: "js" }]);
  assert.ok(legend.startsWith(LEGEND_START));
  assert.ok(legend.includes("⟦2⟧ 代码块 原文第 4-6 行，语言 js"));
  assert.ok(legend.trimEnd().endsWith(LEGEND_END));
  assert.deepEqual(stripLegend(`${legend}Body ⟦1⟧`), { text: "Body ⟦1⟧", problems: [] });
  assert.deepEqual(stripLegend("No legend here"), { text: "No legend here", problems: [] });
  const broken = stripLegend(legend.replace(LEGEND_END, ""));
  assert.equal(broken.problems.length, 1);
  assert.match(broken.problems[0], /不完整/u);
  const moved = stripLegend(`Intro\n${legend}Body`);
  assert.equal(moved.problems.length, 1);
  assert.match(moved.problems[0], /最开头/u);
});

test("splitSkeleton 只在空行处切，拼回去与原来一致", () => {
  const skeleton = ["# A", "", "Para one.", "", "Para two.", "", "## B", "", "Para three with lots of text.", "", "Para four."].join("\n");
  const parts = splitSkeleton(skeleton, 3);
  assert.equal(parts.length, 3);
  assert.equal(parts.join(""), skeleton);
  for (const part of parts.slice(1)) assert.ok(part.trim().length > 0);
  for (const part of parts.slice(0, -1)) assert.ok(part.endsWith("\n\n"), "切口落在空行之后");
  assert.deepEqual(splitSkeleton(skeleton, 1), [skeleton]);
  assert.equal(splitSkeleton("one paragraph only", 5).length, 1, "段落不够时不硬切");
});

test("没有需要保护的内容", () => {
  assert.equal(protect("Just words here.\n", { preset: "doc" }).skeleton, "Just words here.\n");
  assert.equal(restoreTokens("任意文字", []).errors.length, 0);
});
