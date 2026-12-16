// 教案、导学案、作业卷的内容：答案页里答案与解析各自的去向、不同题型的答题留白、达标检测的来源
import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { buildHomework, buildHandout, buildLessonPlan, optionLines } from "../skills/k12-courseware-studio/scripts/lib/docs.mjs";
import { tmp, parts } from "./helpers.mjs";

const found = (text, re, what) => assert.ok(re.test(text), `缺少：${what}`);
const design = () => ({
  meta: { subject: "科学", stage: "初中", grade: "八年级", lesson: "测试课", title: "测试课", periodMinutes: 40 },
  procedures: [
    { phase: "一、导入", minutes: 10, teacher: ["导入活动"], students: ["学生活动"], intent: "意图" },
    { phase: "二、新授", minutes: 30, teacher: ["新授活动"], students: ["学生活动"], intent: "意图" },
  ],
  objectives: [{ text: "能说出测试要点", competency: "科学观念", evidence: "练习一" }],
  homework: { sections: [{ title: "基础题（必做）", items: [
    { type: "选择", question: "选择题", options: ["甲", "乙", "丙", "丁"], answer: "答案甲乙丙", explanation: "解析子丑寅" },
    { type: "解答", question: "解答题", answer: "解答答案独一份", explanation: "解答解析", space: 3 },
    { type: "填空", question: "填空题答案是 ______", answer: "填", space: 0 },
  ] }] },
  handout: { tasks: [{ title: "任务一", phase: 2, minutes: 5, items: ["任务条目"] }] },
});
const docOf = (file) => parts(file)["word/document.xml"];
const out = (name) => join(tmp(), name);

test("作业卷：学生卷只有题目，答案和解析另页成表，各在自己的单元格里", () => {
  const file = out("h.docx");
  buildHomework(design(), { outPath: file });
  const doc = docOf(file);
  const [student, key] = doc.split("参考答案与评分标准（教师用）");
  assert.ok(student.includes("选择题") && student.includes("A. 甲"), "学生卷上有题目和带字母的选项");
  assert.ok(!student.includes("答案甲乙丙") && !student.includes("解析子丑寅"), "学生卷上不能出现答案和解析");
  found(key, /<w:tc>[\s\S]{0,900}?答案甲乙丙[\s\S]*?<\/w:tc><w:tc>[\s\S]{0,900}?解析子丑寅[\s\S]*?<\/w:tc>/, "答案在前一格、解析在后一格");
  found(key, /解答答案独一份/, "解答题答案");
  found(key, /<w:t xml:space="preserve">3<\/w:t>[\s\S]{0,700}?<w:t xml:space="preserve">填<\/w:t>/, "填空题的答案");
});

test("作业卷的答题留白：选择和带空的填空不留，解答题按 space 留", () => {
  const file = out("h.docx");
  buildHomework(design(), { outPath: file });
  const doc = docOf(file).split("参考答案与评分标准（教师用）")[0];
  assert.equal((doc.match(/<w:trHeight w:val="440" w:hRule="exact"\/>/g) || []).length, 3);
});

test("导学案：任务标题带时长和课件页码", () => {
  const file = out("hd.docx");
  buildHandout(design(), { pageMap: ["2–3", "4–8"], outPath: file });
  found(docOf(file), /任务一（约 5 分钟）（课件第 4–8 页）/, "任务标题");
  const bare = out("bare.docx");
  buildHandout(design(), { pageMap: [], outPath: bare });
  assert.ok(!docOf(bare).includes("课件第"), "没有课件时不写页码");
});

test("导学案的达标检测：设计里写了就用；没写就取课件里的课堂练习", () => {
  const spec = { slides: [{ phase: 2, blocks: [{ type: "question", stem: "课件上的练习题", options: ["A. 选项一", "选项二"], answer: "B" }] }, { phase: 2, blocks: [{ type: "text", paras: ["不是练习"] }] }] };
  const fromSlides = out("c1.docx");
  buildHandout(design(), { spec, outPath: fromSlides });
  found(docOf(fromSlides), /【达标检测】[\s\S]*课件上的练习题/, "取自课件的练习题");
  found(docOf(fromSlides), /A\. 选项一　　B\. 选项二/, "选项补上字母");
  const given = out("c2.docx");
  const d = design();
  d.handout.check = ["自己写的检测题"];
  buildHandout(d, { spec, outPath: given });
  const doc = docOf(given);
  found(doc, /【达标检测】[\s\S]{0,1500}?自己写的检测题/, "设计里写的优先");
  assert.ok(!doc.includes("课件上的练习题"), "写了 check 就不再取课件的");
  const none = out("c3.docx");
  buildHandout(design(), { outPath: none });
  assert.ok(!docOf(none).includes("【达标检测】"), "两边都没有就不显示这一栏");
});

