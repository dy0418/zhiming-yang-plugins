// 端到端：用示例课调用生成器，检查生成文件的结构，以及各种命令行模式
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { loadPptxDeps } from "../skills/k12-courseware-studio/scripts/lib/deps.mjs";
import { findPython } from "../skills/k12-courseware-studio/scripts/lib/formula.mjs";
import { PLUGIN, SKILL, EXAMPLE, tmp, run, parts, listFiles, xmlProblem, copyExample, json } from "./helpers.mjs";

const hasPptx = !!loadPptxDeps();
const skipNoPptx = hasPptx ? false : "没有安装 pptxgenjs，跳过课件生成测试";
// 匹配失败时只报一句话，不把整份 XML 打出来
const found = (text, re, what) => assert.ok(re.test(text), `缺少：${what}`);
const sorted = (list) => [...list].sort();
const xmlText = (file) => Object.entries(parts(file)).filter(([n]) => /\.xml$/.test(n)).map(([, x]) => x).join("\n");
const allWellFormed = (file) => {
  for (const [name, data] of Object.entries(parts(file))) if (/\.(xml|rels)$/.test(name)) assert.equal(xmlProblem(data), "", `${name}：${xmlProblem(data)}`);
};

// 生成一份完整产物，各个用例共用
async function buildAll() {
  const dir = tmp();
  const lesson = copyExample(dir);
  const out = join(dir, "out");
  const r = run([lesson, "-o", out]);
  return { dir, lesson, out, r, files: listFiles(out) };
}

