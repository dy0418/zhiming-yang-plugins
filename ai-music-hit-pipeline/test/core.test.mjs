// 核心自测：歌词、立项、提示词、切片、评分、状态的单元测试，加命令行端到端。运行：npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { loadBrief } from "../skills/ai-music-hit-pipeline/scripts/lib/brief.mjs";
import { buildLrc, buildSrt, dominantHook, normalizeSections, planCuts } from "../skills/ai-music-hit-pipeline/scripts/lib/cuts.mjs";
import { analyzeLyrics, countUnits, estimateTimeline, exportLyrics, findHook, formatReport, normalizeTag, parseLyrics, rhymeStats, stripAnnotations } from "../skills/ai-music-hit-pipeline/scripts/lib/lyrics.mjs";
import { buildPrompts } from "../skills/ai-music-hit-pipeline/scripts/lib/prompts.mjs";
import { analyzeMetrics, parseCount, parseMetrics, potentialScore } from "../skills/ai-music-hit-pipeline/scripts/lib/scoring.mjs";
import { findTake, initProject, listTakes, loadProject, markDone, projectStatus, registerTake, reopen } from "../skills/ai-music-hit-pipeline/scripts/lib/state.mjs";
import { FFMPEG, GOOD_BRIEF, GOOD_LYRICS, cli, makeAudio, tempDir, wavBytes, workspace } from "./helpers.mjs";

// 进程退出时会有一道同步清理兜底（见 helpers 的 tempDir）
const temp = () => tempDir("ai-music-unit-");

const reportOf = (text, options) => analyzeLyrics(text, options);
const ready = (text = GOOD_LYRICS, brief = GOOD_BRIEF) => {
  const loaded = loadBrief(brief);
  const report = reportOf(text, { targetSeconds: loaded.brief.duration_seconds });
  return { brief: loaded.brief, report };
};
const section = (...rhymes) => ({ type: "verse", lines: rhymes.map((rhyme) => ({ text: `行${rhyme}`, rhyme })) });

// ── 歌词 ──

test("lyrics: 段落标签的归一化（英文、中文、带序号）", () => {
  const cases = [
    ["Verse 2", "verse", 2],
    ["verse1", "verse", 1],
    ["主歌一", "verse", 1],
    ["A段", "verse", null],
    ["Pre Chorus", "pre-chorus", null],
    ["pre-chorus", "pre-chorus", null],
    ["B段", "pre-chorus", null],
    ["Chorus", "chorus", null],
    ["副歌", "chorus", null],
    ["Bridge", "bridge", null],
    ["C段", "bridge", null],
    ["Interlude", "interlude", null],
    ["间奏", "interlude", null],
    ["Outro", "outro", null],
    ["Hook", "hook", null],
    ["Inst", "instrumental", null],
    ["Build Up", "build", null],
    ["Verse 10", "verse", 10],
  ];
  for (const [raw, type, number] of cases) {
    const info = normalizeTag(raw);
    assert.equal(info.type, type, raw);
    assert.equal(info.number, number, raw);
  }
  assert.equal(normalizeTag("SomeCustomPart").type, "unknown");
  assert.equal(normalizeTag("Intro (guitar)").type, "intro");
});

test("lyrics: 解析出段落、韵脚注释、标题行和标签前的散行", () => {
  const parsed = parseLyrics("# 歌名\n\n散着的一行\n[Verse 1]\n晚风吹过便利店 #ian\n关东煮还冒着烟 #an\n\n[Chorus]\n别怕天黑我陪你走\n");
  assert.deepEqual(parsed.comments, ["歌名"]);
  assert.equal(parsed.preamble.length, 1);
  assert.equal(parsed.preamble[0].fileLine, 3);
  assert.equal(parsed.sections.length, 2);
  assert.equal(parsed.sections[0].number, 1);
  assert.equal(parsed.sections[1].number, 1);
  assert.deepEqual(
    parsed.sections[0].lines.map((line) => [line.text, line.rhyme, line.fileLine]),
    [["晚风吹过便利店", "ian", 5], ["关东煮还冒着烟", "an", 6]],
  );
  // 行尾的 # 不是韵脚注释（后面不是字母）时原样保留
  assert.equal(parseLyrics("[Verse]\n这是第 1 号 #1\n").sections[0].lines[0].text, "这是第 1 号 #1");
});

test("lyrics: 演唱单位——汉字各算 1，拉丁文按词，假名算半个", () => {
  assert.equal(countUnits("晚风吹过便利店").units, 7);
  assert.equal(countUnits("I love you").units, 3);
  assert.equal(countUnits("ラブレター").units, 2.5);
  assert.equal(countUnits("don't stop").units, 2);
});

test("lyrics: 钩子句是重复最多的那句，同次数时取副歌里的", () => {
  const hook = findHook(parseLyrics(GOOD_LYRICS).sections);
  assert.equal(hook.text, "别怕天黑我陪你走");
  assert.equal(hook.count, 2);
  assert.equal(hook.inChorus, true);
  assert.equal(findHook(parseLyrics("[Verse]\n只有一句的话\n[Chorus]\n没有重复的句\n").sections), null);
  // 太短的叠词（「哦」）不算钩子
  assert.equal(findHook(parseLyrics("[Chorus]\n哦\n哦\n哦\n").sections), null);
  // 两句重复次数相同时，取副歌里的那句
  const tie = parseLyrics("[Verse]\n主歌里的短句子\n主歌里的短句子\n[Chorus]\n副歌里的长句子\n副歌里的长句子\n").sections;
  assert.equal(findHook(tie).text, "副歌里的长句子");
});

test("lyrics: 韵脚按十三辙统计，前后鼻音算宽韵", () => {
  const same = rhymeStats(section("ian", "an", "ian", "ian"));
  assert.equal(same.dominant, "ian");
  assert.equal(same.rhymeClass, "an");
  assert.equal(same.strictShare, 0.75);
  assert.equal(same.looseShare, 1);
  assert.deepEqual(same.off, []);

  const nasal = rhymeStats(section("ang", "an", "iang"));
  assert.equal(nasal.strictShare, 1 / 3);
  assert.equal(nasal.looseShare, 1);

  const mixed = rhymeStats(section("a", "eng", "a"));
  assert.equal(mixed.dominant, "a");
  assert.deepEqual(mixed.off.map((item) => item.rhyme), ["eng"]);

  assert.equal(rhymeStats(section("a")), null);
  assert.equal(rhymeStats({ lines: [{ text: "没注释" }, { text: "也没注释" }] }), null);
});

test("lyrics: 时长估算给出中值和上下限，纯器乐段用固定秒数", () => {
  const parsed = parseLyrics("[Intro]\n\n[Verse 1]\n晚风吹过便利店\n关东煮还冒着烟\n你说加班到十点\n我就站在路灯下面\n");
  const timeline = estimateTimeline(parsed.sections);
  assert.equal(timeline.centralSec, 18.7);
  assert.equal(timeline.lowSec, 17);
  assert.equal(timeline.highSec, 21);
  assert.deepEqual(
    timeline.rows.map((row) => [row.startSec, row.endSec]),
    [[0, 8], [8, 18.7]],
  );
});

