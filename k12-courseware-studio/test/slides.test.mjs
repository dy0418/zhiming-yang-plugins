// 课件生成器的版式规则：学段定字号和主题、提问页与答案页、溢出与让位的提示、两栏布局
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { loadPptxDeps } from "../skills/k12-courseware-studio/scripts/lib/deps.mjs";
import { buildSlides } from "../skills/k12-courseware-studio/scripts/lib/slides.mjs";
import { expandPages, stageSizes } from "../skills/k12-courseware-studio/scripts/lib/slides.mjs";
import { tmp, parts, copyExample, json } from "./helpers.mjs";

const deps = loadPptxDeps();
const skip = deps ? false : "没有安装 pptxgenjs，跳过";
// 不依赖 Python：公式一律走文字写法
const stub = { available: false, prepare() {}, get() { return null; } };
const found = (text, re, what) => assert.ok(re.test(text), `缺少：${what}`);

// 生成并返回 { slides: 各页 XML 的数组, notes: 讲稿数组, warnings, pageMap }
async function build(design, spec, baseDir) {
  const warnings = [];
  const outPath = join(baseDir, `deck-${Math.random().toString(36).slice(2)}.pptx`);
  const result = await buildSlides({ pptxgen: deps.pptxgen, design, spec, baseDir, outPath, font: "微软雅黑", warn: (m) => warnings.push(m), formulas: stub });
  const p = parts(outPath);
  const slides = Object.keys(p).filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n)).sort((a, b) => Number(a.match(/\d+/)[0]) - Number(b.match(/\d+/)[0])).map((n) => p[n]);
  const notes = Object.keys(p).filter((n) => /^ppt\/notesSlides\/notesSlide\d+\.xml$/.test(n)).sort((a, b) => Number(a.match(/\d+/)[0]) - Number(b.match(/\d+/)[0])).map((n) => p[n]);
  return { ...result, slides, notes, warnings };
}
const designFor = (stage, grade) => ({ meta: { subject: "数学", stage, grade, lesson: "测试", periodMinutes: 40 }, procedures: [{ phase: "一、导入", minutes: 10 }, { phase: "二、新授", minutes: 30 }] });
const simple = (extra = "") => ({ slides: [{ layout: "cover", title: "测试", notes: "开场" }, { phase: 2, title: "标题", notes: "讲稿", blocks: [{ type: "text", paras: ["这是一段正文" + extra] }] }] });

test("一页拆成几个画面：提问块两页，带 reveal 的例题块两页", () => {
  const pages = expandPages({ slides: [{ blocks: [{ type: "question", stem: "a", answer: "A", options: ["甲", "乙"] }] }, { blocks: [{ type: "example", stem: "b", steps: ["x"] }] }, { blocks: [{ type: "example", stem: "c", steps: ["x"], reveal: true }] }, { layout: "cover", title: "t" }] });
  assert.deepEqual(pages.map((p) => p.part), ["ask", "answer", "full", "try", "solve", "flow"]);
});

test("学段决定基准字号：小学一二年级最大，高中最小", () => {
  assert.equal(stageSizes({ stage: "小学", grade: "一年级" }).body, 32);
  assert.equal(stageSizes({ stage: "小学", grade: "五年级" }).body, 28);
  assert.equal(stageSizes({ stage: "初中", grade: "八年级" }).body, 24);
  assert.equal(stageSizes({ stage: "高中", grade: "高二" }).body, 22);
  assert.equal(stageSizes({}).stage, "初中", "没写学段按初中");
});

test("正文按学段基准字号排版，学段决定默认主题色", { skip }, async () => {
  const dir = tmp();
  const junior = await build(designFor("初中", "七年级"), simple(), dir);
  found(junior.slides[1], /sz="2400"/, "初中正文 24 磅");
  found(junior.slides[1], /srgbClr val="1F5FBF"/, "初中默认蓝色主题");
  const low = await build(designFor("小学", "二年级"), simple(), dir);
  found(low.slides[1], /sz="3200"/, "小学低年级正文 32 磅");
  found(low.slides[1], /srgbClr val="D9772B"/, "小学默认暖色主题");
  const senior = await build(designFor("高中", "高一"), simple(), dir);
  found(senior.slides[1], /sz="2200"/, "高中正文 22 磅");
  found(senior.slides[1], /srgbClr val="0F766E"/, "高中默认青色主题");
});

