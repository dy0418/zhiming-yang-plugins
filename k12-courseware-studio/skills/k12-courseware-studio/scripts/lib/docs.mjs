// 教案、学习任务单（导学案）、作业卷：都从同一份 design.json 生成，和课件出自同一份设计，口径自然一致。
// 版面是 A4 竖版。教案用宋体正文、黑体标题；学生用的任务单和作业卷留出答题空间，答案单独成页给教师。
import { Docx } from "./docx.mjs";
import { charEm, plain } from "./text.mjs";

const str = (v) => (v == null ? "" : String(v).trim());
const listOf = (v) => (Array.isArray(v) ? v : v == null || v === "" ? [] : [v]);
const W = 9072; // A4 版心宽度（缇）
const lessonTitle = (design) => str(design?.meta?.title) || str(design?.meta?.lesson);
const nameLine = (items) => items.map((k) => `${k}：__________`).join("　");
// 多条活动写成"1．……"，折行后与首行对齐
const activity = (list) => listOf(list).map((t, i) => `${list.length > 1 ? `${i + 1}．` : ""}${typeof t === "string" ? t : str(t?.text)}`);
const pageRef = (pageMap, index) => {
  const range = listOf(pageMap)[index - 1];
  return range ? `课件第 ${range} 页` : "";
};

export function buildLessonPlan(design, { pageMap = [], outPath, warn = () => {} } = {}) {
  const m = design?.meta || {};
  const title = lessonTitle(design);
  const d = new Docx({ title: `《${title}》教学设计`, warn });
  d.h1(`《${title}》教学设计`);
  d.p([str(m.subject), str(m.stage) + str(m.grade) + str(m.volume), str(m.textbook), Number(m.periodNo) ? `第 ${m.periodNo} 课时${Number(m.periods) > 1 ? `（共 ${m.periods} 课时）` : ""}` : "", Number(m.periodMinutes) ? `${m.periodMinutes} 分钟` : ""].filter(Boolean).join("　｜　"), { align: "center", size: 21, color: "595959", after: 200 });

  // 基本信息：标签格浅灰底
  const label = (text) => ({ text, fill: "F2F2F2" });
  const info = [
    [label("课题"), { text: title, span: 3 }],
    [label("课型"), str(m.classType) || "新授课", label("执教"), str(m.teacher)],
    [label("教材"), [str(m.textbook), str(m.unit)].filter(Boolean).join("　"), label("日期"), str(m.date)],
  ];
  d.table({ widths: [1300, 3236, 1300, 3236], rows: info, size: 21, firstColBold: true });

  const std = design?.standards || {};
  d.h2("一、课标要求与素养指向");
  if (str(std.source)) d.p(`课标依据：${str(std.source)}`);
  listOf(std.content).forEach((c, i) => d.item(`${i + 1}.`, c));
  if (listOf(std.competencies).length) d.p([{ text: "素养指向：", bold: true }, listOf(std.competencies).join("、")]);

  d.h2("二、教材分析");
  d.p(str(design?.analysis?.textbook) || "（待补充）");
  d.h2("三、学情分析");
  d.p(str(design?.analysis?.students) || "（待补充）");

  d.h2("四、教学目标");
  listOf(design?.objectives).forEach((o, i) => {
    const text = typeof o === "string" ? o : str(o?.text);
    const note = typeof o === "object" && o ? [str(o.competency) ? `素养指向：${str(o.competency)}` : "", str(o.evidence) ? `评价证据：${str(o.evidence)}` : ""].filter(Boolean).join("；") : "";
    d.item(`${i + 1}.`, note ? [text, { text: `　（${note}）`, size: 21, color: "595959" }] : text);
  });

  d.h2("五、教学重点");
  listOf(design?.keyPoints).forEach((t, i) => d.item(`${i + 1}.`, t));
  d.h2("六、教学难点");
  listOf(design?.difficulties).forEach((t, i) => d.item(`${i + 1}.`, t));
  if (str(design?.breakthrough)) d.p([{ text: "突破策略：", bold: true }, str(design.breakthrough)]);

  d.h2("七、教学方法与准备");
  if (listOf(design?.methods).length) d.p([{ text: "教学方法：", bold: true }, listOf(design.methods).join("、")]);
  if (listOf(design?.aids).length) d.p([{ text: "教学准备：", bold: true }, listOf(design.aids).join("、")]);

  d.h2("八、教学过程");
  const procs = listOf(design?.procedures);
  d.table({
    widths: [1750, 3300, 2200, 1822],
    header: ["教学环节", "教师活动", "学生活动", "设计意图"],
    rows: procs.map((p, i) => [
      { paras: [{ text: str(p?.phase), bold: true }, { text: [Number(p?.minutes) ? `${p.minutes} 分钟` : "", pageRef(pageMap, i + 1)].filter(Boolean).join("\n"), size: 18, color: "595959" }] },
      { paras: activity(p?.teacher) },
      { paras: activity(p?.students) },
      { paras: [str(p?.intent), str(p?.assessment) ? `评价：${str(p.assessment)}` : ""].filter(Boolean) },
    ]),
    size: 21,
  });

  d.h2("九、板书设计");
  const board = listOf(design?.blackboard);
  if (board.length) {
    // 每行是一个段落：字符串直接写；对象或数组写成带粗体的文字，indent 表示缩进几个字
    const paras = board.map((line, i) => {
      const runs = Array.isArray(line) ? line : typeof line === "object" && line ? [line] : [{ text: String(line) }];
      const indent = Number(runs[0]?.indent) || 0;
      const text = "　".repeat(indent) + runs.map((r) => (typeof r === "string" ? r : `${r.bold || r.size === "large" ? "**" : ""}${str(r.text)}${r.bold || r.size === "large" ? "**" : ""}`)).join("");
      return { text, align: i === 0 && !indent ? "center" : "left", bold: i === 0 && !indent, size: i === 0 && !indent ? 28 : 24, line: 400 };
    });
    d.table({ widths: [W], rows: [[ { paras: [...paras, ...Array.from({ length: Math.max(0, 10 - paras.length) }, () => "")] } ]], size: 24, valign: "top", noSplit: true });
  } else d.ruled(6);

  d.h2("十、作业设计");
  const sections = listOf(design?.homework?.sections);
  if (str(design?.homework?.note)) d.p(design.homework.note, { color: "595959", size: 21 });
  let no = 0;
  sections.forEach((sec) => {
    d.p(str(sec?.title) || "作业", { bold: true, before: 80 });
    listOf(sec?.items).forEach((it) => { no += 1; d.item(`${no}.`, str(it?.question)); });
  });
  if (!sections.length) d.p("（待补充）");

  d.h2("十一、教学反思");
  if (str(design?.reflection)) d.p(design.reflection);
  else d.ruled(5);
  d.save(outPath);
  return { outPath, title };
}