test("lyrics: 导出时去掉注释并统一标签写法", () => {
  const { sections } = parseLyrics(GOOD_LYRICS);
  const plain = exportLyrics(sections, { style: "plain" });
  assert.equal(plain.includes("#"), false);
  assert.equal(plain.startsWith("[Intro]\n[Verse]\n"), true);
  assert.equal(plain.includes("[Pre-Chorus]"), true);
  const numbered = exportLyrics(sections, { style: "numbered" });
  assert.equal(numbered.includes("[Verse 1]\n") && numbered.includes("[Verse 2]\n") && numbered.includes("[Chorus 1]\n") && numbered.includes("[Chorus 2]\n"), true);
  const lyria = exportLyrics(sections, { style: "lyria" });
  assert.equal(lyria.includes("[Verse 1]\n"), true);
  assert.equal(lyria.includes("[Chorus]\n"), true);
  assert.equal(lyria.includes("[Chorus 1]"), false);
  assert.equal(lyria.includes("\n\n[Verse 2]"), true);
});

test("lyrics: 直接把歌词发给服务商之前去掉韵脚注释", () => {
  const stripped = stripAnnotations("# 歌名\n[Verse 1]\n晚风吹过便利店 #ian\n关东煮 #an #an\n[Chorus]\n别怕天黑我陪你走 #1\n");
  // 只去掉行尾的那一个；标签和「#1」这种不是韵脚的写法原样保留
  assert.equal(stripped, "[Verse 1]\n晚风吹过便利店\n关东煮 #an\n[Chorus]\n别怕天黑我陪你走 #1");
});

test("lyrics: 好歌词的体检结论", () => {
  const report = reportOf(GOOD_LYRICS, { targetSeconds: 100 });
  assert.equal(report.ok, true);
  assert.equal(report.instrumental, false);
  assert.equal(report.totals.chorusCount, 2);
  assert.equal(report.hook.count, 2);
  assert.equal(report.firstChorus.estimatedSec, 35.5);
  assert.equal(report.rhyme.length, 1);
  assert.equal(report.rhyme[0].looseShare, 1);
  assert.equal(report.limits.murekaLyricsChars.ok, true);
  assert.equal(report.issues.some((issue) => issue.level === "error"), false);
  assert.equal(report.issues.some((issue) => issue.code === "no-intro"), false);
  const text = formatReport(report);
  assert.equal(text.includes("别怕天黑我陪你走") && text.includes("估算时长") && text.includes("接口限制"), true);
});

test("lyrics: 各类问题的代码", () => {
  const codes = (text, options) => reportOf(text, options).issues.map((issue) => issue.code);
  assert.ok(codes("[Verse]\n第一行\n[Verse]\n第二行\n").includes("no-chorus"));
  assert.ok(codes("[Verse]\n各不相同的上句\n各不相同的下句\n").includes("no-hook"));
  assert.ok(codes("[Verse]\n这里 XXX 以后再写\n").includes("placeholder"));
  assert.ok(codes("[Verse]\n这一行实在是太长了长到一口气根本就唱不完啊真的\n").includes("long-line"));
  assert.equal(codes("[Rap]\n这一行实在是太长了长到一口气根本就唱不完啊真的\n", { longLineUnits: 30 }).includes("long-line"), false);
  // 行长的上限是 14 个演唱单位：正好 14 个不报，15 个才报
  assert.equal(codes("[Verse]\n一二三四五六七八九十甲乙丙丁\n").includes("long-line"), false);
  assert.equal(codes("[Verse]\n一二三四五六七八九十甲乙丙丁戊\n").includes("long-line"), true);
  // Mureka 歌词上限 5000 字符：正好 5000 可以发，5001 是错误（两段相同的副歌保证有钩子句）
  const half = "钩".repeat(2490);
  const exactly = reportOf(`[Chorus]\n${half}\n[Chorus]\n${half}\n`);
  assert.equal(exactly.limits.murekaLyricsChars.value, 5000);
  assert.equal(exactly.ok, true);
  const over = reportOf(`[Chorus]\n${half}钩\n[Chorus]\n${half}\n`);
  assert.equal(over.limits.murekaLyricsChars.value, 5001);
  assert.equal(over.issues.some((issue) => issue.code === "mureka-lyrics-too-long" && issue.level === "error"), true);
  assert.ok(codes("[Verse]\n重复的一行\n重复的一行\n").includes("adjacent-duplicate"));
  assert.ok(codes("[SomePart]\n随便一行\n").includes("unknown-tag"));
  assert.ok(codes("标签之前的一行\n[Verse]\n之后的一行\n").includes("untagged-lines"));
  assert.ok(codes("[Verse]\n\n[Chorus]\n").includes("empty-section"));
  assert.ok(codes("[Verse]\n很短的上句\n[Chorus]\n很短的下句\n", { targetSeconds: 200 }).includes("too-short"));
  const long = ["[Verse 1]", ...Array.from({ length: 16 }, (_, i) => `这是第${i}行歌词内容啊`), "[Chorus]", ...Array.from({ length: 4 }, () => "钩子句重复出现"), "[Verse 2]", ...Array.from({ length: 16 }, (_, i) => `还是第${i}行歌词内容啊`), "[Chorus]", ...Array.from({ length: 4 }, () => "钩子句重复出现")].join("\n");
  assert.ok(codes(long, { targetSeconds: 40 }).includes("too-long"));
  assert.ok(codes("[Intro]\n[Verse]\n\n[Chorus]\n").includes("no-intro") === false);
  assert.ok(codes("[Intro]\n[Chorus]\n没有注释的句子\n").includes("rhyme-unannotated"));
  assert.ok(codes("[Chorus]\n第一句 #a\n第二句 #eng\n第三句 #o\n").includes("rhyme-mixed"));
  // 超过 Mureka 上限是错误，不是提醒
  const huge = reportOf(["[Verse]", ...Array.from({ length: 420 }, () => "这一行有十几个字符用来凑长度啊")].join("\n"));
  assert.equal(huge.ok, false);
  assert.ok(huge.issues.some((issue) => issue.code === "mureka-lyrics-too-long" && issue.level === "error"));
  assert.equal(reportOf("").issues.some((issue) => issue.code === "no-sections"), true);
  // 传进来的不是文本时直接报错，不悄悄转成字符串
  assert.throws(() => reportOf(["[Verse]", "一行"]), /歌词应该是文本/);
});

test("lyrics: 纯音乐（没有演唱段落）不按成曲规则检查", () => {
  const report = reportOf("[Intro]\n\n[Instrumental]\n\n[Outro]\n");
  assert.equal(report.instrumental, true);
  assert.equal(report.issues.some((issue) => ["no-chorus", "no-hook"].includes(issue.code)), false);
});

// ── 立项 ──