test("主题可以用预设名、自定义主色；字体可以指定", { skip }, async () => {
  const dir = tmp();
  const spec = { theme: "crimson", font: "楷体", ...simple() };
  const r = await build(designFor("初中", "七年级"), spec, dir);
  found(r.slides[1], /srgbClr val="B23A48"/, "绛红主题");
  found(r.slides[1], /<a:latin typeface="楷体"/, "指定字体");
  found(r.slides[1], /<a:ea typeface="楷体"/, "东亚字体跟着换");
  const custom = await build(designFor("初中", "七年级"), { theme: { accent: "112233" }, ...simple() }, dir);
  found(custom.slides[1], /srgbClr val="112233"/, "自定义主色");
});

test("提问页不剧透答案，答案页高亮正确选项并给出解析；讲稿自动加提示", { skip }, async () => {
  const dir = tmp();
  const spec = { slides: [{ layout: "cover", title: "t", notes: "n" }, { phase: 2, notes: "请学生思考", blocks: [{ type: "question", stem: "下列正确的是", options: ["甲", "乙", "丙", "丁"], answer: "B", explain: "乙是对的因为原因甲" }] }] };
  const r = await build(designFor("初中", "七年级"), spec, dir);
  assert.equal(r.slides.length, 3);
  assert.ok(!r.slides[1].includes("乙是对的因为原因甲"), "提问页不应出现解析");
  assert.ok(!r.slides[1].includes("答案"), "提问页不应出现答案栏");
  found(r.slides[2], /乙是对的因为原因甲/, "答案页有解析");
  found(r.slides[2], /答案/, "答案页有答案栏");
  found(r.slides[1], /课堂练习|练一练/, "提问页的标签");
  found(r.notes[1], /【提问页】/, "提问页讲稿提示");
  found(r.notes[2], /【答案页】/, "答案页讲稿提示");
  assert.deepEqual(r.pageMap, ["", "2–3"]);
});

test("内容超量时提示放不下；缺讲稿时提示；图片读不到时跳过并提示", { skip }, async () => {
  const dir = tmp();
  const spec = { slides: [
    { layout: "cover", title: "t", notes: "n" },
    { phase: 2, blocks: [{ type: "bullets", items: ["很长很长很长很长很长很长很长很长很长很长很长很长很长很长的要点".repeat(8), "第二个要点".repeat(60), "第三个要点".repeat(60)] }, { type: "text", paras: ["说明文字".repeat(90)] }] },
    { phase: 2, notes: "有讲稿", blocks: [{ type: "image", path: "assets/nope.jpg" }] },
  ] };
  const r = await build(designFor("初中", "七年级"), spec, dir);
  const w = r.warnings.join("\n");
  found(w, /第 2 页内容放不下/, "超量提示");
  found(w, /第 2 页没有讲稿/, "缺讲稿提示");
  found(w, /第 3 页：读不到图片 assets\/nope\.jpg/, "图片读不到的提示");
  assert.equal(r.slides.length, 3, "读不到图片不影响生成");
});

test("两栏布局：右栏的块排在页面右半边", { skip }, async () => {
  const dir = tmp();
  const spec = { slides: [{ layout: "cover", title: "t", notes: "n" }, { phase: 2, notes: "x", layout: "two-col", blocks: [{ type: "text", paras: ["左栏"] }, { col: "right", type: "text", paras: ["右栏文字"] }] }] };
  const r = await build(designFor("初中", "七年级"), spec, dir);
  const xml = r.slides[1];
  // 每个形状是一个 <p:sp>，找出含有所需文字的那个，读它的横坐标
  const xOf = (text) => {
    const shape = xml.split("<p:sp>").find((s) => s.includes(text));
    assert.ok(shape, `找不到文字：${text}`);
    return Number(/<a:off x="(\d+)"/.exec(shape)[1]);
  };
  assert.ok(xOf("右栏文字") > 6000000, "右栏应在页面右半边");
  assert.ok(xOf("左栏") < 1000000, "左栏贴着左边距");
});

test("封面缺图时退回纯文字封面；行距取精确值", { skip }, async () => {
  const dir = tmp();
  const spec = { slides: [{ layout: "cover", title: "课题", image: "assets/gone.jpg", notes: "n" }, ...simple().slides.slice(1)] };
  const r = await build(designFor("初中", "七年级"), spec, dir);
  found(r.warnings.join("\n"), /封面图片 assets\/gone\.jpg 读不到/, "封面缺图提示");
  found(r.slides[1], /<a:lnSpc><a:spcPts val="3216"\/><\/a:lnSpc>/, "24 磅正文行距 24 × 1.34 = 32.16 磅");
  found(r.slides[0], /srgbClr val="14264D"/, "封面深色底");
});
void readFileSync; void writeFileSync; void copyExample; void json;