test("教案：环节表里的课件页码按环节顺序对应，没有课件时不写", () => {
  const file = out("p.docx");
  buildLessonPlan(design(), { pageMap: ["2–3", "4–8"], outPath: file });
  const doc = docOf(file);
  const i1 = doc.indexOf("课件第 2–3 页"), i2 = doc.indexOf("课件第 4–8 页");
  assert.ok(i1 > 0 && i2 > i1, "页码按环节先后出现");
  found(doc, /导入活动[\s\S]{0,3000}?新授活动/, "教师活动按环节顺序");
  const bare = out("bare-plan.docx");
  buildLessonPlan(design(), { pageMap: [], outPath: bare });
  assert.ok(!docOf(bare).includes("课件第"), "没有课件时不写页码");
});

test("教案环节表的第一列够宽，六个字的环节名不会折行", () => {
  const file = out("w.docx");
  buildLessonPlan(design(), { outPath: file });
  const doc = docOf(file);
  const table = doc.slice(doc.indexOf("八、教学过程"));
  const first = Number(/<w:gridCol w:w="(\d+)"/.exec(table)[1]);
  assert.ok(first >= 1700, `环节列宽 ${first} 缇，放不下"一、情境导入"六个字`);
});

test("导学案：没有课件页码时不输出空括号", () => {
  const file = out("no-ref.docx");
  buildHandout(design(), { pageMap: [], outPath: file });
  const doc = docOf(file);
  assert.ok(!doc.includes("（）"), "不能出现空括号");
  found(doc, /任务一（约 5 分钟）/, "时长照常显示");
});

test("作业卷的选项分行：一行放得下就一行，放不下排成两行两个，再放不下每行一个", () => {
  const long = ["质量减小，密度减小", "质量减小，密度不变", "质量和密度都不变", "密度增大，质量不变"];
  assert.equal(optionLines(["甲", "乙", "丙", "丁"]).length, 1);
  assert.deepEqual(optionLines(long), ["A. 质量减小，密度减小　　B. 质量减小，密度不变", "C. 质量和密度都不变　　D. 密度增大，质量不变"]);
  const very = ["这是一个非常非常长的选项内容根本放不下两个", "这是一个非常非常长的选项内容根本放不下两个", "这是一个非常非常长的选项内容根本放不下两个", "这是一个非常非常长的选项内容根本放不下两个"];
  assert.equal(optionLines(very).length, 4);
  assert.equal(optionLines(["短", "also 短"]).length, 1);
  // 三个较长选项：前两个一行，第三个一行
  assert.deepEqual(optionLines(["第一个比较长的选项文字", "第二个比较长的选项文字", "第三个比较长的选项文字"]), ["A. 第一个比较长的选项文字　　B. 第二个比较长的选项文字", "C. 第三个比较长的选项文字"]);
  // 文档里每一行是独立的一段
  const file = out("opt.docx");
  const d = design();
  d.homework.sections[0].items[0].options = long;
  buildHomework(d, { outPath: file });
  const paras = docOf(file).split("</w:p>").map((p) => p.replace(/<[^>]+>/g, ""));
  const a = paras.find((p) => p.includes("A. 质量减小"));
  assert.ok(a.includes("B. 质量减小") && !a.includes("C."), "第一行只有 A、B");
});

test("作业卷的满分：说明里写了就不再重复；每道题都有分值才自动计算", () => {
  const d = design();
  [3, 3, 2].forEach((p, i) => { d.homework.sections[0].items[i].points = p; });
  const withNote = out("n1.docx");
  d.homework.note = "预计 15 分钟；满分 15 分（选做题另计）";
  buildHomework(d, { outPath: withNote });
  assert.equal((docOf(withNote).match(/满分/g) || []).length, 1);
  const auto = out("n2.docx");
  d.homework.note = "预计 15 分钟";
  buildHomework(d, { outPath: auto });
  assert.equal((docOf(auto).match(/满分/g) || []).length, 1, "说明没写时自动算一次");
  found(docOf(auto), /预计 15 分钟　满分 8 分/, "3 + 3 + 2 分");
  const partial = out("n3.docx");
  d.homework.sections[0].items[0].points = 0;
  buildHomework(d, { outPath: partial });
  assert.ok(!docOf(partial).includes("满分"), "不是每道题都有分值就不显示满分");
});