test("brief: 补全默认值并校验", () => {
  const { brief, issues } = loadBrief({ title: "歌名", style: { instruments: "钢琴" } });
  assert.equal(brief.language, "zh");
  assert.equal(brief.use, "short-video");
  assert.deepEqual(brief.style.instruments, ["钢琴"]);
  assert.equal(brief.providers.mureka.model, "auto");
  assert.equal(brief.ratings.hook, null);
  assert.equal(issues.some((issue) => issue.code === "no-genre"), true);
  const partial = loadBrief({ providers: { elevenlabs: { model: "music_v2" } } }).brief;
  assert.equal(partial.providers.elevenlabs.model, "music_v2");
  assert.equal(partial.providers.google.model, "lyria-3.5");
  const rated = loadBrief({ ratings: { hook: "4", title: 2 } }).brief;
  assert.equal(rated.ratings.hook, 4);
  assert.equal(rated.ratings.emotion, null);
});

test("brief: 致命的写法直接报错", () => {
  assert.throws(() => loadBrief("不是对象"), /JSON 对象/);
  assert.throws(() => loadBrief({ providers: { mureka: { model: "mureka-99" } } }), /providers.mureka.model/);
  assert.throws(() => loadBrief({ providers: { mureka: { region: "mars" } } }), /providers.mureka.region/);
  assert.throws(() => loadBrief({ providers: { google: { format: "flac" } } }), /providers.google.format/);
  assert.throws(() => loadBrief({ providers: "mureka" }), /应该是对象/);
  assert.throws(() => loadBrief({ style: { tempo: "很慢" } }), /style.tempo/);
  assert.throws(() => loadBrief({ style: { vocals: { gender: "童声" } } }), /style.vocals.gender/);
  assert.throws(() => loadBrief({ duration_seconds: "三分钟" }), /秒数/);
  assert.throws(() => loadBrief({ ratings: { hook: 6 } }), /ratings.hook/);
  assert.throws(() => loadBrief({ ratings: { hook: 0 } }), /ratings.hook/);
  // 目标时长的边界：120 和 300 秒在范围内，301 才超出
  const rangeIssue = (seconds) => loadBrief({ duration_seconds: seconds }).issues.some((issue) => issue.code === "duration-range");
  assert.equal(rangeIssue(120), false);
  assert.equal(rangeIssue(300), false);
  assert.equal(rangeIssue(301), true);
  const { issues } = loadBrief({ duration_seconds: 90, language: "th" });
  assert.equal(issues.some((issue) => issue.code === "duration-range"), true);
  assert.equal(issues.some((issue) => issue.code === "language"), true);
  assert.equal(issues.some((issue) => issue.code === "no-title"), true);
});

// ── 提示词 ──

test("prompts: Mureka 请求体——每次 1 首、注释去掉、时长只给 mureka-9.5", () => {
  const { brief, report } = ready();
  const { providers, notes } = buildPrompts({ brief, report });
  const mureka = providers.mureka;
  assert.equal(mureka.endpoint, "/v1/song/generate");
  assert.equal(mureka.async, true);
  assert.equal(mureka.body.n, 1);
  assert.equal(mureka.body.model, "mureka-9.5");
  assert.equal(mureka.body.duration, 170);
  assert.equal(mureka.body.gender, "male");
  assert.equal(mureka.body.lyrics.includes("#"), false);
  assert.equal(mureka.body.lyrics.startsWith("[Intro]\n[Verse]\n"), true);
  assert.equal(mureka.body.prompt.startsWith("mandopop, city pop"), true);
  assert.equal(mureka.body.prompt.includes("88 bpm"), true);

  const auto = buildPrompts({ brief: loadBrief({ ...GOOD_BRIEF, providers: { mureka: { model: "auto" } } }).brief, report });
  assert.equal("duration" in auto.providers.mureka.body, false);
  assert.equal(auto.notes.some((note) => note.message.includes("只有 mureka-9.5 支持 duration")), true);
  assert.equal(auto.providers.mureka.body.prompt.includes("about 165 seconds long"), true);
  assert.equal(notes.some((note) => note.message.includes("duration 参数传给 mureka-9.5")), true);
});

test("prompts: Mureka 的风格提示词超过 1024 字符时截短并提醒", () => {
  const loaded = loadBrief({ ...GOOD_BRIEF, style: { ...GOOD_BRIEF.style, genre: `x`.repeat(1500) } });
  const { providers, notes } = buildPrompts({ brief: loaded.brief, report: reportOf(GOOD_LYRICS) });
  assert.ok(providers.mureka.body.prompt.length <= 1024);
  assert.equal(notes.some((note) => note.message.includes("已截短")), true);
});

test("prompts: Google 的输入是「引导语 + 带序号的主歌」", () => {
  const { brief, report } = ready();
  const google = buildPrompts({ brief, report }).providers.google;
  assert.equal(google.body.model, "lyria-3.5");
  assert.equal(google.body.input.startsWith("创作一首mandopop"), true);
  assert.equal(google.body.input.includes("歌词一字不改"), true);
  assert.equal(google.body.input.includes("[Verse 1]\n") && google.body.input.includes("[Verse 2]\n"), true);
  assert.equal("response_format" in google.body, false);
  assert.equal(google.cost.includes("$0.08"), true);

  const wav = loadBrief({ ...GOOD_BRIEF, language: "en", providers: { google: { format: "wav" } } }).brief;
  const english = buildPrompts({ brief: wav, report: reportOf(GOOD_LYRICS) }).providers.google;
  assert.equal(english.body.input.startsWith("Create a mandopop"), true);
  assert.deepEqual(english.body.response_format, { type: "audio" });
  assert.equal(english.output, "wav");

  const exotic = buildPrompts({ brief: loadBrief({ ...GOOD_BRIEF, language: "th" }).brief, report: reportOf(GOOD_LYRICS) });
  assert.equal(exotic.providers.google.body.input.startsWith("Create a"), true);
  assert.equal(exotic.notes.some((note) => note.message.includes("用了英文")), true);

  const clip = buildPrompts({ brief: loadBrief({ ...GOOD_BRIEF, providers: { google: { model: "lyria-3-clip-preview" } } }).brief, report: reportOf(GOOD_LYRICS) });
  assert.equal(clip.providers.google.body.input.includes("[Verse"), false);
  assert.equal(clip.providers.google.body.input.includes("别怕天黑我陪你走"), true);
  assert.equal(clip.providers.google.cost.includes("$0.04"), true);
});