// 课件里的提问块 → 导学案里的一道题：题干，加上带字母的选项
export function practiceQuestions(spec) {
  const out = [];
  for (const slide of listOf(spec?.slides)) {
    for (const b of listOf(slide?.blocks)) {
      if (b?.type !== "question" || !str(b.stem ?? b.text)) continue;
      const options = listOf(b.options).map((o, i) => `${String.fromCharCode(65 + i)}. ${str(typeof o === "string" ? o : o?.text).replace(/^[A-Ha-h][.．、]\s*/, "")}`);
      out.push([str(b.stem ?? b.text), options.join("　　")].filter(Boolean).join("\n"));
    }
  }
  return out;
}

export function buildHandout(design, { pageMap = [], outPath, warn = () => {}, spec = {} } = {}) {
  const title = lessonTitle(design);
  const d = new Docx({ title: `《${title}》学习任务单`, warn, margins: [1134, 1247, 1134, 1247] });
  const h = design?.handout || {};
  d.h1(`《${title}》学习任务单`);
  d.p(nameLine(["班级", "姓名", "学号"]), { align: "center", size: 24, after: 120 });

  d.h4("【学习目标】");
  listOf(design?.objectives).forEach((o, i) => d.item(`${i + 1}.`, typeof o === "string" ? o : str(o?.text)));

  const preview = listOf(h.preview);
  if (preview.length) {
    d.h4("【课前预习】");
    preview.forEach((it, i) => { d.item(`${i + 1}.`, typeof it === "string" ? it : str(it?.text)); d.ruled(spaceOf(it, 1)); });
  }
  const tasks = listOf(h.tasks);
  if (tasks.length) {
    d.h4("【课中任务】");
    tasks.forEach((task, i) => {
      const ref = Number(task?.phase) ? pageRef(pageMap, Number(task.phase)) : "";
      const head = [str(task?.title) || `任务${["一", "二", "三", "四", "五", "六"][i] || i + 1}`, Number(task?.minutes) ? `（约 ${task.minutes} 分钟）` : "", ref ? `（${ref}）` : ""].join("");
      d.p(head, { bold: true, before: 100, after: 40, keepNext: true });
      listOf(task?.items).forEach((it, j) => { d.item(`${j + 1}.`, typeof it === "string" ? it : str(it?.text)); d.ruled(spaceOf(it, 1)); });
      d.ruled(Number(task?.space) || 0);
    });
  }
  // 达标检测：设计里写了就用；没写就取课件里的课堂练习（提问块），课上练的和检测的是同一批题
  const check = listOf(h.check).length ? listOf(h.check) : practiceQuestions(spec);
  if (check.length) {
    d.h4("【达标检测】");
    check.forEach((it, i) => { d.item(`${i + 1}.`, typeof it === "string" ? it : str(it?.text)); d.ruled(spaceOf(it, 2)); });
  }
  d.h4("【课后作业】");
  const sections = listOf(design?.homework?.sections);
  d.p(sections.length ? `完成《${title}》课后作业：${sections.map((sec) => str(sec?.title)).filter(Boolean).join("，")}。` : "（待布置）");
  d.save(outPath);
  return { outPath, title };
}

