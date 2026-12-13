import { test } from "node:test";
import assert from "node:assert/strict";
import { bodyToText, buildModel, checkCitations, checkProfile, decodeEntities, gradeOf, htmlToText, matchQuote, parseProfile, prepText, refsIn, splitCells } from "../skills/thinker-os/scripts/lib/profile-core.mjs";
import { makeProfile } from "./helpers.mjs";

test("完整画像：没有错误，等级 A", () => {
  const r = checkProfile(makeProfile());
  assert.deepEqual(r.errors, []);
  assert.equal(r.grade, "A");
  assert.equal(r.stats.backed.share, 1);
  assert.equal(r.stats.quotes.usable, 12);
});

test("速写画像最好只能到 B", () => {
  assert.equal(checkProfile(makeProfile({ depth: "quick" })).grade, "B");
});

test("有一句原话没核对，就到不了 A", () => {
  const r = checkProfile(makeProfile({ quoteStatus: "未核对" }));
  assert.equal(r.stats.quotes.doubtful, 12);
  assert.notEqual(r.grade, "A");
});

test("等级：其余都核对过，只有一句没核对或存疑，也只能是 C", () => {
  for (const status of ["未核对", "存疑"]) {
    const text = makeProfile().replace(/\| Q7 \| ([^|]+) \| ([^|]+) \| (E\d+) \| 已核对原文 \|/, `| Q7 | $1 | $2 | $3 | ${status} |`);
    const r = checkProfile(text);
    assert.equal(r.stats.quotes.doubtful, 1, status);
    assert.ok(r.stats.quotes.usable / r.stats.quotes.total >= 0.85, "可引用的比例仍然过线，所以拦住它的只能是这一句");
    assert.equal(r.grade, "C", status);
  }
});

test("证据全是言论时提醒，且到不了 A", () => {
  const r = checkProfile(makeProfile({ tiers: ["一手"] }));
  assert.ok(r.warnings.some((w) => w.includes("没有一条行为记录")));
  assert.notEqual(r.grade, "A");
});

test("证据不够标准深度的数量时到不了 A", () => {
  assert.equal(checkProfile(makeProfile({ evidence: 7, quotes: 16 })).grade, "B");
  assert.equal(checkProfile(makeProfile({ evidence: 3, quotes: 4 })).grade, "C");
});

test("引用了不存在的编号会报错", () => {
  const text = makeProfile().replace("| Q1 | Quote number 1 in the source. | 第 1 句 | E1 |", "| Q1 | Quote number 1 in the source. | 第 1 句 | E99 |");
  const r = checkProfile(text);
  assert.ok(r.errors.some((e) => e.includes("E99") && e.includes("Q1")));
});

test("编号重复、类型不对、核对状态不对都会报错", () => {
  const dup = checkProfile(makeProfile().replace("| V2 |", "| V1 |"));
  assert.ok(dup.errors.some((e) => e.includes("V1") && e.includes("2 次")));
  const badType = checkProfile(makeProfile().replace("| E3 | 公开信 |", "| E3 | 微博 |"));
  assert.ok(badType.errors.some((e) => e.includes("E3") && e.includes("类型")));
  const badState = checkProfile(makeProfile().replace("| E1 | 记录 |", "| E2 | 记录 |"));
  assert.ok(badState.errors.some((e) => e.includes("E2") && e.includes("2 次")));
  const badCheck = checkProfile(makeProfile().replace("| 已核对原文 |", "| 对过了 |"));
  assert.ok(badCheck.errors.some((e) => e.includes("Q1") && e.includes("核对状态")));
});

