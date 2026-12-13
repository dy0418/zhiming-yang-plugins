// 不需要 ffmpeg、不需要联网的自测：文本处理、书稿导入、稿件校验、字幕排版、引文核验、项目状态、命令行。
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, readdir, stat, writeFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { buildAss, buildCoverAss, buildSrt } from "../skills/digital-human-book-studio/scripts/lib/ass.mjs";
import { importBook, makeChunks, reflowPdf, splitChapters } from "../skills/digital-human-book-studio/scripts/lib/bookimport.mjs";
import { audioState, buildTimeline, normalizeEdit } from "../skills/digital-human-book-studio/scripts/lib/edit.mjs";
import { accountStatus, initAccount, initBook, initEpisode, markDone, reopen } from "../skills/digital-human-book-studio/scripts/lib/state.mjs";
import { assColor, assTime, canonical, decodeBuffer, estimateSeconds, htmlToText, normalizeText, srtTime, slug, speakUnits, wrapText } from "../skills/digital-human-book-studio/scripts/lib/text.mjs";
import { verifyQuotes } from "../skills/digital-human-book-studio/scripts/lib/verify.mjs";
import { readZip } from "../skills/digital-human-book-studio/scripts/lib/zip.mjs";
import { bookText, cli, filler, workspace, zip } from "./helpers.mjs";

const read = (file) => readFileSync(file, "utf8");

test("normalizeText 清掉控制字符、收敛空行", () => {
  assert.equal(normalizeText("\uFEFF甲\r\n乙\x00\u200b  \n\n\n\n丙 "), "甲\n乙\n\n丙");
});

test("htmlToText 保留标题层级并解码实体", () => {
  const html = "<html><head><title>书名</title><style>p{}</style></head><body><h1>第一章&nbsp;开始</h1><p>第一段&amp;第二段</p><script>x()</script><h2>小节</h2><p>内容</p></body></html>";
  assert.equal(htmlToText(html), "# 第一章 开始\n\n第一段&第二段\n\n## 小节\n\n内容");
});

test("decodeBuffer 认出 UTF-8、UTF-16 和 GBK", () => {
  assert.equal(decodeBuffer(Buffer.from("思考，快与慢", "utf8")).encoding, "utf-8");
  assert.equal(decodeBuffer(Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("快与慢", "utf16le")])).text, "快与慢");
  assert.equal(decodeBuffer(Buffer.from([0xcb, 0xbc, 0xbf, 0xbc])).text, "思考");
});

test("wrapText 按显示宽度折行", () => {
  assert.deepEqual(wrapText("一句二十个字的台词用来测试折行，标点不要落到行首。", 10), ["一句二十个字的台词用", "来测试折行，标点不要", "落到行首。"]);
  // 标点跟随前一行
  assert.deepEqual(wrapText("一二三四五六七八九十，后面还有", 10), ["一二三四五六七八九十，", "后面还有"]);
  // 行尾不留开引号
  assert.deepEqual(wrapText("他说“这句话", 3), ["他说", "“这句", "话"]);
  // 英文单词不拆开，行首不留空格
  assert.deepEqual(wrapText("先看 price anchoring 这个词", 10), ["先看 price anchoring", "这个词"]);
  // 自己就超宽的长单词只能硬切
  assert.deepEqual(wrapText("abcdefghij", 4), ["abcdefgh", "ij"]);
  assert.deepEqual(wrapText("", 10), []);
});

test("字数、口语单位和估时", () => {
  assert.equal(speakUnits("今天讲三点。"), 5.9); // 五个汉字加一个句号的停顿
  assert.equal(estimateSeconds("今天讲三点。"), 1.3);
  assert.equal(estimateSeconds(""), 0);
});