// 答题留几行横线：题目自己带了空（下划线）就不用再留；否则按给定值或默认值
const hasBlank = (text) => /_{3,}|＿{2,}|（\s*）|\(\s*\)/.test(text);
const spaceOf = (it, fallback) => {
  const text = typeof it === "string" ? it : str(it?.text);
  if (hasBlank(text)) return 0;
  return Number.isFinite(Number(it?.space)) ? Math.max(0, Number(it.space)) : fallback;
};

// 选项怎么分行：按字宽估算（汉字算 1 个字宽，西文约半个），一行大约放 34 个字宽。
// 四个选项一行放不下就排成两行两个，再放不下每行一个；其余数量能放几个放几个。返回每一行的文字。
export function optionLines(opts) {
  const pieces = opts.map((o, i) => `${String.fromCharCode(65 + i)}. ${o}`);
  const line = (group) => group.join("　　");
  const fits = (group) => [...plain(line(group))].reduce((n, ch) => n + charEm(ch), 0) <= 34;
  if (opts.length === 4) {
    if (fits(pieces)) return [line(pieces)];
    const pairs = [[pieces[0], pieces[1]], [pieces[2], pieces[3]]];
    if (pairs.every(fits)) return pairs.map(line);
    return pieces;
  }
  const lines = [];
  for (const piece of pieces) {
    const last = lines[lines.length - 1];
    if (last && fits([...last, piece])) last.push(piece);
    else lines.push([piece]);
  }
  return lines.map(line);
}

export function buildHomework(design, { outPath, warn = () => {} } = {}) {
  const title = lessonTitle(design);
  const d = new Docx({ title: `《${title}》课后作业`, warn });
  const sections = listOf(design?.homework?.sections);
  d.h1(`《${title}》课后作业`);
  d.p(nameLine(["班级", "姓名", "用时", "得分"]), { align: "center", size: 24, after: 100 });
  const items = listOf(sections).flatMap((sec) => listOf(sec?.items));
  const points = items.map((it) => Number(it?.points)).filter((n) => n > 0);
  const own = str(design?.homework?.note);
  // 满分：每道题都写了分值才显示；说明里已经写了满分就不再重复
  const total = points.length && points.length === items.length && !/满分|共\s*\d+\s*分/.test(own) ? `满分 ${points.reduce((a, b) => a + b, 0)} 分` : "";
  const note = [own, total].filter(Boolean).join("　");
  if (note) d.p(note, { align: "center", size: 21, color: "595959", after: 120 });

  const key = [];
  let no = 0;
  sections.forEach((sec, si) => {
    d.h3(str(sec?.title) || `第 ${["一", "二", "三", "四", "五", "六"][si] || si + 1} 部分${str(sec?.note) ? `　${str(sec.note)}` : ""}`);
    listOf(sec?.items).forEach((it) => {
      no += 1;
      const question = str(it?.question);
      const opts = listOf(it?.options).map((o) => str(typeof o === "string" ? o : o?.text).replace(/^[A-Ha-h][.．、]\s*/, ""));
      const stem = [{ text: `${no}. `, bold: true }, question];
      if (opts.length) {
        d.p(stem, { left: 0, before: 100, after: 40, keepNext: true });
        d.p(optionLines(opts), { left: 420, after: 80 });
      } else d.p(stem, { left: 0, before: 100, after: 40 });
      // 答题留白：选择、判断不留；填空题没给空就留一行；其他题型按类型和 space 决定
      const kind = `${str(sec?.title)}${str(it?.type)}`;
      const room = opts.length || /选择|判断/.test(kind) ? 0 : /填空/.test(kind) ? (hasBlank(question) ? 0 : 1) : spaceOf(it, /解答|计算|证明|综合|实验|作图/.test(kind) ? 6 : /简答|论述|问答/.test(kind) ? 4 : 3);
      d.ruled(room);
      key.push({ no, answer: str(it?.answer), note: [str(it?.explanation), Number(it?.points) > 0 ? `（${it.points} 分）` : ""].filter(Boolean).join(" ") });
    });
  });
  d.pageBreak();
  d.h2("参考答案与评分标准（教师用）");
  d.table({ widths: [900, 3372, 4800], header: ["题号", "参考答案", "解析与评分说明"], rows: key.map((k) => [String(k.no), k.answer, k.note]), size: 21, aligns: ["center", "left", "left"] });
  d.save(outPath);
  return { outPath, title, items: no };
}