test("缺小节、元数据不全、链接不对都会报错", () => {
  const noSection = checkProfile(makeProfile().replace(/## 9\. 边界、盲区与批评[\s\S]*?(?=## 10\.)/, ""));
  assert.ok(noSection.errors.some((e) => e.includes("9. 边界、盲区与批评")));
  const noMeta = checkProfile(makeProfile().replace("depth: standard\n", ""));
  assert.ok(noMeta.errors.some((e) => e.includes("depth")));
  const badUrl = checkProfile(makeProfile().replace("https://example.com/source/2", "example.com"));
  assert.ok(badUrl.errors.some((e) => e.includes("E2") && e.includes("链接")));
});

test("解析：元数据列表、转义的竖线、按小节取行", () => {
  const doc = parseProfile(makeProfile().replace("| 信念1 |", "| a \\| b |"));
  assert.deepEqual(doc.meta.aliases, ["Test Figure", "测试"]);
  assert.equal(doc.title, "测试人物 · 思维操作系统");
  const table = doc.sections["1. 内核：世界怎么运转"].tables[0];
  assert.equal(table.rows.length, 3);
  assert.equal(table.rows[0].cells[1], "a | b");
  assert.deepEqual(splitCells("| a | b |"), ["a", "b"]);
  assert.deepEqual(refsIn("E3、Q4 Q12 不是 E13x"), ["E3", "Q4", "Q12"]);
});

test("报告引用：编号要存在、引语要核对过、引号里的话要与画像对得上", () => {
  const base = makeProfile()
    .replace("name: 测试人物", "name: 测试甲")
    .replace("| 第 3 句 |", "| 这是第三句原话的白话译文，足够长 |")
    .replace("| 第 4 句 | E4 | 已核对原文 |", "| 第 4 句 | E4 | 未核对 |")
    .replace("| 第 6 句 |", "| 他问：「怎样帮？」不如问「怎样害？」 |");
  const one = [{ model: buildModel(base) }];
  const run = (report) => checkCitations(report, one);

  assert.deepEqual(run("他说「这是第三句原话的白话译文，足够长」[Q3]，所以要小心。").issues, []);
  assert.deepEqual(run("按 Q2 的说法，[E2] 也有记录。").issues, []);
  assert.deepEqual(run("「这只是正文里的一个普通说法」不是引用。").issues, []);
  assert.deepEqual(run("| Q3 | 「这是第三句原话的白话译文，足够长」 | 出处 |").issues, []);
  // 原文（英文）也可以直接放进引号
  assert.deepEqual(run('He wrote "Quote number 5 in the source." [Q5]').issues, []);
  // 用 … 节选：隔开的每一段都要原样出现，不能把中间挖掉却不加省略号，也不能混进原文没有的话
  assert.deepEqual(run('He wrote "Quote number 5 … in the source." [Q5]').issues, []);
  assert.equal(run('He wrote "Quote number 5 the source." [Q5]').issues.length, 1);
  assert.equal(run('He wrote "Quote number 5 … was never said here." [Q5]').issues.length, 1);
  // 引号里还有引号
  assert.deepEqual(run("他建议「他问：「怎样帮？」不如问「怎样害？」」[Q6]").issues, []);
  assert.deepEqual(run("他建议「他问：「怎样帮？」不如问「怎样捧？」」[Q6]").issues.length, 1);
  // 引号里太短的，只核对编号，并如实报告没核对内容
  const short = run("就是「短句」[Q3]");
  assert.deepEqual(short.issues, []);
  assert.deepEqual(short.skipped, [1]);

  assert.equal(run("他说「这是一句被改写过的话，根本不是原文」[Q3]").issues[0], "第 1 行：引号里的话不是画像 Q3 的译文或原文里连续的一段。要节选就用 … 隔开，每段都要原样出现；要概括就去掉引号");
  assert.deepEqual(run("见 [Q4]").issues, ["第 1 行：Q4 还没核对过，不能引用"]);
  assert.deepEqual(run("见 [Q99]").issues, ["第 1 行：画像里没有 Q99"]);
  assert.equal(run("| Q3 | 「被改写过的原话内容很长很长」 | 出处 |").issues.length, 1);
});

test("报告引用：多人报告里编号要写明是谁的", () => {
  const a = { model: buildModel(makeProfile().replace("name: 测试人物", "name: 测试甲").replace("aliases: [Test Figure, 测试]", "aliases: [甲, Test A]")) };
  const b = { model: buildModel(makeProfile().replace("name: 测试人物", "name: 测试乙").replace("aliases: [Test Figure, 测试]", "aliases: [乙, Test B]")) };
  const run = (report) => checkCitations(report, [a, b]);
  const ok = run("芒格式的一句话。[甲·Q1] 另一位的看法 [测试乙:Q2,E3]");
  assert.deepEqual(ok.issues, []);
  assert.equal(ok.citations.total, 2);
  assert.equal(ok.distinct, 3);
  assert.deepEqual(run("不写明是谁的 [Q1]").issues, ["第 1 行：多人报告里的编号要写明是谁的，如 [芒格·Q3]"]);
  assert.deepEqual(run("认不出的人 [丙·Q1]").issues, ["第 1 行：认不出「丙」是哪位人物（或不止一位对得上）"]);
  assert.equal(run("「被改写过的一句很长很长的话」[甲·Q1]").issues.length, 1);
});

test("评分：没有原话或证据时是 C", () => {
  const stats = { quotes: { total: 0, usable: 0, doubtful: 0 }, evidence: { total: 0, tiers: {}, types: 0 }, backed: { share: 0 }, proseFilled: 0 };
  assert.equal(gradeOf(stats, "standard", 0), "C");
});

test("日期：公元前的年份写成 -0512", () => {
  const text = makeProfile().replace("| 1980 |", "| -0512 |");
  const r = checkProfile(text);
  assert.ok(!r.errors.some((e) => e.includes("日期")), r.errors.join("\n"));
  assert.equal(r.stats.evidence.years[0], -512);
  const bad = checkProfile(makeProfile().replace("| 1980 |", "| 春秋 |"));
  assert.ok(bad.errors.some((e) => e.includes("日期")));
});

const page = prepText("Before. In a bull market, one must avoid the error of the preening duck.\nAfter. 他说：“先胜而后求战。” 结尾。 The quick brown—fox 'jumps' over the lazy dog.");

test("引语匹配：逐字、只差大小写、只差标点、近似、未匹配", () => {
  assert.equal(matchQuote(page, "one must avoid the error of the preening duck.").status, "已核对原文");
  assert.equal(matchQuote(page, "one must avoid the error of the preening duck.").level, 1);
  assert.equal(matchQuote(page, "ONE MUST AVOID THE ERROR OF THE PREENING DUCK.").level, 2);
  assert.equal(matchQuote(page, "he said: \"win first, then seek battle.\" 先胜而后求战").status, "未匹配");
  assert.equal(matchQuote(page, "他说：“先胜而后求战。”").level, 1);
  assert.equal(matchQuote(page, "他说, \"先胜而后求战.\"").level, 3);
  const quick = matchQuote(page, "The quick brown-fox 'jumps' over the lazy dog.");
  assert.equal(quick.status, "已核对原文");
  assert.ok(quick.level >= 1 && quick.level <= 3);
  const missing = matchQuote(page, "one must embrace the error of the boastful pigeon.");
  assert.equal(missing.status, "未匹配");
  assert.equal(missing.missing.length, 1);
  assert.ok(missing.score < 0.9);
});

test("引语匹配：省略号分段的每一段都要找到", () => {
  const both = matchQuote(page, "In a bull market … the lazy dog.");
  assert.equal(both.status, "已核对原文");
  assert.deepEqual(both.parts.length, 2);
  const half = matchQuote(page, "In a bull market … a sentence that is nowhere on the page at all");
  assert.equal(half.status, "未匹配");
  assert.equal(half.missing.length, 1);
  assert.equal(matchQuote(page, "…").status, "未匹配");
});

test("引语匹配：太短的句子找不到时不做近似判断", () => {
  const r = matchQuote(page, "Not here.");
  assert.equal(r.status, "未匹配");
  assert.equal(r.score, 0);
});

test("引语匹配：页面里夹着标签和多余空白时仍然能对上", () => {
  const messy = prepText(htmlToText("他说：<span>先</span><span>胜</span>　而后 <b>求</b> 战。"));
  const r = matchQuote(messy, "先胜而后求战");
  assert.equal(r.status, "已核对原文");
  assert.equal(r.level, 3);
});

test("网页正文提取：去标签和脚本，解实体，保留装着数据的脚本", () => {
  const text = htmlToText(
    "<html><head><style>p{}</style><script>var x = 1;</script><script type=\"application/ld+json\">{\"a\": \"Body &amp; more\"}</script></head><body><p>First &quot;line&quot; &#20013;&#x6587; &mdash; done&hellip;<br>second</p><noscript>no</noscript><p>1 &lt; 2 and a &lt; b &gt; c</p></body></html>",
  );
  assert.ok(!text.includes("var x"));
  assert.ok(!text.includes("{color"));
  assert.ok(text.includes('Body & more'));
  assert.ok(text.includes('"line" 中文 — done…'));
  assert.ok(text.includes("1 < 2 and a < b > c"));
  assert.equal(decodeEntities("&eacute;&nbsp;&copy;"), "é ©");
});

test("网页响应：认出 PDF，按声明的字符集解码", () => {
  assert.equal(bodyToText(Buffer.from("%PDF-1.4 rest"), "application/pdf").ok, false);
  const gbk = bodyToText(Buffer.concat([Buffer.from([0xd6, 0xd0]), Buffer.from("</p>")]), "text/html; charset=gbk");
  assert.equal(gbk.text.trim(), "中");
  const sniffed = bodyToText(Buffer.concat([Buffer.from("<meta charset=\"big5\"><p>"), Buffer.from([0xa4, 0xa4]), Buffer.from("</p>")]), "");
  assert.equal(sniffed.text.trim(), "中");
  assert.equal(bodyToText(Buffer.from("just text"), "text/plain").text, "just text");
});

test("网页响应：字符集标错的、没标的、带字节序标记的", () => {
  // 伯克希尔官网首页把字符集写成 unicode，内容其实是普通英文。
  const mislabeled = bodyToText(Buffer.from('<html><head><meta content="text/html; charset=unicode" http-equiv="Content-Type"></head><body><p>BERKSHIRE HATHAWAY INC.</p></body></html>'), "text/html");
  assert.equal(mislabeled.text.trim(), "BERKSHIRE HATHAWAY INC.");
  // 真的是 UTF-16 的内容照常解。
  const utf16 = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("<p>中文 content</p>", "utf16le")]);
  assert.equal(bodyToText(utf16, "text/html").text.trim(), "中文 content");
  const utf16NoBom = Buffer.concat([Buffer.from("<p>中文 content</p>", "utf16le")]);
  assert.equal(bodyToText(utf16NoBom, "text/html; charset=utf-16le").text.trim(), "中文 content");
  // 没声明字符集、内容是 GBK 的中文网页。
  const undeclared = bodyToText(Buffer.concat([Buffer.from("<html><body><p>"), Buffer.from([0xd6, 0xd0, 0xce, 0xc4]), Buffer.from("</p></body></html>")]), "text/html");
  assert.equal(undeclared.text.trim(), "中文");
  // 没声明字符集的 UTF-8 不受影响。
  assert.equal(bodyToText(Buffer.from("<p>中文</p>"), "text/html").text.trim(), "中文");
});