test("prompts: ElevenLabs music_v1 用 sections，music_v2_5 用 chunks", () => {
  const { brief, report } = ready();
  const v1 = buildPrompts({ brief, report }).providers.elevenlabs;
  assert.equal(v1.body.model_id, "music_v1");
  const plan = v1.body.composition_plan;
  assert.equal(plan.positive_global_styles[0], "mandopop");
  assert.deepEqual(plan.negative_global_styles, ["edm"]);
  assert.equal(plan.sections.length, 9);
  assert.equal(plan.sections[1].section_name, "Verse 1");
  assert.equal(plan.sections[0].lines.length, 0);
  assert.equal(plan.sections[4].duration_ms, 11600);
  for (const section of plan.sections) {
    assert.ok(section.duration_ms >= 3000 && section.duration_ms <= 120000);
    assert.ok(Array.isArray(section.positive_local_styles) && Array.isArray(section.negative_local_styles));
  }
  assert.equal(plan.sections[4].positive_local_styles.includes("full arrangement, layered backing vocals"), true);
  assert.equal(plan.sections[1].positive_local_styles.includes("full arrangement, layered backing vocals"), false);
  assert.equal(v1.cost.includes("$0.15/分钟"), true);

  // 只写了一个曲风标签：第一个块按文档建议补到 6 个，其余块保持原样
  const brief2 = loadBrief({ ...GOOD_BRIEF, providers: { elevenlabs: { model: "music_v2_5" } }, style: { genre: "pop" } }).brief;
  const v2 = buildPrompts({ brief: brief2, report: reportOf(GOOD_LYRICS) }).providers.elevenlabs;
  const chunks = v2.body.composition_plan.chunks;
  assert.equal(v2.body.model_id, "music_v2_5");
  assert.equal("sections" in v2.body.composition_plan, false);
  assert.equal(chunks.length, 9);
  assert.equal(chunks[0].positive_styles.length, 6);
  assert.ok(chunks[0].positive_styles.includes("great production quality"));
  assert.equal(chunks[1].positive_styles.length, 1);
  assert.deepEqual(chunks[1].negative_styles, []);
  assert.equal(chunks[1].text, "[Verse 1]\n晚风吹过便利店\n关东煮还冒着烟\n你说加班到十点\n我就站在路灯下面");
  assert.equal(chunks[0].text, "[Intro 1]\n{instrumental}");
  assert.equal(chunks[2].context_adherence, "high");
});

test("prompts: 超过 30 行的段落拆开，超过 200 字符的行报错", () => {
  const lines = Array.from({ length: 65 }, (_, i) => `第${i}行歌词`);
  const text = ["[Verse]", ...lines, "[Chorus]", "钩子句重复出现", "钩子句重复出现"].join("\n");
  const report = reportOf(text);
  const v1 = buildPrompts({ brief: loadBrief(GOOD_BRIEF).brief, report }).providers.elevenlabs;
  const sections = v1.body.composition_plan.sections;
  assert.deepEqual(sections.map((section) => section.lines.length), [30, 30, 5, 2]);
  assert.equal(sections[1].section_name, "Verse 1 part 2");
  assert.equal(sections[2].section_name, "Verse 1 part 3");

  const longLine = `甲`.repeat(201);
  assert.throws(() => buildPrompts({ brief: loadBrief(GOOD_BRIEF).brief, report: reportOf(`[Chorus]\n${longLine}\n`) }), /超过 ElevenLabs 每行 200 字符/);
  assert.throws(() => buildPrompts({ brief: loadBrief(GOOD_BRIEF).brief, report: reportOf("[Intro]\n\n[Outro]\n") }), /没有演唱段落/);
});

test("prompts: 纯音乐的三家请求体", () => {
  const brief = loadBrief({ ...GOOD_BRIEF, instrumental: true }).brief;
  const { providers } = buildPrompts({ brief, report: reportOf("") });
  assert.equal(providers.mureka.endpoint, "/v1/instrumental/generate");
  assert.equal("lyrics" in providers.mureka.body, false);
  assert.equal("gender" in providers.mureka.body, false);
  assert.equal(providers.mureka.body.duration, 170);
  assert.equal(providers.google.body.input.includes("纯音乐"), true);
  assert.equal(providers.elevenlabs.body.force_instrumental, true);
  assert.equal(providers.elevenlabs.body.music_length_ms, 170000);
  assert.equal("composition_plan" in providers.elevenlabs.body, false);
  assert.throws(() => buildPrompts({ brief: loadBrief({ instrumental: true }).brief, report: reportOf("") }), /曲风/);
  // ElevenLabs 纯音乐的时长夹在 3 秒到 10 分钟之间
  const lengthOf = (seconds) => buildPrompts({ brief: loadBrief({ ...GOOD_BRIEF, instrumental: true, duration_seconds: seconds }).brief, report: reportOf("") }).providers.elevenlabs.body.music_length_ms;
  assert.equal(lengthOf(2), 3000);
  assert.equal(lengthOf(3), 3000);
  assert.equal(lengthOf(20), 20000);
  assert.equal(lengthOf(800), 600000);
  assert.equal(lengthOf(60), 60000);
  assert.equal("music_length_ms" in buildPrompts({ brief: loadBrief({ ...GOOD_BRIEF, instrumental: true, duration_seconds: null }).brief, report: reportOf("") }).providers.elevenlabs.body, false);
});

// ── 切片 ──

const TAKE = { id: "t001", provider: "mureka", duration_ms: 186000, lyrics_sections: GOOD_SECTIONS() };
function GOOD_SECTIONS() {
  return [
    { section_type: "intro", start: 0, end: 9000, lines: [] },
    { section_type: "verse", start: 9000, end: 31000, lines: [{ start: 9000, end: 13500, text: "晚风吹过便利店" }, { start: 14000, end: 18500, text: "关东煮还冒着烟" }] },
    {
      section_type: "chorus",
      start: 56000,
      end: 81000,
      lines: [
        { start: 56000, end: 62000, text: "别怕天黑我陪你走" },
        { start: 62500, end: 68000, text: "便利店的灯替你留" },
        { start: 68500, end: 74000, text: "一碗热汤一句问候" },
        { start: 74500, end: 80500, text: "就是我能给的所有" },
      ],
    },
    { section_type: "chorus", start: 158000, end: 183000, lines: [{ start: 158000, end: 164000, text: "别怕天黑我陪你走" }] },
  ];
}

test("cuts: 每个目标长度围绕副歌给一个窗口，副歌前留 1 秒", () => {
  const plan = planCuts(TAKE);
  assert.deepEqual(
    plan.clips.map((clip) => [clip.length, clip.startMs, clip.endMs, clip.blind, clip.hasHook, clip.linesInside]),
    [[15, 55000, 70000, false, true, 3], [30, 55000, 85000, false, true, 4], [60, 55000, 115000, false, true, 4]],
  );
  assert.equal(plan.clips[0].includesTailWatermark, false);
  assert.equal(plan.tailWatermarkMs, 5000);
  assert.equal(plan.clips[0].reason.includes("副歌从 0:56.0 开始"), true);
  assert.equal(plan.subtitles.lrc.startsWith("[0:09.0]晚风吹过便利店\n"), true);
  assert.equal(plan.notes.some((note) => note.includes("5 秒音频标识")), true);
  const shifted = planCuts(TAKE, { leadInSeconds: 0 });
  assert.equal(shifted.clips[0].startMs, 56000);
  // 副歌离结尾太近时把窗口往前挪，保证切满目标长度且不出音频范围
  const late = planCuts({ ...TAKE, duration_ms: 70000 });
  assert.deepEqual([late.clips[0].startMs, late.clips[0].endMs, late.clips[0].includesTailWatermark], [55000, 70000, true]);
  // 副歌开始得很晚（离结尾 5 秒）：窗口往前挪到刚好切满 15 秒，不越过结尾
  const edge = planCuts({ ...TAKE, duration_ms: 70000, lyrics_sections: [{ section_type: "chorus", start: 65000, end: 70000, lines: [{ start: 65000, end: 69000, text: "别怕天黑我陪你走" }] }] });
  assert.deepEqual([edge.clips[0].startMs, edge.clips[0].endMs], [55000, 70000]);
});