test("时间码、颜色、目录名", () => {
  assert.equal(assTime(62.345), "0:01:02.35");
  assert.equal(srtTime(3661.5), "01:01:01,500");
  assert.equal(assColor("#F5C542"), "&H0042C5F5");
  assert.equal(assColor("#101828", "40"), "&H40281810");
  assert.throws(() => assColor("gold"), /#RRGGBB/);
  assert.equal(slug("Thinking, Fast and Slow"), "thinking-fast-and-slow");
  assert.match(slug("思考，快与慢", "book"), /^book-[0-9a-f]{8}$/);
  assert.equal(canonical("“思考， 快与慢”"), '"思考,快与慢"');
});

test("readZip 读出条目", () => {
  const archive = readZip(zip([["a.txt", "你好"], ["dir/b.bin", "x".repeat(500)]]));
  assert.deepEqual(archive.names, ["a.txt", "dir/b.bin"]);
  assert.equal(archive.read("a.txt").toString(), "你好");
  assert.equal(archive.read("dir/b.bin").length, 500);
  assert.equal(archive.read("none"), undefined);
  assert.throws(() => readZip(Buffer.from("not a zip")), /ZIP/);
});

test("splitChapters 认出开篇、前言、章节和后记", () => {
  const titles = ["前言", "第一章 第1章的标题", "第二章 第2章的标题", "第三章 第3章的标题", "后记"];
  const chapters = splitChapters(bookText());
  assert.deepEqual(chapters.map((chapter) => chapter.title), titles);
  assert.deepEqual(splitChapters(`书名\n\n${filler(120)}\n\n${bookText()}`).map((chapter) => chapter.title), ["开篇", ...titles]);
  // 切开后只少了章与章之间的空行（每处两个换行）
  assert.equal(chapters.reduce((n, chapter) => n + chapter.text.length, 0) + 2 * (chapters.length - 1), bookText().length);
});

test("splitChapters 丢掉正文里碰巧以「第几章」开头的句子，认 Markdown 标题", () => {
  const body = "第一章 开始\n\n这是第一章的正文内容。\n\n第二章 继续\n\n这是第二章的正文内容。\n\n第一章里说过的事，这里再讲一遍。\n\n第三章 收尾\n\n这是第三章的正文内容。";
  assert.deepEqual(splitChapters(body).map((chapter) => chapter.title), ["第一章 开始", "第二章 继续", "第三章 收尾"]);
  const markdown = "## 引子\n\n正文\n\n## 第一部分\n\n正文\n\n## 第二部分\n\n正文";
  assert.deepEqual(splitChapters(markdown).map((chapter) => chapter.title), ["引子", "第一部分", "第二部分"]);
  assert.equal(splitChapters(filler(500)).length, 1);
});

test("makeChunks 在段落边界切，一块只属于一章", () => {
  const chunks = makeChunks(splitChapters(bookText({ chapters: 1, charsPerChapter: 2400, preamble: false })), 1000);
  const main = chunks.filter((chunk) => chunk.title === "第一章 第1章的标题");
  assert.ok(main.length >= 3);
  assert.deepEqual(chunks.map((chunk) => chunk.id).slice(0, 3), ["c001", "c002", "c003"]);
  chunks.forEach((chunk) => assert.ok(chunk.text.length <= 1000, `块 ${chunk.id} 有 ${chunk.text.length} 字`));
  assert.equal(main[0].parts, main.length);
  assert.equal(chunks.at(-1).title, "后记");
});

test("reflowPdf 接回被硬换行截断的段落，去掉中文字之间的空格", () => {
  const long = "这是一个足够长的段落它被排版硬换行截断了所以下一行应该被接回到这一行的末尾来";
  const raw = `${long}\n下一行继续同一段内容\n\n第二段开始了。\n第 一 章\n思 考，快 与 慢\n\f新的 ${long} 段\n落继续`;
  assert.equal(reflowPdf(raw), `${long}下一行继续同一段内容\n\n第二段开始了。\n第一章\n思考，快与慢\n\n新的${long}段落继续`);
  // 分页带来的是两个空行，可能还夹着页码：没说完的句子要跨过去接回
  assert.equal(reflowPdf(`${long}\n\f\n\n12\n\n新的 ${long} 段落继续`), `${long}新的${long}段落继续`);
  // 空行前是短行（小标题之类）时不接
  assert.equal(reflowPdf(`要点一\n\n${long}段落继续`), `要点一\n\n${long}段落继续`);
  // 章号和章名之间的空格要留着
  assert.equal(reflowPdf("第一章 快与慢\n\n正文"), "第一章 快与慢\n\n正文");
});

test("importBook：txt、md、html、epub、docx 都能导入并切块", async () => {
  const { dir, clean } = await workspace();
  try {
    const file = join(dir, "book.txt");
    await writeFile(file, bookText(), "utf8");
    const bookDir = join(dir, "books", "txt-book");
    const report = await importBook(bookDir, { file, chunkChars: 600 });
    assert.equal(report.format, "txt");
    assert.equal(report.encoding, "utf-8");
    assert.equal(report.chapters, 5);
    assert.equal(report.chunks, 8); // 前言一块，三章各两块，后记一块
    assert.equal(read(join(bookDir, "source", "book.txt")), bookText());
    const chunks = (await readdir(join(bookDir, "chunks"))).filter((name) => name.endsWith(".md"));
    assert.equal(chunks.length, report.chunks);
    assert.match(read(join(bookDir, "chunks", "c001.md")), /^<!-- c001 ｜ 第 1\/8 块 ｜ 章节：前言（第 1\/1 段）/);
    assert.match(read(join(bookDir, "chunks", "c002.md")), /章节：第一章 第1章的标题（第 1\/2 段）/);
    assert.ok(existsSync(join(bookDir, "notes", "NOTE-TEMPLATE.md")));
    assert.equal(JSON.parse(read(join(bookDir, "source", "chapters.json"))).length, 5);
    // 再次导入要 --force；重新导入后旧的分块被清掉，按新的大小重切
    await assert.rejects(importBook(bookDir, { file }), /--force/);
    const again = await importBook(bookDir, { file, chunkChars: 1000, force: true });
    assert.equal(again.chunks, 5);
    assert.equal((await readdir(join(bookDir, "chunks"))).length, 5);
    await assert.rejects(importBook(bookDir, { file, chunkChars: 100, force: true }), /200 到 40000/);

    const epubFile = join(dir, "book.epub");
    await writeFile(epubFile, zip([
      ["mimetype", "application/epub+zip"],
      ["META-INF/container.xml", '<?xml version="1.0"?><container version="1.0"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>'],
      ["OEBPS/content.opf", '<package xmlns="http://www.idpf.org/2007/opf" version="3.0"><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="c2" href="text/ch2.xhtml" media-type="application/xhtml+xml"/><item id="c1" href="text/ch1.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c1"/><itemref idref="c2"/></spine></package>'],
      ["OEBPS/nav.xhtml", '<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><nav epub:type="toc"><ol><li><a href="text/ch1.xhtml">第一章 算得慢</a></li><li><a href="text/ch2.xhtml">第二章 想得快</a></li></ol></nav></html>'],
      ["OEBPS/text/ch1.xhtml", `<html><head><title>忽略</title></head><body><h1>第一章 算得慢</h1><h2>小节甲</h2><p>${filler(320)}</p></body></html>`],
      ["OEBPS/text/ch2.xhtml", `<html><body><p>${filler(320)}</p></body></html>`],
    ]));
    const epubDir = join(dir, "books", "epub-book");
    const epubReport = await importBook(epubDir, { file: epubFile });
    assert.equal(epubReport.encoding, "epub");
    const epubText = read(join(epubDir, "source", "book.txt"));
    assert.match(epubText, /^# 第一章 算得慢\n\n## 小节甲/);
    assert.ok(epubText.indexOf("# 第一章 算得慢") < epubText.indexOf("# 第二章 想得快"), "按阅读顺序排，而不是按文件在包里的顺序");

    const docxFile = join(dir, "book.docx");
    await writeFile(docxFile, zip([["word/document.xml", `<w:document><w:body><w:p><w:r><w:t>第一章 开始</w:t></w:r></w:p><w:p><w:r><w:t>${filler(620)}</w:t></w:r></w:p></w:body></w:document>`]]));
    const docxDir = join(dir, "books", "docx-book");
    await importBook(docxDir, { file: docxFile });
    assert.match(read(join(docxDir, "source", "book.txt")), /^第一章 开始\n\n/);

    const htmlFile = join(dir, "book.html");
    await writeFile(htmlFile, `<html><body><h1>甲</h1><p>${filler(300)}</p><h1>乙</h1><p>${filler(300)}</p></body></html>`);
    assert.equal((await importBook(join(dir, "books", "html-book"), { file: htmlFile })).chapters, 2);

    const mdFile = join(dir, "book.md");
    await writeFile(mdFile, `# 书名\n\n${filler(300)}\n\n## 第一章\n\n${filler(300)}\n\n## 第二章\n\n${filler(300)}`);
    // 标题之前的简介自成一章
    assert.deepEqual((await importBook(join(dir, "books", "md-book"), { file: mdFile })).chapterTable.map((chapter) => chapter.title), ["开篇", "第一章", "第二章"]);

    await writeFile(join(dir, "empty.txt"), "太短", "utf8");
    await assert.rejects(importBook(join(dir, "books", "short"), { file: join(dir, "empty.txt"), force: true }), /正文太少/);
    await writeFile(join(dir, "book.mobi"), "x", "utf8");
    await assert.rejects(importBook(join(dir, "books", "mobi"), { file: join(dir, "book.mobi"), force: true }), /不支持/);
  } finally {
    await clean();
  }
});

test("normalizeEdit 收集问题，给段落和台词编号", () => {
  const long = "这句台词实在是太长了根本放不进两行字幕里因为它超过了三十二个全角字符的宽度上限啊";
  const result = normalizeEdit({
    theme: { accent: "gold" },
    segments: [
      { layout: "card", title: "标题", bullets: ["要点一", "要点二", "要点三", "要点四", "要点五"], lines: ["第一句台词。", "第二句台词。"] },
      { layout: "avatar-split", lines: [{ text: "没有画面的句子。" }] },
      { layout: "nope", lines: [long] },
      { layout: "avatar-full", visual: "visuals/a.mp4", bullets: ["会被忽略"], lines: [{ id: "s01-l01", text: "重复的编号。" }] },
      { layout: "card", visual: "visuals/bg.png", offset: 3, lines: [{ text: "好。" }] },
    ],
  });
  assert.deepEqual(result.edit.segments.map((segment) => segment.id), ["s01", "s02", "s03", "s04", "s05"]);
  assert.deepEqual(result.edit.segments[0].lines.map((line) => line.id), ["s01-l01", "s01-l02"]);
  assert.equal(result.assigned.segment && result.assigned.line, true);
  const errors = result.errors.join("\n");
  assert.match(errors, /theme\.accent/);
  assert.match(errors, /s02：上字下人版式需要 visual/);
  assert.match(errors, /版式「nope」不存在/);
  assert.match(errors, /s03-l01：这句 40 个字符宽，超过 32/);
  assert.match(errors, /台词编号重复/);
  const warnings = result.warnings.join("\n");
  assert.match(warnings, /s01：要点有 5 条/);
  assert.match(warnings, /s04：数字人全屏版式不显示要点/);
  assert.match(warnings, /s05：offset 只对视频画面有效/);
  assert.equal(result.edit.segments[4].offset, 3);
  assert.equal(result.edit.theme.accent, "#F5C542");
  assert.ok(normalizeEdit({ segments: [] }).errors.some((error) => /segments 还是空的/.test(error)));
  assert.throws(() => normalizeEdit([]), /顶层必须是一个对象/);
});

test("buildTimeline：每段帧数取整，段尾留停顿", () => {
  const { edit } = normalizeEdit({ segments: [
    { layout: "card", lines: ["一。", "二。"], pause_after: 0.45 },
    { layout: "card", lines: ["三。"], pause_after: 0 },
  ] });
  const timeline = buildTimeline(edit, new Map([["s01-l01", 1], ["s01-l02", 2], ["s02-l01", 1.01]]));
  assert.equal(timeline.segments[0].frames, 107); // (1 + 0.12 + 2 + 0.45) × 30 = 107.1
  assert.equal(timeline.segments[0].end, 3.567);
  assert.equal(timeline.lines[1].start, 1.12);
  assert.equal(timeline.segments[1].start, 3.567);
  assert.equal(timeline.segments[1].frames, 30);
  assert.equal(timeline.duration, 4.567);
  assert.equal(timeline.frames, 137);
  assert.throws(() => buildTimeline(edit, new Map()), /没有配音/);
});

test("audioState 认出台词改过的旧配音", async () => {
  const { dir, clean } = await workspace();
  try {
    const { edit } = normalizeEdit({ segments: [{ layout: "card", lines: ["原来的台词。", "没有配音的台词。"] }] });
    await mkdir(join(dir, "audio"), { recursive: true });
    await writeFile(join(dir, "audio", "s01-l01.wav"), "x");
    await writeFile(join(dir, "audio", "s01-l01.txt"), "改过的台词。\n");
    const state = audioState(dir, edit);
    assert.equal(state[0].stale, true);
    assert.equal(state[0].file, "audio/s01-l01.wav");
    assert.equal(state[1].file, undefined);
    assert.equal(state[1].stale, false);
  } finally {
    await clean();
  }
});

test("草稿配音登记：系统语音生成的会被标出来，被正式配音覆盖后不再提醒", async () => {
  const { dir, clean } = await workspace();
  try {
    const data = normalizeEdit({ segments: [{ layout: "card", lines: ["第一句。", "第二句。"] }] });
    await mkdir(join(dir, "audio"), { recursive: true });
    for (const id of ["s01-l01", "s01-l02"]) await writeFile(join(dir, "audio", `${id}.wav`), "draft-audio");
    const info = await stat(join(dir, "audio", "s01-l01.wav"));
    await writeFile(join(dir, "audio", "drafts.json"), JSON.stringify({ lines: { "s01-l01": { file: "audio/s01-l01.wav", size: info.size, mtime: info.mtimeMs } } }), "utf8");
    assert.deepEqual(audioState(dir, data.edit).map((line) => line.draft), [true, false]);
    // 正式配音覆盖了同名文件：大小或时间对不上
    await writeFile(join(dir, "audio", "s01-l01.wav"), "real-recording-with-another-size");
    assert.deepEqual(audioState(dir, data.edit).map((line) => line.draft), [false, false]);
    // 同一句另放了 mp3：mp3 优先，草稿的 wav 不再使用
    const again = await stat(join(dir, "audio", "s01-l02.wav"));
    await writeFile(join(dir, "audio", "s01-l02.mp3"), "mp3");
    await writeFile(join(dir, "audio", "drafts.json"), JSON.stringify({ lines: { "s01-l02": { file: "audio/s01-l02.wav", size: again.size, mtime: again.mtimeMs } } }), "utf8");
    assert.equal(audioState(dir, data.edit)[1].file, "audio/s01-l02.mp3");
    assert.equal(audioState(dir, data.edit)[1].draft, false);
    await writeFile(join(dir, "audio", "drafts.json"), "{ 坏掉的 json", "utf8");
    assert.deepEqual(audioState(dir, data.edit).map((line) => line.draft), [false, false]);
  } finally {
    await clean();
  }
});

test("ASS 和 SRT：标签、标题、要点、金句、逐句字幕", () => {
  const { edit } = normalizeEdit({ theme: { tag: "《测试书》第 1 期" }, segments: [
    { layout: "avatar-split", visual: "visuals/a.mp4", title: "锚定效应", bullets: ["先出现的数字会拉动判断"], lines: ["一个转盘的数字改变了捐款。"] },
    { layout: "quote", title: "理性常是事后解释。", note: "第 3 章", lines: ["这是书里的一句话。"] },
  ] });
  const timeline = buildTimeline(edit, new Map([["s01-l01", 4], ["s02-l01", 2]]));
  const { ass } = buildAss(edit, timeline);
  assert.match(ass, /PlayResX: 1080\nPlayResY: 1920/);
  assert.match(ass, /Style: Sub,[^,]+,60,/);
  assert.match(ass, /Dialogue: 0,0:00:00\.00,0:00:04\.47,Tag,,0,0,0,,\{\\an7\\pos\(60,140\)\}《测试书》第 1 期/);
  assert.match(ass, /,Title,,0,0,0,,\{\\an8\\pos\(540,270\)\}锚定效应/);
  assert.match(ass, /,Dot,,0,0,0,,\{\\an7\\pos\(80,445\)\}■/);
  assert.match(ass, /,Body,,0,0,0,,\{\\an7\\pos\(124,423\)\}先出现的数字会拉动判断/);
  assert.match(ass, /,Quote,,0,0,0,,\{\\an8\\pos\(540,840\)\}理性常是事后解释。/);
  assert.match(ass, /,Note,,0,0,0,,\{\\an8\\pos\(540,1020\)\}—— 第 3 章/);
  assert.match(ass, /Dialogue: 0,0:00:04\.47,0:00:06\.93,Tag,,0,0,0,,\{\\an7\\pos\(60,140\)\}《测试书》第 1 期/);
  assert.match(ass, /Dialogue: 0,0:00:00\.00,0:00:04\.30,Sub,,0,0,0,,一个转盘的数字改变了捐款。/);
  assert.match(ass, /Dialogue: 0,0:00:04\.47,0:00:06\.77,Sub,,0,0,0,,这是书里的一句话。/);
  const srt = buildSrt(timeline);
  assert.equal(srt, "1\n00:00:00,000 --> 00:00:04,300\n一个转盘的数字改变了捐款。\n\n2\n00:00:04,467 --> 00:00:06,767\n这是书里的一句话。\n");
  const cover = buildCoverAss({ ...edit, cover: { title: "别让第一个数字替你做决定", subtitle: "《思考》第一章" } });
  assert.match(cover.ass, /,CoverTitle,,0,0,0,,\{\\an7\\pos\(90,560\)\}别让第一个数字/);
  assert.ok(cover.barY > 560);
});

test("verifyQuotes：一致、块号错、部分命中、找不到", async () => {
  const { dir, clean } = await workspace();
  try {
    const file = join(dir, "b.txt");
    await writeFile(file, `第一章 甲\n\n甲章独有的第一句话放在这里用来核对。\n\n甲章独有的第二句话放在这里用来核对。\n\n${filler(300)}\n\n第二章 乙\n\n乙章独有的第一句话放在这里用来核对。\n\n乙章独有的第二句话放在这里用来核对。\n\n${filler(300)}`);
    await importBook(dir, { file, chunkChars: 1000, force: true });
    assert.deepEqual((await readdir(join(dir, "chunks"))).map((name) => name.replace(".md", "")), ["c001", "c002"]);
    await writeFile(join(dir, "breakdown.md"), [
      "- {{q|c001|甲章独有的第一句话放在这里用来核对。}}",
      "- {{q|c001|乙章独有的第一句话放在这里用来核对。}}",
      "- {{q|c001|这句话原文里根本没有出现过。}}",
      "- {{q|c001|甲章独有的第一句话放在这里用来核对。后面这半句是编的。}}",
      "- {{q|乙章独有的第二句话放在这里用来核对。}}",
      "- 顺手用了「甲章独有的第二句话放在这里用来核对。」但没标记",
    ].join("\n"));
    assert.ok(existsSync(join(dir, "notes", "NOTE-TEMPLATE.md")), "导入时建好笔记目录和模板");
    await writeFile(join(dir, "notes", "c001.md"), "- {{q|c001|甲章独有的第二句话放在这里用来核对。}}");
    const report = await verifyQuotes(dir);
    assert.equal(report.total, 6);
    assert.deepEqual(report.results.map((item) => item.status), ["ok", "wrong_place", "missing", "partial", "ok", "ok"]);
    assert.equal(report.results[1].actual, "c002");
    assert.equal(report.results[3].partial, "1/2");
    assert.equal(report.unmarked, 1);
    const cliOut = cli(["verify", dir]);
    assert.equal(cliOut.code, 1);
    assert.match(cliOut.out, /一致 3，块号错 1，部分命中 1，找不到 1/);
    await writeFile(join(dir, "breakdown.md"), "- {{q|c001|甲章独有的第一句话放在这里用来核对。}}");
    assert.equal(cli(["verify", dir]).code, 0);
  } finally {
    await clean();
  }
});

test("账号、书、期三级状态：完成要核对产物，重开会连累后面", async () => {
  const { dir, clean } = await workspace();
  try {
    const file = join(dir, "b.txt");
    await writeFile(file, bookText(), "utf8");
    const account = join(dir, "book-studio", "demo");
    await assert.rejects(initAccount(account, {}), /--name/);
    await initAccount(account, { name: "测试号" });
    await assert.rejects(initAccount(account, { name: "再来" }), /已经存在/);

    const book = await initBook(account, { title: "测试书", slug: "test-book", file, chunkChars: 1000 });
    assert.equal(book.imported.chunks, 5);
    await assert.rejects(initBook(account, { title: "测试书", slug: "test-book" }), /已经建过/);
    await assert.rejects(initBook(account, { title: "中文目录", slug: "中文" }), /--slug/);
    await assert.rejects(markDone(book.dir, "breakdown"), /还不能标记完成，缺：breakdown\.md/);
    await assert.rejects(markDone(book.dir, "nope"), /没有「nope」/);
    await writeFile(join(book.dir, "breakdown.md"), "# 拆解");
    await markDone(book.dir, "import");
    await markDone(book.dir, "breakdown");
    assert.deepEqual(await reopen(book.dir, "import"), ["breakdown"]);

    const episode = await initEpisode(account, { book: "test-book", slug: "first", title: "第一期" });
    assert.match(read(join(episode.dir, "edit.json")), /"tag": "《测试书》第 1 期"/);
    await assert.rejects(initEpisode(account, { book: "test-book", slug: "first" }), /已经建过/);
    await writeFile(join(episode.dir, "edit.json"), JSON.stringify({ segments: [{ layout: "card", lines: ["第一句。"] }, { layout: "card", lines: ["第二句。"] }] }));
    const scripted = cli(["script", episode.dir]);
    assert.equal(scripted.code, 0, scripted.err);
    assert.match(scripted.out, /s01-l01\s+约\s+[\d.]+ 秒\s+第一句。/);
    assert.equal(read(join(episode.dir, "audio", "s01-l01.txt")), "第一句。\n");
    assert.equal((await markDone(episode.dir, "script")).skipped.length, 0);
    await assert.rejects(markDone(episode.dir, "audio"), /s01-l01；s02-l01/);
    for (const id of ["s01-l01", "s02-l01"]) await writeFile(join(episode.dir, "audio", `${id}.wav`), "x");
    await markDone(episode.dir, "audio");
    const published = await markDone(episode.dir, "publish", { allowMissing: true, note: "封面稍后做" });
    assert.deepEqual(published.skipped, ["caption.md", "out/cover.jpg"]);
    assert.equal((await initEpisode(account, { book: "test-book", slug: "second" })).data.number, 2);

    const status = await accountStatus(account);
    assert.match(status, /账号：测试号/);
    assert.match(status, /\[ \] 定位 positioning/);
    assert.match(status, /\[!\] 深度拆解 breakdown\s+需重做/);
    assert.match(status, /阅读笔记 0\/\d+ 块/);
    assert.match(status, /\[x\] 稿件 script/);
    assert.match(status, /\[x\] 配音 audio/);
    assert.match(status, /\[ \] 合成 compose\s+缺 out\/[^\s]+\.mp4/);
    assert.match(status, /\[x\] 发布包 publish\s+20\d\d-\d\d-\d\d \d\d:\d\d/);
    assert.match(status, /下一步：账号的「定位」/);
  } finally {
    await clean();
  }
});

test("命令行：help、count、报错", async () => {
  const { dir, clean } = await workspace();
  try {
    assert.match(cli(["--help"]).out, /doctor/);
    const count = cli(["count", "--text", "今天讲三点。"]);
    assert.equal(count.code, 0);
    assert.ok(count.out.includes(`约 ${estimateSeconds("今天讲三点。")} 秒`));
    const bad = cli(["status", join(dir, "nope")]);
    assert.equal(bad.code, 1);
    assert.match(bad.err, /^错误：这不是一个账号目录/);
    assert.match(cli(["frobnicate"]).err, /不认识的命令/);
    assert.match(cli(["script", join(dir, "nope")]).err, /找不到 edit\.json/);
    assert.match(cli(["done", join(dir, "nope"), "host"]).err, /不是账号、书或期/);
  } finally {
    await clean();
  }
});
