// 质检规则：示例要零错误，故意写错的地方要被抓到，报错要指明位置
import { test } from "node:test";
import assert from "node:assert/strict";
import { lint } from "../skills/k12-courseware-studio/scripts/lib/lint.mjs";
import { EXAMPLE, json } from "./helpers.mjs";

const clone = (o) => JSON.parse(JSON.stringify(o));
const example = () => ({ design: json(`${EXAMPLE}/design.json`), spec: json(`${EXAMPLE}/slides.json`), baseDir: EXAMPLE });
const has = (list, re) => list.some((m) => re.test(m));

test("示例课时零错误", () => {
  const r = lint(example());
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.notes, [], "示例也应该是干净的，不给使用者留下未处理的建议");
  assert.deepEqual(r.verify, [], "示例的课标已核对，不该再提醒");
});

test("各环节时间加起来必须等于课时长度", () => {
  const c = example();
  c.design.procedures[0].minutes = 3;
  const r = lint(c);
  assert.ok(has(r.errors, /时间合计 43 分钟.*45 分钟/), r.errors.join("\n"));
});

test("课时长度要是 20 到 120 的整数分钟", () => {
  const c = example();
  c.design.meta.periodMinutes = "两课时";
  assert.ok(has(lint(c).errors, /periodMinutes/));
});

test("环节少于 3 个、教师活动为空都是错误", () => {
  const c = example();
  c.design.procedures = c.design.procedures.slice(0, 2);
  c.design.procedures[0].teacher = [];
  const e = lint(c).errors;
  assert.ok(has(e, /procedures.*至少 3 个/), e.join("\n"));
  assert.ok(has(e, /procedures\[0\]：teacher/), e.join("\n"));
});

test("作业题没有答案会报错，并指明是第几题", () => {
  const c = example();
  delete c.design.homework.sections[0].items[2].answer;
  c.design.homework.sections[1].items[0].options = ["甲", "乙"];
  const e = lint(c).errors;
  assert.ok(has(e, /第 3 题.*没有 answer/), e.join("\n"));
  assert.ok(has(e, /第 4 题.*answer 写选项字母/), e.join("\n"));
});

test("目标没有评价证据、重点难点缺失是建议而不是错误", () => {
  const c = example();
  delete c.design.objectives[0].evidence;
  c.design.keyPoints = [];
  const r = lint(c);
  assert.deepEqual(r.errors, []);
  assert.ok(has(r.notes, /objectives\[0\].*evidence/));
  assert.ok(has(r.notes, /keyPoints/));
});

test("课标没核对、页面带 verify 时，进入需核对清单", () => {
  const c = example();
  c.design.standards.verified = false;
  c.spec.slides[2].verify = "课文引文请对照课本";
  const r = lint(c);
  const v = r.verify.join("\n");
  assert.match(v, /课标内容要求/);
  assert.match(v, /课件第 3 页：课文引文请对照课本/);
});

test("phase 超出环节范围会报错", () => {
  const c = example();
  c.spec.slides[1].phase = 9;
  assert.ok(has(lint(c).errors, /slides\[1\].*phase 要是 1 到 6/));
});

test("提问块必须独占一页，必须有答案", () => {
  const c = example();
  const slide = c.spec.slides[8];
  slide.blocks.push({ type: "text", paras: ["多出来的"] });
  delete slide.blocks[0].answer;
  const e = lint(c).errors;
  assert.ok(has(e, /要独占一页/), e.join("\n"));
  assert.ok(has(e, /question 没有 answer/), e.join("\n"));
});

test("块类型拼错、示意图缺画布、元素类型不认识都会报错并列出可用值", () => {
  let c = example();
  c.spec.slides[1].blocks[0].type = "imag";
  const e1 = lint(c).errors.join("\n");
  assert.match(e1, /type"imag"不认识/);
  assert.match(e1, /bullets、text、table/);
  c = example();
  c.spec.slides[2].blocks = [{ type: "diagram", elements: [{ kind: "blob" }] }];
  const e2 = lint(c).errors.join("\n");
  assert.match(e2, /diagram 要有 canvas/);
  assert.match(e2, /kind"blob"不认识/);
});

test("图片文件不存在会报错", () => {
  const c = example();
  c.spec.slides[1].blocks[0].path = "assets/missing.jpg";
  assert.ok(has(lint(c).errors, /找不到图片 assets\/missing\.jpg/));
});

test("缺少讲稿、单页字数超限是建议", () => {
  const c = example();
  delete c.spec.slides[2].notes;
  c.spec.slides[2].blocks.push({ type: "text", paras: ["很长的一段说明文字".repeat(30)] });
  const n = lint(c).notes.join("\n");
  assert.match(n, /第 3 页没有讲稿/);
  assert.match(n, /约 \d+ 个字，超过初中的建议上限 170 字/);
});

test("只要课件时教学设计可以最简：缺项不报错也不提醒，课件相关的问题仍是错误", () => {
  const c = example();
  c.design = { meta: c.design.meta, procedures: c.design.procedures.map(({ phase, minutes }) => ({ phase, minutes })) };
  c.spec.slides[8].blocks[0].answer = "";
  const r = lint({ ...c, only: ["slides"] });
  assert.ok(!has(r.notes, /teacher|objectives/), "从简的设计不该被提醒补教师活动和目标");
  assert.deepEqual(r.errors.filter((m) => !/question 没有 answer/.test(m)), []);
  assert.ok(has(r.errors, /question 没有 answer/));
});

test("只生成文档时不查课件，可以没有 slides.json", () => {
  const c = example();
  c.spec = {};
  const r = lint({ ...c, only: ["lesson-plan"], checkSlides: false });
  assert.deepEqual(r.errors, []);
  assert.deepEqual(lint({ ...c, only: ["lesson-plan"] }).errors.filter((m) => /slides 不能为空/.test(m)).length, 1, "没关掉检查时仍然会报");
});

test("跨两页的提问块和例题块，字数按页分别计算", () => {
  const c = example();
  c.spec.slides[7].blocks[0].tip = "提示".repeat(70);
  const n = lint(c).notes.join("\n");
  assert.match(n, /第 8–9 页.*约 \d+ 个字/);
});

test("图片路径、块的类型名、讲稿不计入页面字数；正文超限才提醒", () => {
  const c = example();
  c.spec.slides[2].notes = "讲稿".repeat(200);
  c.spec.slides[2].blocks = [{ type: "text", paras: ["字".repeat(140)] }, { type: "image", path: "assets/" + "p".repeat(150) + ".jpg", caption: "" }];
  assert.ok(!has(lint(c).notes, /个字/), "路径、类型名、讲稿不算页面上的字");
  c.spec.slides[2].blocks[0].paras = ["字".repeat(160)];
  assert.ok(has(lint(c).notes, /个字/), "正文超限才提醒");
});