test("cuts: 整首不超过目标长度就整首发布，并标出含尾部标识", () => {
  const plan = planCuts({ ...TAKE, duration_ms: 12000 }, { lengths: [15] });
  assert.deepEqual([plan.clips[0].startMs, plan.clips[0].endMs, plan.clips[0].includesTailWatermark], [0, 12000, true]);
});

test("cuts: 没有时间戳时盲切并说明，没有副歌标记时每段都是候选", () => {
  const blind = planCuts({ id: "t002", provider: "google", duration_ms: 180000 });
  assert.equal(blind.clips.every((clip) => clip.blind), true);
  assert.equal(blind.clips[0].startMs, 54000);
  assert.equal(blind.subtitles, null);
  assert.equal(blind.notes.some((note) => note.includes("逐句时间戳")), true);

  const single = planCuts({ ...TAKE, lyrics_sections: [{ section_type: "verse", start: 100000, end: 120000, lines: [{ start: 100000, end: 104000, text: "别怕天黑我陪你走" }] }] });
  assert.equal(single.clips[0].section.type, "verse");
  assert.equal(single.clips[0].hasHook, false);
  assert.equal(dominantHook(single.sections), "");
  assert.equal(single.notes.some((note) => note.includes("没有标出副歌")), true);

  // 同一句在时间戳里出现两遍才算钩子句
  const repeated = [
    { section_type: "verse", start: 100000, end: 120000, lines: [{ start: 100000, end: 104000, text: "别怕天黑我陪你走" }] },
    { section_type: "verse", start: 140000, end: 160000, lines: [{ start: 140000, end: 144000, text: "别怕，天黑我陪你走！" }] },
  ];
  assert.equal(dominantHook(normalizeSections(repeated)), "别怕天黑我陪你走");
  assert.equal(planCuts({ ...TAKE, lyrics_sections: repeated }).clips[0].hasHook, true);
});

test("cuts: 字幕格式——LRC 和 SRT", () => {
  const sections = normalizeSections(GOOD_SECTIONS());
  assert.equal(buildLrc(sections), "[0:09.0]晚风吹过便利店\n[0:14.0]关东煮还冒着烟\n[0:56.0]别怕天黑我陪你走\n[1:02.5]便利店的灯替你留\n[1:08.5]一碗热汤一句问候\n[1:14.5]就是我能给的所有\n[2:38.0]别怕天黑我陪你走\n");
  const srt = buildSrt(sections);
  assert.equal(srt.includes("1\n00:00:09,000 --> 00:00:13,500\n晚风吹过便利店\n"), true);
  assert.equal(srt.includes("7\n00:02:38,000 --> 00:02:44,000\n别怕天黑我陪你走\n"), true);
  // 没有结束时间的行：到下一行开始为止
  assert.equal(buildSrt([{ type: "verse", start: 0, end: 9000, lines: [{ start: 0, end: null, text: "甲" }, { start: 2000, end: 3000, text: "乙" }] }]).includes("00:00:00,000 --> 00:00:02,000"), true);
  assert.equal(dominantHook(sections), "别怕天黑我陪你走");
  // 认不出的时间戳被丢掉：起止不是数字、结束早于开始
  assert.equal(normalizeSections([{ section_type: "verse", start: "x", end: 5 }, { start: 9, end: 3 }]).length, 0);
});

// ── 评分与复盘 ──

test("score: 确定性部分 75 分 + 主观评分 25 分", () => {
  const { brief, report } = ready();
  const full = potentialScore({ report, brief, ratings: { hook: 5, title: 5, emotion: 5, style: 5 } });
  // 钩子只重复 2 遍：30 分里拿 27
  assert.equal(full.total, 92);
  assert.equal(full.complete, true);
  assert.equal(full.level, "A");
  assert.deepEqual(full.items.map((item) => [item.name, item.score, item.max]), [["钩子", 27, 30], ["结构", 15, 15], ["文本", 15, 15], ["与目标匹配", 10, 15], ["主观评分", 25, 25]]);
  // 各项都过了六成线：没有短板建议
  assert.equal(full.suggestions.length, 0);

  const partial = potentialScore({ report, brief, ratings: { hook: 4 } });
  assert.equal(partial.complete, false);
  assert.equal(partial.items.at(-1).score, 5);
  assert.equal(partial.suggestions.some((line) => line.includes("主观评分")), true);

  const short = potentialScore({ report: reportOf("[Verse]\n很短的上句\n[Chorus]\n很短的下句\n"), brief: loadBrief({ use: "streaming" }).brief, ratings: {} });
  assert.equal(short.items[0].score, 0);
  assert.equal(short.items[1].score, 6);
  assert.equal(short.items[2].score, 13.5);
  assert.equal(short.items[3].score, 13);
  assert.equal(short.total, 32.5);
});

test("score: 纯音乐只有两项", () => {
  const result = potentialScore({ report: reportOf("[Intro]\n\n[Instrumental]\n\n[Outro]\n"), brief: loadBrief({ instrumental: true, duration_seconds: 150, style: { genre: "ambient" } }).brief, ratings: { style: 5 } });
  assert.deepEqual(result.items.map((item) => item.name), ["与目标匹配", "主观评分"]);
  assert.equal(result.items[0].score, 30);
  assert.equal(result.items[1].max, 70);
  assert.equal(result.items[1].score, 17.5);
  assert.equal(result.total, 47.5);
});

