// 课时设计的质检。只管能机械判断的事：字段有没有写对、时间是否闭合、题目是否都有答案、课件和教案是否对得上。
// 返回三类结果：errors 会拦住生成，必须先改；notes 是建议，由使用者判断；verify 是要教师核对的内容，原样进交付说明。
// 教学内容本身的好坏（目标是否恰当、活动是否有效）脚本判断不了，那部分看 references/quality-checklist.md。
import { existsSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import { BLOCK_TYPES, DIAGRAM_KINDS, expandPages, stageSizes } from "./slides.mjs";
import { plain } from "./text.mjs";

const str = (v) => (v == null ? "" : String(v).trim());
const listOf = (v) => (Array.isArray(v) ? v : v == null || v === "" ? [] : [v]);
// 目标里常见的行为动词：没有这些词，目标多半写成了一句话的主题而不是可检测的结果
const VERB = /能|会|掌握|理解|了解|说出|指出|列举|描述|说明|解释|比较|归纳|概括|写出|算出|计算|画出|识别|区分|运用|分析|解决|经历|体会|感受|体验|认同|养成|树立|初步|正确|熟练|读出|背出|默写|朗读|复述|翻译|推断|证明|设计|完成|操作|观察|记录|表达|合作|尊重|欣赏|辨析|拼读|诵读|积累|梳理/;
// 不计入"页面字数"的键：路径、样式、讲稿这些不上投影
const HIDDEN_KEYS = new Set(["path", "image", "notes", "latex", "col", "kind", "type", "layout", "color", "fill", "line", "align", "size", "dash", "verify", "canvas", "at", "from", "to", "points", "w", "h", "width", "radius", "rotate", "step", "min", "max", "length", "value", "parts", "shaded", "r", "closed", "start", "angleRange", "numbered", "firstColBold", "colW", "reveal", "label", "kicker", "tag", "fontSize", "x", "y", "xmin", "xmax", "ymin", "ymax", "origin", "xlabel", "ylabel", "bold"]);
const lettersOf = (answer) => (str(answer).match(/[A-Ha-h]/g) || []).map((l) => l.toUpperCase());

// 统计一页上投影出来的字数：公式按 8 个字估。文字可能直接挂在对象上，也可能在字符串数组里（段落、要点、选项、表格行）
function countChars(node) {
  if (node == null) return 0;
  if (typeof node === "string") return [...plain(node)].length;
  if (typeof node !== "object") return 0;
  if (Array.isArray(node)) return node.reduce((n, item) => n + countChars(item), 0);
  let total = 0;
  for (const [key, value] of Object.entries(node)) {
    if (HIDDEN_KEYS.has(key)) continue;
    if (key === "latex") total += 8;
    else if (typeof value === "string") total += [...plain(value)].length;
    else if (typeof value === "object") total += countChars(value);
  }
  return total;
}

// only 是要生成的产物（slides、lesson-plan、handout、homework）。只生成课件时，教学设计只查和课件有关的部分，其余降为建议；
// checkSlides 为假时不查 slides.json（只生成文档时可以没有课件）。
export function lint({ design, spec, baseDir = ".", only = ["slides", "lesson-plan", "handout", "homework"], checkSlides = true }) {
  const errors = [], notes = [], verify = [];
  const err = (m) => errors.push(m);
  const note = (m) => notes.push(m);
  const meta = design?.meta || {};
  const sizes = stageSizes(meta);
  const slidesOnly = only.length === 1 && only[0] === "slides";
  // 只要课件时，教学设计本来就是从简写的，教师活动、教学目标这些缺了不提；课件相关的问题照常报错
  const designErr = (m) => { if (!slidesOnly) err(m); };

  // ---------- design.json ----------
  for (const key of ["subject", "stage", "grade"]) if (!str(meta[key])) err(`design.json：meta.${key} 必填`);
  if (!str(meta.lesson) && !str(meta.title)) designErr("design.json：meta.lesson 必填");
  if (str(meta.stage) && !/小学|初中|高中/.test(meta.stage)) err(`design.json：meta.stage 写"小学""初中"或"高中"，现在是"${meta.stage}"`);
  const minutes = Number(meta.periodMinutes);
  if (!Number.isInteger(minutes) || minutes < 20 || minutes > 120) err(`design.json：meta.periodMinutes 是一节课的分钟数（20 到 120 的整数），现在是 ${meta.periodMinutes}`);

  const procs = listOf(design?.procedures);
  if (procs.length < 3) designErr(`design.json：procedures（教学环节）至少 3 个，现在 ${procs.length} 个`);
  let total = 0, noIntent = 0, noStudents = 0;
  procs.forEach((p, i) => {
    const tag = `design.json：procedures[${i}]`;
    if (!str(p?.phase)) err(`${tag}：phase（环节名）必填`);
    const m = Number(p?.minutes);
    if (!Number.isInteger(m) || m <= 0) err(`${tag}：minutes 要是正整数（分钟）`);
    else total += m;
    if (!listOf(p?.teacher).length) designErr(`${tag}：teacher（教师活动）不能为空`);
    if (!str(p?.intent)) noIntent += 1;
    if (!listOf(p?.students).length) noStudents += 1;
  });
  if (noIntent && !slidesOnly) note(`design.json：有 ${noIntent} 个环节没写 intent（设计意图），教案里这一格会是空的`);
  if (noStudents && !slidesOnly) note(`design.json：有 ${noStudents} 个环节没写 students（学生活动）`);
  if (procs.length && Number.isInteger(minutes) && total !== minutes) designErr(`design.json：各环节时间合计 ${total} 分钟，和课时长度 ${minutes} 分钟对不上（差 ${minutes - total} 分钟）`);

  const objectives = listOf(design?.objectives);
  if (!objectives.length) designErr("design.json：objectives（教学目标）不能为空");
  else if (objectives.length < 2 || objectives.length > 4) note(`design.json：教学目标写了 ${objectives.length} 条，一节课一般 2 到 4 条`);
  objectives.forEach((o, i) => {
    const text = typeof o === "string" ? o : str(o?.text);
    if (!text) designErr(`design.json：objectives[${i}].text 必填`);
    if (typeof o === "string") note(`design.json：objectives[${i}] 建议写成 { text, competency, evidence }，带上素养指向和评价证据`);
    else if (!str(o?.evidence)) note(`design.json：objectives[${i}] 没写 evidence（凭什么看出学生达成了），这条目标容易落空`);
    if (text && !VERB.test(text)) note(`design.json：objectives[${i}] 里没有行为动词（能、会、说出、归纳……），不好检测是否达成`);
  });
  if (slidesOnly) {
    // 只要课件：教学设计的其余部分不影响课件，不再往下查
    return finish();
  }
  if (!listOf(design?.keyPoints).length) note("design.json：没写 keyPoints（教学重点）");
  if (!listOf(design?.difficulties).length) note("design.json：没写 difficulties（教学难点）");
  if (!str(design?.analysis?.textbook)) note("design.json：没写 analysis.textbook（教材分析）");
  if (!str(design?.analysis?.students)) note("design.json：没写 analysis.students（学情分析）");

  const std = design?.standards || {};
  if (!listOf(std.content).length) note("design.json：没写 standards.content（课标内容要求），教案的课标依据一栏会是空的");
  if (std.verified !== true) verify.push("课标内容要求（standards.content）请对照课程标准原文核对；核对无误后把 standards.verified 设为 true，这一条就不再提示");

  const sections = listOf(design?.homework?.sections);
  if (design?.homework && !sections.length) err("design.json：homework.sections 不能为空");
  else if (!design?.homework) note("design.json：没写 homework（作业设计），教案和作业卷里不会有作业");
  let qno = 0;
  sections.forEach((sec, si) => {
    const items = listOf(sec?.items);
    if (!items.length) { err(`design.json：homework.sections[${si}] 的 items 不能为空`); return; }
    items.forEach((it, ii) => {
      qno += 1;
      const tag = `design.json：homework.sections[${si}].items[${ii}]（第 ${qno} 题）`;
      if (!str(it?.question)) err(`${tag}：question 必填`);
      const answer = str(it?.answer);
      if (!answer) err(`${tag}：没有 answer（参考答案）。作业题不能没有答案`);
      const opts = listOf(it?.options);
      const letters = lettersOf(answer);
      if (opts.length && !(letters.length && letters.every((l) => l.charCodeAt(0) - 65 < opts.length))) err(`${tag}：有 options 时 answer 写选项字母，如 "B"`);
    });
  });
  if (!listOf(design?.blackboard).length) note("design.json：没写 blackboard（板书设计）");

  if (checkSlides) lintSlides();
  return { errors, notes, verify };

  // 只要课件时的出口：教学设计的其余部分不查，直接查课件
  function finish() {
    if (checkSlides) lintSlides();
    return { errors, notes, verify };
  }

  // ---------- slides.json ----------
  function lintSlides() {
    const pages = expandPages(spec);
    const slides = listOf(spec?.slides);
    if (!slides.length) err("slides.json：slides 不能为空");
    else if (slides[0]?.layout !== "cover") note("slides.json：第 1 页建议用 cover 版式做封面");
    const noNotes = [];
    const perPhase = procs.map(() => 0);
    let pageNo = 0;
    slides.forEach((slide, si) => {
      const blocks = listOf(slide?.blocks);
      const count = pages.filter((p) => p.slide === slide).length;
      const where = `${pageNo + 1}${count > 1 ? `–${pageNo + count}` : ""}`;
      const label = `slides.json：slides[${si}]（第 ${where} 页）`;
      pageNo += count;
      const single = blocks.find((b) => b?.type === "question" || b?.type === "example");
      if (blocks.filter((b) => b?.type === "question" || b?.type === "example").length > 1) err(`${label}：一页只能放一个提问块或例题块`);
      else if (single && blocks.length > 1) err(`${label}：提问块、例题块要独占一页，别的内容请挪到其他页`);
      if (slide?.layout === "cover" || slide?.layout === "section") {
        if (!str(slide?.title)) err(`${label}：封面和过渡页要有 title`);
        return;
      }
      if (!blocks.length) { err(`${label}：没有 blocks（内容块）`); return; }
      const phase = Number(slide?.phase);
      if (!Number.isInteger(phase) || phase < 1 || phase > procs.length) err(`${label}：phase 要是 1 到 ${procs.length} 的整数，对应 design.json 里第几个教学环节`);
      else perPhase[phase - 1] += count;
      if (!str(slide?.notes)) noNotes.push(where);
      if (str(slide?.verify)) verify.push(`课件第 ${pageNo} 页：${str(slide.verify)}`);
      blocks.forEach((b, bi) => lintBlock(b, `${label} blocks[${bi}]`, pageNo));
      if (single && str(slide?.title) && str(single.stem ?? single.text).includes(str(slide.title))) note(`${label}：标题和题干重复了，提问页和例题页可以不写 title`);
      // 提问块和带 reveal 的例题块占两页，字数分开算，取多的那一页
      const twoPages = single && (single.type === "question" || single.reveal === true);
      const chars = twoPages
        ? Math.max(countChars({ title: slide?.title, stem: single.stem ?? single.text, options: single.options, hint: single.hint ?? single.tip }), countChars({ stem: single.stem ?? single.text, options: single.options, steps: single.steps, answer: single.answer, explain: single.explain ?? single.analysis }))
        : countChars({ title: slide?.title, subtitle: slide?.subtitle, blocks });
      if (chars > sizes.maxChars) note(`${label}：这一页约 ${chars} 个字，超过${sizes.stage}的建议上限 ${sizes.maxChars} 字。投影出来字小，学生也读不过来`);
    });
    if (noNotes.length) note(`slides.json：第 ${noNotes.join("、")} 页没有讲稿（notes）。讲稿写教师怎么说、怎么问、预期学生怎么答`);
    procs.forEach((p, i) => { if (!perPhase[i]) note(`design.json：第 ${i + 1} 个环节"${str(p?.phase)}"没有任何课件页面。有意不用课件的话可以忽略`); });
    if (Number.isInteger(minutes) && pages.length) {
      const per = minutes / pages.length;
      if (per < 1.2) note(`slides.json：${pages.length} 页配 ${minutes} 分钟，平均每页不到 1.2 分钟，翻得太快，建议合并到 ${Math.ceil(minutes / 2)} 页以内`);
      else if (per > 5) note(`slides.json：${pages.length} 页配 ${minutes} 分钟，平均每页超过 5 分钟。检查是不是有大段讲解没配页面`);
    }

    function lintBlock(b, tag, page) {
      const type = str(b?.type);
      if (str(b?.verify)) verify.push(`课件第 ${page} 页：${str(b.verify)}`);
      if (!BLOCK_TYPES.includes(type)) { err(`${tag}：type"${type}"不认识。可用的是 ${BLOCK_TYPES.join("、")}`); return; }
      const need = (cond, msg) => { if (!cond) err(`${tag}：${msg}`); };
      switch (type) {
        case "bullets": need(listOf(b.items).length, "bullets 要有 items"); break;
        case "text": need(listOf(b.paras ?? b.text).length, "text 要有 paras"); break;
        case "table": {
          const head = listOf(b.head).length;
          const cols = Math.max(head, ...listOf(b.rows).map((r) => listOf(r).length));
          need(listOf(b.rows).length, "table 要有 rows");
          listOf(b.rows).forEach((r, i) => need(!head || listOf(r).length === head, `rows[${i}] 有 ${listOf(r).length} 列，表头有 ${head} 列`));
          need(!listOf(b.colW).length || listOf(b.colW).length === cols, `colW 要写 ${cols} 个数（每列的相对宽度）`);
          break;
        }
        case "formula": need(listOf(b.lines ?? b.latex).length, "formula 要有 lines 或 latex"); break;
        case "compare": need(listOf(b.columns ?? b.items).length >= 2, "compare 至少两栏（columns）"); break;
        case "flow": {
          const n = listOf(b.items).length;
          need(n >= 2, "flow 至少两步（items）");
          if (n > 8) note(`${tag}：flow 有 ${n} 步，超过 8 步建议拆成两组`);
          break;
        }
        case "steps": need(listOf(b.items).length, "steps 要有 items"); break;
        case "cards": need(listOf(b.items).length >= 2 && listOf(b.items).length <= 4, "cards 放 2 到 4 张（items）"); break;
        case "image": {
          const p = str(b.path ?? b.image);
          need(!!p, "image 要有 path");
          if (p && !/^(https?:|data:)/.test(p) && !existsSync(isAbsolute(p) ? p : resolve(baseDir, p))) err(`${tag}：找不到图片 ${p}。图片放在课件目录里，用相对路径写`);
          break;
        }
        case "passage": need(str(b.text ?? b.content), "passage 要有 text"); break;
        case "mindmap": need(str(b.center ?? b.title) && listOf(b.branches).length, "mindmap 要有 center 和 branches"); break;
        case "diagram": {
          const [cw, ch] = listOf(b.canvas).map(Number);
          need(cw > 0 && ch > 0, "diagram 要有 canvas（[宽, 高]）");
          need(listOf(b.elements).length, "diagram 要有 elements");
          listOf(b.elements).forEach((el, i) => {
            const kind = str(el?.kind);
            if (!DIAGRAM_KINDS.includes(kind)) err(`${tag} elements[${i}]：kind"${kind}"不认识。可用的是 ${DIAGRAM_KINDS.join("、")}`);
          });
          break;
        }
        case "question": {
          need(str(b.stem ?? b.text), "question 要有 stem（题干）");
          const answer = str(b.answer);
          const opts = listOf(b.options);
          need(!!answer, "question 没有 answer（答案）。课堂提问必须给答案，答案页才有内容");
          need(opts.length === 0 || opts.length >= 2, "options 至少两项，或者不写");
          if (opts.length && answer) {
            const letters = lettersOf(answer);
            need(letters.length > 0 && letters.every((l) => l.charCodeAt(0) - 65 < opts.length), "有 options 时 answer 写选项字母，如 \"B\"");
          }
          break;
        }
        case "example":
          need(str(b.stem ?? b.text), "example 要有 stem（题目）");
          need(!!str(b.answer) || listOf(b.steps).length, "example 至少要有 steps（解答步骤）或 answer 之一");
          break;
      }
    }
  }
}
