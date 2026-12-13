import assert from "node:assert/strict";
import test from "node:test";
import { LEVEL_LABEL, auditArticle, overlapAnalysis, renderAuditMarkdown } from "../skills/wechat-article-studio/scripts/lib/audit.mjs";
import { loadLibrary } from "../skills/wechat-article-studio/scripts/lib/features.mjs";
import { fixture } from "./helpers.mjs";

const lib = loadLibrary();
const clean = fixture("article-clean.md");
const ai = fixture("article-ai.md");
const audit = (markdown, options = {}) => auditArticle({ markdown, lib, ...options });

test("干净的稿子通过机审", () => {
  const report = audit(clean, { type: "emotion" });
  assert.equal(report.verdict, "pass");
  assert.equal(report.title.text, "下班后的2小时，决定你5年后的样子");
  assert.ok(report.score >= 85, `score ${report.score}`);
  assert.ok(report.metrics.words >= 1200, `words ${report.metrics.words}`);
  assert.equal(report.metrics.images, 1);
  assert.equal(report.metrics.headings, 5);
  assert.ok(report.metrics.longParas.length === 0);
  assert.ok(report.structure.hooks.includes("scene") || report.structure.hooks.includes("conflict"));
  assert.equal(report.structure.interaction, true);
  assert.equal(report.title.risks.length, 0);
  assert.equal(report.norm.key, "emotion");
  assert.equal(report.norm.label, "观点 / 情感");
});

test("AI 味稿被判需修改，并列出诱导分享、标题党、绝对化用语和 AI 套话", () => {
  const report = audit(ai, { type: "emotion" });
  assert.equal(report.verdict, "revise");
  assert.ok(report.score < 50, `score ${report.score}`);
  const kinds = report.hits.map((group) => group.kind);
  for (const id of ["induce", "clickbait", "absolute", "ai"]) assert.ok(kinds.includes(id), id);
  const induce = report.hits.find((group) => group.kind === "induce");
  assert.equal(induce.level, "block");
  assert.equal(induce.count, 2);
  assert.ok(induce.samples.some((sample) => sample.word === "集赞"));
  assert.ok(report.hits.some((group) => group.kind === "absolute" && group.samples.some((sample) => sample.where === "标题" && sample.word === "最好")));
  assert.ok(report.hits[0].level === "block");
});

test("标题里的风险项报告在「标题」位置", () => {
  const report = audit(ai);
  assert.deepEqual(
    report.title.risks.map((risk) => risk.id).sort(),
    ["absolute", "clickbait"],
  );
  const titleHits = report.hits.filter((group) => group.samples.some((sample) => sample.where === "标题"));
  assert.ok(titleHits.length >= 2);
  assert.ok(titleHits.every((group) => group.level === "high"));
});

test("正文里的绝对化用语按 medium 提示", () => {
  const report = audit("# 一个普通的标题\n\n这是全网唯一的办法，别的地方找不到。\n");
  const absolute = report.hits.find((group) => group.kind === "absolute");
  assert.equal(absolute.level, "medium");
  assert.equal(absolute.samples[0].where, "第 1 段");
  assert.equal(report.title.risks.length, 0);
});

test("没有标题时提示；--title 可以指定标题", () => {
  assert.ok(audit("只有正文，没有标题。").checks.some((check) => check.id === "title" && check.level === "medium"));
  assert.equal(audit("只有正文，没有标题。", { title: "3. 《一个指定的标题》" }).title.text, "一个指定的标题");
});

test("事实性断言单独列出，不计分", () => {
  const report = audit(ai, { type: "emotion" });
  assert.ok(report.claims.length > 0);
  assert.ok(report.claims.some((claim) => claim.text.includes("研究表明")));
  assert.ok(report.checks.some((check) => check.id === "claims" && check.level === "info"));
  assert.ok(report.claims.every((claim) => /^第 \d+ 段$/u.test(claim.where)));
});

test("篇幅、长段落、小标题数量、开头结尾都会对照基准提示", () => {
  const report = audit(`# 标题\n\n${"很".repeat(200)}。\n`, { type: "howto" });
  const flagged = report.checks.filter((check) => check.level !== "ok" && check.level !== "info").map((check) => check.id);
  for (const id of ["words", "para", "headings", "hook", "ending", "golden"]) assert.ok(flagged.includes(id), id);
  assert.equal(report.metrics.longParas.length, 1);
  assert.equal(report.metrics.maxPara, 201);
  assert.equal(report.metrics.paragraphs, 1);
});

test("长句偏多会被提示", () => {
  const longSentence = `${"他每天都要花很多时间处理各种各样的琐碎事务并且还要参加数量不少的会议".repeat(2)}。`;
  const report = audit(`# 标题\n\n${longSentence.repeat(3).replace(/。$/u, "")}。\n\n你有什么想法？欢迎留言聊聊。\n`, { type: "emotion" });
  assert.ok(report.checks.some((check) => check.id === "sentences" && check.level === "medium"));
});

test("--type 不认识时回落到通用基准", () => {
  assert.equal(audit(clean, { type: "nope" }).norm.key, "default");
  assert.equal(audit(clean).norm.key, "default");
  assert.equal(audit(clean, { type: "howto" }).norm.key, "howto");
});

test("重合度：原样照抄判高风险，完全不同的文字判正常", () => {
  const source = "今天天气很好我们一起去公园散步顺便买了两杯咖啡坐在湖边聊了一个下午的近况和这些年的变化".repeat(3);
  const same = overlapAnalysis(source, source);
  assert.ok(same.percent >= 90);
  assert.equal(same.level, "high");
  assert.ok(same.runs.length > 0 && same.runs[0].length >= 10);
  const different = overlapAnalysis("完全不同的另外一段文字，讲的是别的事情，和原文没有任何关系。", source);
  assert.equal(different.level, null);
  assert.equal(different.percent, 0);
  const short = overlapAnalysis("太短", source);
  assert.equal(short.level, null);
  assert.match(short.note, /太短/u);
});

test("重合度只算一部分照抄的情况", () => {
  const source = "下班后的两个小时才真正属于自己可以读书可以运动也可以什么都不做只是发呆".repeat(2);
  const rewrite = `完全重写的开头，表达方式和原文不一样。${source.slice(0, 30)}又是一句全新的话，和原文没有任何重复。`;
  const result = overlapAnalysis(rewrite, source);
  assert.ok(result.percent > 0 && result.percent < 80);
  assert.ok(result.runs.some((run) => run.text.length >= 10));
});

test("--against 会把重合度写进报告", () => {
  const report = audit(clean, { type: "emotion", against: clean });
  assert.equal(report.overlap.level, "high");
  assert.ok(report.checks.some((check) => check.id === "overlap" && check.level === "high"));
  assert.equal(audit(clean, { type: "emotion" }).overlap, null);
});

test("机审报告 Markdown 包含结论、命中表和基础指标", () => {
  const markdown = renderAuditMarkdown(audit(ai, { type: "emotion" }));
  assert.match(markdown, /# 机审报告｜震惊！这才是最好的时间管理方法/u);
  assert.match(markdown, /需修改/u);
  assert.match(markdown, /\| 级别 \| 问题 \| 位置与命中 \| 上下文 \| 建议 \|/u);
  assert.ok(markdown.includes(LEVEL_LABEL.block));
  assert.match(markdown, /## 基础指标/u);
  assert.match(markdown, /需核实出处的事实性断言/u);
  assert.match(renderAuditMarkdown(audit(clean, { type: "emotion" })), /通过机审/u);
});