test("metrics: 读入 CSV 或 JSON，认得「万」「k」", () => {
  assert.equal(parseCount("1.2万"), 12000);
  assert.equal(parseCount("3k"), 3000);
  assert.equal(parseCount("12,000"), 12000);
  assert.equal(parseCount("2亿"), 2e8);
  assert.ok(Number.isNaN(parseCount("很多")));
  assert.ok(Number.isNaN(parseCount(undefined)));

  const csv = "post_id,platform,clip_length,posted_at,views,completions,likes,comments,saves,shares,follows,take_id\np1,抖音,15,2026-12-10,10000,4200,300,20,80,40,10,\np2,抖音,30,2026-12-11,1.2万,3600,200,10,30,90,8,t001\n";
  const { rows, errors } = parseMetrics(csv);
  assert.deepEqual(errors, []);
  assert.equal(rows.length, 2);
  assert.equal(rows[1].views, 12000);
  assert.equal(rows[1].take_id, "t001");
  assert.equal(rows[0].take_id, "");
  assert.equal(rows[0].follows, 10);

  const json = parseMetrics(JSON.stringify([{ post_id: "j1", platform: "x", clip_length: "15", views: "100", completions: 50, likes: 5, comments: 0, saves: 0, shares: 0, follows: 0 }]));
  assert.equal(json.rows[0].clip_length, 15);
  assert.deepEqual(json.errors, []);

  assert.equal(parseMetrics("").errors[0], "数据文件是空的。");
  assert.ok(parseMetrics("a,b\n1,2").errors[0].includes("表头缺这些列"));
  assert.ok(parseMetrics("{bad").errors[0].includes("JSON 解析失败"));
  assert.ok(parseMetrics('{"a":1}').errors[0].includes("JSON 应该是数组"));
  const bad = parseMetrics(csv.replace("1.2万", "很多"));
  assert.equal(bad.errors.some((error) => error.includes("不是数字")), true);
  assert.ok(Number.isNaN(bad.rows[1].views));
  const missing = parseMetrics("post_id,platform,clip_length,posted_at,views,completions,likes,comments,saves,shares,follows\np1\n");
  assert.equal(missing.errors[0].includes("只有 1 列"), true);
  // 制表符分隔也认
  assert.equal(parseMetrics(csv.replaceAll(",", "\t")).rows[0].views, 10000);
});

test("metrics: 比率、基线和规则式的建议", () => {
  const { rows } = parseMetrics("post_id,platform,clip_length,posted_at,views,completions,likes,comments,saves,shares,follows\np1,douyin,15,2026-12-10,10000,4200,300,20,80,40,10\np2,douyin,30,2026-12-11,12000,3600,200,10,30,90,8\np3,shipinhao,60,2026-12-12,8000,5000,150,30,200,60,25\n");
  const result = analyzeMetrics(rows);
  assert.equal(result.count, 3);
  assert.equal(result.rows[0].completion, 0.42);
  assert.equal(result.rows[0].engagement, 0.044);
  assert.equal(result.baseline.completion, 0.42);
  assert.equal(result.baseline.engagement, 0.044);
  assert.deepEqual(result.byEngagement, ["p3", "p1", "p2"]);
  assert.equal(result.bestLength, 60);
  assert.deepEqual(result.byLength.map((item) => [item.length, item.posts]), [[15, 1], [30, 1], [60, 1]]);
  assert.equal(result.suggestions.some((line) => line.startsWith("p2 没留住人")), true);
  assert.equal(result.suggestions.some((line) => line.includes("60 秒切片")), true);
  assert.equal(result.insights.some((line) => line.includes("样本太少")), false);

  const few = analyzeMetrics(rows.slice(0, 2));
  assert.equal(few.baseline, null);
  assert.equal(few.insights.some((line) => line.includes("样本太少")), true);
  assert.equal(few.suggestions.some((line) => line.includes("换一个长度对照")), false);

  const single = analyzeMetrics([rows[0]]);
  assert.equal(single.suggestions.some((line) => line.includes("只发过 15 秒")), true);
  assert.throws(() => analyzeMetrics([]), /没有可分析的数据行/);
  assert.throws(() => analyzeMetrics([{ ...rows[0], views: 0 }]), /播放量都是 0/);
  // 转发和收藏突出时给出对应建议
  const shared = analyzeMetrics([
    { ...rows[0], post_id: "s1", shares: 900, saves: 50 },
    { ...rows[1], post_id: "s2", saves: 900, shares: 20 },
    { ...rows[2], post_id: "s3", shares: 20, saves: 20 },
  ]);
  assert.equal(shared.suggestions.some((line) => line.includes("s1 转发突出")), true);
  assert.equal(shared.suggestions.some((line) => line.includes("s2 收藏突出")), true);
});

// ── 项目状态 ──

test("state: 建档、模板不能标记完成、音频丢失的 take 不能让「生成」过关", async () => {
  const root = await temp();
  const dir = join(root, "ai-music", "song");
  await assert.rejects(initProject(dir, {}), /歌名/);
  const { data } = await initProject(dir, { title: "歌名" });
  assert.equal(data.stages.lyrics.status, "pending");
  for (const file of ["project.json", "brief.json", "brief.md", "lyrics.md"]) assert.equal(existsSync(join(dir, file)), true, file);
  await assert.rejects(initProject(dir, { title: "再来" }), /已经存在/);
  await assert.rejects(loadProject(root), /project.json/);

  await assert.rejects(markDone(dir, "brief"), /brief.json 还是模板/);
  await assert.rejects(markDone(dir, "lyrics"), /lyrics.md 还是模板/);
  await assert.rejects(markDone(dir, "nope"), /没有这个阶段/);
  await assert.rejects(markDone(dir, "generate"), /至少一条生成结果/);

  await writeFile(join(dir, "brief.json"), JSON.stringify({ ...GOOD_BRIEF, audience: "有人" }));
  await writeFile(join(dir, "lyrics.md"), GOOD_LYRICS);
  await markDone(dir, "brief");
  await markDone(dir, "lyrics");
  await writeFile(join(dir, "takes", "t001.json"), JSON.stringify({ id: "t001", file: "t001.mp3" }));
  await assert.rejects(markDone(dir, "generate"), /音频文件/);
  const skipped = await markDone(dir, "generate", { allowMissing: true, note: "等用户在网页端生成" });
  assert.equal(skipped.skipped.length, 1);
  assert.equal((await loadProject(dir)).stages.generate.note, "等用户在网页端生成");

  const source = join(root, "take.wav");
  await writeFile(source, wavBytes({ seconds: 2 }));
  const first = await registerTake(dir, { file: source, provider: "google", model: "lyria-3.5", durationMs: 2000, lyricsSections: GOOD_SECTIONS() });
  const second = await registerTake(dir, { file: source, provider: "mureka" });
  assert.equal(first.id, "t002");
  assert.equal(first.file, "t002.wav");
  assert.equal(second.id, "t003");
  assert.equal(existsSync(join(dir, "takes", "t002.wav")), true);
  assert.equal((await findTake(dir, "t002")).path.endsWith("t002.wav"), true);
  await assert.rejects(findTake(dir, "t001"), /不见了/);
  await assert.rejects(findTake(dir, "t009"), /找不到这条 take/);
  await assert.rejects(findTake(dir, "../x"), /t001 这样/);
  await assert.rejects(registerTake(dir, { file: join(root, "nope.wav") }), /找不到音频文件/);
  const takes = await listTakes(dir);
  assert.deepEqual(takes.map((take) => take.id), ["t001", "t002", "t003"]);
  assert.deepEqual(takes.map((take) => take.fileExists), [false, true, true]);

  await markDone(dir, "generate");
  await writeFile(join(dir, "review.md"), "# 审听\n");
  await markDone(dir, "review");
  // 复盘阶段要两份产物：只有数据表、没有复盘文档时不能标记完成
  await writeFile(join(dir, "metrics.csv"), "post_id,platform\n");
  await assert.rejects(markDone(dir, "metrics"), /review-data\.md/);
  await writeFile(join(dir, "review-data.md"), "# 复盘\n");
  await markDone(dir, "metrics");
  const stale = await reopen(dir, "lyrics");
  assert.deepEqual(stale, ["generate", "review", "metrics"]);
  const status = await projectStatus(dir);
  assert.equal(status.includes("↻ 生成（generate）　需重做"), true);
  assert.equal(status.includes("注意：有 take 的音频文件不见了"), true);
  assert.equal(status.includes("下一步：歌词（lyrics）"), true);
});