test("提问页和例题页内容超量时同样提示放不下", { skip }, async () => {
  const dir = tmp();
  const spec = { slides: [
    { layout: "cover", title: "t", notes: "n" },
    { phase: 2, notes: "x", blocks: [{ type: "question", stem: "题干", options: ["甲", "乙", "丙", "丁"], answer: "A", explain: "很长的解析".repeat(60) }] },
    { phase: 2, notes: "x", blocks: [{ type: "example", stem: "例题", reveal: true, steps: [{ label: "解", text: "步骤".repeat(40) }, { label: "验", text: "再一步".repeat(40) }], answer: "答案" }] },
  ] };
  const w = (await build(designFor("初中", "七年级"), spec, dir)).warnings.join("\n");
  found(w, /第 [34] 页内容放不下/, "提问页的溢出提示");
  found(w, /第 [3456] 页内容放不下/, "例题页的溢出提示");
});

test("示意图里的箭头放大一档（表格边框自带的同类标记不算）", { skip }, async () => {
  const dir = tmp();
  const spec = { slides: [{ layout: "cover", title: "t", notes: "n" }, { phase: 2, notes: "x", blocks: [{ type: "diagram", canvas: [10, 3], elements: [{ kind: "numberline", at: [0.5, 1.5], length: 9, min: -2, max: 2 }, { kind: "arrow", from: [1, 2.6], to: [9, 2.6] }] }] }] };
  const r = await build(designFor("初中", "七年级"), spec, dir);
  found(r.slides[1], /<a:tailEnd type="triangle" w="med" len="med"\/>/, "数轴和箭头的端点");
});

// 读出一页里每个形状的位置（英寸）和文字；没有位置的形状（连接线等）跳过
const shapesOf = (xml) =>
  xml
    .split("<p:sp>")
    .slice(1)
    .map((sp) => {
      const off = /<a:off x="(-?\d+)" y="(-?\d+)"\/>/.exec(sp), ext = /<a:ext cx="(\d+)" cy="(\d+)"\/>/.exec(sp);
      if (!off || !ext) return null;
      return { x: Number(off[1]) / 914400, y: Number(off[2]) / 914400, w: Number(ext[1]) / 914400, h: Number(ext[2]) / 914400, text: [...sp.matchAll(/<a:t>([^<]*)<\/a:t>/g)].map((m) => m[1]).join(""), xml: sp };
    })
    .filter(Boolean);

test("提问页不能剧透答案：正确选项在提问页和别的选项一个样，答案页才高亮", { skip }, async () => {
  const dir = tmp();
  const spec = { slides: [{ layout: "cover", title: "t", notes: "n" }, { phase: 2, notes: "x", blocks: [{ type: "question", stem: "题干", options: ["甲", "乙", "丙", "丁"], answer: "C", explain: "解析" }] }] };
  const r = await build(designFor("初中", "七年级"), spec, dir);
  const ask = shapesOf(r.slides[1]), key = shapesOf(r.slides[2]);
  // 选项的字母文字和它的方块是两个形状，位置重合。按位置配对，看这个方块有没有填充（填充色在 <a:prstGeom> 之后）
  const letterFilled = (list, letter) => {
    const t = list.find((s) => s.text === letter);
    assert.ok(t, `找不到选项 ${letter} 的文字形状`);
    const companion = list.find((s) => s.text === "" && Math.abs(s.x - t.x) < 0.05 && Math.abs(s.y - t.y) < 0.05 && Math.abs(s.h - 0.56) < 0.05);
    assert.ok(companion, `找不到选项 ${letter} 的字母框`);
    return /<\/a:prstGeom><a:solidFill>/.test(companion.xml);
  };
  for (const letter of ["A", "B", "C", "D"]) assert.equal(letterFilled(ask, letter), false, `提问页上 ${letter} 的字母框不该有填充色`);
  assert.deepEqual(["A", "B", "C", "D"].filter((l) => letterFilled(key, l)), ["C"], "答案页上只有正确选项的字母框有填充色");
  assert.ok(key.find((s) => s.text === "C" && s.xml.includes('val="FFFFFF"')), "高亮选项的字母是反白的");
});