test("示例课生成全套文件", { skip: skipNoPptx }, async (t) => {
  const { lesson, out, r, files } = await buildAll();

  await t.test("命令成功，生成课件、教案、导学案、作业四个文件", () => {
    assert.equal(r.status, 0, r.out);
    found(r.stdout, /质检：0 个错误，0 条建议/, "示例应零错误零建议");
    for (const name of ["lesson-slides.pptx", "lesson-lesson-plan.docx", "lesson-handout.docx", "lesson-homework.docx"]) assert.ok(existsSync(join(out, name)), `缺 ${name}：${files.join(", ")}`);
    assert.equal(files.filter((f) => f.endsWith(".pptx")).length, 1);
    assert.equal(files.filter((f) => f.endsWith(".docx")).length, 3);
  });

  await t.test("课时目录本身不被写入产物", () => {
    assert.deepEqual(listFiles(lesson).sort(), ["assets", "design.json", "slides.json"]);
  });

  const pptx = parts(join(out, "lesson-slides.pptx"));
  await t.test("课件有 15 页，页页有讲稿", () => {
    const names = Object.keys(pptx);
    assert.equal(names.filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n)).length, 15);
    const notes = names.filter((n) => /^ppt\/notesSlides\/notesSlide\d+\.xml$/.test(n)).map((n) => pptx[n]).join("");
    assert.equal(notes.length > 0, true);
    found(notes, /【提问页】/, "提问页的讲稿提示");
    found(notes, /请学生把 x = 30、40、50、60 依次代入/, "讲稿正文");
  });

  await t.test("课件的每个 XML 部件都是良构的", () => allWellFormed(join(out, "lesson-slides.pptx")));

  await t.test("段内混排没有留下重复的段落属性（PowerPoint 只认第一个）", () => {
    let mixed = 0;
    for (const [name, xml] of Object.entries(pptx)) {
      if (!/^ppt\/slides\/slide\d+\.xml$/.test(name)) continue;
      for (const p of xml.match(/<a:p>[\s\S]*?<\/a:p>/g) || []) {
        assert.ok((p.match(/<a:pPr\b/g) || []).length <= 1, `${name} 的一段里有多个 <a:pPr>`);
        if ((p.match(/<a:r>/g) || []).length > 1) mixed += 1;
      }
    }
    assert.ok(mixed >= 5, `示例里应有多段混排文字，实际只有 ${mixed} 段`);
  });

  await t.test("课件内容：封面标题、东亚字体、上标、图片", () => {
    const all = Object.entries(pptx).filter(([n]) => /^ppt\/slides\//.test(n)).map(([, x]) => x).join("");
    found(all, /方程与一元一次方程/, "封面标题");
    found(all, /<a:latin typeface="微软雅黑"[^>]*\/><a:ea typeface="微软雅黑"/, "东亚字体");
    found(all, /baseline="30000"/, "x^2 的上标");
    found(all, /环节1　情境导入/, "页眉的环节名");
    found(all, /w="med" len="med"/, "放大的箭头");
    assert.ok(Object.keys(pptx).some((n) => /^ppt\/media\//.test(n)), "天平插图应嵌入课件");
  });

  await t.test("教案：结构完整，并写明了每个环节对应课件的页码", () => {
    const file = join(out, "lesson-lesson-plan.docx");
    const doc = parts(file)["word/document.xml"];
    for (const h of ["一、课标要求与素养指向", "二、教材分析", "三、学情分析", "四、教学目标", "五、教学重点", "六、教学难点", "七、教学方法与准备", "八、教学过程", "九、板书设计", "十、作业设计", "十一、教学反思"]) assert.ok(doc.includes(h), `缺 ${h}`);
    found(doc, /课件第 2–3 页/, "第一个环节的课件页码");
    found(doc, /课件第 8–9 页/, "例题的课件页码");
    found(doc, /课件第 14–15 页/, "小结环节的课件页码");
    found(doc, /<w:tblHeader\/>/, "表头重复");
    found(doc, /<w:cantSplit\/>/, "板书框不跨页");
    found(doc, /素养指向：模型观念；评价证据：/, "目标的素养指向和评价证据");
    allWellFormed(file);
  });

  await t.test("导学案：学习目标、课前预习、课中任务带课件页码、达标检测", () => {
    const file = join(out, "lesson-handout.docx");
    const doc = parts(file)["word/document.xml"];
    for (const h of ["学习任务单", "【学习目标】", "【课前预习】", "【课中任务】", "【达标检测】", "【课后作业】", "任务一　认识方程"]) assert.ok(doc.includes(h), `缺 ${h}`);
    found(doc, /课件第 4–5 页/, "任务的课件页码");
    found(doc, /课件第 6–7 页/, "第二个任务的课件页码");
    found(doc, /<w:tcBorders><w:bottom w:val="single"/, "答题横线");
    found(doc, /<w:trHeight w:val="440" w:hRule="exact"\/>/, "横线行高");
    allWellFormed(file);
  });

  await t.test("作业卷：题目、选项、答题留白、教师用的答案页", () => {
    const file = join(out, "lesson-homework.docx");
    const doc = parts(file)["word/document.xml"];
    for (const h of ["课后作业", "基础题（必做）", "提升题（选做）", "拓展题（选做）", "参考答案与评分标准（教师用）", "预计 20 分钟", "A. ", "B. ", "C. ", "D. "]) assert.ok(doc.includes(h), `缺 ${h}`);
    found(doc, /<w:br w:type="page"\/>/, "答案另起一页");
    found(doc, /a = −2/, "拓展题答案");
    found(doc, /<w:vertAlign w:val="superscript"\/>/, "作业里的上标");
    allWellFormed(file);
  });

  await t.test("生成的文件能被独立的解析库打开（python-pptx、python-docx）", { skip: findPython() ? false : "没有 Python，跳过" }, () => {
    const code = ["import sys", "from pptx import Presentation", "from docx import Document", "p = Presentation(sys.argv[1])", "print('slides', len(p.slides), 'notes', sum(1 for s in p.slides if s.has_notes_slide))", "for f in sys.argv[2:]:", "    d = Document(f)", "    print('paras', len(d.paragraphs), 'tables', len(d.tables))"].join("\n");
    const r = spawnSync(findPython(), ["-I", "-c", code, join(out, "lesson-slides.pptx"), join(out, "lesson-lesson-plan.docx"), join(out, "lesson-handout.docx"), join(out, "lesson-homework.docx")], { encoding: "utf8", timeout: 60000 });
    assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
    found(r.stdout, /slides 15 notes 15/, "python-pptx 读到的页数和讲稿数");
  });
});

test("只要课件、只要文档、中文文件名、只质检", { skip: skipNoPptx }, async (t) => {
  await t.test("--only slides：只生成课件", () => {
    const dir = tmp();
    const out = join(dir, "o");
    const r = run([copyExample(dir), "--only", "slides", "-o", out]);
    assert.equal(r.status, 0, r.out);
    assert.deepEqual(listFiles(out), ["lesson-slides.pptx"]);
  });

  await t.test("--only lesson-plan,homework：没有 slides.json 也能生成教案和作业", () => {
    const dir = tmp();
    const lesson = copyExample(dir);
    rmSync(join(lesson, "slides.json"));
    const r = run([lesson, "--only", "lesson-plan,homework"]);
    assert.equal(r.status, 0, r.out);
    assert.deepEqual(listFiles(lesson).filter((f) => f.endsWith(".docx")).sort(), ["lesson-homework.docx", "lesson-lesson-plan.docx"]);
    assert.ok(!parts(join(lesson, "lesson-lesson-plan.docx"))["word/document.xml"].includes("课件第"), "没有课件就不写页码");
  });

  await t.test("只要课件时，教学设计可以最简", () => {
    const dir = tmp();
    const lesson = copyExample(dir);
    const design = json(join(lesson, "design.json"));
    writeFileSync(join(lesson, "design.json"), JSON.stringify({ meta: design.meta, procedures: design.procedures.map(({ phase, minutes }) => ({ phase, minutes })) }));
    const r = run([lesson, "--only", "slides"]);
    assert.equal(r.status, 0, r.out);
    found(r.stdout, /质检：0 个错误，0 条建议/, "最简教学设计不算错误，也不提醒");
    assert.ok(!r.stdout.includes("建议补上"), "不该催着补教师活动");
  });

  await t.test("要课件但没有 slides.json：说明原因并以 2 退出", () => {
    const dir = tmp();
    const lesson = copyExample(dir);
    rmSync(join(lesson, "slides.json"));
    const r = run([lesson, "--only", "slides"]);
    assert.equal(r.status, 2);
    found(r.stderr, /找不到 .*slides\.json/, "说明缺哪个文件");
  });

  await t.test("--names zh：输出中文文件名", () => {
    const dir = tmp();
    const out = join(dir, "zh");
    const r = run([copyExample(dir), "-o", out, "--names", "zh"]);
    assert.equal(r.status, 0, r.out);
    assert.deepEqual(sorted(listFiles(out)), sorted(["方程与一元一次方程-作业.docx", "方程与一元一次方程-教案.docx", "方程与一元一次方程-导学案.docx", "方程与一元一次方程-课件.pptx"]));
  });

  await t.test("--check：示例零错误返回 0；有问题返回 1 且不生成文件", () => {
    const dir = tmp();
    const lesson = copyExample(dir);
    assert.equal(run([lesson, "--check"]).status, 0);
    const design = json(join(lesson, "design.json"));
    design.procedures[0].minutes = 1;
    writeFileSync(join(lesson, "design.json"), JSON.stringify(design));
    const r = run([lesson, "--check"]);
    assert.equal(r.status, 1);
    found(r.stdout, /时间合计 41 分钟/, "时间不闭合的报错");
    assert.deepEqual(listFiles(lesson).filter((f) => /\.(pptx|docx)$/.test(f)), []);
    const r2 = run([lesson]);
    assert.equal(r2.status, 1);
    found(r2.stderr, /有错误时不生成文件/, "拒绝生成");
  });

  await t.test("需教师核对的内容列在最后", () => {
    const dir = tmp();
    const lesson = copyExample(dir);
    const design = json(join(lesson, "design.json"));
    design.standards.verified = false;
    writeFileSync(join(lesson, "design.json"), JSON.stringify(design));
    const r = run([lesson, "--only", "homework"]);
    assert.equal(r.status, 0, r.out);
    found(r.stdout, /需教师核对：\n\s+课标内容要求/, "未核对的课标");
  });

  await t.test("不合法的 JSON：报错带行列号", () => {
    const dir = tmp();
    const lesson = copyExample(dir);
    writeFileSync(join(lesson, "slides.json"), '{"slides": [ {"title": "少了引号} ]}');
    const r = run([lesson, "--only", "slides"]);
    assert.equal(r.status, 1);
    found(r.stderr, /slides\.json 不是合法的 JSON[\s\S]*第 \d+ 行第 \d+ 列/, "JSON 报错的行列号");
  });
});

test("--doc：把 Markdown 单元规划排成 Word", () => {
  const dir = tmp();
  const out = join(dir, "plan.docx");
  const r = run(["--doc", join(EXAMPLE, "unit-plan.md"), "-o", out]);
  assert.equal(r.status, 0, r.out);
  const doc = parts(out)["word/document.xml"];
  allWellFormed(out);
  for (const h of ["单元教学规划", "课时安排", "单元作业与评价规划", "方程与一元一次方程", "内容要求（原文节选"]) assert.ok(doc.includes(h), `缺 ${h}`);
  found(doc, /<w:tblHeader\/>/, "表头重复");
  found(doc, /<w:br w:type="page"\/>/, "--- 分页");
  const total = Number(/<w:tblW w:w="(\d+)"/.exec(doc)[1]);
  assert.ok(total >= 8000 && total <= 9072, `表格总宽应接近版心宽度，现在是 ${total} 缇`);
  for (const m of doc.matchAll(/<w:gridCol w:w="(\d+)"/g)) assert.ok(Number(m[1]) >= 500, `列宽 ${m[1]} 缇太窄`);
  assert.doesNotMatch(doc, /="undefined"|NaN/);
});

test("Markdown 里数字后面不是空格就不当列表：3.14 是圆周率", () => {
  const dir = tmp();
  const src = join(dir, "a.md");
  const out = join(dir, "a.docx");
  writeFileSync(src, "# 标题\n\n3.14 是圆周率。1.5 大于 1。\n\n1. 第一步\n2）第二步\n\n- 要点\n");
  assert.equal(run(["--doc", src, "-o", out]).status, 0);
  const doc = parts(out)["word/document.xml"];
  assert.equal((doc.match(/<w:ind w:left="440" w:hanging="440"/g) || []).length, 3, "只有 1. 、2）和 - 开头的三行是条目");
  found(doc, /3\.14 是圆周率。1\.5 大于 1。/, "小数所在段落原样保留");
});

test("用法说明、未知选项、缺参数", () => {
  const help = run(["--help"]);
  assert.equal(help.status, 0);
  found(help.stdout, /node build-courseware\.mjs <课时目录>/, "用法");
  const bad = run(["x", "--bogus"]);
  assert.equal(bad.status, 2);
  found(bad.stderr, /不认识的选项：--bogus/, "未知选项");
  assert.equal(run([]).status, 2, "没有参数");
  assert.equal(run(["--out"]).status, 2, "选项缺值");
  assert.equal(run(["C:\\definitely\\missing"]).status, 2, "目录不存在");
  const badOnly = run([EXAMPLE, "--only", "slides,deck"]);
  assert.equal(badOnly.status, 2);
  found(badOnly.stderr, /--only 只认/, "--only 的取值检查");
});

test("示例目录本身就是合法的课时目录：设计、课件、配图互相引用", () => {
  const spec = json(join(EXAMPLE, "slides.json"));
  const paths = spec.slides.flatMap((s) => (s.blocks || []).map((b) => b.path).filter(Boolean));
  assert.ok(paths.length >= 1);
  for (const p of paths) assert.ok(existsSync(join(EXAMPLE, p)), `示例引用的图片不存在：${p}`);
  const design = json(join(EXAMPLE, "design.json"));
  assert.equal(design.procedures.reduce((n, p) => n + p.minutes, 0), design.meta.periodMinutes);
  assert.equal(design.standards.verified, true, "示例的课标引文应标明已核对");
  assert.ok(design.homework.sections.every((s) => s.items.every((it) => it.answer)), "示例作业题都要有答案");
});

test("展示公式渲染成图片（需要带 matplotlib 的 Python）", { skip: findPython() ? false : "没有带 matplotlib 的 Python，跳过" }, () => {
  const dir = tmp();
  const lesson = copyExample(dir);
  const spec = json(join(lesson, "slides.json"));
  spec.slides[2].blocks[1] = { type: "formula", lines: ["x = \\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}"] };
  spec.slides[2].blocks.push({ type: "text", paras: ["水的化学式是 H_2O，硫酸根离子 SO_{4}^{2-}。"] });
  writeFileSync(join(lesson, "slides.json"), JSON.stringify(spec));
  const r = run([lesson, "--only", "slides"]);
  assert.equal(r.status, 0, r.out);
  const media = Object.keys(parts(join(lesson, "lesson-slides.pptx"))).filter((n) => /^ppt\/media\//.test(n));
  assert.ok(media.length >= 2, `公式图没有嵌入：${media.join(", ")}`);
  assert.doesNotMatch(r.stdout, /公式「.*」渲染失败/);
  found(xmlText(join(lesson, "lesson-slides.pptx")), /baseline="-\d+"/, "下标");
});

test("SKILL.md 与 manifest", () => {
  const skill = readFileSync(join(SKILL, "SKILL.md"), "utf8");
  const fm = skill.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n/);
  assert.ok(fm, "SKILL.md 要有 frontmatter");
  const fields = Object.fromEntries(
    fm[1].split(/\r?\n/).map((l) => {
      const m = /^([A-Za-z-]+):\s*(.*)$/.exec(l);
      assert.ok(m, `frontmatter 里有不认识的行：${l.slice(0, 30)}`);
      return [m[1], m[2]];
    }),
  );
  assert.equal(fields.name, "k12-courseware-studio", "name 要和目录名一致");
  assert.match(fields.description, /^"[^"]*"$/, "description 是一个内部没有英文直引号的字符串");
  for (const word of ["课件", "教案", "备课", "小学", "高中", "导学案", "作业", "K12", "Use for"]) assert.ok(fields.description.includes(word), `描述里应有触发词：${word}`);
  assert.ok(skill.split(/\r?\n/).length < 200, "SKILL.md 保持精简");
  assert.ok(!/\u200b|\ufeff/.test(skill), "没有零宽字符");
  for (const step of ["### 1. 定题", "### 2. 对标", "### 4. 课时设计", "### 5. 质检设计", "### 6. 做课件"]) assert.ok(skill.includes(step), `SKILL.md 缺步骤：${step}`);
  // SKILL.md 里点名的参考文件和脚本都要存在
  for (const m of skill.matchAll(/`((?:examples\/|playbooks\/)?[a-z-]+\.md)`/g)) assert.ok(existsSync(join(SKILL, "references", m[1])), `SKILL.md 引用了不存在的参考文件：${m[1]}`);
  for (const m of skill.matchAll(/scripts\/([a-z-]+\.mjs)/g)) assert.ok(existsSync(join(SKILL, "scripts", m[1])), `SKILL.md 引用了不存在的脚本：${m[1]}`);

  const manifest = json(join(PLUGIN, ".zcode-plugin", "plugin.json"));
  assert.equal(manifest.name, "k12-courseware-studio", "manifest 的 name 要和插件目录名一致");
  assert.match(manifest.version, /^\d+\.\d+\.\d+$/);
  assert.ok(existsSync(join(PLUGIN, manifest.skills, "k12-courseware-studio", "SKILL.md")), "manifest 指向的技能目录要存在");
  for (const lang of ["en", "zh-CN"]) assert.ok(manifest.description_i18n[lang].length > 40, `description_i18n.${lang}`);
  for (const f of ["lesson-design.md", "slides-guide.md", "curriculum-and-textbooks.md", "unit-planning.md", "quality-checklist.md", "playbooks/math.md", "playbooks/chinese.md", "playbooks/english.md", "playbooks/science.md", "playbooks/humanities.md", "playbooks/others.md", "examples/design.json", "examples/slides.json", "examples/unit-plan.md", "examples/assets/balance.jpg"]) assert.ok(existsSync(join(SKILL, "references", f)), `references 缺 ${f}`);
});

test("课件指南里列出的内容块与生成器支持的一致", () => {
  const guide = readFileSync(join(SKILL, "references", "slides-guide.md"), "utf8");
  const slidesSrc = readFileSync(join(SKILL, "scripts", "lib", "slides.mjs"), "utf8");
  const listed = (name) => [...new RegExp(name + " = \\[([^\\]]+)\\]").exec(slidesSrc)[1].matchAll(/"([a-z-]+)"/g)].map((m) => m[1]);
  // 内容块速查表的每一行：块名、用途、必填字段，以及内联的例子（以 { 开头）或指向专门小节的"见第 N 节"
  const documented = [...guide.matchAll(/^\| `([a-z-]+)` \| [^|]+ \| [^|]+ \| (?:`\{|见第)/gm)].map((m) => m[1]);
  assert.equal(sorted(documented).join(","), sorted(listed("BLOCK_TYPES")).join(","), "文档表格里的内容块要与生成器的一致");
  for (const kind of listed("DIAGRAM_KINDS")) assert.ok(guide.includes("`" + kind + "`"), `示意图元素 ${kind} 没在课件指南里说明`);
  assert.ok(readFileSync(join(SKILL, "scripts", "lib", "lint.mjs"), "utf8").includes("verify"));
});

test("--check 在课件还没写时也能用：只检查教学设计，并说明没检查课件", { skip: skipNoPptx }, async (t) => {
  await t.test("只有 design.json：示例的设计零错误，返回 0", () => {
    const dir = tmp();
    const lesson = copyExample(dir);
    rmSync(join(lesson, "slides.json"));
    const r = run([lesson, "--check"]);
    assert.equal(r.status, 0, r.out);
    found(r.stdout, /质检：0 个错误，0 条建议（还没有 slides\.json，这次只检查了教学设计/, "说明只检查了教学设计");
  });
  await t.test("设计有问题：返回 1 并指出问题", () => {
    const dir = tmp();
    const lesson = copyExample(dir);
    rmSync(join(lesson, "slides.json"));
    const design = json(join(lesson, "design.json"));
    design.procedures[1].minutes = 9;
    writeFileSync(join(lesson, "design.json"), JSON.stringify(design));
    const r = run([lesson, "--check"]);
    assert.equal(r.status, 1);
    found(r.stdout, /时间合计 46 分钟/, "时间不闭合");
  });
  await t.test("只生成文档时，课件文件里的问题不挡文档生成", () => {
    const dir = tmp();
    const lesson = copyExample(dir);
    writeFileSync(join(lesson, "slides.json"), '{"slides": [{"blocks": [{"type": "nope"}]}]}');
    const r = run([lesson, "--only", "lesson-plan"]);
    assert.equal(r.status, 0, r.out);
    assert.ok(existsSync(join(lesson, "lesson-lesson-plan.docx")));
  });
});