// ── 命令行端到端 ──

test("cli: 帮助、未知命令、缺文件", async () => {
  const ws = await workspace();
  try {
    const help = cli(["--help"], ws.dir);
    for (const command of ["doctor", "init", "status", "done", "reopen", "lyric-check", "prompt-build", "take-add", "probe", "cut-plan", "clip", "score", "metrics"]) {
      assert.equal(help.out.split("\n").some((line) => line.trim().startsWith(command)), true, command);
    }
    assert.equal(cli(["no-such-command"], ws.dir).code, 2);
    assert.equal(cli(["status", "ai-music/none"], ws.dir).code, 2);
    assert.equal(cli(["lyric-check"], ws.dir).err.includes("缺少歌词文件"), true);
    assert.equal(cli(["prompt-build", "ai-music/none"], ws.dir).code, 2);
    assert.equal(cli(["done"], ws.dir).code, 2);
    assert.equal(cli(["init", "ai-music/x"], ws.dir).err.includes("歌名"), true);
    const doctor = cli(["doctor"], ws.dir);
    assert.equal(doctor.code, 0);
    assert.equal(doctor.out.includes("Node "), true);
  } finally {
    await ws.clean();
  }
});

test("cli: 立项 → 歌词体检 → 提示词 → 登记 take → 切片方案 → 评分 → 复盘", async () => {
  const ws = await workspace();
  try {
    const project = "ai-music/late-night-store";
    const run = (args) => cli(args, ws.dir);
    assert.equal(run(["init", project, "--title", "晚风吹过便利店", "--language", "zh"]).code, 0);
    assert.equal(run(["done", project, "brief"]).code, 2);
    // 建档后只有模板：填上歌词和立项（主观评分也填满，估分才完整，见 score 的单元测试）
    await writeFile(join(ws.dir, project, "lyrics.md"), GOOD_LYRICS);
    await writeFile(join(ws.dir, project, "brief.json"), JSON.stringify({ ...GOOD_BRIEF, ratings: { hook: 5, title: 5, emotion: 5, style: 5 } }, null, 2));

    const good = run(["lyric-check", `${project}/lyrics.md`, "--json"]);
    assert.equal(good.code, 0, good.err);
    assert.equal(good.out.includes("钩子句（重复 2 次）"), true);
    const lyricReport = JSON.parse(await readFile(join(ws.dir, project, "lyric-report.json"), "utf8"));
    assert.equal(lyricReport.ok, true);
    assert.equal(lyricReport.parsed, undefined);
    assert.equal(lyricReport.hook.count, 2);

    await writeFile(join(ws.dir, project, "bad-lyrics.md"), "[Verse]\n这里 XXX 以后再写\n");
    const failing = run(["lyric-check", `${project}/bad-lyrics.md`]);
    assert.equal(failing.code, 1);
    assert.equal(failing.out.includes("[error]"), true);

    assert.equal(run(["done", project, "lyrics"]).code, 0);
    assert.equal(run(["done", project, "review"]).code, 2);
    const build = run(["prompt-build", project]);
    assert.equal(build.code, 0, build.err);
    const prompts = JSON.parse(await readFile(join(ws.dir, project, "prompts.json"), "utf8"));
    assert.deepEqual(Object.keys(prompts.providers).sort(), ["elevenlabs", "google", "mureka"]);
    assert.equal(prompts.providers.mureka.body.n, 1);
    assert.equal(run(["prompt-build", project, "--provider", "nope"]).code, 2);
    assert.equal(run(["done", project, "prompts"]).code, 0);
    assert.equal(run(["done", project, "brief"]).code, 0);

    const source = join(ws.dir, "source.wav");
    await writeFile(source, wavBytes({ seconds: 3 }));
    const sectionsFile = join(ws.dir, "sections.json");
    await writeFile(sectionsFile, JSON.stringify({ choices: [{ lyrics_sections: GOOD_SECTIONS() }] }));
    const add = run(["take-add", project, "--file", "source.wav", "--provider", "mureka", "--model", "mureka-9.5", "--sections", "sections.json", "--duration-sec", "186", "--hook", "别怕天黑我陪你走"]);
    assert.equal(add.code, 0, add.err);
    assert.equal(add.out.includes("已登记 t001"), true);
    assert.equal(run(["take-add", project, "--file", "nope.wav"]).code, 2);
    const take = JSON.parse(await readFile(join(ws.dir, project, "takes", "t001.json"), "utf8"));
    assert.equal(take.duration_ms, 186000);
    assert.equal(take.lyrics_sections.length, 4);
    assert.equal(take.hook_text, "别怕天黑我陪你走");
    assert.equal(take.provider, "mureka");

    assert.equal(run(["done", project, "generate"]).code, 0);
    const cut = run(["cut-plan", project, "--take", "t001", "--lengths", "15,30"]);
    assert.equal(cut.code, 0, cut.err);
    assert.equal(cut.out.includes("15 秒　推荐　0:55.0 → 1:10.0"), true);
    const plan = JSON.parse(await readFile(join(ws.dir, project, "cut-plan.json"), "utf8"));
    assert.equal(plan.clips.length, 2);
    assert.equal(existsSync(join(ws.dir, project, "clips", "t001-lyrics.lrc")), true);
    assert.equal(existsSync(join(ws.dir, project, "clips", "t001-lyrics.srt")), true);
    assert.equal(run(["cut-plan", project, "--take", "t001", "--lengths", "2,15"]).code, 2);

    const dry = run(["clip", project, "--take", "t001", "--length", "15", "--dry-run"]);
    assert.equal(dry.code, 0, dry.err);
    assert.equal(dry.out.includes("--dry-run"), true);
    assert.equal(existsSync(join(ws.dir, project, "clips", "t001-15s-0550.mp3")), false);

    const score = run(["score", project, "--json"]);
    assert.equal(score.code, 0, score.err);
    assert.equal(score.out.includes("估分"), true);
    assert.equal(JSON.parse(await readFile(join(ws.dir, project, "score.json"), "utf8")).total, 92);

    await writeFile(join(ws.dir, "metrics.csv"), "post_id,platform,clip_length,posted_at,views,completions,likes,comments,saves,shares,follows\np1,douyin,15,2026-12-10,10000,4200,300,20,80,40,10\np2,douyin,30,2026-12-11,1.2万,3600,200,10,30,90,8\np3,shipinhao,60,2026-12-12,8000,5000,150,30,200,60,25\n");
    const metrics = run(["metrics", project, "--file", "metrics.csv"]);
    assert.equal(metrics.code, 0, metrics.err);
    assert.equal(metrics.out.includes("62.5%"), true);
    assert.equal(metrics.out.includes("p2 没留住人"), true);
    assert.equal(run(["metrics", project, "--file", "metrics.csv", "--json"]).code, 0);
    assert.equal(existsSync(join(ws.dir, project, "metrics-report.json")), true);
    assert.equal(run(["metrics", project, "--file", "nope.csv"]).code, 2);

    const status = run(["status", project]);
    assert.equal(status.out.includes("✓ 立项（brief）"), true);
    assert.equal(status.out.includes("下一步：审听（review）"), true);
    const reopened = run(["reopen", project, "lyrics"]);
    assert.equal(reopened.out.includes("需要重做：prompts、generate"), true);
  } finally {
    await ws.clean();
  }
});