test("答案不止一行时，解析排在答案的下面，都落在答案框里", { skip }, async () => {
  const dir = tmp();
  const answer = "示例：大海夺去了我的生命，不能再让它害人；她天天衔木石填海。";
  const spec = { slides: [{ layout: "cover", title: "t", notes: "n" }, { phase: 2, notes: "x", blocks: [{ type: "question", stem: "她会怎么想", answer, explain: "展开想象：先想她心里的那句话，再想她每天做的事。" }] }] };
  const r = await build(designFor("小学", "四年级"), spec, dir);
  const shapes = shapesOf(r.slides[2]);
  const boxShape = shapes.find((s) => s.h > 0.5 && s.text === "" && /<\/a:prstGeom><a:solidFill>/.test(s.xml));
  const ans = shapes.find((s) => s.text === answer);
  const exp = shapes.find((s) => s.text.startsWith("展开想象"));
  assert.ok(boxShape && ans && exp, "要有答案框、答案和解析");
  assert.ok(ans.h >= (2 * 31 * 1.34) / 72 - 0.01, `答案应占两行，框高 ${ans.h.toFixed(2)} 英寸`);
  assert.ok(exp.y >= ans.y + ans.h, `解析要排在答案下面：解析顶部 ${exp.y.toFixed(2)}，答案底部 ${(ans.y + ans.h).toFixed(2)}`);
  assert.ok(exp.y + exp.h <= boxShape.y + boxShape.h + 0.01, "解析要落在答案框里");
  assert.ok(ans.y >= boxShape.y, "答案在框内");
});

test("坐标轴：不写步长时自动选整齐的步长；步长太密时自动改并提示；纵轴名不压刻度数字", { skip }, async () => {
  const dir = tmp();
  const axis = (extra) => [{ layout: "cover", title: "t", notes: "n" }, { phase: 2, notes: "x", blocks: [{ type: "diagram", canvas: [10, 6], elements: [{ kind: "axis", at: [1.5, 0.4], w: 7, h: 4.6, xmin: 0, xmax: 6, ymin: 0, ymax: 50, xlabel: "V/cm³", ylabel: "m/g", points: [{ x: 1, y: 2.7 }, { x: 2, y: 5.4 }, { x: 3, y: 8.1 }], ...extra }] }] }];
  const auto = await build(designFor("初中", "八年级"), { slides: axis({}) }, dir);
  const w = auto.warnings.join("\n");
  assert.ok(!/刻度太密/.test(w), "不写步长不该提示太密");
  const texts = shapesOf(auto.slides[1]).map((s) => s.text);
  for (const t of ["10", "20", "30", "40", "m/g", "V/cm³"]) assert.ok(texts.includes(t), `应有刻度或轴名 ${t}：${texts.join(",")}`);
  assert.ok(!texts.includes("50"), "纵轴名占了最上面那个刻度数字的位置");
  assert.ok(!texts.includes("45"), "步长是整齐的 10，不是 9");
  const dense = await build(designFor("初中", "八年级"), { slides: axis({ step: 1 }) }, dir);
  found(dense.warnings.join("\n"), /坐标轴刻度太密（步长 1），已自动改用步长 10/, "太密时的提示");
  const odd = await build(designFor("初中", "八年级"), { slides: axis({ ymax: 3, step: [1, 2] }) }, dir);
  const oddShapes = shapesOf(odd.slides[1]);
  const yl = oddShapes.find((s) => s.text === "m/g");
  assert.ok(yl, "应有纵轴名");
  // 纵轴名不与任何刻度数字的矩形相交（页面角落的页码除外，它不是刻度）
  const overlap = oddShapes.filter((s) => /^[0-9.−-]+$/.test(s.text) && s.y < 6 && !(s.x + s.w <= yl.x || s.x >= yl.x + yl.w || s.y + s.h <= yl.y || s.y >= yl.y + yl.h));
  assert.deepEqual(overlap.map((s) => s.text), [], "纵轴名不应与刻度数字重叠");
});

test("示意图上的文字标签不折行；对错符号统一成 × 和 √", { skip }, async () => {
  const dir = tmp();
  const spec = { slides: [
    { layout: "cover", title: "t", notes: "n" },
    { phase: 2, notes: "x", blocks: [{ type: "diagram", canvas: [10, 3], elements: [{ kind: "text", at: [5, 1.5], text: "g", width: 0.2 }] }, { type: "text", paras: ["甲 ✗　乙 ✓"] }] },
  ] };
  const r = await build(designFor("初中", "七年级"), spec, dir);
  const g = shapesOf(r.slides[1]).find((s) => s.text === "g");
  found(g.xml, /<a:bodyPr wrap="none"/, "标签不折行");
  found(r.slides[1], /甲 ×　乙 √/, "对错符号");
});