test("cli: 有 ffmpeg 时用真实音频走 probe 和 clip", { skip: FFMPEG ? false : "本机没有 ffmpeg" }, async () => {
  const ws = await workspace();
  try {
    const project = "ai-music/tone";
    cli(["init", project, "--title", "Tone"], ws.dir);
    const source = join(ws.dir, "tone.wav");
    makeAudio(source, { seconds: 30, silence: 2, format: "wav" });
    const add = cli(["take-add", project, "--file", "tone.wav", "--provider", "mureka", "--duration-sec", "32", "--sections", "sections.json"], ws.dir);
    // sections.json 不存在：应该报错，而不是悄悄登记一条没有时间戳的 take
    assert.equal(add.code, 2);
    await writeFile(join(ws.dir, "sections.json"), JSON.stringify([{ section_type: "chorus", start: 10000, end: 25000, lines: [{ start: 10000, end: 14000, text: "钩子句" }] }]));
    assert.equal(cli(["take-add", project, "--file", "tone.wav", "--provider", "mureka", "--sections", "sections.json"], ws.dir).code, 0);
    const take = JSON.parse(await readFile(join(ws.dir, project, "takes", "t001.json"), "utf8"));
    assert.ok(Math.abs(take.duration_ms - 32000) < 300, `probe 出的时长 ${take.duration_ms}`);
    assert.equal(take.sample_rate, 44100);

    const probe = cli(["probe", `${project}/takes/t001.wav`, "--json"], ws.dir);
    assert.equal(probe.code, 0, probe.err);
    assert.equal(probe.out.includes("44100 Hz"), true);
    assert.equal(probe.out.includes("开头静音 2 秒"), true);
    assert.equal(probe.out.includes("结尾静音 0 秒"), true);
    assert.equal(probe.out.includes("偏低"), true);
    assert.equal(probe.out.includes("开头有 2 秒静音"), true);
    assert.equal(probe.out.includes("真峰值"), true);
    assert.equal(probe.out.includes("超过 -1 dBTP"), false);
    const probed = JSON.parse(await readFile(join(ws.dir, project, "takes", "t001.wav.probe.json"), "utf8"));
    assert.ok(Math.abs(probed.durationMs - 32000) < 300);
    assert.ok(probed.lufs < -20 && probed.lufs > -40, `响度 ${probed.lufs}`);
    assert.ok(Math.abs(probed.truePeakDb - -26) < 1.5, `真峰值 ${probed.truePeakDb}`);
    assert.equal(cli(["probe", "nope.wav"], ws.dir).code, 2);

    assert.equal(cli(["cut-plan", project, "--take", "t001"], ws.dir).code, 0);
    const clip = cli(["clip", project, "--take", "t001", "--length", "15"], ws.dir);
    assert.equal(clip.code, 0, clip.err);
    const clipFile = join(ws.dir, project, "clips", "t001-15s-0090.mp3");
    assert.equal(existsSync(clipFile), true);
    const clipProbe = await readFile(clipFile);
    assert.equal(clipProbe.subarray(0, 3).toString("latin1"), "ID3");
    const second = cli(["probe", `${project}/clips/t001-15s-0090.mp3`], ws.dir);
    assert.equal(second.code, 0, second.err);
    assert.equal(second.out.includes("时长 0:15"), true);
    assert.equal(second.out.includes("193 kbps"), true);
    assert.equal(second.out.includes("开头静音 0 秒"), true);

    // 首尾有淡入淡出：开头 60 毫秒和最后 0.35 秒的音量明显小于中段
    const pcm = spawnSync("ffmpeg", ["-v", "error", "-i", clipFile, "-f", "s16le", "-ac", "1", "-ar", "8000", "-"], { maxBuffer: 1 << 24 });
    assert.equal(pcm.status, 0, pcm.stderr?.toString());
    const samples = new Int16Array(pcm.stdout.buffer, pcm.stdout.byteOffset, pcm.stdout.byteLength >> 1);
    const rms = (fromSec, toSec) => {
      let sum = 0;
      for (let i = Math.round(fromSec * 8000); i < Math.round(toSec * 8000); i += 1) sum += samples[i] ** 2;
      return Math.sqrt(sum / (Math.round(toSec * 8000) - Math.round(fromSec * 8000)));
    };
    const middle = rms(3, 4);
    assert.ok(middle > 500, `中段的音量 ${middle}`);
    assert.ok(rms(0, 0.06) < middle * 0.5, `开头的音量 ${rms(0, 0.06)} 应小于中段的一半`);
    assert.ok(rms(14.75, 15) < middle * 0.5, `结尾的音量 ${rms(14.75, 15)} 应小于中段的一半`);
    // 文件注释里写明这是 AI 生成歌曲的片段
    const tags = JSON.parse(spawnSync("ffprobe", ["-v", "error", "-show_format", "-of", "json", clipFile], { encoding: "utf8" }).stdout).format.tags;
    assert.ok(tags.comment.includes("AI-generated"), tags.comment);
    assert.ok(tags.comment.includes("mureka"));

    // 很响的音频：提示响度偏高和真峰值超标（源信号振幅是满幅的 1/8，放大 8 倍就是满幅）
    makeAudio(join(ws.dir, "loud.mp3"), { seconds: 6, gain: 8 });
    const loud = cli(["probe", "loud.mp3"], ws.dir);
    assert.equal(loud.code, 0, loud.err);
    assert.equal(loud.out.includes("偏高"), true, loud.out);
    assert.equal(loud.out.includes("超过 -1 dBTP"), true, loud.out);
    assert.equal(loud.out.includes("偏低"), false);
    assert.equal(cli(["clip", project, "--take", "t001", "--length", "15", "--start", "90"], ws.dir).code, 2);
    assert.equal(cli(["clip", project, "--take", "t001", "--length", "abc"], ws.dir).code, 2);
    const files = await readdir(join(ws.dir, project, "clips"));
    assert.deepEqual(files.filter((name) => name.endsWith(".mp3")), ["t001-15s-0090.mp3"]);
  } finally {
    await ws.clean();
  }
});
